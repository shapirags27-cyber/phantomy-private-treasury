// Phorva Veil: shared wallet, Zama SDK, transaction and formatting helpers.
import { createPublicClient, createWalletClient, custom, fallback, http, isAddress, parseEventLogs } from 'viem';
import { bscTestnet as viemBsc } from 'viem/chains';
import { ZamaSDK, memoryStorage } from '@zama-fhe/sdk';
import { createConfig } from '@zama-fhe/sdk/viem';
import { web } from '@zama-fhe/sdk/web';
import { bscTestnet } from '@zama-fhe/sdk/chains';

import { abi } from '../../deploy/PhorvaVeil.json';
import deployed from '../../deploy/bsc-testnet.veil.json';

export { isAddress, abi };
export const CONTRACT = deployed.address;
export const RPC = 'https://bsc-testnet-dataseed.bnbchain.org';
export const EXPLORER = 'https://testnet.bscscan.com';
export const U = 1_000_000n; // 1 tUSD = 1e6 base units
export const MAX_AMOUNT = 1_000_000n * U;
export const ZERO_HANDLE = `0x${'0'.repeat(64)}`;
export const ZERO_ADDRESS = `0x${'0'.repeat(40)}`;
export const STATUS = ['Open', 'Closed', 'Finalized', 'Proposed', 'Disputed', 'Resolved', 'Voided'];

export const bus = new EventTarget();
// The main client groups reads made in the same moment into one multicall and polls for receipts quickly.
// If the main public node is busy or limits a request, the next one answers instead.
const BACKUP_RPCS = ['https://bsc-testnet-rpc.publicnode.com', 'https://data-seed-prebsc-1-s1.bnbchain.org:8545'];
export const pub = createPublicClient({
  chain: viemBsc,
  transport: fallback([http(RPC), ...BACKUP_RPCS.map((u) => http(u))], { retryCount: 1 }),
  pollingInterval: 300,
  batch: { multicall: { wait: 8 } },
});
const pubPlain = createPublicClient({ chain: viemBsc, transport: http(RPC) });
export const state = {
  account: null,
  wallet: null,
  sdk: null,
  busy: false,
  owner: null,
  resolver: null,
  isCreator: false,
  balance: null, // last decrypted balance (bigint) or null
  draft: null, // multi-send draft handed over from the assistant
  cat: 'all', // market category tab shared by Home and Markets
};

// ---------------------------------------------------------------- formatting

