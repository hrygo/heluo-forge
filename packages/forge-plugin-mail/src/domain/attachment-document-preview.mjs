/**
 * Pure-Node read-only preview engine for local cached attachments:
 * DOCX, XLSX, PPTX, CSV/TSV, and Markdown (sanitized via `parse5`).
 *
 * Security invariants:
 * - Zero external dependencies, zero native binaries, zero network access.
 * - Zero XXE: XML comments/DOCTYPE/ENTITY are stripped and only the 5 standard
 *   XML entities + valid numeric char refs are decoded.
 * - Strict bounds on bytes, blocks/rows/cols/sheets/slides, and parse deadline.
 */
import { MAX_TEXT_PREVIEW_BYTES } from './attachment-preview.mjs';
import { sanitizeDocumentPreviewHtml } from './html-sanitizer.mjs';
import { DEFAULT_OOXML_ZIP_LIMITS, openZipArchive, ZipCodecError } from './zip-codec.mjs';

const DEFAULT_MAX_PARSE_MS = 2500;
const EXCEL_EPOCH_MS = Date.UTC(1899, 11, 30);

export class DocumentPreviewError extends Error {
  /**
   * @param {'unsupported-preview-type' | 'too-large-for-preview' | 'corrupt-document' | 'encrypted-document' | 'parse-timeout'} reason
   * @param {string} message
   */
  constructor(reason, message) {
    super(message);
    this.name = 'DocumentPreviewError';
    this.reason = reason;
  }
}

function checkDeadline(deadlineMs) {
  if (Date.now() > deadlineMs) {
    throw new DocumentPreviewError('parse-timeout', 'document preview parsing timed out');
  }
}

export function decodeTextWithFallback(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer ?? 0);
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    try {
      text = new TextDecoder('gb18030').decode(bytes);
    } catch {
      text = new TextDecoder('utf-8').decode(bytes);
    }
  }
  return text.startsWith('\uFEFF') ? text.slice(1) : text;
}

function decodeXmlEntities(raw) {
  return String(raw ?? '').replace(/&(#x[0-9a-fA-F]+|#\d+|lt|gt|quot|apos|amp);/gu, (match, token) => {
    if (token === 'lt') return '<';
    if (token === 'gt') return '>';
    if (token === 'quot') return '"';
    if (token === 'apos') return "'";
    if (token === 'amp') return '&';
    if (token.startsWith('#x')) {
      const cp = Number.parseInt(token.slice(2), 16);
      return Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    }
    if (token.startsWith('#')) {
      const cp = Number.parseInt(token.slice(1), 10);
      return Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    }
    return match;
  });
}

function stripXmlCommentsAndDoctype(xml) {
  let out = '';
  let i = 0;
  while (i < xml.length) {
    const start = xml.indexOf('<!', i);
    if (start < 0) {
      out += xml.slice(i);
      break;
    }
    out += xml.slice(i, start);
    if (xml.startsWith('<!--', start)) {
      const end = xml.indexOf('-->', start + 4);
      if (end < 0) break;
      i = end + 3;
    } else if (xml.startsWith('<![CDATA[', start)) {
      const end = xml.indexOf(']]>', start + 9);
      if (end < 0) break;
      out += xml.slice(start + 9, end)
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;');
      i = end + 3;
    } else {
      // Strip DOCTYPE / ENTITY declarations safely without executing external entities.
      let depth = 1;
      let j = start + 2;
      let inQuote = '';
      while (j < xml.length && depth > 0) {
        const ch = xml[j];
        if (inQuote) {
          if (ch === inQuote) inQuote = '';
        } else if (ch === '"' || ch === "'") {
          inQuote = ch;
        } else if (ch === '<') {
          depth += 1;
        } else if (ch === '>') {
          depth -= 1;
        }
        j += 1;
      }
      i = j;
    }
  }
  return out;
}

function localTagName(tagName) {
  const colon = tagName.indexOf(':');
  return colon >= 0 ? tagName.slice(colon + 1) : tagName;
}

