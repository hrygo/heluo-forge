import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { writeBundleTarball } from '../scripts/lib/bundle-write.mjs';

import { options, setup } from './support/forge-enterprise-host-suite.mjs';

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

test('an unavailable pnpm guard does not drop native row and removal protection', options, (t) => {
  const fixture = setup(t, { managed: true, installed: [], selected: [] });
  fixture.env.FORGE_MANAGED_PROFILE_DIR = join(fixture.root, 'other-profile');
  const { before, readOnly } = fixture.boot({ inspectProtection: true });
  assert.equal(before.protection?.state, 'unavailable', 'never claim replacement is protected');
  assert.deepEqual(readOnly, { base: 'management-required', official: 'management-required' });
});
