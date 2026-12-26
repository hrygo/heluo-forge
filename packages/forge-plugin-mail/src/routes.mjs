/**
 * Authoritative `/mail/v1` Host API implementing all 29 endpoints (`040H §5.2`).
 *
 * Security invariants:
 * - Every request verifies live IAM session (`status === 'ready'`, `signedIn === true`, non-expired).
 * - Mutations enforce same-origin + JSON content-type + CSRF custom header (`x-heluo-mail`).
 * - Body size is strictly capped before parsing; unknown / privilege-override fields are rejected.
 * - Cross-account lookups uniformly return `404 NOT_FOUND`.
 * - No route ever returns `sid`, Cookie, tokens, passwords, or raw upstream errors.
 */
import { randomUUID } from 'node:crypto';

import { computeAccountHash, isValidPrincipal, normalizeCanonicalEmail } from './config.mjs';
import { appendAuditEvent } from './domain/audit.mjs';
import { deleteContactBinding, listContactBindings, upsertContactBinding } from './domain/contact-bindings.mjs';
import { suggestRecipients } from './domain/contacts-ranking.mjs';
import { createDraft, getDraft, listDrafts, reviseDraft, softCancelDraft } from './domain/drafts.mjs';
import { sanitizeEmailHtml } from './domain/html-sanitizer.mjs';
import { syncOabContacts } from './domain/oab-sync.mjs';
import { getProtectedPolicy, resetProtectedPolicy, updateProtectedPolicy } from './domain/protected-recipients.mjs';
import { cancelSendJob, getSendJob, listSendJobs } from './domain/send-coordinator.mjs';
import { cancelConfirmation, confirmSend, submitDraftSend } from './domain/send-gate.mjs';
import { reconcileSendJob } from './domain/sent-reconciler.mjs';
import { getSettings, updateSettings } from './domain/settings.mjs';
import { classifySpamState } from './domain/spam-authority.mjs';
import { ensureAccountBinding, toIsoUtc, withImmediateTransaction } from './store/sqlite.mjs';
import { MailError, toErrorResponse } from './transport/error-map.mjs';

export const MAIL_API_PREFIX = '/mail/v1';
export const MAX_REQUEST_BODY_BYTES = 512 * 1024;
export const CSRF_HEADER = 'x-heluo-mail';

const FORBIDDEN_OVERRIDE_KEYS = new Set(['accountId', 'account_id', 'employeeId', 'employee_id', 'employeeScope', 'principal']);

function writeJson(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

function safeDecodeParam(raw) {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw new MailError('INVALID_INPUT', { details: { field: 'path' } });
  }
}

function readHeader(req, name) {
  const headers = req?.headers ?? {};
  const val = headers[name.toLowerCase()] ?? headers[name];
  if (Array.isArray(val)) return val[0] ?? '';
  return typeof val === 'string' ? val : '';
}

function isSameOriginMutation(req) {
  const origin = readHeader(req, 'origin');
  const host = readHeader(req, 'host');
  if (origin) {
    if (!host) return false;
    try {
      const parsed = new URL(origin);
      if (parsed.host !== host) return false;
    } catch {
      return false;
    }
  }
  const csrf = readHeader(req, CSRF_HEADER);
  if (csrf !== '1') return false;
  return true;
}

function parsePositiveIntParam(raw, { fallback, min = 1, max = 100, field }) {
  if (raw === null || raw === undefined || raw === '') return fallback;
  if (!/^\d+$/u.test(String(raw))) {
    throw new MailError('INVALID_INPUT', { details: { field } });
  }
  const value = Number.parseInt(String(raw), 10);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new MailError('INVALID_INPUT', { details: { field } });
  }
  return value;
}

function parseNonNegativeIntParam(raw, { fallback = 0, field }) {
  if (raw === null || raw === undefined || raw === '') return fallback;
  if (!/^\d+$/u.test(String(raw))) {
    throw new MailError('INVALID_INPUT', { details: { field } });
  }
  const value = Number.parseInt(String(raw), 10);
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new MailError('INVALID_INPUT', { details: { field } });
  }
  return value;
}

async function readJsonBody(req) {
  const contentType = readHeader(req, 'content-type').toLowerCase();
  const mediaType = contentType.split(';', 1)[0].trim();
  if (mediaType && mediaType !== 'application/json') {
    throw new MailError('INVALID_INPUT', { details: { field: 'content-type' } });
  }
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_REQUEST_BODY_BYTES) {
      throw new MailError('INVALID_INPUT', { details: { field: 'body', reason: 'too-large' } });
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (raw === '') return {};
  if (!contentType.includes('application/json')) {
    throw new MailError('INVALID_INPUT', { details: { field: 'content-type' } });
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new MailError('INVALID_INPUT', { details: { field: 'body', reason: 'invalid-json' } });
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new MailError('INVALID_INPUT', { details: { field: 'body' } });
  }
  for (const key of Object.keys(parsed)) {
    if (FORBIDDEN_OVERRIDE_KEYS.has(key)) {
      throw new MailError('INVALID_INPUT', { details: { field: key } });
    }
  }
  return parsed;
}

