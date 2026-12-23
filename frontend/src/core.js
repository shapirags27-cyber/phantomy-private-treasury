// Phorva Veil: shared wallet, Zama SDK, transaction and formatting helpers.
import { createPublicClient, createWalletClient, custom, http, isAddress, parseEventLogs } from 'viem';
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
export const pub = createPublicClient({ chain: viemBsc, transport: http(RPC) });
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

export function notify(html, kind = '') {
  const el = document.getElementById('toast');
  if (!el) return;
  el.className = `toast ${kind}`;
  el.innerHTML = html;
  el.hidden = !html;
}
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
function discoverProvider() {
  return new Promise((resolve) => {
    const found = [];
    const onAnnounce = (e) => found.push(e.detail);
    window.addEventListener('eip6963:announceProvider', onAnnounce);
    window.dispatchEvent(new Event('eip6963:requestProvider'));
    setTimeout(() => {
      window.removeEventListener('eip6963:announceProvider', onAnnounce);
      const mm = found.find((p) => p.info?.rdns?.startsWith('io.metamask'));
      resolve(mm ? mm.provider : window.ethereum || null);
    }, 300);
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
export async function connect() {
  hideSessionModal();
  provider = await discoverProvider();
  if (!provider) {
    notify('No wallet found. Open this page in the MetaMask app browser, or install the MetaMask extension, then reload.', 'err');
    return;
  }
  try {
    notify('Connecting…', 'busy');
    const [account] = await provider.request({ method: 'eth_requestAccounts' });
    await ensureChain(provider);
    notify('Approve the sign-in message in your wallet. It is free and sends no transaction.', 'busy');
    const message = `Sign in to Phorva Veil\n\nThis proves you control ${account}.\nIt costs no gas and sends no transaction.\nTime: ${new Date().toISOString()}`;
    const hex = '0x' + Array.from(new TextEncoder().encode(message)).map((b) => b.toString(16).padStart(2, '0')).join('');
    // Wallets disagree on the parameter order, so try the common forms. A user rejection stops immediately.
    const attempts = [[hex, account], [account, hex], [message, account]];
    let signed = false;
    let lastErr;
    for (const params of attempts) {
      try {
        await provider.request({ method: 'personal_sign', params });
        signed = true;
        break;
      } catch (err) {
        lastErr = err;
        if (err?.code === 4001 || /reject|denied|cancel/i.test(err?.message || '')) throw err;
      }
    }
    if (!signed) throw lastErr;
    buildSession(account);
    await loadRoles();
    touch();
    startIdleWatch();
    notify('');
    bus.dispatchEvent(new Event('session'));
  } catch (e) {
    state.account = null;
    notify(`Could not sign in. ${esc(friendly(e))}`, 'err');
  }
}

/** Forget this wallet in the app (and ask the wallet to revoke the site's access). */
export async function disconnect(reason = 'manual') {
  const had = !!state.account;
  state.account = null;
  state.wallet = null;
  state.sdk = null;
  state.balance = null;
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

export async function initWallet() {
  provider = await discoverProvider();
  provider?.on?.('accountsChanged', (accs) => {
    if (!state.account) return;
    if (!accs?.length) return disconnect('wallet');
    if (accs[0].toLowerCase() !== state.account.toLowerCase()) location.reload();
  });
  provider?.on?.('chainChanged', () => location.reload());
  await loadRoles();
}

// ---------------------------------------------------------------- chain access

export const read = (functionName, args = []) =>
  pub.readContract({ address: CONTRACT, abi, functionName, args });

export function needWallet() {
  if (!state.account) throw new Error('Connect your wallet first.');
}

export const write = async (functionName, args, value) => {
  needWallet();
  const base = { address: CONTRACT, abi, functionName, args, account: state.account, ...(value !== undefined ? { value } : {}) };
  // Estimate gas ourselves: encrypted calls are heavy and wallet-side estimation often fails with a vague
  // "Internal JSON-RPC error". Our estimate also surfaces the real revert reason.
  const estimate = await pub.estimateContractGas(base);
  // Legacy gas pricing: BSC testnet has a flat gas price and some wallets fail on EIP-1559 fee fields.
  const gasPrice = ((await pub.getGasPrice()) * 12n) / 10n;
  return state.wallet.writeContract({ ...base, chain: viemBsc, gas: (estimate * 13n) / 10n, gasPrice });
};

/** Run a transaction flow with consistent progress and result messages. Returns the hash, or null on failure. */
export async function tx(label, fn) {
  if (state.busy) return null;
  state.busy = true;
  bus.dispatchEvent(new Event('busy'));
  try {
    needWallet();
    const gas = await pub.getBalance({ address: state.account });
    if (gas < 1_000_000_000_000_000n) {
      throw new Error('NO_GAS');
    }
    notify(`${label}: confirm in your wallet…`, 'busy');
    const hash = await fn((msg) => notify(`${label}: ${esc(msg)}`, 'busy'));
    notify(`${label}: waiting for the network…`, 'busy');
    const receipt = await pub.waitForTransactionReceipt({ hash });
    if (receipt.status !== 'success') throw new Error('The transaction reverted.');
    notify(`${esc(label)}: done. ${txLink(hash)}`, 'ok');
    return hash;
  } catch (e) {
    notify(`${esc(label)} failed. ${esc(friendly(e))}`, 'err');
    return null;
  } finally {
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

export async function encryptPosition(isYes, amount) {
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

export const secret = (key, label = 'Encrypted') =>
  `<span class="secret" data-key="${esc(key)}" data-state="veiled"><span class="gauze" aria-hidden="true"></span><span class="val"></span><span class="sr">${esc(label)}</span></span>`;

export function unveil(root, key, text, kind = '') {
  const el = root.querySelector(`[data-key="${key}"]`);
  if (!el) return;
  el.dataset.state = 'clear';
  if (kind) el.dataset.kind = kind;
  el.querySelector('.val').textContent = text;
  el.querySelector('.sr').textContent = '';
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

export async function loadActivity(limit = 12) {
  const latest = await pub.getBlockNumber();
  const logs = await pub.getLogs({ address: CONTRACT, fromBlock: latest - 4900n, toBlock: latest });
  const events = parseEventLogs({ abi, logs, strict: false });
  return events
    .map((ev) => ({ text: describe(ev), hash: ev.transactionHash, age: ago(latest - ev.blockNumber) }))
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
