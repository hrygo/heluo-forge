/**
 * 需求域只读文档解析与内嵌图片隔离抽取引擎（`.docx` / `.doc` / `.pdf`）。
 *
 * 严格安全与架构红线：
 *   1. 仅使用 Node.js 内置模块与同域 `./ooxml.mjs`、`./doc-ole2.mjs` 底座，零第三方依赖、零外部命令调用；
 *   2. 严禁未校验直读路径：拒绝符号链接、目录、含 NUL 路径、非 `.docx`/`.doc`/`.pdf` 扩展名、魔数不符及超体积文档（默认 20 MiB）；
 *   3. 原生解析老旧 `.doc`（标准 Word 97-2003 OLE2 Piece Table、RTF 与 HTML/WordML 伪装 `.doc`）；加密或损坏 `.doc` Fail-Closed 清晰提示；
 *   4. 提取的图片仅写入插件受控隔离临时目录，在 `runtime.onDispose` / `runtime.onConfigChange` 时全量删除。
 */
import { Buffer } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import {
  existsSync as fsExistsSync,
  lstatSync as fsLstatSync,
  mkdirSync as fsMkdirSync,
  mkdtempSync as fsMkdtempSync,
  readFileSync as fsReadFileSync,
  realpathSync as fsRealpathSync,
  rmSync as fsRmSync,
  writeFileSync as fsWriteFileSync,
} from 'node:fs';
import os from 'node:os';
import { extname, join, posix, resolve, sep } from 'node:path';
import { deflateSync, inflateRawSync, inflateSync } from 'node:zlib';
import { ERROR_CODES, WorkbenchError } from '../../shared/errors.mjs';
import {
  crc32,
  decodeXmlEntities,
  detectHeadingLevel,
  extractParagraphPlainText,
  parseStyleHeadingLevels,
  readAllZipEntries,
  splitBodyTopLevelNodes,
} from './ooxml.mjs';
import { isWithinAllowedRoots, normalizeRootCompare } from './path-guard.mjs';
import { parseLegacyDocBuffer, splitDocTextToSections } from './doc-ole2.mjs';

export const DEFAULT_MAX_INSPECT_BYTES = 20 * 1024 * 1024;
export const DEFAULT_MAX_INSPECT_IMAGES = 24;
export const DEFAULT_MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const DEFAULT_MAX_INSPECT_CHARS = 24000;

const MIN_CHARS_LIMIT = 2000;
const MAX_CHARS_LIMIT = 40000;
const MAX_PDF_DECODE_BYTES = 16 * 1024 * 1024;
const MAX_PDF_PAGES = 500;
const ZIP_LOCAL_SIG = 0x04034b50;
const OLE2_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function detectImageInfo(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4) {
    return { readable: false, reason: 'invalid_image_data' };
  }

  // PNG
  if (buf.length >= 24 && buf.subarray(0, 8).equals(PNG_SIG)) {
    return {
      readable: true,
      format: 'png',
      ext: '.png',
      mimeType: 'image/png',
      widthPx: buf.readUInt32BE(16),
      heightPx: buf.readUInt32BE(20),
    };
  }

  // JPEG (SOF0..SOF3 / SOF5..SOF7 / SOF9..SOF11 / SOF13..SOF15)
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    let pos = 2;
    let widthPx = null;
    let heightPx = null;
    while (pos + 4 <= buf.length) {
      if (buf[pos] !== 0xff) {
        pos += 1;
        continue;
      }
      while (pos < buf.length && buf[pos] === 0xff) pos += 1;
      if (pos >= buf.length) break;
      const marker = buf[pos];
      pos += 1;
      if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        continue;
      }
      if (pos + 2 > buf.length) break;
      const segLen = buf.readUInt16BE(pos);
      if (segLen < 2) break;
      const isSof = (marker >= 0xc0 && marker <= 0xc3)
        || (marker >= 0xc5 && marker <= 0xc7)
        || (marker >= 0xc9 && marker <= 0xcb)
        || (marker >= 0xcd && marker <= 0xcf);
      if (isSof && pos + 7 <= buf.length) {
        heightPx = buf.readUInt16BE(pos + 3);
        widthPx = buf.readUInt16BE(pos + 5);
        break;
      }
      pos += segLen;
    }
    return {
      readable: true,
      format: 'jpeg',
      ext: '.jpg',
      mimeType: 'image/jpeg',
      widthPx,
      heightPx,
    };
  }

  // GIF
  if (buf.length >= 10) {
    const hdr6 = buf.subarray(0, 6).toString('ascii');
    if (hdr6 === 'GIF87a' || hdr6 === 'GIF89a') {
      return {
        readable: true,
        format: 'gif',
        ext: '.gif',
        mimeType: 'image/gif',
        widthPx: buf.readUInt16LE(6),
        heightPx: buf.readUInt16LE(8),
      };
    }
  }

  // WebP
  if (buf.length >= 30 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') {
    const chunkId = buf.subarray(12, 16).toString('ascii');
    let widthPx = null;
    let heightPx = null;
    if (chunkId === 'VP8X' && buf.length >= 30) {
      widthPx = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
      heightPx = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
    } else if (chunkId === 'VP8L' && buf.length >= 25 && buf[20] === 0x2f) {
      const bits = buf.readUInt32LE(21);
      widthPx = (bits & 0x3fff) + 1;
      heightPx = ((bits >> 14) & 0x3fff) + 1;
    } else if (chunkId === 'VP8 ' && buf.length >= 30 && buf[23] === 0x9d && buf[24] === 0x01 && buf[25] === 0x2a) {
      widthPx = buf.readUInt16LE(26) & 0x3fff;
      heightPx = buf.readUInt16LE(28) & 0x3fff;
    }
    return {
      readable: true,
      format: 'webp',
      ext: '.webp',
      mimeType: 'image/webp',
      widthPx,
      heightPx,
    };
  }

  return { readable: false, reason: 'unsupported_format' };
}

function makePngChunk(type, data) {
  const tBuf = Buffer.from(type, 'ascii');
  const len = Buffer.allocUnsafe(4);
  len.writeUInt32BE(data.length, 0);
  const crc = Buffer.allocUnsafe(4);
  crc.writeUInt32BE(crc32(Buffer.concat([tBuf, data])) >>> 0, 0);
  return Buffer.concat([len, tBuf, data, crc]);
}

