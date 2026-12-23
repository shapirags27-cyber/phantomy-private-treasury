import { state, esc, read, pub, tx, write, encryptPosition, decryptHandles, fmt, parseAmount, friendly, notify, when, same, STATUS, cached, secret, unveil, reveil } from '../core.js';
import { head, refresh, needsWallet } from './util.js';
import { ico, CATS, categoryOf, catChip, assetName, isCurator, isEmptyVoid, sortMarkets, splitBar } from '../ui.js';

export function loadMarkets() {
  return cached(`markets:${state.account || ''}`, 5000, async () => {
    // Reads made in the same moment are grouped into one network request by the client.
    const [b, w, n] = await Promise.all([read('BOND').catch(() => null), read('disputeWindow').catch(() => null), read('marketCount')]);
    if (b != null) {
      state.bond = b;
      state.bondText = `${Number(b) / 1e18} tBNB`;
    }
    if (w != null) state.disputeWindow = Number(w);
    const ids = Array.from({ length: Number(n) }, (_, i) => BigInt(i)).reverse();
    return Promise.all(
      ids.map(async (id) => {
        const [m, f, c, st] = await Promise.all([
          read('getMarket', [id]),
          state.account ? read('forecastOf', [id, state.account]) : 0,
          state.account ? read('hasClaimed', [id, state.account]) : false,
          state.account ? read('forecastSettled', [id, state.account]) : false,
        ]);
        return { id, m, mine: { forecast: Number(f), claimed: c, settled: st } };
      }),
    );
  });
}


function card({ id, m, mine }) {
  const status = STATUS[Number(m.status)];
  const closed = Number(m.closeTime) <= Math.floor(Date.now() / 1000);
  const isOwner = same(state.account, state.owner);
  const now = Math.floor(Date.now() / 1000);
  const winEnd = Number(m.proposedAt) + (state.disputeWindow || 1800);
  let actions = '';

  if (status === 'Open' && !closed) {
    actions = `
      <div class="bet" data-bet="${id}">
        <div class="seg" role="group" aria-label="Your side">
          <button data-side="yes" aria-pressed="true">YES</button><button data-side="no" aria-pressed="false">NO</button>
        </div>
        <input data-amt aria-label="Amount in tUSD" inputmode="decimal" placeholder="Amount" />
        <button class="btn primary small" data-act="bet">Place hidden position</button>
      </div>
      <div class="row">
        <span class="hint" style="margin:0">Free forecast, no money:</span>
        <button class="btn small" data-act="fc-yes" ${mine.forecast ? 'disabled' : ''}>YES</button>
        <button class="btn small" data-act="fc-no" ${mine.forecast ? 'disabled' : ''}>NO</button>
        ${mine.forecast ? `<span class="tag public">You forecast ${mine.forecast === 1 ? 'YES' : 'NO'}</span>` : ''}
      </div>`;
  } else if (status === 'Open') {
    actions = `<button class="btn small primary" data-act="close">Close market</button><span class="hint" style="margin:0">Trading has ended. Anyone can close the market.</span>`;
  } else if (status === 'Closed') {
    actions = `<button class="btn small primary" data-act="finalize">Reveal pool totals</button><span class="hint" style="margin:0">Decrypts only the two totals, never anyone's position. Anyone can do this.</span>`;
  } else if (status === 'Finalized') {
    actions = `<span class="hint" style="margin:0">Waiting for the keeper to post the result after ${esc(when(m.resolveAfter))}, using live prices.</span>
      ${Number(m.resolveAfter) + 7 * 86400 <= now ? '<button class="btn small danger" data-act="stale">Void stale market and refund</button>' : ''}
      ${isOwner ? '<button class="btn small danger" data-act="void">Void and refund</button>' : ''}`;
  } else if (status === 'Proposed') {
    actions = `<span class="hint" style="margin:0">Proposed: <b>${m.proposedYes ? 'YES' : 'NO'}</b>. ${now >= winEnd ? 'Dispute window is over.' : `Anyone can dispute until ${esc(when(winEnd))} by locking ${esc(state.bondText)}.`}</span>
      ${now < winEnd ? '<button class="btn small danger" data-act="dispute">Dispute this result</button>' : '<button class="btn small primary" data-act="accept">Make result final</button>'}`;
  } else if (status === 'Disputed') {
    actions = isOwner
      ? `<button class="btn small primary" data-act="arb-yes">Decide YES</button><button class="btn small primary" data-act="arb-no">Decide NO</button><button class="btn small danger" data-act="arb-void">Void and refund</button>`
      : `<span class="hint" style="margin:0">Disputed. The owner is deciding. If nothing is decided within 7 days of measurement, anyone can void it and everyone is refunded.</span>`;
  } else {
    actions = `<button class="btn small primary" data-act="claim" ${mine.claimed ? 'disabled' : ''}>${mine.claimed ? 'Claimed' : 'Claim'}</button>
      ${status === 'Resolved' && mine.forecast ? `<button class="btn small" data-act="settle" ${mine.settled ? 'disabled' : ''}>${mine.settled ? 'Forecast scored' : 'Score my forecast'}</button>` : ''}
      ${!m.bondReleased ? '<button class="btn small" data-act="bond">Release creator bond</button>' : ''}`;
  }

  const pools = ['Finalized', 'Proposed', 'Disputed', 'Resolved', 'Voided'].includes(status)
    ? `<div class="kv"><span class="k">Pool totals (public after close)</span><span>YES ${esc(fmt(m.yesPoolClear))} · NO ${esc(fmt(m.noPoolClear))} tUSD</span></div>`
    : '';
  const outcome = status === 'Resolved' ? `<span class="tag hidden">Resolved ${m.yesWon ? 'YES' : 'NO'}</span>` : '';
  const statusTag =
    status === 'Voided'
      ? '<span class="tag status-Voided" title="No one won or the market was cancelled; stakes are returned">Refunded</span>'
      : `<span class="tag status-${status}">${status}</span>`;
  const ai = isCurator(m) ? `<span class="tag ai">${ico('spark', 13)}Phorva AI curator</span>` : '';
  const asset = m.asset ? `<span class="tag">${esc(assetName(m.asset))}${Number(m.kind) === 1 && m.asset2 ? ` vs ${esc(assetName(m.asset2))}` : ''}</span>` : '';

  return `<article class="card market" data-id="${id}">
    <header>
      <div>
        <div class="badges">${catChip(m)}${asset}${ai}</div>
        <h3>${esc(m.question)}</h3>
      </div>
      <span class="tags">${statusTag} ${outcome}</span>
    </header>
    <div class="facts">
      <span>#${id}</span>
      <span>${closed ? 'Trading closed' : 'Trading closes'} ${esc(when(m.closeTime))}</span>
      <span>Measured ${esc(when(m.resolveAfter))}</span>
      <span>By ${esc(m.creator.slice(0, 6))}…${esc(m.creator.slice(-4))}</span>
    </div>
    <details><summary>How this market resolves</summary>
      <p style="margin-top:8px">${esc(m.resolutionRule)}</p>
      ${ruleHint(m)}
      ${m.newsSource ? `<p class="hint">Triggered by: ${esc(m.newsSource.replace(/^[^|]*\|[^|]*\|[^|]*\|\s*/, ''))}</p>` : ''}
    </details>
    <div>
      ${splitBar(m)}
      <p class="hint">Community forecasts are free and public. Money positions stay hidden until the market closes.</p>
    </div>
    ${pools}
    <div class="actions">${actions}</div>
    <div class="actions" style="border-top:0;padding-top:0">
      <button class="btn quiet small" data-act="mine" ${state.account ? '' : 'disabled'}>Reveal my position</button>
      <span class="mono" data-mine>${secret(`m${id}`, 'Your position')}</span>
    </div>
  </article>`;
}

