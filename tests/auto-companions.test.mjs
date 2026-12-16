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

function companionRegistry(t, {
  versions = ['0.3.5', '0.3.7', '0.4.0'],
  metadata = {},
  viewFailure = null,
  addFailure = false,
  addNoWrite = false,
  addThrows = false,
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

  const calls = [];
  const run = async (args) => {
    calls.push(args);
    assert.equal(args[0], 'plugin');
    assert.equal(args[1], '--profile');
    assert.equal(args[2], 'heluo-desktop');
    if (args[3] === 'view') {
      if (viewFailure !== null) return viewFailure;
      const spec = args[4];
      if (spec === PACKAGE_NAME && args[5] === 'versions') {
        return { code: 0, stdout: `${JSON.stringify(versions)}\n`, stderr: '' };
      }
      const at = spec.lastIndexOf('@');
      const version = spec.slice(at + 1);
      const custom = typeof metadata === 'function'
        ? metadata(version)
        : (metadata[version] ?? {});
      const value = custom === null ? null : {
        name: PACKAGE_NAME,
        version,
        engines: { dsh: '>=0.3.0-rc.2' },
        dsh: { bundle: { patch: './cordis.patch.yml' } },
        ...custom,
      };
      return { code: 0, stdout: `${JSON.stringify(value)}\n`, stderr: '' };
    }
    if (args[3] === 'add') {
      if (addThrows) throw new Error('spawn failed');
      if (addFailure) return { code: 1, stdout: '', stderr: 'ERR_PNPM_TARBALL_INTEGRITY broken tarball' };
      if (addNoWrite) return { code: 0, stdout: '', stderr: '' };
      const spec = args[4];
      const at = spec.lastIndexOf('@');
      const version = spec.slice(at + 1);
      const installedDir = join(dir, 'node_modules', PACKAGE_NAME);
      mkdirSync(installedDir, { recursive: true });
      writeFileSync(join(installedDir, 'package.json'), JSON.stringify({ name: PACKAGE_NAME, version }));
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
      manifest.dependencies[PACKAGE_NAME] = version;
      if (!manifest.dsh.profile.bundles.includes(PACKAGE_NAME)) manifest.dsh.profile.bundles.push(PACKAGE_NAME);
      writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
      return { code: 0, stdout: 'added', stderr: '' };
    }
    assert.fail(`unexpected plugin command: ${args.join(' ')}`);
  };
  return { dir, profile, manifestPath, calls, run };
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

test('first install automatically selects the highest in-range compatible version and records the receipt', async (t) => {
  const fixture = companionRegistry(t);
  const records = await autoInstallRangeCompanions({
    profile: fixture.profile,
    hostVersion: '0.3.0-rc.2',
    declarations: DECLARATIONS,
    run: fixture.run,
    now: clock,
  });
  assert.equal(records.length, 1);
  assert.equal(records[0].status, 'installed');
  assert.equal(records[0].package, PACKAGE_NAME);
  assert.equal(records[0].range, RANGE);
  assert.equal(records[0].resolvedVersion, '0.3.7');
  assert.equal(records[0].installedVersion, '0.3.7');
  assert.equal(records[0].error, null);
  assert.equal(records[0].retryable, false);

  assert.equal(fixture.calls.length, 3);
  assert.deepEqual(fixture.calls[0].slice(3), [
    'view', PACKAGE_NAME, 'versions', '--json',
  ]);
  assert.deepEqual(fixture.calls[1].slice(3), [
    'view', `${PACKAGE_NAME}@0.3.7`, 'name', 'version', 'engines.dsh', 'dsh.bundle', '--json',
  ]);
  assert.deepEqual(fixture.calls[2].slice(3), [
    'add', `${PACKAGE_NAME}@0.3.7`, '--save-exact',
  ]);
  assert.ok(fixture.calls.every((args) => !args.includes('--offline')), '自动安装必须能从已配置源联网解析');
  assert.ok(fixture.calls.some((args) => args.includes('0.4.0') === false), '范围外 0.4.0 不能被选中');

  const stored = readState(fixture.dir);
  assert.equal(stored.schema, 1);
  assert.equal(stored.package, PACKAGE_NAME);
  assert.equal(stored.range, RANGE);
  assert.equal(stored.source, 'npm');
  assert.equal(stored.status, 'installed');
  assert.equal(stored.resolvedVersion, '0.3.7');
  assert.equal(stored.installedVersion, '0.3.7');
  assert.equal(stored.resolvedAt, '2026-12-16T09:00:00.000Z');
  assert.equal(stored.updatedAt, '2026-12-16T09:00:00.000Z');
  assert.equal(stored.error, null);
  const manifest = JSON.parse(readFileSync(fixture.manifestPath, 'utf8'));
  assert.equal(manifest.dependencies[PACKAGE_NAME], '0.3.7');
  assert.ok(manifest.dsh.profile.bundles.includes(PACKAGE_NAME));
});

test('host incompatibility falls through to the next in-range version without ever leaving the range', async (t) => {
  const fixture = companionRegistry(t, {
    metadata: {
      '0.3.7': { engines: { dsh: '>=0.4.0' } },
    },
  });
  const records = await autoInstallRangeCompanions({
    profile: fixture.profile,
    hostVersion: '0.3.0-rc.2',
    declarations: DECLARATIONS,
    run: fixture.run,
    now: clock,
  });
  assert.equal(records[0].status, 'installed');
  assert.equal(records[0].resolvedVersion, '0.3.5');
  assert.deepEqual(
    fixture.calls.filter((args) => args[3] === 'view' && args[4] !== PACKAGE_NAME).map((args) => args[4]),
    [`${PACKAGE_NAME}@0.3.7`, `${PACKAGE_NAME}@0.3.5`],
  );
  assert.equal(fixture.calls.filter((args) => args[3] === 'add').length, 1);
  assert.equal(fixture.calls.find((args) => args[3] === 'add')[4], `${PACKAGE_NAME}@0.3.5`);
  assert.equal(readState(fixture.dir).installedVersion, '0.3.5');
});

test('no in-range or no compatible candidate records a failure without installing', async (t) => {
  const outside = companionRegistry(t, { versions: ['0.4.0'] });
  const noMatch = await autoInstallRangeCompanions({
    profile: outside.profile,
    hostVersion: '0.3.0-rc.2',
    declarations: DECLARATIONS,
    run: outside.run,
    now: clock,
  });
  assert.equal(noMatch[0].status, 'failed');
  assert.equal(noMatch[0].error.code, 'no-matching-version');
  assert.equal(noMatch[0].retryable, true);
  assert.equal(outside.calls.filter((args) => args[3] === 'add').length, 0);
  assert.equal(readState(outside.dir).error.code, 'no-matching-version');
  assert.equal(existsSync(join(outside.dir, 'node_modules', PACKAGE_NAME)), false);

  const incompatible = companionRegistry(t, {
    versions: ['0.3.5', '0.3.7'],
    metadata: (version) => ({ engines: { dsh: version === '0.3.7' ? '>=0.4.0' : '>=0.5.0' } }),
  });
  const none = await autoInstallRangeCompanions({
    profile: incompatible.profile,
    hostVersion: '0.3.0-rc.2',
    declarations: DECLARATIONS,
    run: incompatible.run,
    now: clock,
  });
  assert.equal(none[0].status, 'failed');
  assert.equal(none[0].error.code, 'no-compatible-version');
  assert.equal(incompatible.calls.filter((args) => args[3] === 'add').length, 0);
  assert.equal(readState(incompatible.dir).error.code, 'no-compatible-version');
});

test('registry metadata must describe a real bundle with matching identity and engines', async (t) => {
  for (const [metadata, expected] of [
    [{ dsh: { bundle: false } }, 'invalid-package'],
    [{ dsh: {} }, 'invalid-package'],
    [{ name: 'other-package' }, 'invalid-package'],
    [{ version: '0.3.8' }, 'invalid-package'],
    [{ engines: {} }, 'no-compatible-version'],
    [{ engines: { dsh: 'invalid-range' } }, 'no-compatible-version'],
    [{ engines: { dsh: '>=0.4.0' } }, 'no-compatible-version'],
  ]) {
    const fixture = companionRegistry(t, { versions: ['0.3.7'], metadata: { '0.3.7': metadata } });
    const records = await autoInstallRangeCompanions({
      profile: fixture.profile,
      hostVersion: '0.3.0-rc.2',
      declarations: DECLARATIONS,
      run: fixture.run,
      now: clock,
    });
    assert.equal(records[0].status, 'failed', JSON.stringify(metadata));
    assert.equal(records[0].error.code, expected, JSON.stringify(metadata));
    assert.equal(fixture.calls.filter((args) => args[3] === 'add').length, 0);
  }
});

test('query and install failures are recorded with retryable causes and never throw', async (t) => {
  const auth = companionRegistry(t, {
    viewFailure: { code: 1, stdout: '', stderr: 'ERR_PNPM_META_FETCH_FAIL E401 Unauthorized' },
  });
  const authRecords = await autoInstallRangeCompanions({
    profile: auth.profile,
    hostVersion: '0.3.0-rc.2',
    declarations: DECLARATIONS,
    run: auth.run,
    now: clock,
  });
  assert.equal(authRecords[0].status, 'failed');
  assert.equal(authRecords[0].error.code, 'registry-auth');
  assert.equal(authRecords[0].retryable, true);
  assert.equal(readState(auth.dir).error.code, 'registry-auth');

  const network = companionRegistry(t, {
    viewFailure: { code: 1, stdout: '', stderr: 'connect ECONNREFUSED registry.corp.example' },
  });
  const networkRecords = await autoInstallRangeCompanions({
    profile: network.profile,
    hostVersion: '0.3.0-rc.2',
    declarations: DECLARATIONS,
    run: network.run,
    now: clock,
  });
  assert.equal(networkRecords[0].error.code, 'registry-unavailable');

  const brokenTarball = companionRegistry(t, { addFailure: true });
  const addRecords = await autoInstallRangeCompanions({
    profile: brokenTarball.profile,
    hostVersion: '0.3.0-rc.2',
    declarations: DECLARATIONS,
    run: brokenTarball.run,
    now: clock,
  });
  assert.equal(addRecords[0].status, 'failed');
  assert.equal(addRecords[0].error.code, 'install-failed');
  assert.equal(addRecords[0].resolvedVersion, '0.3.7');
  assert.equal(addRecords[0].retryable, true);
  assert.equal(readState(brokenTarball.dir).status, 'failed');

  const thrown = companionRegistry(t, { addThrows: true });
  const caught = await autoInstallRangeCompanions({
    profile: thrown.profile,
    hostVersion: '0.3.0-rc.2',
    declarations: DECLARATIONS,
    run: thrown.run,
    now: clock,
  });
  assert.equal(caught[0].status, 'failed');
  assert.equal(caught[0].error.code, 'install-failed');
  assert.equal(readState(thrown.dir).status, 'failed');
});

test('install success must be observed in both node_modules and profile selection', async (t) => {
  const fixture = companionRegistry(t, { addNoWrite: true });
  const records = await autoInstallRangeCompanions({
    profile: fixture.profile,
    hostVersion: '0.3.0-rc.2',
    declarations: DECLARATIONS,
    run: fixture.run,
    now: clock,
  });
  assert.equal(records[0].status, 'failed');
  assert.equal(records[0].error.code, 'verification-failed');
  assert.equal(records[0].resolvedVersion, '0.3.7');
  assert.equal(readState(fixture.dir).error.code, 'verification-failed');
  assert.equal(readState(fixture.dir).installedVersion, undefined);
});

test('existing installations and existing directories are preserved and never queried or overwritten', async (t) => {
  for (const options of [
    { preinstall: '0.3.5' },
    { existingDirectory: true },
  ]) {
    const fixture = companionRegistry(t, options);
    const before = readFileSync(fixture.manifestPath, 'utf8');
    const records = await autoInstallRangeCompanions({
      profile: fixture.profile,
      hostVersion: '0.3.0-rc.2',
      declarations: DECLARATIONS,
      run: fixture.run,
      now: clock,
    });
    assert.equal(records[0].status, 'skipped');
    assert.equal(records[0].reason, options.preinstall ? 'already-installed' : 'existing-installation');
    assert.equal(fixture.calls.length, 0, '已存在时不得联网或调用安装');
    assert.equal(readFileSync(fixture.manifestPath, 'utf8'), before);
    assert.equal(existsSync(stateFile(fixture.dir)), false);
  }
});

test('only the exact declared Teamflow range is automatic; other declarations are left alone', async (t) => {
  const fixture = companionRegistry(t);
  const records = await autoInstallRangeCompanions({
    profile: fixture.profile,
    hostVersion: '0.3.0-rc.2',
    declarations: [
      { name: 'other-plugin', version: '^1.0.0', range: true, required: true },
      { name: PACKAGE_NAME, version: '0.3.5', required: true },
      { name: PACKAGE_NAME, version: '^0.4.0', range: true, required: true },
    ],
    run: fixture.run,
    now: clock,
  });
  assert.deepEqual(records, []);
  assert.equal(fixture.calls.length, 0);
  assert.equal(existsSync(stateFile(fixture.dir)), false);
});
