import { buildModule } from '@nomicfoundation/hardhat-ignition/modules';

/**
 * Deploy one SealedCap sale (the constructor also deploys its per-sale
 * SealedCapAuditorContext; the deployer becomes the issuer).
 *
 * Parameters (override with --parameters <file>.json, see
 * ignition/parameters.example.json):
 *   cap          supply cap, <= uint64.max / 200          (default 100)
 *   tierFull     price at/above which desired counts 100% (default 10)
 *   tierHalf     price at/above which desired counts 50%  (default 5)
 *   deadline     bidding deadline, unix seconds — REQUIRED, no default,
 *                must be in the future at deploy time
 *   minBidders   sales below this cancel with no reveal   (default 3, >= 3)
 *   depositWei   exact per-bid escrow in wei, 0 = legacy  (default 0.001 BNB)
 *
 * Examples (private key comes from the environment, never hardcode it):
 *   BSC_TESTNET_PRIVATE_KEY=0x... npm run deploy:bsc-testnet -- \
 *     --parameters ignition/parameters.example.json
 *   BSC_MAINNET_PRIVATE_KEY=0x... npm run deploy:bsc-mainnet -- \
 *     --parameters ignition/parameters.example.json
 */
export default buildModule('SealedCapModule', (m) => {
  const cap = m.getParameter('cap', 100);
  const tierFull = m.getParameter('tierFull', 10);
  const tierHalf = m.getParameter('tierHalf', 5);
  const deadline = m.getParameter('deadline');
  const minBidders = m.getParameter('minBidders', 3);
  const depositWei = m.getParameter('depositWei', 1_000_000_000_000_000n);

  const sealedCap = m.contract('SealedCap', [
    cap,
    tierFull,
    tierHalf,
    deadline,
    minBidders,
    depositWei,
  ]);

  return { sealedCap };
});
