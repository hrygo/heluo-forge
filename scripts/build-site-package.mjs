#!/usr/bin/env node
/**
 * Download site package of a release (CORP-DSH-PLAN-026 §4.0).
 *
 * One archive whose root is the intranet download site: unzip it at the site
 * root and every path is where the desktop updater and a browser look for it.
 * The channel directory holds the update manifests and the installers they name,
 * the version directory the employee package and the plugin tarballs, the root
 * the download page and the checksum list (the layout is
 * `scripts/lib/desktop-update-feed.mjs`).
 *
 * The bytes are the assets the lanes attached to the draft Release of the tag,
 * never rebuilt and never renamed: the SHA-512 in a manifest is the digest of
 * the installer a terminal downloads. The update manifests are written here
 * from those bytes, in the form the shell's parser reads.
 *
 * Fail-closed rules:
 *
 *   - The tag names an existing draft; this step never creates a Release and
 *     never touches a published one (`RELEASE_MISSING`, `RELEASE_PUBLISHED`).
 *   - Every installer of the matrix and the install unit must be on that draft
 *     (`ASSET_MISSING`); a plugin tarball nobody declared is refused
 *     (`ASSET_UNEXPECTED`).
 *   - The employee package names the same tag and declares the tarballs that
 *     are published (`PACKAGE_TAG_MISMATCH`, `PACKAGE_INCOMPLETE`). The channel
 *     comes from its `desktop-update.json`; a package without one carries no
 *     feed, and the installers then stay with their version for people to download.
 *   - A download must be exactly as long as the Release reports
 *     (`ASSET_DOWNLOAD_MISMATCH`); the employee package must be a readable zip
 *     (`ARCHIVE_INVALID`).
 *   - A plugin tarball on the release must be the one the employee package
 *     holds: its SHA-256 is the one the package's manifest declares and the one
 *     of the copy inside the package (`PACKAGE_INCOMPLETE`, `ASSET_MISMATCH`).
 *   - Nothing is written into `--output` until the archive is complete, and an
 *     output path that already exists is refused (`OUTPUT_EXISTS`).
 *   - The token is read from GH_TOKEN only. It is never a parameter, and it
 *     appears in no error message or receipt.
 *
 * `--assets <dir>` reads the assets from a directory instead of the draft: an
 * operator who downloaded them by hand builds the same package with the same
 * checks. The directory is read flat, and files nothing names are ignored.
 * `--source-receipt <file>` binds the draft read to the employee build's
 * Release ID, ZIP asset ID and SHA-256. Desktop receipts must identify the
 * same employee build, and the Windows EXE receipt must cover its blockmap.
 *
 * 用法：
 *   GH_TOKEN=<token> node scripts/build-site-package.mjs --tag <v-semver> --output <dir> \
 *     [--repo <owner/name>] [--assets <dir> | --source-receipt <file>] [--allow-embedded-client-secret] [--json]
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { chmodSync, copyFileSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

import { EMPLOYEE_MANIFEST_FILE, EMPLOYEE_PACKAGE_SCHEMA } from './build-employee-package.mjs';
import { downloadDraftEmployeePackage, PluginAssetError, readEmployeeSourceReceipt } from './extract-plugin-assets.mjs';
import {
  CHANNEL_RE,
  DESKTOP_RECEIPT_SCHEMA,
  EMPLOYEE_PACKAGE_ZIP,
  INSTALLER_ROLES,
  desktopArtifactEmbedsClientSecret,
  desktopReceiptName,
  installerName,
  manifestNameFor,
  planSite,
  renderLinuxManifest,
  renderSiteIndex,
  renderSums,
  renderYamlManifest,
  siteArchiveName,
  versionOfTag,
} from './lib/desktop-update-feed.mjs';
import { sha256 } from './lib/release-support.mjs';
import { ZIP_LIMITS, readZipEntries } from './lib/zip-archive.mjs';
import { ASSET_NAME, GITHUB_API } from './upload-draft-release.mjs';

export const SITE_PACKAGE_SCHEMA = 'heluo-site-package/1';
const UPDATE_CONFIG_FILE = 'desktop-update.json';
const UPDATE_CONFIG_SCHEMA = 'heluo-desktop-update/1';
const ROLE_ENTRIES = Object.freeze({ enterprise: '@heluo/forge-enterprise', engineering: '@heluo/forge-engineering' });
/** What a plugin tarball of this release is called, whatever declared it. */
const PLUGIN_TARBALL = /^heluo-forge-(?:enterprise|engineering)-[^/]+\.tgz$/u;
const PER_PAGE = 100;
const MAX_PAGES = 50;

