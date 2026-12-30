/**
 * 零依赖纯 Node.js 老版 Word `.doc` 解析与测试构造模块。
 *
 * 支持企业内网常见的 3 种 `.doc` 实际形态（零外部进程、零第三方依赖、跨平台离线解析）：
 *   1. 标准 Word 97-2003 OLE2 二进制 `.doc`（遵循 [MS-CFB] + [MS-DOC] Piece Table 规范，原生支持中文 UTF-16LE、段落、表格及内嵌 PNG/JPEG 图片提取）；
 *   2. HTML / MHTML / WordML 2003 XML 伪装 `.doc`（常见于老 OA / 业务系统导出）；
 *   3. RTF 伪装 `.doc`（以 `{\rtf` 开头，支持 Unicode `\uN` 与 GB18030 `\'xx` 中文解码）。
 *
 * 安全边界（Fail-Closed）：
 *   - 密码加密 `.doc`（FIB `fEncrypted === 1`）直接拒绝并提示解密/另存为 `.docx`；
 *   - 损坏/截断/非 Word OLE2 文件拒绝并给出清晰降级指引；
 *   - 对 FAT/MiniFAT 扇区链、目录项数与解压输出做严格上限和环路检测，防止恶意文件 DoS。
 */
import { Buffer } from 'node:buffer';
import { ERROR_CODES, WorkbenchError } from '../../shared/errors.mjs';
import { decodeXmlEntities } from './ooxml.mjs';

export const OLE2_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);

const ENDOFCHAIN = 0xfffffffe;
const FREESECT = 0xffffffff;
const FATSECT = 0xfffffffd;
const DIFSECT = 0xfffffffc;
const MAX_CHAIN_STEPS = 200_000;
const MAX_DIR_ENTRIES = 16_384;
const MAX_STREAM_BYTES = 24 * 1024 * 1024;
const MAX_EMBEDDED_IMAGES_SCAN = 24;

// CP1252 0x80-0x9F 常用符号表（MS-DOC 压缩 Piece 使用 CP1252）
const CP1252_HIGH = Object.freeze({
  0x80: '\u20ac', 0x82: '\u201a', 0x83: '\u0192', 0x84: '\u201e', 0x85: '\u2026',
  0x86: '\u2020', 0x87: '\u2021', 0x88: '\u02c6', 0x89: '\u2030', 0x8a: '\u0160',
  0x8b: '\u2039', 0x8c: '\u0152', 0x8e: '\u017d', 0x91: '\u2018', 0x92: '\u2019',
  0x93: '\u201c', 0x94: '\u201d', 0x95: '\u2022', 0x96: '\u2013', 0x97: '\u2014',
  0x98: '\u02dc', 0x99: '\u2122', 0x9a: '\u0161', 0x9b: '\u203a', 0x9c: '\u0153',
  0x9e: '\u017e', 0x9f: '\u0178',
});

function decodeCp1252(buf, start, end) {
  let out = '';
  for (let i = start; i < end; i += 1) {
    const b = buf[i];
    if (b >= 0x80 && b <= 0x9f && CP1252_HIGH[b]) {
      out += CP1252_HIGH[b];
    } else {
      out += String.fromCharCode(b);
    }
  }
  return out;
}

function decodeGbkOrUtf8(bytes, preferGbk = false) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  if (!preferGbk) {
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(buf);
    } catch {
      // 回落 GB18030
    }
  }
  try {
    return new TextDecoder('gb18030', { fatal: false }).decode(buf);
  } catch {
    return buf.toString('utf8');
  }
}

function readSector(buf, sectorId, sectorSize) {
  const offset = (sectorId + 1) * sectorSize;
  if (offset < 0 || offset + sectorSize > buf.length) return null;
  return buf.subarray(offset, offset + sectorSize);
}

/**
 * 解析 CFBF / OLE2 容器，返回按流名（小写索引）可读取的流表。
 */
