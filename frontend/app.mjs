// SealedCap static frontend — BSC testnet (chain 97), testnet only.
// Read-only state works without a wallet (public RPC). Writes go through the
// user's EIP-1193 wallet. FHE encrypt/decrypt goes through the Zama relayer
// SDK (@fhevm/sdk@0.14.9, ethers entry) loaded from CDN via the importmap in
// index.html, with a jsDelivr fallback if esm.sh fails (see loadFhevm).
// ethers is dual-CDN loaded (esm.sh primary, jsDelivr fallback, same pinned
// version — frontend/cdn.mjs): only if BOTH CDNs fail does this module stop,
// and then the static fallback banner in index.html explains the outage in
// plain language while the static end-state table stays readable. If only
// the SDK fails, every FHE action fails loudly — nothing is faked or sent
// plaintext. Still no local bundle.
import { loadEthers, importWithTimeout } from './cdn.mjs';
import { SEALEDCAP_ABI } from './abi.mjs';
import { parseUint64, parseDelegationHours, assertNonZeroAddress } from './validate.mjs';
import { formatCountdown, weiToTbnb, phaseLabel, batchProgress, shortHandle, bidProgress, isoFromUnixSeconds } from './human.mjs';
import { walletChangeReason, attachWalletChangeListeners,
  assertWriteSessionUnchanged, createActionLock, isLegacyRevertError,
  createRetryableCachedLoader, assertBatchCursorAdvanced,
  createLatestWinsGuard } from './session.mjs';

const { ethers, url: ethersCdnUrl } = await loadEthers();

const CHAIN_ID = 97;
const CHAIN_HEX = '0x61';
// Public BSC testnet RPCs, tried in order. The bnbchain seed nodes use a
// non-standard :8545 port and intermittently drop browser fetches
// ("Failed to fetch" on the hosted page), so a standard-443 endpoint with
// CORS `*` goes first and read-only calls fall through the list.
const RPCS = [
  'https://bsc-testnet-rpc.publicnode.com',
  'https://data-seed-prebsc-1-s1.bnbchain.org:8545',
  'https://data-seed-prebsc-2-s1.bnbchain.org:8545',
  'https://data-seed-prebsc-1-s2.bnbchain.org:8545',
];
const RPC = RPCS[0];
const SEPOLIA_RPC = 'https://ethereum-sepolia-rpc.publicnode.com';
const PHASES = ['Bidding', 'Closed', 'Allocated', 'Cancelled'];
const $ = (id) => document.getElementById(id);

function log(...args) {
  const line = args.map((a) => (a instanceof Error ? a.message : String(a))).join(' ');
  $('log').textContent += line + '\n';
  $('log').scrollTop = $('log').scrollHeight;
}
function fail(where, e) {
  log('ERROR', where + ':', e?.shortMessage || e?.message || e);
}

const contractAddr = () => {
  const a = $('contract').value.trim();
  if (!ethers.isAddress(a)) throw new Error('invalid contract address: ' + a);
  return assertNonZeroAddress(a, 'contract address');
};
const rpcProvider = (url) =>
  new ethers.JsonRpcProvider(url, CHAIN_ID, { staticNetwork: true, batchMaxCount: 1 });
let workingRpc = null;
// Run a read against each RPC until one answers (6s timeout each); cache
// the winner for later reads. Throws only if every endpoint fails.
async function readWithFallback(fn) {
  const urls = workingRpc ? [workingRpc, ...RPCS.filter((u) => u !== workingRpc)] : RPCS;
  let lastErr;
  for (const url of urls) {
    try {
      const c = new ethers.Contract(contractAddr(), SEALEDCAP_ABI, rpcProvider(url));
      const out = await Promise.race([
        fn(c),
        new Promise((_, rej) => setTimeout(() => rej(new Error('RPC timeout: ' + url)), 6000)),
      ]);
      if (workingRpc !== url) { workingRpc = url; log('read RPC:', url); }
      return out;
    } catch (e) { lastErr = e; log('RPC failed, trying next:', url, '-', e?.shortMessage || e?.message || e); }
  }
  throw lastErr || new Error('all RPC endpoints failed');
}

let signer = null;
let account = null;
// Name of the wallet action currently in flight (single-flight lock,
// see session.mjs createActionLock); gating disables writes while set.
let actionBusy = null;
// Last known sale state for phase gating (null until first refresh).
let salePhase = null;
let saleDeadline = null;
let saleTotalRevealed = null;
// Which contract the cached phase/deadline belong to. Gating must never
// apply one sale's phase to another sale's address: editing the contract
// field (or a replay button swapping it) invalidates the cached state
// until Refresh re-reads the new sale, otherwise e.g. Bid stays enabled
// from the judge sale while the tx would target a closed/different sale.
let saleStateContract = null;
function invalidateSaleState(reason) {
  if (salePhase === null && saleStateContract === null) return;
  salePhase = null;
  saleDeadline = null;
  saleTotalRevealed = null;
  saleStateContract = null;
  applyGating();
  log('sale state cleared:', reason,
    '— write buttons disabled until Refresh re-reads this contract.');
}

// Buttons are enabled only in the phase (and wallet state) where the
// contract would accept the action; everything else stays disabled with
// the reason in its title, instead of relying on an on-chain revert.
function applyGating() {
  const now = Math.floor(Date.now() / 1000);
  const rules = {
    bid: [!!account && salePhase === 0 && (saleDeadline === null || now < saleDeadline),
      'Bidding needs a connected wallet while phase=Bidding and before the deadline'],
    close: [!!account && salePhase === 0 && saleDeadline !== null && now >= saleDeadline,
      'closeBidding needs a connected wallet after the bidding deadline'],
    reveal: [!!account && salePhase === 1 && saleTotalRevealed === false,
      'revealTotal needs a connected wallet once phase=Closed and total not yet revealed'],
    allocate: [!!account && salePhase === 1 && saleTotalRevealed === true,
      'allocate needs a connected wallet after totalRaw is revealed'],
    myAlloc: [!!account && salePhase === 2,
      'Decrypt-my-allocation needs a connected wallet after phase=Allocated'],
    agg: [!!account && salePhase === 2,
      'Aggregate decrypt needs the issuer wallet after phase=Allocated'],
    delegate: [!!account && salePhase !== null && salePhase !== 0,
      'Delegation is impossible while bidding is open; issuer wallet required'],
    revoke: [!!account && salePhase !== null && salePhase !== 0,
      'Revoke needs the issuer wallet after bidding closes'],
    auditorDecrypt: [!!account && salePhase !== null && salePhase !== 0,
      'Auditor decrypt needs the auditor wallet after bidding closes'],
    claimReveal: [!!account && salePhase === 2,
      'requestClaimReveal needs a connected wallet after phase=Allocated'],
    claim: [!!account && salePhase === 2,
      'Claim needs a connected wallet after phase=Allocated (run requestClaimReveal first)'],
    claimRefund: [!!account && salePhase === 3,
      'claimRefund is only available if the sale cancelled (phase=Cancelled)'],
    withdrawProceeds: [!!account, 'Connect the issuer wallet first'],
  };
  for (const [id, [enabled, why]] of Object.entries(rules)) {
    const el = $(id);
    if (!el) continue;
    el.disabled = !enabled || actionBusy !== null;
    el.title = actionBusy !== null
      ? 'Wait for the in-flight action to finish: ' + actionBusy
      : (enabled ? '' : why);
  }
  const connectBtn = $('connect');
  if (connectBtn) connectBtn.disabled = actionBusy !== null;
}

