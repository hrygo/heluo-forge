/**
 * The desktop profile's rebuild: when a new runtime or a reset archives the
 * old profile, what is kept until the workspace has loaded, and how an
 * incompatible profile is recovered from the tray. Driven through the Electron
 * stand-in; each case starts a whole shell world and looks at the profile
 * directory, the records and what reached the interface.
 */

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

import { ShellError } from '../src/errors.mjs';
import { beginCliUpdate } from '../../../scripts/lib/cli-registration.mjs';
import { identifyEmployeePackage, readFirstRunMarker, writeFirstRunMarker } from '../src/first-run.mjs';
import { sha256Of, tick, until, temp, employeePackage, webProfile, stuckProfile, recordingLog, world } from './helpers/fake-electron.mjs';

test('desktop delivery preflight fails before an embedded runtime upgrade archives the old profile', async (t) => {
  const root = temp(t);
  const pkg = employeePackage(join(root, 'assets'));
  const markerPath = join(root, 'first-run.json');
  const profile = 'heluo-desktop';
  const profileDir = join(root, 'profiles', profile);
  mkdirSync(profileDir, { recursive: true });
  writeFileSync(join(profileDir, 'settings.json'), 'original settings');
  const marker = writeFirstRunMarker(markerPath, {
    manifestDigest: sha256Of(readFileSync(join(pkg.directory, 'employee-manifest.json'))), profile, dshVersion: '0.2.1',
  });
  const fx = world(t, {
    assets: pkg.directory, markerPath, profile, profileDir, dshVersion: '0.2.2',
    preflightDesktopDelivery: (installer, directory) => installer.preflightDesktopDelivery(directory),
    loadInstaller: () => ({
      CAPABILITIES: ['pnpm-from-host'],
      preflightDesktopDelivery: () => { throw new ShellError('IAM_SECRET_DELIVERY_NOT_WRITABLE', 'delivery is read-only'); },
      runInit: () => assert.fail('no profile write'),
    }),
  });
  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'IAM_SECRET_DELIVERY_NOT_WRITABLE', retryable: true });
  assert.equal(readFileSync(join(profileDir, 'settings.json'), 'utf8'), 'original settings');
  assert.deepEqual(readFirstRunMarker(markerPath), marker);
  assert.deepEqual(readdirSync(dirname(profileDir)), [profile]);
});

