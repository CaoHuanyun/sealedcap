# SealedCap — sealed-bid allocation with tiered caps (BNB Privacy Hackathon, Zama track)

Status: **registered on HackQuest (project SealedCap created, unfinished),
not submitted. The full flow has run live on BSC testnet (chain 97)**:
sale `0x79a57748efa1d49246f861815da52026f2a7f1a7` received 3 real
encrypted bids via the relayer SDK, closed, publicly decrypted only
`totalRaw=120`, allocated with on-chain signature verification, and
each bidder user-decrypted their own allocation (66/33/0, sum 99,
reconciled). Tx/gas table: `evidence/fhevm-live-20261223.md`.
Auditor delegation has also run live on BSC testnet: sale
`0x91709a70a8971a9fe1b4ba8102a120c8fbfd8295` — auditor decrypt denied
before grant, decrypted allocations 66/33/0 under a time-boxed grant,
denied again after revoke (reconciled;
`evidence/delegation-live-20261223.md`).
Repo: https://github.com/CaoHuanyun/sealedcap
Demo (hosted, GitHub Pages): https://caohuanyun.github.io/sealedcap/frontend/
The hosted page defaults to a fresh open sale
`0x46366c0bc3bdf28d3b3f7a2ac5ddb195c61f31df` (bidding until
2027-01-19T12:00:00Z, cap 100, tiers 10/5, minBidders 3) so judges can
place a real sealed bid; read-only state needs no wallet. It also has an
auditor-delegation panel (grant/revoke/status/delegated decrypt).
Escrow/claim (minimal economic loop) has also run live on BSC testnet:
sale `0xcd303291c70ab3f8a0db783a6f369a427eeb900e` escrowed 0.005 tBNB per bid (0.015 total), bidder0 claimed
and minted 66 allocation units with the deposit going to issuer proceeds
(withdrawn), the zero-allocation bidder claimed a full deposit refund,
and the unclaimed bidder's deposit remains escrowed
(`evidence/escrow-claim-live-20261223.md`). The hosted page itself has
placed a real sealed bid from a true browser session (headless Chromium,
injected EIP-1193 wallet, in-browser SDK encryption): tx
`0x44956ace638432101deae226b15d6ee5b4bf966160bd564ed724daff8076a97c`,
bidderCount 0→1 on the then-default sale
(`evidence/browser-hosted-bid-20261223.md`).
Video (180s demo): https://youtu.be/p-cfadDtePk
Not yet: scale benchmarks.

## The problem

Token sales and allocations leak intent: visible bids invite front-running,
copy-trading, and issuer price discrimination against known large buyers.
SealedCap keeps every bid's price and desired amount encrypted (Zama FHE
on BSC in the real build) while the allocation rule stays public and
auditable: price at/above the full tier gets the full desired amount,
at/above the half tier gets half (floor), below gets zero; if the sale is
oversubscribed, allocations scale down proportionally and flooring
leftover is reported, never silently reassigned.

Disclosure design (approved): **total public, individual sealed.**
Encrypted division does not exist in the FHE library (plaintext divisor
only), so after bidding closes the aggregate raw demand `totalRaw` is
publicly decrypted and scaling runs as `mulDiv(raw, cap, totalPlain)`.
Everyone then sees how oversubscribed the sale was; every individual
price, desired amount and allocation stays sealed. This is disclosed
in the UI before bidding, and sales below `minBidders` (recommended
>= 3) cancel with no reveal, so a tiny aggregate cannot be inverted.

Who can decrypt what is the product: bidders see only their own result,
the issuer sees the allocated aggregate, the public sees stage +
parameters + participant count + the revealed `totalRaw`, and an auditor
sees the full picture only under a time-boxed, revocable delegation
(live on BSC testnet: denied before grant, 66/33/0 decrypted under
grant, denied after revoke — `evidence/delegation-live-20261223.md`;
expiry and forged-total adversarial cases are covered in local mock
tests, `test/SealedCapDelegation.ts`).
Claiming is voluntary and is the only step that makes the claimer's own
allocation publicly decryptable (so the contract can verify it against KMS
signatures before minting); price/desired/raw and non-claimers stay sealed.
Address/timing metadata is public — we do not claim metadata privacy.
See `docs/ACL-and-threat-model.md` for the full matrix and threat model.