// One wallet action at a time (connect, bid, batches, claim, decrypt
// permits...): a click while another action is preparing/sending is
// refused with a log line, never queued.
const actionLock = createActionLock((busy) => {
  actionBusy = busy;
  applyGating();
});
const runExclusive = (name, fn) => actionLock.run(name, fn,
  (busy) => log('ignored click:', name, '—', busy,
    'is already in flight; wait for it to finish (nothing was queued or sent).'));

// A wallet-side account/chain switch must not leave signer/account (and
// the FHE client built on signer.provider) pointing at the old session:
// clear everything, disable writes via gating, force explicit reconnect.
let walletListenersAttached = false;
function invalidateWalletSession(reason) {
  if (!account && !signer) return;
  signer = null;
  account = null;
  fhevmLoader.clear();
  $('account').textContent = 'not connected (' + reason + ')';
  applyGating();
  log('wallet session cleared:', reason,
    '— reconnect in section 2 before any write. Nothing was sent by this ' +
    'page; a tx already submitted before the switch is unaffected, check ' +
    'your wallet for its status.');
}

function requireAccount(action) {
  if (!account || !signer) {
    throw new Error('No wallet connected, so ' + action + ' cannot run and ' +
      'nothing was sent. Click "Connect wallet + switch to BSC testnet (97)" ' +
      'in section 2 first, then try again.');
  }
}

function confirmIrreversible(text) {
  if (!window.confirm(text)) throw new Error('cancelled at confirmation — nothing was sent');
}

// Escrow reads that legacy (pre-escrow) sales do not implement: one direct
// attempt on the known-good RPC, null ONLY on an on-chain revert (never
// fake a value). A transport failure/timeout is not proof of a legacy
// sale — treating it as null made bid() escrow 0 wei and the batch loops
// stop early — so it throws and the caller aborts with nothing sent.
async function readOptional(fn) {
  const c = new ethers.Contract(contractAddr(), SEALEDCAP_ABI, rpcProvider(workingRpc || RPC));
  try {
    return await Promise.race([
      fn(c),
      new Promise((_, rej) => setTimeout(
        () => rej(new Error('RPC timeout on optional read')), 6000)),
    ]);
  } catch (e) {
    if (isLegacyRevertError(e)) return null;
    throw new Error('optional contract read failed (' +
      (e?.shortMessage || e?.message || e) + ') — this is an RPC/transport ' +
      'failure, not proof of a legacy sale, so nothing was sent; ' +
      'click Refresh and retry');
  }
}

const refreshGuard = createLatestWinsGuard();
async function refresh() {
  // Token first: even a refresh that fails validation supersedes an
  // older in-flight read, whose result no longer matches the page.
  const refreshSeq = refreshGuard.next();
  try {
    const addrAtStart = contractAddr();
    if (saleStateContract &&
        saleStateContract.toLowerCase() !== addrAtStart.toLowerCase()) {
      invalidateSaleState('contract address changed');
    }
    const [phase, bidderCount, totalRevealed, issuer, supplyCap, tierFullPrice,
      tierHalfPrice, biddingDeadline, minBidders, totalRaw, aggregate, auditorContext] =
      await readWithFallback((c) => Promise.all([
        c.phase(), c.bidderCount(), c.totalRevealed(), c.issuer(), c.supplyCap(),
        c.tierFullPrice(), c.tierHalfPrice(), c.biddingDeadline(), c.minBidders(),
        c.totalRaw(), c.aggregate(), c.auditorContext(),
      ]));
    if (!refreshGuard.isCurrent(refreshSeq)) {
      log('refresh discarded: a newer refresh superseded this read; ' +
        'stale state was not rendered or used for gating.');
      return;
    }
    const deadline = Number(biddingDeadline);
    const rows = [
      ['status (plain language)', phaseLabel(phase, totalRevealed, deadline, Math.floor(Date.now() / 1000))],
      ['time left', formatCountdown(deadline, Math.floor(Date.now() / 1000))],
      ['phase', `${PHASES[Number(phase)] ?? phase} (${phase})`],
      ['bidderCount', bidderCount],
      ['totalRevealed', totalRevealed],
      ['issuer', issuer],
      ['supplyCap', supplyCap],
      ['tierFullPrice / tierHalfPrice', `${tierFullPrice} / ${tierHalfPrice}`],
      ['minBidders', minBidders],
      ['biddingDeadline', `${isoFromUnixSeconds(biddingDeadline) ?? 'unknown date'} (unix ${biddingDeadline}; ${formatCountdown(deadline, Math.floor(Date.now() / 1000))})`],
      ['totalRaw handle (encrypted; publicly decryptable only after revealTotal)', shortHandle(totalRaw) + ' (full handle: ' + totalRaw + ')'],
      ['aggregate handle (encrypted; issuer-only ACL)', shortHandle(aggregate) + ' (full handle: ' + aggregate + ')'],
      ['auditorContext (delegation delegator)', auditorContext],
    ];
    const depositAmount = await readOptional((c) => c.depositAmount());
    rows.push(['deposit per bid', depositAmount === null
      ? 'n/a — legacy pre-escrow sale'
      : weiToTbnb(depositAmount) + ' (' + depositAmount + ' wei escrowed)']);
    if (depositAmount !== null) {
      const [totalSupply, issuerProceeds] = await Promise.all([
        readOptional((c) => c.totalSupply()), readOptional((c) => c.issuerProceeds()),
      ]);
      rows.push(['allocation token totalSupply (claimed so far)', totalSupply]);
      rows.push(['issuerProceeds (withdrawable)', issuerProceeds === null ? 'n/a' : weiToTbnb(issuerProceeds) + ' (' + issuerProceeds + ' wei)']);
    }
    const [maxBidders, revealCursor, allocateCursor] = await Promise.all([
      readOptional((c) => c.MAX_BIDDERS()), readOptional((c) => c.revealCursor()),
      readOptional((c) => c.allocateCursor()),
    ]);
    rows.push(['maxBidders / revealCursor / allocateCursor',
      maxBidders === null ? 'n/a — legacy pre-batch sale'
        : `${maxBidders} / ${revealCursor} / ${allocateCursor}`]);
    if (maxBidders !== null) {
      rows.push(['reveal progress', batchProgress(revealCursor, bidderCount, 10)]);
      rows.push(['allocate progress', batchProgress(allocateCursor, bidderCount, 5)]);
    }
    if (account) rows.push(['my allocation handle', await readWithFallback((c) => c.allocationOf(account))]);
    // Address changed mid-refresh: the reads above may mix two sales.
    // Discard them instead of gating/rendering the new address with the
    // old sale's phase.
    if ($('contract').value.trim().toLowerCase() !== addrAtStart.toLowerCase()) {
      invalidateSaleState('contract address changed during refresh');
      log('refresh discarded: contract address changed while reading; ' +
        'click Refresh for the new contract.');
      return;
    }
    if (!refreshGuard.isCurrent(refreshSeq)) {
      log('refresh discarded: a newer refresh superseded this read; ' +
        'stale state was not rendered or used for gating.');
      return;
    }
    $('state').querySelector('tbody').innerHTML =
      rows.map(([k, v]) => `<tr><th>${k}</th><td><code>${v}</code></td></tr>`).join('');
    salePhase = Number(phase);
    saleDeadline = deadline;
    saleTotalRevealed = Boolean(totalRevealed);
    saleStateContract = addrAtStart;
    applyGating();
    log('state refreshed: phase=' + PHASES[Number(phase)], 'bidderCount=' + bidderCount,
      'totalRevealed=' + totalRevealed);
  } catch (e) {
    // A superseded read failing late must not present as a current
    // error after the newer refresh already succeeded.
    if (refreshGuard.isCurrent(refreshSeq)) fail('refresh', e);
    else log('stale refresh failed and was discarded:', e?.message || e);
  }
}

