# `@heluo/forge-ui`

状态：可用

构建期静态 UI SDK，为小原 Work 全部 `@heluo/forge-*` 插件提供统一设计语言、双主题 WCAG 2.1 AA 语义令牌、DSH 原语适配、企业高阶模式组件、运行时辅助、共享 `esbuild` 构建预设与 8 项自动化门禁。

- **零运行时依赖**：仅作为各插件 `devDependencies`（`workspace:*`）在构建期静态内联并 Tree-Shake 进各插件单文件 `lib/client.js`，不声明 `dependencies`、`peerDependencies` 或 `dsh` 字段，不作为独立运行时插件发行。
- **规范来源**：[小原 Work 插件统一 UI 框架与公共组件规范](../../docs/design/plugin-ui-framework.md)（`CORP-DSH-DESIGN-043`）。

## 导出子路径

- `@heluo/forge-ui/tokens`：实测活跃 `--dsw-*` 令牌白名单、废弃名单、双模式真实色板与全局 `FUI_Z_INDEX`。
- `@heluo/forge-ui/tokens.css`：作用域 `.fui-scope, [data-fui-scope]` 下的 `--fui-*` 双主题语义令牌与 1x DPI 降级。
- `@heluo/forge-ui/primitives`：DSH `ui-primitives` 统一类型门面与离线降级。
- `@heluo/forge-ui/patterns` / `./patterns.css`：`PluginPageShell`、`SplitWorkbench`、`CanvasWorkbench`、`SubToolbar`、`FilterPopover`、`SideDrawer`、`UnifiedBannerSlot`、`WorkspaceState`、`CountText`、`StatusPill`、`AvatarBadge`、`C3ConfirmModal`、`SettingsCard`、`DiagnosticDrawer`、`SandboxedHtmlFrame`、`ComposerCapsule`、`QuickOverlay`。
- `@heluo/forge-ui/runtime`：`injectPluginStyles`、`detectHostTheme`、`useHostTheme`、`useModalFocus`、`useScopedHotkeys`、`createSingleErrorReader`、`PluginErrorBoundary`。
- `@heluo/forge-ui/build`：`DSH_PLATFORM_EXTERNALS`、`normalizeBuildOutput`、`rewriteWebkitBackdropFallback`、`collectThirdPartyNotices`、`buildPluginClientBundle`、`checkGeneratedArtifacts`。
- `@heluo/forge-ui/testing`：8 项可失败设计、对比度、生命周期与无障碍守卫。
