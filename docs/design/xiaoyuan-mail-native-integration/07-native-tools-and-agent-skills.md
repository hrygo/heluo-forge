# 模块 7：DSH 原生工具集、随包 Agent Skill 与 Zy-Mail CLI 剪裁（Stage 4）

## 文档信息

| 项 | 内容 |
| --- | --- |
| 文档编号 | CORP-DSH-DESIGN-040G |
| 文档名称 | 模块 7：DSH 原生工具集、随包 Agent Skill 与 Zy-Mail CLI 剪裁（Stage 4） |
| 版本 | V1.0.2 |
| 文档状态 | 评审稿 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 负责 | DSH 平台组 |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2027-01-01 |
| 目标运行时 | 小原 Work（DSH 版本锚定仓库根目录 `.dsh-version`） |
| 门禁 | 现行契约已收敛为 **7 个严格只读原生工具**（`CORP-DSH-ENG-006` 常驻上下文 `779 / 1000` tokens）+ 人类点击 UI 独占写回 + 冷热分层随包 `xiaoyuan-mail` Skill + 旧 `dsh-mail`（`zymail`）冲突阻断；全部实现已在 `origin/alpha` 通过离线单测与 `check:context`；`040G-Q2`/`Q7` 与 `Q3` 已由项目负责人确认（2027-01-01），真实桌面宿主卡片渲染核验（`040G-Q1`）仍待核验。 |
| 模块状态 | 离线实现、单测与常驻上下文门禁通过（企业实机与桌面宿主待验） |

> **编制依据**：主设计[小原邮件（Zy-Mail）DSH 原生集成与重构规划方案](../xiaoyuan-mail-native-integration.md)（`CORP-DSH-DESIGN-040`）、Stage 1 实施合同[模块 8](08-v1-implementation-contract.md)（`CORP-DSH-DESIGN-040H`）、[DSH 插件高阶规范](../../engineering/dsh-plugin-conventions.md)、[常驻上下文 FinOps 规范](../../engineering/resident-context-finops-conventions.md)（`CORP-DSH-ENG-006`）、`@heluo/forge-plugin-mail` 的 `src/tools.mjs` / `src/resident-context.mjs` / `src/skill.mjs` / `skills/xiaoyuan-mail/` 源码，以及上游 Zy-Mail `command-catalog.js`（55 个顶层命令）处置盘点。

## 1. 阶段定位与安全架构决策

### 1.1 现行收敛契约：7 个严格只读工具 + UI 独占写回

`@heluo/forge-plugin-mail` 采用最小权限与零模型越权架构：

1. **只读原生工具面（零写工具暴露）**：仅注册 `MAIL_TOOL_NAMES` 定义的 **7 个严格只读原生工具**；不注册任何写草稿、发信、审批、撤回、删除、改待办、改知识、改规则或批量导出企业 OAB 的工具。从物理依赖层彻底消除模型写越权以及 `forge-policy` 全局工具 `contentGate` 与邮件 `SendGate` DLP 的双重确认冲突。
2. **写操作 UI 独占人工确认**：写信、回复、附件预览下载、发送审批、发后撤回、待办/知识/优先级规则/承诺回执/自定义模板修改全部经对话卡片（`tool.call.toolview`）、快捷浮窗、右侧栏或小原邮件工作台由员工显式点击完成，所有外发动作仍受 Host 唯一 `SendGate` 管控。
3. **零前置一键登录引导**：工具被调用且员工尚未连接企业邮箱、会话过期或账号归属不匹配时，直接返回 `status: 'needs_user_action'` 与 `presentationMeta.kind = 'mail-auth-required'`，由 `conversation.chat.turnTail` 自动弹出「连接小原邮件」一键登录引导卡；引导卡零服务器地址/密码手工配置负担。
4. **实时 IAM Fail-Closed 与 `ContextEgressGate`**：每次工具执行前调用 `resolveLiveIamAccount()` 实时核验（未就绪立即返 `IAM_DENIED`）；`forge_mail_read_context` 返回正文前统一经 `evaluateContextEgress`（`spam_state === 'clean'`、剥离 Bidi、`16384` UTF-16 上限、`ctx.policy.scanContent` fail-closed）。
5. **常驻上下文预算单一真源**：`src/resident-context.mjs` 的 `describeResidentContext()` 直接消费 `buildMailTools({})` 定义，经 `pnpm run check:context` 离线计量：7 工具 + `xiaoyuan-mail` Skill `SKILL.md` frontmatter 合计 **`779 / 1000` tokens**（`forge_mail_search: 149`、`forge_mail_knowledge: 106`、`forge_mail_todos: 103`、`forge_mail_briefing: 96`、`forge_mail_read_context: 95`、`xiaoyuan-mail: 79`、`forge_mail_status: 77`、`forge_mail_today: 74`），零参数唯一性告警。
6. **旧 `dsh-mail`（`zymail` 服务）冲突阻断**：`src/index.mjs` 在 `mountTools` 与 `mountSkill` 前检查 `!mailConfig || resolveLegacyConflict().detected`（探测旧 `zymail` 服务或测试钩子）；一旦命中冲突立即跳过原生工具与随包 Skill 注册并提示用户停用旧插件，绝不静默删用户文件。

