# 子方案 3：企业 IAM 强门禁与壳内原生 Coremail 认证续期闭环（零 Playwright）

## 文档信息

| 项 | 内容 |
| --- | --- |
| 文档编号 | CORP-DSH-DESIGN-032C |
| 文档名称 | 子方案 3：企业 IAM 强门禁与壳内原生 Coremail 认证续期闭环（零 Playwright） |
| 版本 | V1.1.0 |
| 文档状态 | 已废止 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-30 |
| 门禁 | 已废止归档（双态外挂与 iframe 融合路线已于 PR #1201 撤销）；现行唯一架构真源见 [小原邮件原生集成主设计](../xiaoyuan-mail-native-integration.md)（CORP-DSH-DESIGN-040）与 [整合吸收统筹规划](../../plans/2026-12-27-dsh-mail-absorption-master-plan.md)（CORP-DSH-PLAN-051） |

> [!NOTE]
> **已废止归档**：双态外挂与 iframe 融合方案已于 PR `#1201` 撤销，本文仅保留历史参考与原始编号，不构成现行实施依据。现行小原邮件唯一架构真源为[小原邮件（Zy-Mail）DSH 原生集成与重构规划方案](../xiaoyuan-mail-native-integration.md)（`CORP-DSH-DESIGN-040`）及[整合吸收统筹规划](../../plans/2026-12-27-dsh-mail-absorption-master-plan.md)（`CORP-DSH-PLAN-051`）。

> 所属主设计：[Coremail「一壳两用」与双形态端到端闭环架构总方案](../coremail-dual-mode-architecture.md)（CORP-DSH-DESIGN-032 V1.0.0） · 对应阶段：Phase 0 / Phase 1 · 核心改造范围：`packages/iam-core/`、`services/forge-desktop/src/iam-login.mjs`、`services/forge-desktop/src/coremail-login.mjs`、`services/forge-desktop/src/auth-broker.mjs`、上游 Coremail 套件 `src/auth/`（`browser-session.js`、`login.js`、`api-session.js`、`login-state.js`、`session-verification.js`）及 `src/managed/local-session.js`。

---

## 1. 闭环 2：企业 IAM 强门禁、续期、撤销与多账号隔离回路

Coremail XT5 无企业 IAM 单点登录，但企业侧要求**必须先通过企业 IAM 身份门禁才允许解锁本机邮件工作台与同步**，且任何情况下不允许本地态绕过（Fail-Closed）。

### 1.1 零 DSH 企业 IAM 适配架构（`@heluo/iam-core` 与 `IamAuthAdapter`）

既有 `services/forge-desktop/src/iam-login.mjs` 依赖 DSH Host HTTP 接口（`/api/forge-iam/sign-in`、`/cancel`），而 `packages/forge-core-iam` 是 DSH 插件。为在公网独立包中严格保持零 DSH / 零 Cordis，采用以下适配架构：
1. **共享内核抽离与 `TokenStore` 解耦（`@heluo/iam-core`）**：Phase 0 从 `packages/forge-core-iam` 抽离零 DSH 的纯 Node/Electron 包 `@heluo/iam-core`。`packages/iam-core/package.json` 必须**零 `engines.dsh` 且零 `@heluo/forge-core-credentials-keychain` 直接依赖**，仅封装 OIDC Discovery、Authorization Code + PKCE S256、临时 Loopback 回调监听、令牌刷新/撤销探针与可插拔 `TokenStore` 接口。
2. **双态适配器（`IamAuthAdapter`）**：`iam-login.mjs` 保留同一隔离模态窗 UI 与安全策略，通过注入 `IamAuthAdapter` 解耦认证后端：
   - 小原 Work 融合态使用 `DshHttpIamAdapter`（复用 DSH Host `/api/forge-iam/*`，`packages/forge-core-iam` 继续绑定 `@heluo/forge-core-credentials-keychain`）；
   - 公网独立 APP 态使用 `EmbeddedIamAdapter`（直调 `@heluo/iam-core`，通过 Electron `safeStorage` 实现 `TokenStore`，完全脱离 DSH 与 native keychain 依赖）。
