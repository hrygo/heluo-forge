/**
 * Authoritative `/mail/v1` Host API implementing all 29+ endpoints (`040H §5.2`).
 *
 * Security invariants:
 * - Every request (except lightweight `/availability`) verifies live IAM session via `identity.mjs`.
 * - Mutations enforce same-origin + JSON content-type + CSRF custom header (`x-heluo-mail`).
 * - Body size is strictly capped before parsing; unknown / privilege-override fields are rejected.
 * - Cross-account lookups uniformly return `404 NOT_FOUND`.
 * - No route ever returns `sid`, Cookie, tokens, passwords, or raw upstream errors.
 */
import { connectionRejection } from '@heluo/forge-enterprise-bundle/connection-admission';

import { appendAuditEvent } from './domain/audit.mjs';
import {
  buildDeterministicBriefing,
  getBriefingByRunId,
  getMessageBriefingInsight,
  listBriefings,
  runAndPersistBriefing,
} from './domain/briefing-prep.mjs';
import {
  completeCommitment,
  createCommitment,
  listCommitments,
  reconcileCommitmentReceipts,
  updateCommitmentReceipt,
} from './domain/commitments.mjs';
import { deleteContactBinding, listContactBindings, upsertContactBinding } from './domain/contact-bindings.mjs';
import { suggestRecipients } from './domain/contacts-ranking.mjs';
import { evaluateContextEgress } from './domain/context-egress.mjs';
import { createDraft, getDraft, listDrafts, reviseDraft, softCancelDraft } from './domain/drafts.mjs';
import {
  classifySenderDomain,
  extractSafeEntities,
  lookupDopRequirement,
  lookupGiteeReference,
} from './domain/entities.mjs';
import {
  extractPlainTextFromHtml,
  needsSanitizedHtmlUpgrade,
  sanitizeEmailHtml,
  upgradeSanitizedEmailHtml,
} from './domain/html-sanitizer.mjs';
import {
  createCardFromMessage,
  createKnowledgeCard,
  getKnowledgeCard,
  listKnowledgeCards,
  transitionKnowledgeCardStatus,
  updateKnowledgeCard,
} from './domain/knowledge.mjs';
import { syncOabContacts } from './domain/oab-sync.mjs';
import {
  applyPriorityRecalculation,
  createPriorityRule,
  deletePriorityRule,
  getLatestRecalcReceipt,
  listPriorityRules,
  previewPriorityRecalculation,
  reorderPriorityRules,
  updatePriorityRule,
} from './domain/priority-rules.mjs';
import { getProtectedPolicy, resetProtectedPolicy, updateProtectedPolicy } from './domain/protected-recipients.mjs';
import { syncMessageFtsRow, unifiedSearch } from './domain/search.mjs';
import { cancelSendJob, getSendJob, listSendJobs } from './domain/send-coordinator.mjs';
import { cancelConfirmation, confirmSend, submitDraftSend } from './domain/send-gate.mjs';
import { reconcileSendJob } from './domain/sent-reconciler.mjs';
import { getSettings, updateSettings } from './domain/settings.mjs';
import { applyOfficeTemplate, listOfficeTemplates } from './domain/templates.mjs';
import { createTodo, deleteTodo, listTodos, updateTodo } from './domain/todos.mjs';
import { buildTodaySnapshot, computeRepliedMessageIds } from './domain/today.mjs';
import { batchOperateMessages, getMessageThread, undoMessageTriage, updateMessageTriage } from './domain/triage.mjs';
import {
  assertOnlyKeys,
  CSRF_HEADER,
  isSameOriginMutation,
  MAIL_API_PREFIX,
  MAX_REQUEST_BODY_BYTES,
  parseNonNegativeIntParam,
  parsePositiveIntParam,
  readJsonBody,
  safeDecodeParam,
  safeJsonArray,
  safeJsonObject,
  writeJson,
} from './http-utils.mjs';
import { resolveIamIdentity } from './identity.mjs';
import { ensureAccountBinding, toIsoUtc, withImmediateTransaction } from './store/sqlite.mjs';
import { createSyncRunner } from './sync-runner.mjs';
import { MailError, toErrorResponse } from './transport/error-map.mjs';

export { CSRF_HEADER, MAIL_API_PREFIX, MAX_REQUEST_BODY_BYTES };

const COMPLETE_EMAIL_RE = /^[^@\s<>]+@[^@\s<>]+\.[a-zA-Z]{2,}$/u;

function extractAddrToken(entry) {
  if (typeof entry !== 'string') return '';
  const trimmed = entry.trim();
  const lt = trimmed.lastIndexOf('<');
  const gt = trimmed.lastIndexOf('>');
  if (lt >= 0 && gt > lt) return trimmed.slice(lt + 1, gt).trim();
  return trimmed;
}

/**
 * Detect Coremail list-summary address arrays truncated mid-address or at the
 * ~240-byte summary ceiling before detail hydration supplied authoritative headers.
 */
function looksTruncatedAddressList(list, headers) {
  if (!Array.isArray(list) || list.length === 0) return false;
  for (const entry of list) {
    const addr = extractAddrToken(entry);
    if (!COMPLETE_EMAIL_RE.test(addr)) return true;
  }
  const hasHeaders = headers && typeof headers === 'object' && Object.keys(headers).length > 0;
  return !hasHeaders && JSON.stringify(list).length >= 230;
}

function escapeSqlLike(term) {
  return String(term).replace(/[\\%_]/gu, (ch) => `\\${ch}`);
}

