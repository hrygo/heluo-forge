/**
 * Zero-dependency pure-Node ZIP reader (selective, bomb-guarded) and writer
 * for local OOXML preview and multi-attachment archive export.
 *
 * Uses only Node.js built-ins (`node:buffer`, `node:zlib`).
 */
import { Buffer } from 'node:buffer';
import { promisify } from 'node:util';
import { crc32, deflateRaw, deflateRawSync, inflateRawSync } from 'node:zlib';

const deflateRawAsync = promisify(deflateRaw);

const LOCAL_FILE_HEADER_SIG = 0x04034b50;
const CENTRAL_FILE_HEADER_SIG = 0x02014b50;
const END_OF_CENTRAL_DIR_SIG = 0x06054b50;
const LOCAL_HEADER_FIXED_BYTES = 30;
const CENTRAL_HEADER_FIXED_BYTES = 46;
const EOCD_FIXED_BYTES = 22;
const MAX_COMMENT_BYTES = 0xffff;
const UNSIGNED_MAX = 0xffffffff;
const FLAG_ENCRYPTED = 0x01;
const FLAG_STRONG_ENCRYPTED = 0x40;
const FLAG_UTF8 = 0x0800;
const METHOD_STORED = 0;
const METHOD_DEFLATED = 8;
const FILE_TYPE_MASK = 0o170000;
const REGULAR_FILE = 0o100000;
const DIRECTORY = 0o040000;

export const DEFAULT_OOXML_ZIP_LIMITS = Object.freeze({
  maxArchiveBytes: 25 * 1024 * 1024,
  maxEntries: 1024,
  maxEntryUncompressedBytes: 10 * 1024 * 1024,
  maxTotalUncompressedBytes: 40 * 1024 * 1024,
  maxCompressionRatio: 100,
});

export const MAX_ZIP_ARCHIVE_FILES = 50;
export const MAX_ZIP_ARCHIVE_TOTAL_BYTES = 100 * 1024 * 1024;

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/gu;
const RESERVED_FILENAME_CHARS_RE = /[\\/<>:"|?*]/gu;
const ALREADY_COMPRESSED_EXT_RE = /\.(?:png|jpe?g|webp|gif|avif|pdf|zip|gz|7z|rar|docx|xlsx|pptx|mp3|mp4|mov)$/iu;

export class ZipCodecError extends Error {
  /**
   * @param {'ZIP_CORRUPT' | 'ZIP_TOO_LARGE' | 'ZIP_ENCRYPTED' | 'ZIP_UNSUPPORTED'} code
   * @param {string} message
   */
  constructor(code, message) {
    super(`zip codec: ${message}`);
    this.name = 'ZipCodecError';
    this.code = code;
  }
}

function toUint8Buffer(input) {
  if (Buffer.isBuffer(input)) return input;
  if (input instanceof Uint8Array) return Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  if (input instanceof ArrayBuffer) return Buffer.from(input);
  throw new ZipCodecError('ZIP_CORRUPT', 'input must be a Buffer or Uint8Array');
}

function findEndOfCentralDirectory(buf) {
  if (buf.length < EOCD_FIXED_BYTES) {
    throw new ZipCodecError('ZIP_CORRUPT', 'archive smaller than EOCD record');
  }
  const last = buf.length - EOCD_FIXED_BYTES;
  const first = Math.max(0, last - MAX_COMMENT_BYTES);
  for (let offset = last; offset >= first; offset -= 1) {
    if (buf.readUInt32LE(offset) !== END_OF_CENTRAL_DIR_SIG) continue;
    const commentLen = buf.readUInt16LE(offset + 20);
    if (offset + EOCD_FIXED_BYTES + commentLen === buf.length) return offset;
  }
  throw new ZipCodecError('ZIP_CORRUPT', 'missing end of central directory record');
}

function normalizeArchiveMemberPath(rawName, isDir) {
  if (typeof rawName !== 'string' || rawName === '') {
    throw new ZipCodecError('ZIP_CORRUPT', 'empty member path');
  }
  if (rawName.includes('\0') || rawName.includes('\\')) {
    throw new ZipCodecError('ZIP_CORRUPT', 'unsafe member path separator');
  }
  if (rawName.startsWith('/')) {
    throw new ZipCodecError('ZIP_CORRUPT', 'absolute member path rejected');
  }
  const stripped = isDir && rawName.endsWith('/') ? rawName.slice(0, -1) : rawName;
  const parts = stripped.split('/');
  const normalized = [];
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i];
    if (i === 0 && part === '.' && parts.length > 1) continue;
    if (part === '' || part === '.' || part === '..') {
      throw new ZipCodecError('ZIP_CORRUPT', 'path traversal or empty segment rejected');
    }
    normalized.push(part);
  }
  if (normalized.length === 0) {
    throw new ZipCodecError('ZIP_CORRUPT', 'empty normalized member path');
  }
  return normalized.join('/');
}

