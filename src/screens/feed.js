import { esc } from '../core.js';
import { ico, CATS, CAT_LABEL } from '../ui.js';

const NEWS = 'https://raw.githubusercontent.com/shapirags27-cyber/phantomy-private-treasury/data/news.json';
const MAX_AGE = 3 * 3600; // older than this = the board is late
const KNOWN = new Set(CATS.map(([id]) => id).filter((id) => id !== 'all'));
const LABEL = { ...CAT_LABEL, finance: 'Stocks' };
const TABS = [['trending', 'Trending'], ...CATS.map(([id, l]) => [id, LABEL[id] || l])];

const ago = (ts) => {
  const s = Math.max(0, Math.floor(Date.now() / 1000) - Number(ts));
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
};

/** Third-party text: keep only the fields we know, only http(s) links, everything escaped when drawn. */
export function cleanItems(json) {
  const out = [];
  for (const it of Array.isArray(json?.items) ? json.items : []) {
    const link = String(it?.link || '');
    const title = String(it?.title || '').slice(0, 200);
    if (!/^https?:\/\//i.test(link) || !title || !KNOWN.has(it?.cat) || !Number.isFinite(Number(it?.ts))) continue;
    out.push({ hot: Math.min(9, Math.max(1, Math.floor(Number(it.hot)) || 1)), cat: it.cat, title, link, source: String(it.source || '').slice(0, 40), ts: Number(it.ts), summary: String(it.summary || '').slice(0, 200) });
  }
  return out.sort((a, b) => b.ts - a.ts);
}

/** Stories several outlets cover first, then newest. */
export const byTrend = (items) => [...items].sort((a, b) => b.hot - a.hot || b.ts - a.ts);

export async function loadNews() {
  const res = await fetch(`${NEWS}?t=${Date.now()}`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`status ${res.status}`);
  const json = await res.json();
  return { items: cleanItems(json), updated: Number(json?.updated) || 0 };
}

export const newsRow = (it, { compact = false } = {}) => `<article class="nrow">
  <a class="nlink" href="${esc(it.link)}" target="_blank" rel="noreferrer noopener">
    <span class="cat cat-${esc(it.cat)}">${esc(LABEL[it.cat] || it.cat)}</span>
    <b class="nt">${esc(it.title)}</b>
    ${!compact && it.summary ? `<span class="ns">${esc(it.summary)}</span>` : ''}
    <small class="nm">${esc(it.source)} · ${esc(ago(it.ts))}${it.hot > 1 ? ` · <b class="hot">Covered by ${it.hot} outlets</b>` : ''}</small>
  </a>
  ${compact ? '' : `<a class="nmk" href="#/news?c=${esc(it.cat)}&h=${encodeURIComponent(it.title)}" aria-label="Make a market from this headline">${ico('spark', 15)}<span>Make a market</span></a>`}
</article>`;

export async function mount(root, alive) {
  let cat = 'trending';
  let data = null;
  root.innerHTML = `<div class="narrow wh">
    <header class="phead"><h1>News</h1><p class="lede">Live headlines from public news sites. Tap one to read it at the source, or turn it into a prediction market.</p></header>
    <div class="tabs" id="ntabs" role="group" aria-label="News topic"></div>
    <div id="nlist" class="nlist"><p class="empty">Loading headlines…</p></div>
    <p class="hint" id="nfoot"></p>
  </div>`;
  const tabs = root.querySelector('#ntabs');
  const list = root.querySelector('#nlist');
  const draw = () => {
    tabs.innerHTML = TABS.map(([id, l]) => `<button class="tab" data-c="${id}" aria-pressed="${cat === id}">${esc(l)}</button>`).join('');
    if (!data) return;
    const pool = data.items.filter((i) => cat === 'trending' || cat === 'all' || i.cat === cat);
    const rows = (cat === 'all' ? pool : byTrend(pool)).slice(0, 40);
    list.innerHTML = rows.length ? rows.map((i) => newsRow(i)).join('') : '<p class="empty">No headlines in this topic right now.</p>';
    const late = data.updated && Date.now() / 1000 - data.updated > MAX_AGE;
    root.querySelector('#nfoot').textContent = `Headlines come from CoinDesk, Cointelegraph, CNBC, MarketWatch, TechCrunch, BBC, Al Jazeera and others, and refresh about every 10 minutes${late ? ' (the feed is running late right now)' : ''}. They are links only: Phorva does not write or check them, and they never decide a market result.`;
  };
  draw();
  tabs.addEventListener('click', (e) => {
    const b = e.target.closest('[data-c]');
    if (!b) return;
    cat = b.dataset.c;
    draw();
  });
  try {
    data = await loadNews();
    if (!alive()) return;
    draw();
  } catch {
    if (alive()) list.innerHTML = '<p class="empty">The news feed is not available yet. It appears a few minutes after the Phorva keeper starts. <button class="btn quiet" id="nretry" type="button">Try again</button></p>';
    root.querySelector('#nretry')?.addEventListener('click', () => mount(root, alive));
  }
}
