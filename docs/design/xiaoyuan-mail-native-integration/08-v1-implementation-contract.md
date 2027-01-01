# 模块 8：Stage 1（V1.0）基础邮件闭环实施合同

## 文档信息

| 项 | 内容 |
| --- | --- |
| 文档编号 | CORP-DSH-DESIGN-040H |
| 文档名称 | 模块 8：Stage 1（V1.0）基础邮件闭环实施合同 |
| 版本 | V1.5.0 |
| 文档状态 | 评审稿 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 负责 | 小原 Work 桌面壳组 / 邮件插件实施组 |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2027-01-01 |
| 目标运行时 | 小原 Work（DSH 版本锚定仓库根目录 `.dsh-version`） |
| 门禁 | 已落地 `@heluo/forge-plugin-mail` 收发与富文本附件撰写闭环（SQLite `v14` / 33 张常规 `STRICT` 表 + 26 条索引）、2 个合并只读原生工具（`forge_mail_query` + `forge_mail_read_context`）、本机优先附件缓存（默认不限总配额 `quotaBytes = 0`，磁盘 `< 2 GB` 暂停后台缓存）与原生文件动作、M1-P `ctx.policy` 公开内容扫描端口、`services/forge-desktop` Coremail 融合登录桥与主进程 `stream-download` / `file-action` / `kind: 'trs-preflight'` / `kind: 'upload'`（`25 MiB`）代理（已退役 `kind: 'binary'`）及 `plugin.mail.*` 发布配置链；在 `alpha` 分支 `deploy/build.json` 默认启用，正式 `vX.Y.Z` 发版受企业实机 Go/No-Go 门禁约束。 |
| 模块状态 | 本地实现与离线验收通过（企业实机待验） |

