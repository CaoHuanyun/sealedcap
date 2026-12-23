// Read-only BSC testnet state check for the frontend's default contract.
// No wallet, no signing, no writes. Usage: node frontend/read-state.mjs [address]
// Needs `ethers` from the Hardhat project's installed dependencies:
// run `npm install` at the repo root first (fresh clone), then this script.
// Works in both layouts: published repo (frontend/ + package.json at root)
// and the local workspace (frontend/ next to fhevm-template/).
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { SEALEDCAP_ABI } from './abi.mjs';

const normalize = (mod) => mod?.ethers ?? mod?.default?.ethers ?? mod?.default ?? mod;

async function loadEthers() {
  try {
    return normalize(await import('ethers'));
  } catch { /* fall through to layout candidates */ }
  const candidates = ['../package.json', '../fhevm-template/package.json', './package.json'];
  for (const rel of candidates) {
    const url = new URL(rel, import.meta.url);
    if (!existsSync(url)) continue;
    try {
      return normalize(createRequire(url)('ethers'));
    } catch { /* try next candidate */ }
  }
  console.error(
    'ERROR: could not load `ethers`. Run `npm install` at the repo root ' +
    '(the folder containing package.json and contracts/), then re-run:\n' +
    '  node frontend/read-state.mjs');
  process.exit(1);
}

const ethers = await loadEthers();

const RPC = process.env.BSC_TESTNET_RPC_URL || 'https://bsc-testnet-rpc.publicnode.com';
const addr = process.argv[2] || '0xf4f84b5e77450a6e7bb352241d0caf08104810a3';
const PHASES = ['Bidding', 'Closed', 'Allocated', 'Cancelled'];

try {
  const provider = new ethers.JsonRpcProvider(RPC);
  const net = await provider.getNetwork();
  const c = new ethers.Contract(addr, SEALEDCAP_ABI, provider);
  const [phase, bidderCount, totalRevealed, issuer, supplyCap, tierFullPrice,
    tierHalfPrice, biddingDeadline, minBidders, code] = await Promise.all([
    c.phase(), c.bidderCount(), c.totalRevealed(), c.issuer(), c.supplyCap(),
    c.tierFullPrice(), c.tierHalfPrice(), c.biddingDeadline(), c.minBidders(),
    provider.getCode(addr),
  ]);
  console.log(JSON.stringify({
    rpc: RPC, chainId: Number(net.chainId), contract: addr,
    codeBytes: (code.length - 2) / 2,
    phase: `${PHASES[Number(phase)]} (${phase})`,
    bidderCount: bidderCount.toString(), totalRevealed,
    issuer, supplyCap: supplyCap.toString(),
    tierFullPrice: tierFullPrice.toString(), tierHalfPrice: tierHalfPrice.toString(),
    minBidders: minBidders.toString(),
    biddingDeadline: Number(biddingDeadline),
    biddingDeadlineISO: new Date(Number(biddingDeadline) * 1000).toISOString(),
  }, null, 2));
} catch (err) {
  console.error(`ERROR: read-state failed for ${addr} via ${RPC}: ${err?.shortMessage || err?.message || err}`);
  console.error('Check the address and network access, or set BSC_TESTNET_RPC_URL to another BSC testnet RPC.');
  process.exit(1);
}
