import { readFileSync } from 'node:fs';
import { createPublicClient, createWalletClient, http } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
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

const owner = actor('owner', OWNER_KEY); // creator + resolver (deployer) + the YES trader
const agent = actor('agent', AGENT_KEY); // the NO trader

async function send(who, functionName, args, { optional = false, value } = {}) {
  try {
    const hash = await who.walletClient.writeContract({
      address: CONTRACT, abi: art.abi, functionName, args, account: who.account, chain, ...(value !== undefined ? { value } : {}),
    });
    const r = await publicClient.waitForTransactionReceipt({ hash });
    console.log(`  ${who.name} ${functionName}: ${r.status} (${hash})`);
    if (r.status !== 'success') throw new Error(`${functionName} reverted`);
  } catch (e) {
    if (!optional) throw e;
    console.log(`  ${who.name} ${functionName}: skipped (${String(e.shortMessage || e.message).split('\n')[0]})`);
  }
}

const read = (fn, args = []) =>
  publicClient.readContract({ address: CONTRACT, abi: art.abi, functionName: fn, args });

async function see(who, label, handle) {
  const out = await who.sdk.decryption.decryptValues([{ encryptedValue: handle, contractAddress: CONTRACT }]);
  const v = out[handle];
  console.log(`  ${who.name} sees ${label}:`, typeof v === 'bigint' ? `${v / U} tUSD` : String(v));
  return v;
}
const balanceOf = (who) => read('confidentialBalanceOf', [who.account.address]);

async function encryptPosition(who, isYes, amount) {
  const { encryptedValues, inputProof } = await who.sdk.encrypt({
    values: [
      { value: isYes, type: 'ebool' },
      { value: amount, type: 'euint64' },
    ],
    contractAddress: CONTRACT,
    userAddress: who.account.address,
  });
  return [encryptedValues[0], encryptedValues[1], inputProof];
}

const chainNow = async () => (await publicClient.getBlock()).timestamp;

console.log('Contract:', CONTRACT);
console.log('Owner (creator, resolver, YES trader):', owner.account.address);
console.log('Agent (NO trader):', agent.account.address);

await send(owner, 'setDisputeWindow', [300n], { optional: true }); // shorter window for the live proof
console.log('1. Owner creates a short-lived news-impact market (closes in ~4 min)');
const t0 = await chainNow();
const closeTime = t0 + 240n;
const resolveAfter = closeTime + 600n; // measurement is always after trading closes
const BOND = await read('BOND');
await send(
  owner,
  'createMarket',
  [
    {
      question: 'Will BTC fall 3% within 24h of the rate-cut announcement?',
      resolutionRule: 'BTC/USD price on CoinGecko at the measurement time is below the target price (demo market: target is $10,000,000, so the live price settles it YES).',
      newsSource: 'Fed announces rate cut (demo)',
      asset: 'BTC',
      asset2: '',
      kind: 0,
      baselinePrice2: 0n,
      baselinePrice: 100000_00000000n,
      targetPrice: 10_000_000_00000000n, // demo: far above any real price, so the live feed says YES
      yesIfBelow: true,
      closeTime,
      resolveAfter,
    },
  ],
  { value: BOND },
);
const id = (await read('marketCount')) - 1n;
console.log(`  market id: ${id}`);

console.log('2. Free forecasting: owner says YES, agent says NO (public, no money)');
await send(owner, 'forecast', [id, true]);
await send(agent, 'forecast', [id, false]);

console.log('3. Agent claims faucet funds if it has not yet (skipped on cooldown)');
await send(agent, 'claimTestFunds', [], { optional: true });
const ownerBefore = await see(owner, 'balance before staking', await balanceOf(owner));
const agentBefore = await see(agent, 'balance before staking', await balanceOf(agent));

console.log('4. Confidential positions: owner YES 100, agent NO 40 (side AND amount encrypted)');
{
  const [side, amt, proof] = await encryptPosition(owner, true, 100n * U);
  await send(owner, 'placePosition', [id, side, amt, proof]);
}
{
  const [side, amt, proof] = await encryptPosition(agent, false, 40n * U);
  await send(agent, 'placePosition', [id, side, amt, proof]);
}
{
  const [yes, no, total] = await read('positionOf', [id, owner.account.address]);
  await see(owner, 'own YES stake (expect 100)', yes);
  await see(owner, 'own NO stake (expect 0)', no);
  // Privacy check: the agent must NOT be able to read the owner's position.
  try {
    await agent.sdk.decryption.decryptValues([{ encryptedValue: yes, contractAddress: CONTRACT }]);
    console.log('  !! PRIVACY FAILURE: agent could decrypt the owner position');
  } catch (e) {
    console.log("  agent cannot decrypt owner's position: blocked, as intended");
  }
  void total;
}

