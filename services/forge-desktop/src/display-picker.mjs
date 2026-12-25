/**
 * The window in which the person chooses what the workspace may show: the
 * screens and windows of this desktop as the system lists them, or — where
 * macOS has been told not to let the app record the screen — the way to change
 * that. On macOS 15 and later the system's own picker does this and the shell's
 * is never opened.
 *
 * It is the shell's own page (`resources/display-picker.html`): no Node, no
 * preload, a strict content policy, and one way back — a same-document
 * navigation whose fragment names the choice. The page is told what to show
 * through `executeJavaScript`; the names the system gives windows arrive in it
 * as text and are never markup.
 *
 * Loaded by `display-capture.mjs` when the first screen capture needs it.
 */

import { WEB_PREFERENCES } from './auth-frame.mjs';
import { ownerWorkArea } from './iam-window-size.mjs';
import { parseShellPageUrl } from './navigation.mjs';
import { themeBackgroundColor } from './window-chrome.mjs';

const TITLE = '选择要共享的内容';
const SIZE = Object.freeze({ width: 760, height: 560 });
const MIN_SIZE = Object.freeze({ width: 520, height: 360 });
const PICK = /^#heluo-pick-(\d{1,4})$/u;

/**
 * What the page's fragment says, when the navigation is the picker's own page
 * with nothing asked of it: a chosen source by its place in the list, cancel,
 * or the way to the system settings. Anything else — another file, a query, a
 * fragment the page never writes — is not the page speaking and is null.
 */
export function parsePickSignal(rawUrl, pagePath) {
  const parsed = parseShellPageUrl(rawUrl, pagePath);
  if (parsed === null || parsed.search !== '') return null;
  if (parsed.hash === '#heluo-pick-cancel') return { action: 'cancel' };
  if (parsed.hash === '#heluo-pick-settings') return { action: 'settings' };
  const pick = PICK.exec(parsed.hash);
  return pick === null ? null : { action: 'pick', index: Number(pick[1]) };
}

/**
 * The picker's size and place: inside the work area, centred on its owner; a
 * work area smaller than the window wins. Linux leaves the place to the window
 * manager, as the sign-in does.
 */
export function pickerBounds({ owner, workArea, platform }) {
  const area = workArea !== null && workArea !== undefined ? workArea : { width: SIZE.width, height: SIZE.height };
  const width = Math.max(MIN_SIZE.width, Math.min(SIZE.width, area.width));
  const height = Math.max(MIN_SIZE.height, Math.min(SIZE.height, area.height));
  return {
    width,
    height,
    minWidth: Math.min(MIN_SIZE.width, area.width),
    minHeight: Math.min(MIN_SIZE.height, area.height),
    ...(platform === 'linux' || !Number.isFinite(owner?.x) ? {} : {
      x: Math.round(owner.x + (owner.width - width) / 2),
      y: Math.round(owner.y + (owner.height - height) / 2),
    }),
  };
}

const isEscape = (input) => input?.type === 'keyDown' && input.key === 'Escape' && !input.isAutoRepeat && !input.isComposing
  && !input.alt && !input.control && !input.meta && !input.shift;

/**
 * One picker at a time over `owner`: `open(model)` shows it with what to list
 * (or the way to the settings) and settles with the person's answer — a source
 * by its place, `settings`, `cancel`, `failed` when its page could not be
 * shown, or `closed` when there was no owner left to show it over.
 */
export function createDisplayPicker({ electron, owner, page, platform, windowIcon }) {
  let modal = null;
  // What the open window is to show, the promise its caller waits on, and how it is kept.
  let shown = null;
  let answered = null;
  let answer = null;

  function finish(action) {
    const current = modal;
    const resolve = answer;
    modal = null;
    answer = null;
    answered = null;
    if (current !== null && !current.isDestroyed?.()) current.destroy();
    resolve?.(action);
  }

  function render(model) {
    shown = model;
    const contents = modal?.webContents;
    if (contents === undefined || contents.isDestroyed?.()) return;
    void Promise.resolve(contents.executeJavaScript?.(`window.__heluoPickerRender?.(${JSON.stringify(model)})`)).catch(() => {});
  }

  function open(model) {
    if (answered !== null) {
      // Already open for another ask: the same window shows the newer list.
      render(model);
      return answered;
    }
    if (owner.isDestroyed?.()) return Promise.resolve({ action: 'closed' });
    const bounds = pickerBounds({ owner: owner.getBounds?.(), workArea: ownerWorkArea(electron, owner, platform), platform });
    const modalIcon = (platform === 'win32' || platform === 'linux') && typeof windowIcon === 'string' && windowIcon !== '' ? windowIcon : undefined;
    modal = new electron.BrowserWindow({
      title: TITLE, parent: owner, modal: true, resizable: true, show: false, autoHideMenuBar: true,
      ...(modalIcon === undefined ? {} : { icon: modalIcon }),
      backgroundColor: themeBackgroundColor({ dark: Boolean(electron.nativeTheme?.shouldUseDarkColors) }),
      width: bounds.width, height: bounds.height, minWidth: bounds.minWidth, minHeight: bounds.minHeight,
      ...(bounds.x === undefined ? {} : { x: bounds.x, y: bounds.y }),
      webPreferences: WEB_PREFERENCES,
    });
    modal.removeMenu?.();
    const contents = modal.webContents;
    answered = new Promise((resolve) => { answer = resolve; });
    modal.on('closed', () => finish({ action: 'closed' }));
    contents.on('before-input-event', (event, input) => {
      if (!isEscape(input)) return;
      event.preventDefault();
      finish({ action: 'cancel' });
    });
    contents.on('will-navigate', (event) => event.preventDefault());
    contents.on('will-redirect', (event) => event.preventDefault());
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (!isMainFrame) return;
      const signal = parsePickSignal(url, page);
      if (signal !== null) finish(signal);
    });
    contents.on('render-process-gone', (_event, details) => {
      // A clean exit is a process swap, not a page that ended.
      if (details?.reason !== 'clean-exit') finish({ action: 'failed' });
    });
    contents.on('did-finish-load', () => {
      if (modal === null) return;
      render(shown);
      modal.show();
      modal.focus?.();
    });
    // The page is told what to show once it has loaded; nothing runs in it before.
    shown = model;
    void Promise.resolve(contents.loadFile(page)).catch(() => finish({ action: 'failed' }));
    return answered;
  }

  return {
    open,
    /** The request is over: the window goes, and its answer is no longer waited for. */
    close: () => finish({ action: 'cancelled' }),
    destroy: () => finish({ action: 'closed' }),
  };
}
