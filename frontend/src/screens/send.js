import { state, esc, read, fmt, parseAmount, tx, write, encryptAmounts, decryptHandles, isAddress, friendly, notify, same, short } from '../core.js';
import { head, refresh, needsWallet, showError } from './util.js';

const MAX = 20;

export async function mount(root) {
  let rows = state.draft?.rows?.length ? state.draft.rows.map((r) => ({ ...r })) : [{ to: '', amount: '' }, { to: '', amount: '' }];
  const fromAssistant = !!state.draft;
  state.draft = null;

  root.innerHTML = `
    ${head('Multi-send', 'Pay up to 20 people in one transaction. Each person gets a different amount, and every amount stays encrypted.')}
    <div class="stack">
      ${fromAssistant ? '<p class="sheet" style="border-color:var(--veil)">The AI assistant filled in this draft. Check every address and amount. Nothing is sent until you approve it in your wallet.</p>' : ''}
      <section class="sheet">
        <h2>Recipients</h2>
        <div class="recipients" id="rows"></div>
        <div class="row" style="margin-top:12px">
          <button class="btn quiet small" id="add">Add recipient</button>
          <button class="btn quiet small" id="toggleImport">Paste a list</button>
        </div>
        <div id="importBox" hidden>
          <label for="csv">One recipient per line: address, amount</label>
          <textarea id="csv" class="mono" placeholder="0xAbc…, 50&#10;0xDef…, 150"></textarea>
          <div class="row" style="margin-top:10px"><button class="btn small" id="doImport">Use this list</button></div>
        </div>
        <div class="total"><span>Total to send</span><strong id="total">0 tUSD</strong></div>
        <p class="hint">The whole batch succeeds or fails together. If your balance can't cover the total, nobody is paid and you are not charged. Reveal your balance on the Wallet page first.</p>
        <div class="row" style="margin-top:14px"><button class="btn primary" id="sendBtn" ${state.account ? '' : 'disabled'}>Encrypt and send</button></div>
        <div id="err"></div>
        ${needsWallet()}
      </section>
      <section class="sheet" id="resultCard" hidden>
        <h2>Result</h2>
        <p class="lede" id="resultText"></p>
      </section>
    </div>`;

  const list = root.querySelector('#rows');
  const draw = () => {
    list.innerHTML = rows
      .map(
        (r, i) => `<div class="recipient">
          <input class="mono" data-f="to" data-i="${i}" value="${esc(r.to)}" placeholder="0x…" aria-label="Recipient ${i + 1} address" spellcheck="false" autocomplete="off" />
          <input data-f="amount" data-i="${i}" value="${esc(r.amount)}" placeholder="0" inputmode="decimal" aria-label="Recipient ${i + 1} amount" autocomplete="off" />
          <button class="btn quiet" data-del="${i}" aria-label="Remove recipient ${i + 1}" ${rows.length === 1 ? 'disabled' : ''}>×</button>
        </div>`,
      )
      .join('');
    updateTotal();
  };
  const updateTotal = () => {
    let t = 0n;
    for (const r of rows) {
      try { t += parseAmount(r.amount); } catch { /* ignore incomplete rows */ }
    }
    root.querySelector('#total').textContent = `${fmt(t)} tUSD`;
  };
  list.addEventListener('input', (e) => {
    const { f, i } = e.target.dataset;
    if (f) { rows[+i][f] = e.target.value; updateTotal(); }
  });
  list.addEventListener('click', (e) => {
    const i = e.target.dataset?.del;
    if (i !== undefined) { rows.splice(+i, 1); draw(); }
  });
  root.querySelector('#add').addEventListener('click', () => {
    if (rows.length >= MAX) return showError(root, '#err', `A batch can have at most ${MAX} recipients.`);
    rows.push({ to: '', amount: '' });
    draw();
  });
  root.querySelector('#toggleImport').addEventListener('click', () => {
    const box = root.querySelector('#importBox');
    box.hidden = !box.hidden;
  });
  root.querySelector('#doImport').addEventListener('click', () => {
    const parsed = root
      .querySelector('#csv')
      .value.split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => {
        const [to = '', amount = ''] = l.split(/[,\s;\t]+/);
        return { to, amount };
      });
    if (!parsed.length) return showError(root, '#err', 'Paste at least one line like: 0xAbc…, 50');
    if (parsed.length > MAX) return showError(root, '#err', `A batch can have at most ${MAX} recipients. You pasted ${parsed.length}.`);
    rows = parsed;
    showError(root, '#err', '');
    draw();
  });

  root.querySelector('#sendBtn').addEventListener('click', async () => {
    showError(root, '#err', '');
    try {
      const to = [];
      const amounts = [];
      rows.forEach((r, i) => {
        if (!isAddress(r.to.trim())) throw new Error(`Recipient ${i + 1} needs a valid address that starts with 0x.`);
        if (same(r.to.trim(), state.account)) throw new Error(`Recipient ${i + 1} is your own address.`);
        to.push(r.to.trim());
        try { amounts.push(parseAmount(r.amount)); } catch (e) { throw new Error(`Recipient ${i + 1}: ${e.message}`); }
      });
      const total = amounts.reduce((a, b) => a + b, 0n);
      if (state.balance != null && total > state.balance) {
        throw new Error(`The total is ${fmt(total)} tUSD but your revealed balance is ${fmt(state.balance)}. Nobody would be paid.`);
      }
      const hash = await tx('Multi-send', async (say) => {
        say('encrypting every amount in your browser');
        const { handles, proof } = await encryptAmounts(amounts);
        return write('multiSend', [to, handles, proof]);
      });
      if (!hash) return;
      state.balance = null;
      const card = root.querySelector('#resultCard');
      card.hidden = false;
      const text = root.querySelector('#resultText');
      text.innerHTML = `Sent to ${to.length} recipient${to.length > 1 ? 's' : ''}. <button class="btn small" id="check">Check the result</button>`;
      text.querySelector('#check').addEventListener('click', async () => {
        try {
          notify('Approve the signature request in your wallet to read the result.', 'busy');
          const id = (await read('batchCount')) - 1n;
          const [ok] = await decryptHandles([await read('batchSucceeded', [id])]);
          notify('');
          text.textContent = ok
            ? `All ${to.length} payments went through. Total ${fmt(total)} tUSD.`
            : 'Nothing was sent. Your balance was lower than the total, so nobody was paid and you were not charged.';
        } catch (e) {
          notify(esc(friendly(e)), 'err');
        }
      });
    } catch (e) {
      showError(root, '#err', friendly(e));
    }
  });
  void short;
  draw();
}
