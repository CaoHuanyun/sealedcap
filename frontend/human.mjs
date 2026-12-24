// Plain-language presentation helpers (no dependencies, unit-tested from
// app/tests/test_frontend_human.py via node). Raw on-chain values stay
// available in the state table; these only add a human reading next to them.

// Number(null) === 0 and Number('') === 0: a missing read must render
// as unknown, never as phase 0 ("Bidding open"), a passed deadline, or
// 0 processed. readOptional returns null for legacy getters, so a null
// batch cursor reaches batchProgress on partially-legacy sales.
function numOrNaN(value) {
  if (value === null || value === undefined ||
      typeof value === 'boolean' ||
      (typeof value === 'string' && value.trim() === '')) return NaN;
  return Number(value);
}

// On-chain timestamps are uint256: a wrong-contract read can return a
// value far outside Date range, and Number(hugeBigInt) is Infinity.
// new Date(...).toISOString() then throws RangeError, which aborted the
// whole refresh (no state rendered, gating never updated) instead of
// showing the other reads. Render unknown, keep the raw value visible.
export function isoFromUnixSeconds(value) {
  const sec = numOrNaN(value);
  if (!Number.isFinite(sec)) return null;
  const d = new Date(sec * 1000);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export function formatCountdown(deadlineUnix, nowUnix) {
  const diff = numOrNaN(deadlineUnix) - numOrNaN(nowUnix);
  if (!Number.isFinite(diff)) return 'deadline unknown';
  if (diff <= 0) return 'bidding deadline has passed';
  const d = Math.floor(diff / 86400);
  const h = Math.floor((diff % 86400) / 3600);
  const m = Math.floor((diff % 3600) / 60);
  const sec = Math.floor(diff % 60);
  if (d > 0) return `bidding closes in ${d}d ${h}h`;
  if (h > 0) return `bidding closes in ${h}h ${m}m`;
  // Final minutes need seconds: "closes in 0m" at 30s left reads as
  // already closed and hides the last bidding window.
  if (m > 0) return sec ? `bidding closes in ${m}m ${sec}s`
                        : `bidding closes in ${m}m`;
  return `bidding closes in ${sec}s`;
}

export function weiToTbnb(wei) {
  if (wei === null || wei === undefined) return 'n/a';
  let v;
  if (typeof wei === 'boolean') return 'n/a'; // BigInt(true) === 1n
  try { v = BigInt(wei); } catch { return 'n/a'; }
  // On-chain amounts are uint; a negative/garbled value is unknown,
  // never render it as a plausible-looking amount ("0.0-1 tBNB").
  if (v < 0n) return 'n/a';
  if (v === 0n) return '0 tBNB';
  // 6 decimal places, trailing zeros trimmed; never rounds a nonzero
  // deposit down to a displayed zero.
  const whole = v / 10n ** 18n;
  const frac = ((v % 10n ** 18n) / 10n ** 12n).toString().padStart(6, '0').replace(/0+$/, '');
  if (whole === 0n && frac === '') return '<0.000001 tBNB';
  return (frac ? `${whole}.${frac}` : `${whole}`) + ' tBNB';
}

export function phaseLabel(phase, totalRevealed, deadlineUnix, nowUnix) {
  switch (numOrNaN(phase)) {
    case 0: {
      // Phase stays 0 until anyone calls closeBidding, but the contract
      // stops accepting bids at the deadline (gating disables Bid then).
      // "Bidding open" next to "deadline has passed" misleads a judge
      // replaying an expired-but-unclosed sale.
      const d = numOrNaN(deadlineUnix), n = numOrNaN(nowUnix);
      if (Number.isFinite(d) && Number.isFinite(n) && n >= d)
        return 'Bidding deadline passed — awaiting closeBidding, no new bids accepted';
      return 'Bidding open — sealed bids are being accepted';
    }
    case 1: return totalRevealed
      ? 'Bidding closed — aggregate total revealed, allocation can run'
      : 'Bidding closed — aggregate total not yet revealed';
    case 2: return 'Allocated — each bidder can decrypt only their own allocation';
    case 3: return 'Cancelled — below minBidders, nothing was revealed, deposits refundable';
    default: return 'Unknown phase ' + phase;
  }
}

export function batchProgress(cursor, bidderCount, batchSize) {
  const c = Math.floor(numOrNaN(cursor)), n = Math.floor(numOrNaN(bidderCount));
  const b = Math.floor(numOrNaN(batchSize));
  if (![c, n, b].every(Number.isFinite) || b <= 0 || c < 0 || n < 0)
    return 'batch progress unknown';
  if (n === 0) return 'no bidders yet';
  const done = Math.min(c, n);
  const batchesLeft = Math.ceil(Math.max(n - done, 0) / b);
  return `${done}/${n} processed` +
    (batchesLeft ? `, ${batchesLeft} batch tx left (anyone may trigger)` : ', complete');
}

export function shortHandle(handle) {
  const s = String(handle ?? '');
  return s.length > 18 ? s.slice(0, 10) + '…' + s.slice(-6) : s;
}

// Bid-flow progress: real step (1-4) + real elapsed seconds. The percent is
// step-based only (no fake time estimate); elapsed is measured, so a slow
// first SDK/key load shows honest waiting time instead of a frozen page.
export function bidProgress(step, elapsedSec) {
  const st = Math.min(4, Math.max(1, Math.floor(Number(step) || 1)));
  const elRaw = Number(elapsedSec);
  const el = Number.isFinite(elRaw) ? Math.max(0, Math.floor(elRaw)) : 0;
  const labels = ['loading FHE SDK + key', 'encrypting in browser',
                  'submitting sealed bid tx', 'bid confirmed'];
  return { pct: st * 25, label: `step ${st}/4: ${labels[st - 1]} (${el}s elapsed)` };
}
