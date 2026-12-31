/**
 * Enterprise-neutral office email templates, per-account custom templates CRUD,
 * and idempotent personal signature helpers.
 * Compatible with Stage 1 plain-text transport (`SendGate` + `MailDlp`).
 * Repeated application strips prior template markers and never duplicates signatures.
 */
import { randomUUID } from 'node:crypto';

import { toIsoUtc, withImmediateTransaction } from '../store/sqlite.mjs';
import { MailError } from '../transport/error-map.mjs';
import { appendAuditEvent } from './audit.mjs';
import { applySignatureToText, SIGNATURE_DELIMITER, stripSignatureFromText } from './signature.mjs';

export { applySignatureToText, SIGNATURE_DELIMITER, stripSignatureFromText };
export const MAX_CUSTOM_TEMPLATES = 50;
export const MAX_TEMPLATE_NAME_CHARS = 60;
export const MAX_TEMPLATE_BODY_CHARS = 16_384;
const VALID_CATEGORIES = new Set(['office', 'notice', 'minutes', 'business', 'custom']);
const CST_OFFSET_MS = 8 * 3_600_000;
const GREETING_RE = /^.{1,40}[：:]$/u;
const GREETING_INLINE_RE = /^(?<greet>(?:各位好|各位同事|各位领导|各位|大家好|您好|你好|尊敬的[^，,：:\n]{1,30}|[^\s，,：:\n]{1,12}(?:老师|总|经理|主任|同事|同学|女士|先生))[，,：:])\s*(?<rest>[\s\S]*)$/u;
const CLOSING_RE = /^(谢谢|感谢|此致|敬礼|顺颂|祝好|盼复|如蒙|烦请|如有疑问请随时沟通|请按时间节点完成确认与反馈|以上纪要如有补充或异议|Regards|Best|Thanks)/iu;
const TEMPLATE_BANNER_RE = /^【(?:日常正式办公|通知与提醒|会议纪要与项目进展|正式商务邮件)】\n+/u;
const TEMPLATE_DIVIDER_RE = /^-{3,}\n+/u;

export const OFFICE_TEMPLATES = Object.freeze([
  Object.freeze({
    id: 'office-standard',
    name: '日常正式办公',
    description: '日常沟通、事项确认、资料提交与工作汇报',
    defaultGreeting: '您好：',
    defaultClosing: '如有疑问请随时沟通，谢谢。',
    sectionHeading: '',
  }),
  Object.freeze({
    id: 'office-notice',
    name: '通知与提醒',
    description: '通知发布、截止时间提醒与重点注意事项',
    defaultGreeting: '各位同事：',
    defaultClosing: '请按时间节点完成确认与反馈，谢谢配合。',
    sectionHeading: '【核心事项与时间节点】',
  }),
  Object.freeze({
    id: 'office-minutes',
    name: '会议纪要与项目进展',
    description: '会议纪要、阶段进展、决议与行动项清单',
    defaultGreeting: '各位好：',
    defaultClosing: '以上纪要如有补充或异议，请及时回复，谢谢。',
    sectionHeading: '【决议与行动项】',
  }),
  Object.freeze({
    id: 'business-formal',
    name: '正式商务邮件',
    description: '跨部门或外部正式商务往来',
    defaultGreeting: '尊敬的老师/女士/先生：',
    defaultClosing: '顺颂商祺。',
    sectionHeading: '',
  }),
]);

export function listOfficeTemplates() {
  return OFFICE_TEMPLATES.map((t) => ({
    id: t.id,
    name: t.name,
    description: t.description,
  }));
}

