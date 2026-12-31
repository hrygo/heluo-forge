---
name: implement-forge-integration
description: 实现 Heluo Forge 的 DSH 插件或桌面宿主集成。用于变更既有扩展包、企业底座装配、员工身份门禁或随包运行时；从零接入一个插件用 add-forge-plugin；不用于缺陷回归取证、制包与发版。
---

# Heluo Forge 插件与宿主实施

## 选定改动落点

- 新模块先核对设计准入并已在设计索引登记（[新增模块](../../../CONTRIBUTING.md#6-新增模块)）；改 `@heluo/forge-*` 前必读[插件规范](../../../docs/engineering/dsh-plugin-conventions.md)与对应模块设计。
- 桌面入口问题沿桌面壳、`heluo-desktop` profile 与内置 DSH 启动链定位首个行为偏差（[桌面壳设计](../../../docs/design/services/desktop-shell.md)）。
- 严禁在安装器、首启或插件 `apply` 主路径同步联网或安装外部 CLI/伴随包；非核心依赖走后台异步、用户主动唤起或按需加载，并补离线零调用单测（[插件规范 P12](../../../docs/engineering/dsh-plugin-conventions.md#312-p12-安装与启动主路径零额外阻塞)）。
- Host 状态变更定位唯一写入模块与直接调用方（[宿主结构约定](../../../docs/engineering/development-conventions.md#41-结构约定宿主按轴客户端按段)）；持久化迁移须在隔离旧版 profile 用合成数据验证保留、中断恢复与重试。
- 凭据与 SQLite 沿既有接口与所有权处理（[凭据接入](../../../packages/forge-core-iam/docs/credential-access.md) · [SQLite 验证](../../../docs/engineering/sqlite-storage-conventions.md#7-验证要求)）。
- 改 `ctx.tools.register(...)` 或随包 `packages/*/skills/*/SKILL.md` frontmatter 时，遵守[常驻上下文 FinOps 规范](../../../docs/engineering/resident-context-finops-conventions.md)：复用同一份 `./resident-context` 声明，保持冷热分层且不删除反面边界；单包快速检查 `node scripts/check-resident-context.mjs --pkg <包目录名>`（`CI=true` 禁 `--pkg`）。
- 改浏览器侧 UI 或 `packages/forge-ui` 时，遵守[插件统一 UI 框架规范](../../../docs/design/plugin-ui-framework.md)、[产品 UI 设计规范](../../../docs/design/ui-design-guidelines.md)与 [@heluo/forge-ui 接入指南](../../../packages/forge-ui/README.md)，同步[全局 UI 注册表](../../../scripts/lib/ui-registry.mjs)；新开会话走 `createSessionHandoffStore`（[插件规范 P13](../../../docs/engineering/dsh-plugin-conventions.md#313-p13-跨新会话保持右侧来源子页面定位与发送引导)），草稿预填走 `writeComposerDraft`（R7 不自动发送）。

## 验证实际依赖

- 涉底座/扩展依赖时用隔离 Host 观察同 profile 装载、就绪及底座/会话不可用时的拒绝路径（[隔离 Host 回归](../../../tests/forge-enterprise-host.test.mjs) · [包体闭包](../../../docs/engineering/development-conventions.md#51-包体闭包检查)）。
- 按 [缺陷修复与防回归](../../../AGENTS.md#41-缺陷修复与防回归) 与 [验证流程](../../../AGENTS.md#71-阶梯式验证流程) 执行回归；涉及随包运行时、首启或系统交互时按 [verify-app-regressions](../verify-app-regressions/SKILL.md) 补成品实测。
- 默认启用或用户可见 UI 变更提交前须自检满足[纲领 §3 第 3 条](../../../docs/architecture/platform-extensibility-charter.md#3-核心边界原则存量平稳增量严控与插件市场优先)开箱即用与 UI 零困扰红线。
- 工具/技能变更同步跑对应包 `test/resident-context.test.mjs`、`tests/resident-context-golden.test.mjs` 与全量 `pnpm run check:context`（改 `config/resident-context-budget.json` 或 `config/resident-context.baseline.json` 须经 `CODEOWNERS` 审批）。
- 改动 `packages/forge-ui` 时先重编静态内联下游 `lib/client.js`（`node packages/forge-plugin-mail/scripts/build.mjs`、`node packages/forge-plugin-meeting/scripts/build.mjs`），再跑 `node --run check:mail`、`node --run check:meeting`、TypeScript/生成物检查 `node --run check:skills-manager`（`forge-plugin-skills-manager` 仅测试引入 `@heluo/forge-ui/testing`，非内联下游）、`node --test packages/forge-ui/test/*.test.mjs tests/ui-registry.test.mjs` 及受影响插件的设计令牌单测（如 `packages/forge-plugin-mail/test/unit/design-tokens.test.mjs`）。
- 用户或运维可见变更按 [changelog-entry](../changelog-entry/SKILL.md) 写 `changelog.d/` 碎片。
