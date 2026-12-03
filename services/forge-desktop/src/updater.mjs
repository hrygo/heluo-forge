import { execFileSync, spawn } from 'node:child_process';
import { createHash, verify as cryptoVerify } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, readdirSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, open, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { gunzipSync } from 'node:zlib';

export const UPDATE_CONFIG_FILE = 'desktop-update.json';
export const UPDATE_CONFIG_SCHEMA = 'heluo-desktop-update/1';
const BASELINE_FILE = 'baseline.json';
const POLICY_FILE = 'policy.json';
const DEFAULT_CHECK_TIMEOUT_MS = 4_000;
const CHANNEL_RE = /^[a-z0-9][a-z0-9-]*$/u;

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

const KNOWN_ELECTRON_FILES = new Set([
  'resources.pak',
  'icudtl.dat',
  'snapshot_blob.bin',
  'v8_context_snapshot.bin',
  'vk_swiftshader_icd.json',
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
  'app.asar.unpacked',
  'app-update.yml',
  'elevate.exe',
  'dsh',
  'dependencies',
  'enterprise-assets',
  'brand-icons',
  'status.html',
  'runtime-lock.json',
  'primary-runtime-lock.json',
  'primary-runtime-record.json',
  'third-party-sources.txt',
]);

function isKnownResourcesEntry(name, isDir) {
  const lower = String(name).toLowerCase();
  if (KNOWN_RESOURCES_ENTRIES.has(lower)) return true;
  if (!isDir && (/^tray-icon\./iu.test(lower) || /^(?:license|notice|third-party)/iu.test(lower))) return true;
  return false;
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
    const isDir = typeof entry === 'object' && entry !== null && typeof entry.isDirectory === 'function' ? entry.isDirectory() : false;
    if (isDir || !extPattern.test(String(name))) return false;
  }
  return true;
}

/**
 * Verify that `appDir` (including `locales/`, `swiftshader/` and `resources/`)
 * contains only the Electron application's own files and directories so an
 * in-place zip swap never deletes co-located user files.
 */
export function isDedicatedAppDir(appDir, exeName, { listDir = readdirSync } = {}) {
  if (!appDir || !exeName || dirname(appDir) === appDir) return false;
  let entries;
  try {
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
          const resIsDir = typeof resEntry === 'object' && resEntry !== null && typeof resEntry.isDirectory === 'function' ? resEntry.isDirectory() : false;
          if (String(resName).toLowerCase() === 'app.asar') hasAppAsar = true;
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
    const baseInstaller = join(cacheDir, 'baseline-installer.bin');
    const baseBlockmap = join(cacheDir, 'baseline-installer.blockmap');
    await copyFile(installerPath, baseInstaller);
    await writeFile(baseBlockmap, blockmapBuffer);
    await writeFile(join(cacheDir, BASELINE_FILE), JSON.stringify({ installerPath: baseInstaller, blockmapPath: baseBlockmap }));
  } catch {
    // Baseline caching is best-effort.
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
  isDedicatedDir = () => true,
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
  onStateChange = () => {},
} = {}) {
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
    if (state.status === 'checking' || state.status === 'downloading') return { ...state };
    setState({ status: 'checking', error: null });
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
      return setState({ status: 'error', error: { code: error?.code ?? 'UPDATE_CHECK_FAILED', message: error?.message ?? String(error) } });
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
      const storedBaseline = (!previousInstallerPath || !previousBlockmapPath) ? await readBaseline(cacheDir) : null;
      const oldInstaller = previousInstallerPath ?? storedBaseline?.installerPath ?? null;
      const oldBlockmap = previousBlockmapPath ?? storedBaseline?.blockmapPath ?? null;

      let incremental = null;
      let cachedBlockmap = null;

      const diffResult = await downloadWithBlockmap(targetPath, oldInstaller, oldBlockmap);
      if (diffResult !== null) {
        try {
          await verifySha512(targetPath, state.available.sha512);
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
        await verifySha512(targetPath, state.available.sha512);
        if (state.available.blockmapUrl) {
          cachedBlockmap = await fetchBuffer(state.available.blockmapUrl).catch(() => null);
        }
      }

      await writeBaseline(cacheDir, targetPath, cachedBlockmap);
      return setState({ status: 'ready', downloadedPath: targetPath, incremental });
    } catch (error) {
      await unlink(targetPath).catch(() => {});
      return setState({
        status: 'error',
        downloadedPath: null,
        error: { code: error?.code ?? 'UPDATE_DOWNLOAD_FAILED', message: error?.message ?? String(error) },
      });
    }
  }

  async function applyUpdate({ stopRuntime, spawnInstaller, showInFolder, installDeb, applyZipUpdate }) {
    if (state.status !== 'ready' || !state.downloadedPath) {
      throw updaterError('UPDATE_NOT_READY', 'update has not been downloaded and verified');
    }
    // Always stop the dsh runtime first so 127.0.0.1:30810 and file locks are released.
    await stopRuntime();
    if (platform === 'win32') {
      if (installKind === 'win-zip') {
        if (typeof applyZipUpdate === 'function' && isDedicatedDir()) {
          await applyZipUpdate(state.downloadedPath);
          return { action: 'zip-replace', path: state.downloadedPath };
        }
        showInFolder(state.downloadedPath);
        return { action: 'reveal-zip', path: state.downloadedPath };
      }
      await spawnInstaller(state.downloadedPath, ['/S']);
      return { action: 'silent-install', path: state.downloadedPath };
    }
    if (platform === 'darwin') {
      showInFolder(state.downloadedPath);
      return { action: 'reveal-dmg', path: state.downloadedPath };
    }
    if (typeof installDeb === 'function') {
      await installDeb(state.downloadedPath);
      return { action: 'deb-install', path: state.downloadedPath };
    }
    showInFolder(state.downloadedPath);
    return { action: 'reveal-deb', path: state.downloadedPath };
  }

  return {
    getState: () => ({ ...state }),
    checkForUpdates,
    downloadUpdate,
    applyUpdate,
  };
}

