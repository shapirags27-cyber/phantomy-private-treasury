import { state, esc, read, pub, tx, write, friendly, notify } from '../core.js';
import { head, needsWallet } from './util.js';
import { ico, CATS, CAT_LABEL, assetName } from '../ui.js';

// The keeper publishes live prices for every asset on the `data` branch (about every 4 minutes).
const BOARD = 'https://raw.githubusercontent.com/shapirags27-cyber/phantomy-private-treasury/data/prices.json';
const CG = { BTC: 'bitcoin', ETH: 'ethereum', SOL: 'solana', BNB: 'binancecoin', XRP: 'ripple', DOGE: 'dogecoin', ADA: 'cardano', AVAX: 'avalanche-2', LINK: 'chainlink', DOT: 'polkadot', SUI: 'sui', LTC: 'litecoin', NEAR: 'near' };
const BOARD_MAX_AGE = 15 * 60;
const FIXTURES = 'https://raw.githubusercontent.com/shapirags27-cyber/phantomy-private-treasury/data/fixtures.json';
const LEAGUE_NAME = { EPL: 'Premier League', LAL: 'La Liga', BUN: 'Bundesliga', SEA: 'Serie A', LI1: 'Ligue 1', MLS: 'MLS', ERE: 'Eredivisie', POR: 'Primeira Liga' };

// Horizon = when the result is measured. Trading closes earlier (a quarter of the horizon, at least 10 minutes).
const WINDOWS = [
  [10800, '3 hours'],
  [86400, '24 hours'],
  [259200, '3 days'],
  [1800, '30 minutes (for demos)'],
];
const span = (s) => (s < 3600 ? `${s / 60} minutes` : s < 86400 ? `${s / 3600} hours` : `${s / 86400} day${s === 86400 ? '' : 's'}`);

const SETS = {
  crypto: ['BTC', 'ETH', 'SOL', 'BNB', 'XRP', 'DOGE', 'ADA', 'AVAX', 'LINK', 'DOT', 'SUI', 'LTC', 'NEAR'],
  finance: ['SPX', 'NDX', 'GOLD', 'OIL', 'DXY', 'US10Y', 'VIX'],
  tech: ['NVDA', 'AAPL', 'MSFT', 'GOOGL', 'AMZN', 'META', 'TSLA', 'NDX'],
  business: ['SPX', 'NDX', 'OIL', 'GOLD', 'AAPL', 'MSFT', 'AMZN', 'TSLA', 'NVDA'],
  world: ['OIL', 'GOLD', 'DXY', 'US10Y', 'SPX', 'VIX'],
  sports: [],
};
// Priced all week almost around the clock. Everything else follows US stock hours.
const NEAR_24H = ['BTC', 'ETH', 'SOL', 'BNB', 'XRP', 'DOGE', 'ADA', 'AVAX', 'LINK', 'DOT', 'SUI', 'LTC', 'NEAR', 'GOLD', 'OIL', 'DXY', 'US10Y'];
const COMPANY = [
  [/nvidia|nvda/i, 'NVDA'], [/apple|iphone/i, 'AAPL'], [/microsoft|openai/i, 'MSFT'], [/google|alphabet|gemini/i, 'GOOGL'],
  [/amazon|aws/i, 'AMZN'], [/\bmeta\b|facebook|instagram/i, 'META'], [/tesla|musk/i, 'TSLA'],
];

