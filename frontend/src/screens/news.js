import { state, esc, read, pub, tx, write, friendly, notify } from '../core.js';
import { head, needsWallet } from './util.js';
import { ico, CATS, CAT_LABEL } from '../ui.js';

// Horizon = when the result is measured. Trading closes earlier (a quarter of the horizon, at least 10 minutes),
// so nobody can trade once the answer is mostly visible.
const WINDOWS = [
  [10800, '3 hours'],
  [86400, '24 hours'],
  [1800, '30 minutes (for demos)'],
];
const span = (s) => (s < 3600 ? `${s / 60} minutes` : s < 86400 ? `${s / 3600} hours` : `${s / 86400} day${s === 86400 ? '' : 's'}`);
const ASSETS = {
  BTC: ['Bitcoin', 'bitcoin'],
  ETH: ['Ethereum', 'ethereum'],
  SOL: ['Solana', 'solana'],
  BNB: ['BNB', 'binancecoin'],
};

// Rule-based drafting (no AI model in the browser). Each spec is kind:A:x
//   fall/rise:A:pct  -> price threshold     move:A:bps -> moves at least x bps either way     rel:A:B -> A beats B
const PLAYBOOKS = [
  { test: /\b(fed|fomc|rate cuts?|rate hikes?|interest rates?|inflation|cpi|tariff|central bank|jobs report|recession)\b/i,
    drafts: ['move:BTC:200', 'fall:BTC:3', 'rel:ETH:BTC', 'move:ETH:300'] },
  { test: /\b(etf|sec |approval|approves|approved|regulat|lawsuit|court|ban|bill)\b/i,
    drafts: ['rise:BTC:2', 'rise:ETH:3', 'rel:SOL:ETH', 'move:BNB:300'] },
  { test: /\b(hack|exploit|breach|stolen|drained|outage|liquidat)\b/i,
    drafts: ['fall:BNB:3', 'fall:ETH:3', 'move:BTC:200'] },
];
const FALLBACK = ['move:BTC:200', 'rel:SOL:BTC', 'rise:ETH:2'];

async function livePrices() {
  const ids = Object.values(ASSETS).map((a) => a[1]).join(',');
  const res = await fetch(`https://api.coingecko.com/api/v3/simple/price?ids=${ids}&vs_currencies=usd`);
  if (!res.ok) throw new Error('Could not load live prices. Try again in a minute.');
  const d = await res.json();
  return Object.fromEntries(Object.entries(ASSETS).map(([sym, [, id]]) => [sym, d[id]?.usd]));
}
const usd = (n) => `$${n.toLocaleString('en-US', { maximumFractionDigits: n < 10 ? 4 : 2 })}`;
const TAIL =
  'The keeper reads CoinGecko, cross-checks Coinbase where it can, and posts the numbers as evidence. Anyone can dispute within the dispute window.';

function makeDraft(spec, prices, w) {
  const [kind, A, x] = spec.split(':');
  const nameA = ASSETS[A][0];
  const baseline = prices[A];
  const common = { sym: A, baseline, asset2: '', baseline2: 0, kind: 0, target: 0, bps: 0, yesIfBelow: false };
  if (kind === 'fall' || kind === 'rise') {
    const pct = Number(x);
    const target = baseline * (kind === 'fall' ? 1 - pct / 100 : 1 + pct / 100);
    return {
      ...common, target, yesIfBelow: kind === 'fall',
      q: `Will ${nameA} ${kind} at least ${pct}% within ${span(w)}?`,
      r: `${nameA} was ${usd(baseline)} when this market was created. YES if the ${A}/USD price ${span(w)} later is ${kind === 'fall' ? 'below' : 'at or above'} ${usd(target)}. Otherwise NO. ${TAIL}`,
    };
  }
  if (kind === 'move') {
    const bps = Number(x);
    return {
      ...common, kind: 2, bps,
      q: `Will ${nameA} move at least ${bps / 100}% (up or down) within ${span(w)}?`,
      r: `${nameA} was ${usd(baseline)} when this market was created. YES if its price ${span(w)} later differs from that by ${bps / 100}% or more in either direction. Otherwise NO. ${TAIL}`,
    };
  }
  const B = x;
  const nameB = ASSETS[B][0];
  return {
    ...common, kind: 1, asset2: B, baseline2: prices[B],
    q: `Will ${nameA} outperform ${nameB} over the next ${span(w)}?`,
    r: `${nameA} was ${usd(baseline)} and ${nameB} was ${usd(prices[B])} when this market was created. YES if ${A}'s percentage change over ${span(w)} is greater than ${B}'s. Otherwise NO. ${TAIL}`,
  };
}