async function connect() {
  try {
    if (!window.ethereum) throw new Error('no EIP-1193 wallet found (install MetaMask or similar)');
    await window.ethereum.request({ method: 'eth_requestAccounts' });
    try {
      await window.ethereum.request({
        method: 'wallet_switchEthereumChain', params: [{ chainId: CHAIN_HEX }],
      });
    } catch (e) {
      if (e.code !== 4902) throw e;
      await window.ethereum.request({
        method: 'wallet_addEthereumChain',
        params: [{
          chainId: CHAIN_HEX, chainName: 'BSC Testnet',
          nativeCurrency: { name: 'tBNB', symbol: 'tBNB', decimals: 18 },
          rpcUrls: [RPC], blockExplorerUrls: ['https://testnet.bscscan.com'],
        }],
      });
    }
    const provider = new ethers.BrowserProvider(window.ethereum);
    const net = await provider.getNetwork();
    if (Number(net.chainId) !== CHAIN_ID) throw new Error('wallet is on chain ' + net.chainId + ', need 97');
    signer = await provider.getSigner();
    account = await signer.getAddress();
    if (!walletListenersAttached) {
      walletListenersAttached = attachWalletChangeListeners(window.ethereum,
        (kind, payload) => {
          const reason = walletChangeReason(kind, payload,
            { account, chainHex: CHAIN_HEX });
          if (reason) invalidateWalletSession(reason);
        });
      if (!walletListenersAttached) {
        log('warning: wallet exposes no change events; if you switch ' +
          'account or chain in the wallet, reload this page before writing');
      }
    }
    $('account').textContent = account + ' (chain 97)';
    applyGating();
    log('connected', account);
    await refresh();
  } catch (e) { fail('connect', e); }
}

function requireSigner() {
  requireAccount('this action');
  return new ethers.Contract(contractAddr(), SEALEDCAP_ABI, signer);
}

// Snapshot the write session an async action is preparing for, and
// re-assert it after awaits (SDK load, encrypt, reads) before any
// signature/tx: a wallet account/chain switch or contract edit during
// preparation must abort the action, not let the captured signer send
// for the old account/contract (see session.mjs).
const writeSnapshot = () => ({ account, contract: contractAddr() });
const assertSnapshot = (snap, action) => assertWriteSessionUnchanged(
  snap, { account, contract: contractAddr() }, action);

// --- Zama relayer SDK integration point -------------------------------------
// Mirrors the proven Node live flow (scripts/live-flow.mjs, viem entry) using
// the SDK's ethers entry: createFhevmClient({ provider, chain: bscTestnet,
// options: { keyVerification: { chain: sepolia, client } } }) — key/CRS are
// verified against KMSGeneration on Sepolia because the host chain is not
// Ethereum. Loaded lazily so read-only state works even if the CDN/WASM fails.
// Retryable cache: a failed SDK/init/key load evicts itself so the next
// click retries instead of replaying a cached rejection until reload
// (see session.mjs createRetryableCachedLoader).
const fhevmLoader = createRetryableCachedLoader();
function loadFhevm() {
  return fhevmLoader.load(async () => {
    let sdk, chains;
    try {
      try {
        // Timeout-raced like ethers: a hanging primary CDN must reach
        // the jsDelivr fallback instead of stalling FHE actions forever.
        [sdk, chains] = await Promise.all([
          importWithTimeout((u) => import(u), '@fhevm/sdk/ethers', 15000),
          importWithTimeout((u) => import(u), '@fhevm/sdk/chains', 15000),
        ]);
      } catch (primaryErr) {
        // esm.sh (importmap) failed: retry the same pinned SDK version
        // from jsDelivr before giving up. Shape-checked so a wrong or
        // partial module never reaches the FHE client constructor.
        log('SDK primary CDN failed, trying jsDelivr fallback:', primaryErr?.message || primaryErr);
        [sdk, chains] = await Promise.all([
          importWithTimeout((u) => import(u),
            'https://cdn.jsdelivr.net/npm/@fhevm/sdk@0.14.9/ethers/+esm', 15000),
          importWithTimeout((u) => import(u),
            'https://cdn.jsdelivr.net/npm/@fhevm/sdk@0.14.9/chains/+esm', 15000),
        ]);
        if (typeof sdk?.createFhevmClient !== 'function' || !chains?.bscTestnet) {
          throw new Error('unexpected SDK module shape from jsDelivr fallback');
        }
        log('SDK loaded via jsDelivr fallback CDN');
      }
    } catch (e) {
      throw new Error('Zama relayer SDK failed to load from CDN (' +
        (e?.message || e) + '). FHE encrypt/decrypt is unavailable in this ' +
        'browser session; no plaintext fallback exists. Bundle @fhevm/sdk ' +
        'locally (see frontend/README.md) if the CDN build cannot run here.');
    }
    try {
      sdk.setFhevmRuntimeConfig({ singleThread: true });
      await sdk.initFhevmRuntime();
      const provider = signer
        ? signer.provider
        : rpcProvider(workingRpc || RPC);
      const fhevm = sdk.createFhevmClient({
        provider, chain: chains.bscTestnet,
        options: {
          keyVerification: {
            chain: chains.sepolia,
            client: new ethers.JsonRpcProvider(SEPOLIA_RPC, 11155111, { staticNetwork: true, batchMaxCount: 1 }),
          },
        },
      });
      log('fetching FHE key/CRS via relayer…');
      await fhevm.fetchFheEncryptionKeyBytes();
      log('FHE key fetched');
      return fhevm;
    } catch (e) {
      // Transient init/relayer failure: nothing was sent and the
      // failed load is evicted from the cache, so retrying the
      // action re-attempts instead of replaying this rejection.
      throw new Error('Zama FHE client failed to initialise (' +
        (e?.message || e) + '). Nothing was sent; check your ' +
        'connection and retry the action.');
    }
  });
}

