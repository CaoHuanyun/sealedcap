# Judge sale (default hosted sale) · 2026-12-23

Privacy fix: the previous judge sale was seeded with bid values that had
already been published in this repo's evidence for the completed live
sales. That would have let anyone subtract the known seed raw total from
the revealed `totalRaw` after a judge bid and infer the judge's raw
weight. That sale is retired — do not bid on it. (The published values
belong to already-closed sales whose allocations are public evidence;
they reveal nothing about this sale.)

This judge sale is seeded with **undisclosed random** bid values. The
plaintext seed values are published nowhere — not in this repo, not in
the frontend, not in any doc. Only a salted SHA-256 commitment of the
seed set is published below; the salt stays off-repo until after the
sale closes, so the commitment cannot be brute-forced while bidding is
open, and the revealed aggregate cannot be decomposed into any
individual bid (judge or seed).

- Judge sale deployment (BSC testnet, chain 97):
  `0xf4f84b5e77450a6e7bb352241d0caf08104810a3`
  (auditorContext `0xf97674ab3493cCA4C6645c65A01c40e7E682F1eb`),
  deploy tx `0x627c6ae5b71745905793a15f750ba5d0fbbb18dc650d053f451b2cab32c62cb5`,
  gasUsed 5,961,257, cap 100 / tiers 10-5 / minBidders 3
  (constructor enforces `minBidders >= 3` on chain),
  depositAmount 0.001 tBNB, deadline 2027-01-19T12:00:00Z.
- Seed: 5 encrypted bids (undisclosed random values), each escrowing
  0.001 tBNB, submitted via the relayer SDK:
  - `0xd1aef3b1a0a093fc8b89410809c88d1d2245d668c2362d87cde16a14acfcb53a` (777,882 gas)
  - `0xc2046bd306987d33a51f4b34d878049795380b51da9199b1edc70347654fae35` (762,782 gas)
  - `0xefbfe01bee03752b0962ab251b874ae2e451861ff57788803f3668647b96f9c9` (764,758 gas)
  - `0xd05201585af25cf0be9a745c4e22298c4eb4f0b2c176e1582ad4d809d4e30050` (764,782 gas)
  - `0x94f232558c8c3c080c4c89c78fe29fc88b7652a19f812966a479a5fe12861faf` (762,782 gas)
  Read back after seeding: bidderCount 5 (clears minBidders 3, so the
  sale will reveal the aggregate instead of cancelling), sale balance
  0.005 tBNB escrowed.
- Seed commitment (salted SHA-256 of the seed bid set; salt and values
  off-repo until after close):
  `33ab900bce3481c24e3a517777c19d888a05e1c54328cff3bd436963c4e6bb2f`
- Frontend default points to this sale (`frontend/index.html`,
  `frontend/read-state.mjs`, `frontend/README.md`, repo `README.md`).
  Judges can place a real sealed bid (0.001 tBNB deposit auto-attached;
  BSC testnet faucet: `testnet.bnbchain.org/faucet-smart`). After the
  2027-01-19 deadline anyone can close/reveal/allocate and bidders
  claim. Individual price/desired/raw/allocation stay sealed; only the
  aggregate `totalRaw` is publicly decrypted, and with undisclosed
  seeds it cannot be decomposed into a judge's bid.
- Hosted page: https://caohuanyun.github.io/sealedcap/frontend/
  (escrow/claim panel live; browser SDK bid proven, tx
  `0x44956ace638432101deae226b15d6ee5b4bf966160bd564ed724daff8076a97c`
  on a previous default sale). Video (180s):
  https://youtu.be/baID6svhgC4
