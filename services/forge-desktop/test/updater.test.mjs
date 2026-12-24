import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { gzipSync } from 'node:zlib';

import {
  coalesceBlockmapPlan,
  compareSemver,
  createResumableDownload,
  createUpdater,
  manifestNameForPlatform,
  manifestSigningPayload,
  parseBlockmap,
  parseUpdateManifest,
  planBlockmapDownload,
  readUpdateConfig,
  readWindowsInstallScope,
  verifyManifestSignature,
  windowsInstallerSpawnOptions,
  UPDATE_CONFIG_SCHEMA,
} from '../src/updater.mjs';
import { ENTERPRISE_CONFIG_FILE, ENTERPRISE_CONFIG_SCHEMA } from '../src/enterprise-config-file.mjs';

/** Put an update section into the packaged enterprise configuration file, as the build does. */
function writeUpdateSection(dir, update) {
  writeFileSync(join(dir, ENTERPRISE_CONFIG_FILE), JSON.stringify({ schema: ENTERPRISE_CONFIG_SCHEMA, config: { desktop: { update } } }));
}

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'forge-updater-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function sha512Base64(buf) {
  return createHash('sha512').update(buf).digest('base64');
}

function makeBlockmap(chunks) {
  const sizes = chunks.map((c) => c.length);
  const checksums = chunks.map((c) => createHash('sha256').update(c).digest('base64'));
  return gzipSync(JSON.stringify({ version: '2', files: [{ name: 'setup.exe', offset: 0, sizes, checksums }] }));
}

test('readUpdateConfig returns null when absent and validates strict schema and URL rules', async (t) => {
  const dir = tempDir(t);
  assert.equal(await readUpdateConfig(dir), null);
  // A package may carry the file for other sections alone: no update section, no update.
  writeUpdateSection(dir, undefined);
  writeFileSync(join(dir, ENTERPRISE_CONFIG_FILE), JSON.stringify({ schema: ENTERPRISE_CONFIG_SCHEMA, config: { iam: { authMode: 'public' } } }));
  assert.equal(await readUpdateConfig(dir), null);

  writeUpdateSection(dir, { feedUrl: 'https://update.corp.example/heluo/', channel: 'canary' });
  assert.deepEqual(await readUpdateConfig(dir), {
    schema: UPDATE_CONFIG_SCHEMA,
    feedUrl: 'https://update.corp.example/heluo',
    channel: 'canary',
  });

  writeUpdateSection(dir, { feedUrl: 'http://update.corp.example/heluo' });
  await assert.rejects(() => readUpdateConfig(dir), (e) => e.code === 'UPDATE_CONFIG_INVALID');
  assert.equal((await readUpdateConfig(dir, { allowInsecureHttp: true })).feedUrl, 'http://update.corp.example/heluo');

  writeUpdateSection(dir, { feedUrl: 'https://update.corp.example/heluo?a=1' });
  await assert.rejects(() => readUpdateConfig(dir), (e) => e.code === 'UPDATE_CONFIG_INVALID');

  writeUpdateSection(dir, { feedUrl: ['https://', 'corp-user', '@update.corp.example/heluo'].join('') });
  await assert.rejects(() => readUpdateConfig(dir), (e) => e.code === 'UPDATE_CONFIG_INVALID');

  // A file that is not a well-formed enterprise configuration file is never read as if it were empty:
  // a section of another shape, a broken file and a file of another schema are all refused the same way.
  writeFileSync(join(dir, ENTERPRISE_CONFIG_FILE), JSON.stringify({ schema: ENTERPRISE_CONFIG_SCHEMA, config: { desktop: { update: 'https://update.corp.example/heluo' } } }));
  await assert.rejects(() => readUpdateConfig(dir), (e) => e.code === 'UPDATE_CONFIG_INVALID');
  writeFileSync(join(dir, ENTERPRISE_CONFIG_FILE), '{"schema":"heluo-enterprise-config/1","config":');
  await assert.rejects(() => readUpdateConfig(dir), (e) => e.code === 'UPDATE_CONFIG_INVALID');
  writeFileSync(join(dir, ENTERPRISE_CONFIG_FILE), JSON.stringify({ schema: UPDATE_CONFIG_SCHEMA, feedUrl: 'https://update.corp.example/heluo' }));
  await assert.rejects(() => readUpdateConfig(dir), (e) => e.code === 'UPDATE_CONFIG_INVALID');
});

test('包内更新配置自带 allowInsecureHttp: true 时接受 http 更新源；开关缺失或不是布尔 true 仍拒绝', async (t) => {
  const dir = tempDir(t);
  const write = (extra) => writeUpdateSection(dir, { feedUrl: 'http://update.corp.example/heluo', ...extra });

  write({ allowInsecureHttp: true });
  assert.deepEqual(await readUpdateConfig(dir), { schema: UPDATE_CONFIG_SCHEMA, feedUrl: 'http://update.corp.example/heluo', channel: 'stable' });

  // 只有布尔 true 算“已确认”：字符串、数字、假值或缺省都不是。
  for (const extra of [{ allowInsecureHttp: 'true' }, { allowInsecureHttp: 1 }, { allowInsecureHttp: false }, { allowInsecureHttp: null }, {}]) {
    write(extra);
    await assert.rejects(() => readUpdateConfig(dir), (e) => e.code === 'UPDATE_CONFIG_INVALID', JSON.stringify(extra));
  }

  // 开关只放行 http，不放行其他协议；https 源不需要它。
  write({ feedUrl: 'ftp://update.corp.example/heluo', allowInsecureHttp: true });
  await assert.rejects(() => readUpdateConfig(dir), (e) => e.code === 'UPDATE_CONFIG_INVALID');
  write({ feedUrl: 'https://update.corp.example/heluo' });
  assert.deepEqual(await readUpdateConfig(dir), { schema: UPDATE_CONFIG_SCHEMA, feedUrl: 'https://update.corp.example/heluo', channel: 'stable' });

  // 壳只传安装记录读取器，是否接受内网 http 完全由包内配置决定。
  const main = readFileSync(join(import.meta.dirname, '..', 'src', 'main.mjs'), 'utf8');
  assert.match(main, /readUpdateConfig\(trustedPackageDir, \{ readNetworkZoneRecord \}\)/u);
  assert.doesNotMatch(main, /allowInsecureHttp/u);
});

test('分网更新只向所选源请求清单、签名和安装包，换网后不沿用另一源的离线强制策略', async (t) => {
  const dir = tempDir(t);
  const cacheDir = join(dir, 'updates');
  const entries = { dev: 'https://dev.corp.example', office: 'https://office.corp.example' };
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const update = {
    dev: { feedUrl: 'https://dev-feed.corp.example/releases' },
    office: { feedUrl: 'http://office-feed.corp.example/app' },
    allowInsecureHttp: true, channel: 'beta', publicKey: publicKey.export({ type: 'spki', format: 'pem' }),
  };
  writeFileSync(join(dir, ENTERPRISE_CONFIG_FILE), JSON.stringify({
    schema: ENTERPRISE_CONFIG_SCHEMA, config: { desktop: { update } }, install: { networkZones: entries },
  }));
  const payload = Buffer.from('installer');
  const text = `version: 0.2.0\npath: setup.exe\nsha512: ${sha512Base64(payload)}\nforceUpdate: true\n`;
  const signature = cryptoSign(null, Buffer.from(manifestSigningPayload({
    platform: 'win32', channel: 'beta', manifest: parseUpdateManifest(text, 'win32'),
  })), privateKey).toString('base64');
  const calls = [];
  let offline = false;
  const updaterFor = async (zone) => createUpdater({
    ...await readUpdateConfig(dir, { readNetworkZoneRecord: () => ({ zone, entries }) }),
    currentVersion: '0.1.0', platform: 'win32', cacheDir,
    fetchText: async (url) => {
      calls.push(url);
      if (offline) throw new Error('offline');
      return url.endsWith('.sig') ? signature : text;
    },
    fetchBuffer: async () => { throw new Error('no previous blockmap'); },
    downloadFile: async (url, dest) => { calls.push(url); writeFileSync(dest, payload); },
  });
  const dev = await updaterFor('dev');
  const office = await updaterFor('office');
  assert.notEqual(dev.getScopeKey(), office.getScopeKey());
  const devRoot = `${update.dev.feedUrl}/beta`;
  const officeRoot = `${update.office.feedUrl}/beta`;
  const first = await dev.checkForUpdates();
  assert.equal(first.available.force, true);
  assert.equal(first.available.blockmapUrl, `${devRoot}/setup.exe.blockmap`);
  assert.deepEqual(calls.splice(0), [`${devRoot}/latest.yml`, `${devRoot}/latest.yml.sig`]);
  offline = true;
  assert.equal((await office.checkForUpdates()).status, 'error');
  assert.deepEqual(calls.splice(0), [`${officeRoot}/latest.yml`]);
  offline = false;
  assert.equal((await office.checkForUpdates()).available.force, true);
  assert.equal((await office.downloadUpdate()).status, 'ready');
  assert.deepEqual(calls, [`${officeRoot}/latest.yml`, `${officeRoot}/latest.yml.sig`, `${officeRoot}/setup.exe`]);
});

test('更新器校验两个网络的配置，缺记录或配置混填时不选默认源', async (t) => {
  const dir = tempDir(t);
  const entries = { dev: 'https://dev.corp.example', office: 'https://office.corp.example' };
  const dev = { feedUrl: 'https://dev-feed.corp.example' };
  const office = { feedUrl: 'https://office-feed.corp.example' };
  const write = update => writeFileSync(join(dir, ENTERPRISE_CONFIG_FILE), JSON.stringify({
    schema: ENTERPRISE_CONFIG_SCHEMA, config: { desktop: { update } }, install: { networkZones: entries },
  }));
  const read = zone => readUpdateConfig(dir, { readNetworkZoneRecord: () => ({ zone, entries }) });
  for (const bad of [{ dev }, { dev, office, ...dev }, { dev, office: { feedUrl: 'http://office-feed.corp.example' } },
    { dev, office: { ...office, channel: 'beta' } }, { dev, office: { feedUrl: 'https://bad.corp.example/#x' } }]) {
    write(bad);
    await assert.rejects(read('dev'), { code: 'UPDATE_CONFIG_INVALID' });
  }
  write({ dev, office });
  await assert.rejects(read('lab'), { code: 'UPDATE_CONFIG_INVALID' });
  await assert.rejects(readUpdateConfig(dir), { code: 'UPDATE_CONFIG_INVALID' });
  write(dev);
  assert.equal((await readUpdateConfig(dir, { readNetworkZoneRecord: () => assert.fail('unexpected profile read') })).feedUrl, dev.feedUrl);
});

test('compareSemver orders release, prerelease and v-prefixed versions', () => {
  assert.equal(compareSemver('0.2.0', '0.1.9'), 1);
  assert.equal(compareSemver('v0.2.0', '0.2.0'), 0);
  assert.equal(compareSemver('0.2.0-corp.2', '0.2.0-corp.1'), 1);
  assert.equal(compareSemver('0.2.0', '0.2.0-corp.1'), 1);
  assert.equal(compareSemver('0.1.0', '0.2.0'), -1);
  assert.throws(() => compareSemver('not-a-version', '0.1.0'), (e) => e.code === 'UPDATE_VERSION_INVALID');
});

