// Dual-CDN loader for ethers. Primary path is unchanged (esm.sh, pinned
// version, same URL the importmap used); only if that import fails do we
// fall back to jsDelivr's +esm build of the same pinned version, so a
// single-CDN outage no longer kills read-only state/replay. There is still
// no local bundle: if both CDNs fail the static fallback banner in
// index.html explains the outage and nothing can be sent.
export const ETHERS_URLS = [
  'https://esm.sh/ethers@6.13.4',
  'https://cdn.jsdelivr.net/npm/ethers@6.13.4/+esm',
];

function looksLikeEthers(m) {
  const e = m?.ethers ?? m?.default ?? m;
  return e && typeof e.isAddress === 'function' &&
    typeof e.JsonRpcProvider === 'function' &&
    typeof e.Contract === 'function' ? e : null;
}

// A CDN that hangs (connection accepted, response never arrives) never
// rejects, so a plain await would never reach the fallback and the
// top-level await in app.mjs would stall the whole module forever.
// Race each import against a timeout; a late-settling import is ignored
// (Promise.race keeps handlers attached, so no unhandled rejection).
export async function importWithTimeout(importer, url, timeoutMs = 6000) {
  const ms = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 6000;
  let timer;
  try {
    return await Promise.race([
      importer(url),
      new Promise((_, rej) => {
        timer = setTimeout(
          () => rej(new Error('CDN import timed out after ' + ms + 'ms: ' + url)), ms);
      }),
    ]);
  } finally { clearTimeout(timer); }
}

// importer is injectable for tests; defaults to dynamic import.
export async function loadEthers(importer = (u) => import(u), timeoutMs = 6000) {
  let lastErr;
  for (const url of ETHERS_URLS) {
    try {
      const ethers = looksLikeEthers(await importWithTimeout(importer, url, timeoutMs));
      if (ethers) return { ethers, url };
      lastErr = new Error('unexpected module shape from ' + url);
    } catch (e) { lastErr = e; }
  }
  throw new Error('ethers failed to load from both CDNs (' +
    ETHERS_URLS.join(', ') + '): ' + (lastErr?.message || lastErr));
}
