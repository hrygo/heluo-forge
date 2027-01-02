/**
 * Tests of the shell's window chrome: native overlay controls on macOS and
 * Windows, theme-matched backgroundColor & minimum dimensions on all platforms,
 * full-window content bounds, and injected drag/clearance CSS.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import {
  chromeInjectionCss,
  chromeInjectionScript,
  contentBounds,
  DARK_BACKGROUND,
  DARK_SYMBOL_COLOR,
  LIGHT_BACKGROUND,
  LIGHT_SYMBOL_COLOR,
  MIN_WINDOW_HEIGHT,
  MIN_WINDOW_WIDTH,
  OVERLAY_HEIGHT,
  SIDEBAR_CLEARANCE,
  themeBackgroundColor,
  titleBarOverlayOptions,
  TOP_EDGE_HEIGHT,
  windowChrome,
  workspaceDesktopBridgeScript,
} from '../src/window-chrome.mjs';

const PKG_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

test('macOS and Windows integrate native overlay controls directly over content; all platforms receive theme background and minimum size', () => {
  const mac = windowChrome({ platform: 'darwin' });
  assert.equal(mac.frameless, true);
  assert.equal(mac.barHeight, 0);
  assert.equal(mac.controls, 'traffic-lights');
  assert.equal(mac.hideSystemButtons, false);
  assert.deepEqual(mac.window, {
    backgroundColor: LIGHT_BACKGROUND,
    minWidth: MIN_WINDOW_WIDTH,
    minHeight: MIN_WINDOW_HEIGHT,
    titleBarStyle: 'hidden',
    trafficLightPosition: { x: 14, y: 14 },
  });

  const macDark = windowChrome({ platform: 'darwin', dark: true });
  assert.equal(macDark.window.backgroundColor, DARK_BACKGROUND);

  const winLight = windowChrome({ platform: 'win32', dark: false });
  assert.equal(winLight.frameless, true);
  // No title bar of the shell's own: the content is the whole window, and the caption buttons float over it.
  assert.equal(winLight.barHeight, 0);
  assert.equal(winLight.controls, 'caption');
  assert.equal(winLight.hideSystemButtons, false);
  assert.deepEqual(winLight.window, {
    backgroundColor: LIGHT_BACKGROUND,
    minWidth: MIN_WINDOW_WIDTH,
    minHeight: MIN_WINDOW_HEIGHT,
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#00000000', symbolColor: LIGHT_SYMBOL_COLOR, height: OVERLAY_HEIGHT },
  });

  const winDark = windowChrome({ platform: 'win32', dark: true });
  assert.equal(winDark.window.backgroundColor, DARK_BACKGROUND);
  assert.deepEqual(winDark.window.titleBarOverlay, {
    color: '#00000000',
    symbolColor: DARK_SYMBOL_COLOR,
    height: OVERLAY_HEIGHT,
  });

  for (const platform of ['linux', 'freebsd', '', undefined]) {
    assert.deepEqual(windowChrome({ platform }), {
      frameless: false,
      barHeight: 0,
      controls: null,
      hideSystemButtons: false,
      window: {
        backgroundColor: LIGHT_BACKGROUND,
        minWidth: MIN_WINDOW_WIDTH,
        minHeight: MIN_WINDOW_HEIGHT,
      },
    });
    assert.equal(windowChrome({ platform, dark: true }).window.backgroundColor, DARK_BACKGROUND);
  }
});

test('themeBackgroundColor and titleBarOverlayOptions switch with theme using Heluo precision palette', () => {
  assert.equal(themeBackgroundColor({ dark: false }), '#F4F8FC');
  assert.equal(themeBackgroundColor({ dark: true }), '#090E1A');
  assert.deepEqual(titleBarOverlayOptions({ dark: false }), {
    color: '#00000000',
    symbolColor: '#0E2A52',
    height: OVERLAY_HEIGHT,
  });
  assert.deepEqual(titleBarOverlayOptions({ dark: true }), {
    color: '#00000000',
    symbolColor: '#F1F5F9',
    height: OVERLAY_HEIGHT,
  });
});

test('content fills the entire window when barHeight is 0, and respects barHeight/fullscreen if provided', () => {
  assert.deepEqual(contentBounds({ width: 1280, height: 800 }), { x: 0, y: 0, width: 1280, height: 800 });
  assert.deepEqual(contentBounds({ width: 1280, height: 800, barHeight: 0 }), { x: 0, y: 0, width: 1280, height: 800 });
  assert.deepEqual(contentBounds({ width: 1280, height: 800, barHeight: 28, fullscreen: true }), { x: 0, y: 0, width: 1280, height: 800 });
});

test('chromeInjectionCss sets drag region on macOS headers and clears the traffic lights', () => {
  const macCss = chromeInjectionCss({ platform: 'darwin' });
  assert.match(macCss, /-webkit-app-region:\s*drag/u);
  assert.match(macCss, /-webkit-app-region:\s*no-drag/u);
  assert.match(macCss, /\[data-slot="sidebar"\]\s*>\s*:first-child\s*\{\s*padding-top:\s*38px\s*!important/u);
  assert.match(macCss, /\[data-slot="sidebar"\]\s+\[data-window-drag\]\s*\{\s*-webkit-app-region:\s*drag/u);
  // The traffic lights are top-left: nothing is kept clear on the right for them.
  assert.doesNotMatch(macCss, /padding-right/u);
});

/** The CSS as the browser reads it: one space between tokens, one rule after another. */
const flatCss = (css) => css.replace(/\s+/gu, ' ').trim();

