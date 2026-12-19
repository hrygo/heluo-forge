import { createHash, randomUUID } from 'node:crypto';
import { constants, createReadStream, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { lstat, open, readdir, readFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';

import { fail } from './errors.mjs';
import { desktopSection, ENTERPRISE_CONFIG_FILE, readEnterpriseConfig } from './enterprise-config-file.mjs';
import { ASSETS_DIR } from './layout.mjs';
import { isLoopbackLiteral } from './navigation.mjs';

// Same names as the unified build writes (`scripts/build-employee-package.mjs`
// and `scripts/release-delivery.mjs`). The contract test beside the repository
// tests keeps them from drifting.
export const EMPLOYEE_PACKAGE_SCHEMA = 'heluo-employee-package/1';
export const MANIFEST_FILE = 'employee-manifest.json';
export const SUMS_FILE = 'SHA256SUMS';
export const INSTALLER_PATH = 'installer/init-enterprise-plugin.mjs';
/** Writable deliveries may remove this file after the secret is in the store. */
export const CLIENT_SECRET_PATH = 'enterprise-plugin/iam-client-secret.txt';
export const CLIENT_SECRET_BINDING_PATH = 'enterprise-plugin/client-secret.json';
/**
 * The secrets manifest of an employee package (CORP-DSH-ARCH-009 §7.3): one
 * encrypted file per delivered secret under `secrets/`, each named by the
 * manifest. It replaced the two files above, which packages built before it
 * carry; both are read here. The installer is the one that decrypts.
 */
export const SECRETS_DIRECTORY = 'secrets';
export const SECRETS_DELIVERY_FILE = 'secrets-delivery.json';
export const SECRETS_DELIVERY_SCHEMA = 'heluo-secrets-delivery/1';
/** The package of the one delivered secret that is bound to a client and an issuer. */
const IAM_SECRET_PLUGIN = '@heluo/forge-core-iam';
const SECRET_FILE_NAME = /^[a-z0-9][a-z0-9.-]*\.txt$/u;
const SECRETS_MANIFEST_PATH = `${SECRETS_DIRECTORY}/${SECRETS_DELIVERY_FILE}`;
/** Long enough for a real platform name, short enough for the sign-in toolbar. */
export const DISPLAY_NAME_MAX_LENGTH = 40;
// eslint-disable-next-line no-control-regex
const DISPLAY_NAME_CONTROL_CHARS = /[\u0000-\u001f\u007f]/u;
const RELEASE_SIDECAR = 'enterprise-plugin/private-release.json';
const ENGINEERING_MANIFEST = 'engineering-plugin/bundle-manifest.json';
const CLI_HELPER_PATH = 'installer/cli-registration.mjs';
const CLI_TARGETS = new Set(['darwin-arm64', 'win32-x64', 'linux-x64', 'linux-arm64']);
const MARKER_SCHEMA = 'heluo-first-run/2';
const BACKUP_RECORD_SCHEMA = 'heluo-profile-backup/1';
const ENTRY_PACKAGE = '@heluo/forge-enterprise-bundle';
const RETIRED_ENTRY_PACKAGE = '@heluo/forge-enterprise';
const XIAOYUAN_PLATFORMS = new Set(['win32', 'darwin', 'linux']);
const XIAOYUAN_PACKAGE = '@heluo/forge-plugin-xiaoyuan';
const LEGACY_PACKAGE_NAMES = new Map([['enterprise', ENTRY_PACKAGE], ['engineering', '@heluo/forge-engineering-bundle']]);
const INSTALL_RECORD = '.heluo-enterprise-install.json';
const FOUNDATION_ONLY_MARKERS = ['.heluo-xiaoyuan-install.json', '.heluo-engineering-state.json'];

function readTarPackageManifest(tarballPath) {
  const bytes = readFileSync(tarballPath);
  const tar = gunzipSync(bytes, { maxOutputLength: 128 * 1024 * 1024 });
  const text = (start, size) => tar.toString('utf8', start, start + size).split('\0', 1)[0];
  let manifest;
  let pax = false;
  for (let offset = 0; offset + 512 <= tar.length; ) {
    if (tar.subarray(offset, offset + 512).every((byte) => byte === 0)) {
      if (!pax && manifest && typeof manifest.name === 'string' && typeof manifest.version === 'string') return manifest;
      break;
    }
    const sizeText = text(offset + 124, 12).trim();
    if (text(offset + 257, 6) !== 'ustar' || !/^[0-7]+$/u.test(sizeText)) break;
    const size = Number.parseInt(sizeText, 8);
    const start = offset + 512;
    const next = start + Math.ceil(size / 512) * 512;
    if (next > tar.length) break;
    const type = tar[offset + 156];
    const prefix = text(offset + 345, 155);
    const name = `${prefix === '' ? '' : `${prefix}/`}${text(offset, 100)}`;
    if (type === 120) {
      const record = tar.toString('utf8', start, start + size);
      if (pax || !/^\d+ path=package\/[^\n]+\n$/u.test(record) || record.includes('path=package/package.json\n')) break;
      pax = true;
    } else {
      if (name === 'package/package.json') {
        if (pax || manifest !== undefined || (type !== 0 && type !== 48) || size > 1024 * 1024) break;
        manifest = JSON.parse(tar.toString('utf8', start, start + size));
      }
      pax = false;
    }
    offset = next;
  }
  return null;
}

function existingFoundationContract(profileDir) {
  if (typeof profileDir !== 'string' || profileDir === '' || !existsSync(profileDir)) return false;
  if (inspectFoundationLock(profileDir).locked) return true;
  const basePkgPath = join(profileDir, 'node_modules', ...ENTRY_PACKAGE.split('/'), 'package.json');
  if (existsSync(basePkgPath)) {
    try {
      const pkg = JSON.parse(readFileSync(basePkgPath, 'utf8'));
      if (Object.hasOwn(pkg ?? {}, 'forgeEnterprise')) return true;
    } catch {
      return true;
    }
  }
  const receiptPath = join(profileDir, INSTALL_RECORD);
  if (lstatSync(receiptPath, { throwIfNoEntry: false })?.isFile()) {
    try {
      const receipt = JSON.parse(readFileSync(receiptPath, 'utf8'));
      if (receipt?.forgeEnterprise !== undefined) return true;
    } catch {
      return true;
    }
  }
  if (FOUNDATION_ONLY_MARKERS.some((file) => existsSync(join(profileDir, file)))) return true;
  try {
    return readdirSync(profileDir).some((entry) => entry.startsWith('.heluo-companion-') && entry.endsWith('.json'));
  } catch {
    return true;
  }
}

function incomingBundleMatchesFoundation(assets, installer) {
  if (installer?.FOUNDATION_CONTRACT_VERSION !== 1
    || typeof installer?.DEFAULT_HOST_VERSION !== 'string' || installer.DEFAULT_HOST_VERSION === '') {
    return false;
  }
  if (typeof assets?.pluginDirectory !== 'string' || assets.pluginDirectory === '') return true;
  const sidecarPath = join(assets.pluginDirectory, 'private-release.json');
  if (!existsSync(sidecarPath)) return true;
  try {
    const sidecar = JSON.parse(readFileSync(sidecarPath, 'utf8'));
    const tarballName = sidecar?.tarball?.name;
    if (typeof tarballName !== 'string' || tarballName === '') return true;
    const tarballPath = join(assets.pluginDirectory, tarballName);
    if (!existsSync(tarballPath)) return true;
    const manifest = readTarPackageManifest(tarballPath);
    const marker = manifest?.forgeEnterprise;
    return marker?.contractVersion === 1
      && marker?.verifiedDsh === installer.DEFAULT_HOST_VERSION
      && typeof marker?.verifiedPnpm === 'string' && marker.verifiedPnpm !== '';
  } catch {
    return false;
  }
}

const COREMAIL_PAYLOAD_PREFIX = 'components/coremail/';
const COREMAIL_MANIFEST = `${COREMAIL_PAYLOAD_PREFIX}manifest.json`;
const VERIFIED_READ_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
const FILE_ACCESS_FAILURES = new Set(['EACCES', 'EPERM', 'EIO', 'EMFILE', 'ENFILE']);

const SUM_LINE = /^([0-9a-f]{64})  (.+)$/u;
const SHA256 = /^[0-9a-f]{64}$/u;
// ZIP member paths use forward slashes and canonical relative file names.
const WITHIN_PACKAGE = /^(?!\/)(?!.*(?:^|\/)\.{1,2}(?:\/|$))(?!.*\/\/)(?!.*\/$)[^\\:\0\r\n]+$/u;

const digestOf = (bytes) => createHash('sha256').update(bytes).digest('hex');
const inCoremailSubtree = (relative) => relative.toLowerCase().startsWith(COREMAIL_PAYLOAD_PREFIX);

/**
 * What the package's secrets manifest names: the paths of the encrypted secret
 * files under `secrets/`, in the manifest's order, and the IAM client secret's
 * own entry among them. Names alone. Null when the root carries no manifest or
 * one that cannot be read; which of the two it is, and whether what it names is
 * well formed, is for `inspectEmployeePackage` to say.
 */
function parseSecretsDelivery(manifest) {
  if (manifest?.schema !== SECRETS_DELIVERY_SCHEMA || !Array.isArray(manifest.secrets)) return null;
  const files = [];
  let iam = null;
  for (const entry of manifest.secrets) {
    if (typeof entry?.file !== 'string' || !SECRET_FILE_NAME.test(entry.file) || files.includes(entry.file)) continue;
    files.push(entry.file);
    // The first entry of the IAM package is the client secret's; the installer refuses a second.
    if (iam === null && entry.plugin === IAM_SECRET_PLUGIN && typeof entry.ref === 'string') iam = { file: entry.file, ref: entry.ref };
  }
  return { files, iam };
}

function secretsDeliveryOf(root) {
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(join(root, SECRETS_DIRECTORY, SECRETS_DELIVERY_FILE), 'utf8'));
  } catch {
    return null;
  }
  return parseSecretsDelivery(manifest);
}

/** Asynchronous counterpart of `secretsDeliveryOf()`: the manifest is small, but read off the main thread. */
async function secretsDeliveryOfAsync(root) {
  let manifest;
  try {
    manifest = JSON.parse(await readFile(join(root, SECRETS_DIRECTORY, SECRETS_DELIVERY_FILE), 'utf8'));
  } catch {
    return null;
  }
  return parseSecretsDelivery(manifest);
}

/** True when nothing, not even a link, sits at `path`. */
function absent(path) {
  try {
    lstatSync(path);
    return false;
  } catch {
    return true;
  }
}

