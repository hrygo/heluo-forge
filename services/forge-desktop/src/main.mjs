#!/usr/bin/env node
/**
 * Program entry of the desktop shell: the real `electron`, the paths of the
 * installed app, and nothing else. Every decision lives in the modules beside
 * this file; `shell.mjs` connects them.
 *
 * Not exercised by the offline tests: they drive `shell.mjs` through a
 * stand-in for `electron`. The paths below describe the layout the packaging
 * step will stage and are confirmed when the first installer is built.
 */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { connect as netConnect } from 'node:net';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as electron from 'electron';

import { COMPILE_CACHE_VARIABLE, compileCacheDirectory, compileCacheEnvironment, observeHostStartup, pruneStaleCompileCaches, requestCacheFlush } from './compile-cache.mjs';
import { INSTALL_TIMING_FILE, diagnosticLogPath } from './diagnostic.mjs';
import { fail } from './errors.mjs';
import { isManagedDebSecretSource, installerMatchesBundled, readEmbeddedDshVersion, verifyProfileForWorkspace } from './first-run.mjs';
import { LOG_LEVELS, captureProcessFailures, createShellLog, shellLogDirectory } from './log.mjs';
import { APP_ARCHIVE_PARTS, ASSETS_DIR, BIN_DIR, DSH_ENTRY_PARTS, DISPLAY_PICKER_PAGE_PARTS, EMBEDDED_ENTRY, PRIMARY_RUNTIME_PNPM_PARTS, STATUS_PAGE_PARTS, TRAY_ICON_PARTS, UPDATE_PAGE_PARTS, primaryRuntimeNodeParts, windowIconParts } from './layout.mjs';
import { resolvePnpmStore } from './pnpm-store.mjs';
import { embeddedExec, embeddedScriptExec, embeddedToolchainExec, runCommand } from './process.mjs';
import { createOrphanReclaimer } from './orphan-reclaim.mjs';
import { primaryRuntimeVariable } from './primary-runtime.mjs';
import { createRuntime } from './runtime.mjs';
import { createRuntimePidStore } from './runtime-pid.mjs';
import { createIamChannel } from './iam-channel.mjs';
import { createCoremailChannel } from './coremail-channel.mjs';
import { createNotifyChannel } from './notify-channel.mjs';
import { desktopTelemetry } from './telemetry/index.mjs';
import { startShell } from './shell.mjs';
import { bundledPulsarEnvironment, childEnvironment, createLoginEnvironment, heluoForgeCliBinDir } from './shell-env.mjs';

// The updater (`./updater.mjs`) and the IAM connectivity probe
// (`./iam-probe.mjs`) are loaded where they are first needed — an update
// setting read, a diagnosis run — and not on the way to the first frame.

/**
 * The one profile the shell owns, under `$DSH_HOME/profiles/`. Not `web`: that
 * is the upstream default profile's name, and one profile for both let either
 * side change the other's plugins, patch layer and lockfile. Not `desktop`: the dsh
 * command line reserves that name for the official Desktop application. The
 * name is a custom one the installer accepts and creates from the web template.
 * What is shared across profiles is kept above them: sessions and sign-in
 * state under `$DSH_HOME`.
 */
const PROFILE = 'heluo-desktop';
const BIND_HOST = '127.0.0.1';
/**
 * The one port the shell's service listens on. It is fixed so the window keeps
 * the same origin from one start to the next: the Web client keeps drafts,
 * shortcut overrides and layout state in the window's storage, which is keyed
 * by origin, and an origin includes the port. A port handed out by the system
 * (`0`) resets all of that on every start.
 *
 * 30810 is assigned to no one at IANA, lies below the lowest default ephemeral
 * range (Linux starts at 32768), and is not dsh's default (3080). What a fixed
 * port costs is that another program on it stops the shell from starting
 * (`PORT_CONFLICT`).
 */
