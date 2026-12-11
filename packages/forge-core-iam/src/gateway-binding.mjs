/**
 * Gateway credential binding (issues #226 and #910).
 *
 * A stored personal Key is only meaningful under the identity it was entered
 * for. Two facts pin that identity, both read by the Host rather than the UI:
 *
 *   - `issuer`       the trusted IAM issuer this deployment authenticates against
 *                    (`config.issuer` or the validated discovery metadata);
 *   - `ownerSubject` the signed-in person who entered it (existing check).
 *
 * The gateway address is not a binding anchor. Where a Key is sent is decided by
 * the enterprise configuration alone (see `resolveTargetBaseURL`), so a gateway
 * migration — the gateway service reachable under a new address and still
 * accepting the Keys it issued — is a configuration change that no employee has
 * to act on: the Key entered under the old address is sent to the new one
 * (issue #910). A record still has to carry the address it was entered for,
 * because without an enterprise preset that stored address is the only target
 * there is.
 *
 * Records written before the binding existed (version 1 and 2) cannot prove any
 * of this, so they are reported as unbound and the Key is never sent until the
 * person re-enters it once. Nothing here is inferred from the grant or from a
 * discovery document: a pin must come from normalized configuration or from
 * data this instance validated.
 *
 * The evaluation is pure and total: every input combination yields either
 * `bound: true` or a stable reason. Callers translate the reason into an error
 * code and a user-facing prompt; they never re-derive the comparison.
 */

/** Version that carries the full binding; earlier versions cannot prove it. */
export const BOUND_RECORD_VERSION = 3;

export const BINDING_REASONS = Object.freeze({
  LEGACY_UNBOUND: 'legacy-unbound',
  ISSUER_MISSING: 'issuer-missing',
  ISSUER_CHANGED: 'issuer-changed',
  ADDRESS_MISSING: 'address-missing',
});

const nonEmpty = value => typeof value === 'string' && value.length > 0;

/**
 * @param {object} input
 * @param {object|undefined} input.credential stored record payload
 * @param {string} [input.expectedIssuer] trusted issuer known to this instance
 * @returns {{ bound: boolean, reason?: string }}
 */
export function evaluateGatewayBinding(input = {}) {
  const { credential, expectedIssuer } = input;
  if (!credential || typeof credential !== 'object' || Array.isArray(credential)) {
    return { bound: false, reason: BINDING_REASONS.LEGACY_UNBOUND };
  }
  // A record without the bound version cannot prove the issuer, even if the
  // field was hand-added: the write generation that produced it was not checked
  // against this binding.
  if (credential.version !== BOUND_RECORD_VERSION) {
    return { bound: false, reason: BINDING_REASONS.LEGACY_UNBOUND };
  }
  if (!nonEmpty(credential.issuer)) {
    return { bound: false, reason: BINDING_REASONS.ISSUER_MISSING };
  }
  if (!nonEmpty(expectedIssuer) || credential.issuer !== expectedIssuer) {
    return { bound: false, reason: BINDING_REASONS.ISSUER_CHANGED };
  }
  if (!nonEmpty(credential.baseURL)) {
    return { bound: false, reason: BINDING_REASONS.ADDRESS_MISSING };
  }
  // The stored address belongs to the record; it is not compared. The
  // enterprise configuration decides the target, and a change of target is not
  // a reason to ask every employee for the same Key again (issue #910).
  return { bound: true };
}

/**
 * The address a personal Key may be sent to. The authoritative enterprise
 * address wins whenever it is configured; a stored address never redefines the
 * target on its own. Returns `undefined` when neither exists, so the caller
 * fails closed instead of inventing one.
 */
export function resolveTargetBaseURL({ credentialBaseURL, authoritativeBaseURL } = {}) {
  if (nonEmpty(authoritativeBaseURL)) return authoritativeBaseURL;
  return nonEmpty(credentialBaseURL) ? credentialBaseURL : undefined;
}
