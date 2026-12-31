import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { DSH_PALETTES, LIVE_DSW_TOKENS } from '@heluo/forge-ui/tokens';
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

const PKG_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const CSS_DIR = join(PKG_ROOT, 'src/ui/styles');

function cssText() {
  return readdirSync(CSS_DIR)
    .filter((name) => name.endsWith('.css'))
    .map((name) => readFileSync(join(CSS_DIR, name), 'utf8'))
    .join('\n');
}

test('mail CSS references only live DSH tokens and defines every private alias it uses', () => {
  const css = cssText();
  const referenced = assertLiveDswTokens(css);
  assert.ok(referenced.size > 0);
  assertZeroBareColors(css);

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

  // Shared SDK runtime/accessibility guards on client entry.
  const clientSrc = readFileSync(join(PKG_ROOT, 'src/client.ts'), 'utf8');
  assertStyleLifecycleDisposal(clientSrc);
  assertAccessibilityAndIme(clientSrc);

  // Geometry & elevation guards on ALL CSS modules + hover/motion guard on combined sheet.
  const cssFiles = readdirSync(CSS_DIR).filter((name) => name.endsWith('.css')).sort();
  assert.ok(cssFiles.length >= 8, `expected at least 8 CSS modules, got ${cssFiles.length}`);
  for (const name of cssFiles) {
    assertGeometryAndElevation(readFileSync(join(CSS_DIR, name), 'utf8'));
  }
  assertHoverAndReducedMotion(css, { requireHoverMedia: true, requireReducedMotion: true });
  assert.equal(/::-webkit-scrollbar/u.test(css), false, 'self-drawn ::-webkit-scrollbar rules are forbidden (CORP-DSH-DESIGN-043)');
  assert.ok(tokensCss.includes('--dsh-scrollbar-thumb: var(--dsw-alias-scrollbar-bg-l2)'), 'must bind host --dsh-scrollbar-thumb token');

  // Zero internal technical jargon exposed in user-facing UI modules.
  const bannedCopy = ['FTS5', 'LIKE 回退', '（confirmed）', '(confirmed)', '（确定性）', 'p:0', '持续跟踪', '白名单净化', '旧版 dsh-mail'];
  const uiDir = join(PKG_ROOT, 'src/ui');
  for (const name of readdirSync(uiDir).filter((f) => f.endsWith('.tsx') || f.endsWith('.ts'))) {
    const src = readFileSync(join(uiDir, name), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '');
    assertNoTechnicalJargon(src);
    if (name.endsWith('.tsx')) {
      for (const term of bannedCopy) {
        assert.equal(src.includes(term), false, `${name} must not expose user-facing jargon "${term}"`);
      }
    }
  }

  // Wave 5 typography & safe-area contract guards (DESIGN.md §4.1 & §4.5).
  assert.ok(tokensCss.includes('--fmail-paper-surface:'), 'tokens.css must declare --fmail-paper-surface');
  assert.ok(tokensCss.includes('--fmail-paper-ink:'), 'tokens.css must declare --fmail-paper-ink');
  // Wave 7–8 native DSH slot tokens (DESIGN.md §3).
  assert.ok(tokensCss.includes('--fmail-ref-chip-bg:'), 'tokens.css must declare --fmail-ref-chip-bg');
  assert.ok(tokensCss.includes('--fmail-ref-chip-border:'), 'tokens.css must declare --fmail-ref-chip-border');
  assert.ok(tokensCss.includes('--fmail-ai-action-bg:'), 'tokens.css must declare --fmail-ai-action-bg');
  for (const standaloneRoot of [
    '.fmail-input-dock',
    '.fmail-composer-dock',
    '.fmail-user-ref-chip',
    '.fmail-header-utility',
    '.fmail-assistant-actions',
    '.fmail-context-menu',
  ]) {
    assert.ok(tokensCss.includes(standaloneRoot), `tokens.css must scope shared tokens for ${standaloneRoot}`);
  }
  const workbenchCss = readFileSync(join(CSS_DIR, 'workbench.css'), 'utf8');
  const listReaderCss = readFileSync(join(CSS_DIR, 'list-reader.css'), 'utf8');
  const overlaysCss = readFileSync(join(CSS_DIR, 'overlays.css'), 'utf8');
  for (const [label, sheet, cls] of [
    ['workbench.css', workbenchCss, '.fmail-settings .fmail-schedule-card-compact'],
    ['workbench.css', workbenchCss, '.fmail-settings .fmail-shortcut-catalog-row'],
    ['workbench.css', workbenchCss, '.fmail-settings .fmail-kbd'],
    ['list-reader.css', listReaderCss, '.fmail-settings .fmail-badge'],
    ['overlays.css', overlaysCss, '.fmail-settings .fmail-danger-note'],
  ]) {
    assert.ok(sheet.includes(cls), `${label} must scope ${cls} for Settings panel`);
  }
  assert.ok(listReaderCss.includes('var(--fmail-paper-surface)'), 'list-reader.css must consume --fmail-paper-surface');
  assert.ok(listReaderCss.includes('var(--fmail-paper-ink)'), 'list-reader.css must consume --fmail-paper-ink');
  const sanitizerSrc = readFileSync(join(PKG_ROOT, 'src/domain/html-sanitizer.mjs'), 'utf8');
  assert.equal(/th\{[^}]*font-weight:\s*(?:[6-9]00|bold)/u.test(sanitizerSrc), false, 'html-sanitizer th font-weight must be <= 500');
  assert.ok(sanitizerSrc.includes('#f9fafb'), 'html-sanitizer dark paper ink must align #f9fafb');
  assert.ok(layoutCss.includes('--dsh-windows-titlebar-height'), 'layout.css must honor --dsh-windows-titlebar-height');
  const capsuleOverlayCss = readFileSync(join(CSS_DIR, 'capsule-overlay.css'), 'utf8');
  assert.ok(capsuleOverlayCss.includes('--dsh-frame-overlay-top'), 'capsule-overlay.css must honor --dsh-frame-overlay-top');
  const lightboxSrc = readFileSync(join(uiDir, 'AttachmentLightbox.tsx'), 'utf8');
  for (const [label, content] of [...cssFiles.map((n) => [n, readFileSync(join(CSS_DIR, n), 'utf8')]), ['AttachmentLightbox.tsx', lightboxSrc]]) {
    assert.equal(/font-weight:\s*(?:[6-9]00|bold)\b/iu.test(content), false, `${label} must keep font-weight <= 500`);
    assert.equal(/font-size:\s*(?:[0-9]|10)px\b/iu.test(content), false, `${label} must keep font-size >= 11px`);
  }
});

