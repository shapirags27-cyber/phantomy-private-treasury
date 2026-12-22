import { state, esc, read, tx, write, isAddress, friendly, same, CONTRACT, EXPLORER } from '../core.js';
import { head, refresh, showError } from './util.js';

export async function mount(root) {
  let count = '…';
  let mine = 0;
  try {
    const n = Number(await read('marketCount'));
    count = String(n);
    if (state.account) {
      const all = await Promise.all(Array.from({ length: n }, (_, i) => read('getMarket', [BigInt(i)]).catch(() => null)));
      mine = all.filter((m) => m && same(m.creator, state.account)).length;
    }
  } catch { /* optional */ }
  let owed = 0n;
  try { if (state.account) owed = await read('pendingWithdrawals', [state.account]); } catch { /* optional */ }
  const isOwner = same(state.account, state.owner);
  const roles = [];
  if (isOwner) roles.push('Owner');
  if (same(state.account, state.resolver)) roles.push('Market resolver');

  root.innerHTML = `
    ${head('Profile', 'Your connection, your roles and how Phorva Veil handles privacy.')}
    <div class="stack">
      <section class="sheet">
        <h2>Account</h2>
        <div class="kv"><span class="k">Wallet</span><span class="mono">${state.account ? esc(state.account) : 'Not connected'}</span></div>
        <div class="kv"><span class="k">Roles</span><span>${roles.length ? esc(roles.join(', ')) : 'Regular user'}</span></div>
        <div class="kv"><span class="k">Network</span><span>BNB Smart Chain testnet (97)</span></div>
        <div class="kv"><span class="k">Contract</span><span><a class="mono" target="_blank" rel="noreferrer noopener" href="${EXPLORER}/address/${CONTRACT}">${esc(CONTRACT)}</a></span></div>
        <div class="kv"><span class="k">Markets you created</span><span>${esc(mine)}</span></div>
        <div class="kv"><span class="k">All markets on Veil</span><span>${esc(count)}</span></div>
        <div class="kv"><span class="k">Bonds to withdraw</span><span>${esc((Number(owed) / 1e18).toString())} tBNB ${owed > 0n ? '<button class="btn small" id="withdraw" style="margin-left:8px">Withdraw</button>' : ''}</span></div>
        <div id="err2"></div>
      </section>
      ${
        isOwner
          ? `<section class="sheet">
        <h2>Owner controls</h2>
        <p class="lede">Choose the keeper account that proposes results, and decide disputed markets on the Markets page. The keeper should hold gas money only.</p>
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
        <div class="kv"><span class="k">Trusted</span><span>An automated keeper proposes each result from live prices, anyone can dispute it, and the owner decides disputes. No decentralized oracle yet</span></div>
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
  root.querySelector('#withdraw')?.addEventListener('click', async () => {
    if (await tx('Withdraw bonds', () => write('withdraw', []))) refresh();
  });
  root.querySelector('#setResolver')?.addEventListener('click', () => run({ field: '#resolver', text: 'Set resolver', args: (v) => [v] }, 'setResolver'));
}
