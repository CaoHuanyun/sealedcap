# SealedCap frontend (static, BSC testnet)

Single-page wallet frontend for `SealedCap.sol`. No build step.
**Hosted at https://caohuanyun.github.io/sealedcap/frontend/** (GitHub Pages).

## Run locally

```bash
cd frontend
python3 -m http.server 8000
# open http://localhost:8000
```

Any static host works the same way (the folder is self-contained apart from CDN imports).

## What it does

- Read-only sale state without a wallet: phase, bidderCount, totalRevealed,
  issuer, supplyCap, price tiers, minBidders, deadline, encrypted handles,
  auditorContext — via public BSC testnet RPCs tried in order
  (`bsc-testnet-rpc.publicnode.com` first, then the bnbchain seed nodes;
  the seed nodes' non-standard :8545 port intermittently dropped browser
  fetches on the hosted page, hence the fallback list + 6s timeouts).
- Connect an EIP-1193 wallet and switch/add BSC testnet (chain 97).
  Switching account or chain in the wallet afterwards clears the captured
  session (`accountsChanged`/`chainChanged`/`disconnect` listeners in
  `frontend/session.mjs`): write buttons disable and an explicit reconnect
  is required, so a tx can never be signed by a different account or on a
  different chain than the page displays. An async write already preparing
  (bid/claim/delegate/decrypt, allocate/reveal batches) snapshots its
  account+contract and aborts before signing/sending if either changed
  while it was preparing. Wallet actions are single-flight: while one
  is in flight (e.g. the ~1-minute first bid encrypt) every write button
  disables and extra clicks are refused, never queued, so a double-click
  cannot start a duplicate bid/batch flow. Deadline gating also
  re-evaluates every second, so Bid disables itself when the deadline
  passes on an already-open page.
- Sealed bid: price + desired are encrypted in-browser with the Zama relayer
  SDK (`@fhevm/sdk@0.14.9` ethers entry, CDN importmap in `index.html`), then
  `submitBid(encPrice, proof, encDesired, proof)`. First bid is final; the
  issuer cannot bid. **Total public, individual sealed:** only the aggregate
  `totalRaw` is publicly decrypted after close; individual price/desired/raw/
  allocation stay sealed — the sole exception is a claimer voluntarily
  revealing only their own allocation at claim time (see escrow/claim
  below). Below `minBidders` (chain-enforced >= 3) the sale cancels
  with no reveal.
- Lifecycle triggers for anyone: `closeBidding` → `revealTotal` →
  public-decrypt total + `allocate(totalPlain, kmsProof)`.
- Decrypt my own allocation (legacy permit, EIP-712 signed by the wallet);
  issuer-only aggregate decrypt (ACL-enforced on chain).
- Escrow/claim panel (minimal economic loop, not production settlement):
  bid escrows exactly `depositAmount` wei (read from the sale; legacy
  pre-escrow sales report n/a and bid with 0 value). After allocation,
  `requestClaimReveal` voluntarily makes only your own allocation publicly
  decryptable, then `claim(allocationPlain, kmsProof)` mints it into the
  token ledger (`balanceOf`/`transfer`); deposit goes to issuer proceeds
  if allocation > 0, back to the bidder if zero. Cancelled sale:
  `claimRefund` returns the full deposit. Issuer: `withdrawProceeds`.
- Auditor delegation panel: check status (read-only), issuer
  `delegateAuditor`/`revokeAuditor`, and auditor delegated-decrypt of a
  bidder's allocation (permit names the per-sale `auditorContext` as
  delegator; on chain, delegation is impossible while bidding is open).
- Buttons are phase-gated: write actions stay disabled (reason in the
  tooltip) until the sale phase and wallet state allow them, instead of
  relying on on-chain reverts. Irreversible actions ask first: first bid
  (final, no edits), `requestClaimReveal` (own allocation becomes publicly
  decryptable forever) and `delegateAuditor` (auditor can decrypt every
  bid while granted). Claim/refund/withdraw without a wallet give a
  plain-language "connect first, nothing was sent" error.
- Completed-sale end-state numbers (totalRaw=120, 66/33/0, claim mint 66,
  zero refund) are a static table on the page with BscScan testnet links,
  because the read-only page cannot decrypt sealed allocations; replay
  only loads the final on-chain state table.
