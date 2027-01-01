# @heluo/forge-plugin-mail

状态：可用（`alpha` 分支 `deploy/build.json` 默认启用；正式 `vX.Y.Z` 发版受企业实机 Go/No-Go 门禁约束，详见[实现与验证记录](../../docs/design/verification/forge-plugin-mail.md)）。

小原邮件（XiaoYuan Mail）原生 DSH 邮件插件，基于宿主公开槽位实现企业邮箱安全收发、本机受控附件缓存与预览、个人工作台及只读原生对话工具闭环。

## 状态与交付范围

- **实现状态**：完成 Stage 1–4、Wave 1–8、`F1`–`F30` 与 `dsh-resource://mail/*` 客户端只读资源协议；在 `alpha`（`.dsh-version = 0.4.0-rc.2`）分支的 `deploy/build.json` 中默认启用随员工包交付。
- **正式发版门禁**：正式 `vX.Y.Z` 准出前仍须完成企业真实 IAM + Coremail XT5 联调、Windows 与银河麒麟 `officeKit` / 原生文件动作实机验收、大邮箱检索与同步性能基准、运行态定时晨报回归及 `CORP-DSH-ARCH-011 §3` 开箱即用 / UI 零困扰核验。实测基线、单测计数与 Go/No-Go 检查表统一维护在 [实现与验证记录](../../docs/design/verification/forge-plugin-mail.md)。

## 核心能力

- **安全收发闭环**：IAM 受信邮箱绑定、桌面壳隔离登录桥与会话保活、文件夹/收件箱游标分页同步、白名单 HTML 净化与双模 `srcdoc` 沙箱、防 SSRF/DNS rebinding 外部图片受控代理、安全富文本撰写（`parse5` 出站净化）、普通草稿附件暂存（单文件与总体积上限 `25 MiB` / `26,214,400` 字节，超限附件须走企业 Coremail 超大附件 / 文件中转站）、14 级确定性收件人排序、受保护收件人名单、共享 DLP 确认、4.5 秒可撤销延迟发送、人工二步发后撤回（含 `submitting` 中间态与 `recall_unverified` 保守态，不自动重发）、有界只读对账与零正文审计。
- **对话轻交互与默认工作区**：输入区邮件胶囊与三区快捷浮窗、`conversation.input.dock` 撤销倒计时与交接引导条、按 `sessionId` 隔离的右侧停靠阅读/回复栏与伴读开关、`@` 多源引用芯片、`/mail` 快捷选择器、对话回复反向动作、默认工作区「小原邮件工作区」（目录 `<Documents>/xiaoyuan-work/xiaoyuan-mail-ws`，含敏感目录拒绝表与用户改名/删除恢复）、页内原生嵌入式小原伴读对话栏、原生右键菜单与分层快捷键目录（`web:linux` 因宿主 3 键白名单限制主动省略）、零前置 `mail-auth-required` 登录引导卡，以及旧版 `dsh-mail` 冲突停用治理。
- **本机优先附件与文档预览**：SQLite `v14`（33 张常规 `STRICT` 表 + `FTS5` 虚表及 5 张影子表 + 26 条索引）账号隔离存储；默认不限总缓存配额（`DEFAULT_ACCOUNT_QUOTA_BYTES = 0`，默认不执行 LRU 淘汰；显式配置正数配额时启用 LRU），保留单文件 `2 GB` 保护上限；后台 `low` 优先级自动缓存施加队列上限（`256`）并在本机可用磁盘 `< 2 GB`（`fs.statfs`）时自动暂停并提示 `diskLow`（手动点击仍可按需下载）。支持零外部依赖 DOCX/XLSX/PPTX（`<= 25 MB`）、CSV/TSV（`<= 5 MB`）、净化 Markdown（`<= 2 MB`）只读预览、纯文本截断预览、`ctx.officeKit.convert()` 高保真与旧版 Office 预览（并发上限 `2`、`45s` 超时、`50 MB` PDF 上限）、多附件异步 ZIP 打包及桌面端 `open` / `reveal` / `save-as` 原生文件动作。
- **工作台与只读对话工具**：零模型确定性多批持久化晨报、今日驾驶舱与外发承诺追踪、待办、知识卡片修订历史、自定义模板 CRUD、确定性优先级规则（仅处理 `clean` 邮件且保护手动判级）、NFKC 与内联语法结构化检索、安全实体识别、可选 `devopsWorkbench`/`giteeAdapter` 只读联动，以及 **2 个合并后的只读原生工具**（`forge_mail_query` 覆盖 `status`/`today`/`search`/`briefing`/`todos`/`knowledge` 六视图，`forge_mail_read_context` 读取经 DLP 校验的邮件上下文）与冷热分层随包 `xiaoyuan-mail` Skill。

## 依赖与安全边界

- 仅通过 `ctx.inject(['policy'])` 消费底座公开内容扫描端口；不导入 `@heluo/forge-core-policy` 子路径，不保存邮箱密码，不向业务 SQLite 写入会话凭据。
- `forge_mail_query` 与 `forge_mail_read_context` 保持严格只读且参数零重叠；发信、确认、撤回、待办/知识/规则/模板变更独占由受保护 UI 触发。资源层（`dsh-resource://mail/*`）、工具层与行动卡均执行实时 IAM 与 DLP fail-closed 校验。

## 开发与验证

```sh
pnpm --filter @heluo/forge-plugin-mail run build
pnpm --filter @heluo/forge-plugin-mail run check
pnpm --filter @heluo/forge-plugin-mail test
```

本地界面走查可运行 `node packages/forge-plugin-mail/dev/serve-preview.mjs` 启动双主题模拟预览台（`dev/` 已排除在发布包 `files` 白名单之外）。