export const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const short = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`;
export const same = (a, b) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

export function fmt(v) {
  const neg = v < 0n;
  const a = neg ? -v : v;
  const whole = (a / U).toLocaleString('en-US');
  const frac = (a % U).toString().padStart(6, '0').replace(/0+$/, '');
  return `${neg ? '-' : ''}${whole}${frac ? `.${frac}` : ''}`;
}

export function parseAmount(input, { allowZero = false } = {}) {
  const s = String(input).trim().replace(/,/g, '');
  if (!/^\d+(\.\d{1,6})?$/.test(s)) throw new Error('Enter an amount like 25 or 12.5 (up to 6 decimals).');
  const [w, f = ''] = s.split('.');
  const v = BigInt(w) * U + BigInt(f.padEnd(6, '0'));
  if (v === 0n && !allowZero) throw new Error('The amount must be more than 0.');
  if (v > MAX_AMOUNT) throw new Error('The maximum for a single amount is 1,000,000 tUSD.');
  return v;
}

export function when(ts) {
  const diff = Number(ts) - Math.floor(Date.now() / 1000);
  const abs = Math.abs(diff);
  const text =
    abs < 90 ? `${abs}s` : abs < 5400 ? `${Math.round(abs / 60)} min` : abs < 172800 ? `${Math.round(abs / 3600)} h` : `${Math.round(abs / 86400)} days`;
  return diff >= 0 ? `in ${text}` : `${text} ago`;
}

// ---------------------------------------------------------------- notices

let toastTimer = 0;
export function notify(html, kind = '') {
  const el = document.getElementById('toast');
  if (!el) return;
  clearTimeout(toastTimer);
  el.className = `toast ${kind}`;
  // Working messages stay until the job ends; finished ones can be dismissed and clear themselves.
  el.innerHTML = html ? `<span class="tmsg">${html}</span>${kind === 'busy' ? '' : '<button type="button" class="tx-close" aria-label="Dismiss">\u00d7</button>'}` : '';
  el.hidden = !html;
  if (html && kind === 'ok') toastTimer = setTimeout(() => { el.hidden = true; }, 7000);
  if (html && kind === 'err') toastTimer = setTimeout(() => { el.hidden = true; }, 20000);
}
document.getElementById('toast')?.addEventListener('click', (e) => {
  if (e.target.closest('.tx-close')) e.currentTarget.hidden = true;
});
export const txLink = (hash) =>
  `<a target="_blank" rel="noreferrer noopener" href="${EXPLORER}/tx/${esc(hash)}">View transaction</a>`;

export function friendly(e) {
  const raw = e?.shortMessage || e?.message || String(e);
  const m = raw.match(/reverted with the following reason:\s*([^\n]+)/);
  if (m) return m[1];
  if (/User rejected|denied/i.test(raw)) return 'You cancelled the request in your wallet.';
  if (raw === 'NO_GAS') return 'Your wallet has no test BNB (tBNB) on BNB testnet, so it cannot pay gas. Get free tBNB at https://www.bnbchain.org/en/testnet-faucet, then try again.';
  if (/Internal JSON-RPC error|internal error was received/i.test(raw)) {
    const code = e?.code ?? e?.cause?.code ?? '';
    console.error('wallet internal error', e);
    return `The wallet could not send this transaction (internal error ${code}). Reload the page, check the wallet is on BNB testnet, and try again. If it repeats, send the support team this code.`;
  }
  if (/insufficient funds/i.test(raw)) return 'Your wallet has too little tBNB to pay for gas. Get some from a BNB testnet faucet.';
  return raw.split('\n')[0];
}

// ---------------------------------------------------------------- wallet

let provider = null;
const WALLET_KEY = 'pv-wallet';
const lsGet = () => { try { return localStorage.getItem(WALLET_KEY); } catch { return null; } };
const lsSet = (v) => { try { localStorage.setItem(WALLET_KEY, v); } catch { /* ignore */ } };

/** Every wallet the browser offers: EIP-6963 announcements plus the classic window.ethereum (Mises, Trust, Coinbase, Brave, MetaMask...). */
function discoverWallets() {
  return new Promise((resolve) => {
    const found = new Map();
    const add = (id, name, p) => { if (p && ![...found.values()].some((w) => w.provider === p)) found.set(id, { id, name, provider: p }); };
    const onAnnounce = (e) => { const d = e.detail; if (d?.provider) add(d.info?.rdns || d.info?.name || `w${found.size}`, d.info?.name || 'Wallet', d.provider); };
    window.addEventListener('eip6963:announceProvider', onAnnounce);
    window.dispatchEvent(new Event('eip6963:requestProvider'));
    const injected = () => {
      const eth = window.ethereum;
      if (!eth) return;
      const list = Array.isArray(eth.providers) && eth.providers.length ? eth.providers : [eth];
      for (const p of list) add(`injected:${labelOf(p)}`, labelOf(p), p);
    };
    // mobile browsers (Mises, Trust, Coinbase...) can inject the wallet a moment after load, so wait up to 2.5 s
    let waited = 0;
    const tick = () => {
      injected();
      waited += 250;
      if (found.size || waited >= 2500) {
        window.removeEventListener('eip6963:announceProvider', onAnnounce);
        resolve([...found.values()]);
      } else setTimeout(tick, 250);
    };
    setTimeout(tick, 300);
  });
}
function labelOf(p) {
  if (p.isMises) return 'Mises Wallet';
  if (p.isBraveWallet) return 'Brave Wallet';
  if (p.isTrust || p.isTrustWallet) return 'Trust Wallet';
  if (p.isCoinbaseWallet) return 'Coinbase Wallet';
  if (p.isOkxWallet || p.isOKExWallet) return 'OKX Wallet';
  if (p.isBinance) return 'Binance Wallet';
  if (p.isMetaMask) return 'MetaMask';
  return 'Browser wallet';
}
/** One wallet: use it. Several: use the one used last time, else ask. */
function chooseWallet(list) {
  if (list.length === 1) return Promise.resolve(list[0]);
  const last = lsGet();
  const pick = list.find((w) => w.id === last);
  if (pick) return Promise.resolve(pick);
  return new Promise((resolve) => {
    const el = document.createElement('div');
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.style.cssText = 'position:fixed;inset:0;background:rgba(23,21,50,.72);display:flex;align-items:center;justify-content:center;z-index:60;padding:16px';
    el.innerHTML = `<div class="sheet" style="max-width:380px;width:100%"><h2>Choose a wallet</h2><p class="lede">Your browser has more than one wallet. Pick the one that holds your account.</p>
      <div class="stack" style="gap:8px;margin-top:10px">${list.map((w, i) => `<button class="btn" data-i="${i}">${esc(w.name)}</button>`).join('')}</div>
      <div class="row" style="margin-top:12px"><button class="btn" data-x="1">Cancel</button></div></div>`;
    document.body.appendChild(el);
    el.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      el.remove();
      resolve(b.dataset.x ? null : list[Number(b.dataset.i)]);
    });
  });
}

async function ensureChain(p) {
  const chainId = '0x61';
  try {
    await p.request({ method: 'wallet_switchEthereumChain', params: [{ chainId }] });
  } catch (e) {
    if (e?.code === 4902 || /unrecognized|not added/i.test(e?.message || '')) {
      await p.request({
        method: 'wallet_addEthereumChain',
        params: [
          {
            chainId,
            chainName: 'BNB Smart Chain Testnet',
            nativeCurrency: { name: 'tBNB', symbol: 'tBNB', decimals: 18 },
            rpcUrls: [RPC],
            blockExplorerUrls: [EXPLORER],
          },
        ],
      });
    } else throw e;
  }
}

export async function loadRoles() {
  try {
    const [owner, resolver] = await Promise.all([read('owner'), read('resolver')]);
    Object.assign(state, { owner, resolver });
  } catch {
    /* public RPC hiccup: screens degrade gracefully */
  }
}

const IDLE_MS = 10 * 60 * 1000;
let lastActive = Date.now();
let idleTimer = null;

function buildSession(account) {
  state.account = account;
  state.balance = null;
  state.wallet = createWalletClient({ account, chain: viemBsc, transport: custom(provider) });
  state.sdk = new ZamaSDK(
    createConfig({
      chains: [bscTestnet],
      publicClient: pub,
      walletClient: state.wallet,
      storage: memoryStorage,
      relayers: { [bscTestnet.id]: web() },
    }),
  );
}

/** Connect and sign in. Signing proves control of the account; it costs no gas and sends nothing on-chain. */
function walletName() {
  const p = provider || {};
  const flags = ['isMises', 'isBraveWallet', 'isMetaMask', 'isTrust', 'isCoinbaseWallet', 'isOkxWallet', 'isBitKeep', 'isTokenPocket', 'isBinance'].filter((k) => p[k]);
  return flags.join('+') || 'unknown wallet';
}

export async function connect() {
  let step = 'start';
  hideSessionModal();
  notify('Looking for your wallet…', 'busy');
  const wallets = await discoverWallets();
  if (!wallets.length) {
    notify('No wallet found. Open this page in a browser with a wallet built in (Mises, MetaMask, Trust, Coinbase or OKX app browser), or install a wallet extension, then reload.', 'err');
    return;
  }
  const chosen = await chooseWallet(wallets);
  if (!chosen) { notify(''); return; }
  provider = chosen.provider;
  lsSet(chosen.id);
  listen(provider);
  try {
    notify('Connecting…', 'busy');
    step = 'accounts';
    const accounts = await provider.request({ method: 'eth_requestAccounts' });
    const first = Array.isArray(accounts) ? accounts[0] : accounts;
    const account = typeof first === 'string' ? first : first?.address;
    if (!/^0x[0-9a-fA-F]{40}$/.test(account || '')) throw new Error(`wallet returned no usable address (${JSON.stringify(accounts)?.slice(0, 80)})`);
    step = 'network';
    await ensureChain(provider);
    step = 'signature';
    notify('Approve the sign-in message in your wallet. It is free and sends no transaction.', 'busy');
    const message = `Sign in to Phorva Veil\n\nThis proves you control ${account}.\nIt costs no gas and sends no transaction.\nTime: ${new Date().toISOString()}`;
    const hex = '0x' + Array.from(new TextEncoder().encode(message)).map((b) => b.toString(16).padStart(2, '0')).join('');
    // Wallets disagree on the parameter order, so try the common forms. A user rejection stops immediately.
    const lower = account.toLowerCase();
    const attempts = [[hex, account], [account, hex], [message, account], [hex, lower], [lower, hex], [message, lower]];
    let signed = false;
    let lastErr;
    const seen = [];
    for (const params of attempts) {
      try {
        await provider.request({ method: 'personal_sign', params });
        signed = true;
        break;
      } catch (err) {
        lastErr = err;
        seen.push(`${err?.code ?? '?'}`);
        if (err?.code === 4001 || /reject|denied|cancel/i.test(err?.message || '')) throw err;
      }
    }
    if (!signed) { console.error('personal_sign failed', lastErr); throw new Error(`${lastErr?.message || lastErr} [signature, codes ${seen.join('/')}, ${walletName()}]`); }
    step = 'session';
    buildSession(account);
    prewarm();
    await loadRoles();
    touch();
    startIdleWatch();
    notify('');
    bus.dispatchEvent(new Event('session'));
  } catch (e) {
    state.account = null;
    console.error('connect failed at', step, e);
    notify(`Could not sign in (${step}). ${esc(friendly(e))}`, 'err');
  }
}

/** Load the encryption keys and decryption key pair in the background so the first action is quick. */
function prewarm() {
  const sdk = state.sdk;
  setTimeout(() => {
    if (sdk !== state.sdk) return;
    Promise.allSettled([sdk.decryption?.warmTransportKeyPair?.(), sdk.relayer?.fetchFheEncryptionKeyBytes?.()]).catch(() => {});
  }, 400);
}

/** Forget this wallet in the app (and ask the wallet to revoke the site's access). */
export async function disconnect(reason = 'manual') {
  const had = !!state.account;
  invalidate();
  state.account = null;
  state.wallet = null;
  state.sdk = null;
  state.balance = null;
  prepared.clear();
  try {
    if (reason !== 'wallet') await provider?.request?.({ method: 'wallet_revokePermissions', params: [{ eth_accounts: {} }] });
  } catch { /* not supported by every wallet */ }
  bus.dispatchEvent(new Event('session'));
  if (!had) return;
  if (reason === 'idle') showSessionModal();
  else notify('Disconnected. Connect again to sign in.', 'ok');
}

const touch = () => { lastActive = Date.now(); };
function startIdleWatch() {
  if (idleTimer) return;
  ['pointerdown', 'keydown', 'touchstart', 'scroll', 'visibilitychange'].forEach((ev) =>
    window.addEventListener(ev, touch, { passive: true }),
  );
  idleTimer = setInterval(() => {
    if (state.account && !state.busy && Date.now() - lastActive > IDLE_MS) disconnect('idle');
  }, 15000);
}

function showSessionModal() {
  if (document.getElementById('sessionModal')) return;
  const el = document.createElement('div');
  el.id = 'sessionModal';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-modal', 'true');
  el.style.cssText = 'position:fixed;inset:0;background:rgba(23,21,50,.72);display:flex;align-items:center;justify-content:center;z-index:50;padding:16px';
  el.innerHTML = `<div class="sheet" style="max-width:380px;width:100%">
    <h2>Session ended</h2>
    <p class="lede">You were away for 10 minutes, so we signed you out to protect your balance. Sign in again to continue.</p>
    <div class="row" style="margin-top:14px"><button class="btn primary" id="signInAgain">Sign in</button></div>
  </div>`;
  document.body.appendChild(el);
  el.querySelector('#signInAgain').addEventListener('click', () => connect());
}
function hideSessionModal() {
  document.getElementById('sessionModal')?.remove();
}

const listening = new WeakSet();
function listen(p) {
  if (!p || listening.has(p)) return;
  listening.add(p);
  p.on?.('accountsChanged', (accs) => {
    if (!state.account || p !== provider) return;
    if (!accs?.length) return disconnect('wallet');
    if (accs[0].toLowerCase() !== state.account.toLowerCase()) location.reload();
  });
  p.on?.('chainChanged', () => { if (p === provider) location.reload(); });
}

export async function initWallet() {
  await loadRoles();
}

// ---------------------------------------------------------------- chain access

export const read = async (functionName, args = []) => {
  const req = { address: CONTRACT, abi, functionName, args };
  try {
    return await pub.readContract(req);
  } catch (e) {
    // If the shared multicall contract is unreachable, read directly instead of failing.
    if (/multicall|aggregate3|0xca11/i.test(`${e?.message} ${e?.shortMessage}`)) return pubPlain.readContract(req);
    throw e;
  }
};

// Short-lived cache so screens that share data (home, markets, portfolio) do not repeat the same reads.
const cache = new Map();
export function cached(key, ttlMs, loader) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.p;
  const p = loader();
  cache.set(key, { at: Date.now(), p });
  p.catch(() => cache.delete(key));
  return p;
}
export const invalidate = () => cache.clear();

export function needWallet() {
  if (!state.account) throw new Error('Connect your wallet first.');
}

// Gas needed per kind of call, remembered after the first success. Repeat actions skip the slow estimate round trip.
const gasMemo = new Map();
const memoKey = (fn, args) => `${fn}:${Array.isArray(args?.[0]) ? args[0].length : ''}`;

export const write = async (functionName, args, value) => {
  needWallet();
  const base = { address: CONTRACT, abi, functionName, args, account: state.account, ...(value !== undefined ? { value } : {}) };
  const key = memoKey(functionName, args);
  const known = gasMemo.get(key);
  // First time: estimate ourselves, because encrypted calls are heavy, wallet-side estimation often fails with a vague
  // "Internal JSON-RPC error", and our estimate surfaces the real revert reason.
  // Next times: reuse the remembered amount (with margin) and refresh it in the background, so the wallet prompt
  // appears one network round trip sooner. Unused gas is refunded, so a bigger limit costs nothing extra.
  const estimating = known ? null : pub.estimateContractGas(base);
  const refresh = known ? pub.estimateContractGas(base).then((e) => gasMemo.set(key, e)).catch(() => {}) : null;
  void refresh;
  const [estimate, price] = await Promise.all([estimating ?? Promise.resolve((known * 11n) / 10n), pub.getGasPrice(), gasCheck]);
  if (!known) gasMemo.set(key, estimate);
  // Legacy gas pricing: BSC testnet has a flat gas price and some wallets fail on EIP-1559 fee fields.
  const gasPrice = (price * 12n) / 10n;
  return state.wallet.writeContract({ ...base, chain: viemBsc, gas: (estimate * 13n) / 10n, gasPrice });
};
let gasCheck = null;

/** Run a transaction flow with consistent progress and result messages. Returns the hash, or null on failure. */
export async function tx(label, fn) {
  if (state.busy) return null;
  state.busy = true;
  bus.dispatchEvent(new Event('busy'));
  try {
    needWallet();
    // Check for gas money while the amounts are being encrypted; write() waits for the answer.
    gasCheck = pub.getBalance({ address: state.account }).then((b) => {
      if (b < 1_000_000_000_000_000n) throw new Error('NO_GAS');
    });
    gasCheck.catch(() => {});
    notify(`${esc(label)}: preparing…`, 'busy');
    const hash = await fn((msg) => notify(`${esc(label)}: ${esc(msg)}`, 'busy'));
    // Show the link the moment the wallet hands back the hash, then wait for the block.
    notify(`${esc(label)}: submitted. ${txLink(hash)}. Waiting for the next block…`, 'busy');
    const receipt = await pub.waitForTransactionReceipt({ hash, pollingInterval: 250 });
    if (receipt.status !== 'success') throw new Error('The transaction reverted.');
    invalidate();
    notify(`${esc(label)}: confirmed. ${txLink(hash)}`, 'ok');
    return hash;
  } catch (e) {
    notify(`${esc(label)} failed. ${esc(friendly(e))}`, 'err');
    return null;
  } finally {
    gasCheck = null;
    state.busy = false;
    bus.dispatchEvent(new Event('busy'));
  }
}

export async function encryptAmounts(values) {
  needWallet();
  const { encryptedValues, inputProof } = await state.sdk.encrypt({
    values: values.map((value) => ({ value, type: 'euint64' })),
    contractAddress: CONTRACT,
    userAddress: state.account,
  });
  return { handles: [...encryptedValues], proof: inputProof };
}

// The side and amount are encrypted while the person is still typing, so the wallet prompt can open the moment they press
// the button. Each prepared proof is used once, and only for exactly these values.
const prepared = new Map();
const posKey = (isYes, amount) => `${state.account}|${CONTRACT}|${isYes}|${amount}`;
async function encryptPositionNow(isYes, amount) {
  needWallet();
  const { encryptedValues, inputProof } = await state.sdk.encrypt({
    values: [
      { value: isYes, type: 'ebool' },
      { value: amount, type: 'euint64' },
    ],
    contractAddress: CONTRACT,
    userAddress: state.account,
  });
  return [encryptedValues[0], encryptedValues[1], inputProof];
}
export function preparePosition(isYes, amount) {
  if (!state.account || !state.sdk || !(amount > 0n)) return;
  const key = posKey(isYes, amount);
  if (prepared.has(key)) return;
  if (prepared.size >= 3) prepared.delete(prepared.keys().next().value);
  const p = encryptPositionNow(isYes, amount);
  prepared.set(key, p);
  p.catch(() => prepared.delete(key));
}
export async function encryptPosition(isYes, amount) {
  needWallet();
  const key = posKey(isYes, amount);
  const hit = prepared.get(key);
  prepared.delete(key);
  if (hit) {
    try { return await hit; } catch { /* fall through and encrypt again */ }
  }
  return encryptPositionNow(isYes, amount);
}

/** Decrypt several handles with a single wallet signature. Uninitialised (zero) handles read as 0. */
export async function decryptHandles(handles) {
  needWallet();
  const todo = [...new Set(handles.filter((h) => h !== ZERO_HANDLE))];
  let out = {};
  if (todo.length) {
    out = await state.sdk.decryption.decryptValues(todo.map((h) => ({ encryptedValue: h, contractAddress: CONTRACT })));
  }
  return handles.map((h) => (h === ZERO_HANDLE ? 0n : out[h]));
}

export async function revealBalance() {
  const handle = await read('confidentialBalanceOf', [state.account]);
  const [v] = await decryptHandles([handle]);
  state.balance = v;
  return v;
}

// ---------------------------------------------------------------- the veil widget

export const DOTS = '•••••';
export const secret = (key, label = 'Encrypted') =>
  `<span class="secret" data-key="${esc(key)}" data-state="veiled"><span class="val" aria-hidden="true">${DOTS}</span><span class="sr">${esc(label)}, hidden</span></span>`;

export function unveil(root, key, text, kind = '') {
  root.querySelectorAll(`[data-key="${key}"]`).forEach((el) => {
    el.dataset.state = 'clear';
    if (kind) el.dataset.kind = kind;
    el.querySelector('.val').textContent = text;
    el.querySelector('.sr').textContent = text;
  });
}

/** Hide a revealed value again. The real value stays in memory only. */
export function reveil(root, key) {
  root.querySelectorAll(`[data-key="${key}"]`).forEach((el) => {
    el.dataset.state = 'veiled';
    el.querySelector('.val').textContent = DOTS;
    el.querySelector('.sr').textContent = 'hidden';
  });
}

// ---------------------------------------------------------------- public activity

const ago = (blocks) => {
  const s = Number(blocks) * 3;
  return s < 90 ? `${s}s ago` : s < 5400 ? `${Math.round(s / 60)} min ago` : `${Math.round(s / 3600)} h ago`;
};

function describe(ev) {
  const a = ev.args;
  switch (ev.eventName) {
    case 'FaucetClaimed':
      return `${short(a.account)} claimed test funds`;
    case 'ConfidentialTransfer':
      return `${short(a.from)} sent a hidden amount to ${short(a.to)}`;
    case 'MultiSent':
      return `${short(a.sender)} sent hidden amounts to ${a.recipientCount} recipients in one transaction`;
    case 'AgentSet':
      return `${short(a.principal)} appointed ${short(a.agent)} as their agent`;
    case 'AgentRevoked':
      return `${short(a.principal)} revoked their agent`;
    case 'AgentPolicySet':
      return `${short(a.principal)} set hidden spending limits for their agent`;
    case 'AgentPaid':
      return `Agent ${short(a.agent)} paid ${short(a.recipient)} for ${short(a.principal)} (amount and result hidden)`;
    case 'MarketCreated':
      return `Market #${a.marketId} created: ${a.question}`;
    case 'Forecast':
      return `${short(a.user)} forecast ${a.yes ? 'YES' : 'NO'} on market #${a.marketId}`;
    case 'PositionPlaced':
      return `${short(a.user)} took a hidden position in market #${a.marketId} (side and size hidden)`;
    case 'MarketClosed':
      return `Market #${a.marketId} closed to new positions`;
    case 'MarketFinalized':
      return `Market #${a.marketId} pool totals revealed: YES ${fmt(a.yesPool)}, NO ${fmt(a.noPool)}`;
    case 'MarketResolved':
      return `Market #${a.marketId} resolved ${a.yesWon ? 'YES' : 'NO'}`;
    case 'MarketVoided':
      return `Market #${a.marketId} voided, positions refunded`;
    case 'Claimed':
      return `${short(a.user)} claimed from market #${a.marketId} (amount hidden)`;
    default:
      return null;
  }
}

