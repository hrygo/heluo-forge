#!/usr/bin/env node
/** Read back the final bytes of a tagged public rehearsal before authorizing an upload. */
import { spawnSync } from 'node:child_process';
import { appendFileSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { parsePatchLayer } from './lib/bundle-rules.mjs';
import { openArchive } from './lib/desktop-archive.mjs';
import { PRIVATE_METADATA_FILE, PATCH_FILE_PATTERN } from './lib/private-bundle.mjs';
import { readZipEntries } from './lib/zip-archive.mjs';
import { buildIdentity, PublicReleaseError, publicReleaseReceipt, releaseDigest, requirePublicBuild } from './lib/public-release-receipt.mjs';
import { APP_IDENTITY } from './release-delivery.mjs';
import { managedTarballName, snapshotReleaseAssets } from './upload-draft-release.mjs';
import { verifyBundle } from './verify-enterprise-bundle.mjs';

const MANIFEST = 'employee-manifest.json';
const SUMS = 'SHA256SUMS';
const BUNDLE_MANIFEST = 'bundle-manifest.json';
const ENTERPRISE = '@heluo/forge-enterprise';
const ENGINEERING = '@heluo/forge-engineering';
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u;
const PRIVATE_SUFFIX = /^-corp\.[1-9]\d*$/u;
const EMPLOYEE_FILES = [MANIFEST, SUMS, 'INSTALL.md', 'installer/init-enterprise-plugin.mjs', 'installer/install-linux.sh',
  'installer/install-macos.command', 'installer/install-windows.cmd', `enterprise-plugin/${SUMS}`, 'enterprise-plugin/private-release.json'];
const BRAND_FILES = ['app-icon.ico', 'app-icon.icns', 'app-identity.json', 'wordmark-color.svg',
  ...[16, 32, 48, 64, 128, 256, 512, 1024].map((size) => `app-icon-${size}.png`)].map((name) => `branding/${name}`);
const RESTRICTED_MEMBER = /(?:^|\/)(?:coremail|dsh-(?:mail|coremail))(?:[/._-]|$)/iu;
const auditFailure = (reason) => { throw new PublicReleaseError('PUBLIC_ASSET_AUDIT_FAILED', reason); };

function assertPublicPaths(paths) {
  if (paths.some((path) => RESTRICTED_MEMBER.test(path))) auditFailure('a restricted component is present');
}

function inspectEmployee(members, read, build) {
  const data = JSON.parse(read(MANIFEST));
  if (data?.schema !== 'heluo-employee-package/1' || data.tag !== build.tag ||
      data.source?.commit !== build.commit || data.source.dirty !== false) {
    auditFailure('the employee package is not from the clean tagged build');
  }
  const files = new Set(EMPLOYEE_FILES);
  if (data.branding !== null) {
    if (!Array.isArray(data.branding?.files) || !isDeepStrictEqual([...data.branding.files].sort(), [...BRAND_FILES].sort())) {
      auditFailure('the employee branding file set is invalid');
    }
    for (const path of BRAND_FILES) files.add(path);
  }
  if (typeof data.clientSecretEmbedded !== 'boolean') auditFailure('the employee credential declaration is invalid');
  if (data.clientSecretEmbedded) {
    files.add('enterprise-plugin/client-secret.json');
    files.add('enterprise-plugin/iam-client-secret.txt');
  }

  const roles = new Set();
  const records = data.packages;
  if (!Array.isArray(records)) auditFailure('the employee package declarations are missing');
  for (const record of records) {
    const { role, name, version, file } = record ?? {};
    const expectedName = { enterprise: ENTERPRISE, engineering: ENGINEERING }[role];
    const properVersion = typeof version === 'string' && SEMVER.test(version) &&
      (role !== 'enterprise' || (version.startsWith(data.version) && PRIVATE_SUFFIX.test(version.slice(data.version.length))));
    if ((role !== 'enterprise' && role !== 'engineering') || name !== expectedName || roles.has(role) || !properVersion ||
        file !== `${role}-plugin/${managedTarballName(name, version)}`) auditFailure('an employee plugin declaration is invalid');
    roles.add(role);
    files.add(file);
    files.add(`${role}-plugin/${BUNDLE_MANIFEST}`);
  }
  if (data.version !== build.tag.slice(1) || !roles.has('enterprise')) auditFailure('the employee package version or enterprise plugin is missing');

  const actual = new Set(members.filter(({ directory }) => !directory).map(({ path }) => path));
  if (actual.size !== files.size || [...files].some((path) => !actual.has(path)) ||
      members.some(({ path, directory }) => directory && ![...files].some((file) => file.startsWith(`${path}/`)))) {
    auditFailure('the employee package file set differs from the supported delivery');
  }
  const hashes = new Map([...files].filter((path) => path !== SUMS).sort().map((path) => [path, releaseDigest(read(path))]));
  const expectedSums = [...hashes].map(([path, digest]) => `${digest}  ${path}`).join('\n') + '\n';
  if (read(SUMS).toString('utf8') !== expectedSums) auditFailure('the employee package checksums differ from the delivered files');

  for (const { role, name, version, file, sha256 } of records) {
    if (sha256 !== hashes.get(file)) auditFailure('an employee plugin differs from the declared checksum');
    inspectTarball({ name: managedTarballName(name, version), body: read(file) }, data.version, read(`${role}-plugin/${BUNDLE_MANIFEST}`));
  }
}

function inspectEmployeeZip(bytes, build) {
  const entries = readZipEntries(bytes, { withContent: true });
  const paths = entries.map(({ path }) => path);
  const root = 'heluo-forge-employee-assets';
  assertPublicPaths(paths);
  if (paths.some((path) => path !== root && !path.startsWith(`${root}/`))) {
    auditFailure('the employee zip has files outside its delivery root');
  }
  if (entries.some(({ path, directory }) => path === root && !directory)) auditFailure('the employee zip root is not a directory');
  const members = entries.filter(({ path }) => path !== root)
    .map((entry) => ({ ...entry, path: entry.path.slice(root.length + 1) }));
  const files = new Map(members.filter(({ directory }) => !directory).map(({ path, content }) => [path, content]));
  inspectEmployee(members, (path) => files.get(path), build);
}

function sourcePackages(entry) {
  const packages = new Map();
  const visit = (name) => {
    if (packages.has(name)) return;
    if (!/^@heluo\/forge-[a-z0-9-]+$/u.test(name)) auditFailure('the tagged source has an unsupported bundled package');
    const directory = fileURLToPath(new URL(`../packages/${name.slice('@heluo/'.length)}/`, import.meta.url));
    const manifest = JSON.parse(readFileSync(join(directory, 'package.json')));
    if (manifest.name !== name) auditFailure('the tagged source package identity differs');
    packages.set(name, { directory, manifest });
    for (const dependency of Object.keys(manifest.dependencies ?? {})) visit(dependency);
  };
  visit(entry);
  return packages;
}

function checkBundleSource({ summary, entries }, baseVersion) {
  const root = summary.entryName;
  const privateBundle = root === ENTERPRISE;
  const dependencyVersion = privateBundle ? baseVersion : summary.entryVersion;
  const sources = sourcePackages(root);
  const shipped = new Set();
  for (const { path, content } of entries) {
    const member = /^node_modules\/(@heluo\/forge-[a-z0-9-]+)\/(.+)$/u.exec(path);
    const name = member?.[1] ?? root;
    const file = member?.[2] ?? path;
    const source = sources.get(name);
    if (source === undefined || (member !== null && name === root)) auditFailure('a tarball contains a package outside its source closure');
    if (file === 'package.json') {
      const expected = { ...source.manifest, version: name === root ? summary.entryVersion : dependencyVersion };
      delete expected.scripts;
      delete expected.devDependencies;
      const dependencies = Object.keys(expected.dependencies ?? {});
      delete expected.dependencies;
      delete expected.bundledDependencies;
      if (dependencies.length > 0) {
        expected.dependencies = Object.fromEntries(dependencies.map((dependency) => [dependency, dependencyVersion]));
        expected.bundledDependencies = dependencies;
      }
      if (!isDeepStrictEqual(JSON.parse(content), expected)) auditFailure('a tarball package manifest differs from its tagged source');
      shipped.add(name);
    } else if (privateBundle && member === null && file === PRIVATE_METADATA_FILE) {
      continue;
    } else {
      const declared = new Set([...source.manifest.files, 'README.md']);
      if (![...declared].some((item) => file === item || file.startsWith(`${item}/`))) {
        auditFailure('a tarball contains a file outside its source closure');
      }
      const originalPath = join(source.directory, file);
      if (!lstatSync(originalPath, { throwIfNoEntry: false })?.isFile()) auditFailure('a tarball file is absent from the tagged source');
      const original = readFileSync(originalPath);
      if (privateBundle && PATCH_FILE_PATTERN.test(file.split('/').at(-1))) {
        if (!isDeepStrictEqual(parsePatchLayer(content.toString('utf8')).inserted, parsePatchLayer(original.toString('utf8')).inserted)) {
          auditFailure('a private tarball changes which plugins are inserted');
        }
      } else if (!original.equals(content)) {
        auditFailure('a tarball contains files that differ from the tagged source');
      }
    }
  }
  if (shipped.size !== sources.size) auditFailure('a tarball is missing a source package');
}

function inspectTarball({ name, body }, baseVersion, manifest) {
  const work = mkdtempSync(join(tmpdir(), 'forge-public-tarball-'));
  try {
    const path = join(work, name);
    writeFileSync(path, body);
    if (manifest !== undefined) writeFileSync(join(work, BUNDLE_MANIFEST), manifest);
    const verified = verifyBundle(path);
    const { entryName, entryVersion } = verified.summary;
    if (!verified.ok || ![ENTERPRISE, ENGINEERING].includes(entryName) || !SEMVER.test(entryVersion) ||
        name !== managedTarballName(entryName, entryVersion) ||
        (entryName === ENTERPRISE && (!entryVersion.startsWith(baseVersion) || !PRIVATE_SUFFIX.test(entryVersion.slice(baseVersion.length))))) {
      auditFailure('the plugin tarball identity or manifest is invalid');
    }
    assertPublicPaths(verified.entries.map(({ path }) => path));
    checkBundleSource(verified, baseVersion);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

function run(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: 180_000, windowsHide: true });
  if (result.error || result.status !== 0) auditFailure('the native container read-back failed');
  return result.stdout;
}

function treeMembers(root, prefix = '') {
  return readdirSync(join(root, prefix), { withFileTypes: true }).flatMap((entry) => {
    const path = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
    const directory = entry.isDirectory();
    const member = { path, directory, regular: entry.isFile() };
    return directory ? [member, ...treeMembers(root, path)] : [member];
  });
}

function desktopMembers(members, resources) {
  assertPublicPaths(members.map(({ path }) => path));
  const root = `${resources}/enterprise-assets/`;
  const manifests = members.filter(({ path }) => path.endsWith(`/enterprise-assets/${MANIFEST}`));
  if (manifests.length !== 1 || manifests[0].path !== `${root}${MANIFEST}`) {
    auditFailure('the desktop container must carry exactly one employee manifest at its resource location');
  }
  const employee = members.filter(({ path }) => path.startsWith(root));
  const archive = members.filter(({ path }) => path === `${resources}/app.asar`);
  if (archive.length !== 1 || !archive[0].regular || employee.some(({ directory, regular }) => !directory && !regular)) {
    auditFailure('the desktop container has missing or non-regular resources');
  }
  return { root, employee, archive: archive[0] };
}

function inspectDesktopTree(root, { root: employeeRoot, employee, archive }, build) {
  const asar = openArchive(join(root, archive.path));
  try {
    assertPublicPaths([...asar.files.keys()]);
  } finally {
    asar.close();
  }
  inspectEmployee(employee.map((member) => ({ ...member, path: member.path.slice(employeeRoot.length) })),
    (path) => readFileSync(join(root, employeeRoot, path)), build);
}

function sevenZipMembers(sevenZip, file) {
  const listing = run(sevenZip, ['l', '-slt', '-ba', '-sccUTF-8', file]);
  return listing.split(/(?:\r?\n){2,}/u).filter((block) => block.startsWith('Path = ')).map((block) => {
    const selector = block.split(/\r?\n/u)[0].slice(7);
    const path = selector.replaceAll('\\', '/').replace(/^\.\//u, '');
    const directory = /^(?:Folder = \+|Attributes = D)/mu.test(block);
    const regular = !directory && !/^(?:(?:Symbolic|Hard) Link = |Attributes = [^\r\n]* l[rwx-]{9}|Encrypted = \+)/mu.test(block);
    return { selector, path, directory, regular };
  });
}

function inspectWindows(file, format, work, build) {
  // The full 7-Zip distribution understands NSIS. The bundled 7za executable
  // handles its inner .7z but cannot enumerate the installer container.
  const sevenZip = process.platform === 'win32' && process.env.ProgramFiles
    ? join(process.env.ProgramFiles, '7-Zip', '7z.exe') : '7z';
  let archive = file;
  if (format === 'exe') {
    const outer = sevenZipMembers(sevenZip, file);
    assertPublicPaths(outer.map(({ path }) => path));
    const payloads = outer.filter(({ path }) => /(?:^|\/)app-[^/]+\.7z$/u.test(path));
    if (payloads.length !== 1 || !payloads[0].regular || payloads[0].path.split('/').at(-1) !== 'app-64.7z') {
      auditFailure('the NSIS x64 payload was not found');
    }
    run(sevenZip, ['e', '-y', '-bd', '-spd', `-o${work}`, file, payloads[0].selector]);
    archive = join(work, 'app-64.7z');
    if (!lstatSync(archive).isFile()) auditFailure('the NSIS payload is not a regular archive');
  }
  const members = sevenZipMembers(sevenZip, archive);
  const resources = format === 'exe' ? 'resources' : `${APP_IDENTITY.executableName}/resources`;
  const desktop = desktopMembers(members, resources);
  const ownedPaths = [desktop.root.slice(0, -1), desktop.archive.path];
  if (members.some(({ path }) => ownedPaths.some((owned) => {
    const prefix = path.slice(0, owned.length);
    return (path.length === owned.length || path[owned.length] === '/') && prefix !== owned && prefix.toLowerCase() === owned.toLowerCase();
  }))) auditFailure('the desktop container has a case alias for a resource path');
  const selected = [...desktop.employee.filter(({ directory }) => !directory), desktop.archive];
  // Select exact raw names from the archive once. Reopening the installer for
  // each member would repeatedly inflate the same solid block.
  const names = selected.map(({ path }) => path.toLowerCase());
  if (new Set(names).size !== names.length || selected.some(({ path }) =>
    path.split('/').some((part) => part === '.' || part === '..' || !/^[A-Za-z0-9._-]+$/u.test(part)))) {
    auditFailure('the desktop container has ambiguous or unsafe resource paths');
  }
  const unpacked = join(work, 'readback');
  mkdirSync(unpacked);
  run(sevenZip, ['x', '-y', '-bd', '-spd', '-ssc', `-o${unpacked}`, archive, ...selected.map(({ selector }) => selector)]);
  const extracted = treeMembers(unpacked);
  for (const { path } of selected) {
    if (!extracted.some((member) => member.path === path && member.regular)) auditFailure('a selected desktop member was not extracted as a regular file');
  }
  inspectDesktopTree(unpacked, desktop, build);
}

export function inspectDesktopContainer(asset, { format, target }, build) {
  const work = mkdtempSync(join(tmpdir(), 'forge-public-readback-'));
  const file = join(work, asset.name);
  const unpacked = join(work, 'payload');
  let mounted = false;
  try {
    // The copy is made from the in-memory snapshot used to derive the receipt.
    writeFileSync(file, asset.body, { mode: 0o600 });
    mkdirSync(unpacked);
    if (format === 'deb') {
      const arch = target === 'linux-x64' ? 'amd64' : 'arm64';
      if (run('dpkg-deb', ['-f', file, 'Architecture']).trim() !== arch) auditFailure('the Debian architecture differs from the lane');
      run('dpkg-deb', ['-x', file, unpacked]);
      const resources = `opt/${APP_IDENTITY.productName}/resources`;
      inspectDesktopTree(unpacked, desktopMembers(treeMembers(unpacked), resources), build);
    } else if (format === 'dmg') {
      run('hdiutil', ['attach', file, '-nobrowse', '-readonly', '-mountpoint', unpacked]);
      mounted = true;
      try {
        const resources = `${APP_IDENTITY.executableName}.app/Contents/Resources`;
        inspectDesktopTree(unpacked, desktopMembers(treeMembers(unpacked), resources), build);
      } finally {
        run('hdiutil', ['detach', unpacked]);
        mounted = false;
      }
    } else {
      inspectWindows(file, format, unpacked, build);
    }
  } finally {
    if (!mounted) rmSync(work, { recursive: true, force: true });
  }
}

function main() {
  const { values } = parseArgs({
    options: { directory: { type: 'string' }, receipt: { type: 'string' }, notes: { type: 'string' } },
  });
  const build = buildIdentity();
  requirePublicBuild({ build, tag: build.tag, repo: build.repo });
  if (!values.directory || !values.receipt || !process.env.GITHUB_OUTPUT) auditFailure('the asset directory, receipt path and job outputs are required');
  const assets = snapshotReleaseAssets(values.directory);
  const notes = values.notes === undefined ? undefined : readFileSync(values.notes, 'utf8');
  const receipt = publicReleaseReceipt(build, assets, notes);
  for (const [index, asset] of assets.entries()) {
    const record = receipt.assets[index];
    if (build.lane === 'employee') inspectEmployeeZip(asset.body, build);
    else if (record.format === 'tgz') inspectTarball(asset, build.tag.slice(1));
    else inspectDesktopContainer(asset, record, build);
  }
  const bytes = `${JSON.stringify(receipt)}\n`;
  writeFileSync(values.receipt, bytes, { mode: 0o600, flag: 'wx' });
  const source = build.lane === 'employee' ? `asset_sha256=${receipt.assets[0].sha256}\n` : '';
  appendFileSync(process.env.GITHUB_OUTPUT, `sha256=${releaseDigest(bytes)}\n${source}`);
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    process.stderr.write(error instanceof PublicReleaseError
      ? `${error.code}: ${error.message}\n`
      : 'PUBLIC_ASSET_AUDIT_FAILED: could not establish the final asset receipt\n');
    process.exitCode = 1;
  }
}
