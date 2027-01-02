/**
 * The first run, and what gets a stopped shell past the stop: the employee
 * package checked and installed, the record written once the profile is, the
 * command-line tool registered quietly and repaired on request, and the
 * retries the tray and the status page offer — the setup again, the workspace
 * again, or an incompatible desktop profile archived and rebuilt.
 *
 * Assembled by `shell.mjs` with the Electron interface, the shell's state
 * (`context.mjs`) and a `bridge` to the other controllers; this controller
 * writes only the `firstRun` and `cli` groups of the state.
 */

import { existsSync, lstatSync } from 'node:fs';
import { isAbsolute, join, win32 } from 'node:path';
import { pathToFileURL } from 'node:url';

import { createMailProbeFetch } from '../coremail-http-proxy.mjs';
import { firstRunDone, installerTimings, installerVerdict, readDiagnosisTarget, statusQuery } from '../diagnostic.mjs';
import { fail } from '../errors.mjs';
import { archiveIncompatibleProfile, archiveProfileForRebuild, confirmProfileBackup, employeePackageHasCli, exposeProfileCli, firstRunNeeded, hasRetiredEnterpriseProfile, identifyEmployeePackage, initializeProfile, inspectFoundationLock, invalidatePreviousFirstRunMarker, prepareProfileCli, profileCliRegistrationCurrent, profileExistsForReset, readFirstRunMarker, reconcileProfileToolchain, repairProfileCli, writeFirstRunMarker } from '../first-run.mjs';
import { hasPendingUserPlugins, restoreUserPlugins } from '../user-plugins.mjs';
import { TITLE } from './messages.mjs';

const DEFAULT_IAM_WATCH_BACKOFF_MS = Object.freeze([10_000, 15_000, 20_000, 30_000]);

function cliRegistryDirFromEnv(env, platform) {
  if (!env || typeof env !== 'object') return null;
  if (platform === 'win32') {
    const key = Object.keys(env).sort().find((name) => name.toUpperCase() === 'LOCALAPPDATA');
    const base = key === undefined ? '' : env[key] ?? '';
    if (!base || !win32.isAbsolute(base) || win32.parse(base).root.length <= 1) return null;
    return win32.join(base, 'HeluoForge', 'cli');
  }
  const home = typeof env.HOME === 'string' ? env.HOME : '';
  if (!home || !isAbsolute(home)) return null;
  if (platform === 'darwin') return join(home, 'Library', 'Application Support', 'HeluoForge', 'cli');
  if (platform === 'linux') return join(home, '.local', 'share', 'heluo-forge', 'cli');
  return null;
}

function hasPriorCliRegistration(profileDir, env, platform) {
  try {
    if (typeof profileDir === 'string' && profileDir !== '' && existsSync(join(profileDir, '.heluo-iam-cli-target.json'))) {
      return true;
    }
    const registryDir = cliRegistryDirFromEnv(env, platform);
    if (registryDir !== null && (existsSync(join(registryDir, 'desktop.json')) || existsSync(join(registryDir, 'launcher.json')))) {
      return true;
    }
  } catch {
    // Best-effort detection; never block or fail startup.
  }
  return false;
}