export function applyOfficeTemplate({ templateId, text = '', signatureText = '' }) {
  const template = OFFICE_TEMPLATES.find((t) => t.id === templateId);
  if (!template) return null;

  // Strip quoted tail and prior signature / template markers for idempotency.
  const withoutSig = stripSignatureFromText(String(text ?? ''));
  const quoteIdx = withoutSig.indexOf('\n\n---------- ');
  const editable = quoteIdx >= 0 ? withoutSig.slice(0, quoteIdx) : withoutSig;
  const quotedTail = quoteIdx >= 0 ? withoutSig.slice(quoteIdx) : '';

  let cleaned = editable.replace(/\r\n/gu, '\n').trim();
  cleaned = cleaned.replace(TEMPLATE_BANNER_RE, '').replace(TEMPLATE_DIVIDER_RE, '');

  const paragraphs = cleaned
    .split(/\n{2,}/u)
    .map((p) => p.trim())
    .filter(Boolean);

  let greeting = template.defaultGreeting;
  let closing = template.defaultClosing;
  const bodyParts = [...paragraphs];

  if (bodyParts.length > 0 && GREETING_RE.test(bodyParts[0])) {
    greeting = bodyParts.shift();
  } else if (bodyParts.length > 0) {
    const inlineMatch = GREETING_INLINE_RE.exec(bodyParts[0]);
    if (inlineMatch?.groups?.greet) {
      greeting = inlineMatch.groups.greet.replace(/[，,]$/u, '：');
      const rest = inlineMatch.groups.rest.trim();
      if (rest) bodyParts[0] = rest;
      else bodyParts.shift();
    }
  }
  if (bodyParts.length > 0 && bodyParts[bodyParts.length - 1].length <= 60 && CLOSING_RE.test(bodyParts[bodyParts.length - 1])) {
    closing = bodyParts.pop();
  }

  // Remove previously injected sectionHeading if re-applying the same template.
  const bodyCleaned = bodyParts.filter((part) => !/^【(?:核心事项与时间节点|决议与行动项)】$/u.test(part));
  const coreBody = bodyCleaned.length > 0 ? bodyCleaned.join('\n\n') : '（在此填写正文内容）';

  const assembled = [
    greeting,
    ...(template.sectionHeading ? [template.sectionHeading] : []),
    coreBody,
    closing,
  ].join('\n\n');

  const withQuote = `${assembled}${quotedTail}`;
  return applySignatureToText(withQuote, signatureText);
}

