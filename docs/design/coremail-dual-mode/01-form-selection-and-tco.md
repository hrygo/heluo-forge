# 子方案 1：独立形态架构选型调研与双态维护成本评估

## 文档信息

| 项 | 内容 |
| --- | --- |
| 文档编号 | CORP-DSH-DESIGN-032A |
| 文档名称 | 子方案 1：独立形态架构选型调研与双态维护成本评估 |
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

> 所属主设计：[Coremail「一壳两用」与双形态端到端闭环架构总方案](../coremail-dual-mode-architecture.md)（CORP-DSH-DESIGN-032 V1.0.0） · 关联议题：`hrygo/heluo-forge#928`、上游 Coremail 套件 `#146`。

---

## 1. 调研结论与已锁定决策

针对「**公网电脑脱离 DSH 独立安装，应继续采用 Web 形态，还是升级为独立 APP 形态**」这一架构抉择，结合行业实践、企业安全边界、双态维护成本以及「桌面双态去 Playwright」的二次架构优化，已锁定以下结论：

1. **公网独立形态裁决（选项 A，已拍板）**：采用**复用 `forge-desktop` 公共壳底座（`desktop-shell-core`）的轻量独立 Electron 应用（零 DSH 运行时、零 Playwright Chromium）**，主窗口直接加载 `http://127.0.0.1:<port>/?embed=desktop`。
2. **桌面双态去 Playwright（已采纳优化）**：利用 Electron 内置 Chromium 承载 `coremail-login.mjs` 持久化隔离窗，替代原本需额外打包 ~150 MB 压缩 / ~500 MB 解压的 Playwright 离线 Chromium；**公网独立安装包由 ~300–340 MB 降至 ~160–190 MB，小原 Work 安装包同步减重 ~150 MB**。
3. **Web 形态的正确定位**：不作为面向普通员工的公网主交付形态，但因底层仍是同一套本地 Fastify WebUI 服务（`http://127.0.0.1:<port>`），天然零成本保留为开发者、终端运维与 CLI 诊断兜底入口（仅纯 CLI 无壳场景保留可选 Playwright 降级）。

---

## 2. 现有工程资产与行业实践基线

### 2.1 两仓现有工程资产盘点

| 资产域 | 现状（已核实源码） | 对选型的直接影响 |
| --- | --- | --- |
| **小原 Work 桌面壳**（`services/forge-desktop`） | 基于 Electron `44.7.0` + `electron-builder 26.0.12` 建成完整桌面壳，覆盖 `macos-arm64`、`windows-x64`、`linux-x64`、`linux-arm64` 四端（ADR-38 已退役本机 Web 版与 Windows ARM64） | 团队**已经支付**了 Electron 工具链、签名公证、更新器与四端制包的固定门槛成本 |
| **可复用的壳基础设施模块** | `window-chrome.mjs`（14 KB）、`iam-login.mjs`（32 KB）、`iam-probe.mjs`（8 KB）、`navigation.mjs` + `shell/window-controller.mjs`、`updater.mjs`（59 KB）+ `shell/update-controller.mjs`、`orphan-reclaim.mjs`（12 KB）、`power-monitor.mjs`（4 KB）、`diagnostic.mjs`（14 KB）、`log.mjs`（11 KB） | **~75%–80% 桌面壳代码与 DSH 无关**，且 `iam-login.mjs` 隔离窗模式可直接复用为 `coremail-login.mjs`，彻底替代 Playwright |
| **Coremail 后端与前端资产** | 本地 Fastify 服务（Node 24 LTS + `node:sqlite`）、纯 `fetch()` 的 `api-session.js`、单一 `webui/dist` React 前端、本地 SQLite 邮件库与 30 天设备信任保活 | 后端数据链路零 Playwright 依赖；抽离 `AuthBroker` 后，桌面双态即可彻底摆脱独立 Playwright Chromium |
| **硬性安全与产品红线** | 1. 脱离 DSH（公网电脑零 DSH 前置、包内零 DSH 运行时）；2. 强制企业 IAM 门禁（Fail-Closed）；3. 干净电脑零终端操作、双形态体验等价 | 任何无法满足「零终端 + 企业 IAM 强门禁 + 邮件正文隔离」的方案均不达标 |

### 2.2 行业 Local-First 桌面产品演进参照

