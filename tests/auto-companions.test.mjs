import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  autoCompanionCandidates,
  autoCompanionEngineAllows,
  autoInstallRangeCompanions,
} from '../scripts/init-enterprise-plugin.mjs';

const PACKAGE_NAME = 'dsh-plugin-teamflow';
const RANGE = '^0.3.5';
const DECLARATIONS = [{ name: PACKAGE_NAME, version: RANGE, range: true, required: false }];
const clock = () => new Date('2026-12-16T09:00:00.000Z');

function companionProfile(t, {
  preinstall = null,
  existingDirectory = false,
} = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'heluo-auto-companion-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const manifestPath = join(dir, 'package.json');
  const initial = {
    name: 'heluo-desktop-profile',
    private: true,
    dependencies: {},
    dsh: { profile: { bundles: [] } },
  };
  writeFileSync(manifestPath, `${JSON.stringify(initial, null, 2)}\n`);
  const profile = { name: 'heluo-desktop', dir, manifestPath };

  if (existingDirectory) mkdirSync(join(dir, 'node_modules', PACKAGE_NAME), { recursive: true });
  if (preinstall !== null) {
    const installedDir = join(dir, 'node_modules', PACKAGE_NAME);
    mkdirSync(installedDir, { recursive: true });
    writeFileSync(join(installedDir, 'package.json'), JSON.stringify({ name: PACKAGE_NAME, version: preinstall }));
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    manifest.dependencies[PACKAGE_NAME] = preinstall;
    manifest.dsh.profile.bundles.push(PACKAGE_NAME);
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  }

  return { dir, profile, manifestPath };
}

const stateFile = (dir) => join(dir, '.heluo-engineering-auto-companions.json');
const readState = (dir) => JSON.parse(readFileSync(stateFile(dir), 'utf8'));

test('range declarations are filtered to ordered in-range candidates', () => {
  assert.deepEqual(
    autoCompanionCandidates(['0.4.0', '0.3.7', '0.3.5', '0.3.5-alpha.1', '0.3.7', 'invalid', 7], RANGE),
    ['0.3.7', '0.3.5'],
  );
  assert.deepEqual(autoCompanionCandidates(['0.3.10', '0.3.9'], RANGE), ['0.3.10', '0.3.9']);
  assert.deepEqual(autoCompanionCandidates(['0.4.0', '0.2.9'], RANGE), []);
  assert.deepEqual(autoCompanionCandidates('0.3.7', RANGE), []);
  assert.deepEqual(autoCompanionCandidates(['0.3.7'], 'not a range'), []);
});

test('engines.dsh accepts only a valid range covering the host version', () => {
  assert.equal(autoCompanionEngineAllows('0.3.0-rc.2', '>=0.3.0-rc.2'), true);
  assert.equal(autoCompanionEngineAllows('0.3.7', '>=0.3.0-rc.2 <0.4.0'), true);
  assert.equal(autoCompanionEngineAllows('0.4.0', '>=0.3.0-rc.2 <0.4.0'), false);
  assert.equal(autoCompanionEngineAllows('0.3.0-rc.2', '>=0.4.0'), false);
  assert.equal(autoCompanionEngineAllows('0.3.7', undefined), false);
  assert.equal(autoCompanionEngineAllows('0.3.7', 'garbage'), false);
  assert.equal(autoCompanionEngineAllows('not-a-version', '>=0.3.0'), false);
});

test('first install records offline pending state without any network subprocess calls', async (t) => {
  const fixture = companionProfile(t);
  let called = 0;
  const records = await autoInstallRangeCompanions({
    profile: fixture.profile,
    declarations: DECLARATIONS,
    run: async () => { called += 1; throw new Error('must not run network commands'); },
    now: clock,
  });
  assert.equal(called, 0, '安装主路径不得触发任何联网子进程');
  assert.equal(records.length, 1);
  assert.equal(records[0].status, 'pending');
  assert.equal(records[0].package, PACKAGE_NAME);
  assert.equal(records[0].range, RANGE);
  assert.equal(records[0].error, null);
  assert.equal(records[0].retryable, true);

  const stored = readState(fixture.dir);
  assert.equal(stored.schema, 1);
  assert.equal(stored.package, PACKAGE_NAME);
  assert.equal(stored.range, RANGE);
  assert.equal(stored.source, 'npm');
  assert.equal(stored.status, 'pending');
  assert.equal(stored.updatedAt, '2026-12-16T09:00:00.000Z');
  assert.equal(stored.error, null);
  assert.equal(stored.retryable, true);

  const manifest = JSON.parse(readFileSync(fixture.manifestPath, 'utf8'));
  assert.equal(manifest.dependencies[PACKAGE_NAME], undefined);
  assert.equal(manifest.dsh.profile.bundles.includes(PACKAGE_NAME), false);
});

test('existing installations and existing directories are preserved and skipped without writing pending state', async (t) => {
  const installed = companionProfile(t, { preinstall: '0.3.5' });
  const skippedInstalled = await autoInstallRangeCompanions({
    profile: installed.profile,
    declarations: DECLARATIONS,
    now: clock,
  });
  assert.deepEqual(skippedInstalled, [{
    package: PACKAGE_NAME,
    range: RANGE,
    status: 'skipped',
    reason: 'already-installed',
  }]);
  assert.equal(existsSync(stateFile(installed.dir)), false);

  const leftover = companionProfile(t, { existingDirectory: true });
  const skippedDir = await autoInstallRangeCompanions({
    profile: leftover.profile,
    declarations: DECLARATIONS,
    now: clock,
  });
  assert.deepEqual(skippedDir, [{
    package: PACKAGE_NAME,
    range: RANGE,
    status: 'skipped',
    reason: 'existing-installation',
  }]);
  assert.equal(existsSync(stateFile(leftover.dir)), false);
});

test('accepts any non-empty range for Teamflow without hardcoding ^0.3.5 and ignores other declarations', async (t) => {
  const fixture = companionProfile(t);
  const records = await autoInstallRangeCompanions({
    profile: fixture.profile,
    declarations: [
      { name: 'dsh-plugin-other', version: '^1.0.0', range: true, required: false },
      { name: PACKAGE_NAME, version: '0.3.5', range: false, required: false },
      { name: PACKAGE_NAME, version: '^0.4.0', range: true, required: false },
    ],
    now: clock,
  });
  assert.equal(records.length, 1);
  assert.equal(records[0].package, PACKAGE_NAME);
  assert.equal(records[0].range, '^0.4.0');
  assert.equal(records[0].status, 'pending');
  assert.equal(readState(fixture.dir).range, '^0.4.0');
});