3. **跨平台密钥存储与 Linux 无 `libsecret` 降级**：独立态优先使用 `electron.safeStorage` 加密落盘（`0600`，底层自动对接 macOS Keychain / Windows DPAPI / Linux Secret Service）；在精简 Linux 桌面缺失 `libsecret` / `kwallet` 导致 `safeStorage.isEncryptionAvailable() === false` 时，IAM 令牌与 Coremail 会话均降级为**仅内存会话模式**（退出即清、下次重启需重登）并在界面显式提示，**严禁静默明文落盘任何刷新令牌或活体 `sid`**。

```mermaid
flowchart TD
    A["进入企业 IAM 门禁检查"] --> B{"本地加密密钥环存在有效 IAM 令牌?"}
    B -- "是" --> C["后台静默校验/续期令牌"]
    C -- "有效" --> OK["IAM 门禁放行 → 按 <tenantEnv>-<accountHash> 绑定业务子目录与认证分区"]
    C -- "网络不可达(公网断网/VPN未连)" --> P["调用 iam-probe.mjs 精准分诊<br/>(DNS / TCP / TLS / 代理 / VPN)"]
    C -- "令牌已撤销或过期需重登" --> L["进入 IAM 登录引导页"]
    B -- "否(首次启动或已登出)" --> P0["先探测公网/内网 IAM 入口可达性"]
    P0 -- "不可达" --> P
    P0 -- "可达" --> L
    P --> P1["展示可读故障分类与修复建议<br/>提供: 重新检测 / 代理诊断 / 导出日志<br/>(绝不放行历史邮件或本地绕过)"]
    P1 -- "用户点击重新检测" --> P0
    L --> M["打开 iam-login.mjs 隔离模态窗<br/>(经 IamAuthAdapter 执行 OIDC + PKCE S256)"]
    M -- "用户中途关闭窗口" --> M1["回收临时 Loopback 监听端口<br/>返回登录页显示已取消 + 继续登录按钮"]
    M1 -- "点击继续登录" --> M
    M -- "认证成功并换取令牌" --> S{"核对当前登录员工身份<br/>与上次活跃 <tenantEnv>-<accountHash>"}
    S -- "首次登录或同一租户与员工" --> S1["令牌加密写入系统密钥环"] --> OK
    S -- "切换了不同员工账号或租户" --> S2["弹出账号/环境切换隔离确认<br/>优雅停服旧后端（WAL checkpoint，30s 上限）<br/>按新 accounts/<tenantEnv>-<accountHash>/ 重拉后端<br/>并切换至独立分区 persist:coremail-auth-<accountHash>（保留历史目录免重同步）"]
    S2 -- "确认切换" --> S1
    S2 -- "取消" --> L
```

### 1.2 运行期撤权 / 登出与多账号切换隔离机制
- **小原 Work 融合态**：底座 IAM 失效或登出 → 租约 `lifetime.signal` 立即中止 → `dsh-host.js` 所有在途及后续 `/api/dsh-mail/app/*` HTTP 与 SSE 请求立返 `403 MANAGED_GRANT_REQUIRED` → `coremail-host` 销毁 iframe → `ctx.layout.selectPanel(null)` 切回对话并注销一级菜单；同时中止任何在途的 `coremail-login.mjs` 认证任务。
- **公网独立 APP 态**：后台周期或休眠唤醒检出 IAM 撤销/登出 → 立即清除内存会话、中止在途 `coremail-login.mjs` 任务、停止 Coremail 后端同步与 SSE → 主窗口切回受控 IAM 锁定页 → 重新登录同一员工账号后无损恢复。
- **多账号与跨租户零污染隔离**：`accountHash = sha256(tenantEnv + ':' + canonicalAccountEmail).slice(0, 16)`（`tenantEnv ∈ {dev, prod}`，`canonicalAccountEmail` 强制取双 IAM 适配器均保证下发的规范化小写主邮箱，缺失则 Fail-Closed 拒绝解锁）。切换账号或租户时锁定为**优雅停服旧后端（`SIGTERM` → `PRAGMA wal_checkpoint(TRUNCATE)` → 退出，`30s` 硬上限）后以新目录重拉后端**，彻底消除进程内残留状态或未关 SQLite 句柄；旧账号的 `db/`、`attachments/` 与 `api-session.<shellId>.json` 原位保留在 `accounts/<oldTenantEnv>-<oldHash>/` 中，绝不串号且切回免全量重同步。

