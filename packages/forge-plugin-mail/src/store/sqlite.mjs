/**
 * SQLite store lifecycle for `@heluo/forge-plugin-mail` using Node's built-in `node:sqlite`.
 */
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import {
  ACCOUNT_PURGE_ORDER,
  ensureFtsTable,
  migrateV1ToV2,
  migrateV2ToV3,
  migrateV3ToV4,
  migrateV4ToV5,
  migrateV5ToV6,
  migrateV6ToV7,
  migrateV7ToV8,
  migrateV8ToV9,
  migrateV9ToV10,
  migrateV10ToV11,
  migrateV11ToV12,
  migrateV12ToV13,
  SCHEMA_V1_DDL,
  SCHEMA_VERSION,
} from './migrations.mjs';

export class MailStoreError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'MailStoreError';
    this.code = code;
  }
}

const txDepthMap = new WeakMap();
const dbAttachmentCleanupMap = new WeakMap();

export function registerAccountAttachmentCleanup(db, fn) {
  if (db && typeof fn === 'function') dbAttachmentCleanupMap.set(db, fn);
}

function runAccountAttachmentCleanup(db, accountId) {
  const fn = dbAttachmentCleanupMap.get(db);
  if (typeof fn === 'function') {
    try {
      fn(accountId);
    } catch {
      // Best-effort filesystem cleanup after DB state update.
    }
  }
}

/**
 * Format an epoch millisecond timestamp as fixed-width ISO-8601 UTC (`YYYY-MM-DDTHH:MM:SS.sssZ`).
 */
export function toIsoUtc(ms = Date.now()) {
  return new Date(ms).toISOString();
}

/**
 * Open (or create) the plugin SQLite database and apply required PRAGMAs.
 *
 * @param {string} dbPath file path or `:memory:`
 * @returns {DatabaseSync}
 */
