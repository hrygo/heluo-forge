#!/usr/bin/env node
/**
 * Standalone Coremail Desktop entry (`coremail-standalone` mode).
 *
 * Packaged by `electron-builder.coremail.yml` with zero DSH / Cordis / Playwright
 * dependencies. In `public` network mode, uses a pure Coremail isolated login
 * gate (`coremail-login.mjs`) without IAM unified login, exposes `ControlServer`
 * (`/control/focus`, `/control/release-coremail`, `/control/attach-info`) so
 * native DSH mail workbench & CLI can reuse the running backend and live
 * `AuthBroker` session.
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createServer as netCreateServer } from 'node:net';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  attachLocalApiTokenInjector,
  computeAccountHash,
  createCoremailStandaloneDriver,
  validatePublicProfile,
} from '../drivers/coremail-standalone-driver.mjs';
import { createAuthBroker, importSessionToBackend } from './auth-broker.mjs';
import { createControlServer } from './coexistence-lock.mjs';
import { createDesktopCoremailLogin } from './coremail-login.mjs';
import { createShellLog, LOG_LEVELS, shellLogDirectory } from './log.mjs';
import { primaryRuntimeNodeParts } from './layout.mjs';
import { createOrphanReclaimer } from './orphan-reclaim.mjs';
import { themeBackgroundColor } from './window-chrome.mjs';

/**
 * Dynamically resolve the packaged mail backend CLI entry from
 * `coremail-runtime/package.json` without hardcoding product names.
 */
export function resolveCoremailBackendEntry(runtimeDir) {
  const pkgPath = join(runtimeDir, 'package.json');
  if (!existsSync(pkgPath)) return '';
  try {
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
    const bin = pkg?.bin;
    let rel = '';
    if (typeof bin === 'string') {
      rel = bin;
    } else if (bin && typeof bin === 'object') {
      const first = Object.values(bin).find((v) => typeof v === 'string' && v.trim() !== '');
      if (first) rel = first;
    }
    return rel ? resolve(runtimeDir, rel) : '';
  } catch {
    return '';
  }
}

export function resolveCoremailDataDir({ env = process.env, home = homedir() } = {}) {
  const override = env.COREMAIL_LOCAL_DIR?.trim();
  return override ? resolve(override) : join(home, '.coremail-local');
}

function defaultIsPortAvailable(port) {
  return new Promise((resolvePort) => {
    const srv = netCreateServer();
    srv.unref();
    srv.once('error', () => resolvePort(false));
    srv.listen(port, '127.0.0.1', () => {
      srv.close(() => resolvePort(true));
    });
  });
}

async function waitForHealth(driver, { timeoutMs = 20_000, intervalMs = 250 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await driver.probeHealth(1_500)) return true;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return false;
}

