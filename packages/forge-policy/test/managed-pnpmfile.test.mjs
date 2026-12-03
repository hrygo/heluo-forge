import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { hooks } from '../src/managed-pnpmfile.mjs';

test('rejects a managed artifact change even when the pnpm importer ref stays the same', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'forge-managed-lock-'));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const name = '@heluo/forge-enterprise';
  const ref = 'file:bundle.tgz';
  const key = `${name}@${ref}`;
  const dependencies = { [name]: ref };
  await writeFile(join(dir, 'package.json'), JSON.stringify({ dependencies, dsh: { profile: { bundles: [name] } } }));
  const original = {
    importers: { '.': { dependencies, specifiers: { [name]: ref } } },
    packages: { [key]: { resolution: { integrity: 'sha512-original', tarball: ref } } },
  };
  await hooks.preResolution({ lockfileDir: dir, wantedLockfile: original });
  assert.deepEqual(await hooks.afterAllResolved(structuredClone(original)), original);
  const changed = structuredClone(original);
  changed.packages[key].resolution.integrity = 'sha512-replacement';
  await assert.rejects(hooks.afterAllResolved(changed), /FORGE_MANAGED_PACKAGE/u);
});
