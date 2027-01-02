---
name: implement-forge-integration
description: 实施 Heluo Forge 存量代码与工程设施变更：修改既有 @heluo/forge-* 插件、底座、桌面壳、services/（含 aihub-gate）、scripts/ 检查器守卫，或修复代码缺陷并补离线回归单测；从零新建随包插件用 add-forge-plugin，不用于成品实机验收或制包发版。
---

# Heluo Forge 插件与宿主实施

## 选定改动落点

- 新模块先核对设计准入并已在设计索引登记（[新增模块](../../../CONTRIBUTING.md#6-新增模块)）；改 `@heluo/forge-*` 前必读[插件规范](../../../docs/engineering/dsh-plugin-conventions.md)与对应模块设计。
- 桌面入口问题沿桌面壳、`heluo-desktop` profile 与内置 DSH 启动链定位首个行为偏差（[桌面壳设计](../../../docs/design/services/desktop-shell.md)）。
- 严禁在安装器、首启或插件 `apply` 主路径同步联网或安装外部 CLI/伴随包；非核心依赖走后台异步、用户主动唤起或按需加载，并补离线零调用单测（[插件规范 P12](../../../docs/engineering/dsh-plugin-conventions.md#312-p12-安装与启动主路径零额外阻塞)）。
- Host 状态变更定位唯一写入模块与直接调用方（[宿主结构约定](../../../docs/engineering/development-conventions.md#41-结构约定宿主按轴客户端按段)）；持久化迁移须在隔离旧版 profile 用合成数据验证保留、中断恢复与重试。
- 凭据与 SQLite 沿既有接口与所有权处理（[凭据接入](../../../packages/forge-core-iam/docs/credential-access.md) · [SQLite 验证](../../../docs/engineering/sqlite-storage-conventions.md#7-验证要求)）。
- 改 `ctx.tools.register(...)` 或随包 `packages/*/skills/*/SKILL.md` frontmatter 时，遵守[常驻上下文 FinOps 规范](../../../docs/engineering/resident-context-finops-conventions.md)：复用同一份 `./resident-context` 声明，保持冷热分层且不删除反面边界；单包快速检查 `node scripts/check-resident-context.mjs --pkg <包目录名>`（`CI=true` 禁 `--pkg`）。
- 改浏览器侧 UI 或 `packages/forge-ui` 时，遵守[插件统一 UI 框架规范](../../../docs/design/plugin-ui-framework.md)、[@heluo/forge-ui 接入指南](../../../packages/forge-ui/README.md)与 [AGENTS.md §3.2](../../../AGENTS.md#32-专项规范深潜入口)，同步[全局 UI 注册表](../../../scripts/lib/ui-registry.mjs)；新开会话走 `createSessionHandoffStore`（[插件规范 P13](../../../docs/engineering/dsh-plugin-conventions.md#313-p13-跨新会话保持右侧来源子页面定位与发送引导)），草稿预填走 `writeComposerDraft`（R7 不自动发送）。
- **独立服务与工程守卫（`services/*` / `scripts/check-*.mjs`）**：`services/market-index` 纯内存门禁核（`lib/gate-*.mjs`）严禁引入 `node:fs` 或 `node:child_process`；新增或修改检查器须遵守[插件规范 P9](../../../docs/engineering/dsh-plugin-conventions.md#39-p9-每条要求都要有一条会失败的判据)（变异反证 + 正反例单测）；新增代码读取 `docs/*.md` 时跑 `node scripts/ci/check-docs-lane-guard.mjs`，经审阅后同步 `scripts/ci/docs-lane-manifest.json`。
- **代码缺陷与单测修复**：按 [AGENTS.md §4.1](../../../AGENTS.md#41-缺陷修复与防回归) 先证同一回归用例在未修版本失败、修复后通过；涉及桌面端、安装态或 IAM 的用户运行态复测交接 [verify-app-regressions](../verify-app-regressions/SKILL.md)。

## 验证实际依赖

- 涉底座/扩展依赖时用隔离 Host 观察同 profile 装载、就绪及底座/会话不可用时的拒绝路径（[隔离 Host 回归](../../../tests/forge-enterprise-host.test.mjs) · [包体闭包](../../../docs/engineering/development-conventions.md#51-包体闭包检查)）。
- 按 [缺陷修复与防回归](../../../AGENTS.md#41-缺陷修复与防回归) 与 [验证流程](../../../AGENTS.md#71-阶梯式验证流程) 执行回归；涉及随包运行时、首启或系统交互时按 [verify-app-regressions](../verify-app-regressions/SKILL.md) 补成品实测。
- 默认启用或用户可见 UI 变更提交前须自检满足 [AGENTS.md §1](../../../AGENTS.md#1-工程定位与边界) 的开箱即用与 UI 零困扰红线。
- 工具/技能变更同步跑对应包 `test/resident-context.test.mjs`、`tests/resident-context-golden.test.mjs` 与全量 `pnpm run check:context`（改 `config/resident-context-budget.json` 或 `config/resident-context.baseline.json` 须经 `CODEOWNERS` 审批）。
- 改动 `packages/forge-ui` 时先重编静态内联下游 `lib/client.js`（`node packages/forge-plugin-mail/scripts/build.mjs`、`node packages/forge-plugin-meeting/scripts/build.mjs`），再跑 `node --run check:mail`、`node --run check:meeting`、TypeScript/生成物检查 `node --run check:skills-manager`（`forge-plugin-skills-manager` 仅测试引入 `@heluo/forge-ui/testing`，非内联下游）、`node --test packages/forge-ui/test/*.test.mjs tests/ui-registry.test.mjs` 及受影响插件的设计令牌单测（如 `packages/forge-plugin-mail/test/unit/design-tokens.test.mjs`）。
- 变更碎片、全量门禁与 PR 交付走 [prepare-forge-pr](../prepare-forge-pr/SKILL.md)。