test('dual-theme WCAG 2.1 AA contrast and surface separation hold across real DSH light and dark palettes', () => {
  const tokensCss = readFileSync(join(CSS_DIR, 'tokens.css'), 'utf8');
  const layoutCss = readFileSync(join(CSS_DIR, 'layout.css'), 'utf8');

  const unreadRule = /\.fmail-sidebar-badge\[data-tone="unread"\]\s*\{([^}]+)\}/u.exec(layoutCss)?.[1] ?? '';
  const warnBadgeRule = /\.fmail-sidebar-badge\[data-tone="warn"\]\s*\{([^}]+)\}/u.exec(layoutCss)?.[1] ?? '';
  const unreadBgExpr = /background:\s*([^;]+);/u.exec(unreadRule)?.[1] ?? '';
  const unreadFgExpr = /color:\s*([^;]+);/u.exec(unreadRule)?.[1] ?? '';
  const warnBadgeBgExpr = /background:\s*([^;]+);/u.exec(warnBadgeRule)?.[1] ?? '';
  const warnBadgeFgExpr = /color:\s*([^;]+);/u.exec(warnBadgeRule)?.[1] ?? '';

  const checks = [
    { type: 'separation', name: 'surface-subtle', a: 'var(--fmail-surface)', b: 'var(--fmail-surface-subtle)', minDelta: 6 },
    { type: 'separation', name: 'surface-recessed', a: 'var(--fmail-surface)', b: 'var(--fmail-surface-recessed)', minDelta: 4 },
    { type: 'separation', name: 'skeleton', a: 'var(--fmail-surface)', b: 'var(--fmail-skeleton)', minDelta: 12 },
  ];
  for (const fgAlias of ['--fmail-text', '--fmail-text-secondary', '--fmail-text-muted', '--fmail-text-tertiary']) {
    for (const bgAlias of ['--fmail-surface', '--fmail-surface-subtle', '--fmail-surface-recessed']) {
      checks.push({ name: `${fgAlias} on ${bgAlias}`, fg: `var(${fgAlias})`, bg: `var(${bgAlias})` });
    }
  }
  for (const [name, fgAlias, bgAlias] of [
    ['accent', '--fmail-accent-fg', '--fmail-accent-bg'],
    ['warn', '--fmail-warn-text', '--fmail-warn-bg'],
    ['success', '--fmail-success-text', '--fmail-success-bg'],
    ['danger', '--fmail-danger-text', '--fmail-danger-bg'],
  ]) {
    checks.push({ name: `${name} pill`, fg: `var(${fgAlias})`, bg: `var(${bgAlias})`, surface: 'var(--fmail-surface)' });
  }
  assertDualThemeWcagContrast(tokensCss, checks);

  for (const [mode, palette] of Object.entries(DSH_PALETTES)) {
    const sidebarBg = palette['--dsw-alias-bg-module-platform'];
    assertDualThemeWcagContrast(
      tokensCss,
      [
        { name: `${mode} sidebar unread badge`, fg: unreadFgExpr, bg: unreadBgExpr, surface: 'var(--dsw-alias-bg-module-platform)' },
        { name: `${mode} sidebar warn badge`, fg: warnBadgeFgExpr, bg: warnBadgeBgExpr, surface: 'var(--dsw-alias-bg-module-platform)' },
      ],
      { palettes: { [mode]: { ...palette, '--dsw-alias-bg-layer-1': sidebarBg } } },
    );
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

test('bundled client CSS pairs -webkit-backdrop-filter and keeps L3 elevation + top-center toast rules', () => {
  const clientJs = readFileSync(join(PKG_ROOT, 'lib/client.js'), 'utf8');
  assert.ok(clientJs.includes('-webkit-backdrop-filter: blur(4px)'), 'missing webkit backdrop fallback for blur(4px)');
  assert.ok(clientJs.includes('-webkit-backdrop-filter: blur(6px)'), 'missing webkit backdrop fallback for blur(6px)');
  const listReaderCss = readFileSync(join(CSS_DIR, 'list-reader.css'), 'utf8');
  const workbenchCss = readFileSync(join(CSS_DIR, 'workbench.css'), 'utf8');
  const layoutCss = readFileSync(join(CSS_DIR, 'layout.css'), 'utf8');
  const overlaysCss = readFileSync(join(CSS_DIR, 'overlays.css'), 'utf8');
  const composeCss = readFileSync(join(CSS_DIR, 'compose.css'), 'utf8');
  assert.match(composeCss, /\.fmail-root\s+\.fmail-modal\.fmail-tpl-gallery-modal\s*\{/u, 'template gallery modal width must outrank base .fmail-root .fmail-modal');
  assert.match(listReaderCss, /\.fmail-root\s+\.fmail-modal\.fmail-lightbox-modal\s*\{[^}]*--dsw-elevation-prominent/u);
  assert.doesNotMatch(listReaderCss, /max-height:\s*620px/u);
  assert.match(workbenchCss, /\.fmail-root\s+\.fmail-modal\.fmail-search-modal\s*\{[^}]*--dsw-elevation-prominent/u);
  assert.match(layoutCss, /\.fmail-toast\s*\{[^}]*margin-inline:\s*auto/u);
  assert.match(workbenchCss, /\.fmail-global-toast\s*\{[^}]*margin-inline:\s*auto/u);
  assert.match(overlaysCss, /\.fmail-job-progress\s*\{[^}]*transform-origin:\s*left/u);

  const tokensCss = readFileSync(join(CSS_DIR, 'tokens.css'), 'utf8');
  const capsuleCss = readFileSync(join(CSS_DIR, 'capsule-overlay.css'), 'utf8');
  const overlaysFull = readFileSync(join(CSS_DIR, 'overlays.css'), 'utf8');
  assert.ok(tokensCss.includes('interpolate-size: allow-keywords;'));
  assert.ok(tokensCss.includes('--fmail-elevated-rim:'));
  assert.ok(tokensCss.includes('fmail-indeterminate-slide'));
  assert.ok(tokensCss.includes('--fmail-dur-delay-loader:'));
  assert.ok(overlaysFull.includes('overscroll-behavior: contain;'));
  assert.ok(overlaysFull.includes('scrollbar-gutter: stable;'));
  assert.ok(overlaysFull.includes('var(--fmail-elevated-rim)'));
  assert.ok(capsuleCss.includes('overscroll-behavior: contain;'));
  assert.ok(listReaderCss.includes('overscroll-behavior: contain;'));
  assert.ok(listReaderCss.includes('scrollbar-gutter: stable;'));
  assert.match(listReaderCss, /:nth-child\(n \+ 16\)\s*\{[^}]*content-visibility:\s*auto/u);
  assert.match(workbenchCss, /:nth-child\(n \+ 12\)\s*\{[^}]*content-visibility:\s*auto/u);
  assert.match(listReaderCss, /@media\s*\(hover:\s*none\)\s*\{[\s\S]*fmail-list-check-slot[\s\S]*fmail-list-read-toggle[\s\S]*opacity:\s*1/u);
  assert.ok(listReaderCss.includes('var(--fmail-dur-delay-loader)'));
  assert.doesNotMatch(capsuleCss, /\.fmail-quick-overlay\s*\{/u, 'dead selector .fmail-quick-overlay must not reappear');
  assert.match(capsuleCss, /@media\s*\(max-height:\s*679px\)\s*\{[\s\S]*\.fmail-quick-overlay-card\s*\{[\s\S]*\.fmail-quick-list\s*\{/u);
  assert.match(capsuleCss, /@media\s*\(max-height:\s*519px\)\s*\{[\s\S]*\.fmail-quick-overlay-card\s*\{[\s\S]*\.fmail-quick-list\s*\{/u);

  // Commit H layout regressions: stacked list toolbar, safe topbar spacer on narrow viewports, hidden native search clear icon.
  assert.match(layoutCss, /\.fmail-root\s+\.fmail-list-toolbar\s*\{[^}]*flex-direction:\s*column/u);
  assert.doesNotMatch(layoutCss, /\.fmail-topbar-spacer\s*\{[^}]*height:\s*100%/u);
  assert.match(layoutCss, /@container\s+fmail-root\s*\(max-width:\s*720px\)\s*\{[\s\S]*\.fmail-topbar-spacer\s*\{[^}]*display:\s*none/u);
  assert.match(layoutCss, /\.fmail-search-input::-webkit-search-cancel-button[\s\S]*appearance:\s*none/u);
});