function parseTagAttrs(attrText) {
  const attrs = Object.create(null);
  const re = /([A-Za-z_][A-Za-z0-9_.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/gu;
  let m;
  while ((m = re.exec(attrText)) !== null) {
    const key = m[1];
    const val = decodeXmlEntities(m[2] ?? m[3] ?? '');
    attrs[key] = val;
    const local = localTagName(key);
    if (!(local in attrs)) attrs[local] = val;
  }
  return attrs;
}

/**
 * Scan XML text and return direct (depth-0) child elements matching `predicate(localName)`.
 * Linear scan handles self-closing tags and nested same-name elements accurately.
 */
function scanDirectElements(xml, wantedLocalNames, deadlineMs) {
  const wanted = wantedLocalNames instanceof Set ? wantedLocalNames : new Set(wantedLocalNames);
  const results = [];
  let i = 0;
  let depth = 0;
  let active = null;
  let ops = 0;

  while (i < xml.length) {
    if ((ops++ & 1023) === 0) checkDeadline(deadlineMs);
    const lt = xml.indexOf('<', i);
    if (lt < 0) break;
    if (xml[lt + 1] === '?') {
      const end = xml.indexOf('?>', lt + 2);
      i = end < 0 ? xml.length : end + 2;
      continue;
    }
    const isClosing = xml[lt + 1] === '/';
    let gt = -1;
    let quote = '';
    for (let j = lt + 1; j < xml.length; j += 1) {
      const ch = xml[j];
      if (quote) {
        if (ch === quote) quote = '';
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        gt = j;
        break;
      }
    }
    if (gt < 0) break;

    const rawTag = xml.slice(lt + (isClosing ? 2 : 1), gt);
    const selfClosing = !isClosing && rawTag.endsWith('/');
    const tagBody = selfClosing ? rawTag.slice(0, -1) : rawTag;
    const wsIdx = tagBody.search(/[\s/]/u);
    const tagName = (wsIdx < 0 ? tagBody : tagBody.slice(0, wsIdx)).trim();
    const attrText = wsIdx < 0 ? '' : tagBody.slice(wsIdx);
    const local = localTagName(tagName);

    if (isClosing) {
      if (depth > 0) depth -= 1;
      if (active && depth === active.startDepth && local === active.localName) {
        results.push({
          localName: active.localName,
          tagName: active.tagName,
          attrs: active.attrs,
          innerXml: xml.slice(active.innerStart, lt),
          selfClosing: false,
        });
        active = null;
      }
    } else if (selfClosing) {
      if (!active && depth === 0 && wanted.has(local)) {
        results.push({
          localName: local,
          tagName,
          attrs: parseTagAttrs(attrText),
          innerXml: '',
          selfClosing: true,
        });
      }
    } else {
      if (!active && depth === 0 && wanted.has(local)) {
        active = {
          localName: local,
          tagName,
          attrs: parseTagAttrs(attrText),
          innerStart: gt + 1,
          startDepth: depth,
        };
      }
      depth += 1;
    }
    i = gt + 1;
  }
  return results;
}

function findFirstElement(xml, localName, deadlineMs) {
  const found = scanDirectElements(xml, [localName], deadlineMs);
  return found.length > 0 ? found[0] : null;
}

/**
 * Resolve an OOXML relationship target relative to `baseDir` without escaping ZIP root.
 */
function resolveOoxmlTarget(baseDir, rawTarget) {
  const target = String(rawTarget ?? '').replaceAll('\\', '/').trim();
  if (!target || target.includes('\0') || /^[a-z]+:/iu.test(target)) return '';
  const combined = target.startsWith('/') ? target.slice(1) : (baseDir ? `${baseDir}/${target}` : target);
  const parts = [];
  for (const seg of combined.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (parts.length === 0) return '';
      parts.pop();
    } else {
      parts.push(seg);
    }
  }
  return parts.join('/');
}

function parseRelsMap(xml, baseDir, deadlineMs) {
  const map = new Map();
  if (!xml) return map;
  const clean = stripXmlCommentsAndDoctype(xml);
  const root = findFirstElement(clean, 'Relationships', deadlineMs);
  if (!root) return map;
  for (const el of scanDirectElements(root.innerXml, ['Relationship'], deadlineMs)) {
    const id = el.attrs.Id ?? '';
    const targetMode = (el.attrs.TargetMode ?? '').toLowerCase();
    if (!id || targetMode === 'external') continue;
    const resolved = resolveOoxmlTarget(baseDir, el.attrs.Target ?? '');
    if (resolved) {
      map.set(id, { target: resolved, type: el.attrs.Type ?? '' });
    }
  }
  return map;
}

function mapZipError(error) {
  if (error instanceof ZipCodecError) {
    if (error.code === 'ZIP_ENCRYPTED') return new DocumentPreviewError('encrypted-document', error.message);
    if (error.code === 'ZIP_TOO_LARGE') return new DocumentPreviewError('too-large-for-preview', error.message);
    return new DocumentPreviewError('corrupt-document', error.message);
  }
  return error;
}

function openDocumentZip(buffer, limits) {
  try {
    return openZipArchive(buffer, limits?.zip ?? DEFAULT_OOXML_ZIP_LIMITS);
  } catch (error) {
    throw mapZipError(error);
  }
}

function readZipXml(zip, path) {
  let raw;
  try {
    raw = zip.readEntry(path);
  } catch (error) {
    throw mapZipError(error);
  }
  if (!raw) return null;
  return stripXmlCommentsAndDoctype(decodeTextWithFallback(raw));
}

function extractInlineTextFromXml(xml) {
  const re = /<(?:[A-Za-z0-9_]+:)?(t|tab|br|cr)\b([^>]*?)(\/?)>/gu;
  let out = '';
  let lastIndex = 0;
  let inText = false;
  let m;
  while ((m = re.exec(xml)) !== null) {
    if (inText) {
      out += decodeXmlEntities(xml.slice(lastIndex, m.index));
    }
    const kind = m[1];
    if (kind === 't' && !m[3]) {
      const closeIdx = xml.indexOf('</', re.lastIndex);
      if (closeIdx >= 0) {
        out += decodeXmlEntities(xml.slice(re.lastIndex, closeIdx));
        const closeEnd = xml.indexOf('>', closeIdx);
        re.lastIndex = closeEnd >= 0 ? closeEnd + 1 : xml.length;
      }
      inText = false;
    } else if (kind === 'tab') {
      out += '\t';
    } else if (kind === 'br' || kind === 'cr') {
      out += '\n';
    }
    lastIndex = re.lastIndex;
  }
  return out;
}

/* ── DOCX ── */

function parseDocxHeadingStyles(stylesXml, deadlineMs) {
  const headingMap = new Map();
  if (!stylesXml) return headingMap;
  const stylesRoot = findFirstElement(stylesXml, 'styles', deadlineMs);
  if (!stylesRoot) return headingMap;
  for (const style of scanDirectElements(stylesRoot.innerXml, ['style'], deadlineMs)) {
    const styleId = style.attrs.styleId ?? '';
    if (!styleId) continue;
    const pPr = findFirstElement(style.innerXml, 'pPr', deadlineMs);
    if (pPr) {
      const outline = findFirstElement(pPr.innerXml, 'outlineLvl', deadlineMs);
      const lvl = outline ? Number.parseInt(outline.attrs.val ?? '', 10) : NaN;
      if (Number.isInteger(lvl) && lvl >= 0 && lvl <= 5) {
        headingMap.set(styleId, lvl + 1);
        continue;
      }
    }
    const nameEl = findFirstElement(style.innerXml, 'name', deadlineMs);
    const name = String(nameEl?.attrs.val ?? styleId).trim().toLowerCase();
    if (name === 'title') {
      headingMap.set(styleId, 1);
      continue;
    }
    const headingMatch = /^(?:heading|标题)\s*([1-6])$/iu.exec(name);
    if (headingMatch) {
      headingMap.set(styleId, Number.parseInt(headingMatch[1], 10));
    }
  }
  return headingMap;
}

function isRunFlagEnabled(rPrXml, flagName, deadlineMs) {
  const el = findFirstElement(rPrXml, flagName, deadlineMs);
  if (!el) return false;
  const val = (el.attrs.val ?? 'true').toLowerCase();
  return val !== '0' && val !== 'false' && val !== 'off';
}

function parseDocxParagraph(pXml, headingStyles, deadlineMs) {
  const children = scanDirectElements(pXml, ['pPr', 'r', 'hyperlink'], deadlineMs);
  let headingLevel = null;
  let listKind = null;
  const runs = [];

  const pushRun = (rXml) => {
    const rPr = findFirstElement(rXml, 'rPr', deadlineMs);
    const bold = rPr ? isRunFlagEnabled(rPr.innerXml, 'b', deadlineMs) : false;
    const italic = rPr ? isRunFlagEnabled(rPr.innerXml, 'i', deadlineMs) : false;
    let code = false;
    if (rPr) {
      const fonts = findFirstElement(rPr.innerXml, 'rFonts', deadlineMs);
      const fontName = `${fonts?.attrs.ascii ?? ''} ${fonts?.attrs.hAnsi ?? ''}`.toLowerCase();
      code = /consolas|courier|monaco|menlo|mono|fira code|jetbrains/u.test(fontName);
    }
    const text = extractInlineTextFromXml(rXml);
    if (!text) return;
    const prev = runs[runs.length - 1];
    if (prev && Boolean(prev.bold) === bold && Boolean(prev.italic) === italic && Boolean(prev.code) === code) {
      prev.text += text;
    } else {
      runs.push({
        text,
        ...(bold ? { bold: true } : {}),
        ...(italic ? { italic: true } : {}),
        ...(code ? { code: true } : {}),
      });
    }
  };

  for (const el of children) {
    if (el.localName === 'pPr') {
      const pStyle = findFirstElement(el.innerXml, 'pStyle', deadlineMs);
      const styleId = pStyle?.attrs.val ?? '';
      if (styleId) {
        if (headingStyles.has(styleId)) {
          headingLevel = headingStyles.get(styleId);
        } else {
          const hm = /^(?:Heading|标题)\s*([1-6])$/iu.exec(styleId);
          if (hm) headingLevel = Number.parseInt(hm[1], 10);
          else if (/^title$/iu.test(styleId)) headingLevel = 1;
        }
      }
      if (headingLevel === null) {
        const outline = findFirstElement(el.innerXml, 'outlineLvl', deadlineMs);
        const lvl = outline ? Number.parseInt(outline.attrs.val ?? '', 10) : NaN;
        if (Number.isInteger(lvl) && lvl >= 0 && lvl <= 5) headingLevel = lvl + 1;
      }
      if (findFirstElement(el.innerXml, 'numPr', deadlineMs)) {
        listKind = 'bullet';
      }
    } else if (el.localName === 'r') {
      pushRun(el.innerXml);
    } else if (el.localName === 'hyperlink') {
      for (const rEl of scanDirectElements(el.innerXml, ['r'], deadlineMs)) {
        pushRun(rEl.innerXml);
      }
    }
  }

  const totalText = runs.map((r) => r.text).join('');
  return {
    type: headingLevel !== null ? 'heading' : (listKind ? 'list_item' : 'paragraph'),
    headingLevel,
    listKind,
    runs,
    text: totalText,
  };
}

function parseDocxTable(tblXml, maxRows, maxCols, deadlineMs) {
  const trs = scanDirectElements(tblXml, ['tr'], deadlineMs);
  const rows = [];
  let truncated = false;
  for (const tr of trs) {
    if (rows.length >= maxRows) {
      truncated = true;
      break;
    }
    const tcs = scanDirectElements(tr.innerXml, ['tc'], deadlineMs);
    const cells = [];
    for (const tc of tcs) {
      if (cells.length >= maxCols) {
        truncated = true;
        break;
      }
      const tcPr = findFirstElement(tc.innerXml, 'tcPr', deadlineMs);
      const spanEl = tcPr ? findFirstElement(tcPr.innerXml, 'gridSpan', deadlineMs) : null;
      const colSpan = Math.max(1, Math.min(20, Number.parseInt(spanEl?.attrs.val ?? '1', 10) || 1));
      const paras = scanDirectElements(tc.innerXml, ['p'], deadlineMs)
        .map((p) => extractInlineTextFromXml(p.innerXml).trim())
        .filter(Boolean);
      cells.push({ text: paras.join('\n'), colSpan });
    }
    if (cells.length > 0) rows.push(cells);
  }
  return { type: 'table', rows, truncated };
}

export function parseDocxPreview(buffer, limits = {}) {
  const deadlineMs = Date.now() + (limits.maxParseMs ?? DEFAULT_MAX_PARSE_MS);
  const maxBlocks = limits.maxBlocks ?? 600;
  const maxChars = limits.maxChars ?? 200_000;
  const maxTableRows = limits.maxTableRows ?? 200;
  const maxTableCols = limits.maxTableCols ?? 30;

  const zip = openDocumentZip(buffer, limits);
  const docXml = readZipXml(zip, 'word/document.xml');
  if (!docXml) {
    throw new DocumentPreviewError('corrupt-document', 'missing word/document.xml');
  }
  const stylesXml = readZipXml(zip, 'word/styles.xml');
  const headingStyles = parseDocxHeadingStyles(stylesXml, deadlineMs);

  const docRoot = findFirstElement(docXml, 'document', deadlineMs);
  const bodyEl = docRoot ? findFirstElement(docRoot.innerXml, 'body', deadlineMs) : null;
  if (!bodyEl) {
    throw new DocumentPreviewError('corrupt-document', 'missing word/document.xml body');
  }

  const blocks = [];
  let truncated = false;
  let paragraphCount = 0;
  let tableCount = 0;
  let charCount = 0;

  for (const node of scanDirectElements(bodyEl.innerXml, ['p', 'tbl'], deadlineMs)) {
    checkDeadline(deadlineMs);
    if (blocks.length >= maxBlocks || charCount >= maxChars) {
      truncated = true;
      break;
    }
    if (node.localName === 'p') {
      const p = parseDocxParagraph(node.innerXml, headingStyles, deadlineMs);
      if (!p.text.trim()) continue;
      const remain = maxChars - charCount;
      if (p.text.length > remain) {
        p.runs = [{ text: p.text.slice(0, remain) }];
        p.text = p.text.slice(0, remain);
        truncated = true;
      }
      charCount += p.text.length;
      paragraphCount += 1;
      blocks.push({
        type: p.type,
        ...(p.headingLevel !== null ? { level: p.headingLevel } : {}),
        ...(p.listKind ? { listKind: p.listKind } : {}),
        runs: p.runs,
      });
    } else if (node.localName === 'tbl') {
      const tbl = parseDocxTable(node.innerXml, maxTableRows, maxTableCols, deadlineMs);
      if (tbl.rows.length === 0) continue;
      if (tbl.truncated) truncated = true;
      for (const row of tbl.rows) {
        for (const cell of row) charCount += cell.text.length;
      }
      tableCount += 1;
      blocks.push({ type: 'table', rows: tbl.rows });
    }
  }

  return {
    kind: 'docx',
    blocks,
    truncated,
    stats: { paragraphCount, tableCount, charCount },
  };
}

/* ── XLSX ── */

function colRefToIndex(cellRef) {
  const match = /^([A-Za-z]+)/u.exec(String(cellRef ?? ''));
  if (!match) return -1;
  const letters = match[1].toUpperCase();
  let idx = 0;
  for (let i = 0; i < letters.length; i += 1) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return idx - 1;
}

const BUILTIN_DATE_NUM_FMTS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]);

