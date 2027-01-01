# 模块 6：安全、同步与传输（Stage 1）

## 文档信息

| 项 | 内容 |
| --- | --- |
| 文档编号 | CORP-DSH-DESIGN-040F |
| 文档名称 | 模块 6：安全、同步与传输（Stage 1） |
| 版本 | V3.3.0 |
| 文档状态 | 评审稿 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 负责 | DSH 平台组 |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-30 |
| 目标运行时 | 小原 Work（DSH 版本锚定仓库根目录 `.dsh-version`） |
| 门禁 | 桌面壳 Coremail 融合登录桥、主进程流式附件下载（`stream-download`，`<= 2 GB`）、`kind: 'trs-preflight'` 预检（退役 `kind: 'binary'` 全量 `base64` 缓冲）、受控原生文件动作（`coremail-file-actions.mjs`）、受控 `kind: 'upload'` 附件上传代理（`<= 25 MiB` / `26,214,400` 字节，超限走企业 Coremail 超大附件 / 文件中转站）、`mail_attachment_cache` 本机优先附件存储（默认不限总配额 `quotaBytes = 0`，本机可用磁盘 `< 2 GB` 暂停后台 `low` 自动缓存且队列上限 `256`）、`officeKit` 并发上限 `2` / `45s` 超时 / `50 MB` PDF 上限保护、异步 ZIP 打包、资源层/工具层 DLP fail-closed（`includeBodyExcerpt: false`）、行动卡 TOCTOU 复核、Bidi/`@[` 转义与外图代理字节魔数校验均已落地。 |
| 模块状态 | 离线实现与单测通过（企业实机待验） |

> **编制依据**：主设计[小原邮件（Zy-Mail）DSH 原生集成与重构规划方案](../xiaoyuan-mail-native-integration.md)（`CORP-DSH-DESIGN-040 V3.0.0`）、`@heluo/forge-core-policy` 当前内容规则引擎（`src/content-rules.mjs`、`src/org-policy.mjs`，作为策略服务实现依据；邮件插件不直接导入）、[SQLite 存储扩展与使用规范](../../engineering/sqlite-storage-conventions.md)（`CORP-DSH-ENG-004`）。Stage 1 API、SQLite DDL、状态机与验收唯一以[模块 8](08-v1-implementation-contract.md)（`CORP-DSH-DESIGN-040H`）为准。

## 1. 安全红线与边界

1. **Host 唯一权威**：IAM 准入、账号作用域、草稿、垃圾态、DLP 判定、受保护策略、发送确认、发送作业、对账证据与零正文审计全部由 Host 唯一产生；Client 不裁决任何安全状态。
2. **失败关闭而非猜测**：当组织策略 `invalid`、规则编译/扫描异常、内容被跳过/截断、受保护策略损坏或身份/会话失效时，Host 直接拒绝请求，并严格区分权限失败、内容阻断与结果未知。
3. **最小数据面与零正文审计**：Client 不接触凭据、服务器原始响应或任意下载 URL；日志与审计严禁记录正文、主题、邮箱地址、文件名、手机号或文件夹名。Stage 1 不接入 `ctx.llm`。
4. **单次受控投递**：真实投递只能由 Host `SendCoordinator` 经 M0 桌面壳融合登录桥取票、Host 受控传输层与 `DeliveryPort` 发起一次；超时、断连或崩溃一律落 `sent_unknown`，绝不自动重投。
5. **复用共享内容引擎**：插件仅经底座公开的 `ctx.policy` 只读服务消费内容扫描能力（`contentScanInfo`、`scanContent`、`redactExcerpt`），不导入 `@heluo/forge-core-policy` 任何子路径、不声明该内件依赖、不复制正则或严重度表；策略服务实现由 M1-P 前置 PR 落地，邮件插件不修改策略包源码。

## 2. 身份、凭据与本地数据生命周期

### 2.1 Host 路由与逐请求 IAM 校验