test('desktop version upgrade and tray reset keep the old profile while the CLI maintenance lease is busy', { timeout: 10_000 }, async (t) => {
  for (const action of ['upgrade', 'reset']) await t.test(action, async (t) => {
    const root = temp(t);
    const env = { PATH: '/usr/bin', DSH_HOME: join(root, '.dsh'), LOCALAPPDATA: root };
    const profileDir = join(env.DSH_HOME, 'profiles', 'heluo-desktop');
    const markerPath = join(root, 'userData', 'first-run.json');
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
    writeFileSync(join(profileDir, 'profile.fixture'), 'preserve this profile');
    const release = beginCliUpdate({ session: 'desktop', profileDir, env, home: root });
    try {
      let installed = false;
      let afterReset = false;
      const resetFailure = Promise.withResolvers();
      const recorded = recordingLog();
      const log = {
        ...recorded,
        error(event, fields) {
          recorded.error(event, fields);
          if (afterReset && event === 'shell.failure') resetFailure.resolve(fields.code);
        },
      };
      const fx = world(t, {
        assets, markerPath, profile: 'heluo-desktop', profileDir, dshVersion, resolveEnv: async () => env, log,
        installer: async () => {
          installed = true;
          return { code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed' } };
        },
        spawnProfile: () => ({
          kill: () => {},
          exited: Promise.resolve({ code: 1, signal: null }),
          output: (async function* () {})(),
          errors: (async function* () {
            yield 'dsh: disabling profile plugin row "tools": Plugin @deepseek-ai/dsh-tools@0.1.2-rc.1 is incompatible with dsh 0.2.2-rc.5\ndsh: startup failed: 2 required plugins did not activate\n';
          })(),
        }),
      });
      const outcome = await fx.shell.outcome;
      if (action === 'upgrade') {
        assert.equal(outcome.code, 'IAM_CLI_REGISTRATION_BUSY');
      } else {
        assert.equal(outcome.code, 'PROFILE_INCOMPATIBLE');
        const reset = fx.trays[0].menu.find(({ label }) => label === '重置桌面配置并重试');
        afterReset = true;
        reset.click();
        assert.equal(await resetFailure.promise, 'IAM_CLI_REGISTRATION_BUSY');
        assert.ok(fx.trays[0].menu.some(({ label }) => label === '重置桌面配置并重试'));
      }
      assert.equal(installed, false);
      assert.equal(readFileSync(join(profileDir, 'profile.fixture'), 'utf8'), 'preserve this profile');
      assert.notEqual(readFirstRunMarker(markerPath), null);
      assert.deepEqual(readdirSync(dirname(profileDir)), ['heluo-desktop']);
    } finally {
      release();
    }
  });
});

test('upgrading dshVersion archives old profileDir before re-initializing, and PROFILE_INCOMPATIBLE recovers via tray reset', async (t) => {
  const root = temp(t);
  const markerPath = join(root, 'userData', 'first-run.json');
  const profileDir = join(root, '.dsh', 'profiles', 'heluo-desktop');
  const pkg = employeePackage(join(root, 'assets'), { version: '1.0.0' });
  const digest = identifyEmployeePackage({ candidates: [pkg.directory] }).manifestDigest;

  // 1. Seed a legacy marker and profile directory from an older dsh runtime.
  writeFirstRunMarker(markerPath, { manifestDigest: digest, profile: 'heluo-desktop', dshVersion: '0.1.2-rc.1' });
  mkdirSync(profileDir, { recursive: true });
  writeFileSync(join(profileDir, 'package.json'), '{"name":"legacy-profile"}');

  let installerRan = 0;
  let profileRemovedBeforeInstall = false;
  const fxUpgrade = world(t, {
    assets: pkg.directory,
    markerPath,
    profile: 'heluo-desktop',
    profileDir,
    dshVersion: '0.2.2-rc.5',
    loadInstaller: async () => ({
      CAPABILITIES: ['pnpm-from-host'],
      runInit: async () => {
        installerRan += 1;
        profileRemovedBeforeInstall = !readdirSync(join(root, '.dsh', 'profiles')).includes('heluo-desktop');
        return { code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed' } };
      },
    }),
  });
  const upgraded = await fxUpgrade.shell.outcome;
  assert.equal(upgraded.started, true);
  assert.equal(installerRan, 1);
  assert.equal(profileRemovedBeforeInstall, true);
  assert.equal(readFirstRunMarker(markerPath)?.dshVersion, '0.2.2-rc.5');

  // 2. If runtime still fails with PROFILE_INCOMPATIBLE, status page stays open with tray reset action.
  const root2 = temp(t);
  const markerPath2 = join(root2, 'userData', 'first-run.json');
  const profileDir2 = join(root2, '.dsh', 'profiles', 'heluo-desktop');
  const pkg2 = employeePackage(join(root2, 'assets'), { version: '1.0.0' });
  const digest2 = identifyEmployeePackage({ candidates: [pkg2.directory] }).manifestDigest;
  writeFirstRunMarker(markerPath2, { manifestDigest: digest2, profile: 'heluo-desktop', dshVersion: '0.2.2-rc.5' });
  mkdirSync(profileDir2, { recursive: true });
  writeFileSync(join(profileDir2, 'package.json'), '{"name":"broken-profile"}');

  let attempts = 0;
  let resetInstallerCalls = 0;
  const fxRecover = world(t, {
    assets: pkg2.directory,
    markerPath: markerPath2,
    profile: 'heluo-desktop',
    profileDir: profileDir2,
    dshVersion: '0.2.2-rc.5',
    loadInstaller: async () => ({
      CAPABILITIES: ['pnpm-from-host'],
      runInit: async () => {
        resetInstallerCalls += 1;
        return { code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed' } };
      },
    }),
    spawnProfile: () => {
      attempts += 1;
      if (attempts === 1) {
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

  const initialOutcome = await fxRecover.shell.outcome;
  assert.deepEqual(initialOutcome, { started: false, code: 'PROFILE_INCOMPATIBLE', retryable: true });
  const resetItem = fxRecover.trays[0].menu.find((item) => item.label === '重置桌面配置并重试');
  assert.ok(resetItem, 'tray menu should offer profile reset action');

  resetItem.click();
  await until(() => resetInstallerCalls === 1 && attempts === 2, 'the reset to rebuild and restart the profile');
  assert.equal(resetInstallerCalls, 1);
  assert.equal(attempts, 2);
  assert.equal(readdirSync(join(root2, '.dsh', 'profiles')).some((name) => name.startsWith('heluo-desktop.bak-')), true);

  // 3. Legacy marker without dshVersion starts normally when compatible and backfills dshVersion.
  const root3 = temp(t);
  const markerPath3 = join(root3, 'userData', 'first-run.json');
  const profileDir3 = join(root3, '.dsh', 'profiles', 'heluo-desktop');
  const pkg3 = employeePackage(join(root3, 'assets'), { version: '1.0.0' });
  const digest3 = identifyEmployeePackage({ candidates: [pkg3.directory] }).manifestDigest;
  writeFirstRunMarker(markerPath3, { manifestDigest: digest3, profile: 'heluo-desktop' });
  mkdirSync(profileDir3, { recursive: true });
  writeFileSync(join(profileDir3, 'package.json'), '{"name":"compatible-legacy"}');

  let legacyInstallerCalls = 0;
  const fxLegacyOk = world(t, {
    assets: pkg3.directory,
    markerPath: markerPath3,
    profile: 'heluo-desktop',
    profileDir: profileDir3,
    dshVersion: '0.2.2-rc.5',
    loadInstaller: async () => ({
      CAPABILITIES: ['pnpm-from-host'],
      runInit: async () => {
        legacyInstallerCalls += 1;
        return { code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed' } };
      },
    }),
  });
  assert.equal((await fxLegacyOk.shell.outcome).started, true);
  assert.equal(legacyInstallerCalls, 0);
  assert.equal(readFirstRunMarker(markerPath3)?.dshVersion, '0.2.2-rc.5');

  // 4. Tray reset refuses to archive profile if assets are broken, and succeeds when secret was already consumed.
  const root4 = temp(t);
  const markerPath4 = join(root4, 'userData', 'first-run.json');
  const profileDir4 = join(root4, '.dsh', 'profiles', 'heluo-desktop');
  const pkg4 = employeePackage(join(root4, 'assets'), { version: '1.0.0' });
  const digest4 = identifyEmployeePackage({ candidates: [pkg4.directory] }).manifestDigest;
  writeFirstRunMarker(markerPath4, { manifestDigest: digest4, profile: 'heluo-desktop', dshVersion: '0.2.2-rc.5' });
  mkdirSync(profileDir4, { recursive: true });
  writeFileSync(join(profileDir4, 'package.json'), '{"name":"old"}');
  pkg4.consumeSecret();
  const savedSums = readFileSync(join(pkg4.directory, 'SHA256SUMS'), 'utf8');
  writeFileSync(join(pkg4.directory, 'SHA256SUMS'), '0000000000000000000000000000000000000000000000000000000000000000  employee-manifest.json\n');

  let attempts4 = 0;
  let resetCalls4 = 0;
  let awaitingBrokenResetFailure = false;
  const brokenResetFailure = Promise.withResolvers();
  const recorded4 = recordingLog();
  const log4 = {
    ...recorded4,
    error(event, fields) {
      recorded4.error(event, fields);
      if (awaitingBrokenResetFailure && event === 'shell.failure') brokenResetFailure.resolve(fields.code);
    },
  };
  const fxBrokenAssets = world(t, {
    assets: pkg4.directory,
    markerPath: markerPath4,
    profile: 'heluo-desktop',
    profileDir: profileDir4,
    dshVersion: '0.2.2-rc.5',
    log: log4,
    loadInstaller: async () => ({
      CAPABILITIES: ['pnpm-from-host'],
      runInit: async () => {
        resetCalls4 += 1;
        return { code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed' } };
      },
    }),
    spawnProfile: () => {
      attempts4 += 1;
      if (attempts4 === 1) {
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
  assert.deepEqual(await fxBrokenAssets.shell.outcome, { started: false, code: 'PROFILE_INCOMPATIBLE', retryable: true });
  awaitingBrokenResetFailure = true;
  fxBrokenAssets.trays[0].menu.find((item) => item.label === '重置桌面配置并重试').click();
  assert.equal(await brokenResetFailure.promise, 'ASSETS_INVALID');
  awaitingBrokenResetFailure = false;
  assert.equal(resetCalls4, 0);
  assert.equal(readdirSync(join(root4, '.dsh', 'profiles')).includes('heluo-desktop'), true);

  // Restore valid SHA256SUMS (with secret already consumed) and reset succeeds.
  writeFileSync(join(pkg4.directory, 'SHA256SUMS'), savedSums);
  fxBrokenAssets.trays[0].menu.find((item) => item.label === '重置桌面配置并重试').click();
  await until(() => resetCalls4 === 1 && attempts4 === 2, 'the restored package to allow the reset');
  assert.equal(resetCalls4, 1);
  assert.equal(attempts4, 2);

  // 5. Consecutive failed resets preserve the original backup until a rebuilt profile actually starts.
  const root5 = temp(t);
  const markerPath5 = join(root5, 'userData', 'first-run.json');
  const profileDir5 = join(root5, '.dsh', 'profiles', 'heluo-desktop');
  const pkg5 = employeePackage(join(root5, 'assets'), { version: '1.0.0' });
  const digest5 = identifyEmployeePackage({ candidates: [pkg5.directory] }).manifestDigest;
  writeFirstRunMarker(markerPath5, { manifestDigest: digest5, profile: 'heluo-desktop', dshVersion: '0.2.2-rc.5' });
  mkdirSync(profileDir5, { recursive: true });
  writeFileSync(join(profileDir5, 'original.txt'), 'original-profile');

  let tick = 1700000010000;
  let clockCall = 0;
  let attempts5 = 0;
  const fxConsecutive = world(t, {
    assets: pkg5.directory,
    markerPath: markerPath5,
    profile: 'heluo-desktop',
    profileDir: profileDir5,
    dshVersion: '0.2.2-rc.5',
    now: () => {
      clockCall += 1;
      // Simulate clock rollback on subsequent reset so the second archive has a smaller timestamp.
      return new Date(clockCall === 1 ? tick : tick - clockCall * 1000);
    },
    loadInstaller: async () => ({
      CAPABILITIES: ['pnpm-from-host'],
      runInit: async () => {
        mkdirSync(profileDir5, { recursive: true });
        writeFileSync(join(profileDir5, 'rebuilt.txt'), `attempt-${attempts5}`);
        return { code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed' } };
      },
    }),
    spawnProfile: () => {
      attempts5 += 1;
      if (attempts5 <= 3) {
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

  assert.deepEqual(await fxConsecutive.shell.outcome, { started: false, code: 'PROFILE_INCOMPATIBLE', retryable: true });
  const resetConsecutive = () => fxConsecutive.trays[0].menu.find((item) => item.label === '重置桌面配置并重试').click();
  // First reset archives original profile and fails startup.
  resetConsecutive();
  await until(() => attempts5 === 2, 'the first reset to fail startup again');
  // Second reset also fails startup; original backup must still exist alongside the second archive.
  resetConsecutive();
  await until(() => attempts5 === 3, 'the second reset to fail startup again');
  const backupsWhileFailing = readdirSync(join(root5, '.dsh', 'profiles')).filter((name) => name.startsWith('heluo-desktop.bak-')).sort();
  assert.equal(backupsWhileFailing.length, 2);
  const originalBackup = backupsWhileFailing.find((name) => readdirSync(join(root5, '.dsh', 'profiles', name)).includes('original.txt'));
  assert.ok(originalBackup, 'original backup should remain after consecutive failed resets');
  assert.equal(readFileSync(join(root5, '.dsh', 'profiles', originalBackup, 'original.txt'), 'utf8'), 'original-profile');
  // Third reset succeeds and rotates older managed backups down to 1, keeping the original backup.
  resetConsecutive();
  await until(() => attempts5 === 4, 'the third reset to start the rebuilt profile');
  const backupsAfterSuccess = readdirSync(join(root5, '.dsh', 'profiles')).filter((name) => name.startsWith('heluo-desktop.bak-'));
  assert.deepEqual(backupsAfterSuccess, [originalBackup]);
  assert.equal(attempts5, 4);
});

test('a successful reopen after a failed profile upgrade keeps the pre-upgrade backup', async (t) => {
  const root = temp(t);
  const markerPath = join(root, 'userData', 'first-run.json');
  const profiles = join(root, 'dsh', 'profiles');
  const profile = 'heluo-desktop';
  const profileDir = join(profiles, profile);
  const previousBackup = join(profiles, `${profile}.bak-1900000000000`);
  const manualBackup = join(profiles, `${profile}.bak-manual`);
  const originalBackup = join(profiles, `${profile}.bak-1800000000000`);
  const pkg = employeePackage(join(root, 'assets'));
  const manifestDigest = identifyEmployeePackage({ candidates: [pkg.directory] }).manifestDigest;
  writeFirstRunMarker(markerPath, { manifestDigest, profile, dshVersion: '0.2.1-rc.3' });
  for (const directory of [profileDir, previousBackup, manualBackup]) mkdirSync(directory, { recursive: true });
  writeFileSync(join(profileDir, 'original.txt'), 'pre-upgrade profile');

  const options = { assets: pkg.directory, markerPath, profile, profileDir, dshVersion: '0.2.2-rc.5' };
  const installer = async () => {
    mkdirSync(profileDir, { recursive: true });
    return { code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed' } };
  };
  const blocked = () => world(t, {
    ...options,
    now: () => new Date(1800000000000),
    installer,
    spawnProfile: () => {
      const stuck = stuckProfile({ stderr: ['Error: listen EADDRINUSE: address already in use 127.0.0.1:30810\n'] });
      setImmediate(() => stuck.exit({ code: 1, signal: null }));
      return stuck.handle;
    },
  });

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const app = blocked();
    assert.deepEqual(await app.shell.outcome, { started: false, code: 'PORT_CONFLICT', retryable: true });
    assert.equal(readFirstRunMarker(markerPath)?.dshVersion, options.dshVersion);
    assert.equal(readFileSync(join(originalBackup, 'original.txt'), 'utf8'), 'pre-upgrade profile');
    assert.ok(existsSync(previousBackup));
  }

  const reopened = world(t, options);
  assert.equal((await reopened.shell.outcome).started, true);
  assert.ok(existsSync(originalBackup), 'the pre-upgrade backup must survive the successful reopen');
  assert.equal(existsSync(previousBackup), false);
  assert.ok(existsSync(manualBackup));

  // An older shell can archive a profile without writing our recovery record.
  const laterUntrackedBackup = join(profiles, `${profile}.bak-1800000001000`);
  mkdirSync(laterUntrackedBackup);
  writeFileSync(join(laterUntrackedBackup, 'newer.txt'), 'newer profile archived by an older shell');
  assert.equal((await world(t, options).shell.outcome).started, true);
  assert.equal(readFileSync(join(laterUntrackedBackup, 'newer.txt'), 'utf8'), 'newer profile archived by an older shell');

  // A later upgrade starts a new recovery and keeps the most recent working profile.
  writeFileSync(join(profileDir, 'current.txt'), 'last working profile');
  const laterUpgrade = world(t, {
    ...options, installer, dshVersion: '0.2.3', now: () => new Date(1700000000000),
  });
  assert.equal((await laterUpgrade.shell.outcome).started, true);
  const newBackup = join(profiles, `${profile}.bak-1700000000000`);
  assert.equal(readFileSync(join(newBackup, 'current.txt'), 'utf8'), 'last working profile');
  assert.equal(existsSync(originalBackup), false);
  assert.ok(existsSync(manualBackup));
});

test('profile upgrade keeps fallback copies through connection and HTTP errors until the workspace loads', async (t) => {
  const root = temp(t);
  const profiles = join(root, 'profiles');
  const profileDir = join(profiles, 'heluo-desktop');
  const priorBackup = `${profileDir}.bak-1690000000000`;
  const markerPath = join(root, 'userData', 'first-run.json');
  const pkg = employeePackage(join(root, 'assets'));
  const manifestDigest = identifyEmployeePackage({ candidates: [pkg.directory] }).manifestDigest;
  mkdirSync(profileDir, { recursive: true });
  mkdirSync(priorBackup);
  writeFileSync(join(profileDir, 'old-profile.txt'), 'original configuration');
  writeFirstRunMarker(markerPath, { manifestDigest, profile: 'heluo-desktop', dshVersion: '0.1.2-rc.1' });
  const firstLoad = Promise.withResolvers();
  let loads = 0;
  const fx = world(t, {
    assets: pkg.directory, markerPath, profile: 'heluo-desktop', profileDir, dshVersion: '0.2.2-rc.5',
    electron: {
      workspaceLoad: () => (++loads === 1 ? firstLoad.promise : undefined),
      workspaceStatus: () => loads === 2 ? 503 : 200,
    },
    installer: async () => {
      mkdirSync(profileDir, { recursive: true });
      return { code: 0, result: { ok: true } };
    },
    spawnProfile: () => {
      const running = webProfile();
      return { ...running.handle, kill: () => running.exit() };
    },
  });
  const backups = () => readdirSync(profiles).filter((name) => name.startsWith('heluo-desktop.bak-')).sort();
  assert.equal((await fx.shell.outcome).started, true);
  assert.equal(backups().length, 2, 'runtime readiness is not a usable workspace');
  firstLoad.reject(Object.assign(new Error('connection refused'), { code: 'ERR_CONNECTION_REFUSED' }));
  await tick();
  const page = fx.windows[0].page.webContents;
  assert.equal(page.fileLoads.at(-1).query.action, 'retry-workspace');
  assert.equal(backups().length, 2);

  async function retryFromStatus() {
    const { path, query } = page.fileLoads.at(-1);
    const statusUrl = pathToFileURL(resolve(path));
    statusUrl.search = new URLSearchParams(query).toString();
    statusUrl.hash = '#heluo-retry';
    page.own['did-navigate-in-page']({}, statusUrl.href, true);
    await tick();
  }

  await retryFromStatus();
  assert.equal(loads, 2);
  assert.equal(backups().length, 2, 'loading a same-origin 503 page must not rotate the backups');
  const backupStatePath = `${profileDir}.backup.json`;
  assert.equal(JSON.parse(readFileSync(backupStatePath, 'utf8')).startupConfirmed, false);
  assert.equal(page.fileLoads.at(-1).query.code, 'WORKSPACE_HTTP_ERROR');
  assert.equal(page.fileLoads.at(-1).query.action, 'retry-workspace');

  await retryFromStatus();
  assert.equal(loads, 3);
  assert.equal(backups().length, 1);
  assert.equal(readFileSync(join(profiles, backups()[0], 'old-profile.txt'), 'utf8'), 'original configuration');
  assert.equal(JSON.parse(readFileSync(backupStatePath, 'utf8')).startupConfirmed, true);
});

test('recoverable FOUNDATION_TRANSACTION_LOCKED offers reset-setup and trips circuit breaker after 2 consecutive resets', async (t) => {
  const root = temp(t);
  const markerPath = join(root, 'userData', 'first-run.json');
  const profileDir = join(root, '.dsh', 'profiles', 'heluo-desktop');
  const lockDir = join(root, '.dsh', 'profiles', '.heluo-desktop.heluo-foundation-lock');
  const pkg = employeePackage(join(root, 'assets'), { version: '1.0.0' });
  mkdirSync(profileDir, { recursive: true });

  const fx = world(t, {
    assets: pkg.directory,
    markerPath,
    profile: 'heluo-desktop',
    profileDir,
    dshVersion: '0.2.2-rc.5',
    loadInstaller: async () => ({
      CAPABILITIES: ['pnpm-from-host'],
      runInit: async () => {
        mkdirSync(lockDir, { recursive: true });
        writeFileSync(join(lockDir, 'recovery.json'), JSON.stringify({ status: 'unconfirmed', code: 'IAM_CLIENT_SECRET_PROVISION_FAILED' }));
        return {
          code: 1,
          lines: [JSON.stringify({ ok: false, error: { code: 'FOUNDATION_TRANSACTION_LOCKED', message: 'locked' } })],
          warnings: [],
          result: { ok: false, error: { code: 'FOUNDATION_TRANSACTION_LOCKED', message: 'locked' } },
        };
      },
    }),
  });

  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'FIRST_RUN_FAILED', retryable: true });
  const page = fx.views[0].webContents;
  assert.equal(page.fileLoads.at(-1).query.action, 'reset-setup');

  // 1st reset via tray menu -> resetRetryCount = 1, still offers reset-setup on failure.
  let loads = page.fileLoads.length;
  fx.trays[0].menu.find((item) => item.label === '重置桌面配置并重试').click();
  await until(() => page.fileLoads.length > loads && page.fileLoads.at(-1).query?.action === 'reset-setup',
    'the first reset to report its result');
  assert.equal(page.fileLoads.at(-1).query.action, 'reset-setup');

  // 2nd reset via tray menu -> resetRetryCount = 2, 3rd failure trips circuit breaker to retry-setup.
  loads = page.fileLoads.length;
  fx.trays[0].menu.find((item) => item.label === '重置桌面配置并重试').click();
  await until(() => page.fileLoads.length > loads && page.fileLoads.at(-1).query?.action === 'retry-setup',
    'the second reset to trip the circuit breaker');
  assert.equal(page.fileLoads.at(-1).query.action, 'retry-setup');
  assert.equal(page.fileLoads.at(-1).query.action, 'retry-setup');
  assert.equal(fx.trays[0].menu.some((item) => item.label === '重置桌面配置并重试'), false);
});

test('upgrading from a retired @heluo/forge-enterprise profile without dshVersion archives the old profile automatically', async (t) => {
  const root = temp(t);
  const markerPath = join(root, 'userData', 'first-run.json');
  const profileDir = join(root, '.dsh', 'profiles', 'heluo-desktop');
  const pkg = employeePackage(join(root, 'assets'), { version: '2.0.0' });
  writeFirstRunMarker(markerPath, { manifestDigest: 'old-digest', profile: 'heluo-desktop' });
  mkdirSync(profileDir, { recursive: true });
  writeFileSync(join(profileDir, 'package.json'), JSON.stringify({
    dependencies: { '@heluo/forge-enterprise': 'file:old.tgz' },
    dsh: { profile: { bundles: ['@heluo/forge-enterprise'] } },
  }));

  let profilePresentAtInit = null;
  const fx = world(t, {
    assets: pkg.directory,
    markerPath,
    profile: 'heluo-desktop',
    profileDir,
    dshVersion: '0.2.2-rc.5',
    installer: async () => {
      profilePresentAtInit = existsSync(profileDir);
      mkdirSync(profileDir, { recursive: true });
      return { code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed' } };
    },
  });

  const outcome = await fx.shell.outcome;
  assert.equal(outcome.started, true);
  assert.equal(profilePresentAtInit, false);
  assert.equal(readdirSync(dirname(profileDir)).filter((name) => name.startsWith('heluo-desktop.bak-')).length, 1);
  assert.equal(readFirstRunMarker(markerPath)?.dshVersion, '0.2.2-rc.5');
});

test('PNPM_VERSION_UNVERIFIED on an existing profile offers reset-setup, recovers via reset, and trips circuit breaker after 2 resets', async (t) => {
  const root = temp(t);
  const markerPath = join(root, 'userData', 'first-run.json');
  const profileDir = join(root, '.dsh', 'profiles', 'heluo-desktop');
  const pkg = employeePackage(join(root, 'assets'), { version: '1.0.0' });
  mkdirSync(profileDir, { recursive: true });
  writeFileSync(join(profileDir, 'package.json'), JSON.stringify({ dependencies: {} }));

  let mode = 'recover-on-reset';
  const fx = world(t, {
    assets: pkg.directory,
    markerPath,
    profile: 'heluo-desktop',
    profileDir,
    dshVersion: '0.2.2-rc.5',
    loadInstaller: async () => ({
      CAPABILITIES: ['pnpm-from-host'],
      runInit: async () => {
        if (!existsSync(profileDir)) {
          mkdirSync(profileDir, { recursive: true });
          if (mode === 'recover-on-reset') {
            return { code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed' } };
          }
        }
        return {
          code: 1,
          lines: [],
          warnings: [],
          result: { ok: false, error: { code: 'PNPM_VERSION_UNVERIFIED', message: 'init: 宿主未使用锁定的 pnpm 11.28.5（退出码 1）' } },
        };
      },
    }),
  });

  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'FIRST_RUN_FAILED', retryable: true });
  const page = fx.views[0].webContents;
  assert.equal(page.fileLoads.at(-1).query.action, 'reset-setup');
  assert.equal(page.fileLoads.at(-1).query.installer, 'PNPM_VERSION_UNVERIFIED');
  assert.equal(fx.trays[0].menu.some((item) => item.label === '重置桌面配置并重试'), true);

  // Clicking status-page reset archives the broken profile and recovers into the workspace.
  const loadsBeforeReset = page.fileLoads.length;
  page.own['did-navigate-in-page']({}, `${page.getURL()}#heluo-reset-retry`, true);
  await until(() => fx.processes.length === 1 && page.fileLoads.length > loadsBeforeReset,
    'reset-setup to rebuild profile and launch workspace');
  assert.equal(readdirSync(dirname(profileDir)).filter((name) => name.startsWith('heluo-desktop.bak-')).length, 1);

  // Persistent PNPM_VERSION_UNVERIFIED still respects the 2-reset circuit breaker.
  mode = 'always-fail';
  const root2 = temp(t);
  const markerPath2 = join(root2, 'userData', 'first-run.json');
  const profileDir2 = join(root2, '.dsh', 'profiles', 'heluo-desktop');
  mkdirSync(profileDir2, { recursive: true });
  const fx2 = world(t, {
    assets: pkg.directory,
    markerPath: markerPath2,
    profile: 'heluo-desktop',
    profileDir: profileDir2,
    dshVersion: '0.2.2-rc.5',
    loadInstaller: async () => ({
      CAPABILITIES: ['pnpm-from-host'],
      runInit: async () => {
        mkdirSync(profileDir2, { recursive: true });
        return {
          code: 1,
          lines: [],
          warnings: [],
          result: { ok: false, error: { code: 'PNPM_VERSION_UNVERIFIED', message: 'init: 宿主未使用锁定的 pnpm 11.28.5（退出码 1）' } },
        };
      },
    }),
  });
  assert.deepEqual(await fx2.shell.outcome, { started: false, code: 'FIRST_RUN_FAILED', retryable: true });
  const page2 = fx2.views[0].webContents;
  assert.equal(page2.fileLoads.at(-1).query.action, 'reset-setup');

  for (const expectedAction of ['reset-setup', 'retry-setup']) {
    const loads = page2.fileLoads.length;
    fx2.trays[0].menu.find((item) => item.label === '重置桌面配置并重试').click();
    await until(() => page2.fileLoads.length > loads && page2.fileLoads.at(-1).query?.action === expectedAction,
      `reset attempt to report ${expectedAction}`);
    assert.equal(page2.fileLoads.at(-1).query.action, expectedAction);
  }
  assert.equal(fx2.trays[0].menu.some((item) => item.label === '重置桌面配置并重试'), false);
});

test('PNPM_VERSION_UNVERIFIED without an existing profile directory keeps retry-setup', async (t) => {
  const root = temp(t);
  const markerPath = join(root, 'userData', 'first-run.json');
  const profileDir = join(root, '.dsh', 'profiles', 'heluo-desktop');
  const pkg = employeePackage(join(root, 'assets'), { version: '1.0.0' });

  const fx = world(t, {
    assets: pkg.directory,
    markerPath,
    profile: 'heluo-desktop',
    profileDir,
    dshVersion: '0.2.2-rc.5',
    loadInstaller: async () => ({
      CAPABILITIES: ['pnpm-from-host'],
      runInit: async () => ({
        code: 1,
        lines: [],
        warnings: [],
        result: { ok: false, error: { code: 'PNPM_VERSION_UNVERIFIED', message: 'init: 宿主未使用锁定的 pnpm 11.28.5' } },
      }),
    }),
  });

  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'FIRST_RUN_FAILED', retryable: true });
  assert.equal(fx.views[0].webContents.fileLoads.at(-1).query.action, 'retry-setup');
  assert.equal(fx.trays[0].menu.some((item) => item.label === '重置桌面配置并重试'), false);
});

test('PROFILE_INVALID on an existing profile offers reset-setup and recovers after archiving, without a profile keeps retry-setup', async (t) => {
  const root = temp(t);
  const markerPath = join(root, 'userData', 'first-run.json');
  const profileDir = join(root, '.dsh', 'profiles', 'heluo-desktop');
  const pkg = employeePackage(join(root, 'assets'), { version: '1.0.0' });
  mkdirSync(profileDir, { recursive: true });
  writeFileSync(join(profileDir, 'package.json'), '{bad json');

  const fx = world(t, {
    assets: pkg.directory,
    markerPath,
    profile: 'heluo-desktop',
    profileDir,
    dshVersion: '0.2.2-rc.5',
    loadInstaller: async () => ({
      CAPABILITIES: ['pnpm-from-host'],
      runInit: async () => {
        if (!existsSync(profileDir)) {
          mkdirSync(profileDir, { recursive: true });
          return { code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed' } };
        }
        return {
          code: 1,
          lines: [],
          warnings: [],
          result: { ok: false, error: { code: 'PROFILE_INVALID', message: 'init: profiles/heluo-desktop/package.json 无法解析' } },
        };
      },
    }),
  });

  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'FIRST_RUN_FAILED', retryable: true });
  const page = fx.views[0].webContents;
  assert.equal(page.fileLoads.at(-1).query.action, 'reset-setup');
  assert.equal(page.fileLoads.at(-1).query.installer, 'PROFILE_INVALID');
  assert.equal(fx.trays[0].menu.some((item) => item.label === '重置桌面配置并重试'), true);

  const loads = page.fileLoads.length;
  page.own['did-navigate-in-page']({}, `${page.getURL()}#heluo-reset-retry`, true);
  await until(() => fx.processes.length === 1 && page.fileLoads.length > loads,
    'PROFILE_INVALID reset to rebuild profile and launch workspace');
  assert.equal(readdirSync(dirname(profileDir)).filter((name) => name.startsWith('heluo-desktop.bak-')).length, 1);
  assert.equal(page.fileLoads.at(-1).query.action, undefined);

  const root2 = temp(t);
  const markerPath2 = join(root2, 'userData', 'first-run.json');
  const profileDir2 = join(root2, '.dsh', 'profiles', 'heluo-desktop');
  const fx2 = world(t, {
    assets: pkg.directory,
    markerPath: markerPath2,
    profile: 'heluo-desktop',
    profileDir: profileDir2,
    dshVersion: '0.2.2-rc.5',
    loadInstaller: async () => ({
      CAPABILITIES: ['pnpm-from-host'],
      runInit: async () => ({
        code: 1,
        lines: [],
        warnings: [],
        result: { ok: false, error: { code: 'PROFILE_INVALID', message: 'init: profiles/heluo-desktop/package.json 无法解析' } },
      }),
    }),
  });

  assert.deepEqual(await fx2.shell.outcome, { started: false, code: 'FIRST_RUN_FAILED', retryable: true });
  assert.equal(fx2.views[0].webContents.fileLoads.at(-1).query.action, 'retry-setup');
  assert.equal(fx2.trays[0].menu.some((item) => item.label === '重置桌面配置并重试'), false);
});

test('INSTALL_FAILED with recoverable recovery.json offers reset-setup immediately and keeps retry-setup when no lock exists', async (t) => {
  // Without recovery.json (rollback succeeded), INSTALL_FAILED offers retry-setup.
  {
    const root = temp(t);
    const markerPath = join(root, 'userData', 'first-run.json');
    const profileDir = join(root, '.dsh', 'profiles', 'heluo-desktop');
    const pkg = employeePackage(join(root, 'assets'), { version: '1.0.0' });
    mkdirSync(profileDir, { recursive: true });
    const fx = world(t, {
      assets: pkg.directory,
      markerPath,
      profile: 'heluo-desktop',
      profileDir,
      dshVersion: '0.2.2-rc.5',
      loadInstaller: async () => ({
        CAPABILITIES: ['pnpm-from-host'],
        runInit: async () => ({
          code: 1,
          lines: [],
          warnings: [],
          result: { ok: false, error: { code: 'INSTALL_FAILED', message: 'failed cleanly' } },
        }),
      }),
    });
    assert.deepEqual(await fx.shell.outcome, { started: false, code: 'FIRST_RUN_FAILED', retryable: true });
    assert.equal(fx.views[0].webContents.fileLoads.at(-1).query.action, 'retry-setup');
    assert.equal(fx.trays[0].menu.some((item) => item.label === '重置桌面配置并重试'), false);
  }

  // With recovery.json (unconfirmed rollback), INSTALL_FAILED offers reset-setup on first failure and recovers on reset.
  const root = temp(t);
  const markerPath = join(root, 'userData', 'first-run.json');
  const profileDir = join(root, '.dsh', 'profiles', 'heluo-desktop');
  const lockDir = join(root, '.dsh', 'profiles', '.heluo-desktop.heluo-foundation-lock');
  const pkg = employeePackage(join(root, 'assets'), { version: '1.0.0' });
  mkdirSync(profileDir, { recursive: true });
  let attempts = 0;
  const fx = world(t, {
    assets: pkg.directory,
    markerPath,
    profile: 'heluo-desktop',
    profileDir,
    dshVersion: '0.2.2-rc.5',
    loadInstaller: async () => ({
      CAPABILITIES: ['pnpm-from-host'],
      runInit: async () => {
        attempts += 1;
        if (attempts === 1) {
          mkdirSync(lockDir, { recursive: true });
          writeFileSync(join(lockDir, 'recovery.json'), JSON.stringify({ status: 'unconfirmed', code: 'INSTALL_FAILED' }));
          return {
            code: 1,
            lines: [],
            warnings: [],
            result: { ok: false, error: { code: 'INSTALL_FAILED', message: 'pin failed' }, rollback: { status: 'unconfirmed' } },
          };
        }
        return { code: 0, lines: ['ok'], warnings: [], result: { ok: true, status: 'installed' } };
      },
    }),
  });

  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'FIRST_RUN_FAILED', retryable: true });
  const page = fx.views[0].webContents;
  assert.equal(page.fileLoads.at(-1).query.action, 'reset-setup');
  const reset = fx.trays[0].menu.find((item) => item.label === '重置桌面配置并重试');
  assert.ok(reset);
  reset.click();
  await until(() => existsSync(markerPath), 'reset-setup to archive broken profile and succeed');
  assert.equal(existsSync(lockDir), false);
});

test('PROFILE_OFFLINE_META_MISSING with recoverable recovery.json offers reset-setup', async (t) => {
  const root = temp(t);
  const markerPath = join(root, 'userData', 'first-run.json');
  const profileDir = join(root, '.dsh', 'profiles', 'heluo-desktop');
  const lockDir = join(root, '.dsh', 'profiles', '.heluo-desktop.heluo-foundation-lock');
  const pkg = employeePackage(join(root, 'assets'), { version: '1.0.0' });
  mkdirSync(profileDir, { recursive: true });
  let attempts = 0;
  const fx = world(t, {
    assets: pkg.directory,
    markerPath,
    profile: 'heluo-desktop',
    profileDir,
    dshVersion: '0.2.2-rc.5',
    loadInstaller: async () => ({
      CAPABILITIES: ['pnpm-from-host'],
      runInit: async () => {
        attempts += 1;
        if (attempts === 1) {
          mkdirSync(lockDir, { recursive: true });
          writeFileSync(join(lockDir, 'recovery.json'), JSON.stringify({ status: 'unconfirmed', code: 'PROFILE_OFFLINE_META_MISSING' }));
          return {
            code: 1,
            lines: [],
            warnings: [],
            result: { ok: false, error: { code: 'PROFILE_OFFLINE_META_MISSING', message: 'offline metadata missing' }, rollback: { status: 'unconfirmed' } },
          };
        }
        return { code: 0, lines: ['ok'], warnings: [], result: { ok: true, status: 'installed' } };
      },
    }),
  });
  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'FIRST_RUN_FAILED', retryable: true });
  assert.equal(fx.views[0].webContents.fileLoads.at(-1).query.action, 'reset-setup');
  const reset = fx.trays[0].menu.find((item) => item.label === '重置桌面配置并重试');
  assert.ok(reset);
  reset.click();
  await until(() => existsSync(markerPath), 'reset-setup archives broken profile and succeeds');
  assert.equal(existsSync(lockDir), false);
});

test('dshVersion upgrade automatically snapshots and restores user-installed plugins after workspace loads', async (t) => {
  const root = temp(t);
  const markerPath = join(root, 'userData', 'first-run.json');
  const profileDir = join(root, '.dsh', 'profiles', 'heluo-desktop');
  const pkg = employeePackage(join(root, 'assets'), { version: '1.0.0' });
  const digest = identifyEmployeePackage({ candidates: [pkg.directory] }).manifestDigest;
  writeFirstRunMarker(markerPath, {
    profile: 'heluo-desktop',
    manifestDigest: digest,
    dshVersion: '0.3.0-rc.1',
  });
  mkdirSync(profileDir, { recursive: true });
  writeFileSync(join(profileDir, 'package.json'), JSON.stringify({
    name: 'dsh-profile-heluo-desktop',
    private: true,
    dependencies: {
      '@heluo/forge-enterprise-bundle': 'file:./.heluo-foundation-archives/enterprise.tgz',
      '@community/dsh-plugin-user-a': '^1.2.0',
    },
    dsh: {
      profile: {
        bundles: ['@heluo/forge-enterprise-bundle', '@community/dsh-plugin-user-a'],
      },
    },
  }, null, 2));

  const restoredCalls = [];
  const fx = world(t, {
    assets: pkg.directory,
    markerPath,
    profile: 'heluo-desktop',
    profileDir,
    dshVersion: '0.3.0-rc.2',
    exec: async (bin, args) => {
      restoredCalls.push([bin, ...args]);
      return { code: 0, stdout: 'ok', stderr: '' };
    },
    loadInstaller: async () => ({
      CAPABILITIES: ['pnpm-from-host'],
      runInit: async () => {
        mkdirSync(profileDir, { recursive: true });
        writeFileSync(join(profileDir, 'package.json'), JSON.stringify({
          name: 'dsh-profile-heluo-desktop',
          private: true,
          dependencies: {
            '@heluo/forge-enterprise-bundle': 'file:./.heluo-foundation-archives/enterprise.tgz',
          },
          dsh: { profile: { bundles: ['@heluo/forge-enterprise-bundle'] } },
        }, null, 2));
        return { code: 0, lines: ['ok'], warnings: [], result: { ok: true, status: 'installed' } };
      },
    }),
  });

  const outcome = await fx.shell.outcome;
  assert.equal(outcome.started, true);
  await until(() => restoredCalls.some((call) => call.includes('@community/dsh-plugin-user-a@^1.2.0')),
    'background restore to reinstall user-installed plugin after workspace loads');
  assert.equal(existsSync(`${profileDir}.user-plugins.json`), false);
});

test('reconcileUserPlugins runs post-restore Foundation check and logs sanitized verdict', async (t) => {
  const root = temp(t);
  const markerPath = join(root, 'userData', 'first-run.json');
  const profileDir = join(root, '.dsh', 'profiles', 'heluo-desktop');
  const pkg = employeePackage(join(root, 'assets'), { version: '1.0.0' });
  const digest = identifyEmployeePackage({ candidates: [pkg.directory] }).manifestDigest;
  writeFirstRunMarker(markerPath, {
    profile: 'heluo-desktop',
    manifestDigest: digest,
    dshVersion: '0.3.0-rc.1',
  });
  mkdirSync(profileDir, { recursive: true });
  writeFileSync(join(profileDir, 'package.json'), JSON.stringify({
    name: 'dsh-profile-heluo-desktop',
    private: true,
    dependencies: {
      '@heluo/forge-enterprise-bundle': 'file:./.heluo-foundation-archives/enterprise.tgz',
      '@community/dsh-plugin-user-b': '^1.0.0',
    },
    dsh: {
      profile: {
        bundles: ['@heluo/forge-enterprise-bundle', '@community/dsh-plugin-user-b'],
      },
    },
  }, null, 2));

  let verifyCalls = 0;
  let restored = false;
  const log = recordingLog();
  const fx = world(t, {
    assets: pkg.directory,
    markerPath,
    profile: 'heluo-desktop',
    profileDir,
    dshVersion: '0.3.0-rc.2',
    log,
    verifyWorkspace: async () => {
      verifyCalls += 1;
      if (restored) {
        const err = new Error('sensitive internal detail must not be logged');
        err.code = 'WORKSPACE_FOUNDATION_UNVERIFIED';
        throw err;
      }
      return { foundation: true };
    },
    exec: async () => {
      restored = true;
      return { code: 0, stdout: 'ok', stderr: '' };
    },
    loadInstaller: async () => ({
      CAPABILITIES: ['pnpm-from-host'],
      runInit: async () => {
        mkdirSync(profileDir, { recursive: true });
        writeFileSync(join(profileDir, 'package.json'), JSON.stringify({
          name: 'dsh-profile-heluo-desktop',
          private: true,
          dependencies: {
            '@heluo/forge-enterprise-bundle': 'file:./.heluo-foundation-archives/enterprise.tgz',
          },
          dsh: { profile: { bundles: ['@heluo/forge-enterprise-bundle'] } },
        }, null, 2));
        return { code: 0, lines: ['ok'], warnings: [], result: { ok: true, status: 'installed' } };
      },
    }),
  });

  const outcome = await fx.shell.outcome;
  assert.equal(outcome.started, true);
  await until(() => log.entries.some(([, event]) => event === 'user-plugins.foundation-unverified'),
    'post-restore Foundation verification to report sanitized warning');
  assert.equal(verifyCalls >= 2, true);
  const entry = log.entries.find(([, event]) => event === 'user-plugins.foundation-unverified');
  assert.equal(entry[0], 'warn');
  assert.equal(entry[2].ok, false);
  assert.equal(entry[2].reason, 'WORKSPACE_FOUNDATION_UNVERIFIED');
  assert.equal(JSON.stringify(entry).includes('sensitive internal detail'), false);
});

test('WORKSPACE_FOUNDATION_UNVERIFIED offers secondary resetOption and recovers via #heluo-reset-retry', async (t) => {
  const root = temp(t);
  const markerPath = join(root, 'userData', 'first-run.json');
  const profileDir = join(root, '.dsh', 'profiles', 'heluo-desktop');
  const pkg = employeePackage(join(root, 'assets'), { version: '1.0.0' });
  const digest = identifyEmployeePackage({ candidates: [pkg.directory] }).manifestDigest;
  writeFirstRunMarker(markerPath, { profile: 'heluo-desktop', manifestDigest: digest, dshVersion: '0.3.0-rc.2' });
  mkdirSync(profileDir, { recursive: true });
  writeFileSync(join(profileDir, 'package.json'), JSON.stringify({ dependencies: {} }));

  let verifyCalls = 0;
  let installerCalls = 0;
  const fx = world(t, {
    assets: pkg.directory,
    markerPath,
    profile: 'heluo-desktop',
    profileDir,
    dshVersion: '0.3.0-rc.2',
    verifyWorkspace: async () => {
      verifyCalls += 1;
      if (verifyCalls === 1) {
        const err = new Error('the installed enterprise profile did not pass the pinned Foundation check');
        err.code = 'WORKSPACE_FOUNDATION_UNVERIFIED';
        throw err;
      }
      return { foundation: true };
    },
    loadInstaller: async () => ({
      CAPABILITIES: ['pnpm-from-host'],
      runInit: async () => {
        installerCalls += 1;
        mkdirSync(profileDir, { recursive: true });
        return { code: 0, lines: ['ok'], warnings: [], result: { ok: true, status: 'installed' } };
      },
    }),
  });

  const outcome = await fx.shell.outcome;
  assert.deepEqual(outcome, { started: false, code: 'WORKSPACE_FOUNDATION_UNVERIFIED', retryable: true });
  const page = fx.views[0].webContents;
  assert.equal(page.fileLoads.at(-1).query.action, 'retry-workspace');
  assert.equal(page.fileLoads.at(-1).query.resetOption, '1');

  const loadsBefore = page.fileLoads.length;
  page.own['did-navigate-in-page']({}, `${page.getURL()}#heluo-reset-retry`, true);
  await until(() => installerCalls === 1 && fx.processes.length === 1 && page.fileLoads.length > loadsBefore,
    'secondary reset button to rebuild profile and start workspace');
  assert.equal(readdirSync(dirname(profileDir)).some((name) => name.startsWith('heluo-desktop.bak-')), true);
});
