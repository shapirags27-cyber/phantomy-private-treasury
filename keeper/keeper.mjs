// Phorva Veil keeper: the automated resolver.
// Each run walks every market and does whatever is due:
//   Open past closeTime      -> closeMarket (pool totals become publicly decryptable)
//   Closed                   -> public decrypt (KMS-signed) -> finalizeMarket
//   Finalized past measure   -> read the LIVE price from two sources, propose YES/NO with the evidence
//   Proposed past dispute    -> finalizeResult
// Rules are deterministic, by market kind (see PhorvaMarkets.sol): THRESHOLD, RELATIVE (A beats B), MOVE (|change| >= x bps).
// No free-form AI judgment on money outcomes.
// It also CURATES: a few times a day it reads live crypto news (RSS), drafts a structured market from a headline and
// publishes it from the keeper account (bond is recycled after settlement). It is rule-based, not an LLM.
// The key (KEEPER_KEY) is the contract's `resolver`. It must hold gas money only, never user funds.
import { readFileSync } from 'node:fs';
import { createPublicClient, createWalletClient, http } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { bscTestnet as viemBsc } from 'viem/chains';
import { ZamaSDK, memoryStorage } from '@zama-fhe/sdk';
import { createConfig } from '@zama-fhe/sdk/viem';
import { node } from '@zama-fhe/sdk/node';
import { bscTestnet } from '@zama-fhe/sdk/chains';

const here = (f) => new URL(f, import.meta.url);
const art = JSON.parse(readFileSync(here('../deploy/PhorvaVeil.json'), 'utf8'));
const deployed = JSON.parse(readFileSync(here('../deploy/bsc-testnet.veil.json'), 'utf8'));
const { KEEPER_KEY, RPC_URL = 'https://bsc-testnet-dataseed.bnbchain.org' } = process.env;
if (!KEEPER_KEY) throw new Error('KEEPER_KEY is required');

const CONTRACT = deployed.address;
const chain = { ...viemBsc, rpcUrls: { default: { http: [RPC_URL] } } };
const publicClient = createPublicClient({ chain, transport: http(RPC_URL) });
const account = privateKeyToAccount(KEEPER_KEY.startsWith('0x') ? KEEPER_KEY : `0x${KEEPER_KEY}`);
const walletClient = createWalletClient({ account, chain, transport: http(RPC_URL) });
const sdk = new ZamaSDK(
  createConfig({
    chains: [bscTestnet],
    publicClient,
    walletClient,
    storage: memoryStorage,
    relayers: { [bscTestnet.id]: node() },
  }),
);

const S = { Open: 0, Closed: 1, Finalized: 2, Proposed: 3, Disputed: 4, Resolved: 5, Voided: 6 };
const FEEDS = {
  BTC: { cg: 'bitcoin', cb: 'BTC-USD' },
  ETH: { cg: 'ethereum', cb: 'ETH-USD' },
  SOL: { cg: 'solana', cb: 'SOL-USD' },
  BNB: { cg: 'binancecoin', cb: null },
  XRP: { cg: 'ripple', cb: 'XRP-USD' },
  DOGE: { cg: 'dogecoin', cb: 'DOGE-USD' },
};
const NAMES = { BTC: 'Bitcoin', ETH: 'Ethereum', SOL: 'Solana', BNB: 'BNB', XRP: 'XRP', DOGE: 'Dogecoin' };
const MAX_SOURCE_GAP = 0.01; // two sources must agree within 1%
const MAX_SAMPLE_AGE = 15 * 60; // price sample must be within 15 min of the measurement time

const read = (fn, args = []) => publicClient.readContract({ address: CONTRACT, abi: art.abi, functionName: fn, args });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function send(functionName, args, opts = {}) {
  const hash = await walletClient.writeContract({
    address: CONTRACT, abi: art.abi, functionName, args, account, chain, ...(opts.value !== undefined ? { value: opts.value } : {}),
  });
  const r = await publicClient.waitForTransactionReceipt({ hash });
  if (r.status !== 'success') throw new Error(`${functionName} reverted`);
  console.log(`  ${functionName} ok (${hash})`);
}