const TEXT_WINDOWS = [
  [86400, '24 hours'],
  [259200, '3 days'],
  [604800, '7 days'],
];
const todayStr = () => new Date().toISOString().slice(0, 10);

export async function mount(root) {
  let bond = 20000000000000000n;
  try { bond = await read('BOND'); } catch { /* default */ }
  const bondText = `${Number(bond) / 1e18} tBNB`;
  let cat = 'crypto';

  root.innerHTML = `
    ${head('Create a market', 'Paste a headline. Crypto headlines become price markets that settle automatically. Other topics become questions that the Phorva resolver settles with a cited source.')}
    <div class="stack">
      <section class="card">
        <h2>Topic</h2>
        <div class="tabs" id="catpick" role="group" aria-label="Topic" style="margin-top:10px"></div>
        <label for="headline">Headline or news link</label>
        <textarea id="headline" placeholder="Federal Reserve cuts interest rates by 25 basis points"></textarea>
        <label for="window">Result is measured after</label>
        <select id="window"></select>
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
      ${needsWallet()}
    </div>`;

  const win = root.querySelector('#window');
  const drawTopic = () => {
    root.querySelector('#catpick').innerHTML = CATS.filter(([id]) => id !== 'all')
      .map(([id, label]) => `<button class="tab" data-c="${id}" aria-pressed="${cat === id}">${esc(label)}</button>`).join('');
    const w = cat === 'crypto' ? WINDOWS : TEXT_WINDOWS;
    win.innerHTML = w.map(([sec, l], i) => `<option value="${sec}" ${i === 0 ? 'selected' : ''}>${esc(l)}</option>`).join('');
    root.querySelector('#topicHint').textContent = cat === 'crypto'
      ? 'Drafts come from simple rules in your browser, not an AI model, and start from today\'s live prices.'
      : 'Resolved by the Phorva resolver with a cited source. If nobody resolves it within 7 days everyone is refunded.';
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

    // Topics that cannot be priced in the browser become text-only questions for the resolver.
    if (cat !== 'crypto') {
      const by = new Date(Date.now() + w * 1000).toISOString().slice(0, 10);
      const q0 = `Will this be confirmed by ${by}? ${headline}`.slice(0, 240);
      const r0 = `YES if credible, named sources confirm this by ${by}: ${headline}. Otherwise NO. The Phorva resolver cites its source when it posts the result. Resolved by the Phorva resolver with a cited source. If nobody resolves it within 7 days everyone is refunded.`;
      root.querySelector('#drafts').innerHTML = `<div class="draft">
        <span class="cat cat-${cat}" style="justify-self:start">${esc(CAT_LABEL[cat])}</span>
        <label for="tq">Question (must be answerable with yes or no)</label>
        <textarea id="tq" style="min-height:70px">${esc(q0)}</textarea>
        <label for="tr">How it resolves</label>
        <textarea id="tr">${esc(r0)}</textarea>
        <div class="note">Resolved by the Phorva resolver with a cited source. If nobody resolves it within 7 days everyone is refunded.</div>
        <div class="row"><button class="btn primary" id="pubText" ${state.account ? '' : 'disabled'}>Publish on-chain</button></div>
      </div>`;
      root.querySelector('#pubText').addEventListener('click', (ev) => {
        const q = root.querySelector('#tq').value.trim();
        const r = root.querySelector('#tr').value.trim();
        if (q.length < 10 || r.length < 10) return notify('Write a question and a resolution rule first.', 'err');
        publish(ev.currentTarget, w, {
          question: q, resolutionRule: r, newsSource: source, asset: '', asset2: '', kind: 0,
          baselinePrice: 0n, baselinePrice2: 0n, targetPrice: 0n, yesIfBelow: false,
        });
      });
      return;
    }

    let prices;
    try {
      prices = await livePrices();
    } catch (e) {
      err.innerHTML = `<p class="err-text">${esc(friendly(e))}</p>`;
      return;
    }
    const specs = (PLAYBOOKS.find((p) => p.test.test(headline))?.drafts ?? FALLBACK).filter((sp) =>
      sp.split(':').filter((t) => ASSETS[t]).every((t) => prices[t]),
    );
    const items = specs.map((sp) => makeDraft(sp, prices, w));
    root.querySelector('#drafts').innerHTML = items
      .map(
        (m, i) => `<div class="draft">
          <span class="cat cat-crypto" style="justify-self:start">Crypto</span>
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