function isDateFormatCode(code) {
  const cleaned = String(code ?? '')
    .replace(/"[^"]*"/gu, '')
    .replace(/\[[^\]]*\]/gu, '')
    .replace(/\\./gu, '');
  return /[ymdhs]/iu.test(cleaned) && !/^[@#0.,%E+\-\s]+$/u.test(cleaned);
}

function parseXlsxDateStyles(stylesXml, deadlineMs) {
  const dateStyleIndexes = new Set();
  if (!stylesXml) return dateStyleIndexes;
  const root = findFirstElement(stylesXml, 'styleSheet', deadlineMs);
  if (!root) return dateStyleIndexes;
  const customDateFmts = new Set();
  const numFmts = findFirstElement(root.innerXml, 'numFmts', deadlineMs);
  if (numFmts) {
    for (const nf of scanDirectElements(numFmts.innerXml, ['numFmt'], deadlineMs)) {
      const id = Number.parseInt(nf.attrs.numFmtId ?? '', 10);
      if (Number.isInteger(id) && isDateFormatCode(nf.attrs.formatCode)) {
        customDateFmts.add(id);
      }
    }
  }
  const cellXfs = findFirstElement(root.innerXml, 'cellXfs', deadlineMs);
  if (cellXfs) {
    const xfs = scanDirectElements(cellXfs.innerXml, ['xf'], deadlineMs);
    for (let i = 0; i < xfs.length; i += 1) {
      const id = Number.parseInt(xfs[i].attrs.numFmtId ?? '', 10);
      if (BUILTIN_DATE_NUM_FMTS.has(id) || customDateFmts.has(id)) {
        dateStyleIndexes.add(i);
      }
    }
  }
  return dateStyleIndexes;
}

