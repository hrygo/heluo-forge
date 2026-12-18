/**
 * Single-file bundled Office engine archive and extract-on-first-use loader.
 *
 * On Windows (especially VDI), extracting 339 files / 195.6 MiB including the
 * 177.3 MiB `dsoffice.exe` during every install or upgrade causes heavy disk
 * I/O and synchronous AV/EDR scanning even when a user never touches Office
 * conversion or preview. Staging therefore packs `libreoffice-kit-win32-x64`
 * into one deterministic `.tar.zst` archive under `resources/office-engine/`
 * with a small `manifest.json`.
 *
 * At runtime, `embedded-cli.mjs` installs a surgical `Module._resolveFilename`
 * hook for the exact manifest request (`<packageName>/package.json`). Ordinary
 * startup and non-Office operations pay a single string comparison and never
 * touch disk. On first Office use, the hook extracts the verified archive
 * atomically into a local (non-roaming) versioned cache directory under
 * `%LOCALAPPDATA%\heluo-forge\office-engine\`, reuses it across upgrades when
 * the engine version and digest are unchanged, and cleans up older slots.
 */
import { createHash } from 'node:crypto';
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  statfsSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { constants as zlibConstants, gunzipSync, gzipSync, zstdCompressSync, zstdDecompressSync } from 'node:zlib';

import { OFFICE_ENGINE_DIR, OFFICE_ENGINE_MANIFEST_PARTS } from './layout.mjs';

export const OFFICE_ENGINE_SCHEMA = 'heluo-office-engine/1';
export const OFFICE_ENGINE_CACHE_SUBDIR = ['heluo-forge', 'office-engine'];
export const DEFAULT_ZSTD_LEVEL = 19;

const BLOCK_SIZE = 512;
const ZERO_BLOCK = Buffer.alloc(BLOCK_SIZE);
const HEADER_SLACK_BYTES = 16 * 1024 * 1024;
const DISK_HEADROOM_BYTES = 32 * 1024 * 1024;
const DEFAULT_LOCK_TIMEOUT_MS = 120_000;
const DEFAULT_LOCK_STALE_MS = 5 * 60_000;
const DEFAULT_LOCK_POLL_MS = 100;
const READY_MARKER = '.ready';

export const OFFICE_ENGINE_ARCHIVE_LIMITS = Object.freeze({
  compressedBytes: 256 * 1024 * 1024,
  totalBytes: 512 * 1024 * 1024,
  fileBytes: 384 * 1024 * 1024,
  maxFiles: 4096,
});

export class OfficeEngineError extends Error {
  constructor(code, message, options) {
    super(message, options);
    this.name = 'OfficeEngineError';
    this.code = code;
  }
}

const fail = (code, message, cause) => {
  throw new OfficeEngineError(code, message, cause === undefined ? undefined : { cause });
};

const sha256Hex = (bytes) => createHash('sha256').update(bytes).digest('hex');
const padded = (size) => Math.ceil(size / BLOCK_SIZE) * BLOCK_SIZE;

