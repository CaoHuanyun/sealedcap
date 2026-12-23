# Frontend + public-repo prep evidence — 2026-12-23 (historical prep snapshot)

> **Historical snapshot.** At writing time nothing was published; later
> the same day the repo was pushed (https://github.com/CaoHuanyun/sealedcap),
> the frontend hosted (https://caohuanyun.github.io/sealedcap/frontend/),
> browser SDK encryption exercised in a real browser
> (`evidence/browser-hosted-bid-20261223.md`), and delegation/escrow
> panels added. "Prep only / NOT yet / still missing" below describe
> that timestamp, not current status. Current export manifest:
> `public-repo/MANIFEST.md` (local) — 42 files.

Scope: build wallet frontend + public-repo export prep for blind-review-62 gaps
(no wallet frontend, no public repo link). No repo created, no hosting, no post,
no wallet connected/signed, no money spent ($0.00 USD). README/submission pack/
demo/contract/tests untouched (other routes own them).

## Frontend (`frontend/`)
- `index.html` — single page, importmap CDN: `ethers@6.13.4`,
  `@fhevm/sdk@0.14.9/ethers`, `@fhevm/sdk@0.14.9/chains` (esm.sh).
- `app.mjs` — read-only state via public BSC testnet RPC (no wallet needed);
  EIP-1193 connect + switch/add chain 97; sealed bid (browser-side SDK
  `encryptValue` x2 -> `submitBid`), lifecycle `closeBidding`/`revealTotal`/
  public-decrypt-total + `allocate(total, KMS proof)`, decrypt own allocation
  (legacy permit), issuer-only aggregate decrypt. Privacy banner: total
  public, individual sealed; first bid final; below minBidders cancels, no reveal.
- `abi.mjs` — generated from `fhevm-template/artifacts/.../SealedCap.json`.
- `check-abi.mjs`, `read-state.mjs`, `README.md` (run + SDK integration point).
- Default contract `0x79a57748efa1d49246f861815da52026f2a7f1a7` (completed live
  sale, editable in page).

SDK honesty: `loadFhevm()` mirrors the proven Node live flow via the SDK ethers
entry (`createFhevmClient({provider, chain: bscTestnet, options:{keyVerification:
{chain: sepolia, client}}})`). Browser/CDN WASM execution is NOT yet [historical — exercised later, see banner] exercised in
a real browser; on SDK load failure the page errors loudly and refuses FHE
actions (no plaintext fallback). Fallback if CDN build cannot run in-browser:
bundle `@fhevm/sdk`+`ethers` locally, repoint importmap, no app changes.

## Local integration checks (2026-12-23 ~11:30 CST)
- `node --check` app.mjs/abi.mjs/check-abi.mjs/read-state.mjs: OK.
- ABI reconciliation caught real drift mid-task: artifact grew 27 -> 39 entries
  (parallel route adding auditor delegation to the contract); regenerated
  `abi.mjs`, `node frontend/check-abi.mjs` exit 0 (39 entries identical).
  Frontend calls only functions present in both old/new ABI; delegation UI not
  added (contract still moving on another route — follow-up once it settles).
- Static serve `python3 -m http.server` + curl: index.html/app.mjs/abi.mjs/
  README.md all HTTP 200 with expected sizes; default address + privacy banner
  present in served HTML. Server stopped after check.
- CDN reachability: esm.sh `@fhevm/sdk@0.14.9/ethers?deps=ethers@6.13.4`
  returns 200 JS module graph (fetch only — not browser execution proof).
- Live read-only RPC (`node frontend/read-state.mjs`, BSC testnet chain 97,
  no wallet/signing): contract 0x79a57748efa1d49246f861815da52026f2a7f1a7,
  code 10,412 bytes, phase Allocated (2), bidderCount 3, totalRevealed true,
  issuer 0x222222eAec0b98479516FD67d2C3868251FD9eE0, supplyCap 100,
  tiers 10/5, minBidders 3, deadline 2026-12-23T03:24:02Z — matches
  `evidence/fhevm-live-20261223.md` live flow (totalRaw=120, allocations 66/33/0).

## Public-repo prep (`public-repo/`)
- `export-public-repo.sh` — allowlist copy to a dest dir (default
  `/tmp/sealedcap-public`), hard-exclude check (node_modules/artifacts/cache/
  `.live-state*`/`live-flow.mjs`/`live-decrypt-resume.mjs`/`*.env`/`.git`),
  strict sensitive scan over the export; refuses dest inside source tree.
- `MANIFEST.md` — ships/never-ships lists + publish checklist.
- `.gitignore` — root ignore incl. live-state/live-ops scripts (exported as
  `.gitignore.sealedcap-root` to merge at publish).
- Export run + scan results appended below after execution.

## Still missing / approvals needed before publish [historical — items 1-4 done later 2026-12-23, see banner]
1. Owner approval: GitHub repo name/owner + public visibility; create + push.
2. Owner approval: frontend hosting (e.g. GitHub Pages); then real-browser
   verification incl. SDK encrypt against a fresh testnet sale (needs a new
   sale deploy + testnet bidder funds — separate approval).
3. Fill repo URL + hosted demo URL into README/submission pack (other route).
4. Auditor-delegation UI once the parallel contract change settles + redeploys.
5. Re-run sensitive scan on final tree immediately before push.

## Export run (appended after execution)
- `bash public-repo/export-public-repo.sh /tmp/sealedcap-public` exit 0:
  33 files, 312K (README, frontend/, contracts/, test/ incl. parallel route's
  SealedCapDelegation.ts, tasks/, ignition/, hardhat/package/tsconfig/eslint/
  prettier/LICENSE/.gitignore, docs/ACL, 3 evidence files). Hard excludes absent
  (no node_modules/artifacts/cache/.live-state/live-flow/live-decrypt-resume/*.env).
- Export sensitive scan: 0 strict hits. Existing `bash sensitive-scan.sh`
  exit 0 (31 files, 0 hits). Strict grep over new frontend/public-repo files:
  only the scan script's own allowlist/pattern definitions match.
- Final `node frontend/check-abi.mjs` exit 0 (39 entries, no further drift at
  close of this task).
