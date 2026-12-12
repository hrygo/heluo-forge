/**
 * Window chrome of the shell: native overlay window controls integrated directly
 * into the content view on macOS and Windows, with no separate outer title bar.
 * Pure, so each rule is tested without Electron; `shell.mjs` only applies it.
 */

export const OVERLAY_HEIGHT = 40;
export const LIGHT_BACKGROUND = '#F4F8FC';
export const DARK_BACKGROUND = '#090E1A';
export const LIGHT_SYMBOL_COLOR = '#0E2A52';
export const DARK_SYMBOL_COLOR = '#F1F5F9';
export const MIN_WINDOW_WIDTH = 960;
export const MIN_WINDOW_HEIGHT = 640;
/** The strip along the window's top edge that drags, past the system's own resize border. */
export const TOP_EDGE_HEIGHT = 12;
/** The room the macOS sidebar leaves above its first row for the traffic lights. */
export const SIDEBAR_CLEARANCE = 38;

/** How the sidebar's first child is named to the clearance strip that is as wide as it. */
const SIDEBAR_ANCHOR = '--heluo-sidebar';

/**
 * Window and view background color matching the active light or dark appearance.
 *
 * @param {{dark?: boolean}} [options]
 * @returns {string}
 */
export function themeBackgroundColor({ dark = false } = {}) {
  return dark ? DARK_BACKGROUND : LIGHT_BACKGROUND;
}

/**
 * Windows caption overlay colors matching light and dark appearance.
 *
 * @param {{dark?: boolean}} [options]
 * @returns {{color: string, symbolColor: string, height: number}}
 */
export function titleBarOverlayOptions({ dark = false } = {}) {
  return {
    color: '#00000000',
    symbolColor: dark ? DARK_SYMBOL_COLOR : LIGHT_SYMBOL_COLOR,
    height: OVERLAY_HEIGHT,
  };
}

/**
 * The chrome on a platform.
 *
 * On macOS (`darwin`) and Windows, the system title bar is hidden while native
 * overlay controls (traffic lights / caption overlay) float directly over the
 * content view (`barHeight: 0`): the window is its content, and nothing else.
 * Any other platform keeps the system frame. All platforms receive a
 * theme-matched background color and minimum dimensions, so startup never
 * flashes white in dark mode.
 *
 * @param {{platform: string, dark?: boolean}} options
 * @returns {{frameless: boolean, barHeight: number, controls: 'traffic-lights' | 'caption' | null,
 *   hideSystemButtons: boolean, window: object}}
 */
export function windowChrome({ platform, dark = false }) {
  const baseWindow = {
    backgroundColor: themeBackgroundColor({ dark }),
    minWidth: MIN_WINDOW_WIDTH,
    minHeight: MIN_WINDOW_HEIGHT,
  };
  if (platform === 'darwin') {
    return {
      frameless: true,
      barHeight: 0,
      controls: 'traffic-lights',
      hideSystemButtons: false,
      window: {
        ...baseWindow,
        titleBarStyle: 'hidden',
        trafficLightPosition: { x: 14, y: 14 },
      },
    };
  }
  if (platform === 'win32') {
    return {
      frameless: true,
      barHeight: 0,
      controls: 'caption',
      hideSystemButtons: false,
      window: {
        ...baseWindow,
        titleBarStyle: 'hidden',
        titleBarOverlay: titleBarOverlayOptions({ dark }),
      },
    };
  }
  return {
    frameless: false,
    barHeight: 0,
    controls: null,
    hideSystemButtons: false,
    window: baseWindow,
  };
}

/**
 * Where the content sits in a window of this size.
 *
 * @param {{width: number, height: number, barHeight?: number, fullscreen?: boolean}} options
 * @returns {{x: number, y: number, width: number, height: number}}
 */
export function contentBounds({ width, height, barHeight = 0, fullscreen = false }) {
  const bar = fullscreen ? 0 : barHeight;
  return { x: 0, y: bar, width, height: Math.max(0, height - bar) };
}

/**
 * CSS injected into the content WebContentsView on frameless platforms so the
 * top header / sidebar header acts as a drag region while interactive controls
 * remain clickable, and the native overlay controls have clean clearance.
 *
 * - macOS: the traffic lights are top-left, over the sidebar's header, which
 *   is given the room below them. That room, and a strip along the window's
 *   top edge, drag on every page: a page without a `header` has no drag
 *   region of its own, and only the system sees the clicks in one — that is
 *   where its double-click lives (the zoom the system settings name, then
 *   back). Both strips come before the page's content, so a control inside
 *   them keeps its own `no-drag`;
 * - Windows: DSH's own layout already reserves the top caption row and creates
 *   its drag strip when `data-windows-titlebar` and
 *   `--dsh-windows-titlebar-height` are present on `<html>` (see
 *   `chromeInjectionScript`). Injecting `padding-right` onto `header` or
 *   forcing `drag` onto `.dcu-sb-root` / `header` would crush narrow settings
 *   headers and block clicks on sidebar controls, so Windows only receives the
 *   interactive `no-drag` guard here.
 *
 * @param {{platform: string}} options
 * @returns {string}
 */
