/**
 * `@heluo/forge-plugin-devops-workbench` 零第三方依赖 OOXML(.docx) 与长整型 JSON 纯函数底座。
 *
 * 严格约束：
 *   1. 仅使用 Node.js 内置模块（`node:buffer` / `node:zlib`），零外部依赖、零网络、零全局状态；
 *   2. 同时承担公版中性空白母版构造、`.docx` 样式指纹提取、大纲只读解析与母版像素级套壳渲染。
 */
import { Buffer } from 'node:buffer';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { ERROR_CODES, WorkbenchError } from '../../shared/errors.mjs';

const ZIP_LOCAL_SIG = 0x04034b50;
const ZIP_CD_SIG = 0x02014b50;
const ZIP_EOCD_SIG = 0x06054b50;
const DEFAULT_MAX_ZIP_OUTPUT_BYTES = 8 * 1024 * 1024;
const DEFAULT_MAX_ZIP_TOTAL_BYTES = 32 * 1024 * 1024;
const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const REL_OFFICE_STYLES = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles';
const REL_OFFICE_NUMBERING = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering';
const REL_OFFICE_SETTINGS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings';
const REL_OFFICE_FOOTER = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer';
const REL_OFFICE_DOCUMENT = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';
const REL_OFFICE_IMAGE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image';
const ALREADY_COMPRESSED_EXT_RE = /\.(?:png|jpe?g|gif|webp|zip|emf|wmf)$/iu;

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function escapeXml(raw) {
  return String(raw ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

export function decodeXmlEntities(raw) {
  return String(raw ?? '')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replace(/&#x([0-9a-fA-F]+);/gu, (_m, hex) => {
      const cp = Number.parseInt(hex, 16);
      return Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/&#(\d+);/gu, (_m, dec) => {
      const cp = Number.parseInt(dec, 10);
      return Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replaceAll('&amp;', '&');
}

export function extractParagraphPlainText(xml) {
  const parts = [];
  const re = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>/gu;
  let m;
  while ((m = re.exec(xml)) !== null) {
    parts.push(decodeXmlEntities(m[1]));
  }
  return parts.join('').replace(/\s+/gu, ' ').trim();
}

/**
 * 将 JSON 原始文本中处于值位置且位数 >= 16 的纯整数包裹为 JSON 字符串，
 * 避免 `JSON.parse()` 解析 18–22 位生产 ID（如 EKB `pageId` / `spaceId`）时超出 `MAX_SAFE_INTEGER` 丢精度。
 *
 * @param {string} rawText
 * @returns {string}
 */
export function quoteLargeJsonIntegers(rawText) {
  const src = String(rawText ?? '');
  if (src === '') return src;
  let out = '';
  let i = 0;
  let inString = false;
  let escaped = false;
  let lastSignificant = '';

  while (i < src.length) {
    const ch = src[i];
    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
        lastSignificant = '"';
      }
      i += 1;
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      i += 1;
      continue;
    }

    const canBeJsonValue = lastSignificant === ':' || lastSignificant === ',' || lastSignificant === '[';
    if (canBeJsonValue && (ch === '-' || (ch >= '0' && ch <= '9'))) {
      let end = i;
      if (src[end] === '-') end += 1;
      const digitStart = end;
      while (end < src.length && src[end] >= '0' && src[end] <= '9') {
        end += 1;
      }
      const nextChar = src[end] ?? '';
      const digitCount = end - digitStart;
      const isPureInteger = digitCount > 0 && nextChar !== '.' && nextChar !== 'e' && nextChar !== 'E';
      if (isPureInteger && digitCount >= 16) {
        const token = src.slice(i, end);
        out += `"${token}"`;
        lastSignificant = '0';
        i = end;
        continue;
      }
      out += src.slice(i, end > i ? end : i + 1);
      lastSignificant = src[(end > i ? end : i + 1) - 1];
      i = end > i ? end : i + 1;
      continue;
    }

    out += ch;
    if (!/\s/u.test(ch)) {
      lastSignificant = ch;
    }
    i += 1;
  }

  return out;
}

function isDarkHexColor(hex) {
  const clean = String(hex ?? '').replace(/^#/u, '').trim();
  if (!/^[0-9a-fA-F]{6}$/u.test(clean)) return false;
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance < 0.56;
}

function defaultRunPropertiesXml({ font = '仿宋', sz = 21, bold = false, color = '' } = {}) {
  const fontAttr = `w:ascii="${escapeXml(font)}" w:eastAsia="${escapeXml(font)}" w:hAnsi="${escapeXml(font)}" w:cs="${escapeXml(font)}"`;
  const boldXml = bold ? '<w:b/><w:bCs/>' : '';
  const colorXml = color ? `<w:color w:val="${escapeXml(color)}"/>` : '';
  return `<w:rPr><w:rFonts ${fontAttr}/>${boldXml}${colorXml}<w:sz w:val="${sz}"/><w:szCs w:val="${sz}"/></w:rPr>`;
}

function buildRichRunsXml(text, baseRPrXml = '') {
  const str = String(text ?? '');
  if (!str.includes('**')) {
    return `<w:r>${baseRPrXml || ''}<w:t xml:space="preserve">${escapeXml(str)}</w:t></w:r>`;
  }
  const runs = [];
  const boldRe = /\*\*([^*\r\n]+?)\*\*/gu;
  let lastIdx = 0;
  let m;
  while ((m = boldRe.exec(str)) !== null) {
    if (m.index > lastIdx) {
      const plain = str.slice(lastIdx, m.index);
      runs.push(`<w:r>${baseRPrXml || ''}<w:t xml:space="preserve">${escapeXml(plain)}</w:t></w:r>`);
    }
    const boldText = m[1];
    const boldRPr = baseRPrXml
      ? buildCustomRunPropsFromBase(baseRPrXml, { bold: true })
      : defaultRunPropertiesXml({ font: '仿宋', sz: 21, bold: true });
    runs.push(`<w:r>${boldRPr}<w:t xml:space="preserve">${escapeXml(boldText)}</w:t></w:r>`);
    lastIdx = m.index + m[0].length;
  }
  if (lastIdx < str.length) {
    const tail = str.slice(lastIdx);
    runs.push(`<w:r>${baseRPrXml || ''}<w:t xml:space="preserve">${escapeXml(tail)}</w:t></w:r>`);
  }
  return runs.length > 0
    ? runs.join('')
    : `<w:r>${baseRPrXml || ''}<w:t xml:space="preserve">${escapeXml(str)}</w:t></w:r>`;
}

function buildParagraphXml(text, styleId = '', { pPrXml = '', rPrXml = '', align = '', bookmarkId = null, bookmarkName = '', parseInlineBold = false } = {}) {
  const txt = String(text ?? '');
  let finalPPr = pPrXml;
  if (!finalPPr) {
    const parts = [];
    if (styleId) parts.push(`<w:pStyle w:val="${escapeXml(styleId)}"/>`);
    if (align) parts.push(`<w:jc w:val="${escapeXml(align)}"/>`);
    finalPPr = parts.length > 0 ? `<w:pPr>${parts.join('')}</w:pPr>` : '';
  }
  const runPr = rPrXml || '';
  const hasBookmark = bookmarkName && Number.isInteger(bookmarkId);
  const bmStart = hasBookmark ? `<w:bookmarkStart w:id="${bookmarkId}" w:name="${escapeXml(bookmarkName)}"/>` : '';
  const bmEnd = hasBookmark ? `<w:bookmarkEnd w:id="${bookmarkId}"/>` : '';
  const runsXml = parseInlineBold
    ? buildRichRunsXml(txt, runPr)
    : `<w:r>${runPr}<w:t xml:space="preserve">${escapeXml(txt)}</w:t></w:r>`;
  return `<w:p>${finalPPr}${bmStart}${runsXml}${bmEnd}</w:p>`;
}

function normalizeTableCellSpec(rawCell) {
  if (rawCell && typeof rawCell === 'object' && !Array.isArray(rawCell)) {
    return {
      text: String(rawCell.text ?? ''),
      colSpan: Math.max(1, Number.parseInt(rawCell.colSpan, 10) || 1),
      rowSpan: Math.max(1, Number.parseInt(rawCell.rowSpan, 10) || 1),
      fill: typeof rawCell.fill === 'string' ? rawCell.fill.replace(/^#/u, '').trim() : '',
      color: typeof rawCell.color === 'string' ? rawCell.color.replace(/^#/u, '').trim() : '',
      bold: rawCell.bold === true,
      align: typeof rawCell.align === 'string' ? rawCell.align.trim() : '',
      isContinue: rawCell.vMerge === 'continue',
    };
  }
  return {
    text: String(rawCell ?? ''),
    colSpan: 1,
    rowSpan: 1,
    fill: '',
    color: '',
    bold: false,
    align: '',
    isContinue: false,
  };
}

function buildGridCellXml({
  text = '',
  widthDxa = 1800,
  colSpan = 1,
  vMerge = '',
  fill = '',
  color = '',
  bold = false,
  align = '',
  borderColor = '000000',
  borderSz = 6,
  borderStyle = 'single',
  rPrBase = '',
} = {}) {
  const tcPrParts = [
    `<w:tcW w:w="${Math.max(300, Math.round(widthDxa))}" w:type="dxa"/>`,
  ];
  if (colSpan > 1) {
    tcPrParts.push(`<w:gridSpan w:val="${colSpan}"/>`);
  }
  if (vMerge === 'restart') {
    tcPrParts.push('<w:vMerge w:val="restart"/>');
  } else if (vMerge === 'continue') {
    tcPrParts.push('<w:vMerge/>');
  }
  const bColor = escapeXml(borderColor || '000000');
  const bSz = Math.max(2, Number(borderSz) || 4);
  const sideAttr = borderStyle === 'none'
    ? 'w:val="none" w:sz="0" w:space="0" w:color="auto"'
    : `w:val="${escapeXml(borderStyle)}" w:sz="${bSz}" w:space="0" w:color="${bColor}"`;
  tcPrParts.push(
    `<w:tcBorders>`
    + `<w:top ${sideAttr}/>`
    + `<w:left ${sideAttr}/>`
    + `<w:bottom ${sideAttr}/>`
    + `<w:right ${sideAttr}/>`
    + '</w:tcBorders>',
  );
  if (fill) {
    tcPrParts.push(`<w:shd w:val="clear" w:color="auto" w:fill="${escapeXml(fill)}"/>`);
  }
  tcPrParts.push('<w:tcMar><w:top w:w="60" w:type="dxa"/><w:left w:w="90" w:type="dxa"/><w:bottom w:w="60" w:type="dxa"/><w:right w:w="90" w:type="dxa"/></w:tcMar>');
  tcPrParts.push('<w:vAlign w:val="center"/>');

  const lines = String(text ?? '').split(/\r?\n/u);
  const effectiveColor = color || (fill && isDarkHexColor(fill) ? 'FFFFFF' : '000000');
  const effectiveRPr = rPrBase
    ? buildCustomRunPropsFromBase(rPrBase, { bold, color: effectiveColor })
    : defaultRunPropertiesXml({ font: '仿宋', sz: 21, bold, color: effectiveColor });
  const jc = align ? `<w:jc w:val="${escapeXml(align)}"/>` : '';
  const pXmls = lines.map((line) => (
    `<w:p><w:pPr><w:snapToGrid w:val="0"/><w:spacing w:before="0" w:after="0"/>${jc}</w:pPr>`
    + `<w:r>${effectiveRPr}<w:t xml:space="preserve">${escapeXml(line)}</w:t></w:r></w:p>`
  ));

  return `<w:tc><w:tcPr>${tcPrParts.join('')}</w:tcPr>${pXmls.join('')}</w:tc>`;
}

const CT_RPR_ORDER = new Map([
  'rStyle',
  'rFonts',
  'b',
  'bCs',
  'i',
  'iCs',
  'caps',
  'smallCaps',
  'strike',
  'dstrike',
  'outline',
  'shadow',
  'emboss',
  'imprint',
  'noProof',
  'snapToGrid',
  'vanish',
  'webHidden',
  'color',
  'spacing',
  'w',
  'kern',
  'position',
  'sz',
  'szCs',
  'highlight',
  'u',
  'effect',
  'bdr',
  'shd',
  'fitText',
  'vertAlign',
  'rtl',
  'cs',
  'em',
  'lang',
  'eastAsianLayout',
  'specVanish',
  'oMath',
  'rPrChange',
].map((tag, idx) => [tag, idx]));

export function buildCustomRunPropsFromBase(baseRPrXml, { bold = false, color = '' } = {}) {
  const inner = String(baseRPrXml ?? '')
    .replace(/^<w:rPr\b[^>]*>/u, '')
    .replace(/<\/w:rPr>$/u, '');
  const childRe = /<w:([A-Za-z0-9_]+)\b(?:[^"'>]|"[^"]*"|'[^']*')*\/>|<w:([A-Za-z0-9_]+)\b(?:[^"'>]|"[^"]*"|'[^']*')*>[\s\S]*?<\/w:\2>/gu;
  const items = [];
  let rFontsXml = '';
  let hasSz = false;
  let seq = 0;
  let m;
  while ((m = childRe.exec(inner)) !== null) {
    const tag = m[1] || m[2];
    const xml = m[0];
    if (tag === 'rFonts') {
      if (!rFontsXml) rFontsXml = xml;
      continue;
    }
    if (tag === 'b' || tag === 'bCs' || tag === 'color') {
      continue;
    }
    if (tag === 'sz') {
      hasSz = true;
    }
    items.push({ tag, xml, seq: seq++ });
  }

  items.push({
    tag: 'rFonts',
    xml: rFontsXml || '<w:rFonts w:ascii="仿宋" w:eastAsia="仿宋" w:hAnsi="仿宋" w:cs="仿宋"/>',
    seq: seq++,
  });
  if (bold) {
    items.push({ tag: 'b', xml: '<w:b/>', seq: seq++ });
    items.push({ tag: 'bCs', xml: '<w:bCs/>', seq: seq++ });
  }
  if (color) {
    items.push({ tag: 'color', xml: `<w:color w:val="${escapeXml(color)}"/>`, seq: seq++ });
  }
  if (!hasSz) {
    items.push({ tag: 'sz', xml: '<w:sz w:val="21"/>', seq: seq++ });
    items.push({ tag: 'szCs', xml: '<w:szCs w:val="21"/>', seq: seq++ });
  }

  const fallbackRank = (CT_RPR_ORDER.get('rPrChange') ?? 40) - 0.5;
  items.sort((a, b) => {
    const rankA = CT_RPR_ORDER.has(a.tag) ? CT_RPR_ORDER.get(a.tag) : fallbackRank;
    const rankB = CT_RPR_ORDER.has(b.tag) ? CT_RPR_ORDER.get(b.tag) : fallbackRank;
    if (rankA !== rankB) return rankA - rankB;
    return a.seq - b.seq;
  });

  // OOXML CT_RPr schema sequence 严格排序输出
  return `<w:rPr>${items.map((it) => it.xml).join('')}</w:rPr>`;
}

function computeTableColWidths(colCount, tableSpec, totalWidth = 8640) {
  if (Array.isArray(tableSpec?.colWidths) && tableSpec.colWidths.length === colCount) {
    return tableSpec.colWidths.map((w) => Math.max(500, Math.round(Number(w) || (totalWidth / colCount))));
  }
  const headers = Array.isArray(tableSpec?.headers) ? tableSpec.headers : [];
  if (headers.length === colCount && colCount > 1) {
    const weights = headers.map((h) => {
      const s = String(h ?? '').trim();
      if (/^(?:序号|是否.*)$/u.test(s)) return 0.7;
      if (/说明|规则|定义|描述|内容|控制|要求|场景|目标/u.test(s)) return 2.2;
      return 1.25;
    });
    const sum = weights.reduce((a, b) => a + b, 0);
    return weights.map((w) => Math.max(650, Math.round((w / sum) * totalWidth)));
  }
  const w = Math.max(700, Math.floor(totalWidth / Math.max(1, colCount)));
  return Array.from({ length: colCount }, () => w);
}

function buildMatrixTableXml(tableSpec, styleOpts = {}) {
  const rawMatrix = Array.isArray(tableSpec?.matrixRows) ? tableSpec.matrixRows : [];
  const colCount = Math.max(
    1,
    Number.parseInt(tableSpec?.colCount, 10)
    || rawMatrix.reduce((mx, r) => {
      if (!Array.isArray(r)) return mx;
      const rowCols = r.reduce((sum, cell) => sum + normalizeTableCellSpec(cell).colSpan, 0);
      return Math.max(mx, rowCols);
    }, 0)
    || 1,
  );
  const totalWidth = Number(styleOpts.totalWidth) || 8640;
  const colWidths = computeTableColWidths(colCount, tableSpec, totalWidth);
  const gridXml = colWidths.map((w) => `<w:gridCol w:w="${w}"/>`).join('');
  const borderColor = styleOpts.borderColor || '000000';
  const borderSz = styleOpts.borderSz || 6;
  const borders = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']
    .map((edge) => `<w:${edge} w:val="single" w:sz="${borderSz}" w:space="0" w:color="${escapeXml(borderColor)}"/>`)
    .join('');

  // 跟踪跨行占位（occupied[colIndex] = remainingRowsToSkip, spanInfo[colIndex] = { colSpan, fill, borderColor, borderSz }）
  const rowActiveSpan = Array(colCount).fill(0);
  const rowSpanMeta = Array(colCount).fill(null);

  const trXmls = [];
  for (let rIdx = 0; rIdx < rawMatrix.length; rIdx += 1) {
    const rawRow = Array.isArray(rawMatrix[rIdx]) ? rawMatrix[rIdx] : [];
    const tcXmls = [];
    let colCursor = 0;
    let cellInputIdx = 0;

    while (colCursor < colCount) {
      if (rowActiveSpan[colCursor] > 0) {
        const meta = rowSpanMeta[colCursor];
        const cSpan = meta?.colSpan ?? 1;
        const w = colWidths.slice(colCursor, colCursor + cSpan).reduce((a, b) => a + b, 0);
        tcXmls.push(buildGridCellXml({
          text: '',
          widthDxa: w,
          colSpan: cSpan,
          vMerge: 'continue',
          fill: meta?.fill || '',
          borderColor,
          borderSz,
          rPrBase: styleOpts.bodyRPr,
        }));
        for (let k = 0; k < cSpan && colCursor + k < colCount; k += 1) {
          rowActiveSpan[colCursor + k] -= 1;
        }
        colCursor += cSpan;
        continue;
      }

      if (cellInputIdx >= rawRow.length) {
        tcXmls.push(buildGridCellXml({
          text: '',
          widthDxa: colWidths[colCursor],
          borderColor,
          borderSz,
          rPrBase: styleOpts.bodyRPr,
        }));
        colCursor += 1;
        continue;
      }

      const cell = normalizeTableCellSpec(rawRow[cellInputIdx]);
      cellInputIdx += 1;
      const cSpan = Math.min(colCount - colCursor, Math.max(1, cell.colSpan));
      const w = colWidths.slice(colCursor, colCursor + cSpan).reduce((a, b) => a + b, 0);
      const isVerticalStart = !cell.isContinue && cell.rowSpan > 1;
      const vMerge = cell.isContinue ? 'continue' : (isVerticalStart ? 'restart' : '');
      if (isVerticalStart) {
        for (let k = 0; k < cSpan && colCursor + k < colCount; k += 1) {
          rowActiveSpan[colCursor + k] = cell.rowSpan - 1;
          rowSpanMeta[colCursor + k] = k === 0 ? { colSpan: cSpan, fill: cell.fill } : null;
        }
      }
      tcXmls.push(buildGridCellXml({
        text: cell.text,
        widthDxa: w,
        colSpan: cSpan,
        vMerge,
        fill: cell.fill,
        color: cell.color,
        bold: cell.bold,
        align: cell.align,
        borderColor,
        borderSz,
        rPrBase: styleOpts.bodyRPr,
      }));
      colCursor += cSpan;
    }

    const isAllHeaderRow = rawRow.length > 0 && rawRow.every((c) => normalizeTableCellSpec(c).fill);
    const trPr = isAllHeaderRow && rIdx === 0 ? '<w:trPr><w:tblHeader/></w:trPr>' : '';
    trXmls.push(`<w:tr>${trPr}${tcXmls.join('')}</w:tr>`);
  }

  return '<w:tbl>'
    + `<w:tblPr><w:tblW w:w="${totalWidth}" w:type="dxa"/><w:tblBorders>${borders}</w:tblBorders>`
    + '<w:tblCellMar><w:top w:w="40" w:type="dxa"/><w:left w:w="70" w:type="dxa"/><w:bottom w:w="40" w:type="dxa"/><w:right w:w="70" w:type="dxa"/></w:tblCellMar></w:tblPr>'
    + `<w:tblGrid>${gridXml}</w:tblGrid>`
    + trXmls.join('')
    + '</w:tbl>';
}

function buildTableXml(tblSpec, styleOpts = {}) {
  if (!tblSpec || typeof tblSpec !== 'object') return '';
  if (Array.isArray(tblSpec.matrixRows) && tblSpec.matrixRows.length > 0) {
    return buildMatrixTableXml(tblSpec, styleOpts);
  }
  const cols = Array.isArray(tblSpec.headers) ? tblSpec.headers.map((h) => String(h ?? '')) : [];
  if (cols.length === 0) return '';

  const matchedWidths = Array.isArray(styleOpts.colWidths) && styleOpts.colWidths.length === cols.length
    && !Array.isArray(tblSpec.colWidths)
    ? styleOpts.colWidths
    : null;
  const totalWidth = matchedWidths
    ? matchedWidths.reduce((a, b) => a + b, 0)
    : (Number(styleOpts.totalWidth) || 8640);
  const colWidths = matchedWidths || computeTableColWidths(cols.length, tblSpec, totalWidth);
  const tblGrid = colWidths.map((w) => `<w:gridCol w:w="${w}"/>`).join('');
  const borderColor = styleOpts.borderColor || '000000';
  const borderSz = styleOpts.borderSz || 6;
  const borders = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']
    .map((edge) => `<w:${edge} w:val="single" w:sz="${borderSz}" w:space="0" w:color="${escapeXml(borderColor)}"/>`)
    .join('');

  const headerFill = (typeof tblSpec.headerFill === 'string' && tblSpec.headerFill.trim())
    ? tblSpec.headerFill.replace(/^#/u, '').trim()
    : (styleOpts.headerFill ?? 'D8D8D8');
  const headerColor = (typeof tblSpec.headerColor === 'string' && tblSpec.headerColor.trim())
    ? tblSpec.headerColor.replace(/^#/u, '').trim()
    : (styleOpts.headerColor || (headerFill && isDarkHexColor(headerFill) ? 'FFFFFF' : '000000'));

  const dataRows = Array.isArray(tblSpec.rows) && tblSpec.rows.length > 0
    ? tblSpec.rows
    : [cols.map(() => '')];

  const headerRowXml = '<w:tr><w:trPr><w:tblHeader/></w:trPr>'
    + cols.map((h, idx) => buildGridCellXml({
      text: h,
      widthDxa: colWidths[idx],
      fill: headerFill,
      color: headerColor,
      bold: true,
      align: 'center',
      borderColor,
      borderSz,
      rPrBase: styleOpts.bodyRPr,
    })).join('')
    + '</w:tr>';

  const bodyRowsXml = dataRows.map((row) => {
    const cells = cols.map((_, idx) => {
      const rawCell = Array.isArray(row) ? row[idx] : '';
      const cell = normalizeTableCellSpec(rawCell);
      return buildGridCellXml({
        text: cell.text,
        widthDxa: colWidths[idx],
        fill: cell.fill,
        color: cell.color,
        bold: cell.bold,
        align: cell.align || (idx === 0 && cols[0] === '序号' ? 'center' : ''),
        borderColor,
        borderSz,
        rPrBase: styleOpts.bodyRPr,
      });
    });
    return `<w:tr>${cells.join('')}</w:tr>`;
  }).join('');

  return '<w:tbl>'
    + `<w:tblPr><w:tblW w:w="${totalWidth}" w:type="dxa"/><w:tblBorders>${borders}</w:tblBorders>`
    + '<w:tblCellMar><w:top w:w="40" w:type="dxa"/><w:left w:w="70" w:type="dxa"/><w:bottom w:w="40" w:type="dxa"/><w:right w:w="70" w:type="dxa"/></w:tblCellMar></w:tblPr>'
    + `<w:tblGrid>${tblGrid}</w:tblGrid>`
    + headerRowXml
    + bodyRowsXml
    + '</w:tbl>';
}

function buildKeepNextCenteredPPr(basePPrXml = '') {
  const clean = String(basePPrXml ?? '')
    .replace(/^<w:pPr\b[^>]*>/u, '')
    .replace(/<\/w:pPr>$/u, '')
    .replace(/<w:jc\b[^>]*\/>/gu, '')
    .replace(/<w:keepNext\b[^>]*\/>/gu, '');
  return `<w:pPr>${clean}<w:keepNext/><w:jc w:val="center"/></w:pPr>`;
}

/**
 * 根据富文本段落实际保留的全角缩进字符数（indentChars）生成 OOXML 原生首行缩进，
 * 做到富文本所见即所得：有几格缩进导出几格，用户删除缩进则导出零缩进。
 */
function buildIndentedBodyPPr(basePPrXml = '', indentChars = 2) {
  const n = Math.min(8, Math.max(0, Math.round(Number(indentChars) || 0)));
  if (n <= 0) return String(basePPrXml ?? '');
  const clean = String(basePPrXml ?? '')
    .replace(/^<w:pPr\b[^>]*>/u, '')
    .replace(/<\/w:pPr>$/u, '')
    .replace(/<w:ind\b[^>]*\/>/gu, '')
    .replace(/<w:ind\b[^>]*>[\s\S]*?<\/w:ind>/gu, '');
  const indXml = `<w:ind w:firstLineChars="${n * 100}" w:firstLine="${n * 210}"/>`;
  if (/<w:jc\b/u.test(clean)) {
    return `<w:pPr>${clean.replace(/(?=<w:jc\b)/u, indXml)}</w:pPr>`;
  }
  return `<w:pPr>${clean}${indXml}</w:pPr>`;
}

function allocateGridSpans(totalCols, itemCount) {
  const n = Math.max(1, itemCount);
  const base = Math.floor(totalCols / n);
  let rem = totalCols % n;
  return Array.from({ length: n }, () => {
    const extra = rem > 0 ? 1 : 0;
    if (rem > 0) rem -= 1;
    return Math.max(1, base + extra);
  });
}

function buildFlowchartXml(diagramSpec, styleOpts = {}) {
  const tx = typeof styleOpts.replaceText === 'function'
    ? styleOpts.replaceText
    : (v) => String(v ?? '');
  const rawSteps = Array.isArray(diagramSpec?.steps) && diagramSpec.steps.length > 0
    ? diagramSpec.steps
    : (Array.isArray(diagramSpec?.nodes) ? diagramSpec.nodes : []);
  const steps = rawSteps
    .map((s) => {
      if (typeof s === 'string') {
        const label = tx(s).trim();
        return label ? { label, role: '', note: '', branch: '' } : null;
      }
      if (!s || typeof s !== 'object') return null;
      const label = tx(s.label ?? s.name ?? s.title ?? '').trim();
      const role = tx(s.role ?? s.actor ?? s.lane ?? '').trim();
      const note = tx(s.note ?? s.desc ?? s.detail ?? '').trim();
      const branch = tx(s.branch ?? s.edge ?? s.condition ?? '').trim();
      return label ? { label, role, note, branch } : null;
    })
    .filter(Boolean);

  if (steps.length === 0) {
    const desc = tx(diagramSpec?.description ?? diagramSpec?.summary ?? '').trim();
    if (!desc) return '';
    steps.push({ label: desc, role: '', note: '', branch: '' });
  }

  const totalWidth = Number(styleOpts.totalWidth) || 8640;
  const hasRoles = steps.some((s) => Boolean(s.role));
  const hasNotes = steps.some((s) => Boolean(s.note));
  const leftW = hasRoles ? Math.round(totalWidth * 0.21) : (hasNotes ? Math.round(totalWidth * 0.1) : Math.round(totalWidth * 0.18));
  const rightW = hasNotes ? Math.round(totalWidth * 0.25) : Math.round(totalWidth * 0.18);
  const midW = Math.max(3000, totalWidth - leftW - rightW);
  const colWidths = [leftW, midW, rightW];
  const tblGrid = colWidths.map((w) => `<w:gridCol w:w="${w}"/>`).join('');

  const noBorders = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']
    .map((edge) => `<w:${edge} w:val="none" w:sz="0" w:space="0" w:color="auto"/>`)
    .join('');

  const rows = [];
  for (let i = 0; i < steps.length; i += 1) {
    const st = steps[i];
    const roleCell = st.role
      ? buildGridCellXml({
        text: `【${st.role}】`,
        widthDxa: leftW,
        fill: 'EAF2FB',
        color: '1F4E79',
        bold: true,
        align: 'center',
        borderColor: '9BB8DF',
        borderSz: 6,
        borderStyle: 'single',
        rPrBase: styleOpts.bodyRPr,
      })
      : buildGridCellXml({
        text: '',
        widthDxa: leftW,
        borderStyle: 'none',
        rPrBase: styleOpts.bodyRPr,
      });

    const nodeCell = buildGridCellXml({
      text: `${i + 1}. ${st.label}`,
      widthDxa: midW,
      fill: 'F4F8FF',
      color: '1F4E79',
      bold: true,
      align: 'center',
      borderColor: '2B5B9E',
      borderSz: 10,
      borderStyle: 'single',
      rPrBase: styleOpts.bodyRPr,
    });

    const noteCell = st.note
      ? buildGridCellXml({
        text: `说明：${st.note}`,
        widthDxa: rightW,
        fill: 'FFF9EB',
        color: '5C4B1B',
        bold: false,
        align: 'left',
        borderColor: 'D6B656',
        borderSz: 6,
        borderStyle: 'dashed',
        rPrBase: styleOpts.bodyRPr,
      })
      : buildGridCellXml({
        text: '',
        widthDxa: rightW,
        borderStyle: 'none',
        rPrBase: styleOpts.bodyRPr,
      });

    rows.push(`<w:tr>${roleCell}${nodeCell}${noteCell}</w:tr>`);

    if (i < steps.length - 1) {
      const arrowLabel = st.branch ? `↓ ${st.branch}` : '↓';
      const arrowLeft = buildGridCellXml({ text: '', widthDxa: leftW, borderStyle: 'none', rPrBase: styleOpts.bodyRPr });
      const arrowMid = buildGridCellXml({
        text: arrowLabel,
        widthDxa: midW,
        color: '2B5B9E',
        bold: true,
        align: 'center',
        borderStyle: 'none',
        rPrBase: styleOpts.bodyRPr,
      });
      const arrowRight = buildGridCellXml({ text: '', widthDxa: rightW, borderStyle: 'none', rPrBase: styleOpts.bodyRPr });
      rows.push(`<w:tr>${arrowLeft}${arrowMid}${arrowRight}</w:tr>`);
    }
  }

  return '<w:tbl>'
    + `<w:tblPr><w:tblW w:w="${totalWidth}" w:type="dxa"/><w:tblBorders>${noBorders}</w:tblBorders>`
    + '<w:tblCellMar><w:top w:w="40" w:type="dxa"/><w:left w:w="70" w:type="dxa"/><w:bottom w:w="40" w:type="dxa"/><w:right w:w="70" w:type="dxa"/></w:tblCellMar></w:tblPr>'
    + `<w:tblGrid>${tblGrid}</w:tblGrid>`
    + rows.join('')
    + '</w:tbl>';
}

function buildWireframeXml(diagramSpec, styleOpts = {}) {
  const tx = typeof styleOpts.replaceText === 'function'
    ? styleOpts.replaceText
    : (v) => String(v ?? '');
  const layout = diagramSpec?.layout && typeof diagramSpec.layout === 'object'
    ? diagramSpec.layout
    : diagramSpec;
  const pageTitle = tx(
    layout?.pageTitle || layout?.header || diagramSpec?.title || '界面低保真原型线框',
  ).trim();
  const matrixRows = [
    [{
      text: `● ○ ○   ${pageTitle}`,
      colSpan: 12,
      fill: 'E4EDF7',
      color: '1F4E79',
      bold: true,
      align: 'left',
    }],
  ];

  const pushStripRow = (items, { maxPerRow = 4, fill = 'F7F9FB', boldFirst = false } = {}) => {
    const clean = items.map((item) => tx(item).trim()).filter(Boolean);
    if (clean.length === 0) return;
    for (let offset = 0; offset < clean.length; offset += maxPerRow) {
      const slice = clean.slice(offset, offset + maxPerRow);
      const spans = allocateGridSpans(12, slice.length);
      matrixRows.push(slice.map((text, idx) => ({
        text,
        colSpan: spans[idx],
        fill: boldFirst && offset === 0 && idx === 0 ? 'FFFFFF' : fill,
        color: boldFirst && offset === 0 && idx === 0 ? '1F4E79' : '2C3E50',
        bold: boldFirst && offset === 0 && idx === 0,
        align: 'center',
      })));
    }
  };

  const navTabs = Array.isArray(layout?.navTabs) ? layout.navTabs : [];
  if (navTabs.length > 0) {
    pushStripRow(navTabs.map((t, i) => (i === 0 ? `[ ● ${t} ]` : `[ ${t} ]`)), {
      maxPerRow: 6,
      fill: 'F0F4F8',
      boldFirst: true,
    });
  }

  const filters = Array.isArray(layout?.filters) ? layout.filters : [];
  if (filters.length > 0) {
    pushStripRow(filters.map((f) => `${f} [ ____ ]`), { maxPerRow: 4, fill: 'F8FAFC' });
  }

  const cards = Array.isArray(layout?.cards) ? layout.cards : [];
  if (cards.length > 0) {
    const cardTexts = cards.map((c) => {
      if (typeof c === 'string') return `[卡片] ${c}`;
      if (!c || typeof c !== 'object') return '';
      const t = tx(c.title ?? c.label ?? '').trim();
      const v = tx(c.value ?? c.metric ?? '--').trim();
      return t ? `${t}\n${v}` : '';
    }).filter(Boolean);
    pushStripRow(cardTexts, { maxPerRow: 4, fill: 'FFFFFF' });
  }

  const appendTableWireframe = (colsRaw, sampleRowsRaw = []) => {
    const cols = (Array.isArray(colsRaw) ? colsRaw : []).map((c) => tx(c).trim()).filter(Boolean).slice(0, 6);
    if (cols.length === 0) return;
    const spans = allocateGridSpans(12, cols.length);
    matrixRows.push(cols.map((col, idx) => ({
      text: col,
      colSpan: spans[idx],
      fill: 'ECEFF4',
      color: '1F2937',
      bold: true,
      align: 'center',
    })));
    const rows = Array.isArray(sampleRowsRaw) && sampleRowsRaw.length > 0
      ? sampleRowsRaw.slice(0, 3)
      : [cols.map((_, idx) => (idx === 0 ? '01' : '[示例值]')), cols.map((_, idx) => (idx === 0 ? '02' : '[示例值]'))];
    for (const r of rows) {
      matrixRows.push(cols.map((_, idx) => ({
        text: Array.isArray(r) && r[idx] !== undefined ? tx(r[idx]) : '[...]',
        colSpan: spans[idx],
        fill: 'FFFFFF',
        color: '4B5563',
        align: idx === 0 ? 'center' : 'left',
      })));
    }
  };

  if (Array.isArray(layout?.tableColumns) && layout.tableColumns.length > 0) {
    appendTableWireframe(layout.tableColumns);
  }

  const blocks = Array.isArray(layout?.blocks) ? layout.blocks : [];
  for (const blk of blocks) {
    if (typeof blk === 'string') {
      const txt = tx(blk).trim();
      if (txt) {
        matrixRows.push([{ text: `[组件块] ${txt}`, colSpan: 12, fill: 'FFFFFF', align: 'left' }]);
      }
      continue;
    }
    if (!blk || typeof blk !== 'object') continue;
    const kind = String(blk.kind ?? blk.type ?? 'panel').trim().toLowerCase();
    const label = tx(blk.label ?? blk.title ?? '').trim();
    if (kind === 'table' || (Array.isArray(blk.columns) && blk.columns.length > 0)) {
      if (label) {
        matrixRows.push([{ text: `■ ${label}`, colSpan: 12, fill: 'F4F6F9', bold: true, align: 'left' }]);
      }
      appendTableWireframe(blk.columns, blk.rows);
    } else if (kind === 'form') {
      const fields = Array.isArray(blk.items) ? blk.items : (label ? [label] : []);
      for (const f of fields) {
        const fLabel = tx(f).trim();
        if (!fLabel) continue;
        matrixRows.push([
          { text: `${fLabel}：`, colSpan: 4, fill: 'F8FAFC', bold: true, align: 'right' },
          { text: '[ 录入/选择控件占位 ]', colSpan: 8, fill: 'FFFFFF', color: '6B7280', align: 'left' },
        ]);
      }
    } else if (kind === 'tabs' && Array.isArray(blk.items)) {
      pushStripRow(blk.items.map((t, i) => (i === 0 ? `[ ● ${t} ]` : `[ ${t} ]`)), {
        maxPerRow: 6,
        fill: 'F0F4F8',
        boldFirst: true,
      });
    } else if (kind === 'filters' && Array.isArray(blk.items)) {
      pushStripRow(blk.items.map((f) => `${f} [ ____ ]`), { maxPerRow: 4, fill: 'F8FAFC' });
    } else if (kind === 'kpi' && Array.isArray(blk.items)) {
      pushStripRow(blk.items, { maxPerRow: 4, fill: 'FFFFFF' });
    } else if (kind === 'actions' && Array.isArray(blk.items)) {
      const btnText = blk.items.map((a) => `[ ${tx(a).trim()} ]`).filter(Boolean).join('   ');
      if (btnText) {
        matrixRows.push([{ text: btnText, colSpan: 12, fill: 'F4F6F9', color: '1F4E79', bold: true, align: 'right' }]);
      }
    } else {
      const itemsText = Array.isArray(blk.items) && blk.items.length > 0
        ? blk.items.map((x) => `• ${tx(x).trim()}`).join('\n')
        : '';
      const combined = [label ? `■ ${label}` : '', itemsText].filter(Boolean).join('\n');
      if (combined) {
        matrixRows.push([{ text: combined, colSpan: 12, fill: 'FFFFFF', align: 'left' }]);
      }
    }
  }

  const actions = Array.isArray(layout?.actions) ? layout.actions : [];
  if (actions.length > 0) {
    const bar = actions.map((a) => `[ ${tx(a).trim()} ]`).filter(Boolean).join('   ');
    if (bar) {
      matrixRows.push([{ text: bar, colSpan: 12, fill: 'F4F6F9', color: '1F4E79', bold: true, align: 'right' }]);
    }
  }

  if (matrixRows.length === 1) {
    const desc = tx(diagramSpec?.description ?? diagramSpec?.summary ?? '').trim();
    if (!desc && !diagramSpec?.title) return '';
    matrixRows.push([{
      text: desc || '主内容区域（原型线框占位）',
      colSpan: 12,
      fill: 'FFFFFF',
      color: '4B5563',
      align: 'left',
    }]);
    matrixRows.push([{
      text: '[ 保存草稿 ]   [ 提交审核 ]   [ 返回 ]',
      colSpan: 12,
      fill: 'F4F6F9',
      color: '1F4E79',
      bold: true,
      align: 'right',
    }]);
  }

  const totalWidth = Number(styleOpts.totalWidth) || 8640;
  const unitW = Math.floor(totalWidth / 12);
  const colWidths = Array.from({ length: 12 }, (_, idx) => (idx === 11 ? totalWidth - unitW * 11 : unitW));
  return buildMatrixTableXml({
    colCount: 12,
    colWidths,
    matrixRows,
  }, {
    totalWidth,
    borderColor: '8C9BA5',
    borderSz: 6,
    bodyRPr: styleOpts.bodyRPr,
  });
}

const ARCH_LAYER_FILLS = ['DCE6F1', 'E2EFDA', 'FFF2CC', 'EDEDED'];

function normalizeArchitectureModule(mod, tx) {
  if (typeof mod === 'string') {
    const name = tx(mod).trim();
    return name ? { name, tag: '', items: [] } : null;
  }
  if (!mod || typeof mod !== 'object') return null;
  const name = tx(mod.name ?? mod.title ?? mod.label ?? '').trim();
  const tag = tx(mod.tag ?? mod.badge ?? mod.status ?? '').trim();
  const items = Array.isArray(mod.items)
    ? mod.items.map((x) => tx(x).trim()).filter(Boolean)
    : (Array.isArray(mod.children) ? mod.children.map((x) => tx(x).trim()).filter(Boolean) : []);
  if (!name && items.length === 0) return null;
  return { name: name || '功能模块', tag, items };
}

function buildArchitectureDiagramXml(diagramSpec, styleOpts = {}) {
  const tx = typeof styleOpts.replaceText === 'function'
    ? styleOpts.replaceText
    : (v) => String(v ?? '');

  const rawLayers = Array.isArray(diagramSpec?.layers) && diagramSpec.layers.length > 0
    ? diagramSpec.layers
    : (Array.isArray(diagramSpec?.groups) && diagramSpec.groups.length > 0
      ? diagramSpec.groups
      : (Array.isArray(diagramSpec?.tiers) && diagramSpec.tiers.length > 0
        ? diagramSpec.tiers
        : (Array.isArray(diagramSpec?.systems) ? diagramSpec.systems : [])));

  const normalizedLayers = [];
  for (let i = 0; i < rawLayers.length; i += 1) {
    const layer = rawLayers[i];
    if (!layer || typeof layer !== 'object') continue;
    const layerName = tx(layer.name ?? layer.title ?? layer.label ?? `分层 ${i + 1}`).trim();
    const rawMods = Array.isArray(layer.modules) && layer.modules.length > 0
      ? layer.modules
      : (Array.isArray(layer.items) ? layer.items : (Array.isArray(layer.features) ? layer.features : []));
    const modules = rawMods.map((m) => normalizeArchitectureModule(m, tx)).filter(Boolean);
    const fillCandidate = String(layer.fill ?? '').replace(/^#/u, '').trim().toUpperCase();
    const fill = /^[0-9A-F]{6}$/u.test(fillCandidate)
      ? fillCandidate
      : ARCH_LAYER_FILLS[i % ARCH_LAYER_FILLS.length];
    if (layerName || modules.length > 0) {
      normalizedLayers.push({
        name: layerName || `分层 ${i + 1}`,
        modules,
        fill,
      });
    }
  }

  if (normalizedLayers.length === 0 && Array.isArray(diagramSpec?.modules) && diagramSpec.modules.length > 0) {
    const modules = diagramSpec.modules.map((m) => normalizeArchitectureModule(m, tx)).filter(Boolean);
    if (modules.length > 0) {
      normalizedLayers.push({ name: '核心功能模块', modules, fill: ARCH_LAYER_FILLS[0] });
    }
  }

  const desc = tx(diagramSpec?.note ?? diagramSpec?.description ?? diagramSpec?.summary ?? '').trim();
  if (normalizedLayers.length === 0 && !desc) {
    return '';
  }

  const headerTitle = tx(diagramSpec?.title ?? diagramSpec?.caption ?? '功能分布图').trim() || '功能分布图';
  const matrixRows = [
    [{ text: headerTitle, colSpan: 12, fill: '1F4E79', color: 'FFFFFF', bold: true, align: 'center' }],
  ];

  if (normalizedLayers.length === 0) {
    matrixRows.push([{ text: desc, colSpan: 12, fill: 'FFFFFF', color: '374151', align: 'left' }]);
  } else {
    for (const layer of normalizedLayers) {
      const mods = layer.modules;
      if (mods.length === 0) {
        matrixRows.push([
          { text: layer.name, colSpan: 3, fill: layer.fill, color: '1F4E79', bold: true, align: 'center' },
          { text: '（本层模块待补充）', colSpan: 9, fill: 'FFFFFF', color: '6B7280', align: 'center' },
        ]);
        continue;
      }

      const perRow = mods.length > 4 && mods.length <= 6 ? 3 : 4;
      const chunks = [];
      for (let idx = 0; idx < mods.length; idx += perRow) {
        chunks.push(mods.slice(idx, idx + perRow));
      }

      for (let cIdx = 0; cIdx < chunks.length; cIdx += 1) {
        const chunk = chunks[cIdx];
        const spans = allocateGridSpans(9, chunk.length);
        const modCells = chunk.map((mod, mIdx) => {
          const headLine = mod.tag ? `[${mod.tag}] ${mod.name}` : mod.name;
          const bodyLines = mod.items.length > 0
            ? [headLine, ...mod.items.map((item) => `• ${item}`)].join('\n')
            : headLine;
          return {
            text: bodyLines,
            colSpan: spans[mIdx],
            fill: 'F8FAFC',
            color: '111827',
            bold: mod.items.length > 0,
            align: mod.items.length > 0 ? 'left' : 'center',
          };
        });

        if (cIdx === 0) {
          matrixRows.push([
            {
              text: layer.name,
              colSpan: 3,
              rowSpan: chunks.length > 1 ? chunks.length : 1,
              fill: layer.fill,
              color: '1F4E79',
              bold: true,
              align: 'center',
            },
            ...modCells,
          ]);
        } else {
          matrixRows.push(modCells);
        }
      }
    }
    if (desc) {
      matrixRows.push([{ text: `注：${desc}`, colSpan: 12, fill: 'F4F6F9', color: '4B5563', align: 'left' }]);
    }
  }

  const totalWidth = Number(styleOpts.totalWidth) || 8640;
  const unitW = Math.floor(totalWidth / 12);
  const colWidths = Array.from({ length: 12 }, (_, idx) => (idx === 11 ? totalWidth - unitW * 11 : unitW));
  return buildMatrixTableXml({
    colCount: 12,
    colWidths,
    matrixRows,
  }, {
    totalWidth,
    borderColor: '8C9BA5',
    borderSz: 6,
    bodyRPr: styleOpts.bodyRPr,
  });
}

/**
 * 将结构化 diagram 定义（flowchart / architecture / wireframe）渲染为 Word 原生可编辑 OOXML 表格图形。
 */
export function buildDiagramXml(diagramSpec, styleOpts = {}) {
  if (!diagramSpec || typeof diagramSpec !== 'object') return '';
  const type = String(diagramSpec.type ?? '').trim().toLowerCase();
  if (type === 'wireframe') {
    return buildWireframeXml(diagramSpec, styleOpts);
  }
  if (type === 'architecture' || type === 'functional-map' || type === 'layers') {
    return buildArchitectureDiagramXml(diagramSpec, styleOpts);
  }
  return buildFlowchartXml(diagramSpec, styleOpts);
}

function lastWordParagraphStart(xml, pos) {
  let cursor = pos;
  while (cursor >= 0) {
    const idx = xml.lastIndexOf('<w:p', cursor);
    if (idx < 0) return -1;
    const nextCh = xml[idx + 4];
    if (nextCh === '>' || nextCh === ' ' || nextCh === '\t' || nextCh === '\r' || nextCh === '\n') {
      return idx;
    }
    cursor = idx - 1;
  }
  return -1;
}

function buildTocHyperlinkXml(entry) {
  const anchor = escapeXml(entry.bookmarkName);
  const numPart = entry.numPrefix
    ? `<w:r><w:rPr><w:rStyle w:val="Hyperlink"/></w:rPr><w:t>${escapeXml(entry.numPrefix)}</w:t></w:r>`
      + '<w:r><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/><w:noProof/><w:sz w:val="22"/></w:rPr><w:tab/></w:r>'
    : '';
  const titlePart = `<w:r><w:rPr><w:rStyle w:val="Hyperlink"/></w:rPr><w:t xml:space="preserve">${escapeXml(entry.title)}</w:t></w:r>`;
  const pageRefPart = '<w:r><w:tab/></w:r>'
    + '<w:r><w:fldChar w:fldCharType="begin"/></w:r>'
    + `<w:r><w:instrText xml:space="preserve"> PAGEREF ${anchor} \\h </w:instrText></w:r>`
    + '<w:r><w:fldChar w:fldCharType="separate"/></w:r>'
    + '<w:r><w:t>1</w:t></w:r>'
    + '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
  return `<w:hyperlink w:anchor="${anchor}" w:history="1">${numPart}${titlePart}${pageRefPart}</w:hyperlink>`;
}

/**
 * 动态重建前缀 XML 中的 Word TOC 缓存目录，彻底清除模板自带的占位章节并关联正文书签。
 * @param {string} prefixXml
 * @param {Array<{ level: number, numPrefix: string, title: string, bookmarkName: string }>} tocEntries
 */
export function rebuildTocInPrefixXml(prefixXml, tocEntries = []) {
  const src = String(prefixXml ?? '');
  const instrMatch = /<w:instrText\b[^>]*>\s*TOC\b[\s\S]*?<\/w:instrText>/u.exec(src);
  if (!instrMatch) return src;

  const firstPStart = lastWordParagraphStart(src, instrMatch.index);
  if (firstPStart < 0) return src;

  const beginIdx = src.lastIndexOf('w:fldCharType="begin"', instrMatch.index);
  if (beginIdx < 0) return src;

  const sepRunMatch = /<w:r\b[^>]*>(?:(?!<\/w:r>)[\s\S])*?w:fldCharType="separate"[\s\S]*?<\/w:r>/u.exec(
    src.slice(instrMatch.index),
  );
  if (!sepRunMatch) return src;
  const sepEnd = instrMatch.index + sepRunMatch.index + sepRunMatch[0].length;

  // 扫描嵌套 fldChar，精确匹配闭合最外层 TOC 字段的 end（跳过内部每条 PAGEREF 自身的 begin/end）
  const fldRe = /<w:fldChar\b[^>]*\bw:fldCharType="(begin|separate|end)"[^>]*\/?>/gu;
  fldRe.lastIndex = instrMatch.index;
  let depth = 1;
  let outerEndIdx = -1;
  let fldMatch;
  while ((fldMatch = fldRe.exec(src)) !== null) {
    const kind = fldMatch[1];
    if (kind === 'begin') depth += 1;
    else if (kind === 'end') {
      depth -= 1;
      if (depth === 0) {
        outerEndIdx = fldMatch.index;
        break;
      }
    }
  }
  if (outerEndIdx < 0) return src;

  const endPStart = lastWordParagraphStart(src, outerEndIdx);
  if (endPStart <= firstPStart) return src;

  const tocRegion = src.slice(firstPStart, endPStart);
  const tocPPrByLevel = {};
  const pPrRe = /<w:pPr\b[^>]*>[\s\S]*?<\/w:pPr>/gu;
  let pPrMatch;
  while ((pPrMatch = pPrRe.exec(tocRegion)) !== null) {
    const styleHit = /<w:pStyle\b[^>]*\bw:val="TOC(\d+)"/u.exec(pPrMatch[0]);
    if (styleHit && !tocPPrByLevel[styleHit[1]]) {
      tocPPrByLevel[styleHit[1]] = pPrMatch[0].replace(/<w:sectPr\b[\s\S]*?<\/w:sectPr>/gu, '');
    }
  }

  const getTocPPr = (level) => {
    const lvl = Math.min(5, Math.max(1, Number(level) || 1));
    if (tocPPrByLevel[String(lvl)]) return tocPPrByLevel[String(lvl)];
    const indentPos = lvl * 480;
    return `<w:pPr><w:pStyle w:val="TOC${lvl}"/><w:tabs><w:tab w:val="left" w:pos="${indentPos}"/><w:tab w:val="right" w:leader="dot" w:pos="9016"/></w:tabs></w:pPr>`;
  };

  const entries = Array.isArray(tocEntries) ? tocEntries : [];
  let headPrefix = src.slice(0, sepEnd);
  if (entries.length === 0) {
    return `${headPrefix}<w:r><w:t>（正文暂无目录条目）</w:t></w:r></w:p>${src.slice(endPStart)}`;
  }

  const firstEntry = entries[0];
  if (firstEntry.level > 1 && tocPPrByLevel[String(firstEntry.level)]) {
    const firstPHead = src.slice(firstPStart, sepEnd);
    const updatedFirstHead = firstPHead.replace(
      /<w:pStyle\b[^>]*\bw:val="TOC\d+"/u,
      `<w:pStyle w:val="TOC${Math.min(5, firstEntry.level)}"`,
    );
    headPrefix = `${src.slice(0, firstPStart)}${updatedFirstHead}`;
  }

  const firstParagraphRest = `${buildTocHyperlinkXml(firstEntry)}</w:p>`;
  const restParagraphs = entries.slice(1).map((entry) => (
    `<w:p>${getTocPPr(entry.level)}${buildTocHyperlinkXml(entry)}</w:p>`
  )).join('');

  return `${headPrefix}${firstParagraphRest}${restParagraphs}${src.slice(endPStart)}`;
}

function buildNumberingXml() {
  const levels = [
    { ilvl: 0, text: '%1', ind: 432 },
    { ilvl: 1, text: '%1.%2', ind: 576 },
    { ilvl: 2, text: '%1.%2.%3', ind: 720 },
    { ilvl: 3, text: '%1.%2.%3.%4', ind: 864 },
    { ilvl: 4, text: '%1.%2.%3.%4.%5', ind: 1008 },
  ];
  const lvlXml = levels.map((l) => (
    `<w:lvl w:ilvl="${l.ilvl}">`
    + '<w:start w:val="1"/><w:numFmt w:val="decimal"/>'
    + `<w:pStyle w:val="Heading${l.ilvl + 1}"/>`
    + `<w:lvlText w:val="${l.text}"/><w:lvlJc w:val="left"/>`
    + '<w:suff w:val="space"/>'
    + `<w:pPr><w:ind w:left="${l.ind}" w:hanging="${l.ind}"/></w:pPr>`
    + '</w:lvl>'
  )).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<w:numbering xmlns:w="${W_NS}">`
    + `<w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="multilevel"/>${lvlXml}</w:abstractNum>`
    + '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>'
    + '</w:numbering>';
}

function buildRichStylesXml() {
  const fontAttr = 'w:ascii="宋体" w:eastAsia="宋体" w:hAnsi="宋体" w:cs="宋体"';
  const bodyFontAttr = 'w:ascii="仿宋" w:eastAsia="仿宋" w:hAnsi="仿宋" w:cs="仿宋"';
  const tblBorders = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']
    .map((edge) => `<w:${edge} w:val="single" w:sz="4" w:space="0" w:color="000000"/>`)
    .join('');

  let defs = `<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts ${fontAttr}/><w:sz w:val="21"/><w:szCs w:val="21"/></w:rPr></w:rPrDefault><w:pPrDefault/></w:docDefaults>`
    + '<w:style w:type="paragraph" w:default="1" w:styleId="Normal">'
    + `<w:name w:val="Normal"/><w:rPr><w:rFonts ${bodyFontAttr}/><w:sz w:val="21"/><w:szCs w:val="21"/></w:rPr></w:style>`
    + '<w:style w:type="paragraph" w:styleId="BodyText">'
    + `<w:name w:val="Body Text"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="60" w:line="276" w:lineRule="auto"/></w:pPr><w:rPr><w:rFonts ${bodyFontAttr}/><w:sz w:val="21"/><w:szCs w:val="21"/></w:rPr></w:style>`
    + '<w:style w:type="table" w:styleId="TableGrid">'
    + `<w:name w:val="Table Grid"/><w:tblPr><w:tblBorders>${tblBorders}</w:tblBorders></w:tblPr></w:style>`;

  const sizes = [32, 30, 28, 28, 28];
  for (let lvl = 1; lvl <= 5; lvl += 1) {
    const sz = sizes[lvl - 1];
    defs += `<w:style w:type="paragraph" w:styleId="Heading${lvl}">`
      + `<w:name w:val="heading ${lvl}"/>`
      + '<w:basedOn w:val="Normal"/>'
      + `<w:pPr><w:keepNext/><w:spacing w:before="140" w:after="80"/><w:outlineLvl w:val="${lvl - 1}"/></w:pPr>`
      + `<w:rPr><w:rFonts ${fontAttr}/><w:b/><w:bCs/><w:sz w:val="${sz}"/><w:szCs w:val="${sz}"/></w:rPr>`
      + '</w:style>';
  }
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="${W_NS}">${defs}</w:styles>`;
}

function buildFooterXml() {
  const rPr = defaultRunPropertiesXml({ font: '宋体', sz: 18, color: '000000' });
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<w:ftr xmlns:w="${W_NS}"><w:p><w:pPr><w:jc w:val="center"/>${rPr}</w:pPr>`
    + `<w:r>${rPr}<w:t xml:space="preserve">第 </w:t></w:r>`
    + `<w:r>${rPr}<w:fldChar w:fldCharType="begin"/></w:r><w:r>${rPr}<w:instrText> PAGE </w:instrText></w:r><w:r>${rPr}<w:fldChar w:fldCharType="separate"/></w:r><w:r>${rPr}<w:t>1</w:t></w:r><w:r>${rPr}<w:fldChar w:fldCharType="end"/></w:r>`
    + `<w:r>${rPr}<w:t xml:space="preserve"> 页 共 </w:t></w:r>`
    + `<w:r>${rPr}<w:fldChar w:fldCharType="begin"/></w:r><w:r>${rPr}<w:instrText> SECTIONPAGES </w:instrText></w:r><w:r>${rPr}<w:fldChar w:fldCharType="separate"/></w:r><w:r>${rPr}<w:t>1</w:t></w:r><w:r>${rPr}<w:fldChar w:fldCharType="end"/></w:r>`
    + `<w:r>${rPr}<w:t xml:space="preserve"> 页</w:t></w:r>`
    + '</w:p></w:ftr>';
}

function buildCoverTableXml(cover = {}, fallbackTitle = '业务需求说明书') {
  const orgText = String(cover.orgPlaceholder || fallbackTitle || 'XXXX业务').trim();
  const docTypeText = String(cover.docType || '业务需求说明书').trim();
  const rPrTop = '<w:rPr><w:rFonts w:ascii="宋体" w:eastAsia="宋体" w:hAnsi="宋体" w:cs="宋体"/><w:b/><w:bCs/><w:sz w:val="52"/><w:szCs w:val="52"/></w:rPr>';
  const rPrSub = '<w:rPr><w:rFonts w:ascii="仿宋" w:eastAsia="仿宋" w:hAnsi="仿宋" w:cs="仿宋"/><w:sz w:val="44"/><w:szCs w:val="44"/></w:rPr>';
  const borders = ['top', 'left', 'bottom', 'right']
    .map((e) => `<w:${e} w:val="single" w:sz="6" w:space="0" w:color="000000"/>`)
    .join('');
  return '<w:tbl>'
    + `<w:tblPr><w:tblW w:w="8625" w:type="dxa"/><w:tblBorders>${borders}</w:tblBorders></w:tblPr>`
    + '<w:tblGrid><w:gridCol w:w="8625"/></w:tblGrid>'
    + `<w:tr><w:tc><w:tcPr><w:tcW w:w="8625" w:type="dxa"/><w:tcBorders>${borders}</w:tcBorders><w:vAlign w:val="center"/></w:tcPr>`
    + `<w:p><w:pPr><w:jc w:val="center"/><w:spacing w:before="120" w:after="120"/></w:pPr><w:r>${rPrTop}<w:t>${escapeXml(orgText)}</w:t></w:r></w:p></w:tc></w:tr>`
    + `<w:tr><w:tc><w:tcPr><w:tcW w:w="8625" w:type="dxa"/><w:tcBorders>${borders}</w:tcBorders><w:vAlign w:val="center"/></w:tcPr>`
    + `<w:p><w:pPr><w:jc w:val="center"/><w:spacing w:before="100" w:after="100"/></w:pPr><w:r>${rPrSub}<w:t>${escapeXml(docTypeText)}</w:t></w:r></w:p></w:tc></w:tr>`
    + '</w:tbl>';
}

function buildTocBlockXml(sections = []) {
  const parts = [];
  parts.push(
    '<w:p><w:pPr><w:spacing w:before="0" w:after="120"/></w:pPr>'
    + '<w:r><w:br w:type="page"/></w:r>'
    + '<w:r><w:rPr><w:rFonts w:ascii="宋体" w:eastAsia="宋体" w:hAnsi="宋体" w:cs="宋体"/><w:b/><w:color w:val="548DD4"/><w:sz w:val="32"/><w:szCs w:val="32"/></w:rPr><w:t>目录</w:t></w:r></w:p>',
  );
  // 写入标准 TOC 字段（含初始目录条目并在 settings.xml 启用 updateFields 自动更新）
  const rPrToc = '<w:rPr><w:rFonts w:ascii="宋体" w:eastAsia="宋体" w:hAnsi="宋体" w:cs="宋体"/><w:sz w:val="21"/><w:szCs w:val="21"/></w:rPr>';
  parts.push(
    `<w:p><w:pPr><w:spacing w:after="60"/></w:pPr>`
    + '<w:r><w:fldChar w:fldCharType="begin"/></w:r>'
    + '<w:r><w:instrText xml:space="preserve"> TOC \\o "1-5" \\h \\z \\u </w:instrText></w:r>'
    + '<w:r><w:fldChar w:fldCharType="separate"/></w:r>',
  );
  for (const sec of sections) {
    const headingText = String(sec?.heading ?? '').trim();
    if (!headingText) continue;
    const lvl = Math.min(5, Math.max(1, Number(sec?.level) || 1));
    parts.push(`<w:r>${rPrToc}<w:t>${escapeXml(`${'  '.repeat(lvl - 1)}${headingText}`)}</w:t><w:br/></w:r>`);
  }
  parts.push('<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>');
  parts.push(
    '<w:p><w:pPr><w:sectPr><w:pgSz w:w="11906" w:h="16838"/>'
    + '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>'
    + '</w:sectPr></w:pPr></w:p>',
  );
  return parts.join('');
}

/**
 * 写出合法 ZIP Buffer（对文本/XML 自动采用 DEFLATE 压缩，多媒体条目保持 Store）。
 *
 * @param {Array<[string, Buffer] | { entryName: string, data: Buffer }>} entriesInput
 * @param {{ compress?: boolean }} [options]
 * @returns {Buffer}
 */
export function writeZipBuffer(entriesInput, { compress = true } = {}) {
  const entries = (Array.isArray(entriesInput) ? entriesInput : []).map((item) => (
    Array.isArray(item)
      ? { entryName: String(item[0]), data: Buffer.isBuffer(item[1]) ? item[1] : Buffer.from(item[1] ?? '') }
      : { entryName: String(item.entryName), data: Buffer.isBuffer(item.data) ? item.data : Buffer.from(item.data ?? '') }
  ));

  const localParts = [];
  const cdParts = [];
  let offset = 0;

  for (const { entryName, data } of entries) {
    const nameBuf = Buffer.from(entryName, 'utf8');
    const sum = crc32(data);
    let method = 0;
    let payload = data;

    if (compress && !ALREADY_COMPRESSED_EXT_RE.test(entryName) && data.length >= 64) {
      const deflated = deflateRawSync(data);
      if (deflated.length < data.length) {
        method = 8;
        payload = deflated;
      }
    }

    const localHdr = Buffer.alloc(30);
    localHdr.writeUInt32LE(ZIP_LOCAL_SIG, 0);
    localHdr.writeUInt16LE(20, 4);
    localHdr.writeUInt16LE(0x0800, 6);
    localHdr.writeUInt16LE(method, 8);
    localHdr.writeUInt16LE(0, 10);
    localHdr.writeUInt16LE(0, 12);
    localHdr.writeUInt32LE(sum, 14);
    localHdr.writeUInt32LE(payload.length, 18);
    localHdr.writeUInt32LE(data.length, 22);
    localHdr.writeUInt16LE(nameBuf.length, 26);
    localHdr.writeUInt16LE(0, 28);
    localParts.push(localHdr, nameBuf, payload);

    const cdHdr = Buffer.alloc(46);
    cdHdr.writeUInt32LE(ZIP_CD_SIG, 0);
    cdHdr.writeUInt16LE(20, 4);
    cdHdr.writeUInt16LE(20, 6);
    cdHdr.writeUInt16LE(0x0800, 8);
    cdHdr.writeUInt16LE(method, 10);
    cdHdr.writeUInt16LE(0, 12);
    cdHdr.writeUInt16LE(0, 14);
    cdHdr.writeUInt32LE(sum, 16);
    cdHdr.writeUInt32LE(payload.length, 20);
    cdHdr.writeUInt32LE(data.length, 24);
    cdHdr.writeUInt16LE(nameBuf.length, 28);
    cdHdr.writeUInt16LE(0, 30);
    cdHdr.writeUInt16LE(0, 32);
    cdHdr.writeUInt16LE(0, 34);
    cdHdr.writeUInt16LE(0, 36);
    cdHdr.writeUInt32LE(0, 38);
    cdHdr.writeUInt32LE(offset, 42);
    cdParts.push(cdHdr, nameBuf);

    offset += localHdr.length + nameBuf.length + payload.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(ZIP_EOCD_SIG, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

/**
 * 构建合法 `.docx` 二进制 Buffer，兼顾极简结构与专业公版母版（封面、版本修订表、目录、多级编号、页脚与标准配色表）。
 *
 * @param {object} [options]
 * @returns {Buffer}
 */
export function buildMinimalDocxBuffer({
  title = '需求文档模板',
  cover = null,
  revisionTable = null,
  toc = false,
  headings = [],
  paragraphs = [],
  sections = [],
} = {}) {
  const isRichSpec = Boolean(cover || revisionTable || toc);
  const contentTypeOverrides = [
    '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>',
    '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>',
  ];
  const docRels = [
    `<Relationship Id="rId1" Type="${REL_OFFICE_STYLES}" Target="styles.xml"/>`,
  ];
  const extraEntries = [];

  if (isRichSpec) {
    contentTypeOverrides.push(
      '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>',
      '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>',
      '<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>',
    );
    docRels.push(
      `<Relationship Id="rId2" Type="${REL_OFFICE_NUMBERING}" Target="numbering.xml"/>`,
      `<Relationship Id="rId3" Type="${REL_OFFICE_SETTINGS}" Target="settings.xml"/>`,
      `<Relationship Id="rId4" Type="${REL_OFFICE_FOOTER}" Target="footer1.xml"/>`,
    );
    extraEntries.push(
      ['word/numbering.xml', Buffer.from(buildNumberingXml(), 'utf8')],
      ['word/settings.xml', Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:settings xmlns:w="${W_NS}"><w:updateFields w:val="true"/></w:settings>`, 'utf8')],
      ['word/footer1.xml', Buffer.from(buildFooterXml(), 'utf8')],
    );
  }

  const contentTypesXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-officedocument.relationships+xml"/>'
    + '<Default Extension="xml" ContentType="application/xml"/>'
    + contentTypeOverrides.join('')
    + '</Types>';

  const relsXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + `<Relationship Id="rId1" Type="${REL_OFFICE_DOCUMENT}" Target="word/document.xml"/>`
    + '</Relationships>';

  const docRelsXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + docRels.join('')
    + '</Relationships>';

  const stylesXml = isRichSpec
    ? buildRichStylesXml()
    : (() => {
      const tblBorders = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']
        .map((edge) => `<w:${edge} w:val="single" w:sz="4" w:space="0" w:color="D0D7DE"/>`)
        .join('');
      let styleDefs = '<w:style w:type="paragraph" w:default="1" w:styleId="Normal">'
        + '<w:name w:val="Normal"/><w:rPr><w:sz w:val="21"/></w:rPr></w:style>'
        + '<w:style w:type="table" w:styleId="TableGrid">'
        + '<w:name w:val="Table Grid"/>'
        + `<w:tblPr><w:tblBorders>${tblBorders}</w:tblBorders></w:tblPr></w:style>`;
      for (let lvl = 1; lvl <= 5; lvl += 1) {
        const sz = Math.max(20, 36 - (lvl - 1) * 4);
        styleDefs += `<w:style w:type="paragraph" w:styleId="Heading${lvl}">`
          + `<w:name w:val="heading ${lvl}"/><w:basedOn w:val="Normal"/>`
          + `<w:pPr><w:outlineLvl w:val="${lvl - 1}"/></w:pPr>`
          + `<w:rPr><w:b/><w:sz w:val="${sz}"/></w:rPr></w:style>`;
      }
      return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="${W_NS}">${styleDefs}</w:styles>`;
    })();

  const bodyParts = [];
  if (isRichSpec) {
    if (cover) {
      bodyParts.push(buildParagraphXml(''));
      bodyParts.push(buildCoverTableXml(cover, title));
      bodyParts.push(buildParagraphXml(''));
    }
    if (revisionTable) {
      bodyParts.push(buildParagraphXml('版本修订历史', 'BodyText', {
        rPrXml: defaultRunPropertiesXml({ font: '仿宋', sz: 21, bold: true, color: '000000' }),
      }));
      const emptyCount = Math.max(1, Number.parseInt(revisionTable.emptyRows, 10) || 3);
      const revRows = Array.from({ length: emptyCount }, () => (revisionTable.headers || []).map(() => ''));
      bodyParts.push(buildTableXml({
        headers: revisionTable.headers || ['日期', '版本', '章节', '修订内容', '修订人', '审核人'],
        headerFill: revisionTable.headerFill || '548DD4',
        headerColor: revisionTable.headerColor || 'FFFFFF',
        rows: revRows,
      }));
    }
    if (toc) {
      bodyParts.push(buildTocBlockXml(sections));
    }
  } else if (title) {
    bodyParts.push(buildParagraphXml(title));
  }

  const bodyRPr = isRichSpec ? defaultRunPropertiesXml({ font: '仿宋', sz: 21, color: '000000' }) : '';
  if (Array.isArray(sections) && sections.length > 0) {
    for (const sec of sections) {
      const headingText = String(sec?.heading ?? '').trim();
      if (headingText) {
        const lvl = Math.min(5, Math.max(1, Number(sec?.level) || 1));
        if (isRichSpec) {
          bodyParts.push(buildParagraphXml(headingText, `Heading${lvl}`, {
            pPrXml: `<w:pPr><w:pStyle w:val="Heading${lvl}"/><w:numPr><w:ilvl w:val="${lvl - 1}"/><w:numId w:val="1"/></w:numPr><w:snapToGrid w:val="0"/></w:pPr>`,
          }));
        } else {
          bodyParts.push(buildParagraphXml(headingText, `Heading${lvl}`));
        }
      }
      if (Array.isArray(sec?.paragraphs)) {
        for (const p of sec.paragraphs) {
          const txt = String(p ?? '').trim();
          if (txt) {
            bodyParts.push(buildParagraphXml(txt, isRichSpec ? 'BodyText' : '', { rPrXml: bodyRPr }));
          }
        }
      }
      if (Array.isArray(sec?.tables)) {
        for (const tbl of sec.tables) {
          if (tbl?.caption) {
            bodyParts.push(buildParagraphXml(tbl.caption, isRichSpec ? 'BodyText' : '', { rPrXml: bodyRPr }));
          }
          const xml = buildTableXml(tbl, { bodyRPr });
          if (xml) bodyParts.push(xml);
        }
      }
    }
  } else {
    for (const h of headings) {
      const lvl = Math.min(5, Math.max(1, Number(h?.level) || 1));
      const txt = String(h?.text ?? '').trim();
      if (!txt) continue;
      bodyParts.push(buildParagraphXml(txt, `Heading${lvl}`));
    }
  }

  for (const p of paragraphs) {
    const txt = String(p ?? '').trim();
    if (!txt) continue;
    bodyParts.push(buildParagraphXml(txt, isRichSpec ? 'BodyText' : '', { rPrXml: bodyRPr }));
  }

  const finalSectPr = isRichSpec
    ? '<w:sectPr><w:footerReference w:type="default" r:id="rId4"/><w:type w:val="nextPage"/>'
      + '<w:pgSz w:w="11906" w:h="16838"/>'
      + '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>'
      + '<w:pgNumType w:start="1"/><w:docGrid w:linePitch="360"/></w:sectPr>'
    : '<w:sectPr/>';

  const rAttr = isRichSpec ? ' xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"' : '';
  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<w:document xmlns:w="${W_NS}"${rAttr}><w:body>${bodyParts.join('')}${finalSectPr}</w:body></w:document>`;

  const entries = [
    ['[Content_Types].xml', Buffer.from(contentTypesXml, 'utf8')],
    ['_rels/.rels', Buffer.from(relsXml, 'utf8')],
    ['word/_rels/document.xml.rels', Buffer.from(docRelsXml, 'utf8')],
    ['word/styles.xml', Buffer.from(stylesXml, 'utf8')],
    ...extraEntries,
    ['word/document.xml', Buffer.from(documentXml, 'utf8')],
  ];

  return writeZipBuffer(entries, { compress: isRichSpec });
}

function findZipEocdOffset(buf) {
  const minOffset = Math.max(0, buf.length - (22 + 0xffff));
  for (let pos = buf.length - 22; pos >= minOffset; pos -= 1) {
    if (buf.readUInt32LE(pos) === ZIP_EOCD_SIG) {
      return pos;
    }
  }
  return -1;
}

function readZipCentralDirectory(zipBuffer) {
  const buf = Buffer.isBuffer(zipBuffer) ? zipBuffer : Buffer.from(zipBuffer ?? '');
  if (buf.length < 22 || buf.readUInt32LE(0) !== ZIP_LOCAL_SIG) {
    throw new WorkbenchError(ERROR_CODES.UPSTREAM_SCHEMA_DRIFT, '无效的 DOCX/ZIP 文件头');
  }
  const eocdOffset = findZipEocdOffset(buf);
  if (eocdOffset < 0) {
    throw new WorkbenchError(ERROR_CODES.UPSTREAM_SCHEMA_DRIFT, '损坏的 ZIP 目录索引（缺少 EOCD）');
  }

  const entryCount = buf.readUInt16LE(eocdOffset + 10);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);
  const cdSize = buf.readUInt32LE(eocdOffset + 12);
  if (cdOffset + cdSize > buf.length) {
    throw new WorkbenchError(ERROR_CODES.UPSTREAM_SCHEMA_DRIFT, '损坏的 ZIP Central Directory 偏移');
  }

  const entries = [];
  let cursor = cdOffset;
  for (let idx = 0; idx < entryCount; idx += 1) {
    if (cursor + 46 > buf.length || buf.readUInt32LE(cursor) !== ZIP_CD_SIG) {
      throw new WorkbenchError(ERROR_CODES.UPSTREAM_SCHEMA_DRIFT, '损坏的 ZIP Central Directory 条目');
    }
    const method = buf.readUInt16LE(cursor + 10);
    const compressedSize = buf.readUInt32LE(cursor + 20);
    const uncompressedSize = buf.readUInt32LE(cursor + 24);
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const localHeaderOffset = buf.readUInt32LE(cursor + 42);
    const nameStart = cursor + 46;
    if (nameStart + nameLen + extraLen + commentLen > buf.length) {
      throw new WorkbenchError(ERROR_CODES.UPSTREAM_SCHEMA_DRIFT, '损坏的 ZIP Central Directory 条目长度');
    }
    const entryName = buf.subarray(nameStart, nameStart + nameLen).toString('utf8');
    cursor = nameStart + nameLen + extraLen + commentLen;
    entries.push({
      entryName,
      method,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });
  }

  return { buf, entries };
}

function inflateZipEntryRecord(buf, item, maxOutputBytes) {
  if (item.uncompressedSize > maxOutputBytes) {
    throw new WorkbenchError(ERROR_CODES.PAYLOAD_TOO_LARGE, `DOCX 内部条目 ${item.entryName} 解压体积超出上限`);
  }
  if (item.localHeaderOffset + 30 > buf.length || buf.readUInt32LE(item.localHeaderOffset) !== ZIP_LOCAL_SIG) {
    throw new WorkbenchError(ERROR_CODES.UPSTREAM_SCHEMA_DRIFT, `DOCX 内部条目 ${item.entryName} 本地头损坏`);
  }
  const localNameLen = buf.readUInt16LE(item.localHeaderOffset + 26);
  const localExtraLen = buf.readUInt16LE(item.localHeaderOffset + 28);
  const dataStart = item.localHeaderOffset + 30 + localNameLen + localExtraLen;
  const dataEnd = dataStart + item.compressedSize;
  if (dataEnd > buf.length) {
    throw new WorkbenchError(ERROR_CODES.UPSTREAM_SCHEMA_DRIFT, `DOCX 内部条目 ${item.entryName} 数据越界`);
  }
  const rawSlice = buf.subarray(dataStart, dataEnd);
  if (item.method === 0) {
    if (rawSlice.length > maxOutputBytes) {
      throw new WorkbenchError(ERROR_CODES.PAYLOAD_TOO_LARGE, `DOCX 内部条目 ${item.entryName} 超出安全上限`);
    }
    return Buffer.from(rawSlice);
  }
  if (item.method === 8) {
    try {
      return inflateRawSync(rawSlice, { maxOutputLength: maxOutputBytes });
    } catch (err) {
      if (err?.code === 'ERR_BUFFER_TOO_LARGE' || /output length/iu.test(String(err?.message ?? ''))) {
        throw new WorkbenchError(ERROR_CODES.PAYLOAD_TOO_LARGE, `DOCX 内部条目 ${item.entryName} 解压超出安全上限`, {
          cause: err,
        });
      }
      throw new WorkbenchError(ERROR_CODES.UPSTREAM_SCHEMA_DRIFT, `DOCX 内部条目 ${item.entryName} 解压失败`, { cause: err });
    }
  }
  throw new WorkbenchError(ERROR_CODES.UPSTREAM_SCHEMA_DRIFT, `不支持的 DOCX 压缩方式: ${item.method}`);
}

/**
 * 列出 `.docx`（ZIP 容器）中的全部内部条目名，并校验 ZIP 目录索引完整性。
 *
 * @param {Buffer} zipBuffer
 * @returns {string[]}
 */
export function listZipEntries(zipBuffer) {
  const { entries } = readZipCentralDirectory(zipBuffer);
  return entries.map((e) => e.entryName);
}

/**
 * 从 `.docx`（ZIP 容器）安全提取全部条目（含 XML、主题、字体、页眉页脚与图片等），防 Zip Bomb。
 *
 * @param {Buffer} zipBuffer
 * @param {{ maxOutputBytes?: number, maxTotalBytes?: number }} [options]
 * @returns {Array<{ entryName: string, data: Buffer, method: number }>}
 */
export function readAllZipEntries(zipBuffer, {
  maxOutputBytes = DEFAULT_MAX_ZIP_OUTPUT_BYTES,
  maxTotalBytes = DEFAULT_MAX_ZIP_TOTAL_BYTES,
} = {}) {
  const { buf, entries } = readZipCentralDirectory(zipBuffer);
  const out = [];
  let totalBytes = 0;
  for (const item of entries) {
    if (item.entryName.endsWith('/')) continue;
    const data = inflateZipEntryRecord(buf, item, maxOutputBytes);
    totalBytes += data.length;
    if (totalBytes > maxTotalBytes) {
      throw new WorkbenchError(ERROR_CODES.PAYLOAD_TOO_LARGE, 'DOCX 解压总体积超出安全上限');
    }
    out.push({ entryName: item.entryName, data, method: item.method });
  }
  return out;
}

/**
 * 从 `.docx`（ZIP 容器）安全提取指定条目内容（支持 Store/Deflate，防 Zip Bomb）。
 *
 * @param {Buffer} zipBuffer
 * @param {string} targetName
 * @param {{ maxOutputBytes?: number }} [options]
 * @returns {Buffer | null}
 */
export function extractZipEntry(zipBuffer, targetName, { maxOutputBytes = DEFAULT_MAX_ZIP_OUTPUT_BYTES } = {}) {
  const { buf, entries } = readZipCentralDirectory(zipBuffer);
  for (const item of entries) {
    if (item.entryName !== targetName) continue;
    return inflateZipEntryRecord(buf, item, maxOutputBytes);
  }
  return null;
}

export function parseStyleHeadingLevels(stylesXml) {
  const map = new Map();
  if (!stylesXml) return map;
  const styleBlockRe = /<w:style\b([^>]*)>([\s\S]*?)<\/w:style>/gu;
  let m;
  while ((m = styleBlockRe.exec(stylesXml)) !== null) {
    const attrs = m[1];
    const body = m[2];
    const idMatch = /\bw:styleId="([^"]+)"/u.exec(attrs);
    if (!idMatch) continue;
    const styleId = idMatch[1];

    const outlineMatch = /<w:outlineLvl\b[^>]*\bw:val="(\d+)"/u.exec(body);
    if (outlineMatch) {
      const lvl = Number(outlineMatch[1]) + 1;
      if (lvl >= 1 && lvl <= 6) {
        map.set(styleId, lvl);
        continue;
      }
    }

    const nameMatch = /<w:name\b[^>]*\bw:val="([^"]+)"/u.exec(body);
    const styleName = nameMatch?.[1] ?? '';
    const headingNameMatch = /^(?:heading|标题)\s*(\d+)$/iu.exec(styleName.trim());
    if (headingNameMatch) {
      const lvl = Number(headingNameMatch[1]);
      if (lvl >= 1 && lvl <= 6) map.set(styleId, lvl);
    }
  }
  return map;
}

