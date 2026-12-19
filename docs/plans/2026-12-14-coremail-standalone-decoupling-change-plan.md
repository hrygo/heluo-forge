# Coremail 独立桌面端解耦与范围收敛变更方案

## 文档信息

| 项 | 内容 |
| --- | --- |
| 文档编号 | CORP-DSH-PLAN-049 |
| 文档名称 | Coremail 独立桌面端解耦与范围收敛变更方案 |
| 版本 | V1.1.1 |
| 文档状态 | 生效 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 负责 | Heluo Forge 平台组 |
| 审核 | 项目负责人 |
| 批准 | 项目负责人 |
| 确认人 | 项目负责人 |
| 确认日期 | 2026-12-14 |
| 确认事项 | 批准 `CORP-DSH-PLAN-049` 及四项边界决策：D-1a 放弃 `packages/iam-core/`、D-1b 放弃 `RuntimeDriver` / `DshWorkspaceDriver`、D-2 移除 `coexistence-lock.mjs` 与 `isHeldByLiveCoexistenceLock`、D-3 放弃 `CORP-DSH-DESIGN-035` 方案 C |
| 适用范围 | `HeLuoForge` 仓库 Coremail 融合态交付分支、`CORP-DSH-DESIGN-032` 系列文档及 PR `#953`（`CORP-DSH-DESIGN-035`）重构 |
| 最后更新 | 2026-12-14 |
| 门禁 | 全部边界决策（D-1a / D-1b / D-2 / D-3）已拍板锁定；落地后须满足 `node --run check:static`、`node scripts/check-docs.mjs`、全仓零独立壳残留扫描、全量受影响离线单测及宿主机 Node 24 LTS + Ed25519 签名门禁全绿 |

> 编制依据：2026-12-14 项目方向性范围收敛决策（邮件独立 App 不再使用本项目 Electron 壳打包，且确认放弃 `packages/iam-core/`、`RuntimeDriver` 壳抽象层、移除 `coexistence-lock.mjs` 及 `isHeldByLiveCoexistenceLock`、放弃 `CORP-DSH-DESIGN-035` 双形态零依赖壳内核方案 C）；`codex/coremail-platform-handoff-rebased`（`de07681a`）代码库真值核查；EGM 三路对抗审查（战略范围、实施就绪、代码库审计）结论；上游 Coremail 套件 `v1.26.0` 既定协议边界。
>
> 关联文档：[Coremail 双形态架构总方案](../design/coremail-dual-mode-architecture.md)（`CORP-DSH-DESIGN-032` 及 `01`–`09` 子文档）、[Coremail 双形态验证记录](../design/verification/coremail-dual-mode.md)、[企业配置单一声明与统一载体实施方案](2026-12-10-enterprise-config-single-source.md)（`CORP-DSH-PLAN-043`）、PR `#953`（`docs/design/client-data-collection.md` `CORP-DSH-DESIGN-035` 与 `docs/design/README.md`）。

## 1. 变更背景与目标

### 1.1 方向性调整
原 Coremail 双形态方案（`CORP-DSH-DESIGN-032`）规划基于 `HeLuoForge` 仓库的 `services/forge-desktop` Electron 壳，同时打包交付两款桌面产物：
1. **小原 Work 融合态**：将上游 Coremail 套件的后端运行时与前端页面内嵌至小原 Work 桌面端右侧邮件面板，支持单点登录桥接与 Agent 协同。
2. **邮件独立 App 形态**：复用 `services/forge-desktop` 壳、通过 `electron-builder.coremail.yml` 与 `coremail-main.mjs` 打包一款脱离小原 Work 界面的独立邮件桌面应用。

2026-12-14 项目方向调整明确：**邮件独立 App 不再使用本项目的 Electron 壳进行打包，后续在独立项目或上游体系中另行实现。** 同步确认：**放弃**为双壳共存引入的 `packages/iam-core/` 拆包、`RuntimeDriver` / `DshWorkspaceDriver` 壳抽象层、**移除** `coexistence-lock.mjs` 与 `orphan-reclaim.mjs` 内未启用的 `isHeldByLiveCoexistenceLock`，以及放弃 PR `#953`（`CORP-DSH-DESIGN-035`）中基于双形态假设的零依赖壳采集内核方案 C。

