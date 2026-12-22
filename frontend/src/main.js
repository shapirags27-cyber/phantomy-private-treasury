import './styles.css';
import { bus, state, connect, disconnect, initWallet, short, esc, notify, same, CONTRACT, EXPLORER } from './core.js';
import * as home from './screens/home.js';
import * as wallet from './screens/wallet.js';
import * as send from './screens/send.js';
import * as agent from './screens/agent.js';
import * as news from './screens/news.js';
import * as markets from './screens/markets.js';
import * as portfolio from './screens/portfolio.js';
import * as profile from './screens/profile.js';

const routes = [
  ['home', 'Home', home],
  ['wallet', 'Wallet', wallet],
  ['send', 'Multi-send', send],
  ['agent', 'AI agent', agent],
  ['news', 'News', news],
  ['markets', 'Markets', markets],
  ['portfolio', 'Portfolio', portfolio],
  ['profile', 'Profile', profile],
];

const view = document.getElementById('view');
let renderToken = 0;

function currentId() {
  const id = location.hash.replace(/^#\//, '');
  return routes.some((r) => r[0] === id) ? id : 'home';
}

function renderNav() {
  const id = currentId();
  document.getElementById('nav').innerHTML = routes
    .map(([rid, label]) => `<a href="#/${rid}" ${rid === id ? 'aria-current="page"' : ''}>${esc(label)}</a>`)
    .join('');
}

function renderChips() {
  const bar = document.getElementById('chips');
  const chips = ['<span class="chip good">BNB testnet <b>97</b></span>'];
  if (!state.account) {
    chips.push('<span class="chip warn">Wallet <b>not connected</b></span>');
  } else {
    chips.push(`<span class="chip">Wallet <b>${esc(short(state.account))}</b></span>`);
    const roles = [];
    if (same(state.account, state.owner)) roles.push('owner');
    if (same(state.account, state.resolver)) roles.push('resolver');
    if (state.isCreator) roles.push('market creator');
    if (roles.length) chips.push(`<span class="chip good">Role <b>${esc(roles.join(', '))}</b></span>`);
  }
  bar.innerHTML = chips.join('');
  const btn = document.getElementById('connect');
  btn.textContent = state.account ? short(state.account) : 'Connect wallet';
  btn.disabled = !!state.account;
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
document.getElementById('connect').addEventListener('click', connect);
document.getElementById('disconnect').addEventListener('click', () => disconnect('manual'));

initWallet().finally(render);
void CONTRACT;
void EXPLORER;