async function getJson(url) {
  const res = await fetch(url, { headers: { accept: 'application/json', 'user-agent': 'phorva-veil-keeper' } });
  if (!res.ok) throw new Error(`${url} -> ${res.status}`);
  return res.json();
}

// Price sample closest to `ts` (unix seconds) from CoinGecko, as { price, at }.
async function coingecko(id, ts) {
  const d = await getJson(
    `https://api.coingecko.com/api/v3/coins/${id}/market_chart/range?vs_currency=usd&from=${ts - 1800}&to=${ts + 1800}`,
  );
  const pts = (d.prices || []).map(([ms, p]) => ({ at: Math.floor(ms / 1000), price: p }));
  if (!pts.length) throw new Error('coingecko: no samples');
  return pts.sort((a, b) => Math.abs(a.at - ts) - Math.abs(b.at - ts))[0];
}
async function coinbase(product, ts) {
  const rows = await getJson(
    `https://api.exchange.coinbase.com/products/${product}/candles?granularity=60&start=${new Date((ts - 300) * 1000).toISOString()}&end=${new Date((ts + 300) * 1000).toISOString()}`,
  ); // [time, low, high, open, close, volume]
  if (!rows.length) throw new Error('coinbase: no candles');
  const c = rows.sort((a, b) => Math.abs(a[0] - ts) - Math.abs(b[0] - ts))[0];
  return { at: c[0], price: Number(c[4]) };
}

/** Returns { price, evidence } or throws if the data is missing / sources disagree. */
async function priceAt(asset, ts) {
  const feed = FEEDS[asset];
  if (!feed) throw new Error(`unsupported asset ${asset}`);
  const samples = [];
  try { samples.push({ src: 'CoinGecko', ...(await coingecko(feed.cg, ts)) }); } catch (e) { console.log(`  ${e.message}`); }
  if (feed.cb) {
    try { samples.push({ src: 'Coinbase', ...(await coinbase(feed.cb, ts)) }); } catch (e) { console.log(`  ${e.message}`); }
  }
  const fresh = samples.filter((s) => Math.abs(s.at - ts) <= MAX_SAMPLE_AGE);
  if (!fresh.length) throw new Error('no sample close enough to the measurement time');
  if (fresh.length > 1) {
    const [a, b] = [fresh[0].price, fresh[1].price];
    if (Math.abs(a - b) / Math.min(a, b) > MAX_SOURCE_GAP) throw new Error(`sources disagree: ${a} vs ${b}`);
  }
  const price = fresh[0].price; // CoinGecko first when present
  const evidence = fresh.map((s) => `${s.src} ${s.price} @${s.at}`).join('; ');
  return { price, evidence };
}

