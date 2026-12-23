import './styles.css';
import { bus, state, connect, disconnect, initWallet, short, esc, notify, same, CONTRACT, EXPLORER } from './core.js';
import { ico, initTheme, toggleTheme } from './ui.js';
import * as home from './screens/home.js';
import * as wallet from './screens/wallet.js';
import * as send from './screens/send.js';
import * as agent from './screens/agent.js';
import * as news from './screens/news.js';
import * as markets from './screens/markets.js';
import * as portfolio from './screens/portfolio.js';
import * as profile from './screens/profile.js';

// [id, label, screen, icon, shown in the top navigation]
const routes = [
  ['home', 'Home', home, 'home', true],
  ['wallet', 'Wallet', wallet, 'wallet', true],
  ['send', 'Multi-send', send, 'send', true],
  ['agent', 'AI agent', agent, 'bot', true],
  ['markets', 'Markets', markets, 'chart', true],
  ['portfolio', 'Portfolio', portfolio, 'pie', true],
  ['news', 'Create a market', news, 'spark', false],
  ['profile', 'Profile', profile, 'user', false],
];
const parent = { news: 'markets' };

try { document.documentElement.style.setProperty('--logo', `url("${new URL('logo-mask.png', document.baseURI).href}")`); } catch { /* cosmetic */ }
initTheme();

const view = document.getElementById('view');
let renderToken = 0;

function currentId() {
  const id = location.hash.replace(/^#\//, '');
  return routes.some((r) => r[0] === id) ? id : 'home';
}

function renderNav() {
  const id = currentId();
  const active = parent[id] || id;
  document.getElementById('nav').innerHTML = routes
    .filter((r) => r[4])
    .map(([rid, label, , icon]) => `<a href="#/${rid}" ${rid === active ? 'aria-current="page"' : ''}>${ico(icon, 17)}<span>${esc(label)}</span></a>`)
    .join('');
}

function renderChips() {
  const bar = document.getElementById('chips');
  const chips = [`<span class="chip good">${ico('diamond', 16)}<span>BNB Smart Chain Testnet <b>97</b></span></span>`];
  if (!state.account) {
    chips.push(`<span class="chip warn">${ico('wallet', 16)}<span>Wallet <b>not connected</b></span></span>`);
  } else {
    chips.push(`<a class="chip" href="#/profile" title="Open your profile">${ico('wallet', 16)}<b>${esc(short(state.account))}</b></a>`);
    const roles = [];
    if (same(state.account, state.owner)) roles.push('owner');
    if (same(state.account, state.resolver)) roles.push('resolver');
    if (roles.length) chips.push(`<span class="chip good">${ico('shield', 16)}<span>Role <b>${esc(roles.join(', '))}</b></span></span>`);
  }
  bar.innerHTML = chips.join('');
  document.getElementById('connect').hidden = !!state.account;
  document.getElementById('disconnect').hidden = !state.account;
}

export async function render() {
  const token = ++renderToken;
  const id = currentId();
  const screen = routes.find((r) => r[0] === id)[2];
  renderNav();
  renderChips();
  view.innerHTML = '';
  try {
    await screen.mount(view, () => token === renderToken);
  } catch (e) {
    if (token === renderToken) {
      view.innerHTML = `<div class="sheet"><h2>This page could not load</h2><p class="lede">${esc(
        e?.shortMessage || e?.message || e,
      )}</p><div class="row" style="margin-top:14px"><button class="btn" id="retry">Try again</button></div></div>`;
      view.querySelector('#retry').addEventListener('click', render);
    }
  }
}

window.addEventListener('hashchange', () => {
  notify('');
  render();
  view.focus({ preventScroll: true });
  window.scrollTo(0, 0);
});
bus.addEventListener('session', render);
// Screens call this after a transaction to refresh themselves.
window.addEventListener('veil:refresh', render);
// Keep forms intact while a transaction is in flight.
bus.addEventListener('busy', () => {
  view.querySelectorAll('button, input, textarea, select').forEach((el) => {
    if (state.busy) {
      if (!el.disabled) el.dataset.wasEnabled = '1';
      el.disabled = true;
    } else if (el.dataset.wasEnabled) {
      el.disabled = false;
      delete el.dataset.wasEnabled;
    }
  });
});
document.getElementById('theme').addEventListener('click', toggleTheme);
document.getElementById('connect').addEventListener('click', connect);
document.getElementById('disconnect').addEventListener('click', () => disconnect('manual'));

initTheme();
initWallet().finally(render);
void CONTRACT;
void EXPLORER;
