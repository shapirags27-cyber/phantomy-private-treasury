import { state, esc } from '../core.js';
import { ico, CATS, categoryOf, catChip, isCurator, isEmptyVoid, gauge, avatar, left, splitPct, openDrawer } from '../ui.js';
import { loadMarkets, detailHtml, wireActions } from './markets.js';

const TABS = [
  ['trending', 'Trending'],
  ['new', 'New'],
  ['closing', 'Closing soon'],
  ['resolved', 'Resolved'],
  ['mine', 'Mine'],
];
const view = { tab: 'trending', cat: 'all', q: '' };

const isOpen = (m) => Number(m.status) === 0 && Number(m.closeTime) > Math.floor(Date.now() / 1000);

function select(items) {
  const live = items.filter((i) => !isEmptyVoid(i.m));
  const votes = ({ m }) => Number(m.forecastYes) + Number(m.forecastNo);
  const me = (state.account || '').toLowerCase();
  let list;
  if (view.tab === 'new') list = [...live].sort((a, b) => Number(b.id) - Number(a.id));
  else if (view.tab === 'closing') list = live.filter((i) => isOpen(i.m)).sort((a, b) => Number(a.m.closeTime) - Number(b.m.closeTime));
  else if (view.tab === 'resolved') list = live.filter((i) => [5, 6].includes(Number(i.m.status))).sort((a, b) => Number(b.id) - Number(a.id));
  else if (view.tab === 'mine') list = live.filter((i) => i.mine.forecast || (me && i.m.creator.toLowerCase() === me)).sort((a, b) => Number(b.id) - Number(a.id));
  else {
    const open = live.filter((i) => isOpen(i.m)).sort((a, b) => votes(b) - votes(a) || Number(a.m.closeTime) - Number(b.m.closeTime));
    const rest = live.filter((i) => !isOpen(i.m)).sort((a, b) => Number(b.id) - Number(a.id));
    list = [...open, ...rest];
  }
  const q = view.q.trim().toLowerCase();
  return list.filter((i) => (view.cat === 'all' || categoryOf(i.m) === view.cat) && (!q || i.m.question.toLowerCase().includes(q) || String(i.m.asset).toLowerCase().includes(q)));
}

function outcome(m) {
  const s = Number(m.status);
  const closed = Number(m.closeTime) <= Math.floor(Date.now() / 1000);
  if (s === 5) return `<div class="mc-state ${m.yesWon ? 'yes' : 'no'}">Resolved ${m.yesWon ? 'YES' : 'NO'}</div>`;
  if (s === 6) return '<div class="mc-state">Refunded. Stakes are returned.</div>';
  if (s === 3) return `<div class="mc-state warn">Result proposed: ${m.proposedYes ? 'YES' : 'NO'}. Open to dispute.</div>`;
  if (s === 4) return '<div class="mc-state warn">Disputed. The owner is deciding.</div>';
  if (s === 2) return '<div class="mc-state">Waiting for the live result</div>';
  if (s === 1 || (s === 0 && closed)) return '<div class="mc-state">Trading ended. Revealing totals.</div>';
  return '';
}

function mcard({ id, m }, cls = '') {
  const { total, pct } = splitPct(m);
  const open = isOpen(m);
  const tail = open ? `Closes in ${left(m.closeTime)}` : Number(m.status) === 0 ? 'Trading ended' : `Measured ${left(m.resolveAfter) === 'ended' ? 'already' : `in ${left(m.resolveAfter)}`}`;
  return `<article class="mcard ${cls}" data-id="${id}" tabindex="0" role="button" aria-label="${esc(m.question)}">
    <div class="mc-top">${avatar(m)}<h3 class="mc-q">${esc(m.question)}</h3>${gauge(m)}</div>
    ${open
      ? `<div class="mc-btns">
          <button class="yn yes" type="button" data-side="yes"><span>Yes</span>${total ? `<em>${pct}%</em>` : ''}</button>
          <button class="yn no" type="button" data-side="no"><span>No</span>${total ? `<em>${100 - pct}%</em>` : ''}</button>
        </div>`
      : outcome(m)}
    <div class="mc-foot"><span>${open ? '<i class="live"></i>' : ''}${esc(tail)}</span><span>${total} forecast${total === 1 ? '' : 's'}</span>${catChip(m)}${isCurator(m) ? `<span class="tag ai">${ico('spark', 12)}AI</span>` : ''}</div>
  </article>`;
}