export function detectHeadingLevel(styleId, pPrXml, styleLevelMap) {
  if (styleId && styleLevelMap.has(styleId)) {
    return styleLevelMap.get(styleId);
  }
  const byStyleId = /^(?:heading|标题)\s*([1-6])$/iu.exec(String(styleId ?? '').trim());
  if (byStyleId) return Number(byStyleId[1]);

  if (pPrXml) {
    const directOutline = /<w:outlineLvl\b[^>]*\bw:val="(\d+)"/u.exec(pPrXml);
    if (directOutline) {
      const lvl = Number(directOutline[1]) + 1;
      if (lvl >= 1 && lvl <= 6) return lvl;
    }
  }
  return 0;
}

export function buildOutlineTree(headings) {
  const roots = [];
  const stack = [];
  for (const h of headings) {
    const node = {
      level: h.level,
      title: h.text,
      children: [],
    };
    while (stack.length > 0 && stack[stack.length - 1].level >= node.level) {
      stack.pop();
    }
    if (stack.length === 0) {
      roots.push(node);
    } else {
      stack[stack.length - 1].children.push(node);
    }
    stack.push(node);
  }
  return roots;
}

/**
 * 解析 `.docx` 二进制流中的标准 `Heading1~5` 章节大纲树及纯文本正文。
 *
 * @param {Buffer} docxBuffer
 * @param {{ maxOutputBytes?: number }} [options]
 */
