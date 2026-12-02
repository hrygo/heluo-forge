# 河洛 App 启动用户旅程闭环与启动 UX/UI 深度优化实施方案

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-PLAN-033 |
| 文档名称 | 河洛 App 启动用户旅程闭环与启动 UX/UI 深度优化实施方案 |
| 版本 | V0.2.0 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | 平台组（Agent 代拟） |
| 负责 | 平台组 |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-02 |
| 门禁 | P1 桌面壳秒开、零白闪与原地自愈 → P2 向导品牌化与默认模型闭环 → P3 快捷唤起与双端真机验收 |

> 编制依据：2026-12-01 核验仓库现状并经 2026-12-02 对抗式设计及源码对照审查复核（`services/forge-desktop/src/{main,shell,window-chrome,diagnostic,first-run,lifecycle}.mjs`、`services/forge-desktop/resources/status.html`、`packages/forge-iam/client.js`、`packages/forge-iam/src/{routes,service,managed-models}.mjs`、`packages/forge-brand/client.js` 及对应测试套件）与 2025–2026 年桌面端 AI 应用启动与首次启用最佳实践调研。**未验项**：Electron 实机冷/热启动耗时、浅/深双模式渲染零白闪、企业内网 OAuth + 强制更新联调与 10 人内测 TTFV 均待对应门禁在真机环境取证，本方案落盘不构成生产就绪声明。
>
> 关联文档：[桌面端成套打包工作计划](2026-11-19-desktop-bundle-packaging.md)（CORP-DSH-PLAN-026）、[IAM 快速启动与迭代实施方案](2026-11-23-iam-fast-launch-and-iteration.md)（CORP-DSH-PLAN-025）、[河洛品牌影响力与用户接受度升级方案](2026-12-01-brand-influence-and-adoption-upgrade.md)（CORP-DSH-PLAN-032）、[桌面壳详细设计](../design/services/desktop-shell.md)、[企业身份与网关详细设计](../design/plugins/forge-iam.md)、[DSH 插件高阶规范](../engineering/dsh-plugin-conventions.md)。

---

## 1. 结论与核心架构决策

本方案聚焦「**用户从双击河洛桌面图标到发出第一句高质量 AI 指令**」的端到端启动旅程闭环与首屏 UX/UI 视觉格调升级，采用以下四项核心架构决策：

1. **桌面壳秒现与零白闪启动（Phase 1）**：取消启动前对 `environmentForChildren()`（最长 15s 超时）的同步阻塞，改为**先开窗渲染带主题底色的启动壳页面、再并行准备子进程环境与企业初始化**；日常非首次启动改为展示轻量无步进启动态（`state=starting`），并在 `windowChrome()` 中按系统浅/深主题注入窗口与视图 `backgroundColor`，消除黑盒干等与暗色模式白闪。
2. **零额外 preload 的受限原地自愈通道（Phase 1）**：严守 [desktop-shell.md](../design/services/desktop-shell.md) 与 `services/forge-desktop/test/diagnostic.test.mjs` 的无 Node / 无 `preload` / 无外链隔离边界；仅在 `context.onStatusPage === true` 时，通过 `WebContentsView` 的 `did-navigate-in-page` 事件识别经 `pathToFileURL(resolve(options.statusPage))` 校验的同页本地 hash 信号（`#heluo-retry` 与 `#heluo-apply-update`，触发后立即通过 `history.replaceState` 归位防止重复点击失效），在界面内直接完成重试初始化、重新拉起本机工作台或触发/安装待处理强制更新；诊断信息由纯前端 `navigator.clipboard.writeText(...)`（带 `try/catch` 兜底提示）一键复制。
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

> 对应模块：`services/forge-desktop/src/{main,shell,window-chrome}.mjs`、`services/forge-desktop/resources/status.html`、单元测试及增量同步 [desktop-shell.md](../design/services/desktop-shell.md)（§4、§7、§8）。

### 5.1 立即开窗、非阻塞环境装配与退出竞态收敛（`main.mjs` & `shell.mjs`）