export async function mount(root, alive) {
  root.innerHTML = `<div class="predict">
    <div class="feed-top">
      <label class="search" for="q">${ico('search', 18)}<input id="q" type="search" placeholder="Search markets" autocomplete="off" value="${esc(view.q)}" aria-label="Search markets" /></label>
      <a class="btn small" href="#/news" style="text-decoration:none">${ico('plus', 15)}Create</a>
    </div>
    <div class="tabstrip" id="tabs" role="tablist" aria-label="Feed">${TABS.map(([id, label]) => `<button role="tab" data-tab="${id}" aria-selected="${view.tab === id}">${label}</button>`).join('')}</div>
    <div class="featured" id="featured" aria-label="Featured markets"></div>
    <div class="head-row"><h2>All markets</h2></div>
    <div class="chiprow" id="chips" role="group" aria-label="Category"></div>
    <div id="feed" class="feedgrid"><div class="mcard sk"></div><div class="mcard sk"></div><div class="mcard sk"></div></div>
    <div id="quiet"></div>
  </div>`;
  if (location.hash.includes('search')) root.querySelector('#q').focus();

  const items = await loadMarkets().catch(() => null);
  if (!alive()) return;
  if (!items) {
    root.querySelector('#feed').innerHTML = '<p class="empty">Markets could not load from the public RPC. Reload to retry.</p>';
    return;
  }
  const byId = new Map(items.map((i) => [String(i.id), i]));

  const drawFeatured = () => {
    const best = items
      .filter((i) => isOpen(i.m) && !isEmptyVoid(i.m))
      .sort((a, b) => Number(b.m.forecastYes) + Number(b.m.forecastNo) - (Number(a.m.forecastYes) + Number(a.m.forecastNo)) || Number(b.id) - Number(a.id))
      .slice(0, 5);
    const box = root.querySelector('#featured');
    box.hidden = !best.length || view.tab !== 'trending' || !!view.q;
    box.innerHTML = best.map((i) => mcard(i, 'feat')).join('');
  };
  const drawChips = () => {
    const live = items.filter((i) => !isEmptyVoid(i.m));
    root.querySelector('#chips').innerHTML = CATS.map(([id, label]) => {
      const n = id === 'all' ? live.length : live.filter((i) => categoryOf(i.m) === id).length;
      return `<button class="chipb" data-cat="${id}" aria-pressed="${view.cat === id}">${esc(label)}<small>${n}</small></button>`;
    }).join('');
  };
  const drawFeed = () => {
    const list = select(items);
    root.querySelector('#feed').innerHTML = list.length
      ? list.map((i) => mcard(i)).join('')
      : `<div class="card empty-box"><span class="logo" aria-hidden="true"></span><h2>${items.length ? 'No markets match' : 'No markets yet'}</h2><p>${view.tab === 'mine' ? 'Forecast on a market, or create one, and it shows up here.' : 'Try another tab or category. The AI agent posts new markets through the day.'}</p><a class="btn primary" style="text-decoration:none" href="#/news">Create a market</a></div>`;
    const quiet = items.filter((i) => isEmptyVoid(i.m));
    root.querySelector('#quiet').innerHTML = quiet.length
      ? `<details class="quiet-group"><summary>Closed with no trades (${quiet.length})</summary><div class="feedgrid">${quiet.map((i) => mcard(i)).join('')}</div></details>`
      : '';
  };
  const drawAll = () => { drawFeatured(); drawChips(); drawFeed(); };
  drawAll();

  root.querySelector('#tabs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-tab]');
    if (!b) return;
    view.tab = b.dataset.tab;
    root.querySelectorAll('[data-tab]').forEach((x) => x.setAttribute('aria-selected', String(x === b)));
    drawAll();
  });
  root.querySelector('#chips').addEventListener('click', (e) => {
    const b = e.target.closest('[data-cat]');
    if (!b) return;
    view.cat = b.dataset.cat;
    state.cat = view.cat;
    drawChips();
    drawFeed();
  });
  root.querySelector('#q').addEventListener('input', (e) => {
    view.q = e.target.value;
    drawFeatured();
    drawFeed();
  });

  const open = (card, side) => {
    const item = byId.get(card.dataset.id);
    if (!item) return;
    const body = openDrawer(detailHtml(item), item.m.question);
    wireActions(body, byId);
    if (side) {
      body.querySelectorAll('[data-side]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.side === side)));
      body.querySelector('[data-amt]')?.focus({ preventScroll: true });
    }
  };
  root.addEventListener('click', (e) => {
    const card = e.target.closest('.mcard[data-id]');
    if (!card || e.target.closest('a')) return;
    open(card, e.target.closest('[data-side]')?.dataset.side);
  });
  root.addEventListener('keydown', (e) => {
    const card = e.target.closest?.('.mcard[data-id]');
    if (card && e.target === card && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); open(card); }
  });
}
