/**
 * The window frame the shell shows an identity page in: its own toolbar above a
 * sandboxed view, laid out the same for the sign-in (`iam-login.mjs`) and for a
 * plugin's authorization page opened in the sign-in session (`trusted-open.mjs`).
 *
 * The toolbar is the shell's own page. It names the platform and the verified
 * origin of what the view shows — a lock for HTTPS, "未加密" for HTTP — so the
 * person can tell whose page asks for a password, in a window with no address
 * bar. It has one action, cancel, sent as a same-document history event; the
 * page in the view is never touched.
 */

import { createHash } from 'node:crypto';

import { DARK_BACKGROUND, LIGHT_BACKGROUND } from './window-chrome.mjs';

export const WEB_PREFERENCES = Object.freeze({
  contextIsolation: true,
  sandbox: true,
  nodeIntegration: false,
  webSecurity: true,
  devTools: false,
});

const TOOLBAR_HEIGHT = 52;
// The sign-in page keeps its own responsive layout: the viewport follows the
// window up to this width, is centred beyond it, and only shrinks (with a
// proportional zoom) below the floor. Both numbers are P0 candidates
// (PLAN-037 §3.3) and change only with that evidence.
const VIEWPORT_MAX_WIDTH = 1440;
const VIEWPORT_FLOOR_WIDTH = 1024;
const MIN_ZOOM = 0.8;

const CANCEL_SCRIPT = "const c=()=>history.pushState(null,'','#cancel');document.getElementById('cancel').onclick=c;";
const CANCEL_SCRIPT_HASH = createHash('sha256').update(CANCEL_SCRIPT).digest('base64');
export const TOOLBAR_URL = 'data:text/html;charset=utf-8,' + encodeURIComponent(`<!doctype html>
<html lang="zh-CN">
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-${CANCEL_SCRIPT_HASH}'">
<title>企业账号</title>
<style>
:root {
  color-scheme: light dark;
  --bg: ${LIGHT_BACKGROUND};
  --ink: #0E2A52;
  --muted: #48607E;
  --border: #D7E3F0;
  --pill-bg: #EFF5FB;
  --pill-border: #C0D6EC;
  --btn-bg: #F8FAFC;
  --btn-hover: #EEF4FA;
  --btn-active: #E2ECF6;
  --accent: #2563EB;
  --cyan: #00D2FE;
  --warn: #92400E;
  font: 13px/1.4 -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: ${DARK_BACKGROUND};
    --ink: #F1F5F9;
    --muted: #94A3B8;
    --border: rgba(148, 163, 184, 0.18);
    --pill-bg: rgba(37, 99, 235, 0.14);
    --pill-border: rgba(56, 189, 248, 0.28);
    --btn-bg: rgba(30, 41, 59, 0.72);
    --btn-hover: rgba(51, 65, 85, 0.85);
    --btn-active: rgba(51, 65, 85, 1);
    --accent: #2563EB;
    --cyan: #38BDF8;
    --warn: #FBBF24;
  }
}
body {
  position: relative;
  box-sizing: border-box;
  margin: 0;
  padding: 0 16px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  height: ${TOOLBAR_HEIGHT}px;
  background: var(--bg);
  color: var(--ink);
  border-bottom: 1px solid var(--border);
  user-select: none;
}
.status {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  overflow: hidden;
}
.indicator {
  flex-shrink: 0;
  display: none;
  align-items: center;
  justify-content: center;
  width: 14px;
  height: 14px;
  color: var(--accent);
}
body[data-state="preparing"] .indicator,
body[data-state="https"] .indicator { display: inline-flex; }
body:not([data-state="https"]) .lock-icon { display: none; }
body:not([data-state="preparing"]) .pulse-dot,
body:not([data-state="preparing"]) .shimmer-track { display: none; }
.transport {
  display: none;
  flex-shrink: 0;
  color: var(--warn);
  font-weight: 500;
}
body[data-state="http"] .transport { display: inline; }
.pulse-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--accent);
  animation: pulse 1.4s ease-in-out infinite;
}
@keyframes pulse {
  0%, 100% { opacity: 0.35; transform: scale(0.9); }
  50% { opacity: 1; transform: scale(1.1); }
}
.label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 500;
}
.site {
  min-width: 0;
  font-size: 12px;
  line-height: 1.3;
  color: var(--muted);
  background: var(--pill-bg);
  border: 1px solid var(--pill-border);
  border-radius: 999px;
  padding: 2px 9px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.site:empty { display: none; }
button {
  flex-shrink: 0;
  white-space: nowrap;
  font: inherit;
  font-weight: 500;
  color: var(--ink);
  background: var(--btn-bg);
  padding: 5px 12px;
  border: 1px solid var(--border);
  border-radius: 8px;
  cursor: pointer;
  transition: background-color 120ms ease, border-color 120ms ease;
}
button:hover { background: var(--btn-hover); }
button:active { background: var(--btn-active); }
button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.shimmer-track {
  position: absolute;
  inset: auto 0 0;
  height: 2px;
  overflow: hidden;
}
.shimmer-bar {
  position: absolute;
  inset: 0 auto 0 0;
  width: 36%;
  border-radius: 999px;
  background: linear-gradient(90deg, transparent, var(--accent), var(--cyan), transparent);
  animation: heluoShimmer 1.5s ease-in-out infinite;
}
@keyframes heluoShimmer {
  0% { transform: translateX(-110%); }
  100% { transform: translateX(380%); }
}
@media (prefers-reduced-motion: reduce) {
  .pulse-dot, .shimmer-bar { animation: none; }
}
</style>
<body data-state="preparing">
  <div class="status" role="status" aria-live="polite">
    <span class="indicator" aria-hidden="true">
      <span class="pulse-dot"></span>
      <svg class="lock-icon" width="14" height="14" viewBox="0 0 16 16" fill="none">
        <path d="M4.5 7V5a3.5 3.5 0 1 1 7 0v2M3.5 7h9a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1Z" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>
      </svg>
    </span>
    <span class="transport">未加密</span>
    <span class="label" id="label">正在准备企业登录</span>
    <span class="site" id="site"></span>
  </div>
  <button id="cancel" type="button" aria-keyshortcuts="Escape">取消登录</button>
  <div class="shimmer-track" aria-hidden="true"><div class="shimmer-bar"></div></div>
  <script>${CANCEL_SCRIPT}</script>
</body>
</html>`);

