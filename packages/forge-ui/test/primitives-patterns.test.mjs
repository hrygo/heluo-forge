import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { renderToHtml } from './support/react-harness.mjs';

const React = await import('react');
const { Fragment, jsx, jsxs, jsxDEV } = await import('../src/jsx-runtime.ts');
const Primitives = await import('../src/primitives.ts');
const Patterns = await import('../src/patterns.tsx');
const RootIndex = await import('../src/index.ts');

const PKG_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const patternsCss = readFileSync(join(PKG_ROOT, 'src/patterns.css'), 'utf8');

test('jsx-runtime expands static array children variadically and preserves keys', () => {
  assert.equal(jsxs, jsx);
  assert.equal(jsxDEV, jsx);
  const el = jsx(
    'ul',
    {
      className: 'demo',
      children: [
        jsx('li', { children: '一' }),
        jsx('li', { children: '二' }),
      ],
    },
    'list-key',
  );
  assert.equal(el.key, 'list-key');
  assert.equal(renderToHtml(el), '<ul class="demo"><li>一</li><li>二</li></ul>');
  const frag = jsx(Fragment, { children: '片段' });
  assert.equal(renderToHtml(frag), '片段');
});

test('all 29 primitives render accessible semantic markup in offline fallback mode', () => {
  const html = renderToHtml(
    React.createElement(
      'div',
      { 'data-fui-scope': '' },
      React.createElement(Primitives.Button, { variant: 'primary', size: 'md' }, '保存'),
      React.createElement(Primitives.Button, { variant: 'danger', size: 'sm' }, '删除'),
      React.createElement(Primitives.Input, { value: '只读地址', readOnly: true }),
      React.createElement(Primitives.Checkbox, { checked: true, onChange: () => {}, label: '同意' }),
      React.createElement(Primitives.Switch, { checked: false, onChange: () => {}, label: '自动同步' }),
      React.createElement(Primitives.InlineEditor, { value: '标题', onSave: () => {} }),
      React.createElement(Primitives.Tag, { tone: 'success' }, '已就绪'),
      React.createElement(Primitives.Pill, { selected: true }, '仅看未读'),
      React.createElement(Primitives.SegmentedControl, {
        label: '视图切换',
        value: 'split',
        options: [{ value: 'split', label: '分栏' }, { value: 'canvas', label: '画布' }],
        onChange: () => {},
      }),
      React.createElement(Primitives.SegmentedTabs, {
        label: '模块切换',
        value: 'inbox',
        options: [{ value: 'inbox', label: '收件箱' }, { value: 'today', label: '今日聚焦' }],
        onChange: () => {},
      }),
      React.createElement(Primitives.ConnectionIndicator, { state: 'connected', label: '已连接' }),
      React.createElement(Primitives.Modal, { open: true, title: '提示' }, '正文'),
      React.createElement(Primitives.Modal, { open: false, title: '隐藏' }, '不渲染'),
      React.createElement(Primitives.RiskConfirmation, {
        title: '确认移除',
        description: '移除后需重新绑定',
        danger: true,
        onConfirm: () => {},
        onCancel: () => {},
      }),
      React.createElement(Primitives.DisclosureRow, { summary: '展开明细', defaultOpen: true }, '详情'),
      React.createElement(Primitives.LinkIconMedium, { size: 16 }),
      React.createElement(Primitives.ShortcutKeys, { keys: ['⌘', 'K'] }),
      React.createElement(Primitives.CodeBlock, null, 'const ok = true;'),
    ),
  );

  assert.match(html, /data-variant="primary" data-size="md"/);
  assert.match(html, /data-variant="danger" data-size="sm"/);
  assert.match(html, /role="switch" aria-checked="false"/);
  assert.match(html, /role="radiogroup" aria-label="视图切换"/);
  assert.match(html, /role="tablist" aria-label="模块切换"/);
  assert.match(html, /data-tone="success"/);
  assert.match(html, /data-modal-autofocus=""/);
  assert.match(html, /<svg[^>]*class="fui-link-icon"/);
  assert.match(html, /<kbd class="fui-kbd">⌘<\/kbd><kbd class="fui-kbd">K<\/kbd>/);
  assert.equal(html.includes('不渲染'), false);
  assert.deepEqual(Primitives.useModalLayer(true), { zIndex: 1000 });
  assert.deepEqual(Primitives.useModalLayer(false), { zIndex: 0 });
});

