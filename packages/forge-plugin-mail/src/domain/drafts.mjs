/**
 * Draft authority with CAS revision control and effective-job locking (`040H §2, §5, §8.1`).
 */
import { randomUUID } from 'node:crypto';

import { normalizeEmailAddress } from '../config.mjs';
import { MailError } from '../transport/error-map.mjs';
import { toIsoUtc, withImmediateTransaction } from '../store/sqlite.mjs';
import { appendAuditEvent } from './audit.mjs';
import { computeDraftDigest, normalizeBodyText, normalizeSubject } from './digest.mjs';
import { deleteAllDraftAttachments, listDraftAttachments } from './draft-attachments.mjs';
import { extractPlainTextFromHtml, sanitizeComposeHtml } from './html-sanitizer.mjs';
import { applySignatureToHtml, applySignatureToText } from './signature.mjs';

export const MAX_DRAFT_BYTES = 262_144;
export const MAX_DRAFT_HTML_BYTES = 524_288;
export const EFFECTIVE_JOB_STATES = Object.freeze([
  'pending_undo', 'ready', 'sending', 'sent', 'failed_known', 'sent_unknown',
]);
const DRAFT_KINDS = new Set(['new', 'reply', 'reply_all', 'forward']);

export function normalizeRecipientList(raw, fieldName) {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    throw new MailError('INVALID_INPUT', { details: { field: fieldName } });
  }
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    const parsed = normalizeEmailAddress(item);
    if (!parsed.ok) {
      throw new MailError('INVALID_INPUT', { details: { field: fieldName } });
    }
    if (seen.has(parsed.email)) {
      throw new MailError('INVALID_INPUT', { details: { field: fieldName, reason: 'duplicate' } });
    }
    seen.add(parsed.email);
    out.push(parsed.email);
  }
  return out;
}

function assertNoCrossFieldDuplicates(to, cc, bcc) {
  const seen = new Set();
  for (const [field, list] of [['to', to], ['cc', cc], ['bcc', bcc]]) {
    for (const addr of list) {
      if (seen.has(addr)) {
        throw new MailError('INVALID_INPUT', { details: { field, reason: 'duplicate' } });
      }
      seen.add(addr);
    }
  }
}

function assertBodyBudget(subject, text, html = '') {
  const bytes = Buffer.byteLength(subject, 'utf8') + Buffer.byteLength(text, 'utf8');
  if (bytes > MAX_DRAFT_BYTES) {
    throw new MailError('INVALID_INPUT', { details: { field: 'body', reason: 'too-large' } });
  }
  if (typeof html === 'string' && Buffer.byteLength(html, 'utf8') > MAX_DRAFT_HTML_BYTES) {
    throw new MailError('INVALID_INPUT', { details: { field: 'html', reason: 'too-large' } });
  }
}

function getSourceAttachmentsForDraft(db, accountId, kind, sourceMessageId) {
  if (!sourceMessageId || !['forward', 'reply', 'reply_all'].includes(kind)) return [];
  const msg = db.prepare(
    'SELECT spam_state, attachments_json FROM mail_message WHERE account_id = ? AND message_id = ?',
  ).get(accountId, sourceMessageId);
  if (!msg || msg.spam_state !== 'clean') return [];
  const raw = safeParseJson(msg.attachments_json, []);
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item) => item && typeof item === 'object' && item.isInline !== true && item.kind !== 'inline')
    .slice(0, 50)
    .map((item) => ({
      id: String(item.id ?? ''),
      fileName: String(item.fileName ?? '未命名附件').slice(0, 200),
      mimeType: String(item.mimeType ?? 'application/octet-stream').slice(0, 128),
      byteSize: Math.max(0, Number(item.byteSize ?? 0) || 0),
      isInline: false,
      kind: item.kind === 'trs' ? 'trs' : 'attachment',
    }))
    .filter((item) => item.id !== '');
}

export function getLockingJob(db, accountId, draftId) {
  const row = db.prepare(
    `SELECT job_id AS jobId, state FROM mail_send_job
     WHERE account_id = ? AND draft_id = ?
       AND state IN ('pending_undo', 'ready', 'sending', 'sent', 'failed_known', 'sent_unknown')
     LIMIT 1`,
  ).get(accountId, draftId);
  return row ? { jobId: row.jobId, state: row.state } : null;
}

export function getLockingJobId(db, accountId, draftId) {
  return getLockingJob(db, accountId, draftId)?.jobId ?? null;
}

