/**
 * macOS native application menu adapter: maps the unified desktop command model
 * (`desktop-commands.mjs`) onto Electron's macOS application menu template,
 * preserving native `role` entries (`services`, `hide`, `copy`/`paste`,
 * `minimize`, `front`, etc.) and Chinese `小原 Work` branding without leaking
 * `package.json` `name` or touching `app.getPath('userData')`.
 */

import { COMMAND_IDS } from '../desktop-commands.mjs';
import { TITLE } from './messages.mjs';

function toMenuItem(command, dispatchCommand, source) {
  return {
    id: command.id,
    label: command.label,
    ...(command.accelerator ? { accelerator: command.accelerator } : {}),
    enabled: command.enabled,
    click: () => void dispatchCommand(command.id, { source, expectedMeta: command.meta }),
  };
}

export function buildDarwinApplicationMenuTemplate({ resolved, dispatchCommand }) {
  const title = resolved.title ?? TITLE;
  const appCommands = resolved.surfaces.appMenu;
  const helpCommands = resolved.surfaces.appMenuHelp;

  const byId = new Map(appCommands.map((cmd) => [cmd.id, cmd]));
  const aboutCmd = byId.get(COMMAND_IDS.APP_ABOUT);
  const updateCmd = byId.get(COMMAND_IDS.UPDATE_REVEAL_NOTICE)
    ?? byId.get(COMMAND_IDS.UPDATE_ACTION)
    ?? byId.get(COMMAND_IDS.UPDATE_CHECK);
  const settingsCmd = byId.get(COMMAND_IDS.APP_SETTINGS);
  const quitCmd = byId.get(COMMAND_IDS.APP_QUIT);
  const zoomResetCmd = byId.get(COMMAND_IDS.VIEW_ZOOM_RESET);
  const zoomInCmd = byId.get(COMMAND_IDS.VIEW_ZOOM_IN);
  const zoomOutCmd = byId.get(COMMAND_IDS.VIEW_ZOOM_OUT);

  const recoveryHelp = helpCommands.filter((cmd) => cmd.group === 'recovery');
  const logHelp = helpCommands.filter((cmd) => cmd.group === 'logs');
  const helpSubmenu = [
    ...recoveryHelp.map((cmd) => toMenuItem(cmd, dispatchCommand, 'app-menu-help')),
    ...(recoveryHelp.length > 0 && logHelp.length > 0 ? [{ type: 'separator' }] : []),
    ...logHelp.map((cmd) => toMenuItem(cmd, dispatchCommand, 'app-menu-help')),
  ];

  return [
    {
      label: title,
      submenu: [
        ...(aboutCmd ? [toMenuItem(aboutCmd, dispatchCommand, 'app-menu')] : []),
        ...(updateCmd ? [toMenuItem(updateCmd, dispatchCommand, 'app-menu')] : []),
        { type: 'separator' },
        ...(settingsCmd ? [toMenuItem(settingsCmd, dispatchCommand, 'app-menu')] : []),
        { type: 'separator' },
        { label: '服务', role: 'services' },
        { type: 'separator' },
        { label: `隐藏 ${title}`, role: 'hide' },
        { label: '隐藏其他', role: 'hideOthers' },
        { label: '全部显示', role: 'unhide' },
        { type: 'separator' },
        ...(quitCmd ? [toMenuItem(quitCmd, dispatchCommand, 'app-menu')] : []),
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
        ...(zoomResetCmd ? [toMenuItem(zoomResetCmd, dispatchCommand, 'app-menu')] : []),
        ...(zoomInCmd ? [toMenuItem(zoomInCmd, dispatchCommand, 'app-menu')] : []),
        ...(zoomOutCmd ? [toMenuItem(zoomOutCmd, dispatchCommand, 'app-menu')] : []),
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

export function createDarwinMenuSync({ electron, options, dispatchCommand }) {
  let lastRevision = null;

  return function syncDarwinApplicationMenu(resolved) {
    if (options.platform !== 'darwin') return;
    const revision = resolved.revisions.appMenu;
    if (revision === lastRevision) return;
    lastRevision = revision;

    const template = buildDarwinApplicationMenuTemplate({ resolved, dispatchCommand });
    electron.Menu.setApplicationMenu(electron.Menu.buildFromTemplate(template));
  };
}