export function parseDocxOutlineAndText(docxBuffer, { maxOutputBytes = DEFAULT_MAX_ZIP_OUTPUT_BYTES } = {}) {
  const docXmlBuf = extractZipEntry(docxBuffer, 'word/document.xml', { maxOutputBytes });
  if (!docXmlBuf) {
    throw new WorkbenchError(ERROR_CODES.UPSTREAM_SCHEMA_DRIFT, 'DOCX 缺少必需部件 word/document.xml');
  }
  const stylesBuf = extractZipEntry(docxBuffer, 'word/styles.xml', { maxOutputBytes });
  const styleLevelMap = parseStyleHeadingLevels(stylesBuf ? stylesBuf.toString('utf8') : '');
  const documentXml = docXmlBuf.toString('utf8');

  const headings = [];
  const lines = [];
  let paragraphCount = 0;

  const pRe = /<w:p\b[^>]*>([\s\S]*?)<\/w:p>/gu;
  let pm;
  while ((pm = pRe.exec(documentXml)) !== null) {
    paragraphCount += 1;
    const inner = pm[1];
    const pPrMatch = /<w:pPr\b[^>]*>([\s\S]*?)<\/w:pPr>/u.exec(inner);
    const pPrXml = pPrMatch?.[1] ?? '';
    const styleMatch = /<w:pStyle\b[^>]*\bw:val="([^"]+)"/u.exec(pPrXml);
    const styleId = styleMatch?.[1] ?? '';

    const text = extractParagraphPlainText(inner);
    if (!text) continue;

    lines.push(text);
    const level = detectHeadingLevel(styleId, pPrXml, styleLevelMap);
    if (level >= 1 && level <= 5) {
      headings.push({
        index: headings.length,
        level,
        styleId,
        text,
      });
    }
  }

  const tableCount = (documentXml.match(/<w:tbl\b/gu) ?? []).length;

  return {
    headingCount: headings.length,
    paragraphCount,
    tableCount,
    headings,
    outlineTree: buildOutlineTree(headings),
    plainText: lines.join('\n'),
  };
}