| 产品形态 | 代表产品 | 适用人群与场景 | 演进规律 |
| --- | --- | --- | --- |
| **纯本地服务 + 系统浏览器** | Jupyter、Syncthing、早期本地 Dev 工具 | 开发者、运维、服务器/无头环境 | 面向普通办公员工时，端口冲突、标签迷失、关闭即断感与浏览器插件干扰导致支持工单激增 |
| **独立 Electron 桌面应用** | VS Code、Slack、Linear、Postman、LM Studio、Notion、Obsidian | 面向全员的高频日常办公/生产力工具（邮件、IM、知识库） | **高频核心工作台几乎全部收敛为独立桌面 APP**：独立窗口心智、托盘常驻、可控渲染引擎、隔离认证与统一更新 |
| **本地守护进程 + 独立 GUI 分离** | Ollama（Daemon）+ 桌面 GUI | 同时服务自动化调用与可视化交互 | 架构上「后端服务与前端壳解耦」，UI 壳只是消费本地 loopback API 的受控容器，与本项目双形态高度同构 |

---

## 3. 四种候选方案全景对比

候选方案定义：
- **W1（纯 Web 形态）**：安装本地守护进程，用户经系统浏览器访问 `http://127.0.0.1:<port>`。
- **W2（托盘启动器 + 系统浏览器/PWA）**：轻量原生托盘管理启停与更新，界面仍在系统浏览器打开。
- **A1（复用 Electron 壳独立 APP — 已拍板优化）**：抽离 `forge-desktop` 公共底座构建零 DSH、零 Playwright 独立桌面应用，由壳内原生持久化隔离窗承担认证与续期。
- **A2（Tauri v2 / Rust 原生 WebView APP）**：引入 Rust + 三端系统 WebView（WKWebView / WebView2 / WebKitGTK）重写独立壳。

| 评估维度 | W1：纯 Web 形态 | W2：托盘启动器 + 系统浏览器/PWA | **A1：复用 Electron 壳独立 APP（已锁定）** | A2：Tauri / 原生 WebView 独立 APP |
| --- | --- | --- | --- | --- |
| **安装与首启体验** | 差：需终端脚本或手动开浏览器 | 中：双击安装，但首启仍跳转外部浏览器 | **优**：四端原生安装包双击即用，零终端、零浏览器依赖 | 优：双击即用，但 Windows 依赖 WebView2、Linux 依赖 WebKitGTK |
| **日常窗口与心智体验** | 差：混杂在几十个标签页中 | 中：macOS Safari/Firefox 不支持稳定 PWA App 窗 | **优**：独立图标、Dock/托盘常驻、未读角标、与小原 Work 体验 100% 一致 | 良：三端 WebView 滚动条/字体/CSS 细节存在差异 |
| **IAM 与 Coremail 隔离认证** | 差：依赖外部浏览器 + 独立 Playwright Chromium | 中：仍需携带独立 Playwright Chromium 或外部弹窗 | **优**：复用 `iam-login.mjs`（经 `@heluo/iam-core`）+ `coremail-login.mjs` 持久化隔离窗，**统一首登与隐藏静默续期，零外部浏览器进程** | 中：需用 Rust 跨三套 WebView 重写 IAM 探测、Cookie 分区提取与隐藏窗续期 |
| **企业安全与防泄露边界** | **高风险**：浏览器插件可注入 `127.0.0.1` 读取企业邮件 DOM | **中高风险**：页面跑在用户日常浏览器 Profile 无法隔离插件 | **优**：纯净独立渲染进程（零插件）、`contextIsolation` + 沙箱、3 条下载白名单、正文 `<iframe sandbox>` 禁剪贴板 | 良：三端 WebView 权限回调与下载拦截能力不一致（尤其 Linux WebKitGTK） |
| **SSE 实时推送可靠性** | 中：受浏览器后台标签页节流影响 | 中：同 W1 | **优**：单窗口受控连接 + `power-monitor.mjs` 休眠唤醒自愈 | 良：需自行实现唤醒恢复逻辑 |
| **安装包体积（含必选依赖）** | ~190 MB（Node 24 ~40 MB + Playwright Chromium ~150 MB） | ~200 MB（Node 24 ~40 MB + Playwright Chromium ~150 MB + 原生托盘 ~10 MB） | **~160–190 MB**（Node 24 + Electron 单份 Chromium，**省去 ~150 MB 压缩 / ~500 MB 解压 Playwright 闭包**） | ~60–200 MB（保留 Playwright 仍 ~200 MB；去 Playwright 则承担极高三端 WebView 维护成本） |
| **常驻与峰值内存占用** | 空闲 ~80–120 MB（浏览器标签另占 ~150–250 MB） | 空闲 ~100–140 MB（浏览器标签另计） | **空闲 ~220–350 MB / 峰值 ~400–550 MB**（含大附件或并发打开 2FA 隔离窗场景，已确认可接受） | 空闲 ~130–200 MB（OS WebView + Node 后端） |
| **签名与公证负担** | 低（但无签名脚本被 SmartScreen/Gatekeeper 拦截） | 高：托盘 + Playwright 二进制均需签名公证 | **可控且低于原方案**：与小原 Work 复用证书与 CI，**免去 Playwright 二次签名公证** | 高：全套签名公证 + 新增 Rust 交叉编译 CI |
| **双态维护成本（核心指标）** | 中高：多浏览器兼容 + Playwright 离线包 + 小原 Work 壳 | 高：原生托盘 + 多浏览器/PWA + Playwright 离线包 | **最低（长期）**：单前端 + 单渲染/认证引擎 + 单壳底座（复用 ~75%–80%） | **最高**：Electron + Rust/Tauri 双技术栈 + 4 种渲染引擎测试矩阵 |

