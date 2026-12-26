/**
 * The window frame the shell shows an identity page in: its own unified top
 * toolbar above a sandboxed view, laid out the same for the sign-in
 * (`iam-login.mjs`) and for a plugin's authorization page opened in the
 * sign-in session (`trusted-open.mjs`).
 *
 * The toolbar is the shell's own page. It names the platform and the verified
 * origin of what the view shows — displaying a consistent trust indicator for
 * both HTTPS and enterprise-pinned intranet HTTP — so the person can tell
 * whose page asks for credentials in a window with no address bar. Its actions
 * (reload, retry, cancel) are sent as same-document history events; the page
 * in the view is never touched.
 */

import { createHash } from 'node:crypto';

import { DARK_BACKGROUND, LIGHT_BACKGROUND, titleBarOverlayOptions } from './window-chrome.mjs';

export const WEB_PREFERENCES = Object.freeze({
  contextIsolation: true,
  sandbox: true,
  nodeIntegration: false,
  webSecurity: true,
  devTools: false,
});

export const TOOLBAR_HEIGHT = 48;
/** Outer 1px frame border width on Windows when the frameless auth window is restored. */
export const FRAME_BORDER = 1;
// The sign-in page keeps its own responsive layout: the viewport follows the
// window up to this width, is centred beyond it, and only shrinks (with a
// proportional zoom) below the floor. Both numbers are P0 candidates
// (PLAN-037 §3.3) and change only with that evidence.
const VIEWPORT_MAX_WIDTH = 1440;
const VIEWPORT_FLOOR_WIDTH = 1024;
const MIN_ZOOM = 0.8;

/**
 * Window chrome options for the authentication shell: frameless single-bar
 * chrome on macOS and Windows, native system frame on Linux.
 *
 * @param {{platform?: string, dark?: boolean}} [options]
 * @returns {object}
 */
export function authWindowChrome({ platform = process.platform, dark = false } = {}) {
  if (platform === 'darwin') {
    return {
      titleBarStyle: 'hidden',
      trafficLightPosition: { x: 14, y: 16 },
    };
  }
  if (platform === 'win32') {
    return {
      titleBarStyle: 'hidden',
      titleBarOverlay: {
        ...titleBarOverlayOptions({ dark }),
        height: TOOLBAR_HEIGHT,
      },
    };
  }
  return {};
}

/**
 * Formats a verified origin for the compact toolbar pill by showing only its
 * host while keeping the full origin in the tooltip.
 *
 * @param {string} site
 * @returns {string}
 */
export function formatSiteDisplay(site) {
  if (typeof site !== 'string') return '';
  const trimmed = site.trim();
  if (trimmed === '') return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.host;
    }
  } catch {
    // Keep non-URL strings verbatim.
  }
  return trimmed;
}