### 1.2 分层原则（MECE / DRY / SOLID）

- **Host 领域服务**：唯一实现邮件读取、检索、晨报、待办、承诺、知识、规则与模板规则；UI 路由与 7 个只读工具复用同一领域层。
- **Agent 工具适配层**：位于 `packages/forge-plugin-mail/src/tools.mjs`，仅接收只读窄依赖（`db`、`authController`、`resolveIdentity`、`getPolicy`、`getDevopsWorkbench`、`getGiteeAdapter`、`getMailConfig`、`getTransport`、`ensureBinding`、`clock`），物理隔离发送/审批/撤回授权用例。
- **随包 Agent Skill**：位于 `packages/forge-plugin-mail/skills/xiaoyuan-mail/`，仅负责零前置引导、工具选择顺序、安全边界提示与冷层参考路由，绝不以提示词替代 Host 安全门禁。

## 2. Zy-Mail CLI 55 个顶层命令处置矩阵

| 处置 | 上游顶层命令 | 原生重构归属 |
| --- | --- | --- |
| **A. 只读查询收口为原生工具；写操作收口为 UI 独占** | `query`、`mail`、`context`、`draft`、`contacts`、`template`、`knowledge`、`todo`、`recall` | 只读能力收口为 §3 的 7 个只读 `forge_mail_*` 工具（含可选 `includeTemplates`）；草稿编辑、发信审批、撤回确认、联系人绑定、待办/知识/模板写入全面收口为 Host API + UI 独占人工确认，不暴露任何模型写工具或 OAB 批量导出工具 |
| **B. 转为 Host 内部服务（不暴露工具）** | `webui-sync`、`sync-threads`、`sync-read-state`、`search-index`、`topic`、`situation`、`attachment`、`doctor`、`identity`、`sync-contacts` | 同步、索引、附件控制、诊断与低频 OAB 只读同步归口 Host 内部服务（`identity` 由 `ctx.iam` 接管），不向模型暴露批量目录或同步命令 |
| **C. 由独立原生模块重构** | `daily-workflow`、`daily` | 由 [模块 10](10-native-daily-briefing.md) 原生每日晨报承接（剥离 Obsidian/飞书与旧 CLI），并通过 `forge_mail_briefing` 提供只读摘要 |
| **D. 彻底摒弃** | `policy`、`patrol`、`install`、`update`、`onboard`、`setup`、`configure`、`migrate`、`migration`、`login`、`keepalive`、`send-feishu`、`patrol-card`、`send`、`init`、`fetch`、`fetch-sent`、`mechanical`、`deploy`、`pipeline`、`backfill`、`backfill-threads`、`backfill-images`、`backfill-attachments`、`sync-tasks`、`normalize-dates`、`build-contacts`、`extract`、`digest`、`webui`、`capabilities`、`help`、`schema`、`version` | 认证、安装与策略归口 DSH 底座与 `forge-policy`；彻底摒弃外部通知、历史回补与单步直发命令 |

## 3. DSH Native Tools 契约（7 个只读工具）

### 3.1 工具清单、参数与 `presentationMeta`

全部工具定义 `additionalProperties: false`、`output.schema = { type: 'object' }`，且**权限全部为严格只读 `R`**；未连接邮箱时统一由 `authMetaOf` 产出 `mail-auth-required`（或错误态 `mail-error`）。