function assertOnlyKeys(obj, allowedKeys) {
  for (const key of Object.keys(obj)) {
    if (!allowedKeys.has(key)) {
      throw new MailError('INVALID_INPUT', { details: { field: key } });
    }
  }
}

function parseSessionExpiry(value) {
  if (typeof value === 'number') return value;
  if (typeof value === 'string') return Date.parse(value);
  return Number.NaN;
}

function safeJsonArray(raw) {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function safeJsonObject(raw) {
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * Resolve live IAM principal + authoritative IAM UserInfo email mapping.
 */
async function resolveIamIdentity({ getIam, getMailConfig, clock }) {
  const iam = typeof getIam === 'function' ? getIam() : null;
  if (!iam || typeof iam.getSession !== 'function') {
    throw new MailError('IAM_DENIED', { status: 401 });
  }
  let session;
  try {
    session = iam.getSession();
  } catch {
    throw new MailError('IAM_DENIED', { status: 401 });
  }
  if (!session || session.status !== 'ready' || session.signedIn !== true) {
    throw new MailError('IAM_DENIED', { status: 401 });
  }
  const expiresAt = parseSessionExpiry(session.accessExpiresAt);
  if (Number.isFinite(expiresAt) && expiresAt <= clock()) {
    throw new MailError('IAM_DENIED', { status: 401 });
  }
  if (!isValidPrincipal(session.principal)) {
    throw new MailError('IAM_DENIED', { status: 401 });
  }

  const mailConfig = typeof getMailConfig === 'function' ? getMailConfig() : null;
  const { issuer, subject } = session.principal;
  const employeeScope = `${issuer}:${subject}`;

  if (!mailConfig || !mailConfig.webmailUrl || !mailConfig.emailDomain) {
    return {
      ok: false,
      reason: 'config-missing',
      issuer,
      subject,
      employeeScope,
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
      issuer,
      subject,
      employeeScope,
      canonicalEmail: null,
      accountHash: null,
    };
  }

  const accountHash = computeAccountHash({
    issuer,
    subject,
    canonicalEmail: emailCheck.email,
  });

  return {
    ok: true,
    issuer,
    subject,
    employeeScope,
    canonicalEmail: emailCheck.email,
    accountHash,
    accountId: `acc_${accountHash}`,
  };
}

/**
 * Create the HTTP request handler for `/mail/v1`.
 */
export function createMailApiHandler({
  db,
  getIam,
  getPolicy,
  getMailConfig,
  getTransport,
  reachabilityMonitor = null,
  authController,
  coordinator,
  connectionAdmit = null,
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
  const syncInFlightByAccount = new Set();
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

      const result = withImmediateTransaction(db, () => {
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
          const validRole = ['inbox', 'sent', 'archive', 'spam', 'other', 'unknown'].includes(folder.role)
            ? folder.role
            : 'unknown';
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
             subject = excluded.subject,
             snippet = excluded.snippet,
             body_text = COALESCE(excluded.body_text, mail_message.body_text),
             body_html_sanitized = COALESCE(excluded.body_html_sanitized, mail_message.body_html_sanitized),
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

      return result;
    } finally {
      syncInFlightByAccount.delete(accountId);
    }
  }

  return async function handleMailApi(req, res) {
    try {
      if (typeof connectionAdmit === 'function') {
        const admitted = connectionAdmit(req);
        if (!admitted?.ok) {
          throw new MailError('IAM_DENIED', { status: admitted?.status ?? 403 });
        }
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
          },
          settings,
          sync: { inFlight: identity.ok ? syncInFlightByAccount.has(identity.accountId) : false },
        });
      }

      // 2. POST /auth/start
      if (method === 'POST' && pathname === '/auth/start') {
        const body = await readJsonBody(req);
        assertOnlyKeys(body, new Set());
        const availability = await checkAvailability();
        if (!availability.reachable) {
          throw new MailError('TRANSPORT_UNAVAILABLE', { details: { reason: availability.reason } });
        }
        const current = authController.getAuthSnapshot(identity);
        if (current.state === 'connected') {
          return writeJson(res, 200, { auth: current });
        }
        if (current.state === 'unavailable') {
          throw new MailError('MAIL_NOT_BOUND', { details: { reason: current.reason } });
        }
        const next = await authController.startLogin(identity);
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

      // 4. POST /sync
      if (method === 'POST' && pathname === '/sync') {
        const body = await readJsonBody(req);
        assertOnlyKeys(body, new Set(['folderId']));
        if (body.folderId !== undefined && body.folderId !== null && (typeof body.folderId !== 'string' || body.folderId.trim() === '')) {
          throw new MailError('INVALID_INPUT', { details: { field: 'folderId' } });
        }
        const result = await syncAccountMailbox({
          accountId,
          folderId: typeof body.folderId === 'string' ? body.folderId.trim() : null,
        });
        return writeJson(res, 200, result);
      }

      // 5. GET /folders
      if (method === 'GET' && pathname === '/folders') {
        const rows = db.prepare(
          `SELECT folder_id AS id, display_name AS name, role, unread_count AS unreadCount
           FROM mail_folder
           WHERE account_id = ?
           ORDER BY CASE role WHEN 'inbox' THEN 0 WHEN 'sent' THEN 1 WHEN 'archive' THEN 2 WHEN 'spam' THEN 3 ELSE 4 END, display_name ASC`,
        ).all(accountId);
        return writeJson(res, 200, {
          folders: rows.map((r) => ({
            id: r.id,
            name: r.name,
            role: r.role,
            ...(r.unreadCount !== null && r.unreadCount !== undefined ? { unreadCount: Number(r.unreadCount) } : {}),
          })),
        });
      }

      // 6. GET /messages
      if (method === 'GET' && pathname === '/messages') {
        const folder = rawUrl.searchParams.get('folder') ?? '';
        const limit = parsePositiveIntParam(rawUrl.searchParams.get('limit'), { fallback: 50, min: 1, max: 100, field: 'limit' });
        const offset = parseNonNegativeIntParam(rawUrl.searchParams.get('cursor'), { fallback: 0, field: 'cursor' });

        const params = [accountId];
        let where = 'account_id = ?';
        if (folder !== '') {
          where += ' AND folder_id = ?';
          params.push(folder);
        }
        const rows = db.prepare(
          `SELECT message_id AS id, folder_id AS folderId, spam_state AS spamState,
                  is_read AS isRead, from_name AS fromName, from_addr AS fromAddr,
                  subject, snippet, received_at AS receivedAt,
                  (body_html_sanitized IS NOT NULL) AS hasHtml
           FROM mail_message
           WHERE ${where}
           ORDER BY received_at DESC, message_id ASC
           LIMIT ? OFFSET ?`,
        ).all(...params, limit + 1, offset);
        const hasMore = rows.length > limit;
        const page = hasMore ? rows.slice(0, limit) : rows;
        return writeJson(res, 200, {
          items: page.map((r) => ({
            id: r.id,
            folderId: r.folderId,
            spamState: r.spamState,
            isRead: r.isRead === 1,
            from: { name: r.fromName ?? '', email: r.fromAddr ?? '' },
            subject: r.subject,
            snippet: r.snippet,
            receivedAt: r.receivedAt,
            hasHtml: r.hasHtml === 1,
          })),
          nextCursor: hasMore ? String(offset + limit) : null,
        });
      }

      // 7. GET /messages/:id
      const msgMatch = /^\/messages\/([^/]+)$/u.exec(pathname);
      if (method === 'GET' && msgMatch) {
        const messageId = safeDecodeParam(msgMatch[1]);
        const row = db.prepare(
          'SELECT * FROM mail_message WHERE account_id = ? AND message_id = ?',
        ).get(accountId, messageId);
        if (!row) throw new MailError('NOT_FOUND');

        const bodyView = row.body_html_sanitized
          ? { kind: 'html', sanitizedHtml: row.body_html_sanitized }
          : { kind: 'text', text: row.body_text ?? '' };
        return writeJson(res, 200, {
          id: row.message_id,
          folderId: row.folder_id,
          spamState: row.spam_state,
          isRead: row.is_read === 1,
          headersWhitelist: safeJsonObject(row.raw_headers_whitelist_json),
          from: { name: row.from_name ?? '', email: row.from_addr ?? '' },
          to: safeJsonArray(row.to_json),
          cc: safeJsonArray(row.cc_json),
          subject: row.subject,
          receivedAt: row.received_at,
          bodyView,
          attachments: [],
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
        const created = createDraft(db, {
          accountId,
          employeeScope: identity.employeeScope,
          fromEmail: identity.canonicalEmail,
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
        return writeJson(res, snapshot.state === 'sent_unknown' ? 202 : 200, snapshot);
      }

      // 18. POST /send-jobs/:id/cancel
      const jobCancelMatch = /^\/send-jobs\/([^/]+)\/cancel$/u.exec(pathname);
      if (method === 'POST' && jobCancelMatch) {
        const jobId = safeDecodeParam(jobCancelMatch[1]);
        const body = await readJsonBody(req);
        assertOnlyKeys(body, new Set());
        return writeJson(res, 200, cancelSendJob(db, { accountId, jobId, clock }));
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
        const result = suggestRecipients(db, {
          accountId,
          selfEmail: identity.canonicalEmail,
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

      throw new MailError('NOT_FOUND');
    } catch (error) {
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
