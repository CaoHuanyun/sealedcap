// SealedCap static frontend — BSC testnet (chain 97), testnet only.
// Read-only state works without a wallet (public RPC). Writes go through the
// user's EIP-1193 wallet. FHE encrypt/decrypt goes through the Zama relayer
// SDK (@fhevm/sdk@0.14.9, ethers entry) loaded from CDN via the importmap in
// index.html. ethers itself is also CDN-loaded: if esm.sh fails this module
// never runs, the static fallback banner in index.html explains the outage
// in plain language, and the static end-state table stays readable — but
// read-only state/replay/bidding are all unavailable. If only the SDK
// fails, every FHE action fails loudly — nothing is faked or sent plaintext.
import { ethers } from 'ethers';
import { SEALEDCAP_ABI } from './abi.mjs';
import { parseUint64 } from './validate.mjs';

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
  return a;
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
// Last known sale state for phase gating (null until first refresh).
let salePhase = null;
let saleDeadline = null;
let saleTotalRevealed = null;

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
    el.disabled = !enabled;
    el.title = enabled ? '' : why;
  }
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
// attempt on the known-good RPC, null on revert (never fake a value).
async function readOptional(fn) {
  try {
    const c = new ethers.Contract(contractAddr(), SEALEDCAP_ABI, rpcProvider(workingRpc || RPC));
    return await fn(c);
  } catch { return null; }
}

