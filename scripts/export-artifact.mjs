// Copies the compiled PhorvaVeil ABI + creation bytecode from Hardhat's build output into deploy/PhorvaVeil.json,
// which the Termux deploy script and the frontend read. Run after `npm run compile` (e.g. in a Codespace).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const src = new URL('../artifacts/contracts/PhorvaVeil.sol/PhorvaVeil.json', import.meta.url);
const out = new URL('../deploy/PhorvaVeil.json', import.meta.url);
const art = JSON.parse(readFileSync(src, 'utf8'));
if (!art.abi || !art.bytecode || art.bytecode === '0x')
  throw new Error('Artifact has no bytecode. Run npm run compile first.');
mkdirSync(new URL('../deploy/', import.meta.url), { recursive: true });
writeFileSync(out, JSON.stringify({ abi: art.abi, bytecode: art.bytecode }));
console.log(`Wrote deploy/PhorvaVeil.json (${(art.bytecode.length - 2) / 2} bytes of creation code)`);