export function chromeInjectionCss({ platform } = {}) {
  const noDragRule = [
    'button, a, input, textarea, select, [role="button"], [role="menuitem"], [role="tab"], [role="link"], [contenteditable="true"], [tabindex]:not([tabindex="-1"]) {',
    '  -webkit-app-region: no-drag;',
    '}',
  ];
  if (platform === 'win32') {
    return [
      ...noDragRule,
      // Windows 10 omits the top 1px DWM frame border under titleBarStyle: 'hidden';
      // draw a subtle top hairline + inner highlight so the top edge stays visible even over pure white.
      'html[data-windows-titlebar]:not([data-fullscreen]):not([data-maximized])::before {',
      '  content: "";',
      '  position: fixed;',
      '  inset: 0 0 auto 0;',
      '  height: 1px;',
      '  background: rgba(14, 42, 82, 0.28);',
      '  box-shadow: 0 1px 0 rgba(255, 255, 255, 0.72);',
      '  pointer-events: none;',
      '  z-index: 2147483647;',
      '}',
      'html[data-windows-titlebar][data-window-focused="false"]:not([data-fullscreen]):not([data-maximized])::before {',
      '  background: rgba(14, 42, 82, 0.16);',
      '}',
      '@media (prefers-color-scheme: dark) {',
      '  html[data-windows-titlebar]:not([data-ds-theme-source="light"]):not([data-theme="light"]):not(.light):not([data-fullscreen]):not([data-maximized])::before {',
      '    background: rgba(255, 255, 255, 0.18);',
      '    box-shadow: 0 1px 0 rgba(0, 0, 0, 0.35);',
      '  }',
      '  html[data-windows-titlebar][data-window-focused="false"]:not([data-ds-theme-source="light"]):not([data-theme="light"]):not(.light):not([data-fullscreen]):not([data-maximized])::before {',
      '    background: rgba(255, 255, 255, 0.10);',
      '  }',
      '}',
      'html[data-windows-titlebar][data-ds-dark-theme]:not([data-fullscreen]):not([data-maximized])::before,',
      'html[data-windows-titlebar][data-ds-theme-source="dark"]:not([data-fullscreen]):not([data-maximized])::before,',
      'html[data-windows-titlebar][data-theme="dark"]:not([data-fullscreen]):not([data-maximized])::before,',
      'html[data-windows-titlebar].dark:not([data-fullscreen]):not([data-maximized])::before {',
      '  background: rgba(255, 255, 255, 0.18);',
      '  box-shadow: 0 1px 0 rgba(0, 0, 0, 0.35);',
      '}',
      'html[data-windows-titlebar][data-window-focused="false"][data-ds-dark-theme]:not([data-fullscreen]):not([data-maximized])::before,',
      'html[data-windows-titlebar][data-window-focused="false"][data-ds-theme-source="dark"]:not([data-fullscreen]):not([data-maximized])::before,',
      'html[data-windows-titlebar][data-window-focused="false"][data-theme="dark"]:not([data-fullscreen]):not([data-maximized])::before,',
      'html[data-windows-titlebar][data-window-focused="false"].dark:not([data-fullscreen]):not([data-maximized])::before {',
      '  background: rgba(255, 255, 255, 0.10);',
      '}',
      '@media (forced-colors: active) {',
      '  html[data-windows-titlebar]:not([data-fullscreen]):not([data-maximized])::before {',
      '    background: ActiveBorder;',
      '    box-shadow: none;',
      '  }',
      '}',
    ].join('\n');
  }
  const rules = [
    'header, [class*="topbar" i], [class*="titlebar" i], .dcu-sb-root > :first-child, .dcu-sidebar-nav-root > :first-child {',
    '  -webkit-app-region: drag;',
    '}',
    ...noDragRule,
  ];
  if (platform === 'darwin') {
    rules.push(
      // The host slot wrapper uses display: contents; its first child owns the sidebar layout.
      // It also names the sidebar, for the width of the clearance strip below.
      '[data-slot="sidebar"] > :first-child {',
      `  padding-top: ${SIDEBAR_CLEARANCE}px !important;`,
      `  anchor-name: ${SIDEBAR_ANCHOR};`,
      '}',
      '[data-slot="sidebar"] [data-window-drag] {',
      '  -webkit-app-region: drag;',
      '}',
      // The window's top edge drags whatever the page lays out there. The page never
      // aims its own hit testing at the strip.
      'html::before {',
      '  content: "";',
      '  position: fixed;',
      '  inset: 0 0 auto 0;',
      `  height: ${TOP_EDGE_HEIGHT}px;`,
      '  -webkit-app-region: drag;',
      '  pointer-events: none;',
      '}',
      // The room left for the traffic lights stands in for the title bar over the
      // sidebar, so it drags too. Anchor sizing takes no part in the page's layout and
      // follows a collapsed sidebar; with no box to measure, the width is invalid and
      // the strip is nothing.
      'body::before {',
      '  content: "";',
      '  position: fixed;',
      '  top: 0;',
      '  left: 0;',
      `  width: anchor-size(${SIDEBAR_ANCHOR} width);`,
      `  height: ${SIDEBAR_CLEARANCE}px;`,
      '  -webkit-app-region: drag;',
      '  pointer-events: none;',
      '}',
    );
  }
  return rules.join('\n');
}