test('on macOS the top edge and the sidebar\'s traffic-light clearance drag on every page, and only there', () => {
  const { trafficLightPosition } = windowChrome({ platform: 'darwin' }).window;
  const macCss = flatCss(chromeInjectionCss({ platform: 'darwin' }));
  const has = (rule) => assert.ok(macCss.includes(rule), `not in the CSS: ${rule}`);
  // The whole width, the strip's height, and never a target of the page's own hit testing.
  has(`html::before { content: ""; position: fixed; inset: 0 0 auto 0; height: ${TOP_EDGE_HEIGHT}px; -webkit-app-region: drag; pointer-events: none; }`);
  // The strip ends above the traffic lights: where the page has no sidebar it still clears them alone.
  assert.ok(TOP_EDGE_HEIGHT <= trafficLightPosition.y, `${TOP_EDGE_HEIGHT} <= ${trafficLightPosition.y}`);
  // The sidebar's first child is what the clearance is measured on: as tall as the room left above it, as wide as it is.
  has(`[data-slot="sidebar"] > :first-child { padding-top: ${SIDEBAR_CLEARANCE}px !important; anchor-name: --heluo-sidebar; }`);
  has(`body::before { content: ""; position: fixed; top: 0; left: 0; width: anchor-size(--heluo-sidebar width); height: ${SIDEBAR_CLEARANCE}px; -webkit-app-region: drag; pointer-events: none; }`);
  // The room clears the traffic lights: 12 points wide, from where the window puts them.
  assert.ok(SIDEBAR_CLEARANCE >= trafficLightPosition.y + 12, `${SIDEBAR_CLEARANCE} >= ${trafficLightPosition.y + 12}`);
  // Windows leaves the top edge to the page's own caption strip; a system frame needs neither.
  for (const platform of ['win32', 'linux', 'freebsd', '', undefined]) {
    const css = flatCss(chromeInjectionCss({ platform }));
    assert.doesNotMatch(css, /anchor-name|anchor-size/u, String(platform));
    assert.doesNotMatch(css, /html::before|body::before/u, String(platform));
  }
});

test('on Windows injected CSS keeps interactive controls no-drag and draws a high-contrast top 1px border when windowed', () => {
  const winCss = chromeInjectionCss({ platform: 'win32' });
  assert.match(winCss, /-webkit-app-region:\s*no-drag/u);
  assert.doesNotMatch(winCss, /-webkit-app-region:\s*drag/u);
  assert.doesNotMatch(winCss, /padding-right/u);
  assert.doesNotMatch(winCss, /padding-top:\s*38px/u);
  assert.match(winCss, /html\[data-windows-titlebar\]:not\(\[data-fullscreen\]\):not\(\[data-maximized\]\)::before/u);
  assert.match(winCss, /data-window-focused="false"/u);
  assert.match(winCss, /prefers-color-scheme:\s*dark/u);
  assert.match(winCss, /not\(\[data-ds-theme-source="light"\]\)/u);
  assert.match(winCss, /not\(\[data-theme="light"\]\)/u);
  assert.match(winCss, /html\[data-windows-titlebar\]\[data-ds-dark-theme\]:not\(\[data-fullscreen\]\):not\(\[data-maximized\]\)::before/u);
  assert.match(winCss, /html\[data-windows-titlebar\]\[data-ds-theme-source="dark"\]:not\(\[data-fullscreen\]\):not\(\[data-maximized\]\)::before/u);
  assert.match(winCss, /forced-colors:\s*active/u);
});

