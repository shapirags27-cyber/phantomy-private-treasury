import { state, esc, read, secret, unveil, revealBalance, fmt, loadActivity, activityHtml, tx, write, friendly, notify } from '../core.js';
import { head, refresh } from './util.js';

export async function mount(root, alive) {
  root.innerHTML = `
    ${head('Your confidential balance', 'Phorva Veil keeps what you hold, send and bet encrypted. The chain shows that things happened. It never shows how much.')}
    <div class="stack">
      <section class="sheet layered" id="bal">
        <h2>Balance</h2>
        <div class="balance">${secret('bal', 'Encrypted balance')}<small>tUSD</small></div>
        <div class="row">
          <button class="btn primary" id="reveal" ${state.account ? '' : 'disabled'}>Reveal balance</button>
          <button class="btn" id="faucet" ${state.account ? '' : 'disabled'}>Claim 1,000 test funds</button>
          <a class="btn quiet" href="#/send" style="text-decoration:none">Multi-send</a>
        </div>
        <p class="hint" id="balHint">${state.account ? 'Revealing asks your wallet for a signature. The amount is decrypted for you alone.' : 'Connect your wallet to see your balance.'}</p>
      </section>
      <section>
        <div class="visibility">
          <div>
            <h3>Everyone can see</h3>
            <ul><li>Which addresses sent or received</li><li>When a payment or bet happened</li><li>Market questions and rules</li><li>Pool totals, after a market closes</li></ul>
          </div>
          <div>
            <h3>Only you can read</h3>
            <ul><li>Your balance</li><li>Every amount you send or receive</li><li>Your agent's spending limits</li><li>Which side you bet on, and how much</li></ul>
          </div>
        </div>
      </section>
      <section class="sheet">
        <h2>Recent activity</h2>
        <p class="lede">Everything the contract did in the last few hours, as the public sees it.</p>
        <div id="feed"><p class="empty">Loading…</p></div>
      </section>
    </div>`;

  if (state.balance != null) unveil(root, 'bal', fmt(state.balance));

  root.querySelector('#reveal').addEventListener('click', async () => {
    try {
      notify('Approve the signature request in your wallet to decrypt.', 'busy');
      const v = await revealBalance();
      unveil(root, 'bal', fmt(v));
      notify('');
    } catch (e) {
      notify(esc(friendly(e)), 'err');
    }
  });
  root.querySelector('#faucet').addEventListener('click', async () => {
    const hash = await tx('Claim test funds', () => write('claimTestFunds', []));
    if (hash) {
      state.balance = null;
      refresh();
    }
  });

  try {
    const items = await loadActivity();
    if (alive()) root.querySelector('#feed').innerHTML = activityHtml(items);
  } catch {
    if (alive()) root.querySelector('#feed').innerHTML = '<p class="empty">Activity could not load from the public RPC. Reload to retry.</p>';
  }
  void read;
}
