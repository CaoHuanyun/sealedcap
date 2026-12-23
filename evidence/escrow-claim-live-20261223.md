# SealedCap escrow/claim live — BSC testnet (chain 97), 2026-12-23

Minimal economic loop, live-verified. **Not production-grade settlement:**
flat per-bid deposit, no partial fills, no price-proportional payment, no
claim deadline, token ledger is `balanceOf`/`transfer`/`totalSupply` only
(no ERC20 allowances). Testnet only, real-money cost $0.00 USD.

Sale: `0xcd303291c70ab3f8a0db783a6f369a427eeb900e` — cap 100, tiers 10/5, minBidders 3,
`depositAmount` = 0.005 tBNB (5,000,000,000,000,000 wei), 660s window.
Bidders (ephemeral, keys deleted after run): `0xda9DCF1B88ba895D9FE98c5d978eAFF77091c85d`,
`0x0A0f1f0Dbb1F45a3a5A5FCE0059766f0c4A2Af0c`, `0x948047361138EC844a28854E1EbE67e99040a3fa`.
Bids (12,80)(7,80)(3,50) => raw 80/40/0, `totalRaw=120` publicly decrypted
(first relayer attempt), allocations 66/33/0.

Privacy trade-off, as designed: claiming is voluntary and
`requestClaimReveal` makes ONLY the claimer's own allocation publicly
decryptable (irreversible), because `claim` verifies the plaintext against
KMS signatures (`FHE.checkSignatures`) before minting. Price/desired/raw
and non-claimers stay sealed — bidder1 (allocation 33) never claimed:
`claimed=false`, its deposit remains escrowed in the sale.

## Reconciliation (all read back on chain, reconciled=true)

| Check | Expected | Observed |
|---|---|---|
| sale balance after 3 bids | 0.015 tBNB | 0.015 tBNB |
| bidder0 claim | mint 66, proceeds 0.005 tBNB | balanceOf=66, totalSupply=66, issuerProceeds=0.005 tBNB, sale balance still 0.015 |
| bidder2 zero claim | refund 0.005 tBNB, mint 0 | balanceOf=0, refund net 0.0049585852 tBNB (deposit - claim gas), sale balance 0.01 |
| issuer withdrawProceeds | +0.005 tBNB, proceeds 0 | issuerProceeds=0, sale balance 0.005 (bidder1 unclaimed deposit) |
| transfer 6 | balances 60/6, supply 66 | 60/6/66 |

Issuer wallet observed 0.1156579429 -> 0.1294648734 tBNB
over the run (bidder leftovers swept back; balance also reflects any
concurrent testnet activity, so the delta is not claimed as net cost).
Ephemeral bidder keys deleted (`scripts/.escrow-live-state.json` absent).

Adversarial cases are local-mock evidence (`test/SealedCapEscrow.ts`, 5
tests): wrong deposit (0/-1/+1 wei) rejected, zero-deposit legacy sale,
claim before reveal / stranger / forged allocation 67 with real proof /
garbage proof / other bidder's proof all rejected, repeat claim/refund
rejected, cancel refund full, reentrant refund and reentrant zero-claim
each pay exactly once (SealedCapReentrancyProbe), non-issuer withdraw
rejected. Cancel-path `claimRefund` is mock-verified, not live-run.

## Transactions

| Step | Tx | gasUsed |
|---|---|---|
| deploy (cap100 tiers10/5 min3 deposit 0.005 tBNB, 660s window) | `0x76de6b3bda5c9092077cca5daa16fa5fb4ca6e9062e85c5a43e2d054c166e438` | 5,694,755 |
| bid0 (12,80)+deposit | `0xd76c03855c942fa02f53e1c7dfd43d6ab9916d0ded21f8baff5421c68c73a7d3` | 761,440 |
| bid1 (7,80)+deposit | `0x540c2c7b977fdb8f72aee55dd794fbb6fdcb720514fa8f8e534971e9f0f2dae7` | 746,340 |
| bid2 (3,50)+deposit | `0x178d31c16c6389679952c58b259e15dc29cebae781196bab725f8eab7353c6d1` | 746,340 |
| closeBidding | `0xf8a64fb4193603c9f7d12243046b1edc3e6fc7beab486e8485c4cf2b0e808954` | 43,729 |
| revealTotal | `0x0e0f392d172bd3dc7b93fd6612d2abc420ab23d1290a9724197f091514970ced` | 756,394 |
| allocate(120, KMS proof) | `0x8b616264f4dbc2f204e76b954a1d3f38a3748210749d59ed69033f39822197d1` | 940,790 |
| bidder0 requestClaimReveal | `0x05a3a6e0f62f3d089a1c1c1bb907497bbadf2be8ad99e54579d1daec4f2bd39e` | 108,037 |
| bidder0 claim(66, KMS proof) | `0xc1741c91e6c546f9be998bf323df7fb67f5d281beb25450ec267cfad5fc0b440` | 476,179 |
| bidder2 requestClaimReveal | `0x47a19973135f4e0e6486029aa97c593a8c3c4cf51c75866258de95cbcafc76ff` | 108,037 |
| bidder2 claim(0, KMS proof) refund | `0x0cf286aa04c189f8db9224fdd4bfcab3c9cbdd341d5f6bd2546a089e11251cc4` | 414,148 |
| issuer withdrawProceeds | `0x73c408a2341a6f0d69351cdf5d8c15907ca37f94a0a1494f4e1c96b09aa13085` | 46,095 |
| transfer 6 (bidder0->bidder1) | `0xd4747bc1fc1da5af63f3762d0ab2a448460356e5a0f6b0189b22dead24ae099a` | 52,327 |

Machine-readable: `evidence/escrow-claim-live-20261223.json`.