function formatExcelSerialDate(serial) {
  if (!Number.isFinite(serial) || serial < 0 || serial > 2958465) return String(serial);
  const utcMs = EXCEL_EPOCH_MS + Math.round(serial * 86400 * 1000);
  const d = new Date(utcMs);
  if (!Number.isFinite(d.getTime())) return String(serial);
  const pad = (n) => String(n).padStart(2, '0');
  const datePart = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  const hasTime = Math.abs(serial - Math.floor(serial)) > 1e-6;
  return hasTime ? `${datePart} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}` : datePart;
}

function parseSharedStrings(sstXml, maxSharedStrings, deadlineMs) {
  const strings = [];
  if (!sstXml) return strings;
  const root = findFirstElement(sstXml, 'sst', deadlineMs);
  if (!root) return strings;
  for (const si of scanDirectElements(root.innerXml, ['si'], deadlineMs)) {
    if (strings.length >= maxSharedStrings) break;
    strings.push(extractInlineTextFromXml(si.innerXml));
  }
  return strings;
}

function parseXlsxSheet(sheetXml, sharedStrings, dateStyleIndexes, limits, deadlineMs) {
  const maxRows = limits.maxRowsPerSheet ?? 300;
  const maxCols = limits.maxColsPerSheet ?? 40;
  const maxCellChars = limits.maxCellChars ?? 2000;
  const root = findFirstElement(sheetXml, 'worksheet', deadlineMs);
  const sheetData = root ? findFirstElement(root.innerXml, 'sheetData', deadlineMs) : null;
  if (!sheetData) {
    return { rows: [], totalRows: 0, totalCols: 0, truncatedRows: false, truncatedCols: false };
  }
  const rows = [];
  let totalRows = 0;
  let totalCols = 0;
  let truncatedRows = false;
  let truncatedCols = false;
  const rowEls = scanDirectElements(sheetData.innerXml, ['row'], deadlineMs);

  for (const rowEl of rowEls) {
    checkDeadline(deadlineMs);
    totalRows += 1;
    const cellEls = scanDirectElements(rowEl.innerXml, ['c'], deadlineMs);
    let maxColInRow = 0;
    const rowValues = [];
    let fallbackCol = 0;

    for (const cEl of cellEls) {
      const refIdx = colRefToIndex(cEl.attrs.r);
      const colIdx = refIdx >= 0 ? refIdx : fallbackCol;
      fallbackCol = colIdx + 1;
      if (colIdx + 1 > maxColInRow) maxColInRow = colIdx + 1;
      if (colIdx >= maxCols) {
        truncatedCols = true;
        continue;
      }
      if (rows.length >= maxRows) continue;

      const t = cEl.attrs.t ?? '';
      const s = Number.parseInt(cEl.attrs.s ?? '', 10);
      let val = '';
      if (t === 'inlineStr') {
        const isEl = findFirstElement(cEl.innerXml, 'is', deadlineMs);
        val = isEl ? extractInlineTextFromXml(isEl.innerXml) : '';
      } else {
        const vEl = findFirstElement(cEl.innerXml, 'v', deadlineMs);
        const rawV = vEl ? decodeXmlEntities(vEl.innerXml.trim()) : '';
        if (t === 's') {
          const idx = Number.parseInt(rawV, 10);
          val = Number.isInteger(idx) && idx >= 0 && idx < sharedStrings.length ? sharedStrings[idx] : '';
        } else if (t === 'b') {
          val = rawV === '1' ? 'TRUE' : 'FALSE';
        } else if (t === 'str' || t === 'e') {
          val = rawV;
        } else if (rawV !== '' && Number.isInteger(s) && dateStyleIndexes.has(s)) {
          const num = Number(rawV);
          val = Number.isFinite(num) ? formatExcelSerialDate(num) : rawV;
        } else {
          val = rawV;
        }
      }
      if (val.length > maxCellChars) val = `${val.slice(0, maxCellChars)}…`;
      while (rowValues.length < colIdx) rowValues.push('');
      rowValues[colIdx] = val;
    }

    if (maxColInRow > totalCols) totalCols = maxColInRow;
    if (rows.length < maxRows) {
      while (rowValues.length > 0 && rowValues[rowValues.length - 1] === '') {
        rowValues.pop();
      }
      rows.push(rowValues);
    } else {
      truncatedRows = true;
    }
  }

  while (rows.length > 0 && rows[rows.length - 1].length === 0) {
    rows.pop();
  }
  const effectiveCols = Math.min(totalCols, maxCols);
  for (const r of rows) {
    while (r.length < effectiveCols) r.push('');
  }
  return {
    rows,
    totalRows,
    totalCols,
    truncatedRows,
    truncatedCols,
  };
}

