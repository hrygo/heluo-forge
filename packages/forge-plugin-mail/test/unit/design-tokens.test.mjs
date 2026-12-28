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
  '--dsw-alias-bg-mask-1',
  '--dsw-alias-border-l2',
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
  '--dsw-font-family',
  '--dsw-font-base-strong-16',
  '--dsw-font-s-14',
  '--dsw-font-s-strong-14',
  '--dsw-font-xs-13',
  '--dsw-font-xs-strong-13',
  '--dsw-font-xxs-12',
  '--dsw-font-xxs-strong-12',
  '--dsw-font-xxxs-11',
  '--dsw-font-xxxs-strong-11',
  '--dsw-font-m-18',
  '--ds-ease-in-out',
  '--ds-font-family-code',
]);

// Exact DSH palettes from @deepseek-ai/dsh-client-ui-theme/src/styles/design-platform.css.
const DSH_PALETTES = {
  light: {
    '--dsw-alias-bg-base': [255, 255, 255, 1],
    '--dsw-alias-bg-layer-1': [255, 255, 255, 1],
    '--dsw-alias-bg-layer-2': [255, 255, 255, 1],
    '--dsw-alias-bg-mask-1': [0, 0, 0, 0.24],
    '--dsw-alias-label-primary': [15, 17, 21, 1],
    '--dsw-alias-label-secondary': [97, 102, 107, 1],
    '--dsw-alias-label-tertiary': [129, 133, 140, 1],
    '--dsw-alias-label-primary-foreground': [255, 255, 255, 1],
    '--dsw-alias-state-business-primary': [65, 118, 230, 1],
    '--dsw-alias-state-warn-primary': [245, 158, 11, 1],
    '--dsw-alias-state-error-primary': [236, 19, 19, 1],
    '--dsw-alias-state-success-primary': [34, 197, 94, 1],
    '--dsw-alias-button-primary-fill': [15, 17, 21, 1],
  },
  dark: {
    '--dsw-alias-bg-base': [21, 21, 23, 1],
    '--dsw-alias-bg-layer-1': [35, 35, 36, 1],
    '--dsw-alias-bg-layer-2': [44, 44, 46, 1],
    '--dsw-alias-bg-mask-1': [0, 0, 0, 0.5],
    '--dsw-alias-label-primary': [249, 250, 251, 1],
    '--dsw-alias-label-secondary': [207, 211, 214, 1],
    '--dsw-alias-label-tertiary': [173, 178, 184, 1],
    '--dsw-alias-label-primary-foreground': [15, 17, 21, 1],
    '--dsw-alias-state-business-primary': [103, 158, 254, 1],
    '--dsw-alias-state-warn-primary': [245, 158, 11, 1],
    '--dsw-alias-state-error-primary': [242, 90, 90, 1],
    '--dsw-alias-state-success-primary': [34, 197, 94, 1],
    '--dsw-alias-button-primary-fill': [249, 250, 251, 1],
  },
};

function cssText() {
  return readdirSync(CSS_DIR)
    .filter((name) => name.endsWith('.css'))
    .map((name) => readFileSync(join(CSS_DIR, name), 'utf8'))
    .join('\n');
}

function parseAliases(css) {
  const map = new Map();
  for (const m of css.matchAll(/(--fmail-[a-z0-9-]+)\s*:\s*([^;]+);/gu)) {
    map.set(m[1], m[2].trim());
  }
  return map;
}

function compositeOver(fg, bg) {
  const a = fg[3];
  const outA = a + bg[3] * (1 - a);
  if (outA === 0) return [0, 0, 0, 0];
  return [
    (fg[0] * a + bg[0] * bg[3] * (1 - a)) / outA,
    (fg[1] * a + bg[1] * bg[3] * (1 - a)) / outA,
    (fg[2] * a + bg[2] * bg[3] * (1 - a)) / outA,
    outA,
  ];
}

