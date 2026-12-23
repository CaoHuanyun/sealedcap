# FHE live evidence 2026-12-23 (user approved official template code)

> **Historical snapshot — read in order.** The first section records the
> state at deploy+mock time; its "NOT yet" lines were superseded later
> the same day by the "Live full flow DONE" section below, and after
> that by delegation live (`evidence/delegation-live-20261223.md`),
> escrow/claim live (`evidence/escrow-claim-live-20261223.md`), the
> public repo + hosted frontend, and the demo video. "NOT yet" below
> means "not yet at that timestamp", not current status.
- Template: zama-ai/fhevm-hardhat-template @6243e61, npm install 251 pkgs OK
- compile: solc 0.8.27 OK (FHECounter + SealedCap)
- test: 5 passing — FHECounter 3 + SealedCap 2
  - full flow: bids (12,80)(7,80)(3,50) cap100 full>=10 half>=5
    totalRaw public-decrypt = 120, allocations 66/33/0, aggregate 99
    (ge/select/div2/add/makePubliclyDecryptable/checkSignatures/mulDiv/ACL own-decrypt all exercised in mock)
  - below minBidders cancels, no reveal
- BSC testnet (chain 97) deploy SealedCap via Privy signer:
  contract 0xc240bd0f16b19ff6ca2df220ab8e1a47e6a2295a
  tx 0x538a751fd9c754b92e1605024f1e8203084ffd03e24ea36e1bdeb149bc8e30cf
  gasUsed 2,411,682, code 10,412 bytes, deadline +7d, cap100/10/5/min3
  wallet 0x222222eAec0b98479516FD67d2C3868251FD9eE0 balance 0.1984 tBNB pre-deploy
- NOT yet [historical, done below]: live encrypted bids on testnet (needs ephemeral bidder funding +
  SDK relayer encrypt/public-decrypt round-trip); mock != live, no score claim beyond deploy+mock.

## Live full flow DONE 2026-12-23 (BSC testnet chain 97, no real money)
- Short-deadline sale 0x79a57748efa1d49246f861815da52026f2a7f1a7
  (cap100/full>=10/half>=5/min3, deadline +1500s), deploy gasUsed 2,411,682 via Privy signer.
- 3 ephemeral bidders funded 0.02 tBNB each; SDK relayer encrypt
  (keyVerification via Sepolia KMSGeneration) bids (12,80)(7,80)(3,50):
  txs 0xb67f7430…/0xd8b83943…/0x87541c9a…, gasUsed 703,962/688,898/688,910, bidderCount=3.
- closeBidding 0x4f5faf2d… gas 43,662; revealTotal 0x9b3de586… gas 670,421;
  relayer public-decrypt totalRaw=120 (attempt 1) with KMS signatures;
  allocate(120, proof) 0xf934758e… gas 826,324, phase=Allocated(2).
- Per-bidder user-decrypt (legacy permit, local signTypedData): 66/33/0 = expected, sum 99.
  Leftover tBNB swept back; issuer end 0.1373 tBNB (start 0.1982; diff = 2 deploys +
  first aborted sale 0.06 tBNB stranded in 3 keyless ephemeral addrs + gas; testnet only).
- Evidence: evidence/fhevm-live-flow-20261223.log + .json (reconciled=true);
  scripts fhevm-template/scripts/live-flow.mjs + live-decrypt-resume.mjs (local-only, abs paths).
- NOT yet [historical, all done later 2026-12-23 — see banner]: frontend wallet encryption hosting, auditor delegation live, public repo/demo/video,
  cUSDT payout/pool conflict unresolved, expected $0.00 USD.