function encodePngFromRawImage({ width, height, channels, data, hasPredictorFilter = false }) {
  const stride = width * channels;
  const expectedRaw = height * stride;
  const expectedFiltered = height * (stride + 1);
  let filtered;

  if (hasPredictorFilter && data.length === expectedFiltered) {
    filtered = data;
  } else if (data.length === expectedFiltered && !hasPredictorFilter) {
    filtered = data;
  } else if (data.length === expectedRaw) {
    filtered = Buffer.allocUnsafe(expectedFiltered);
    for (let row = 0; row < height; row += 1) {
      const srcOff = row * stride;
      const dstOff = row * (stride + 1);
      filtered[dstOff] = 0;
      data.copy(filtered, dstOff + 1, srcOff, srcOff + stride);
    }
  } else {
    return null;
  }

  const ihdr = Buffer.allocUnsafe(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = channels === 3 ? 2 : 0; // 2=RGB, 0=Grayscale
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  return Buffer.concat([
    PNG_SIG,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', deflateSync(filtered)),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function parseXmlAttributes(attrStr) {
  const attrs = {};
  const re = /([A-Za-z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/gu;
  let m;
  while ((m = re.exec(String(attrStr ?? ''))) !== null) {
    attrs[m[1]] = decodeXmlEntities(m[2] ?? m[3] ?? '');
  }
  return attrs;
}

function parseDocxRelationships(relsXml) {
  const map = new Map();
  if (!relsXml) return map;
  const relRe = /<Relationship\b([^>]*)\/?>/gu;
  let m;
  while ((m = relRe.exec(relsXml)) !== null) {
    const attrs = parseXmlAttributes(m[1]);
    const id = String(attrs.Id ?? '').trim();
    const rawTarget = String(attrs.Target ?? '').trim();
    if (!id || !rawTarget) continue;
    const external = /^external$/iu.test(String(attrs.TargetMode ?? '').trim())
      || /^[a-z][a-z0-9+.-]*:/iu.test(rawTarget);
    if (external) {
      map.set(id, { external: true, target: rawTarget, entryName: '' });
      continue;
    }
    const cleanRel = rawTarget.replace(/\\/gu, '/').replace(/^\/+/u, '');
    const normalized = cleanRel.startsWith('word/')
      ? posix.normalize(cleanRel)
      : posix.normalize(posix.join('word', cleanRel));
    const invalidTarget = !normalized.startsWith('word/') || normalized.includes('..');
    map.set(id, { external: false, target: rawTarget, entryName: normalized, invalidTarget });
  }
  return map;
}

function extractParagraphImageRefs(pXml) {
  const refs = [];
  const seenKeys = new Set();

  const pushRef = ({ rId, linkOnly = false, altText = '' }) => {
    const cleanId = String(rId ?? '').trim();
    if (!cleanId) return;
    const key = `${cleanId}|${linkOnly ? 'link' : 'embed'}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    refs.push({ rId: cleanId, linkOnly, altText: String(altText ?? '').trim() });
  };

  // 先分块扫描 <w:drawing>（保留同块内的 wp:docPr alt 信息）
  let strippedXml = pXml;
  const drawingRe = /<w:drawing\b[\s\S]*?<\/w:drawing>/gu;
  let dm;
  while ((dm = drawingRe.exec(pXml)) !== null) {
    const block = dm[0];
    const docPrMatch = /<wp:docPr\b([^>]*)\/?>/u.exec(block);
    const docPrAttrs = docPrMatch ? parseXmlAttributes(docPrMatch[1]) : {};
    const altText = [docPrAttrs.descr, docPrAttrs.title, docPrAttrs.name]
      .map((s) => String(s ?? '').trim())
      .find(Boolean) || '';
    const blipRe = /<a:blip\b([^>]*)\/?>/gu;
    let bm;
    while ((bm = blipRe.exec(block)) !== null) {
      const attrs = parseXmlAttributes(bm[1]);
      if (attrs['r:embed']) {
        pushRef({ rId: attrs['r:embed'], linkOnly: false, altText });
      } else if (attrs['r:link']) {
        pushRef({ rId: attrs['r:link'], linkOnly: true, altText });
      }
    }
  }
  strippedXml = strippedXml.replace(drawingRe, ' ');

  // 兜底匹配遗留 <a:blip> 与旧版 VML <v:imagedata>
  const looseBlipRe = /<a:blip\b([^>]*)\/?>/gu;
  let lb;
  while ((lb = looseBlipRe.exec(strippedXml)) !== null) {
    const attrs = parseXmlAttributes(lb[1]);
    if (attrs['r:embed']) pushRef({ rId: attrs['r:embed'], linkOnly: false });
    else if (attrs['r:link']) pushRef({ rId: attrs['r:link'], linkOnly: true });
  }
  const vmlRe = /<v:imagedata\b([^>]*)\/?>/gu;
  let vm;
  while ((vm = vmlRe.exec(strippedXml)) !== null) {
    const attrs = parseXmlAttributes(vm[1]);
    if (attrs['r:id']) pushRef({ rId: attrs['r:id'], linkOnly: false, altText: attrs['o:title'] ?? '' });
  }

  return refs;
}

function extractTableRowsTextAndRefs(tblXml) {
  const rowTexts = [];
  const imageRefs = [];
  const rows = [...tblXml.matchAll(/<w:tr\b[\s\S]*?<\/w:tr>/gu)].map((m) => m[0]);
  for (let rIdx = 0; rIdx < rows.length; rIdx += 1) {
    const cells = [...rows[rIdx].matchAll(/<w:tc\b[\s\S]*?<\/w:tc>/gu)].map((m) => m[0]);
    if (cells.length === 0) continue;
    const cellTexts = [];
    for (const tcXml of cells) {
      const pList = [...tcXml.matchAll(/<w:p\b[^>]*>[\s\S]*?<\/w:p>/gu)].map((m) => m[0]);
      const pTexts = [];
      for (const pXml of pList) {
        const t = extractParagraphPlainText(pXml);
        if (t) pTexts.push(t);
        imageRefs.push(...extractParagraphImageRefs(pXml));
      }
      cellTexts.push(pTexts.join(' ').replace(/\|/gu, '\\|').trim());
    }
    if (cellTexts.some(Boolean)) {
      rowTexts.push(`| ${cellTexts.join(' | ')} |`);
      if (rIdx === 0 && cellTexts.length > 0) {
        rowTexts.push(`| ${cellTexts.map(() => '---').join(' | ')} |`);
      }
    }
  }
  return { rowTexts, imageRefs };
}

function flattenDocxNodes(nodes) {
  const out = [];
  for (const node of nodes) {
    if (node.tag === 'w:p' || node.tag === 'w:tbl') {
      out.push(node);
    } else if (node.tag === 'w:sdt') {
      const sdtContent = /<w:sdtContent\b[^>]*>([\s\S]*)<\/w:sdtContent>/u.exec(node.xml)?.[1];
      if (sdtContent) {
        out.push(...flattenDocxNodes(splitBodyTopLevelNodes(sdtContent)));
      }
    }
  }
  return out;
}

// =============================================================================
// PDF 二进制对象树、图像解码与 ToUnicode 文字抽取底座（零第三方依赖）
// =============================================================================

function findMatchingDictEnd(latin, startIdx) {
  let depth = 0;
  let i = startIdx;
  while (i < latin.length - 1) {
    const two = latin.slice(i, i + 2);
    if (two === '<<') {
      depth += 1;
      i += 2;
      continue;
    }
    if (two === '>>') {
      depth -= 1;
      i += 2;
      if (depth === 0) return i;
      continue;
    }
    if (latin[i] === '(') {
      i += 1;
      while (i < latin.length) {
        if (latin[i] === '\\') {
          i += 2;
          continue;
        }
        if (latin[i] === ')') {
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    i += 1;
  }
  return -1;
}

function findMatchingBracketEnd(text, startIdx) {
  let depth = 0;
  let i = startIdx;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '[') depth += 1;
    else if (ch === ']') {
      depth -= 1;
      if (depth === 0) return i + 1;
    } else if (ch === '(') {
      i += 1;
      while (i < text.length) {
        if (text[i] === '\\') i += 2;
        else if (text[i] === ')') break;
        else i += 1;
      }
    }
    i += 1;
  }
  return -1;
}

function skipPdfWhitespaceAndComments(str, pos) {
  let i = pos;
  while (i < str.length) {
    const ch = str[i];
    if (ch === '%' ) {
      while (i < str.length && str[i] !== '\n' && str[i] !== '\r') i += 1;
      continue;
    }
    if (/\s/u.test(ch)) {
      i += 1;
      continue;
    }
    break;
  }
  return i;
}

function scanPdfDictEntries(dictText, targetKey = '') {
  const entries = [];
  if (!dictText) return targetKey ? '' : entries;
  const inner = dictText.trim().replace(/^<<|>>$/gu, '');
  let i = 0;
  while (i < inner.length) {
    i = skipPdfWhitespaceAndComments(inner, i);
    if (i >= inner.length) break;
    if (inner[i] !== '/') {
      i += 1;
      continue;
    }
    const nameMatch = /^\/([^\s/<>()[\]{}%]+)/u.exec(inner.slice(i));
    if (!nameMatch) {
      i += 1;
      continue;
    }
    const name = nameMatch[1];
    const valStart = skipPdfWhitespaceAndComments(inner, i + nameMatch[0].length);
    if (valStart >= inner.length) break;

    let valEnd = valStart;
    if (inner.slice(valStart, valStart + 2) === '<<') {
      valEnd = findMatchingDictEnd(inner, valStart);
    } else if (inner[valStart] === '[') {
      valEnd = findMatchingBracketEnd(inner, valStart);
    } else if (inner[valStart] === '(') {
      let j = valStart + 1;
      let pDepth = 1;
      while (j < inner.length && pDepth > 0) {
        if (inner[j] === '\\') j += 2;
        else if (inner[j] === '(') { pDepth += 1; j += 1; }
        else if (inner[j] === ')') { pDepth -= 1; j += 1; }
        else j += 1;
      }
      valEnd = j;
    } else if (inner[valStart] === '<') {
      const endHex = inner.indexOf('>', valStart + 1);
      valEnd = endHex >= 0 ? endHex + 1 : inner.length;
    } else if (inner[valStart] === '/') {
      const valNameMatch = /^\/[^\s/<>()[\]{}%]*/u.exec(inner.slice(valStart));
      valEnd = valNameMatch ? valStart + valNameMatch[0].length : valStart + 1;
    } else {
      const refMatch = /^(\d+\s+\d+\s+R)\b/u.exec(inner.slice(valStart));
      if (refMatch) {
        valEnd = valStart + refMatch[1].length;
      } else {
        const tok = /^([^\s/<>()[\]{}%]+)/u.exec(inner.slice(valStart));
        valEnd = tok ? valStart + tok[1].length : valStart + 1;
      }
    }

    if (valEnd <= valStart) break;
    const rawVal = inner.slice(valStart, valEnd).trim();
    if (targetKey && name === targetKey) return rawVal;
    if (!targetKey) entries.push({ key: name, raw: rawVal });
    i = valEnd;
  }
  return targetKey ? '' : entries;
}

const extractDictEntryRaw = (dictText, keyName) => scanPdfDictEntries(dictText, keyName || '__missing__');
const parseDictAllEntries = (dictText) => scanPdfDictEntries(dictText, '');

function parsePdfObjects(pdfBuffer) {
  const latin = pdfBuffer.toString('latin1');
  const objects = new Map();
  const objHeaderRe = /(\d+)\s+(\d+)\s+obj\b/gu;
  let m;

  while ((m = objHeaderRe.exec(latin)) !== null) {
    const objNum = Number.parseInt(m[1], 10);
    const bodyStart = skipPdfWhitespaceAndComments(latin, objHeaderRe.lastIndex);
    let dictText = '';
    let scanPos = bodyStart;

    if (latin.slice(bodyStart, bodyStart + 2) === '<<') {
      const dictEnd = findMatchingDictEnd(latin, bodyStart);
      if (dictEnd > bodyStart) {
        dictText = latin.slice(bodyStart, dictEnd);
        scanPos = dictEnd;
      }
    }

    const afterDict = skipPdfWhitespaceAndComments(latin, scanPos);
    let streamBytes = null;
    let objEndPos = -1;

    if (latin.startsWith('stream', afterDict)) {
      let dataStart = afterDict + 6;
      if (latin[dataStart] === '\r' && latin[dataStart + 1] === '\n') dataStart += 2;
      else if (latin[dataStart] === '\n' || latin[dataStart] === '\r') dataStart += 1;

      const lengthRaw = extractDictEntryRaw(dictText, 'Length');
      const directLen = /^\d+$/u.test(lengthRaw) ? Number.parseInt(lengthRaw, 10) : -1;
      let dataEnd = -1;
      if (directLen >= 0 && dataStart + directLen <= pdfBuffer.length) {
        const tailWindow = latin.slice(dataStart + directLen, Math.min(latin.length, dataStart + directLen + 32));
        if (/^\s*endstream\b/u.test(tailWindow)) {
          dataEnd = dataStart + directLen;
        }
      }
      if (dataEnd < 0) {
        const esIdx = latin.indexOf('endstream', dataStart);
        if (esIdx >= dataStart) {
          dataEnd = esIdx;
          if (dataEnd > dataStart && latin[dataEnd - 1] === '\n') dataEnd -= 1;
          if (dataEnd > dataStart && latin[dataEnd - 1] === '\r') dataEnd -= 1;
        }
      }
      if (dataEnd >= dataStart) {
        streamBytes = pdfBuffer.subarray(dataStart, dataEnd);
        const endObjIdx = latin.indexOf('endobj', dataEnd);
        objEndPos = endObjIdx >= 0 ? endObjIdx + 6 : dataEnd;
      }
    }

    if (objEndPos < 0) {
      const endObjIdx = latin.indexOf('endobj', scanPos);
      const rawSlice = endObjIdx >= 0 ? latin.slice(bodyStart, endObjIdx).trim() : '';
      objEndPos = endObjIdx >= 0 ? endObjIdx + 6 : scanPos;
      objects.set(objNum, { objNum, dictText, streamBytes: null, rawSlice });
    } else {
      objects.set(objNum, { objNum, dictText, streamBytes, rawSlice: dictText });
    }

    if (objEndPos > objHeaderRe.lastIndex) {
      objHeaderRe.lastIndex = objEndPos;
    }
  }

  return { latin, objects };
}

function resolveRefOrInline(objects, rawVal) {
  const val = String(rawVal ?? '').trim();
  const ref = /^(\d+)\s+\d+\s+R$/u.exec(val);
  if (ref) {
    return objects.get(Number.parseInt(ref[1], 10)) ?? null;
  }
  return null;
}

function resolveDictString(objects, rawOrDict) {
  if (!rawOrDict) return '';
  const refObj = resolveRefOrInline(objects, rawOrDict);
  if (refObj) return refObj.dictText || refObj.rawSlice;
  return String(rawOrDict);
}

function parseFilterList(dictText, objects) {
  const raw = extractDictEntryRaw(dictText, 'Filter');
  if (!raw) return [];
  const resolved = resolveRefOrInline(objects, raw)?.rawSlice ?? raw;
  return [...resolved.matchAll(/\/([A-Za-z0-9]+)/gu)].map((x) => x[1]);
}

function inflatePdfFlate(buf) {
  try {
    return inflateSync(buf, { maxOutputLength: MAX_PDF_DECODE_BYTES });
  } catch {
    return inflateRawSync(buf, { maxOutputLength: MAX_PDF_DECODE_BYTES });
  }
}

function decodeAsciiHex(buf) {
  const hex = buf.toString('latin1').split('>')[0].replace(/\s+/gu, '');
  const padded = hex.length % 2 === 1 ? `${hex}0` : hex;
  return Buffer.from(padded, 'hex');
}

function decodePdfStream(streamBytes, dictText, objects) {
  if (!Buffer.isBuffer(streamBytes)) return { data: null, remainingFilters: [], error: 'missing_stream' };
  const filters = parseFilterList(dictText, objects);
  let data = streamBytes;
  const remaining = [];

  for (let i = 0; i < filters.length; i += 1) {
    const f = filters[i];
    if (f === 'FlateDecode' || f === 'Fl') {
      try {
        data = inflatePdfFlate(data);
      } catch (err) {
        return { data: null, remainingFilters: filters.slice(i), error: err?.message ?? 'flate_decode_failed' };
      }
    } else if (f === 'ASCIIHexDecode' || f === 'AHx') {
      data = decodeAsciiHex(data);
    } else {
      remaining.push(...filters.slice(i));
      break;
    }
  }
  return { data, remainingFilters: remaining, error: null };
}

function collectPdfPages({ latin, objects }) {
  // 从最后出现的 /Root ref 找起，回退遍历对象收集 /Type /Catalog
  const rootMatches = [...latin.matchAll(/\/Root\s+(\d+)\s+\d+\s+R/gu)];
  let rootObj = null;
  if (rootMatches.length > 0) {
    const lastId = Number.parseInt(rootMatches[rootMatches.length - 1][1], 10);
    rootObj = objects.get(lastId) ?? null;
  }
  if (!rootObj) {
    for (const obj of objects.values()) {
      if (/\/Type\s*\/Catalog\b/u.test(obj.dictText)) {
        rootObj = obj;
        break;
      }
    }
  }

  const pages = [];
  const visited = new Set();

  const walkNode = (nodeObj, inheritedResources) => {
    if (!nodeObj || visited.has(nodeObj.objNum) || pages.length >= MAX_PDF_PAGES) return;
    visited.add(nodeObj.objNum);

    const ownResourcesRaw = extractDictEntryRaw(nodeObj.dictText, 'Resources');
    const resourcesText = ownResourcesRaw ? resolveDictString(objects, ownResourcesRaw) : inheritedResources;
    const kidsRaw = extractDictEntryRaw(nodeObj.dictText, 'Kids');
    const typeRaw = extractDictEntryRaw(nodeObj.dictText, 'Type');

    if (kidsRaw && !/^\/Page$/u.test(typeRaw)) {
      const resolvedKids = resolveDictString(objects, kidsRaw);
      const kidRefs = [...resolvedKids.matchAll(/(\d+)\s+\d+\s+R/gu)].map((m) => Number.parseInt(m[1], 10));
      for (const kidId of kidRefs) {
        walkNode(objects.get(kidId), resourcesText);
      }
      return;
    }

    if (/^\/Page$/u.test(typeRaw) || extractDictEntryRaw(nodeObj.dictText, 'Contents')) {
      pages.push({ pageObj: nodeObj, resourcesText: resourcesText || '' });
    }
  };

  if (rootObj) {
    const pagesRaw = extractDictEntryRaw(rootObj.dictText, 'Pages');
    const pagesObj = resolveRefOrInline(objects, pagesRaw);
    if (pagesObj) {
      walkNode(pagesObj, '');
    }
  }

  if (pages.length === 0) {
    for (const obj of [...objects.values()].sort((a, b) => a.objNum - b.objNum)) {
      if (/\/Type\s*\/Page\b/u.test(obj.dictText)) {
        const resRaw = extractDictEntryRaw(obj.dictText, 'Resources');
        pages.push({ pageObj: obj, resourcesText: resolveDictString(objects, resRaw) });
      }
    }
  }

  return pages;
}

function decodeUtf16BeHex(hexStr) {
  const clean = String(hexStr ?? '').replace(/\s+/gu, '');
  if (!clean) return '';
  const padded = clean.length % 2 === 1 ? `${clean}0` : clean;
  const buf = Buffer.from(padded, 'hex');
  if (buf.length === 1) {
    return String.fromCharCode(buf[0]);
  }
  if (buf.length % 2 === 0) {
    const swapped = Buffer.from(buf);
    swapped.swap16();
    return swapped.toString('utf16le');
  }
  return buf.toString('latin1');
}

function parseToUnicodeCMap(cmapText) {
  const map = new Map();
  let keyByteWidth = 2;
  if (!cmapText) return { map, keyByteWidth };

  const bfCharRe = /beginbfchar\b([\s\S]*?)endbfchar/gu;
  let cm;
  while ((cm = bfCharRe.exec(cmapText)) !== null) {
    const pairRe = /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/gu;
    let pm;
    while ((pm = pairRe.exec(cm[1])) !== null) {
      const src = pm[1].toUpperCase();
      keyByteWidth = Math.max(1, Math.floor(src.length / 2));
      map.set(src, decodeUtf16BeHex(pm[2]));
    }
  }

  const bfRangeRe = /beginbfrange\b([\s\S]*?)endbfrange/gu;
  let rm;
  while ((rm = bfRangeRe.exec(cmapText)) !== null) {
    const body = rm[1];
    const lineRe = /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(?:<([0-9a-fA-F]+)>|\[([^\]]+)\])/gu;
    let lm;
    while ((lm = lineRe.exec(body)) !== null) {
      const startHex = lm[1].toUpperCase();
      const endHex = lm[2].toUpperCase();
      const widthHex = startHex.length;
      keyByteWidth = Math.max(1, Math.floor(widthHex / 2));
      const startNum = Number.parseInt(startHex, 16);
      const endNum = Number.parseInt(endHex, 16);
      const count = Math.min(4096, Math.max(0, endNum - startNum + 1));

      if (lm[3]) {
        const dstStartNum = Number.parseInt(lm[3], 16);
        for (let offset = 0; offset < count; offset += 1) {
          const srcKey = (startNum + offset).toString(16).toUpperCase().padStart(widthHex, '0');
          map.set(srcKey, String.fromCodePoint(dstStartNum + offset));
        }
      } else if (lm[4]) {
        const dstHexes = [...lm[4].matchAll(/<([0-9a-fA-F]+)>/gu)].map((x) => x[1]);
        for (let offset = 0; offset < Math.min(count, dstHexes.length); offset += 1) {
          const srcKey = (startNum + offset).toString(16).toUpperCase().padStart(widthHex, '0');
          map.set(srcKey, decodeUtf16BeHex(dstHexes[offset]));
        }
      }
    }
  }

  return { map, keyByteWidth };
}

function buildFontCMapTable(resourcesText, objects) {
  const fontTable = new Map();
  const fontRaw = extractDictEntryRaw(resourcesText, 'Font');
  const fontDict = resolveDictString(objects, fontRaw);
  if (!fontDict) return fontTable;

  for (const { key: fontName, raw } of parseDictAllEntries(fontDict)) {
    const fontObj = resolveRefOrInline(objects, raw);
    const fontDictStr = fontObj ? fontObj.dictText : (raw.startsWith('<<') ? raw : '');
    if (!fontDictStr) continue;
    const tuRaw = extractDictEntryRaw(fontDictStr, 'ToUnicode');
    const tuObj = resolveRefOrInline(objects, tuRaw);
    if (!tuObj || !Buffer.isBuffer(tuObj.streamBytes)) continue;
    const decoded = decodePdfStream(tuObj.streamBytes, tuObj.dictText, objects);
    if (decoded.data) {
      fontTable.set(fontName, parseToUnicodeCMap(decoded.data.toString('latin1')));
    }
  }
  return fontTable;
}

function decodePdfLiteralString(rawLiteral) {
  let out = '';
  for (let i = 0; i < rawLiteral.length; i += 1) {
    const ch = rawLiteral[i];
    if (ch !== '\\') {
      out += ch;
      continue;
    }
    i += 1;
    if (i >= rawLiteral.length) break;
    const next = rawLiteral[i];
    if (next === 'n') out += '\n';
    else if (next === 'r') out += '\r';
    else if (next === 't') out += '\t';
    else if (next === 'b') out += '\b';
    else if (next === 'f') out += '\f';
    else if (next === '\r' && rawLiteral[i + 1] === '\n') i += 1;
    else if (next === '\n' || next === '\r') { /* line continuation */ }
    else if (next >= '0' && next <= '7') {
      let oct = next;
      if (i + 1 < rawLiteral.length && rawLiteral[i + 1] >= '0' && rawLiteral[i + 1] <= '7') {
        i += 1;
        oct += rawLiteral[i];
        if (i + 1 < rawLiteral.length && rawLiteral[i + 1] >= '0' && rawLiteral[i + 1] <= '7') {
          i += 1;
          oct += rawLiteral[i];
        }
      }
      out += String.fromCharCode(Number.parseInt(oct, 8));
    } else {
      out += next;
    }
  }
  return out;
}

function decodePdfHexText(hexInner, cmapInfo) {
  const clean = String(hexInner ?? '').replace(/\s+/gu, '').toUpperCase();
  if (!clean) return '';
  if (cmapInfo && cmapInfo.map.size > 0) {
    const step = cmapInfo.keyByteWidth * 2;
    let out = '';
    for (let i = 0; i + step <= clean.length; i += step) {
      const code = clean.slice(i, i + step);
      if (cmapInfo.map.has(code)) {
        out += cmapInfo.map.get(code);
      } else {
        const two = clean.slice(i, i + 2);
        if (cmapInfo.map.has(two)) {
          out += cmapInfo.map.get(two);
        }
      }
    }
    if (out) return out;
  }
  if (clean.startsWith('FEFF')) {
    return decodeUtf16BeHex(clean.slice(4));
  }
  const buf = Buffer.from(clean.length % 2 === 1 ? `${clean}0` : clean, 'hex');
  return buf.toString('latin1').replace(/[^\x20-\x7e\r\n\t]+/gu, '');
}

function extractTextFromPdfContentStreams(contentBytes, fontTable) {
  if (!Buffer.isBuffer(contentBytes) || contentBytes.length === 0) return '';
  const src = contentBytes.toString('latin1');
  const lines = [];
  const btRe = /\bBT\b([\s\S]*?)\bET\b/gu;
  let bm;

  while ((bm = btRe.exec(src)) !== null) {
    const block = bm[1];
    let activeFont = '';
    let currentLine = '';
    let pos = 0;

    while (pos < block.length) {
      const ch = block[pos];
      if (/\s/u.test(ch)) {
        pos += 1;
        continue;
      }

      // 字体选择：/F1 12 Tf
      if (ch === '/') {
        const tfMatch = /^\/([^\s/<>()[\]{}%]+)\s+[-+]?[\d.]+\s+Tf\b/u.exec(block.slice(pos));
        if (tfMatch) {
          activeFont = tfMatch[1];
          pos += tfMatch[0].length;
          continue;
        }
        const tok = /^\/[^\s/<>()[\]{}%]+/u.exec(block.slice(pos));
        pos += tok ? tok[0].length : 1;
        continue;
      }

      // 字符串字面量 (...)
      if (ch === '(') {
        let j = pos + 1;
        let depth = 1;
        while (j < block.length && depth > 0) {
          if (block[j] === '\\') j += 2;
          else if (block[j] === '(') { depth += 1; j += 1; }
          else if (block[j] === ')') { depth -= 1; j += 1; }
          else j += 1;
        }
        const rawLit = block.slice(pos + 1, Math.max(pos + 1, j - 1));
        pos = j;
        const after = skipPdfWhitespaceAndComments(block, pos);
        if (block.slice(after, after + 2) === 'Tj' || block[after] === "'" || block[after] === '"') {
          currentLine += decodePdfLiteralString(rawLit);
          pos = after + (block.slice(after, after + 2) === 'Tj' ? 2 : 1);
          if (block[after] === "'" || block[after] === '"') {
            if (currentLine.trim()) lines.push(currentLine.trim());
            currentLine = '';
          }
        }
        continue;
      }

      // 十六进制字符串 <...>
      if (ch === '<' && block[pos + 1] !== '<') {
        const endHex = block.indexOf('>', pos + 1);
        if (endHex < 0) break;
        const hexInner = block.slice(pos + 1, endHex);
        pos = endHex + 1;
        const after = skipPdfWhitespaceAndComments(block, pos);
        if (block.slice(after, after + 2) === 'Tj' || block[after] === "'" || block[after] === '"') {
          currentLine += decodePdfHexText(hexInner, fontTable.get(activeFont));
          pos = after + (block.slice(after, after + 2) === 'Tj' ? 2 : 1);
        }
        continue;
      }

      // TJ 数组 [ (...) -120 <...> ] TJ
      if (ch === '[') {
        const endArr = findMatchingBracketEnd(block, pos);
        if (endArr < 0) break;
        const arrInner = block.slice(pos + 1, endArr - 1);
        pos = endArr;
        const after = skipPdfWhitespaceAndComments(block, pos);
        if (block.slice(after, after + 2) === 'TJ') {
          let ap = 0;
          while (ap < arrInner.length) {
            if (arrInner[ap] === '(') {
              let aj = ap + 1;
              let depth = 1;
              while (aj < arrInner.length && depth > 0) {
                if (arrInner[aj] === '\\') aj += 2;
                else if (arrInner[aj] === '(') { depth += 1; aj += 1; }
                else if (arrInner[aj] === ')') { depth -= 1; aj += 1; }
                else aj += 1;
              }
              currentLine += decodePdfLiteralString(arrInner.slice(ap + 1, Math.max(ap + 1, aj - 1)));
              ap = aj;
            } else if (arrInner[ap] === '<') {
              const ah = arrInner.indexOf('>', ap + 1);
              if (ah < 0) break;
              currentLine += decodePdfHexText(arrInner.slice(ap + 1, ah), fontTable.get(activeFont));
              ap = ah + 1;
            } else {
              const numMatch = /^[-+]?\d+(?:\.\d+)?/u.exec(arrInner.slice(ap));
              if (numMatch && Number(numMatch[0]) <= -180 && currentLine && !currentLine.endsWith(' ')) {
                currentLine += ' ';
              }
              ap += numMatch ? numMatch[0].length : 1;
            }
          }
          pos = after + 2;
        }
        continue;
      }

      // 行换行操作符 Td / TD / T*
      const nlOp = /^(?:Td|TD|T\*)\b/u.exec(block.slice(pos));
      if (nlOp) {
        if (currentLine.trim()) {
          lines.push(currentLine.trim());
          currentLine = '';
        }
        pos += nlOp[0].length;
        continue;
      }

      pos += 1;
    }

    if (currentLine.trim()) {
      lines.push(currentLine.trim());
    }
  }

  return lines.join('\n').replace(/\n{3,}/gu, '\n\n').trim();
}

function collectPdfPageImageObjects(resourcesText, objects, depth = 0, seenObjIds = new Set()) {
  const imageObjs = [];
  if (!resourcesText || depth > 2) return imageObjs;
  const xObjRaw = extractDictEntryRaw(resourcesText, 'XObject');
  const xObjDict = resolveDictString(objects, xObjRaw);
  if (!xObjDict) return imageObjs;

  for (const { key: name, raw } of parseDictAllEntries(xObjDict)) {
    const obj = resolveRefOrInline(objects, raw);
    if (!obj || seenObjIds.has(obj.objNum)) continue;
    seenObjIds.add(obj.objNum);
    const subtype = extractDictEntryRaw(obj.dictText, 'Subtype');
    if (subtype === '/Image') {
      imageObjs.push({ name, obj });
    } else if (subtype === '/Form') {
      const formResRaw = extractDictEntryRaw(obj.dictText, 'Resources');
      const formRes = resolveDictString(objects, formResRaw);
      if (formRes) {
        imageObjs.push(...collectPdfPageImageObjects(formRes, objects, depth + 1, seenObjIds));
      }
    }
  }
  return imageObjs;
}

function decodePdfImageToBuffer(imgObj, objects) {
  const dict = imgObj.dictText;
  const width = Number.parseInt(extractDictEntryRaw(dict, 'Width'), 10) || 0;
  const height = Number.parseInt(extractDictEntryRaw(dict, 'Height'), 10) || 0;
  const bpcRaw = extractDictEntryRaw(dict, 'BitsPerComponent');
  const bpc = bpcRaw ? (Number.parseInt(bpcRaw, 10) || 8) : 8;
  const csRaw = extractDictEntryRaw(dict, 'ColorSpace');
  const colorSpace = (resolveRefOrInline(objects, csRaw)?.rawSlice ?? csRaw).replace(/^\//u, '').trim();
  const dpRaw = extractDictEntryRaw(dict, 'DecodeParms');
  const dpText = resolveDictString(objects, dpRaw);
  const predictor = Number.parseInt(extractDictEntryRaw(dpText, 'Predictor'), 10) || 0;

  const { data, remainingFilters, error } = decodePdfStream(imgObj.streamBytes, dict, objects);
  if (error || !Buffer.isBuffer(data)) {
    return { ok: false, reason: 'unsupported_pdf_image_filter', filter: remainingFilters.join(',') || 'decode_error', colorSpace, width, height };
  }

  // DCTDecode -> 校验直接为 JPEG
  if (remainingFilters.length === 1 && (remainingFilters[0] === 'DCTDecode' || remainingFilters[0] === 'DCT')) {
    const info = detectImageInfo(data);
    if (info.readable && info.format === 'jpeg') {
      return { ok: true, buffer: data, info };
    }
    return { ok: false, reason: 'invalid_jpeg_stream', filter: 'DCTDecode', colorSpace, width, height };
  }

  // 已全量解压为原始像素（FlateDecode / 无 Filter）且为 8-bit DeviceRGB / DeviceGray
  if (
    remainingFilters.length === 0
    && bpc === 8
    && width > 0
    && height > 0
    && (colorSpace === 'DeviceRGB' || colorSpace === 'DeviceGray')
  ) {
    const channels = colorSpace === 'DeviceRGB' ? 3 : 1;
    const pngBuf = encodePngFromRawImage({
      width,
      height,
      channels,
      data,
      hasPredictorFilter: predictor >= 10,
    });
    if (pngBuf) {
      return {
        ok: true,
        buffer: pngBuf,
        info: { readable: true, format: 'png', ext: '.png', mimeType: 'image/png', widthPx: width, heightPx: height },
      };
    }
  }

  return {
    ok: false,
    reason: 'unsupported_pdf_image_filter',
    filter: remainingFilters.join(',') || 'raw',
    colorSpace: colorSpace || 'unknown',
    width,
    height,
  };
}

/**
 * 创建只读需求文档解析与内嵌图片抽取器。
 */
export function createDocInspector({
  runtime,
  allowedRoots = [],
  stageRootDir = null,
  maxBytes = DEFAULT_MAX_INSPECT_BYTES,
  maxImages = DEFAULT_MAX_INSPECT_IMAGES,
  maxImageBytes = DEFAULT_MAX_IMAGE_BYTES,
  defaultMaxChars = DEFAULT_MAX_INSPECT_CHARS,
  fsOps = null,
  logger,
} = {}) {
  const lstat = fsOps?.lstatSync ?? fsLstatSync;
  const realpath = fsOps?.realpathSync ?? fsRealpathSync;
  const readFile = fsOps?.readFileSync ?? fsReadFileSync;
  const mkdtemp = fsOps?.mkdtempSync ?? fsMkdtempSync;
  const mkdir = fsOps?.mkdirSync ?? fsMkdirSync;
  const writeFile = fsOps?.writeFileSync ?? fsWriteFileSync;
  const rm = fsOps?.rmSync ?? fsRmSync;
  const exists = fsOps?.existsSync ?? fsExistsSync;

  let activeStageDir = '';

  function ensureStageDir() {
    if (activeStageDir && exists(activeStageDir)) return activeStageDir;
    if (stageRootDir) {
      const rootResolved = resolve(stageRootDir);
      mkdir(rootResolved, { recursive: true });
      // 在共享父目录下创建独占 run-* 子目录，确保清理时绝不误删 stageRootDir 内其他内容
      activeStageDir = resolve(mkdtemp(join(rootResolved, 'run-')));
    } else {
      activeStageDir = resolve(mkdtemp(join(os.tmpdir(), 'heluo-wb-docimg-')));
    }
    return activeStageDir;
  }

  function cleanupStageDir() {
    if (!activeStageDir) return;
    const target = activeStageDir;
    activeStageDir = '';
    if (stageRootDir) {
      const rootResolved = resolve(stageRootDir);
      const targetResolved = resolve(target);
      const rootCmp = normalizeRootCompare(rootResolved);
      const targetCmp = normalizeRootCompare(targetResolved);
      const rootPrefix = rootCmp.endsWith(sep) ? rootCmp : `${rootCmp}${sep}`;
      if (targetCmp === rootCmp || !targetCmp.startsWith(rootPrefix)) {
        return;
      }
    }
    try {
      rm(target, { recursive: true, force: true });
    } catch {
      // 忽略清理竞争
    }
  }

  runtime.onDispose(cleanupStageDir);
  runtime.onConfigChange(cleanupStageDir);

  function saveImageToStage(buffer, ext, seqIdx) {
    const dir = ensureStageDir();
    const fileName = `img-${String(seqIdx).padStart(2, '0')}-${randomUUID().slice(0, 8)}${ext}`;
    const target = resolve(dir, fileName);
    const dirPrefix = dir.endsWith(sep) ? dir : `${dir}${sep}`;
    if (!target.startsWith(dirPrefix)) {
      throw new WorkbenchError(ERROR_CODES.INTERNAL_ERROR, '临时图片落盘路径异常');
    }
    writeFile(target, buffer);
    return target;
  }

  function inspectDocx(buffer, { extractImages, maxImagesCap }) {
    const zipEntries = readAllZipEntries(buffer, {
      maxOutputBytes: Math.max(maxImageBytes, 10 * 1024 * 1024),
      maxTotalBytes: 32 * 1024 * 1024,
    });
    const entryMap = new Map(zipEntries.map((e) => [e.entryName, e.data]));
    const docXmlBuf = entryMap.get('word/document.xml');
    if (!docXmlBuf) {
      throw new WorkbenchError(ERROR_CODES.UPSTREAM_SCHEMA_DRIFT, 'DOCX 缺少必需部件 word/document.xml');
    }

    const stylesBuf = entryMap.get('word/styles.xml');
    const styleLevelMap = parseStyleHeadingLevels(stylesBuf ? stylesBuf.toString('utf8') : '');
    const relsBuf = entryMap.get('word/_rels/document.xml.rels');
    const relMap = parseDocxRelationships(relsBuf ? relsBuf.toString('utf8') : '');

    const documentXml = docXmlBuf.toString('utf8');
    const bodyInner = /<w:body\b[^>]*>([\s\S]*)<\/w:body>/u.exec(documentXml)?.[1] ?? '';
    const topNodes = flattenDocxNodes(splitBodyTopLevelNodes(bodyInner));

    const sections = [];
    const currentSection = () => {
      if (sections.length === 0) {
        sections.push({
          sectionIndex: 0,
          level: 0,
          sectionLabel: '封面与前言',
          _lines: [],
          images: [],
          unsupportedImageCount: 0,
        });
      }
      return sections[sections.length - 1];
    };

    const persistedMediaPathByEntry = new Map();
    let totalImageCount = 0;
    let extractedImageCount = 0;
    let unsupportedImageCount = 0;
    let imagesTruncated = false;

    const handleImageRef = (ref, sec) => {
      totalImageCount += 1;
      const imgIdx = totalImageCount;
      const rel = relMap.get(ref.rId);

      if (!rel || ref.linkOnly || rel.external) {
        unsupportedImageCount += 1;
        sec.unsupportedImageCount += 1;
        sec.images.push({
          index: imgIdx,
          sectionLabel: sec.sectionLabel,
          readableByVision: false,
          extracted: false,
          reason: (!rel ? 'missing_relationship' : 'external_link'),
          ...(rel?.target ? { target: rel.target } : {}),
          ...(ref.altText ? { altText: ref.altText } : {}),
        });
        return;
      }

      if (rel.invalidTarget || !entryMap.has(rel.entryName)) {
        unsupportedImageCount += 1;
        sec.unsupportedImageCount += 1;
        sec.images.push({
          index: imgIdx,
          sectionLabel: sec.sectionLabel,
          readableByVision: false,
          extracted: false,
          reason: 'missing_media_entry',
          target: rel.target,
          ...(ref.altText ? { altText: ref.altText } : {}),
        });
        return;
      }

      const mediaBuf = entryMap.get(rel.entryName);
      const info = detectImageInfo(mediaBuf);
      if (!info.readable) {
        unsupportedImageCount += 1;
        sec.unsupportedImageCount += 1;
        sec.images.push({
          index: imgIdx,
          sectionLabel: sec.sectionLabel,
          readableByVision: false,
          extracted: false,
          reason: info.reason || 'unsupported_format',
          target: rel.target,
          ...(ref.altText ? { altText: ref.altText } : {}),
        });
        return;
      }

      const baseMeta = {
        index: imgIdx,
        sectionLabel: sec.sectionLabel,
        format: info.format,
        mimeType: info.mimeType,
        widthPx: info.widthPx,
        heightPx: info.heightPx,
        byteSize: mediaBuf.length,
        ...(ref.altText ? { altText: ref.altText } : {}),
        readableByVision: true,
      };

      if (!extractImages) {
        sec.images.push({ ...baseMeta, extracted: false, skippedReason: 'extract_disabled' });
        return;
      }
      if (mediaBuf.length > maxImageBytes) {
        imagesTruncated = true;
        sec.images.push({ ...baseMeta, extracted: false, skippedReason: 'image_too_large' });
        return;
      }

      if (persistedMediaPathByEntry.has(rel.entryName)) {
        sec.images.push({
          ...baseMeta,
          extracted: true,
          filePath: persistedMediaPathByEntry.get(rel.entryName),
        });
        return;
      }

      if (extractedImageCount >= maxImagesCap) {
        imagesTruncated = true;
        sec.images.push({ ...baseMeta, extracted: false, skippedReason: 'max_images_exceeded' });
        return;
      }

      extractedImageCount += 1;
      const savedPath = saveImageToStage(mediaBuf, info.ext, extractedImageCount);
      persistedMediaPathByEntry.set(rel.entryName, savedPath);
      sec.images.push({ ...baseMeta, extracted: true, filePath: savedPath });
    };

    for (const node of topNodes) {
      if (node.tag === 'w:p') {
        const pPrXml = /<w:pPr\b[^>]*>([\s\S]*?)<\/w:pPr>/u.exec(node.xml)?.[1] ?? '';
        const styleId = /<w:pStyle\b[^>]*\bw:val="([^"]+)"/u.exec(pPrXml)?.[1] ?? '';
        const level = detectHeadingLevel(styleId, pPrXml, styleLevelMap);
        const text = extractParagraphPlainText(node.xml);
        const refs = extractParagraphImageRefs(node.xml);

        if (level >= 1 && level <= 5 && text) {
          sections.push({
            sectionIndex: sections.length,
            level,
            sectionLabel: text,
            _lines: [],
            images: [],
            unsupportedImageCount: 0,
          });
        } else if (text) {
          currentSection()._lines.push(text);
        }

        if (refs.length > 0) {
          const sec = currentSection();
          for (const ref of refs) handleImageRef(ref, sec);
        }
      } else if (node.tag === 'w:tbl') {
        const { rowTexts, imageRefs } = extractTableRowsTextAndRefs(node.xml);
        const sec = currentSection();
        if (rowTexts.length > 0) {
          sec._lines.push(rowTexts.join('\n'));
        }
        for (const ref of imageRefs) {
          handleImageRef(ref, sec);
        }
      }
    }

    return {
      format: 'docx',
      sections: sections.map((s) => ({
        sectionIndex: s.sectionIndex,
        level: s.level,
        sectionLabel: s.sectionLabel,
        text: s._lines.join('\n\n').trim(),
        imageCount: s.images.length,
        extractedCount: s.images.filter((im) => im.extracted).length,
        unsupportedImageCount: s.unsupportedImageCount,
        images: s.images,
      })),
      totalImageCount,
      extractedImageCount,
      unsupportedImageCount,
      imagesTruncated,
      warnings: [],
    };
  }

  function inspectPdf(buffer, { extractImages, maxImagesCap }) {
    const parsed = parsePdfObjects(buffer);
    const pages = collectPdfPages(parsed);
    if (pages.length === 0) {
      throw new WorkbenchError(ERROR_CODES.UPSTREAM_SCHEMA_DRIFT, '无法从 PDF 文档解析出页面对象');
    }

    const sections = [];
    const warnings = [];
    let totalImageCount = 0;
    let extractedImageCount = 0;
    let unsupportedImageCount = 0;
    let imagesTruncated = false;

    for (let pIdx = 0; pIdx < pages.length; pIdx += 1) {
      const pageNum = pIdx + 1;
      const sectionLabel = `第 ${pageNum} 页`;
      const { pageObj, resourcesText } = pages[pIdx];
      const fontTable = buildFontCMapTable(resourcesText, parsed.objects);

      // 解压该页 /Contents 文本流
      const contentsRaw = extractDictEntryRaw(pageObj.dictText, 'Contents');
      const resolvedContentsText = resolveDictString(parsed.objects, contentsRaw);
      const contentObjIds = [];
      const singleRef = /^(\d+)\s+\d+\s+R$/u.exec(contentsRaw);
      if (singleRef) {
        contentObjIds.push(Number.parseInt(singleRef[1], 10));
      } else {
        for (const rmMatch of resolvedContentsText.matchAll(/(\d+)\s+\d+\s+R/gu)) {
          contentObjIds.push(Number.parseInt(rmMatch[1], 10));
        }
      }
      const streamParts = [];
      for (const objId of contentObjIds) {
        const cObj = parsed.objects.get(objId);
        if (!cObj || !Buffer.isBuffer(cObj.streamBytes)) continue;
        const dec = decodePdfStream(cObj.streamBytes, cObj.dictText, parsed.objects);
        if (dec.data) streamParts.push(dec.data);
      }
      const pageText = extractTextFromPdfContentStreams(
        streamParts.length > 0 ? Buffer.concat(streamParts) : Buffer.alloc(0),
        fontTable,
      );

      // 提取该页所有图片 XObject
      const imageObjs = collectPdfPageImageObjects(resourcesText, parsed.objects);
      const pageImages = [];
      let pageUnsupported = 0;

      for (const { name: xObjName, obj: imgObj } of imageObjs) {
        totalImageCount += 1;
        const imgIdx = totalImageCount;
        const decoded = decodePdfImageToBuffer(imgObj, parsed.objects);
        if (!decoded.ok) {
          unsupportedImageCount += 1;
          pageUnsupported += 1;
          pageImages.push({
            index: imgIdx,
            sectionLabel,
            readableByVision: false,
            extracted: false,
            reason: decoded.reason,
            target: xObjName,
            ...(decoded.filter ? { filter: decoded.filter } : {}),
            ...(decoded.colorSpace ? { colorSpace: decoded.colorSpace } : {}),
            ...(decoded.width ? { widthPx: decoded.width } : {}),
            ...(decoded.height ? { heightPx: decoded.height } : {}),
          });
          continue;
        }

        const baseMeta = {
          index: imgIdx,
          sectionLabel,
          format: decoded.info.format,
          mimeType: decoded.info.mimeType,
          widthPx: decoded.info.widthPx,
          heightPx: decoded.info.heightPx,
          byteSize: decoded.buffer.length,
          readableByVision: true,
        };

        if (!extractImages) {
          pageImages.push({ ...baseMeta, extracted: false, skippedReason: 'extract_disabled' });
        } else if (decoded.buffer.length > maxImageBytes) {
          imagesTruncated = true;
          pageImages.push({ ...baseMeta, extracted: false, skippedReason: 'image_too_large' });
        } else if (extractedImageCount >= maxImagesCap) {
          imagesTruncated = true;
          pageImages.push({ ...baseMeta, extracted: false, skippedReason: 'max_images_exceeded' });
        } else {
          extractedImageCount += 1;
          const savedPath = saveImageToStage(decoded.buffer, decoded.info.ext, extractedImageCount);
          pageImages.push({ ...baseMeta, extracted: true, filePath: savedPath });
        }
      }

      if (!pageText && pageImages.length > 0) {
        warnings.push(`${sectionLabel}文本为空且包含 ${pageImages.length} 张图片（疑似扫描页），建议视觉模型调用 read_image 识别`);
      }

      sections.push({
        sectionIndex: pIdx,
        level: 1,
        sectionLabel,
        text: pageText,
        imageCount: pageImages.length,
        extractedCount: pageImages.filter((im) => im.extracted).length,
        unsupportedImageCount: pageUnsupported,
        images: pageImages,
      });
    }

    return {
      format: 'pdf',
      sections,
      totalImageCount,
      extractedImageCount,
      unsupportedImageCount,
      imagesTruncated,
      warnings,
    };
  }

  function inspectLegacyDoc(buffer, { extractImages, maxImagesCap }) {
    const parsed = parseLegacyDocBuffer(buffer);
    const rawSections = splitDocTextToSections(parsed.text);
    const warnings = [];
    if (parsed.subFormat === 'html-doc' || parsed.subFormat === 'wordml-doc') {
      warnings.push(`检测到该 .doc 实际为 ${parsed.subFormat} 格式，已自动兼容提取正文与表格`);
    } else if (parsed.subFormat === 'rtf-doc') {
      warnings.push('检测到该 .doc 实际为 RTF 格式，已自动兼容提取中文正文');
    }

    let totalImageCount = 0;
    let extractedImageCount = 0;
    let unsupportedImageCount = 0;
    let imagesTruncated = false;
    const extractedImages = [];

    for (const imgBuf of parsed.embeddedImages || []) {
      totalImageCount += 1;
      const info = detectImageInfo(imgBuf);
      if (!info.readable) {
        unsupportedImageCount += 1;
        extractedImages.push({
          index: totalImageCount,
          sectionLabel: rawSections[0]?.sectionLabel || '文档正文',
          format: 'unknown',
          byteSize: imgBuf.length,
          readableByVision: false,
          extracted: false,
          skippedReason: info.reason,
        });
        continue;
      }
      const baseMeta = {
        index: totalImageCount,
        sectionLabel: rawSections[0]?.sectionLabel || '文档正文',
        format: info.format,
        mimeType: info.mimeType,
        widthPx: info.widthPx,
        heightPx: info.heightPx,
        byteSize: imgBuf.length,
        readableByVision: true,
      };
      if (!extractImages) {
        extractedImages.push({ ...baseMeta, extracted: false, skippedReason: 'extract_disabled' });
      } else if (imgBuf.length > maxImageBytes) {
        imagesTruncated = true;
        extractedImages.push({ ...baseMeta, extracted: false, skippedReason: 'image_too_large' });
      } else if (extractedImageCount >= maxImagesCap) {
        imagesTruncated = true;
        extractedImages.push({ ...baseMeta, extracted: false, skippedReason: 'max_images_exceeded' });
      } else {
        extractedImageCount += 1;
        const savedPath = saveImageToStage(imgBuf, info.ext, extractedImageCount);
        extractedImages.push({ ...baseMeta, extracted: true, filePath: savedPath });
      }
    }

    const sections = rawSections.map((sec, idx) => {
      const imgs = idx === 0 ? extractedImages : [];
      return {
        sectionIndex: idx + 1,
        level: sec.level,
        sectionLabel: sec.sectionLabel,
        text: sec.text,
        imageCount: imgs.length,
        extractedCount: imgs.filter((im) => im.extracted).length,
        unsupportedImageCount: imgs.filter((im) => !im.readableByVision).length,
        images: imgs,
      };
    });

    return {
      format: 'doc',
      sections,
      totalImageCount,
      extractedImageCount,
      unsupportedImageCount,
      imagesTruncated,
      warnings,
    };
  }

  function applyTextBudget(sections, maxChars) {
    let remaining = maxChars;
    let textTruncated = false;
    const outSections = [];
    for (const sec of sections) {
      const rawText = String(sec.text ?? '');
      if (remaining <= 0) {
        if (rawText.length > 0) textTruncated = true;
        outSections.push({ ...sec, text: '' });
        continue;
      }
      if (rawText.length <= remaining) {
        remaining -= rawText.length;
        outSections.push(sec);
      } else {
        textTruncated = true;
        outSections.push({
          ...sec,
          text: `${rawText.slice(0, remaining)}\n... [正文已按字符上限安全截断]`,
        });
        remaining = 0;
      }
    }
    return { sections: outSections, textTruncated };
  }

  function buildImageSummaryAndGuidance({
    sections,
    totalImageCount,
    extractedImageCount,
    unsupportedImageCount,
  }) {
    const imageSummary = sections
      .filter((s) => s.imageCount > 0)
      .map((s) => ({
        sectionLabel: s.sectionLabel,
        imageCount: s.imageCount,
        extractedCount: s.extractedCount,
        unsupportedCount: s.unsupportedImageCount,
        samplePaths: s.images.filter((im) => im.extracted && im.filePath).map((im) => im.filePath).slice(0, 5),
      }));

    if (totalImageCount === 0) {
      return {
        imageSummary,
        visionGuidance: '未检测到内嵌图片，可直接依据各章节文本与表格内容继续澄清或成文。',
      };
    }

    const locParts = imageSummary.map((item) => `「${item.sectionLabel}」含 ${item.imageCount} 张图`);
    const reminderList = imageSummary.map((item) => `文档「${item.sectionLabel}」含 ${item.imageCount} 张图未识别`);
    const visionGuidance = `检测到文档共 ${totalImageCount} 处内嵌图片（已落盘 ${extractedImageCount} 张至隔离目录，${unsupportedImageCount} 张不支持自动识图），分布在：${locParts.join('、')}。`
      + '若当前模型支持图像输入，请对关键界面/流程图的 filePath 调用 read_image 识图；'
      + `若当前模型为纯文本模式（不支持图片识别），严禁盲猜画面，请在首轮澄清明确告知用户「${reminderList.join('；')}，当前模型不支持图片识别，请切换支持图片的模型或直接口述图片核心内容继续」。`;

    return { imageSummary, visionGuidance };
  }

  async function inspectDocument({
    filePath,
    extractImages = true,
    maxImages: rawMaxImages,
    maxChars: rawMaxChars,
  } = {}, callOpts = {}) {
    if (runtime?.disposed) {
      throw new WorkbenchError(ERROR_CODES.UNAVAILABLE, 'DOP 工作台插件已停用或正在卸载');
    }

    if (typeof filePath !== 'string' || filePath.trim() === '' || filePath.includes('\0')) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '缺少合法的文件路径 filePath');
    }

    const resolvedPath = resolve(filePath.trim());
    let stat;
    try {
      stat = lstat(resolvedPath);
    } catch (err) {
      if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') {
        throw new WorkbenchError(ERROR_CODES.NOT_FOUND, '目标文档不存在或路径不可访问');
      }
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '无法检查目标文档状态', { cause: err });
    }

    if (typeof stat?.isSymbolicLink === 'function' && stat.isSymbolicLink()) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '拒绝读取符号链接文件');
    }
    if (typeof stat?.isFile !== 'function' || !stat.isFile()) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '目标路径不是常规文件');
    }

    let realTarget = resolvedPath;
    try {
      realTarget = realpath(resolvedPath);
    } catch {
      realTarget = resolvedPath;
    }
    const extraRoots = Array.isArray(callOpts?.trustedWorkspaceRoots) ? callOpts.trustedWorkspaceRoots : [];
    if (!isWithinAllowedRoots(realTarget, allowedRoots, realpath, extraRoots).ok) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '目标文件路径超出允许访问范围');
    }

    if (!Number.isFinite(stat.size) || stat.size <= 0) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '目标文档为空文件（0 字节）');
    }
    if (stat.size > maxBytes) {
      throw new WorkbenchError(ERROR_CODES.PAYLOAD_TOO_LARGE, `文档体积超过 ${Math.round(maxBytes / (1024 * 1024))} MiB 上限`);
    }

    const buffer = readFile(resolvedPath);
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '无法读取有效的文档二进制内容');
    }
    if (buffer.length > maxBytes) {
      throw new WorkbenchError(ERROR_CODES.PAYLOAD_TOO_LARGE, `文档体积超过 ${Math.round(maxBytes / (1024 * 1024))} MiB 上限`);
    }

    const ext = extname(resolvedPath).toLowerCase();
    const isOle2 = buffer.length >= 8 && buffer.subarray(0, 8).equals(OLE2_MAGIC);

    if (ext !== '.docx' && ext !== '.doc' && ext !== '.pdf') {
      throw new WorkbenchError(
        ERROR_CODES.BAD_REQUEST,
        'forge_workbench_doc_inspect 仅支持 .docx、.doc 与 .pdf 文档；独立图片请调用 read_image，纯文本/Markdown 请调用 read',
      );
    }

    let effectiveKind = ext.slice(1); // 'docx' | 'doc' | 'pdf'
    if (ext === '.docx') {
      if (isOle2) {
        // 兼容常见「旧版 OLE2 .doc 被人为改后缀为 .docx」的场景，直接原生解析
        effectiveKind = 'doc';
      } else if (buffer.length < 22 || buffer.readUInt32LE(0) !== ZIP_LOCAL_SIG) {
        throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '文件不是有效的 .docx（缺少 ZIP/PK 文件头）');
      }
    } else if (ext === '.pdf') {
      const headLatin = buffer.subarray(0, Math.min(1024, buffer.length)).toString('latin1');
      if (!headLatin.includes('%PDF-')) {
        throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '文件不是有效的 .pdf（缺少 %PDF- 文件头）');
      }
    } else if (ext === '.doc') {
      // 兼容少数「新版 OOXML .docx 被误命名为 .doc」的场景
      if (buffer.length >= 22 && buffer.readUInt32LE(0) === ZIP_LOCAL_SIG) {
        effectiveKind = 'docx';
      } else {
        effectiveKind = 'doc';
      }
    }

    const maxImagesCap = Number.isInteger(rawMaxImages)
      ? Math.min(maxImages, Math.max(0, rawMaxImages))
      : maxImages;
    const maxCharsCap = Number.isInteger(rawMaxChars)
      ? Math.min(MAX_CHARS_LIMIT, Math.max(MIN_CHARS_LIMIT, rawMaxChars))
      : defaultMaxChars;

    const rawResult = effectiveKind === 'docx'
      ? inspectDocx(buffer, { extractImages: extractImages !== false, maxImagesCap })
      : (effectiveKind === 'doc'
        ? inspectLegacyDoc(buffer, { extractImages: extractImages !== false, maxImagesCap })
        : inspectPdf(buffer, { extractImages: extractImages !== false, maxImagesCap }));

    const { sections: cappedSections, textTruncated } = applyTextBudget(rawResult.sections, maxCharsCap);
    const { imageSummary, visionGuidance } = buildImageSummaryAndGuidance({
      sections: cappedSections,
      totalImageCount: rawResult.totalImageCount,
      extractedImageCount: rawResult.extractedImageCount,
      unsupportedImageCount: rawResult.unsupportedImageCount,
    });

    logger?.('workbench.doc.inspect', {
      format: rawResult.format,
      sectionCount: cappedSections.length,
      totalImageCount: rawResult.totalImageCount,
      extractedImageCount: rawResult.extractedImageCount,
      unsupportedImageCount: rawResult.unsupportedImageCount,
      textTruncated,
      outcome: 'ok',
    });

    return {
      ok: true,
      format: rawResult.format,
      byteSize: buffer.length,
      sectionCount: cappedSections.length,
      totalImageCount: rawResult.totalImageCount,
      extractedImageCount: rawResult.extractedImageCount,
      unsupportedImageCount: rawResult.unsupportedImageCount,
      imagesTruncated: rawResult.imagesTruncated,
      textTruncated,
      imageSummary,
      visionGuidance,
      warnings: rawResult.warnings,
      sections: cappedSections,
    };
  }

  return Object.freeze({
    inspectDocument,
  });
}