### 1.2 本次收敛目标
- **彻底去双壳抽象税**：`HeLuoForge` 仓库回归单一「小原 Work 融合态」职责，不仅剥离独立邮件壳打包与启动代码，同时回收 Wave 0 为双壳引入的 `packages/iam-core/` 与 `RuntimeDriver` 抽象层，移除死代码 `coexistence-lock.mjs`，恢复主干精简架构。
- **跨文档与 PR 架构级对齐**：对 `CORP-DSH-DESIGN-032`（总方案、`01`–`09` 子文档及验证记录）执行逐篇归档/修订；对 `CORP-DSH-DESIGN-035`（PR `#953`）放弃方案 C 并转向单形态轻量采集架构重构（升至 `V0.2.0`）；同步收敛所有关联 PR 与 Issue。
- **上游零回滚边界**：上游 Coremail 套件 `v1.26.0` 已锁版合入，不回滚其已冻结协议与产物；其中面向独立壳的适配接口保留在上游冻结态，待未来新独立邮件 App 接管消费。

### 1.3 非目标（Out of Scope）
- 不修改或回滚上游 Coremail 套件已发布的 `v1.26.0` 协议与构建产物。
- 不在本方案中设计「未来独立邮件 App」的新技术选型或独立仓架构（仅在相关设计文档中标注「后续独立演进」）。
- 不改动小原 Work 融合态既有业务能力（离线构建包组装、内嵌 Coremail 运行时、认证桥接、邮件面板与 Agent 协同）。

## 2. 架构边界决策矩阵

| 编号 | 决策主题 | 当前状态 | 已锁定方案 | 级联影响说明 |
| --- | --- | --- | --- | --- |
| **D-1a** | `packages/iam-core/` 零 DSH 共享拆包 | **已拍板：放弃（回收）** | 将 `packages/iam-core/src/*` 收回 `packages/forge-core-iam/src/`，删除 `packages/iam-core/`，同步还原 `scripts/lib/private-bundle.mjs`、`scripts/lib/release-config.mjs`、`scripts/lib/shared-core-packages.mjs`、`scripts/build-enterprise-bundle.mjs`、`pnpm-lock.yaml` 及相关单测 | 消除冗余子包与额外校验链路；`packages/forge-core-iam/` 恢复自包含单源实现 |
| **D-1b** | `RuntimeDriver` / `DshWorkspaceDriver` 壳抽象层 | **已拍板：放弃（拆平）** | 删除 `services/forge-desktop/drivers/`（含 `dsh-workspace-driver.mjs` 与 `coremail-standalone-driver.mjs`），将融合态装配逻辑还原回 `services/forge-desktop/src/main.mjs` 与 `shell.mjs` / `shell/first-run-controller.mjs` 原生直连结构，删除 `driver-abstraction.test.mjs` | 彻底消除单实现抽象层与 `fake-electron.mjs` 中驱动包装开销 |
| **D-2** | 同机多实例共存锁与 ControlServer 协议（`coexistence-lock.mjs` 及 `orphan-reclaim.mjs` 内 `isHeldByLiveCoexistenceLock`） | **已拍板：移除（选项 B）** | 删除 `services/forge-desktop/src/coexistence-lock.mjs`（323 行）并移除 `orphan-reclaim.mjs` 末尾 7 行 `isHeldByLiveCoexistenceLock`，完整保留 `orphan-reclaim.mjs` 原生主体 | 零破坏小原 Work 融合态与上游 Coremail 套件 `v1.26.0` 兼容（上游 `coexistence-attach.mjs` 为被动客户端），彻底消除 0 调用死代码 |
| **D-3** | `CORP-DSH-DESIGN-035`（PR `#953`）采集架构选型 | **已拍板：放弃方案 C** | 放弃为双形态设计的「零 DSH / 零 Cordis / 零 IAM 独立壳采集内核（方案 C）」，PR `#953` 转向面向小原 Work 单形态的更轻量采集架构重审与重构，版本升级至 `V0.2.0` | 解绑 `PR #953` 对 `coremail-main.mjs`、`public-profile.json`、`runtimeOwnership` 及 `packaging-gates.mjs` 独立包门禁的全部依赖 |


## 3. 代码与构建清理清单（基于 `codex/coremail-platform-handoff-rebased`）

> 以下清单已同步落实 **D-1a（放弃 `packages/iam-core/`）**、**D-1b（放弃 `RuntimeDriver` / `DshWorkspaceDriver`）**；**D-2** 条目以「更新推荐的选项 B（移除死代码）」标出并注明若选 A 时的保留项。

