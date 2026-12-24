import { execFile } from 'node:child_process';
import { createHash, verify as cryptoVerify } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { copyFile, lstat, mkdir, open, readdir, readFile, realpath, rename, rm, statfs, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve, win32 } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { gunzipSync } from 'node:zlib';

import { ENTERPRISE_CONFIG_FILE, hasZonedUpdateFeeds, parseEnterpriseConfig, parseUpdateFeeds } from './enterprise-config-file.mjs';

/** The schema of the update configuration once read and normalized; the packaged file carries its own. */
export const UPDATE_CONFIG_SCHEMA = 'heluo-desktop-update/1';
const BASELINE_FILE = 'baseline.json';
const POLICY_FILE = 'policy.json';
const DEFAULT_CHECK_TIMEOUT_MS = 4_000;
const CHANNEL_RE = /^[a-z0-9][a-z0-9-]*$/u;
/** Reused bytes no longer than this between two fetches are fetched with them: one request costs more than the bytes. */
export const BLOCKMAP_MAX_GAP_BYTES = 16 * 1024;
/** No operation of a differential download is longer: a request that fails costs one piece, and progress moves in pieces. */
export const BLOCKMAP_MAX_RANGE_BYTES = 4 * 1024 * 1024;
const BLOCKMAP_CONCURRENCY = 4;
const BLOCKMAP_RETRY_DELAYS_MS = [500, 1500];
/** Above this share of the package to fetch, the requests of a differential download buy less than they cost. */
const BLOCKMAP_MAX_FETCH_RATIO = 0.85;
/** How often a download reports its progress, and over how much of the wire the rate is measured. */
const PROGRESS_INTERVAL_MS = 200;
const RATE_WINDOW_MS = 5_000;
const PART_SUFFIX = '.part';
const PART_META_SUFFIX = '.part.json';
/** An entity-tag and nothing else is echoed back to the server in `If-Range`. */
const ETAG = /^(?:[Ww]\/)?"[\x21\x23-\x7e]*"$/u;
const CONTENT_RANGE = /^bytes (\d+)-(\d+)\/(\d+|\*)$/u;
/** The update summary of a manifest: plain text, at most this long, in at most this many lines. */
const RELEASE_NOTES_MAX_CHARS = 500;
const RELEASE_NOTES_MAX_LINES = 6;
const RELEASE_NOTES_MARKUP = /<(?=[a-z/!?])/iu;
const executeFile = promisify(execFile);

function updaterError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

/**
 * Validate and normalize an intranet update feed configuration.
 *
 * The configuration is the `config.desktop.update` section of the packaged
 * enterprise configuration file. A feed is `https://` unless plain `http://` has
 * been explicitly accepted. The acceptance can come from the caller or from the
 * packaged configuration itself (`allowInsecureHttp: true`, written by the build
 * once the packager has opted in); only the boolean `true` counts, and it only
 * ever admits `http:`.
 */
export function validateUpdateConfig(raw, { allowInsecureHttp = false, networkZones, record } = {}) {
  if (raw === null || typeof raw !== 'object') {
    throw updaterError('UPDATE_CONFIG_INVALID', 'desktop update config must be an object');
  }
  const feeds = parseUpdateFeeds(raw, allowInsecureHttp === true || raw.allowInsecureHttp === true);
  if (feeds.reason) throw updaterError('UPDATE_CONFIG_INVALID', `${feeds.field} ${feeds.reason}`);
  let { feedUrl } = feeds.value;
  if (feeds.value.dev) {
    // The installer validates the record. Only use it to select a packaged URL,
    // never as a source of URLs or as a reason to probe the network again.
    if (!['dev', 'office'].includes(record?.zone) || !networkZones?.dev || !networkZones.office
      || networkZones.dev === networkZones.office || record.entries?.dev !== networkZones.dev
      || record.entries.office !== networkZones.office) {
      throw updaterError('UPDATE_CONFIG_INVALID', 'missing or stale installation network record');
    }
    feedUrl = feeds.value[record.zone].feedUrl;
  }
  const channel = typeof raw.channel === 'string' && raw.channel.trim() !== '' ? raw.channel.trim() : 'stable';
  if (!CHANNEL_RE.test(channel)) {
    throw updaterError('UPDATE_CONFIG_INVALID', 'invalid update channel');
  }
  const publicKey = typeof raw.publicKey === 'string' && raw.publicKey.trim() !== '' ? raw.publicKey.trim() : undefined;
  return {
    schema: UPDATE_CONFIG_SCHEMA,
    feedUrl,
    channel,
    ...(publicKey === undefined ? {} : { publicKey }),
  };
}

/**
 * Read the update configuration (`config.desktop.update`) from the packaged
 * enterprise configuration file. Returns null when the package carries no file
 * or no such section (intranet auto-update disabled); a file or a section that
 * is there but not well-formed is reported, never read as if it were empty.
 * Only zoned feeds ask the installer for its validated profile record. The
 * shell supplies a lazy reader so shared feeds can still prefetch at boot.
 */
