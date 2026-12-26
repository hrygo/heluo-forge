import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const clientSource = readFileSync(join(here, '..', 'client.js'), 'utf8');

test('avatar presets derive colors from host tokens without raw colors', () => {
  const presetStart = clientSource.indexOf('const MOSAIC_AVATAR_PRESETS = Object.freeze([');
  const presetEnd = clientSource.indexOf(']);', presetStart);
  assert.ok(presetStart > 0 && presetEnd > presetStart, 'mosaic presets should exist');
  const presets = clientSource.slice(presetStart, presetEnd);

  const ids = [...presets.matchAll(/id: '([a-z]+)'/gu)].map((match) => match[1]);
  assert.deepEqual(ids, ['cobalt', 'emerald', 'amber', 'violet', 'coral', 'teal', 'indigo', 'rose']);
  assert.doesNotMatch(presets, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/u,
    'avatar presets must not carry raw color literals');
  assert.doesNotMatch(presets, /\b(?:bg|fg|accent):/u,
    'avatar presets should reference tone classes instead of storing raw palette fields');

  const avatarBlocks = [];
  for (const match of clientSource.matchAll(/([^{}]+)\{([^{}]*)\}/gu)) {
    const selector = match[1].trim();
    if (/fiam-avatar-|fiam-mosaic-avatar|fiam-custom-avatar/u.test(selector)) avatarBlocks.push(match[0]);
  }
  assert.ok(avatarBlocks.length >= ids.length, 'avatar tone styles should exist');
  const avatarCss = avatarBlocks.join('\n');

  assert.doesNotMatch(avatarCss, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/u,
    'avatar styles must not hardcode hex, rgb, or hsl colors');
  assert.doesNotMatch(
    avatarCss,
    /--dsw-static-|--dsw-alias-brand-primary|--dsw-alias-label-primary-inverted|--dsw-alias-state-warning-primary|--dsw-alias-interactive-bg-hover|--dsw-alias-border-subtle/u,
    'avatar styles must not reference deprecated or non-standard tokens',
  );
  for (const id of ids) {
    assert.ok(avatarCss.includes(`.fiam-avatar-tone-${id} {`), `tone class for ${id} should exist`);
  }
  for (const token of [
    '--dsw-alias-state-business-primary',
    '--dsw-alias-state-success-primary',
    '--dsw-alias-state-warn-primary',
    '--dsw-alias-state-error-primary',
    '--dsw-alias-bg-layer-1',
    '--dsw-alias-bg-layer-2',
    '--dsw-alias-label-primary',
  ]) {
    assert.ok(avatarCss.includes(token), `avatar tone styles should consume ${token}`);
  }
});

test('avatar renderer only consumes scoped mosaic tone variables', () => {
  const rendererStart = clientSource.indexOf('function UserMosaicAvatar(');
  const rendererEnd = clientSource.indexOf('\n    function ', rendererStart + 10);
  assert.ok(rendererStart > 0 && rendererEnd > rendererStart, 'UserMosaicAvatar renderer should exist');
  const renderer = clientSource.slice(rendererStart, rendererEnd);

  assert.match(renderer, /fiam-avatar-tone-\$\{toneId\}/u);
  assert.match(renderer, /fill: 'var\(--fiam-avatar-bg\)'/u);
  assert.match(renderer, /fill: tone === 2 \? 'var\(--fiam-avatar-accent\)' : 'var\(--fiam-avatar-fg\)'/u);
  assert.doesNotMatch(renderer, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/u,
    'avatar renderer must not emit raw colors');
});

test('client uses core host design tokens and avoids hard-deprecated tokens', () => {
  for (const token of [
    '--dsw-alias-label-primary',
    '--dsw-alias-label-secondary',
    '--dsw-alias-label-tertiary',
    '--dsw-alias-label-primary-foreground',
    '--dsw-alias-settings-card-fill',
    '--dsw-alias-settings-card-stroke',
    '--dsw-alias-bg-layer-1',
    '--dsw-alias-bg-layer-2',
    '--dsw-alias-border-l1',
    '--dsw-alias-border-l2',
    '--dsw-alias-border-l3',
    '--dsw-alias-border-l4',
    '--dsw-alias-button-primary-fill',
    '--dsw-alias-button-primary-hover',
    '--dsw-alias-button-floating-hover',
    '--dsw-alias-state-business-primary',
    '--dsw-alias-state-success-primary',
    '--dsw-alias-state-warn-primary',
    '--dsw-alias-state-error-primary',
  ]) {
    assert.ok(clientSource.includes(token), `client.js should consume host design token ${token}`);
  }
  // 存量 var(..., fallback) 与待收口的非标别名由 Issue #884 跟踪；这里先拦截已废弃的硬禁令牌，防止回退。
  assert.doesNotMatch(
    clientSource,
    /--dsw-static-|--dsw-alias-brand-primary|--dsw-alias-label-primary-inverted/u,
    'client.js must not use deprecated --dsw-static-*, --dsw-alias-brand-primary, or --dsw-alias-label-primary-inverted tokens',
  );
  // 动效降级仅允许作用在插件自身类名下，禁止裸全局 * 规则污染宿主。
  assert.equal(/\n\s*\*\s*\{/u.test(clientSource), false, 'reduced-motion rules must stay scoped to plugin classes');
  const reducedStart = clientSource.indexOf('.fiam-launcher-menu,');
  assert.ok(reducedStart > 0, 'launcher reduced-motion block should include avatar animations');
  const reducedBlock = clientSource.slice(reducedStart, clientSource.indexOf('.fiam-gateway-ready-bar', reducedStart));
  assert.match(reducedBlock, /\.fiam-avatar-picker/u);
  assert.match(reducedBlock, /\.fiam-mosaic-avatar/u);
  assert.match(reducedBlock, /\.fiam-avatar-toggle-chevron/u);
  assert.match(reducedBlock, /\.fiam-avatar-option:hover:not\(:disabled\)/u);
});