/**
 * Open a ZIP buffer for bounded, selective entry extraction.
 * Unrequested entries (e.g., large embedded images inside `.docx`/`.pptx`) are never inflated.
 *
 * @param {Buffer | Uint8Array | ArrayBuffer} input
 * @param {Partial<typeof DEFAULT_OOXML_ZIP_LIMITS>} [limitsOverride]
 */
export function openZipArchive(input, limitsOverride = {}) {
  const limits = { ...DEFAULT_OOXML_ZIP_LIMITS, ...limitsOverride };
  const buf = toUint8Buffer(input);
  if (buf.length > limits.maxArchiveBytes) {
    throw new ZipCodecError('ZIP_TOO_LARGE', `archive exceeds ${limits.maxArchiveBytes} bytes`);
  }

  const eocdOffset = findEndOfCentralDirectory(buf);
  const diskNo = buf.readUInt16LE(eocdOffset + 4);
  const cdDiskNo = buf.readUInt16LE(eocdOffset + 6);
  if (diskNo !== 0 || cdDiskNo !== 0) {
    throw new ZipCodecError('ZIP_UNSUPPORTED', 'multi-disk archives are not supported');
  }
  const entryCount = buf.readUInt16LE(eocdOffset + 10);
  const cdSize = buf.readUInt32LE(eocdOffset + 12);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);
  if (entryCount === 0xffff || cdSize === UNSIGNED_MAX || cdOffset === UNSIGNED_MAX) {
    throw new ZipCodecError('ZIP_UNSUPPORTED', 'ZIP64 archives are not supported');
  }
  if (entryCount > limits.maxEntries) {
    throw new ZipCodecError('ZIP_TOO_LARGE', `entry count ${entryCount} exceeds limit ${limits.maxEntries}`);
  }
  if (cdOffset + cdSize !== eocdOffset) {
    throw new ZipCodecError('ZIP_CORRUPT', 'central directory bounds mismatch');
  }

  /** @type {Map<string, { path: string, method: number, expectedCrc: number, compressedBytes: number, size: number, localOffset: number, directory: boolean }>} */
  const entries = new Map();
  let offset = cdOffset;
  for (let i = 0; i < entryCount; i += 1) {
    if (offset + CENTRAL_HEADER_FIXED_BYTES > eocdOffset || buf.readUInt32LE(offset) !== CENTRAL_FILE_HEADER_SIG) {
      throw new ZipCodecError('ZIP_CORRUPT', 'truncated central directory entry');
    }
    const flags = buf.readUInt16LE(offset + 8);
    const method = buf.readUInt16LE(offset + 10);
    const expectedCrc = buf.readUInt32LE(offset + 16);
    const compressedBytes = buf.readUInt32LE(offset + 20);
    const size = buf.readUInt32LE(offset + 24);
    const nameLen = buf.readUInt16LE(offset + 28);
    const extraLen = buf.readUInt16LE(offset + 30);
    const commentLen = buf.readUInt16LE(offset + 32);
    const unixMode = (buf.readUInt32LE(offset + 38) >>> 16) & 0xffff;
    const localOffset = buf.readUInt32LE(offset + 42);
    const nameStart = offset + CENTRAL_HEADER_FIXED_BYTES;
    const nameEnd = nameStart + nameLen;
    const nextOffset = nameEnd + extraLen + commentLen;
    if (nextOffset > eocdOffset) {
      throw new ZipCodecError('ZIP_CORRUPT', 'central directory entry extends past EOCD');
    }
    const rawName = buf.subarray(nameStart, nameEnd).toString('utf8');
    offset = nextOffset;

    if ((flags & FLAG_ENCRYPTED) !== 0 || (flags & FLAG_STRONG_ENCRYPTED) !== 0) {
      throw new ZipCodecError('ZIP_ENCRYPTED', `encrypted entry "${rawName}"`);
    }
    if (method !== METHOD_STORED && method !== METHOD_DEFLATED) {
      throw new ZipCodecError('ZIP_UNSUPPORTED', `unsupported compression method ${method}`);
    }
    if (compressedBytes === UNSIGNED_MAX || size === UNSIGNED_MAX || localOffset === UNSIGNED_MAX) {
      throw new ZipCodecError('ZIP_UNSUPPORTED', 'ZIP64 member metadata is not supported');
    }
    const fileType = unixMode & FILE_TYPE_MASK;
    if (fileType !== 0 && fileType !== REGULAR_FILE && fileType !== DIRECTORY) {
      throw new ZipCodecError('ZIP_UNSUPPORTED', 'non-regular file entry rejected');
    }
    const directory = rawName.endsWith('/') || fileType === DIRECTORY;
    const normalizedPath = normalizeArchiveMemberPath(rawName, directory);
    if (entries.has(normalizedPath)) {
      throw new ZipCodecError('ZIP_CORRUPT', `duplicate member "${normalizedPath}"`);
    }
    entries.set(normalizedPath, {
      path: normalizedPath,
      method,
      expectedCrc,
      compressedBytes,
      size,
      localOffset,
      directory,
    });
  }

  let totalExtractedBytes = 0;
  const accountedPaths = new Set();

  function readEntry(path) {
    const entry = entries.get(path);
    if (!entry || entry.directory) return null;
    if (entry.size > limits.maxEntryUncompressedBytes) {
      throw new ZipCodecError('ZIP_TOO_LARGE', `entry "${path}" exceeds ${limits.maxEntryUncompressedBytes} bytes`);
    }
    if (entry.size > 65536) {
      if (entry.compressedBytes === 0 || (entry.size / entry.compressedBytes) > limits.maxCompressionRatio) {
        throw new ZipCodecError('ZIP_TOO_LARGE', `entry "${path}" exceeds compression ratio limit`);
      }
    }
    const nextTotal = accountedPaths.has(path) ? totalExtractedBytes : (totalExtractedBytes + entry.size);
    if (nextTotal > limits.maxTotalUncompressedBytes) {
      throw new ZipCodecError('ZIP_TOO_LARGE', `extracted content exceeds ${limits.maxTotalUncompressedBytes} bytes`);
    }
    if (entry.localOffset + LOCAL_HEADER_FIXED_BYTES > buf.length
      || buf.readUInt32LE(entry.localOffset) !== LOCAL_FILE_HEADER_SIG) {
      throw new ZipCodecError('ZIP_CORRUPT', `invalid local header for "${path}"`);
    }
    const localNameLen = buf.readUInt16LE(entry.localOffset + 26);
    const localExtraLen = buf.readUInt16LE(entry.localOffset + 28);
    const dataStart = entry.localOffset + LOCAL_HEADER_FIXED_BYTES + localNameLen + localExtraLen;
    const dataEnd = dataStart + entry.compressedBytes;
    if (dataEnd > buf.length) {
      throw new ZipCodecError('ZIP_CORRUPT', `truncated data for "${path}"`);
    }
    const stored = buf.subarray(dataStart, dataEnd);
    let content;
    try {
      content = entry.method === METHOD_STORED
        ? Buffer.from(stored)
        : inflateRawSync(stored, { maxOutputLength: Math.max(entry.size, 1) });
    } catch (error) {
      if (error?.code === 'ERR_BUFFER_TOO_LARGE') {
        throw new ZipCodecError('ZIP_TOO_LARGE', `entry "${path}" inflates past declared size`);
      }
      throw new ZipCodecError('ZIP_CORRUPT', `entry "${path}" failed to inflate`);
    }
    if (content.length !== entry.size) {
      throw new ZipCodecError('ZIP_CORRUPT', `entry "${path}" size mismatch`);
    }
    if ((crc32(content) >>> 0) !== entry.expectedCrc) {
      throw new ZipCodecError('ZIP_CORRUPT', `entry "${path}" CRC-32 mismatch`);
    }
    if (!accountedPaths.has(path)) {
      accountedPaths.add(path);
      totalExtractedBytes = nextTotal;
    }
    return content;
  }

  return {
    entries,
    listPaths() {
      return [...entries.keys()];
    },
    has(path) {
      return entries.has(path);
    },
    readEntry,
  };
}