test('parseUpdateManifest parses win32/darwin YAML and linux JSON and rejects unsafe paths', () => {
  const winYml = [
    'version: 0.2.1',
    'files:',
    '  - url: heluo-forge-enterprise-0.2.1-setup-x64.exe',
    '    sha512: abc123==',
    '    size: 1024',
    'path: heluo-forge-enterprise-0.2.1-setup-x64.exe',
    'sha512: abc123==',
    'minSupportedVersion: 0.2.0',
  ].join('\n');

  const parsedWin = parseUpdateManifest(winYml, 'win32');
  assert.equal(parsedWin.version, '0.2.1');
  assert.equal(parsedWin.path, 'heluo-forge-enterprise-0.2.1-setup-x64.exe');
  assert.equal(parsedWin.minSupportedVersion, '0.2.0');

  assert.throws(
    () => parseUpdateManifest('version: 0.2.1\npath: ../evil.exe\nsha512: abc==\n', 'win32'),
    (e) => e.code === 'UPDATE_MANIFEST_INVALID',
  );

  assert.throws(() => parseUpdateManifest(JSON.stringify({ version: '0.2.1', path: 'app.deb' }), 'linux'), (e) => e.code === 'UPDATE_MANIFEST_INVALID');
  // 合法 JSON 但不是清单对象（null、数组、字符串、数字）：按本工具的错误码拒绝，不以库的 TypeError 冒出来。
  for (const text of ['null', '[]', '"0.2.1"', '42', '{}']) {
    assert.throws(() => parseUpdateManifest(text, 'linux'), (e) => e.code === 'UPDATE_MANIFEST_INVALID', text);
  }
  const linuxJson = JSON.stringify({
    version: '0.2.1',
    path: 'heluo-forge-enterprise-0.2.1-amd64.deb',
    sha512: 'xyz==',
    forceUpdate: true,
  });
  const parsedLinux = parseUpdateManifest(linuxJson, 'linux');
  assert.equal(parsedLinux.forceUpdate, true);
  assert.equal(parsedLinux.path, 'heluo-forge-enterprise-0.2.1-amd64.deb');
});

test('latest-linux.json 按本机架构选 deb：amd64 与 arm64 各取所需，缺本机架构的条目就拒绝，而不是装上另一种架构', async (t) => {
  const perArch = JSON.stringify({
    version: '0.5.0',
    files: {
      amd64: { path: 'heluo-forge-enterprise-0.5.0-amd64.deb', sha512: 'aaa==', size: 111 },
      arm64: { path: 'heluo-forge-enterprise-0.5.0-arm64.deb', sha512: 'bbb==', size: 222 },
    },
  });
  const expected = (arch, sha512, size) => ({
    version: '0.5.0',
    path: `heluo-forge-enterprise-0.5.0-${arch}.deb`,
    sha512,
    size,
    forceUpdate: false,
    minSupportedVersion: null,
  });
  assert.deepEqual(parseUpdateManifest(perArch, 'linux', 'x64'), expected('amd64', 'aaa==', 111));
  assert.deepEqual(parseUpdateManifest(perArch, 'linux', 'arm64'), expected('arm64', 'bbb==', 222));

  // 没有本机架构的条目：整份清单无效，不回落到另一种架构；条目残缺同样无效。
  const invalid = [
    { version: '0.5.0', files: { arm64: { path: 'x-arm64.deb', sha512: 'bbb==', size: 2 } } },
    { version: '0.5.0', files: { amd64: { path: 'x-amd64.deb' } } },
    { version: '0.5.0', files: { amd64: { sha512: 'aaa==', size: 1 } } },
    { version: '0.5.0', files: { amd64: { path: '../x-amd64.deb', sha512: 'aaa==', size: 1 } } },
    { version: '0.5.0', files: [] },
    { version: '0.5.0', files: null },
    { version: '0.5.0', files: 'amd64' },
  ];
  for (const manifest of invalid) {
    assert.throws(() => parseUpdateManifest(JSON.stringify(manifest), 'linux', 'x64'), (e) => e.code === 'UPDATE_MANIFEST_INVALID', JSON.stringify(manifest));
  }
  // 旧的平铺格式（不分架构）照常可读。
  assert.equal(parseUpdateManifest(JSON.stringify({ version: '0.5.0', path: 'x-amd64.deb', sha512: 'ccc==' }), 'linux', 'arm64').path, 'x-amd64.deb');

  // 状态机把本机架构的条目变成下载地址：arm64 机器拿到的是 arm64 的 deb。
  const updater = createUpdater({
    currentVersion: '0.1.0',
    platform: 'linux',
    arch: 'arm64',
    feedUrl: 'http://update.corp.example/desktop',
    cacheDir: join(tempDir(t), 'cache'),
    fetchText: async () => perArch,
  });
  const state = await updater.checkForUpdates();
  assert.equal(state.status, 'available');
  assert.equal(state.available.path, 'heluo-forge-enterprise-0.5.0-arm64.deb');
  assert.equal(state.available.downloadUrl, 'http://update.corp.example/desktop/stable/heluo-forge-enterprise-0.5.0-arm64.deb');
});

test('planBlockmapDownload and createUpdater reconstruct new installer via HTTP Range and verify SHA-512', async (t) => {
  const dir = tempDir(t);
  const cacheDir = join(dir, 'cache');

  const chunkA = Buffer.from('AAAA-unchanged-prefix-block-0001');
  const chunkOldB = Buffer.from('BBBB-old-payload-block-0002');
  const chunkNewB = Buffer.from('BBBB-new-payload-block-0002-updated');
  const chunkC = Buffer.from('CCCC-unchanged-suffix-block-0003');

  const oldExe = Buffer.concat([chunkA, chunkOldB, chunkC]);
  const newExe = Buffer.concat([chunkA, chunkNewB, chunkC]);
  const oldMap = makeBlockmap([chunkA, chunkOldB, chunkC]);
  const newMap = makeBlockmap([chunkA, chunkNewB, chunkC]);

  const oldExePath = join(dir, 'old-setup.exe');
  const oldMapPath = join(dir, 'old-setup.exe.blockmap');
  writeFileSync(oldExePath, oldExe);
  writeFileSync(oldMapPath, oldMap);

  const plan = planBlockmapDownload({
    oldBlockmap: parseBlockmap(oldMap),
    newBlockmap: parseBlockmap(newMap),
  });
  assert.equal(plan.reusedBytes, chunkA.length + chunkC.length);
  assert.equal(plan.fetchBytes, chunkNewB.length);

  const rangeRequests = [];
  const manifestText = [
    'version: 0.2.0',
    'path: heluo-forge-enterprise-0.2.0-setup-x64.exe',
    `sha512: ${sha512Base64(newExe)}`,
  ].join('\n');

  const updater = createUpdater({
    currentVersion: '0.1.0',
    platform: 'win32',
    resolveNsisScope: async () => '/currentuser',
    feedUrl: 'https://update.corp.example/desktop',
    channel: 'stable',
    cacheDir,
    previousInstallerPath: oldExePath,
    previousBlockmapPath: oldMapPath,
    fetchText: async () => manifestText,
    fetchBuffer: async (url, headers = {}) => {
      if (url.endsWith('.blockmap')) return newMap;
      rangeRequests.push(headers.Range);
      const match = /^bytes=(\d+)-(\d+)$/u.exec(headers.Range);
      return newExe.subarray(Number(match[1]), Number(match[2]) + 1);
    },
    downloadFile: async () => {
      throw new Error('full download should not be called when blockmap succeeds');
    },
  });

  const checked = await updater.checkForUpdates();
  assert.equal(checked.status, 'available');
  assert.equal(checked.available.force, false);

  const ready = await updater.downloadUpdate();
  assert.equal(ready.status, 'ready');
  assert.equal(rangeRequests.length, 1);
  assert.equal(ready.incremental.reusedBytes, chunkA.length + chunkC.length);
  assert.deepEqual(readFileSync(ready.downloadedPath), newExe);

  const events = [];
  const result = await updater.applyUpdate({
    stopRuntime: async () => events.push('stopRuntime'),
    spawnInstaller: (path, args) => {
      events.push(['spawn', path, args]);
      return 4321;
    },
  });
  assert.deepEqual(events[0], 'stopRuntime');
  assert.deepEqual(events[1], ['spawn', ready.downloadedPath, ['--updated', '/currentuser']]);
  assert.deepEqual(result, { action: 'nsis-install', path: ready.downloadedPath, processId: 4321 });
  assert.equal(updater.getAction(), 'install-nsis');
});

test('employee Windows NSIS only reveals the verified package, even for a required update', async (t) => {
  const dir = tempDir(t);
  const payload = Buffer.from('synthetic employee update');
  const name = 'app-0.2.0-setup-x64.exe';
  const updater = createUpdater({
    currentVersion: '0.1.0', platform: 'win32', windowsFoundationMaintenance: true,
    resolveNsisScope: async () => '/currentuser',
    feedUrl: 'https://update.corp.example/desktop', cacheDir: join(dir, 'cache'),
    fetchText: async () => `version: 0.2.0\npath: ${name}\nsha512: ${sha512Base64(payload)}\nminSupportedVersion: 0.2.0\n`,
    downloadFile: async (_url, dest) => writeFileSync(dest, payload),
  });
  assert.equal((await updater.checkForUpdates()).available.force, true);
  const ready = await updater.downloadUpdate();
  assert.equal(ready.status, 'ready');
  assert.equal(updater.getAction(), 'reveal-managed');
  const effects = [];
  await assert.rejects(updater.applyUpdate({
    stopRuntime: async () => effects.push('stopped'),
    spawnInstaller: async () => effects.push('nsis'),
  }), { code: 'UPDATE_MANUAL_INSTALL_REQUIRED' });
  assert.deepEqual(effects, [], 'no stop, Profile mutation, or install handoff');
  await updater.openUpdatePackage({
    openPath: () => assert.fail('must not launch the installer'),
    showInFolder: (path) => effects.push(path),
  });
  assert.deepEqual(effects, [ready.downloadedPath]);
});

test('createUpdater deletes corrupted download on SHA-512 mismatch and handles darwin reveal', async (t) => {
  const dir = tempDir(t);
  const cacheDir = join(dir, 'cache');
  const payload = Buffer.from('dmg-content');

  const badUpdater = createUpdater({
    currentVersion: '0.1.0',
    platform: 'darwin',
    feedUrl: 'https://update.corp.example/desktop',
    cacheDir,
    fetchText: async () => 'version: 0.2.0\npath: app-0.2.0.dmg\nsha512: deadbeef\n',
    downloadFile: async (_url, dest) => writeFileSync(dest, payload),
  });
  await badUpdater.checkForUpdates();
  const failed = await badUpdater.downloadUpdate();
  assert.equal(failed.status, 'error');
  assert.equal(failed.error.code, 'UPDATE_CHECKSUM_MISMATCH');
  assert.equal(existsSync(join(cacheDir, 'app-0.2.0.dmg')), false);

  const goodUpdater = createUpdater({
    currentVersion: '0.1.0',
    platform: 'darwin',
    feedUrl: 'https://update.corp.example/desktop',
    cacheDir,
    fetchText: async () => `version: 0.2.0\npath: app-0.2.0.dmg\nsha512: ${sha512Base64(payload)}\nminSupportedVersion: 0.2.0\n`,
    downloadFile: async (_url, dest) => writeFileSync(dest, payload),
  });
  const checked = await goodUpdater.checkForUpdates();
  assert.equal(checked.available.force, true);
  await goodUpdater.downloadUpdate();
  let stopped = false;
  let revealed = null;
  const oldEntrypoint = await goodUpdater.applyUpdate({
    stopRuntime: async () => { stopped = true; },
    showInFolder: (p) => { revealed = p; },
  }).catch((error) => error);
  assert.equal(stopped, false);
  assert.equal(revealed, null);
  assert.equal(oldEntrypoint.code, 'UPDATE_MANUAL_INSTALL_REQUIRED');
  assert.equal(goodUpdater.getAction(), 'open-dmg');

  const openUpdatePackage = (options) => goodUpdater.openUpdatePackage({
    showInFolder: (p) => { revealed = p; },
    ...options,
  });
  await assert.rejects(openUpdatePackage({ openPath: async () => 'no handler' }), { code: 'UPDATE_OPEN_FAILED' });
  assert.equal(goodUpdater.getState().status, 'ready');

  let opened = null;
  const result = await openUpdatePackage({ openPath: async (p) => { opened = p; return ''; } });
  assert.equal(result.action, 'open-dmg');
  assert.equal(opened, join(cacheDir, 'app-0.2.0.dmg'));
  assert.equal(revealed, null);

  const located = await openUpdatePackage({ reveal: true });
  assert.equal(located.action, 'reveal-dmg');
  assert.equal(revealed, join(cacheDir, 'app-0.2.0.dmg'));
});

