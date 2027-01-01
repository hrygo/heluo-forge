# 模块 11：小原 Work 桌面壳融合登录、原生连接体验与会话保活设计（Stage 1 / M0）

## 文档信息

| 项 | 内容 |
| --- | --- |
| 文档编号 | CORP-DSH-DESIGN-040K |
| 文档名称 | 模块 11：小原 Work 桌面壳融合登录、原生连接体验与会话保活设计（Stage 1 / M0） |
| 版本 | V1.3.0 |
| 文档状态 | 评审稿 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 负责 | 小原 Work 桌面壳组 / 邮件插件实施组 |
| 审核 | 待定 |
| 批准 | 待定 |
| 确认人 | 项目负责人（当前用户） |
| 确认日期 | 2026-12-30 |
| 确认事项 | 确定采用随员工包交付（`HELUO_RELEASE_CONFIG` 存固定 `webmailUrl` 与 `emailDomain`）、`auth-frame` 壳内隔离登录窗（预填锁定用户名 + 官方页输密码与首登 2FA）、零密码留存 + 低频定期只读 `ping` 保活，以及方案 P2（壳取票 + Host 受控层经 `ctx.credentials` 持会话与发请求）；邮箱绑定取自 IAM UserInfo 的 `email` 映射，`principal.subject` 仅作主体标识（不假定其等于工号或邮箱 local-part）；确认 #1442 本地只读工作台降级契约（在 IAM 实时有效且本机存在匹配当前主体的活跃 `account_binding` 时，Coremail 会话过期或离线通道不可用期间放行受控本地只读路由与已缓存 `ready` 附件原生打开，严格禁止远端写/同步/外图与切号泄漏） |
| 适用范围 | `@heluo/forge-plugin-mail` 的 M0 桌面壳登录桥、企业配置契约与 M2 实网会话层 |
| 最后更新 | 2026-12-30 |
| 目标运行时 | 小原 Work（DSH 版本锚定仓库根目录 `.dsh-version`） |
| 门禁 | 已实现 `services/forge-desktop` Coremail 隔离登录窗（`coremail-login.mjs`）、`heluo-coremail-auth` IPC 通道（`coremail-channel.mjs`）、主进程受控代理与流式下载（`coremail-http-proxy.mjs`：`stream-download`、`kind: 'trs-preflight'`、`kind: 'upload'`，退役 `kind: 'binary'`）、原生文件动作（`coremail-file-actions.mjs`）、`plugin.mail.*` 配置声明及 M2 方案 P2 `session-store`/`keepalive`/`host-coremail`；假 Electron 与模拟契约测试已通过，真实企业 IAM（`040K-Q3`）与 Coremail 实机保活（`040K-Q2`）待验。 |
| 模块状态 | 本地实现与离线验收通过（企业实机待验） |

> **编制依据**：主设计[小原邮件（Zy-Mail）DSH 原生集成与重构规划方案](../xiaoyuan-mail-native-integration.md)（`CORP-DSH-DESIGN-040 V3.0.0`）、[模块 6 安全、同步与传输](06-security-dlp-sync-and-verification.md)（`CORP-DSH-DESIGN-040F`）、[模块 8 Stage 1 实施合同](08-v1-implementation-contract.md)（`CORP-DSH-DESIGN-040H`）、[企业配置声明与读取机制](../../architecture/enterprise-config.md)、[SQLite 存储扩展与使用规范](../../engineering/sqlite-storage-conventions.md)（`CORP-DSH-ENG-004`），以及小原 Work 桌面壳既有 `auth-frame.mjs`、`iam-channel.mjs`、`@heluo/forge-plugin-wps` 独立注入范式与上游 Zy-Mail `v2.0.11` 的 `login-state.js`、`keepalive-runner.js`、`session-health.js`。
>
> **关联文档**：[主设计方案](../xiaoyuan-mail-native-integration.md)、[模块 6 安全、同步与传输](06-security-dlp-sync-and-verification.md)、[模块 8 Stage 1 实施合同](08-v1-implementation-contract.md)、[企业配置声明与读取机制](../../architecture/enterprise-config.md)、[SQLite 存储扩展与使用规范](../../engineering/sqlite-storage-conventions.md)。

## 1. 架构边界与方案 P2 职责切分

本模块采用 **方案 P2（壳内隔离窗取票 + Host 受控传输层持会话与发请求）** 与 **零密码留存 + 低频定期只读 `ping` 保活** 架构，按职责与数据面分为五层；其中同权 Host 插件可经共享的 `ctx.credentials` 按引用名读写会话引用，不是隔离边界（见 §5.2）：

| 层级 | 组件 | 持有的数据与权限 | 严格禁止 |
| --- | --- | --- | --- |
| **发布与配置层** | GitHub `release-bundle` Secret `HELUO_RELEASE_CONFIG` + `services/forge-desktop/enterprise-config.mjs` + `deploy/build.json` | 固定企业私有配置 `plugin.mail.webmailUrl` 与 `plugin.mail.emailDomain`；随员工包交付（未达正式默认启用红线前列入 `disabledExtensions`） | 写入 Git 仓库、读取运行时任意 URL 或 Client 上报地址作为 Origin 白名单 |
| **桌面壳主进程（M0）** | `services/forge-desktop/src/{coremail-login,coremail-channel,main}.mjs`（复用 `auth-frame.mjs`） | 隔离登录窗、30 天设备信任分区 `persist:coremail-auth-<accountHash>`、受信任 Origin 白名单、认证单飞队列 | 读取/记录/落盘用户邮箱密码；向渲染层/Client 返回 `sid` 或 Cookie |
| **内部 IPC 通道** | `services/forge-desktop/src/coremail-channel.mjs`（参照 `iam-channel.mjs`） | 父子进程间私有 IPC 消息 `{ channel: 'heluo-coremail-auth', ... }`，仅在桌面壳主进程与 Host 之间交接认证票据与稳定错误码 | 经由渲染进程、浏览器页面、公网或回环明文 HTTP 暴露 |
| **Host 受控层（M2）** | `packages/forge-plugin-mail/src/transport/{session-store,host-coremail,keepalive}.mjs` | 经独立 `ctx.inject(['iam'])` 与 `ctx.inject(['credentials'])` 加密持久化 `sid`/Cookies；锁死 Origin、禁跨域 3xx、字节上限、单飞刷新、低频只读 `ping` 保活 | 将 `sid`/Cookie/密码写入业务 SQLite；在日志、审计、HTTP 响应或工具面输出凭据；保存用户密码 |
| **Client 渲染层** | `packages/forge-plugin-mail/src/ui/*.tsx` | 仅展示绑定状态（如 `canonicalEmail`）、`SESSION_EXPIRED` 提示与「登录 / 重新验证」按钮 | 收集邮箱密码、接触 Cookie/`sid`/认证脚本、发起直连 Coremail 请求 |

```mermaid
flowchart TD
  CFG["HELUO_RELEASE_CONFIG (plugin.mail.webmailUrl / emailDomain)"]
  IAM["底座 ctx.iam (实时核验 + principal 主体 + UserInfo email)"]
  CRED["底座 ctx.credentials (加密持久化 sid + cookies)"]
  DERIVE["Host 取 IAM UserInfo email 并校验 emailDomain"]
  CLIENT["邮件面板 Client (零密码 / 零 Cookie / 零 sid)"]
  HOST["Host 受控传输层 (host-coremail + session-store + keepalive)"]
  IPC["内部父子进程 IPC (heluo-coremail-auth)"]
  SHELL["桌面壳主进程 coremail-login (复用 auth-frame.mjs)"]
  PART["隔离分区 persist:coremail-auth-accountHash (30 天设备信任)"]
  CM["企业 Coremail 服务器 (唯一锁定 webmailUrl Origin)"]

  CFG --> SHELL
  CFG --> HOST
  IAM --> DERIVE
  DERIVE --> HOST
  CLIENT -->|"触发登录 / 重新验证"| HOST
  HOST -->|"1. 发起认证请求 (mode / accountHash / canonicalEmail)"| IPC
  IPC --> SHELL
  SHELL --> PART
  SHELL -->|"2. 预填锁定 #uid, 用户输密码 + 首登 2FA"| CM
  CM -->|"3. 校验 Origin + 三条件完成判定, 提取 sid + cookies"| SHELL
  SHELL -->|"4. 仅经内部 IPC 返回票据"| IPC
  IPC --> HOST
  HOST -->|"5. 探活反核实际邮箱 === canonicalEmail"| CM
  HOST -->|"6. 校验通过后加密写入 (禁入业务 SQLite)"| CRED
  HOST -->|"7. 低频只读 ping (默认 900s, 三态分诊)"| CM
  CLIENT -.->|"仅通过 /mail/v1 读业务快照与状态"| HOST
```