const TOOLBAR_SCRIPT = [
  "const send=(hash)=>history.pushState(null,'',hash);",
  "const bind=(id,hash)=>{const el=document.getElementById(id);if(el)el.onclick=()=>send(hash);};",
  "bind('cancel','#cancel');bind('reload','#reload');",
  "bind('error-retry','#retry');bind('error-cancel','#cancel');",
].join('');
const TOOLBAR_SCRIPT_HASH = createHash('sha256').update(TOOLBAR_SCRIPT).digest('base64');
export const TOOLBAR_URL = 'data:text/html;charset=utf-8,' + encodeURIComponent(`<!doctype html>
<html lang="zh-CN">
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-${TOOLBAR_SCRIPT_HASH}'">
<title>企业账号</title>
<style>
:root {
  color-scheme: light dark;
  --bg: ${LIGHT_BACKGROUND};
  --toolbar-bg: #FFFFFF;
  --toolbar-bg-inactive: #F8FAFC;
  --surface: #FFFFFF;
  --skeleton: #E6EFF8;
  --ink: #0E2A52;
  --muted: #48607E;
  --navy: #003584;
  --border: #D7E3F0;
  --hairline: 0.5px;
  --frame-border: rgba(14, 42, 82, 0.24);
  --frame-border-inactive: rgba(14, 42, 82, 0.13);
  --top-highlight: rgba(255, 255, 255, 0.85);
  --pill-bg: #EFF5FB;
  --pill-border: #C0D6EC;
  --btn-bg: #F8FAFC;
  --btn-hover: #EEF4FA;
  --btn-active: #E2ECF6;
  --accent: #2563EB;
  --accent-hover: #1D4ED8;
  --cyan: #00D2FE;
  --success: #059669;
  --success-bg: rgba(5, 150, 105, 0.1);
  --danger: #DC2626;
  --danger-bg: rgba(220, 38, 38, 0.09);
  --shadow-card: 0 16px 40px -12px rgba(14, 42, 82, 0.12), 0 4px 12px rgba(14, 42, 82, 0.05);
  --radius-sm: 6px;
  --radius-md: 8px;
  --radius-lg: 12px;
  --radius-xl: 16px;
  --ease: cubic-bezier(0.4, 0, 0.2, 1);
  --font-mono: ui-monospace, SFMono-Regular, Consolas, monospace;
  font: 13px/20px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
}
@media (max-resolution: 1.5dppx) {
  :root { --hairline: 1px; }
}
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) {
    --bg: ${DARK_BACKGROUND};
    --toolbar-bg: #111827;
    --toolbar-bg-inactive: #0D1424;
    --surface: #111827;
    --skeleton: rgba(148, 163, 184, 0.14);
    --ink: #F1F5F9;
    --muted: #94A3B8;
    --navy: #00D2FE;
    --border: rgba(148, 163, 184, 0.18);
    --frame-border: rgba(255, 255, 255, 0.16);
    --frame-border-inactive: rgba(255, 255, 255, 0.08);
    --top-highlight: rgba(255, 255, 255, 0.09);
    --pill-bg: rgba(37, 99, 235, 0.14);
    --pill-border: rgba(56, 189, 248, 0.28);
    --btn-bg: rgba(30, 41, 59, 0.72);
    --btn-hover: rgba(51, 65, 85, 0.85);
    --btn-active: rgba(51, 65, 85, 1);
    --accent: #3B82F6;
    --accent-hover: #2563EB;
    --cyan: #00D2FE;
    --success: #10B981;
    --success-bg: rgba(16, 185, 129, 0.16);
    --danger: #F87171;
    --danger-bg: rgba(248, 113, 113, 0.16);
    --shadow-card: 0 20px 48px -12px rgba(0, 0, 0, 0.55);
  }
}
:root[data-theme="dark"] {
  color-scheme: dark;
  --bg: ${DARK_BACKGROUND};
  --toolbar-bg: #111827;
  --toolbar-bg-inactive: #0D1424;
  --surface: #111827;
  --skeleton: rgba(148, 163, 184, 0.14);
  --ink: #F1F5F9;
  --muted: #94A3B8;
  --navy: #00D2FE;
  --border: rgba(148, 163, 184, 0.18);
  --frame-border: rgba(255, 255, 255, 0.16);
  --frame-border-inactive: rgba(255, 255, 255, 0.08);
  --top-highlight: rgba(255, 255, 255, 0.09);
  --pill-bg: rgba(37, 99, 235, 0.14);
  --pill-border: rgba(56, 189, 248, 0.28);
  --btn-bg: rgba(30, 41, 59, 0.72);
  --btn-hover: rgba(51, 65, 85, 0.85);
  --btn-active: rgba(51, 65, 85, 1);
  --accent: #3B82F6;
  --accent-hover: #2563EB;
  --cyan: #00D2FE;
  --success: #10B981;
  --success-bg: rgba(16, 185, 129, 0.16);
  --danger: #F87171;
  --danger-bg: rgba(248, 113, 113, 0.16);
  --shadow-card: 0 20px 48px -12px rgba(0, 0, 0, 0.55);
}
:root[data-theme="light"] {
  color-scheme: light;
}
html, body {
  height: 100%;
  margin: 0;
  background: var(--bg);
  color: var(--ink);
  overflow: hidden;
}
body {
  position: relative;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  user-select: none;
  transition: border-color 100ms var(--ease);
}
body[data-platform="win32"]:not([data-maximized="true"]) {
  border: ${FRAME_BORDER}px solid var(--frame-border);
}
body[data-platform="win32"][data-focused="false"]:not([data-maximized="true"]) {
  border-color: var(--frame-border-inactive);
}
body[data-platform="darwin"]:not([data-maximized="true"])::after {
  content: "";
  position: fixed;
  inset: 0;
  border: 1px solid var(--frame-border);
  border-radius: 10px;
  pointer-events: none;
  z-index: 9999;
  transition: border-color 100ms var(--ease);
}
body[data-platform="darwin"][data-focused="false"]:not([data-maximized="true"])::after {
  border-color: var(--frame-border-inactive);
}
.toolbar {
  position: relative;
  box-sizing: border-box;
  flex-shrink: 0;
  padding: 0 16px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  height: ${TOOLBAR_HEIGHT}px;
  background: var(--toolbar-bg);
  color: var(--ink);
  border-bottom: var(--hairline) solid var(--border);
  box-shadow: inset 0 1px 0 var(--top-highlight);
  transition: background-color 160ms var(--ease);
  -webkit-app-region: drag;
}
body[data-platform="win32"]:not([data-maximized="true"]) .toolbar {
  height: ${TOOLBAR_HEIGHT - FRAME_BORDER}px;
}
body[data-focused="false"] .toolbar {
  background: var(--toolbar-bg-inactive);
}
body[data-platform="darwin"] .toolbar { padding-left: 80px; }
body[data-platform="win32"] .toolbar { padding-right: 144px; }
.status {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  overflow: hidden;
  transition: opacity 160ms var(--ease);
}
body[data-focused="false"] .status,
body[data-focused="false"] .actions {
  opacity: 0.72;
}
.indicator {
  flex-shrink: 0;
  display: none;
  align-items: center;
  justify-content: center;
  width: 15px;
  height: 15px;
  color: var(--accent);
}
body[data-state="preparing"] .indicator,
body[data-state="https"] .indicator,
body[data-state="http"] .indicator,
body[data-state="success"] .indicator,
body[data-state="error"] .indicator { display: inline-flex; }
body[data-state="success"] .indicator { color: var(--success); }
body[data-state="error"] .indicator { color: var(--danger); }
body:not([data-state="https"]):not([data-state="http"]) .lock-icon { display: none; }
body:not([data-state="preparing"]) .pulse-dot { display: none; }
body:not([data-state="success"]) .check-icon { display: none; }
body:not([data-state="error"]) .error-icon { display: none; }
.shimmer-track {
  display: none;
  position: absolute;
  inset: auto 0 0;
  height: 2px;
  overflow: hidden;
}
body[data-state="preparing"] .shimmer-track,
body[data-loading="true"] .shimmer-track { display: block; }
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
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 500;
}
.site {
  flex: 0 1 auto;
  max-width: 280px;
  min-width: 0;
  font-size: 12px;
  line-height: 18px;
  font-variant-numeric: tabular-nums;
  color: var(--muted);
  background: var(--pill-bg);
  border: var(--hairline) solid var(--pill-border);
  border-radius: 999px;
  padding: 1px 9px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  -webkit-app-region: no-drag;
}
.site:empty { display: none; }
.actions {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  -webkit-app-region: no-drag;
}
button {
  flex-shrink: 0;
  box-sizing: border-box;
  height: 26px;
  white-space: nowrap;
  font: inherit;
  font-weight: 500;
  color: var(--ink);
  background: var(--btn-bg);
  padding: 0 10px;
  border: var(--hairline) solid var(--border);
  border-radius: var(--radius-sm);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  transition: background-color 100ms var(--ease), border-color 100ms var(--ease);
  -webkit-app-region: no-drag;
}
.error-actions button {
  height: 32px;
  padding: 0 16px;
  border-radius: var(--radius-md);
}
button:hover { background: var(--btn-hover); }
button:active { background: var(--btn-active); }
button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.btn-primary {
  background: var(--accent);
  border-color: var(--accent);
  color: #FFFFFF;
}
.btn-primary:hover { background: var(--accent-hover); border-color: var(--accent-hover); }
.btn-reload { display: none; }
body[data-state="https"] .btn-reload,
body[data-state="http"] .btn-reload,
body[data-state="callback"] .btn-reload { display: inline-flex; }
body[data-loading="true"] .btn-reload svg { animation: spin 900ms linear infinite; }
@keyframes spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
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
.stage {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  align-items: stretch;
  justify-content: center;
}
.viewport-frame {
  width: 100%;
  max-width: ${VIEWPORT_MAX_WIDTH}px;
  height: 100%;
  box-sizing: border-box;
  border-left: 1px solid transparent;
  border-right: 1px solid transparent;
}
@media (min-width: ${VIEWPORT_MAX_WIDTH + 1}px) {
  .viewport-frame {
    border-left-color: var(--border);
    border-right-color: var(--border);
  }
}
body[data-state="error"] .viewport-frame,
body[data-state="success"] .viewport-frame { display: none; }
.error-panel,
.success-panel {
  display: none;
  flex: 1;
  align-items: center;
  justify-content: center;
  padding: 24px;
}
body[data-state="error"] .error-panel { display: flex; }
body[data-state="success"] .success-panel { display: flex; }
.skeleton-panel {
  display: none;
  position: absolute;
  inset: 0;
  align-items: center;
  justify-content: center;
  padding: 24px;
  pointer-events: none;
}
body[data-state="preparing"] .skeleton-panel { display: flex; }
.skeleton-card {
  width: min(100%, 380px);
  box-sizing: border-box;
  padding: 28px 24px;
  border-radius: var(--radius-xl);
  background: var(--surface);
  border: var(--hairline) solid var(--border);
  box-shadow: var(--shadow-card);
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.skel {
  border-radius: var(--radius-md);
  background: var(--skeleton);
  animation: skelBreath 1200ms var(--ease) infinite;
}
.skel-head { width: 42%; height: 18px; margin: 0 auto 4px; }
.skel-field { width: 100%; height: 34px; }
.skel-btn { width: 100%; height: 32px; margin-top: 4px; opacity: 0.75; }
@keyframes skelBreath {
  0%, 100% { opacity: 0.55; }
  50% { opacity: 1; }
}
.error-card,
.success-card {
  max-width: 420px;
  width: 100%;
  box-sizing: border-box;
  padding: 28px 24px 24px;
  border-radius: var(--radius-xl);
  background: var(--surface);
  border: var(--hairline) solid var(--border);
  box-shadow: var(--shadow-card);
  text-align: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
}
.status-badge {
  width: 44px;
  height: 44px;
  border-radius: 50%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  margin-bottom: 2px;
}
.badge-danger {
  background: var(--danger-bg);
  color: var(--danger);
}
.badge-success {
  background: var(--success-bg);
  color: var(--success);
}
.error-title {
  margin: 0;
  font-size: 16px;
  line-height: 24px;
  font-weight: 600;
}
.error-message {
  margin: 0;
  color: var(--muted);
  font-size: 13px;
  line-height: 20px;
  user-select: text;
}
.error-actions {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  margin-top: 4px;
}
.error-details {
  margin-top: 4px;
  width: 100%;
  text-align: center;
}
.error-details[hidden] { display: none; }
.error-details summary {
  list-style: none;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  line-height: 18px;
  color: var(--muted);
  padding: 2px 6px;
  border-radius: var(--radius-sm);
  transition: color 100ms var(--ease);
}
.error-details summary::-webkit-details-marker { display: none; }
.error-details summary:hover { color: var(--ink); }
.error-details summary:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.details-chevron { transition: transform 160ms var(--ease); }
.error-details[open] .details-chevron { transform: rotate(90deg); }
.error-code {
  display: inline-block;
  margin-top: 8px;
  padding: 3px 10px;
  border-radius: 999px;
  border: var(--hairline) solid var(--pill-border);
  background: var(--pill-bg);
  color: var(--navy);
  font: 12px/18px var(--font-mono);
  font-variant-numeric: tabular-nums;
  user-select: text;
}
@media (forced-colors: active) {
  body[data-platform="win32"]:not([data-maximized="true"]),
  body[data-platform="darwin"]:not([data-maximized="true"])::after {
    border-color: ActiveBorder;
  }
  .toolbar, .error-card, .success-card, .skeleton-card { box-shadow: none; }
}
@media (prefers-reduced-motion: reduce) {
  .pulse-dot, .shimmer-bar, .skel, body[data-loading="true"] .btn-reload svg { animation: none; }
  body, body::after, .toolbar, .status, .actions, button, .error-details summary, .details-chevron { transition: none; }
}
</style>
<body data-state="preparing" data-loading="true" data-focused="true" data-maximized="false">
  <header class="toolbar">
    <div class="status" role="status" aria-live="polite">
      <span class="indicator" aria-hidden="true">
        <span class="pulse-dot"></span>
        <svg class="lock-icon" width="14" height="14" viewBox="0 0 16 16" fill="none">
          <path d="M4.5 7V5a3.5 3.5 0 1 1 7 0v2M3.5 7h9a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1Z" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>
        </svg>
        <svg class="check-icon" width="14" height="14" viewBox="0 0 16 16" fill="none">
          <circle cx="8" cy="8" r="6.25" stroke="currentColor" stroke-width="1.6"/>
          <path d="M5.25 8.2 7.1 10.05 10.9 6.25" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
        <svg class="error-icon" width="14" height="14" viewBox="0 0 16 16" fill="none">
          <circle cx="8" cy="8" r="6.25" stroke="currentColor" stroke-width="1.6"/>
          <path d="M8 5v3.5M8 10.9h.01" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>
        </svg>
      </span>
      <span class="label" id="label">正在连接企业认证…</span>
      <span class="site" id="site"></span>
    </div>
    <div class="actions">
      <button id="reload" class="btn-reload" type="button" title="刷新认证页" aria-label="刷新认证页" aria-keyshortcuts="Meta+R Control+R F5">
        <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M13.2 8a5.2 5.2 0 1 1-1.52-3.68L13.2 5.8M13.2 2.6v3.2H10" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
        <span>刷新</span>
      </button>
      <button id="cancel" type="button" title="取消登录 (Esc)" aria-label="取消登录 (Esc)" aria-keyshortcuts="Escape">取消</button>
    </div>
    <div class="shimmer-track" aria-hidden="true"><div class="shimmer-bar"></div></div>
  </header>
  <main class="stage">
    <div class="viewport-frame" aria-hidden="true"></div>
    <section class="skeleton-panel" aria-hidden="true">
      <div class="skeleton-card">
        <div class="skel skel-head"></div>
        <div class="skel skel-field"></div>
        <div class="skel skel-field"></div>
        <div class="skel skel-btn"></div>
      </div>
    </section>
    <section class="success-panel" role="status" aria-live="polite">
      <div class="success-card">
        <span class="status-badge badge-success" aria-hidden="true">
          <svg width="22" height="22" viewBox="0 0 16 16" fill="none">
            <path d="M3.5 8.4 6.5 11.4 12.5 5.2" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
        </span>
        <p class="error-title">登录成功</p>
        <p class="error-message">正在进入小原 Work…</p>
      </div>
    </section>
    <section class="error-panel" role="alert">
      <div class="error-card">
        <span class="status-badge badge-danger" aria-hidden="true">
          <svg width="20" height="20" viewBox="0 0 16 16" fill="none">
            <circle cx="8" cy="8" r="6.25" stroke="currentColor" stroke-width="1.6"/>
            <path d="M8 5v3.5M8 10.9h.01" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>
          </svg>
        </span>
        <p class="error-title">无法打开企业认证页面</p>
        <p class="error-message" id="error-message">请检查当前网络连接或代理设置后重试。</p>
        <div class="error-actions">
          <button id="error-retry" class="btn-primary" type="button">重试</button>
          <button id="error-cancel" type="button">关闭窗口</button>
        </div>
        <details class="error-details" id="error-details" hidden>
          <summary>
            <svg class="details-chevron" width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M6 4.2 10 8l-4 3.8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
            </svg>
            <span>查看详细信息</span>
          </summary>
          <div><span class="error-code" id="error-code"></span></div>
        </details>
      </div>
    </section>
  </main>
  <script>${TOOLBAR_SCRIPT}</script>
</body>
</html>`);

