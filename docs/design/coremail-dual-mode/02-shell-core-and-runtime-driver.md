# 子方案 2：一壳两用底座抽离、RuntimeDriver 契约与三层目录规范

## 文档信息

| 项 | 内容 |
| --- | --- |
| 文档编号 | CORP-DSH-DESIGN-032B |
| 文档名称 | 子方案 2：一壳两用底座抽离、RuntimeDriver 契约与三层目录规范 |
| 版本 | V1.0.0 |
| 文档状态 | 评审稿 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-14 |
| 门禁 | 仅保留融合态目录规范与冷启动契约；`@heluo/iam-core` 与 `RuntimeDriver` 已按 [CORP-DSH-PLAN-049](../../plans/2026-12-14-coremail-standalone-decoupling-change-plan.md)（V1.1.1）回收拆平 |

> **2026-12-14 范围收敛说明**：按 `CORP-DSH-PLAN-049` V1.1.1（决策 D-1a / D-1b），`packages/iam-core/`（`@heluo/iam-core`）已回收至自包含的 `packages/forge-core-iam/`，`services/forge-desktop/drivers/`（`RuntimeDriver`、`DshWorkspaceDriver`、`CoremailStandaloneDriver`）及 `public-profile.json` 已拆平移除；小原 Work 融合态沿用原生 `main.mjs` / `shell.mjs` 装配与 `AuthBroker` / `RuntimeStdinHandshake` 契约，不执行公网独立态打包。
>
> 所属主设计：[Coremail「一壳两用」与双形态端到端闭环架构总方案](../coremail-dual-mode-architecture.md)（CORP-DSH-DESIGN-032 V1.0.0） · 对应阶段：Phase 0 / Phase 2 · 核心改造范围：`packages/iam-core/`、`services/forge-desktop/src/`、`services/forge-desktop/drivers/`。

---

## 1. `desktop-shell-core` 公共底座与 `@heluo/iam-core` 抽离方案

现有 `services/forge-desktop/src/` 包含约 30 个模块化 `.mjs` 文件（~340 KB，其中控制器位于 `src/shell/` 子目录），而 `packages/forge-core-iam` 当前以 DSH 插件形式封装（`engines.dsh >= 0.2.2-rc.5`）。为在不引入任何 DSH 依赖的前提下实现公网独立 APP 的企业 IAM 强门禁，在 Phase 0 同步完成 `desktop-shell-core` 抽离与 `@heluo/iam-core` 零 DSH 共享包抽离，保持零循环依赖、单向依赖底座：

| 分层 | 目录与代表模块 | 职责边界 |
| --- | --- | --- |
| **公共壳底座（`desktop-shell-core`）** | `shell.mjs`、`runtime.mjs`、`window-chrome.mjs`、`shell/window-controller.mjs`、`navigation.mjs`、`iam-login.mjs`（注入 `IamAuthAdapter`）、`iam-probe.mjs`、`coremail-login.mjs`（新增）、`auth-broker.mjs`（新增）、`updater.mjs`、`shell/update-controller.mjs`、`shell/lifecycle-controller.mjs`、`orphan-reclaim.mjs`、`power-monitor.mjs`、`diagnostic.mjs`、`log.mjs` | 单实例锁、窗口外观与明暗主题、安全导航/下载/剪贴板守卫、IAM 隔离登录与探针、Coremail 原生隔离窗认证与 `AuthBroker`、子进程双阶段收口、四端签名更新与看门狗回退、电源休眠监听、脱敏诊断日志 |
| **零 DSH 企业 IAM 共享核（`@heluo/iam-core`）** | `packages/iam-core/`（Phase 0 从 `packages/forge-core-iam` 抽离，~600–800 行，无 Cordis/DSH 依赖、无 `engines.dsh`、无 `@heluo/forge-core-credentials-keychain` 硬依赖） | 封装 OIDC Discovery、Authorization Code + PKCE S256、临时 Loopback 回调服务、令牌刷新/撤销校验与可插拔 `TokenStore` 接口（`forge-core-iam` 绑定系统 keychain，`EmbeddedIamAdapter` 绑定 `safeStorage`/内存降级） |
| **融合态驱动（`DshWorkspaceDriver`）** | `drivers/dsh-workspace-driver.mjs` | 面向小原 Work（内网 `dev` / 办公网 `office`）：校验内置 DSH 运行时与 Node 24、走 DSH profile 首配与 `DshHttpIamAdapter`（复用 DSH Host `/api/forge-iam/*`）、拉起 DSH Host（默认端口 `30810`）、通过 `coremail-host` 同源代理加载 `/api/dsh-mail/app/?embed=dsh` |
| **独立态驱动（`CoremailStandaloneDriver`）** | `drivers/coremail-standalone-driver.mjs`（~400–600 行薄层） | 面向公网独立邮件 APP（零 DSH）：校验 Node 24/`node:sqlite` 与 Coremail 运行时、加载 `public-profile.json` 并经 `EmbeddedIamAdapter` 直调 `@heluo/iam-core`、管理 `30812..30819` 端口池与 `localApiToken` 回环鉴权、直起 Coremail 后端并加载 `http://127.0.0.1:<port>/?embed=desktop` |

