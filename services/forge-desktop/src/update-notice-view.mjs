import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ACTIONS = new Map([
  ['#heluo-update-toggle', 'toggle'],
  ['#heluo-update-primary', 'primary'],
  ['#heluo-update-locate', 'locate'],
  ['#heluo-update-reopen', 'reopen'],
  ['#heluo-update-snooze', 'snooze'],
  ['#heluo-update-cancel', 'cancel'],
]);

/** An expanded notice may grow to this; one that lists what the update changes has more to say. */
const EXPANDED_HEIGHT = 225;
const EXPANDED_HEIGHT_WITH_NOTES = 280;

/** A local, sandboxed view over the top-right corner of the workspace. */
export function createUpdateNoticeView({ electron, window, workspace, path, topClearance, onAction, onError }) {
  const file = resolve(path);
  const fileHost = pathToFileURL(file).host;
  const view = new electron.WebContentsView({
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true },
  });
  const contents = view.webContents;
  let page = null;
  let progress = null;
  let revision = 0;
  view.setBackgroundColor?.('#00000000');
  view.setVisible(false);
  window.contentView.addChildView(view);
  restoreWorkspaceFocus();
  const deny = (event) => event.preventDefault();
  contents.on('will-navigate', deny);
  contents.on('will-frame-navigate', deny);
  contents.on('will-redirect', deny);
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('did-navigate-in-page', (_event, raw, isMainFrame) => {
    if (!isMainFrame || !page?.loaded) return;
    let action;
    try {
      const url = new URL(raw);
      if (url.protocol !== 'file:' || url.host !== fileHost || fileURLToPath(url) !== file ||
          url.searchParams.get('revision') !== String(page.revision)) return;
      action = ACTIONS.get(url.hash);
    } catch {
      return;
    }
    if (action !== undefined) void onAction(action, action === 'primary' ? page.primary : undefined);
  });

  function restoreWorkspaceFocus() {
    // Electron can make a newly attached or shown view the native first responder.
    if (window.isFocused() && contents.isFocused?.()) workspace.focus();
  }

  function resize() {
    if (page === null || window.isDestroyed()) return;
    const [width, height] = window.getContentSize();
    const edge = 12;
    const y = (window.isFullScreen() ? 0 : topClearance) + 8;
    const viewWidth = Math.max(1, Math.min(page.expanded ? 350 : 166, width - edge * 2));
    const widthChanged = page.width !== viewWidth;
    if (widthChanged) {
      page.width = viewWidth;
      page.height = page.expanded ? page.tallest : 40;
    }
    const viewHeight = Math.max(1, Math.min(page.height, height - y - 8));
    view.setBounds({ x: Math.max(0, width - viewWidth - edge), y, width: viewWidth, height: viewHeight });
    if (widthChanged && page.loaded && page.expanded) void fitHeight(page);
  }

  async function fitHeight(current) {
    const width = current.width;
    const measured = await Promise.resolve(contents.executeJavaScript?.("Math.ceil(document.getElementById('notice').getBoundingClientRect().bottom)")).catch(() => 0);
    if (page !== current || current.width !== width || window.isDestroyed()) return;
    if (Number.isInteger(measured) && measured >= 40) {
      current.height = Math.min(current.tallest, measured + 7);
      resize();
    }
  }

  /**
   * How far the download under way is, as the updater reports it; `null`
   * once there is nothing left to tell. What reaches the page is numbers and
   * nothing else, in place: the page is not loaded again for it. A page still
   * loading is told once it has loaded.
   */
  function setProgress(value) {
    if (value === null || typeof value !== 'object') {
      progress = null;
      return;
    }
    const number = (field) => (Number.isFinite(field) ? field : null);
    progress = {
      percent: number(value.percent),
      transferredBytes: number(value.transferredBytes) ?? 0,
      totalBytes: number(value.totalBytes),
      bytesPerSecond: number(value.bytesPerSecond),
    };
    tellProgress();
  }

  function tellProgress() {
    if (progress === null || page === null || !page.loaded) return;
    void Promise.resolve(contents.executeJavaScript?.(`window.__heluoSetProgress?.(${JSON.stringify(progress)})`)).catch(() => {});
  }

  async function show(query, { focus = false } = {}) {
    const key = JSON.stringify(query);
    if (page?.key !== key) {
      const expanded = query.expanded === '1';
      const focusRequest = focus ? 'requested' : (page?.focusRequest ?? (contents.isFocused?.() ? 'preserve' : null));
      const next = {
        key, revision: ++revision, expanded, primary: query.primary, height: expanded ? EXPANDED_HEIGHT : 40,
        tallest: query.notes ? EXPANDED_HEIGHT_WITH_NOTES : EXPANDED_HEIGHT,
        loaded: false, focusRequest,
      };
      page = next;
      view.setVisible(false);
      resize();
      next.promise = contents.loadFile(file, { query: { ...query, revision: String(next.revision) } }).then(async () => {
        if (page !== next || window.isDestroyed()) return false;
        next.loaded = true;
        tellProgress();
        if (next.expanded) await fitHeight(next);
        if (page !== next || window.isDestroyed()) return false;
        view.setVisible(true);
        if (next.focusRequest === null) restoreWorkspaceFocus();
        return true;
      }, () => {
        if (page === next) {
          page = null;
          onError();
        }
        return false;
      });
    }
    const current = page;
    if (focus) current.focusRequest = 'requested';
    if (!(await current.promise) || page !== current || window.isDestroyed()) return false;
    const shouldFocus = current.focusRequest === 'requested'
      || (current.focusRequest === 'preserve' && !workspace.isFocused?.());
    current.focusRequest = null;
    if (shouldFocus && window.isFocused()) {
      contents.focus();
      void Promise.resolve(contents.executeJavaScript?.("document.getElementById('update-toggle')?.focus()")).catch(() => {});
    }
    return true;
  }

  function hide() {
    page = null;
    if (!window.isDestroyed()) view.setVisible(false);
  }

  return { show, hide, resize, setProgress, close: () => { page = null; contents.close?.(); } };
}
