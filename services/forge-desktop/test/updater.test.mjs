import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { gzipSync } from 'node:zlib';

import {
  applyWindowsZipUpdate,
  compareSemver,
  createUpdater,
  detectWindowsInstallKind,
  isDedicatedAppDir,
  manifestNameForPlatform,
  manifestSigningPayload,
  parseBlockmap,
  parseUpdateManifest,
  planBlockmapDownload,
  readUpdateConfig,
  readWindowsInstallScope,
  windowsInstallerSpawnOptions,
  UPDATE_CONFIG_FILE,
  UPDATE_CONFIG_SCHEMA,
} from '../src/updater.mjs';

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

  writeFileSync(
    join(dir, UPDATE_CONFIG_FILE),
    JSON.stringify({ schema: UPDATE_CONFIG_SCHEMA, feedUrl: 'https://update.corp.example/heluo/', channel: 'canary' }),
  );
  assert.deepEqual(await readUpdateConfig(dir), {
    schema: UPDATE_CONFIG_SCHEMA,
    feedUrl: 'https://update.corp.example/heluo',
    channel: 'canary',
  });

  writeFileSync(
    join(dir, UPDATE_CONFIG_FILE),
    JSON.stringify({ schema: UPDATE_CONFIG_SCHEMA, feedUrl: 'http://update.corp.example/heluo' }),
  );
  await assert.rejects(() => readUpdateConfig(dir), (e) => e.code === 'UPDATE_CONFIG_INVALID');
  assert.equal((await readUpdateConfig(dir, { allowInsecureHttp: true })).feedUrl, 'http://update.corp.example/heluo');

  writeFileSync(
    join(dir, UPDATE_CONFIG_FILE),
    JSON.stringify({ schema: UPDATE_CONFIG_SCHEMA, feedUrl: 'https://update.corp.example/heluo?a=1' }),
  );
  await assert.rejects(() => readUpdateConfig(dir), (e) => e.code === 'UPDATE_CONFIG_INVALID');

  writeFileSync(
    join(dir, UPDATE_CONFIG_FILE),
    JSON.stringify({ schema: UPDATE_CONFIG_SCHEMA, feedUrl: ['https://', 'corp-user', '@update.corp.example/heluo'].join('') }),
  );
  await assert.rejects(() => readUpdateConfig(dir), (e) => e.code === 'UPDATE_CONFIG_INVALID');
});

test('包内更新配置自带 allowInsecureHttp: true 时接受 http 更新源；开关缺失或不是布尔 true 仍拒绝', async (t) => {
  const dir = tempDir(t);
  const write = (extra) =>
    writeFileSync(join(dir, UPDATE_CONFIG_FILE), JSON.stringify({ schema: UPDATE_CONFIG_SCHEMA, feedUrl: 'http://update.corp.example/heluo', ...extra }));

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

  // 壳不做自己的判断：是否接受内网 http 完全由包内配置决定，壳读取时不传任何覆盖项。
  const main = readFileSync(join(import.meta.dirname, '..', 'src', 'main.mjs'), 'utf8');
  assert.match(main, /readUpdateConfig\(trustedPackageDir\)/u);
  assert.doesNotMatch(main, /allowInsecureHttp/u);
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

for (const installKind of ['nsis', 'win-zip']) {
  test(`employee Windows ${installKind} only reveals the verified package, even for a required update`, async (t) => {
    const dir = tempDir(t);
    const payload = Buffer.from('synthetic employee update');
    const name = installKind === 'nsis' ? 'app-0.2.0-setup-x64.exe' : 'app-0.2.0-win-x64.zip';
    const updater = createUpdater({
      currentVersion: '0.1.0', platform: 'win32', installKind, windowsFoundationMaintenance: true,
      resolveNsisScope: async () => '/currentuser', isDedicatedDir: () => true,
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
      applyZipUpdate: async () => effects.push('zip'),
    }), { code: 'UPDATE_MANUAL_INSTALL_REQUIRED' });
    assert.deepEqual(effects, [], 'no stop, Profile mutation, or install handoff');
    await updater.openUpdatePackage({
      openPath: () => assert.fail('must not launch the installer'),
      showInFolder: (path) => effects.push(path),
    });
    assert.deepEqual(effects, [ready.downloadedPath]);
  });
}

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

  // 4. A successful check with no newer release clears the forced update.
  reachableManifest = 'version: 0.1.0\npath: setup.exe\nsha512: abc==\n';
  const cleared = await offlineUpdater.checkForUpdates();
  assert.equal(cleared.status, 'idle');
  assert.equal(cleared.available, null);

  reachableManifest = null;
  const offlineAgain = await offlineUpdater.checkForUpdates();
  assert.equal(offlineAgain.status, 'error');
  assert.equal(offlineAgain.available, null);
});

