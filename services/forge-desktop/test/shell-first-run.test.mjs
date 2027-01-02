/**
 * The shell's first run and the command-line tool: the employee package
 * checked and installed, the record written only after the profile is, the
 * wait for the enterprise network, the failures that keep the window on the
 * status page with a retry, and the launcher registered quietly and repaired
 * on request. Driven through the Electron stand-in; each case starts a whole
 * shell world and looks at the files, the log and what reached the interface.
 */

import assert from 'node:assert/strict';
import fs, { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { syncBuiltinESMExports } from 'node:module';
import { join, relative, resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

import { verifyInstalledFoundation } from '../../../scripts/init-enterprise-plugin.mjs';
import { identifyEmployeePackage, locateEnterpriseAssetsAsync, readFirstRunMarker, verifyProfileForWorkspace, writeFirstRunMarker } from '../src/first-run.mjs';
import { probeIam } from '../src/iam-probe.mjs';
import { embeddedExec, embeddedToolchainExec } from '../src/process.mjs';
import { guidanceFor } from '../src/shell.mjs';
import { LAUNCH, TARBALL, SECRET, sha256Of, tick, until, temp, employeePackage, webProfile, asInstallerModule, world, assertPermission, toldOf, findTrayItem } from './helpers/fake-electron.mjs';

function workspaceVerifierFixture(t, contract = 'legacy') {
  const home = temp(t);
  const profile = 'heluo-desktop';
  const profileDir = join(home, 'profiles', profile);
  const entry = '@heluo/forge-enterprise-bundle';
  const packageDir = join(profileDir, 'node_modules', ...entry.split('/'));
  const markerPath = join(home, 'state', 'first-run.json');
  const calls = [];
  let o3Disabled = true;
  const initialize = () => {
    mkdirSync(packageDir, { recursive: true });
    writeFileSync(join(packageDir, 'package.json'), JSON.stringify({ name: entry, version: '1.2.3', ...(contract === 'v1' ? {
      forgeEnterprise: { contractVersion: 1, verifiedDsh: '0.2.2-rc.5', verifiedPnpm: '11.28.5' },
    } : {}) }));
    writeFileSync(join(profileDir, 'package.json'), JSON.stringify({ dependencies: { [entry]: 'file:archive.tgz' }, dsh: { profile: { bundles: [entry] } } }));
  };
  const verifyWorkspace = (signal) => verifyProfileForWorkspace({
    profileDir, profile, dsh: process.execPath, env: { DSH_HOME: home }, verifyInstalled: verifyInstalledFoundation,
    exec: async (_bin, args) => {
      calls.push({ signal, args, markerExists: existsSync(markerPath) });
      const rows = [
        '- id: heluo-iam\n  name: "@heluo/forge-core-iam"',
        '- id: heluo-policy\n  name: "@heluo/forge-core-policy"',
        '- id: heluo-credentials-keychain\n  name: "@heluo/forge-core-credentials-keychain"',
        ...['deepseek-account', 'ui-settings-account', 'llm-deepseek-account', 'llm-deepseek', 'llm-pi-ai', 'ui-settings-models', 'credentials']
          .map((id) => `- id: ${id}\n  disabled: ${id !== 'deepseek-account' || o3Disabled}`),
      ];
      return { code: 0, stdout: rows.join('\n'), stderr: '' };
    },
  });
  return { profile, profileDir, markerPath, verifyWorkspace, calls, initialize, enableOfficialAccount: () => { o3Disabled = false; } };
}

test('old installer without a verifier still boots on the shell verifier, checked once before the record and not again for the workspace', async (t) => {
  const fixture = workspaceVerifierFixture(t);
  const fx = world(t, { ...fixture, installer: async () => {
    fixture.initialize();
    fx.pkg.consumeSecret();
    return { code: 0, result: { ok: true, status: 'installed' } };
  } });
  assert.equal((await fx.shell.outcome).started, true);
  // One check after the installer, before the first run is recorded. Nothing changes the
  // profile in between, so the workspace start takes the same answer instead of checking again.
  assert.deepEqual(fixture.calls.map(({ args, markerExists }) => [args, markerExists]), [
    [['--profile', fixture.profile, '--dump-config'], false],
  ]);
  assert.ok(fixture.calls[0].signal instanceof AbortSignal);
  const daily = world(t, { ...fixture, candidates: [], loadInstaller: () => assert.fail('daily verification must not load an employee installer') });
  assert.equal((await daily.shell.outcome).started, true);
  // Every launch checks once: a daily launch has no installer to check after, so its check is the workspace start's.
  assert.equal(fixture.calls.length, 2);
  assert.equal(fixture.calls[1].markerExists, true);
});

test('a real workspace verifier refusal does not write a first-run success marker', async (t) => {
  for (const contract of ['legacy', 'v1']) {
    const fixture = workspaceVerifierFixture(t, contract);
    fixture.enableOfficialAccount();
    const fx = world(t, { ...fixture, installer: async () => {
      fixture.initialize();
      return { code: 0, result: { ok: true, status: 'installed' } };
    } });
    assert.deepEqual(await fx.shell.outcome, { started: false, code: 'WORKSPACE_FOUNDATION_UNVERIFIED', retryable: true });
    assert.equal(existsSync(fixture.markerPath), false);
    assert.equal(fx.processes.length, 0);
    assert.equal(fixture.calls.length, contract === 'legacy' ? 1 : 0, 'legacy checks O3 and v1 without receipt stops before any CLI');
  }
});

test('a loader that hands back a promise (the main.mjs wiring) is awaited before the first run', async (t) => {
  // main.mjs wires `loadInstaller: (path) => import(path)`: the shell must
  // await it, or the first run sees a Promise instead of the installer module
  // and dies with BAD_ARGUMENT (issue #463 follow-up).
  const invoked = [];
  const fx = world(t, {
    loadInstaller: async () => asInstallerModule((input) => {
      invoked.push(input);
      return { code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed' } };
    }),
  });
  const outcome = await fx.shell.outcome;
  assert.equal(outcome.started, true, `the shell must start, not report ${outcome.code}`);
  assert.equal(invoked.length, 1, 'the promised installer must have run exactly once');
  assert.equal(existsSync(fx.markerPath ?? join(fx.root, 'userData', 'first-run.json')), true);
});

test('the first-run log carries the installer timing receipt and ignores an absent or invalid one', async (t) => {
  const root = temp(t);
  const resources = join(root, 'resources');
  mkdirSync(resources, { recursive: true });
  const installTimingPath = join(resources, 'install-timing.json');
  writeFileSync(installTimingPath, JSON.stringify({
    schema: 'heluo-install-timing/1', ok: true, failedStage: 'none', drive: 'D:',
    totalMs: 43210, processCheckMs: 888, processPrompted: false, processPromptMs: 0, oldUninstallMs: 120, oldDirMoved: true,
    carryMs: 40, moveMs: 60, residualMs: 5, archiveMs: 1500, extractMs: 30000, uninstallerMs: 450,
    installFilesMs: 42000, finalizeMs: 80, extractAttempts: 1, extractExitCodes: '0',
  }));
  const diagnosticLog = join(root, 'logs', 'first-run.log');
  const at = new Date('2026-12-17T00:00:00.000Z');
  const fx = world(t, { diagnosticLog, installTimingPath, now: () => at });
  assert.equal((await fx.shell.outcome).started, true);
  const logged = readFileSync(diagnosticLog, 'utf8');
  assert.match(logged, /install\.timing/u);
  assert.match(logged, /install\.timing：ok=true drive=D: totalMs=43210 processCheckMs=888 processPrompted=false processPromptMs=0 oldUninstallMs=120 oldDirMoved=true carryMs=40 moveMs=60 residualMs=5 archiveMs=1500 extractMs=30000 uninstallerMs=450 installFilesMs=42000 finalizeMs=80 extractAttempts=1 extractExitCodes=0 failedStage=none/u);
  assert.equal(existsSync(installTimingPath), false, 'the receipt is consumed once read');
  // The next start finds no receipt: the same installation is never logged twice.
  const again = world(t, { diagnosticLog, installTimingPath, now: () => at });
  assert.equal((await again.shell.outcome).started, true);
  assert.equal(readFileSync(diagnosticLog, 'utf8').split('install.timing：').length - 1, 1, 'one install.timing line per installation');

  // An invalid receipt is ignored and left where it is: no line and the first run still completes.
  writeFileSync(installTimingPath, JSON.stringify({ schema: 'heluo-install-timing/1', ok: true, failedStage: 'none', totalMs: 'bad' }));
  const invalidLog = join(root, 'logs', 'invalid.log');
  const ignored = world(t, { diagnosticLog: invalidLog, installTimingPath, now: () => at });
  assert.equal((await ignored.shell.outcome).started, true);
  assert.equal(existsSync(invalidLog) && readFileSync(invalidLog, 'utf8').includes('install.timing'), false);
  assert.equal(existsSync(installTimingPath), true, 'an ignored receipt is not consumed');
});

test('the first-run log adds the install disk type and antivirus products from the Windows probe beside the timing receipt', async (t) => {
  const root = temp(t);
  const resources = join(root, 'resources');
  mkdirSync(resources, { recursive: true });
  const installTimingPath = join(resources, 'install-timing.json');
  writeFileSync(installTimingPath, JSON.stringify({
    schema: 'heluo-install-timing/1', ok: true, failedStage: 'none', drive: 'D:',
    totalMs: 43210, processCheckMs: 888, oldUninstallMs: 120, oldDirMoved: true, extractMs: 30000, installFilesMs: 42000,
    extractAttempts: 1, extractExitCodes: '0',
  }));
  const diagnosticLog = join(root, 'logs', 'first-run.log');
  const at = new Date('2026-12-17T00:00:00.000Z');
  const probes = [];
  let fx;
  fx = world(t, {
    electron: { platform: 'win32' },
    diagnosticLog,
    installTimingPath,
    now: () => at,
    probeInstallEnvironment: async (input) => {
      probes.push({ ...input, windows: fx.windows.length, processes: fx.processes.length });
      return { disk: 'ssd', antivirus: ['Windows Defender'] };
    },
  });
  assert.equal((await fx.shell.outcome).started, true);
  await until(() => readFileSync(diagnosticLog, 'utf8').includes('install.environment'), 'install.environment logged');
  assert.deepEqual(probes, [{ platform: 'win32', drive: 'D:', windows: 1, processes: 1 }], 'the probe starts after the first run and workspace start, once');
  const logged = readFileSync(diagnosticLog, 'utf8');
  assert.match(logged, /install\.environment：disk=ssd antivirus=Windows Defender probeMs=\d+/u);
});

test('the store the shell\'s probe names reaches the installer that understands it, and only then', async (t) => {
  // An installer in the current form, told the store the probe named.
  const installs = [];
  const fx = world(t, {
    loadInstaller: () => ({ runInit: async (input) => { installs.push(input); return { code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed' } }; }, CAPABILITIES: ['pnpm-from-host', 'reinstall-on-store-mismatch', 'pnpm-store'] }),
    pnpmStore: async () => '/dsh/store/v10',
  });
  assert.equal((await fx.shell.outcome).started, true);
  assert.deepEqual(installs[0].argv, ['--release', join(fx.pkg.directory, 'enterprise-plugin'), '--profile', 'web', '--dsh', '/apps/electron', '--pnpm-from-host', '--reinstall-on-store-mismatch', '--pnpm-store', '/dsh/store/v10', '--json']);
  // A probe that named no store hands nothing over: the installer meets a mismatching store reactively.
  const without = [];
  const quiet = world(t, {
    loadInstaller: () => ({ runInit: async (input) => { without.push(input); return { code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed' } }; }, CAPABILITIES: ['pnpm-from-host', 'reinstall-on-store-mismatch', 'pnpm-store'] }),
    pnpmStore: async () => null,
  });
  assert.equal((await quiet.shell.outcome).started, true);
  assert.equal(without[0].argv.includes('--pnpm-store'), false);
});

test('a first run against an installer older than the shell is refused with the capability verdict', async (t) => {
  const fx = world(t, {
    // An installer that exports nothing but its entry: older than --pnpm-from-host.
    loadInstaller: () => ({ runInit: async () => ({ code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed' } }) }),
  });
  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'INSTALLER_CAPABILITY_MISSING', retryable: true });
  assert.equal(existsSync(join(fx.root, 'userData', 'first-run.json')), false, 'no record without a run');
  const query = { ...fx.windows[0].page.webContents.fileLoads.at(-1).query };
  assert.equal(query.code, 'INSTALLER_CAPABILITY_MISSING');
  assert.equal(query.remedy, guidanceFor('INSTALLER_CAPABILITY_MISSING'));
});

test('the tray retry finishes the setup later and moves the window onto the workspace', async (t) => {
  let unreachable = true;
  let attempts = 0;
  const fx = world(t, {
    installer: async () => {
      attempts += 1;
      return unreachable
        ? { code: 1, lines: [], warnings: [], result: { ok: false, error: { code: 'IAM_DISCOVERY_FAILED', message: 'fetch failed' } } }
        : { code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed' } };
    },
  });
  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'FIRST_RUN_FAILED', retryable: true });
  const [window] = fx.windows;
  // The network comes back; the user picks the tray retry.
  unreachable = false;
  fx.trays[0].menu.find((item) => item.label === '重试企业配置').click();
  await new Promise((resolve) => {
    const timer = setInterval(() => {
      if (window.page.webContents.loads.length > 0 && fx.processes.length === 1) { clearInterval(timer); resolve(); }
    }, 5);
    timer.unref?.();
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(attempts, 2, 'the retry re-ran the idempotent installer');
  assert.equal(window.page.webContents.loads.length, 1, 'the workspace address replaced the status page');
  assert.equal(fx.trays[0].menu.some((item) => item.label === '重试企业配置'), false, 'the retry entry leaves once setup is done');
  assert.equal(existsSync(join(fx.root, 'userData', 'first-run.json')), true);
});

test('a verified desktop install awaiting IAM offers setup retry without claiming a workspace', async (t) => {
  const root = temp(t);
  const markerPath = join(root, 'first-run.json');
  const diagnosticLog = join(root, 'first-run.log');
  const inputs = [];
  let credentialPending = true;
  let verifications = 0;
  const fx = world(t, {
    profile: 'heluo-desktop', markerPath, diagnosticLog,
    locateEnterpriseAssetsAsync: async (request) => {
      verifications += 1;
      return locateEnterpriseAssetsAsync(request);
    },
    loadInstaller: () => ({
      CAPABILITIES: ['pnpm-from-host', 'defer-iam-discovery'],
      FOUNDATION_CONTRACT_VERSION: 1,
      DEFAULT_HOST_VERSION: '0.2.2-rc.5',
      async runInit(input) {
        inputs.push(input);
        return { code: 0, lines: [], warnings: [], result: {
          ok: true, profile: 'heluo-desktop', status: inputs.length === 1 ? 'installed' : 'already-installed',
          artifact: { identity: 'confirmed' }, verified: { foundation: true, dumpConfig: true, profileAligned: true },
          forgeEnterprise: { contractVersion: 1, verifiedDsh: '0.2.2-rc.5' },
          ...(credentialPending ? { clientSecret: 'pending-discovery', iamDiscovery: {
            code: 'IAM_DISCOVERY_FAILED', reason: 'init: 读取 IAM Discovery 失败（UND_ERR_SOCKET）：https://iam.corp.example/.well-known/openid-configuration',
            next: '连接企业网络后重试。',
          } } : { clientSecret: 'provisioned' }),
        } };
      },
    }),
  });
  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'IAM_DISCOVERY_PENDING', retryable: true });
  assert.equal(verifications, 1, 'the boot verifies the package once');
  assert.equal(inputs[0].deferIamDiscovery, true);
  const page = fx.windows[0].page.webContents;
  assert.equal(page.fileLoads.at(-1).query.state, 'waiting-iam');
  assert.equal(page.fileLoads.at(-1).query.diagnose, '1');
  assert.equal(fx.processes.length, 0);
  assert.equal(existsSync(markerPath), false);
  assert.match(readFileSync(diagnosticLog, 'utf8'), /企业配置初始化：等待 IAM/u);
  assert.doesNotMatch(readFileSync(diagnosticLog, 'utf8'), /企业配置初始化：失败/u);

  const retry = () => fx.trays[0].menu.find((item) => item.label === '重试企业配置').click();
  retry();
  await until(() => page.fileLoads.at(-1).query.state === 'waiting-iam', 'the retried setup to wait for IAM again');
  assert.equal(verifications, 2, 'a retry verifies the package again instead of trusting the boot answer');
  assert.equal(fx.processes.length, 0);
  assert.equal(existsSync(markerPath), false);
  credentialPending = false;
  retry();
  await until(() => fx.processes.length === 1 && existsSync(markerPath), 'the retried setup to finish');
  assert.equal(verifications, 3);
  assert.equal(inputs.length, 3);
  assert.equal(fx.processes.length, 1);
  assert.equal(existsSync(markerPath), true);
  assert.equal(page.loads.length, 1);
});

test('a deferred upgrade invalidates the old first-run marker before changing packages', async (t) => {
  const markerPath = join(temp(t), 'first-run.json');
  const profile = 'heluo-desktop';
  const old = world(t, { profile, markerPath });
  assert.equal((await old.shell.outcome).started, true);
  const newer = world(t, {
    profile, markerPath, version: '1.2.4',
    loadInstaller: () => ({
      CAPABILITIES: ['pnpm-from-host', 'defer-iam-discovery'],
      FOUNDATION_CONTRACT_VERSION: 1,
      DEFAULT_HOST_VERSION: '0.2.2-rc.5',
      async runInit() {
        assert.equal(existsSync(markerPath), false, 'an interrupted replacement cannot reuse the old completion marker');
        return { code: 0, result: {
          ok: true, profile, status: 'installed', clientSecret: 'pending-discovery',
          iamDiscovery: { code: 'IAM_DISCOVERY_FAILED' },
          artifact: { identity: 'confirmed' }, verified: { foundation: true, dumpConfig: true, profileAligned: true },
          forgeEnterprise: { contractVersion: 1, verifiedDsh: '0.2.2-rc.5' },
        } };
      },
    }),
  });
  assert.deepEqual(await newer.shell.outcome, { started: false, code: 'IAM_DISCOVERY_PENDING', retryable: true });
  const restored = world(t, { profile, markerPath, assets: old.pkg.directory });
  assert.equal((await restored.shell.outcome).started, true);
  assert.equal(restored.installs.length, 1, 'the old delivery must reconcile the installed profile again');
});

test('a desktop without a tray can finish setup in the original window after delivery files arrive', async (t) => {
  const assets = join(temp(t), 'adjacent-package');
  const fx = world(t, { candidates: [assets], electron: { tray: false } });
  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'ASSETS_NOT_FOUND', retryable: true });
  const [window] = fx.windows;
  const page = window.page.webContents;
  const { path, query } = page.fileLoads.at(-1);
  assert.equal(query.action, 'retry-setup');
  assert.equal(query.tray, '0');
  employeePackage(assets);
  const url = pathToFileURL(path);
  url.search = new URLSearchParams(query).toString();
  url.hash = '#heluo-retry';
  page.own['did-navigate-in-page']({}, url.href, true);
  await until(() => page.loads.length === 1, 'the retried setup to reach the workspace');
  assert.deepEqual(fx.windows, [window]);
  assert.deepEqual(page.loads, [LAUNCH]);
  assert.equal(fx.installs.length, 1);
  assert.deepEqual(fx.messages, []);
});

test('a package whose first run is done is not installed again; a changed one is', async (t) => {
  const first = world(t);
  assert.equal((await first.shell.outcome).started, true);
  assert.equal(first.installs.length, 1);
  // The installer consumed the secret file, so the package is no longer whole.
  assert.equal(existsSync(join(first.pkg.directory, SECRET)), false);

  const second = world(t, { assets: first.pkg.directory, markerPath: join(first.root, 'userData', 'first-run.json') });
  assert.equal((await second.shell.outcome).started, true);
  assert.equal(second.installs.length, 0, 'a done first run is not repeated');
  assert.equal(second.messages.length, 0);
  assert.equal(second.processes.length, 1);

  const third = world(t, { version: '1.2.4', markerPath: join(first.root, 'userData', 'first-run.json') });
  assert.equal((await third.shell.outcome).started, true);
  assert.equal(third.installs.length, 1, 'another package is installed');
});

test('an initialized workspace verifies the package once for presentation and transport policy', async (t) => {
  const first = world(t, { iamDisplayName: '示例认证平台' });
  assert.equal((await first.shell.outcome).started, true);
  const tarball = join(first.pkg.directory, TARBALL);
  const originalStream = fs.createReadStream;
  let tarballStreams = 0;
  const stream = t.mock.method(fs, 'createReadStream', (file, ...args) => {
    if (file === tarball) tarballStreams++;
    return originalStream(file, ...args);
  });
  syncBuiltinESMExports();

  try {
    const restored = world(t, { assets: first.pkg.directory, markerPath: join(first.root, 'userData', 'first-run.json') });
    assert.equal((await restored.shell.outcome).started, true);
    assert.equal(restored.installs.length, 0);
    assert.equal(tarballStreams, 1, 'the declared archive is hashed once per boot, shared by every reader');
  } finally {
    stream.mock.restore();
    syncBuiltinESMExports();
  }
});

test('reinstalling the same desktop delivery removes its consumed plaintext without replaying provisioning', async (t) => {
  const root = temp(t);
  const pkg = employeePackage(join(root, 'assets'));
  const markerPath = join(root, 'first-run.json');
  const secretPath = join(pkg.directory, SECRET);
  const original = readFileSync(secretPath);
  const profileDir = join(root, 'profiles', 'heluo-desktop');
  mkdirSync(profileDir, { recursive: true });
  let credentialPresent = false;
  let credentialStoreUsesDefaults = true;
  const scopeDigest = 'a'.repeat(64);
  const options = {
    assets: pkg.directory, markerPath, profile: 'heluo-desktop', profileDir,
    verifyWorkspace: async () => ({ foundation: true, credentialStoreUsesDefaults }),
    scriptExec: async (args, input) => {
      assert.deepEqual(args.slice(1), ['--verify-delivery-client-secret', 'fixture-secret', scopeDigest]);
      return { code: credentialPresent && input.env?.HELUO_FORGE_STORE_DIRECTORY === ''
        && input.env?.HELUO_FORGE_KEYCHAIN_SERVICE === 'heluo-forge'
        && input.env?.HELUO_FORGE_KEYCHAIN_ACCOUNT_PREFIX === 'iam' ? 0 : 4 };
    },
  };
  const first = world(t, { ...options, installer: async () => {
    pkg.consumeSecret();
    return { code: 0, result: { ok: true, status: 'installed', clientSecret: 'provisioned', clientSecretScopeDigest: scopeDigest } };
  } });
  assert.equal((await first.shell.outcome).started, true);
  const proof = readFirstRunMarker(markerPath);

  writeFileSync(secretPath, original);
  const noCredential = world(t, { ...options, loadInstaller: () => assert.fail('no implicit provisioning') });
  assert.equal((await noCredential.shell.outcome).started, true);
  assert.deepEqual(readFileSync(secretPath), original, 'retain the delivered key while the stored binding is unknown');

  credentialPresent = true;
  credentialStoreUsesDefaults = false;
  const custom = world(t, { ...options, scriptExec: () => assert.fail('do not check the user default for a custom Host store') });
  assert.equal((await custom.shell.outcome).started, true);
  assert.deepEqual(readFileSync(secretPath), original);

  credentialStoreUsesDefaults = true;
  const reinstalled = world(t, { ...options, loadInstaller: () => assert.fail('no provisioning replay') });
  assert.equal((await reinstalled.shell.outcome).started, true);
  assert.equal(existsSync(secretPath), false);
  assert.deepEqual(readFirstRunMarker(markerPath), proof);

  writeFirstRunMarker(markerPath, { manifestDigest: proof.manifestDigest, profile: proof.profile });
  writeFileSync(secretPath, original);
  const legacy = world(t, { ...options, loadInstaller: () => assert.fail('no provisioning replay for a legacy marker') });
  assert.equal((await legacy.shell.outcome).started, true);
  assert.deepEqual(readFileSync(secretPath), original, 'no deletion without consumption evidence');
});

test('desktop CLI with a manual path stays quiet until the user requests and copies a command', async (t) => {
  const root = temp(t);
  const pkg = employeePackage(join(root, 'assets'), { cli: true });
  const profileDir = join(root, 'profiles', 'heluo-desktop');
  mkdirSync(profileDir, { recursive: true });
  const paths = [
    ['darwin', "/fixture/mac/team's bin/heluo-forge", "'/fixture/mac/team'\\''s bin/heluo-forge' --version", '终端'],
    ['linux', "/fixture/linux/team's bin/heluo-forge", "'/fixture/linux/team'\\''s bin/heluo-forge' --version", '终端'],
    ['win32', "C:\\Program Files\\team's 小原’s bin\\heluo-forge.cmd", "& 'C:\\Program Files\\team''s 小原’’s bin\\heluo-forge.cmd' --version", 'PowerShell'],
  ];
  for (const [platform, commandPath, command, terminal] of paths) {
    const cli = { status: 'path-manual', session: 'desktop', commandPath };
    const fx = world(t, {
      electron: { platform },
      assets: pkg.directory,
      profile: 'heluo-desktop',
      profileDir,
      cliNode: join(root, 'app', 'resources', 'node'),
      loadInstaller: async () => ({
        CAPABILITIES: ['pnpm-from-host', 'iam-cli-registration'],
        runInit: async () => ({ code: 0, result: { ok: true, status: 'installed', cli } }),
        repairCli: async () => cli,
      }),
    });

    assert.equal((await fx.shell.outcome).started, true);
    assert.deepEqual(fx.messages, []);
    assert.deepEqual(fx.copies, []);
    const action = fx.trays[0].menu.find(({ label }) => label === '修复命令行（需手动）');
    assert.equal(action?.enabled, true);
    fx.answerNext(1, 0);
    action.click();
    await until(() => fx.messages.length === 1, 'the manual CLI command dialog');
    assert.deepEqual(fx.copies, [], 'closing the dialog leaves the clipboard alone');
    assert.deepEqual(fx.messages[0].buttons, ['复制命令', '关闭']);
    assert.equal(fx.messages[0].detail, '请点「复制命令」，再打开' + terminal + '粘贴运行。');
    assert.equal(fx.messages[0].detail.includes(commandPath), false);

    action.click();
    await until(() => fx.copies.length === 1, 'the copied manual CLI command');
    assert.deepEqual(fx.copies, [command]);
  }
});

test('a busy registration lock is put on record with its owner for the administrator', async (t) => {
  const root = temp(t);
  const pkg = employeePackage(join(root, 'assets'), { cli: true });
  const markerPath = join(root, 'first-run.json');
  const profileDir = join(root, 'profiles', 'heluo-desktop');
  const diagnosticLog = join(root, 'first-run.log');
  mkdirSync(profileDir, { recursive: true });
  // The registration helper describes a busy lock by number and time, never by path.
  const note = '命令行登记锁 .desktop.lock（held，属主进程 4242，启动于 2026-12-10T02:30:00.000Z，锁创建于 2026-12-10T02:47:28.000Z）';
  const installer = {
    CAPABILITIES: ['pnpm-from-host', 'iam-cli-registration'],
    runInit: async () => {
      pkg.consumeSecret();
      return { code: 0, result: { ok: true, status: 'installed', cli: { status: 'deferred' } } };
    },
    repairCli: async () => {
      throw Object.assign(new Error('IAM_CLI_REGISTRATION_BUSY'), {
        code: 'IAM_CLI_REGISTRATION_BUSY',
        details: { lock: '.desktop.lock', state: 'held', pid: 4242, note },
      });
    },
  };
  const fx = world(t, {
    assets: pkg.directory, markerPath, diagnosticLog, profile: 'heluo-desktop', profileDir,
    cliNode: join(root, 'app', 'resources', 'node'), loadInstaller: async () => installer,
  });
  assert.equal((await fx.shell.outcome).started, true);
  const diagnostic = readFileSync(diagnosticLog, 'utf8');
  assert.match(diagnostic, /命令行工具未启用 \(IAM_CLI_REGISTRATION_BUSY\)/u);
  assert.ok(diagnostic.includes(note), 'the lock and its owner are on record');
  assert.equal(fx.messages.length, 0, 'a busy lock during startup stays quiet');
  assert.ok(fx.trays[0].menu.some(({ label }) => label === '修复命令行（不可用）'));
});

test('desktop CLI failures stay quiet during startup and manual repair still reports its result', async (t) => {
  const root = temp(t);
  const pkg = employeePackage(join(root, 'assets'), { cli: true });
  const markerPath = join(root, 'first-run.json');
  const profileDir = join(root, 'profiles', 'heluo-desktop');
  const cliNode = join(root, 'app', 'resources', 'node');
  const cli = { assetsRoot: pkg.directory, node: cliNode, session: 'desktop' };
  const diagnosticLog = join(root, 'first-run.log');
  mkdirSync(profileDir, { recursive: true });
  const options = { assets: pkg.directory, markerPath, diagnosticLog, profile: 'heluo-desktop', profileDir, cliNode };
  const calls = [];
  let failRepair = false;
  const installer = {
    CAPABILITIES: ['pnpm-from-host', 'iam-cli-registration'],
    runInit: async (input) => {
      calls.push({ action: 'install', input });
      pkg.consumeSecret();
      return { code: 0, result: { ok: true, status: 'installed', cli: { status: 'unavailable', code: 'IAM_CLI_TARGET_UNAVAILABLE' } } };
    },
    repairCli: async (input) => {
      calls.push({ action: 'repair', input });
      if (failRepair) throw Object.assign(new Error('do not echo the underlying value'), { code: 'IAM_CLI_TARGET_UNAVAILABLE' });
      return { status: 'registered', session: 'desktop', commandPath: join(root, 'bin', 'heluo-forge') };
    },
  };
  const first = world(t, { ...options, loadInstaller: async () => installer });
  assert.equal((await first.shell.outcome).started, true);
  assert.deepEqual(calls.map(({ action }) => action), ['install']);
  assert.deepEqual(calls[0].input.cli, cli);
  assert.equal(calls[0].input.desktopArchiveDigest, sha256Of(readFileSync(join(pkg.directory, 'employee-manifest.json'))));
  assert.equal(readFirstRunMarker(markerPath).profile, 'heluo-desktop');
  assert.equal(existsSync(join(pkg.directory, SECRET)), false);

  failRepair = true;
  const relativeHome = relative(process.cwd(), root);
  const repairEnv = { PATH: '/usr/bin', DSH_HOME: relativeHome };
  const second = world(t, {
    ...options,
    resolveEnv: async () => repairEnv,
    resolveProfileDir: (env) => join(env.DSH_HOME, 'profiles', 'heluo-desktop'),
    loadInstaller: async () => installer,
  });
  assert.equal((await second.shell.outcome).started, true);
  assert.deepEqual(calls.map(({ action }) => action), ['install', 'repair']);
  assert.deepEqual(calls[1].input, { ...cli, profileDir, env: repairEnv, expectedTarballSha256: sha256Of('tarball bytes') });
  assert.deepEqual({ firstLaunch: first.messages.length, nextLaunch: second.messages.length }, { firstLaunch: 0, nextLaunch: 0 });
  const diagnostic = readFileSync(diagnosticLog, 'utf8');
  assert.match(diagnostic, /IAM_CLI_TARGET_UNAVAILABLE/);
  assert.doesNotMatch(diagnostic, /do not echo the underlying value/);
  const action = second.trays[0].menu.find(({ label }) => label === '修复命令行（不可用）');
  assert.equal(action?.enabled, true);
  action.click();
  await until(() => second.messages.length === 1, 'the failed repair result');
  assert.equal(second.messages.length, 1);
  assert.equal(second.messages[0].message, '这次没能修好命令行工具');
  assert.match(second.messages[0].detail, /小原 Work 可以照常使用/);
  assert.doesNotMatch(second.messages[0].detail, /IAM_CLI_TARGET_UNAVAILABLE/);

  failRepair = false;
  second.trays[0].menu.find(({ label }) => label === action.label).click();
  await until(() => second.messages.length === 2, 'the successful repair result');
  assert.equal(second.messages.length, 2);
  assert.deepEqual(calls.map(({ action }) => action), ['install', 'repair', 'repair', 'repair']);
  assert.equal(second.messages[1].message, '命令行工具可以用了');
  assert.match(second.messages[1].detail, /heluo-forge --version/);
  assert.ok(findTrayItem(second, '修复命令行工具'));
  assert.equal(second.processes.length, 1);

  writeFileSync(join(pkg.directory, 'installer', 'cli-registration.mjs'), 'tampered helper');
  const tampered = world(t, { ...options, loadInstaller: async () => assert.fail('tampered installer assets must not be loaded') });
  assert.equal((await tampered.shell.outcome).started, true);
  assert.equal(tampered.messages.length, 0);
  assert.match(readFileSync(diagnosticLog, 'utf8'), /ASSETS_INVALID/);
  assert.equal(calls.length, 4);
});

test('a manual command-line repair verifies the package again', async (t) => {
  const root = temp(t);
  const pkg = employeePackage(join(root, 'assets'), { cli: true });
  const profileDir = join(root, 'profiles', 'heluo-desktop');
  mkdirSync(profileDir, { recursive: true });
  const cli = { status: 'registered', session: 'desktop', commandPath: join(root, 'bin', 'heluo-forge') };
  let verifications = 0;
  const fx = world(t, {
    assets: pkg.directory, profile: 'heluo-desktop', profileDir, cliNode: join(root, 'resources', 'node'),
    locateEnterpriseAssetsAsync: async (request) => {
      verifications += 1;
      return locateEnterpriseAssetsAsync(request);
    },
    loadInstaller: async () => ({
      CAPABILITIES: ['pnpm-from-host', 'iam-cli-registration'],
      runInit: async () => {
        pkg.consumeSecret();
        return { code: 0, result: { ok: true, status: 'installed', cli: { status: 'deferred' } } };
      },
      repairCli: async () => cli,
    }),
  });
  assert.equal((await fx.shell.outcome).started, true);
  assert.equal(verifications, 1, 'the first run verifies the package once');
  const action = findTrayItem(fx, ({ label }) => label?.startsWith('修复命令行'));
  action.click();
  await until(() => verifications === 2, 'the manual repair to verify the package again');
  assert.equal(verifications, 2);
  assert.deepEqual(fx.messages, [], 'a successful manual repair needs no dialog');
});

test('a desktop without a tray can repair and copy the CLI command from Help without a startup dialog', async (t) => {
  const root = temp(t);
  const pkg = employeePackage(join(root, 'assets'), { cli: true });
  const profileDir = join(root, 'profiles', 'heluo-desktop');
  mkdirSync(profileDir, { recursive: true });
  const cli = { status: 'registered', session: 'desktop', commandPath: join(root, 'tools', 'heluo-forge') };
  const fx = world(t, {
    electron: { tray: false },
    assets: pkg.directory,
    profile: 'heluo-desktop',
    profileDir,
    cliNode: join(root, 'resources', 'node'),
    loginPathVerified: () => false,
    loadInstaller: async () => ({
      CAPABILITIES: ['pnpm-from-host', 'iam-cli-registration'],
      // An older bundled installer may return registered despite the failed login probe.
      runInit: async (input) => {
        assert.equal(input.cli.loginPathVerified, false);
        return { code: 0, result: { ok: true, status: 'installed', cli } };
      },
      repairCli: async (input) => {
        assert.equal(input.loginPathVerified, false);
        return cli;
      },
    }),
  });
  assert.equal((await fx.shell.outcome).started, true);
  assert.deepEqual(fx.messages, []);
  assert.deepEqual(fx.trays, []);
  const help = fx.windows[0].menu?.find(({ label }) => label === '帮助');
  const repair = help?.submenu.find(({ label }) => label === '修复命令行（需手动）');
  assert.equal(repair?.enabled, true);
  fx.answerNext(0);
  repair.click();
  await until(() => fx.copies.length === 1, 'the copied CLI repair command');
  assert.deepEqual(fx.copies, ["'" + cli.commandPath + "' --version"]);
});

test('the verified login PATH reaches only an installer that advertises the field', async (t) => {
  const loginPath = '/opt/homebrew/bin:/usr/local/bin';
  for (const advertised of [true, false]) await t.test(advertised ? 'advertised' : 'not advertised', async (t) => {
    const root = temp(t);
    const pkg = employeePackage(join(root, 'assets'), { cli: true });
    const profileDir = join(root, 'profiles', 'heluo-desktop');
    mkdirSync(profileDir, { recursive: true });
    const cli = { status: 'registered', session: 'desktop', commandPath: join(root, 'tools', 'heluo-forge') };
    const seen = [];
    const fx = world(t, {
      assets: pkg.directory,
      profile: 'heluo-desktop',
      profileDir,
      cliNode: join(root, 'resources', 'node'),
      loginPathVerified: () => true,
      loginPath: () => loginPath,
      loadInstaller: async () => ({
        CAPABILITIES: ['pnpm-from-host', 'iam-cli-registration', ...(advertised ? ['login-path'] : [])],
        runInit: async (input) => {
          seen.push(input.cli);
          return { code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed', cli } };
        },
      }),
    });
    assert.equal((await fx.shell.outcome).started, true);
    assert.equal(seen.length, 1);
    assert.equal(seen[0].loginPath, advertised ? loginPath : undefined);
  });
});

test('a failed first run keeps the window on the status page with a tray retry, and no dialog', async (t) => {
  const fx = world(t, {
    installer: async () => ({ code: 1, lines: [], warnings: [], result: { ok: false, error: { code: 'IAM_CLIENT_SECRET_PROVISION_FAILED', message: 'init: 调用 dsh 失败（/a/host/path）' } } }),
  });
  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'FIRST_RUN_FAILED', retryable: true });
  assert.equal(fx.processes.length, 0);
  assert.equal(fx.windows.length, 1, 'the interface exists from the first moment');
  const [window] = fx.windows;
  assert.equal(window.page.webContents.loads.length, 0, 'no workspace address without a completed setup');
  assert.ok(window.page.webContents.fileLoads.length >= 2, 'initializing, then the failure state');
  assert.equal(window.page.webContents.fileLoads[0].query.state, 'initializing');
  const contents = window.page.webContents;
  const session = fx.session.defaultSession;
  const permission = 'clipboard-sanitized-write';
  const mainFrame = { requestingUrl: contents.getURL(), isMainFrame: true };
  assertPermission(session, contents, permission, mainFrame, true, 'shell status page with query');
  assertPermission(session, contents, permission, { ...mainFrame, requestingUrl: pathToFileURL(resolve('/brand/update.html')).href }, false, 'different local file');
  assertPermission(session, contents, permission, { ...mainFrame, requestingUrl: LAUNCH }, false, 'workbench while on status');
  assertPermission(session, contents, 'clipboard-read', mainFrame, false, 'read from status page');
  // The page names the installer's code and repeats its reason: one text for every cause said nothing about which one stopped the run.
  assert.deepEqual({ ...window.page.webContents.fileLoads.at(-1).query }, {
    platform: 'linux',
    state: 'failed',
    code: 'FIRST_RUN_FAILED',
    action: 'retry-setup',
    installer: 'IAM_CLIENT_SECRET_PROVISION_FAILED',
    reason: 'init: 调用 dsh 失败（/a/host/path）',
    remedy: guidanceFor('FIRST_RUN_FAILED'),
  });
  assert.equal(fx.messages.length, 0, 'no modal dialog for a retryable state');
  assert.equal(fx.log.includes('quit'), false, 'the app stays alive for the retry');
  assert.ok(fx.trays[0].menu.some((item) => item.label === '重试企业配置'));
  assert.equal(existsSync(join(fx.root, 'userData', 'first-run.json')), false, 'no record without success');
});

/** An installer that stopped with a verdict of its own: code, reason, remedy, and what it printed. */
const stoppedInstaller = async () => ({
  code: 1,
  lines: ['企业插件初始化', 'profile：web', '命令：dsh plugin --profile web add /packages/enterprise.tgz'],
  warnings: ['warn: 一条警告'],
  result: {
    ok: false,
    error: { code: 'IAM_DISCOVERY_FAILED', message: 'init: 读取 IAM Discovery 失败（fetch failed）：https://idp.corp.example/x', next: '确认这台机器能访问企业 IAM 后重试；密钥文件仍保留。' },
  },
});

test('a failed first run is written to the log whole: the installer\'s code, reason, remedy, output and warnings', async (t) => {
  const root = temp(t);
  const log = join(root, 'userData', 'logs', 'first-run.log');
  const at = new Date('2026-11-25T12:00:00.000Z');
  const fx = world(t, { installer: stoppedInstaller, diagnosticLog: log, now: () => at });
  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'FIRST_RUN_FAILED', retryable: true });
  const entry = readFileSync(log, 'utf8');
  assert.match(entry, /^=== 2026-11-25T12:00:00\.000Z 企业配置初始化：失败 ===$/mu);
  assert.match(entry, /^错误码：FIRST_RUN_FAILED（安装器 IAM_DISCOVERY_FAILED）$/mu);
  assert.match(entry, /^原因：init: 读取 IAM Discovery 失败（fetch failed）：https:\/\/idp\.corp\.example\/x$/mu);
  assert.match(entry, /^处理：确认这台机器能访问企业 IAM 后重试；密钥文件仍保留。$/mu);
  // The whole account, in the order it was printed: the page shows a bounded line, the log does not cut.
  assert.match(entry, /^回显：\n  企业插件初始化\n  profile：web\n  命令：dsh plugin --profile web add \/packages\/enterprise\.tgz$/mu);
  assert.match(entry, /^警告：\n  warn: 一条警告$/mu);
  // The installer's remedy is shown in its own words, and the page names the log.
  const query = { ...fx.windows[0].page.webContents.fileLoads.at(-1).query };
  assert.equal(query.installer, 'IAM_DISCOVERY_FAILED');
  assert.equal(query.remedy, '确认这台机器能访问企业 IAM 后重试；密钥文件仍保留。');
  assert.equal(query.log, log);
});

test('a completed first run is written to the log with the installer\'s conclusion', async (t) => {
  const root = temp(t);
  const log = join(root, 'logs', 'first-run.log');
  const at = new Date('2026-11-25T12:30:00.000Z');
  const fx = world(t, {
    diagnosticLog: log,
    now: () => at,
    installer: async () => ({ code: 0, lines: ['状态：已安装同版本 1.2.3-corp.1，本次不写入', '核验：L1 退出码 0'], warnings: [], result: { ok: true, status: 'already-installed' } }),
  });
  assert.equal((await fx.shell.outcome).started, true);
  const entry = readFileSync(log, 'utf8');
  assert.match(entry, /^=== 2026-11-25T12:30:00\.000Z 企业配置初始化：完成 ===\n安装器结论：already-installed（退出码 0）\n壳侧耗时（毫秒）：assets=\d+ prepare=\d+ installer=\d+ finish=\d+\n回显：\n  状态：已安装同版本 1\.2\.3-corp\.1，本次不写入\n  核验：L1 退出码 0$/mu);
  // A workspace that started shows no failure, so the page never carries the log's path.
  assert.equal(fx.windows[0].page.webContents.fileLoads.some((load) => load.query.log !== undefined), false);
});

test('a retry appends to the same log; a log that cannot be written is not a failure of the application', async (t) => {
  const root = temp(t);
  const log = join(root, 'logs', 'first-run.log');
  let attempts = 0;
  const fx = world(t, {
    diagnosticLog: log,
    // Stops twice with different causes, then completes.
    installer: async () => {
      attempts += 1;
      if (attempts === 1) return stoppedInstaller();
      if (attempts === 2) {
        return { code: 1, lines: [], warnings: [], result: { ok: false, error: { code: 'PNPM_REQUIRED', message: 'init: 找不到 pnpm', next: '先安装 Node.js LTS。' } } };
      }
      return { code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed' } };
    },
  });
  assert.equal((await fx.shell.outcome).retryable, true);
  const [window] = fx.windows;
  // Resolves once the interface shows what the latest attempt came to.
  const settled = (done) => new Promise((resolve, reject) => {
    const deadline = setTimeout(() => { clearInterval(timer); reject(new Error('the retry never settled')); }, 5_000);
    const timer = setInterval(() => {
      if (!done()) return;
      clearInterval(timer);
      clearTimeout(deadline);
      resolve();
    }, 5);
    timer.unref?.();
    deadline.unref?.();
  });
  fx.trays[0].menu.find((item) => item.label === '重试企业配置').click();
  await settled(() => window.page.webContents.fileLoads.at(-1)?.query.installer === 'PNPM_REQUIRED');
  fx.trays[0].menu.find((item) => item.label === '重试企业配置').click();
  await settled(() => window.page.webContents.loads.length === 1 && fx.processes.length === 1);
  await new Promise((resolve) => setImmediate(resolve));
  const entries = readFileSync(log, 'utf8').split('\n=== ').filter(Boolean);
  assert.equal(entries.length, 3, 'one entry per attempt, the failed ones and the completed one');
  assert.match(entries[0], /企业配置初始化：失败/);
  assert.match(entries[1], /^\d{4}-\d{2}-\d{2}T[^\n]*\n错误码：FIRST_RUN_FAILED（安装器 PNPM_REQUIRED）\n原因：init: 找不到 pnpm\n处理：先安装 Node\.js LTS。$/mu);
  assert.match(entries[2], /企业配置初始化：完成/);

  // A path that cannot be created (a file sits where the directory would be): the shell carries on regardless.
  const blocked = join(root, 'not-a-directory');
  writeFileSync(blocked, 'occupied');
  const silent = world(t, { installer: stoppedInstaller, diagnosticLog: join(blocked, 'logs', 'first-run.log') });
  assert.deepEqual(await silent.shell.outcome, { started: false, code: 'FIRST_RUN_FAILED', retryable: true });
  assert.equal(silent.windows[0].page.webContents.fileLoads.at(-1).query.reason, 'init: 读取 IAM Discovery 失败（fetch failed）：https://idp.corp.example/x');
});

test('a refused employee package and a failure that ends the application are written to the log too', async (t) => {
  const root = temp(t);
  const log = join(root, 'logs', 'first-run.log');
  const probe = t.mock.fn(async () => {});
  const tampered = world(t, { diagnosticLog: log, probeIam: probe });
  writeFileSync(join(tampered.pkg.directory, 'enterprise-plugin/client-secret.json'), JSON.stringify({
    discoveryUrl: 'https://idp.corp.example/.well-known/openid-configuration',
  }));
  writeFileSync(join(tampered.pkg.directory, TARBALL), 'changed');
  assert.deepEqual(await tampered.shell.outcome, { started: false, code: 'ASSETS_INVALID', retryable: true });
  // No installer ran: the entry is the shell's own account, with what was wrong in the package.
  const refused = readFileSync(log, 'utf8');
  assert.match(refused, /^=== [^\n]+ 企业配置初始化：失败 ===\n错误码：ASSETS_INVALID\n说明：the employee package is not intact\n问题：\n  .+does not match its digest$/mu);
  assert.equal(refused.includes('安装器'), false);
  // The page has no installer verdict to show: the shell's guidance for the code stands in.
  const page = tampered.windows[0].page.webContents;
  const { path, query } = page.fileLoads.at(-1);
  assert.deepEqual({ ...query }, { platform: 'linux', state: 'failed', code: 'ASSETS_INVALID', action: 'retry-setup', remedy: guidanceFor('ASSETS_INVALID'), log });
  const statusUrl = pathToFileURL(resolve(path));
  statusUrl.search = new URLSearchParams(query).toString();
  statusUrl.hash = '#heluo-diagnose';
  page.own['did-navigate-in-page']({}, statusUrl.href, true);
  assert.equal(probe.mock.callCount(), 0);

  const fatal = world(t, { diagnosticLog: join(root, 'fatal.log'), preflight: () => { throw Object.assign(new Error('the embedded runtime entry is missing'), { code: 'EMBEDDED_RUNTIME_MISSING' }); } });
  assert.deepEqual(await fatal.shell.outcome, { started: false, code: 'EMBEDDED_RUNTIME_MISSING' });
  assert.match(readFileSync(join(root, 'fatal.log'), 'utf8'), /^=== [^\n]+ 应用未能启动 ===\n错误码：EMBEDDED_RUNTIME_MISSING\n说明：the embedded runtime entry is missing\n$/u);
});

test('without a package, with a broken one, or with a forbidden bind address, nothing starts', async (t) => {
  const tampered = world(t);
  writeFileSync(join(tampered.pkg.directory, TARBALL), 'changed');
  assert.deepEqual(await tampered.shell.outcome, { started: false, code: 'ASSETS_INVALID', retryable: true });
  assert.equal(tampered.processes.length, 0);
  assert.equal(tampered.messages.length, 0, 'a retryable state is shown in the window, not a dialog');
  // No installer ran, so the shell's guidance for the code is what the page says to do.
  assert.deepEqual({ ...tampered.windows[0].page.webContents.fileLoads.at(-1).query }, { platform: 'linux', state: 'failed', code: 'ASSETS_INVALID', action: 'retry-setup', remedy: guidanceFor('ASSETS_INVALID') });

  const none = world(t, { candidates: [join(temp(t), 'absent')] });
  assert.deepEqual(await none.shell.outcome, { started: false, code: 'ASSETS_NOT_FOUND', retryable: true });
  assert.equal(none.installs.length, 0);
  assert.ok(none.windows[0].page.webContents.fileLoads.at(-1).query.code === 'ASSETS_NOT_FOUND');

  const elsewhere = world(t, { bindHost: '0.0.0.0' });
  assert.deepEqual(await elsewhere.shell.outcome, { started: false, code: 'BIND_HOST_REJECTED' });
  assert.equal(elsewhere.installs.length, 0);
});

test('a broken package that comes first is reported; the shell does not quietly take another', async (t) => {
  const intact = employeePackage(join(temp(t), 'intact'));
  const broken = employeePackage(join(temp(t), 'broken'));
  writeFileSync(join(broken.directory, TARBALL), 'changed');
  const fx = world(t, { candidates: [broken.directory, intact.directory] });
  // Taking the intact one would leave the record of the first run pointing at
  // a package other than the first, and the next start would not agree with it.
  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'ASSETS_INVALID', retryable: true });
  assert.equal(fx.installs.length, 0);
  assert.equal(fx.processes.length, 0);
  assert.equal(existsSync(join(fx.root, 'userData', 'first-run.json')), false);
});

test('a lost record of the first run costs one more installer run, not a start that never succeeds', async (t) => {
  const markerPath = join(temp(t), 'userData', 'first-run.json');
  const pkg = employeePackage(join(temp(t), 'assets'));
  const first = world(t, { assets: pkg.directory, candidates: [pkg.directory], markerPath });
  assert.equal((await first.shell.outcome).started, true);
  assert.equal(first.installs.length, 1);
  pkg.consumeSecret();
  // The record did not survive (a crash between the installer and the record);
  // the package is already consumed.
  rmSync(markerPath);
  const again = world(t, { assets: pkg.directory, candidates: [pkg.directory], markerPath });
  assert.equal((await again.shell.outcome).started, true);
  assert.equal(again.installs.length, 1, 'the installer runs once more; it is idempotent');
  assert.equal(again.messages.length, 0);
  const settled = world(t, { assets: pkg.directory, candidates: [pkg.directory], markerPath });
  assert.equal((await settled.shell.outcome).started, true);
  assert.equal(settled.installs.length, 0);
});

test('quitting during enterprise setup waits for the installer and records only a success before leaving', async (t) => {
  for (const succeeded of [true, false]) {
    const entered = Promise.withResolvers();
    const install = Promise.withResolvers();
    const diagnosticLog = join(temp(t), 'startup.log');
    const fx = world(t, {
      diagnosticLog,
      installer: async () => {
        entered.resolve();
        await install.promise;
        if (succeeded) fx.pkg.consumeSecret();
        return { code: succeeded ? 0 : 1, lines: [], warnings: [], result: { ok: succeeded, status: 'installed' } };
      },
    });
    await entered.promise;
    const markerPath = join(fx.root, 'userData', 'first-run.json');
    let markerAtQuit = null;
    const quit = fx.electron.app.quit;
    fx.electron.app.quit = () => {
      markerAtQuit = existsSync(markerPath);
      quit();
    };
    const event = { prevented: false, preventDefault: () => { event.prevented = true; } };
    fx.handlers['before-quit'][0](event);
    await tick();
    assert.equal(event.prevented, true);
    assert.equal(fx.messages.length, 0, 'an in-progress first run goes straight to the finishing page');
    assert.equal(fx.views[0].webContents.fileLoads.at(-1).query.state, 'finishing-setup');
    assert.equal(fx.log.includes('quit'), false, 'quitting waits for the installation already in progress');
    assert.equal(existsSync(markerPath), false, 'an unfinished installation is never recorded as successful');

    install.resolve();
    assert.deepEqual(await fx.shell.outcome, { started: false, code: 'STOPPED' });
    await tick();
    assert.equal(markerAtQuit, succeeded);
    assert.equal(fx.log.at(-1), 'quit');
    assert.equal(fx.processes.length, 0, 'quit does not start a workspace after the installer');
    const finalQuit = { prevented: false, preventDefault: () => { finalQuit.prevented = true; } };
    fx.handlers['before-quit'][0](finalQuit);
    assert.equal(finalQuit.prevented, false, 'the application can quit once the installer settles');
    if (succeeded) {
      assert.match(readFileSync(diagnosticLog, 'utf8'), /企业配置初始化：完成/);
      const next = world(t, { assets: fx.pkg.directory, markerPath });
      assert.equal((await next.shell.outcome).started, true);
      assert.equal(next.installs.length, 0, 'the next launch skips the completed first run');
    } else {
      assert.match(readFileSync(diagnosticLog, 'utf8'), /FIRST_RUN_FAILED/);
      const next = world(t, { assets: fx.pkg.directory, markerPath });
      assert.equal((await next.shell.outcome).started, true);
      assert.equal(next.installs.length, 1, 'after a failure the next launch retries setup');
    }
  }
});

test('quit waits for the in-flight first-run verifier as part of setup', async (t) => {
  const entered = Promise.withResolvers();
  const closing = Promise.withResolvers();
  const slow = world(t, {
    verifyWorkspace() { entered.resolve(); return closing.promise; },
  });
  // The verifier must actually have started; use the outcome as a finite failure if it was skipped.
  assert.equal(await Promise.race([entered.promise.then(() => true), slow.shell.outcome.then(() => false)]), true);
  const marker = join(slow.root, 'userData', 'first-run.json');
  slow.handlers['before-quit'][0]({ preventDefault() {} });
  await tick();
  assert.equal(slow.log.includes('quit'), false);
  assert.equal(existsSync(marker), false);
  closing.resolve({ foundation: true });
  assert.deepEqual(await slow.shell.outcome, { started: false, code: 'STOPPED' });
  await tick();
  assert.equal(slow.log.at(-1), 'quit');
  assert.equal(existsSync(marker), true);
  assert.equal(slow.processes.length, 0);
});

test('repeated quit and relaunch preserve the first-run owner and reveal its finishing status', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const entered = Promise.withResolvers();
  const install = Promise.withResolvers();
  let attempts = 0;
  const fx = world(t, {
    electron: { tray: false },
    installer: async () => {
      attempts += 1;
      entered.resolve();
      return install.promise;
    },
  });
  await entered.promise;
  const [window] = fx.windows;
  assert.equal(window.close().prevented, true, 'closing the last window on Linux requests quit without destroying it');
  await tick();
  const page = fx.views[0].webContents;
  assert.deepEqual(page.fileLoads.at(-1).query, { platform: 'linux', state: 'finishing-setup' });
  assert.equal(window.visible, true);
  assert.equal(window.close().prevented, true);
  assert.equal(window.visible, false, 'the finishing window can be hidden');
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const event = { prevented: false, preventDefault: () => { event.prevented = true; } };
    fx.handlers['before-quit'][0](event);
    assert.equal(event.prevented, true, 'repeated native quit cannot release the single-instance lock');
  }
  t.mock.timers.tick(15 * 60_000);
  await tick();
  assert.equal(fx.log.includes('quit'), false);
  assert.equal(fx.messages.length, 0);
  fx.handlers['second-instance'][0]();
  assert.equal(window.visible, true, 'another launch restores the original window');
  assert.equal(window.focused, true);
  assert.equal(window.destroyed, false);
  assert.equal(fx.windows.length, 1);
  assert.equal(page.fileLoads.filter(({ query }) => query.state === 'finishing-setup').length, 1);
  assert.equal(attempts, 1);
  assert.equal(existsSync(join(fx.root, 'userData', 'first-run.json')), false);
  install.resolve({ code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed' } });
  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'STOPPED' });
  assert.equal(fx.log.filter((entry) => entry === 'quit').length, 1);
  assert.equal(existsSync(join(fx.root, 'userData', 'first-run.json')), true);
  assert.equal(fx.processes.length, 0);
});

test('activating the app from the macOS Dock restores the hidden finishing window', async (t) => {
  const entered = Promise.withResolvers();
  const install = Promise.withResolvers();
  const fx = world(t, {
    electron: { platform: 'darwin' },
    installer: async () => {
      entered.resolve();
      return install.promise;
    },
  });
  await entered.promise;
  fx.trays[0].menu.find((item) => item.label === '退出').click();
  await tick();
  const [window] = fx.windows;
  assert.equal(window.close().prevented, true);
  assert.equal(window.visible, false);
  fx.handlers.activate?.[0]();
  assert.equal(window.visible, true);
  assert.equal(fx.windows.length, 1);
  assert.equal(fx.views[0].webContents.fileLoads.at(-1).query.state, 'finishing-setup');
  install.resolve({ code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed' } });
  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'STOPPED' });
});

test('a matching marker still initializes a missing profile from the resolved child environment', async (t) => {
  const root = temp(t);
  const childHome = join(root, 'child-dsh');
  const profileDir = join(childHome, 'profiles', 'heluo-desktop');
  const markerPath = join(root, 'userData', 'first-run.json');
  const pkg = employeePackage(join(root, 'assets'));
  const manifestDigest = identifyEmployeePackage({ candidates: [pkg.directory] }).manifestDigest;
  const dshVersion = '0.2.2-rc.5';
  writeFirstRunMarker(markerPath, { manifestDigest, profile: 'heluo-desktop', dshVersion });
  const environment = Promise.withResolvers();
  const fx = world(t, {
    assets: pkg.directory, markerPath, profile: 'heluo-desktop', dshVersion,
    resolveEnv: () => environment.promise,
    resolveProfileDir: (env) => join(env.DSH_HOME, 'profiles', 'heluo-desktop'),
    installer: async ({ env }) => {
      assert.equal(env.DSH_HOME, childHome);
      mkdirSync(profileDir, { recursive: true });
      return { code: 0, result: { ok: true } };
    },
    spawnProfile: () => {
      assert.ok(existsSync(profileDir), 'enterprise setup precedes the web profile start');
      return webProfile().handle;
    },
  });
  await tick();
  const page = fx.windows[0].page.webContents;
  assert.equal(page.fileLoads[0].query.state, 'starting');
  assert.equal(existsSync(profileDir), false);
  environment.resolve({ DSH_HOME: childHome });
  assert.equal((await fx.shell.outcome).started, true);
  assert.ok(page.fileLoads.some(({ query }) => query.state === 'initializing'));
  assert.equal(readFirstRunMarker(markerPath).dshVersion, dshVersion);
});

test('IAM failure exposes diagnosis, records DNS timeout, and allows another probe', async (t) => {
  const root = temp(t);
  const log = join(root, 'logs', 'first-run.log');
  const now = () => new Date('2026-12-03T02:20:00.000Z');
  const probed = [];
  const pendingLookup = Promise.withResolvers();
  let tcpAttempts = 0;
  let shouldPassSetup = false;
  const fx = world(t, {
    diagnosticLog: log,
    now,
    installer: async () => (shouldPassSetup
      ? { code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed' } }
      : {
        code: 1,
        lines: [],
        warnings: [],
        result: {
          ok: false,
          error: {
            code: 'IAM_DISCOVERY_FAILED',
            message: 'init: 读取 IAM Discovery 失败（fetch failed）：https://idp.corp.example/x',
            next: '确认这台机器能访问企业 IAM 后重试。',
          },
        },
      }),
    probeIam: (url) => {
      probed.push(url);
      return probeIam(url, {
        now,
        lookup: async () => {
          if (probed.length === 1) return pendingLookup.promise;
          throw Object.assign(new Error('name not found'), { code: 'ENOTFOUND' });
        },
        connect: () => {
          tcpAttempts += 1;
          throw new Error('DNS failure must skip TCP');
        },
      });
    },
  });
  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'FIRST_RUN_FAILED', retryable: true });
  const page = fx.windows[0].page.webContents;
  const { path, query } = page.fileLoads.at(-1);
  assert.equal(query.diagnose, '1');

  const statusUrl = pathToFileURL(resolve(path));
  statusUrl.search = new URLSearchParams(query).toString();
  statusUrl.hash = '#heluo-diagnose';
  const diagnosisCall = 'window.__heluoSetDiagnosis?.(';
  const results = () => page.probes
    .filter((call) => call.startsWith(diagnosisCall))
    .map((call) => JSON.parse(call.slice(diagnosisCall.length, -1)));
  t.mock.timers.enable({ apis: ['setTimeout'] });

  // Concurrent duplicate clicks while probing are ignored.
  page.own['did-navigate-in-page']({}, statusUrl.href, true);
  page.own['did-navigate-in-page']({}, statusUrl.href, true);
  assert.deepEqual(probed, ['https://idp.corp.example/x']);
  t.mock.timers.tick(3000);
  await tick();
  const [timedOut] = results();
  assert.equal(timedOut?.verdict, 'dns', 'the shell publishes a result by the DNS deadline');
  assert.deepEqual(timedOut.checks.map(({ id, status, detail }) => [id, status, detail]), [
    ['dns', 'fail', 'ETIMEDOUT'],
    ['tcp', 'skipped', ''],
    ['http', 'skipped', ''],
  ]);
  const logText = readFileSync(log, 'utf8');
  assert.match(logText, /=== 2026-12-03T02:20:00\.000Z IAM 连通性诊断 ===/u);
  assert.match(logText, /✕ 域名解析：ETIMEDOUT/u);

  page.own['did-navigate-in-page']({}, statusUrl.href, true);
  assert.deepEqual(probed, ['https://idp.corp.example/x', 'https://idp.corp.example/x']);
  await tick();
  assert.equal(results()[1]?.checks[0].detail, 'ENOTFOUND');
  pendingLookup.resolve([{ address: '192.0.2.10', family: 4 }]);
  await tick();
  assert.equal(tcpAttempts, 0, 'a timed-out lookup must not advance to TCP after resolving');
  assert.equal(results().length, 2, 'a late lookup must not replace the current result');

  // Subsequent retry succeeds; #heluo-diagnose after workspace loads must be ignored.
  shouldPassSetup = true;
  const retryUrl = new URL(statusUrl);
  retryUrl.hash = '#heluo-retry';
  page.own['did-navigate-in-page']({}, retryUrl.href, true);
  await until(() => page.loads.length === 1, 'the retried setup to load the workspace');
  assert.equal(page.loads.length, 1);
  page.own['did-navigate-in-page']({}, statusUrl.href, true);
  await tick();
  assert.equal(probed.length, 2, 'diagnosis signal must be ignored once workspace has loaded');
});

test('a replacement IAM failure page can diagnose while the previous probe is pending', async (t) => {
  const older = Promise.withResolvers();
  const current = Promise.withResolvers();
  const probes = [older, current];
  let started = 0;
  const fx = world(t, {
    installer: async () => ({
      code: 1,
      lines: [],
      warnings: [],
      result: { ok: false, error: {
        code: 'IAM_DISCOVERY_FAILED',
        message: 'init: IAM Discovery 返回 HTTP 503：https://idp.corp.example/x',
      } },
    }),
    probeIam: () => probes[started++]?.promise,
  });
  assert.equal((await fx.shell.outcome).code, 'FIRST_RUN_FAILED');
  const page = fx.windows[0].page.webContents;
  const click = (hash) => {
    const { path, query } = page.fileLoads.at(-1);
    const url = pathToFileURL(resolve(path));
    url.search = new URLSearchParams(query).toString();
    url.hash = hash;
    page.own['did-navigate-in-page']({}, url.href, true);
  };
  const deliveries = () => page.probes.filter((call) => call.startsWith('window.__heluoSetDiagnosis?.('));

  click('#heluo-diagnose');
  assert.equal(started, 1);
  click('#heluo-retry');
  await until(() => page.fileLoads.at(-1).query.diagnose === '1', 'the retried failure page');
  assert.equal(page.fileLoads.at(-1).query.diagnose, '1');
  click('#heluo-diagnose');
  assert.equal(started, 2, 'the replacement page starts a new probe');

  older.resolve({ verdict: 'dns', checks: [], hint: 'previous page' });
  await tick();
  assert.equal(deliveries().length, 0, 'the previous result never reaches the replacement page');
  click('#heluo-diagnose');
  assert.equal(started, 2, 'finishing the previous probe does not release the current page');
  current.resolve({ verdict: 'ok', checks: [], hint: 'current page' });
  await tick();
  assert.equal(deliveries().length, 1);
  assert.match(deliveries()[0], /"hint":"current page"/u);
});

test('non-target failure omits diagnose=1 and ignores #heluo-diagnose', async (t) => {
  let probed = 0;
  const fx = world(t, {
    installer: async () => ({
      code: 1,
      lines: [],
      warnings: [],
      result: { ok: false, error: { code: 'GENERIC_ERROR', message: 'init: 读取制品失败：https://assets.corp.example/manifest' } },
    }),
    probeIam: async () => {
      probed += 1;
      return { verdict: 'ok', checks: [], hint: '' };
    },
  });
  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'FIRST_RUN_FAILED', retryable: true });
  const page = fx.windows[0].page.webContents;
  const { path, query } = page.fileLoads.at(-1);
  assert.equal(query.diagnose, undefined);
  const statusUrl = pathToFileURL(resolve(path));
  statusUrl.search = new URLSearchParams(query).toString();
  statusUrl.hash = '#heluo-diagnose';
  page.own['did-navigate-in-page']({}, statusUrl.href, true);
  await tick();
  assert.equal(probed, 0);
});

test('first run passes the original delivery to the installer so provisioning consumes its secret', async (t) => {
  const dshHome = temp(t);
  const pkg = employeePackage(join(temp(t), 'assets'));
  const installs = [];
  const fx = world(t, {
    assets: pkg.directory,
    profile: 'heluo-desktop',
    profileDir: join(dshHome, 'profiles', 'heluo-desktop'),
    resolveEnv: async () => ({ PATH: '/usr/bin', DSH_HOME: dshHome }),
    loadInstaller: () => ({
      CAPABILITIES: ['pnpm-from-host'],
      runInit: async (input) => {
        installs.push(input);
        const releaseArgIndex = input.argv.indexOf('--release');
        assert.notEqual(releaseArgIndex, -1);
        rmSync(join(input.argv[releaseArgIndex + 1], 'iam-client-secret.txt'));
        return { code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed' } };
      },
    }),
  });
  assert.equal((await fx.shell.outcome).started, true);
  assert.equal(installs.length, 1);
  assert.equal(existsSync(join(pkg.directory, SECRET)), false, 'the original delivery secret must be consumed');
  assert.equal(installs[0].desktopArchiveDigest, sha256Of(readFileSync(join(pkg.directory, 'employee-manifest.json'))));
});

test('NETWORK_ZONE_UNDETERMINED offers select-network-zone and user fallback passes --network-zone', async (t) => {
  const seenArgv = [];
  const fx = world(t, {
    loadInstaller: () => ({
      CAPABILITIES: ['pnpm-from-host', 'network-zone'],
      runInit: async ({ argv }) => {
        seenArgv.push(argv);
        const zoneFlagIndex = argv.indexOf('--network-zone');
        if (zoneFlagIndex === -1) {
          return {
            code: 1,
            lines: [],
            warnings: [],
            result: { ok: false, error: {
              code: 'NETWORK_ZONE_UNDETERMINED',
              message: 'init: 无法自动判定网络区域（dev=dns，office=tcp）',
              next: '请选择运行环境后重跑',
            } },
          };
        }
        return {
          code: 0,
          lines: [],
          warnings: [],
          result: { ok: true, status: 'installed', networkZone: { zone: argv[zoneFlagIndex + 1], recorded: true } },
        };
      },
    }),
  });
  assert.equal((await fx.shell.outcome).code, 'FIRST_RUN_FAILED');
  const page = fx.windows[0].page.webContents;
  assert.equal(page.fileLoads.at(-1).query.action, 'select-network-zone');
  assert.equal(page.fileLoads.at(-1).query.installer, 'NETWORK_ZONE_UNDETERMINED');

  const click = (hash) => {
    const { path, query } = page.fileLoads.at(-1);
    const url = pathToFileURL(resolve(path));
    url.search = new URLSearchParams(query).toString();
    url.hash = hash;
    page.own['did-navigate-in-page']({}, url.href, true);
  };

  // 点「重新自动检测」时不应携带 --network-zone。
  click('#heluo-retry');
  await until(() => seenArgv.length === 2, 'the automatic network zone detection to run again');
  assert.equal(seenArgv.length, 2);
  assert.equal(seenArgv[1].includes('--network-zone'), false);
  assert.equal(page.fileLoads.at(-1).query.action, 'select-network-zone');

  // 用户选择办公网后，带 --network-zone office 完成安装并启动工作台。
  click('#heluo-network-zone-office');
  await until(() => seenArgv.length === 3 && page.loads.length === 1, 'the office network zone setup to finish');
  assert.equal(seenArgv.length, 3);
  const idx = seenArgv[2].indexOf('--network-zone');
  assert.notEqual(idx, -1);
  assert.equal(seenArgv[2][idx + 1], 'office');
  assert.equal(page.loads.length, 1);
});

test('bundled-matching installer with webGate seeds workspace verification without re-running verifyWorkspace', async (t) => {
  const seenRuntimePatches = [];
  const createManagedInstaller = (webGate, onInit = () => {}) => ({
    ...asInstallerModule((input) => {
      onInit();
      seenRuntimePatches.push(input.runtimePatch);
      return {
        code: 0,
        lines: [],
        warnings: [],
        result: {
          ok: true,
          profile: 'heluo-desktop',
          status: 'installed',
          artifact: { identity: 'confirmed' },
          verified: { foundation: true, dumpConfig: true, profileAligned: true, ...(webGate ? { webGate: true } : {}) },
          credentialStoreUsesDefaults: true,
          forgeEnterprise: { contractVersion: 1, verifiedDsh: '0.2.2-rc.5' },
        },
      };
    }),
    CAPABILITIES: ['pnpm-from-host', 'runtime-patch'],
    FOUNDATION_CONTRACT_VERSION: 1,
    DEFAULT_HOST_VERSION: '0.2.2-rc.5',
  });

  // Case 1: matches bundled + webGate verified -> verifyWorkspace skipped on initial boot.
  const seeded = workspaceVerifierFixture(t);
  const fxSeeded = world(t, {
    ...seeded,
    profile: 'heluo-desktop',
    runtimePatch: '/app/foundation-web.patch.yml',
    installerMatchesBundled: () => true,
    loadInstaller: () => createManagedInstaller(true, seeded.initialize),
  });
  assert.equal((await fxSeeded.shell.outcome).started, true);
  assert.equal(seenRuntimePatches[0], '/app/foundation-web.patch.yml');
  assert.equal(seeded.calls.length, 0, 'seeded workspace verification skips second verifyWorkspace call');

  // Case 2: installer does not match bundled -> runtimePatch omitted and verifyWorkspace still runs once.
  const mismatched = workspaceVerifierFixture(t);
  const fxMismatched = world(t, {
    ...mismatched,
    profile: 'heluo-desktop',
    runtimePatch: '/app/foundation-web.patch.yml',
    installerMatchesBundled: () => false,
    loadInstaller: () => createManagedInstaller(false, mismatched.initialize),
  });
  assert.equal((await fxMismatched.shell.outcome).started, true);
  assert.equal(seenRuntimePatches[1], undefined);
  assert.equal(mismatched.calls.length, 1, 'non-bundled installer still invokes verifyWorkspace once');
});

test('deferred toolchain reconciles after workspace loads, and aborts boundedly on quit or update apply', async (t) => {
  const runDeferredWorld = async () => {
    const events = [];
    const startedReconcile = Promise.withResolvers();
    let reconcileSignal = null;
    const fx = world(t, {
      profile: 'heluo-desktop',
      verifyWorkspace: async () => ({ foundation: false }),
      updatePage: '/brand/update.html',
      failureStopWaitMs: 30,
      updater: {
        getAction: () => 'install-nsis',
        getScopeKey: () => 'example-feed-stable',
        getState: () => ({ currentVersion: '0.2.0' }),
        checkForUpdates: async () => ({ status: 'available', available: { version: '0.3.0', force: false } }),
        downloadUpdate: async () => ({ status: 'ready', available: { version: '0.3.0', force: false } }),
        applyUpdate: async ({ stopRuntime }) => {
          await stopRuntime();
          return { action: 'nsis-install', path: 'setup.exe', processId: 99 };
        },
      },
      spawnInstaller: async () => 99,
      loadInstaller: () => ({
        CAPABILITIES: ['pnpm-from-host', 'defer-toolchain'],
        runInit: async (input) => {
          events.push({ phase: 'init', deferToolchain: input.deferToolchain, workspaceLoadedCount: toldOf(fx, 'workspace.loaded').length });
          return { code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed', toolchain: { status: 'deferred' } } };
        },
        reconcileCliToolchain: async ({ signal }) => {
          reconcileSignal = signal;
          events.push({ phase: 'reconcile-start', workspaceLoadedCount: toldOf(fx, 'workspace.loaded').length });
          startedReconcile.resolve();
          await new Promise((resolveWait) => {
            if (signal.aborted) return resolveWait();
            signal.addEventListener('abort', resolveWait, { once: true });
          });
          events.push({ phase: 'reconcile-aborted', aborted: signal.aborted });
          return { code: 0, lines: [], warnings: [], result: { ok: true, toolchain: { status: 'aborted' } } };
        },
      }),
    });
    return { fx, events, startedReconcile, getSignal: () => reconcileSignal };
  };

  // Normal completion + abort on quit.
  const quitCase = await runDeferredWorld();
  assert.equal((await quitCase.fx.shell.outcome).started, true);
  await quitCase.startedReconcile.promise;
  assert.equal(quitCase.events[0].deferToolchain, true);
  assert.equal(quitCase.events[0].workspaceLoadedCount, 0);
  assert.equal(quitCase.events[1].workspaceLoadedCount, 1, 'reconcile starts only after workspace.loaded');
  assert.equal(quitCase.getSignal().aborted, false);
  quitCase.fx.trays[0].menu.find(({ label }) => label === '退出').click();
  await tick();
  quitCase.fx.processes[0].exit({ code: 0, signal: 'SIGTERM' });
  await until(() => quitCase.fx.log.includes('quit'), 'shell to quit');
  assert.equal(quitCase.getSignal().aborted, true);
  assert.equal(quitCase.events.at(-1).phase, 'reconcile-aborted');

  // Abort when applyPendingUpdate runs.
  const updateCase = await runDeferredWorld();
  assert.equal((await updateCase.fx.shell.outcome).started, true);
  await updateCase.startedReconcile.promise;
  await until(() => updateCase.fx.views[1]?.webContents?.fileLoads?.some((entry) => entry.query?.phase === 'ready'), 'update notice to load');
  updateCase.fx.answerNext(0);
  const noticeUrl = new URL(updateCase.fx.views[1].webContents.getURL());
  noticeUrl.hash = '#heluo-update-primary';
  updateCase.fx.views[1].webContents.emit('did-navigate-in-page', {}, noticeUrl.href, true);
  await tick();
  updateCase.fx.processes[0].exit({ code: 0, signal: 'SIGTERM' });
  await until(() => updateCase.getSignal().aborted, 'update apply to abort toolchain reconcile');
  assert.equal(updateCase.getSignal().aborted, true);
});

test('deferred toolchain reconcile waits for in-flight deferred CLI repair and starts automatically when repair finishes', async (t) => {
  const root = temp(t);
  const pkg = employeePackage(join(root, 'assets'), { cli: true });
  const profileDir = join(root, 'profiles', 'heluo-desktop');
  mkdirSync(profileDir, { recursive: true });
  const repairGate = Promise.withResolvers();
  const events = [];
  let fx;
  fx = world(t, {
    assets: pkg.directory,
    profile: 'heluo-desktop',
    markerPath: join(root, 'first-run.json'),
    profileDir,
    cliNode: join(root, 'app', 'resources', 'node'),
    verifyWorkspace: async () => ({ foundation: false }),
    loadInstaller: () => ({
      CAPABILITIES: ['pnpm-from-host', 'iam-cli-registration', 'defer-cli', 'split-cli-registration', 'defer-toolchain'],
      runInit: async () => ({
        code: 0,
        lines: [],
        warnings: [],
        result: {
          ok: true,
          status: 'installed',
          cli: { status: 'deferred' },
          toolchain: { status: 'deferred' },
          artifact: { sha256: pkg.sha256, identity: 'confirmed' },
          entry: { version: '0.2.0' },
          verified: { foundation: true, dumpConfig: true, profileAligned: true },
          forgeEnterprise: { contractVersion: 1 },
        },
      }),
      cliRegistrationCurrent: async () => true,
      exposeCli: async () => {
        events.push({ phase: 'repair-start' });
        await repairGate.promise;
        events.push({ phase: 'repair-end' });
        return { status: 'registered', command: 'heluo-forge', directory: '/bin' };
      },
      repairCli: async () => assert.fail('a current split registration exposes PATH without full repair'),
      reconcileCliToolchain: async () => {
        events.push({ phase: 'toolchain-reconcile', afterRepairEnded: events.some((e) => e.phase === 'repair-end') });
        return { code: 0, lines: [], warnings: [], result: { ok: true, toolchain: { status: 'unchanged' } } };
      },
    }),
  });

  // `start()` resolves once `startWorkspace` AND `reconcileDeferredCli` settle; workspace.loaded fires while repairCli is pending.
  await until(() => toldOf(fx, 'workspace.loaded').length === 1 && events.some((e) => e.phase === 'repair-start'), 'workspace loaded and CLI repair started');
  await tick();
  assert.equal(events.some((e) => e.phase === 'toolchain-reconcile'), false, 'toolchain reconcile must wait while CLI repair is in flight');

  repairGate.resolve();
  assert.equal((await fx.shell.outcome).started, true);
  await until(() => events.some((e) => e.phase === 'toolchain-reconcile'), 'toolchain reconcile triggered after CLI repair settles');
  const idxRepairEnd = events.findIndex((e) => e.phase === 'repair-end');
  const idxToolchain = events.findIndex((e) => e.phase === 'toolchain-reconcile');
  assert.ok(idxRepairEnd !== -1 && idxToolchain > idxRepairEnd);
  assert.equal(events[idxToolchain].afterRepairEnded, true);
});

test('first-run forwards installer progress stages to status page before opening workspace', async (t) => {
  const fx = world(t, {
    loadInstaller: () => ({
      CAPABILITIES: ['pnpm-from-host', 'progress'],
      async runInit(input) {
        input.onProgress('host');
        input.onProgress('network');
        input.onProgress('install');
        input.onProgress('verify');
        input.onProgress('provision');
        return { code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed' } };
      },
    }),
  });
  assert.equal((await fx.shell.outcome).started, true);
  const probes = fx.windows[0].page.webContents.probes ?? [];
  for (const stage of ['verify-assets', 'host', 'network', 'install', 'verify', 'provision', 'workspace']) {
    assert.ok(probes.includes(`window.__heluoSetSetupStage?.("${stage}")`), `missing stage probe: ${stage}`);
  }
});

test('waiting-iam polls probeIam with stepped backoff and auto-resumes when network recovers', async (t) => {
  const markerPath = join(temp(t), 'first-run.json');
  const diagnosticLog = join(temp(t), 'diagnostic.log');
  const timers = [];
  const cleared = new Set();
  const fakeSetTimer = (fn, ms) => {
    const id = { fn, ms, unref() {} };
    timers.push(id);
    return id;
  };
  const fakeClearTimer = (id) => {
    cleared.add(id);
  };
  let discoveryReachable = false;
  let probeCalls = 0;
  let initCalls = 0;
  const fx = world(t, {
    profile: 'heluo-desktop',
    markerPath,
    diagnosticLog,
    setTimer: fakeSetTimer,
    clearTimer: fakeClearTimer,
    iamWatchBackoffMs: [10, 20],
    probeIam: async (url) => {
      probeCalls += 1;
      assert.equal(url, 'https://iam.corp.example/.well-known/openid-configuration');
      return discoveryReachable ? { verdict: 'ok', target: url, checks: [] } : { verdict: 'tcp', target: url, checks: [] };
    },
    loadInstaller: () => ({
      CAPABILITIES: ['pnpm-from-host', 'defer-iam-discovery'],
      FOUNDATION_CONTRACT_VERSION: 1,
      DEFAULT_HOST_VERSION: '0.2.2-rc.5',
      async runInit() {
        initCalls += 1;
        return {
          code: 0,
          lines: [],
          warnings: [],
          result: {
            ok: true,
            profile: 'heluo-desktop',
            status: initCalls === 1 ? 'installed' : 'already-installed',
            artifact: { identity: 'confirmed' },
            verified: { foundation: true, dumpConfig: true, profileAligned: true },
            forgeEnterprise: { contractVersion: 1, verifiedDsh: '0.2.2-rc.5' },
            ...(discoveryReachable ? { clientSecret: 'provisioned' } : {
              clientSecret: 'pending-discovery',
              iamDiscovery: {
                code: 'IAM_DISCOVERY_FAILED',
                reason: 'init: 读取 IAM Discovery 失败（UND_ERR_SOCKET）：https://iam.corp.example/.well-known/openid-configuration',
                next: '连接企业网络后重试。',
              },
            }),
          },
        };
      },
    }),
  });

  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'IAM_DISCOVERY_PENDING', retryable: true });
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, 10);

  // First tick: still unreachable -> no retry, no diagnosticLog spam, next delay 20ms.
  await timers[0].fn();
  assert.equal(probeCalls, 1);
  assert.equal(initCalls, 1);
  assert.equal(timers.length, 2);
  assert.equal(timers[1].ms, 20);
  assert.doesNotMatch(readFileSync(diagnosticLog, 'utf8'), /探针诊断/u);

  // Second tick: network recovered -> auto-retries, completes setup, writes marker & loads workspace.
  discoveryReachable = true;
  await timers[1].fn();
  await until(() => fx.processes.length === 1 && existsSync(markerPath), 'auto-retry after IAM recovery to open workspace');
  assert.equal(probeCalls, 2);
  assert.equal(initCalls, 2);
  assert.ok(toldOf(fx, 'first-run.iam-recovered').length === 1);
  assert.equal(fx.windows[0].page.webContents.loads.length, 1);
});

test('manual retry or quit cancels pending waiting-iam watch timer cleanly', async (t) => {
  const markerPath = join(temp(t), 'first-run.json');
  const timers = [];
  const cleared = new Set();
  const fakeSetTimer = (fn, ms) => {
    const id = { fn, ms, unref() {} };
    timers.push(id);
    return id;
  };
  const fakeClearTimer = (id) => {
    cleared.add(id);
  };
  let probeCalls = 0;
  let pending = true;
  const fx = world(t, {
    profile: 'heluo-desktop',
    markerPath,
    setTimer: fakeSetTimer,
    clearTimer: fakeClearTimer,
    iamWatchBackoffMs: [10, 20],
    probeIam: async () => {
      probeCalls += 1;
      return { verdict: 'tcp' };
    },
    loadInstaller: () => ({
      CAPABILITIES: ['pnpm-from-host', 'defer-iam-discovery'],
      FOUNDATION_CONTRACT_VERSION: 1,
      DEFAULT_HOST_VERSION: '0.2.2-rc.5',
      async runInit() {
        return {
          code: 0,
          lines: [],
          warnings: [],
          result: {
            ok: true,
            profile: 'heluo-desktop',
            status: 'installed',
            artifact: { identity: 'confirmed' },
            verified: { foundation: true, dumpConfig: true, profileAligned: true },
            forgeEnterprise: { contractVersion: 1, verifiedDsh: '0.2.2-rc.5' },
            ...(pending ? {
              clientSecret: 'pending-discovery',
              iamDiscovery: {
                code: 'IAM_DISCOVERY_FAILED',
                reason: 'init: 读取 IAM Discovery 失败（UND_ERR_SOCKET）：https://iam.corp.example/.well-known/openid-configuration',
              },
            } : { clientSecret: 'provisioned' }),
          },
        };
      },
    }),
  });

  assert.equal((await fx.shell.outcome).code, 'IAM_DISCOVERY_PENDING');
  assert.equal(timers.length, 1);
  fx.trays[0].menu.find((item) => item.label === '重试企业配置').click();
  await tick();
  assert.equal(cleared.has(timers[0]), true, 'manual retry clears pending iam watch timer');
  await timers[0].fn();
  assert.equal(probeCalls, 0, 'cancelled watch tick must not fire stray probeIam');
});

test('P1-1: deferred toolchain reconcile routes dsh through embeddedExec and probes/npm through embeddedToolchainExec', async (t) => {
  const root = temp(t);
  const home = join(root, 'home');
  const dshHome = join(home, '.dsh');
  const profileDir = join(dshHome, 'profiles', 'heluo-desktop');
  const pkg = employeePackage(join(root, 'pkg'));
  const binDir = join(root, 'path-bin');
  mkdirSync(profileDir, { recursive: true });
  mkdirSync(binDir, { recursive: true });
  const dopExe = join(binDir, process.platform === 'win32' ? 'dop.exe' : 'dop');
  writeFileSync(dopExe, '');
  const dshCmd = join(root, process.platform === 'win32' ? 'electron.exe' : 'electron');
  writeFileSync(dshCmd, '#!/bin/sh\nexit 0\n', { mode: 0o755 });

  const { runInit: realRunInit, reconcileCliToolchain: realReconcile } = await import('../../../scripts/init-enterprise-plugin.mjs');
  const spawnCalls = [];
  const fakeSpawn = (command, args, opts) => {
    const child = new EventEmitter();
    child.stdout = Object.assign(new EventEmitter(), { setEncoding() {} });
    child.stderr = Object.assign(new EventEmitter(), { setEncoding() {} });
    child.stdin = { on() {}, end() {} };
    child.kill = () => {};
    spawnCalls.push({ command, args, opts });
    queueMicrotask(() => {
      if (command === dshCmd && args.includes('--version')) {
        child.stdout.emit('data', '0.2.2-rc.5\n');
      } else if (command === dshCmd && args.includes('--dump-config')) {
        child.stdout.emit('data', JSON.stringify({
          gateway: { plugins: {} },
          bundles: { selected: ['@heluo/forge-enterprise-bundle', '@heluo/forge-engineering-bundle'], disabled: [] },
          plugins: {
            '@heluo/forge-core-brand': {}, '@heluo/forge-core-gateway': {}, '@heluo/forge-core-iam': {},
            '@heluo/forge-plugin-devops': {}, '@heluo/forge-plugin-gitee': {},
          },
        }));
      } else if (command === dshCmd && args.includes('add')) {
        for (const pkgName of args.slice(1).filter((arg) => arg.startsWith('@cli-tools/'))) {
          const tool = pkgName.split('/')[1];
          const toolRelBin = `bin/${process.platform === 'win32' ? `${tool}.exe` : tool}`;
          const pkgRoot = join(profileDir, 'node_modules', '@cli-tools', tool);
          mkdirSync(join(pkgRoot, 'bin'), { recursive: true });
          writeFileSync(join(pkgRoot, 'package.json'), JSON.stringify({ name: pkgName, version: '1.0.6', bin: { [tool]: toolRelBin } }));
          writeFileSync(join(pkgRoot, toolRelBin), '');
        }
        child.stdout.emit('data', '');
      } else if (args.length === 1 && args[0] === '--version') {
        child.stdout.emit('data', 'dop-cli 1.0.6\n');
      }
      child.emit('close', 0);
    });
    return child;
  };
  const baseEnv = { HOME: home, DSH_HOME: dshHome, PATH: binDir };
  const exec = embeddedExec({ command: dshCmd, entry: '/apps/embedded-cli.mjs', env: baseEnv, spawn: fakeSpawn });
  const toolExec = embeddedToolchainExec({ env: baseEnv, platform: process.platform, spawn: fakeSpawn });

  // Pre-seed profile manifest so real reconcileCliToolchain treats engineering bundle as installed.
  writeFileSync(join(profileDir, 'package.json'), JSON.stringify({
    name: 'heluo-desktop',
    dependencies: {
      '@heluo/forge-enterprise-bundle': 'file:./enterprise.tgz',
      '@heluo/forge-engineering-bundle': 'file:./engineering.tgz',
    },
    dsh: { profile: { bundles: ['@heluo/forge-enterprise-bundle', '@heluo/forge-engineering-bundle'] } },
  }));

  const fx = world(t, {
    assets: pkg.directory,
    profile: 'heluo-desktop',
    markerPath: join(root, 'first-run.json'),
    profileDir,
    resolveProfileDir: () => profileDir,
    resolveEnv: async () => baseEnv,
    embeddedCommand: dshCmd,
    exec,
    toolExec,
    verifyWorkspace: async () => ({ foundation: false }),
    loadInstaller: () => ({
      CAPABILITIES: ['pnpm-from-host', 'defer-toolchain', 'toolchain-exec'],
      runInit: async () => ({
        code: 0, lines: [], warnings: [],
        result: {
          ok: true, status: 'installed', toolchain: { status: 'deferred' },
          artifact: { sha256: pkg.sha256, identity: 'confirmed' }, entry: { version: '0.2.0' },
          verified: { foundation: true, dumpConfig: true, profileAligned: true }, forgeEnterprise: { contractVersion: 1 },
        },
      }),
      reconcileCliToolchain: (input) => realReconcile(input),
    }),
  });

  assert.equal((await fx.shell.outcome).started, true);
  await until(() => toldOf(fx, 'toolchain.reconciled').length === 1, 'real reconcileCliToolchain completes as retired no-op');
  assert.match(toldOf(fx, 'toolchain.reconciled')[0], /"status":"retired"/u);
  assert.equal(spawnCalls.some((c) => c.command === dopExe && c.args[0] === '--version'), false, 'retired reconcile must not probe PATH CLI');
  assert.equal(spawnCalls.some((c) => c.command === dshCmd && c.args.includes('@cli-tools/iam')), false, 'retired reconcile must not install @cli-tools/* into profile');
  void realRunInit;
});

test('P1-2 & P1-3: retryWorkspaceStart recovers deferred CLI+toolchain and aborted reconcile resumes cleanly on next launch', async (t) => {
  const root = temp(t);
  const pkg = employeePackage(join(root, 'pkg'), { cli: true });
  const markerPath = join(root, 'first-run.json');
  const profileDir = join(root, 'profile');
  mkdirSync(profileDir, { recursive: true });

  // Scenario A (P1-2): first startWorkspace fails once with PORT_CONFLICT, retryWorkspaceStart recovers deferred CLI + toolchain.
  let failOnce = true;
  const events = [];
  const fxRetry = world(t, {
    assets: pkg.directory,
    profile: 'heluo-desktop',
    markerPath,
    profileDir,
    cliNode: join(root, 'app', 'resources', 'node'),
    verifyWorkspace: async () => ({ foundation: false }),
    makeRuntime: ({ beforeStart, spawn, onEvent }) => ({
      start: async () => {
        await beforeStart(new AbortController().signal);
        if (failOnce) {
          failOnce = false;
          throw Object.assign(new Error('port busy'), { code: 'PORT_CONFLICT' });
        }
        const handle = spawn({ foundation: false });
        return { origin: 'http://127.0.0.1:30810', href: 'http://127.0.0.1:30810/', pid: handle.pid };
      },
      stop: async () => { onEvent?.({ type: 'exit' }); },
      snapshot: () => ({ phase: 'ready', origin: 'http://127.0.0.1:30810' }),
    }),
    loadInstaller: () => ({
      CAPABILITIES: ['pnpm-from-host', 'iam-cli-registration', 'defer-cli', 'defer-toolchain'],
      runInit: async () => ({
        code: 0, lines: [], warnings: [],
        result: {
          ok: true, status: 'installed', cli: { status: 'deferred' }, toolchain: { status: 'deferred' },
          artifact: { sha256: pkg.sha256, identity: 'confirmed' }, entry: { version: '0.2.0' },
          verified: { foundation: true, dumpConfig: true, profileAligned: true }, forgeEnterprise: { contractVersion: 1 },
        },
      }),
      repairCli: async () => {
        events.push('repairCli');
        return { status: 'registered', command: 'heluo-forge', directory: '/bin' };
      },
      reconcileCliToolchain: async () => {
        events.push('reconcileCliToolchain');
        return { code: 0, lines: [], warnings: [], result: { ok: true, toolchain: { status: 'installed' } } };
      },
    }),
  });

  const first = await fxRetry.shell.outcome;
  assert.deepEqual(first, { started: false, code: 'PORT_CONFLICT', retryable: true });
  assert.deepEqual(events, ['repairCli']);
  fxRetry.trays[0].menu.find((item) => item.label === '重新启动工作台').click();
  await until(() => events.includes('reconcileCliToolchain'), 'retryWorkspaceStart drains deferred CLI then toolchain');
  assert.deepEqual(events, ['repairCli', 'reconcileCliToolchain']);
  assert.equal(Object.hasOwn(readFirstRunMarker(markerPath), 'toolchainReconcilePending'), false);

  // Scenario B (P1-3): aborting reconcile leaves toolchainReconcilePending in marker; next daily launch compensates once and clears it.
  const markerB = join(root, 'first-run-b.json');
  const pkgB = employeePackage(join(root, 'pkg-b'), { cli: true });
  const reconcileStarted = Promise.withResolvers();
  let allowSecondFinish = false;
  let dailyCalls = 0;
  const installerB = () => ({
    CAPABILITIES: ['pnpm-from-host', 'iam-cli-registration', 'defer-cli', 'defer-toolchain'],
    runInit: async () => ({
      code: 0, lines: [], warnings: [],
      result: {
        ok: true, status: 'installed', cli: { status: 'deferred' }, toolchain: { status: 'deferred' },
        artifact: { sha256: pkgB.sha256, identity: 'confirmed' }, entry: { version: '0.2.0' },
        verified: { foundation: true, dumpConfig: true, profileAligned: true }, forgeEnterprise: { contractVersion: 1 },
      },
    }),
    repairCli: async () => ({ status: 'registered', command: 'heluo-forge', directory: '/bin' }),
    reconcileCliToolchain: async ({ signal }) => {
      dailyCalls += 1;
      if (!allowSecondFinish) {
        reconcileStarted.resolve();
        await new Promise((_res, rej) => {
          signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { code: 'ABORT_ERR' })), { once: true });
        });
      }
      return { code: 0, lines: [], warnings: [], result: { ok: true, toolchain: { status: 'installed' } } };
    },
  });

  const fxAbort = world(t, {
    assets: pkgB.directory, profile: 'heluo-desktop', markerPath: markerB, profileDir,
    cliNode: join(root, 'app', 'resources', 'node'), verifyWorkspace: async () => ({ foundation: false }),
    loadInstaller: installerB,
  });
  await fxAbort.shell.outcome;
  await reconcileStarted.promise;
  assert.equal(readFirstRunMarker(markerB).toolchainReconcilePending, true);
  fxAbort.trays[0].menu.find((item) => item.label === '退出').click();
  await tick();
  fxAbort.processes[0].exit({ code: 0, signal: 'SIGTERM' });
  await until(() => fxAbort.log.includes('quit'), 'quit aborts in-flight reconcile cleanly');
  assert.equal(readFirstRunMarker(markerB).toolchainReconcilePending, true, 'aborted reconcile keeps persistent pending flag');

  allowSecondFinish = true;
  let secondRunInit = false;
  const fxResume = world(t, {
    assets: pkgB.directory, profile: 'heluo-desktop', markerPath: markerB, profileDir,
    cliNode: join(root, 'app', 'resources', 'node'), verifyWorkspace: async () => ({ foundation: false }),
    loadInstaller: () => ({
      ...installerB(),
      runInit: async () => { secondRunInit = true; return { code: 0, result: { ok: true } }; },
    }),
  });
  assert.equal((await fxResume.shell.outcome).started, true);
  await until(() => Object.hasOwn(readFirstRunMarker(markerB), 'toolchainReconcilePending') === false, 'daily boot compensates and clears pending flag');
  assert.equal(secondRunInit, false, 'daily boot does not rerun runInit');
  assert.equal(dailyCalls, 2);

  const fxSteady = world(t, {
    assets: pkgB.directory, profile: 'heluo-desktop', markerPath: markerB, profileDir,
    cliNode: join(root, 'app', 'resources', 'node'), verifyWorkspace: async () => ({ foundation: false }),
    loadInstaller: installerB,
  });
  assert.equal((await fxSteady.shell.outcome).started, true);
  await tick();
  assert.equal(dailyCalls, 2, 'third launch sees cleared flag and skips reconcile');
});

