# @heluo/forge-plugin-mail

状态：可用（Stage 1–4 与 Wave 1–8 / `F1`–`F30` 离线实现、单测/集成/契约测试（`319/319`）、macOS `officeKit` 活探针（`5/5`）及隔离 DSH `0.4.0-rc.2` 活宿主验证通过；已在 `alpha`（`0.4.0-rc.2`）分支 `deploy/build.json` 中默认启用随员工包交付；正式 `vX.Y.Z` 发版前仍须完成真实企业 IAM + Coremail XT5 实机联调、Windows/银河麒麟 `officeKit` 探针、重建桌面端安装包后的原生文件动作实机验收、运行态定时晨报回归，以及真实宿主亮暗双主题目视验收）。

小原邮件（XiaoYuan Mail）原生 DSH 邮件插件，基于宿主公开槽位实现企业邮箱安全收发、本地附件缓存预览、个人工作台与只读原生对话工具闭环。

## 当前已实现范围（离线）

- **Stage 1（安全收发闭环）**：IAM 受信邮箱绑定、桌面壳方案 P2 会话桥接、文件夹/收件箱浏览与游标翻页同步、安全 HTML 白名单净化与双模 `srcdoc` 沙箱、防 SSRF/DNS rebinding 外部图片受控代理、安全富文本撰写（`parse5` 出站净化）与草稿附件暂存（SHA-256 `draftDigest` 绑定）、14 级确定性收件人排序、受保护收件人名单、共享 DLP 确认、4.5 秒可撤销延迟发送、人工二步发后撤回（`recall_unverified` 保守态且不自动重发）、有界只读对账与零正文审计。
- **Stage 1.5（对话轻交互与冲突治理）**：输入区邮件胶囊与三区快捷浮窗、`conversation.input.dock`（`order: 10`）撤销倒计时与交接引导条、按 `sessionId` 隔离的右侧停靠阅读/回复栏与伴读开关（`conversation.session.header.utilities`）、`@` 多源共存邮件/待办/知识引用芯片（支持 `Tab` 目录钻取、发送前敏感核验拦截与已发送气泡折叠芯片）、`/mail` 原生徽标双分组快捷选择器、对话回复反向草稿/知识动作（`conversation.chat.assistant-actions`）、`uiWorkspace` 跨会话草稿交接（兼容办公无工作区与研发工作区）、原生邮件右键菜单（`contextMenus` / `useContextMenu`）与分层快捷键目录（3 项可改键跨面板修饰键 + 2 项面板内只读单键，避让宿主全局快捷键）、零前置 `mail-auth-required` 登录引导卡，以及安装期/运行期旧版 `dsh-mail` 冲突停用治理。
- **本机受控附件与文档预览**：SQLite v13（33 张 `STRICT` 表 + 26 条索引，含 `mail_attachment_cache`、`mail_knowledge_revision`、`mail_workspace_binding`、`mail_message_session` 与 `mail_todo.substeps_json`）账号隔离存储、默认 `<= 50 MB` 低优静默流式落盘（IAM 准入与会话变更/退出即时中止）、默认不限总缓存配额（保留单文件 `2 GB` 保护上限，显式正数仍启用 LRU）与活跃读/草稿引用保护、高危扩展名漂移守卫与 Windows `Zone.Identifier` 标记；零外部依赖 DOCX/XLSX/PPTX（`<= 25 MB`）、CSV/TSV（`<= 5 MB`）、净化 Markdown（`<= 2 MB`）只读预览、`> 2 MB` 纯文本前 2 MB 截断预览与多附件 UTF-8 去重 ZIP 打包导出，以及桌面端 `open` / `reveal` / `save-as` 原生文件动作。
- **Stage 2–4（晨报、工作台、生态联动与只读工具）**：零模型确定性多批持久化晨报（含 `{P0, P1, P2}` 分组与跨邮件线索关联渲染、读信研判卡、历史归档横幅及基于宿主定时能力门控的定时晨报设置卡片与「前往定时任务管理」入口）、今日驾驶舱与外发承诺追踪、待办、知识卡片、自定义模板 CRUD、确定性优先级规则与触发器回滚回执、NFKC 与内联语法结构化检索（`FTS5` `trigram` / `LIKE` 自动回退）、安全实体识别与可选 `devopsWorkbench`/`giteeAdapter` 只读联动，以及 7 个只读原生工具（常驻上下文 `779 / 1000` tokens）和冷热分层随包 `xiaoyuan-mail` Skill。

## 依赖与安全边界

- 仅通过 `ctx.inject(['policy'])` 消费底座公开内容扫描端口；不导入 `@heluo/forge-core-policy` 子路径，不保存邮箱密码，不向业务 SQLite 写入会话凭据。
- 7 个原生对话工具保持严格只读，写操作（发信、确认、撤回、待办/知识/规则/模板变更）独占由工作台与受保护 UI 触发。

## 开发与验证

```sh
pnpm --filter @heluo/forge-plugin-mail run build
pnpm --filter @heluo/forge-plugin-mail run check
pnpm --filter @heluo/forge-plugin-mail test
```

本地界面走查可运行 `node packages/forge-plugin-mail/dev/serve-preview.mjs` 启动双主题模拟预览台（覆盖工作台、设置与 F8/F17–F20 模拟对话宿主；`dev/` 已排除在发布包 `files` 白名单之外）。