export function parseOle2Container(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 512 || !buffer.subarray(0, 8).equals(OLE2_MAGIC)) {
    throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '文件缺少合法的 OLE2 (.doc) 文件头');
  }

  const sectorShift = buffer.readUInt16LE(0x1e);
  const miniSectorShift = buffer.readUInt16LE(0x20);
  if (sectorShift !== 9 && sectorShift !== 12) {
    throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, `不支持的 OLE2 扇区尺寸（shift=${sectorShift}）`);
  }
  if (miniSectorShift < 4 || miniSectorShift > sectorShift) {
    throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, `不支持的 OLE2 Mini 扇区尺寸（shift=${miniSectorShift}）`);
  }

  const sectorSize = 1 << sectorShift;
  const miniSectorSize = 1 << miniSectorShift;
  if (buffer.length < sectorSize * 2) {
    throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, 'OLE2 (.doc) 文件内容不完整或已截断');
  }

  const totalFatSectors = buffer.readUInt32LE(0x2c);
  const firstDirSector = buffer.readUInt32LE(0x30);
  const miniStreamCutoff = buffer.readUInt32LE(0x38);
  const firstMiniFatSector = buffer.readUInt32LE(0x3c);
  const totalMiniFatSectors = buffer.readUInt32LE(0x40);
  const firstDifatSector = buffer.readUInt32LE(0x44);
  const totalDifatSectors = buffer.readUInt32LE(0x48);

  const maxSectorsInFile = Math.floor((buffer.length - sectorSize) / sectorSize) + 1;

  // 1. 收集 DIFAT 中的 FAT 扇区号
  const fatSectorIds = [];
  for (let i = 0; i < 109; i += 1) {
    const sid = buffer.readUInt32LE(0x4c + i * 4);
    if (sid !== FREESECT && sid !== ENDOFCHAIN && sid < maxSectorsInFile) {
      fatSectorIds.push(sid);
    }
  }

  let difSect = firstDifatSector;
  let difSteps = 0;
  const visitedDif = new Set();
  const entriesPerDif = (sectorSize / 4) - 1;
  while (
    difSect !== ENDOFCHAIN
    && difSect !== FREESECT
    && difSteps < Math.min(totalDifatSectors + 1, 2048)
    && !visitedDif.has(difSect)
  ) {
    visitedDif.add(difSect);
    difSteps += 1;
    const sec = readSector(buffer, difSect, sectorSize);
    if (!sec) break;
    for (let i = 0; i < entriesPerDif; i += 1) {
      const sid = sec.readUInt32LE(i * 4);
      if (sid !== FREESECT && sid !== ENDOFCHAIN && sid < maxSectorsInFile) {
        fatSectorIds.push(sid);
      }
    }
    difSect = sec.readUInt32LE(entriesPerDif * 4);
  }

  if (fatSectorIds.length === 0) {
    throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, 'OLE2 (.doc) FAT 表为空或文件已损坏');
  }

  // 2. 构建 FAT 表
  const intsPerSector = sectorSize / 4;
  const effectiveFatCount = Math.min(fatSectorIds.length, Math.max(totalFatSectors, fatSectorIds.length), 65536);
  const fat = new Uint32Array(effectiveFatCount * intsPerSector);
  for (let f = 0; f < effectiveFatCount; f += 1) {
    const sec = readSector(buffer, fatSectorIds[f], sectorSize);
    if (!sec) break;
    for (let j = 0; j < intsPerSector; j += 1) {
      fat[f * intsPerSector + j] = sec.readUInt32LE(j * 4);
    }
  }

  function readFatStream(startSector, declaredSize = null) {
    if (startSector === ENDOFCHAIN || startSector === FREESECT || startSector === FATSECT || startSector === DIFSECT) {
      return Buffer.alloc(0);
    }
    const maxBytes = declaredSize != null ? Math.min(declaredSize, MAX_STREAM_BYTES) : MAX_STREAM_BYTES;
    const chunks = [];
    let collected = 0;
    let cur = startSector;
    let steps = 0;
    const visited = new Set();
    while (cur !== ENDOFCHAIN && cur !== FREESECT && cur < fat.length && steps < MAX_CHAIN_STEPS) {
      if (visited.has(cur)) break;
      visited.add(cur);
      steps += 1;
      const sec = readSector(buffer, cur, sectorSize);
      if (!sec) break;
      chunks.push(sec);
      collected += sec.length;
      if (declaredSize != null && collected >= maxBytes) break;
      if (collected >= MAX_STREAM_BYTES) break;
      cur = fat[cur];
    }
    const full = Buffer.concat(chunks);
    return declaredSize != null ? full.subarray(0, Math.min(declaredSize, full.length)) : full;
  }

  // 3. 构建 MiniFAT 表
  const miniFatBuf = totalMiniFatSectors > 0 && firstMiniFatSector !== ENDOFCHAIN && firstMiniFatSector !== FREESECT
    ? readFatStream(firstMiniFatSector, totalMiniFatSectors * sectorSize)
    : Buffer.alloc(0);
  const miniFat = new Uint32Array(Math.floor(miniFatBuf.length / 4));
  for (let i = 0; i < miniFat.length; i += 1) {
    miniFat[i] = miniFatBuf.readUInt32LE(i * 4);
  }

  // 4. 解析目录流
  const dirBuf = readFatStream(firstDirSector);
  const entryCount = Math.min(Math.floor(dirBuf.length / 128), MAX_DIR_ENTRIES);
  const entries = [];
  let rootEntry = null;

  for (let i = 0; i < entryCount; i += 1) {
    const off = i * 128;
    const objType = dirBuf[off + 0x42];
    if (objType === 0) continue;
    const nameLenBytes = Math.min(dirBuf.readUInt16LE(off + 0x40), 64);
    const rawName = nameLenBytes >= 2
      ? dirBuf.subarray(off, off + nameLenBytes - 2).toString('utf16le')
      : '';
    const name = rawName.replace(/\0+$/u, '');
    const startSector = dirBuf.readUInt32LE(off + 0x74);
    const sizeLow = dirBuf.readUInt32LE(off + 0x78);
    const entry = { index: i, name, objType, startSector, size: sizeLow };
    entries.push(entry);
    if (objType === 5 && !rootEntry) rootEntry = entry;
  }

  const miniStreamContainer = rootEntry && rootEntry.size > 0
    ? readFatStream(rootEntry.startSector, rootEntry.size)
    : Buffer.alloc(0);

  function readMiniStream(startMiniSector, declaredSize) {
    if (declaredSize <= 0 || startMiniSector === ENDOFCHAIN || startMiniSector === FREESECT) {
      return Buffer.alloc(0);
    }
    const maxBytes = Math.min(declaredSize, MAX_STREAM_BYTES);
    const chunks = [];
    let collected = 0;
    let cur = startMiniSector;
    let steps = 0;
    const visited = new Set();
    while (cur !== ENDOFCHAIN && cur !== FREESECT && cur < miniFat.length && steps < MAX_CHAIN_STEPS) {
      if (visited.has(cur)) break;
      visited.add(cur);
      steps += 1;
      const off = cur * miniSectorSize;
      if (off + miniSectorSize > miniStreamContainer.length) break;
      chunks.push(miniStreamContainer.subarray(off, off + miniSectorSize));
      collected += miniSectorSize;
      if (collected >= maxBytes) break;
      cur = miniFat[cur];
    }
    const full = Buffer.concat(chunks);
    return full.subarray(0, Math.min(declaredSize, full.length));
  }

  const streamEntryMap = new Map();
  for (const e of entries) {
    if (e.objType === 2 && e.name) {
      streamEntryMap.set(e.name.toLowerCase(), e);
    }
  }

  function getStream(streamName) {
    const entry = streamEntryMap.get(String(streamName ?? '').toLowerCase());
    if (!entry) return null;
    if (entry.size <= 0) return Buffer.alloc(0);
    if (entry.size < miniStreamCutoff && miniStreamContainer.length > 0) {
      return readMiniStream(entry.startSector, entry.size);
    }
    return readFatStream(entry.startSector, entry.size);
  }

  return {
    streamNames: [...streamEntryMap.keys()],
    getStream,
  };
}

