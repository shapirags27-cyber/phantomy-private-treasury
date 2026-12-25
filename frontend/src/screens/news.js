import { state, esc, read, pub, tx, write, friendly, notify } from '../core.js';
import { head, needsWallet } from './util.js';
import { ico, CATS, CAT_LABEL, assetName } from '../ui.js';

// The keeper publishes live prices for every asset on the `data` branch (about every 4 minutes).
const BOARD = 'https://raw.githubusercontent.com/shapirags27-cyber/phantomy-private-treasury/data/prices.json';
const CG = { BTC: 'bitcoin', ETH: 'ethereum', SOL: 'solana', BNB: 'binancecoin', XRP: 'ripple', DOGE: 'dogecoin', ADA: 'cardano', AVAX: 'avalanche-2', LINK: 'chainlink', DOT: 'polkadot', SUI: 'sui', LTC: 'litecoin', NEAR: 'near' };
const BOARD_MAX_AGE = 15 * 60;

// Horizon = when the result is measured. Trading closes earlier (a quarter of the horizon, at least 10 minutes).
const WINDOWS = [
  [10800, '3 hours'],
  [86400, '24 hours'],
  [1800, '30 minutes (for demos)'],
];
const span = (s) => (s < 3600 ? `${s / 60} minutes` : s < 86400 ? `${s / 3600} hours` : `${s / 86400} day${s === 86400 ? '' : 's'}`);

const SETS = {
  crypto: ['BTC', 'ETH', 'SOL', 'BNB', 'XRP', 'DOGE', 'ADA', 'AVAX', 'LINK', 'DOT', 'SUI', 'LTC', 'NEAR'],
  finance: ['SPX', 'NDX', 'GOLD', 'OIL', 'DXY', 'US10Y', 'VIX'],
  tech: ['NVDA', 'AAPL', 'MSFT', 'GOOGL', 'AMZN', 'META', 'TSLA', 'NDX'],
  business: ['SPX', 'NDX', 'OIL', 'GOLD', 'AAPL', 'MSFT', 'AMZN', 'TSLA', 'NVDA'],
  world: ['OIL', 'GOLD', 'DXY', 'US10Y', 'SPX', 'VIX'],
};
// Priced all week almost around the clock. Everything else follows US stock hours.
const NEAR_24H = ['BTC', 'ETH', 'SOL', 'BNB', 'XRP', 'DOGE', 'ADA', 'AVAX', 'LINK', 'DOT', 'SUI', 'LTC', 'NEAR', 'GOLD', 'OIL', 'DXY', 'US10Y'];
const COMPANY = [
  [/nvidia|nvda/i, 'NVDA'], [/apple|iphone/i, 'AAPL'], [/microsoft|openai/i, 'MSFT'], [/google|alphabet|gemini/i, 'GOOGL'],
  [/amazon|aws/i, 'AMZN'], [/\bmeta\b|facebook|instagram/i, 'META'], [/tesla|musk/i, 'TSLA'],
];

