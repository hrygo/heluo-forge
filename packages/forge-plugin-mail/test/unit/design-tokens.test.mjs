import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const PKG_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const CSS_DIR = join(PKG_ROOT, 'src/ui/styles');

// Live host token names verified against the locked DSH theme token sheets
// (base.css / design-platform.css / gradient-shadow-text.css / focus.css).
// Deliberately excludes aliases such as --dsw-bg-base / --dsw-text-primary.
const LIVE_DSW_TOKENS = new Set([
  '--dsw-alias-bg-base',
  '--dsw-alias-bg-layer-1',
  '--dsw-alias-bg-layer-2',
  '--dsw-alias-bg-overlay',
  '--dsw-alias-border-l3',
  '--dsw-alias-border-l4',
  '--dsw-alias-settings-card-fill',
  '--dsw-alias-settings-card-stroke',
  '--dsw-alias-label-primary',
  '--dsw-alias-label-secondary',
  '--dsw-alias-label-tertiary',
  '--dsw-alias-label-primary-foreground',
  '--dsw-alias-state-business-primary',
  '--dsw-alias-state-warn-primary',
  '--dsw-alias-state-error-primary',
  '--dsw-alias-state-success-primary',
  '--dsw-alias-state-idle-primary',
  '--dsw-alias-button-primary-fill',
  '--dsw-alias-button-primary-hover',
  '--dsw-alias-button-floating-hover',
  '--dsw-focus-ring-width',
  '--dsw-radius-xs',
  '--dsw-radius-sm',
  '--dsw-radius-md',
  '--dsw-radius-lg',
  '--dsw-radius-xl',
  '--dsw-font-s-14',
  '--dsw-font-s-strong-14',
  '--dsw-font-m-18',
  '--ds-ease-in-out',
  '--ds-font-family-code',
]);

function cssText() {
  return readdirSync(CSS_DIR)
    .filter((name) => name.endsWith('.css'))
    .map((name) => readFileSync(join(CSS_DIR, name), 'utf8'))
    .join('\n');
}

test('mail CSS references only live DSH tokens and defines every private alias it uses', () => {
  const css = cssText();
  const referenced = new Set([...css.matchAll(/var\(\s*(--(?:dsw|ds)-[a-z0-9-]+)/gu)].map((m) => m[1]));
  assert.ok(referenced.size > 0);
  assert.deepEqual([...referenced].filter((token) => !LIVE_DSW_TOKENS.has(token)).sort(), []);

  for (const required of [
    '--dsw-alias-settings-card-fill',
    '--dsw-alias-settings-card-stroke',
    '--dsw-alias-bg-layer-1',
    '--dsw-alias-bg-layer-2',
    '--dsw-alias-border-l3',
    '--dsw-alias-border-l4',
    '--dsw-alias-label-primary',
    '--dsw-alias-button-primary-fill',
    '--dsw-alias-state-business-primary',
    '--dsw-radius-lg',
    '--dsw-font-s-14',
  ]) {
    assert.ok(referenced.has(required), `missing live token ${required}`);
  }

  for (const legacy of ['--dsw-bg-base', '--dsw-text-primary', '--dsw-accent-primary', '--dsw-status-warn-bg']) {
    assert.equal(css.includes(legacy), false, `invented legacy token ${legacy} returned`);
  }

  const definedAliases = new Set([...css.matchAll(/(--fmail-[a-z0-9-]+)\s*:/gu)].map((m) => m[1]));
  const usedAliases = new Set([...css.matchAll(/var\(\s*(--fmail-[a-z0-9-]+)/gu)].map((m) => m[1]));
  assert.deepEqual([...usedAliases].filter((token) => !definedAliases.has(token)), []);
  assert.ok(css.includes('@media (max-resolution: 1.5dppx)'), '1x border fallback is required');
  assert.ok(css.includes('color-mix(in srgb'), 'translucent warning/danger surfaces must derive from live tokens');

  // D-10: --fmail-overlay must use elevated surface layer token, never backdrop dim overlay.
  const tokensCss = readFileSync(join(CSS_DIR, 'tokens.css'), 'utf8');
  assert.ok(!/--fmail-overlay:\s*var\(--dsw-alias-bg-overlay\)/u.test(tokensCss), '--fmail-overlay must not bind --dsw-alias-bg-overlay');

  // D-07: .fmail-btn.fmail-back-btn { display: none; } must appear after .fmail-btn so desktop hides the back button.
  const layoutCss = readFileSync(join(CSS_DIR, 'layout.css'), 'utf8');
  const btnPos = layoutCss.indexOf('\n.fmail-btn {');
  const backHidePos = layoutCss.indexOf('.fmail-btn.fmail-back-btn {\n  display: none;');
  assert.ok(btnPos >= 0 && backHidePos > btnPos, '.fmail-btn.fmail-back-btn hide rule must come after .fmail-btn');
});

test('dev preview mirrors live token names and supports the same dark scheme as the host', () => {
  const preview = readFileSync(join(PKG_ROOT, 'dev/preview.html'), 'utf8');
  const defined = new Set([...preview.matchAll(/(--(?:dsw|ds)-[a-z0-9-]+)\s*:/gu)].map((m) => m[1]));
  assert.deepEqual([...defined].filter((token) => !LIVE_DSW_TOKENS.has(token)).sort(), []);
  const referenced = new Set([...preview.matchAll(/var\(\s*(--(?:dsw|ds)-[a-z0-9-]+)/gu)].map((m) => m[1]));
  assert.deepEqual([...referenced].filter((token) => !defined.has(token) && !LIVE_DSW_TOKENS.has(token)), []);
  assert.ok(preview.includes('@media (prefers-color-scheme: dark)'));
  assert.ok(!preview.includes('--dsw-bg-base'));
  assert.ok(!preview.includes('--dsw-text-primary'));
});

test('plugin metadata description stays within the 28-character product limit', () => {
  const zh = JSON.parse(readFileSync(join(PKG_ROOT, 'locale/zh.json'), 'utf8'));
  assert.ok([...zh.meta.description].length <= 28, 'zh meta.description exceeds 28 characters');
  const en = JSON.parse(readFileSync(join(PKG_ROOT, 'locale/en.json'), 'utf8'));
  assert.equal(en.meta.title, 'XiaoYuan Mail');
});
