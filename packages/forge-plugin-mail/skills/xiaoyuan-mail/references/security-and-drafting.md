# 安全边界、登录引导与办公模板参考

- **零前置登录引导**：工具发现邮箱未连接、会话过期或账号归属不一致时，返回 `needs_user_action` 与 `mail-auth-required`，对话卡片会自动渲染「一键登录企业邮箱」按钮并匹配当前员工企业邮箱。
- **受控正文出口（`ContextEgressGate`）**：返回给模型的邮件正文严格限定 `spam_state === 'clean'`、剥离 Bidi 控制字符、截断于 `16384` UTF-16 字符预算，并经 `ctx.policy.scanContent` fail-closed 校验；命中确认或阻断规则时拒绝返回原文并提示前往工作台处理。
- **UI 独占发送与写操作**：对话工具和卡片绝不直接发信或自动发送消息；“起草回复”“催办草稿”和“带入回复草稿”仅在工作台创建可编辑草稿，真实投递仍需经 `SendGate`、DLP 检查与撤销窗口。
- **内置办公模板（`forge_mail_knowledge(includeTemplates: true)`）**：提供 `office-standard`、`office-notice`、`office-minutes`、`business-formal` 四套通用模板，在写信界面按需套用且不叠加重复签名。
