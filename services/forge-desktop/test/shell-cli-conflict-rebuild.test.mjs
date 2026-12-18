/**
 * Rebuilding or resetting the desktop profile must not deadlock when the shared
 * CLI registry belongs to another installation or a stale DSH_HOME inode
 * (IAM_CLI_TARGET_CONFLICT). The conflicting registry stays untouched while the
 * desktop profile archives, rebuilds and launches.
 */

import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';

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
    const markerPath = join(root, 'userData', 'first-run.json');
    const diagnosticLog = join(root, 'logs', 'first-run.log');
    const registryDir = process.platform === 'darwin'
      ? join(root, 'Library', 'Application Support', 'heluo-forge', 'cli')
      : process.platform === 'win32'
        ? join(root, 'heluo-forge', 'cli')
        : join(env.XDG_DATA_HOME, 'heluo-forge', 'cli');
    mkdirSync(registryDir, { recursive: true });
    const registryPath = join(registryDir, 'desktop.json');
    const foreignRecord = JSON.stringify({
      schema: 2,
      session: 'desktop',
      installId: 'foreign-install-id',
      profileDir: join(root, 'other-dsh', 'profiles', 'heluo-desktop'),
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
