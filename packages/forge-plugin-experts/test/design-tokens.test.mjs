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
const start = clientSrc.indexOf('const FORGE_EXPERTS_CSS = `');
const end = clientSrc.indexOf('`;\n', start);
assert.ok(start >= 0 && end > start, 'FORGE_EXPERTS_CSS must exist');
const css = clientSrc.slice(start + 'const FORGE_EXPERTS_CSS = `'.length, end);

test('forge-plugin-experts CSS uses live DSH tokens, zero bare colors, round shapes, and proper lifecycle', () => {
  assertLiveDswTokens(css);
  assertZeroBareColors(css);
  assertGeometryAndElevation(css);
  assertHoverAndReducedMotion(css);
  assertStyleLifecycleDisposal(clientSrc);
  assertAccessibilityAndIme(clientSrc);
  assert.ok(css.includes('@media (max-resolution: 1.5dppx)'), '1x DPI fallback required');
});