## 2. 企业配置与随员工包交付契约

1. **发布配置声明（`services/forge-desktop/enterprise-config.mjs`）**：
   - 新增 `mail` 命名空间（`owner: '@heluo/forge-plugin-mail'`、`under: 'plugin'`、`section: 'mail'`），并在 `DESKTOP_EXTENSIONS` 登记 `{ role: 'mail', package: '@heluo/forge-plugin-mail', zoneKey: false }`（是否按网络限区待 `040K-Q1` 实测确认）。登记前须先落 W0 的 `packages/forge-plugin-mail/package.json`：`tests/env-contract.test.mjs` 要求登记表中的每个扩展都有对应 workspace 包；M0 其余桌面壳工作可与 W0 并行。
   - 声明两个固定企业私有键（`sensitivity: 'private'`，统一存于 GitHub `release-bundle` 环境单一 Secret `HELUO_RELEASE_CONFIG`）：
     - `plugin.mail.webmailUrl`（`kind: 'url'`，`required: false`）：企业 Coremail 服务根地址，示例 `https://mail.corp.example`，须为 `https`（不含账号、查询串或片段）；`deploy/build.json` 列出 `forge-plugin-mail` 时必填。
     - `plugin.mail.emailDomain`（`kind: 'text'`，`required: false`）：企业邮箱 `@` 后域名后缀，示例 `corp.example`，小写规范化域名（不含前导 `@`、空白或路径）；`deploy/build.json` 列出 `forge-plugin-mail` 时必填。
   - 更新声明后须运行 `node scripts/env-contract.mjs report` 并重新生成 `docs/contracts/release-config.schema.json`。
   - **发布链必须同步改动**：`scripts/lib/release-config.mjs` 的 `NAMESPACE_ORDER` 加入 `mail`（否则 `declarationProblems` 直接拒绝该命名空间），并由 `EXTENSION_OF_NAMESPACE` 将 `mail` 关联到 `role: mail`；`scripts/build-employee-package.mjs` 增加 `mail` 段的验证、条件必填判断、统一配置 `config.mail` 组装和 manifest `configKeys`；`tests/env-contract.test.mjs`（含硬编码登记表）与 `tests/build-employee-package*` 补正反用例。未列入 `build.desktopExtensions` 时不交付该段；列入时 `webmailUrl`/`emailDomain` 必填。桌面壳读取发布包 `enterprise-config.json` 的 `config.mail`，Host 按 P11 读取 `forgeEnterpriseBase.mail`，不直接读文件或环境变量。
2. **随员工包交付策略（`deploy/build.json`）**：
   - `@heluo/forge-plugin-mail` 在完成 M0/M1/M2 后登记入 `deploy/build.json` 的 `build.desktopExtensions`，保证桌面壳与 Host 读取同一份受信任的 `plugin.mail.webmailUrl` 与 `plugin.mail.emailDomain`。
   - 在全部正式默认启用红线（开箱即用与实机验收）达成前，将 `forge-plugin-mail` 同时列入 `build.disabledExtensions`（随包交付、默认禁用、用户按需启用）。
   - **唯一 Origin 白名单**：桌面壳导航守卫与票据回收校验只认随员工包注入的 `plugin.mail.webmailUrl` 的 `origin`（`scheme + host + port`），拒绝任何插件动态传入、用户手输或重定向跳转的外部域名。

## 3. IAM 身份绑定与账号一致性门禁

1. **独立服务注入**：遵循 `@heluo/forge-plugin-wps` 工程范式，Host 在装配时分别执行 `ctx.inject(['iam'], ...)` 与 `ctx.inject(['credentials'], ...)`（禁止写进同一个注入数组造成互相等待阻塞）。
2. **主体与邮箱分别取权威来源**：`ctx.iam.getSession()` 的 `principal {issuer, subject}` 是当前员工主体标识，只用于主体隔离和 `accountHash` 组成，**不假定它是工号或邮箱 local-part**。邮箱地址通过 `ctx.iam.getIdentityProfile()`（缓存缺失时按 `ctx.iam.resolveIdentityProfile()` 按需读取）获取：优先使用 `profile.email`；`profile.email` 为空时可由 `profile.workNo` 推导 `<workNo>@<emailDomain>`，且两种来源均须严格通过域名后缀与格式校验。两者均须核验 `status === 'ready'`、`signedIn === true` 且未过期；`email` 与 `workNo` 均缺失、资料读取失败或返回非法值时 fail-closed 拒绝登录与所有邮箱访问，绝不回退用户手输地址或 `subject + '@' + emailDomain`。
3. **唯一邮箱校验与绑定键**：
   - `canonicalEmail = normalize(identity.email)`（去首尾空白并转小写），且必须为单一合法地址并以 `@${emailDomain}` 结尾；
   - `principal.subject` 缺失、为空或含控制字符，`identity.email` 缺失/格式非法，`emailDomain` 非法，或 `email` 域后缀不符时，一律 fail-closed 拒绝登录与所有邮箱访问；
   - `accountHash = sha256(`${issuer}:${subject}:${canonicalEmail}`).slice(0, 16)`，用于隔离桌面壳认证分区 `persist:coremail-auth-<accountHash>` 与 `ctx.credentials` 存储键名。
4. **登录完成反核一致性**：Host 收到桌面壳返回的 `{ sid, cookieString, auth, finalUrl }` 后，必须先发起实网只读探活并核对服务端返回的实际归属邮箱 `=== canonicalEmail`；不一致时立返 `AUTH_ACCOUNT_MISMATCH`，拒绝写入 `ctx.credentials`，并通知桌面壳清理该账号的 `persist:coremail-auth-<accountHash>` 分区，杜绝串号。
5. **登出与会话失效熔断**：`ctx.iam` 发生登出、令牌撤销或 `issuer`/`subject` 变更时，立即中止桌面壳在途 Coremail 登录窗、清空 Host 内存会话句柄与 60s 联系人排序缓存、停止 `ping` 与后台同步定时器。
6. **不提供账号切换**：本方案不提供用户手动切换邮箱账号、绑定多个邮箱或回退手输地址的入口。邮箱账号由当前 IAM 主体（`issuer` + `subject`）与受信 `email` 映射唯一确定；IAM 登出、会话失效或主体重新登录时，立即关闭当前登录窗并清空 Host 内存态与旧主体会话，按新主体重新开始，不复用旧主体会话。

## 4. 壳内隔离登录窗与首登 2FA 闭环（零密码经手）

### 4.1 交互首登与重登（`mode: 'interactive'`）