- **现状**：`main.mjs`（L111-L145）先 `await environmentForChildren()` 再调用 `startShell(...)`，且 `exec` / `scriptExec` / `pnpmStore` / `spawnProfile` 在建窗前就闭包捕获静态 `env`。
- **改造**：保持 `main.mjs` 中 `environmentForChildren()` 函数实现不变，将其作为可选异步工厂 `resolveEnv: environmentForChildren`（同时保留原有同步 `env` 参数兼容现有单测）传入 `startShell(electron, options)`：
  - **同步判定首启与先开窗**：`firstRunNeeded(...)` 仅检查 `markerPath` 与 `assetsCandidates`，**不依赖 `env`**。`boot()` 先执行快速本地检查 `options.preflight?.()` 并同步计算 `needed = firstRunNeeded(...)`，随后立即 `openWindow()`、`createTray()` 并按 `needed` 直接调用 `showStatus({ state: needed ? 'initializing' : 'starting', platform, ...(needed ? { step: '1' } : {}) })`，彻底避免日常 `!needed` 启动闪现 3 步初始化矩阵。
  - **共享幂等 `ensureEnv()` 与动态引用**：在 `shell.mjs` 内维护按实例缓存的 `ensureEnv()`，同时供 `boot()`、`retryFirstRun()` 与 `retryWorkspaceStart()` 调用，保证重试链路即使首轮 `resolveEnv()` 失败或跳过也能补齐完整 `resolvedEnv`；同步改造 `main.mjs` 内 `exec`、`scriptExec`、`pnpmStore`、`spawnProfile` 工厂在调用期动态读取已解析的 `resolvedEnv`。
  - **全异步点退出防竞态守卫**：在 `boot()`、`performFirstRun()`、`startWorkspace()`、`retryFirstRun()`、`retryWorkspaceStart()` 的**每一个 `await` 之后**（尤其是 `startWorkspace()` 中 `await checkBeforeWorkspace()` 返回后，防止 `context.quitting === true` 时返回 `null` 仍继续 `spawn` 子进程）均显式检查 `if (context.quitting) return { started: false, code: 'STOPPED' }`；同步加固 `present()` 仅在 `!context.quitting && context.window && !context.window.isDestroyed()` 时执行聚焦/展示。
  - **向后兼容**：保持现有直接传 `options.env` 的所有单元测试 `fakeElectron` 调用签名 100% 向后兼容。

### 5.2 零白闪双模式 Window Chrome（`window-chrome.mjs` & `shell.mjs`）

在 [window-chrome.mjs](../../services/forge-desktop/src/window-chrome.mjs) 中：
1. 定义主题背景令牌常量：
   - 浅色底 `#F4F8FC`、浅色窗控文字 `#0E2A52`
   - 暗色底 `#090E1A`、暗色窗控文字 `#F1F5F9`
   - 最小窗口尺寸 `MIN_WINDOW_WIDTH = 960`、`MIN_WINDOW_HEIGHT = 640`
2. 更新 `titleBarOverlayOptions({ dark })`：`symbolColor` 调整为 `#F1F5F9`（暗色）与 `#0E2A52`（浅色），`color` 保持 `'#00000000'`。
3. 在 `windowChrome({ platform, dark })` 返回的 `window` 对象中为全平台增加 `backgroundColor: dark ? '#090E1A' : '#F4F8FC'`（以及 `minWidth: 960, minHeight: 640`）；同步更新 `window-chrome.test.mjs` 断言（详见 §8）。
4. 在 `shell.mjs` `openWindow()` 与系统主题变化监听中：
   - 构造 `BrowserWindow` 时显式携带 `backgroundColor`；
   - 创建 `WebContentsView` 后同步调用 `content.setBackgroundColor?.(chrome.window.backgroundColor)`（使用可选链，保持轻量 test stub 兼容）；
   - 将 `electron.nativeTheme.on('updated', ...)` 移至 `if (chrome.frameless)` 分支**之外**，使 Linux 等非无边框平台也能在系统切换浅/深主题时更新 `window.setBackgroundColor?.(nextBg)` 与 `content.setBackgroundColor?.(nextBg)`；仅 `window.setTitleBarOverlay?.(...)` 保留 `platform === 'win32'` 门控。

### 5.3 实时阶段推进与日常启动轻状态（`shell.mjs` & `status.html`）

1. **新增无刷新阶段推进与首帧竞赛保护 `updateStatusStep(step)`**（`shell.mjs`）：
   - `showStatus(query)` 在首次初始化态统一附带 `platform` 与 `step: '1'`，日常复用启动（`!needed`）则直接传入 `state: 'starting'` 与 `platform`。
   - 在 `context` 上记录 `context.statusStep`：每次调用 `updateStatusStep(step)` 先更新 `context.statusStep = Number(step)`，再于 `context.onStatusPage === true` 时通过 `content.webContents.executeJavaScript?.(\`window.__heluoSetStep?.(${context.statusStep})\`)?.catch?.(() => {})` 更新；同时在 `showStatus()` 的 `loadFile(...).then(...)` 回调中，若 `context.onStatusPage && context.statusStep != null` 则再重放一次 `window.__heluoSetStep?.(context.statusStep)`，消除异步 `loadFile` 尚未完成前早发步骤指令被吞掉的竞态。
   - 仅当 `needed === true` 时在 `performFirstRun()` 进入前推进 `updateStatusStep(1)` → `loadInstaller` / `initializeProfile` 前推进 `updateStatusStep(2)` → 进入 `startWorkspace()` 前推进 `updateStatusStep(3)`；日常 `!needed` 路径保持纯净微呼吸 `state=starting`，不触发 `updateStatusStep(3)`。
