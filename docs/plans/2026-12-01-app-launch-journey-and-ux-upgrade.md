# 河洛 App 启动用户旅程闭环与启动 UX/UI 深度优化实施方案

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-PLAN-033 |
| 文档名称 | 河洛 App 启动用户旅程闭环与启动 UX/UI 深度优化实施方案 |
| 版本 | V0.1.0 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | 平台组（Agent 代拟） |
| 负责 | 平台组 |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-01 |
| 门禁 | P1 桌面壳秒开、零白闪与原地自愈 → P2 向导品牌化与默认模型闭环 → P3 快捷唤起与双端真机验收 |

> 编制依据：2026-12-01 核验仓库现状（`services/forge-desktop/src/{main,shell,window-chrome,diagnostic,first-run,lifecycle}.mjs`、`services/forge-desktop/resources/status.html`、`packages/forge-iam/client.js`、`packages/forge-iam/src/{routes,managed-models}.mjs`、`packages/forge-brand/client.js` 及对应测试套件）与 2025–2026 年桌面端 AI 应用启动与首次启用最佳实践调研。**未验项**：Electron 实机冷/热启动耗时、浅/深双模式渲染零白闪、企业内网 OAuth + 强制更新联调与 10 人内测 TTFV 均待对应门禁在真机环境取证，本方案落盘不构成生产就绪声明。
>
> 关联文档：[桌面端成套打包工作计划](2026-11-19-desktop-bundle-packaging.md)（CORP-DSH-PLAN-026）、[IAM 快速启动与迭代实施方案](2026-11-23-iam-fast-launch-and-iteration.md)（CORP-DSH-PLAN-025）、[河洛品牌影响力与用户接受度升级方案](2026-12-01-brand-influence-and-adoption-upgrade.md)（CORP-DSH-PLAN-032）、[桌面壳详细设计](../design/services/desktop-shell.md)、[企业身份与网关详细设计](../design/plugins/forge-iam.md)、[DSH 插件高阶规范](../engineering/dsh-plugin-conventions.md)。

---

## 1. 结论与核心架构决策

本方案聚焦「**用户从双击河洛桌面图标到发出第一句高质量 AI 指令**」的端到端启动旅程闭环与首屏 UX/UI 视觉格调升级，采用以下四项核心架构决策：

1. **桌面壳秒现与零白闪启动（Phase 1）**：取消启动前对 `environmentForChildren()`（最长 15s 超时）的同步阻塞，改为**先开窗渲染带主题底色的启动壳页面、再并行准备子进程环境与企业初始化**；日常非首次启动改为展示轻量无步进启动态（`state=starting`），并在 `windowChrome()` 中按系统浅/深主题注入窗口与视图 `backgroundColor`，消除黑盒干等与暗色模式白闪。
2. **零额外 preload 的受限原地自愈通道（Phase 1）**：严守 [desktop-shell.md](../design/services/desktop-shell.md) 与 `services/forge-desktop/test/diagnostic.test.mjs` 的无 Node / 无 `preload` / 无外链隔离边界；仅在 `context.onStatusPage === true` 时，通过 `WebContentsView` 的 `did-navigate-in-page` 事件识别受严格校验的同页本地 hash 信号（`#heluo-retry` 与 `#heluo-update-action`），在界面内直接完成重试初始化、重新拉起本机工作台或触发/安装待处理强制更新；诊断信息由纯前端 `navigator.clipboard.writeText(...)` 一键复制。
3. **默认企业模型选择在欢迎向导 Step 3 原地闭环（Phase 2）**：向下兼容扩展 `PUT /api/forge-iam/models` 契约以接受可选 `defaultModelId`，使「欢迎来到河洛」向导第 3 步能够直接高亮已自动选中的默认模型并允许员工一键切换，同时提供「半完成态自动续接 + 顶部轻条『继续配置』召回 + 零空态首日示范卡片」，避免“走完向导还要自己去设置页摸索”。
4. **工程底线不可突破**：不修改、不 fork DeepSeek Harness（DSH）宿主本体；不向工作台内容页暴露任何 Electron IPC 或文件读写特权；不简化或绕过现有 `enforce` 安全护栏、`stale()` 并发守卫与显式错误码契约。

---

## 2. 2025–2026 桌面端启动最佳实践调研与对标

按当前会话日期（2026-12-01）核验 Cursor、Raycast、Linear 与企业 AI 桌面助手公开工程规范，高接受度桌面 AI 应用的启动体验遵守五项基准：