// Rule-based drafting (no AI model in the browser). Each spec is kind:A[:B]
//   above/below:A -> price level in a round number     rel:A:B -> A beats B     move:A -> moves at least N% either way
// Only price questions can be settled automatically, so every draft is a price question tied to the news event.
const BPS = {"BTC":[120,250],"ETH":[150,300],"SOL":[200,400],"BNB":[120,250],"XRP":[200,400],"DOGE":[250,500],"ADA":[220,450],"AVAX":[220,450],"LINK":[220,450],"DOT":[220,450],"SUI":[250,500],"LTC":[180,380],"NEAR":[250,500],"SPX":[40,100],"NDX":[60,140],"VIX":[500,1000],"GOLD":[40,100],"OIL":[80,200],"DXY":[20,50],"US10Y":[100,250],"NVDA":[150,300],"AAPL":[80,180],"MSFT":[80,180],"GOOGL":[90,200],"AMZN":[100,220],"META":[120,250],"TSLA":[200,400]};
const FX24 = ['GOLD', 'OIL', 'DXY', 'US10Y'];
const TOPICS = [
  { tag: 'Earnings watch', test: /\b(earnings|quarterly results|revenue|profit|ipo|merger|acquisition|acquire|layoffs?|job cuts)\b/i, drafts: ['above:{CO}', 'rel:{CO}:NDX', 'below:{CO}', 'move:{CO}'] },
  { tag: 'AI boom', test: /\b(nvidia|nvda|chips?|semiconductors?|ai|artificial intelligence|gpu|data centers?|openai)\b/i, drafts: ['rel:NVDA:NDX', 'above:NVDA', 'above:MSFT', 'rel:NVDA:TSLA', 'above:NDX'] },
  { tag: 'Ceasefire watch', test: /\b(ceasefire|truce|peace talks?|peace deal|peace plan|armistice)\b/i, drafts: ['below:OIL', 'below:GOLD', 'above:SPX', 'rel:SPX:GOLD', 'below:VIX'] },
  { tag: 'Oil and conflict', test: /\b(oil|opec|crude|brent|energy|gas prices?|iran|israel|gaza|russia|ukraine|war|sanctions?|shipping|red sea|strait|missile|attack|conflict|troops)\b/i, drafts: ['above:OIL', 'below:OIL', 'above:GOLD', 'rel:GOLD:SPX', 'rel:OIL:GOLD', 'above:VIX'] },
  { tag: 'Rate decision', test: /\b(fed|fomc|rate cuts?|rate hikes?|interest rates?|inflation|cpi|central bank|jobs report|unemployment|payrolls?|recession|gdp)\b/i, drafts: ['above:SPX', 'below:US10Y', 'rel:BTC:GOLD', 'above:BTC', 'below:DXY', 'above:GOLD', 'rel:BTC:SPX', 'above:NDX', 'above:ETH'] },
  { tag: 'Trade war', test: /\b(tariffs?|trade war|trade deal|trade talks|china|export controls?|trade)\b/i, drafts: ['below:SPX', 'rel:NDX:SPX', 'above:GOLD', 'above:DXY', 'below:OIL'] },
  { tag: 'Dollar watch', test: /\b(dollar|yen|euro|currency|currencies|forex|devaluation)\b/i, drafts: ['above:DXY', 'below:DXY', 'rel:GOLD:DXY', 'above:GOLD'] },
  { tag: 'Bond market', test: /\b(bonds?|yields?|treasur(?:y|ies)|debt ceiling|deficit)\b/i, drafts: ['below:US10Y', 'above:US10Y', 'below:DXY', 'above:SPX'] },
  { tag: 'Market fear', test: /\b(volatility|sell-?off|crash|plunge|tumble|slump|panic|rout)\b/i, drafts: ['above:VIX', 'below:SPX', 'rel:GOLD:SPX', 'below:VIX'] },
  { tag: 'Safe haven', test: /\b(gold|silver|safe haven)\b/i, drafts: ['above:GOLD', 'below:GOLD', 'rel:GOLD:SPX', 'rel:GOLD:BTC'] },
  { tag: 'Stocks', test: /\b(stocks?|wall street|shares|dow|s&p|nasdaq|markets? (?:rally|close|open))\b/i, drafts: ['above:SPX', 'above:NDX', 'rel:NDX:SPX', 'below:SPX'] },
  { tag: 'Antitrust and courts', cats: ['tech', 'business'], test: /\b(antitrust|regulat\w*|lawsuit|court|ban|probe)\b/i, drafts: ['below:NDX', 'rel:MSFT:NDX', 'above:NDX'] },
  { tag: 'Crypto regulation', cats: ['crypto'], test: /\b(etf|sec|approval|approves|approved|regulat\w*|lawsuit|court|ban|bill)\b/i, drafts: ['above:ETH', 'rel:SOL:ETH', 'above:XRP', 'rel:ADA:ETH', 'above:SOL', 'above:LINK', 'rel:BTC:GOLD'] },
  { tag: 'Stablecoins', cats: ['crypto'], test: /\b(stablecoins?|tether|usdt|usdc|circle)\b/i, drafts: ['rel:SOL:ETH', 'above:BNB', 'rel:ETH:BTC', 'above:SOL'] },
  { tag: 'Memecoins', cats: ['crypto'], test: /\b(memecoins?|meme coins?|doge\w*|bonk|shib\w*|pepe)\b/i, drafts: ['above:DOGE', 'below:DOGE', 'rel:DOGE:BTC'] },
  { tag: 'Bitcoin treasuries', cats: ['crypto'], test: /\b(treasur(?:y|ies)|strategy|microstrategy|saylor|etf (?:inflows?|outflows?)|institutional)\b/i, drafts: ['above:BTC', 'rel:BTC:GOLD', 'rel:BTC:SPX', 'below:BTC'] },
  { tag: 'Security incident', cats: ['crypto'], test: /\b(hack\w*|exploit\w*|breach\w*|stolen|drain\w*|outage|liquidat\w*)\b/i, drafts: ['below:ETH', 'below:SOL', 'rel:BNB:ETH', 'below:LINK', 'below:AVAX'] },
];
const FALLBACK = {
  crypto: ['above:BTC', 'rel:SOL:ETH', 'below:ETH', 'rel:ADA:SOL', 'above:SOL'],
  finance: ['above:SPX', 'below:GOLD', 'rel:NDX:SPX', 'below:US10Y', 'rel:GOLD:SPX'],
  tech: ['above:NVDA', 'rel:NVDA:NDX', 'above:MSFT', 'below:AAPL', 'rel:AAPL:MSFT'],
  business: ['above:AMZN', 'below:TSLA', 'above:OIL', 'rel:TSLA:NDX', 'rel:OIL:GOLD'],
  world: ['below:OIL', 'above:GOLD', 'rel:GOLD:SPX', 'above:VIX', 'below:DXY'],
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
const UNIT = { GOLD: ' per ounce', OIL: ' per barrel' };
/** A round level, e.g. $102,000 or $0.65, shown without clutter. */
function fmtLevel(sym, n) {
  if (sym === 'US10Y') return `${n.toFixed(2)}%`;
  if (['SPX', 'NDX', 'DXY', 'VIX'].includes(sym)) return `${n >= 1000 ? Math.round(n).toLocaleString('en-US') : n.toFixed(2)} points`;
  const num = n >= 1000 ? Math.round(n).toLocaleString('en-US') : n >= 1 ? String(+n.toFixed(3)) : n.toFixed(6).replace(/0+$/, '');
  return `$${num}${UNIT[sym] || ''}`;
}
function niceLevel(price, bps, dir) {
  const raw = (price * bps) / 10000 / 2;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * mag).filter((x) => x <= raw).pop() || mag;
  const t = price * (1 + (dir * bps * 0.8) / 10000);
  return Number(((dir > 0 ? Math.ceil(t / step) : Math.floor(t / step)) * step).toPrecision(6));
}
const bpsFor = (A, w) => {
  const b = (BPS[A] || [150, 300])[w >= 86400 ? 1 : 0] * (w >= 259200 ? 1.7 : 1);
  return w >= 259200 ? Math.round(b / 10) * 10 : Math.round(b);
};
// Open now AND at the measurement time, like the resolver requires (US stocks 14:35-19:55 UTC, gold/oil/dollar/yields Mon-Fri).
function openAt(sym, ts) {
  if (CG[sym]) return true;
  const d = new Date(ts * 1000);
  const dow = d.getUTCDay();
  const mins = d.getUTCHours() * 60 + d.getUTCMinutes();
  if (dow === 0 || dow === 6) return false;
  if (!FX24.includes(sym)) return mins >= 14 * 60 + 35 && mins <= 19 * 60 + 55;
  return !(dow === 5 && mins > 20 * 60 + 55);
}

