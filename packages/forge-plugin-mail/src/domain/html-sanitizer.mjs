/**
 * Whitelist HTML sanitizer for untrusted email bodies using `parse5` AST traversal.
 * Zero regex HTML parsing (`040H §1.1`, `PLAN-050`).
 *
 * Output is a complete HTML document suitable for `<iframe sandbox="" srcDoc={...}>`:
 * - Strips all dangerous elements/subtrees including all incoming `<meta>`, `<script>`, `<style>`, `<iframe>`, `<svg>`, `<math>`, `<form>`.
 * - Injects one strict CSP `<meta>` header blocking scripts, images, forms, and external fetches.
 * - Disables clickable `<a>` links by stripping `href` / `target` / `ping`.
 * - Blocks remote `<img>` loading by stripping `src` and preserving `alt` text.
 * - Filters inline `style` attributes to a strict typography/layout allowlist with zero `url()` / `expression()`.
 */
import { parse, serialize } from '../../lib/vendor-parse5.js';

export const SANDBOX_CSP = "default-src 'none'; img-src 'none'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'";

const DROP_SUBTREE_TAGS = new Set([
  'script', 'style', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet',
  'form', 'input', 'button', 'select', 'textarea', 'base', 'link', 'meta',
  'svg', 'math', 'template', 'noscript', 'audio', 'video', 'source', 'track',
  'canvas', 'portal', 'head', 'title', 'noembed', 'noframes', 'xmp', 'plaintext',
]);

const ALLOWED_TAGS = new Set([
  'div', 'span', 'p', 'br', 'hr', 'blockquote', 'pre', 'code',
  'ul', 'ol', 'li', 'dl', 'dt', 'dd',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption', 'colgroup', 'col',
  'strong', 'b', 'em', 'i', 'u', 's', 'del', 'ins', 'sub', 'sup', 'small', 'mark', 'abbr', 'cite', 'q',
  'a', 'img',
]);

const ALLOWED_GLOBAL_ATTRS = new Set(['title', 'dir', 'lang', 'style']);
const ALLOWED_TAG_ATTRS = Object.freeze({
  a: new Set(['title']),
  img: new Set(['alt', 'width', 'height', 'title']),
  th: new Set(['colspan', 'rowspan', 'scope', 'align', 'valign']),
  td: new Set(['colspan', 'rowspan', 'align', 'valign']),
  table: new Set(['border', 'cellpadding', 'cellspacing', 'width', 'align']),
  col: new Set(['span', 'width']),
  colgroup: new Set(['span', 'width']),
  ol: new Set(['start', 'type']),
});

const ALLOWED_CSS_PROPS = new Set([
  'color', 'background-color', 'font-size', 'font-weight', 'font-style', 'font-family',
  'text-align', 'text-decoration', 'line-height', 'letter-spacing', 'white-space', 'vertical-align',
  'margin', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
  'padding', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
  'border', 'border-top', 'border-right', 'border-bottom', 'border-left',
  'border-color', 'border-style', 'border-width', 'border-collapse',
  'width', 'max-width', 'min-width', 'height', 'max-height',
]);