| 维度 | 2025–2026 标杆实践 | 河洛当前基线差距 |
|---|---|---|
| **1. 首帧响应与防白闪** | 启动窗口预设与 OS 一致的 `backgroundColor` 与 `show: false`；超过 `400ms` 的冷启动立即呈现无边框品牌启动壳 | 先等待 `loginShell` 与内嵌 `dsh` 启动再首次露面；未设置窗口 `backgroundColor` 导致暗底切屏偶发白闪 |
| **2. 向导合并与 3 步上限** | 环境检查/拉起静默并入启动动画，首次上手向导严格控制在 ≤ 3 步（登录 → 授权启用 → 默认能力确认） | 桌面壳显示 3 步初始化条，进界面后再弹「企业服务初始化向导」3 步弹窗，用户主观感知 6 步 |
| **3. 渐进披露（Progressive Disclosure）** | 管理员已预置的连接 URL、默认推荐模型、可选设备名全部自动折叠，首屏只暴露单焦点动作 | 第 2 步将网关地址、个人访问凭证、设备标签三栏平铺；已预置参数仍占据主视觉焦点 |
| **4. 原地排障自愈** | 故障卡片自带主操作按钮（「重试」「复制诊断」），不迫使员工寻找系统托盘二级菜单 | 失败后只给出文本指引「点击屏幕右上角托盘图标」，Windows 托盘位于右下角且无页内操作按钮 |
| **5. 零空态首胜（TTFV 最小化）** | 向导完成态即确认可用默认模型并展示 2–3 条可点击/复制的首日示范，10 秒内进入首次有效对话 | 第 3 步模型仅展示为静态只读徽章，提示用户自行前往「设置 → 企业模型」调整，随后落入空白会话 |

---

## 3. 现状代码实测诊断（10 处断点）

基于仓库当前代码实测，河洛桌面端从双击图标到首日对话存在如下完整断点链路：

```mermaid
flowchart LR
  S0["双击河洛图标"] -->|"P0-1: main.mjs 阻塞等待 loginShell 至多15s<br/>P0-2: 日常启动跳过状态页黑盒干等"| S1["shell.mjs 启动内嵌 DSH"]
  S1 -->|"P1-6: status.html 永远停在 01<br/>P0-3: 失败无页内重试与复制按钮"| S2["loadURL 加载工作台"]
  S2 -->|"P1-5: 未配置 backgroundColor 暗色白闪"| S3["forge-iam Onboarding 弹窗"]
  S3 -->|"P1-7: 标题为企业服务初始化向导<br/>P1-8: Step2 网关地址与设备标签平铺"| S4["Step 3 完成页"]
  S4 -->|"P0-4: 半完成态关闭后不续接<br/>P0-2b: 模型静态不可点选<br/>P2-9: 无首日示范落地引导"| S5["开始工作"]
```

### P0 级（阻塞首启闭环 / 导致误判卡死）

1. **窗口出现前同步阻塞读取登录环境**（[services/forge-desktop/src/main.mjs:111-113 (L111-L113)](../../services/forge-desktop/src/main.mjs)）：`main()` 先 `await environmentForChildren()`（调用 login shell，超时上限 `15_000ms`）然后才调用 `startShell()` 建窗，双击图标后在部分终端存在长达数秒至十余秒的“零界面响应”窗口真空。
2. **日常非首次启动黑盒干等**（[services/forge-desktop/src/shell.mjs:332-338 (L332-L338)](../../services/forge-desktop/src/shell.mjs)）：当 `firstRunNeeded(...)` 返回 `false` 时，`boot()` 跳过 `showStatus(...)` 直接进入 `startWorkspace()`（先检查更新再拉起 `dsh` 并轮询就绪 URL），窗口长期处于 `show: false`，员工易误判未打开而重复点击。
3. **向导第 3 步未闭环默认模型选择**（[packages/forge-iam/client.js:5368-5378 (L5368-L5378)](../../packages/forge-iam/client.js)、[5649 (L5649)](../../packages/forge-iam/client.js)）：后端 [managed-models.mjs:1967 (L1967)](../../packages/forge-iam/src/managed-models.mjs) 虽已提供模型选项与默认模型能力，但向导 Step 3 仅将模型渲染为不可点击的 `<span>` 标签并把默认模型选择推给“设置 → 企业模型”。
4. **失败页缺少原地自愈按钮且提示方向错误**（[services/forge-desktop/resources/status.html:133-135 (L133-L135)](../../services/forge-desktop/resources/status.html)、[services/forge-desktop/src/shell.mjs:340-378 (L340-L378)](../../services/forge-desktop/src/shell.mjs)）：
   - `status.html` 固定提示“点击屏幕右上角托盘图标”，对 Windows（右下角）与部分 Linux 桌面造成误导；且没有页面内的「立即重试」或「一键复制诊断信息」按钮；
   - 非首启运行前失败（如 `PORT_CONFLICT`、`START_TIMEOUT`、`EXITED_BEFORE_READY`）在 `boot()` 中因 `!needed` 直接抛出并落入 `report()`，弹出原生 `dialog.showMessageBox` 后强制退出 `app.quit()`，无法就地排查重试。
5. **登录成功但未配凭据时向导不再续接**（[packages/forge-iam/client.js:5504 (L5504)](../../packages/forge-iam/client.js)、[5157-5165 (L5157-L5165)](../../packages/forge-iam/client.js)）：若员工在 Step 1 登录完去网关生成 Key 期间重启或关窗，下次启动因 `deriveSessionUi(view).signedOut === false` 向导不再弹出；且 `SignedOutBanner` 针对 `gatewayIssue` 仅显示纯文本，无一键呼出向导继续按钮。