---

## 2. 闭环 3：Coremail 原生隔离窗首登、2FA 与后台静默续期回路（零 Playwright）

### 2.1 替代原理与单写所有权收口

经静态读码核验，Coremail 后端的 `api-session.js` 全量收发信、搜索与附件操作均为纯 `fetch()`，**没有任何 Playwright 依赖**。在桌面壳内置 Electron 44.7.0 Chromium 的前提下，完全复用 `iam-login.mjs` 安全隔离窗框架实现 `coremail-login.mjs`，并锁定**Coremail 后端为 `api-session.<shellId>.json` 唯一权威加密落盘方**（全部经 `persistAndVerifySession()` + `selectBrowserAuth()` 实网验活后原子写入，消除双写竞态与双壳密钥不互通问题）：

- **路径 A（后台静默续期）**：Coremail 后端 API 返回明确会话失效 → 后端经本机 `AuthBroker` 请求 `mode: 'silent'` → 主进程用隐藏 `coremail-login.mjs` 提取 `{ sid, cookieString, auth, finalUrl }` 并直接返回响应 → **后端自行调用 `persistAndVerifySession()` + `selectBrowserAuth()` 加密落盘**。
- **路径 B（交互首登 / 修复登录 `requestRepairLogin`）**：融合态 iframe 发送 `postMessage({ protocol: 'heluo-dsh-mail/v1', type: 'requestRepairLogin' })` 由宿主 preload 转 Electron IPC（独立态由渲染层直接调 preload IPC）→ 主进程打开可见 `coremail-login.mjs` → 用户完成登录/2FA 后，主进程将提取的凭证经鉴权本机接口 `POST /api/auth/session-import` 提交给后端 → **后端调用 `persistAndVerifySession()` + `selectBrowserAuth()` 验活并原子加密落盘**。

```mermaid
flowchart TD
    T1["路径 B: 首次连接 / 渲染层 IPC 触发 requestRepairLogin<br/>(interactive = true)"] --> Q["Electron 主进程单点认证队列<br/>(Single-Flight 串行化, 零 SingletonLock 冲突)"]
    T2["路径 A: Coremail 后端 API 会话失效<br/>(调用 AuthBroker, mode = silent)"] --> Q
    Q --> P["挂载持久化隔离分区<br/>persist:coremail-auth-&lt;accountHash&gt;"]
    P --> M{"模式分支"}
    M -- "交互式首登/修复<br/>(show: true)" --> V["打开归属主窗口的隔离认证子窗<br/>(带可信 Coremail 域名锁顶栏 + 取消按钮)<br/>预填 IAM identity_hint, 密码与 2FA 仅在页面内输入"]
    M -- "后台静默续期<br/>(show: false, backgroundThrottling: false, 30s 超时)" --> H["创建隐藏隔离窗导航至 Coremail<br/>主进程 CDP 拦截 JS 弹窗并拦截证书弹窗 → 立返 AUTH_INTERACTIVE_REQUIRED"]
    H -- "DOM 与 URL 判定已进入邮箱首页" --> E1["主进程提取 sid + cookies + 动态枚举 Coremail.auth.*<br/>直接返回给后端 AuthBroker 调用方"]
    E1 --> S1["后端执行 persistAndVerifySession() + selectBrowserAuth()<br/>实网验活并 AES-256-GCM 写入 api-session.&lt;shellId&gt;.json"]
    H -- "检测到登录框 / 2FA 短信页 / 原生弹窗" --> H2["立即销毁隐藏窗并返回 AUTH_INTERACTIVE_REQUIRED<br/>主工作台展示「需要短信重新验证」一键按钮"]
    H2 -- "用户点击立即验证" --> V
    H -- "远端网络超时/不可达" --> H3["销毁隐藏窗并返回 AUTH_NETWORK_UNREACHABLE<br/>后端退避重试, 不触发登录风暴"]
    V -- "DOM 与 URL 判定已进入邮箱首页" --> E2["主进程提取 sid + cookies + 动态枚举 Coremail.auth.*<br/>经鉴权提交 POST /api/auth/session-import"]
    E2 --> S1
    V -- "用户中途关闭或按 Esc 取消" --> C1["安全销毁子窗, 释放队列锁<br/>停留引导页/横幅提示「认证已取消」+ 一键重试"]
    S1 -- "验活成功" --> OK["关闭隔离窗(若有) → 切入工作台 / 恢复后台同步与发信审批"]
    S1 -- "Origin 校验或 API 验活失败" --> E3["拒绝落盘, 展示明确错误码与重试入口"]
```