export class SitePackageError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'SitePackageError';
    this.code = code;
  }
}

const fail = (code, message) => {
  throw new SitePackageError(code, message);
};

export function parseArguments(argv) {
  const options = {
    tag: undefined,
    output: undefined,
    assetsDir: undefined,
    sourceReceiptPath: undefined,
    repo: undefined,
    allowEmbeddedClientSecret: false,
    json: false,
  };
  const valued = new Map([
    ['--tag', 'tag'],
    ['--output', 'output'],
    ['--assets', 'assetsDir'],
    ['--source-receipt', 'sourceReceiptPath'],
    ['--repo', 'repo'],
  ]);
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (valued.has(argument)) {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--')) fail('BAD_ARGUMENT', `${argument} requires a value`);
      options[valued.get(argument)] = value;
      index += 1;
      continue;
    }
    if (argument === '--allow-embedded-client-secret') {
      options.allowEmbeddedClientSecret = true;
      continue;
    }
    if (argument === '--json') {
      options.json = true;
      continue;
    }
    // Named by flag only: a value that follows an unknown flag (a token, say)
    // must not be repeated back, and a token has no business on a command line.
    fail('BAD_ARGUMENT', `unknown argument ${argument}`);
  }
  for (const [flag, key] of [
    ['--tag', 'tag'],
    ['--output', 'output'],
  ]) {
    if (typeof options[key] !== 'string' || options[key].trim() === '') fail('BAD_ARGUMENT', `${flag} is required`);
  }
  if (options.assetsDir !== undefined && options.sourceReceiptPath !== undefined) fail('BAD_ARGUMENT', '--assets and --source-receipt cannot be combined');
  return options;
}

/** Only the error class of a failed request: a network error's text can echo request details. */
const failureClass = (error) => error?.cause?.code ?? error?.code ?? error?.name ?? 'UNKNOWN';

const describe = (data) => {
  const message = typeof data?.message === 'string' ? data.message : 'no error message';
  const details = Array.isArray(data?.errors) ? data.errors.map((item) => item.code ?? item.message).filter(Boolean) : [];
  return details.length === 0 ? message : `${message} (${details.join(', ')})`;
};

/**
 * A source names the assets of the release: `lookup(name)` gives one (its size
 * and a way to write it to a path), `names()` lists every name it has.
 */

function localSource(directory) {
  let listed;
  try {
    listed = readdirSync(directory);
  } catch (error) {
    fail('ASSETS_INVALID', `the assets directory cannot be read (${error?.code ?? error?.name ?? 'UNKNOWN'})`);
  }
  return {
    releaseId: null,
    names: () => listed,
    lookup: (name) => {
      if (!listed.includes(name)) return undefined;
      const path = join(directory, name);
      const stat = lstatSync(path);
      if (!stat.isFile()) fail('ASSET_INVALID', `${name} is not a regular file`);
      return { size: stat.size, fetch: (to) => copyFileSync(path, to) };
    },
  };
}