/**
 * 顶层 `<w:body>` 子节点深度扫描器：严丝合缝切出 `<w:p>` / `<w:tbl>` / `<w:sdt>` / `<w:sectPr>`，
 * 避免目录分节 `<w:p><w:pPr><w:sectPr>...</w:sectPr></w:pPr></w:p>` 与嵌套表格产生截断错乱。
 *
 * @param {string} bodyInnerXml
 * @returns {Array<{ tag: string, xml: string }>}
 */
export function splitBodyTopLevelNodes(bodyInnerXml) {
  const nodes = [];
  let pos = 0;
  const len = bodyInnerXml.length;

  while (pos < len) {
    const lt = bodyInnerXml.indexOf('<', pos);
    if (lt < 0) break;
    if (bodyInnerXml.startsWith('<!--', lt)) {
      const commentEnd = bodyInnerXml.indexOf('-->', lt + 4);
      pos = commentEnd < 0 ? len : commentEnd + 3;
      continue;
    }
    const startMatch = /^<([A-Za-z0-9_:-]+)(?=[\s>/])/u.exec(bodyInnerXml.slice(lt));
    if (!startMatch) {
      pos = lt + 1;
      continue;
    }
    const fullTag = startMatch[1];
    const gt = bodyInnerXml.indexOf('>', lt);
    if (gt < 0) break;
    if (bodyInnerXml[gt - 1] === '/') {
      nodes.push({ tag: fullTag, xml: bodyInnerXml.slice(lt, gt + 1) });
      pos = gt + 1;
      continue;
    }

    const escapedTag = fullTag.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
    const tagRe = new RegExp(`<(\\/)?${escapedTag}(?=[\\s>/])[^>]*?(\\/)?>`, 'gu');
    tagRe.lastIndex = lt;
    let depth = 0;
    let endPos = -1;
    let m;
    while ((m = tagRe.exec(bodyInnerXml)) !== null) {
      if (m[1]) {
        depth -= 1;
        if (depth === 0) {
          endPos = tagRe.lastIndex;
          break;
        }
      } else if (m[2]) {
        if (depth === 0) {
          endPos = tagRe.lastIndex;
          break;
        }
      } else {
        depth += 1;
      }
    }
    if (endPos < 0) {
      nodes.push({ tag: fullTag, xml: bodyInnerXml.slice(lt) });
      break;
    }
    nodes.push({ tag: fullTag, xml: bodyInnerXml.slice(lt, endPos) });
    pos = endPos;
  }
  return nodes;
}

