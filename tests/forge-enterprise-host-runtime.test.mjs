import assert from 'node:assert/strict';
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import test from 'node:test';
import { writeBundleTarball } from '../scripts/lib/bundle-write.mjs';
import { SUITE_MEMBER_LINKS } from '../scripts/init-enterprise-plugin.mjs';

import {
  base, childIds, dsh, options, pipelinePackages, setup,
} from './support/forge-enterprise-host-suite.mjs';

test('one current base gates every downstream, deduplicates suite members, and withdraws on live dependency loss', options, (t) => {
  const result = setup(t).boot({ reload: 'drop-iam' });
  assert.equal(result.before.policyRows, 1);
  assert.equal(result.before.base?.contractVersion, 1);
  assert.equal(result.before.base?.profile, 'forgeharnessprobe');
  for (const id of childIds) assert.equal(result.before.rows.filter((row) => row.id === id).length, 1, id);
  assert.deepEqual(result.before.clients.filter((name) => pipelinePackages.includes(name)).sort(), pipelinePackages.slice().sort());
  assert.equal(result.after.base, null);
  assert.deepEqual(result.after.rows.filter(({ id }) => childIds.includes(id)), []);
  assert.deepEqual(result.after.clients.filter((name) => pipelinePackages.includes(name)), []);
});


test('a verified managed base blocks native disable, removal and replacement, not optional enable/disable', options, (t) => {
  const fixture = setup(t, { managed: true, installed: ['forge-engineering-bundle'], selected: [], existingHooks: true });
  const privateMember = join(fixture.root, 'private-member.tgz');
  writeFileSync(privateMember, writeBundleTarball([{ path: 'package.json', body: JSON.stringify({ name: '@heluo/forge-core-iam', version: '0.0.9' }) }]));
  const { before, manager: observed } = fixture.boot({ manage: true, replacement: fixture.bundles['older-enterprise'].tarball, privateMember, editEngineering: true });
  assert.equal(before.protection?.state, 'active', JSON.stringify({protection: before.protection, observed}));
  assert.equal(before.base?.version, fixture.bundles['forge-enterprise-bundle'].manifest.version);
  assert.equal(observed.reason, 'management-required');
  assert.equal(observed.disable, 'management-required');
  assert.equal(observed.remove, 'not-removable');
  assert.equal(observed.rowDisable, 'management-required');
  assert.equal(observed.official.length, 7);
  for (const { patchId, enabled, readOnlyReason, reason } of observed.official) {
    assert.equal(enabled, false, patchId);
    assert.equal(readOnlyReason, 'management-required', patchId);
    assert.equal(reason, 'management-required', patchId);
  }
  assert.match(observed.replacement?.diagnostic ?? '', /FORGE_MANAGED_PACKAGE/u);
  assert.match(observed.privateMember?.diagnostic ?? '', /FORGE_INTERNAL_PACKAGE/u);
  assert.equal(observed.installationUnchanged, true);
  assert.equal(observed.engineeringInitiallyReadOnly, null);
  assert.equal(observed.engineeringInitiallyEnabled, false);
  assert.equal(observed.engineeringEnabled, true);
  assert.equal(observed.engineeringDisabled, true);
  assert.deepEqual(observed.engineeringOverrides, { 'forge-devops': 9000, 'heluo-gitee': 9000 });
  const hooks = readFileSync(fixture.env.FORGE_FIXTURE_HOOK_LOG, 'utf8').split('\n');
  assert.ok(hooks.includes('local'));
  assert.ok(hooks.includes('global'));
});