function sleepSync(ms) {
  if (ms <= 0) return;
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function writeOctal(buffer, value, offset, length) {
  const encoded = value.toString(8).padStart(length - 1, '0');
  if (encoded.length > length - 1) fail('OFFICE_ENGINE_ARCHIVE_INVALID', `tar octal field overflow: ${value}`);
  buffer.write(encoded, offset, length - 1, 'ascii');
  buffer[offset + length - 1] = 0;
}

function tarHeader({ name, mode, size, typeflag }) {
  const header = Buffer.alloc(BLOCK_SIZE);
  header.write(name, 0, Math.min(Buffer.byteLength(name), 100), 'utf8');
  writeOctal(header, mode & 0o7777, 100, 8);
  writeOctal(header, 0, 108, 8);
  writeOctal(header, 0, 116, 8);
  writeOctal(header, size, 124, 12);
  writeOctal(header, 0, 136, 12);
  header.fill(0x20, 148, 156);
  header[156] = typeflag.charCodeAt(0);
  header.write('ustar\0', 257, 6, 'ascii');
  header.write('00', 263, 2, 'ascii');
  let checksum = 0;
  for (let i = 0; i < BLOCK_SIZE; i += 1) checksum += header[i];
  const sum = checksum.toString(8).padStart(6, '0');
  header.write(`${sum}\0 `, 148, 8, 'ascii');
  return header;
}

function encodePaxRecord(key, value) {
  const tail = ` ${key}=${value}\n`;
  let length = Buffer.byteLength(tail) + 1;
  while (true) {
    const candidate = `${length}${tail}`;
    const actual = Buffer.byteLength(candidate);
    if (actual === length) return Buffer.from(candidate, 'utf8');
    length = actual;
  }
}

function readOctal(header, offset, length, field) {
  const slice = header.subarray(offset, offset + length);
  if ((slice[0] & 0x80) !== 0) fail('OFFICE_ENGINE_ARCHIVE_CORRUPT', `unsupported binary ${field} field`);
  const text = slice.toString('latin1').replace(/[\0 ]/gu, '');
  if (text === '') return 0;
  if (!/^[0-7]+$/u.test(text)) fail('OFFICE_ENGINE_ARCHIVE_CORRUPT', `invalid ${field} field`);
  return Number.parseInt(text, 8);
}

function readText(header, offset, length) {
  const slice = header.subarray(offset, offset + length);
  const end = slice.indexOf(0);
  return slice.subarray(0, end === -1 ? slice.length : end).toString('utf8');
}

function readPaxRecords(buffer) {
  const records = {};
  let offset = 0;
  while (offset < buffer.length) {
    const space = buffer.indexOf(0x20, offset);
    if (space === -1) fail('OFFICE_ENGINE_ARCHIVE_CORRUPT', 'malformed pax header');
    const length = Number.parseInt(buffer.subarray(offset, space).toString('latin1'), 10);
    if (!Number.isInteger(length) || length <= 0 || offset + length > buffer.length) {
      fail('OFFICE_ENGINE_ARCHIVE_CORRUPT', 'malformed pax header');
    }
    const record = buffer.subarray(space + 1, offset + length).toString('utf8').replace(/\n$/u, '');
    const equals = record.indexOf('=');
    if (equals > 0) {
      const key = record.slice(0, equals);
      const value = record.slice(equals + 1);
      if (key === 'path') records.path = value;
      else if (key === 'size') {
        const size = Number.parseInt(value, 10);
        if (!Number.isInteger(size) || size < 0) fail('OFFICE_ENGINE_ARCHIVE_CORRUPT', 'malformed pax size record');
        records.size = size;
      }
    }
    offset += length;
  }
  return records;
}

function normalizeArchivePath(raw) {
  if (typeof raw !== 'string' || raw === '' || raw.includes('\0') || raw.includes('\\')) {
    fail('OFFICE_ENGINE_ARCHIVE_CORRUPT', `unsafe archive path ${JSON.stringify(raw)}`);
  }
  if (raw.startsWith('/') || raw.endsWith('/') || raw.includes('//')) {
    fail('OFFICE_ENGINE_ARCHIVE_CORRUPT', `unsafe archive path ${JSON.stringify(raw)}`);
  }
  if (raw.split('/').some((part) => part === '' || part === '.' || part === '..')) {
    fail('OFFICE_ENGINE_ARCHIVE_CORRUPT', `unsafe archive path ${JSON.stringify(raw)}`);
  }
  return raw;
}

/**
 * Pack a regular-file directory tree into a deterministic compressed tar archive.
 *
 * Paths are sorted lexically and timestamps/ownership are zeroed so identical
 * inputs produce byte-identical archives across builds.
 *
 * @param {string} sourceDir
 * @param {string} archivePath
 * @param {{format?: 'tar+zstd'|'tar+gzip', compressionLevel?: number}} [options]
 * @returns {{format: 'tar+zstd'|'tar+gzip', sha256: string, compressedBytes: number, unpackedBytes: number, fileCount: number}}
 */
export function packOfficeEngineArchive(sourceDir, archivePath, { format = 'tar+zstd', compressionLevel = DEFAULT_ZSTD_LEVEL } = {}) {
  const root = resolve(sourceDir);
  if (!existsSync(root) || !statSync(root).isDirectory()) {
    fail('OFFICE_ENGINE_SOURCE_MISSING', `Office engine source directory not found: ${root}`);
  }
  const files = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        fail('OFFICE_ENGINE_ARCHIVE_INVALID', `symbolic links are not supported in Office engine archives: ${full}`);
      }
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) {
        const rel = relative(root, full).split(sep).join('/');
        files.push({ rel, full });
      }
    }
  };
  walk(root);
  files.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));

  const chunks = [];
  let unpackedBytes = 0;
  for (const { rel, full } of files) {
    const content = readFileSync(full);
    const mode = statSync(full).mode & 0o7777;
    unpackedBytes += content.length;
    const pathBytes = Buffer.byteLength(rel, 'utf8');
    if (pathBytes > 100) {
      const paxPayload = encodePaxRecord('path', rel);
      chunks.push(tarHeader({ name: 'PaxHeaders/entry', mode: 0o644, size: paxPayload.length, typeflag: 'x' }));
      chunks.push(paxPayload);
      const paxPad = padded(paxPayload.length) - paxPayload.length;
      if (paxPad > 0) chunks.push(ZERO_BLOCK.subarray(0, paxPad));
    }
    const shortName = pathBytes > 100 ? rel.slice(0, 99) : rel;
    chunks.push(tarHeader({ name: shortName, mode: mode === 0 ? 0o644 : mode, size: content.length, typeflag: '0' }));
    chunks.push(content);
    const bodyPad = padded(content.length) - content.length;
    if (bodyPad > 0) chunks.push(ZERO_BLOCK.subarray(0, bodyPad));
  }
  chunks.push(ZERO_BLOCK, ZERO_BLOCK);

  const tar = Buffer.concat(chunks);
  let compressed;
  if (format === 'tar+zstd') {
    compressed = zstdCompressSync(tar, {
      params: { [zlibConstants.ZSTD_c_compressionLevel]: compressionLevel },
    });
  } else if (format === 'tar+gzip') {
    compressed = gzipSync(tar, { level: Math.min(9, Math.max(1, compressionLevel)) });
  } else {
    fail('OFFICE_ENGINE_ARCHIVE_INVALID', `unsupported Office engine archive format: ${format}`);
  }

  mkdirSync(dirname(resolve(archivePath)), { recursive: true });
  writeFileSync(archivePath, compressed);
  return {
    format,
    sha256: sha256Hex(compressed),
    compressedBytes: compressed.length,
    unpackedBytes,
    fileCount: files.length,
  };
}

