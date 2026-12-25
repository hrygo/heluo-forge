# 小原办公启动旅程与员工体验实施方案

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-PLAN-033 |
| 文档名称 | 小原办公启动旅程与员工体验实施方案 |
| 版本 | V0.8.1 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | 平台组（Agent 代拟） |
| 负责 | 平台组 |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-25 |
| 门禁 | P1 桌面壳秒开、零白闪与原地自愈 → P2 向导品牌化与企业模型首选项 → P3 Windows/macOS 桌面壳和企业环境取证 |

> 编制依据：2026-12-01 核验仓库现状并经 2026-12-02 对抗式设计及源码对照审查复核（`services/forge-desktop/src/{main,shell,window-chrome,diagnostic,first-run,lifecycle}.mjs`、`services/forge-desktop/resources/status.html`、`packages/forge-core-iam/client.js`、`packages/forge-core-iam/src/{routes,service,managed-models}.mjs`、`packages/forge-core-brand/client.js` 及对应测试套件）与 2025–2026 年桌面端 AI 应用启动与首次启用最佳实践调研。**未验项**：Electron 实机冷/热启动耗时、浅/深双模式渲染零白闪、企业内网 OAuth + 强制更新联调与 10 人内测 TTFV 均待对应门禁在真机环境取证，本方案落盘不构成生产就绪声明。
>
> 关联文档：[产品品牌与员工体验规范](../architecture/product-brand-and-employee-experience.md)（CORP-DSH-ARCH-007）、[桌面端成套打包工作计划](2026-11-19-desktop-bundle-packaging.md)（CORP-DSH-PLAN-026）、[IAM 快速启动与迭代实施方案](2026-11-23-iam-fast-launch-and-iteration.md)（CORP-DSH-PLAN-025）、[河洛品牌影响力与用户接受度升级方案](2026-12-01-brand-influence-and-adoption-upgrade.md)（CORP-DSH-PLAN-032）、[桌面壳详细设计](../design/services/desktop-shell.md)、[企业身份与网关详细设计](../design/plugins/forge-iam.md)、[DSH 插件高阶规范](../engineering/dsh-plugin-conventions.md)。

---

## 1. 结论与核心架构决策

本方案聚焦「**用户从双击小原办公桌面图标到发出第一条任务**」的端到端启动旅程闭环与首屏 UX/UI 视觉格调升级，采用以下四项核心架构决策：

1. **桌面壳秒现与零白闪启动（Phase 1）**：取消启动前对 `environmentForChildren()`（最长 15s 超时）的同步阻塞，改为**先开窗渲染带主题底色的启动壳页面、再并行准备子进程环境与企业初始化**；日常非首次启动改为展示轻量无步进启动态（`state=starting`），并在 `windowChrome()` 中按系统浅/深主题注入窗口与视图 `backgroundColor`，消除黑盒干等与暗色模式白闪。
2. **零额外 preload 的受限原地自愈通道（Phase 1）**：严守 [desktop-shell.md](../design/services/desktop-shell.md) 与 `services/forge-desktop/test/diagnostic.test.mjs` 的无 Node / 无 `preload` / 无外链隔离边界；仅在 `context.onStatusPage === true` 时，通过 `WebContentsView` 的 `did-navigate-in-page` 事件识别经 `pathToFileURL(resolve(options.statusPage))` 校验的同页本地 hash 信号（`#heluo-retry` 与 `#heluo-apply-update`，触发后立即通过 `history.replaceState` 归位防止重复点击失效），在界面内直接完成重试初始化、重新拉起本机工作台或触发/安装待处理强制更新；诊断信息由纯前端 `navigator.clipboard.writeText(...)`（带 `try/catch` 兜底提示）一键复制。
3. **企业模型首选项在欢迎向导第 3 步完成设置（Phase 2）**。小原办公欢迎向导显示并允许切换当前账号的企业模型首选项。接口 `PUT /api/forge-iam/models` 向下兼容地接受可选 `defaultModelId`。向导支持按当前配置状态续接、从「继续配置」入口唤回，以及复制首日任务提示词。发起新对话时，用户在 DSH 宿主选择模型。
4. **工程底线不可突破**：不修改、不 fork DeepSeek Harness（DSH）宿主本体；不向工作台内容页暴露任何 Electron IPC 或文件读写特权；不简化或绕过现有 `enforce` 安全护栏、`stale()` 并发守卫与显式错误码契约。

