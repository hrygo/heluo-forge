import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
    spawnInstaller: (path, args) => events.push(['spawn', path, args]),
  });
  assert.equal(result.action, 'silent-install');
  assert.deepEqual(events[0], 'stopRuntime');
  assert.deepEqual(events[1], ['spawn', ready.downloadedPath, ['/S']]);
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
  let revealed = null;
  const applied = await goodUpdater.applyUpdate({
    stopRuntime: async () => {},
    showInFolder: (p) => { revealed = p; },
  });
  assert.equal(applied.action, 'reveal-dmg');
  assert.equal(revealed, join(cacheDir, 'app-0.2.0.dmg'));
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
  assert.equal(ready.incremental, null);
  assert.equal(requestedUrls[1], 'http://update.corp.example/heluo-forge/stable/heluo-forge-enterprise-0.2.0-win-x64.zip');

  const result = await updater.applyUpdate({
    stopRuntime: async () => { stopped = true; },
    spawnInstaller: async () => { throw new Error('NSIS installer should not run for win-zip'); },
    showInFolder: () => {},
    applyZipUpdate: async (path) => { appliedZip = path; },
  });
  assert.equal(stopped, true);
  assert.equal(result.action, 'zip-replace');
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
  writeFileSync(execPath, 'old-exe');
  writeFileSync(join(appDir, 'resources', 'app.asar'), 'asar');
  writeFileSync(join(appDir, 'locales', 'zh-CN.pak'), 'pak');
  writeFileSync(join(appDir, 'ffmpeg.dll'), '');
  writeFileSync(join(appDir, 'resources.pak'), '');
  writeFileSync(zipPath, 'fake-zip');

  assert.equal(isDedicatedAppDir(appDir, 'heluo-forge-enterprise.exe'), true);

  let spawned = null;
  await applyWindowsZipUpdate({
    zipPath,
    execPath,
    pid: 4242,
    tempDir: swapTemp,
    extractZip: async (_zip, dest) => {
      const nested = join(dest, 'heluo-forge-enterprise');
      mkdirSync(join(nested, 'resources'), { recursive: true });
      writeFileSync(join(nested, 'heluo-forge-enterprise.exe'), 'new-exe');
      writeFileSync(join(nested, 'resources', 'app.asar'), 'new-asar');
    },
    spawnSwap: async (scriptPath, args, opts) => {
      spawned = { scriptPath, args, opts };
    },
  });

  assert.ok(spawned !== null);
  assert.equal(existsSync(spawned.scriptPath), true);
  assert.equal(spawned.opts?.cwd, swapTemp);
  const ps1 = readFileSync(spawned.scriptPath, 'utf8');
  assert.match(ps1, /Rename-Item -LiteralPath \$AppDir/u);
  assert.match(ps1, /Start-Process -FilePath \(Join-Path \$AppDir \$ExeName\) -WorkingDirectory \$ParentDir -PassThru/u);
  assert.match(ps1, /\$NewProc\.HasExited/u);
  assert.match(ps1, /\$Restored = \$true/u);
  assert.match(ps1, /if \(\$Restored -and \(Test-Path/u);
  assert.match(ps1, /\$LaunchErr = \$_/u);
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
    (error) => error?.code === 'UPDATE_APPLY_FAILED',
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
  const fallback = await mixedUpdater.applyUpdate({
    stopRuntime: async () => {},
    spawnInstaller: async () => {},
    showInFolder: (p) => { revealed = p; },
    applyZipUpdate: async () => { throw new Error('must not auto-replace mixed dir'); },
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
