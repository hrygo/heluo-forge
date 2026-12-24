/**
 * Download site package tests (CORP-DSH-PLAN-026 §4.0).
 *
 * The package is unzipped at the root of the intranet download site, so these
 * tests pin what makes that safe to do without looking: the tree is the site,
 * every byte is the byte the lanes attached (never rebuilt, never renamed), the
 * update manifests are read back by the shell's own parser, the checksum list
 * covers every file, and nothing is written when anything is off.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { buildSitePackage, parseArguments, runCli, SitePackageError } from '../scripts/build-site-package.mjs';
import { EMPLOYEE_MANIFEST_FILE } from '../scripts/build-employee-package.mjs';
import { DESKTOP_RECEIPT_SCHEMA, EMPLOYEE_PACKAGE_ZIP, INSTALLER_ROLES, desktopReceiptName, installerName, manifestNameFor, siteArchiveName } from '../scripts/lib/desktop-update-feed.mjs';
import { writeDesktopReceipts } from '../scripts/write-desktop-receipt.mjs';
import {
  CLIENT_SECRET_CIPHER, CLIENT_SECRET_ENCRYPTED_SCHEMA, encryptClientSecretEnvelope, encryptDeliverySecret, SECRETS_DELIVERY_FILE, SECRETS_DELIVERY_SCHEMA,
  SECRETS_DIRECTORY,
} from '../scripts/init-enterprise-plugin.mjs';
import { sha256, zipDirectory } from '../scripts/lib/release-support.mjs';
import { readZipEntries } from '../scripts/lib/zip-archive.mjs';
import { parseUpdateManifest, validateUpdateConfig } from '../services/forge-desktop/src/updater.mjs';

// Assembled at runtime and deliberately unlike a real token format: the public
// source archive is scanned without the test-line exemption.
const TOKEN = ['synthetic', 'site', 'token', 'value'].join('-');
const REPO = 'corp-example/heluo-forge';
const TAG = 'v1.2.3';
const VERSION = '1.2.3';
const API = 'https://api.github.test';
const SCRIPT = fileURLToPath(new URL('../scripts/build-site-package.mjs', import.meta.url));
const RELEASE_DATE = '2026-12-02T03:04:05.000Z';
const PACKAGE_DIR = 'heluo-forge-employee-assets';
const ARCHIVE = siteArchiveName(TAG);
const sha512Of = (bytes) => createHash('sha512').update(bytes).digest('base64');
const INSTALLERS = INSTALLER_ROLES.filter((role) => role !== 'blockmap');

function directory(t, prefix = 'forge-site-test-') {
  const root = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

async function rejects(promise, code, pattern) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof SitePackageError, `expected SitePackageError, got ${error?.name}: ${error?.message}`);
    assert.equal(error.code, code, `expected ${code}, got ${error.code}: ${error.message}`);
    if (pattern instanceof RegExp) assert.match(error.message, pattern);
    if (typeof pattern === 'function') assert.equal(pattern(error.message), true, 'the message assertion failed');
    return true;
  });
}

/**
 * The assets of one release as the lanes leave them: the employee package as a
 * real zip of one directory, the installers as bytes of a recognisable size.
 * `engineering` and `inPackage` add extensions that stay inside the package: a
 * row of its manifest and the tarball beside it, and no asset of their own.
 */
function fakeRelease(t, { update = true, channel = 'stable', engineering = true, manifest, packageCopy, digest, extraEnterpriseFiles = {}, extraPackageFiles = {}, configText, inPackage = [] } = {}) {
  const root = directory(t);
  const name = (kind) => installerName(kind, { version: VERSION });
  const enterprise = `heluo-forge-enterprise-bundle-${VERSION}-corp.1.tgz`;
  const engineeringName = `heluo-forge-engineering-bundle-${VERSION}.tgz`;
  // The tarball on the release is the one inside the package: same bytes, and the manifest says so.
  const enterpriseBytes = Buffer.from('enterprise tarball bytes');
  const engineeringBytes = Buffer.from('engineering tarball bytes');

  const staging = join(root, 'pkg');
  const content = join(staging, PACKAGE_DIR);
  mkdirSync(join(content, 'enterprise-plugin'), { recursive: true });
  // `packageCopy` puts other bytes inside the package; `digest` has the manifest declare another digest.
  const packages = [{ role: 'enterprise', name: '@heluo/forge-enterprise-bundle', version: `${VERSION}-corp.1`, file: `enterprise-plugin/${enterprise}`, sha256: digest ?? sha256(enterpriseBytes) }];
  if (engineering) packages.push({ role: 'engineering', name: '@heluo/forge-engineering-bundle', version: VERSION, file: `engineering-plugin/${engineeringName}`, sha256: sha256(engineeringBytes) });
  for (const { role, name: packageName, version, fileName, bytes } of inPackage) {
    packages.push({ role, name: packageName, version, file: `${role}-plugin/${fileName}`, sha256: sha256(bytes) });
  }
  writeFileSync(join(content, EMPLOYEE_MANIFEST_FILE), `${JSON.stringify(manifest ?? { schema: 'heluo-employee-package/1', tag: TAG, version: VERSION, clientSecretEmbedded: false, packages }, null, 2)}\n`);
  writeFileSync(join(content, 'enterprise-plugin', enterprise), packageCopy ?? enterpriseBytes);
  for (const [name, body] of Object.entries(extraEnterpriseFiles)) {
    writeFileSync(join(content, 'enterprise-plugin', name), body);
  }
  // `extraPackageFiles` puts files anywhere else in the package, as the secrets directory is.
  for (const [name, body] of Object.entries(extraPackageFiles)) {
    mkdirSync(dirname(join(content, name)), { recursive: true });
    writeFileSync(join(content, name), body);
  }
  if (engineering) {
    mkdirSync(join(content, 'engineering-plugin'), { recursive: true });
    writeFileSync(join(content, 'engineering-plugin', engineeringName), engineeringBytes);
  }
  for (const { role, fileName, bytes } of inPackage) {
    mkdirSync(join(content, `${role}-plugin`), { recursive: true });
    writeFileSync(join(content, `${role}-plugin`, fileName), bytes);
  }
  // `update` true: the update section of a package that has a feed, in `channel`;
  // an object: that section as written, for the cases the build would refuse.
  // `configText` writes the whole file, for the cases where the file itself is at fault.
  if (configText !== undefined) {
    writeFileSync(join(content, 'enterprise-config.json'), configText);
  } else if (update) {
    const section = { feedUrl: 'http://update.corp.example/heluo' };
    // No channel key at all when the package leaves it to the default.
    if (channel !== '') section.channel = channel;
    const file = { schema: 'heluo-enterprise-config/1', config: { desktop: { update: update === true ? section : update } } };
    writeFileSync(join(content, 'enterprise-config.json'), `${JSON.stringify(file, null, 2)}\n`);
  }
  const stagingDirectory = join(root, 'staging');
  mkdirSync(stagingDirectory);
  // The package as one directory, zipped whole: `zip` updates an archive in place, so the directory is copied aside first.
  cpSync(content, join(stagingDirectory, PACKAGE_DIR), { recursive: true });
  const employeeZip = join(root, EMPLOYEE_PACKAGE_ZIP);
  zipDirectory({ staging: stagingDirectory, name: PACKAGE_DIR, archive: employeeZip });

  const files = {
    [EMPLOYEE_PACKAGE_ZIP]: readFileSync(employeeZip),
    [name('exe')]: Buffer.alloc(4000, 'E'),
    [name('blockmap')]: Buffer.from('blockmap bytes'),
    [name('dmg')]: Buffer.alloc(3000, 'D'),
    [name('deb-amd64')]: Buffer.alloc(2000, 'A'),
    [name('deb-arm64')]: Buffer.alloc(2500, 'R'),
  };
  for (const kind of INSTALLER_ROLES.filter((role) => role !== 'blockmap')) {
    const fileName = name(kind);
    const bytes = files[fileName];
    files[desktopReceiptName(fileName)] = Buffer.from(`${JSON.stringify({
      schema: DESKTOP_RECEIPT_SCHEMA,
      fileName,
      sha256: sha256(bytes),
      bytes: bytes.length,
      clientSecretEmbedded: false,
      ...(inPackage.some(({ role }) => role === 'xiaoyuan') && { xiaoyuanConfigEmbedded: true }),
    }, null, 2)}\n`);
  }
  const dir = join(root, 'assets');
  mkdirSync(dir);
  for (const [fileName, bytes] of Object.entries(files)) writeFileSync(join(dir, fileName), bytes);
  return { root, dir, files, name, enterprise, engineeringName };
}

/** The files of the produced zip, by path, directories left out. */
function siteFilesOf(archive) {
  const entries = readZipEntries(readFileSync(archive), { withContent: true }).filter((entry) => !entry.directory);
  return new Map(entries.map((entry) => [entry.path, Buffer.from(entry.content)]));
}

test('arguments: a tag and a fresh output are required, the token is never a parameter', () => {
  assert.deepEqual(parseArguments(['--tag', TAG, '--output', 'out', '--assets', 'assets', '--json']), {
    tag: TAG,
    output: 'out',
    assetsDir: 'assets',
    sourceReceiptPath: undefined,
    repo: undefined,
    allowEmbeddedClientSecret: false,
    json: true,
  });
  assert.equal(parseArguments(['--tag', TAG, '--output', 'out', '--allow-embedded-client-secret']).allowEmbeddedClientSecret, true);
  assert.throws(() => parseArguments(['--output', 'out']), (error) => error.code === 'BAD_ARGUMENT' && /--tag is required/u.test(error.message));
  assert.throws(() => parseArguments(['--tag', TAG]), (error) => error.code === 'BAD_ARGUMENT' && /--output is required/u.test(error.message));
  assert.throws(() => parseArguments(['--tag', TAG, '--output', 'out', '--assets', 'assets', '--source-receipt', 'receipt.json']), (error) => error.code === 'BAD_ARGUMENT' && /cannot be combined/u.test(error.message));
  assert.throws(() => parseArguments(['--tag', TAG, '--output', 'out', '--token', TOKEN]), (error) => {
    assert.equal(error.code, 'BAD_ARGUMENT');
    assert.equal(error.message.includes(TOKEN), false, 'the value after an unknown flag is never repeated back');
    return true;
  });
});