### 2.2 `coremail-login.mjs` 安全护栏与确定性状态机

| 安全与可靠性维度 | 具体实现约束 |
| --- | --- |
| **渲染隔离与防节流** | `BrowserWindow` 承载受控顶栏（可信 Coremail 域名、HTTPS 锁与取消按钮），`WebContentsView` 承载官方页面，强制 `contextIsolation: true`、`sandbox: true`、`nodeIntegration: false`、`webSecurity: true`、`devTools: false`；**隐藏静默窗显式设置 `backgroundThrottling: false`**，防止后台定时器与导航跳转被 Chromium 节流导致假超时 |
| **持久化分区隔离** | 常规模式下使用 `electron.session.fromPartition('persist:coremail-auth-' + accountHash)`，按 `<tenantEnv>-<accountHash>` 隔离存储，既保留 30 天设备信任 Cookie 又防止多账号/多租户串扰；在 Linux 无 `libsecret` 纯内存降级模式（`sessionKey === null`）下，强制改用**非持久化内存分区** `electron.session.fromPartition('coremail-auth-mem-' + accountHash)`（无 `persist:` 前缀），杜绝认证 Cookie 落盘 |
| **导航、弹窗与证书拦截** | 复用 `webRequest.onBeforeRequest`、`will-frame-navigate`、`will-redirect`、`setWindowOpenHandler` 与 `will-download` 仅放行已配置签名的 Coremail 官方 Origin；隐藏窗通过 `webContents` 拦截 `select-client-certificate` / `login` 事件，并在 Electron 主进程挂载 `webContents.debugger`（先校验 `isAttached()` 防重入再 `attach('1.3')`，启用 CDP `Page.enable` + 监听 `Page.javascriptDialogOpening` 立即 `Page.handleJavaScriptDialog({ accept: false })`，并在窗口关闭/销毁时 `detach()`），**命中即刻销毁隐藏窗并返回 `AUTH_INTERACTIVE_REQUIRED`**，绝不弹出阻塞弹窗或挂死至 30s 超时 |
| **零明文密码经手** | 交互模式下仅在页面中预填企业邮箱账号提示，密码与短信验证码由用户在官方页面直接输入，主进程与后端均不读取、不记录、不存储邮箱密码 |
| **对齐 `src/auth/login-state.js` 确定性判定** | 绝不只靠 URL 含 `sid=` 判定成功（2FA 页也含 `sid=`）；监听 `did-navigate` / `did-navigate-in-page` 并辅以 250ms DOM 探针，仅当同时满足 **(1) URL 含有效 `sid=`、(2) `.sms-verify-wrap` 不可见、(3) `#mailList, .maillist-container, .main-content` 任一核心容器可见** 时判定登录完成 |
| **动态枚举 `Coremail.auth.*`** | 当交互登录时用户手输邮箱与 `accountHint` 不同或 `accountHint` 为空时，通过 `Object.keys(localStorage).filter(k => k.startsWith('Coremail.auth.'))` 动态枚举匹配（优先匹配 `accountHint`，否则取唯一非空项），确保准确提取 auth 载荷 |
| **隐藏窗硬超时收口** | `show: false` 隐藏窗固定 30 秒硬超时，任何超时、渲染进程崩溃或网络错误均立即 `destroy()` 并释放单点队列锁，绝不残留隐藏窗口 |

