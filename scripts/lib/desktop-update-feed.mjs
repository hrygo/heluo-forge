/**
 * The download site of one release, and the update feed the desktop shell reads
 * from it (CORP-DSH-PLAN-026 §4.0).
 *
 * The site package is unzipped at the root of the intranet download site, so
 * every path produced here is a path a terminal or a browser then requests:
 *
 *   <root>/<channel>/            the feed: what the updater fetches
 *     latest.yml                 Windows: installer name, SHA-512, size
 *     <installer>.exe            the Windows installer the manifest names
 *     <installer>.exe.blockmap   what a Windows terminal diffs against
 *   <root>/index.html            the page a person downloads from
 *   <root>/SHA256SUMS            every file of the package, `sha256sum -c` format
 *
 * Currently the site package carries only the Windows exe installer (and its
 * blockmap and `latest.yml` manifest when a feed channel is configured); other
 * platforms, the employee archive and plugin tarballs are omitted for now.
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

export { versionFromTag as versionOfTag };

export const EXECUTABLE_NAME = 'heluo-forge-enterprise';
export const EMPLOYEE_PACKAGE_ZIP = 'heluo-forge-employee-assets.zip';
export const DESKTOP_RECEIPT_SCHEMA = 'heluo-desktop-artifact-receipt/1';
/** `[a-z0-9][a-z0-9-]*`: the same rule the updater applies to its channel. */
export const CHANNEL_RE = /^[a-z0-9][a-z0-9-]*$/u;

export function desktopReceiptName(fileName) {
  return `${requireSafeName(fileName, 'fileName')}.receipt.json`;
}

/** Linux packages omit the IAM secret even when their source employee ZIP embeds it. */
export function desktopArtifactEmbedsClientSecret(fileName, employeeClientSecretEmbedded) {
  return !fileName.endsWith('.deb') && employeeClientSecretEmbedded;
}

/** The installers an update downloads, and the Windows blockmap it diffs against. */
export const INSTALLER_ROLES = Object.freeze(['exe', 'blockmap', 'dmg', 'deb-amd64', 'deb-arm64']);
/** The installer roles currently packaged into the download site archive. */
export const SITE_INSTALLER_ROLES = Object.freeze(['exe', 'blockmap']);
/** The assets that are not update artifacts: they live in the version directory of the release. */
export const ARCHIVE_ROLES = Object.freeze(['employee', 'enterprise-plugin', 'win-zip', 'engineering-plugin']);
/** Present only when the release carries them: the Windows zip is optional in the matrix, the engineering extension is optional in the package. */
export const OPTIONAL_ROLES = Object.freeze(['win-zip', 'engineering-plugin']);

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
    'win-zip': 'win-x64.zip',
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
  if (platform === 'win32-zip') return 'latest-win-zip.yml';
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

const ROLE_LABELS = Object.freeze({
  'win-zip': 'Windows 解压即用包（x64，解压后直接运行）',
  exe: 'Windows 安装包（x64，NSIS 安装向导）',
  dmg: 'macOS 安装包（Apple 芯片，未签名未公证）',
  'deb-amd64': '银河麒麟 / Linux deb（x86_64）',
  'deb-arm64': '银河麒麟 / Linux deb（aarch64）',
  employee: '员工包（命令行与浏览器方式安装用，含 INSTALL.md）',
  'enterprise-plugin': '企业底座插件（只装插件时使用）',
  'engineering-plugin': '研发扩展插件（可选）',
});

const escapeHtml = (text) => String(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

function formatBytes(bytes) {
  if (!Number.isSafeInteger(bytes) || bytes < 0) throw new Error(`bytes must be a non-negative integer, got ${JSON.stringify(bytes)}`);
  const mib = bytes / (1024 * 1024);
  return `${mib >= 100 ? Math.round(mib) : mib.toFixed(1)} MiB`;
}

function requireSitePath(path) {
  // A link target: relative, inside the package, and carrying nothing markup could end early.
  if (
    typeof path !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/u.test(path) ||
    path.includes('..') ||
    path.split('/').some((part) => part === '' || part === '.' || part === '..')
  ) {
    throw new Error(`site path must be a relative path inside the package, got ${JSON.stringify(path)}`);
  }
  return path;
}

/**
 * The download page: one row per file of the archive, in the words a person
 * downloads by. It carries no script, style sheet or image: the site serves
 * plain files and the page is one of them.
 */
export function renderSiteIndex({ version, files, feed = false }) {
  requireVersion(version);
  if (!Array.isArray(files) || files.length === 0) throw new Error('renderSiteIndex needs the files of the archive');
  const rows = files
    .map((file) => {
      const label = ROLE_LABELS[file?.role];
      if (label === undefined) throw new Error(`unknown role ${JSON.stringify(file?.role)}`);
      const path = requireSitePath(file.path);
      const name = path.slice(path.lastIndexOf('/') + 1);
      return `      <tr><td>${escapeHtml(label)}</td><td><a href="${escapeHtml(path)}">${escapeHtml(name)}</a></td><td>${escapeHtml(formatBytes(file.bytes))}</td></tr>`;
    })
    .join('\n');
  const update = feed
    ? '<p>已安装的桌面应用会在这个站点上检查更新；下面是给人工下载的文件。</p>'
    : '<p>已安装的桌面应用不从这张页面更新，新版本需要手动下载安装。</p>';
  return [
    '<!doctype html>',
    '<html lang="zh-CN">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>小原 Work ${escapeHtml(version)} 下载</title>`,
    '</head>',
    '<body>',
    '<main>',
    `<h1>小原 Work ${escapeHtml(version)}</h1>`,
    update,
    '<table>',
    '  <thead><tr><th>说明</th><th>文件</th><th>大小</th></tr></thead>',
    '  <tbody>',
    rows,
    '  </tbody>',
    '</table>',
    '<p>下载后请用同目录下的 <a href="SHA256SUMS">SHA256SUMS</a> 核对文件完整性（<code>sha256sum -c SHA256SUMS</code>）。</p>',
    '</main>',
    '</body>',
    '</html>',
    '',
  ].join('\n');
}
