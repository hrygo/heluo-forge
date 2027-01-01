/**
 * Pure browser-safe helpers & Zy-Mail-aligned content presets for V3-08 Compose.
 */
import type { MailTemplateItem } from './types.ts';

export const SUBJECT_QUICK_TAGS: readonly string[] = [
  '【通知】',
  '【汇报】',
  '【会议】',
  '【请批示】',
  '【提醒】',
  '【加急】',
];

export interface QuickSnippetCategory {
  category: string;
  items: Array<{ title: string; text: string }>;
}

export const QUICK_SNIPPETS: readonly QuickSnippetCategory[] = [
  {
    category: '确认与推进',
    items: [
      { title: '收到，辛苦！', text: '收到，辛苦！' },
      { title: '已确认无误，请推进', text: '已确认无误，请推进下一阶段工作。' },
      { title: '方案已审阅，赞同', text: '方案已仔细审阅，思路清晰可行，赞同按此方案推进。' },
      { title: '已完成，请查验', text: '该事项已处理完毕，请查验确认。如有需要调整之处请随时告知。' },
    ],
  },
  {
    category: '附件与查阅',
    items: [
      { title: '请查收最新资料', text: '附件是最新版本资料，请查收审阅。' },
      { title: '查阅附件，随时沟通', text: '详情请参阅邮件附件。如有任何疑问或需补充，请随时与我联系。' },
      { title: '请批示或反馈意见', text: '相关材料见附件，请审阅批示，期待您的反馈指导。' },
    ],
  },
  {
    category: '商务与落款',
    items: [
      { title: '顺颂商祺', text: '顺颂商祺，工作顺利！' },
      { title: '如有问题随时联系', text: '如有任何问题或需进一步沟通，欢迎随时联系。' },
      { title: '感谢支持与配合', text: '非常感谢您的支持与配合！' },
    ],
  },
];

export const COMPOSE_SHORTCUTS: ReadonlyArray<{ keys: string; desc: string }> = [
  { keys: '⌘/Ctrl + Enter', desc: '保存草稿' },
  { keys: '⌘/Ctrl + B / I / U', desc: '加粗 / 斜体 / 下划线' },
  { keys: '⇧⌘/Ctrl + K', desc: '插入超链接' },
  { keys: '⌘/Ctrl + S', desc: '保存草稿' },
  { keys: '/', desc: '打开快捷命令菜单' },
  { keys: 'Esc', desc: '关闭浮层或收起写信窗口' },
];

export const MAX_COMPOSE_ATTACHMENTS = 20;
export const MAX_COMPOSE_ATTACHMENT_BYTES = 25 * 1024 * 1024;

export const TEMPLATE_CATEGORY_LABELS: Record<string, string> = {
  all: '全部',
  office: '日常',
  notice: '通知',
  minutes: '纪要',
  business: '商务',
  custom: '自定义',
};

export const FALLBACK_BUILTIN_TEMPLATES: MailTemplateItem[] = [
  { id: 'office-standard', name: '日常正式办公', description: '日常沟通、事项确认、资料提交与工作汇报', category: 'office', source: 'builtin' },
  { id: 'office-notice', name: '通知与提醒', description: '通知发布、截止时间提醒与重点注意事项', category: 'notice', source: 'builtin' },
  { id: 'office-minutes', name: '会议纪要与项目进展', description: '会议纪要、阶段进展、决议与行动项清单', category: 'minutes', source: 'builtin' },
  { id: 'business-formal', name: '正式商务邮件', description: '跨部门或外部正式商务往来', category: 'business', source: 'builtin' },
];

export function formatAttachmentSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function attachmentFileKind(fileName: string): 'image' | 'archive' | 'doc' {
  const ext = String(fileName ?? '').split('.').pop()?.toLowerCase() ?? '';
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'avif', 'svg'].includes(ext)) return 'image';
  if (['zip', 'tar', 'gz', '7z', 'rar', 'bz2'].includes(ext)) return 'archive';
  return 'doc';
}

const QUOTE_HEADER_RE = /(?:^|\n)---------- (?:原始|转发)邮件 ----------(?:\n|$)/u;
const SIG_DELIMITER_RE = /(?:^|\n)-- [ \t]*\n/u;
const SUBJECT_PREFIX_RE = /^(?:(?:re|fwd|fw)\s*[:：]|(?:回复|答复|转发)\s*[:：])\s*/iu;