function findBodySliceBounds(nodes, styleLevelMap) {
  let firstBodyHeadingIdx = -1;
  let lastSectPrIdx = -1;
  for (let i = 0; i < nodes.length; i += 1) {
    const n = nodes[i];
    if (n.tag === 'w:sectPr') {
      lastSectPrIdx = i;
      continue;
    }
    if (firstBodyHeadingIdx < 0 && n.tag === 'w:p') {
      const pPr = /<w:pPr\b[^>]*>([\s\S]*?)<\/w:pPr>/u.exec(n.xml)?.[1] ?? '';
      const styleId = /<w:pStyle\b[^>]*\bw:val="([^"]+)"/u.exec(pPr)?.[1] ?? '';
      if (/^TOC/iu.test(styleId) || /TOC\s|\\o\s/u.test(n.xml)) continue;
      const lvl = detectHeadingLevel(styleId, pPr, styleLevelMap);
      if (lvl >= 1 && lvl <= 5) {
        firstBodyHeadingIdx = i;
      }
    }
  }
  return { firstBodyHeadingIdx, lastSectPrIdx };
}

function sanitizeBodyPPrAndRPr(pXml) {
  const pPrRaw = /<w:pPr\b[^>]*>[\s\S]*?<\/w:pPr>/u.exec(pXml)?.[0] ?? '';
  let bodyPPr = '<w:pPr><w:pStyle w:val="BodyText"/><w:spacing w:before="0" w:after="60" w:line="276" w:lineRule="auto"/></w:pPr>';
  if (pPrRaw) {
    const styleId = /<w:pStyle\b[^>]*\bw:val="([^"]+)"/u.exec(pPrRaw)?.[1] || 'BodyText';
    const numPr = /<w:numPr\b[^>]*>[\s\S]*?<\/w:numPr>/u.exec(pPrRaw)?.[0] || '';
    bodyPPr = `<w:pPr><w:pStyle w:val="${escapeXml(styleId)}"/>${numPr}<w:snapToGrid w:val="0"/><w:spacing w:before="0" w:after="60" w:line="276" w:lineRule="auto"/></w:pPr>`;
  }

  let bodyRPr = defaultRunPropertiesXml({ font: '仿宋', sz: 21, color: '000000' });
  const rPrRaw = /<w:rPr\b[^>]*>[\s\S]*?<\/w:rPr>/u.exec(pXml)?.[0] ?? '';
  if (rPrRaw) {
    const fonts = /<w:rFonts\b[^>]*\/>/u.exec(rPrRaw)?.[0] || '<w:rFonts w:ascii="仿宋" w:eastAsia="仿宋" w:hAnsi="仿宋" w:cs="仿宋"/>';
    const sz = /<w:sz\b[^>]*\bw:val="(\d+)"/u.exec(rPrRaw)?.[1] || '21';
    bodyRPr = `<w:rPr>${fonts}<w:color w:val="000000"/><w:sz w:val="${sz}"/><w:szCs w:val="${sz}"/></w:rPr>`;
  }
  return { bodyPPr, bodyRPr };
}