test('Linux opens the verified deb with the system association and rejects a missing package', async (t) => {
  const payload = Buffer.from('desktop deb');
  const updater = createUpdater({
    currentVersion: '0.1.0',
    platform: 'linux',
    feedUrl: 'https://update.corp.example/desktop',
    cacheDir: tempDir(t),
    fetchText: async () => JSON.stringify({ version: '0.2.0', path: 'app-0.2.0.deb', sha512: sha512Base64(payload) }),
    downloadFile: async (_url, dest) => writeFileSync(dest, payload),
  });
  assert.equal(updater.getAction(), null);
  await updater.checkForUpdates();
  const { downloadedPath } = await updater.downloadUpdate();
  assert.equal(updater.getAction(), 'open-deb');
  let opened;
  assert.deepEqual(await updater.openUpdatePackage({ openPath: async (path) => { opened = path; return ''; } }), {
    action: 'open-deb', path: downloadedPath,
  });
  assert.equal(opened, downloadedPath);

  rmSync(downloadedPath);
  await assert.rejects(updater.openUpdatePackage({ showInFolder: () => assert.fail('must not show a missing package'), reveal: true }), {
    code: 'UPDATE_PACKAGE_CHANGED',
  });
  assert.equal(updater.getAction(), null);
  assert.equal(updater.getState().downloadedPath, null);
  assert.equal(updater.getState().error.code, 'UPDATE_PACKAGE_CHANGED');
});

test('NSIS revalidates the ready package before stopping the runtime and before handing off', async (t) => {
  const payload = Buffer.from('update installer');
  const updater = createUpdater({
    currentVersion: '0.1.0',
    platform: 'win32',
    resolveNsisScope: async () => '/currentuser',
    feedUrl: 'https://update.corp.example/desktop',
    cacheDir: tempDir(t),
    fetchText: async () => `version: 0.2.0\npath: setup.exe\nsha512: ${sha512Base64(payload)}\n`,
    fetchBuffer: async () => { throw new Error('no blockmap'); },
    downloadFile: async (_url, dest) => writeFileSync(dest, payload),
  });
  await updater.checkForUpdates();
  const { downloadedPath } = await updater.downloadUpdate();
  const spawnInstaller = () => assert.fail('must not start an altered installer');
  writeFileSync(downloadedPath, 'tampered');
  await assert.rejects(updater.applyUpdate({
    stopRuntime: async () => assert.fail('must not stop the runtime for an altered package'),
    spawnInstaller,
  }), { code: 'UPDATE_PACKAGE_CHANGED' });
  assert.equal(updater.getAction(), null);
  assert.equal(updater.getState().available.version, '0.2.0');

  await updater.checkForUpdates();
  await updater.downloadUpdate();
  await assert.rejects(updater.applyUpdate({
    stopRuntime: async () => { rmSync(downloadedPath); },
    spawnInstaller,
  }), { code: 'UPDATE_PACKAGE_CHANGED' });
  assert.equal(updater.getState().downloadedPath, null);
});

test('NSIS refuses duplicate or manual handoff and omits a missing process ID', async (t) => {
  const payload = Buffer.from('valid installer');
  const updater = createUpdater({
    currentVersion: '0.1.0',
    platform: 'win32',
    resolveNsisScope: async () => '/allusers',
    feedUrl: 'https://update.corp.example/desktop',
    cacheDir: tempDir(t),
    fetchText: async () => `version: 0.2.0\npath: setup.exe\nsha512: ${sha512Base64(payload)}\n`,
    fetchBuffer: async () => { throw new Error('no blockmap'); },
    downloadFile: async (_url, dest) => writeFileSync(dest, payload),
  });
  await updater.checkForUpdates();
  const { downloadedPath } = await updater.downloadUpdate();
  await assert.rejects(updater.openUpdatePackage({
    openPath: () => assert.fail('the system must not open the installer without confirmation'),
  }), { code: 'UPDATE_OPEN_FAILED' });
  assert.equal((await updater.openUpdatePackage({ reveal: true, showInFolder: () => {} })).action, 'reveal-nsis');

  const stopping = Promise.withResolvers();
  const stopped = Promise.withResolvers();
  const handoff = updater.applyUpdate({
    stopRuntime: async () => { stopping.resolve(); await stopped.promise; },
    spawnInstaller: async (_path, args) => assert.deepEqual(args, ['--updated', '/allusers']),
  });
  await stopping.promise;
  try {
    await assert.rejects(updater.applyUpdate({
      stopRuntime: async () => assert.fail('must stop the runtime once'),
      spawnInstaller: async () => assert.fail('must start only one installer'),
    }), { code: 'UPDATE_ACTION_IN_PROGRESS' });
  } finally {
    stopped.resolve();
  }
  assert.deepEqual(await handoff, { action: 'nsis-install', path: downloadedPath });
});

test('automatic NSIS upgrade matches the running installation directory even when another scope has a stale entry', async () => {
  const directory = 'C:\\Apps\\小原 Work';
  const options = {
    guid: '3fa730a8-e95c-45dc-9724-c525f3654136',
    execPath: `${directory}\\heluo-forge-enterprise.exe`,
    resolvePath: async (path) => path,
  };
  assert.equal(await readWindowsInstallScope({ ...options, readLocations: async () => ({ user: directory.toLowerCase(), machine: null }) }), '/currentuser');
  assert.equal(await readWindowsInstallScope({ ...options, readLocations: async () => ({ user: null, machine: directory }) }), '/allusers');
  assert.equal(await readWindowsInstallScope({ ...options, readLocations: async () => ({ user: directory.toLowerCase(), machine: 'C:\\Other' }) }), '/currentuser');
  assert.equal(await readWindowsInstallScope({ ...options, readLocations: async () => ({ user: 'C:\\Other', machine: directory }) }), '/allusers');
  assert.equal(await readWindowsInstallScope({ ...options, readLocations: async () => ({ user: directory, machine: directory }) }), null);
  assert.equal(await readWindowsInstallScope({ ...options, readLocations: async () => ({ user: null, machine: 'D:\\小原 Work' }) }), null);
  assert.equal(await readWindowsInstallScope({ ...options, guid: 'anything else', readLocations: async () => assert.fail('incorrect GUID must not query the registry') }), null);
});

test('an unconfirmed NSIS scope offers only a verified file location and never stops the workspace', async (t) => {
  const payload = Buffer.from('valid installer');
  let scope = '/currentuser';
  const updater = createUpdater({
    currentVersion: '0.1.0',
    platform: 'win32',
    resolveNsisScope: async () => scope,
    feedUrl: 'https://update.corp.example/desktop',
    cacheDir: tempDir(t),
    fetchText: async () => `version: 0.2.0\npath: setup.exe\nsha512: ${sha512Base64(payload)}\n`,
    fetchBuffer: async () => { throw new Error('no blockmap'); },
    downloadFile: async (_url, dest) => writeFileSync(dest, payload),
  });
  await updater.checkForUpdates();
  const { downloadedPath } = await updater.downloadUpdate();
  assert.equal(updater.getAction(), 'install-nsis');
  scope = '/allusers';
  const automatic = {
    stopRuntime: async () => assert.fail('the workspace must stay open'),
    spawnInstaller: async () => assert.fail('the installer must not start'),
  };
  await assert.rejects(updater.applyUpdate(automatic), { code: 'UPDATE_INSTALL_SCOPE_CHANGED' });
  assert.equal(updater.getAction(), 'reveal-nsis');
  await assert.rejects(updater.applyUpdate(automatic), { code: 'UPDATE_MANUAL_INSTALL_REQUIRED' });
  assert.deepEqual(await updater.openUpdatePackage({ showInFolder: (path) => assert.equal(path, downloadedPath) }), {
    action: 'reveal-nsis', path: downloadedPath,
  });
});

test('NSIS scope is rechecked after the workspace stops and a changed registration only allows locating the package', async (t) => {
  const payload = Buffer.from('valid installer');
  let scope = '/currentuser';
  const updater = createUpdater({
    currentVersion: '0.1.0', platform: 'win32', resolveNsisScope: async () => scope,
    feedUrl: 'https://update.corp.example/desktop', cacheDir: tempDir(t),
    fetchText: async () => `version: 0.2.0\npath: setup.exe\nsha512: ${sha512Base64(payload)}\n`,
    fetchBuffer: async () => { throw new Error('no blockmap'); },
    downloadFile: async (_url, dest) => writeFileSync(dest, payload),
  });
  await updater.checkForUpdates();
  await updater.downloadUpdate();
  await assert.rejects(updater.applyUpdate({
    stopRuntime: async () => { scope = '/allusers'; },
    spawnInstaller: async () => assert.fail('the old scope cannot be used after it changed'),
  }), { code: 'UPDATE_INSTALL_SCOPE_CHANGED' });
  assert.equal(updater.getAction(), 'reveal-nsis');
});

test('the updater rejects manifests for the wrong package format before offering a handoff', async (t) => {
  const updater = createUpdater({
    currentVersion: '0.1.0',
    platform: 'darwin',
    feedUrl: 'https://update.corp.example/desktop',
    cacheDir: tempDir(t),
    fetchText: async () => 'version: 0.2.0\npath: setup.exe\nsha512: abc==\n',
  });
  const checked = await updater.checkForUpdates();
  assert.equal(checked.status, 'error');
  assert.equal(checked.available, null);
  assert.equal(checked.error.code, 'UPDATE_MANIFEST_INVALID');
  assert.equal(updater.getAction(), null);
});

test('a fresh updater reuses only a cached package matching the current manifest and scopes reminders to the feed and channel', async (t) => {
  const cacheDir = tempDir(t);
  let payload = Buffer.from('first bytes');
  let fetches = 0;
  const options = {
    currentVersion: '0.1.0',
    platform: 'darwin',
    feedUrl: 'https://update.corp.example/desktop',
    cacheDir,
    fetchText: async () => `version: 0.2.0\npath: app.dmg\nsha512: ${sha512Base64(payload)}\n`,
    downloadFile: async (_url, dest) => { fetches++; writeFileSync(dest, payload); },
  };
  const prepare = async (updater) => {
    await updater.checkForUpdates();
    return updater.downloadUpdate();
  };
  const first = createUpdater(options);
  assert.equal((await prepare(first)).status, 'ready');
  const restarted = createUpdater(options);
  assert.match(restarted.getScopeKey(), /^[a-f0-9]{64}$/u);
  assert.equal(first.getScopeKey(), restarted.getScopeKey());
  assert.notEqual(first.getScopeKey(), createUpdater({ ...options, channel: 'beta' }).getScopeKey());
  assert.notEqual(first.getScopeKey(), createUpdater({ ...options, feedUrl: 'https://other.corp.example/desktop' }).getScopeKey());
  assert.equal((await prepare(restarted)).status, 'ready');
  assert.equal(fetches, 1);

  payload = Buffer.from('new manifest bytes with the same file name');
  const refreshed = await prepare(createUpdater(options));
  assert.equal(refreshed.status, 'ready');
  assert.equal(fetches, 2);
  assert.deepEqual(readFileSync(refreshed.downloadedPath), payload);
});