export function formatReplyForwardSubject(rawSubject: string, kind: 'reply' | 'reply_all' | 'forward' = 'reply'): string {
  let core = String(rawSubject ?? '').trim();
  while (SUBJECT_PREFIX_RE.test(core)) {
    core = core.replace(SUBJECT_PREFIX_RE, '').trim();
  }
  const prefix = kind === 'forward' ? 'Fwd: ' : 'Re: ';
  return core ? `${prefix}${core}` : (kind === 'forward' ? 'Fwd:' : 'Re:');
}

/**
 * Strip quoted original/forwarded thread and trailing signature delimiter so
 * compose word count and reading time reflect only newly authored text.
 */
export function stripQuotedAndSignatureForStats(text: string): string {
  let authored = String(text ?? '').replace(/\r\n?/gu, '\n');
  const quoteMatch = QUOTE_HEADER_RE.exec(authored);
  if (quoteMatch) {
    authored = authored.slice(0, quoteMatch.index);
  }
  const sigMatch = SIG_DELIMITER_RE.exec(authored);
  if (sigMatch) {
    authored = authored.slice(0, sigMatch.index);
  }
  return authored;
}

export function calculateComposeStats(text: string): { words: number; readingMinutes: number } {
  const clean = stripQuotedAndSignatureForStats(text).trim();
  if (!clean) return { words: 0, readingMinutes: 0 };
  const cjk = clean.match(/[\u4e00-\u9fff]/gu) ?? [];
  const rest = clean.replace(/[\u4e00-\u9fff]/gu, ' ').trim();
  const latin = rest ? rest.split(/\s+/u).filter(Boolean) : [];
  const words = cjk.length + latin.length;
  return { words, readingMinutes: words > 0 ? Math.max(1, Math.ceil(words / 250)) : 0 };
}

export function escapeHtmlBasic(value: string): string {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/**
 * Convert a plain-text quoted block (`---------- 原始邮件 ----------` or
 * `---------- 转发邮件 ----------` with `> ` prefixes) into clean semantic
 * rich-editor HTML using only sanitizer-allowed tags.
 */
export function formatQuotedPlainBlockToHtml(block: string): string {
  const normalized = String(block ?? '').replace(/\r\n?/gu, '\n');
  const match = /^---------- (原始|转发)邮件 ----------(?:\n([\s\S]*))?$/u.exec(normalized);
  if (!match) return '';
  const heading = match[1] === '转发' ? '转发邮件' : '原始邮件';
  const rawBody = match[2] ?? '';
  const stripped = rawBody
    .split('\n')
    .map((line) => line.replace(/^> ?/u, ''))
    .join('\n');
  const paragraphs = stripped
    .split(/\n{2,}/u)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => `<p>${escapeHtmlBasic(part).replaceAll('\n', '<br />')}</p>`)
    .join('');
  return `<blockquote class="ReferenceQuote"><p><strong>${heading}</strong></p>${paragraphs}</blockquote>`;
}

export function plainTextToComposeHtml(text: string): string {
  const normalized = String(text ?? '').replace(/\r\n?/gu, '\n');
  if (!normalized.trim()) return '';
  const blocks = normalized.split(/\n{2,}/u);
  const leadingEmpty = /^\n{2,}/u.test(normalized) || normalized.startsWith('\n');
  const htmlBlocks = blocks.map((block) => {
    if (!block) return '<p><br /></p>';
    const quotedHtml = formatQuotedPlainBlockToHtml(block);
    if (quotedHtml) return quotedHtml;
    if (block.startsWith('---------- ')) {
      return `<blockquote class="ReferenceQuote">${escapeHtmlBasic(block).replaceAll('\n', '<br />')}</blockquote>`;
    }
    if (/^--[ \t]*\n/u.test(block)) {
      const sigBody = block.replace(/^--[ \t]*\n/u, '');
      return `<div data-mail-block="signature"><hr /><p>${escapeHtmlBasic(sigBody).replaceAll('\n', '<br />')}</p></div>`;
    }
    return `<p>${escapeHtmlBasic(block).replaceAll('\n', '<br />')}</p>`;
  });
  if (leadingEmpty && htmlBlocks[0] && !htmlBlocks[0].startsWith('<p><br />')) {
    htmlBlocks.unshift('<p><br /></p>');
  }
  return htmlBlocks.join('');
}

function serializeReferenceQuotePlain(innerText: string): string {
  const normalized = String(innerText ?? '').replace(/\r\n?/gu, '\n').trim();
  if (!normalized) return '';
  if (normalized.startsWith('---------- 原始邮件 ----------') || normalized.startsWith('---------- 转发邮件 ----------')) {
    return normalized;
  }
  const headingMatch = /^(原始邮件|转发邮件)(?:\n+([\s\S]*))?$/u.exec(normalized);
  if (headingMatch) {
    const divider = headingMatch[1] === '转发邮件' ? '---------- 转发邮件 ----------' : '---------- 原始邮件 ----------';
    const body = (headingMatch[2] ?? '').trimEnd();
    if (!body) return divider;
    const quotedLines = body
      .split('\n')
      .map((line) => (line.startsWith('>') ? line : `> ${line}`))
      .join('\n');
    return `${divider}\n${quotedLines}`;
  }
  return normalized;
}