- **复用 `auth-frame.mjs`**：桌面壳新建 `BrowserWindow` + `WebContentsView`（`contextIsolation: true`、`sandbox: true`、`nodeIntegration: false`、`webSecurity: true`、`devTools: false`），顶栏仅显示「企业邮箱登录」、受信任 Origin、HTTPS 锁与「取消」按钮；硬超时 `300s`。
- **持久化隔离分区**：常规模式使用 `electron.session.fromPartition('persist:coremail-auth-' + accountHash)` 保留 Coremail 30 天设备信任 Cookie；在 Linux 缺失系统加密后端（`safeStorage.isEncryptionAvailable() === false`）时强制改用非持久化内存分区 `electron.session.fromPartition('coremail-auth-mem-' + accountHash)`，避免 Cookie 落盘。
- **导航与下载拦截**：复用 `webRequest.onBeforeRequest`、`will-frame-navigate`、`will-redirect`、`setWindowOpenHandler` 与 `will-download`，仅放行已配置 `plugin.mail.webmailUrl` 的精确 Origin。
- **交互前会话 Cookie 清理**：`mode: 'interactive'` 加载登录页前，仅清除同 Origin（含子路径如 `Path=/coremail`）陈旧的 `Coremail.sid` 与 `sid` 会话 Cookie，保留 30 天设备信任与用户名 Cookie。
- **预填与锁定用户名**：通过 `framesInSubtree` 严格仅向顶层帧与精确同源（`allowedOrigin`）subframe 注入受控辅助脚本，适配多选择器与 `local-part`/`full-email` 域名模式：
  1. 写入 `canonicalEmail`（或对应 `local-part`）并设为只读/锁定（防用户手动切换他人账号）；
  2. 仅在首次锁定时聚焦密码框，用户直接在官方页面输入密码并在首登时完成短信/动态 2FA；
  3. 在登录页与 2FA 页（`#verify` / `.sms-verify-wrap`）均执行一次性的 `input.j-authorize-device` 自动勾选（优先点击 JoyUI 包裹 `label.authorize-device-wrap` / `.authorize-device-wrap i.checkbox`，保留用户手动取消选择；2FA 页仍跳过 `#uid` 预填锁定与密码框聚焦），以启用 30 天设备信任 Cookie。
  - **桌面壳与插件绝不读取、监听、记录或存储密码输入框的值**。
- **确定性完成判定（对齐 Zy-Mail `src/auth/login-state.js`）**：禁止仅靠 URL 含 `sid=` 判定成功（2FA 页面同样带 `sid=`）。终端 URL 须精确等于 `plugin.mail.webmailUrl` 的 Origin，兼容 query/hash/Cookie `sid`，且非 2FA 页面、非登录表单；命中 `#mailList`/`.maillist-container`/`.main-content` 可见时立即完成，否则在 `readyState === 'complete'` 且存在有效 `sid` 与 Cookie 时执行协议级回退（连续 `2` 轮稳定确认 `needsStability`）。结算前执行有界 `flushStore()` 并复核未被取消/中止。

### 4.2 隐藏静默续期（`mode: 'silent'`）与单飞队列

- **触发条件**：仅当 Host 低频 `ping` 或正常 API 请求收到明确的 Coremail 会话拒绝（`reason: 'api-rejected'`）时触发。
- **执行约束**：挂载同一 `persist:coremail-auth-<accountHash>` 分区，`show: false`、`backgroundThrottling: false`，固定硬超时 `30s`。
- **阻塞与交互即刻退出**：监听 `select-client-certificate`、`login` 与 CDP `Page.javascriptDialogOpening`（立即拒绝关闭），并在窗口关闭/销毁时 `detach()`；一旦检出登录框（`#fakePassword`/`#uid`）、2FA 页面（`.sms-verify-wrap`）或任意原生弹窗，**立即销毁隐藏窗并返回 `AUTH_INTERACTIVE_REQUIRED`**，由 UI 展示「重新验证」按钮引导用户触发交互登录（30 天设备信任期内仅需重输一次密码，免 2FA）。
- **单点认证队列（Single-Flight）**：桌面壳主进程维护按 `accountHash` 键控的单飞锁，并发静默请求合并复用同一 Promise；交互登录打开期间拒绝并行新建第二个窗口。

## 5. 内部 IPC 通道与 Host 会话持久化（方案 P2）

### 5.1 内部父子进程 IPC（`services/forge-desktop/src/coremail-channel.mjs`）

参照既有 `services/forge-desktop/src/iam-channel.mjs` 的安全消息模式，在桌面壳与 Host 子进程之间建立私有 IPC 通道（标签 `heluo-coremail-auth`）：

- **请求（Host → 桌面壳）**：
  - 认证控制：`{ channel: 'heluo-coremail-auth', type: 'authenticate' | 'abort' | 'clear-partition', id, mode?: 'silent' | 'interactive', accountHash, canonicalEmail }`；
  - 受控 HTTP 代理（经桌面壳 Chromium 网络栈 `electron.net.request` 转发）：`{ channel: 'heluo-coremail-auth', type: 'http-request', id, kind: 'probe' | 'api' | 'trs-preflight' | 'upload', method, url, headers?, body?, bodyBase64?, timeoutMs?, maxResponseBytes? }` 与 `{ channel: 'heluo-coremail-auth', type: 'http-abort', id }`（`kind: 'binary'` 全量 `base64` 缓冲已退役并返回 `HTTP_INVALID_REQUEST`）；
  - 受控主进程流式附件下载（独立 `inFlightStreams` 池，`maxInFlightStreams = 4`）：`{ channel: 'heluo-coremail-auth', type: 'stream-download', id, url, headers?, targetTempPath, maxBytes?, stallTimeoutMs?, maxDurationMs? }` 与 `{ channel: 'heluo-coremail-auth', type: 'stream-download-abort', id }`；
  - 受控系统原生文件动作：`{ channel: 'heluo-coremail-auth', type: 'file-action', id, action: 'open' | 'reveal' | 'save-as', accountHash, relativePath, suggestedFileName?, confirmDangerous? }`。
- **响应（桌面壳 → Host）**：
  - 认证成功：`{ channel: 'heluo-coremail-auth', type: 'authenticate-result', id, ok: true, sid, cookieString, auth, finalUrl }`；
  - 认证失败：`{ channel: 'heluo-coremail-auth', type: 'authenticate-result', id, ok: false, code }`，其中 `code` 闭集为 `AUTH_INTERACTIVE_REQUIRED`、`AUTH_CANCELLED`、`AUTH_TIMEOUT`、`AUTH_ORIGIN_MISMATCH`、`AUTH_NETWORK_UNREACHABLE`、`AUTH_UNAVAILABLE`、`AUTH_INVALID_REQUEST`；
  - HTTP 代理响应：`{ channel: 'heluo-coremail-auth', type: 'http-request-result', id, ok: true, status, headers, bodyText?, setCookies?, redirectHops? }` 或 `{ channel: 'heluo-coremail-auth', type: 'http-request-result', id, ok: false, code }`（仅限 `HTTP_*` 闭集错误码）；
  - 流式下载进度与结果：`{ channel: 'heluo-coremail-auth', type: 'stream-download-progress', id, downloadedBytes, totalBytes? }` 与 `{ channel: 'heluo-coremail-auth', type: 'stream-download-result', id, ok: true, status, headers, byteSize, sha256, headBase64, setCookies?, redirectHops? }`（失败返回 `ok: false, code`）；断连或重挂时同时中止 HTTP 与流式下载两个池；
  - 原生文件动作结果：`{ channel: 'heluo-coremail-auth', type: 'file-action-result', id, ok: true, cancelled? }` 或 `{ channel: 'heluo-coremail-auth', type: 'file-action-result', id, ok: false, code }`（仅限 `FILE_*` 闭集错误码，永不返回宿主完整路径）。
- **隔离硬约束**：消息仅走父子进程内部 IPC，绝不经由渲染进程、WebUI、回环 HTTP 或 `postMessage`；桌面壳对 `canonicalEmail` 校验域名后缀与 `plugin.mail.emailDomain` 一致，异常直接拒绝。

### 5.2 Host 会话持久化与受控传输边界