// Rule-based drafting (no AI model in the browser). Each spec is kind:A:x
//   fall/rise:A:pct  -> price threshold     move:A:bps -> moves at least x bps either way     rel:A:B -> A beats B
const PLAYBOOKS = {
  crypto: [
    { test: /\b(fed|fomc|rate cuts?|rate hikes?|interest rates?|inflation|cpi|tariff|central bank|jobs report|recession)\b/i, drafts: ['move:BTC:200', 'fall:BTC:3', 'rel:ETH:BTC', 'move:ETH:300'] },
    { test: /\b(etf|sec |approval|approves|approved|regulat|lawsuit|court|ban|bill)\b/i, drafts: ['rise:BTC:2', 'rise:ETH:3', 'rel:SOL:ETH', 'move:BNB:300'] },
    { test: /\b(hack|exploit|breach|stolen|drained|outage|liquidat)\b/i, drafts: ['fall:BNB:3', 'fall:ETH:3', 'move:BTC:200'] },
  ],
  finance: [
    { test: /\b(fed|fomc|rate cuts?|rate hikes?|interest rates?|inflation|cpi|central bank|jobs report|recession)\b/i, drafts: ['move:SPX:100', 'rel:GOLD:SPX', 'move:US10Y:300', 'move:GOLD:100'] },
    { test: /\b(oil|opec|crude|energy|gas prices?)\b/i, drafts: ['move:OIL:200', 'rise:GOLD:1', 'fall:SPX:1'] },
    { test: /\b(dollar|yen|euro|currency|forex)\b/i, drafts: ['move:DXY:50', 'rel:GOLD:DXY', 'move:SPX:100'] },
    { test: /\b(crash|selloff|sell-off|volatility|panic|plunge)\b/i, drafts: ['rise:VIX:10', 'fall:SPX:1', 'rise:GOLD:1'] },
  ],
  tech: [
    { test: /\b(ai|chip|chips|semiconductor|gpu|data cent)/i, drafts: ['move:NVDA:300', 'rel:NVDA:NDX', 'rise:NVDA:2'] },
    { test: /\b(antitrust|regulat|lawsuit|court|ban|probe)\b/i, drafts: ['fall:NDX:1', 'move:NDX:150', 'rel:MSFT:NDX'] },
  ],
  business: [
    { test: /\b(earnings|profit|revenue|layoffs?|merger|acquisition|ipo|bankrupt)/i, drafts: ['move:SPX:100', 'rel:NDX:SPX', 'move:OIL:200'] },
    { test: /\b(tariff|trade|china|export|sanction)/i, drafts: ['fall:SPX:1', 'move:SPX:100', 'rel:NDX:SPX'] },
    { test: /\b(oil|energy|opec)\b/i, drafts: ['move:OIL:200', 'rise:GOLD:1'] },
  ],
  world: [
    { test: /\b(war|iran|israel|russia|ukraine|missile|attack|conflict|sanctions?|strait|troops)\b/i, drafts: ['move:OIL:200', 'rise:GOLD:1', 'rise:VIX:10'] },
    { test: /\b(tariff|trade|china|election|vote|government)\b/i, drafts: ['fall:SPX:1', 'move:DXY:50', 'move:SPX:100'] },
  ],
};
const FALLBACK = {
  crypto: ['move:BTC:200', 'rel:SOL:BTC', 'rise:ETH:2'],
  finance: ['move:SPX:100', 'rel:GOLD:SPX', 'move:OIL:200'],
  tech: ['rel:NVDA:NDX', 'move:NDX:150', 'move:AAPL:200'],
  business: ['move:SPX:100', 'rel:GOLD:SPX', 'move:OIL:200'],
  world: ['move:OIL:200', 'rise:GOLD:1', 'move:SPX:100'],
};

async function loadBoard(cat) {
  let board = null;
  try {
    const res = await fetch(`${BOARD}?t=${Date.now()}`, { cache: 'no-store' });
    if (res.ok) board = await res.json();
  } catch { /* handled below */ }
  const now = Math.floor(Date.now() / 1000);
  if (board?.prices && now - Number(board.updated) <= BOARD_MAX_AGE) return board;
  if (cat === 'crypto') {
    // Crypto can still be priced straight from CoinGecko when the board is late.
    const res = await fetch(`https://api.coingecko.com/api/v3/simple/price?ids=${Object.values(CG).join(',')}&vs_currencies=usd`);
    if (!res.ok) throw new Error('Could not load live prices. Try again in a minute.');
    const d = await res.json();
    return { updated: now, prices: Object.fromEntries(Object.entries(CG).map(([s, id]) => [s, d[id]?.usd])), asOf: {} };
  }
  throw new Error('Live prices for this topic are not available right now. The resolver refreshes them every few minutes, so try again shortly.');
}

const fmtP = (sym, n) => (sym === 'US10Y' ? `${n.toFixed(3)}%` : `$${n.toLocaleString('en-US', { maximumFractionDigits: n < 10 ? 4 : 2 })}`);

/** Is this asset trading right now? Crypto, gold, oil, the dollar and yields almost always; the rest follow the US stock session. */
function tradingNow(sym, board, nowS) {
  if (CG[sym]) return true;
  const last = Number(board.asOf?.[sym]);
  return Number.isFinite(last) && nowS - last <= 20 * 60;
}

function makeDraft(spec, board, w, cat) {
  const [kind, A, x] = spec.split(':');
  const P = board.prices;
  const nameA = assetName(A);
  const baseline = P[A];
  const source = CG[A] ? 'CoinGecko, cross-checked with Coinbase where it can' : 'Yahoo Finance (a single source)';
  const tail = `The keeper reads ${source} and posts the numbers as evidence. It also re-checks the starting prices; if they are off by more than 3% the market is refunded. Anyone can dispute within the dispute window.`;
  const common = { sym: A, baseline, asset2: '', baseline2: 0, kind: 0, target: 0, bps: 0, yesIfBelow: false, cat };
  if (kind === 'fall' || kind === 'rise') {
    const pct = Number(x);
    const target = baseline * (kind === 'fall' ? 1 - pct / 100 : 1 + pct / 100);
    return {
      ...common, target, yesIfBelow: kind === 'fall',
      q: `Will ${nameA} ${kind} at least ${pct}% within ${span(w)}?`,
      r: `${nameA} was ${fmtP(A, baseline)} when this market was created. YES if its price ${span(w)} later is ${kind === 'fall' ? 'below' : 'at or above'} ${fmtP(A, target)}. Otherwise NO. ${tail}`,
    };
  }
  if (kind === 'move') {
    const bps = Number(x);
    return {
      ...common, kind: 2, bps,
      q: `Will ${nameA} move at least ${bps / 100}% (up or down) within ${span(w)}?`,
      r: `${nameA} was ${fmtP(A, baseline)} when this market was created. YES if its price ${span(w)} later differs from that by ${bps / 100}% or more in either direction. Otherwise NO. ${tail}`,
    };
  }
  const B = x;
  return {
    ...common, kind: 1, asset2: B, baseline2: P[B],
    q: `Will ${nameA} outperform ${assetName(B)} over the next ${span(w)}?`,
    r: `${nameA} was ${fmtP(A, baseline)} and ${assetName(B)} was ${fmtP(B, P[B])} when this market was created. YES if ${A}'s percentage change over ${span(w)} is greater than ${B}'s. Otherwise NO. ${tail}`,
  };
}

