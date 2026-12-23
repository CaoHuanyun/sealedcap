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
The hosted page defaults to the judge sale
`0xf4f84b5e77450a6e7bb352241d0caf08104810a3` (bidding until
2027-01-19T12:00:00Z, cap 100, tiers 10/5, minBidders 3, escrow
0.001 tBNB/bid, already seeded with 5 encrypted bids so it clears
minBidders; the seed bid values are undisclosed random values —
plaintext is not published anywhere, only a salted SHA-256 commitment
in `evidence/judge-sale-20261223.md` — so the revealed aggregate
cannot be decomposed by the public or other bidders into a judge's individual bid — honest exception: the issuer who placed the seed bids knows their plaintext, so against the issuer the aggregate only bounds a judge's raw weight; production sales should use third-party/multi-party seeding or no issuer seeds, see Limitations) so judges can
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
Video (180s demo): https://youtu.be/baID6svhgC4
Scale: sales are hard-capped at MAX_BIDDERS=200 with batched
reveal (10/tx) / allocate (5/tx); 50-bidder mock benchmark measured
(`evidence/scale-benchmark-20261223.md`, `test/SealedCapScale.ts`).
Not yet: mainnet deployment, security audit, production settlement.

## Judge path (30 seconds)

1. **Problem**: visible bids leak intent (front-running, copy-trading, issuer discrimination); SealedCap keeps price/desired/allocation FHE-sealed and reveals only the aggregate `totalRaw`.
2. **Live proof (BSC testnet, reconciled)**: full flow 66/33/0 (`evidence/fhevm-live-20261223.md`) · auditor delegation denied→66/33/0→denied (`evidence/delegation-live-20261223.md`) · escrow/claim mint 66 + zero refund + issuer withdraw (`evidence/escrow-claim-live-20261223.md`).
3. **Try it**: hosted demo https://caohuanyun.github.io/sealedcap/frontend/ (read-only state, no wallet) — or replay a completed sale end-state in one click: [full flow](https://caohuanyun.github.io/sealedcap/frontend/?sale=0x79a57748efa1d49246f861815da52026f2a7f1a7) · [delegation](https://caohuanyun.github.io/sealedcap/frontend/?sale=0x91709a70a8971a9fe1b4ba8102a120c8fbfd8295) · [escrow/claim](https://caohuanyun.github.io/sealedcap/frontend/?sale=0xcd303291c70ab3f8a0db783a6f369a427eeb900e). The default judge sale stays open for a real sealed bid until 2027-01-19; its close/reveal/allocate end-state is exactly what the three completed sales already show.
4. **Video (180s)**: https://youtu.be/baID6svhgC4 · **Tests**: `npm test` (18 mock tests incl. 50-bidder scale).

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


## Worked example (the live numbers)

Cap 100, tiers 10/5, three sealed bids -> revealed `totalRaw=120` (oversubscribed), allocations **66/33/0** (sum 99, flooring leftover 1 reported, never reassigned). Reading it: a full-tier bid counted 100% of desired, a half-tier bid 50%, a below-half bid 0; pro-rata scaling `mulDiv(raw, cap, totalRaw)` then applied to everyone equally. Nobody — public, issuer or other bidders — learns any individual price/desired from this; each bidder user-decrypts only their own allocation, and claiming is the only voluntary self-reveal. Full tx/gas reconciliation: `evidence/fhevm-live-20261223.md`.

| Viewer | Sees | Never sees |
|---|---|---|
| Public | stage, params, bidder count, `totalRaw` after close | any price/desired/allocation |
| Bidder | own allocation (user-decrypt) | others' bids/allocations |
| Issuer | allocated aggregate only (+ seed plaintext it placed itself) | individual price/desired/allocation |
| Auditor | full auditable handles, only under time-boxed revocable post-close delegation | anything before grant / after revoke / during bidding |

## Architecture / ACL at a glance

```mermaid
flowchart LR
  B[Bidder browser<br/>encrypt price+desired] -->|ciphertext + deposit| S[SealedCap sale<br/>BSC testnet 97]
  S -->|close: batched reveal<br/>only totalRaw public| P[Public: totalRaw<br/>+ participant count]
  S -->|allocate: mulDiv with<br/>verified totalPlain| A[Each bidder:<br/>own allocation only]
  S -->|aggregate ACL| I[Issuer: allocated<br/>aggregate only]
  S -.->|time-boxed revocable<br/>delegation via context| U[Auditor: full view<br/>only while granted]
```

## Judge quickstart

