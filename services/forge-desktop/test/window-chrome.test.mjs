/**
 * Tests of the shell's window chrome: native overlay controls on macOS and
 * Windows, full-window content bounds, and injected drag/clearance CSS.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  chromeInjectionCss,
  contentBounds,
  OVERLAY_HEIGHT,
  titleBarOverlayOptions,
  windowChrome,
} from '../src/window-chrome.mjs';

const PKG_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

test('macOS and Windows integrate native overlay controls directly over content; other platforms keep system frame', () => {
  const mac = windowChrome({ platform: 'darwin' });
  assert.equal(mac.frameless, true);
  assert.equal(mac.barHeight, 0);
  assert.equal(mac.controls, 'traffic-lights');
  assert.equal(mac.hideSystemButtons, false);
  assert.deepEqual(mac.window, {
    titleBarStyle: 'hidden',
    trafficLightPosition: { x: 14, y: 14 },
  });

  const winLight = windowChrome({ platform: 'win32', dark: false });
  assert.equal(winLight.frameless, true);
  assert.equal(winLight.barHeight, 0);
  assert.equal(winLight.controls, 'caption');
  assert.equal(winLight.hideSystemButtons, false);
  assert.deepEqual(winLight.window, {
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#00000000', symbolColor: '#1a1a1a', height: OVERLAY_HEIGHT },
  });

  const winDark = windowChrome({ platform: 'win32', dark: true });
  assert.deepEqual(winDark.window.titleBarOverlay, {
    color: '#00000000',
    symbolColor: '#f2f2f2',
    height: OVERLAY_HEIGHT,
  });

  for (const platform of ['linux', 'freebsd', '', undefined]) {
    assert.deepEqual(windowChrome({ platform }), {
      frameless: false,
      barHeight: 0,
      controls: null,
      hideSystemButtons: false,
      window: {},
    });
  }
});

test('titleBarOverlayOptions switches symbolColor with theme while keeping transparent background', () => {
  assert.deepEqual(titleBarOverlayOptions({ dark: false }), {
    color: '#00000000',
    symbolColor: '#1a1a1a',
    height: OVERLAY_HEIGHT,
  });
  assert.deepEqual(titleBarOverlayOptions({ dark: true }), {
    color: '#00000000',
    symbolColor: '#f2f2f2',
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
  assert.match(macCss, /padding-top:\s*38px\s*!important/u);

  const winCss = chromeInjectionCss({ platform: 'win32' });
  assert.match(winCss, /-webkit-app-region:\s*drag/u);
  assert.match(winCss, /-webkit-app-region:\s*no-drag/u);
  assert.match(winCss, /\[role="banner"\]/u);
  assert.match(winCss, /padding-right:\s*144px\s*!important/u);
  assert.match(winCss, /env\(titlebar-area-width/u);
});

test('status.html includes an integrated top drag region', () => {
  const statusHtml = readFileSync(join(PKG_ROOT, 'resources', 'status.html'), 'utf8');
  assert.match(statusHtml, /-webkit-app-region:\s*drag/u);
  assert.match(statusHtml, /class="drag-region"/u);
});