async function bid() {
  try {
    requireAccount('placing a sealed bid');
    const snap = writeSnapshot();
    const c = requireSigner();
    const price = parseUint64($('price').value, 'price');
    const desired = parseUint64($('desired').value, 'desired');
    if (desired <= 0n) throw new Error('desired > 0 required');
    // Preflight submitBid's readable requires BEFORE the irreversible
    // confirm and the ~1-minute SDK load/encryption: the button is
    // gated on the CACHED phase/deadline and enabled for ANY account,
    // so the issuer, a sale closed/expired since Refresh, or a full
    // sale (bidderCount == MAX_BIDDERS) otherwise confirmed, encrypted,
    // then sent a tx that could only revert ("issuer cannot bid" /
    // "closed" / "sale full") and burn gas. "first bid is final"
    // cannot be preflighted (bids[] is private, no getter) and the
    // deposit amount is read fresh below. Same pattern as the
    // claimReveal/closeBidding preflights.
    const [phase, deadline, issuer, bidderCount, maxBidders] =
      await Promise.all([
        readWithFallback((rc) => rc.phase()),
        readWithFallback((rc) => rc.biddingDeadline()),
        readWithFallback((rc) => rc.issuer()),
        readWithFallback((rc) => rc.bidderCount()),
        readOptional((rc) => rc.MAX_BIDDERS()),
      ]);
    assertSnapshot(snap, 'sealed bid');
    if (Number(phase) !== 0)
      throw new Error('bidding is not open (phase=' + phase +
        '); sealed bids are only accepted in the Bidding phase ' +
        '— nothing was sent');
    if (BigInt(Math.floor(Date.now() / 1000)) >= BigInt(deadline))
      throw new Error('bidding deadline has passed ' +
        '(biddingDeadline=' + deadline + '); submitBid would ' +
        'revert "closed" — nothing was sent');
    if (issuer.toLowerCase() === snap.account.toLowerCase())
      throw new Error('the connected account is the issuer (' +
        issuer + '); the issuer cannot bid on its own sale ' +
        '— nothing was sent');
    if (maxBidders !== null && BigInt(bidderCount) >= BigInt(maxBidders))
      throw new Error('sale is full (bidderCount=' + bidderCount +
        ' of MAX_BIDDERS=' + maxBidders + '); submitBid would ' +
        'revert "sale full" — nothing was sent');
    confirmIrreversible(
      'Submit this sealed bid?\n\n' +
      'Price ' + price + ', desired ' + desired + ' (encrypted in your browser).\n' +
      'Your FIRST bid is final: one bid per address, no edits, no withdrawal. ' +
      'The sale deposit is escrowed with the bid. After close, only the ' +
      'aggregate totalRaw becomes public; your individual bid stays sealed.');
    const bidT0 = Date.now();
    let bidStep = 1;
    const showProgress = () => {
      const pr = bidProgress(bidStep, (Date.now() - bidT0) / 1000);
      const bar = $('bid-progress'), lab = $('bid-progress-label');
      if (bar) { bar.hidden = false; bar.value = pr.pct; }
      if (lab) lab.textContent = pr.label + ' — first SDK/key load can take ~1 minute; nothing is sent until step 3.';
    };
    showProgress();
    const bidTimer = setInterval(showProgress, 1000);
    try {
    log('step 1/4: loading FHE SDK + encryption key (first time can take ~1 minute; nothing is sent yet)…');
    const fhevm = await loadFhevm();
    assertSnapshot(snap, 'sealed bid');
    bidStep = 2; showProgress();
    const sale = snap.contract;
    log('step 2/4: encrypting price/desired in browser (ciphertext only leaves this page)…');
    const ep = await fhevm.encryptValue({
      value: { type: 'uint64', value: price }, contractAddress: sale, userAddress: snap.account,
    });
    const ed = await fhevm.encryptValue({
      value: { type: 'uint64', value: desired }, contractAddress: sale, userAddress: snap.account,
    });
    assertSnapshot(snap, 'sealed bid');
    bidStep = 3; showProgress();
    const depositAmount = (await readOptional((rc) => rc.depositAmount())) ?? 0n;
    assertSnapshot(snap, 'sealed bid');
    // Re-preflight after the encrypt gap: SDK load + encryption can
    // take ~1 minute, so a deadline that was open at confirm time can
    // pass (or the sale close/fill from other bids) while encrypting;
    // submitting then only reverts ("closed" / "sale full") and burns
    // gas + escrows nothing. Fresh phase/deadline/count check right
    // before the tx, aborting with nothing sent.
    const [phase2, deadline2, bidderCount2, maxBidders2] =
      await Promise.all([
        readWithFallback((rc) => rc.phase()),
        readWithFallback((rc) => rc.biddingDeadline()),
        readWithFallback((rc) => rc.bidderCount()),
        readOptional((rc) => rc.MAX_BIDDERS()),
      ]);
    assertSnapshot(snap, 'sealed bid');
    if (Number(phase2) !== 0 ||
        BigInt(Math.floor(Date.now() / 1000)) >= BigInt(deadline2))
      throw new Error('bidding closed while encrypting (phase=' + phase2 +
        ', biddingDeadline=' + deadline2 + '); submitBid would revert ' +
        '"closed" — nothing was sent');
    if (maxBidders2 !== null && BigInt(bidderCount2) >= BigInt(maxBidders2))
      throw new Error('sale filled while encrypting (bidderCount=' +
        bidderCount2 + ' of MAX_BIDDERS=' + maxBidders2 +
        '); submitBid would revert "sale full" — nothing was sent');
    log('step 3/4: submitting sealed bid tx, escrow deposit', weiToTbnb(depositAmount), '(' + depositAmount.toString() + ' wei)…');
    const tx = await c.submitBid(ep.encryptedValue, ep.inputProof, ed.encryptedValue, ed.inputProof,
      { value: depositAmount });
    log('tx', tx.hash, 'waiting…');
    const r = await tx.wait();
    bidStep = 4; showProgress();
    log('step 4/4: bid confirmed, gasUsed=' + r.gasUsed + ' — your price/desired stay sealed; decrypt your allocation after allocation runs.');
    await refresh();
    } finally { clearInterval(bidTimer); }
  } catch (e) { fail('bid', e); }
}

async function closeBidding() {
  try {
    const snap = writeSnapshot();
    const c = requireSigner();
    // Preflight the contract's only require before sending: the
    // button is gated on the CACHED phase/deadline, so a sale already
    // closed from another tab/device (phase moved past Bidding) or a
    // deadline not yet reached on chain otherwise sent a tx that
    // could only revert ("early") and burn gas. closeBidding is
    // permissionless, so there is no issuer check to preflight.
    // Same pattern as the claimRefund/claimReveal preflights.
    const [phase, deadline] = await Promise.all([
      readWithFallback((rc) => rc.phase()),
      readWithFallback((rc) => rc.biddingDeadline()),
    ]);
    assertSnapshot(snap, 'closeBidding');
    if (Number(phase) !== 0)
      throw new Error('bidding is already closed (phase=' + phase +
        '); closeBidding only runs from the Bidding phase ' +
        '— nothing was sent');
    if (BigInt(Math.floor(Date.now() / 1000)) < BigInt(deadline))
      throw new Error('bidding deadline not reached yet ' +
        '(biddingDeadline=' + deadline + '); closeBidding would ' +
        'revert "early" — nothing was sent');
    log('sending closeBidding…');
    const tx = await c.closeBidding();
    log('tx', tx.hash, 'waiting…');
    const r = await tx.wait();
    log('closeBidding confirmed, gasUsed=' + r.gasUsed);
    await refresh();
  } catch (e) { fail('closeBidding', e); }
}

