import { state, esc, read, tx, write, isAddress, friendly, same, CONTRACT, EXPLORER } from '../core.js';
import { head, refresh, showError } from './util.js';

export async function mount(root) {
  let count = '…';
  try { count = String(await read('marketCount')); } catch { /* optional */ }
  const isOwner = same(state.account, state.owner);
  const roles = [];
  if (isOwner) roles.push('Owner');
  if (same(state.account, state.resolver)) roles.push('Market resolver');
  if (state.isCreator) roles.push('Market creator');

  root.innerHTML = `
    ${head('Profile', 'Your connection, your roles and how Phorva Veil handles privacy.')}
    <div class="stack">
      <section class="sheet">
        <h2>Account</h2>
        <div class="kv"><span class="k">Wallet</span><span class="mono">${state.account ? esc(state.account) : 'Not connected'}</span></div>
        <div class="kv"><span class="k">Roles</span><span>${roles.length ? esc(roles.join(', ')) : 'Regular user'}</span></div>
        <div class="kv"><span class="k">Network</span><span>BNB Smart Chain testnet (97)</span></div>
        <div class="kv"><span class="k">Contract</span><span><a class="mono" target="_blank" rel="noreferrer noopener" href="${EXPLORER}/address/${CONTRACT}">${esc(CONTRACT)}</a></span></div>
        <div class="kv"><span class="k">Markets created</span><span>${esc(count)}</span></div>
      </section>
      ${
        isOwner
          ? `<section class="sheet">
        <h2>Owner controls</h2>
        <p class="lede">Approve market creators and choose who resolves markets. In this version both are trusted accounts.</p>
        <label for="creator">Approve a market creator</label>
        <input id="creator" class="mono" placeholder="0x…" spellcheck="false" />
        <div class="row" style="margin-top:10px"><button class="btn small" id="addCreator">Approve creator</button></div>
        <label for="resolver">Set the market resolver</label>
        <input id="resolver" class="mono" placeholder="0x…" spellcheck="false" />
        <div class="row" style="margin-top:10px"><button class="btn small" id="setResolver">Set resolver</button></div>
        <div id="err"></div>
      </section>`
          : ''
      }
      <section class="sheet">
        <h2>What this version does and does not do</h2>
        <div class="kv"><span class="k">Hidden</span><span>Balances, payment amounts, agent limits, bet sides and sizes</span></div>
        <div class="kv"><span class="k">Public</span><span>Addresses, timing, market text, free forecasts, pool totals after close</span></div>
        <div class="kv"><span class="k">Trusted</span><span>One resolver account decides each market. There is no oracle yet</span></div>
        <div class="kv"><span class="k">Not real money</span><span>tUSD is a test unit from a faucet. This is unaudited testnet software</span></div>
      </section>
    </div>`;

  const run = async (label, fn) => {
    showError(root, '#err', '');
    try {
      const v = root.querySelector(label.field).value.trim();
      if (!isAddress(v)) throw new Error('Enter a valid address that starts with 0x.');
      if (await tx(label.text, () => write(fn, label.args(v)))) refresh();
    } catch (e) {
      showError(root, '#err', friendly(e));
    }
  };
  root.querySelector('#addCreator')?.addEventListener('click', () => run({ field: '#creator', text: 'Approve creator', args: (v) => [v, true] }, 'setMarketCreator'));
  root.querySelector('#setResolver')?.addEventListener('click', () => run({ field: '#resolver', text: 'Set resolver', args: (v) => [v] }, 'setResolver'));
}
