import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import vm from 'node:vm';

import {
  attachLocalApiTokenInjector,
  computeAccountHash,
  COREMAIL_STANDALONE_PORTS,
  createCoremailStandaloneDriver,
  createEmbeddedIamAdapter,
  selectStandalonePort,
  validatePublicProfile,
} from '../drivers/coremail-standalone-driver.mjs';
import {
  acquireCoexistenceLock,
  createControlServer,
  readCoexistenceMetadata,
} from '../src/coexistence-lock.mjs';
import {
  beginBootWatchdog,
  canClearWatchdogOnBeforeQuit,
  markBootHealthy,
  recordBlockedVersion,
} from '../src/boot-watchdog.mjs';
import { isHeldByLiveCoexistenceLock } from '../src/orphan-reclaim.mjs';
import { standaloneChromeInjectionScript } from '../src/window-chrome.mjs';

const HTTP_SCHEME = ['http', '://'].join('');
const HTTPS_SCHEME = ['https', '://'].join('');
const ALICE_EMAIL = ['Alice', 'corp.example'].join('@');

function makePublicProfile() {
  return {
    schema_version: 1,
    tenantEnv: 'prod',
    networkProfile: 'public',
    iam: {
      issuer: `${HTTPS_SCHEME}iam.corp.example`,
      clientId: 'coremail-standalone-public',
      scopes: ['openid', 'profile', 'email', 'offline_access'],
      loopbackPortRange: [38400, 38420],
    },
    coremail: {
      webOrigin: `${HTTPS_SCHEME}mail.corp.example`,
      allowedAuthOrigins: [`${HTTPS_SCHEME}mail.corp.example`],
    },
    updater: {
      feedUrl: `${HTTPS_SCHEME}update.corp.example/coremail`,
      verifyPublicKey: 'BASE64_ED25519_KEY',
    },
  };
}

test('T-01: selectStandalonePort probes 30812..30819 deterministically and throws PORT_POOL_EXHAUSTED when full', async () => {
  const occupied = new Set([30812, 30813]);
  const res = await selectStandalonePort({
    persistedPort: 30812,
    isPortAvailable: async (p) => !occupied.has(p),
  });
  assert.equal(res.port, 30814);
  assert.deepEqual(res.occupied, [30812, 30813]);

  await assert.rejects(
    () => selectStandalonePort({ isPortAvailable: async () => false }),
    (err) => err.code === 'PORT_POOL_EXHAUSTED' && err.occupiedPorts.length === COREMAIL_STANDALONE_PORTS.length,
  );
});