test('detectWindowsInstallKind distinguishes portable win-zip from NSIS install and selects latest-win-zip.yml', (t) => {
  const dir = tempDir(t);
  const zipApp = join(dir, 'portable');
  const nsisApp = join(dir, 'nsis');
  mkdirSync(zipApp, { recursive: true });
  mkdirSync(nsisApp, { recursive: true });
  writeFileSync(join(zipApp, 'heluo-forge-enterprise.exe'), '');
  writeFileSync(join(nsisApp, 'heluo-forge-enterprise.exe'), '');
  writeFileSync(join(nsisApp, 'Uninstall 河洛.exe'), '');

  assert.equal(detectWindowsInstallKind(join(zipApp, 'heluo-forge-enterprise.exe'), { platform: 'win32' }), 'win-zip');
  assert.equal(detectWindowsInstallKind(join(nsisApp, 'heluo-forge-enterprise.exe'), { platform: 'win32' }), 'nsis');
  assert.equal(detectWindowsInstallKind(join(zipApp, 'heluo-forge-enterprise.exe'), { platform: 'darwin' }), 'default');
  assert.equal(manifestNameForPlatform('win32', 'win-zip'), 'latest-win-zip.yml');
  assert.equal(manifestNameForPlatform('win32', 'nsis'), 'latest.yml');
});

test('createUpdater win-zip checks latest-win-zip.yml, skips blockmap and delegates to applyZipUpdate', async (t) => {
  const dir = tempDir(t);
  const cacheDir = join(dir, 'cache');
  const zipBytes = Buffer.from('portable-zip-bytes');
  const requestedUrls = [];
  let appliedZip = null;
  let stopped = false;

  const updater = createUpdater({
    currentVersion: '0.1.0',
    platform: 'win32',
    installKind: 'win-zip',
    isDedicatedDir: () => true,
    feedUrl: 'http://update.corp.example/heluo-forge',
    cacheDir,
    fetchText: async (url) => {
      requestedUrls.push(url);
      return [
        'version: 0.2.0',
        'path: heluo-forge-enterprise-0.2.0-win-x64.zip',
        `sha512: ${sha512Base64(zipBytes)}`,
      ].join('\n');
    },
    downloadFile: async (url, destPath) => {
      requestedUrls.push(url);
      writeFileSync(destPath, zipBytes);
    },
  });

  const checked = await updater.checkForUpdates();
  assert.equal(checked.status, 'available');
  assert.equal(checked.available.blockmapUrl, null);
  assert.equal(requestedUrls[0], 'http://update.corp.example/heluo-forge/stable/latest-win-zip.yml');

  const ready = await updater.downloadUpdate();
  assert.equal(ready.status, 'ready');
  assert.equal(updater.getAction(), 'install-zip');
  assert.equal(ready.incremental, null);
  assert.equal(requestedUrls[1], 'http://update.corp.example/heluo-forge/stable/heluo-forge-enterprise-0.2.0-win-x64.zip');

  const result = await updater.applyUpdate({
    stopRuntime: async () => { stopped = true; },
    spawnInstaller: async () => { throw new Error('NSIS installer should not run for win-zip'); },
    applyZipUpdate: async (path) => { appliedZip = path; return 4321; },
  });
  assert.equal(stopped, true);
  assert.equal(result.action, 'zip-replace');
  assert.equal(result.processId, 4321);
  assert.equal(appliedZip, ready.downloadedPath);
});

