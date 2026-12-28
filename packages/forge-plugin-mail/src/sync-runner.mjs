/**
 * Per-account mailbox synchronization runner (folders + messages + spam classification
 * + HTML sanitization + SQLite transaction persistence).
 */
import { randomUUID } from 'node:crypto';

import { appendAuditEvent } from './domain/audit.mjs';
import { sanitizeEmailHtml } from './domain/html-sanitizer.mjs';
import { classifySpamState } from './domain/spam-authority.mjs';
import { toIsoUtc, withImmediateTransaction } from './store/sqlite.mjs';
import { MailError } from './transport/error-map.mjs';

const VALID_FOLDER_ROLES = new Set(['inbox', 'sent', 'archive', 'spam', 'other', 'unknown']);

export function createSyncRunner({ db, getTransport, clock = () => Date.now() }) {
  const syncInFlightByAccount = new Set();

  async function syncAccountMailbox({ accountId, folderId = null }) {
    const transport = getTransport();
    if (!transport?.capabilities?.available) {
      throw new MailError('TRANSPORT_UNAVAILABLE');
    }
    if (syncInFlightByAccount.has(accountId)) {
      throw new MailError('RATE_LIMITED');
    }
    syncInFlightByAccount.add(accountId);
    const nowIso = toIsoUtc(clock());
    try {
      const folderRes = await transport.syncFolders({ accountId });
      const fetchedFolders = Array.isArray(folderRes?.folders) ? folderRes.folders : [];

      const syncedMessages = [];
      const targetFolders = folderId
        ? fetchedFolders.filter((f) => f.id === folderId)
        : fetchedFolders;
      for (const folder of targetFolders) {
        const msgRes = await transport.syncMessages({ accountId, folderId: folder.id, cursor: null });
        const items = Array.isArray(msgRes?.items) ? msgRes.items : [];
        for (const msg of items) {
          syncedMessages.push({ folder, msg });
        }
      }

      return withImmediateTransaction(db, () => {
        const upsertFolder = db.prepare(
          `INSERT INTO mail_folder (account_id, folder_id, display_name, role, unread_count, sync_cursor, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(account_id, folder_id) DO UPDATE SET
             display_name = excluded.display_name,
             role = excluded.role,
             unread_count = excluded.unread_count,
             sync_cursor = excluded.sync_cursor,
             updated_at = excluded.updated_at`,
        );
        for (const folder of fetchedFolders) {
          const validRole = VALID_FOLDER_ROLES.has(folder.role) ? folder.role : 'unknown';
          upsertFolder.run(
            accountId,
            String(folder.id),
            String(folder.name ?? folder.id),
            validRole,
            typeof folder.unreadCount === 'number' && folder.unreadCount >= 0 ? Math.trunc(folder.unreadCount) : null,
            folder.syncCursor ? String(folder.syncCursor) : null,
            nowIso,
          );
        }

        const maxSeqRow = db.prepare(
          'SELECT COALESCE(MAX(ingest_seq), 0) AS m FROM mail_message WHERE account_id = ?',
        ).get(accountId);
        let nextSeq = Number(maxSeqRow?.m ?? 0);

        const upsertMsg = db.prepare(
          `INSERT INTO mail_message (
             account_id, message_id, ingest_seq, server_mid, folder_id, thread_id,
             direction, is_read, spam_state, spam_source, spam_rule_version,
             from_name, from_addr, to_json, cc_json, subject, sent_at, received_at,
             snippet, body_text, body_html_sanitized, raw_headers_whitelist_json, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(account_id, server_mid) DO UPDATE SET
             folder_id = excluded.folder_id,
             is_read = excluded.is_read,
             spam_state = excluded.spam_state,
             spam_source = excluded.spam_source,
             spam_rule_version = excluded.spam_rule_version,
             from_name = COALESCE(NULLIF(excluded.from_name, ''), mail_message.from_name),
             from_addr = COALESCE(NULLIF(excluded.from_addr, ''), mail_message.from_addr),
             to_json = CASE WHEN mail_message.to_json IN ('', '[]') OR excluded.to_json NOT IN ('', '[]') THEN excluded.to_json ELSE mail_message.to_json END,
             cc_json = CASE WHEN mail_message.cc_json IN ('', '[]') OR excluded.cc_json NOT IN ('', '[]') THEN excluded.cc_json ELSE mail_message.cc_json END,
             subject = excluded.subject,
             sent_at = COALESCE(excluded.sent_at, mail_message.sent_at),
             received_at = excluded.received_at,
             snippet = excluded.snippet,
             body_text = COALESCE(excluded.body_text, mail_message.body_text),
             body_html_sanitized = COALESCE(excluded.body_html_sanitized, mail_message.body_html_sanitized),
             raw_headers_whitelist_json = CASE WHEN mail_message.raw_headers_whitelist_json IN ('', '{}') OR excluded.raw_headers_whitelist_json NOT IN ('', '{}') THEN excluded.raw_headers_whitelist_json ELSE mail_message.raw_headers_whitelist_json END,
             updated_at = excluded.updated_at`,
        );

        for (const { folder, msg } of syncedMessages) {
          const existing = db.prepare(
            'SELECT message_id, ingest_seq FROM mail_message WHERE account_id = ? AND server_mid = ?',
          ).get(accountId, String(msg.serverMid));
          const messageId = existing?.message_id ?? `msg_${randomUUID()}`;
          const ingestSeq = existing ? Number(existing.ingest_seq) : (nextSeq += 1);
          const spam = classifySpamState({
            folderRole: folder.role ?? 'unknown',
            serverSpamState: msg.serverSpamState ?? null,
            supportsFolderRole: transport.capabilities.supportsFolderRole === true,
          });
          const sanitizedHtml = typeof msg.bodyHtml === 'string' && msg.bodyHtml !== ''
            ? sanitizeEmailHtml(msg.bodyHtml)
            : null;
          upsertMsg.run(
            accountId,
            messageId,
            ingestSeq,
            String(msg.serverMid),
            String(folder.id),
            msg.threadId ? String(msg.threadId) : null,
            msg.direction === 'outbound' || folder.role === 'sent' ? 'outbound' : 'inbound',
            msg.isRead ? 1 : 0,
            spam.spamState,
            spam.spamSource,
            spam.spamRuleVersion,
            msg.fromName ? String(msg.fromName) : null,
            msg.fromAddr ? String(msg.fromAddr).trim().toLowerCase() : null,
            JSON.stringify(Array.isArray(msg.to) ? msg.to : []),
            JSON.stringify(Array.isArray(msg.cc) ? msg.cc : []),
            String(msg.subject ?? ''),
            msg.sentAt ? String(msg.sentAt) : null,
            String(msg.receivedAt ?? nowIso),
            String(msg.snippet ?? '').slice(0, 240),
            typeof msg.bodyText === 'string' ? msg.bodyText : null,
            sanitizedHtml,
            JSON.stringify(msg.headersWhitelist && typeof msg.headersWhitelist === 'object' ? msg.headersWhitelist : {}),
            nowIso,
          );
        }

        appendAuditEvent(db, {
          at: nowIso,
          accountId,
          actorEvent: 'user',
          action: 'sync.complete',
          outcome: 'ok',
          count: syncedMessages.length,
        });

        return {
          started: true,
          syncToken: `sync_${randomUUID().slice(0, 8)}`,
          folderCount: fetchedFolders.length,
          messageCount: syncedMessages.length,
          updatedAt: nowIso,
        };
      });
    } finally {
      syncInFlightByAccount.delete(accountId);
    }
  }

  return {
    syncAccountMailbox,
    isInFlight: (accountId) => syncInFlightByAccount.has(accountId),
  };
}