/** Writes the toolbar's read-only status slots; everything else in that page stays as loaded. */
function statusScript(label, site, { state, cancelText = null, loading = null, errorMessage = null, errorCode = null, platform = null, dark = null, focused = null, maximized = null } = {}) {
  const displaySite = formatSiteDisplay(site);
  const fullSite = typeof site === 'string' ? site : '';
  return `(() => {
  const label = document.getElementById('label');
  const site = document.getElementById('site');
  if (label === null || site === null) return false;
  label.textContent = ${JSON.stringify(label)};
  site.textContent = ${JSON.stringify(displaySite)};
  site.title = ${JSON.stringify(fullSite)};
  if (document.body) {
    document.body.dataset.state = ${JSON.stringify(state)};
    ${loading === null ? '' : `document.body.dataset.loading = ${JSON.stringify(loading ? 'true' : 'false')};`}
    ${platform === null ? '' : `document.body.dataset.platform = ${JSON.stringify(platform)};`}
    ${focused === null ? '' : `document.body.dataset.focused = ${JSON.stringify(focused ? 'true' : 'false')};`}
    ${maximized === null ? '' : `document.body.dataset.maximized = ${JSON.stringify(maximized ? 'true' : 'false')};`}
  }
  ${dark === null ? '' : `if (document.documentElement) document.documentElement.dataset.theme = ${JSON.stringify(dark ? 'dark' : 'light')};`}
  ${cancelText === null ? '' : `const cancel = document.getElementById('cancel'); if (cancel) cancel.textContent = ${JSON.stringify(cancelText)};`}
  ${errorMessage === null ? '' : `const err = document.getElementById('error-message'); if (err) err.textContent = ${JSON.stringify(errorMessage)};`}
  ${errorCode === null ? '' : `const codeEl = document.getElementById('error-code'); const detailsEl = document.getElementById('error-details'); if (codeEl) codeEl.textContent = ${JSON.stringify(errorCode ? `诊断参考：${errorCode}` : '')}; if (detailsEl) { detailsEl.hidden = ${JSON.stringify(!errorCode)}; detailsEl.open = false; }`}
  ${state === 'error' ? "document.getElementById('error-retry')?.focus?.();" : ''}
  ${platform === null ? '' : `const reloadBtn = document.getElementById('reload'); if (reloadBtn) reloadBtn.title = ${JSON.stringify(platform === 'darwin' ? '刷新认证页 (⌘R)' : '刷新认证页 (Ctrl+R)')};`}
  return true;
})();`;
}

