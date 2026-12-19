# Coremail「一壳两用」与双形态端到端闭环架构总方案

## 文档信息

| 项 | 内容 |
| --- | --- |
| 文档编号 | CORP-DSH-DESIGN-032 |
| 文档名称 | Coremail「一壳两用」与双形态端到端闭环架构总方案 |
| 版本 | V1.0.0 |
| 文档状态 | 评审稿 |
| 密级 | — |
| 作者 | hrygo |
| 编制 | Agent（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-14 |
| 门禁 | 按 [变更方案 CORP-DSH-PLAN-049](../plans/2026-12-14-coremail-standalone-decoupling-change-plan.md)（V1.1.1）收敛为「小原 Work 内置融合态单线交付」：构建期零 Playwright Chromium 门禁（`scanFusionBundle`）、融合态离线回归及内网/办公网实机取证通过前不开放全员生产分发 |
| 模块状态 | 范围收敛（融合态单线实施中） |

> **2026-12-14 范围收敛声明（`CORP-DSH-PLAN-049` V1.1.1 生效）**：依据项目负责人 2026-12-14 拍板，公网独立邮件桌面 APP（`CoremailStandaloneDriver` / `electron-builder.coremail.yml`）、零 DSH 独立包拆包（`@heluo/iam-core` 回收至 `packages/forge-core-iam/`）、`RuntimeDriver` / `DshWorkspaceDriver` 抽象层（拆平回归原生 `main.mjs`/`shell.mjs`）以及跨壳同机共存锁（`coexistence-lock.mjs`）均已**终止并从融合态主线移除**，历史代码归档于只读标签 `archive/coremail-standalone-pre-decouple-2026-12-14`。本文档及子方案中保留的历史双态论述仅作决策溯源；当前唯一有效交付基线为**小原 Work 内置融合态**（零 Playwright 原生隔离窗认证、`AuthBroker`、`coremail-host` 单主控面板、融合态安全导航与「交给 Agent」聊天框直连），验收记录见 [Coremail 融合态解耦与范围收敛验证记录](verification/coremail-dual-mode.md)。
>
> 编制依据：项目负责人就公网独立形态（选项 A：复用 `forge-desktop` 公共底座的独立 Electron APP）与「桌面双态彻底去 Playwright、统一由壳内原生持久化隔离窗承担 Coremail 首登与后台静默续期」两项架构拍板，以及对 `HeLuoForge`（`services/forge-desktop` Electron `44.7.0` / `electron-builder 26.0.12`、既有内嵌面板与租约基线 PR `#729`、ADR-38 `#831`、`CORP-DSH-ARCH-008` `#893`）与上游 Coremail 套件（Node 24 LTS + Fastify + `node:sqlite` + 纯 `fetch()` `api-session.js` + `webui/dist`）的静态读码核验。其中 PR `#729` 为小原 Work 融合面板与租约框架既有基线，本次新建范围涵盖 `desktop-shell-core` 底座抽离、零 DSH 共享包 `@heluo/iam-core` 抽离、壳内原生隔离认证窗 `coremail-login.mjs` / `auth-broker.mjs` 及公网独立驱动 `CoremailStandaloneDriver`。
>
> 关联文档：[河洛 Forge 企业版桌面壳设计](services/desktop-shell.md)（CORP-DSH-DESIGN-025）、[小原 Work 员工启用与首项任务旅程设计](employee-activation-journey.md)（CORP-DSH-DESIGN-030）、[IAM 机密客户端认证设计](iam-confidential-isolated.md)（CORP-DSH-DESIGN-016）。跨仓库跟踪见 `hrygo/heluo-forge#928` 与上游 Coremail 套件 `#146`。

### 子方案文档索引

