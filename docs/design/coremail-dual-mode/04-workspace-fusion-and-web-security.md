# 子方案 4：小原 Work 内置融合、前端双态适配与安全隔离闭环

## 文档信息

| 项 | 内容 |
| --- | --- |
| 文档编号 | CORP-DSH-DESIGN-032D |
| 文档名称 | 子方案 4：小原 Work 内置融合、前端双态适配与安全隔离闭环 |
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

> 所属主设计：[Coremail「一壳两用」与双形态端到端闭环架构总方案](../coremail-dual-mode-architecture.md)（CORP-DSH-DESIGN-032 V1.0.0） · 对应阶段：Phase 1 · 核心改造范围：`scripts/lib/coremail-host/`、`services/forge-desktop/src/navigation.mjs`、`services/forge-desktop/src/shell/window-controller.mjs`、`services/forge-desktop/src/power-monitor.mjs`、上游 Coremail 套件（`src/managed/dsh-host.js` [Modify]、`src/managed/local-session.js` [Modify]、`packages/dsh-mail/client.js` [Modify]、`webui/src/navigation.ts` [Modify] 及 `webui/`）。

---

## 1. 小原 Work 单主控融合架构（方案 C）

在内网（`dev`）与办公网（`office`）小原 Work 融合态下，由 `coremail-host` 单一主控注册一级导航与主工作区，彻底避免双插件抢占槽位：

1. **一级导航与主区挂载**：
   - `coremail-host` 独占注册 `sidebar.panellist`（`order: 5`，位于对话列表与插件市场之间）与 `main` 主工作区面板；
   - 上游 `packages/dsh-mail/client.js`（`Modify`）执行单主控避让，不重复注册一级侧边栏入口，仅保留会话区轻量胶囊与通知气泡，并通过 `heluo-dsh-mail/v1` 深链跳转至主工作区。
2. **四态无缝生命周期**：
   - **未就绪 / IAM 未授权**：静默隐藏一级菜单，不暴露报错占位；
   - **首次未连接（`MANAGED_CONSENT_REQUIRED`）**：`main` 展示小原 Work 原生引导页，自动带入 IAM `identity_hint`，一键拉起壳内 `coremail-login.mjs` 隔离认证窗；
   - **正常运行**：以同源受控 `<iframe>` 加载 `/api/dsh-mail/app/?embed=dsh`，实时同步未读整数角标（`shared-authorization.js` `notifications`）；
   - **会话过期（`MANAGED_LOGIN_REQUIRED`）或撤权熔断**：过期时在工作台顶部提示并由 `requestRepairLogin` 经宿主 preload 转 Electron IPC 一键拉起壳内隔离认证窗；IAM 撤权时立即销毁 `<iframe>`、`ctx.layout.selectPanel(null)` 切回对话并注销一级菜单。

---

## 2. 同源反向代理与 `LocalSession` 隔离（仅融合态；独立态直连）

为保证小原 Work 渲染进程与内嵌 Coremail 工作台严格同源、同时避免 DSH 认证态与 Coremail 会话互相污染：

