import { readFileSync } from 'node:fs';
import { createPublicClient, createWalletClient, http } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { bscTestnet as viemBsc } from 'viem/chains';
import { ZamaSDK, memoryStorage } from '@zama-fhe/sdk';
import { createConfig } from '@zama-fhe/sdk/viem';
import { node } from '@zama-fhe/sdk/node';
import { bscTestnet } from '@zama-fhe/sdk/chains';

const here = (f) => new URL(f, import.meta.url);
const art = JSON.parse(readFileSync(here('./PhorvaVeil.json'), 'utf8'));
const deployed = JSON.parse(readFileSync(here('./bsc-testnet.veil.json'), 'utf8'));
const { OWNER_KEY, AGENT_KEY, RPC_URL = 'https://bsc-testnet-dataseed.bnbchain.org' } = process.env;
if (!OWNER_KEY || !AGENT_KEY) throw new Error('OWNER_KEY and AGENT_KEY are required');

const U = 1_000_000n; // 1 tUSD = 1e6 base units
const CONTRACT = deployed.address;
const hex = (k) => (k.startsWith('0x') ? k : `0x${k}`);
const chain = { ...viemBsc, rpcUrls: { default: { http: [RPC_URL] } } };
const publicClient = createPublicClient({ chain, transport: http(RPC_URL) });

function actor(name, key) {
  const account = privateKeyToAccount(hex(key));
  const walletClient = createWalletClient({ account, chain, transport: http(RPC_URL) });
  const config = createConfig({
    chains: [bscTestnet],
    publicClient,
    walletClient,
    storage: memoryStorage,
    relayers: { [bscTestnet.id]: node() },
  });
  return { name, account, walletClient, sdk: new ZamaSDK(config) };
}

const owner = actor('owner', OWNER_KEY);
const agent = actor('agent', AGENT_KEY);
// A fresh recipient that only reads (user decryption is a signature, so it needs no gas).
const recipient = actor('recipient', generatePrivateKey());

async function send(who, functionName, args, { optional = false } = {}) {
  try {
    const hash = await who.walletClient.writeContract({
      address: CONTRACT, abi: art.abi, functionName, args, account: who.account, chain,
    });
    const r = await publicClient.waitForTransactionReceipt({ hash });
    console.log(`  ${who.name} ${functionName}: ${r.status} (${hash})`);
    if (r.status !== 'success') throw new Error(`${functionName} reverted`);
  } catch (e) {
    if (!optional) throw e;
    console.log(`  ${who.name} ${functionName}: skipped (${String(e.shortMessage || e.message).split('\n')[0]})`);
  }
}

async function encrypt(who, values) {
  const { encryptedValues, inputProof } = await who.sdk.encrypt({
    values: values.map((value) => ({ value, type: 'euint64' })),
    contractAddress: CONTRACT,
    userAddress: who.account.address,
  });
  return { handles: [...encryptedValues], proof: inputProof };
}

const read = (fn, args = []) =>
  publicClient.readContract({ address: CONTRACT, abi: art.abi, functionName: fn, args });

async function see(who, label, fn, args = []) {
  const handle = await read(fn, args);
  const out = await who.sdk.decryption.decryptValues([{ encryptedValue: handle, contractAddress: CONTRACT }]);
  const value = out[handle];
  console.log(`  ${who.name} sees ${label}:`, typeof value === 'bigint' ? `${value / U} tUSD` : String(value));
  return value;
}

console.log('Contract:', CONTRACT);
console.log('Owner:', owner.account.address, ' Agent:', agent.account.address, ' Recipient:', recipient.account.address);

console.log('1. Owner claims faucet funds (skipped if still on cooldown)');
await send(owner, 'claimTestFunds', [], { optional: true });
const before = await see(owner, 'balance', 'confidentialBalanceOf', [owner.account.address]);

console.log('2. Owner appoints the agent with encrypted limits: 300 per payment, 500 total');
await send(owner, 'setAgent', [agent.account.address]);
{
  const { handles, proof } = await encrypt(owner, [300n * U, 500n * U]);
  await send(owner, 'setAgentPolicy', [handles[0], handles[1], proof]);
}

console.log('3. Agent pays 200 (inside both limits)');
{
  const { handles, proof } = await encrypt(agent, [200n * U]);
  await send(agent, 'agentPay', [owner.account.address, recipient.account.address, handles[0], proof]);
}
const id1 = await read('agentRequestCount');
await see(owner, `request ${id1} approved (expect true)`, 'agentWasApproved', [id1]);

console.log('4. Agent tries 400 (over the 300 per-payment limit)');
{
  const { handles, proof } = await encrypt(agent, [400n * U]);
  await send(agent, 'agentPay', [owner.account.address, recipient.account.address, handles[0], proof]);
}
const id2 = await read('agentRequestCount');
await see(owner, `request ${id2} approved (expect false)`, 'agentWasApproved', [id2]);
await see(owner, 'remaining agent budget (expect 300)', 'agentBudgetOf', [owner.account.address]);

console.log('5. Owner confidential multi-send: 50 to recipient, 25 to agent, one transaction');
{
  const { handles, proof } = await encrypt(owner, [50n * U, 25n * U]);
  await send(owner, 'multiSend', [[recipient.account.address, agent.account.address], handles, proof]);
}
const afterBal = await see(owner, 'balance', 'confidentialBalanceOf', [owner.account.address]);
await see(recipient, 'balance (expect 250 = 200 agent payment + 50 multi-send)', 'confidentialBalanceOf', [recipient.account.address]);
await see(agent, 'balance (expect 25)', 'confidentialBalanceOf', [agent.account.address]);
if (typeof before === 'bigint' && typeof afterBal === 'bigint') {
  console.log(`  owner balance change: ${(afterBal - before) / U} tUSD (expect -275)`);
}

console.log('Done. Public chain data shows who paid whom and when, never any amount, limit or outcome.');
process.exit(0);