/**
 * Whether `relative` names a regular file reached without following a link.
 * Every component inside the package is checked: a listed path that is, or
 * passes through, a symbolic link would be read, verified and then used from
 * wherever the link points, outside the package.
 *
 * This holds at the time of the check. The file is read afterwards by path,
 * so someone writing into the package directory during the check could still
 * swap a component. That is not a boundary this check closes: whoever can
 * write there can rewrite the package whole (design §6).
 */
function regularFileWithin(root, relative) {
  let info;
  let current = root;
  for (const segment of relative.split('/')) {
    current = join(current, segment);
    try {
      info = lstatSync(current);
    } catch {
      return false;
    }
    if (info.isSymbolicLink()) return false;
  }
  return info.isFile();
}

/** Asynchronous counterpart of `absent()`: a link, a file or a directory is all present. */
async function absentAsync(path) {
  try {
    await lstat(path);
    return false;
  } catch {
    return true;
  }
}

/**
 * Asynchronous counterpart of `regularFileWithin()` with the same rule: every
 * component is checked with `lstat`, and a symbolic link anywhere in the path
 * refuses the file. The file is streamed afterwards, so the same caveat
 * applies: someone who can write the package can swap it during the check.
 */
async function regularFileWithinAsync(root, relative) {
  let info;
  let current = root;
  for (const segment of relative.split('/')) {
    current = join(current, segment);
    try {
      info = await lstat(current);
    } catch {
      return false;
    }
    if (info.isSymbolicLink()) return false;
  }
  return info.isFile();
}

/** The SHA-256 of a file, read in chunks so a multi-MB archive is never held whole in memory. */
async function digestFileAsync(filePath) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filePath)) hash.update(chunk);
  return hash.digest('hex');
}

function cliBinaries(manifest) {
  const { cli } = manifest;
  if (
    cli?.protocol !== 1
    || !SHA256.test(cli.entrySha256 ?? '')
    || !Array.isArray(cli.binaries)
    || (cli.binaries.length !== 1 && cli.binaries.length !== CLI_TARGETS.size)
  ) return null;
  const targets = new Set();
  for (const binary of cli.binaries) {
    const target = binary?.target;
    if (!CLI_TARGETS.has(target) || targets.has(target)) return null;
    const file = `installer/cli/${target}/heluo-forge${target === 'win32-x64' ? '.exe' : ''}`;
    if (binary.file !== file || !SHA256.test(binary.sha256 ?? '')) return null;
    targets.add(target);
  }
  return cli.binaries;
}

/** Read the manifest feature bit to avoid inspecting a legacy package on each launch. */
export function employeePackageHasCli(directory) {
  try {
    const manifest = JSON.parse(readFileSync(join(directory, MANIFEST_FILE), 'utf8'));
    return manifest !== null && Object.hasOwn(manifest, 'cli');
  } catch {
    return false;
  }
}

async function readEntry(path, signal) {
  signal?.throwIfAborted();
  const entry = await lstat(path, { bigint: true });
  signal?.throwIfAborted();
  return entry;
}

const sameIdentity = (a, b) => a.dev === b.dev && a.ino === b.ino;

async function readVerifiedFile(root, relative, signal, read) {
  const segments = relative.split('/');
  const name = segments.pop();
  const ancestors = [root];
  let directory = root.path;
  for (const segment of segments) {
    directory = join(directory, segment);
    const entry = await readEntry(directory, signal);
    if (!entry.isDirectory()) throw new Error('invalid package directory');
    ancestors.push({ path: directory, entry });
  }
  const path = join(directory, name);
  const entry = await readEntry(path, signal);
  if (!entry.isFile()) throw new Error('invalid package file');
  signal?.throwIfAborted();
  const handle = await open(path, VERIFIED_READ_FLAGS);
  try {
    const opened = await handle.stat({ bigint: true });
    signal?.throwIfAborted();
    if (!opened.isFile() || !sameIdentity(opened, entry)) {
      throw new Error('replaced package file');
    }
    // Path lookups are separate. Recheck observed identities before reading the handle.
    for (const ancestor of ancestors) {
      const current = await readEntry(ancestor.path, signal);
      if (!current.isDirectory() || !sameIdentity(current, ancestor.entry)) {
        throw new Error('replaced package directory');
      }
    }
    const current = await readEntry(path, signal);
    if (!current.isFile() || !sameIdentity(current, opened)) {
      throw new Error('replaced package file');
    }
    signal?.throwIfAborted();
    return await read(handle);
  } finally {
    await handle.close();
  }
}

/** An unreadable or malformed checksum list cannot establish package integrity. */
async function readPackageSums(root, signal) {
  try {
    const content = await readVerifiedFile(root, SUMS_FILE, signal, (handle) =>
      handle.readFile({ encoding: 'utf8', signal }));
    const problems = [];
    const listed = parseSumsFile(content, problems);
    return problems.length === 0 ? listed : null;
  } catch (error) {
    signal?.throwIfAborted();
    if (FILE_ACCESS_FAILURES.has(error?.code)) throw error;
    return null;
  }
}

async function coremailDirectoryExists(root, signal) {
  const components = join(root, 'components');
  try {
    for (const path of [components, join(components, 'coremail')]) {
      if (!(await readEntry(path, signal)).isDirectory()) throw new Error('invalid component directory');
    }
    return true;
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
    return false;
  }
}

async function componentDigest(root, relative, signal) {
  return readVerifiedFile(root, relative, signal, async (handle) => {
    const hash = createHash('sha256');
    for await (const chunk of handle.createReadStream({ autoClose: false, signal })) hash.update(chunk);
    return hash.digest('hex');
  });
}

/** Verify the installer and component bytes before preparation. Cancellation returns null. */
export async function verifyCoremailPayload(directory, { signal } = {}) {
  const failure = (reason) => ({ status: 'failed', reason });
  try {
    const path = resolve(directory);
    const root = { path, entry: await readEntry(path, signal) };
    if (!root.entry.isDirectory()) return failure('COMPONENT_LAYOUT_INVALID');
    const listed = await readPackageSums(root, signal);
    signal?.throwIfAborted();
    if (listed === null) return failure('COMPONENT_CHECKSUM_INVALID');

    const members = [...listed].filter(([relative]) => inCoremailSubtree(relative));
    const exists = await coremailDirectoryExists(root.path, signal);
    signal?.throwIfAborted();
    if (!exists) return members.length === 0 ? { status: 'absent' } : failure('COMPONENT_LAYOUT_INVALID');
    if (members.some(([relative]) => !relative.startsWith(COREMAIL_PAYLOAD_PREFIX))) return failure('COMPONENT_LAYOUT_INVALID');
    const installerDigest = listed.get(INSTALLER_PATH);
    if (installerDigest === undefined || !listed.has(COREMAIL_MANIFEST)) {
      return failure('COMPONENT_CHECKSUM_INVALID');
    }

    for (const [relative, expected] of [[INSTALLER_PATH, installerDigest], ...members]) {
      const digest = await componentDigest(root, relative, signal);
      signal?.throwIfAborted();
      if (digest !== expected) return failure('COMPONENT_DIGEST_MISMATCH');
    }
    return { status: 'passed' };
  } catch (error) {
    if (signal?.aborted) return null;
    return failure(FILE_ACCESS_FAILURES.has(error?.code) ? 'COMPONENT_READ_FAILED' : 'COMPONENT_LAYOUT_INVALID');
  }
}

/**
 * Validate the employee package and prove it is intact: the manifest names the
 * enterprise plugin, the digest list covers every file the shell will rely on,
 * and every listed file is a regular file of the package with its digest. Any
 * doubt is reported. Desktop startup may proceed with Xiaoyuan unavailable
 * when its own archive is the only failed asset.
 *
 * Verification scope: full verification checks the path, file type and digest
 * of each listed asset. Deferred verification covers core assets and the
 * structure of the entire digest list. The Coremail preparation step owns the
 * checks for deferred assets before using them.
 *
 * Trust model: the digests establish byte equality for the assets verified in
 * this call. The manifest and the digest list carry no signature, so whoever can
 * rewrite the package can rewrite both; the shell's own code sits in the same
 * install directory and relies on the same protection. Integrity here is
 * guarded by the distribution channel and the install location, not by this
 * check (design §6).
 *
 * @returns {{ok: true, manifest: object, manifestDigest: string, installerPath: string,
 *   pluginDirectory: string, xiaoyuan: {tarballPath: string, version: string, sha256: string} | {invalid: true} | null,
 *   extensions: string[], secretFiles?: string[]} | {ok: false, problems: string[]}}
 */
const REQUIRED_PACKAGE_FILES = [MANIFEST_FILE, SUMS_FILE, INSTALLER_PATH, RELEASE_SIDECAR];

/** The manifest alone: its shape, the plugins it names, and the optional Xiaoyuan archive. */
function parseEmployeeManifest(manifestBytes) {
  let manifest;
  try {
    manifest = JSON.parse(manifestBytes);
  } catch {
    return { ok: false, problems: [`${MANIFEST_FILE} is not valid JSON`] };
  }
  if (manifest?.schema !== EMPLOYEE_PACKAGE_SCHEMA) return { ok: false, problems: [`${MANIFEST_FILE} is not an employee package manifest`] };
  const packages = Array.isArray(manifest.packages) ? manifest.packages : [];
  if (packages.filter((pkg) => pkg?.role === 'enterprise').length !== 1) {
    return { ok: false, problems: [`${MANIFEST_FILE} names no enterprise plugin`] };
  }
  const engineering = packages.find((pkg) => pkg?.role === 'engineering');
  if (engineering !== undefined && (typeof engineering.file !== 'string' || !SHA256.test(engineering.sha256 ?? ''))) {
    return { ok: false, problems: [`${MANIFEST_FILE} names an invalid engineering plugin`] };
  }
  const paths = new Set();
  const names = new Set();
  for (const pkg of packages) {
    const name = pkg?.name ?? LEGACY_PACKAGE_NAMES.get(pkg?.role);
    if (typeof pkg?.file !== 'string' || !WITHIN_PACKAGE.test(pkg.file) || !pkg.file.endsWith('.tgz')
      || typeof name !== 'string' || !/^@heluo\/forge-[a-z][a-z0-9-]*$/u.test(name)
      || !SHA256.test(pkg.sha256 ?? '') || paths.has(pkg.file) || names.has(name)) {
      return { ok: false, problems: [`${MANIFEST_FILE} has an invalid plugin entry`] };
    }
    if (inCoremailSubtree(pkg.file)) {
      const plugin = pkg.role === 'enterprise' ? 'the enterprise plugin' : 'a plugin';
      return { ok: false, problems: [`${MANIFEST_FILE} places ${plugin} in the reserved Coremail subtree`] };
    }
    paths.add(pkg.file);
    names.add(name);
  }
  const xiaoyuan = packages.find(({ role, name, file }) =>
    role === 'xiaoyuan' && name === XIAOYUAN_PACKAGE && /^xiaoyuan-plugin\/[^/]+\.tgz$/u.test(file));
  return { ok: true, manifest, packages, engineering, xiaoyuan };
}