test('离线组装：通道目录收录四端安装包，保留 Windows 更新清单，校验清单与回执覆盖全部文件', async (t) => {
  const release = fakeRelease(t);
  const output = join(release.root, 'site');
  const receipt = await buildSitePackage({ tag: TAG, assetsDir: release.dir, output, releaseDate: RELEASE_DATE });
  const site = siteFilesOf(join(output, ARCHIVE));

  const feedFiles = INSTALLER_ROLES.map((kind) => `stable/${release.name(kind)}`);
  assert.deepEqual(
    [...site.keys()].sort(),
    ['SHA256SUMS', 'index.html', 'stable/latest.yml', ...feedFiles].sort(),
  );

  for (const kind of INSTALLER_ROLES) assert.deepEqual(site.get(`stable/${release.name(kind)}`), release.files[release.name(kind)], kind);

  // The updater reads this: same name, same digest, same size as the file beside it.
  const win = parseUpdateManifest(String(site.get('stable/latest.yml')), 'win32');
  assert.equal(win.version, VERSION);
  assert.equal(win.path, release.name('exe'));
  assert.equal(win.sha512, sha512Of(release.files[release.name('exe')]));
  assert.equal(win.size, release.files[release.name('exe')].length);

  // The checksum list covers every other file of the package and verifies against them.
  const sums = String(site.get('SHA256SUMS'))
    .trim()
    .split('\n')
    .map((line) => line.split('  '));
  assert.equal(sums.length, site.size - 1);
  for (const [digest, path] of sums) {
    assert.ok(site.has(path), `${path} is in the package`);
    assert.equal(digest, sha256(site.get(path)), `${path} digest`);
  }

  const html = String(site.get('index.html'));
  for (const kind of INSTALLERS) {
    const name = release.name(kind);
    assert.ok(html.includes(`href="/heluo-forge/stable/${name}"`), `${kind} is linked`);
    assert.ok(html.includes(sha256(release.files[name])), `${kind} SHA-256 is displayed`);
  }
  assert.doesNotMatch(html, /href="[^"]*\.(?:blockmap|zip|tgz)"/u);
  assert.ok(html.includes('href="/heluo-forge/SHA256SUMS"'));
  assert.match(html, /小原.*Work/u);
  assert.match(html, /小原 Code 核心能力/u);
  assert.match(html, /本站通道为 stable/u);
  assert.ok(html.includes('xattr -crs /Applications/heluo-forge-enterprise.app'));
  assert.doesNotMatch(html, /<script|<link(?! rel="icon" )|<iframe|https?:\/\/|\son[a-z]+\s*=/iu);

  assert.deepEqual(
    { ...receipt, files: receipt.files.length },
    {
      schema: 'heluo-site-package/1',
      tag: TAG,
      version: VERSION,
      channel: 'stable',
      releaseId: null,
      archive: { name: ARCHIVE, bytes: receipt.archive.bytes, sha256: receipt.archive.sha256 },
      files: site.size,
    },
  );
  assert.deepEqual(
    new Map(receipt.files.map((entry) => [entry.path, entry])),
    new Map([...site].map(([path, bytes]) => [path, { path, bytes: bytes.length, sha256: sha256(bytes) }])),
  );
  assert.equal(receipt.archive.sha256, sha256(readFileSync(join(output, ARCHIVE))));
  // The receipt beside the archive carries the digest a transfer can be checked against.
  assert.equal(readFileSync(join(output, 'heluo-forge-site-v1.2.3.receipt.json'), 'utf8'), `${JSON.stringify(receipt, null, 2)}\n`);
});

test('员工包未配置更新：没有更新源目录，安装包仍在版本目录可供人工下载', async (t) => {
  const release = fakeRelease(t, { update: false });
  const output = join(release.root, 'site');
  const receipt = await buildSitePackage({ tag: TAG, assetsDir: release.dir, output, releaseDate: RELEASE_DATE });
  const site = siteFilesOf(join(output, ARCHIVE));
  const installerDir = `v${VERSION}`;
  assert.equal(receipt.channel, null);
  assert.deepEqual(
    [...site.keys()].sort(),
    ['SHA256SUMS', 'index.html', ...INSTALLER_ROLES.map((kind) => `${installerDir}/${release.name(kind)}`)].sort(),
  );
  const html = String(site.get('index.html'));
  for (const kind of INSTALLERS) assert.ok(html.includes(`href="/heluo-forge/${installerDir}/${release.name(kind)}"`), kind);
  assert.doesNotMatch(html, /href="[^"]*\.(?:blockmap|zip|tgz)"/u);
  assert.match(html, /各平台均支持应用内检查更新，使用终端配置的更新源/u);
  assert.doesNotMatch(html, /本站通道/u);
  assert.ok(html.includes('href="/heluo-forge/SHA256SUMS"'));
  assert.doesNotMatch(html, /<script|<link(?! rel="icon" )|<iframe|https?:\/\/|\son[a-z]+\s*=/iu);
});

test('分网桌面更新源沿用同一站点通道，站点无需选择终端网络', async (t) => {
  const update = { dev: { feedUrl: 'https://dev-feed.corp.example' }, office: { feedUrl: 'https://office-feed.corp.example' }, channel: 'beta' };
  const release = fakeRelease(t, { update });
  const output = join(release.root, 'site');
  const receipt = await buildSitePackage({ tag: TAG, assetsDir: release.dir, output, releaseDate: RELEASE_DATE });
  assert.equal(receipt.channel, 'beta');
  const site = siteFilesOf(join(output, ARCHIVE));
  assert.ok(site.has('beta/latest.yml'));
  assert.doesNotMatch(String(site.get('index.html')), /corp\.example/u);
});

