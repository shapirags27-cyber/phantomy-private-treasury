import { createWalletClient, createPublicClient, http, defineChain } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { readFileSync, writeFileSync } from 'node:fs';

const art = JSON.parse(readFileSync(new URL('./PhorvaVeil.json', import.meta.url), 'utf8'));
const { PRIVATE_KEY, RPC_URL = 'https://bsc-testnet-dataseed.bnbchain.org' } = process.env;
if (!PRIVATE_KEY) throw new Error('PRIVATE_KEY is required');

const chain = defineChain({
  id: 97,
  name: 'BSC Testnet',
  nativeCurrency: { name: 'tBNB', symbol: 'tBNB', decimals: 18 },
  rpcUrls: { default: { http: [RPC_URL] } },
});
const account = privateKeyToAccount(PRIVATE_KEY.startsWith('0x') ? PRIVATE_KEY : `0x${PRIVATE_KEY}`);
const pub = createPublicClient({ chain, transport: http() });
const wallet = createWalletClient({ account, chain, transport: http() });

console.log('Deployer (contract owner, default market resolver):', account.address);
console.log('Balance (wei):', (await pub.getBalance({ address: account.address })).toString());

const hash = await wallet.deployContract({ abi: art.abi, bytecode: art.bytecode });
console.log('Deploy tx:', hash);
const receipt = await pub.waitForTransactionReceipt({ hash });
console.log('Status:', receipt.status);
console.log('Contract address:', receipt.contractAddress);

writeFileSync(
  new URL('./bsc-testnet.veil.json', import.meta.url),
  JSON.stringify({ chainId: 97, address: receipt.contractAddress, owner: account.address, tx: hash }, null, 2),
);
