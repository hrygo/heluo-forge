import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';

const bundleName = '@heluo/forge-engineering';
let started = false;

export const inject = ['loader', 'pluginManager', 'profileContext', 'configEditor'];

export function apply(ctx) {
  if (started) return;
  started = true;
  setImmediate(async () => {
    const resultPath = process.env.FORGE_MANAGED_TEST_RESULT;
    try {
      await ctx.loader.await();
      await verify(ctx.root);
      await writeFile(resultPath, 'ok');
      process.exit(0);
    } catch (error) {
      await writeFile(resultPath, error.message);
      process.exit(1);
    }
  });
}

async function verify(ctx) {
  const installation = await ctx.get('pluginManager').installBundle(process.env.FORGE_MANAGED_TEST_TARBALL);
  assert.equal(installation.error, undefined);
  const manager = ctx.get('pluginManager');
  const bundle = (await manager.listBundles()).find(row => row.name === bundleName);
  assert.equal(bundle?.enabled, true);
  assert.equal(bundle.readOnlyReason, 'management-required');
  const rows = await manager.listPlugins();
  const managedRows = rows.filter(row => row.moduleName.startsWith('@heluo/forge-'));
  assert.equal(managedRows.length, 5);
  const patch = ctx.get('profileContext').patchPath;
  const before = await readFile(patch, 'utf8');
  for (const row of managedRows) {
    assert.equal(row.readOnlyReason, 'management-required', row.moduleName);
    assert.equal((await manager.setPluginEnabled(row.entryId, false)).error?.code, 'management-required');
  }
  assert.equal((await manager.setBundleEnabled(bundleName, false)).error?.code, 'management-required');
  assert.equal((await manager.removeBundle(bundleName)).error?.code, 'not-removable');
  assert.equal(await readFile(patch, 'utf8'), before);
  const personal = rows.find(row => row.entryId.endsWith(':heluo-test-personal'));
  assert.ok(personal?.enabled);
  assert.equal((await manager.setPluginEnabled(personal.entryId, false)).error, undefined);
  assert.equal((await manager.setPluginEnabled(personal.entryId, true)).error, undefined);
  const configIds = ctx.get('configEditor').entries().map(row => row.options.id);
  assert.ok(configIds.includes('forge-devops'));
  assert.ok(configIds.includes('heluo-gitee'));
}