test('通道目录取自员工包的更新配置，与壳对同一份配置的读法一致：写 beta 就落在 beta/，不写或只写空白按 stable，写得不合规即拒绝', async (t) => {
  for (const [channel, expected] of [['beta', 'beta'], ['', 'stable'], ['   ', 'stable'], [' beta ', 'beta']]) {
    const release = fakeRelease(t, { channel });
    const output = join(release.root, 'site');
    const receipt = await buildSitePackage({ tag: TAG, assetsDir: release.dir, output, releaseDate: RELEASE_DATE });
    // The shell's own validator decides which directory a terminal asks; the feed must be where it looks.
    const file = JSON.parse(readFileSync(join(release.root, 'pkg', PACKAGE_DIR, 'enterprise-config.json'), 'utf8'));
    assert.equal(validateUpdateConfig(file.config.desktop.update, { allowInsecureHttp: true }).channel, expected);
    assert.equal(receipt.channel, expected);
    const site = siteFilesOf(join(output, ARCHIVE));
    assert.deepEqual(
      [...site.keys()].filter((path) => /^(?:beta|stable)\//u.test(path)).sort(),
      ['latest.yml', ...INSTALLER_ROLES.map(release.name)].map((path) => `${expected}/${path}`).sort(),
    );
    assert.ok(site.get('index.html').toString().includes(`href="/heluo-forge/${expected}/`));
  }

  for (const update of [
    { feedUrl: 'https://update.corp.example/heluo', channel: 'Release/../x' },
    { feedUrl: 'https://update.corp.example/heluo', channel: 'beta/other' },
    { feedUrl: 'https://update.corp.example/heluo', channel: '-beta' },
  ]) {
    const wayward = fakeRelease(t, { update });
    assert.throws(() => validateUpdateConfig(update), (error) => error?.code === 'UPDATE_CONFIG_INVALID');
    await rejects(
      buildSitePackage({ tag: TAG, assetsDir: wayward.dir, output: join(wayward.root, 'site'), releaseDate: RELEASE_DATE }),
      'PACKAGE_INCOMPLETE',
      /update channel/u,
    );
  }
  // A section of another shape, and a file that is not a well-formed enterprise configuration file, are refused alike.
  for (const [options, pattern] of [
    [{ update: 'https://update.corp.example/heluo' }, /update section that is not an object/u],
    [{ configText: '{not json' }, /enterprise configuration file \(invalid\)/u],
    [{ configText: JSON.stringify({ schema: 'heluo-enterprise-config/2', config: {} }) }, /enterprise configuration file \(schema\)/u],
  ]) {
    const wayward = fakeRelease(t, options);
    await rejects(
      buildSitePackage({ tag: TAG, assetsDir: wayward.dir, output: join(wayward.root, 'site'), releaseDate: RELEASE_DATE }),
      'PACKAGE_INCOMPLETE',
      pattern,
    );
  }
  // A well-formed file that carries no update section: the package has no feed, like a package without the file.
  const quiet = fakeRelease(t, { configText: JSON.stringify({ schema: 'heluo-enterprise-config/1', config: { iam: { authMode: 'public' } } }) });
  assert.equal((await buildSitePackage({ tag: TAG, assetsDir: quiet.dir, output: join(quiet.root, 'site'), releaseDate: RELEASE_DATE })).channel, null);

  const signed = fakeRelease(t, {
    update: { feedUrl: 'https://update.corp.example/heluo', publicKey: 'ed25519-test-public-key' },
  });
  await rejects(
    buildSitePackage({ tag: TAG, assetsDir: signed.dir, output: join(signed.root, 'site'), releaseDate: RELEASE_DATE }),
    'UPDATE_SIGNATURE_UNSUPPORTED',
    /\.sig/u,
  );
  assert.equal(existsSync(join(signed.root, 'site')), false);
});

test('站点无需独立插件包和 Windows ZIP，任一安装包、块映射或回执缺失即失败', async (t) => {
  const release = fakeRelease(t, { engineering: false, winZip: false });
  const output = join(release.root, 'site');
  await buildSitePackage({ tag: TAG, assetsDir: release.dir, output, releaseDate: RELEASE_DATE });
  const site = siteFilesOf(join(output, ARCHIVE));
  assert.equal([...site.keys()].some((path) => /\.(?:zip|tgz|receipt\.json)$/u.test(path)), false);

  const required = [...INSTALLER_ROLES.map(release.name), ...INSTALLERS.map((kind) => desktopReceiptName(release.name(kind)))];
  for (const missing of required) {
    await t.test(missing, async (t) => {
      const input = fakeRelease(t);
      rmSync(join(input.dir, missing));
      const output = join(input.root, 'site');
      await rejects(buildSitePackage({ tag: TAG, assetsDir: input.dir, output }), 'ASSET_MISSING', (message) => message.includes(missing));
      assert.equal(existsSync(output), false);
    });
  }
});

test('带小原的员工包在受限渠道下照常组装站点包，无认证站点仍然拒绝', async (t) => {
  // 小原随员工包交付时是清单里的一行（CORP-DSH-ARCH-010 §6.3），不是独立资产。它的连接配置是私有的：
  // 无认证站点不放；受限渠道与内嵌密钥共用同一个开关。
  const inPackage = [{ role: 'xiaoyuan', name: '@heluo/forge-plugin-xiaoyuan', version: VERSION, fileName: 'heluo-forge-plugin-xiaoyuan-1.2.3.tgz', bytes: Buffer.from('xiaoyuan tarball bytes') }];
  const restricted = fakeRelease(t, { inPackage });
  const receipt = await buildSitePackage({
    tag: TAG, assetsDir: restricted.dir, output: join(restricted.root, 'site'), releaseDate: RELEASE_DATE, allowEmbeddedClientSecret: true,
  });
  assert.equal(receipt.tag, TAG);

  const open = fakeRelease(t, { inPackage });
  await rejects(
    buildSitePackage({ tag: TAG, assetsDir: open.dir, output: join(open.root, 'site'), releaseDate: RELEASE_DATE }),
    'PRIVATE_XIAOYUAN_CONFIG_EMBEDDED',
    /draft-only/u,
  );
  assert.equal(existsSync(join(open.root, 'site')), false);
});

test('离线组装的失败关闭：输出已存在、包不对版、包不可读，都不写出任何东西', async (t) => {
  // An output that already exists is never written into.
  const exists = fakeRelease(t);
  const output = join(exists.root, 'site');
  mkdirSync(output);
  writeFileSync(join(output, 'operator-file.txt'), 'keep');
  await rejects(buildSitePackage({ tag: TAG, assetsDir: exists.dir, output, releaseDate: RELEASE_DATE }), 'OUTPUT_EXISTS', /already exists/u);
  assert.deepEqual(readdirSync(output), ['operator-file.txt']);

  // A package of another tag is consistent with itself and would otherwise ship the wrong version.
  const other = fakeRelease(t, { manifest: { schema: 'heluo-employee-package/1', tag: 'v1.2.2', version: '1.2.2', packages: [] } });
  await rejects(buildSitePackage({ tag: TAG, assetsDir: other.dir, output: join(other.root, 'site'), releaseDate: RELEASE_DATE }), 'PACKAGE_TAG_MISMATCH', /v1\.2\.2/u);

  // A package that embeds a client secret cannot be placed on an unauthenticated HTTP site.
  const embedded = fakeRelease(t, {
    manifest: {
      schema: 'heluo-employee-package/1',
      tag: TAG,
      version: VERSION,
      clientSecretEmbedded: true,
      packages: [{ role: 'enterprise', name: '@heluo/forge-enterprise-bundle', version: VERSION, file: `enterprise-plugin/heluo-forge-enterprise-bundle-${VERSION}.tgz`, sha256: '0'.repeat(64) }],
    },
  });
  await rejects(buildSitePackage({ tag: TAG, assetsDir: embedded.dir, output: join(embedded.root, 'site'), releaseDate: RELEASE_DATE }), 'CLIENT_SECRET_EMBEDDED', /clientSecretEmbedded/u);
  assert.equal(existsSync(join(embedded.root, 'site')), false);

  // A secret of another extension keeps the package off such a site too: the IAM
  // client secret's flag alone says nothing about it.
  const otherSecret = fakeRelease(t, {
    engineering: false,
    manifest: {
      schema: 'heluo-employee-package/1',
      tag: TAG,
      version: VERSION,
      clientSecretEmbedded: false,
      secretEmbedded: true,
      deliveredSecrets: ['xiaoyuan.dev.pulsarToken'],
      packages: [{ role: 'enterprise', name: '@heluo/forge-enterprise-bundle', version: `${VERSION}-corp.1`, file: `enterprise-plugin/heluo-forge-enterprise-bundle-${VERSION}-corp.1.tgz`, sha256: sha256(Buffer.from('enterprise tarball bytes')) }],
    },
  });
  await rejects(buildSitePackage({ tag: TAG, assetsDir: otherSecret.dir, output: join(otherSecret.root, 'site'), releaseDate: RELEASE_DATE }), 'CLIENT_SECRET_EMBEDDED', /secretEmbedded: true/u);
  assert.equal(existsSync(join(otherSecret.root, 'site')), false);

  // Missing or non-boolean flags fail closed; the general flag may be absent, as it is in a package built before it.
  const onlyPackage = { role: 'enterprise', name: '@heluo/forge-enterprise-bundle', version: `${VERSION}-corp.1`, file: `enterprise-plugin/heluo-forge-enterprise-bundle-${VERSION}-corp.1.tgz`, sha256: sha256(Buffer.from('enterprise tarball bytes')) };
  for (const flags of [{ clientSecretEmbedded: undefined }, { clientSecretEmbedded: 'false' }, { clientSecretEmbedded: 0 }, { clientSecretEmbedded: false, secretEmbedded: 'false' }, { clientSecretEmbedded: false, secretEmbedded: 0 }]) {
    const missingFlag = fakeRelease(t, {
      engineering: false,
      manifest: { schema: 'heluo-employee-package/1', tag: TAG, version: VERSION, ...flags, packages: [onlyPackage] },
    });
    await rejects(buildSitePackage({ tag: TAG, assetsDir: missingFlag.dir, output: join(missingFlag.root, 'site'), releaseDate: RELEASE_DATE }), 'PACKAGE_INCOMPLETE', /boolean clientSecretEmbedded and secretEmbedded/u);
    assert.equal(existsSync(join(missingFlag.root, 'site')), false);
  }

  // Client secret files inside enterprise-plugin/ are rejected even if manifest claims clientSecretEmbedded: false.
  for (const secretFile of ['iam-client-secret.txt', 'client-secret.json']) {
    const smuggled = fakeRelease(t, { extraEnterpriseFiles: { [secretFile]: 'secret-material' } });
    await rejects(buildSitePackage({ tag: TAG, assetsDir: smuggled.dir, output: join(smuggled.root, 'site'), releaseDate: RELEASE_DATE }), 'CLIENT_SECRET_EMBEDDED', /client secret files/u);
    assert.equal(existsSync(join(smuggled.root, 'site')), false);
  }
  // So is a secrets directory, whatever the flags say: it is where a current package keeps its secrets.
  for (const extra of [
    { 'secrets/secrets-delivery.json': '{"schema":"heluo-secrets-delivery/1","secrets":[]}' },
    { 'secrets/xiaoyuan-dev-pulsar-token.txt': 'ciphertext' },
  ]) {
    const smuggled = fakeRelease(t, { extraPackageFiles: extra });
    await rejects(buildSitePackage({ tag: TAG, assetsDir: smuggled.dir, output: join(smuggled.root, 'site'), releaseDate: RELEASE_DATE }), 'CLIENT_SECRET_EMBEDDED', /carries secret files under secrets\//u);
    assert.equal(existsSync(join(smuggled.root, 'site')), false);
  }

  // Independent employee package has clientSecretEmbedded: false, while one desktop lane rebuilt with clientSecretEmbedded: true.
  const desktopEmbedded = fakeRelease(t, {
    engineering: false,
    manifest: {
      schema: 'heluo-employee-package/1',
      tag: TAG,
      version: VERSION,
      clientSecretEmbedded: false,
      packages: [{ role: 'enterprise', name: '@heluo/forge-enterprise-bundle', version: `${VERSION}-corp.1`, file: `enterprise-plugin/heluo-forge-enterprise-bundle-${VERSION}-corp.1.tgz`, sha256: sha256(Buffer.from('enterprise tarball bytes')) }],
    },
  });
  const exeEmbeddedName = desktopEmbedded.name('exe');
  writeFileSync(join(desktopEmbedded.dir, desktopReceiptName(exeEmbeddedName)), JSON.stringify({
    schema: DESKTOP_RECEIPT_SCHEMA,
    fileName: exeEmbeddedName,
    sha256: sha256(desktopEmbedded.files[exeEmbeddedName]),
    bytes: desktopEmbedded.files[exeEmbeddedName].length,
    clientSecretEmbedded: true,
  }));
  await rejects(buildSitePackage({ tag: TAG, assetsDir: desktopEmbedded.dir, output: join(desktopEmbedded.root, 'site'), releaseDate: RELEASE_DATE }), 'CLIENT_SECRET_EMBEDDED', /clientSecretEmbedded/u);
  assert.equal(existsSync(join(desktopEmbedded.root, 'site')), false);
  // Consistency between employee manifest and desktop receipt is still enforced when embedded secrets are opted in.
  await rejects(
    buildSitePackage({
      tag: TAG,
      assetsDir: desktopEmbedded.dir,
      output: join(desktopEmbedded.root, 'site-mismatch'),
      releaseDate: RELEASE_DATE,
      allowEmbeddedClientSecret: true,
    }),
    'ASSET_MISMATCH',
    /secret status does not match the delivery policy/u,
  );
  // A desktop lane that reports another extension's secret is judged by that too.
  const desktopOtherSecret = fakeRelease(t, {
    engineering: false,
    manifest: { schema: 'heluo-employee-package/1', tag: TAG, version: VERSION, clientSecretEmbedded: false, packages: [onlyPackage] },
  });
  const otherSecretExe = desktopOtherSecret.name('exe');
  writeFileSync(join(desktopOtherSecret.dir, desktopReceiptName(otherSecretExe)), JSON.stringify({
    schema: DESKTOP_RECEIPT_SCHEMA,
    fileName: otherSecretExe,
    sha256: sha256(desktopOtherSecret.files[otherSecretExe]),
    bytes: desktopOtherSecret.files[otherSecretExe].length,
    clientSecretEmbedded: false,
    secretEmbedded: true,
  }));
  await rejects(buildSitePackage({ tag: TAG, assetsDir: desktopOtherSecret.dir, output: join(desktopOtherSecret.root, 'site'), releaseDate: RELEASE_DATE }), 'CLIENT_SECRET_EMBEDDED', /secretEmbedded: true/u);
  await rejects(
    buildSitePackage({ tag: TAG, assetsDir: desktopOtherSecret.dir, output: join(desktopOtherSecret.root, 'site-mismatch'), releaseDate: RELEASE_DATE, allowEmbeddedClientSecret: true }),
    'ASSET_MISMATCH',
    /secret status does not match the delivery policy/u,
  );
  // A receipt that contradicts itself is not a statement about anything.
  const contradicting = fakeRelease(t, { engineering: false, manifest: { schema: 'heluo-employee-package/1', tag: TAG, version: VERSION, clientSecretEmbedded: false, secretEmbedded: false, packages: [onlyPackage] } });
  const contradictingExe = contradicting.name('exe');
  writeFileSync(join(contradicting.dir, desktopReceiptName(contradictingExe)), JSON.stringify({
    schema: DESKTOP_RECEIPT_SCHEMA,
    fileName: contradictingExe,
    sha256: sha256(contradicting.files[contradictingExe]),
    bytes: contradicting.files[contradictingExe].length,
    clientSecretEmbedded: true,
    secretEmbedded: false,
  }));
  await rejects(
    buildSitePackage({ tag: TAG, assetsDir: contradicting.dir, output: join(contradicting.root, 'site'), releaseDate: RELEASE_DATE, allowEmbeddedClientSecret: true }),
    'ASSET_MISMATCH',
    /embeds the IAM client secret and no secret/u,
  );

  // Explicit opt-in allows building a site package from embedded-secret artifacts for internal draft use.
  const embeddedAllowed = fakeRelease(t, {
    engineering: false,
    manifest: {
      schema: 'heluo-employee-package/1',
      tag: TAG,
      version: VERSION,
      clientSecretEmbedded: true,
      packages: [{ role: 'enterprise', name: '@heluo/forge-enterprise-bundle', version: `${VERSION}-corp.1`, file: `enterprise-plugin/heluo-forge-enterprise-bundle-${VERSION}-corp.1.tgz`, sha256: sha256(Buffer.from('enterprise tarball bytes')) }],
    },
    extraEnterpriseFiles: { 'iam-client-secret.txt': 'synthetic-client-secret' },
  });
  for (const role of ['exe', 'dmg', 'deb-amd64', 'deb-arm64']) {
    const fileName = embeddedAllowed.name(role);
    writeFileSync(join(embeddedAllowed.dir, desktopReceiptName(fileName)), JSON.stringify({
      schema: DESKTOP_RECEIPT_SCHEMA,
      fileName,
      sha256: sha256(embeddedAllowed.files[fileName]),
      bytes: embeddedAllowed.files[fileName].length,
      clientSecretEmbedded: true,
    }));
  }
  const allowedReceipt = await buildSitePackage({
    tag: TAG,
    assetsDir: embeddedAllowed.dir,
    output: join(embeddedAllowed.root, 'site-allowed'),
    releaseDate: RELEASE_DATE,
    allowEmbeddedClientSecret: true,
  });
  assert.equal(allowedReceipt.archive.name, `heluo-forge-site-${TAG}.zip`);
  assert.equal(existsSync(join(embeddedAllowed.root, 'site-allowed', `heluo-forge-site-${TAG}.zip`)), true);

  const privateWindows = fakeRelease(t);
  const privateReceiptPath = join(privateWindows.dir, desktopReceiptName(privateWindows.name('exe')));
  const privateReceipt = JSON.parse(readFileSync(privateReceiptPath, 'utf8'));
  writeFileSync(privateReceiptPath, JSON.stringify({ ...privateReceipt, xiaoyuanConfigEmbedded: true }));
  await rejects(buildSitePackage({
    tag: TAG, assetsDir: privateWindows.dir, output: join(privateWindows.root, 'site'), releaseDate: RELEASE_DATE,
    allowEmbeddedClientSecret: true,
  }), 'PACKAGE_INCOMPLETE', /Xiaoyuan delivery/u);

  // A package that declares no install unit names nothing this package can publish.
  const bare = fakeRelease(t, { manifest: { schema: 'heluo-employee-package/1', tag: TAG, version: VERSION, clientSecretEmbedded: false, packages: [] } });
  await rejects(buildSitePackage({ tag: TAG, assetsDir: bare.dir, output: join(bare.root, 'site'), releaseDate: RELEASE_DATE }), 'PACKAGE_INCOMPLETE', /enterprise/u);

  // The employee package is not a zip.
  const broken = fakeRelease(t);
  writeFileSync(join(broken.dir, EMPLOYEE_PACKAGE_ZIP), 'not a zip');
  await rejects(buildSitePackage({ tag: TAG, assetsDir: broken.dir, output: join(broken.root, 'site'), releaseDate: RELEASE_DATE }), 'ARCHIVE_INVALID', /zip/u);

  // A tarball of an extension on the release is refused, whether or not the package carries that
  // extension: an extension reaches a terminal only inside the package.
  const carried = fakeRelease(t);
  writeFileSync(join(carried.dir, carried.engineeringName), 'engineering tarball bytes');
  await rejects(buildSitePackage({ tag: TAG, assetsDir: carried.dir, output: join(carried.root, 'site'), releaseDate: RELEASE_DATE }), 'ASSET_UNEXPECTED', /engineering/u);
  const undeclared = fakeRelease(t, { engineering: false });
  writeFileSync(join(undeclared.dir, undeclared.engineeringName), 'engineering tarball bytes');
  await rejects(buildSitePackage({ tag: TAG, assetsDir: undeclared.dir, output: join(undeclared.root, 'site'), releaseDate: RELEASE_DATE }), 'ASSET_UNEXPECTED', /engineering/u);
  const otherExtension = fakeRelease(t);
  const skillsManager = 'heluo-forge-plugin-skills-manager-1.2.3.tgz';
  writeFileSync(join(otherExtension.dir, skillsManager), 'skill manager tarball bytes');
  await rejects(buildSitePackage({ tag: TAG, assetsDir: otherExtension.dir, output: join(otherExtension.root, 'site'), releaseDate: RELEASE_DATE }), 'ASSET_UNEXPECTED', /skills-manager/u);
  // The install unit too: no plugin tarball is an asset of the draft, whichever lane put it there.
  const base = fakeRelease(t);
  writeFileSync(join(base.dir, base.enterprise), 'enterprise tarball bytes');
  await rejects(buildSitePackage({ tag: TAG, assetsDir: base.dir, output: join(base.root, 'site'), releaseDate: RELEASE_DATE }), 'ASSET_UNEXPECTED', /enterprise-bundle/u);

  // A package that disagrees with itself: the copy inside is not what its manifest's digest describes.
  const tampered = fakeRelease(t, { packageCopy: Buffer.from('another build of the enterprise tarball') });
  await rejects(buildSitePackage({ tag: TAG, assetsDir: tampered.dir, output: join(tampered.root, 'site'), releaseDate: RELEASE_DATE }), 'PACKAGE_INCOMPLETE', /digest describes/u);

  // A manifest without a usable digest of its tarball.
  const vague = fakeRelease(t, { digest: 'not-a-digest' });
  await rejects(buildSitePackage({ tag: TAG, assetsDir: vague.dir, output: join(vague.root, 'site'), releaseDate: RELEASE_DATE }), 'PACKAGE_INCOMPLETE', /SHA-256/u);

  // The assets directory is not there.
  const nowhere = fakeRelease(t);
  await rejects(buildSitePackage({ tag: TAG, assetsDir: join(nowhere.root, 'nope'), output: join(nowhere.root, 'site') }), 'ASSETS_INVALID', /assets/u);

  for (const tag of ['1.2.3', 'v1.2.3-corp.1', 'main']) {
    const release = fakeRelease(t);
    await rejects(buildSitePackage({ tag, assetsDir: release.dir, output: join(release.root, 'site'), releaseDate: RELEASE_DATE }), 'TAG_INVALID', /tag/u);
    assert.equal(existsSync(join(release.root, 'site')), false);
  }
});

test('四端安装包的回执独立校验摘要、大小、结构与密钥状态', async (t) => {
  for (const role of INSTALLERS) {
    await t.test(role, async (t) => {
      const release = fakeRelease(t);
      const path = join(release.dir, desktopReceiptName(release.name(role)));
      const original = JSON.parse(readFileSync(path, 'utf8'));
      const output = join(release.root, 'site');
      for (const [fields, code] of [
        [{ sha256: 'f'.repeat(64) }, 'ASSET_MISMATCH'],
        [{ bytes: original.bytes + 1 }, 'ASSET_MISMATCH'],
        [{ fileName: 'other-installer' }, 'PACKAGE_INCOMPLETE'],
        [{ clientSecretEmbedded: true }, 'CLIENT_SECRET_EMBEDDED'],
      ]) {
        writeFileSync(path, JSON.stringify({ ...original, ...fields }));
        await rejects(buildSitePackage({ tag: TAG, assetsDir: release.dir, output }), code);
        assert.equal(existsSync(output), false);
      }
    });
  }
});

test('打包失败时不留半成品：输出目录与临时目录都不出现', async (t) => {
  const release = fakeRelease(t);
  const output = join(release.root, 'site');
  await rejects(buildSitePackage({ tag: TAG, assetsDir: release.dir, output, releaseDate: RELEASE_DATE, zipCommand: join(release.root, 'missing', 'zip') }), 'ARCHIVE_FAILED', /zip/u);
  assert.equal(existsSync(output), false);
  assert.deepEqual(readdirSync(release.root).filter((name) => name.startsWith('.')), [], 'the scratch directory beside the output is removed');
});

/** An in-memory GitHub: the small REST surface the site builder uses. Every request is recorded. */
function fakeGitHub({ releases = [], faults = {} } = {}) {
  const calls = [];
  const json = (status, data) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
  const fetchImpl = async (url, init = {}) => {
    const parsed = new URL(url);
    calls.push({ path: parsed.pathname, authorization: init.headers?.authorization, accept: init.headers?.accept });
    if (faults.lookup !== undefined) return json(faults.lookup, { message: `Forbidden for ${TOKEN}` });
    if (/\/releases$/u.test(parsed.pathname)) return json(200, releases);
    const release = /\/releases\/(\d+)$/u.exec(parsed.pathname);
    if (release !== null) {
      const found = releases.find((item) => item.id === Number(release[1]));
      return found === undefined ? json(404, { message: 'Not Found' }) : json(200, found);
    }
    const asset = /\/releases\/assets\/(\d+)$/u.exec(parsed.pathname);
    if (asset !== null) {
      const found = releases.flatMap((release) => release.assets).find((item) => item.id === Number(asset[1]));
      if (found === undefined) return json(404, { message: 'Not Found' });
      return new Response(faults.body?.(found) ?? found.bytes, { status: 200 });
    }
    return json(404, { message: 'Not Found' });
  };
  return { calls, fetchImpl };
}

/** The draft as GitHub lists it: every asset with the id, size and API URL of a real listing. */
function draftOf(release, { draft = true, drop = [], extraAssets = [] } = {}) {
  let id = 100;
  const assets = Object.entries(release.files)
    .filter(([name]) => !drop.includes(name))
    .map(([name, bytes]) => {
      id += 1;
      return { id, name, size: bytes.length, url: `${API}/repos/${REPO}/releases/assets/${id}`, bytes };
    });
  return { id: 7, tag_name: TAG, draft, published_at: null, assets: [...assets, ...extraAssets] };
}

test('从草稿 Release 取件：每个产物按名字取、按 Release 报告的大小核对，回执带 Release id，令牌只发给 API', async (t) => {
  const release = fakeRelease(t);
  // The site archive of an earlier run of this tag, and something an operator put there, are not inputs.
  const stale = [
    { id: 1, name: ARCHIVE, size: 3, url: `${API}/repos/${REPO}/releases/assets/1`, bytes: Buffer.from('old') },
    { id: 2, name: 'operator-notes.txt', size: 1, url: `${API}/x`, bytes: Buffer.from('x') },
  ];
  const github = fakeGitHub({ releases: [draftOf(release, { extraAssets: stale })] });
  const output = join(release.root, 'site');
  const receipt = await buildSitePackage({ tag: TAG, repo: REPO, token: TOKEN, apiBase: API, fetchImpl: github.fetchImpl, output, releaseDate: RELEASE_DATE });

  assert.equal(receipt.releaseId, 7);
  const site = siteFilesOf(join(output, ARCHIVE));
  assert.equal(site.has(ARCHIVE), false);
  assert.equal(site.has('operator-notes.txt'), false);
  const installed = [...site.values()];
  for (const kind of INSTALLER_ROLES) {
    const bytes = release.files[release.name(kind)];
    assert.equal(installed.some((content) => Buffer.compare(content, bytes) === 0), true, `${kind} came from the draft`);
  }
  assert.equal(github.calls.length, 2 + INSTALLER_ROLES.length + INSTALLERS.length, 'one lookup, employee ZIP, installers, blockmap and installer receipts');
  for (const call of github.calls) {
    assert.equal(call.authorization, `Bearer ${TOKEN}`);
    assert.equal(call.path.startsWith(`/repos/${REPO}/releases`), true);
  }
  assert.equal(JSON.stringify(receipt).includes(TOKEN), false);
});

function boundDraftOf(release, amendReceipt = (receipt) => receipt) {
  const draft = draftOf(release);
  const employeeSource = employeeSourceOf(draft);
  const blockmapName = release.name('blockmap');
  const blockmapBytes = release.files[blockmapName];
  for (const asset of draft.assets) {
    if (!asset.name.endsWith('.receipt.json')) continue;
    const receipt = { ...JSON.parse(asset.bytes), employeeSource: { ...employeeSource } };
    if (receipt.fileName === release.name('exe')) {
      receipt.blockmap = { fileName: blockmapName, bytes: blockmapBytes.length, sha256: sha256(blockmapBytes) };
    }
    asset.bytes = Buffer.from(JSON.stringify(amendReceipt(receipt)));
    asset.size = asset.bytes.length;
  }
  return draft;
}

function employeeSourceOf(draft) {
  const employee = draft.assets.find(({ name }) => name === EMPLOYEE_PACKAGE_ZIP);
  return { releaseId: draft.id, sourceAssetId: employee.id, archiveSha256: sha256(employee.bytes) };
}

function runBoundSiteBuild(release, draft, github, { overrides = {} } = {}) {
  const employee = draft.assets.find(({ name }) => name === EMPLOYEE_PACKAGE_ZIP);
  const sourceReceiptPath = join(release.root, 'employee-source-receipt.json');
  writeFileSync(sourceReceiptPath, JSON.stringify({ ...employeeSourceOf(draft), ...overrides }));
  const output = join(release.root, 'site');
  const result = runCli({
    argv: ['--tag', TAG, '--repo', REPO, '--source-receipt', sourceReceiptPath, '--output', output],
    env: { GH_TOKEN: TOKEN },
    apiBase: API,
    fetchImpl: github.fetchImpl,
  });
  return { employee, output, result };
}

test('来源回执固定草稿快照，站点只下载一次员工 ZIP 并复用通过摘要校验的字节', async (t) => {
  const release = fakeRelease(t);
  const draft = boundDraftOf(release);
  // A tag lookup would return this other draft of the same tag first.
  const github = fakeGitHub({ releases: [{ id: 6, tag_name: TAG, draft: true, assets: [] }, draft] });
  const { employee, output, result } = runBoundSiteBuild(release, draft, github);
  const receipt = await result;
  assert.equal(receipt.releaseId, draft.id);
  assert.deepEqual(receipt.employeeSource, employeeSourceOf(draft));
  assert.deepEqual(JSON.parse(readFileSync(join(output, ARCHIVE.replace(/\.zip$/u, '.receipt.json')), 'utf8')).employeeSource, receipt.employeeSource);
  const paths = github.calls.map(({ path }) => path);
  assert.deepEqual(paths.slice(0, 2), [
    `/repos/${REPO}/releases/${draft.id}`,
    `/repos/${REPO}/releases/assets/${employee.id}`,
  ]);
  const siteAssets = INSTALLER_ROLES.map((role) => draft.assets.find(({ name }) => name === release.name(role)));
  const desktopReceipts = INSTALLERS.map((role) => draft.assets.find(({ name }) => name === desktopReceiptName(release.name(role))));
  assert.deepEqual(
    paths.slice(1).sort(),
    [employee, ...siteAssets, ...desktopReceipts].map(({ id }) => `/repos/${REPO}/releases/assets/${id}`).sort(),
  );
  const site = siteFilesOf(join(output, ARCHIVE));
  for (const { name, bytes } of siteAssets) assert.deepEqual(site.get(`stable/${name}`), bytes);
});

test('来源回执的 ID 或 ZIP 字节变化时拒绝组装站点，其他资产未读取', async (t) => {
  const cases = [
    { name: 'wrong Release ID', overrides: { releaseId: 6 }, code: 'RELEASE_MISSING' },
    { name: 'wrong employee asset ID', overrides: { sourceAssetId: 99 }, code: 'SOURCE_ASSET_INVALID' },
    { name: 'same size, changed ZIP bytes', faults: { body: ({ bytes }) => Buffer.alloc(bytes.length) }, code: 'ASSET_DIGEST_MISMATCH', readZip: true },
    { name: 'verified ZIP contains a secret file', extraEnterpriseFiles: { 'iam-client-secret.txt': 'synthetic' }, code: 'CLIENT_SECRET_EMBEDDED', readZip: true },
  ];
  for (const { name, overrides, faults, code, readZip, extraEnterpriseFiles } of cases) {
    await t.test(name, async (t) => {
      const release = fakeRelease(t, { extraEnterpriseFiles });
      const draft = draftOf(release);
      const github = fakeGitHub({ releases: [draft], faults });
      const { employee, output, result } = runBoundSiteBuild(release, draft, github, { overrides });
      await rejects(result, code);
      assert.deepEqual(github.calls.map(({ path }) => path), [
        `/repos/${REPO}/releases/${overrides?.releaseId ?? draft.id}`,
        ...(readZip ? [`/repos/${REPO}/releases/assets/${employee.id}`] : []),
      ]);
      assert.equal(existsSync(output), false);
    });
  }
});

test('站点拒绝旧员工包生成的桌面产物和不匹配的 Windows blockmap', async (t) => {
  const cases = [
    ['desktop receipt missing employeeSource', 'exe', 'employeeSource', undefined, /employee source/u],
    ['DMG receipt from another employee ZIP asset', 'dmg', 'employeeSource', { sourceAssetId: 999 }, /employee source/u],
    ['amd64 DEB receipt from another draft', 'deb-amd64', 'employeeSource', { releaseId: 999 }, /employee source/u],
    ['arm64 DEB receipt from another employee ZIP digest', 'deb-arm64', 'employeeSource', { archiveSha256: '0'.repeat(64) }, /employee source/u],
    ['Windows EXE receipt missing blockmap', 'exe', 'blockmap', undefined, /blockmap/u],
    ['Windows EXE receipt binds another blockmap digest', 'exe', 'blockmap', { sha256: '0'.repeat(64) }, /blockmap/u],
  ];
  for (const [description, role, key, fields, errorMessage] of cases) {
    await t.test(description, async (t) => {
      const release = fakeRelease(t);
      const draft = boundDraftOf(release, (receipt) => {
        if (receipt.fileName !== release.name(role)) return receipt;
        return { ...receipt, [key]: fields === undefined ? undefined : { ...receipt[key], ...fields } };
      });
      const github = fakeGitHub({ releases: [draft] });
      const { output, result } = runBoundSiteBuild(release, draft, github);
      await rejects(result, 'ASSET_MISMATCH', errorMessage);
      assert.equal(existsSync(output), false);
    });
  }
});

test('站点包解压后人人可读：下载时落盘的 0600 与部署机的 umask 都不带进包，文件 0644、目录 0755，nginx 的工作进程读得到', async (t) => {
  const assertModes = (archive) => {
    const entries = readZipEntries(readFileSync(archive));
    assert.ok(entries.length >= 6, 'the archive lists the site');
    assert.ok(entries.some((entry) => entry.directory), 'the archive lists directories');
    for (const entry of entries) {
      assert.equal(entry.mode, entry.directory ? '0755' : '0644', `${entry.path} would unzip as ${entry.mode}`);
    }
  };

  // From the draft: every download lands as 0600.
  const release = fakeRelease(t);
  const github = fakeGitHub({ releases: [draftOf(release)] });
  const output = join(release.root, 'site');
  await buildSitePackage({ tag: TAG, repo: REPO, token: TOKEN, apiBase: API, fetchImpl: github.fetchImpl, output, releaseDate: RELEASE_DATE });
  assertModes(join(output, ARCHIVE));

  // From a directory, under a umask that strips group and other from everything new.
  const local = fakeRelease(t);
  const cramped = spawnSync('sh', ['-c', 'umask 077 && exec "$0" "$@"', process.execPath, SCRIPT, '--tag', TAG, '--output', join(local.root, 'site'), '--assets', local.dir], { encoding: 'utf8' });
  assert.equal(cramped.status, 0, cramped.stderr);
  assertModes(join(local.root, 'site', ARCHIVE));
});

test('草稿 Release 的失败关闭：没有 Release、已发布、令牌缺失、缺产物、下载大小不符、查询失败', async (t) => {
  const build = (release, github, overrides = {}) =>
    buildSitePackage({ tag: TAG, repo: REPO, token: TOKEN, apiBase: API, fetchImpl: github.fetchImpl, output: join(release.root, 'site'), releaseDate: RELEASE_DATE, ...overrides });

  const absent = fakeRelease(t);
  await rejects(build(absent, fakeGitHub({ releases: [] })), 'RELEASE_MISSING', /no Release/u);

  const published = fakeRelease(t);
  await rejects(build(published, fakeGitHub({ releases: [draftOf(published, { draft: false })] })), 'RELEASE_PUBLISHED', /published/u);

  const timestamped = fakeRelease(t);
  const contradictory = draftOf(timestamped);
  contradictory.published_at = '2026-12-12T00:00:00Z';
  await rejects(build(timestamped, fakeGitHub({ releases: [contradictory] })), 'RELEASE_PUBLISHED');

  const tokenless = fakeRelease(t);
  await rejects(build(tokenless, fakeGitHub({ releases: [draftOf(tokenless)] }), { token: '' }), 'TOKEN_MISSING', /GH_TOKEN/u);

  const dropped = fakeRelease(t);
  await rejects(build(dropped, fakeGitHub({ releases: [draftOf(dropped, { drop: [dropped.name('blockmap')] })] })), 'ASSET_MISSING', /blockmap/u);

  // The download returned other bytes than the Release reports: whatever it was, it is not the attached asset.
  const truncated = fakeRelease(t);
  await rejects(
    build(truncated, fakeGitHub({ releases: [draftOf(truncated)], faults: { body: (asset) => asset.bytes.subarray(0, asset.bytes.length - 1) } })),
    'ASSET_DOWNLOAD_MISMATCH',
    /bytes/u,
  );
  assert.equal(existsSync(join(truncated.root, 'site')), false);

  // A failed lookup reports the class and the status only: the API's message can echo the token.
  const forbidden = fakeRelease(t);
  await rejects(build(forbidden, fakeGitHub({ releases: [draftOf(forbidden)], faults: { lookup: 403 } })), 'RELEASE_LOOKUP_FAILED', (message) => message.includes(TOKEN) === false && /HTTP 403/u.test(message));

  const unreachable = fakeRelease(t);
  await rejects(
    build(unreachable, { fetchImpl: async () => { throw new Error(`socket hang up ${TOKEN}`); } }),
    'GITHUB_UNREACHABLE',
    (message) => message.includes(TOKEN) === false,
  );
});

test('CLI：--json 把回执写到标准输出；失败时退出码为 1、原因在标准错误、不写盘', async (t) => {
  const release = fakeRelease(t);
  let stdout = '';
  const receipt = await runCli({ argv: ['--tag', TAG, '--output', join(release.root, 'cli'), '--assets', release.dir, '--json'], stdout: { write: (text) => (stdout += text) }, env: {} });
  assert.equal(stdout, `${JSON.stringify(receipt, null, 2)}\n`);
  assert.equal(receipt.tag, TAG);

  const failed = spawnSync(process.execPath, [SCRIPT, '--tag', TAG, '--output', join(release.root, 'cli-2'), '--assets', join(release.root, 'nope')], { encoding: 'utf8' });
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /^ASSETS_INVALID: /mu);
  assert.equal(existsSync(join(release.root, 'cli-2')), false);
});

/** Kept pure so the mutations below prove each agreement fails on its own. */
const DESKTOP_LANES = ['build-desktop-macos-arm64', 'build-desktop-windows-x64', 'build-desktop-linux-x64-deb', 'build-desktop-linux-arm64-deb'];
const SITE_NEEDS = ['build-employee-bundle', ...DESKTOP_LANES];

function siteJobProblems(workflow) {
  const problems = [];
  const jobBlock = (text, jobId) => {
    const start = text.indexOf(`\n  ${jobId}:\n`);
    if (start === -1) return '';
    const rest = text.slice(start + 1);
    const next = rest.slice(1).search(/\n  [a-zA-Z0-9_-]+:\n/u);
    return next === -1 ? rest : rest.slice(0, next + 1);
  };
  const employee = jobBlock(workflow, 'build-employee-bundle');
  if (!/--prune-site-package/u.test(employee)) problems.push('replacing the employee ZIP must invalidate the previous site assets');
  const windows = jobBlock(workflow, 'build-desktop-windows-x64');
  const blockmapMove = /mv "\$RUNNER_TEMP\/dist\/"heluo-forge-enterprise-\*-setup-\*\.exe\.blockmap "\$RUNNER_TEMP\/upload\/"/u;
  if (!blockmapMove.test(windows)) problems.push('build-desktop-windows-x64 must move the installer blockmap to the upload directory beside the installer');
  for (const lane of DESKTOP_LANES) {
    const block = jobBlock(workflow, lane);
    const receipt = block.split('node scripts/write-desktop-receipt.mjs ')[1]?.split('      - name:')[0];
    if (!receipt?.includes('--employee-manifest "$STAGED_DIR/resources/enterprise-assets/employee-manifest.json"')) {
      problems.push(`${lane} receipts must read the staged manifest with Xiaoyuan delivery`);
    }
    const write = /node scripts\/write-desktop-receipt\.mjs \\\n {12}--source-receipt "\$RUNNER_TEMP\/employee-handoff\/employee-source-receipt\.json"/u;
    if (!write.test(block) || block.search(write) > block.indexOf('node scripts/upload-draft-release.mjs')) {
      problems.push(`${lane} must write per-artifact receipts bound to the employee source before uploading`);
    }
  }
  const site = jobBlock(workflow, 'build-download-site');
  if (site === '') problems.push('missing job build-download-site');
  const needs = /^ {4}needs: \[([^\]]+)\]$/mu.exec(site)?.[1].split(',').map((job) => job.trim());
  if (needs?.length !== SITE_NEEDS.length || !SITE_NEEDS.every((job) => needs.includes(job))) {
    problems.push(`site needs: [${SITE_NEEDS.join(', ')}]`);
  }
  if (/^ {4}if:/mu.test(site)) {
    problems.push('site must always run without an if condition');
  }
  if (!/^ {4}environment: release-bundle$/mu.test(site)) problems.push('site environment: release-bundle');
  if (!/persist-credentials: false/u.test(site)) problems.push('site checkout must set persist-credentials: false');
  const download = /- name: Download the employee source receipt\n +uses: actions\/download-artifact@[^\n]+\n +with:\n +name: employee-source-receipt\n +path: \$\{\{ runner\.temp \}\}\/employee-handoff/u;
  const build = /node scripts\/build-site-package\.mjs \\\n {12}--tag "\$GITHUB_REF_NAME" \\\n {12}--repo "\$GITHUB_REPOSITORY" \\\n {12}--source-receipt "\$RUNNER_TEMP\/employee-handoff\/employee-source-receipt\.json" \\\n {12}--output "\$RUNNER_TEMP\/site" \\\n {12}"\$\{site_options\[@\]\}" \\\n {12}--json > "\$RUNNER_TEMP\/site-package\.json"/u;
  if (!download.test(site) || site.search(download) > site.search(build) || !build.test(site)) problems.push('site must download and use the employee source receipt when building the package');
  if (!/release_id=\$\{releaseId\}/u.test(site)) problems.push('site must pass the Release the assets were read from to the upload step');
  if (!/--expect-release-id "\$RELEASE_ID"/u.test(site)) problems.push('site must upload bound to that Release');
  const sourceOutput = /const \{ releaseId, employeeSource \} = JSON\.parse\(readFileSync\(`\$\{process\.env\.RUNNER_TEMP\}\/site-package\.json`, "utf8"\)\);.*source_asset_id=\$\{employeeSource\.sourceAssetId\}/su;
  if (!sourceOutput.test(site) || !/SOURCE_ASSET_ID: \$\{\{ steps\.site\.outputs\.source_asset_id \}\}/u.test(site)
    || !/--expect-source-asset-id "\$SOURCE_ASSET_ID" \\\n {12}--expect-source-asset-name heluo-forge-employee-assets\.zip/u.test(site)) {
    problems.push('site must upload bound to the employee ZIP asset ID from the verified site receipt');
  }
  for (const suffix of ['zip', 'receipt.json']) {
    const move = new RegExp(`mv "\\$RUNNER_TEMP\\/site\\/heluo-forge-site-\\$GITHUB_REF_NAME\\.${suffix.replace('.', '\\.')}" "\\$RUNNER_TEMP\\/upload\\/"`, 'u');
    if (!move.test(site)) problems.push(`site must move the ${suffix} to the upload directory: the archive alone leaves the draft without the receipt the deployment checks it against`);
  }
  const secretRefs = [...site.matchAll(/\$\{\{ (?:secrets|github)\.([A-Za-z_]+) \}\}/gu)].map((match) => match[1]);
  if (secretRefs.join(',') !== 'token,token') problems.push(`site may map the runner token twice and nothing else, got ${secretRefs.join(',') || 'nothing'}`);
  if (/secrets\.HELUO_DESKTOP_UPDATE/u.test(site)) problems.push('site must take the channel from the package, never from a secret');
  return problems;
}