/** The digest list, rejecting malformed lines, paths outside the package and repeats. */
function parseSumsFile(sumsText, problems) {
  const listed = new Map();
  for (const line of sumsText.split('\n')) {
    if (line.trim() === '') continue;
    const match = SUM_LINE.exec(line);
    if (match === null) {
      problems.push(`${SUMS_FILE} has a malformed line`);
      continue;
    }
    if (!WITHIN_PACKAGE.test(match[2]) || isAbsolute(match[2])) {
      problems.push(`${SUMS_FILE} names a path outside the package`);
      continue;
    }
    if (listed.has(match[2])) problems.push(`${match[2]} is listed twice in ${SUMS_FILE}`);
    listed.set(match[2], match[1]);
  }
  return listed;
}

/** The launcher's files must be covered by the digest list and match the manifest's own digests. */
function collectCliCoverage(manifest, requiredCovered, listed, problems) {
  if (!Object.hasOwn(manifest, 'cli')) return { ok: true };
  const binaries = cliBinaries(manifest);
  if (binaries === null) return { ok: false, problems: [`${MANIFEST_FILE} has invalid CLI launcher metadata`] };
  requiredCovered.push(CLI_HELPER_PATH, ...binaries.map(({ file }) => file));
  for (const binary of binaries) {
    if (listed.has(binary.file) && listed.get(binary.file) !== binary.sha256) {
      problems.push(`${binary.file} does not match its manifest digest`);
    }
  }
  return { ok: true };
}

/** The digest list cannot list itself; everything else the shell relies on must be in it. */
function checkCoverage(requiredCovered, packages, optionalFile, listed, problems) {
  for (const relative of requiredCovered) {
    if (relative !== SUMS_FILE && !listed.has(relative)) problems.push(`${relative} is not covered by ${SUMS_FILE}`);
  }
  for (const pkg of packages) {
    if (pkg.file !== optionalFile && listed.get(pkg.file) !== pkg.sha256) problems.push(`${pkg.file} is not covered by ${SUMS_FILE} with its manifest digest`);
  }
}

function buildInspectedPackage(root, { manifest, manifestBytes, packages, engineering, listed, xiaoyuanAsset, secretFiles }) {
  // What identifies the secret delivery of this package: the digests the digest
  // list gives its files. A package built before the manifest carries the IAM
  // client secret beside the tarball; a current one carries the manifest and
  // the files it names. `secretEmbedded` is the current flag, `clientSecretEmbedded`
  // the one a package built before it states alone.
  const legacyDelivery = [CLIENT_SECRET_PATH, CLIENT_SECRET_BINDING_PATH].filter((file) => listed.has(file));
  const deliveryFiles = secretFiles.size === 0 ? legacyDelivery : [SECRETS_MANIFEST_PATH, ...secretFiles];
  const secretDeliveryDigest = (manifest.secretEmbedded ?? manifest.clientSecretEmbedded) === true && deliveryFiles.length > 0
    ? digestOf(deliveryFiles.map((file) => listed.get(file)).join('\n'))
    : null;
  return {
    ok: true,
    manifest,
    manifestDigest: digestOf(manifestBytes),
    secretDeliveryDigest,
    // The encrypted secret files still named by the package, whether or not each is still there.
    ...(secretFiles.size === 0 ? {} : { secretFiles: [...secretFiles] }),
    installerPath: join(root, INSTALLER_PATH),
    ...(listed.has(CLI_HELPER_PATH) ? { cliRegistrationPath: join(root, CLI_HELPER_PATH) } : {}),
    pluginDirectory: join(root, 'enterprise-plugin'),
    engineeringDirectory: engineering === undefined ? null : join(root, 'engineering-plugin'),
    xiaoyuan: xiaoyuanAsset,
    extensions: packages
      .filter(({ role, name }) => !['enterprise', 'engineering'].includes(role) && name !== XIAOYUAN_PACKAGE)
      .map(({ file }) => join(root, file)),
  };
}

export function inspectEmployeePackage(directory, { allowUnavailableXiaoyuan = false, deferCoremail = false } = {}) {
  const root = resolve(directory);
  const problems = [];
  for (const relative of REQUIRED_PACKAGE_FILES) {
    if (!regularFileWithin(root, relative)) problems.push(`${relative} is missing or not a regular file of the package`);
  }
  if (problems.length > 0) return { ok: false, problems };

  let manifestBytes;
  try {
    manifestBytes = readFileSync(join(root, MANIFEST_FILE));
  } catch {
    return { ok: false, problems: [`${MANIFEST_FILE} is not valid JSON`] };
  }
  const parsed = parseEmployeeManifest(manifestBytes);
  if (!parsed.ok) return parsed;
  const { manifest, packages, engineering, xiaoyuan } = parsed;

  const optionalFile = allowUnavailableXiaoyuan ? xiaoyuan?.file : undefined;
  const listed = parseSumsFile(readFileSync(join(root, SUMS_FILE), 'utf8'), problems);
  const requiredCovered = [...REQUIRED_PACKAGE_FILES];
  const cliCheck = collectCliCoverage(manifest, requiredCovered, listed, problems);
  if (!cliCheck.ok) return cliCheck;
  if (engineering !== undefined) {
    requiredCovered.push(ENGINEERING_MANIFEST, engineering.file);
    if (!regularFileWithin(root, ENGINEERING_MANIFEST)) {
      problems.push(`${ENGINEERING_MANIFEST} is missing or not a regular file of the package`);
    }
    if (listed.has(engineering.file) && listed.get(engineering.file) !== engineering.sha256) {
      problems.push(`${engineering.file} does not match its manifest digest`);
    }
  }
  // The unified configuration file is optional for the shell: a package of a
  // version without it leaves the shell unconfigured. When it is there, it is
  // covered like every other file the shell relies on.
  if (!absent(join(root, ENTERPRISE_CONFIG_FILE))) {
    requiredCovered.push(ENTERPRISE_CONFIG_FILE);
    if (!regularFileWithin(root, ENTERPRISE_CONFIG_FILE)) {
      problems.push(`${ENTERPRISE_CONFIG_FILE} is not a regular file of the package`);
    }
  }
  for (const relative of requiredCovered) {
    if (relative !== SUMS_FILE && !listed.has(relative)) problems.push(`${relative} is not covered by ${SUMS_FILE}`);
  }
  for (const pkg of packages) {
    if (pkg.file !== optionalFile && listed.get(pkg.file) !== pkg.sha256) problems.push(`${pkg.file} is not covered by ${SUMS_FILE} with its manifest digest`);
  }
  // The secrets manifest names the package's encrypted secret files. The
  // installer removes each one once its secret is in the store, so a named
  // file may be gone. Nothing else under `secrets/` may be missing, and no
  // file may be there that the manifest does not name.
  const secretFiles = new Set();
  const secretsDirectory = join(root, SECRETS_DIRECTORY);
  if (!absent(secretsDirectory)) {
    if (!regularFileWithin(root, SECRETS_MANIFEST_PATH)) {
      problems.push(`${SECRETS_MANIFEST_PATH} is missing or not a regular file of the package`);
    } else if (!listed.has(SECRETS_MANIFEST_PATH)) {
      problems.push(`${SECRETS_MANIFEST_PATH} is not covered by ${SUMS_FILE}`);
    } else {
      const delivery = secretsDeliveryOf(root);
      if (delivery === null || delivery.files.length === 0) problems.push(`${SECRETS_MANIFEST_PATH} is not a secrets manifest`);
      for (const file of delivery?.files ?? []) {
        secretFiles.add(`${SECRETS_DIRECTORY}/${file}`);
        if (!listed.has(`${SECRETS_DIRECTORY}/${file}`)) problems.push(`${SECRETS_DIRECTORY}/${file} is not covered by ${SUMS_FILE}`);
      }
    }
    let present;
    try {
      present = readdirSync(secretsDirectory);
    } catch {
      present = [];
    }
    for (const name of present) {
      if (name !== SECRETS_DELIVERY_FILE && !secretFiles.has(`${SECRETS_DIRECTORY}/${name}`)) {
        problems.push(`${SECRETS_DIRECTORY}/${name} is not named by ${SECRETS_MANIFEST_PATH}`);
      }
    }
  }
  for (const [relative, digest] of listed) {
    if (relative === optionalFile) continue;
    // Core startup defers path and digest checks for this subtree. The F3
    // preparation work in issue #565 owns checking path and file type before
    // reading, then verifying the digest before handing files to the runtime.
    if (deferCoremail && inCoremailSubtree(relative)) continue;
    if (!regularFileWithin(root, relative)) {
      // A client secret is gone once the installer has stored it. Anything
      // else must be a regular file of the package: missing is not accepted,
      // and neither is a link that leads out of it.
      if ((relative === CLIENT_SECRET_PATH || secretFiles.has(relative)) && absent(join(root, relative))) continue;
      problems.push(`${relative} is missing, or reached through a symbolic link`);
    } else if (digestOf(readFileSync(join(root, relative))) !== digest) problems.push(`${relative} does not match its digest`);
  }
  if (problems.length > 0) return { ok: false, problems };
  let xiaoyuanAsset = null;
  if (xiaoyuan !== undefined) {
    const tarballPath = join(root, xiaoyuan.file);
    xiaoyuanAsset = { tarballPath, version: xiaoyuan.version, sha256: xiaoyuan.sha256 };
    if (optionalFile !== undefined) {
      try {
        if (listed.get(optionalFile) !== xiaoyuan.sha256 || !regularFileWithin(root, optionalFile)
          || digestOf(readFileSync(tarballPath)) !== xiaoyuan.sha256) xiaoyuanAsset = { invalid: true };
      } catch (error) {
        if (typeof error?.code !== 'string') throw error;
        xiaoyuanAsset = { invalid: true };
      }
    }
  }
  return buildInspectedPackage(root, { manifest, manifestBytes, packages, engineering, listed, xiaoyuanAsset, secretFiles });
}

/**
 * Asynchronous counterpart of `inspectEmployeePackage()`: the same verdict and
 * `ASSETS_INVALID` problems, but the digest list is checked with streams and a
 * bounded number of concurrent reads so the main process keeps rendering.
 */
