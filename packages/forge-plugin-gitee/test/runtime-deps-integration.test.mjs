import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { apply as applyGitee, SERVICE_KEY } from '../src/index.mjs';

test('forge-plugin-gitee resolves gh from forgeEnterpriseBase.deps and hot-rebuilds on onChanged', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'forge-gitee-deps-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const binPath = join(dir, process.platform === 'win32' ? 'gh.exe' : 'gh');
  writeFileSync(binPath, '#!/bin/sh\necho 1.0.0\n');
  if (process.platform !== 'win32') chmodSync(binPath, 0o755);

  const origPath = process.env.PATH;
  const origCli = process.env.FORGE_GITEE_CLI;
  process.env.PATH = '';
  delete process.env.FORGE_GITEE_CLI;
  t.after(() => {
    process.env.PATH = origPath;
    if (origCli === undefined) delete process.env.FORGE_GITEE_CLI;
    else process.env.FORGE_GITEE_CLI = origCli;
  });

  let ready = false;
  const listeners = new Set();
  const base = {
    network: { zone: 'dev', source: 'install', entry: 'http://devops.corp.example' },
    deps: {
      resolve(id) {
        if (id !== 'gitee-cli' || !ready) {
          return { id, ready: false, source: 'none', binPath: null, entryPath: null };
        }
        return { id, ready: true, source: 'runtime-deps', version: '1.0.0', binPath, entryPath: binPath };
      },
      onChanged(id, fn) {
        if (id === 'gitee-cli') listeners.add(fn);
        return () => listeners.delete(fn);
      },
      install: async () => ({ ok: true }),
    },
  };

  const services = new Map([
    ['policy', {
      decide: () => ({ decision: 'allow', ok: true }),
      executeAction: async (_ctx, _action, _req, run) => run(),
    }],
    ['forgeEnterpriseBase', base],
  ]);
  const ctx = {
    get: (key) => services.get(key),
    provide: (key, val) => {
      services.set(key, val);
      return () => services.delete(key);
    },
    inject: (keys, fn) => {
      if (keys.includes('forgeEnterpriseBase')) {
        return fn({ forgeEnterpriseBase: base });
      }
      return () => {};
    },
    effect: () => {},
    tools: { register: () => () => {} },
  };

  const teardown = applyGitee(ctx, {});
  t.after(() => teardown?.());

  const service = services.get(SERVICE_KEY);
  assert.notEqual(service.configSnapshot().entries.cliPath.bin, binPath);

  // Simulate background install finishing and firing onChanged
  ready = true;
  for (const fn of listeners) fn(base.deps.resolve('gitee-cli'));

  assert.equal(service.configSnapshot().entries.cliPath.bin, binPath, 'after onChanged, gitee hot-rebuilds with managed gh bin');
});
