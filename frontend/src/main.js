import { createPublicClient, createWalletClient, custom, http, isAddress, parseAbiItem } from 'viem';
import { bscTestnet as viemBsc } from 'viem/chains';
import { ZamaSDK, memoryStorage } from '@zama-fhe/sdk';
import { createConfig } from '@zama-fhe/sdk/viem';
import { web } from '@zama-fhe/sdk/web';
import { bscTestnet } from '@zama-fhe/sdk/chains';

import { abi } from '../../deploy/PhantomyTreasury.json';
import deployed from '../../deploy/bsc-testnet.json';

const CONTRACT = deployed.address;
const RPC = 'https://bsc-testnet-dataseed.bnbchain.org';
const EXPLORER = 'https://testnet.bscscan.com';
const PAYMENT_EVENT = parseAbiItem('event PaymentRequested(uint256 indexed requestId, address indexed recipient)');

const $ = (id) => document.getElementById(id);
const short = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const state = { account: null, owner: null, agent: null, wallet: null, pub: null, sdk: null, busy: false };

// Prefer MetaMask via EIP-6963 so other wallet extensions cannot hijack window.ethereum.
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

// Read-only client works before any wallet is connected.
state.pub = createPublicClient({ chain: viemBsc, transport: http(RPC) });

function setStatus(text, kind = '') {
  const el = $('status');
  el.textContent = text;
  el.className = kind;
}

function chip(text, cls = '') {
  const s = document.createElement('span');
  s.className = `chip ${cls}`;
  s.innerHTML = text;
  return s;
}

function renderChips() {
  const bar = $('chips');
  bar.replaceChildren();
  bar.append(chip('Network <b>BNB testnet (97)</b>', 'good'));
  if (!state.account) { bar.append(chip('Wallet <b>not connected</b>', 'warn')); return; }
  bar.append(chip(`Wallet <b>${short(state.account)}</b>`));
  const isOwner = state.owner && state.account.toLowerCase() === state.owner.toLowerCase();
  const isAgent = state.agent && state.account.toLowerCase() === state.agent.toLowerCase();
  const role = isOwner ? 'Owner' : isAgent ? 'Agent' : 'Viewer';
  bar.append(chip(`Role <b>${role}</b>`, isOwner || isAgent ? 'good' : 'warn'));
}

function renderRoles() {
  const isOwner = state.account && state.owner && state.account.toLowerCase() === state.owner.toLowerCase();
  const isAgent = state.account && state.agent && state.account.toLowerCase() === state.agent.toLowerCase();
  for (const id of ['depBtn', 'limBtn', 'depAmt', 'limAmt']) $(id).disabled = !isOwner || state.busy;
  for (const id of ['payBtn', 'rcpt', 'payAmt']) $(id).disabled = !isAgent || state.busy;
  $('revealBtn').disabled = !state.account || state.busy;
  $('ownerCard').classList.toggle('locked', !isOwner);
  $('agentCard').classList.toggle('locked', !isAgent);
}

async function loadPublic() {
  const read = (functionName, args = []) =>
    state.pub.readContract({ address: CONTRACT, abi, functionName, args });
  const [owner, agent, count, handle] = await Promise.all([
    read('owner'), read('agent'), read('requestCount'), read('treasuryBalance'),
  ]);
  state.owner = owner;
  state.agent = agent;
  $('pCount').textContent = String(count);
  $('pHandle').textContent = handle;

  const list = $('events');
  list.replaceChildren();
  try {
    const latest = await state.pub.getBlockNumber();
    const logs = await state.pub.getLogs({
      address: CONTRACT, event: PAYMENT_EVENT, fromBlock: latest - 4900n, toBlock: latest,
    });
    if (!logs.length) list.innerHTML = '<li class="mono">No recent requests in the last ~4,900 blocks.</li>';
    for (const l of logs.slice(-8).reverse()) {
      const li = document.createElement('li');
      li.innerHTML = `Request #${l.args.requestId} to <span class="mono">${short(l.args.recipient)}</span> · ` +
        `<a target="_blank" rel="noreferrer noopener" href="${EXPLORER}/tx/${l.transactionHash}">tx</a> · ` +
        `<span class="mono enc">amount and outcome: encrypted</span>`;
      list.append(li);
    }
  } catch {
    list.innerHTML = '<li class="mono">Event history unavailable from this RPC right now.</li>';
  }
  renderChips();
  renderRoles();
}

async function ensureChain(provider) {
  const hex = '0x61';
  try {
    await provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: hex }] });
  } catch (e) {
    if (e?.code === 4902 || /unrecognized|not added/i.test(e?.message || '')) {
      await provider.request({
        method: 'wallet_addEthereumChain',
        params: [{
          chainId: hex, chainName: 'BNB Smart Chain Testnet',
          nativeCurrency: { name: 'tBNB', symbol: 'tBNB', decimals: 18 },
          rpcUrls: [RPC], blockExplorerUrls: [EXPLORER],
        }],
      });
    } else throw e;
  }
}

function buildSdk() {
  const config = createConfig({
    chains: [bscTestnet],
    publicClient: state.pub,
    walletClient: state.wallet,
    storage: memoryStorage,
    relayers: { [bscTestnet.id]: web() },
  });
  state.sdk = new ZamaSDK(config);
}

