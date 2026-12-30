# 小原 Work 插件统一 UI 框架实施方案

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-PLAN-054 |
| 文档名称 | 小原 Work 插件统一 UI 框架实施方案 |
| 版本 | V1.1.0 |
| 文档状态 | 生效 |
| 密级 | — |
| 编制 | 平台组（代拟） |
| 负责 | 平台组 |
| 审核 | 待定 |
| 批准 | 待定 |
| 确认人 | 项目负责人（当前用户） |
| 确认日期 | 2026-12-29 |
| 确认事项 | 批准按 Phase 0–3 分阶段落地 `@heluo/forge-ui`、全仓 UI 注册表、`@heluo/forge-plugin-mail` 1 号标杆接入与存量高危 UI 债清偿 |
| 适用范围 | `packages/forge-ui`、`scripts/lib/ui-registry.mjs`、`packages/forge-plugin-{mail,meeting}`、`AGENTS.md` / `.agents/skills/*` 路由门禁及存量含前端 UI 的重点插件整改（跟踪 #884、#1445） |
| 最后更新 | 2026-12-30 |
| 门禁 | 每个 Phase 完成须通过受影响包单测、`DSH_INSTALL_REHEARSAL=0 pnpm check` 与提交验签；实机亮/暗双模式视觉走查在桌面制品环节补齐证据 |

> 编制依据：基于 [插件统一 UI 框架与公共组件规范](../design/plugin-ui-framework.md)（`CORP-DSH-DESIGN-043`）及 2026-12-29 项目负责人确认的 4 项架构决策（ADR-1 至 ADR-4）。
>
> 关联文档：[插件统一 UI 框架与公共组件规范](../design/plugin-ui-framework.md)（`CORP-DSH-DESIGN-043`）、[产品 UI 设计规范](../design/ui-design-guidelines.md)（`CORP-DSH-DESIGN-036 V2.0.0`）、[DSH 插件高阶规范](../engineering/dsh-plugin-conventions.md)（`CORP-DSH-ENG-003 V1.1.0`）、[平台化拓展指导纲领](../architecture/platform-extensibility-charter.md)（`CORP-DSH-ARCH-011`）。

## 1. 分阶段执行矩阵

严格遵守 `CORP-DSH-ARCH-011` 存量平稳棘轮原则：不重写稳定基线业务流程，按风险与收益分 4 个阶段推进。

