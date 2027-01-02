import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  assertDualThemeWcagContrast,
  assertGeometryAndElevation,
  assertHoverAndReducedMotion,
  assertLiveDswTokens,
  assertZeroBareColors,
  parseCssAliases,
} from '../src/testing.mjs';
import { FUI_SEMANTIC_TOKENS, FUI_Z_INDEX } from '../src/tokens.mjs';

const PKG_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const tokensCss = readFileSync(join(PKG_ROOT, 'src/tokens.css'), 'utf8');
const patternsCss = readFileSync(join(PKG_ROOT, 'src/patterns.css'), 'utf8');
const combinedCss = `${tokensCss}\n${patternsCss}`;

test('forge-ui tokens.css and patterns.css pass live token, zero bare color, geometry, and motion guards', () => {
  assertLiveDswTokens(combinedCss, { privatePrefix: 'fui' });
  assertZeroBareColors(combinedCss);
  assertGeometryAndElevation(combinedCss, { banCustomScrollbar: true, maxFontWeight: 500 });
  assertHoverAndReducedMotion(combinedCss, { requireHoverMedia: true });
  assert.equal(FUI_Z_INDEX.drawer, 500);
  assert.equal(FUI_Z_INDEX.modal, 1000);
  assert.equal(FUI_Z_INDEX.toast, 1100);
  assert.equal(FUI_Z_INDEX.lightbox, 1200);
  for (const token of [
    '--fui-dur-instant',
    '--fui-dur-fast',
    '--fui-dur-base',
    '--fui-dur-sheet',
    '--fui-dur-skeleton',
    '--fui-dur-spin',
    '--fui-dur-delay-loader',
    '--fui-surface-glass',
    '--fui-elevated-rim',
    '--fui-bevel-control',
    '--fui-bevel-primary',
    '--fui-bevel-card',
    '--fui-bevel-kbd',
    '--fui-inset-well',
    '--fui-ease-enter',
    '--fui-ease-exit',
    '--fui-ease-state',
    '--fui-font-display',
    '--fui-focus-ring-width',
    '--fui-focus-ring-color',
  ]) {
    assert.ok(tokensCss.includes(`${token}:`), `missing semantic token ${token}`);
  }
  assert.ok(tokensCss.includes('interpolate-size: allow-keywords;'));
  assert.ok(patternsCss.includes('overscroll-behavior: contain;'));
  // Dual-theme optical rim: Light base uses white primary-foreground, Dark override uses light label-primary.
  const darkIdx = tokensCss.indexOf('body[data-ds-dark-theme]');
  assert.ok(darkIdx > 0, 'tokens.css must define body[data-ds-dark-theme] override for glass/rim/bevel tokens');
  const lightSection = tokensCss.slice(0, darkIdx);
  const darkSection = tokensCss.slice(darkIdx);
  assert.match(lightSection, /--fui-elevated-rim:\s*inset 0 1px 0 color-mix\(in srgb, var\(--dsw-alias-label-primary-foreground\)/u);
  assert.match(darkSection, /--fui-elevated-rim:\s*inset 0 1px 0 color-mix\(in srgb, var\(--dsw-alias-label-primary\)/u);
  assert.ok(patternsCss.includes('backdrop-filter: blur(20px) saturate(145%);'), 'leaf floating surfaces must enable frosted glass');
});

test('FUI_SEMANTIC_TOKENS matches base tokens.css declarations 1:1 and parseCssAliases isolates @media overrides', () => {
  const baseAliases = parseCssAliases(tokensCss);
  const declaredFui = new Set([...baseAliases.keys()].filter((k) => k.startsWith('--fui-')));
  assert.deepEqual([...declaredFui].sort(), [...FUI_SEMANTIC_TOKENS].sort());
  // Base --fui-border is border-l3; @media (max-resolution: 1.5dppx) overrides it to border-l2.
  assert.equal(baseAliases.get('--fui-border'), 'var(--dsw-alias-border-l3)');
  const withMedia = parseCssAliases(tokensCss, undefined, { includeMediaOverrides: true });
  assert.equal(withMedia.get('--fui-border'), 'var(--dsw-alias-border-l2)');
});

test('forge-ui tokens clear WCAG 2.1 AA contrast and light-mode surface separation in both palettes', () => {
  const checks = [
    { type: 'separation', name: 'recessed vs base', a: 'var(--fui-surface-base)', b: 'var(--fui-surface-recessed)', minDelta: 4 },
    { type: 'separation', name: 'subtle vs base', a: 'var(--fui-surface-base)', b: 'var(--fui-surface-subtle)', minDelta: 6 },
    { type: 'separation', name: 'card vs base', a: 'var(--fui-surface-base)', b: 'var(--fui-surface-card)', minDelta: 4 },
    { type: 'separation', name: 'skeleton vs base', a: 'var(--fui-surface-base)', b: 'var(--fui-surface-skeleton)', minDelta: 12 },
    { name: 'primary on base', fg: 'var(--fui-ink-primary)', bg: 'var(--fui-surface-base)' },
    { name: 'primary on card', fg: 'var(--fui-ink-primary)', bg: 'var(--fui-surface-card)' },
    { name: 'primary on elevated', fg: 'var(--fui-ink-primary)', bg: 'var(--fui-surface-elevated)' },
    { name: 'secondary on recessed', fg: 'var(--fui-ink-secondary)', bg: 'var(--fui-surface-recessed)' },
    { name: 'secondary on card', fg: 'var(--fui-ink-secondary)', bg: 'var(--fui-surface-card)' },
    { name: 'tertiary on subtle', fg: 'var(--fui-ink-tertiary)', bg: 'var(--fui-surface-subtle)' },
    { name: 'primary button', fg: 'var(--fui-ink-on-primary)', bg: 'var(--dsw-alias-button-primary-fill)' },
    { name: 'accent pill', fg: 'var(--fui-ink-accent)', bg: 'var(--fui-tint-accent)', surface: 'var(--fui-surface-base)' },
    { name: 'success pill', fg: 'var(--fui-ink-success)', bg: 'var(--fui-tint-success)', surface: 'var(--fui-surface-base)' },
    { name: 'warn pill', fg: 'var(--fui-ink-warn)', bg: 'var(--fui-tint-warn)', surface: 'var(--fui-surface-base)' },
    { name: 'danger pill', fg: 'var(--fui-ink-danger)', bg: 'var(--fui-tint-danger)', surface: 'var(--fui-surface-base)' },
    { name: 'idle pill', fg: 'var(--fui-ink-idle)', bg: 'var(--fui-tint-idle)', surface: 'var(--fui-surface-base)' },
    ...Array.from({ length: 6 }, (_, i) => ({
      name: `avatar-${i}`,
      fg: `var(--fui-avatar-${i}-fg)`,
      bg: `var(--fui-avatar-${i}-bg)`,
      surface: 'var(--fui-surface-base)',
    })),
  ];
  const results = assertDualThemeWcagContrast(tokensCss, checks);
  assert.equal(results.length, checks.length * 2);
});

test('CSS guards fail on deliberate mutations (P9)', () => {
  assert.throws(() => assertLiveDswTokens('.x{color:var(--dsw-text-primary)}'));
  assert.throws(() => assertLiveDswTokens('.x{color:var(--dsw-alias-brand-primary)}'));
  assert.throws(() => assertLiveDswTokens('.x{color:var(--dsw-static-white)}'));
  assert.throws(() => assertLiveDswTokens('.x{color:var(--my-missing)}', { privatePrefix: 'my' }));
  assert.throws(() => assertZeroBareColors('.x{color:#ff0000}'));
  assert.throws(() => assertZeroBareColors('.x{color:rgba(0,0,0,0.5)}'));
  assert.throws(() => assertGeometryAndElevation('.x{border-radius:50%}'));
  assert.throws(() => assertGeometryAndElevation('.x{border:1px solid var(--dsw-alias-border-l2);box-shadow:var(--dsw-elevation-panel)}'));
  assert.throws(() => assertGeometryAndElevation('.x{height:100dvh}'));
  assert.throws(() => assertGeometryAndElevation('.x{font-size:var(--dsw-font-xs-13)}'));
  assert.throws(() => assertGeometryAndElevation('.x::-webkit-scrollbar{width:6px}', { banCustomScrollbar: true }));
  assert.throws(() => assertGeometryAndElevation('.x{font-weight:700}', { maxFontWeight: 500 }));
  assert.throws(() => assertHoverAndReducedMotion('.x:hover{opacity:.8}', { requireReducedMotion: false, requireHoverMedia: true }));
  assert.throws(() => assertHoverAndReducedMotion('.x{color:inherit}'));
  assert.throws(() => assertHoverAndReducedMotion('@media (prefers-reduced-motion: reduce) { * { animation: none; } }'));
  assert.throws(() =>
    assertDualThemeWcagContrast(
      tokensCss,
      [{ name: 'bad warn', fg: 'var(--dsw-alias-state-warn-primary)', bg: 'var(--dsw-alias-bg-layer-1)' }],
    ),
  );
});

test('the page shell is styled where it carries the scope itself, which is how PluginPageShell renders it', () => {
  const patternsSrc = readFileSync(join(PKG_ROOT, 'src/patterns.tsx'), 'utf8');
  assert.ok(patternsSrc.includes("['fui-shell', props.className].filter(Boolean).join(' '), 'data-fui-scope': ''"), 'the shell root is where PluginPageShell puts the scope');
  assert.match(
    patternsCss,
    /\.fui-scope\.fui-shell,\s*\[data-fui-scope\]\.fui-shell,\s*\.fui-scope \.fui-shell,\s*\[data-fui-scope\] \.fui-shell\s*\{[^}]*container-type: inline-size;/u,
    'the shell rule must match the element that is the scope itself, and what sits under one',
  );
});