function extractTableStyleSignature(tblXml) {
  const rows = [...tblXml.matchAll(/<w:tr\b[\s\S]*?<\/w:tr>/gu)].map((rm) => rm[0]);
  if (rows.length === 0) return null;
  const gridCols = [...(tblXml.match(/<w:gridCol\b[^>]*\bw:w="(\d+)"/gu) || [])]
    .map((g) => Number(/w:w="(\d+)"/u.exec(g)?.[1] || 0))
    .filter((w) => w > 0);
  const firstRowCells = [...rows[0].matchAll(/<w:tc\b[\s\S]*?<\/w:tc>/gu)].map((c) => c[0]);
  let headerRowIdx = 0;
  let headerCells = firstRowCells;
  // 若首行为通栏标题，取第 2 行作为列头签名
  if (rows.length > 1 && firstRowCells.length === 1 && rows[1].includes('<w:shd')) {
    headerRowIdx = 1;
    headerCells = [...rows[1].matchAll(/<w:tc\b[\s\S]*?<\/w:tc>/gu)].map((c) => c[0]);
  }
  const keyHeaders = headerCells.map((c) => extractParagraphPlainText(c)).filter(Boolean);
  let headerFill = '';
  for (const hc of headerCells) {
    const f = /<w:shd\b[^>]*\bw:fill="([^"]+)"/u.exec(hc)?.[1];
    if (f && !/^auto$/iu.test(f)) {
      headerFill = f.replace(/^#/u, '').trim();
      break;
    }
  }
  let headerColor = '';
  for (const hc of headerCells) {
    const c = /<w:color\b[^>]*\bw:val="([^"]+)"/u.exec(hc)?.[1];
    if (c && !/^auto$/iu.test(c)) {
      headerColor = c.replace(/^#/u, '').trim();
      break;
    }
  }
  const borderColor = /<w:(?:top|left)\b[^>]*\bw:color="([^"]+)"/u.exec(tblXml)?.[1] || '000000';
  return {
    headerRowIdx,
    keyHeaders,
    headerFill,
    headerColor: headerColor || (headerFill && isDarkHexColor(headerFill) ? 'FFFFFF' : '000000'),
    borderColor: /^auto$/iu.test(borderColor) ? '000000' : borderColor,
    colCount: headerCells.length,
    colWidths: gridCols.length > 0 ? gridCols : undefined,
  };
}

/**
 * 一次性从 `.docx` 模板母版提取结构化样式指纹（标题 `<w:pPr>` 与自动编号、正文样式、表格底纹与边框）。
 *
 * @param {Buffer} docxBuffer
 * @param {{ maxOutputBytes?: number }} [options]
 */
export function extractTemplateStyleProfile(docxBuffer, { maxOutputBytes = DEFAULT_MAX_ZIP_OUTPUT_BYTES } = {}) {
  const docXmlBuf = extractZipEntry(docxBuffer, 'word/document.xml', { maxOutputBytes });
  if (!docXmlBuf) {
    throw new WorkbenchError(ERROR_CODES.UPSTREAM_SCHEMA_DRIFT, 'DOCX 缺少必需部件 word/document.xml');
  }
  const stylesBuf = extractZipEntry(docxBuffer, 'word/styles.xml', { maxOutputBytes });
  const stylesXml = stylesBuf ? stylesBuf.toString('utf8') : '';
  const styleLevelMap = parseStyleHeadingLevels(stylesXml);
  const documentXml = docXmlBuf.toString('utf8');
  const bodyInner = /<w:body>([\s\S]*)<\/w:body>/u.exec(documentXml)?.[1] ?? '';
  const nodes = splitBodyTopLevelNodes(bodyInner);
  const { firstBodyHeadingIdx, lastSectPrIdx } = findBodySliceBounds(nodes, styleLevelMap);

  const headingPPrByLevel = {};
  const styleIdByLevel = {};
  for (const [styleId, lvl] of styleLevelMap.entries()) {
    if (lvl >= 1 && lvl <= 5 && !styleIdByLevel[lvl]) {
      styleIdByLevel[lvl] = styleId;
    }
  }

  let bodyStyleSample = null;
  const tableStyles = [];
  const bodySliceStart = firstBodyHeadingIdx >= 0 ? firstBodyHeadingIdx : 0;
  const bodySliceEnd = lastSectPrIdx >= 0 ? lastSectPrIdx : nodes.length;

  let detectedNumId = '';
  let headingCount = 0;

  for (let i = bodySliceStart; i < bodySliceEnd; i += 1) {
    const node = nodes[i];
    if (node.tag === 'w:p') {
      const pPrRaw = /<w:pPr\b[^>]*>[\s\S]*?<\/w:pPr>/u.exec(node.xml)?.[0] ?? '';
      const styleId = /<w:pStyle\b[^>]*\bw:val="([^"]+)"/u.exec(pPrRaw)?.[1] ?? '';
      const lvl = detectHeadingLevel(styleId, pPrRaw, styleLevelMap);
      if (lvl >= 1 && lvl <= 5) {
        headingCount += 1;
        if (!headingPPrByLevel[lvl] && pPrRaw) {
          headingPPrByLevel[lvl] = pPrRaw;
          const numId = /<w:numId\b[^>]*\bw:val="([^"]+)"/u.exec(pPrRaw)?.[1] ?? '';
          if (numId && numId !== '0' && !detectedNumId) detectedNumId = numId;
        }
        continue;
      }
      if (!bodyStyleSample && (!styleId || /^BodyText|Normal$/iu.test(styleId))) {
        bodyStyleSample = sanitizeBodyPPrAndRPr(node.xml);
      }
    } else if (node.tag === 'w:tbl') {
      const sig = extractTableStyleSignature(node.xml);
      if (sig && sig.keyHeaders.length > 0) {
        tableStyles.push(sig);
      }
    }
  }

  for (let lvl = 1; lvl <= 5; lvl += 1) {
    if (!headingPPrByLevel[lvl]) {
      const sid = styleIdByLevel[lvl] || `Heading${lvl}`;
      const numPr = detectedNumId
        ? `<w:numPr><w:ilvl w:val="${lvl - 1}"/><w:numId w:val="${escapeXml(detectedNumId)}"/></w:numPr>`
        : '';
      headingPPrByLevel[lvl] = `<w:pPr><w:pStyle w:val="${escapeXml(sid)}"/>${numPr}<w:snapToGrid w:val="0"/></w:pPr>`;
    }
  }

  const defaultBody = bodyStyleSample || {
    bodyPPr: '<w:pPr><w:pStyle w:val="BodyText"/><w:snapToGrid w:val="0"/><w:spacing w:before="0" w:after="60" w:line="276" w:lineRule="auto"/></w:pPr>',
    bodyRPr: defaultRunPropertiesXml({ font: '仿宋', sz: 21, color: '000000' }),
  };

  const preferredTableStyle = tableStyles.find((s) => s.headerFill) || tableStyles[0] || {
    headerFill: 'D8D8D8',
    headerColor: '000000',
    borderColor: '000000',
  };

  return {
    hasCoverAndToc: firstBodyHeadingIdx > 0,
    headingCount,
    headingPPrByLevel,
    hasAutoNumbering: Boolean(detectedNumId),
    bodyPPr: defaultBody.bodyPPr,
    bodyRPr: defaultBody.bodyRPr,
    tableStyles,
    defaultTableStyle: {
      headerFill: preferredTableStyle.headerFill || 'D8D8D8',
      headerColor: preferredTableStyle.headerColor || '000000',
      borderColor: preferredTableStyle.borderColor || '000000',
    },
  };
}

function replaceCellTextPreservingStyle(cellXml, newText) {
  const txt = String(newText ?? '');
  const tcPrMatch = /<w:tcPr\b[^>]*>[\s\S]*?<\/w:tcPr>/u.exec(cellXml);
  const tcPrXml = tcPrMatch?.[0] ?? '';
  const firstPMatch = /<w:p\b[^>]*>([\s\S]*?)<\/w:p>/u.exec(cellXml);
  const firstPInner = firstPMatch?.[1] ?? '';
  const pPrXml = /<w:pPr\b[^>]*>[\s\S]*?<\/w:pPr>/u.exec(firstPInner)?.[0]
    ?? '<w:pPr><w:snapToGrid w:val="0"/><w:spacing w:after="0"/></w:pPr>';
  const firstRPrRaw = /<w:r\b[^>]*>[\s\S]*?<w:rPr\b[^>]*>[\s\S]*?<\/w:rPr>/u.exec(firstPInner)?.[0] ?? '';
  const rPrMatch = /<w:rPr\b[^>]*>[\s\S]*?<\/w:rPr>/u.exec(firstRPrRaw)?.[0] ?? '';
  const cleanRPr = rPrMatch
    ? buildCustomRunPropsFromBase(rPrMatch, {
      bold: /<w:b(?:\s*\/>|\s+w:val="(?:1|true|on)"\s*\/>)/u.test(rPrMatch),
      color: '000000',
    })
    : defaultRunPropertiesXml({ font: '仿宋', sz: 21, color: '000000' });

  return `<w:tc>${tcPrXml}<w:p>${pPrXml}<w:r>${cleanRPr}<w:t xml:space="preserve">${escapeXml(txt)}</w:t></w:r></w:p></w:tc>`;
}

