const MANAGED_PROFILES = new Set(['web', 'heluo-desktop']);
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
 * before delivering async results. Release receives the original held receipt
 * without the canceled attempt's signal.
 */
export async function runManagedActivation({ readScope, now = Date.now, signal, requestId, probe, acquire, withMount, release }) {
  if (signal?.aborted || !nonempty(requestId)) return;
  const scope = authorizedScope(readScope());
  if (scope === null) return;

  const proof = await probe(scope, { signal });
  if (!sameScope(scope, proof?.scope) || !Number.isFinite(proof.expiresAt)) return;
  const expiresAt = proof.expiresAt;
  let revoked = false;
  function current() {
    if (revoked) return false;
    const time = now();
    revoked = signal?.aborted === true || !sameScope(scope, readScope())
      || !Number.isFinite(time) || expiresAt <= time || expiresAt - time > MAX_PROOF_TTL_MS;
    return !revoked;
  }
  if (!current()) return;

  const lease = await acquire(scope, proof, { signal, requestId });
  if (lease?.owned !== true || lease.requestId !== requestId || !sameScope(scope, lease.scope)) return;

  let committed = false;
  const revoke = () => { revoked = true; };
  let failed = false;
  let failure;
  try {
    if (lease.healthy !== true || !current()) return;
    await withMount(lease, {
      signal,
      commit: () => {
        committed = current();
        return committed;
      },
      revoke,
      isActive: () => committed && current(),
    });
  } catch (error) {
    failed = true;
    failure = error;
    throw error;
  } finally {
    revoke();
    try {
      await release(lease);
    } catch (error) {
      if (failed) throw new AggregateError([failure, error], 'Managed activation and release failed');
      throw error;
    }
  }
}
