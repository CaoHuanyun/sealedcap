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
    throw new Error(field + ' must be a whole number (uint64), got: ' +
      (s === '' ? '(empty)' : JSON.stringify(s)));
  }
  const v = BigInt(s);
  if (v > UINT64_MAX) {
    throw new Error(field + ' exceeds uint64 max (' + UINT64_MAX.toString() + '): ' + s);
  }
  return v;
}
