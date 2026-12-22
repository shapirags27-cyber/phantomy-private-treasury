// Read-only diagnostic: asks the BSC testnet node what happens if this address calls claimTestFunds. No keys.
import { readFileSync } from 'node:fs';
import { createPublicClient, http } from 'viem';
import { bscTestnet } from 'viem/chains';
const here = (f) => new URL(f, import.meta.url);
const art = JSON.parse(readFileSync(here('./PhorvaVeil.json'), 'utf8'));
const { address } = JSON.parse(readFileSync(here('./bsc-testnet.veil.json'), 'utf8'));
const who = process.argv[2];
if (!who) throw new Error('Usage: node deploy/diag-claim.mjs 0xYOUR_WALLET');
const c = createPublicClient({ chain: bscTestnet, transport: http('https://bsc-testnet-dataseed.bnbchain.org') });
console.log('contract', address);
console.log('code at contract:', (await c.getCode({ address }))?.length > 2 ? 'present' : 'MISSING');
console.log('wallet tBNB:', Number(await c.getBalance({ address: who })) / 1e18);
console.log('last claim (0 = never):', await c.readContract({ address, abi: art.abi, functionName: 'lastFaucetClaim', args: [who] }));
console.log('gas price:', await c.getGasPrice());
try {
  const gas = await c.estimateContractGas({ address, abi: art.abi, functionName: 'claimTestFunds', account: who });
  console.log('estimated gas for claim:', gas);
} catch (e) {
  console.log('ESTIMATE FAILED:', e.shortMessage || e.message);
}