export function parseXlsxPreview(buffer, limits = {}) {
  const deadlineMs = Date.now() + (limits.maxParseMs ?? DEFAULT_MAX_PARSE_MS);
  const maxSheets = limits.maxSheets ?? 20;
  const maxSharedStrings = limits.maxSharedStrings ?? 200_000;

  const zip = openDocumentZip(buffer, limits);
  const workbookXml = readZipXml(zip, 'xl/workbook.xml');
  if (!workbookXml) {
    throw new DocumentPreviewError('corrupt-document', 'missing xl/workbook.xml');
  }
  const relsMap = parseRelsMap(readZipXml(zip, 'xl/_rels/workbook.xml.rels'), 'xl', deadlineMs);
  const sharedStrings = parseSharedStrings(readZipXml(zip, 'xl/sharedStrings.xml'), maxSharedStrings, deadlineMs);
  const dateStyleIndexes = parseXlsxDateStyles(readZipXml(zip, 'xl/styles.xml'), deadlineMs);

  const wbRoot = findFirstElement(workbookXml, 'workbook', deadlineMs);
  const sheetsContainer = wbRoot ? findFirstElement(wbRoot.innerXml, 'sheets', deadlineMs) : null;
  if (!sheetsContainer) {
    throw new DocumentPreviewError('corrupt-document', 'missing sheets in xl/workbook.xml');
  }

  const allSheetDefs = [];
  for (const sEl of scanDirectElements(sheetsContainer.innerXml, ['sheet'], deadlineMs)) {
    const name = sEl.attrs.name || `工作表 ${allSheetDefs.length + 1}`;
    const rid = sEl.attrs['r:id'] ?? sEl.attrs.id ?? '';
    const state = (sEl.attrs.state ?? 'visible').toLowerCase();
    const target = relsMap.get(rid)?.target ?? '';
    if (!target) continue;
    allSheetDefs.push({ name, target, visible: state === 'visible' });
  }
  const visibleDefs = allSheetDefs.filter((s) => s.visible);
  const chosenDefs = visibleDefs.length > 0 ? visibleDefs : allSheetDefs;
  const truncatedSheets = chosenDefs.length > maxSheets;
  const selected = chosenDefs.slice(0, maxSheets);

  const sheets = [];
  for (const def of selected) {
    checkDeadline(deadlineMs);
    const sheetXml = readZipXml(zip, def.target);
    if (!sheetXml) continue;
    const parsed = parseXlsxSheet(sheetXml, sharedStrings, dateStyleIndexes, limits, deadlineMs);
    sheets.push({ name: def.name, ...parsed });
  }

  return {
    kind: 'xlsx',
    sheets,
    totalSheets: chosenDefs.length,
    truncatedSheets,
  };
}

/* ── PPTX ── */

function extractSlideParagraphs(txBodyXml, { ignoreSlideNumber = false, deadlineMs }) {
  const paragraphs = [];
  for (const pEl of scanDirectElements(txBodyXml, ['p'], deadlineMs)) {
    const pPr = findFirstElement(pEl.innerXml, 'pPr', deadlineMs);
    const lvl = Math.max(0, Math.min(4, Number.parseInt(pPr?.attrs.lvl ?? '0', 10) || 0));
    const parts = [];
    for (const child of scanDirectElements(pEl.innerXml, ['r', 'fld', 'br'], deadlineMs)) {
      if (child.localName === 'br') {
        parts.push('\n');
      } else if (child.localName === 'fld') {
        if (ignoreSlideNumber && String(child.attrs.type ?? '').toLowerCase().includes('slidenum')) continue;
        parts.push(extractInlineTextFromXml(child.innerXml));
      } else {
        parts.push(extractInlineTextFromXml(child.innerXml));
      }
    }
    const text = parts.join('').trim();
    if (text) paragraphs.push({ text, level: lvl });
  }
  return paragraphs;
}

function extractSlideTable(tblXml, maxRows, maxCols, deadlineMs) {
  const rows = [];
  for (const tr of scanDirectElements(tblXml, ['tr'], deadlineMs)) {
    if (rows.length >= maxRows) break;
    const cells = [];
    for (const tc of scanDirectElements(tr.innerXml, ['tc'], deadlineMs)) {
      if (cells.length >= maxCols) break;
      const txBody = findFirstElement(tc.innerXml, 'txBody', deadlineMs);
      const text = txBody
        ? extractSlideParagraphs(txBody.innerXml, { deadlineMs }).map((p) => p.text).join('\n')
        : '';
      cells.push(text);
    }
    if (cells.length > 0) rows.push(cells);
  }
  return rows;
}