export async function inspectEmployeePackageAsync(directory, { allowUnavailableXiaoyuan = false, deferCoremail = false, concurrency = 4 } = {}) {
  const root = resolve(directory);
  const problems = [];
  const requiredOk = await Promise.all(REQUIRED_PACKAGE_FILES.map((relative) => regularFileWithinAsync(root, relative)));
  for (let index = 0; index < REQUIRED_PACKAGE_FILES.length; index += 1) {
    if (!requiredOk[index]) problems.push(`${REQUIRED_PACKAGE_FILES[index]} is missing or not a regular file of the package`);
  }
  if (problems.length > 0) return { ok: false, problems };

  let manifestBytes;
  try {
    manifestBytes = await readFile(join(root, MANIFEST_FILE));
  } catch {
    return { ok: false, problems: [`${MANIFEST_FILE} is not valid JSON`] };
  }
  const parsed = parseEmployeeManifest(manifestBytes);
  if (!parsed.ok) return parsed;
  const { manifest, packages, engineering, xiaoyuan } = parsed;

  const optionalFile = allowUnavailableXiaoyuan ? xiaoyuan?.file : undefined;
  const listed = parseSumsFile(await readFile(join(root, SUMS_FILE), 'utf8'), problems);
  const requiredCovered = [...REQUIRED_PACKAGE_FILES];
  const cliCheck = collectCliCoverage(manifest, requiredCovered, listed, problems);
  if (!cliCheck.ok) return cliCheck;
  if (engineering !== undefined) {
    requiredCovered.push(ENGINEERING_MANIFEST, engineering.file);
    if (!(await regularFileWithinAsync(root, ENGINEERING_MANIFEST))) {
      problems.push(`${ENGINEERING_MANIFEST} is missing or not a regular file of the package`);
    }
    if (listed.has(engineering.file) && listed.get(engineering.file) !== engineering.sha256) {
      problems.push(`${engineering.file} does not match its manifest digest`);
    }
  }
  // The unified configuration file is optional for the shell: a package of a
  // version without it leaves the shell unconfigured. When it is there, it is
  // covered like every other file the shell relies on.
  if (!(await absentAsync(join(root, ENTERPRISE_CONFIG_FILE)))) {
    requiredCovered.push(ENTERPRISE_CONFIG_FILE);
    if (!(await regularFileWithinAsync(root, ENTERPRISE_CONFIG_FILE))) {
      problems.push(`${ENTERPRISE_CONFIG_FILE} is not a regular file of the package`);
    }
  }
  checkCoverage(requiredCovered, packages, optionalFile, listed, problems);

  // The secrets manifest names the package's encrypted secret files. The
  // installer removes each one once its secret is in the store, so a named
  // file may be gone. Nothing else under `secrets/` may be missing, and no
  // file may be there that the manifest does not name.
  const secretFiles = new Set();
  const secretsDirectory = join(root, SECRETS_DIRECTORY);
  if (!(await absentAsync(secretsDirectory))) {
    if (!(await regularFileWithinAsync(root, SECRETS_MANIFEST_PATH))) {
      problems.push(`${SECRETS_MANIFEST_PATH} is missing or not a regular file of the package`);
    } else if (!listed.has(SECRETS_MANIFEST_PATH)) {
      problems.push(`${SECRETS_MANIFEST_PATH} is not covered by ${SUMS_FILE}`);
    } else {
      const delivery = await secretsDeliveryOfAsync(root);
      if (delivery === null || delivery.files.length === 0) problems.push(`${SECRETS_MANIFEST_PATH} is not a secrets manifest`);
      for (const file of delivery?.files ?? []) {
        secretFiles.add(`${SECRETS_DIRECTORY}/${file}`);
        if (!listed.has(`${SECRETS_DIRECTORY}/${file}`)) problems.push(`${SECRETS_DIRECTORY}/${file} is not covered by ${SUMS_FILE}`);
      }
    }
    let present;
    try {
      present = await readdir(secretsDirectory);
    } catch {
      present = [];
    }
    for (const name of present) {
      if (name !== SECRETS_DELIVERY_FILE && !secretFiles.has(`${SECRETS_DIRECTORY}/${name}`)) {
        problems.push(`${SECRETS_DIRECTORY}/${name} is not named by ${SECRETS_MANIFEST_PATH}`);
      }
    }
  }

  // The digest list is checked in its own order with a bounded worker pool; the
  // first problem of each entry is kept so the verdict matches the synchronous
  // check exactly.
  const entries = [...listed.entries()];
  const entryProblems = new Array(entries.length).fill(null);
  const limit = Number.isInteger(concurrency) && concurrency > 0 ? concurrency : 4;
  let cursor = 0;
  const worker = async () => {
    while (cursor < entries.length) {
      const index = cursor;
      cursor += 1;
      const [relative, digest] = entries[index];
      if (relative === optionalFile) continue;
      // Core startup defers path and digest checks for this subtree; the F3
      // preparation work in issue #565 owns them before handing files to the runtime.
      if (deferCoremail && inCoremailSubtree(relative)) continue;
      if (!(await regularFileWithinAsync(root, relative))) {
        if ((relative === CLIENT_SECRET_PATH || secretFiles.has(relative)) && (await absentAsync(join(root, relative)))) continue;
        entryProblems[index] = `${relative} is missing, or reached through a symbolic link`;
      } else if ((await digestFileAsync(join(root, relative))) !== digest) {
        entryProblems[index] = `${relative} does not match its digest`;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, entries.length) }, worker));
  for (const problem of entryProblems) {
    if (problem !== null) problems.push(problem);
  }
  if (problems.length > 0) return { ok: false, problems };
  let xiaoyuanAsset = null;
  if (xiaoyuan !== undefined) {
    const tarballPath = join(root, xiaoyuan.file);
    xiaoyuanAsset = { tarballPath, version: xiaoyuan.version, sha256: xiaoyuan.sha256 };
    if (optionalFile !== undefined) {
      try {
        if (listed.get(optionalFile) !== xiaoyuan.sha256 || !(await regularFileWithinAsync(root, optionalFile))
          || (await digestFileAsync(tarballPath)) !== xiaoyuan.sha256) xiaoyuanAsset = { invalid: true };
      } catch (error) {
        if (typeof error?.code !== 'string') throw error;
        xiaoyuanAsset = { invalid: true };
      }
    }
  }
  return buildInspectedPackage(root, { manifest, manifestBytes, packages, engineering, listed, xiaoyuanAsset, secretFiles });
}

/**
 * Read the desktop IAM policy (`config.desktop.iam`) from the packaged enterprise
 * configuration file. Returns `{ allowedHttpOrigin: null }` when the file, the
 * section or the value is absent or invalid, so an unconfigured or malformed
 * policy never widens the HTTPS-only boundary.
 */
export function readDesktopIamPolicy(directory) {
  const raw = desktopSection(readEnterpriseConfig(directory), 'iam');
  if (raw === undefined || typeof raw.allowedHttpOrigin !== 'string') {
    return { allowedHttpOrigin: null };
  }
  try {
    const trimmed = raw.allowedHttpOrigin.trim();
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' || parsed.username !== '' || parsed.password !== ''
        || parsed.pathname !== '/' || parsed.search !== '' || parsed.hash !== ''
        || parsed.origin !== trimmed) {
      return { allowedHttpOrigin: null };
    }
    return { allowedHttpOrigin: parsed.origin };
  } catch {
    return { allowedHttpOrigin: null };
  }
}

/**
 * Read the sign-in toolbar's name (`config.desktop.presentation`) from the
 * packaged enterprise configuration file. Returns `{ iamDisplayName: null }` when
 * the file, the section or the value is absent or invalid, so the shell falls
 * back to the product default rather than showing a name it cannot trust.
 */
export function readDesktopPresentation(directory) {
  const raw = desktopSection(readEnterpriseConfig(directory), 'presentation');
  if (raw === undefined || typeof raw.iamDisplayName !== 'string') {
    return { iamDisplayName: null };
  }
  const iamDisplayName = raw.iamDisplayName.trim();
  if (iamDisplayName === '' || iamDisplayName.length > DISPLAY_NAME_MAX_LENGTH) return { iamDisplayName: null };
  if (DISPLAY_NAME_CONTROL_CHARS.test(iamDisplayName)) return { iamDisplayName: null };
  return { iamDisplayName };
}

/** A package name as npm writes it: an optional scope, and neither part starting with a dot, a dash or an underscore. */
const PACKAGE_NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/u;
const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
/** Enough for every plugin an employee package names, and too many for a hand-edited file to hide in. */
const MAX_TRUSTED_OPEN_PLUGINS = 64;
const MAX_TRUSTED_OPEN_ADDRESSES = 16;
/**
 * A host as a registration may name it: lower-case labels, or a bracketed IPv6 literal.
 * The URL parser accepts more than that in a host (`https://*.corp.example` is one
 * it keeps), and an origin with a wildcard in it is not an origin.
 */
const WEB_HOSTNAME = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$|^\[(?:[0-9a-f]{0,4}:)+[0-9a-f]{0,4}\]$/u;