function formatCstDate(ms = Date.now()) {
  const shifted = new Date(ms + CST_OFFSET_MS);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function expandTemplatePlaceholders(body, context = {}, nowMs = Date.now()) {
  const dateStr = typeof context?.date === 'string' && context.date.trim() !== ''
    ? context.date.trim().slice(0, 32)
    : formatCstDate(nowMs);
  const senderStr = typeof context?.sender === 'string' ? context.sender.trim().slice(0, 80) : '';
  const subjectStr = typeof context?.subject === 'string' ? context.subject.trim().slice(0, 160) : '';
  return String(body ?? '').replace(/\{\{\s*(date|日期|sender|发件人|subject|主题)\s*\}\}/gu, (_match, key) => {
    if (key === 'date' || key === '日期') return dateStr;
    if (key === 'sender' || key === '发件人') return senderStr;
    return subjectStr;
  });
}

function formatCustomTemplateRow(row) {
  return {
    id: row.template_id,
    source: 'custom',
    name: row.name,
    description: row.description ?? '',
    category: row.category,
    subjectPrefix: row.subject_prefix ?? '',
    bodyTemplate: row.body_template,
    version: Number(row.version),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function listAllTemplates(db, accountId) {
  const builtin = OFFICE_TEMPLATES.map((t) => ({
    id: t.id,
    source: 'builtin',
    name: t.name,
    description: t.description,
    category: t.id.startsWith('business') ? 'business' : t.id.replace(/^office-/u, ''),
    subjectPrefix: '',
    bodyTemplate: [t.defaultGreeting, ...(t.sectionHeading ? [t.sectionHeading] : []), '（在此填写正文内容）', t.defaultClosing].join('\n\n'),
  }));
  const rows = db.prepare(
    `SELECT * FROM mail_template
     WHERE account_id = ?
     ORDER BY updated_at DESC, template_id DESC`,
  ).all(accountId);
  return {
    builtin,
    custom: rows.map(formatCustomTemplateRow),
  };
}

export function createCustomTemplate(db, {
  accountId,
  name,
  description = '',
  category = 'custom',
  subjectPrefix = '',
  bodyTemplate,
  clock = () => Date.now(),
}) {
  const cleanName = typeof name === 'string' ? name.trim() : '';
  if (!cleanName || cleanName.length > MAX_TEMPLATE_NAME_CHARS) {
    throw new MailError('INVALID_INPUT', { details: { field: 'name' } });
  }
  const cleanBody = typeof bodyTemplate === 'string' ? bodyTemplate.replace(/\r\n/gu, '\n') : '';
  if (!cleanBody.trim() || cleanBody.length > MAX_TEMPLATE_BODY_CHARS) {
    throw new MailError('INVALID_INPUT', { details: { field: 'bodyTemplate' } });
  }
  const cleanCategory = VALID_CATEGORIES.has(category) ? category : 'custom';
  const cleanDesc = typeof description === 'string' ? description.trim().slice(0, 160) : '';
  const cleanPrefix = typeof subjectPrefix === 'string' ? subjectPrefix.trim().slice(0, 40) : '';
  const nowIso = toIsoUtc(clock());

  return withImmediateTransaction(db, () => {
    const count = Number(db.prepare(
      'SELECT COUNT(*) AS c FROM mail_template WHERE account_id = ?',
    ).get(accountId)?.c ?? 0);
    if (count >= MAX_CUSTOM_TEMPLATES) {
      throw new MailError('INVALID_INPUT', { details: { field: 'templates', reason: 'limit-reached' } });
    }
    const templateId = `tpl_${randomUUID().slice(0, 12)}`;
    db.prepare(
      `INSERT INTO mail_template (
         template_id, account_id, name, description, category,
         subject_prefix, body_template, version, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
    ).run(templateId, accountId, cleanName, cleanDesc, cleanCategory, cleanPrefix, cleanBody, nowIso, nowIso);
    appendAuditEvent(db, {
      at: nowIso,
      accountId,
      actorEvent: 'user',
      action: 'template.create',
      outcome: 'ok',
    });
    const row = db.prepare('SELECT * FROM mail_template WHERE account_id = ? AND template_id = ?').get(accountId, templateId);
    return formatCustomTemplateRow(row);
  });
}

export function updateCustomTemplate(db, {
  accountId,
  templateId,
  expectedVersion,
  patch,
  clock = () => Date.now(),
}) {
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1) {
    throw new MailError('INVALID_INPUT', { details: { field: 'expectedVersion' } });
  }
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new MailError('INVALID_INPUT', { details: { field: 'patch' } });
  }
  const nowIso = toIsoUtc(clock());

  return withImmediateTransaction(db, () => {
    const existing = db.prepare(
      'SELECT * FROM mail_template WHERE account_id = ? AND template_id = ?',
    ).get(accountId, String(templateId ?? ''));
    if (!existing) throw new MailError('NOT_FOUND');
    if (Number(existing.version) !== expectedVersion) throw new MailError('STALE_REVISION');

    const nextName = Object.hasOwn(patch, 'name') ? String(patch.name ?? '').trim() : existing.name;
    if (!nextName || nextName.length > MAX_TEMPLATE_NAME_CHARS) {
      throw new MailError('INVALID_INPUT', { details: { field: 'name' } });
    }
    const nextBody = Object.hasOwn(patch, 'bodyTemplate')
      ? String(patch.bodyTemplate ?? '').replace(/\r\n/gu, '\n')
      : existing.body_template;
    if (!nextBody.trim() || nextBody.length > MAX_TEMPLATE_BODY_CHARS) {
      throw new MailError('INVALID_INPUT', { details: { field: 'bodyTemplate' } });
    }
    const nextDesc = Object.hasOwn(patch, 'description')
      ? String(patch.description ?? '').trim().slice(0, 160)
      : existing.description;
    const nextCategory = Object.hasOwn(patch, 'category') && VALID_CATEGORIES.has(patch.category)
      ? patch.category
      : existing.category;
    const nextPrefix = Object.hasOwn(patch, 'subjectPrefix')
      ? String(patch.subjectPrefix ?? '').trim().slice(0, 40)
      : existing.subject_prefix;

    const nextVersion = expectedVersion + 1;
    db.prepare(
      `UPDATE mail_template
       SET name = ?, description = ?, category = ?, subject_prefix = ?, body_template = ?,
           version = ?, updated_at = ?
       WHERE account_id = ? AND template_id = ? AND version = ?`,
    ).run(nextName, nextDesc, nextCategory, nextPrefix, nextBody, nextVersion, nowIso, accountId, existing.template_id, expectedVersion);

    appendAuditEvent(db, {
      at: nowIso,
      accountId,
      actorEvent: 'user',
      action: 'template.update',
      outcome: 'ok',
    });

    const row = db.prepare('SELECT * FROM mail_template WHERE account_id = ? AND template_id = ?').get(accountId, existing.template_id);
    return formatCustomTemplateRow(row);
  });
}

export function deleteCustomTemplate(db, { accountId, templateId, clock = () => Date.now() }) {
  const nowIso = toIsoUtc(clock());
  return withImmediateTransaction(db, () => {
    const existing = db.prepare(
      'SELECT template_id FROM mail_template WHERE account_id = ? AND template_id = ?',
    ).get(accountId, String(templateId ?? ''));
    if (!existing) throw new MailError('NOT_FOUND');
    db.prepare('DELETE FROM mail_template WHERE account_id = ? AND template_id = ?').run(accountId, existing.template_id);
    appendAuditEvent(db, {
      at: nowIso,
      accountId,
      actorEvent: 'user',
      action: 'template.delete',
      outcome: 'ok',
    });
    return { deleted: true, id: existing.template_id };
  });
}

export function applyTemplateById(db, {
  accountId,
  templateId,
  text = '',
  signatureText = '',
  context = {},
  mode = 'replace',
  clock = () => Date.now(),
}) {
  const id = String(templateId ?? '');
  if (mode !== 'replace' && mode !== 'insert') {
    throw new MailError('INVALID_INPUT', { details: { field: 'mode' } });
  }
  const tpl = OFFICE_TEMPLATES.find((t) => t.id === id);
  if (tpl) {
    if (mode === 'insert') {
      const skeleton = [
        tpl.defaultGreeting,
        ...(tpl.sectionHeading ? [tpl.sectionHeading] : []),
        '（在此填写正文内容）',
        tpl.defaultClosing,
      ].join('\n\n');
      return { templateId: id, source: 'builtin', subjectPrefix: '', text: skeleton };
    }
    const builtin = applyOfficeTemplate({ templateId: id, text, signatureText });
    return { templateId: id, source: 'builtin', subjectPrefix: '', text: builtin };
  }
  const row = db.prepare(
    'SELECT * FROM mail_template WHERE account_id = ? AND template_id = ?',
  ).get(accountId, id);
  if (!row) return null;

  const expanded = expandTemplatePlaceholders(row.body_template, context, clock()).trimEnd();
  if (mode === 'insert') {
    return {
      templateId: row.template_id,
      source: 'custom',
      subjectPrefix: row.subject_prefix ?? '',
      text: expanded,
    };
  }
  const withoutSig = stripSignatureFromText(String(text ?? ''));
  const quoteIdx = withoutSig.indexOf('\n\n---------- ');
  const quotedTail = quoteIdx >= 0 ? withoutSig.slice(quoteIdx) : '';
  const formatted = applySignatureToText(`${expanded}${quotedTail}`, signatureText);
  return {
    templateId: row.template_id,
    source: 'custom',
    subjectPrefix: row.subject_prefix ?? '',
    text: formatted,
  };
}