```sh
npm install
npm test          # Hardhat FHE mock: full flow, cancel, delegation, escrow adversarial, 50-bidder scale (18 tests)
npm run compile   # solc 0.8.27; deployed size 24,494 B (EIP-170 limit 24,576)
# Deploy your own sale (constructor: cap, fullTier, halfTier, deadline,
# minBidders>=3, depositWei; cap <= uint64.max/200, max 200 bidders):
#   any Hardhat/ethers deploy of contracts/SealedCap.sol on a Zama FHE
#   chain (live evidence here is BSC testnet 97); no env vars needed for
#   tests, Sepolia deploy uses SEPOLIA_RPC_URL/SEPOLIA_PRIVATE_KEY.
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
| Allocation logic + invariants | Real: `contracts/SealedCap.sol` + mock tests (full flow, cancel, delegation, escrow, scale) |
| FHE contract on BSC testnet | **Live full flow**: sale `0x79a57748efa1d49246f861815da52026f2a7f1a7`, 3 encrypted bids -> revealTotal (only totalRaw=120) -> allocate with checkSignatures -> own-decrypt 66/33/0 (`evidence/fhevm-live-20261223.md`) |
| Auditor delegation | **Live**: sale `0x91709a70a8971a9fe1b4ba8102a120c8fbfd8295`, denied before grant -> 66/33/0 under grant -> denied after revoke (`evidence/delegation-live-20261223.md`); expiry/forged-total cases are local-mock adversarial tests |
| Escrow/claim | **Live minimal loop (not production settlement)**: sale `0xcd303291c70ab3f8a0db783a6f369a427eeb900e`, 0.005 tBNB/bid escrowed -> claim mints 66 + deposit to issuer proceeds -> zero claim refunds -> issuer withdraws (`evidence/escrow-claim-live-20261223.md`); cancel/repeat/reentrant cases are local-mock tests |
| Scale | **Measured mock benchmark**: MAX_BIDDERS=200 guard, batched reveal 10/tx (~4.9M gas/batch) + allocate 5/tx (~1.5M gas/batch) at 50 bidders, desired clamped to cap (`evidence/scale-benchmark-20261223.md`); no 50-bidder live run, no mainnet claim |
| Frontend | **Hosted**: https://caohuanyun.github.io/sealedcap/frontend/ (BSC testnet 97, read-only state without wallet, wallet bid/lifecycle/decrypt, delegation + escrow panels, batched reveal/allocate loops; default judge sale `0xf4f84b5e77450a6e7bb352241d0caf08104810a3` open until 2027-01-19; honest limits in `frontend/README.md`) |
| License | Mixed, hence GitHub's sidebar shows **Other (NOASSERTION)** (its detector does not classify this combination — not "no license"): SealedCap contracts are MIT (SPDX headers in `contracts/*.sol`); the template base is BSD-3-Clause-Clear (root `LICENSE`, Zama) |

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

## Scale projection & cost model (measured inputs, labelled extrapolation)

| Bidders | Bids | Reveal batches (10/tx) | Allocate batches (5/tx) | Basis |
|---|---|---|---|---|
| 3 | 3 live | 1 | 1 | live BSC testnet, totalRaw=120, 66/33/0 |
| 50 | 50 mock | 5 (~4.9M gas/batch mock) | 10 (~1.5M gas/batch mock) | `evidence/scale-benchmark-20261223.md` |
| 200 (MAX_BIDDERS) | 200 | 20 | 40 | arithmetic from batch sizes; **not live-verified** |

Per-bidder cost is O(1) tx; lifecycle cost is O(n/batch) permissionless txs anyone may trigger. No 50/200-bidder live run and no mainnet cost claim — mock HCU limits may differ live.

## Limitations & production v2 (honest)

- **Issuer-seed exception**: seed plaintext is known to the issuer who placed it; the public/other bidders cannot decompose `totalRaw`, the issuer can bound (not read) a judge's raw. V2: third-party or multi-party seeding, or unseeded sales relying on minBidders.
- **No claim deadline** in this build: unclaimed deposits stay escrowed (shown live). V2: claim window + sweep-to-issuer/treasury after deadline, disclosed pre-bid.
- Flat deposit (not desired-proportional), full/half/zero tiers (no price discovery/partial fills), first bid final, allocation-token ledger is minimal (not full ERC-20 settlement), no mainnet deployment, no security audit, contract 24,494 B leaves ~82 B under EIP-170 so v2 needs size work (libraries/externalising) before new features.
- Depends on Zama relayer/KMS availability; frontend SDK loads from esm.sh CDN (read-only state still works via RPC if the SDK CDN fails; bidding needs the SDK).
