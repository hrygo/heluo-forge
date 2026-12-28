import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const source = await readFile(new URL('../client.js', import.meta.url), 'utf8');
const css = source.match(/const settingsStyle = `([\s\S]*?)`;/u)?.[1] ?? '';

function checkTheme(styles) {
  for (const token of [
    '--dsw-alias-settings-card-fill', '--dsw-alias-settings-card-stroke', '--dsw-radius-xl',
    '--dsw-alias-label-primary', '--dsw-alias-label-secondary', '--dsw-alias-border-l2',
    '--dsw-alias-state-business-primary', '--dsw-alias-state-error-primary',
  ]) {
    assert.ok(styles.includes(`var(${token}`), `缺少宿主主题变量 ${token}`);
  }
  assert.doesNotMatch(styles, /#[\da-f]{3,8}\b|rgba?\(|--dsw-static-|--dsw-alias-(?:brand-primary|label-primary-inverted|interactive-bg-hover|state-warning-primary|border-subtle)/iu);
}

test('设置页使用 DSH 卡片与语义色，拒绝固定色值与废弃变量', () => {
  checkTheme(css);
  for (const color of ['#fff', 'rgb(0 0 0)', 'var(--dsw-alias-brand-primary)']) {
    assert.throws(() => checkTheme(css + `.xiaoyuan-row { color: ${color}; }`), assert.AssertionError);
  }
});

test('设置页按设置面板宽度排版并保留键盘焦点', () => {
  assert.match(css, /\.forge-xiaoyuan-settings\s*\{[^}]*max-width:\s*720px/u);
  assert.match(css, /container-type:\s*inline-size/u);
  assert.match(css, /@container\s*\(max-width:\s*519px\)/u);
  assert.match(css, /:focus-visible/u);
  assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)/u);
  assert.match(css, /@media\s*\(max-resolution:\s*1\.5dppx\)/u);
  assert.doesNotMatch(source, /\bwindow\.confirm\s*\(/u, '禁止使用原生 window.confirm 阻塞对话框');
  assert.match(source, /role:\s*'dialog'/u, '解绑确认应使用无障碍页面内对话框');
});