### 1.1 双仓文件变更边界表（Phase 0–2 Create / Modify / Reuse）

| 仓库 | 路径 | 操作 | 阶段 | 核心变更说明 |
| --- | --- | --- | --- | --- |
| `HeLuoForge` | `packages/iam-core/` | `Create` | Phase 0 | 从 `packages/forge-core-iam` 抽离零 DSH、零 keychain 硬依赖的 OIDC+PKCE+`TokenStore` 核心库 |
| `HeLuoForge` | `packages/forge-core-iam/` | `Modify` | Phase 0 | 改为薄壳引用 `@heluo/iam-core` 并绑定 `@heluo/forge-core-credentials-keychain`，对外 DSH 行为零变更 |
| `HeLuoForge` | `services/forge-desktop/src/shell.mjs`、`src/iam-login.mjs` | `Modify` | Phase 0 | 将 DSH 强耦合参数下沉至 `DshWorkspaceDriver`；`iam-login.mjs` 引入 `IamAuthAdapter` |
| `HeLuoForge` | `services/forge-desktop/src/shell/lifecycle-controller.mjs`、`src/shell/update-controller.mjs` | `Modify` | Phase 0 / 2 | 接入闭环 1 启动顺序、Control Socket（`focus`/`release-coremail`）、`boot-watchdog.json` 2 次崩溃回退与 `blockedVersion` |
| `HeLuoForge` | `services/forge-desktop/src/shell/{context,environment,first-run-controller,workspace-controller}.mjs` | `Modify`（委托） | Phase 0 | `context`/`environment` 泛化为 `RuntimeDriver` 注入；`first-run-controller`/`workspace-controller` 的 DSH 专属逻辑委托 `DshWorkspaceDriver` |
| `HeLuoForge` | `services/forge-desktop/drivers/dsh-workspace-driver.mjs` | `Create` | Phase 0 | 封装既有小原 Work 驱动逻辑（保证既有单测 100% 通过） |
| `HeLuoForge` | `services/forge-desktop/src/shell/{messages,startup-timing,tray-controller}.mjs` | `Reuse` | Phase 0 | 原样复用公共壳消息、启动打点与托盘控制（实施阶段核验无硬编码 DSH 文案或菜单动作） |
| `HeLuoForge` | `services/forge-desktop/src/coremail-login.mjs`、`src/auth-broker.mjs` | `Create` | Phase 1 | 实现原生持久化隔离认证窗（含主进程 CDP `Page.javascriptDialogOpening` 弹窗拦截）与本机鉴权 `AuthBroker` |
| `HeLuoForge` | `scripts/lib/coremail-host/` | `Create` | Phase 1 | 小原 Work 内置融合单主控面板注册与四态管理 |
| `HeLuoForge` | `services/forge-desktop/src/navigation.mjs`、`src/shell/window-controller.mjs`、`src/power-monitor.mjs` | `Modify` | Phase 1 | 3 类流式下载白名单、主帧剪贴板校验、休眠唤醒探活与 SSE 恢复 |
| `HeLuoForge` | `services/forge-desktop/drivers/coremail-standalone-driver.mjs`、`electron-builder.coremail.yml` | `Create` | Phase 2 | 公网独立驱动薄层（含 `localApiToken` `webRequest` 注入）与零 DSH / 零 Playwright 独立制包清单 |
| 上游 Coremail 套件 | `src/auth/browser-session.js`、`src/auth/login.js`、`src/auth/api-session.js` | `Modify` | Phase 1 | 接入 `AuthBroker` 协议、`api-session.<shellId>.json` AES-256-GCM 加密读写；`playwright-core` 仅在无壳 CLI 分支动态 `import()` |
| 上游 Coremail 套件 | `src/auth/login-state.js` | `Reuse` | Phase 1 | 作为 `coremail-login.mjs` 确定性登录态 DOM/URL 判定的唯一基准契约（保持零 Node 专属依赖，供构建期打包注入） |
| 上游 Coremail 套件 | `src/managed/dsh-host.js`、`src/managed/local-session.js`、`packages/dsh-mail/client.js` | `Modify` | Phase 1 | `dsh-host.js` 放宽方法白名单/体上限并拒绝 `/api/auth/session-import`（403）；`local-session.js` 注册 `POST /api/auth/session-import` 并强制独立态 `localApiToken`+`Host` 校验；`client.js` 单主控避让 |
| 上游 Coremail 套件 | `webui/vite.config.ts`、`webui/src/navigation.ts`、`webui/src/local-session.ts`、`webui/src/realtime.ts` | `Modify` | Phase 1 | `base: "./"`、Query/Hash 路由、保留 `?embed=` 参数、`heluo-dsh-mail/v1` 握手与 `requestRepairLogin` 触发 |