### 3.1 直接删除
| 文件路径 | 精确规模与真实引用核查 | 删除理由 |
| --- | --- | --- |
| `services/forge-desktop/src/coremail-main.mjs` | 312 行；独立邮件 App 主进程入口 | 不再由本壳启动/打包独立邮件 App |
| `services/forge-desktop/drivers/coremail-standalone-driver.mjs` | 506 行；独立邮件 App 的 `RuntimeDriver` 实现 | 无独立壳消费方 |
| `services/forge-desktop/drivers/dsh-workspace-driver.mjs` | 343 行；融合态 `RuntimeDriver` 包装层 | **D-1b 已拍板放弃**：逻辑拆平回 `main.mjs` / `shell.mjs` 原生结构 |
| `services/forge-desktop/electron-builder.coremail.yml` | 77 行；第 7 行 `extraMetadata.main: src/coremail-main.mjs` 为独立壳真实入口；第 39–40 行引用 `resources/public-profile.json`（实测该文件不存在，无需清理 `resources/`） | 不再产独立邮件安装包 |
| `services/forge-desktop/src/boot-watchdog.mjs` | 99 行；实测非文档目录中仅被 `coremail-standalone.test.mjs:28` 导入，未被 `coremail-main.mjs` 或任何生产代码引用 | 随独立壳测试一并安全删除 |
| `services/forge-desktop/test/coremail-standalone.test.mjs` | 802 行；混合独立驱动、端口池、`boot-watchdog`、`standaloneChromeInjectionScript`、`coexistence-lock`、`dev` 隔离区用例 | 删除独立壳全部用例；若 D-2 选 A，则将 `coexistence-lock` 与 `dev` 隔离区用例迁至 `services/forge-desktop/test/coexistence-and-isolation.test.mjs`；若 D-2 选 B，仅将融合态 `dev` 隔离区断言迁入 `shell-coremail.test.mjs` 后整文件删除 |
| `services/forge-desktop/test/driver-abstraction.test.mjs` | 含 `mode: 'coremail-standalone'`（L22/141/170）与 `RuntimeDriver` 契约单测 | **D-1b 已拍板放弃**：随驱动抽象层一并移除 |
| `packages/iam-core/`（整目录） | 含 `src/*`、`package.json`、`README.md` 及 `test/package-shape.test.mjs`、`test/token-store-and-state.test.mjs`（L54 含 `coremail-standalone`） | **D-1a 已拍板放弃**：源码收回 `packages/forge-core-iam/src/` 后删除整包 |
| `services/forge-desktop/src/coexistence-lock.mjs`（视 D-2 拍板） | 323 行；实测在删去独立壳后于 `HeLuoForge` 生产代码中 **0 调用** | **D-2 推荐选项 B**：消除死代码（若 D-2 选 A 则保留） |

### 3.2 裁剪、重构与回收
| 文件路径 | 精确规模与调整内容 |
| --- | --- |
| `services/forge-desktop/src/window-chrome.mjs` | 391 行；移除 L341 `export function standaloneChromeInjectionScript(...)` 及独立窗口安全区注入逻辑，保留融合态样式与交互逻辑 |
| `services/forge-desktop/src/packaging-gates.mjs` | 73 行；移除 `scanStandaloneBundle` 定义与「独立包零 DSH / 零 Cordis / 零 `iam-core`」校验逻辑；保留 `scanFusionBundle`（小原 Work 安装包零 Playwright Chromium 门禁） |
| `services/forge-desktop/scripts/check-packaging-gates.mjs` | 98 行；移除 L5 `scanStandaloneBundle` 导入；锁定 L85 CLI 签名为 `node check-packaging-gates.mjs fusion <unpackedDir> [packageJsonPath]`（传入 `standalone` 直接非零退出并报错） |
| `services/forge-desktop/test/packaging-gates.test.mjs` | 173 行；移除 `scanStandaloneBundle` 与 `electron-builder.coremail.yml` 用例，保留并补充 `scanFusionBundle` 与新 CLI 正/反向断言 |
| `services/forge-desktop/src/main.mjs`、`shell.mjs`、`shell/first-run-controller.mjs`、`test/helpers/fake-electron.mjs` | **D-1b 拆平回收**：实测 `main.mjs`（417 行）本就不含 `coremail-main.mjs` 启动分支；移除 `createDshWorkspaceDriver` 包装，将融合态装配直接还原回 `main.mjs` / `shell.mjs` 原生直连形态 |
| `packages/forge-core-iam/`（`src/*`、`package.json`、`test/client-headers.test.mjs`） | **D-1a 回收**：将原 `re-export` 还原为 `packages/forge-core-iam/src/` 真实实现，移除 `package.json` 对 `@heluo/iam-core` 的 workspace 依赖 |
| `scripts/lib/private-bundle.mjs`、`scripts/lib/release-config.mjs`、`scripts/lib/shared-core-packages.mjs`、`scripts/build-enterprise-bundle.mjs`、`pnpm-lock.yaml` 及 `tests/{check-repo,env-contract,private-bundle,private-bundle-boundary}.test.mjs` | **D-1a 回收**：将引用路径从 `packages/iam-core/src/*` 还原为 `packages/forge-core-iam/src/*`，移除 `SHARED_CORE_PACKAGES` 中的 `iam-core` 及对应校验用例 |
| `services/forge-desktop/src/orphan-reclaim.mjs`（视 D-2 拍板） | 279 行；**完整保留主体**（小原 Work `main.mjs:29` 与 `workspace-controller.mjs` 原生依赖）；若 D-2 选 B，仅移除末尾 L273–279 未被生产代码调用的 `isHeldByLiveCoexistenceLock` 辅助函数 |