- **受控 HTTP 代理与主进程流式下载（`services/forge-desktop/src/coremail-http-proxy.mjs`）**：
  - `kind: 'api'` 仅放行精确 HTTPS 同源、无片段、单值必选参数的三条 Coremail XT5 `POST` 端点：`/coremail/s/json`（须带单值非空 `func`）、`/coremail/XT5/jsp/readMessage.jsp`（须带单值非空 `sid`）与 `/coremail/common/mbox/compose.jsp`（须带单值非空 `sid` 且 `func=mbox:compose`），严格零跟跳；
  - `kind: 'upload'` 仅放行带单值 `sid` 与 `composeId` 的 `POST /coremail/XT5/jsp/upload.jsp?func=directData`，强制 `multipart/form-data; boundary=...` 请求头、普通附件 `bodyBase64` 解码上限 **`25 MiB`（`26,214,400` 字节）**（超限走企业 Coremail 超大附件 / 文件中转站）、严格零跟跳，遇 `302/401/FA_INVALID_SESSION` 透传 `SESSION_EXPIRED`；
  - `kind: 'trs-preflight'` 仅放行 `GET /coremail/viewDownloadFile.jsp`（`sid`/`key`/`code`），响应体上限 `64 KB` 文本，支持最多 `3` 跳同源非登录/非脚本路径重定向跟跳与 `Set-Cookie` 合并；`kind: 'binary'` 全量 `base64` 缓冲已退役并拒绝为 `HTTP_INVALID_REQUEST`；
  - `executeCoremailStreamDownload` 放行受控附件下载 `GET` 端点（`/coremail/mbox-data`、`/coremail/s?func=mbox:getMessageData`、`/coremail/viewDownloadFile.jsp`、`/coremail/downloadFile.jsp`），支持最多 `3` 跳同源非登录/非脚本路径重定向跟跳（拒绝 `;`、`//`、危险编码、`/coremail/s/*` 与非白名单 `*.jsp`），直接以 `wx` `0o600` 流式写入目标临时文件（上限 `2 GB`、空闲 `stallTimeoutMs` 与总时长 `maxDurationMs` 双超时、增量计算 `sha256` 与 `8 KB` `headBase64` 魔数头部、节流回传 `onProgress`；非 200 不建文件，中止/异常/超限即关句柄并删除临时文件）。桌面壳控制器 `services/forge-desktop/src/shell/coremail-controller.mjs` 仅输出闭集 `func`（含 `jsp:upload`）、`redirectTarget`、`redirectHops` 与 `byteSize` 脱敏日志。
