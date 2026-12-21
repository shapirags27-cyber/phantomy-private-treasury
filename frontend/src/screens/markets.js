import { state, esc, read, pub, tx, write, encryptPosition, decryptHandles, fmt, parseAmount, friendly, notify, when, same, STATUS } from '../core.js';
import { head, refresh, needsWallet } from './util.js';

export async function loadMarkets() {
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
  const isResolver = same(state.account, state.resolver);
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
    actions = isResolver
      ? `<button class="btn small primary" data-act="res-yes">Resolve YES</button><button class="btn small primary" data-act="res-no">Resolve NO</button><button class="btn small danger" data-act="void">Void and refund</button>`
      : `<span class="hint" style="margin:0">Waiting for the resolver to post the result.</span>`;
  } else {
    actions = `<button class="btn small primary" data-act="claim" ${mine.claimed ? 'disabled' : ''}>${mine.claimed ? 'Claimed' : 'Claim'}</button>
      ${status === 'Resolved' && mine.forecast ? `<button class="btn small" data-act="settle" ${mine.settled ? 'disabled' : ''}>${mine.settled ? 'Forecast scored' : 'Score my forecast'}</button>` : ''}`;
  }

  const pools = ['Finalized', 'Resolved', 'Voided'].includes(status)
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
      <span>${closed ? 'Closed' : 'Closes'} ${esc(when(m.closeTime))}</span>
      <span>Created by ${esc(m.creator.slice(0, 6))}…${esc(m.creator.slice(-4))}</span>
    </div>
    <details><summary>How this market resolves</summary>
      <p style="margin-top:8px">${esc(m.resolutionRule)}</p>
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

export async function mount(root, alive) {
  root.innerHTML = `${head('Markets', 'Forecast for free, or take a position where nobody can see your side or your size. Positions only become visible to you.')}
    <div class="stack" id="list"><p class="empty">Loading markets…</p></div>${needsWallet()}`;
  const list = root.querySelector('#list');
  const items = await loadMarkets();
  if (!alive()) return;
  list.innerHTML = items.length
    ? items.map(card).join('')
    : '<section class="sheet"><h2>No markets yet</h2><p class="lede">Markets start from news. Paste a headline on the News page, or ask the owner to publish one.</p><div class="row" style="margin-top:14px"><a class="btn primary" style="text-decoration:none" href="#/news">Go to News</a></div></section>';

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
      case 'res-yes':
        return done(await tx('Resolve YES', () => write('resolveMarket', [id, true])));
      case 'res-no':
        return done(await tx('Resolve NO', () => write('resolveMarket', [id, false])));
      case 'void':
        return done(await tx('Void market', () => write('voidMarket', [id])));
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