### P1 级（视觉与认知断层）

6. **暗色模式白闪与非精密色窗控按钮**（[services/forge-desktop/src/window-chrome.mjs:15-61 (L15-L61)](../../services/forge-desktop/src/window-chrome.mjs)、[shell.mjs:392-405 (L392-L405)](../../services/forge-desktop/src/shell.mjs)）：`BrowserWindow` 与 `WebContentsView` 未配置随主题变化的 `backgroundColor`，且无 `minWidth` / `minHeight` 下限；`titleBarOverlayOptions` 颜色 `#f2f2f2 / #1a1a1a` 未对齐河洛 V2.2 色板。
7. **假进度条停滞**（[services/forge-desktop/src/shell.mjs:306 (L306)](../../services/forge-desktop/src/shell.mjs)、[334 (L334)](../../services/forge-desktop/src/shell.mjs)）：仅在进入初始化时加载一次 `state=initializing`，之后阶段变化（环境核验 → 企业能力装配 → 启动工作台）从未向页面推进 `step=2`、`step=3`。
8. **应用内向导命名与视觉身份降格**（[packages/forge-iam/client.js:5697-5703 (L5697-L5703)](../../packages/forge-iam/client.js)）：向导卡片抬头为通用运维感「企业服务初始化向导」，缺少「河洛」主品牌名称与苍螭视觉符号呼应。
9. **Step 2 表单过载**（[packages/forge-iam/client.js:5381-5418 (L5381-L5418)](../../packages/forge-iam/client.js)）：即使企业版已通过 `config` 预置网关地址，依然作为第一个输入框平铺，且与可选“设备标签”混排。

### P2 级（微交互与首日收口细节）

10. **键盘优先与凭证显隐缺失**：向导未支持 `Enter` 快捷触发当前步骤主按钮；密码框无显隐切换；完成页直接收起，无首日高频指令衔接。

---

## 4. 目标态端到端用户旅程设计

目标态将桌面启动壳（`forge-desktop`）与应用内接入向导（`forge-iam` Onboarding）统一在「河洛 · 精密藏蓝双模式」品牌语言之下，职责边界清晰、心理节奏连贯：

- **桌面启动壳（`status.html`）只负责系统级就绪（自动完成，失败才停留）**：展示“河洛 · 正在进入安全工作空间”，首次启动自动可视化推进 `01 校验与环境 → 02 装配企业能力 → 03 启动本地工作台`，日常启动直接展示纯净微呼吸启动态（约 `200ms–3s` 无闪切换进工作台）。
- **应用内欢迎向导（`Onboarding`）负责“个人身份与首胜”**：统一抬头为「**欢迎来到河洛**」，3 步完成「① 企业账号登录 → ② 粘贴个人访问凭证（已预置网关自动折叠） → ③ 确认默认企业模型 & 一键开启首日任务」。

```mermaid
stateDiagram-v2
  [*] --> WindowOpen: 双击图标立即创建带主题底色窗口
  WindowOpen --> CheckingEnv: 首次展示 state=initializing step=1 / 日常展示 state=starting
  CheckingEnv --> FirstRunInstall: needed=true 且环境与资产校验通过 step=2
  CheckingEnv --> WorkspaceStarting: needed=false 并行读取环境完毕 step=3
  FirstRunInstall --> WorkspaceStarting: 初始化写入 marker 成功 step=3
  CheckingEnv --> RecoverableStatus: 包缺失/损坏或参数异常
  FirstRunInstall --> RecoverableStatus: FIRST_RUN_FAILED
  WorkspaceStarting --> WorkspaceReady: startWorkspace 成功 loadURL 无白闪呈现
  WorkspaceStarting --> RecoverableStatus: UPDATE_REQUIRED 或可恢复服务启动失败
  WorkspaceStarting --> FatalReport: 不可恢复致命错误
  RecoverableStatus --> CheckingEnv: 页内点击重试 (#heluo-retry) 或托盘重试
  WorkspaceReady --> WelcomeStep1: 未完成向导且未登录
  WorkspaceReady --> WelcomeStep2: 未完成向导且已登录未配Key
  WelcomeStep1 --> WelcomeStep2: OAuth 回调完成
  WelcomeStep1 --> WelcomeStep3: 已存在有效Key直接跳转
  WelcomeStep2 --> WelcomeStep3: 保存Key并拉取模型目录
  WelcomeStep3 --> FirstWin: 确认/切换默认模型 + 触发首日示范
  WelcomeStep1 --> BannerRecall: 用户选择跳过
  WelcomeStep2 --> BannerRecall: 用户选择稍后配置
  BannerRecall --> WelcomeStep2: 点击顶部轻条继续配置
```

---

## 5. Phase 1 详细设计：桌面壳启动 UX/UI 与原地自愈（Issue #583）

> 对应模块：`services/forge-desktop/src/{main,shell,window-chrome}.mjs`、`services/forge-desktop/resources/status.html` 及单元测试。

