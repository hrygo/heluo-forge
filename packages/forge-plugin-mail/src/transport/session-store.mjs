/**
 * Encrypted Host session store backed by independent `ctx.inject(['credentials'])`
 * (`CORP-DSH-DESIGN-040K §5.2`, `M2-A1`).
 *
 * Security invariants:
 * - Stores `{ version: 1, sid, cookieString, auth, canonicalEmail, updatedAt }` as
 *   one non-empty JSON string under `mail_session_<accountHash>`.
 * - Zero mailbox password storage; zero writes to business SQLite.
 * - Missing version, unknown version, malformed JSON, or decryption error fails closed
 *   without auto-clearing the stored credential.
 */

export const SESSION_SCHEMA_VERSION = 1;
export const MAX_SESSION_JSON_BYTES = 64 * 1024;
const ACCOUNT_HASH_RE = /^[a-f0-9]{16}$/u;

export function sessionCredentialRef(accountHash) {
  if (typeof accountHash !== 'string' || !ACCOUNT_HASH_RE.test(accountHash)) {
    throw new Error('MAIL_SESSION_INVALID_ACCOUNT_HASH');
  }
  return `mail_session_${accountHash}`;
}

const MAX_OWNER_EMAILS = 16;

function normalizeOwnerEmails(raw) {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_OWNER_EMAILS) return null;
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    if (typeof item !== 'string') return null;
    const trimmed = item.trim().toLowerCase();
    if (!trimmed || !trimmed.includes('@')) return null;
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  return out.length > 0 ? Object.freeze(out) : null;
}

function validateSessionRecord(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (value.version !== SESSION_SCHEMA_VERSION) return null;
  if (typeof value.sid !== 'string' || value.sid.trim() === '' || value.sid.length > 1024) return null;
  if (typeof value.cookieString !== 'string' || value.cookieString.trim() === '' || value.cookieString.length > 32 * 1024) return null;
  if (value.auth !== null && value.auth !== undefined && typeof value.auth !== 'string') return null;
  if (typeof value.canonicalEmail !== 'string' || !value.canonicalEmail.includes('@')) return null;
  if (typeof value.updatedAt !== 'string' || Number.isNaN(Date.parse(value.updatedAt))) return null;
  let ownerEmails;
  if (value.ownerEmails !== undefined) {
    ownerEmails = normalizeOwnerEmails(value.ownerEmails);
    if (!ownerEmails) return null;
  }
  const record = {
    version: SESSION_SCHEMA_VERSION,
    sid: value.sid,
    cookieString: value.cookieString,
    auth: value.auth ?? null,
    canonicalEmail: value.canonicalEmail.trim().toLowerCase(),
    updatedAt: value.updatedAt,
  };
  if (ownerEmails !== undefined) {
    record.ownerEmails = ownerEmails;
  }
  return Object.freeze(record);
}

function readCredentialApi(credentials) {
  if (!credentials) return null;
  if (typeof credentials.resolve === 'function' && typeof credentials.set === 'function') {
    return {
      get: async (ref) => {
        const resolved = await credentials.resolve(ref);
        if (resolved === undefined || resolved === null) return undefined;
        if (typeof resolved === 'object' && !Array.isArray(resolved) && 'value' in resolved) {
          return resolved.value;
        }
        return resolved;
      },
      set: (ref, value) => credentials.set(ref, value),
      delete: typeof credentials.unset === 'function' ? (ref) => credentials.unset(ref) : null,
    };
  }
  return null;
}

/**
 * Create a session store around an independent `ctx.credentials` getter.
 *
 * @param {{getCredentials: () => object | null}} options
 */
export function createMailSessionStore({ getCredentials }) {
  return {
    async read(accountHash) {
      const ref = sessionCredentialRef(accountHash);
      const api = readCredentialApi(getCredentials());
      if (!api) return { status: 'unavailable', reason: 'credentials-missing', session: null };
      let raw;
      try {
        raw = await api.get(ref);
      } catch {
        return { status: 'unavailable', reason: 'decrypt-failed', session: null };
      }
      if (raw === undefined || raw === null || raw === '') {
        return { status: 'absent', session: null };
      }
      if (typeof raw !== 'string' || Buffer.byteLength(raw, 'utf8') > MAX_SESSION_JSON_BYTES) {
        return { status: 'unavailable', reason: 'corrupted', session: null };
      }
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch {
        return { status: 'unavailable', reason: 'corrupted', session: null };
      }
      const validated = validateSessionRecord(parsed);
      if (!validated) {
        return { status: 'unavailable', reason: 'schema-invalid', session: null };
      }
      return { status: 'ok', session: validated };
    },

    async write(accountHash, record) {
      const ref = sessionCredentialRef(accountHash);
      const api = readCredentialApi(getCredentials());
      if (!api) return { ok: false, reason: 'credentials-missing' };
      const validated = validateSessionRecord({
        version: SESSION_SCHEMA_VERSION,
        sid: record?.sid,
        cookieString: record?.cookieString,
        auth: record?.auth ?? null,
        canonicalEmail: record?.canonicalEmail,
        updatedAt: record?.updatedAt ?? new Date().toISOString(),
        ...(record?.ownerEmails !== undefined ? { ownerEmails: record.ownerEmails } : {}),
      });
      if (!validated) return { ok: false, reason: 'invalid-session' };
      const serialized = JSON.stringify(validated);
      if (serialized.length === 0 || Buffer.byteLength(serialized, 'utf8') > MAX_SESSION_JSON_BYTES) {
        return { ok: false, reason: 'too-large' };
      }
      try {
        await api.set(ref, serialized);
        return { ok: true, session: validated };
      } catch {
        return { ok: false, reason: 'write-failed' };
      }
    },

    async remove(accountHash) {
      const ref = sessionCredentialRef(accountHash);
      const api = readCredentialApi(getCredentials());
      if (!api?.delete) return false;
      try {
        await api.delete(ref);
        return true;
      } catch {
        return false;
      }
    },
  };
}