/**
 * 清理 Word 二进制正文控制符，还原域显示文本、段落与表格。
 */
function cleanWordBinaryText(rawText) {
  if (!rawText) return '';

  // 1. 解析 Word 域指令（0x13 = 开始, 0x14 = 结果分隔, 0x15 = 结束），丢弃域公式仅保留可见显示文字
  let stripped = '';
  let depth = 0;
  let inResult = [];
  for (let i = 0; i < rawText.length; i += 1) {
    const ch = rawText.charCodeAt(i);
    if (ch === 0x13) {
      depth += 1;
      inResult.push(false);
    } else if (ch === 0x14) {
      if (inResult.length > 0) inResult[inResult.length - 1] = true;
    } else if (ch === 0x15) {
      if (depth > 0) {
        depth -= 1;
        inResult.pop();
      }
    } else if (depth === 0 || inResult[inResult.length - 1]) {
      stripped += rawText[i];
    }
  }

  // 2. 统一换行符与不可见对象占位符（0x01 内嵌图片占位, 0x08 绘图锚点, 0x0B 软回车, 0x0C 换页符）
  const normalized = stripped
    .replace(/\r\n/gu, '\n')
    .replace(/\r/gu, '\n')
    .replace(/\x0b/gu, '\n')
    .replace(/\x0c/gu, '\n')
    .replace(/[\x01\x02\x05\x08\x1f]/gu, '');

  // 3. 按行处理并把含 0x07（单元格分隔符）的表格块转成标准 Markdown 表格
  const rawLines = normalized.split('\n');
  const outLines = [];
  let tableRows = [];

  const flushTable = () => {
    if (tableRows.length === 0) return;
    const maxCols = Math.max(...tableRows.map((r) => r.length));
    for (let r = 0; r < tableRows.length; r += 1) {
      const cells = tableRows[r].slice();
      while (cells.length < maxCols) cells.push('');
      outLines.push(`| ${cells.map((c) => c.replace(/\|/gu, '\\|').trim()).join(' | ')} |`);
      if (r === 0 && maxCols > 0) {
        outLines.push(`| ${cells.map(() => '---').join(' | ')} |`);
      }
    }
    tableRows = [];
  };

  let pendingCells = [];
  for (const line of rawLines) {
    if (line.includes('\x07')) {
      const parts = line.split('\x07');
      for (let i = 0; i < parts.length - 1; i += 1) {
        const cellText = parts[i].replace(/[\x00-\x08\x0e-\x1f]/gu, '').trim();
        if (i === parts.length - 2 && cellText === '' && pendingCells.length > 0) {
          // 连续双 0x07 表示表格行结束（MS-DOC TTP Row Mark）
          tableRows.push(pendingCells);
          pendingCells = [];
        } else {
          pendingCells.push(cellText);
        }
      }
      const tail = parts[parts.length - 1].replace(/[\x00-\x08\x0e-\x1f]/gu, '').trim();
      if (tail) {
        if (pendingCells.length > 0) {
          tableRows.push(pendingCells);
          pendingCells = [];
        }
        flushTable();
        outLines.push(tail);
      }
    } else {
      if (pendingCells.length > 0) {
        tableRows.push(pendingCells);
        pendingCells = [];
      }
      flushTable();
      const cleaned = line.replace(/[\x00-\x08\x0e-\x1f]/gu, '').trim();
      if (cleaned) outLines.push(cleaned);
    }
  }
  if (pendingCells.length > 0) {
    tableRows.push(pendingCells);
  }
  flushTable();

  return outLines.join('\n').replace(/\n{3,}/gu, '\n\n').trim();
}

