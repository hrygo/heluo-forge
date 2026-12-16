import { isDeepStrictEqual } from 'node:util';
import { IamError } from './errors.mjs';
import { OidcError } from './oidc.mjs';
import { StoreError } from './store.mjs';

export { canonicalRecord, grantIdentity, refreshBaseId, sameSessionIdentity } from './session-identity.mjs';

export const SAFE_MESSAGES = Object.freeze({
  CRED_KEY_UNAVAILABLE: 'credential key is unavailable',
  CRED_DECRYPT_FAILED: 'credential authentication failed',
  IAM_UNCONFIGURED: 'IAM configuration is incomplete',
  IAM_CLIENT_AUTH_CONTEXT_INVALID: 'IAM client authentication context is invalid',
  IAM_CLIENT_AUTH_UNVERIFIED: 'IAM client authentication is not verified',
  IAM_CLIENT_AUTH_CHANGED: 'IAM client authentication changed',
  IAM_TRUSTED_OPEN_UNAVAILABLE: 'the desktop shell keeps no sign-in session to open a page in',
  IAM_TRUSTED_OPEN_INVALID: 'the trusted open request is not well-formed',
  IAM_TRUSTED_OPEN_PLUGIN_UNKNOWN: 'the employee package registered no trusted open for this plugin',
  IAM_TRUSTED_OPEN_NOT_ALLOWED: 'the address is not on an origin the employee package registered for this plugin',
  IAM_TRUSTED_OPEN_TIMEOUT: 'the desktop shell did not answer the trusted open in time',
  IAM_TRUSTED_OPEN_FAILED: 'the desktop shell could not open the trusted page',
  IAM_CREDENTIALS_UNAVAILABLE: 'credential storage is unavailable',
  IAM_ATOMIC_STORE_UNVERIFIED: 'credential storage atomicity is not trusted by this composition',
  IAM_GATEWAY_ATOMIC_UNVERIFIED: 'joint gateway credential storage is not trusted by this composition',
  IAM_GATEWAY_LEGACY_READ_ONLY: 'existing gateway credential data is read-only and was not changed',
  IAM_GATEWAY_CREDENTIAL_REBIND_REQUIRED: 'the saved gateway credential cannot be proven to belong to the current enterprise identity and must be entered again',
  IAM_GATEWAY_URL_MISMATCH: 'the requested gateway address does not match the configured address',
  IAM_GATEWAY_BINDING_INCOMPLETE: 'the gateway credential cannot be bound without a trusted issuer and target address',
  IAM_GATEWAY_CHANGED: 'gateway credential changed before this operation could commit',
  IAM_GATEWAY_WRITE_UNKNOWN: 'gateway credential write outcome is unknown; no automatic retry was attempted',
  IAM_CREDENTIALS_CLEAR_FAILED: 'credential storage could not be cleared',
  IAM_CALLBACK_UNAVAILABLE: 'IAM callback origin is unavailable',
  IAM_CALLBACK_PORT_UNAVAILABLE: 'the registered IAM callback port is not available',
  IAM_CALLBACK_BIND_FAILED: 'the IAM callback listener could not start',
  IAM_UNREACHABLE: 'IAM endpoint is unreachable',
  IAM_INVALID_GRANT: 'IAM authorization is no longer valid',
  IAM_REAUTH_REQUIRED: 'IAM sign-in is required again',
  IAM_RENEWAL_UNCONFIRMED: 'IAM token renewal outcome is unconfirmed',
  IAM_STATE_MISMATCH: 'IAM callback state does not match this attempt',
  IAM_ATTEMPT_EXPIRED: 'IAM sign-in attempt expired',
  IAM_ID_TOKEN_INVALID: 'IAM ID token is invalid',
  IAM_ID_TOKEN_SIGNATURE: 'IAM ID token signature is invalid',
  IAM_ID_TOKEN_AUDIENCE: 'IAM ID token audience does not match',
  IAM_ID_TOKEN_ISSUER: 'IAM ID token issuer does not match',
  IAM_DISCOVERY_ISSUER_MISMATCH: 'IAM discovery issuer does not match configuration',
  IAM_GRANT_CONTEXT_MISMATCH: 'IAM grant issuer context is unverified or does not match the configured issuer, client or resource',
  IAM_REVOCATION_FAILED: 'IAM local session ended but token revocation was rejected',
  IAM_REVOCATION_UNKNOWN: 'IAM local session ended but token revocation is unconfirmed',
  IAM_ID_TOKEN_NONCE: 'IAM ID token nonce does not match',
  IAM_ID_TOKEN_EXPIRED: 'IAM ID token is expired',
  IAM_ID_TOKEN_ISSUED_AT: 'IAM ID token was issued outside this device clock\'s tolerance',
  IAM_ID_TOKEN_NOT_BEFORE: 'IAM ID token is not valid yet for this device clock',
  IAM_REFRESH_TOKEN_MISSING: 'IAM token response has no refresh token',
  IAM_REFRESH_SUBJECT_MISMATCH: 'IAM refresh response changed the subject',
});

export function sameGrantIgnoringRefreshMarker(left, right) {
  const { refreshOperation: ignoredLeft, ...leftBase } = left;
  const { refreshOperation: ignoredRight, ...rightBase } = right;
  return isDeepStrictEqual(leftBase, rightBase);
}

export function nowIso(now) {
  return new Date(now).toISOString();
}

// ID tokens are minted by another clock, and both verification paths (the
// sign-in callback and the refresh) read the same two windows.
//
// `iat` may lie up to 300 s in the local future. The enterprise issuer's
// recorded tokens grant a slow client that window (`nbf` is 300 s before
// `iat`), so under that rule a device without time sync that runs minutes
// behind still signs in; an issuer that does not back-date `nbf` still fails
// such a device on `nbf`. This is the only direction that is wider than
// before: signature, `nonce` and PKCE are untouched on the sign-in path, and
// a refresh response reaches this process only as the answer to its own
// authenticated request.
//
// Everything else keeps the 60 s skew. `nbf` is the issuer's own "not before"
// and is not accepted any earlier; expiry is not accepted any longer, which a
// device that runs behind never needs and a refresh response, carrying no
// nonce, could not justify. A clock that is far off is still rejected and
// surfaces as one of the clock codes.
export const ID_TOKEN_CLOCK_SKEW_SECONDS = 60;
export const ID_TOKEN_ISSUED_AT_SKEW_SECONDS = 300;

// One refresh may take this long before it must be treated as unknown; the same
// bound applies where a pending marker's deadline is computed and where a
// revoke call is capped.
export const REFRESH_TIMEOUT_MS = 5000;

// A background refresh that just ran must not be retried by the next sync.
export const AUTO_REFRESH_BACKOFF_MS = 30000;

// SQLite has already waited for the lock before reporting a read timeout.
export const CREDENTIAL_READ_BACKOFF_MS = 1000;

// A wall clock that moved further than the monotonic clock by more than this is
// the signature of a suspended host, not of normal scheduling jitter.
export const RESUME_JUMP_MS = 30000;

export function addSeconds(now, seconds) {
  return new Date(now + seconds * 1000).toISOString();
}

export function tokenErrorMessage(error) {
  if (error instanceof OidcError) {
    if (error.code === 'IAM_HTTP_ERROR' && error.details?.oauthError === 'invalid_grant') {
      return 'IAM_INVALID_GRANT';
    }
    return error.code;
  }
  if (error instanceof IamError) return error.code;
  if (error instanceof StoreError) return error.code;
  return 'IAM_INTERNAL';
}

export function safeMessage(code) {
  return SAFE_MESSAGES[code] ?? 'IAM operation failed';
}
