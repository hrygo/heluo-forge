/**
 * Per-account mailbox synchronization runner (folders + messages + spam classification
 * + HTML sanitization + SQLite transaction persistence).
 */
import { randomUUID } from 'node:crypto';

import { appendAuditEvent } from './domain/audit.mjs';
import { sanitizeEmailHtml } from './domain/html-sanitizer.mjs';
import { ensureMessageTriageRow, listPriorityRules } from './domain/priority-rules.mjs';
import { syncMessageFtsRow } from './domain/search.mjs';
import { classifySpamState } from './domain/spam-authority.mjs';
import { toIsoUtc, withImmediateTransaction } from './store/sqlite.mjs';
import { MailError } from './transport/error-map.mjs';

const VALID_FOLDER_ROLES = new Set(['inbox', 'sent', 'archive', 'spam', 'other', 'unknown']);

export function createSyncRunner({
  db,
  getTransport,
  getMailConfig = null,
  attachmentStore = null,
  bodyPrefetcher = null,
  getConnectionSeq = null,
  clock = () => Date.now(),
}) {
  const syncInFlightByAccount = new Set();

  async function syncAccountMailbox({ accountId, folderId = null, cursor = null }) {
    const transport = getTransport();
    if (!transport?.capabilities?.available) {
      throw new MailError('TRANSPORT_UNAVAILABLE');
    }
    if (cursor !== null && cursor !== undefined && cursor !== '' && !folderId) {
      throw new MailError('INVALID_INPUT', { details: { field: 'folderId' } });
    }
    if (syncInFlightByAccount.has(accountId)) {
      throw new MailError('RATE_LIMITED');
    }
    syncInFlightByAccount.add(accountId);
    const connSeqAtStart = typeof getConnectionSeq === 'function' ? getConnectionSeq() : null;
    const nowIso = toIsoUtc(clock());
    const normalizedCursor = typeof cursor === 'string' && cursor.trim() !== '' ? cursor.trim() : null;
    try {
      let fetchedFolders = [];
      let targetFolders = [];
      const folderCursorById = new Map();
      const folderTotalById = new Map();
      const isPagingSingleFolder = Boolean(folderId && normalizedCursor);

      if (isPagingSingleFolder) {
        const existingFolder = db.prepare(
          'SELECT folder_id AS id, display_name AS name, role FROM mail_folder WHERE account_id = ? AND folder_id = ?',
        ).get(accountId, folderId);
        if (existingFolder) {
          targetFolders = [existingFolder];
        } else {
          const folderRes = await transport.syncFolders({ accountId });
          fetchedFolders = Array.isArray(folderRes?.folders) ? folderRes.folders : [];
          targetFolders = fetchedFolders.filter((f) => f.id === folderId);
        }
      } else {
        const folderRes = await transport.syncFolders({ accountId });
        fetchedFolders = Array.isArray(folderRes?.folders) ? folderRes.folders : [];
        targetFolders = folderId
          ? fetchedFolders.filter((f) => f.id === folderId)
          : fetchedFolders;
      }

      // Sync inbox first so cold-start users see primary mail immediately even if secondary folders fail.
      const orderedFolders = [...targetFolders].sort((a, b) => {
        const aInbox = a.role === 'inbox' ? 0 : 1;
        const bInbox = b.role === 'inbox' ? 0 : 1;
        return aInbox - bInbox;
      });
      const syncedMessages = [];
      const folderErrors = [];
      for (const folder of orderedFolders) {
        let msgRes;
        try {
          msgRes = await transport.syncMessages({
            accountId,
            folderId: folder.id,
            cursor: isPagingSingleFolder ? normalizedCursor : null,
          });
        } catch (err) {
          if (
            isPagingSingleFolder
            || Boolean(folderId)
            || err?.code === 'SESSION_EXPIRED'
            || err?.code === 'AUTH_ACCOUNT_MISMATCH'
            || err?.code === 'MAIL_NOT_BOUND'
            || err?.code === 'IAM_DENIED'
          ) {
            throw err;
          }
          folderErrors.push({ folderId: String(folder.id), code: typeof err?.code === 'string' ? err.code : 'TRANSPORT_UNAVAILABLE' });
          continue;
        }
        const items = Array.isArray(msgRes?.items) ? msgRes.items : [];
        for (const msg of items) {
          syncedMessages.push({ folder, msg });
        }
        folderCursorById.set(String(folder.id), typeof msgRes?.nextCursor === 'string' && msgRes.nextCursor !== '' ? msgRes.nextCursor : null);
        if (typeof msgRes?.total === 'number' && Number.isFinite(msgRes.total)) {
          folderTotalById.set(String(folder.id), Math.trunc(msgRes.total));
        }
      }

      // Pre-classify and run synchronous parse5 HTML sanitization OUTSIDE the SQLite write transaction.
      let webmailOrigin = '';
      try {
        const rawUrl = getMailConfig?.()?.webmailUrl;
        if (rawUrl) webmailOrigin = new URL(rawUrl).origin;
      } catch {
        webmailOrigin = '';
      }
      const preparedMessages = syncedMessages.map(({ folder, msg }) => {
        const spam = classifySpamState({
          folderRole: folder.role ?? 'unknown',
          serverSpamState: msg.serverSpamState ?? null,
          supportsFolderRole: transport.capabilities.supportsFolderRole === true,
        });
        const attachmentsArr = Array.isArray(msg.attachments) ? msg.attachments : [];
        const incomingBodyText = typeof msg.bodyText === 'string' && msg.bodyText !== '' ? msg.bodyText : null;
        const sanitizedHtml = typeof msg.bodyHtml === 'string' && msg.bodyHtml !== ''
          ? sanitizeEmailHtml(msg.bodyHtml, {
            mode: spam.spamState === 'clean' ? 'rich' : 'strict',
            spamLocked: spam.spamState === 'spam',
            attachments: attachmentsArr,
            webmailOrigin,
          })
          : null;
        return { folder, msg, spam, attachmentsArr, incomingBodyText, sanitizedHtml };
      });

      const syncedCleanAttachments = [];
      const syncedCleanMessageIds = [];
      const result = withImmediateTransaction(db, () => {
        if (connSeqAtStart !== null && typeof getConnectionSeq === 'function' && getConnectionSeq() !== connSeqAtStart) {
          throw new MailError('SESSION_EXPIRED');
        }
        const activeBinding = db.prepare('SELECT 1 FROM account_binding WHERE account_id = ?').get(accountId);
        if (!activeBinding) {
          throw new MailError('MAIL_NOT_BOUND');
        }
        if (fetchedFolders.length > 0) {
          const existingCursorStmt = db.prepare(
            'SELECT sync_cursor AS syncCursor FROM mail_folder WHERE account_id = ? AND folder_id = ?',
          );
          const upsertFolder = db.prepare(
            `INSERT INTO mail_folder (account_id, folder_id, display_name, role, depth, sort_order, unread_count, total_count, sync_cursor, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(account_id, folder_id) DO UPDATE SET
               display_name = excluded.display_name,
               role = excluded.role,
               depth = excluded.depth,
               sort_order = excluded.sort_order,
               unread_count = excluded.unread_count,
               total_count = COALESCE(excluded.total_count, mail_folder.total_count),
               sync_cursor = excluded.sync_cursor,
               updated_at = excluded.updated_at`,
          );
          for (let sortIndex = 0; sortIndex < fetchedFolders.length; sortIndex += 1) {
            const folder = fetchedFolders[sortIndex];
            const fid = String(folder.id);
            const validRole = VALID_FOLDER_ROLES.has(folder.role) ? folder.role : 'unknown';
            const folderDepth = typeof folder.depth === 'number' && Number.isFinite(folder.depth)
              ? Math.min(8, Math.max(0, Math.trunc(folder.depth)))
              : 0;
            const existingRow = existingCursorStmt.get(accountId, fid);
            let nextSyncCursor = existingRow?.syncCursor ?? null;
            if (folderCursorById.has(fid)) {
              const incoming = folderCursorById.get(fid);
              const total = folderTotalById.get(fid);
              const existingNum = existingRow?.syncCursor ? Number.parseInt(String(existingRow.syncCursor), 10) : NaN;
              const incomingNum = incoming ? Number.parseInt(String(incoming), 10) : NaN;
              if (
                !isPagingSingleFolder
                && Number.isSafeInteger(existingNum)
                && Number.isSafeInteger(incomingNum)
                && existingNum > incomingNum
                && typeof total === 'number'
                && existingNum < total
              ) {
                nextSyncCursor = String(existingNum);
              } else {
                nextSyncCursor = incoming;
              }
            } else if (folder.syncCursor) {
              nextSyncCursor = String(folder.syncCursor);
            }
            const totalFromMsgs = folderTotalById.get(fid);
            const folderTotal = typeof totalFromMsgs === 'number' && Number.isFinite(totalFromMsgs) && totalFromMsgs >= 0
              ? Math.trunc(totalFromMsgs)
              : (typeof folder.totalCount === 'number' && Number.isFinite(folder.totalCount) && folder.totalCount >= 0
                ? Math.trunc(folder.totalCount)
                : null);
            upsertFolder.run(
              accountId,
              fid,
              String(folder.name ?? folder.id),
              validRole,
              folderDepth,
              sortIndex,
              typeof folder.unreadCount === 'number' && folder.unreadCount >= 0 ? Math.trunc(folder.unreadCount) : null,
              folderTotal,
              nextSyncCursor,
              nowIso,
            );
          }
        } else if (isPagingSingleFolder) {
          const fid = String(folderId);
          const nextSyncCursor = folderCursorById.get(fid) ?? null;
          const totalFromMsgs = folderTotalById.get(fid);
          const nextTotal = typeof totalFromMsgs === 'number' && Number.isFinite(totalFromMsgs) && totalFromMsgs >= 0
            ? Math.trunc(totalFromMsgs)
            : null;
          db.prepare(
            'UPDATE mail_folder SET sync_cursor = ?, total_count = COALESCE(?, total_count), updated_at = ? WHERE account_id = ? AND folder_id = ?',
          ).run(nextSyncCursor, nextTotal, nowIso, accountId, fid);
        }

        const maxSeqRow = db.prepare(
          'SELECT COALESCE(MAX(ingest_seq), 0) AS m FROM mail_message WHERE account_id = ?',
        ).get(accountId);
        let nextSeq = Number(maxSeqRow?.m ?? 0);
        const bindingRow = db.prepare('SELECT mailbox_email FROM account_binding WHERE account_id = ?').get(accountId);
        const selfEmails = bindingRow?.mailbox_email ? [String(bindingRow.mailbox_email).toLowerCase()] : [];
        const activeRules = listPriorityRules(db, accountId);

        const upsertMsg = db.prepare(
          `INSERT INTO mail_message (
             account_id, message_id, ingest_seq, server_mid, folder_id, thread_id,
             direction, is_read, spam_state, spam_source, spam_rule_version,
             from_name, from_addr, to_json, cc_json, subject, sent_at, received_at,
             snippet, body_text, body_html_sanitized, raw_headers_whitelist_json,
             has_attachment, attachments_json, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(account_id, server_mid) DO UPDATE SET
             folder_id = excluded.folder_id,
             is_read = excluded.is_read,
             spam_state = excluded.spam_state,
             spam_source = excluded.spam_source,
             spam_rule_version = excluded.spam_rule_version,
             from_name = COALESCE(NULLIF(excluded.from_name, ''), mail_message.from_name),
             from_addr = COALESCE(NULLIF(excluded.from_addr, ''), mail_message.from_addr),
             to_json = CASE
               WHEN mail_message.to_json IN ('', '[]') THEN excluded.to_json
               WHEN mail_message.body_html_sanitized IS NOT NULL OR mail_message.body_text IS NOT NULL THEN mail_message.to_json
               WHEN excluded.to_json NOT IN ('', '[]') THEN excluded.to_json
               ELSE mail_message.to_json
             END,
             cc_json = CASE
               WHEN mail_message.cc_json IN ('', '[]') THEN excluded.cc_json
               WHEN mail_message.body_html_sanitized IS NOT NULL OR mail_message.body_text IS NOT NULL THEN mail_message.cc_json
               WHEN excluded.cc_json NOT IN ('', '[]') THEN excluded.cc_json
               ELSE mail_message.cc_json
             END,
             subject = excluded.subject,
             sent_at = COALESCE(excluded.sent_at, mail_message.sent_at),
             received_at = excluded.received_at,
             snippet = excluded.snippet,
             body_text = COALESCE(excluded.body_text, mail_message.body_text),
             body_html_sanitized = COALESCE(excluded.body_html_sanitized, mail_message.body_html_sanitized),
             raw_headers_whitelist_json = CASE WHEN mail_message.raw_headers_whitelist_json IN ('', '{}') OR excluded.raw_headers_whitelist_json NOT IN ('', '{}') THEN excluded.raw_headers_whitelist_json ELSE mail_message.raw_headers_whitelist_json END,
             has_attachment = MAX(mail_message.has_attachment, excluded.has_attachment),
             attachments_json = CASE WHEN excluded.attachments_json NOT IN ('', '[]') THEN excluded.attachments_json ELSE mail_message.attachments_json END,
             remote_deleted_at = CASE WHEN excluded.body_text IS NOT NULL OR excluded.body_html_sanitized IS NOT NULL THEN NULL ELSE mail_message.remote_deleted_at END,
             updated_at = excluded.updated_at`,
        );

        let addedCount = 0;
        let updatedCount = 0;
        for (const { folder, msg, spam, attachmentsArr, incomingBodyText, sanitizedHtml } of preparedMessages) {
          const existing = db.prepare(
            'SELECT message_id, ingest_seq, body_text, body_html_sanitized, remote_deleted_at FROM mail_message WHERE account_id = ? AND server_mid = ?',
          ).get(accountId, String(msg.serverMid));
          if (existing) updatedCount += 1;
          else addedCount += 1;
          const messageId = existing?.message_id ?? `msg_${randomUUID()}`;
          const ingestSeq = existing ? Number(existing.ingest_seq) : (nextSeq += 1);
          const hasAttachment = msg.hasAttachment || attachmentsArr.length > 0 ? 1 : 0;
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
            incomingBodyText,
            sanitizedHtml,
            JSON.stringify(msg.headersWhitelist && typeof msg.headersWhitelist === 'object' ? msg.headersWhitelist : {}),
            hasAttachment,
            JSON.stringify(attachmentsArr),
            nowIso,
          );
          ensureMessageTriageRow(db, {
            accountId,
            messageRow: {
              message_id: messageId,
              spam_state: spam.spamState,
              from_addr: msg.fromAddr ? String(msg.fromAddr).trim().toLowerCase() : null,
              to_json: JSON.stringify(Array.isArray(msg.to) ? msg.to : []),
              subject: String(msg.subject ?? ''),
              snippet: String(msg.snippet ?? '').slice(0, 240),
            },
            rules: activeRules,
            selfEmails,
            nowIso,
          });
          const preservedBodyText = incomingBodyText ?? (typeof existing?.body_text === 'string' ? existing.body_text : '');
          const hasLocalBody = incomingBodyText !== null
            || sanitizedHtml !== null
            || (existing !== undefined && (existing.body_text !== null || existing.body_html_sanitized !== null));
          const isKnownDeleted = Boolean(existing?.remote_deleted_at) && incomingBodyText === null && sanitizedHtml === null;
          syncMessageFtsRow(db, {
            account_id: accountId,
            message_id: messageId,
            spam_state: spam.spamState,
            subject: String(msg.subject ?? ''),
            from_name: msg.fromName ? String(msg.fromName) : '',
            from_addr: msg.fromAddr ? String(msg.fromAddr).trim().toLowerCase() : '',
            snippet: String(msg.snippet ?? '').slice(0, 240),
            body_text: preservedBodyText,
          });
          if (spam.spamState === 'clean') {
            if (!hasLocalBody && !isKnownDeleted) {
              syncedCleanMessageIds.push(messageId);
            }
            if (attachmentsArr.length > 0 && !isKnownDeleted) {
              syncedCleanAttachments.push({ messageId, spamState: spam.spamState, attachments: attachmentsArr });
            }
          }
        }

        // Backfill inbox unread_count only when server omitted it and the full inbox is cached locally.
        for (const folder of targetFolders) {
          if (folder.role !== 'inbox') continue;
          const fid = String(folder.id);
          const fRow = db.prepare(
            'SELECT unread_count AS unreadCount, total_count AS totalCount, sync_cursor AS syncCursor FROM mail_folder WHERE account_id = ? AND folder_id = ?',
          ).get(accountId, fid);
          const cachedTotal = Number(
            db.prepare('SELECT COUNT(*) AS c FROM mail_message WHERE account_id = ? AND folder_id = ?').get(accountId, fid)?.c ?? 0,
          );
          if (
            fRow
            && fRow.unreadCount === null
            && !fRow.syncCursor
            && typeof fRow.totalCount === 'number'
            && cachedTotal >= fRow.totalCount
          ) {
            const localUnread = Number(
              db.prepare(
                "SELECT COUNT(*) AS c FROM mail_message WHERE account_id = ? AND folder_id = ? AND spam_state = 'clean' AND direction = 'inbound' AND is_read = 0",
              ).get(accountId, fid)?.c ?? 0,
            );
            db.prepare(
              'UPDATE mail_folder SET unread_count = ?, updated_at = ? WHERE account_id = ? AND folder_id = ?',
            ).run(localUnread, nowIso, accountId, fid);
          }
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
          folderCount: fetchedFolders.length || targetFolders.length,
          messageCount: syncedMessages.length,
          addedCount,
          updatedCount,
          nextCursor: folderId ? (folderCursorById.get(String(folderId)) ?? null) : null,
          updatedAt: nowIso,
          ...(folderErrors.length > 0 ? { partialErrors: folderErrors } : {}),
        };
      });
      if (attachmentStore && syncedCleanAttachments.length > 0) {
        for (const item of syncedCleanAttachments) {
          attachmentStore.scheduleRegisterMessageAttachments({ accountId, ...item });
        }
      }
      if (bodyPrefetcher) {
        bodyPrefetcher.scheduleAfterSync({ accountId, messageIds: syncedCleanMessageIds });
      }
      return result;
    } finally {
      syncInFlightByAccount.delete(accountId);
    }
  }

  return {
    syncAccountMailbox,
    isInFlight: (accountId) => syncInFlightByAccount.has(accountId),
  };
}