### 2.3 本机 `AuthBroker`、`session-import` 与加密密钥托管契约

1. **防本地窃取传输与令牌/密钥注入**：
   - `AuthBroker` 优先监听私有 **Unix Domain Socket**（macOS/Linux：`<stateDir>/run/auth-broker.sock`，文件权限 `0600`）或 **Windows Named Pipe**（`coremail-auth-<uuid>`，仅当前用户 SID 可访问）；仅在特殊降级场景回退至 `127.0.0.1` 回环 HTTP，并强制校验 `Host` 头为 `127.0.0.1:<port>`（阻断 DNS Rebinding）。
   - 256-bit 随机 `brokerToken`、`sessionImportToken`、`localApiToken`（独立态）与 32 字节 Base64 `sessionKey` **严禁通过环境变量传递**，统一在拉起子进程后经 `child.stdin` 一次性 JSON 握手注入并立即关闭 `stdin`。
2. **端点一：`POST /internal/coremail-auth`（后端 → 桌面壳 `AuthBroker`）**
   - 请求头：`x-coremail-auth-broker-token: <256-bit token>`（全传输通道 UDS / Named Pipe / 回环均使用 `crypto.timingSafeEqual` 常量时间校验），`Content-Type: application/json`
   - 请求体：`{ "mode": "silent" | "interactive", "accountHint"?: string, "reason"?: string, "requestId": string }`
   - 响应（`200 OK`）：`{ "ok": true, "sid": string, "cookieString": string, "auth": Record<string, unknown> | null, "finalUrl": string, "extractedAccount"?: string }`
   - 错误响应：`401 AUTH_BROKER_UNAUTHORIZED`、`409 AUTH_INTERACTIVE_REQUIRED`（需用户密码或 2FA）、`499 AUTH_CANCELLED`、`504 AUTH_TIMEOUT`、`503 AUTH_NETWORK_UNREACHABLE`。
3. **端点二：`POST /api/auth/session-import`（注册于上游 `src/managed/local-session.js`，仅限桌面壳主进程调用）**
   - 路由隔离：`src/managed/dsh-host.js` 显式拒绝代理 `/api/auth/session-import`（直返 `403 FORBIDDEN`），防止渲染层或外部页面会话固定攻击；独立态下该路由由 `Host` + `x-coremail-session-import-token` 鉴权（豁免 `x-coremail-local-token`）；
   - 请求头：`x-coremail-session-import-token: <256-bit token>`，`Host: 127.0.0.1:<port>`
   - 请求体：`{ "sid": string, "cookieString": string, "auth": Record<string, unknown> | null, "finalUrl": string, "verifiedAccount"?: string }`
   - 后端处理：校验 `finalUrl` 属于已配置 Coremail 官方 Origin（复用 `coremailBrowserCookieUrl`）→ 调用 `persistAndVerifySession()` + `selectBrowserAuth()` 实网探活，并**强制核对实测 Coremail 规范化邮箱 === `RuntimeStdinHandshake.canonicalAccountEmail`**（不匹配立返 `403 AUTH_ACCOUNT_MISMATCH`，由主进程清理该认证分区并回退 Path B 交互重登，杜绝跨账号串号污染）→ 原子加密写入 `accounts/<tenantEnv>-<accountHash>/api-session.<shellId>.json`。
   - 响应：`200 { "ok": true, "account": string, "expiresHint"?: string }`；错误：`400 INVALID_PAYLOAD`、`401 UNAUTHORIZED`、`403 ORIGIN_MISMATCH`、`403 AUTH_ACCOUNT_MISMATCH`、`502 VERIFICATION_FAILED`。