/** Writes the toolbar's status slots through its own web contents; a page without both slots is not the toolbar. */
export async function toolbarStatus(webContents, label, site, options) {
  const updated = await webContents.executeJavaScript(statusScript(label, site, options));
  if (updated === false) throw new Error('TOOLBAR_SLOTS_MISSING');
}

/** Updates only the toolbar's loading progress indicator. */
export async function toolbarLoading(webContents, loading) {
  await webContents.executeJavaScript(
    `(() => { if (document.body) document.body.dataset.loading = ${JSON.stringify(loading ? 'true' : 'false')}; return true; })();`,
  );
}

/** Syncs platform spacing, focus, maximize state, and effective light/dark theme to the toolbar document. */
export async function toolbarChrome(webContents, { platform = null, dark = null, focused = null, maximized = null } = {}) {
  await webContents.executeJavaScript(`(() => {
  ${platform === null ? '' : `if (document.body) document.body.dataset.platform = ${JSON.stringify(platform)}; const reloadBtn = document.getElementById('reload'); if (reloadBtn) reloadBtn.title = ${JSON.stringify(platform === 'darwin' ? '刷新认证页 (⌘R)' : '刷新认证页 (Ctrl+R)')};`}
  ${focused === null ? '' : `if (document.body) document.body.dataset.focused = ${JSON.stringify(focused ? 'true' : 'false')};`}
  ${maximized === null ? '' : `if (document.body) document.body.dataset.maximized = ${JSON.stringify(maximized ? 'true' : 'false')};`}
  ${dark === null ? '' : `if (document.documentElement) document.documentElement.dataset.theme = ${JSON.stringify(dark ? 'dark' : 'light')};`}
  return true;
})();`);
}