/**
 * Script injected into the workspace WebContentsView so the desktop shell
 * stays in sync with the web app's effective light/dark/system appearance
 * (including in-app theme toggles that differ from the OS theme).
 *
 * @returns {string}
 */
export function workspaceThemeSyncScript() {
  return [
    '(() => {',
    '  const root = document.documentElement;',
    '  if (!root) return;',
    '  const media = typeof window.matchMedia === "function" ? window.matchMedia("(prefers-color-scheme: dark)") : null;',
    '  const parseBgDark = (el) => {',
    '    if (!el || typeof getComputedStyle !== "function") return null;',
    '    const bg = getComputedStyle(el).backgroundColor;',
    '    const m = typeof bg === "string" ? bg.match(/^rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)(?:,\\s*([\\d.]+))?\\)$/i) : null;',
    '    if (!m) return null;',
    '    const alpha = m[4] === undefined ? 1 : Number(m[4]);',
    '    if (!Number.isFinite(alpha) || alpha <= 0.5) return null;',
    '    return 0.2126 * Number(m[1]) + 0.7152 * Number(m[2]) + 0.0722 * Number(m[3]) < 128;',
    '  };',
    '  const readTheme = () => {',
    "    if (root.hasAttribute('data-ds-dark-theme')) return { dark: true, source: 'dark' };",
    "    const source = root.getAttribute('data-ds-theme-source');",
    "    if (source === 'dark') return { dark: true, source: 'dark' };",
    "    if (source === 'light') return { dark: false, source: 'light' };",
    "    const dataTheme = root.getAttribute('data-theme');",
    "    if (dataTheme === 'dark' || root.classList?.contains('dark')) return { dark: true, source: 'dark' };",
    "    if (dataTheme === 'light' || root.classList?.contains('light')) return { dark: false, source: 'light' };",
    "    const cs = typeof getComputedStyle === 'function' ? getComputedStyle(root).colorScheme : '';",
    "    if (cs === 'dark' || cs === 'only dark') return { dark: true, source: 'dark' };",
    "    if (cs === 'light' || cs === 'only light') return { dark: false, source: 'light' };",
    '    const bodyDark = parseBgDark(document.body) ?? parseBgDark(root);',
    "    if (bodyDark !== null) return { dark: bodyDark, source: bodyDark ? 'dark' : 'light' };",
    "    return { dark: Boolean(media?.matches), source: 'system' };",
    '  };',
    '  const reportTheme = () => {',
    '    const { dark, source } = readTheme();',
    '    const prevDark = window.__heluoReportedDark;',
    '    const prevSource = window.__heluoReportedThemeSource;',
    '    if (prevDark !== dark) {',
    '      window.__heluoReportedDark = dark;',
    '      window.__heluoReportedThemeSource = source;',
    "      console.debug(dark ? '__heluo_theme__:dark' : '__heluo_theme__:light');",
    '      return;',
    '    }',
    "    if (source === 'system' && prevSource !== undefined && prevSource !== 'system') {",
    '      window.__heluoReportedThemeSource = source;',
    "      console.debug('__heluo_theme__:system');",
    '      return;',
    '    }',
    '    window.__heluoReportedThemeSource = source;',
    '  };',
    '  reportTheme();',
    '  if (!window.__heluoThemeObserved) {',
    '    window.__heluoThemeObserved = true;',
    "    if (typeof MutationObserver === 'function') {",
    '      new MutationObserver(reportTheme).observe(root, {',
    "        attributes: true, attributeFilter: ['data-ds-dark-theme', 'data-ds-theme-source', 'data-theme', 'class', 'style'],",
    '      });',
    '    }',
    "    media?.addEventListener?.('change', reportTheme);",
    '  }',
    '})();',
  ].join('\n');
}

