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
  const boot = join(manager, 'node_modules', '@deepseek-ai', 'dsh-app-boot');
  await mkdir(official, { recursive: true });
  await mkdir(boot, { recursive: true });
  const anchor = join(dir, 'package.json');
  await writeFile(anchor, '{}');
  await writeFile(join(manager, 'package.json'), '{"main":"index.mjs"}');
  await writeFile(join(manager, 'index.mjs'), 'export {}');
  await writeFile(join(official, 'package.json'), '{"main":"index.mjs"}');
  const exportFile = join(official, 'index.mjs');
  await writeFile(exportFile, `export const PROTECTED_PLUGINS = ${setExpression}`);
  await writeFile(join(boot, 'package.json'), '{"main":"index.mjs"}');
  await writeFile(join(boot, 'index.mjs'), `
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
export const loadProfileDirectory = (bin, dir) => JSON.parse(readFileSync(join(dir, 'layers.json'), 'utf8'));
export const composeEntries = layers => layers.flat();
`);
  const { PROTECTED_PLUGINS: protectedModules } = await import(pathToFileURL(exportFile).href);
  return { profile: { installAnchor: anchor, dir }, protectedModules };
}

test('the enterprise base registers synchronously before allowing the native manager to run', async () => {
  const text = await readFile(new URL('../../forge-enterprise/cordis.patch.yml', import.meta.url), 'utf8');
  const expression = MANAGER_PATCH.exec(text)?.[1];
  assert.ok(expression);
  const profileContext = { dir: '/profile', installAnchor: '/host/package.json' };
  const evaluate = (load) => runInNewContext(expression, {
    profileContext, ctx: {},
    process: { getBuiltinModule: name => name === 'module' ? { createRequire(anchor) {
      assert.equal(anchor, join(profileContext.dir, 'package.json'));
      return load;
    } } : { join } },
  });
  let registered = false;
  assert.equal(evaluate(name => {
    assert.equal(name, '@heluo/forge-enterprise/managed-plugins');
    return { registerManagedPlugins(profile) {
      assert.equal(profile, profileContext);
      registered = true;
    } };
  }), false);
  assert.equal(registered, true);
  assert.equal(evaluate(() => { throw new Error('host registry unavailable'); }), true);
  const engineering = await readFile(new URL('../../forge-engineering/cordis.patch.yml', import.meta.url), 'utf8');
  assert.doesNotMatch(engineering, /id: plugin-manager/u);
});

test('registers selected enterprise members and requires the base before protecting the optional suite', async (t) => {
  const { registerManagedProfile } = await import('../src/managed-plugins.mjs');
  const { profile, protectedModules } = await hostFixture(t, "new Set(['@deepseek-ai/dsh-plugin-manager'])");
  const expected = new Set(protectedModules);
  const layers = [{ packageName: 'personal-bundle', patches: [{ name: 'personal-plugin' }] }];
  for (const bundle of bundleNames.toReversed()) {
    const text = await readFile(new URL(`../../${bundle}/cordis.patch.yml`, import.meta.url), 'utf8');
    const members = [...text.matchAll(/^ +name: '(@heluo\/[^']+)'$/gmu)].map(match => ({ name: match[1] }));
    members.push({ name: `${bundle}/extra-member` });
    const optional = bundle === 'forge-engineering';
    const patches = optional ? [{ name: 'cordis:group', group: true, config: members }] : members;
    layers.push({ packageName: `@heluo/${bundle}`, patches });
    await writeFile(join(profile.dir, 'layers.json'), JSON.stringify({ layers }));
    if (optional) {
      assert.equal(registerManagedProfile(profile), false);
      assert.deepEqual(protectedModules, expected);
    }
    for (const member of members) expected.add(member.name);
  }
  assert.equal(registerManagedProfile(profile), true);
  registerManagedProfile(profile);
  assert.deepEqual(protectedModules, expected);
  assert.ok(!protectedModules.has('personal-plugin'));
});

test('an unsupported host registry is rejected before any names are registered', async (t) => {
  const { registerManagedProfile } = await import('../src/managed-plugins.mjs');
  const { profile, protectedModules } = await hostFixture(t, 'new Set()');
  assert.throws(() => registerManagedProfile(profile), /plugin protection registry is unavailable/u);
  assert.equal(protectedModules.size, 0);
});