/** The draft Release of the tag, through the REST API the other lanes use. */
function githubSource({ token, fetchImpl, apiBase, repo, tag, sourceReceiptPath }) {
  const headersOf = (extra) => ({
    authorization: `Bearer ${token}`,
    accept: 'application/vnd.github+json',
    'user-agent': 'heluo-forge-release-bundle',
    'x-github-api-version': '2022-11-28',
    ...extra,
  });
  const redacted = (data) => describe(data).split(token).join('[redacted]');
  const api = (path) => `${apiBase}/repos/${repo}${path}`;
  const state = { releaseId: null, sourceAssetId: undefined, assets: new Map() };

  async function getJson(path, code, what) {
    let response;
    let text;
    try {
      response = await fetchImpl(api(path), { headers: headersOf() });
      text = await response.text();
    } catch (error) {
      fail('GITHUB_UNREACHABLE', `GET ${path} failed before a response arrived (${failureClass(error)})`);
    }
    let data = null;
    if (text !== '') {
      try {
        data = JSON.parse(text);
      } catch {
        data = null;
      }
    }
    if (response.status !== 200) fail(code, `${what}: HTTP ${response.status} ${redacted(data)}`);
    return data;
  }

  /** The Release of `tag`, or null. The list is the source that includes drafts. */
  async function findRelease() {
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const list = await getJson(`/releases?per_page=${PER_PAGE}&page=${page}`, 'RELEASE_LOOKUP_FAILED', `listing the Releases of ${repo}`);
      const match = list.find((item) => item.tag_name === tag);
      if (match !== undefined) return match;
      if (list.length < PER_PAGE) return null;
    }
    return null;
  }

  /** Stream the asset to `to`; it must come out exactly as long as the Release reports. */
  async function download(url, expectedBytes, name, to) {
    let response;
    try {
      response = await fetchImpl(url, { headers: headersOf({ accept: 'application/octet-stream' }), redirect: 'follow' });
    } catch (error) {
      fail('ASSET_DOWNLOAD_FAILED', `${name} could not be downloaded (${failureClass(error)})`);
    }
    // The body of a failed download is not read: only the status is safe.
    if (response.status !== 200) fail('ASSET_DOWNLOAD_FAILED', `${name} download answered HTTP ${response.status}`);
    try {
      if (response.body !== null && response.body !== undefined && typeof response.body.getReader === 'function') {
        await pipeline(Readable.fromWeb(response.body), createWriteStream(to, { flags: 'wx', mode: 0o600 }));
      } else {
        writeFileSync(to, Buffer.from(await response.arrayBuffer()), { mode: 0o600 });
      }
    } catch (error) {
      fail('ASSET_DOWNLOAD_FAILED', `${name} download was interrupted (${failureClass(error)})`);
    }
    const written = statSync(to).size;
    if (written !== expectedBytes) {
      fail('ASSET_DOWNLOAD_MISMATCH', `the Release reports ${expectedBytes} bytes for ${name}, the download returned ${written}`);
    }
  }

  return {
    get releaseId() {
      return state.releaseId;
    },
    get sourceAssetId() {
      return state.sourceAssetId;
    },
    async load() {
      let verified;
      if (sourceReceiptPath !== undefined) {
        try {
          verified = await downloadDraftEmployeePackage({
            tag,
            repo,
            token,
            fetchImpl,
            apiBase,
            sourceAsset: EMPLOYEE_PACKAGE_ZIP,
            sourceReceipt: readEmployeeSourceReceipt(sourceReceiptPath),
          });
        } catch (error) {
          if (error instanceof PluginAssetError) fail(error.code, error.message);
          throw error;
        }
      }
      const release = verified?.release ?? await findRelease();
      if (release === null) fail('RELEASE_MISSING', `tag ${tag} has no Release; the employee job creates the draft, this step never does`);
      if (release.draft !== true) fail('RELEASE_PUBLISHED', `Release ${tag} is already published; the site package is only built from a draft`);
      if (!Number.isSafeInteger(release.id) || release.id <= 0) fail('RELEASE_LOOKUP_FAILED', `Release ${tag} has no usable id`);
      state.releaseId = release.id;
      state.sourceAssetId = verified?.source.id;
      for (const asset of Array.isArray(release.assets) ? release.assets : []) {
        // An asset without a safe name, a size or an API URL is not something this step can take;
        // it is left alone rather than guessed at.
        if (typeof asset?.name !== 'string' || !ASSET_NAME.test(asset.name) || state.assets.has(asset.name)) continue;
        if (!Number.isSafeInteger(asset.size) || asset.size < 0 || typeof asset.url !== 'string' || asset.url === '') continue;
        const name = asset.name;
        state.assets.set(name, { size: asset.size, fetch: (to) => download(asset.url, asset.size, name, to) });
      }
      return verified?.archive;
    },
    names: () => [...state.assets.keys()],
    lookup: (name) => state.assets.get(name),
  };
}

/** SHA-256 for the checksum list and SHA-512 for the manifests, in one pass over the file. */
function digestsOf(path) {
  return new Promise((done, reject) => {
    const sha256Hash = createHash('sha256');
    const sha512Hash = createHash('sha512');
    let bytes = 0;
    createReadStream(path)
      .on('data', (chunk) => {
        bytes += chunk.length;
        sha256Hash.update(chunk);
        sha512Hash.update(chunk);
      })
      .on('error', reject)
      .on('end', () => done({ bytes, sha256: sha256Hash.digest('hex'), sha512: sha512Hash.digest('base64') }));
  });
}

