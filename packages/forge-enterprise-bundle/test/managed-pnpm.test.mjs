import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { promisify } from 'node:util';
import test from 'node:test';
import { configureManagedPnpm } from '../src/managed-pnpm.mjs';

test('an unverified launcher executable is refused before setting any hooks', async () => {
  const keys = ['pnpm_config_global_pnpmfile', 'pnpm_config_pnpmfile', 'FORGE_MANAGED_PROFILE_DIR'];
  const snapshot = () => keys.map(key => process.env[key]);
  const before = snapshot();
  await assert.rejects(configureManagedPnpm({ dir: import.meta.dirname, packageManager: { command: process.execPath } }, '11.0.0', promisify(execFile)), /unverified-pnpm-version/u);
  assert.deepEqual(snapshot(), before);
});

test('the managed pnpm hook rejects an integrity change with the same importer ref', async () => {
  const dir = realpathSync(import.meta.dirname);
  const keys = ['FORGE_MANAGED_PROFILE_DIR', 'FORGE_DELEGATED_GLOBAL_PNPMFILE'];
  const before = keys.map(key => process.env[key]);
  let hooks;
  try {
    process.env[keys[0]] = dir;
    delete process.env[keys[1]];
    ({ hooks } = await import('../src/managed-pnpmfile.mjs'));
  } finally {
    for (const [index, key] of keys.entries()) {
      if (before[index] === undefined) delete process.env[key];
      else process.env[key] = before[index];
    }
  }

  const name = '@heluo/forge-enterprise-bundle';
  const ref = 'file:enterprise.tgz';
  const resolution = { integrity: 'sha512-original', tarball: ref };
  const lockfile = {
    importers: { '.': { dependencies: { [name]: ref }, specifiers: { [name]: ref } } },
    packages: { [`${name}@${ref}`]: { resolution } },
  };
  hooks.preResolution({ lockfileDir: dir, wantedLockfile: lockfile });
  const unchanged = structuredClone(lockfile);
  assert.deepEqual(await hooks.afterAllResolved(unchanged), lockfile);
  // pnpm owns the input lockfile and can mutate it in place; the guard must
  // compare its captured resolution, not read the now-mutated snapshot.
  resolution.integrity = 'sha512-different';
  assert.deepEqual(lockfile.importers, unchanged.importers);
  await assert.rejects(hooks.afterAllResolved(lockfile), /FORGE_MANAGED_PACKAGE/u);
});