### 5.1 立即开窗与非阻塞环境装配（`main.mjs`）

- **现状**：`main.mjs:112` 先 `await environmentForChildren()` 再调用 `startShell(...)`。
- **改造**：保持 `main.mjs` 中 `environmentForChildren()` 函数实现不变，将其作为可选异步工厂 `resolveEnv: environmentForChildren`（同时保留原有同步 `env` 参数兼容现有单测）传入 `startShell(electron, options)`：
  - `startShell.boot()` 中按顺序先执行快速本地检查 `options.preflight?.()`（或等 `resolveEnv` 若 `preflight` 依赖 `env`? 核实 `main.mjs:124-127`：`preflight` 只检查 `DSH_ENTRY`、`RUNTIME_NODE`、`RUNTIME_PNPM` 是否存在，**不依赖 `env`**！），随后立即 `openWindow()`、`createTray()` 并 `showStatus(...)` 让带河洛品牌与深/浅底色的窗口秒级显现。
  - 在展示 `status.html`（`step=1`）的同时异步 `await options.resolveEnv()` 补齐 `env` 后继续执行 `firstRunNeeded` / `performFirstRun` / `startWorkspace`。
  - **关键边界**：`spawnProfile` 与 `exec` / `scriptExec` / `pnpmStore` 在需要 `env` 时从 `boot()` 解析后的 `resolvedEnv` 获取；保持现有直接传 `options.env` 的所有单元测试 `fakeElectron` 调用签名 100% 向后兼容。

### 5.2 零白闪双模式 Window Chrome（`window-chrome.mjs` & `shell.mjs`）

在 [window-chrome.mjs](../../services/forge-desktop/src/window-chrome.mjs) 中：
1. 定义主题背景令牌常量：
   - 浅色底 `#F4F8FC`、浅色窗控文字 `#0E2A52`
   - 暗色底 `#090E1A`、暗色窗控文字 `#F1F5F9`
   - 最小窗口尺寸 `MIN_WINDOW_WIDTH = 960`、`MIN_WINDOW_HEIGHT = 640`
2. 更新 `titleBarOverlayOptions({ dark })`：`symbolColor` 调整为 `#F1F5F9`（暗色）与 `#0E2A52`（浅色），`color` 保持 `'#00000000'`。
3. 在 `windowChrome({ platform, dark })` 返回的 `window` 对象中为全平台增加 `backgroundColor: dark ? '#090E1A' : '#F4F8FC'`（以及 `minWidth: 960, minHeight: 640`）；若既有 `window-chrome.test.mjs` 对其他平台断言精确结构，同步更新其断言（详见 §8）。
4. 在 `shell.mjs` `openWindow()` 与 `electron.nativeTheme.on('updated', ...)` 中：
   - 构造 `BrowserWindow` 时显式携带 `backgroundColor`；
   - 创建 `WebContentsView` 后同步调用 `content.setBackgroundColor?.(chrome.window.backgroundColor)`（使用可选链，保持轻量 test stub 兼容）；
   - 当系统主题切换时（`nativeTheme` `updated` 事件，所有平台而非仅 `win32` 可更新背景），若窗口未销毁则调用 `window.setBackgroundColor?.(nextBg)` 与 `content.setBackgroundColor?.(nextBg)`；`win32` 继续同步 `setTitleBarOverlay`。

### 5.3 实时阶段推进与日常启动轻状态（`shell.mjs` & `status.html`）

1. **新增无刷新阶段推进辅助 `updateStatusStep(step)`**（`shell.mjs`）：
   - `showStatus(query)` 除传入 `state`、`code` 等字段外，在初始化态统一附带 `platform` 与初始 `step: '1'`，日常复用启动（`!needed`）则先调用 `showStatus({ state: 'starting', platform })` 再启动 `startWorkspace()`。
   - 在 `performFirstRun()` 进入前推进 `updateStatusStep(1)` → `loadInstaller` / `initializeProfile` 前推进 `updateStatusStep(2)` → 进入 `startWorkspace()` 前推进 `updateStatusStep(3)`。
   - `updateStatusStep(step)` 仅当 `context.onStatusPage === true` 时通过 `content.webContents.executeJavaScript?.(\`window.__heluoSetStep?.(${Number(step)})\`)?.catch?.(() => {})` 更新当前已完成与进行中的步骤（不使用全页 `loadFile` 重载，避免闪烁），若 `executeJavaScript` 不存在则静默降级无副作用。