/**
 * Sanitize an attachment name for inclusion in an exported ZIP archive and
 * deduplicate case-insensitively while preserving extensions.
 *
 * @param {string} rawName
 * @param {Set<string>} [usedLowerNames]
 * @returns {string}
 */
export function sanitizeZipEntryName(rawName, usedLowerNames = new Set()) {
  let cleaned = String(rawName ?? '')
    .replace(CONTROL_CHARS_RE, '')
    .replace(RESERVED_FILENAME_CHARS_RE, '_')
    .trim()
    .replace(/^\.+/u, '')
    .replace(/[\s.]+$/u, '');
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    cleaned = 'attachment';
  }
  const dot = cleaned.lastIndexOf('.');
  let stem = cleaned;
  let ext = '';
  if (dot > 0 && cleaned.length - dot <= 16) {
    stem = cleaned.slice(0, dot).replace(/[\s.]+$/u, '') || 'attachment';
    ext = cleaned.slice(dot);
  }
  const maxBaseLen = Math.max(16, 120 - ext.length);
  if (stem.length > maxBaseLen) {
    stem = stem.slice(0, maxBaseLen).trim() || 'attachment';
  }
  let candidate = `${stem}${ext}`;
  let counter = 2;
  while (usedLowerNames.has(candidate.toLowerCase())) {
    const suffix = ` (${counter})`;
    const stemMax = Math.max(8, 120 - ext.length - suffix.length);
    const trimmedStem = stem.length > stemMax ? stem.slice(0, stemMax).trim() : stem;
    candidate = `${trimmedStem}${suffix}${ext}`;
    counter += 1;
  }
  usedLowerNames.add(candidate.toLowerCase());
  return candidate;
}

