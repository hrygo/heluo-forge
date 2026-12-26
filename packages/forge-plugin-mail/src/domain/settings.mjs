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
});

const SETTING_BOUNDS = Object.freeze({
  syncIntervalSec: Object.freeze({ min: 15, max: 3600, column: 'sync_interval_sec' }),
  oabSyncIntervalSec: Object.freeze({ min: 3600, max: 86400, column: 'oab_sync_interval_sec' }),
  undoDelayMs: Object.freeze({ min: 0, max: 10000, column: 'undo_delay_ms' }),
});

export function getSettings(db, accountId) {
  const row = db.prepare(
    `SELECT sync_interval_sec AS syncIntervalSec,
            oab_sync_interval_sec AS oabSyncIntervalSec,
            undo_delay_ms AS undoDelayMs,
            updated_at AS updatedAt
     FROM mail_settings
     WHERE account_id = ?`,
  ).get(accountId);
  if (!row) {
    return { ...DEFAULT_SETTINGS, updatedAt: null };
  }
  return {
    syncIntervalSec: Number(row.syncIntervalSec),
    oabSyncIntervalSec: Number(row.oabSyncIntervalSec),
    undoDelayMs: Number(row.undoDelayMs),
    updatedAt: row.updatedAt,
  };
}

export function updateSettings(db, { accountId, patch, nowIso = toIsoUtc() }) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new MailError('INVALID_INPUT');
  }
  for (const key of Object.keys(patch)) {
    if (!Object.hasOwn(SETTING_BOUNDS, key)) {
      throw new MailError('INVALID_INPUT', { details: { field: key } });
    }
    const val = patch[key];
    const bounds = SETTING_BOUNDS[key];
    if (typeof val !== 'number' || !Number.isSafeInteger(val) || val < bounds.min || val > bounds.max) {
      throw new MailError('INVALID_INPUT', { details: { field: key } });
    }
  }

  return withImmediateTransaction(db, () => {
    const current = getSettings(db, accountId);
    const next = {
      syncIntervalSec: patch.syncIntervalSec ?? current.syncIntervalSec,
      oabSyncIntervalSec: patch.oabSyncIntervalSec ?? current.oabSyncIntervalSec,
      undoDelayMs: patch.undoDelayMs ?? current.undoDelayMs,
    };
    db.prepare(
      `INSERT INTO mail_settings (account_id, sync_interval_sec, oab_sync_interval_sec, undo_delay_ms, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(account_id) DO UPDATE SET
         sync_interval_sec = excluded.sync_interval_sec,
         oab_sync_interval_sec = excluded.oab_sync_interval_sec,
         undo_delay_ms = excluded.undo_delay_ms,
         updated_at = excluded.updated_at`,
    ).run(accountId, next.syncIntervalSec, next.oabSyncIntervalSec, next.undoDelayMs, nowIso);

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
