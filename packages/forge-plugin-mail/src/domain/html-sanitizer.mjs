/**
 * Whitelist HTML sanitizer for untrusted email bodies using `parse5` AST traversal.
 * Zero regex HTML parsing (`040H §1.1`, `PLAN-050`).
 *
 * Supports two explicit modes:
 * - `mode: 'strict'` (default, mandatory for spam / unknown messages):
 *   Uses strict CSP (`img-src 'none'`), strips all `href`/`src`/`_href`/`_src`,
 *   emits inert blocked markers, and locks interaction.
 * - `mode: 'rich'` (clean messages only):
 *   Uses `SANDBOX_CSP_RICH` (`img-src data:`), promotes Coremail `_src`/`_href`,
 *   preserves safe `https:`/`http:`/`mailto:` links with `target="_blank" rel="noopener noreferrer"`,
 *   keeps bounded raster `data:image/*` inline images (no SVG), tags `cid:` / same-origin
 *   Coremail inline images as `data-fmail-inline-att` for authenticated parent hydration,
 *   and tags third-party `http(s)://` images as `data-fmail-remote-img` for on-demand proxying.
 */
import { parse, serialize } from '../../lib/vendor-parse5.js';

export const SANDBOX_CSP = "default-src 'none'; img-src 'none'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'";
export const SANDBOX_CSP_RICH = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'";

const MAX_INLINE_DATA_URI_CHARS = 512 * 1024;
const SAFE_DATA_IMAGE_RE = /^data:image\/(?:png|jpeg|jpg|gif|webp|bmp)(?:;[a-z0-9._-]{1,32}=[a-z0-9._-]{1,64}){0,3};base64,[a-z0-9+/=\s]+$/iu;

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

const NAMED_CSS_COLORS = new Map([
  ['black', [0, 0, 0]],
  ['windowtext', [0, 0, 0]],
  ['white', [255, 255, 255]],
  ['gray', [128, 128, 128]],
  ['grey', [128, 128, 128]],
]);

function parseCssColorRgb(rawVal) {
  const s = String(rawVal ?? '').trim().toLowerCase();
  if (!s || s === 'transparent' || s === 'inherit' || s === 'initial' || s === 'currentcolor') return null;
  const cleaned = s.replace(/\s*!important\s*$/u, '').trim();
  const named = NAMED_CSS_COLORS.get(cleaned);
  if (named) return named;
  const hex3 = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/u.exec(cleaned);
  if (hex3) {
    return [parseInt(hex3[1] + hex3[1], 16), parseInt(hex3[2] + hex3[2], 16), parseInt(hex3[3] + hex3[3], 16)];
  }
  const hex6 = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})?$/u.exec(cleaned);
  if (hex6) {
    if (hex6[4] !== undefined && parseInt(hex6[4], 16) < 128) return null;
    return [parseInt(hex6[1], 16), parseInt(hex6[2], 16), parseInt(hex6[3], 16)];
  }
  const rgbMatch = /^rgba?\(\s*(\d{1,3})\s*[,\s]\s*(\d{1,3})\s*[,\s]\s*(\d{1,3})(?:\s*[,/]\s*([0-9.]+%?))?\s*\)$/u.exec(cleaned);
  if (rgbMatch) {
    if (rgbMatch[4] !== undefined) {
      const alpha = rgbMatch[4].endsWith('%') ? Number(rgbMatch[4].slice(0, -1)) / 100 : Number(rgbMatch[4]);
      if (!Number.isFinite(alpha) || alpha < 0.5) return null;
    }
    const r = Math.min(255, Number(rgbMatch[1]));
    const g = Math.min(255, Number(rgbMatch[2]));
    const b = Math.min(255, Number(rgbMatch[3]));
    return [r, g, b];
  }
  return null;
}