function trustedSystemTool(...segments) {
  const sysRoot = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows';
  return join(sysRoot, 'System32', ...segments);
}

function defaultExtractZip(zipPath, destDir) {
  try {
    execFileSync(trustedSystemTool('tar.exe'), ['-xf', zipPath, '-C', destDir], { cwd: destDir, stdio: 'pipe' });
  } catch {
    execFileSync(
      trustedSystemTool('WindowsPowerShell', 'v1.0', 'powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-Command', 'Expand-Archive -LiteralPath $args[0] -DestinationPath $args[1] -Force', zipPath, destDir],
      { cwd: destDir, stdio: 'pipe' },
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
      resolve();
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
  'for ($i = 0; $i -lt 120; $i++) {',
  '  if (-not (Get-Process -Id $OldPid -ErrorAction SilentlyContinue)) { break }',
  '  Start-Sleep -Milliseconds 250',
  '}',
  '$ParentDir = Split-Path -Parent $AppDir',
  '$AppName = Split-Path -Leaf $AppDir',
  '$BackupName = "._hf_old_$OldPid"',
  '$BackupPath = Join-Path $ParentDir $BackupName',
  '$BadName = "._hf_bad_$OldPid"',
  '$BadPath = Join-Path $ParentDir $BadName',
  '$MovedOld = $false',
  'for ($attempt = 0; $attempt -lt 15; $attempt++) {',
  '  try {',
  '    if (-not $MovedOld) {',
  '      Rename-Item -LiteralPath $AppDir -NewName $BackupName',
  '      $MovedOld = $true',
  '    }',
  '    Move-Item -LiteralPath $NewDir -Destination $AppDir',
  '    $MovedOld = $false',
  '    break',
  '  } catch {',
  '    if ($attempt -eq 14) {',
  '      if ($MovedOld -and (Test-Path -LiteralPath $BackupPath) -and -not (Test-Path -LiteralPath $AppDir)) {',
  '        for ($r = 0; $r -lt 15; $r++) {',
  '          try {',
  '            Rename-Item -LiteralPath $BackupPath -NewName $AppName',
  '            break',
  '          } catch {',
  '            Start-Sleep -Milliseconds 500',
  '          }',
  '        }',
  '        if (Test-Path -LiteralPath (Join-Path $AppDir $ExeName)) {',
  '          Start-Process -FilePath (Join-Path $AppDir $ExeName) -WorkingDirectory $ParentDir -ErrorAction SilentlyContinue',
  '        }',
  '      }',
  '      throw',
  '    }',
  '    Start-Sleep -Milliseconds 500',
  '  }',
  '}',
  'try {',
  '  $NewProc = Start-Process -FilePath (Join-Path $AppDir $ExeName) -WorkingDirectory $ParentDir -PassThru',
  '  Start-Sleep -Seconds 3',
  '  $NewProc.Refresh()',
  '  if ($NewProc.HasExited) {',
  '    throw "New executable exited prematurely with code $($NewProc.ExitCode)"',
  '  }',
  '} catch {',
  '  $LaunchErr = $_',
  '  $Restored = $false',
  '  for ($r = 0; $r -lt 15; $r++) {',
  '    try {',
  '      if (Test-Path -LiteralPath $AppDir) {',
  '        Rename-Item -LiteralPath $AppDir -NewName $BadName',
  '      }',
  '      if ((Test-Path -LiteralPath $BackupPath) -and -not (Test-Path -LiteralPath $AppDir)) {',
  '        Rename-Item -LiteralPath $BackupPath -NewName $AppName',
  '        $Restored = $true',
  '      }',
  '      break',
  '    } catch {',
  '      Start-Sleep -Milliseconds 500',
  '    }',
  '  }',
  '  if ($Restored -and (Test-Path -LiteralPath (Join-Path $AppDir $ExeName))) {',
  '    Start-Process -FilePath (Join-Path $AppDir $ExeName) -WorkingDirectory $ParentDir -ErrorAction SilentlyContinue',
  '  }',
  '  Remove-Item -LiteralPath $BadPath -Recurse -Force -ErrorAction SilentlyContinue',
  '  throw $LaunchErr',
  '}',
  'Remove-Item -LiteralPath $BackupPath -Recurse -Force -ErrorAction SilentlyContinue',
  'Remove-Item -LiteralPath $StagingRoot -Recurse -Force -ErrorAction SilentlyContinue',
  'Remove-Item -LiteralPath $ZipPath -Force -ErrorAction SilentlyContinue',
  'Remove-Item -LiteralPath $PSCommandPath -Force -ErrorAction SilentlyContinue',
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
  spawnSwap = defaultSpawnSwap,
} = {}) {
  const appDir = dirname(execPath);
  const exeName = basename(execPath);
  if (!isDedicatedAppDir(appDir, exeName)) {
    throw updaterError('UPDATE_APPLY_FAILED', 'application directory contains non-application files; please update manually');
  }
  const stagingRoot = await mkdtemp(join(dirname(appDir), `._hf_u_${pid}_`));
  let newDir;
  try {
    await extractZip(zipPath, stagingRoot);
    newDir = findExtractedAppDir(stagingRoot, exeName);
    if (newDir === null) {
      throw updaterError('UPDATE_APPLY_FAILED', `extracted zip archive does not contain ${exeName}`);
    }
  } catch (error) {
    await rm(stagingRoot, { recursive: true, force: true }).catch(() => {});
    if (error?.code === 'UPDATE_APPLY_FAILED') throw error;
    throw updaterError('UPDATE_APPLY_FAILED', `failed to extract zip update: ${error?.message ?? String(error)}`);
  }

  const scriptPath = join(tempDir, `hf-zip-swap-${pid}.ps1`);
  await mkdir(tempDir, { recursive: true });
  await writeFile(scriptPath, WIN_ZIP_SWAP_PS1, 'utf8');
  try {
    await spawnSwap(scriptPath, [
      '-OldPid', String(pid),
      '-AppDir', appDir,
      '-NewDir', newDir,
      '-StagingRoot', stagingRoot,
      '-ExeName', exeName,
      '-ZipPath', zipPath,
    ], { cwd: tempDir });
  } catch (error) {
    await rm(scriptPath, { force: true }).catch(() => {});
    await rm(stagingRoot, { recursive: true, force: true }).catch(() => {});
    throw updaterError('UPDATE_APPLY_FAILED', `failed to launch zip swap helper: ${error?.message ?? String(error)}`);
  }
}
