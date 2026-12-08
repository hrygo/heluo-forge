import { execFile, spawn } from 'node:child_process';
import { createHash, verify as cryptoVerify } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, lstatSync, readdirSync } from 'node:fs';
import { copyFile, lstat, mkdir, mkdtemp, open, readdir, readFile, realpath, rm, statfs, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep, win32 } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { gunzipSync } from 'node:zlib';

import { ASSETS_DIR, BIN_DIR, CLI_MAINTENANCE_DIR, PRIMARY_RUNTIME_DIR, TRAY_ICON_PARTS } from './layout.mjs';

export const UPDATE_CONFIG_FILE = 'desktop-update.json';
export const UPDATE_CONFIG_SCHEMA = 'heluo-desktop-update/1';
const BASELINE_FILE = 'baseline.json';
const POLICY_FILE = 'policy.json';
const DEFAULT_CHECK_TIMEOUT_MS = 4_000;
const CHANNEL_RE = /^[a-z0-9][a-z0-9-]*$/u;
const executeFile = promisify(execFile);

function updaterError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

/**
 * Validate and normalize an intranet update feed configuration.
 *
 * A feed is `https://` unless plain `http://` has been explicitly accepted. The
 * acceptance can come from the caller or from the packaged configuration itself
 * (`allowInsecureHttp: true`, written by the build once the packager has opted
 * in); only the boolean `true` counts, and it only ever admits `http:`.
 */
export function validateUpdateConfig(raw, { allowInsecureHttp = false } = {}) {
  if (raw === null || typeof raw !== 'object') {
    throw updaterError('UPDATE_CONFIG_INVALID', 'desktop update config must be an object');
  }
  if (raw.schema !== UPDATE_CONFIG_SCHEMA) {
    throw updaterError('UPDATE_CONFIG_INVALID', `unexpected update config schema: ${String(raw.schema)}`);
  }
  if (typeof raw.feedUrl !== 'string' || raw.feedUrl.trim() === '') {
    throw updaterError('UPDATE_CONFIG_INVALID', 'feedUrl is required');
  }
  let parsed;
  try {
    parsed = new URL(raw.feedUrl.trim());
  } catch {
    throw updaterError('UPDATE_CONFIG_INVALID', 'feedUrl must be an absolute URL');
  }
  const insecureAccepted = allowInsecureHttp === true || raw.allowInsecureHttp === true;
  if (parsed.protocol !== 'https:' && !(insecureAccepted && parsed.protocol === 'http:')) {
    throw updaterError('UPDATE_CONFIG_INVALID', 'feedUrl must use https://');
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw updaterError('UPDATE_CONFIG_INVALID', 'feedUrl must not contain embedded credentials');
  }
  if (parsed.search || parsed.hash) {
    throw updaterError('UPDATE_CONFIG_INVALID', 'feedUrl must not contain query or hash');
  }
  const channel = typeof raw.channel === 'string' && raw.channel.trim() !== '' ? raw.channel.trim() : 'stable';
  if (!CHANNEL_RE.test(channel)) {
    throw updaterError('UPDATE_CONFIG_INVALID', 'invalid update channel');
  }
  const publicKey = typeof raw.publicKey === 'string' && raw.publicKey.trim() !== '' ? raw.publicKey.trim() : undefined;
  return {
    schema: UPDATE_CONFIG_SCHEMA,
    feedUrl: parsed.href.replace(/\/+$/u, ''),
    channel,
    ...(publicKey === undefined ? {} : { publicKey }),
  };
}

/**
 * Read optional `desktop-update.json` from an employee package directory.
 * Returns null if the file does not exist (intranet auto-update disabled).
 */
