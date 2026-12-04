import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const bundleNames = ['forge-enterprise', 'forge-engineering'];

async function hostFixture(t, setExpression, { version } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'forge-managed-plugins-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const scope = join(dir, 'node_modules', '@deepseek-ai');
  const manager = join(scope, 'dsh-plugin-manager');
  const official = join(manager, 'node_modules', '@deepseek-ai', 'dsh-official-bundles');
  const boot = join(manager, 'node_modules', '@deepseek-ai', 'dsh-app-boot');
  await mkdir(official, { recursive: true });
  await mkdir(boot, { recursive: true });
  const anchor = join(dir, 'package.json');
  await writeFile(anchor, version === undefined ? '{}' : JSON.stringify({ version }));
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

test('the registration never rides on a disabled expression that could close the manager', async () => {
  for (const bundle of bundleNames) {
    const text = await readFile(new URL(`../../${bundle}/cordis.patch.yml`, import.meta.url), 'utf8');
    // A top-level row is dropped when the host composes this bundle's own layer
    // (`bundleRows` starts from an empty list), so it protects nothing.
    assert.doesNotMatch(text, /^- id: plugin-manager$/mu, `${bundle}: a top-level manager override is invisible to bundleRows`);
    // Registration is a mounted row; a failing expression would disable the whole manager.
    assert.doesNotMatch(text, /- id: heluo-enterprise-plugin-protection[\s\S]{0,120}disabled:/u, `${bundle}: the protection row must stay mounted`);
    assert.doesNotMatch(text, /^ {6}disabled: !!js/mu, `${bundle}: inserted members must not be disabled by an expression`);
  }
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
  assert.ok(protectedModules.has('@deepseek-ai/dsh-plugin-manager'), 'the host registry keeps its own protected names');
});

test('an unsupported host registry is rejected before any names are registered', async (t) => {
  const { registerManagedProfile } = await import('../src/managed-plugins.mjs');
  const { profile, protectedModules } = await hostFixture(t, 'new Set()');
  assert.throws(() => registerManagedProfile(profile), /plugin protection registry is unavailable/u);
  assert.equal(protectedModules.size, 0);
});

async function mountFixture(t, { version, registry = "new Set(['@deepseek-ai/dsh-plugin-manager'])" } = {}) {
  const { profile, protectedModules } = await hostFixture(t, registry, { version });
  await writeFile(join(profile.dir, 'layers.json'), JSON.stringify({
    layers: [{ packageName: '@heluo/forge-enterprise', patches: [{ name: '@heluo/forge-policy' }] }],
  }));
  const provided = [];
  const listeners = [];
  const warnings = [];
  const ctx = {
    profileContext: profile,
    provide: (name, value) => provided.push([name, value]),
    on: (event, callback) => listeners.push([event, callback]),
    logger: { warn: (message) => warnings.push(message) },
  };
  return { ctx, protectedModules, provided, listeners, warnings };
}

test('an unavailable registry is reported, never turned into a disabled manager', async (t) => {
  const { applyManagedProfile } = await import('../src/managed-plugins.mjs');
  const { ctx, provided, warnings } = await mountFixture(t, { registry: 'new Set()' });
  applyManagedProfile(ctx);
  assert.deepEqual(provided, [['forgeManagedProtection', {
    state: 'unavailable',
    reason: 'forge: native plugin protection registry is unavailable',
  }]]);
  assert.match(warnings.at(-1), /native plugin protection is unavailable/u);
  assert.equal(provided.some(([name]) => name === 'forgeEnterpriseBase'), false, 'no base signal is offered when nothing was registered');
});

test('a verified host reports an active lock and still provides the base for the optional suite', async (t) => {
  const { applyManagedProfile } = await import('../src/managed-plugins.mjs');
  const { ctx, provided, warnings, listeners } = await mountFixture(t, { version: '0.2.2-rc.5' });
  applyManagedProfile(ctx);
  const status = provided.find(([name]) => name === 'forgeManagedProtection')?.[1];
  assert.equal(status.state, 'active');
  assert.equal(status.hostVersion, '0.2.2-rc.5');
  assert.equal(status.bundles[0], '@heluo/forge-enterprise');
  assert.equal(provided.some(([name, value]) => name === 'forgeEnterpriseBase' && value === true), true);
  assert.deepEqual(warnings, []);
  assert.deepEqual(listeners.map(([event]) => event), ['plugin-manager/changed']);
});

test('an unverified host keeps protecting but says so', async (t) => {
  const { applyManagedProfile } = await import('../src/managed-plugins.mjs');
  const { ctx, provided, warnings } = await mountFixture(t, { version: '0.3.0' });
  applyManagedProfile(ctx);
  assert.equal(provided.find(([name]) => name === 'forgeManagedProtection')?.[1].state, 'unverified');
  assert.match(warnings.at(-1), /0\.3\.0 is not one of 0\.2\.2-rc\.5/u);
});

test('the policy row registers the managed members too, and never throws', async (t) => {
  const { registerIfPossible } = await import('../src/managed-plugins.mjs');
  const ok = await mountFixture(t, { version: '0.2.2-rc.5' });
  registerIfPossible(ok.ctx);
  assert.ok(ok.protectedModules.has('@heluo/forge-policy'), 'the policy row registers on its own');
  assert.equal(ok.provided.length, 0, 'the base signal belongs to the dedicated protection row');
  const broken = await mountFixture(t, { registry: 'new Set()' });
  assert.doesNotThrow(() => registerIfPossible(broken.ctx));
  assert.deepEqual(broken.warnings, [], 'the dedicated row owns the visible status');
  assert.equal(broken.protectedModules.size, 0);
});
