/**
 * Shared on-demand message body hydration helper reused by:
 *   - `GET /messages/:id`
 *   - `POST /messages/:id/handoff-draft`
 *   - `forge_mail_read_context`
 *
 * Ensures AI context reads and handoff drafts never silently mistake a list
 * preview snippet for a full message body when the transport is available.
 */
import { extractPlainTextFromHtml, needsSanitizedHtmlUpgrade, sanitizeEmailHtml } from './html-sanitizer.mjs';
import { syncMessageFtsRow } from './search.mjs';
import { toIsoUtc } from '../store/sqlite.mjs';

const VALID_ATTACHMENT_KINDS = new Set(['attachment', 'inline', 'trs']);

function safeJsonArrayLocal(raw) {
  if (typeof raw !== 'string' || raw === '') return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function safeJsonObjectLocal(raw) {
  if (typeof raw !== 'string' || raw === '') return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function sanitizeAttachmentListLocal(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw.slice(0, 100)) {
    if (!item || typeof item !== 'object') continue;
    const kind = VALID_ATTACHMENT_KINDS.has(item.kind) ? item.kind : (item.isInline ? 'inline' : 'attachment');
    const contentId = typeof item.contentId === 'string' && item.contentId.trim() !== ''
      ? item.contentId.trim().replace(/^<|>$/gu, '').slice(0, 256)
      : '';
    out.push({
      id: typeof item.id === 'string' && item.id !== '' ? item.id.slice(0, 256) : `att_${out.length}`,
      fileName: typeof item.fileName === 'string' && item.fileName !== '' ? item.fileName.slice(0, 256) : '未命名附件',
      mimeType: typeof item.mimeType === 'string' && item.mimeType !== '' ? item.mimeType.slice(0, 128) : 'application/octet-stream',
      byteSize: Math.max(0, Number(item.byteSize ?? 0) || 0),
      isInline: kind === 'inline' || item.isInline === true,
      kind,
      ...(contentId ? { contentId } : {}),
    });
  }
  return out;
}

export function hasHydratedBody(row) {
  if (!row || typeof row !== 'object') return false;
  const hasHtml = typeof row.body_html_sanitized === 'string' && row.body_html_sanitized !== '';
  const hasText = typeof row.body_text === 'string' && row.body_text !== '';
  return hasHtml || hasText;
}

export async function hydrateMessageBodyIfNeeded({
  db,
  accountId,
  row,
  transport,
  webmailOrigin = '',
  forceAddressCheck = false,
  forceRichUpgrade = false,
  rethrowErrors = false,
  shouldCommit = null,
  clock = () => Date.now(),
}) {
  if (!row || typeof row !== 'object') {
    return { row: null, bodyHydrated: false, snippetOnly: true };
  }
  const existingTo = safeJsonArrayLocal(row.to_json);
  const existingCc = safeJsonArrayLocal(row.cc_json);
  const existingHeaders = safeJsonObjectLocal(row.raw_headers_whitelist_json);
  const existingAttachments = safeJsonArrayLocal(row.attachments_json);
  const needsBody = row.body_html_sanitized === null && row.body_text === null;
  const needsRichUpgrade = forceRichUpgrade && row.spam_state === 'clean' && needsSanitizedHtmlUpgrade(row.body_html_sanitized);
  const needsAttachments = Number(row.has_attachment ?? 0) === 1 && existingAttachments.length === 0;
  const shouldFetch = (needsBody || needsRichUpgrade || forceAddressCheck || needsAttachments)
    && Boolean(row.server_mid)
    && Boolean(transport?.capabilities?.available)
    && typeof transport?.readMessage === 'function';

  if (!shouldFetch) {
    const hydrated = hasHydratedBody(row);
    return { row, bodyHydrated: hydrated, snippetOnly: !hydrated };
  }

  let detail = null;
  try {
    detail = await transport.readMessage({ accountId, serverMid: row.server_mid });
  } catch (err) {
    if (rethrowErrors || err?.code === 'AUTH_ACCOUNT_MISMATCH') throw err;
    const hydrated = hasHydratedBody(row);
    return { row, bodyHydrated: hydrated, snippetOnly: !hydrated };
  }

  if (!detail || typeof detail !== 'object') {
    const hydrated = hasHydratedBody(row);
    return { row, bodyHydrated: hydrated, snippetOnly: !hydrated };
  }

  // Re-verify caller admission / epoch / DB lifecycle BEFORE committing to SQLite
  // so aborted or torn-down background tasks never persist stale data or hit closed DBs.
  if (typeof shouldCommit === 'function' && !shouldCommit()) {
    const hydrated = hasHydratedBody(row);
    return { row, bodyHydrated: hydrated, snippetOnly: !hydrated, aborted: true };
  }

  const nextAttachments = Array.isArray(detail.attachments)
    ? sanitizeAttachmentListLocal(detail.attachments)
    : existingAttachments;
  const rawHtml = typeof detail.bodyHtml === 'string' && detail.bodyHtml !== '' ? detail.bodyHtml : null;
  const sanitizedHtml = rawHtml
    ? sanitizeEmailHtml(rawHtml, {
      mode: row.spam_state === 'clean' ? 'rich' : 'strict',
      spamLocked: row.spam_state === 'spam',
      attachments: nextAttachments,
      webmailOrigin,
    })
    : row.body_html_sanitized;
  let bodyText = typeof detail.bodyText === 'string' && detail.bodyText !== '' ? detail.bodyText : null;
  if (bodyText === null && rawHtml !== null) {
    bodyText = extractPlainTextFromHtml(rawHtml);
  }
  if (bodyText === null) bodyText = row.body_text;
  const nextTo = Array.isArray(detail.to) && detail.to.length > 0 ? detail.to : existingTo;
  const nextCc = Array.isArray(detail.cc) && detail.cc.length > 0 ? detail.cc : existingCc;
  const nextHeaders = detail.headersWhitelist && typeof detail.headersWhitelist === 'object'
    && Object.keys(detail.headersWhitelist).length > 0
    ? detail.headersWhitelist
    : existingHeaders;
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

  let updated = row;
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
      row.message_id,
    );
    updated = {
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
    syncMessageFtsRow(db, updated);
  }

  const hydrated = hasHydratedBody(updated);
  return { row: updated, bodyHydrated: hydrated, snippetOnly: !hydrated };
}