### 3.1 关键工程结论
1. **去 Playwright 后，独立 Electron APP 安装包反而与 Web 形态持平甚至更轻**：Web 形态无法接管用户外部浏览器会话，被迫携带 ~150 MB 压缩 / ~500 MB 解压的 Playwright 闭包；Electron 独立 APP 复用自身 Chromium 后总包降至 **~160–190 MB**，且同步让小原 Work 减重 ~150 MB。
2. **Tauri 在本项目中综合收益为负**：即使去掉 Playwright，Tauri 仍需携带 Node 24（~40 MB），且必须跨 WKWebView / WebView2 / WebKitGTK 重写全部认证、更新与诊断设施，无法复用 `forge-desktop` 已有 ~340 KB 生产级代码。

---

## 4. 双态维护成本量化拆解

采用「**单内核、单前端、单壳底座、双产品薄驱动**」后，各层复用率与增量维护边界如下：

| 维护模块 | 小原 Work 内置态 | 公网独立 APP 态 | 复用率 | 双态增量维护说明 |
| --- | --- | --- | --- | --- |
| **Coremail 业务与前端 UI（`webui/dist`）** | `?embed=dsh` | `?embed=desktop` | **~98%** | 仅 2% 差异（隐藏品牌条/更新入口、`base: "./"`），同一套回归测试 |
| **桌面壳公共底座（`desktop-shell-core`）** | 直接引用 | 直接引用 | **~75%–80%** | IAM 登录、Coremail 原生隔离窗、导航/下载/剪贴板守卫、更新器、日志、孤儿回收完全共享 |
| **企业 IAM 共享核（`@heluo/iam-core`）** | 经 `DshHttpIamAdapter` 或 `forge-core-iam` 消费 | 经 `EmbeddedIamAdapter` 直调（零 DSH） | **100%** | Phase 0 从 `packages/forge-core-iam` 抽离（~600–800 行），双态共用同一 OIDC+PKCE 与密钥环内核 |
| **运行时驱动薄层（`RuntimeDriver`）** | `DshWorkspaceDriver` | `CoremailStandaloneDriver` | 0%（薄层） | 独立驱动薄层预计 **~400–600 行**，职责单一、变动极少 |
| **Electron 升级与 CVE 修复** | 跟随 `desktop-shell-core` | 跟随 `desktop-shell-core` | **100%** | 统一锁版本，一次升级、双端同步发版；免除第二份 Playwright Chromium 维护 |
| **打包、签名、公证与更新源运维** | 小原 Work 产物与更新源 | 独立应用产物与公网更新源 | **~80%** | 多维护 1 套独立 App ID 与公网更新清单，共享证书与脚本；去 Playwright 后签名公证显著简化 |
| **三网真机验收（QA/UAT）** | 内网 `dev` + 办公网 `office` | 公网干净电脑 `public` | 共享用例库 | 仅需测试 **1 个内置 Chromium**，较 Web 形态测 3–4 款浏览器更省 QA 成本 |

---

## 5. 演进路线与决策记录

- **执行路线（路线一，一步到位）**：直接抽离 `desktop-shell-core` 与 `@heluo/iam-core` 并实现 `coremail-login.mjs`（去 Playwright），先闭环小原 Work 内置融合态（Phase 1），再基于同一底座装配 `CoremailStandaloneDriver` 交付公网独立 APP（Phase 2）；传统 `http://127.0.0.1:12345` Web 与 CLI 仅作为开发者诊断底层保留。
- **已锁定口径**：
  - 独立形态：选项 A（复用 `forge-desktop` 公共底座的独立 Electron APP，零 DSH）。
  - 认证引擎：桌面双态彻底去 Playwright，统一由 `coremail-login.mjs` 持久化隔离窗 + `AuthBroker` 承担。
  - 资源与包体：公网独立安装包 **~160–190 MB**、常驻内存 **空闲 ~220–350 MB / 峰值 ~400–550 MB**（已确认可接受）。