function collectSlideShapes(containerXml, { titleCandidates, paragraphs, tables, deadlineMs }) {
  for (const node of scanDirectElements(containerXml, ['sp', 'graphicFrame', 'grpSp'], deadlineMs)) {
    if (node.localName === 'sp') {
      const nvSpPr = findFirstElement(node.innerXml, 'nvSpPr', deadlineMs);
      const nvPr = nvSpPr ? findFirstElement(nvSpPr.innerXml, 'nvPr', deadlineMs) : null;
      const ph = nvPr ? findFirstElement(nvPr.innerXml, 'ph', deadlineMs) : null;
      const phType = String(ph?.attrs.type ?? '').toLowerCase();
      if (phType === 'sldnum') continue;
      const txBody = findFirstElement(node.innerXml, 'txBody', deadlineMs);
      if (!txBody) continue;
      const shapeParas = extractSlideParagraphs(txBody.innerXml, { ignoreSlideNumber: true, deadlineMs });
      if (shapeParas.length === 0) continue;
      if (phType === 'title' || phType === 'ctrtitle') {
        titleCandidates.push(shapeParas.map((p) => p.text).join(' '));
      } else {
        paragraphs.push(...shapeParas);
      }
    } else if (node.localName === 'graphicFrame') {
      const graphic = findFirstElement(node.innerXml, 'graphic', deadlineMs);
      const gData = graphic ? findFirstElement(graphic.innerXml, 'graphicData', deadlineMs) : null;
      const tbl = gData ? findFirstElement(gData.innerXml, 'tbl', deadlineMs) : null;
      if (tbl) {
        const rows = extractSlideTable(tbl.innerXml, 80, 20, deadlineMs);
        if (rows.length > 0) tables.push(rows);
      }
    } else if (node.localName === 'grpSp') {
      collectSlideShapes(node.innerXml, { titleCandidates, paragraphs, tables, deadlineMs });
    }
  }
}

export function parsePptxPreview(buffer, limits = {}) {
  const deadlineMs = Date.now() + (limits.maxParseMs ?? DEFAULT_MAX_PARSE_MS);
  const maxSlides = limits.maxSlides ?? 100;

  const zip = openDocumentZip(buffer, limits);
  const presXml = readZipXml(zip, 'ppt/presentation.xml');
  if (!presXml) {
    throw new DocumentPreviewError('corrupt-document', 'missing ppt/presentation.xml');
  }
  const relsMap = parseRelsMap(readZipXml(zip, 'ppt/_rels/presentation.xml.rels'), 'ppt', deadlineMs);
  const presRoot = findFirstElement(presXml, 'presentation', deadlineMs);
  const sldIdLst = presRoot ? findFirstElement(presRoot.innerXml, 'sldIdLst', deadlineMs) : null;

  let slidePaths = [];
  if (sldIdLst) {
    for (const sldId of scanDirectElements(sldIdLst.innerXml, ['sldId'], deadlineMs)) {
      const rid = sldId.attrs['r:id'] ?? sldId.attrs.id ?? '';
      const target = relsMap.get(rid)?.target ?? '';
      if (target) slidePaths.push(target);
    }
  }
  if (slidePaths.length === 0) {
    slidePaths = zip.listPaths()
      .filter((p) => /^ppt\/slides\/slide\d+\.xml$/iu.test(p))
      .sort((a, b) => {
        const na = Number.parseInt(/slide(\d+)\.xml$/iu.exec(a)?.[1] ?? '0', 10);
        const nb = Number.parseInt(/slide(\d+)\.xml$/iu.exec(b)?.[1] ?? '0', 10);
        return na - nb;
      });
  }

  const totalSlides = slidePaths.length;
  const truncatedSlides = totalSlides > maxSlides;
  const selected = slidePaths.slice(0, maxSlides);
  const slides = [];

  for (let i = 0; i < selected.length; i += 1) {
    checkDeadline(deadlineMs);
    const slidePath = selected[i];
    const slideXml = readZipXml(zip, slidePath);
    if (!slideXml) continue;
    const sldRoot = findFirstElement(slideXml, 'sld', deadlineMs);
    const cSld = sldRoot ? findFirstElement(sldRoot.innerXml, 'cSld', deadlineMs) : null;
    const spTree = cSld ? findFirstElement(cSld.innerXml, 'spTree', deadlineMs) : null;
    const titleCandidates = [];
    const paragraphs = [];
    const tables = [];
    if (spTree) {
      collectSlideShapes(spTree.innerXml, { titleCandidates, paragraphs, tables, deadlineMs });
    }
    let title = titleCandidates.join(' ').trim();
    if (!title && paragraphs.length > 0) {
      title = paragraphs.shift().text;
    }

    // Speaker notes via slide relationships.
    const slashIdx = slidePath.lastIndexOf('/');
    const slideDir = slashIdx >= 0 ? slidePath.slice(0, slashIdx) : 'ppt/slides';
    const slideFile = slashIdx >= 0 ? slidePath.slice(slashIdx + 1) : slidePath;
    const slideRels = parseRelsMap(readZipXml(zip, `${slideDir}/_rels/${slideFile}.rels`), slideDir, deadlineMs);
    const notesParts = [];
    for (const rel of slideRels.values()) {
      if (!rel.type.toLowerCase().includes('/notesslide')) continue;
      const notesXml = readZipXml(zip, rel.target);
      if (!notesXml) continue;
      const notesRoot = findFirstElement(notesXml, 'notes', deadlineMs);
      const notesCSld = notesRoot ? findFirstElement(notesRoot.innerXml, 'cSld', deadlineMs) : null;
      const notesSpTree = notesCSld ? findFirstElement(notesCSld.innerXml, 'spTree', deadlineMs) : null;
      if (!notesSpTree) continue;
      for (const sp of scanDirectElements(notesSpTree.innerXml, ['sp'], deadlineMs)) {
        const nvSpPr = findFirstElement(sp.innerXml, 'nvSpPr', deadlineMs);
        const nvPr = nvSpPr ? findFirstElement(nvSpPr.innerXml, 'nvPr', deadlineMs) : null;
        const ph = nvPr ? findFirstElement(nvPr.innerXml, 'ph', deadlineMs) : null;
        const phType = String(ph?.attrs.type ?? '').toLowerCase();
        if (phType === 'sldimg' || phType === 'sldnum') continue;
        const txBody = findFirstElement(sp.innerXml, 'txBody', deadlineMs);
        if (!txBody) continue;
        for (const p of extractSlideParagraphs(txBody.innerXml, { ignoreSlideNumber: true, deadlineMs })) {
          notesParts.push(p.text);
        }
      }
    }

    slides.push({
      index: i + 1,
      title,
      paragraphs,
      tables,
      notes: notesParts.join('\n').trim(),
    });
  }

  return {
    kind: 'pptx',
    slides,
    totalSlides,
    truncatedSlides,
  };
}

/* ── CSV / TSV ── */

