// SealedCap static frontend — BSC testnet (chain 97), testnet only.
// Read-only state works without a wallet (public RPC). Writes go through the
// user's EIP-1193 wallet. FHE encrypt/decrypt goes through the Zama relayer
// SDK (@fhevm/sdk@0.14.9, ethers entry) loaded from CDN via the importmap in
// index.html. If the SDK cannot load in the browser, every FHE action fails
// loudly with the load error — nothing is faked or sent in plaintext.
import { ethers } from 'ethers';
import { SEALEDCAP_ABI } from './abi.mjs';

const CHAIN_ID = 97;
const CHAIN_HEX = '0x61';
const RPC = 'https://data-seed-prebsc-1-s1.bnbchain.org:8545';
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
const readContract = () =>
  new ethers.Contract(contractAddr(), SEALEDCAP_ABI, new ethers.JsonRpcProvider(RPC));

let signer = null;
let account = null;

async function refresh() {
  try {
    const c = readContract();
    const [phase, bidderCount, totalRevealed, issuer, supplyCap, tierFullPrice,
      tierHalfPrice, biddingDeadline, minBidders, totalRaw, aggregate] = await Promise.all([
      c.phase(), c.bidderCount(), c.totalRevealed(), c.issuer(), c.supplyCap(),
      c.tierFullPrice(), c.tierHalfPrice(), c.biddingDeadline(), c.minBidders(),
      c.totalRaw(), c.aggregate(),
    ]);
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
    ];
    if (account) rows.push(['my allocation handle', await c.allocationOf(account)]);
    $('state').querySelector('tbody').innerHTML =
      rows.map(([k, v]) => `<tr><th>${k}</th><td><code>${v}</code></td></tr>`).join('');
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
    log('connected', account);
    await refresh();
  } catch (e) { fail('connect', e); }
}

function requireSigner() {
  if (!signer) throw new Error('connect wallet first');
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
        : new ethers.JsonRpcProvider(RPC);
      const fhevm = sdk.createFhevmClient({
        provider, chain: chains.bscTestnet,
        options: {
          keyVerification: {
            chain: chains.sepolia,
            client: new ethers.JsonRpcProvider(SEPOLIA_RPC),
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
    const c = requireSigner();
    const price = BigInt($('price').value);
    const desired = BigInt($('desired').value);
    if (price < 0n || desired <= 0n) throw new Error('price >= 0 and desired > 0 required');
    const fhevm = await loadFhevm();
    const sale = contractAddr();
    log('encrypting price/desired in browser…');
    const ep = await fhevm.encryptValue({
      value: { type: 'uint64', value: price }, contractAddress: sale, userAddress: account,
    });
    const ed = await fhevm.encryptValue({
      value: { type: 'uint64', value: desired }, contractAddress: sale, userAddress: account,
    });
    log('submitting sealed bid tx…');
    const tx = await c.submitBid(ep.encryptedValue, ep.inputProof, ed.encryptedValue, ed.inputProof);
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
    const handle = await readContract().totalRaw();
    const fhevm = await loadFhevm();
    log('public-decrypting aggregate totalRaw only (individual bids stay sealed)…');
    const res = await fhevm.decryptPublicValuesWithSignatures({ encryptedValues: [handle] });
    const totalPlain = res.clearValues[0].value;
    const proof = res.checkSignaturesArgs.decryptionProof;
    $('totalPlain').textContent = 'Public total (totalRaw) = ' + totalPlain;
    log('totalRaw =', totalPlain.toString(), '— sending allocate with KMS proof…');
    const tx = await c.allocate(totalPlain, proof);
    log('tx', tx.hash, 'waiting…');
    const r = await tx.wait();
    log('allocate confirmed, gasUsed=' + r.gasUsed);
    await refresh();
  } catch (e) { fail('allocate', e); }
}

// User-decrypt one handle the connected account is ACL-granted on (own
// allocation, or aggregate for the issuer). Legacy permit, 1 day, signed by
// the wallet via EIP-712 — the plaintext never leaves this browser.
async function decryptHandle(handle, label, outEl) {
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
$('reveal').onclick = () => lifecycle('revealTotal');
$('allocate').onclick = allocate;
$('myAlloc').onclick = async () => {
  try {
    if (!account) throw new Error('connect wallet first');
    await decryptHandle(await readContract().allocationOf(account), 'my allocation', $('myAllocOut'));
  } catch (e) { fail('decrypt my allocation', e); }
};
$('agg').onclick = async () => {
  try {
    if (!account) throw new Error('connect wallet first');
    const issuer = await readContract().issuer();
    if (issuer.toLowerCase() !== account.toLowerCase())
      throw new Error('connected account is not the issuer (' + issuer + '); aggregate is issuer-only by ACL');
    await decryptHandle(await readContract().aggregate(), 'aggregate (issuer view)', $('aggOut'));
  } catch (e) { fail('decrypt aggregate', e); }
};

refresh();
