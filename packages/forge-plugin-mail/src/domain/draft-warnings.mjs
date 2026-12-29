/**
 * Pure non-blocking pre-send intelligence warnings for Compose UI.
 * Runs locally in both Host tests and browser Compose view (no Node imports).
 */

const ATTACHMENT_HINT_RE = /附件|附上|请查收|\battached\b|\battachment\b/iu;

function extractDomain(raw) {
  const s = String(raw ?? '').trim().toLowerCase();
  const lt = s.lastIndexOf('<');
  const gt = s.lastIndexOf('>');
  const addr = lt >= 0 && gt > lt ? s.slice(lt + 1, gt).trim() : s;
  const at = addr.lastIndexOf('@');
  if (at < 0) return '';
  return addr.slice(at + 1).trim();
}

function isInternalDomain(domain, internalDomains) {
  if (!domain) return false;
  return internalDomains.some((suffix) => {
    const clean = String(suffix ?? '').trim().toLowerCase().replace(/^\./u, '');
    if (!clean) return false;
    return domain === clean || domain.endsWith(`.${clean}`);
  });
}

export function evaluateDraftWarnings({
  to = [],
  cc = [],
  bcc = [],
  subject = '',
  text = '',
  kind = 'new',
  hasAttachments = false,
  internalDomains = [],
}) {
  const warnings = [];
  const cleanSubject = String(subject ?? '').trim();
  const cleanText = String(text ?? '');
  const allRecipients = [...to, ...cc, ...bcc].map((r) => String(r ?? '').trim()).filter(Boolean);

  if (!cleanSubject) {
    warnings.push({
      code: 'EMPTY_SUBJECT',
      severity: 'warn',
      message: '邮件主题为空，建议补充清晰主题后再发送。',
    });
  }

  if (!hasAttachments && (ATTACHMENT_HINT_RE.test(cleanSubject) || ATTACHMENT_HINT_RE.test(cleanText))) {
    warnings.push({
      code: 'MISSING_ATTACHMENT',
      severity: 'warn',
      message: '正文或主题提及“附件”，当前写信暂不支持添加附件，请改用企业网盘链接或前往企业邮箱网页端发送。',
    });
  }

  if (allRecipients.length >= 5) {
    warnings.push({
      code: 'LARGE_AUDIENCE',
      severity: 'warn',
      message: kind === 'reply_all'
        ? `当前为“全部回复”，共 ${allRecipients.length} 位收件人，请确认是否需要全部抄送。`
        : `收件人较多（共 ${allRecipients.length} 人），发送前请复核范围。`,
    });
  }

  const normalizedInternal = Array.isArray(internalDomains)
    ? internalDomains.map((d) => String(d ?? '').trim().toLowerCase()).filter(Boolean)
    : [];
  if (normalizedInternal.length > 0 && allRecipients.length > 0) {
    const externalDomains = [];
    const seen = new Set();
    let externalCount = 0;
    for (const addr of allRecipients) {
      const domain = extractDomain(addr);
      if (domain && !isInternalDomain(domain, normalizedInternal)) {
        externalCount += 1;
        if (!seen.has(domain)) {
          seen.add(domain);
          externalDomains.push(domain);
        }
      }
    }
    if (externalCount > 0) {
      warnings.push({
        code: 'EXTERNAL_RECIPIENT',
        severity: 'warn',
        count: externalCount,
        sampleDomain: externalDomains[0] ?? '',
        message: `包含 ${externalCount} 位外部域名收件人（如 ${externalDomains[0]}），请复核脱敏与收件范围。`,
      });
    }
  }

  return warnings;
}
