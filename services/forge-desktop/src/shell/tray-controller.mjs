/**
 * The tray: the shell's only menu, kept in step with what the user can do
 * right now — recover a setup or a workspace, repair the command-line tool,
 * take an update, open the logs, leave. On a desktop that cannot create a tray
 * icon the same recovery stays reachable from the window's Help menu.
 *
 * Assembled by `shell.mjs` with the Electron interface, the shell's state
 * (`context.mjs`) and a `bridge` to the other controllers; this controller
 * writes only the `tray` group of the state.
 */

import { createDarwinMenuSync } from './application-menu.mjs';
import { TITLE } from './messages.mjs';

export function createTrayController({ electron, options, context, log, bridge }) {
  const { platform } = options;
  const syncDarwinApplicationMenu = createDarwinMenuSync({
    electron,
    options,
    context,
    bridge,
    hasLogDirectory,
    openLogDirectory,
  });

  function cliRepairLabel() {
    if (context.cli.cliOutcome?.status === 'unavailable') return '修复命令行工具（暂不可用）';
    if (context.cli.cliOutcome?.status === 'path-manual') return '修复命令行工具（需用完整命令）';
    return '修复命令行工具';
  }

  /** Keep recovery reachable on desktops that cannot create a tray icon. */
  function syncFallbackMenu(actions) {
    if (platform === 'darwin') return;
    const previous = context.menu.fallbackMenu;
    const key = JSON.stringify(actions.map(({ label, enabled }) => [label, enabled]));
    if (previous?.key === key || (previous === null && actions.length === 0)) return;
    const original = previous === null ? null : previous.original;
    const help = { label: '帮助', submenu: actions };
    const menu = actions.length === 0 ? original : electron.Menu.buildFromTemplate([help]);
    context.ui.window?.setMenu(menu);
    context.menu.fallbackMenu = actions.length === 0 ? null : { key, original };
  }

  function trayNoticeLabel(model) {
    const version = model.version ? ` v${String(model.version).replace(/^v/u, '')}` : '';
    switch (model.phase) {
      case 'available': return `发现新版本${version}`;
      case 'downloading': return `正在下载更新${version}…`;
      case 'ready':
      case 'opened': return `更新待安装${version}`;
      case 'installing':
      case 'pending': return `等待安装${version} 完成`;
      case 'download-error':
      case 'apply-error':
      case 'open-error': return '更新未完成，点击处理';
      default: return '检查更新';
    }
  }

  /** The version this shell is, as it is written beside the product's name. */
  function versionLabel() {
    const version = typeof options.appVersion === 'string' ? options.appVersion.trim().replace(/^v/u, '') : '';
    return version === '' ? '' : ` v${version}`;
  }

  function workspaceUnready() {
    return context.firstRun.pendingWorkspaceRetry
      || (context.ui.onStatusPage && context.ui.statusAction === 'reload-workspace');
  }

  /**
   * What the shell is doing right now, in the user's words: the first line of
   * the tray menu says it, and it cannot be clicked.
   */
  function statusSummary() {
    const state = context.lifecycle.quitting ? '正在退出'
      : context.ui.workspaceLoaded ? '运行中'
        : (context.firstRun.firstRunInstall !== null || context.firstRun.pendingRetry || context.firstRun.pendingProfileReset) ? '初始化中'
          : workspaceUnready() ? '工作台未就绪'
            : '启动中';
    return `${TITLE}${versionLabel()} · ${state}`;
  }

  /**
   * What the tray icon says when it is hovered: what there is to know, in one
   * line, or just the product's name when there is nothing.
   */
  function trayToolTip(model) {
    const version = model?.version ? ` v${String(model.version).replace(/^v/u, '')}` : '';
    switch (model?.phase) {
      case 'available':
      case 'ready': return `${TITLE} — 有可用更新${version}`;
      case 'downloading': return `${TITLE} — 正在下载更新${version}`;
      case 'opened':
      case 'installing':
      case 'pending': return `${TITLE} — 等待安装更新${version}`;
      case 'download-error':
      case 'apply-error':
      case 'open-error': return `${TITLE} — 更新未完成`;
      default: break;
    }
    if (context.firstRun.pendingProfileReset || context.firstRun.pendingRetry) return `${TITLE} — 需要处理配置`;
    if (workspaceUnready()) return `${TITLE} — 工作台未就绪`;
    return TITLE;
  }

  /** Keep the tray in sync with update and recovery availability. */
  function refreshTray() {
    const model = bridge.updateModel();
    const hasActiveUpdate = model !== null && model.phase !== 'updated';
    const hasNotice = bridge.canShowUpdateNotice() && hasActiveUpdate;

    const action = model?.primary;
    const label = {
      download: '下载更新', 'retry-install': '重试安装', 'retry-open': '重试打开', exit: '退出小原 Work',
      'retry-download': '重试下载更新', 'locate-package': '查看安装包',
    }[action] ?? bridge.packageActionLabel();
    const trayUpdate = hasNotice
      ? { label: trayNoticeLabel(model), accelerator: 'CommandOrControl+Alt+U', click: bridge.revealUpdateNotice }
      : (hasActiveUpdate && action && action !== 'none' && label && (action !== 'retry-download' || bridge.canRetryUpdate()) ? {
        label: action === 'install' ? `${label} ${model.version}`.trim() : label,
        click: () => {
          const current = bridge.updateModel();
          if (current?.version === model.version && current?.primary === action) void bridge.handleUpdateAction('primary');
        },
      } : null);
    const profileReset = context.firstRun.pendingProfileReset
      ? [{ label: '重置桌面配置并重试', click: () => void bridge.resetAndRetryProfile() }] : [];
    const cliRepair = context.cli.cliOutcome === null ? [] : [{
      label: cliRepairLabel(),
      enabled: context.cli.cliRepair === null && context.firstRun.firstRunInstall === null && !context.lifecycle.quitting,
      click: () => void bridge.repairCli({ notify: true }),
    }];
    // Update actions are offered once a workspace start has consulted the updater, not while a first run is still ahead.
    const checkUpdate = context.update.updaterReachable && context.update.updater && !context.update.updateForce && trayUpdate === null ? [{
      label: context.update.checkingUpdate ? '正在检查更新…' : '检查更新',
      enabled: !context.update.checkingUpdate && !context.update.updateDownloading && !context.update.updateOperation && !context.update.retryingUpdate && !context.lifecycle.quitting,
      click: () => void bridge.runUpdateCheck({ manual: true }),
    }] : [];
    const actions = [
      ...profileReset,
      ...(context.firstRun.pendingRetry ? [{ label: '重试企业配置', click: () => void bridge.retryFirstRun() }] : []),
      ...(context.firstRun.pendingWorkspaceRetry ? [{ label: '重新启动工作台', click: () => void bridge.retryWorkspaceStart() }] : []),
      ...cliRepair,
      ...checkUpdate,
      ...(trayUpdate === null ? [] : [trayUpdate]),
    ];
    const divider = { type: 'separator' };
    // Where the logs are, when there are any: whoever is asked for them can be told "the tray".
    const logs = hasLogDirectory() ? [{ label: '打开日志文件夹', click: openLogDirectory }] : [];
    const nativeItems = context.nativeUx.controlsAvailable ? [
      {
        label: '开机自动启动',
        type: 'checkbox',
        checked: context.nativeUx.openAtLogin,
        click: () => { void bridge.setOpenAtLogin?.(!context.nativeUx.openAtLogin); },
      },
      {
        label: '全局快捷键唤起',
        type: 'checkbox',
        checked: context.nativeUx.globalHotkeyEnabled,
        click: () => { void bridge.setGlobalHotkeyEnabled?.(!context.nativeUx.globalHotkeyEnabled); },
      },
    ] : [];
    const template = [
      { label: statusSummary(), enabled: false },
      divider,
      { label: '显示窗口', click: bridge.reveal },
      ...(actions.length > 0 ? [divider] : []),
      ...actions,
      divider,
      ...logs,
      ...(logs.length > 0 ? [divider] : []),
      ...nativeItems,
      ...(nativeItems.length > 0 ? [divider] : []),
      { label: '退出', click: () => void bridge.quit({ reason: 'tray' }) },
    ];
    const menu = electron.Menu.buildFromTemplate(template);
    const fallbackActions = context.menu.tray === null ? [...profileReset, ...cliRepair] : [];
    const hasActiveUpdateNotice = hasNotice && trayUpdate !== null;
    if (context.menu.tray !== null) {
      context.menu.tray.setToolTip(trayToolTip(model));
      context.menu.tray.setContextMenu(menu);
      syncDarwinApplicationMenu({ fallbackActions, hasActiveUpdateNotice });
      return;
    }
    if (typeof electron.Tray === 'function' && options.trayIcon !== undefined) {
      try {
        const tray = new electron.Tray(electron.nativeImage.createFromPath(options.trayIcon));
        tray.setToolTip(trayToolTip(model));
        tray.setContextMenu(menu);
        tray.on('click', bridge.reveal);
        context.menu.tray = tray;
      } catch {
        // The window's Help menu remains available when a desktop has no tray.
      }
    }
    const nextFallbackActions = context.menu.tray === null ? [...profileReset, ...cliRepair] : [];
    syncFallbackMenu(nextFallbackActions);
    syncDarwinApplicationMenu({ fallbackActions: nextFallbackActions, hasActiveUpdateNotice });
  }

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

  return { refreshTray, hasLogDirectory, openLogDirectory };
}