function updateCoverTableXml(tblXml, { coverSubject = '', docTitle = '' } = {}) {
  const subject = String(coverSubject || docTitle || '').trim();
  if (!subject) return tblXml;
  let updated = false;
  return tblXml.replace(/<w:tr\b[\s\S]*?<\/w:tr>/u, (row0Xml) => row0Xml.replace(/<w:tc\b[\s\S]*?<\/w:tc>/u, (cell0Xml) => {
    const existingText = extractParagraphPlainText(cell0Xml);
    let nextTitle = subject;
    const placeholderRe = /X{2,4}(?:业务|项目)/u;
    if (placeholderRe.test(existingText)) {
      const candidate = existingText.replace(placeholderRe, subject);
      // 若原母版含「机构名 + 占位」前缀且用户未传全称，保留前缀并替换占位符
      nextTitle = candidate;
    }
    const tcPr = /<w:tcPr\b[^>]*>[\s\S]*?<\/w:tcPr>/u.exec(cell0Xml)?.[0] ?? '';
    const pInner = /<w:p\b[^>]*>([\s\S]*?)<\/w:p>/u.exec(cell0Xml)?.[1] ?? '';
    const pPr = /<w:pPr\b[^>]*>[\s\S]*?<\/w:pPr>/u.exec(pInner)?.[0] ?? '<w:pPr><w:jc w:val="center"/></w:pPr>';
    const rPrMatches = [...pInner.matchAll(/<w:r\b[^>]*>[\s\S]*?(<w:rPr\b[^>]*>[\s\S]*?<\/w:rPr>)[\s\S]*?<\/w:r>/gu)];
    const chosenRPr = rPrMatches[rPrMatches.length - 1]?.[1]
      || '<w:rPr><w:rFonts w:ascii="宋体" w:eastAsia="宋体" w:hAnsi="宋体" w:cs="宋体"/><w:b/><w:bCs/><w:sz w:val="52"/><w:szCs w:val="52"/></w:rPr>';
    updated = true;
    return `<w:tc>${tcPr}<w:p>${pPr}<w:r>${chosenRPr}<w:t>${escapeXml(nextTitle)}</w:t></w:r></w:p></w:tc>`;
  })).replace(/$/u, () => (updated ? '' : ''));
}

function updateRevisionTableXml(tblXml, revMeta = {}) {
  const rowMatches = [...tblXml.matchAll(/<w:tr\b[\s\S]*?<\/w:tr>/gu)];
  if (rowMatches.length < 2) return tblXml;
  const headerText = extractParagraphPlainText(rowMatches[0][0]);
  if (!headerText.includes('日期') || !headerText.includes('版本')) return tblXml;

  const row1Xml = rowMatches[1][0];
  const cellMatches = [...row1Xml.matchAll(/<w:tc\b[\s\S]*?<\/w:tc>/gu)];
  if (cellMatches.length < 4) return tblXml;

  const values = [
    String(revMeta.date || new Date().toISOString().slice(0, 10)),
    String(revMeta.version || 'V1.0.0'),
    String(revMeta.chapter || '全部'),
    String(revMeta.revisionSummary || '完成需求澄清与规范初稿生成'),
    String(revMeta.author || '需求编制人'),
    String(revMeta.reviewer || ''),
  ];
  let cellIdx = 0;
  const nextRow1 = row1Xml.replace(/<w:tc\b[\s\S]*?<\/w:tc>/gu, (origCell) => {
    const val = values[cellIdx] ?? '';
    cellIdx += 1;
    return replaceCellTextPreservingStyle(origCell, val);
  });

  const idx1 = rowMatches[1].index;
  return `${tblXml.slice(0, idx1)}${nextRow1}${tblXml.slice(idx1 + row1Xml.length)}`;
}

function updatePrefixNodes(prefixNodes, meta) {
  let coverDone = false;
  let revDone = false;
  return prefixNodes.map((node) => {
    if (node.tag !== 'w:tbl') return node;
    const text = extractParagraphPlainText(node.xml);
    if (!revDone && text.includes('日期') && text.includes('版本')) {
      revDone = true;
      return { ...node, xml: updateRevisionTableXml(node.xml, meta) };
    }
    if (!coverDone) {
      coverDone = true;
      return { ...node, xml: updateCoverTableXml(node.xml, meta) };
    }
    return node;
  });
}

function applyPlaceholdersToPrefix(xml, contentModel = {}) {
  const brand = contentModel?.brandProfile;
  const orgShort = String(
    brand?.orgShortName || brand?.orgName || '示例企业',
  ).trim();
  const techDept = String(
    brand?.techDeptName || '科技管理部门',
  ).trim();
  const rawSubject = String(contentModel?.coverSubject || contentModel?.docTitle || '').trim();
  // 避免重复拼接机构简称（例如 docTitle 已以真实/示例行名开头）
  const cleanSubject = orgShort && rawSubject.startsWith(orgShort)
    ? rawSubject.slice(orgShort.length).replace(/^[_\-\s]+/u, '')
    : rawSubject;
  const effectiveOrgPrefix = orgShort && rawSubject.startsWith(orgShort)
    ? (rawSubject.startsWith(`${orgShort}_`) ? `${orgShort}_` : orgShort)
    : orgShort;

  const map = new Map([
    ['{{ORG_SHORT_NAME}}', escapeXml(effectiveOrgPrefix)],
    ['{{COVER_SUBJECT}}', escapeXml(cleanSubject || rawSubject)],
    ['{{TECH_DEPT_NAME}}', escapeXml(techDept)],
    ['{{REV_DATE}}', escapeXml(String(contentModel?.date || new Date().toISOString().slice(0, 10)))],
    ['{{REV_VERSION}}', escapeXml(String(contentModel?.version || 'V1.0.0'))],
    ['{{REV_CHAPTER}}', escapeXml(String(contentModel?.chapter || '全部'))],
    ['{{REV_SUMMARY}}', escapeXml(String(contentModel?.revisionSummary || '完成需求澄清与规范初稿生成'))],
    ['{{REV_AUTHOR}}', escapeXml(String(contentModel?.author || '需求编制人'))],
    ['{{REV_REVIEWER}}', escapeXml(String(contentModel?.reviewer || ''))],
  ]);

  let out = xml;
  for (const [token, val] of map.entries()) {
    if (out.includes(token)) {
      out = out.replaceAll(token, val);
    }
  }
  return out;
}

function replaceBodyPlaceholders(text, contentModel = {}) {
  const brand = contentModel?.brandProfile;
  const orgShort = String(brand?.orgShortName || brand?.orgName || '示例企业').trim();
  const techDept = String(brand?.techDeptName || '科技管理部门').trim();
  return String(text ?? '')
    .replaceAll('{{ORG_SHORT_NAME}}', orgShort)
    .replaceAll('{{TECH_DEPT_NAME}}', techDept)
    .replaceAll('<科技管理部门>', techDept)
    .replaceAll('<示例企业>', orgShort);
}

function stripLeadingHeadingNumber(headingText) {
  return String(headingText ?? '')
    .replace(/^(?:\d+(?:\.\d+)*\.?\s+)/u, '')
    .trim();
}

function matchTableStyleFromProfile(tblSpec, profile) {
  const headers = Array.isArray(tblSpec?.headers) ? tblSpec.headers.map((h) => String(h ?? '').trim()) : [];
  if (headers.length > 0 && Array.isArray(profile.tableStyles) && profile.tableStyles.length > 0) {
    let best = null;
    let bestScore = 0;
    for (const candidate of profile.tableStyles) {
      const overlap = headers.filter((h) => candidate.keyHeaders.includes(h)).length;
      if (overlap > bestScore) {
        bestScore = overlap;
        best = candidate;
      }
    }
    if (best && bestScore >= Math.min(2, headers.length)) {
      return {
        headerFill: best.headerFill || profile.defaultTableStyle.headerFill,
        headerColor: best.headerColor || profile.defaultTableStyle.headerColor,
        borderColor: best.borderColor || profile.defaultTableStyle.borderColor,
        colWidths: Array.isArray(best.colWidths) && best.colWidths.length === headers.length
          ? best.colWidths
          : undefined,
      };
    }
  }
  return profile.defaultTableStyle;
}

function flattenSections(sections, out = []) {
  if (!Array.isArray(sections)) return out;
  for (const sec of sections) {
    if (!sec || typeof sec !== 'object') continue;
    out.push(sec);
    if (Array.isArray(sec.children) && sec.children.length > 0) {
      flattenSections(sec.children, out);
    }
  }
  return out;
}