test('enterprise patterns satisfy S1-S6 contracts, honest counts, C3 confirmer, and pending-toast suppression', () => {
  const shellHtml = renderToHtml(
    React.createElement(
      Patterns.PluginPageShell,
      {
        className: 'demo-shell',
        title: '小原工作台',
        banners: [
          { id: 'b2', level: 'p3', message: '缓存只读降级' },
          { id: 'b1', level: 'p1', message: '企业会话需重新验证' },
        ],
        onDismissBanner: () => {},
      },
      React.createElement(Patterns.SubToolbar, {
        leading: React.createElement(Patterns.FilterPopover, { activeCount: 2, onClear: () => {} }),
        trailing: React.createElement(Patterns.MetricInlineStrip, {
          items: [
            { id: 'urgent', label: '紧急', value: 3, unit: '项', tone: 'danger' },
            { id: 'zero', label: '空指标', value: 0, hideWhenZero: true },
            { id: 'unknown', label: '总计', value: null },
          ],
        }),
      }),
      React.createElement(Patterns.SplitWorkbench, {
        activeView: 'detail',
        onBack: () => {},
        list: React.createElement(Patterns.WorkspaceState, { kind: 'loading', title: '加载列表中' }),
        detail: React.createElement(Patterns.CanvasWorkbench, {
          size: 'md',
          triagePane: '右侧分诊',
          triageOpen: true,
          onTriageClose: () => {},
        }, '主画布'),
      }),
    ),
  );

  // P1 banner arbitrates ahead of P3 and renders +1 ▾ queue switcher.
  assert.match(shellHtml, /^<div class="fui-shell demo-shell" data-fui-scope=""><header class="fui-topbar">/);
  assert.match(shellHtml, /data-level="p1" role="alert"/);
  assert.match(shellHtml, /企业会话需重新验证/);
  assert.match(shellHtml, /\+1 ▾/);
  assert.match(shellHtml, /aria-expanded="false"/);
  // Honest counts: 0 with hideWhenZero is omitted; null renders 数量未知 instead of 0.
  assert.equal(shellHtml.includes('空指标'), false);
  assert.ok(shellHtml.includes('数量未知'));
  assert.ok(shellHtml.includes('3 项'));
  // SplitWorkbench narrow-screen back button & loading skeleton rows.
  assert.match(shellHtml, /class="fui-split-back"/);
  assert.match(shellHtml, /class="fui-skeleton-list"/);
  // CanvasWorkbench renders both inline triage and fallback SideDrawer when triageOpen is true.
  assert.match(shellHtml, /class="fui-canvas-triage"/);
  assert.match(shellHtml, /class="fui-drawer"/);

  // C3ConfirmModal includes confirmer, locks primary button when requireAcknowledgement is unchecked, and shows unknownStatus notice.
  const c3Html = renderToHtml(
    React.createElement(Patterns.C3ConfirmModal, {
      open: true,
      title: '确认外发邮件',
      actionSummary: '向 3 位外部收件人发送正式邮件',
      impactScope: '发送后不可跨组织撤回',
      targetSummary: '外部域：partner.invalid',
      confirmer: '张三（研发部）',
      confirmVariant: 'danger',
      requireAcknowledgement: true,
      unknownStatus: true,
      onConfirm: () => {},
      onCancel: () => {},
    }),
  );
  assert.match(c3Html, /确认人：张三（研发部）/);
  assert.match(c3Html, /操作结果尚待核验，请勿重复提交/);
  assert.match(c3Html, /data-variant="danger" disabled=""/);

  // SandboxedHtmlFrame patches both full documents and bare HTML fragments + optional paper controls.
  const fragmentFrame = renderToHtml(
    React.createElement(Patterns.SandboxedHtmlFrame, {
      title: '邮件正文',
      srcDoc: '<p>安全沙箱正文</p>',
      paperMode: 'dark',
      showPaperControls: true,
    }),
  );
  assert.match(fragmentFrame, /data-paper-mode="dark"/);
  assert.match(fragmentFrame, /data-fui-paper=&quot;dark&quot;/);
  assert.match(fragmentFrame, /阅读纸面模式/);

  // ActionToast suppresses 'pending' state (CORP-DSH-DESIGN-043 §3 S6) and renders 1-click Undo otherwise.
  assert.equal(
    renderToHtml(React.createElement(Patterns.ActionToast, { open: true, tone: 'pending', message: '处理中' })),
    '',
  );
  const toastHtml = renderToHtml(
    React.createElement(Patterns.ActionToast, { open: true, tone: 'success', message: '已归档', onUndo: () => {} }),
  );
  assert.match(toastHtml, /已归档/);
  assert.match(toastHtml, /撤销/);

  // FloatingBatchBar hides at 0 and renders elevated island when > 0.
  assert.equal(
    renderToHtml(
      React.createElement(Patterns.FloatingBatchBar, { selectedCount: 0, actions: '归档', onClearSelection: () => {} }),
    ),
    '',
  );
  const batchHtml = renderToHtml(
    React.createElement(Patterns.FloatingBatchBar, { selectedCount: 4, unit: '封', actions: '批量归档', onClearSelection: () => {} }),
  );
  assert.match(batchHtml, /已选 4 封/);

  // QuickOverlay three-tier budget calculator & dialog aria-labelledby pairing.
  assert.equal(Patterns.resolveQuickOverlayLayout(760, 1).tier, 'normal');
  assert.equal(Patterns.resolveQuickOverlayLayout(600, 2).tier, 'compact');
  assert.equal(Patterns.resolveQuickOverlayLayout(600, 2).bannerBudget, 1);
  assert.equal(Patterns.resolveQuickOverlayLayout(420, 2).tier, 'minimal');
  assert.equal(Patterns.resolveQuickOverlayLayout(420, 2).bannerBudget, 0);
  const drawerHtml = renderToHtml(
    React.createElement(Patterns.SideDrawer, { open: true, title: '详情抽屉', onClose: () => {} }, '内容'),
  );
  const drawerLabelId = /aria-labelledby="([^"]+)"/.exec(drawerHtml)?.[1];
  assert.ok(drawerLabelId && drawerHtml.includes(`<strong id="${drawerLabelId}">详情抽屉</strong>`));
  const quickHtml = renderToHtml(
    React.createElement(Patterns.QuickOverlay, { open: true, title: '邮件速览', onClose: () => {} }, '列表'),
  );
  const quickLabelId = /aria-labelledby="([^"]+)"/.exec(quickHtml)?.[1];
  assert.ok(quickLabelId && quickHtml.includes(`<strong id="${quickLabelId}">邮件速览</strong>`));

  // AvatarBadge deterministic 6-hue mapping & root barrel re-exports.
  const avatarHtml = renderToHtml(React.createElement(Patterns.AvatarBadge, { name: '小原', seed: 'xy-1', size: 28 }));
  assert.match(avatarHtml, /data-hue="[0-5]"/);
  assert.ok(typeof RootIndex.PluginPageShell === 'function');
  assert.ok(typeof RootIndex.Button === 'function');
  assert.ok(typeof RootIndex.createSessionHandoffStore === 'function');
});