const PORT = '30810';
// Inside the archive, where the embedded runtime travels; checked for here, started only through the entry.
const DSH_ENTRY = join(process.resourcesPath, ...APP_ARCHIVE_PARTS, ...DSH_ENTRY_PARTS);
// The package manager of every dsh package operation: the Node and the pnpm of
// the bundled runtime, whose manifest the environment assembly already accepted.
const RUNTIME_NODE = join(process.resourcesPath, ...primaryRuntimeNodeParts(process.platform));
const RUNTIME_PNPM = join(process.resourcesPath, ...PRIMARY_RUNTIME_PNPM_PARTS);
const TRAY_ICON = join(process.resourcesPath, ...TRAY_ICON_PARTS);
const WINDOW_ICON_PARTS = windowIconParts(process.platform);
const WINDOW_ICON = WINDOW_ICON_PARTS === null ? undefined : join(process.resourcesPath, ...WINDOW_ICON_PARTS);
const RUNTIME_LOCK = join(dirname(fileURLToPath(import.meta.url)), '..', 'runtime-lock.json');

// Bind the Windows AppUserModelId to the NSIS shortcut identity before creating any window so taskbar icons associate cleanly.
if (process.platform === 'win32' && typeof electron.app.setAppUserModelId === 'function') {
  try {
    const metadata = JSON.parse(readFileSync(join(electron.app.getAppPath(), 'package.json'), 'utf8'));
    if (typeof metadata?.heluoAppId === 'string' && metadata.heluoAppId.trim() !== '') {
      electron.app.setAppUserModelId(metadata.heluoAppId.trim());
    }
  } catch {
    // Non-fatal in unpackaged dev runs where extraMetadata is absent.
  }
}
const FOUNDATION_WEB_PATCH = fileURLToPath(new URL('./foundation-web.patch.yml', import.meta.url));
const BUNDLED_INSTALLER = fileURLToPath(new URL('./init-enterprise-plugin.mjs', import.meta.url));
const USER_DATA = electron.app.getPath('userData');
/**
 * The shell's own log (`log.mjs`): a file per day under the user data, made
 * before anything else so that whatever happens next has a place to be
 * written. `HELUO_DESKTOP_LOG_LEVEL` names the lowest level kept; `debug` also
 * repeats every line to the terminal, which is what a run from a script wants.
 */
const LOG_LEVEL = process.env.HELUO_DESKTOP_LOG_LEVEL;
const SHELL_LOG = createShellLog({
  directory: shellLogDirectory(USER_DATA),
  level: LOG_LEVELS.includes(LOG_LEVEL) ? LOG_LEVEL : 'info',
  echo: LOG_LEVEL === 'debug',
});
captureProcessFailures(SHELL_LOG);
/**
 * The lease of the profile process this shell spawns, under the user data:
 * while the process runs, the file names it, so that the next boot can tell a
 * leftover of a shell killed outright (which never got to drop the file) apart
 * from a stranger's program on the same port. The reclaim itself verifies the
 * process's command line before any signal, on every platform.
 */
const RUNTIME_PID_PATH = join(USER_DATA, 'runtime-pid.json');
const runtimePidStore = createRuntimePidStore({
  path: RUNTIME_PID_PATH,
  onError: () => SHELL_LOG.warn('runtime.pid-lease-unwritable'),
});
const orphanReclaim = createOrphanReclaimer({
  profile: PROFILE,
  port: PORT,
  entryBasename: basename(EMBEDDED_ENTRY),
  execBasename: basename(process.execPath),
  store: runtimePidStore,
});

/**
 * The login shell's part of the environment of the app's children
 * (`shell-env.mjs`). The shell's last answer is kept under the user data and
 * used while it stands, so that a daily start does not wait for the shell.
 * `HELUO_DESKTOP_REFRESH_ENV=1` has the shell asked whatever was kept — for
 * whoever finds the terminal and the app disagreeing — and the answer is kept
 * all the same.
 */
const LOGIN_ENVIRONMENT = createLoginEnvironment({
  env: process.env,
  cachePath: join(USER_DATA, 'shell-env-cache.bin'),
  keyPath: join(USER_DATA, 'shell-env-cache.key'),
  useCache: process.env.HELUO_DESKTOP_REFRESH_ENV !== '1',
  ask: ([shell, ...args], { signal } = {}) => runCommand(shell, args, { timeout: 5_000, signal }),
  onFailure: (failure) => SHELL_LOG.warn('shell-env.unavailable', { code: 'SHELL_ENV_UNAVAILABLE', ...failure }),
});
// A probe of the login shell under way when the app is asked to leave is ended, not left behind.
let loginProbe = null;
electron.app.on('before-quit', () => loginProbe?.abort());