/** An http(s) origin exactly as written: no path, query, fragment or credentials. */
function webOriginOf(value, protocols) {
  if (typeof value !== 'string') return null;
  try {
    const parsed = new URL(value);
    if (!protocols.includes(parsed.protocol) || parsed.username !== '' || parsed.password !== ''
      || !WEB_HOSTNAME.test(parsed.hostname)
      || parsed.pathname !== '/' || parsed.search !== '' || parsed.hash !== '' || parsed.origin !== value) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

/**
 * A plugin's own callback as it is registered: the loopback literal, an explicit
 * port and a path, written exactly as the address serialises. The query is left
 * to the protocol (the one-time code and the state) and is not part of the match.
 */
function loopbackCallbackOf(value) {
  if (typeof value !== 'string') return null;
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' || !isLoopbackLiteral(parsed) || parsed.port === '' || parsed.pathname === '/'
    || parsed.search !== '' || parsed.hash !== '' || parsed.username !== '' || parsed.password !== ''
    || parsed.href !== value) return null;
  return parsed.href;
}

/**
 * The trusted open registration of `config.desktop.iam`: which partner origins
 * and which own callbacks each plugin may open in the sign-in session. Both
 * sections are read as one registration: any plugin name, address or shape that
 * is not right leaves the whole of it unconfigured, so a window never opens on
 * half a policy. A plugin with callbacks but no origin is not a flow, so it is
 * not a registration either.
 */
export function trustedOpenRegistrationOf(raw) {
  const { trustedOpenOrigins, trustedOpenCallbacks } = raw ?? {};
  if (trustedOpenOrigins === undefined && trustedOpenCallbacks === undefined) return null;
  const registration = Object.create(null);
  const read = (section, field) => {
    if (section === undefined) return true;
    if (!isPlainObject(section) || Object.keys(section).length > MAX_TRUSTED_OPEN_PLUGINS) return false;
    for (const [pluginId, list] of Object.entries(section)) {
      if (!PACKAGE_NAME.test(pluginId) || !Array.isArray(list) || list.length === 0 || list.length > MAX_TRUSTED_OPEN_ADDRESSES) return false;
      const entry = registration[pluginId] ??= { origins: [], callbacks: [] };
      for (const item of list) {
        const value = field === 'origins' ? webOriginOf(item, ['http:', 'https:']) : loopbackCallbackOf(item);
        if (value === null || entry[field].includes(value)) return false;
        entry[field].push(value);
      }
    }
    return true;
  };
  if (!read(trustedOpenOrigins, 'origins') || !read(trustedOpenCallbacks, 'callbacks')) return null;
  if (Object.values(registration).some(({ origins }) => origins.length === 0)) return null;
  return Object.freeze(Object.fromEntries(Object.entries(registration).map(([pluginId, { origins, callbacks }]) =>
    [pluginId, Object.freeze({ origins: Object.freeze(origins), callbacks: Object.freeze(callbacks) })])));
}

/**
 * Read the trusted open policy (`config.desktop.iam`) from the packaged enterprise
 * configuration file: `sessionReuse`, whether the sign-in session is kept for the
 * process, and `trustedOpen`, the registration above, or null when there is none.
 * Each is judged on its own, and neither widens anything: the session is kept only
 * on the literal `true`, and the HTTP policy beside them is read by its own reader.
 */
export function readTrustedOpenPolicy(directory) {
  const raw = desktopSection(readEnterpriseConfig(directory), 'iam');
  return { sessionReuse: raw?.sessionReuse === true, trustedOpen: trustedOpenRegistrationOf(raw) };
}

/**
 * The digest of the package manifest, or null when there is no manifest. Read
 * alone, it identifies a previously verified package for the first-run marker.
 * Loading the installer for a CLI repair still requires a fresh asset check.
 */
export function manifestDigestOf(directory) {
  try {
    return digestOf(readFileSync(join(resolve(directory), MANIFEST_FILE)));
  } catch {
    return null;
  }
}

/** Asynchronous counterpart of `manifestDigestOf()`. */
export async function manifestDigestOfAsync(directory) {
  try {
    return digestOf(await readFile(join(resolve(directory), MANIFEST_FILE)));
  } catch {
    return null;
  }
}

/**
 * The package the shell works from: the first candidate that carries an
 * employee package manifest, with the digest of that manifest. Identification
 * only; it proves nothing about the rest of the package.
 *
 * One candidate, one identity. The digest returned here is the one the record
 * of the first run is compared with and written from, so a package that is
 * identified and then found broken is reported as such and never swapped for
 * a later candidate.
 */
export function identifyEmployeePackage({ candidates = [] } = {}) {
  for (const candidate of candidates) {
    if (typeof candidate !== 'string' || candidate === '') continue;
    const manifestDigest = manifestDigestOf(candidate);
    if (manifestDigest !== null) return { directory: resolve(candidate), manifestDigest };
  }
  return null;
}

/** Asynchronous counterpart of `identifyEmployeePackage()`. */
export async function identifyEmployeePackageAsync({ candidates = [] } = {}) {
  for (const candidate of candidates) {
    if (typeof candidate !== 'string' || candidate === '') continue;
    const manifestDigest = await manifestDigestOfAsync(candidate);
    if (manifestDigest !== null) return { directory: resolve(candidate), manifestDigest };
  }
  return null;
}

/**
 * The identified package, verified with the scope required by the caller.
 * A missing package gives `ASSETS_NOT_FOUND`. Failed verification gives `ASSETS_INVALID`.
 */
export function locateEnterpriseAssets({ candidates = [], platform = process.platform, deferCoremail = false } = {}) {
  const identified = identifyEmployeePackage({ candidates });
  if (identified === null) fail('ASSETS_NOT_FOUND', 'no employee package was found');
  const inspected = inspectEmployeePackage(identified.directory, { allowUnavailableXiaoyuan: XIAOYUAN_PLATFORMS.has(platform), deferCoremail });
  if (!inspected.ok) fail('ASSETS_INVALID', 'the employee package is not intact', { problems: inspected.problems });
  return { ...identified, ...inspected };
}

/** Asynchronous counterpart of `locateEnterpriseAssets()` with the same selection and refusal rules. */
export async function locateEnterpriseAssetsAsync({ candidates = [], platform = process.platform, deferCoremail = false, concurrency = 4 } = {}) {
  const identified = await identifyEmployeePackageAsync({ candidates });
  if (identified === null) fail('ASSETS_NOT_FOUND', 'no employee package was found');
  const inspected = await inspectEmployeePackageAsync(identified.directory, {
    allowUnavailableXiaoyuan: XIAOYUAN_PLATFORMS.has(platform),
    deferCoremail,
    concurrency,
  });
  if (!inspected.ok) fail('ASSETS_INVALID', 'the employee package is not intact', { problems: inspected.problems });
  return { ...identified, ...inspected };
}

/** The installed Linux package owns its embedded source across employee profiles. */
export function isManagedDebSecretSource(directory, {
  platform = process.platform, resourcesPath = process.resourcesPath, stat = lstatSync,
} = {}) {
  if (platform !== 'linux' || typeof resourcesPath !== 'string' || !isAbsolute(resourcesPath) || typeof directory !== 'string') return false;
  const source = resolve(directory);
  if (source !== join(resourcesPath, ASSETS_DIR, 'enterprise-plugin')) return false;
  // A secret file the package still carries: beside the tarball in a package
  // built before the secrets manifest, under `secrets/` in a current one. Once
  // every secret was consumed on a writable delivery there is none, and the
  // directory says nothing about a system package.
  const packageRoot = dirname(source);
  const candidates = [
    join(source, basename(CLIENT_SECRET_PATH)),
    ...(secretsDeliveryOf(packageRoot)?.files ?? []).map((file) => join(packageRoot, SECRETS_DIRECTORY, file)),
  ];
  const file = candidates.find((path) => stat(path, { throwIfNoEntry: false }) !== undefined);
  if (file === undefined) return false;
  try {
    const info = stat(file);
    if (!info.isFile() || info.uid !== 0 || (info.mode & 0o022) !== 0) return false;
    // Every ancestor must resist replacement by an unprivileged user.
    for (let path = source; path !== dirname(path); path = dirname(path)) {
      const entry = stat(path);
      if (!entry.isDirectory() || entry.uid !== 0 || (entry.mode & 0o022) !== 0) return false;
    }
    return true;
  } catch {
    return false;
  }
}

// A first-run marker is not a credential or proof of today's configuration.
// Re-read the selected profile through the verifier paired with the app; the
// employee installer is only used to initialize, never to decide later readiness.
export async function verifyProfileForWorkspace({ profileDir, verifyInstalled, profile, dsh, env, exec, runtimePatch }) {
  try {
    const root = JSON.parse(readFileSync(join(profileDir, 'node_modules', ...ENTRY_PACKAGE.split('/'), 'package.json'), 'utf8'));
    const profileManifest = JSON.parse(readFileSync(join(profileDir, 'package.json'), 'utf8'));
    const bundles = profileManifest.dsh?.profile?.bundles;
    if (root?.name !== ENTRY_PACKAGE || !Object.hasOwn(profileManifest.dependencies ?? {}, ENTRY_PACKAGE)
      || !Array.isArray(bundles) || bundles.filter((name) => name === ENTRY_PACKAGE).length !== 1) throw new Error();
    let receipt;
    try {
      receipt = JSON.parse(readFileSync(join(profileDir, INSTALL_RECORD), 'utf8'));
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
    const allowLegacy = !Object.hasOwn(root, 'forgeEnterprise') && receipt?.forgeEnterprise === undefined;
    const verified = await verifyInstalled({ profile, dsh, env, exec, allowLegacy, ...(allowLegacy ? {} : { runtimePatch }) });
    const inactiveStandalone = Array.isArray(verified?.inactiveStandalone)
      ? verified.inactiveStandalone.filter((name) => typeof name === 'string' && name.startsWith('@heluo/forge-'))
      : [];
    return {
      foundation: !allowLegacy,
      ...(verified?.credentialStoreUsesDefaults === true ? { credentialStoreUsesDefaults: true } : {}),
      ...(inactiveStandalone.length === 0 ? {} : { inactiveStandalone }),
    };
  } catch {
    // Do not send raw dump/config/error details into the desktop logs.
    fail('WORKSPACE_FOUNDATION_UNVERIFIED', 'the installed enterprise profile did not pass the pinned Foundation check; verify the selected packages, installation evidence, and effective configuration');
  }
}

/** Read the embedded dsh version from runtime-lock.json, or null when unavailable. */
export function readEmbeddedDshVersion(lockPath) {
  try {
    const lock = JSON.parse(readFileSync(lockPath, 'utf8'));
    const version = lock?.dsh?.version;
    return typeof version === 'string' && version.trim() !== '' ? version.trim() : null;
  } catch {
    return null;
  }
}

/** A replacement must not leave earlier setup evidence valid after it begins. */
export function invalidatePreviousFirstRunMarker(path, manifestDigest) {
  const marker = readFirstRunMarker(path);
  if (marker !== null && marker.manifestDigest !== manifestDigest) {
    try { rmSync(path, { force: true }); }
    catch { fail('FIRST_RUN_MARKER', 'the previous first-run record could not be cleared before replacement'); }
  }
}

/** The record of a completed first run, or null when there is none that can be trusted. */
export function readFirstRunMarker(path) {
  try {
    const marker = JSON.parse(readFileSync(path, 'utf8'));
    const knownSchema = marker?.schema === MARKER_SCHEMA || marker?.schema === 'heluo-first-run/1';
    if (knownSchema && typeof marker.manifestDigest === 'string' && typeof marker.profile === 'string') return marker;
  } catch {
    // No marker, or not a file: the first run has not happened.
  }
  return null;
}

/**
 * Whether `profileDir` still holds the retired pre-Foundation enterprise base
 * (`@heluo/forge-enterprise` without `@heluo/forge-enterprise-bundle`) and should
 * be archived before initializing the current bundle.
 */
export function hasRetiredEnterpriseProfile(profileDir) {
  if (typeof profileDir !== 'string' || profileDir === '') return false;
  const manifestPath = join(profileDir, 'package.json');
  try {
    if (lstatSync(manifestPath, { throwIfNoEntry: false })?.isFile() !== true) return false;
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    const deps = manifest?.dependencies;
    const bundles = manifest?.dsh?.profile?.bundles;
    const hasRetired = (deps !== null && typeof deps === 'object' && Object.hasOwn(deps, RETIRED_ENTRY_PACKAGE))
      || (Array.isArray(bundles) && bundles.includes(RETIRED_ENTRY_PACKAGE));
    const hasCurrent = (deps !== null && typeof deps === 'object' && Object.hasOwn(deps, ENTRY_PACKAGE))
      || (Array.isArray(bundles) && bundles.includes(ENTRY_PACKAGE));
    return hasRetired && !hasCurrent;
  } catch {
    return false;
  }
}

/** Whether `profileDir` exists on disk and can be archived for a profile reset. */
export function profileExistsForReset(profileDir) {
  return typeof profileDir === 'string' && profileDir !== '' && existsSync(profileDir);
}

/**
 * Whether the profile must be initialized from scratch: never done, or last
 * done from a different package, for a different profile, or for a different
 * recorded embedded dsh runtime. Absent employee assets do not invalidate an
 * existing marker by themselves; the installed profile still has to pass the
 * paired verifier before workspace startup. A legacy marker without `dshVersion`
 * is kept as compatible until runtime actually reports incompatibility.
 */
export function firstRunNeeded({ markerPath, manifestDigest, profile, dshVersion = null, profileDir = null }) {
  if (typeof profileDir === 'string' && profileDir !== '' && !existsSync(profileDir)) return true;
  const marker = readFirstRunMarker(markerPath);
  if (marker === null || marker.profile !== profile || (manifestDigest !== null && marker.manifestDigest !== manifestDigest)) return true;
  if (
    typeof dshVersion === 'string'
    && dshVersion !== ''
    && typeof marker.dshVersion === 'string'
    && marker.dshVersion !== ''
    && marker.dshVersion !== dshVersion
  ) {
    return true;
  }
  return false;
}

/**
 * Delete a re-extracted copy of the secret delivery already consumed by this
 * profile. The record of the first run says which delivery was consumed; the
 * plugin's own CLI confirms the IAM client secret is still in the store it was
 * written to. The other secrets of the same delivery were stored by the same
 * run, right after that one, and go with it.
 */
export async function discardRestoredDeliverySecret({
  candidates, markerPath, profile, profileDir, credentialStoreUsesDefaults, scriptExec, signal,
  locateAssets = locateEnterpriseAssets,
}) {
  const marker = readFirstRunMarker(markerPath);
  if (marker?.profile !== profile || !SHA256.test(marker.secretDeliveryDigest ?? '')) return;
  const candidate = identifyEmployeePackage({ candidates });
  if (candidate?.manifestDigest !== marker.manifestDigest) return;
  const delivery = secretsDeliveryOf(candidate.directory);
  const path = delivery === null ? join(candidate.directory, CLIENT_SECRET_PATH)
    : delivery.iam === null ? null : join(candidate.directory, SECRETS_DIRECTORY, delivery.iam.file);
  if (path === null || absent(path)) return;
  const assets = await locateAssets({ candidates: [candidate.directory], deferCoremail: true });
  if (assets.manifestDigest !== marker.manifestDigest || assets.secretDeliveryDigest !== marker.secretDeliveryDigest) {
    fail('IAM_SECRET_DELIVERY_CHANGED', 'the re-extracted IAM delivery differs from the verified delivery already consumed by this profile');
  }
  if (isManagedDebSecretSource(assets.pluginDirectory)) return;
  if (credentialStoreUsesDefaults !== true || typeof profileDir !== 'string' || typeof scriptExec !== 'function'
    || !SHA256.test(marker.clientSecretScopeDigest ?? '')) return false;
  const clientSecretRef = delivery === null
    ? JSON.parse(readFileSync(join(assets.directory, CLIENT_SECRET_BINDING_PATH), 'utf8')).clientSecretRef
    : delivery.iam.ref;
  if (typeof clientSecretRef !== 'string') return false;
  const cli = join(profileDir, 'node_modules', ENTRY_PACKAGE, 'node_modules', '@heluo', 'forge-core-iam', 'bin', 'heluo-forge.mjs');
  // The verified Host row uses platform defaults. Keep the child on that
  // store, even when the desktop was launched from an overridden CLI setup.
  const proof = await scriptExec([cli, '--verify-delivery-client-secret', clientSecretRef, marker.clientSecretScopeDigest], {
    timeout: 5_000,
    env: { HELUO_FORGE_STORE_DIRECTORY: '', HELUO_FORGE_KEYCHAIN_SERVICE: 'heluo-forge', HELUO_FORGE_KEYCHAIN_ACCOUNT_PREFIX: 'iam' },
  });
  signal.throwIfAborted();
  if (proof?.code !== 0) return false;
  try {
    for (const file of delivery?.files ?? []) rmSync(join(assets.directory, SECRETS_DIRECTORY, file), { force: true });
    rmSync(path, { force: true });
    return true;
  } catch {
    fail('IAM_SECRET_DELIVERY_NOT_WRITABLE', 'the re-extracted IAM delivery file could not be removed');
  }
}

/** Write the record of a completed first run and read it back; null if it did not land. */
export function writeFirstRunMarker(path, { manifestDigest, profile, dshVersion = null, secretDeliveryDigest = null, clientSecretScopeDigest = null, toolchainReconcilePending = false }) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const payload = {
    schema: MARKER_SCHEMA,
    manifestDigest,
    profile,
    ...(SHA256.test(secretDeliveryDigest ?? '') && SHA256.test(clientSecretScopeDigest ?? '')
      ? { secretDeliveryDigest, clientSecretScopeDigest } : {}),
    ...(typeof dshVersion === 'string' && dshVersion !== '' ? { dshVersion } : {}),
    ...(toolchainReconcilePending === true ? { toolchainReconcilePending: true } : {}),
  };
  writeFileSync(path, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
  return readFirstRunMarker(path);
}

function managedBackupPattern(profileDir) {
  const name = basename(profileDir).replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  return new RegExp(`^${name}\\.bak-\\d{13,}$`, 'u');
}

function readBackupRecord(profileDir) {
  let contents;
  try {
    contents = readFileSync(`${profileDir}.backup.json`, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
  const record = JSON.parse(contents);
  if (record?.schema !== BACKUP_RECORD_SCHEMA || typeof record.startupConfirmed !== 'boolean'
    || typeof record.archive !== 'string' || !managedBackupPattern(profileDir).test(record.archive)) {
    fail('FIRST_RUN_MARKER', 'invalid desktop profile backup record');
  }
  return record;
}

function writeBackupRecord(profileDir, { archive, startupConfirmed }) {
  const recordPath = `${profileDir}.backup.json`;
  const temporary = `${recordPath}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify({ schema: BACKUP_RECORD_SCHEMA, archive, startupConfirmed }), { mode: 0o600, flag: 'wx' });
    renameSync(temporary, recordPath);
  } finally {
    rmSync(temporary, { force: true });
  }
}

/**
 * Archive an incompatible shell-owned profile directory and remove the first-run
 * marker so the next initialization rebuilds a clean profile for the current dsh
 * runtime without touching upper-level $DSH_HOME sessions or credentials.
 *
 * Fails closed without deleting the active profile or older backups if archiving
 * or marker removal cannot complete. Older shell-managed backups are rotated
 * separately only after the rebuilt profile has started successfully.
 */
function foundationLockDir(profileDir) {
  if (typeof profileDir !== 'string' || profileDir === '') return null;
  const resolved = resolve(profileDir);
  return join(dirname(resolved), `.${basename(resolved)}.heluo-foundation-lock`);
}

function isProcessAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

const STALE_EMPTY_LOCK_AGE_MS = 30_000;

/**
 * Inspect whether a retained foundation lock belongs to an unconfirmed rollback,
 * a leftover released lock, or a crashed installer, rather than an active
 * process or external caller.
 */
export function inspectFoundationLock(profileDir, { nowMs = Date.now() } = {}) {
  const lockDir = foundationLockDir(profileDir);
  if (lockDir === null || !existsSync(lockDir)) return { locked: false, recoverable: false, lockDir };
  const recoveryFile = join(lockDir, 'recovery.json');
  if (existsSync(recoveryFile)) return { locked: true, recoverable: true, reason: 'unconfirmed-rollback', lockDir };
  const releasedFile = join(lockDir, 'released.json');
  if (existsSync(releasedFile)) return { locked: true, recoverable: true, reason: 'released-leftover', lockDir };
  const ownerFile = join(lockDir, 'owner.json');
  let validOwner = false;
  try {
    const owner = JSON.parse(readFileSync(ownerFile, 'utf8'));
    if (Number.isSafeInteger(owner?.pid) && owner.pid > 0) {
      validOwner = true;
      if (!isProcessAlive(owner.pid)) {
        return { locked: true, recoverable: true, reason: 'stale-owner', lockDir };
      }
    }
  } catch {}
  if (!validOwner) {
    try {
      const entries = readdirSync(lockDir).filter((entry) => entry !== 'owner.json');
      if (entries.length === 0 && lstatSync(lockDir).mtimeMs <= nowMs - STALE_EMPTY_LOCK_AGE_MS) {
        return { locked: true, recoverable: true, reason: 'stale-empty', lockDir };
      }
    } catch {}
  }
  return { locked: true, recoverable: false, reason: 'active-or-external', lockDir };
}

function clearFoundationRecoveryLock(profileDir) {
  const status = inspectFoundationLock(profileDir);
  if (!status.locked || !status.recoverable || status.lockDir === null) return false;
  try {
    rmSync(join(status.lockDir, 'recovery.json'), { force: true });
    rmSync(join(status.lockDir, 'owner.json'), { force: true });
    rmSync(join(status.lockDir, 'released.json'), { force: true });
    rmdirSync(status.lockDir);
    return true;
  } catch {
    return false;
  }
}

export function archiveIncompatibleProfile({
  profileDir, markerPath, clearRecoveryLock = false, now = () => new Date(), rename = renameSync, remove = rmSync,
}) {
  let archivedTo = null;
  if (typeof profileDir === 'string' && profileDir !== '' && existsSync(profileDir)) {
    const stamp = String(now().getTime());
    let target = `${profileDir}.bak-${stamp}`;
    let suffix = 1;
    while (existsSync(target)) {
      target = `${profileDir}.bak-${stamp}${String(suffix).padStart(2, '0')}`;
      suffix += 1;
    }
    try {
      const record = readBackupRecord(profileDir);
      const pending = record?.startupConfirmed === false && existsSync(join(dirname(profileDir), record.archive));
      // Record the first archive before moving it so failed rebuilds and restarts keep its identity.
      if (!pending) writeBackupRecord(profileDir, { archive: basename(target), startupConfirmed: false });
      rename(profileDir, target);
      archivedTo = target;
    } catch (error) {
      fail('FIRST_RUN_MARKER', `could not archive the incompatible profile directory (${error?.code ?? 'UNKNOWN'})`);
    }
  }
  let markerRemoved = false;
  if (typeof markerPath === 'string' && markerPath !== '' && existsSync(markerPath)) {
    try {
      remove(markerPath, { force: true });
      markerRemoved = !existsSync(markerPath);
    } catch {
      markerRemoved = false;
    }
    if (!markerRemoved) {
      if (archivedTo !== null) {
        try {
          rename(archivedTo, profileDir);
        } catch {
          // Best-effort rollback if restoring the original profile fails.
        }
      }
      fail('FIRST_RUN_MARKER', 'could not remove the first-run record before resetting the profile');
    }
  }
  let lockCleared = false;
  if (clearRecoveryLock) {
    const lockStatus = inspectFoundationLock(profileDir);
    if (lockStatus.locked && lockStatus.recoverable) {
      lockCleared = clearFoundationRecoveryLock(profileDir);
      if (!lockCleared) {
        if (archivedTo !== null) {
          try {
            rename(archivedTo, profileDir);
          } catch {
            // Best-effort rollback if restoring the original profile fails.
          }
        }
        fail('FIRST_RUN_MARKER', 'could not clear the foundation recovery lock before resetting the profile');
      }
    }
  }
  return { archivedTo, markerRemoved, lockCleared };
}

export async function archiveProfileForRebuild({ assets, env, profileDir, markerPath, clearRecoveryLock = false, now, canArchive }) {
  let beginCliUpdate;
  if (typeof profileDir === 'string' && profileDir !== '' && lstatSync(profileDir, { throwIfNoEntry: false }) !== undefined) {
    if (assets.cliRegistrationPath !== undefined) {
      ({ beginCliUpdate } = await import(pathToFileURL(assets.cliRegistrationPath).href));
      if (typeof beginCliUpdate !== 'function') fail('IAM_CLI_TARGET_INCOMPATIBLE', 'the CLI maintenance entry is unavailable');
    } else if (lstatSync(join(profileDir, '.heluo-iam-cli-target.json'), { throwIfNoEntry: false }) !== undefined) {
      fail('IAM_CLI_TARGET_INCOMPATIBLE', 'the CLI maintenance entry is unavailable');
    }
  }
  if (!canArchive()) return;
  // Withdraw under the same lease as a managed secret write, before the
  // profile and its binding lock can move. The installer takes its own lease.
  const release = beginCliUpdate?.({ session: 'desktop', profileDir, env });
  try { archiveIncompatibleProfile({ profileDir, markerPath, clearRecoveryLock, now }); }
  finally { release?.(); }
}

/**
 * Rotate older shell-managed timestamped backups after the rebuilt profile
 * has started cleanly. Keep the identified archive, or the newest if the caller
 * requests no specific one. Leave manual backup directories untouched.
 */
export function pruneManagedBackups({ profileDir, keepPath = null, remove = rmSync }) {
  if (typeof profileDir !== 'string' || profileDir === '') return [];
  const parent = dirname(profileDir);
  const autoBackupPattern = managedBackupPattern(profileDir);
  const removed = [];
  try {
    const entries = readdirSync(parent)
      .filter((entry) => autoBackupPattern.test(entry))
      .sort((a, b) => b.localeCompare(a));
    const keptName = keepPath === null ? entries[0] : basename(keepPath);
    if (!entries.includes(keptName)) return removed;
    for (const entry of entries) {
      if (entry === keptName) continue;
      remove(join(parent, entry), { recursive: true, force: true });
      removed.push(join(parent, entry));
    }
  } catch {
    // Best-effort cleanup after startup succeeded.
  }
  return removed;
}

/** Rotate backups only when a workbench load confirms the recovery and its original archive is known. */
export function confirmProfileBackup(profileDir) {
  if (typeof profileDir !== 'string' || profileDir === '') return;
  try {
    const record = readBackupRecord(profileDir);
    if (record === null || record.startupConfirmed) return;
    const keepPath = join(dirname(profileDir), record.archive);
    if (!existsSync(keepPath)) return;
    writeBackupRecord(profileDir, { ...record, startupConfirmed: true });
    pruneManagedBackups({ profileDir, keepPath });
  } catch {
    // A missing or unreadable recovery record cannot justify deleting an archive.
  }
}

/**
 * The optional installer arguments the loaded installer module understands.
 * The current installers list them in `CAPABILITIES`; the released ones that
 * already understood the two flags export their echo lines, and those stand in
 * for the list. An installer older than both forms understands none of them,
 * which is why `pnpm-from-host` — the one argument the shell cannot do
 * without, its machines need not have a pnpm — is checked before anything runs.
 *
 * @param {object} installer the module the employee package's installer script exports
 * @returns {Set<string>}
 */
export function installerCapabilities(installer) {
  const capabilities = new Set();
  if (installer !== null && typeof installer === 'object' && Array.isArray(installer.CAPABILITIES)) {
    for (const capability of installer.CAPABILITIES) {
      if (typeof capability === 'string' && capability !== '') capabilities.add(capability);
    }
    return capabilities;
  }
  if (typeof installer?.PNPM_FROM_HOST_LINE === 'string') capabilities.add('pnpm-from-host');
  if (typeof installer?.REINSTALL_LINE === 'string') capabilities.add('reinstall-on-store-mismatch');
  return capabilities;
}

function desktopCliOptions({ assets, installer, cliNode, loginPathVerified, loginPath }) {
  const capabilities = installerCapabilities(installer);
  if (assets.manifest?.cli === undefined || !capabilities.has('iam-cli-registration')
    || typeof cliNode !== 'string' || !isAbsolute(cliNode)) return null;
  return {
    assetsRoot: assets.directory, node: cliNode, session: 'desktop',
    ...(loginPathVerified === false ? { loginPathVerified } : {}),
    // Only an installer that advertises the field is asked for the verdict it enables;
    // an older one keeps deciding from the startup fragments it can manage.
    ...(capabilities.has('login-path') && typeof loginPath === 'string' && loginPath !== '' ? { loginPath } : {}),
  };
}

function enterpriseTarballDigest(assets) {
  const enterprise = assets?.manifest?.packages?.find((entry) => entry?.role === 'enterprise');
  return typeof enterprise?.sha256 === 'string' ? { expectedTarballSha256: enterprise.sha256 } : {};
}

export async function repairProfileCli({ assets, installer, env, cliNode, profileDir, loginPathVerified, loginPath }) {
  const cli = desktopCliOptions({ assets, installer, cliNode, loginPathVerified, loginPath });
  if (cli === null || typeof installer.repairCli !== 'function') {
    fail('IAM_CLI_TARGET_INCOMPATIBLE', 'the employee package cannot repair its desktop CLI registration');
  }
  return installer.repairCli({
    ...cli,
    profileDir,
    env,
    ...enterpriseTarballDigest(assets),
  });
}

export function installerMatchesBundled(installerPath, bundledPath) {
  if (typeof installerPath !== 'string' || installerPath === '' || typeof bundledPath !== 'string' || bundledPath === '') return false;
  try {
    return digestOf(readFileSync(installerPath)) === digestOf(readFileSync(bundledPath));
  } catch {
    return false;
  }
}

export async function reconcileProfileToolchain({ installer, env, exec, toolExec, profile, dsh, signal } = {}) {
  if (typeof installer?.reconcileCliToolchain !== 'function') return { skipped: true };
  return installer.reconcileCliToolchain({ profile, dsh, env, exec, ...(typeof toolExec === 'function' ? { toolExec } : {}), signal });
}

/**
 * Expose PATH for a registration already confirmed current by
 * `profileCliRegistrationCurrent`, falling back to `repairCli` when an
 * installer only exports the combined repair entry point.
 */
export async function exposeProfileCli({ assets, installer, env, cliNode, profileDir, loginPathVerified, loginPath }) {
  const cli = desktopCliOptions({ assets, installer, cliNode, loginPathVerified, loginPath });
  if (cli === null) {
    fail('IAM_CLI_TARGET_INCOMPATIBLE', 'the employee package cannot repair its desktop CLI registration');
  }
  if (installerCapabilities(installer).has('split-cli-registration') && typeof installer.exposeCli === 'function') {
    return installer.exposeCli({ ...cli, profileDir, env, ...enterpriseTarballDigest(assets) });
  }
  if (typeof installer.repairCli !== 'function') {
    fail('IAM_CLI_TARGET_INCOMPATIBLE', 'the employee package cannot repair its desktop CLI registration');
  }
  return installer.repairCli({ ...cli, profileDir, env, ...enterpriseTarballDigest(assets) });
}

/**
 * Whether the installer can prove that its published CLI registration already
 * matches this installation, so PATH work may wait until after the workspace
 * starts without rewriting the registration files.
 */
export async function profileCliRegistrationCurrent({ assets, installer, env, cliNode, profileDir, loginPathVerified, loginPath }) {
  const cli = desktopCliOptions({ assets, installer, cliNode, loginPathVerified, loginPath });
  if (cli === null || !installerCapabilities(installer).has('split-cli-registration')
    || typeof installer.cliRegistrationCurrent !== 'function') return false;
  try {
    return (await installer.cliRegistrationCurrent({ ...cli, profileDir, env, ...enterpriseTarballDigest(assets) })) === true;
  } catch {
    return false;
  }
}

/**
 * Initialize the profile from the employee package, through the installer that
 * ships inside it. The installer owns the enterprise plugin install, the
 * client secret, the artifact record. The shell only decides that it runs, and
 * refuses to continue unless its verdict is success.
 *
 * The installer is asked only for the arguments it says it understands, so a
 * package older than the shell is refused with the reason (the shell needs the
 * host pnpm; an installer that never heard of it would look for one on PATH or
 * stop on an unknown argument) instead of a verdict that names neither.
 *
 * `--pnpm-from-host` tells the installer that the dsh it is given carries its
 * own pnpm for package operations (the shell's entry hands it over), so it
 * looks for none on PATH and installs none. An installer that knows this
 * argument and not the next still runs: the shell then gets that installer's
 * own fail-closed behaviour for what it does not know.
 *
 * `--reinstall-on-store-mismatch` tells the installer that the shell owns this
 * profile. When pnpm refuses the profile's `node_modules` because another pnpm
 * linked it from another store, the installer then clears that directory and
 * retries the step once; without the flag it stops and leaves the profile as it is.
 * The shell may say so because nothing but the shell installs into its profile:
 * what the directory holds is rebuilt from the employee package.
 *
 * `pnpmStore`, when the probe could name one and the installer understands
 * `--pnpm-store`, is handed over as well: the installer then compares it with
 * the store the profile's `node_modules` records and acts before any package
 * operation, not after pnpm's refusal.
 *
 * `desktopArchiveDigest` asks the installer to keep verified tarballs for rollback.
 * The release and engineering arguments point to the original delivery.
 * Older installers ignore this optional runInit field.
 *
 * `deferCli`, asked of an installer that lists `defer-cli`, leaves PATH
 * exposure for the shell to reconcile while the workspace starts; an installer
 * that also lists `split-cli-registration` publishes the registration files
 * first, and the conclusion says `deferred` in place of the launcher's own
 * result. `timings`, likewise, makes the conclusion say how long each finished
 * step took.
 *
 * The installer's whole account travels with a failure (`details`: its code,
 * its reason and remedy, what it printed, and the step timings it has), so the
 * shell can show which of several causes stopped the run instead of one text
 * for all of them.
 *
 * `scriptExec` is the shell's executor for the plugin's own CLI (the secret
 * provisioning commands run it directly, not through dsh); without it the
 * installer runs the same script with its own Node.
 *
 * @param {{assets: object, installer: object, env: object, exec: Function, scriptExec?: Function,
 *   profile: string, dsh: string, pnpmStore?: string|null, cliNode?: string, loginPathVerified?: boolean,
 *   loginPath?: string, platform?: string}} input
 *   `installer` is the loaded module of the package's installer (`runInit` is
 *   its entry); `dsh` is the executable the installer is allowed to run, and
 *   `exec` starts it. A capable desktop installer receives `desktopXiaoyuan`
 *   when maintaining the desktop profile.
 * @returns {Promise<{code: number, lines: string[], warnings: string[], result: object}>} the installer's outcome
 */
export async function initializeProfile({ assets, installer, env, exec, scriptExec, toolExec = null, profile, profileDir, dsh, pnpmStore, cliNode, loginPathVerified, loginPath, networkZone = null, runtimePatch = null, onProgress = null, platform = process.platform }) {
  if (typeof installer?.runInit !== 'function' || typeof dsh !== 'string' || dsh === '') {
    fail('BAD_ARGUMENT', 'initializing the profile needs the installer and the embedded runtime');
  }
  if (scriptExec !== undefined && typeof scriptExec !== 'function') {
    fail('BAD_ARGUMENT', 'the plugin script executor is a function or nothing');
  }
  const resolvedProfileDir = typeof profileDir === 'string' && profileDir !== ''
    ? profileDir
    : (typeof env?.DSH_HOME === 'string' && env.DSH_HOME.trim() !== '' ? join(resolve(env.DSH_HOME.trim()), 'profiles', profile) : null);
  const existingFoundation = existingFoundationContract(resolvedProfileDir);
  if (existingFoundation && !incomingBundleMatchesFoundation(assets, installer)) {
    fail('FIRST_RUN_FAILED', 'the enterprise profile could not be initialized (FOUNDATION_CONTRACT_UNVERIFIED)', {
      code: 'FOUNDATION_CONTRACT_UNVERIFIED',
      reason: '旧交付不能覆盖已经采用底座契约的 profile',
      next: '使用同一批受支持的宿主、企业底座和研发套件。',
      lines: [],
      warnings: [],
    });
  }
  const capabilities = installerCapabilities(installer);
  if (!capabilities.has('pnpm-from-host')) {
    fail(
      'INSTALLER_CAPABILITY_MISSING',
      'the employee package installer does not know the pnpm the shell hands it (--pnpm-from-host); use the employee package built with this application',
    );
  }
  const flags = ['--pnpm-from-host'];
  // The shell has not started its owned workspace yet (or has stopped it
  // before retry/reset). Legacy installers never see the maintenance flag.
  if (capabilities.has('maintenance')) flags.push('--maintenance');
  if (capabilities.has('reinstall-on-store-mismatch')) flags.push('--reinstall-on-store-mismatch');
  if (capabilities.has('reinstall-without-rollback') && profile === 'heluo-desktop' && capabilities.has('maintenance')) {
    flags.push('--reinstall-without-rollback');
  }
  if (capabilities.has('pnpm-store') && typeof pnpmStore === 'string' && pnpmStore !== '') flags.push('--pnpm-store', pnpmStore);
  const hasEngineering = typeof assets.engineeringDirectory === 'string' && assets.engineeringDirectory !== '';
  const requestEngineering = hasEngineering && capabilities.has('engineering');
  const preserveEngineering = requestEngineering && capabilities.has('preserve-engineering-state');
  if (requestEngineering) flags.push('--engineering', assets.engineeringDirectory);
  if (preserveEngineering) flags.push('--preserve-engineering-state');
  if (capabilities.has('network-zone') && (networkZone === 'dev' || networkZone === 'office')) {
    flags.push('--network-zone', networkZone);
  }
  const cli = desktopCliOptions({ assets, installer, cliNode, loginPathVerified, loginPath });
  const manageXiaoyuan = XIAOYUAN_PLATFORMS.has(platform) && profile === 'heluo-desktop'
    && typeof assets.manifestDigest === 'string' && capabilities.has('desktop-xiaoyuan') && capabilities.has('maintenance');
  const supportsExtensions = capabilities.has('extensions');
  const passRuntimePatch = profile === 'heluo-desktop' && capabilities.has('runtime-patch')
    && typeof runtimePatch === 'string' && isAbsolute(runtimePatch);
  const outcome = await installer.runInit({
    ...(manageXiaoyuan ? { desktopXiaoyuan: assets.xiaoyuan ?? null } : {}),
    ...(profile === 'heluo-desktop' && capabilities.has('defer-iam-discovery') ? { deferIamDiscovery: true } : {}),
    // The launcher is reconciled while the workspace starts, and the installer's
    // steps are timed: asked only of an installer that says it understands them.
    ...(capabilities.has('defer-cli') ? { deferCli: true } : {}),
    ...(profile === 'heluo-desktop' && capabilities.has('defer-toolchain') ? { deferToolchain: true } : {}),
    ...(passRuntimePatch ? { runtimePatch } : {}),
    ...(capabilities.has('toolchain-exec') && typeof toolExec === 'function' ? { toolExec } : {}),
    ...(capabilities.has('progress') && typeof onProgress === 'function' ? { onProgress } : {}),
    ...(capabilities.has('timings') ? { timings: true } : {}),
    ...(supportsExtensions ? { extensions: assets.extensions ?? [], retireUnmatchedExtensions: true } : {}),
    argv: ['--release', assets.pluginDirectory, '--profile', profile, '--dsh', dsh, ...flags, '--json'],
    env,
    exec,
    ...(scriptExec === undefined ? {} : { scriptExec }),
    ...(cli === null ? {} : { cli }),
    ...(assets.manifestDigest === undefined ? {} : { desktopArchiveDigest: assets.manifestDigest }),
    ...(isManagedDebSecretSource(assets.pluginDirectory) ? { retainSecretSource: true } : {}),
  });
  const failure = outcome?.result?.error;
  const code = typeof failure?.code === 'string' ? failure.code : 'UNKNOWN';
  if (outcome?.code !== 0 || outcome?.result?.ok !== true) {
    // The message repeats only the installer's code; its text is carried in the details.
    // What the installer printed before it stopped is the record of how far the run got;
    // how long its finished steps took says where the time went.
    const printed = Array.isArray(outcome?.progress) ? outcome.progress : outcome?.lines;
    fail('FIRST_RUN_FAILED', `the enterprise profile could not be initialized (${code})`, {
      code,
      reason: typeof failure?.message === 'string' ? failure.message : '',
      next: typeof failure?.next === 'string' ? failure.next : '',
      lines: Array.isArray(printed) ? printed : [],
      warnings: Array.isArray(outcome?.warnings) ? outcome.warnings : [],
      ...(outcome?.result?.timings === undefined ? {} : { timings: outcome.result.timings }),
    });
  }
  const result = outcome.result;
  const suite = result.engineering;
  const managed = installer.FOUNDATION_CONTRACT_VERSION === 1 && result.foundationStatus !== 'legacy-release';
  if (existingFoundation && !managed) {
    fail('FIRST_RUN_FOUNDATION_UNVERIFIED', 'the installer did not verify the selected Foundation, its artifact, and the pinned host; the first run is incomplete');
  }
  const preserved = suite?.status === 'preserved-uninstalled' || suite?.status === 'preserved-native';
  const validPreservation = preserved && managed && preserveEngineering && suite.artifact === undefined
    && (suite.status === 'preserved-uninstalled' ? suite.selected === false
      : result.status === 'already-installed' && typeof suite.selected === 'boolean');
  const pendingDiscovery = result.clientSecret === 'pending-discovery';
  const validPending = managed && profile === 'heluo-desktop' && capabilities.has('defer-iam-discovery')
    && result.iamDiscovery?.code === 'IAM_DISCOVERY_FAILED';
  if ((pendingDiscovery && !validPending) || (preserved && !validPreservation) || (managed
    && (result.profile !== profile || !['installed', 'already-installed'].includes(result.status)
      || result.artifact?.identity !== 'confirmed' || result.verified?.foundation !== true
      || result.verified?.dumpConfig !== true || result.verified?.profileAligned !== true
      || (passRuntimePatch && result.verified?.webGate !== true)
      || result.forgeEnterprise?.contractVersion !== 1 || typeof installer.DEFAULT_HOST_VERSION !== 'string'
      || result.forgeEnterprise.verifiedDsh !== installer.DEFAULT_HOST_VERSION
      || (hasEngineering && !preserved && suite?.artifact?.identity !== 'confirmed')))) {
    fail('FIRST_RUN_FOUNDATION_UNVERIFIED', 'the installer did not verify the selected Foundation, its artifact, and the pinned host; the first run is incomplete');
  }
  if (!assets.extensions?.length || supportsExtensions) return outcome;
  const extensions = await exec(dsh, ['plugin', '--profile', profile, 'add', ...assets.extensions, '--offline'], {
    env,
    timeout: 180_000,
  });
  if (extensions?.code !== 0) {
    fail('FIRST_RUN_FAILED', 'the desktop plugins could not be installed (DESKTOP_PLUGIN_INSTALL_FAILED)', {
      code: 'DESKTOP_PLUGIN_INSTALL_FAILED',
      reason: '附带插件安装失败。',
      lines: outcome.lines ?? [],
      warnings: outcome.warnings ?? [],
    });
  }
  return { ...outcome, lines: [...(outcome.lines ?? []), `已安装附带插件（${assets.extensions.length} 个）。`] };
}
