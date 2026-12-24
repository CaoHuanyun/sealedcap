// Reconcile frontend/abi.mjs against the compiled artifact.
// Usage: node frontend/check-abi.mjs   (exit 0 = identical ABI)
// Works in both layouts: published repo (artifacts/ at root, after
// `npm run compile`) and the local workspace (fhevm-template/artifacts/).
import { existsSync, readFileSync } from 'node:fs';
import { SEALEDCAP_ABI } from './abi.mjs';

const USAGE = 'usage: node frontend/check-abi.mjs\n' +
  'Reconcile frontend/abi.mjs against the compiled artifact ' +
  '(exit 0 = identical ABI). Takes no arguments; --help/-h prints this text.';
const argv = process.argv.slice(2);
// A typo'd flag previously ran the check anyway and exited 0, so a
// mis-typed invocation looked like a verified ABI (probe).
if (argv.length === 1 && (argv[0] === '--help' || argv[0] === '-h')) {
  console.log(USAGE);
  process.exit(0);
}
if (argv.length > 0) {
  console.error(USAGE);
  process.exit(2);
}

const candidates = [
  '../artifacts/contracts/SealedCap.sol/SealedCap.json',
  '../fhevm-template/artifacts/contracts/SealedCap.sol/SealedCap.json',
  './artifacts/contracts/SealedCap.sol/SealedCap.json',
];
const found = candidates
  .map((rel) => new URL(rel, import.meta.url))
  .find((url) => existsSync(url));

if (!found) {
  console.error(
    'ERROR: compiled artifact not found (looked for artifacts/contracts/' +
    'SealedCap.sol/SealedCap.json next to frontend/, and under ' +
    'fhevm-template/ for the local layout).\n' +
    'From a fresh clone, build it first:\n' +
    '  npm install && npm run compile\n' +
    'then re-run: node frontend/check-abi.mjs');
  process.exit(1);
}

const artifact = JSON.parse(readFileSync(found, 'utf8'));
const a = JSON.stringify(SEALEDCAP_ABI);
const b = JSON.stringify(artifact.abi);
if (a === b) {
  console.log(`ABI OK: frontend/abi.mjs === artifact ABI (${artifact.abi.length} entries)`);
  const fns = artifact.abi.filter((e) => e.type === 'function').map((e) => e.name);
  console.log('functions:', fns.join(', '));
} else {
  console.error('ABI MISMATCH between frontend/abi.mjs and artifact');
  console.error('frontend entries:', SEALEDCAP_ABI.length, 'artifact entries:', artifact.abi.length);
  console.error('Regenerate frontend/abi.mjs from the artifact ABI, then re-run this check.');
  process.exit(1);
}