test('createUpdater falls back to full download on corrupted diff and saves baseline for next incremental update', async (t) => {
  const dir = tempDir(t);
  const cacheDir = join(dir, 'cache');
  const chunkA = Buffer.from('AAAA-prefix-0001');
  const chunkB = Buffer.from('BBBB-new-0002');
  const newExe = Buffer.concat([chunkA, chunkB]);
  const badOldExe = Buffer.from('CORRUPTED-OLD-BYTES-1234567890');
  const oldMap = makeBlockmap([chunkA, Buffer.from('BBBB-old-0002')]);
  const newMap = makeBlockmap([chunkA, chunkB]);

  const badOldPath = join(dir, 'bad-old.exe');
  const oldMapPath = join(dir, 'old.blockmap');
  writeFileSync(badOldPath, badOldExe);
  writeFileSync(oldMapPath, oldMap);

  let fullDownloaded = false;
  const manifestText = [
    'version: 0.2.0',
    'path: heluo-forge-enterprise-0.2.0-setup-x64.exe',
    `sha512: ${sha512Base64(newExe)}`,
  ].join('\n');

  const updater1 = createUpdater({
    currentVersion: '0.1.0',
    platform: 'win32',
    feedUrl: 'https://update.corp.example/desktop',
    cacheDir,
    previousInstallerPath: badOldPath,
    previousBlockmapPath: oldMapPath,
    fetchText: async () => manifestText,
    fetchBuffer: async (url, headers = {}) => {
      if (url.endsWith('.blockmap')) return newMap;
      const match = /^bytes=(\d+)-(\d+)$/u.exec(headers.Range);
      return newExe.subarray(Number(match[1]), Number(match[2]) + 1);
    },
    downloadFile: async (_url, dest) => {
      fullDownloaded = true;
      writeFileSync(dest, newExe);
    },
  });

  await updater1.checkForUpdates();
  const res1 = await updater1.downloadUpdate();
  assert.equal(res1.status, 'ready');
  assert.equal(fullDownloaded, true);
  assert.equal(res1.incremental, null);
  assert.equal(existsSync(join(cacheDir, 'baseline.json')), true);

  // Second updater without explicit previousInstallerPath automatically uses cached baseline.
  const chunkC = Buffer.from('CCCC-v3-0003');
  const v3Exe = Buffer.concat([chunkA, chunkC]);
  const v3Map = makeBlockmap([chunkA, chunkC]);
  const updater2 = createUpdater({
    currentVersion: '0.2.0',
    platform: 'win32',
    feedUrl: 'https://update.corp.example/desktop',
    cacheDir,
    fetchText: async () => [
      'version: 0.3.0',
      'path: heluo-forge-enterprise-0.3.0-setup-x64.exe',
      `sha512: ${sha512Base64(v3Exe)}`,
    ].join('\n'),
    fetchBuffer: async (url, headers = {}) => {
      if (url.endsWith('.blockmap')) return v3Map;
      const match = /^bytes=(\d+)-(\d+)$/u.exec(headers.Range);
      return v3Exe.subarray(Number(match[1]), Number(match[2]) + 1);
    },
    downloadFile: async () => {
      throw new Error('should reuse baseline from cacheDir');
    },
  });
  await updater2.checkForUpdates();
  const res2 = await updater2.downloadUpdate();
  assert.equal(res2.status, 'ready');
  assert.equal(res2.incremental.reusedBytes, chunkA.length);
  assert.deepEqual(readFileSync(res2.downloadedPath), v3Exe);
});

test('createUpdater transitions to error state when cacheDir is a regular file', async (t) => {
  const dir = tempDir(t);
  const notADir = join(dir, 'file-as-dir');
  writeFileSync(notADir, 'occupied');

  const updater = createUpdater({
    currentVersion: '0.1.0',
    platform: 'win32',
    feedUrl: 'https://update.corp.example/desktop',
    cacheDir: notADir,
    fetchText: async () => 'version: 0.2.0\npath: setup.exe\nsha512: abc==\n',
    downloadFile: async () => {},
  });
  await updater.checkForUpdates();
  const res = await updater.downloadUpdate();
  assert.equal(res.status, 'error');
  assert.equal(res.error.code, 'EEXIST');
});

test('createUpdater verifies Ed25519 manifest signature and rejects tampered manifest+artifact pairs', async (t) => {
  const dir = tempDir(t);
  const cacheDir = join(dir, 'cache');
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const publicPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();

  const goodExe = Buffer.from('signed-good-exe');
  const badExe = Buffer.from('tampered-evil-exe');
  const goodManifest = [
    'version: 0.5.0',
    'path: heluo-forge-enterprise-0.5.0-setup-x64.exe',
    `sha512: ${sha512Base64(goodExe)}`,
  ].join('\n');
  const parsedGood = parseUpdateManifest(goodManifest, 'win32');
  const sig = cryptoSign(
    null,
    Buffer.from(manifestSigningPayload({ platform: 'win32', channel: 'stable', manifest: parsedGood }), 'utf8'),
    privateKey,
  ).toString('base64');

  // Tampered server swaps both manifest sha512 and artifact without valid signature.
  const tamperedManifest = [
    'version: 0.5.0',
    'path: heluo-forge-enterprise-0.5.0-setup-x64.exe',
    `sha512: ${sha512Base64(badExe)}`,
  ].join('\n');

  const tamperedUpdater = createUpdater({
    currentVersion: '0.1.0',
    platform: 'win32',
    feedUrl: 'https://update.corp.example/desktop',
    publicKey: publicPem,
    requireSignature: true,
    cacheDir,
    fetchText: async (url) => (url.endsWith('.sig') ? sig : tamperedManifest),
  });
  const blocked = await tamperedUpdater.checkForUpdates();
  assert.equal(blocked.status, 'error');
  assert.equal(blocked.error.code, 'UPDATE_SIGNATURE_INVALID');

  const validUpdater = createUpdater({
    currentVersion: '0.1.0',
    platform: 'win32',
    feedUrl: 'https://update.corp.example/desktop',
    publicKey: publicPem,
    requireSignature: true,
    cacheDir,
    fetchText: async (url) => (url.endsWith('.sig') ? sig : goodManifest),
  });
  const ok = await validUpdater.checkForUpdates();
  assert.equal(ok.status, 'available');
  assert.equal(ok.available.version, '0.5.0');
});

test('允许内网 http 时不放松验签：配置了公钥时，http 源上签名无效或缺失的清单照样拒绝', async (t) => {
  const dir = tempDir(t);
  const cacheDir = join(dir, 'cache');
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const publicPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const artifact = 'heluo-forge-enterprise-0.5.0-setup-x64.exe';
  const exe = Buffer.from('intranet-exe');
  const tamperedExe = Buffer.from('tampered-evil-exe');
  const manifestFor = (bytes) => ['version: 0.5.0', `path: ${artifact}`, `sha512: ${sha512Base64(bytes)}`].join('\n');
  const signedManifest = manifestFor(exe);
  const sig = cryptoSign(
    null,
    Buffer.from(manifestSigningPayload({ platform: 'win32', channel: 'stable', manifest: parseUpdateManifest(signedManifest, 'win32') }), 'utf8'),
    privateKey,
  ).toString('base64');
  const feedUrl = 'http://update.corp.example/desktop';
  const base = { currentVersion: '0.1.0', platform: 'win32', feedUrl, cacheDir };

  // 改写流量的人把清单与安装包一起换掉：SHA-512 对得上，签名对不上。
  const swapped = createUpdater({ ...base, publicKey: publicPem, requireSignature: true, fetchText: async (url) => (url.endsWith('.sig') ? sig : manifestFor(tamperedExe)) });
  const blocked = await swapped.checkForUpdates();
  assert.equal(blocked.status, 'error');
  assert.equal(blocked.error.code, 'UPDATE_SIGNATURE_INVALID');
  assert.equal(blocked.available, null);

  // 源上根本没有签名文件。
  const unsigned = createUpdater({
    ...base,
    publicKey: publicPem,
    requireSignature: true,
    fetchText: async (url) => {
      if (url.endsWith('.sig')) throw new Error('404 Not Found');
      return signedManifest;
    },
  });
  const missing = await unsigned.checkForUpdates();
  assert.equal(missing.status, 'error');
  assert.equal(missing.available, null);

  // 有效签名的 http 源照常可用：想要来源认证的内网部署只需配置公钥，不必改回 https。
  const valid = createUpdater({ ...base, publicKey: publicPem, requireSignature: true, fetchText: async (url) => (url.endsWith('.sig') ? sig : signedManifest) });
  const ok = await valid.checkForUpdates();
  assert.equal(ok.status, 'available');
  assert.equal(ok.available.downloadUrl, `${feedUrl}/stable/${artifact}`);

  // 已知并接受的边界（2026-12-02 负责人裁决内网走 http 且不验签）：没有配公钥时，同一次改写不会被发现。
  // SHA-512 与安装包来自同一台服务器，只防损坏、不防冒充。这条断言如实记录边界，不是在保护什么。
  const unverified = createUpdater({ ...base, fetchText: async (url) => (url.endsWith('.sig') ? sig : manifestFor(tamperedExe)) });
  const accepted = await unverified.checkForUpdates();
  assert.equal(accepted.status, 'available');
  assert.equal(accepted.available.sha512, sha512Base64(tamperedExe));
});

test('createUpdater retains forced updates through timeouts and clears them after a successful check', async (t) => {
  const dir = tempDir(t);
  const cacheDir = join(dir, 'cache');

  // 1. Hanging feed times out cleanly when no force policy is persisted.
  const hangingUpdater = createUpdater({
    currentVersion: '0.1.0',
    platform: 'win32',
    feedUrl: 'https://update.corp.example/desktop',
    checkTimeoutMs: 30,
    cacheDir,
    fetchText: () => new Promise(() => {}),
  });
  const timedOut = await hangingUpdater.checkForUpdates();
  assert.equal(timedOut.status, 'error');
  assert.equal(timedOut.error.code, 'UPDATE_CHECK_TIMEOUT');

  // 2. A valid forced update persists policy.json.
  const forceUpdater = createUpdater({
    currentVersion: '0.1.0',
    platform: 'win32',
    feedUrl: 'https://update.corp.example/desktop',
    cacheDir,
    fetchText: async () => 'version: 0.6.0\npath: setup.exe\nsha512: abc==\nminSupportedVersion: 0.6.0\n',
  });
  const forced = await forceUpdater.checkForUpdates();
  assert.equal(forced.status, 'available');
  assert.equal(forced.available.force, true);

  // 3. Subsequent restart while offline still enforces persisted UPDATE_REQUIRED.
  let reachableManifest = null;
  const offlineUpdater = createUpdater({
    currentVersion: '0.1.0',
    platform: 'win32',
    feedUrl: 'https://update.corp.example/desktop',
    checkTimeoutMs: 30,
    cacheDir,
    fetchText: async () => {
      if (reachableManifest === null) throw new Error('ECONNREFUSED');
      return reachableManifest;
    },
  });
  const stillForced = await offlineUpdater.checkForUpdates();
  assert.equal(stillForced.status, 'available');
  assert.equal(stillForced.available.force, true);
  assert.equal(stillForced.available.fromPersistedPolicy, true);

  // 3b. A feed whose manifest.version <= currentVersion still enforces minSupportedVersion > currentVersion and keeps policy.json.
  reachableManifest = 'version: 0.1.0\npath: setup.exe\nsha512: abc==\nminSupportedVersion: 0.6.0\n';
  const stillUnsupported = await offlineUpdater.checkForUpdates();
  assert.equal(stillUnsupported.status, 'available');
  assert.equal(stillUnsupported.available.force, true);
  reachableManifest = null;
  const offlineAfterUnsupported = await offlineUpdater.checkForUpdates();
  assert.equal(offlineAfterUnsupported.status, 'available');
  assert.equal(offlineAfterUnsupported.available.force, true);
  assert.equal(offlineAfterUnsupported.available.fromPersistedPolicy, true);

  // 4. A successful check with no newer release clears the forced update.
  reachableManifest = 'version: 0.1.0\npath: setup.exe\nsha512: abc==\n';
  const cleared = await offlineUpdater.checkForUpdates();
  assert.equal(cleared.status, 'idle');
  assert.equal(cleared.available, null);

  reachableManifest = null;
  const offlineAgain = await offlineUpdater.checkForUpdates();
  assert.equal(offlineAgain.status, 'error');
  assert.equal(offlineAgain.available, null);

  // 5. Corrupted semver in policy.json fails cleanly as error instead of throwing, and cached verified installer works offline.
  writeFileSync(join(cacheDir, 'policy.json'), JSON.stringify({
    feedUrl: 'https://update.corp.example/desktop',
    channel: 'stable',
    targetVersion: 'not-a-semver',
    forceUpdate: true,
  }));
  const badPolicyResult = await offlineUpdater.checkForUpdates();
  assert.equal(badPolicyResult.status, 'error');

  const payload = Buffer.from('cached-forced-installer');
  const cachedUpdater = createUpdater({
    currentVersion: '0.1.0',
    platform: 'win32',
    resolveNsisScope: async () => '/currentuser',
    feedUrl: 'https://update.corp.example/desktop',
    cacheDir,
    fetchText: async () => `version: 0.6.0\npath: setup-0.6.0.exe\nsha512: ${sha512Base64(payload)}\nforceUpdate: true\n`,
    fetchBuffer: async () => Buffer.from('blockmap-bytes'),
    downloadFile: async (_url, dest) => writeFileSync(dest, payload),
  });
  await cachedUpdater.checkForUpdates();
  assert.equal((await cachedUpdater.downloadUpdate()).status, 'ready');

  const offlineWithCachedPackage = createUpdater({
    currentVersion: '0.1.0',
    platform: 'win32',
    resolveNsisScope: async () => '/currentuser',
    feedUrl: 'https://update.corp.example/desktop',
    cacheDir,
    fetchText: async () => { throw new Error('ECONNREFUSED'); },
  });
  const forcedOffline = await offlineWithCachedPackage.checkForUpdates();
  assert.equal(forcedOffline.status, 'available');
  assert.equal(forcedOffline.available.force, true);
  assert.equal(forcedOffline.available.fromPersistedPolicy, true);
  const readyOffline = await offlineWithCachedPackage.downloadUpdate();
  assert.equal(readyOffline.status, 'ready');
  assert.equal(offlineWithCachedPackage.getAction(), 'install-nsis');
});