2. **`status.html` 启动体验与视觉精修**（严格满足 [diagnostic.test.mjs#statusPageProblems (L285-L295)](../../services/forge-desktop/test/diagnostic.test.mjs) 规则）：
   - 支持三种呈现状态：`state=initializing`（首次 3 步准备，展示 `.progress` 进度矩阵：已完成步显示 `✓` + 实心主题边框，当前步 `.is-active` 带柔和流光）、`state=starting`（日常启动：隐藏 3 步块，居中展示苍螭徽标 + 「正在启动河洛工作台」 + 极细 `2px` 流光条 `role="progressbar"`）、`state=failed`（排障卡片）。
   - **安全红线**：`statusPageProblems` 正则（`/<a\b|https?:\/\/|<script[^>]*\bsrc=|preload|require\(/u`）**同时扫描 HTML 注释**；因此文件全文（含注释）严禁出现 `<a`、任何 `http://`/`https://`、`<script src=`、`preload`、`require(`、`innerHTML`/`outerHTML`/`document.write`；所有动态文本（含错误码、`reason`、`remedy`、`log`、`actions` 文案）严格只使用 `.textContent`。

### 5.4 原地自愈闭环与可恢复非首启失败收敛（`shell.mjs` & `status.html`）

1. **零 `preload` 原地重试/更新信号通道**：
   - 在 `shell.mjs` 的 `openWindow()` 中新增 `content.webContents.on('did-navigate-in-page', (_event, url) => ...)` 监听：
     - **严格四重门控**：① `context.onStatusPage === true`；② `URL` 解析成功且 `parsed.protocol === 'file:'`；③ 与 `pathToFileURL(resolve(options.statusPage))` 比对通过（`parsed.origin === expected.origin && parsed.pathname === expected.pathname` 或 `resolve(fileURLToPath(parsed)) === resolve(options.statusPage)`，兼容 Windows 盘符与中文路径）且 `!context.quitting`；④ 仅认白名单 hash：
       - `#heluo-retry`：按优先级分发——若 `context.pendingRetry` 为真调用 `retryFirstRun()`；否则若 `context.pendingWorkspaceRetry` 为真调用 `retryWorkspaceStart()`；否则若 `context.updateForce && !context.updateReady` 调用 `retryUpdateCheckAndDownload()`；
       - `#heluo-apply-update`：仅当 `context.updateReady === true` 时调用 `applyPendingUpdate()`。
     - **来源卫生与切换失效**：`showStatus()` 展示状态页前必须清空 `context.trustedOrigin = null`；一旦 `startWorkspace()` 成功进入工作台将 `context.onStatusPage = false` 后，工作台任何 `in-page` 跳转均被立即忽略。
     - 同步更新 `shell.test.mjs` 内 `fakeElectron` 测试桩支持 `did-navigate-in-page` 与 `pathToFileURL(options.statusPage)` 路径校验，并补充正反单测。
2. **`status.html` 页内自愈操作区、重复触发修复与全部 updater 路由**：
   - **重复点击 hash 归位**：页内点击主按钮设置 `location.hash = targetHash` 后**立即调用 `history.replaceState(null, '', location.pathname + location.search)`**，避免浏览器因 hash 未变化跳过后续 `did-navigate-in-page`。
   - **底部操作行（默认 `hidden`，`state === 'failed'` 时按需显示）**：
     - 主按钮 `<button id="retry-btn" type="button">`：默认文案「重新检查并启动」，触发 `#heluo-retry`；当 URL query 为 `action=apply-update` 时显示「安装更新并重启」并触发 `#heluo-apply-update`；当 `action=retry-update` 时显示「重试下载更新」并触发 `#heluo-retry`；当 `retryable=0` 时隐藏主按钮（仅保留诊断复制）。
     - **全部 4 处更新器 `showStatus` 传参收口**（`shell.mjs`）：① `checkBeforeWorkspace` 进行中下载态（L234）显式传 `retryable: '0'`；② 更新下载失败态（L252）传 `action: 'retry-update'`；③ `UPDATE_APPLY_FAILED`（L264 与 L291，此时 `context.updateReady === true`）传 `action: 'apply-update'`；④ `retryUpdateCheckAndDownload()`（L273）增加重入互斥锁，在 `'error'` 分支显式刷新失败页，若远端已撤销强制更新（`idle` 或 `force === false`）则直接转入 `startWorkspace()`，避免用户被永久困在状态页。
     - 次按钮 `<button id="copy-diag-btn" type="button">`：「复制诊断信息」，在 `try/catch` 中调用 `window.navigator?.clipboard?.writeText(...)` 复制纯文本诊断块（错误码 + 原因 + 处理建议 + 日志路径），成功 2 秒内临时变为「已复制 ✓」，无剪贴板权限或异常时临时提示「复制失败，请手动复制上方日志路径」。
   - **修复托盘方向文案**：根据 `query.get('platform')` 动态渲染 `.steps` 第一条/第二条文案：
     - `darwin`：「屏幕右上角菜单栏中的河洛图标」
     - `win32`：「屏幕右下角系统托盘（若被隐藏请先展开 `^` 箭头）中的河洛图标」
     - 其他桌面（如银河麒麟 / Linux）：「系统托盘中的河洛图标」
3. **统一可恢复非首启启动失败体验（`shell.mjs` `boot()` 与 `retryWorkspaceStart()`）**：
   - 将可恢复运行前阶段错误集合定义为明确常量 `RETRYABLE_WORKSPACE_CODES = new Set(['START_TIMEOUT', 'EXITED_BEFORE_READY', 'PORT_CONFLICT', 'SPAWN_FAILED', 'LAUNCH_URL_INVALID', 'LAUNCH_URL_REJECTED'])`（**显式剔除 `STOPPED` 与 `STOPPING`**，防止主动退出时被误判为可重试错误重新开窗）。
   - `startWorkspace()` 在 `catch (error)` 中严格按如下 **4 步顺序** 收口：
     1. **先判退出**：`if (context.quitting) return { started: false, code: error?.code ?? 'STOPPED' };`
     2. **有界停机等待**：执行 `const stopped = await Promise.race([context.runtime?.stop?.().then(() => true, () => false) ?? Promise.resolve(true), timeout(options.failureStopWaitMs ?? 5_000).then(() => false)])`，避免挂死子进程无限卡住恢复路径；
     3. **先采样失败信息再清引用**：在 `context.runtime = null` **之前** 调用 `showFailure(error)`，确保 `showFailure` 能完整采集 `context.runtime.snapshot()`（退出码与 `stdout/stderr` 尾部）；
     4. **清引用并决定可重试或兜底**：执行 `context.runtime = null`；仅当 `stopped === true` 时设置 `context.pendingWorkspaceRetry = true` 并停留在 `status.html` 返回 `{ started: false, code, retryable: true }`；若 `!stopped`（旧进程仍占端口 `30810`），严禁暴露重试按钮，直接落入 `report(error)` 兜底。
   - 托盘菜单同步展示「重新启动工作台」，点击页内或托盘按钮触发 `retryWorkspaceStart()`（串行互斥锁防连点）；不可恢复致命错误（如 `EMBEDDED_RUNTIME_MISSING`、`preflight` 失败等）保留 `report()` 兜底退出流程。

---

## 6. Phase 2 详细设计：欢迎向导品牌化与默认模型闭环（Issue #584）

> 对应模块：`packages/forge-iam/src/{routes,service,managed-models}.mjs`、`packages/forge-iam/client.js` 及单测。

### 6.1 后端默认模型原子指定扩展（向下兼容）

实测核验真实 4 层调用链 [routes.mjs (L495-L505)](../../packages/forge-iam/src/routes.mjs) → [service.mjs (L369-L373)](../../packages/forge-iam/src/service.mjs) → [managed-models.mjs (L1767 / L1947 / L1967)](../../packages/forge-iam/src/managed-models.mjs)（`runtime.updateModelOptions` 第 2 参为 `settings`，**并非 `src/index.mjs`**）：
1. **`routes.mjs`（L499）**：校验可选 `body?.defaultModelId`，并向服务层传入 `service.updateModelOptions(body?.options, { defaultModelId: body?.defaultModelId })`；**仅当 `body?.options === undefined` 且 `body?.defaultModelId === undefined` 时才回退 `options = {}`**，避免仅传 `{ defaultModelId }` 时清空已启用模型。
2. **`service.mjs`（L369）**：扩展 `async updateModelOptions(nextOptions, extra)`，通过 `gateway.withModelSettings((settings) => runtime.updateModelOptions(nextOptions, settings, extra))` **保持 `settings` 占据第 2 参并将 `extra` 作为独立第 3 参透传**。
3. **`managed-models.mjs`（L1967 / L1947 / L1767）**：同步将 `updateModelOptions(nextOptions = undefined, settings = iam.captureModelSettings?.(), extra = {})` → `queueSettings(applyOptions, nextOptions, settings, extra)` → `applyOptions(nextOptions, settings, extra)` 三处签名对齐；当 `nextOptions === undefined && typeof extra?.defaultModelId === 'string'` 时，在 `applyOptions` 内克隆现有 `{ ...modelOptions }`（并在 `extra.defaultModelId` 属于 `rawModels` 且支持流式时补标启用）而不是按 `{}` 全量清空。
4. **严格合法性过滤与原子同步**：若传入的 `defaultModelId` 不存在或不属于流式模型导致被过滤，绝不静默写入非法 ID，保持回落到安全已启用默认模型，并通过既有 `persistSelection(...)`、`stale()` 身份/epoch 检查与 `await syncHostDefault()` 完成同步。

### 6.2 前端欢迎向导 UX/UI 全面升级（`packages/forge-iam/client.js`）

严格遵循 `packages/forge-iam/client.js` 既有单文件结构、`fiam-*` 样式体系与 `CORP-DSH-ENG-003` 单报错解析口、`client-structure.test.mjs` 约束与防重复提交不变量：

1. **品牌视觉升级与 Stepper 网格修正（「欢迎来到河洛」）**：
   - 在 `client.js` 头部引入极简河洛苍螭内联图标组件 `HeluoEmblemIcon`（仅用于向导头部，对齐 V2.2 `#003584 → #2563EB → #00D2FE` 渐变），替换原先运维感较强的盾牌 + 「企业服务初始化向导」字样，升级为「**欢迎来到河洛**」+ 右侧胶囊 `步骤 X / 3`。
   - 同步修复 `.fiam-onboarding-stepper`（`client.js:885`）由 `grid-template-columns: repeat(4, 1fr)` 改为 `repeat(3, 1fr)`，消除 3 步条目下多余第 4 列的右侧留白偏移。
2. **Step 1（企业账号登录）**：
   - 保持 3 步预览与隐私护栏文案（「全程经企业统一认证安全完成，河洛不接触、不保存你的企业账号密码」）；
   - 点击主按钮「登录企业账号」后展示加载 spinner 与兜底登录外链；OAuth 成功后自动跳入 Step 2（若账号已有有效本地网关凭证，继续保持直接跃入 Step 3，不打扰老用户）。
3. **Step 2（启用 AI 服务 · 渐进披露与 `addressAuthoritative` 权威约束）**：
   - 严守 `issue #226` 与 `client-managed-models.test.mjs` 的 `gatewayUi.addressAuthoritative` 权威不变量：
     - 当 `gatewayUi.addressAuthoritative === true`（企业配置权威锁定网关地址）时，**绝不渲染可编辑的 `<input aria-label="网关地址">`**，仅在受控 `<details open={state.showAdvanced} onToggle={...}>` 内以只读展示呈现当前企业网关地址；
     - 仅当 `!gatewayUi.addressAuthoritative` 时在受控 `<details>` 内渲染可编辑的「网关地址」输入框；若未预置有效 `baseURL` 则自动展开 `<details>`。
   - **遵守 `client-structure.test.mjs`**：绝不直接读取原始 `view.state` / `modelAccess.state` / `gatewayCredential.state`，绝不使用 `if (code === '...')` 分支（URL 类错误自动展开 `<details>` 须通过 `ERROR_NOTICE` 映射的声明式字段驱动），也不直接读写原生 `localStorage`。
   - 主焦点为「个人访问凭证」密码框（增加「显示/隐藏」切眼按钮）及醒目次级引导链接/按钮「前往企业 AI 网关创建凭证 ↗」。
   - **保留并发护栏**：`saving` 或 `writeState !== 'idle'` 时继续禁用主按钮、禁用「稍后配置」、阻止 `Esc` 关闭，且保存成功后立即清空 `state.keyValue` 与刷新模型目录。
4. **Step 3（默认模型闭环 + 零空态首胜）**：
   - 从 `state.view?.modelAccess` 获取 `models` 与当前 `defaultModelId`（或以首个可用模型兜底显示）；
   - 当 `deriveModelUi(state.view).ready && gatewayUi.configured && deriveSessionUi(state.view).ready && models.length > 0` 时：
     - 展示交互式「**确认默认企业模型**」选择列表（最多显示 `max-height: 180px` 滚动区），每个模型卡片标出名称与当前「默认使用」徽章；
     - 用户点击任意非默认模型卡片时，**完整保留既有 `state.view?.modelAccess?.modelOptions`** 并附带 `defaultModelId: model.id` 调用 `PUT /api/forge-iam/models`；响应回写前必须通过 `isCurrent()`、`viewBarrier`、`!closingRef.current` 与 `live.current` 四重守卫，并在局部保留 `selectingModel` 锁与错误提示（不阻塞「完成」）。
   - 底部增加轻量「**首日即可试用的场景（点击复制一句话）**」：提供 2 条高频示范提示词（研发：「梳理当前仓库结构与最近待办，先分析修改影响范围」；办公：「汇总本周重要邮件与待办清单，附上原文依据」），在 `try/catch` 中调用 `navigator.clipboard?.writeText(...)`，成功提示「已复制」，失败/不可用时温和降级提示手动选中复制。
   - 主按钮文案优化为：当凭据与身份均就绪时显示「**开始使用河洛**」（保留跳过/异常态下真实文案与 `done` vs `skipped` 诚实标记判定，兼容 `client-onboarding-behavior.test.mjs` 断言——见 §8）。
5. **半完成态自动续接、安全重开生命周期与顶部轻条「继续配置」召回**：
   - **修复 `closingRef.current` / `state.closing` 永久锁死与 `state.view` 过期缺陷**（`client.js:5450-5580`）：
     - 引入 `openGenerationRef` 计数；在 `close(marker)` 中**仅当 `deriveSessionUi(sessionRef.current.view).authenticating` 为真时**才调用 `POST /api/forge-iam/cancel`（避免已完成登录态下关闭触发冗余取消或重开竞态）；在 `finally` 中无条件重置 `closingRef.current = false` 与 `closing: false`，并仅在 `openGenerationRef.current === gen` 时提交 `open: false`。
     - 在 `noteSessionView`（`client.js:5525`）中始终同步刷新 `latestViewRef.current`（即使当前 `!current.open`），确保经 `SignedOutBanner` 或 `Panel` 登录后重开向导永远拿到最新会话视图。
     - 新增 `openAtStep(step, viewOverride)`：递增 `openGenerationRef.current`、重置 `closingRef.current = false`、`closing: false`、`notice: null`、`keyValue: ''`，并用 `viewOverride ?? latestViewRef.current` 切入指定步骤。
   - **自动续接判定**：当 `readMarker() !== 'done' && readMarker() !== 'skipped'` 时：
     - 若 `deriveSessionUi(view).signedOut` → 打开 `Onboarding` 并停在 `step: 0`；
     - 若 `deriveSessionUi(view).ready && deriveGatewayUi(view.gatewayCredential, 'unconfigured').unconfigured` → 自动打开 `Onboarding` 并直达 `step: 1`。
   - **模块内集合式召回注册**：同文件内使用模块级 `Set` 维护活跃 `onboardingOpener`（在 `Onboarding` 的 `useEffect` 中注册并于清理函数注销，绝不新增 `localStorage` 或跨插件全局变量）；`SignedOutBanner` 显示 `gatewayIssue` 且集合中存在活跃回调时，在右侧渲染「**继续配置**」按钮，点击直接调用 `openAtStep(1, view)`。
6. **键盘流畅度（防陈旧闭包与中文 IME 保护）**：
   - 使用每轮渲染同步更新的 `primaryActionRef.current = { disabled, run: step.onPrimary }`，使 `Onboarding` 的 `keydown` 监听始终调用最新状态的 `run()`（修复原 `useEffect` 依赖缺失导致的 `state.keyValue === ''` 陈旧闭包 bug）。
   - `Enter` 处理前必须依次过滤：① `event.isComposing || event.keyCode === 229`（防止中文输入法候选确认误触提交）；② `event.target?.closest?.('textarea, a[href], summary, button, select, [role="button"]')`；③ `!primaryActionRef.current?.disabled`。

---

## 7. Phase 3 演进与双端真机验收计划（Issue #585）

1. **零空态首胜引导（已随 Phase 2 Step 3 同步落地）**：
   - 在 `packages/forge-iam/client.js` Step 3 嵌入 2 条首日示范提示词卡片（研发 / 办公），支持一键复制与剪贴板不可用时的温和降级提示，并已在 `client-onboarding-behavior.test.mjs` 完成单测覆盖。
2. **系统级全局快捷唤起（`Option + Space` / `Alt + Space`）内网冲突评估与门禁结论**：
   - **评估结论**：**本期不默认注册系统级全局快捷键**。若后续 10 人内测明确提出全局唤起诉求，须满足三项硬前置：① 默认关闭，由用户在「设置」或托盘菜单显式开启；② 支持自定义组合键且注册失败时静默降级、不阻塞启动；③ 提供托盘一键禁用开关。

| 平台 | 候选热键 | 企业内网高发冲突对象 | 冲突风险 | 评估结论 |
|---|---|---|---|---|
| **Windows 10/11** | `Alt + Space` | 系统窗口菜单（Win32 原生）、PowerToys Run、部分内网安全/IM 快捷唤起 | **高**（直接劫持系统窗口菜单） | **禁用**，不可作为默认值 |
| **macOS** | `Option + Space` | 搜狗/微信/系统中文输入法切换、Raycast / Alfred / uTools、IDE 快捷命令 | **中高**（与中文输入法及效率工具高频冲突） | 不默认抢占，仅作可选自定义项 |
| **银河麒麟（Linux）** | `Alt + Space` / `Super + Space` | UKUI 窗口菜单、Fcitx / IBus 输入法切换 | **高**（桌面环境原生占用） | **禁用**，不可作为默认值 |

3. **双端真机启动取证与指标采集清单（`待实机执行`，严禁伪造取证数据）**：

| 序号 | 验收项 | 目标平台 | 判定标准 | 当前状态 |
|---|---|---|---|---|
| UAT-1 | 首次冷启动首帧感知与零白闪 | Windows 10/11、银河麒麟（`linux-arm64`/`linux-x64`）、macOS（`darwin-arm64`） | 双击图标 `< 600ms` 出现 `status.html` 品牌态，浅/深外观切换全程零白闪、无窗口尺寸跳变 | 待实机执行 |
| UAT-2 | 日常热启动轻量化 | Windows / 银河麒麟 / macOS | 日常启动展示无 3 步进度条的轻量 `state=starting` 页并平滑切入工作台 | 待实机执行 |
| UAT-3 | 断网首次启动与页内原地自愈 | Windows / macOS | 断网停在 `FIRST_RUN_FAILED`；托盘指引方向符合平台（Windows 右下角 / macOS 右上角）；复制诊断信息有效；恢复联网后点「重新检查并启动」走完 `step=3` 进工作台 | 待实机执行 |
| UAT-4 | 应用内欢迎向导与默认模型闭环 | 任一已连内网实机 | 「欢迎来到河洛」3 步向导完成登录 → 凭据 → Step 3 切换默认企业模型 → 复制首日示范提示词并收到首句回复 | 待实机执行 |
| UAT-5 | 10 人种子用户 TTFV 内测 | 企业内网真实用户 | 从首次打开向导到收到第一句 AI 回复的总耗时 **`≤ 3 分钟`**，无一人迷路至手动设置页 | 待实机执行 |

---

## 8. 失败模式、安全边界与测试兼容矩阵

| 风险 / 契约约束 | 防护设计与实施细则 | 必补与必保单元测试 |
|---|---|---|
| **`status.html` 安全审查与注释扫描** | `diagnostic.test.mjs:285-295` 的 `statusPageProblems` 正则（`/<a\b\|https?:\/\/\|<script[^>]*\bsrc=\|preload\|require\(/u`）**连 HTML 注释一并扫描**；全文含注释严禁命中，所有文本只走 `.textContent`，剪贴板复制加 `try/catch` 降级 | 运行 `node services/forge-desktop/test/diagnostic.test.mjs`，确认 `statusPageProblems` 与全部变异反例通过 |
| **页内重试越权信号、重复点击与更新器路由** | `did-navigate-in-page` 使用 `pathToFileURL(resolve(options.statusPage))` 校验源路径（兼容 Windows/中文路径），`showStatus()` 清空 `trustedOrigin`，`onStatusPage = false` 后永久拒收；`status.html` 设 hash 后立即 `history.replaceState` 归位；4 处更新器调用按状态显式传入 `retryable: '0'`、`action: 'retry-update'` 或 `action: 'apply-update'`，`retryUpdateCheckAndDownload()` 带重入锁并支持强制更新解除后恢复进工作台 | 在 `services/forge-desktop/test/shell.test.mjs` 新增正反用例：① 状态页连续触发 `#heluo-retry` 与 `#heluo-apply-update`；② `onStatusPage = false` 时触发 `#heluo-retry` 零响应；③ 全部 4 处更新器状态转换与解除后进工作台 |
| **可恢复失败与 `quit()` 退出竞态 / 日志保留** | `RETRYABLE_WORKSPACE_CODES` 剔除 `STOPPED`/`STOPPING`；`catch` 严格按「① `quitting` 返回 → ② 有界 `Promise.race([runtime.stop(), failureStopWaitMs])` → ③ `showFailure(error)` 采集 `runtime.snapshot()` → ④ 置 `context.runtime = null`（超时挂死则落入 `report()`）」执行；`boot()` / `startWorkspace()` 每次 `await`（含 `checkBeforeWorkspace()` 后）判 `quitting`，`present()` 判窗未销毁 | 在 `shell.test.mjs` 模拟 `PORT_CONFLICT`、`START_TIMEOUT`（含 `stop()` 超时分支）、`runtime.start()` 中途 `quit()` 与 `!needed` 日常启动：同步更新 `shell.test.mjs`（L1012）`focusCount` 预期（`2` → `3`），验证日志留存与无退出重开窗 |
| **Window Chrome 与全平台主题同步** | 新增 `backgroundColor` 与 `minWidth/minHeight` 会改变 `windowChrome()` 返回结构；`nativeTheme.on('updated')` 须移至 `if (chrome.frameless)` 之外（仅 `setTitleBarOverlay` 限 `win32`） | 同步更新 `services/forge-desktop/test/window-chrome.test.mjs` 与 `shell.test.mjs` Linux/macOS/Windows 主题切换测试 |
| **Onboarding 重开生命周期、`Enter` 与 `Banner` 召回** | `openGenerationRef` + 仅 `authenticating` 时调 `cancel` + `finally` 重置 `closingRef`/`closing` + `noteSessionView` 更新 `latestViewRef` + 模块级 `Set` 注册/卸载 `onboardingOpener`；`primaryActionRef` 防 `Enter` 陈旧闭包并加 `event.isComposing \|\| event.keyCode === 229` 中文 IME 保护 | 在 `packages/forge-iam/test/support/client-panel.mjs` 扩展双组件同挂能力，在 `client-onboarding-behavior.test.mjs` 新增「关闭后由轻条重开不锁死且拿最新 view」「中文 IME 组词 `Enter` 不误提交」「有输入时 `Enter` 提交正确 `keyValue`」用例 |
| **`addressAuthoritative`、`updateModelOptions` 签名与结构合规** | Step 2 遵循 `issue #226`：`gatewayUi.addressAuthoritative === true` 时 `<details>` 内仅渲染只读网关地址（不渲染可编辑 `<input aria-label="网关地址">`）；遵守 `client-structure.test.mjs`（禁用原始 `.state` 读取与 `if (code === '...')` 分支）；后端保持 `updateModelOptions(nextOptions, settings, extra)` 3 参传递并在仅改 `defaultModelId` 时保留现有启用模型；Stepper 改为 `repeat(3, 1fr)` | 运行 `packages/forge-iam/test/client-structure.test.mjs`、`client-onboarding-behavior.test.mjs`（验证 `步骤 1 / 3`–`3 / 3`、`准备就绪`、`个人访问凭证已保存` 与模型切换防覆盖）、`client-managed-models.test.mjs`（含 `addressAuthoritative` 与 3 参 `defaultModelId`） |

---

## 9. 分层验收标准、验证命令与跟踪 Issue 映射

### 9.1 分阶段可判定验收标准

1. **Phase 1 完成准出**：
   - `main.mjs` + `shell.mjs` 在 `env` 读取期间不阻塞首次开窗，日常启动直接展示轻量无步进状态页，双模式（含 Linux）无白闪与退出竞态；
   - `status.html` 支持 `step=1/2/3` 异步防丢步推进、分平台托盘方向提示、纯前端带降级诊断复制、可重复点击的 `#heluo-retry` / `#heluo-apply-update` 原地自愈；可恢复非首启启动失败停留在 `status.html` 自愈且完整保留失败日志；
   - 增量同步 [desktop-shell.md](../design/services/desktop-shell.md)（§4、§7、§8）；
   - `node --test services/forge-desktop/test/*.test.mjs` 全量通过，`statusPageProblems` 零违例。
2. **Phase 2 完成准出**：
   - `PUT /api/forge-iam/models` 经 `routes → service → managed-models` 3 参契约支持显式 `defaultModelId` 且不清空既有已启用模型，`client-managed-models.test.mjs` 新增正反用例通过；
   - `forge-iam/client.js` 向导品牌化为「欢迎来到河洛」（3 列 Stepper），Step 2 按 `addressAuthoritative` 合规折叠预置项、Step 3 支持原地切换默认企业模型与首日提示词复制、支持半完成态续接与轻条「继续配置」安全重开召回、支持防陈旧闭包与防 IME 误触的 `Enter` 快捷键；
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
| **总跟踪（Epic）** | `CORP-DSH-PLAN-033` 端到端启动闭环与 UX/UI 升级 | [issue #582](https://github.com/hrygo/heluo-forge/issues/582) | 实施中（离线代码与单测就绪，待实机取证） |
| **Phase 1（P1）** | 桌面壳秒现、零白闪、真实 3 阶段推进与页内原地自愈 | [issue #583](https://github.com/hrygo/heluo-forge/issues/583) | 已实现并完成离线单测 |
| **Phase 2（P2）** | 应用内欢迎向导品牌化、渐进披露、默认模型闭环与续接 | [issue #584](https://github.com/hrygo/heluo-forge/issues/584) | 已实现并完成离线单测 |
| **Phase 3（P3）** | 零空态首胜、全局快捷键评估与双端真机取证 | [issue #585](https://github.com/hrygo/heluo-forge/issues/585) | 首胜引导与快捷键评估已完成，双端真机取证待实机执行 |

---

## 10. 审查复核修订记录（V0.1.0 → V0.2.0）

针对 `V0.1.0` 开展对抗式设计与仓库源码逐行对照审查（实测核验 `shell.mjs`、`main.mjs`、`window-chrome.mjs`、`diagnostic.test.mjs`、`routes.mjs`、`service.mjs`、`managed-models.mjs`、`client.js` 与 `client-structure.test.mjs`），识别并闭环全部 **11 项缺陷**（4 CRITICAL / 4 HIGH / 2 MEDIUM / 1 LOW）：

| 编号 | 严重级别 | 原方案缺陷（经源码实测确认） | `V0.2.0` 闭环位置 |
|---|---|---|---|
| R-01 | CRITICAL | `Onboarding` 的 `closingRef.current` / `state.closing` 关闭后永不复位，且 `noteSessionView` 在关闭态丢更新，轻条召回重开将永久锁死 | §6.2 第 5 项、§8 |
| R-02 | CRITICAL | `Onboarding` `keydown` `Enter` 闭包缺失 `keyValue`/`baseURL` 等依赖且缺中文 IME `isComposing`/`229` 守卫 | §6.2 第 6 项、§8 |
| R-03 | CRITICAL | `service.mjs:369` → `managed-models.mjs:1947` 第 2 参实为 `settings` 而非 `src/index.mjs`；只传 `{ defaultModelId }` 时 `options ?? {}` 会清空已启用模型 | §6.1、§6.2 第 4 项、§8 |
| R-04 | CRITICAL | 重复设 `location.hash` 不触发 `did-navigate-in-page`；`shell.mjs` L234/L252/L264/L291 更新器状态缺显式 `retryable`/`action` 且 `retryUpdateCheckAndDownload` 缺锁与恢复路径 | §1 第 2 项、§5.4 第 2 项、§8 |
| R-05 | HIGH | 先清 `context.runtime = null` 会丢失 `runtime.snapshot()` 失败日志；`runtime.stop()` 无超时界限；`RETRYABLE_WORKSPACE_CODES` 含 `STOPPED`/`STOPPING` 导致退出时重开窗 | §5.4 第 3 项、§8 |
| R-06 | HIGH | 未在开窗前同步判定 `firstRunNeeded` 导致日常闪 3 步；`main.mjs` 闭包早读 `env`、`retry*` 缺 `ensureEnv()`、`checkBeforeWorkspace()` 后缺 `quitting` 检查与 `present()` 防销毁检查 | §5.1、§8 |
| R-07 | HIGH | `did-navigate-in-page` 缺少 `pathToFileURL` 盘符/中文路径比对及 `showStatus()` 对 `trustedOrigin` 清零 | §5.4 第 1 项、§8 |
| R-08 | HIGH | Step 2 若强制渲染可编辑「网关地址」输入框会破坏 `issue #226` 的 `addressAuthoritative` 约束，且 `if (code === '...')` 会被 `client-structure.test.mjs` 拦截 | §6.2 第 3 项、§8 |
| R-09 | MEDIUM | 异步 `loadFile` 未完成前 `updateStatusStep` 会丢失步骤；`nativeTheme` 监听被困在 `if (chrome.frameless)` 内；`!needed` 日常路径使 `shell.test.mjs:1012` `focusCount` 由 `2` 变 `3` | §5.2、§5.3、§8 |
| R-10 | MEDIUM | `status.html` 与 Step 3 剪贴板写入缺少 `try/catch` 降级；`statusPageProblems` 扫描注释；`.fiam-onboarding-stepper` 原 `repeat(4, 1fr)` 存在第 4 空列 | §5.3、§5.4、§6.2、§8 |
| R-11 | LOW | `docs/design/services/desktop-shell.md` §4 / §7 / §8 与无白闪先开窗方案存在设计文档漂移，需在 Phase 1 同步 | §5 导语、§9.1 |
