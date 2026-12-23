// Reconcile frontend/abi.mjs against the compiled artifact.
// Usage: node frontend/check-abi.mjs   (exit 0 = identical ABI)
import { readFileSync } from 'node:fs';
import { SEALEDCAP_ABI } from './abi.mjs';

const artifact = JSON.parse(readFileSync(
  new URL('../fhevm-template/artifacts/contracts/SealedCap.sol/SealedCap.json', import.meta.url),
  'utf8'));
const canon = (x) => JSON.stringify(x, Object.keys(x).sort());
const a = JSON.stringify(SEALEDCAP_ABI);
const b = JSON.stringify(artifact.abi);
if (a === b) {
  console.log(`ABI OK: frontend/abi.mjs === artifact ABI (${artifact.abi.length} entries)`);
  const fns = artifact.abi.filter((e) => e.type === 'function').map((e) => e.name);
  console.log('functions:', fns.join(', '));
} else {
  console.error('ABI MISMATCH between frontend/abi.mjs and artifact');
  console.error('frontend entries:', SEALEDCAP_ABI.length, 'artifact entries:', artifact.abi.length);
  process.exit(1);
}
void canon;
