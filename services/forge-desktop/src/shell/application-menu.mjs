/**
 * macOS native application menu: replaces Electron's default English template
 * (which leaks `package.json` `name` such as `@heluo/forge-desktop`) with a
 * localized Chinese menu branded as `小原 Work`, while keeping `package.json`
 * `name` and `app.getPath('userData')` untouched.
 */

import { TITLE } from './messages.mjs';

function openSettingsInWorkspace(context, bridge) {
  if (!context.ui.workspaceLoaded || context.ui.onStatusPage || context.lifecycle.quitting) return;
  bridge.reveal();
  const webContents = context.ui.content?.webContents;
  if (typeof webContents?.executeJavaScript !== 'function') return;
  const script = [
    '(() => {',
    '  const target = document.querySelector(\'[data-testid="settings-button"], [data-testid*="settings" i], [aria-label*="设置"], [aria-label*="Settings" i], [title*="设置"], [title*="Settings" i], a[href*="/settings"]\');',
    '  if (target && typeof target.click === "function") { target.click(); return true; }',
    '  return false;',
    '})()',
  ].join('\n');
  void Promise.resolve(webContents.executeJavaScript(script)).catch(() => {});
}

export function buildDarwinApplicationMenuTemplate({
  appVersion,
  dshVersion,
  checkingUpdate = false,
  canCheckUpdate = false,
  hasActiveUpdateNotice = false,
  canOpenSettings = false,
  hasLogDirectory = false,
  fallbackActions = [],
  onAbout,
  onCheckForUpdates,
  onRevealUpdateNotice,
  onOpenSettings,
  onZoomWorkspace,
  onOpenLogDirectory,
  onQuit,
}) {
  const versionDetails = [];
  if (typeof appVersion === 'string' && appVersion !== '') {
    versionDetails.push(`桌面端版本：v${appVersion.replace(/^v/u, '')}`);
  }
  if (typeof dshVersion === 'string' && dshVersion !== '') {
    versionDetails.push(`运行时版本：v${dshVersion.replace(/^v/u, '')}`);
  }

  const updateMenuItem = hasActiveUpdateNotice
    ? { label: '查看可用更新…', enabled: true, click: onRevealUpdateNotice }
    : {
      label: checkingUpdate ? '正在检查更新…' : '检查更新…',
      enabled: canCheckUpdate,
      click: onCheckForUpdates,
    };

  const helpSubmenu = [
    ...fallbackActions,
    ...(fallbackActions.length > 0 && hasLogDirectory ? [{ type: 'separator' }] : []),
    ...(hasLogDirectory ? [{ label: '打开日志文件夹', click: onOpenLogDirectory }] : []),
  ];

  return [
    {
      label: TITLE,
      submenu: [
        { label: `关于 ${TITLE}`, click: () => onAbout(versionDetails) },
        updateMenuItem,
        { type: 'separator' },
        { label: '设置…', accelerator: 'CommandOrControl+,', enabled: canOpenSettings, click: onOpenSettings },
        { type: 'separator' },
        { label: '服务', role: 'services' },
        { type: 'separator' },
        { label: `隐藏 ${TITLE}`, role: 'hide' },
        { label: '隐藏其他', role: 'hideOthers' },
        { label: '全部显示', role: 'unhide' },
        { type: 'separator' },
        { label: `退出 ${TITLE}`, accelerator: 'CommandOrControl+Q', click: onQuit },
      ],
    },
    {
      label: '文件',
      submenu: [
        { label: '关闭窗口', role: 'close' },
      ],
    },
    {
      label: '编辑',
      submenu: [
        { label: '撤销', role: 'undo' },
        { label: '重做', role: 'redo' },
        { type: 'separator' },
        { label: '剪切', role: 'cut' },
        { label: '复制', role: 'copy' },
        { label: '粘贴', role: 'paste' },
        { label: '粘贴并匹配样式', role: 'pasteAndMatchStyle' },
        { label: '删除', role: 'delete' },
        { label: '全选', role: 'selectAll' },
      ],
    },
    {
      label: '视图',
      submenu: [
        { label: '实际大小', accelerator: 'CommandOrControl+0', enabled: canOpenSettings, click: () => onZoomWorkspace?.('reset') },
        { label: '放大', accelerator: 'CommandOrControl+=', enabled: canOpenSettings, click: () => onZoomWorkspace?.('in') },
        { label: '缩小', accelerator: 'CommandOrControl+-', enabled: canOpenSettings, click: () => onZoomWorkspace?.('out') },
        { type: 'separator' },
        { label: '切换全屏幕', role: 'togglefullscreen' },
      ],
    },
    {
      label: '窗口',
      submenu: [
        { label: '最小化', role: 'minimize' },
        { label: '缩放', role: 'zoom' },
        { type: 'separator' },
        { label: '前置全部窗口', role: 'front' },
      ],
    },
    {
      label: '帮助',
      submenu: helpSubmenu,
    },
  ];
}