async function connect() {
  provider = await discoverProvider();
  if (!provider) {
    setStatus('MetaMask not found. Install the MetaMask browser extension, then reload.', 'err');
    return;
  }
  try {
    setStatus('Connecting…', 'busy');
    const [account] = await provider.request({ method: 'eth_requestAccounts' });
    await ensureChain(provider);
    state.account = account;
    state.wallet = createWalletClient({ account, chain: viemBsc, transport: custom(provider) });
    buildSdk();
    $('connect').textContent = short(account);
    await loadPublic();
    setStatus('Connected.', 'ok');
  } catch (e) {
    setStatus(`Could not connect: ${e?.shortMessage || e?.message || e}`, 'err');
  }
}

function parseUnits(id, label) {
  const raw = $(id).value.trim();
  if (!/^\d+$/.test(raw)) throw new Error(`${label} must be a whole number`);
  const v = BigInt(raw);
  if (v > 2n ** 64n - 1n) throw new Error(`${label} is too large`);
  return v;
}

async function encrypt(value) {
  const { encryptedValues, inputProof } = await state.sdk.encrypt({
    values: [{ value, type: 'euint64' }],
    contractAddress: CONTRACT,
    userAddress: state.account,
  });
  return [encryptedValues[0], inputProof];
}

async function act(label, fn) {
  if (state.busy) return;
  state.busy = true;
  renderRoles();
  try {
    setStatus(`${label}: encrypting in your browser…`, 'busy');
    const hash = await fn();
    setStatus(`${label}: waiting for confirmation…`, 'busy');
    const receipt = await state.pub.waitForTransactionReceipt({ hash });
    if (receipt.status !== 'success') throw new Error('transaction reverted');
    $('status').className = 'ok';
    $('status').innerHTML = `${label}: confirmed. <a target="_blank" rel="noreferrer noopener" href="${EXPLORER}/tx/${hash}">View transaction</a>`;
    await loadPublic();
  } catch (e) {
    setStatus(`${label} failed: ${e?.shortMessage || e?.message || e}`, 'err');
  } finally {
    state.busy = false;
    renderRoles();
  }
}

const write = (functionName, args) =>
  state.wallet.writeContract({ address: CONTRACT, abi, functionName, args, account: state.account, chain: viemBsc });

async function deposit() {
  const v = parseUnits('depAmt', 'Deposit');
  await act('Deposit', async () => write('deposit', await encrypt(v)));
}
async function setLimit() {
  const v = parseUnits('limAmt', 'Limit');
  await act('Set limit', async () => write('setPaymentLimit', await encrypt(v)));
}
async function requestPayment() {
  const to = $('rcpt').value.trim();
  if (!isAddress(to)) { setStatus('Enter a valid recipient address.', 'err'); return; }
  const v = parseUnits('payAmt', 'Amount');
  await act('Payment request', async () => write('requestPayment', [to, ...(await encrypt(v))]));
}

async function reveal() {
  if (state.busy) return;
  state.busy = true;
  renderRoles();
  try {
    setStatus('Decrypting: approve the signature request in your wallet…', 'busy');
    const read = (functionName, args = []) =>
      state.pub.readContract({ address: CONTRACT, abi, functionName, args });
    const count = await read('requestCount');
    const jobs = [
      ['vBal', 'treasuryBalance', []],
      ['vLim', 'paymentLimit', []],
      ['vMine', 'balanceOf', [state.account]],
    ];
    if (count > 0n) jobs.push(['vApp', 'wasApproved', [count]]);
    const isOwner = state.account.toLowerCase() === state.owner.toLowerCase();
    for (const [id, fn, args] of jobs) {
      const el = $(id);
      if ((id === 'vBal' || id === 'vLim' || id === 'vApp') && !isOwner) {
        el.textContent = 'owner only';
        el.className = 'mono';
        continue;
      }
      try {
        const handle = await read(fn, args);
        const out = await state.sdk.decryption.decryptValues([{ encryptedValue: handle, contractAddress: CONTRACT }]);
        el.textContent = String(out[handle]);
        el.className = 'mono clear';
      } catch (e) {
        el.textContent = 'not permitted';
        el.className = 'mono';
      }
    }
    setStatus('Decrypted for you only. Nobody else can see these values.', 'ok');
  } catch (e) {
    setStatus(`Decrypt failed: ${e?.shortMessage || e?.message || e}`, 'err');
  } finally {
    state.busy = false;
    renderRoles();
  }
}

$('connect').addEventListener('click', connect);
$('depBtn').addEventListener('click', deposit);
$('limBtn').addEventListener('click', setLimit);
$('payBtn').addEventListener('click', requestPayment);
$('revealBtn').addEventListener('click', reveal);
$('contractLink').textContent = short(CONTRACT);
$('contractLink').href = `${EXPLORER}/address/${CONTRACT}`;

discoverProvider().then((p) => {
  provider = p;
  p?.on?.('accountsChanged', () => location.reload());
  p?.on?.('chainChanged', () => location.reload());
});

renderChips();
renderRoles();
loadPublic().then(() => setStatus('Connect a wallet to act as the owner or the agent.')).catch(() => {
  setStatus('Could not read the contract from the public RPC. Connect your wallet to retry.', 'err');
});
