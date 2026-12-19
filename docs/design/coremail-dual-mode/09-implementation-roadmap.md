# 子方案 9：双仓整体实施路线图与增量交付排期规范

## 文档信息

| 项 | 内容 |
| --- | --- |
| 文档编号 | CORP-DSH-DESIGN-032I |
| 文档名称 | 子方案 9：双仓整体实施路线图与增量交付排期规范 |
| 版本 | V1.0.1 |
| 文档状态 | 评审稿 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-14 |
| 目标集成基线 | 按 [CORP-DSH-PLAN-049](../../plans/2026-12-14-coremail-standalone-decoupling-change-plan.md)（V1.1.1）切换为融合态干净分支 `codex/coremail-fusion-only`（合入 `main`，替代历史分支 `codex/coremail-platform-handoff` 与草案 PR `#942`） |
| 门禁 | 仅执行融合态交付波次（Phase 1 + 融合态零 Playwright 打包门禁 + 内网/办公网实机验收）；Wave 0 底座拆包（PR-01/PR-02）与 Wave 2 公网独立 APP（PR-07/PR-08 独立包部分）已正式取消 |

> **2026-12-14 范围收敛说明**：按 `CORP-DSH-PLAN-049` V1.1.1，本路线图已收敛为**小原 Work 融合态单线交付**：Wave 0（`@heluo/iam-core` 拆包与 `RuntimeDriver` 抽离）已回收拆平，Phase 2 公网独立 APP（PR-07 及 PR-08 独立包清单）已取消，仅保留融合态零 Playwright 打包门禁（`scanFusionBundle`）与 Phase 1 融合态闭环交付至 `codex/coremail-fusion-only`。
>
> 所属主设计：[Coremail「一壳两用」与双形态端到端闭环架构总方案](../coremail-dual-mode-architecture.md)（CORP-DSH-DESIGN-032 V1.0.0） · 统筹阶段：Phase 0–3 全周期 · 关联子方案：[子方案 2](02-shell-core-and-runtime-driver.md)（CORP-DSH-DESIGN-032B）、[子方案 3](03-iam-gate-and-native-coremail-auth.md)（CORP-DSH-DESIGN-032C）、[子方案 4](04-workspace-fusion-and-web-security.md)（CORP-DSH-DESIGN-032D）、[子方案 5](05-coexistence-lifecycle-and-cross-network.md)（CORP-DSH-DESIGN-032E）、[子方案 6](06-packaging-ci-and-verification-matrix.md)（CORP-DSH-DESIGN-032F）、[子方案 7](07-responsive-layout-and-embed-adaptation.md)（CORP-DSH-DESIGN-032G）、[子方案 8](08-agent-handoff-and-chat-bridge.md)（CORP-DSH-DESIGN-032H） · 跨仓议题：`hrygo/heluo-forge#928`、上游 Coremail 套件 `#146`。

---

## 1. 编制目的与跨仓协同原则

本路线图将 `CORP-DSH-DESIGN-032` 及其 8 份子方案（`032A`–`032H`）收口为面向 **`HeLuoForge`（`#928`）** 与 **上游 Coremail 套件（`#146`）** 两仓研发的可执行交付计划，明确阶段边界、PR 级增量拆分、跨仓契约汇合点与逐级放行门禁。

### 1.1 五项协同红线
1. **Forge 侧统一目标分支**：`HeLuoForge` 侧全周期实施（Wave 0–Wave 2 的 `PR-01`、`PR-02`、`PR-05`、`PR-06`、`PR-07`、`PR-08`）一律以 **`codex/coremail-platform-handoff`** 为目标集成基线分支——所有特性分支均基于该分支拉出，且所有 PR 的合并目标（base branch）均为 `codex/coremail-platform-handoff`，不得直接向 `main` 提交零散中途变更。
2. **契约先行冻结，再双仓并行**：Phase 0 先冻结 `RuntimeStdinHandshake`、`AuthBroker`、`POST /api/auth/session-import`、`heluo-dsh-mail/v1`（含 `sync.hostSidebarCollapsed`、`sync.capabilities.agentHandoff`、`handoffToAgent*`）与 `src/auth/login-state.js` 零 Node 依赖契约，避免两仓联调期反复返工。
3. **每波 PR 保持目标分支可构建、零回归**：Wave 0 底座抽离期间小原 Work 既有离线单测必须保持 100% 通过；上游 Coremail 套件前端改造必须保持 `?embed=desktop` 与传统 Web 态零回归，且 `global-tokens.test.ts` 全绿。
4. **安全红线内置于 CI 自动化门禁**：独立包零 DSH / 零 Cordis 正则门禁、双桌面包零 Playwright Chromium 正则门禁、以及「交给 Agent」零自动发送（静态源码扫描 + 运行时 Spy）门禁必须随对应 PR 同步落地，严禁事后补测。
5. **融合态先于独立态闭环**：Phase 1 先在小原 Work 内置融合态跑通零 Playwright 原生认证、双态响应式与聊天框直连；Phase 2 在稳定内核上薄层封装 `CoremailStandaloneDriver` 与双制包流水线；Phase 3 完成 `T-01..T-20` 全量故障注入与三网实机归档。

