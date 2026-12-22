// Phorva Veil keeper: the automated resolver.
// Each run walks every market and does whatever is due:
//   Open past closeTime      -> closeMarket (pool totals become publicly decryptable)
//   Closed                   -> public decrypt (KMS-signed) -> finalizeMarket
//   Finalized past measure   -> read the LIVE price from two sources, propose YES/NO with the evidence
//   Proposed past dispute    -> finalizeResult
// Rules are deterministic: YES iff price(asset) at resolveAfter >= targetPrice (or < targetPrice when yesIfBelow). No free-form AI judgment on money.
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
const MAX_SOURCE_GAP = 0.01; // two sources must agree within 1%
const MAX_SAMPLE_AGE = 15 * 60; // price sample must be within 15 min of the measurement time

const read = (fn, args = []) => publicClient.readContract({ address: CONTRACT, abi: art.abi, functionName: fn, args });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function send(functionName, args) {
  const hash = await walletClient.writeContract({
    address: CONTRACT, abi: art.abi, functionName, args, account, chain,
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
    const { price, evidence } = await priceAt(m.asset, Number(m.resolveAfter));
    const scaled = BigInt(Math.round(price * 1e8));
    const yes = m.yesIfBelow ? scaled < m.targetPrice : scaled >= m.targetPrice;
    const text = `${m.asset}=${price} ${m.yesIfBelow ? 'below' : 'at/above'} ${Number(m.targetPrice) / 1e8} -> ${yes ? 'YES' : 'NO'} | ${evidence}`;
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
}

// LOOP_MINUTES keeps the keeper working for a whole window (one GitHub trigger covers many passes).
const loopMinutes = Number(process.env.LOOP_MINUTES || 0);
const stopAt = Date.now() + loopMinutes * 60 * 1000;
do {
  await runOnce();
  if (loopMinutes && Date.now() < stopAt) await sleep(90_000);
} while (loopMinutes && Date.now() < stopAt);
console.log('keeper run done');
