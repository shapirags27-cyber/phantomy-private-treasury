import { state, esc, read, pub, tx, write, friendly, notify } from '../core.js';
import { head, needsWallet } from './util.js';

// Horizon = when the price is measured. Trading closes earlier (a quarter of the horizon, at least 5 minutes),
// so nobody can trade after the answer is mostly visible.
const WINDOWS = [
  [1800, '30 minutes (for demos)'],
  [21600, '6 hours'],
  [86400, '24 hours'],
];
const span = (s) => (s < 3600 ? `${s / 60} minutes` : `${s / 3600} hour${s === 3600 ? '' : 's'}`);
const ASSETS = { BTC: ['Bitcoin', 'bitcoin'], ETH: ['Ethereum', 'ethereum'], BNB: ['BNB', 'binancecoin'] };

// Rule-based drafting (no AI model in the browser): each draft is a price market the keeper can settle automatically.
// kind 'fall': YES if the price ends below baseline*(1-pct). kind 'rise': YES if it ends at or above baseline*(1+pct).
const PLAYBOOKS = [
  {
    test: /\b(fed|fomc|rate cut|rate hike|interest rate|inflation|cpi|central bank)\b/i,
    drafts: [['BTC', 'fall', 3], ['ETH', 'fall', 4], ['BTC', 'rise', 2]],
  },
  {
    test: /\b(etf|sec|approval|approves|regulat|ban|lawsuit|court)\b/i,
    drafts: [['BTC', 'rise', 2], ['BNB', 'rise', 2], ['ETH', 'rise', 3]],
  },
  {
    test: /\b(hack|exploit|breach|stolen|drained|outage)\b/i,
    drafts: [['BNB', 'fall', 3], ['ETH', 'fall', 3], ['BTC', 'fall', 2]],
  },
];
const FALLBACK = [['BTC', 'rise', 1], ['ETH', 'rise', 1]];

async function livePrices() {
  const ids = Object.values(ASSETS).map((a) => a[1]).join(',');
  const res = await fetch(`https://api.coingecko.com/api/v3/simple/price?ids=${ids}&vs_currencies=usd`);
  if (!res.ok) throw new Error('Could not load live prices. Try again in a minute.');
  const d = await res.json();
  return Object.fromEntries(Object.entries(ASSETS).map(([sym, [, id]]) => [sym, d[id]?.usd]));
}
const usd = (n) => `$${n.toLocaleString('en-US', { maximumFractionDigits: n < 10 ? 4 : 2 })}`;

function makeDraft([sym, kind, pct], baseline, w) {
  const name = ASSETS[sym][0];
  const factor = kind === 'fall' ? 1 - pct / 100 : 1 + pct / 100;
  const target = baseline * factor;
  const q =
    kind === 'fall'
      ? `Will ${name} fall at least ${pct}% within ${span(w)}?`
      : `Will ${name} rise at least ${pct}% within ${span(w)}?`;
  const r =
    `${name} was ${usd(baseline)} (CoinGecko) when this market was created. YES if the ${sym}/USD price ${span(w)} later is ` +
    `${kind === 'fall' ? 'below' : 'at or above'} ${usd(target)}. Otherwise NO. The keeper reads the price from CoinGecko, ` +
    `cross-checks Coinbase, and posts it as evidence. Anyone can dispute within the dispute window.`;
  return { q, r, sym, baseline, target, yesIfBelow: kind === 'fall' };
}

export async function mount(root) {
  let bond = 20000000000000000n;
  try { bond = await read('BOND'); } catch { /* default */ }
  const bondText = `${Number(bond) / 1e18} tBNB`;

  root.innerHTML = `
    ${head('News', 'Paste a headline. Get price markets with a rule a program can check. Anyone can publish one.')}
    <div class="stack">
      <section class="sheet">
        <h2>Headline</h2>
        <p class="lede">Drafts come from simple rules in your browser, not an AI model, and use today's live price as the starting point. Publishing locks a ${esc(bondText)} bond that you get back once the market settles. Spam or unresolvable markets can lose it.</p>
        <label for="headline">Headline or news link</label>
        <textarea id="headline" placeholder="Federal Reserve cuts interest rates by 25 basis points"></textarea>
        <label for="window">Price is measured after</label>
        <select id="window">${WINDOWS.map(([s, l], i) => `<option value="${s}" ${i === 0 ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>
        <div class="row" style="margin-top:14px"><button class="btn primary" id="draft">Draft markets</button></div>
        <div id="err"></div>
      </section>
      <section class="sheet" id="draftCard" hidden>
        <h2>Draft markets</h2>
        <p class="lede" id="who"></p>
        <div id="drafts"></div>
      </section>
      ${needsWallet()}
    </div>`;

  root.querySelector('#draft').addEventListener('click', async () => {
    const headline = root.querySelector('#headline').value.trim();
    const err = root.querySelector('#err');
    if (headline.length < 8) {
      err.innerHTML = '<p class="err-text">Paste a full headline so the drafts make sense.</p>';
      return;
    }
    err.innerHTML = '';
    let prices;
    try {
      prices = await livePrices();
    } catch (e) {
      err.innerHTML = `<p class="err-text">${esc(friendly(e))}</p>`;
      return;
    }
    const w = Number(root.querySelector('#window').value);
    const items = (PLAYBOOKS.find((p) => p.test.test(headline))?.drafts ?? FALLBACK)
      .filter(([sym]) => prices[sym])
      .map((d) => makeDraft(d, prices[d[0]], w));
    root.querySelector('#draftCard').hidden = false;
    root.querySelector('#who').textContent = state.account
      ? `Publishing needs ${bondText} (refundable) plus a little gas.`
      : 'Connect your wallet to publish. You can read the drafts first.';
    root.querySelector('#drafts').innerHTML = items
      .map(
        (m, i) => `<div class="draft">
          <h3>${esc(m.q)}</h3>
          <p class="rule">${esc(m.r)}</p>
          <div class="row"><button class="btn small" data-i="${i}" ${state.account ? '' : 'disabled'}>Publish on-chain</button></div>
        </div>`,
      )
      .join('');
    root.querySelectorAll('[data-i]').forEach((btn) =>
      btn.addEventListener('click', async () => {
        const m = items[+btn.dataset.i];
        const hash = await tx('Publish market', async () => {
          const block = await pub.getBlock();
          const now = block.timestamp;
          const closeAfter = BigInt(Math.max(300, Math.floor(w / 4)));
          const input = {
            question: m.q,
            resolutionRule: m.r,
            newsSource: headline.slice(0, 160),
            asset: m.sym,
            baselinePrice: BigInt(Math.round(m.baseline * 1e8)),
            targetPrice: BigInt(Math.round(m.target * 1e8)),
            yesIfBelow: m.yesIfBelow,
            closeTime: now + closeAfter,
            resolveAfter: now + BigInt(w),
          };
          return write('createMarket', [input], bond);
        });
        if (hash) {
          btn.disabled = true;
          btn.textContent = 'Published';
          notify(`Market published. <a href="#/markets">Open Markets</a>`, 'ok');
        }
      }),
    );
  });
  void read;
}
