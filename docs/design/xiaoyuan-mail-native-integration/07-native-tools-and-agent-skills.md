# 模块 7：DSH 原生工具集、随包 Agent Skill 与 Zy-Mail CLI 剪裁（Stage 4）

## 文档信息

| 项 | 内容 |
| --- | --- |
| 文档编号 | CORP-DSH-DESIGN-040G |
| 文档名称 | 模块 7：DSH 原生工具集、随包 Agent Skill 与 Zy-Mail CLI 剪裁（Stage 4） |
| 版本 | V0.4.0 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 负责 | DSH 平台组 |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-25 |
| 目标运行时 | 小原 Work（DSH 版本锚定仓库根目录 `.dsh-version`） |
| 门禁 | 归属 Stage 4（V2.x）规划草案，依赖 Stage 1/3 完成并通过 §1.1 全部 5 项立项前置门禁后方可升评审稿并建包。 |
| 模块状态 | 规划 |

> **编制依据**：主设计[小原邮件（Zy-Mail）DSH 原生集成与重构规划方案](../xiaoyuan-mail-native-integration.md)（`CORP-DSH-DESIGN-040 V3.0.0`）、Stage 1 实施合同[模块 8](08-v1-implementation-contract.md)（`CORP-DSH-DESIGN-040H`）、统一数据架构[模块 9](09-sqlite-data-model.md)（`CORP-DSH-DESIGN-040I`）、[DSH 插件高阶规范](../../engineering/dsh-plugin-conventions.md)、[策略与审计详设](../plugins/forge-policy.md)，以及上游 Zy-Mail `v2.0.11`（`command-catalog.js` 55 个顶层命令与 `skill/` 25 个文件）盘点。

## 1. 阶段定位与 5 项立项前置门禁

### 1.1 立项前置门禁（Stage 4 升评审稿硬前提）

Stage 4 将旧 `zy-mail` CLI（55 个顶层命令）收口为受策略审计的 10 个 DSH 原生工具与 6 文件随包 Skill，但必须先逐项关闭以下 **5 项架构与安全前置门禁**，未全部通过前禁止挂载任何 `ctx.tools.register` 或 `ctx.skills`：

