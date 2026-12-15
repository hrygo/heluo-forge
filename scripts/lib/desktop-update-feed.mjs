/**
 * The download site of one release, and the update feed the desktop shell reads
 * from it (CORP-DSH-PLAN-026 §4.0).
 *
 * Paths are relative to the site archive root. The browser links use the
 * /heluo-forge/ URL prefix, which the static server maps to that same root.
 *
 *   <root>/<channel>/            the feed: what the updater fetches
 *     latest.yml                 Windows: installer name, SHA-512, size
 *     <installer>.exe            the Windows installer the manifest names
 *     <installer>.exe.blockmap   what a Windows terminal diffs against
 *     <installer>.dmg            macOS arm64
 *     <installer>.deb            Linux amd64 and arm64
 *   <root>/index.html            the page a person downloads from
 *   <root>/SHA256SUMS            every file of the package, `sha256sum -c` format
 *
 * The installers exist once. The updater can only fetch a plain file name from
 * its channel directory, so that is where they live whenever the release has a
 * feed; a release without one keeps them in its version directory instead. A
 * second copy would put the package past the 2 GiB a Release asset may have.
 *
 * `<channel>` is the updater's channel directory (`{feedUrl}/{channel}/…`), and
 * the manifest formats are the ones the shell's parser reads. Nothing here talks
 * to GitHub or touches a file: `scripts/build-site-package.mjs` assembles.
 */
import { createHash } from 'node:crypto';

import { versionFromTag } from './release-support.mjs';
import { renderSiteDownloadPage } from './site-download-page.mjs';

export { versionFromTag as versionOfTag };

export const EXECUTABLE_NAME = 'heluo-forge-enterprise';
export const EMPLOYEE_PACKAGE_ZIP = 'heluo-forge-employee-assets.zip';
export const DESKTOP_RECEIPT_SCHEMA = 'heluo-desktop-artifact-receipt/1';
/** `[a-z0-9][a-z0-9-]*`: the same rule the updater applies to its channel. */
export const CHANNEL_RE = /^[a-z0-9][a-z0-9-]*$/u;

export function desktopReceiptName(fileName) {
  return `${requireSafeName(fileName, 'fileName')}.receipt.json`;
}

/**
 * Whether an employee package or a desktop receipt says it carries a secret
 * (CORP-DSH-ARCH-009 §7.3). `secretEmbedded` speaks for every delivered secret;
 * a file written before it states the IAM client secret's alone.
 */
export function embedsSecret({ secretEmbedded, clientSecretEmbedded } = {}) {
  return secretEmbedded ?? clientSecretEmbedded;
}

export function carriesXiaoyuan(manifest) {
  return Array.isArray(manifest?.packages) && manifest.packages.some((pkg) => pkg?.name === '@heluo/forge-plugin-xiaoyuan');
}

/** Older receipts omit the flag when the plugin is absent. Every target must agree with its source. */
export function matchesXiaoyuanDelivery(manifest, { xiaoyuanConfigEmbedded = false }) {
  return xiaoyuanConfigEmbedded === carriesXiaoyuan(manifest);
}

/** Desktop installers (including the Linux DEB, which keeps the encrypted files) carry the same secrets as the employee ZIP. */
export function desktopArtifactEmbedsClientSecret(_fileName, employeeSecretEmbedded) {
  return Boolean(employeeSecretEmbedded);
}

/** The desktop release artifacts, including the Windows update blockmap. */
export const INSTALLER_ROLES = Object.freeze(['exe', 'blockmap', 'dmg', 'deb-amd64', 'deb-arm64']);
/** The download site includes the full desktop artifact matrix. */
export const SITE_INSTALLER_ROLES = INSTALLER_ROLES;
/** The assets that are not update artifacts: they live in the version directory of the release. */
export const ARCHIVE_ROLES = Object.freeze(['employee', 'enterprise-plugin', 'engineering-plugin']);
/** Present only when the release carries them: the engineering extension is optional in the package. */
export const OPTIONAL_ROLES = Object.freeze(['engineering-plugin']);

/** The Debian architecture a Node arch maps to; null when no deb is built for it. */
export function debArchOf(arch) {
  return arch === 'x64' ? 'amd64' : arch === 'arm64' ? 'arm64' : null;
}

function requireVersion(version) {
  if (typeof version !== 'string' || versionFromTag(`v${version}`) !== version) {
    throw new Error(`version must be a release version without the leading v, got ${JSON.stringify(version)}`);
  }
  return version;
}

function requireSafeName(name, label) {
  // A plain file name: no separators, no traversal, no whitespace, nothing a path could be built from.
  if (typeof name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(name) || name === '.' || name === '..') {
    throw new Error(`${label} must be a plain file name, got ${JSON.stringify(name)}`);
  }
  return name;
}

/**
 * The file name of one installer kind, by the same rules the build names it:
 * `<executable>-<version>-<suffix>`. These are the names the workflow's move
 * globs take and the names a terminal then requests from the feed.
 */
export function installerName(kind, { executableName = EXECUTABLE_NAME, version } = {}) {
  requireVersion(version);
  const suffix = {
    exe: 'setup-x64.exe',
    blockmap: 'setup-x64.exe.blockmap',
    dmg: 'arm64.dmg',
    'deb-amd64': 'amd64.deb',
    'deb-arm64': 'arm64.deb',
  }[kind];
  if (suffix === undefined) throw new Error(`unknown installer kind ${JSON.stringify(kind)}`);
  return `${requireSafeName(executableName, 'executableName')}-${version}-${suffix}`;
}