/** The DSH home directory. The rule is the installer's own for `$DSH_HOME` (dshHomeOf): the two must change together. */
function dshHomeDirectory(env) {
  return resolve(env.DSH_HOME?.trim() || join(homedir(), '.dsh'));
}

/** The directory of the profile the shell installs into. */
function profileDirectory(env) {
  return join(dshHomeDirectory(env), 'profiles', PROFILE);
}

let telemetry;
let iamChannel;
let coremailChannel;
let coremailEmailDomain = null;
let notifyChannel;
/**
 * The shell's profile process: this app's binary as Node, running the embedded
 * dsh through the shell's entry. It listens on the shell's own fixed port, so a
 * terminal `dsh web` can run at the same time and the window's origin stays put.
 */
function spawnProfile(env) {
  return (foundation = false, onHostLoaded) => {
    const guard = foundation ? ['--patch', FOUNDATION_WEB_PATCH] : [];
    const child = spawn(process.execPath, [EMBEDDED_ENTRY, '--profile', PROFILE, ...guard, '--host', BIND_HOST, '--port', PORT, '--no-open'], {
      env: { ...env, ELECTRON_RUN_AS_NODE: '1', HELUO_IAM_DESKTOP: '1', HELUO_FORGE_IAM_URL: `http://${BIND_HOST}:${PORT}` },
      // The IPC handle carries the channels the shell and the Host's base speak on: telemetry's,
      // the sign-in session's, and confirmation notifications. Each decides for itself whether it is in use.
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      windowsHide: true,
    });
    try { telemetry?.attach?.(child); } catch { SHELL_LOG.warn('telemetry.unavailable', { code: 'ATTACH' }); }
    iamChannel?.attach(child);
    coremailChannel?.attach(child);
    notifyChannel?.attach(child);
    const flushOnLoad = process.platform === 'win32' && Boolean(env[COMPILE_CACHE_VARIABLE]);
    observeHostStartup(child, onHostLoaded, flushOnLoad ? (fields) => SHELL_LOG.info('runtime.cache-flush', fields) : null);
    return {
      pid: child.pid,
      workspaceLoaded: () => {
        if (flushOnLoad) requestCacheFlush(child);
      },
      kill: (signal) => child.kill(signal),
      exited: new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal }))),
      output: child.stdout,
      errors: child.stderr,
    };
  };
}