### 1.2 `shell.mjs` 现有 DSH 强耦合参数下沉映射

| 现有 `startShell()` 参数 | 目标归属 | 解耦后职责 |
| --- | --- | --- |
| `dshVersion` | `DshWorkspaceDriver` 内部元数据 | 仅在融合态预检与诊断页展示，独立态不再感知 |
| `embeddedCommand` | `RuntimeDriver.spawnRuntime()` | 融合态拉起内置 DSH Host；独立态直拉随包 Node 24 + Coremail 后端入口 |
| `pnpmStore` / `cliRepair` | `DshWorkspaceDriver.preflight()` / 首启修复钩子 | 融合态按需维护 pnpm/CLI 完整性；独立态零 pnpm 依赖，直接空实现 |
| `verifyWorkspace`（原返回 `{ foundation }`） | `RuntimeDriver.requiresFirstRun()` + `performFirstRun()` | 融合态校验 DSH workspace/foundation；独立态校验 `public-profile.json` 与公网 IAM 门禁 |

---

## 2. `RuntimeDriver` 与 `AuthBroker` 核心接口契约

```ts
export interface RuntimeDriver {
  readonly mode: 'workspace-fusion' | 'coremail-standalone';
  readonly appMeta: {
    appId: string;
    productName: string;
    upgradeGuid: string;
    userDataDirName: string;
  };

  /** 启动前完整性校验：签名清单、安装包必需目录、Node 24 与 node:sqlite 探针（不校验 Playwright 闭包） */
  preflight(): Promise<void>;

  /** 首启与企业门禁前置检查：融合态走 DSH profile 首配；独立态走 public-profile.json + EmbeddedIamAdapter */
  requiresFirstRun(): boolean;
  performFirstRun(ctx: ShellSharedContext): Promise<FirstRunOutcome>;

  /** 跨进程数据目录协调（仅在 IAM 门禁通过后调用）：检查 OS 排他锁与对端活锁状态 */
  reconcileConcurrency(signal: AbortSignal): Promise<ConcurrencyVerdict>;

  /** 启动本地运行时子进程并经 stdin 一次性 JSON 握手注入 AuthBroker、回环令牌与会话密钥，返回可信 Origin 与入口 URL */
  spawnRuntime(options: { foundation?: boolean; handshake: RuntimeStdinHandshake }): ProcessHandle;
  parseLaunchUrl(stdoutLines: string): { origin: string; entryUrl: string } | null;

  /** 运行期探活、休眠唤醒恢复、IAM 撤销熔断与更新前停服落盘 */
  probeHealth(timeoutMs?: number): Promise<HealthStatus>;
  onIamRevoked(reason: string): Promise<void>;
  onUpdatePrepare(): Promise<void>; // 中止在途认证 + 停服 + SQLite WAL checkpoint + 写入回退快照
}

/** 启动后经 child.stdin 一次性 JSON 注入后立即关闭 stdin（严禁走环境变量） */
export interface RuntimeStdinHandshake {
  readonly shellId: 'xiaoyuan-work' | 'coremail-standalone';
  readonly canonicalAccountEmail: string; // 已通过 IAM 门禁的规范化小写主邮箱，供后端 persistAndVerifySession() 强制身份绑定校验
  readonly authBroker: AuthBrokerEndpoint;
  readonly sessionImportToken: string;   // 256-bit，仅桌面壳主进程调用 POST /api/auth/session-import 使用
  readonly localApiToken?: string;       // 独立态必填：256-bit，主进程经 webRequest.onBeforeSendHeaders 注入 127.0.0.1:<port>/*
  readonly sessionKey: string | null;    // 32-byte Base64 DEK（主进程 safeStorage 解封），null 表示无密钥环仅内存模式
}

/** 桌面壳主进程启动的本机认证代理，优先使用私有 UDS (0600) / Windows Named Pipe */
export interface AuthBrokerEndpoint {
  readonly transport: 'uds' | 'named-pipe' | 'loopback-http';
  readonly socketPath?: string;    // macOS/Linux: <stateDir>/run/auth-broker.sock (0600); Windows: Named Pipe (coremail-auth-<uuid>)
  readonly brokerUrl?: string;     // 仅降级回环时使用：http://127.0.0.1:<ephemeralPort>/internal/coremail-auth（强校验 Host 头）
  readonly brokerToken: string;    // 本次启动生成的 256-bit 随机令牌
}
```

