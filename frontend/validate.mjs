// Input validation for the SealedCap frontend (no dependencies, unit-tested
// from app/tests/test_frontend_validate.py via node).
// A bid field must be a plain decimal uint64. BigInt() alone is not a
// validator: BigInt('') === 0n (an empty price would silently bid 0, which
// counts as raw weight 0 while still escrowing the deposit), BigInt('0x10')
// accepts hex, values above uint64 max pass through to the FHE encryptor,
// and '1e3'/'1.5' throw a raw SyntaxError with no field name.
export const UINT64_MAX = 2n ** 64n - 1n;

export function parseUint64(raw, field) {
  const s = String(raw ?? '').trim();
  if (!/^[0-9]+$/.test(s)) {
    // Cap the echoed input: a pasted megabyte must not become a
    // megabyte error banner/log line.
    const shown = s.length > 40 ? s.slice(0, 40) + '…(' + s.length + ' chars)' : s;
    throw new Error(field + ' must be a whole number (uint64), got: ' +
      (s === '' ? '(empty)' : JSON.stringify(shown)));
  }
  const v = BigInt(s);
  if (v > UINT64_MAX) {
    throw new Error(field + ' exceeds uint64 max (' + UINT64_MAX.toString() + '): ' +
      (s.length > 40 ? s.slice(0, 40) + '…(' + s.length + ' chars)' : s));
  }
  return v;
}

// Delegation duration must be a whole number of hours, 1..720 (the
// contract cap MAX_AUDITOR_DELEGATION). Number() alone is not a
// validator: Number('0x10') === 16 and Number('1e2') === 100 pass a
// plain range check, and Number('0.0001') passes too while
// Math.round(0.0001 * 3600) === 0, so the confirm dialog would offer
// a grant whose expiry is already in the past and the tx reverts
// on chain ("expiry in past") after burning gas.
export function parseDelegationHours(raw) {
  const s = String(raw ?? '').trim();
  if (!/^[0-9]+$/.test(s)) {
    const shown = s.length > 40 ? s.slice(0, 40) + '…(' + s.length + ' chars)' : s;
    throw new Error('grant duration must be a whole number of hours ' +
      '(1..720), got: ' + (s === '' ? '(empty)' : JSON.stringify(shown)) +
      ' — nothing was sent');
  }
  const v = Number(s);
  if (v < 1 || v > 720) {
    // Same echo cap as the format branch above: a pasted 100k-digit
    // value is all digits, so it reaches this branch, and echoing it
    // whole made a 100k-char error banner (probe 2026-12-24).
    const shown = s.length > 40 ? s.slice(0, 40) + '…(' + s.length + ' chars)' : s;
    throw new Error('grant duration must be 1..720 hours, got: ' + shown +
      ' — nothing was sent');
  }
  return v;
}

export const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';

// ethers.isAddress() accepts the zero address, but the contract
// reverts on it ("zero auditor") and a zero sale/bidder address can
// only produce confusing RPC errors. Reject it before any confirm
// dialog, signature request, or transaction.
export function assertNonZeroAddress(addr, field) {
  if (String(addr ?? '').trim().toLowerCase() === ZERO_ADDRESS) {
    throw new Error(field + ' must not be the zero address — nothing was sent');
  }
  return addr;
}
