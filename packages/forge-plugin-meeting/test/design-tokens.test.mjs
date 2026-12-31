import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  assertAccessibilityAndIme,
  assertDualThemeWcagContrast,
  assertGeometryAndElevation,
  assertHoverAndReducedMotion,
  assertLiveDswTokens,
  assertNoTechnicalJargon,
  assertStyleLifecycleDisposal,
  assertZeroBareColors,
} from '@heluo/forge-ui/testing';
import { en, zh } from '../src/client/locales.ts';

// The eight guards of the UI framework (CORP-DSH-DESIGN-043) over the plugin's
// stylesheet and the interface sources, the way the other plugins with an
// interface run them.
const read = (...parts) => readFileSync(fileURLToPath(new URL(`../${parts.join('/')}`, import.meta.url)), 'utf8');
const ownCss = read('src', 'client', 'styles.css');
// The framework's two sheets travel with the plugin's in one `<style>`: they are checked together as well.
const frameworkCss = ['tokens.css', 'patterns.css'].map((name) => readFileSync(fileURLToPath(import.meta.resolve(`@heluo/forge-ui/${name}`)), 'utf8')).join('\n');
const css = `${frameworkCss}\n${ownCss}`;
const sources = ['index.ts', 'views.ts', 'composer.ts'].map((name) => read('src', 'client', name));
const withoutComments = (source) => source.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/\/\/.*$/gmu, '');

test('the stylesheet uses live Host tokens through the framework layer, and no colour of its own', () => {
  const referenced = assertLiveDswTokens(css);
  for (const token of ['--dsw-alias-state-business-primary', '--dsw-alias-state-error-primary', '--dsw-alias-button-primary-fill', '--dsw-focus-ring-width']) {
    assert.ok(referenced.has(token), `the stylesheet reads ${token}`);
  }
  assertZeroBareColors(css);
  for (const forbidden of [/url\(/u, /@import/u, /!important/u, /expression\(/u, /font-family:/u]) {
    assert.doesNotMatch(ownCss, forbidden, `the plugin's own rules carry nothing of: ${forbidden}`);
  }
  // Every rule is the plugin's own, under its one prefix, and every font comes from the framework's ladder as a `font` shorthand.
  const selectors = [...ownCss.replace(/\/\*[\s\S]*?\*\//gu, '').matchAll(/(?:^|[{}])([^{}@]+)\{/gu)]
    .flatMap(([, list]) => list.replace(/:is\([^)]*\)/gu, ':is()').trim().split(','))
    .map((selector) => selector.trim())
    .filter(Boolean);
  assert.ok(selectors.length > 40, `expected the plugin's rules, found ${selectors.length} selectors`);
  for (const selector of selectors) assert.match(selector, /^\.fmeet-[a-z-]+/u, selector);
  assert.doesNotMatch(ownCss, /(?:^|[;{])\s*(?:font-size|line-height|font-weight)\s*:/u, 'type is set with the `font` shorthand only');
  assert.doesNotMatch(ownCss, /font-weight:\s*[6-9]00/u, 'functional text is never heavier than 500');
  assert.equal(/::-webkit-scrollbar/u.test(ownCss), false, 'self-drawn scrollbars are forbidden');
});

test('geometry, elevation, hover and reduced motion hold', () => {
  for (const sheet of [ownCss, frameworkCss]) assertGeometryAndElevation(sheet);
  assertHoverAndReducedMotion(ownCss, { requireHoverMedia: true, requireReducedMotion: true });
  assertHoverAndReducedMotion(frameworkCss, { requireHoverMedia: true });
  // Fullscreen stage fill and the bar over the input both take their layers from the framework's scale.
  assert.deepEqual([...ownCss.matchAll(/z-index\s*:\s*([^;]+);/gu)].map(([, value]) => value.trim()), ['var(--fui-z-modal, 900)', 'var(--fui-z-drawer, 500)']);
});

test('what is read on what clears WCAG AA in the light and the dark palette', () => {
  const checks = [];
  for (const ink of ['--fui-ink-primary', '--fui-ink-secondary']) {
    for (const surface of ['--fui-surface-base', '--fui-surface-elevated', '--fui-surface-recessed', '--fui-surface-subtle']) {
      checks.push({ name: `${ink} on ${surface}`, fg: `var(${ink})`, bg: `var(${surface})` });
    }
  }
  for (const [tone, ink] of [['accent', '--fui-ink-accent'], ['success', '--fui-ink-success'], ['warn', '--fui-ink-warn'], ['danger', '--fui-ink-danger']]) {
    checks.push({ name: `${tone} on its tint`, fg: `var(${ink})`, bg: `var(--fui-tint-${tone})`, surface: 'var(--fui-surface-base)' });
  }
  checks.push({ name: 'primary button', fg: 'var(--fui-ink-on-primary)', bg: 'var(--dsw-alias-button-primary-fill)' });
  checks.push({
    name: 'caption over the picture',
    fg: 'var(--fui-ink-primary)',
    bg: 'color-mix(in srgb, var(--fui-surface-base) 88%, transparent)',
    surface: 'var(--fui-surface-recessed)',
  });
  const results = assertDualThemeWcagContrast(css, checks);
  assert.equal(results.length, checks.length * 2);
});

test('each place the plugin fills takes care of styles, keyboard and input methods, and says no word of the inside', () => {
  for (const source of sources) {
    assertStyleLifecycleDisposal(source);
    assertAccessibilityAndIme(source, { requireImeGuard: true });
    assertNoTechnicalJargon(withoutComments(source), { terms: ['OIDC', 'Refresh Token', 'JWKS', 'SQLite', 'SIGTERM', 'PKCE', 'SFU', 'mediasoup', 'WebRTC', 'getDisplayMedia', 'socket.io'] });
  }
  for (const text of [...Object.values(zh), ...Object.values(en)]) {
    assertNoTechnicalJargon(text, { terms: ['OIDC', 'Refresh Token', 'JWKS', 'SFU', 'mediasoup', 'WebRTC', 'getDisplayMedia', 'socket.io'] });
  }
});

test('P9 mutation proof: each guard refuses what it is there to refuse', () => {
  assert.throws(() => assertLiveDswTokens(`${ownCss}\n.fmeet-x{color:var(--dsw-text-primary)}`), /unknown or non-live/u);
  assert.throws(() => assertZeroBareColors(`${ownCss}\n.fmeet-x{color:#fff}`), /bare color/u);
  assert.throws(() => assertGeometryAndElevation('.fmeet-x{border-radius:50%}'), /corner-shape/u);
  assert.throws(() => assertGeometryAndElevation('.fmeet-x{border:0.5px solid var(--fui-border);box-shadow:var(--fui-elevation-panel)}'), /double border/u);
  assert.throws(() => assertGeometryAndElevation('.fmeet-x{height:100vh}'), /viewport unit/u);
  assert.throws(() => assertHoverAndReducedMotion('.fmeet-x:hover{opacity:.8}', { requireReducedMotion: false, requireHoverMedia: true }), /unwrapped :hover/u);
  assert.throws(() => assertAccessibilityAndIme("const x = () => { if (event.key === 'Enter') send(); };", { requireImeGuard: true }), /IME/u);
  assert.throws(() => assertNoTechnicalJargon('连接 mediasoup 失败', { terms: ['mediasoup'] }), /jargon/u);
});