| 层次 | 融合态（小原 Work） | 独立 APP 态（公网） |
| --- | --- | --- |
| **入口路径** | `<宿主 origin>/api/dsh-mail/app/?embed=dsh` | `http://127.0.0.1:<port>/?embed=desktop` |
| **方法与租约守卫** | 改造 `src/managed/dsh-host.js`（`Modify`，原仅支持 GET）：对 `/api/dsh-mail/app/*` 按显式方法白名单（`GET`/`HEAD`/`POST`/`PUT`/`PATCH`/`DELETE`）放行并实施请求体流式上限（常规写接口 50 MB，附件流式上传/下载遵循 512 MB 策略），逐请求校验 `connectionStatus` + `live()` + `sameOrigin`；**显式拦截并拒绝 `/api/auth/session-import`（返回 `403 FORBIDDEN`）**；IAM 撤权后 `lifetime.signal` 立返 `403 MANAGED_GRANT_REQUIRED` | 直连本机受管 Fastify（`127.0.0.1:30812..30819`），`src/managed/local-session.js`（`Modify`）按三类路由矩阵实施 Fail-Closed 鉴权：① `POST /api/auth/session-import` 校验 `Host === 127.0.0.1:<port>` + `x-coremail-session-import-token`（豁免 `x-coremail-local-token`，失败返 `401`）；② `GET /api/health` 校验 `Host` + `x-coremail-local-token`（由主进程 `probeHealth()` 携带，仅返回非敏感存活态）；③ 其余全路由（`/api/*`、`/`、SSE、下载）强校验 `Host` + `x-coremail-local-token`（不匹配即 `403`）；受独立壳 IAM 门禁控制，撤权即停服切锁定页 |
| **令牌注入与 SSE/`<img>`/下载兼容** | `dsh-host.js` 剥离 DSH 认证头与无关 Cookie，重写 `Host`/`Origin` 为 `127.0.0.1:<port>`，并由**服务端自动注入** `x-coremail-proxy-prefix` 与本代随机 `x-coremail-proxy-token`；浏览器侧仅凭 `HttpOnly; SameSite=Strict` Cookie 发起请求，确保 `EventSource`（SSE）、`<img>` 与 `<a download>` 无需自定义 Header 即可无障碍工作 | 独立壳 `CoremailStandaloneDriver` 通过 `session.webRequest.onBeforeSendHeaders`（严格限定于独立壳隔离分区、`http://127.0.0.1:<port>/*` 且无例外校验 `details.frame === webContents.mainFrame`）向主帧出站请求自动注入经 `child.stdin` 同步的 `x-coremail-local-token`（`localApiToken`），统一覆盖主帧 `fetch`、`EventSource`（SSE）、`<img>` 与 `<a download>`；**严禁向 `<iframe sandbox>` 邮件正文子帧注入 `localApiToken`，且 `local-session.js` 零未鉴权附件路由**——内联邮件图片**唯一锁定**由主帧携 `localApiToken` 代取并转为 `data:` URL 注入 `<iframe sandbox>`（优先 `data:` 以规避无 `allow-same-origin` 沙箱对跨源 `blob:` URL 的阻断），令牌不暴露给渲染层 JS，彻底阻断邮件正文穿透与同机恶意网页 CSRF / DNS Rebinding |
| **LocalSession Cookie Path** | `src/managed/local-session.js`（`Modify`）验签服务端注入的代理令牌后签发 `HttpOnly; SameSite=Strict; Path=/api/dsh-mail/app`，防止泄露至 DSH 其他路由 | 保持 `HttpOnly; SameSite=Strict; Path=/`，配合主进程 `localApiToken` 双重校验 |
| **SSE 实时流代理** | `dsh-host.js` 调用 `flushHeaders()` 零缓冲透传，同时绑定客户端 `close` 与租约 `lifetime.signal`，任一端断开立即中止上游连接 | 前端直连本机 SSE（由主进程 `webRequest` 自动携带 `localApiToken`） |

---

## 3. 唯一 `webui/dist` 前端双态适配与 `heluo-dsh-mail/v1` 桥接协议

一份 `webui/dist` 静态产物同时服务 `?embed=dsh`、`?embed=desktop` 与传统根路径 `/`，零分支构建：

1. **相对资源与 Hash/Query 路由约束**：
   - `webui/vite.config.ts` 采用 `base: "./"`；
   - **路由模式锁定为 Query / Hash 状态路由**（严禁使用深层 HTML5 路径 `history.pushState('/mail/123')`），确保在 `/api/dsh-mail/app/?embed=dsh` 代理前缀下所有相对静态资源请求永不出现嵌套路径 404；
   - 统一基路径解析器覆盖 `local-session.ts`（`BOOTSTRAP_PATH`、`isSameOriginApiMutation`）、`realtime.ts`（SSE 地址）与附件下载路径，自动适配 `/api/dsh-mail/app/` 代理前缀与根路径 `/` 直连。
2. **URL 与历史状态保活**：
   - 改造 `webui/src/navigation.ts`（`Modify`，原逻辑会丢弃未知 query 参数）：`saveNavigationState()` 在调用 `history.replaceState` 时强制保留 `embed`（`dsh` / `desktop`）参数，彻底根除点击邮件/草稿/视图切换后丢失嵌入态样式与顶栏安全区的缺陷。
