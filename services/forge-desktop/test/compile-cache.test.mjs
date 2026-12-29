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
  observeHostStartup,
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
  const replies = [];
  channel.send = (message, callback) => {
    if (message.type === 'workspace-loaded') channel.emit('message', message);
    else replies.push(message);
    callback();
  };
  requestCacheFlush(channel);
  requestCacheFlush(channel);
  assert.equal(flushed, 1);
  assert.equal(replies.length, 1);
  assert.equal(replies[0].status, 'failed');
  assert.equal(typeof replies[0].cacheFlushMs, 'number');
  assert.equal(JSON.stringify(replies).includes('unavailable'), false);
  assert.equal(channel.listenerCount('message'), 0);
  listenForCacheFlush(channel, () => flushed++);
  channel.emit('disconnect');
  assert.equal(channel.listenerCount('message'), 0);
  assert.equal(channel.listenerCount('disconnect'), 0);
  channel.send = () => { throw Error('closed'); };
  assert.doesNotThrow(() => requestCacheFlush(channel));
});

test('Host timing IPC accepts only bounded measurements once and drops untrusted fields', () => {
  const child = new EventEmitter();
  const received = [];
  const capture = fields => received.push(fields);
  observeHostStartup(child, capture, capture);
  const loaded = {
    channel: 'heluo-compile-cache/1', type: 'module-loaded',
    compileCacheEnabled: true, hostModuleLoadUs: 345, hostProcessInitMs: 120, hostHookSetupMs: 4, path: 'ignored',
  };
  const flushed = { channel: loaded.channel, type: 'cache-flushed', status: 'ok', cacheFlushMs: 9, path: 'ignored' };
  child.emit('message', { ...loaded, channel: 'other' });
  child.emit('message', { ...loaded, compileCacheEnabled: 'yes' });
  child.emit('message', { ...loaded, hostModuleLoadUs: -1 });
  child.emit('message', { ...flushed, cacheFlushMs: Infinity });
  child.emit('message', { ...flushed, status: 'arbitrary text' });
  assert.deepEqual(received, []);
  for (const message of [loaded, loaded, flushed, flushed]) child.emit('message', message);
  assert.deepEqual(received, [
    { compileCacheEnabled: true, hostModuleLoadMs: 0.345, hostProcessInitMs: 120, hostHookSetupMs: 4 },
    { status: 'ok', cacheFlushMs: 9 },
  ]);
  assert.equal(child.listenerCount('message'), 0);
  observeHostStartup(child, capture, capture);
  child.emit('message', { ...loaded, compileCacheEnabled: false, hostProcessInitMs: -5, hostHookSetupMs: 'bad' });
  assert.deepEqual(received.at(-1), { compileCacheEnabled: false, hostModuleLoadMs: 0.345 });
  assert.equal(child.listenerCount('message'), 0);
  observeHostStartup(child, capture, capture);
  child.emit('disconnect');
  assert.equal(child.listenerCount('message'), 0);
});

test('the loaded Host keeps new bytecode on disk even after forced termination', { timeout: 15_000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'forge-host-cache-'));
  const dir = join(root, 'compile');
  const script = join(root, 'child.mjs');
  const entries = () => existsSync(dir) ? readdirSync(dir, { recursive: true, withFileTypes: true }).filter(d => d.isFile()).length : 0;
  writeFileSync(script, `
    import { listenForCacheFlush } from '${new URL('../src/compile-cache.mjs', import.meta.url).href}';
    listenForCacheFlush(process);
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
  const [reply] = await handled;
  assert.equal(reply.type, 'cache-flushed');
  assert.equal(reply.status, 'ok');
  assert.ok(Number.isSafeInteger(reply.cacheFlushMs) && reply.cacheFlushMs >= 0);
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