export async function startStandaloneCoremailApp(electron, overrides = {}) {
  const { app, BrowserWindow, nativeTheme, session } = electron;
  const resourcesPath = overrides.resourcesPath ?? process.resourcesPath;
  const userData = overrides.userData ?? app.getPath('userData');
  const dataDir = overrides.dataDir ?? resolveCoremailDataDir();
  const publicProfilePath = overrides.publicProfilePath
    ?? process.env.HELUO_COREMAIL_PUBLIC_PROFILE
    ?? join(resourcesPath, 'public-profile.json');

  const logLevel = process.env.HELUO_DESKTOP_LOG_LEVEL;
  const log = overrides.log ?? createShellLog({
    directory: shellLogDirectory(userData),
    level: LOG_LEVELS.includes(logLevel) ? logLevel : 'info',
    echo: logLevel === 'debug',
  });

  if (app.requestSingleInstanceLock?.() === false) {
    app.quit?.();
    return { started: false, code: 'ANOTHER_INSTANCE' };
  }

  const profile = validatePublicProfile(JSON.parse(readFileSync(publicProfilePath, 'utf8')));
  const runtimeDir = join(resourcesPath, 'coremail-runtime');
  const backendEntry = overrides.backendEntry ?? resolveCoremailBackendEntry(runtimeDir);
  const bundledNode = join(resourcesPath, ...primaryRuntimeNodeParts(process.platform));
  const nodeExecutable = overrides.nodeExecutable ?? (existsSync(bundledNode) ? bundledNode : process.execPath);

  const coremailLogin = overrides.coremailLogin ?? createDesktopCoremailLogin(electron, {
    platform: process.platform,
    onEvent: (evt) => log.info('coremail.login', evt),
  });

  let runtimeConfig = {
    owner: null,
    coremailUrl: profile.coremail.webOrigin,
    accountHash: '',
    accountHint: '',
    sessionKeyPresent: true,
  };
  let isSuspended = false;

  const authBroker = overrides.authBroker ?? createAuthBroker({
    socketPath: process.platform === 'win32' ? null : join(userData, 'auth-broker.sock'),
    pipeName: process.platform === 'win32' ? `coremail-auth-${process.pid}` : null,
    coremailLogin,
    getRuntimeConfig: () => runtimeConfig,
    isSuspended: () => isSuspended,
    log,
  });

  const driver = overrides.driver ?? createCoremailStandaloneDriver({
    appVersion: app.getVersion?.() ?? '1.0.0',
    installDir: dirname(resourcesPath),
    stateDir: userData,
    dataDir,
    publicProfile: profile,
    nodeExecutable,
    backendEntry,
    isPortAvailable: overrides.isPortAvailable ?? defaultIsPortAvailable,
    spawnProcess: overrides.spawnProcess ?? ((exe, args, opts) => spawn(exe, args, {
      ...opts,
      env: { ...process.env, COREMAIL_LOCAL_DIR: dataDir },
    })),
  });

  await driver.preflight();

  const tryLock = overrides.tryLock ?? (() => true);
  const concurrency = await driver.reconcileConcurrency(new AbortController().signal, { tryLock });
  if (concurrency.status !== 'ok') {
    return { started: false, code: 'CONCURRENCY_CONFLICT', existing: concurrency.existing };
  }

  let mainWindow = null;
  let detachInjector = null;
  let brokerInfo = null;

  const controlServer = overrides.controlServer ?? createControlServer({
    socketPath: process.platform === 'win32' ? null : join(userData, 'control.sock'),
    pipeName: process.platform === 'win32' ? `coremail-ctrl-${process.pid}` : null,
    onFocus: async () => {
      if (mainWindow && !mainWindow.isDestroyed?.()) {
        if (mainWindow.isMinimized?.()) mainWindow.restore?.();
        mainWindow.show?.();
        mainWindow.focus?.();
      }
    },
    onReleaseCoremail: async () => {
      await driver.onUpdatePrepare();
      return { ok: true };
    },
    onAttachInfo: async () => driver.getAttachInfo({ authBroker: brokerInfo }),
  });

  const cleanup = async () => {
    detachInjector?.();
    detachInjector = null;
    coremailLogin.cancelAll?.();
    await driver.onIamRevoked?.('quit').catch(() => {});
    await controlServer.stop?.().catch(() => {});
    await authBroker.stop?.().catch(() => {});
  };

  app.on?.('before-quit', () => {
    void cleanup();
  });

  const controlInfo = await controlServer.start();
  concurrency.lock?.updateMetadata({
    controlSocketPath: controlInfo.address,
    controlToken: controlInfo.controlToken,
  });

  // Public pure-Coremail gate (no IAM unified login)
  const initialAuth = await coremailLogin.runInteractive({
    coremailUrl: profile.coremail.webOrigin,
    accountHint: '',
  });
  if (!initialAuth?.ok || !initialAuth.extractedAccount) {
    await cleanup();
    return { started: false, code: initialAuth?.code ?? 'AUTH_FAILED' };
  }

  const canonicalAccountEmail = initialAuth.extractedAccount.trim().toLowerCase();
  const accountHash = computeAccountHash(profile.tenantEnv, canonicalAccountEmail);
  runtimeConfig = {
    ...runtimeConfig,
    accountHash,
    accountHint: canonicalAccountEmail,
  };

  brokerInfo = await authBroker.start();
  const port = await driver.allocatePort();
  const { sessionImportToken, localApiToken } = driver.generateTokens();
  const sessionKey = randomBytes(32).toString('base64');

  const child = driver.spawnRuntime({
    handshake: {
      shellId: 'coremail-standalone',
      canonicalAccountEmail,
      authBroker: {
        transport: brokerInfo.transport,
        ...(brokerInfo.socketPath ? { socketPath: brokerInfo.socketPath } : {}),
        ...(brokerInfo.brokerUrl ? { brokerUrl: brokerInfo.brokerUrl } : {}),
        brokerToken: brokerInfo.brokerToken,
      },
      sessionImportToken,
      localApiToken,
      sessionKey,
    },
  });

  const orphanReclaim = createOrphanReclaimer({
    profile: 'coremail-standalone',
    port: String(port),
    execBasename: 'node',
  });
  void orphanReclaim;

  const healthy = await waitForHealth(driver);
  if (!healthy) {
    await cleanup();
    return { started: false, code: 'HEALTH_TIMEOUT' };
  }

  const origin = `http://127.0.0.1:${port}`;
  await importSessionToBackend({
    origin,
    sessionImportToken,
    payload: {
      sid: initialAuth.sid,
      cookieString: initialAuth.cookieString,
      auth: initialAuth.auth ?? null,
      verifiedAccount: canonicalAccountEmail,
    },
  });

  if (typeof BrowserWindow === 'function') {
    mainWindow = new BrowserWindow({
      width: 1280,
      height: 840,
      show: true,
      backgroundColor: themeBackgroundColor({ dark: Boolean(nativeTheme?.shouldUseDarkColors) }),
      webPreferences: {
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        webSecurity: true,
      },
    });
    runtimeConfig.owner = mainWindow;
    detachInjector = attachLocalApiTokenInjector({
      session: mainWindow.webContents?.session ?? session?.defaultSession,
      expectedOrigin: origin,
      localApiToken,
      getMainFrame: () => mainWindow.webContents?.mainFrame,
    });
    await mainWindow.loadURL?.(`${origin}/?embed=desktop`);
  }

  app.on?.('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed?.()) {
      if (mainWindow.isMinimized?.()) mainWindow.restore?.();
      mainWindow.show?.();
      mainWindow.focus?.();
    }
  });

  return {
    started: true,
    port,
    origin,
    entryUrl: `${origin}/?embed=desktop`,
    accountHash,
    canonicalAccountEmail,
    childPid: child?.pid ?? null,
    cleanup,
  };
}

const isCliEntry = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isCliEntry) {
  const electron = await import('electron');
  await electron.app.whenReady();
  const outcome = await startStandaloneCoremailApp(electron);
  if (!outcome.started) {
    process.stderr.write(`${outcome.code ?? 'FAILED'}\n`);
    electron.app.quit();
    process.exitCode = 1;
  }
}
