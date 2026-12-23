// Read-only BSC testnet state check for the frontend's default contract.
// No wallet, no signing, no writes. Usage: node frontend/read-state.mjs [address]
// Uses ethers from fhevm-template/node_modules (already installed for the
// Hardhat template); the browser page itself loads ethers from CDN instead.
import { createRequire } from 'node:module';
import { SEALEDCAP_ABI } from './abi.mjs';

const require = createRequire(new URL('../fhevm-template/package.json', import.meta.url));
const { ethers } = require('ethers');

const RPC = 'https://data-seed-prebsc-1-s1.bnbchain.org:8545';
const addr = process.argv[2] || '0x79a57748efa1d49246f861815da52026f2a7f1a7';
const PHASES = ['Bidding', 'Closed', 'Allocated', 'Cancelled'];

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