> **已核实无需改动**：根 `package.json`、`services/forge-desktop/package.json` 与 `.github/` 工作流经全仓检索均不含任何独立邮件壳打包脚本或 CI Job，无需修改。

### 3.3 完整保留（小原 Work 融合态核心能力与回归基线）
- 构建与准备链路：`scripts/build-employee-package.mjs`、`scripts/prepare-coremail.mjs`、`scripts/lib/coremail-*`、`packages/forge-enterprise-bundle/src/managed-activation.mjs`
- 桌面端融合态运行时与认证：`services/forge-desktop/src/{main.mjs,coremail-connect.mjs,coremail-runtime.mjs,coremail-login.mjs,auth-broker.mjs,navigation.mjs,power-monitor.mjs,orphan-reclaim.mjs}`、`services/forge-desktop/src/shell/window-controller.mjs`
- 融合态面板与 Agent 协同桥接：`scripts/lib/coremail-host/{mail-panel-bridge.mjs,client.js,test/agent-handoff.test.mjs}`
- 融合态核心回归单测基线：`services/forge-desktop/test/shell-coremail.test.mjs`（686 行，纯融合态单测，实测零独立壳引用）、`services/forge-desktop/test/orphan-reclaim.test.mjs`、`services/forge-desktop/test/shell-workspace.test.mjs`

## 4. 设计文档同步收敛方案

### 4.1 `CORP-DSH-DESIGN-032` 逐篇处置矩阵
涉及 `docs/design/coremail-dual-mode-architecture.md`、`01`–`09` 子文档及 `docs/design/verification/coremail-dual-mode.md`，严禁在「双形态」立论壳子内强行删改导致标题与论据自相矛盾：