function resolveColor(expr, palette, aliases, depth = 0) {
  assert.ok(depth < 12, `cyclic token reference: ${expr}`);
  const trimmed = expr.trim();
  if (trimmed === 'transparent') return [0, 0, 0, 0];
  const varMatch = /^var\(\s*(--[a-z0-9-]+)\s*\)$/u.exec(trimmed);
  if (varMatch) {
    const key = varMatch[1];
    if (palette[key]) return palette[key];
    if (aliases.has(key)) return resolveColor(aliases.get(key), palette, aliases, depth + 1);
    throw new Error(`unknown token in color expression: ${key}`);
  }
  const mixMatch = /^color-mix\(\s*in srgb\s*,\s*(.+?)\s+(\d+(?:\.\d+)?)%\s*,\s*(.+)\s*\)$/u.exec(trimmed);
  if (mixMatch) {
    const c1 = resolveColor(mixMatch[1], palette, aliases, depth + 1);
    const p1 = Number(mixMatch[2]) / 100;
    const c2 = resolveColor(mixMatch[3], palette, aliases, depth + 1);
    const p2 = 1 - p1;
    const alpha = c1[3] * p1 + c2[3] * p2;
    if (alpha === 0) return [0, 0, 0, 0];
    return [
      (c1[0] * c1[3] * p1 + c2[0] * c2[3] * p2) / alpha,
      (c1[1] * c1[3] * p1 + c2[1] * c2[3] * p2) / alpha,
      (c1[2] * c1[3] * p1 + c2[2] * c2[3] * p2) / alpha,
      alpha,
    ];
  }
  throw new Error(`unsupported color expression: ${trimmed}`);
}

function relativeLuminance(rgba) {
  const [r, g, b] = [rgba[0], rgba[1], rgba[2]].map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(fg, bg) {
  const opaqueFg = fg[3] < 1 ? compositeOver(fg, bg) : fg;
  const l1 = relativeLuminance(opaqueFg);
  const l2 = relativeLuminance(bg);
  const [hi, lo] = l1 >= l2 ? [l1, l2] : [l2, l1];
  return (hi + 0.05) / (lo + 0.05);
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
    '--dsw-alias-bg-mask-1',
    '--dsw-alias-border-l2',
    '--dsw-alias-border-l3',
    '--dsw-alias-border-l4',
    '--dsw-alias-label-primary',
    '--dsw-alias-button-primary-fill',
    '--dsw-alias-state-business-primary',
    '--dsw-radius-lg',
    '--dsw-font-s-14',
    '--dsw-font-xs-13',
    '--dsw-font-xxs-12',
    '--dsw-font-xxxs-strong-11',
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
  // Dark-mode shadows must never reference --dsw-alias-border-l4 (translucent white in dark mode).
  const shadowDecl = /--fmail-shadow:\s*([^;]+);/u.exec(tokensCss)?.[1] ?? '';
  assert.ok(shadowDecl.includes('--dsw-alias-bg-mask-1'), '--fmail-shadow must derive from dark mask token');
  assert.ok(!shadowDecl.includes('--dsw-alias-border-l4'), '--fmail-shadow must not glow with border-l4 in dark mode');

  // D-07: .fmail-btn.fmail-back-btn { display: none; } must appear after .fmail-btn so desktop hides the back button.
  const layoutCss = readFileSync(join(CSS_DIR, 'layout.css'), 'utf8');
  const btnPos = layoutCss.indexOf('\n.fmail-btn {');
  const backHidePos = layoutCss.indexOf('.fmail-btn.fmail-back-btn {\n  display: none;');
  assert.ok(btnPos >= 0 && backHidePos > btnPos, '.fmail-btn.fmail-back-btn hide rule must come after .fmail-btn');
});