async function allocate() {
  try {
    const snap = writeSnapshot();
    const c = requireSigner();
    // Preflight the contract's only require before the public-decrypt
    // round-trip: the button is gated on the CACHED phase/totalRevealed,
    // so a sale already allocated (or cancelled) from another
    // tab/device, or whose total was never revealed, otherwise paid a
    // relayer decrypt first and then sent a tx that could only revert
    // ("reveal first") and burn gas. Same pattern as the claim
    // preflight.
    const [phase0, revealed0] = await Promise.all([
      readWithFallback((rc) => rc.phase()),
      readWithFallback((rc) => rc.totalRevealed()),
    ]);
    assertSnapshot(snap, 'allocate');
    if (Number(phase0) !== 1)
      throw new Error('sale is not in the Closed phase (phase=' + phase0 +
        '); allocate only runs after closeBidding and before ' +
        'allocation completes — nothing was sent');
    if (!revealed0)
      throw new Error('totalRaw was not revealed yet; run revealTotal ' +
        'first, then allocate — nothing was sent');
    const handle = await readWithFallback((c) => c.totalRaw());
    const fhevm = await loadFhevm();
    log('public-decrypting aggregate totalRaw only (individual bids stay sealed)…');
    const res = await fhevm.decryptPublicValuesWithSignatures({ encryptedValues: [handle] });
    const totalPlain = res.clearValues[0].value;
    const proof = res.checkSignaturesArgs.decryptionProof;
    // Re-preflight after the decrypt gap: SDK load + relayer decrypt
    // can take ~1 minute on first use, so another tab/device can
    // finish allocation (phase -> Allocated) or cancel the sale
    // while decrypting; the first batch tx would then only revert
    // and burn gas. Same post-gap re-check bid() does after
    // encryption. (totalRaw is already public once revealed, so
    // showing it is harmless -- but only after this check, so the
    // "sending" log never precedes an abort.)
    const [phase1, revealed1] = await Promise.all([
      readWithFallback((rc) => rc.phase()),
      readWithFallback((rc) => rc.totalRevealed()),
    ]);
    assertSnapshot(snap, 'allocate');
    if (Number(phase1) !== 1 || !revealed1)
      throw new Error('sale left the Closed/revealed state while ' +
        'decrypting (phase=' + phase1 + ', totalRevealed=' + revealed1 +
        '); allocate would revert — nothing was sent');
    $('totalPlain').textContent = 'Public total (totalRaw) = ' + totalPlain;
    log('totalRaw =', totalPlain.toString(), '— sending allocate batches with KMS proof…');
    let prevCursor = await readOptional((rc) => rc.allocateCursor());
    let allocateDone = false;
    for (let i = 0; i < 40; i++) {
      assertSnapshot(snap, 'allocate');
      // Re-check phase before EVERY batch, not just before the
      // loop: between batches (tx.wait + cursor reads) another
      // tab/device can send the final batch, moving phase to
      // Allocated; the next allocate() would then only revert
      // ("reveal first") and burn gas. Completion by another tab
      // is success, not an error -- stop and refresh.
      const phaseBefore = await readWithFallback((rc) => rc.phase());
      assertSnapshot(snap, 'allocate');
      if (Number(phaseBefore) === 2) {
        log('allocation already completed (phase=Allocated, possibly ' +
          'from another tab/device); no further batch was sent');
        allocateDone = true;
        break;
      }
      if (Number(phaseBefore) !== 1)
        throw new Error('sale left the Closed phase between allocate ' +
          'batches (phase=' + phaseBefore + '); no further batch ' +
          'was sent');
      const tx = await c.allocate(totalPlain, proof);
      const r = await tx.wait();
      const cursor = await readOptional((rc) => rc.allocateCursor());
      const phase = await readWithFallback((rc) => rc.phase());
      log(`allocate batch ${i + 1} confirmed, gasUsed=${r.gasUsed}` +
        (cursor === null ? ' (legacy sale)' : `, allocateCursor=${cursor}`));
      if (Number(phase) === 2 || cursor === null) { allocateDone = true; break; } // Allocated / legacy
      assertBatchCursorAdvanced(prevCursor, cursor, false, 'allocate');
      prevCursor = cursor;
    }
    if (!allocateDone) throw new Error('allocate incomplete after 40 batches ' +
      '(cursor=' + prevCursor + '); the sale is not fully allocated yet — ' +
      'click Refresh, then Allocate again to continue');
    await refresh();
  } catch (e) { fail('allocate', e); }
}

// User-decrypt one handle the connected account is ACL-granted on (own
// allocation, or aggregate for the issuer). Legacy permit, 1 day, signed by
// the wallet via EIP-712 — the plaintext never leaves this browser.
async function decryptHandle(handle, label, outEl, delegatorAddress = null) {
  const snap = writeSnapshot();
  const c = requireSigner();
  const fhevm = await loadFhevm();
  assertSnapshot(snap, 'decryption permit');
  const transportKeyPair = await fhevm.generateTransportKeyPair();
  // generateTransportKeyPair is another await gap: an account/chain
  // switch during it cleared signer/account, yet the permit below
  // would still be signed through the (now null or replaced) global
  // signer for snap.account. Re-assert after the gap and inside the
  // signing adapter itself, so no permit signature is ever requested
  // for a session that no longer exists.
  assertSnapshot(snap, 'decryption permit');
  const signedPermit = await fhevm.signLegacyDecryptionPermit({
    contractAddresses: [snap.contract],
    startTimestamp: Math.floor(Date.now() / 1000) - 60,
    durationSeconds: 86400,
    signerAddress: snap.account,
    signer: {
      // SDK NativeSigner takes one typed-data object (viem shape); adapt to
      // ethers v6 signTypedData(domain, types, value), dropping EIP712Domain.
      signTypedData: ({ domain, types, message }) => {
        assertSnapshot(snap, 'decryption permit');
        const { EIP712Domain, ...rest } = types;
        return signer.signTypedData(domain, rest, message);
      },
    },
    transportKeyPair,
    ...(delegatorAddress ? { delegatorAddress } : {}),
  });
  // The wallet prompt is a third gap: if the session was cleared
  // while the permit was being signed, do not decrypt/show plaintext
  // under the old session.
  assertSnapshot(snap, 'decryption permit');
  log('decrypting', label, 'via relayer…');
  const clear = await fhevm.decryptValue({
    encryptedValue: handle, contractAddress: snap.contract, transportKeyPair, signedPermit,
  });
  // The relayer decrypt is a fourth await gap: a wallet/contract
  // switch during it cleared the session, yet the plaintext was
  // still rendered into the page (and log) under the new session.
  // Re-assert before showing anything decrypted.
  assertSnapshot(snap, 'decryption permit');
  outEl.textContent = label + ' = ' + clear.value.toString();
  log(label, '=', clear.value.toString());
  return c;
}

$('refresh').onclick = refresh;
$('contract').addEventListener('input', () => {
  if (saleStateContract &&
      $('contract').value.trim().toLowerCase() !==
        saleStateContract.toLowerCase()) {
    invalidateSaleState('contract address edited');
  }
});
$('connect').onclick = connect;
$('bid').onclick = bid;
$('close').onclick = closeBidding;
// Batched reveal/allocate (new sales): repeat the same call until the
// cursor completes. Legacy sales have no cursor getters: one call, as before.
async function revealBatched() {
  try {
    const snap = writeSnapshot();
    const c = requireSigner();
    // Preflight the contract's only require before sending: the
    // button is gated on the CACHED phase/totalRevealed, so a sale
    // already revealed (or allocated/cancelled) from another
    // tab/device, or not yet closed, otherwise sent a tx that could
    // only revert ("phase") and burn gas. Same pattern as the
    // allocate preflight (its mirror image).
    const [phase0, revealed0] = await Promise.all([
      readWithFallback((rc) => rc.phase()),
      readWithFallback((rc) => rc.totalRevealed()),
    ]);
    assertSnapshot(snap, 'revealTotal');
    if (Number(phase0) !== 1)
      throw new Error('sale is not in the Closed phase (phase=' + phase0 +
        '); revealTotal only runs after closeBidding and before ' +
        'allocation — nothing was sent');
    if (revealed0)
      throw new Error('total was already revealed; run allocate next ' +
        '— nothing was sent');
    let prevCursor = await readOptional((rc) => rc.revealCursor());
    let revealDone = false;
    for (let i = 0; i < 40; i++) {
      assertSnapshot(snap, 'revealTotal');
      // Re-check before EVERY batch, not just before the loop:
      // between batches another tab/device can send the final
      // reveal batch (totalRevealed=true) or cancel the sale
      // (phase=Cancelled); the next revealTotal() would then only
      // revert ("phase") and burn gas. Already-revealed/cancelled
      // is a terminal state to report via Refresh, not a tx.
      const [phaseBefore, revealedBefore] = await Promise.all([
        readWithFallback((rc) => rc.phase()),
        readWithFallback((rc) => rc.totalRevealed()),
      ]);
      assertSnapshot(snap, 'revealTotal');
      if (revealedBefore || Number(phaseBefore) === 3) {
        log('total already revealed or sale cancelled (phase=' +
          phaseBefore + ', totalRevealed=' + revealedBefore +
          ', possibly from another tab/device); no further ' +
          'batch was sent');
        revealDone = true;
        break;
      }
      if (Number(phaseBefore) !== 1)
        throw new Error('sale left the Closed phase between reveal ' +
          'batches (phase=' + phaseBefore + '); no further batch ' +
          'was sent');
      const tx = await c.revealTotal();
      const r = await tx.wait();
      const cursor = await readOptional((rc) => rc.revealCursor());
      const done = await readWithFallback((rc) => rc.totalRevealed());
      const phase = await readWithFallback((rc) => rc.phase());
      log(`revealTotal batch ${i + 1} confirmed, gasUsed=${r.gasUsed}` +
        (cursor === null ? ' (legacy sale)' : `, revealCursor=${cursor}`));
      if (done || Number(phase) === 3 || cursor === null) { revealDone = true; break; } // revealed / cancelled / legacy
      assertBatchCursorAdvanced(prevCursor, cursor, false, 'revealTotal');
      prevCursor = cursor;
    }
    if (!revealDone) throw new Error('revealTotal incomplete after 40 batches ' +
      '(cursor=' + prevCursor + '); the total is not fully revealed yet — ' +
      'click Refresh, then Reveal again to continue');
    await refresh();
  } catch (e) { fail('revealTotal', e); }
}
$('reveal').onclick = revealBatched;
$('allocate').onclick = allocate;
// The three decrypt entry points snapshot BEFORE their pre-reads:
// decryptHandle snapshots only when called, so an account/contract
// switch during the reads below paired the OLD account's handle (or
// issuer/expiry guard verdict) with a permit signed by the NEW
// account -- the guard's purpose defeated, signature requested, then
// the relayer rejects -- and agg's post-read account.toLowerCase()
// crashed outright when the switch cleared the session to null.
$('myAlloc').onclick = async () => {
  try {
    if (!account) throw new Error('connect wallet first');
    const snap = writeSnapshot();
    const handle = await readWithFallback((c) => c.allocationOf(snap.account));
    assertSnapshot(snap, 'decryption permit');
    await decryptHandle(handle, 'my allocation', $('myAllocOut'));
  } catch (e) { fail('decrypt my allocation', e); }
};
$('agg').onclick = async () => {
  try {
    if (!account) throw new Error('connect wallet first');
    const snap = writeSnapshot();
    const issuer = await readWithFallback((c) => c.issuer());
    assertSnapshot(snap, 'decryption permit');
    if (issuer.toLowerCase() !== snap.account.toLowerCase())
      throw new Error('connected account is not the issuer (' + issuer + '); aggregate is issuer-only by ACL');
    const handle = await readWithFallback((c) => c.aggregate());
    assertSnapshot(snap, 'decryption permit');
    await decryptHandle(handle, 'aggregate (issuer view)', $('aggOut'));
  } catch (e) { fail('decrypt aggregate', e); }
};

