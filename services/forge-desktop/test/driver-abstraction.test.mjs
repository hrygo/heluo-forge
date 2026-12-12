import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createDesktopIamLogin } from '../src/iam-login.mjs';
import { createRuntime } from '../src/runtime.mjs';
import { startShell } from '../src/shell.mjs';
import { fakeElectron, recordingLog, webProfile } from './helpers/fake-electron.mjs';

const MOCK_ORIGIN = ['http', '://', '127.0.0.1', ':30812'].join('');

test('shell.mjs has zero static imports of dsh-workspace-driver and no hardcoded DSH options', () => {
  const shellSource = readFileSync(new URL('../src/shell.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(shellSource, /dsh-workspace-driver/u);
  assert.doesNotMatch(shellSource, /options\.dshVersion|options\.pnpmStore|options\.embeddedCommand|options\.verifyWorkspace/u);
});

test('startShell boots a standalone RuntimeDriver without any DSH parameters', async () => {
  const fx = fakeElectron();
  const proc = webProfile();
  const calls = [];
  const driver = {
    mode: 'coremail-standalone',
    appMeta: {
      appId: 'com.heluo.coremail.desktop',
      productName: 'Coremail 邮件客户端',
      upgradeGuid: 'standalone-guid',
      userDataDirName: 'coremail-desktop',
    },
    preflight: async () => { calls.push('preflight'); },
    requiresFirstRun: () => false,
    reconcileConcurrency: async () => {
      calls.push('reconcileConcurrency');
      return { status: 'ok' };
    },
    createRuntime,
    spawnRuntime: () => {
      calls.push('spawnRuntime');
      return proc.handle;
    },
    runtimeOptions: { startTimeoutMs: 5_000, stopGraceMs: 1_000 },
  };

  const { outcome } = startShell(fx.electron, {
    platform: 'linux',
    assetsCandidates: [],
    bindHost: '127.0.0.1',
    driver,
    env: { PATH: '/usr/bin' },
    trayIcon: '/apps/tray.png',
    statusPage: '/brand/status.html',
    log: recordingLog(),
  });

  const result = await outcome;
  assert.equal(result.started, true);
  assert.deepEqual(calls, ['preflight', 'reconcileConcurrency', 'spawnRuntime']);
});

test('createDesktopIamLogin delegates sign-in to an injected IamAuthAdapter', async () => {
  const fx = fakeElectron();
  const events = [];
  const adapterCalls = [];
  const authAdapter = {
    mode: 'embedded',
    async beginSignIn({ origin }) {
      adapterCalls.push(['beginSignIn', origin]);
      return {
        ok: true,
        httpStatus: 200,
        bodyInvalid: false,
        result: {
          view: { loginPresentation: 'desktop', state: 'ready' },
          authorizationUrl: null,
        },
      };
    },
    async cancelSignIn() {
      adapterCalls.push(['cancelSignIn']);
      return { state: 'signed-out' };
    },
  };

  const login = createDesktopIamLogin(fx.electron, {
    authAdapter,
    onEvent: (event) => events.push(event),
  });
  const owner = new fx.electron.BrowserWindow({ width: 800, height: 600 });
  login.open({
    owner,
    workspace: { session: fx.session.defaultSession },
    origin: MOCK_ORIGIN,
    displayName: 'Coremail',
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(adapterCalls, [['beginSignIn', MOCK_ORIGIN]]);
  assert.equal(events.some((e) => e.type === 'finish' && e.reason === 'success'), true);
});

test("createDesktopIamLogin cancels unconfirmed cancellation on retry and surfaces cancelUnconfirmed when cancel fails", async () => {
  const fx = fakeElectron();
  const dialogs = [];
  fx.electron.dialog.showMessageBox = async (_owner, opts) => {
    dialogs.push(opts.message);
    return { response: 0 };
  };
  let cancelCalls = 0;
  let beginCalls = 0;
  const authAdapter = {
    mode: "embedded",
    async beginSignIn() {
      beginCalls += 1;
      return { ok: false, httpStatus: 500, bodyInvalid: false, result: { error: { code: "IAM_UNREACHABLE" } } };
    },
    async cancelSignIn(ctx) {
      cancelCalls += 1;
      assert.ok(ctx.workspaceSession);
      assert.equal(ctx.origin, MOCK_ORIGIN);
      return cancelCalls === 1 ? null : { state: "signed-out" };
    },
  };
  const login = createDesktopIamLogin(fx.electron, { authAdapter });
  const owner = new fx.electron.BrowserWindow({ width: 800, height: 600 });

  login.open({ owner, workspace: { session: fx.session.defaultSession }, origin: MOCK_ORIGIN });
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(cancelCalls, 1);
  assert.equal(beginCalls, 1);
  assert.match(dialogs[0], /暂时无法确认上次登录已取消/);

  login.open({ owner, workspace: { session: fx.session.defaultSession }, origin: MOCK_ORIGIN });
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(cancelCalls, 3);
  assert.equal(beginCalls, 2);
});

test("startShell aborts on reconcileConcurrency cancelled/blocked and aborts signal on timeout", async () => {
  for (const status of ["cancelled", "blocked"]) {
    const fx = fakeElectron();
    const calls = [];
    const driver = {
      mode: "coremail-standalone",
      appMeta: { appId: "com.test.app", productName: "Test", upgradeGuid: "g", userDataDirName: "t" },
      requiresFirstRun: () => false,
      reconcileConcurrency: async () => ({ status, code: "CONCURRENCY_" + status.toUpperCase() }),
      createRuntime,
      spawnRuntime: () => {
        calls.push("spawnRuntime");
        return webProfile().handle;
      },
    };
    const { outcome } = startShell(fx.electron, {
      platform: "linux",
      assetsCandidates: [],
      bindHost: "127.0.0.1",
      driver,
      env: { PATH: "/usr/bin" },
      trayIcon: "/apps/tray.png",
      statusPage: "/brand/status.html",
      log: recordingLog(),
    });
    const result = await outcome;
    assert.equal(result.started, false);
    assert.equal(result.code, "CONCURRENCY_" + status.toUpperCase());
    assert.deepEqual(calls, []);
  }

  const fx = fakeElectron();
  let aborted = false;
  const driver = {
    mode: "coremail-standalone",
    appMeta: { appId: "com.test.app", productName: "Test", upgradeGuid: "g", userDataDirName: "t" },
    requiresFirstRun: () => false,
    reconcileConcurrency: (signal) => new Promise((resolve) => {
      signal.addEventListener("abort", () => {
        aborted = true;
        resolve({ status: "cancelled", code: "STOPPED" });
      }, { once: true });
    }),
    createRuntime,
    spawnRuntime: () => webProfile().handle,
  };
  const { outcome } = startShell(fx.electron, {
    platform: "linux",
    assetsCandidates: [],
    bindHost: "127.0.0.1",
    driver,
    env: { PATH: "/usr/bin" },
    trayIcon: "/apps/tray.png",
    statusPage: "/brand/status.html",
    concurrencyTimeoutMs: 30,
    log: recordingLog(),
  });
  const result = await outcome;
  assert.equal(aborted, true);
  assert.equal(result.started, false);
});

test("createDshWorkspaceDriver wires loadInstaller, iamAuthAdapter and reconcileConcurrency", async () => {
  const { createDshWorkspaceDriver } = await import("../drivers/dsh-workspace-driver.mjs");
  const driver = createDshWorkspaceDriver({
    profile: "heluo-desktop",
    dshVersion: "1.2.3",
    loadInstaller: async () => ({ ok: true }),
  });
  assert.equal(driver.mode, "workspace-fusion");
  assert.equal(driver.iamAuthAdapter.mode, "dsh-http");
  assert.deepEqual(await driver.reconcileConcurrency(new AbortController().signal), { status: "ok" });
});
