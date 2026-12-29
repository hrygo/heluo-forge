/**
 * The app's way out. `quit` is the one way the shell leaves — asked for by the
 * tray, by the system, by a closed window on a desktop without a tray, or by an
 * update — and it waits for what has to finish first: the installer of a first
 * run, a profile check nobody will read, the repair of the command-line tool,
 * and last the web profile itself. `report` is the other ending: a failure the
 * shell cannot keep on the status page is told in a dialog, with the way to the
 * logs, and the app leaves. `relaunch` leaves the same way and has the platform
 * start the app again: a launch that finds the package on disk replaced while
 * this copy ran asks the employee for one.
 *
 * Assembled by `shell.mjs` with the Electron interface, the shell's state
 * (`context.mjs`) and a `bridge` to the other controllers; this controller
 * writes only the `lifecycle` group of the state.
 */

import { failureRecord } from '../diagnostic.mjs';
import { packageReplacedOnDisk } from '../first-run.mjs';
import { TITLE, guidanceFor } from './messages.mjs';

export function createLifecycleController({ electron, options, context, log, now, record, iamLogin, coremailLogin, iamSession, environment, timing, bridge }) {
  const { app } = electron;
  // One restart prompt at a time: the icon can be clicked again while it is open.
  let askingToRestart = false;

  async function waitBounded(pending) {
    if (pending === null) return;
    let timer = null;
    const wait = new Promise((resolveWait) => {
      timer = setTimeout(resolveWait, options.failureStopWaitMs ?? 5_000);
    });
    await Promise.race([pending, wait]);
    clearTimeout(timer);
  }

  async function report(error) {
    const code = typeof error?.code === 'string' ? error.code : 'UNKNOWN';
    const reason = typeof error?.details?.reason === 'string' && /^[a-z0-9_]{1,64}$/u.test(error.details.reason)
      ? error.details.reason
      : undefined;
    // With the service's record when there is one: how it ended and what it printed.
    record(failureRecord({ at: now(), code, message: error?.message, reason, service: context.workspace.runtime?.snapshot() }));
    log.error('app.fatal', {
      code,
      ...(reason === undefined ? {} : { reason }),
      ...(error?.message === undefined ? {} : { message: error.message }),
    });
    context.lifecycle.quitting = true;
    bridge.clearConfirmationNotifications?.();
    bridge.stopNativeUx?.();
    bridge.refreshTray();
    // No workspace will start from here: a check under way is ended, unless the
    // first run is still waiting for it, and the boot's stages are told.
    if (context.firstRun.firstRunInstall === null) bridge.dropWorkspaceVerification();
    bridge.stopIamWatch?.();
    const droppedToolchain = bridge.abortToolchainReconcile?.() ?? null;
    const droppedUserPlugins = bridge.abortUserPluginsRestore?.() ?? null;
    timing.tell(code);
    bridge.stopPeriodicUpdateCheck();
    context.lifecycle.powerMonitor?.dispose();
    context.lifecycle.powerMonitor = null;
    environment.stopLoginEnvRefresh();
    iamSession?.detachHostWatch?.();
    iamSession?.stopCoremailWatch?.();
    coremailLogin?.abortAll();
    await iamLogin.cancel();
    // The service was asked to leave already, or it has left. The user is not
    // kept waiting on it: after `failureStopWaitMs` the failure is shown anyway.
    if (context.workspace.runtime !== null && context.workspace.runtimeStopAttempted !== context.workspace.runtime) {
      await bridge.stopRuntimeBounded();
    }
    await waitBounded(droppedToolchain);
    await waitBounded(droppedUserPlugins);
    try {
      const { response } = await electron.dialog.showMessageBox({
        type: 'error',
        title: TITLE,
        message: '小原 Work 没能打开',
        detail: guidanceFor(code) ?? guidanceFor('UNKNOWN'),
        buttons: bridge.hasLogDirectory() ? ['关闭', '打开日志文件夹'] : ['关闭'],
        cancelId: 0,
      });
      if (response === 1 && bridge.hasLogDirectory()) await bridge.openLogDirectory();
    } catch {
      // Nothing can be shown (no display, a dialog that fails): the app still leaves.
    }
    app.quit();
    return { started: false, code };
  }

  /**
   * Leave: the installer, if one is running, is waited for; then the web
   * profile is stopped, and the app leaves only once it has. Nothing is asked
   * on the way — `reason` says who asked.
   */
  async function quit({ fromUpdate = false, reason = 'system' } = {}) {
    if (context.lifecycle.quitting || (context.update.updateOperation && !fromUpdate)) return;
    const finishing = context.firstRun.firstRunInstall;
    const cliRepairing = context.cli.cliRepair;
    log.info('app.quit', { reason, firstRun: finishing !== null, runtime: context.workspace.runtime !== null });
    if (finishing !== null) bridge.showStatus({ state: 'finishing-setup' });
    context.lifecycle.quitting = true;
    bridge.clearConfirmationNotifications?.();
    bridge.stopNativeUx?.();
    bridge.refreshTray();
    // A profile check that no workspace start will read is ended now. The one a
    // first run is still waiting for is not: that run finishes with its answer.
    const droppedVerification = finishing === null ? bridge.dropWorkspaceVerification() : null;
    bridge.stopIamWatch?.();
    const droppedToolchain = bridge.abortToolchainReconcile?.() ?? null;
    const droppedUserPlugins = bridge.abortUserPluginsRestore?.() ?? null;
    bridge.stopPeriodicUpdateCheck();
    bridge.endUpdateDownload();
    context.lifecycle.powerMonitor?.dispose();
    context.lifecycle.powerMonitor = null;
    environment.stopLoginEnvRefresh();
    iamSession?.detachHostWatch?.();
    iamSession?.stopCoremailWatch?.();
    coremailLogin?.abortAll();
    await iamLogin.cancel();
    if (finishing !== null) {
      try {
        await finishing;
      } catch (error) {
        bridge.showFailure(error);
      }
    }
    await waitBounded(droppedVerification);
    await waitBounded(droppedToolchain);
    await waitBounded(droppedUserPlugins);
    if (cliRepairing !== null) await cliRepairing;
    // The app leaves only once the web profile has. A stop that never completes keeps the app alive.
    if (context.workspace.runtime !== null) await context.workspace.runtime.stop();
    app.quit();
  }

  /**
   * The installer has been handed off to: the app leaves at once, with nothing
   * stopped on the way — the update already saw to the workspace.
   */
  function leaveForUpdate(version) {
    context.lifecycle.quitting = true;
    bridge.clearConfirmationNotifications?.();
    bridge.stopNativeUx?.();
    bridge.refreshTray();
    bridge.stopPeriodicUpdateCheck();
    log.info('app.quit', { reason: 'update', version });
    app.quit();
  }

  /**
   * Start the app again: what `quit` stops is stopped first, and the platform
   * starts the new copy once this one has left. A restart that could not be
   * asked for leaves the app as it is — the employee is not left without it.
   */
  async function relaunch({ reason = 'system' } = {}) {
    if (context.lifecycle.quitting || context.update.updateOperation) return false;
    try {
      app.relaunch();
    } catch (error) {
      log.warn('app.relaunch-failed', { ...(typeof error?.code === 'string' ? { code: error.code } : {}) });
      return false;
    }
    log.info('app.relaunch', { reason });
    await quit({ reason });
    return true;
  }

  /**
   * A launch found the package on disk replaced while this copy was running:
   * the files, the profile and the command-line registration in use belong to
   * the version being replaced, and only a start of the new one moves them on
   * (issue #1330). The employee is asked, never restarted outright — a restart
   * ends what is under way — and is asked again on the next launch while they
   * decline. Nothing is asked before the workspace is up: a setup under way is
   * already working from the package on disk.
   */
  async function askRestartAfterReplacement() {
    if (askingToRestart || context.lifecycle.quitting || !context.ui.workspaceLoaded) return;
    if (!packageReplacedOnDisk({ candidates: options.assetsCandidates, markerPath: options.markerPath })) return;
    askingToRestart = true;
    log.info('app.package-replaced');
    let restart = false;
    try {
      const { response } = await electron.dialog.showMessageBox(context.ui.window, {
        type: 'question',
        title: TITLE,
        message: '小原 Work 已更新，重新启动后生效',
        detail: '当前运行的仍是之前的版本。进行中的任务可能中断。',
        buttons: ['立即重启', '稍后'],
        defaultId: 0,
        cancelId: 1,
      });
      restart = response === 0;
    } catch {
      // Nothing can be shown (no display, a dialog that fails): the window stays as it is.
    }
    askingToRestart = false;
    if (!restart) return;
    try {
      await relaunch({ reason: 'package-replaced' });
    } catch (error) {
      // The way out failed: the app stays, and the log says why.
      log.warn('app.relaunch-failed', { ...(typeof error?.code === 'string' ? { code: error.code } : {}) });
    }
  }

  return { report, quit, leaveForUpdate, relaunch, askRestartAfterReplacement };
}