| 文档 | 编号 | 处置动作 | 具体修订要求 |
| --- | --- | --- | --- |
| `docs/design/coremail-dual-mode-architecture.md` | `032` | **标注范围收敛 + 修订** | 文档头明示「2026-12-14 经 `CORP-DSH-PLAN-049` 收敛：取消一壳两用独立邮件打包、回收 `@heluo/iam-core` 与 `RuntimeDriver`，本仓仅交付小原 Work 融合态」；保留融合态架构与契约总览，将独立形态章节标注「已解耦（历史决策归档）」 |
| `01-form-selection-and-tco.md` | `032A` | **历史决策归档** | 文档状态标为「历史归档（被 `CORP-DSH-PLAN-049` 取代）」，顶部声明 A1 一壳两用选型已于 2026-12-14 终止，不再原地改写 TCO 论证 |
| `02-shell-core-and-runtime-driver.md` | `032B` | **部分作废 + 融合态基线保留** | 标注 `RuntimeDriver` / `CoremailStandaloneDriver` / `public-profile.json` 已按 D-1b 回收；保留小原 Work 融合态目录规范与冷启动契约 |
| `03-iam-gate-and-native-coremail-auth.md` | `032C` | **融合态修订** | 移除独立壳纯 Coremail 门禁与 `@heluo/iam-core` 独立拆包表述，还原为 `packages/forge-core-iam` + `coremail-login.mjs` + `AuthBroker` 融合态认证闭环 |
| `04-workspace-fusion-and-web-security.md` | `032D` | **核心保留 + 小修** | 保留小原 Work 融合态主控面板、同源反代与 `heluo-dsh-mail/v1` 协议；移除独立态 `localApiToken` `webRequest` 注入小节 |
| `05-coexistence-lifecycle-and-cross-network.md` | `032E` | **依 D-2 修订** | 移除 `boot-watchdog.json` 独立壳回退与 `public` 独立端三网切换章节；若 D-2 选 B，标注共存锁由上游 Coremail 套件客户端与未来独立 App 侧自行对接，本仓仅保留 `orphan-reclaim` |
| `06-packaging-ci-and-verification-matrix.md` | `032F` | **裁剪修订** | 移除 `electron-builder.coremail.yml` 与 `scanStandaloneBundle` 零 DSH 门禁；保留小原 Work `scanFusionBundle` 零 Playwright 门禁与融合态验收用例 |
| `07-responsive-layout-and-embed-adaptation.md`、`08-agent-handoff-and-chat-bridge.md` | `032G`、`032H` | **核心保留 + 轻修** | 移除 Phase 2 独立壳 `window-chrome.mjs` 安全区联调段落；融合态响应式与「交给 Agent」直连规范完整保留 |
| `09-implementation-roadmap.md`、`docs/design/verification/coremail-dual-mode.md` | `032I`、验证记录 | **裁剪修订** | 标记 Wave 0 拆包与 Phase 2（PR-07/PR-08）已按 `CORP-DSH-PLAN-049` 取消；Wave 3 验收清单收敛为小原 Work 融合态全量验证 |

### 4.2 `CORP-DSH-DESIGN-035`（PR `#953`）架构重审与重构方案
已拍板 **放弃方案 C（双形态零依赖壳采集内核）**。PR `#953`（分支 `docs/client-data-collection-design`）须在替代 `#942` 的新 PR 合入 `main` 后 rebase 并升级至 **`V0.2.0`**（同步更新 `docs/design/README.md` 版本号），逐点重构 `docs/design/client-data-collection.md` 全部 10 处强耦合位置：
1. **L19 / L21（编制依据与关联文档）**：去除对旧 PR `#942` 与「一壳两用」前提的绑定，改引 `CORP-DSH-PLAN-049` 与融合态基线。
2. **L25 / L28（架构概述）**：移除「与 Coremail 公网独立桌面端统一采集」「零 DSH / 零 Cordis / 零 `@heluo/iam-core` 双形态壳内核」表述，聚焦小原 Work 单形态桌面端。
3. **L37–40（§1.1 约束表）**：删除硬编码的 `codex/coremail-platform-handoff` 分支名、三网分态中 `public` 独立壳行与同机共存强假设。
4. **L52–54（选型对比表）**：**重构架构选型**——放弃以「兼容 `public` 独立端」为由强推的方案 C，在单一小原 Work 形态下重新收敛为轻量融合态采集方案（如「网关既有用量聚合 + DSH Harness 采集器 + 小原 Work 主进程极简生命周期/崩溃事件上报」）。
5. **L62 / L79（Mermaid 架构图与传输路由）**：删除 `M2["Coremail 独立壳 coremail-main.mjs"]` 与 `T2["public 公网独立态"]` 节点及连线。
6. **L215 / L222 / L226–227（§6 标题与事件契约）**：标题去掉「双形态」；移除 `appMode` 中 `coremail-standalone` 枚举；依 D-2 决议决定是否移除 `runtimeOwnership (owner/attached)` 字段。
7. **L246（`packaging-gates.mjs` 门禁）**：删除「构建 `public` 独立 Coremail 包断言零 `telemetry-harness.mjs` 且 `public-profile.json` 无内网域名」条款。
8. **L256（Wave 1 交付范围）**：将「Wave 1：双形态壳内核 + Harness 资产盘点」重构为面向小原 Work 单形态的波次计划。
9. **L262（验收判据）**：移除 `public`（Coremail 独立）与同机共存四场景判据，收敛为小原 Work 融合态（`dev` / `office`）验收。
10. **L270（待决项表）**：将「`public` 公网独立端是否开放匿名遥测外联」标记为「已移出本仓范围，待未来独立邮件 App 立项时单独评审」。


