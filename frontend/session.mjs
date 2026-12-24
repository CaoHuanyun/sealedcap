// Wallet-session invalidation (no dependencies, unit-tested from
// app/tests/test_frontend_session.py via node).
//
// connect() captures signer+account once and applyGating() trusts them.
// Without EIP-1193 change listeners, switching account or chain in the
// wallet afterwards leaves the page believing the OLD account is connected
// on BSC testnet (97): write buttons stay enabled, issuer/auditor identity
// checks compare against the stale account, and a tx the user then confirms
// can be signed by a different account — or on a different chain than the
// "testnet only" copy promises. Any such change must clear the session and
// force an explicit reconnect instead of silently following the wallet.

export function walletChangeReason(kind, payload, { account, chainHex } = {}) {
  if (!account) return null; // nothing captured yet, nothing can go stale
  if (kind === 'accounts') {
    if (!Array.isArray(payload) || payload.length === 0) {
      return 'wallet disconnected';
    }
    // Some wallets re-emit the same account on connect; that is not a change.
    if (String(payload[0]).toLowerCase() === String(account).toLowerCase()) {
      return null;
    }
    return 'wallet account changed';
  }
  if (kind === 'disconnect') return 'wallet disconnected';
  if (kind === 'chain') {
    // Normalize hex (0x061 / 0X61 == 0x61) so a re-emit of the same
    // chain does not falsely invalidate a live session.
    const norm = (v) => {
      const t = String(v ?? '').trim().toLowerCase();
      return /^0x[0-9a-f]+$/.test(t) ? '0x' + t.slice(2).replace(/^0+(?=.)/, '') : t;
    };
    if (norm(payload) === norm(chainHex)) {
      return null; // still (or again) on the required chain
    }
    return 'wallet switched away from BSC testnet (97)';
  }
  return null;
}

// In-flight write guard. Clearing signer/account on a wallet change does
// not cancel an async action already preparing a tx (bid encrypts for up
// to ~1 minute while the SDK/key loads; claim/delegate/decrypt also await
// reads and the SDK). Without a snapshot check such an action would still
// prompt/send through the captured signer for the old account/contract
// after the page already told the user the session was cleared and
// "nothing was sent". Actions snapshot {account, contract} up front and
// re-assert after every await that precedes a signature or tx.
export function assertWriteSessionUnchanged(snapshot, current, action = 'this action') {
  const norm = (v) => String(v ?? '').trim().toLowerCase() || null;
  const snapAccount = norm(snapshot?.account);
  const snapContract = norm(snapshot?.contract);
  if (!snapAccount || !snapContract) {
    throw new Error(action + ' aborted: no wallet session was captured ' +
      'when it started — nothing was sent');
  }
  if (norm(current?.account) !== snapAccount) {
    throw new Error(action + ' aborted: the wallet session changed while ' +
      'it was preparing — nothing was sent; reconnect and start again');
  }
  if (norm(current?.contract) !== snapContract) {
    throw new Error(action + ' aborted: the contract address changed while ' +
      'it was preparing — nothing was sent; refresh and start again');
  }
  return true;
}

// Register all listeners on an EIP-1193 provider. Returns false when the
// provider has no event API, so the caller can log that session changes
// will not be detected instead of assuming they are.
// Partial registration must not brick connect(): some wallets expose on()
// but throw on an event they do not support (e.g. disconnect). Previously
// that throw escaped after signer/account were captured -- connect reported
// failure with a live session behind it, disconnect was never attempted if
// chainChanged threw first, and every Connect retry re-registered the
// earlier handlers before throwing again. Now each event is attempted,
// whatever registered stays registered, the result is false (caller warns
// like the no-API case), and a provider is attached at most once: a retry
// returns the first result without duplicating handlers.
const attachResults = new WeakMap();
export function attachWalletChangeListeners(ethereum, handler) {
  if (!ethereum || typeof ethereum.on !== 'function') return false;
  if (attachResults.has(ethereum)) return attachResults.get(ethereum);
  let ok = true;
  const tryOn = (event, fn) => {
    try { ethereum.on(event, fn); } catch { ok = false; }
  };
  tryOn('accountsChanged', (accounts) => handler('accounts', accounts));
  tryOn('chainChanged', (chainId) => handler('chain', chainId));
  // EIP-1193 disconnect may fire without an empty accountsChanged;
  // without this the captured signer/account would stay trusted.
  tryOn('disconnect', (error) => handler('disconnect', error));
  attachResults.set(ethereum, ok);
  return ok;
}

