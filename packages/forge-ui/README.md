# `@heluo/forge-ui`

状态：可用

面向 **小原 Work** 全部 `@heluo/forge-*` 浏览器侧插件与 L3 市场独立插件的**零运行时依赖、构建期静态内联 UI SDK**。统一封装双主题 WCAG 2.1 AA 语义令牌、DSH 原生原语适配门面、企业级高阶工作台模式组件、跨会话与无障碍运行时辅助、宿主安全 JSX 运行时、`esbuild` 确定性单文件构建预设及 8 项可失败自动化设计门禁。

- **权威规范**：[小原 Work 插件统一 UI 框架与公共组件规范](../../docs/design/plugin-ui-framework.md)（`CORP-DSH-DESIGN-043`）、[小原 Work 产品 UI 设计规范](../../docs/design/ui-design-guidelines.md)（`CORP-DSH-DESIGN-036`）、[DSH 插件高阶规范](../../docs/engineering/dsh-plugin-conventions.md)（`CORP-DSH-ENG-003`）。
- **零运行时耦合红线（ADR-1 / ADR-3）**：本包仅作为各插件的 `devDependencies`（`"workspace:*"`）在构建期由 `esbuild` 静态内联并 Tree-Shake 进插件单文件 `lib/client.js`，**不声明 `dependencies`、`peerDependencies` 或 `dsh` 字段，不作为独立运行时插件发布**；宿主单例模块（如 `react`、`@deepseek-ai/dsh-client-ui-primitives`）保持运行期 `external` 消费，离线单测或无宿主预览环境自动回退到内置无障碍降级实现。
- **Agent 协作与路由入口**：见 [AGENTS.md §3.2 专项规范深潜入口](../../AGENTS.md#32-专项规范深潜入口)与 [§5 DSH 插件高阶规范](../../AGENTS.md#5-dsh-插件高阶规范)；需求规划、插件接入、集成修改与 PR 评审流程已联动 [plan-forge-change](../../.agents/skills/plan-forge-change/SKILL.md)、[add-forge-plugin](../../.agents/skills/add-forge-plugin/SKILL.md)、[implement-forge-integration](../../.agents/skills/implement-forge-integration/SKILL.md) 与 [review-forge-pr](../../.agents/skills/review-forge-pr/SKILL.md)。

## 子路径导出矩阵

| 导出子路径 | 类型与职责 | 核心导出项 |
| --- | --- | --- |
| `@heluo/forge-ui` | 顶层聚合入口 | 聚合重导出 `./tokens`、`./primitives`、`./runtime`、`./patterns` |
| `@heluo/forge-ui/tokens` | 令牌白名单与双主题色板真源 | `LIVE_DSW_TOKENS`、`DEPRECATED_DSW_TOKENS`、`FUI_SEMANTIC_TOKENS`、`DSH_LIGHT_PALETTE`、`DSH_DARK_PALETTE`、`DSH_PALETTES`、`FUI_Z_INDEX` |
| `@heluo/forge-ui/tokens.css` | 双主题 WCAG AA 语义令牌表 | 严格限定于 `.fui-scope, [data-fui-scope]` 作用域的 `--fui-*` 表面/磨砂玻璃/双主题折射边/微 2.5D 触感/文字/状态/头像/阴影/圆角/动效/排版令牌、`1.5dppx` 低分屏 `1px` 描边回退与作用域 `prefers-reduced-motion` |
| `@heluo/forge-ui/primitives` | DSH `ui-primitives` 类型门面与离线降级 | `Button`（含 `danger`）、`Input`、`Checkbox`、`Switch`、`InlineEditor`（内建 IME 保护）、`Tag`、`Pill`、`SegmentedControl`、`SegmentedTabs`、`StateDot`、`ConnectionIndicator`、`Modal`、`RiskConfirmation`、`Menu`、`MenuSurface`、`MenuGroup`、`Tooltip`、`HoverCard`、`HoverCardGroup`、`Toast`、`ImageLightbox`、`ZoomControls`、`DisclosureRow`、`MarkdownText`、`DetailDocument`、`CodeBlock`、`DiffBlock`、`JsonTree`、`PathLabel`、`FileTypeIcon`、`LinkIconMedium`、`ShortcutKeys`、`useModalLayer` |
| `@heluo/forge-ui/patterns` | 企业级高阶模式组件（S1–S6） | `PluginPageShell`、`SplitWorkbench`、`CanvasWorkbench`、`SubToolbar`、`FilterPopover`、`SideDrawer`、`UnifiedBannerSlot`、`WorkspaceState`、`SkeletonList`、`CountText`、`StatusPill`、`AvatarBadge`、`C3ConfirmModal`、`SettingsCard`、`DiagnosticDrawer`、`SandboxedHtmlFrame`、`ComposerCapsule`、`QuickOverlay`、`resolveQuickOverlayLayout`、`FloatingBatchBar`、`ActionToast`、`MetricInlineStrip` |
| `@heluo/forge-ui/patterns.css` | 模式组件与原语降级完整样式表 | 覆盖全部 `.fui-*` 模式与原语降级规则（容器查询断点、`corner-shape: round`、浮层零双边、`:focus-visible` 焦点环、`@media (hover: hover)` 与粗指针 `44px` 触控目标） |
| `@heluo/forge-ui/runtime` | 样式生命周期、主题、无障碍与会话桥 | `injectPluginStyles`、`detectHostTheme`、`useHostTheme`、`isImeEvent`、`useModalFocus`、`useAnimatedPresence`、`useFixedPopoverStyle`、`useInlineConfirm`、`RESERVED_HOST_COMBOS`、`useScopedHotkeys`、`createEscapeStack`、`useEscapeLayer`、`createSessionHandoffStore`（`P13`）、`writeComposerDraft`（`R7`）、`createSingleErrorReader`（`P5`）、`PluginErrorBoundary` |
| `@heluo/forge-ui/jsx-runtime` | 宿主安全 JSX 运行时 | `Fragment`、`jsx`、`jsxs`、`jsxDEV`（将静态子数组变参展开至宿主 `React.createElement`，不绑定 React 18/19 私有内部符号） |
| `@heluo/forge-ui/build` | 确定性 `esbuild` 打包与产物校验预设 | `DSH_PLATFORM_EXTERNALS`、`DEFAULT_JSX_RUNTIME_PATH`、`buildPluginClientBundle`、`normalizeBuildOutput`、`sanitizeBundledDigitRuns`、`rewriteWebkitBackdropFallback`、`collectThirdPartyNotices`、`publishStagedDir`、`checkGeneratedArtifacts` |
| `@heluo/forge-ui/testing` | 8 项可失败设计、对比度与无障碍守卫 | `assertLiveDswTokens`、`assertZeroBareColors`、`assertDualThemeWcagContrast`、`assertGeometryAndElevation`、`assertStyleLifecycleDisposal`、`assertHoverAndReducedMotion`、`assertAccessibilityAndIme`、`assertNoTechnicalJargon`、`runForgeUiDesignGuards`、`contrastRatio`、`parseCssAliases`、`resolveColorExpression` |

## 快速接入指南（复合插件双轨标准形态）

### 1. 声明构建期依赖（`package.json`）

仅写入 `devDependencies`，保持零运行时传递依赖：

```json
{
  "devDependencies": {
    "@heluo/forge-ui": "workspace:*",
    "esbuild": "0.25.0",
    "typescript": "5.9.3"
  }
}
```

### 2. 确定性客户端打包与生成物校验（`scripts/build.mjs` / `scripts/check-generated.mjs`）

`buildPluginClientBundle` 自动包裹 `window.__ModuleLoader__.load({ id, factory })`、注入 `-webkit-backdrop-filter` 字面量降级并归一化路径注释；设置 `jsxRuntimePath: true` 即可直接复用内置 `@heluo/forge-ui/jsx-runtime`，无需在插件内重复维护 `client-jsx-runtime.ts`：

```js
import { join } from 'node:path';
import {
  buildPluginClientBundle,
  collectThirdPartyNotices,
  publishStagedDir,
} from '@heluo/forge-ui/build';

export async function buildPlugin(outDir, root) {
  const result = await buildPluginClientBundle({
    root,
    pluginId: '@heluo/forge-plugin-example',
    entry: join(root, 'src/client.tsx'),
    outfile: join(outDir, 'client.js'),
    jsxRuntimePath: true,
    minifyWhitespace: true,
  });
  const notices = await collectThirdPartyNotices([result.metafile], root, '@heluo/forge-plugin-example');
  // 按需写入 join(outDir, 'THIRD-PARTY-NOTICES.txt')
}

await publishStagedDir({
  buildFn: (stageDir) => buildPlugin(stageDir, process.cwd()),
  targetDir: join(process.cwd(), 'lib'),
});
```

在 `scripts/check-generated.mjs` 中使用 `checkGeneratedArtifacts` 校验源码与跟踪产物 SHA-256 一致：

```js
import { join } from 'node:path';
import { checkGeneratedArtifacts } from '@heluo/forge-ui/build';
import { buildPlugin, packageRoot } from './build.mjs';

await checkGeneratedArtifacts({
  buildFn: (dir) => buildPlugin(dir, packageRoot),
  trackedDir: join(packageRoot, 'lib'),
  label: '@heluo/forge-plugin-example',
});
```

### 3. 客户端装配、作用域样式与 P13 / R7 协议（`src/client.tsx`）

```tsx
import * as React from 'react';
import fuiTokensCss from '@heluo/forge-ui/tokens.css';
import fuiPatternsCss from '@heluo/forge-ui/patterns.css';
import {
  createSessionHandoffStore,
  injectPluginStyles,
  writeComposerDraft,
} from '@heluo/forge-ui/runtime';
import { PluginPageShell, SplitWorkbench, WorkspaceState } from '@heluo/forge-ui/patterns';
import pluginCss from './styles.css';

// P13：跨新会话通用保留右侧工作台来源子页面路由与发送前提示载荷
export const sessionHandoff = createSessionHandoffStore<{
  subview: string;
  targetId?: string;
  pendingSendHint?: boolean;
}>();

export function apply(ctx: { slots?: any; effect?: (fn: () => () => void) => void }) {
  ctx.effect?.(() => {
    const disposeStyle = injectPluginStyles(
      '@heluo/forge-plugin-example',
      '@heluo/forge-plugin-example/client.css',
      [fuiTokensCss, fuiPatternsCss, pluginCss].join('\n'),
    );
    return () => disposeStyle?.();
  });
}

// R7：仅预填对话输入框草稿或回退剪贴板，绝不自动提交发送
export async function prefillPrompt(face: unknown, prompt: string) {
  return writeComposerDraft(face as any, prompt, { whenDraftExists: 'replace' });
}

export function ExampleView() {
  return (
    <PluginPageShell title="示例工作台">
      <SplitWorkbench
        list={<WorkspaceState kind="loading" title="正在加载列表" />}
        detail={<WorkspaceState kind="empty" title="请选择左侧条目" />}
      />
    </PluginPageShell>
  );
}
```

### 4. 接入 8 项自动化 UI 门禁（`test/design-tokens.test.mjs`）

可单独调用各守卫断言，或使用 `runForgeUiDesignGuards` 一次性执行全部 8 项规范校验：

```js
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runForgeUiDesignGuards } from '@heluo/forge-ui/testing';

test('plugin UI satisfies CORP-DSH-DESIGN-043 eight guards', () => {
  const tokensCss = readFileSync(new URL('../node_modules/@heluo/forge-ui/src/tokens.css', import.meta.url), 'utf8');
  const ownCss = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
  const clientSrc = readFileSync(new URL('../src/client.tsx', import.meta.url), 'utf8');

  runForgeUiDesignGuards({
    css: `${tokensCss}\n${ownCss}`,
    sources: [clientSrc],
    copyTexts: ['示例工作台已连接'],
    contrastChecks: [
      { name: 'primary ink on base', fg: 'var(--fui-ink-primary)', bg: 'var(--fui-surface-base)' },
    ],
    geometryOptions: { banCustomScrollbar: true, maxFontWeight: 500 },
  });
});
```

## 六大原生载体（S1–S6）组件映射与设计铁律

| 载体类型 | 推荐组合组件与运行时原语 | 关键红线约束 |
| --- | --- | --- |
| **S1 全幅主工作台** | `PluginPageShell` + `SplitWorkbench` / `CanvasWorkbench` + `SubToolbar` + `UnifiedBannerSlot` + `FloatingBatchBar` | 根容器使用 `height: 100%; min-height: 0; container-type: inline-size`（严禁 `100vw` / `100vh` / `100dvh`）；窄屏 `< 920px` 自动单栏钻取，`< 820px` 分诊栏自动降级 `SideDrawer` |
| **S2 右侧停靠面板** | `SideDrawer` + `SegmentedTabs` + `WorkspaceState` + `createSessionHandoffStore`（`P13`） | 复用宿主 `DockKit`，不自建第二条右侧栏；触发「开启新会话」时必经 `createSessionHandoffStore` 通用保留来源子页面路由 |
| **S3 设置分区与卡片** | `SettingsCard` + `DiagnosticDrawer` + `Switch` / `Input(readOnly)` / `InlineEditor` | 在 [`scripts/lib/ui-registry.mjs`](../../scripts/lib/ui-registry.mjs) 登记唯一 `order` 与配对图标；主视图不暴露内部协议词，排查细节收进 `DiagnosticDrawer` |
| **S4 对话轻交互入口** | `ComposerCapsule` + `QuickOverlay` + `resolveQuickOverlayLayout` + `writeComposerDraft`（`R7`） | 零 DOM 爬虫；三档高度预算（`normal >= 680` / `compact >= 520` / `minimal < 520`）；严禁抢占 `@`、`/`、`Mod+K`、`Mod+B`；草稿预填绝不自动发送 |
| **S5 对话流内嵌卡片** | `StatusPill` + `AvatarBadge` + `CountText` + `MetricInlineStrip` + `DisclosureRow` | 紧凑单列零横向溢出；`CountText` 对 `null`/`undefined` 诚实展示「数量未知」，`MetricInlineStrip` 避免全 `0` 大统计卡 |
| **S6 瞬态层与高危审批** | `C3ConfirmModal` + `ActionToast` + `useModalFocus` + `createEscapeStack` | `C3ConfirmModal` 完整呈现动作/影响范围/目标/确认人且初始聚焦「取消」；`ActionToast` 严禁对 `pending` 态弹出；模态与浮层支持 5 层 `Esc` 退栈 |

## 本地开发与验证

```sh
# 运行包内令牌对比度、运行时钩子、原语/模式 SSR 与构建守卫测试
node --test packages/forge-ui/test/*.test.mjs

# 运行严格 TypeScript 与 .d.ts 声明校验
node packages/forge-plugin-mail/node_modules/typescript/bin/tsc --noEmit -p packages/forge-ui/tsconfig.json

# 修改本包后，同步重编静态内联它的下游插件并校验生成物与全局 UI 注册表
node packages/forge-plugin-mail/scripts/build.mjs
node packages/forge-plugin-meeting/scripts/build.mjs
node --run check:mail && node --run check:meeting
node --test tests/ui-registry.test.mjs
```