/** Every regular file under a directory, by path relative to it, sorted. */
function filesUnder(root) {
  const found = [];
  const walk = (relative) => {
    for (const entry of readdirSync(join(root, relative), { withFileTypes: true })) {
      const path = relative === '' ? entry.name : `${relative}/${entry.name}`;
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) found.push(path);
      else fail('SITE_INVALID', `${path} is neither a file nor a directory`);
    }
  };
  walk('');
  return found.sort();
}

/**
 * Fixed modes for everything under the site. The archive is unzipped by whoever
 * deploys it and read by the web server's own user: a download that landed as
 * 0600, or a restrictive umask, must not make an installer unreadable once
 * deployed. The site root itself is not in the archive; it is the deployer's.
 */
function setModes(root) {
  for (const path of filesUnder(root)) chmodSync(join(root, path), 0o644);
  const walk = (relative) => {
    for (const entry of readdirSync(join(root, relative), { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const path = relative === '' ? entry.name : `${relative}/${entry.name}`;
      chmodSync(join(root, path), 0o755);
      walk(path);
    }
  };
  walk('');
}

export async function buildSitePackage(input) {
  const tag = input?.tag;
  const allowEmbeddedClientSecret = input?.allowEmbeddedClientSecret === true;
  const version = versionOfTag(tag);
  if (version === null) fail('TAG_INVALID', 'tag must be v<semver>, for example v1.2.3');
  if (typeof input.output !== 'string' || input.output.trim() === '') fail('BAD_ARGUMENT', 'output must be a directory path');
  const outputDir = resolve(input.output);
  if (existsSync(outputDir)) fail('OUTPUT_EXISTS', 'the output path already exists; use a directory of its own');
  const releaseDate = input.releaseDate ?? new Date().toISOString();
  if (typeof releaseDate !== 'string' || Number.isNaN(Date.parse(releaseDate))) fail('BAD_ARGUMENT', 'releaseDate must be an ISO date');
  if (input.assetsDir !== undefined && input.sourceReceiptPath !== undefined) fail('BAD_ARGUMENT', '--assets and --source-receipt cannot be combined');

  let source;
  if (input.assetsDir !== undefined) {
    source = localSource(resolve(input.assetsDir));
  } else {
    if (typeof input.token !== 'string' || input.token.trim() === '') fail('TOKEN_MISSING', 'GH_TOKEN is not set; reading the draft needs a token that can see it');
    if (typeof input.repo !== 'string' || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u.test(input.repo)) fail('BAD_ARGUMENT', 'repo must be given as owner/name (--repo or GITHUB_REPOSITORY)');
    source = githubSource({
      token: input.token,
      fetchImpl: input.fetchImpl ?? fetch,
      apiBase: input.apiBase ?? GITHUB_API,
      repo: input.repo,
      tag,
      sourceReceiptPath: input.sourceReceiptPath,
    });
  }
  // The scratch directory sits beside the output, on the same volume, so the finished archive is renamed into place.
  const staging = mkdtempSync(join(dirname(outputDir), `.${basename(outputDir)}.`));
  try {
    let employeeArchive = await source.load?.();
    const inbox = join(staging, 'assets');
    const brought = new Map();

    /** Bring one named asset into the scratch directory, reusing verified bytes when supplied. */
    const take = (name, verifiedBytes) => {
      if (brought.has(name)) return brought.get(name);
      const asset = source.lookup(name);
      if (asset === undefined) fail('ASSET_MISSING', `the release of ${tag} carries no ${name}`);
      const path = join(inbox, name);
      mkdirSync(inbox, { recursive: true });
      const staged = verifiedBytes === undefined ? asset.fetch(path) : writeFileSync(path, verifiedBytes, { flags: 'wx', mode: 0o600 });
      const promise = Promise.resolve(staged).then(async () => ({ name, path, ...(await digestsOf(path)) }));
      brought.set(name, promise);
      return promise;
    };

    // The employee package decides the rest: the tag it names, the tarballs it
    // declares, and whether the release has an update feed at all.
    const employee = await take(EMPLOYEE_PACKAGE_ZIP, employeeArchive);
    const employeeSource = source.sourceAssetId === undefined ? undefined : {
      archiveSha256: employee.sha256,
      releaseId: source.releaseId,
      sourceAssetId: source.sourceAssetId,
    };
    let entries;
    try {
      entries = readZipEntries(employeeArchive ?? readFileSync(employee.path), { withContent: true });
    } catch (error) {
      // A truncated or tampered package must not surface as a library error code.
      fail('ARCHIVE_INVALID', `${EMPLOYEE_PACKAGE_ZIP} is not a readable zip (${error?.code ?? error?.name ?? 'UNKNOWN'})`);
    }
    employeeArchive = undefined;
    // The archive holds one directory named after the package; its files are relative to that directory.
    const manifests = entries.filter((entry) => entry.path.split('/').length === 2 && entry.path.endsWith(`/${EMPLOYEE_MANIFEST_FILE}`));
    if (manifests.length !== 1) fail('PACKAGE_INCOMPLETE', `${EMPLOYEE_PACKAGE_ZIP} has ${manifests.length} ${EMPLOYEE_MANIFEST_FILE} files`);
    const packageRoot = manifests[0].path.slice(0, -`/${EMPLOYEE_MANIFEST_FILE}`.length);
    let manifest;
    try {
      manifest = JSON.parse(String(manifests[0].content));
    } catch {
      fail('PACKAGE_INCOMPLETE', `${EMPLOYEE_MANIFEST_FILE} is not valid JSON`);
    }
    if (manifest?.tag !== tag) {
      // A package of another tag is consistent with its own digests and would otherwise ship the wrong version.
      fail('PACKAGE_TAG_MISMATCH', `the employee package belongs to tag ${String(manifest?.tag ?? '(none)')}, not ${tag}`);
    }
    if (manifest.schema !== EMPLOYEE_PACKAGE_SCHEMA || !Array.isArray(manifest.packages)) {
      fail('PACKAGE_INCOMPLETE', `${EMPLOYEE_MANIFEST_FILE} does not declare the ${EMPLOYEE_PACKAGE_SCHEMA} schema`);
    }
    if (typeof manifest.clientSecretEmbedded !== 'boolean') {
      fail('PACKAGE_INCOMPLETE', `${EMPLOYEE_MANIFEST_FILE} must declare boolean clientSecretEmbedded`);
    }
    if (Array.isArray(manifest.packages) && manifest.packages.some((pkg) => pkg?.name === '@heluo/forge-xiaoyuan')) {
      fail('PRIVATE_XIAOYUAN_CONFIG_EMBEDDED', 'employee assets with private Xiaoyuan configuration are draft-only');
    }
    if (!allowEmbeddedClientSecret && manifest.clientSecretEmbedded !== false) {
      fail('CLIENT_SECRET_EMBEDDED', `${EMPLOYEE_PACKAGE_ZIP} embeds a client secret (clientSecretEmbedded: true) and cannot be published to an unauthenticated HTTP site`);
    }
    if (!allowEmbeddedClientSecret && entries.some((entry) => entry.path === `${packageRoot}/enterprise-plugin/iam-client-secret.txt` || entry.path === `${packageRoot}/enterprise-plugin/client-secret.json`)) {
      fail('CLIENT_SECRET_EMBEDDED', `${EMPLOYEE_PACKAGE_ZIP} carries client secret files under enterprise-plugin/ and cannot be published to an unauthenticated HTTP site`);
    }
    const declared = new Map();
    for (const pkg of manifest.packages) {
      if (pkg?.role !== 'enterprise' && pkg?.role !== 'engineering') {
        fail('PACKAGE_UNEXPECTED', `${pkg?.role ?? '(no role)'} is not a package of this release`);
      }
      if (declared.has(pkg.role)) fail('PACKAGE_INCOMPLETE', `${EMPLOYEE_MANIFEST_FILE} declares ${pkg.role} twice`);
      // `<role>-plugin/<tarball>`: the directory names the role, the file name is the asset name.
      const parts = typeof pkg.file === 'string' ? pkg.file.split('/') : [];
      if (parts.length !== 2 || parts[0] !== `${pkg.role}-plugin` || !ASSET_NAME.test(parts[1]) || !parts[1].endsWith('.tgz') || pkg.name !== ROLE_ENTRIES[pkg.role]) {
        fail('PACKAGE_INCOMPLETE', `${pkg.role} does not name its tarball as ${pkg.role}-plugin/<tarball>.tgz`);
      }
      const copy = entries.find((entry) => entry.path === `${packageRoot}/${pkg.file}`);
      if (copy === undefined) fail('PACKAGE_INCOMPLETE', `${EMPLOYEE_PACKAGE_ZIP} does not contain ${pkg.file}`);
      const digest = typeof pkg.sha256 === 'string' && /^[0-9a-f]{64}$/u.test(pkg.sha256) ? pkg.sha256 : null;
      if (digest === null) fail('PACKAGE_INCOMPLETE', `${pkg.role} does not declare the SHA-256 of ${pkg.file}`);
      // The package must agree with itself: the copy it holds is the tarball its manifest describes.
      if (sha256(Buffer.from(copy.content)) !== digest) fail('PACKAGE_INCOMPLETE', `${pkg.file} inside ${EMPLOYEE_PACKAGE_ZIP} is not the tarball its digest describes`);
      declared.set(pkg.role, { fileName: parts[1], sha256: digest });
    }
    if (!declared.has('enterprise')) fail('PACKAGE_INCOMPLETE', `the employee package declares no ${ROLE_ENTRIES.enterprise} install unit`);
    // A plugin tarball on the release that the package does not declare is not this release's to publish.
    for (const name of source.names()) {
      if (PLUGIN_TARBALL.test(name) && ![...declared.values()].some((item) => item.fileName === name)) fail('ASSET_UNEXPECTED', `the release carries ${name}, which the employee package does not declare`);
    }

    let channel = null;
    const updateEntry = entries.find((entry) => entry.path === `${packageRoot}/${UPDATE_CONFIG_FILE}`);
    if (updateEntry !== undefined) {
      let update;
      try {
        update = JSON.parse(String(updateEntry.content));
      } catch {
        fail('PACKAGE_INCOMPLETE', `${UPDATE_CONFIG_FILE} is not valid JSON`);
      }
      const declaredChannel = typeof update?.channel === 'string' && update.channel.trim() !== '' ? update.channel.trim() : 'stable';
      if (update?.schema !== UPDATE_CONFIG_SCHEMA || !CHANNEL_RE.test(declaredChannel)) {
        fail('PACKAGE_INCOMPLETE', `${UPDATE_CONFIG_FILE} is not a valid ${UPDATE_CONFIG_SCHEMA} update configuration`);
      }
      if (update?.publicKey !== undefined && update?.publicKey !== null && (typeof update.publicKey !== 'string' || update.publicKey.trim() !== '')) {
        fail('UPDATE_SIGNATURE_UNSUPPORTED', `${UPDATE_CONFIG_FILE} configures publicKey, but the site package does not produce .sig manifest signatures`);
      }
      channel = declaredChannel;
    }
    const plan = planSite({ version, channel });

    // What the site holds: the employee package, every installer of the matrix,
    // the declared tarballs, and the Windows zip when the release has one.
    const roles = new Map([['employee', EMPLOYEE_PACKAGE_ZIP]]);
    for (const role of INSTALLER_ROLES) roles.set(role, installerName(role, { version }));
    for (const [role, item] of declared) roles.set(`${role}-plugin`, item.fileName);
    const windowsZip = installerName('win-zip', { version });
    if (source.lookup(windowsZip) !== undefined) roles.set('win-zip', windowsZip);
    const assets = new Map();
    for (const [role, fileName] of roles) assets.set(role, await take(fileName));
    // Every desktop lane stages the verified employee package and attaches a receipt binding
    // `clientSecretEmbedded` to each final installer's SHA-256 and byte length.
    for (const role of [...INSTALLER_ROLES.filter((item) => item !== 'blockmap'), ...(assets.has('win-zip') ? ['win-zip'] : [])]) {
      const asset = assets.get(role);
      const receiptName = desktopReceiptName(asset.name);
      const receiptAsset = await take(receiptName);
      let receipt;
      try {
        receipt = JSON.parse(readFileSync(receiptAsset.path, 'utf8'));
      } catch {
        fail('PACKAGE_INCOMPLETE', `${receiptName} is not valid JSON`);
      }
      if (receipt?.schema !== DESKTOP_RECEIPT_SCHEMA || receipt?.fileName !== asset.name || typeof receipt?.clientSecretEmbedded !== 'boolean') {
        fail('PACKAGE_INCOMPLETE', `${receiptName} is not a valid ${DESKTOP_RECEIPT_SCHEMA} receipt`);
      }
      if (receipt.sha256 !== asset.sha256 || receipt.bytes !== asset.bytes) {
        fail('ASSET_MISMATCH', `${receiptName} does not match ${asset.name} on the release`);
      }
      if (receipt.xiaoyuanConfigEmbedded !== undefined && typeof receipt.xiaoyuanConfigEmbedded !== 'boolean') {
        fail('PACKAGE_INCOMPLETE', `${receiptName} has invalid Xiaoyuan delivery metadata`);
      }
      if (receipt.xiaoyuanConfigEmbedded === true) {
        fail('PRIVATE_XIAOYUAN_CONFIG_EMBEDDED', 'Windows installers with private Xiaoyuan configuration are draft-only');
      }
      if (!allowEmbeddedClientSecret && receipt.clientSecretEmbedded === true) {
        fail('CLIENT_SECRET_EMBEDDED', `${asset.name} embeds a client secret (clientSecretEmbedded: true) and cannot be published to an unauthenticated HTTP site`);
      }
      if (receipt.clientSecretEmbedded !== desktopArtifactEmbedsClientSecret(asset.name, manifest.clientSecretEmbedded)) {
        fail('ASSET_MISMATCH', `${receiptName} clientSecretEmbedded does not match the delivery policy for ${asset.name}`);
      }
      if (employeeSource !== undefined) {
        const stagedSource = receipt.employeeSource;
        if (stagedSource?.archiveSha256 !== employeeSource.archiveSha256
          || stagedSource.releaseId !== employeeSource.releaseId
          || stagedSource.sourceAssetId !== employeeSource.sourceAssetId) {
          fail('ASSET_MISMATCH', `${receiptName} does not match the employee source used for the site package`);
        }
        if (role === 'exe') {
          const blockmap = assets.get('blockmap');
          if (receipt.blockmap?.fileName !== blockmap.name || receipt.blockmap.bytes !== blockmap.bytes || receipt.blockmap.sha256 !== blockmap.sha256) {
            fail('ASSET_MISMATCH', `${receiptName} does not match ${blockmap.name} on the release`);
          }
        }
      }
    }
    // A terminal that installs only the plugin takes the tarball from the release, not from the package: it must be
    // the very tarball the package holds, never a rebuild of the same version (the same version, other bytes).
    for (const [role, item] of declared) {
      if (assets.get(`${role}-plugin`).sha256 !== item.sha256) fail('ASSET_MISMATCH', `the release's ${item.fileName} is not the tarball ${EMPLOYEE_PACKAGE_ZIP} holds`);
    }

    // The site: a hard link is a second name for the same bytes, never another copy.
    const site = join(staging, 'site');
    const placed = [];
    const place = (role) => {
      const asset = assets.get(role);
      const directory = plan.feed.includes(role) ? plan.feedDir : plan.archiveDir;
      mkdirSync(join(site, directory), { recursive: true });
      linkSync(asset.path, join(site, directory, asset.name));
      placed.push({ role, path: `${directory}/${asset.name}`, bytes: asset.bytes, sha256: asset.sha256 });
    };
    // Installers live in the feed directory when there is one, and with their version otherwise.
    for (const role of INSTALLER_ROLES) place(role);
    for (const role of plan.archive) if (assets.has(role)) place(role);

    if (plan.feedDir !== null) {
      const of = (role) => assets.get(role);
      const texts = {
        win32: renderYamlManifest({ version, fileName: of('exe').name, sha512: of('exe').sha512, size: of('exe').bytes, releaseDate }),
        ...(assets.has('win-zip')
          ? { 'win32-zip': renderYamlManifest({ version, fileName: of('win-zip').name, sha512: of('win-zip').sha512, size: of('win-zip').bytes, releaseDate }) }
          : {}),
        darwin: renderYamlManifest({ version, fileName: of('dmg').name, sha512: of('dmg').sha512, size: of('dmg').bytes, releaseDate }),
        linux: renderLinuxManifest({
          version,
          releaseDate,
          files: {
            amd64: { fileName: of('deb-amd64').name, sha512: of('deb-amd64').sha512, size: of('deb-amd64').bytes },
            arm64: { fileName: of('deb-arm64').name, sha512: of('deb-arm64').sha512, size: of('deb-arm64').bytes },
          },
        }),
      };
      for (const platform of Object.keys(texts)) writeFileSync(join(site, plan.feedDir, manifestNameFor(platform)), texts[platform], { mode: 0o644 });
    }
    // The blockmap is the updater's, not a person's: the page lists what someone downloads.
    writeFileSync(join(site, 'index.html'), renderSiteIndex({ version, files: placed.filter((item) => item.role !== 'blockmap'), feed: plan.feedDir !== null }), { mode: 0o644 });
    const files = new Map();
    for (const path of filesUnder(site)) {
      const known = placed.find((item) => item.path === path);
      if (known === undefined) files.set(path, { path, bytes: statSync(join(site, path)).size, sha256: sha256(readFileSync(join(site, path))) });
      else files.set(path, { path, bytes: known.bytes, sha256: known.sha256 });
    }
    writeFileSync(join(site, 'SHA256SUMS'), renderSums([...files.values()]), { mode: 0o644 });
    files.set('SHA256SUMS', { path: 'SHA256SUMS', bytes: statSync(join(site, 'SHA256SUMS')).size, sha256: sha256(readFileSync(join(site, 'SHA256SUMS'))) });

    const archiveName = siteArchiveName(tag);
    const archive = join(staging, archiveName);
    setModes(site);
    try {
      // From inside the site, so the archive's root is the site. `-X` leaves out
      // the times and attributes a terminal unzipping has no use for.
      execFileSync(input.zipCommand ?? 'zip', ['-r', '-q', '-X', archive, '.'], { cwd: site, stdio: ['ignore', 'ignore', 'pipe'] });
    } catch (error) {
      fail('ARCHIVE_FAILED', `zip failed (${failureClass(error)}) while packing ${archiveName}; nothing was written`);
    }
    if (!existsSync(archive) || statSync(archive).size === 0) fail('ARCHIVE_FAILED', `zip did not write ${archiveName}; nothing was written`);

    // Published: the directory is created here and the finished archive renamed into it.
    try {
      mkdirSync(outputDir);
    } catch (error) {
      fail('OUTPUT_EXISTS', `the output path appeared, or cannot be created (${error?.code ?? error?.name ?? 'UNKNOWN'})`);
    }
    renameSync(archive, join(outputDir, archiveName));
    // Streamed: the archive is well past a gigabyte, more than belongs in memory.
    const published = await digestsOf(join(outputDir, archiveName));
    const receipt = {
      schema: SITE_PACKAGE_SCHEMA,
      tag,
      version,
      channel,
      releaseId: source.releaseId,
      ...(employeeSource === undefined ? {} : { employeeSource }),
      archive: { name: archiveName, bytes: published.bytes, sha256: published.sha256 },
      files: [...files.values()].map(({ path, bytes, sha256: digest }) => ({ path, bytes, sha256: digest })),
    };
    writeFileSync(join(outputDir, archiveName.replace(/\.zip$/u, '.receipt.json')), `${JSON.stringify(receipt, null, 2)}\n`, { mode: 0o644 });
    return receipt;
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

export async function runCli(io = {}) {
  const options = parseArguments(io.argv ?? process.argv.slice(2));
  const env = io.env ?? process.env;
  const receipt = await buildSitePackage({
    tag: options.tag,
    output: options.output,
    assetsDir: options.assetsDir,
    sourceReceiptPath: options.sourceReceiptPath,
    repo: options.repo ?? env.GITHUB_REPOSITORY,
    allowEmbeddedClientSecret: options.allowEmbeddedClientSecret,
    // The only place the token is read. It is passed in memory and never logged.
    token: env.GH_TOKEN,
    fetchImpl: io.fetchImpl,
    apiBase: io.apiBase,
  });
  if (options.json) (io.stdout ?? process.stdout).write(`${JSON.stringify(receipt, null, 2)}\n`);
  return receipt;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli().catch((error) => {
    const code = typeof error?.code === 'string' ? error.code : 'FAILED';
    process.stderr.write(`${code}: ${error?.message ?? error}\n`);
    process.exitCode = 1;
  });
}