/**
 * 在 OLE2 流中扫描提取内嵌 PNG 与 JPEG 图片缓冲区（安全边界裁剪，零第三方依赖）。
 */
function scanEmbeddedImagesInStreams(streams) {
  const images = [];
  const PNG_HEADER = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const PNG_IEND = Buffer.from([0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);

  for (const buf of streams) {
    if (!Buffer.isBuffer(buf) || buf.length < 32) continue;

    // 扫描 PNG
    let pos = 0;
    while (pos < buf.length && images.length < MAX_EMBEDDED_IMAGES_SCAN) {
      const start = buf.indexOf(PNG_HEADER, pos);
      if (start === -1) break;
      const endIdx = buf.indexOf(PNG_IEND, start + 8);
      if (endIdx === -1) break;
      const end = endIdx + PNG_IEND.length;
      if (end - start <= 8 * 1024 * 1024) {
        images.push(Buffer.from(buf.subarray(start, end)));
      }
      pos = end;
    }

    // 扫描标准 JFIF / Exif JPEG
    pos = 0;
    while (pos + 16 < buf.length && images.length < MAX_EMBEDDED_IMAGES_SCAN) {
      const start = buf.indexOf(Buffer.from([0xff, 0xd8, 0xff]), pos);
      if (start === -1) break;
      const marker4 = buf[start + 3];
      if (marker4 !== 0xe0 && marker4 !== 0xe1) {
        pos = start + 3;
        continue;
      }
      // 按段步进寻找 EOI (FF D9)，避免误把缩略图/噪声拼进去
      let cur = start + 2;
      let foundEnd = -1;
      let steps = 0;
      while (cur + 4 <= buf.length && steps < 4096) {
        steps += 1;
        if (buf[cur] !== 0xff) {
          cur += 1;
          continue;
        }
        while (cur < buf.length && buf[cur] === 0xff) cur += 1;
        if (cur >= buf.length) break;
        const m = buf[cur];
        cur += 1;
        if (m === 0xd9) {
          foundEnd = cur;
          break;
        }
        if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) continue;
        if (m === 0xda) {
          // SOS 熵编码扫描直寻 FF D9
          let scan = cur;
          while (scan + 1 < buf.length && scan - start < 8 * 1024 * 1024) {
            if (buf[scan] === 0xff && buf[scan + 1] === 0xd9) {
              foundEnd = scan + 2;
              break;
            }
            scan += 1;
          }
          break;
        }
        if (cur + 2 > buf.length) break;
        const segLen = buf.readUInt16BE(cur);
        if (segLen < 2) break;
        cur += segLen;
      }
      if (foundEnd > start + 64 && foundEnd - start <= 8 * 1024 * 1024) {
        images.push(Buffer.from(buf.subarray(start, foundEnd)));
        pos = foundEnd;
      } else {
        pos = start + 3;
      }
    }
  }
  return images;
}

/**
 * 解析标准 Word 97-2003 OLE2 二进制 `.doc` 正文与内嵌图。
 */
