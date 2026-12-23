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
- Sealed bid: price + desired are encrypted in-browser with the Zama relayer
  SDK (`@fhevm/sdk@0.14.9` ethers entry, CDN importmap in `index.html`), then
  `submitBid(encPrice, proof, encDesired, proof)`. First bid is final; the
  issuer cannot bid. **Total public, individual sealed:** only the aggregate
  `totalRaw` is publicly decrypted after close; individual price/desired/raw/
  allocation never leave FHE. Below `minBidders` the sale cancels with no reveal.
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
- Contract address is editable; default is a fresh open sale
  `0x4863c410b4e050a4610c22e8d419983929b64155` (bidding until
  2027-01-22T04:15:51Z — judges can bid for real). Completed live sales
  `0x79a57748efa1d49246f861815da52026f2a7f1a7` (full flow) and
  `0x91709a70a8971a9fe1b4ba8102a120c8fbfd8295` (delegation live) can be
  pasted in to inspect final state. The default open sale predates the
  escrow/claim contract (no deposit); escrow sales are created with a
  non-zero `depositAmount` constructor argument.

## SDK integration point (honest status)

`app.mjs:loadFhevm()` dynamically imports `@fhevm/sdk/ethers` +
`@fhevm/sdk/chains` from esm.sh and mirrors the proven Node live flow
(`createFhevmClient({ provider, chain: bscTestnet, options: { keyVerification:
{ chain: sepolia, client } } })`, `fetchFheEncryptionKeyBytes`, `encryptValue`,
`decryptPublicValuesWithSignatures`, `generateTransportKeyPair` +
`signLegacyDecryptionPermit` + `decryptValue`). The Node flow is proven live on
BSC testnet; the browser/CDN path (WASM runtime loading under esm.sh) has not
been exercised in a real browser yet. If the SDK fails to load, the page shows
the error and refuses FHE actions — there is no plaintext fallback. If the CDN
build cannot run in-browser, bundle `@fhevm/sdk` + `ethers` locally (e.g. Vite)
and point the importmap at the bundle; no app code changes needed.

## Checks

```bash
node --check frontend/app.mjs
node frontend/check-abi.mjs    # frontend ABI === compiled artifact ABI
node frontend/read-state.mjs   # read-only live state of the default contract
```
