/**
 * The desktop-native interactions that belong to the shell rather than to the
 * workbench page: the localized workspace context menu, workspace zoom with
 * persisted preferences, the login item / Linux autostart entry and the
 * opt-in global hotkey. The rules live in `preferences.mjs` and
 * `native-ux.mjs`; this controller connects them to Electron and writes only
 * the `nativeUx` group of the shell state.
 */

import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';

import { classifyTarget } from '../navigation.mjs';
import {
  GLOBAL_HOTKEY,
  buildContextMenuTemplate,
  isHiddenStartArgv,
  linuxAutostartEntry,
  linuxAutostartPath,
  loginItemSettings,
  matchZoomShortcut,
  nextZoomFactor,
} from '../native-ux.mjs';
import { createPreferencesStore } from '../preferences.mjs';
import { TITLE } from './messages.mjs';

export function createNativeUxController({ electron, options, context, log, bridge }) {
  const platform = options.platform;
  const userDataPath = typeof electron.app?.getPath === 'function' ? electron.app.getPath('userData') : '';
  const store = createPreferencesStore({
    path: options.preferencesPath ?? (typeof userDataPath === 'string' && userDataPath !== '' ? join(userDataPath, 'preferences.json') : ''),
    onError: (code) => log.warn('native.preferences', { code }),
  });
  const loaded = store.load();
  context.nativeUx = {
    zoomFactor: loaded.zoomFactor,
    openAtLogin: loaded.openAtLogin,
    globalHotkeyEnabled: loaded.globalHotkeyEnabled,
    hotkeyRegistered: false,
    startHidden: isHiddenStartArgv(options.argv),
    controlsAvailable: options.isPackaged === true,
  };

  let workspaceView = null;
  let appliedZoom = 1;

  function persist() {
    return store.save({
      zoomFactor: context.nativeUx.zoomFactor,
      openAtLogin: context.nativeUx.openAtLogin,
      globalHotkeyEnabled: context.nativeUx.globalHotkeyEnabled,
    });
  }

  async function notify(message, detail) {
    try {
      const window = context.ui.window;
      const box = {
        type: 'warning',
        title: TITLE,
        message,
        detail,
        buttons: ['知道了'],
        noLink: true,
      };
      if (window !== null && typeof window.isDestroyed === 'function' && !window.isDestroyed()) {
        await electron.dialog.showMessageBox(window, box);
      } else {
        await electron.dialog.showMessageBox(box);
      }
    } catch {
      // A desktop without a display still logs the failure.
    }
  }

  function resolveLinuxExecPath() {
    const appExe = typeof electron.app?.getPath === 'function' ? electron.app.getPath('exe') : '';
    return options.execPath
      ?? (typeof appExe === 'string' && appExe !== '' ? appExe : null)
      ?? options.embeddedCommand
      ?? process.execPath;
  }

  function loginItemApply(enabled) {
    if (!context.nativeUx.controlsAvailable) return false;
    let temporary = null;
    try {
      if (platform === 'linux') {
        const path = linuxAutostartPath({ env: options.userEnv ?? process.env, home: options.homeDir ?? homedir() });
        if (enabled) {
          const execPath = resolveLinuxExecPath();
          mkdirSync(dirname(path), { recursive: true });
          temporary = `${path}.${randomUUID()}.tmp`;
          writeFileSync(temporary, linuxAutostartEntry({ execPath }), { mode: 0o600 });
          renameSync(temporary, path);
          temporary = null;
        } else {
          rmSync(path, { force: true });
        }
      } else {
        if (typeof electron.app?.setLoginItemSettings !== 'function') throw new Error('setLoginItemSettings unavailable');
        electron.app.setLoginItemSettings(loginItemSettings(enabled));
      }
      return true;
    } catch (error) {
      if (temporary !== null) {
        try {
          rmSync(temporary, { force: true });
        } catch {
          // Keep reporting the primary failure even if temp cleanup also fails.
        }
      }
      log.warn('openAtLogin.failed', {
        openAtLogin: enabled,
        ...(typeof error?.code === 'string' ? { code: error.code } : {}),
      });
      return false;
    }
  }

  function notifyLoginItemFailure(enabled) {
    void notify('无法设置开机自动启动', enabled
      ? '请检查当前账户的系统登录项权限或用户配置目录是否可写，稍后可在托盘菜单重试。'
      : '无法清理开机自启项，请检查当前账户的系统登录项权限或用户配置目录是否可写。');
  }

  async function setOpenAtLogin(enabled) {
    if (context.lifecycle.quitting) return false;
    const next = Boolean(enabled);
    const previous = context.nativeUx.openAtLogin;
    if (next === previous) return true;
    if (!loginItemApply(next)) {
      context.nativeUx.openAtLogin = previous;
      persist();
      bridge.refreshTray();
      notifyLoginItemFailure(next);
      return false;
    }
    context.nativeUx.openAtLogin = next;
    persist();
    log.info('openAtLogin.changed', { enabled: next });
    bridge.refreshTray();
    return true;
  }

  function toggleFromHotkey() {
    if (context.lifecycle.quitting) return;
    const window = context.ui.window;
    if (window !== null && !window.isDestroyed?.() && window.isVisible() && window.isFocused()) {
      window.hide();
      return;
    }
    bridge.reveal();
  }

  function registerHotkey() {
    if (!context.nativeUx.controlsAvailable || typeof electron.globalShortcut?.register !== 'function') return false;
    try {
      return electron.globalShortcut.register(GLOBAL_HOTKEY, toggleFromHotkey) === true;
    } catch {
      return false;
    }
  }

  function unregisterHotkey() {
    if (typeof electron.globalShortcut?.unregister === 'function') {
      try {
        electron.globalShortcut.unregister(GLOBAL_HOTKEY);
      } catch {
        // Nothing to unregister in a desktop without global shortcuts.
      }
    }
    context.nativeUx.hotkeyRegistered = false;
  }

  function notifyHotkeyConflict() {
    void notify('全局唤起快捷键不可用',
      `快捷键 ${GLOBAL_HOTKEY} 已被其他应用占用，请在托盘菜单中关闭或稍后重试。`);
  }

  async function setGlobalHotkeyEnabled(enabled) {
    if (context.lifecycle.quitting) return false;
    const next = Boolean(enabled);
    const previous = context.nativeUx.globalHotkeyEnabled;
    if (next === previous) return true;
    if (next) {
      if (!registerHotkey()) {
        log.warn('hotkey.conflict', { accelerator: GLOBAL_HOTKEY });
        context.nativeUx.globalHotkeyEnabled = false;
        context.nativeUx.hotkeyRegistered = false;
        persist();
        bridge.refreshTray();
        notifyHotkeyConflict();
        return false;
      }
      context.nativeUx.globalHotkeyEnabled = true;
      context.nativeUx.hotkeyRegistered = true;
    } else {
      unregisterHotkey();
      context.nativeUx.globalHotkeyEnabled = false;
    }
    persist();
    log.info('hotkey.changed', { enabled: next });
    bridge.refreshTray();
    return true;
  }

  function clearStartHidden() {
    context.nativeUx.startHidden = false;
  }

  function applyWorkspaceZoom(factor, { force = false } = {}) {
    if (workspaceView === null) return;
    const next = Math.round(factor * 10) / 10;
    if (!force && next === appliedZoom) return;
    try {
      workspaceView.workspace.setZoomFactor?.(next);
      appliedZoom = next;
    } catch {
      // A destroyed view cannot be zoomed; the preference stays intact.
    }
  }

  function resetWorkspaceZoom() {
    if (workspaceView === null) return;
    const next = 1;
    if (next === appliedZoom) return;
    try {
      workspaceView.workspace.setZoomFactor?.(next);
      appliedZoom = next;
    } catch {
      // A destroyed view cannot be zoomed.
    }
  }

  function handleZoomAction(action) {
    const previous = context.nativeUx.zoomFactor;
    const next = nextZoomFactor(previous, action);
    if (next === previous) return;
    context.nativeUx.zoomFactor = next;
    applyWorkspaceZoom(next);
    persist();
    log.debug('workspace.zoom', { factor: next });
  }

  function zoomWorkspace(action) {
    if (!context.ui.workspaceLoaded || context.ui.onStatusPage || context.lifecycle.quitting) return;
    handleZoomAction(action);
  }

  /** Attach workspace-only menus, zoom shortcuts and page-load zoom restoration. */
  function attachWorkspace({ window, workspace, openExternal }) {
    if (workspaceView !== null || workspace === null || workspace === undefined) return;
    workspaceView = { window, workspace };
    workspace.on('context-menu', (_event, params) => {
      if (!context.ui.workspaceLoaded || context.ui.onStatusPage || context.lifecycle.quitting) return;
      const template = buildContextMenuTemplate(params ?? {}, {
        classifyTarget,
        origin: context.ui.trustedOrigin ?? undefined,
        allowDevTools: options.allowDevTools === true,
        onOpenExternal: (url) => {
          if (typeof openExternal === 'function') openExternal(url);
        },
        onCopyLink: (url) => {
          try {
            electron.clipboard.writeText(url);
          } catch {
            log.warn('contextMenu.copy-link-failed');
          }
        },
        onInspectElement: (x, y) => {
          try {
            workspace.inspectElement?.(x, y);
          } catch {
            // Inspection is a development aid only.
          }
        },
      });
      if (template.length === 0) return;
      const menu = electron.Menu.buildFromTemplate(template);
      menu?.popup?.({ window });
    });
    workspace.on('before-input-event', (event, input) => {
      if (!context.ui.workspaceLoaded || context.ui.onStatusPage || context.lifecycle.quitting) return;
      const action = matchZoomShortcut(input, platform);
      if (action === null) return;
      event.preventDefault();
      handleZoomAction(action);
    });
    workspace.on('did-finish-load', () => {
      if (context.lifecycle.quitting || workspaceView === null) return;
      if (context.ui.onStatusPage) {
        resetWorkspaceZoom();
      } else if (context.ui.trustedOrigin !== null) {
        // A new document may reset the view's zoom even when the preference is unchanged.
        if (context.nativeUx.zoomFactor !== 1) applyWorkspaceZoom(context.nativeUx.zoomFactor, { force: true });
        else appliedZoom = 1;
      }
    });
  }

  function initialize() {
    if (!context.nativeUx.controlsAvailable) return;
    if (context.nativeUx.openAtLogin) {
      if (!loginItemApply(true)) {
        context.nativeUx.openAtLogin = false;
        persist();
        notifyLoginItemFailure(true);
      }
    }
    if (context.nativeUx.globalHotkeyEnabled) {
      if (!registerHotkey()) {
        log.warn('hotkey.conflict', { accelerator: GLOBAL_HOTKEY });
        context.nativeUx.globalHotkeyEnabled = false;
        context.nativeUx.hotkeyRegistered = false;
        persist();
        notifyHotkeyConflict();
      } else {
        context.nativeUx.hotkeyRegistered = true;
      }
    }
  }

  function stop() {
    if (typeof electron.globalShortcut?.unregisterAll === 'function') {
      try {
        electron.globalShortcut.unregisterAll();
      } catch {
        // Ignore platforms without global shortcuts.
      }
    }
    context.nativeUx.hotkeyRegistered = false;
  }

  return {
    initializeNativeUx: initialize,
    stopNativeUx: stop,
    attachNativeUx: attachWorkspace,
    clearStartHidden,
    resetWorkspaceZoom,
    zoomWorkspace,
    setOpenAtLogin,
    setGlobalHotkeyEnabled,
  };
}
