# Scale benchmark (measured, local FHE mock) · 2026-12-23

Test: `test/SealedCapScale.ts` (in `npm test`, 18 passing). 50 bidders,
cap 100, tiers 10/5, desired 10 each, prices cycle 12/7/3 =>
raw 10 (x17) / 5 (x17) / 0 (x16), totalRaw 255, allocations 3/1/0,
aggregate 68. All values asserted on-chain in the mock; allocation
spot-checks via voluntary claim-reveal + public decrypt.

## Why batched (measured failure first)

- Unbatched O(n) reveal/allocate: at n=3 live, revealTotal 670,421 gas,
  allocate 826,324 gas (BSC testnet, evidence/fhevm-live-20261223.md).
- First batched attempt (25 bidders/tx) **reverted in mock** with
  `HCUTransactionLimitExceeded` on revealTotal — the FHE HCU per-tx cap
  binds before block gas does. 10/tx reveal passes; allocate (mulDiv per
  bidder) still reverted at 10/tx and passes at 5/tx.

## Measured gas (mock; planning envelope, not live BSC numbers)

| Step | Batches | gasUsed per batch |
|---|---|---|
| submitBid (50 bids) | 50 tx | avg 1,075,255 (mock; live pre-clamp bids were ~689k–704k) |
| revealTotal | 5 x 10 bidders | 4,933,227 / 4,868,896 / 4,809,205 / 4,888,787 / 4,918,884 |
| allocate | 10 x 5 bidders | 1,613,800 / 1,503,952 / 1,503,952 / 1,523,852 / 1,503,952 / 1,503,952 / 1,523,852 / 1,503,952 / 1,503,952 / 1,584,672 |

Partial aggregates are never revealed: `totalRevealed` flips only after
the last reveal batch; `phase` becomes Allocated only after the last
allocate batch (both asserted mid-batch in the test). The KMS proof for
totalPlain is re-verified on every allocate batch and must match the
first batch's value.

## Guards now in the contract

- `MAX_BIDDERS = 200` hard cap per sale (`submitBid` reverts "sale full");
  at batch sizes 10/5 a full sale needs 20 reveal + 40 allocate txs.
- `BATCH_SIZE = 10` (reveal), `ALLOCATE_BATCH_SIZE = 5` (allocate).
- `desired` is clamped to `supplyCap` on ciphertext at bid time
  (`FHE.min`), and the constructor requires
  `cap <= uint64.max / MAX_BIDDERS`, so totalRaw cannot overflow euint64
  (clamp asserted: desired 9999 at cap 100 => totalRaw 150 for
  full/half/zero tiers).
- Deployed contract size 24,494 bytes (EIP-170 limit 24,576).

## Honest limits

Mock gas/HCU behaviour is the template's local FHE mock; live BSC
testnet HCU limits may differ, and no 50-bidder live run was done
(funding/relayer cost). The supported claim is: **sales up to 200
bidders with batched reveal/allocate, benchmarked at 50 in mock** —
not mainnet scale, and per-bidder cost stays O(1) tx each.