---

## 2. 跨仓关键路径与并行泳道图

```mermaid
flowchart LR
    P0["Phase 0: 底座抽离与契约冻结<br/>(Wave 0: PR-01, PR-02)"]

    subgraph P1 ["Phase 1: 原生认证与融合态全量闭环 (Wave 1: 双仓并行)"]
        direction TB
        P1A["PR-03 [上游 #146]<br/>AuthBroker 客户端 + AES-256-GCM<br/>dsh-host & local-session"]
        P1B["PR-04 [上游 #146]<br/>双态响应式 (032G)<br/>交给 Agent 直连 (032H)"]
        P1C["PR-05 [HeLuoForge #928]<br/>coremail-login + auth-broker<br/>导航/下载/电源自愈"]
        P1D["PR-06 [HeLuoForge #928]<br/>coremail-host 单主控面板<br/>bridge sync + AgentHandoff"]
    end

    subgraph P2 ["Phase 2: 公网独立 APP 与双制包 (Wave 2)"]
        direction TB
        P2A["PR-07 [HeLuoForge #928]<br/>CoremailStandaloneDriver + 共存锁<br/>独立态安全区 + 看门狗回退/卸载"]
        P2B["PR-08 [HeLuoForge #928]<br/>双 electron-builder 清单<br/>零 DSH / 零 Playwright CI 门禁"]
    end

    P3["Phase 3: 锁版、全量故障注入与三网实机验收<br/>(Wave 3: T-01..T-20 + dev/office/public 取证)"]

    P0 --> P1A
    P0 --> P1B
    P0 --> P1C
    P0 --> P1D
    P1A --> P1C
    P1B --> P1D
    P1C --> P2A
    P1D --> P2A
    P2A --> P2B
    P2B --> P3
```

---

## 3. 四阶段双仓实施矩阵（Phase 0–3）

| 阶段 | 对应子方案 | 上游 Coremail 套件（`#146`）核心交付 | `HeLuoForge`（`#928`）核心交付 | 跨仓汇合点与依赖规则 | 阶段放行门禁 |
| --- | --- | --- | --- | --- | --- |
| **Phase 0：底座抽离与契约冻结** | [子方案 2](02-shell-core-and-runtime-driver.md)、[子方案 3](03-iam-gate-and-native-coremail-auth.md) | 冻结跨进程与跨帧协议字段（`RuntimeStdinHandshake`、`AuthBroker`、`/api/auth/session-import`、`heluo-dsh-mail/v1`）并确认 `src/auth/login-state.js` 零 Node 依赖 | 抽离零 DSH 共享包 `packages/iam-core/`；`packages/forge-core-iam/` 改薄壳；`services/forge-desktop/` 抽离 `desktop-shell-core`、`RuntimeDriver`、`IamAuthAdapter` 与 `DshWorkspaceDriver` | 契约文档冻结后再并行开启 Wave 1；无跨仓构建阻断 | 小原 Work 既有离线单测 100% 通过；`@heluo/iam-core` 零 DSH / 零 keychain 硬依赖校验全绿 |
| **Phase 1：原生认证与融合态闭环** | [子方案 3](03-iam-gate-and-native-coremail-auth.md)、[子方案 4](04-workspace-fusion-and-web-security.md)、[子方案 7](07-responsive-layout-and-embed-adaptation.md)、[子方案 8](08-agent-handoff-and-chat-bridge.md) | ① 后端接入 `AuthBroker`、`api-session.<shellId>.json`（AES-256-GCM）、`POST /api/auth/session-import`、`dsh-host.js` 代理加固与 CLI 动态 `playwright-core`；② 前端完成 `embed-mode.ts`、Token 覆写、`@container` 窄屏自愈及 `agent-handoff.ts` 与全部 11 处「交给 Agent」入口分流 | ① `coremail-login.mjs`（持久化隔离窗 + CDP 弹窗拦截）与 `auth-broker.mjs`（UDS/Named Pipe + Single-Flight）；② `navigation.mjs` / `window-controller.mjs` / `power-monitor.mjs`（3 类流式下载白名单、主帧剪贴板、休眠 SSE 自愈）；③ `scripts/lib/coremail-host/` 单主控面板、`mail-panel-bridge.mjs` 边沿去重 `sync` 与 `AgentHandoffController` | 上游先合入并输出预发布/联调产物（后端运行时 + `webui/dist`），`HeLuoForge` 集成联调融合态全链路 | 零 Playwright 跑通融合态首登/2FA/静默续期与撤权熔断；`T-04..T-08`、`T-13..T-16`（融合态）、`T-17..T-20` 全绿；防自动发送静态扫描 + 运行时 Spy 为 `0`；`global-tokens.test.ts` 全绿 |
| **Phase 2：公网独立 APP 与双制包** | [子方案 2](02-shell-core-and-runtime-driver.md)、[子方案 5](05-coexistence-lifecycle-and-cross-network.md)、[子方案 6](06-packaging-ci-and-verification-matrix.md)、[子方案 7](07-responsive-layout-and-embed-adaptation.md) | 配合收口独立态边界回归（如 `localApiToken` + `Host` 回环校验、无 DSH 环境路由与降级） | ① `CoremailStandaloneDriver`（`EmbeddedIamAdapter`、`30812..30819` 端口池、`webRequest` 注入 `localApiToken`）；② `window-chrome.mjs` 独立态 macOS/Windows 安全区注入；③ 双文件排他锁（`instance.lock` + `instance-lock.json`）、Control Socket（`focus`/`release-coremail`）、Ed25519 更新 + WAL + `boot-watchdog.json` 回退 + 干净卸载；④ `electron-builder.coremail.yml` 双制包清单与 CI 正则门禁 | 依赖 Phase 1 融合态与上游主干 `webui/dist` 稳定 | 构建期正则扫描全绿（**独立包零 DSH / 零 Cordis**、**双桌面包零 Playwright Chromium**）；单平台独立包体 `~160–190 MB`；`T-01..T-03`、`T-09..T-12`、`T-16`（独立态）全绿 |
| **Phase 3：三网真机与异常全量验收** | [子方案 6](06-packaging-ci-and-verification-matrix.md) | 发布上游正式 Release Tag 供双桌面包锁定依赖 | 执行 `T-01..T-20` 全量离线故障注入回归；在 **内网 `dev`**、**办公网 `office`**（含同机双包共存）与 **干净公网机 `public`**（零 DSH/Node/Playwright）完成四端实机取证并归档至 `docs/design/verification/` | 双仓锁版（Tag/Release）后启动三网实机验收 | `T-01..T-20` 全绿、`pnpm check` 与文档门禁全绿、三网实机验收证据归档签核 |