| 子方案 | 文档编号 | 子方案文档 | 覆盖范围与核心闭环 |
| --- | --- | --- | --- |
| 子方案 1 | CORP-DSH-DESIGN-032A | [独立形态架构选型调研与双态维护成本评估](coremail-dual-mode/01-form-selection-and-tco.md) | 4 方案对比（W1/W2/A1/A2）、去 Playwright 体积与成本测算、双态复用率与已锁定决策记录 |
| 子方案 2 | CORP-DSH-DESIGN-032B | [一壳两用底座抽离、RuntimeDriver 契约与三层目录规范](coremail-dual-mode/02-shell-core-and-runtime-driver.md) | `desktop-shell-core` 与 `@heluo/iam-core` 抽离、`RuntimeDriver` / `AuthBroker` 契约、双仓文件变更表、三层中文目录规范与**闭环 1（冷启动/端口/容错）** |
| 子方案 3 | CORP-DSH-DESIGN-032C | [企业 IAM 强门禁与壳内原生 Coremail 认证续期闭环](coremail-dual-mode/03-iam-gate-and-native-coremail-auth.md) | **闭环 2（零 DSH IAM Fail-Closed 门禁与多账号隔离）** + **闭环 3（零 Playwright 原生隔离窗首登、2FA 与隐藏静默续期）** |
| 子方案 4 | CORP-DSH-DESIGN-032D | [小原 Work 内置融合、前端双态适配与安全隔离闭环](coremail-dual-mode/04-workspace-fusion-and-web-security.md) | `coremail-host` 单主控面板、同源租约反向代理、`heluo-dsh-mail/v1`、3 类下载白名单与**闭环 4（交互/安全/休眠自愈）** |
| 子方案 5 | CORP-DSH-DESIGN-032E | [同机共存并发锁、更新回退卸载与跨网切换闭环](coremail-dual-mode/05-coexistence-lifecycle-and-cross-network.md) | **闭环 5（OS 排他锁与本地控制通道同机共存）** + **闭环 6（Ed25519 更新/WAL/Expand-Contract/回退/干净卸载）** + **闭环 7（三网切换）** |
| 子方案 6 | CORP-DSH-DESIGN-032F | [双制包流水线、门禁校验与三网全量验收矩阵](coremail-dual-mode/06-packaging-ci-and-verification-matrix.md) | 双 `electron-builder` 制包清单、零 DSH / 零 Playwright CI 正则门禁、离线故障注入（`T-01..T-12`）与三网实机验收矩阵 |
| 子方案 7 | CORP-DSH-DESIGN-032G | [前端双态响应式布局、防双侧栏挤压与容器查询适配规范](coremail-dual-mode/07-responsive-layout-and-embed-adaptation.md) | `iframe` 视口隔离模型、`html[data-embed]` Token 覆写、融合态默认图标轨防双侧栏挤压、`@container` 窄屏自愈与 `T-13..T-16` 布局验收 |
| 子方案 8 | CORP-DSH-DESIGN-032H | [「交给 Agent」融合态升级与 DSH 聊天框直连联动规范](coremail-dual-mode/08-agent-handoff-and-chat-bridge.md) | `heluo-dsh-mail/v1` 能力协商与 `handoffToAgent` 协议、DSH 聊天框只写草稿不自动发送、已有草稿防覆盖、切屏异步挂载与 `T-17..T-20` 验收 |
| 子方案 9 | CORP-DSH-DESIGN-032I | [双仓整体实施路线图与增量交付排期规范](coremail-dual-mode/09-implementation-roadmap.md) | `HeLuoForge`（`#928`）× 上游 Coremail 套件（`#146`）跨仓关键路径、Phase 0–3 协同矩阵、Wave 0–3 PR 级增量拆分与 `T-01..T-20` 逐波放行门禁 |

---

## 1. 问题陈述、目标边界与总体结论

### 1.1 问题陈述
企业邮件客户端需同时覆盖两类差异显著的终端场景：一类是内网（`dev`）与办公网（`office`）已部署小原 Work 桌面壳的办公终端，要求邮件作为一级工作台与 DSH 无缝融合；另一类是居家、出差等公网干净电脑，无法且严禁部署 DSH 运行时，但仍需强制企业 IAM 身份门禁、零终端双击即用、防浏览器插件窃取与低维护成本。此外，现有桌面安装包若捆绑独立 Playwright Chromium 会带来约 150 MB 压缩 / 500 MB 解压的冗余体积与二次签名公证负担。