test('NSIS applyUpdate passes /D=<nsisInstallDir> and cache pruning removes old installers without duplicating baseline', async (t) => {
  const cacheDir = tempDir(t);
  writeFileSync(join(cacheDir, 'old-0.1.0.exe'), 'old');
  writeFileSync(join(cacheDir, 'baseline-installer.bin'), 'stale-baseline');
  writeFileSync(join(cacheDir, 'notice.json'), '{"keep":true}');

  const payload = Buffer.from('new installer v0.2.0');
  const updater = createUpdater({
    currentVersion: '0.1.0',
    platform: 'win32',
    nsisInstallDir: 'D:\\Apps\\小原 Work',
    resolveNsisScope: async () => '/currentuser',
    feedUrl: 'https://update.corp.example/desktop',
    cacheDir,
    fetchText: async () => `version: 0.2.0\npath: setup-0.2.0.exe\nsha512: ${sha512Base64(payload)}\n`,
    fetchBuffer: async () => Buffer.from('blockmap-bytes'),
    downloadFile: async (_url, dest) => writeFileSync(dest, payload),
  });
  await updater.checkForUpdates();
  const { downloadedPath } = await updater.downloadUpdate();
  assert.equal(existsSync(join(cacheDir, 'old-0.1.0.exe')), false);
  assert.equal(existsSync(join(cacheDir, 'baseline-installer.bin')), false);
  assert.equal(existsSync(join(cacheDir, 'notice.json')), true);
  assert.equal(existsSync(downloadedPath), true);

  let spawnedArgs = null;
  await updater.applyUpdate({
    stopRuntime: async () => {},
    spawnInstaller: async (_path, args) => { spawnedArgs = args; return 42; },
  });
  assert.deepEqual(spawnedArgs, ['--updated', '/currentuser', '/D=D:\\Apps\\小原 Work']);

  const upToDateUpdater = createUpdater({
    currentVersion: '0.2.0',
    platform: 'win32',
    feedUrl: 'https://update.corp.example/desktop',
    cacheDir,
    fetchText: async () => `version: 0.2.0\npath: setup-0.2.0.exe\nsha512: ${sha512Base64(payload)}\n`,
  });
  writeFileSync(join(cacheDir, 'extra-stale.exe'), 'stale');
  const idleCheck = await upToDateUpdater.checkForUpdates();
  assert.equal(idleCheck.status, 'idle');
  assert.equal(existsSync(join(cacheDir, 'extra-stale.exe')), false);
  assert.equal(existsSync(downloadedPath), true, 'baseline installer referenced by baseline.json is retained');
});

test('windowsInstallerSpawnOptions keeps trailing /D= unquoted with windowsVerbatimArguments on win32', () => {
  const spacedInstaller = 'D:\\Update Cache\\Alice Smith\\setup.exe';
  const spacedDir = 'C:\\Program Files\\小原 Work';
  const winOpts = windowsInstallerSpawnOptions(spacedInstaller, ['--updated', '/allusers', `/D=${spacedDir}`], 'win32');
  assert.deepEqual(winOpts, {
    args: ['--updated', '/allusers', `/D=${spacedDir}`],
    options: {
      argv0: `"${spacedInstaller}"`,
      windowsVerbatimArguments: true,
    },
  });
  assert.deepEqual(
    windowsInstallerSpawnOptions('/tmp/setup.AppImage', ['--updated', '/allusers', `/D=${spacedDir}`], 'linux'),
    { args: ['--updated', '/allusers', `/D=${spacedDir}`], options: {} },
  );
  assert.deepEqual(
    windowsInstallerSpawnOptions(spacedInstaller, ['--updated', '/currentuser'], 'win32'),
    { args: ['--updated', '/currentuser'], options: {} },
  );
});

test('createUpdater rejects download with UPDATE_DISK_SPACE_LOW when statfs reports insufficient space', async (t) => {
  const cacheDir = tempDir(t);
  let downloaded = false;
  const payload = Buffer.from('installer-bytes');
  const updater = createUpdater({
    currentVersion: '0.1.0',
    platform: 'win32',
    feedUrl: 'https://update.corp.example/desktop',
    cacheDir,
    fetchText: async () => [
      'version: 0.2.0',
      'files:',
      '  - url: setup-0.2.0.exe',
      `    sha512: ${sha512Base64(payload)}`,
      '    size: 1048576',
    ].join('\n'),
    checkDiskSpace: async () => ({ bavail: 100, bsize: 512 }),
    downloadFile: async () => { downloaded = true; },
  });
  const checked = await updater.checkForUpdates();
  assert.equal(checked.status, 'available');
  const result = await updater.downloadUpdate();
  assert.equal(result.status, 'error');
  assert.equal(result.error?.code, 'UPDATE_DISK_SPACE_LOW');
  assert.equal(downloaded, false);
});


/** Deterministic bytes: the same package every run. */
function packageBytes(length, salt = 1) {
  let state = salt;
  return Buffer.from(Array.from({ length }, () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state % 256;
  }));
}

/** A package and its successor, block for block: of every `stride` blocks the first stays, the rest are replaced. */
function replacedBlocks(count, blockSize, stride = 2) {
  const block = (index, salt) => {
    const buffer = Buffer.alloc(blockSize, (index * 37 + salt * 89) % 251);
    buffer.write(`block-${index}-${salt}`, 0, 'latin1');
    return buffer;
  };
  const oldChunks = [];
  const newChunks = [];
  for (let index = 0; index < count; index += 1) {
    const same = index % stride === 0;
    oldChunks.push(same ? block(index, 0) : block(index, 1));
    newChunks.push(same ? block(index, 0) : block(index, 2));
  }
  return {
    oldBytes: Buffer.concat(oldChunks),
    newBytes: Buffer.concat(newChunks),
    oldMap: makeBlockmap(oldChunks),
    newMap: makeBlockmap(newChunks),
  };
}

/**
 * A Windows updater with the previous package and its blockmap at hand, so
 * that its download can be differential, and `options` for the rest of it.
 * It has just checked its feed.
 */
async function differentialDownload(t, { count = 12, blockSize = 64 * 1024, stride = 2, ...options } = {}) {
  const dir = tempDir(t);
  const { oldBytes, newBytes, oldMap, newMap } = replacedBlocks(count, blockSize, stride);
  const previousInstallerPath = join(dir, 'old.exe');
  const previousBlockmapPath = join(dir, 'old.blockmap');
  writeFileSync(previousInstallerPath, oldBytes);
  writeFileSync(previousBlockmapPath, oldMap);
  const updater = createUpdater({
    currentVersion: '0.1.0',
    platform: 'win32',
    resolveNsisScope: async () => '/currentuser',
    feedUrl: 'https://update.corp.example/desktop',
    cacheDir: join(dir, 'cache'),
    previousInstallerPath,
    previousBlockmapPath,
    fetchText: async () => `version: 0.2.0\npath: setup-0.2.0.exe\nsha512: ${sha512Base64(newBytes)}\n`,
    ...options,
  });
  await updater.checkForUpdates();
  return { updater, dir, newBytes, newMap, replaced: count - Math.ceil(count / stride) };
}

const dmgManifest = (payload, { size = true } = {}) => [
  'version: 0.2.0',
  ...(size ? ['files:', '  - url: app-0.2.0.dmg', `    sha512: ${sha512Base64(payload)}`, `    size: ${payload.length}`] : []),
  'path: app-0.2.0.dmg',
  `sha512: ${sha512Base64(payload)}`,
].join('\n');

/**
 * What an update server is asked for one package, and how much of its answer
 * reaches the client. `settings` is read as each request comes, so that the
 * server can change between two attempts. `limit` ends an answer early:
 * abruptly, as a dropped connection does; cleanly, before the promised
 * length; or by falling silent.
 */
function packageServer(settings) {
  const requests = [];
  const limit = { at: null, abrupt: true, silent: false, release: null };
  const request = async (url, { headers = {}, signal } = {}) => {
    const asked = typeof headers.Range === 'string' ? /^bytes=(\d+)-$/u.exec(headers.Range) : null;
    requests.push({ url, headers: { ...headers } });
    const ranges = settings.ranges !== false;
    const etag = settings.etag === undefined ? '"release-1"' : settings.etag;
    const responseHeaders = {
      ...(etag == null ? {} : { etag }),
      'accept-ranges': ranges ? 'bytes' : 'none',
    };
    if (asked !== null && settings.refuse === true) return new Response(null, { status: 416, headers: responseHeaders });
    // As a server that honors ranges does: only for the bytes asked, and only while the tag is the one it gave.
    const partial = asked !== null && ranges
      && (etag == null || headers['If-Range'] === undefined || headers['If-Range'] === etag);
    const from = partial ? Number(asked[1]) : 0;
    const body = settings.bytes.subarray(from);
    let sent = 0;
    const stream = new ReadableStream({
      start(controller) {
        signal?.addEventListener('abort', () => controller.error(signal.reason), { once: true });
      },
      // One turn of the event loop per chunk, as bytes arrive off a socket: what was written is on disk by the next.
      async pull(controller) {
        await new Promise((resolve) => setImmediate(resolve));
        if (limit.at !== null && sent >= limit.at) {
          if (limit.silent) return new Promise(() => {});
          limit.at = null;
          // What a dropping connection takes with it is whatever was sent and not yet written; a test that
          // must find bytes on disk holds the connection here until they are.
          await limit.release?.promise;
          if (limit.abrupt) controller.error(new TypeError('terminated'));
          else controller.close();
          return;
        }
        const end = Math.min(sent + (settings.chunkSize ?? 50), body.length, limit.at ?? body.length);
        controller.enqueue(body.subarray(sent, end));
        sent = end;
        if (end === body.length) controller.close();
      },
    });
    return new Response(stream, {
      status: partial ? 206 : 200,
      headers: {
        ...responseHeaders,
        ...(settings.length === false ? {} : { 'content-length': String(body.length) }),
        ...(partial ? { 'content-range': `bytes ${from}-${settings.bytes.length - 1}/${settings.bytes.length}` } : {}),
      },
    });
  };
  return { request, requests, limit, settings };
}

/** A macOS updater whose whole package comes from `server`: the cache is all that two of them share. */
async function desktopDownload(t, server, { payload, manifest = dmgManifest(payload), now } = {}) {
  const cacheDir = join(tempDir(t), 'cache');
  const options = {
    currentVersion: '0.1.0',
    platform: 'darwin',
    feedUrl: 'https://update.corp.example/desktop',
    cacheDir,
    fetchText: async () => manifest,
    downloadFile: createResumableDownload({ request: server.request }),
    ...(now === undefined ? {} : { now }),
  };
  // One run of the application: an updater that has just checked the feed.
  const run = async () => {
    const updater = createUpdater(options);
    await updater.checkForUpdates();
    return updater;
  };
  return { run, cacheDir, target: join(cacheDir, 'app-0.2.0.dmg') };
}

const askedHeaders = (server) => server.requests.map(({ headers }) => headers);

/**
 * The download under way, ended by the server only once at least `bytes` of what it sent are on
 * disk at `part`. How much a dropped connection finds written depends on the machine; the bytes a
 * test goes on with are made certain instead of assumed.
 */
