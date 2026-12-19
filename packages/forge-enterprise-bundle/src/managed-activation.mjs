const MANAGED_PROFILES = new Set(['web', 'heluo-desktop']);
// The design's 300-second recheck fits inside the six-minute proof lifetime.
const MAX_PROOF_TTL_MS = 360_000;

const nonempty = (value) => typeof value === 'string' && value.trim() !== '';

function sameScope(expected, actual) {
  return actual?.profile === expected.profile && actual.sessionId === expected.sessionId
    && actual.generation === expected.generation && actual.installId === expected.installId;
}

function authorizedScope(value) {
  if (!MANAGED_PROFILES.has(value?.profile) || !nonempty(value.sessionId) || !nonempty(value.installId)
      || !Number.isSafeInteger(value.generation) || value.generation < 1) return null;
  const { profile, sessionId, generation, installId } = value;
  return Object.freeze({ profile, sessionId, generation, installId });
}

/**
 * Run one request with the composition's verified inputs and ports. The caller
 * serializes attempts per session and advances its scope when authority changes.
 * Matching normalized fields does not authenticate an upstream receipt.
 *
 * withMount installs inert entries, commits after readback, and revokes before
 * disposing even a partial mount. Each entry checks isActive at use and again
 * before delivering async results. This call settles after the mount lifetime
 * and release, with its entries closed. Release receives the original held
 * receipt without the canceled attempt's signal. A release error leaves the
 * caller responsible for confirming the outcome of this same request.
 */
export async function runManagedActivation({ readScope, now = Date.now, signal, requestId, probe, acquire, withMount, release }) {
  if (signal?.aborted || !nonempty(requestId)) return;
  const scope = authorizedScope(readScope());
  if (scope === null) return;

  const proof = await probe(scope, { signal });
  if (!sameScope(scope, proof?.scope) || !Number.isFinite(proof.expiresAt)) return;
  let expiresAt = proof.expiresAt;
  let revoked = false;
  let lastObservedAt;
  const mountAbort = new AbortController();
  const onExternalAbort = () => {
    revoked = true;
    mountAbort.abort(signal?.reason);
  };
  if (signal) {
    if (signal.aborted) {
      onExternalAbort();
      return;
    }
    signal.addEventListener('abort', onExternalAbort, { once: true });
  }
  const revoke = () => {
    revoked = true;
    if (!mountAbort.signal.aborted) mountAbort.abort();
  };
  function current() {
    if (revoked) return false;
    const time = now();
    const earliest = lastObservedAt ?? expiresAt - MAX_PROOF_TTL_MS;
    if (signal?.aborted === true || !sameScope(scope, readScope())
      || !Number.isFinite(time) || time < earliest || expiresAt <= time) {
      revoke();
      return false;
    }
    lastObservedAt = time;
    return true;
  }
  if (!current()) {
    signal?.removeEventListener('abort', onExternalAbort);
    return;
  }

  let lease;
  try {
    lease = await acquire(scope, proof, { signal, requestId });
  } catch (error) {
    signal?.removeEventListener('abort', onExternalAbort);
    throw error;
  }
  if (lease?.owned !== true || lease.requestId !== requestId || !sameScope(scope, lease.scope)) {
    signal?.removeEventListener('abort', onExternalAbort);
    return;
  }

  let committed = false;
  let failed = false;
  let failure;
  try {
    if (lease.healthy !== true || !current()) return;
    await withMount(lease, {
      signal: mountAbort.signal,
      commit: () => {
        if (!current()) return false;
        committed = true;
        return true;
      },
      revoke,
      isActive: () => committed && current(),
      refreshProof: (next) => {
        if (!committed || !current() || !sameScope(scope, next?.scope)
            || !Number.isFinite(next.expiresAt) || next.expiresAt < expiresAt
            || next.expiresAt - lastObservedAt > MAX_PROOF_TTL_MS) return false;
        expiresAt = next.expiresAt;
        return true;
      },
    });
  } catch (error) {
    failed = true;
    failure = error;
    throw error;
  } finally {
    revoke();
    signal?.removeEventListener('abort', onExternalAbort);
    try {
      await release(lease);
    } catch (error) {
      const unconfirmed = new AggregateError(
        failed ? [failure, error] : [error],
        'Managed activation release requires confirmation',
      );
      unconfirmed.code = 'MANAGED_ACTIVATION_RELEASE_UNCONFIRMED';
      throw unconfirmed;
    }
  }
}