async function step(id) {
  const m = await read('getMarket', [id]);
  const now = Number((await publicClient.getBlock()).timestamp);
  const label = `market ${id} [status ${m.status}] "${m.question.slice(0, 50)}"`;

  if (m.status === S.Open && now >= Number(m.closeTime)) {
    console.log(`${label}: closing`);
    return send('closeMarket', [id]);
  }
  if (m.status === S.Closed) {
    console.log(`${label}: public decrypt + finalize`);
    const [yesH, noH] = await read('poolHandles', [id]);
    const pub = await sdk.decryption.decryptPublicValues([yesH, noH]);
    const pick = (h) => BigInt(pub.clearValues[Object.keys(pub.clearValues).find((k) => k.toLowerCase() === h.toLowerCase())]);
    return send('finalizeMarket', [id, pick(yesH), pick(noH), pub.decryptionProof]);
  }
  if (m.status === S.Finalized && now >= Number(m.resolveAfter)) {
    if (!m.asset) return console.log(`${label}: text-only market, left for manual resolution`);
    if (account.address.toLowerCase() !== (await read('resolver')).toLowerCase()) {
      return console.log(`${label}: this key is not the resolver, skipping`);
    }
    const ts = Number(m.resolveAfter);
    const a1 = await priceAt(m.asset, ts);
    let yes;
    let text;
    if (m.kind === 0) {
      const scaled = BigInt(Math.round(a1.price * 1e8));
      yes = m.yesIfBelow ? scaled < m.targetPrice : scaled >= m.targetPrice;
      text = `${m.asset}=${a1.price} ${m.yesIfBelow ? 'below' : 'at/above'} ${Number(m.targetPrice) / 1e8} -> ${yes ? 'YES' : 'NO'} | ${a1.evidence}`;
    } else if (m.kind === 1) {
      const a2 = await priceAt(m.asset2, ts);
      const r1 = a1.price / (Number(m.baselinePrice) / 1e8);
      const r2 = a2.price / (Number(m.baselinePrice2) / 1e8);
      yes = r1 > r2;
      text = `${m.asset} ${((r1 - 1) * 100).toFixed(2)}% vs ${m.asset2} ${((r2 - 1) * 100).toFixed(2)}% -> ${yes ? 'YES' : 'NO'} | ${a1.evidence} | ${a2.evidence}`;
    } else {
      const move = Math.abs(a1.price / (Number(m.baselinePrice) / 1e8) - 1) * 10000;
      yes = move >= Number(m.targetPrice);
      text = `${m.asset} moved ${(move / 100).toFixed(2)}% (need ${Number(m.targetPrice) / 100}%) -> ${yes ? 'YES' : 'NO'} | ${a1.evidence}`;
    }
    console.log(`${label}: proposing ${text}`);
    return send('proposeResult', [id, yes, text.slice(0, 690)]);
  }
  if (m.status === S.Proposed) {
    const window = Number(await read('disputeWindow'));
    if (now >= Number(m.proposedAt) + window) {
      console.log(`${label}: dispute window over, finalizing`);
      return send('finalizeResult', [id]);
    }
  }
}

// ------------------------------------------------------------------ curator (news -> markets)

const FEEDS_RSS = ['https://www.coindesk.com/arc/outboundfeeds/rss/', 'https://cointelegraph.com/rss'];
const SLOT_HOURS = 4; // up to 6 markets a day, spread out
const MAX_PER_DAY = 6;
const MIN_KEEPER_BALANCE = 0.06; // tBNB: one bond + gas

