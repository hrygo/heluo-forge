/**
 * Local user settings authority (`mail_settings`).
 * Strictly validates bounds and rejects unknown keys (never exposes a DLP toggle).
 */
import { MailError } from '../transport/error-map.mjs';
import { toIsoUtc, withImmediateTransaction } from '../store/sqlite.mjs';
import { appendAuditEvent } from './audit.mjs';

export const DEFAULT_SETTINGS = Object.freeze({
  syncIntervalSec: 60,
  oabSyncIntervalSec: 21600,
  undoDelayMs: 4500,
  signatureText: '',
  internalDomains: Object.freeze([]),
});

const SETTING_BOUNDS = Object.freeze({
  syncIntervalSec: Object.freeze({ min: 15, max: 3600 }),
  oabSyncIntervalSec: Object.freeze({ min: 3600, max: 86400 }),
  undoDelayMs: Object.freeze({ min: 0, max: 10000 }),
});

const ALLOWED_KEYS = new Set(['syncIntervalSec', 'oabSyncIntervalSec', 'undoDelayMs', 'signatureText', 'internalDomains']);
const DOMAIN_SUFFIX_RE = /^[a-z0-9.-]+\.[a-z]{2,}$/u;

function normalizeSignature(raw) {
  if (raw === null || raw === undefined) return '';
  if (typeof raw !== 'string') throw new MailError('INVALID_INPUT', { details: { field: 'signatureText' } });
  const trimmed = raw.replace(/\r\n/gu, '\n').trim();
  if (trimmed.length > 2000) throw new MailError('INVALID_INPUT', { details: { field: 'signatureText' } });
  return trimmed;
}

function normalizeInternalDomains(raw) {
  if (raw === null || raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > 32) {
    throw new MailError('INVALID_INPUT', { details: { field: 'internalDomains' } });
  }
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    if (typeof item !== 'string') throw new MailError('INVALID_INPUT', { details: { field: 'internalDomains' } });
    const clean = item.trim().toLowerCase().replace(/^\./u, '');
    if (!clean) continue;
    if (clean.length > 120 || !DOMAIN_SUFFIX_RE.test(clean) || clean.includes('..')) {
      throw new MailError('INVALID_INPUT', { details: { field: 'internalDomains' } });
    }
    if (!seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

function parseDomainsJson(raw) {
  try {
    const parsed = JSON.parse(String(raw ?? '[]'));
    return Array.isArray(parsed) ? parsed.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function getSettings(db, accountId) {
  const row = db.prepare(
    `SELECT sync_interval_sec AS syncIntervalSec,
            oab_sync_interval_sec AS oabSyncIntervalSec,
            undo_delay_ms AS undoDelayMs,
            signature_text AS signatureText,
            internal_domains_json AS internalDomainsJson,
            updated_at AS updatedAt
     FROM mail_settings
     WHERE account_id = ?`,
  ).get(accountId);
  if (!row) {
    return {
      syncIntervalSec: DEFAULT_SETTINGS.syncIntervalSec,
      oabSyncIntervalSec: DEFAULT_SETTINGS.oabSyncIntervalSec,
      undoDelayMs: DEFAULT_SETTINGS.undoDelayMs,
      signatureText: '',
      internalDomains: [],
      updatedAt: null,
    };
  }
  return {
    syncIntervalSec: Number(row.syncIntervalSec),
    oabSyncIntervalSec: Number(row.oabSyncIntervalSec),
    undoDelayMs: Number(row.undoDelayMs),
    signatureText: String(row.signatureText ?? ''),
    internalDomains: parseDomainsJson(row.internalDomainsJson),
    updatedAt: row.updatedAt,
  };
}

export function updateSettings(db, { accountId, patch, nowIso = toIsoUtc() }) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new MailError('INVALID_INPUT');
  }
  for (const key of Object.keys(patch)) {
    if (!ALLOWED_KEYS.has(key)) {
      throw new MailError('INVALID_INPUT', { details: { field: key } });
    }
    if (Object.hasOwn(SETTING_BOUNDS, key)) {
      const val = patch[key];
      const bounds = SETTING_BOUNDS[key];
      if (typeof val !== 'number' || !Number.isSafeInteger(val) || val < bounds.min || val > bounds.max) {
        throw new MailError('INVALID_INPUT', { details: { field: key } });
      }
    }
  }

  return withImmediateTransaction(db, () => {
    const current = getSettings(db, accountId);
    const next = {
      syncIntervalSec: patch.syncIntervalSec ?? current.syncIntervalSec,
      oabSyncIntervalSec: patch.oabSyncIntervalSec ?? current.oabSyncIntervalSec,
      undoDelayMs: patch.undoDelayMs ?? current.undoDelayMs,
      signatureText: patch.signatureText !== undefined ? normalizeSignature(patch.signatureText) : current.signatureText,
      internalDomains: patch.internalDomains !== undefined ? normalizeInternalDomains(patch.internalDomains) : current.internalDomains,
    };
    db.prepare(
      `INSERT INTO mail_settings (
         account_id, sync_interval_sec, oab_sync_interval_sec, undo_delay_ms,
         signature_text, internal_domains_json, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(account_id) DO UPDATE SET
         sync_interval_sec = excluded.sync_interval_sec,
         oab_sync_interval_sec = excluded.oab_sync_interval_sec,
         undo_delay_ms = excluded.undo_delay_ms,
         signature_text = excluded.signature_text,
         internal_domains_json = ?,
         updated_at = excluded.updated_at`,
    ).run(
      accountId,
      next.syncIntervalSec,
      next.oabSyncIntervalSec,
      next.undoDelayMs,
      next.signatureText,
      JSON.stringify(next.internalDomains),
      nowIso,
      JSON.stringify(next.internalDomains),
    );

    appendAuditEvent(db, {
      at: nowIso,
      accountId,
      actorEvent: 'user',
      action: 'settings.update',
      outcome: 'ok',
    });

    return { ...next, updatedAt: nowIso };
  });
}
