import './styles.css';
import { bus, state, connect, disconnect, initWallet, short, esc, notify, same, tx, write, CONTRACT, EXPLORER, pub } from './core.js';
import { ico, initTheme, toggleTheme, openDrawer, closeDrawer, refreshThemeButton } from './ui.js';
import * as home from './screens/home.js';
import * as predict from './screens/predict.js';
import * as activity from './screens/activity.js';
import * as wallet from './screens/wallet.js';
import * as send from './screens/send.js';
import * as agent from './screens/agent.js';
import * as news from './screens/news.js';
import * as feed from './screens/feed.js';
import * as markets from './screens/markets.js';
import * as portfolio from './screens/portfolio.js';
import * as profile from './screens/profile.js';

// [id, label, screen, icon, in the dock]
const routes = [
  ['home', 'Wallet', home, 'wallet', true],
  ['predict', 'Predict', predict, 'trend', true],
  ['feed', 'News', feed, 'news', true],
  ['agent', 'AI agent', agent, 'bot', true],
  ['activity', 'Activity', activity, 'clock', true],
  ['wallet', 'Send', wallet, 'up', false],
  ['send', 'Multi-send', send, 'send', false],
  ['news', 'Create a market', news, 'spark', false],
  ['portfolio', 'Portfolio', portfolio, 'pie', false],
  ['profile', 'Profile', profile, 'user', false],
  ['markets', 'Markets', markets, 'chart', false],
];
const parent = { wallet: 'home', send: 'home', portfolio: 'home', profile: 'home', news: 'predict', markets: 'predict' };

try { document.documentElement.style.setProperty('--logo', `url("${new URL('logo-mask.png', document.baseURI).href}")`); } catch { /* cosmetic */ }
initTheme();

const view = document.getElementById('view');
let renderToken = 0;

