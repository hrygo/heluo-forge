/**
 * Window chrome of the shell: native overlay window controls integrated directly
 * into the content view on macOS and Windows, with no separate outer title bar.
 * Pure, so each rule is tested without Electron; `shell.mjs` only applies it.
 */

export const OVERLAY_HEIGHT = 36;

/**
 * Windows caption overlay colors matching light and dark appearance.
 *
 * @param {{dark?: boolean}} [options]
 * @returns {{color: string, symbolColor: string, height: number}}
 */
export function titleBarOverlayOptions({ dark = false } = {}) {
  return {
    color: '#00000000',
    symbolColor: dark ? '#f2f2f2' : '#1a1a1a',
    height: OVERLAY_HEIGHT,
  };
}

/**
 * The chrome on a platform.
 *
 * On macOS (`darwin`) and Windows (`win32`), the system title bar is hidden
 * while native overlay controls (traffic lights / caption overlay) float
 * directly over the content view (`barHeight: 0`). Any other platform keeps
 * the system frame.
 *
 * @param {{platform: string, dark?: boolean}} options
 * @returns {{frameless: boolean, barHeight: number, controls: 'traffic-lights' | 'caption' | null,
 *   hideSystemButtons: boolean, window: object}}
 */
export function windowChrome({ platform, dark = false }) {
  if (platform === 'darwin') {
    return {
      frameless: true,
      barHeight: 0,
      controls: 'traffic-lights',
      hideSystemButtons: false,
      window: {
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
        titleBarStyle: 'hidden',
        titleBarOverlay: titleBarOverlayOptions({ dark }),
      },
    };
  }
  return { frameless: false, barHeight: 0, controls: null, hideSystemButtons: false, window: {} };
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
 * remain clickable, and native overlay controls have clean clearance.
 *
 * @param {{platform: string}} options
 * @returns {string}
 */
export function chromeInjectionCss({ platform }) {
  const base = [
    'header, [class*="topbar" i], [class*="titlebar" i], .dcu-sb-root > :first-child, .dcu-sidebar-nav-root > :first-child {',
    '  -webkit-app-region: drag;',
    '}',
    'button, a, input, textarea, select, [role="button"], [role="menuitem"], [role="tab"], [role="link"], [contenteditable="true"], [tabindex]:not([tabindex="-1"]) {',
    '  -webkit-app-region: no-drag;',
    '}',
  ];
  if (platform === 'darwin') {
    base.push(
      '.dcu-sb-root, .dcu-sidebar-nav-root, aside[class*="sidebar" i], nav[class*="panelList"] {',
      '  padding-top: 38px !important;',
      '}',
    );
  } else if (platform === 'win32') {
    base.push(
      'header, [role="banner"], [class*="topbar" i], [class*="titlebar" i] {',
      '  padding-right: 144px !important;',
      '  padding-right: max(144px, calc(100vw - env(titlebar-area-x, 0px) - env(titlebar-area-width, 100vw))) !important;',
      '}',
    );
  }
  return base.join('\n');
}
