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

import {
  chromeInjectionCss,
  contentBounds,
  DARK_BACKGROUND,
  DARK_SYMBOL_COLOR,
  LIGHT_BACKGROUND,
  LIGHT_SYMBOL_COLOR,
  MIN_WINDOW_HEIGHT,
  MIN_WINDOW_WIDTH,
  OVERLAY_HEIGHT,
  themeBackgroundColor,
  titleBarOverlayOptions,
  windowChrome,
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

test('chromeInjectionCss sets drag region on headers, no-drag on interactive controls, and platform clearance', () => {
  const macCss = chromeInjectionCss({ platform: 'darwin' });
  assert.match(macCss, /-webkit-app-region:\s*drag/u);
  assert.match(macCss, /-webkit-app-region:\s*no-drag/u);
  assert.match(macCss, /\[data-slot="sidebar"\]\s*>\s*:first-child\s*\{\s*padding-top:\s*38px\s*!important/u);
  assert.match(macCss, /\[data-slot="sidebar"\]\s+\[data-window-drag\]\s*\{\s*-webkit-app-region:\s*drag/u);

  const winCss = chromeInjectionCss({ platform: 'win32' });
  assert.match(winCss, /-webkit-app-region:\s*drag/u);
  assert.match(winCss, /-webkit-app-region:\s*no-drag/u);
  assert.match(winCss, /\[role="banner"\]/u);
  assert.match(winCss, /padding-right:\s*144px\s*!important/u);
  assert.match(winCss, /env\(titlebar-area-width/u);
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
