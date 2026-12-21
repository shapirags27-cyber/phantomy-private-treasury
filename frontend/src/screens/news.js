import { state, esc, read, pub, tx, write, friendly, notify } from '../core.js';
import { head, needsWallet } from './util.js';

const WINDOWS = [
  [300, '5 minutes (for demos)'],
  [3600, '1 hour'],
  [86400, '24 hours'],
];
const span = (s) => (s < 3600 ? `${s / 60} minutes` : `${s / 3600} hour${s === 3600 ? '' : 's'}`);

// Rule-based drafting: every market gets a measurable question and an exact resolution rule.
const PLAYBOOKS = [
  {
    test: /\b(fed|fomc|rate cut|rate hike|interest rate|inflation|cpi|central bank)\b/i,
    make: (w) => [
      { q: `Will Bitcoin fall at least 3% within ${span(w)} of this news?`, r: `YES if the BTC/USD price on CoinGecko ${span(w)} after this market opens is at least 3% below its price when the market opened. Otherwise NO.` },
      { q: `Will gold rise at least 1% within ${span(w)} of this news?`, r: `YES if the XAU/USD spot price on TradingView ${span(w)} after this market opens is at least 1% above its price when the market opened. Otherwise NO.` },
      { q: `Will Ethereum outperform Bitcoin within ${span(w)} of this news?`, r: `YES if the ETH/BTC price on CoinGecko ${span(w)} after this market opens is higher than when the market opened. Otherwise NO.` },
    ],
  },
  {
    test: /\b(etf|sec|approval|approves|regulat|ban|lawsuit|court)\b/i,
    make: (w) => [
      { q: `Will Bitcoin rise at least 2% within ${span(w)} of this news?`, r: `YES if the BTC/USD price on CoinGecko ${span(w)} after this market opens is at least 2% above its price when the market opened. Otherwise NO.` },
      { q: `Will BNB rise at least 2% within ${span(w)} of this news?`, r: `YES if the BNB/USD price on CoinGecko ${span(w)} after this market opens is at least 2% above its price when the market opened. Otherwise NO.` },
      { q: `Will total crypto market cap rise within ${span(w)} of this news?`, r: `YES if the total crypto market cap on CoinGecko ${span(w)} after this market opens is higher than when the market opened. Otherwise NO.` },
    ],
  },
  {
    test: /\b(hack|exploit|breach|stolen|drained|outage)\b/i,
    make: (w) => [
      { q: `Will the affected token fall at least 10% within ${span(w)} of this news?`, r: `YES if the token's USD price on CoinGecko ${span(w)} after this market opens is at least 10% below its price when the market opened. Otherwise NO.` },
      { q: `Will Bitcoin stay within 2% of its current price over ${span(w)}?`, r: `YES if the BTC/USD price on CoinGecko ${span(w)} after this market opens is within 2% above or below its price when the market opened. Otherwise NO.` },
    ],
  },
];
const FALLBACK = (w) => [
  { q: `Will Bitcoin move up within ${span(w)} of this news?`, r: `YES if the BTC/USD price on CoinGecko ${span(w)} after this market opens is higher than when the market opened. Otherwise NO.` },
  { q: `Will Ethereum move up within ${span(w)} of this news?`, r: `YES if the ETH/USD price on CoinGecko ${span(w)} after this market opens is higher than when the market opened. Otherwise NO.` },
];

export async function mount(root) {
  root.innerHTML = `
    ${head('News', 'Paste a headline. Get markets people can forecast or bet on, each with a rule that can be checked.')}
    <div class="stack">
      <section class="sheet">
        <h2>Headline</h2>
        <p class="lede">These drafts come from simple rules in your browser, not from an AI model yet. Read each rule before you publish it, because the resolver settles the market by that exact text.</p>
        <label for="headline">Headline or news link</label>
        <textarea id="headline" placeholder="Federal Reserve cuts interest rates by 25 basis points"></textarea>
        <label for="window">Market closes after</label>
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

  root.querySelector('#draft').addEventListener('click', () => {
    const headline = root.querySelector('#headline').value.trim();
    if (headline.length < 8) {
      root.querySelector('#err').innerHTML = '<p class="err-text">Paste a full headline so the drafts make sense.</p>';
      return;
    }
    root.querySelector('#err').innerHTML = '';
    const w = Number(root.querySelector('#window').value);
    const items = (PLAYBOOKS.find((p) => p.test.test(headline))?.make ?? FALLBACK)(w);
    const card = root.querySelector('#draftCard');
    card.hidden = false;
    root.querySelector('#who').textContent = state.isCreator
      ? 'You are an approved market creator, so you can publish these.'
      : 'Only approved market creators can publish. You can read the drafts, and the owner can approve your address on the Profile page.';
    root.querySelector('#drafts').innerHTML = items
      .map(
        (m, i) => `<div class="draft">
          <h3>${esc(m.q)}</h3>
          <p class="rule">${esc(m.r)}</p>
          <div class="row"><button class="btn small" data-i="${i}" ${state.isCreator ? '' : 'disabled'}>Publish on-chain</button></div>
        </div>`,
      )
      .join('');
    root.querySelectorAll('[data-i]').forEach((btn) =>
      btn.addEventListener('click', async () => {
        const m = items[+btn.dataset.i];
        const hash = await tx('Publish market', async () => {
          const block = await pub.getBlock();
          const closeTime = block.timestamp + BigInt(w);
          return write('createMarket', [m.q, m.r, headline.slice(0, 160), closeTime, closeTime]);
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
  void friendly;
}