function ensureSettingsUpdateFields(zipEntries) {
  const idx = zipEntries.findIndex((e) => e.entryName === 'word/settings.xml');
  if (idx >= 0) {
    const raw = zipEntries[idx].data.toString('utf8');
    if (raw.includes('updateFields')) return zipEntries;
    const updated = raw.includes('</w:settings>')
      ? raw.replace('</w:settings>', '<w:updateFields w:val="true"/></w:settings>')
      : raw;
    const copy = [...zipEntries];
    copy[idx] = { ...copy[idx], data: Buffer.from(updated, 'utf8') };
    return copy;
  }

  const copy = [...zipEntries];
  copy.push({
    entryName: 'word/settings.xml',
    data: Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:settings xmlns:w="${W_NS}"><w:updateFields w:val="true"/></w:settings>`, 'utf8'),
    method: 8,
  });

  const ctIdx = copy.findIndex((e) => e.entryName === '[Content_Types].xml');
  if (ctIdx >= 0) {
    const ctXml = copy[ctIdx].data.toString('utf8');
    if (!ctXml.includes('/word/settings.xml')) {
      const nextCt = ctXml.replace(
        '</Types>',
        '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/></Types>',
      );
      copy[ctIdx] = { ...copy[ctIdx], data: Buffer.from(nextCt, 'utf8') };
    }
  }

  const relIdx = copy.findIndex((e) => e.entryName === 'word/_rels/document.xml.rels');
  if (relIdx >= 0) {
    const relXml = copy[relIdx].data.toString('utf8');
    if (!relXml.includes('settings.xml')) {
      const nextRel = relXml.replace(
        '</Relationships>',
        `<Relationship Id="rIdWbSettings" Type="${REL_OFFICE_SETTINGS}" Target="settings.xml"/></Relationships>`,
      );
      copy[relIdx] = { ...copy[relIdx], data: Buffer.from(nextRel, 'utf8') };
    }
  }

  return copy;
}

/**
 * 从脱敏明文 OOXML 母版壳（`*.ooxml-shell.json`）纯内存组装完整的 `.docx` 母版 Buffer，
 * 原样保留全部原生 `styles.xml`、`numbering.xml`、`theme1.xml`、页眉页脚及封面版式，并注入企业品牌 Logo 与占位替换。
 *
 * @param {object} shellSpec
 * @param {{
 *   logoPngBuffer?: Buffer | null,
 *   extentCx?: number,
 *   extentCy?: number,
 * } | null} [brandLogoOptions]
 * @returns {Buffer}
 */
export function buildDocxBufferFromOoxmlShell(shellSpec, brandLogoOptions = null) {
  if (!shellSpec || typeof shellSpec !== 'object' || !shellSpec.parts || !shellSpec.documentShell) {
    throw new WorkbenchError(ERROR_CODES.UPSTREAM_SCHEMA_DRIFT, '无效 OOXML 模板壳规格');
  }
  const { docOpen = '', prefixXml = '', suffixXml = '', docClose = '' } = shellSpec.documentShell;
  const entries = [];
  for (const [entryName, xmlText] of Object.entries(shellSpec.parts)) {
    entries.push({ entryName, data: Buffer.from(String(xmlText ?? ''), 'utf8') });
  }

  let effectivePrefix = String(prefixXml ?? '').replace(/<w:p\b[^>]*>(?:<w:pPr>)?$/u, '');
  const logoBuf = brandLogoOptions?.logoPngBuffer;
  const hasRealLogo = Buffer.isBuffer(logoBuf) && logoBuf.length >= 24;
  if (hasRealLogo) {
    const cx = Number(brandLogoOptions?.extentCx);
    const cy = Number(brandLogoOptions?.extentCy);
    if (Number.isInteger(cx) && cx > 0 && Number.isInteger(cy) && cy > 0) {
      effectivePrefix = effectivePrefix
        .replace(/<wp:extent\b[^>]*\/>/gu, `<wp:extent cx="${cx}" cy="${cy}"/>`)
        .replace(/<a:ext\b[^>]*cx="\d+"[^>]*cy="\d+"[^>]*\/>/gu, `<a:ext cx="${cx}" cy="${cy}"/>`);
    }
    entries.push({ entryName: 'word/media/image1.png', data: logoBuf });
  } else if (typeof shellSpec.placeholderPngBase64 === 'string' && shellSpec.placeholderPngBase64.trim() !== '') {
    entries.push({
      entryName: 'word/media/image1.png',
      data: Buffer.from(shellSpec.placeholderPngBase64.trim(), 'base64'),
    });
  }

  const docXml = `${docOpen}${effectivePrefix}${suffixXml}${docClose}`;
  entries.push({ entryName: 'word/document.xml', data: Buffer.from(docXml, 'utf8') });
  return writeZipBuffer(entries, { compress: true });
}

/**
 * 基于真实物理 `.docx` 模板母版执行三段式无损套壳渲染：
 * 原样保留母版 `styles.xml`、`numbering.xml`、页眉页脚、主题、封面图形 `word/media/*` 与分节设置，
 * 更新封面标题、品牌 Logo 与版本修订历史、注入目录更新标志，并以确定性 OOXML 渲染完整正文章节与样式化表格。
 *
 * @param {Buffer} templateBuffer
 * @param {object} contentModel
 * @param {{ maxOutputBytes?: number, styleProfileOverride?: object | null }} [options]
 * @returns {{ buffer: Buffer, sectionCount: number, tableCount: number, profile: object }}
 */
function buildInlineImageParagraphXml({ relId, docPrId, name, cx, cy }) {
  const safeName = escapeXml(name || `docimg_${docPrId}`);
  return '<w:p><w:pPr><w:jc w:val="center"/><w:spacing w:before="80" w:after="60"/></w:pPr>'
    + '<w:r><w:drawing>'
    + '<wp:inline distT="0" distB="0" distL="0" distR="0" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">'
    + `<wp:extent cx="${cx}" cy="${cy}"/>`
    + '<wp:effectExtent l="0" t="0" r="0" b="0"/>'
    + `<wp:docPr id="${docPrId}" name="${safeName}"/>`
    + '<wp:cNvGraphicFramePr><a:graphicFrameLocks xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" noChangeAspect="1"/></wp:cNvGraphicFramePr>'
    + '<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">'
    + '<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">'
    + '<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">'
    + `<pic:nvPicPr><pic:cNvPr id="${docPrId}" name="${safeName}"/><pic:cNvPicPr/></pic:nvPicPr>`
    + `<pic:blipFill><a:blip xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:embed="${relId}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>`
    + `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>`
    + '</pic:pic></a:graphicData></a:graphic>'
    + '</wp:inline></w:drawing></w:r></w:p>';
}

function appendEmbeddedImagesToZip(zipEntries, embeddedImages) {
  if (!Array.isArray(embeddedImages) || embeddedImages.length === 0) return zipEntries;
  const next = [...zipEntries];
  const extMimeMap = new Map();
  const relLines = [];

  for (const img of embeddedImages) {
    next.push({ entryName: `word/media/${img.mediaName}`, data: img.buffer });
    relLines.push(`<Relationship Id="${img.relId}" Type="${REL_OFFICE_IMAGE}" Target="media/${img.mediaName}"/>`);
    extMimeMap.set(img.ext, img.ext === 'png' ? 'image/png' : 'image/jpeg');
  }

  const relsIdx = next.findIndex((e) => e.entryName === 'word/_rels/document.xml.rels');
  if (relsIdx >= 0) {
    const oldXml = next[relsIdx].data.toString('utf8');
    const patched = oldXml.replace(/<\/Relationships>\s*$/u, `${relLines.join('')}</Relationships>`);
    next[relsIdx] = { ...next[relsIdx], data: Buffer.from(patched, 'utf8') };
  }

  const ctIdx = next.findIndex((e) => e.entryName === '[Content_Types].xml');
  if (ctIdx >= 0) {
    let ctXml = next[ctIdx].data.toString('utf8');
    for (const [ext, mime] of extMimeMap.entries()) {
      const hasExt = new RegExp(`<Default\\b[^>]*Extension="${ext}"`, 'iu').test(ctXml);
      if (!hasExt) {
        ctXml = ctXml.replace(/<\/Types>\s*$/u, `<Default Extension="${ext}" ContentType="${mime}"/></Types>`);
      }
    }
    next[ctIdx] = { ...next[ctIdx], data: Buffer.from(ctXml, 'utf8') };
  }
  return next;
}

export function renderDocxFromTemplate(templateBuffer, contentModel, { maxOutputBytes = DEFAULT_MAX_ZIP_OUTPUT_BYTES, styleProfileOverride = null } = {}) {
  const profile = styleProfileOverride && typeof styleProfileOverride === 'object'
    ? styleProfileOverride
    : extractTemplateStyleProfile(templateBuffer, { maxOutputBytes });
  let zipEntries = readAllZipEntries(templateBuffer, { maxOutputBytes });
  const docIdx = zipEntries.findIndex((e) => e.entryName === 'word/document.xml');
  if (docIdx < 0) {
    throw new WorkbenchError(ERROR_CODES.UPSTREAM_SCHEMA_DRIFT, '模板缺少 word/document.xml');
  }
  const stylesEntry = zipEntries.find((e) => e.entryName === 'word/styles.xml');
  const styleLevelMap = parseStyleHeadingLevels(stylesEntry ? stylesEntry.data.toString('utf8') : '');
  const documentXml = zipEntries[docIdx].data.toString('utf8');

  const bodyMatch = /(<w:body\b[^>]*>)([\s\S]*)(<\/w:body>)/u.exec(documentXml);
  if (!bodyMatch) {
    throw new WorkbenchError(ERROR_CODES.UPSTREAM_SCHEMA_DRIFT, '模板 word/document.xml 缺少 w:body');
  }

  const bodyOpen = bodyMatch[1];
  const bodyInner = bodyMatch[2];
  const bodyClose = bodyMatch[3];
  const bodyNodes = splitBodyTopLevelNodes(bodyInner);
  const { firstBodyHeadingIdx, lastSectPrIdx } = findBodySliceBounds(bodyNodes, styleLevelMap);

  const prefixNodesRaw = firstBodyHeadingIdx > 0
    ? bodyNodes.slice(0, firstBodyHeadingIdx)
    : (lastSectPrIdx > 0 ? bodyNodes.slice(0, lastSectPrIdx) : []);
  const suffixNodes = lastSectPrIdx >= 0 ? bodyNodes.slice(lastSectPrIdx) : [{ tag: 'w:sectPr', xml: '<w:sectPr/>' }];

  let prefixXmlJoined = prefixNodesRaw.map((n) => n.xml).join('');
  if (/\{\{(?:ORG_SHORT_NAME|COVER_SUBJECT|REV_VERSION)\}\}/u.test(prefixXmlJoined)) {
    prefixXmlJoined = applyPlaceholdersToPrefix(prefixXmlJoined, contentModel);
  } else {
    const updatedPrefixNodes = updatePrefixNodes(prefixNodesRaw, {
      docTitle: contentModel?.docTitle,
      coverSubject: contentModel?.coverSubject,
      version: contentModel?.version,
      date: contentModel?.date,
      author: contentModel?.author,
      reviewer: contentModel?.reviewer,
      revisionSummary: contentModel?.revisionSummary,
    });
    prefixXmlJoined = applyPlaceholdersToPrefix(
      updatedPrefixNodes.map((n) => n.xml).join(''),
      contentModel,
    );
  }

  const brandLogoBuf = contentModel?.brandProfile?.logo?.pngBuffer;
  if (Buffer.isBuffer(brandLogoBuf) && brandLogoBuf.length >= 24) {
    const imgIdx = zipEntries.findIndex((e) => e.entryName === 'word/media/image1.png');
    if (imgIdx >= 0) {
      zipEntries[imgIdx] = { ...zipEntries[imgIdx], data: brandLogoBuf };
      const cx = Number(contentModel.brandProfile.logo.extentCx);
      const cy = Number(contentModel.brandProfile.logo.extentCy);
      if (Number.isInteger(cx) && cx > 0 && Number.isInteger(cy) && cy > 0) {
        prefixXmlJoined = prefixXmlJoined
          .replace(/<wp:extent\b[^>]*\/>/gu, `<wp:extent cx="${cx}" cy="${cy}"/>`)
          .replace(/<a:ext\b[^>]*cx="\d+"[^>]*cy="\d+"[^>]*\/>/gu, `<a:ext cx="${cx}" cy="${cy}"/>`);
      }
    }
  }

  const flatSections = flattenSections(contentModel?.sections);
  const renderedBodyParts = [];
  const tocEntries = [];
  const headingCounters = [0, 0, 0, 0, 0];
  let bookmarkSeq = 1;
  let maxExistingBmId = 99999;
  const bmIdRe = /\bw:id="(\d+)"/gu;
  let bmMatch;
  while ((bmMatch = bmIdRe.exec(prefixXmlJoined)) !== null) {
    const num = Number.parseInt(bmMatch[1], 10);
    if (Number.isInteger(num) && num > maxExistingBmId) {
      maxExistingBmId = num;
    }
  }
  let nextBookmarkId = maxExistingBmId + 1;
  let sectionCount = 0;
  let tableCount = 0;
  let diagramCount = 0;
  let imageCount = 0;
  const embeddedImages = [];
  const maxImgWidthEmu = Math.min(5486400, Math.max(3200000, Math.round((Number(profile.contentWidthDxa) || 8640) * 635)));
  const maxImgHeightEmu = 4200000;

  const renderParagraphText = (rawPara) => {
    const replacedPara = replaceBodyPlaceholders(rawPara, contentModel);
    for (const line of replacedPara.split(/\r?\n/u)) {
      if (!line.trim()) continue;
      const cleanLine = line.replace(/^[ \t]+/u, '').replace(/[ \t\u3000]+$/u, '');
      const indentMatch = /^(\u3000+)([\s\S]*)$/u.exec(cleanLine);
      const indentChars = indentMatch ? indentMatch[1].length : 0;
      const bodyText = (indentMatch ? indentMatch[2] : cleanLine).replace(/^[ \t]+/u, '');
      if (!bodyText) continue;
      renderedBodyParts.push(buildParagraphXml(bodyText, 'BodyText', {
        pPrXml: indentChars > 0 ? buildIndentedBodyPPr(profile.bodyPPr, indentChars) : profile.bodyPPr,
        rPrXml: profile.bodyRPr,
        parseInlineBold: true,
      }));
    }
  };

  const renderTableSpec = (tblSpecRaw) => {
    if (!tblSpecRaw || typeof tblSpecRaw !== 'object') return;
    const tblSpec = {
      ...tblSpecRaw,
      headers: Array.isArray(tblSpecRaw.headers)
        ? tblSpecRaw.headers.map((h) => replaceBodyPlaceholders(h, contentModel))
        : tblSpecRaw.headers,
      rows: Array.isArray(tblSpecRaw.rows)
        ? tblSpecRaw.rows.map((r) => (
          Array.isArray(r)
            ? r.map((cell) => (typeof cell === 'string'
              ? replaceBodyPlaceholders(cell, contentModel)
              : (cell && typeof cell === 'object' && typeof cell.text === 'string'
                ? { ...cell, text: replaceBodyPlaceholders(cell.text, contentModel) }
                : cell)))
            : r
        ))
        : tblSpecRaw.rows,
      matrixRows: Array.isArray(tblSpecRaw.matrixRows)
        ? tblSpecRaw.matrixRows.map((r) => (
          Array.isArray(r)
            ? r.map((cell) => (typeof cell === 'string'
              ? replaceBodyPlaceholders(cell, contentModel)
              : (cell && typeof cell === 'object' && typeof cell.text === 'string'
                ? { ...cell, text: replaceBodyPlaceholders(cell.text, contentModel) }
                : cell)))
            : r
        ))
        : tblSpecRaw.matrixRows,
    };
    if (tblSpec.caption) {
      renderedBodyParts.push(buildParagraphXml(replaceBodyPlaceholders(String(tblSpec.caption), contentModel), 'BodyText', {
        pPrXml: profile.bodyPPr,
        rPrXml: profile.bodyRPr,
      }));
    }
    const matchedStyle = matchTableStyleFromProfile(tblSpec, profile);
    const tblXml = buildTableXml(tblSpec, {
      ...matchedStyle,
      bodyRPr: profile.bodyRPr,
    });
    if (tblXml) {
      tableCount += 1;
      renderedBodyParts.push(tblXml);
    }
  };

  const renderImageSpec = (rawImg) => {
    if (!rawImg || !Buffer.isBuffer(rawImg.buffer) || rawImg.buffer.length < 24) return;
    const ext = String(rawImg.ext ?? '').toLowerCase() === 'jpg' || String(rawImg.mimeType ?? '').includes('jpeg')
      ? 'jpg'
      : 'png';
    imageCount += 1;
    const relId = `rIdWbDocImg${imageCount}`;
    const mediaName = `wb_docimg_${imageCount}.${ext}`;
    const wPx = Math.max(1, Number(rawImg.widthPx) || 800);
    const hPx = Math.max(1, Number(rawImg.heightPx) || 450);
    const fullCx = Math.min(maxImgWidthEmu, Math.round(wPx * 9525));
    const scaleMatch = /^(30|50|100)%$/u.exec(String(rawImg.widthScale || rawImg.widthPct || '').trim());
    const displayWPx = Math.round(Number(rawImg.displayWidthPx) || 0);
    let cx = fullCx;
    if (scaleMatch) {
      cx = Math.max(914400, Math.round(fullCx * (Number(scaleMatch[1]) / 100)));
    } else if (displayWPx >= 24) {
      cx = Math.max(914400, Math.min(maxImgWidthEmu, Math.round(displayWPx * 9525)));
    }
    let cy = Math.round((cx * hPx) / wPx);
    if (cy > maxImgHeightEmu) {
      cy = maxImgHeightEmu;
      cx = Math.max(914400, Math.round((cy * wPx) / hPx));
    }
    embeddedImages.push({ relId, mediaName, ext, buffer: rawImg.buffer });
    renderedBodyParts.push(buildInlineImageParagraphXml({
      relId,
      docPrId: 80000 + imageCount,
      name: mediaName,
      cx,
      cy,
    }));
    const imgCaption = replaceBodyPlaceholders(String(rawImg.caption ?? '').trim(), contentModel);
    if (imgCaption) {
      renderedBodyParts.push(buildParagraphXml(`图：${imgCaption}`, 'BodyText', {
        pPrXml: buildKeepNextCenteredPPr(profile.bodyPPr),
        rPrXml: buildCustomRunPropsFromBase(profile.bodyRPr, { bold: false, color: '595959' }),
      }));
    }
  };

  for (const sec of flatSections) {
    const rawHeading = replaceBodyPlaceholders(String(sec.heading ?? '').trim(), contentModel);
    if (rawHeading) {
      sectionCount += 1;
      const lvl = Math.min(5, Math.max(1, Number(sec.level) || 1));
      headingCounters[lvl - 1] += 1;
      for (let k = lvl; k < headingCounters.length; k += 1) {
        headingCounters[k] = 0;
      }
      const pPr = profile.headingPPrByLevel[lvl] || `<w:pPr><w:pStyle w:val="Heading${lvl}"/></w:pPr>`;
      const hasAutoNum = /<w:numPr\b[^>]*>[\s\S]*?<w:numId\b[^>]*:val="[1-9]\d*"/u.test(pPr)
        || /<w:numPr\b[^>]*>[\s\S]*?<w:numId\b[^>]*w:val="[1-9]\d*"/u.test(pPr);
      const cleanHeading = hasAutoNum ? (stripLeadingHeadingNumber(rawHeading) || rawHeading) : rawHeading;
      let tocNumPrefix = '';
      let tocTitle = cleanHeading;
      if (hasAutoNum) {
        tocNumPrefix = headingCounters.slice(0, lvl).join('.');
      } else {
        const explicitNum = rawHeading.match(/^((?:\d+\.)*\d+)\s+(.+)$/u);
        if (explicitNum) {
          tocNumPrefix = explicitNum[1];
          tocTitle = explicitNum[2].trim();
        }
      }
      const bookmarkName = `_TocWb${String(bookmarkSeq).padStart(4, '0')}`;
      const bookmarkId = nextBookmarkId;
      bookmarkSeq += 1;
      nextBookmarkId += 1;
      tocEntries.push({
        level: lvl,
        numPrefix: tocNumPrefix,
        title: tocTitle,
        bookmarkName,
      });
      renderedBodyParts.push(buildParagraphXml(cleanHeading, `Heading${lvl}`, {
        pPrXml: pPr,
        bookmarkId,
        bookmarkName,
      }));
    }

    if (Array.isArray(sec.blocks) && sec.blocks.length > 0) {
      for (const blk of sec.blocks) {
        if (!blk || typeof blk !== 'object') continue;
        if (blk.type === 'paragraph') {
          renderParagraphText(blk.text ?? blk.content ?? '');
        } else if (blk.type === 'table') {
          renderTableSpec(blk);
        } else if (blk.type === 'image') {
          renderImageSpec(blk);
        }
      }
    } else {
      if (Array.isArray(sec.paragraphs)) {
        for (const rawPara of sec.paragraphs) {
          renderParagraphText(rawPara);
        }
      }

      if (Array.isArray(sec.tables)) {
        for (const tblSpecRaw of sec.tables) {
          renderTableSpec(tblSpecRaw);
        }
      }
    }

    if (Array.isArray(sec.diagrams)) {
      for (const rawDiagram of sec.diagrams) {
        if (!rawDiagram || typeof rawDiagram !== 'object') continue;
        const diagTitle = replaceBodyPlaceholders(String(rawDiagram.title ?? rawDiagram.caption ?? '').trim(), contentModel);
        if (diagTitle) {
          renderedBodyParts.push(buildParagraphXml(`图：${diagTitle}`, 'BodyText', {
            pPrXml: buildKeepNextCenteredPPr(profile.bodyPPr),
            rPrXml: buildCustomRunPropsFromBase(profile.bodyRPr, { bold: true, color: '1F4E79' }),
          }));
        }
        const diagXml = buildDiagramXml(rawDiagram, {
          totalWidth: Number(profile.contentWidthDxa) || 8640,
          bodyRPr: profile.bodyRPr,
          replaceText: (t) => replaceBodyPlaceholders(String(t ?? ''), contentModel),
        });
        if (diagXml) {
          diagramCount += 1;
          renderedBodyParts.push(diagXml);
          renderedBodyParts.push(buildParagraphXml('', 'BodyText', {
            pPrXml: profile.bodyPPr,
            rPrXml: profile.bodyRPr,
          }));
        }
      }
    }

    if (!(Array.isArray(sec.blocks) && sec.blocks.length > 0) && Array.isArray(sec.images)) {
      for (const rawImg of sec.images) {
        renderImageSpec(rawImg);
      }
    }
  }

  prefixXmlJoined = rebuildTocInPrefixXml(prefixXmlJoined, tocEntries);

  const nextBody = `${bodyOpen}${prefixXmlJoined}${renderedBodyParts.join('')}${suffixNodes.map((n) => n.xml).join('')}${bodyClose}`;
  const nextDocumentXml = `${documentXml.slice(0, bodyMatch.index)}${nextBody}${documentXml.slice(bodyMatch.index + bodyMatch[0].length)}`;

  zipEntries[docIdx] = { ...zipEntries[docIdx], data: Buffer.from(nextDocumentXml, 'utf8') };
  zipEntries = appendEmbeddedImagesToZip(zipEntries, embeddedImages);
  zipEntries = ensureSettingsUpdateFields(zipEntries);

  return {
    buffer: writeZipBuffer(zipEntries, { compress: true }),
    sectionCount,
    tableCount,
    diagramCount,
    imageCount,
    tocCount: tocEntries.length,
    profile,
  };
}
