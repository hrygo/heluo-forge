import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  normalizeBuildOutput,
  rewriteWebkitBackdropFallback,
} from '../src/build.mjs';
import {
  assertAccessibilityAndIme,
  assertNoTechnicalJargon,
  assertStyleLifecycleDisposal,
} from '../src/testing.mjs';

const PKG_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

test('rewriteWebkitBackdropFallback adds literal webkit fallback once', () => {
  const once = rewriteWebkitBackdropFallback('.card {\n  backdrop-filter: blur(12px);\n}');
  assert.match(once, /-webkit-backdrop-filter:\s*blur\(12px\);/);
  assert.equal(rewriteWebkitBackdropFallback(once), once);
});

test('normalizeBuildOutput strips absolute node_modules comment paths', () => {
  const input = '// ../../node_modules/pkg/index.js\n// /abs/src/client.ts\nvar x = 1;\n';
  const out = normalizeBuildOutput(input);
  assert.ok(!out.includes('node_modules/pkg'));
  assert.ok(out.includes('// src/client.ts'));
});

test('resolveQuickOverlayLayout returns three tiers', () => {
  const patternsSrc = readFileSync(join(PKG_ROOT, 'src/patterns.tsx'), 'utf8');
  assert.ok(patternsSrc.includes("tier: 'normal'"));
  assert.ok(patternsSrc.includes("tier: 'compact'"));
  assert.ok(patternsSrc.includes("tier: 'minimal'"));
  assert.ok(patternsSrc.includes('height >= 680'));
  assert.ok(patternsSrc.includes('height >= 520'));
});

test('runtime & pattern sources pass lifecycle, accessibility, and jargon guards', () => {
  const runtimeSrc = readFileSync(join(PKG_ROOT, 'src/runtime.ts'), 'utf8');
  const patternsSrc = readFileSync(join(PKG_ROOT, 'src/patterns.tsx'), 'utf8');
  const buildSrc = readFileSync(join(PKG_ROOT, 'src/build.mjs'), 'utf8');
  assertStyleLifecycleDisposal(runtimeSrc);
  assertAccessibilityAndIme(runtimeSrc, { requireImeGuard: true });
  assertAccessibilityAndIme(patternsSrc, { requireImeGuard: true });
  assert.ok(runtimeSrc.includes('export function useAnimatedPresence'));
  assert.ok(runtimeSrc.includes('export function useFixedPopoverStyle'));
  assert.ok(runtimeSrc.includes('export function useInlineConfirm'));
  assert.ok(buildSrc.includes('forge-ui-webkit-backdrop'));
  assert.ok(buildSrc.includes('rewriteWebkitBackdropFallback(await readFile(args.path'));
  assertNoTechnicalJargon('小原邮件连接正常，已同步 12 封邮件');
});

test('code guards fail on deliberate mutations', () => {
  assert.throws(() => assertStyleLifecycleDisposal("const s = document.createElement('style'); document.head.appendChild(s);"));
  assert.throws(() => assertAccessibilityAndIme("if (window.confirm('delete?')) go();"));
  assert.throws(() => assertAccessibilityAndIme("if (event.key === 'Enter') submit();", { requireImeGuard: true }));
  assert.throws(() => assertNoTechnicalJargon('请检查 OIDC 与 Refresh Token'));
  assert.doesNotThrow(() => assertAccessibilityAndIme('opts.confirm("ok");'));
});