export async function readUpdateConfig(packageDir, options = {}) {
  let text;
  try {
    text = await readFile(join(packageDir, UPDATE_CONFIG_FILE), 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw updaterError('UPDATE_CONFIG_INVALID', `failed to read ${UPDATE_CONFIG_FILE}: ${error?.message ?? 'unknown'}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw updaterError('UPDATE_CONFIG_INVALID', `${UPDATE_CONFIG_FILE} is not valid JSON`);
  }
  return validateUpdateConfig(parsed, options);
}

function parseSemver(version) {
  if (typeof version !== 'string') return null;
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/u.exec(version.trim());
  if (match === null) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    pre: match[4] ? match[4].split('.') : [],
  };
}

/**
 * Compare two semver strings. Returns 1 if a > b, -1 if a < b, 0 if equal.
 */
export function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (pa === null || pb === null) {
    throw updaterError('UPDATE_VERSION_INVALID', `invalid semver comparison: ${String(a)} vs ${String(b)}`);
  }
  for (const field of ['major', 'minor', 'patch']) {
    if (pa[field] !== pb[field]) return pa[field] > pb[field] ? 1 : -1;
  }
  if (pa.pre.length === 0 && pb.pre.length === 0) return 0;
  if (pa.pre.length === 0) return 1;
  if (pb.pre.length === 0) return -1;
  const max = Math.max(pa.pre.length, pb.pre.length);
  for (let i = 0; i < max; i += 1) {
    const ai = pa.pre[i];
    const bi = pb.pre[i];
    if (ai === undefined) return -1;
    if (bi === undefined) return 1;
    const an = /^\d+$/u.test(ai);
    const bn = /^\d+$/u.test(bi);
    if (an && bn) {
      const diff = Number(ai) - Number(bi);
      if (diff !== 0) return diff > 0 ? 1 : -1;
    } else if (an !== bn) {
      return an ? -1 : 1;
    } else if (ai !== bi) {
      return ai > bi ? 1 : -1;
    }
  }
  return 0;
}

function stripQuotes(value) {
  const trimmed = value.trim();
  if ((trimmed.startsWith("'") && trimmed.endsWith("'")) || (trimmed.startsWith('"') && trimmed.endsWith('"'))) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function assertSafeArtifactName(name) {
  if (typeof name !== 'string' || name.trim() === '' || name.includes('/') || name.includes('\\') || name === '.' || name === '..') {
    throw updaterError('UPDATE_MANIFEST_INVALID', `unsafe artifact path in manifest: ${String(name)}`);
  }
  return basename(name.trim());
}

const DEB_ARCH_MAP = { x64: 'amd64', arm64: 'arm64' };

/** The Debian architecture a Node arch maps to; null when no deb is built for it. */
export function debArchOf(arch) {
  return Object.hasOwn(DEB_ARCH_MAP, arch) ? DEB_ARCH_MAP[arch] : null;
}

function fileInfoOf(entry) {
  const sha512 = typeof entry.sha512 === 'string' ? entry.sha512.trim() : '';
  if (sha512 === '') throw updaterError('UPDATE_MANIFEST_INVALID', 'manifest missing sha512');
  return { path: assertSafeArtifactName(entry.path), sha512, size: typeof entry.size === 'number' ? entry.size : 0 };
}

/**
 * The one package of `latest-linux.json` this machine installs. The manifest lists the
 * deb per Debian architecture (`files.amd64`, `files.arm64`): only the entry of this
 * machine's architecture is considered, and a manifest without it is invalid rather
 * than an offer of another architecture's package. A flat manifest (`path` and
 * `sha512` at the top) names one package for every architecture and is still accepted.
 */
function linuxFileOf(json, arch) {
  if (json.files === undefined) return fileInfoOf(json);
  const name = debArchOf(arch);
  const files = json.files;
  const entry = name !== null && files !== null && typeof files === 'object' && !Array.isArray(files) ? files[name] : undefined;
  if (entry === null || typeof entry !== 'object') {
    throw updaterError('UPDATE_MANIFEST_INVALID', `latest-linux.json has no file for ${String(arch)}`);
  }
  return fileInfoOf(entry);
}

/**
 * Parse electron-builder `latest.yml` / `latest-mac.yml` or custom `latest-linux.json`.
 * `arch` selects the deb of this machine on Linux and is ignored elsewhere.
 */
export function parseUpdateManifest(text, platform = process.platform, arch = process.arch) {
  if (typeof text !== 'string' || text.trim() === '') {
    throw updaterError('UPDATE_MANIFEST_INVALID', 'empty update manifest');
  }
  if (platform === 'linux') {
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      throw updaterError('UPDATE_MANIFEST_INVALID', 'latest-linux.json is not valid JSON');
    }
    if (json === null || typeof json !== 'object' || Array.isArray(json)) {
      throw updaterError('UPDATE_MANIFEST_INVALID', 'latest-linux.json is not an object');
    }
    if (parseSemver(json.version) === null) {
      throw updaterError('UPDATE_MANIFEST_INVALID', 'manifest missing valid version');
    }
    const file = linuxFileOf(json, arch);
    return {
      version: json.version,
      path: file.path,
      sha512: file.sha512,
      size: file.size,
      forceUpdate: json.forceUpdate === true,
      minSupportedVersion: typeof json.minSupportedVersion === 'string' && parseSemver(json.minSupportedVersion) ? json.minSupportedVersion : null,
    };
  }

  // Minimal safe line-based YAML parser for electron-builder latest*.yml
  const top = {};
  let firstFileUrl = '';
  let firstFileSha512 = '';
  let firstFileSize = 0;
  let inFiles = false;
  let firstFileDone = false;

  for (const rawLine of text.split(/\r?\n/u)) {
    const line = rawLine.trimEnd();
    if (line.trim() === '' || line.trim().startsWith('#')) continue;
    if (/^files:\s*$/u.test(line)) {
      inFiles = true;
      continue;
    }
    if (inFiles && /^\s+-\s+/u.test(line)) {
      if (firstFileUrl !== '') firstFileDone = true;
      if (!firstFileDone) {
        const rest = line.replace(/^\s+-\s+/u, '');
        const kv = /^([A-Za-z0-9_]+):\s*(.+)$/u.exec(rest);
        if (kv && kv[1] === 'url') firstFileUrl = stripQuotes(kv[2]);
      }
      continue;
    }
    if (inFiles && /^\s+/u.test(line)) {
      if (!firstFileDone) {
        const kv = /^\s+([A-Za-z0-9_]+):\s*(.+)$/u.exec(line);
        if (kv) {
          if (kv[1] === 'url') firstFileUrl = stripQuotes(kv[2]);
          else if (kv[1] === 'sha512') firstFileSha512 = stripQuotes(kv[2]);
          else if (kv[1] === 'size') firstFileSize = Number(stripQuotes(kv[2])) || 0;
        }
      }
      continue;
    }
    inFiles = false;
    const kv = /^([A-Za-z0-9_]+):\s*(.+)$/u.exec(line);
    if (kv) {
      top[kv[1]] = stripQuotes(kv[2]);
    }
  }

  if (parseSemver(top.version) === null) {
    throw updaterError('UPDATE_MANIFEST_INVALID', 'manifest missing valid version');
  }
  const artifactPath = assertSafeArtifactName(top.path || firstFileUrl);
  const sha512 = (top.sha512 || firstFileSha512 || '').trim();
  if (sha512 === '') {
    throw updaterError('UPDATE_MANIFEST_INVALID', 'manifest missing sha512');
  }
  return {
    version: top.version,
    path: artifactPath,
    sha512,
    size: firstFileSize,
    forceUpdate: top.forceUpdate === 'true',
    minSupportedVersion: top.minSupportedVersion && parseSemver(top.minSupportedVersion) ? top.minSupportedVersion : null,
  };
}

export function detectWindowsInstallKind(execPath = process.execPath, { platform = process.platform, listDir = readdirSync } = {}) {
  if (platform !== 'win32') return 'default';
  try {
    const entries = listDir(dirname(execPath));
    return entries.some((name) => /^Uninstall .*\.exe$/iu.test(String(name))) ? 'nsis' : 'win-zip';
  } catch {
    return 'nsis';
  }
}

/** The pinned NSIS template reads InstallLocation in the corresponding registry hive. */
export async function readWindowsInstallScope({ guid, execPath, readLocations = readWindowsInstallLocations, resolvePath = realpath }) {
  if (typeof guid !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu.test(guid)) return null;
  async function normalize(path) {
    if (!win32.isAbsolute(path)) return null;
    return win32.normalize(await resolvePath(path)).toLowerCase();
  }
  const runningDir = await normalize(win32.dirname(execPath)).catch(() => null);
  if (runningDir === null) return null;
  const locations = await readLocations(guid).catch(() => null);
  if (!locations) return null;
  const matchesRunningDir = async (location) =>
    typeof location === 'string' && location !== '' && await normalize(location).catch(() => null) === runningDir;
  const [userMatch, machineMatch] = await Promise.all([
    matchesRunningDir(locations.user),
    matchesRunningDir(locations.machine),
  ]);
  if (userMatch && machineMatch) return null;
  if (userMatch) return '/currentuser';
  if (machineMatch) return '/allusers';
  return null;
}

const KNOWN_ELECTRON_FILES = new Set([
  'resources.pak',
  'icudtl.dat',
  'snapshot_blob.bin',
  'v8_context_snapshot.bin',
  'vk_swiftshader_icd.json',
  'dxcompiler.dll',
  'dxil.dll',
  'license.electron.txt',
  'licenses.chromium.html',
]);

const KNOWN_ELECTRON_DIRS = new Set(['locales', 'resources', 'swiftshader']);

const KNOWN_ELECTRON_PATTERNS = [
  /^chrome_.*\.pak$/iu,
  /^d3dcompiler_.*\.dll$/iu,
  /^(?:ffmpeg|libegl|libglesv2|vk_swiftshader|vulkan-1|vcruntime.*|msvcp.*|api-ms-win-.*)\.dll$/iu,
];

const KNOWN_RESOURCES_ENTRIES = new Set([
  'app.asar',
  'app-update.yml',
  'elevate.exe',
  'status.html',
  'runtime-lock.json',
  'primary-runtime-lock.json',
  'primary-runtime-record.json',
  'third-party-sources.txt',
]);

const KNOWN_RESOURCES_DIRS = new Set([
  'app.asar.unpacked', 'dsh', 'dependencies', 'brand-icons', 'pnpm',
  ASSETS_DIR, BIN_DIR, CLI_MAINTENANCE_DIR, PRIMARY_RUNTIME_DIR, TRAY_ICON_PARTS[0],
]);

function isKnownResourcesEntry(name, isDir) {
  const lower = String(name).toLowerCase();
  if (isDir) return KNOWN_RESOURCES_DIRS.has(lower);
  return KNOWN_RESOURCES_ENTRIES.has(lower) || /^tray-icon\./iu.test(lower) || /^(?:license|notice|third-party)/iu.test(lower);
}

function isFlatExtensionDir(dirPath, extPattern, listDir) {
  let entries;
  try {
    entries = listDir(dirPath, { withFileTypes: true });
  } catch {
    return false;
  }
  for (const entry of entries) {
    const name = typeof entry === 'string' ? entry : entry.name;
    if (entry.isFile?.() === false || !extPattern.test(String(name))) return false;
  }
  return true;
}

/** Recognize the app's root layout before inspecting its bundled subdirectories. */
function hasDedicatedAppLayout(appDir, exeName, listDir) {
  if (!appDir || !exeName || dirname(appDir) === appDir) return false;
  let entries;
  try {
    if (!lstatSync(appDir).isDirectory()) return false;
    entries = listDir(appDir, { withFileTypes: true });
  } catch {
    return false;
  }
  const exeLower = exeName.toLowerCase();
  let hasExe = false;
  let hasResources = false;
  for (const entry of entries) {
    const name = typeof entry === 'string' ? entry : entry.name;
    const lower = String(name).toLowerCase();
    const isDir = typeof entry === 'object' && entry !== null && typeof entry.isDirectory === 'function' ? entry.isDirectory() : KNOWN_ELECTRON_DIRS.has(lower);
    if (!isDir && entry.isFile?.() === false) return false;
    if (lower === exeLower && !isDir) {
      hasExe = true;
      continue;
    }
    if (isDir) {
      if (!KNOWN_ELECTRON_DIRS.has(lower)) return false;
      const subDir = join(appDir, String(name));
      if (lower === 'locales' && !isFlatExtensionDir(subDir, /\.pak$/iu, listDir)) return false;
      if (lower === 'swiftshader' && !isFlatExtensionDir(subDir, /\.dll$/iu, listDir)) return false;
      if (lower === 'resources') {
        let resEntries;
        try {
          resEntries = listDir(subDir, { withFileTypes: true });
        } catch {
          return false;
        }
        let hasAppAsar = false;
        for (const resEntry of resEntries) {
          const resName = typeof resEntry === 'string' ? resEntry : resEntry.name;
          const resIsDir = resEntry.isDirectory?.() ?? KNOWN_RESOURCES_DIRS.has(String(resName).toLowerCase());
          if (!resIsDir && resEntry.isFile?.() === false) return false;
          if (!resIsDir && String(resName).toLowerCase() === 'app.asar') hasAppAsar = true;
          if (!isKnownResourcesEntry(resName, resIsDir)) return false;
        }
        if (!hasAppAsar) return false;
        hasResources = true;
      }
      continue;
    }
    if (KNOWN_ELECTRON_FILES.has(lower) || KNOWN_ELECTRON_PATTERNS.some((re) => re.test(lower))) {
      continue;
    }
    return false;
  }
  return hasExe && hasResources;
}

/** Check the same portable layout that the swap helper will accept. */
export function isDedicatedAppDir(appDir, exeName, { listDir = readdirSync } = {}) {
  try {
    portableAppLayout(appDir, exeName, listDir);
    return true;
  } catch {
    return false;
  }
}

export function manifestNameForPlatform(platform = process.platform, installKind = 'nsis') {
  if (platform === 'win32') return installKind === 'win-zip' ? 'latest-win-zip.yml' : 'latest.yml';
  if (platform === 'darwin') return 'latest-mac.yml';
  return 'latest-linux.json';
}

/**
 * Canonical string signed by the independent release Ed25519 key.
 */
export function manifestSigningPayload({ platform, channel, manifest }) {
  return [
    platform,
    channel,
    manifest.version,
    manifest.path,
    manifest.sha512,
    manifest.forceUpdate ? '1' : '0',
    manifest.minSupportedVersion ?? '',
  ].join('\n');
}

export function verifyManifestSignature({ publicKey, signatureText, platform, channel, manifest }) {
  if (typeof publicKey !== 'string' || publicKey.trim() === '') {
    throw updaterError('UPDATE_SIGNATURE_INVALID', 'release public key is missing');
  }
  if (typeof signatureText !== 'string' || signatureText.trim() === '') {
    throw updaterError('UPDATE_SIGNATURE_INVALID', 'release manifest signature is missing');
  }
  const payload = Buffer.from(manifestSigningPayload({ platform, channel, manifest }), 'utf8');
  let valid = false;
  try {
    valid = cryptoVerify(null, payload, publicKey, Buffer.from(signatureText.trim(), 'base64'));
  } catch {
    valid = false;
  }
  if (!valid) {
    throw updaterError('UPDATE_SIGNATURE_INVALID', 'release manifest signature verification failed');
  }
  return true;
}

/**
 * Decode a gzipped electron-builder `.blockmap` buffer.
 */
export function parseBlockmap(buffer) {
  let json;
  try {
    json = JSON.parse(gunzipSync(buffer).toString('utf8'));
  } catch {
    throw updaterError('UPDATE_BLOCKMAP_INVALID', 'failed to decode blockmap');
  }
  if (!Array.isArray(json?.files) || json.files.length === 0) {
    throw updaterError('UPDATE_BLOCKMAP_INVALID', 'blockmap contains no files');
  }
  return json;
}

/**
 * Compute byte-level copy/fetch operations to reconstruct the new artifact from an old artifact
 * using electron-builder `.blockmap` descriptors.
 */
export function planBlockmapDownload({ oldBlockmap, newBlockmap }) {
  const oldIndex = new Map();
  for (const file of oldBlockmap.files ?? []) {
    let offset = file.offset ?? 0;
    const sizes = file.sizes ?? [];
    const checksums = file.checksums ?? [];
    for (let i = 0; i < sizes.length; i += 1) {
      const hash = checksums[i];
      const size = sizes[i];
      if (hash && typeof size === 'number' && !oldIndex.has(hash)) {
        oldIndex.set(hash, { offset, size });
      }
      offset += size;
    }
  }

  const operations = [];
  let reusedBytes = 0;
  let fetchBytes = 0;

  for (const file of newBlockmap.files ?? []) {
    let newOffset = file.offset ?? 0;
    const sizes = file.sizes ?? [];
    const checksums = file.checksums ?? [];
    for (let i = 0; i < sizes.length; i += 1) {
      const size = sizes[i];
      const hash = checksums[i];
      const match = hash ? oldIndex.get(hash) : undefined;
      if (match && match.size === size) {
        const last = operations[operations.length - 1];
        if (last && last.type === 'reuse' && last.oldOffset + last.length === match.offset && last.newOffset + last.length === newOffset) {
          last.length += size;
        } else {
          operations.push({ type: 'reuse', oldOffset: match.offset, newOffset, length: size });
        }
        reusedBytes += size;
      } else {
        const last = operations[operations.length - 1];
        if (last && last.type === 'fetch' && last.newOffset + last.length === newOffset) {
          last.length += size;
        } else {
          operations.push({ type: 'fetch', newOffset, length: size });
        }
        fetchBytes += size;
      }
      newOffset += size;
    }
  }

  return { operations, reusedBytes, fetchBytes, totalBytes: reusedBytes + fetchBytes };
}

export async function verifySha512(filePath, expected) {
  if (typeof expected !== 'string' || expected.trim() === '') {
    throw updaterError('UPDATE_CHECKSUM_MISMATCH', 'expected SHA-512 is missing');
  }
  const hash = createHash('sha512');
  await new Promise((resolve, reject) => {
    const stream = createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', resolve);
    stream.on('error', reject);
  });
  const digest = hash.digest();
  const expectedNorm = expected.trim();
  const actualBase64 = digest.toString('base64');
  const actualHex = digest.toString('hex');
  if (actualBase64 !== expectedNorm && actualHex !== expectedNorm.toLowerCase()) {
    throw updaterError('UPDATE_CHECKSUM_MISMATCH', 'downloaded update failed SHA-512 verification');
  }
  return true;
}

async function verifyLocalPackage(filePath, expected) {
  if (!(await lstat(filePath)).isFile()) {
    throw updaterError('UPDATE_CHECKSUM_MISMATCH', 'update package must be a regular file');
  }
  await verifySha512(filePath, expected);
}

async function defaultFetchText(url, { signal } = {}) {
  const response = await fetch(url, { redirect: 'error', signal });
  if (!response.ok) throw updaterError('UPDATE_HTTP_ERROR', `HTTP ${response.status} fetching ${url}`);
  return response.text();
}

async function defaultFetchBuffer(url, headers = {}, { signal } = {}) {
  const response = await fetch(url, { headers, redirect: 'error', signal });
  if (!response.ok && response.status !== 206) {
    throw updaterError('UPDATE_HTTP_ERROR', `HTTP ${response.status} fetching ${url}`);
  }
  return Buffer.from(await response.arrayBuffer());
}

async function defaultDownloadFile(url, destPath) {
  const response = await fetch(url, { redirect: 'error' });
  if (!response.ok || !response.body) {
    throw updaterError('UPDATE_HTTP_ERROR', `HTTP ${response.status} downloading ${url}`);
  }
  await pipeline(Readable.fromWeb(response.body), createWriteStream(destPath));
}

async function readBaseline(cacheDir) {
  if (!cacheDir) return null;
  try {
    const raw = JSON.parse(await readFile(join(cacheDir, BASELINE_FILE), 'utf8'));
    if (typeof raw?.installerPath === 'string' && typeof raw?.blockmapPath === 'string') {
      return raw;
    }
  } catch {
    // Missing or unreadable baseline simply skips incremental reuse.
  }
  return null;
}

async function writeBaseline(cacheDir, installerPath, blockmapBuffer) {
  if (!cacheDir || !blockmapBuffer) return;
  try {
    const inCacheDir = resolve(dirname(installerPath)) === resolve(cacheDir);
    const baseInstaller = inCacheDir ? installerPath : join(cacheDir, 'baseline-installer.bin');
    const baseBlockmap = join(cacheDir, 'baseline-installer.blockmap');
    if (!inCacheDir) await copyFile(installerPath, baseInstaller);
    await writeFile(baseBlockmap, blockmapBuffer);
    await writeFile(join(cacheDir, BASELINE_FILE), JSON.stringify({ installerPath: baseInstaller, blockmapPath: baseBlockmap }));
  } catch {
    // Baseline caching is best-effort.
  }
}

async function pruneCacheDir(cacheDir, keepNames = []) {
  if (!cacheDir) return;
  const keep = new Set(keepNames.filter(Boolean));
  let entries;
  try {
    entries = await readdir(cacheDir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (!entry.isFile() || keep.has(entry.name)) continue;
    if (/\.(?:exe|zip|dmg|deb|bin|blockmap)$/iu.test(entry.name)) {
      await unlink(join(cacheDir, entry.name)).catch(() => {});
    }
  }
}

async function readForcePolicy(cacheDir, { feedUrl, channel }) {
  if (!cacheDir) return null;
  try {
    const raw = JSON.parse(await readFile(join(cacheDir, POLICY_FILE), 'utf8'));
    if (raw?.feedUrl === feedUrl && raw?.channel === channel && typeof raw?.targetVersion === 'string') {
      return raw;
    }
  } catch {
    // No persisted force policy.
  }
  return null;
}

async function writeForcePolicy(cacheDir, policy) {
  if (!cacheDir) return;
  try {
    await mkdir(cacheDir, { recursive: true });
    await writeFile(join(cacheDir, POLICY_FILE), JSON.stringify(policy));
  } catch {
    // Best-effort persistence.
  }
}

async function clearForcePolicy(cacheDir) {
  if (!cacheDir) return;
  await rm(join(cacheDir, POLICY_FILE), { force: true }).catch(() => {});
}

function withTimeout(promiseFactory, timeoutMs) {
  const controller = new AbortController();
  let timer;
  const timeoutPromise = new Promise((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(updaterError('UPDATE_CHECK_TIMEOUT', `update check timed out after ${timeoutMs}ms`));
    }, timeoutMs);
  });
  return Promise.race([promiseFactory(controller.signal), timeoutPromise]).finally(() => clearTimeout(timer));
}

/**
 * Create the desktop updater state machine.
 */
export function createUpdater({
  currentVersion,
  platform = process.platform,
  arch = process.arch,
  installKind = 'nsis',
  windowsFoundationMaintenance = false,
  resolveNsisScope = async () => null,
  nsisInstallDir = null,
  isDedicatedDir = () => false,
  feedUrl,
  channel = 'stable',
  publicKey = null,
  requireSignature = false,
  checkTimeoutMs = DEFAULT_CHECK_TIMEOUT_MS,
  cacheDir,
  previousInstallerPath = null,
  previousBlockmapPath = null,
  fetchText = defaultFetchText,
  fetchBuffer = defaultFetchBuffer,
  downloadFile = defaultDownloadFile,
  checkDiskSpace = statfs,
  onStateChange = () => {},
} = {}) {
  // Neither a verified download nor a force-update policy proves that the
  // old Foundation archives survive replacement, or that the new workspace
  // is ready. Employee deliveries hand this maintenance to an administrator.
  const maintenanceOnly = platform === 'win32' && windowsFoundationMaintenance === true;
  // The shell passes the feed and channel normalized by readUpdateConfig.
  const scopeKey = createHash('sha256').update(JSON.stringify([feedUrl, channel])).digest('hex');
  let actionInFlight = false;
  let nsisScope = null;
  let zipCanReplace = false;
  let state = {
    status: 'idle',
    currentVersion,
    available: null,
    downloadedPath: null,
    incremental: null,
    error: null,
  };

  const setState = (patch) => {
    state = { ...state, ...patch };
    onStateChange({ ...state });
    return { ...state };
  };

  function isForcedByPolicy(policy) {
    if (!policy) return false;
    if (policy.minSupportedVersion && compareSemver(policy.minSupportedVersion, currentVersion) > 0) return true;
    if (policy.forceUpdate === true && compareSemver(policy.targetVersion, currentVersion) > 0) return true;
    return false;
  }

  async function checkForUpdates() {
    if (actionInFlight || state.status === 'checking' || state.status === 'downloading') return { ...state };
    setState({ status: 'checking', downloadedPath: null, incremental: null, error: null });
    try {
      const manifestUrl = `${feedUrl}/${channel}/${manifestNameForPlatform(platform, installKind)}`;
      const { text, sigText } = await withTimeout(async (signal) => {
        const fetchedText = await fetchText(manifestUrl, { signal });
        const needSig = requireSignature || (typeof publicKey === 'string' && publicKey.trim() !== '');
        const fetchedSig = needSig ? await fetchText(`${manifestUrl}.sig`, { signal }) : null;
        return { text: fetchedText, sigText: fetchedSig };
      }, checkTimeoutMs);

      const manifest = parseUpdateManifest(text, platform, arch);
      if (requireSignature || (typeof publicKey === 'string' && publicKey.trim() !== '')) {
        verifyManifestSignature({ publicKey, signatureText: sigText, platform, channel, manifest });
      }

      const extension = platform === 'win32' ? (installKind === 'win-zip' ? '.zip' : '.exe') :
        platform === 'darwin' ? '.dmg' : '.deb';
      if (!manifest.path.toLowerCase().endsWith(extension)) {
        throw updaterError('UPDATE_MANIFEST_INVALID', 'package format does not match this installation');
      }

      const hasNewer = compareSemver(manifest.version, currentVersion) > 0;
      const force =
        hasNewer &&
        (manifest.forceUpdate === true ||
          (manifest.minSupportedVersion !== null && compareSemver(manifest.minSupportedVersion, currentVersion) > 0));

      if (force) {
        await writeForcePolicy(cacheDir, {
          feedUrl,
          channel,
          targetVersion: manifest.version,
          minSupportedVersion: manifest.minSupportedVersion,
          forceUpdate: manifest.forceUpdate,
        });
      } else {
        await clearForcePolicy(cacheDir);
      }

      if (!hasNewer) {
        const storedBaseline = await readBaseline(cacheDir);
        await pruneCacheDir(cacheDir, [
          storedBaseline?.installerPath ? basename(storedBaseline.installerPath) : null,
          'baseline-installer.blockmap',
        ]);
        return setState({ status: 'idle', available: null });
      }
      return setState({
        status: 'available',
        available: {
          ...manifest,
          force,
          downloadUrl: `${feedUrl}/${channel}/${manifest.path}`,
          blockmapUrl: platform === 'win32' && installKind !== 'win-zip' ? `${feedUrl}/${channel}/${manifest.path}.blockmap` : null,
        },
      });
    } catch (error) {
      const persisted = await readForcePolicy(cacheDir, { feedUrl, channel });
      if (isForcedByPolicy(persisted)) {
        return setState({
          status: 'available',
          available: {
            version: persisted.targetVersion,
            path: '',
            sha512: '',
            size: 0,
            forceUpdate: persisted.forceUpdate === true,
            minSupportedVersion: persisted.minSupportedVersion ?? null,
            force: true,
            fromPersistedPolicy: true,
            downloadUrl: null,
            blockmapUrl: null,
          },
          error: { code: error?.code ?? 'UPDATE_CHECK_FAILED', message: error?.message ?? String(error) },
        });
      }
      return setState({ status: 'error', available: null, error: { code: error?.code ?? 'UPDATE_CHECK_FAILED', message: error?.message ?? String(error) } });
    }
  }

  async function downloadWithBlockmap(targetPath, oldInstaller, oldBlockmap) {
    if (!oldInstaller || !oldBlockmap || !state.available?.blockmapUrl) return null;
    try {
      const [oldMapBuf, newMapBuf] = await Promise.all([
        readFile(oldBlockmap),
        fetchBuffer(state.available.blockmapUrl),
      ]);
      const plan = planBlockmapDownload({
        oldBlockmap: parseBlockmap(oldMapBuf),
        newBlockmap: parseBlockmap(newMapBuf),
      });
      if (plan.totalBytes === 0 || plan.reusedBytes === 0) return null;

      const oldHandle = await open(oldInstaller, 'r');
      const newHandle = await open(targetPath, 'w');
      try {
        for (const op of plan.operations) {
          if (op.type === 'reuse') {
            const buf = Buffer.allocUnsafe(op.length);
            await oldHandle.read(buf, 0, op.length, op.oldOffset);
            await newHandle.write(buf, 0, op.length, op.newOffset);
          } else {
            const end = op.newOffset + op.length - 1;
            const buf = await fetchBuffer(state.available.downloadUrl, { Range: `bytes=${op.newOffset}-${end}` });
            if (buf.length !== op.length) throw updaterError('UPDATE_RANGE_INVALID', 'unexpected range response length');
            await newHandle.write(buf, 0, op.length, op.newOffset);
          }
        }
      } finally {
        await oldHandle.close();
        await newHandle.close();
      }
      return {
        incremental: { reusedBytes: plan.reusedBytes, fetchBytes: plan.fetchBytes, totalBytes: plan.totalBytes },
        newMapBuf,
      };
    } catch {
      await rm(targetPath, { force: true }).catch(() => {});
      return null;
    }
  }

  async function downloadUpdate() {
    if (state.status !== 'available' || !state.available) {
      throw updaterError('UPDATE_NOT_AVAILABLE', 'no available update to download');
    }
    if (!state.available.downloadUrl || !state.available.path) {
      return setState({
        status: 'error',
        downloadedPath: null,
        error: state.error ?? { code: 'UPDATE_OFFLINE', message: 'update feed is unreachable' },
      });
    }
    setState({ status: 'downloading', error: null });
    const targetPath = join(cacheDir, state.available.path);
    try {
      await mkdir(cacheDir, { recursive: true });
      // Only reuse bytes that match the manifest validated by the current check.
      try {
        await verifyLocalPackage(targetPath, state.available.sha512);
        return packageReady(targetPath, null);
      } catch {
        await unlink(targetPath).catch((error) => {
          if (error?.code !== 'ENOENT') throw error;
        });
      }
      if (state.available.size > 0) {
        const stats = await checkDiskSpace(cacheDir).catch(() => null);
        if (stats && BigInt(stats.bavail) * BigInt(stats.bsize) < BigInt(state.available.size)) {
          throw updaterError('UPDATE_DISK_SPACE_LOW', 'insufficient disk space for update download');
        }
      }
      const storedBaseline = (!previousInstallerPath || !previousBlockmapPath) ? await readBaseline(cacheDir) : null;
      const oldInstaller = previousInstallerPath ?? storedBaseline?.installerPath ?? null;
      const oldBlockmap = previousBlockmapPath ?? storedBaseline?.blockmapPath ?? null;

      let incremental = null;
      let cachedBlockmap = null;

      const diffResult = await downloadWithBlockmap(targetPath, oldInstaller, oldBlockmap);
      if (diffResult !== null) {
        try {
          await verifyLocalPackage(targetPath, state.available.sha512);
          incremental = diffResult.incremental;
          cachedBlockmap = diffResult.newMapBuf;
        } catch {
          // Corrupted old baseline or partial diff: clean up and fall back once to full download.
          await unlink(targetPath).catch(() => {});
          incremental = null;
        }
      }

      if (incremental === null) {
        await downloadFile(state.available.downloadUrl, targetPath);
        await verifyLocalPackage(targetPath, state.available.sha512);
        if (state.available.blockmapUrl) {
          cachedBlockmap = await fetchBuffer(state.available.blockmapUrl).catch(() => null);
        }
      }

      await writeBaseline(cacheDir, targetPath, cachedBlockmap);
      await pruneCacheDir(cacheDir, [basename(targetPath), cachedBlockmap ? 'baseline-installer.blockmap' : null]);
      return packageReady(targetPath, incremental);
    } catch (error) {
      await unlink(targetPath).catch(() => {});
      return setState({
        status: 'error',
        downloadedPath: null,
        error: { code: error?.code ?? 'UPDATE_DOWNLOAD_FAILED', message: error?.message ?? String(error) },
      });
    }
  }

  async function packageReady(downloadedPath, incremental) {
    if (platform === 'win32' && !maintenanceOnly) {
      if (installKind === 'win-zip') zipCanReplace = isDedicatedDir();
      else nsisScope = await resolveNsisScope().catch(() => null);
    }
    return setState({ status: 'ready', downloadedPath, incremental });
  }

  function getAction() {
    if (state.status !== 'ready' || !state.downloadedPath || !state.available) return null;
    if (compareSemver(state.available.version, currentVersion) <= 0) return null;
    if (maintenanceOnly) return 'reveal-managed';
    if (platform === 'win32') {
      if (installKind !== 'win-zip') return nsisScope === '/currentuser' || nsisScope === '/allusers' ? 'install-nsis' : 'reveal-nsis';
      return zipCanReplace ? 'install-zip' : 'reveal-zip';
    }
    return platform === 'darwin' ? 'open-dmg' : 'open-deb';
  }

  async function assertVerifiedPackage(path) {
    try {
      await verifyLocalPackage(path, state.available.sha512);
    } catch {
      const error = updaterError('UPDATE_PACKAGE_CHANGED', 'update package is missing or has changed');
      setState({ status: 'error', downloadedPath: null, incremental: null, error: { code: error.code, message: error.message } });
      throw error;
    }
  }

  async function withReadyPackage(performAction) {
    if (actionInFlight) throw updaterError('UPDATE_ACTION_IN_PROGRESS', 'an update action is in progress');
    const action = getAction();
    if (action === null) throw updaterError('UPDATE_NOT_READY', 'update has not been downloaded and verified');
    actionInFlight = true;
    try {
      return await performAction(action, state.downloadedPath);
    } finally {
      actionInFlight = false;
    }
  }

  async function openUpdatePackage({ openPath, showInFolder, reveal = false }) {
    return withReadyPackage(async (action, path) => {
      if (!reveal && (action === 'install-nsis' || action === 'install-zip')) {
        throw updaterError('UPDATE_OPEN_FAILED', 'this update requires the application installation action');
      }
      await assertVerifiedPackage(path);
      const locate = reveal || action.startsWith('reveal-');
      try {
        if (locate) {
          await showInFolder(path);
        } else {
          const error = await openPath(path);
          if (typeof error === 'string' && error !== '') throw updaterError('UPDATE_OPEN_FAILED', error);
        }
      } catch {
        throw updaterError('UPDATE_OPEN_FAILED', locate ? 'could not show the update package' : 'could not open the update package');
      }
      return { action: locate ? action.replace(/^(?:open|install)-/u, 'reveal-') : action, path };
    });
  }

  async function confirmInstallLocation(isZip) {
    if (isZip) {
      if (!isDedicatedDir()) {
        zipCanReplace = false;
        throw updaterError('UPDATE_MANUAL_INSTALL_REQUIRED', 'the application directory now requires a manual update');
      }
    } else if (await resolveNsisScope().catch(() => null) !== nsisScope) {
      nsisScope = null;
      throw updaterError('UPDATE_INSTALL_SCOPE_CHANGED', 'the installation scope could not be confirmed');
    }
  }

  async function applyUpdate({ stopRuntime, spawnInstaller, applyZipUpdate }) {
    return withReadyPackage(async (action, path) => {
      const isZip = action === 'install-zip';
      if (!isZip && action !== 'install-nsis') {
        throw updaterError('UPDATE_MANUAL_INSTALL_REQUIRED', 'this update must be installed manually');
      }
      if (typeof (isZip ? applyZipUpdate : spawnInstaller) !== 'function') {
        throw updaterError('UPDATE_APPLY_FAILED', 'the update installer is unavailable');
      }

      await assertVerifiedPackage(path);
      await confirmInstallLocation(isZip);
      // Release the runtime's port and file handles before starting the installer.
      await stopRuntime();
      await assertVerifiedPackage(path);
      await confirmInstallLocation(isZip);
      let processId;
      try {
        const nsisArgs = nsisInstallDir ? ['--updated', nsisScope, `/D=${nsisInstallDir}`] : ['--updated', nsisScope];
        processId = await (isZip ? applyZipUpdate(path) : spawnInstaller(path, nsisArgs));
      } catch (error) {
        if (isZip && error?.code === 'UPDATE_MANUAL_INSTALL_REQUIRED') zipCanReplace = false;
        throw error;
      }
      return {
        action: isZip ? 'zip-replace' : 'nsis-install',
        path,
        ...(Number.isSafeInteger(processId) && processId > 0 ? { processId } : {}),
      };
    });
  }

  return {
    getState: () => ({ ...state }),
    getScopeKey: () => scopeKey,
    getAction,
    checkForUpdates,
    downloadUpdate,
    openUpdatePackage,
    applyUpdate,
  };
}

function quoteWindowsArg(arg) {
  const value = String(arg);
  if (value !== '' && !/[\s"]/u.test(value)) return value;
  return `"${value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/g, '$1$1')}"`;
}

/**
 * NSIS requires a trailing `/D=<dir>` argument to remain unquoted even when
 * the path contains spaces, so Windows launches use `windowsVerbatimArguments`.
 */
export function windowsInstallerSpawnOptions(installerPath, args, platform = process.platform) {
  if (platform !== 'win32') return { args, options: {} };
  const lastArg = args.at(-1);
  if (typeof lastArg !== 'string' || !lastArg.startsWith('/D=')) {
    return { args, options: {} };
  }
  const verbatimArgs = [...args.slice(0, -1).map(quoteWindowsArg), lastArg];
  return {
    args: verbatimArgs,
    options: {
      argv0: quoteWindowsArg(installerPath),
      windowsVerbatimArguments: true,
    },
  };
}

function trustedSystemTool(...segments) {
  const sysRoot = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows';
  return join(sysRoot, 'System32', ...segments);
}

async function readWindowsInstallLocations(guid) {
  const command = [
    '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)',
    '$Key = "Software\\" + $env:HELUO_UPDATE_GUID',
    '$User = Get-ItemPropertyValue -LiteralPath ("HKCU:\\" + $Key) -Name InstallLocation -ErrorAction SilentlyContinue',
    '$Machine = Get-ItemPropertyValue -LiteralPath ("HKLM:\\" + $Key) -Name InstallLocation -ErrorAction SilentlyContinue',
    '@{ user = $User; machine = $Machine } | ConvertTo-Json -Compress',
  ].join('\n');
  const { stdout } = await executeFile(trustedSystemTool('WindowsPowerShell', 'v1.0', 'powershell.exe'), [
    '-NoProfile', '-NonInteractive', '-Command', command,
  ], { timeout: 3_000, windowsHide: true, env: { ...process.env, HELUO_UPDATE_GUID: guid } });
  return JSON.parse(stdout);
}

async function defaultExtractZip(zipPath, destDir) {
  const options = { cwd: destDir, windowsHide: true };
  try {
    await executeFile(trustedSystemTool('tar.exe'), ['-xf', zipPath, '-C', destDir], options);
  } catch {
    await executeFile(
      trustedSystemTool('WindowsPowerShell', 'v1.0', 'powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-Command', 'Expand-Archive -LiteralPath $env:HELUO_UPDATE_ZIP -DestinationPath $env:HELUO_UPDATE_STAGE -Force -ErrorAction Stop'],
      { ...options, env: { ...process.env, HELUO_UPDATE_ZIP: zipPath, HELUO_UPDATE_STAGE: destDir } },
    );
  }
}

function defaultSpawnSwap(scriptPath, args, { cwd } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      trustedSystemTool('WindowsPowerShell', 'v1.0', 'powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', scriptPath, ...args],
      { cwd: cwd ?? dirname(scriptPath), detached: true, stdio: 'ignore', windowsHide: true },
    );
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve(child.pid);
    });
  });
}

function findExtractedAppDir(stagingRoot, exeName) {
  const hasAppPayload = (dir) => existsSync(join(dir, exeName)) && existsSync(join(dir, 'resources', 'app.asar'));
  if (hasAppPayload(stagingRoot)) return stagingRoot;
  for (const entry of readdirSync(stagingRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const candidate = join(stagingRoot, entry.name);
    if (hasAppPayload(candidate)) return candidate;
  }
  return null;
}

function portableAppLayout(appDir, exeName, listDir = readdirSync) {
  if (!hasDedicatedAppLayout(appDir, exeName, listDir)) {
    throw updaterError('UPDATE_MANUAL_INSTALL_REQUIRED', 'application directory contains non-application files; please update manually');
  }
  return listDir(appDir, { withFileTypes: true, recursive: true }).map((entry) => {
    if (!entry.isDirectory() && !entry.isFile()) {
      throw updaterError('UPDATE_MANUAL_INSTALL_REQUIRED', 'application directory contains a special file; please update manually');
    }
    const path = relative(appDir, join(entry.parentPath, entry.name)).split(sep).join('/');
    return `${entry.isDirectory() ? 'd' : 'f'}:${path}`;
  }).sort();
}

const WIN_ZIP_SWAP_PS1 = [
  'param(',
  '  [Parameter(Mandatory=$true)][int]$OldPid,',
  '  [Parameter(Mandatory=$true)][string]$AppDir,',
  '  [Parameter(Mandatory=$true)][string]$NewDir,',
  '  [Parameter(Mandatory=$true)][string]$StagingRoot,',
  '  [Parameter(Mandatory=$true)][string]$ExeName,',
  '  [Parameter(Mandatory=$true)][string]$ZipPath',
  ')',
  '$ErrorActionPreference = "Stop"',
  '$ParentDir = Split-Path -Parent $AppDir',
  '$AppName = Split-Path -Leaf $AppDir',
  '$StageName = Split-Path -Leaf $StagingRoot',
  '$BackupName = "${StageName}_old"',
  '$BackupPath = Join-Path $ParentDir $BackupName',
  '$BadName = "${StageName}_failed"',
  '$ExpectedLayout = "${PSCommandPath}.json"',
  '$OldExited = $false',
  '$OldInPlace = $true',
  '$MovedNew = $false',
  'function Assert-AppLayout([string]$Root) {',
  '  $Expected = New-Object "System.Collections.Generic.HashSet[string]"',
  '  foreach ($Path in (Get-Content -LiteralPath $ExpectedLayout -Raw -Encoding UTF8 | ConvertFrom-Json)) {',
  '    [void] $Expected.Add($Path)',
  '  }',
  '  if ((Get-Item -LiteralPath $Root -Force).Attributes -band [System.IO.FileAttributes]::ReparsePoint) {',
  '    throw "Application directory changed during the update"',
  '  }',
  '  $Pending = New-Object "System.Collections.Generic.Stack[string]"',
  '  $Pending.Push($Root)',
  '  while ($Pending.Count -gt 0) {',
  '    foreach ($Entry in (Get-ChildItem -LiteralPath ($Pending.Pop()) -Force)) {',
  '      if ($Entry.Attributes -band [System.IO.FileAttributes]::ReparsePoint) {',
  '        throw "Application directory changed during the update"',
  '      }',
  '      $Path = $Entry.FullName.Substring($Root.Length + 1).Replace([char]92, [char]47)',
  '      $Kind = "f:"',
  '      if ($Entry.PSIsContainer) {',
  '        $Kind = "d:"',
  '        $Pending.Push($Entry.FullName)',
  '      }',
  '      if (-not $Expected.Remove($Kind + $Path)) { throw "Application directory changed during the update" }',
  '    }',
  '  }',
  '  if ($Expected.Count -ne 0) { throw "Application directory changed during the update" }',
  '}',
  'function Start-CheckedApp([string]$Directory) {',
  '  $Process = Start-Process -FilePath (Join-Path $Directory $ExeName) -WorkingDirectory $ParentDir -PassThru',
  '  Start-Sleep -Seconds 3',
  '  $Process.Refresh()',
  '  if ($Process.HasExited) { throw "Application exited prematurely with code $($Process.ExitCode)" }',
  '}',
  'try {',
  '  for ($i = 0; $i -lt 120; $i++) {',
  '    if (-not (Get-Process -Id $OldPid -ErrorAction SilentlyContinue)) { break }',
  '    Start-Sleep -Milliseconds 250',
  '  }',
  '  if (Get-Process -Id $OldPid -ErrorAction SilentlyContinue) { throw "The old application is still running" }',
  '  $OldExited = $true',
  '  for ($attempt = 0; $attempt -lt 15; $attempt++) {',
  '    if ($OldInPlace) { Assert-AppLayout $AppDir }',
  '    try {',
  '      if ($OldInPlace) {',
  '        Rename-Item -LiteralPath $AppDir -NewName $BackupName',
  '        $OldInPlace = $false',
  '      }',
  '      Assert-AppLayout $BackupPath',
  '      [System.IO.Directory]::Move($NewDir, $AppDir)',
  '      $MovedNew = $true',
  '      break',
  '    } catch {',
  '      if ($attempt -eq 14) { throw }',
  '      Start-Sleep -Milliseconds 500',
  '    }',
  '  }',
  '  Start-CheckedApp $AppDir',
  '  # Keep the previous directory, including any files placed inside bundled resource folders.',
  '  Remove-Item -LiteralPath $ZipPath -Force -ErrorAction SilentlyContinue',
  '} catch {',
  '  $SwapError = $_',
  '  for ($r = 0; -not $OldInPlace -and $r -lt 15; $r++) {',
  '    try {',
  '      if (Test-Path -LiteralPath $AppDir) {',
  '        if (-not $MovedNew) { break }',
  '        Rename-Item -LiteralPath $AppDir -NewName $BadName',
  '        $MovedNew = $false',
  '      }',
  '      Rename-Item -LiteralPath $BackupPath -NewName $AppName',
  '      $OldInPlace = $true',
  '      break',
  '    } catch {',
  '      Start-Sleep -Milliseconds 500',
  '    }',
  '  }',
  '  if ($OldExited) {',
  '    if ($OldInPlace) {',
  '      try {',
  '        Start-CheckedApp $AppDir',
  '        $RecoveryText = "更新未完成。旧版已恢复，可在版本与更新中重试。"',
  '      } catch {',
  '        $RecoveryText = "无法自动打开旧版，请检查原安装目录。`r`n$AppDir"',
  '      }',
  '    } elseif (Test-Path -LiteralPath $BackupPath) {',
  '      $RecoveryText = "未能将旧版恢复到原位置。旧版备份：`r`n$BackupPath"',
  '    } else {',
  '      $RecoveryText = "未能恢复旧版。请核对原安装位置或联系管理员。"',
  '    }',
  '    try {',
  '      Add-Type -AssemblyName System.Windows.Forms',
  '      [void][System.Windows.Forms.MessageBox]::Show($RecoveryText, "小原 Work 更新未完成")',
  '    } catch { }',
  '  }',
  '  throw $SwapError',
  '} finally {',
  '  Remove-Item -LiteralPath $StagingRoot -Recurse -Force -ErrorAction SilentlyContinue',
  '  Remove-Item -LiteralPath (Split-Path -Parent $PSCommandPath) -Recurse -Force -ErrorAction SilentlyContinue',
  '}',
  '',
].join('\r\n');

/**
 * Extract a verified Windows portable zip into a short sibling directory, then
 * launch a detached PowerShell swap script that atomically swaps directories
 * after the current process exits and restarts the updated executable.
 */
export async function applyWindowsZipUpdate({
  zipPath,
  execPath = process.execPath,
  pid = process.pid,
  tempDir = tmpdir(),
  extractZip = defaultExtractZip,
  beforeHandoff = () => {},
  spawnSwap = defaultSpawnSwap,
} = {}) {
  const appDir = dirname(execPath);
  const exeName = basename(execPath);
  let stagingRoot;
  let helperDir;
  try {
    const expectedLayout = JSON.stringify(portableAppLayout(appDir, exeName));
    stagingRoot = await mkdtemp(join(dirname(appDir), `._hf_u_${pid}_`));
    await extractZip(zipPath, stagingRoot);
    const newDir = findExtractedAppDir(stagingRoot, exeName);
    if (newDir === null) {
      throw updaterError('UPDATE_APPLY_FAILED', `extracted zip archive does not contain ${exeName}`);
    }
    if (JSON.stringify(portableAppLayout(appDir, exeName)) !== expectedLayout) {
      throw updaterError('UPDATE_MANUAL_INSTALL_REQUIRED', 'application directory changed during the update; please update manually');
    }

    await mkdir(tempDir, { recursive: true });
    helperDir = await mkdtemp(join(tempDir, 'hf-zip-swap-'));
    const scriptPath = join(helperDir, 'swap.ps1');
    // Windows PowerShell 5.1 needs a BOM for the localized recovery message.
    await writeFile(scriptPath, `\uFEFF${WIN_ZIP_SWAP_PS1}`, 'utf8');
    await writeFile(`${scriptPath}.json`, expectedLayout, { encoding: 'utf8', mode: 0o600 });
    beforeHandoff();
    return await spawnSwap(scriptPath, [
      '-OldPid', String(pid),
      '-AppDir', appDir,
      '-NewDir', newDir,
      '-StagingRoot', stagingRoot,
      '-ExeName', exeName,
      '-ZipPath', zipPath,
    ], { cwd: tempDir });
  } catch (error) {
    if (helperDir) await rm(helperDir, { recursive: true, force: true }).catch(() => {});
    if (stagingRoot) await rm(stagingRoot, { recursive: true, force: true }).catch(() => {});
    if (!stagingRoot && ['EACCES', 'EPERM', 'EROFS'].includes(error?.code)) {
      throw updaterError('UPDATE_MANUAL_INSTALL_REQUIRED', 'the application directory cannot be replaced with the current permissions');
    }
    if (['UPDATE_APPLY_FAILED', 'UPDATE_MANUAL_INSTALL_REQUIRED', 'UPDATE_NOTICE_STATE_FAILED'].includes(error?.code)) throw error;
    throw updaterError('UPDATE_APPLY_FAILED', `could not prepare the zip update: ${error?.message ?? String(error)}`);
  }
}