test('站点作业读取同次构建的专用准入状态，布尔配置脱敏不吞掉无密钥制品的准入', (t) => {
  const workflow = readFileSync(join(import.meta.dirname, '..', '.github', 'workflows', 'release-bundle.yml'), 'utf8');
  const buildStep = workflow.split('      - name: Build the employee package\n')[1].split('\n      - name: Attach the package')[0];
  const program = /node --input-type=module -e '([\s\S]+?)' "\$RUNNER_TEMP\/employee-package\.json"/u.exec(buildStep)?.[1];
  assert.ok(program, 'the workflow must write outputs from the employee build result');
  assert.match(workflow, /^ {6}site_eligibility: \$\{\{ steps\.build\.outputs\.site_eligibility \}\}$/mu);
  assert.match(workflow, /SITE_ELIGIBILITY: \$\{\{ needs\.build-employee-bundle\.outputs\.site_eligibility \}\}/u);
  assert.match(workflow, /if \[\[ "\$SITE_ELIGIBILITY" == 'restricted-draft-only' \]\]; then\n\s+site_options\+=\(--allow-embedded-client-secret\)/u);

  const root = directory(t, 'site-job-output-');
  const manifest = join(root, 'employee-package.json');
  const output = join(root, 'output');
  const summary = join(root, 'summary');
  const maskedValue = 'false';
  const run = (flags) => {
    writeFileSync(manifest, JSON.stringify({ archiveSha256: 'a'.repeat(64), ...flags }));
    writeFileSync(output, '');
    writeFileSync(summary, '');
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', program, manifest], {
      // A variable set to the value a mask would strike: the runner drops an output that would change when masked.
      env: { GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary, HELUO_DESKTOP_UPDATE_ALLOW_INSECURE_HTTP: maskedValue },
      encoding: 'utf8',
    });
    const value = readFileSync(output, 'utf8').split('\n').find((line) => line.startsWith('site_eligibility='))?.slice('site_eligibility='.length);
    // The Actions runner drops an output that would change when masked.
    const forwarded = value?.includes(maskedValue) ? undefined : value;
    return { status: result.status, stderr: result.stderr, forwarded, summary: readFileSync(summary, 'utf8') };
  };

  const eligible = { clientSecretEmbedded: false };
  const withoutSecret = run(eligible);
  assert.equal(withoutSecret.status, 0, withoutSecret.stderr);
  assert.equal(withoutSecret.forwarded, 'download-site-eligible', 'a Secret set to false must not suppress the eligible site output');
  // The IAM client secret, a secret of another extension, and both: each keeps every artifact in the draft.
  for (const flags of [{ clientSecretEmbedded: true }, { ...eligible, secretEmbedded: true }, { clientSecretEmbedded: true, secretEmbedded: true }]) {
    const withSecret = run(flags);
    assert.equal(withSecret.status, 0, withSecret.stderr);
    assert.equal(withSecret.forwarded, 'restricted-draft-only', JSON.stringify(flags));
    assert.match(withSecret.summary, /embeds a secret/u);
  }
  // Both flags false, and a package built before the general flag: eligible.
  for (const flags of [{ ...eligible, secretEmbedded: false }]) {
    assert.equal(run(flags).forwarded, 'download-site-eligible', JSON.stringify(flags));
  }
  for (const flags of [{}, { clientSecretEmbedded: 'false' }, { ...eligible, secretEmbedded: 'false' }, { ...eligible, secretEmbedded: 0 }]) {
    const missingStatus = run(flags);
    assert.equal(missingStatus.status, 1, JSON.stringify(flags));
    assert.equal(missingStatus.forwarded, undefined, JSON.stringify(flags));
  }
});