## 5. GitHub PR 与 Issue 逐项处置计划

| 对象 | 当前状态 | 目标终态动作 | 前置条件与操作说明 |
| --- | --- | --- | --- |
| **PR 1（新开替代 PR，替代 `#942`）** | 待创建（基于 `codex/coremail-platform-handoff-rebased`） | **先合入 `main`** | 包含 §3 全部代码清理/回收（含 D-1a/D-1b/D-2 落地）、§4.1 `CORP-DSH-DESIGN-032` 逐篇收敛与本方案 `CORP-DSH-PLAN-049`；宿主机 Node 24 LTS 全绿 + Ed25519 签名后合入 |
| **PR `#942`**（`codex/coremail-platform-handoff -> main`） | Draft，5 冲突且禁止 force-push，签名失败 | **归档 Tag 后关闭（`Close as not planned`）** | 关闭前对清理前基线 `814760ad` 打只读归档 Tag `archive/coremail-standalone-pre-decouple-2026-12-14`；在 `#942` 留言指向 PR 1 与 `CORP-DSH-PLAN-049` 后关闭 |
| **PR 2（PR `#953`）**（`docs/client-data-collection-design -> main`） | Draft，可合并，签名失败 | **PR 1 合入后 rebase 重构并合入** | 待 PR 1 合入 `main` 后 rebase 最新主干，按 §4.2 放弃方案 C 并重构 `CORP-DSH-DESIGN-035` 至 `V0.2.0`（同步 `docs/design/README.md`），宿主机补签后推送 |
| **Issue `#928`**（Coremail Epic，Open） | 含独立邮件 App 目标 | **缩窄范围（`Re-scope to fusion-only`）** | 更新 Epic 描述与子任务边界，声明独立邮件 App 脱离本壳另行实施，本 Epic 聚焦小原 Work 融合态交付 |
| **Issue `#935`**（Wave 2，Closed） | 已关闭，含独立壳实现记录 | **保持关闭 + 补审计说明评论** | 补充 1 条评论引用 `CORP-DSH-PLAN-049` 与归档 Tag，说明独立壳代码及 Wave 0 拆包已按方向调整回收 |
| **Issue `#936`**（Wave 3 验证，Open） | 含独立邮件包安装/零 DSH 验收项 | **缩窄范围（`Re-scope to fusion-only`）** | 裁剪独立邮件包验收条目，聚焦小原 Work 融合态端到端验证与 `scanFusionBundle` 零 Playwright Chromium 门禁 |
| **Issue `#949`–`#952`**（数据采集 Epic 及 Wave 0–2） | 引用 `CORP-DSH-DESIGN-035` 方案 C | **同步重构范围（`Re-scope to single-mode`）** | 随 PR `#953`（`V0.2.0`）同步修订 Epic `#949` 及 Wave 0–2（`#950`–`#952`）描述，去除双形态独立壳采集任务 |
| **上游 Coremail 套件追踪 Issue `#149`** | Open（上游 `v1.26.0` 已锁版合入） | **仅留言同步边界（`Hand-off / Note only`）** | 不修改上游代码与状态；留言说明上游 `v1.26.0` 协议与产物保持冻结不变，本仓不再承担其独立桌面壳打包 |

## 6. 执行顺序与可执行验证门禁

1. **阶段 0 — 决策锁定与工作区隔离（当前阶段）**
   - 确认 **D-2** 最终选项（D-1a、D-1b、D-3 均已锁定）。
   - 执行任何代码改动前，将本地未跟踪的 `docs/design/client-data-collection.md` 移出/暂存至安全备份路径（严禁混入 PR 1 的 `codex/coremail-platform-handoff-rebased` 提交）。
   - 为 `814760ad` 创建只读归档 Tag：`git tag -a archive/coremail-standalone-pre-decouple-2026-12-14 814760ad -m "Pre-decouple baseline for CORP-DSH-PLAN-049"`。
