import { pub, state, esc, read, unveil, reveil, secret, revealBalance, decryptHandles, fmt, loadActivity, tx, write, friendly, notify, connect, EXPLORER, short } from '../core.js';
import { refresh } from './util.js';
import { ico, avatar, openDrawer, closeDrawer } from '../ui.js';
import { loadMarkets } from './markets.js';
import { rowHtml } from './activity.js';
import { loadNews, newsRow, byTrend } from './feed.js';

const dismissed = () => { try { return localStorage.getItem('pv-promo') === '1'; } catch { return false; } };

export async function mount(root, alive) {
  const on = !!state.account;
  root.innerHTML = `<div class="narrow wh">
    <section class="bal-block">
      <button class="bal" id="balBtn" type="button" ${on ? '' : 'disabled'} aria-label="Encrypted balance. Tap to reveal or hide.">${secret('bal', 'Encrypted balance')}<span class="unit">tUSD</span></button>
      <p class="bal-sub" id="balSub">${on ? 'Encrypted. Only you can read it. Tap to reveal.' : 'Connect your wallet to see your balance.'}</p>
    </section>

    <div class="tiles4">
      <button class="tile" id="tClaim" type="button">${ico('coin', 24)}<span>Claim</span></button>
      <a class="tile" href="#/wallet">${ico('up', 24)}<span>Send</span></a>
      <a class="tile" href="#/send">${ico('send', 24)}<span>Multi-send</span></a>
      <button class="tile" id="tRecv" type="button">${ico('recv', 24)}<span>Receive</span></button>
    </div>

    ${on ? '' : `<section class="card start">
      <h2>Start in three steps</h2>
      <ol class="steps">
        <li>Connect your wallet. It adds BNB Smart Chain Testnet and asks you to sign in.</li>
        <li>Get free test BNB for gas from <a href="https://www.bnbchain.org/en/testnet-faucet" target="_blank" rel="noreferrer noopener">the BNB testnet faucet</a>.</li>
        <li>Claim 1,000 test tUSD, then send, forecast or take a hidden position.</li>
      </ol>
      <div class="row" style="margin-top:14px"><button class="btn primary" id="startConnect" type="button">Connect wallet</button></div>
    </section>`}

    ${dismissed() ? '' : `<aside class="promo" id="promo">
      <span class="promo-logo" aria-hidden="true"><span class="logo"></span></span>
      <span class="promo-t"><b>Let your AI agent pay for you</b><small>Set limits the chain cannot read, then let it pay. Open AI agent.</small></span>
      <button class="promo-x" id="promoX" type="button" aria-label="Dismiss">${ico('x', 16)}</button>
    </aside>`}

    <h2 class="sec">Tokens</h2>
    <div class="list">
      <div class="trow"><span class="tk tk-logo"><span class="logo"></span></span><span class="tn"><b>tUSD</b><small>Encrypted test balance</small></span><span class="tv"><b id="vTusd">•••••</b><small>tUSD</small></span></div>
      <div class="trow"><span class="tk">${ico('diamond', 22)}</span><span class="tn"><b>tBNB</b><small>Gas on BNB testnet</small></span><span class="tv"><b id="vBnb">${on ? '…' : '–'}</b><small>tBNB</small></span></div>
    </div>

    <h2 class="sec">Predictions <a href="#/predict">See all ${ico('arrow', 14)}</a></h2>
    <div class="list" id="positions"><p class="empty">${on ? 'Loading…' : 'Connect your wallet to see your predictions.'}</p></div>

    <h2 class="sec">Latest news <a href="#/feed">See all ${ico('arrow', 14)}</a></h2>
    <div class="nlist" id="homeNews"><p class="empty">Loading…</p></div>

    <h2 class="sec">Recent activity <a href="#/activity">See all ${ico('arrow', 14)}</a></h2>
    <div class="alist" id="feed"><p class="empty">Loading…</p></div>
  </div>`;

  const $ = (s) => root.querySelector(s);
  let shown = false;
  const showBal = (v) => {
    shown = true;
    unveil(root, 'bal', fmt(v));
    $('#vTusd').textContent = fmt(v);
    $('#balSub').textContent = 'Only you can see this. Tap to hide.';
  };
  const hideBal = () => {
    shown = false;
    reveil(root, 'bal');
    $('#vTusd').textContent = '•••••';
    $('#balSub').textContent = 'Encrypted. Only you can read it. Tap to reveal.';
  };
  if (state.balance != null) showBal(state.balance);
  $('#balBtn').addEventListener('click', async () => {
    if (shown) return hideBal();
    try {
      notify('Approve the signature request in your wallet to decrypt.', 'busy');
      showBal(await revealBalance());
      notify('');
    } catch (e) {
      notify(esc(friendly(e)), 'err');
    }
  });

  $('#tClaim').addEventListener('click', async () => {
    if (!state.account) return connect();
    if (await tx('Claim test funds', () => write('claimTestFunds', []))) {
      state.balance = null;
      refresh();
    }
  });
  $('#startConnect')?.addEventListener('click', connect);
  $('#promoX')?.addEventListener('click', () => {
    try { localStorage.setItem('pv-promo', '1'); } catch { /* ignore */ }
    $('#promo').remove();
  });
  $('#promo')?.addEventListener('click', (e) => { if (!e.target.closest('#promoX')) location.hash = '#/agent'; });

  $('#tRecv').addEventListener('click', () => {
    if (!state.account) return connect();
    const body = openDrawer(`<h2>Receive</h2>
      <p class="hint">Share this address. Anyone on BNB Smart Chain Testnet can send test BNB here, and other Phorva Veil users can send you tUSD with amounts encrypted.</p>
      <div class="addr mono">${esc(state.account)}</div>
      <div class="row" style="margin-top:12px"><button class="btn primary" id="cp" type="button">${ico('copy', 16)} Copy address</button>
      <a class="btn quiet" style="text-decoration:none" href="${EXPLORER}/address/${esc(state.account)}" target="_blank" rel="noreferrer noopener">BscScan</a></div>`, 'Receive');
    body.querySelector('#cp').addEventListener('click', async (e) => {
      try { await navigator.clipboard.writeText(state.account); e.currentTarget.innerHTML = `${ico('check', 16)} Copied`; } catch { notify('Press and hold the address to copy it.', 'err'); }
    });
  });

  if (on) {
    pub.getBalance({ address: state.account }).then((b) => {
      if (!alive()) return;
      const n = Number(b) / 1e18;
      $('#vBnb').textContent = n.toFixed(4);
      if (n < 0.001) $('#balSub').innerHTML = 'You need test BNB for gas. <a href="https://www.bnbchain.org/en/testnet-faucet" target="_blank" rel="noreferrer noopener">Get some free</a>.';
    }).catch(() => {});
  }

  // predictions you have made or created, else the most active open ones
  loadMarkets()
    .then((items) => {
      if (!alive()) return;
      const mine = items.filter(({ m, mine: x }) => x.forecast || (state.account && m.creator.toLowerCase() === state.account.toLowerCase()));
      const rows = (mine.length ? mine : items.filter(({ m }) => Number(m.status) === 0)).slice(0, 3);
      const box = $('#positions');
      if (!rows.length) {
        box.innerHTML = '<p class="empty">No markets yet. The AI agent posts new ones through the day.</p>';
        return;
      }
      box.innerHTML = rows.map(({ m }) => `<a class="trow" href="#/predict">${avatar(m)}<span class="tn"><b class="clamp1">${esc(m.question)}</b><small>${mine.length ? 'Your position is hidden' : 'Open now'}</small></span><span class="tv"><b>•••••</b></span></a>`).join('');
    })
    .catch(() => { if (alive()) $('#positions').innerHTML = '<p class="empty">Markets could not load from the public RPC. Reload to retry.</p>'; });

  loadNews()
    .then((d) => { if (alive()) $('#homeNews').innerHTML = d.items.length ? byTrend(d.items).slice(0, 4).map((i) => newsRow(i, { compact: true })).join('') : '<p class="empty">No headlines yet.</p>'; })
    .catch(() => { if (alive()) $('#homeNews').innerHTML = '<p class="empty">Headlines are not available right now.</p>'; });

  try {
    const feed = (await loadActivity(8)).slice(0, 4);
    if (alive()) $('#feed').innerHTML = feed.length ? feed.map((i) => rowHtml(i)).join('') : '<p class="empty">Nothing in the last few hours.</p>';
  } catch {
    if (alive()) $('#feed').innerHTML = '<p class="empty">Activity could not load from the public RPC. Reload to retry.</p>';
  }
  void short; void closeDrawer; void read; void decryptHandles;
}
