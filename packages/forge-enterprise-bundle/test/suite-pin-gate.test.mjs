import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { hasUnpinnedSuiteMembers } from '../src/base.mjs';

const SUITE = '@heluo/forge-engineering-bundle';
const MEMBERS = ['@heluo/forge-plugin-devops', '@heluo/forge-plugin-gitee'];

const write = (path, value) => {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, JSON.stringify(value));
};

/** Build a profile whose suite ships the two member copies, optionally pinned at the root. */
function profileFixture(t, { bundles = ['@heluo/forge-enterprise-bundle', SUITE], suiteVersion = '0.1.0', memberVersion = suiteVersion, pinned = true, embedded = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'forge-suite-pin-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const profile = { name: 'pin-fixture', dir };
  write(join(dir, 'package.json'), { name: 'pin-fixture', dsh: { profile: { bundles } }, dependencies: {} });
  const suiteDir = join(dir, 'node_modules', SUITE);
  if (embedded) {
    write(join(suiteDir, 'package.json'), { name: SUITE, version: suiteVersion });
    for (const name of MEMBERS) {
      const target = join(suiteDir, 'node_modules', name);
      write(join(target, 'package.json'), { name, version: memberVersion });
      if (pinned) symlinkSync(target, join(dir, 'node_modules', name), 'dir');
    }
  }
  return profile;
}

test('a selected suite whose members are pinned to its bundled copies is ready', (t) => {
  const profile = profileFixture(t);
  assert.equal(hasUnpinnedSuiteMembers(profile), false);
});

test('a profile without the suite selected is unaffected', (t) => {
  const profile = profileFixture(t, { bundles: ['@heluo/forge-enterprise-bundle'] });
  assert.equal(hasUnpinnedSuiteMembers(profile), false);
});

test('a member resolving to a direct install instead of the bundled copy is unpinned', (t) => {
  const profile = profileFixture(t, { pinned: false });
  write(join(profile.dir, 'node_modules', MEMBERS[0], 'package.json'), { name: MEMBERS[0], version: '0.1.0' });
  assert.equal(hasUnpinnedSuiteMembers(profile), true);
});

test('a bundled member whose version drifted from the suite is unpinned', (t) => {
  const profile = profileFixture(t, { memberVersion: '0.0.9' });
  assert.equal(hasUnpinnedSuiteMembers(profile), true);
});

test('a selected suite without its bundled copies fails closed', (t) => {
  const profile = profileFixture(t, { embedded: false });
  assert.equal(hasUnpinnedSuiteMembers(profile), true);
});

test('an unreadable profile manifest fails closed', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'forge-suite-pin-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.equal(hasUnpinnedSuiteMembers({ name: 'pin-fixture', dir }), true);
});