export function createFirstRunController({ electron, options, context, log, now, record, environment, verifiedAssets, probeIam, bridge, timing, elapsedMs }) {
  const { platform, assetsCandidates, markerPath, profile, embeddedCommand, exec, loadInstaller } = options;
  const setTimer = options.setTimer ?? setTimeout;
  const clearTimer = options.clearTimer ?? clearTimeout;
  const iamWatchBackoffMs = Array.isArray(options.iamWatchBackoffMs) && options.iamWatchBackoffMs.length > 0
    ? options.iamWatchBackoffMs
    : DEFAULT_IAM_WATCH_BACKOFF_MS;
  const resolveProbeIam = probeIam ?? options.probeIam ?? (async (url) => (await import('../iam-probe.mjs')).probeIam(url));
  let pendingPath = null;
  let startupCliFailureNotified = false;

  function requiresFirstRun() {
    return firstRunNeeded({
      markerPath,
      manifestDigest: identifyEmployeePackage({ candidates: assetsCandidates })?.manifestDigest ?? null,
      profile,
      dshVersion: options.dshVersion,
      profileDir: environment.resolvedProfileDir(),
    });
  }

  function notifyStartupCliFailure(code) {
    if (context.lifecycle.quitting || startupCliFailureNotified) return;
    startupCliFailureNotified = true;
    const triggerRepair = () => {
      if (context.lifecycle.quitting) return;
      const inflight = context.cli.cliRepair;
      if (inflight !== null) {
        void inflight.finally(() => {
          if (!context.lifecycle.quitting) void repairCli({ notify: true });
        });
        return;
      }
      void repairCli({ notify: true });
    };
    const Notification = electron.Notification;
    const supportsNative = typeof Notification === 'function'
      && (typeof Notification.isSupported !== 'function' || Notification.isSupported());
    if (supportsNative) {
      try {
        const notification = new Notification({
          title: `${TITLE} · 命令行工具未更新`,
          body: '本次启动未能更新命令行工具（heluo-forge），工作台仍可照常使用。点击立即修复，或在托盘菜单选择「修复命令行工具」。',
          ...(typeof options.windowIcon === 'string' && options.windowIcon !== '' ? { icon: options.windowIcon } : {}),
        });
        notification.on?.('click', triggerRepair);
        notification.show?.();
        log.warn('cli.startup-repair-prompted', { code, surface: 'notification' });
        return;
      } catch (error) {
        log.warn('cli.startup-repair-prompt-failed', { code, message: error?.message ?? String(error) });
      }
    }
    log.warn('cli.startup-repair-prompted', { code, surface: 'dialog' });
    void electron.dialog.showMessageBox({
      type: 'warning',
      title: TITLE,
      message: '命令行工具未能自动更新',
      detail: '本次启动未能更新命令行工具（heluo-forge），小原 Work 工作台仍可照常使用。请点「立即修复」，或稍后在托盘菜单选择「修复命令行工具」。',
      buttons: ['立即修复', '稍后'],
      cancelId: 1,
    }).then(({ response }) => {
      if (response === 0) triggerRepair();
    }).catch(() => {});
  }

  function reportCliOutcome(outcome, { notify = false, note = '', promptStartupFailure = false } = {}) {
    const status = outcome?.status === 'registered' && platform !== 'win32' && options.loginPathVerified?.() === false
      ? 'path-manual' : outcome?.status;
    if (status === 'registered'
      || (status === 'path-manual' && typeof outcome.commandPath === 'string' && outcome.commandPath !== '')) {
      context.cli.cliOutcome = { ...outcome, status };
    } else {
      const code = typeof outcome?.code === 'string' && /^(?:IAM_CLI_[A-Z0-9_]{1,60}|ASSETS_INVALID)$/u.test(outcome.code)
        ? outcome.code : 'IAM_CLI_TARGET_INCOMPATIBLE';
      context.cli.cliOutcome = { status: 'unavailable', code };
      // The helper's account of a busy lock names it, its owner and their times, never a path.
      record([`=== ${now().toISOString()} 命令行工具未启用 (${code}) ===`, note].filter(Boolean).join('\n'));
      log.warn('cli.unavailable', { code, notify, priorRegistration: promptStartupFailure });
    }
    bridge.refreshTray();
    if (context.lifecycle.quitting) return;
    if (!notify) {
      if (promptStartupFailure && context.cli.cliOutcome?.status === 'unavailable') {
        notifyStartupCliFailure(context.cli.cliOutcome.code);
      }
      return;
    }
    const { status: reportedStatus, commandPath } = context.cli.cliOutcome;
    const windows = platform === 'win32';
    const terminal = windows ? 'PowerShell' : '终端';
    const canCopy = reportedStatus === 'path-manual';
    const messages = {
      registered: ['命令行工具可以用了', `请打开新的${terminal}，输入 heluo-forge --version 检查。`],
      'path-manual': ['命令行工具已安装', `请点「复制命令」，再打开${terminal}粘贴运行。`],
      unavailable: ['这次没能修好命令行工具', '小原 Work 可以照常使用。稍后可再试，如果仍然失败，请联系管理员。'],
    };
    const [message, detail] = messages[reportedStatus];
    void electron.dialog.showMessageBox({
      type: 'info',
      title: TITLE,
      message,
      detail,
      buttons: canCopy ? ['复制命令', '关闭'] : ['关闭'],
      cancelId: canCopy ? 1 : 0,
    }).then(({ response }) => {
      if (!canCopy || response !== 0) return;
      // PowerShell treats typographic single quotes as delimiters too.
      const command = windows
        ? `& '${commandPath.replace(/['\u2018-\u201b]/gu, (quote) => quote.repeat(2))}'`
        : `'${commandPath.replaceAll("'", "'\\''")}'`;
      electron.clipboard.writeText(`${command} --version`);
    }).catch(() => {});
  }

  function hasPendingToolchainReconcile() {
    return context.firstRun.deferredToolchainReconcile || readFirstRunMarker(markerPath)?.toolchainReconcilePending === true;
  }

  function clearPendingToolchainMarker() {
    try {
      const marker = readFirstRunMarker(markerPath);
      if (marker?.toolchainReconcilePending !== true) return;
      writeFirstRunMarker(markerPath, { ...marker, toolchainReconcilePending: false });
    } catch {
      // A subsequent launch will find the toolchain state already converged.
    }
  }

  async function cliRepairContext(candidate, { notify = false, freshEnv = notify } = {}) {
    const env = freshEnv ? ((await environment.refreshEnv()) ?? await environment.ensureEnv()) : await environment.ensureEnv();
    const profileDir = environment.resolvedProfileDir();
    const assets = await verifiedAssets.verify({ candidates: [candidate.directory], fresh: notify });
    if (firstRunNeeded({ markerPath, manifestDigest: assets.manifestDigest, profile, dshVersion: options.dshVersion, profileDir })) {
      fail('IAM_CLI_TARGET_INCOMPATIBLE', 'the desktop profile has no matching installation record');
    }
    const installer = await loadInstaller(assets.installerPath);
    if (context.lifecycle.quitting) return null;
    return {
      assets, installer, env, profileDir, cliNode: options.cliNode, loginPathVerified: options.loginPathVerified?.(),
      loginPath: options.loginPath?.(),
    };
  }

  function repairCli({ notify = false, freshEnv = notify } = {}) {
    if (context.lifecycle.quitting || context.update.updateOperation || context.firstRun.firstRunInstall !== null) return;
    if (context.cli.cliRepair !== null) return context.cli.cliRepair;
    pendingPath = null;
    context.firstRun.deferredCliRepair = false;
    const candidate = identifyEmployeePackage({ candidates: assetsCandidates });
    if (candidate === null || !employeePackageHasCli(candidate.directory)) {
      if (notify) reportCliOutcome({ code: 'ASSETS_INVALID' }, { notify });
      if (context.ui.workspaceLoaded && hasPendingToolchainReconcile()) {
        void reconcileDeferredToolchain();
      }
      return;
    }
    const repair = Promise.resolve().then(async () => {
      const input = await cliRepairContext(candidate, { notify, freshEnv });
      if (input === null) return;
      try {
        const outcome = await repairProfileCli(input);
        reportCliOutcome(outcome, { notify });
      } catch (error) {
        if (!notify || context.lifecycle.quitting || error?.code !== 'IAM_CLI_TARGET_CONFLICT'
            || typeof input.assets.cliRegistrationPath !== 'string') {
          throw error;
        }
        const { response } = await electron.dialog.showMessageBox({
          type: 'question',
          title: TITLE,
          message: '本机已有其他命令行工具登记',
          detail: '当前系统存在旧目录或其他安装留下的命令行工具登记记录。如需让当前小原 Work 重新接管命令行工具，请点「重新接管」；否则小原 Work 桌面端仍可照常使用。',
          buttons: ['重新接管', '取消'],
          cancelId: 1,
        });
        if (response !== 0 || context.lifecycle.quitting) {
          reportCliOutcome({ code: 'IAM_CLI_TARGET_CONFLICT' }, { notify: false, note: typeof error?.details?.note === 'string' ? error.details.note : '' });
          return;
        }
        const { unregisterCli } = await import(pathToFileURL(input.assets.cliRegistrationPath).href);
        if (typeof unregisterCli !== 'function') throw error;
        unregisterCli({ session: 'desktop', profileDir: input.profileDir, env: input.env, force: true });
        const outcome = await repairProfileCli(input);
        reportCliOutcome(outcome, { notify: true });
      }
    }).catch((error) => {
      reportCliOutcome({ code: error?.code }, { notify, note: typeof error?.details?.note === 'string' ? error.details.note : '' });
    }).finally(() => {
      context.cli.cliRepair = null;
      bridge.refreshTray();
      if (context.ui.workspaceLoaded && hasPendingToolchainReconcile()) {
        void reconcileDeferredToolchain();
      }
    });
    context.cli.cliRepair = repair;
    bridge.refreshTray();
    return repair;
  }

  /** PATH changes only run after a successful workspace load. Keep quit, manual
   * repair and the deferred toolchain coordinated with the same ownership slot. */
  function exposePendingCli(installation) {
    if (!pendingPath || context.lifecycle.quitting || context.cli.cliRepair !== null
      || context.update.updateFeedback?.phase === 'installing') return;
    const expose = pendingPath;
    pendingPath = null;
    const start = performance.now();
    const work = Promise.resolve().then(() => expose(installation))
      .then((outcome) => reportCliOutcome(outcome, { notify: false }))
      .catch((error) => reportCliOutcome({ code: error?.code }, { notify: false, note: error?.details?.note ?? '' }))
      .finally(() => {
        log.info('cli.path', { cliPathMs: elapsedMs(start), status: context.cli.cliOutcome?.status });
        context.cli.cliRepair = null;
        bridge.refreshTray();
        if (context.ui.workspaceLoaded) void reconcileDeferredToolchain();
      });
    context.cli.cliRepair = work;
    bridge.refreshTray();
  }

  /** Publish the CLI binding before the Host starts. Older installers can only
   * split an existing registration, or perform a full repair before startup. */
  function beginCliStartup() {
    if (context.lifecycle.quitting || context.firstRun.firstRunInstall !== null) return null;
    if (context.cli.cliRepair !== null) {
      const running = context.cli.cliRepair;
      return { ready: running.then(() => {}), finish: running };
    }
    pendingPath = null;
    const candidate = identifyEmployeePackage({ candidates: assetsCandidates });
    if (candidate === null || !employeePackageHasCli(candidate.directory)) return null;
    const startedAt = performance.now();
    const readyGate = Promise.withResolvers();
    const work = (async () => {
      let priorRegistration = false;
      try {
        const initialEnv = await environment.ensureEnv().catch(() => null);
        priorRegistration = hasPriorCliRegistration(environment.resolvedProfileDir(), initialEnv, platform);
        const input = await cliRepairContext(candidate, { notify: false, freshEnv: false });
        if (input === null) return;
        priorRegistration = priorRegistration || hasPriorCliRegistration(input.profileDir, input.env, platform);
        const startup = prepareProfileCli(input);
        if (startup !== null) {
          pendingPath = await startup;
          return;
        }
        if (await profileCliRegistrationCurrent(input)) {
          if (platform === 'win32' && typeof input.installer.exposeCli === 'function') {
            pendingPath = () => exposeProfileCli(input);
            return;
          }
          // Registration and launcher already match this installation: only expose
          // PATH beside the workspace without rewriting or reverifying the target.
          readyGate.resolve();
          const outcome = await exposeProfileCli(input);
          reportCliOutcome(outcome, { notify: false, promptStartupFailure: priorRegistration });
          return;
        }
        // Missing, withdrawn, stale or legacy installers: publish completely
        // before the Host can mount and read the registration.
        const outcome = await repairProfileCli(input);
        reportCliOutcome(outcome, { notify: false, promptStartupFailure: priorRegistration });
      } catch (error) {
        reportCliOutcome({ code: error?.code }, {
          notify: false,
          note: typeof error?.details?.note === 'string' ? error.details.note : '',
          promptStartupFailure: priorRegistration,
        });
      } finally {
        timing.stage('cliPrepareMs', startedAt);
        readyGate.resolve();
      }
    })().finally(() => {
      context.cli.cliRepair = null;
      bridge.refreshTray();
      if (context.ui.workspaceLoaded && hasPendingToolchainReconcile()) {
        void reconcileDeferredToolchain();
      }
    });
    context.cli.cliRepair = work;
    bridge.refreshTray();
    return { ready: readyGate.promise, finish: work };
  }

  /** Register the PATH work a first run left for later, after publishing registration. */
  function reconcileDeferredCli() {
    if (!context.firstRun.deferredCliRepair) return null;
    context.firstRun.deferredCliRepair = false;
    const cli = beginCliStartup();
    if (cli === null && context.ui.workspaceLoaded && hasPendingToolchainReconcile()) {
      void reconcileDeferredToolchain();
    }
    return cli;
  }

  /** Reconcile the engineering CLI toolchain in the background after workspace loads and CLI repair completes. */
  function reconcileDeferredToolchain() {
    if (!hasPendingToolchainReconcile() || context.lifecycle.quitting
      || context.firstRun.firstRunInstall !== null || context.update.updateOperation
      || context.firstRun.toolchainReconcile !== null
      || context.firstRun.deferredCliRepair || context.cli.cliRepair !== null) {
      return null;
    }
    const controller = new AbortController();
    context.firstRun.toolchainReconcileAbort = controller;
    const task = Promise.resolve().then(async () => {
      const env = await environment.ensureEnv();
      if (controller.signal.aborted || context.lifecycle.quitting) return;
      const assets = await verifiedAssets.verify();
      if (controller.signal.aborted || context.lifecycle.quitting) return;
      const installer = await loadInstaller(assets.installerPath);
      if (controller.signal.aborted || context.lifecycle.quitting) return;
      const outcome = await reconcileProfileToolchain({
        installer,
        env,
        exec: (bin, args, opts) => exec(bin, args, { ...opts, signal: controller.signal }),
        ...(typeof options.toolExec === 'function' ? {
          toolExec: (bin, args, opts) => options.toolExec(bin, args, { ...opts, signal: controller.signal }),
        } : {}),
        profile,
        dsh: embeddedCommand,
        signal: controller.signal,
      });
      if (controller.signal.aborted || context.lifecycle.quitting) return;
      if (outcome?.result?.ok === true || outcome?.skipped === true) {
        context.firstRun.deferredToolchainReconcile = false;
        clearPendingToolchainMarker();
      }
      log.info('toolchain.reconciled', {
        status: outcome?.result?.toolchain?.status ?? (outcome?.skipped ? 'skipped' : 'unknown'),
      });
    }).catch((error) => {
      if (controller.signal.aborted || context.lifecycle.quitting || error?.code === 'ABORT_ERR') return;
      log.warn('toolchain.reconcile-failed', {
        ...(typeof error?.code === 'string' ? { code: error.code } : {}),
      });
    }).finally(() => {
      if (context.firstRun.toolchainReconcile === task) context.firstRun.toolchainReconcile = null;
      if (context.firstRun.toolchainReconcileAbort === controller) context.firstRun.toolchainReconcileAbort = null;
    });
    context.firstRun.toolchainReconcile = task;
    return task;
  }

  function abortToolchainReconcile() {
    context.firstRun.toolchainReconcileAbort?.abort();
    return context.firstRun.toolchainReconcile;
  }

  /** Restore user-installed plugins in the background after a profile rebuild confirms startup. */
  function reconcileUserPlugins() {
    const profileDir = environment.resolvedProfileDir();
    if (!hasPendingUserPlugins(profileDir) || context.lifecycle.quitting
      || context.firstRun.firstRunInstall !== null || context.update.updateOperation
      || context.firstRun.userPluginsRestore !== null) {
      return null;
    }
    const controller = new AbortController();
    context.firstRun.userPluginsRestoreAbort = controller;
    const task = Promise.resolve().then(async () => {
      const env = await environment.ensureEnv();
      if (controller.signal.aborted || context.lifecycle.quitting) return;
      const outcome = await restoreUserPlugins({
        profileDir,
        profile,
        dsh: embeddedCommand,
        env,
        exec: (bin, args, opts) => exec(bin, args, { ...opts, signal: controller.signal }),
        signal: controller.signal,
        now,
      });
      if (controller.signal.aborted || context.lifecycle.quitting || outcome?.skipped) return;
      log.info('user-plugins.restored', {
        restored: outcome.restored.length,
        failed: outcome.failed.length,
        pending: outcome.pending.length,
      });
      if (outcome.restored.length > 0 && typeof bridge.checkedProfile === 'function') {
        bridge.dropWorkspaceVerification?.();
        try {
          const verified = await bridge.checkedProfile();
          if (controller.signal.aborted || context.lifecycle.quitting || verified === undefined) return;
          if (verified?.foundation === false) {
            log.warn('user-plugins.foundation-unverified', {
              ok: false,
              reason: 'FOUNDATION_UNVERIFIED',
              restored: outcome.restored.length,
            });
            record(`=== ${now().toISOString()} 用户插件恢复后底座核验未通过 (FOUNDATION_UNVERIFIED) ===`);
          } else {
            log.info('user-plugins.foundation-checked', { ok: true, restored: outcome.restored.length });
          }
        } catch (verifyError) {
          if (controller.signal.aborted || context.lifecycle.quitting || verifyError?.code === 'ABORT_ERR') return;
          const reason = typeof verifyError?.code === 'string' && /^[A-Z0-9_]{1,64}$/u.test(verifyError.code)
            ? verifyError.code
            : 'FOUNDATION_UNVERIFIED';
          log.warn('user-plugins.foundation-unverified', {
            ok: false,
            reason,
            restored: outcome.restored.length,
          });
          record(`=== ${now().toISOString()} 用户插件恢复后底座核验未通过 (${reason}) ===`);
        } finally {
          bridge.dropWorkspaceVerification?.();
        }
      }
    }).catch((error) => {
      if (controller.signal.aborted || context.lifecycle.quitting || error?.code === 'ABORT_ERR') return;
      log.warn('user-plugins.restore-failed', {
        ...(typeof error?.code === 'string' ? { code: error.code } : {}),
      });
    }).finally(() => {
      if (context.firstRun.userPluginsRestore === task) context.firstRun.userPluginsRestore = null;
      if (context.firstRun.userPluginsRestoreAbort === controller) context.firstRun.userPluginsRestoreAbort = null;
    });
    context.firstRun.userPluginsRestore = task;
    return task;
  }

  function abortUserPluginsRestore() {
    context.firstRun.userPluginsRestoreAbort?.abort();
    return context.firstRun.userPluginsRestore;
  }

  function stopIamWatch() {
    if (context.firstRun.iamWatchTimer !== null) {
      clearTimer(context.firstRun.iamWatchTimer);
      context.firstRun.iamWatchTimer = null;
    }
    context.firstRun.iamWatchAttempt = 0;
  }

  function startIamWatch(target) {
    stopIamWatch();
    const targetUrl = typeof target?.url === 'string' && target.url !== '' ? target.url : null;
    if (targetUrl === null || context.lifecycle.quitting) return;

    const stillWatching = () => !context.lifecycle.quitting
      && context.firstRun.pendingRetry
      && !context.firstRun.retrying
      && context.workspace.runtime === null
      && context.ui.statusQuery?.state === 'waiting-iam'
      && context.ui.diagnosisTarget?.url === targetUrl;

    const scheduleNext = () => {
      if (!stillWatching() || context.firstRun.iamWatchTimer !== null) return;
      const idx = Math.min(context.firstRun.iamWatchAttempt, iamWatchBackoffMs.length - 1);
      const delayMs = iamWatchBackoffMs[idx];
      const timer = setTimer(() => { void tick(); }, delayMs);
      timer?.unref?.();
      context.firstRun.iamWatchTimer = timer;
    };

    const tick = async () => {
      context.firstRun.iamWatchTimer = null;
      if (!stillWatching()) return;
      if (context.firstRun.iamWatchInFlight || context.ui.diagnosingLoad !== null) {
        scheduleNext();
        return;
      }
      context.firstRun.iamWatchInFlight = true;
      let result = null;
      try {
        result = await resolveProbeIam(targetUrl);
      } catch {
        result = null;
      } finally {
        context.firstRun.iamWatchInFlight = false;
      }
      if (!stillWatching()) return;
      if (result?.verdict === 'ok') {
        stopIamWatch();
        log.info('first-run.iam-recovered');
        void retryFirstRun();
        return;
      }
      context.firstRun.iamWatchAttempt += 1;
      scheduleNext();
    };

    scheduleNext();
  }

  /**
   * Archive an incompatible or retired profile before rebuilding it.
   * A CLI target conflict means the shared CLI registry does not belong to this
   * physical profile (e.g. stale desktop.json after recreating/migrating
   * DSH_HOME, or another installation's registration). Leaving that registry
   * untouched and continuing the archive lets the desktop workbench recover
   * instead of deadlocking first-run; CLI availability is reconciled
   * non-blockingly afterwards.
   */
  async function archiveForRebuild({ assets, env, profileDir, clearRecoveryLock = false }) {
    try {
      await archiveProfileForRebuild({
        assets, env, profileDir, markerPath, clearRecoveryLock, now, canArchive: () => !context.lifecycle.quitting,
      });
    } catch (error) {
      if (error?.code !== 'IAM_CLI_TARGET_CONFLICT') throw error;
      log.warn('first-run.cli-withdraw-conflict', { code: error.code });
      record(`=== ${now().toISOString()} 重建桌面配置时跳过冲突的命令行工具登记 (${error.code}) ===`);
      if (context.lifecycle.quitting) return;
      archiveIncompatibleProfile({ profileDir, markerPath, clearRecoveryLock, now });
    }
  }

  /** The installer-driven part: verify the package, install, record the run. */
  async function performFirstRun() {
    const shellTimings = {};
    let shellLap = performance.now();
    const lap = (name) => {
      const at = performance.now();
      shellTimings[name] = Math.round(at - shellLap);
      shellLap = at;
    };
    const resolvedEnv = await environment.ensureEnv();
    if (context.lifecycle.quitting) return false;
    if (!requiresFirstRun()) return true;
    bridge.updateStatusStep(1);
    bridge.updateStatusStage?.('verify-assets');
    context.firstRun.deferredToolchainReconcile = false;
    const assets = await verifiedAssets.verify();
    lap('assets');
    log.info('first-run.begin', { package: assets.manifest?.version ?? null });
    if (context.ui.allowedHttpOrigin === null) bridge.allowHttpOrigin(verifiedAssets.settings(assets).allowedHttpOrigin);
    if (context.ui.trustedOpen === null) bridge.setTrustedOpenPolicy(verifiedAssets.settings(assets).trustedOpen);
    bridge.updateStatusStep(2);
    bridge.updateStatusStage?.('host');
    const profileDir = environment.resolvedProfileDir();
    const recordedDshVersion = readFirstRunMarker(markerPath)?.dshVersion;
    const canRebuild = typeof profileDir === 'string' && profileDir !== '' && typeof options.dshVersion === 'string' && options.dshVersion !== '';
    const dshVersionChanged = typeof recordedDshVersion === 'string' && recordedDshVersion !== '' && recordedDshVersion !== options.dshVersion;
    const needsRebuild = canRebuild && (dshVersionChanged || hasRetiredEnterpriseProfile(profileDir));
    // Rebuilding archives the existing profile before creating a fresh one, so
    // probing its old pnpm store is wasted work. Otherwise overlap the read-only
    // pnpm store probe with dynamic-importing the installer module.
    const pnpmStorePromise = !needsRebuild && typeof options.pnpmStore === 'function'
      ? Promise.resolve().then(() => options.pnpmStore())
      : null;
    if (pnpmStorePromise !== null) void pnpmStorePromise.catch(() => {});
    // main.mjs resolves the installer module through a dynamic import: await
    // it, or the profile initializer receives a Promise instead of a module.
    const installer = await loadInstaller(assets.installerPath);
    if (context.lifecycle.quitting) return;
    options.preflightDesktopDelivery?.(installer, assets.pluginDirectory);
    const pnpmStore = pnpmStorePromise === null ? undefined : await pnpmStorePromise;
    if (context.lifecycle.quitting) return;
    if (!needsRebuild) invalidatePreviousFirstRunMarker(markerPath, assets.manifestDigest);
    if (canRebuild) {
      if (needsRebuild) {
        bridge.updateStatusStage?.('archive-rebuild');
        await archiveForRebuild({ assets, env: resolvedEnv, profileDir });
        if (context.lifecycle.quitting) return;
      }
    }
    // A profile the build pre-assembled for exactly this package and host goes in
    // place before the installer runs, so the installer finds the base installed.
    // Only where no profile is: an existing one keeps its own state. Without a
    // template, or when it cannot be put in place, the first run installs as before.
    const templateStart = performance.now();
    const template = typeof profileDir === 'string' && profileDir !== ''
      && lstatSync(profileDir, { throwIfNoEntry: false }) === undefined
      && typeof options.stageProfileTemplate === 'function'
      ? await options.stageProfileTemplate({ manifestDigest: assets.manifestDigest, dshVersion: options.dshVersion, profile })
      : null;
    // A build that shipped no template leaves the record as it was.
    if (template !== null && template.status !== 'absent') {
      shellTimings.template = Math.round(performance.now() - templateStart);
      // The store is a path on this machine: handed to the installer, never written to the log.
      const { status, storeDir, ...detail } = template;
      if (status === 'staged') log.info('first-run.template', { status, ...detail });
      else log[status === 'failed' ? 'warn' : 'info']('first-run.template', { status, ...detail });
    }
    if (context.lifecycle.quitting) return;
    // The store named while putting the template in place is the one the profile
    // records: handed over, the installer's own preflight sees it consistent.
    const storeForInstaller = template?.status === 'staged' ? template.storeDir : pnpmStore;
    // The installer is about to change the profile: any check made before it is spent.
    pendingPath = null;
    bridge.dropWorkspaceVerification();
    const canReuseInitVerification = typeof options.runtimePatch === 'string' && options.runtimePatch !== ''
      && options.installerMatchesBundled?.(assets.installerPath) === true;
    lap('prepare');
    const mailFetchImpl = createMailProbeFetch({ netModule: electron?.net });
    const finishing = initializeProfile({
      assets, installer, env: resolvedEnv, exec, scriptExec: options.scriptExec,
      ...(typeof options.toolExec === 'function' ? { toolExec: options.toolExec } : {}),
      ...(typeof mailFetchImpl === 'function' ? { mailFetchImpl } : {}),
      profile, profileDir, dsh: embeddedCommand, pnpmStore: storeForInstaller,
      cliNode: options.cliNode, loginPathVerified: options.loginPathVerified?.(),
      loginPath: options.loginPath?.(),
      networkZone: context.firstRun.selectedNetworkZone,
      ...(canReuseInitVerification ? { runtimePatch: options.runtimePatch } : {}),
      onProgress: (stage) => {
        if (!context.lifecycle.quitting) bridge.updateStatusStage?.(stage);
      },
    }).then(async (outcome) => {
      lap('installer');
      if (outcome.result.clientSecret === 'pending-discovery') {
        bridge.clearUpdatePrefetch?.();
        await bridge.checkedProfile();
        lap('finish');
        const verdict = installerVerdict(outcome.result.iamDiscovery);
        context.firstRun.pendingRetry = true;
        record(firstRunDone({ at: now(), outcome, shellTimings }));
        log.info('first-run.waiting-iam', { code: verdict.code });
        bridge.refreshTray();
        const query = statusQuery({ state: 'waiting-iam', code: verdict.code, verdict, log: options.diagnosticLog, action: 'retry-setup' });
        const diagnosisTarget = readDiagnosisTarget({ reason: verdict.reason });
        bridge.showStatus(query, diagnosisTarget);
        startIamWatch(diagnosisTarget);
        return false;
      }
      // Recheck the installed profile before recording setup, unless the bundled
      // installer itself already verified the profile with the pinned runtime patch.
      if (canReuseInitVerification && outcome.result?.verified?.webGate === true && outcome.result?.verified?.foundation === true) {
        bridge.seedWorkspaceVerification({
          foundation: true,
          ...(outcome.result.credentialStoreUsesDefaults === true ? { credentialStoreUsesDefaults: true } : {}),
        });
      } else {
        await bridge.checkedProfile();
      }
      const secretDeliveryDigest = outcome.result.clientSecret === 'provisioned' ? assets.secretDeliveryDigest : null;
      const toolchainPending = outcome.result?.toolchain?.status === 'deferred';
      if (writeFirstRunMarker(markerPath, {
        manifestDigest: assets.manifestDigest, profile, dshVersion: options.dshVersion, secretDeliveryDigest,
        clientSecretScopeDigest: outcome.result.clientSecretScopeDigest,
        toolchainReconcilePending: toolchainPending,
      }) === null) {
        fail('FIRST_RUN_MARKER', 'the first-run record could not be written');
      }
      lap('finish');
      record(firstRunDone({ at: now(), outcome, shellTimings }));
      const timings = installerTimings(outcome?.result?.timings);
      // The installer's own account is the first-run log's; here is only how it ended and how long its steps took.
      log.info('first-run.done', {
        code: outcome?.code, status: outcome?.result?.status ?? 'UNKNOWN',
        ...(timings === undefined ? {} : { timings }),
      });
      if (assets.manifest.cli !== undefined) {
        // A launcher the installer left for later is registered while the workspace starts.
        if (outcome.result.cli?.status === 'deferred') context.firstRun.deferredCliRepair = true;
        else reportCliOutcome(outcome.result.cli);
      }
      if (toolchainPending) context.firstRun.deferredToolchainReconcile = true;
      context.firstRun.pendingNetworkZone = false;
      context.firstRun.selectedNetworkZone = null;
      return true;
    });
    context.firstRun.firstRunInstall = finishing;
    try {
      return await finishing;
    } finally {
      context.firstRun.firstRunInstall = null;
    }
  }

  function confirmProfileStart() {
    context.firstRun.resetRetryCount = 0;
    confirmProfileBackup(environment.resolvedProfileDir());
    if (typeof options.dshVersion !== 'string' || options.dshVersion === '') return;
    const marker = readFirstRunMarker(markerPath);
    if (marker === null || (typeof marker.dshVersion === 'string' && marker.dshVersion !== '')) return;
    try {
      writeFirstRunMarker(markerPath, { ...marker, dshVersion: options.dshVersion });
    } catch {
      // A legacy compatible marker can be backfilled on a subsequent startup.
    }
  }

  function firstRunFailureAction(error) {
    if (error?.code !== 'FIRST_RUN_FAILED') return 'retry-setup';
    const installerCode = installerVerdict(error?.details)?.code;
    if (installerCode === 'NETWORK_ZONE_UNDETERMINED') return 'select-network-zone';
    if (context.firstRun.resetRetryCount >= 2) return 'retry-setup';
    const profileDir = environment.resolvedProfileDir();
    if (installerCode === 'FOUNDATION_TRANSACTION_LOCKED' || installerCode === 'INSTALL_FAILED'
      || installerCode === 'PROFILE_OFFLINE_META_MISSING') {
      return inspectFoundationLock(profileDir).recoverable ? 'reset-setup' : 'retry-setup';
    }
    if ((installerCode === 'PNPM_VERSION_UNVERIFIED' || installerCode === 'PROFILE_INVALID')
      && profileExistsForReset(profileDir)) {
      return 'reset-setup';
    }
    return 'retry-setup';
  }

  /** Tray-driven reset when the local profile has plugins incompatible with the embedded dsh runtime. */
  async function resetAndRetryProfile() {
    if (!context.firstRun.pendingProfileReset || context.firstRun.retrying || context.lifecycle.quitting || context.workspace.runtime !== null) return;
    stopIamWatch();
    bridge.clearUpdatePrefetch?.();
    context.firstRun.pendingProfileReset = false;
    context.firstRun.resetRetryCount += 1;
    try {
      // Verify rebuild assets are intact before moving the existing profile or marker.
      const assets = await verifiedAssets.verify({ fresh: true });
      const env = await environment.ensureEnv();
      if (options.preflightDesktopDelivery !== undefined) {
        const installer = await loadInstaller(assets.installerPath);
        if (context.lifecycle.quitting) return;
        options.preflightDesktopDelivery(installer, assets.pluginDirectory);
      }
      await archiveForRebuild({ assets, env, profileDir: environment.resolvedProfileDir(), clearRecoveryLock: true });
      if (context.lifecycle.quitting) return;
    } catch (error) {
      context.firstRun.pendingProfileReset = true;
      bridge.refreshTray();
      bridge.showFailure(error);
      return;
    }
    await retryFirstRun();
  }

  /** Tray or in-page retry: the same idempotent first run, then the normal start. */
  async function retryFirstRun({ keepNetworkZone = false } = {}) {
    if (context.firstRun.retrying || context.workspace.runtime !== null || context.lifecycle.quitting) return;
    stopIamWatch();
    bridge.clearUpdatePrefetch?.();
    context.firstRun.retrying = true;
    context.firstRun.pendingRetry = false;
    context.firstRun.pendingProfileReset = false;
    context.firstRun.pendingNetworkZone = false;
    if (!keepNetworkZone) context.firstRun.selectedNetworkZone = null;
    // A retry is the user saying the package may have changed: verify it again.
    verifiedAssets.reset();
    bridge.refreshTray();
    bridge.showStatus({ state: 'initializing', step: '1' });
    try {
      await environment.ensureEnv();
      if (context.lifecycle.quitting) return;
      const ready = await performFirstRun();
      if (!ready || context.lifecycle.quitting) return;
      // A registration left for later is published before the workspace starts; PATH exposure follows beside it.
      const cli = reconcileDeferredCli();
      if (cli !== null) await cli.ready;
      if (context.lifecycle.quitting) {
        if (cli !== null) await cli.finish;
        return;
      }
      await bridge.startWorkspace({ advanceStep: true });
      if (cli !== null) await cli.finish;
    } catch (error) {
      if (context.lifecycle.quitting) return;
      if (context.workspace.runtime !== null) {
        await bridge.report(error);
        return;
      }
      const action = firstRunFailureAction(error);
      offerSetupRecovery(action);
      bridge.refreshTray();
      bridge.showFailure(error, action);
    } finally {
      context.firstRun.retrying = false;
    }
  }

  /** Status-page user selection when automatic network zone probing was inconclusive. */
  async function selectNetworkZoneAndRetry(zone) {
    if (zone !== 'dev' && zone !== 'office') return;
    if (context.firstRun.retrying || context.workspace.runtime !== null || context.lifecycle.quitting) return;
    stopIamWatch();
    bridge.clearUpdatePrefetch?.();
    context.firstRun.selectedNetworkZone = zone;
    await retryFirstRun({ keepNetworkZone: true });
  }

  /** Tray or in-page retry for recoverable non-first-run workspace startup failures. */
  async function retryWorkspaceStart() {
    if (context.firstRun.retrying || context.workspace.runtime !== null || context.lifecycle.quitting) return;
    bridge.clearUpdatePrefetch?.();
    context.firstRun.retrying = true;
    context.firstRun.pendingWorkspaceRetry = false;
    bridge.refreshTray();
    bridge.showStatus({ state: 'starting' });
    try {
      await environment.ensureEnv();
      if (context.lifecycle.quitting) return;
      const cli = context.firstRun.deferredCliRepair
        ? reconcileDeferredCli()
        : context.cli.cliRepair !== null
          ? { ready: context.cli.cliRepair.then(() => {}), finish: context.cli.cliRepair }
          : null;
      if (cli !== null) await cli.ready;
      if (context.lifecycle.quitting) {
        if (cli !== null) await cli.finish;
        return;
      }
      await bridge.startWorkspace({ advanceStep: false });
      if (cli !== null) await cli.finish;
    } catch (error) {
      if (!context.lifecycle.quitting) await bridge.report(error);
    } finally {
      context.firstRun.retrying = false;
    }
  }

  /** Which retry follows a failed setup: the desktop profile is reset when the maintenance lock allows it, the setup is retried otherwise. */
  function offerSetupRecovery(action) {
    bridge.clearUpdatePrefetch?.();
    context.firstRun.pendingProfileReset = action === 'reset-setup';
    context.firstRun.pendingNetworkZone = action === 'select-network-zone';
    context.firstRun.pendingRetry = action !== 'reset-setup';
  }

  /** A workspace start failed: the desktop profile is reset when it is incompatible, the workspace is retried otherwise. */
  function offerWorkspaceRecovery(profileReset, { allowReset = false } = {}) {
    context.firstRun.pendingProfileReset = profileReset || allowReset;
    context.firstRun.pendingWorkspaceRetry = !profileReset;
  }

  /** A workspace start is under way: neither of its retries is offered any more. */
  function withdrawWorkspaceRecovery() {
    context.firstRun.pendingWorkspaceRetry = false;
    context.firstRun.pendingProfileReset = false;
  }

  return {
    requiresFirstRun, performFirstRun, repairCli, beginCliStartup, exposePendingCli, reconcileDeferredCli, reconcileDeferredToolchain, abortToolchainReconcile, reconcileUserPlugins, abortUserPluginsRestore, stopIamWatch, confirmProfileStart,
    firstRunFailureAction, retryFirstRun, selectNetworkZoneAndRetry, retryWorkspaceStart, resetAndRetryProfile, offerSetupRecovery,
    offerWorkspaceRecovery, withdrawWorkspaceRecovery,
  };
}