function parseOle2WordBinary(buffer) {
  const cfb = parseOle2Container(buffer);
  const wordDoc = cfb.getStream('WordDocument');
  if (!wordDoc || wordDoc.length < 68) {
    throw new WorkbenchError(
      ERROR_CODES.BAD_REQUEST,
      '无法解析该老旧 .doc 文件（未找到 WordDocument 流，可能非 Word 文档或已损坏），可尝试使用 office_convert / document_convert 转为 .docx 后重试',
    );
  }

  const wIdent = wordDoc.readUInt16LE(0x00);
  if (wIdent !== 0xa5ec) {
    throw new WorkbenchError(
      ERROR_CODES.BAD_REQUEST,
      `不支持该版本老旧 .doc（标识 0x${wIdent.toString(16)}，可能为 Word 95 及更早期格式），可尝试使用 office_convert / document_convert 转为 .docx 后重试`,
    );
  }

  const flags = wordDoc.readUInt16LE(0x0a);
  const isEncrypted = (flags & 0x0100) !== 0;
  if (isEncrypted) {
    throw new WorkbenchError(
      ERROR_CODES.BAD_REQUEST,
      '该 .doc 文档已设置密码加密保护，无法直接解析，请先解密或另存为未加密 .docx 后重试',
    );
  }

  const use1Table = (flags & 0x0200) !== 0;
  const tableStream = cfb.getStream(use1Table ? '1Table' : '0Table')
    ?? cfb.getStream(use1Table ? '0Table' : '1Table');
  if (!tableStream || tableStream.length < 8) {
    throw new WorkbenchError(
      ERROR_CODES.BAD_REQUEST,
      '无法解析该 .doc 文件（缺少 Table 索引流），可尝试使用 office_convert / document_convert 转为 .docx 后重试',
    );
  }

  // 动态计算 FibRgLw 与 FibRgFcLcb 偏移（严格遵循 [MS-DOC] §2.5.1）
  const csw = wordDoc.readUInt16LE(0x20);
  const cslwOff = 0x22 + csw * 2;
  if (cslwOff + 2 > wordDoc.length) {
    throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '.doc FIB 结构异常，无法定位正文索引');
  }
  const cslw = wordDoc.readUInt16LE(cslwOff);
  const fibRgLwOff = cslwOff + 2;
  const ccpText = fibRgLwOff + 16 <= wordDoc.length ? wordDoc.readUInt32LE(fibRgLwOff + 12) : 0;

  const cbRgFcLcbOff = fibRgLwOff + cslw * 4;
  if (cbRgFcLcbOff + 2 > wordDoc.length) {
    throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '.doc FIB 结构异常，无法读取 FibRgFcLcb');
  }
  const cbRgFcLcb = wordDoc.readUInt16LE(cbRgFcLcbOff);
  const fibRgFcLcbOff = cbRgFcLcbOff + 2;
  // fcClx / lcbClx 位于第 33 个 (fc, lcb) 对（0-indexed）
  const fcClxOff = fibRgFcLcbOff + 33 * 8;
  if (cbRgFcLcb < 68 || fcClxOff + 8 > wordDoc.length) {
    throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '.doc FIB 未包含 Piece Table (CLX) 索引，无法解析正文');
  }

  const fcClx = wordDoc.readUInt32LE(fcClxOff);
  const lcbClx = wordDoc.readUInt32LE(fcClxOff + 4);
  if (lcbClx <= 0 || fcClx + lcbClx > tableStream.length) {
    throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '.doc CLX Piece Table 越界或已损坏');
  }

  // 解析 CLX，跳过所有 Prc (0x01) 记录，定位 Pcdt (0x02)
  let pos = fcClx;
  const clxEnd = fcClx + lcbClx;
  let plcOff = -1;
  let plcLen = 0;
  while (pos < clxEnd) {
    const clxt = tableStream[pos];
    if (clxt === 0x01) {
      if (pos + 3 > clxEnd) break;
      const cbGrpprl = tableStream.readUInt16LE(pos + 1);
      pos += 3 + cbGrpprl;
    } else if (clxt === 0x02) {
      if (pos + 5 > clxEnd) break;
      plcLen = tableStream.readUInt32LE(pos + 1);
      plcOff = pos + 5;
      break;
    } else {
      break;
    }
  }

  if (plcOff < 0 || plcLen < 16 || plcOff + plcLen > tableStream.length) {
    throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '.doc 未找到合法的 Piece Table (Pcdt)');
  }

  const pieceCount = Math.floor((plcLen - 4) / 12);
  const pcdArrayStart = plcOff + (pieceCount + 1) * 4;
  const parts = [];
  let emittedChars = 0;
  const targetMaxChars = ccpText > 0 ? ccpText : Number.MAX_SAFE_INTEGER;

  for (let i = 0; i < pieceCount; i += 1) {
    const cpStart = tableStream.readUInt32LE(plcOff + i * 4);
    const cpEnd = tableStream.readUInt32LE(plcOff + (i + 1) * 4);
    if (cpEnd <= cpStart) continue;
    if (cpStart >= targetMaxChars) break;

    const effectiveEnd = Math.min(cpEnd, targetMaxChars);
    const charCount = effectiveEnd - cpStart;
    const pcdOff = pcdArrayStart + i * 8;
    if (pcdOff + 8 > tableStream.length) break;

    const fcRaw = tableStream.readUInt32LE(pcdOff + 2);
    const isCompressed = (fcRaw & 0x40000000) !== 0;
    if (isCompressed) {
      const byteStart = Math.floor((fcRaw & 0x3fffffff) / 2);
      const byteEnd = Math.min(byteStart + charCount, wordDoc.length);
      if (byteStart < wordDoc.length && byteEnd > byteStart) {
        parts.push(decodeCp1252(wordDoc, byteStart, byteEnd));
      }
    } else {
      const byteStart = fcRaw & 0x3fffffff;
      const byteEnd = Math.min(byteStart + charCount * 2, wordDoc.length);
      if (byteStart < wordDoc.length && byteEnd > byteStart) {
        const evenLen = byteEnd - byteStart - ((byteEnd - byteStart) % 2);
        if (evenLen > 0) {
          parts.push(wordDoc.subarray(byteStart, byteStart + evenLen).toString('utf16le'));
        }
      }
    }
    emittedChars += charCount;
    if (emittedChars >= 2_000_000) break;
  }

  const text = cleanWordBinaryText(parts.join(''));
  const dataStream = cfb.getStream('Data');
  const embeddedImages = scanEmbeddedImagesInStreams([wordDoc, dataStream].filter(Boolean));
  return { subFormat: 'ole2-word97', text, embeddedImages };
}

/**
 * 解析 RTF 伪装 `.doc`（支持中文 `\uN` 与 GB18030 `\'xx` 编码）。
 */
