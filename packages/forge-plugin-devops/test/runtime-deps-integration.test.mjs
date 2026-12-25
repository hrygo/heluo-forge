import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { apply as applyDevops, SERVICE_KEY } from '../src/index.mjs';

test('forge-plugin-devops resolves dop from forgeEnterpriseBase.deps and hot-rebuilds on onChanged', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'forge-devops-deps-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const binPath = join(dir, process.platform === 'win32' ? 'dop.exe' : 'dop');
  writeFileSync(binPath, '#!/bin/sh\necho 1.0.0\n');
  if (process.platform !== 'win32') chmodSync(binPath, 0o755);

  const origPath = process.env.PATH;
  const origDopBin = process.env.FORGE_DEVOPS_DOP_BIN;
  process.env.PATH = '';
  delete process.env.FORGE_DEVOPS_DOP_BIN;
  t.after(() => {
    process.env.PATH = origPath;
    if (origDopBin === undefined) delete process.env.FORGE_DEVOPS_DOP_BIN;
    else process.env.FORGE_DEVOPS_DOP_BIN = origDopBin;
  });

  let ready = false;
  const listeners = new Set();
  const base = {
    network: { zone: 'dev', source: 'install', entry: 'http://devops.corp.example' },
    deps: {
      resolve(id) {
        if (id !== 'devops-cli' || !ready) {
          return { id, ready: false, source: 'none', binPath: null, entryPath: null };
        }
        return { id, ready: true, source: 'runtime-deps', version: '1.0.0', binPath, entryPath: binPath };
      },
      onChanged(id, fn) {
        if (id === 'devops-cli') listeners.add(fn);
        return () => listeners.delete(fn);
      },
      install: async () => ({ ok: true }),
    },
  };

  const services = new Map([
    ['policy', { executeAction: async (_ctx, _action, _req, run) => run() }],
    ['forgeEnterpriseBase', base],
  ]);
  const injectCallbacks = [];
  const ctx = {
    get: (key) => services.get(key),
    provide: (key, val) => {
      services.set(key, val);
      return () => services.delete(key);
    },
    inject: (keys, fn) => {
      injectCallbacks.push({ keys, fn });
      if (keys.includes('forgeEnterpriseBase')) {
        return fn({ forgeEnterpriseBase: base });
      }
      return () => {};
    },
    effect: () => {},
    tools: { register: () => () => {} },
  };

  const teardown = applyDevops(ctx, {});
  t.after(() => teardown?.());

  const service = services.get(SERVICE_KEY);
  assert.equal(service.cliStatus().ready, false, 'before runtime-dep install, dop is not found');

  // Simulate background install finishing and firing onChanged
  ready = true;
  for (const fn of listeners) fn(base.deps.resolve('devops-cli'));

  assert.equal(service.cliStatus().ready, true, 'after onChanged, devops hot-rebuilds and becomes ready');
  assert.equal(service.cliSnapshot().entries.dopBin.path, binPath);
});

test('issue #1326: FORGE_DEVOPS_DOP_BIN 指向不存在的 .cmd 且 runtime-deps 就绪时，装配层保持 CLI_CONFIG_INVALID 且不误将死路径送进运行面', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'forge-devops-dead-env-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const managedBin = join(dir, process.platform === 'win32' ? 'dop.exe' : 'dop');
  writeFileSync(managedBin, '#!/bin/sh\necho 1.0.7\n');
  if (process.platform !== 'win32') chmodSync(managedBin, 0o755);

  const deadCmd = join(dir, 'missing', 'dop.cmd');
  const origDopBin = process.env.FORGE_DEVOPS_DOP_BIN;
  process.env.FORGE_DEVOPS_DOP_BIN = deadCmd;
  t.after(() => {
    if (origDopBin === undefined) delete process.env.FORGE_DEVOPS_DOP_BIN;
    else process.env.FORGE_DEVOPS_DOP_BIN = origDopBin;
  });

  const base = {
    network: { zone: 'dev', source: 'install', entry: 'http://devops.corp.example' },
    deps: {
      resolve: (id) => (id === 'devops-cli'
        ? { id, ready: true, source: 'runtime-deps', version: '1.0.7', binPath: managedBin, entryPath: managedBin }
        : { id, ready: false, source: 'none', binPath: null, entryPath: null }),
      onChanged: () => () => {},
    },
  };

  const services = new Map([
    ['policy', { executeAction: async (_ctx, _action, _req, run) => run() }],
    ['forgeEnterpriseBase', base],
  ]);
  const ctx = {
    get: (key) => services.get(key),
    provide: (key, val) => {
      services.set(key, val);
      return () => services.delete(key);
    },
    inject: (keys, fn) => (keys.includes('forgeEnterpriseBase') ? fn({ forgeEnterpriseBase: base }) : () => {}),
    effect: () => {},
    tools: { register: () => () => {} },
  };

  const teardown = applyDevops(ctx, {});
  t.after(() => teardown?.());

  const service = services.get(SERVICE_KEY);
  assert.equal(service.cliStatus().ready, false);
  assert.equal(service.cliStatus().reason, 'CLI_CONFIG_INVALID');
  assert.equal(service.status(), 'no-reader', '失效的 FORGE_DEVOPS_DOP_BIN 不得经 flow.mjs 复活成可运行 reader');

  const snapshot = service.cliSnapshot();
  assert.equal(snapshot.ready, false);
  assert.equal(snapshot.reason, 'CLI_CONFIG_INVALID');
  assert.equal(snapshot.runtimeDep.ready, true);
  assert.match(snapshot.guidance, /找不到这个文件/u);

  await assert.rejects(service.read({ action: 'change.list', target: '@me' }), (error) => {
    assert.equal(error.code, 'NO_READER');
    assert.equal(error.detail.reason, 'CLI_CONFIG_INVALID');
    assert.doesNotMatch(error.message, /未登录/u);
    return true;
  });
});