4. **`api-session.<shellId>.json` 密钥托管与加密信封**：
   - 按壳隔离命名为 `api-session.<shellId>.json`（权限 `0600`，Windows 仅当前用户 ACL），避免双壳之间因 macOS Keychain / `safeStorage` 应用级隔离导致无法互解；
   - Electron 主进程首次启动生成随机 32 字节 DEK 并用 `electron.safeStorage.encryptString()` 封装存于第二层目录，拉起后端时解封经 `child.stdin` 传入 `sessionKey`；后端以 `AES-256-GCM` 写入信封 `{ "version": 1, "alg": "aes-256-gcm", "iv": "<base64>", "tag": "<base64>", "ciphertext": "<base64>" }`；
   - 当 `sessionKey === null`（Linux 无 `libsecret`）时，后端仅在内存中持有活体会话，绝不静默明文落盘；若磁盘上已存在历史加密的 `api-session.<shellId>.json`，则**忽略该不可解密密文且不删除原文件**，直接以纯内存态要求重新认证；跨壳切换后由新接管壳通过自身持久化分区执行一次隐藏窗静默续期即可恢复。
5. **主进程单点并发合并（Single-Flight）**：多个后台任务并发触发 `mode: 'silent'` 时复用同一在途 Promise；若已有 `mode: 'interactive'` 窗口打开，静默请求直接挂起等待交互结果或快速返回，彻底消除并发锁冲突。

### 2.4 兼容与存量迁移边界

| 场景 | 处置策略 |
| --- | --- |
| **存量扁平目录迁入 `accounts/<tenantEnv>-<accountHash>/`** | 升级首启前**必须校验旧根目录 `api-session.json` 中记录的规范化邮箱与当前 IAM `canonicalAccountEmail` 一致**，校验通过后优先在同文件系统内执行原子 `rename`（Windows 下遇杀软/索引句柄占用导致 `EPERM`/`EBUSY` 时执行有限次指数退避重试；若重试仍失败或遇到跨卷 `EXDEV`，则自动回退至「磁盘余量预检 + 完整复制 + 写入 `.migrated` 幂等标记」），确保中断可重入；若邮箱不匹配或不可读，则原位保留旧目录绝不误迁，并为当前 IAM 账号新建空目录，杜绝多账号电脑串号泄露 |
| **存量旧 Playwright 老用户认证迁移** | 旧 `browser-data/` 与 Electron `persist:` 分区加密存储不互通；升级后首次会话过期时，工作台顶部横幅温和提示进行一次密码 + 短信验证并勾选「信任此设备」，完成后即稳定迁移至 Electron 持久化分区 |
| **纯 CLI / 无桌面环境兜底** | Coremail 后端在 `browser-session.js` / `login.js` 入口检测是否完成 `AuthBroker` 握手：桌面态全程零 Playwright 依赖；纯 CLI 无壳态仅在降级分支内**动态 `await import('playwright-core')`**，其会话持久化沿用 CLI OS 密钥环或用户显式确认的 `0600` 本地文件 |
| **双壳切换时的单端 `sid` 互踢** | 若企业 Coremail 服务端策略限制单端 `sid` 活跃，切换至另一桌面壳后若旧 `sid` 失效，新接管壳将通过自身独立的 `persist:coremail-auth-<accountHash>` 分区触发一次隐藏窗静默续期，在 30 天信任期内无感自动恢复 |
| **融合态与独立态交互统一** | 两种桌面形态的「首次连接引导页」与「会话过期修复登录（`requestRepairLogin`）」均经 Electron IPC 直连同一个 `coremail-login.mjs` 隔离窗，彻底废除「复制终端命令手动登录」的割裂流程 |