/**
 * Verify and extract a compressed Office engine tar archive into `destinationDir`.
 *
 * @param {Buffer|Uint8Array} archiveBytes
 * @param {string} destinationDir
 * @param {{expectedSha256?: string, format?: 'tar+zstd'|'tar+gzip', limits?: typeof OFFICE_ENGINE_ARCHIVE_LIMITS}} [options]
 * @returns {{fileCount: number, unpackedBytes: number}}
 */
export function extractOfficeEngineArchive(archiveBytes, destinationDir, { expectedSha256, format = 'tar+zstd', limits = OFFICE_ENGINE_ARCHIVE_LIMITS } = {}) {
  if (!(archiveBytes instanceof Uint8Array)) fail('OFFICE_ENGINE_ARCHIVE_CORRUPT', 'Office engine archive must be a byte buffer');
  if (archiveBytes.length > limits.compressedBytes) {
    fail('OFFICE_ENGINE_ARCHIVE_TOO_LARGE', `Office engine archive is ${archiveBytes.length} bytes, exceeding budget ${limits.compressedBytes}`);
  }
  if (typeof expectedSha256 === 'string' && sha256Hex(archiveBytes) !== expectedSha256) {
    fail('OFFICE_ENGINE_DIGEST_MISMATCH', 'Office engine archive SHA-256 mismatch; please reinstall the application');
  }

  let tar;
  const maxOutputLength = limits.totalBytes + limits.fileBytes + HEADER_SLACK_BYTES;
  try {
    if (format === 'tar+zstd') {
      tar = zstdDecompressSync(archiveBytes, { maxOutputLength });
    } else if (format === 'tar+gzip') {
      tar = gunzipSync(archiveBytes, { maxOutputLength });
    } else {
      fail('OFFICE_ENGINE_ARCHIVE_INVALID', `unsupported Office engine archive format: ${format}`);
    }
  } catch (error) {
    if (error instanceof OfficeEngineError) throw error;
    if (error?.code === 'ERR_BUFFER_TOO_LARGE' || error instanceof RangeError) {
      fail('OFFICE_ENGINE_ARCHIVE_TOO_LARGE', 'Office engine archive inflated size exceeds safety budget', error);
    }
    fail('OFFICE_ENGINE_ARCHIVE_CORRUPT', `failed to decompress Office engine archive (${format})`, error);
  }

  const root = resolve(destinationDir);
  mkdirSync(root, { recursive: true });

  const seen = new Set();
  let fileCount = 0;
  let unpackedBytes = 0;
  let offset = 0;
  let pax = {};

  while (offset + BLOCK_SIZE <= tar.length) {
    const header = tar.subarray(offset, offset + BLOCK_SIZE);
    if (header.equals(ZERO_BLOCK)) break;
    const mode = readOctal(header, 100, 8, 'mode');
    const size = readOctal(header, 124, 12, 'size');
    const typeflag = header[156] === 0 ? '0' : String.fromCharCode(header[156]);
    const name = readText(header, 0, 100);
    const prefix = readText(header, 345, 155);
    const bodyStart = offset + BLOCK_SIZE;
    if (bodyStart + size > tar.length) {
      fail('OFFICE_ENGINE_ARCHIVE_CORRUPT', `truncated Office engine archive at "${name}"`);
    }
    if (typeflag === 'x' || typeflag === 'g') {
      pax = { ...pax, ...readPaxRecords(tar.subarray(bodyStart, bodyStart + size)) };
      offset = bodyStart + padded(size);
      continue;
    }
    if (typeflag === '5') {
      pax = {};
      offset = bodyStart + padded(size);
      continue;
    }
    if (typeflag === '1' || typeflag === '2') {
      fail('OFFICE_ENGINE_ARCHIVE_CORRUPT', `unsupported link entry "${name}" in Office engine archive`);
    }
    if (typeflag !== '0') {
      fail('OFFICE_ENGINE_ARCHIVE_CORRUPT', `unsupported tar entry type "${typeflag}" for "${name}"`);
    }
    if (pax.size !== undefined && pax.size !== size) {
      fail('OFFICE_ENGINE_ARCHIVE_CORRUPT', `unsupported pax size override for "${name}"`);
    }
    const rel = normalizeArchivePath(pax.path ?? (prefix === '' ? name : `${prefix}/${name}`));
    pax = {};
    if (seen.has(rel)) fail('OFFICE_ENGINE_ARCHIVE_CORRUPT', `duplicate archive entry "${rel}"`);
    seen.add(rel);
    fileCount += 1;
    if (fileCount > limits.maxFiles) {
      fail('OFFICE_ENGINE_ARCHIVE_TOO_LARGE', `Office engine archive exceeds file limit ${limits.maxFiles}`);
    }
    if (size > limits.fileBytes) {
      fail('OFFICE_ENGINE_ARCHIVE_TOO_LARGE', `Office engine file "${rel}" exceeds size budget ${limits.fileBytes}`);
    }
    unpackedBytes += size;
    if (unpackedBytes > limits.totalBytes) {
      fail('OFFICE_ENGINE_ARCHIVE_TOO_LARGE', `Office engine archive exceeds total size budget ${limits.totalBytes}`);
    }

    const target = resolve(root, ...rel.split('/'));
    if (target !== root && !target.startsWith(`${root}${sep}`)) {
      fail('OFFICE_ENGINE_ARCHIVE_CORRUPT', `archive entry escapes destination: "${rel}"`);
    }
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, tar.subarray(bodyStart, bodyStart + size), { mode: mode === 0 ? 0o644 : mode & 0o7777 });
    offset = bodyStart + padded(size);
  }

  return { fileCount, unpackedBytes };
}