| 序号 | 工具名 | 关键参数 | `presentationMeta.kind` | 返回摘要与安全禁止项 |
| --- | --- | --- | --- | --- |
| 1 | `forge_mail_status` | 无 | `mail-status` | 返回连接状态、规范邮箱、`webmailHost`、未读/草稿/待发/待回执计数、是否已设签名与 `peers` 可用性；不触发任何写操作 |
| 2 | `forge_mail_today` | 无 | `mail-today` | 返回今日聚焦三视图计数（`today` / `waiting` / `following`）、最多 `10` 封 P0/P1 来信（卡片 `presentationMeta.items` 截断为前 `5` 封，含 `replied`）与前 `5` 项临期外发承诺；排除 `spam`/`unknown` |
| 3 | `forge_mail_search` | `q?`、`scope?`（`all\|mail\|todo\|knowledge`）、`priority?`、`direction?`、`hasAttachment?`、`unreadOnly?`、`sender?`、`limit?`（1–20） | `mail-search` | 检索 `clean` 邮件、待办与**仅 `confirmed` 知识卡片**；强制 `includeBodyExcerpt: false`，不返正文全量、草稿或非 `clean` 邮件 |
| 4 | `forge_mail_read_context` | `messageId`（必填）、`includeThread?` | `mail-context` | 经 `ContextEgressGate` 校验后返回单封或同线索（可选按需水合最多 3 封邻近信件）纯文本、`replied`、附件元数据、`recallStatus`、`entities`、`senderDomain`、`peers` 与晨报研判；严禁返附件字节、本机路径、原始 HTML 或 `spam`/`unknown` |
| 5 | `forge_mail_briefing` | `sinceHours?`（1–168） | `mail-briefing` | 不传 `sinceHours` 时优先读取最新已持久化批次（否则实时确定性预览，零 LLM 调用）；传入时返回窗口预览；排除非 `clean` 邮件 |
| 6 | `forge_mail_todos` | `status?`（`all\|open\|waiting\|done\|dismissed`）、`limit?`（1–50） | `mail-todos` | 列出邮件关联待办（含 `waiting` 等待桶字段）；只读查询，变更须前往工作台 |
| 7 | `forge_mail_knowledge` | `limit?`（1–50）、`includeTemplates?` | `mail-knowledge` | 仅列出 `status = 'confirmed'` 的知识卡片、优先级规则摘要及可选办公模板（内置 + 自定义）；严禁返 `draft` 知识或执行脚本 |

### 3.2 授权边界与物理隔离

- **无写权限设计**：工具上下文不注入任何发信、审批、撤回、待办写、知识写、规则写或联系人绑定写用例；`send_commit`、`approve`、`recall_commit`、`draft_write`、`contacts_export` 等工具均不存在。
- **人类点击 UI 写回**：当员工要求写信、回复、附件预览下载、发后撤回、发送审批、调整优先级规则、确认/免回回执或维护自定义模板时，Skill 与工具引导其通过对话卡片动作按钮、三区快捷浮窗、右侧栏或左侧「小原邮件」工作台完成人工确认。
- **安全失败语义（Fail-Closed）**：
  - 实时 IAM 未就绪 → `{ ok: false, status: 'blocked', code: 'IAM_DENIED' }`。
  - 邮箱未连接 / 会话过期 / 账号错绑 → `{ ok: false, status: 'needs_user_action', code: 'MAIL_NOT_LOGGED_IN' | 'SESSION_EXPIRED' | 'MAIL_ACCOUNT_MISMATCH' | 'MAIL_AUTHORIZING' | 'MAIL_UNAVAILABLE' }`。
  - `ContextEgressGate` 命中规则或不可用 → `DLP_CONFIRM_REQUIRED`（`needs_user_action`）、`DLP_BLOCKED`（`blocked`）或 `SAFETY_UNAVAILABLE`（`blocked`）。

### 3.3 结果信封与 `presentationMeta` 结构

成功响应统一为 `{ ok: true, ...data }`；阻断/待操作响应统一为：

```json
{
  "ok": false,
  "status": "needs_user_action | blocked",
  "code": "IAM_DENIED | MAIL_NOT_LOGGED_IN | SESSION_EXPIRED | MAIL_ACCOUNT_MISMATCH | MAIL_AUTHORIZING | MAIL_UNAVAILABLE | INVALID_INPUT | NOT_FOUND | DLP_CONFIRM_REQUIRED | DLP_BLOCKED | SAFETY_UNAVAILABLE",
  "message": "面向用户的简洁中文说明"
}
```

其中错误码集为开放透传（遇未列举领域异常时保留原领域错误码）；`mail-auth-required` 场景下信封另含 `reason`、`email`、`webmailHost` 与 `canStartAuth` 供前端登录引导卡渲染。

对话卡片层通过 7 个 `tool.call.toolview` 槽位与 `conversation.chat.turnTail` 读取 `presentationMeta.kind`（`mail-status`、`mail-today`、`mail-search`、`mail-context`、`mail-briefing`、`mail-todos`、`mail-knowledge`、`mail-auth-required`、`mail-error`）渲染原生只读卡片与一键登录引导卡。

## 4. 随包 Agent Skill（冷热分层）与旧插件冲突治理

