/**
 * Enterprise-neutral office email templates and idempotent personal signature helpers.
 * Compatible with Stage 1 plain-text transport (`SendGate` + `MailDlp`).
 * Repeated application strips prior template markers and never duplicates signatures.
 */

export const SIGNATURE_DELIMITER = '\n\n-- \n';
const GREETING_RE = /^.{1,40}[：:]$/u;
const CLOSING_RE = /^(谢谢|感谢|此致|敬礼|顺颂|祝好|盼复|如蒙|烦请|Regards|Best|Thanks)/iu;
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

export function stripSignatureFromText(rawText) {
  const text = String(rawText ?? '');
  const idx = text.indexOf(SIGNATURE_DELIMITER);
  if (idx < 0) return text;
  const quoteMarkerIdx = text.indexOf('\n\n---------- ', idx);
  if (quoteMarkerIdx >= 0) {
    return `${text.slice(0, idx)}${text.slice(quoteMarkerIdx)}`;
  }
  return text.slice(0, idx);
}

export function applySignatureToText(rawText, signatureText = '') {
  const cleanSig = String(signatureText ?? '').trim().slice(0, 2000);
  const base = stripSignatureFromText(rawText);
  if (!cleanSig) return base;
  const quoteMarkerIdx = base.indexOf('\n\n---------- ');
  if (quoteMarkerIdx >= 0) {
    const before = base.slice(0, quoteMarkerIdx).trimEnd();
    const quoted = base.slice(quoteMarkerIdx);
    return `${before}${SIGNATURE_DELIMITER}${cleanSig}${quoted}`;
  }
  const trimmedBase = base.trimEnd();
  return trimmedBase ? `${trimmedBase}${SIGNATURE_DELIMITER}${cleanSig}` : `${SIGNATURE_DELIMITER}${cleanSig}`;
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
