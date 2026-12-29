import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { fork } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { EventEmitter, once } from 'node:events';

import {
  COMPILE_CACHE_VARIABLE,
  DISABLE_COMPILE_CACHE_VARIABLE,
  compileCacheDirectory,
  compileCacheEnvironment,
  compileCacheKey,
  listenForCacheFlush,
  pruneStaleCompileCaches,
  requestCacheFlush,
  resolveCompileCacheRoot,
} from '../src/compile-cache.mjs';

test('the Host flushes the compile cache once on workspace load, isolated from unrelated IPC and failures', () => {
  const channel = new EventEmitter();
  let flushed = 0;
  listenForCacheFlush(channel, () => { flushed++; throw new Error('unavailable'); });
  channel.emit('message', { channel: 'other', type: 'workspace-loaded' });
  assert.equal(flushed, 0);
  channel.connected = true;
  channel.send = (message, callback) => { channel.emit('message', message); callback(); };
  requestCacheFlush(channel);
  requestCacheFlush(channel);
  assert.equal(flushed, 1);
  assert.equal(channel.listenerCount('message'), 0);
  listenForCacheFlush(channel, () => flushed++);
  channel.emit('disconnect');
  assert.equal(channel.listenerCount('message'), 0);
  assert.equal(channel.listenerCount('disconnect'), 0);
  channel.send = () => { throw Error('closed'); };
  assert.doesNotThrow(() => requestCacheFlush(channel));
});

test('the loaded Host keeps new bytecode on disk even after forced termination', { timeout: 15_000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'forge-host-cache-'));
  const dir = join(root, 'compile');
  const script = join(root, 'child.mjs');
  const entries = () => existsSync(dir) ? readdirSync(dir, { recursive: true, withFileTypes: true }).filter(d => d.isFile()).length : 0;
  writeFileSync(script, `
    import { listenForCacheFlush } from '${new URL('../src/compile-cache.mjs', import.meta.url).href}';
    listenForCacheFlush(process);
    process.on('message', () => process.send('handled'));
    process.send('ready');
  `);
  const child = fork(script, [], { execArgv: [], cwd: root,
    env: { SystemRoot: process.env.SystemRoot, NODE_COMPILE_CACHE: dir } });
  const exited = once(child, 'exit');
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await exited;
    rmSync(root, { recursive: true, force: true });
  });
  assert.equal((await once(child, 'message'))[0], 'ready');
  const before = entries();
  const handled = once(child, 'message');
  requestCacheFlush(child);
  assert.equal((await handled)[0], 'handled');
  assert.ok(entries() > before);
  child.kill('SIGKILL');
  await exited;
  assert.ok(entries() > before);
});

test('Windows prefers LOCALAPPDATA non-roaming directory when absolute', () => {
  assert.equal(
    resolveCompileCacheRoot({
      platform: 'win32',
      env: { LOCALAPPDATA: 'C:\\profiles\\someone\\AppData\\Local' },
      userData: 'C:\\profiles\\someone\\AppData\\Roaming\\HeluoWork',
    }),
    'C:\\profiles\\someone\\AppData\\Local\\HeluoWork\\node-compile-cache',
  );
  // Case-insensitive env lookup for Windows objects.
  assert.equal(
    resolveCompileCacheRoot({
      platform: 'win32',
      env: { LocalAppData: 'D:\\LocalCache' },
      userData: 'C:\\profiles\\someone\\AppData\\Roaming\\HeluoWork',
    }),
    'D:\\LocalCache\\HeluoWork\\node-compile-cache',
  );
});

test('Windows falls back to userData/cache when LOCALAPPDATA is missing or relative', () => {
  for (const env of [{}, { LOCALAPPDATA: '' }, { LOCALAPPDATA: 'relative\\dir' }, { LOCALAPPDATA: '\\no-drive' }]) {
    assert.equal(
      resolveCompileCacheRoot({
        platform: 'win32',
        env,
        userData: 'C:\\profiles\\someone\\AppData\\Roaming\\HeluoWork',
      }),
      'C:\\profiles\\someone\\AppData\\Roaming\\HeluoWork\\cache\\node-compile-cache',
    );
  }
});