// Public nodes often cap how many blocks one log request may cover. Try one request; if refused, ask in small pieces
// and keep whatever answers, so Activity shows something instead of an error.
async function recentLogs(latest, span = 4900n) {
  const from = latest > span ? latest - span : 0n;
  try {
    return await pub.getLogs({ address: CONTRACT, fromBlock: from, toBlock: latest });
  } catch (first) {
    const step = 800n;
    const jobs = [];
    for (let s = from; s <= latest; s += step) jobs.push(pub.getLogs({ address: CONTRACT, fromBlock: s, toBlock: s + step - 1n > latest ? latest : s + step - 1n }));
    const results = await Promise.allSettled(jobs);
    const ok = results.filter((r) => r.status === 'fulfilled');
    if (!ok.length) throw first;
    return ok.flatMap((r) => r.value).sort((a, b) => Number(a.blockNumber - b.blockNumber) || a.logIndex - b.logIndex);
  }
}

export async function loadActivity(limit = 12) {
  const latest = await pub.getBlockNumber();
  const logs = await recentLogs(latest);
  const events = parseEventLogs({ abi, logs, strict: false });
  return events
    .map((ev) => ({
      text: describe(ev), hash: ev.transactionHash, age: ago(latest - ev.blockNumber), name: ev.eventName, block: Number(ev.blockNumber),
      mine: !!state.account && Object.values(ev.args || {}).some((v) => typeof v === 'string' && v.toLowerCase() === state.account.toLowerCase()),
    }))
    .filter((x) => x.text)
    .slice(-limit)
    .reverse();
}

export const activityHtml = (items) =>
  items.length
    ? `<ul class="feed">${items
        .map(
          (i) =>
            `<li><span>${esc(i.text)}</span><a target="_blank" rel="noreferrer noopener" href="${EXPLORER}/tx/${esc(i.hash)}">${esc(i.age)}</a></li>`,
        )
        .join('')}</ul>`
    : '<p class="empty">Nothing in the last few hours. Activity from every user shows up here, without amounts.</p>';