- **受控原生文件动作（`services/forge-desktop/src/coremail-file-actions.mjs`）**：`resolveAnchoredAttachmentPath` 将目标路径严格锚定在 `<profileDir>/mail-attachments/acc_<accountHash>/` 下，阻断 `..`、`\`、绝对路径、控制字符并经 `lstat`+`realpath` 拦截符号链接；`open` 对 `DANGEROUS_OPEN_EXTENSIONS` 可执行/脚本扩展名强制要求 `confirmDangerous: true`；`reveal` 调用 `showItemInFolder`；`save-as` 调用 `showSaveDialog` + `copyFile` 且永不返回宿主 `filePath`。
- **加密会话存储（`src/transport/session-store.mjs`）**：通过底座 `ctx.inject(['credentials'])` 对接 DSH 唯一权威凭据接口 `resolve(ref)`、`set(ref, value)` 与 `unset(ref)`，将 `{ version: 1, sid, cookieString, auth, canonicalEmail, updatedAt, ownerEmails? }` 序列化为单个非空 JSON 字符串（`ctx.credentials` 单引用只接受非空字符串），加密保存在按 `accountHash` 隔离的凭据引用 `mail_session_<accountHash>` 下；可选 `ownerEmails` 为 `1..16` 个规范化去重邮箱数组，缺失时保持向后兼容，非法值按 `schema-invalid` fail-closed 处理。缺失 `resolve`/`set` 接口、返回非字符串值、缺版本、未知版本、JSON 损坏或解密失败均 fail-closed 视为不可用，不自动清空已存凭据。**严禁写入插件业务 SQLite，严禁保存用户邮箱密码**。
- **引用名不是访问控制**：`accountHash` 与引用名只做数据分区；同一 Host 进程的同权插件可通过共享 `ctx.credentials` 按引用名读取或覆盖该会话值。本设计保证 Client 渲染层、日志、审计、错误体与工具面不接触 `sid`/Cookie，不宣称对同权 Host 插件隔离；须在威胁模型中接受并复核该残余风险。
- **邮箱归属反核（`verifyMailboxOwner`）**：Host 获取票据后调用 `user:getAttrs`，主请求体为 `{ attrIds: ['email'], optionalAttrIds: ['primary_email', 'dn_email', 'user_at_domain', 'mainEmail', 'primaryEmail'] }`；仅当响应为 `health-inconclusive` 时有界回退至 `{ attrIds: ['email'] }` 与 `{ optionalAttrIds: ['email', 'primary_email', 'dn_email', 'user_at_domain'] }`。归属判定遍历全部权威邮箱属性（`var.email`、`var.primary_email`、`var.dn_email`、`var.dnemail`、`var.user_at_domain`、`var.mainEmail`、`var.primaryEmail`、`data.email`），任意一项规范化后与 `canonicalEmail` 精确相等即通过（支持工号推导的 `canonicalEmail` 命中 Coremail 工号目录邮箱 `dn_email` 并与拼音主邮箱共存），并收集全部同域权威地址为 `ownerEmails` 供 `reply_all` 与联系人排序排除本人多地址及匹配部门，严禁采信 `alt_email` 等非权威外部邮箱属性。全部缺失或均不一致时一律返回 `AUTH_ACCOUNT_MISMATCH`、拒绝落盘并发送 `clear-partition`；脱敏诊断事件仅记录命中的字段名或已返回字段名列表，不记录任何邮箱地址或凭据。失败归类严格区分：`request-error` 映射 `AUTH_NETWORK_UNREACHABLE`，`api-rejected` 或 `health-inconclusive` 映射 `AUTH_UNAVAILABLE`。
- **受控传输层与 XT5 协议适配（`src/transport/host-coremail.mjs`）**：
  - 所有 Coremail HTTP 请求统一在此发起，插件领域层、路由层、Client 渲染层、日志、审计与后续工具面严禁接触 `sid` 或 `cookieString`；
  - 强制锁死请求 Origin === `plugin.mail.webmailUrl` Origin；
  - `probe`/`api`/`upload` 严格禁止跟随 `3xx` 重定向；`trs-preflight` 与 `stream-download` 仅在桌面代理内允许有界同源非登录/非脚本跟跳，遇 `suspect-auth` 时先经单飞 JSON `ping` 探活确认；仅 `AUTH_INTERACTIVE_REQUIRED` 触发 `SESSION_EXPIRED`，瞬时续期错误映射 `TRANSPORT_UNAVAILABLE` 且受连接代际保护避免反杀新会话；
  - 强制配置并发上限（控制面/RPC 高优调度、直接槽位交接）、请求超时与响应体字节上限；
  - 遇明确 `api-rejected` 时经单飞锁触发一次 `mode: 'silent'` 刷新，刷新成功则**仅对幂等只读请求**（含 `readMessage.jsp`）重放一次；
  - **目录、列表与正文协议**：`syncFolders` 递归展开 `children`（收件箱子夹继承 `inbox` 角色）并将病毒文件夹 `id: 6` 归类为 `spam`；`syncMessages` 传入 `summaryWindowSize: 50` 与完整查询字段，规范化解析 `"Name <email>"` 地址列表、裸 CST 时间戳（`+08:00` → ISO UTC）与白名单头；`readMessage` 走 `POST /coremail/XT5/jsp/readMessage.jsp` 表单协议，`GET /messages/:id` 对空缓存行懒加载并经 `parse5` 清洗 HTML、`extractPlainTextFromHtml` 提取纯文本后落库缓存；`sync-runner` 冲突更新补齐发件人/时间/地址/头字段而不覆盖已缓存正文；
  - **两步投递（`DeliveryPort`）**：先 `POST /coremail/s/json?func=mbox:compose` 分配 `composeId`，再单次 `POST /coremail/common/mbox/compose.jsp?func=mbox:compose` 提交 `action: 'deliver'`；遇超时/断连/会话异常一律落 `sent_unknown`，绝不自动重投。
- **脱敏结构化诊断**：Host 经 `ctx.logger` 记录 `coremail.verify-owner`、`coremail.session-save` 与 `coremail.auth.state` 脱敏事件；桌面壳 `coremail-controller.mjs` 在 `httpRequest` 出口记录 `coremail.http`（仅含 `kind`、`func`——JSP 端点归一化为 `jsp:readMessage` / `jsp:compose`、`ok`、`status`、`code`、`durationMs`），并在中止/清分区出口记录 `coremail.auth.abort` 与 `coremail.partition.clear`（仅含布尔 `hasAccount`，严禁记录 `accountHash`、URL、请求头、Cookie、`sid`、邮箱地址或响应正文）。

## 6. 低频定期只读 `ping` 保活机制

为在**零密码留存**前提下最大化延长 `sid` 活跃窗口、减少用户重输密码频次，Host 在 `session-store` 持有有效会话且当前 `ctx.iam` 就绪时启动低频只读保活（`src/transport/keepalive.mjs`），算法参照上游 Zy-Mail `src/auth/keepalive-runner.js` 与 `src/infrastructure/coremail/session-health.js`：

1. **探测请求**：只读调用 `POST /coremail/s/json?sid=...&func=mbox%3AlistMessages`（带 `Referer: <baseUrl>/coremail/XT5/index.jsp?sid=...`，参数 `fid: 1, start: 0, limit: 1, mode: "count", returnTotal: true`），不改变任何邮件已读状态；默认间隔 **`mail.keepalive.intervalSec = 900`（15 分钟）**，允许范围 `300–3600` 秒，在进入 `authorizing`、会话过期、`account-mismatch`、IAM 失效或宿主卸载时自动停止。
2. **三态严格分诊（防断网弹窗风暴）**：

| `ping` 结果 | 判定条件 | 处置动作 |
| --- | --- | --- |
| **存活（`alive`）** | `ok === true` | 保持会话活跃、重置退避计数，等待下一周期 |
| **不可判 / 网络异常（`request-error` / `health-inconclusive`）** | 离线、DNS 故障、超时、代理/门户页 HTML、非预期响应 | 仅记录脱敏诊断状态并按有界退避等待下轮；**绝不触发静默刷新，绝不弹登录窗** |
| **明确会话拒绝（`api-rejected`）** | Coremail 返回明确会话失效/拒绝码 | 经单飞锁触发一次 `mode: 'silent'` 隐藏窗刷新；成功则更新 `ctx.credentials` 并恢复；返回 `AUTH_ACCOUNT_MISMATCH` 则停止保活、清空内存会话并切至 `unavailable(account-mismatch)`；返回 `AUTH_INTERACTIVE_REQUIRED` 则置 `SESSION_EXPIRED`、清空内存会话、停止保活与同步，并在 UI 温和提示「登录已过期，点击重新验证」（30 天设备信任期内免 2FA） |

## 7. M0 / M2 文件 allowlist、验收矩阵与待确认项

### 7.1 新增与修改文件清单

| 阶段 | 路径 | 动作 | 职责 |
| --- | --- | --- | --- |
| **M0** | `services/forge-desktop/enterprise-config.mjs` | Modify | 在 W0 包骨架已存在后注册 `forge-plugin-mail` 到 `DESKTOP_EXTENSIONS` 并声明 `plugin.mail.webmailUrl`、`plugin.mail.emailDomain` |
| **M0** | `docs/contracts/release-config.schema.json` | Modify | 由 `node scripts/env-contract.mjs report` / `schema` 派生更新 |
| **M0** | `scripts/lib/release-config.mjs`、`scripts/build-employee-package.mjs` | Modify | 注册 `mail` 命名空间与 `role: mail` 映射；增加 `mail` 段条件必填校验、统一配置 `config.mail` 与 manifest `configKeys` 组装 |
| **M0** | `services/forge-desktop/src/coremail-login.mjs` | Create | 复用 `auth-frame.mjs` 实现交互首登（预填锁 `#uid` + 2FA + 勾选信任设备）与 30s 隐藏静默续期 |
| **M0** | `services/forge-desktop/src/coremail-channel.mjs` | Create | 参照 `iam-channel.mjs` 实现 `heluo-coremail-auth` 私有父子进程 IPC 通道（含隔离 `inFlightStreams` 池与 `file-action`） |
| **M0** | `services/forge-desktop/src/coremail-http-proxy.mjs` | Create | 实现 `probe`/`api`/`trs-preflight`/`upload` 受控代理与 `executeCoremailStreamDownload` 主进程流式落盘 |
| **M0** | `services/forge-desktop/src/coremail-file-actions.mjs` | Create | 实现锚定目录校验、危险扩展名二次确认及 `open`/`reveal`/`save-as` 原生文件动作 |
| **M0** | `services/forge-desktop/src/main.mjs` | Modify | 装配 `coremail-channel`、读取发布包统一配置的 `config.mail` 并在 IAM 登出或会话失效时熔断清理 |
| **M0** | `services/forge-desktop/test/coremail-login.test.mjs`、`coremail-channel.test.mjs`、`coremail-http-proxy.test.mjs`、`coremail-file-actions.test.mjs`、`tests/env-contract.test.mjs`、`tests/build-employee-package.test.mjs`、`tests/build-employee-package/extensions-and-config.test.mjs` | Create/Modify | 覆盖 Origin 白名单、预填锁脚本边界、三条件完成判定、隐藏窗拦截、单飞锁、IPC 闭集错误码、流式下载与取消/超限清理、原生文件动作安全锚定；补 `mail` 配置登记、必填校验与统一配置组装正反用例 |
| **M2** | `packages/forge-plugin-mail/src/transport/session-store.mjs` | Create | 独立 `ctx.inject(['credentials'])` 加密持久化带版本的 JSON 会话字符串（零密码、零 SQLite） |
| **M2** | `packages/forge-plugin-mail/src/transport/keepalive.mjs` | Create | 低频只读 `ping` 保活与三态严格分诊（默认 `900s`） |
| **M2** | `packages/forge-plugin-mail/src/transport/host-coremail.mjs` | Create | 方案 P2 受控传输适配器（锁 Origin、禁 3xx、响应上限、单飞刷新、投递永不自动重投） |
| **M2** | `deploy/build.json` | Modify（受控验收阶段） | 登记 `forge-plugin-mail` 随包交付（正式达标前同时列入 `disabledExtensions`） |

### 7.2 `V1-M0-01` 细化验收断言

| 断言 ID | 验收项 | 可观察通过标准 |
| --- | --- | --- |
| `M0-A1` | 配置与 Origin 白名单 | `plugin.mail.webmailUrl` 与 `emailDomain` 仅来自 `HELUO_RELEASE_CONFIG` 随包配置；非白名单 Origin 或跨域 3xx 跳转全部拦截 |
| `M0-A2` | IAM 邮箱绑定与防错绑 | `canonicalEmail` 只取 IAM UserInfo `email`（`plugin.iam.profileFields` 的 `email` 映射 → `getIdentityProfile()`/`resolveIdentityProfile()`）并校验 `@emailDomain`；映射缺失/非法 fail-closed；登录实测邮箱不符返回 `AUTH_ACCOUNT_MISMATCH` 并清理分区；不采用 `principal.subject + '@' + emailDomain` |
| `M0-A3` | 隔离登录窗与零密码留存 | 交互窗预填并锁定 `#uid`，仅在官方页输密码与首登 2FA，自动勾选信任设备；全仓库源码、钥匙串与业务 SQLite 零邮箱密码留存 |
| `M0-A4` | 确定性完成与隐藏窗收口 | 2FA 页含 `sid=` 不误判为完成；隐藏窗遇登录框/2FA/JS 弹窗/证书请求在 `30s` 内立即销毁并返回 `AUTH_INTERACTIVE_REQUIRED` |
| `M0-A5` | 方案 P2 内部 IPC 与零接触边界 | 票据仅经 `heluo-coremail-auth` 内部 IPC 交接；Client 渲染层、日志、审计与业务 SQLite 零 Cookie/`sid`；不向 WebUI、回环 HTTP 或工具面暴露凭据 |
| `M0-A6` | IAM 登出/会话失效熔断 | IAM 登出、令牌撤销或 `issuer`/`subject` 变更时立即关窗、清 Host 内存会话句柄与 60s 联系人排序缓存 |