export function createDarwinMenuSync({ electron, options, context, bridge, hasLogDirectory, openLogDirectory }) {
  let lastKey = null;

  async function showAboutDialog(versionDetails) {
    const dialogOptions = {
      type: 'info',
      title: TITLE,
      message: TITLE,
      ...(versionDetails.length > 0 ? { detail: versionDetails.join('\n') } : {}),
    };
    const owner = context.ui.window && !context.ui.window.isDestroyed?.() && context.ui.window.isVisible?.()
      ? context.ui.window
      : null;
    if (owner) await electron.dialog.showMessageBox(owner, dialogOptions);
    else await electron.dialog.showMessageBox(dialogOptions);
  }

  return function syncDarwinApplicationMenu({ fallbackActions = [], hasActiveUpdateNotice = false } = {}) {
    if (options.platform !== 'darwin') return;
    const checkingUpdate = Boolean(context.update.checkingUpdate);
    const canCheckUpdate = Boolean(
      context.update.updaterReachable
      && context.update.updater
      && !context.update.updateForce
      && !checkingUpdate
      && !context.update.updateDownloading
      && !context.update.updateOperation
      && !context.update.retryingUpdate
      && !context.lifecycle.quitting,
    );
    const canOpenSettings = Boolean(context.ui.workspaceLoaded && !context.ui.onStatusPage && !context.lifecycle.quitting);
    const logDirAvailable = hasLogDirectory();
    const key = JSON.stringify({
      appVersion: options.appVersion ?? null,
      dshVersion: options.dshVersion ?? null,
      checkingUpdate,
      canCheckUpdate,
      hasActiveUpdateNotice,
      canOpenSettings,
      logDirAvailable,
      fallback: fallbackActions.map(({ label, enabled }) => [label, enabled]),
    });
    if (key === lastKey) return;
    lastKey = key;

    const template = buildDarwinApplicationMenuTemplate({
      appVersion: options.appVersion,
      dshVersion: options.dshVersion,
      checkingUpdate,
      canCheckUpdate,
      hasActiveUpdateNotice,
      canOpenSettings,
      hasLogDirectory: logDirAvailable,
      fallbackActions,
      onAbout: (versionDetails) => void showAboutDialog(versionDetails),
      onCheckForUpdates: () => void bridge.runUpdateCheck({ manual: true }),
      onRevealUpdateNotice: () => bridge.revealUpdateNotice(),
      onOpenSettings: () => openSettingsInWorkspace(context, bridge),
      onZoomWorkspace: (action) => bridge.zoomWorkspace?.(action),
      onOpenLogDirectory: () => void openLogDirectory(),
      onQuit: () => void bridge.quit({ reason: 'menu' }),
    });
    electron.Menu.setApplicationMenu(electron.Menu.buildFromTemplate(template));
  };
}
