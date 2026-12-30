---
name: implement-forge-integration
description: 实现 Heluo Forge 的 DSH 插件或桌面宿主集成。用于变更既有扩展包、企业底座装配、员工身份门禁或随包运行时；从零接入一个插件用 add-forge-plugin；不用于缺陷回归取证、制包与发版。
---

# Heluo Forge 插件与宿主实施

## 选定改动落点

- 新模块先核对设计准入，确认已在设计索引登记。 [新增模块](../../../CONTRIBUTING.md#6-新增模块)
- 修改 `@heluo/forge-*` 插件时先读插件规范与对应模块设计。 [插件规范](../../../docs/engineering/dsh-plugin-conventions.md)
- 桌面入口的问题先沿桌面壳、`heluo-desktop` profile 和内置 DSH 的启动链定位第一处行为偏差。 [桌面壳设计](../../../docs/design/services/desktop-shell.md)
- 不得在安装器、首启或插件 `apply` 主路径中引入同步联网、外部 CLI 安装或伴随包安装等额外阻塞动作；可选或外部依赖走后台异步、用户主动唤起或使用时按需加载，并补离线零调用单测。 [插件规范 P12](../../../docs/engineering/dsh-plugin-conventions.md#312-p12-安装与启动主路径零额外阻塞)
- 变更 Host 状态时定位唯一写入模块和直接调用方，沿现有端口传递状态。 [宿主结构约定](../../../docs/engineering/development-conventions.md#41-结构约定宿主按轴客户端按段)
- 验证持久化迁移时，在隔离目录构造受影响的旧版 profile，使用合成数据检查保留、迁移中断后的恢复和重试。按契约验证回退。
- 凭据和 SQLite 变更沿既有接口与存储所有权处理。 [员工身份与凭据](../../../packages/forge-core-iam/docs/credential-access.md) · [SQLite 验证要求](../../../docs/engineering/sqlite-storage-conventions.md#7-验证要求)
- 变更 `ctx.tools.register(...)`、工具参数/描述或随包 `packages/*/skills/*/SKILL.md` frontmatter 时，遵守[常驻上下文 FinOps 规范](../../../docs/engineering/resident-context-finops-conventions.md)（`CORP-DSH-ENG-006`）：运行期复用同一份 `./resident-context` 声明，采用冷热分层（热层留触发条件、反面边界与最小强类型契约，长示例下沉正文），严禁 Schema 退化或删除反面边界；本地单包快速检查用 `node scripts/check-resident-context.mjs --pkg <包目录名>`（`CI=true` 禁止 `--pkg`，提交前跑全量 `pnpm run check:context`）。
- 变更插件浏览器侧 UI、设置分区、工作台、对话胶囊或修改 `packages/forge-ui` 时，遵守[插件统一 UI 框架规范](../../../docs/design/plugin-ui-framework.md)（`CORP-DSH-DESIGN-043`）、[产品 UI 设计规范](../../../docs/design/ui-design-guidelines.md)（`CORP-DSH-DESIGN-036`）与 [@heluo/forge-ui 接入指南](../../../packages/forge-ui/README.md)：`@heluo/forge-ui` 保持构建期 `devDependencies` 静态内联（零运行时耦合），槽位 `order`、配对图标与样式前缀同步[全局 UI 注册表](../../../scripts/lib/ui-registry.mjs)，右侧子页面新开会话走 `createSessionHandoffStore`（[插件规范 P13](../../../docs/engineering/dsh-plugin-conventions.md#313-p13-跨新会话保持右侧来源子页面定位与发送引导)），草稿写入走 `writeComposerDraft`（R7 不自动发送）。

## 验证实际依赖

- 涉及底座或扩展依赖时，核验清单、补丁层和发布归档中的精确版本。 [包体闭包检查](../../../docs/engineering/development-conventions.md#51-包体闭包检查)
- 用隔离 Host 观察同一 profile 的装载和就绪。 [隔离 Host 回归](../../../tests/forge-enterprise-host.test.mjs)
- 员工入口使用底座提供的当前 IAM 会话；验证底座或会话不可用时入口拒绝，且下游工具没有执行。
- 复用能观察用户动作的既有测试，按影响范围执行回归和提交前检查。 [缺陷修复与防回归](../../../AGENTS.md#41-缺陷修复与防回归) · [验证流程](../../../AGENTS.md#71-阶梯式验证流程)
- 用户或运维可感知的变更按 [changelog-entry](../changelog-entry/SKILL.md) 在 `changelog.d/` 留碎片；`pnpm check` 的 `check:pr` 会按工作区差异预检，不要等 CI 提醒。
- 涉及随包运行时、首启或系统交互时，补充对应架构的成品实测。 [回归与交付验收](../verify-app-regressions/SKILL.md)
- 修改涉及默认启用行为或用户可见 UI 入口时，提交前自检满足[平台化拓展指导纲领 §3 第 3 条](../../../docs/architecture/platform-extensibility-charter.md#3-核心边界原则存量平稳增量严控与插件市场优先)的**开箱即用与 UI 零困扰**红线；未达标项不得默认启用或暴露未就绪 UI，否则 Review 阶段按 P1 发 RC 拦截。
- 涉及工具声明或随包技能 frontmatter 变更时，同步运行对应包 `test/resident-context.test.mjs` 与 `tests/resident-context-golden.test.mjs`，确认 `runtimeSchemaHash === manifestSchemaHash`、无动态字符串且 `Baseline vs PR Delta <= 0`（调整 `config/resident-context-*.json` 须经 `.github/CODEOWNERS` 审批）。
- 涉及插件前端 UI 或 `packages/forge-ui` 改动时，同步重编静态内联 `@heluo/forge-ui` 的下游插件 `lib/client.js`，运行对应生成物与类型门禁（`node --run check:mail`、`node --run check:meeting`、`node --run check:skills-manager`）及 `node --test packages/forge-ui/test/*.test.mjs tests/ui-registry.test.mjs` 与受影响插件的 `test/design-tokens.test.mjs`。