test('first-run skips pnpmStore probe when profile needs rebuild, and overlaps pnpmStore with loadInstaller otherwise', async (t) => {
  // 1) needsRebuild = true (dshVersion changed): pnpmStore() must NOT be called.
  const root = temp(t);
  const pkg = employeePackage(join(root, 'pkg'));
  const markerPath = join(root, 'first-run.json');
  const profileDir = join(root, 'profiles', 'heluo-desktop');
  mkdirSync(profileDir, { recursive: true });
  writeFileSync(join(profileDir, 'package.json'), JSON.stringify({ name: 'dsh-profile-heluo-desktop' }));
  writeFirstRunMarker(markerPath, { manifestDigest: 'old-digest', profile: 'heluo-desktop', dshVersion: '0.2.0' });

  let rebuildPnpmCalls = 0;
  const fxRebuild = world(t, {
    assets: pkg.directory,
    markerPath,
    profile: 'heluo-desktop',
    profileDir,
    dshVersion: '0.3.0',
    pnpmStore: async () => {
      rebuildPnpmCalls += 1;
      return '/dsh/store/v10';
    },
  });
  assert.equal((await fxRebuild.shell.outcome).started, true);
  assert.equal(rebuildPnpmCalls, 0, 'skips wasted pnpmStore probe when archiving and rebuilding profile');

  // 2) needsRebuild = false: pnpmStore() starts before loadInstaller() settles.
  const loaderGate = Promise.withResolvers();
  let pnpmStartedWhileLoading = false;
  let loaderResolved = false;
  const fxOverlap = world(t, {
    loadInstaller: async () => {
      await loaderGate.promise;
      loaderResolved = true;
      return {
        CAPABILITIES: ['pnpm-from-host', 'reinstall-on-store-mismatch', 'pnpm-store'],
        runInit: async () => ({ code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed' } }),
      };
    },
    pnpmStore: async () => {
      if (!loaderResolved) pnpmStartedWhileLoading = true;
      loaderGate.resolve();
      return '/dsh/store/v10';
    },
  });
  assert.equal((await fxOverlap.shell.outcome).started, true);
  assert.equal(pnpmStartedWhileLoading, true, 'pnpmStore probe overlaps with dynamic-importing the installer');
});

test('startup CLI failure with a prior registration surfaces a non-blocking notification with direct repair entry', async (t) => {
  const root = temp(t);
  const pkg = employeePackage(join(root, 'assets'), { cli: true });
  const markerPath = join(root, 'first-run.json');
  const profileDir = join(root, 'profiles', 'heluo-desktop');
  const diagnosticLog = join(root, 'first-run.log');
  mkdirSync(profileDir, { recursive: true });
  // Simulate an upgrade machine that already had a CLI target registration.
  writeFileSync(join(profileDir, '.heluo-iam-cli-target.json'), JSON.stringify({ schema: 2, session: 'desktop' }));

  let failRepair = true;
  let repairCalls = 0;
  const installer = {
    CAPABILITIES: ['pnpm-from-host', 'iam-cli-registration'],
    runInit: async () => {
      pkg.consumeSecret();
      return { code: 0, result: { ok: true, status: 'installed', cli: { status: 'deferred' } } };
    },
    repairCli: async () => {
      repairCalls += 1;
      if (failRepair) throw Object.assign(new Error('secret-local-path /fixture/private/locked'), { code: 'IAM_CLI_TARGET_UNAVAILABLE' });
      return { status: 'registered', session: 'desktop', commandPath: join(root, 'bin', 'heluo-forge') };
    },
  };

  const fx = world(t, {
    assets: pkg.directory,
    markerPath,
    diagnosticLog,
    profile: 'heluo-desktop',
    profileDir,
    cliNode: join(root, 'app', 'resources', 'node'),
    loadInstaller: async () => installer,
  });

  // Workspace startup is not blocked by the CLI failure.
  assert.equal((await fx.shell.outcome).started, true);
  assert.equal(fx.processes.length, 1);
  assert.equal(fx.messages.length, 0, 'uses non-blocking OS notification rather than modal dialog when supported');
  assert.equal(fx.notifications.length, 1);
  assert.equal(fx.notifications[0].shown, true);
  assert.match(fx.notifications[0].options.title, /命令行工具/u);
  assert.doesNotMatch(fx.notifications[0].options.body, /\/fixture\/private/u);
  assert.ok(toldOf(fx, 'cli.unavailable').length >= 1);
  assert.doesNotMatch(toldOf(fx, 'cli.unavailable')[0], /\/fixture\/private/u);
  assert.ok(toldOf(fx, 'cli.startup-repair-prompted').length === 1);

  // Clicking the notification triggers direct repair with user feedback.
  failRepair = false;
  fx.notifications[0].emit('click');
  await until(() => fx.messages.length === 1, 'direct repair triggered from startup CLI notification');
  assert.equal(repairCalls, 2);
  assert.equal(fx.messages[0].message, '命令行工具可以用了');
});

test('startup CLI failure with a prior registration falls back to a non-blocking dialog when OS notifications are unsupported', async (t) => {
  const root = temp(t);
  const pkg = employeePackage(join(root, 'assets'), { cli: true });
  const markerPath = join(root, 'first-run.json');
  const profileDir = join(root, 'profiles', 'heluo-desktop');
  mkdirSync(profileDir, { recursive: true });
  writeFileSync(join(profileDir, '.heluo-iam-cli-target.json'), JSON.stringify({ schema: 2, session: 'desktop' }));

  let failRepair = true;
  let repairCalls = 0;
  const installer = {
    CAPABILITIES: ['pnpm-from-host', 'iam-cli-registration'],
    runInit: async () => {
      pkg.consumeSecret();
      return { code: 0, result: { ok: true, status: 'installed', cli: { status: 'deferred' } } };
    },
    repairCli: async () => {
      repairCalls += 1;
      if (failRepair) throw Object.assign(new Error('locked'), { code: 'IAM_CLI_TARGET_UNAVAILABLE' });
      return { status: 'registered', session: 'desktop', commandPath: join(root, 'bin', 'heluo-forge') };
    },
  };

  const fx = world(t, {
    electron: { notificationsSupported: false },
    assets: pkg.directory,
    markerPath,
    profile: 'heluo-desktop',
    profileDir,
    cliNode: join(root, 'app', 'resources', 'node'),
    answers: [0],
    loadInstaller: async () => installer,
  });

  // First call fails during startup -> non-blocking dialog shown; answer 0 ("立即修复") triggers repairCli.
  failRepair = true;
  const outcome = await fx.shell.outcome;
  assert.equal(outcome.started, true);
  await until(() => fx.messages.length >= 1, 'fallback startup CLI prompt dialog');
  assert.equal(fx.messages[0].buttons[0], '立即修复');
  assert.equal(fx.messages[0].buttons[1], '稍后');
  // Clicking "立即修复" invoked a second repairCli attempt.
  await until(() => repairCalls === 2, 'repair triggered from fallback dialog');
});

test('a profile the build pre-assembled is put in place before the installer, and the store it named is the one handed over', async (t) => {
  const order = [];
  const staged = [];
  const installs = [];
  const profileDir = join(temp(t), 'dsh-home', 'profiles', 'web');
  const fx = world(t, {
    profileDir,
    dshVersion: '0.3.0-rc.2',
    stageProfileTemplate: async (input) => {
      order.push('template');
      staged.push(input);
      mkdirSync(profileDir, { recursive: true });
      return { status: 'staged', ms: 2, files: 12, links: 0, storeDir: '/dsh/store/v11' };
    },
    loadInstaller: () => ({
      runInit: async (input) => {
        order.push('installer');
        installs.push({ input, profileInPlace: existsSync(profileDir) });
        fx.pkg.consumeSecret();
        return { code: 0, lines: [], warnings: [], result: { ok: true, status: 'already-installed' } };
      },
      CAPABILITIES: ['pnpm-from-host', 'pnpm-store'],
    }),
    // The shell's own probe met no profile when it looked; the template's store is what there is.
    pnpmStore: async () => null,
  });
  assert.equal((await fx.shell.outcome).started, true);
  assert.deepEqual(order, ['template', 'installer']);
  assert.equal(staged.length, 1);
  assert.equal(staged[0].profile, 'web');
  assert.equal(staged[0].dshVersion, '0.3.0-rc.2');
  assert.equal(staged[0].manifestDigest, identifyEmployeePackage({ candidates: [fx.pkg.directory] }).manifestDigest);
  assert.equal(installs[0].profileInPlace, true, 'the installer finds the profile where it looks for it');
  const at = installs[0].input.argv.indexOf('--pnpm-store');
  assert.ok(at !== -1 && installs[0].input.argv[at + 1] === '/dsh/store/v11', 'the store the template recorded reaches the installer');
  const told = toldOf(fx, 'first-run.template');
  assert.equal(told.length, 1);
  assert.equal(told[0].includes('/dsh/store'), false, 'the store is a path on this machine and stays out of the log');
});

test('a template that cannot be put in place changes nothing, and an existing profile is never replaced', async (t) => {
  const attempted = [];
  const failed = world(t, {
    profileDir: join(temp(t), 'dsh-home', 'profiles', 'web'),
    stageProfileTemplate: async () => ({ status: 'failed', code: 'PROFILE_TEMPLATE_STORE_UNKNOWN', ms: 1 }),
    pnpmStore: async () => null,
    loadInstaller: () => ({
      runInit: async (input) => {
        attempted.push(input);
        failed.pkg.consumeSecret();
        return { code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed' } };
      },
      CAPABILITIES: ['pnpm-from-host', 'pnpm-store'],
    }),
  });
  assert.equal((await failed.shell.outcome).started, true);
  assert.equal(attempted.length, 1, 'the installer runs once, as before');
  assert.equal(attempted[0].argv.includes('--pnpm-store'), false, 'a store nobody named is handed to nobody');
  assert.ok(toldOf(failed, 'first-run.template').some((line) => line.includes('failed')));

  const kept = [];
  const profileDir = join(temp(t), 'dsh-home', 'profiles', 'web');
  mkdirSync(profileDir, { recursive: true });
  const existing = world(t, {
    profileDir,
    stageProfileTemplate: async () => {
      kept.push('asked');
      return { status: 'staged', ms: 1, files: 1, links: 0, storeDir: '/dsh/store/v11' };
    },
  });
  assert.equal((await existing.shell.outcome).started, true);
  assert.equal(kept.length, 0, 'a profile that is already there is not a template’s to replace');
  assert.equal(existsSync(profileDir), true);
  assert.equal(toldOf(existing, 'first-run.template').length, 0);
});
