/**
 * Unified menu & tray controller: the single refresh entry point (`syncMenus` /
 * `refreshTray`) and single command dispatcher (`dispatchCommand`) for macOS
 * native application menus, cross-platform system trays, and Windows/Linux
 * no-tray fallback Help menus.
 *
 * All command visibility, enabled predicates, labels, version formatting, and
 * revision keys come from `desktop-commands.mjs`. Every user click is
 * re-validated against live state before execution and guarded with sync/async
 * error handling plus controlled logging.
 *
 * Assembled by `shell.mjs` with the Electron interface, the shell's state
 * (`context.mjs`) and a `bridge` to the other controllers; this controller
 * writes only the `menu` group of the state.
 */

import { COMMAND_IDS, resolveDesktopCommands, workbenchOpenSettingsScript } from '../desktop-commands.mjs';
import { classifyTarget } from '../navigation.mjs';
import { createDarwinMenuSync } from './application-menu.mjs';
import { TITLE } from './messages.mjs';

export function createTrayController({ electron, options, context, log, bridge }) {
  const { platform } = options;
  let lastTrayRevision = null;
  let lastToolTip = null;

  function hasLogDirectory() {
    return typeof log.directory === 'string' && log.directory !== '';
  }

  async function openLogDirectory() {
    if (!hasLogDirectory()) return;
    try {
      const message = await electron.shell.openPath(log.directory);
      if (message) log.warn('log.open-failed', { message });
    } catch (error) {
      log.warn('log.open-failed', { message: error?.message ?? String(error) });
    }
  }

  function dialogOwnerWindow() {
    const window = context.ui.window;
    return window && !window.isDestroyed?.() && window.isVisible?.() ? window : null;
  }

  async function showSafeMessageBox(dialogOptions) {
    const owner = dialogOwnerWindow();
    if (owner) return electron.dialog.showMessageBox(owner, dialogOptions);
    return electron.dialog.showMessageBox(dialogOptions);
  }

  async function showAboutDialog(versionDetails) {
    const dialogOptions = {
      type: 'info',
      title: TITLE,
      message: TITLE,
      ...(versionDetails.length > 0 ? { detail: versionDetails.join('\n') } : {}),
    };
    await showSafeMessageBox(dialogOptions);
  }

  async function notifySettingsUnavailable({ code, source }) {
    log.warn('menu.settings-open-failed', { code, source });
    try {
      await showSafeMessageBox({
        type: 'info',
        title: TITLE,
        message: '无法打开设置',
        detail: '当前工作台页面暂未就绪或不支持从菜单打开设置，请在工作台左下角点击设置图标。',
      });
    } catch (error) {
      log.warn('menu.command-failed', {
        command: COMMAND_IDS.APP_SETTINGS,
        source,
        message: error?.message ?? String(error),
      });
    }
  }

  /**
   * Open workbench settings via the explicit versioned contract (`window.__heluoDesktopCommand`, v1).
   * Never guesses DOM selectors and never bypasses trusted-origin or IAM checks.
   */
  async function openSettingsInWorkspace({ source }) {
    const webContents = context.ui.content?.webContents;
    const trustedOrigin = context.ui.trustedOrigin;
    const currentUrl = typeof webContents?.getURL === 'function' ? webContents.getURL() : '';
    if (typeof currentUrl === 'string' && currentUrl !== '' && trustedOrigin !== null) {
      if (classifyTarget(currentUrl, { origin: trustedOrigin }) !== 'load') {
        await notifySettingsUnavailable({ code: 'SETTINGS_ORIGIN_UNTRUSTED', source });
        return;
      }
    }
    bridge.reveal();
    if (typeof webContents?.executeJavaScript !== 'function') {
      await notifySettingsUnavailable({ code: 'SETTINGS_EXECUTION_UNAVAILABLE', source });
      return;
    }
    let result;
    try {
      result = await webContents.executeJavaScript(workbenchOpenSettingsScript());
    } catch (error) {
      log.warn('menu.settings-open-failed', {
        code: 'SETTINGS_EXECUTION_FAILED',
        source,
        message: error?.message ?? String(error),
      });
      await notifySettingsUnavailable({ code: 'SETTINGS_EXECUTION_FAILED', source });
      return;
    }
    if (result?.ok !== true) {
      const code = typeof result?.code === 'string' && result.code !== ''
        ? result.code
        : 'SETTINGS_CONTRACT_UNAVAILABLE';
      await notifySettingsUnavailable({ code, source });
    }
  }

  function buildCommandModel({ trayAttached = context.menu.tray !== null } = {}) {
    const updateModel = bridge.updateModel();
    return resolveDesktopCommands({
      platform,
      title: TITLE,
      appVersion: options.appVersion,
      dshVersion: options.dshVersion,
      quitting: context.lifecycle.quitting,
      workspaceLoaded: context.ui.workspaceLoaded,
      onStatusPage: context.ui.onStatusPage,
      statusAction: context.ui.statusAction,
      firstRunInstallActive: context.firstRun.firstRunInstall !== null,
      pendingRetry: context.firstRun.pendingRetry,
      pendingProfileReset: context.firstRun.pendingProfileReset,
      pendingWorkspaceRetry: context.firstRun.pendingWorkspaceRetry,
      cliOutcome: context.cli.cliOutcome,
      cliRepairActive: context.cli.cliRepair !== null,
      updaterReachable: context.update.updaterReachable,
      hasUpdater: Boolean(context.update.updater),
      updateForce: context.update.updateForce,
      checkingUpdate: context.update.checkingUpdate,
      updateDownloading: context.update.updateDownloading,
      updateOperation: context.update.updateOperation,
      retryingUpdate: context.update.retryingUpdate,
      updateModel,
      canShowUpdateNotice: bridge.canShowUpdateNotice(),
      canRetryUpdate: bridge.canRetryUpdate(),
      packageActionLabel: bridge.packageActionLabel(),
      hasLogDirectory: hasLogDirectory(),
      trayAttached,
      controlsAvailable: context.nativeUx.controlsAvailable,
      openAtLogin: context.nativeUx.openAtLogin,
      globalHotkeyEnabled: context.nativeUx.globalHotkeyEnabled,
    });
  }

  const commandHandlers = {
    [COMMAND_IDS.APP_ABOUT]: (cmd) => showAboutDialog(cmd.meta?.versionDetails ?? []),
    [COMMAND_IDS.APP_SETTINGS]: (_cmd, meta) => openSettingsInWorkspace(meta),
    [COMMAND_IDS.WINDOW_REVEAL]: () => bridge.reveal(),
    [COMMAND_IDS.RECOVERY_RESET_PROFILE]: () => bridge.resetAndRetryProfile(),
    [COMMAND_IDS.RECOVERY_RETRY_SETUP]: () => bridge.retryFirstRun(),
    [COMMAND_IDS.RECOVERY_RETRY_WORKSPACE]: () => bridge.retryWorkspaceStart(),
    [COMMAND_IDS.CLI_REPAIR]: () => bridge.repairCli({ notify: true }),
    [COMMAND_IDS.UPDATE_CHECK]: () => bridge.runUpdateCheck({ manual: true }),
    [COMMAND_IDS.UPDATE_REVEAL_NOTICE]: () => bridge.revealUpdateNotice(),
    [COMMAND_IDS.UPDATE_ACTION]: () => bridge.handleUpdateAction('primary'),
    [COMMAND_IDS.VIEW_ZOOM_RESET]: () => bridge.zoomWorkspace?.('reset'),
    [COMMAND_IDS.VIEW_ZOOM_IN]: () => bridge.zoomWorkspace?.('in'),
    [COMMAND_IDS.VIEW_ZOOM_OUT]: () => bridge.zoomWorkspace?.('out'),
    [COMMAND_IDS.NATIVE_OPEN_AT_LOGIN]: () => bridge.setOpenAtLogin?.(!context.nativeUx.openAtLogin),
    [COMMAND_IDS.NATIVE_GLOBAL_HOTKEY]: () => bridge.setGlobalHotkeyEnabled?.(!context.nativeUx.globalHotkeyEnabled),
    [COMMAND_IDS.LOGS_OPEN]: () => openLogDirectory(),
    [COMMAND_IDS.APP_QUIT]: (_cmd, { source }) => bridge.quit({ reason: source === 'tray' ? 'tray' : 'menu' }),
  };

  /**
   * Unified command dispatcher: re-validates the command against live state,
   * guards both synchronous throws and asynchronous rejections, and logs
   * controlled warnings on rejection or failure.
   */
  async function dispatchCommand(commandId, { source = 'menu', expectedMeta } = {}) {
    const resolved = buildCommandModel();
    const liveCommand = resolved.byId.get(commandId);
    if (!liveCommand || !liveCommand.visible || !liveCommand.enabled) {
      log.warn('menu.command-rejected', { command: commandId, source, reason: 'unavailable' });
      return { ok: false, reason: 'unavailable' };
    }
    if (commandId === COMMAND_IDS.UPDATE_ACTION && expectedMeta) {
      if (liveCommand.meta?.version !== expectedMeta.version || liveCommand.meta?.primary !== expectedMeta.primary) {
        log.warn('menu.command-rejected', { command: commandId, source, reason: 'stale' });
        return { ok: false, reason: 'stale' };
      }
    }
    const handler = commandHandlers[commandId];
    if (typeof handler !== 'function') {
      log.warn('menu.command-rejected', { command: commandId, source, reason: 'unknown' });
      return { ok: false, reason: 'unknown' };
    }
    try {
      await handler(liveCommand, { source });
      return { ok: true };
    } catch (error) {
      log.warn('menu.command-failed', {
        command: commandId,
        source,
        message: error?.message ?? String(error),
      });
      return { ok: false, reason: 'failed' };
    }
  }

  const syncDarwinApplicationMenu = createDarwinMenuSync({
    electron,
    options,
    dispatchCommand,
  });

  function toTrayItem(command) {
    const item = {
      id: command.id,
      label: command.trayLabel ?? command.label,
      ...(command.meta?.type === 'checkbox' ? { type: 'checkbox', checked: Boolean(command.checked) } : {}),
      ...(command.trayAccelerator ? { accelerator: command.trayAccelerator } : {}),
      ...(command.enabled === false ? { enabled: false } : {}),
      click: () => void dispatchCommand(command.id, { source: 'tray', expectedMeta: command.meta }),
    };
    // Preserve explicit `enabled: true` on actionable items that tests check (e.g. CLI repair / settings).
    if (command.group === 'recovery' || command.group === 'update' || command.group === 'settings' || command.group === 'native') {
      item.enabled = command.enabled;
    }
    return item;
  }

  function buildTrayTemplate(resolved) {
    const trayCommands = resolved.surfaces.tray;
    const settingsCmd = trayCommands.find((cmd) => cmd.id === COMMAND_IDS.APP_SETTINGS);
    const quitCmd = trayCommands.find((cmd) => cmd.id === COMMAND_IDS.APP_QUIT);

    const promotedUpdate = trayCommands.filter(
      (cmd) => cmd.id === COMMAND_IDS.UPDATE_REVEAL_NOTICE || cmd.id === COMMAND_IDS.UPDATE_ACTION,
    );
    const promotedRecovery = trayCommands.filter(
      (cmd) => cmd.group === 'recovery' && (cmd.id !== COMMAND_IDS.CLI_REPAIR || cmd.meta?.urgent === true),
    );
    const promotedCommands = [...promotedUpdate, ...promotedRecovery];

    const nativeCommands = trayCommands.filter((cmd) => cmd.group === 'native');
    const routineUpdate = trayCommands.filter((cmd) => cmd.id === COMMAND_IDS.UPDATE_CHECK);
    const routineCliRepair = trayCommands.filter(
      (cmd) => cmd.id === COMMAND_IDS.CLI_REPAIR && cmd.meta?.urgent !== true,
    );
    const logsCmd = trayCommands.find((cmd) => cmd.id === COMMAND_IDS.LOGS_OPEN);
    const maintenanceCommands = [
      ...routineUpdate,
      ...routineCliRepair,
      ...(logsCmd ? [logsCmd] : []),
    ];

    const divider = { type: 'separator' };
    const moreSubmenu = [
      ...nativeCommands.map(toTrayItem),
      ...(nativeCommands.length > 0 && maintenanceCommands.length > 0 ? [divider] : []),
      ...maintenanceCommands.map(toTrayItem),
    ];

    const topItems = [
      ...(resolved.statusSummary ? [{ label: resolved.statusSummary, enabled: false }] : []),
      ...promotedCommands.map(toTrayItem),
    ];

    return [
      ...topItems,
      ...(topItems.length > 0 ? [divider] : []),
      ...(settingsCmd ? [toTrayItem(settingsCmd)] : []),
      ...(moreSubmenu.length > 0 ? [{ label: '更多', submenu: moreSubmenu }] : []),
      divider,
      ...(quitCmd ? [toTrayItem(quitCmd)] : []),
    ];
  }

  /** Keep recovery, logs, and About reachable on non-macOS desktops without a tray icon. */
  function syncFallbackMenu(resolved) {
    if (platform === 'darwin') return;
    const commands = resolved.surfaces.fallbackHelp;
    const previous = context.menu.fallbackMenu;
    const key = resolved.revisions.fallbackHelp;
    if (previous?.key === key || (previous === null && commands.length === 0)) return;
    const original = previous === null ? null : previous.original;
    if (commands.length === 0) {
      context.ui.window?.setMenu(original);
      context.menu.fallbackMenu = null;
      return;
    }
    const recovery = commands.filter((cmd) => cmd.group === 'recovery');
    const logs = commands.filter((cmd) => cmd.group === 'logs');
    const about = commands.filter((cmd) => cmd.group === 'about');
    const toHelpItem = (cmd) => ({
      id: cmd.id,
      label: cmd.label,
      enabled: cmd.enabled,
      click: () => void dispatchCommand(cmd.id, { source: 'fallback-help', expectedMeta: cmd.meta }),
    });
    const submenu = [];
    if (recovery.length > 0) submenu.push(...recovery.map(toHelpItem));
    if (logs.length > 0) {
      if (submenu.length > 0) submenu.push({ type: 'separator' });
      submenu.push(...logs.map(toHelpItem));
    }
    if (about.length > 0) {
      if (submenu.length > 0) submenu.push({ type: 'separator' });
      submenu.push(...about.map(toHelpItem));
    }
    const menu = electron.Menu.buildFromTemplate([{ label: '帮助', submenu }]);
    context.ui.window?.setMenu(menu);
    context.menu.fallbackMenu = { key, original };
  }

  /** Single entry point to synchronize tray, macOS application menu, and fallback Help menu. */
  function syncMenus() {
    let createdTray = false;
    if (
      context.menu.tray === null
      && !context.lifecycle.quitting
      && typeof electron.Tray === 'function'
      && options.trayIcon !== undefined
    ) {
      try {
        const trayImage = electron.nativeImage.createFromPath(options.trayIcon);
        if (platform === 'darwin' && typeof trayImage?.setTemplateImage === 'function') {
          trayImage.setTemplateImage(true);
        }
        const tray = new electron.Tray(trayImage);
        tray.on('click', () => void dispatchCommand(COMMAND_IDS.WINDOW_REVEAL, { source: 'tray-icon' }));
        context.menu.tray = tray;
        createdTray = true;
      } catch {
        // The window's Help menu remains available when a desktop has no tray.
      }
    }

    const resolved = buildCommandModel({ trayAttached: context.menu.tray !== null });

    if (context.menu.tray !== null) {
      if (createdTray || resolved.toolTip !== lastToolTip) {
        context.menu.tray.setToolTip(resolved.toolTip);
        lastToolTip = resolved.toolTip;
      }
      if (createdTray || resolved.revisions.tray !== lastTrayRevision) {
        const menu = electron.Menu.buildFromTemplate(buildTrayTemplate(resolved));
        context.menu.tray.setContextMenu(menu);
        lastTrayRevision = resolved.revisions.tray;
      }
    }

    syncFallbackMenu(resolved);
    syncDarwinApplicationMenu(resolved);
  }

  return {
    syncMenus,
    refreshTray: syncMenus,
    dispatchCommand,
    hasLogDirectory,
    openLogDirectory,
  };
}