/** `<heluo-forge-site-<tag>.zip>`: the one asset the site job attaches to the draft. */
export function siteArchiveName(tag) {
  if (typeof tag !== 'string' || versionFromTag(tag) === null) throw new Error(`tag must be a release tag such as v1.2.3, got ${JSON.stringify(tag)}`);
  return `heluo-forge-site-${tag}.zip`;
}

/** The manifest file the updater asks its platform for. */
export function manifestNameFor(platform) {
  if (platform === 'win32') return 'latest.yml';
  if (platform === 'darwin') return 'latest-mac.yml';
  if (platform === 'linux') return 'latest-linux.json';
  throw new Error(`unknown platform ${JSON.stringify(platform)}`);
}

export function sha512Base64Of(bytes) {
  return createHash('sha512').update(bytes).digest('base64');
}

function requireReleaseDate(releaseDate) {
  if (typeof releaseDate !== 'string' || Number.isNaN(Date.parse(releaseDate))) {
    throw new Error(`releaseDate must be an ISO date, got ${JSON.stringify(releaseDate)}`);
  }
  return releaseDate;
}

/** The YAML manifests quote the value: the shell reads the file line by line as `key: value`, and the date must stay one piece of text. */
const yamlReleaseDate = (releaseDate) => `'${requireReleaseDate(releaseDate)}'`;

function requireDigest(sha512) {
  if (typeof sha512 !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/u.test(sha512)) throw new Error(`sha512 must be base64, got ${JSON.stringify(sha512)}`);
  return sha512;
}

function requireSize(size) {
  if (!Number.isSafeInteger(size) || size < 0) throw new Error(`size must be a non-negative integer, got ${JSON.stringify(size)}`);
  return size;
}

/**
 * The electron-builder form of `latest.yml` / `latest-mac.yml`: the version, the
 * file in `files` and again at the top for readers that predate the list.
 */
export function renderYamlManifest({ version, fileName, sha512, size, releaseDate }) {
  requireVersion(version);
  requireSafeName(fileName, 'fileName');
  requireDigest(sha512);
  requireSize(size);
  return ['version: ' + version, 'files:', `  - url: ${fileName}`, `    sha512: ${sha512}`, `    size: ${size}`, `path: ${fileName}`, `sha512: ${sha512}`, `releaseDate: ${yamlReleaseDate(releaseDate)}`].join('\n') + '\n';
}

/**
 * `latest-linux.json` with one deb per Debian architecture: the shell picks the
 * entry of the machine it runs on, so an aarch64 terminal is never offered the
 * x86_64 package. Both architectures are required: a feed that cannot serve
 * every machine of the matrix is not published.
 */
export function renderLinuxManifest({ version, releaseDate, files }) {
  requireVersion(version);
  const date = requireReleaseDate(releaseDate);
  const entries = {};
  for (const arch of ['amd64', 'arm64']) {
    const entry = files?.[arch];
    if (entry === null || typeof entry !== 'object') throw new Error(`latest-linux.json needs a ${arch} deb`);
    requireSafeName(entry.fileName, `${arch} fileName`);
    entries[arch] = { path: entry.fileName, sha512: requireDigest(entry.sha512), size: requireSize(entry.size) };
  }
  return `${JSON.stringify({ version, releaseDate: date, files: entries }, null, 2)}\n`;
}

/**
 * Where the roles of a release live. Without a channel the release carries no
 * update configuration: there is no feed directory and no manifest, the
 * installers stay in the version directory, and the package is that directory
 * and the page only.
 */
export function planSite({ version, channel = null }) {
  requireVersion(version);
  const archiveDir = `v${version}`;
  if (channel === null || channel === undefined) {
    return { archiveDir, feedDir: null, installersDir: archiveDir, feed: [], archive: [], manifests: [] };
  }
  if (typeof channel !== 'string' || !CHANNEL_RE.test(channel)) {
    throw new Error(`channel must match ${CHANNEL_RE}, got ${JSON.stringify(channel)}`);
  }
  return {
    archiveDir,
    feedDir: channel,
    installersDir: channel,
    feed: [...SITE_INSTALLER_ROLES],
    archive: [],
    manifests: [`${channel}/${manifestNameFor('win32')}`],
  };
}

/** `sha256sum -c` format: two spaces, sorted by path, one line per file, the list itself excluded. */
export function renderSums(entries) {
  const lines = [];
  for (const entry of entries) {
    // No empty part (so no leading or trailing slash either), no `.`, no `..`, and no other separator than `/`.
    if (typeof entry?.path !== 'string' || entry.path.includes('\\') || entry.path.split('/').some((part) => part === '' || part === '.' || part === '..')) {
      throw new Error(`sums path must be a relative path inside the package, got ${JSON.stringify(entry?.path)}`);
    }
    if (entry.path === 'SHA256SUMS') throw new Error('SHA256SUMS cannot list itself');
    if (typeof entry.sha256 !== 'string' || !/^[0-9a-f]{64}$/u.test(entry.sha256)) throw new Error(`sha256 must be 64 hex digits for ${entry.path}`);
    lines.push([entry.path, entry.sha256]);
  }
  lines.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return lines.map(([path, sha256]) => `${sha256}  ${path}\n`).join('');
}

/**
 * The self-contained intranet download page for XiaoYuan Work (小原 Work).
 * Exposes the four desktop installers with platform-specific guidance and
 * SHA-256 verification instructions.
 */
export function renderSiteIndex(options) {
  return renderSiteDownloadPage(options);
}