/** Lightweight loopback TCP liveness probe for the embedded dsh service. */
function probeLocalService(timeoutMs = 2_000) {
  return new Promise((resolve) => {
    let settled = false;
    const socket = netConnect({ host: BIND_HOST, port: Number(PORT) });
    const finish = (alive) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(alive);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

async function resolveUpdater(trustedPackageDir, { readNetworkZoneRecord }) {
  const { readUpdateConfig, detectWindowsInstallKind, createUpdater, readWindowsInstallScope, isDedicatedAppDir } = await import('./updater.mjs');
  const config = await readUpdateConfig(trustedPackageDir, { readNetworkZoneRecord }).catch(() => null);
  if (config === null) return null;
  return createUpdater({
    currentVersion: electron.app.getVersion(),
    platform: process.platform,
    nsisInstallDir: process.platform === 'win32' ? dirname(process.execPath) : null,
    resolveNsisScope: async () => {
      const metadata = JSON.parse(readFileSync(join(electron.app.getAppPath(), 'package.json'), 'utf8'));
      return readWindowsInstallScope({ guid: metadata.heluoUpgradeGuid, execPath: process.execPath });
    },
    feedUrl: config.feedUrl,
    channel: config.channel,
    publicKey: config.publicKey ?? null,
    requireSignature: Boolean(config.publicKey),
    cacheDir: join(electron.app.getPath('userData'), 'updates'),
  });
}

async function main() {
  let resolvedEnv = null;
  // The login shell's part of `resolvedEnv`, for whoever asks the shell again to say what changed.
  let resolvedLayer = null;
  // Where that part came from in this start: `cache`, `live` or `fallback`.
  let envSource = null;
  let loginPathVerified = false;
  // The PATH a new terminal inherits, when the login shell could report one. It is the
  // only evidence that a directory already on it needs no startup edit; the installer
  // never guesses this from its own inherited environment.
  let loginPath = null;
  const dshVersion = readEmbeddedDshVersion(RUNTIME_LOCK);
  const compileCache = compileCacheDirectory({
    platform: process.platform,
    env: process.env,
    userData: USER_DATA,
    appVersion: electron.app.getVersion(),
    dshVersion,
    nodeVersion: process.versions.node,
    arch: process.arch,
  });
  const compileCacheEnv = compileCacheEnvironment({ env: process.env, directory: compileCache.directory });
  if (compileCacheEnv[COMPILE_CACHE_VARIABLE] !== undefined) {
    const pruneTimer = setTimeout(() => {
      void pruneStaleCompileCaches(compileCache.root, compileCache.key);
    }, 10_000);
    pruneTimer.unref?.();
    electron.app.once('before-quit', () => clearTimeout(pruneTimer));
  }

  /**
   * The environment of the app's children, once the login shell's part of it is had.
   * The PATH a new terminal inherits is the one the shell reported, or the GUI's
   * where the shell left it alone.
   */
  function childrenOf(layer, source) {
    const terminalPath = source === 'fallback' ? undefined : layer.PATH ?? process.env.PATH;
    loginPathVerified = process.platform === 'win32' || typeof terminalPath === 'string';
    loginPath = process.platform !== 'win32' && typeof terminalPath === 'string' ? terminalPath : null;
    const mergedEnv = { ...process.env, ...layer };
    const runtimeDepsBin = join(dshHomeDirectory(mergedEnv), 'runtime-deps', 'bin');
    const heluoForgeCliBin = heluoForgeCliBinDir({ env: mergedEnv });
    return {
      ...childEnvironment(process.env, layer, {
        prepend: [join(process.resourcesPath, BIN_DIR)],
        append: [runtimeDepsBin, heluoForgeCliBin],
      }),
      ...primaryRuntimeVariable(process.resourcesPath),
      ...bundledPulsarEnvironment(process.resourcesPath),
      ...compileCacheEnv,
    };
  }
  async function environmentForChildren() {
    // The window is already up while the login shell runs, where it is asked at all. Each
    // attempt is bounded, so a shell profile that hangs, or waits on the network, holds the
    // first child back for seconds rather than for as long as it takes.
    const { layer, source } = await LOGIN_ENVIRONMENT.resolve();
    resolvedLayer = layer;
    envSource = source;
    return childrenOf(layer, source);
  }

  /**
   * The login shell asked again, for whoever needs the terminal as it is now.
   * Its answer is kept for the next start. Null when it gave none, and then the
   * environment of this start is all there is.
   */
  async function refreshEnv() {
    if (process.platform === 'win32' || resolvedEnv === null) return null;
    const controller = new AbortController();
    loginProbe = controller;
    let layer;
    try {
      layer = await LOGIN_ENVIRONMENT.refresh({ signal: controller.signal });
    } finally {
      if (loginProbe === controller) loginProbe = null;
    }
    if (layer === null) return null;
    // How much of the shell's part differs from this start's is counted; a value may be a secret, so none is named.
    SHELL_LOG.debug('shell-env.refreshed', {
      changed: [...new Set([...Object.keys(layer), ...Object.keys(resolvedLayer)])].filter((name) => layer[name] !== resolvedLayer[name]).length,
    });
    return childrenOf(layer, 'live');
  }
  const requireResolvedEnv = () => {
    if (resolvedEnv === null) fail('BAD_ARGUMENT', 'child environment was not resolved before use');
    return resolvedEnv;
  };
  const assetsCandidates = [join(process.resourcesPath, ASSETS_DIR), join(dirname(process.execPath), ASSETS_DIR)];
  SHELL_LOG.info('process.start', {
    version: electron.app.getVersion(),
    electron: process.versions.electron,
    node: process.versions.node,
    arch: process.arch,
    log: SHELL_LOG.path(),
  });
  const loadInstaller = (path) => import(pathToFileURL(path).href);
  const loadBundledInstaller = async () => await import('./init-enterprise-plugin.mjs');
  const exec = (...args) => {
    const env = requireResolvedEnv();
    return embeddedExec({ command: process.execPath, entry: EMBEDDED_ENTRY, env })(...args);
  };
  try {
    telemetry = desktopTelemetry({
      directory: USER_DATA, appVersion: electron.app.getVersion(), dshVersion,
      electronVersion: process.versions.electron, platform: process.platform + '-' + process.arch,
      onError: code => SHELL_LOG.warn('telemetry.unavailable', { code }),
    });
  } catch {
    telemetry = null;
    SHELL_LOG.warn('telemetry.unavailable', { code: 'INIT' });
  }
  electron.app.on('will-quit', () => {
    if (typeof electron.app.isReady !== 'function' || electron.app.isReady()) {
      try {
        electron.globalShortcut?.unregisterAll?.();
      } catch {
        // Electron refuses globalShortcut before app ready; never block teardown.
      }
    }
    try {
      const stopped = telemetry?.stop();
      void Promise.resolve(stopped).catch(() => {});
    } catch { /* optional telemetry */ }
  });
  // The system file-manager entries that launch this shell with `--heluo-action`.
  // Missing or unchanged entries keep a normal start free of writes; the commands
  // run asynchronously so they never block the first frame, and a failure never
  // blocks the app and never logs a path.
  if (electron.app.isPackaged) {
    electron.app.whenReady().then(async () => {
      try {
        const { createDesktopIntegration, macBundlePathOf } = await import('./desktop-integration.mjs');
        const outcome = await createDesktopIntegration({
          platform: process.platform,
          execPath: process.execPath,
          appBundlePath: process.platform === 'darwin' ? (macBundlePathOf(process.execPath) ?? undefined) : undefined,
          userDataDir: USER_DATA,
          homeDir: homedir(),
          env: process.env,
        }).ensureAsync();
        if (outcome.failures?.length) SHELL_LOG.warn('desktop.integration-partial', { failures: outcome.failures.map(({ command }) => command) });
        else SHELL_LOG.info('desktop.integration', { status: outcome.status, changed: outcome.changed });
      } catch (error) {
        SHELL_LOG.warn('desktop.integration-failed', { code: typeof error?.code === 'string' ? error.code : null });
      }
    });
  }
  iamChannel = createIamChannel({ onEvent: ({ code }) => SHELL_LOG.warn('iam.channel', { code }) });
  coremailChannel = createCoremailChannel({
    getEmailDomain: () => coremailEmailDomain,
    onEvent: ({ code }) => SHELL_LOG.warn('coremail.channel', { code }),
  });
  notifyChannel = createNotifyChannel({ onEvent: ({ code }) => SHELL_LOG.warn('notify.channel', { code }) });
  await startShell(electron, {
    telemetry,
    iamChannel,
    coremailChannel,
    notifyChannel,
    onCoremailConfig: (mailConfig) => {
      coremailEmailDomain = typeof mailConfig?.emailDomain === 'string' ? mailConfig.emailDomain : null;
    },
    platform: process.platform,
    assetsCandidates,
    markerPath: join(USER_DATA, 'first-run.json'),
    // Where the authentication window's last user-chosen size is remembered.
    iamWindowSizePath: join(USER_DATA, 'iam-window-size.json'),
    // Where the persisted IAM sign-in session's origin and principal are remembered across restarts.
    iamSessionMetaPath: join(USER_DATA, 'iam-session-meta.json'),
    // Where the main window's last geometry is remembered.
    windowStatePath: join(USER_DATA, 'window-state.json'),
    // Where desktop-native preferences (zoom, login item, global hotkey) are remembered.
    preferencesPath: join(USER_DATA, 'preferences.json'),
    isPackaged: electron.app.isPackaged === true,
    argv: process.argv,
    allowDevTools: process.env.HELUO_DESKTOP_DEVTOOLS === '1',
    // The first run and every reported failure are written here; the status page names the file.
    diagnosticLog: diagnosticLogPath(USER_DATA),
    // The Windows installer writes its own timings beside the resources it installs; startup copies them into the log.
    installTimingPath: join(process.resourcesPath, INSTALL_TIMING_FILE),
    // What the shell did and when, beside that file.
    log: SHELL_LOG,
    appVersion: electron.app.getVersion(),
    profile: PROFILE,
    resolveProfileDir: profileDirectory,
    dshVersion,
    bindHost: BIND_HOST,
    // The embedded runtime is where the installer put it, and every package
    // operation runs the pnpm of the bundled runtime. Said here, that is an
    // explanation; found missing later, each is a service that leaves at once.
    preflight: () => {
      if (!existsSync(DSH_ENTRY)) fail('EMBEDDED_RUNTIME_MISSING', 'the embedded runtime entry is missing');
      if (!existsSync(RUNTIME_NODE) || !existsSync(RUNTIME_PNPM)) fail('EMBEDDED_RUNTIME_MISSING', 'the bundled runtime entry the package operations run from is missing');
    },
    embeddedCommand: process.execPath,
    cliNode: RUNTIME_NODE,
    loginPathVerified: () => loginPathVerified,
    loginPath: () => loginPath,
    // Where the login shell's part of the environment came from in this start, for the log.
    envSource: () => envSource,
    resolveEnv: async () => {
      resolvedEnv = await environmentForChildren();
      if (resolvedEnv.DSH_TELEMETRY_DISABLED) {
        try {
          const stopped = telemetry?.stop();
          void Promise.resolve(stopped).catch(() => {});
        } catch { /* optional telemetry */ }
      }
      return resolvedEnv;
    },
    refreshEnv,
    // The installer may run only the embedded runtime: this binary as Node, through the shell's entry,
    // which hands dsh the bundled pnpm for every package operation. The plugin's own CLI — the secret
    // provisioning commands — runs through the script executor instead: dsh would read that script's
    // path as a profile name, so nothing of dsh is put in front of it.
    exec,
    toolExec: (...args) => {
      const env = requireResolvedEnv();
      return embeddedToolchainExec({ env })(...args);
    },
    scriptExec: (...args) => {
      const env = requireResolvedEnv();
      return embeddedScriptExec({ command: RUNTIME_NODE, profileDir: profileDirectory(env), env, electronAsNode: false })(...args);
    },
    // The whole installer module, not just its entry: the first run reads from
    // it what the installer is able to accept before handing anything over.
    loadInstaller,
    preflightDesktopDelivery: (installer, directory) => {
      if (typeof installer.preflightDesktopDelivery !== 'function') {
        fail('INSTALLER_CAPABILITY_MISSING', 'the employee package cannot prepare persistent plugin archives; use the employee package built with this application');
      }
      installer.preflightDesktopDelivery(directory, { retainSecretSource: isManagedDebSecretSource(directory) });
    },
    // The store the bundled pnpm resolves for the shell's profile, asked of
    // that pnpm once per first-run attempt in the setting the package
    // operations will see. A store it cannot name is simply not handed over:
    // the installer then meets a mismatching store the reactive way.
    pnpmStore: () => {
      const env = requireResolvedEnv();
      const cwd = profileDirectory(env);
      if (!existsSync(join(cwd, 'node_modules', '.modules.yaml'))) return null;
      return resolvePnpmStore({ nodeEntry: RUNTIME_NODE, pnpmEntry: RUNTIME_PNPM, cwd, env, isolateUserConfig: true });
    },
    // The profile the build pre-assembled, put in place where there is none; the
    // store it must record is asked of the bundled pnpm, as the probe above asks it.
    // Parsed only when a first run has no profile: the archive code it needs is not
    // read on the way to the window.
    stageProfileTemplate: async (input) => {
      const env = requireResolvedEnv();
      const { stageProfileTemplate } = await import('./profile-template.mjs');
      return stageProfileTemplate({
        ...input,
        resourcesPath: process.resourcesPath,
        dshHome: dshHomeDirectory(env),
        env,
        resolveStoreDir: ({ cwd }) => resolvePnpmStore({ nodeEntry: RUNTIME_NODE, pnpmEntry: RUNTIME_PNPM, cwd, env, isolateUserConfig: true }),
      });
    },
    runtimePatch: FOUNDATION_WEB_PATCH,
    installerMatchesBundled: (path) => installerMatchesBundled(path, BUNDLED_INSTALLER),
    // The packaged shell owns revalidation. First run provides no cancellation
    // (quit waits for the transaction); its read-only commands still wait for close.
    verifyWorkspace: (signal = new AbortController().signal, onTiming) => {
      const env = requireResolvedEnv();
      return verifyProfileForWorkspace({
        profileDir: profileDirectory(env), profile: PROFILE, dsh: process.execPath, env,
        runtimePatch: FOUNDATION_WEB_PATCH,
        exec: (bin, args, options) => exec(bin, args, { ...options, signal }),
        verifyInstalled: async (input) => {
          signal.throwIfAborted();
          const { verifyInstalledFoundation } = await loadBundledInstaller();
          signal.throwIfAborted();
          return verifyInstalledFoundation({ ...input, pairedProbe: true, signal, onTiming });
        },
      });
    },
    createRuntime,
    spawnProfile: (foundation, onHostLoaded) => spawnProfile(requireResolvedEnv())(foundation, onHostLoaded),
    port: PORT,
    runtimePidStore,
    orphanReclaim,
    trayIcon: TRAY_ICON,
    windowIcon: WINDOW_ICON !== undefined && existsSync(WINDOW_ICON) ? WINDOW_ICON : undefined,
    statusPage: join(process.resourcesPath, ...STATUS_PAGE_PARTS),
    updatePage: join(process.resourcesPath, ...UPDATE_PAGE_PARTS),
    displayPickerPage: join(process.resourcesPath, ...DISPLAY_PICKER_PAGE_PARTS),
    updateStatePath: join(USER_DATA, 'updates', 'notice.json'),
    allowMockIam: process.env.HELUO_DESKTOP_IAM_MOCK === '1',
    probeIam: async (url) => (await import('./iam-probe.mjs')).probeIam(url),
    probeLocalService,
    resolveUpdater,
    prepareDesktopRollback: async () => {
      try {
        const { runInit } = await loadBundledInstaller();
        const env = resolvedEnv ?? await environmentForChildren();
        const outcome = await runInit({
          argv: ['--prepare-desktop-rollback', '--profile', PROFILE, '--maintenance', '--json'],
          env,
        });
        if (outcome?.code !== 0 || outcome?.result?.status !== 'desktop-rollback-prepared') {
          const innerCode = outcome?.result?.error?.code;
          const innerMessage = outcome?.result?.error?.message || 'failed to prepare desktop rollback archives';
          if (innerCode === 'ROLLBACK_UNAVAILABLE' || innerCode === 'EXTENSION_VERSION_MISMATCH') {
            SHELL_LOG.warn('update.rollback-prep-skipped', { code: innerCode, message: innerMessage, forwardReinstallExpected: true });
            return;
          }
          SHELL_LOG.warn('update.rollback-prep-failed', { ...(innerCode ? { code: innerCode } : {}), message: innerMessage });
          fail('UPDATE_ROLLBACK_PREPARE_FAILED', innerMessage);
        }
      } catch (error) {
        if (error?.code === 'UPDATE_ROLLBACK_PREPARE_FAILED') throw error;
        if (error?.code === 'ROLLBACK_UNAVAILABLE' || error?.code === 'EXTENSION_VERSION_MISMATCH') {
          SHELL_LOG.warn('update.rollback-prep-skipped', { code: error.code, message: error.message, forwardReinstallExpected: true });
          return;
        }
        SHELL_LOG.warn('update.rollback-prep-failed', {
          ...(typeof error?.code === 'string' ? { code: error.code } : {}),
          message: error?.message ?? String(error),
        });
        fail('UPDATE_ROLLBACK_PREPARE_FAILED', error?.message ?? 'failed to prepare desktop rollback archives');
      }
    },
    spawnInstaller: async (installerPath, args) => {
      const { windowsInstallerSpawnOptions } = await import('./updater.mjs');
      return new Promise((resolve, reject) => {
        const { args: spawnArgs, options: spawnOpts } = windowsInstallerSpawnOptions(installerPath, args);
        const child = spawn(installerPath, spawnArgs, { detached: true, stdio: 'ignore', ...spawnOpts });
        child.once('error', reject);
        child.once('spawn', () => {
          child.unref();
          resolve(child.pid);
        });
      });
    },
  }).outcome;
}

main().catch((error) => {
  SHELL_LOG.error('process.launch-failed', error);
  process.stderr.write(`${typeof error?.code === 'string' ? error.code : 'FAILED'}: ${error?.message ?? error}\n`);
  electron.app.quit();
  process.exitCode = 1;
});