export function openMailDatabase(dbPath) {
  if (dbPath !== ':memory:') {
    mkdirSync(dirname(dbPath), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  if (dbPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec('PRAGMA synchronous = NORMAL;');
  migrateDatabase(db);
  return db;
}

/**
 * Run a synchronous function inside a `BEGIN IMMEDIATE` transaction.
 * Supports safe nesting via savepoints so domain helpers compose atomically.
 *
 * @template T
 * @param {DatabaseSync} db
 * @param {() => T} fn
 * @returns {T}
 */
export function withImmediateTransaction(db, fn) {
  const depth = txDepthMap.get(db) ?? 0;
  if (depth === 0) {
    db.exec('BEGIN IMMEDIATE;');
    txDepthMap.set(db, 1);
    try {
      const result = fn();
      db.exec('COMMIT;');
      return result;
    } catch (error) {
      try {
        db.exec('ROLLBACK;');
      } catch {
        // Preserve original error.
      }
      throw error;
    } finally {
      txDepthMap.set(db, 0);
    }
  }
  const savepoint = `fmail_sp_${depth}`;
  db.exec(`SAVEPOINT ${savepoint};`);
  txDepthMap.set(db, depth + 1);
  try {
    const result = fn();
    db.exec(`RELEASE SAVEPOINT ${savepoint};`);
    return result;
  } catch (error) {
    try {
      db.exec(`ROLLBACK TO SAVEPOINT ${savepoint};`);
      db.exec(`RELEASE SAVEPOINT ${savepoint};`);
    } catch {
      // Preserve original error.
    }
    throw error;
  } finally {
    txDepthMap.set(db, depth);
  }
}

/**
 * Read `schema_version` from `mail_meta`, apply forward migrations idempotently,
 * and reject databases created by a newer schema version.
 *
 * @param {DatabaseSync} db
 * @returns {number}
 */
export function migrateDatabase(db) {
  return withImmediateTransaction(db, () => {
    const metaExists = db.prepare(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'mail_meta'",
    ).get();

    let currentVersion = 0;
    if (metaExists) {
      const row = db.prepare("SELECT value FROM mail_meta WHERE key = 'schema_version'").get();
      if (row !== undefined) {
        const parsed = Number(row.value);
        if (!Number.isSafeInteger(parsed) || parsed < 0 || String(parsed) !== String(row.value)) {
          throw new MailStoreError('MAIL_SCHEMA_VERSION_UNSUPPORTED', 'unsupported mail schema version');
        }
        currentVersion = parsed;
      }
    }

    if (currentVersion > SCHEMA_VERSION) {
      throw new MailStoreError(
        'MAIL_SCHEMA_VERSION_UNSUPPORTED',
        `database schema version ${currentVersion} is newer than supported ${SCHEMA_VERSION}`,
      );
    }

    if (currentVersion < SCHEMA_VERSION) {
      db.exec(SCHEMA_V1_DDL);
      migrateV1ToV2(db);
      migrateV2ToV3(db);
      migrateV3ToV4(db);
      migrateV4ToV5(db);
      migrateV5ToV6(db);
      migrateV6ToV7(db);
      migrateV7ToV8(db);
      migrateV8ToV9(db);
      migrateV9ToV10(db);
      migrateV10ToV11(db);
      migrateV11ToV12(db);
      migrateV12ToV13(db);
      ensureFtsTable(db);
      backfillFtsIfEmpty(db);
      db.prepare(
        "INSERT INTO mail_meta (key, value) VALUES ('schema_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      ).run(String(SCHEMA_VERSION));
    } else {
      // Ensure idempotency even if called on an already migrated v13 DB.
      db.exec(SCHEMA_V1_DDL);
      migrateV1ToV2(db);
      migrateV2ToV3(db);
      migrateV3ToV4(db);
      migrateV4ToV5(db);
      migrateV5ToV6(db);
      migrateV6ToV7(db);
      migrateV7ToV8(db);
      migrateV8ToV9(db);
      migrateV9ToV10(db);
      migrateV10ToV11(db);
      migrateV11ToV12(db);
      migrateV12ToV13(db);
      ensureFtsTable(db);
      backfillFtsIfEmpty(db);
    }

    return SCHEMA_VERSION;
  });
}

function backfillFtsIfEmpty(db) {
  try {
    const ftsTable = db.prepare(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'mail_message_fts'",
    ).get();
    if (!ftsTable) return;
    const ftsCount = Number(db.prepare('SELECT COUNT(*) AS c FROM mail_message_fts').get()?.c ?? 0);
    if (ftsCount > 0) return;
    const cleanCount = Number(db.prepare("SELECT COUNT(*) AS c FROM mail_message WHERE spam_state = 'clean'").get()?.c ?? 0);
    if (cleanCount === 0) return;
    db.prepare(
      `INSERT INTO mail_message_fts (account_id, message_id, subject, from_name, from_addr, snippet, body_text)
       SELECT account_id, message_id, COALESCE(subject, ''), COALESCE(from_name, ''),
              COALESCE(from_addr, ''), COALESCE(snippet, ''), COALESCE(body_text, '')
       FROM mail_message
       WHERE spam_state = 'clean'`,
    ).run();
  } catch {
    // FTS5 unavailable in runtime SQLite build; search degrades cleanly to LIKE.
  }
}

/**
 * Read-only check verifying an active local `account_binding` exists for the exact
 * `(accountId, employeeScope, mailboxEmail)` tuple without mutating the database.
 */
export function hasActiveLocalBinding(db, { accountId, employeeScope, mailboxEmail }) {
  if (!db || !accountId || !employeeScope || !mailboxEmail) return false;
  const normalizedEmail = String(mailboxEmail).trim().toLowerCase();
  const row = db.prepare(
    'SELECT employee_scope, mailbox_email, active FROM account_binding WHERE account_id = ?',
  ).get(accountId);
  return Boolean(
    row
    && row.active === 1
    && row.employee_scope === employeeScope
    && row.mailbox_email === normalizedEmail,
  );
}

/**
 * Atomically ensure an `account_binding`, its default `ready` empty protected
 * recipient policy (`version = 1`), and default `mail_settings` row.
 */
export function ensureAccountBinding(db, { accountId, employeeScope, mailboxEmail, nowIso = toIsoUtc() }) {
  return withImmediateTransaction(db, () => {
    const normalizedEmail = String(mailboxEmail).trim().toLowerCase();
    const existing = db.prepare(
      'SELECT account_id, employee_scope, mailbox_email, active FROM account_binding WHERE account_id = ?',
    ).get(accountId);
    if (!existing) {
      db.prepare(
        `INSERT INTO account_binding (account_id, employee_scope, mailbox_email, bound_at, active, unbound_at)
         VALUES (?, ?, ?, ?, 1, NULL)`,
      ).run(accountId, employeeScope, normalizedEmail, nowIso);
    } else if (existing.active !== 1) {
      db.prepare(
        'UPDATE account_binding SET active = 1, unbound_at = NULL, employee_scope = ?, mailbox_email = ?, bound_at = ? WHERE account_id = ?',
      ).run(employeeScope, normalizedEmail, nowIso, accountId);
    } else if (existing.employee_scope !== employeeScope || existing.mailbox_email !== normalizedEmail) {
      throw new MailStoreError('ACCOUNT_BINDING_MISMATCH', 'Active account binding does not match principal identity');
    }

    db.prepare(
      `INSERT OR IGNORE INTO mail_protected_policy (account_id, status, version, recipients_json, updated_at)
       VALUES (?, 'ready', 1, '[]', ?)`,
    ).run(accountId, nowIso);

    db.prepare(
      `INSERT OR IGNORE INTO mail_settings (account_id, sync_interval_sec, oab_sync_interval_sec, undo_delay_ms, updated_at)
       VALUES (?, 60, 21600, 4500, ?)`,
    ).run(accountId, nowIso);

    return db.prepare('SELECT * FROM account_binding WHERE account_id = ?').get(accountId);
  });
}

/**
 * Soft-unbind an account without deleting historical mail/draft/evidence records.
 */
export function softUnbindAccount(db, accountId, nowIso = toIsoUtc()) {
  const outcome = withImmediateTransaction(db, () => {
    const res = db.prepare(
      'UPDATE account_binding SET active = 0, unbound_at = ? WHERE account_id = ?',
    ).run(nowIso, accountId);
    return { updated: Number(res.changes ?? 0) > 0 };
  });
  if (outcome.updated) runAccountAttachmentCleanup(db, accountId);
  return outcome;
}

/**
 * Permanently purge one account's local rows in strict reverse-topological
 * order inside one `BEGIN IMMEDIATE` transaction. Preserves `mail_audit_event`
 * unless `deleteAudit: true` is explicitly requested.
 */
export function purgeAccountData(db, accountId, { deleteAudit = false } = {}) {
  const deleted = withImmediateTransaction(db, () => {
    const counts = {};
    for (const table of ACCOUNT_PURGE_ORDER) {
      const res = db.prepare(`DELETE FROM ${table} WHERE account_id = ?`).run(accountId);
      counts[table] = Number(res.changes ?? 0);
    }
    try {
      const ftsExists = db.prepare(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'mail_message_fts'",
      ).get();
      if (ftsExists) {
        const res = db.prepare('DELETE FROM mail_message_fts WHERE account_id = ?').run(accountId);
        counts.mail_message_fts = Number(res.changes ?? 0);
      }
    } catch {
      // Optional FTS table may be unavailable.
    }
    if (deleteAudit) {
      const res = db.prepare('DELETE FROM mail_audit_event WHERE account_id = ?').run(accountId);
      counts.mail_audit_event = Number(res.changes ?? 0);
    }
    return counts;
  });
  runAccountAttachmentCleanup(db, accountId);
  return deleted;
}

/**
 * Close the database cleanly.
 */
export function closeMailDatabase(db) {
  if (db && typeof db.close === 'function') {
    db.close();
  }
}