- **Provider 注入与幂等回收（`src/skill.mjs`）**：经独立 `ctx.inject(['skills'], ...)` 注册 `MAIL_SKILL_PROVIDER_NAME = 'forge-mail-skills'`（`registerProvider` 路径为 `source: 'bundled'`、`rank: 20`；宿主无 `registerProvider` 时兼容回退 `register` 路径，`source: 'custom'` 且无 `rank`），按 `skillsSvc` 实例使用 `WeakMap` 保证幂等注册并在卸载时完整回收。
- **冷热分层文件结构（`packages/forge-plugin-mail/skills/xiaoyuan-mail/`）**：
  - 热层：`SKILL.md`（`36` 行，frontmatter `112` tokens），声明零前置引导、7 工具选择顺序、只读边界与冷层指针。
  - 冷层（按需读取，不计入常驻预算）：`references/query-and-triage.md`、`references/briefing-and-commitments.md`、`references/security-and-drafting.md`。
  - 零旧 CLI、零 Obsidian、零飞书引用；不与用户级或 `@heluo/forge-plugin-skills-manager` 混装耦合。
- **旧 `dsh-mail` / `zy-mail` Skill 共存冲突治理**：若当前环境同时存在旧 `zymail` 服务（`dsh-mail` 插件），本插件自动拒绝挂载 7 个原生工具与 `xiaoyuan-mail` Skill，避免同名意图双触发冲突，并提示用户停用旧插件或迁移遗留 `zy-mail` Skill；核心邮件工作台UI仍保持独立可控。

## 5. 验收矩阵与待确认表

| 门禁 ID | 验证项 | 可判定断言 | 当前状态 |
| --- | --- | --- | --- |
| `M7-01` | 7 工具注册与物理隔离 | 恰好注册 `MAIL_TOOL_NAMES` 的 7 个只读工具，零写/发/撤回/OAB 批量导出工具；模块不导入发送审批与撤回执行器 | 离线单测与静态隔离守卫通过（`architecture-guards.test.mjs`）；桌面宿主待验 |
| `M7-02` | 零前置引导与卡片元数据 | 未登录/过期/错绑返回 `needs_user_action` + `mail-auth-required`；7 类 `presentationMeta.kind` 完整对齐 | 离线单测通过（`7/7` 卡片渲染与导航全覆盖，含 `mail-todos` `active → 处理中` 标签）；桌面宿主待验 |
| `M7-03` | 出口 DLP、垃圾隔离与预算 | `spam_state !== 'clean'` 零返回；`forge_mail_read_context` 走 `evaluateContextEgress` fail-closed；`check:context` `779 / 1000` tokens（`office=+779 dev=+779`，`xiaoyuan-mail: 112 -> 79`，随 `alpha` 默认启用计入 `repoStaticSkillsTokens=347 <= 350`） | 离线单测与门禁通过 |
| `M7-04` | 旧插件冲突阻断与随包 Skill | 检出旧 `zymail` 服务时跳过工具与 Skill 挂载；`SKILL.md` 与 3 份参考文档可读；卸载时完整调用 `dispose` | 离线单测通过（含冲突早退、3 份冷层文档洁净检查与 `dispose` 回调断言）；实机待验 |

### 待确认表

| 编号 | 具体问题 | 回答责任方 | 截止门禁 |
| --- | --- | --- | --- |
| `040G-Q1` | 锁定 `.dsh-version` 的真实桌面宿主下 `tool.call.toolview` 7 类卡片与 `conversation.chat.turnTail` 一键登录引导卡亮暗双主题渲染与点击流实机核验 | 小原 Work 宿主平台组 | 企业默认启用切换前 |
| `040G-Q2` / `Q7` | 企业预设是否包含 `actionCards` 与 `tool-ask-user`，以及 `ask_user_question`/问答卡在 DLP 与写操作中的边界 | 项目负责人（2027-01-01 已确认） | **已确认**：企业预设须保留 `actionCards`、`client-ui-action-cards`、`user-questions`、`ui-user-questions`、`tool-ask-user` 与 `resources`（已加 `forge-enterprise-bundle` 守卫单测）；问答卡严格零授权边界，仅用于只读歧义澄清，严禁替代 IAM、DLP 或人工发信确认 |
| `Q3` | 第三方插件是否以共享 `peerDependencies` 方式接入 `@deepseek-ai/dsh-tools` `defineTool`，以及是否依赖宿主 `timeoutMs` 超时包装 | 项目负责人（2027-01-01 已确认） | **已确认**：维持插件内与宿主等价的参数校验器（`src/tool-schema-validator.mjs`）及内部请求超时/取消传播，不引入宿主 `defineTool` 运行时 `peerDependencies`，不依赖宿主 `timeoutMs` 超时策略包装 |