### 1.2 目标与非目标
- **目标**：
  1. 以单一公共桌面壳底座（`desktop-shell-core`，复用率 ~75%–80%）与可插拔 `RuntimeDriver` 同时交付小原 Work 内置融合态与公网独立 APP 态，并零回退兼容传统 CLI/Web。
  2. 在 Phase 0 从 `packages/forge-core-iam` 抽离零 DSH 共享包 `@heluo/iam-core`，保证公网独立包在零 DSH / 零 Cordis 前提下具备等价的企业 IAM Fail-Closed 门禁能力。
  3. 桌面双态彻底移除 Playwright Chromium 闭包，由 Electron 内置 Chromium 驱动 `coremail-login.mjs` 持久化隔离窗与 `AuthBroker` 统一承担首登、2FA 与后台隐藏静默续期。
  4. 形成 7 条覆盖启动、认证、交互、共存、更新回退卸载与三网切换的零堵点闭环及可追溯验收矩阵。
- **非目标**：
  1. 不对 Coremail XT5 服务端实施单点登录改造，保留「企业 IAM 门禁 + Coremail 隔离认证」双层模型。
  2. 不引入 Rust/Tauri 第二套桌面技术栈，不承诺在纯离线无 IAM 授权态下放行历史邮件。
  3. 不打破 `CORP-DSH-ARCH-008` 约束，不做内网/办公网与公网之间的静默回退切换。

### 1.3 总体结论与已锁定决策

1. **公网独立形态锁定（选项 A，已拍板）**：复用 `forge-desktop` 公共底座构建零 DSH 的独立 Electron 桌面应用，直接加载 `http://127.0.0.1:<port>/?embed=desktop`，与小原 Work 内置融合态实现零终端、零第三方浏览器插件干扰、原生托盘与安全下载的等价体验；详见 [子方案 1](coremail-dual-mode/01-form-selection-and-tco.md)。
2. **桌面双态彻底去 Playwright（已采纳优化）**：邮件后端 `api-session.js` 本身是纯 `fetch()` 实现；桌面双态均复用 Electron 内置 Chromium，通过 `coremail-login.mjs`（持久化隔离分区 `persist:coremail-auth-<accountHash>`）与本机 `AuthBroker` 统一承接交互首登/2FA 与后台隐藏窗静默续期。**双桌面安装包均剔除 Playwright Chromium 闭包**，公网独立安装包由 ~300–340 MB 降至 **~160–190 MB**（解压少 ~500 MB），小原 Work 同步减重 ~150 MB；Playwright 仅在纯 CLI/无壳模式作为可选降级动态加载保留。
3. **三类目录中文规范隔离**：严格区分「应用程序只读安装目录」「独立桌面壳运行状态与日志目录」「Coremail 用户业务数据目录（按 `<tenantEnv>-<accountHash>` 分环境与账号隔离，确保同租户 `office` 与 `public` 无缝衔接同一本地库）」，升级整包原子替换、双壳状态与认证分区物理隔离、卸载绝不擅自删除用户历史邮件；详见 [子方案 2](coremail-dual-mode/02-shell-core-and-runtime-driver.md)。
4. **7 条端到端零堵点闭环**：覆盖冷启动/端口容错、IAM 强门禁/多账号隔离、Coremail 原生隔离窗首登与静默续期、嵌入态交互/安全/休眠自愈、同机双形态并发锁、自动更新/WAL/回退/干净卸载及三网切换，确保每个正常与异常分支均落入可诊断、可恢复或安全终止的明确终态。

---

## 2. 总体分层架构与形态边界

### 2.1 一壳两用分层架构图