/**
 * Local (non-roaming) cache directory for extracted Office engines.
 *
 * Uses `%LOCALAPPDATA%` on Windows so VDI roaming profiles do not synchronize
 * ~186 MiB of unpacked engine binaries over the network.
 */
export function defaultOfficeEngineCacheRoot({ platform = process.platform, env = process.env, home = homedir() } = {}) {
  if (platform === 'win32') {
    const base = typeof env.LOCALAPPDATA === 'string' && env.LOCALAPPDATA.trim() !== ''
      ? env.LOCALAPPDATA
      : join(home, 'AppData', 'Local');
    return join(base, ...OFFICE_ENGINE_CACHE_SUBDIR);
  }
  const base = typeof env.XDG_CACHE_HOME === 'string' && isAbsolute(env.XDG_CACHE_HOME)
    ? env.XDG_CACHE_HOME
    : join(home, '.cache');
  return join(base, ...OFFICE_ENGINE_CACHE_SUBDIR);
}

/** Read and validate `resources/office-engine/manifest.json`, or return null when absent. */
export function readOfficeEngineManifest(resourcesPath) {
  if (typeof resourcesPath !== 'string' || resourcesPath === '') return null;
  const manifestPath = join(resourcesPath, ...OFFICE_ENGINE_MANIFEST_PARTS);
  if (!existsSync(manifestPath)) return null;
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch (error) {
    fail('OFFICE_ENGINE_MANIFEST_INVALID', `Office engine manifest is not readable JSON: ${manifestPath}`, error);
  }
  if (
    manifest?.schema !== OFFICE_ENGINE_SCHEMA
    || typeof manifest?.packageName !== 'string' || !manifest.packageName.startsWith('@deepseek-ai/libreoffice-kit-')
    || typeof manifest?.engine !== 'string' || manifest.engine === ''
    || typeof manifest?.version !== 'string' || manifest.version === ''
    || (manifest?.format !== 'tar+zstd' && manifest?.format !== 'tar+gzip')
    || typeof manifest?.archive !== 'string' || manifest.archive === '' || manifest.archive.includes('/') || manifest.archive.includes('\\')
    || typeof manifest?.sha256 !== 'string' || !/^[0-9a-f]{64}$/u.test(manifest.sha256)
    || !Number.isSafeInteger(manifest?.unpackedBytes) || manifest.unpackedBytes <= 0
  ) {
    fail('OFFICE_ENGINE_MANIFEST_INVALID', `Office engine manifest is invalid: ${manifestPath}`);
  }
  return manifest;
}