### 2.1 双产品元信息隔离约束

| 元信息字段 | 小原 Work 融合态 | 公网独立邮件 APP 态 | 隔离目的 |
| --- | --- | --- | --- |
| `appId` | 既有小原 Work AppId | 独立邮件专属 AppId | 避免 macOS/Windows/Linux 系统包覆盖与单实例锁冲突 |
| `heluoUpgradeGuid` | 既有升级 GUID | 独立升级 GUID | Windows 安装器升级与卸载互不干扰 |
| `userDataDirName` | 小原 Work 运行状态目录 | 独立邮件运行状态目录 | IAM 密钥环配置、Coremail 认证分区、端口与日志物理隔离 |
| 更新源与签名公钥 | 内网/办公网小原 Work 更新源 | 公网独立邮件更新源（`public-profile.json`） | 发布节奏与网络可达性解耦 |

### 2.2 `public-profile.json` 完整 Schema（独立态）

随独立包内置只读默认模板于第一层目录，用户/企业下发覆盖副本存放于第二层运行状态目录（启动前验签并校验字段合法性）：

| 字段路径 | 类型 | 必填 | 说明与校验约束 |
| --- | --- | --- | --- |
| `schema_version` | `integer` | 是 | 固定为 `1`，版本不识别时 Fail-Closed |
| `tenantEnv` | `"dev" \| "prod"` | 是 | 标识目标 IAM/Coremail 租户部署环境，参与 `<tenantEnv>-<accountHash>` 目录计算（办公网小原 Work 与公网独立 APP 访问同一生产环境时均取 `"prod"`） |
| `networkProfile` | `"public"` | 是 | 标识接入网络形态（独立包固定为 `"public"`），仅用于网络探测与路由策略，不参与业务库目录哈希 |
| `iam.issuer` | `string (https URL)` | 是 | 公网企业 OIDC Discovery 签发者（Issuer）地址（仅允许 HTTPS） |
| `iam.clientId` | `string` | 是 | 公网独立客户端 OIDC Client ID（PKCE S256 公共客户端） |
| `iam.scopes` | `string[]` | 是 | 默认 `["openid", "profile", "email", "offline_access"]` |
| `iam.loopbackPortRange` | `[number, number]` | 是 | OIDC 本机回环回调端口区间（如 `[38400, 38420]`） |
| `iam.probeTimeoutMs` | `number` | 否 | 网络可达性探针超时毫秒数，默认 `5000` |
| `coremail.webOrigin` | `string (https URL)` | 是 | 企业 Coremail 官方登录与 API 根 Origin |
| `coremail.allowedAuthOrigins` | `string[]` | 是 | `coremail-login.mjs` 隔离窗允许导航的白名单 Origin 列表 |
| `updater.feedUrl` | `string (https URL)` | 是 | 公网独立邮件更新源根地址 |
| `updater.verifyPublicKey` | `string (Base64)` | 是 | 独立包专用 Ed25519 验签公钥 |
| `updater.channel` | `string` | 否 | 发布通道（`stable` / `beta`），默认 `stable` |

---

## 3. 三类程序运行目录与数据目录规范（中文清晰界定）