// Single-flight lock for wallet actions. Phase gating alone does not stop
// a second click while an action is in flight: bid encrypts for up to
// ~1 minute with the button still enabled, so a double-click started a
// second encrypt+confirm+submitBid flow (the duplicate first-bid tx then
// reverts on chain and burns gas), and allocate/reveal could run two
// batch loops concurrently. One wallet action at a time; a click while
// busy is refused (never queued — a queued irreversible action firing
// minutes later is worse than a refused click). onChange(busyName|null)
// lets the page disable buttons for the duration.
export function createActionLock(onChange = null) {
  let busy = null;
  // Notification callbacks are UI only (button gating / log line); the
  // lock state itself is the safety gate. A throwing callback must not
  // brick the lock: previously onChange(busy) throwing left busy set
  // forever (fn never ran, every later click refused until reload),
  // and onChange(null) throwing in finally masked the action's real
  // result/error. Best-effort notify; app.mjs re-applies gating on a
  // 1s interval, so a transient gating failure self-heals.
  const notify = (cb, ...args) => { try { if (cb) cb(...args); } catch {} };
  return {
    get busy() { return busy; },
    async run(name, fn, onBusy = null) {
      if (busy !== null) {
        notify(onBusy, busy, name);
        return undefined;
      }
      busy = name;
      notify(onChange, busy);
      try {
        return await fn();
      } finally {
        busy = null;
        notify(onChange, null);
      }
    },
  };
}

// Retryable cached loader for the FHE client. Caching the load promise
// shares one SDK/key load across concurrent actions and reuses the
// client afterwards — but a REJECTED promise must not stay cached: a
// transient relayer/key-fetch or WASM-init failure would otherwise brick
// every FHE action until page reload, even after the network recovers.
// A failure evicts only its own promise (identity check), so clear()
// during a pending load (wallet switch) plus a fresh load is never
// evicted by the old load settling afterwards.
export function createRetryableCachedLoader() {
  let cached = null;
  return {
    load(factory) {
      if (!cached) {
        const p = Promise.resolve().then(factory);
        cached = p;
        p.catch(() => { if (cached === p) cached = null; });
      }
      return cached;
    },
    clear() { cached = null; },
  };
}

// Optional (legacy-sale) reads: only an on-chain revert proves the getter
// does not exist on this sale. A transport failure (RPC down, timeout,
// fetch error) must NOT be read as "legacy": bid() would escrow 0 wei
// instead of depositAmount and revert on chain, and the batch loops
// would stop early claiming a legacy sale. ethers v6 surfaces a revert
// as code CALL_EXCEPTION (JSON-RPC code 3); everything else is transport.
export function isLegacyRevertError(err) {
  if (!err || typeof err !== 'object') return false;
  if (err.code === 'CALL_EXCEPTION' || err.code === 3) return true;
  const msg = String(err.shortMessage || err.message || '');
  return /execution reverted|call revert exception/i.test(msg);
}

// Latest-wins guard for concurrent read-only refreshes. Refresh is not
// single-flight locked (it must stay usable while a wallet action runs),
// but RPC latency varies per endpoint: a slow refresh started BEFORE a
// phase change could finish AFTER a newer refresh and overwrite the
// rendered state + cached phase/deadline gating with stale values (e.g.
// Bid re-enabled from a pre-close read). Each refresh takes a sequence
// token; only the newest token may render or set gating state.
export function createLatestWinsGuard() {
  let latest = 0;
  return {
    next() { return ++latest; },
    isCurrent(token) { return token === latest; },
  };
}

// Batched allocate/reveal progress guard. The loops cap at 40 batches
// (allocate 5/tx x 40 = MAX_BIDDERS 200 exactly), but nothing checked
// that a confirmed batch actually advanced the cursor: a stuck cursor
// (wrong/no-op contract, state drift) sent 40 no-progress txs burning
// gas, then the loop ended silently after Refresh with no "incomplete"
// signal. A batch that neither completes nor advances the cursor must
// stop the loop at once; cap exhaustion without completion is reported
// by the caller, never presented as done. Legacy sales (cursor null)
// and completed batches pass.
export function assertBatchCursorAdvanced(prev, cursor, done, action = 'batch') {
  if (done || cursor === null || cursor === undefined) return true;
  if (prev === null || prev === undefined) return true;
  if (BigInt(cursor) > BigInt(prev)) return true;
  throw new Error(action + ' stopped: a confirmed batch did not advance ' +
    'the cursor (still ' + cursor + '), so sending more batches would ' +
    'only burn gas; click Refresh and check the sale state before retrying');
}