| 阶段 | 核心交付 | 影响范围 | 准出验收 |
|---|---|---|---|
| **Phase 0：治理与止血** | 1. 升级 `CORP-DSH-DESIGN-036` 至 V2.0.0、修订 `CORP-DSH-ENG-003` P1（V1.1.0）、新增 `CORP-DSH-DESIGN-043`；<br>2. 落地 `scripts/lib/ui-registry.mjs` + `tests/ui-registry.test.mjs`；<br>3. 修复两处 `settings.section` `order` 撞号（`forge-experts: 25→26` 并补图标、`forge-docs: 60→56`）；<br>4. 修复 5 处 `<style>` 永久泄漏（`experts` ×1、`devops-workbench` ×1、`skills-manager` ×3） | `docs/`、`scripts/lib/ui-registry.mjs`、`tests/ui-registry.test.mjs`、`packages/forge-plugin-{experts,wps,devops-workbench,skills-manager}` | `check:docs`、`check:repo`、`check:skills-manager`、`tests/ui-registry.test.mjs`（含变异反证）与全量 `pnpm check` 全绿 |
| **Phase 1：SDK 建设、完备化与双标杆收敛（已完成，#1445）** | 1. 建成并完善零运行时依赖构建期 SDK `packages/forge-ui`（18 个高阶模式 100% `.fui-*` 样式闭合、`FUI_SEMANTIC_TOKENS` 1:1 校验、`P13` `createSessionHandoffStore`、`R7` `writeComposerDraft`、5 层 `Esc` 退栈、`./jsx-runtime`、CSS TypeScript 声明、`publishStagedDir`、穿透嵌套子清单的 `collectThirdPartyNotices` 及 `runForgeUiDesignGuards`）；<br>2. 将 `@heluo/forge-plugin-mail` 与 `@heluo/forge-plugin-meeting` 双标杆全量收敛至共享 `@heluo/forge-ui/build` 与 `./jsx-runtime`（移除私有 JSX shim 与重复许可证脚本）；<br>3. 打通 `AGENTS.md`（V1.52）与四项项目技能双向路由及 `tests/skills-standard.test.mjs` P9 静态门禁 | `packages/forge-ui/`、`packages/forge-plugin-{mail,meeting}/`、`AGENTS.md`、`.agents/skills/*`、`docs/design/` | `forge-ui` 23+ 单测与 `tsc --noEmit` 全绿、`check:mail`/`check:meeting`/`check:skills` 全绿、`check:tarballs` 零传递依赖、全量 `pnpm check` 全绿 |
| **Phase 2：存量高危 UI 债清偿** | 1. `forge-core-iam`：修 `font-size: var(--dsw-font-xxs-12)` / `--dsw-font-xxs-11` / `--dsw-alias-state-warning-primary`、清 `interactionStyles` 裸色、补 `corner-shape: round` 与 Onboarding 焦点圈定；<br>2. `forge-plugin-experts`：清理 10 个伪造/废弃 Token 与裸色、补 `1x` DPI 与 `corner-shape: round`、接入 `design-tokens.test.mjs`；<br>3. `forge-plugin-skills-manager`：修复 `client-jsx-runtime.ts` 数组 children 与 `jsxDEV`、清理硬编码色与废弃 `--dsw-alias-brand-primary`、重建 `lib/client.js`、接入 `design-tokens.test.mjs`；<br>4. `forge-plugin-xiaoyuan`：用应用内无障碍确认弹窗替代 `window.confirm()`、补 `prefers-reduced-motion` 与 `1x` DPI；<br>5. `forge-plugin-wps`：修复 `.hfd-set-skeleton` 浅色不可见、补 `1x` DPI、接入 `design-tokens.test.mjs` | `packages/forge-core-iam`、`packages/forge-plugin-{experts,skills-manager,xiaoyuan,wps}`、`changelog.d/` | 受影响包单测 + 新增 `design-tokens.test.mjs` 全绿、`tests/ui-contract.test.mjs` 与 `tests/engineering-design-tokens.test.mjs` 全绿、全量 `pnpm check` 与提交验签通过 |
| **Phase 3：后续演进（另期）** | 1. `@heluo/forge-plugin-devops-workbench` 渐进拆分接入 `@heluo/forge-ui`；<br>2. `@heluo/forge-plugin-mail` Stage 1.5 直接装配 `ComposerCapsule` + `QuickOverlay`；<br>3. 将 `@heluo/forge-ui` 与 8 项门禁纳入 `xy-cli init --level L3` 脚手架 | 后续独立 PR | 随对应 Milestone 单独验收 |

## 2. 风险、约束与回滚策略

- **依赖闭包与零传递依赖**：`@heluo/forge-ui` 不声明 `dependencies`、`peerDependencies` 与 `dsh` 字段，消费者仅将其写入 `devDependencies` 并由 `esbuild` 静态内联。`scripts/check-bundle-tarballs.mjs` 在每次 `pnpm check` 中校验闭包。
- **结构守卫与单文件契约**：修改 `forge-core-iam/client.js` 严格遵守其 `// §N` 符号归属守卫（CSS 仅在 `§2`，逻辑归位所属段），修改 `forge-plugin-skills-manager` 同步重建产物并验证 `check:skills-manager`。
- **DSH 版本单一真源**：`packages/forge-ui/src/` 下严禁硬编码 DSH 版本号，通过 `scripts/dsh-version.mjs check` 守护。
- **离线验证与实机验收边界**：本计划各阶段离线单测、静态守卫与 WCAG 2.1 AA 数学对比度校验可在本机闭环；真实桌面端亮/暗双模式渲染、macOS/Windows 窗口安全区与 `1x` 屏虚化效果仍须在构建出桌面制品后补齐实机视觉走查记录。
- **回滚策略**：各阶段按独立本地提交（docs → Phase 0 → Phase 1 → Phase 2）组织，出现问题可按提交粒度无损 `git revert`，不影响既有 `feat/1311-mail-workbench-dual-theme` 提交。