function detectDelimiter(text) {
  const sampleLines = text.split(/\r?\n/u).filter((l) => l.trim() !== '').slice(0, 10);
  if (sampleLines.length === 0) return ',';
  const candidates = [',', '\t', ';'];
  let best = ',';
  let bestScore = -1;
  for (const delim of candidates) {
    let total = 0;
    let linesWithDelim = 0;
    for (const line of sampleLines) {
      let count = 0;
      let inQuotes = false;
      for (let i = 0; i < line.length; i += 1) {
        const ch = line[i];
        if (ch === '"') inQuotes = !inQuotes;
        else if (!inQuotes && ch === delim) count += 1;
      }
      if (count > 0) {
        total += count;
        linesWithDelim += 1;
      }
    }
    const score = linesWithDelim * 100 + total;
    if (linesWithDelim > 0 && score > bestScore) {
      bestScore = score;
      best = delim;
    }
  }
  return best;
}

export function parseDelimitedPreview(buffer, { fileName = '', mimeType = '', limits = {} } = {}) {
  const deadlineMs = Date.now() + (limits.maxParseMs ?? DEFAULT_MAX_PARSE_MS);
  const maxRows = limits.maxRows ?? 500;
  const maxCols = limits.maxCols ?? 50;
  const maxCellChars = limits.maxCellChars ?? 2000;

  const text = decodeTextWithFallback(buffer);
  const isTsv = String(fileName).toLowerCase().endsWith('.tsv')
    || String(mimeType).toLowerCase().includes('tab-separated-values');
  const delimiter = isTsv ? '\t' : detectDelimiter(text);

  const allRows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;
  let totalRows = 0;
  let totalCols = 0;
  let truncatedRows = false;
  let truncatedCols = false;
  let ops = 0;

  const pushCell = () => {
    const colIdx = row.length;
    if (colIdx + 1 > totalCols) totalCols = colIdx + 1;
    if (colIdx < maxCols) {
      const value = cell.length > maxCellChars ? `${cell.slice(0, maxCellChars)}…` : cell;
      row.push(value);
    } else {
      truncatedCols = true;
    }
    cell = '';
  };

  const pushRow = () => {
    // Skip trailing completely empty line at EOF.
    if (row.length === 1 && row[0] === '') {
      row = [];
      return;
    }
    totalRows += 1;
    if (allRows.length < maxRows + 1) {
      allRows.push(row);
    } else {
      truncatedRows = true;
    }
    row = [];
  };

  for (let i = 0; i < text.length; i += 1) {
    if ((ops++ & 4095) === 0) checkDeadline(deadlineMs);
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"' && cell.length === 0) {
      inQuotes = true;
    } else if (ch === delimiter) {
      pushCell();
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i += 1;
      pushCell();
      pushRow();
    } else if (ch === '\n') {
      pushCell();
      pushRow();
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    pushCell();
    pushRow();
  }

  const headers = allRows.length > 0 ? allRows[0] : [];
  const dataRows = allRows.length > 1 ? allRows.slice(1) : [];
  const width = Math.min(Math.max(headers.length, totalCols), maxCols);
  while (headers.length < width) headers.push('');
  for (const r of dataRows) {
    while (r.length < width) r.push('');
  }

  return {
    kind: 'csv',
    delimiter,
    headers,
    rows: dataRows,
    totalRows: Math.max(0, totalRows - (headers.length > 0 ? 1 : 0)),
    totalCols,
    truncatedRows,
    truncatedCols,
  };
}

/* ── Markdown ── */