/** Is this asset trading right now? Crypto, gold, oil, the dollar and yields almost always; the rest follow the US stock session. */
function tradingNow(sym, board, nowS) {
  if (CG[sym]) return true;
  const last = Number(board.asOf?.[sym]);
  return Number.isFinite(last) && nowS - last <= 20 * 60;
}

function makeDraft(spec, board, w, cat, tag) {
  const [kind, A, B] = spec.split(':');
  const P = board.prices;
  const nameA = assetName(A);
  const baseline = P[A];
  const bps = bpsFor(A, w);
  const lead = tag ? `${tag}: will` : 'Will';
  const source = CG[A] ? 'CoinGecko, cross-checked with Coinbase where it can' : 'Yahoo Finance (a single source)';
  const tail = `The keeper reads ${source} and posts the numbers as evidence. It also re-checks the starting prices; if they are off by more than 3% the market is refunded. Anyone can dispute within the dispute window.`;
  const common = { sym: A, baseline, asset2: '', baseline2: 0, kind: 0, target: 0, bps: 0, yesIfBelow: false, cat };
  if (kind === 'above' || kind === 'below') {
    const target = niceLevel(baseline, bps, kind === 'above' ? 1 : -1);
    return {
      ...common, target, yesIfBelow: kind === 'below',
      q: `${lead} ${nameA} be ${kind} ${fmtLevel(A, target)} in ${span(w)}?`.slice(0, 270),
      r: `${nameA} was ${fmtP(A, baseline)} when this market was created. YES if its price ${span(w)} later is ${kind === 'below' ? 'below' : 'at or above'} ${fmtLevel(A, target)}. Otherwise NO. ${tail}`,
    };
  }
  if (kind === 'move') {
    return {
      ...common, kind: 2, bps,
      q: `${lead} ${nameA} move at least ${bps / 100}% (up or down) within ${span(w)}?`.slice(0, 270),
      r: `${nameA} was ${fmtP(A, baseline)} when this market was created. YES if its price ${span(w)} later differs from that by ${bps / 100}% or more in either direction. Otherwise NO. ${tail}`,
    };
  }
  return {
    ...common, kind: 1, asset2: B, baseline2: P[B],
    q: `${lead} ${nameA} outperform ${assetName(B)} over the next ${span(w)}?`.slice(0, 270),
    r: `${nameA} was ${fmtP(A, baseline)} and ${assetName(B)} was ${fmtP(B, P[B])} when this market was created. YES if ${A}'s percentage change over ${span(w)} is greater than ${B}'s. Otherwise NO. ${tail}`,
  };
}