```text
┌────────────────────────────────────────────────────────────────────────────┐
│                   共享业务与前端内核（100% 复用，零分叉）                    │
│  • Coremail 本地后端（Node 24 LTS + Fastify + node:sqlite + AuthBroker）    │
│    - 后端为 api-session.<shellId>.json 唯一加密落盘方（AES-256-GCM）        │
│    - 桌面态：零 Playwright 依赖，通过本机 AuthBroker 委托桌面壳认证         │
│    - 纯 CLI/无壳态：仅在降级分支按需动态 import('playwright-core')          │
│  • 唯一前端静态产物 webui/dist（支持 ?embed=dsh / ?embed=desktop / 根路径） │
│  • 唯一跨帧桥接协议 heluo-dsh-mail/v1（ready / sync / navigate / repair）   │
│  • 统一用户主目录下 Coremail 本地业务数据目录（按 <tenantEnv>-<accountHash>）│
└───────────────────┬──────────────────────────┬─────────────────────────────┘
                    │                          │
      ┌─────────────▼─────────────┐  ┌─────────▼──────────────────┐
      │   构建产物一：小原 Work    │  │  构建产物二：公网独立邮件    │
      │   （内网 dev / 办公网）    │  │  （公网干净机，零 DSH）      │
      │  • 驱动：DshWorkspaceDriver│  │  • 驱动：CoremailStandalone │
      │  • IAM：DshHttpIamAdapter  │  │    Driver + EmbeddedIam     │
      │  • 载荷：DSH + Coremail   │  │  • 载荷：Node24 + @heluo/   │
      │    （零 Playwright 浏览器）│  │    iam-core + Coremail      │
      │  • 入口：/api/dsh-mail/   │  │    （零 DSH、零 Playwright） │
      │    app/?embed=dsh         │  │  • 入口：127.0.0.1:<port>/  │
      │  • AppId / 状态目录独立    │  │    ?embed=desktop           │
      │  • 体积：同步减重 ~150 MB  │  │  • 体积：~160–190 MB        │
      └─────────────┬─────────────┘  └─────────┬──────────────────┘
                    └────────────┬─────────────┘
                                 ▼
┌────────────────────────────────────────────────────────────────────────────┐
│            单一通用桌面壳引擎（desktop-shell-core，复用 ~75%–80%）          │
│  • 编排根：shell.mjs（单实例锁、电源监控、控制器桥接、状态机启动）           │
│  • 窗口与外观：window-chrome.mjs / shell/window-controller.mjs / navigation │
│  • 身份与认证：@heluo/iam-core / iam-login.mjs (IamAuthAdapter) / iam-probe │
│    / coremail-login.mjs / auth-broker.mjs（原生隔离窗首登与静默续期）        │
│  • 进程与容错：runtime.mjs / orphan-reclaim.mjs / power-monitor.mjs        │
│  • 更新与诊断：updater.mjs / shell/update-controller.mjs / diagnostic / log │
└────────────────────────────────────────────────────────────────────────────┘
```

### 2.2 三形态能力与边界总表

| 维度 | 小原 Work 桌面包（融合态） | 公网独立邮件桌面包（独立 APP 态） | 传统本机 Web / CLI 态（兜底兼容） |
| --- | --- | --- | --- |
| **壳引擎代码** | 同一 `desktop-shell-core` | 同一 `desktop-shell-core` | 无壳（CLI / 系统守护进程） |
| **运行时驱动** | `DshWorkspaceDriver` | `CoremailStandaloneDriver` | 原生 `launchd`/`systemd`/计划任务 |
| **包内是否含 DSH** | 包含（受控内网/办公网融合） | **严格零 DSH 文件、零 Cordis** | 不含 |
| **Coremail 认证与续期引擎** | 壳内原生隔离窗 `coremail-login.mjs` + 持久化分区（**零 Playwright**） | 壳内原生隔离窗 `coremail-login.mjs` + 持久化分区（**零 Playwright**） | 可选 Playwright 驱动（按需动态加载） |
| **安装包体积** | 相比原方案减重 ~150 MB 压缩 / ~500 MB 解压 | **~160–190 MB**（相比原方案腰斩） | 需另装独立 Chromium |
| **企业 IAM 门禁** | 经底座 `forge-iam` 会话租约（`DshHttpIamAdapter`） | 内置零 DSH 共享包 `@heluo/iam-core`（`EmbeddedIamAdapter`，OIDC+PKCE） | 按组织发行策略 |
| **前端加载路径** | `<宿主 origin>/api/dsh-mail/app/?embed=dsh` | `http://127.0.0.1:<port>/?embed=desktop` | `http://127.0.0.1:12345/` |
| **目标平台** | `macos-arm64` / `windows-x64` / `linux-x64` / `linux-arm64` | 同左（四端一致） | 同左 |

---

## 3. 七条端到端闭环总览