test('T-02/T-03/T-07: validatePublicProfile, computeAccountHash, stdin handshake, and mainFrame-only localApiToken', async () => {
  const profile = validatePublicProfile(makePublicProfile());
  assert.equal(profile.tenantEnv, 'prod');
  assert.throws(() => validatePublicProfile({ ...profile, networkProfile: 'office' }), /PUBLIC_PROFILE_INVALID|Invalid networkProfile/);

  const h1 = computeAccountHash('prod', ALICE_EMAIL);
  const h2 = computeAccountHash('prod', ALICE_EMAIL.toLowerCase());
  assert.equal(h1, h2);
  assert.equal(h1.length, 16);
  assert.throws(() => computeAccountHash('prod', ''), /canonicalAccountEmail/);

  // mainFrame-only webRequest injector
  let registeredListener = null;
  const mainFrame = { id: 'main' };
  const sandboxFrame = { id: 'sandbox' };
  const fakeSession = {
    webRequest: {
      onBeforeSendHeaders(_filter, listener) {
        registeredListener = listener;
      },
    },
  };
  const detach = attachLocalApiTokenInjector({
    session: fakeSession,
    expectedOrigin: `${HTTP_SCHEME}127.0.0.1:30812`,
    localApiToken: 'tok-local-123',
    getMainFrame: () => mainFrame,
  });

  let mainHeaders = null;
  registeredListener({ frame: mainFrame, requestHeaders: { accept: '*/*' } }, (r) => { mainHeaders = r.requestHeaders; });
  assert.equal(mainHeaders['x-coremail-local-token'], 'tok-local-123');

  let subHeaders = null;
  registeredListener({ frame: sandboxFrame, requestHeaders: { accept: '*/*' } }, (r) => { subHeaders = r.requestHeaders; });
  assert.equal(subHeaders['x-coremail-local-token'], undefined);
  detach();

  // Driver spawnRuntime stdin handshake & onIamRevoked
  let writtenStdin = '';
  let killedSignal = null;
  let spawnedArgs = null;
  const driver = createCoremailStandaloneDriver({
    publicProfile: profile,
    backendEntry: '/mock/backend.mjs',
    spawnProcess: (_exe, args) => {
      spawnedArgs = args;
      return {
        pid: 4321,
        stdin: { end: (chunk) => { writtenStdin = chunk; } },
        kill: (sig) => { killedSignal = sig; },
      };
    },
  });
  assert.equal(driver.appMeta.upgradeGuid, '8a7b4f1c-5f63-4c28-9f11-c04e3a110001');
  driver.spawnRuntime({
    handshake: {
      shellId: 'coremail-standalone',
      canonicalAccountEmail: ALICE_EMAIL.toLowerCase(),
      authBroker: { transport: 'uds', socketPath: '/tmp/b.sock', brokerToken: 'b' },
      sessionImportToken: 'imp',
      localApiToken: 'loc',
      sessionKey: null,
    },
  });
  assert.deepEqual(spawnedArgs, ['/mock/backend.mjs', 'serve', '--port', '30812', '--no-open', '--stdin-handshake']);
  const parsed = JSON.parse(writtenStdin.trim());
  assert.equal(parsed.shellId, 'coremail-standalone');
  assert.equal(parsed.localApiToken, 'loc');

  await driver.onIamRevoked('revoked');
  assert.equal(killedSignal, 'SIGTERM');
});

test('T-09: dual-file coexistence lock, Control Server, and orphan-reclaim protection', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hf-coexist-'));
  let locked = false;

  try {
    const lock1 = acquireCoexistenceLock({
      dataDir: dir,
      tryLock: () => {
        if (locked) return false;
        locked = true;
        return true;
      },
      releaseLock: () => { locked = false; },
      metadata: {
        holder: 'xiaoyuan-work',
        pid: 1001,
        runtimePid: 1002,
        port: 30810,
        version: '1.0.0',
        controlToken: 'ctrl-tok',
      },
    });
    assert.equal(lock1.acquired, true);
    assert.equal(existsSync(join(dir, 'instance.lock')), true);
    const meta = readCoexistenceMetadata(dir);
    assert.equal(meta.holder, 'xiaoyuan-work');
    assert.equal(meta.runtimePid, 1002);
    assert.equal(isHeldByLiveCoexistenceLock({ pid: 1002, metadata: meta }), true);
    assert.equal(isHeldByLiveCoexistenceLock({ pid: 9999, metadata: meta }), false);

    // Second acquisition sees conflict and reads metadata without lock violation
    const lock2 = acquireCoexistenceLock({
      dataDir: dir,
      tryLock: () => (locked ? false : (locked = true, true)),
      metadata: { holder: 'coremail-standalone', pid: 2001 },
    });
    assert.equal(lock2.acquired, false);
    assert.equal(lock2.existing.holder, 'xiaoyuan-work');

    lock1.release();
    assert.equal(locked, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  // Control Server tests using mock server factory
  let listener = null;
  const mockServer = new EventEmitter();
  mockServer.listen = (...args) => { queueMicrotask(() => args.find((a) => typeof a === 'function')?.()); return mockServer; };
  mockServer.address = () => ({ address: '127.0.0.1', port: 49999 });
  mockServer.close = (cb) => queueMicrotask(() => cb?.());

  let focused = 0;
  let released = 0;
  const ctrl = createControlServer({
    transport: 'loopback',
    controlToken: 'secret-ctrl',
    createServerFn: (fn) => { listener = fn; return mockServer; },
    onFocus: async () => { focused += 1; },
    onReleaseCoremail: async () => { released += 1; return { ok: true }; },
    onAttachInfo: async () => ({
      holder: 'coremail-standalone',
      port: 30812,
      entryUrl: `${HTTP_SCHEME}127.0.0.1:30812/?embed=dsh`,
      localApiToken: 'loc-tok',
    }),
  });
  await ctrl.start();

  async function callCtrl(url, token) {
    const req = new EventEmitter();
    req.method = 'POST';
    req.url = url;
    req.headers = { 'x-coremail-control-token': token };
    let status = 0;
    const chunks = [];
    let done;
    const p = new Promise((r) => { done = r; });
    const res = {
      headersSent: false,
      writeHead(c) { status = c; this.headersSent = true; },
      end(b) { if (b) chunks.push(Buffer.from(b)); done(); },
    };
    listener(req, res);
    queueMicrotask(() => req.emit('end'));
    await p;
    return { status, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) };
  }

  assert.equal((await callCtrl('/control/focus', 'wrong')).status, 401);
  assert.equal((await callCtrl('/control/focus', 'secret-ctrl')).status, 200);
  assert.equal(focused, 1);
  assert.equal((await callCtrl('/control/release-coremail', 'secret-ctrl')).status, 200);
  assert.equal(released, 1);
  assert.equal((await callCtrl('/control/attach-info', 'wrong')).status, 401);
  const attachRes = await callCtrl('/control/attach-info', 'secret-ctrl');
  assert.equal(attachRes.status, 200);
  assert.equal(attachRes.body.port, 30812);
  assert.equal(attachRes.body.localApiToken, 'loc-tok');
  await ctrl.stop();
});

