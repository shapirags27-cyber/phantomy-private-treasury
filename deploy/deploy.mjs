import { createWalletClient, createPublicClient, http, defineChain } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { readFileSync, writeFileSync } from 'node:fs';

const art = JSON.parse(readFileSync(new URL('./PhantomyTreasury.json', import.meta.url), 'utf8'));
const { PRIVATE_KEY, AGENT, RPC_URL = 'https://bsc-testnet-dataseed.bnbchain.org' } = process.env;
if (!PRIVATE_KEY || !AGENT) throw new Error('PRIVATE_KEY and AGENT are required');

const chain = defineChain({
  id: 97,
  name: 'BSC Testnet',
  nativeCurrency: { name: 'tBNB', symbol: 'tBNB', decimals: 18 },
  rpcUrls: { default: { http: [RPC_URL] } },
});
const account = privateKeyToAccount(PRIVATE_KEY.startsWith('0x') ? PRIVATE_KEY : `0x${PRIVATE_KEY}`);
const pub = createPublicClient({ chain, transport: http() });
const wallet = createWalletClient({ account, chain, transport: http() });

console.log('Owner (deployer):', account.address);
console.log('Agent:', AGENT);
console.log('Balance (wei):', (await pub.getBalance({ address: account.address })).toString());

const hash = await wallet.deployContract({ abi: art.abi, bytecode: art.bytecode, args: [AGENT] });
console.log('Deploy tx:', hash);
const receipt = await pub.waitForTransactionReceipt({ hash });
console.log('Status:', receipt.status);
console.log('Contract address:', receipt.contractAddress);

writeFileSync(
  new URL('./bsc-testnet.json', import.meta.url),
  JSON.stringify({ chainId: 97, address: receipt.contractAddress, owner: account.address, agent: AGENT, tx: hash }, null, 2),
);