export function officeEngineSlotName(manifest) {
  return `${manifest.engine}-${manifest.version}-${manifest.sha256.slice(0, 12)}`;
}

function verifyExtractedPackage(packageDir, manifest) {
  const pkgPath = join(packageDir, 'package.json');
  const prebuildsPath = join(packageDir, 'prebuilds.json');
  if (!existsSync(pkgPath) || !existsSync(prebuildsPath)) {
    fail('OFFICE_ENGINE_INCOMPLETE', 'extracted Office engine is missing package.json or prebuilds.json');
  }
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  const prebuilds = JSON.parse(readFileSync(prebuildsPath, 'utf8'));
  if (pkg?.name !== manifest.packageName || pkg?.version !== manifest.version) {
    fail('OFFICE_ENGINE_INCOMPLETE', `extracted Office engine identity mismatch: expected ${manifest.packageName}@${manifest.version}`);
  }
  const engine = prebuilds?.engine;
  if (typeof engine?.executable !== 'string' || typeof engine?.programDirectory !== 'string') {
    fail('OFFICE_ENGINE_INCOMPLETE', 'extracted Office engine prebuilds.json is missing engine paths');
  }
  const executable = resolve(packageDir, engine.executable);
  const programDir = resolve(packageDir, engine.programDirectory);
  if (!existsSync(executable) || !statSync(executable).isFile()) {
    fail('OFFICE_ENGINE_INCOMPLETE', `extracted Office engine executable is missing: ${engine.executable}`);
  }
  if (!existsSync(programDir) || !statSync(programDir).isDirectory()) {
    fail('OFFICE_ENGINE_INCOMPLETE', `extracted Office engine program directory is missing: ${engine.programDirectory}`);
  }
  return pkgPath;
}

