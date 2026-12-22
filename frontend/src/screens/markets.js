import { state, esc, read, pub, tx, write, encryptPosition, decryptHandles, fmt, parseAmount, friendly, notify, when, same, STATUS } from '../core.js';
import { head, refresh, needsWallet } from './util.js';

export async function loadMarkets() {
  try {
    const [b, w] = await Promise.all([read('BOND'), read('disputeWindow')]);
    state.bond = b;
    state.bondText = `${Number(b) / 1e18} tBNB`;
    state.disputeWindow = Number(w);
  } catch { /* defaults */ }
  const count = Number(await read('marketCount'));
  const ids = Array.from({ length: count }, (_, i) => BigInt(i)).reverse();
  return Promise.all(
    ids.map(async (id) => {
      const m = await read('getMarket', [id]);
      let mine = { forecast: 0, claimed: false, settled: false };
      if (state.account) {
        const [f, c, s] = await Promise.all([
          read('forecastOf', [id, state.account]),
          read('hasClaimed', [id, state.account]),
          read('forecastSettled', [id, state.account]),
        ]);
        mine = { forecast: Number(f), claimed: c, settled: s };
      }
      return { id, m, mine };
    }),
  );
}

const pct = (a, b) => (a + b === 0 ? 50 : Math.round((a / (a + b)) * 100));

function card({ id, m, mine }) {
  const status = STATUS[Number(m.status)];
  const closed = Number(m.closeTime) <= Math.floor(Date.now() / 1000);
  const isOwner = same(state.account, state.owner);
  const now = Math.floor(Date.now() / 1000);
  const winEnd = Number(m.proposedAt) + (state.disputeWindow || 1800);
  const f = (m.forecastYes ?? 0) + (m.forecastNo ?? 0);
  const yes = Number(m.forecastYes);
  const no = Number(m.forecastNo);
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

  return `<article class="sheet market" data-id="${id}">
    <header>
      <h3>${esc(m.question)}</h3>
      <span><span class="tag status-${status}">${status}</span> ${outcome}</span>
    </header>
    <div class="facts">
      <span>#${id}</span>
      <span>${closed ? 'Trading closed' : 'Trading closes'} ${esc(when(m.closeTime))}</span>
      <span>Measured ${esc(when(m.resolveAfter))}</span>
      <span>Created by ${esc(m.creator.slice(0, 6))}…${esc(m.creator.slice(-4))}</span>
    </div>
    <details><summary>How this market resolves</summary>
      <p style="margin-top:8px">${esc(m.resolutionRule)}</p>
      ${ruleHint(m)}
      ${m.newsSource ? `<p class="hint">Triggered by: ${esc(m.newsSource)}</p>` : ''}
    </details>
    <div>
      <div class="bar" aria-label="Free forecasts"><i style="width:${pct(yes, no)}%"></i><i style="width:${100 - pct(yes, no)}%"></i></div>
      <p class="hint">Free forecasts: ${yes} YES, ${no} NO${f ? '' : ' (none yet)'}. Money positions are hidden until the market closes.</p>
    </div>
    ${pools}
    <div class="actions">${actions}</div>
    <div class="actions" style="border-top:0;padding-top:0">
      <button class="btn quiet small" data-act="mine" ${state.account ? '' : 'disabled'}>Reveal my position</button>
      <span class="mono" data-mine></span>
    </div>
  </article>`;
}

function ruleHint(m) {
  if (!m.asset) return '<p class="hint">Text-only market: settled by hand, with refunds if nobody settles within 7 days.</p>';
  const at = esc(when(m.resolveAfter));
  const k = Number(m.kind);
  let line;
  if (k === 1) line = `${esc(m.asset)} beats ${esc(m.asset2)} in percentage change since creation`;
  else if (k === 2) line = `${esc(m.asset)} moves at least ${esc(String(Number(m.targetPrice) / 100))}% from $${esc(String(Number(m.baselinePrice) / 1e8))}, up or down`;
  else line = `${esc(m.asset)}/USD ${m.yesIfBelow ? 'below' : 'at or above'} $${esc(String(Number(m.targetPrice) / 1e8))}`;
  const ai = (m.newsSource || '').startsWith('Phorva AI curator') ? ' Published by the Phorva AI curator from live news.' : '';
  return `<p class="hint">Settled automatically from live prices: YES if ${line}, measured ${at}.${ai}</p>`;
}

export async function mount(root, alive) {
  root.innerHTML = `${head('Markets', 'Forecast for free, or take a position where nobody can see your side or your size. Positions only become visible to you.')}
    <div class="stack" id="list"><p class="empty">Loading markets…</p></div>${needsWallet()}`;
  const list = root.querySelector('#list');
  const items = await loadMarkets();
  if (!alive()) return;
  list.innerHTML = items.length
    ? items.map(card).join('')
    : '<section class="sheet"><h2>No markets yet</h2><p class="lede">Markets start from news. Paste a headline on the News page and publish one. Anyone can.</p><div class="row" style="margin-top:14px"><a class="btn primary" style="text-decoration:none" href="#/news">Go to News</a></div></section>';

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
        try {
          notify('Approve the signature request in your wallet to decrypt.', 'busy');
          const [y, n, t] = await read('positionOf', [id, state.account]);
          const [yv, nv, tv] = await decryptHandles([y, n, t]);
          notify('');
          art.querySelector('[data-mine]').textContent = tv === 0n ? 'You have no position here.' : `YES ${fmt(yv)} · NO ${fmt(nv)} tUSD`;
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