---

## 4. PR 级增量执行波次与文件映射清单

> 分支约定：下表中所有 `HeLuoForge` 仓 PR（`PR-01`、`PR-02`、`PR-05`、`PR-06`、`PR-07`、`PR-08`）均以 `codex/coremail-platform-handoff` 为拉出基线与 PR 合并目标分支。

### 4.1 Wave 0：底座抽离（串行，2 个 PR）

| PR 编号 | 仓库 | 前置依赖 | 涉及精确路径 | 核心验收命令与判据 |
| --- | --- | --- | --- | --- |
| **PR-01** | `HeLuoForge` | 无 | `packages/iam-core/`（Create）、`packages/forge-core-iam/`（Modify） | `@heluo/iam-core` 零 `engines.dsh` / 零 keychain 硬依赖；`packages/forge-core-iam` 既有单测 100% 通过 |
| **PR-02** | `HeLuoForge` | PR-01 | `services/forge-desktop/src/shell.mjs`、`src/iam-login.mjs`、`src/shell/{context,environment,first-run-controller,workspace-controller,lifecycle-controller,update-controller}.mjs`、`drivers/dsh-workspace-driver.mjs`（Create） | `services/forge-desktop` 既有离线单测 100% 通过；`startShell()` 无硬编码 DSH 专属参数 |

### 4.2 Wave 1：原生认证与融合态闭环（双仓并行，4 个 PR）