function checkFreeDiskSpace(cacheRoot, requiredBytes, statfs = statfsSync) {
  if (typeof statfs !== 'function') return;
  let stats;
  try {
    stats = statfs(cacheRoot);
  } catch {
    return;
  }
  const available = Number(stats.bavail) * Number(stats.bsize);
  if (Number.isFinite(available) && available < requiredBytes) {
    const needMiB = Math.ceil(requiredBytes / (1024 * 1024));
    const haveMiB = Math.floor(available / (1024 * 1024));
    fail(
      'OFFICE_ENGINE_DISK_FULL',
      `首次解压 Office 引擎需要至少 ${needMiB} MiB 可用磁盘空间（当前 ${cacheRoot} 剩余 ${haveMiB} MiB），请清理磁盘后重试。`,
    );
  }
}

function acquireLock(lockPath, { timeoutMs = DEFAULT_LOCK_TIMEOUT_MS, staleMs = DEFAULT_LOCK_STALE_MS, pollMs = DEFAULT_LOCK_POLL_MS, now = Date.now, sleep = sleepSync } = {}) {
  const deadline = now() + timeoutMs;
  while (true) {
    try {
      const fd = openSync(lockPath, 'wx');
      try {
        writeFileSync(fd, JSON.stringify({ pid: process.pid, createdAt: now() }));
      } finally {
        closeSync(fd);
      }
      return () => {
        try {
          unlinkSync(lockPath);
        } catch {
          // Ignore already-removed lock file.
        }
      };
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
      try {
        const age = now() - statSync(lockPath).mtimeMs;
        if (age > staleMs) {
          unlinkSync(lockPath);
          continue;
        }
      } catch {
        continue;
      }
      if (now() >= deadline) {
        fail('OFFICE_ENGINE_LOCK_TIMEOUT', '等待其他进程解压 Office 引擎超时，请稍后重试。');
      }
      sleep(pollMs);
    }
  }
}