`V1-M2-01` 另须通过以下只在 M2 创建的断言：

| 断言 ID | 验收项 | 可观察通过标准 |
| --- | --- | --- |
| `M2-A1` | 会话加密持久化与隔离 | `{ version: 1, sid, cookieString, auth, canonicalEmail, updatedAt }` 以单个 JSON 字符串写入 `ctx.credentials` 的 `mail_session_<accountHash>`，按 `accountHash` 分区；Client、日志、审计、错误体与业务 SQLite 零凭据；损坏、未知版本或解密失败 fail-closed |
| `M2-A2` | 低频 `ping` 三态分诊与 IAM 熔断 | 断网/超时/`health-inconclusive` 绝不触发刷新或弹窗；仅 `api-rejected` 触发单飞静默刷新；IAM 登出或会话失效立即关窗、清内存缓存并停 `ping` 与同步 |

### 7.3 待确认表

| 编号 | 具体问题 | 回答责任方 | 截止门禁 |
| --- | --- | --- | --- |
| `040K-Q1` | 开发测试网（`dev`）与办公网（`office`）是否共用同一组 `plugin.mail.webmailUrl` / `emailDomain`，还是需按网络拆分为双套键并设 `zoneKey: true` | 邮件运维团队 / 项目负责人 | M0 改 `enterprise-config.mjs` 前 |
| `040K-Q2` | 目标企业 Coremail 在真实环境下：`mbox:listMessages` 低频 `ping`（默认 `900s`）的实际保活上限，以及 `sid` 过期后仅凭 30 天信任 Cookie 能否由隐藏窗无感换取新 `sid` | 邮件运维团队 / M2 实测 | M2 受控账号实测阶段 |
| `040K-Q3` | 目标企业 IAM UserInfo 是否配置并返回可用的 `email` 声明（`plugin.iam.profileFields` 的 `email` 映射）；无法提供时本方案不得进入 M0/M2 | 企业 IAM / 邮件运维团队 | M0 改邮箱绑定逻辑前 |
| `040K-Q4` | 随员工包交付路线与纲领 R2/R4/L3「市场优先、默认不内置」的例外依据与审批记录 | 项目负责人 / 架构组 | M2 登记 `deploy/build.json` 前 |

## 8. 原生连接体验与用户旅程

### 8.1 体验原则