test('applyWindowsZipUpdate extracts to sibling staging dir, spawns swap script with cwd outside appDir, and verifies dedicated appDir', async (t) => {
  const dir = tempDir(t);
  const appDir = join(dir, 'heluo-forge-enterprise');
  const execPath = join(appDir, 'heluo-forge-enterprise.exe');
  const zipPath = join(dir, 'update.zip');
  const swapTemp = join(dir, 'ps-temp');
  mkdirSync(join(appDir, 'resources'), { recursive: true });
  mkdirSync(join(appDir, 'locales'), { recursive: true });
  mkdirSync(join(appDir, 'resources', 'brand'), { recursive: true });
  mkdirSync(join(appDir, 'resources', 'primary-runtime'), { recursive: true });
  mkdirSync(join(appDir, 'resources', 'cli-maintenance'), { recursive: true });
  writeFileSync(execPath, 'old-exe');
  writeFileSync(join(appDir, 'resources', 'app.asar'), 'asar');
  writeFileSync(join(appDir, 'resources', 'brand', 'status.html'), 'status page');
  writeFileSync(join(appDir, 'resources', 'primary-runtime', 'runtime.json'), '{}');
  writeFileSync(join(appDir, 'resources', 'cli-maintenance', 'desktop-cli-unregister.mjs'), '');
  writeFileSync(join(appDir, 'resources', 'cli-maintenance', 'cli-registration.mjs'), '');
  writeFileSync(join(appDir, 'locales', 'zh-CN.pak'), 'pak');
  writeFileSync(join(appDir, 'ffmpeg.dll'), '');
  writeFileSync(join(appDir, 'dxcompiler.dll'), '');
  writeFileSync(join(appDir, 'dxil.dll'), '');
  writeFileSync(join(appDir, 'resources.pak'), '');
  writeFileSync(zipPath, 'fake-zip');

  assert.equal(isDedicatedAppDir(appDir, 'heluo-forge-enterprise.exe'), true);

  let spawned = null;
  const handoff = [];
  const processId = await applyWindowsZipUpdate({
    zipPath,
    execPath,
    pid: 4242,
    tempDir: swapTemp,
    extractZip: async (_zip, dest) => {
      assert.deepEqual(handoff, [], 'the attempt starts only after archive preparation');
      const nested = join(dest, 'heluo-forge-enterprise');
      mkdirSync(join(nested, 'resources'), { recursive: true });
      writeFileSync(join(nested, 'heluo-forge-enterprise.exe'), 'new-exe');
      writeFileSync(join(nested, 'resources', 'app.asar'), 'new-asar');
    },
    beforeHandoff: () => handoff.push('record'),
    spawnSwap: async (scriptPath, args, opts) => {
      handoff.push('spawn');
      spawned = { scriptPath, args, opts };
      return 4243;
    },
  });
  assert.equal(processId, 4243);
  assert.deepEqual(handoff, ['record', 'spawn']);

  assert.ok(spawned !== null);
  assert.equal(existsSync(spawned.scriptPath), true);
  assert.equal(spawned.opts?.cwd, swapTemp);
  const ps1 = readFileSync(spawned.scriptPath, 'utf8');
  const expectedLayout = JSON.parse(readFileSync(`${spawned.scriptPath}.json`, 'utf8'));
  assert.ok(expectedLayout.includes('f:resources/primary-runtime/runtime.json'));
  assert.ok(expectedLayout.includes('f:resources/cli-maintenance/desktop-cli-unregister.mjs'));
  assert.ok(expectedLayout.includes('d:resources/brand'));
  assert.ok(ps1.indexOf('Assert-AppLayout $AppDir') < ps1.indexOf('Rename-Item -LiteralPath $AppDir'));
  assert.match(ps1, /Assert-AppLayout \$BackupPath\r\n\s*\[System\.IO\.Directory\]::Move/u);
  assert.doesNotMatch(ps1, /Remove-Item -LiteralPath \$BackupPath/u, 'unclassified files in the previous app directory must remain recoverable');
  assert.match(ps1, /Rename-Item -LiteralPath \$AppDir/u);
  assert.match(ps1, /Start-Process -FilePath \(Join-Path \$Directory \$ExeName\) -WorkingDirectory \$ParentDir -PassThru/u);
  assert.match(ps1, /\$Process\.HasExited/u);
  assert.match(ps1, /\$OldInPlace = \$true/u);
  assert.match(ps1, /\$SwapError = \$_[\s\S]+if \(\$OldInPlace\)[\s\S]+Start-CheckedApp \$AppDir[\s\S]+无法自动打开旧版/u);
  assert.match(ps1, /\$SwapError = \$_/u);
  assert.match(ps1, /\$RecoveryText = "[^"\n]+\$BackupPath"[\s\S]+\[System\.Windows\.Forms\.MessageBox\]::Show\(\$RecoveryText/u);
  const expectedStaging = spawned.args[spawned.args.indexOf('-StagingRoot') + 1];
  assert.match(expectedStaging, new RegExp(`^${dir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/\\._hf_u_4242_`, 'u'));
  assert.deepEqual(spawned.args, [
    '-OldPid', '4242',
    '-AppDir', appDir,
    '-NewDir', join(expectedStaging, 'heluo-forge-enterprise'),
    '-StagingRoot', expectedStaging,
    '-ExeName', 'heluo-forge-enterprise.exe',
    '-ZipPath', zipPath,
  ]);

  // Pre-existing same-prefix directory in parent is never deleted or overwritten.
  const preExisting = join(dir, '._hf_u_4343');
  mkdirSync(preExisting, { recursive: true });
  writeFileSync(join(preExisting, 'keep.txt'), 'safe');

  // Mixed directory with user files is refused by applyWindowsZipUpdate and preserved untouched.
  const userNote = join(appDir, 'my-notes.txt');
  writeFileSync(userNote, 'keep-me');
  assert.equal(isDedicatedAppDir(appDir, 'heluo-forge-enterprise.exe'), false);
  await assert.rejects(
    applyWindowsZipUpdate({
      zipPath,
      execPath,
      pid: 4444,
      tempDir: swapTemp,
      extractZip: async () => { throw new Error('must not extract for non-dedicated dir'); },
      spawnSwap: async () => { throw new Error('must not spawn for non-dedicated dir'); },
    }),
    { code: 'UPDATE_MANUAL_INSTALL_REQUIRED' },
  );
  assert.equal(readFileSync(userNote, 'utf8'), 'keep-me');

  // createUpdater falls back to manual reveal when isDedicatedDir() returns false.
  const cacheDir = join(dir, 'cache');
  const zipBytes = Buffer.from('portable-zip-bytes');
  let revealed = null;
  const mixedUpdater = createUpdater({
    currentVersion: '0.1.0',
    platform: 'win32',
    installKind: 'win-zip',
    isDedicatedDir: () => isDedicatedAppDir(appDir, 'heluo-forge-enterprise.exe'),
    feedUrl: 'http://update.corp.example/heluo-forge',
    cacheDir,
    fetchText: async () => ['version: 0.2.0', 'path: heluo-forge-enterprise-0.2.0-win-x64.zip', `sha512: ${sha512Base64(zipBytes)}`].join('\n'),
    downloadFile: async (_url, destPath) => { writeFileSync(destPath, zipBytes); },
  });
  await mixedUpdater.checkForUpdates();
  await mixedUpdater.downloadUpdate();
  let stoppedMixed = false;
  await assert.rejects(mixedUpdater.applyUpdate({
    stopRuntime: async () => { stoppedMixed = true; },
    showInFolder: (p) => { revealed = p; },
    applyZipUpdate: async () => assert.fail('must not auto-replace mixed dir'),
  }), { code: 'UPDATE_MANUAL_INSTALL_REQUIRED' });
  assert.equal(stoppedMixed, false);
  assert.equal(revealed, null);
  assert.equal(mixedUpdater.getAction(), 'reveal-zip');
  const fallback = await mixedUpdater.openUpdatePackage({
    openPath: async () => assert.fail('must not open shared ZIP'),
    showInFolder: (p) => { revealed = p; },
  });
  assert.equal(fallback.action, 'reveal-zip');
  assert.equal(revealed, fallback.path);
  assert.equal(readFileSync(userNote, 'utf8'), 'keep-me');

  // User file nested inside resources/ or locales/ is also detected and preserved.
  rmSync(userNote);
  const nestedNote = join(appDir, 'resources', 'personal-backup.txt');
  writeFileSync(nestedNote, 'keep-nested');
  assert.equal(isDedicatedAppDir(appDir, 'heluo-forge-enterprise.exe'), false);
  rmSync(nestedNote);
  assert.equal(isDedicatedAppDir(appDir, 'heluo-forge-enterprise.exe'), true);

  const junction = join(appDir, 'resources', 'primary-runtime', 'external-directory');
  symlinkSync(preExisting, junction, 'junction');
  assert.equal(isDedicatedAppDir(appDir, 'heluo-forge-enterprise.exe'), false);
  await mixedUpdater.checkForUpdates();
  await mixedUpdater.downloadUpdate();
  assert.equal(mixedUpdater.getAction(), 'reveal-zip');
  rmSync(junction);

  // Extraction spans a window where a user could add files to an application directory.
  const lateNote = join(appDir, 'resources', 'primary-runtime', 'personal.txt');
  await assert.rejects(applyWindowsZipUpdate({
    zipPath,
    execPath,
    pid: 4545,
    tempDir: swapTemp,
    extractZip: async (_zip, dest) => {
      mkdirSync(join(dest, 'resources'));
      writeFileSync(join(dest, 'heluo-forge-enterprise.exe'), 'new-exe');
      writeFileSync(join(dest, 'resources', 'app.asar'), 'new-asar');
      writeFileSync(lateNote, 'keep-late');
    },
    spawnSwap: async () => assert.fail('must not swap a directory changed during extraction'),
  }), { code: 'UPDATE_MANUAL_INSTALL_REQUIRED' });
  assert.equal(readFileSync(lateNote, 'utf8'), 'keep-late');
  rmSync(lateNote);

  // Missing executable in extracted archive fails closed and removes staging directory.
  await assert.rejects(
    applyWindowsZipUpdate({
      zipPath,
      execPath,
      pid: 4343,
      tempDir: swapTemp,
      extractZip: async (_zip, dest) => {
        mkdirSync(join(dest, 'other'), { recursive: true });
      },
      spawnSwap: async () => { throw new Error('must not spawn when exe missing'); },
    }),
    (error) => error?.code === 'UPDATE_APPLY_FAILED',
  );
  assert.equal(readFileSync(join(preExisting, 'keep.txt'), 'utf8'), 'safe');
});