| PR 编号 | 仓库 | 前置依赖 | 涉及精确路径 | 核心验收命令与判据 |
| --- | --- | --- | --- | --- |
| **PR-03** | 上游 Coremail 套件 | Phase 0 契约冻结 | `src/auth/{browser-session,login,api-session}.js`、`src/auth/login-state.js`（Reuse）、`src/managed/{dsh-host,local-session}.js`、`packages/dsh-mail/client.js` | `AuthBroker` 客户端、AES-256-GCM 唯一落盘、`POST /api/auth/session-import`、`dsh-host.js` 阻断 `403` 与 CLI 动态 `playwright-core` 单测全绿（支撑 `T-04`、`T-05`、`T-07`） |
| **PR-04** | 上游 Coremail 套件 | Phase 0 契约冻结 | `webui/vite.config.ts`、`webui/src/{embed-mode.ts,agent-handoff.ts,main.tsx,App.tsx,navigation.ts,local-session.ts,realtime.ts}`、`webui/src/styles/{tokens,today,mail-workspace,search}.css`、`webui/src/index.css`、`webui/src/components/{Header,AgentPromptAction,MailDetail,ThreadDetail,DailyScheduleGuide}.tsx` 及对应测试 | `pnpm --dir webui test -- --run src/global-tokens.test.ts src/components/AgentPromptAction.test.tsx src/components/MailDetailAgentPrompts.test.tsx src/components/MailDetail.test.tsx src/components/ThreadDetail.test.tsx` 与 `embed-*.test.*` 全绿（支撑 `T-13..T-15`、`T-17..T-20`） |
| **PR-05** | `HeLuoForge` | PR-02、PR-03（联调） | `services/forge-desktop/src/{coremail-login.mjs,auth-broker.mjs}`（Create）、`src/{navigation.mjs,power-monitor.mjs}`、`src/shell/window-controller.mjs` | 原生持久化隔离窗、CDP 弹窗拦截、Single-Flight 静默续期、3 类流式下载白名单、主帧剪贴板与休眠 SSE 自愈单测全绿（支撑 `T-04..T-08`） |
| **PR-06** | `HeLuoForge` | PR-02、PR-04（联调） | `scripts/lib/coremail-host/{client.js,mail-panel-bridge.mjs}`、`scripts/lib/coremail-host/test/agent-handoff.test.mjs`（Create） | `node --test scripts/lib/coremail-host/test/agent-handoff.test.mjs` 全绿；静态扫描零 `.submit(`/`requestSubmit(`/`conversation.send(`/合成 `Enter` + 运行时 Spy 为 `0`（支撑 `T-16` 融合态、`T-17..T-20`） |

### 4.3 Wave 2：公网独立 APP 与双制包（串行，2 个 PR）

| PR 编号 | 仓库 | 前置依赖 | 涉及精确路径 | 核心验收命令与判据 |
| --- | --- | --- | --- | --- |
| **PR-07** | `HeLuoForge` | PR-05、PR-06 | `services/forge-desktop/drivers/coremail-standalone-driver.mjs`（Create）、`src/window-chrome.mjs`、`src/shell/{lifecycle-controller,update-controller}.mjs`、`src/orphan-reclaim.mjs` | 独立态端口池 `30812..30819`、`localApiToken` `webRequest` 注入、macOS/Windows 安全区、双文件排他锁 + Control Socket、看门狗回退与干净卸载单测全绿（支撑 `T-01..T-03`、`T-09..T-12`、`T-16` 独立态） |
| **PR-08** | `HeLuoForge` | PR-07 | `services/forge-desktop/electron-builder.coremail.yml`（Create）、CI 制包与正则门禁脚本及夹具测试 | 四端双制包产出绿灯；独立包零 DSH 正则门禁、双桌面包零 Playwright 正则门禁与夹具单测全绿；独立包体 `~160–190 MB` |

### 4.4 Wave 3：锁版与三网真机验收

1. **双仓锁版**：上游 Coremail 套件发布正式版本号（Tag/Release），`HeLuoForge` 锁定该版本并触发全量四端双制包。
2. **离线全量回归**：一次性执行 `T-01..T-20` 全量离线单测与故障注入矩阵，以及 `pnpm check` 和 `node scripts/check-docs.mjs`。
3. **三网真机实测与归档**：按 [子方案 6 §3](06-packaging-ci-and-verification-matrix.md#3-三网实机验收与证据归档清单) 在内网 `dev`、办公网 `office` 与干净公网机 `public` 完成四端实机取证，归档至 `docs/design/verification/` 后正式放行生产分发。

---

## 5. 跨仓联调风险与回退护栏

| 风险项 | 触发条件 | 缓解与回退护栏 |
| --- | --- | --- |
| **跨仓协议版本漂移** | 上游 `webui/dist` 与 `HeLuoForge` 宿主未同步升级 | `heluo-dsh-mail/v1` 所有新增字段（`hostSidebarCollapsed`、`capabilities.agentHandoff`、`handoffToAgent*`）均保持向后兼容可选语义，旧宿主自动无损退回剪贴板与默认列宽 |
| **独立包误带 DSH 或 Playwright 闭包** | 依赖传递引入 `@cordisjs`、`forge-core-iam` 或 `playwright-core` | Wave 2 PR-08 在 CI 构建后直接扫描解压文件树与 `package.json` 依赖树，命中即阻断发布 |
| **大库更新/切换账号中途被强杀导致 WAL 损坏** | 停服超时过短 | 统一遵循两级超时（`5s` 展示 WAL checkpoint 进度，`30s` 硬上限），并通过 `boot-watchdog.json` 在连续 2 次启动失败时自动回退 |
| **同机双包并发写同一本地 SQLite 库** | 办公网用户同时打开小原 Work 与公网独立 APP | 仅在通过 IAM 门禁后协调 `<HOME>/.coremail-local/instance.lock` + `instance-lock.json` 与 Control Socket（`focus` / `release-coremail` 不杀 DSH） |