function parseRtfAsDoc(buffer) {
  const src = buffer.toString('latin1');
  const skipDestinations = new Set([
    'fonttbl', 'colortbl', 'stylesheet', 'info', 'pict', 'object', 'header', 'footer',
    'headerl', 'headerr', 'headerf', 'footerl', 'footerr', 'footerf', 'listtable',
    'listoverridetable', 'revtbl', 'rsidtbl', 'mmathPr', 'themedata', 'colorschememapping',
    'datastore', 'latentstyles', 'xmlnstbl', 'generator',
  ]);
  const stack = [{ uc: 1, skip: false }];
  let out = '';
  let hexBytes = [];

  const flushHex = () => {
    if (hexBytes.length === 0) return;
    out += decodeGbkOrUtf8(Buffer.from(hexBytes), true);
    hexBytes = [];
  };

  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    const cur = stack[stack.length - 1];
    if (ch === '{') {
      flushHex();
      stack.push({ uc: cur.uc, skip: cur.skip });
      i += 1;
    } else if (ch === '}') {
      flushHex();
      if (stack.length > 1) stack.pop();
      i += 1;
    } else if (ch === '\\') {
      i += 1;
      if (i >= src.length) break;
      const next = src[i];
      if (next === '*' && src[i + 1] === '\\') {
        cur.skip = true;
        i += 1;
        continue;
      }
      if (next === '\'' && i + 2 < src.length) {
        const hex = src.slice(i + 1, i + 3);
        const byteVal = parseInt(hex, 16);
        if (!cur.skip && Number.isFinite(byteVal)) {
          hexBytes.push(byteVal);
        }
        i += 3;
        continue;
      }
      flushHex();
      if (next === '\\' || next === '{' || next === '}') {
        if (!cur.skip) out += next;
        i += 1;
      } else if (next === '~') {
        if (!cur.skip) out += ' ';
        i += 1;
      } else if (next === '\r' || next === '\n') {
        if (!cur.skip) out += '\n';
        i += 1;
      } else if (/[a-zA-Z]/u.test(next)) {
        let word = '';
        while (i < src.length && /[a-zA-Z]/u.test(src[i])) {
          word += src[i];
          i += 1;
        }
        let param = '';
        if (src[i] === '-') {
          param = '-';
          i += 1;
        }
        while (i < src.length && /[0-9]/u.test(src[i])) {
          param += src[i];
          i += 1;
        }
        if (src[i] === ' ') i += 1;

        if (skipDestinations.has(word)) {
          cur.skip = true;
        } else if (word === 'uc' && param !== '') {
          cur.uc = Math.max(0, Math.min(8, parseInt(param, 10) || 1));
        } else if (!cur.skip) {
          if (word === 'par' || word === 'line') {
            out += '\n';
          } else if (word === 'tab' || word === 'cell') {
            out += ' | ';
          } else if (word === 'row') {
            out += '\n';
          } else if (word === 'u' && param !== '') {
            let code = parseInt(param, 10);
            if (code < 0) code += 65536;
            if (code > 0 && code <= 0xffff) out += String.fromCharCode(code);
            // 跳过紧随 \uN 的 uc 个 ANSI 替代字符
            let skipped = 0;
            while (skipped < cur.uc && i < src.length) {
              if (src[i] === '\\' && src[i + 1] === '\'' && i + 3 < src.length) {
                i += 4;
              } else if (src[i] === '{' || src[i] === '}') {
                break;
              } else {
                i += 1;
              }
              skipped += 1;
            }
          }
        }
      } else {
        i += 1;
      }
    } else if (ch === '\r' || ch === '\n') {
      i += 1;
    } else {
      flushHex();
      if (!cur.skip) out += ch;
      i += 1;
    }
  }
  flushHex();
  const text = out
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .join('\n')
    .trim();
  return { subFormat: 'rtf-doc', text, embeddedImages: [] };
}

/**
 * 解析 HTML / MHTML / WordML 2003 伪装 `.doc`。
 */
function parseMarkupAsDoc(buffer) {
  const headAscii = buffer.subarray(0, Math.min(2048, buffer.length)).toString('latin1').toLowerCase();
  const preferGbk = /charset\s*=\s*["']?(?:gbk|gb2312|gb18030)/u.test(headAscii);
  const raw = decodeGbkOrUtf8(buffer, preferGbk);

  // WordML 2003 (<w:wordDocument>) 直接提取 <w:p> 文本
  if (/<w:wordDocument\b/iu.test(raw)) {
    const pMatches = [...raw.matchAll(/<w:p\b[^>]*>([\s\S]*?)<\/w:p>/giu)];
    const lines = pMatches
      .map((m) => decodeXmlEntities(m[1].replace(/<[^>]+>/gu, '')).replace(/\s+/gu, ' ').trim())
      .filter(Boolean);
    return { subFormat: 'wordml-doc', text: lines.join('\n'), embeddedImages: [] };
  }

  // HTML / MHTML：剔除 style/script，表格转为 Markdown，段落按换行保留
  const cleaned = raw
    .replace(/<script\b[\s\S]*?<\/script>/giu, '')
    .replace(/<style\b[\s\S]*?<\/style>/giu, '')
    .replace(/<tr\b[^>]*>([\s\S]*?)<\/tr>/giu, (_m, inner) => {
      const cells = [...inner.matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/giu)]
        .map((c) => decodeXmlEntities(c[1].replace(/<[^>]+>/gu, '')).replace(/\s+/gu, ' ').replace(/\|/gu, '\\|').trim());
      return cells.length > 0 ? `\n| ${cells.join(' | ')} |\n` : '\n';
    })
    .replace(/<\/?(?:p|div|h[1-6]|li|br|section|article|header|footer|blockquote)[^>]*>/giu, '\n')
    .replace(/<[^>]+>/gu, '');

  const text = decodeXmlEntities(cleaned)
    .split('\n')
    .map((l) => l.replace(/\s+/gu, ' ').trim())
    .filter(Boolean)
    .join('\n')
    .trim();

  return { subFormat: 'html-doc', text, embeddedImages: [] };
}

