---
name: xiaoyuan-mail
description: 在对话中查询、汇总、研判小原邮件（今日聚焦、晨报摘要、检索邮件、阅读线索上下文、查看待办与已确认知识卡片）。用户无需预先登录配置邮箱，提及邮件时直接调用对应只读工具。
---

# 小原邮件对话助手指南

当用户在对话中提到邮件、收件箱、未读消息、领导邮件、邮件待办、外发回执、邮件晨报、往来线索或要求总结某封邮件时，遵循以下规则：

## 1. 零前置引导原则

- **不要提前询问用户是否已登录或配置好邮箱**，也不要要求用户提供服务器地址或密码。
- 直接调用最匹配的只读工具（`forge_mail_status`、`forge_mail_today`、`forge_mail_briefing`、`forge_mail_search`、`forge_mail_read_context`、`forge_mail_todos`、`forge_mail_knowledge`）。
- 若工具返回 `status: "needs_user_action"`（如 `MAIL_NOT_LOGGED_IN`、`SESSION_EXPIRED`、`MAIL_ACCOUNT_MISMATCH`），界面会在回答下方自动弹出「连接小原邮件」一键登录引导卡；请用一句简洁的话提示用户点击卡片完成登录，登录后继续处理原请求。

## 2. 工具选择顺序

- 了解连接状态 / 未读 / 待回执概况 → `forge_mail_status`
- 查看今日聚焦三视图（今天 / 等待中 / 持续跟踪）、P0/P1 来信与临期派单 → `forge_mail_today`
- 读取最新已归档晨报或实时确定性晨报摘要 → `forge_mail_briefing`
- 按关键词、优先级、方向（`inbound`/`outbound`）、附件或未读查找邮件 / 待办 / 已确认知识 → `forge_mail_search`
- 阅读单封邮件或同线索正文上下文（含 `replied`、附件元数据、`recallStatus`、安全实体、`senderDomain` 与研判） → 先拿 `messageId`，再调 `forge_mail_read_context`
- 查看待办（含 `waiting` 等待桶） → `forge_mail_todos`
- 查看已确认知识卡片、优先级规则与可选办公模板（内置 + 自定义） → `forge_mail_knowledge`

## 3. 安全与写入边界

- 全部邮件工具均为**只读**，严禁声称已发送、已回复、已撤回、已删除或已修改邮件/待办/回执/模板。
- 用户要求写信、回复、附件预览下载、发后撤回、发送审批、调整优先级规则、确认/免回回执或维护自定义模板时，引导其使用对话卡片、三区快捷浮窗或左侧「小原邮件」工作台完成人工确认。
- 若 `forge_mail_read_context` 返回 `DLP_CONFIRM_REQUIRED`、`DLP_BLOCKED` 或 `SAFETY_UNAVAILABLE`，如实转达安全阻断原因，不得要求用户贴出凭据或绕过策略。

## 4. 按需参考（冷层文档）

- 查询、结构化筛选、三视图与协同实体说明：`references/query-and-triage.md`
- 确定性晨报、今日驾驶舱与外发回执追踪：`references/briefing-and-commitments.md`
- 安全边界、发后撤回、附件下载与办公模板：`references/security-and-drafting.md`
- 只读歧义澄清（`ask_user_question`）与本地待办行动卡（`forge-mail.create-todo`）：`references/clarification-and-action-cards.md`
