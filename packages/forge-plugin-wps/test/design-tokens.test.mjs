import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  assertAccessibilityAndIme,
  assertGeometryAndElevation,
  assertHoverAndReducedMotion,
  assertLiveDswTokens,
  assertStyleLifecycleDisposal,
  assertZeroBareColors,
} from '@heluo/forge-ui/testing';

const PKG_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const clientSrc = readFileSync(join(PKG_ROOT, 'client.js'), 'utf8');
const cssMatch = /const CSS = `([\s\S]*?)`;/u.exec(clientSrc);
assert.ok(cssMatch, 'WPS CSS constant must exist');
const css = cssMatch[1];

test('forge-plugin-wps CSS uses live DSH tokens, skeleton token, 1x DPI fallback, and round shapes', () => {
  assertLiveDswTokens(css);
  assertZeroBareColors(css);
  assertGeometryAndElevation(css);
  assertHoverAndReducedMotion(css);
  assertStyleLifecycleDisposal(clientSrc);
  assertAccessibilityAndIme(clientSrc);
  assert.ok(css.includes('--dsw-alias-bg-skeleton'), 'skeleton must use --dsw-alias-bg-skeleton');
  assert.ok(css.includes('@media (max-resolution: 1.5dppx)'), '1x DPI fallback required');
});
