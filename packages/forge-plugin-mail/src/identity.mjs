/**
 * Single source of truth for live IAM session validation and canonical mailbox
 * account resolution across Host routes, keepalive, and session-change handlers.
 */
import { computeAccountHash, isValidPrincipal, normalizeCanonicalEmail } from './config.mjs';
import { MailError } from './transport/error-map.mjs';

/**
 * Parse an IAM session `accessExpiresAt` (epoch ms number or ISO timestamp string).
 * Returns `null` when absent (no expiry field), or `NaN` when malformed/non-finite
 * so callers can fail closed.
 *
 * @param {unknown} value
 * @returns {number | null}
 */
export function parseSessionExpiry(value) {
  if (value === undefined || value === null) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : Number.NaN;
  if (typeof value === 'string') return Date.parse(value);
  return Number.NaN;
}

/**
 * Validate a live IAM session synchronously.
 * Returns the validated `{ issuer, subject, employeeScope }` or `null` if denied/expired.
 *
 * @param {object | null | undefined} iam
 * @param {() => number} clock
 */
function readLivePrincipal(iam, clock) {
  if (!iam || typeof iam.getSession !== 'function') return null;
  let session;
  try {
    session = iam.getSession();
  } catch {
    return null;
  }
  if (!session || session.status !== 'ready' || session.signedIn !== true) return null;
  const expiresAt = parseSessionExpiry(session.accessExpiresAt);
  if (expiresAt !== null && (!Number.isFinite(expiresAt) || expiresAt <= clock())) return null;
  if (!isValidPrincipal(session.principal)) return null;
  const { issuer, subject } = session.principal;
  return { issuer, subject, employeeScope: `${issuer}:${subject}` };
}

function buildBoundIdentity({ issuer, subject, employeeScope, canonicalEmail }) {
  const accountHash = computeAccountHash({ issuer, subject, canonicalEmail });
  return {
    ok: true,
    issuer,
    subject,
    employeeScope,
    canonicalEmail,
    accountHash,
    accountId: `acc_${accountHash}`,
    identityKey: `${issuer}:${subject}:${canonicalEmail}`,
  };
}

/**
 * Synchronous live IAM account resolver for keepalive and `iam/session-changed`.
 * Returns `null` whenever IAM session is absent/expired, mail config is missing,
 * or the user's email is unmapped.
 */
export function resolveLiveIamAccount({ iam, mailConfig, clock = () => Date.now() }) {
  const principal = readLivePrincipal(iam, clock);
  if (!principal) return null;
  if (!mailConfig || !mailConfig.webmailUrl || !mailConfig.emailDomain) return null;

  let profile = null;
  if (typeof iam.getIdentityProfile === 'function') {
    try {
      profile = iam.getIdentityProfile();
    } catch {
      profile = null;
    }
  }
  const emailCheck = normalizeCanonicalEmail(profile?.email, mailConfig.emailDomain);
  if (!emailCheck.ok) return null;
  return buildBoundIdentity({ ...principal, canonicalEmail: emailCheck.email });
}

/**
 * Authoritative async IAM identity resolver for `/mail/v1` HTTP routes.
 * Throws `MailError('IAM_DENIED', { status: 401 })` when the live IAM session
 * is missing, signed out, expired, or has an invalid principal.
 */
export async function resolveIamIdentity({ getIam, getMailConfig, clock = () => Date.now() }) {
  const iam = typeof getIam === 'function' ? getIam() : null;
  const principal = readLivePrincipal(iam, clock);
  if (!principal) {
    throw new MailError('IAM_DENIED', { status: 401 });
  }

  const mailConfig = typeof getMailConfig === 'function' ? getMailConfig() : null;
  if (!mailConfig || !mailConfig.webmailUrl || !mailConfig.emailDomain) {
    return {
      ok: false,
      reason: 'config-missing',
      ...principal,
      canonicalEmail: null,
      accountHash: null,
    };
  }

  let profile = null;
  if (typeof iam.getIdentityProfile === 'function') {
    try {
      profile = iam.getIdentityProfile();
    } catch {
      profile = null;
    }
  }
  if ((!profile || !profile.email) && typeof iam.resolveIdentityProfile === 'function') {
    try {
      profile = await iam.resolveIdentityProfile();
    } catch {
      profile = null;
    }
  }

  const emailCheck = normalizeCanonicalEmail(profile?.email, mailConfig.emailDomain);
  if (!emailCheck.ok) {
    return {
      ok: false,
      reason: emailCheck.reason === 'config-missing' ? 'config-missing' : 'email-unmapped',
      ...principal,
      canonicalEmail: null,
      accountHash: null,
    };
  }

  return buildBoundIdentity({ ...principal, canonicalEmail: emailCheck.email });
}
