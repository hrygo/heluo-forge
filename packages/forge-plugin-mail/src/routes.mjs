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

import { deleteContactBinding, listContactBindings, upsertContactBinding } from './domain/contact-bindings.mjs';
import { suggestRecipients } from './domain/contacts-ranking.mjs';
import { createDraft, getDraft, listDrafts, reviseDraft, softCancelDraft } from './domain/drafts.mjs';
import { extractPlainTextFromHtml, sanitizeEmailHtml } from './domain/html-sanitizer.mjs';
import { syncOabContacts } from './domain/oab-sync.mjs';
import { getProtectedPolicy, resetProtectedPolicy, updateProtectedPolicy } from './domain/protected-recipients.mjs';
import { cancelSendJob, getSendJob, listSendJobs } from './domain/send-coordinator.mjs';
import { cancelConfirmation, confirmSend, submitDraftSend } from './domain/send-gate.mjs';
import { reconcileSendJob } from './domain/sent-reconciler.mjs';
import { getSettings, updateSettings } from './domain/settings.mjs';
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
import { ensureAccountBinding, toIsoUtc } from './store/sqlite.mjs';
import { createSyncRunner } from './sync-runner.mjs';
import { MailError, toErrorResponse } from './transport/error-map.mjs';

export { CSRF_HEADER, MAIL_API_PREFIX, MAX_REQUEST_BODY_BYTES };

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
  getConnection = undefined,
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
          },
          settings,
          sync: { inFlight: identity.ok ? syncRunner.isInFlight(identity.accountId) : false },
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
        let row = db.prepare(
          'SELECT * FROM mail_message WHERE account_id = ? AND message_id = ?',
        ).get(accountId, messageId);
        if (!row) throw new MailError('NOT_FOUND');

        if (
          row.body_html_sanitized === null
          && row.body_text === null
          && row.server_mid
          && transport?.capabilities?.available
          && typeof transport.readMessage === 'function'
        ) {
          const detail = await transport.readMessage({ accountId, serverMid: row.server_mid });
          if (detail && typeof detail === 'object') {
            const rawHtml = typeof detail.bodyHtml === 'string' && detail.bodyHtml !== '' ? detail.bodyHtml : null;
            const sanitizedHtml = rawHtml ? sanitizeEmailHtml(rawHtml) : null;
            let bodyText = typeof detail.bodyText === 'string' && detail.bodyText !== '' ? detail.bodyText : null;
            if (bodyText === null && rawHtml !== null) {
              bodyText = extractPlainTextFromHtml(rawHtml);
            }
            const existingTo = safeJsonArray(row.to_json);
            const existingCc = safeJsonArray(row.cc_json);
            const existingHeaders = safeJsonObject(row.raw_headers_whitelist_json);
            const nextTo = existingTo.length === 0 && Array.isArray(detail.to) && detail.to.length > 0
              ? detail.to
              : existingTo;
            const nextCc = existingCc.length === 0 && Array.isArray(detail.cc) && detail.cc.length > 0
              ? detail.cc
              : existingCc;
            const nextHeaders = Object.keys(existingHeaders).length === 0
              && detail.headersWhitelist && typeof detail.headersWhitelist === 'object'
              && Object.keys(detail.headersWhitelist).length > 0
              ? detail.headersWhitelist
              : existingHeaders;
            const nextFromName = row.from_name || (typeof detail.fromName === 'string' && detail.fromName !== '' ? detail.fromName : null);
            const nextFromAddr = row.from_addr || (typeof detail.fromAddr === 'string' && detail.fromAddr !== '' ? detail.fromAddr.trim().toLowerCase() : null);
            const nextSentAt = row.sent_at || (typeof detail.sentAt === 'string' && detail.sentAt !== '' ? detail.sentAt : null);
            const hasBody = sanitizedHtml !== null || bodyText !== null;
            if (hasBody || nextTo !== existingTo || nextCc !== existingCc || nextHeaders !== existingHeaders) {
              const nowIso = toIsoUtc(clock());
              db.prepare(
                `UPDATE mail_message
                 SET from_name = ?, from_addr = ?, to_json = ?, cc_json = ?, sent_at = ?,
                     body_text = ?, body_html_sanitized = ?, raw_headers_whitelist_json = ?, updated_at = ?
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
                updated_at: nowIso,
              };
            }
          }
        }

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
        const selfEmails = typeof transport?.getOwnerEmails === 'function'
          ? transport.getOwnerEmails({ accountId })
          : null;
        const created = createDraft(db, {
          accountId,
          employeeScope: identity.employeeScope,
          fromEmail: identity.canonicalEmail,
          selfEmails,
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