test('managed protection and ordinary installation work from cold start without HMR or duplicate hooks', options, (t) => {
  const fixture = setup(t, { managed: true, installed: [], disableHmr: true, existingHooks: 'shared' });
  const name = 'fixture-personal-bundle';
  const tarball = join(fixture.root, `${name}.tgz`);
  writeFileSync(tarball, writeBundleTarball([
    { path: 'package.json', body: JSON.stringify({ name, version: '1.0.0', dsh: { bundle: { patch: './cordis.patch.yml' } } }) },
    { path: 'cordis.patch.yml', body: '[]\n' },
  ]));
  const { before, manager } = fixture.boot({ manage: true, replacement: fixture.bundles['older-enterprise'].tarball, personal: { name, tarball } });
  assert.equal(before.hmr, false);
  assert.equal(before.protection?.state, 'active');
  assert.equal(manager.reason, 'management-required');
  assert.equal(manager.disable, 'management-required');
  assert.equal(manager.remove, 'not-removable');
  assert.match(manager.replacement?.diagnostic ?? '', /FORGE_MANAGED_PACKAGE/u);
  assert.equal(manager.installationUnchanged, true);
  assert.deepEqual(manager.personalBundle, { error: null, installed: true, enabled: false, readOnlyReason: null, hooks: ['shared'] });
  const installed = JSON.parse(readFileSync(join(fixture.dir, 'node_modules', name, 'package.json'), 'utf8'));
  assert.equal(installed.version, '1.0.0');
});

test('old receipts cannot enable native management protection', options, (t) => {
  const { before } = setup(t, { managed: 'unverified', installed: [], selected: [] }).boot();
  assert.equal(before.protection?.state, 'unverified');
  assert.equal(before.protection?.reason, 'receipt-not-verified');
  assert.equal(before.base?.contractVersion, 1, 'management is not the base service owner');
});

test('pinned suite members resolve to the bundled copies, not a same-name direct install', options, (t) => {
  const fixture = setup(t, { installed: ['forge-engineering-bundle'] });
  const { before } = fixture.boot();
  assert.ok(before.base);
  assert.ok(before.clients.includes('@heluo/forge-engineering-bundle'));
  const { version } = fixture.bundles['forge-engineering-bundle'].manifest;
  assert.equal(before.rows.find(({ id }) => id === 'forge-devops')?.version, version);
  const { dependencies, optionalDependencies = {} } = JSON.parse(readFileSync(join(fixture.dir, 'package.json'), 'utf8'));
  for (const [name, path] of [['forge-plugin-devops', before.devopsClient], ['forge-plugin-gitee', before.giteeClient]]) {
    assert.equal(optionalDependencies[`@heluo/${name}`], SUITE_MEMBER_LINKS[`@heluo/${name}`], name);
    assert.equal(dependencies[`@heluo/${name}`], undefined, `${name} must not look like an installed plugin`);
    assert.notEqual(path, null);
    const embedded = realpathSync(join(fixture.dir, 'node_modules', '@heluo', 'forge-engineering-bundle', 'node_modules', '@heluo', name));
    assert.ok(realpathSync(path).startsWith(`${embedded}${sep}`), path);
  }
});

test('a legacy profile whose members resolve to direct installs makes the suite fail closed', options, (t) => {
  const fixture = setup(t, { installed: ['forge-engineering-bundle'], shadowed: true });
  const { before } = fixture.boot();
  assert.equal(before.base, null);
  assert.deepEqual(before.clients, []);
  assert.deepEqual(before.rows.filter(({ id }) => ['forge-devops', 'heluo-gitee'].includes(id)), []);
  const dependencies = JSON.parse(readFileSync(join(fixture.dir, 'package.json'), 'utf8')).dependencies;
  assert.notEqual(dependencies['@heluo/forge-plugin-devops'], SUITE_MEMBER_LINKS['@heluo/forge-plugin-devops']);
});

test('an unavailable pnpm guard does not drop native row and removal protection', options, (t) => {
  const fixture = setup(t, { managed: true, installed: [], selected: [] });
  fixture.env.FORGE_MANAGED_PROFILE_DIR = join(fixture.root, 'other-profile');
  const { before, readOnly } = fixture.boot({ inspectProtection: true });
  assert.equal(before.protection?.state, 'unavailable', 'never claim replacement is protected');
  assert.deepEqual(readOnly, { base: 'management-required', official: 'management-required' });
});

test('base readiness refuses an independently installed private member', options, (t) => {
  const { before } = setup(t, { installed: ['forge-engineering-bundle'], directInternal: true }).boot();
  assert.equal(before.base, null);
  assert.deepEqual(before.clients, []);
});