/** Writes the toolbar's read-only status slots; everything else in that page stays as loaded. */
function statusScript(label, site, { state, cancelText = null }) {
  return `(() => {
  const label = document.getElementById('label');
  const site = document.getElementById('site');
  if (label === null || site === null) return false;
  label.textContent = ${JSON.stringify(label)};
  site.textContent = ${JSON.stringify(site)};
  site.title = ${JSON.stringify(site)};
  if (document.body) document.body.dataset.state = ${JSON.stringify(state)};
  ${cancelText === null ? '' : `const cancel = document.getElementById('cancel'); if (cancel) cancel.textContent = ${JSON.stringify(cancelText)};`}
  return true;
})();`;
}

/** Writes the toolbar's status slots through its own web contents; a page without both slots is not the toolbar. */
export async function toolbarStatus(webContents, label, site, options) {
  const updated = await webContents.executeJavaScript(statusScript(label, site, options));
  if (updated === false) throw new Error('TOOLBAR_SLOTS_MISSING');
}

/**
 * Keeps the view below the toolbar and inside the window: its viewport follows
 * the window up to `VIEWPORT_MAX_WIDTH`, is centred beyond it, and shrinks with a
 * proportional zoom (not below `MIN_ZOOM`) under the floor. `reset()` forgets the
 * zoom applied, for a committed page that may have reset the view's zoom.
 */
export function createAuthLayout({ modal, view, contents }) {
  contents.setZoomMode?.('isolated');
  let lastZoom = null;
  function layout() {
    if (!modal || modal.isDestroyed()) return;
    const [width, height] = modal.getContentSize();
    if (!(width > 0) || !(height > 0)) return;
    const viewWidth = Math.min(width, VIEWPORT_MAX_WIDTH);
    const viewHeight = Math.max(0, height - TOOLBAR_HEIGHT);
    const bounds = { x: Math.floor((width - viewWidth) / 2), y: TOOLBAR_HEIGHT, width: viewWidth, height: viewHeight };
    const targetZoom = Math.min(1, Math.max(MIN_ZOOM, viewWidth / VIEWPORT_FLOOR_WIDTH));
    const needsZoom = viewHeight > 0 && (lastZoom === null || Math.abs(targetZoom - lastZoom) > 1e-6);
    const zoomOut = targetZoom < (lastZoom ?? contents.getZoomFactor?.() ?? 1);
    // Bounds and zoom can reach different frames. Keep the intermediate
    // viewport wide enough by zooming out first and zooming in last.
    if (needsZoom && zoomOut) contents.setZoomFactor?.(targetZoom);
    view.setBounds(bounds);
    if (needsZoom && !zoomOut) contents.setZoomFactor?.(targetZoom);
    if (needsZoom) lastZoom = targetZoom;
  }
  return Object.assign(layout, { reset() { lastZoom = null; } });
}