test('dual-theme WCAG 2.1 AA contrast and surface separation hold across real DSH light and dark palettes', () => {
  const tokensCss = readFileSync(join(CSS_DIR, 'tokens.css'), 'utf8');
  const layoutCss = readFileSync(join(CSS_DIR, 'layout.css'), 'utf8');
  const aliases = parseAliases(tokensCss);

  const unreadRule = /\.fmail-sidebar-badge\[data-tone="unread"\]\s*\{([^}]+)\}/u.exec(layoutCss)?.[1] ?? '';
  const warnBadgeRule = /\.fmail-sidebar-badge\[data-tone="warn"\]\s*\{([^}]+)\}/u.exec(layoutCss)?.[1] ?? '';
  const unreadBgExpr = /background:\s*([^;]+);/u.exec(unreadRule)?.[1] ?? '';
  const unreadFgExpr = /color:\s*([^;]+);/u.exec(unreadRule)?.[1] ?? '';
  const warnBadgeBgExpr = /background:\s*([^;]+);/u.exec(warnBadgeRule)?.[1] ?? '';
  const warnBadgeFgExpr = /color:\s*([^;]+);/u.exec(warnBadgeRule)?.[1] ?? '';

  for (const [mode, palette] of Object.entries(DSH_PALETTES)) {
    const bgBase = resolveColor('var(--fmail-bg)', palette, aliases);
    const surface = resolveColor('var(--fmail-surface)', palette, aliases);
    const subtle = resolveColor('var(--fmail-surface-subtle)', palette, aliases);
    const recessed = resolveColor('var(--fmail-surface-recessed)', palette, aliases);
    const skeleton = resolveColor('var(--fmail-skeleton)', palette, aliases);

    // Distinct surfaces even in DSH light mode where bg-base == bg-layer-1 == bg-layer-2.
    assert.ok(
      Math.abs(surface[0] - subtle[0]) >= 6,
      `${mode}: --fmail-surface-subtle must visibly separate from --fmail-surface`,
    );
    assert.ok(
      Math.abs(surface[0] - recessed[0]) >= 4,
      `${mode}: --fmail-surface-recessed must visibly separate from --fmail-surface`,
    );
    assert.ok(
      Math.abs(surface[0] - skeleton[0]) >= 12,
      `${mode}: --fmail-skeleton must be clearly visible on --fmail-surface`,
    );

    // Primary, secondary, muted, and tertiary text clear WCAG AA (4.5:1) on primary & subtle surfaces.
    for (const fgAlias of ['--fmail-text', '--fmail-text-secondary', '--fmail-text-muted', '--fmail-text-tertiary']) {
      const fg = resolveColor(`var(${fgAlias})`, palette, aliases);
      for (const [bgName, bg] of [['surface', surface], ['subtle', subtle], ['recessed', recessed]]) {
        const ratio = contrastRatio(fg, bg);
        assert.ok(ratio >= 4.5, `${mode}: ${fgAlias} on ${bgName} contrast ${ratio.toFixed(2)} < 4.5`);
      }
    }

    // Status & accent foregrounds clear WCAG AA (4.5:1) on their own tinted fills.
    for (const [name, fgAlias, bgAlias] of [
      ['accent', '--fmail-accent-fg', '--fmail-accent-bg'],
      ['warn', '--fmail-warn-text', '--fmail-warn-bg'],
      ['success', '--fmail-success-text', '--fmail-success-bg'],
      ['danger', '--fmail-danger-text', '--fmail-danger-bg'],
    ]) {
      const fg = resolveColor(`var(${fgAlias})`, palette, aliases);
      const bg = compositeOver(resolveColor(`var(${bgAlias})`, palette, aliases), surface);
      const ratio = contrastRatio(fg, bg);
      assert.ok(ratio >= 4.5, `${mode}: ${name} text contrast ${ratio.toFixed(2)} < 4.5`);
    }

    // Sidebar trailing badges clear WCAG AA (4.5:1).
    const sidebarBg = mode === 'light' ? [249, 250, 251, 1] : [27, 27, 28, 1];
    const unreadBg = compositeOver(resolveColor(unreadBgExpr, palette, aliases), sidebarBg);
    const unreadFg = resolveColor(unreadFgExpr, palette, aliases);
    const unreadRatio = contrastRatio(unreadFg, unreadBg);
    assert.ok(unreadRatio >= 4.5, `${mode}: sidebar unread badge contrast ${unreadRatio.toFixed(2)} < 4.5`);

    const warnBg = compositeOver(resolveColor(warnBadgeBgExpr, palette, aliases), sidebarBg);
    const warnFg = resolveColor(warnBadgeFgExpr, palette, aliases);
    const warnRatio = contrastRatio(warnFg, warnBg);
    assert.ok(warnRatio >= 4.5, `${mode}: sidebar warn badge contrast ${warnRatio.toFixed(2)} < 4.5`);
    assert.ok(bgBase[3] === 1);
  }
});

test('dev preview mirrors live token names and supports the same dark scheme as the host', () => {
  const preview = readFileSync(join(PKG_ROOT, 'dev/preview.html'), 'utf8');
  const defined = new Set([...preview.matchAll(/(--(?:dsw|ds)-[a-z0-9-]+)\s*:/gu)].map((m) => m[1]));
  assert.deepEqual([...defined].filter((token) => !LIVE_DSW_TOKENS.has(token)).sort(), []);
  const referenced = new Set([...preview.matchAll(/var\(\s*(--(?:dsw|ds)-[a-z0-9-]+)/gu)].map((m) => m[1]));
  assert.deepEqual([...referenced].filter((token) => !defined.has(token) && !LIVE_DSW_TOKENS.has(token)), []);
  assert.ok(preview.includes('body[data-ds-dark-theme]'));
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