1. **`forge-policy` 动作目录扩展门禁**：当前策略引擎仅登记写动作、读动作出闸；须与策略组完成评审，明确 `mail.*` 写动作（`mail.draft.write`、`mail.send.request`、`mail.recall.request`、`mail.todo.write`、`mail.knowledge.write`）在 `@heluo/forge-core-policy` 中的登记方案，同时为读工具确立不依赖策略目录的独立 IAM + `ContextEgressGate` 强制守卫。Stage 1 的 M1-P 公开内容扫描端口先于本门禁落地，Stage 4 只扩展动作目录与 `contentGate` 单一化。
2. **`contentGate` 单一化门禁**：消除 `forge-policy` 全局工具 `contentGate` 与邮件插件内 `SendGate` DLP 的双重确认冲突，确立单一内容检查权威与单一确认单语义。
3. **受管模型出口门禁**：所有返回给模型的邮件片段、正文、联系人与模板预览必须统一经 `ContextEgressGate`（复用[模块 6 §4](06-security-dlp-sync-and-verification.md#4-外发内容检查复用共享引擎) 共享规则与 `ctx.policy.scanContent` fail-closed），并定义 `CONFIRM` 命中后在 Host UI 完成文本确认再回传的闭环状态。
4. **UI 独占授权闭环门禁**：确保 `SendApprovalAuthority`、`RecallAuthority` 与 `SendGate` 投递入口在依赖注入层与工具上下文物理隔离；工具面绝不暴露 `send_commit`/`approve`/`recall_commit`/`force`。
5. **模板与联系人权威门禁**：落地[模块 9 §6](09-sqlite-data-model.md#6-stage-4-增量表发后撤回确认与模板库) 的 `mail_template` 与 `mail_recall_confirmation` 表；明确 **WebUI 与 Agent 联系人查询边界**——Stage 1（[模块 8](08-v1-implementation-contract.md)）已面向 Host WebUI 提供最小化 `mail_oab_contact`（`DirectorySyncPort`）与 14 级排序，而 Stage 4 的 Agent 工具 `forge_mail_contacts_lookup` **刻意收敛为仅查询当前账号 `mail_contact_binding`（显式首选绑定）与已授权最小候选，禁止向模型批量导出企业 OAB 名册**。

### 1.2 分层原则（MECE / DRY / SOLID）

- **Host 领域服务**：唯一实现草稿、发送、撤回、待办、知识、联系人、检索与模板规则；UI 与 Agent 工具复用同一领域用例。
- **Agent 工具适配层**：位于 `packages/forge-plugin-mail/src/tools/`，仅接收按职责拆分的窄接口（不注入全量上下文或发送授权用例），负责参数校验与统一信封映射。
- **随包 Agent Skill**：仅提供任务路由、工具调用顺序、状态判读与停止条件，绝不以提示词替代 Host 安全边界。

## 2. Zy-Mail CLI 55 个顶层命令处置矩阵

| 处置 | 上游顶层命令 | 原生重构归属 |
| --- | --- | --- |
| **A. 归并至原生工具或受控请求** | `query`、`mail`、`context`、`draft`、`contacts`、`template`、`knowledge`、`todo`、`recall` | 收口为 §3 的 10 个 `forge_mail_*` 工具；`send`/`recall` 仅建待 UI 确认请求；联系人绑定/解绑与知识 `confirmed` 仅限 UI |
| **B. 转为 Host 内部服务（不暴露工具）** | `webui-sync`、`sync-threads`、`sync-read-state`、`search-index`、`topic`、`situation`、`attachment`、`doctor`、`identity`、`sync-contacts` | 同步、索引、附件引用、诊断与低频 OAB 只读同步归口 Host 内部服务（其中 OAB 最小化同步与 14 级排序已于 Stage 1 服务 WebUI，`identity` 由 `ctx.iam` 接管），不向模型暴露原始批量目录或同步命令 |
| **C. 由独立原生模块重构** | `daily-workflow`、`daily` | 由 Stage 2 [模块 10](10-native-daily-briefing.md) 原生每日晨报承接（彻底剥离 Obsidian/飞书与旧 CLI） |
| **D. 彻底摒弃** | `policy`、`patrol`、`install`、`update`、`onboard`、`setup`、`configure`、`migrate`、`migration`、`login`、`keepalive`、`send-feishu`、`patrol-card`、`send`、`init`、`fetch`、`fetch-sent`、`mechanical`、`deploy`、`pipeline`、`backfill`、`backfill-threads`、`backfill-images`、`backfill-attachments`、`sync-tasks`、`normalize-dates`、`build-contacts`、`extract`、`digest`、`webui`、`capabilities`、`help`、`schema`、`version` | 认证、安装与策略统一归口 DSH 底座与 `forge-policy`；彻底摒弃外部通知、历史回补与单步直发命令 |

## 3. DSH Native Tools 契约（10 个工具）

### 3.1 工具清单与边界

| 序号 | 工具名 | 授权级别 | 允许动作 | 明确禁止 |
| --- | --- | --- | --- | --- |
| 1 | `forge_mail_search` | 只读 `R` | 当前账号 `spam_state === 'clean'` 邮件元数据与片段、非垃圾附件名、`confirmed` 知识卡片与待办 | 正文全量导出、草稿/`spam`/`unknown` 邮件、跨账号查询 |
| 2 | `forge_mail_read_context` | 只读 `R` | 按 `message_id`/`thread_id` 返回经 `ContextEgressGate` 清洗的纯文本上下文（`≤ 16384` UTF-16、剥离 Bidi、`spam_state === 'clean'`） | 附件正文/字节、`spam`/`unknown`、原始 HTML、本机路径 |
| 3 | `forge_mail_contacts_lookup` | 只读 `R` | 仅查询当前账号 `mail_contact_binding` 显式首选绑定；重名或无唯一匹配返回 `needs_user_action` / `BINDING_REQUIRED` | 批量导出 OAB 组织名册、自动选中重名候选、绑定/解绑（仅限 UI） |
| 4 | `forge_mail_draft_manage` | `R` / `W` | 列出、查看、创建、修订（带 `expectedRevision`）与软取消草稿；返回 `draftId`、`revision`、`draftDigest` 并标记 `provenance = 'ai_assisted'` | 发信、建作业、硬删除、修改已锁定草稿 |
| 5 | `forge_mail_send_request` | `W` | 基于 `draftId` + `expectedRevision` 由 Host 重算摘要、校验 IAM/受保护名单/DLP 并创建待 UI 确认的 `mail_send_confirmation` | 批准、投递、绕过 `SendGate` |
| 6 | `forge_mail_send_status` | 只读 `R` | 查询当前账号确认单或 `mail_send_job` 的状态（`pending_undo`/`ready`/`sending`/`sent`/`failed_known`/`sent_unknown`/`cancelled`/`expired_unsent`） | 推进状态、重投或改取消窗 |
| 7 | `forge_mail_recall_request` | `W` | 定位当前账号已发邮件，由 Host 生成绑定 `expected_preview_hash` 的 `mail_recall_confirmation` | 执行撤回、指定哈希、直连传输层 |
| 8 | `forge_mail_todo_manage` | `W` | 创建或更新当前账号待办（`expectedVersion` 乐观锁），标记 `provenance = 'ai_assisted'` | 删除、清空、跨账号写 |
| 9 | `forge_mail_knowledge_manage` | `W` | 创建或修订知识卡片草稿（`status = 'draft'`、`expectedVersion`） | 置 `confirmed`、删除、改优先级规则 |
| 10 | `forge_mail_template_read` | 只读 `R` | 列出/查看 `mail_template` 并返回无副作用纯文本渲染预览 | 保存草稿、发送、执行脚本 |

### 3.2 授权分类与物理隔离

- **`SEND_AUTH`（外发与撤回）**：真实投递与已发邮件撤回必须由当前员工在 `forge-mail` UI 显式确认，经 Host 独占授权用例推进至 `mail_send_job`（`pending_undo` → 到期投递）或 `RecallExecutorPort`。工具面不注入 `SendApprovalAuthority`/`RecallAuthority`，不存在 `send_commit`/`recall_commit`。
- **`DAMAGE_AUTH`（破坏性操作）**：永久删除、清空、解绑/覆盖联系人首选绑定、覆盖已确认知识，仅限 UI 显式确认，工具面不提供。
- **`WRITE_LOCAL`（可逆本地写）**：草稿修订、待办与知识草稿、创建待确认请求，凭 IAM、策略审计与乐观锁执行，不叠加冗余弹窗。
- **`READ`（受控只读）**：逐请求校验 IAM 与账号作用域；返回模型的文本统一经 `ContextEgressGate`（复用[模块 6 §4](06-security-dlp-sync-and-verification.md#4-外发内容检查复用共享引擎) 共享规则与 `ctx.policy.scanContent` fail-closed），`hard`/异常直接阻断，`confirm` 返回 `needs_user_action` / `DLP_CONFIRM_REQUIRED` 由用户在 Host UI 确认。

### 3.3 统一结果信封

```json
{
  "schema": "forge-mail-tool-result-v1",
  "status": "ready | needs_user_action | blocked | failed | unknown",
  "code": "OK | APPROVAL_PENDING | DLP_CONFIRM_REQUIRED | BINDING_REQUIRED | IAM_DENIED | POLICY_DENIED | SAFETY_UNAVAILABLE | DLP_BLOCKED | STALE_REVISION | SENT_UNKNOWN",
  "data": {},
  "warnings": [],
  "next_action": {
    "kind": "open_approval_console | complete_egress_confirmation | select_contact | edit_draft_or_redact | verify_delivery | none",
    "target_id": "可选当前账号不透明对象 ID"
  }
}
```

## 4. 随包 Agent Skill 与旧 CLI 清理门禁

- **可选注入与随包资产**：经 `ctx.inject(['skills'], ...)` 可选注册 `source: 'bundled'` provider（与 `@heluo/forge-plugin-skills-manager` 明确解耦，随本包原子升级）。上游 25 个文件收敛为 6 个随包原生文件：`SKILL.md`（≤ 80 行）及 `references/{query,send-and-reply,security-and-authorization,knowledge-capture,mail-templates}.md`，零旧 CLI/Obsidian/飞书引用。
- **旧 CLI / 旧 Skill 强制移除门禁**：启用 Stage 4 Agent 面之前，安装与运行预检若检测到残留旧 `zy-mail` CLI、旧桥接或旧 `zy-mail` Skill，直接拒绝挂载原生工具与 Skill 并提示用户手动移除（绝不静默删用户文件），核心邮件 UI 不受影响。

## 5. 验收矩阵与待确认表

| 门禁 ID | 验证项 | 可判定断言 |
| --- | --- | --- |
| `M7-01` | 10 工具注册与物理隔离 | 恰好注册 10 个工具，无 `send_commit`/`recall_commit`/`write_confirmed`/`attachment_read`；工具模块不导入传输层或 UI 授权用例；`contacts_lookup` 不批量暴露 OAB |
| `M7-02` | UI 独占 HITL 与发送闭环 | `send_request`/`recall_request` 零网络投递；仅 UI 确认推进 `pending_undo` 作业；重放/聊天文字无法自证授权 |
| `M7-03` | 策略映射、出口 DLP 与垃圾隔离 | `mail.*` 写动作全接入策略审计；`spam_state !== 'clean'` 零返回；`ContextEgressGate` 覆盖全部返回文本并对齐 `ctx.policy.scanContent` fail-closed |
| `M7-04` | 旧 CLI 预检与随包 Skill | 检出旧 `zy-mail` 残留时拒绝挂载 Agent 面；6 份随包文档可读且卸载时完整清理 provider |

### 待确认表

| 编号 | 具体问题 | 回答责任方 | 截止门禁 |
| --- | --- | --- | --- |
| `040G-Q1` | 在 M1-P 公开内容扫描端口之上，`@heluo/forge-core-policy` 新增 5 条 `mail.*` 写动作及与 `SendGate` DLP `contentGate` 单一化的策略评审结论 | 策略与审计组 | Stage 4 升评审稿前 |
| `040G-Q2` | `ContextEgressGate` 命中 `confirm` 时，Host UI 确认并返回原工具调用轮次的宿主交互协议 | 小原 Work 宿主平台组 | Stage 4 建包前 |