function pruneOlderSlots(cacheRoot, manifest, currentSlot) {
  const prefix = `${manifest.engine}-`;
  try {
    for (const entry of readdirSync(cacheRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (!entry.name.startsWith(prefix) || entry.name === currentSlot) continue;
      if (entry.name.includes('.tmp-')) continue;
      try {
        rmSync(join(cacheRoot, entry.name), { recursive: true, force: true });
      } catch {
        // Best-effort cleanup: another process may still hold an older engine handle.
      }
    }
  } catch {
    // Ignore cleanup errors.
  }
}

function describeExtractionFailure(error, cacheRoot) {
  if (error instanceof OfficeEngineError) return error;
  const code = error?.code;
  if (code === 'ENOSPC') {
    return new OfficeEngineError('OFFICE_ENGINE_DISK_FULL', `首次解压 Office 引擎时磁盘空间不足（${cacheRoot}），请清理空间后重试。`, { cause: error });
  }
  if (code === 'EACCES' || code === 'EPERM' || code === 'EBUSY') {
    return new OfficeEngineError(
      'OFFICE_ENGINE_ACCESS_DENIED',
      `首次解压 Office 引擎被系统权限或安全软件拦截（${code}，目录 ${cacheRoot}），请检查终端安全策略后重试。`,
      { cause: error },
    );
  }
  return new OfficeEngineError('OFFICE_ENGINE_EXTRACT_FAILED', `首次解压 Office 引擎失败：${error?.message ?? String(error)}`, { cause: error });
}

/**
 * Ensure the bundled Office engine archive is extracted in the user's local
 * versioned cache and return the physical path to its `package.json`.
 */
export function ensureOfficeEngineExtracted({
  resourcesPath,
  manifest = readOfficeEngineManifest(resourcesPath),
  cacheRoot = defaultOfficeEngineCacheRoot(),
  statfs = statfsSync,
  lockOptions = {},
} = {}) {
  if (manifest === null) fail('OFFICE_ENGINE_MANIFEST_MISSING', 'Office engine manifest is not present');
  const slotName = officeEngineSlotName(manifest);
  const slotDir = join(cacheRoot, slotName);
  const readyPath = join(slotDir, READY_MARKER);
  const packageParts = manifest.packageName.split('/');
  const readyManifest = join(slotDir, 'node_modules', ...packageParts, 'package.json');

  // Fast path: already extracted and verified.
  if (existsSync(readyPath) && existsSync(readyManifest)) return readyManifest;

  mkdirSync(cacheRoot, { recursive: true });
  const release = acquireLock(join(cacheRoot, `${slotName}.lock`), lockOptions);
  const tempDir = join(cacheRoot, `.${slotName}.tmp-${process.pid}-${Date.now().toString(36)}`);
  try {
    // Re-check after acquiring the lock in case another process just finished.
    if (existsSync(readyPath) && existsSync(readyManifest)) return readyManifest;

    checkFreeDiskSpace(cacheRoot, manifest.unpackedBytes + DISK_HEADROOM_BYTES, statfs);

    const archivePath = join(resourcesPath, OFFICE_ENGINE_DIR, manifest.archive);
    if (!existsSync(archivePath)) {
      fail('OFFICE_ENGINE_ARCHIVE_MISSING', `Office engine archive is missing: ${archivePath}; please reinstall the application`);
    }
    const tempPackageDir = join(tempDir, 'node_modules', ...packageParts);
    extractOfficeEngineArchive(readFileSync(archivePath), tempPackageDir, {
      expectedSha256: manifest.sha256,
      format: manifest.format,
    });
    verifyExtractedPackage(tempPackageDir, manifest);

    // Replace any incomplete partial slot left by a prior crash.
    if (existsSync(slotDir)) rmSync(slotDir, { recursive: true, force: true });
    renameSync(tempDir, slotDir);
    writeFileSync(readyPath, `${JSON.stringify({ schema: OFFICE_ENGINE_SCHEMA, version: manifest.version, sha256: manifest.sha256, extractedAt: new Date().toISOString() })}\n`);
    pruneOlderSlots(cacheRoot, manifest, slotName);
    return readyManifest;
  } catch (error) {
    throw describeExtractionFailure(error, cacheRoot);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
    release();
  }
}

const require = createRequire(import.meta.url);

/**
 * Install a surgical `Module._resolveFilename` hook that extracts the bundled
 * Office engine archive only when DSH first resolves `<packageName>/package.json`.
 *
 * When `resources/office-engine/manifest.json` is absent (macOS/Linux builds),
 * this is a no-op and touches nothing.
 *
 * @param {{resourcesPath?: string, cacheRoot?: string, moduleApi?: { _resolveFilename: Function }, extract?: Function}} [input]
 * @returns {{installed: boolean, packageName?: string, restore?: () => void}}
 */
export function installLazyOfficeEngine({
  resourcesPath,
  cacheRoot,
  moduleApi = require('node:module'),
  extract = ensureOfficeEngineExtracted,
} = {}) {
  const manifest = readOfficeEngineManifest(resourcesPath);
  if (manifest === null) return { installed: false };

  const targetRequest = `${manifest.packageName}/package.json`;
  const original = moduleApi._resolveFilename;
  let cachedManifestPath = null;

  const wrapped = function lazyOfficeEngineResolve(request, parent, isMain, options) {
    if (request === targetRequest) {
      if (cachedManifestPath !== null && existsSync(cachedManifestPath)) return cachedManifestPath;
      cachedManifestPath = extract({ resourcesPath, manifest, cacheRoot });
      return cachedManifestPath;
    }
    return original.call(this, request, parent, isMain, options);
  };

  moduleApi._resolveFilename = wrapped;
  return {
    installed: true,
    packageName: manifest.packageName,
    restore: () => {
      if (moduleApi._resolveFilename === wrapped) moduleApi._resolveFilename = original;
    },
  };
}

/**
 * Best-effort cleanup of the local Office engine cache during uninstall.
 */
export function cleanupOfficeEngineCache(options = {}) {
  const cacheRoot = defaultOfficeEngineCacheRoot(options);
  if (lstatSync(cacheRoot, { throwIfNoEntry: false }) === undefined) return false;
  rmSync(cacheRoot, { recursive: true, force: true });
  return true;
}