function formatToSummary(toJson) {
  const list = safeJsonArray(toJson);
  if (list.length === 0) return '';
  const first = String(list[0] ?? '').trim();
  const lt = first.lastIndexOf('<');
  const gt = first.lastIndexOf('>');
  let label = first;
  if (lt > 0 && gt > lt) {
    label = first.slice(0, lt).trim().replace(/^["']|["']$/gu, '').trim() || first.slice(lt + 1, gt).trim();
  } else if (lt === 0 && gt > lt) {
    label = first.slice(1, gt).trim();
  }
  return list.length > 1 ? `${label} 等 ${list.length} 人` : label;
}

function queryInboxUnreadCount(db, accountId) {
  const row = db.prepare(
    `SELECT SUM(unread_count) AS total, COUNT(unread_count) AS known
     FROM mail_folder
     WHERE account_id = ? AND role = 'inbox'`,
  ).get(accountId);
  return row && Number(row.known ?? 0) > 0 ? Number(row.total ?? 0) : null;
}

function queryActiveDraftCount(db, accountId) {
  const row = db.prepare(
    `SELECT COUNT(*) AS count
     FROM mail_draft d
     WHERE d.account_id = ?
       AND d.state = 'active'
       AND NOT EXISTS (
         SELECT 1 FROM mail_send_job j
         WHERE j.account_id = d.account_id
           AND j.draft_id = d.draft_id
           AND j.state IN ('pending_undo', 'ready', 'sending', 'sent', 'failed_known', 'sent_unknown')
       )`,
  ).get(accountId);
  return Number(row?.count ?? 0);
}

const VALID_ATTACHMENT_KINDS = new Set(['attachment', 'inline', 'trs']);

function sanitizeAttachmentList(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw.slice(0, 100)) {
    if (!item || typeof item !== 'object') continue;
    const kind = VALID_ATTACHMENT_KINDS.has(item.kind) ? item.kind : (item.isInline ? 'inline' : 'attachment');
    out.push({
      id: typeof item.id === 'string' && item.id !== '' ? item.id.slice(0, 256) : `att_${out.length}`,
      fileName: typeof item.fileName === 'string' && item.fileName !== '' ? item.fileName.slice(0, 256) : '未命名附件',
      mimeType: typeof item.mimeType === 'string' && item.mimeType !== '' ? item.mimeType.slice(0, 128) : 'application/octet-stream',
      byteSize: Math.max(0, Number(item.byteSize ?? 0) || 0),
      isInline: kind === 'inline' || item.isInline === true,
      kind,
    });
  }
  return out;
}

function queryQuickSummary(db, { accountId, q = '', nowIso }) {
  const unreadRow = db.prepare(
    `SELECT COUNT(*) AS count
     FROM mail_message
     WHERE account_id = ? AND spam_state = 'clean' AND is_read = 0`,
  ).get(accountId);
  const unreadClean = Number(unreadRow?.count ?? 0);
  const activeDrafts = queryActiveDraftCount(db, accountId);

  const confRow = db.prepare(
    `SELECT COUNT(*) AS count
     FROM mail_send_confirmation
     WHERE account_id = ? AND state = 'valid' AND expires_at > ?`,
  ).get(accountId, nowIso);
  const pendingConfirmations = Number(confRow?.count ?? 0);

  const jobCountRow = db.prepare(
    `SELECT COUNT(*) AS count
     FROM mail_send_job
     WHERE account_id = ? AND state IN ('pending_undo', 'ready', 'sending', 'sent_unknown')`,
  ).get(accountId);
  const activeJobs = Number(jobCountRow?.count ?? 0);

  const jobRows = db.prepare(
    `SELECT job_id AS id, draft_id AS draftId, state, cancel_before AS cancelBefore, updated_at AS updatedAt
     FROM mail_send_job
     WHERE account_id = ? AND state IN ('pending_undo', 'ready', 'sending', 'sent_unknown')
     ORDER BY
       CASE state
         WHEN 'pending_undo' THEN 0
         WHEN 'sent_unknown' THEN 1
         ELSE 2
       END,
       updated_at DESC
     LIMIT 1`,
  ).all(accountId);
  const confRows = db.prepare(
    `SELECT confirmation_id AS id, draft_id AS draftId, state, created_at AS updatedAt
     FROM mail_send_confirmation
     WHERE account_id = ? AND state = 'valid' AND expires_at > ?
     ORDER BY created_at DESC
     LIMIT 1`,
  ).all(accountId, nowIso);

  const topJob = jobRows[0] ?? null;
  const topConf = confRows[0] ?? null;
  const JOB_LABELS = {
    pending_undo: '待发送（可撤销）',
    ready: '准备投递',
    sending: '投递中',
    sent_unknown: '发送结果待确认',
  };
  let relayBanner = null;
  if (topJob && (topJob.state === 'pending_undo' || topJob.state === 'sent_unknown' || !topConf || topJob.updatedAt >= topConf.updatedAt)) {
    relayBanner = {
      kind: 'job',
      id: topJob.id,
      draftId: topJob.draftId,
      state: topJob.state,
      label: JOB_LABELS[topJob.state] ?? '发送处理中',
      cancelBefore: topJob.cancelBefore ?? null,
    };
  } else if (topConf) {
    relayBanner = {
      kind: 'confirmation',
      id: topConf.id,
      draftId: topConf.draftId,
      state: topConf.state,
      label: '待确认发送',
      cancelBefore: null,
    };
  }

  const trimmed = q.trim();
  const params = [accountId];
  let where = "account_id = ? AND spam_state = 'clean'";
  if (trimmed !== '') {
    const pattern = `%${escapeSqlLike(trimmed)}%`;
    where += " AND (subject LIKE ? ESCAPE '\\' OR COALESCE(from_name, '') LIKE ? ESCAPE '\\' OR COALESCE(from_addr, '') LIKE ? ESCAPE '\\')";
    params.push(pattern, pattern, pattern);
  }
  const rows = db.prepare(
    `SELECT message_id AS id, folder_id AS folderId, is_read AS isRead,
            from_name AS fromName, from_addr AS fromAddr,
            subject, received_at AS receivedAt
     FROM mail_message
     WHERE ${where}
     ORDER BY is_read ASC, received_at DESC, message_id DESC
     LIMIT 8`,
  ).all(...params);

  return {
    counts: { unreadClean, activeDrafts, pendingConfirmations, activeJobs },
    relayBanner,
    items: rows.map((r) => ({
      id: r.id,
      folderId: r.folderId,
      subject: r.subject,
      from: { name: r.fromName ?? '', email: r.fromAddr ?? '' },
      receivedAt: r.receivedAt,
      isRead: r.isRead === 1,
    })),
  };
}

/**
 * Create the HTTP request handler for `/mail/v1`.
 */
export function createMailApiHandler({
  db,
  getIam,
  getPolicy,
  getDevopsWorkbench = () => null,
  getGiteeAdapter = () => null,
  getMailConfig,
  getTransport,
  reachabilityMonitor = null,
  authController,
  coordinator,
  getConnection = undefined,
  detectLegacyConflict = () => ({ detected: false, pluginId: null }),
  onIdentitySeen = () => {},
  clock = () => Date.now(),
}) {
  async function checkAvailability({ force = false } = {}) {
    if (typeof reachabilityMonitor?.check === 'function') {
      return reachabilityMonitor.check({ force });
    }
    const hasConfig = Boolean(getMailConfig?.()?.webmailUrl);
    return {
      visible: hasConfig,
      reachable: hasConfig,
      reason: hasConfig ? 'ok' : 'config-missing',
    };
  }
  const syncRunner = createSyncRunner({ db, getTransport, clock });
  const { syncAccountMailbox } = syncRunner;
  function requireBoundAccount(identity) {
    if (!identity.ok) {
      throw new MailError('MAIL_NOT_BOUND', { details: { reason: identity.reason } });
    }
    const auth = authController.getAuthSnapshot(identity);
    if (auth.state !== 'connected') {
      throw new MailError('MAIL_NOT_BOUND', { details: { reason: auth.reason ?? auth.state } });
    }
    ensureAccountBinding(db, {
      accountId: identity.accountId,
      employeeScope: identity.employeeScope,
      mailboxEmail: identity.canonicalEmail,
      nowIso: toIsoUtc(clock()),
    });
    return identity.accountId;
  }

  return async function handleMailApi(req, res) {
    try {
      const rejected = connectionRejection(req, getConnection);
      if (rejected !== undefined) {
        if (rejected === 503) throw new MailError('TRANSPORT_UNAVAILABLE');
        throw new MailError('IAM_DENIED', { status: rejected });
      }

      const method = String(req.method ?? 'GET').toUpperCase();
      const rawUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
      let pathname = rawUrl.pathname;
      if (pathname.startsWith(MAIL_API_PREFIX)) {
        pathname = pathname.slice(MAIL_API_PREFIX.length);
      }
      if (pathname === '') pathname = '/';

      if (method !== 'GET' && method !== 'HEAD') {
        if (!isSameOriginMutation(req)) {
          throw new MailError('IAM_DENIED', { status: 403 });
        }
      }

      // 0. GET /availability — lightweight reachability gate (no IAM required, zero URL/PII leak).
      if (method === 'GET' && pathname === '/availability') {
        const force = rawUrl.searchParams.get('refresh') === '1';
        const availability = await checkAvailability({ force });
        return writeJson(res, 200, {
          visible: availability.visible === true,
          reachable: availability.reachable === true,
          reason: availability.reason,
        });
      }

      // Live IAM check on EVERY request.
      const identity = await resolveIamIdentity({ getIam, getMailConfig, clock });
      onIdentitySeen(identity);

      const transport = getTransport();
      const transportSnapshot = {
        available: Boolean(transport?.capabilities?.available),
        ...(transport?.capabilities?.reason ? { reason: transport.capabilities.reason } : {}),
      };

      // 1. GET /bootstrap
      if (method === 'GET' && pathname === '/bootstrap') {
        const availability = await checkAvailability();
        if (availability.reachable && typeof authController.ensureRestored === 'function') {
          await authController.ensureRestored(identity);
        }
        const auth = authController.getAuthSnapshot(identity);
        const bound = auth.state === 'connected';
        if (bound && identity.ok) {
          ensureAccountBinding(db, {
            accountId: identity.accountId,
            employeeScope: identity.employeeScope,
            mailboxEmail: identity.canonicalEmail,
            nowIso: toIsoUtc(clock()),
          });
        }
        const settings = identity.ok ? getSettings(db, identity.accountId) : null;
        return writeJson(res, 200, {
          visible: availability.visible === true,
          reachability: {
            reachable: availability.reachable === true,
            reason: availability.reason,
          },
          account: bound && identity.ok
            ? { accountId: identity.accountId, email: identity.canonicalEmail }
            : null,
          bound,
          auth,
          transport: transportSnapshot,
          capabilities: {
            supportsFolderRole: Boolean(transport?.capabilities?.supportsFolderRole),
            supportsSentLookup: Boolean(transport?.capabilities?.supportsSentLookup),
            supportsOab: Boolean(transport?.capabilities?.supportsOab),
            supportsReadState: Boolean(transport?.capabilities?.supportsReadState),
          },
          settings,
          sync: { inFlight: identity.ok ? syncRunner.isInFlight(identity.accountId) : false },
          unreadCount: bound && identity.ok ? queryInboxUnreadCount(db, identity.accountId) : null,
          activeDraftCount: bound && identity.ok ? queryActiveDraftCount(db, identity.accountId) : 0,
          legacyConflict: (() => {
            try {
              const info = detectLegacyConflict();
              return info && info.detected === true
                ? { detected: true, pluginId: typeof info.pluginId === 'string' && info.pluginId ? info.pluginId : 'dsh-mail' }
                : { detected: false, pluginId: null };
            } catch {
              return { detected: false, pluginId: null };
            }
          })(),
        });
      }

      // 2. POST /auth/start
      if (method === 'POST' && pathname === '/auth/start') {
        const body = await readJsonBody(req);
        assertOnlyKeys(body, new Set(['revalidate']));
        if (body.revalidate !== undefined && typeof body.revalidate !== 'boolean') {
          throw new MailError('INVALID_INPUT', { details: { field: 'revalidate' } });
        }
        const availability = await checkAvailability();
        if (!availability.reachable) {
          throw new MailError('TRANSPORT_UNAVAILABLE', { details: { reason: availability.reason } });
        }
        const current = authController.getAuthSnapshot(identity);
        if (current.state === 'connected' && body.revalidate !== true) {
          return writeJson(res, 200, { auth: current });
        }
        if (current.state === 'unavailable' && current.reason !== 'account-mismatch') {
          throw new MailError('MAIL_NOT_BOUND', { details: { reason: current.reason } });
        }
        const next = await authController.startLogin(identity, { revalidate: body.revalidate === true });
        if (next.state === 'unavailable') {
          throw new MailError('MAIL_NOT_BOUND', { details: { reason: next.reason } });
        }
        return writeJson(res, next.state === 'connected' ? 200 : 202, { auth: next });
      }

      // 3. POST /auth/cancel
      if (method === 'POST' && pathname === '/auth/cancel') {
        const body = await readJsonBody(req);
        assertOnlyKeys(body, new Set());
        const next = await authController.cancelLogin(identity);
        return writeJson(res, 200, { auth: next });
      }

      // All remaining endpoints require a bound & connected account.
      const accountId = requireBoundAccount(identity);

      // 3b. POST /quick-summary (Stage 1.5 pure metadata summary for conversation overlay)
      if (method === 'POST' && pathname === '/quick-summary') {
        const body = await readJsonBody(req);
        assertOnlyKeys(body, new Set(['q']));
        let q = '';
        if (body.q !== undefined && body.q !== null) {
          if (typeof body.q !== 'string') {
            throw new MailError('INVALID_INPUT', { details: { field: 'q' } });
          }
          q = body.q.trim();
          if (q.length > 64) {
            throw new MailError('INVALID_INPUT', { details: { field: 'q' } });
          }
        }
        return writeJson(res, 200, queryQuickSummary(db, {
          accountId,
          q,
          nowIso: toIsoUtc(clock()),
        }));
      }

      // 4. POST /sync
      if (method === 'POST' && pathname === '/sync') {
        const body = await readJsonBody(req);
        assertOnlyKeys(body, new Set(['folderId', 'cursor']));
        if (body.folderId !== undefined && body.folderId !== null && (typeof body.folderId !== 'string' || body.folderId.trim() === '')) {
          throw new MailError('INVALID_INPUT', { details: { field: 'folderId' } });
        }
        if (body.cursor !== undefined && body.cursor !== null && (typeof body.cursor !== 'string' || body.cursor.trim() === '' || body.cursor.trim().length > 64)) {
          throw new MailError('INVALID_INPUT', { details: { field: 'cursor' } });
        }
        const folderId = typeof body.folderId === 'string' ? body.folderId.trim() : null;
        const cursor = typeof body.cursor === 'string' ? body.cursor.trim() : null;
        if (cursor && !folderId) {
          throw new MailError('INVALID_INPUT', { details: { field: 'folderId' } });
        }
        const result = await syncAccountMailbox({
          accountId,
          folderId,
          cursor,
        });
        return writeJson(res, 200, result);
      }

      // 5. GET /folders
      if (method === 'GET' && pathname === '/folders') {
        const rows = db.prepare(
          `SELECT folder_id AS id, display_name AS name, role, unread_count AS unreadCount, sync_cursor AS syncCursor
           FROM mail_folder
           WHERE account_id = ?
           ORDER BY
             CASE
               WHEN role = 'inbox' THEN 0
               WHEN folder_id = '2' OR display_name = '草稿箱' THEN 1
               WHEN role = 'sent' THEN 2
               WHEN role = 'archive' THEN 3
               WHEN folder_id = '4' OR display_name = '已删除' THEN 5
               WHEN role = 'spam' THEN
                 CASE WHEN folder_id = '6' OR display_name LIKE '%病毒%' THEN 7 ELSE 6 END
               ELSE 4
             END,
             display_name ASC`,
        ).all(accountId);
        return writeJson(res, 200, {
          folders: rows.map((r) => ({
            id: r.id,
            name: r.name,
            role: r.role,
            ...(r.unreadCount !== null && r.unreadCount !== undefined ? { unreadCount: Number(r.unreadCount) } : {}),
            ...(r.syncCursor ? { syncCursor: String(r.syncCursor) } : {}),
          })),
        });
      }

      // 6. GET /messages
      if (method === 'GET' && pathname === '/messages') {
        const folder = rawUrl.searchParams.get('folder') ?? '';
        const limit = parsePositiveIntParam(rawUrl.searchParams.get('limit'), { fallback: 50, min: 1, max: 100, field: 'limit' });
        const offset = parseNonNegativeIntParam(rawUrl.searchParams.get('cursor'), { fallback: 0, field: 'cursor' });
        const rawQ = rawUrl.searchParams.get('q') ?? '';
        const q = rawQ.trim();
        if (q.length > 64) {
          throw new MailError('INVALID_INPUT', { details: { field: 'q' } });
        }
        const unreadOnlyParam = rawUrl.searchParams.get('unreadOnly');
        const unreadOnly = unreadOnlyParam === '1' || unreadOnlyParam === 'true';
        const hasAttachmentParam = rawUrl.searchParams.get('hasAttachment');
        const hasAttachmentOnly = hasAttachmentParam === '1' || hasAttachmentParam === 'true';
        const priorityFilter = (rawUrl.searchParams.get('priority') ?? '').trim();
        if (priorityFilter !== '' && !new Set(['P0', 'P1', 'P2']).has(priorityFilter)) {
          throw new MailError('INVALID_INPUT', { details: { field: 'priority' } });
        }
        const triageFilter = (rawUrl.searchParams.get('triageState') ?? '').trim();
        if (triageFilter !== '' && !new Set(['open', 'done', 'snoozed', 'archived']).has(triageFilter)) {
          throw new MailError('INVALID_INPUT', { details: { field: 'triageState' } });
        }

        const params = [accountId];
        let where = 'm.account_id = ?';
        if (folder !== '') {
          where += ' AND m.folder_id = ?';
          params.push(folder);
        }
        if (q !== '') {
          const pattern = `%${escapeSqlLike(q)}%`;
          where += " AND (m.subject LIKE ? ESCAPE '\\' OR COALESCE(m.from_name, '') LIKE ? ESCAPE '\\' OR COALESCE(m.from_addr, '') LIKE ? ESCAPE '\\' OR m.to_json LIKE ? ESCAPE '\\' OR m.snippet LIKE ? ESCAPE '\\')";
          params.push(pattern, pattern, pattern, pattern, pattern);
        }
        if (unreadOnly) {
          where += ' AND m.is_read = 0';
        }
        if (hasAttachmentOnly) {
          where += ' AND m.has_attachment = 1';
        }
        if (priorityFilter !== '') {
          where += " AND COALESCE(t.priority, 'P2') = ?";
          params.push(priorityFilter);
        }
        if (triageFilter !== '') {
          where += " AND COALESCE(t.triage_state, 'open') = ?";
          params.push(triageFilter);
        }
        const rows = db.prepare(
          `SELECT m.message_id AS id, m.folder_id AS folderId, m.spam_state AS spamState,
                  m.is_read AS isRead, m.from_name AS fromName, m.from_addr AS fromAddr,
                  m.to_json AS toJson, m.has_attachment AS hasAttachment,
                  m.thread_id AS threadId,
                  m.subject, m.snippet, m.received_at AS receivedAt,
                  (m.body_html_sanitized IS NOT NULL) AS hasHtml,
                  COALESCE(t.priority, 'P2') AS priority,
                  COALESCE(t.priority_source, 'system_default') AS prioritySource,
                  COALESCE(t.triage_state, 'open') AS triageState,
                  CASE
                    WHEN m.thread_id IS NULL OR m.thread_id = '' THEN 1
                    ELSE (SELECT COUNT(*) FROM mail_message m2 WHERE m2.account_id = m.account_id AND m2.thread_id = m.thread_id)
                  END AS threadCount
           FROM mail_message m
           LEFT JOIN mail_triage t ON t.account_id = m.account_id AND t.message_id = m.message_id
           WHERE ${where}
           ORDER BY m.received_at DESC, m.message_id ASC
           LIMIT ? OFFSET ?`,
        ).all(...params, limit + 1, offset);
        const hasMore = rows.length > limit;
        const page = hasMore ? rows.slice(0, limit) : rows;
        const repliedIds = computeRepliedMessageIds(db, accountId, page);
        return writeJson(res, 200, {
          items: page.map((r) => ({
            id: r.id,
            folderId: r.folderId,
            spamState: r.spamState,
            isRead: r.isRead === 1,
            from: { name: r.fromName ?? '', email: r.fromAddr ?? '' },
            toSummary: formatToSummary(r.toJson),
            hasAttachment: r.hasAttachment === 1,
            subject: r.subject,
            snippet: r.snippet,
            receivedAt: r.receivedAt,
            hasHtml: r.hasHtml === 1,
            priority: r.priority,
            prioritySource: r.prioritySource,
            triageState: r.triageState,
            threadId: r.threadId ?? null,
            threadCount: Number(r.threadCount ?? 1),
            replied: repliedIds.has(r.id),
          })),
          nextCursor: hasMore ? String(offset + limit) : null,
        });
      }

      // 6a. POST /messages/batch (bounded <= 50)
      if (method === 'POST' && pathname === '/messages/batch') {
        const body = await readJsonBody(req);
        assertOnlyKeys(body, new Set(['messageIds', 'action', 'snoozeUntil']));
        const result = await batchOperateMessages(db, {
          accountId,
          messageIds: body.messageIds,
          action: body.action,
          snoozeUntil: body.snoozeUntil ?? null,
          transport,
          clock,
        });
        return writeJson(res, 200, result);
      }

      // 6c. PATCH /messages/:id/triage
      const triageMatch = /^\/messages\/([^/]+)\/triage$/u.exec(pathname);
      if (method === 'PATCH' && triageMatch) {
        const messageId = safeDecodeParam(triageMatch[1]);
        const body = await readJsonBody(req);
        assertOnlyKeys(body, new Set(['state', 'snoozeUntil']));
        return writeJson(res, 200, updateMessageTriage(db, {
          accountId,
          messageId,
          state: body.state,
          snoozeUntil: body.snoozeUntil ?? null,
          clock,
        }));
      }

      // 6d. POST /messages/:id/triage/undo
      const triageUndoMatch = /^\/messages\/([^/]+)\/triage\/undo$/u.exec(pathname);
      if (method === 'POST' && triageUndoMatch) {
        const messageId = safeDecodeParam(triageUndoMatch[1]);
        await readJsonBody(req);
        return writeJson(res, 200, undoMessageTriage(db, { accountId, messageId, clock }));
      }

      // 6e. GET /messages/:id/thread (strict thread_id)
      const threadMatch = /^\/messages\/([^/]+)\/thread$/u.exec(pathname);
      if (method === 'GET' && threadMatch) {
        const messageId = safeDecodeParam(threadMatch[1]);
        return writeJson(res, 200, getMessageThread(db, { accountId, messageId }));
      }

      // 6f. POST /messages/:id/handoff-draft (ContextEgressGate-guarded chat draft prompt)
      const handoffMatch = /^\/messages\/([^/]+)\/handoff-draft$/u.exec(pathname);
      if (method === 'POST' && handoffMatch) {
        const messageId = safeDecodeParam(handoffMatch[1]);
        const body = await readJsonBody(req);
        assertOnlyKeys(body, new Set(['confirmDlp', 'intent']));
        const row = db.prepare(
          'SELECT message_id, spam_state, subject, from_name, from_addr, received_at, snippet, body_text, body_html_sanitized FROM mail_message WHERE account_id = ? AND message_id = ?',
        ).get(accountId, messageId);
        if (!row) throw new MailError('NOT_FOUND');
        const plainBody = row.body_text || (row.body_html_sanitized ? extractPlainTextFromHtml(row.body_html_sanitized) : row.snippet);
        const egress = evaluateContextEgress({
          policy: typeof getPolicy === 'function' ? getPolicy() : null,
          entries: [{
            id: row.message_id,
            spamState: row.spam_state,
            subject: row.subject,
            from: row.from_name ? `${row.from_name} <${row.from_addr ?? ''}>` : (row.from_addr ?? ''),
            receivedAt: row.received_at,
            text: plainBody ?? '',
          }],
          confirmDlp: body.confirmDlp === true,
        });
        if (!egress.allowed) {
          throw new MailError(egress.code, {
            details: {
              reason: egress.reason ?? null,
              hitCodes: egress.hitCodes,
              confirmFindings: egress.confirmFindings,
            },
          });
        }
        const intent = typeof body.intent === 'string' && body.intent.trim() !== ''
          ? body.intent.trim().slice(0, 160)
          : '请帮我总结这封邮件的关键信息、风险点与建议回复要点。';
        const prompt = `${intent}\n\n${egress.text}${egress.truncated ? '\n\n（正文已按安全预算截断）' : ''}`;
        appendAuditEvent(db, {
          at: toIsoUtc(clock()),
          accountId,
          actorEvent: 'user',
          action: 'message.handoff_draft',
          outcome: egress.confirmApplied ? 'confirmed' : 'ok',
          ruleSetVersion: egress.ruleSetVersion ?? null,
        });
        return writeJson(res, 200, {
          prompt,
          truncated: egress.truncated,
          ruleSetVersion: egress.ruleSetVersion,
        });
      }

      // 6b. POST /messages/:id/read-state
      const readStateMatch = /^\/messages\/([^/]+)\/read-state$/u.exec(pathname);
      if (method === 'POST' && readStateMatch) {
        const messageId = safeDecodeParam(readStateMatch[1]);
        const body = await readJsonBody(req);
        assertOnlyKeys(body, new Set(['isRead']));
        if (typeof body.isRead !== 'boolean') {
          throw new MailError('INVALID_INPUT', { details: { field: 'isRead' } });
        }
        const row = db.prepare(
          'SELECT message_id, folder_id, server_mid, is_read FROM mail_message WHERE account_id = ? AND message_id = ?',
        ).get(accountId, messageId);
        if (!row) throw new MailError('NOT_FOUND');
        if (
          !transport?.capabilities?.available
          || !transport.capabilities.supportsReadState
          || typeof transport.updateReadState !== 'function'
        ) {
          throw new MailError('TRANSPORT_UNAVAILABLE');
        }
        const changed = (row.is_read === 1) !== body.isRead;
        if (changed) {
          await transport.updateReadState({
            accountId,
            serverMid: row.server_mid,
            isRead: body.isRead,
          });
        }
        const nowIso = toIsoUtc(clock());
        const result = withImmediateTransaction(db, () => {
          db.prepare(
            'UPDATE mail_message SET is_read = ?, updated_at = ? WHERE account_id = ? AND message_id = ?',
          ).run(body.isRead ? 1 : 0, nowIso, accountId, messageId);
          if (changed) {
            const delta = body.isRead ? -1 : 1;
            db.prepare(
              `UPDATE mail_folder
               SET unread_count = CASE WHEN unread_count IS NULL THEN NULL ELSE MAX(0, unread_count + ?) END,
                   updated_at = ?
               WHERE account_id = ? AND folder_id = ?`,
            ).run(delta, nowIso, accountId, row.folder_id);
          }
          appendAuditEvent(db, {
            at: nowIso,
            accountId,
            actorEvent: 'user',
            action: 'message.read_state',
            outcome: 'ok',
            count: body.isRead ? 1 : 0,
          });
          const folderRow = db.prepare(
            'SELECT unread_count AS unreadCount FROM mail_folder WHERE account_id = ? AND folder_id = ?',
          ).get(accountId, row.folder_id);
          return {
            id: messageId,
            isRead: body.isRead,
            folderId: row.folder_id,
            folderUnreadCount: folderRow?.unreadCount !== null && folderRow?.unreadCount !== undefined
              ? Number(folderRow.unreadCount)
              : null,
            inboxUnreadCount: queryInboxUnreadCount(db, accountId),
          };
        });
        return writeJson(res, 200, result);
      }

      // 7. GET /messages/:id
      const msgMatch = /^\/messages\/([^/]+)$/u.exec(pathname);
      if (method === 'GET' && msgMatch) {
        const messageId = safeDecodeParam(msgMatch[1]);
        let row = db.prepare(
          'SELECT * FROM mail_message WHERE account_id = ? AND message_id = ?',
        ).get(accountId, messageId);
        if (!row) throw new MailError('NOT_FOUND');

        const existingTo = safeJsonArray(row.to_json);
        const existingCc = safeJsonArray(row.cc_json);
        const existingHeaders = safeJsonObject(row.raw_headers_whitelist_json);
        const existingAttachments = safeJsonArray(row.attachments_json);
        const needsBody = row.body_html_sanitized === null && row.body_text === null;
        const needsAddressRepair = looksTruncatedAddressList(existingTo, existingHeaders)
          || looksTruncatedAddressList(existingCc, existingHeaders);
        const needsAttachments = Number(row.has_attachment ?? 0) === 1 && existingAttachments.length === 0;
        if (
          (needsBody || needsAddressRepair || needsAttachments)
          && row.server_mid
          && transport?.capabilities?.available
          && typeof transport.readMessage === 'function'
        ) {
          const detail = await transport.readMessage({ accountId, serverMid: row.server_mid });
          if (detail && typeof detail === 'object') {
            const rawHtml = typeof detail.bodyHtml === 'string' && detail.bodyHtml !== '' ? detail.bodyHtml : null;
            const sanitizedHtml = rawHtml ? sanitizeEmailHtml(rawHtml) : row.body_html_sanitized;
            let bodyText = typeof detail.bodyText === 'string' && detail.bodyText !== '' ? detail.bodyText : null;
            if (bodyText === null && rawHtml !== null) {
              bodyText = extractPlainTextFromHtml(rawHtml);
            }
            if (bodyText === null) bodyText = row.body_text;
            const nextTo = Array.isArray(detail.to) && detail.to.length > 0
              ? detail.to
              : existingTo;
            const nextCc = Array.isArray(detail.cc) && detail.cc.length > 0
              ? detail.cc
              : existingCc;
            const nextHeaders = detail.headersWhitelist && typeof detail.headersWhitelist === 'object'
              && Object.keys(detail.headersWhitelist).length > 0
              ? detail.headersWhitelist
              : existingHeaders;
            const nextAttachments = Array.isArray(detail.attachments)
              ? sanitizeAttachmentList(detail.attachments)
              : existingAttachments;
            const nextHasAttachment = (detail.hasAttachment || nextAttachments.length > 0 || Number(row.has_attachment ?? 0) === 1) ? 1 : 0;
            const nextFromName = row.from_name || (typeof detail.fromName === 'string' && detail.fromName !== '' ? detail.fromName : null);
            const nextFromAddr = row.from_addr || (typeof detail.fromAddr === 'string' && detail.fromAddr !== '' ? detail.fromAddr.trim().toLowerCase() : null);
            const nextSentAt = row.sent_at || (typeof detail.sentAt === 'string' && detail.sentAt !== '' ? detail.sentAt : null);
            const bodyChanged = sanitizedHtml !== row.body_html_sanitized || bodyText !== row.body_text;
            const toChanged = JSON.stringify(nextTo) !== JSON.stringify(existingTo);
            const ccChanged = JSON.stringify(nextCc) !== JSON.stringify(existingCc);
            const headersChanged = JSON.stringify(nextHeaders) !== JSON.stringify(existingHeaders);
            const attachmentsChanged = JSON.stringify(nextAttachments) !== JSON.stringify(existingAttachments)
              || nextHasAttachment !== Number(row.has_attachment ?? 0);
            if (bodyChanged || toChanged || ccChanged || headersChanged || attachmentsChanged) {
              const nowIso = toIsoUtc(clock());
              db.prepare(
                `UPDATE mail_message
                 SET from_name = ?, from_addr = ?, to_json = ?, cc_json = ?, sent_at = ?,
                     body_text = ?, body_html_sanitized = ?, raw_headers_whitelist_json = ?,
                     has_attachment = ?, attachments_json = ?, updated_at = ?
                 WHERE account_id = ? AND message_id = ?`,
              ).run(
                nextFromName,
                nextFromAddr,
                JSON.stringify(nextTo),
                JSON.stringify(nextCc),
                nextSentAt,
                bodyText,
                sanitizedHtml,
                JSON.stringify(nextHeaders),
                nextHasAttachment,
                JSON.stringify(nextAttachments),
                nowIso,
                accountId,
                messageId,
              );
              row = {
                ...row,
                from_name: nextFromName,
                from_addr: nextFromAddr,
                to_json: JSON.stringify(nextTo),
                cc_json: JSON.stringify(nextCc),
                sent_at: nextSentAt,
                body_text: bodyText,
                body_html_sanitized: sanitizedHtml,
                raw_headers_whitelist_json: JSON.stringify(nextHeaders),
                has_attachment: nextHasAttachment,
                attachments_json: JSON.stringify(nextAttachments),
                updated_at: nowIso,
              };
              syncMessageFtsRow(db, row);
            }
          }
        }

        if (row.body_html_sanitized && needsSanitizedHtmlUpgrade(row.body_html_sanitized)) {
          const upgraded = upgradeSanitizedEmailHtml(row.body_html_sanitized);
          const nowIso = toIsoUtc(clock());
          db.prepare(
            `UPDATE mail_message
             SET body_html_sanitized = ?, updated_at = ?
             WHERE account_id = ? AND message_id = ?`,
          ).run(upgraded, nowIso, accountId, messageId);
          row = { ...row, body_html_sanitized: upgraded, updated_at: nowIso };
        }

        const triageRow = db.prepare(
          'SELECT priority, priority_source AS prioritySource, triage_state AS triageState, snooze_until AS snoozeUntil, undo_expires_at AS undoExpiresAt FROM mail_triage WHERE account_id = ? AND message_id = ?',
        ).get(accountId, messageId);

        const repliedIds = computeRepliedMessageIds(db, accountId, [{
          id: row.message_id,
          threadId: row.thread_id,
          direction: row.direction,
          receivedAt: row.received_at,
        }]);
        const bodyView = row.body_html_sanitized
          ? { kind: 'html', sanitizedHtml: row.body_html_sanitized }
          : { kind: 'text', text: row.body_text ?? '' };
        return writeJson(res, 200, {
          id: row.message_id,
          folderId: row.folder_id,
          spamState: row.spam_state,
          direction: row.direction ?? 'inbound',
          isRead: row.is_read === 1,
          headersWhitelist: safeJsonObject(row.raw_headers_whitelist_json),
          from: { name: row.from_name ?? '', email: row.from_addr ?? '' },
          to: safeJsonArray(row.to_json),
          cc: safeJsonArray(row.cc_json),
          subject: row.subject,
          receivedAt: row.received_at,
          bodyView,
          hasAttachment: Number(row.has_attachment ?? 0) === 1,
          attachments: sanitizeAttachmentList(safeJsonArray(row.attachments_json)),
          priority: triageRow?.priority ?? 'P2',
          prioritySource: triageRow?.prioritySource ?? (row.spam_state === 'spam' ? 'spam' : 'system_default'),
          triageState: triageRow?.triageState ?? 'open',
          snoozeUntil: triageRow?.snoozeUntil ?? null,
          undoExpiresAt: triageRow?.undoExpiresAt ?? null,
          threadId: row.thread_id ?? null,
          replied: repliedIds.has(row.message_id),
        });
      }

      // 8. GET /drafts
      if (method === 'GET' && pathname === '/drafts') {
        const state = rawUrl.searchParams.get('state');
        const limit = parsePositiveIntParam(rawUrl.searchParams.get('limit'), { fallback: 50, min: 1, max: 100, field: 'limit' });
        const cursorRaw = rawUrl.searchParams.get('cursor');
        const cursor = cursorRaw === null ? null : String(parseNonNegativeIntParam(cursorRaw, { fallback: 0, field: 'cursor' }));
        return writeJson(res, 200, listDrafts(db, { accountId, state, limit, cursor }));
      }

      // 9. POST /drafts
      if (method === 'POST' && pathname === '/drafts') {
        const body = await readJsonBody(req);
        const selfEmails = typeof transport?.getOwnerEmails === 'function'
          ? transport.getOwnerEmails({ accountId })
          : null;
        const created = createDraft(db, {
          accountId,
          employeeScope: identity.employeeScope,
          fromEmail: identity.canonicalEmail,
          selfEmails,
          signatureText: getSettings(db, accountId).signatureText,
          input: body,
          nowIso: toIsoUtc(clock()),
        });
        return writeJson(res, 201, created);
      }

      // 10. GET /drafts/:id
      const draftMatch = /^\/drafts\/([^/]+)$/u.exec(pathname);
      if (method === 'GET' && draftMatch) {
        const draftId = safeDecodeParam(draftMatch[1]);
        return writeJson(res, 200, getDraft(db, { accountId, draftId }));
      }

      // 11. PATCH /drafts/:id
      if (method === 'PATCH' && draftMatch) {
        const draftId = safeDecodeParam(draftMatch[1]);
        const body = await readJsonBody(req);
        assertOnlyKeys(body, new Set(['expectedRevision', 'patch']));
        const updated = reviseDraft(db, {
          accountId,
          employeeScope: identity.employeeScope,
          draftId,
          expectedRevision: body.expectedRevision,
          patch: body.patch,
          nowIso: toIsoUtc(clock()),
        });
        return writeJson(res, 200, updated);
      }

      // 12. POST /drafts/:id/cancel
      const draftCancelMatch = /^\/drafts\/([^/]+)\/cancel$/u.exec(pathname);
      if (method === 'POST' && draftCancelMatch) {
        const draftId = safeDecodeParam(draftCancelMatch[1]);
        const body = await readJsonBody(req);
        assertOnlyKeys(body, new Set(['expectedRevision']));
        return writeJson(res, 200, softCancelDraft(db, {
          accountId,
          draftId,
          expectedRevision: body.expectedRevision,
          nowIso: toIsoUtc(clock()),
        }));
      }

      // 13. POST /drafts/:id/send
      const draftSendMatch = /^\/drafts\/([^/]+)\/send$/u.exec(pathname);
      if (method === 'POST' && draftSendMatch) {
        const draftId = safeDecodeParam(draftSendMatch[1]);
        const body = await readJsonBody(req);
        if (Object.hasOwn(body, 'confirmationId')) {
          throw new MailError('INVALID_INPUT', { details: { field: 'confirmationId' } });
        }
        assertOnlyKeys(body, new Set(['expectedRevision', 'expectedDigest', 'idempotencyKey']));
        const result = submitDraftSend(db, {
          accountId,
          draftId,
          expectedRevision: body.expectedRevision,
          expectedDigest: body.expectedDigest,
          idempotencyKey: body.idempotencyKey,
          confirmationId: undefined,
          policy: typeof getPolicy === 'function' ? getPolicy() : null,
          nowMs: clock(),
        });
        if (result.kind === 'job') {
          coordinator?.scheduleJob?.({
            accountId,
            jobId: result.sendJobId,
            cancelBefore: result.cancelBefore,
          });
        }
        return writeJson(res, result.kind === 'confirmation' ? 200 : 202, result);
      }

      // 14. POST /confirmations/:id/confirm
      const confConfirmMatch = /^\/confirmations\/([^/]+)\/confirm$/u.exec(pathname);
      if (method === 'POST' && confConfirmMatch) {
        const confirmationId = safeDecodeParam(confConfirmMatch[1]);
        const body = await readJsonBody(req);
        assertOnlyKeys(body, new Set(['expectedDigest', 'idempotencyKey']));
        const job = confirmSend(db, {
          accountId,
          confirmationId,
          expectedDigest: body.expectedDigest,
          idempotencyKey: body.idempotencyKey,
          policy: typeof getPolicy === 'function' ? getPolicy() : null,
          nowMs: clock(),
        });
        coordinator?.scheduleJob?.({
          accountId,
          jobId: job.sendJobId,
          cancelBefore: job.cancelBefore,
        });
        return writeJson(res, 202, job);
      }

      // 15. POST /confirmations/:id/cancel
      const confCancelMatch = /^\/confirmations\/([^/]+)\/cancel$/u.exec(pathname);
      if (method === 'POST' && confCancelMatch) {
        const confirmationId = safeDecodeParam(confCancelMatch[1]);
        const body = await readJsonBody(req);
        assertOnlyKeys(body, new Set());
        return writeJson(res, 200, cancelConfirmation(db, {
          accountId,
          confirmationId,
          nowIso: toIsoUtc(clock()),
        }));
      }

      // 16. GET /send-jobs
      if (method === 'GET' && pathname === '/send-jobs') {
        const limit = parsePositiveIntParam(rawUrl.searchParams.get('limit'), { fallback: 50, min: 1, max: 100, field: 'limit' });
        const cursorRaw = rawUrl.searchParams.get('cursor');
        const cursor = cursorRaw === null ? null : String(parseNonNegativeIntParam(cursorRaw, { fallback: 0, field: 'cursor' }));
        return writeJson(res, 200, listSendJobs(db, {
          accountId,
          state: rawUrl.searchParams.get('state'),
          limit,
          cursor,
        }));
      }

      // 17. GET /send-jobs/:id
      const jobMatch = /^\/send-jobs\/([^/]+)$/u.exec(pathname);
      if (method === 'GET' && jobMatch) {
        const jobId = safeDecodeParam(jobMatch[1]);
        const snapshot = getSendJob(db, { accountId, jobId });
        if (snapshot.state === 'pending_undo' || snapshot.state === 'ready') {
          coordinator?.scheduleJob?.({
            accountId,
            jobId,
            cancelBefore: snapshot.cancelBefore,
          });
        }
        return writeJson(res, snapshot.state === 'sent_unknown' ? 202 : 200, snapshot);
      }

      // 18. POST /send-jobs/:id/cancel
      const jobCancelMatch = /^\/send-jobs\/([^/]+)\/cancel$/u.exec(pathname);
      if (method === 'POST' && jobCancelMatch) {
        const jobId = safeDecodeParam(jobCancelMatch[1]);
        const body = await readJsonBody(req);
        assertOnlyKeys(body, new Set());
        const cancelled = cancelSendJob(db, { accountId, jobId, clock });
        coordinator?.cancelScheduledJob?.(jobId);
        return writeJson(res, 200, cancelled);
      }

      // 19. POST /send-jobs/:id/reconcile
      const jobReconcileMatch = /^\/send-jobs\/([^/]+)\/reconcile$/u.exec(pathname);
      if (method === 'POST' && jobReconcileMatch) {
        const jobId = safeDecodeParam(jobReconcileMatch[1]);
        const body = await readJsonBody(req);
        assertOnlyKeys(body, new Set());
        const result = await reconcileSendJob({
          db,
          accountId,
          jobId,
          transport,
          clock,
        });
        return writeJson(res, result.state === 'sent_unknown' ? 202 : 200, result);
      }

      // 20. GET /contacts/suggest
      if (method === 'GET' && pathname === '/contacts/suggest') {
        const query = rawUrl.searchParams.get('query') ?? '';
        const limit = parsePositiveIntParam(rawUrl.searchParams.get('limit'), { fallback: 20, min: 1, max: 50, field: 'limit' });
        const contextRaw = rawUrl.searchParams.get('context') ?? '';
        const context = contextRaw ? contextRaw.split(',').map((s) => s.trim()).filter(Boolean) : [];
        const selfEmails = typeof transport?.getOwnerEmails === 'function'
          ? transport.getOwnerEmails({ accountId })
          : null;
        const result = suggestRecipients(db, {
          accountId,
          selfEmail: identity.canonicalEmail,
          selfEmails,
          query,
          limit,
          context,
          nowMs: clock(),
        });
        return writeJson(res, 200, result, { 'cache-control': 'no-store' });
      }

      // 21. GET /contact-bindings
      if (method === 'GET' && pathname === '/contact-bindings') {
        return writeJson(res, 200, { bindings: listContactBindings(db, accountId) });
      }

      // 22. PUT /contact-bindings
      if (method === 'PUT' && pathname === '/contact-bindings') {
        const body = await readJsonBody(req);
        assertOnlyKeys(body, new Set(['displayName', 'email']));
        return writeJson(res, 200, upsertContactBinding(db, {
          accountId,
          displayName: body.displayName,
          email: body.email,
          nowIso: toIsoUtc(clock()),
        }));
      }

      // 23. DELETE /contact-bindings/:normalizedName
      const bindingDelMatch = /^\/contact-bindings\/([^/]+)$/u.exec(pathname);
      if (method === 'DELETE' && bindingDelMatch) {
        const normalizedName = safeDecodeParam(bindingDelMatch[1]);
        return writeJson(res, 200, deleteContactBinding(db, {
          accountId,
          normalizedName,
          nowIso: toIsoUtc(clock()),
        }));
      }

      // 24. POST /contacts/oab/sync
      if (method === 'POST' && pathname === '/contacts/oab/sync') {
        const body = await readJsonBody(req);
        assertOnlyKeys(body, new Set());
        const resOab = await syncOabContacts({
          db,
          accountId,
          transport,
          nowIso: toIsoUtc(clock()),
        });
        if (!resOab.started) {
          throw new MailError(resOab.code === 'RATE_LIMITED' ? 'RATE_LIMITED' : 'TRANSPORT_UNAVAILABLE');
        }
        return writeJson(res, 200, resOab);
      }

      // 25. GET /protected-recipients
      if (method === 'GET' && pathname === '/protected-recipients') {
        return writeJson(res, 200, getProtectedPolicy(db, accountId));
      }

      // 26. PUT /protected-recipients
      if (method === 'PUT' && pathname === '/protected-recipients') {
        const body = await readJsonBody(req);
        assertOnlyKeys(body, new Set(['expectedVersion', 'recipients']));
        return writeJson(res, 200, updateProtectedPolicy(db, {
          accountId,
          expectedVersion: body.expectedVersion,
          recipients: body.recipients,
          nowIso: toIsoUtc(clock()),
        }));
      }

      // 27. POST /protected-recipients/reset
      if (method === 'POST' && pathname === '/protected-recipients/reset') {
        const body = await readJsonBody(req);
        assertOnlyKeys(body, new Set(['confirm']));
        return writeJson(res, 200, resetProtectedPolicy(db, {
          accountId,
          confirm: body.confirm,
          nowIso: toIsoUtc(clock()),
        }));
      }

      // 28. GET /settings
      if (method === 'GET' && pathname === '/settings') {
        return writeJson(res, 200, getSettings(db, accountId));
      }

      // 29. PATCH /settings
      if (method === 'PATCH' && pathname === '/settings') {
        const body = await readJsonBody(req);
        return writeJson(res, 200, updateSettings(db, {
          accountId,
          patch: body,
          nowIso: toIsoUtc(clock()),
        }));
      }

      // 30. Priority rules CRUD, reorder & dry-run/apply recalculation
      if (method === 'GET' && pathname === '/priority-rules') {
        return writeJson(res, 200, {
          rules: listPriorityRules(db, accountId),
          latestReceipt: getLatestRecalcReceipt(db, accountId),
        });
      }
      if (method === 'POST' && pathname === '/priority-rules') {
        const body = await readJsonBody(req);
        assertOnlyKeys(body, new Set(['mode', 'targetPriority', 'enabled', 'match', 'label']));
        const created = createPriorityRule(db, {
          accountId,
          mode: body.mode,
          targetPriority: body.targetPriority,
          enabled: body.enabled ?? true,
          match: body.match,
          label: body.label,
          clock,
        });
        return writeJson(res, 201, created);
      }
      if (method === 'POST' && pathname === '/priority-rules/reorder') {
        const body = await readJsonBody(req);
        assertOnlyKeys(body, new Set(['mode', 'orderedIds']));
        return writeJson(res, 200, {
          rules: reorderPriorityRules(db, {
            accountId,
            mode: body.mode,
            orderedIds: body.orderedIds,
            clock,
          }),
        });
      }
      if (method === 'POST' && pathname === '/priority-rules/recalculate') {
        const body = await readJsonBody(req);
        assertOnlyKeys(body, new Set(['dryRun']));
        const bindingRow = db.prepare('SELECT mailbox_email FROM account_binding WHERE account_id = ?').get(accountId);
        const selfEmails = bindingRow?.mailbox_email ? [String(bindingRow.mailbox_email).toLowerCase()] : [];
        if (body.dryRun === true) {
          return writeJson(res, 200, previewPriorityRecalculation(db, accountId, selfEmails));
        }
        return writeJson(res, 200, applyPriorityRecalculation(db, accountId, selfEmails, clock));
      }
      const ruleMatch = /^\/priority-rules\/([^/]+)$/u.exec(pathname);
      if (ruleMatch && method === 'PATCH') {
        const ruleId = safeDecodeParam(ruleMatch[1]);
        const body = await readJsonBody(req);
        assertOnlyKeys(body, new Set(['mode', 'targetPriority', 'enabled', 'match', 'label']));
        return writeJson(res, 200, updatePriorityRule(db, { accountId, ruleId, patch: body, clock }));
      }
      if (ruleMatch && method === 'DELETE') {
        const ruleId = safeDecodeParam(ruleMatch[1]);
        return writeJson(res, 200, deletePriorityRule(db, { accountId, ruleId, clock }));
      }

      // 31. GET /search (unified FTS5 trigram + bounded LIKE fallback)
      if (method === 'GET' && pathname === '/search') {
        const q = rawUrl.searchParams.get('q') ?? '';
        const scope = rawUrl.searchParams.get('scope') ?? 'all';
        const priority = rawUrl.searchParams.get('priority') ?? null;
        const limit = parsePositiveIntParam(rawUrl.searchParams.get('limit'), { fallback: 20, min: 1, max: 50, field: 'limit' });
        return writeJson(res, 200, unifiedSearch(db, {
          accountId,
          q,
          scope,
          priority,
          limit,
        }));
      }

      // 32. GET /today (Today Focus aggregated view)
      if (method === 'GET' && pathname === '/today') {
        return writeJson(res, 200, buildTodaySnapshot(db, { accountId, nowMs: clock() }));
      }

      // 33. Briefing preview & Stage 2 persisted briefings
      if (method === 'GET' && pathname === '/briefing-preview') {
        const sinceHours = parsePositiveIntParam(rawUrl.searchParams.get('sinceHours'), { fallback: 24, min: 1, max: 168, field: 'sinceHours' });
        return writeJson(res, 200, buildDeterministicBriefing(db, { accountId, sinceHours, nowMs: clock() }));
      }
      if (method === 'GET' && pathname === '/briefings') {
        const limit = parsePositiveIntParam(rawUrl.searchParams.get('limit'), { fallback: 30, min: 1, max: 100, field: 'limit' });
        return writeJson(res, 200, { items: listBriefings(db, { accountId, limit }) });
      }
      if (method === 'POST' && pathname === '/briefings/run') {
        const body = await readJsonBody(req);
        assertOnlyKeys(body, new Set(['mode', 'sinceHours']));
        const created = runAndPersistBriefing(db, {
          accountId,
          mode: body.mode ?? 'incremental',
          sinceHours: body.sinceHours ?? 24,
          clock,
        });
        return writeJson(res, 201, created);
      }
      const briefingMatch = /^\/briefings\/([^/]+)$/u.exec(pathname);
      if (briefingMatch && method === 'GET') {
        const runId = safeDecodeParam(briefingMatch[1]);
        return writeJson(res, 200, getBriefingByRunId(db, { accountId, runId }));
      }
      const insightMatch = /^\/messages\/([^/]+)\/briefing-insight$/u.exec(pathname);
      if (insightMatch && method === 'GET') {
        const messageId = safeDecodeParam(insightMatch[1]);
        return writeJson(res, 200, getMessageBriefingInsight(db, { accountId, messageId }));
      }

      // 34. Todos CRUD (supports 3-view lifecycle fields)
      if (method === 'GET' && pathname === '/todos') {
        const status = rawUrl.searchParams.get('status') ?? 'all';
        const limit = parsePositiveIntParam(rawUrl.searchParams.get('limit'), { fallback: 100, min: 1, max: 200, field: 'limit' });
        return writeJson(res, 200, { items: listTodos(db, { accountId, status, limit }) });
      }
      if (method === 'POST' && pathname === '/todos') {
        const body = await readJsonBody(req);
        assertOnlyKeys(body, new Set(['title', 'messageId', 'priority', 'dueDate', 'lifecycleBucket', 'waitingOn', 'plannedFor', 'snoozedUntil', 'provenance']));
        const created = createTodo(db, {
          accountId,
          title: body.title,
          messageId: body.messageId ?? null,
          priority: body.priority ?? 'normal',
          dueDate: body.dueDate ?? null,
          lifecycleBucket: body.lifecycleBucket,
          waitingOn: body.waitingOn ?? '',
          plannedFor: body.plannedFor ?? null,
          snoozedUntil: body.snoozedUntil ?? null,
          provenance: body.provenance ?? 'manual',
          clock,
        });
        return writeJson(res, 201, created);
      }
      const todoMatch = /^\/todos\/([^/]+)$/u.exec(pathname);
      if (todoMatch && method === 'PATCH') {
        const todoId = safeDecodeParam(todoMatch[1]);
        const body = await readJsonBody(req);
        assertOnlyKeys(body, new Set(['expectedVersion', 'title', 'status', 'priority', 'dueDate', 'lifecycleBucket', 'waitingOn', 'plannedFor', 'snoozedUntil']));
        const { expectedVersion, ...patch } = body;
        return writeJson(res, 200, updateTodo(db, { accountId, todoId, expectedVersion, patch, clock }));
      }
      if (todoMatch && method === 'DELETE') {
        const todoId = safeDecodeParam(todoMatch[1]);
        return writeJson(res, 200, deleteTodo(db, { accountId, todoId, clock }));
      }

      // 34b. Outbound Commitments & Receipt Tracking
      if (method === 'GET' && pathname === '/commitments') {
        const status = rawUrl.searchParams.get('status') ?? 'outstanding';
        return writeJson(res, 200, { items: listCommitments(db, { accountId, status, nowMs: clock() }) });
      }
      if (method === 'POST' && pathname === '/commitments') {
        const body = await readJsonBody(req);
        assertOnlyKeys(body, new Set(['sourceMessageId', 'title', 'recipients', 'deadlineDate', 'nextFollowUpAt', 'notes']));
        const created = createCommitment(db, {
          accountId,
          sourceMessageId: body.sourceMessageId ?? null,
          title: body.title,
          recipients: body.recipients,
          deadlineDate: body.deadlineDate ?? null,
          nextFollowUpAt: body.nextFollowUpAt ?? null,
          notes: body.notes ?? '',
          clock,
        });
        return writeJson(res, 201, created);
      }
      const cmReconcileMatch = /^\/commitments\/([^/]+)\/reconcile$/u.exec(pathname);
      if (cmReconcileMatch && method === 'POST') {
        const commitmentId = safeDecodeParam(cmReconcileMatch[1]);
        return writeJson(res, 200, reconcileCommitmentReceipts(db, { accountId, commitmentId, clock }));
      }
      const cmReceiptMatch = /^\/commitments\/([^/]+)\/receipts\/([^/]+)$/u.exec(pathname);
      if (cmReceiptMatch && method === 'PATCH') {
        const commitmentId = safeDecodeParam(cmReceiptMatch[1]);
        const receiptId = safeDecodeParam(cmReceiptMatch[2]);
        const body = await readJsonBody(req);
        assertOnlyKeys(body, new Set(['status', 'note']));
        return writeJson(res, 200, updateCommitmentReceipt(db, {
          accountId, commitmentId, receiptId, status: body.status, note: body.note, clock,
        }));
      }
      const cmCompleteMatch = /^\/commitments\/([^/]+)\/complete$/u.exec(pathname);
      if (cmCompleteMatch && method === 'POST') {
        const commitmentId = safeDecodeParam(cmCompleteMatch[1]);
        const body = await readJsonBody(req);
        assertOnlyKeys(body, new Set(['expectedVersion']));
        return writeJson(res, 200, completeCommitment(db, {
          accountId, commitmentId, expectedVersion: body.expectedVersion, clock,
        }));
      }

      // 35. Knowledge cards CRUD & lifecycle transitions
      if (method === 'POST' && pathname === '/knowledge/from-message') {
        const body = await readJsonBody(req);
        assertOnlyKeys(body, new Set(['messageId', 'kind']));
        const created = createCardFromMessage(db, {
          accountId,
          messageId: body.messageId,
          kind: body.kind ?? 'summary',
          clock,
        });
        return writeJson(res, 201, created);
      }
      if (method === 'GET' && pathname === '/knowledge') {
        const status = rawUrl.searchParams.get('status') ?? 'all';
        const limit = parsePositiveIntParam(rawUrl.searchParams.get('limit'), { fallback: 100, min: 1, max: 200, field: 'limit' });
        return writeJson(res, 200, { items: listKnowledgeCards(db, { accountId, status, limit }) });
      }
      if (method === 'POST' && pathname === '/knowledge') {
        const body = await readJsonBody(req);
        assertOnlyKeys(body, new Set(['kind', 'title', 'summary', 'tags', 'sourceMessageId', 'provenance']));
        const created = createKnowledgeCard(db, {
          accountId,
          kind: body.kind ?? 'summary',
          title: body.title,
          summary: body.summary,
          tags: body.tags ?? [],
          sourceMessageId: body.sourceMessageId ?? null,
          provenance: body.provenance ?? 'manual',
          clock,
        });
        return writeJson(res, 201, created);
      }
      const kcConfirmMatch = /^\/knowledge\/([^/]+)\/confirm$/u.exec(pathname);
      if (kcConfirmMatch && method === 'POST') {
        const cardId = safeDecodeParam(kcConfirmMatch[1]);
        const body = await readJsonBody(req);
        assertOnlyKeys(body, new Set(['expectedVersion']));
        return writeJson(res, 200, transitionKnowledgeCardStatus(db, {
          accountId, cardId, expectedVersion: body.expectedVersion, targetStatus: 'confirmed', clock,
        }));
      }
      const kcArchiveMatch = /^\/knowledge\/([^/]+)\/archive$/u.exec(pathname);
      if (kcArchiveMatch && method === 'POST') {
        const cardId = safeDecodeParam(kcArchiveMatch[1]);
        const body = await readJsonBody(req);
        assertOnlyKeys(body, new Set(['expectedVersion']));
        return writeJson(res, 200, transitionKnowledgeCardStatus(db, {
          accountId, cardId, expectedVersion: body.expectedVersion, targetStatus: 'archived', clock,
        }));
      }
      const kcMatch = /^\/knowledge\/([^/]+)$/u.exec(pathname);
      if (kcMatch && method === 'GET') {
        const cardId = safeDecodeParam(kcMatch[1]);
        return writeJson(res, 200, getKnowledgeCard(db, { accountId, cardId }));
      }
      if (kcMatch && method === 'PATCH') {
        const cardId = safeDecodeParam(kcMatch[1]);
        const body = await readJsonBody(req);
        assertOnlyKeys(body, new Set(['expectedVersion', 'kind', 'title', 'summary', 'tags']));
        const { expectedVersion, ...patch } = body;
        return writeJson(res, 200, updateKnowledgeCard(db, { accountId, cardId, expectedVersion, patch, clock }));
      }

      // 36. Templates (pure local plain-text formatting, never sends)
      if (method === 'GET' && pathname === '/templates') {
        return writeJson(res, 200, { templates: listOfficeTemplates() });
      }
      if (method === 'POST' && pathname === '/templates/apply') {
        const body = await readJsonBody(req);
        assertOnlyKeys(body, new Set(['templateId', 'text', 'includeSignature']));
        const sig = body.includeSignature === false ? '' : getSettings(db, accountId).signatureText;
        const formatted = applyOfficeTemplate({
          templateId: String(body.templateId ?? ''),
          text: String(body.text ?? ''),
          signatureText: sig,
        });
        if (formatted === null) throw new MailError('INVALID_INPUT', { details: { field: 'templateId' } });
        return writeJson(res, 200, { templateId: String(body.templateId), text: formatted });
      }

      // 37. Safe entity shelf & explicit read-only peer lookups (040E)
      const entitiesMatch = /^\/messages\/([^/]+)\/entities$/u.exec(pathname);
      if (entitiesMatch && method === 'GET') {
        const messageId = safeDecodeParam(entitiesMatch[1]);
        const row = db.prepare(
          'SELECT message_id, spam_state, from_addr, subject, snippet, body_text, body_html_sanitized FROM mail_message WHERE account_id = ? AND message_id = ?',
        ).get(accountId, messageId);
        if (!row) throw new MailError('NOT_FOUND');
        const userSettings = getSettings(db, accountId);
        const senderDomain = classifySenderDomain(row.from_addr, userSettings.internalDomains);
        if (row.spam_state !== 'clean') {
          return writeJson(res, 200, {
            entities: [],
            truncated: false,
            senderDomain,
            peers: { dop: false, gitee: false },
          });
        }
        const plain = [
          row.subject ?? '',
          row.body_text || (row.body_html_sanitized ? extractPlainTextFromHtml(row.body_html_sanitized) : row.snippet ?? ''),
        ].join('\n');
        const extracted = extractSafeEntities(plain, { spamState: row.spam_state });
        return writeJson(res, 200, {
          ...extracted,
          senderDomain,
          peers: {
            dop: Boolean(getDevopsWorkbench?.()),
            gitee: Boolean(getGiteeAdapter?.()),
          },
        });
      }
      if (method === 'POST' && pathname === '/entities/dop/lookup') {
        const body = await readJsonBody(req);
        assertOnlyKeys(body, new Set(['messageId', 'reqId']));
        const msg = db.prepare('SELECT spam_state FROM mail_message WHERE account_id = ? AND message_id = ?')
          .get(accountId, String(body.messageId ?? ''));
        if (!msg) throw new MailError('NOT_FOUND');
        if (msg.spam_state !== 'clean') throw new MailError('INVALID_INPUT', { details: { reason: 'spam-excluded' } });
        const result = await lookupDopRequirement(getDevopsWorkbench?.(), String(body.reqId ?? ''));
        appendAuditEvent(db, { at: toIsoUtc(clock()), accountId, actorEvent: 'user', action: 'entity.dop.lookup', outcome: result.found ? 'ok' : 'miss' });
        return writeJson(res, 200, result);
      }
      if (method === 'POST' && pathname === '/entities/gitee/lookup') {
        const body = await readJsonBody(req);
        assertOnlyKeys(body, new Set(['messageId', 'repo', 'number', 'kind']));
        const msg = db.prepare('SELECT spam_state FROM mail_message WHERE account_id = ? AND message_id = ?')
          .get(accountId, String(body.messageId ?? ''));
        if (!msg) throw new MailError('NOT_FOUND');
        if (msg.spam_state !== 'clean') throw new MailError('INVALID_INPUT', { details: { reason: 'spam-excluded' } });
        const result = await lookupGiteeReference(getGiteeAdapter?.(), {
          repo: String(body.repo ?? ''),
          number: Number(body.number),
          kind: body.kind ?? 'auto',
        });
        appendAuditEvent(db, { at: toIsoUtc(clock()), accountId, actorEvent: 'user', action: 'entity.gitee.lookup', outcome: result.found ? 'ok' : 'miss' });
        return writeJson(res, 200, result);
      }

      throw new MailError('NOT_FOUND');
    } catch (error) {
      if (error?.code === 'AUTH_ACCOUNT_MISMATCH') {
        authController.markAccountMismatch();
        const mapped = toErrorResponse(new MailError('MAIL_NOT_BOUND', { details: { reason: 'account-mismatch' } }));
        return writeJson(res, mapped.status, mapped.body);
      }
      if (error?.code === 'SESSION_EXPIRED') {
        authController.markSessionExpired();
      }
      const mapped = toErrorResponse(error);
      return writeJson(res, mapped.status, mapped.body);
    }
  };
}

/**
 * Helper exposed for unit/integration tests that trigger `coordinator.processDueJobs`.
 */
export function getCoordinatorHook(coordinator) {
  return coordinator;
}