function rgbLuminance([r, g, b]) {
  const lin = (v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function rgbChroma([r, g, b]) {
  return (Math.max(r, g, b) - Math.min(r, g, b)) / 255;
}

function analyzeStyleDeclarations(rawValue) {
  const safe = [];
  let fgRgb = null;
  let bgRgb = null;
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
    if (prop === 'color') fgRgb = parseCssColorRgb(val);
    if (prop === 'background-color') bgRgb = parseCssColorRgb(val);
  }
  const hasLightNeutralBg = Boolean(bgRgb && rgbLuminance(bgRgb) > 0.9 && rgbChroma(bgRgb) <= 0.08);
  const hasColoredBg = Boolean(bgRgb && !hasLightNeutralBg);
  const hasDarkInk = Boolean(fgRgb && rgbLuminance(fgRgb) < 0.25 && !hasColoredBg);
  return {
    style: safe.join('; '),
    darkInk: hasDarkInk,
    lightBg: hasLightNeutralBg,
  };
}

function sanitizeStyle(rawValue) {
  return analyzeStyleDeclarations(rawValue).style;
}

function escapeHtmlText(text) {
  return String(text ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function getAttr(attrs, targetName) {
  const target = targetName.toLowerCase();
  for (const attr of attrs ?? []) {
    if (String(attr.name ?? '').toLowerCase() === target) return String(attr.value ?? '');
  }
  return '';
}

function sanitizeSafeAnchorHref(rawHref) {
  const trimmed = String(rawHref ?? '').trim();
  if (!trimmed || trimmed.length > 2048 || trimmed.startsWith('//')) return '';
  if (/[\u0000-\u001f\u007f]/u.test(trimmed)) return '';
  if (trimmed.toLowerCase().startsWith('mailto:')) {
    const addr = trimmed.slice(7).split('?')[0].trim();
    return addr.includes('@') && !addr.includes(' ') ? trimmed : '';
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
    return parsed.href;
  } catch {
    return '';
  }
}

function normalizeCidToken(raw) {
  return String(raw ?? '').trim().replace(/^<|>$/gu, '').trim().toLowerCase();
}

function matchInlineAttachmentId(rawCid, attachments = []) {
  const cid = normalizeCidToken(rawCid);
  if (!cid) return '';
  const base = cid.split('@')[0];
  for (const att of attachments) {
    if (!att || typeof att !== 'object') continue;
    const id = typeof att.id === 'string' ? att.id.trim() : '';
    if (!id) continue;
    const attCid = normalizeCidToken(att.contentId);
    const attName = String(att.fileName ?? '').trim().toLowerCase();
    if (attCid && (attCid === cid || attCid.split('@')[0] === base)) return id;
    if (id.toLowerCase() === cid || id.toLowerCase() === base) return id;
    if (attName && (attName === cid || attName === base)) return id;
  }
  return '';
}

function extractCoremailInlinePartId(rawSrc, webmailOrigin) {
  const trimmed = String(rawSrc ?? '').trim();
  if (!trimmed) return '';
  let parsed = null;
  try {
    if (trimmed.startsWith('/coremail/')) {
      parsed = new URL(trimmed, 'https://corp.example');
    } else if (webmailOrigin) {
      const candidate = new URL(trimmed);
      if (candidate.origin === webmailOrigin && candidate.pathname.startsWith('/coremail/')) {
        parsed = candidate;
      }
    }
  } catch {
    return '';
  }
  if (!parsed) return '';
  const part = parsed.searchParams.get('part')?.trim() ?? '';
  if (part && /^[A-Za-z0-9._-]{1,64}$/u.test(part)) return part;
  return '';
}

function sanitizeSafeRemoteImageUrl(rawSrc) {
  const trimmed = String(rawSrc ?? '').trim();
  if (!trimmed || trimmed.length > 2048 || trimmed.startsWith('//')) return '';
  if (/[\u0000-\u001f\u007f]/u.test(trimmed)) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
    return parsed.href;
  } catch {
    return '';
  }
}

function sanitizeAttrs(tagName, attrs = [], { preserveBlockedMarkers = false, mode = 'strict' } = {}) {
  const out = [];
  const tagAllowed = ALLOWED_TAG_ATTRS[tagName];
  let hadHref = false;
  let hadImgSrc = false;
  let hadSpanBlockedImg = false;
  const promotedHref = mode === 'rich' && tagName === 'a'
    ? (getAttr(attrs, 'href') || getAttr(attrs, '_href'))
    : '';
  const rawTitle = getAttr(attrs, 'title').trim();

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
      if (tagName === 'span' && (
        name === 'data-fmail-blocked-img'
        || (mode === 'strict' && (name === 'data-fmail-inline-att' || name === 'data-fmail-remote-img'))
      )) {
        hadSpanBlockedImg = true;
        continue;
      }
    }
    if (tagName === 'a' && (name === 'href' || name === '_href' || name === 'target' || name === 'ping' || name === 'rel')) {
      if (name === 'href' || name === '_href') hadHref = true;
      continue;
    }
    if (tagName === 'img' && (name === 'src' || name === '_src' || name === 'srcset' || name === 'usemap' || name === 'longdesc')) {
      if (name === 'src' || name === '_src' || name === 'srcset') hadImgSrc = true;
      continue;
    }
    if (!ALLOWED_GLOBAL_ATTRS.has(name) && !(tagAllowed && tagAllowed.has(name))) continue;
    if (name === 'style') {
      const analyzed = analyzeStyleDeclarations(attr.value);
      if (analyzed.style) out.push({ name: 'style', value: analyzed.style });
      if (analyzed.darkInk) out.push({ name: 'data-fmail-dark-ink', value: '1' });
      if (analyzed.lightBg) out.push({ name: 'data-fmail-light-bg', value: '1' });
      continue;
    }
    out.push({ name, value: String(attr.value ?? '') });
  }

  if (tagName === 'a') {
    if (mode === 'rich' && promotedHref) {
      const safeHref = sanitizeSafeAnchorHref(promotedHref);
      if (safeHref) {
        out.push({ name: 'href', value: safeHref });
        out.push({ name: 'target', value: '_blank' });
        out.push({ name: 'rel', value: 'noopener noreferrer' });
        if (!rawTitle) {
          out.push({ name: 'title', value: safeHref.slice(0, 240) });
        }
      } else {
        out.push({ name: 'data-fmail-blocked-link', value: '1' });
      }
    } else if (hadHref) {
      out.push({ name: 'data-fmail-blocked-link', value: '1' });
    }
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

function sanitizeNodeList(nodes, options) {
  const { preserveBlockedMarkers = false, mode = 'strict', attachments = [], webmailOrigin = '' } = options;
  const out = [];
  for (const node of nodes ?? []) {
    if (node.nodeName === '#text') {
      out.push(makeText(node.value));
      continue;
    }
    if (node.nodeName.startsWith('#')) continue;
    const tagName = String(node.tagName ?? node.nodeName ?? '').toLowerCase();
    if (DROP_SUBTREE_TAGS.has(tagName)) continue;

    if (!ALLOWED_TAGS.has(tagName)) {
      out.push(...sanitizeNodeList(node.childNodes, options));
      continue;
    }

    if (tagName === 'img') {
      const rawSrc = (getAttr(node.attrs, 'src') || getAttr(node.attrs, '_src')).trim();
      const rawAlt = getAttr(node.attrs, 'alt').trim();
      const rawTitle = getAttr(node.attrs, 'title').trim() || rawAlt;
      const attrs = sanitizeAttrs(tagName, node.attrs, { preserveBlockedMarkers, mode });

      if (mode === 'rich' && rawSrc) {
        // 1. Safe bounded raster data URI (never SVG).
        if (rawSrc.toLowerCase().startsWith('data:image/')) {
          if (rawSrc.length <= MAX_INLINE_DATA_URI_CHARS && SAFE_DATA_IMAGE_RE.test(rawSrc)) {
            const imgAttrs = attrs.filter((a) => a.name !== 'data-fmail-blocked-img');
            imgAttrs.push({ name: 'src', value: rawSrc });
            out.push(makeElement('img', imgAttrs, []));
            continue;
          }
        } else if (rawSrc.toLowerCase().startsWith('cid:')) {
          // 2. CID inline attachment — hydrated by parent via authenticated same-origin fetch.
          const cidValue = rawSrc.slice(4);
          const attId = matchInlineAttachmentId(cidValue, attachments);
          if (attId) {
            const spanAttrs = [
              { name: 'data-fmail-inline-att', value: attId },
              ...(rawAlt ? [{ name: 'data-fmail-alt', value: rawAlt.slice(0, 120) }] : []),
              ...(rawTitle ? [{ name: 'title', value: rawTitle.slice(0, 120) }] : []),
            ];
            out.push(makeElement('span', spanAttrs, [makeText(rawAlt ? `[加载图片：${rawAlt.slice(0, 40)}]` : '[加载图片中…]')]));
            continue;
          }
        } else {
          // 3. Same-origin Coremail inline image path.
          const partId = extractCoremailInlinePartId(rawSrc, webmailOrigin);
          if (partId) {
            const spanAttrs = [
              { name: 'data-fmail-inline-att', value: partId },
              ...(rawAlt ? [{ name: 'data-fmail-alt', value: rawAlt.slice(0, 120) }] : []),
              ...(rawTitle ? [{ name: 'title', value: rawTitle.slice(0, 120) }] : []),
            ];
            out.push(makeElement('span', spanAttrs, [makeText(rawAlt ? `[加载图片：${rawAlt.slice(0, 40)}]` : '[加载图片中…]')]));
            continue;
          }
          // 4. Third-party remote HTTP(S) image — opt-in placeholder for privacy protection.
          const safeRemote = sanitizeSafeRemoteImageUrl(rawSrc);
          if (safeRemote) {
            const label = rawAlt ? `[外部图片：${rawAlt.slice(0, 40)}]` : '[外部图片]';
            const spanAttrs = [
              { name: 'data-fmail-remote-img', value: safeRemote },
              ...(rawAlt ? [{ name: 'data-fmail-alt', value: rawAlt.slice(0, 120) }] : []),
              { name: 'title', value: rawTitle ? `${rawTitle.slice(0, 80)} · 点击上方「显示外部图片」加载` : '点击上方「显示外部图片」加载' },
            ];
            out.push(makeElement('span', spanAttrs, [makeText(label)]));
            continue;
          }
        }
      }

      const blocked = attrs.some((a) => a.name === 'data-fmail-blocked-img');
      if (blocked) {
        const label = rawAlt ? `[外部图片已拦截：${rawAlt.slice(0, 60)}]` : '[外部图片已拦截]';
        const spanAttrs = [
          { name: 'data-fmail-blocked-img', value: '1' },
          ...(rawTitle ? [{ name: 'title', value: rawTitle.slice(0, 120) }] : []),
        ];
        out.push(makeElement('span', spanAttrs, [makeText(label)]));
        continue;
      }
      out.push(makeElement(tagName, attrs, []));
      continue;
    }

    const attrs = sanitizeAttrs(tagName, node.attrs, { preserveBlockedMarkers, mode });
    const children = tagName === 'br' || tagName === 'hr' || tagName === 'col'
      ? []
      : sanitizeNodeList(node.childNodes, options);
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

function sanitizeEmailHtmlInternal(rawHtml, {
  preserveBlockedMarkers = false,
  mode = 'strict',
  spamLocked = mode !== 'rich',
  paperVersionMarker = '--fmail-paper-v3:1',
  attachments = [],
  webmailOrigin = '',
} = {}) {
  const input = typeof rawHtml === 'string' ? rawHtml : '';
  const effectiveMode = mode === 'rich' ? 'rich' : 'strict';
  const parsed = parse(input);
  const safeBodyChildren = sanitizeNodeList(findBodyNodes(parsed), {
    preserveBlockedMarkers,
    mode: effectiveMode,
    attachments: Array.isArray(attachments) ? attachments : [],
    webmailOrigin: String(webmailOrigin ?? '').trim(),
  });

  const bodyAttrs = [
    { name: 'style', value: 'margin:0;padding:20px 24px;' },
    ...(spamLocked ? [{ name: 'data-fmail-spam-locked', value: '1' }] : []),
  ];
  const bodyNode = makeElement('body', bodyAttrs, safeBodyChildren);
  const csp = effectiveMode === 'rich' ? SANDBOX_CSP_RICH : SANDBOX_CSP;

  const headNode = makeElement('head', [], [
    makeElement('meta', [{ name: 'charset', value: 'utf-8' }]),
    makeElement('meta', [
      { name: 'http-equiv', value: 'Content-Security-Policy' },
      { name: 'content', value: csp },
    ]),
    makeElement('meta', [
      { name: 'name', value: 'color-scheme' },
      { name: 'content', value: 'light dark' },
    ]),
    makeElement('style', [], [
      makeText(
        `:root{${paperVersionMarker};color-scheme:light dark;--fmail-paper-bg:#ffffff;--fmail-paper-text:#0f1115;--fmail-paper-muted:#61666b;--fmail-paper-border:#d8dce2;--fmail-paper-code-bg:#f5f6f7;--fmail-paper-mark:#fef3c7;--fmail-paper-accent:#335aab;}`
        + '@media (prefers-color-scheme: dark){:root{--fmail-paper-bg:#232324;--fmail-paper-text:#f9fafb;--fmail-paper-muted:#b4b9c0;--fmail-paper-border:#3c3d41;--fmail-paper-code-bg:#1b1b1c;--fmail-paper-mark:#5a4318;--fmail-paper-accent:#8ab4ff;}}'
        + ':root[data-fmail-paper="light"]{color-scheme:light;--fmail-paper-bg:#ffffff;--fmail-paper-text:#0f1115;--fmail-paper-muted:#61666b;--fmail-paper-border:#d8dce2;--fmail-paper-code-bg:#f5f6f7;--fmail-paper-mark:#fef3c7;--fmail-paper-accent:#335aab;}'
        + ':root[data-fmail-paper="dark"]{color-scheme:dark;--fmail-paper-bg:#232324;--fmail-paper-text:#f9fafb;--fmail-paper-muted:#b4b9c0;--fmail-paper-border:#3c3d41;--fmail-paper-code-bg:#1b1b1c;--fmail-paper-mark:#5a4318;--fmail-paper-accent:#8ab4ff;}'
        + 'html{background:var(--fmail-paper-bg);}'
        + 'body{background:var(--fmail-paper-bg);color:var(--fmail-paper-text);font:14px/1.68 -apple-system,BlinkMacSystemFont,"PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;overflow-wrap:anywhere;word-break:break-word;}'
        + 'img{max-width:100%;height:auto;border-radius:6px;}'
        + 'a[href]{color:var(--fmail-paper-accent);text-decoration:underline;cursor:pointer;}'
        + 'a[data-fmail-blocked-link]{color:var(--fmail-paper-muted);text-decoration:line-through;cursor:not-allowed;pointer-events:none;}'
        + 'body[data-fmail-spam-locked="1"]{pointer-events:none;user-select:none;-webkit-user-select:none;}'
        + 'span[data-fmail-blocked-img],img[data-fmail-blocked-img],span[data-fmail-inline-att],span[data-fmail-remote-img]{display:inline-flex;align-items:center;margin:2px 0;padding:3px 9px;border:1px dashed var(--fmail-paper-border);border-radius:6px;background:var(--fmail-paper-code-bg);font-size:12px;line-height:1.45;color:var(--fmail-paper-muted);}'
        + 'blockquote{margin:10px 0;padding:6px 14px;border-left:3px solid var(--fmail-paper-accent);background:var(--fmail-paper-code-bg);border-radius:0 6px 6px 0;color:var(--fmail-paper-muted);}'
        + 'pre{overflow:auto;padding:10px 12px;background:var(--fmail-paper-code-bg);border:1px solid var(--fmail-paper-border);border-radius:6px;font-family:ui-monospace,SFMono-Regular,"SF Mono",Consolas,Menlo;font-size:12px;line-height:1.55;}'
        + 'mark{background:var(--fmail-paper-mark);color:inherit;border-radius:2px;padding:0 2px;}'
        + 'table{border-collapse:collapse;max-width:100%;margin:8px 0;}'
        + 'th,td{border:1px solid var(--fmail-paper-border);padding:6px 10px;text-align:left;vertical-align:top;}'
        + 'th{background:var(--fmail-paper-code-bg);font-weight:500;}'
        + ':root[data-fmail-paper="dark"] [data-fmail-dark-ink="1"]{color:var(--fmail-paper-text) !important;}'
        + ':root[data-fmail-paper="dark"] [data-fmail-light-bg="1"]{background-color:transparent !important;}',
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
 * Defaults to `mode: 'strict'` (inert links & images, mandatory for spam).
 *
 * @param {string} rawHtml
 * @param {{ mode?: 'strict' | 'rich', spamLocked?: boolean, attachments?: Array<object>, webmailOrigin?: string }} [options]
 * @returns {string}
 */
export function sanitizeEmailHtml(rawHtml, options = {}) {
  const mode = options?.mode === 'rich' ? 'rich' : 'strict';
  const spamLocked = mode === 'rich' ? false : options?.spamLocked !== false;
  return sanitizeEmailHtmlInternal(rawHtml, {
    preserveBlockedMarkers: false,
    mode,
    spamLocked,
    attachments: options?.attachments,
    webmailOrigin: options?.webmailOrigin,
  });
}

/**
 * Detect cached `body_html_sanitized` documents generated before v3 rich-mode
 * paper styles, inline-image placeholders, and spam lock styling.
 *
 * @param {string | null | undefined} html
 * @returns {boolean}
 */
export function needsSanitizedHtmlUpgrade(html) {
  return typeof html === 'string' && html !== '' && !html.includes('--fmail-paper-v3');
}

/**
 * Detect whether a cached HTML document violates strict-mode invariants for non-clean
 * messages (e.g. contains clickable `href=`, rich-mode image placeholders, rich CSP,
 * or a mismatched `data-fmail-spam-locked` body attribute).
 *
 * @param {string | null | undefined} html
 * @param {{ spamLocked?: boolean }} [options]
 * @returns {boolean}
 */
export function needsStrictEnforcement(html, { spamLocked = false } = {}) {
  if (typeof html !== 'string' || html === '') return false;
  if (/\bhref\s*=/iu.test(html)) return true;
  if (html.includes('data-fmail-inline-att=') || html.includes('data-fmail-remote-img=')) return true;
  if (/img-src\s+data:/iu.test(html)) return true;
  const isLocked = /<body\b[^>]*\bdata-fmail-spam-locked="1"/iu.test(html);
  return spamLocked ? !isLocked : isLocked;
}

/**
 * Re-sanitize an already-sanitized cached HTML row while preserving internal
 * `data-fmail-blocked-*` markers emitted by an earlier sanitizer version.
 * For clean offline fallbacks (`spamLocked: false`, default `markV3: false`), emits
 * `--fmail-paper-v2-compat:1` without `data-fmail-spam-locked="1"` so text stays
 * selectable and the message remains eligible for a future online rich-mode refresh.
 * For non-clean enforcement (`markV3: true`), persists `--fmail-paper-v3:1` in strict mode.
 *
 * @param {string} cachedHtml
 * @param {{ spamLocked?: boolean, markV3?: boolean }} [options]
 * @returns {string}
 */
export function upgradeSanitizedEmailHtml(cachedHtml, { spamLocked = false, markV3 = spamLocked === true } = {}) {
  return sanitizeEmailHtmlInternal(cachedHtml, {
    preserveBlockedMarkers: true,
    mode: 'strict',
    spamLocked: spamLocked === true,
    paperVersionMarker: markV3 === true ? '--fmail-paper-v3:1' : '--fmail-paper-v2-compat:1',
  });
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

const COMPOSE_ALLOWED_TAGS = new Set([
  'p', 'div', 'br', 'hr', 'h2', 'h3', 'strong', 'b', 'em', 'i', 'u', 's', 'del',
  'ul', 'ol', 'li', 'blockquote', 'pre', 'code', 'span', 'a',
  'table', 'thead', 'tbody', 'tr', 'th', 'td',
]);
const COMPOSE_ALLOWED_BLOCKS = new Set(['signature', 'callout', 'quote']);
const COMPOSE_ALLOWED_CLASSES = new Set(['ReferenceQuote']);

function sanitizeComposeNodes(nodes) {
  const out = [];
  for (const node of nodes ?? []) {
    if (!node) continue;
    if (node.nodeName === '#text') {
      out.push(makeText(String(node.value ?? '')));
      continue;
    }
    if (String(node.nodeName ?? '').startsWith('#')) continue;
    const tag = String(node.tagName ?? node.nodeName ?? '').toLowerCase();
    if (DROP_SUBTREE_TAGS.has(tag)) continue;
    if (!COMPOSE_ALLOWED_TAGS.has(tag)) {
      out.push(...sanitizeComposeNodes(node.childNodes));
      continue;
    }
    const attrs = [];
    const safeStyle = sanitizeStyle(getAttr(node.attrs, 'style'));
    if (safeStyle) attrs.push({ name: 'style', value: safeStyle });
    const dataBlock = getAttr(node.attrs, 'data-mail-block').trim();
    if (COMPOSE_ALLOWED_BLOCKS.has(dataBlock)) {
      attrs.push({ name: 'data-mail-block', value: dataBlock });
    }
    const classTokens = getAttr(node.attrs, 'class')
      .split(/\s+/u)
      .filter((tok) => COMPOSE_ALLOWED_CLASSES.has(tok));
    if (classTokens.length > 0) {
      attrs.push({ name: 'class', value: classTokens.join(' ') });
    }
    if (tag === 'a') {
      const safeHref = sanitizeSafeAnchorHref(getAttr(node.attrs, 'href'));
      if (safeHref) {
        attrs.push({ name: 'href', value: safeHref });
        attrs.push({ name: 'target', value: '_blank' });
        attrs.push({ name: 'rel', value: 'noopener noreferrer' });
      }
      const title = getAttr(node.attrs, 'title').trim().slice(0, 200);
      if (title) attrs.push({ name: 'title', value: title });
    }
    if (tag === 'th' || tag === 'td') {
      for (const spanAttr of ['colspan', 'rowspan']) {
        const val = getAttr(node.attrs, spanAttr).trim();
        if (/^\d{1,2}$/u.test(val)) attrs.push({ name: spanAttr, value: val });
      }
    }
    if (tag === 'br' || tag === 'hr') {
      out.push(makeElement(tag, attrs, []));
      continue;
    }
    out.push(makeElement(tag, attrs, sanitizeComposeNodes(node.childNodes)));
  }
  return out;
}

/**
 * Sanitize outbound rich-text compose HTML via `parse5` AST traversal.
 * Strips dangerous tags, event handlers, javascript:/data: URLs, and unsafe CSS.
 *
 * @param {string} rawHtml
 * @returns {{ html: string, text: string }}
 */
export function sanitizeComposeHtml(rawHtml) {
  const input = typeof rawHtml === 'string' ? rawHtml : '';
  if (input.trim() === '') return { html: '', text: '' };
  const parsed = parse(input);
  const safeNodes = sanitizeComposeNodes(findBodyNodes(parsed));
  const fragment = { nodeName: '#document-fragment', childNodes: safeNodes };
  const html = serialize(fragment).trim();
  return {
    html,
    text: extractPlainTextFromHtml(html),
  };
}

const DOC_PREVIEW_ALLOWED_TAGS = new Set([
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'p', 'br', 'hr', 'blockquote', 'pre', 'code',
  'ul', 'ol', 'li',
  'table', 'thead', 'tbody', 'tr', 'th', 'td',
  'strong', 'b', 'em', 'i', 's', 'del', 'span', 'a',
]);
const DOC_PREVIEW_ALLOWED_CLASSES = new Set(['fmail-md-task', 'fmail-md-img-placeholder']);
const DOC_PREVIEW_ALLOWED_ALIGNS = new Set(['left', 'center', 'right']);

function sanitizeDocPreviewNodes(nodes) {
  const out = [];
  for (const node of nodes ?? []) {
    if (!node) continue;
    if (node.nodeName === '#text') {
      out.push(makeText(String(node.value ?? '')));
      continue;
    }
    if (String(node.nodeName ?? '').startsWith('#')) continue;
    const tag = String(node.tagName ?? node.nodeName ?? '').toLowerCase();
    // Explicitly drop `img` and all active/embedded subtrees for zero external network requests.
    if (tag === 'img' || DROP_SUBTREE_TAGS.has(tag)) continue;
    if (!DOC_PREVIEW_ALLOWED_TAGS.has(tag)) {
      out.push(...sanitizeDocPreviewNodes(node.childNodes));
      continue;
    }
    const attrs = [];
    const classTokens = getAttr(node.attrs, 'class')
      .split(/\s+/u)
      .filter((tok) => DOC_PREVIEW_ALLOWED_CLASSES.has(tok));
    if (classTokens.length > 0) {
      attrs.push({ name: 'class', value: classTokens.join(' ') });
    }
    if (tag === 'a') {
      const rawHref = sanitizeSafeAnchorHref(getAttr(node.attrs, 'href'));
      // Document preview permits http/https links only (no mailto:, javascript:, or data:).
      if (rawHref && (rawHref.startsWith('https://') || rawHref.startsWith('http://'))) {
        attrs.push({ name: 'href', value: rawHref });
        attrs.push({ name: 'target', value: '_blank' });
        attrs.push({ name: 'rel', value: 'noopener noreferrer' });
      }
    } else if (tag === 'th' || tag === 'td') {
      for (const spanAttr of ['colspan', 'rowspan']) {
        const val = getAttr(node.attrs, spanAttr).trim();
        if (/^\d{1,2}$/u.test(val)) attrs.push({ name: spanAttr, value: val });
      }
      const alignVal = getAttr(node.attrs, 'align').trim().toLowerCase();
      if (DOC_PREVIEW_ALLOWED_ALIGNS.has(alignVal)) {
        attrs.push({ name: 'align', value: alignVal });
      }
    } else if (tag === 'ol') {
      const startVal = getAttr(node.attrs, 'start').trim();
      if (/^\d{1,5}$/u.test(startVal)) attrs.push({ name: 'start', value: startVal });
    }
    if (tag === 'br' || tag === 'hr') {
      out.push(makeElement(tag, attrs, []));
      continue;
    }
    out.push(makeElement(tag, attrs, sanitizeDocPreviewNodes(node.childNodes)));
  }
  return out;
}

/**
 * Sanitize structured document preview HTML (e.g., Markdown preview) via `parse5` AST traversal.
 * Enforces zero scripts, zero inline styles, zero images, and `http:`/`https:` links only.
 *
 * @param {string} rawHtml
 * @returns {string}
 */
export function sanitizeDocumentPreviewHtml(rawHtml) {
  const input = typeof rawHtml === 'string' ? rawHtml : '';
  if (input.trim() === '') return '';
  const parsed = parse(input);
  const safeNodes = sanitizeDocPreviewNodes(findBodyNodes(parsed));
  return serialize({ nodeName: '#document-fragment', childNodes: safeNodes }).trim();
}