function safeParseJson(raw, fallback) {
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function formatDraftRow(db, row) {
  const lock = getLockingJob(db, row.account_id, row.draft_id);
  const attachments = listDraftAttachments(db, { accountId: row.account_id, draftId: row.draft_id, includeBlob: false });
  const sourceAttachments = getSourceAttachmentsForDraft(db, row.account_id, row.kind, row.source_message_id ?? null);
  return {
    draftId: row.draft_id,
    kind: row.kind,
    revision: Number(row.revision),
    state: row.state,
    sourceMessageId: row.source_message_id ?? null,
    from: row.from_addr,
    to: safeParseJson(row.to_json, []),
    cc: safeParseJson(row.cc_json, []),
    bcc: safeParseJson(row.bcc_json, []),
    subject: row.subject,
    text: row.text_body,
    html: typeof row.html_body === 'string' ? row.html_body : '',
    attachments,
    ...(sourceAttachments.length > 0 ? { sourceAttachments } : {}),
    thread: safeParseJson(row.thread_json, { inReplyTo: null, references: [] }),
    draftDigest: row.draft_digest,
    lockedByJobId: lock?.jobId ?? null,
    lockedByJobState: lock?.state ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function formatDraftToSummary(toJson) {
  const list = safeParseJson(toJson, []);
  if (!Array.isArray(list) || list.length === 0) return '';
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

function formatDraftSnippet(textBody) {
  if (typeof textBody !== 'string' || textBody === '') return '';
  for (const rawLine of textBody.split(/\r?\n/u)) {
    const line = rawLine.replace(/\s+/gu, ' ').trim();
    if (!line) continue;
    if (/^[-_=*]{3,}$/u.test(line) || /^-{3,}\s*(?:原始邮件|转发邮件)\s*-{3,}$/u.test(line)) continue;
    return line.length > 80 ? `${line.slice(0, 80)}…` : line;
  }
  return '';
}

export function listDrafts(db, { accountId, state = null, limit = 50, cursor = null }) {
  const safeLimit = Math.max(1, Math.min(100, Number.isSafeInteger(Number(limit)) ? Number(limit) : 50));
  const offset = cursor ? Math.max(0, Number.parseInt(String(cursor), 10) || 0) : 0;
  const params = [accountId];
  let where = 'account_id = ?';
  if (state === 'active' || state === 'cancelled') {
    where += ' AND state = ?';
    params.push(state);
    if (state === 'active') {
      where += " AND NOT EXISTS (SELECT 1 FROM mail_send_job j WHERE j.account_id = mail_draft.account_id AND j.draft_id = mail_draft.draft_id AND j.state = 'sent')";
    }
  }
  const rows = db.prepare(
    `SELECT draft_id, account_id, kind, revision, state, subject, to_json, text_body, updated_at,
            (SELECT COUNT(*) FROM mail_draft_attachment a WHERE a.account_id = mail_draft.account_id AND a.draft_id = mail_draft.draft_id) AS attachment_count
     FROM mail_draft
     WHERE ${where}
     ORDER BY updated_at DESC, draft_id ASC
     LIMIT ? OFFSET ?`,
  ).all(...params, safeLimit + 1, offset);
  const hasMore = rows.length > safeLimit;
  const page = hasMore ? rows.slice(0, safeLimit) : rows;
  return {
    items: page.map((row) => {
      const lock = getLockingJob(db, row.account_id, row.draft_id);
      return {
        draftId: row.draft_id,
        kind: row.kind,
        revision: Number(row.revision),
        state: row.state,
        lockedByJobId: lock?.jobId ?? null,
        lockedByJobState: lock?.state ?? null,
        subject: row.subject,
        toSummary: formatDraftToSummary(row.to_json),
        toList: safeParseJson(row.to_json, []),
        snippet: formatDraftSnippet(row.text_body),
        attachmentCount: Number(row.attachment_count ?? 0),
        updatedAt: row.updated_at,
      };
    }),
    nextCursor: hasMore ? String(offset + safeLimit) : null,
  };
}

export function getDraft(db, { accountId, draftId }) {
  const row = db.prepare(
    'SELECT * FROM mail_draft WHERE account_id = ? AND draft_id = ?',
  ).get(accountId, draftId);
  if (!row) throw new MailError('NOT_FOUND');
  return formatDraftRow(db, row);
}

function extractBareEmail(raw) {
  if (typeof raw !== 'string') return raw;
  const trimmed = raw.trim();
  const lt = trimmed.lastIndexOf('<');
  const gt = trimmed.lastIndexOf('>');
  if (lt >= 0 && gt > lt) {
    return trimmed.slice(lt + 1, gt).trim();
  }
  return trimmed;
}

const SUBJECT_PREFIX_RE = /^(?:(?:re|fwd|fw)\s*[:：]|(?:回复|答复|转发)\s*[:：])\s*/iu;

/**
 * Strip stacked reply/forward prefixes (ASCII/full-width, EN/CN) and emit a
 * single canonical `Re: ` or `Fwd: ` prefix.
 */
export function formatReplyForwardSubject(rawSubject, kind) {
  let core = String(rawSubject ?? '').trim();
  while (SUBJECT_PREFIX_RE.test(core)) {
    core = core.replace(SUBJECT_PREFIX_RE, '').trim();
  }
  const prefix = kind === 'forward' ? 'Fwd: ' : 'Re: ';
  return core ? `${prefix}${core}` : (kind === 'forward' ? 'Fwd:' : 'Re:');
}

function escapeQuoteHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function buildReferenceQuoteHtml(normalizedSource, kind) {
  const heading = kind === 'forward' ? '转发邮件' : '原始邮件';
  const paragraphs = String(normalizedSource ?? '')
    .replace(/\r\n?/gu, '\n')
    .split(/\n{2,}/u)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => `<p>${escapeQuoteHtml(part).replaceAll('\n', '<br />')}</p>`)
    .join('');
  return `<blockquote class="ReferenceQuote"><p><strong>${heading}</strong></p>${paragraphs}</blockquote>`;
}

export function createDraft(db, {
  accountId,
  employeeScope,
  fromEmail,
  selfEmails = null,
  signatureText = '',
  input,
  nowIso = toIsoUtc(),
}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new MailError('INVALID_INPUT');
  }
  if (Array.isArray(input.attachments) && input.attachments.length > 0) {
    throw new MailError('INVALID_INPUT', { details: { field: 'attachments' } });
  }
  const allowed = new Set(['kind', 'sourceMessageId', 'to', 'cc', 'bcc', 'subject', 'text', 'html', 'attachments', 'includeSignature']);
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) throw new MailError('INVALID_INPUT', { details: { field: key } });
  }
  if (input.html !== undefined && typeof input.html !== 'string') {
    throw new MailError('INVALID_INPUT', { details: { field: 'html' } });
  }
  if (input.includeSignature !== undefined && typeof input.includeSignature !== 'boolean') {
    throw new MailError('INVALID_INPUT', { details: { field: 'includeSignature' } });
  }

  const kind = input.kind ?? 'new';
  if (!DRAFT_KINDS.has(kind)) {
    throw new MailError('INVALID_INPUT', { details: { field: 'kind' } });
  }
  const from = normalizeEmailAddress(fromEmail);
  if (!from.ok) throw new MailError('MAIL_NOT_BOUND');
  const selfSet = new Set([from.email]);
  if (Array.isArray(selfEmails)) {
    for (const item of selfEmails) {
      const parsed = normalizeEmailAddress(extractBareEmail(item));
      if (parsed.ok) selfSet.add(parsed.email);
    }
  }

  let to = normalizeRecipientList(input.to, 'to');
  let cc = normalizeRecipientList(input.cc, 'cc');
  const bcc = normalizeRecipientList(input.bcc, 'bcc');
  let subject = normalizeSubject(input.subject ?? '');
  let html = typeof input.html === 'string' && input.html.trim() !== ''
    ? sanitizeComposeHtml(input.html).html
    : '';
  let text = normalizeBodyText(
    (input.text ?? '') !== ''
      ? input.text
      : (html ? sanitizeComposeHtml(html).text : ''),
  );
  let sourceMessageId = null;
  let thread = { inReplyTo: null, references: [] };

  return withImmediateTransaction(db, () => {
    if (input.sourceMessageId !== undefined && input.sourceMessageId !== null && input.sourceMessageId !== '') {
      const msg = db.prepare(
        'SELECT * FROM mail_message WHERE account_id = ? AND message_id = ?',
      ).get(accountId, String(input.sourceMessageId));
      if (!msg) throw new MailError('NOT_FOUND');
      if (msg.spam_state === 'spam') {
        throw new MailError('INVALID_INPUT', { details: { field: 'sourceMessageId', reason: 'spam-blocked' } });
      }
      sourceMessageId = msg.message_id;
      const headers = safeParseJson(msg.raw_headers_whitelist_json, {});
      const messageIdHeader = typeof headers['message-id'] === 'string' ? headers['message-id'] : msg.server_mid;
      const existingRefs = Array.isArray(headers.references) ? headers.references.map(String) : [];
      if (kind === 'reply' || kind === 'reply_all') {
        thread = {
          inReplyTo: messageIdHeader || null,
          references: [...existingRefs, ...(messageIdHeader ? [messageIdHeader] : [])],
        };
        if (to.length === 0 && msg.from_addr) {
          const sender = normalizeEmailAddress(extractBareEmail(msg.from_addr));
          if (sender.ok && !selfSet.has(sender.email)) to = [sender.email];
        }
        if (kind === 'reply_all' && cc.length === 0) {
          const pool = [
            ...safeParseJson(msg.to_json, []),
            ...safeParseJson(msg.cc_json, []),
          ];
          const existingSet = new Set([...selfSet, ...to, ...bcc]);
          for (const entry of pool) {
            const addr = typeof entry === 'string' ? entry : (entry?.email ?? entry?.address);
            const parsed = normalizeEmailAddress(extractBareEmail(addr));
            if (parsed.ok && !existingSet.has(parsed.email)) {
              existingSet.add(parsed.email);
              cc.push(parsed.email);
            }
          }
        }
      }
      if (!subject && msg.subject) {
        subject = formatReplyForwardSubject(msg.subject, kind);
      }
      const divider = kind === 'forward' ? '---------- 转发邮件 ----------' : '---------- 原始邮件 ----------';
      const rawSourceBody = (typeof msg.body_text === 'string' && msg.body_text.trim() !== '')
        ? msg.body_text
        : (msg.body_html_sanitized ? extractPlainTextFromHtml(msg.body_html_sanitized) : '');
      if (rawSourceBody && !text.includes('---------- 原始邮件 ----------') && !text.includes('---------- 转发邮件 ----------')) {
        const normalizedSource = normalizeBodyText(rawSourceBody);
        const signatureReserve = signatureText ? Buffer.byteLength(String(signatureText), 'utf8') + 64 : 0;
        const baseBytes = Buffer.byteLength(subject, 'utf8') + Buffer.byteLength(text, 'utf8') + Buffer.byteLength(divider, 'utf8') + signatureReserve + 128;
        const quoteBudget = Math.max(0, MAX_DRAFT_BYTES - baseBytes);
        if (quoteBudget > 64) {
          let quoted = normalizedSource
            .split('\n')
            .map((line) => `> ${line}`)
            .join('\n');
          let htmlSource = normalizedSource;
          const marker = '\n[原邮件较长，已截断引用]';
          if (Buffer.byteLength(quoted, 'utf8') > quoteBudget) {
            const target = Math.max(0, quoteBudget - Buffer.byteLength(marker, 'utf8'));
            let sliceLen = Math.min(quoted.length, target);
            while (sliceLen > 0 && Buffer.byteLength(quoted.slice(0, sliceLen), 'utf8') > target) {
              sliceLen = Math.floor(sliceLen * 0.9);
            }
            quoted = `${quoted.slice(0, sliceLen).trimEnd()}${marker}`;
            htmlSource = quoted
              .split('\n')
              .map((line) => line.replace(/^> ?/u, ''))
              .join('\n');
          }
          const quoteBlock = `${divider}\n${quoted}`;
          text = text.trim() ? `${text.trimEnd()}\n\n${quoteBlock}` : `\n\n${quoteBlock}`;
          if (html && !html.includes('ReferenceQuote')) {
            html = sanitizeComposeHtml(`${html}${buildReferenceQuoteHtml(htmlSource, kind)}`).html;
          }
        }
      }
    }

    if (input.includeSignature !== false && signatureText && String(signatureText).trim() !== '') {
      text = normalizeBodyText(applySignatureToText(text, signatureText));
      if (html) {
        html = sanitizeComposeHtml(applySignatureToHtml(html, signatureText)).html;
      }
    }

    assertNoCrossFieldDuplicates(to, cc, bcc);
    assertBodyBudget(subject, text, html);

    const draftId = `dr_${randomUUID()}`;
    const draftDigest = computeDraftDigest({
      employeeScope,
      accountId,
      from: from.email,
      to,
      cc,
      bcc,
      subject,
      text,
      html,
      kind,
      sourceMessageId,
      thread,
      attachments: [],
    });

    const snapshot = {
      draftId,
      kind,
      sourceMessageId,
      from: from.email,
      to,
      cc,
      bcc,
      subject,
      text,
      ...(html ? { html } : {}),
      thread,
      attachments: [],
    };

    db.prepare(
      `INSERT INTO mail_draft (
         draft_id, account_id, revision, state, kind, source_message_id,
         from_addr, to_json, cc_json, bcc_json, subject, text_body, html_body, thread_json,
         draft_digest, created_at, updated_at
       ) VALUES (?, ?, 1, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      draftId,
      accountId,
      kind,
      sourceMessageId,
      from.email,
      JSON.stringify(to),
      JSON.stringify(cc),
      JSON.stringify(bcc),
      subject,
      text,
      html || null,
      JSON.stringify(thread),
      draftDigest,
      nowIso,
      nowIso,
    );

    db.prepare(
      `INSERT INTO mail_draft_revision (account_id, draft_id, revision, digest, snapshot_json, created_at)
       VALUES (?, ?, 1, ?, ?, ?)`,
    ).run(accountId, draftId, draftDigest, JSON.stringify(snapshot), nowIso);

    appendAuditEvent(db, {
      at: nowIso,
      accountId,
      actorEvent: 'user',
      action: 'draft.create',
      outcome: 'ok',
      draftId,
      digest: draftDigest.slice(0, 23),
      count: to.length + cc.length + bcc.length,
    });

    return { draftId, revision: 1, draftDigest };
  });
}

export function reviseDraft(db, {
  accountId,
  employeeScope,
  draftId,
  expectedRevision,
  patch,
  nowIso = toIsoUtc(),
}) {
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) {
    throw new MailError('INVALID_INPUT', { details: { field: 'expectedRevision' } });
  }
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new MailError('INVALID_INPUT', { details: { field: 'patch' } });
  }
  if (Array.isArray(patch.attachments) && patch.attachments.length > 0) {
    throw new MailError('INVALID_INPUT', { details: { field: 'attachments' } });
  }
  const allowed = new Set(['to', 'cc', 'bcc', 'subject', 'text', 'html', 'attachments']);
  for (const key of Object.keys(patch)) {
    if (!allowed.has(key)) throw new MailError('INVALID_INPUT', { details: { field: `patch.${key}` } });
  }
  if (Object.hasOwn(patch, 'html') && patch.html !== null && typeof patch.html !== 'string') {
    throw new MailError('INVALID_INPUT', { details: { field: 'patch.html' } });
  }

  return withImmediateTransaction(db, () => {
    const row = db.prepare('SELECT * FROM mail_draft WHERE account_id = ? AND draft_id = ?').get(accountId, draftId);
    if (!row) throw new MailError('NOT_FOUND');
    if (getLockingJobId(db, accountId, draftId) !== null) {
      throw new MailError('STALE_REVISION', { details: { reason: 'draft-locked' } });
    }
    if (row.state !== 'active' || Number(row.revision) !== expectedRevision) {
      throw new MailError('STALE_REVISION');
    }

    const to = Object.hasOwn(patch, 'to') ? normalizeRecipientList(patch.to, 'to') : safeParseJson(row.to_json, []);
    const cc = Object.hasOwn(patch, 'cc') ? normalizeRecipientList(patch.cc, 'cc') : safeParseJson(row.cc_json, []);
    const bcc = Object.hasOwn(patch, 'bcc') ? normalizeRecipientList(patch.bcc, 'bcc') : safeParseJson(row.bcc_json, []);
    assertNoCrossFieldDuplicates(to, cc, bcc);

    const subject = Object.hasOwn(patch, 'subject') ? normalizeSubject(patch.subject ?? '') : row.subject;
    let html = typeof row.html_body === 'string' ? row.html_body : '';
    let derivedTextFromHtml = null;
    if (Object.hasOwn(patch, 'html')) {
      const sanitized = patch.html ? sanitizeComposeHtml(patch.html) : { html: '', text: '' };
      html = sanitized.html;
      derivedTextFromHtml = sanitized.text;
    }
    const text = Object.hasOwn(patch, 'text')
      ? normalizeBodyText(patch.text ?? '')
      : (derivedTextFromHtml !== null && row.text_body === '' ? normalizeBodyText(derivedTextFromHtml) : row.text_body);
    assertBodyBudget(subject, text, html);

    const attachments = listDraftAttachments(db, { accountId, draftId, includeBlob: false });
    const thread = safeParseJson(row.thread_json, { inReplyTo: null, references: [] });
    const nextRevision = expectedRevision + 1;
    const draftDigest = computeDraftDigest({
      employeeScope,
      accountId,
      from: row.from_addr,
      to,
      cc,
      bcc,
      subject,
      text,
      html,
      kind: row.kind,
      sourceMessageId: row.source_message_id ?? null,
      thread,
      attachments,
    });

    const snapshot = {
      draftId,
      kind: row.kind,
      sourceMessageId: row.source_message_id ?? null,
      from: row.from_addr,
      to,
      cc,
      bcc,
      subject,
      text,
      ...(html ? { html } : {}),
      thread,
      attachments: attachments.map(({ attachmentId, fileName, mimeType, byteSize, sha256, sourceKind }) => ({
        attachmentId,
        fileName,
        mimeType,
        byteSize,
        sha256,
        sourceKind,
      })),
    };

    const res = db.prepare(
      `UPDATE mail_draft
       SET revision = ?, to_json = ?, cc_json = ?, bcc_json = ?, subject = ?, text_body = ?, html_body = ?,
           draft_digest = ?, updated_at = ?
       WHERE account_id = ? AND draft_id = ? AND revision = ? AND state = 'active'`,
    ).run(
      nextRevision,
      JSON.stringify(to),
      JSON.stringify(cc),
      JSON.stringify(bcc),
      subject,
      text,
      html || null,
      draftDigest,
      nowIso,
      accountId,
      draftId,
      expectedRevision,
    );
    if (Number(res.changes ?? 0) !== 1) throw new MailError('STALE_REVISION');

    db.prepare(
      `INSERT INTO mail_draft_revision (account_id, draft_id, revision, digest, snapshot_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(accountId, draftId, nextRevision, draftDigest, JSON.stringify(snapshot), nowIso);

    db.prepare(
      `UPDATE mail_send_confirmation SET state = 'cancelled'
       WHERE account_id = ? AND draft_id = ? AND state = 'valid'`,
    ).run(accountId, draftId);

    appendAuditEvent(db, {
      at: nowIso,
      accountId,
      actorEvent: 'user',
      action: 'draft.revise',
      outcome: 'ok',
      draftId,
      digest: draftDigest.slice(0, 23),
      count: to.length + cc.length + bcc.length,
    });

    return { revision: nextRevision, draftDigest };
  });
}

export function softCancelDraft(db, { accountId, draftId, expectedRevision, nowIso = toIsoUtc() }) {
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) {
    throw new MailError('INVALID_INPUT', { details: { field: 'expectedRevision' } });
  }
  return withImmediateTransaction(db, () => {
    const row = db.prepare('SELECT * FROM mail_draft WHERE account_id = ? AND draft_id = ?').get(accountId, draftId);
    if (!row) throw new MailError('NOT_FOUND');
    if (getLockingJobId(db, accountId, draftId) !== null) {
      throw new MailError('STALE_REVISION', { details: { reason: 'draft-locked' } });
    }
    if (row.state !== 'active' || Number(row.revision) !== expectedRevision) {
      throw new MailError('STALE_REVISION');
    }

    const nextRevision = expectedRevision + 1;
    const res = db.prepare(
      `UPDATE mail_draft SET state = 'cancelled', revision = ?, updated_at = ?
       WHERE account_id = ? AND draft_id = ? AND revision = ? AND state = 'active'`,
    ).run(nextRevision, nowIso, accountId, draftId, expectedRevision);
    if (Number(res.changes ?? 0) !== 1) throw new MailError('STALE_REVISION');

    db.prepare(
      `INSERT INTO mail_draft_revision (account_id, draft_id, revision, digest, snapshot_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(
      accountId,
      draftId,
      nextRevision,
      row.draft_digest,
      JSON.stringify({ state: 'cancelled', revision: nextRevision }),
      nowIso,
    );

    db.prepare(
      `UPDATE mail_send_confirmation SET state = 'cancelled'
       WHERE account_id = ? AND draft_id = ? AND state = 'valid'`,
    ).run(accountId, draftId);

    deleteAllDraftAttachments(db, { accountId, draftId });

    appendAuditEvent(db, {
      at: nowIso,
      accountId,
      actorEvent: 'user',
      action: 'draft.cancel',
      outcome: 'ok',
      draftId,
      digest: row.draft_digest.slice(0, 23),
    });

    return { state: 'cancelled', revision: nextRevision };
  });
}