/** The download's own outcome, or a failure if it is neither finished nor ended within a few seconds. */
function ending(download) {
  let timer;
  return Promise.race([
    download,
    new Promise((_resolve, reject) => { timer = setTimeout(() => reject(new Error('the download was not ended')), 5_000); }),
  ]).finally(() => clearTimeout(timer));
}

/** Resolves once at least `bytes` are on disk at `part`, or `over()` says to stop waiting. */
async function writtenAtLeast(part, bytes = 1, over = () => false) {
  const deadline = performance.now() + 10_000;
  while (!over() && performance.now() < deadline) {
    let written = 0;
    try { written = statSync(part).size; } catch { /* not there yet */ }
    if (written >= bytes) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
}

async function droppedAfter(download, server, part, bytes = 1) {
  const release = Promise.withResolvers();
  server.limit.release = release;
  let over = false;
  const settled = () => { over = true; release.resolve(); };
  download.then(settled, settled);
  await writtenAtLeast(part, bytes, () => over);
  release.resolve();
  return download;
}

test('coalesceBlockmapPlan fetches a short gap with the fetches around it and leaves a long stretch to be copied', () => {
  const K = 1024;
  const coalesced = coalesceBlockmapPlan({
    operations: [
      { type: 'reuse', oldOffset: 0, newOffset: 0, length: 100 * K },
      { type: 'fetch', newOffset: 100 * K, length: 200 * K },
      { type: 'reuse', oldOffset: 100 * K, newOffset: 300 * K, length: 16 * K },
      { type: 'fetch', newOffset: 316 * K, length: 50 * K },
      { type: 'reuse', oldOffset: 116 * K, newOffset: 366 * K, length: 16 * K + 1 },
      { type: 'fetch', newOffset: 382 * K + 1, length: 10 * K },
    ],
  });
  assert.deepEqual(coalesced.operations, [
    { type: 'reuse', oldOffset: 0, newOffset: 0, length: 100 * K },
    { type: 'fetch', newOffset: 100 * K, length: 266 * K },
    { type: 'reuse', oldOffset: 116 * K, newOffset: 366 * K, length: 16 * K + 1 },
    { type: 'fetch', newOffset: 382 * K + 1, length: 10 * K },
  ]);
  assert.equal(coalesced.reusedBytes, 116 * K + 1);
  assert.equal(coalesced.fetchBytes, 276 * K);
  assert.equal(coalesced.totalBytes, 392 * K + 1);

  // Two reuses side by side in the new file are one stretch between the fetches: the whole stretch is measured.
  const run = (second) => {
    const secondAt = 10 + 10 * K;
    return coalesceBlockmapPlan({
      operations: [
        { type: 'fetch', newOffset: 0, length: 10 },
        { type: 'reuse', oldOffset: 500, newOffset: 10, length: 10 * K },
        { type: 'reuse', oldOffset: 900, newOffset: secondAt, length: second },
        { type: 'fetch', newOffset: secondAt + second, length: 10 },
      ],
    });
  };
  assert.deepEqual(run(10 * K).operations.map((operation) => operation.type), ['fetch', 'reuse', 'reuse', 'fetch']);
  assert.deepEqual(run(6 * K).operations, [{ type: 'fetch', newOffset: 0, length: 16 * K + 20 }]);

  // Nothing is longer than one range, copied or fetched.
  const M = 1024 * 1024;
  const split = coalesceBlockmapPlan({
    operations: [
      { type: 'fetch', newOffset: 0, length: 9 * M },
      { type: 'reuse', oldOffset: 7, newOffset: 9 * M, length: 4 * M + 3 },
    ],
  });
  assert.deepEqual(split.operations, [
    { type: 'fetch', newOffset: 0, length: 4 * M },
    { type: 'fetch', newOffset: 4 * M, length: 4 * M },
    { type: 'fetch', newOffset: 8 * M, length: M },
    { type: 'reuse', oldOffset: 7, newOffset: 9 * M, length: 4 * M },
    { type: 'reuse', oldOffset: 7 + 4 * M, newOffset: 13 * M, length: 3 },
  ]);
  assert.equal(split.fetchBytes, 9 * M);
  assert.equal(split.reusedBytes, 4 * M + 3);
});

test('a coalesced plan rebuilds the new package byte for byte, whatever it merges and splits', () => {
  let seed = 793;
  const random = () => (seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648) / 2_147_483_648;
  for (let round = 0; round < 80; round += 1) {
    const blockSize = [512, 2048, 20 * 1024, 300 * 1024][round % 4];
    const count = 12 + Math.floor(random() * 30);
    const block = (index, salt) => {
      const buffer = Buffer.alloc(blockSize, (index * 37 + salt * 89) % 251);
      buffer.write(`block-${index}-${salt}`, 0, 'latin1');
      return buffer;
    };
    const oldChunks = [];
    const newChunks = [];
    for (let index = 0; index < count; index += 1) {
      const same = random() < 0.6;
      oldChunks.push(same ? block(index, 0) : block(index, 1));
      newChunks.push(same ? block(index, 0) : block(index, 2));
    }
    const oldBytes = Buffer.concat(oldChunks);
    const newBytes = Buffer.concat(newChunks);
    const raw = planBlockmapDownload({ oldBlockmap: parseBlockmap(makeBlockmap(oldChunks)), newBlockmap: parseBlockmap(makeBlockmap(newChunks)) });
    const plan = coalesceBlockmapPlan(raw);

    // From the first byte to the last, each operation where the one before it ends.
    let at = 0;
    for (const operation of plan.operations) {
      assert.equal(operation.newOffset, at, `round ${round}: operations must be contiguous`);
      assert.ok(operation.length > 0 && operation.length <= 4 * 1024 * 1024, `round ${round}: operation length ${operation.length}`);
      at += operation.length;
    }
    assert.equal(at, newBytes.length);
    assert.equal(plan.totalBytes, newBytes.length);
    assert.equal(plan.reusedBytes + plan.fetchBytes, plan.totalBytes);
    // A gap is never left out: what is copied after coalescing is at most what the raw plan copied.
    assert.ok(plan.reusedBytes <= raw.reusedBytes, `round ${round}`);

    const rebuilt = Buffer.alloc(newBytes.length);
    for (const operation of plan.operations) {
      const source = operation.type === 'reuse'
        ? oldBytes.subarray(operation.oldOffset, operation.oldOffset + operation.length)
        : newBytes.subarray(operation.newOffset, operation.newOffset + operation.length);
      assert.equal(source.length, operation.length, `round ${round}: ${operation.type} ${JSON.stringify(operation)}`);
      source.copy(rebuilt, operation.newOffset);
    }
    assert.deepEqual(rebuilt, newBytes, `round ${round}`);
  }
});

test('a differential download fetches its ranges four at a time and asks a dropped one again', async (t) => {
  const ranges = [];
  const attempts = new Map();
  let inFlight = 0;
  let peak = 0;
  const { updater, newBytes, newMap } = await differentialDownload(t, {
    count: 40,
    blockmapRetryDelaysMs: [1, 5],
    fetchBuffer: async (url, headers = {}) => {
      if (url.endsWith('.blockmap')) return newMap;
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setImmediate(resolve));
      inFlight -= 1;
      ranges.push(headers.Range);
      const tries = (attempts.get(headers.Range) ?? 0) + 1;
      attempts.set(headers.Range, tries);
      // The fourth block is dropped on each of its first two attempts; the third carries it.
      if (headers.Range === 'bytes=196608-262143' && tries <= 2) throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
      const match = /^bytes=(\d+)-(\d+)$/u.exec(headers.Range);
      return newBytes.subarray(Number(match[1]), Number(match[2]) + 1);
    },
    downloadFile: async () => assert.fail('the differential download should succeed'),
  });
  const ready = await updater.downloadUpdate();
  assert.equal(ready.status, 'ready');
  assert.equal(peak, 4, 'four ranges are under way at once');
  assert.equal(new Set(ranges).size, 20, 'each replaced block is one request');
  assert.equal(ranges.length, 22, 'the dropped range is asked two more times');
  assert.equal(attempts.get('bytes=196608-262143'), 3);
  assert.deepEqual(ready.incremental, { reusedBytes: 20 * 64 * 1024, fetchBytes: 20 * 64 * 1024, totalBytes: newBytes.length });
  assert.deepEqual(readFileSync(ready.downloadedPath), newBytes);
});

test('a server that refuses a range is not asked for it again: the package is fetched whole at once', async (t) => {
  const refusals = [
    ['the whole file for a range', Object.assign(new Error('range not honored'), { code: 'UPDATE_RANGE_UNSUPPORTED' })],
    ['HTTP 416', Object.assign(new Error('HTTP 416 fetching range'), { code: 'UPDATE_HTTP_ERROR', status: 416 })],
    ['HTTP 404', Object.assign(new Error('HTTP 404 fetching range'), { code: 'UPDATE_HTTP_ERROR', status: 404 })],
    ['a response of another length', null],
  ];
  for (const [name, refusal] of refusals) {
    let asked = 0;
    let fetchedWhole = 0;
    const { updater, newBytes, newMap } = await differentialDownload(t, {
      blockmapRetryDelaysMs: [1, 1],
      fetchBuffer: async (url) => {
        if (url.endsWith('.blockmap')) return newMap;
        asked += 1;
        if (refusal === null) return newBytes.subarray(0, 5);
        throw refusal;
      },
      downloadFile: async (_url, dest) => {
        fetchedWhole += 1;
        writeFileSync(dest, newBytes);
      },
    });
    const ready = await updater.downloadUpdate();
    assert.equal(ready.status, 'ready', name);
    assert.equal(ready.incremental, null, name);
    assert.equal(asked, 4, `${name}: one attempt per worker, none retried`);
    assert.equal(fetchedWhole, 1, name);
    assert.deepEqual(readFileSync(ready.downloadedPath), newBytes, name);
  }
});

test('a range the server cannot serve for the moment is asked again before the package is fetched whole', async (t) => {
  const asked = [];
  const { updater, newBytes, newMap } = await differentialDownload(t, {
    // One range: three replaced blocks in a row.
    stride: 4,
    count: 4,
    blockmapRetryDelaysMs: [1, 1],
    fetchBuffer: async (url, headers = {}) => {
      if (url.endsWith('.blockmap')) return newMap;
      asked.push(headers.Range);
      throw Object.assign(new Error('HTTP 503 fetching range'), { code: 'UPDATE_HTTP_ERROR', status: 503 });
    },
    downloadFile: async (_url, dest) => writeFileSync(dest, newBytes),
  });
  const ready = await updater.downloadUpdate();
  assert.equal(ready.status, 'ready');
  assert.equal(ready.incremental, null);
  // Asked once, then twice more after a pause, before the package is fetched whole.
  assert.deepEqual(asked, ['bytes=65536-262143', 'bytes=65536-262143', 'bytes=65536-262143']);
  assert.deepEqual(readFileSync(ready.downloadedPath), newBytes);
});

test('a differential download that would fetch most of the package is not started', async (t) => {
  const blockmapRequests = [];
  let rangeRequests = 0;
  // One block of twenty stays: 95% would be fetched.
  const { updater, newBytes, newMap, dir } = await differentialDownload(t, {
    stride: 20,
    count: 20,
    fetchBuffer: async (url) => {
      if (!url.endsWith('.blockmap')) rangeRequests += 1;
      blockmapRequests.push(url);
      return newMap;
    },
    downloadFile: async (_url, dest) => writeFileSync(dest, newBytes),
  });
  const ready = await updater.downloadUpdate();
  assert.equal(ready.status, 'ready');
  assert.equal(ready.incremental, null);
  assert.equal(rangeRequests, 0);
  // The blockmap read to plan the download is the one kept for the next; it is not fetched twice.
  assert.equal(blockmapRequests.length, 1);
  assert.equal(existsSync(join(dir, 'cache', 'baseline.json')), true);
});