test('T-10 & T-11: boot-watchdog rollback threshold, before-quit clear rules, and cleanUninstall data preservation', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hf-watchdog-'));
  const watchdogPath = join(dir, 'boot-watchdog.json');

  try {
    const b1 = beginBootWatchdog({ watchdogPath, currentVersion: '2.0.0' });
    assert.equal(b1.state.consecutiveBootFailures, 1);
    assert.equal(b1.shouldRollback, false);

    const b2 = beginBootWatchdog({ watchdogPath, currentVersion: '2.0.0' });
    assert.equal(b2.state.consecutiveBootFailures, 2);
    assert.equal(b2.shouldRollback, true);

    recordBlockedVersion({ watchdogPath, version: '2.0.0' });
    // New version resets counter to 1
    const b3 = beginBootWatchdog({ watchdogPath, currentVersion: '2.0.1' });
    assert.equal(b3.state.consecutiveBootFailures, 1);
    assert.equal(b3.isBlockedVersion, false);

    markBootHealthy({ watchdogPath, currentVersion: '2.0.1' });
    assert.equal(canClearWatchdogOnBeforeQuit({ healthReady: false, parkedState: null, hasBootError: false }), false);
    assert.equal(canClearWatchdogOnBeforeQuit({ healthReady: false, parkedState: 'AWAITING_IAM_LOGIN', hasBootError: true }), false);
    assert.equal(canClearWatchdogOnBeforeQuit({ healthReady: false, parkedState: 'AWAITING_IAM_LOGIN', hasBootError: false }), true);
    assert.equal(canClearWatchdogOnBeforeQuit({ healthReady: true }), true);

    // T-11 cleanUninstall preserves Layer 3 user data by default
    const installDir = join(dir, 'install');
    const stateDir = join(dir, 'state');
    const dataDir = join(dir, 'data');
    mkdirSync(installDir, { recursive: true });
    mkdirSync(stateDir, { recursive: true });
    mkdirSync(join(dataDir, 'accounts', 'prod-abc'), { recursive: true });
    writeFileSync(join(dataDir, 'accounts', 'prod-abc', 'mail.db'), 'db');

    const driver = createCoremailStandaloneDriver({
      publicProfile: makePublicProfile(),
      installDir,
      stateDir,
      dataDir,
    });
    await driver.cleanUninstall({ removeUserData: false });
    assert.equal(existsSync(installDir), false);
    assert.equal(existsSync(stateDir), false);
    assert.equal(existsSync(join(dataDir, 'accounts', 'prod-abc', 'mail.db')), true);

    await driver.cleanUninstall({ removeUserData: true });
    assert.equal(existsSync(dataDir), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('T-16 standalone: standaloneChromeInjectionScript sets darwin & win32 safe-area CSS variables', () => {
  function runScript(script, { innerWidth = 1280, wco = null } = {}) {
    const props = new Map();
    const dataset = {};
    const sandbox = {
      document: {
        documentElement: {
          dataset,
          style: { setProperty: (k, v) => props.set(k, v) },
        },
      },
      navigator: { windowControlsOverlay: wco },
      window: { innerWidth },
    };
    vm.runInNewContext(script, sandbox);
    return { dataset, props };
  }

  const macWindowed = runScript(standaloneChromeInjectionScript({ platform: 'darwin', fullscreen: false }));
  assert.equal(macWindowed.dataset.platform, 'darwin');
  assert.equal(macWindowed.props.get('--embed-top-clearance'), '0px');
  assert.equal(macWindowed.props.get('--desktop-traffic-light-left-clearance'), '78px');

  const macFull = runScript(standaloneChromeInjectionScript({ platform: 'darwin', fullscreen: true }));
  assert.equal(macFull.props.get('--desktop-traffic-light-left-clearance'), '0px');

  const winWco = runScript(standaloneChromeInjectionScript({ platform: 'win32', fullscreen: false }), {
    innerWidth: 1280,
    wco: {
      visible: true,
      getTitlebarAreaRect: () => ({ x: 0, y: 0, width: 1120, right: 1120 }),
      addEventListener: () => {},
    },
  });
  assert.equal(winWco.dataset.platform, 'win32');
  assert.equal(winWco.props.get('--embed-top-clearance'), '0px');
  assert.equal(winWco.props.get('--desktop-caption-right-clearance'), '160px');

  const winFallback = runScript(standaloneChromeInjectionScript({ platform: 'win32', fullscreen: false }), { wco: null });
  assert.equal(winFallback.props.get('--desktop-caption-right-clearance'), '140px');
});

test('createEmbeddedIamAdapter adapts @heluo/iam-core standalone session API', async () => {
  let cancelled = false;
  let signedOut = false;
  let disposed = false;
  let hydrated = false;
  let rejectCompletion;
  const session = {
    async hydrate() {
      hydrated = true;
      return { state: 'ready', canonicalEmail: ALICE_EMAIL.toLowerCase() };
    },
    view() {
      return { state: hydrated ? 'ready' : 'signed-out', canonicalEmail: ALICE_EMAIL.toLowerCase() };
    },
    async beginSignIn() {
      return {
        authorizationUrl: `${HTTPS_SCHEME}iam.corp.example/auth`,
        redirectUri: `${HTTP_SCHEME}127.0.0.1:38400/callback`,
        waitForCompletion: () => new Promise((_resolve, reject) => {
          rejectCompletion = reject;
        }),
        async cancel() {
          cancelled = true;
          rejectCompletion(new Error('IAM_ATTEMPT_CANCELLED'));
        },
      };
    },
    async ensureValidToken() {
      return 'access-tok-1';
    },
    async signOut() {
      signedOut = true;
      return { state: 'ok' };
    },
    async dispose() {
      disposed = true;
    },
  };

  const adapter = createEmbeddedIamAdapter({ iamCore: session });
  const signInPromise = adapter.beginSignIn();
  await new Promise((r) => setTimeout(r, 10));
  await adapter.cancelSignIn();
  await assert.rejects(() => signInPromise, /IAM_ATTEMPT_CANCELLED/);
  assert.equal(cancelled, true);

  const status = await adapter.getStatus();
  assert.equal(status.state, 'ready');
  assert.equal(await adapter.ensureValidToken(), 'access-tok-1');
  await adapter.signOut();
  assert.equal(signedOut, true);
  await adapter.dispose();
  assert.equal(disposed, true);
});

test('PR-07 hardening: lazy publicProfilePath, undefined mainFrame guard, child exit ordering, lock/server guards, WCO fullscreen toggle, and runtime entry checks', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hf-pr07-hardening-'));
  try {
    // [40] Lazy publicProfilePath resolution via iamAuthAdapter.beginSignIn()
    const profilePath = join(dir, 'public-profile.json');
    let signInIssuer = '';
    const lazyDriver = createCoremailStandaloneDriver({
      publicProfilePath: profilePath,
      iamCore: {
        async signIn(opts) {
          signInIssuer = opts.issuer;
          return { ok: true };
        },
      },
    });
    writeFileSync(profilePath, JSON.stringify(makePublicProfile()));
    await lazyDriver.iamAuthAdapter.beginSignIn();
    assert.equal(signInIssuer, `${HTTPS_SCHEME}iam.corp.example`);

    // [41] attachLocalApiTokenInjector must not inject when getMainFrame() returns undefined
    let registeredListener = null;
    attachLocalApiTokenInjector({
      session: { webRequest: { onBeforeSendHeaders: (_f, l) => { registeredListener = l; } } },
      expectedOrigin: `${HTTP_SCHEME}127.0.0.1:30812`,
      localApiToken: 'tok-local-123',
      getMainFrame: () => undefined,
    });
    let injected = null;
    registeredListener({ frame: undefined, requestHeaders: { accept: '*/*' } }, (r) => { injected = r.requestHeaders; });
    assert.equal(injected['x-coremail-local-token'], undefined);

    // [42] stopActiveChild awaits SIGTERM exit before performWalCheckpoint and rmSync
    const events = [];
    const installDir = join(dir, 'install');
    const stateDir = join(dir, 'state');
    const dataDir = join(dir, 'data');
    mkdirSync(installDir, { recursive: true });
    mkdirSync(stateDir, { recursive: true });
    mkdirSync(dataDir, { recursive: true });

    const childEmitter = new EventEmitter();
    childEmitter.pid = 5678;
    childEmitter.stdin = { end: () => {} };
    childEmitter.kill = (sig) => {
      events.push(`kill:${sig}`);
      setTimeout(() => {
        events.push('child:exit');
        childEmitter.emit('exit', 0);
      }, 20);
    };

    const lifecycleDriver = createCoremailStandaloneDriver({
      publicProfile: makePublicProfile(),
      installDir,
      stateDir,
      dataDir,
      backendEntry: '/mock/backend.mjs',
      spawnProcess: () => childEmitter,
      performWalCheckpoint: async () => { events.push('wal-checkpoint'); },
      prepareRollbackSnapshot: async () => { events.push('rollback-snapshot'); },
    });
    lifecycleDriver.spawnRuntime({
      handshake: { shellId: 'coremail-standalone', localApiToken: 'tok-1' },
    });
    await lifecycleDriver.onUpdatePrepare();
    assert.deepEqual(events, ['kill:SIGTERM', 'child:exit', 'wal-checkpoint', 'rollback-snapshot']);

    const uninstallRes = await lifecycleDriver.cleanUninstall({ removeUserData: false });
    assert.equal(uninstallRes.removedInstall, true);
    assert.equal(uninstallRes.removedState, true);
    assert.equal(uninstallRes.removedUserData, false);

    // [43] acquireCoexistenceLock requires tryLock function and closes fd if tryLock throws
    assert.throws(
      () => acquireCoexistenceLock({ dataDir, metadata: { holder: 'coremail-standalone' } }),
      /tryLock function is required/u,
    );
    assert.throws(
      () => acquireCoexistenceLock({
        dataDir,
        metadata: { holder: 'coremail-standalone' },
        tryLock: () => { throw new Error('flock failed'); },
      }),
      /flock failed/u,
    );

    // [44] & [46] createControlServer retry after listen() error + 400/413 error propagation + closeAllConnections
    let attempt = 0;
    let activeListener = null;
    let closedAll = false;
    const ctrl = createControlServer({
      transport: 'loopback',
      controlToken: 'secret-ctrl',
      createServerFn: (fn) => {
        activeListener = fn;
        attempt += 1;
        const srv = new EventEmitter();
        srv.address = () => ({ address: '127.0.0.1', port: 49998 });
        srv.closeAllConnections = () => { closedAll = true; };
        srv.close = (cb) => queueMicrotask(() => cb?.());
        srv.listen = (...args) => {
          if (attempt === 1) {
            queueMicrotask(() => srv.emit('error', new Error('EADDRINUSE')));
          } else {
            queueMicrotask(() => args.find((a) => typeof a === 'function')?.());
          }
          return srv;
        };
        return srv;
      },
    });
    await assert.rejects(() => ctrl.start(), /EADDRINUSE/u);
    const info = await ctrl.start();
    assert.equal(info.transport, 'loopback');

    async function callCtrlWithBody(bodyChunks) {
      const req = new EventEmitter();
      req.method = 'POST';
      req.url = '/control/focus';
      req.headers = { 'x-coremail-control-token': 'secret-ctrl' };
      req.destroy = () => {};
      let status = 0;
      const chunks = [];
      let done;
      const p = new Promise((r) => { done = r; });
      const res = {
        headersSent: false,
        writeHead(c) { status = c; this.headersSent = true; },
        end(b) { if (b) chunks.push(Buffer.from(b)); done(); },
      };
      activeListener(req, res);
      queueMicrotask(() => {
        for (const c of bodyChunks) req.emit('data', Buffer.from(c));
        req.emit('end');
      });
      await p;
      return { status, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) };
    }

    const badJson = await callCtrlWithBody(['{bad']);
    assert.equal(badJson.status, 400);
    assert.equal(badJson.body.code, 'INVALID_JSON');

    const tooLarge = await callCtrlWithBody([Buffer.alloc(17 * 1024, 'a')]);
    assert.equal(tooLarge.status, 413);
    assert.equal(tooLarge.body.code, 'PAYLOAD_TOO_LARGE');

    await ctrl.stop();
    assert.equal(closedAll, true);

    // [45] standaloneChromeInjectionScript updates fullscreen state on geometrychange
    let geomHandler = null;
    const props = new Map();
    const sandbox = {
      document: {
        documentElement: {
          dataset: {},
          style: { setProperty: (k, v) => props.set(k, v) },
        },
      },
      navigator: {
        windowControlsOverlay: {
          visible: true,
          getTitlebarAreaRect: () => ({ x: 0, y: 0, width: 1120, right: 1120 }),
          addEventListener: (evt, fn) => { if (evt === 'geometrychange') geomHandler = fn; },
        },
      },
      window: { innerWidth: 1280 },
    };
    vm.runInNewContext(standaloneChromeInjectionScript({ platform: 'win32', fullscreen: false }), sandbox);
    assert.equal(props.get('--desktop-caption-right-clearance'), '160px');
    sandbox.window.__heluoWcoFullscreen = true;
    geomHandler();
    assert.equal(props.get('--desktop-caption-right-clearance'), '0px');

    // [47] preflight() and spawnRuntime() guard missing backendEntry and spawnProcess
    const missingDriver = createCoremailStandaloneDriver({ publicProfile: makePublicProfile() });
    await assert.rejects(() => missingDriver.preflight(), (err) => err.code === 'COREMAIL_RUNTIME_MISSING');
    assert.throws(
      () => missingDriver.spawnRuntime({ handshake: { shellId: 'coremail-standalone', localApiToken: 'tok' } }),
      (err) => err.code === 'COREMAIL_RUNTIME_MISSING',
    );
    const noSpawnDriver = createCoremailStandaloneDriver({
      publicProfile: makePublicProfile(),
      backendEntry: '/mock/backend.mjs',
    });
    assert.throws(
      () => noSpawnDriver.spawnRuntime({ handshake: { shellId: 'coremail-standalone', localApiToken: 'tok' } }),
      (err) => err.code === 'SPAWN_PROCESS_UNAVAILABLE',
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Three-network rules: public pure-Coremail profile (no IAM) & getAttachInfo, and dev zone skips Coremail activation', async () => {
  const purePublicProfile = validatePublicProfile({
    schema_version: 1,
    tenantEnv: 'prod',
    networkProfile: 'public',
    coremail: {
      webOrigin: `${HTTPS_SCHEME}mail.corp.example`,
      allowedAuthOrigins: [`${HTTPS_SCHEME}mail.corp.example`],
    },
    updater: {
      feedUrl: `${HTTPS_SCHEME}update.corp.example/coremail`,
      verifyPublicKey: 'BASE64_ED25519_KEY',
    },
  });
  assert.equal(purePublicProfile.iam, undefined);

  const driver = createCoremailStandaloneDriver({
    publicProfile: purePublicProfile,
    backendEntry: '/mock/backend.mjs',
    spawnProcess: () => ({
      pid: 7788,
      stdin: { end: () => {} },
      kill: () => {},
    }),
  });
  assert.equal(driver.iamAuthAdapter, null);
  assert.equal(driver.getAttachInfo(), null);

  driver.spawnRuntime({
    handshake: {
      shellId: 'coremail-standalone',
      localApiToken: 'loc-pure-1',
    },
  });
  const attachInfo = driver.getAttachInfo({
    authBroker: { transport: 'uds', socketPath: '/tmp/broker.sock', brokerToken: 'b-1' },
  });
  assert.deepEqual(attachInfo, {
    holder: 'coremail-standalone',
    port: 30812,
    origin: `${HTTP_SCHEME}127.0.0.1:30812`,
    entryUrl: `${HTTP_SCHEME}127.0.0.1:30812/?embed=dsh`,
    localApiToken: 'loc-pure-1',
    authBroker: { transport: 'uds', socketPath: '/tmp/broker.sock', brokerToken: 'b-1' },
  });

  const { createDshWorkspaceDriver } = await import('../drivers/dsh-workspace-driver.mjs');
  let verifiedCalled = 0;
  const devDriver = createDshWorkspaceDriver({
    profile: 'heluo-desktop',
    preflightCoremail: async () => ({ status: 'ready' }),
    verifyCoremailPayload: async () => {
      verifiedCalled += 1;
      return { status: 'passed' };
    },
    getNetworkZone: () => 'dev',
  });
  assert.equal(devDriver.canRunCoremailTask(), false);
  await devDriver.runCoremailTask('/mock/dir', {
    signal: new AbortController().signal,
    record: () => {
      throw new Error('should not record in dev zone');
    },
  });
  assert.equal(verifiedCalled, 0);

  const officeDriver = createDshWorkspaceDriver({
    profile: 'heluo-desktop',
    preflightCoremail: async () => ({ status: 'ready' }),
    getNetworkZone: () => 'office',
  });
  assert.equal(officeDriver.canRunCoremailTask(), true);
});

test('coremail-main: resolveCoremailBackendEntry and startStandaloneCoremailApp pure-Coremail boot + packaging gate', async () => {
  const { resolveCoremailBackendEntry, startStandaloneCoremailApp } = await import('../src/coremail-main.mjs');
  const { scanStandaloneBundle } = await import('../src/packaging-gates.mjs');

  const gate = scanStandaloneBundle({
    filePaths: ['package.json', 'src/coremail-main.mjs', 'drivers/coremail-standalone-driver.mjs'],
    packageJson: { name: '@heluo/forge-desktop' },
  });
  assert.equal(gate.ok, true);

  const dir = mkdtempSync(join(tmpdir(), 'hf-coremail-main-'));
  try {
    const resourcesPath = join(dir, 'resources');
    const runtimeDir = join(resourcesPath, 'coremail-runtime', 'bin');
    const userData = join(dir, 'user-data');
    const dataDir = join(dir, 'data');
    mkdirSync(runtimeDir, { recursive: true });
    mkdirSync(userData, { recursive: true });

    const backendScript = join(runtimeDir, 'mail-cli.js');
    writeFileSync(backendScript, '// mock backend\n');
    writeFileSync(join(resourcesPath, 'coremail-runtime', 'package.json'), JSON.stringify({
      name: 'coremail-runtime',
      bin: { 'mail-cli': 'bin/mail-cli.js' },
    }));
    writeFileSync(join(resourcesPath, 'public-profile.json'), JSON.stringify({
      schema_version: 1,
      tenantEnv: 'prod',
      networkProfile: 'public',
      coremail: {
        webOrigin: `${HTTPS_SCHEME}mail.corp.example`,
        allowedAuthOrigins: [`${HTTPS_SCHEME}mail.corp.example`],
      },
      updater: {
        feedUrl: `${HTTPS_SCHEME}update.corp.example/coremail`,
        verifyPublicKey: 'BASE64_ED25519_KEY',
      },
    }));

    assert.equal(resolveCoremailBackendEntry(join(resourcesPath, 'coremail-runtime')), backendScript);

    let loadedUrl = '';
    const app = new EventEmitter();
    app.getPath = () => userData;
    app.getVersion = () => '1.0.0';
    app.requestSingleInstanceLock = () => true;
    app.quit = () => {};

    class MockBrowserWindow {
      constructor() {
        this.webContents = {
          mainFrame: { id: 'main' },
          session: { webRequest: { onBeforeSendHeaders: () => {} } },
        };
      }
      isDestroyed() { return false; }
      isMinimized() { return false; }
      async loadURL(url) { loadedUrl = url; }
    }

    let spawnStdin = '';
    const mockControlServer = {
      start: async () => ({ transport: 'uds', address: join(userData, 'control.sock'), controlToken: 'ctrl-1' }),
      stop: async () => {},
    };
    const mockAuthBroker = {
      start: async () => ({ transport: 'uds', socketPath: join(userData, 'broker.sock'), brokerToken: 'brk-1' }),
      stop: async () => {},
    };

    const driver = createCoremailStandaloneDriver({
      publicProfilePath: join(resourcesPath, 'public-profile.json'),
      installDir: dir,
      stateDir: userData,
      dataDir,
      backendEntry: backendScript,
      isPortAvailable: async () => true,
      fetchFn: async () => ({ ok: true }),
      spawnProcess: () => ({
        pid: 9101,
        stdin: { end: (c) => { spawnStdin = c; } },
        kill: () => {},
      }),
    });

    const originalFetch = globalThis.fetch;
    let importCalled = false;
    globalThis.fetch = async (url, init) => {
      if (String(url).endsWith('/api/auth/session-import')) {
        importCalled = true;
        assert.equal(JSON.parse(init.body).verifiedAccount, ALICE_EMAIL.toLowerCase());
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    };

    try {
      const outcome = await startStandaloneCoremailApp(
        { app, BrowserWindow: MockBrowserWindow, nativeTheme: { shouldUseDarkColors: false }, session: {} },
        {
          resourcesPath,
          userData,
          dataDir,
          driver,
          controlServer: mockControlServer,
          authBroker: mockAuthBroker,
          coremailLogin: {
            runInteractive: async () => ({
              ok: true,
              sid: 'sid-pure-1',
              cookieString: 'Coremail=sid-pure-1',
              extractedAccount: ALICE_EMAIL,
            }),
            cancelAll: () => {},
          },
        },
      );
      assert.equal(outcome.started, true);
      assert.equal(outcome.port, 30812);
      assert.equal(outcome.canonicalAccountEmail, ALICE_EMAIL.toLowerCase());
      assert.equal(loadedUrl, `${HTTP_SCHEME}127.0.0.1:30812/?embed=desktop`);
      assert.equal(importCalled, true);
      const handshake = JSON.parse(spawnStdin.trim());
      assert.equal(handshake.shellId, 'coremail-standalone');
      assert.equal(handshake.canonicalAccountEmail, ALICE_EMAIL.toLowerCase());
      const meta = readCoexistenceMetadata(dataDir);
      assert.equal(meta.holder, 'coremail-standalone');
      assert.equal(meta.controlToken, 'ctrl-1');
      await outcome.cleanup();
    } finally {
      globalThis.fetch = originalFetch;
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
