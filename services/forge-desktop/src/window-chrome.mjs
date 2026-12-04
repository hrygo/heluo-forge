/**
 * Window chrome of the shell: macOS overlays its traffic lights on the workspace.
 * Windows places native caption controls and a menu button in the shell title bar.
 * Pure, so each rule is tested without Electron; `shell.mjs` only applies it.
 */

export const OVERLAY_HEIGHT = 36;
export const LIGHT_BACKGROUND = '#F4F8FC';
export const DARK_BACKGROUND = '#090E1A';
export const LIGHT_SYMBOL_COLOR = '#0E2A52';
export const DARK_SYMBOL_COLOR = '#F1F5F9';
export const MIN_WINDOW_WIDTH = 960;
export const MIN_WINDOW_HEIGHT = 640;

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
 * macOS and Windows hide the system title bar and keep native overlay controls.
 * Windows reserves a row for the shell title bar. Other platforms keep the system frame.
 * All platforms receive a theme-matched background and minimum dimensions.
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
      barHeight: OVERLAY_HEIGHT,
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
 * CSS injected into the macOS content WebContentsView so the
 * top header / sidebar header acts as a drag region while interactive controls
 * remain clickable, and native overlay controls have clean clearance.
 *
 * @returns {string}
 */
export function chromeInjectionCss() {
  return [
    'header, [class*="topbar" i], [class*="titlebar" i], .dcu-sb-root > :first-child, .dcu-sidebar-nav-root > :first-child {',
    '  -webkit-app-region: drag;',
    '}',
    'button, a, input, textarea, select, [role="button"], [role="menuitem"], [role="tab"], [role="link"], [contenteditable="true"], [tabindex]:not([tabindex="-1"]) {',
    '  -webkit-app-region: no-drag;',
    '}',
    // The host slot wrapper uses display: contents; its first child owns the sidebar layout.
    '[data-slot="sidebar"] > :first-child {',
    '  padding-top: 38px !important;',
    '}',
    '[data-slot="sidebar"] [data-window-drag] {',
    '  -webkit-app-region: drag;',
    '}',
  ].join('\n');
}