test('macOS and Linux place compile cache under userData/cache', () => {
  assert.equal(
    resolveCompileCacheRoot({
      platform: 'darwin',
      env: { LOCALAPPDATA: '/should/be/ignored' },
      userData: '/profiles/someone/Library/Application Support/HeluoWork',
    }),
    '/profiles/someone/Library/Application Support/HeluoWork/cache/node-compile-cache',
  );
  assert.equal(
    resolveCompileCacheRoot({
      platform: 'linux',
      env: {},
      userData: '/profiles/someone/.config/HeluoWork',
    }),
    '/profiles/someone/.config/HeluoWork/cache/node-compile-cache',
  );
});

test('compileCacheKey isolates app, dsh, node, and arch and sanitizes unsafe characters', () => {
  assert.equal(
    compileCacheKey({ appVersion: '1.2.3', dshVersion: '0.16.0', nodeVersion: '24.22.3', arch: 'x64' }),
    'v1.2.3-dsh-0.16.0-node-24.22.3-x64',
  );
  assert.equal(
    compileCacheKey({ appVersion: '1.2.3+build/7', dshVersion: null, nodeVersion: '24.22.3', arch: 'arm64' }),
    'v1.2.3_build_7-dsh-unknown-node-24.22.3-arm64',
  );
  const winDir = compileCacheDirectory({
    platform: 'win32',
    env: { LOCALAPPDATA: 'C:\\profiles\\someone\\AppData\\Local' },
    userData: 'C:\\profiles\\someone\\AppData\\Roaming\\HeluoWork',
    appVersion: '1.2.3',
    dshVersion: '0.16.0',
    nodeVersion: '24.22.3',
    arch: 'x64',
  });
  assert.equal(
    winDir.directory,
    'C:\\profiles\\someone\\AppData\\Local\\HeluoWork\\node-compile-cache\\v1.2.3-dsh-0.16.0-node-24.22.3-x64',
  );
});

test('compileCacheEnvironment emits NODE_COMPILE_CACHE unless disabled via env', () => {
  assert.deepEqual(
    compileCacheEnvironment({ env: {}, directory: '/tmp/cache/v1' }),
    { [COMPILE_CACHE_VARIABLE]: '/tmp/cache/v1' },
  );
  assert.deepEqual(
    compileCacheEnvironment({ env: { [DISABLE_COMPILE_CACHE_VARIABLE]: '1' }, directory: '/tmp/cache/v1' }),
    {},
  );
  assert.deepEqual(
    compileCacheEnvironment({ env: { [DISABLE_COMPILE_CACHE_VARIABLE]: '0' }, directory: '/tmp/cache/v1' }),
    { [COMPILE_CACHE_VARIABLE]: '/tmp/cache/v1' },
  );
  assert.deepEqual(
    compileCacheEnvironment({ env: {}, directory: null }),
    {},
  );
});

test('pruneStaleCompileCaches removes sibling versions while keeping the active directory', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'forge-compile-cache-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const activeKey = 'v1.2.3-dsh-0.16.0-node-24.22.3-x64';
  const staleA = 'v1.2.2-dsh-0.15.0-node-24.22.3-x64';
  const staleB = 'v1.1.0-dsh-0.14.0-node-22.0.0-x64';
  for (const name of [activeKey, staleA, staleB]) {
    mkdirSync(join(root, name), { recursive: true });
    writeFileSync(join(root, name, 'entry.bin'), 'cache-bytes');
  }

  const result = await pruneStaleCompileCaches(root, activeKey);
  assert.deepEqual(result.removed.sort(), [staleA, staleB].sort());
  assert.equal(existsSync(join(root, activeKey, 'entry.bin')), true);
  assert.equal(existsSync(join(root, staleA)), false);
  assert.equal(existsSync(join(root, staleB)), false);

  // Missing root directory is tolerated silently.
  assert.deepEqual(await pruneStaleCompileCaches(join(root, 'does-not-exist'), activeKey), { removed: [] });
});
