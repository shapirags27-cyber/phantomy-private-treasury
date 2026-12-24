import { state, esc, loadActivity, EXPLORER } from '../core.js';
import { ico } from '../ui.js';

const META = {
  FaucetClaimed: ['coin', 'Claimed test funds'],
  ConfidentialTransfer: ['up', 'Private transfer'],
  MultiSent: ['send', 'Multi-send'],
  AgentSet: ['bot', 'AI agent appointed'],
  AgentRevoked: ['bot', 'AI agent revoked'],
  AgentPolicySet: ['bot', 'Agent limits set'],
  AgentPaid: ['bot', 'Agent payment'],
  MarketCreated: ['spark', 'Market created'],
  Forecast: ['trend', 'Forecast'],
  PositionPlaced: ['lock', 'Hidden position'],
  MarketClosed: ['clock', 'Market closed'],
  MarketFinalized: ['eye', 'Pool totals revealed'],
  MarketResolved: ['check', 'Market resolved'],
  MarketVoided: ['x', 'Market refunded'],
  Claimed: ['coin', 'Claimed winnings'],
};
const KEY = 'pv-seen';
const seenBlock = () => { try { return Number(localStorage.getItem(KEY)) || 0; } catch { return 0; } };

export const rowHtml = (i, seen = Infinity) => {
  const [icon, title] = META[i.name] || ['clock', 'Activity'];
  const unread = i.block > seen;
  return `<a class="arow" href="${EXPLORER}/tx/${esc(i.hash)}" target="_blank" rel="noreferrer noopener">
    <span class="aico">${ico(icon, 20)}</span>
    <span class="at"><b>${esc(title)}${i.mine ? ' <em>You</em>' : ''}</b><small>${esc(i.text)}</small></span>
    <span class="am">${esc(i.age)}${unread ? '<i class="ud" title="New"></i>' : ''}</span>
  </a>`;
};

export async function mount(root, alive) {
  let only = 'all';
  root.innerHTML = `<div class="narrow">
    <div class="screen-head"><h1>Activity</h1></div>
    <div class="tabs" id="atabs" role="group" aria-label="Filter">
      <button class="tab" data-f="all" aria-pressed="true">Everyone</button>
      <button class="tab" data-f="mine" aria-pressed="false">Mine</button>
    </div>
    <div id="alist" class="alist"><p class="empty">Loading…</p></div>
    <p class="hint" id="anote"></p>
    <div class="mark"><button class="btn wide light" id="markRead" type="button">Mark all as read</button></div>
  </div>`;
  let items = [];
  const draw = () => {
    const seen = seenBlock();
    const shown = items.filter((i) => only === 'all' || i.mine);
    root.querySelector('#alist').innerHTML = shown.length
      ? shown.map((i) => rowHtml(i, seen)).join('')
      : `<p class="empty">${only === 'mine' ? (state.account ? 'Nothing from your wallet in the last few hours.' : 'Connect your wallet to see your own activity.') : 'Nothing in the last few hours.'}</p>`;
  };
  try {
    items = await loadActivity(40);
  } catch {
    if (alive()) root.querySelector('#alist').innerHTML = '<p class="empty">Activity could not load from the public RPC. Reload to retry.</p>';
    return;
  }
  if (!alive()) return;
  draw();
  root.querySelector('#anote').textContent = 'Public events from the last few hours. Amounts and sides stay hidden for everyone.';
  root.querySelector('#atabs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-f]');
    if (!b) return;
    only = b.dataset.f;
    root.querySelectorAll('[data-f]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    draw();
  });
  root.querySelector('#markRead').addEventListener('click', () => {
    try { localStorage.setItem(KEY, String(Math.max(0, ...items.map((i) => i.block)))); } catch { /* ignore */ }
    draw();
  });
}