## Judge quickstart

```sh
npm install
npm test          # Hardhat FHE mock: full flow, cancel, delegation + escrow adversarial (16 tests)
# or open the hosted frontend:
# https://caohuanyun.github.io/sealedcap/frontend/
```

Live evidence: `evidence/fhevm-live-20261223.md`,
`evidence/delegation-live-20261223.md` and
`evidence/escrow-claim-live-20261223.md` (BSC testnet tx hashes, gas,
reconciled allocations 66/33/0, totalRaw=120, escrow balances).

## Real vs specified vs not built yet

| Layer | State |
|---|---|
| Allocation logic + invariants | Real: `contracts/SealedCap.sol` + `test/SealedCap.ts` mock tests |
| Contract interface + ACL/state-machine semantics | Implemented: `contracts/SealedCap.sol`, matrix in `docs/ACL-and-threat-model.md` |
| FHE contract on BSC testnet | **Live full flow done**: sale `0x79a57748efa1d49246f861815da52026f2a7f1a7` — 3 encrypted bids (gasUsed 703,962/688,898/688,910) -> close -> revealTotal (670,421) -> relayer public-decrypt totalRaw=120 -> allocate with checkSignatures (826,324) -> own-decrypt 66/33/0 reconciled (`evidence/fhevm-live-20261223.md`). Template mock tests also pass (full flow + below-minBidders cancel, no reveal). Earlier empty sale `0xc240bd0f16b19ff6ca2df220ab8e1a47e6a2295a` is superseded. **Auditor delegation live done**: sale `0x91709a70a8971a9fe1b4ba8102a120c8fbfd8295` — full flow plus delegateAuditor (gasUsed 91,825) -> auditor delegated-decrypt 66/33/0 -> revokeAuditor (48,909) -> decrypt denied again, reconciled (`evidence/delegation-live-20261223.md`). **Escrow/claim live done (minimal loop, not production settlement):**
sale `0xcd303291c70ab3f8a0db783a6f369a427eeb900e` — 3 bids escrowing 0.005 tBNB each -> allocate 66/33/0 ->
claim mints 66 + deposit to issuer proceeds -> zero claim refunds deposit
-> issuer withdraws -> transfer 6 (balances 60/6, supply 66), reconciled
(`evidence/escrow-claim-live-20261223.md`); cancel-path refund and
forged/repeat/reentrant cases are local-mock adversarial tests
(`test/SealedCapEscrow.ts`). **Not yet:** scale gas/HCU benchmarks. |
| Frontend | **Hosted**: https://caohuanyun.github.io/sealedcap/frontend/ (BSC testnet 97; read-only state without wallet via multi-RPC fallback, wallet bid/lifecycle/decrypt, auditor-delegation panel; default judge sale `0x46366c0bc3bdf28d3b3f7a2ac5ddb195c61f31df` (escrow deposit 0.001 tBNB, seeded 3 bids) open until 2027-01-19; see `frontend/README.md` for honest limits) |

The demo's view filtering is plaintext simulation of the ACL matrix, not
cryptography — it makes no confidentiality claim. Design items that
were open (re-bidding = first bid final, desired-amount backing =
escrow with refund, half-tier floor for tiny amounts, total-public
scaling via revealed totalRaw + mulDiv, ACL delegation expiry) are
now decided; the core reveal/allocate flow is built and deployed (see
table); escrow backing is built as a minimal loop and live-verified
(flat deposit, claim-mint, zero/cancel refund, issuer proceeds — not
production settlement: no partial fills or price-proportional payment);
delegation is
implemented, adversarially tested locally, and live-verified on BSC
testnet (grant/decrypt/revoke/denied, see above) — submission copy
must not claim more than that (expiry/forged-total cases remain
local-mock evidence, not live).