export function composeHtmlToPlainText(html: string): string {
  const raw = String(html ?? '');
  if (!raw.trim()) return '';
  if (typeof DOMParser === 'function') {
    try {
      const doc = new DOMParser().parseFromString(raw, 'text/html');
      const walk = (node: Node): string => {
        if (node.nodeType === 3) return node.textContent ?? '';
        if (node.nodeType !== 1) return '';
        const el = node as HTMLElement;
        const tag = el.tagName.toLowerCase();
        if (tag === 'script' || tag === 'style') return '';
        if (el.getAttribute?.('data-mail-block') === 'signature') {
          const sigParts = Array.from(el.childNodes)
            .filter((child) => !(child.nodeType === 1 && (child as HTMLElement).tagName.toLowerCase() === 'hr'))
            .map(walk)
            .join('')
            .replace(/[ \t]+\n/gu, '\n')
            .replace(/\n{3,}/gu, '\n\n')
            .trim();
          return sigParts ? '\n\n-- \n' + sigParts + '\n' : '';
        }
        if (tag === 'br') return '\n';
        if (tag === 'hr') return '\n---\n';
        const inner = Array.from(el.childNodes).map(walk).join('');
        if (tag === 'blockquote' || (tag === 'p' && el.classList?.contains('ReferenceQuote'))) {
          const serialized = el.classList?.contains('ReferenceQuote')
            ? serializeReferenceQuotePlain(inner)
            : inner.trimEnd();
          return `\n\n${serialized}\n\n`;
        }
        if (tag === 'p') {
          return `${inner}\n\n`;
        }
        if (['div', 'h2', 'h3', 'li', 'pre', 'tr'].includes(tag)) {
          return `${inner}\n`;
        }
        return inner;
      };
      return walk(doc.body)
        .split('\n')
        .map((line) => (line === '-- ' ? line : line.replace(/[ \t]+$/u, '')))
        .join('\n')
        .replace(/\n{3,}/gu, '\n\n')
        .trim();
    } catch {
      // Fallback below.
    }
  }
  const withRefQuotes = raw.replace(
    /<blockquote\b[^>]*class="[^"]*\bReferenceQuote\b[^"]*"[^>]*>([\s\S]*?)<\/blockquote>/giu,
    (_m, inner: string) => {
      const innerPlain = inner
        .replace(/<br\s*\/?>/giu, '\n')
        .replace(/<\/p>/giu, '\n\n')
        .replace(/<[^>]+>/gu, '')
        .replaceAll('&nbsp;', ' ')
        .replaceAll('&lt;', '<')
        .replaceAll('&gt;', '>')
        .replaceAll('&quot;', '"')
        .replaceAll('&#39;', "'")
        .replaceAll('&amp;', '&');
      return `\n\n${serializeReferenceQuotePlain(innerPlain)}\n\n`;
    },
  );
  return withRefQuotes
    .replace(/<br\s*\/?>/giu, '\n')
    .replace(/<blockquote[^>]*>/giu, '\n\n')
    .replace(/<\/(?:blockquote|p)>/giu, '\n\n')
    .replace(/<\/(?:div|h2|h3|li|pre|tr)>/giu, '\n')
    .replace(/<[^>]+>/gu, '')
    .replaceAll('&nbsp;', ' ')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&amp;', '&')
    .replace(/\n{3,}/gu, '\n\n')
    .trim();
}

export function isSafeLinkUrl(rawUrl: string): boolean {
  const trimmed = String(rawUrl ?? '').trim();
  if (!trimmed || trimmed.length > 2048 || trimmed.startsWith('//')) return false;
  if (trimmed.toLowerCase().startsWith('mailto:')) {
    const addr = trimmed.slice(7).split('?')[0].trim();
    return addr.includes('@') && !addr.includes(' ');
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function resolveTemplateCategory(tpl: MailTemplateItem): string {
  if (tpl.source === 'custom') return 'custom';
  if (tpl.category && ['office', 'notice', 'minutes', 'business'].includes(tpl.category)) return tpl.category;
  if (tpl.id === 'office-notice') return 'notice';
  if (tpl.id === 'office-minutes') return 'minutes';
  if (tpl.id === 'business-formal') return 'business';
  return 'office';
}