一期桌面壳面向 Windows 与 Apple Silicon macOS。银河麒麟一期使用本机 Web，麒麟 Electron 安装包属于条件演进。浏览器独立窗口和启动器另按品牌试点清单取证。[需求基线 §2.1](../requirements/requirements-baseline.md#21-一期范围) · [麒麟实机核验单](../assets/pilot/kylin-web-app-polish-checklist.md)

> 2026-12-09 裁决（[#826](https://github.com/hrygo/heluo-forge/issues/826)）：产品仅以带壳桌面应用发布。银河麒麟改为与 Windows、macOS 同源的桌面壳 deb（x86_64 与 aarch64），本机 Web 与启动器退出范围，上段「一期本机 Web」的安排不再执行；范围以[需求基线 §2](../requirements/requirements-baseline.md#21-一期范围) 为准。下文涉及麒麟 Web 与启动器的用例和取证项随之作废，其余桌面壳用例不变。

---

<a id="11-小原员工入口统一实施方案"></a>

### 1.1 小原办公员工入口统一实施方案

跨入口称谓与欢迎语按[产品品牌与员工体验规范 §2](../architecture/product-brand-and-employee-experience.md#2-命名与文案)执行，首次启用与交付验收分别见该规范[§4](../architecture/product-brand-and-employee-experience.md#4-首次启用与恢复)和[§5](../architecture/product-brand-and-employee-experience.md#5-交付兼容与验收)。2026-12-02 负责人要求在 [PR #588](https://github.com/hrygo/heluo-forge/pull/588) 内形成方案并实施，范围为入口名称与首次使用体验。负责人确认正式产品名为「小原办公 / XiaoYuan Work」，中文锁标以大字「小原」配小字「办公」；首次欢迎和会话中的 AI 助手称「小原」。下表记录实施范围、目标端验证及企业私版工作。

[钉钉悟空使用入口](https://wukong.dingtalk.com/docs/quick-start/entry-points/)与 [Atlassian Rovo 使用指南](https://support.atlassian.com/rovo/docs/use-rovo-as-a-rovo-standard-user/)在独立应用和消息入口沿用助手名。[Apple 命名指南](https://developer.apple.com/videos/play/wwdc2026/290/)建议用实际语句检验称谓，并确保跨入口一致。小原 IP 交付稿提供了工作台首页、欢迎招手动效和按任务组织的卡片。桌面首胜沿用任务卡片，以简短任务文案引导员工开始，不承诺未接通的会议室、通讯录或请假办理。

| 阶段 | 实施范围 | 判据 |
|---|---|---|
| PR #588 · 员工显示名 | `forge-brand` 接管侧栏、网页标题、Web 清单和安装名；`forge-iam` 使用助手「小原」的首次欢迎语、首日任务和登录回执；`forge-desktop` 与员工包同步启动、恢复、退出和安装文案 | 从员工包指引、打开程序、登录到首次任务，全程能用「小原办公」定位；授权与恢复用例持续通过 |
| PR #588 · 安装兼容 | 更新 Windows 快捷方式与安装列表、macOS 应用展示元数据和条件性 Linux 制品的桌面入口，安装身份和数据位置按系统规范 §5 保留 | 打包配置测试分别断言显示名与升级身份。在 Windows/macOS 成品上按现行平台交付路径验证版本更换、配置保留、启动与卸载。Windows 异版本先卸载再安装，见[成套打包计划 §4.3](2026-11-19-desktop-bundle-packaging.md#43-p2-壳工程核心实现与-windows-x64-打包g2)。原地覆盖升级另取证 |
| PR #588 · 首次启用恢复 | 向导按宿主状态处理退出、重新登录、账号切换和凭证失效。剪贴板不可用时可手动复制当前授权链接 | 确认变化后定位到当前缺项；旧模型保存结果保持原绑定。授权结束后清除手动复制入口 |
| PR #588 · 小原办公品牌接入 | 工程使用 V2.6.0 已登记资产（基于 2K 全画幅母版 `小原Work_2K_full.png` 派生的主图标、微雕双模式锁标/字标及小原家族 7 个产品子品牌）验证品牌位、工作台、首次欢迎、桌面状态和安装图标。更换素材由品牌团队交付 | 依据[产品品牌与员工体验规范 §3](../architecture/product-brand-and-employee-experience.md#3-视觉与资产)核对资产摘要、用途与包体一致性，核对主图标与 32 px 欢迎图清晰呈现角色与待办卡片，在成品和浏览器安装入口验证显示 |
| 企业分发 · 形象 | 授权的私版制品提供小原静态形象和欢迎动效；接在应用内首次欢迎位置，默认展示静态标识，首次显示且允许动画时以 24 fps 播放招手段 `frame_000` 至 `frame_075`，结束后显示静态形象。动效文件仅进入获授权的私版制品，交付原始视频留在素材源 | 无素材、加载失败、开启减少动态效果或再次进入时，直接使用静态标识；另验浅色、深色和原始动效来源 |
| 企业联调 · 消息入口 | 企业 IM 接通后使用「小原办公」入口，会话中的助手称「小原」，按实际授权呈现可交办的任务及结果 | 员工能分别在电脑和 IM 中无提示找到「小原办公」并发起已有权限的任务 |

私版素材由企业打包人员从已授权交付稿导出，使用透明 WebP 静态形象及单次欢迎序列，通过私版插件的同源静态资源接缝加载。分发前核验资源来源、文件摘要、浅深主题和动效降级。启动状态页保留无外链、无预加载桥接的隔离方式，动效位于企业应用内容页。私版静态资源映射与打包闭包在该阶段验证。

离线验收使用 `pnpm check`、`git diff --check` 与敏感扫描签名验证。实机按 §9.1 跑首次启动、日常启动、出错后重试、账号回调和首轮对话。回退显示层提交即可恢复旧称谓，沿用既有安装身份和员工数据。企业资源、真实 IAM 和跨端入口由对应试点取证。NSIS 原生向导页眉按 electron-builder 的 `productName` 显示。

隔离桌面验收（2026-12-02，macOS 27.0.1 arm64，Electron 44.7.0，本地测试包 `v0.0.592`）。从测试 `.app` 打开，显示小原办公首启进度。预占本机端口触发 `PORT_CONFLICT`，释放后点击「重新检查并启动」进入工作台。使用独立 DSH 配置和凭证目录，通过环回模拟 IAM 完成授权回调，在向导录入合成凭证、保存首选企业模型。在宿主新对话选择该模型，发出「写通知」示例并收到模拟网关的流式回复。桌面离线用例覆盖环境解析后识别 profile 缺失，以及工作台加载失败保留备份、原页重试成功后再轮换。Windows 成品、macOS 签名 DMG 的安装与升级、断网情形及企业试点按 §7 取证。

历史本地证据（2026-12-02，Node 24.21.0，当时显示名为「小原」）：浏览器实测了首启、日常启动与错误页的「小原」标题。macOS 隔离最小包的 Finder 显示名为「小原.app」。Electron 44.7.0 在同一隔离目录下复测，包名及 `userData` 路径前后一致。完整 DMG 与 NSIS 仍按成品门禁验证。两个 DSH `0.2.2-rc.5` 宿主探针在 PR 原始 HEAD 和本变更后均复现同样的 12 项探针失败，各为 18/30，含 1 项阻塞。该宿主探针结果单独保留，员工端变更以模块测试和目标终端取证判定。

---

## 2. 2025–2026 桌面端启动最佳实践调研与对标

2026-12-01 调研记录将 Cursor、Raycast、Linear 与企业 AI 助手的公开资料对照实施前基线。

| 维度 | 2025–2026 对标观察 | 2026-12-01 实施前基线 |
|---|---|---|
| **1. 首帧响应与防白闪** | 启动窗口预设与 OS 一致的 `backgroundColor` 与 `show: false`；超过 `400ms` 的冷启动立即呈现无边框品牌启动壳 | 先等待 `loginShell` 与内嵌 `dsh` 启动再首次露面；未设置窗口 `backgroundColor` 导致暗底切屏偶发白闪 |
| **2. 向导合并与 3 步上限** | 环境检查/拉起静默并入启动动画，首次上手向导严格控制在 ≤ 3 步（登录 → 授权启用 → 默认能力确认） | 桌面壳显示 3 步初始化条，进界面后再弹「企业服务初始化向导」3 步弹窗，用户主观感知 6 步 |
| **3. 渐进披露（Progressive Disclosure）** | 管理员已预置的连接 URL、默认推荐模型、可选设备名全部自动折叠，首屏只暴露单焦点动作 | 第 2 步将网关地址、个人访问凭证、设备标签三栏平铺；已预置参数仍占据主视觉焦点 |
| **4. 原地排障自愈** | 故障卡片自带主操作按钮（「重试」「复制诊断」），不迫使员工寻找系统托盘二级菜单 | 失败后只给出文本指引「点击屏幕右上角托盘图标」，Windows 托盘位于右下角且无页内操作按钮 |
| **5. 零空态首胜（TTFV 最小化）** | 向导完成态即确认可用默认模型并展示 2–3 条可点击/复制的首日示范，10 秒内进入首次有效对话 | 第 3 步模型仅展示为静态只读徽章，提示用户自行前往「设置 → 企业模型」调整，随后落入空白会话 |

---

## 3. 现状代码实测诊断（10 处断点）

本节保留 2026-12-01 的实施前诊断。图中称谓与源码行号对应当时的工作区，当前实施和验证状态见 [§1.1](#11-小原办公员工入口统一实施方案)。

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
3. **向导第 3 步未闭环默认模型选择**（[packages/forge-core-iam/client.js:5368-5378 (L5368-L5378)](../../packages/forge-core-iam/client.js)、[5649 (L5649)](../../packages/forge-core-iam/client.js)）：后端 [managed-models.mjs:1967 (L1967)](../../packages/forge-core-iam/src/managed-models.mjs) 虽已提供模型选项与默认模型能力，但向导 Step 3 仅将模型渲染为不可点击的 `<span>` 标签并把默认模型选择推给“设置 → 企业模型”。
4. **失败页缺少原地自愈按钮且提示方向错误**（[services/forge-desktop/resources/status.html:133-135 (L133-L135)](../../services/forge-desktop/resources/status.html)、[services/forge-desktop/src/shell.mjs:340-378 (L340-L378)](../../services/forge-desktop/src/shell.mjs)）：
   - `status.html` 固定提示“点击屏幕右上角托盘图标”，对 Windows（右下角）与部分 Linux 桌面造成误导；且没有页面内的「立即重试」或「一键复制诊断信息」按钮；
   - 非首启运行前失败（如 `PORT_CONFLICT`、`START_TIMEOUT`、`EXITED_BEFORE_READY`）在 `boot()` 中因 `!needed` 直接抛出并落入 `report()`，弹出原生 `dialog.showMessageBox` 后强制退出 `app.quit()`，无法就地排查重试。
5. **登录成功但未配凭据时向导不再续接**（[packages/forge-core-iam/client.js:5504 (L5504)](../../packages/forge-core-iam/client.js)、[5157-5165 (L5157-L5165)](../../packages/forge-core-iam/client.js)）：若员工在 Step 1 登录完去网关生成 Key 期间重启或关窗，下次启动因 `deriveSessionUi(view).signedOut === false` 向导不再弹出；且 `SignedOutBanner` 针对 `gatewayIssue` 仅显示纯文本，无一键呼出向导继续按钮。

### P1 级（视觉与认知断层）

6. **暗色模式白闪与非精密色窗控按钮**（[services/forge-desktop/src/window-chrome.mjs:15-61 (L15-L61)](../../services/forge-desktop/src/window-chrome.mjs)、[shell.mjs:392-405 (L392-L405)](../../services/forge-desktop/src/shell.mjs)）：`BrowserWindow` 与 `WebContentsView` 未配置随主题变化的 `backgroundColor`，且无 `minWidth` / `minHeight` 下限；`titleBarOverlayOptions` 颜色 `#f2f2f2 / #1a1a1a` 未对齐河洛 V2.2 色板。
7. **假进度条停滞**（[services/forge-desktop/src/shell.mjs:306 (L306)](../../services/forge-desktop/src/shell.mjs)、[334 (L334)](../../services/forge-desktop/src/shell.mjs)）：仅在进入初始化时加载一次 `state=initializing`，之后阶段变化（环境核验 → 企业能力装配 → 启动工作台）从未向页面推进 `step=2`、`step=3`。
8. **应用内向导命名与视觉身份降格**（[packages/forge-core-iam/client.js:5697-5703 (L5697-L5703)](../../packages/forge-core-iam/client.js)）：向导卡片抬头为通用运维感「企业服务初始化向导」，缺少「河洛」主品牌名称与苍螭视觉符号呼应。
9. **Step 2 表单过载**（[packages/forge-core-iam/client.js:5381-5418 (L5381-L5418)](../../packages/forge-core-iam/client.js)）：即使企业版已通过 `config` 预置网关地址，依然作为第一个输入框平铺，且与可选“设备标签”混排。

### P2 级（微交互与首日收口细节）

10. **键盘优先与凭证显隐缺失**：向导未支持 `Enter` 快捷触发当前步骤主按钮；密码框无显隐切换；完成页直接收起，无首日高频指令衔接。

---

## 4. 目标态端到端用户旅程设计

平台入口、模块交接、启用状态、失败续接和首项任务判据见[小原办公员工启用与首项任务旅程设计](../design/employee-activation-journey.md)（CORP-DSH-DESIGN-030）。§5–§8 落实桌面壳、向导和目标终端的实现与验证。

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
3. 在 `windowChrome({ platform, dark })` 返回的 `window` 对象中为全平台增加 `backgroundColor: dark ? '#090E1A' : '#F4F8FC'`（默认最小尺寸为 `960×640`，可用工作区更小时同步收窄初始与最小窗口尺寸）；同步更新 `window-chrome.test.mjs` 断言（详见 §8）。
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
   - 支持三种呈现状态：`state=initializing`（首次 3 步准备，展示 `.progress` 进度矩阵：已完成步显示 `✓` + 实心主题边框，当前步 `.is-active` 带柔和流光）、`state=starting`（日常启动：隐藏 3 步块，居中展示小原办公主图标与「正在启动小原办公」 + 极细 `2px` 流光条 `role="progressbar"`）、`state=failed`（排障卡片）。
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
     - 壳根据当前状态向本地状态页主框架提供一个操作。企业配置失败显示「重试企业配置」，工作台已停机显示「重新检查并启动」，更新下载失败显示「重试下载更新」，更新可安装时展示与安装形态匹配的主操作，见 [§7.5](#75-桌面应用升级交接与验收)。没有可用操作时隐藏主按钮。
     - **全部 4 处更新器 `showStatus` 传参收口**（`shell.mjs`）：① `checkBeforeWorkspace` 进行中下载态（L234）省略 `action`；② 更新下载失败态（L252）传 `action: 'retry-update'`；③ `UPDATE_APPLY_FAILED`（L264 与 L291，此时 `context.updateReady === true`）传 `action: 'apply-update'`；④ `retryUpdateCheckAndDownload()`（L273）增加重入互斥锁，在 `'error'` 分支显式刷新失败页，若远端已撤销强制更新（`idle` 或 `force === false`），工作台使用本次检查结果继续启动。首装期间请求退出时立即显示「配置正在收尾」，桌面程序保留现有单实例锁直到安装结束。再次启动唤回原窗口，安装成功先写完成标记再退出，失败则留待下次恢复。
     - 次按钮 `<button id="copy-diag-btn" type="button">`：「复制诊断信息」，在 `try/catch` 中调用 `window.navigator?.clipboard?.writeText(...)` 复制纯文本诊断块（错误码 + 原因 + 处理建议 + 日志路径，以及当次页内「一键诊断」结果与建议），成功 2 秒内临时变为「已复制 ✓」，剪贴板写入被拒时，页面选中同一份诊断摘要并提示按 ⌘C 或 Ctrl+C 复制。
     - **失败态信息分层与专用形象（已落地）**：失败页改用 256px 专用小原失败变体（`brand/xiaoyuan-failed.png`，常态为 `brand/xiaoyuan.png`），默认首屏仅保留形象、标题、一句话原因摘要与操作行（主重试、「一键诊断」次按钮、文字型「复制诊断信息」）；错误码、安装器原因/处理/日志与平台托盘提示默认收起于 `<details id="more">`（点击展开）。点击「一键诊断」通过 `#heluo-diagnose` 触发主进程 `iam-probe.mjs` 依次检测域名解析、端口连通与 IAM 服务响应，结果通过 `window.__heluoSetDiagnosis` 渲染并记入 `first-run.log`。
   - **托盘方向文案**：根据 `query.get('platform')` 动态渲染详细信息内的托盘指引文案：
     - `darwin`：「屏幕右上角菜单栏中的小原办公图标」
     - `win32`：「屏幕右下角系统托盘（若被隐藏请先展开 `^` 箭头）中的小原办公图标」
     - 其他桌面壳构建目标：「系统托盘中的小原办公图标」
3. **统一可恢复非首启启动失败体验（`shell.mjs` `boot()` 与 `retryWorkspaceStart()`）**：
   - 将可恢复运行前阶段错误集合定义为明确常量 `RETRYABLE_WORKSPACE_CODES = new Set(['START_TIMEOUT', 'EXITED_BEFORE_READY', 'PORT_CONFLICT', 'SPAWN_FAILED', 'LAUNCH_URL_INVALID', 'LAUNCH_URL_REJECTED'])`（**显式剔除 `STOPPED` 与 `STOPPING`**，防止主动退出时被误判为可重试错误重新开窗）。
   - `startWorkspace()` 在 `catch (error)` 中严格按如下 **4 步顺序** 收口：
     1. **先判退出**：`if (context.quitting) return { started: false, code: error?.code ?? 'STOPPED' };`
     2. **等待本次停机结果**。启动失败后最多等待一个 `failureStopWaitMs` 窗口，默认 5 秒。
     3. **记录服务诊断**。记录错误码、退出状态及经过脱敏的输出尾部，采样时保留对应的运行时引用。
     4. **按结果提供下一步**。可恢复错误且已确认停机时，清除引用并开放工作台重试。停机超时或失败时，保留运行时引用，直接提示错误并退出。首次配置刚刚完成时也遵循这条规则。
   - 托盘菜单同步展示「重新启动工作台」，点击页内或托盘按钮触发 `retryWorkspaceStart()`（串行互斥锁防连点）；不可恢复致命错误（如 `EMBEDDED_RUNTIME_MISSING`、`preflight` 失败等）保留 `report()` 兜底退出流程。

---

## 6. Phase 2 详细设计：欢迎向导品牌化与默认模型闭环（Issue #584）

> 对应模块：`packages/forge-core-iam/src/{routes,service,managed-models}.mjs`、`packages/forge-core-iam/client.js` 及单测。本节原有标题中的「默认模型」指企业模型首选项。首次完成向导时用首选项初始化尚未选择模型的空白对话，保留已有选择，见 [IAM 详细设计 §7.6.2](../design/plugins/forge-iam.md#762-新会话默认模型)。

### 6.1 后端默认模型原子指定扩展（向下兼容）

实测核验真实 4 层调用链 [routes.mjs (L495-L505)](../../packages/forge-core-iam/src/routes.mjs) → [service.mjs (L369-L373)](../../packages/forge-core-iam/src/service.mjs) → [managed-models.mjs (L1767 / L1947 / L1967)](../../packages/forge-core-iam/src/managed-models.mjs)（`runtime.updateModelOptions` 第 2 参为 `settings`，**并非 `src/index.mjs`**）：
1. **`routes.mjs`（L499）**：校验可选 `body?.defaultModelId`，并向服务层传入 `service.updateModelOptions(body?.options, { defaultModelId: body?.defaultModelId })`；**仅当 `body?.options === undefined` 且 `body?.defaultModelId === undefined` 时才回退 `options = {}`**，避免仅传 `{ defaultModelId }` 时清空已启用模型。
2. **`service.mjs`（L369）**：扩展 `async updateModelOptions(nextOptions, extra)`，通过 `gateway.withModelSettings((settings) => runtime.updateModelOptions(nextOptions, settings, extra))` **保持 `settings` 占据第 2 参并将 `extra` 作为独立第 3 参透传**。
3. **`managed-models.mjs`（L1967 / L1947 / L1767）**：同步将 `updateModelOptions(nextOptions = undefined, settings = iam.captureModelSettings?.(), extra = {})` → `queueSettings(applyOptions, nextOptions, settings, extra)` → `applyOptions(nextOptions, settings, extra)` 三处签名对齐；当 `nextOptions === undefined && typeof extra?.defaultModelId === 'string'` 时，在 `applyOptions` 内克隆现有 `{ ...modelOptions }`（并在 `extra.defaultModelId` 属于 `rawModels` 且支持流式时补标启用）而不是按 `{}` 全量清空。
4. **严格合法性过滤与原子同步**：若传入的 `defaultModelId` 不存在或不属于流式模型导致被过滤，绝不静默写入非法 ID，整笔请求返回 `400 IAM_REQUEST_INVALID`，原启用集与首选项保持有效。请求体与显式提交的 `options` 均须为 JSON 对象，空请求对象保留清空启用集的既有语义。同时提交启用集与首选项时，集合须包含指定的模型。合法写入经 `persistSelection(...)` 与既有身份、代际检查持久化；`syncHostDefault()` 按 ADR-20 只读观察宿主新对话的选择。

### 6.2 前端欢迎向导 UX/UI 全面升级（`packages/forge-core-iam/client.js`）

严格遵循 `packages/forge-core-iam/client.js` 既有单文件结构、`fiam-*` 样式体系与 `CORP-DSH-ENG-003` 单报错解析口、`client-structure.test.mjs` 约束与防重复提交不变量：

1. **品牌视觉升级与 Stepper 网格修正（「你好，我是小原，你的 AI 助手。」）**：
   - 向导头部用随包同源 32 px PNG 显示定稿小原角色图标，同时显示「**你好，我是小原，你的 AI 助手。**」与步骤进度。登录回执使用大字「小原」配小字「办公」的文字锁标，并以「返回小原办公」指引回到应用。回执页不加载外部图像。
   - 同步修复 `.fiam-onboarding-stepper`（`client.js:885`）由 `grid-template-columns: repeat(4, 1fr)` 改为 `repeat(3, 1fr)`，消除 3 步条目下多余第 4 列的右侧留白偏移。
2. **Step 1（企业账号登录）**：
   - 保持 3 步预览与隐私护栏文案（「全程经企业统一认证安全完成，小原办公不接触、不保存你的企业账号密码。」）；
   - 点击主按钮「登录企业账号」后展示加载 spinner 与兜底登录外链；OAuth 成功后自动跳入 Step 2（若账号已有有效本地网关凭证，继续保持直接跃入 Step 3，不打扰老用户）。
3. **Step 2（启用 AI 服务 · 渐进披露与 `addressAuthoritative` 权威约束）**：
   - 严守 `issue #226` 与 `client-managed-models.test.mjs` 的 `gatewayUi.addressAuthoritative` 权威不变量：
     - 当 `gatewayUi.addressAuthoritative === true`（企业配置权威锁定网关地址）时，**绝不渲染可编辑的 `<input aria-label="网关地址">`**，仅在受控 `<details open={state.showAdvanced} onToggle={...}>` 内以只读展示呈现当前企业网关地址；
     - 保存时把录入凭据所对应的预置地址随请求交给 Host 核对。配置已经变化时，用户须核对新地址并重新输入凭据。
     - 允许自定义地址时，在受控 `<details>` 内显示「网关地址」输入框。缺少有效预置地址时自动展开。
   - **遵守 `client-structure.test.mjs`**：由视图适配器读取会话、模型和网关状态，按声明式错误映射展开地址或提示重新录入，向导标记通过既有存储接口读写。
   - 主焦点为「个人访问凭证」密码框（增加「显示/隐藏」切眼按钮）及醒目次级引导链接/按钮「前往企业 AI 网关创建凭证 ↗」。
   - **保留并发护栏**：`saving` 或 `writeState !== 'idle'` 时继续禁用主按钮、禁用「稍后配置」、阻止 `Esc` 关闭，且保存成功后立即清空 `state.keyValue` 与刷新模型目录。
4. **第 3 步（企业模型首选项与首日示例）**：
   - 向导从当前 Host 视图读取企业模型目录和 `modelAccess.defaultModelId`。该字段是当前账号在企业启用集中的首选项。新对话使用的模型由用户在 DSH 宿主中选择，见 ADR-20。
   - 向导先按点击时的登录代次、账号、网关地址和凭据代次为 `defaultModelId` 领票，再提交 `{ defaultModelId, attemptId }`。Host 校验票据并在串行设置事务中合并启用集。未使用向导票据的既有调用方仍可只提交 `{ defaultModelId }`。目录就绪且首选模型仍在目录中、已启用并支持流式时，向导才可完成。Host 明确返回持久化失败时允许重试。回执不明时暂停提交，按本次保存票据核对宿主处理结果。已保存且与当前模型目录一致时可完成，未受理的票据关闭后可重新选择；主动跳过单独记录。
   - 底部提供「**首日任务示例（点击复制）**」：提供 2 条高频示范提示词（「写通知」「整理待办」，提示词自带示例文本），在 `try/catch` 中调用 `navigator.clipboard?.writeText(...)`，成功提示「已复制」，失败/不可用时温和降级提示手动选中复制。
   - 主按钮文案优化为：当身份、凭据与首选企业模型均就绪时显示「**开始使用小原办公**」（保留跳过/异常态下真实文案与 `done` vs `skipped` 诚实标记判定，兼容 `client-onboarding-behavior.test.mjs` 断言——见 §8）。
5. **半完成态自动续接、安全重开生命周期与顶部轻条「继续配置」召回**：
   - **修复 `closingRef.current` / `state.closing` 永久锁死与 `state.view` 过期缺陷**（`client.js:5450-5580`）：
     - 引入 `openGenerationRef` 计数；在 `close(marker)` 中显式跳过沿用登录取消流程，正常完成直接记录进度；在 `finally` 中无条件重置 `closingRef.current = false` 与 `closing: false`，并仅在 `openGenerationRef.current === gen` 时提交 `open: false`。
     - 即使窗口已关闭，向导仍订阅共享会话视图。重新打开时按自己已观测的账号和网关状态决定当前步骤。
     - 召回时清空旧凭据草稿并递增打开代次。尚未收到会话视图时，先通过共享通道向宿主核对。
   - **自动续接判定**：当 `readMarker() !== 'done' && readMarker() !== 'skipped'` 时：
     - 若 `deriveSessionUi(view).signedOut` → 打开 `Onboarding` 并停在 `step: 0`；
     - 若 `deriveSessionUi(view).ready && deriveGatewayUi(view.gatewayCredential, 'unconfigured').unconfigured` → 自动打开 `Onboarding` 并直达 `step: 1`；
     - 若身份就绪且凭据已配置，首选企业模型仍未就绪 → 直接进入第 3 步。
   - **顶部轻条召回**。向导挂载时注册回调，卸载时注销。凭据需要配置、模型需要选择或保存结果待核对时，横幅提供「继续配置」。点击只唤起向导，由向导依据当前会话决定步骤。
6. **键盘流畅度（防陈旧闭包与中文 IME 保护）**。系统判据见[产品品牌与员工体验规范 §4](../architecture/product-brand-and-employee-experience.md#4-首次启用与恢复)。
   - 向导键盘主操作与当前可见按钮保持相同的动作和禁用条件，使用当前已提交的输入。
   - `Enter` 处理前必须依次过滤：① `event.isComposing || event.keyCode === 229`（防止中文输入法候选确认误触提交）；② 交互控件保留自身键盘操作，凭据输入框支持回车提交；③ `!primaryActionRef.current?.disabled`。

---

## 7. Phase 3 演进与双端真机验收计划（Issue #585）

1. **零空态首胜引导（已随 Phase 2 Step 3 同步落地）**：
   - 在 `packages/forge-core-iam/client.js` Step 3 嵌入 2 条首日示范提示词卡片（研发 / 办公），支持一键复制与剪贴板不可用时的温和降级提示，并已在 `client-onboarding-behavior.test.mjs` 完成单测覆盖。
2. **系统级全局快捷唤起（`Option + Space` / `Alt + Space`）内网冲突评估与门禁结论**：
   - 本期保持全局快捷唤起关闭。后续是否实现取决于 10 人内测反馈。启用、配置和冲突处理遵循[产品品牌与员工体验规范 §4](../architecture/product-brand-and-employee-experience.md#4-首次启用与恢复)，下表保留候选键评估。

| 平台 | 候选热键 | 企业内网高发冲突对象 | 冲突风险 | 评估结论 |
|---|---|---|---|---|
| **Windows 10/11** | `Alt + Space` | 系统窗口菜单（Win32 原生）、PowerToys Run、部分内网安全/IM 快捷唤起 | **高**（直接劫持系统窗口菜单） | **禁用**，不可作为默认值 |
| **macOS** | `Option + Space` | 搜狗/微信/系统中文输入法切换、Raycast / Alfred / uTools、IDE 快捷命令 | **中高**（与中文输入法及效率工具高频冲突） | 不默认抢占，仅作可选自定义项 |
| **银河麒麟（Linux）** | `Alt + Space` / `Super + Space` | UKUI 窗口菜单、Fcitx / IBus 输入法切换 | **高**（桌面环境原生占用） | **禁用**，不可作为默认值 |

3. **真机启动取证与指标采集清单（待实机执行）**

下表的 Electron 壳用例适用于 Windows x64 和 Apple Silicon macOS。原方案列出的银河麒麟 `linux-arm64` / `linux-x64` 壳启动用例随 [PLAN-026](2026-11-19-desktop-bundle-packaging.md) 的条件演进执行。银河麒麟一期本机 Web 按独立的浏览器与启动器清单取证。2026-12-09 起麒麟同属桌面壳（见 §1 裁决说明）：壳启动用例对麒麟同样适用，浏览器与启动器清单不再执行。

| 序号 | 验收项 | 目标平台 | 判定标准 | 当前状态 |
|---|---|---|---|---|
| UAT-1 | 首次冷启动首帧感知与零白闪 | Windows 10/11 x64、macOS（`darwin-arm64`） | 双击图标 `< 600ms` 出现 `status.html` 品牌态，浅/深外观切换全程零白闪、无窗口尺寸跳变 | 待实机执行 |
| UAT-2 | 日常热启动轻量化 | Windows x64、macOS（`darwin-arm64`） | 日常启动展示无 3 步进度条的轻量 `state=starting` 页并平滑切入工作台 | 待实机执行 |
| UAT-3 | 断网首次启动与页内原地自愈 | Windows / macOS | 断网停在 `FIRST_RUN_FAILED`；展示小原失败形象与折叠详情（默认收起）；展开后托盘指引符合平台（Windows 右下角 / macOS 右上角）；「一键诊断」准确指出 DNS/TCP/HTTP 阻塞环节；复制诊断信息有效；恢复联网后点「重试企业配置」，确认推进到 `step=3` 并进入工作台 | 代码与离线/渲染核验已落地；真实 IAM 不可达与实机 Electron 待取证 |
| UAT-4 | 应用内欢迎向导、企业模型首选项与首次对话 | 任一已连内网的目标终端 | 确认核对欢迎语「你好，我是小原，你的 AI 助手。」及三步向导。完成登录与凭据配置，在第 3 步切换并保存企业模型首选项。在 DSH 宿主选择可用模型，从向导复制或在新会话选择首日示例，确认后发送并收到首句回复 | 待企业环境执行 |
| UAT-5 | 10 人种子用户 TTFV 内测 | 企业内网真实用户 | 从首次打开向导到收到第一句 AI 回复的总耗时 **`≤ 3 分钟`**，无一人迷路至手动设置页 | 待实机执行 |

UAT-5 以打开向导为起点。需求基线的 30 秒以登录及网关授权准备完成为起点，品牌试点的 10 分钟以岗位首项任务完成为终点。各指标按原有口径独立记录。[需求基线 §4.1](../requirements/requirements-baseline.md#41-场景总览) · [首日黄金路径](../assets/pilot/day1-golden-paths.md)

### 7.1 macOS 候选 DMG 实测（2026-12-02）

候选包 `0.0.617` 取自 [PR #615 的提交 `0f81416a`](https://github.com/hrygo/heluo-forge/commit/0f81416aae6701dff67c2bf133399eb04ca6931c)。本地使用 macOS 27.0.1 arm64、Electron 44.7.0、DSH 0.2.2-rc.5、V2.6.0 品牌资产及隔离测试账号。DMG 通过 `hdiutil verify`，挂载后复制应用并打开。员工包清单的 27 项摘要均匹配，安装后的 IAM 客户端逐字节匹配打包提交。DMG 的 SHA-256 为 `0ff745c1a507da4ca6e6fa4c6a7c57bee1b45b51adc9ebad1dd795c6b4f3994a`。

| 环节 | 观察结果 |
|---|---|
| 首次启动与恢复 | 启动页显示小原办公。预占本机工作台端口触发 `PORT_CONFLICT`。释放端口后，点击「重新检查并启动」进入工作台。 |
| 启用四态 | 未登录时进入企业登录。模拟 OIDC 回调后进入凭证步骤。缺凭证或首选企业模型时，主工作区只提供一个「继续配置」。模型目录恢复后，从该入口续接到选模型，完成后提示条消失，账号入口显示「AI 服务已就绪」。 |
| 凭证回执中断 | 宿主已保存凭证，界面仍在等待回执时，凭证输入和提交均禁用。中断回执后，显示「个人访问凭证保存结果未确认」，清空输入并提示重开核查，宿主仅收到一次保存请求。模拟进程中断后重新打开，「继续配置」直达模型步骤。 |
| 账号切换 | 从账号菜单确认退出，以另一合成账号完成登录回调。工作台显示「个人访问凭证属于其他账号」，隐藏首日任务入口。「继续配置」进入当前账号的凭证步骤，输入框为空。 |
| 浅色、深色与窄窗 | 在应用设置中分别选浅色、深色。以 960 × 640 渲染视口核对提示条位于工作区内且居中，两种主题使用各自的背景和文字颜色。侧栏品牌标识顶端距内容区顶部 56 px，标题区可拖动，侧栏控件保持可操作。 |
| 首项办公示例 | 就绪后新会话显示「写通知」「整理待办」。点「写通知」后，草稿进入宿主编辑器并获得焦点。追加文字并确认发送后，收到模拟网关的流式回复。 |
| 换版与工作区数据 | 在隔离环境模拟进程中断后，将 `0.0.616` 换成 `0.0.617`。再次打开时沿用原账号、凭证、首选模型、profile 与工作区，原对话及回复可在工作区重新打开。 |
| 同版本重开 | 在上述环境再次打开 `0.0.617`，显示 `state=starting` 轻量启动页，无三步进度条，随后进入已就绪工作台。 |

#### 强制更新与恢复

使用同一提交和同一运行时制作带本机模拟更新源的 `0.0.617` 测试 DMG。该 DMG 通过 `hdiutil verify`，员工包清单的 28 项摘要均匹配，DMG 的 SHA-256 为 `2fd6b0ac1d9f5fb0541043ac17695a39c0ce4daf4b00aeb88f395f3628716d39`。

| 条件 | 观察结果 |
|---|---|
| 更新清单要求 `0.0.618`，安装包下载返回 HTTP 503 | 显示 `UPDATE_REQUIRED` 和「重试下载更新」，保留强制策略，工作台未启动。 |
| 停止模拟更新源，原页重试，随后模拟进程中断并重新打开 | 重试和重开后均保留强制策略，仍可从原页重试，工作台保持拦截。 |
| 恢复更新源，清单允许继续使用 `0.0.617` | 点击「重试下载更新」后清除旧策略，进入本机工作台。 |

企业更新源的签名校验、下载安装和重启按正式制品另行取证。

### 7.2 macOS 迁移恢复复验（2026-12-02）

候选包 `0.0.620` 取自 [PR #615 的提交 `64780a0e`](https://github.com/hrygo/heluo-forge/commit/64780a0e9684d6da828a7f864172a12c8ff92ea7)，包含 [PR #588 的恢复修复 `7d00028c`](https://github.com/hrygo/heluo-forge/commit/7d00028cab5ca4cad352636d32e74f016729b0a1)。沿用 §7.1 的系统、运行时及品牌版本。DMG 通过 `hdiutil verify`，员工包清单的 27 项摘要均匹配。DMG 的 SHA-256 为 `b339c9fd34ac949854c07b7562393050fb777970160f8e29820f28c773c66be8`。

在隔离安装中写入旧版 DSH 的模拟标记，预置时间戳晚于本次归档的历史备份，并以端口占用阻止工作台启动。旧候选 `0.0.617` 在恢复启动后保留了历史备份，原 profile 归档被轮换删除。修复后的 `0.0.620` 在连续两次启动受阻期间保留全部备份。解除端口占用并重开后，工作台成功加载，迁移前 profile、人工备份和 DSH 共享存储中的测试文件均保留，历史自动备份按恢复记录轮换。

`0.0.620` 同包复验启用四态、应用浅深主题、960 × 640 视口、原页重试和「写通知」示例。编辑草稿并确认发送后收到模拟网关的流式回复。

### 7.3 macOS 工作台错误页恢复（2026-12-02）

候选包 `0.0.621` 取自 [PR #615 的提交 `d741c3e9`](https://github.com/hrygo/heluo-forge/commit/d741c3e9e9baa6689da476aa24c9fd646adfe152)，包含 [PR #588 的工作台响应码修复 `27a5aebe`](https://github.com/hrygo/heluo-forge/commit/27a5aebee082cbce37419bf62ac49a5ad4fc5535)。使用 §7.1 的系统、运行时和 V2.6.0 品牌。DMG 通过 `hdiutil verify`，从挂载卷安装后核对版本、中文及英文显示名和图标摘要，包内清单的 27 项摘要均匹配。DMG 的 SHA-256 为 `ea89c7c186b7b504267fa4918c65c81e5dec26a6a8664307824bb4ffc45b0274`。

在两个候选包中分别执行 §7.2 的隔离迁移和两次端口占用。解除端口占用后，在页内重试时注入同源的主文档 HTTP 503 响应。旧包 `0.0.620` 显示错误页，提前确认恢复并清理历史自动备份。新包 `0.0.621` 显示「重新检查并启动」，恢复记录保持待确认，原 profile、历史自动备份及人工备份均保留。再次点击重试后，真实嵌入式 DSH 加载工作台，恢复记录转为已确认，原 profile、人工备份及共享存储样本仍可读取，历史自动备份完成轮换。

`0.0.621` 同包复验企业启用四态和缺配置时的唯一续配入口。在 960 × 640 的渲染视口内使用应用设置切换浅色与深色，核对侧栏品牌间距、提醒位置和办公示例可见性。员工选择「写通知」后可编辑内容，确认发送后收到模拟网关的流式回复。IAM、访问凭证和模型网关采用隔离测试数据。

### 7.4 macOS 首选模型保存恢复（2026-12-02）

候选包 `0.0.622` 取自 [PR #615 的提交 `d1b4b1bd`](https://github.com/hrygo/heluo-forge/commit/d1b4b1bd419a416e1ef50bf0049d27d7e8d9a302)，包含 [PR #588 的模型保存修复 `d4c6f19f`](https://github.com/hrygo/heluo-forge/commit/d4c6f19fd84e6afc8404fd5fafd90db8f3630c15)。沿用 §7.1 的系统、运行时及品牌版本。DMG 通过 `hdiutil verify`，从挂载卷安装并核对包内源码提交和 27 项摘要。DMG 的 SHA-256 为 `b234a760da91d94d5a8773e5b38ce226efb251e0c2db68f5bf54007fc9bdaf28`。

实测隔离 IAM、合成访问凭证与两个模拟模型。首选模型保存的客户端收到合成 `persisted:false` 回执，向导阻止重发并显示「核对保存结果」。Host 确认旧票据未受理后，员工重新选择，读取宿主持久记录确认新模型生效。在宿主选中新模型，编辑「写通知」并发送后收到模拟网关的流式回复。同步复验未登录、缺凭证、缺模型、已就绪四态，以及 960 × 640 视口的浅深主题。

已受理写入结束但结果未知时的恢复由服务路由回归取证。在途请求和读取失败保持待核对。确认持久首选项与原目标不同后，原票据结束，新选择可以持久化。同账号重新登录后的旧请求、预填网关更新后的草稿和确认恢复后新增归档的保留，由服务路由、向导与桌面壳回归验证。

发行候选的 Windows x64 安装包、一期麒麟本机 Web 与启动器、正常退出后的换版、真实旧版 DSH 制品迁移、系统级首帧耗时与白闪、企业网络下的恢复、真实 IAM 和网关、10 人种子试点按 [issue #585](https://github.com/hrygo/heluo-forge/issues/585) 继续取证。2026-12-09 起「麒麟本机 Web 与启动器」一项作废，改为麒麟桌面壳 deb 的同等取证。

### 7.5 桌面应用升级交接与验收

普通更新采用右上角浮层。安装包完成校验、工作台加载且窗口进入前台后展示，保留工作台焦点。员工可延后 24 小时，或从同一入口执行当前安装形态的操作。强制更新在工作台启动前执行。各平台动作、安装记录和重开时的完成判据见[桌面壳 §11.1](../design/services/desktop-shell.md#111-应用内升级交互)。

2026-12-03 在 macOS 27.0.1 arm64、Electron 44.7.0 上使用隔离用户目录、合成回环工作台、回环更新源和通过 `hdiutil verify` 的合成 DMG。真实 `WebContentsView` 展开时编辑框保留焦点和草稿。「稍后提醒」跨进程重开有效，已校验包可复用。浮层调用系统处理程序后实际挂载 DMG，工作台继续运行。从实际版本为 `0.2.0` 的测试应用重新进入工作台显示一次「已更新至 v0.2.0」，再次启动保持无提示。两次运行版本由测试应用的清单声明，成品应用替换和企业源另行验收。

2026-12-03 在同一台 macOS arm64 主机使用 PR #648 的升级代码和匹配锁定版本的已暂存运行时构建配对候选 DMG。两个 DMG 通过 `hdiutil verify`。旧版 `0.0.901` 在线取得强制策略后停在启动页，停止更新服务后重开仍拦截并提供重试。将已校验 DMG 中的应用替换到同一隔离安装目录后，新版 `0.0.902` 在更新源仍离线时进入实际 DSH 工作台。此项使用回环更新源、模拟 IAM 和隔离数据目录，覆盖本地候选包的强制策略与实际换版启动。

| 正式制品验收 | 判据 | 状态 |
|---|---|---|
| Windows x64 NSIS | 单一登记的可见向导保留原作用域及自定义目录。双作用域登记只定位安装包。授权取消后仍可重试，完成页可打开应用，新版工作台就绪后提示一次 | 待实机执行 |
| Windows x64 ZIP | 专用目录替换并重开。共享目录、含目录联接或权限不满足时只定位 ZIP。交换失败时核对旧版重开与恢复提示，自动恢复失败时按显示的备份位置恢复 | 待实机执行 |
| macOS arm64 DMG | 打开、退出、替换、重开，保留会话、工作区和登录态 | 隔离 Electron 已验系统打开。配对候选包已验换版及重开。正式包的退出确认、签名分发及会话保留待验 |
| 银河麒麟 deb（条件演进） | 系统安装器交接、文件关联缺失回退、退出及打开新版 | 两种发布架构待验证 |
| 所有目标的强制更新 | 已知强制策略断网后仍拦截旧版，恢复网络后可重试，满足当前策略时恢复工作台 | macOS 候选包已验离线拦截、重试入口与新版启动。网络恢复、其他目标及正式企业更新源待验 |
| 10 人试点 | 首次看到提示后能说出新版本和下一步，可在工作中延后并再次找到入口 | 待内测 |

---

## 8. 失败模式、安全边界与测试兼容矩阵

| 风险 / 契约约束 | 防护设计与实施细则 | 必补与必保单元测试 |
|---|---|---|
| **`status.html` 安全审查与注释扫描** | `diagnostic.test.mjs:285-295` 的 `statusPageProblems` 正则（`/<a\b\|https?:\/\/\|<script[^>]*\bsrc=\|preload\|require\(/u`）**连 HTML 注释一并扫描**；全文含注释严禁命中，所有文本只走 `.textContent`，剪贴板复制加 `try/catch` 降级 | 运行 `node services/forge-desktop/test/diagnostic.test.mjs`，确认 `statusPageProblems` 与全部变异反例通过 |
| **页内重试越权信号、重复点击与更新器路由** | `did-navigate-in-page` 使用 `pathToFileURL(resolve(options.statusPage))` 校验源路径（兼容 Windows/中文路径），`showStatus()` 清空 `trustedOrigin`，`onStatusPage = false` 后永久拒收；`status.html` 设 hash 后立即 `history.replaceState` 归位；强制更新下载中省略操作，失败和待安装时分别提供 `retry-update` 和 `apply-update`，`retryUpdateCheckAndDownload()` 带重入锁并支持强制更新解除后恢复进工作台 | 在 `services/forge-desktop/test/shell.test.mjs` 新增正反用例：① 状态页连续触发 `#heluo-retry` 与 `#heluo-apply-update`；② `onStatusPage = false` 时触发 `#heluo-retry` 零响应；③ 全部 4 处更新器状态转换与解除后进工作台 |
| **可恢复失败与 `quit()` 退出竞态 / 日志保留** | 主动退出优先。仅在运行时确认停止后允许重试。停机超时直接进入致命错误处理，保留日志并复用本次等待结果。 | 在 `shell.test.mjs` 模拟 `PORT_CONFLICT`、`START_TIMEOUT`（含 `stop()` 超时分支）、`runtime.start()` 中途 `quit()` 与 `!needed` 日常启动：同步更新 `shell.test.mjs`（L1012）`focusCount` 预期（`2` → `3`），验证日志留存与无退出重开窗 |
| **Window Chrome 与全平台主题同步** | 新增 `backgroundColor` 与 `minWidth/minHeight` 会改变 `windowChrome()` 返回结构；`nativeTheme.on('updated')` 须移至 `if (chrome.frameless)` 之外（仅 `setTitleBarOverlay` 限 `win32`） | 同步更新 `services/forge-desktop/test/window-chrome.test.mjs` 与 `shell.test.mjs` Linux/macOS/Windows 主题切换测试 |
| **Onboarding 重开生命周期、`Enter` 与 `Banner` 召回** | `openGenerationRef` + 完成时直接收口、跳过时取消 + `finally` 重置 `closingRef`/`closing` + 依据向导最近观测的共享会话重新定位 + 模块级 `Set` 注册/卸载 `onboardingOpener`；`primaryActionRef` 防 `Enter` 陈旧闭包并加 `event.isComposing \|\| event.keyCode === 229` 中文 IME 保护 | 在 `packages/forge-core-iam/test/support/client-panel.mjs` 扩展双组件同挂能力，在 `client-onboarding-behavior.test.mjs` 新增「关闭后由轻条重开不锁死且拿最新 view」「中文 IME 组词 `Enter` 不误提交」「有输入时 `Enter` 提交正确 `keyValue`」用例 |
| **`addressAuthoritative`、`updateModelOptions` 签名与结构合规** | Step 2 遵循 `issue #226`：`gatewayUi.addressAuthoritative === true` 时 `<details>` 内仅渲染只读网关地址（不渲染可编辑 `<input aria-label="网关地址">`）；遵守 `client-structure.test.mjs`（禁用原始 `.state` 读取与 `if (code === '...')` 分支）；后端保持 `updateModelOptions(nextOptions, settings, extra)` 3 参传递并在仅改 `defaultModelId` 时保留现有启用模型；Stepper 改为 `repeat(3, 1fr)` | 运行 `packages/forge-core-iam/test/client-structure.test.mjs`、`client-onboarding-behavior.test.mjs`（验证 `步骤 1 / 3`–`3 / 3`、`准备就绪`、`个人访问凭证已保存` 与模型切换防覆盖）、`client-managed-models.test.mjs`（含 `addressAuthoritative` 与 3 参 `defaultModelId`） |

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
   - `forge-iam/client.js` 向导品牌化为「你好，我是小原，你的 AI 助手。」（3 列 Stepper），Step 2 按 `addressAuthoritative` 合规折叠预置项、第 3 步支持原地切换企业模型首选项与复制首日提示词、支持半完成态续接与轻条「继续配置」安全重开召回、支持防陈旧闭包与防 IME 误触的 `Enter` 快捷键；
   - `node --test packages/forge-core-iam/test/*.test.mjs` 全量通过。
3. **Phase 3 完成准出**：
   - 完成 Windows/macOS 桌面壳冷／热启动、浅深外观和断网恢复的实机取证。企业环境验证向导、企业模型首选项和首次对话，并采集 10 人内测从首次打开向导到收到首句回复的耗时（`≤ 3 分钟`）。

### 9.2 标准离线校验命令

```sh
pnpm check:docs
pnpm check:repo
pnpm check:version
node --test services/forge-desktop/test/*.test.mjs
node --test packages/forge-core-iam/test/*.test.mjs
git diff --check
```

### 9.3 跟踪 Issue 映射

| 阶段 | 范围 | GitHub Issue | 当前状态 |
|---|---|---|---|
| **总跟踪（Epic）** | `CORP-DSH-PLAN-033` 端到端启动闭环与 UX/UI 升级 | [issue #582](https://github.com/hrygo/heluo-forge/issues/582) | 实施中，已取得 macOS 候选包本地证据 |
| **Phase 1（P1）** | 桌面壳秒现、零白闪、真实 3 阶段推进与页内原地自愈 | [issue #583](https://github.com/hrygo/heluo-forge/issues/583) | 已实现并完成离线单测 |
| **Phase 2（P2）** | 应用内欢迎向导品牌化、渐进披露、企业模型首选项与续接 | [issue #584](https://github.com/hrygo/heluo-forge/issues/584) | 已实现并完成离线单测 |
| **Phase 3（P3）** | 首日任务引导、全局快捷键评估及 Windows/macOS 和企业环境取证 | [issue #585](https://github.com/hrygo/heluo-forge/issues/585) | 首胜引导与快捷键评估已完成。macOS 本地候选证据见 §7.1，目标制品与企业试点待验 |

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