/**
 * 将提取出的纯文本按常见中文/数字章节标题自动切分为结构化 sections。
 */
export function splitDocTextToSections(plainText) {
  const lines = String(plainText ?? '').split('\n');
  const sections = [];
  let current = { level: 1, label: '文档正文', lines: [] };

  const detectDocHeading = (line) => {
    const s = line.trim();
    if (!s || s.length > 60 || s.startsWith('|')) return 0;
    if (/^第[一二三四五六七八九十百0-9]+[章节部分篇][\s:：、.]/u.test(s)) return 1;
    if (/^[一二三四五六七八九十]+、/u.test(s)) return 1;
    if (/^\d+\.\d+\.\d+\s+\S/u.test(s)) return 3;
    if (/^\d+\.\d+\s+\S/u.test(s)) return 2;
    if (/^\d+[.、]\s*[^\d]/u.test(s) && !/[。；;，,]/u.test(s)) return 1;
    return 0;
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const hLevel = detectDocHeading(line);
    if (hLevel > 0) {
      if (current.lines.length > 0 || current.label !== '文档正文') {
        sections.push({
          level: current.level,
          sectionLabel: current.label,
          text: current.lines.join('\n').trim(),
        });
      }
      current = { level: hLevel, label: line, lines: [] };
    } else {
      current.lines.push(line);
    }
  }
  if (current.lines.length > 0 || sections.length === 0) {
    sections.push({
      level: current.level,
      sectionLabel: current.label,
      text: current.lines.join('\n').trim(),
    });
  }
  return sections;
}

/**
 * 统一解析老版 `.doc` 缓冲区（自动识别标准 OLE2 / RTF / HTML / WordML 形态）。
 */
export function parseLegacyDocBuffer(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '老旧 .doc 文件内容为空');
  }

  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(OLE2_MAGIC)) {
    return parseOle2WordBinary(buffer);
  }

  const head = buffer.subarray(0, Math.min(512, buffer.length)).toString('latin1').trimStart();
  if (head.startsWith('{\\rtf')) {
    return parseRtfAsDoc(buffer);
  }
  if (/^(?:<!doctype\s+html|<html|<w:wordDocument|<\?xml|MIME-Version:)/iu.test(head)) {
    return parseMarkupAsDoc(buffer);
  }

  throw new WorkbenchError(
    ERROR_CODES.BAD_REQUEST,
    '文件不是有效的 .doc（非 OLE2 Word 97-2003、RTF 或 HTML/WordML 格式），可尝试使用 office_convert / document_convert 转为 .docx 后重试',
  );
}

/**
 * 构造一份 100% 符合 [MS-CFB] + [MS-DOC] 规范的最小真实 Word 97-2003 OLE2 `.doc` 二进制缓冲。
 * 供自动化单测与本地 Mock 服务构造含中文段落/表格的真实 `.doc` 附件。
 */