为保证升级原子替换、失败无损回滚、干净卸载与同机双包共存，所有程序与数据目录严格划分为三层，职责互不越界（各平台物理路径统一采用 ASCII 目录名，规避 Windows 非 UTF-8 路径问题）：

| 目录层级 | 中文规范定义与各平台 ASCII 物理路径模板 | 存放内容 | 写入与生命周期规则 |
| --- | --- | --- | --- |
| **第一层：应用程序只读安装目录** | 随操作系统安装包部署的只读程序目录：<br>• macOS：`CoremailDesktop.app/Contents/Resources/`<br>• Windows：`<LOCALAPPDATA>/Programs/CoremailDesktop/resources/`<br>• Linux：`<APP_PREFIX>/coremail-desktop/resources/`（小原 Work 位于其独立安装目录） | • 通用 Electron 桌面壳主程序与 `desktop-shell-core`（内置唯一 Chromium 渲染与认证引擎）<br>• `product-manifest.json` 与只读默认 `public-profile.json`<br>• 随包 Node 24 LTS 可执行运行时目录<br>• 已签名的 Coremail 离线运行时目录（后端服务 + 唯一 `webui/dist`）<br>• *仅小原 Work 包额外包含*：嵌入式 DSH 运行时目录（**公网独立包严禁包含**）<br>• **双桌面包均严禁打包 Playwright Chromium 二进制闭包** | 运行期严格只读；自动升级时整包原子替换，卸载时完整删除 |
| **第二层：独立桌面壳运行状态与日志目录** | 按操作系统标准应用数据目录存放，**小原 Work 与公网独立邮件各自独立命名、完全隔离**：<br>• macOS：`<USER_DATA_DIR>/CoremailDesktop/`（标准 `app.getPath('userData')`）<br>• Windows：`<APPDATA>/CoremailDesktop/`<br>• Linux：`<XDG_CONFIG_HOME>/coremail-desktop/`（小原 Work 使用独立目录名） | • 企业 IAM 令牌加密库（由 `@heluo/iam-core` `TokenStore` + `safeStorage`/系统密钥环管理）<br>• **Coremail 持久化认证分区**（`Partitions/coremail-auth-<accountHash>`，按租户环境与员工账号隔离）<br>• 公网接入配置文件（`public-profile.json`）、看门狗状态（`boot-watchdog.json`）与本机控制套接字（`run/`，权限 `0600`）<br>• 孤儿进程 PID 租约文件（`runtime-pid.json`）与持久化端口记录<br>• 窗口尺寸与主题偏好、更新暂存与回退快照、脱敏诊断日志 | 仅对应桌面壳主进程读写；升级保留，账号切换按隔离策略独立切换，卸载时由对应卸载程序清理 |
| **第三层：Coremail 用户业务数据目录** | 位于用户主目录下的标准本地邮件数据目录（融合态、独立 APP 态与传统 CLI/Web 态共用同一数据结构）：<br>• macOS/Linux：`<HOME>/.coremail-local/`<br>• Windows：`<USERPROFILE>/.coremail-local/` | • 根级双文件排他锁：`instance.lock`（专用空锁文件，持 OS `flock`/`LockFileEx`，永不 unlink/rename）+ `instance-lock.json`（`0600`，持锁时原子 `tmp + rename` 写入，确保 Windows/POSIX 对端无锁冲突可读）<br>• **按租户环境与账号隔离的子目录** `accounts/<tenantEnv>-<accountHash>/`：<br>&nbsp;&nbsp;- `db/`（本地 SQLite 邮件索引与正文库，WAL 模式）<br>&nbsp;&nbsp;- `attachments/`（附件与文件本地缓存，严格防跨账号泄露）<br>&nbsp;&nbsp;- `api-session.<shellId>.json`（`0600` 权限 + AES-256-GCM 加密，按壳隔离，仅后端经实网验活后原子写入）<br>• *仅传统无壳 CLI 模式按需保留*：独立浏览器资料目录（桌面壳不读写） | `accountHash = sha256(tenantEnv + ':' + canonicalAccountEmail).slice(0, 16)`（`tenantEnv ∈ {dev, prod}`，`canonicalAccountEmail` 为双 IAM 适配器均强制下发的规范化小写主邮箱，缺失则 Fail-Closed）；升级与重装均完整保留；**卸载时显式询问用户「保留数据」或「彻底清除」**（默认保留），程序不得擅自删除 |

---

## 4. 闭环 1：冷启动、单实例、端口与进程容错回路