/**
 * Script injected into the content WebContentsView on Windows so DSH's
 * built-in `[data-windows-titlebar]` layout reserves the top caption strip
 * across all columns and syncs fullscreen, maximized, and focus state, without
 * needing a preload.
 *
 * @param {{platform?: string, fullscreen?: boolean, maximized?: boolean, focused?: boolean}} [options]
 * @returns {string | null}
 */
export function chromeInjectionScript({ platform, fullscreen = false, maximized = false, focused = true } = {}) {
  if (platform !== 'win32') return null;
  const isFullscreen = Boolean(fullscreen);
  const isMaximized = Boolean(maximized);
  const isFocused = Boolean(focused);
  return [
    '(() => {',
    '  const root = document.documentElement;',
    '  if (!root) return;',
    "  root.dataset.windowsTitlebar = '';",
    `  root.style.setProperty('--dsh-windows-titlebar-height', '${OVERLAY_HEIGHT}px');`,
    `  root.toggleAttribute('data-fullscreen', ${isFullscreen});`,
    `  root.toggleAttribute('data-maximized', ${isMaximized});`,
    `  root.dataset.windowFocused = '${isFocused}';`,
    '})();',
    workspaceThemeSyncScript(),
  ].join('\n');
}

/**
 * Script injected into the standalone Coremail desktop WebContentsView (`?embed=desktop`)
 * so macOS traffic-light clearance (`78px` windowed / `0px` fullscreen) and Windows
 * Window Controls Overlay (`geometrychange` guarded by `wco?.visible && rect.width > 0`,
 * fallback `140px`, capped `240px`, `0px` when fullscreen/inactive) stay synchronized
 * with `--embed-top-clearance: 0px`.
 *
 * @param {{platform?: string, fullscreen?: boolean}} [options]
 * @returns {string | null}
 */
export function standaloneChromeInjectionScript({ platform, fullscreen = false } = {}) {
  if (platform !== 'darwin' && platform !== 'win32') return null;
  const isFullscreen = Boolean(fullscreen);
  if (platform === 'darwin') {
    return [
      '(() => {',
      '  const root = document.documentElement;',
      '  if (!root) return;',
      "  root.dataset.platform = 'darwin';",
      "  root.style.setProperty('--embed-top-clearance', '0px');",
      "  root.style.setProperty('--desktop-caption-right-clearance', '0px');",
      `  root.style.setProperty('--desktop-traffic-light-left-clearance', '${isFullscreen ? 0 : 78}px');`,
      '})();',
    ].join('\n');
  }
  return [
    '(() => {',
    '  const root = document.documentElement;',
    '  if (!root) return;',
    "  root.dataset.platform = 'win32';",
    "  root.style.setProperty('--embed-top-clearance', '0px');",
    "  root.style.setProperty('--desktop-traffic-light-left-clearance', '0px');",
    `  window.__heluoWcoFullscreen = ${isFullscreen};`,
    '  const applyCaptionClearance = () => {',
    '    if (window.__heluoWcoFullscreen) {',
    "      root.style.setProperty('--desktop-caption-right-clearance', '0px');",
    '      return;',
    '    }',
    '    const wco = navigator?.windowControlsOverlay;',
    '    if (wco && typeof wco.getTitlebarAreaRect === "function") {',
    '      if (wco.visible) {',
    '        const rect = wco.getTitlebarAreaRect();',
    '        if (rect && rect.width > 0) {',
    '          const right = Math.max(0, Math.min(240, Math.round(window.innerWidth - rect.right)));',
    "          root.style.setProperty('--desktop-caption-right-clearance', `${right}px`);",
    '          return;',
    '        }',
    '      }',
    "      root.style.setProperty('--desktop-caption-right-clearance', '0px');",
    '      return;',
    '    }',
    "    root.style.setProperty('--desktop-caption-right-clearance', '140px');",
    '  };',
    '  applyCaptionClearance();',
    '  if (!window.__heluoWcoObserved && navigator?.windowControlsOverlay?.addEventListener) {',
    '    window.__heluoWcoObserved = true;',
    "    navigator.windowControlsOverlay.addEventListener('geometrychange', applyCaptionClearance);",
    '  }',
    '})();',
  ].join('\n');
}