- **连接，不是配置**：用户可见文案统一使用「连接企业邮箱」「邮箱连接」「重新验证」；不出现「绑定」「授权码」「SID」「Cookie」「错误码」等内部术语，也不展示 `emailDomain`、`webmailUrl` 或原始异常。
- **身份即账号**：连接页只展示由 IAM 映射得到的 `auth.email`，不提供邮箱输入框、域名/服务器配置、授权码或账号切换入口。
- **无感优先，按需打扰**：已有可用会话直接恢复，不闪登录页；打开官方登录窗只由用户点击主操作触发；连接成功不弹全局模态或系统通知，只在面板内用 `role="status"` 告知并归还焦点。
- **一处状态、两个入口同源**：主面板与设置页的「邮箱连接」卡片消费同一份 `GET /bootstrap` `auth` 快照（契约见[模块 8 §5.2.1](08-v1-implementation-contract.md#521-auth-状态快照)），并在同一连接状态上更新；不各自发起登录或各自轮询出不同结果。
- **安全边界不降级**：密码与首登 2FA 只在官方页面输入；Host 验活并为唯一会话所有者；Client 只接触普通状态、`canonicalEmail` 与 `lastVerifiedAt`，永不接触 `sid`/Cookie；不提供账号切换。

### 8.2 状态机与宿主状态

`auth` 是连接的唯一权威状态：`state ∈ needs-login | authorizing | connected | unavailable`。`checking` 只是 Client 首次 `GET /bootstrap` 尚未返回时的本地骨架，不写回 API。`bound` 保留且等价于 `auth.state === 'connected'`。

#### 8.2.1 主状态机（Host `auth-controller` + `host-coremail` + `keepalive` + `routes`）

```mermaid
stateDiagram-v2
    [*] --> NeedsLogin_Initial : "启动 / reset"

    state "前置准入门禁 (getAuthSnapshot 实时优先)" as PreGate {
        IAMDenied : "401 IAM_DENIED (未登录企业账号)"
        Unavail_Cfg : "unavailable (config-missing / email-unmapped / transport-unavailable)"
    }

    state "needs-login (可发起登录)" as NeedsLogin {
        NeedsLogin_Initial : "initial (首次连接)"
        NeedsLogin_Expired : "session-expired (会话过期)"
        NeedsLogin_Cancelled : "cancelled (已取消)"
        NeedsLogin_Timeout : "timeout (登录超时)"
        NeedsLogin_Network : "network (网络/VPN 异常)"
        NeedsLogin_Transport : "transport-unavailable (校验或凭据保存失败)"
    }

    state "authorizing (登录/核验中)" as Authorizing {
        DesktopWindow : "1. 桌面隔离窗登录 (预填锁定 + 轮询 + flushStore)"
        VerifyOwner : "2. Host verifyMailboxOwner (user:getAttrs + 有界回退)"
        SaveSession : "3. Host sessionStore.write (ctx.credentials.set)"
        DesktopWindow --> VerifyOwner : "ok + sid/cookie"
        VerifyOwner --> SaveSession : "邮箱归属匹配"
    }

    state "connected (已连接 · keepalive 运行)" as Connected {
        Active : "会话活跃 (lastVerifiedAt 持续更新)"
        SilentRenew : "静默刷新 (单飞 renewSilent)"
        Active --> SilentRenew : "ping 或只读 API 返回 api-rejected"
        SilentRenew --> Active : "刷新成功 (写回凭据库)"
    }

    state "unavailable (归属不一致)" as Unavail_Mismatch {
        Mismatch : "account-mismatch (已 clearPartition, 允许重登)"
    }

    NeedsLogin_Initial --> Connected : "GET /bootstrap -> ensureRestored (credentials.resolve 命中有效会话)"
    NeedsLogin_Initial --> NeedsLogin_Initial : "credentials 延迟注入 (unavailable) -> retryRestore"

    NeedsLogin --> Authorizing : "POST /auth/start (revalidating=false)"
    Unavail_Mismatch --> Authorizing : "POST /auth/start (允许重试)"
    Connected --> Authorizing : "POST /auth/start revalidate=true (revalidating=true)"

    Authorizing --> Connected : "保存成功 (写 account_binding + 启 keepalive)"
    Authorizing --> Connected : "取消且 revalidating=true (保留原 lastVerifiedAt)"
    Authorizing --> Unavail_Mismatch : "AUTH_ACCOUNT_MISMATCH (先 clearPartition, 拒写凭据)"
    Authorizing --> NeedsLogin_Cancelled : "POST /auth/cancel 或关窗 (revalidating=false)"
    Authorizing --> NeedsLogin_Timeout : "AUTH_TIMEOUT (300s)"
    Authorizing --> NeedsLogin_Network : "AUTH_NETWORK_UNREACHABLE (仅真实网络/加载失败)"
    Authorizing --> NeedsLogin_Transport : "AUTH_UNAVAILABLE / ORIGIN_MISMATCH / INVALID_REQUEST / 异常"

    Connected --> NeedsLogin_Expired : "keepalive 返 AUTH_INTERACTIVE_REQUIRED 或 API 抛 SESSION_EXPIRED -> markSessionExpired"
    Connected --> Unavail_Mismatch : "静默刷新返 AUTH_ACCOUNT_MISMATCH -> markAccountMismatch"

    Authorizing --> NeedsLogin_Initial : "IAM 登出或切换主体（iam.watch） (reset + abortAll 关窗)"
    Connected --> NeedsLogin_Initial : "IAM 登出或切换主体（iam.watch） (reset + 停 keepalive + 清内存态)"
    Unavail_Mismatch --> NeedsLogin_Initial : "IAM 登出或切换主体（iam.watch）"
```

#### 8.2.2 Client–Host 协同闭环（UI 驱动层）

```mermaid
flowchart LR
    U["用户点击 CTA (ConnectCard / Settings / Banner)"] -->|"POST /auth/start"| R["routes.mjs 返回 202 authorizing"]
    R -->|"Promise.finally + mountedRef 复位 submitting"| U
    R --> P["useAuthorizingPolling (App 与 Settings 共享, 1s/300s/切回即查)"]
    P -->|"GET /bootstrap"| H["Host authController 返回最新 state / reason"]
    S["Settings 首屏未初始化"] -->|"GET /bootstrap"| H
    H -->|"connected"| M["进入邮箱工作台 (空库自动触发 POST /sync)"]
    H -->|"needs-login / unavailable"| C["展示对应语义文案与重试 CTA"]
    M -->|"401 SESSION_EXPIRED"| E["routes.mjs 调 markSessionExpired(), Client 展示过期横幅"]
    E -->|"点击重新验证"| U
```

#### 8.2.3 状态语义与闭环不变量

| 状态 | 触发条件 | 用户可见状态 | 下一步 |
| --- | --- | --- | --- |
| `needs-login` | 无有效会话，或一次尝试被取消、超时、网络失败、校验/凭据保存失败 | 连接引导或非模态提示；`reason` 为 `initial`/`session-expired`/`cancelled`/`timeout`/`network`/`transport-unavailable` | 点击唯一主操作 → `POST /auth/start` 进入 `authorizing` |
| `authorizing` | `POST /auth/start` 已触发桌面壳开窗（按 `accountHash` 单飞） | 「已打开登录窗口，请完成企业邮箱验证」；只保留「取消」/重试线索，不重复开窗 | 成功 → `connected`；取消/超时/网络/校验保存失败 → `needs-login` 对应 `reason` |
| `connected` | Host 探活通过、`canonicalEmail` 归属反核通过并已加密落盘 | 直接显示邮箱主界面；无连接遮罩 | 会话过期或业务 API 抛 `SESSION_EXPIRED` → `needs-login(session-expired)` |
| `unavailable` | 配置缺失、IAM 邮箱未映射、归属不一致或桥不可用 | 页面内说明原因与下一步；`reason` 为 `email-unmapped`/`config-missing`/`transport-unavailable`/`account-mismatch`；仅 `account-mismatch` 提供显式重新登录，其余不显示无法成功的登录按钮 | 条件修复后重新 `GET /bootstrap` 回到 `needs-login` 或 `connected`；`account-mismatch` 可点击「重新登录企业邮箱」重试 |

- **单飞、取消与重启收口**：`POST /auth/start` 从 `needs-login`、`unavailable(account-mismatch)` 或显式 `connected + revalidate:true` 发起；重复点击或已有 `authorizing` 时复用同一 attempt，不叠第二个窗口。进入 `authorizing` 时暂停 `keepalive`，`markSessionExpired()` 在 `authorizing` 期间忽略陈旧请求过期通知。`POST /auth/cancel` 通过按账号递增的 `abortEpoch` 阻断桌面壳关窗后的在途 `verifyMailboxOwner` / `sessionStore.write` 落盘，但不递增全局 `sessionEpoch`，因此 `revalidating=true` 取消后完整保留原 `connected` 会话与 `lastVerifiedAt` 并恢复 `keepalive`；非重验取消回到 `needs-login(cancelled)`。`authorizing` 是进程内状态，桌面壳或 Host 重启后由 `GET /bootstrap` 回到 `needs-login`。
- **会话过期同步**：任一受保护 `/mail/v1` 路由捕获 `SESSION_EXPIRED` 时，Host 同步调用 `authController.markSessionExpired()` 切回 `needs-login(session-expired)`，避免 Host 停留在 `connected` 阻塞后续无 `revalidate` 的重登。
- **双入口同源初始化与轮询**：`App` 与 `Settings` 复用共享 `useAuthorizingPolling`（`src/ui/use-authorizing-polling.ts`，仅在 `authorizing` 期间每 `1s` 轮询，上限 `300s`，文档隐藏暂停、切回即补拉）；`Settings` 在 `initialized === false` 挂载时主动调用 `refreshBootstrap()`。
- **提交态必复位**：`ConnectCard` 监听 `onStartAuth()` Promise 结束（含 `mountedRef` 保护），即使请求失败或 `auth` 状态未发生变更，也复位 `submitting` 并恢复按钮可点击态。
- **凭据延迟注入恢复**：`ensureRestored` 遇 `ctx.credentials` 尚未就绪（`unavailable`）时允许后续重试，并在 `ctx.inject(['credentials'])` 回调内触发 `retryRestore()`。
- **诊断边界**：原始 HTTP/IPC 错误码只用于 Host 与桌面壳脱敏诊断日志，不直接展示给用户。

### 8.3 用户旅程

1. **首次进入（无会话）**：从侧栏进入「小原邮件」后，`GET /bootstrap` 返回前只显示两行骨架与「正在检查邮箱连接…」；返回 `auth.state=needs-login`、`reason=initial` 时，在同一主面板渲染连接页：标题「连接企业邮箱」，展示 `auth.email`，说明「邮箱账号由当前企业身份自动确定」与「登录只在企业邮箱官方页面进行，小原 Work 不保存邮箱密码」，唯一主按钮为「登录企业邮箱」。不显示空邮件列表、不弹 `MAIL_NOT_BOUND` 错误 toast，也不自动打开登录窗。
2. **发起连接**：点击主按钮后立即禁用并进入等待态，调用 `POST /auth/start` 进入 `authorizing`。页面提示「已打开登录窗口」，用简短步骤说明输入密码、完成首登 2FA、返回后自动进入邮箱，并只保留「取消」操作。桌面壳沿用 `auth-frame.mjs` 的隔离登录窗、可信 Origin 顶栏和取消按钮，用户名已锁定为 `auth.email`；同一 `accountHash` 重复点击复用单飞 attempt，不叠窗。用户点击窗口取消或「取消」后回到连接页，弱提示「已取消登录」并把焦点还给主按钮，不使用红色错误态。
3. **连接成功**：桌面壳判定登录完成后自动关闭并交回 Host；Host 完成归属反核、验活与加密落盘后置 `connected`。Client 在 `authorizing` 期间每 `1s` 拉取 `GET /bootstrap`（最多覆盖 300s 窗口，页面隐藏时暂停，回来可见时立即补拉一次）；看到 `connected` 后直接加载文件夹与收件箱，不要求手动刷新。以 `role="status"` 播报「企业邮箱已连接」并把焦点移到主面板标题。可访问的文件夹/选中邮件只有内存中的非敏感 ID 会被保留用于恢复，否则回落到收件箱。
4. **再次进入（已连接）**：`GET /bootstrap` 返回前只显示「正在恢复邮箱连接…」骨架，不闪登录页；返回 `connected` 后直接呈现上次文件夹或收件箱。不会自动打开登录窗，也不重复展示首次连接页。
5. **会话过期、离线与本机只读降级（`localReadOnly`）**：任一邮件请求返回 `SESSION_EXPIRED`，或保活遇到 `api-rejected` 而隐藏窗返回 `AUTH_INTERACTIVE_REQUIRED`，Host 置 `needs-login(session-expired)` 并清空内存会话句柄、暂停发送调度与后台预取/附件队列。当且仅当 **同时满足** ① 实时 `ctx.iam` 校验通过、② 本机 SQLite 已存在匹配当前主体的活跃 `account_binding`（`active = 1` 且 `employee_scope`、`mailbox_email` 均一致）、③ `mismatchBlocked` 为假且 `auth.state !== 'connected'`、不属于 `account-mismatch` / `config-missing` / `email-unmapped` 阻断态时，`GET /availability` 即使在远端探测不可达（非 `config-missing`）时也返回 `visible = true, reachable = false` 以允许挂载只读入口，`GET /bootstrap` 置 `bound = false`、`localReadOnly = true`，并仅放行与只读 UI 1:1 对应的最小本地只读端点（`GET /folders`、`/messages`、`/messages/:id`、`/messages/:id/thread`、`/search`、`/messages/:id/attachments`、`/messages/:id/briefing-insight`、`/messages/:id/entities`，以及 `ready` 附件的 `GET .../download`、`GET .../preview`、`POST .../open`、`POST .../reveal`、`POST .../save-as`、`POST .../archive`）。其余全部端点（含 `POST /sync`、`read-state`、`batch`、草稿/发信、`/send-jobs*`、`POST /quick-summary`、撤回、`prepare`、`cache/clear`、台账与设置读写等）一律返回 `409 MAIL_NOT_BOUND`（附 `details.authState`）；`account-mismatch` 置 `mismatchBlocked` 阻断态直至邮箱归属重新核验通过或 `reset()`，期间发起重登或取消均不得放行 `localReadOnly`。路由层向子路由与原生文件动作注入剔除全部远端方法的 `createLocalOnlyTransport`，`attachmentStore`、`bodyPrefetcher` 与 `sendCoordinator` 独立执行 `auth.state === 'connected'` 门禁且遇 `SESSION_EXPIRED` / `AUTH_ACCOUNT_MISMATCH` 立即中止并回传状态机。`localOnly` 或远端不可达时 `GET /messages/:id` 跳过远端水合与附件注册，未缓存正文返回 `bodyHydrated = false`、`bodyUnavailableReason = 'offline_uncached'` 与摘要 `snippet`；未缓存附件拒绝写库与下载并返回 `503 TRANSPORT_UNAVAILABLE`（`details.reason = 'offline-attachment-not-cached'`）。  - **冷启动水合与跨平台稳定性**：Host 首启/冷调工具经 `resolveIdentityProfile()` 异步水合 IAM 身份（无缓存时不再误判 `IAM_DENIED`）；Client `EventSource('/api/forge-iam/events')` 监听 `online`/`visibilitychange` 与 60s 活性探测重连；桌面壳 `coremail-login.mjs` 复用 `TOOLBAR_HEIGHT` 并为 `clearPartition`/`authenticate` 加同 `accountHash` 互斥锁；桌面壳经 `HELUO_DOCUMENTS_DIR` 注入系统「文档」目录（Linux/麒麟保留 `XAUTHORITY`/`XDG_RUNTIME_DIR`/`XDG_CURRENT_DESKTOP`/`DESKTOP_SESSION`，Windows `explorer.exe` 兼容退出码 `1`）。对话侧 **2 个只读 AI 工具**（`forge_mail_query`、`forge_mail_read_context`）维持 `auth.state === 'connected'` 硬门禁。Client 以 `resolveMailAccess()` 作为唯一准入真源，在同账号退化为 `localReadOnly` 时保留已缓存工作台视图、允许本地筛选/检索/跨面板定位、在顶部显示非模态横幅（离线态提供「重新检测连接」，过期态提供「重新验证」），禁用全部写/同步/回复/外部图片/发送作业处置操作，在写信途中过期时保留 `sessionStorage` 草稿备份并允许本地收起与关闭确认框，重验成功后自动补拉当前打开的未缓存邮件全文；`IAM_DENIED`、IAM 主体切换、`account-mismatch` 或首次未绑定账号（`reason = 'initial'`）严禁在客户端伪造 `localReadOnly`，立即清空全部正文、列表、草稿内存视图、弹窗、设置缓存、`linkedContext`、`rightPaneTarget`、`pendingNavigation` 与检索记录并回退连接引导页。
6. **失败与不可用**：按 §8.4 呈现对应文案，并保留回到连接页的路径。`cancelled`、`timeout`、`network` 与 `needs-login/transport-unavailable` 可点击「重试」重新发起登录（`POST /auth/start`）；`account-mismatch` 提供「重新登录企业邮箱」显式重试入口，`email-unmapped`、`config-missing` 不提供会反复失败的登录按钮，只提示联系管理员或稍后重试；`unavailable/transport-unavailable` 的「重试状态」只重取状态（`GET /bootstrap`），不发起登录。`IAM_DENIED` 由 DSH 全局身份登录处理：邮件面板清空正文并显示「请先登录企业账号」，不显示企业邮箱登录按钮；重新完成 IAM 登录后重新读取 `bootstrap`。
7. **设置页与可发现性**：`settings.section` 的「邮箱连接」卡片与主面板共享同一状态，展示 `auth.email`、当前状态与 `lastVerifiedAt` 的本地时间；可操作状态只给与主面板相同的一个主按钮，`connected` 时仅提供显式「重新验证」（`POST /auth/start {revalidate:true}`）入口，不提供切换账号或配置密码/域名。连接成功后不新增全局导航入口；仅当宿主支持 `sidebar.panellist.trailing` 时，在需重新验证时显示非交互的「需验证」提示，其余沿用未读计数规则（未知不显示 0）。

### 8.4 文案与动作映射

| 来源 | `auth.state` / `reason` 或错误 | 用户文案 | 主操作 |
| --- | --- | --- | --- |
| 首次使用 | `needs-login` / `initial` | 「连接企业邮箱，开始查看企业邮件。」（上方展示 `auth.email`） | 登录企业邮箱 |
| 会话过期 | `needs-login` / `session-expired` | 「邮箱连接已过期，重新验证后继续。」 | 重新验证 |
| 取消登录 | `needs-login` / `cancelled` | 「已取消登录，可随时重新连接。」 | 登录企业邮箱 |
| 登录超时 | `needs-login` / `timeout` | 「登录窗口已超时，请重新尝试。」 | 重新登录 |
| 网络失败 | `needs-login` / `network` | 「暂时无法连接企业邮箱，请检查办公网络或 VPN 后重试。」 | 重试 |
| 校验或会话保存失败 | `needs-login` / `transport-unavailable` | 「邮箱连接校验或本地会话保存失败，请重试；如持续失败请重启应用。」 | 重试 |
| 配置未就绪 | `unavailable` / `config-missing` | 「企业邮箱连接尚未配置完成，请联系管理员。」 | 无 |
| 邮箱未映射 | `unavailable` / `email-unmapped` | 「当前企业账号尚未关联企业邮箱，请联系管理员。」 | 无 |
| 归属不一致 | `unavailable` / `account-mismatch` | 「当前账号与邮箱归属不一致，请重新登录企业邮箱；如仍无法连接，请联系管理员核对。」 | 重新登录企业邮箱 |
| 传输不可用 | `unavailable` / `transport-unavailable` | 「邮箱连接服务暂不可用，请稍后重试。」 | 重试状态 |
| IAM 失效 | `IAM_DENIED`（全局 IAM 处理） | 「请先登录企业账号。」 | DSH 登录入口 |

用户可见状态不出现错误码、原始错误文本或内部路径。所有状态变化使用 `role="status"`/`aria-live="polite"` 温和播报；不抢焦点，只有用户主动点击或流程成功收口后才将焦点移至主面板标题或原触发按钮。