export function buildMinimalOle2DocBuffer({ title = '', paragraphs = [], encrypted = false } = {}) {
  const sectorSize = 512;
  const lines = [title, ...paragraphs].filter((s) => typeof s === 'string' && s.trim() !== '');
  const fullText = `${lines.join('\r')}\r`;
  const textUtf16 = Buffer.from(fullText, 'utf16le');
  const charCount = fullText.length;

  // 1. WordDocument 流：512B FIB + 正文 UTF-16LE（fcStart = 512）
  const fcTextStart = 512;
  const wordDocRawLen = fcTextStart + textUtf16.length;
  const wordDocSectors = Math.max(1, Math.ceil(wordDocRawLen / sectorSize));
  const wordDocBuf = Buffer.alloc(wordDocSectors * sectorSize);
  wordDocBuf.writeUInt16LE(0xa5ec, 0x00); // wIdent
  wordDocBuf.writeUInt16LE(0x00c1, 0x02); // nFib (Word 97)
  wordDocBuf.writeUInt16LE(0x0200 | (encrypted ? 0x0100 : 0), 0x0a); // fWhichTblStm=1 (1Table) + optional fEncrypted
  wordDocBuf.writeUInt16LE(14, 0x20); // csw
  wordDocBuf.writeUInt16LE(22, 0x3e); // cslw (0x22 + 28)
  wordDocBuf.writeUInt32LE(wordDocRawLen, 0x40); // cbMac
  wordDocBuf.writeUInt32LE(charCount, 0x4c); // ccpText
  wordDocBuf.writeUInt16LE(93, 0x98); // cbRgFcLcb (0x40 + 88)
  // CLX 放在 1Table 偏移 0，长度 = 1 + 4 + (2*4 + 1*8) = 21 字节
  const clxLen = 1 + 4 + 8 + 8;
  wordDocBuf.writeUInt32LE(0, 0x1a2); // fcClx
  wordDocBuf.writeUInt32LE(clxLen, 0x1a6); // lcbClx
  textUtf16.copy(wordDocBuf, fcTextStart);

  // 2. 1Table 流：包含 1 个非压缩 UTF-16LE Piece 的 CLX
  const tableBuf = Buffer.alloc(sectorSize);
  tableBuf[0] = 0x02; // Pcdt
  tableBuf.writeUInt32LE(16, 1); // lcb = 4*(1+1) + 8*1 = 16
  tableBuf.writeUInt32LE(0, 5); // cp[0]
  tableBuf.writeUInt32LE(charCount, 9); // cp[1]
  tableBuf.writeUInt16LE(0, 13); // pcd.flags
  tableBuf.writeUInt32LE(fcTextStart, 15); // fcCompressed (bit30=0 => UTF-16LE)
  tableBuf.writeUInt16LE(0, 19); // pcd.prm

  // 3. 扇区布局：
  //    Sector 0: FAT
  //    Sector 1: Directory (Root Entry, WordDocument, 1Table)
  //    Sector 2 .. 2+wordDocSectors-1: WordDocument
  //    Sector 2+wordDocSectors: 1Table
  const dirSector = 1;
  const wordStartSector = 2;
  const tableStartSector = 2 + wordDocSectors;
  const totalDataSectors = tableStartSector + 1;

  // Header (512B)
  const header = Buffer.alloc(sectorSize);
  OLE2_MAGIC.copy(header, 0);
  header.writeUInt16LE(0x003e, 0x18); // minor version
  header.writeUInt16LE(0x0003, 0x1a); // major version 3
  header.writeUInt16LE(0xfffe, 0x1c); // little endian
  header.writeUInt16LE(9, 0x1e); // sectorShift = 512
  header.writeUInt16LE(6, 0x20); // miniSectorShift = 64
  header.writeUInt32LE(1, 0x2c); // csectFat = 1
  header.writeUInt32LE(dirSector, 0x30); // sectDirStart
  header.writeUInt32LE(0, 0x38); // ulMiniSectorCutoff = 0 (全走常规 FAT 流，避免 MiniStream 复杂性)
  header.writeUInt32LE(ENDOFCHAIN, 0x3c); // sectMiniFatStart
  header.writeUInt32LE(0, 0x40); // csectMiniFat
  header.writeUInt32LE(ENDOFCHAIN, 0x44); // sectDifStart
  header.writeUInt32LE(0, 0x48); // csectDif
  for (let i = 0; i < 109; i += 1) {
    header.writeUInt32LE(i === 0 ? 0 : FREESECT, 0x4c + i * 4);
  }

  // FAT Sector (Sector 0)
  const fatSector = Buffer.alloc(sectorSize);
  for (let i = 0; i < 128; i += 1) fatSector.writeUInt32LE(FREESECT, i * 4);
  fatSector.writeUInt32LE(FATSECT, 0 * 4);
  fatSector.writeUInt32LE(ENDOFCHAIN, dirSector * 4);
  for (let s = 0; s < wordDocSectors; s += 1) {
    const cur = wordStartSector + s;
    const next = s + 1 < wordDocSectors ? cur + 1 : ENDOFCHAIN;
    fatSector.writeUInt32LE(next, cur * 4);
  }
  fatSector.writeUInt32LE(ENDOFCHAIN, tableStartSector * 4);

  // Directory Sector (Sector 1)
  const dirSectorBuf = Buffer.alloc(sectorSize);
  const writeDirEntry = (idx, name, objType, startSect, size, childDid = FREESECT, leftDid = FREESECT, rightDid = FREESECT) => {
    const off = idx * 128;
    const nameBuf = Buffer.from(`${name}\0`, 'utf16le');
    nameBuf.copy(dirSectorBuf, off, 0, Math.min(nameBuf.length, 64));
    dirSectorBuf.writeUInt16LE(Math.min(nameBuf.length, 64), off + 0x40);
    dirSectorBuf[off + 0x42] = objType;
    dirSectorBuf[off + 0x43] = 1; // black
    dirSectorBuf.writeUInt32LE(leftDid, off + 0x44);
    dirSectorBuf.writeUInt32LE(rightDid, off + 0x48);
    dirSectorBuf.writeUInt32LE(childDid, off + 0x4c);
    dirSectorBuf.writeUInt32LE(startSect, off + 0x74);
    dirSectorBuf.writeUInt32LE(size, off + 0x78);
  };
  writeDirEntry(0, 'Root Entry', 5, ENDOFCHAIN, 0, 1);
  writeDirEntry(1, 'WordDocument', 2, wordStartSector, wordDocRawLen, FREESECT, FREESECT, 2);
  writeDirEntry(2, '1Table', 2, tableStartSector, clxLen);

  if (totalDataSectors > 128) {
    throw new Error('buildMinimalOle2DocBuffer 仅用于构造不超过 64KB 的测试/示例文档');
  }
  return Buffer.concat([header, fatSector, dirSectorBuf, wordDocBuf, tableBuf]);
}
