import { state, esc, read, secret, unveil, revealBalance, decryptHandles, fmt, friendly, notify } from '../core.js';
import { head, needsWallet } from './util.js';
import { loadMarkets } from './markets.js';

export async function mount(root, alive) {
  if (!state.account) {
    root.innerHTML = `${head('Portfolio', 'Your balance, your forecasting record and your positions in one place.')}<section class="sheet"><h2>Connect your wallet</h2><p class="lede">Your portfolio is private, so it needs your wallet to read it.</p>${needsWallet()}</section>`;
    return;
  }
  const [correct, total] = await Promise.all([read('reputationCorrect', [state.account]), read('reputationTotal', [state.account])]);
  const items = await loadMarkets();
  if (!alive()) return;
  const acc = total ? Math.round((Number(correct) / Number(total)) * 100) : null;

  root.innerHTML = `
    ${head('Portfolio', 'Your balance, your forecasting record and your positions in one place. Only you can read the hidden parts.')}
    <div class="stack">
      <section class="sheet layered">
        <h2>Balance</h2>
        <div class="balance">${secret('bal', 'Encrypted balance')}<small>tUSD</small></div>
        <div class="row"><button class="btn primary" id="revealAll">Reveal balance and positions</button></div>
        <p class="hint">One wallet signature decrypts everything on this page.</p>
      </section>
      <section class="sheet">
        <h2>Forecasting record</h2>
        <div class="kv"><span class="k">Correct forecasts</span><span><b>${Number(correct)}</b> of ${Number(total)}</span></div>
        <div class="kv"><span class="k">Accuracy</span><span><b>${acc === null ? 'No scored forecasts yet' : `${acc}%`}</b></span></div>
        <p class="hint">Forecasts are free and public, and they are scored after a market resolves.</p>
      </section>
      <section class="sheet">
        <h2>Positions</h2>
        ${
          items.length
            ? `<table class="preview"><thead><tr><th>Market</th><th>Your hidden position</th></tr></thead><tbody>${items
                .map(({ id, m }) => `<tr><td>#${id} ${esc(m.question)}</td><td>${secret(`p${id}`, 'Encrypted position')}</td></tr>`)
                .join('')}</tbody></table>`
            : '<p class="empty">No markets yet.</p>'
        }
      </section>
    </div>`;

  if (state.balance != null) unveil(root, 'bal', fmt(state.balance));
  root.querySelector('#revealAll').addEventListener('click', async () => {
    try {
      notify('Approve the signature request in your wallet to decrypt.', 'busy');
      const handles = [await read('confidentialBalanceOf', [state.account])];
      for (const { id } of items) {
        const [y, n, t] = await read('positionOf', [id, state.account]);
        handles.push(y, n, t);
      }
      const vals = await decryptHandles(handles);
      state.balance = vals[0];
      unveil(root, 'bal', fmt(vals[0]));
      items.forEach(({ id }, i) => {
        const [y, n, t] = vals.slice(1 + i * 3, 4 + i * 3);
        unveil(root, `p${id}`, t === 0n ? 'None' : `YES ${fmt(y)} · NO ${fmt(n)}`);
      });
      notify('');
    } catch (e) {
      notify(esc(friendly(e)), 'err');
    }
  });
  void revealBalance;
}