2. **阶段 1 — 代码清理与抽象层回收（PR 1 分支 `codex/coremail-platform-handoff-rebased`）**
   - 按 §3.1/§3.2 依次执行：删除独立壳文件 → 拆平 D-1b（`drivers/` 回合 `main.mjs`/`shell.mjs`）→ 回收 D-1a（`packages/iam-core/` 回合 `packages/forge-core-iam/`）→ 按 D-2 决议清理 `coexistence-lock.mjs` 与 `isHeldByLiveCoexistenceLock`。
   - 残留引用扫描门禁（非文档目录必须为 **0 命中**）：
     `git grep -n -E 'coremail-main|coremail-standalone|electron-builder\.coremail|boot-watchdog|standaloneChromeInjectionScript|scanStandaloneBundle|@heluo/iam-core|RuntimeDriver|DshWorkspaceDriver' -- ':!docs/'`
3. **阶段 2 — PR 1 文档收敛与离线验证**
   - 按 §4.1 逐篇更新 `CORP-DSH-DESIGN-032` 系列文档及 `docs/design/verification/coremail-dual-mode.md`。
   - 依次执行以下门禁命令（退出码均须为 `0`）：
     - `node --run check:static`
     - `node scripts/check-docs.mjs`
     - `node --test tests/build-employee-package.test.mjs tests/check-repo.test.mjs tests/env-contract.test.mjs tests/private-bundle.test.mjs tests/private-bundle-boundary.test.mjs`
     - `node --test scripts/lib/coremail-host/test/*.test.mjs packages/forge-core-iam/test/*.test.mjs`
     - `node --test services/forge-desktop/test/packaging-gates.test.mjs services/forge-desktop/test/shell-coremail.test.mjs services/forge-desktop/test/orphan-reclaim.test.mjs services/forge-desktop/test/shell-workspace.test.mjs`（以及全量 `services/forge-desktop/test/*.test.mjs`）
4. **阶段 3 — 宿主机 Node 24 LTS 验证、Ed25519 签名与 PR 1 合入**
   - 切换至宿主机 Node 24 LTS（`node -v` 核验 `v24.x`），重跑阶段 2 全量命令（含 `coremail-runtime.test.mjs` 100% 通过），并执行小原 Work 融合态打包产物冷启动与 Coremail 面板冒烟检查。
   - 在宿主机完成敏感扫描与 Ed25519 签名，使用 `git log --show-signature -n <N>` 确认每条提交显示 `Good signature`，推送分支、创建 PR 1 并合入 `main`。
5. **阶段 4 — PR 2（`#953`）重构与 Issue 收口**
   - 在 PR 1 合入 `main` 后，切至 `docs/client-data-collection-design` 分支 rebase 最新 `main`，按 §4.2 完成 `CORP-DSH-DESIGN-035` `V0.2.0` 重构与 `docs/design/README.md` 版本同步，宿主机签名后更新 PR `#953`。
   - 按 §5 逐项更新 `#928`、`#935`（评论）、`#936`、`#949`–`#952`、上游 `#149`，并关闭 PR `#942`。

## 7. 风险、预防动作与回滚规程

| 风险项 | 预防动作 | 回滚指令 / 处置策略 |
| --- | --- | --- |
| **误删融合态共用依赖（含 D-1a/D-1b 回收回归）** | 按「独立壳删除 → D-1b 拆平 → D-1a 回收 → D-2 清理」分提交推进，每步均跑 `check:static` 与全量受影响单测 | 若某步出现回归，直接 `git reset --hard <上一步提交>`；若 PR 1 合入后发现融合态回归，使用 `git revert -m 1 <merge_sha>` 安全回滚 |
| **Node 26 沙箱与 Node 24 LTS 宿主机差异** | 沙箱（Node 26）禁止修改并提交 `pnpm-lock.yaml`（涉及 D-1a 锁文件更新须在宿主机 Node 24 LTS 下执行 `pnpm install --lockfile-only`） | 推送前必须在宿主机 Node 24 LTS 环境重跑全量测试并留存日志 |
| **未跟踪 `client-data-collection.md` 误提交或丢失** | 阶段 0 先移出至独立备份目录，绝不与 PR 1 共处同一工作区；执行 `git status` 确认无未跟踪 035 文件后再提交 PR 1 | 如不慎误删，直接从远端 PR `#953` 分支 `origin/docs/client-data-collection-design` 恢复 |
| **未来若需参考原独立壳实现** | 关闭 `#942` 前已为 `814760ad` 创建只读归档 Tag `archive/coremail-standalone-pre-decouple-2026-12-14`，避免分支删除后提交被 GC 回收 | 该归档 Tag 仅供后续独立邮件 App 立项时参考代码结构，不承诺在演进后的 `main` 上直接无损 `git revert` 恢复 |
