import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { gzipSync } from 'node:zlib';

import {
  compareSemver,
  createUpdater,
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
