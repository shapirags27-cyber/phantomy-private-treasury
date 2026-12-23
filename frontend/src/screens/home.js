import { pub, state, esc, read, secret, unveil, reveil, revealBalance, fmt, loadActivity, activityHtml, tx, write, friendly, notify, isAddress, parseAmount, STATUS } from '../core.js';
import { refresh } from './util.js';
import { ico, CATS, categoryOf, catChip, assetName, sortMarkets, splitBar, isEmptyVoid } from '../ui.js';
import { loadMarkets } from './markets.js';

export async function mount(root, alive) {
  root.innerHTML = `
    <section class="hero">
      <div class="hero-copy">
        <h1>Your confidential balance</h1>
        <p>Phorva Veil keeps what you hold, send and bet encrypted. The chain shows that things happened. It never shows how much.</p>
        <div class="balance">${secret('bal', 'Encrypted balance')}<small>tUSD</small></div>
        <div class="row">
          <button class="btn primary" id="faucet" ${state.account ? '' : 'disabled'}>Claim 1,000 test funds</button>
          <a class="btn" href="#/wallet" style="text-decoration:none">Open wallet</a>
        </div>
        <p class="hint" id="gasHint">${state.account ? 'Checking your test BNB…' : 'Connect your wallet to see your balance and claim test funds.'}</p>
      </div>
      <aside class="card privacy">
        <div class="head">${ico('lock', 28)}<h2>Privacy first</h2></div>
        <p>Your balance stays hidden until you choose to reveal it. Revealing asks your wallet for one signature and decrypts the amount for you alone.</p>
        <div class="row">
          <button class="btn primary" id="reveal" ${state.account ? '' : 'disabled'}>${ico('eye', 17)} Reveal balance</button>
          <button class="btn quiet" id="hide" hidden>${ico('eyeoff', 17)} Hide</button>
        </div>
      </aside>
    </section>

    <section class="grid3">
      <article class="card">
        <div class="card-title">${ico('send', 20)}<h2>Encrypted multi-send</h2></div>
        <p class="lede">Pay several people at once. Every amount is encrypted.</p>
        <div class="qrow"><input id="qto" class="mono" placeholder="Recipient address (0x…)" autocomplete="off" spellcheck="false" aria-label="Recipient address" /><input id="qamt" inputmode="decimal" placeholder="tUSD" autocomplete="off" aria-label="Amount in tUSD" /></div>
        <button class="btn wide" id="qmore">${ico('plus', 16)} Add more recipients</button>
        <button class="btn primary wide" id="qsend">${ico('lock', 16)} Continue to send</button>
        <p class="err-text" id="qerr" hidden></p>
      </article>

      <article class="card" id="fc">
        <div class="card-title">${ico('chart', 20)}<h2>Forecasting and markets</h2></div>
        <div class="tabs" id="cats" role="group" aria-label="Market category">${CATS.map(([id, label]) => `<button class="tab" data-cat="${id}" aria-pressed="${id === 'all'}">${esc(label)}</button>`).join('')}</div>
        <div id="featured"><p class="empty">Loading markets…</p></div>
      </article>

      <article class="card">
        <div class="card-title">${ico('shield', 20)}<h2>Hidden positions</h2></div>
        <p class="lede">Your positions are encrypted and hidden until you reveal them.</p>
        <div id="positions"><p class="empty">${state.account ? 'Loading…' : 'Connect your wallet to see your positions.'}</p></div>
        <button class="btn wide" id="revealPos" disabled>${ico('eye', 17)} Reveal positions</button>
      </article>
    </section>

    <section class="stack" style="margin-top:22px">
      <details class="sheet fold" id="start" ${state.balance == null ? 'open' : ''}>
        <summary>Start in three steps</summary>
        <ol class="steps">
          <li>Connect your wallet. The Connect button adds BNB Smart Chain Testnet for you and asks you to sign in.</li>
          <li>Get free test BNB for gas from <a href="https://www.bnbchain.org/en/testnet-faucet" target="_blank" rel="noreferrer noopener">the BNB testnet faucet</a>. Publishing a market also locks a 0.02 tBNB bond that you get back.</li>
          <li>Claim 1,000 test tUSD, then send, forecast or take a hidden position.</li>
        </ol>
      </details>
      <div class="visibility">
        <div><h3>Everyone can see</h3><ul><li>Which addresses sent or received</li><li>When a payment or bet happened</li><li>Market questions and rules</li><li>Pool totals, after a market closes</li></ul></div>
        <div><h3>Only you can read</h3><ul><li>Your balance</li><li>Every amount you send or receive</li><li>Your agent's spending limits</li><li>Which side you bet on, and how much</li></ul></div>
      </div>
      <section class="sheet">
        <h2>Recent activity</h2>
        <p class="lede">What the contract did in the last few hours, as the public sees it.</p>
        <div id="feed"><p class="empty">Loading…</p></div>
      </section>
    </section>`;

  const $ = (s) => root.querySelector(s);
  const showBal = (v) => {
    unveil(root, 'bal', fmt(v));
    $('#hide').hidden = false;
  };
  if (state.balance != null) showBal(state.balance);

  // balance, reveal and hide
  $('#reveal').addEventListener('click', async () => {
    try {
      notify('Approve the signature request in your wallet to decrypt.', 'busy');
      showBal(await revealBalance());
      notify('');
    } catch (e) {
      notify(esc(friendly(e)), 'err');
    }
  });
  $('#hide').addEventListener('click', () => {
    reveil(root, 'bal');
    $('#hide').hidden = true;
  });
  $('#faucet').addEventListener('click', async () => {
    if (await tx('Claim test funds', () => write('claimTestFunds', []))) {
      state.balance = null;
      refresh();
    }
  });
  if (state.account) {
    pub.getBalance({ address: state.account }).then((b) => {
      const el = $('#gasHint');
      if (!el || !alive()) return;
      const n = Number(b) / 1e18;
      el.textContent = n < 0.001 ? `Your wallet has ${n} test BNB on this network. You need some before any action works.` : `Your wallet has ${n.toFixed(4)} test BNB for gas.`;
    }).catch(() => {});
  }

  // quick multi-send hands off to the full screen
  const go = (more) => {
    const err = $('#qerr');
    err.hidden = true;
    const to = $('#qto').value.trim();
    const amount = $('#qamt').value.trim();
    try {
      if (to && !isAddress(to)) throw new Error('Enter a valid recipient address that starts with 0x.');
      if (amount) parseAmount(amount);
    } catch (e) {
      err.textContent = e.message;
      err.hidden = false;
      return;
    }
    state.draft = { source: 'home', rows: [{ to, amount }, ...(more || !to ? [{ to: '', amount: '' }] : [])] };
    location.hash = '#/send';
  };
  $('#qsend').addEventListener('click', () => go(false));
  $('#qmore').addEventListener('click', () => go(true));

  // markets and positions share one cached read
  let items = [];
  let cat = 'all';
  const drawFeatured = () => {
    const el = $('#featured');
    if (!el) return;
    const open = sortMarkets(items.filter(({ m }) => Number(m.status) === 0 && (cat === 'all' || categoryOf(m) === cat)));
    const best = [...open].sort((a, b) => Number(b.m.forecastYes) + Number(b.m.forecastNo) - (Number(a.m.forecastYes) + Number(a.m.forecastNo)))[0] || open[0];
    if (!best) {
      el.innerHTML = `<div class="empty-box"><span class="logo" aria-hidden="true"></span><p>${items.length ? 'No open markets in this category yet. The AI agent posts new ones through the day.' : 'No markets yet. The AI agent posts new ones through the day.'}</p><a class="btn small" href="#/news" style="text-decoration:none">Create a market</a></div>`;
      return;
    }
    const { id, m } = best;
    el.innerHTML = `<div class="feature">
        <div class="meta">${catChip(m)}${m.asset ? `<span>${esc(assetName(m.asset))}</span>` : ''}</div>
        <h3>${esc(m.question)}</h3>
        ${splitBar(m)}
        <a class="btn primary small" href="#/markets" style="text-decoration:none">View markets ${ico('arrow', 15)}</a>
      </div>`;
    void id;
  };
  root.querySelectorAll('[data-cat]').forEach((b) =>
    b.addEventListener('click', () => {
      cat = b.dataset.cat;
      root.querySelectorAll('[data-cat]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      drawFeatured();
    }),
  );

  loadMarkets()
    .then((list) => {
      if (!alive()) return;
      items = list;
      drawFeatured();
      drawPositions();
    })
    .catch(() => {
      if (alive()) $('#featured').innerHTML = '<p class="empty">Markets could not load from the public RPC. Reload to retry.</p>';
    });

  const drawPositions = () => {
    const box = $('#positions');
    if (!state.account) return;
    const mine = sortMarkets(items.filter(({ m }) => !isEmptyVoid(m))).slice(0, 4);
    if (!mine.length) {
      box.innerHTML = '<p class="empty">No markets yet. Take a hidden position on any open market.</p>';
      return;
    }
    box.innerHTML = `<div class="pos">${mine
      .map(({ id, m }) => `<div class="pos-row"><span class="name"><span class="dot">${esc((m.asset || '?').slice(0, 3))}</span><span title="${esc(m.question)}">${esc(m.question)}</span></span>${secret(`p${id}`, 'Encrypted position')}</div>`)
      .join('')}</div>`;
    $('#revealPos').disabled = false;
    $('#revealPos').onclick = async () => {
      try {
        notify('Approve the signature request in your wallet to decrypt.', 'busy');
        const handles = [];
        for (const { id } of mine) {
          const [y, n, t] = await read('positionOf', [id, state.account]);
          handles.push(y, n, t);
        }
        const vals = await (await import('../core.js')).decryptHandles(handles);
        mine.forEach(({ id }, i) => {
          const [y, n, t] = vals.slice(i * 3, i * 3 + 3);
          unveil(root, `p${id}`, t === 0n ? 'None' : `YES ${fmt(y)} · NO ${fmt(n)}`);
        });
        notify('');
      } catch (e) {
        notify(esc(friendly(e)), 'err');
      }
    };
  };

  try {
    const feed = await loadActivity();
    if (alive()) $('#feed').innerHTML = activityHtml(feed);
  } catch {
    if (alive()) $('#feed').innerHTML = '<p class="empty">Activity could not load from the public RPC. Reload to retry.</p>';
  }
  void STATUS;
}