console.log('5. Waiting for the market to close...');
while ((await chainNow()) < closeTime + 3n) await sleep(5000);

console.log('6. Anyone closes the market; pool totals become publicly decryptable');
await send(owner, 'closeMarket', [id], { optional: true }); // the keeper may have done it already
const [yesHandle, noHandle] = await read('poolHandles', [id]);

console.log('7. Public decryption (KMS-signed), then on-chain verification in finalizeMarket');
let pub;
for (let attempt = 1; attempt <= 8; attempt++) {
  try {
    pub = await owner.sdk.decryption.decryptPublicValues([yesHandle, noHandle]);
    break;
  } catch (e) {
    console.log(`  public decrypt attempt ${attempt} not ready (${String(e.shortMessage || e.message).split('\n')[0]}); retrying`);
    await sleep(8000);
  }
}
if (!pub) throw new Error('Public decryption never became available');
const pick = (h) => {
  const key = Object.keys(pub.clearValues).find((k) => k.toLowerCase() === h.toLowerCase());
  return BigInt(pub.clearValues[key]);
};
const yesPool = pick(yesHandle);
const noPool = pick(noHandle);
console.log(`  revealed pools: YES ${yesPool / U} tUSD, NO ${noPool / U} tUSD (expect 100 and 40)`);
if (Number((await read('getMarket', [id])).status) === 1) {
  await send(owner, 'finalizeMarket', [id, yesPool, noPool, pub.decryptionProof], { optional: true });
}

console.log('8. Waiting for the KEEPER (GitHub Actions, every 5 min) to propose from live prices; then anyone finalizes');
{
  const resolver = (await read('resolver')).toLowerCase();
  const wait = async (ts) => {
    while ((await chainNow()) < ts) await sleep(5000);
  };
  await wait(resolveAfter + 2n);
  if (resolver === owner.account.address.toLowerCase()) {
    console.log('  owner is the resolver: proposing by hand');
    await send(owner, 'proposeResult', [id, true, 'demo: BTC=96500 (manual)']);
  } else {
    console.log(`  resolver is ${resolver}: waiting for its proposal (up to 40 min)`);
    const deadline = Date.now() + 40 * 60 * 1000;
    while (Number((await read('getMarket', [id])).status) < 3) {
      if (Date.now() > deadline) throw new Error('Keeper did not propose in time. Check the Actions log.');
      await sleep(20000);
    }
    const mp = await read('getMarket', [id]);
    console.log(`  keeper proposed ${mp.proposedYes ? 'YES' : 'NO'} (see the event evidence on the explorer)`);
  }
  const window = await read('disputeWindow');
  const proposedAt = (await read('getMarket', [id])).proposedAt;
  await wait(proposedAt + window + 2n);
  const st = Number((await read('getMarket', [id])).status);
  if (st === 3) await send(owner, 'finalizeResult', [id]); // the keeper may already have done it
}
const m = await read('getMarket', [id]);
console.log(`  status: ${m.status} (expect 5 = Resolved), payout ratio: ${m.payoutRatioBps} bps (14000 if YES won, 0 if the live price said NO)`);
console.log('  creator bond released:');
await send(owner, 'releaseBond', [id]);

console.log('9. Both claim; winner is paid in encrypted balance, loser gets nothing');
await send(owner, 'claim', [id]);
await send(agent, 'claim', [id]);
const ownerAfter = await see(owner, 'balance after (expect before +40)', await balanceOf(owner));
const agentAfter = await see(agent, 'balance after (expect before -40)', await balanceOf(agent));
if (typeof ownerBefore === 'bigint' && typeof ownerAfter === 'bigint') {
  console.log(`  owner change: ${(ownerAfter - ownerBefore) / U} tUSD (expect +40)`);
  console.log(`  agent change: ${(agentAfter - agentBefore) / U} tUSD (expect -40)`);
}

console.log('10. Forecast reputation is awarded after resolution');
await send(owner, 'settleForecast', [id]);
await send(agent, 'settleForecast', [id]);
const rep = async (w) =>
  `${await read('reputationCorrect', [w.account.address])}/${await read('reputationTotal', [w.account.address])}`;
console.log(`  owner correct/total: ${await rep(owner)}   agent correct/total: ${await rep(agent)}`);

console.log('Done. Chain shows that positions happened, never their side or size. Only the pool totals were revealed, after close.');
process.exit(0);