严格执行「**先单实例与预检 → 再过企业 IAM Fail-Closed 门禁 → 再做跨进程活锁协调 → 再清理无父进程且无活锁的真孤儿 → 最后拉起运行时**」，防止未认证用户干扰已认证实例，并杜绝孤儿清理误杀对端正常进程：

```mermaid
flowchart TD
    A["双击启动桌面应用"] --> B{"请求操作系统单实例锁"}
    B -- "已有同款实例运行" --> B1["唤醒已有主窗口并置顶<br/>当前进程正常退出"]
    B -- "获得单实例锁" --> C["打开主窗口显示启动状态页<br/>挂载托盘、电源监听与本机 AuthBroker 服务"]
    C --> D["执行 Driver.preflight()<br/>校验签名清单 + Node24/sqlite 探针"]
    D -- "文件缺失或验签失败" --> D1["展示可操作诊断页(具体错误码)<br/>提供: 导出脱敏日志 / 重装指引 / 退出"]
    D -- "预检通过" --> G{"检查企业 IAM 门禁<br/>(进入闭环 2, Fail-Closed)"}
    G -- "未认证/不可达" --> G1["停留在受控认证/诊断页<br/>严禁触碰业务数据目录或加载工作台"]
    G -- "IAM 已通过" --> F["执行 Driver.reconcileConcurrency()<br/>核验第三层目录 instance.lock 与对端活锁"]
    F -- "另一形态正在持有活锁" --> F1["进入闭环 5: 同机共存协调面板<br/>(一键切换已有窗口 / 安全接管 / 退出)"]
    F -- "无活锁或已获锁" --> E["执行 orphan-reclaim<br/>按 runtimePid/StartTime 仅清理无父进程且无活锁的真孤儿"]
    E --> H["拉起本地运行时进程并经 stdin 一次性注入握手凭证<br/>(融合态: DSH 30810 / 独立态: 候选端口 30812..30819)"]
    H -- "PORT_CONFLICT" --> H1{"独立态是否还有候选端口?"}
    H1 -- "有" --> H2["顺移下一确定性端口重试<br/>(并持久化端口保持 Origin 稳定)"] --> H
    H1 -- "无(PORT_POOL_EXHAUSTED)<br/>或融合态 30810 被占用" --> H3["展示 PORT_POOL_EXHAUSTED 占用指引 + 诊断日志<br/>提供: 指数退避重试 / 一键重试 / 退出"]
    H -- "START_TIMEOUT 或早退" --> H4["SIGTERM → 5s SIGKILL 收口<br/>截取脱敏 stderr → 托盘/页面提供幂等重试"]
    H -- "监听就绪且健康检查通过" --> I["进入闭环 3: Coremail 连接态检查与工作台加载"]
```

### 4.1 防堵点细则
1. **端口错峰、稳定 Origin 与池耗尽兜底**：融合态沿用 `30810`，独立 APP 态优先绑定 `127.0.0.1:30812`（与传统 Web `12345` 错开），偶发冲突时在 `30812..30819` 顺序探测并持久化（不采用每次随机的 `:0` 临时端口，以保障前端 Web Origin 与 `localStorage` 跨重启稳定不丢失）。若 8 个候选端口全部被占用，返回明确错误码 `PORT_POOL_EXHAUSTED`，列出冲突端口诊断信息并提供指数退避自动重试与手动重试入口。
2. **先 IAM 后协调、真孤儿精准清理与两级停服超时**：未通过 IAM 门禁前严禁触发共存接管弹窗或清理对端进程；`orphan-reclaim.mjs` 仅在持有 `instance.lock` 后结合 `runtimePid`/`runtimeStartTime` 清理无有效父进程且非活锁持有者的真孤儿。冷启动超时/僵死异常退出采用 `SIGTERM → 5s SIGKILL` 快速收口；而正常接管（`release-coremail`）、更新停服与切换账号期间需要执行 `PRAGMA wal_checkpoint(TRUNCATE)`，采用**两级超时**（`5s` 展示 WAL 进度条，优雅退出 `SIGKILL` 硬上限延至 `30s`），避免大库 checkpoint 中途被硬杀。
3. **无外部浏览器依赖预检**：预检仅校验安装包签名清单、公网/区域配置 Schema 与随包 Node 24 / `node:sqlite`，彻底消除 Playwright 浏览器下载超时与 Linux 动态库缺失引起的冷启动阻断。
