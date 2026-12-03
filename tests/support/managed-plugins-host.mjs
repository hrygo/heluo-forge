import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const bundleName = '@heluo/forge-engineering';
const baseName = '@heluo/forge-enterprise';
const engineeringIds = ['heluo-engineering-ui', 'heluo-issue-delivery-skill', 'forge-devops', 'heluo-gitee'];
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
  const startupOnly = process.env.FORGE_MANAGED_STARTUP_ONLY === '1';
  const initial = ctx.get('pluginManager');
  if (process.env.FORGE_MANAGED_ENGINEERING_BLOCKED === '1') {
    assert.equal((await initial.listBundles()).find(row => row.name === bundleName)?.enabled, true);
    await assertEngineeringMounted(ctx, false);
    return;
  }
  const policy = [...ctx.loader.entries()].find(entry => entry.options.id === 'heluo-policy');
  assert.equal(policy?.options.config.audit.sink, 'file');
  assert.equal(policy.options.config.audit.keepDays, 17);
  await assertReplacementRefused(ctx, initial);
  const personalInstall = await initial.installBundle(process.env.FORGE_MANAGED_PERSONAL_BUNDLE, { enabled: false });
  assert.equal(personalInstall.error, undefined, JSON.stringify(personalInstall.error));
  const personalBundle = (await ctx.get('pluginManager').listBundles()).find(row => row.name === 'forge-test-personal-bundle');
  assert.equal(personalBundle?.installed, true);
  assert.equal(personalBundle.readOnlyReason, undefined);
  const hooks = (await readFile(process.env.FORGE_MANAGED_HOOK_LOG, 'utf8')).split('\n');
  assert.ok(hooks.includes('global'), 'the previously global hook must still run');
  if (!startupOnly) assert.ok(hooks.includes('local'), 'the local hook must still run');
  if (startupOnly) assert.equal(hooks.filter(name => name === 'global').length, 1, 'the same local and global hook runs once');
  if (startupOnly) {
    assert.equal(ctx.get('hmr'), undefined);
    return;
  }
  if (process.env.FORGE_MANAGED_LEGACY_SELECTED !== '1') {
    const installation = await initial.installBundle(process.env.FORGE_MANAGED_TEST_TARBALL, { enabled: false });
    assert.equal(installation.error, undefined);
    const installed = (await ctx.get('pluginManager').listBundles()).find(row => row.name === bundleName);
    assert.equal(installed?.installed, true);
    assert.equal(installed.enabled, false);
    assert.equal(installed.readOnlyReason, undefined, 'the native UI must offer first activation');
    assert.equal((await ctx.get('pluginManager').setBundleEnabled(bundleName, true)).error, undefined);
  }
  const manager = ctx.get('pluginManager');
  const bundles = await manager.listBundles();
  const base = bundles.find(row => row.name === baseName);
  assert.equal(base?.readOnlyReason, 'management-required', 'explicit manager enablement must retain base protection');
  const bundle = bundles.find(row => row.name === bundleName);
  assert.equal(bundle?.enabled, true);
  assert.equal(bundle.readOnlyReason, 'management-required');
  await assertEngineeringMounted(ctx, true);
  const rows = await manager.listPlugins();
  const managedRows = rows.filter(row => row.moduleName.startsWith('@heluo/forge-'));
  assert.equal(managedRows.length, 10);
  assert.equal(managedRows.filter(row => row.entryId.endsWith(':heluo-policy')).length, 1);
  const patch = ctx.get('profileContext').patchPath;
  const before = await readFile(patch, 'utf8');
  for (const row of managedRows) {
    assert.equal(row.readOnlyReason, 'management-required', row.moduleName);
    assert.equal((await manager.setPluginEnabled(row.entryId, false)).error?.code, 'management-required');
  }
  assert.equal((await manager.setBundleEnabled(bundleName, false)).error?.code, 'management-required');
  assert.equal((await manager.removeBundle(bundleName)).error?.code, 'not-removable');
  assert.equal((await manager.setBundleEnabled(baseName, false)).error?.code, 'management-required');
  assert.equal((await manager.removeBundle(baseName)).error?.code, 'not-removable');
  assert.equal(await readFile(patch, 'utf8'), before);
  const personal = rows.find(row => row.entryId.endsWith(':heluo-test-personal'));
  assert.ok(personal?.enabled);
  assert.equal((await manager.setPluginEnabled(personal.entryId, false)).error, undefined);
  assert.equal((await manager.listPlugins()).find(row => row.entryId === personal.entryId)?.enabled, false);
  assert.equal((await manager.setPluginEnabled(personal.entryId, true)).error, undefined);
  assert.equal((await manager.listPlugins()).find(row => row.entryId === personal.entryId)?.enabled, true);
  const editor = ctx.get('configEditor');
  for (const id of ['forge-devops', 'heluo-gitee']) {
    const entry = editor.entries().find(row => row.options.id === id);
    assert.ok(entry, id);
    await editor.edit(entry, current => ({ ...current, timeoutMs: 9000 }));
    assert.equal(editor.configuration().find(row => row.entry.options.id === id)?.override.timeoutMs, 9000);
  }
}

async function assertEngineeringMounted(ctx, mounted) {
  const rows = await ctx.get('pluginManager').listPlugins();
  for (const id of engineeringIds) {
    assert.equal(rows.find(row => row.entryId.endsWith(`:${id}`))?.fiberPhase, mounted ? 'active' : undefined, id);
  }
  const clientModules = ctx.get('clientModules');
  assert.ok(clientModules);
  for (const name of [bundleName, '@heluo/forge-devops', '@heluo/forge-gitee']) {
    assert.equal(clientModules.clientPath(name) !== undefined, mounted, name);
  }
}

async function assertReplacementRefused(ctx, manager) {
  const dir = ctx.get('profileContext').dir;
  const files = ['package.json', 'pnpm-lock.yaml', 'node_modules/@heluo/forge-enterprise/package.json'];
  const read = () => Promise.all(files.map(file => readFile(join(dir, file), 'utf8')));
  const before = await read();
  const result = await manager.installBundle(process.env.FORGE_MANAGED_REPLACEMENT, { enabled: false });
  assert.equal(result.application, 'failed');
  assert.match(result.error?.diagnostic ?? '', /FORGE_MANAGED_PACKAGE/u);
  assert.deepEqual(await read(), before, 'the installed artifact and saved profile must both survive a refused replacement');
}