test('an unwritable ZIP staging parent only allows locating the verified package', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async (t) => {
  const parent = tempDir(t);
  const appDir = join(parent, 'app');
  const execPath = join(appDir, 'app.exe');
  mkdirSync(join(appDir, 'resources'), { recursive: true });
  writeFileSync(execPath, 'exe');
  writeFileSync(join(appDir, 'resources', 'app.asar'), 'app');
  const payload = Buffer.from('verified ZIP');
  const updater = createUpdater({
    currentVersion: '0.1.0', platform: 'win32', installKind: 'win-zip',
    isDedicatedDir: () => isDedicatedAppDir(appDir, 'app.exe'),
    feedUrl: 'https://update.corp.example/desktop', cacheDir: tempDir(t),
    fetchText: async () => `version: 0.2.0\npath: update.zip\nsha512: ${sha512Base64(payload)}\n`,
    downloadFile: async (_url, dest) => writeFileSync(dest, payload),
  });
  await updater.checkForUpdates();
  await updater.downloadUpdate();
  assert.equal(updater.getAction(), 'install-zip');
  chmodSync(parent, 0o555);
  try {
    await assert.rejects(updater.applyUpdate({
      stopRuntime: async () => {},
      applyZipUpdate: (zipPath) => applyWindowsZipUpdate({
        zipPath, execPath, beforeHandoff: () => assert.fail('must not record an unstarted handoff'),
      }),
    }), { code: 'UPDATE_MANUAL_INSTALL_REQUIRED' });
    assert.equal(updater.getAction(), 'reveal-zip');
  } finally {
    chmodSync(parent, 0o700);
  }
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