function escapeHtml(text) {
  return String(text ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function renderMarkdownInline(raw) {
  const codeTokens = [];
  let text = String(raw ?? '').replace(/`([^`\n]+)`/gu, (_m, code) => {
    const idx = codeTokens.length;
    codeTokens.push(`<code>${escapeHtml(code)}</code>`);
    return `\u0000CODE_${idx}\u0000`;
  });

  // Escape HTML first so raw markup inside Markdown relies on `parse5` as second defense layer.
  text = escapeHtml(text);

  // Convert images to inert placeholders (zero <img> tags, zero external requests).
  text = text.replace(/!\[([^\]]*)\]\([^)]+\)/gu, (_m, alt) => {
    const label = alt.trim();
    return `<span class="fmail-md-img-placeholder">[图片${label ? `：${label}` : ''}]</span>`;
  });

  // Convert safe http/https links only; unsafe schemes degrade to plain label text.
  text = text.replace(/\[([^\]]+)\]\(([^)\s]+)\)/gu, (_m, label, rawUrl) => {
    const decodedUrl = rawUrl.replaceAll('&amp;', '&').trim();
    if (decodedUrl.startsWith('https://') || decodedUrl.startsWith('http://')) {
      return `<a href="${escapeHtml(decodedUrl)}">${label}</a>`;
    }
    return label;
  });

  text = text.replace(/\*\*([^*\n]+)\*\*/gu, '<strong>$1</strong>');
  text = text.replace(/__([^_\n]+)__/gu, '<strong>$1</strong>');
  text = text.replace(/~~([^~\n]+)~~/gu, '<del>$1</del>');
  text = text.replace(/(?<!\*)\*([^*\n]+)\*(?!\*)/gu, '<em>$1</em>');
  text = text.replace(/(?<![\w_])_([^_\n]+)_(?![\w_])/gu, '<em>$1</em>');

  return text.replace(/\u0000CODE_(\d+)\u0000/gu, (_m, idx) => codeTokens[Number(idx)] ?? '');
}

function splitMarkdownTableRow(line) {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1);
  return trimmed.split('|').map((cell) => cell.trim());
}

function isMarkdownTableSeparator(line) {
  const cells = splitMarkdownTableRow(line);
  return cells.length > 0 && cells.every((c) => /^:?-{3,}:?$/u.test(c));
}

function markdownTableAlign(cell) {
  const trimmed = cell.trim();
  if (trimmed.startsWith(':') && trimmed.endsWith(':')) return 'center';
  if (trimmed.endsWith(':')) return 'right';
  if (trimmed.startsWith(':')) return 'left';
  return '';
}

export function parseMarkdownPreview(buffer, limits = {}) {
  const deadlineMs = Date.now() + (limits.maxParseMs ?? DEFAULT_MAX_PARSE_MS);
  const maxLines = limits.maxLines ?? 4000;
  const maxBytes = limits.maxBytes ?? MAX_TEXT_PREVIEW_BYTES;
  const rawBytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer ?? 0);
  if (rawBytes.byteLength > maxBytes) {
    throw new DocumentPreviewError('too-large-for-preview', 'markdown exceeds preview byte budget');
  }
  const source = decodeTextWithFallback(rawBytes);
  const allLines = source.replaceAll('\r\n', '\n').replaceAll('\r', '\n').split('\n');
  const truncated = allLines.length > maxLines;
  const lines = truncated ? allLines.slice(0, maxLines) : allLines;

  const html = [];
  let i = 0;

  while (i < lines.length) {
    checkDeadline(deadlineMs);
    const line = lines[i];

    // Fenced code block.
    const fence = /^(`{3,}|~{3,})/u.exec(line.trim());
    if (fence) {
      const marker = fence[1][0].repeat(fence[1].length);
      const codeLines = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith(marker)) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      html.push(`<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
      continue;
    }

    if (line.trim() === '') {
      i += 1;
      continue;
    }

    // Horizontal rule.
    if (/^\s*(?:-\s*){3,}$|^\s*(?:\*\s*){3,}$|^\s*(?:_\s*){3,}$/u.test(line)) {
      html.push('<hr>');
      i += 1;
      continue;
    }

    // ATX heading.
    const heading = /^(#{1,6})\s+(.+?)\s*#*$/u.exec(line.trim());
    if (heading) {
      const lvl = heading[1].length;
      html.push(`<h${lvl}>${renderMarkdownInline(heading[2])}</h${lvl}>`);
      i += 1;
      continue;
    }

    // Blockquote.
    if (line.trimStart().startsWith('>')) {
      const quoteLines = [];
      while (i < lines.length && lines[i].trimStart().startsWith('>')) {
        quoteLines.push(lines[i].trimStart().replace(/^>\s?/u, ''));
        i += 1;
      }
      html.push(`<blockquote><p>${quoteLines.map(renderMarkdownInline).join('<br>')}</p></blockquote>`);
      continue;
    }

    // GFM pipe table.
    if (line.includes('|') && i + 1 < lines.length && isMarkdownTableSeparator(lines[i + 1])) {
      const headers = splitMarkdownTableRow(line);
      const sepCells = splitMarkdownTableRow(lines[i + 1]);
      const aligns = sepCells.map(markdownTableAlign);
      i += 2;
      const bodyRows = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim() !== '') {
        bodyRows.push(splitMarkdownTableRow(lines[i]));
        i += 1;
      }
      const thHtml = headers.map((h, idx) => {
        const align = aligns[idx] ? ` align="${aligns[idx]}"` : '';
        return `<th${align}>${renderMarkdownInline(h)}</th>`;
      }).join('');
      const trHtml = bodyRows.map((rowCells) => {
        const tds = headers.map((_h, idx) => {
          const align = aligns[idx] ? ` align="${aligns[idx]}"` : '';
          return `<td${align}>${renderMarkdownInline(rowCells[idx] ?? '')}</td>`;
        }).join('');
        return `<tr>${tds}</tr>`;
      }).join('');
      html.push(`<table><thead><tr>${thHtml}</tr></thead><tbody>${trHtml}</tbody></table>`);
      continue;
    }

    // Unordered list (including static task checkboxes).
    if (/^\s*[-*+]\s+/u.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*[-*+]\s+/u.test(lines[i])) {
        const body = lines[i].replace(/^\s*[-*+]\s+/u, '');
        const task = /^\[( |x|X)\]\s+(.*)$/u.exec(body);
        if (task) {
          const glyph = task[1].toLowerCase() === 'x' ? '☑' : '☐';
          items.push(`<li><span class="fmail-md-task">${glyph}</span> ${renderMarkdownInline(task[2])}</li>`);
        } else {
          items.push(`<li>${renderMarkdownInline(body)}</li>`);
        }
        i += 1;
      }
      html.push(`<ul>${items.join('')}</ul>`);
      continue;
    }

    // Ordered list.
    const olStart = /^\s*(\d+)\.\s+/u.exec(line);
    if (olStart) {
      const startNum = Number.parseInt(olStart[1], 10);
      const startAttr = startNum > 1 ? ` start="${startNum}"` : '';
      const items = [];
      while (i < lines.length && /^\s*\d+\.\s+/u.test(lines[i])) {
        items.push(`<li>${renderMarkdownInline(lines[i].replace(/^\s*\d+\.\s+/u, ''))}</li>`);
        i += 1;
      }
      html.push(`<ol${startAttr}>${items.join('')}</ol>`);
      continue;
    }

    // Paragraph (join contiguous plain lines).
    const paraLines = [];
    while (
      i < lines.length
      && lines[i].trim() !== ''
      && !/^(`{3,}|~{3,}|#{1,6}\s|>\s?|\s*[-*+]\s|\s*\d+\.\s)/u.test(lines[i])
      && !(lines[i].includes('|') && i + 1 < lines.length && isMarkdownTableSeparator(lines[i + 1]))
    ) {
      paraLines.push(lines[i].trim());
      i += 1;
    }
    html.push(`<p>${paraLines.map(renderMarkdownInline).join('<br>')}</p>`);
  }

  // Final defense-in-depth sanitization through `parse5` allowlist.
  const sanitizedHtml = sanitizeDocumentPreviewHtml(html.join('\n'));
  return {
    kind: 'markdown',
    sanitizedHtml,
    truncated,
    stats: { charCount: source.length, lineCount: allLines.length },
  };
}

/**
 * Dispatch structured preview generation strictly from locally cached bytes.
 *
 * @param {{ kind: 'docx' | 'xlsx' | 'pptx' | 'csv' | 'markdown', buffer: Buffer | Uint8Array, fileName?: string, mimeType?: string, limits?: Record<string, unknown> }} input
 */
export function buildDocumentPreview({ kind, buffer, fileName = '', mimeType = '', limits = {} }) {
  if (kind === 'docx') return parseDocxPreview(buffer, limits);
  if (kind === 'xlsx') return parseXlsxPreview(buffer, limits);
  if (kind === 'pptx') return parsePptxPreview(buffer, limits);
  if (kind === 'csv') return parseDelimitedPreview(buffer, { fileName, mimeType, limits });
  if (kind === 'markdown') return parseMarkdownPreview(buffer, limits);
  throw new DocumentPreviewError('unsupported-preview-type', `unsupported preview kind: ${String(kind)}`);
}