const todayStr = () => new Date().toISOString().slice(0, 10);

export async function mount(root) {
  let bond = 5000000000000000n;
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
        <p class="hint">Publishing locks a ${esc(bondText)} bond that you get back once the market settles. Spam or unresolvable markets can lose it. Every market here settles automatically from a public data source. An automated curator also publishes about six markets a day from live news headlines, including Fed decisions, inflation, jobs and earthquakes.</p>
      </section>
      <section class="card" id="draftCard" hidden>
        <h2>Draft markets</h2>
        <p class="lede" id="who"></p>
        <div id="drafts"></div>
      </section>
      <section class="card" id="sportCard" hidden>
        <h2>Football matches</h2>
        <p class="lede">Pick an upcoming match. Every market on it settles automatically from live match data: result, goals, shots, red cards, substitutions and scorers.</p>
        <div id="fixtureList"></div>
      </section>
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
  const drawSports = async () => {
    const box = root.querySelector('#fixtureList');
    box.innerHTML = '<p class="empty">Loading matches…</p>';
    let data;
    try {
      const res = await fetch(`${FIXTURES}?t=${Math.floor(Date.now() / 120000)}`);
      if (!res.ok) throw new Error('no board');
      data = await res.json();
    } catch { box.innerHTML = '<p class="empty">Match list is not published yet. It appears once the resolver has loaded fixtures, usually within minutes.</p>'; return; }
    const nowS = Math.floor(Date.now() / 1000);
    const hl = root.querySelector('#headline').value.toLowerCase().replace(/\bman (utd|united)\b/g, 'manchester united').replace(/\bman city\b/g, 'manchester city');
    const hit = (f) => [f.home, f.away].some((t) => t.toLowerCase().split(' ').some((w) => w.length >= 6 && !['united', 'athletic', 'borussia', 'sporting'].includes(w) && hl.includes(w)) || (hl && hl.includes(t.toLowerCase())));
    const list = (data.fixtures || []).filter((f) => f.ts > nowS + 600).sort((a, b) => (hit(b) - hit(a)) || a.ts - b.ts);
    if (!list.length) { box.innerHTML = '<p class="empty">No upcoming matches in the next 3 days.</p>'; return; }
    box.innerHTML = list.map((f, i) => `<button class="card fixture" data-f="${i}" style="width:100%;text-align:left;margin-top:8px">
        <strong>${esc(f.home)} vs ${esc(f.away)}</strong><br><span class="hint">${esc(LEAGUE_NAME[f.league] || f.league)} · ${esc(new Date(f.ts * 1000).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' }))}${hit(f) ? ' · mentioned in your headline' : ''}</span>
      </button><div id="fx${i}" hidden></div>`).join('');
    box.querySelectorAll('[data-f]').forEach((b) => b.addEventListener('click', () => {
      const f = list[+b.dataset.f];
      const el = box.querySelector(`#fx${b.dataset.f}`);
      if (!el.hidden) { el.hidden = true; return; }
      el.hidden = false;
      el.innerHTML = `<p class="lede">${state.account ? `Publishing needs ${esc(bondText)} (refundable) plus a little gas.` : 'Connect your wallet to publish. You can read the drafts first.'}</p>` + f.drafts.map((d, j) => `<div class="draft">
          <span class="cat cat-sports" style="justify-self:start">Sports</span>
          <h3>${esc(d.question)}</h3>
          <p class="rule">${esc(d.rule)}</p>
          <div class="row"><button class="btn small primary" data-d="${j}" ${state.account ? '' : 'disabled'}>Publish on-chain</button></div>
        </div>`).join('');
      el.querySelectorAll('[data-d]').forEach((pb) => pb.addEventListener('click', () => {
        const d = f.drafts[+pb.dataset.d];
        tx('Publish market', async () => {
          const now = (await pub.getBlock()).timestamp;
          if (BigInt(d.close) <= now + 60n) throw new Error('This match has started, so betting on it is closed. Pick another match.');
          return write('createMarket', [{
            question: d.question, resolutionRule: d.rule, newsSource: `User | ${todayStr()} | sports/user | ${f.home} vs ${f.away}`.slice(0, 690),
            asset: d.asset, asset2: d.asset2, kind: 0, baselinePrice: 0n, baselinePrice2: 0n,
            targetPrice: BigInt(d.target), yesIfBelow: d.below, closeTime: BigInt(d.close), resolveAfter: BigInt(d.resolve),
          }], bond);
        }).then((hash) => { if (hash) { pb.disabled = true; pb.textContent = 'Published'; notify('Market published. <a href="#/markets">Open Markets</a>', 'ok'); } });
      }));
    }));
  };
  const drawTopic = () => {
    const sport = cat === 'sports';
    for (const sel of ['#window', '#draft', 'label[for="window"]']) { const el = root.querySelector(sel); if (el) el.hidden = sport; }
    root.querySelector('#sportCard').hidden = !sport;
    root.querySelector('#catpick').innerHTML = CATS.filter(([id]) => id !== 'all')
      .map(([id, label]) => `<button class="tab" data-c="${id}" aria-pressed="${cat === id}">${esc(label)}</button>`).join('');
    root.querySelector('#topicHint').textContent = sport ? 'Match markets are read from live ESPN match data by the Phorva resolver.' : `Drafts come from simple rules in your browser, not an AI model. They start from live prices of ${SETS[cat].map(assetName).slice(0, 6).join(', ')} and more.`;
    root.querySelector('#draftCard').hidden = true;
    if (sport) drawSports();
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
    const co = COMPANY.find(([re]) => re.test(headline))?.[1];
    const tagged = [];
    for (const t of TOPICS) {
      if (t.cats && !t.cats.includes(cat)) continue;
      if (!t.test.test(headline)) continue;
      for (const d of t.drafts) tagged.push([d.replaceAll('{CO}', co || 'SPX'), t.tag]);
    }
    if (co) tagged.unshift([`above:${co}`, 'Company news'], [`rel:${co}:NDX`, 'Company news']);
    FALLBACK[cat].forEach((d) => tagged.push([d, '']));
    const symsOf = (sp) => sp.split(':').slice(1);
    const usable = (sp) => symsOf(sp).every((t) => board.prices[t] > 0 && BPS[t] && tradingNow(t, board, nowS) && openAt(t, nowS + w));
    const seen = new Set();
    const perAsset = {};
    let picked = [];
    for (const [sp, tag] of tagged) {
      if (seen.has(sp)) continue;
      seen.add(sp);
      const [k, A, B] = sp.split(':');
      if (k === 'rel' && A === B) continue;
      if (cat === 'crypto' && !symsOf(sp).every((t) => CG[t])) continue;
      if (!usable(sp)) continue;
      if ((perAsset[A] || 0) >= 2) continue; // spread across assets
      perAsset[A] = (perAsset[A] || 0) + 1;
      picked.push([sp, tag]);
      if (picked.length >= 6) break;
    }
    let specs = picked.map((x) => x[0]);
    const tags = Object.fromEntries(picked);
    if (!specs.length) {
      root.querySelector('#draftCard').hidden = true;
      err.innerHTML = `<p class="err-text">Those markets are closed or would close before the result. Stocks and indexes trade Monday to Friday, about 14:30 to 21:00 UTC. Oil and gold are closed at weekends. Pick another topic, try during trading hours, or choose a 24 hour window.</p>`;
      return;
    }
    const items = specs.map((sp) => makeDraft(sp, board, w, cat, tags[sp]));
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