const FORBIDDEN_CSS_VALUE_RE = /url\s*\(|expression\s*\(|@import|javascript\s*:|vbscript\s*:|behavior\s*:|-moz-binding|data\s*:/iu;

function sanitizeStyle(rawValue) {
  const safe = [];
  for (const decl of String(rawValue ?? '').split(';')) {
    const colon = decl.indexOf(':');
    if (colon <= 0) continue;
    const prop = decl.slice(0, colon).trim().toLowerCase();
    const val = decl.slice(colon + 1).trim();
    if (!ALLOWED_CSS_PROPS.has(prop)) continue;
    if (!val || val.length > 200) continue;
    if (/\/\*|\*\//u.test(val)) continue;
    if (FORBIDDEN_CSS_VALUE_RE.test(val)) continue;
    if (/[<>\\]/u.test(val)) continue;
    safe.push(`${prop}: ${val}`);
  }
  return safe.join('; ');
}

function escapeHtmlText(text) {
  return String(text ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function sanitizeAttrs(tagName, attrs = [], preserveBlockedMarkers = false) {
  const out = [];
  const tagAllowed = ALLOWED_TAG_ATTRS[tagName];
  let hadHref = false;
  let hadImgSrc = false;
  let hadSpanBlockedImg = false;

  for (const attr of attrs) {
    const name = String(attr.name ?? '').toLowerCase();
    if (name.startsWith('on')) continue;
    if (preserveBlockedMarkers) {
      if (tagName === 'a' && name === 'data-fmail-blocked-link') {
        hadHref = true;
        continue;
      }
      if (tagName === 'img' && name === 'data-fmail-blocked-img') {
        hadImgSrc = true;
        continue;
      }
      if (tagName === 'span' && name === 'data-fmail-blocked-img') {
        hadSpanBlockedImg = true;
        continue;
      }
    }
    if (tagName === 'a' && (name === 'href' || name === 'target' || name === 'ping' || name === 'rel')) {
      if (name === 'href') hadHref = true;
      continue;
    }
    if (tagName === 'img' && (name === 'src' || name === 'srcset' || name === 'usemap' || name === 'longdesc')) {
      if (name === 'src' || name === 'srcset') hadImgSrc = true;
      continue;
    }
    if (!ALLOWED_GLOBAL_ATTRS.has(name) && !(tagAllowed && tagAllowed.has(name))) continue;
    if (name === 'style') {
      const cleaned = sanitizeStyle(attr.value);
      if (cleaned) out.push({ name: 'style', value: cleaned });
      continue;
    }
    out.push({ name, value: String(attr.value ?? '') });
  }

  if (tagName === 'a' && hadHref) {
    out.push({ name: 'data-fmail-blocked-link', value: '1' });
  }
  if (tagName === 'img' && hadImgSrc) {
    out.push({ name: 'data-fmail-blocked-img', value: '1' });
  }
  if (tagName === 'span' && hadSpanBlockedImg) {
    out.push({ name: 'data-fmail-blocked-img', value: '1' });
  }
  return out;
}

function makeElement(tagName, attrs = [], childNodes = []) {
  const node = {
    nodeName: tagName,
    tagName,
    attrs,
    namespaceURI: 'http://www.w3.org/1999/xhtml',
    childNodes,
    parentNode: null,
  };
  for (const child of childNodes) child.parentNode = node;
  return node;
}

function makeText(value) {
  return { nodeName: '#text', value, parentNode: null };
}

function sanitizeNodeList(nodes, preserveBlockedMarkers = false) {
  const out = [];
  for (const node of nodes ?? []) {
    if (node.nodeName === '#text') {
      out.push(makeText(node.value));
      continue;
    }
    // Drop comments, document types, and processing instructions.
    if (node.nodeName.startsWith('#')) continue;
    const tagName = String(node.tagName ?? node.nodeName ?? '').toLowerCase();
    if (DROP_SUBTREE_TAGS.has(tagName)) continue;

    if (!ALLOWED_TAGS.has(tagName)) {
      // Unwrap unknown safe container tags (e.g. font/center/body/html) while sanitizing children.
      out.push(...sanitizeNodeList(node.childNodes, preserveBlockedMarkers));
      continue;
    }

    const attrs = sanitizeAttrs(tagName, node.attrs, preserveBlockedMarkers);
    if (tagName === 'img') {
      const blocked = attrs.some((a) => a.name === 'data-fmail-blocked-img');
      if (blocked) {
        const alt = attrs.find((a) => a.name === 'alt')?.value?.trim() ?? '';
        const title = attrs.find((a) => a.name === 'title')?.value?.trim() ?? alt;
        const label = alt ? `[外部图片已拦截：${alt.slice(0, 60)}]` : '[外部图片已拦截]';
        const spanAttrs = [
          { name: 'data-fmail-blocked-img', value: '1' },
          ...(title ? [{ name: 'title', value: title.slice(0, 120) }] : []),
        ];
        out.push(makeElement('span', spanAttrs, [makeText(label)]));
        continue;
      }
      out.push(makeElement(tagName, attrs, []));
      continue;
    }
    const children = tagName === 'br' || tagName === 'hr' || tagName === 'col'
      ? []
      : sanitizeNodeList(node.childNodes, preserveBlockedMarkers);
    out.push(makeElement(tagName, attrs, children));
  }
  return out;
}

function findBodyNodes(doc) {
  const html = (doc.childNodes ?? []).find((n) => n.tagName === 'html');
  if (!html) return doc.childNodes ?? [];
  const body = (html.childNodes ?? []).find((n) => n.tagName === 'body');
  return body ? body.childNodes ?? [] : html.childNodes ?? [];
}

/**
 * Sanitize untrusted email HTML into a self-contained sandboxed HTML document
 * with one authoritative CSP `<meta>` tag, blocked links, blocked remote images,
 * and theme-adaptive readable defaults. The iframe is isolated from host CSS,
 * so its paper palette is local and follows the system color scheme.
 *
 * @param {string} rawHtml
 * @returns {string}
 */
function sanitizeEmailHtmlInternal(rawHtml, preserveBlockedMarkers) {
  const input = typeof rawHtml === 'string' ? rawHtml : '';
  const parsed = parse(input);
  const safeBodyChildren = sanitizeNodeList(findBodyNodes(parsed), preserveBlockedMarkers);

  const bodyNode = makeElement(
    'body',
    [{
      name: 'style',
      value: 'margin:0;padding:20px 24px;',
    }],
    safeBodyChildren,
  );

  const headNode = makeElement('head', [], [
    makeElement('meta', [{ name: 'charset', value: 'utf-8' }]),
    makeElement('meta', [
      { name: 'http-equiv', value: 'Content-Security-Policy' },
      { name: 'content', value: SANDBOX_CSP },
    ]),
    makeElement('meta', [
      { name: 'name', value: 'color-scheme' },
      { name: 'content', value: 'light dark' },
    ]),
    makeElement('style', [], [
      makeText(
        ':root{--fmail-paper-v2:1;color-scheme:light dark;--fmail-paper-bg:#ffffff;--fmail-paper-text:#0f1115;--fmail-paper-muted:#61666b;--fmail-paper-border:#d8dce2;--fmail-paper-code-bg:#f5f6f7;--fmail-paper-mark:#fef3c7;--fmail-paper-accent:#335aab;}'
        + '@media (prefers-color-scheme: dark){:root{--fmail-paper-bg:#232324;--fmail-paper-text:#f3f4f6;--fmail-paper-muted:#b4b9c0;--fmail-paper-border:#3c3d41;--fmail-paper-code-bg:#1b1b1c;--fmail-paper-mark:#5a4318;--fmail-paper-accent:#8ab4ff;}}'
        + ':root[data-fmail-paper="light"]{color-scheme:light;--fmail-paper-bg:#ffffff;--fmail-paper-text:#0f1115;--fmail-paper-muted:#61666b;--fmail-paper-border:#d8dce2;--fmail-paper-code-bg:#f5f6f7;--fmail-paper-mark:#fef3c7;--fmail-paper-accent:#335aab;}'
        + ':root[data-fmail-paper="dark"]{color-scheme:dark;--fmail-paper-bg:#232324;--fmail-paper-text:#f3f4f6;--fmail-paper-muted:#b4b9c0;--fmail-paper-border:#3c3d41;--fmail-paper-code-bg:#1b1b1c;--fmail-paper-mark:#5a4318;--fmail-paper-accent:#8ab4ff;}'
        + 'html{background:var(--fmail-paper-bg);}'
        + 'body{background:var(--fmail-paper-bg);color:var(--fmail-paper-text);font:14px/1.68 -apple-system,BlinkMacSystemFont,"PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;overflow-wrap:anywhere;word-break:break-word;}'
        + 'a[data-fmail-blocked-link]{color:var(--fmail-paper-accent);text-decoration:underline dotted;cursor:not-allowed;}'
        + 'span[data-fmail-blocked-img],img[data-fmail-blocked-img]{display:inline-flex;align-items:center;margin:2px 0;padding:2px 8px;border:1px dashed var(--fmail-paper-border);border-radius:6px;background:var(--fmail-paper-code-bg);font-size:12px;line-height:1.45;color:var(--fmail-paper-muted);}'
        + 'blockquote{margin:10px 0;padding:6px 14px;border-left:3px solid var(--fmail-paper-accent);background:var(--fmail-paper-code-bg);border-radius:0 6px 6px 0;color:var(--fmail-paper-muted);}'
        + 'pre{overflow:auto;padding:10px 12px;background:var(--fmail-paper-code-bg);border:1px solid var(--fmail-paper-border);border-radius:6px;font-family:"SF Mono",Consolas,Menlo,monospace;font-size:12px;line-height:1.55;}'
        + 'mark{background:var(--fmail-paper-mark);color:inherit;border-radius:2px;padding:0 2px;}'
        + 'table{border-collapse:collapse;max-width:100%;margin:8px 0;}'
        + 'th,td{border:1px solid var(--fmail-paper-border);padding:6px 10px;text-align:left;vertical-align:top;}'
        + 'th{background:var(--fmail-paper-code-bg);font-weight:600;}'
        + ':root[data-fmail-paper="dark"] [style*="color:#000"],:root[data-fmail-paper="dark"] [style*="color: #000"],:root[data-fmail-paper="dark"] [style*="color:black"],:root[data-fmail-paper="dark"] [style*="color: black"],:root[data-fmail-paper="dark"] [style*="color:#111"],:root[data-fmail-paper="dark"] [style*="color: #111"],:root[data-fmail-paper="dark"] [style*="color:#222"],:root[data-fmail-paper="dark"] [style*="color: #222"],:root[data-fmail-paper="dark"] [style*="color:#333"],:root[data-fmail-paper="dark"] [style*="color: #333"],:root[data-fmail-paper="dark"] [style*="color:#444"],:root[data-fmail-paper="dark"] [style*="color: #444"],:root[data-fmail-paper="dark"] [style*="color:#0f172a" i],:root[data-fmail-paper="dark"] [style*="color: #0f172a" i],:root[data-fmail-paper="dark"] [style*="color:#1f2937" i],:root[data-fmail-paper="dark"] [style*="color: #1f2937" i],:root[data-fmail-paper="dark"] [style*="color:#172b4d" i],:root[data-fmail-paper="dark"] [style*="color: #172b4d" i]{color:var(--fmail-paper-text) !important;}'
        + ':root[data-fmail-paper="dark"] [style*="background-color:#fff" i],:root[data-fmail-paper="dark"] [style*="background-color: #fff" i],:root[data-fmail-paper="dark"] [style*="background-color:#f8fafc" i],:root[data-fmail-paper="dark"] [style*="background-color: #f8fafc" i],:root[data-fmail-paper="dark"] [style*="background-color:#f9fafb" i],:root[data-fmail-paper="dark"] [style*="background-color: #f9fafb" i]{background-color:transparent !important;}',
      ),
    ]),
  ]);

  const htmlNode = makeElement('html', [{ name: 'lang', value: 'zh-CN' }], [headNode, bodyNode]);
  const doc = { nodeName: '#document', mode: 'no-quirks', childNodes: [htmlNode] };
  htmlNode.parentNode = doc;
  return `<!doctype html>${serialize(doc)}`;
}

/**
 * Sanitize untrusted email HTML into a self-contained sandboxed HTML document.
 * Untrusted input may never preserve pre-existing `data-fmail-blocked-*` markers.
 *
 * @param {string} rawHtml
 * @returns {string}
 */
export function sanitizeEmailHtml(rawHtml) {
  return sanitizeEmailHtmlInternal(rawHtml, false);
}

/**
 * Detect cached `body_html_sanitized` documents generated before paper-mode
 * selectors and non-replaced blocked-image placeholder spans were introduced.
 *
 * @param {string | null | undefined} html
 * @returns {boolean}
 */
export function needsSanitizedHtmlUpgrade(html) {
  return typeof html === 'string' && html !== '' && !html.includes('--fmail-paper-v2');
}

/**
 * Re-sanitize an already-sanitized cached HTML row while preserving internal
 * `data-fmail-blocked-*` markers emitted by an earlier sanitizer version.
 *
 * @param {string} cachedHtml
 * @returns {string}
 */
export function upgradeSanitizedEmailHtml(cachedHtml) {
  return sanitizeEmailHtmlInternal(cachedHtml, true);
}

const BLOCK_TEXT_TAGS = new Set([
  'p', 'div', 'li', 'tr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'pre', 'hr',
]);
const TABLE_CELL_TAGS = new Set(['td', 'th']);

function collectPlainText(nodes, chunks) {
  for (const node of nodes ?? []) {
    if (!node) continue;
    if (node.nodeName === '#text') {
      if (node.value) chunks.push(String(node.value));
      continue;
    }
    if (node.nodeName.startsWith('#')) continue;
    const tagName = String(node.tagName ?? node.nodeName ?? '').toLowerCase();
    if (DROP_SUBTREE_TAGS.has(tagName)) continue;
    if (tagName === 'br') {
      chunks.push('\n');
      continue;
    }
    if (tagName === 'hr') {
      chunks.push('\n---\n');
      continue;
    }
    if (TABLE_CELL_TAGS.has(tagName)) {
      const prev = chunks.length > 0 ? chunks[chunks.length - 1] : '';
      if (prev && !prev.endsWith('\n') && !prev.endsWith('\t')) {
        chunks.push('\t');
      }
      collectPlainText(node.childNodes, chunks);
      continue;
    }
    if (BLOCK_TEXT_TAGS.has(tagName)) {
      const prev = chunks.length > 0 ? chunks[chunks.length - 1] : '';
      if (prev && !prev.endsWith('\n')) chunks.push('\n');
      collectPlainText(node.childNodes, chunks);
      const last = chunks.length > 0 ? chunks[chunks.length - 1] : '';
      if (last && !last.endsWith('\n')) chunks.push('\n');
      continue;
    }
    collectPlainText(node.childNodes, chunks);
  }
}

/**
 * Extract readable plain text from untrusted email HTML using `parse5` AST traversal.
 * Zero regex HTML parsing (`040H §1.1`, `PLAN-050`).
 *
 * @param {string} rawHtml
 * @param {{ maxChars?: number }} [options]
 * @returns {string}
 */
export function extractPlainTextFromHtml(rawHtml, { maxChars = 256 * 1024 } = {}) {
  const input = typeof rawHtml === 'string' ? rawHtml : '';
  if (input === '') return '';
  const parsed = parse(input);
  const chunks = [];
  collectPlainText(findBodyNodes(parsed), chunks);
  const normalized = chunks.join('')
    .replaceAll('\r\n', '\n')
    .replaceAll('\r', '\n')
    .replace(/[ \t]+\n/gu, '\n')
    .replace(/\n{3,}/gu, '\n\n')
    .trim();
  const limit = Number.isInteger(maxChars) && maxChars > 0 ? maxChars : 256 * 1024;
  return normalized.length > limit ? normalized.slice(0, limit) : normalized;
}

/**
 * Wrap plain text into an equally sandboxed HTML view if ever needed.
 */
export function renderPlainTextAsHtml(text) {
  return sanitizeEmailHtml(`<pre>${escapeHtmlText(text)}</pre>`);
}
