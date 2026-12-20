import assert from 'node:assert/strict';
import { readFileSync, realpathSync } from 'node:fs';
import { join, sep } from 'node:path';
import test from 'node:test';
import { SUITE_MEMBER_LINKS } from '../scripts/init-enterprise-plugin.mjs';

import { childIds, options, pipelinePackages, setup } from './support/forge-enterprise-host-suite.mjs';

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

test('base readiness refuses an independently installed private member', options, (t) => {
  const { before } = setup(t, { installed: ['forge-engineering-bundle'], directInternal: true }).boot();
  assert.equal(before.base, null);
  assert.deepEqual(before.clients, []);
});
