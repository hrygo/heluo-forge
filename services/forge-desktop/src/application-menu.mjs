export const WORKSPACE_MENU_COMMANDS = [
  { id: 'reload-workspace', label: '重新载入工作台', accelerator: 'CommandOrControl+R', method: 'reload' },
  { id: 'force-reload-workspace', label: '强制重新载入工作台', accelerator: 'CommandOrControl+Shift+R', method: 'reloadIgnoringCache' },
  { id: 'developer-tools', label: '开发者工具', accelerator: 'Ctrl+Shift+I', macAccelerator: 'Alt+Command+I', method: 'toggleDevTools' },
];

export function applicationMenuTemplate({ platform, title, showUpdates, showWindow, openWindowsMenu, showShortcuts, runWorkspaceCommand }) {
  const mac = platform === 'darwin';
  const menuLabel = (label, key) => mac ? label : `${label}(&${key})`;
  const divider = { type: 'separator' };
  const about = { label: `关于${title}`, role: 'about' };
  const updates = { id: 'version-and-updates', label: '版本与更新', accelerator: 'CommandOrControl+Alt+U', enabled: false, click: showUpdates };
  const quit = { label: `退出${title}`, role: 'quit' };
  return [
    ...(mac ? [{ label: title, role: 'appMenu', submenu: [
      about,
      updates,
      divider,
      { label: '服务', role: 'services' },
      divider,
      { label: `隐藏${title}`, role: 'hide' },
      { label: '隐藏其他', role: 'hideOthers' },
      { label: '显示全部', role: 'unhide' },
      divider,
      quit,
    ] }] : []),
    { label: menuLabel('文件', 'F'), role: 'fileMenu', submenu: [
      { label: '关闭窗口', role: 'close' },
      ...(mac ? [] : [divider, quit]),
    ] },
    { label: menuLabel('编辑', 'E'), role: 'editMenu', submenu: [
      { label: '撤销', role: 'undo' },
      { label: '重做', role: 'redo' },
      divider,
      { label: '剪切', role: 'cut' },
      { label: mac ? '拷贝' : '复制', role: 'copy' },
      { label: '粘贴', role: 'paste' },
      ...(mac ? [{ label: '粘贴并匹配样式', role: 'pasteAndMatchStyle' }] : []),
      { label: '删除', role: 'delete' },
      { label: '全选', role: 'selectAll' },
      ...(mac ? [
        divider,
        { label: '替换', submenu: [
          { label: '显示替换', role: 'showSubstitutions' },
          divider,
          { label: '智能引号', role: 'toggleSmartQuotes' },
          { label: '智能破折号', role: 'toggleSmartDashes' },
          { label: '文本替换', role: 'toggleTextReplacement' },
        ] },
        { label: '朗读', submenu: [
          { label: '开始朗读', role: 'startSpeaking' },
          { label: '停止朗读', role: 'stopSpeaking' },
        ] },
      ] : []),
    ] },
    { label: menuLabel(mac ? '显示' : '查看', 'V'), role: 'viewMenu', submenu: [
      { label: '实际大小', role: 'resetZoom' },
      { label: '放大', role: 'zoomIn' },
      { label: '缩小', role: 'zoomOut' },
      divider,
      { id: 'full-screen', label: '进入全屏幕', role: 'togglefullscreen' },
    ] },
    { label: menuLabel('工具', 'T'), submenu: WORKSPACE_MENU_COMMANDS.map(({ id, label, accelerator, macAccelerator, method }) => ({
      id,
      label,
      accelerator: mac && macAccelerator ? macAccelerator : accelerator,
      enabled: false,
      click: () => runWorkspaceCommand(method),
    })) },
    { label: menuLabel('窗口', 'W'), role: 'windowMenu', submenu: [
      { label: '最小化', role: 'minimize' },
      ...(mac ? [{ label: '缩放', role: 'zoom' }, divider, { label: '全部置于顶层', role: 'front' }] : [divider]),
      { id: 'show-main-window', label: '显示主窗口', click: showWindow },
    ] },
    { label: menuLabel('帮助', 'H'), role: 'help', submenu: [
      { label: '键盘快捷键', click: showShortcuts },
      ...(mac ? [] : [divider, updates, about]),
      ...(platform === 'win32' ? [{
        id: 'show-application-menu',
        label: '打开应用菜单',
        accelerator: 'F10',
        visible: false,
        click: openWindowsMenu,
      }] : []),
    ] },
  ];
}