- **固定路由面**：Client 只访问[模块 8 §5](08-v1-implementation-contract.md#5-stage-1-host-apictxwebserver-下相对前缀-mailv1) 列出的 `/mail/v1` 路由，经 `ctx.webServer.register` 与宿主连接准入注册；不复用历史桥接路由、私有 session 文件或外部进程。
- **逐请求校验**：Host 在每个读写与发送入口均调用公开 IAM 接口核验当前员工身份与账号绑定。页面已打开、Client 自报账号、缓存视图或邮件 `From` 均不能替代实时 IAM 校验。
- **失权清理**：未登录、令牌失效或 IAM 不可用时，Host 拒绝请求；Client 清空内存中的邮件与敏感状态并引导重新认证；Host 立即清空该账号的内存收件人排序缓存。

### 2.2 凭据、数据所有权与最小化落盘

| 数据类别 | 唯一所有者与存储位置 | 保护、保留与清理策略 |
| --- | --- | --- |
| Coremail 会话、Cookie | 桌面壳持久分区 `persist:coremail-auth-<accountHash>`（仅存 30 天设备信任 Cookie）；Host 受控层 `src/transport/session-store.mjs` 经 `ctx.inject(['credentials'])` 加密持久化 `{ sid, cookieString, auth, canonicalEmail }`（**方案 P2**） | **零用户邮箱密码留存**；严禁写入业务 SQLite，Client 渲染层、日志、审计与工具面严格零接触 Cookie/`sid`；IAM 登出或会话失效立即关窗、清空内存会话句柄与排序缓存 |
| 已同步邮件摘要与正文缓存 | 插件 SQLite（`mail_message`、`mail_folder`），按 `account_id` 隔离 | 软解绑时停止任务并阻断访问；仅在用户显式清除本地数据时按逆拓扑顺序删除。缓存可由服务端重建 |
| 本机受控附件文件缓存与元数据 | `<profileDir>/mail-attachments/acc_<accountHash>/` 与插件 SQLite（`mail_attachment_cache`），按 `account_id` 隔离 | 全部读写操作均强制校验 `spam_state === 'clean'`；经 `.tmp/<uuid>.part` 原子落盘并在 `rename` 与提交事务内复检 IAM/连接/中止/`spam_state`（`status = 'downloading'`，失败回滚删文件）；默认低优静默缓存 `<= 50 MB` 非 TRS 附件且默认不限总配额（`quotaBytes = 0`，默认不执行 LRU 淘汰；显式配置正数时启用 LRU），单文件保护上限 `2 GB`，后台 `low` 队列上限 `256` 并在可用磁盘 `< 2 GB`（`fs.statfs`）时暂停后台缓存 |
| 企业通讯录最小缓存与显式绑定 | 插件 SQLite（`mail_oab_contact`、`mail_contact_binding`），按 `account_id` 隔离 | **`mail_oab_contact` 落实数据最小化**：仅保留排序与组织亲近度所需结构化字段（`email`、`name`、`duty`、`dept`、`org_order`、`oab_id`），**不落盘明文手机号（`mobile`）与无界 `raw_oab_json`**；IAM 登出或失效即清空内存排序缓存 |
| 草稿/修订、受保护策略、DLP 评估、确认、作业/尝试、对账证据、设置与审计 | 插件 SQLite（全量 `STRICT`，表结构见模块 8 §6） | 除按设计保留的 `mail_audit_event` 外，全表通过复合 `(account_id, ...)` 外键隔离；审计闭集零正文；卸载时由用户显式选择保留或彻底清理 |

- **持久化边界**：以操作系统账户隔离和当前用户专属目录权限为边界，不自研字段加密，也不宣称 SQLCipher 或不可篡改存储；终端全盘加密作为运维部署建议。

## 3. M0 桌面壳融合登录桥与同步传输

### 3.1 M0 桌面壳融合登录桥与方案 P2 边界（详设见[模块 11](11-desktop-auth-and-session-bridge.md)）

插件不自建浏览器窗口、不读取外部 Cookie 库、不启动 CDP、**不收集或保存用户邮箱密码**。桌面壳（`services/forge-desktop`）与 Host 插件受控传输层按 **方案 P2** 分工协作（完整设计见[模块 11 `CORP-DSH-DESIGN-040K`](11-desktop-auth-and-session-bridge.md)）：

- **随员工包配置与唯一 Origin 白名单**：邮件服务器地址 `plugin.mail.webmailUrl` 与邮箱后缀 `plugin.mail.emailDomain` 存于 GitHub `release-bundle` 单一 Secret `HELUO_RELEASE_CONFIG` 并随员工包注入；桌面壳与 Host 均以 `plugin.mail.webmailUrl` 的精确 Origin 为唯一白名单。
- **IAM 邮箱映射与一致性校验**：Host 通过 `ctx.iam.getIdentityProfile()` / `resolveIdentityProfile()` 读取 IAM UserInfo 的 `email`（来自 `plugin.iam.profileFields` 的显式映射），校验 `@emailDomain` 后缀得到 `canonicalEmail`；`principal.subject` 仅作主体标识，不用于拼邮箱。桌面壳 `auth-frame` 隔离登录窗（`persist:coremail-auth-<accountHash>`）预填并锁定 `#uid = canonicalEmail`、勾选 30 天设备信任（`input.j-authorize-device`），用户仅在官方页输入密码与首登 2FA；登录完成后 Host 探活反核实际归属邮箱 `=== canonicalEmail`，不一致即拒绝落盘并清理分区。
- **内部 IPC 交接与 Host 受控请求**：桌面壳仅经父子进程私有 IPC（`heluo-coremail-auth`，参照 `iam-channel.mjs`）向 Host 交接 `{ sid, cookieString, auth, finalUrl }`，绝不经由渲染层/Client；Host 受控传输层（`session-store.mjs` + `host-coremail.mjs`）经 `ctx.inject(['credentials'])` 加密持久化会话（不入业务 SQLite），并集中强制执行 **Origin 锁定、禁跨域 3xx 重定向、并发与响应体字节上限、超时与单飞（single-flight）刷新**。
- **零密码留存 + 低频定期只读 `ping` 保活**：Host `keepalive.mjs` 按低频间隔（默认 `mail.keepalive.intervalSec = 900`，范围 `300–3600`）调用只读 `mbox:listMessages`（`mode: "count", limit: 1`），严格区分 `request-error`/`health-inconclusive`（不触发刷新、防弹窗风暴）与明确 `api-rejected`（单飞触发 30s 隐藏窗静默刷新；需交互时提示重登，30 天设备信任期内免 2FA）。
- **取消/超时/未知分类**：调用取消或超时绝不推断为远端未执行，投递类超时/断连一律归类为 `unknown`。
- **能力声明**：明确声明是否支持服务端 `folderRole`、已发送箱关联查询（Saved Sent ID 或唯一 `attempt_correlation_id`）及可选 OAB 只读同步；缺失时插件显式降级为 `unknown`、禁用对账或退化为纯本地历史 + 绑定排序。
- M0 未通过前，Host 返回 `transport.available = false`，同步、发信与对账禁用，仅允许 M1 `FakeTransport` 离线测试。

### 3.2 只读同步与 `SpamAuthority`

- **轮询与退避**：`mail.sync.intervalSec`（默认 `60s`，范围 `15–3600`）控制后台只读轮询；单账号单在途锁；429/超时执行有界指数退避与抖动；认证失败立即停止轮询。
- **垃圾判定权威（`SpamAuthority`）**：仅采信 M0/Transport 提供的受信任 `folderRole` 或服务端显式分类写入 `spam_state`（`clean` / `spam` / `unknown`），不运行本地 Bayes 启发式。文件夹角色变更或消息移动时，同事务更新 `spam_state` 并失效派生摘要与排序缓存。

### 3.3 Coremail HTTP 传输剖面与 Host 窄端口

基于 Zy-Mail `v2.0.11` 源码盘点，上游封装的 Coremail HTTP 接口按职责收口为 Host 内部窄端口（Client 与后续工具绝不接触 URL、`sid`、`key` 或原始响应）。**Stage 1 启用 `MailboxReadPort`、`MailboxHierarchyPort`、`MessageReadPort`、`ThreadReadPort`（可选降级）、`DirectorySyncPort`（M2 可选启用，仅提取最小结构化字段）与 `DeliveryPort`（M2 起）**；其余端口留待 Stage 3/4 按需激活。

| Host 端口与唯一职责 | 上游参考接口 | 启用阶段与安全边界 |
| --- | --- | --- |
| `MailboxReadPort` / `SessionHealthPort` | `json:mbox:listMessages` | Stage 1：分页与同步水位解耦；探活只读不改已读态 |
| `MailboxHierarchyPort` | `json:mbox:getAllFolders`、`json:mbox:getFolderStats` | Stage 1：账号作用域内稳定 ID；未读失败显示未知 |
| `MessageReadPort` | `POST /XT5/jsp/readMessage.jsp`、`GET /mbox-data?…&mode=text` | Stage 1：正文经模块 2 净化与 `srcdoc` CSP 沙箱；限时限字节 |
| `ThreadReadPort`（可选降级） | `json:mbox:listThreads`、`json:mbox:getThreadMessageInfos` | Stage 1：不支持时按 `References`/`In-Reply-To` 回退 |
| `DirectorySyncPort`（M2 可选） | `oab:getDirectories`、`oab:listEx`、`oab:search` | Stage 1：仅提取 `email`/`name`/`duty`/`dept`/`org_order`/`oab_id` 最小字段，低频刷新（默认 6h），无能力平滑降级 |
| `DeliveryPort` | `POST /common/mbox/compose.jsp?func=mbox:compose`（`action: "deliver"`） | Stage 1（M2 起）：单次投递，透传预生成 `attempt_correlation_id`，禁止自动重试 |
| `MailFlagPort` / `AttachmentDownloadPort` / `InlineImagePort` | `updateMessageInfos`、`GET /coremail/mbox-data`、`GET /coremail/s?func=mbox:getMessageData`、`viewDownloadFile.jsp`、`downloadFile.jsp` | 已落地并通过离线单测（企业实机待验）：桌面壳 `coremail-http-proxy.mjs` 已退役 `kind: 'binary'` 全量 `base64` 缓冲（返回 `HTTP_INVALID_REQUEST`），改由 `stream-download`（`executeCoremailStreamDownload`）主进程直写磁盘临时文件（`wx` `0o600`、上限 `2 GB`、空闲与总时长双超时、增量 SHA-256 与 `8 KB` `headBase64` 魔数头部、节流进度、非 200 不建文件、取消/超限即删临时文件），配合 `kind: 'trs-preflight'`（`GET /coremail/viewDownloadFile.jsp`，`<= 64 KB` 文本预检）；白名单路径强制同源 HTTPS 锁定与单值参数校验，仅允许最多 `3` 跳同源非登录/非脚本路径重定向跟跳（拒绝跨源、登录/认证路径、`;` 矩阵参数、危险编码、`/coremail/s/*` 与非白名单 `*.jsp` 及循环跳转）并按属性合并 `Set-Cookie`；仅在 `suspect-auth` 时经单飞 JSON `ping` 探活，存活时对非 TRS 附件回退一次 `mbox:getMessageData` |
| `RemoteImageProxyPort` | Host `GET /messages/:id/remote-image`（直连外部公网光栅图） | 已落地（离线单测通过、企业实机待验）：仅限 `clean` 邮件，防 SSRF / DNS rebinding 与统一失败码（详下） |
| `ComposeInitPort` / `AttachmentUploadPort` | `mbox:compose`、`POST /coremail/XT5/jsp/upload.jsp?func=directData`（`multipart/form-data`） | 已落地离线实现（桌面端受控 `kind: 'upload'` 代理；重建 `.app` 与企业实机待验）：桌面壳 `coremail-http-proxy.mjs` 仅放行单值 `sid` 与 `composeId` 的 `upload.jsp?func=directData` POST，强制 `multipart/form-data; boundary=...` 请求头、普通附件 `bodyBase64` 解码上限 **`25 MiB`（`26,214,400` 字节）**（超限须走企业 Coremail 超大附件 / 文件中转站）、`redirect: 'manual'` 禁止跟跳；`upload.jsp` 遇 `302/401/FA_INVALID_SESSION` 透传 `SESSION_EXPIRED`；`host-coremail.mjs` 在 `compose.jsp` `deliver` 之前顺序上传附件 |
| `RecallExecutorPort` | `json:mbox:recallMessage2` | 已落地离线契约：仅消费 UI 独占人工批准且至多尝试一次，未知落 `recall_unverified` |

明确不迁入 `pab:searchContacts`（由本地 `mail_contact_binding` 替代）与无调用者的 `mbox:searchMessages`。

### 3.4 附件安全预览、外部图片代理、`trustedImageSenders` 与 `mailto:` 边界

1. **附件预览与受控下载（纵深防御）**：
   - Client 与 Host 共享纯 ESM 单一真源 `src/domain/attachment-preview.mjs`：端内仅允许安全光栅图（`png`/`jpeg`/`webp`/`gif`/`bmp`/`avif`）、`application/pdf` 与 `≤ 2 MB` 纯文本/代码/配置扩展名；显式禁止 `image/svg+xml`、`text/html`、`application/xhtml+xml` 内联预览。
   - `attachmentStore` 对光栅图与 PDF 均执行魔数嗅探（含 `%PDF`）与主动标记拦截（`<svg`、`<!doctype html`、`<html`）；伪装或不匹配时在缓存元数据与下载响应中统一固定为 `application/octet-stream`，强制 `Content-Disposition: attachment` 与 `Content-Security-Policy: sandbox; default-src 'none'`。下载路由直接信任 `attachmentStore` 嗅探结果，避免再次按扩展名推断而回退降级结论。
   - Client `AttachmentLightbox` 在构造 `Blob` 前校验非空响应 `Content-Type` 与目标类型一致（不符即拒绝渲染并提示风险）；单附件端内媒体预览上限 `100 MB`、纯文本预览上限 `2 MB`、本机流式缓存与下载上限 `2 GB`（超出预览阈值返回 `too_large_for_preview` 并引导本机打开或另存为）；系统原生文件动作经桌面壳 `coremail-file-actions.mjs` 强制将路径锚定在 `<profileDir>/mail-attachments/acc_<accountHash>/`（校验 `lstat`/`realpath` 拦截路径穿越与符号链接），`open` 对可执行/脚本类高危扩展名（`DANGEROUS_OPEN_EXTENSIONS`）强制二次确认，`save-as` 仅返回完成态而不暴露宿主完整路径，审计严禁记录文件名或路径。
   - **本机结构化只读预览与多附件打包（零外部依赖、零云端直读）**：DOCX / XLSX / PPTX（`<= 25 MB`）、CSV / TSV（`<= 5 MB`）与 Markdown（`<= 2 MB`）预览均通过 `attachmentStore` 读取本机缓存文件（未就绪时自动提权下载，严格 `spam_state === 'clean'`）；纯 Node 内置 ZIP 解析器（`src/domain/zip-codec.mjs`）仅按需解压目标 XML，强制拦截加密包、路径穿越、ZIP64、坏 CRC 与解压膨胀炸弹（单条目 `10 MB`、总解压 `40 MB`、压缩比 `100:1`、解析截止 `2.5s`）；Markdown 渲染经 `parse5` `sanitizeDocumentPreviewHtml` 净化并在 `default-src 'none'; img-src 'none'` 沙箱 `iframe` 内展示（图片降级为纯文本占位符、仅保留 `http:`/`https:` 链接）。多附件 ZIP 打包限制 `2..50` 个附件、总原体积 `<= 100 MB`，执行文件名净化与大小写无关去重，并写入零文件名审计事件。
   - PDF 预览 `<iframe>` 设置 `referrerPolicy="no-referrer"` 且刻意省略 `sandbox`：Chromium/Electron 内置 `MimeHandlerView` PDF 查看器在无 `allow-same-origin` 的 sandboxed iframe 下会阻断 `blob:` PDF 渲染，而 `allow-scripts allow-same-origin` 会抵消沙箱隔离；安全性由 Host `%PDF` 魔数/主动标记校验、Client `Content-Type` 校验与强制 `application/pdf` Blob 共同保障。
2. **外部图片代理（`GET /messages/:id/remote-image`）威胁模型与防护**：
   - 仅限 `spam_state === 'clean'` 邮件；非 `clean` 拒绝为 `spam-blocked`。
   - 仅允许 `http:`/`https:`、端口 `80`/`443`、无内嵌凭据 URL（总长 ≤2048），禁止 `localhost`、`*.local`、`*.internal`、`*.arpa` 等本地域名；最多跟随 `3` 跳手工重定向（`301`/`302`/`303`/`307`/`308`），每跳完整重校验。
   - IP 过滤：拦截 IPv4 环回、私网、CGNAT、链路本地、基准/文档段（含 `198.51.100.0/24`、`203.0.113.0/24`）及组播/保留段；IPv6 **仅放行全球单播 `2000::/3`**（IPv4-mapped `::ffff:` 递归转交 IPv4 判定），拦截 `::127.0.0.1`、NAT64 `64:ff9b::/96`、ULA、链路本地、站点本地 `fec0::/10`、Teredo、6to4 与文档段，并拒绝带 `%` 作用域标识符的地址。
   - **DNS Rebinding 消除**：每跳通过 `lookupFn` 解析校验一次并获得已校验 IP 列表，随后由 `fetchPinnedRemoteImage`（基于 Node 内置 `node:http` / `node:https`）经自定义 `lookup` **强制固定连接已校验 IP**（绝不二次查询 OS DNS，HTTPS 显式保留原域名 `servername` 做 TLS SNI 与证书校验），并在 `socket` 连接与响应阶段复核 `socket.remoteAddress`（为空或命中私网即销毁连接）。不发送 `Cookie`/`Referer`/`Authorization`。
   - **消除存活探测 Oracle**：URL 非法、私网命中、DNS 失败、socket 复核失败、重定向超限/缺失、网络/超时/非 2xx、非光栅 MIME 与超 `10 MB` 响应统一返回 `400 INVALID_INPUT`（`details.reason = 'remote-image-blocked'`）。
   - 预算与响应头：超时 `10s`、体积上限 `10 MB`、仅允许 6 种光栅图片 MIME，响应附 `X-Content-Type-Options: nosniff`、`Content-Security-Policy: sandbox; default-src 'none'` 与 `Cache-Control: private, max-age=300`。
3. **外部图片信任发件人（`trustedImageSenders`）**：按账号存放在 `mail_settings.trusted_image_senders_json`（上限 200 个小写规范化邮箱地址），命中后 `clean` 邮件自动经上述受控代理加载外图（`spam`/`unknown` 不生效）；用户可在「设置」页逐项移除或二步确认清空全部。
4. **`mailto:` 外部唤起边界**：`clean` 邮件正文中的 `mailto:` 链接复用桌面壳全局 `classifyTarget` / `isSafeMailtoTarget` 严格白名单（交系统默认邮件处理器），完整威胁模型与约束见[桌面壳安全与数据 §6](../services/desktop-shell/02-iam-security-and-data.md#6-权限凭据与数据)。

## 4. 外发内容检查（复用共享引擎）

### 4.1 经公开策略服务消费共享内容引擎

- **唯一消费面（M1-P 前置）**：邮件插件不导入 `@heluo/forge-core-policy` 任何子路径，也不在 `package.json` 声明该内件依赖；只在 `forgeEnterpriseBase` 组门内通过 `ctx.inject(['policy'], ...)` 使用底座提供的 `ctx.policy` 服务。公开方法契约见[模块 8 §7.1](08-v1-implementation-contract.md#71-draftdigest-与-rulesetversion唯一实现)。
- **组织策略接入与 fail-closed**：
  - `ctx.policy.contentScanInfo()` 返回 `state`（`verified` / `absent` / `invalid` / `unavailable`）、`ruleSetVersion` 与 `maxPayloadBytes`；
  - `state === 'verified'` 或 `'absent'` → 调用 `ctx.policy.scanContent(...)` 覆盖 `subject`、`text`、非空净化 `html`、暂存附件名（`attachment_name`）及 `<= 256 KB` UTF-8 可读附件正文（`attachment_text`）；
  - `state === 'invalid'` 或 `'unavailable'` → **强制 fail-closed**，立即返回 `SAFETY_UNAVAILABLE` 并阻断发送；服务缺失、未就绪或调用异常同样按 `SAFETY_UNAVAILABLE` 处理，不得回退到本地规则或空规则。
- **版本指纹与字节预算**：`ruleSetVersion` 由策略服务计算并作为不透明 `sha256:` 值返回（公式见模块 8 §7.1），邮件插件不读取编译后的正则对象。扫描前先校验 `Buffer.byteLength(subject, 'utf8') + Buffer.byteLength(text, 'utf8') <= contentScanInfo().maxPayloadBytes`（当前 `262144`），超限直接拒绝；`scanContent` 自身也按同一预算截断并报告 `skipped`/`truncated`。
- **结果裁决**：`state` 非 `verified`/`absent` → `SAFETY_UNAVAILABLE`；`hard` → `DLP_BLOCKED`；`skipped` 非空（规范枚举 `'binary-skipped' | 'truncated' | 'redaction-unknown'`）或 `truncated === true` 或执行异常 → `SAFETY_UNAVAILABLE`（fail-closed）；`confirm` → 合并进入唯一 `mail_send_confirmation`（仅向 UI 返回 `findings[].excerpt` 或 `ctx.policy.redactExcerpt` 脱敏摘录）；`soft` → 仅记分类计数。

### 4.2 禁止事项

严禁导入 `@heluo/forge-core-policy` 子路径或声明该内件依赖；严禁复制 `content-rules.mjs` 正则或严重度表；严禁在错误消息或日志中带出原文；严禁因全局工具 `contentGate` 默认关闭而跳过 `SendGate` 本地 DLP；严禁提供关闭 DLP 的用户开关。

## 5. 发信事务、零正文审计与回退策略

- **状态机、投递前复核与对账**：完整状态迁移、`dispatch_before` 防休眠补发、投递前 IAM/绑定/策略实时复核（`ready → failed_known`）、`claim_token` 写回保护与有界只读对账契约以[模块 8 §8](08-v1-implementation-contract.md#8-状态机与崩溃恢复) 为准。
- **零正文审计**：关键写操作与发送状态变更同事务追加 `mail_audit_event`，仅记录闭集元数据（时间、`account_id`、动作、结果、稳定错误码、对象 ID、摘要前缀、计数与规则版本）；写前审计失败直接拒绝操作。
- **实网回退**：M2 实网适配器异常时立即停用实网传输并回退至 `transport.available = false` 只读/禁发态，完整保留本地未发送草稿、已发送证据与未知对账记录；绝不退回旧 CLI 或自动补发历史作业。

## 6. 待确认表

| 编号 | 具体问题 | 回答责任方 | 截止门禁 |
| --- | --- | --- | --- |
| `040F-Q1` | 融合登录架构已由[模块 11](11-desktop-auth-and-session-bridge.md)（`040K`）定稿；待实机核验 `dev`/`office` 是否共用 `webmailUrl`/`emailDomain`（`040K-Q1`）、目标企业 IAM 的 `email` 映射（`040K-Q3`）及目标 Coremail 低频 `ping` 与 30 天信任 Cookie 静默续期实测行为（`040K-Q2`） | 邮件运维团队 / 桌面壳组 | M0 / M2 准出前 |
| `040F-Q2` | 企业签发组织内容策略（经 `ctx.policy` 公开端口读取）在邮件场景下的默认启用规则集清单 | 策略与安全合规组 | M2 灰度前 |