test('chromeInjectionScript emits __heluo_theme__:system when returning to system theme before media matches flips', () => {
  const script = chromeInjectionScript({ platform: 'win32' });
  const attrs = new Map();
  let observerCallback = null;
  const debugLogs = [];
  const root = {
    dataset: {},
    style: { setProperty() {} },
    toggleAttribute() {},
    hasAttribute: (name) => attrs.has(name),
    getAttribute: (name) => attrs.get(name) ?? null,
    classList: { contains: () => false },
  };
  const context = {
    window: {
      matchMedia: () => ({ matches: false, addEventListener() {} }),
    },
    document: { documentElement: root, body: null },
    getComputedStyle: () => ({ colorScheme: '', backgroundColor: 'rgba(0, 0, 0, 0)' }),
    MutationObserver: class {
      constructor(cb) { observerCallback = cb; }
      observe() {}
    },
    console: { debug: (msg) => debugLogs.push(msg) },
  };

  vm.runInNewContext(script, context);
  attrs.set('data-ds-theme-source', 'light');
  observerCallback();
  attrs.delete('data-ds-theme-source');
  observerCallback();
  assert.deepEqual(debugLogs, ['__heluo_theme__:light', '__heluo_theme__:system']);
});

test('chromeInjectionScript detects data-ds-theme-source="dark", colorScheme/background luminance, and OS matchMedia changes', () => {
  const script = chromeInjectionScript({ platform: 'win32' });
  const attrs = new Map();
  let observerCallback = null;
  let mediaMatches = false;
  let mediaChangeHandler = null;
  const debugLogs = [];
  const root = {
    dataset: {},
    style: { setProperty() {} },
    toggleAttribute() {},
    hasAttribute: (name) => attrs.has(name),
    getAttribute: (name) => attrs.get(name) ?? null,
    classList: { contains: () => false },
  };
  const context = {
    window: {
      matchMedia: () => ({
        get matches() { return mediaMatches; },
        addEventListener: (event, handler) => { if (event === 'change') mediaChangeHandler = handler; },
      }),
    },
    document: { documentElement: root, body: null },
    getComputedStyle: () => ({ colorScheme: '', backgroundColor: 'rgba(0, 0, 0, 0)' }),
    MutationObserver: class {
      constructor(cb) { observerCallback = cb; }
      observe() {}
    },
    console: { debug: (msg) => debugLogs.push(msg) },
  };

  vm.runInNewContext(script, context);
  assert.deepEqual(debugLogs, ['__heluo_theme__:light']);

  attrs.set('data-ds-theme-source', 'dark');
  observerCallback();
  assert.deepEqual(debugLogs, ['__heluo_theme__:light', '__heluo_theme__:dark']);

  attrs.set('data-ds-theme-source', 'light');
  observerCallback();
  assert.deepEqual(debugLogs, ['__heluo_theme__:light', '__heluo_theme__:dark', '__heluo_theme__:light']);

  attrs.delete('data-ds-theme-source');
  mediaMatches = true;
  mediaChangeHandler();
  assert.deepEqual(debugLogs, [
    '__heluo_theme__:light',
    '__heluo_theme__:dark',
    '__heluo_theme__:light',
    '__heluo_theme__:dark',
  ]);
});