test('流水线契约：站点等待员工包与四端作业，按来源回执取件与上传（含变异证明）', () => {
  const workflow = readFileSync(join(import.meta.dirname, '..', '.github', 'workflows', 'release-bundle.yml'), 'utf8');
  assert.deepEqual(siteJobProblems(workflow), []);
  const [site] = /\n  build-download-site:\n[\s\S]+?(?=\n  [a-zA-Z0-9_-]+:\n|$)/u.exec(workflow);
  assert.doesNotMatch(site, /^ {4}if:/mu);

  const mutateSite = (from, to = '') => workflow.replace(site, site.replace(from, to));
  const mutations = [
    ['重建仍保留旧站点', workflow.replace('--prune-site-package', ''), /invalidate the previous site/u],
    ['Windows 回执读取装配前清单', workflow.replace(/(\n  build-desktop-windows-x64:\n[\s\S]*?)--employee-manifest "\$STAGED_DIR\/resources\/enterprise-assets\/employee-manifest\.json"/u, '$1--employee-manifest "$RUNNER_TEMP/employee/heluo-forge-employee-assets/employee-manifest.json"'), /build-desktop-windows-x64 receipts must read the staged manifest/u],
    ['Windows 不传 blockmap', workflow.replace('.exe.blockmap "$RUNNER_TEMP/upload/"', '.exe.unneeded "$RUNNER_TEMP/upload/"'), /blockmap/u],
    ['桌面回执缺少员工来源', workflow.replace(/(node scripts\/write-desktop-receipt\.mjs \\\n) {12}--source-receipt [^\n]+\n/u, '$1'), /receipts bound to the employee source/u],
    ...SITE_NEEDS.map((job) => [
      `站点未等待 ${job}`,
      mutateSite(`needs: [${SITE_NEEDS.join(', ')}]`, `needs: [${SITE_NEEDS.filter((item) => item !== job).join(', ')}]`),
      /needs/u,
    ]),
    ['站点下载了另一份回执', mutateSite('name: employee-source-receipt', 'name: other-source-receipt'), /use the employee source receipt/u],
    ['站点读取回到按 tag 查找', mutateSite('            --source-receipt "$RUNNER_TEMP/employee-handoff/employee-source-receipt.json" \\\n'), /use the employee source receipt/u],
    ['上传不绑定 Release', mutateSite('            --expect-release-id "$RELEASE_ID" \\\n'), /bound to that Release/u],
    ['上传不绑定员工 ZIP', mutateSite('            --expect-source-asset-id "$SOURCE_ASSET_ID" \\\n'), /bound to the employee ZIP/u],
    ['上传没有读取站点回执的员工 ZIP', mutateSite('source_asset_id=${employeeSource.sourceAssetId}', 'source_asset_id=${otherSourceAssetId}'), /bound to the employee ZIP/u],
    ['上传读取了另一个来源的员工 ZIP', mutateSite('site.outputs.source_asset_id', 'site.outputs.other_asset_id'), /bound to the employee ZIP/u],
    ['site 条件跳过内部 Windows 安装包', mutateSite('    runs-on: ubuntu-24.04\n', "    if: ${{ needs.build-desktop-windows-x64.outputs.site_eligibility == 'download-site-eligible' }}\n    runs-on: ubuntu-24.04\n"), /always run without an if condition/u],
    ['site 读配置 Secret', workflow.replace('      - name: Build the download site package\n', '      - name: Build the download site package\n        env:\n          HELUO_DESKTOP_UPDATE_CHANNEL: ${{ secrets.HELUO_DESKTOP_UPDATE_CHANNEL }}\n'), /token|secret/u],
    ['不把 Release id 交给下一步', mutateSite('release_id=${releaseId}'), /Release the assets/u],
    ['只上传站点包、不上传回执', mutateSite('          mv "$RUNNER_TEMP/site/heluo-forge-site-$GITHUB_REF_NAME.receipt.json" "$RUNNER_TEMP/upload/"\n'), /receipt\.json/u],
  ];
  for (const [label, mutated, pattern] of mutations) {
    assert.notEqual(mutated, workflow, `${label}: the mutation must land somewhere`);
    const problems = siteJobProblems(mutated);
    assert.ok(problems.some((problem) => pattern.test(problem)), `${label}: ${problems.join('; ') || 'no problem reported'}`);
  }
});