| 闭环编号 | 闭环名称 | 覆盖的关键异常与边界 | 详设落点 |
| --- | --- | --- | --- |
| 闭环 1 | 冷启动、单实例、端口与进程容错 | 多开唤醒、验签/探针失败诊断、先 IAM 后共存协调再清理真孤儿、独立态端口顺移与 `PORT_POOL_EXHAUSTED`、启动超时双阶段强收口 | [子方案 2 §4](coremail-dual-mode/02-shell-core-and-runtime-driver.md#4-闭环-1冷启动单实例端口与进程容错回路) |
| 闭环 2 | 企业 IAM 强门禁、续期、撤销与多账号隔离 | 零 DSH `@heluo/iam-core`（含可插拔 `TokenStore`）、Fail-Closed 断网分诊、登录窗中途取消端口回收、`<tenantEnv>-<accountHash>` 账号库与认证分区隔离、运行期撤权即时熔断 | [子方案 3 §1](coremail-dual-mode/03-iam-gate-and-native-coremail-auth.md#1-闭环-2企业-iam-强门禁续期撤销与多账号隔离回路) |
| 闭环 3 | Coremail 原生隔离窗首登、2FA 与后台静默续期 | 零明文密码经手、后端唯一加密落盘（`api-session.<shellId>.json`）、UDS/Named Pipe 鉴权 `AuthBroker`、主进程单点并发合并、隐藏窗免短信续期与主进程 CDP 弹窗拦截、30 天信任到期平滑升级 2FA | [子方案 3 §2](coremail-dual-mode/03-iam-gate-and-native-coremail-auth.md#2-闭环-3coremail-原生隔离窗首登2fa-与后台静默续期回路零-playwright) |
| 闭环 4 | 嵌入态/桌面态前端交互、安全隔离与休眠自愈 | 同源租约代理与独立态 `localApiToken` 回环防护、`?embed=` 保活、双向握手、外链防覆盖、3 类流式下载白名单、主帧剪贴板校验、休眠唤醒 SSE 重连 | [子方案 4 §1–§4](coremail-dual-mode/04-workspace-fusion-and-web-security.md) |
| 闭环 5 | 同机共存与跨进程并发锁 | 双壳运行状态与认证分区物理隔离、双文件排他锁（`instance.lock` + `instance-lock.json`）+ 鉴权本地控制通道（`focus` / `release-coremail`）、一键切换或安全接管 | [子方案 5 §1](coremail-dual-mode/05-coexistence-lifecycle-and-cross-network.md#1-闭环-5同机共存与跨进程并发锁回路) |
| 闭环 6 | 自动更新、数据迁移、失败回退与干净卸载 | Ed25519 验签、更新前 WAL checkpoint、Expand-Contract 双壳共享库兼容、分平台快照与 2 次崩溃看门狗回退、卸载保留数据显式询问 | [子方案 5 §2](coremail-dual-mode/05-coexistence-lifecycle-and-cross-network.md#2-闭环-6自动更新数据迁移失败回退与干净卸载回路) |
| 闭环 7 | 跨网切换（内网 `dev` ↔ 办公网 `office` ↔ 公网） | 遵循 `CORP-DSH-ARCH-008` 不静默跨网回退、历史本地库无缝衔接、双壳认证分区与单端 `sid` 自动续期衔接 | [子方案 5 §3](coremail-dual-mode/05-coexistence-lifecycle-and-cross-network.md#3-闭环-7跨网切换回路) |

---

## 4. 分阶段实施总路线

> PR 级跨仓增量拆分、Wave 0–3 并行泳道与逐波放行门禁详见 [子方案 9：双仓整体实施路线图与增量交付排期规范](coremail-dual-mode/09-implementation-roadmap.md)（CORP-DSH-DESIGN-032I）。

| 阶段 | 核心交付 | 关联子方案与跨仓跟踪 | 阶段门禁判据 |
| --- | --- | --- | --- |
| **Phase 0：底座抽离与契约冻结** | 抽离 `desktop-shell-core` + `RuntimeDriver` 及零 DSH 共享包 `@heluo/iam-core`（含 `IamAuthAdapter`）；冻结 `AuthBroker`、`POST /api/auth/session-import`、代理头、`heluo-dsh-mail/v1`、OS 共存锁与 `public-profile.json` | [子方案 2](coremail-dual-mode/02-shell-core-and-runtime-driver.md)、[子方案 3](coremail-dual-mode/03-iam-gate-and-native-coremail-auth.md) · `#928` / `#146` | 小原 Work 既有离线单测 100% 通过；`@heluo/iam-core` 零 DSH 依赖校验通过；跨仓契约字段冻结 |
| **Phase 1：原生认证窗与融合态闭环** | 实现 `coremail-login.mjs` + 本机 `AuthBroker`；完成上游 `#146` 与 `coremail-host` 单主控面板、代理、安全导航、下载守卫、前端双态响应式适配及「交给 Agent」聊天框直连联动 | [子方案 3](coremail-dual-mode/03-iam-gate-and-native-coremail-auth.md)、[子方案 4](coremail-dual-mode/04-workspace-fusion-and-web-security.md)、[子方案 7](coremail-dual-mode/07-responsive-layout-and-embed-adaptation.md)、[子方案 8](coremail-dual-mode/08-agent-handoff-and-chat-bridge.md) | 小原 Work 内置融合态零 Playwright 跑通首登、静默续期、三类下载、撤权熔断、`T-13..T-16` 布局验收与 `T-17..T-20` 聊天框直连验收 |
| **Phase 2：公网独立 APP 与双制包** | 实现 `CoremailStandaloneDriver`（驱动薄层 ~400–600 行，复用 `@heluo/iam-core` ~600–800 行）与双 `electron-builder` 制包清单，接入四端签名公证与公网更新源 | [子方案 2](coremail-dual-mode/02-shell-core-and-runtime-driver.md)、[子方案 5](coremail-dual-mode/05-coexistence-lifecycle-and-cross-network.md)、[子方案 6](coremail-dual-mode/06-packaging-ci-and-verification-matrix.md) | 构建期正则扫描校验独立包零 DSH、双桌面包零 Playwright Chromium；安装包体达标 |
| **Phase 3：三网真机与异常全量验收** | 离线故障注入覆盖 7 条闭环（`T-01..T-12`）；在内网 `dev`、办公网 `office` 与干净公网机分别完成实机验收归档 | [子方案 6](coremail-dual-mode/06-packaging-ci-and-verification-matrix.md) | 离线单测 + 故障注入 + 三网实机证据全绿，`pnpm check` 通过 |

---

## 5. 红线与证据边界

### 5.1 不可妥协的架构红线
- **严禁公网独立包携带 DSH**：公网独立邮件安装包内必须严格零 DSH 文件、零 Cordis 运行时，由构建期门禁自动拦截。
- **严禁桌面双包携带重复 Chromium**：小原 Work 与公网独立邮件安装包均不得打包 Playwright Chromium 二进制闭包。
- **严禁企业 IAM 门禁降级绕过（Fail-Closed）**：IAM 不可达、令牌撤销或登出时，必须立即阻断工作台与后台同步，绝不放行历史邮件或提供本地态绕过。
- **严禁截获或持久化用户邮箱明文密码**：Coremail 登录与 2FA 仅在隔离 `WebContentsView` 官方页面内完成，桌面壳与后端仅处理已验证的 `sid`、同源 Cookie 与会话令牌。
- **严禁卸载时擅自删除业务数据**：用户主目录下的 Coremail 本地业务数据目录只能由用户在卸载界面显式确认后清除。
- **严禁跨网静默回退**：遵循 `CORP-DSH-ARCH-008`，内网/办公网与公网之间不做静默切换。

### 5.2 证据边界
- **已核验（静态读码）**：`services/forge-desktop` 模块结构（Electron `44.7.0`、`iam-login.mjs` 隔离窗、`runtime.mjs`、`updater.mjs`、`navigation.mjs`、`power-monitor.mjs`、`shell/window-controller.mjs`、`shell/update-controller.mjs`）、`packages/forge-core-iam/package.json` 及上游 Coremail 套件的 `api-session.js`、`browser-session.js`、`login.js`、`dsh-host.js`、`webui/src/navigation.ts`。
- **待实测取证**：`coremail-login.mjs` 在 macOS/Windows/Linux 四端的 `persist:` 分区 30 天设备信任实测、公网 IAM 真实联调、四端签名公证包体积实测与三网真机验收（见 [子方案 6 §3](coremail-dual-mode/06-packaging-ci-and-verification-matrix.md#3-三网实机验收与证据归档清单)）。