const todayStr = () => new Date().toISOString().slice(0, 10);

export async function mount(root) {
  let bond = 20000000000000000n;
  try { bond = await read('BOND'); } catch { /* default */ }
  const bondText = `${Number(bond) / 1e18} tBNB`;
  let cat = 'crypto';

  root.innerHTML = `
    ${head('Create a market', 'Paste a headline in any topic. You get price markets backed by live data, and the Phorva resolver settles them automatically.')}
    <div class="stack">
      <section class="card">
        <h2>Topic</h2>
        <div class="tabs" id="catpick" role="group" aria-label="Topic" style="margin-top:10px"></div>
        <label for="headline">Headline or news link</label>
        <textarea id="headline" placeholder="Federal Reserve cuts interest rates by 25 basis points"></textarea>
        <label for="window">Result is measured after</label>
        <select id="window">${WINDOWS.map(([sec, l], i) => `<option value="${sec}" ${i === 0 ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>
        <p class="hint" id="topicHint"></p>
        <div class="row" style="margin-top:14px"><button class="btn primary" id="draft">${ico('spark', 16)}Draft markets</button></div>
        <div id="err"></div>
        <p class="hint">Publishing locks a ${esc(bondText)} bond that you get back once the market settles. Spam or unresolvable markets can lose it. Phorva also publishes about six markets a day by itself from live news.</p>
      </section>
      <section class="card" id="draftCard" hidden>
        <h2>Draft markets</h2>
        <p class="lede" id="who"></p>
        <div id="drafts"></div>
      </section>
      <details class="card fold" id="manual">
        <summary>Write your own question instead</summary>
        <p class="lede" style="margin-top:8px">For questions that have no price, like an announcement. The Phorva resolver settles it by hand with a cited source. If nobody resolves it within 7 days, everyone is refunded.</p>
        <label for="tq">Question (must be answerable with yes or no)</label>
        <textarea id="tq" style="min-height:70px" placeholder="Will the central bank announce a rate cut by 30 Jan?"></textarea>
        <label for="tr">How it resolves</label>
        <textarea id="tr" placeholder="YES if the bank's official statement announces a cut on or before 30 Jan. Otherwise NO."></textarea>
        <div class="row" style="margin-top:14px"><button class="btn" id="pubText" ${state.account ? '' : 'disabled'}>Publish on-chain</button></div>
      </details>
      ${needsWallet()}
    </div>`;

  const win = root.querySelector('#window');
  // opened from the news page: #/news?c=crypto&h=<headline>
  try {
    const qs = new URLSearchParams((location.hash.split('?')[1] || ''));
    const h = (qs.get('h') || '').slice(0, 240);
    const c = qs.get('c');
    if (c && SETS[c]) cat = c;
    if (h) root.querySelector('#headline').value = h;
  } catch { /* ignore */ }
  const drawTopic = () => {
    root.querySelector('#catpick').innerHTML = CATS.filter(([id]) => id !== 'all')
      .map(([id, label]) => `<button class="tab" data-c="${id}" aria-pressed="${cat === id}">${esc(label)}</button>`).join('');
    root.querySelector('#topicHint').textContent = `Drafts come from simple rules in your browser, not an AI model. They start from live prices of ${SETS[cat].map(assetName).slice(0, 6).join(', ')} and more.`;
    root.querySelector('#draftCard').hidden = true;
  };
  drawTopic();
  root.querySelector('#catpick').addEventListener('click', (e) => {
    const b = e.target.closest('[data-c]');
    if (!b) return;
    cat = b.dataset.c;
    drawTopic();
  });

  const publish = (btn, w, input) =>
    tx('Publish market', async () => {
      const now = (await pub.getBlock()).timestamp;
      const closeAfter = BigInt(Math.max(600, Math.floor(w / 4)));
      return write('createMarket', [{ ...input, closeTime: now + closeAfter, resolveAfter: now + BigInt(w) }], bond);
    }).then((hash) => {
      if (hash) {
        btn.disabled = true;
        btn.textContent = 'Published';
        notify('Market published. <a href="#/markets">Open Markets</a>', 'ok');
      }
    });

  root.querySelector('#pubText').addEventListener('click', (ev) => {
    const q = root.querySelector('#tq').value.trim();
    const r = root.querySelector('#tr').value.trim();
    if (q.length < 10 || r.length < 10) return notify('Write a question and a resolution rule first.', 'err');
    const w = Number(win.value) < 86400 ? 86400 : Number(win.value);
    publish(ev.currentTarget, w, {
      question: q.slice(0, 240), resolutionRule: `${r} Resolved by the Phorva resolver with a cited source. If nobody resolves it within 7 days everyone is refunded.`,
      newsSource: `User | ${todayStr()} | ${cat}/user | ${q.slice(0, 120)}`, asset: '', asset2: '', kind: 0,
      baselinePrice: 0n, baselinePrice2: 0n, targetPrice: 0n, yesIfBelow: false,
    });
  });

  root.querySelector('#draft').addEventListener('click', async () => {
    const headline = root.querySelector('#headline').value.trim();
    const err = root.querySelector('#err');
    if (headline.length < 8) {
      err.innerHTML = '<p class="err-text">Paste a full headline so the drafts make sense.</p>';
      return;
    }
    err.innerHTML = '';
    const w = Number(win.value);
    const source = `User | ${todayStr()} | ${cat}/user | ${headline.slice(0, 120)}`;
    root.querySelector('#draftCard').hidden = false;
    root.querySelector('#who').textContent = state.account
      ? `Publishing needs ${bondText} (refundable) plus a little gas.`
      : 'Connect your wallet to publish. You can read the drafts first.';
    root.querySelector('#drafts').innerHTML = '<p class="empty">Loading live prices…</p>';

    let board;
    try {
      board = await loadBoard(cat);
    } catch (e) {
      root.querySelector('#draftCard').hidden = true;
      err.innerHTML = `<p class="err-text">${esc(friendly(e))}</p>`;
      return;
    }
    const nowS = Math.floor(Date.now() / 1000);
    let specs = [...(PLAYBOOKS[cat].find((p) => p.test.test(headline))?.drafts ?? FALLBACK[cat])];
    if (cat === 'tech' || cat === 'business') {
      const co = COMPANY.find(([re]) => re.test(headline))?.[1];
      if (co) specs = [`move:${co}:300`, `rel:${co}:NDX`, ...specs.filter((s) => !s.includes(co))];
    }
    const symsOf = (sp) => sp.split(':').slice(1).filter((t) => Number.isNaN(Number(t)));
    const usable = (sp) => symsOf(sp).every((t) => board.prices[t] > 0 && tradingNow(t, board, nowS));
    const stocksOpenUntilClose = (sp) => {
      // A short market on a stock must finish while the US session is still open (21:00 UTC).
      const syms = symsOf(sp);
      if (syms.every((t) => NEAR_24H.includes(t)) || w > 10800) return true;
      const d = new Date();
      const close = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 20, 55) / 1000;
      return nowS + w <= close;
    };
    specs = [...new Set(specs)].filter((sp) => usable(sp) && stocksOpenUntilClose(sp));
    if (!specs.length) {
      root.querySelector('#draftCard').hidden = true;
      err.innerHTML = `<p class="err-text">Those markets are closed or would close before the result. Stocks and indexes trade Monday to Friday, about 14:30 to 21:00 UTC. Oil and gold are closed at weekends. Pick another topic, try during trading hours, or choose a 24 hour window.</p>`;
      return;
    }
    const items = specs.map((sp) => makeDraft(sp, board, w, cat));
    root.querySelector('#drafts').innerHTML = items
      .map(
        (m, i) => `<div class="draft">
          <span class="cat cat-${cat}" style="justify-self:start">${esc(CAT_LABEL[cat])}</span>
          <h3>${esc(m.q)}</h3>
          <p class="rule">${esc(m.r)}</p>
          <div class="row"><button class="btn small primary" data-i="${i}" ${state.account ? '' : 'disabled'}>Publish on-chain</button></div>
        </div>`,
      )
      .join('');
    root.querySelectorAll('[data-i]').forEach((btn) =>
      btn.addEventListener('click', () => {
        const m = items[+btn.dataset.i];
        const e8 = (n) => BigInt(Math.round(n * 1e8));
        publish(btn, w, {
          question: m.q, resolutionRule: m.r, newsSource: source, asset: m.sym, asset2: m.asset2, kind: m.kind,
          baselinePrice: e8(m.baseline), baselinePrice2: m.baseline2 ? e8(m.baseline2) : 0n,
          targetPrice: m.kind === 2 ? BigInt(m.bps) : m.kind === 0 ? e8(m.target) : 0n, yesIfBelow: m.yesIfBelow,
        });
      }),
    );
  });
}
