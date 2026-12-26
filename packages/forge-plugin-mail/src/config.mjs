/**
 * Mail plugin enterprise configuration validator and IAM email binding helpers.
 *
 * Pure module with no runtime env reads or filesystem access; imported by both
 * Host runtime and `scripts/build-employee-package.mjs`.
 */
import { createHash } from 'node:crypto';

const EMAIL_DOMAIN_RE = /^(?=.{3,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/u;
const EMAIL_LOCAL_RE = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/u;

function issue(path, message) {
  return { path, message };
}

/**
 * Parse and validate an enterprise `webmailUrl` (`https:` with no credentials).
 * Returns the parsed `URL` object or `null`.
 */
export function parseSecureWebmailUrl(raw) {
  if (typeof raw !== 'string' || raw.trim() === '') return null;
  let parsed;
  try {
    parsed = new URL(raw.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  if (parsed.username !== '' || parsed.password !== '') return null;
  return parsed;
}

/**
 * Validate `plugin.mail` enterprise configuration (`{ webmailUrl, emailDomain }`).
 * Matches the `{ value }` / `{ issues }` convention of sibling Forge plugins.
 */
export function validateEnterpriseConfig(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { issues: [issue([], 'must be an object')] };
  }
  const issues = [];
  for (const key of Object.keys(raw)) {
    if (key !== 'webmailUrl' && key !== 'emailDomain') {
      issues.push(issue([key], `unknown field "${key}"`));
    }
  }

  let webmailUrl = '';
  if (typeof raw.webmailUrl !== 'string' || raw.webmailUrl.trim() === '') {
    issues.push(issue(['webmailUrl'], 'is required'));
  } else {
    const trimmed = raw.webmailUrl.trim();
    let parsed;
    try {
      parsed = new URL(trimmed);
    } catch {
      issues.push(issue(['webmailUrl'], 'must be a valid URL'));
    }
    if (parsed) {
      if (parsed.protocol !== 'https:') {
        issues.push(issue(['webmailUrl'], 'must use https://'));
      }
      if (parsed.username !== '' || parsed.password !== '') {
        issues.push(issue(['webmailUrl'], 'must not contain credentials'));
      }
      if (parsed.search !== '' || parsed.hash !== '') {
        issues.push(issue(['webmailUrl'], 'must not contain query string or fragment'));
      }
      webmailUrl = trimmed.replace(/\/+$/u, '');
    }
  }

  let emailDomain = '';
  if (typeof raw.emailDomain !== 'string' || raw.emailDomain.trim() === '') {
    issues.push(issue(['emailDomain'], 'is required'));
  } else {
    const trimmed = raw.emailDomain.trim();
    if (trimmed.startsWith('@') || /\s/u.test(trimmed) || trimmed.includes('/') || trimmed.includes(':')) {
      issues.push(issue(['emailDomain'], 'must be a lowercase domain without @, whitespace, or path'));
    } else {
      const lowered = trimmed.toLowerCase();
      if (!EMAIL_DOMAIN_RE.test(lowered)) {
        issues.push(issue(['emailDomain'], 'must be a valid hostname domain'));
      } else {
        emailDomain = lowered;
      }
    }
  }

  if (issues.length > 0) return { issues };
  return { value: Object.freeze({ webmailUrl, emailDomain }) };
}

/**
 * Validate a single mailbox email address (syntax only, lowercased and trimmed).
 */
export function normalizeEmailAddress(raw) {
  if (typeof raw !== 'string') return { ok: false, reason: 'not-a-string' };
  const trimmed = raw.trim().toLowerCase();
  if (trimmed === '' || trimmed.length > 254 || /\s/u.test(trimmed)) {
    return { ok: false, reason: 'invalid-format' };
  }
  const parts = trimmed.split('@');
  if (parts.length !== 2) return { ok: false, reason: 'invalid-format' };
  const [local, domain] = parts;
  if (!local || local.length > 64 || local.startsWith('.') || local.endsWith('.') || local.includes('..') || !EMAIL_LOCAL_RE.test(local)) {
    return { ok: false, reason: 'invalid-local' };
  }
  if (!domain || !EMAIL_DOMAIN_RE.test(domain)) {
    return { ok: false, reason: 'invalid-domain' };
  }
  return { ok: true, email: trimmed };
}

/**
 * Validate an IAM UserInfo `email` against the configured enterprise `emailDomain`.
 */
export function normalizeCanonicalEmail(rawEmail, emailDomain) {
  if (typeof emailDomain !== 'string' || !EMAIL_DOMAIN_RE.test(emailDomain.trim().toLowerCase())) {
    return { ok: false, reason: 'config-missing' };
  }
  const domain = emailDomain.trim().toLowerCase();
  const parsed = normalizeEmailAddress(rawEmail);
  if (!parsed.ok) return { ok: false, reason: 'email-unmapped' };
  if (!parsed.email.endsWith(`@${domain}`)) {
    return { ok: false, reason: 'email-unmapped' };
  }
  return { ok: true, email: parsed.email };
}

/**
 * Compute deterministic 16-hex `accountHash = sha256(issuer:subject:canonicalEmail).slice(0, 16)`.
 */
export function computeAccountHash({ issuer, subject, canonicalEmail }) {
  const input = `${String(issuer ?? '')}:${String(subject ?? '')}:${String(canonicalEmail ?? '').trim().toLowerCase()}`;
  return createHash('sha256').update(input, 'utf8').digest('hex').slice(0, 16);
}

/**
 * Validate an IAM principal `{ issuer, subject }` (`040K §3`).
 */
export function isValidPrincipal(principal) {
  if (!principal || typeof principal !== 'object') return false;
  const { issuer, subject } = principal;
  if (typeof issuer !== 'string' || issuer.trim() === '' || /[\u0000-\u001f\u007f]/u.test(issuer)) return false;
  if (typeof subject !== 'string' || subject.trim() === '' || /[\u0000-\u001f\u007f]/u.test(subject)) return false;
  return true;
}