test('nginx 示例对三份更新清单都不缓存：清单位置的正则认得每个平台、每个通道的清单名，不认安装包', () => {
  const conf = readFileSync(join(import.meta.dirname, '..', 'deploy', 'clients', 'download-site.nginx.conf'), 'utf8');
  const location = /location ~\* (\/latest\S*) \{/u.exec(conf);
  assert.ok(location !== null, 'the example keeps one location for the update manifests');
  const pattern = new RegExp(location[1], 'u');
  for (const channel of ['stable', 'beta']) {
    for (const platform of ['win32', 'darwin', 'linux']) {
      // 2026-12-02 本机 nginx 实测抓到的缺陷：正则漏了 Windows 的 latest.yml，它落到默认位置、带不上 no-cache。
      assert.equal(pattern.test(`${channel}/${manifestNameFor(platform)}`), true, `${channel}/${manifestNameFor(platform)} must be the manifest location`);
    }
    for (const kind of INSTALLER_ROLES) {
      assert.equal(pattern.test(`${channel}/${installerName(kind, { version: VERSION })}`), false, `${installerName(kind, { version: VERSION })} is not a manifest`);
    }
  }
  const block = conf.slice(location.index, conf.indexOf('}', location.index));
  assert.match(block, /add_header Cache-Control "no-cache" always;/u);

  const employeeLocation = /location ~\* (\/heluo-forge-employee-assets\\\.zip\$) \{([^}]*)\}/u.exec(conf);
  assert.ok(employeeLocation !== null, 'the example matches EMPLOYEE_PACKAGE_ZIP explicitly');
  assert.equal(new RegExp(employeeLocation[1], 'u').test(`v${VERSION}/${EMPLOYEE_PACKAGE_ZIP}`), true);
  assert.match(employeeLocation[2], /\bdeny all;/u);
  assert.doesNotMatch(conf, /Cache-Control\s+"public/u);
  assert.match(conf, /add_header Cache-Control "private, no-store" always;/u);
  assert.match(conf, /^\s{4}deny all;$/mu);
  assert.match(conf, /^\s{4}listen 443 ssl;$/mu);
  assert.match(conf, /^\s{4}ssl_certificate\s+/mu);
  const indexLocation = /location = \/index\.html \{([^}]*)\}/u.exec(conf);
  assert.ok(indexLocation !== null, 'the example explicitly configures /index.html');
  assert.match(indexLocation[1], /add_header Cache-Control "no-cache" always;/u);
  assert.match(indexLocation[1], /add_header X-Content-Type-Options nosniff always;/u);
  assert.match(indexLocation[1], /add_header Content-Security-Policy "default-src 'none'; style-src 'unsafe-inline';/u);

  const rewrite = /^\s{4}rewrite (\S+) \/\$1 last;$/mu.exec(conf);
  assert.ok(rewrite !== null, 'the URL prefix must route through the same locations and access controls');
  const prefix = new RegExp(rewrite[1], 'u');
  for (const path of ['/', '/index.html', '/SHA256SUMS', '/stable/latest.yml', '/v1.2.3/installer.deb']) {
    assert.equal(`/heluo-forge${path}`.replace(prefix, '/$1'), path);
    assert.equal(prefix.test(path), false);
  }
  assert.equal(prefix.test('/heluo-forge/latest.yml'), false, 'the existing feed can itself be named heluo-forge');
});

test('writeDesktopReceipts binds installer digests, the employee source and the adjacent Windows blockmap', (t) => {
  const root = directory(t);
  const manifestPath = join(root, EMPLOYEE_MANIFEST_FILE);
  const uploadDir = join(root, 'upload');
  mkdirSync(uploadDir);
  const dmgBytes = Buffer.from('dmg-payload');
  const dmgName = installerName('dmg', { version: VERSION });
  writeFileSync(join(uploadDir, dmgName), dmgBytes);
  writeFileSync(manifestPath, JSON.stringify({ clientSecretEmbedded: false }));

  const receipts = writeDesktopReceipts({ employeeManifest: manifestPath, uploadDir });
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0].fileName, dmgName);
  assert.equal(receipts[0].sha256, sha256(dmgBytes));
  assert.equal(receipts[0].bytes, dmgBytes.length);
  assert.equal(receipts[0].clientSecretEmbedded, false);

  writeFileSync(manifestPath, JSON.stringify({}));
  assert.throws(() => writeDesktopReceipts({ employeeManifest: manifestPath, uploadDir }), (err) => err?.code === 'PACKAGE_INCOMPLETE');

  // Direct CLI invocation must resolve entry path via pathToFileURL (not naive file:// concatenation).
  rmSync(join(uploadDir, desktopReceiptName(dmgName)));
  writeFileSync(manifestPath, JSON.stringify({ clientSecretEmbedded: false }));
  const cliScript = fileURLToPath(new URL('../scripts/write-desktop-receipt.mjs', import.meta.url));
  const cli = spawnSync(process.execPath, [cliScript, '--employee-manifest', manifestPath, '--upload-dir', uploadDir], { encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stderr);
  const written = JSON.parse(readFileSync(join(uploadDir, desktopReceiptName(dmgName)), 'utf8'));
  assert.equal(written.sha256, sha256(dmgBytes));
  assert.equal(written.clientSecretEmbedded, false);
  assert.equal(written.employeeSource, undefined);

  const exeName = installerName('exe', { version: VERSION });
  const blockmapName = installerName('blockmap', { version: VERSION });
  const blockmapBytes = Buffer.from('blockmap');
  const employeeSource = { archiveSha256: sha256(dmgBytes), releaseId: 7, sourceAssetId: 101 };
  const boundUploadDir = join(root, 'bound-upload');
  mkdirSync(boundUploadDir);
  writeFileSync(join(boundUploadDir, dmgName), dmgBytes);
  writeFileSync(join(boundUploadDir, exeName), Buffer.from('exe-payload'));
  assert.throws(
    () => writeDesktopReceipts({ employeeManifest: manifestPath, uploadDir: boundUploadDir, employeeSource }),
    (error) => error?.code === 'ASSET_MISSING' && /blockmap/u.test(error.message),
  );
  assert.equal(readdirSync(boundUploadDir).some((name) => name.endsWith('.receipt.json')), false);

  writeFileSync(join(boundUploadDir, blockmapName), blockmapBytes);
  const sourceReceiptPath = join(root, 'employee-source-receipt.json');
  writeFileSync(sourceReceiptPath, JSON.stringify(employeeSource));
  const boundCli = spawnSync(process.execPath, [
    cliScript, '--employee-manifest', manifestPath, '--upload-dir', boundUploadDir, '--source-receipt', sourceReceiptPath,
  ], { encoding: 'utf8' });
  assert.equal(boundCli.status, 0, boundCli.stderr);
  const boundDmg = JSON.parse(readFileSync(join(boundUploadDir, desktopReceiptName(dmgName)), 'utf8'));
  const boundExe = JSON.parse(readFileSync(join(boundUploadDir, desktopReceiptName(exeName)), 'utf8'));
  assert.deepEqual(boundDmg.employeeSource, employeeSource);
  assert.deepEqual(boundExe.employeeSource, employeeSource);
  assert.deepEqual(boundExe.blockmap, { fileName: blockmapName, bytes: blockmapBytes.length, sha256: sha256(blockmapBytes) });
  assert.equal(boundDmg.blockmap, undefined);

  writeFileSync(manifestPath, JSON.stringify({ clientSecretEmbedded: false, packages: [{ name: '@heluo/forge-plugin-xiaoyuan' }] }));
  const withXiaoyuan = writeDesktopReceipts({ employeeManifest: manifestPath, uploadDir: boundUploadDir, employeeSource });
  assert.equal(withXiaoyuan.length, 2);
  for (const receipt of withXiaoyuan) assert.equal(receipt.xiaoyuanConfigEmbedded, true);
});

