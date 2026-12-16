import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';

import { ZOOM_MAX, ZOOM_MIN, ZOOM_STEP } from './preferences.mjs';

export const GLOBAL_HOTKEY = 'CommandOrControl+Shift+X';
export const AUTOSTART_FILE = 'heluo-forge-enterprise.desktop';
export const AUTOSTART_NAME = '小原 Work';

/** Round to the 0.1 steps and clamp into the supported range; a bad value starts at 100%. */
export function normalizeZoomFactor(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 1;
  const rounded = Math.round(value * 10) / 10;
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, rounded));
}

/** The next workspace zoom for an action: `in`, `out` or `reset`. */
export function nextZoomFactor(current, direction) {
  const base = normalizeZoomFactor(current);
  if (direction === 'reset') return 1;
  if (direction === 'in') return normalizeZoomFactor(base + ZOOM_STEP);
  if (direction === 'out') return normalizeZoomFactor(base - ZOOM_STEP);
  return base;
}

/**
 * Which workspace zoom action a keyboard event asks for, or null. The shell
 * owns Cmd/Ctrl with `=`, `+`, `-`, `_` and `0`; the update notice keeps its
 * own Alt/Option shortcut.
 */
export function matchZoomShortcut(input, platform) {
  if (!input || input.type !== 'keyDown') return null;
  const modifier = platform === 'darwin' ? input.meta : input.control;
  const otherModifier = platform === 'darwin' ? input.control : input.meta;
  if (!modifier || otherModifier || input.alt) return null;
  const key = typeof input.key === 'string' ? input.key : '';
  const code = typeof input.code === 'string' ? input.code : '';
  if (!input.shift && (key === '0' || code === 'Digit0' || code === 'Numpad0')) return 'reset';
  if (key === '=' || key === '+' || code === 'Equal' || code === 'NumpadAdd') return 'in';
  if (key === '-' || key === '_' || code === 'Minus' || code === 'NumpadSubtract') return 'out';
  return null;
}

/**
 * The localized context menu template for the workspace view. Editable areas
 * follow the page's own edit flags; links are opened only when `classifyTarget`
 * reports them external and same-origin links may still be copied. Production
 * builds pass `allowDevTools: false` and get no developer entry.
 */
export function buildContextMenuTemplate(params = {}, {
  classifyTarget,
  origin,
  allowDevTools = false,
  onOpenExternal,
  onCopyLink,
  onInspectElement,
} = {}) {
  const items = [];
  const flags = params?.editFlags ?? {};
  if (params?.isEditable === true) {
    items.push(
      { label: '撤销', role: 'undo', enabled: Boolean(flags.canUndo) },
      { label: '重做', role: 'redo', enabled: Boolean(flags.canRedo) },
      { type: 'separator' },
      { label: '剪切', role: 'cut', enabled: Boolean(flags.canCut) },
      { label: '复制', role: 'copy', enabled: Boolean(flags.canCopy) },
      { label: '粘贴', role: 'paste', enabled: Boolean(flags.canPaste) },
      { label: '粘贴为纯文本', role: 'pasteAndMatchStyle', enabled: Boolean(flags.canPaste) },
      { label: '全选', role: 'selectAll', enabled: Boolean(flags.canSelectAll) },
    );
  } else if (typeof params?.selectionText === 'string' && params.selectionText.trim() !== '') {
    items.push(
      { label: '复制', role: 'copy', enabled: flags.canCopy === undefined ? true : Boolean(flags.canCopy) },
      { label: '全选', role: 'selectAll', enabled: flags.canSelectAll === undefined ? true : Boolean(flags.canSelectAll) },
    );
  }
  const link = typeof params?.linkURL === 'string' && params.linkURL !== '' ? params.linkURL : null;
  if (link !== null && typeof classifyTarget === 'function') {
    const action = classifyTarget(link, origin === undefined ? {} : { origin });
    const linkItems = [];
    if (action === 'external') {
      linkItems.push({ label: '在默认浏览器中打开', click: () => onOpenExternal?.(link) });
      linkItems.push({ label: '复制链接地址', click: () => onCopyLink?.(link) });
    } else if (action === 'load') {
      linkItems.push({ label: '复制链接地址', click: () => onCopyLink?.(link) });
    }
    if (linkItems.length > 0) {
      if (items.length > 0) items.push({ type: 'separator' });
      items.push(...linkItems);
    }
  }
  if (allowDevTools === true) {
    if (items.length > 0) items.push({ type: 'separator' });
    items.push({ label: '检查元素', click: () => onInspectElement?.(params?.x, params?.y) });
  }
  return items;
}

/** Login item settings for macOS and Windows, including the silent-start argument. */
export function loginItemSettings(openAtLogin) {
  return { openAtLogin: Boolean(openAtLogin), openAsHidden: true, args: ['--hidden'] };
}

/** Whether the launch arguments ask the shell to stay in the tray. */
export function isHiddenStartArgv(argv) {
  return Array.isArray(argv) && argv.includes('--hidden');
}

/** `$XDG_CONFIG_HOME/autostart` (absolute only), falling back to `~/.config/autostart`. */
export function linuxAutostartPath({ env = process.env, home = homedir() } = {}) {
  const xdg = env?.XDG_CONFIG_HOME;
  const base = typeof xdg === 'string' && xdg.trim() !== '' && isAbsolute(xdg) ? xdg : join(home, '.config');
  return join(base, 'autostart', AUTOSTART_FILE);
}

function quoteDesktopExecArgument(value) {
  const escaped = String(value).replace(/([\\"`$])/gu, '\\$1').replaceAll('%', '%%');
  return `"${escaped}"`;
}

/** The XDG autostart entry written for a packaged Linux install. */
export function linuxAutostartEntry({ execPath, displayName = AUTOSTART_NAME }) {
  return [
    '[Desktop Entry]',
    'Type=Application',
    `Name=${displayName}`,
    `Exec=${quoteDesktopExecArgument(execPath)} --hidden`,
    'Terminal=false',
    'X-GNOME-Autostart-enabled=true',
    '',
  ].join('\n');
}
