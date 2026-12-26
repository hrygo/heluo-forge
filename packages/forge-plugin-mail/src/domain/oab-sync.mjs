/**
 * Minimized enterprise directory (OAB) synchronization (`OabSyncAuthority`).
 *
 * Strictly stores ONLY `email`, `name`, `duty`, `dept`, `org_order`, `oab_id`, `updated_at`.
 * Explicitly discards `mobile`, phone numbers, and unbounded `raw_oab_json`.
 */
import { normalizeEmailAddress } from '../config.mjs';
import { appendAuditEvent } from './audit.mjs';
import { clearContactsCache } from './contacts-ranking.mjs';
import { toIsoUtc, withImmediateTransaction } from '../store/sqlite.mjs';

const inFlightByAccount = new Map();

function normalizeDeptPath(rawDept) {
  const parts = String(rawDept ?? '')
    .split(/[\\/]+/u)
    .map((part) => part.trim())
    .filter(Boolean);
  return parts.join('/');
}

/**
 * Sync OAB contacts for one account with single-in-flight protection.
 * Returns `{ started: true, syncedCount, updatedAt }` or `{ started: false, code }`.
 */
export async function syncOabContacts({
  db,
  accountId,
  transport,
  nowIso = toIsoUtc(),
  maxPages = 50,
}) {
  if (inFlightByAccount.has(accountId)) {
    return { started: false, code: 'RATE_LIMITED' };
  }
  if (!transport?.capabilities?.supportsOab || typeof transport.listDirectoryContacts !== 'function') {
    return { started: false, code: 'TRANSPORT_UNAVAILABLE' };
  }

  const run = (async () => {
    const collected = [];
    let completedFullSync = false;
    let cursor = null;
    for (let page = 0; page < maxPages; page += 1) {
      const response = await transport.listDirectoryContacts({ accountId, cursor });
      const items = Array.isArray(response?.items) ? response.items : [];
      for (const raw of items) {
        const parsed = normalizeEmailAddress(raw?.email);
        if (!parsed.ok) continue;
        // Data minimization: explicitly drop mobile / phone / raw_oab_json.
        const orgOrderRaw = Number(raw?.orgOrder ?? raw?.org_order ?? 0);
        collected.push({
          email: parsed.email,
          name: String(raw?.name ?? '').trim().slice(0, 120),
          duty: String(raw?.duty ?? '').trim().slice(0, 120),
          dept: normalizeDeptPath(raw?.dept).slice(0, 240),
          orgOrder: Number.isSafeInteger(orgOrderRaw) ? orgOrderRaw : 0,
          oabId: String(raw?.oabId ?? raw?.oab_id ?? '').trim().slice(0, 120),
        });
      }
      if (!response?.nextCursor || response.nextCursor === cursor) {
        completedFullSync = !response?.nextCursor;
        break;
      }
      cursor = response.nextCursor;
    }

    withImmediateTransaction(db, () => {
      const upsert = db.prepare(
        `INSERT INTO mail_oab_contact (account_id, email, name, duty, dept, org_order, oab_id, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(account_id, email) DO UPDATE SET
           name = excluded.name,
           duty = excluded.duty,
           dept = excluded.dept,
           org_order = excluded.org_order,
           oab_id = excluded.oab_id,
           updated_at = excluded.updated_at`,
      );
      for (const contact of collected) {
        upsert.run(
          accountId,
          contact.email,
          contact.name,
          contact.duty,
          contact.dept,
          contact.orgOrder,
          contact.oabId,
          nowIso,
        );
      }
      const syncedEmails = new Set(collected.map((c) => c.email));
      if (completedFullSync && syncedEmails.size > 0) {
        const existingRows = db.prepare('SELECT email FROM mail_oab_contact WHERE account_id = ?').all(accountId);
        const removeStmt = db.prepare('DELETE FROM mail_oab_contact WHERE account_id = ? AND email = ?');
        for (const row of existingRows) {
          if (!syncedEmails.has(row.email)) removeStmt.run(accountId, row.email);
        }
      }
      appendAuditEvent(db, {
        at: nowIso,
        accountId,
        actorEvent: 'user',
        action: 'oab.sync',
        outcome: 'ok',
        count: syncedEmails.size,
      });
      return syncedEmails.size;
    });

    clearContactsCache(accountId);
    const uniqueCount = new Set(collected.map((c) => c.email)).size;
    return { started: true, syncedCount: uniqueCount, updatedAt: nowIso };
  })();

  inFlightByAccount.set(accountId, run);
  try {
    return await run;
  } finally {
    inFlightByAccount.delete(accountId);
  }
}