test('DEB 回执检查两种架构的成品目录，拒绝 IAM 源文件及绑定', { skip: process.platform !== 'linux' }, (t) => {
  const root = directory(t);
  const uploadDir = join(root, 'upload');
  const packageDir = join(root, 'deb-root');
  const controlDir = join(packageDir, 'DEBIAN');
  const assets = join(packageDir, 'opt', 'fixture', 'resources', 'enterprise-assets');
  const pluginDir = join(assets, 'enterprise-plugin');
  const installedManifest = join(assets, EMPLOYEE_MANIFEST_FILE);
  const manifest = join(root, EMPLOYEE_MANIFEST_FILE);
  mkdirSync(controlDir, { recursive: true });
  mkdirSync(pluginDir, { recursive: true });
  mkdirSync(uploadDir);
  const manifestBytes = JSON.stringify({ clientSecretEmbedded: false });
  writeFileSync(manifest, manifestBytes);
  writeFileSync(installedManifest, manifestBytes);
  const writeReceipts = () => writeDesktopReceipts({ employeeManifest: manifest, uploadDir });
  for (const architecture of ['amd64', 'arm64']) {
    writeFileSync(join(controlDir, 'control'), [
      'Package: forge-deb-fixture', 'Version: 1.2.3', `Architecture: ${architecture}`,
      ['Maintainer: Fixture <test', 'corp.example>'].join('@'), 'Description: synthetic DEB fixture', '',
    ].join('\n'));
    const fileName = installerName(`deb-${architecture}`, { version: VERSION });
    const deb = join(uploadDir, fileName);
    const receipt = join(uploadDir, desktopReceiptName(fileName));
    const pack = () => {
      const run = spawnSync('dpkg-deb', ['--root-owner-group', '-b', packageDir, deb], { encoding: 'utf8' });
      assert.equal(run.status, 0, run.stderr);
    };
    pack();
    assert.equal(writeReceipts()[0].clientSecretEmbedded, false);
    rmSync(receipt);
    writeFileSync(installedManifest, JSON.stringify({ clientSecretEmbedded: true }));
    pack();
    assert.throws(writeReceipts, { code: 'INSTALLER_UNVERIFIED' });
    assert.equal(existsSync(receipt), false);
    writeFileSync(installedManifest, manifestBytes);
    for (const name of ['iam-client-secret.txt', 'client-secret.json']) {
      const file = join(pluginDir, name);
      writeFileSync(file, 'synthetic fixture', { mode: 0o600 });
      pack();
      assert.throws(writeReceipts, { code: 'CLIENT_SECRET_EMBEDDED' });
      assert.equal(existsSync(receipt), false);
      rmSync(file);
    }
    writeFileSync(deb, 'invalid DEB fixture');
    assert.throws(writeReceipts, { code: 'INSTALLER_UNVERIFIED' });
    assert.equal(existsSync(receipt), false);
    rmSync(deb);
  }
});