async function refresh() {
  try {
    const [phase, bidderCount, totalRevealed, issuer, supplyCap, tierFullPrice,
      tierHalfPrice, biddingDeadline, minBidders, totalRaw, aggregate, auditorContext] =
      await readWithFallback((c) => Promise.all([
        c.phase(), c.bidderCount(), c.totalRevealed(), c.issuer(), c.supplyCap(),
        c.tierFullPrice(), c.tierHalfPrice(), c.biddingDeadline(), c.minBidders(),
        c.totalRaw(), c.aggregate(), c.auditorContext(),
      ]));
    const deadline = Number(biddingDeadline);
    const rows = [
      ['phase', `${PHASES[Number(phase)] ?? phase} (${phase})`],
      ['bidderCount', bidderCount],
      ['totalRevealed', totalRevealed],
      ['issuer', issuer],
      ['supplyCap', supplyCap],
      ['tierFullPrice / tierHalfPrice', `${tierFullPrice} / ${tierHalfPrice}`],
      ['minBidders', minBidders],
      ['biddingDeadline', `${new Date(deadline * 1000).toISOString()} (unix ${deadline})`],
      ['totalRaw handle (encrypted; publicly decryptable only after revealTotal)', totalRaw],
      ['aggregate handle (encrypted; issuer-only ACL)', aggregate],
      ['auditorContext (delegation delegator)', auditorContext],
    ];
    const depositAmount = await readOptional((c) => c.depositAmount());
    rows.push(['depositAmount (wei escrowed per bid)',
      depositAmount === null ? 'n/a — legacy pre-escrow sale' : depositAmount]);
    if (depositAmount !== null) {
      const [totalSupply, issuerProceeds] = await Promise.all([
        readOptional((c) => c.totalSupply()), readOptional((c) => c.issuerProceeds()),
      ]);
      rows.push(['allocation token totalSupply (claimed so far)', totalSupply]);
      rows.push(['issuerProceeds (wei, withdrawable)', issuerProceeds]);
    }
    const [maxBidders, revealCursor, allocateCursor] = await Promise.all([
      readOptional((c) => c.MAX_BIDDERS()), readOptional((c) => c.revealCursor()),
      readOptional((c) => c.allocateCursor()),
    ]);
    rows.push(['maxBidders / revealCursor / allocateCursor',
      maxBidders === null ? 'n/a — legacy pre-batch sale'
        : `${maxBidders} / ${revealCursor} / ${allocateCursor}`]);
    if (account) rows.push(['my allocation handle', await readWithFallback((c) => c.allocationOf(account))]);
    $('state').querySelector('tbody').innerHTML =
      rows.map(([k, v]) => `<tr><th>${k}</th><td><code>${v}</code></td></tr>`).join('');
    salePhase = Number(phase);
    saleDeadline = deadline;
    saleTotalRevealed = Boolean(totalRevealed);
    applyGating();
    log('state refreshed: phase=' + PHASES[Number(phase)], 'bidderCount=' + bidderCount,
      'totalRevealed=' + totalRevealed);
  } catch (e) { fail('refresh', e); }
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

// --- Zama relayer SDK integration point -------------------------------------
// Mirrors the proven Node live flow (scripts/live-flow.mjs, viem entry) using
// the SDK's ethers entry: createFhevmClient({ provider, chain: bscTestnet,
// options: { keyVerification: { chain: sepolia, client } } }) — key/CRS are
// verified against KMSGeneration on Sepolia because the host chain is not
// Ethereum. Loaded lazily so read-only state works even if the CDN/WASM fails.
let fhevmPromise = null;
function loadFhevm() {
  if (!fhevmPromise) {
    fhevmPromise = (async () => {
      let sdk, chains;
      try {
        [sdk, chains] = await Promise.all([
          import('@fhevm/sdk/ethers'), import('@fhevm/sdk/chains'),
        ]);
      } catch (e) {
        fhevmPromise = null;
        throw new Error('Zama relayer SDK failed to load from CDN (' +
          (e?.message || e) + '). FHE encrypt/decrypt is unavailable in this ' +
          'browser session; no plaintext fallback exists. Bundle @fhevm/sdk ' +
          'locally (see frontend/README.md) if the CDN build cannot run here.');
      }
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
    })();
  }
  return fhevmPromise;
}

async function bid() {
  try {
    requireAccount('placing a sealed bid');
    const c = requireSigner();
    const price = parseUint64($('price').value, 'price');
    const desired = parseUint64($('desired').value, 'desired');
    if (desired <= 0n) throw new Error('desired > 0 required');
    confirmIrreversible(
      'Submit this sealed bid?\n\n' +
      'Price ' + price + ', desired ' + desired + ' (encrypted in your browser).\n' +
      'Your FIRST bid is final: one bid per address, no edits, no withdrawal. ' +
      'The sale deposit is escrowed with the bid. After close, only the ' +
      'aggregate totalRaw becomes public; your individual bid stays sealed.');
    const fhevm = await loadFhevm();
    const sale = contractAddr();
    log('encrypting price/desired in browser…');
    const ep = await fhevm.encryptValue({
      value: { type: 'uint64', value: price }, contractAddress: sale, userAddress: account,
    });
    const ed = await fhevm.encryptValue({
      value: { type: 'uint64', value: desired }, contractAddress: sale, userAddress: account,
    });
    const depositAmount = (await readOptional((rc) => rc.depositAmount())) ?? 0n;
    log('submitting sealed bid tx with exact escrow deposit', depositAmount.toString(), 'wei…');
    const tx = await c.submitBid(ep.encryptedValue, ep.inputProof, ed.encryptedValue, ed.inputProof,
      { value: depositAmount });
    log('tx', tx.hash, 'waiting…');
    const r = await tx.wait();
    log('bid confirmed, gasUsed=' + r.gasUsed);
    await refresh();
  } catch (e) { fail('bid', e); }
}

async function lifecycle(fn) {
  try {
    const c = requireSigner();
    log('sending', fn + '…');
    const tx = await c[fn]();
    log('tx', tx.hash, 'waiting…');
    const r = await tx.wait();
    log(fn, 'confirmed, gasUsed=' + r.gasUsed);
    await refresh();
  } catch (e) { fail(fn, e); }
}

async function allocate() {
  try {
    const c = requireSigner();
    const handle = await readWithFallback((c) => c.totalRaw());
    const fhevm = await loadFhevm();
    log('public-decrypting aggregate totalRaw only (individual bids stay sealed)…');
    const res = await fhevm.decryptPublicValuesWithSignatures({ encryptedValues: [handle] });
    const totalPlain = res.clearValues[0].value;
    const proof = res.checkSignaturesArgs.decryptionProof;
    $('totalPlain').textContent = 'Public total (totalRaw) = ' + totalPlain;
    log('totalRaw =', totalPlain.toString(), '— sending allocate batches with KMS proof…');
    for (let i = 0; i < 40; i++) {
      const tx = await c.allocate(totalPlain, proof);
      const r = await tx.wait();
      const cursor = await readOptional((rc) => rc.allocateCursor());
      const phase = await readWithFallback((rc) => rc.phase());
      log(`allocate batch ${i + 1} confirmed, gasUsed=${r.gasUsed}` +
        (cursor === null ? ' (legacy sale)' : `, allocateCursor=${cursor}`));
      if (Number(phase) === 2 || cursor === null) break; // Allocated / legacy
    }
    await refresh();
  } catch (e) { fail('allocate', e); }
}

// User-decrypt one handle the connected account is ACL-granted on (own
// allocation, or aggregate for the issuer). Legacy permit, 1 day, signed by
// the wallet via EIP-712 — the plaintext never leaves this browser.
async function decryptHandle(handle, label, outEl, delegatorAddress = null) {
  const c = requireSigner();
  const fhevm = await loadFhevm();
  const transportKeyPair = await fhevm.generateTransportKeyPair();
  const signedPermit = await fhevm.signLegacyDecryptionPermit({
    contractAddresses: [contractAddr()],
    startTimestamp: Math.floor(Date.now() / 1000) - 60,
    durationSeconds: 86400,
    signerAddress: account,
    signer: {
      // SDK NativeSigner takes one typed-data object (viem shape); adapt to
      // ethers v6 signTypedData(domain, types, value), dropping EIP712Domain.
      signTypedData: ({ domain, types, message }) => {
        const { EIP712Domain, ...rest } = types;
        return signer.signTypedData(domain, rest, message);
      },
    },
    transportKeyPair,
    ...(delegatorAddress ? { delegatorAddress } : {}),
  });
  log('decrypting', label, 'via relayer…');
  const clear = await fhevm.decryptValue({
    encryptedValue: handle, contractAddress: contractAddr(), transportKeyPair, signedPermit,
  });
  outEl.textContent = label + ' = ' + clear.value.toString();
  log(label, '=', clear.value.toString());
  return c;
}

$('refresh').onclick = refresh;
$('connect').onclick = connect;
$('bid').onclick = bid;
$('close').onclick = () => lifecycle('closeBidding');
// Batched reveal/allocate (new sales): repeat the same call until the
// cursor completes. Legacy sales have no cursor getters: one call, as before.
async function revealBatched() {
  try {
    const c = requireSigner();
    for (let i = 0; i < 40; i++) {
      const tx = await c.revealTotal();
      const r = await tx.wait();
      const cursor = await readOptional((rc) => rc.revealCursor());
      const done = await readWithFallback((rc) => rc.totalRevealed());
      const phase = await readWithFallback((rc) => rc.phase());
      log(`revealTotal batch ${i + 1} confirmed, gasUsed=${r.gasUsed}` +
        (cursor === null ? ' (legacy sale)' : `, revealCursor=${cursor}`));
      if (done || Number(phase) === 3 || cursor === null) break; // revealed / cancelled / legacy
    }
    await refresh();
  } catch (e) { fail('revealTotal', e); }
}
$('reveal').onclick = revealBatched;
$('allocate').onclick = allocate;
$('myAlloc').onclick = async () => {
  try {
    if (!account) throw new Error('connect wallet first');
    await decryptHandle(await readWithFallback((c) => c.allocationOf(account)), 'my allocation', $('myAllocOut'));
  } catch (e) { fail('decrypt my allocation', e); }
};
$('agg').onclick = async () => {
  try {
    if (!account) throw new Error('connect wallet first');
    const issuer = await readWithFallback((c) => c.issuer());
    if (issuer.toLowerCase() !== account.toLowerCase())
      throw new Error('connected account is not the issuer (' + issuer + '); aggregate is issuer-only by ACL');
    await decryptHandle(await readWithFallback((c) => c.aggregate()), 'aggregate (issuer view)', $('aggOut'));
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
  return a;
};
async function delegationStatus() {
  const auditor = auditorAddr();
  const [expiry, aclExpiry, context] = await readWithFallback((c) => Promise.all([
    c.auditorExpiry(auditor), c.auditorDelegationExpiry(auditor), c.auditorContext(),
  ]));
  const now = Math.floor(Date.now() / 1000);
  const active = Number(expiry) > now;
  $('delegOut').textContent =
    `auditor ${auditor}: expiry=${expiry} (${Number(expiry) ? new Date(Number(expiry) * 1000).toISOString() : 'none'}), ` +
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
    const c = requireSigner();
    const auditor = auditorAddr();
    const hours = Number($('delegHours').value);
    if (!(hours > 0) || hours > 24 * 30) throw new Error('expiry hours must be 1..720');
    const issuer = await readWithFallback((rc) => rc.issuer());
    if (issuer.toLowerCase() !== account.toLowerCase())
      throw new Error('only the issuer (' + issuer + ') can delegate; connected account is ' + account);
    confirmIrreversible(
      'Grant auditor ' + auditor + ' delegated decryption for ' + hours + 'h?\n\n' +
      'While granted, that address can decrypt EVERY bidder\'s ' +
      'price/desired/raw/allocation for this sale. Only grant to an auditor ' +
      'you trust — never to an address you control to read bids yourself.');
    const expiry = Math.floor(Date.now() / 1000) + Math.round(hours * 3600);
    log('delegateAuditor', auditor, 'expiry', expiry, '(reverts while bidding is open, by design)…');
    const tx = await c.delegateAuditor(auditor, expiry);
    log('tx', tx.hash, 'waiting…');
    const r = await tx.wait();
    log('delegateAuditor confirmed, gasUsed=' + r.gasUsed);
    await delegationStatus();
  } catch (e) { fail('delegateAuditor', e); }
};
$('revoke').onclick = async () => {
  try {
    const c = requireSigner();
    const auditor = auditorAddr();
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
    const bidder = $('auditBidder').value.trim();
    if (!ethers.isAddress(bidder)) throw new Error('invalid bidder address: ' + bidder);
    const [handle, context, expiry] = await readWithFallback((c) => Promise.all([
      c.allocationOf(bidder), c.auditorContext(), c.auditorExpiry(account),
    ]));
    log('auditor delegated-decrypt of allocation for', bidder,
      '(my delegation expiry=' + expiry + ', delegator=' + context + ')…');
    await decryptHandle(handle, 'audited allocation of ' + bidder, $('auditOut'), context);
  } catch (e) { fail('auditor decrypt', e); }
};

window.__sealedcapAppLoaded = true;
const cdnBanner = $('cdn-fallback');
if (cdnBanner) cdnBanner.hidden = true;
applyGating();
refresh();

// --- Escrow / claim panel ----------------------------------------------------
// Minimal economic loop (not production settlement): bid escrows exactly
// depositAmount wei. Cancelled => claimRefund. Allocated => claim mints the
// allocation into the token ledger; deposit goes to issuer proceeds if
// allocation > 0, else back to the bidder. Claiming is voluntary and is the
// ONLY step that makes the claimer's OWN allocation publicly decryptable
// (requestClaimReveal) — price/desired/raw and non-claimers stay sealed.
async function escrowStatus() {
  const [depositAmount, totalSupply, issuerProceeds] = await Promise.all([
    readOptional((c) => c.depositAmount()),
    readOptional((c) => c.totalSupply()),
    readOptional((c) => c.issuerProceeds()),
  ]);
  if (depositAmount === null) {
    $('escrowOut').textContent = 'legacy pre-escrow sale: no deposit/claim functions on this contract';
    return;
  }
  let mine = '';
  if (account) {
    const [bal, claimed, refundClaimed, revealReq] = await Promise.all([
      readOptional((c) => c.balanceOf(account)),
      readOptional((c) => c.claimed(account)),
      readOptional((c) => c.refundClaimed(account)),
      readOptional((c) => c.claimRevealRequested(account)),
    ]);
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
    confirmIrreversible(
      'Reveal YOUR OWN allocation publicly?\n\n' +
      'requestClaimReveal makes only your allocation publicly decryptable, ' +
      'IRREVERSIBLY — anyone will be able to read it forever. Your ' +
      'price/desired/raw and other bidders stay sealed. This is required ' +
      'before claim can mint your allocation.');
    const c = requireSigner();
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
    const c = requireSigner();
    const handle = await readWithFallback((rc) => rc.allocationOf(account));
    const fhevm = await loadFhevm();
    log('public-decrypting MY allocation only (voluntarily revealed by requestClaimReveal)…');
    const res = await fhevm.decryptPublicValuesWithSignatures({ encryptedValues: [handle] });
    const allocationPlain = res.clearValues[0].value;
    const proof = res.checkSignaturesArgs.decryptionProof;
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
    const c = requireSigner();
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
    const c = requireSigner();
    log('withdrawProceeds (issuer only)…');
    const tx = await c.withdrawProceeds();
    log('tx', tx.hash, 'waiting…');
    const r = await tx.wait();
    log('withdrawProceeds confirmed, gasUsed=' + r.gasUsed);
    await escrowStatus();
  } catch (e) { fail('withdrawProceeds', e); }
};