/**
 * Keeps the view below the toolbar and inside the window: its viewport follows
 * the window up to `VIEWPORT_MAX_WIDTH`, is centred beyond it, and shrinks with a
 * proportional zoom (not below `MIN_ZOOM`) under the floor. `reset()` forgets the
 * zoom applied, for a committed page that may have reset the view's zoom.
 * `hide()` collapses the view so the shell's own error recovery panel is shown.
 */
export function createAuthLayout({ modal, view, contents, platform = process.platform }) {
  contents.setZoomMode?.('isolated');
  let lastZoom = null;
  let hidden = false;
  function layout() {
    if (!modal || modal.isDestroyed()) return;
    if (hidden) {
      view.setBounds({ x: 0, y: TOOLBAR_HEIGHT, width: 0, height: 0 });
      return;
    }
    const [width, height] = modal.getContentSize();
    if (!(width > 0) || !(height > 0)) return;
    const inset = platform === 'win32' && !modal.isMaximized?.() && !modal.isFullScreen?.() ? FRAME_BORDER : 0;
    const availWidth = Math.max(0, width - inset * 2);
    const viewWidth = Math.min(availWidth, VIEWPORT_MAX_WIDTH);
    const viewHeight = Math.max(0, height - TOOLBAR_HEIGHT - inset);
    const bounds = {
      x: inset + Math.floor((availWidth - viewWidth) / 2),
      y: TOOLBAR_HEIGHT,
      width: viewWidth,
      height: viewHeight,
    };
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
  return Object.assign(layout, {
    reset() { lastZoom = null; },
    hide() {
      hidden = true;
      layout();
    },
    show() {
      hidden = false;
      lastZoom = null;
      layout();
    },
  });
}