test('a range the server answers with the whole file is dropped unread', async (t) => {
  const pulls = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (String(url).endsWith('.blockmap')) return new Response(newMap);
    pulls.push('asked');
    let sent = 0;
    // The whole package, in pieces, where one range was asked for.
    return new Response(new ReadableStream({
      pull(controller) {
        pulls.push('chunk');
        controller.enqueue(newBytes.subarray(sent, sent + 64 * 1024));
        sent += 64 * 1024;
        if (sent >= newBytes.length) controller.close();
      },
      cancel() {
        pulls.push('cancelled');
      },
    }), { status: 200 });
  });
  const { updater, newBytes, newMap } = await differentialDownload(t, { fetchBuffer: undefined, downloadFile: async (_url, dest) => writeFileSync(dest, newBytes) });
  const ready = await updater.downloadUpdate();
  assert.equal(ready.status, 'ready');
  assert.equal(ready.incremental, null);
  assert.equal(pulls.filter((entry) => entry === 'asked').length, 4);
  assert.equal(pulls.filter((entry) => entry === 'cancelled').length, 4, 'each such answer is cancelled');
  assert.ok(pulls.filter((entry) => entry === 'chunk').length < 16, 'and not read');
});

test('an interrupted full download keeps its bytes, and the next run continues from them', async (t) => {
  const payload = packageBytes(1000);
  const server = packageServer({ bytes: payload });
  const { run, target } = await desktopDownload(t, server, { payload });
  const part = `${target}.part`;

  // The connection drops 400 bytes in, once some of them are on disk.
  server.limit.at = 400;
  const dropped = await droppedAfter((await run()).downloadUpdate(), server, part);
  assert.equal(dropped.status, 'error');
  assert.equal(existsSync(target), false, 'nothing unverified reaches the package');
  const kept = statSync(part).size;
  assert.ok(kept > 0 && kept <= 400, `kept ${kept}`);
  assert.deepEqual(JSON.parse(readFileSync(`${part}.json`, 'utf8')), {
    version: '0.2.0', sha512: sha512Base64(payload), etag: '"release-1"', acceptRanges: true, totalBytes: 1000,
  });

  // The next run of the application: it asks for the rest, and only the verified package reaches the target.
  const second = await run();
  const ready = await second.downloadUpdate();
  assert.equal(ready.status, 'ready');
  assert.equal(ready.incremental, null);
  assert.deepEqual(askedHeaders(server), [{}, { Range: `bytes=${kept}-`, 'If-Range': '"release-1"' }]);
  assert.deepEqual(readFileSync(ready.downloadedPath), payload);
  assert.equal(existsSync(part), false);
  assert.equal(existsSync(`${part}.json`), false);

  // An answer that ends cleanly before its promised length is kept just the same.
  const other = packageServer({ bytes: payload });
  const next = await desktopDownload(t, other, { payload });
  const third = await next.run();
  Object.assign(other.limit, { at: 400, abrupt: false });
  const short = await third.downloadUpdate();
  assert.equal(short.status, 'error');
  assert.equal(short.error.code, 'UPDATE_DOWNLOAD_INCOMPLETE');
  assert.equal(statSync(`${next.target}.part`).size, 400);
  Object.assign(other.limit, { at: null, abrupt: true });
  assert.equal((await (await next.run()).downloadUpdate()).status, 'ready');
  assert.deepEqual(askedHeaders(other), [{}, { Range: 'bytes=400-', 'If-Range': '"release-1"' }]);
});

test('kept bytes are continued only on the server’s terms; otherwise the package is fetched whole again', async (t) => {
  const cases = [
    ['entity-tag and ranges', {}, {}, (kept) => [{}, { Range: `bytes=${kept}-`, 'If-Range': '"release-1"' }]],
    ['no entity-tag, ranges offered', { etag: null }, {}, (kept) => [{}, { Range: `bytes=${kept}-` }]],
    ['no entity-tag, ranges not offered', { etag: null, ranges: false }, {}, () => [{}, {}]],
    ['ranges no longer honored', {}, { ranges: false }, (kept) => [{}, { Range: `bytes=${kept}-`, 'If-Range': '"release-1"' }]],
    ['range refused with 416', {}, { refuse: true }, (kept) => [{}, { Range: `bytes=${kept}-`, 'If-Range': '"release-1"' }, {}]],
    ['another release under the same name', {}, { etag: '"release-2"' }, (kept) => [{}, { Range: `bytes=${kept}-`, 'If-Range': '"release-1"' }]],
  ];
  for (const [name, first, later, expected] of cases) {
    const payload = packageBytes(1000);
    const server = packageServer({ bytes: payload, ...first });
    const { run, target } = await desktopDownload(t, server, { payload });
    server.limit.at = 400;
    assert.equal((await droppedAfter((await run()).downloadUpdate(), server, `${target}.part`)).status, 'error', name);
    const kept = statSync(`${target}.part`).size;
    Object.assign(server.settings, later);
    const ready = await (await run()).downloadUpdate();
    assert.equal(ready.status, 'ready', name);
    assert.deepEqual(askedHeaders(server), expected(kept), name);
    assert.deepEqual(readFileSync(ready.downloadedPath), payload, name);
    assert.equal(existsSync(`${target}.part`), false, name);
    assert.equal(existsSync(`${target}.part.json`), false, name);
  }
});

test('continued bytes that do not add up are dropped, and the package is fetched again from the first byte', async (t) => {
  const payload = packageBytes(1000);
  // The manifest describes what the server serves now; the kept bytes are of what it served before.
  const server = packageServer({ bytes: Buffer.concat([packageBytes(400, 9), payload.subarray(400)]) });
  const { run, target } = await desktopDownload(t, server, { payload });
  server.limit.at = 400;
  await droppedAfter((await run()).downloadUpdate(), server, `${target}.part`);
  const kept = statSync(`${target}.part`).size;
  server.settings.bytes = payload;
  const ready = await (await run()).downloadUpdate();
  assert.equal(ready.status, 'ready');
  assert.deepEqual(askedHeaders(server), [{}, { Range: `bytes=${kept}-`, 'If-Range': '"release-1"' }, {}]);
  assert.deepEqual(readFileSync(ready.downloadedPath), payload);
  assert.equal(existsSync(`${target}.part`), false);
});

test('a package that does not verify is dropped and not asked for again', async (t) => {
  const payload = packageBytes(1000);
  const server = packageServer({ bytes: packageBytes(1000, 5) });
  const { run, target } = await desktopDownload(t, server, { payload });
  const failed = await (await run()).downloadUpdate();
  assert.equal(failed.status, 'error');
  assert.equal(failed.error.code, 'UPDATE_CHECKSUM_MISMATCH');
  assert.equal(server.requests.length, 1);
  assert.equal(existsSync(target), false);
  assert.equal(existsSync(`${target}.part`), false);
  assert.equal(existsSync(`${target}.part.json`), false);
});

test('kept bytes that are not this package’s are dropped before anything is asked', async (t) => {
  const payload = packageBytes(1000);
  const elsewhere = packageBytes(1000, 5);
  const note = { version: '0.2.0', sha512: sha512Base64(payload), etag: '"release-1"', acceptRanges: true, totalBytes: 1000 };
  const cases = [
    ['of another version', (part) => writeFileSync(`${part}.json`, JSON.stringify({ ...note, version: '9.9.9' }))],
    ['of another package', (part) => writeFileSync(`${part}.json`, JSON.stringify({ ...note, sha512: sha512Base64(elsewhere) }))],
    ['longer than the package', () => {}],
    ['with a note that cannot be read', (part) => writeFileSync(`${part}.json`, '{ not json')],
    ['with no note', (part) => rmSync(`${part}.json`)],
    ['a link to another file', (part, target) => { rmSync(part); symlinkSync(`${target}-elsewhere`, part); }],
  ];
  let index = 0;
  for (const [name, spoil] of cases) {
    const server = packageServer({ bytes: payload });
    const { run, cacheDir, target } = await desktopDownload(t, server, { payload });
    const part = `${target}.part`;
    mkdirSync(cacheDir, { recursive: true });
    writeFileSync(part, name === 'longer than the package' ? Buffer.alloc(1001) : payload.subarray(0, 400));
    writeFileSync(`${part}.json`, JSON.stringify(note));
    writeFileSync(`${target}-elsewhere`, 'a file of someone else');
    spoil(part, target);
    const ready = await (await run()).downloadUpdate();
    assert.equal(ready.status, 'ready', name);
    assert.deepEqual(askedHeaders(server), [{}], `${index++} ${name}: the package is asked for whole, once`);
    assert.deepEqual(readFileSync(ready.downloadedPath), payload, name);
    assert.equal(existsSync(part), false, name);
    assert.equal(existsSync(`${part}.json`), false, name);
    assert.equal(readFileSync(`${target}-elsewhere`, 'utf8'), 'a file of someone else', name);
  }
});

test('kept bytes that are already the whole package are verified where they are, without asking the server', async (t) => {
  const payload = packageBytes(1000);
  const server = packageServer({ bytes: payload });
  const { run, cacheDir, target } = await desktopDownload(t, server, { payload });
  mkdirSync(cacheDir, { recursive: true });
  writeFileSync(`${target}.part`, payload);
  writeFileSync(`${target}.part.json`, JSON.stringify({ version: '0.2.0', sha512: sha512Base64(payload), etag: '"release-1"', acceptRanges: true, totalBytes: 1000 }));
  const ready = await (await run()).downloadUpdate();
  assert.equal(ready.status, 'ready');
  assert.equal(server.requests.length, 0);
  assert.deepEqual(readFileSync(ready.downloadedPath), payload);
  assert.equal(existsSync(`${target}.part`), false);
  assert.equal(existsSync(`${target}.part.json`), false);
});

// The server falls silent on purpose: a download that cannot be ended would never answer, so the case is bounded.
test('a download ended by the user keeps its bytes and leaves the update available to be asked for again', { timeout: 20_000 }, async (t) => {
  const payload = packageBytes(1000);
  const server = packageServer({ bytes: payload });
  const { run, target } = await desktopDownload(t, server, { payload });
  const part = `${target}.part`;
  const updater = await run();
  // The server falls silent after 300 bytes; the download is ended once some of them are on disk.
  Object.assign(server.limit, { at: 300, silent: true });
  const downloading = updater.downloadUpdate();
  await writtenAtLeast(part);
  updater.cancelDownload();
  await assert.rejects(ending(downloading), { code: 'UPDATE_DOWNLOAD_CANCELLED' });
  assert.equal(updater.getState().status, 'available');
  assert.equal(existsSync(target), false);
  const kept = statSync(part).size;
  assert.ok(kept > 0 && kept <= 300, `kept ${kept}`);

  // Asking again continues from what was kept.
  Object.assign(server.limit, { at: null, silent: false });
  const ready = await updater.downloadUpdate();
  assert.equal(ready.status, 'ready');
  assert.deepEqual(askedHeaders(server), [{}, { Range: `bytes=${kept}-`, 'If-Range': '"release-1"' }]);
  assert.deepEqual(readFileSync(ready.downloadedPath), payload);

  // The signal of the caller ends a download the same way; with none under way there is nothing to end.
  updater.cancelDownload();
  assert.equal(updater.getState().status, 'ready');
  const leaving = new AbortController();
  const silent = packageServer({ bytes: payload });
  const other = await desktopDownload(t, silent, { payload });
  Object.assign(silent.limit, { at: 300, silent: true });
  const last = await other.run();
  const ended = last.downloadUpdate({ signal: leaving.signal });
  await writtenAtLeast(`${other.target}.part`);
  leaving.abort();
  await assert.rejects(ending(ended), { code: 'UPDATE_DOWNLOAD_CANCELLED' });
  assert.equal(last.getState().status, 'available');
});

test('a download that runs out of disk drops the bytes it kept, as one refused for lack of space does', async (t) => {
  const payload = packageBytes(1000);
  const full = [Object.assign(new Error('no space left on device'), { code: 'ENOSPC' }), null];
  for (const [index, failure] of full.entries()) {
    const cacheDir = tempDir(t);
    const target = join(cacheDir, 'app-0.2.0.dmg');
    writeFileSync(`${target}.part`, payload.subarray(0, 400));
    writeFileSync(`${target}.part.json`, JSON.stringify({ version: '0.2.0', sha512: sha512Base64(payload), etag: '"release-1"', acceptRanges: true, totalBytes: 1000 }));
    const updater = createUpdater({
      currentVersion: '0.1.0', platform: 'darwin', cacheDir,
      feedUrl: 'https://update.corp.example/desktop',
      fetchText: async () => dmgManifest(payload),
      ...(failure === null ? { checkDiskSpace: async () => ({ bavail: 1, bsize: 512 }) } : {}),
      downloadFile: async () => { throw failure ?? new Error('the space was not checked first'); },
    });
    await updater.checkForUpdates();
    const failed = await updater.downloadUpdate();
    assert.equal(failed.status, 'error');
    assert.equal(failed.error.code, failure === null ? 'UPDATE_DISK_SPACE_LOW' : 'ENOSPC', String(index));
    assert.equal(existsSync(`${target}.part`), false, String(index));
    assert.equal(existsSync(`${target}.part.json`), false, String(index));
  }
});