function toDosDateTime(dateInput) {
  const date = dateInput instanceof Date && Number.isFinite(dateInput.getTime()) ? dateInput : new Date();
  const year = Math.min(2107, Math.max(1980, date.getFullYear()));
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const hours = date.getHours();
  const minutes = date.getMinutes();
  const seconds = Math.floor(date.getSeconds() / 2);
  return {
    dosTime: (hours << 11) | (minutes << 5) | seconds,
    dosDate: ((year - 1980) << 9) | (month << 5) | day,
  };
}

/**
 * Build a UTF-8 single-disk ZIP archive buffer from sanitized in-memory entries.
 *
 * @param {Array<{ name: string, data: Buffer | Uint8Array }>} entries
 * @param {{ maxFiles?: number, maxTotalBytes?: number, now?: Date }} [options]
 * @returns {Buffer}
 */
export function buildZipArchive(entries, {
  maxFiles = MAX_ZIP_ARCHIVE_FILES,
  maxTotalBytes = MAX_ZIP_ARCHIVE_TOTAL_BYTES,
  now = new Date(),
} = {}) {
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new ZipCodecError('ZIP_CORRUPT', 'archive requires at least one entry');
  }
  if (entries.length > maxFiles) {
    throw new ZipCodecError('ZIP_TOO_LARGE', `file count exceeds limit ${maxFiles}`);
  }
  const { dosTime, dosDate } = toDosDateTime(now);
  const usedLowerNames = new Set();
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  let totalRawBytes = 0;

  for (const item of entries) {
    const raw = toUint8Buffer(item?.data ?? Buffer.alloc(0));
    totalRawBytes += raw.length;
    if (totalRawBytes > maxTotalBytes) {
      throw new ZipCodecError('ZIP_TOO_LARGE', `total archive input exceeds ${maxTotalBytes} bytes`);
    }
    const safeName = sanitizeZipEntryName(item?.name, usedLowerNames);
    const nameBuf = Buffer.from(safeName, 'utf8');
    const checksum = crc32(raw) >>> 0;

    let method = METHOD_STORED;
    let payload = raw;
    if (raw.length > 0 && !ALREADY_COMPRESSED_EXT_RE.test(safeName)) {
      const deflated = deflateRawSync(raw, { level: 6 });
      if (deflated.length < raw.length) {
        method = METHOD_DEFLATED;
        payload = deflated;
      }
    }

    const localHeader = Buffer.alloc(LOCAL_HEADER_FIXED_BYTES);
    localHeader.writeUInt32LE(LOCAL_FILE_HEADER_SIG, 0);
    localHeader.writeUInt16LE(20, 4); // version needed to extract (2.0)
    localHeader.writeUInt16LE(FLAG_UTF8, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(raw.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    const centralHeader = Buffer.alloc(CENTRAL_HEADER_FIXED_BYTES);
    centralHeader.writeUInt32LE(CENTRAL_FILE_HEADER_SIG, 0);
    centralHeader.writeUInt16LE(0x0314, 4); // version made by: Unix + 2.0
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(FLAG_UTF8, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(raw.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(((REGULAR_FILE | 0o644) << 16) >>> 0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    localParts.push(localHeader, nameBuf, payload);
    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + payload.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(EOCD_FIXED_BYTES);
  eocd.writeUInt32LE(END_OF_CENTRAL_DIR_SIG, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

/**
 * Asynchronous variant of `buildZipArchive` using libuv thread-pool zlib
 * compression so large multi-attachment exports do not stall the shared Node
 * event loop (`EGM-M06`).
 */
export async function buildZipArchiveAsync(entries, {
  maxFiles = MAX_ZIP_ARCHIVE_FILES,
  maxTotalBytes = MAX_ZIP_ARCHIVE_TOTAL_BYTES,
  now = new Date(),
} = {}) {
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new ZipCodecError('ZIP_CORRUPT', 'archive requires at least one entry');
  }
  if (entries.length > maxFiles) {
    throw new ZipCodecError('ZIP_TOO_LARGE', `file count exceeds limit ${maxFiles}`);
  }
  const { dosTime, dosDate } = toDosDateTime(now);
  const usedLowerNames = new Set();
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  let totalRawBytes = 0;

  for (const item of entries) {
    const raw = toUint8Buffer(item?.data ?? Buffer.alloc(0));
    totalRawBytes += raw.length;
    if (totalRawBytes > maxTotalBytes) {
      throw new ZipCodecError('ZIP_TOO_LARGE', `total archive input exceeds ${maxTotalBytes} bytes`);
    }
    const safeName = sanitizeZipEntryName(item?.name, usedLowerNames);
    const nameBuf = Buffer.from(safeName, 'utf8');
    const checksum = crc32(raw) >>> 0;

    let method = METHOD_STORED;
    let payload = raw;
    if (raw.length > 0 && !ALREADY_COMPRESSED_EXT_RE.test(safeName)) {
      const deflated = await deflateRawAsync(raw, { level: 6 });
      if (deflated.length < raw.length) {
        method = METHOD_DEFLATED;
        payload = deflated;
      }
    }

    const localHeader = Buffer.alloc(LOCAL_HEADER_FIXED_BYTES);
    localHeader.writeUInt32LE(LOCAL_FILE_HEADER_SIG, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(FLAG_UTF8, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(raw.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    const centralHeader = Buffer.alloc(CENTRAL_HEADER_FIXED_BYTES);
    centralHeader.writeUInt32LE(CENTRAL_FILE_HEADER_SIG, 0);
    centralHeader.writeUInt16LE(0x0314, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(FLAG_UTF8, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(raw.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(((REGULAR_FILE | 0o644) << 16) >>> 0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    localParts.push(localHeader, nameBuf, payload);
    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + payload.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(EOCD_FIXED_BYTES);
  eocd.writeUInt32LE(END_OF_CENTRAL_DIR_SIG, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}