export async function readUpdateConfig(packageDir, options = {}) {
  let text;
  try {
    text = await readFile(join(packageDir, ENTERPRISE_CONFIG_FILE), 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw updaterError('UPDATE_CONFIG_INVALID', `failed to read ${ENTERPRISE_CONFIG_FILE}: ${error?.message ?? 'unknown'}`);
  }
  const parsed = parseEnterpriseConfig(text);
  if (!parsed.ok) {
    throw updaterError('UPDATE_CONFIG_INVALID', `${ENTERPRISE_CONFIG_FILE} is not a valid enterprise configuration file (${parsed.reason})`);
  }
  const desktop = parsed.value.config.desktop;
  if (desktop === undefined || !Object.hasOwn(desktop, 'update')) return null;
  const raw = desktop.update;
  const record = hasZonedUpdateFeeds(raw) ? await options.readNetworkZoneRecord?.() : null;
  return validateUpdateConfig(raw, { allowInsecureHttp: options.allowInsecureHttp, networkZones: parsed.value.install.networkZones, record });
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
 * The update summary of a manifest as plain text, or null when there is none
 * to show. What the feed sends is read as text and nothing else: a summary
 * that carries markup is refused whole rather than cleaned, control and format
 * characters are dropped, and what remains is cut to its limits.
 */
function releaseNotesOf(value) {
  const lines = [];
  for (const item of Array.isArray(value) ? value : [value]) {
    if (typeof item !== 'string') continue;
    for (const raw of item.split(/\r\n|[\n\r\u2028\u2029]/u)) {
      const line = raw.replace(/\p{Cc}|\p{Cf}/gu, '').replace(/^-\s+/u, '').replace(/\s+/gu, ' ').trim();
      if (line !== '') lines.push(line);
    }
  }
  if (lines.length === 0 || lines.some((line) => RELEASE_NOTES_MARKUP.test(line))) return null;
  return Array.from(lines.slice(0, RELEASE_NOTES_MAX_LINES).join('\n')).slice(0, RELEASE_NOTES_MAX_CHARS).join('');
}

/**
 * Parse electron-builder `latest.yml` / `latest-mac.yml` or custom `latest-linux.json`.
 * `arch` selects the deb of this machine on Linux and is ignored elsewhere.
 * An optional `releaseNotes` is plain text; it is shown and never signed.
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
    const releaseNotes = releaseNotesOf(json.releaseNotes);
    return {
      version: json.version,
      path: file.path,
      sha512: file.sha512,
      size: file.size,
      forceUpdate: json.forceUpdate === true,
      minSupportedVersion: typeof json.minSupportedVersion === 'string' && parseSemver(json.minSupportedVersion) ? json.minSupportedVersion : null,
      ...(releaseNotes === null ? {} : { releaseNotes }),
    };
  }

  // Minimal safe line-based YAML parser for electron-builder latest*.yml
  const top = {};
  let firstFileUrl = '';
  let firstFileSha512 = '';
  let firstFileSize = 0;
  let inFiles = false;
  let firstFileDone = false;
  // The summary: one line of its own, or lines of its own once its key names nothing.
  let releaseNotes = null;
  const noteLines = [];
  let notesBlock = null;

  for (const rawLine of text.split(/\r?\n/u)) {
    const line = rawLine.trimEnd();
    const blank = line.trim() === '';
    const indent = line.length - line.trimStart().length;
    // Inside the summary, `#` is text as anywhere else in a block.
    if (notesBlock !== null && !blank && indent > 0 && (notesBlock.indent < 0 || indent >= notesBlock.indent)) {
      notesBlock.indent = notesBlock.indent < 0 ? indent : notesBlock.indent;
      noteLines.push(line.slice(notesBlock.indent));
      continue;
    }
    if (notesBlock !== null && blank) continue;
    notesBlock = null;
    if (blank || line.trim().startsWith('#')) continue;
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
    const notes = /^releaseNotes:\s*(.*)$/u.exec(line);
    if (notes) {
      const value = notes[1].trim();
      releaseNotes = /^[|>][0-9+-]*$/u.test(value) ? '' : stripQuotes(value);
      notesBlock = value === '' || releaseNotes === '' ? { indent: -1 } : null;
      continue;
    }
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
  const releaseNotesText = releaseNotesOf(releaseNotes === '' ? noteLines.map((item) => stripQuotes(item.replace(/^-\s+/u, ''))) : releaseNotes);
  return {
    version: top.version,
    path: artifactPath,
    sha512,
    size: firstFileSize,
    forceUpdate: top.forceUpdate === 'true',
    minSupportedVersion: top.minSupportedVersion && parseSemver(top.minSupportedVersion) ? top.minSupportedVersion : null,
    ...(releaseNotesText === null ? {} : { releaseNotes: releaseNotesText }),
  };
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

export function manifestNameForPlatform(platform = process.platform) {
  if (platform === 'win32') return 'latest.yml';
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

/**
 * The plan as it is carried out. Two fetches with no more than `maxGapBytes`
 * of reused bytes between them become one request: the gap is fetched with
 * them, since a few kilobytes cost less than a round trip. No operation is
 * then longer than `maxRangeBytes`, so that a request that fails costs one
 * piece and progress moves in pieces. The bytes of the package are the same.
 */
export function coalesceBlockmapPlan(plan, { maxGapBytes = BLOCKMAP_MAX_GAP_BYTES, maxRangeBytes = BLOCKMAP_MAX_RANGE_BYTES } = {}) {
  const joined = [];
  // Reused bytes after a fetch are held back until it is known whether a fetch follows them.
  let gap = null;
  const copyGap = () => {
    for (const operation of gap.operations) joined.push({ ...operation });
    gap = null;
  };
  for (const operation of plan.operations) {
    if (operation.type === 'reuse') {
      if (gap !== null && gap.end === operation.newOffset) {
        gap.bytes += operation.length;
        gap.end = operation.newOffset + operation.length;
        gap.operations.push(operation);
      } else {
        if (gap !== null) copyGap();
        gap = { bytes: operation.length, from: operation.newOffset, end: operation.newOffset + operation.length, operations: [operation] };
      }
      continue;
    }
    const last = joined.at(-1);
    if (gap !== null && gap.end === operation.newOffset && gap.bytes <= maxGapBytes
      && last?.type === 'fetch' && last.newOffset + last.length === gap.from) {
      last.length += gap.bytes + operation.length;
    } else {
      if (gap !== null) copyGap();
      const previous = joined.at(-1);
      if (previous?.type === 'fetch' && previous.newOffset + previous.length === operation.newOffset) previous.length += operation.length;
      else joined.push({ ...operation });
    }
    gap = null;
  }
  if (gap !== null) copyGap();

  const operations = [];
  let reusedBytes = 0;
  let fetchBytes = 0;
  for (const operation of joined) {
    for (let done = 0; done < operation.length; done += maxRangeBytes) {
      const length = Math.min(maxRangeBytes, operation.length - done);
      operations.push({
        type: operation.type,
        newOffset: operation.newOffset + done,
        length,
        ...(operation.type === 'reuse' ? { oldOffset: operation.oldOffset + done } : {}),
      });
      if (operation.type === 'reuse') reusedBytes += length;
      else fetchBytes += length;
    }
  }
  return { operations, reusedBytes, fetchBytes, totalBytes: reusedBytes + fetchBytes };
}

/**
 * Reports a download to `onProgress` at most once per interval, and always
 * first and last. `bytesPerSecond` is the rate of the wire over the last few
 * seconds; bytes reused from an old package move the total and not the rate.
 * A report nobody could read is not a failure of the download.
 */
function createProgressReporter(onProgress, { now = () => performance.now(), intervalMs = PROGRESS_INTERVAL_MS } = {}) {
  const silent = { start() {}, total() {}, advance() {}, receive() {}, finish() {}, verifying() {} };
  if (typeof onProgress !== 'function') return silent;
  let totalBytes = null;
  let incremental = false;
  let transferredBytes = 0;
  let lastAt = Number.NEGATIVE_INFINITY;
  let unsampled = 0;
  let bytesPerSecond = null;
  const samples = [];

  const tell = (phase) => {
    const percent = totalBytes === null ? null : Math.min(100, Math.floor((transferredBytes / totalBytes) * 100));
    try {
      onProgress({ phase, percent, transferredBytes, totalBytes, bytesPerSecond, incremental });
    } catch {
      // The download goes on; the report is the reader's to handle.
    }
  };
  const report = (phase) => {
    const at = now();
    if (at - lastAt < intervalMs) return;
    lastAt = at;
    samples.push({ at, bytes: unsampled });
    unsampled = 0;
    while (samples.length > 1 && samples[0].at < at - RATE_WINDOW_MS) samples.shift();
    const seconds = (at - samples[0].at) / 1000;
    bytesPerSecond = seconds > 0 ? samples.reduce((sum, sample) => sum + sample.bytes, 0) / seconds : null;
    tell(phase);
  };

  return {
    /** The download begins, or begins again from the first byte: what it must add up to, when that is known. */
    start({ bytes = null, differential = false } = {}) {
      totalBytes = bytes > 0 ? bytes : null;
      incremental = differential;
      transferredBytes = 0;
      unsampled = 0;
      samples.length = 0;
      bytesPerSecond = null;
      lastAt = Number.NEGATIVE_INFINITY;
      report('downloading');
    },
    /** The server said how much it will send: that is the measure from here on. */
    total(bytes) {
      if (bytes > 0 && bytes !== totalBytes) {
        totalBytes = bytes;
        report('downloading');
      }
    },
    /** Bytes of the package are in place; those read from the wire also count towards the rate. */
    advance(bytes, { received = false } = {}) {
      transferredBytes += bytes;
      if (received) unsampled += bytes;
      report('downloading');
    },
    /** Bytes read from the wire that are not in place yet. */
    receive(bytes) {
      unsampled += bytes;
      report('downloading');
    },
    /** The last report of the download, at what was delivered. */
    finish() {
      lastAt = Number.NEGATIVE_INFINITY;
      report('downloading');
    },
    verifying() {
      bytesPerSecond = null;
      tell('verifying');
    },
  };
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

/**
 * Whether a range request is worth asking again: a connection that dropped or
 * a server that is briefly out of service, not a server that answered.
 */
function mayRecover(error) {
  const { code } = error ?? {};
  if (typeof code !== 'string' || code === '' || !code.startsWith('UPDATE_')) return true;
  if (code !== 'UPDATE_HTTP_ERROR' || !Number.isInteger(error.status)) return false;
  return error.status >= 500 || error.status === 408 || error.status === 429;
}

/** Write a buffer at one position of the package in the making, whole. */
async function writeAt(handle, buffer, position) {
  let written = 0;
  while (written < buffer.length) {
    const { bytesWritten } = await handle.write(buffer, written, buffer.length - written, position + written);
    written += bytesWritten;
  }
}

/** Copy one range of the old package to its place in the new one. */
async function copyRange(from, to, { oldOffset, newOffset, length }) {
  const buffer = Buffer.allocUnsafe(length);
  let copied = 0;
  while (copied < length) {
    const { bytesRead } = await from.read(buffer, copied, length - copied, oldOffset + copied);
    if (bytesRead === 0) throw updaterError('UPDATE_RANGE_INVALID', 'the previous package is shorter than its blockmap says');
    copied += bytesRead;
  }
  await writeAt(to, buffer, newOffset);
}

function httpError(status, url) {
  return Object.assign(updaterError('UPDATE_HTTP_ERROR', `HTTP ${status} fetching ${url}`), { status });
}

async function defaultFetchText(url, { signal } = {}) {
  const response = await fetch(url, { redirect: 'error', signal });
  if (!response.ok) throw httpError(response.status, url);
  return response.text();
}

/**
 * Fetch a whole small file, or one byte range of a package. A server that
 * answers a range with the whole file has not read the range: its answer is
 * dropped unread rather than buffered.
 */
async function defaultFetchBuffer(url, headers = {}, { signal, onProgress } = {}) {
  const ranged = typeof headers.Range === 'string';
  const response = await fetch(url, { headers, redirect: 'error', signal });
  if (!response.ok || !response.body || (ranged && response.status !== 206)) {
    await response.body?.cancel().catch(() => {});
    if (ranged && response.ok) throw updaterError('UPDATE_RANGE_UNSUPPORTED', 'the update server did not honor the range request');
    throw httpError(response.status, url);
  }
  if (onProgress === undefined) return Buffer.from(await response.arrayBuffer());
  const chunks = [];
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(Buffer.from(value));
    onProgress(value.byteLength);
  }
  return Buffer.concat(chunks);
}

async function writeJson(path, value) {
  const temporary = `${path}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(value));
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
}

/**
 * A `downloadFile` that leaves what an interrupted download fetched beside its
 * target, so that the next attempt continues from there instead of from the
 * first byte. The bytes go to `<target>.part`, with a note of them
 * (`<target>.part.json`): the package they must add up to, the server's
 * entity-tag, and whether the server serves ranges. The note outlives a failed
 * attempt; it goes only with a `.part` that is not this package's.
 *
 * It returns where the unverified bytes are, `{ partPath, resumed }`. Moving
 * them to the target is the caller's, once it has verified them.
 */
export function createResumableDownload({ request = fetch } = {}) {
  return async function downloadResumable(url, targetPath, { signal, onProgress, identity, fresh = false } = {}) {
    const partPath = `${targetPath}${PART_SUFFIX}`;
    const metaPath = `${targetPath}${PART_META_SUFFIX}`;
    const discard = async () => {
      await rm(partPath, { force: true });
      await rm(metaPath, { force: true });
    };

    /** What an earlier attempt left that this package continues from, or null once it is cleared. */
    async function resumeState() {
      // A note that cannot be read is no note: the bytes beside it are not known to be anyone's.
      const meta = await readFile(metaPath, 'utf8').then(JSON.parse).catch(() => null);
      const part = await lstat(partPath).catch(() => null);
      const matches = typeof meta === 'object' && meta !== null && meta.version === identity.version && meta.sha512 === identity.sha512;
      const offset = matches && part?.isFile() ? part.size : 0;
      if (offset === 0 || (identity.size > 0 && offset > identity.size)) {
        await discard();
        return null;
      }
      const totalBytes = Number.isSafeInteger(meta.totalBytes) && meta.totalBytes > 0 ? meta.totalBytes : null;
      return {
        offset,
        complete: totalBytes === offset,
        etag: typeof meta.etag === 'string' && ETAG.test(meta.etag) ? meta.etag : null,
        acceptRanges: meta.acceptRanges === true,
      };
    }

    if (fresh) await discard();
    let resume = await resumeState();
    let offset = 0;
    let totalBytes = null;
    // Kept bytes that are the whole package are verified where they are; nothing is asked of the server.
    if (resume?.complete !== true) {
      let response;
      let continued = false;
      for (let attempt = 0; ; attempt += 1) {
        const headers = {};
        if (resume !== null) {
          // Without an entity-tag a range is asked only of a server that said it serves them.
          if (resume.etag !== null) {
            headers.Range = `bytes=${resume.offset}-`;
            headers['If-Range'] = resume.etag;
          } else if (resume.acceptRanges) {
            headers.Range = `bytes=${resume.offset}-`;
          } else {
            await discard();
            resume = null;
          }
        }
        response = await request(url, { headers, redirect: 'error', signal });
        const range = response.status === 206 ? CONTENT_RANGE.exec(response.headers.get('content-range') ?? '') : null;
        if (response.status === 206 && attempt === 0 && range !== null && Number(range[1]) === resume?.offset) {
          continued = true;
          totalBytes = range[3] === '*' ? null : Number(range[3]);
          break;
        }
        if (response.status === 200) {
          const length = Number(response.headers.get('content-length'));
          totalBytes = Number.isSafeInteger(length) && length > 0 ? length : null;
          break;
        }
        // The server would not continue from the kept bytes: they are dropped, and the package asked for whole.
        const refused = attempt === 0 && resume !== null && [206, 416].includes(response.status);
        await response.body?.cancel().catch(() => {});
        if (!refused) throw httpError(response.status, url);
        await discard();
        resume = null;
      }
      if (!response.body) throw httpError(response.status, url);
      offset = continued ? resume.offset : 0;
      const etag = response.headers.get('etag');
      await writeJson(metaPath, {
        version: identity.version,
        sha512: identity.sha512,
        etag: typeof etag === 'string' && ETAG.test(etag) ? etag : null,
        acceptRanges: response.headers.get('accept-ranges')?.toLowerCase() === 'bytes',
        totalBytes,
      });
      onProgress?.(0, totalBytes);
      await pipeline(
        Readable.fromWeb(response.body),
        new Transform({
          transform(chunk, _encoding, done) {
            onProgress?.(chunk.length);
            done(null, chunk);
          },
        }),
        createWriteStream(partPath, { flags: continued ? 'a' : 'w' }),
        { signal },
      );
      const size = (await lstat(partPath)).size;
      if (totalBytes !== null && size !== totalBytes) {
        // Less than was promised is kept for the next attempt to continue; more is not this package.
        if (size > totalBytes) await discard();
        throw updaterError('UPDATE_DOWNLOAD_INCOMPLETE', 'the update server ended the download before the whole package');
      }
    }
    return { partPath, resumed: offset > 0 };
  };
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

/**
 * Remove what the cache no longer waits for: packages and blockmaps other than
 * the kept ones, and the bytes an interrupted download left of a package that
 * is not being downloaded now.
 */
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
    if (/\.(?:exe|dmg|deb|bin|blockmap|part|part\.json|part\.json\.tmp)$/iu.test(entry.name)) {
      await unlink(join(cacheDir, entry.name)).catch(() => {});
    }
  }
}

/** Whether a persisted force policy still requires upgrading from `currentVersion`. */
export function isForcePolicyActive(policy, currentVersion) {
  if (!policy || parseSemver(currentVersion) === null) return false;
  if (typeof policy.minSupportedVersion === 'string' && parseSemver(policy.minSupportedVersion) !== null
    && compareSemver(policy.minSupportedVersion, currentVersion) > 0) {
    return true;
  }
  if (policy.forceUpdate === true && typeof policy.targetVersion === 'string'
    && parseSemver(policy.targetVersion) !== null && compareSemver(policy.targetVersion, currentVersion) > 0) {
    return true;
  }
  return false;
}

function normalizePersistedArtifact(raw) {
  if (typeof raw?.path !== 'string' || typeof raw?.sha512 !== 'string') return {};
  const sha512 = raw.sha512.trim();
  if (sha512 === '') return {};
  try {
    return {
      path: assertSafeArtifactName(raw.path),
      sha512,
      size: typeof raw.size === 'number' && Number.isFinite(raw.size) && raw.size >= 0 ? raw.size : 0,
    };
  } catch {
    return {};
  }
}

async function readForcePolicy(cacheDir, { feedUrl, channel } = {}) {
  if (typeof cacheDir !== 'string' || cacheDir === '') return null;
  try {
    const raw = JSON.parse(await readFile(join(cacheDir, POLICY_FILE), 'utf8'));
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
    if (typeof raw.feedUrl !== 'string' || raw.feedUrl === '' || typeof raw.channel !== 'string' || raw.channel === '') return null;
    if (feedUrl !== undefined && raw.feedUrl !== feedUrl) return null;
    if (channel !== undefined && raw.channel !== channel) return null;
    if (typeof raw.targetVersion !== 'string' || parseSemver(raw.targetVersion) === null) return null;
    const minSupportedVersion = typeof raw.minSupportedVersion === 'string' && parseSemver(raw.minSupportedVersion) !== null
      ? raw.minSupportedVersion
      : null;
    return {
      feedUrl: raw.feedUrl,
      channel: raw.channel,
      targetVersion: raw.targetVersion,
      minSupportedVersion,
      forceUpdate: raw.forceUpdate === true,
      ...normalizePersistedArtifact(raw),
    };
  } catch {
    // No persisted force policy.
  }
  return null;
}

/** Read a persisted force policy from `cacheDir` only when it still requires upgrading `currentVersion`. */
export async function readActiveForcePolicy(cacheDir, { currentVersion, feedUrl, channel } = {}) {
  const policy = await readForcePolicy(cacheDir, { feedUrl, channel });
  return isForcePolicyActive(policy, currentVersion) ? policy : null;
}

async function writeForcePolicy(cacheDir, policy) {
  if (typeof cacheDir !== 'string' || cacheDir === '') return;
  try {
    await mkdir(cacheDir, { recursive: true });
    await writeJson(join(cacheDir, POLICY_FILE), policy);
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
  windowsFoundationMaintenance = false,
  resolveNsisScope = async () => null,
  nsisInstallDir = null,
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
  downloadFile = createResumableDownload(),
  checkDiskSpace = statfs,
  onStateChange = () => {},
  now = () => performance.now(),
  blockmapConcurrency = BLOCKMAP_CONCURRENCY,
  blockmapRetryDelaysMs = BLOCKMAP_RETRY_DELAYS_MS,
} = {}) {
  // Neither a verified download nor a force-update policy proves that the
  // old Foundation archives survive replacement, or that the new workspace
  // is ready. Employee deliveries hand this maintenance to an administrator.
  const maintenanceOnly = platform === 'win32' && windowsFoundationMaintenance === true;
  // The shell passes the feed and channel normalized by readUpdateConfig.
  const scopeKey = createHash('sha256').update(JSON.stringify([feedUrl, channel])).digest('hex');
  let actionInFlight = false;
  let nsisScope = null;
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

  /** The download in flight: what `cancelDownload` ends. */
  let downloadAbort = null;

  /** End the download in flight, if any. The bytes fetched so far stay for the next attempt. */
  function cancelDownload() {
    downloadAbort?.abort(updaterError('UPDATE_DOWNLOAD_CANCELLED', 'the update download was cancelled'));
  }

  /** Drop what a full download of this package left beside its target. */
  async function discardPart(targetPath) {
    await rm(`${targetPath}${PART_SUFFIX}`, { force: true }).catch(() => {});
    await rm(`${targetPath}${PART_META_SUFFIX}`, { force: true }).catch(() => {});
  }

  function isForcedByPolicy(policy) {
    return isForcePolicyActive(policy, currentVersion);
  }

  async function checkForUpdates() {
    if (actionInFlight || state.status === 'checking' || state.status === 'downloading') return { ...state };
    setState({ status: 'checking', downloadedPath: null, incremental: null, error: null });
    try {
      const manifestUrl = `${feedUrl}/${channel}/${manifestNameForPlatform(platform)}`;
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

      const extension = platform === 'win32' ? '.exe' :
        platform === 'darwin' ? '.dmg' : '.deb';
      if (!manifest.path.toLowerCase().endsWith(extension)) {
        throw updaterError('UPDATE_MANIFEST_INVALID', 'package format does not match this installation');
      }

      const hasNewer = compareSemver(manifest.version, currentVersion) > 0;
      const belowMinSupported = manifest.minSupportedVersion !== null
        && compareSemver(manifest.minSupportedVersion, currentVersion) > 0;
      const force = belowMinSupported || (hasNewer && manifest.forceUpdate === true);

      if (force) {
        await writeForcePolicy(cacheDir, {
          feedUrl,
          channel,
          targetVersion: hasNewer ? manifest.version : manifest.minSupportedVersion,
          minSupportedVersion: manifest.minSupportedVersion,
          forceUpdate: manifest.forceUpdate,
          ...(hasNewer ? { path: manifest.path, sha512: manifest.sha512, size: manifest.size } : {}),
        });
      } else {
        await clearForcePolicy(cacheDir);
      }

      if (!hasNewer) {
        if (belowMinSupported) {
          return setState({
            status: 'available',
            available: {
              version: manifest.minSupportedVersion,
              path: '',
              sha512: '',
              size: 0,
              forceUpdate: manifest.forceUpdate === true,
              minSupportedVersion: manifest.minSupportedVersion,
              force: true,
              downloadUrl: null,
              blockmapUrl: null,
            },
            error: {
              code: 'UPDATE_MANIFEST_INVALID',
              message: 'update feed version does not satisfy minSupportedVersion',
            },
          });
        }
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
          blockmapUrl: platform === 'win32' ? `${feedUrl}/${channel}/${manifest.path}.blockmap` : null,
        },
      });
    } catch (error) {
      const persisted = await readForcePolicy(cacheDir, { feedUrl, channel });
      if (isForcedByPolicy(persisted)) {
        return setState({
          status: 'available',
          available: {
            version: persisted.targetVersion,
            path: persisted.path ?? '',
            sha512: persisted.sha512 ?? '',
            size: persisted.size ?? 0,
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

  /**
   * Assemble the new package from the old one's bytes and the server's: the
   * reused bytes are copied first, then the ranges are fetched by a few
   * workers at once, each range tried a limited number of times.
   *
   * It answers `{ incremental, newMapBuf }`, with `incremental` null when the
   * package is better fetched whole, and null when none of this was usable.
   */
  async function downloadWithBlockmap(targetPath, oldInstaller, oldBlockmap, { signal, report }) {
    if (!oldInstaller || !oldBlockmap || !state.available?.blockmapUrl) return null;
    const stop = new AbortController();
    const rangeSignal = AbortSignal.any([stop.signal, ...(signal ? [signal] : [])]);
    try {
      const [oldMapBuf, newMapBuf] = await Promise.all([
        readFile(oldBlockmap),
        fetchBuffer(state.available.blockmapUrl),
      ]);
      const plan = coalesceBlockmapPlan(planBlockmapDownload({
        oldBlockmap: parseBlockmap(oldMapBuf),
        newBlockmap: parseBlockmap(newMapBuf),
      }));
      // Nothing to reuse, or nearly everything to fetch anyway: one plain download is the faster way.
      if (plan.totalBytes === 0 || plan.reusedBytes === 0 || plan.fetchBytes > plan.totalBytes * BLOCKMAP_MAX_FETCH_RATIO) {
        return { incremental: null, newMapBuf };
      }

      const fetches = plan.operations.filter((operation) => operation.type === 'fetch');
      let next = 0;
      /** One range, asked again after a pause when what went wrong may not repeat. */
      const fetchRange = async (operation) => {
        const end = operation.newOffset + operation.length - 1;
        for (let attempt = 0; ; attempt += 1) {
          if (attempt > 0) await sleep(blockmapRetryDelaysMs[attempt - 1], undefined, { signal: rangeSignal });
          try {
            const buffer = await fetchBuffer(state.available.downloadUrl, { Range: `bytes=${operation.newOffset}-${end}` }, {
              signal: rangeSignal,
              onProgress: report.receive,
            });
            if (buffer.length !== operation.length) throw updaterError('UPDATE_RANGE_INVALID', 'unexpected range response length');
            return buffer;
          } catch (error) {
            rangeSignal.throwIfAborted();
            if (attempt >= blockmapRetryDelaysMs.length || !mayRecover(error)) throw error;
          }
        }
      };
      // The first range that could not be fetched is the failure; it ends the others.
      let failure = null;
      const worker = async () => {
        while (failure === null && next < fetches.length) {
          const operation = fetches[next];
          next += 1;
          try {
            rangeSignal.throwIfAborted();
            const buffer = await fetchRange(operation);
            await writeAt(newHandle, buffer, operation.newOffset);
            report.advance(operation.length);
          } catch (error) {
            failure ??= error;
            stop.abort();
          }
        }
      };

      const oldHandle = await open(oldInstaller, 'r');
      const newHandle = await open(targetPath, 'w');
      try {
        report.start({ bytes: plan.totalBytes, differential: true });
        for (const operation of plan.operations) {
          if (operation.type !== 'reuse') continue;
          rangeSignal.throwIfAborted();
          await copyRange(oldHandle, newHandle, operation);
          report.advance(operation.length);
        }
        await Promise.all(Array.from({ length: Math.min(blockmapConcurrency, fetches.length) }, () => worker()));
        if (failure !== null) throw failure;
      } finally {
        stop.abort();
        await Promise.all([oldHandle.close(), newHandle.close()]);
      }
      report.finish();
      return {
        incremental: { reusedBytes: plan.reusedBytes, fetchBytes: plan.fetchBytes, totalBytes: plan.totalBytes },
        newMapBuf,
      };
    } catch (error) {
      if (signal?.aborted) throw error;
      await rm(targetPath, { force: true }).catch(() => {});
      return null;
    }
  }

  /**
   * The whole package, fetched to beside the target and moved onto it only
   * once it has verified. The bytes an interrupted attempt left are continued;
   * bytes continued from an earlier attempt that do not add up are fetched
   * again from the first byte, once.
   */
  async function downloadWhole(targetPath, { signal, report, fresh = false }) {
    const available = state.available;
    const delivered = await downloadFile(available.downloadUrl, targetPath, {
      signal,
      fresh,
      identity: { version: available.version, sha512: available.sha512, size: available.size },
      onProgress: (bytes, totalBytes) => {
        if (totalBytes != null) report.total(totalBytes);
        report.advance(bytes, { received: true });
      },
    });
    // A download of the caller's own puts the package at the target itself.
    const partPath = delivered?.partPath ?? targetPath;
    try {
      report.finish();
      report.verifying();
      await verifyLocalPackage(partPath, available.sha512);
    } catch (error) {
      await discardPart(targetPath);
      if (partPath === targetPath) await unlink(targetPath).catch(() => {});
      if (!delivered?.resumed || fresh) throw error;
      return downloadWhole(targetPath, { signal, report, fresh: true });
    }
    if (partPath !== targetPath) {
      await rename(partPath, targetPath);
      await discardPart(targetPath);
    }
  }

  /**
   * Fetch the available update and verify it. `onProgress` is told how the
   * download goes; `signal` ends it, as `cancelDownload` does. A download that
   * was ended rejects with `UPDATE_DOWNLOAD_CANCELLED`, and the update is
   * still available to be asked for again; any other failure is the error
   * state it returns.
   */
  async function downloadUpdate({ signal, onProgress } = {}) {
    if (state.status !== 'available' || !state.available) {
      throw updaterError('UPDATE_NOT_AVAILABLE', 'no available update to download');
    }
    if (cacheDir && state.available.path && state.available.sha512) {
      const cachedTarget = join(cacheDir, state.available.path);
      try {
        await verifyLocalPackage(cachedTarget, state.available.sha512);
        await discardPart(cachedTarget);
        return packageReady(cachedTarget, null);
      } catch {
        // Fall through to remote fetch when cached bytes are absent or corrupted.
      }
    }
    if (!state.available.downloadUrl || !state.available.path) {
      return setState({
        status: 'error',
        downloadedPath: null,
        error: state.error ?? { code: 'UPDATE_OFFLINE', message: 'update feed is unreachable' },
      });
    }
    // One controller ends this download, whoever asks: the caller's signal, or `cancelDownload`.
    const controller = new AbortController();
    const end = () => controller.abort(signal.reason);
    if (signal?.aborted) end();
    else signal?.addEventListener('abort', end, { once: true });
    downloadAbort = controller;
    const report = createProgressReporter(onProgress, { now });
    setState({ status: 'downloading', error: null });
    const targetPath = join(cacheDir, state.available.path);
    try {
      await mkdir(cacheDir, { recursive: true });
      await unlink(targetPath).catch((error) => {
        if (error?.code !== 'ENOENT') throw error;
      });
      if (state.available.size > 0) {
        const stats = await checkDiskSpace(cacheDir).catch(() => null);
        if (stats && BigInt(stats.bavail) * BigInt(stats.bsize) < BigInt(state.available.size)) {
          throw updaterError('UPDATE_DISK_SPACE_LOW', 'insufficient disk space for update download');
        }
      }
      const storedBaseline = (!previousInstallerPath || !previousBlockmapPath) ? await readBaseline(cacheDir) : null;
      const oldInstaller = previousInstallerPath ?? storedBaseline?.installerPath ?? null;
      const oldBlockmap = previousBlockmapPath ?? storedBaseline?.blockmapPath ?? null;

      const diff = await downloadWithBlockmap(targetPath, oldInstaller, oldBlockmap, { signal: controller.signal, report });
      let incremental = diff?.incremental ?? null;
      let cachedBlockmap = diff?.newMapBuf ?? null;
      if (incremental !== null) {
        report.verifying();
        try {
          await verifyLocalPackage(targetPath, state.available.sha512);
        } catch {
          // Corrupted old baseline or partial diff: clean up and fall back once to full download.
          await unlink(targetPath).catch(() => {});
          incremental = null;
        }
      }

      if (incremental === null) {
        // What a differential attempt reported is not this download's: it starts over.
        report.start({ bytes: state.available.size });
        await downloadWhole(targetPath, { signal: controller.signal, report });
        if (state.available.blockmapUrl && cachedBlockmap === null) {
          cachedBlockmap = await fetchBuffer(state.available.blockmapUrl).catch(() => null);
        }
      }

      await writeBaseline(cacheDir, targetPath, cachedBlockmap);
      await pruneCacheDir(cacheDir, [basename(targetPath), cachedBlockmap ? 'baseline-installer.blockmap' : null]);
      return packageReady(targetPath, incremental);
    } catch (error) {
      await unlink(targetPath).catch(() => {});
      if (controller.signal.aborted) {
        // Nothing was installed; the bytes fetched so far stay beside the target for the next attempt.
        setState({ status: 'available', downloadedPath: null, incremental: null, error: null });
        throw updaterError('UPDATE_DOWNLOAD_CANCELLED', 'the update download was cancelled');
      }
      // On a disk without room, the bytes kept for the next attempt are what take the room.
      if (error?.code === 'UPDATE_DISK_SPACE_LOW' || error?.code === 'ENOSPC') await discardPart(targetPath);
      return setState({
        status: 'error',
        downloadedPath: null,
        error: { code: error?.code ?? 'UPDATE_DOWNLOAD_FAILED', message: error?.message ?? String(error) },
      });
    } finally {
      downloadAbort = null;
      signal?.removeEventListener('abort', end);
    }
  }

  async function packageReady(downloadedPath, incremental) {
    if (platform === 'win32' && !maintenanceOnly) {
      nsisScope = await resolveNsisScope().catch(() => null);
    }
    return setState({ status: 'ready', downloadedPath, incremental });
  }

  function getAction() {
    if (state.status !== 'ready' || !state.downloadedPath || !state.available) return null;
    if (compareSemver(state.available.version, currentVersion) <= 0) return null;
    if (maintenanceOnly) return 'reveal-managed';
    if (platform === 'win32') {
      return nsisScope === '/currentuser' || nsisScope === '/allusers' ? 'install-nsis' : 'reveal-nsis';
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
      if (!reveal && action === 'install-nsis') {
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

  async function confirmInstallLocation() {
    if (await resolveNsisScope().catch(() => null) !== nsisScope) {
      nsisScope = null;
      throw updaterError('UPDATE_INSTALL_SCOPE_CHANGED', 'the installation scope could not be confirmed');
    }
  }

  async function applyUpdate({ stopRuntime, spawnInstaller }) {
    return withReadyPackage(async (action, path) => {
      if (action !== 'install-nsis') {
        throw updaterError('UPDATE_MANUAL_INSTALL_REQUIRED', 'this update must be installed manually');
      }
      if (typeof spawnInstaller !== 'function') {
        throw updaterError('UPDATE_APPLY_FAILED', 'the update installer is unavailable');
      }

      await assertVerifiedPackage(path);
      await confirmInstallLocation();
      // Release the runtime's port and file handles before starting the installer.
      await stopRuntime();
      await assertVerifiedPackage(path);
      await confirmInstallLocation();
      const nsisArgs = nsisInstallDir ? ['--updated', nsisScope, `/D=${nsisInstallDir}`] : ['--updated', nsisScope];
      const processId = await spawnInstaller(path, nsisArgs);
      return {
        action: 'nsis-install',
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
    cancelDownload,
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