test('pruning removes what interrupted downloads left of other packages, and nothing else', async (t) => {
  const payload = packageBytes(1000);
  const server = packageServer({ bytes: payload });
  const { run, cacheDir } = await desktopDownload(t, server, { payload });
  mkdirSync(cacheDir, { recursive: true });
  for (const name of ['app-0.1.0.dmg.part', 'app-0.1.0.dmg.part.json', 'app-0.2.0.dmg.part.json.tmp', 'notice.json', 'baseline.json']) {
    writeFileSync(join(cacheDir, name), '{}');
  }
  assert.equal((await (await run()).downloadUpdate()).status, 'ready');
  assert.deepEqual(readdirSync(cacheDir).sort(), ['app-0.2.0.dmg', 'baseline.json', 'notice.json']);

  // A check that finds nothing to update prunes the same way.
  const idle = createUpdater({
    currentVersion: '0.2.0', platform: 'darwin', cacheDir,
    feedUrl: 'https://update.corp.example/desktop',
    fetchText: async () => dmgManifest(payload),
    downloadFile: async () => assert.fail('nothing to download'),
  });
  writeFileSync(join(cacheDir, 'app-0.3.0.dmg.part'), 'left by a withdrawn release');
  writeFileSync(join(cacheDir, 'app-0.3.0.dmg.part.json'), '{}');
  assert.equal((await idle.checkForUpdates()).status, 'idle');
  // Up to date, the cache keeps only what a later differential download can start from.
  assert.deepEqual(readdirSync(cacheDir).sort(), ['baseline.json', 'notice.json']);
});

test('a leftover beside a package that is already in place and verified goes with the next download', async (t) => {
  const payload = packageBytes(1000);
  const server = packageServer({ bytes: payload });
  const { run, cacheDir, target } = await desktopDownload(t, server, { payload });
  mkdirSync(cacheDir, { recursive: true });
  writeFileSync(target, payload);
  writeFileSync(`${target}.part`, payload.subarray(0, 400));
  writeFileSync(`${target}.part.json`, '{}');
  const ready = await (await run()).downloadUpdate();
  assert.equal(ready.status, 'ready');
  assert.equal(server.requests.length, 0);
  assert.equal(existsSync(`${target}.part`), false);
  assert.equal(existsSync(`${target}.part.json`), false);
});

/** Rates are fractions of a second away from round; what is asserted is the rate, not its last bit. */
const wholeRates = (events) => events.map((event) => ({ ...event, bytesPerSecond: event.bytesPerSecond === null ? null : Math.round(event.bytesPerSecond) }));

test('download progress is reported first and last, at most every 200 ms in between, with the rate of the wire', async (t) => {
  let clock = 0;
  const payload = packageBytes(1000);
  const events = [];
  const updater = createUpdater({
    currentVersion: '0.1.0', platform: 'darwin', cacheDir: tempDir(t), now: () => clock,
    feedUrl: 'https://update.corp.example/desktop',
    fetchText: async () => dmgManifest(payload),
    // A download of the caller's own, told step by step: the clock, then the bytes that arrived.
    downloadFile: async (_url, dest, { onProgress } = {}) => {
      for (const [at, bytes] of [[100, 100], [200, 100], [350, 100], [400, 200], [3000, 100], [5000, 200], [5200, 200]]) {
        clock = at;
        onProgress(bytes, 1000);
      }
      writeFileSync(dest, payload);
    },
  });
  await updater.checkForUpdates();
  const ready = await updater.downloadUpdate({ onProgress: (event) => events.push(event) });
  assert.equal(ready.status, 'ready');
  const shape = { phase: 'downloading', totalBytes: 1000, incremental: false };
  assert.deepEqual(wholeRates(events), [
    { ...shape, percent: 0, transferredBytes: 0, bytesPerSecond: null },
    { ...shape, percent: 20, transferredBytes: 200, bytesPerSecond: 1000 },
    { ...shape, percent: 50, transferredBytes: 500, bytesPerSecond: 1250 },
    { ...shape, percent: 60, transferredBytes: 600, bytesPerSecond: 200 },
    { ...shape, percent: 80, transferredBytes: 800, bytesPerSecond: 160 },
    // Five seconds on, the first seconds are no longer part of the rate.
    { ...shape, percent: 100, transferredBytes: 1000, bytesPerSecond: 200 },
    { ...shape, percent: 100, transferredBytes: 1000, bytesPerSecond: 200 },
    { phase: 'verifying', percent: 100, transferredBytes: 1000, totalBytes: 1000, bytesPerSecond: null, incremental: false },
  ]);
});

test('a differential download counts the reused bytes as progress, and only the fetched bytes as rate', async (t) => {
  let clock = 0;
  const events = [];
  const { updater, newBytes, newMap } = await differentialDownload(t, {
    count: 8,
    now: () => clock,
    fetchBuffer: async (url, headers = {}, { onProgress } = {}) => {
      if (url.endsWith('.blockmap')) return newMap;
      clock += 400;
      onProgress(64 * 1024);
      const match = /^bytes=(\d+)-(\d+)$/u.exec(headers.Range);
      return newBytes.subarray(Number(match[1]), Number(match[2]) + 1);
    },
    downloadFile: async () => assert.fail('the differential download should succeed'),
  });
  const ready = await updater.downloadUpdate({ onProgress: (event) => events.push(event) });
  assert.equal(ready.status, 'ready');
  const totalBytes = 8 * 64 * 1024;
  const half = { phase: 'downloading', percent: 50, transferredBytes: totalBytes / 2, totalBytes, bytesPerSecond: 163_840, incremental: true };
  assert.deepEqual(wholeRates(events), [
    { phase: 'downloading', percent: 0, transferredBytes: 0, totalBytes, bytesPerSecond: null, incremental: true },
    half, half, half, half,
    { phase: 'downloading', percent: 100, transferredBytes: totalBytes, totalBytes, bytesPerSecond: 163_840, incremental: true },
    { phase: 'verifying', percent: 100, transferredBytes: totalBytes, totalBytes, bytesPerSecond: null, incremental: true },
  ]);
});

test('a download of unknown length reports no percentage, and a reader that throws is no failure of the download', async (t) => {
  const payload = packageBytes(1000);
  const events = [];
  const server = packageServer({ bytes: payload, length: false });
  const { run } = await desktopDownload(t, server, { payload, manifest: dmgManifest(payload, { size: false }) });
  const ready = await (await run()).downloadUpdate({ onProgress: (event) => events.push(event) });
  assert.equal(ready.status, 'ready');
  assert.ok(events.length >= 3);
  for (const event of events) {
    assert.equal(event.percent, null);
    assert.equal(event.totalBytes, null);
  }
  let transferred = 0;
  for (const event of events) {
    assert.ok(event.transferredBytes >= transferred);
    transferred = event.transferredBytes;
  }
  assert.equal(events.at(-2).transferredBytes, 1000);
  assert.equal(events.at(-1).phase, 'verifying');

  const throwing = packageServer({ bytes: payload });
  const other = await desktopDownload(t, throwing, { payload });
  const still = await (await other.run()).downloadUpdate({ onProgress: () => { throw new Error('nobody is listening'); } });
  assert.equal(still.status, 'ready');
});

test('releaseNotes is read from YAML and JSON as plain text within its limits, and stays outside the signature', async (t) => {
  const head = ['version: 0.2.1', 'path: setup.exe', 'sha512: abc=='];
  const yaml = (...lines) => parseUpdateManifest([...head, ...lines].join('\n'), 'win32').releaseNotes;
  assert.equal(yaml(), undefined, 'a manifest without a summary');
  assert.equal(yaml("releaseNotes: '修复登录后偶发退出'"), '修复登录后偶发退出');
  assert.equal(yaml('releaseNotes: 修复登录后偶发退出'), '修复登录后偶发退出');
  assert.equal(yaml('releaseNotes: "启动更快   了"'), '启动更快 了');
  assert.equal(yaml('releaseNotes: |', '  修复登录', '', '  启动更快了', 'releaseDate: 2026-12-08'), '修复登录\n启动更快了');
  assert.equal(yaml('releaseNotes: >-', '  修复登录', '', '  启动更快了', 'forceUpdate: true'), '修复登录\n启动更快了');
  assert.equal(yaml('releaseNotes:', '  - 修复登录', '  - "启动更快"', 'minSupportedVersion: 0.2.0'), '修复登录\n启动更快');
  // `#` is text inside a summary.
  assert.equal(yaml('releaseNotes: |', '  #12 修复登录'), '#12 修复登录');
  // The summary is cut to six lines and 500 characters, on character boundaries.
  assert.equal(yaml('releaseNotes:', ...Array.from({ length: 9 }, (_, index) => `  - 第 ${index + 1} 条`)), ['第 1 条', '第 2 条', '第 3 条', '第 4 条', '第 5 条', '第 6 条'].join('\n'));
  assert.equal(yaml(`releaseNotes: ${'甲'.repeat(600)}`).length, 500);
  assert.equal(Array.from(yaml(`releaseNotes: ${'😀'.repeat(501)}`)).length, 500);
  // Markup is refused whole; a comparison sign is not markup.
  assert.equal(yaml('releaseNotes: <b>更快</b>'), undefined);
  assert.equal(yaml('releaseNotes: |', '  修复登录', '  <script>alert(1)</script>'), undefined);
  assert.equal(yaml('releaseNotes: a < b'), 'a < b');
  // Control and format characters are dropped.
  assert.equal(yaml('releaseNotes: "a\u0000b\u202ec\u200bd"'), 'abcd');
  assert.equal(yaml('releaseNotes: ""'), undefined);
  assert.equal(yaml('releaseNotes:'), undefined);

  const json = (releaseNotes) => parseUpdateManifest(JSON.stringify({ version: '0.2.1', path: 'app.deb', sha512: 'abc==', releaseNotes }), 'linux').releaseNotes;
  assert.equal(json('修复登录'), '修复登录');
  assert.equal(json(['修复登录', '  启动更快  ']), '修复登录\n启动更快');
  for (const empty of [undefined, null, '', '  ', [], 42, { html: '<b>x</b>' }, ['<img src=x>'], ['\u0000']]) {
    assert.equal(json(empty), undefined, JSON.stringify(empty));
  }

  // The summary reaches the shell with the rest of what the feed offers.
  const updater = createUpdater({
    currentVersion: '0.1.0', platform: 'darwin', cacheDir: tempDir(t), feedUrl: 'https://update.corp.example/desktop',
    fetchText: async () => ['version: 0.2.1', 'path: app.dmg', 'sha512: abc==', 'releaseNotes: |', '  修复登录'].join('\n'),
  });
  assert.equal((await updater.checkForUpdates()).available.releaseNotes, '修复登录');

  // A signature issued before a summary was added still verifies: the summary is not what is signed.
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const signed = parseUpdateManifest(head.join('\n'), 'win32');
  const withSummary = parseUpdateManifest([...head, 'releaseNotes: 修复登录'].join('\n'), 'win32');
  const signatureText = cryptoSign(null, Buffer.from(manifestSigningPayload({ platform: 'win32', channel: 'stable', manifest: signed }), 'utf8'), privateKey).toString('base64');
  assert.equal(manifestSigningPayload({ platform: 'win32', channel: 'stable', manifest: withSummary }), manifestSigningPayload({ platform: 'win32', channel: 'stable', manifest: signed }));
  assert.equal(verifyManifestSignature({ publicKey: publicKey.export({ type: 'spki', format: 'pem' }).toString(), signatureText, platform: 'win32', channel: 'stable', manifest: withSummary }), true);
});