function ruleHint(m) {
  if (!m.asset) return '<p class="hint">Resolved by the Phorva resolver with a cited source. If nobody resolves it within 7 days everyone is refunded.</p>';
  const at = esc(when(m.resolveAfter));
  const k = Number(m.kind);
  let line;
  if (k === 1) line = `${esc(assetName(m.asset))} beats ${esc(assetName(m.asset2))} in percentage change since creation`;
  else if (k === 2) line = `${esc(assetName(m.asset))} moves at least ${esc(String(Number(m.targetPrice) / 100))}% from $${esc(String(Number(m.baselinePrice) / 1e8))}, up or down`;
  else line = `${esc(assetName(m.asset))} ${m.yesIfBelow ? 'below' : 'at or above'} $${esc(String(Number(m.targetPrice) / 1e8))}`;
  const ai = isCurator(m) ? ' Published by the Phorva AI curator from live news.' : '';
  return `<p class="hint">Settled automatically from live prices: YES if ${line}, measured ${at}.${ai}</p>`;
}

export async function mount(root, alive) {
  root.innerHTML = `
    <div class="market-bar">
      ${head('Markets', 'Forecast for free, or take a position where nobody can see your side or your size. Only you can read your positions.')}
      <a class="btn primary" style="text-decoration:none" href="#/news">${ico('plus', 16)}Create a market</a>
    </div>
    <div class="tabs" id="tabs" role="group" aria-label="Category"></div>
    <div id="list" style="margin-top:18px"><p class="empty">Loading markets…</p></div>${needsWallet()}`;
  const list = root.querySelector('#list');
  const items = await loadMarkets();
  if (!alive()) return;

  const drawList = () => {
    const shown = items.filter((i) => state.cat === 'all' || categoryOf(i.m) === state.cat);
    const quiet = shown.filter((i) => isEmptyVoid(i.m));
    const live = sortMarkets(shown.filter((i) => !isEmptyVoid(i.m)));
    list.innerHTML = live.length || quiet.length
      ? `${live.length ? `<div class="market-grid">${live.map(card).join('')}</div>` : '<p class="empty">No active markets in this category yet. The Phorva AI curator posts new ones through the day, or you can create one.</p>'}
        ${quiet.length ? `<details class="quiet-group"><summary>Closed with no trades (${quiet.length})</summary><div class="market-grid">${quiet.map(card).join('')}</div></details>` : ''}`
      : `<section class="card"><div class="empty-box"><span class="logo"></span><h2>No markets here yet</h2><p>Markets start from news. Create one, or wait for the Phorva AI curator to post the next one.</p><a class="btn primary" style="text-decoration:none" href="#/news">Create a market</a></div></section>`;
  };
  const drawTabs = () => {
    const live = items.filter((i) => !isEmptyVoid(i.m));
    root.querySelector('#tabs').innerHTML = CATS.map(([id, label]) => {
      const n = id === 'all' ? live.length : live.filter((i) => categoryOf(i.m) === id).length;
      return `<button class="tab" data-cat="${id}" aria-pressed="${state.cat === id}">${esc(label)}${n ? ` · ${n}` : ''}</button>`;
    }).join('');
  };
  drawTabs();
  drawList();
  root.querySelector('#tabs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-cat]');
    if (!b) return;
    state.cat = b.dataset.cat;
    drawTabs();
    drawList();
  });

  const byId = new Map(items.map((i) => [String(i.id), i]));
  const done = (hash) => hash && refresh();

  list.addEventListener('click', async (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    const art = btn.closest('article');
    if (!art) return;
    const id = BigInt(art.dataset.id);
    const item = byId.get(art.dataset.id);

    // side toggle
    if (btn.dataset.side) {
      art.querySelectorAll('[data-side]').forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
      return;
    }
    switch (btn.dataset.act) {
      case 'fc-yes':
      case 'fc-no':
        return done(await tx('Forecast', () => write('forecast', [id, btn.dataset.act === 'fc-yes'])));
      case 'bet': {
        try {
          const isYes = art.querySelector('[data-side][aria-pressed="true"]').dataset.side === 'yes';
          const amount = parseAmount(art.querySelector('[data-amt]').value);
          if (state.balance != null && amount > state.balance) {
            throw new Error(`Your revealed balance is ${fmt(state.balance)} tUSD, which is less than ${fmt(amount)}. Nothing would be staked.`);
          }
          return done(
            await tx('Hidden position', async (say) => {
              say('encrypting your side and amount in your browser');
              const [side, amt, proof] = await encryptPosition(isYes, amount);
              return write('placePosition', [id, side, amt, proof]);
            }),
          );
        } catch (err) {
          return notify(esc(friendly(err)), 'err');
        }
      }
      case 'close':
        return done(await tx('Close market', () => write('closeMarket', [id])));
      case 'finalize':
        return done(
          await tx('Reveal pool totals', async (say) => {
            say('asking the key service to decrypt the two pool totals');
            const [yh, nh] = await read('poolHandles', [id]);
            const r = await state.sdk.decryption.decryptPublicValues([yh, nh]);
            const pick = (h) => BigInt(r.clearValues[Object.keys(r.clearValues).find((k) => k.toLowerCase() === h.toLowerCase())]);
            return write('finalizeMarket', [id, pick(yh), pick(nh), r.decryptionProof]);
          }),
        );
      case 'void':
        return done(await tx('Void market', () => write('voidMarket', [id, false])));
      case 'stale':
        return done(await tx('Void stale market', () => write('voidStale', [id])));
      case 'dispute':
        return done(await tx('Dispute result', () => write('dispute', [id], state.bond)));
      case 'accept':
        return done(await tx('Make result final', () => write('finalizeResult', [id])));
      case 'arb-yes':
        return done(await tx('Decide YES', () => write('arbitrate', [id, true, false])));
      case 'arb-no':
        return done(await tx('Decide NO', () => write('arbitrate', [id, false, false])));
      case 'arb-void':
        return done(await tx('Void market', () => write('arbitrate', [id, false, true])));
      case 'bond':
        return done(await tx('Release bond', () => write('releaseBond', [id])));
      case 'claim':
        return done(await tx('Claim', () => write('claim', [id])));
      case 'settle':
        return done(await tx('Score forecast', () => write('settleForecast', [id])));
      case 'mine': {
        const key = `m${id}`;
        const slot = art.querySelector('[data-mine]');
        if (btn.dataset.shown === '1') {
          reveil(slot, key);
          btn.dataset.shown = '0';
          btn.textContent = 'Reveal my position';
          return;
        }
        try {
          if (btn.dataset.text === undefined) {
            notify('Approve the signature request in your wallet to decrypt.', 'busy');
            const [y, n, t] = await read('positionOf', [id, state.account]);
            const [yv, nv, tv] = await decryptHandles([y, n, t]);
            notify('');
            btn.dataset.text = tv === 0n ? 'No position' : `YES ${fmt(yv)} · NO ${fmt(nv)} tUSD`;
          }
          unveil(slot, key, btn.dataset.text);
          btn.dataset.shown = '1';
          btn.textContent = 'Hide my position';
        } catch (err) {
          notify(esc(friendly(err)), 'err');
        }
        return;
      }
    }
    void item;
    void pub;
  });
}
