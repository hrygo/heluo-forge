/**
 * Rebuilding, resetting, and manually repairing the desktop CLI when the shared
 * CLI registry has a conflict (IAM_CLI_TARGET_CONFLICT), plus prevention of
 * false conflicts on orphaned DSH_HOME records, st_dev remount drift, and
 * uninstaller cleanup.
 */

import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';

import { beginCliUpdate, cliLayout, unregisterCli } from '../../../scripts/lib/cli-registration.mjs';
import { identifyEmployeePackage, writeFirstRunMarker } from '../src/first-run.mjs';
import { guidanceFor } from '../src/shell.mjs';
import { employeePackage, recordingLog, temp, until, webProfile, world } from './helpers/fake-electron.mjs';

test('IAM_CLI_TARGET_CONFLICT has user-facing guidance', () => {
  const text = guidanceFor('IAM_CLI_TARGET_CONFLICT');
  assert.equal(typeof text, 'string');
  assert.ok(text.length > 0);
});

test('desktop version upgrade and tray reset archive the old profile without touching a conflicting CLI registration', { timeout: 10_000 }, async (t) => {
  for (const action of ['upgrade', 'reset']) await t.test(action, async (t) => {
    const root = temp(t);
    const env = { PATH: '/usr/bin', DSH_HOME: join(root, '.dsh'), LOCALAPPDATA: root, XDG_DATA_HOME: join(root, '.local', 'share') };
    const profileDir = join(env.DSH_HOME, 'profiles', 'heluo-desktop');
    const foreignHome = join(root, 'other-dsh');
    mkdirSync(join(foreignHome, 'profiles', 'heluo-desktop'), { recursive: true });
    const markerPath = join(root, 'userData', 'first-run.json');
    const diagnosticLog = join(root, 'logs', 'first-run.log');
    const { root: registryDir } = cliLayout(env, root);
    mkdirSync(registryDir, { recursive: true });
    const registryPath = join(registryDir, 'desktop.json');
    const foreignRecord = JSON.stringify({
      schema: 2,
      session: 'desktop',
      installId: 'foreign-install-id',
      profileDir: join(foreignHome, 'profiles', 'heluo-desktop'),
      profileRootIdentity: '999999:888888',
    }, null, 2);
    writeFileSync(registryPath, foreignRecord);

    const begin = new URL('../../../scripts/lib/cli-registration.mjs', import.meta.url).href;
    const assets = employeePackage(join(root, 'assets'), { cli: true, cliHelper: `
      import { beginCliUpdate as begin } from ${JSON.stringify(begin)};
      export const beginCliUpdate = (input) => begin({ ...input, home: ${JSON.stringify(root)} });
    ` }).directory;
    const dshVersion = '0.2.2-rc.5';
    writeFirstRunMarker(markerPath, {
      manifestDigest: identifyEmployeePackage({ candidates: [assets] }).manifestDigest, profile: 'heluo-desktop',
      dshVersion: action === 'upgrade' ? '0.1.2-rc.1' : dshVersion,
    });
    mkdirSync(profileDir, { recursive: true });
    writeFileSync(join(profileDir, 'profile.fixture'), 'stale profile');

    let installed = 0;
    let attempts = 0;
    const log = recordingLog();
    const fx = world(t, {
      assets, markerPath, diagnosticLog, profile: 'heluo-desktop', profileDir, dshVersion, resolveEnv: async () => env, log,
      installer: async () => {
        installed += 1;
        mkdirSync(profileDir, { recursive: true });
        return { code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed', cli: { status: 'unavailable', code: 'IAM_CLI_TARGET_CONFLICT' } } };
      },
      spawnProfile: () => {
        attempts += 1;
        if (action === 'reset' && attempts === 1) {
          return {
            kill: () => {},
            exited: Promise.resolve({ code: 1, signal: null }),
            output: (async function* () {})(),
            errors: (async function* () {
              yield 'dsh: disabling profile plugin row "tools": Plugin @deepseek-ai/dsh-tools@0.1.2-rc.1 is incompatible with dsh 0.2.2-rc.5\ndsh: startup failed: 2 required plugins did not activate\n';
            })(),
          };
        }
        return webProfile().handle;
      },
    });
    const outcome = await fx.shell.outcome;
    if (action === 'upgrade') {
      assert.equal(outcome.started, true);
      assert.equal(installed, 1);
    } else {
      assert.equal(outcome.code, 'PROFILE_INCOMPATIBLE');
      const reset = fx.trays[0].menu.find(({ label }) => label === '重置桌面配置并重试');
      assert.ok(reset, 'tray menu should offer profile reset action');
      reset.click();
      await until(() => installed === 1 && attempts === 2, 'reset to archive old profile and relaunch workspace');
    }
    assert.equal(readFileSync(registryPath, 'utf8'), foreignRecord, 'conflicting CLI registration must remain untouched');
    assert.ok(readdirSync(dirname(profileDir)).some((name) => name.startsWith('heluo-desktop.bak-')));
    assert.match(readFileSync(diagnosticLog, 'utf8'), /IAM_CLI_TARGET_CONFLICT/);
  });
});

test('orphaned CLI registration whose recorded DSH_HOME no longer exists is automatically reclaimed', (t) => {
  const root = temp(t);
  const env = { PATH: '/usr/bin', DSH_HOME: join(root, '.dsh'), LOCALAPPDATA: root };
  const profileDir = join(env.DSH_HOME, 'profiles', 'heluo-desktop');
  mkdirSync(profileDir, { recursive: true });
  const { root: registryDir } = cliLayout(env, root);
  mkdirSync(registryDir, { recursive: true });
  const registryPath = join(registryDir, 'desktop.json');
  writeFileSync(registryPath, JSON.stringify({
    schema: 2,
    session: 'desktop',
    installId: 'deleted-install-id',
    profileDir: join(root, 'deleted-dsh', 'profiles', 'heluo-desktop'),
    profileRootIdentity: '12345:67890',
  }));
  const release = beginCliUpdate({ session: 'desktop', profileDir, env, home: root });
  try {
    assert.equal(existsSync(registryPath), false, 'orphaned desktop.json should be withdrawn cleanly');
  } finally {
    release();
  }
});

test('remount st_dev drift with matching physical path, inode and local receipt does not trigger conflict', (t) => {
  const root = temp(t);
  const env = { PATH: '/usr/bin', DSH_HOME: join(root, '.dsh'), LOCALAPPDATA: root };
  const profileDir = join(env.DSH_HOME, 'profiles', 'heluo-desktop');
  mkdirSync(profileDir, { recursive: true });
  const { root: registryDir } = cliLayout(env, root);
  mkdirSync(registryDir, { recursive: true });
  const registryPath = join(registryDir, 'desktop.json');
  const markerPath = join(profileDir, '.heluo-iam-cli-target.json');
  const { ino } = lstatSync(env.DSH_HOME, { bigint: true });
  const realProfileDir = join(realpathSync.native(env.DSH_HOME), 'profiles', 'heluo-desktop');
  const record = JSON.stringify({
    schema: 2,
    session: 'desktop',
    installId: 'remounted-install-id',
    profileDir: realProfileDir,
    profileRootIdentity: `999999999:${BigInt.asUintN(64, ino)}`,
  }) + '\n';
  writeFileSync(registryPath, record);
  writeFileSync(markerPath, record);
  const release = beginCliUpdate({ session: 'desktop', profileDir, env, home: root });
  try {
    assert.equal(existsSync(registryPath), false);
    assert.equal(existsSync(markerPath), false);
  } finally {
    release();
  }
});

test('unregisterCli with force or matching expectedNode removes a stale conflicting registration', (t) => {
  const root = temp(t);
  const env = { PATH: '/usr/bin', DSH_HOME: join(root, '.dsh'), LOCALAPPDATA: root };
  const profileDir = join(env.DSH_HOME, 'profiles', 'heluo-desktop');
  const foreignHome = join(root, 'other-dsh');
  mkdirSync(join(foreignHome, 'profiles', 'heluo-desktop'), { recursive: true });
  mkdirSync(profileDir, { recursive: true });
  const { root: registryDir } = cliLayout(env, root);
  mkdirSync(registryDir, { recursive: true });
  const registryPath = join(registryDir, 'desktop.json');
  const stale = JSON.stringify({
    schema: 2,
    session: 'desktop',
    installId: 'stale-id',
    profileDir: join(foreignHome, 'profiles', 'heluo-desktop'),
    profileRootIdentity: '777777:666666',
    node: process.execPath,
  });
  writeFileSync(registryPath, stale);
  assert.throws(() => unregisterCli({ session: 'desktop', profileDir, env, home: root }), { code: 'IAM_CLI_TARGET_CONFLICT' });
  assert.equal(unregisterCli({ session: 'desktop', profileDir, env, home: root, expectedNode: process.execPath }), true);
  assert.equal(existsSync(registryPath), false);

  writeFileSync(registryPath, stale);
  assert.equal(unregisterCli({ session: 'desktop', profileDir, env, home: root, force: true }), true);
  assert.equal(existsSync(registryPath), false);
});

test('tray CLI repair offers explicit takeover on IAM_CLI_TARGET_CONFLICT and succeeds after user confirms', { timeout: 10_000 }, async (t) => {
  const root = temp(t);
  const env = { PATH: '/usr/bin', DSH_HOME: join(root, '.dsh'), LOCALAPPDATA: root };
  const profileDir = join(env.DSH_HOME, 'profiles', 'heluo-desktop');
  const foreignHome = join(root, 'other-dsh');
  mkdirSync(join(foreignHome, 'profiles', 'heluo-desktop'), { recursive: true });
  mkdirSync(profileDir, { recursive: true });
  const markerPath = join(root, 'userData', 'first-run.json');
  const { root: registryDir } = cliLayout(env, root);
  mkdirSync(registryDir, { recursive: true });
  const registryPath = join(registryDir, 'desktop.json');
  writeFileSync(registryPath, JSON.stringify({
    schema: 2,
    session: 'desktop',
    installId: 'foreign-id',
    profileDir: join(foreignHome, 'profiles', 'heluo-desktop'),
    profileRootIdentity: '999999:888888',
  }));

  const helper = new URL('../../../scripts/lib/cli-registration.mjs', import.meta.url).href;
  const assets = employeePackage(join(root, 'assets'), { cli: true, cliHelper: `
    import { beginCliUpdate as begin, unregisterCli as unregister } from ${JSON.stringify(helper)};
    export const beginCliUpdate = (input) => begin({ ...input, home: ${JSON.stringify(root)} });
    export const unregisterCli = (input) => unregister({ ...input, home: ${JSON.stringify(root)} });
  ` }).directory;
  writeFirstRunMarker(markerPath, {
    manifestDigest: identifyEmployeePackage({ candidates: [assets] }).manifestDigest,
    profile: 'heluo-desktop',
    dshVersion: '0.2.2-rc.5',
  });

  let repairAttempts = 0;
  const fx = world(t, {
    assets, markerPath, profile: 'heluo-desktop', profileDir, dshVersion: '0.2.2-rc.5', cliNode: join(root, 'app', 'resources', 'node'), resolveEnv: async () => env, electron: { answers: [0, 0] },
    loadInstaller: async () => ({
      CAPABILITIES: ['pnpm-from-host', 'iam-cli-registration'],
      runInit: async () => ({ code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed' } }),
      repairCli: async () => {
        repairAttempts += 1;
        if (existsSync(registryPath)) {
          throw Object.assign(new Error('IAM_CLI_TARGET_CONFLICT'), { code: 'IAM_CLI_TARGET_CONFLICT' });
        }
        return { status: 'registered', session: 'desktop', commandPath: join(root, 'bin', 'heluo-forge') };
      },
    }),
  });
  assert.equal((await fx.shell.outcome).started, true);
  const repairItem = fx.trays[0].menu.find(({ label }) => label?.startsWith('修复命令行工具'));
  assert.ok(repairItem);
  repairItem.click();
  await until(() => fx.messages.length === 2, 'takeover confirmation and success dialog');
  assert.equal(fx.messages[0].message, '本机已有其他命令行工具登记');
  assert.deepEqual(fx.messages[0].buttons, ['重新接管', '取消']);
  assert.equal(fx.messages[1].message, '命令行工具可以用了');
  assert.equal(existsSync(registryPath), false);
  assert.ok(repairAttempts >= 2);
});
