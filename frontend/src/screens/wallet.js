import { state, esc, read, secret, unveil, revealBalance, fmt, parseAmount, tx, write, encryptAmounts, isAddress, friendly, notify, when, same } from '../core.js';
import { head, refresh, needsWallet, showError } from './util.js';

export async function mount(root) {
  let nextClaim = 0;
  if (state.account) {
    try {
      const [last, cooldown] = await Promise.all([read('lastFaucetClaim', [state.account]), read('FAUCET_COOLDOWN')]);
      nextClaim = Number(last) + Number(cooldown);
    } catch {
      /* optional */
    }
  }
  const canClaim = !nextClaim || nextClaim <= Math.floor(Date.now() / 1000);

  root.innerHTML = `
    ${head('Wallet', 'Hold tUSD, claim test funds and send to one person. To pay several people at once, use Multi-send.')}
    <div class="stack">
      <section class="sheet layered">
        <h2>Balance</h2>
        <div class="balance">${secret('bal', 'Encrypted balance')}<small>tUSD</small></div>
        <div class="row">
          <button class="btn primary" id="reveal" ${state.account ? '' : 'disabled'}>Reveal balance</button>
          <button class="btn" id="faucet" ${state.account && canClaim ? '' : 'disabled'}>Claim 1,000 test funds</button>
        </div>
        <p class="hint">${state.account ? (canClaim ? 'The faucet gives 1,000 tUSD once a day. tUSD is a test unit with no value.' : `Next faucet claim ${esc(when(nextClaim))}.`) : ''}</p>
        ${needsWallet()}
      </section>
      <section class="sheet">
        <h2>Send privately</h2>
        <p class="lede">The amount is encrypted in your browser before it leaves it. Observers see that you paid this address, not how much.</p>
        <label for="to">Recipient address</label>
        <input id="to" class="mono" placeholder="0x…" autocomplete="off" spellcheck="false" />
        <label for="amt">Amount (tUSD)</label>
        <input id="amt" inputmode="decimal" placeholder="25" autocomplete="off" />
        <p class="hint">If the amount is more than your balance, nothing moves and nothing says why. Reveal your balance first to be sure.</p>
        <div class="row" style="margin-top:14px"><button class="btn primary" id="sendBtn" ${state.account ? '' : 'disabled'}>Encrypt and send</button></div>
        <div id="err"></div>
      </section>
    </div>`;

  if (state.balance != null) unveil(root, 'bal', fmt(state.balance));

  root.querySelector('#reveal').addEventListener('click', async () => {
    try {
      notify('Approve the signature request in your wallet to decrypt.', 'busy');
      unveil(root, 'bal', fmt(await revealBalance()));
      notify('');
    } catch (e) {
      notify(esc(friendly(e)), 'err');
    }
  });
  root.querySelector('#faucet').addEventListener('click', async () => {
    if (await tx('Claim test funds', () => write('claimTestFunds', []))) {
      state.balance = null;
      refresh();
    }
  });
  root.querySelector('#sendBtn').addEventListener('click', async () => {
    showError(root, '#err', '');
    try {
      const to = root.querySelector('#to').value.trim();
      if (!isAddress(to)) throw new Error('Enter a valid recipient address that starts with 0x.');
      if (same(to, state.account)) throw new Error('That is your own address. Choose someone else.');
      const amount = parseAmount(root.querySelector('#amt').value);
      if (state.balance != null && amount > state.balance) {
        throw new Error(`Your revealed balance is ${fmt(state.balance)} tUSD, which is less than ${fmt(amount)}. Nothing would move.`);
      }
      const hash = await tx('Private transfer', async (say) => {
        say('encrypting the amount in your browser');
        const { handles, proof } = await encryptAmounts([amount]);
        return write('confidentialTransfer', [to, handles[0], proof]);
      });
      if (hash) {
        state.balance = null;
        refresh();
      }
    } catch (e) {
      showError(root, '#err', friendly(e));
    }
  });
}