async function headlines() {
  const out = [];
  for (const url of FEEDS_RSS) {
    try {
      const res = await fetch(url, { headers: { 'user-agent': 'phorva-veil-keeper' } });
      if (!res.ok) continue;
      const xml = await res.text();
      for (const m of xml.matchAll(/<item>[\s\S]*?<title>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>/g)) {
        const t = m[1].replace(/&amp;/g, '&').replace(/&#8217;|&#039;/g, "'").replace(/\s+/g, ' ').trim();
        if (t.length > 20) out.push({ title: t, source: new URL(url).hostname });
        if (out.length > 40) break;
      }
    } catch (e) {
      console.log(`  news feed ${url}: ${e.message}`);
    }
  }
  return out;
}

async function spot(symbols) {
  const ids = symbols.map((s) => FEEDS[s].cg).join(',');
  const res = await getJson(`https://api.coingecko.com/api/v3/simple/price?ids=${ids}&vs_currencies=usd`);
  const out = {};
  for (const s of symbols) out[s] = res[FEEDS[s].cg]?.usd;
  return out;
}

const TOPICS = [
  { test: /\b(fed|fomc|rate cuts?|rate hikes?|interest rates?|inflation|cpi|tariff|central bank|jobs report|recession)\b/i, drafts: ['move:BTC:200', 'move:ETH:300', 'rel:ETH:BTC'] },
  { test: /\b(etf|sec |approval|approves|approved|regulat|lawsuit|court|ban|bill)\b/i, drafts: ['rise:BTC:2', 'rise:ETH:3', 'rel:SOL:ETH'] },
  { test: /\b(hack|exploit|breach|stolen|drained|outage|liquidat)\b/i, drafts: ['fall:ETH:3', 'fall:BTC:2', 'move:BNB:300'] },
];

function mentionedAsset(title) {
  const t = title.toLowerCase();
  if (/\b(bitcoin|btc)\b/.test(t)) return 'BTC';
  if (/\b(ethereum|ether|eth)\b/.test(t)) return 'ETH';
  if (/\b(solana|sol)\b/.test(t)) return 'SOL';
  if (/\b(bnb|binance)\b/.test(t)) return 'BNB';
  if (/\bxrp\b/.test(t)) return 'XRP';
  if (/\b(doge|dogecoin)\b/.test(t)) return 'DOGE';
  return null;
}

function pickDraft(title, n) {
  const topic = TOPICS.find((t) => t.test.test(title));
  let spec = topic ? topic.drafts[n % topic.drafts.length] : null;
  if (!spec) {
    const a = mentionedAsset(title);
    spec = a && a !== 'BTC' ? `rel:${a}:BTC` : a ? `move:${a}:200` : 'move:BTC:200';
  }
  return spec;
}

const span = (s) => (s < 86400 ? `${s / 3600} hours` : `${s / 86400} day${s === 86400 ? '' : 's'}`);

function buildMarket(spec, title, source, horizon, prices, nowSec) {
  const [kind, A, x] = spec.split(':');
  const closeTime = BigInt(nowSec + Math.max(600, Math.floor(horizon / 4)));
  const resolveAfter = BigInt(nowSec + horizon);
  const base = {
    newsSource: `Phorva AI curator | ${new Date(nowSec * 1000).toISOString().slice(0, 10)} | ${source} | ${title}`.slice(0, 690),
    asset: A, asset2: '', kind: 0, baselinePrice: BigInt(Math.round(prices[A] * 1e8)), baselinePrice2: 0n,
    targetPrice: 0n, yesIfBelow: false, closeTime, resolveAfter,
  };
  const tail = 'The keeper reads CoinGecko, cross-checks Coinbase where it can, and posts the numbers as evidence. Anyone can dispute within the dispute window.';
  if (kind === 'fall' || kind === 'rise') {
    const pct = Number(x);
    const target = prices[A] * (kind === 'fall' ? 1 - pct / 100 : 1 + pct / 100);
    return {
      ...base, targetPrice: BigInt(Math.round(target * 1e8)), yesIfBelow: kind === 'fall',
      question: `Will ${NAMES[A]} ${kind} at least ${pct}% within ${span(horizon)}?`,
      resolutionRule: `${NAMES[A]} was $${prices[A]} when created. YES if ${A}/USD ${span(horizon)} later is ${kind === 'fall' ? 'below' : 'at or above'} $${target.toFixed(2)}. ${tail}`,
    };
  }
  if (kind === 'move') {
    const bps = Number(x);
    return {
      ...base, kind: 2, targetPrice: BigInt(bps),
      question: `Will ${NAMES[A]} move at least ${bps / 100}% (up or down) within ${span(horizon)}?`,
      resolutionRule: `${NAMES[A]} was $${prices[A]} when created. YES if its price ${span(horizon)} later differs from that by ${bps / 100}% or more in either direction. ${tail}`,
    };
  }
  const B = x; // rel:A:B
  return {
    ...base, kind: 1, asset2: B, baselinePrice2: BigInt(Math.round(prices[B] * 1e8)),
    question: `Will ${NAMES[A]} outperform ${NAMES[B]} over the next ${span(horizon)}?`,
    resolutionRule: `${NAMES[A]} was $${prices[A]} and ${NAMES[B]} was $${prices[B]} when created. YES if ${A}'s percentage change over ${span(horizon)} is greater than ${B}'s. ${tail}`,
  };
}

async function curate(markets) {
  if (process.env.CURATE === 'off') return;
  const bal = Number(await publicClient.getBalance({ address: account.address })) / 1e18;
  if (bal < MIN_KEEPER_BALANCE) return console.log(`curator: keeper balance ${bal} tBNB is below ${MIN_KEEPER_BALANCE}, skipping`);
  const now = new Date();
  const today = now.toISOString().slice(0, 10);
  const mine = markets.filter((m) => m.creator.toLowerCase() === account.address.toLowerCase() && m.newsSource.startsWith('Phorva AI curator'));
  const todayCount = mine.filter((m) => m.newsSource.includes(`| ${today} |`)).length;
  const allowed = Math.min(MAX_PER_DAY, Math.floor(now.getUTCHours() / SLOT_HOURS) + 1);
  if (todayCount >= allowed) return console.log(`curator: ${todayCount}/${allowed} markets published so far today, waiting for the next slot`);
  const used = new Set(mine.map((m) => m.newsSource.split(' | ').slice(3).join(' | ')));
  const fresh = (await headlines()).filter((h) => !used.has(h.title));
  if (!fresh.length) return console.log('curator: no fresh headlines');
  const h = fresh[0];
  const horizon = todayCount % 2 === 0 ? 10800 : 86400; // alternate 3h and 24h markets
  const spec = pickDraft(h.title, todayCount);
  const [, A, B] = spec.split(':');
  const symbols = [...new Set([A, ['rel'].includes(spec.split(':')[0]) ? B : null].filter(Boolean))];
  const prices = await spot(symbols);
  if (symbols.some((s) => !prices[s])) return console.log('curator: could not read live prices, skipping');
  const nowSec = Number((await publicClient.getBlock()).timestamp);
  const m = buildMarket(spec, h.title, h.source, horizon, prices, nowSec);
  const { question, resolutionRule, ...rest } = m;
  console.log(`curator: publishing "${question}" from "${h.title}"`);
  return send('createMarket', [{ question, resolutionRule, ...rest }], { value: await read('BOND') });
}

async function housekeeping(markets) {
  // give the curator's bonds back once markets are settled, then pull them in
  for (let id = 0; id < markets.length; id++) {
    const m = markets[id];
    if (m.creator.toLowerCase() === account.address.toLowerCase() && (m.status === S.Resolved || m.status === S.Voided) && !m.bondReleased) {
      try { await send('releaseBond', [BigInt(id)]); } catch (e) { console.log(`  releaseBond ${id}: ${e.shortMessage || e.message}`); }
    }
  }
  const owed = await read('pendingWithdrawals', [account.address]);
  if (owed > 0n) { try { await send('withdraw', []); } catch (e) { console.log(`  withdraw: ${e.shortMessage || e.message}`); } }
}

async function runOnce() {
  const count = Number(await read('marketCount'));
  console.log(`keeper ${account.address} on ${CONTRACT}: ${count} markets`);
  const bal = await publicClient.getBalance({ address: account.address });
  console.log(`keeper gas balance: ${Number(bal) / 1e18} tBNB`);
  for (let id = 0; id < count; id++) {
    try {
      await step(BigInt(id));
    } catch (e) {
      console.log(`market ${id}: ${String(e.shortMessage || e.message).split('\n')[0]} (will retry next pass)`);
      await sleep(500);
    }
  }
  try {
    const markets = await Promise.all(Array.from({ length: Number(await read('marketCount')) }, (_, i) => read('getMarket', [BigInt(i)])));
    await housekeeping(markets);
    await curate(markets);
  } catch (e) {
    console.log(`curator: ${String(e.shortMessage || e.message).split('\n')[0]}`);
  }
}

// LOOP_MINUTES keeps the keeper working for a whole window (one GitHub trigger covers many passes).
const loopMinutes = Number(process.env.LOOP_MINUTES || 0);
const stopAt = Date.now() + loopMinutes * 60 * 1000;
do {
  await runOnce();
  if (loopMinutes && Date.now() < stopAt) await sleep(90_000);
} while (loopMinutes && Date.now() < stopAt);
console.log('keeper run done');