> **编制依据**：主设计[小原邮件（Zy-Mail）DSH 原生集成与重构规划方案](../xiaoyuan-mail-native-integration.md)（`CORP-DSH-DESIGN-040 V3.0.0`）、[DSH 插件高阶规范](../../engineering/dsh-plugin-conventions.md)、[SQLite 存储扩展与使用规范](../../engineering/sqlite-storage-conventions.md)（`CORP-DSH-ENG-004`）、`@heluo/forge-core-policy` 当前内容规则引擎（`content-rules.mjs`、`org-policy.mjs`，作为策略服务实现依据；邮件插件只经公开 `ctx.policy` 服务消费）、`@heluo/forge-plugin-skills-manager` 前端 TSX + `esbuild` 单文件打包工程范式。
>
> **合同权威**：本文件是 **Stage 1（V1.0）唯一实施合同**。主设计及模块 1–3、6 中涉及 Stage 1 范围、接口、状态、存储、工程形态或验收项的条文，以本文件为准。Stage 1.5 增量端点与字段在不改变 Stage 1 冻结契约的前提下登记于文末[附录 §12](#12-附录stage-15-增量接口契约引用-corp-dsh-plan-051)（锚定[`CORP-DSH-PLAN-051`](../../plans/2026-12-27-dsh-mail-absorption-master-plan.md)）；Stage 2–4（模块 10、4、5、7）及全阶段数据演进（模块 9）在满足各自前置门禁后，基于本文件核心表与契约执行纯增量扩展。

## 1. Stage 1（V1.0）承诺与边界

### 1.1 Stage 1 交付主线

Stage 1（V1.0）交付面向个人工作邮箱的最小安全收发闭环（当前已在 `alpha` 分支 `deploy/build.json` 默认启用，正式 `vX.Y.Z` 准出前须通过企业实机 Go/No-Go 门禁；固定服务器地址与域名后缀经 `HELUO_RELEASE_CONFIG` 下发，融合登录与保活详设见[模块 11](11-desktop-auth-and-session-bridge.md)）：

1. 经当前员工 IAM 受信邮箱（`plugin.iam.profileFields` 的 `email` 映射，`getIdentityProfile()`/`resolveIdentityProfile()` 读取）与 `plugin.mail.emailDomain` 校验并绑定**单个**企业邮箱账号；不提供账号切换入口，邮箱身份与当前 IAM 主体强绑定；`principal.subject` 仅作主体标识，不用于拼邮箱（壳内 `auth-frame` 隔离登录窗预填锁 `#uid` + 官方页输密码与首登 2FA，零密码留存，Host 低频只读 `ping` 保活），打开原生邮件面板（运行态为原生 DSH 插件，开发态多文件 React + TSX + CSS，经 `esbuild` 打包为单文件 `lib/client.js`）。
2. 收件箱/文件夹列表、显式同步（首次连接且本地文件夹为空时自动触发一次）、高密度两栏阅读；正文区分双模式沙箱：`clean` 邮件启用安全富媒体模式（`SANDBOX_CSP_RICH`、`sandbox="allow-popups allow-popups-to-escape-sandbox"`，严禁 `allow-scripts`/`allow-same-origin`，外部图片默认拦截并支持按需或按信任发件人经受控代理加载，支持安全 `http:`/`https:`/`mailto:` 链接），`spam`/`unknown` 邮件保持 `strict` 冻结隔离（`sandbox=""`、`img-src 'none'`、零可点链接、Host 侧读路径兜底重清洗）；经桌面壳主进程 `stream-download` 与 `mail_attachment_cache` 提供本机受控附件缓存（单文件保护上限 `2 GB`，单账号总缓存默认不限配额 `quotaBytes = 0` 并支持显式正数配额触发 LRU 自动淘汰，默认静默缓存 `<= 50 MB` 非 TRS 附件，支持 `<= 100 MB` 光栅图/PDF 与 `<= 2 MB` 文本端内预览）及受控系统原生文件动作（`open` / `reveal` / `save-as`）。
3. 纯文本写信、回复、全部回复、转发（不转附件；回复/转发正文从本账号已读邮件构造纯文本引用），按 Host 草稿模型自动保存；提供基于 14 级确定性多信号排序的收件人智能选择器（整合正常邮件历史衰减、同组共现、零输入推荐、最小字段企业通讯录含组织亲近度与显式姓名绑定，同时保留手工键入完整地址）。
4. 本地可编辑的**受保护收件人**名单（默认就绪的空名单）与 Host `SendGate`：IAM、草稿修订与摘要、受保护收件人、共享规则引擎 DLP（经 `ctx.policy.scanContent` 公开端口）、附件禁用、唯一发送确认。
5. 可配置延迟窗口（默认 `4500ms`）内的本地取消、到期单次投递、投递前实时复核、已知失败与 `sent_unknown` 保守结果；未知结果仅做有界只读核对，绝不自动重投。
6. 零正文审计、只读内建诊断与关闭/卸载后的最小数据保留。

### 1.2 Stage 1 明确不包含（留待 Stage 2–4 增量交付）

- 每日晨报、`ctx.llm` 模型调用与 `ContextEgressGate`（归属 Stage 2，见[模块 10](10-native-daily-briefing.md)）。
- 今日工作台、邮件待办、知识卡片、附件上传/下载/TRS/内嵌图片、本地全文搜索（FTS5）、优先级规则与历史重算（归属 Stage 3，见[模块 4](04-knowledge-workbench-and-priority-rules.md)）。
- 发件人域名提示与 DOP/Gitee/专家生态联动、主对话草稿交接与剪贴板兜底（归属 Stage 3，见[模块 5](05-native-ecosystem-linkages.md)）。
- 全部 `ctx.tools.register`（含 Agent `contacts_lookup` 工具）、随包 Agent Skill、发后撤回审批、邮件模板库与旧 CLI 剪裁门禁（归属 Stage 4，见[模块 7](07-native-tools-and-agent-skills.md)）。
- 富文本 HTML 写信、草稿硬删除、批量标记/归档、5 秒邮件标记补偿写。

## 2. 权威模型（一行一个产生者）

| 事实 / 谓词 | 唯一产生者 | 存储与作用域 | 失效 / 重判 |
| --- | --- | --- | --- |
| 当前员工与会话 | Host IAM；每次 Host HTTP 入口校验 | 不写插件凭证表；以 Host 注入身份为准 | IAM 失效立即拒绝并清空 Client 上下文与内存缓存 |
| 邮箱账号绑定与传输会话 | M0 桌面壳隔离登录桥（`auth-frame.mjs` + 内部 IPC `heluo-coremail-auth`）取票，Host 受控层（方案 P2，`session-store.mjs`）经 `ctx.inject(['credentials'])` 加密持会话并发请求；绑定邮箱取自 IAM UserInfo 的 `email` 映射（`plugin.iam.profileFields`）并校验 `@emailDomain`，经实网探活反核一致（详设见[模块 11](11-desktop-auth-and-session-bridge.md)） | 业务库 `account_binding` 只存 `account_id`、作用域、显示邮箱与 `active` 状态；`sid`/Cookie 仅存 `ctx.credentials`（严禁入业务 SQLite）；**零用户邮箱密码留存** | 解绑默认执行软解绑（`active = 0`）并关闭旧句柄、停止 `ping` 与任务；IAM 登出或会话失效立即关窗并清理内存缓存；仅用户显式清理本地数据时按逆拓扑顺序清除记录 |
| 邮件与服务端文件夹角色 | `TransportPort.syncFolder` / `TransportPort.syncMessages` 归一化服务端数据 | `mail_folder`、`mail_message`；每行带 `account_id` | 显式同步替换/合并对应文件夹；消息移动后角色变化立即重算 `spam_state` 并清除派生摘要与排序缓存 |
| `spam_state`（`clean` / `spam` / `unknown`） | 只由 `SpamAuthority` 在同一持久化事务内写入；输入是 `mail_folder.role` 或受信任传输显式分类 | `mail_message.spam_state`、`spam_source`、`spam_rule_version` | 服务端文件夹角色=`spam` → `spam`；角色=`inbox`/`sent`/`archive`/`other` 且分类能力已确认 → `clean`；角色缺失/分类能力未确认 → `unknown`。`spam` 禁用回复与转发；`unknown` 允许只读阅读，且仅可在显式“未判级”警示下由用户手动发起回复/转发，**绝不进入任何非垃圾派生视图、收件人历史提取或后续晨报/索引链路** |
| 本地通讯录与组织路径缓存 | `OabSyncAuthority` 经 M0 `DirectorySyncPort` 分页拉取并落盘 | `mail_oab_contact`（按 `account_id` 隔离；仅保存最小必要结构化字段） | 每账号单在途、低频周期刷新（默认 6h）；M0 未声明能力或同步失败时自动降级为纯本地历史 + 显式绑定排序，不阻断写信；IAM 登出或失效时立即清空内存排序缓存 |
| 显式联系人绑定与收件人排序 | `ContactBindingAuthority` + `ContactsRankingEngine` | `mail_contact_binding`（按 `account_id` 隔离）+ 60s 内存指纹缓存 | 仅扫描 `spam_state = 'clean'` 邮件与本账号本地发件历史；按表行数与最大更新时间指纹自动失效，IAM 登出或失效立即清空；全量候选先判定歧义再截断 `limit = 20` |
| 草稿正文与修订 | `DraftAuthority`；唯一写入口 `createDraft/reviseDraft/softCancelDraft` | `mail_draft` + `mail_draft_revision`，CAS `draft.revision` | 任何发件人/收件人/主题/正文/线程字段改变递增修订并重算 `draftDigest`；**存在有效或已发 `mail_send_job` 时草稿锁定，禁止 `PATCH` 与 `cancel`** |
| 受保护收件人策略 | `ProtectedRecipientAuthority` | `mail_protected_policy`，与插件同一 SQLite，唯一权威 | 账号首次绑定在同一事务原子创建 `ready, version = 1, recipients = []`；修改携带 `expected_version`；无 `expires_at`、无自动失效。损坏/缺失读失败 → 阻断发送；仅用受 IAM 与显式确认保护的 `reset` 重建空名单并写审计、递增版本 |
| 内容风险与摘要 | `MailDlp` 经 `ctx.policy.contentScanInfo()`/`ctx.policy.scanContent()` 消费共享内容引擎；`draftDigest` 只由 `digest.mjs` 计算 | `mail_dlp_eval`，以摘要、规则版本、作用域绑定 | 不写第二套规则表/严重度算法；`scanContent` 返回 `invalid`/`unavailable`、`hard`、`skipped`（`binary-skipped`/`truncated`/`redaction-unknown`）、超字节预算或异常一律阻断；`confirm` 触发单一发送确认；`soft` 仅审计分类计数 |
| 发送确认 | `SendGate`：`mail_send_confirmation` | 绑定员工、账号、草稿修订、摘要、受保护策略版本、规则集版本、挑战列表、过期与单次消费 | 任一字段变化/摘要漂移/过期/跨账号/重复消费拒绝；仅通过 Host UI 确认；`POST /confirmations/:id/confirm` 是确认后建作业的唯一入口 |
| 发送作业与投递尝试 | `SendCoordinator` / 唯一调度器；一次作业至多一次网络投递尝试 | `mail_send_job` + `mail_send_attempt` | `pending_undo → ready → sending`；领取前校验 `dispatch_before` 并实时复核 IAM/绑定/策略版本，不通过转 `failed_known`；`sending` 前持久化 attempt 行与预生成 `attempt_correlation_id`；重启遗留 `sending → sent_unknown`，未领取 `pending_undo/ready → expired_unsent`；无自动重投路径 |
| 已发送强证据 | `SentReconciler` 将传输返回的已保存 Sent ID 或服务端 `attempt_correlation_id` 匹配到持久作业 | `mail_sent_evidence` | 仅在传输明确声明支持关联查询且证据唯一匹配时 `sent_unknown → sent`；查不到/超时/不确定保持 `sent_unknown`，绝不派生“未投递” |
| 用户本地设置 | `SettingsAuthority` | `mail_settings`（按 `account_id` 隔离） | 统一承载 `mail.sync.intervalSec`、`mail.oab.syncIntervalSec`、`mail.send.undoDelayMs`；非法值拒绝保存 |
| 审计 | 各域写入口经同一 `AuditSink`，同事务追加 | `mail_audit_event` 仅闭集字段 | 不含主题、地址、文件夹名、附件名或正文；写前审计失败则写/发送拒绝 |

**术语约束**：全套规划统一以 `spam_state`（`'clean' | 'spam' | 'unknown'`）作为唯一垃圾态字段；不再使用易混淆的 `is_spam` 布尔列或 `isSpam === false` 独立口径。

## 3. 交付里程碑与准出

| 里程碑 | 范围与交付 | 前置 | 可执行准出 |
| --- | --- | --- | --- |
| **M0 桌面壳融合登录与配置前置（本仓 + 能力核验）** | 在 `services/forge-desktop` 落地 `plugin.mail.{webmailUrl,emailDomain}` 配置声明（`HELUO_RELEASE_CONFIG`），并在 `scripts/lib/release-config.mjs` / `scripts/build-employee-package.mjs` 完成 `mail` 命名空间和 `config.mail` 交付链路；复用 `auth-frame.mjs` 的隔离登录窗（预填锁 `#uid` + 2FA + 30 天信任分区 + 30s 隐藏静默窗）、私有内部 IPC `heluo-coremail-auth` 与 IAM 登出熔断；同步确认企业 Coremail `folderRole`、Sent 关联查询与可选 OAB 只读能力（详设见[模块 11](11-desktop-auth-and-session-bridge.md)） | 确认 `040K-Q1`（分网单/双地址）、`040K-Q3`（IAM email 映射）与 `040H-Q2`（Coremail 能力清单） | 桌面壳单测与受控企业账号通过 Origin 白名单、IAM 邮箱绑定与错绑拒收、预填锁、隐藏窗 30s 收口、零密码留存与 IPC 隔离断言（`V1-M0-01`）。**未通过则 Stage 1 仅运行 M1 离线虚拟传输，不启用实网。** |
| **M1-P 策略公开内容扫描端口（本仓前置）** | `@heluo/forge-core-policy` 在现有 `ctx.policy` 服务上新增只读 `contentScanInfo`/`scanContent`/`redactExcerpt`；不改变既有 gate 判定、不复制规则；契约测试覆盖 `verified`/`absent`/`invalid`/`unavailable`、`ruleSetVersion`、`maxPayloadBytes`、`skipped`/`truncated` 与零原文日志 | 策略组评审；M1 DLP 开工前合入 | `node --test packages/forge-core-policy/test/content-scan-service.test.mjs` 通过；邮件插件只经 `ctx.inject(['policy'])` 消费，不出现 `@heluo/forge-core-policy` 导入或依赖 |
| **M1 离线安全核心（本仓可独立构建/测试）** | 新包、多文件 React+TSX+CSS 及 `esbuild` 打包链、SQLite 迁移、digest、DLP 适配、`SendCoordinator`、`FakeTransport`、HTTP/Client 列表阅读写信与发送交互、单元/集成测试与静态守卫 | M0 端口形状草案；不依赖真实认证 | `node --test packages/forge-plugin-mail/test/unit/*.test.mjs`、`.../test/integration/*.test.mjs`、`pnpm --filter @heluo/forge-plugin-mail run check`（含 `check-generated` + `tsc --noEmit`）、`node scripts/check-docs.mjs .` 全部通过；无真实网络调用 |
| **M2 真实传输、保活与随包受控验收** | 实现方案 P2 的 `session-store.mjs`（`ctx.credentials`）、`keepalive.mjs`（低频只读 `ping` 三态分诊）与 `host-coremail.mjs`；基于 M0 登录桥在受控测试账号完成真实同步/读取/发送/取消/已知失败/未知对账与保活验收；按 `deploy/build.json`（先 `disabledExtensions` 默认禁用、按需启用）登记随员工包交付 | M0 批准且 M1 通过 | 受控账号实测记录完整；未知不重投；随包交付与安全审批通过 |

## 4. 文件边界、前端工程形态与实施步骤

### 4.1 前端工程形态（原生 DSH 插件 + TSX 多文件源码 + `esbuild` 单文件产物）

遵循 `@heluo/forge-plugin-skills-manager` 的成熟工程范式，彻底消除“单文件手写大页面”与“多文件源码无法直接挂载 DSH”的矛盾：

1. **运行态零主面板 iframe**：运行态为标准原生 DSH 插件（共享宿主 React `external: true`、`--dsw-*` Tokens、IAM、焦点与快捷键）；仅阅读区不可信邮件 HTML 使用 `srcdoc` 沙箱 iframe。
2. **开发态多文件 React + TSX + CSS**：UI 按组件拆分为 `src/ui/*.tsx` 与 `src/ui/styles/*.css`，直接复用 `@heluo/forge-ui/jsx-runtime`（不维护独立的 `src/client-jsx-runtime.ts`）。
3. **构建态确定性单文件打包**：`scripts/build.mjs` 使用 `esbuild`（`loader: { '.css': 'text' }`）将样式注入带 `data-plugin-css="@heluo/forge-plugin-mail/client.css"` 标记的单实例 `<style>`，卸载时移除，并打包输出至 `lib/client.js`；`package.json` `exports` 指向 `./lib/client.js`。同步提供 `scripts/check-generated.mjs`（SHA-256 校验产物与源码一致）并接入根 `check:static`、`tsc --noEmit` 与跨文件导入图/符号所有权静态守卫。
4. **开发态独立预览台**：提供 `dev/preview.html` + `dev/mock-host.ts` 供本地浏览器快速走查视觉与交互，严格排除在 `package.json` `files` 发布白名单之外。

### 4.2 Stage 1 文件 allowlist（新建与 M1-P 策略公开端口）

| 路径 | 动作 | 里程碑 | 内容 / 完成判据 |
| --- | --- | --- | --- |
| `packages/forge-plugin-mail/package.json` | Create | M1 | 私有包 `@heluo/forge-plugin-mail`，`private: true`；`files` 白名单含 `lib/`、`src/`、`locale/`、`icon.svg`、`cordis.patch.yml`、`docs/DETAIL.zh.md`、`docs/DETAIL.md`（排除 `dev/`）；声明 `build`/`check`/`test` 脚本、`engines.dsh`、`dsh.manifestVersion: 1`、`dsh.bundle.patch`、`dsh.client` 与 `peerDependencies["@heluo/forge-enterprise-bundle"]`（源码 `workspace:*`，发布包精确版本）；不得声明 `@heluo/forge-core-policy` 依赖 |
| `packages/forge-plugin-mail/tsconfig.json` | Create | M1 | `jsx: "react-jsx"`、`jsxImportSource` 指向 `@heluo/forge-ui`，供 `tsc --noEmit` 静态检查 |
| `packages/forge-plugin-mail/cordis.patch.yml` | Create | M1 | 用 `cordis:group`（稳定组 ID `heluo-mail-gate`）包裹邮件插件 Host 行，`inject` 同时声明 `forgeEnterpriseBase: true` 与 `forgeEnterpriseBase@<精确底座版本>: true`；`dsh.client` 随该插件清单加载；Stage 1 无工具/Skill/LLM 子插件 |
| `packages/forge-plugin-mail/scripts/build.mjs`、`scripts/check-generated.mjs` | Create | M1 | `esbuild` 确定性打包 `src/client.ts` → `lib/client.js` 与 SHA-256 漂移守卫 |
| `packages/forge-plugin-mail/lib/client.js`、`lib/THIRD-PARTY-NOTICES.txt` | Create | M1 | 经构建脚本生成的 WebUI 单文件产物及第三方依赖声明（如 `pinyin-pro`、白名单 HTML 净化库） |
| `packages/forge-plugin-mail/locale/{zh,en}.json`、`icon.svg` | Create | M1 | `locale/zh.json` 与 `locale/en.json` 的 `meta` 分别声明 `title`、`description`、`detail`；`meta.detail` 指向随包 `docs/DETAIL.zh.md` / `docs/DETAIL.md`，首行严格匹配同语言 `meta.title`；中文为主，稳定错误码映射；`16×16` 线性 SVG（`currentColor`） |
| `packages/forge-plugin-mail/src/client.ts` | Create | M1 | WebUI 槽位注册入口（JSX 运行时复用 `@heluo/forge-ui/jsx-runtime`）；不持有权威权限 |
| `packages/forge-plugin-mail/src/ui/{App,MailList,Reader,Compose,RecipientPicker,SendJobStatus,Settings}.tsx` | Create | M1 | 高密度列表/阅读、纯文本写信、智能收件人选择器、确认/发送状态、受保护名单与设置 UI |
| `packages/forge-plugin-mail/src/ui/styles/{tokens,layout,list-reader,compose,overlays}.css` | Create | M1 | 模块化 CSS，统一 `.fmail-root` 根作用域、`--dsw-*` Token 映射与 `cqi` 容器查询 |
| `packages/forge-plugin-mail/dev/{preview.html,mock-host.ts}` | Create | M1 | 仅本地开发走查用预览壳与 Mock Host（不进入发布包） |
| `packages/forge-plugin-mail/src/index.mjs`、`src/routes.mjs` | Create | M1 | Host `apply(ctx)` 与 §5 HTTP API 注册；逐请求校验 IAM 与账号作用域 |
| `packages/forge-plugin-mail/src/domain/{digest,drafts,contacts-ranking,contact-bindings,oab-sync,protected-recipients,spam-authority,dlp,html-sanitizer,send-gate,send-coordinator,sent-reconciler,audit,settings}.mjs` | Create | M1 | Stage 1 全部领域权威服务；零自有 DLP 正则表，零手写正则 HTML 解析器 |
| `packages/forge-plugin-mail/src/store/{sqlite,migrations}.mjs` | Create | M1 | WAL、`foreign_keys=ON`、`busy_timeout=5000`、`synchronous=NORMAL` 与 §6 迁移 |
| `packages/forge-plugin-mail/src/transport/{port,error-map,fake}.mjs` | Create | M1 | 传输端口接口、稳定错误分类与确定性测试替身 |
| `services/forge-desktop/enterprise-config.mjs`、`docs/contracts/release-config.schema.json` | Modify | M0 | 在 W0 包骨架已存在后注册 `forge-plugin-mail` 与 `plugin.mail.{webmailUrl,emailDomain}`（`HELUO_RELEASE_CONFIG`）；运行 `node scripts/env-contract.mjs report` 并重生成 Schema |
| `scripts/lib/release-config.mjs`、`scripts/build-employee-package.mjs`、`tests/env-contract.test.mjs`、`tests/build-employee-package.test.mjs`、`tests/build-employee-package/extensions-and-config.test.mjs` | Modify | M0 | 把 `mail` 加入 `NAMESPACE_ORDER` 并关联 `role: mail`；为 `mail` 段补验证、条件必填、统一配置 `config.mail` 与 manifest `configKeys`；补登记表、正反例与未列入时不交付的测试 |
| `services/forge-desktop/src/{coremail-login,coremail-channel}.mjs`、`src/main.mjs`、`test/coremail-{login,channel}.test.mjs` | Create/Modify | M0 | 复用 `auth-frame.mjs` 实现壳内隔离登录窗（预填锁 `#uid` + 2FA + 30 天信任分区 + 30s 隐藏静默窗）、私有 IPC `heluo-coremail-auth` 与 IAM 登出熔断 |
| `packages/forge-plugin-mail/src/transport/{host-coremail,session-store,keepalive}.mjs` | Create | M2 | 方案 P2 受控传输适配器、独立 `ctx.inject(['credentials'])` 加密会话存储（零密码、零业务 SQLite）与低频只读 `ping` 三态保活；M1 不创建 |
| `deploy/build.json` | Modify | M2 | 登记 `forge-plugin-mail` 随员工包交付（未达正式默认启用红线前同时列入 `disabledExtensions`） |
| `packages/forge-plugin-mail/test/unit/*.test.mjs`、`test/integration/*.test.mjs`、`test/contract/*.test.mjs` | Create | M1/M2 | 单测、FakeTransport 端到端集成测试、静态守卫（CSS/导入图/符号所有权）与 M0 契约测试 |
| `packages/forge-plugin-mail/README.md`、`docs/DETAIL.zh.md`、`docs/DETAIL.md` | Create | M1 | README 面向开发与当前边界；两份 DETAIL 首行分别严格匹配同语言 `meta.title`，按 P10 三段式（一句话概述、`## 主要功能`/`## Features` 3 条左右、`## 使用方式`/`## Usage` 2–3 步），面向终端用户，无内部实现/开发命令/越界链接；`meta.detail` 不得指向 README.md |
| `packages/forge-core-policy/src/{installer,content-scan}.mjs` | Modify/Create | M1-P | 仅在现有 `ctx.policy` 服务新增只读 `contentScanInfo`/`scanContent`/`redactExcerpt`；复用现有 `compileContentRules`/`scanPayloads`/`redactExcerpt`，不改变既有 gate 判定；由策略组独立 PR 合入 |
| `packages/forge-core-policy/test/content-scan-service.test.mjs` | Create | M1-P | 公开端口契约测试：`verified`/`absent`/`invalid`/`unavailable`、`ruleSetVersion`、`maxPayloadBytes`、`skipped`/`truncated`、无原文日志；邮件插件无内件导入/依赖的静态守卫 |
| `packages/forge-core-policy/README.md` | Modify | M1-P | 记录公开内容扫描服务契约与调用示例 |

**阶段修改边界**：M1 离线核心阶段不修改 `services/forge-desktop/enterprise-config.mjs` 与 `deploy/build.json`；M0/M2 阶段仅按[模块 11](11-desktop-auth-and-session-bridge.md) 受控修改 `enterprise-config.mjs`、`docs/contracts/release-config.schema.json`、`services/forge-desktop/src/{coremail-login,coremail-channel,main}.mjs` 与 `deploy/build.json`。全程不修改任何其他业务插件代码；`packages/forge-core-policy/**` 仅允许 M1-P 前置 PR 新增公开只读内容扫描端口，不得改变既有 gate 判定、复制规则或让邮件插件直接导入该包。

### 4.3 实施顺序（每步独立可测）

1. 建包骨架、`esbuild` 构建链、`check-generated`、`tsc --noEmit` 与静态隔离守卫。
2. 落 §6 `STRICT` 迁移与存储层；运行迁移幂等、作用域隔离、软解绑与逆拓扑清理测试。
3. 先合入 M1-P 公开内容扫描端口；落 §7 `digest` 与 `MailDlp`（经 `ctx.policy.scanContent` fail-closed）；验证固定测试向量与全量枚举分支。
4. 落账号/文件夹/消息同步、`SpamAuthority`、`OabSyncAuthority`、`ContactsRankingEngine` 与 `ContactBindingAuthority`。
5. 落草稿锁、受保护名单、单一发送确认、`SendCoordinator`、`SentReconciler`、`SettingsAuthority` 与零正文审计；故障注入覆盖 §8 全部窗口。
6. 落 §5 Host 路由与 15 错误码 HTTP 状态映射契约测试。
7. 落多文件 TSX/CSS UI 与本地预览台；验证四档空间布局、`srcdoc` + CSP 沙箱、键盘/IME/焦点闭环与零延期入口。
8. M1 全量测试与静态守卫通过 → M0 桌面壳融合登录桥联审 → M0 通过后实现 `host-coremail.mjs` 并执行 M2 受控验收与随员工包受控上线评审。

## 5. Stage 1 Host API（`ctx.webServer` 下相对前缀 `/mail/v1`）

所有请求由 Host 注入当前 IAM 主体；Body 不接受员工 ID 或内部账号越权字段。写请求须同源、JSON 并走 Host CSRF/连接保护。错误统一 `{error:{code,message?,retryable:boolean,details?}}`，任何 4xx/5xx 不泄露服务器原始错误文本。

### 5.1 稳定错误码与 HTTP 状态码映射

| 错误码 | HTTP 状态码 | `retryable` | 语义 |
| --- | ---: | --- | --- |
| `IAM_DENIED` | `401` / `403` | `false` | 未登录/令牌失效（401）或无权访问目标资源（403） |
| `SESSION_EXPIRED` | `401` | `false` | Coremail 宿主会话过期或被撤销，须重新认证 |
| `MAIL_NOT_BOUND` | `409` | `false` | 当前员工尚未绑定企业邮箱账号 |
| `INVALID_INPUT` | `400` | `false` | 缺少必填字段、邮箱格式非法、未知字段、附件输入或超 `262144` 字节 |
| `NOT_FOUND` | `404` | `false` | 当前账号作用域内对象不存在（跨账号对象亦统一返回 404，不泄露存在性） |
| `STALE_REVISION` | `409` | `false` | 草稿/设置/受保护名单 CAS 版本或摘要不匹配，或草稿已因存在有效作业被锁定 |
| `CONFIRMATION_STALE` | `409` | `false` | 发送确认已过期、已消费、已取消或绑定的草稿/策略/规则版本已漂移 |
| `SEND_NOT_CANCELLABLE` | `409` | `false` | 作业已过 `cancelBefore`、已被领取或已达终态，不可取消 |
| `DLP_BLOCKED` | `422` | `false` | 命中共享规则 `hard` 阻断，不可绕过 |
| `DLP_CONFIRM_REQUIRED` | `409` | `false` | 命中 `confirm` 规则，须经 `POST /confirmations/:id/confirm` 显式确认 |
| `PROTECTED_CONFIRM_REQUIRED` | `409` | `false` | 命中受保护收件人名单，须经 `POST /confirmations/:id/confirm` 显式确认 |
| `SAFETY_UNAVAILABLE` | `503` | `false` | 组织策略 `invalid`、规则编译/扫描异常、`skipped`/`truncated` 或受保护策略损坏 |
| `TRANSPORT_UNAVAILABLE` | `503` | `true` | M0 登录桥或 M2 受控传输未就绪，或远端服务暂不可达 |
| `SENT_UNKNOWN` | `202` / `504` | `false` | 投递结果无法确认（作业查询返回 202 状态快照；同步等待超时返回 504），严禁自动重投 |
| `RATE_LIMITED` | `429` | `true` | 触发远端或对账/同步频控限流 |

### 5.2 端点契约

| Method & path | 请求 / 响应关键字段 | 约束 |
| --- | --- | --- |
| `GET /bootstrap` | → `{visible,reachability:{reachable,reason},account,bound,localReadOnly,auth:{state,email,reason?,lastVerifiedAt?},transport:{available,reason?},capabilities:{supportsFolderRole,supportsSentLookup,supportsOab,supportsReadState,supportsAttachmentDownload,supportsNativeFileActions,supportsRecall},settings,sync,unreadCount,activeDraftCount}` | 只读；未连接也返回 200。`bound` 保留且恒等于 `auth.state === 'connected'`；`localReadOnly` 仅在 IAM 实时有效、本机存在匹配主体的活跃 `account_binding`、`mismatchBlocked` 为假、且处于 `needs-login` / `authorizing` / `unavailable(transport-unavailable)` 时为 `true`（`account-mismatch`、`config-missing`、`email-unmapped` 或首次未绑定恒为 `false`）；`visible` 在远端可达或处于本机活跃绑定离线降级态时为 `true`；`localReadOnly = true` 时 Host 仅放行最小本地只读路由与已落盘 `ready` 附件读取/原生文件动作，严禁远端网络请求与任何写操作，且 `capabilities` 仅保留本地能力（`supportsReadState`/`supportsAttachmentDownload`/`supportsRecall`/`supportsOab`/`supportsSentLookup` 恒为 `false`）；`settings` 仅在 `bound` 或 `localReadOnly` 时返回（其余为 `null`）；`unreadCount` 在 `bound` 或 `localReadOnly` 时返回本地/收件箱未读数（否则 `null`）；`priorityUnreadCount`/`outstandingCommitmentsCount`/`relayBanner`/`activeDraftCount` 仅在 `bound` 时返回实时值（非 `bound` 为 `0`/`null`）；Client 首次响应前只在本地渲染 `checking` 骨架 |
| `POST /auth/start` | `{revalidate?: boolean}` → `202 {auth}`（`state:'authorizing'`）；已连接默认返回 `200 {auth}`，`revalidate: true` 时重新进入 `authorizing` | 仅 IAM 主体当前唯一账号；从 `needs-login`、`unavailable(account-mismatch)` 或显式 `connected + revalidate:true` 发起，已有 `authorizing` 复用同一单飞 attempt 不叠窗；其他 `unavailable` 返回 `409 MAIL_NOT_BOUND`，Client 不应对其提供登录按钮 |
| `POST /auth/cancel` | `{}` → `200 {auth}` | 幂等取消当前 `authorizing` attempt；仅影响当前 IAM 主体的连接，不改变 `needs-login`/`connected` 的已落盘会话 |
| `POST /sync` | `{folderId?,cursor?}` → `{started,syncToken,folderCount,messageCount,nextCursor?,updatedAt}` | 每账号单在途；传入 `cursor` 时必须同时提供 `folderId`，用于增量翻页拉取服务端更早邮件并更新 `mail_folder.sync_cursor`；不替代读取授权 |
| `GET /folders` | → `{inboxUnreadCount,folders:[{id,name,role,depth,cachedCount,unreadCount?,totalCount?,syncCursor?}]}` | 只返回当前 account，按用户心智顺序（收件箱 → 草稿箱 → 已发送 → 归档/自定义 → 已删除 → 垃圾/病毒）及组内 `sort_order ASC, display_name ASC` 排序；`syncCursor` 非空表示服务端仍有更早分页；`inboxUnreadCount` 为收件箱权威未读合计数（未知时为 `null`） |
| `GET /messages?folder=&cursor=&limit=&q=&unreadOnly=&hasAttachment=&priority=&triageState=&excludeArchived=` | → `{items:[{id,folderId,spamState,direction,isRead,from,toSummary,hasAttachment,subject,snippet,receivedAt,hasHtml,priority,prioritySource,triageState,snoozeUntil?,threadId,threadCount,replied}],totalCount,nextCursor}` | `limit` 默认 50 最大 100；`q` 经 `trim()` 后最大 64 字符并转义 SQL `LIKE` 通配符；`priority` 支持逗号分隔 `P0,P1,P2` 多值筛选；未传 `triageState` 且 `excludeArchived=1` 时隐藏已归档；`totalCount` 为当前筛选匹配总数 |
| `GET /messages/:id` | → `{id,folderId,spamState,direction,isRead,headersWhitelist,from,to,cc,subject,receivedAt,bodyView:{kind:"html\|text",sanitizedHtml?,viewToken?,text?},bodyHydrated,bodyUnavailableReason,hasAttachment,attachments:[{id,fileName,mimeType,byteSize,isInline,kind,contentId?,cache?}],priority,prioritySource,triageState,snoozeUntil,undoExpiresAt,threadId,replied,recall}` | `clean` 邮件在线读取/重读采用 `rich` 沙箱模式（离线旧缓存仅返回兼容视图而不覆写库），并异步注册 `clean` 附件至低优静默缓存队列（`cache:{status,receivedBytes,totalBytes,byteSize,sniffedMime,errorCode,manualRequired,dangerousOpen,nativeActionsAvailable}`）；`localOnly` 或远端探测离线（`networkOffline`）时跳过远端水合与后台附件登记，未缓存正文返回 `bodyHydrated: false`、`bodyUnavailableReason: 'remote_deleted' \| 'offline_uncached'`（否则 `null`）与已缓存摘要 `snippet`；`spam`/`unknown` 在 Host 侧强制重清洗为 `strict` 模式（仅 `spam` 锁定正文选择），绝不下发含可点 `href` 或富媒体图片占位的缓存 HTML |
| `GET /messages/:id/attachments` | → `{attachments:[{...meta,cache}],spamBlocked:boolean}` | 仅当前账号；返回最新本机附件缓存状态快照，供下载中轮询刷新（零文件名审计） |
| `GET /messages/:id/attachments/:attachmentId/preview` | → `{preview,fileName,mimeType,byteSize}` | 仅 `clean` 邮件；通过 `attachmentStore` 读取本机缓存（未就绪自动提权，零云端直读），返回 DOCX/XLSX/PPTX（`<= 25 MB`）、CSV/TSV（`<= 5 MB`）或经 `parse5` 净化的 Markdown（`<= 2 MB`）只读预览载荷；加密、损坏、超限、超时均返回 `400 INVALID_INPUT` 与稳定 `details.reason`；`localReadOnly` 下未缓存附件不写库并直接返回 `503 TRANSPORT_UNAVAILABLE`（`details.reason: 'offline-attachment-not-cached'`）；审计零文件名 |
| `POST /messages/:id/attachments/archive` | `{attachmentIds?:string[]}` → `application/zip` 二进制流 | 仅 `clean` 邮件；选定 `2..50` 个非内联附件（总原体积 `<= 100 MB`），逐项经 `attachmentStore` 提权读取本机缓存后打包为 UTF-8 去重 ZIP（`nosniff` + 沙箱 CSP + `no-store`）；`localReadOnly` 下包含未缓存附件时返回 `503 TRANSPORT_UNAVAILABLE`（`details.reason: 'offline-attachment-not-cached'`）；审计零文件名与路径 |
| `POST /messages/:id/attachments/:attachmentId/prepare` | `{wait?:boolean}` → `{attachment:{...meta,cache}}` | 仅 `clean` 邮件；将附件按需提权加入流式下载队列并执行单飞去重（`wait: true` 返回 `200`，`wait: false` 返回 `202`；支持大附件与 TRS 超大附件链接） |
| `POST /messages/:id/attachments/:attachmentId/cancel` | `{}` → `{attachment:{...meta,cache}}` | 取消在途流式下载并清理 `.tmp/*.part` 临时文件，返回最新附件状态快照 |
| `POST /messages/:id/attachments/:attachmentId/open` | `{confirmDangerous?:boolean}` → `{ok:true}` | 仅 `clean` 邮件且 `supportsNativeFileActions === true`；高危扩展名未传 `confirmDangerous: true` 时返回 `409`；`localReadOnly` 下未缓存附件返回 `503 TRANSPORT_UNAVAILABLE`（`offline-attachment-not-cached`）；审计零文件名与路径 |
| `POST /messages/:id/attachments/:attachmentId/reveal` | `{}` → `{ok:true}` | 仅 `clean` 邮件且 `supportsNativeFileActions === true`；调用系统文件管理器定位已缓存文件；`localReadOnly` 下未缓存附件返回 `503 TRANSPORT_UNAVAILABLE`（`offline-attachment-not-cached`） |
| `POST /messages/:id/attachments/:attachmentId/save-as` | `{}` → `{ok:true,cancelled?:boolean}` | 仅 `clean` 邮件且 `supportsNativeFileActions === true`；调用系统另存为对话框并拷贝，永不返回宿主完整路径；`localReadOnly` 下未缓存附件返回 `503 TRANSPORT_UNAVAILABLE`（`offline-attachment-not-cached`） |
| `GET /attachments/cache/stats` | → `{usedBytes,quotaBytes,readyCount,downloadingCount,failedCount,protectedCount,autoDownloadMaxBytes}` | 返回当前账号本机附件缓存占用、配额与受保护计数 |
| `POST /attachments/cache/clear` | `{confirm:true}` → `{clearedCount,freedBytes,keptProtectedCount,residualCount,stats}` | 二步确认清理当前账号非受保护已缓存附件（保留活跃读租约、活跃草稿/非终态发送作业引用及外部占用未能删除的文件） |
| `GET /messages/:id/attachments/:attachmentId/download?inline=` | 本机缓存二进制流（`x-content-type-options: nosniff`、`cache-control: no-store`） | 仅 `clean` 邮件可用（`spam`/`unknown` 返回 `400`）；经 `attachmentStore` 读取本地受控缓存并持有活跃读租约（`<= 2 GB`）；`localReadOnly` 下未缓存附件不写库并返回 `503 TRANSPORT_UNAVAILABLE`（`details.reason: 'offline-attachment-not-cached'`）；`<= 100 MB` 安全光栅图/PDF 与 `<= 2 MB` 纯文本经魔数/主动标记校验后放行 `inline`，其余或伪装强制 `attachment` + `application/octet-stream` + 沙箱 CSP；审计零文件名 |
| `GET /messages/:id/remote-image?url=` | 光栅图片字节流（`x-content-type-options: nosniff`、`content-security-policy: sandbox; default-src 'none'`） | 仅 `clean` 邮件可用；固定已校验解析 IP 防 DNS rebinding、IPv6 仅放行 `2000::/3`、3 跳逐跳重校验、`10s`/`10 MB`/6 类光栅 MIME；所有拒绝统一 `400 INVALID_INPUT (remote-image-blocked)` |
| `POST /messages/:id/read-state` | `{isRead:boolean}` → `{id,isRead,folderId,folderUnreadCount,inboxUnreadCount}` | 同源 + CSRF；经传输端口写回服务端已读状态并以条件更新 `is_read != ?` 原子维护本地 `mail_message.is_read` 与 `mail_folder.unread_count`、记零正文审计；传输不支持时返回 `503 TRANSPORT_UNAVAILABLE` |
| `GET /drafts?state=&limit=&cursor=` | → `{items:[{draftId,kind,revision,state,lockedByJobId?,lockedByJobState?,subject,toSummary,snippet,updatedAt}],nextCursor}` | 列出当前账号草稿摘要（`toSummary` 仅含 `to`、不含 `bcc`；`state=active` 时排除已关联终态 `sent` 作业的草稿），供恢复未发草稿与锁定状态展示 |
| `POST /drafts` | `{kind:"new\|reply\|reply_all\|forward",sourceMessageId?,to:[],cc:[],bcc:[],subject,text,html?,includeSignature?}` → `{draftId,revision,draftDigest}` | `html` 经 `sanitizeComposeHtml`（`parse5` 白名单，上限 `512 KB`）净化；地址规范化且重复拒绝；来源为 `spam` 拒绝；`includeSignature === false` 时跳过个人签名追加 |
| `GET /drafts/:id` | → Host 快照含 `revision`、`draftDigest`、`html?`、`attachments[]`、`sourceAttachments[]`、`lockedByJobId?`、`lockedByJobState?` 与可编辑字段 | 仅当前账号草稿；`sourceAttachments` 仅暴露 `clean` 非内联可携带原附件元数据 |
| `PATCH /drafts/:id` | `{expectedRevision,patch:{...}}` → `{revision,draftDigest}` | 原子 CAS（含可选 `html` 净化）；若草稿存在有效/已发 `mail_send_job`，返回 `STALE_REVISION` 拒绝修改；同时作废同草稿残留的 `valid` 确认单 |
| `POST /drafts/:id/attachments` | 原始二进制体 + `?expectedRevision=` + `x-fmail-filename` / `x-fmail-mime` → `201 {attachment,revision,draftDigest,attachments}` | 同源 + CSRF；单草稿 `<= 20` 个、单文件与总体积 `<= 25 MB`；原子写入 `mail_draft_attachment` 并递增修订、重算 `draftDigest`（绑定附件元数据与 `sha256`）、失效 `valid` 确认单，审计零文件名 |
| `POST /drafts/:id/attachments/from-message` | `{expectedRevision,sourceMessageId,sourceAttachmentId}` → `201 {attachment,revision,draftDigest,attachments}` | 仅允许 `spam_state === 'clean'` 源邮件附件；优先经 `attachmentStore` 读取本机缓存（未就绪时自动触发受控准备），并按 `<= 25 MB` 外发草稿附件上限原子暂存并更新修订/摘要/确认失效 |
| `GET /drafts/:id/attachments/:attachmentId/download` | 二进制字节流（`x-content-type-options: nosniff`、`content-security-policy: sandbox; default-src 'none'`、`content-disposition: attachment`、`cache-control: no-store`） | 仅当前账号草稿暂存附件下载，禁止内联渲染 |
| `DELETE /drafts/:id/attachments/:attachmentId` | `?expectedRevision=` → `200 {revision,draftDigest,attachments}` | 同源 + CSRF；删除暂存附件并递增修订、重算 `draftDigest`、失效 `valid` 确认单 |
| `POST /drafts/:id/cancel` | `{expectedRevision}` → `{state:'cancelled',revision}` | 可恢复软取消并清理关联 `mail_draft_attachment`；若草稿存在有效/已发 `mail_send_job`，返回 `STALE_REVISION` 拒绝取消；同时作废同草稿残留的 `valid` 确认单 |
| `POST /drafts/:id/send` | `{expectedRevision,expectedDigest,idempotencyKey}` → `{kind:'job',sendJobId,state,cancelBefore?}` 或 `{kind:'confirmation',confirmationId,challenges:[{kind:'dlp_confirm'\|'protected_recipients',ruleIds?,redactedExcerpts?,matchedAddresses?}],expiresAt}` | 首次提交发送入口；**不接受 `confirmationId`**；无需确认时按 `idempotencyKey` 幂等建作业并按 `cancelBefore` 注册单次自动到期调度，需确认时返回挑战明细供 UI 展示 |
| `POST /confirmations/:id/confirm` | `{expectedDigest,idempotencyKey}` → `{sendJobId,state,cancelBefore?}` | **确认后建作业的唯一入口**；仅本人当前账号；单次消费并同事务创建 `mail_send_job`（`confirmation_id UNIQUE`），按 `cancelBefore` 注册单次自动到期调度；重放同 `idempotencyKey` 幂等返回已建作业 |
| `POST /confirmations/:id/cancel` | `{}` → `{state:'cancelled'}` | 幂等 |
| `GET /send-jobs?state=&activeOnly=&limit=&cursor=` | → `{items:[{id,state,cancelBefore?,dispatchBefore?,draftId,revision,errorCode?,updatedAt,subject,recipientCount}],nextCursor}` | 列出当前账号发送作业摘要（仅返回主题与总收件人数，不返回地址或正文），按活跃/待确认态（`pending_undo\|ready\|sending\|sent_unknown`）优先、更新时间倒序排列；`activeOnly=1\|true` 仅返回上述 4 个活跃态，与 `state` 合取过滤，非法 `state` 返回 `400 INVALID_INPUT` |
| `GET /send-jobs/:id` | → `{id,state,cancelBefore?,dispatchBefore?,draftId,revision,digest,errorCode?,sentAt?,subject,recipientCount,reconcile?}` | 只读；不返回地址或正文；遇 `pending_undo` / `ready` 时幂等补挂到期调度兜底 |
| `POST /send-jobs/:id/cancel` | `{}` → `{id,state}` | 仅 `pending_undo` 且 Host 时钟早于 `cancelBefore`；与到期领取竞态原子并清理已挂调度定时器 |
| `POST /send-jobs/:id/reconcile` | `{}` → `200`/`202 {state:"sent\|sent_unknown",evidence?:"server_ack\|sent_lookup\|null",reason?:"lookup_unsupported\|lookup_error\|not_found",checkedAt}` | 只读、限频（30s 超时/5 分钟一次/单账号单在途）；未收敛返回 `202` 与 `reason`；人工 `mark_sent` 作业返回 `evidence: null`（不伪造服务端强回执）；并发终态保护绝不覆写已处置作业 |
| `POST /send-jobs/:id/resolve` | `{resolution:"mark_sent\|unlock_draft\|retry_edit\|discard_draft",confirm:true}` → `{...SendJobSnapshot,draftUnlocked,draftDiscarded}` | 仅允许 `sent_unknown`（四类处置）或 `failed_known`（禁 `mark_sent`）；`confirm !== true` 返回 `400 INVALID_INPUT`，跨账号返回 `404 NOT_FOUND`，其余状态返回 `409 STALE_REVISION`；`unlock_draft` / `retry_edit` / `discard_draft` 分别以 `MANUAL_UNLOCK` / `MANUAL_RETRY_UNLOCK` / `MANUAL_DISCARD` 转 `cancelled`（`discard_draft` 同事务软删活跃草稿并取消残留 `valid` 确认单）；绝不自动重投、绝不伪造 `mail_sent_evidence` |
| `GET /contacts/suggest?query=&limit=&context=` | → `{candidates,total,selfDept,frequentEmails,boundEmails,cooccurringEmails}` | `limit` 范围 `1..20`，`context` 最多 20 个邮箱；`Cache-Control: no-store`；仅扫描 `spam_state = 'clean'` 邮件与本账号本地发件记录；`candidates[]` Schema 见 §5.3 |
| `GET /contact-bindings` | → `{bindings:[{normalizedName,displayName,email,updatedAt}]}` | 仅返回当前账号显式绑定 |
| `PUT /contact-bindings` | `{displayName,email}` → `{normalizedName,displayName,email,replaced}` | NFKC 规范化与邮箱校验；同事务写零正文审计 |
| `DELETE /contact-bindings/:normalizedName` | `{deleted:boolean}` | 仅删除当前账号绑定；写零正文审计 |
| `POST /contacts/oab/sync` | `{}` → `{started,syncedCount?,updatedAt?}` | 显式触发 OAB 刷新；每账号单在途；无 OAB 能力时返回 `TRANSPORT_UNAVAILABLE` |
| `GET /protected-recipients` | → `{status,version,recipients,available}` | 仅当前账号策略 |
| `PUT /protected-recipients` | `{expectedVersion,recipients:[address...]}` → `{version,status:'ready'}` | 完整替换 + CAS；审计仅记条数 |
| `POST /protected-recipients/reset` | `{confirm:true}` → `{status:'ready',version,recipients:[]}` | 仅损坏/不可用后重建；重新 IAM 并写审计 |
| `GET /settings` | → `{syncIntervalSec,oabSyncIntervalSec,undoDelayMs,signatureText,internalDomains,trustedImageSenders,autoDownloadMaxBytes,updatedAt}` | 读取当前账号本地设置快照（`autoDownloadMaxBytes` 默认 `52428800`） |
| `PATCH /settings` | `{syncIntervalSec?,oabSyncIntervalSec?,undoDelayMs?,signatureText?,internalDomains?,trustedImageSenders?,autoDownloadMaxBytes?}` → 更新后设置快照 | 校验 §9、`autoDownloadMaxBytes`（`0..2147483648`）与域名/邮箱数组上限并持久化至 `mail_settings`；不提供 DLP 开关 |

#### 5.2.1 `auth` 状态快照

```json
{
  "state": "needs-login",
  "email": "<canonicalEmail>",
  "reason": "initial",
  "lastVerifiedAt": null
}
```

- `state`：`needs-login`（可发起连接）、`authorizing`（桌面壳登录窗已打开，单飞等待）、`connected`、`unavailable`。`checking` 是 Client 首次请求前的本地骨架，不是服务端状态。
- `reason`：`needs-login` 时为 `initial` / `session-expired` / `cancelled` / `timeout` / `network` / `transport-unavailable`；`unavailable` 时为 `email-unmapped` / `config-missing` / `transport-unavailable` / `account-mismatch`；`connected` 与 `authorizing` 不带 `reason`。它是稳定的无敏感信息分类，不是原始错误文本。
- `email`：优先取 `profile.email`，缺省时由 `profile.workNo` 推导 `<workNo>@<emailDomain>`，并统一通过 `plugin.mail.emailDomain` 校验后的 `canonicalEmail`；没有合法来源时为 `null`，永不取 `principal.subject` 或 Client 输入。
- `lastVerifiedAt`：最近一次通过 Coremail 探活并落盘会话的 ISO 8601 时间，未连接为 `null`。
- 完整状态转移图与前后端闭环不变量唯一以[模块 11 §8.2](11-desktop-auth-and-session-bridge.md#82-状态机与宿主状态)为准：受保护 `/mail/v1` 端点捕获 `SESSION_EXPIRED` 时同步调用 `authController.markSessionExpired()` 切回 `needs-login(session-expired)`；该对象永不包含 `sid`、Cookie、令牌或密码。`POST /auth/start` / `POST /auth/cancel` 的响应 `auth` 与 `GET /bootstrap` 同形；主面板与设置页共享 `useAuthorizingPolling`，仅在 `authorizing` 时按 `1s` 轮询 `GET /bootstrap`（最长 `300s`，页面隐藏暂停、重新可见立即补拉），设置页未初始化时自动补拉 `GET /bootstrap`。`authorizing` 不持久化，桌面壳或 Host 重启后回到 `needs-login`。

### 5.3 `GET /contacts/suggest` 候选对象 Schema

`candidates[]` 每项由 Host 归一化产出，Client 只渲染不重算：

```json
{
  "email": "string (lowercase normalized)",
  "name": "string",
  "dept": "string",
  "duty": "string",
  "orgRelation": "same_dept | child_dept | parent_dept | sibling_dept | none",
  "badges": ["bound", "cooccurring", "frequent"],
  "ambiguousName": false,
  "disambiguationLabel": "string | null",
  "highlightRanges": {
    "name": [[0, 2]],
    "email": [[0, 4]]
  }
}
```

## 6. SQLite Stage 1 核心 Schema（`node:sqlite` + 全量 `STRICT`）

全套规划统一采用以下基表命名与约束：`STRICT`、JSON 列强制 `CHECK(json_valid(...) = 1)`、所有时间戳统一采用固定宽度 ISO-8601 UTC `TEXT`（`YYYY-MM-DDTHH:MM:SS.sssZ`）。下方 DDL 为 Stage 1 `v1` 核心基表；当前实装库按 `v1 → v2 → v3 → v4 → v5 → v6 → v7 → v8 → v9` 顺序前向幂等迁移至 `schema_version = 9`（含 `v6` 在 `mail_folder`/`mail_settings` 新增 4 列、`v7` 在 `mail_draft` 新增 `html_body TEXT` 并新增 `mail_draft_attachment` 暂存表、`v8` 新增 `mail_attachment_cache` 本机受控附件缓存表与 `mail_settings.auto_download_max_bytes`，以及 `v9` 在 `mail_message` 新增 `remote_deleted_at TEXT` 与部分索引 `idx_mail_message_unhydrated`），完整增量演进见[模块 9](09-sqlite-data-model.md) 与[模块 10](10-native-daily-briefing.md)。

```sql
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;
PRAGMA synchronous = NORMAL;

CREATE TABLE mail_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
) STRICT;
-- schema_version 存 mail_meta；低于当前执行顺序迁移，高于当前拒绝启动

CREATE TABLE account_binding (
  account_id TEXT PRIMARY KEY,
  employee_scope TEXT NOT NULL,
  mailbox_email TEXT NOT NULL,
  bound_at TEXT NOT NULL,
  active INTEGER NOT NULL CHECK(active IN (0, 1)),
  unbound_at TEXT,
  UNIQUE(employee_scope, mailbox_email)
) STRICT;

CREATE TABLE mail_settings (
  account_id TEXT PRIMARY KEY REFERENCES account_binding(account_id) ON DELETE RESTRICT,
  sync_interval_sec INTEGER NOT NULL DEFAULT 60 CHECK(sync_interval_sec BETWEEN 15 AND 3600),
  oab_sync_interval_sec INTEGER NOT NULL DEFAULT 21600 CHECK(oab_sync_interval_sec BETWEEN 3600 AND 86400),
  undo_delay_ms INTEGER NOT NULL DEFAULT 4500 CHECK(undo_delay_ms BETWEEN 0 AND 10000),
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE mail_folder (
  account_id TEXT NOT NULL REFERENCES account_binding(account_id) ON DELETE RESTRICT,
  folder_id TEXT NOT NULL,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('inbox', 'sent', 'archive', 'spam', 'other', 'unknown')),
  unread_count INTEGER CHECK(unread_count IS NULL OR unread_count >= 0),
  sync_cursor TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(account_id, folder_id)
) STRICT;

CREATE TABLE mail_message (
  account_id TEXT NOT NULL REFERENCES account_binding(account_id) ON DELETE RESTRICT,
  message_id TEXT NOT NULL,
  ingest_seq INTEGER NOT NULL CHECK(ingest_seq >= 1),
  server_mid TEXT NOT NULL,
  folder_id TEXT NOT NULL,
  thread_id TEXT,
  direction TEXT NOT NULL DEFAULT 'inbound' CHECK(direction IN ('inbound', 'outbound')),
  is_read INTEGER NOT NULL DEFAULT 0 CHECK(is_read IN (0, 1)),
  spam_state TEXT NOT NULL CHECK(spam_state IN ('clean', 'spam', 'unknown')),
  spam_source TEXT NOT NULL CHECK(spam_source IN ('folder_role', 'server_classifier', 'none')),
  spam_rule_version TEXT NOT NULL,
  from_name TEXT,
  from_addr TEXT,
  to_json TEXT NOT NULL CHECK(json_valid(to_json) = 1),
  cc_json TEXT NOT NULL CHECK(json_valid(cc_json) = 1),
  subject TEXT NOT NULL,
  sent_at TEXT,
  received_at TEXT NOT NULL,
  snippet TEXT NOT NULL DEFAULT '',
  body_text TEXT,
  body_html_sanitized TEXT,
  raw_headers_whitelist_json TEXT NOT NULL CHECK(json_valid(raw_headers_whitelist_json) = 1),
  has_attachment INTEGER NOT NULL DEFAULT 0 CHECK(has_attachment IN (0, 1)),
  attachments_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(attachments_json) = 1),
  updated_at TEXT NOT NULL,
  PRIMARY KEY(account_id, message_id),
  UNIQUE(account_id, ingest_seq),
  UNIQUE(account_id, server_mid),
  FOREIGN KEY(account_id, folder_id) REFERENCES mail_folder(account_id, folder_id) ON DELETE RESTRICT
) STRICT;

CREATE TABLE mail_draft (
  draft_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES account_binding(account_id) ON DELETE RESTRICT,
  revision INTEGER NOT NULL CHECK(revision >= 1),
  state TEXT NOT NULL CHECK(state IN ('active', 'cancelled')),
  kind TEXT NOT NULL CHECK(kind IN ('new', 'reply', 'reply_all', 'forward')),
  source_message_id TEXT,
  from_addr TEXT NOT NULL,
  to_json TEXT NOT NULL CHECK(json_valid(to_json) = 1),
  cc_json TEXT NOT NULL CHECK(json_valid(cc_json) = 1),
  bcc_json TEXT NOT NULL CHECK(json_valid(bcc_json) = 1),
  subject TEXT NOT NULL,
  text_body TEXT NOT NULL,
  thread_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(thread_json) = 1),
  draft_digest TEXT NOT NULL CHECK(draft_digest GLOB 'sha256:*'),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(account_id, draft_id)
) STRICT;

CREATE TABLE mail_draft_revision (
  account_id TEXT NOT NULL,
  draft_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK(revision >= 1),
  digest TEXT NOT NULL CHECK(digest GLOB 'sha256:*'),
  snapshot_json TEXT NOT NULL CHECK(json_valid(snapshot_json) = 1),
  created_at TEXT NOT NULL,
  PRIMARY KEY(account_id, draft_id, revision),
  FOREIGN KEY(account_id, draft_id) REFERENCES mail_draft(account_id, draft_id) ON DELETE RESTRICT
) STRICT;

CREATE TABLE mail_protected_policy (
  account_id TEXT PRIMARY KEY REFERENCES account_binding(account_id) ON DELETE RESTRICT,
  status TEXT NOT NULL CHECK(status IN ('ready')),
  version INTEGER NOT NULL CHECK(version >= 1),
  recipients_json TEXT NOT NULL CHECK(json_valid(recipients_json) = 1),
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE mail_dlp_eval (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  draft_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  digest TEXT NOT NULL CHECK(digest GLOB 'sha256:*'),
  rule_set_version TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK(outcome IN ('pass', 'block', 'confirm_required', 'unavailable')),
  hit_codes_json TEXT NOT NULL CHECK(json_valid(hit_codes_json) = 1),
  created_at TEXT NOT NULL,
  FOREIGN KEY(account_id, draft_id, revision)
    REFERENCES mail_draft_revision(account_id, draft_id, revision) ON DELETE RESTRICT
) STRICT;

CREATE TABLE mail_send_confirmation (
  confirmation_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  draft_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  digest TEXT NOT NULL CHECK(digest GLOB 'sha256:*'),
  protected_version INTEGER NOT NULL,
  rule_set_version TEXT NOT NULL,
  challenges_json TEXT NOT NULL CHECK(json_valid(challenges_json) = 1),
  state TEXT NOT NULL CHECK(state IN ('valid', 'consumed', 'expired', 'cancelled')),
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(account_id, confirmation_id),
  FOREIGN KEY(account_id, draft_id, revision)
    REFERENCES mail_draft_revision(account_id, draft_id, revision) ON DELETE RESTRICT
) STRICT;

CREATE TABLE mail_send_job (
  job_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  draft_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  confirmation_id TEXT UNIQUE,
  idempotency_key TEXT NOT NULL,
  digest TEXT NOT NULL CHECK(digest GLOB 'sha256:*'),
  rule_set_version TEXT NOT NULL,
  protected_version INTEGER NOT NULL,
  state TEXT NOT NULL CHECK(state IN (
    'pending_undo', 'ready', 'cancelled', 'expired_unsent',
    'sending', 'failed_known', 'sent', 'sent_unknown'
  )),
  cancel_before TEXT,
  dispatch_before TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  error_code TEXT,
  sent_at TEXT,
  reconcile_checked_at TEXT,
  UNIQUE(account_id, idempotency_key),
  UNIQUE(account_id, job_id),
  FOREIGN KEY(account_id, draft_id, revision)
    REFERENCES mail_draft_revision(account_id, draft_id, revision) ON DELETE RESTRICT,
  FOREIGN KEY(account_id, confirmation_id)
    REFERENCES mail_send_confirmation(account_id, confirmation_id) ON DELETE RESTRICT
) STRICT;

-- 同一草稿最多一个有效/有最终结果的作业（配合草稿锁定规则，杜绝绕过防重投）
CREATE UNIQUE INDEX mail_one_effective_job_per_draft
  ON mail_send_job(account_id, draft_id)
  WHERE state IN ('pending_undo', 'ready', 'sending', 'sent', 'failed_known', 'sent_unknown');

CREATE TABLE mail_send_attempt (
  account_id TEXT NOT NULL,
  job_id TEXT NOT NULL,
  attempt_no INTEGER NOT NULL CHECK(attempt_no = 1),
  claimed_at TEXT NOT NULL,
  claim_token TEXT NOT NULL UNIQUE,
  attempt_correlation_id TEXT NOT NULL UNIQUE,
  outcome TEXT NOT NULL CHECK(outcome IN ('in_flight', 'accepted', 'rejected_known', 'unknown')),
  updated_at TEXT NOT NULL,
  PRIMARY KEY(account_id, job_id),
  FOREIGN KEY(account_id, job_id) REFERENCES mail_send_job(account_id, job_id) ON DELETE RESTRICT
) STRICT;

CREATE TABLE mail_sent_evidence (
  account_id TEXT NOT NULL,
  job_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('server_ack', 'sent_lookup')),
  server_message_id TEXT NOT NULL,
  observed_at TEXT NOT NULL,
  PRIMARY KEY(account_id, job_id),
  UNIQUE(account_id, job_id, server_message_id),
  FOREIGN KEY(account_id, job_id) REFERENCES mail_send_job(account_id, job_id) ON DELETE RESTRICT
) STRICT;

-- 仅保存 14 级收件人排序与组织亲近度所需最小结构化字段，不落盘手机号与未裁剪 raw JSON
CREATE TABLE mail_oab_contact (
  account_id TEXT NOT NULL REFERENCES account_binding(account_id) ON DELETE RESTRICT,
  email TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  duty TEXT NOT NULL DEFAULT '',
  dept TEXT NOT NULL DEFAULT '',
  org_order INTEGER NOT NULL DEFAULT 0,
  oab_id TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  PRIMARY KEY(account_id, email)
) STRICT;

CREATE TABLE mail_contact_binding (
  account_id TEXT NOT NULL REFERENCES account_binding(account_id) ON DELETE RESTRICT,
  normalized_name TEXT NOT NULL,
  display_name TEXT NOT NULL,
  email TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(account_id, normalized_name)
) STRICT;

CREATE TABLE mail_audit_event (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  account_id TEXT NOT NULL,
  actor_event TEXT NOT NULL,
  action TEXT NOT NULL,
  outcome TEXT NOT NULL,
  code TEXT,
  job_id TEXT,
  draft_id TEXT,
  digest TEXT,
  count INTEGER,
  rule_set_version TEXT
) STRICT;

-- 核心业务与演进索引
CREATE INDEX idx_mail_message_folder_recv ON mail_message(account_id, folder_id, received_at DESC);
CREATE INDEX idx_mail_message_spam_dir ON mail_message(account_id, spam_state, direction, received_at DESC);
CREATE INDEX idx_mail_message_thread ON mail_message(account_id, thread_id, received_at ASC);
CREATE INDEX idx_mail_message_ingest ON mail_message(account_id, ingest_seq ASC);
CREATE INDEX idx_mail_draft_acct_state ON mail_draft(account_id, state, updated_at DESC);
CREATE INDEX idx_mail_send_job_acct_state ON mail_send_job(account_id, state, cancel_before);
CREATE INDEX idx_mail_contact_binding_email ON mail_contact_binding(account_id, email);
CREATE INDEX idx_mail_audit_acct_at ON mail_audit_event(account_id, at DESC);
```

关键约束语义：

- **解除外键级联死锁**：全部业务表对 `account_binding` 统一使用 `ON DELETE RESTRICT`（不再混用 `CASCADE` 与 `RESTRICT`）。日常解绑仅执行**软解绑**（`UPDATE account_binding SET active = 0, unbound_at = ?`），停止同步/发送并清理内存缓存；仅当用户在设置/卸载向导中显式选择“彻底清除该账号本地数据”时，Host 在单个 `BEGIN IMMEDIATE` 事务内按逆拓扑顺序删除子表（`mail_sent_evidence → mail_send_attempt → mail_send_job → mail_send_confirmation → mail_dlp_eval → mail_draft_revision → mail_draft → mail_message → mail_folder → mail_oab_contact → mail_contact_binding → mail_protected_policy → mail_settings → account_binding`），并保留审计记录（或按用户选择整体删库）。
- **全阶段演进锚点**：`mail_folder` 预留 `unread_count`/`sync_cursor`，`mail_message` 预留 `is_read`/`thread_id`/单调递增 `ingest_seq`，使 Stage 2（模块 10 增量晨报游标）与 Stage 3/4（模块 4/5/7 扩展表）无需重建基表。
- **最小化通讯录落盘**：`mail_oab_contact` 仅持久化 `email`、`name`、`duty`、`dept`（规范化 `/` 组织路径）、`org_order` 与 `oab_id`，不保存明文手机号（`mobile`）与无界 `raw_oab_json`；IAM 登出或失效时立即清空内存中的 60s 排序缓存。
- **复合 `account_id` 隔离**：所有草稿修订、DLP、确认、作业、投递尝试与发送证据均使用复合 `(account_id, ...)` 外键，在数据库层阻断跨账号引用；所有业务 SQL 必须带 `WHERE account_id = ?`。`mail_audit_event` 为按设计保留的零正文审计表，不设账号外键，账号彻底清理时保留审计记录或按用户选择整体删库。

## 7. 摘要、共享 DLP 与收件人排序

### 7.1 `draftDigest` 与 `ruleSetVersion`（唯一实现）

`canonical = RFC 8785 JCS(UTF-8 JSON)`；`draftDigest = "sha256:" + lowercase(SHA-256(canonical))`：

```json
{
  "schema": "fmail-draft-digest-v1",
  "employeeScope": "<Host-issued opaque scope>",
  "accountId": "<opaque account_id>",
  "from": "lowercase trimmed mailbox",
  "to": ["mailbox"],
  "cc": ["mailbox"],
  "bcc": ["mailbox"],
  "subject": "NFC string",
  "text": "NFC string with LF line endings",
  "kind": "new|reply|reply_all|forward",
  "sourceMessageId": "opaque or null",
  "thread": {"inReplyTo": "string|null", "references": ["header-id"]},
  "attachments": []
}
```

**共享策略公开服务契约（M1-P 前置，唯一消费面）**：

- 邮件插件不导入 `@heluo/forge-core-policy` 任何子路径，也不在 `package.json` 声明该内件依赖；只在 `forgeEnterpriseBase` 组门内通过 `ctx.inject(['policy'], ...)` 消费 `ctx.policy`。
- 策略包在现有 `ctx.policy` 服务上新增以下只读方法（`schema: "heluo.policy.content-scan.v1"`），并复用现有 `compileContentRules`/`scanPayloads`/`redactExcerpt` 与同一份已编译规则：
  - `contentScanInfo()` → `{ schema, state, ruleSetVersion, maxPayloadBytes }`；`state ∈ verified|absent|invalid|unavailable`，`ruleSetVersion` 为 `sha256:` 前缀字符串或 `null`，`maxPayloadBytes` 为正整数（当前 `262144`）。
  - `scanContent(payloads)`，`payloads: [{ field, text }]` → `{ schema, state, ruleSetVersion, maxPayloadBytes, findings, hard, confirm, soft, skipped, truncated }`；`findings` 每项 `{ rule, severity, source, field, excerpt }`，`excerpt` 由策略服务脱敏；`skipped` 原因仅 `'binary-skipped' | 'truncated' | 'redaction-unknown'`；`state` 为 `invalid` 或 `unavailable` 时其余判定数组为空，调用方必须 fail-closed。
  - `redactExcerpt(value)` → 与共享引擎同源的脱敏摘录；仅用于受保护收件人挑战展示，不用于日志或审计。
- 策略服务必须使用与 `contentGate` 同一份已编译规则与同一组织策略状态；`invalid`/`unavailable` 不得降级为内置规则或空规则。`scanContent` 内部异常由服务转换为 `state: 'unavailable'`，不得抛出后让调用方放行。
- `ruleSetVersion` 由策略服务按以下公式计算并作为不透明值返回（邮件插件不读取编译后的正则对象）：
  `ruleSetVersion = "sha256:" + SHA-256(JCS({ schema: "heluo.policy.content-rules.v1", orgPolicyDigest: orgPolicy.state === "verified" ? orgPolicy.digest : null, rules: compiled.rules.map(r => ({ id: r.id, severity: r.severity, source: r.source, pattern: r.regex.source, flags: r.regex.flags, pathPatterns: (r.pathRegexes ?? []).map(p => p.source) })) }))`。
- M1-P 实现与契约测试由策略组独立 PR 合入；未合入前邮件插件不得以测试替身替代生产 DLP，也不得宣称 Stage 1 DLP 完成。

### 7.2 发送内容检查

- 输入是 Host 从数据库读取的完整当前草稿快照 `{ subject, text }`；发前先调用 `ctx.policy.contentScanInfo()`：若 `state` 为 `invalid`/`unavailable` 或 `maxPayloadBytes` 非正整数 → `SAFETY_UNAVAILABLE`；再校验 `Buffer.byteLength(subject, 'utf8') + Buffer.byteLength(text, 'utf8') <= maxPayloadBytes`，超限直接拒绝。
- 调用 `ctx.policy.scanContent([{ field: 'subject', text: subject }, { field: 'text', text: text }])`：
  - 返回 `state` 非 `verified`/`absent` → `SAFETY_UNAVAILABLE`（fail-closed）；
  - `hard` 非空 → `DLP_BLOCKED`；
  - `skipped` 非空（规范枚举 `'binary-skipped' | 'truncated' | 'redaction-unknown'`）或 `truncated === true` 或执行异常 → `SAFETY_UNAVAILABLE`（fail-closed）；
  - `confirm` 非空且无 hard/skipped → `DLP_CONFIRM_REQUIRED`，与受保护收件人命中合并进入同一个 `mail_send_confirmation`，仅向 UI 返回 `findings[].excerpt` 或 `ctx.policy.redactExcerpt` 脱敏摘录；
  - `soft` 仅记录类别计数。
- 受保护收件人与 DLP 在同一 `SendGate` 事务阶段求值；需确认时生成唯一 `confirmationId`（TTL 5 分钟、单次消费），用户仅在 Host UI 点击确认后经 `POST /confirmations/:id/confirm` 创建作业。

### 7.3 收件人 14 级确定性多信号排序算法

Host `ContactsRankingEngine` 为 `GET /contacts/suggest` 提供唯一排序权威：

1. **候选源与垃圾隔离**：合并本账号 `mail_oab_contact`、`mail_contact_binding`、`mail_message`（**仅 `spam_state = 'clean'`**）与本账号本地发件历史（`mail_draft`/`mail_send_job`，补齐 `Bcc`）。按小写邮箱去重并排除本人邮箱。
2. **文本与拼音匹配分**：中文姓名精确 `100` / 前缀 `95` / 包含 `85`；含 ASCII 字母时启用 `pinyin-pro`，全名覆盖 `92` / 前缀 `82` / 中段 `72`；邮箱前缀精确 `78` / 前缀 `68` / 邮箱包含 `50`；岗位或部门包含 `40`。同时由 Host 计算 `highlightRanges` 返回前端。
3. **历史常用分**：扫描本账号 `direction = 'outbound'` 且 `spam_state = 'clean'` 发件记录及本地发送作业，角色权重 `To = 1.0`、`Cc = 0.45`、`Bcc = 0.3`，乘以群发衰减 `1 / sqrt(N)` 与 30 天半衰期 `0.5 ^ (ageDays / 30)`（无日期兜底 `0.15`）；活跃阈值 `≥ 0.5`。
4. **同组共现分**：对收件人数 `2..20` 的历史发件（仅 `To`/`Cc`），按 `sqrt(wA * wB) * (1 / (N - 1)) * decay` 累加与请求 `context` 的共现和；活跃阈值 `≥ 0.5`。零输入时按共现分与历史分返回推荐。
5. **5 级组织亲近度（有 OAB 时生效）**：按 `/` 切分 `dept` 计算 `orgLcp`、`hasOrg`、`orgDistance = (selfLen - lcp) + (candLen - lcp)` 与 `orgOrder`（第 10 级：优先取 OAB 部门节点顺序 `mail_oab_contact.org_order`，无序值时按规范化 `dept` UTF-16 字典序升序兜底）。
6. **14 级确定性决胜顺序**：
   `1. matchScore ↓` → `2. boundMatch ↓` → `3. cooccurrenceActive ↓` → `4. activeCooccurrenceScore ↓` → `5. historyActive ↓` → `6. activeHistoryScore ↓` → `7. orgLcp ↓` → `8. hasOrg ↓` → `9. orgDistance ↑` → `10. orgOrder ↑` → `11. cooccurrenceScore ↓` → `12. historyScore ↓` → `13. name.length ↑` → `14. order ↑`（第 14 级兜底：按规范化 `email` ASCII 字典序升序，确保跨运行 100% 确定）。
7. **性能与重名安全不变量**：`mail_message` `≤ 20,000` 全量扫描，超限仅扫最近 `5,000` 条；60s 内存指纹缓存由 `COUNT(*) + MAX(updated_at)` 失效，且 IAM 登出或失效立即清空。重名歧义与绑定命中判定必须在 `limit = 20` 截断**之前**基于全量候选集完成。

## 8. 状态机与崩溃恢复

### 8.1 `Draft.state` 与锁定不变量

`active`（可读写）→ `cancelled`（软取消，终态）。修订单调递增；一旦某草稿关联的 `mail_send_job` 处于 `pending_undo | ready | sending | sent | failed_known | sent_unknown`，该草稿立即进入逻辑锁定态（禁止 `PATCH` 与 `cancel`，返回 `STALE_REVISION`），杜绝通过递增修订号绕过 `mail_one_effective_job_per_draft` 索引。若作业最终 `cancelled` 或 `expired_unsent`，草稿自动解锁，用户可继续编辑或重新发起发送。

### 8.2 `SendConfirmation.state`

`valid` → `consumed` | `expired` | `cancelled`；仅 `POST /confirmations/:id/confirm` 在单个 `BEGIN IMMEDIATE` 事务中将 `valid → consumed` 并创建关联 `confirmation_id` 的 `mail_send_job`。同 `idempotencyKey` 重放返回已建作业；过期、摘要/策略/规则漂移、跨账号或重复消费均返回 `CONFIRMATION_STALE`。

### 8.3 `SendJob.state`（规范名与 UI 中文文案唯一映射）

| 状态（规范名） | UI 中文文案 | 进入条件 | 允许迁移 | 说明 |
| --- | --- | --- | --- | --- |
| `pending_undo` | 待发送（可撤销） | 建作业且 `cancelBefore > now` | `ready` / `cancelled` / `expired_unsent` | 不产生网络请求；`cancelBefore = created_at + undoDelayMs`，`dispatch_before = cancelBefore + 60s`（防系统休眠唤醒后静默延迟补发） |
| `ready` | 准备投递 | 初始窗口为 0 或到期事务 | `sending` / `failed_known` / `expired_unsent` | 领取前校验 `now <= dispatch_before`（超时转 `expired_unsent`）并实时复核 IAM、账号绑定、组织策略与规则版本（任一不通过直接转 `failed_known`，不调用投递） |
| `sending` | 投递中 | 领取事务原子更新并写入 `mail_send_attempt`（含 `account_id`、`claim_token` 与预生成 `attempt_correlation_id`）后调用投递 | `sent` / `failed_known` / `sent_unknown` | 写回结果必须携带 `WHERE account_id = ? AND job_id = ? AND state = 'sending'` 并校验 `claim_token` 匹配；进程崩溃遗留 `sending` 在重启恢复时投影为 `sent_unknown` |
| `cancelled` | 已取消发送 | 从 `pending_undo` 且 `now < cancelBefore` 原子迁移，或经 `POST /send-jobs/:id/resolve` 对 `sent_unknown` / `failed_known` 执行人工解锁/舍弃 | 终态 | 与到期任务竞态至多一方成功；`unlock_draft` / `retry_edit` 解锁原草稿，`discard_draft` 同步将原草稿置为 `cancelled` |
| `expired_unsent` | 已过期未发送 | 重启时遗留未领取的 `pending_undo`/`ready`，或休眠唤醒超过 `dispatch_before` | 终态 | 证明从未调用投递端口；草稿解锁，由用户显式重新发起 |
| `failed_known` | 发送失败（未发出） | 投递前实时复核不通过，或传输明确返回服务器未接受且证明未提交 | 人工二次确认 `POST /send-jobs/:id/resolve`（不含 `mark_sent`）→ `cancelled`（解锁或舍弃草稿） | 不掩盖超时/断连；允许经二次确认解锁原草稿继续编辑或舍弃（写入 `MANUAL_UNLOCK` / `MANUAL_RETRY_UNLOCK` / `MANUAL_DISCARD`），绝不自动重发 |
| `sent` | 已交邮件服务器 | 投递明确接受并持久化，或对账强证据命中 | 终态 | 仅代表服务器已接受，不代表收件人已读 |
| `sent_unknown` | 发送结果待确认 | 超时、断连、响应损坏、写回失败或重启遗留 `sending` | 强证据 → `sent`；人工二次确认 `POST /send-jobs/:id/resolve` → `sent`（不伪造证据）或 `cancelled`（解锁/删稿） | 绝不自动重投、绝不静默转 `failed_known`；只读对账返回未收敛原因（`lookup_unsupported` / `lookup_error` / `not_found`），允许人工二次确认处置并写零正文审计 |

- 投递调用前，Host 在同一 `BEGIN IMMEDIATE` 事务内插入带 `account_id` 的 `mail_send_attempt`（预生成 `attempt_correlation_id` 与唯一 `claim_token`）并将 `mail_send_job` 更新为 `sending`，提交后再调用 `DeliveryPort` 一次（透传 `attempt_correlation_id`）。
- 投递完成后，Host 在同一 `BEGIN IMMEDIATE` 事务中按 `account_id` 与 `claim_token` 原子写回 `mail_send_attempt.outcome`、`mail_send_job.state`、`mail_sent_evidence`（如有）与审计记录；写回失败不得凭内存补写 `sent`，重启恢复统一按 `sent_unknown` 处理。
- 低风险发送默认保留 `4500ms` 可撤销窗（`0–10000ms` 可调）与 `dispatch_before = cancelBefore + 60s` 宽限窗，无需额外发送确认页；命中受保护收件人或 DLP 确认规则时须经唯一确认入口。`POST /send-jobs/:id/resolve` 仅接受 `{ resolution: 'mark_sent' | 'unlock_draft' | 'retry_edit' | 'discard_draft', confirm: true }`，`failed_known` 禁止 `mark_sent`；`unlock_draft`、`retry_edit`、`discard_draft` 统一转 `cancelled` 并分别记录 `errorCode` 为 `MANUAL_UNLOCK`、`MANUAL_RETRY_UNLOCK`、`MANUAL_DISCARD`。

## 9. 配置契约（Host 持久化并下发只读快照）

| key | 层级 / 默认 | 类型与范围 | 生效 / 失败 |
| --- | --- | --- | --- |
| `plugin.mail.webmailUrl` | 发布私有配置（`HELUO_RELEASE_CONFIG`），随员工包交付 | `https` URL（不含账号/查询串/片段），唯一 Origin 白名单 | 缺失或非法时 M0/M2 拒绝启动登录与实网传输 |
| `plugin.mail.emailDomain` | 发布私有配置（`HELUO_RELEASE_CONFIG`），随员工包交付 | 小写规范化域名（无前导 `@`） | 校验 IAM UserInfo `email` 的域后缀并约束 `canonicalEmail`；`plugin.iam.profileFields` 的 `email` 映射缺失时 M0/M2 拒绝登录与实网传输 |
| `mail.keepalive.intervalSec` | Host 内置保活配置，默认 `900`（15 分钟）；允许 `300–3600` 整数 | 低频只读 `ping` 保活周期 | 仅 `api-rejected` 触发单飞刷新，断网/不可判不弹窗 |
| `mail.sync.intervalSec` | 本地用户设置（`mail_settings`），默认 `60`；允许 `15–3600` 整数 | 后台只读同步间隔 | 下一轮调度生效；非法值拒绝保存 |
| `mail.oab.syncIntervalSec` | 本地用户设置（`mail_settings`），默认 `21600`（6h）；允许 `3600–86400` 整数，失败退避 `1800` | 低频 OAB 刷新 | M0 不支持或失败时降级纯本地排序 |
| `mail.send.undoDelayMs` | 本地用户设置（`mail_settings`），默认 `4500`；允许 `0–10000` 整数 | 仅影响新作业 `cancelBefore` | 0 时直接进入 `ready`，不可取消 |
| `mail.dlp.maxPayloadBytes` | 常量，由 `ctx.policy.contentScanInfo().maxPayloadBytes` 返回（当前 `262144`），不由邮件插件导入或硬编码 | 不可配置、不暴露开关 | 超限、`skipped` 或 `truncated` 一律 fail-closed |
| `mail.protectedPolicy` | Host 内置（`mail_protected_policy`），默认 `ready` 空名单 | 无 TTL | 损坏即阻断，仅经 `reset` 恢复 |
| `settings.section order` | 固定 `58`（位于 `xiaoyuan: 55` 与 `devops: 60` 之间） | 整数，唯一 | 冲突即显式报错，不静默覆盖 |

## 10. Stage 1（V1.0）验收目标

| ID | 里程碑 | 可观察通过标准 |
| --- | --- | --- |
| `V1-M0-01` | M0 | 通过[模块 11 §7.2](11-desktop-auth-and-session-bridge.md#72-v1-m0-01-细化验收断言) `M0-A1`–`M0-A6`：`plugin.mail.*` 配置注入与 Origin 白名单、IAM 邮箱绑定与错绑拒收、`auth-frame` 预填锁 `#uid` + 30 天信任分区、零密码留存、隐藏窗 30s 拦截与退出、内部 IPC 隔离与 IAM 登出熔断；未就绪时 `transport.available = false` |
| `V1-M1-01` | M1 | 包仅注册真实槽位/路由与 §4.2 allowlist；`scripts/check-generated.mjs`、`tsc --noEmit`、CSS `.fmail-root` 隔离、跨文件导入图与符号所有权静态守卫全部通过；`settings.order = 58`；无 Stage 2–4 延期入口；`cordis.patch.yml` 的 `forgeEnterpriseBase` + 精确版本组门在底座缺失/未选择时不导入；`tests/plugin-display-metadata.test.mjs` 通过（中英文 `meta.detail` 与随包 DETAIL 首行匹配） |
| `V1-M1-02` | M1 | `1280×800` 同屏 ≥5 行且阅读区 ≥68%；`clean` 邮件采用无 `allow-scripts`/`allow-same-origin` 的 `srcdoc` 富媒体沙箱（外部图片默认拦截并支持按需代理，安全 `http(s)`/`mailto:` 链接受桌面壳白名单约束），`spam`/`unknown` 保持 `strict` 沙箱（`sandbox=""`、`img-src 'none'`、零可点链接与 Host 侧重清洗兜底；`spam` 锁交互并禁附件，`unknown` 保留正文可选中）；IME/焦点/纯键盘闭环；主面板连接引导、`authorizing` 等待、过期 banner、`unavailable` 指引与设置页「邮箱连接」卡片消费同一 `auth` 快照，成功自动进入收件箱且无登录页闪烁或弹窗轰炸 |
| `V1-M1-03` | M1 | 草稿 CAS 与锁定不变量、`draftDigest` 固定向量、受保护默认 `ready` 空策略与 409/reset、`ctx.policy.scanContent` 的 `invalid`/`unavailable` fail-closed、DLP `hard`/`confirm`/`binary-skipped`/`truncated`/`redaction-unknown`、单一确认入口与 `confirmation_id UNIQUE` |
| `V1-M1-04` | M1 | `undoDelayMs = 0/4500/10000` 取消竞态、`dispatch_before` 防休眠补发、投递前实时复核失败转 `failed_known`、重启不补发、`sending` 崩溃投影 `sent_unknown`、`claim_token` 写回保护、只读对账强证据转 `sent`、软解绑与逆拓扑清理、零正文审计 |
| `V1-M1-05` | M1 | 全部 15 个错误码 HTTP 状态码映射、输入校验、错误不泄原文/凭据、无真实网络依赖；全部 `/mail/v1` 核心与增量端点（含 `bootstrap.auth`、`POST /auth/start`、`POST /auth/cancel`、`POST /send-jobs/:id/resolve`）契约覆盖 |
| `V1-M1-06` | M1 | 14 级排序确定性（含第 10 级 `orgOrder` 与第 14 级 `order`）、30 天半衰期/共现/零输入/组织亲近度、`pinyin-pro` 与 `highlightRanges`、显式绑定、全量判歧义后截断、最小化 OAB 落盘、IAM 登出/失效清缓存与无 OAB 降级 |
| `V1-M1-07` | M1 | M1-P 公开内容扫描端口契约测试通过；邮件插件源码、产物与 `package.json` 无 `@heluo/forge-core-policy` 导入/依赖；`ctx.inject(['policy'])` 缺失或未就绪时拒绝发送且不回退本地规则 |
| `V1-M2-01` | M2 | 通过[模块 11 §7.2](11-desktop-auth-and-session-bridge.md#72-v1-m0-01-细化验收断言) 的 `M2-A1`–`M2-A2`，方案 P2 `host-coremail.mjs` / `session-store.mjs` / `keepalive.mjs` 通过受控企业账号同步/读取/发送/取消/未知核对/低频 `ping` 保活（及可选 OAB 同步）实测；`deploy/build.json` 随员工包交付（未达正式默认启用红线前处于 `disabledExtensions` 默认禁用）并通过安全审批 |

## 11. 待确认表

| 编号 | 具体问题 | 回答责任方 | 截止门禁 |
| --- | --- | --- | --- |
| `040H-Q1` | 桌面壳融合登录与保活架构已由[模块 11](11-desktop-auth-and-session-bridge.md)（`040K`）定稿；待确认项收窄为 `dev`/`office` 是否共用 `webmailUrl`/`emailDomain`（`040K-Q1`）、目标企业 IAM 的 `email` 映射（`040K-Q3`）及目标 Coremail 低频 `ping`/30 天信任 Cookie 实测行为（`040K-Q2`） | 邮件运维团队 / 桌面壳组 | M0 / M2 准出前 |
| `040H-Q2` | 目标企业 Coremail 环境是否支持 `folderRole` 垃圾分类、已发送箱关联查询（`attempt_correlation_id` 或 Saved Sent ID）及 OAB 只读接口 | 邮件运维团队 / 桌面壳组 | M0 / M2 联调前 |
| `040H-Q3` | Host 侧白名单 HTML 净化库最终选型（`sanitize-html` 或 `DOMPurify` + `linkedom`，须满足零正则解析与许可证合规） | DSH 平台组 | M1 建包前 |
| `040H-Q4` | M1-P 策略服务公开内容扫描端口（`contentScanInfo`/`scanContent`/`redactExcerpt`）的策略组评审与落地排期 | 策略与审计组 | Stage 1 M1 DLP 开工前 |

## 12. 附录：Stage 1.5 增量接口契约（引用 CORP-DSH-PLAN-051）

本附录登记[`dsh-mail` 插件整合吸收与全局统筹规划方案](../../plans/2026-12-27-dsh-mail-absorption-master-plan.md)（`CORP-DSH-PLAN-051`）在 Stage 1 冻结基表（SQLite `v1` 零变更）之上新增的只读端点与响应字段：

| Method & path | 请求 / 响应关键字段 | 约束与安全红线 |
| --- | --- | --- |
| `POST /mail/v1/quick-summary` | Request：`{ q?: string }` → Response：`{ counts: { inboxUnread, unreadClean, cachedInboxUnread, unreadSource, inboxHasMore, priorityUnread, activeDrafts, pendingConfirmations, activeJobs, outstandingCommitments }, briefingHeadline, relayBanner: { kind, id, draftId, state, label, cancelBefore } \| null, items: [{ id, folderId, direction, subject, from: { name, email }, toSummary, receivedAt, isRead, priority, hasAttachment, replied }] }` | 逐请求实时校验 IAM 与 `x-heluo-mail: 1`，严禁接受客户端 `accountId`；未登录/无权返回 `401`/`403`（`IAM_DENIED`）。`q` 经 `trim()` 后最大 64 字符（超长、非字符串或非法 JSON 返回 `400 INVALID_INPUT`），服务端转义 SQL `LIKE` 通配符（`%`/`_`/`\\`），仅匹配当前账号 `spam_state === 'clean' AND direction === 'inbound'` 邮件的 `subject` 与 `from` 元数据且不落入 URL 访问日志。`items` 上限 `8` 条并固定按 `is_read ASC, received_at DESC, id DESC` 排序，**严禁返回 `snippet`、`body_text` 或 `body_html`**。`counts`（`inboxUnread` 与 `unreadClean` 统一取 `unread.mjs` 收件箱权威未读口径，`activeJobs` 计 `pending_undo \| ready \| sending \| sent_unknown`）与 `relayBanner` 为账号级全局统计，不受 `q` 过滤影响；`relayBanner` 按 `pending_undo > sent_unknown > 其余按更新时间倒序` 取首条只读展示 |
| `GET /mail/v1/bootstrap`（增量字段） | 既有 `BootstrapSnapshot` 原样保留，增量追加 `legacyConflict: { detected: boolean, pluginId: string \| null }` | Host 逐请求只读调用 `ctx.get('zymail')` 动态探测旧版 `dsh-mail` 冲突（规避延迟注册竞态）；探测到服务且无显式包名时固定回填 `pluginId: 'dsh-mail'` |

- **验收映射**：对应 `CORP-DSH-PLAN-051 §6.2` 的 `ABS-03`（运行期双活防重与动态探测）、`ABS-04`（对话胶囊与轻浮窗合规）与 `ABS-05`（安全、账号隔离、参数校验、通配符转义与垃圾过滤）。
