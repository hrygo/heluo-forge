/**
 * The first run, and what gets a stopped shell past the stop: delegated to the
 * active `RuntimeDriver` (`driver`), while keeping the shell's state machine
 * (`context.firstRun`, `context.cli`), tray/status updates, and retry flows in
 * this controller.
 *
 * Assembled by `shell.mjs` with the Electron interface, the shell's state
 * (`context.mjs`) and a `bridge` to the other controllers; this controller
 * writes only the `firstRun` and `cli` groups of the state.
 */

import { TITLE } from './messages.mjs';

export function createFirstRunController({ electron, options, context, log, now, record, environment, verifiedAssets, bridge }) {
  const { platform, driver } = options;

  function requiresFirstRun(current) {
    if (typeof driver?.requiresFirstRun === 'function') {
      return driver.requiresFirstRun(environment.resolvedProfileDir(), current);
    }
    return false;
  }

  function reportCliOutcome(outcome, { notify = false, note = '' } = {}) {
    const status = outcome?.status === 'registered' && platform !== 'win32' && driver?.loginPathVerified?.() === false
      ? 'path-manual' : outcome?.status;
    if (status === 'registered'
      || (status === 'path-manual' && typeof outcome.commandPath === 'string' && outcome.commandPath !== '')) {
      context.cli.cliOutcome = { ...outcome, status };
    } else {
      const code = typeof outcome?.code === 'string' && /^(?:IAM_CLI_[A-Z0-9_]{1,60}|ASSETS_INVALID)$/u.test(outcome.code)
        ? outcome.code : 'IAM_CLI_TARGET_INCOMPATIBLE';
      context.cli.cliOutcome = { status: 'unavailable', code };
      record([`=== ${now().toISOString()} 命令行工具未启用 (${code}) ===`, note].filter(Boolean).join('\n'));
    }
    bridge.refreshTray();
    if (context.lifecycle.quitting || !notify) return;
    const { status: reportedStatus, commandPath } = context.cli.cliOutcome;
    const windows = platform === 'win32';
    const terminal = windows ? 'PowerShell' : '终端';
    const canCopy = reportedStatus === 'path-manual';
    const productName = context.appMeta?.productName ?? '小原 Work';
    const messages = {
      registered: ['命令行工具可以用了', `请打开新的${terminal}，输入 heluo-forge --version 检查。`],
      'path-manual': ['命令行工具已安装', `请点「复制命令」，再打开${terminal}粘贴运行。`],
      unavailable: ['这次没能修好命令行工具', `${productName} 可以照常使用。稍后可再试，如果仍然失败，请联系管理员。`],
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
      const command = windows
        ? `& '${commandPath.replace(/['\u2018-\u201b]/gu, (quote) => quote.repeat(2))}'`
        : `'${commandPath.replaceAll("'", "'\\''")}'`;
      electron.clipboard.writeText(`${command} --version`);
    }).catch(() => {});
  }

  function repairCli({ notify = false, freshEnv = notify } = {}) {
    if (context.lifecycle.quitting || context.firstRun.firstRunInstall !== null) return;
    if (context.cli.cliRepair !== null) return context.cli.cliRepair;
    const candidate = driver?.hasCliLauncher?.() ?? null;
    if (candidate === null) {
      if (notify) reportCliOutcome({ code: 'ASSETS_INVALID' }, { notify });
      return;
    }
    const repair = Promise.resolve().then(async () => {
      const env = freshEnv ? ((await environment.refreshEnv()) ?? await environment.ensureEnv()) : await environment.ensureEnv();
      const profileDir = environment.resolvedProfileDir();
      const outcome = await driver.repairCli({
        candidate,
        env,
        profileDir,
        verifiedAssets,
        fresh: notify,
        isQuitting: () => context.lifecycle.quitting,
      });
      if (context.lifecycle.quitting || outcome === null) return;
      reportCliOutcome(outcome, { notify });
    }).catch((error) => {
      reportCliOutcome({ code: error?.code }, { notify, note: typeof error?.details?.note === 'string' ? error.details.note : '' });
    }).finally(() => {
      context.cli.cliRepair = null;
      bridge.refreshTray();
    });
    context.cli.cliRepair = repair;
    bridge.refreshTray();
    return repair;
  }

  /** Register the launcher a first run left for later, beside the workspace that follows it. */
  function reconcileDeferredCli() {
    if (!context.firstRun.deferredCliRepair) return null;
    context.firstRun.deferredCliRepair = false;
    return repairCli();
  }

  /** The driver-driven first run: verify, install/authorize, record the run. */
  async function performFirstRun() {
    const resolvedEnv = await environment.ensureEnv();
    if (context.lifecycle.quitting) return false;
    bridge.updateStatusStep(1);
    if (!requiresFirstRun()) return true;
    if (typeof driver?.prepareFirstRun !== 'function' || typeof driver?.executeFirstRun !== 'function') {
      return typeof driver?.performFirstRun === 'function'
        ? driver.performFirstRun({ electron, options, context, log, now, record, environment, verifiedAssets, bridge })
        : true;
    }

    const prepared = await driver.prepareFirstRun({
      resolvedEnv,
      profileDir: environment.resolvedProfileDir(),
      verifiedAssets,
      bridge,
      log,
      now,
      isQuitting: () => context.lifecycle.quitting,
    });
    if (!prepared || context.lifecycle.quitting) return false;

    if (context.ui.allowedHttpOrigin === null) {
      bridge.allowHttpOrigin(verifiedAssets.settings(prepared.assets).allowedHttpOrigin);
    }
    bridge.updateStatusStep(2);

    const finishing = driver.executeFirstRun({
      assets: prepared.assets,
      installer: prepared.installer,
      resolvedEnv,
      resolvedPnpmStore: prepared.pnpmStore,
      networkZone: context.firstRun.selectedNetworkZone,
      bridge,
      record,
      log,
      now,
      context,
      reportCliOutcome,
    });
    context.firstRun.firstRunInstall = finishing;
    try {
      const ready = await finishing;
      return ready ? prepared.assets : false;
    } finally {
      context.firstRun.firstRunInstall = null;
    }
  }

  function confirmProfileStart() {
    context.firstRun.resetRetryCount = 0;
    driver?.confirmProfileStart?.(environment.resolvedProfileDir());
  }

  function firstRunFailureAction(error) {
    if (typeof driver?.firstRunFailureAction === 'function') {
      return driver.firstRunFailureAction(error, {
        profileDir: environment.resolvedProfileDir(),
        resetRetryCount: context.firstRun.resetRetryCount,
      });
    }
    return 'retry-setup';
  }

  /** Tray-driven reset when the local profile has plugins incompatible with the embedded runtime. */
  async function resetAndRetryProfile() {
    if (!context.firstRun.pendingProfileReset || context.firstRun.retrying || context.lifecycle.quitting || context.workspace.runtime !== null) return;
    context.firstRun.pendingProfileReset = false;
    context.firstRun.resetRetryCount += 1;
    try {
      const env = await environment.ensureEnv();
      const ok = await driver?.resetProfile?.({
        verifiedAssets,
        env,
        profileDir: environment.resolvedProfileDir(),
        now,
        isQuitting: () => context.lifecycle.quitting,
      });
      if (!ok || context.lifecycle.quitting) return;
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
    context.firstRun.retrying = true;
    context.firstRun.pendingRetry = false;
    context.firstRun.pendingProfileReset = false;
    context.firstRun.pendingNetworkZone = false;
    if (!keepNetworkZone) context.firstRun.selectedNetworkZone = null;
    verifiedAssets.reset();
    bridge.refreshTray();
    bridge.showStatus({ state: 'initializing', step: '1' });
    try {
      await environment.ensureEnv();
      if (context.lifecycle.quitting) return;
      const assets = await performFirstRun();
      if (!assets || context.lifecycle.quitting) return;
      const repair = reconcileDeferredCli();
      await bridge.startWorkspace({ advanceStep: true, assets });
      if (repair !== null) await repair;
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
    context.firstRun.selectedNetworkZone = zone;
    await retryFirstRun({ keepNetworkZone: true });
  }

  /** Tray or in-page retry for recoverable non-first-run workspace startup failures. */
  async function retryWorkspaceStart() {
    if (context.firstRun.retrying || context.workspace.runtime !== null || context.lifecycle.quitting) return;
    context.firstRun.retrying = true;
    context.firstRun.pendingWorkspaceRetry = false;
    bridge.refreshTray();
    bridge.showStatus({ state: 'starting' });
    try {
      await environment.ensureEnv();
      if (context.lifecycle.quitting) return;
      await bridge.startWorkspace({ advanceStep: false });
    } catch (error) {
      if (!context.lifecycle.quitting) await bridge.report(error);
    } finally {
      context.firstRun.retrying = false;
    }
  }

  /** Which retry follows a failed setup: the desktop profile is reset when the maintenance lock allows it, the setup is retried otherwise. */
  function offerSetupRecovery(action) {
    context.firstRun.pendingProfileReset = action === 'reset-setup';
    context.firstRun.pendingNetworkZone = action === 'select-network-zone';
    context.firstRun.pendingRetry = action !== 'reset-setup';
  }

  /** A workspace start failed: the desktop profile is reset when it is incompatible, the workspace is retried otherwise. */
  function offerWorkspaceRecovery(profileReset) {
    context.firstRun.pendingProfileReset = profileReset;
    context.firstRun.pendingWorkspaceRetry = !profileReset;
  }

  /** A workspace start is under way: neither of its retries is offered any more. */
  function withdrawWorkspaceRecovery() {
    context.firstRun.pendingWorkspaceRetry = false;
    context.firstRun.pendingProfileReset = false;
  }

  return {
    requiresFirstRun, performFirstRun, repairCli, reconcileDeferredCli, confirmProfileStart,
    firstRunFailureAction, retryFirstRun, selectNetworkZoneAndRetry, retryWorkspaceStart, resetAndRetryProfile, offerSetupRecovery,
    offerWorkspaceRecovery, withdrawWorkspaceRecovery,
  };
}