3. **跨帧双向握手协议（`heluo-dsh-mail/v1`）与 `requestRepairLogin` 精确链路**：
   - 严格校验 `event.origin === window.location.origin`；
   - 子帧加载或重载完成后主动发送 `{ protocol: 'heluo-dsh-mail/v1', type: 'ready' }` → 宿主回推 `{ type: 'sync', theme, locale, topClearancePx }` → 宿主主题/语言变化时实时增量重推，消除加载竞态丢消息；
   - 支持 `{ type: 'navigate', view, mailId, draftId, actionSourceEmailId }`（胶囊与通知直达深链）；
   - 修复登录链路：`{ type: 'requestRepairLogin' }` → 融合态由 `coremail-host` 经宿主 preload IPC 通知 Electron 主进程（独立态由渲染层直接调 preload IPC）→ 主进程拉起 `coremail-login.mjs` 交互隔离窗并经 `POST /api/auth/session-import` 提交后端验活落盘（见 [子方案 3 §2.1](03-iam-gate-and-native-coremail-auth.md#21-替代原理与单写所有权收口)），彻底废弃终端命令复制；
   - 「交给 Agent」聊天框直连扩展：`sync.capabilities.agentHandoff` 能力协商与 `handoffToAgent` / `handoffToAgentResult` 跨帧协议（只填草稿绝不自动发送、草稿冲突保护与切屏异步挂载）详见 [子方案 8：「交给 Agent」融合态升级与 DSH 聊天框直连联动规范](08-agent-handoff-and-chat-bridge.md)（CORP-DSH-DESIGN-032H）。
4. **双态外观与响应式适配**：
   - `?embed=dsh` 下隐藏独立 Web 品牌条与旧版独立更新提示；`?embed=desktop` 下精简保留独立 APP 品牌区（仅隐藏旧版 Web 自更新入口，更新交由桌面壳 `shell/update-controller.mjs`），双态均应用暗色主题与顶部安全区样式层（`topClearancePx`）；
   - 融合态防双侧栏挤压、分态列宽 CSS Token 覆写、侧栏默认态优先级、`@container` 窄屏自愈及 `heluo-dsh-mail/v1` 可选 `hostSidebarCollapsed` 扩展详见 [子方案 7：前端双态响应式布局、防双侧栏挤压与容器查询适配规范](07-responsive-layout-and-embed-adaptation.md)（CORP-DSH-DESIGN-032G）。

---

## 4. 闭环 4：导航、三类下载、剪贴板最小权限与休眠自愈

### 4.1 桌面壳安全护栏（`navigation.mjs` + `shell/window-controller.mjs`）

| 护栏类别 | 规则与防堵点闭环 |
| --- | --- |
| **外链防覆盖** | 所有非受控外部 `http(s):` 链接统一交由 `shell.openExternal` 在系统浏览器打开，严禁覆盖小原 Work 或独立壳主工作区；`will-frame-navigate` 禁止子帧越权跳转或劫持 `_top` |
| **三类流式下载白名单与大附件上限** | 仅放行 Coremail 3 条真实下载路径：`/api/attachments/:id/download`、`/api/emails/:id/attachments/archive`、`/api/files/content`（同时兼容 `/api/dsh-mail/app/...` 代理前缀与独立态直连路径）；下载与代理透传均采用**纯流式管道（zero-buffer streaming）**，防止大附件拉爆内存；写入前检查磁盘剩余空间（低于目标大小 + 100 MB 余量或单文件超过企业策略阈值 512 MB 时明确报错/拦截提示）；非白名单下载一律 `item.cancel()` 并记审计日志 |
| **剪贴板最小权限与正文沙箱红线** | Electron `setPermissionRequestHandler` / `setPermissionCheckHandler` 必须校验请求帧为 `frame === webContents.mainFrame`（或融合态已验证的同源 `/api/dsh-mail/app/` 工作区帧）才放行 `clipboard-sanitized-write`；邮件正文二次渲染的 `<iframe sandbox>`（`about:blank` / `about:srcdoc` / `data:` / `blob:`）**严禁配置 `allow-scripts` 与 `allow-same-origin`**，并严格拒绝一切剪贴板与设备权限 |

### 4.2 休眠唤醒与 SSE 假死自愈（`power-monitor.mjs`）

- 监听操作系统 `suspend` / `resume` 事件：
  1. **休眠前**：暂停周期更新检查与后台静默续期，防止系统挂起时产生假超时错误；
  2. **唤醒后**：自动探活本地后端与企业 IAM 状态；若后端子进程异常退出则按闭环 1 自动重启并重建 SSE；若网络尚未恢复则退避重试并在顶部展示非阻塞重连提示，网络恢复后自动同步新邮件，彻底杜绝休眠后工作台「假死」。
