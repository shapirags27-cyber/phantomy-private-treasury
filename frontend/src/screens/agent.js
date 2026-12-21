import { state, esc, read, secret, unveil, fmt, parseAmount, tx, write, encryptAmounts, decryptHandles, isAddress, friendly, notify, same, short, ZERO_ADDRESS, U } from '../core.js';
import { head, refresh, needsWallet, showError } from './util.js';

/** Turn a plain-English instruction into payment rows. Runs in the browser; it never signs anything. */
export function parseCommand(text) {
  const addrs = [];
  const masked = text.replace(/0x[a-fA-F0-9]{40}/g, (m) => {
    addrs.push(m);
    return ` ADDR${addrs.length - 1} `;
  });
  if (!addrs.length) return { error: 'I need at least one recipient address that starts with 0x.' };
  if (addrs.length > 20) return { error: 'A batch can have at most 20 recipients.' };

  const tokens = [...masked.matchAll(/ADDR(\d+)|(\d[\d,]*(?:\.\d+)?)/g)].map((m) =>
    m[1] !== undefined ? { addr: addrs[+m[1]] } : { amount: m[2].replace(/,/g, '') },
  );
  const amounts = tokens.filter((t) => t.amount !== undefined);

  let rows = [];
  if (/\b(split|divide|share)\b/i.test(text) && amounts.length === 1) {
    const total = parseAmount(amounts[0].amount);
    const n = BigInt(addrs.length);
    const each = total / n;
    rows = addrs.map((to, i) => ({ to, amount: fmt(i === addrs.length - 1 ? total - each * (n - 1n) : each).replace(/,/g, '') }));
  } else if (/\beach\b/i.test(text) && amounts.length === 1) {
    rows = addrs.map((to) => ({ to, amount: amounts[0].amount }));
  } else {
    let pending = null;
    const waiting = [];
    for (const t of tokens) {
      if (t.amount !== undefined) {
        if (waiting.length) rows.push({ to: waiting.shift(), amount: t.amount });
        else pending = t.amount;
      } else if (pending !== null) {
        rows.push({ to: t.addr, amount: pending });
        pending = null;
      } else waiting.push(t.addr);
    }
    if (waiting.length) return { error: `I could not find an amount for ${short(waiting[0])}. Try "send 50 to 0x… and 75 to 0x…".` };
  }
  if (!rows.length) return { error: 'I could not find an amount. Try "send 50 to 0x…".' };
  try {
    rows.forEach((r) => parseAmount(r.amount));
  } catch (e) {
    return { error: e.message };
  }
  return { rows };
}