test('chromeInjectionScript enables DSH Windows titlebar layout, fullscreen, maximized and focus state only on win32', () => {
  const winNormal = chromeInjectionScript({ platform: 'win32', fullscreen: false });
  assert.match(winNormal, /dataset\.windowsTitlebar\s*=\s*''/u);
  assert.match(winNormal, new RegExp(`--dsh-windows-titlebar-height',\\s*'${OVERLAY_HEIGHT}px'`, 'u'));
  assert.match(winNormal, /toggleAttribute\('data-fullscreen',\s*false\)/u);
  assert.match(winNormal, /toggleAttribute\('data-maximized',\s*false\)/u);
  assert.match(winNormal, /dataset\.windowFocused\s*=\s*'true'/u);
  assert.match(winNormal, /data-ds-dark-theme/u);
  assert.match(winNormal, /data-ds-theme-source/u);
  assert.match(winNormal, /__heluo_theme__:dark/u);
  assert.match(winNormal, /__heluo_theme__:light/u);
  assert.match(winNormal, /MutationObserver/u);

  const winState = chromeInjectionScript({ platform: 'win32', fullscreen: true, maximized: true, focused: false });
  assert.match(winState, /toggleAttribute\('data-fullscreen',\s*true\)/u);
  assert.match(winState, /toggleAttribute\('data-maximized',\s*true\)/u);
  assert.match(winState, /dataset\.windowFocused\s*=\s*'false'/u);

  for (const platform of ['darwin', 'linux', 'freebsd', '', undefined]) {
    assert.equal(chromeInjectionScript({ platform }), null);
  }
});

test('a platform that keeps its system frame is given the drag rules and no clearance', () => {
  for (const platform of ['linux', 'freebsd', undefined]) {
    const css = chromeInjectionCss({ platform });
    assert.match(css, /-webkit-app-region:\s*drag/u);
    assert.doesNotMatch(css, /padding-right|padding-top/u);
  }
});

test('the workspace restart bridge stays frozen and requests a fresh navigation on every retry', () => {
  let hash = '#before';
  let requests = 0;
  const replaced = [];
  const window = {
    history: {
      replaceState(_state, _title, url) {
        replaced.push(url);
        if (url.startsWith('#')) hash = url;
      },
    },
    location: {
      get hash() { return hash; },
      set hash(value) {
        if (hash === value) return;
        hash = value;
        requests += 1;
      },
    },
  };
  const script = workspaceDesktopBridgeScript();
  vm.runInNewContext(script, { window });
  vm.runInNewContext(script, { window });
  assert.equal(Object.isFrozen(window.heluoDesktop), true);
  window.heluoDesktop.restartWorkspace();
  window.heluoDesktop.restartWorkspace();
  assert.deepEqual(replaced, ['#heluo-restart-idle', '#heluo-restart-idle']);
  assert.equal(hash, '#heluo-restart-host');
  assert.equal(requests, 2, 'an already-requested hash must be reset before the next retry');
  assert.equal(Reflect.set(window, 'heluoDesktop', null), false, 'the guarded bridge cannot be overwritten');
  assert.equal(typeof window.heluoDesktop.restartWorkspace, 'function');
});

test('status.html includes an integrated top drag region, shimmer progressbar, and in-page self-heal controls', () => {
  const statusHtml = readFileSync(join(PKG_ROOT, 'resources', 'status.html'), 'utf8');
  assert.match(statusHtml, /-webkit-app-region:\s*drag/u);
  assert.match(statusHtml, /class="drag-region"/u);
  assert.match(statusHtml, /role="progressbar"/u);
  assert.match(statusHtml, /id="retry-btn"/u);
  assert.match(statusHtml, /id="diagnose-btn"/u);
  assert.match(statusHtml, /id="copy-diag-btn"/u);
  assert.match(statusHtml, /<details id="more"(?=[\s>])(?![^>]*\bopen\b)/u);
  assert.match(statusHtml, /window\.__heluoSetStep/u);
  assert.match(statusHtml, /window\.__heluoSetDiagnosis/u);
  assert.match(statusHtml, /^\s*\[hidden\]\s*\{\s*display:\s*none\s*!important/mu);
});

test('chromeInjectionCss prevents broad topbar drag rule from overriding interactive button descendants', () => {
  const macCss = flatCss(chromeInjectionCss({ platform: 'darwin' }));
  assert.ok(
    macCss.includes(':where(header, [class*="topbar" i], [class*="titlebar" i], .dcu-sb-root > :first-child, .dcu-sidebar-nav-root > :first-child) { -webkit-app-region: drag; }'),
    'broad drag selectors must be wrapped in :where() so they never outrank no-drag rules',
  );
  for (const platform of ['darwin', 'win32']) {
    const css = flatCss(chromeInjectionCss({ platform }));
    for (const selector of ['button *', 'a *', '[role="button"] *', '[role="menuitem"] *', '[role="tab"] *', '[role="link"] *']) {
      assert.ok(css.includes(selector), `${platform} no-drag rule must include ${selector}`);
    }
  }
});