// --- Auditor delegation panel ------------------------------------------------
// Issuer grants/revokes a time-boxed delegated-decryption right (post-close
// only, enforced on chain). The auditor then decrypts a bidder's allocation
// with a permit naming the per-sale auditorContext as delegator — the same
// flow proven live on BSC testnet (evidence/delegation-live-20261223.md).
const auditorAddr = () => {
  const a = $('auditor').value.trim();
  if (!ethers.isAddress(a)) throw new Error('invalid auditor address: ' + a);
  return assertNonZeroAddress(a, 'auditor address');
};
async function delegationStatus() {
  const auditor = auditorAddr();
  // Snapshot what this read is FOR: the status buttons are not
  // single-flight locked and readWithFallback re-reads the contract
  // field per RPC attempt, so editing the contract/auditor field
  // mid-read (or during the delegate/revoke tx wait before this
  // re-read) rendered one sale's expiry under another sale/auditor
  // with no sign anything was stale. Refresh discards such reads;
  // these two status panels missed that guard. Discard, never render mixed.
  const contractAtStart = contractAddr();
  const [expiry, aclExpiry, context] = await readWithFallback((c) => Promise.all([
    c.auditorExpiry(auditor), c.auditorDelegationExpiry(auditor), c.auditorContext(),
  ]));
  if ($('contract').value.trim().toLowerCase() !== contractAtStart.toLowerCase() ||
      $('auditor').value.trim().toLowerCase() !== auditor.toLowerCase()) {
    log('delegation status discarded: contract/auditor changed while ' +
      'reading; click Delegation status again for the current fields.');
    return null;
  }
  const now = Math.floor(Date.now() / 1000);
  const active = Number(expiry) > now;
  $('delegOut').textContent =
    `auditor ${auditor}: expiry=${expiry} (${Number(expiry) ? (isoFromUnixSeconds(expiry) ?? 'unknown date') : 'none'}), ` +
    `ACL expiry=${aclExpiry}, active=${active}, delegator(context)=${context}`;
  log('delegation status: active=' + active, 'expiry=' + expiry);
  return { auditor, expiry, active, context };
}
$('delegStatus').onclick = async () => {
  try { await delegationStatus(); } catch (e) { fail('delegation status', e); }
};
$('delegate').onclick = async () => {
  try {
    requireAccount('delegating auditor access');
    const snap = writeSnapshot();
    const c = requireSigner();
    const auditor = auditorAddr();
    const hours = parseDelegationHours($('delegHours').value);
    const [issuer, context, phase] = await readWithFallback((rc) =>
      Promise.all([rc.issuer(), rc.auditorContext(), rc.phase()]));
    assertSnapshot(snap, 'delegateAuditor');
    if (issuer.toLowerCase() !== account.toLowerCase())
      throw new Error('only the issuer (' + issuer + ') can delegate; connected account is ' + account);
    // Preflight the phase revert too: the button is gated on the
    // CACHED phase, so editing the contract-address field to a
    // still-bidding sale after Refresh otherwise passed the issuer /
    // self-delegation checks, showed the irreversible-grant confirm,
    // and sent a tx that could only revert ("bidding still open")
    // and burn gas. Same pattern as the claim/close preflights.
    if (Number(phase) === 0)
      throw new Error('bidding is still open on this sale (phase=0); ' +
        'auditor delegation only opens after closeBidding, by design ' +
        '— nothing was sent');
    // Preflight the contract's self-delegation reverts before the
    // confirm dialog, so a doomed grant never reaches a transaction.
    for (const [addr, why] of [[issuer, 'the issuer'],
        [contractAddr(), 'the sale contract itself'],
        [context, 'the auditorContext']]) {
      if (auditor.toLowerCase() === addr.toLowerCase())
        throw new Error('auditor must not be ' + why + ' (' + addr +
          '); the contract reverts on self-delegation — nothing was sent');
    }
    confirmIrreversible(
      'Grant auditor ' + auditor + ' delegated decryption for ' + hours + 'h?\n\n' +
      'While granted, that address can decrypt EVERY bidder\'s ' +
      'price/desired/raw/allocation for this sale. Only grant to an auditor ' +
      'you trust — never to an address you control to read bids yourself.');
    const expiry = Math.floor(Date.now() / 1000) + Math.round(hours * 3600);
    log('delegateAuditor', auditor, 'expiry', expiry, '…');
    const tx = await c.delegateAuditor(auditor, expiry);
    log('tx', tx.hash, 'waiting…');
    const r = await tx.wait();
    log('delegateAuditor confirmed, gasUsed=' + r.gasUsed);
    await delegationStatus();
  } catch (e) { fail('delegateAuditor', e); }
};
$('revoke').onclick = async () => {
  try {
    requireAccount('revoking auditor access');
    const snap = writeSnapshot();
    const c = requireSigner();
    const auditor = auditorAddr();
    // Preflight the contract's two reverts before sending: the button
    // is enabled for any connected account once bidding closes, so a
    // non-issuer click -- or revoking an address that was never
    // granted / already revoked (e.g. a typo'd auditor address, which
    // would leave the real auditor still able to decrypt) -- otherwise
    // sent a tx that could only revert ("only issuer" /
    // "not delegated") and burn gas. Same pattern as the delegate /
    // withdrawProceeds issuer checks. An expired-but-nonzero expiry
    // still revokes on chain, so only expiry == 0 is refused here.
    const [issuer, expiry] = await readWithFallback((rc) =>
      Promise.all([rc.issuer(), rc.auditorExpiry(auditor)]));
    assertSnapshot(snap, 'revokeAuditor');
    if (issuer.toLowerCase() !== snap.account.toLowerCase())
      throw new Error('only the issuer (' + issuer + ') can revoke ' +
        'auditor access; connected account is ' + snap.account +
        ' — nothing was sent');
    if (expiry === 0n)
      throw new Error('auditor ' + auditor + ' has no delegation to ' +
        'revoke (never granted or already revoked); check the ' +
        'address — nothing was sent');
    log('revokeAuditor', auditor, '…');
    const tx = await c.revokeAuditor(auditor);
    log('tx', tx.hash, 'waiting…');
    const r = await tx.wait();
    log('revokeAuditor confirmed, gasUsed=' + r.gasUsed);
    await delegationStatus();
  } catch (e) { fail('revokeAuditor', e); }
};
$('auditorDecrypt').onclick = async () => {
  try {
    if (!account) throw new Error('connect the auditor wallet first');
    const snap = writeSnapshot();
    const bidder = $('auditBidder').value.trim();
    if (!ethers.isAddress(bidder)) throw new Error('invalid bidder address: ' + bidder);
    assertNonZeroAddress(bidder, 'bidder address');
    const [handle, context, expiry] = await readWithFallback((c) => Promise.all([
      c.allocationOf(bidder), c.auditorContext(), c.auditorExpiry(snap.account),
    ]));
    assertSnapshot(snap, 'decryption permit');
    // Never ask for a permit signature when no live grant exists:
    // the relayer would only reject it after the user signs.
    if (!(Number(expiry) > Math.floor(Date.now() / 1000)))
      throw new Error('no active auditor delegation for ' + snap.account +
        ' (expiry=' + expiry + '); ask the issuer to grant one first — ' +
        'no signature was requested');
    log('auditor delegated-decrypt of allocation for', bidder,
      '(my delegation expiry=' + expiry + ', delegator=' + context + ')…');
    await decryptHandle(handle, 'audited allocation of ' + bidder, $('auditOut'), context);
  } catch (e) { fail('auditor decrypt', e); }
};

