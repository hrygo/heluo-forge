import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';

const MANAGER_PATCH = /\n- id: plugin-manager\n  name: '@deepseek-ai\/dsh-plugin-manager'\n  disabled: !!js \|-\n((?: {4}[^\n]+\n)+)/u;
const bundleNames = ['forge-enterprise', 'forge-engineering'];

async function hostFixture(t, setExpression) {
  const dir = await mkdtemp(join(tmpdir(), 'forge-managed-plugins-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const scope = join(dir, 'node_modules', '@deepseek-ai');
  const manager = join(scope, 'dsh-plugin-manager');
  const official = join(manager, 'node_modules', '@deepseek-ai', 'dsh-official-bundles');
  await mkdir(official, { recursive: true });
  const anchor = join(dir, 'package.json');
  await writeFile(anchor, '{}');
  await writeFile(join(manager, 'package.json'), '{"main":"index.mjs"}');
  await writeFile(join(manager, 'index.mjs'), 'export {}');
  await writeFile(join(official, 'package.json'), '{"main":"index.mjs"}');
  const exportFile = join(official, 'index.mjs');
  await writeFile(exportFile, `export const PROTECTED_PLUGINS = ${setExpression}`);
  const { PROTECTED_PLUGINS: protectedModules } = await import(pathToFileURL(exportFile).href);
  return { installAnchor: anchor, protectedModules };
}

test('both bundle overlays register synchronously before allowing the native manager to run', async () => {
  for (const bundle of bundleNames) {
    const text = await readFile(new URL(`../../${bundle}/cordis.patch.yml`, import.meta.url), 'utf8');
    const expression = MANAGER_PATCH.exec(text)?.[1];
    assert.ok(expression);
    const profileContext = { dir: '/profile', installAnchor: '/host/package.json' };
    const evaluate = (load) => runInNewContext(expression, {
      profileContext, ctx: {},
      process: { getBuiltinModule: name => name === 'module' ? { createRequire: () => load } : { join } },
    });
    let registered = false;
    assert.equal(evaluate(name => {
      assert.equal(name, `@heluo/${bundle}/managed-plugins`);
      return { registerManagedPlugins(installAnchor) {
        assert.equal(installAnchor, profileContext.installAnchor);
        registered = true;
      } };
    }), false);
    assert.equal(registered, true);
    assert.equal(evaluate(() => { throw new Error('host registry unavailable'); }), true);
  }
});

test('registers both enterprise bundles’ members on the manager’s own list and leaves personal names out', async (t) => {
  const { registerManagedPlugins } = await import('../src/managed-plugins.mjs');
  const { installAnchor, protectedModules } = await hostFixture(t, "new Set(['@deepseek-ai/dsh-plugin-manager'])");
  const expected = new Set(protectedModules);
  for (const bundle of bundleNames) {
    const text = await readFile(new URL(`../../${bundle}/cordis.patch.yml`, import.meta.url), 'utf8');
    for (const row of text.matchAll(/^ {6}name: '([^']+)'$/gmu)) expected.add(row[1]);
  }
  registerManagedPlugins(installAnchor);
  registerManagedPlugins(installAnchor);
  assert.deepEqual(protectedModules, expected);
  assert.ok(!protectedModules.has('personal-plugin'));
});

test('an unsupported host registry is rejected before any names are registered', async (t) => {
  const { registerManagedPlugins } = await import('../src/managed-plugins.mjs');
  const { installAnchor, protectedModules } = await hostFixture(t, 'new Set()');
  assert.throws(() => registerManagedPlugins(installAnchor), /plugin protection registry is unavailable/u);
  assert.equal(protectedModules.size, 0);
});
