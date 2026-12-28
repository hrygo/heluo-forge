建立插件统一 UI 框架与公共组件规范（`CORP-DSH-DESIGN-043`）及构建期静态 SDK `@heluo/forge-ui`，同步落地全局静态 UI 登记表、标杆迁移与存量高风险 UI 债务治理（关联 issue #884）。

- 新增 `@heluo/forge-ui`（`devDependencies` 零运行时依赖）：提供 `--fui-*` 双主题 WCAG 2.1 AA 语义令牌、DSH `ui-primitives` 统一门面与降级、14 个企业级高阶模式组件、运行时辅助、共享 `esbuild` 构建预设及 8 项自动化设计守卫。
- 新增 `scripts/lib/ui-registry.mjs` 与 `tests/ui-registry.test.mjs`，登记全部 13 个带 UI 插件包的槽位顺序、图标覆盖、CSS 前缀与 `<style>` 清理生命周期。
- 修复 `forge-experts` 与 `forge-docs` 两处设置侧栏 `order` 冲突（`25→26` 并补齐侧栏图标、`60→56`），修复 `experts`、`devops-workbench`、`skills-manager` 共 5 处 `<style>` 永久泄漏。
- 将 `@heluo/forge-plugin-mail` 迁移为首个消费 `@heluo/forge-ui` 的标杆插件，复用构建预设、双主题运行态、焦点圈定、错误边界、`AvatarBadge`、`CountText` 与共享守卫。
- 治理 `forge-core-iam`、`forge-plugin-experts`、`forge-plugin-skills-manager`、`forge-plugin-xiaoyuan` 与 `forge-plugin-wps` 的存量高风险 UI 债务（废弃 Token、裸色值、`font-size` 简写误用、骨架屏层色、`corner-shape: round`、原生 `window.confirm` 替换为页面内无障碍确认对话框、引导弹窗焦点恢复、JSX 运行时数组展开与 `jsxDEV` 导出）。
