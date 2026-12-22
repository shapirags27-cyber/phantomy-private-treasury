// Generates a brand-new keeper wallet. Prints the address (public) and the key (secret).
// Put the key ONLY in GitHub -> Settings -> Secrets and variables -> Actions -> KEEPER_KEY. Never paste it in chat.
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
const key = generatePrivateKey();
console.log('Keeper address (public):', privateKeyToAccount(key).address);
console.log('Keeper key (SECRET, copy now, shown once):', key);