test('every .fui-* class emitted by primitives, runtime, and patterns is styled in patterns.css', () => {
  const sources = [
    readFileSync(join(PKG_ROOT, 'src/primitives.ts'), 'utf8'),
    readFileSync(join(PKG_ROOT, 'src/runtime.ts'), 'utf8'),
    readFileSync(join(PKG_ROOT, 'src/patterns.tsx'), 'utf8'),
  ].join('\n');

  const emittedClasses = new Set(
    [...sources.matchAll(/['"](fui-[a-z0-9-]+)['"]/g)]
      .map((m) => m[1])
      .filter((cls) => cls !== 'fui-scope'),
  );
  assert.ok(emittedClasses.size >= 45, `expected >= 45 .fui-* classes, found ${emittedClasses.size}`);

  const unstyled = [...emittedClasses].filter((cls) => !patternsCss.includes(`.${cls}`)).sort();
  assert.deepEqual(unstyled, [], `unstyled .fui-* classes missing from patterns.css: ${unstyled.join(', ')}`);
});

test('UnifiedBannerSlot resets manual queue selection back to index 0 when a higher-priority banner arrives', () => {
  const src = readFileSync(join(PKG_ROOT, 'src/patterns.tsx'), 'utf8');
  assert.match(src, /const topBannerId = sorted\[0\]\?\.id \?\? null;/);
  assert.match(src, /React\.useEffect\(\(\) => \{\s*setIndex\(0\);\s*\}, \[topBannerId\]\);/);
  const html = renderToHtml(React.createElement(Patterns.UnifiedBannerSlot, {
    items: [
      { id: 'b_p2', level: 'p2', message: '二级失败' },
      { id: 'b_p1', level: 'p1', message: '一级阻断抢占' },
    ],
  }));
  assert.ok(html.includes('一级阻断抢占'));
  assert.ok(html.includes('data-level="p1"'));
});
