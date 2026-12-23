# SealedCap frontend (static, BSC testnet)

Single-page wallet frontend for `SealedCap.sol`. No build step.

## Run locally

```bash
cd frontend
python3 -m http.server 8000
# open http://localhost:8000
```

Any static host works the same way (the folder is self-contained apart from CDN imports).

## What it does

- Read-only sale state without a wallet: phase, bidderCount, totalRevealed,
  issuer, supplyCap, price tiers, minBidders, deadline, encrypted handles —
  via public BSC testnet RPC (`data-seed-prebsc-1-s1.bnbchain.org:8545`).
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
- Contract address is editable; default is the completed live testnet sale
  `0x79a57748efa1d49246f861815da52026f2a7f1a7` (phase Allocated — deploy a
  fresh sale to bid again).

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