export async function mount(root) {
  let agentOf = ZERO_ADDRESS;
  if (state.account) {
    try { agentOf = await read('agentOf', [state.account]); } catch { /* optional */ }
  }
  const hasAgent = agentOf !== ZERO_ADDRESS;

  root.innerHTML = `
    ${head('AI agent', 'Let an assistant prepare your payments, or give an agent its own spending limits. Neither ever holds your keys.')}
    <div class="stack">
      <section class="sheet">
        <h2>Assistant</h2>
        <p class="lede">Write what you want in plain English. The assistant drafts the payments and hands them to Multi-send for you to review and sign. It runs in your browser and cannot send anything itself.</p>
        <label for="cmd">What should I prepare?</label>
        <textarea id="cmd" placeholder="Send 50 to 0x… and 75 to 0x…&#10;Split 300 between 0x… 0x… 0x…"></textarea>
        <div class="row" style="margin-top:12px"><button class="btn primary" id="draft">Prepare draft</button></div>
        <div id="draftOut"></div>
      </section>

      <section class="sheet">
        <h2>Agent with spending limits</h2>
        <p class="lede">Appoint one address as your agent and set two hidden limits: the most it can pay at once, and the most it can pay in total. Outside those limits it pays nothing, and nobody can see why. With no limits set it can pay nothing.</p>
        <div class="kv"><span class="k">Your agent</span><span class="mono">${hasAgent ? esc(agentOf) : 'none'}</span></div>
        <div class="kv"><span class="k">Limit per payment</span>${secret('lim', 'Encrypted limit')}</div>
        <div class="kv"><span class="k">Remaining total budget</span>${secret('bud', 'Encrypted budget')}</div>
        <div class="row" style="margin-top:12px"><button class="btn small" id="revealPolicy" ${hasAgent ? '' : 'disabled'}>Reveal my limits</button></div>
        <label for="agentAddr">Agent address</label>
        <input id="agentAddr" class="mono" placeholder="0x…" spellcheck="false" autocomplete="off" />
        <div class="split" style="gap:12px">
          <div><label for="limit">Most per payment (tUSD)</label><input id="limit" inputmode="decimal" placeholder="300" /></div>
          <div><label for="budget">Most in total (tUSD)</label><input id="budget" inputmode="decimal" placeholder="500" /></div>
        </div>
        <p class="hint">Giving an agent your limits takes two wallet approvals: one to appoint it, one to set the hidden limits.</p>
        <div class="row" style="margin-top:12px">
          <button class="btn primary" id="appoint" ${state.account ? '' : 'disabled'}>Appoint agent and set limits</button>
          <button class="btn danger" id="revoke" ${hasAgent ? '' : 'disabled'}>Revoke agent</button>
        </div>
        <div id="policyErr"></div>
        ${needsWallet()}
      </section>

      <section class="sheet">
        <h2>Pay as an agent</h2>
        <p class="lede">Use this if you were appointed as someone's agent. Enter the person you act for. The payment goes through only if it is inside their hidden limits.</p>
        <label for="principal">Person you act for</label>
        <input id="principal" class="mono" placeholder="0x…" spellcheck="false" autocomplete="off" />
        <label for="recipient">Pay to</label>
        <input id="recipient" class="mono" placeholder="0x…" spellcheck="false" autocomplete="off" />
        <label for="payAmt">Amount (tUSD)</label>
        <input id="payAmt" inputmode="decimal" placeholder="200" />
        <div class="row" style="margin-top:14px"><button class="btn primary" id="agentPay" ${state.account ? '' : 'disabled'}>Encrypt and pay</button></div>
        <div id="payErr"></div>
        <p class="lede" id="payResult" style="margin-top:12px"></p>
      </section>
    </div>`;

  // Assistant
  root.querySelector('#draft').addEventListener('click', () => {
    const out = root.querySelector('#draftOut');
    const result = parseCommand(root.querySelector('#cmd').value);
    if (result.error) {
      out.innerHTML = `<p class="err-text">${esc(result.error)}</p>`;
      return;
    }
    const total = result.rows.reduce((a, r) => a + parseAmount(r.amount), 0n);
    out.innerHTML = `
      <table class="preview"><thead><tr><th>Recipient</th><th>Amount (tUSD)</th></tr></thead><tbody>
      ${result.rows.map((r) => `<tr><td class="mono">${esc(r.to)}</td><td>${esc(fmt(parseAmount(r.amount)))}</td></tr>`).join('')}
      </tbody></table>
      <div class="total"><span>Total</span><strong>${esc(fmt(total))} tUSD</strong></div>
      <div class="row" style="margin-top:14px"><button class="btn primary" id="toSend">Review in Multi-send</button></div>`;
    out.querySelector('#toSend').addEventListener('click', () => {
      state.draft = { rows: result.rows };
      location.hash = '#/send';
    });
  });

  // Policy
  root.querySelector('#revealPolicy').addEventListener('click', async () => {
    try {
      notify('Approve the signature request in your wallet to decrypt.', 'busy');
      const [lim, bud] = await decryptHandles([await read('agentLimitOf', [state.account]), await read('agentBudgetOf', [state.account])]);
      unveil(root, 'lim', `${fmt(lim)} tUSD`);
      unveil(root, 'bud', `${fmt(bud)} tUSD`);
      notify('');
    } catch (e) {
      notify(esc(friendly(e)), 'err');
    }
  });
  root.querySelector('#appoint').addEventListener('click', async () => {
    showError(root, '#policyErr', '');
    try {
      const addr = root.querySelector('#agentAddr').value.trim();
      if (!isAddress(addr)) throw new Error('Enter a valid agent address that starts with 0x.');
      if (same(addr, state.account)) throw new Error('Your agent must be a different address from your own.');
      const limit = parseAmount(root.querySelector('#limit').value, { allowZero: true });
      const budget = parseAmount(root.querySelector('#budget').value, { allowZero: true });
      if (limit > budget) throw new Error('The per-payment limit cannot be more than the total budget.');
      if (!(await tx('Appoint agent', () => write('setAgent', [addr])))) return;
      const hash = await tx('Set hidden limits', async (say) => {
        say('encrypting your limits in your browser');
        const { handles, proof } = await encryptAmounts([limit, budget]);
        return write('setAgentPolicy', [handles[0], handles[1], proof]);
      });
      if (hash) refresh();
    } catch (e) {
      showError(root, '#policyErr', friendly(e));
    }
  });
  root.querySelector('#revoke').addEventListener('click', async () => {
    if (await tx('Revoke agent', () => write('revokeAgent', []))) refresh();
  });

  // Act as agent
  root.querySelector('#agentPay').addEventListener('click', async () => {
    showError(root, '#payErr', '');
    try {
      const principal = root.querySelector('#principal').value.trim();
      const recipient = root.querySelector('#recipient').value.trim();
      if (!isAddress(principal) || !isAddress(recipient)) throw new Error('Enter valid addresses that start with 0x.');
      const amount = parseAmount(root.querySelector('#payAmt').value);
      const appointed = await read('agentOf', [principal]);
      if (!same(appointed, state.account)) throw new Error('This wallet is not the appointed agent for that person.');
      const hash = await tx('Agent payment', async (say) => {
        say('encrypting the amount in your browser');
        const { handles, proof } = await encryptAmounts([amount]);
        return write('agentPay', [principal, recipient, handles[0], proof]);
      });
      if (!hash) return;
      const out = root.querySelector('#payResult');
      out.innerHTML = 'Submitted. <button class="btn small" id="checkPay">Did it go through?</button>';
      out.querySelector('#checkPay').addEventListener('click', async () => {
        try {
          notify('Approve the signature request in your wallet to read the result.', 'busy');
          const id = await read('agentRequestCount');
          const [ok] = await decryptHandles([await read('agentWasApproved', [id])]);
          notify('');
          out.textContent = ok ? 'Approved. The payment was inside the limits.' : 'Not paid. The amount was outside the limits, or the balance was too low.';
        } catch (e) {
          notify(esc(friendly(e)), 'err');
        }
      });
    } catch (e) {
      showError(root, '#payErr', friendly(e));
    }
  });
  void U;
}