log('ethers loaded from', ethersCdnUrl);
window.__sealedcapAppLoaded = true;
const cdnBanner = $('cdn-fallback');
if (cdnBanner) cdnBanner.hidden = true;
applyGating();
// Re-evaluate deadline gating every second: without this, Bid stayed
// enabled (and closeBidding disabled) after the deadline passed on an
// already-open page until a manual Refresh.
setInterval(applyGating, 1000);
refresh();

// --- Escrow / claim panel ----------------------------------------------------
// Minimal economic loop (not production settlement): bid escrows exactly
// depositAmount wei. Cancelled => claimRefund. Allocated => claim mints the
// allocation into the token ledger; deposit goes to issuer proceeds if
// allocation > 0, else back to the bidder. Claiming is voluntary and is the
// ONLY step that makes the claimer's OWN allocation publicly decryptable
// (requestClaimReveal) — price/desired/raw and non-claimers stay sealed.
async function escrowStatus() {
  // Same stale-render guard as delegationStatus/refresh: snapshot the
  // contract + account this read is for. Without it, editing the
  // contract field (or switching wallet account) between the two read
  // batches spliced sale A's deposit/proceeds with sale B's (or the
  // new account's) balance/claimed flags into one line presented as
  // a single sale's escrow state.
  const contractAtStart = contractAddr();
  const accountAtStart = account;
  const stale = () =>
    $('contract').value.trim().toLowerCase() !== contractAtStart.toLowerCase() ||
    account !== accountAtStart;
  const [depositAmount, totalSupply, issuerProceeds] = await Promise.all([
    readOptional((c) => c.depositAmount()),
    readOptional((c) => c.totalSupply()),
    readOptional((c) => c.issuerProceeds()),
  ]);
  if (stale()) {
    log('escrow status discarded: contract/account changed while ' +
      'reading; click Escrow status again for the current sale.');
    return;
  }
  if (depositAmount === null) {
    $('escrowOut').textContent = 'legacy pre-escrow sale: no deposit/claim functions on this contract';
    return;
  }
  let mine = '';
  if (accountAtStart) {
    const [bal, claimed, refundClaimed, revealReq] = await Promise.all([
      readOptional((c) => c.balanceOf(accountAtStart)),
      readOptional((c) => c.claimed(accountAtStart)),
      readOptional((c) => c.refundClaimed(accountAtStart)),
      readOptional((c) => c.claimRevealRequested(accountAtStart)),
    ]);
    if (stale()) {
      log('escrow status discarded: contract/account changed while ' +
        'reading; click Escrow status again for the current sale.');
      return;
    }
    mine = ` | mine: tokenBalance=${bal}, claimed=${claimed}, refundClaimed=${refundClaimed}, claimRevealRequested=${revealReq}`;
  }
  $('escrowOut').textContent =
    `depositAmount=${depositAmount} wei, totalSupply=${totalSupply}, issuerProceeds=${issuerProceeds} wei` + mine;
  log('escrow status refreshed');
}
$('escrowStatus').onclick = async () => {
  try { await escrowStatus(); } catch (e) { fail('escrow status', e); }
};
$('claimReveal').onclick = async () => {
  try {
    requireAccount('requestClaimReveal');
    const snap = writeSnapshot();
    const c = requireSigner();
    // Preflight the contract's readable reverts BEFORE the irreversible
    // confirm dialog: a reveal already requested (or a claim already
    // made) from another tab/device, a phase that moved since Refresh,
    // or a legacy pre-escrow sale otherwise scared the user with an
    // IRREVERSIBLE warning and then sent a tx that could only revert
    // ("reveal already requested" / "already claimed" /
    // "not allocated") and burn gas. Same pattern as the
    // claimRefund/withdrawProceeds preflights. (bids[] is private, so
    // "not a bidder" cannot be preflighted.)
    const [phase, alreadyClaimed, revealRequested] = await Promise.all([
      readWithFallback((rc) => rc.phase()),
      readOptional((rc) => rc.claimed(snap.account)),
      readOptional((rc) => rc.claimRevealRequested(snap.account)),
    ]);
    assertSnapshot(snap, 'requestClaimReveal');
    if (Number(phase) !== 2)
      throw new Error('sale is not allocated yet (phase=' + phase +
        '); requestClaimReveal only opens after allocation ' +
        '— nothing was sent');
    if (alreadyClaimed === null || revealRequested === null)
      throw new Error('legacy pre-escrow sale: no claim functions on ' +
        'this contract — nothing was sent');
    if (alreadyClaimed)
      throw new Error('allocation already claimed by ' + snap.account +
        ' (claimed=true); there is nothing left to reveal ' +
        '— nothing was sent');
    if (revealRequested)
      throw new Error('your allocation reveal was already requested ' +
        '(claimRevealRequested=true); it is already publicly ' +
        'decryptable, so go straight to Claim — nothing was sent');
    confirmIrreversible(
      'Reveal YOUR OWN allocation publicly?\n\n' +
      'requestClaimReveal makes only your allocation publicly decryptable, ' +
      'IRREVERSIBLY — anyone will be able to read it forever. Your ' +
      'price/desired/raw and other bidders stay sealed. This is required ' +
      'before claim can mint your allocation.');
    assertSnapshot(snap, 'requestClaimReveal');
    log('requestClaimReveal: this makes ONLY my own allocation publicly decryptable, irreversibly…');
    const tx = await c.requestClaimReveal();
    log('tx', tx.hash, 'waiting…');
    const r = await tx.wait();
    log('requestClaimReveal confirmed, gasUsed=' + r.gasUsed);
    await escrowStatus();
  } catch (e) { fail('requestClaimReveal', e); }
};
$('claim').onclick = async () => {
  try {
    requireAccount('claiming your allocation');
    const snap = writeSnapshot();
    const c = requireSigner();
    // Preflight claim's readable reverts BEFORE the public-decrypt
    // round-trip: the button is gated on the CACHED phase, so a
    // claim already made from another tab/device, a phase that
    // moved since Refresh, a reveal not yet requested (the handle
    // is not publicly decryptable, so the relayer call itself
    // fails opaquely), or a legacy pre-escrow sale otherwise
    // decrypted first and then sent a tx that could only revert
    // ("already claimed" / "not allocated" / "reveal first") and
    // burn gas. Same pattern as the claimReveal/claimRefund
    // preflights. (bids[] is private, so "not a bidder" cannot be
    // preflighted.)
    const [phase, alreadyClaimed, revealRequested] = await Promise.all([
      readWithFallback((rc) => rc.phase()),
      readOptional((rc) => rc.claimed(snap.account)),
      readOptional((rc) => rc.claimRevealRequested(snap.account)),
    ]);
    assertSnapshot(snap, 'claim');
    if (Number(phase) !== 2)
      throw new Error('sale is not allocated yet (phase=' + phase +
        '); claim only opens after allocation — nothing was sent');
    if (alreadyClaimed === null || revealRequested === null)
      throw new Error('legacy pre-escrow sale: no claim functions on ' +
        'this contract — nothing was sent');
    if (alreadyClaimed)
      throw new Error('allocation already claimed by ' + snap.account +
        ' (claimed=true); a second claim would only revert ' +
        '— nothing was sent');
    if (!revealRequested)
      throw new Error('your allocation reveal was not requested yet ' +
        '(claimRevealRequested=false); click requestClaimReveal ' +
        'first, then claim — nothing was sent');
    const handle = await readWithFallback((rc) => rc.allocationOf(snap.account));
    const fhevm = await loadFhevm();
    assertSnapshot(snap, 'claim');
    log('public-decrypting MY allocation only (voluntarily revealed by requestClaimReveal)…');
    const res = await fhevm.decryptPublicValuesWithSignatures({ encryptedValues: [handle] });
    const allocationPlain = res.clearValues[0].value;
    const proof = res.checkSignaturesArgs.decryptionProof;
    // Re-preflight after the decrypt gap (same gap allocate/bid
    // re-check): SDK load + relayer decrypt can take ~1 minute, so
    // the same account can claim from another tab/device meanwhile;
    // sending then only reverts ("already claimed") and burns gas.
    const [phase1, claimed1] = await Promise.all([
      readWithFallback((rc) => rc.phase()),
      readOptional((rc) => rc.claimed(snap.account)),
    ]);
    assertSnapshot(snap, 'claim');
    if (Number(phase1) !== 2 || claimed1 !== false)
      throw new Error('claim state changed while decrypting ' +
        '(phase=' + phase1 + ', claimed=' + claimed1 +
        '); claim would revert — nothing was sent');
    log('my allocation =', allocationPlain.toString(), '— sending claim with KMS proof…');
    const tx = await c.claim(allocationPlain, proof);
    log('tx', tx.hash, 'waiting…');
    const r = await tx.wait();
    log('claim confirmed, gasUsed=' + r.gasUsed);
    await escrowStatus();
    await refresh();
  } catch (e) { fail('claim', e); }
};
$('claimRefund').onclick = async () => {
  try {
    requireAccount('claiming a refund');
    const snap = writeSnapshot();
    const c = requireSigner();
    // Preflight the contract's readable reverts before sending: the
    // button is gated on the CACHED phase, so a refund already
    // claimed from another tab/device (refundClaimed=true), a phase
    // that moved since Refresh, or a legacy pre-escrow sale with no
    // claimRefund at all otherwise sent a tx that could only revert
    // ("already refunded" / "not cancelled") and burn gas. Same
    // pattern as the withdrawProceeds/revokeAuditor preflights.
    // (bids[] is private, so "not a bidder" cannot be preflighted.)
    const [phase, alreadyRefunded] = await Promise.all([
      readWithFallback((rc) => rc.phase()),
      readOptional((rc) => rc.refundClaimed(snap.account)),
    ]);
    assertSnapshot(snap, 'claimRefund');
    if (Number(phase) !== 3)
      throw new Error('sale is not cancelled (phase=' + phase +
        '); claimRefund only opens on a cancelled sale ' +
        '— nothing was sent');
    if (alreadyRefunded === null)
      throw new Error('legacy pre-escrow sale: no refundClaimed on ' +
        'this contract — nothing was sent');
    if (alreadyRefunded)
      throw new Error('deposit already refunded to ' + snap.account +
        ' (refundClaimed=true); a second claimRefund would only ' +
        'revert — nothing was sent');
    log('claimRefund (cancelled sale, full deposit back)…');
    const tx = await c.claimRefund();
    log('tx', tx.hash, 'waiting…');
    const r = await tx.wait();
    log('claimRefund confirmed, gasUsed=' + r.gasUsed);
    await escrowStatus();
  } catch (e) { fail('claimRefund', e); }
};
$('withdrawProceeds').onclick = async () => {
  try {
    requireAccount('withdrawing issuer proceeds');
    const snap = writeSnapshot();
    const c = requireSigner();
    // Preflight the contract's two reverts before sending: the button
    // is enabled for any connected account, so a non-issuer click (or
    // an issuer click with zero accrued proceeds / on a legacy
    // pre-escrow sale) otherwise sent a tx that could only revert
    // ("only issuer" / "no proceeds") and burn gas. Same pattern as
    // the delegate/aggregate issuer checks above.
    const [issuer, proceeds] = await Promise.all([
      readWithFallback((rc) => rc.issuer()),
      readOptional((rc) => rc.issuerProceeds()),
    ]);
    assertSnapshot(snap, 'withdrawProceeds');
    if (issuer.toLowerCase() !== snap.account.toLowerCase())
      throw new Error('only the issuer (' + issuer + ') can withdraw ' +
        'proceeds; connected account is ' + snap.account +
        ' — nothing was sent');
    if (proceeds === null)
      throw new Error('legacy pre-escrow sale: no issuerProceeds on ' +
        'this contract — nothing was sent');
    if (proceeds <= 0n)
      throw new Error('no proceeds accrued yet (issuerProceeds=0); ' +
        'deposits accrue only when allocation>0 claimers claim ' +
        '— nothing was sent');
    log('withdrawProceeds', weiToTbnb(proceeds), '(' + proceeds + ' wei)…');
    const tx = await c.withdrawProceeds();
    log('tx', tx.hash, 'waiting…');
    const r = await tx.wait();
    log('withdrawProceeds confirmed, gasUsed=' + r.gasUsed);
    await escrowStatus();
  } catch (e) { fail('withdrawProceeds', e); }
};

// Single-flight wrapping for every wallet action button (read-only
// refresh/status buttons stay unlocked). Wrapping here, after all
// handlers are assigned, keeps each handler body unchanged.
for (const [id, name] of [
  ['connect', 'connect'], ['bid', 'sealed bid'],
  ['close', 'closeBidding'], ['reveal', 'revealTotal'],
  ['allocate', 'allocate'], ['myAlloc', 'decrypt my allocation'],
  ['agg', 'decrypt aggregate'], ['delegate', 'delegateAuditor'],
  ['revoke', 'revokeAuditor'], ['auditorDecrypt', 'auditor decrypt'],
  ['claimReveal', 'requestClaimReveal'], ['claim', 'claim'],
  ['claimRefund', 'claimRefund'],
  ['withdrawProceeds', 'withdrawProceeds'],
]) {
  const el = $(id);
  if (!el || typeof el.onclick !== 'function') continue;
  const handler = el.onclick;
  el.onclick = () => runExclusive(name, handler);
}
