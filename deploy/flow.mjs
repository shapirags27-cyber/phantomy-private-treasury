import { readFileSync } from 'node:fs';
import { createPublicClient, createWalletClient, http } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { bscTestnet as viemBsc } from 'viem/chains';
import { ZamaSDK, memoryStorage } from '@zama-fhe/sdk';
import { createConfig } from '@zama-fhe/sdk/viem';
import { node } from '@zama-fhe/sdk/node';
import { bscTestnet } from '@zama-fhe/sdk/chains';

const here = (f) => new URL(f, import.meta.url);
const art = JSON.parse(readFileSync(here('./PhantomyTreasury.json'), 'utf8'));
const deployed = JSON.parse(readFileSync(here('./bsc-testnet.json'), 'utf8'));
const { OWNER_KEY, AGENT_KEY, RPC_URL = 'https://bsc-testnet-dataseed.bnbchain.org' } = process.env;
if (!OWNER_KEY || !AGENT_KEY) throw new Error('OWNER_KEY and AGENT_KEY are required');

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
if (owner.account.address.toLowerCase() !== deployed.owner.toLowerCase()) {
  throw new Error(`OWNER_KEY is ${owner.account.address}, but the contract owner is ${deployed.owner}`);
}
if (agent.account.address.toLowerCase() !== deployed.agent.toLowerCase()) {
  throw new Error(`AGENT_KEY is ${agent.account.address}, but the contract agent is ${deployed.agent}`);
}
const recipient = owner.account.address;

async function send(who, functionName, args) {
  const hash = await who.walletClient.writeContract({
    address: CONTRACT, abi: art.abi, functionName, args, account: who.account, chain,
  });
  const r = await publicClient.waitForTransactionReceipt({ hash });
  console.log(`  ${who.name} ${functionName}: ${r.status} (${hash})`);
  if (r.status !== 'success') throw new Error(`${functionName} reverted`);
}

async function encrypted(who, value) {
  const { encryptedValues, inputProof } = await who.sdk.encrypt({
    values: [{ value, type: 'euint64' }],
    contractAddress: CONTRACT,
    userAddress: who.account.address,
  });
  return [encryptedValues[0], inputProof];
}

const read = (fn, args = []) =>
  publicClient.readContract({ address: CONTRACT, abi: art.abi, functionName: fn, args });

async function ownerSees(label, fn, args = []) {
  const handle = await read(fn, args);
  const out = await owner.sdk.decryption.decryptValues([{ encryptedValue: handle, contractAddress: CONTRACT }]);
  console.log(`  ${label}:`, String(out[handle]));
}

console.log('Contract:', CONTRACT);
console.log('1. Owner deposits 1000 (encrypted)');
await send(owner, 'deposit', await encrypted(owner, 1000n));
console.log('2. Owner sets encrypted per-payment limit 300');
await send(owner, 'setPaymentLimit', await encrypted(owner, 300n));

console.log('3. Agent requests 200 (within limit)');
await send(agent, 'requestPayment', [recipient, ...(await encrypted(agent, 200n))]);
const id1 = await read('requestCount');
await ownerSees('treasury balance (expect 800)', 'treasuryBalance');
await ownerSees('recipient balance (expect 200)', 'balanceOf', [recipient]);
await ownerSees(`request ${id1} approved (expect true)`, 'wasApproved', [id1]);

console.log('4. Agent requests 400 (over the limit)');
await send(agent, 'requestPayment', [recipient, ...(await encrypted(agent, 400n))]);
const id2 = await read('requestCount');
await ownerSees('treasury balance (expect 800)', 'treasuryBalance');
await ownerSees('recipient balance (expect 200)', 'balanceOf', [recipient]);
await ownerSees(`request ${id2} approved (expect false)`, 'wasApproved', [id2]);

console.log('Done. Public chain data shows only that two payments were requested, never the amounts.');
process.exit(0);