function currentId() {
  const id = location.hash.replace(/^#\//, '').split('?')[0];
  return routes.some((r) => r[0] === id) ? id : 'home';
}

function renderNav() {
  const id = currentId();
  const active = parent[id] || id;
  const dock = routes.filter((r) => r[4]);
  document.getElementById('nav').innerHTML = dock
    .map(([rid, label, , icon]) => `<a href="#/${rid}" ${rid === active ? 'aria-current="page"' : ''}>${ico(icon, 17)}<span>${esc(label)}</span></a>`)
    .join('');
  document.getElementById('dock').innerHTML = `<div class="pill" role="navigation" aria-label="Main">${dock
    .map(([rid, label, , icon]) => `<a href="#/${rid}" ${rid === active ? 'aria-current="page"' : ''}>${ico(icon, 22)}<span>${esc(label)}</span></a>`)
    .join('')}</div><button class="plus" id="plusBtn" type="button" aria-label="Quick actions">${ico('plus', 26)}</button>`;
  document.getElementById('plusBtn').addEventListener('click', quickActions);
}

function renderTop() {
  const acct = document.getElementById('acct');
  acct.hidden = !state.account;
  acct.innerHTML = state.account ? `<span>${esc(short(state.account))}</span>${ico('chev', 15)}` : '';
  document.getElementById('connect').hidden = !!state.account;
  document.getElementById('searchBtn').innerHTML = ico('search', 20);
  document.getElementById('bell').innerHTML = ico('bell', 20);
  document.getElementById('menuBtn').innerHTML = ico('menu', 20);
  document.body.classList.toggle('is-connected', !!state.account);
}

function row(icon, title, sub, attrs) {
  return `<${attrs.href ? 'a' : 'button'} class="qa" ${attrs.href ? `href="${attrs.href}"` : 'type="button"'} ${attrs.data || ''}><span class="qa-ico">${ico(icon, 22)}</span><span class="qa-t"><b>${esc(title)}</b><small>${esc(sub)}</small></span>${ico('arrow', 16)}</${attrs.href ? 'a' : 'button'}>`;
}

function quickActions() {
  const body = openDrawer(`<h2>Quick actions</h2><div class="qa-list">
    ${row('coin', 'Claim 1,000 test funds', 'Free tUSD, once a day', { data: 'data-q="claim"' })}
    ${row('up', 'Send privately', 'One recipient, amount encrypted', { href: '#/wallet', data: 'data-close' })}
    ${row('send', 'Multi-send', 'Pay several people at once', { href: '#/send', data: 'data-close' })}
    ${row('news', 'Read the news', 'Live headlines in crypto, stocks, tech, world', { href: '#/feed', data: 'data-close' })}
    ${row('trend', 'Make a prediction', 'Forecast for free or take a hidden position', { href: '#/predict', data: 'data-close' })}
    ${row('spark', 'Create a market', 'Turn a headline into a live market', { href: '#/news', data: 'data-close' })}
  </div>`, 'Quick actions');
  body.querySelector('[data-q="claim"]').addEventListener('click', async () => {
    if (!state.account) { closeDrawer(); return connect(); }
    closeDrawer();
    if (await tx('Claim test funds', () => write('claimTestFunds', []))) window.dispatchEvent(new Event('veil:refresh'));
  });
}

function menu() {
  const dark = document.documentElement.dataset.theme === 'dark';
  const body = openDrawer(`<h2>Menu</h2><div class="qa-list">
    ${row('user', 'Profile', 'Your markets, bonds and roles', { href: '#/profile', data: 'data-close' })}
    ${row('news', 'News', 'Live headlines by topic', { href: '#/feed', data: 'data-close' })}
    ${row('pie', 'Portfolio', 'Everything you hold, hidden until you reveal it', { href: '#/portfolio', data: 'data-close' })}
    ${row('spark', 'Create a market', 'Turn a headline into a live market', { href: '#/news', data: 'data-close' })}
    ${row('send', 'Multi-send', 'Pay several people at once', { href: '#/send', data: 'data-close' })}
    <button class="qa" type="button" data-q="theme"><span class="qa-ico">${ico(dark ? 'sun' : 'moon', 22)}</span><span class="qa-t"><b>${dark ? 'Light' : 'Dark'} theme</b><small>Switch how the site looks</small></span></button>
    <a class="qa" href="${EXPLORER}/address/${CONTRACT}" target="_blank" rel="noreferrer noopener"><span class="qa-ico">${ico('globe', 22)}</span><span class="qa-t"><b>Contract on BscScan</b><small>BNB Smart Chain Testnet 97</small></span>${ico('arrow', 16)}</a>
    ${state.account ? '<button class="qa danger" type="button" data-q="out"><span class="qa-ico">' + ico('x', 22) + '</span><span class="qa-t"><b>Disconnect</b><small>You will sign in again to reconnect</small></span></button>' : ''}
  </div>`, 'Menu');
  body.querySelector('[data-q="theme"]').addEventListener('click', () => { toggleTheme(); closeDrawer(); });
  body.querySelector('[data-q="out"]')?.addEventListener('click', () => { closeDrawer(); disconnect('manual'); });
}

async function accountSheet() {
  const roles = [];
  if (same(state.account, state.owner)) roles.push('owner');
  if (same(state.account, state.resolver)) roles.push('resolver');
  const body = openDrawer(`<h2>My wallet</h2>
    <p class="hint">BNB Smart Chain Testnet 97${roles.length ? ` · Role: ${esc(roles.join(', '))}` : ''}</p>
    <div class="addr mono" id="addrFull">${esc(state.account)}</div>
    <div class="row" style="margin-top:12px"><button class="btn" id="copyAddr" type="button">${ico('copy', 16)} Copy address</button>
    <a class="btn quiet" href="${EXPLORER}/address/${esc(state.account)}" target="_blank" rel="noreferrer noopener" style="text-decoration:none">BscScan</a></div>
    <div class="kv" style="margin-top:14px"><span class="k">Test BNB for gas</span><span id="acctGas">…</span></div>
    <button class="btn danger wide" id="acctOut" type="button" style="margin-top:14px">Disconnect</button>`, 'My wallet');
  body.querySelector('#copyAddr').addEventListener('click', async (e) => {
    try { await navigator.clipboard.writeText(state.account); e.currentTarget.innerHTML = `${ico('check', 16)} Copied`; } catch { notify('Press and hold the address to copy it.', 'err'); }
  });
  body.querySelector('#acctOut').addEventListener('click', () => { closeDrawer(); disconnect('manual'); });
  pub.getBalance({ address: state.account }).then((b) => { const el = body.querySelector('#acctGas'); if (el) el.textContent = `${(Number(b) / 1e18).toFixed(4)} tBNB`; }).catch(() => {});
}

export async function render() {
  const token = ++renderToken;
  const id = currentId();
  const screen = routes.find((r) => r[0] === id)[2];
  closeDrawer();
  renderNav();
  renderTop();
  document.body.dataset.route = id;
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
  document.querySelectorAll('#view button, #view input, #view textarea, #view select, .drawer button, .drawer input').forEach((el) => {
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
document.getElementById('acct').addEventListener('click', accountSheet);
document.getElementById('menuBtn').addEventListener('click', menu);

initTheme();
refreshThemeButton();
initWallet().finally(render);
void markets;