2. **`status.html` 启动体验与视觉精修**（严格满足 [diagnostic.test.mjs#statusPageProblems (L285-L295)](../../services/forge-desktop/test/diagnostic.test.mjs) 规则）：
   - 支持三种呈现状态：`state=initializing`（首次 3 步准备，展示 `.progress` 进度矩阵：已完成步显示 `✓` + 实心主题边框，当前步 `.is-active` 带柔和流光）、`state=starting`（日常启动：隐藏 3 步块，居中展示苍螭徽标 + 「正在启动河洛工作台」 + 极细 `2px` 流光条 `role="progressbar"`）、`state=failed`（排障卡片）。
   - **安全红线**：严禁引入 `<a`、任何 `http://`/`https://`、`<script src=`、`preload`、`require(`、`innerHTML`/`outerHTML`/`document.write`；所有动态文本（含错误码、`reason`、`remedy`、`log`、`actions` 文案）严格只使用 `.textContent`。

### 5.4 原地自愈闭环与可恢复非首启失败收敛（`shell.mjs` & `status.html`）

1. **零 `preload` 原地重试/更新信号通道**：
   - 在 `shell.mjs` 的 `openWindow()` 中新增 `content.webContents.on('did-navigate-in-page', (_event, url) => ...)` 监听：
     - **严格四重门控**：① `context.onStatusPage === true`；② `URL` 解析成功且 `url.protocol === 'file:'`；③ `normalizePath`（不依赖外网，只核对来自当前正在展示的状态页且 `!context.quitting`）；④ 仅认白名单 hash：
       - `#heluo-retry`：按优先级分发——若 `context.pendingRetry` 为真调用 `retryFirstRun()`；否则若 `context.pendingWorkspaceRetry` 为真调用 `retryWorkspaceStart()`；否则若 `context.updateForce && !context.updateReady` 调用 `retryUpdateCheckAndDownload()`；
       - `#heluo-apply-update`：仅当 `context.updateReady === true` 时调用 `applyPendingUpdate()`。
     - **切入工作台瞬间失效**：一旦 `startWorkspace()` 成功进入工作台将 `context.onStatusPage = false` 后，工作台任何 `in-page` 跳转均被立即忽略。
     - 注意同步更新 `shell.mjs` 内 `fakeElectron` 测试桩支持 `did-navigate-in-page` 与页内按钮触发，并为 `#heluo-retry` 补充正反单测（在 `onStatusPage === false` 时即使触发 `#heluo-retry` 也必须绝对无效）。
2. **`status.html` 页内自愈操作区与精准托盘文案**：
   - 新增底部操作行（默认 `hidden`，`state === 'failed'` 时按需显示）：
     - 主按钮 `<button id="retry-btn" type="button">`：默认文案「重新检查并启动」，若为 `UPDATE_REQUIRED` 且可安装更新（通过 URL query `action=apply-update` 或 `action=retry-update` 区分）显示「安装更新并重启」/「重试下载更新」并触发对应白名单 hash（无 `action` 且传了 `retryable=0` 仅展示「重新启动」或隐藏重试按钮）。
     - 次按钮 `<button id="copy-diag-btn" type="button">`：「复制诊断信息」，调用 `navigator.clipboard.writeText(...)` 复制纯文本诊断块（错误码 + 原因 + 处理建议 + 日志路径），按钮文字 2 秒内临时变为「已复制 ✓」。
   - **修复托盘方向文案**：根据 `query.get('platform')` 动态渲染 `.steps` 第一条/第二条文案：
     - `darwin`：「屏幕右上角菜单栏中的河洛图标」
     - `win32`：「屏幕右下角系统托盘（若被隐藏请先展开 `^` 箭头）中的河洛图标」
     - 其他桌面（如银河麒麟 / Linux）：「系统托盘中的河洛图标」
3. **统一可恢复非首启启动失败体验（`shell.mjs` `boot()` 与 `retryWorkspaceStart()`）**：
   - 将可恢复的运行前阶段错误集合定义明确常量 `RETRYABLE_WORKSPACE_CODES = new Set(['START_TIMEOUT', 'EXITED_BEFORE_READY', 'PORT_CONFLICT', 'SPAWN_FAILED', 'LAUNCH_URL_INVALID', 'LAUNCH_URL_REJECTED', 'STOPPED', 'STOPPING'])`：
   - 若在 `boot()` 的 `startWorkspace()` 阶段抛出上述错误（包括 `!needed` 的日常启动）：
     - 不再直接抛进 `report()` 弹出原生报错框并强杀应用；改为清理/重置 `context.runtime = null`（**重要**：确保调用过 `runtime.stop()` 等待旧子进程退出并释放端口 `30810` 后再暴露重试按钮，防止 `PORT_CONFLICT` / 僵尸子进程！）、设置 `context.pendingWorkspaceRetry = true`、调用 `showFailure(error)` 停留在 `status.html`，并返回 `{ started: false, code, retryable: true }`；
     - 托盘菜单同步展示「重新启动工作台」，页内「重新启动工作台」按钮触发 `retryWorkspaceStart()`（串行互斥锁 `context.retrying` 复用，防连点）。
   - 对于不可恢复致命错误（如 `EMBEDDED_RUNTIME_MISSING`、`preflight` 失败或 `loadURL` 阶段进程意外退出且无法恢复），保留原有 `report()` 兜底退出流程。

---

## 6. Phase 2 详细设计：欢迎向导品牌化与默认模型闭环（Issue #584）

> 对应模块：`packages/forge-iam/src/{routes,managed-models}.mjs`、`packages/forge-iam/client.js` 及单测。

### 6.1 后端默认模型原子指定扩展（向下兼容）

核实 [packages/forge-iam/src/routes.mjs:495-505 (L495-L505)](../../packages/forge-iam/src/routes.mjs) 与 [managed-models.mjs:1765-1836 (L1765-L1836)](../../packages/forge-iam/src/managed-models.mjs)：
1. `routes.mjs`：`PUT /api/forge-iam/models` 支持读取可选 `body?.defaultModelId` 并透传给 `service.updateModelOptions(body?.options ?? {}, { defaultModelId: body?.defaultModelId })`。
2. `managed-models.mjs`：扩展 `updateModelOptions(nextOptions = {}, settings = ..., extra = {})`（需同时兼容现有 `(nextOptions, settings)` 2 参测试与 3 参对象传参 —— 为避免与第二参 `settings` 对象混淆，可单独新增或兼容判定：建议显式提供 `extra?.defaultModelId` 或从 `settings` 参数识别非 captureModelSettings 对象，或者在 `service.updateModelOptions(nextOptions, extra)` 内部由服务层将 `extra?.defaultModelId` 作为独立第 3 参传给 `applyModelOptionsUpdate`）：
   - **最佳实践（零参数歧义）**：在 `createManagedModels` 暴露的方法上保持 `updateModelOptions(nextOptions = {}, extra = {})`（`src/index.mjs` 路由层调用时第 2 参 `settings` 原先并未传入，总是默认 `iam.captureModelSettings?.()`！需 grep 确认 `updateModelOptions` 全仓调用点）。
   - 计算 `nextDefault`：若 `typeof preferredDefaultId === 'string' && preferredDefaultId.trim() !== '' && Object.hasOwn(nextMap, preferredDefaultId)`，则 `nextDefault = preferredDefaultId`；否则保留既有逻辑 `defaultModelId && Object.hasOwn(nextMap, defaultModelId) ? defaultModelId : Object.keys(nextMap)[0] ?? null`；
   - 如果传入的 `defaultModelId` 不存在或不属于流式模型导致被过滤，绝不静默写入非法 ID，回落到安全已启用默认模型，并通过既有 `persistSelection(...)`、`stale()` 身份/epoch 检查与 `await syncHostDefault()` 完成同步。

### 6.2 前端欢迎向导 UX/UI 全面升级（`packages/forge-iam/client.js`）

严格遵循 `packages/forge-iam/client.js` 既有单文件结构、`fiam-*` 样式体系与 `CORP-DSH-ENG-003` 单报错解析口、防重复提交等安全不变量：

1. **品牌视觉升级（「欢迎来到河洛」）**：
   - 在 `client.js` 头部引入极简河洛苍螭内联图标组件 `HeluoEmblemIcon`（仅用于向导头部，对齐 V2.2 `#003584 → #2563EB → #00D2FE` 渐变），替换原先运维感较强的盾牌 + 「企业服务初始化向导」字样，升级为「**欢迎来到河洛**」+ 右侧胶囊 `步骤 X / 3`。
2. **Step 1（企业账号登录）**：
   - 保持 3 步预览与隐私护栏文案（「全程经企业统一认证安全完成，河洛不接触、不保存你的企业账号密码」）；
   - 点击主按钮「登录企业账号」后展示加载 spinner 与兜底登录外链；OAuth 成功后自动跳入 Step 2（若账号已有有效本地网关凭证，继续保持直接跃入 Step 3，不打扰老用户）。
3. **Step 2（启用 AI 服务 · 渐进披露减负）**：
   - 计算 `hasPresetBaseUrl = Boolean((state.view?.gatewayCredential?.baseURL ?? state.view?.modelAccess?.baseURL ?? '').trim())`：
     - 若 `hasPresetBaseUrl && !state.showAdvanced` 且用户未处于修改错误修复态：将「网关地址」与「设备标签（可选）」折叠进 `<details className="fiam-advanced-details">`（「连接与设备选项（已按企业配置预置）」），上方仅以一行精致浅底只读芯片展示当前企业网关地址；
     - 若未预置地址或用户展开 `<details>`，仍渲染完整的「网关地址」「设备标签（可选）」输入框（保留已有 `'aria-label': '网关地址'` / `'个人访问凭证'` / `'设备标签'`，确保现有 `client-onboarding-behavior.test.mjs` 选择器 100% 通过！）。
   - 主焦点为「个人访问凭证」密码框（增加「显示/隐藏」切眼按钮）及醒目次级引导链接/按钮「前往企业 AI 网关创建凭证 ↗」。
   - **保留并发护栏**：`saving` 或 `writeState !== 'idle'` 时继续禁用主按钮、禁用「稍后配置」、阻止 `Esc` 关闭，且保存成功后立即清空 `state.keyValue` 与刷新模型目录。
4. **Step 3（默认模型闭环 + 零空态首胜）**：
   - 从 `state.view?.modelAccess` 获取 `models` 与当前 `defaultModelId`（或以首个可用模型兜底显示）；
   - 当 `gatewayUi.configured && deriveSessionUi(state.view).ready && models.length > 0` 时：
     - 展示交互式「**确认默认企业模型**」选择列表（最多显示 `max-height: 180px` 滚动区），每个模型卡片标出名称与当前「默认使用」徽章；
     - 用户点击任意非默认模型卡片时，构建当前已启用选项映射（保留已有选项或为选中模型设 `{}`）调用 `PUT /api/forge-iam/models` 传入 `{ options, defaultModelId: model.id }`（带请求中锁 `selectingModel` 与错误提示条，不阻塞点「完成」）。
   - 底部增加轻量「**首日即可试用的场景（点击复制一句话）**」：提供 2 条高频示范提示词（研发：「梳理当前仓库结构与最近待办，先分析修改影响范围」；办公：「汇总本周重要邮件与待办清单，附上原文依据」），点击直接复制到剪贴板并提示「已复制」。
   - 主按钮文案优化为：当凭据与身份均就绪时显示「**开始使用河洛**」（保留跳过/异常态下真实文案与 `done` vs `skipped` 诚实标记判定，兼容 `client-onboarding-behavior.test.mjs` 对文案的断言——见 §8 兼容对照表）。
5. **半完成态自动续接与顶部轻条「继续配置」召回**：
   - 扩展首次加载打开判断：当 `readMarker() !== 'done' && readMarker() !== 'skipped'` 时：
     - 若 `deriveSessionUi(view).signedOut` → 打开 `Onboarding` 并停在 `step: 0`；
     - 若 `deriveSessionUi(view).ready && deriveGatewayUi(view.gatewayCredential, 'unconfigured').unconfigured` → 自动打开 `Onboarding` 并**直达 `step: 1`**（无需重复登录！）；
   - 将向导主动打开能力通过模块内轻回调/订阅（例如 `onboardingOpener` 注册器，同在 `forge-iam/client.js` 作用域内，绝不新增 `localStorage` 或跨插件全局变量）暴露给同文件的 `SignedOutBanner`：
     - 当 `SignedOutBanner` 显示 `gatewayIssue`（「尚未保存个人访问凭证…」）时，除原有提示文字外，在右侧提供「**继续配置**」按钮，点击直接原地唤起 `Onboarding` 跳至 `step: 1`。
6. **键盘流畅度**：
   - 在 `Onboarding` 的 `keydown` 监听中新增 `Enter` 处理：当 `event.key === 'Enter'` 且焦点不在 `textarea`、`<a href>`、`<summary>` 或另一 `<button>` 上，且主按钮未处于禁用状态时，自动触发 `step.onPrimary()`；同步在 `step 1` 输入框支持回车直接提交保存凭据。

---

## 7. Phase 3 演进与双端真机验收计划（Issue #585）

1. **系统级全局快捷唤起（`Option + Space` / `Alt + Space`）评估与门禁**：
   - 因需评估是否与企业内网常用输入法、安全客户端（如微信/企业 IM/IDE）热键冲突，列为 Phase 3 可选增强；实现前提为配置可开关/可自定义组合键、默认支持通过桌面壳托盘显式关闭，不默认抢占已有系统热键。
2. **双端真机启动取证与指标采集（需实机执行）**：
   - **冷/热启动感知指标**：在 Windows 10/11、银河麒麟（`linux-arm64` / `linux-x64`）与 macOS（`darwin-arm64`）实测：双击图标到 `status.html` 首帧出现时间（目标 `< 600ms`）；日常启动进工作台是否零白闪。
   - **全流程断网自愈**：断网首次启动 → 验证 `01/02` 进度条停在 `FIRST_RUN_FAILED` → 验证 Windows 右下角/macOS 右上角托盘文案准确 → 点页面「复制诊断信息」与「重新检查并启动」恢复联网后自动走完 `step=3` 进入工作台。
   - **10 人种子用户闭环 TTFV**：从首次打开向导到在工作台发出并收到第一句 AI 回复的总耗时目标 **`≤ 3 分钟`**，无一人迷路至手动设置页。

---

## 8. 失败模式、安全边界与测试兼容矩阵

| 风险 / 契约约束 | 防护设计与实施细则 | 必补与必保单元测试 |
|---|---|---|
| **`status.html` 安全审查与变异检测** | `diagnostic.test.mjs:285-295` 禁止出现 `<a`、`https?://`、`src=`、`preload`、`require(`、`innerHTML`；所有字符串只走 `.textContent` | 运行 `node services/forge-desktop/test/diagnostic.test.mjs`，确认 `statusPageProblems` 与全部变异反例通过 |
| **页内重试越权信号风险** | `did-navigate-in-page` 严格要求 `context.onStatusPage === true`、`url.protocol === 'file:'` 且精确匹配 `#heluo-retry` / `#heluo-apply-update`；`startWorkspace()` 一旦切换 `onStatusPage = false` 即永久拒收 | 在 `services/forge-desktop/test/shell.test.mjs` 新增正反两例：① 状态页触发 `#heluo-retry` 触发重试并恢复进入工作台；② `onStatusPage = false` 时触发 `#heluo-retry` 零响应 |
| **可恢复非首启失败端口残留 / 僵尸进程** | `startWorkspace()` 捕获可恢复错误进入 `status.html` 之前，必须确认 `await context.runtime?.stop()` 完成并置 `context.runtime = null`，再设 `pendingWorkspaceRetry = true` | 在 `shell.test.mjs` 模拟日常启动遇到 `PORT_CONFLICT` 与 `START_TIMEOUT`：断言窗口停留在 `status.html`、`runtime` 已停且无 `showMessageBox` 强退、点击重试后正常拉起工作台 |
| **Window Chrome 旧断言兼容性** | 新增 `backgroundColor` 与 `minWidth/minHeight` 会改变 `windowChrome()` 返回对象 | 同步更新 `services/forge-desktop/test/window-chrome.test.mjs` 并保留非 `darwin`/`win32` 平台无系统边框覆写断言 |
| **Onboarding 既有行为测试兼容** | `client-onboarding-behavior.test.mjs` 精确断言 Step 2 可通过 `'aria-label': '网关地址'` 查找、`步骤 1 / 3`–`步骤 3 / 3` 标签、`准备就绪` / `个人访问凭证已保存` / `登录完成，尚未配置凭据` 文案，以及完成按钮或跳过逻辑 | **硬规则**：即使 Step 2 将网关地址折叠进 `<details>`，DOM 中仍渲染 `<details>` 内带 `'aria-label': '网关地址'` 的 `<input>`；Step 3 保留 `准备就绪` 与 `个人访问凭证已保存` 语义锚点，主按钮点击测试兼容；同时在 `client-onboarding-behavior.test.mjs` 新增“默认模型一键切换”“已登录未配Key自动进 Step 2”“顶部轻条继续配置召回”“Enter 提交”用例 |
| **`forge-iam` 单 bundle 结构规则（CORP-DSH-ENG-003）** | `Banner → Onboarding` 召回不得引入额外全局状态或绕过单报错口；`PUT /api/forge-iam/models` 写入继续走 `hasMutationHeader` 与 `stale()` 检查 | 运行 `packages/forge-iam/test/client-structure.test.mjs`、`client-onboarding-behavior.test.mjs`、`client-managed-models.test.mjs` 及全部 `packages/forge-iam/test/*.test.mjs` |

---

## 9. 分层验收标准、验证命令与跟踪 Issue 映射

### 9.1 分阶段可判定验收标准

1. **Phase 1 完成准出**：
   - `main.mjs` + `shell.mjs` 在 `env` 读取期间不阻塞首次开窗，日常启动展示轻状态页，双模式无白闪；
   - `status.html` 支持 `step=1/2/3` 推进、分平台托盘方向提示、纯前端诊断复制、白名单 `#heluo-retry` 原地重试；可恢复非首启启动失败停留在 `status.html` 自愈；
   - `node --test services/forge-desktop/test/*.test.mjs` 全量通过，`statusPageProblems` 零违例。
2. **Phase 2 完成准出**：
   - `PUT /api/forge-iam/models` 支持显式 `defaultModelId`（向下兼容），`client-managed-models.test.mjs` 新增正反用例通过；
   - `forge-iam/client.js` 向导品牌化为「欢迎来到河洛」，Step 2 折叠预置项、Step 3 支持原地切换默认企业模型与首日提示词复制、支持半完成态续接与轻条「继续配置」召回、支持 `Enter` 快捷键；
   - `node --test packages/forge-iam/test/*.test.mjs` 全量通过。
3. **Phase 3 完成准出**：
   - 完成双端冷/热启动、浅深外观、断网自愈、默认模型闭环实机录屏与 10 人内测 TTFV（`≤ 3 分钟`）取证。

### 9.2 标准离线校验命令

```sh
pnpm check:docs
pnpm check:repo
pnpm check:version
node --test services/forge-desktop/test/*.test.mjs
node --test packages/forge-iam/test/*.test.mjs
git diff --check
```

### 9.3 跟踪 Issue 映射

| 阶段 | 范围 | GitHub Issue | 当前状态 |
|---|---|---|---|
| **总跟踪（Epic）** | `CORP-DSH-PLAN-033` 端到端启动闭环与 UX/UI 升级 | [issue #582](https://github.com/hrygo/heluo-forge/issues/582) | 追踪中 |
| **Phase 1（P1）** | 桌面壳秒现、零白闪、真实 3 阶段推进与页内原地自愈 | [issue #583](https://github.com/hrygo/heluo-forge/issues/583) | 计划就绪 |
| **Phase 2（P2）** | 应用内欢迎向导品牌化、渐进披露、默认模型闭环与续接 | [issue #584](https://github.com/hrygo/heluo-forge/issues/584) | 计划就绪 |
| **Phase 3（P3）** | 零空态首胜、全局快捷键评估与双端真机取证 | [issue #585](https://github.com/hrygo/heluo-forge/issues/585) | 计划就绪 |
