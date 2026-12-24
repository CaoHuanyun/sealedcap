# SealedCap production v2 roadmap (design only — nothing here is built or claimed)

This page turns each known limitation of the hackathon build into a concrete
production design decision, so judges can see the gap is understood and
sized, not hidden. The live build remains: BSC testnet, minimal escrow
loop, no mainnet deployment, no security audit.

## 1. Issuer-blindness against a malicious issuer (highest priority)

Today `delegateAuditor` only blocks `auditor == issuer`; a dishonest issuer
can delegate post-close to a second address it controls and decrypt every
individual bid. V2 options, in order of preference:

1. **Bidder-consent delegation**: delegation activates only after a quorum
   (e.g. >50% of bidders) signs consent, or after a public challenge window
   in which any bidder can veto. Consent is collected off-chain as signed
   messages and verified on-chain before the grant takes effect.
2. **Auditor registry**: delegation targets must be in an on-chain registry
   of vetted auditors (governance/multisig-managed), never arbitrary
   addresses.
3. **Multisig issuer**: the issuer role itself is a multisig, so unilateral
   delegation is impossible.

Until one of these ships, the honest claim stays: "issuer sees only the
aggregate, assuming the issuer does not abuse delegation."

## 2. Economic mechanism

- **Desired-proportional escrow**: deposit scales with desired amount
  (e.g. deposit = desired × tier price × factor), so claiming a large
  allocation requires real backing and sybil splitting stops being free.
- **Price-proportional payment**: claim pays `allocation × clearing tier
  price` instead of forfeiting a flat deposit; unspent escrow refunds.
- **Smoother tiers / price discovery**: replace full/half/zero cliffs with
  more tiers or a sealed uniform-price clearing rule computed on ciphertext
  (bounded by FHE comparison cost; needs gas benchmarking per tier count).
- **Anti-sybil**: allowlist/KYC-gated sales as an issuer option, per-identity
  caps, and the proportional escrow above. One-address-one-bid alone is not
  sybil resistance and is not claimed as such.

## 3. Lifecycle completion

- **Claim deadline + sweep**: claims close at a pre-disclosed deadline;
  unclaimed deposits sweep to issuer/treasury and unclaimed allocations
  expire, so no funds are escrowed forever (today one live deposit sits
  unclaimed by design of the demo).
- **Keeper incentives**: reveal/allocate are permissionless batched txs
  (10/tx and 5/tx). At 200 bidders that is 60 txs; v2 pays the triggerer a
  small bounty from escrow proceeds so liveness does not depend on goodwill.
- **Factory + discovery**: a factory contract and sale registry/indexer so
  issuers create sales from the UI and bidders browse them, instead of CLI
  deployment plus hand-pasted addresses.
- **Pause/emergency exit**: guardian pause that can only cancel-and-refund
  (never seize), for the case a bug is found while deposits are escrowed.

## 4. Scale and mainnet

- Contract is 24,494 B, ~82 B under the EIP-170 limit: v2 must externalise
  libraries / split the auditor context before adding features.
- 50-bidder numbers are a local FHE-mock benchmark and 200 is arithmetic
  extrapolation; v2 needs a live large-N run (or mainnet-fork HCU
  measurement) before quoting capacity.
- Mainnet requires the production Zama deployment on BSC, an independent
  security audit of the ACL matrix and escrow accounting, and relayer/KMS
  availability assumptions documented as an operational dependency.
- Frontend: bundle ethers + the Zama SDK locally with SRI instead of the
  esm.sh CDN single point of failure.

## 5. Seeding and aggregate inference

Issuer-placed seed bids are known to the issuer, who can bound a real
bidder's raw weight from the revealed aggregate. Production sales should use
third-party/multi-party seeding or no seeds and rely on `minBidders >= 3`
(raise it for small caps). The aggregate reveal itself is inherent to the
design (encrypted division does not exist; plaintext divisor only) and is
disclosed to bidders before they bid.

## 6. Rounding dust at scale (measured 2026-12-24, model simulation)

Allocation scales as `floor(raw * cap / totalRaw)`. A deterministic
200-bidder model run (cap 1000, tiers 10/5, desired 10 each, prices
cycling 12/7/3; `evidence/scale-200-sim-20261224.md`) gives
totalRaw 1005, allocated 871, **unallocated dust 129 (12.9% of cap)** —
floor rounding per bidder compounds when raw amounts are small relative
to cap. Nobody is over-allocated and the dust stays unissued, but a
production sale should not strand an eighth of supply. V2 options:
largest-remainder distribution (needs ranking encrypted remainders —
expensive under FHE, benchmark first), scaling allocations in finer
units (e.g. 1e6 sub-units per allocation unit, dust < 200 sub-units),
or a second allocate pass over the dust. Finer units are the cheapest
fix and are the v2 default; the hackathon build keeps integer units and
discloses the dust in the worked examples (66/33/0, leftover 1).
