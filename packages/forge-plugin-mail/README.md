# @heluo/forge-plugin-mail

状态：可用（Stage 1 本地实现与离线/模拟验收通过；真实企业 IAM 与 Coremail 实机联调待验）。

小原邮件（XiaoYuan Mail）原生 DSH 邮件插件，实现 Stage 1（V1.0）最小安全收发闭环：IAM 受信邮箱绑定、桌面壳方案 P2 会话桥接、全量 `STRICT` SQLite 业务库、共享 DLP 内容扫描适配（经 `ctx.policy` 公开端口）、HTML 白名单净化沙箱、14 级确定性收件人排序与 8 状态发送协调器。

## 当前边界

- **Stage 1（V1.0）范围**：文件夹/收件箱浏览与显式同步、安全正文阅读、纯文本写信/回复/全部回复/转发、14 级收件人排序、受保护收件人名单、单次发送确认、可撤销延迟发送、有界只读对账与零正文审计。
- **不包含**：每日晨报、待办、知识卡片、附件收发、FTS5 本地全文搜索、优先级规则、生态联动、Agent 工具/Skill、发后撤回审批与模板库（属 Stage 2–4 演进范围）。
- **依赖边界**：仅在 `forgeEnterpriseBase@0.1.0` 组门内通过 `ctx.inject(['policy'])` 消费公开内容扫描端口；不导入 `@heluo/forge-core-policy` 子路径，不保存邮箱密码，不向业务 SQLite 写入会话凭据。

## 开发与验证

```sh
pnpm --filter @heluo/forge-plugin-mail run build
pnpm --filter @heluo/forge-plugin-mail run check
pnpm --filter @heluo/forge-plugin-mail test
```

本地界面走查可使用 `dev/preview.html`（已排除在发布包 `files` 白名单之外）。