/**
 * A stand-in for `dpkg-deb` on `PATH`: it lists the regular files of a fixture
 * tree in the layout's own format and streams a tar of that tree. What the real
 * tool answers from a DEB, this answers from files, on any platform. `refresh`
 * takes the tree as it is then: call it after changing what the "DEB" carries.
 */
function fakeDpkg(t, tree) {
  const bin = join(directory(t), 'bin');
  mkdirSync(bin);
  // The fixtures are named in the script itself: when it is started through `PATH`, `$0` is only the command's name.
  writeFileSync(join(bin, 'dpkg-deb'), [
    '#!/bin/bash', 'case "$1" in',
    `  --contents) cat ${JSON.stringify(join(bin, 'dpkg-deb.listing'))} ;;`,
    `  --fsys-tarfile) cat ${JSON.stringify(join(bin, 'dpkg-deb.tar'))} ;;`,
    'esac', '',
  ].join('\n'), { mode: 0o755 });
  const refresh = () => {
    const lines = [];
    const walk = (dir, prefix) => {
      for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
        if (entry.isDirectory()) walk(join(dir, entry.name), `${prefix}${entry.name}/`);
        else lines.push(`-rw-r--r-- root/root       ${statSync(join(dir, entry.name)).size} 2026-01-01 00:00 ./${prefix}${entry.name}`);
      }
    };
    walk(tree, '');
    writeFileSync(join(bin, 'dpkg-deb.listing'), `${lines.join('\n')}\n`);
    // Without the AppleDouble entries macOS would add for extended attributes.
    execFileSync('tar', ['-cf', join(bin, 'dpkg-deb.tar'), '-C', tree, '.'], { env: { ...process.env, COPYFILE_DISABLE: '1' } });
  };
  refresh();
  return { bin, refresh };
}

test('DEB 回执按密钥清单核对成品：清单与它列出的加密文件原样在包里才放行，多一个、少一个、改一字节或不加密都拒绝', { skip: process.platform === 'win32' }, (t) => {
  const root = directory(t);
  const assets = `opt/fixture/resources/enterprise-assets`;
  const staged = join(root, 'staged');
  const installed = join(root, 'deb-root', ...assets.split('/'));
  const uploadDir = join(root, 'upload');
  mkdirSync(installed, { recursive: true });
  mkdirSync(uploadDir);
  const { bin, refresh } = fakeDpkg(t, join(root, 'deb-root'));
  const previousPath = process.env.PATH;
  process.env.PATH = `${bin}${process.env.PATH ? `${delimiter}${process.env.PATH}` : ''}`;
  t.after(() => { process.env.PATH = previousPath; });

  const put = (base, file, body) => {
    mkdirSync(dirname(join(base, file)), { recursive: true });
    writeFileSync(join(base, file), body);
  };
  const remove = (base, file) => rmSync(join(base, file), { force: true });
  const iam = {
    plugin: '@heluo/forge-core-iam', namespace: 'iam', ref: 'enterprise-oidc', file: 'iam-client-secret.txt', cipher: CLIENT_SECRET_CIPHER,
    binding: { discoveryUrl: 'https://iam.corp.example/.well-known/openid-configuration', clientId: 'DSH', clientAuthMethod: 'client_secret_post', previousIssuers: [] },
  };
  const token = { plugin: '@heluo/forge-plugin-xiaoyuan', namespace: 'xiaoyuan', ref: 'xiaoyuan_dev_pulsar_token', file: 'xiaoyuan-dev-pulsar-token.txt', cipher: CLIENT_SECRET_CIPHER };
  const secretsManifestOf = (entries) => `${JSON.stringify({ schema: SECRETS_DELIVERY_SCHEMA, secrets: entries }, null, 2)}\n`;
  /** The same secrets in the staged package and in the DEB: each sealed once, so both hold one ciphertext. */
  const deliver = (entries) => {
    const listed = entries.map((entry) => {
      const sealed = encryptDeliverySecret(Buffer.from(`synthetic ${entry.ref}`, 'utf8'), entry);
      put(staged, `${SECRETS_DIRECTORY}/${entry.file}`, sealed);
      put(installed, `${SECRETS_DIRECTORY}/${entry.file}`, sealed);
      return { ...entry, sha256: sha256(sealed), bytes: sealed.length };
    });
    const manifest = secretsManifestOf(listed);
    put(staged, `${SECRETS_DIRECTORY}/${SECRETS_DELIVERY_FILE}`, manifest);
    put(installed, `${SECRETS_DIRECTORY}/${SECRETS_DELIVERY_FILE}`, manifest);
    return listed;
  };
  const state = (flags) => {
    const manifestBytes = `${JSON.stringify({ schema: 'heluo-employee-package/1', tag: TAG, version: VERSION, ...flags }, null, 2)}\n`;
    put(staged, EMPLOYEE_MANIFEST_FILE, manifestBytes);
    put(installed, EMPLOYEE_MANIFEST_FILE, manifestBytes);
    return join(staged, EMPLOYEE_MANIFEST_FILE);
  };
  const debName = installerName('deb-amd64', { version: VERSION });
  const deb = join(uploadDir, debName);
  const receipt = join(uploadDir, desktopReceiptName(debName));
  put(uploadDir, debName, 'the stand-in dpkg-deb does not open the DEB');
  const write = (manifest) => {
    refresh();
    return writeDesktopReceipts({ employeeManifest: manifest, uploadDir });
  };
  const refused = (manifest, pattern) => {
    rmSync(receipt, { force: true });
    assert.throws(() => write(manifest), (error) => error?.code !== undefined && pattern.test(`${error.code}: ${error.message}`));
    assert.equal(existsSync(receipt), false);
  };

  // IAM 客户端密钥与另一个扩展的密钥：成品原样带着清单与两个加密文件。
  deliver([iam, token]);
  let manifest = state({ clientSecretEmbedded: true, secretEmbedded: true, deliveredSecrets: ['iam.clientSecret', 'xiaoyuan.dev.pulsarToken'] });
  rmSync(receipt, { force: true });
  const both = write(manifest)[0];
  assert.equal(both.clientSecretEmbedded, true);
  assert.equal(both.secretEmbedded, true);

  // 成品里的密钥文件被换成明文：不认。
  put(installed, `${SECRETS_DIRECTORY}/${token.file}`, 'synthetic xiaoyuan_dev_pulsar_token');
  refused(manifest, /^CLIENT_SECRET_EMBEDDED: the final DEB carries an unencrypted secret/u);
  deliver([iam, token]);

  // 成品里多一个清单没有列的文件；或少了清单列出的一个。
  put(installed, `${SECRETS_DIRECTORY}/extra.txt`, 'smuggled');
  refused(manifest, /^CLIENT_SECRET_EMBEDDED: the secret files inside the final DEB are not the ones the secrets manifest lists/u);
  remove(installed, `${SECRETS_DIRECTORY}/extra.txt`);
  remove(installed, `${SECRETS_DIRECTORY}/${token.file}`);
  refused(manifest, /^CLIENT_SECRET_EMBEDDED: the secret files inside the final DEB are not the ones the secrets manifest lists/u);
  deliver([iam, token]);

  // 成品里的清单与暂存的不一致。
  put(installed, `${SECRETS_DIRECTORY}/${SECRETS_DELIVERY_FILE}`, secretsManifestOf([{ ...iam, ref: 'another-ref' }]));
  refused(manifest, /^INSTALLER_UNVERIFIED: the secrets manifest inside the final DEB does not match/u);
  deliver([iam, token]);

  // 成品里同时有清单与 tarball 旁的两个文件。
  put(installed, 'enterprise-plugin/iam-client-secret.txt', '{"v":2}');
  refused(manifest, /^CLIENT_SECRET_EMBEDDED: the final DEB carries a secrets manifest and the IAM client secret files beside the tarball/u);
  remove(installed, 'enterprise-plugin/iam-client-secret.txt');

  // 员工包说它带密钥：成品里有密钥文件却没有清单，或连密钥目录都没有。
  remove(installed, `${SECRETS_DIRECTORY}/${SECRETS_DELIVERY_FILE}`);
  refused(manifest, /^CLIENT_SECRET_EMBEDDED: the final DEB carries secret files and no secrets manifest/u);
  rmSync(join(installed, SECRETS_DIRECTORY), { recursive: true, force: true });
  refused(manifest, /^CLIENT_SECRET_EMBEDDED: DEB with secretEmbedded must carry/u);
  deliver([iam, token]);

  // 员工包说它不带密钥，成品里却有密钥目录。
  const none = state({ clientSecretEmbedded: false, secretEmbedded: false });
  refused(none, /^CLIENT_SECRET_EMBEDDED: the final DEB carries a secret delivery file/u);

  // 只有另一个扩展的密钥：IAM 的标志为假，总标志为真。
  rmSync(join(installed, SECRETS_DIRECTORY), { recursive: true, force: true });
  rmSync(join(staged, SECRETS_DIRECTORY), { recursive: true, force: true });
  deliver([token]);
  manifest = state({ clientSecretEmbedded: false, secretEmbedded: true, deliveredSecrets: ['xiaoyuan.dev.pulsarToken'] });
  rmSync(receipt, { force: true });
  const others = write(manifest)[0];
  assert.equal(others.clientSecretEmbedded, false);
  assert.equal(others.secretEmbedded, true);

  // 密钥清单之前的包：IAM 客户端密钥的两个文件在 tarball 旁，绑定写明已加密。
  rmSync(join(installed, SECRETS_DIRECTORY), { recursive: true, force: true });
  rmSync(join(staged, SECRETS_DIRECTORY), { recursive: true, force: true });
  const binding = { schema: CLIENT_SECRET_ENCRYPTED_SCHEMA, cipher: CLIENT_SECRET_CIPHER, file: 'iam-client-secret.txt', discoveryUrl: iam.binding.discoveryUrl, clientId: 'DSH', clientAuthMethod: 'client_secret_post', clientSecretRef: 'enterprise-oidc' };
  const sealedIam = encryptClientSecretEnvelope(Buffer.from('synthetic client secret', 'utf8'), binding);
  put(installed, 'enterprise-plugin/iam-client-secret.txt', sealedIam);
  put(installed, 'enterprise-plugin/client-secret.json', JSON.stringify({ ...binding, sha256: sha256(sealedIam), bytes: sealedIam.length }));
  manifest = state({ clientSecretEmbedded: true });
  rmSync(receipt, { force: true });
  assert.equal(write(manifest)[0].secretEmbedded, true, 'a receipt states the general flag even for a package that predates it');
  put(installed, 'enterprise-plugin/iam-client-secret.txt', 'synthetic client secret');
  refused(manifest, /^CLIENT_SECRET_EMBEDDED: the final DEB carries an unencrypted IAM client secret/u);
});