- Contract address is editable; default is the judge sale (open,
  already seeded with 5 encrypted bids — not a fresh/empty sale)
  `0xf4f84b5e77450a6e7bb352241d0caf08104810a3` (bidding until
  2027-01-19T12:00:00Z — judges can bid for real). This is the judge sale: escrow-enabled (`depositAmount` = 0.001 tBNB per
  bid, auto-attached by the page), seeded with 5 encrypted bids
  (bidderCount 5, 0.005 tBNB escrowed) so it clears minBidders. The
  seed values are undisclosed random values: plaintext is published
  nowhere (only a salted SHA-256 commitment, see
  `evidence/judge-sale-20261223.md` in the project repo), so after
  close the revealed `totalRaw` cannot be decomposed by the public or
  other bidders by subtracting known seeds to infer a judge's bid —
  honest exception: the issuer who placed the seeds knows their
  plaintext and can bound a judge's raw weight from the aggregate;
  production sales should use third-party/multi-party seeding. After the
  2027-01-19 deadline anyone can close/reveal/allocate and bidders claim.
  Completed live sales `0x79a57748efa1d49246f861815da52026f2a7f1a7` (full
  flow), `0x91709a70a8971a9fe1b4ba8102a120c8fbfd8295` (delegation) and
  `0xcd303291c70ab3f8a0db783a6f369a427eeb900e` (escrow/claim) can be pasted
  in to inspect final state.

## SDK integration point (honest status)

`app.mjs:loadFhevm()` dynamically imports `@fhevm/sdk/ethers` +
`@fhevm/sdk/chains` from esm.sh (importmap), retrying the same pinned
version from jsDelivr `+esm` if esm.sh fails; ethers itself is loaded by
`frontend/cdn.mjs` (esm.sh primary, jsDelivr fallback, same pinned
6.13.4) and mirrors the proven Node live flow
(`createFhevmClient({ provider, chain: bscTestnet, options: { keyVerification:
{ chain: sepolia, client } } })`, `fetchFheEncryptionKeyBytes`, `encryptValue`,
`decryptPublicValuesWithSignatures`, `generateTransportKeyPair` +
`signLegacyDecryptionPermit` + `decryptValue`). Both paths are proven live on BSC testnet: the Node flow, and the
browser/CDN path in a real browser session (headless Chromium, injected
EIP-1193 wallet, in-browser SDK encryption, bid tx
`0x44956ace638432101deae226b15d6ee5b4bf966160bd564ed724daff8076a97c`;
see `evidence/browser-hosted-bid-20261223.md` in the project repo). CDN
honesty: **ethers and the SDK are CDN-loaded (esm.sh primary, jsDelivr
fallback; no local bundle, no SRI)**. Only if both CDNs fail does
`app.mjs` stop: the static privacy model and end-state table still render
and a plain-language fallback banner explains the outage, but read-only
state, replay and bidding are unavailable. The fallback loader is
unit-tested with a mocked importer, not yet live-verified with esm.sh
blocked in a browser. If only the SDK fails
to load, the page shows the error and refuses FHE actions — there is no
plaintext fallback. To remove the CDN dependency, bundle `@fhevm/sdk` +
`ethers` locally (e.g. Vite) and point the importmap at the bundle; no app
code changes needed.

## Checks

From the repo root of a fresh clone (contracts/ and frontend/ side by side):

```bash
npm install                    # provides ethers + Hardhat toolchain
npm run compile                # builds artifacts/ for the ABI check
node --check frontend/app.mjs
node frontend/check-abi.mjs    # frontend ABI === compiled artifact ABI
node frontend/read-state.mjs   # read-only live state of the default contract
# both check scripts: --help prints usage without deps/network; bad args exit 2
```

Both check scripts also work in the local layout where the Hardhat project
sits in `fhevm-template/` next to `frontend/`; if dependencies or the
compiled artifact are missing they print the exact fix instead of crashing.

Replay a completed sale: open `index.html?sale=0x79a57748efa1d49246f861815da52026f2a7f1a7` (full flow), `?sale=0x91709a70a8971a9fe1b4ba8102a120c8fbfd8295` (delegation) or `?sale=0xcd303291c70ab3f8a0db783a6f369a427eeb900e` (escrow/claim) — the page pre-fills that sale and loads its final state read-only.
