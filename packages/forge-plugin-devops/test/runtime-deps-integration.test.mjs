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
