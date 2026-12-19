# CI 合并与发版链路分阶段耗时优化设计

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-DESIGN-038 |
| 文档名称 | CI 合并与发版链路分阶段耗时优化设计 |
| 版本 | V0.2.0 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | DSH 平台组（代拟） |
| 负责 | 平台组（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 确认人 | 项目负责人 |
| 确认日期 | 2026-12-15 |
| 确认事项 | 采纳四阶段独立实施与单次 `git revert` 回滚策略，保持分支保护必需状态与 `v*` tag 全量证据链不变，不缓存 DSH 可变运行态目录 |
| 适用范围 | PR 合并门禁、定时冷装巡检与统一发版链路的触发、分层、分片及只读缓存优化 |
| 最后更新 | 2026-12-19 |
| 门禁 | G2 |

> 编制依据：[issue #1011](https://github.com/hrygo/heluo-forge/issues/1011)、[CI 务实优化计划](../plans/2026-12-03-ci-pragmatic-optimization.md)及 PR #1008 的托管运行耗时记录。本文为代拟草案；项目负责人已确认四阶段架构路线，阶段实现与验收证据以对应 PR 和 Issue 记录为准。

## Overview

HeLuoForge 当前同时维护日常 PR 合并门禁（`.github/workflows/check.yml`、`scripts/ci-classify-changes.mjs`）与正式发版构建（`.github/workflows/release-bundle.yml`）。尽管 2026-12-03 的第一轮务实优化（`CORP-DSH-PLAN-034`）已将常规 PR 压降至约 3 分钟，但随着锁定版 DSH 宿主安装演练（`web` 与 `sdk` 双 profile 完整生命周期演练）合入 Linux x64 作业，当前常规 PR 墙钟已回升至约 7.5 分钟，发版链路则保持 5 级强串行（不含站点包即约 11.2 分钟）。

本设计以 **4 个独立可回滚阶段**重构 PR 合并与发版两条 CI 链路的触发效率、分层边界与依赖准备机制：在保持现有 5 个分支保护必需状态名不变、不削弱 `main` 与 `v*` tag 全量验证覆盖的前提下，将常规 PR 墙钟重新压降至 2–3 分钟以内，并缩短发版关键路径的重复冷装耗时。

## The Problem

团队在紧急合入 PR 与快速发版时频繁被迫长时间干等，但实测数据表明痛点并非“检查项普遍无用”，而是集中在几个明确的关键路径瓶颈与触发缺陷上：

1. **DSH 宿主探针单点垄断 PR 墙钟**：以 PR #1008（[Issue #1011](https://github.com/hrygo/heluo-forge/issues/1011)）实测运行（Run `49540188893`）为例，`repository checks` 总墙钟约 7.5 分钟（429s），其中 `SQLite and IAM (linux-x64, ubuntu-24.04)` 内的 `Run the locked DSH host probe` 单步独占 **402s（94%）**。该步骤每次联网冷装 `@deepseek-ai/dsh` 与 `pnpm`，再串行执行契约探针与 `web`/`sdk` 两轮完整 `install -> upgrade -> rollback -> uninstall` 演练。相比之下，其余跨平台检查本身并不慢（`linux-arm64` 25s、`win32-x64-credentials` 29s、`win32-x64-iam` 116s，企业包构建与离线安装冒烟约 2s）。
2. **无 diff 的 PR 编辑触发重复运行与潜在绕过风险**：`.github/workflows/check.yml` 监听 `pull_request.edited` 且开启 `concurrency: cancel-in-progress: true`。仅修改 PR 标题或正文就会取消正在运行的代码校验并重跑全套 CI；但如果直接照搬 `pr-agent-signal.yml` 用 job 级条件跳过，GitHub 分支保护会将 `skipped` 的必需状态视为通过，可能造成“修改 PR 标题洗白失败提交”的安全漏洞。
3. **文档快路径覆盖不全且测试分片失衡**：`scripts/ci-classify-changes.mjs` 的 `DOCS_LANE_PREFIXES` 未覆盖 `docs/architecture/` 与 `docs/design/` 下的非测试读取 Markdown，导致改设计文档仍跑两片完整 Node 单测；同时 Ubuntu 两个单测分片明显失衡（`shard 1` 94s vs. `shard 2` 174s），一旦 DSH 耗时下降，`shard 2` 会立即成为新的墙钟天花板。
4. **发版链路存在多端重复冷装与串行等待**：`release-bundle.yml` 采用 `release-preflight` → `employee` → 4 端桌面构建 → `site` → `verify-draft` 的 5 级串行结构（`v0.1.27-ci.1` 未含 `site` 实测 673s），且 4 个桌面端作业各自关闭了依赖缓存（`package-manager-cache: false`），重复执行 `pnpm install --frozen-lockfile` 与 `npm pack @deepseek-ai/dsh` / `pnpm`。

## Goals

*   **G1（PR 常规合并提速）**：在常规业务代码 PR 上，将 `repository checks` 墙钟从 429s（~7.5 分钟）压降至 **2–3 分钟以内**（P95 目标 ≤ 180s）。
*   **G2（消除无 diff 重跑且零绕过）**：仅修改 PR 标题或正文时，不再重跑 `repository checks` 或取消正在运行的代码验证，且在任何失败提交上都不会因编辑元信息而把必需状态洗白为通过；修改 PR 目标分支（`base`）仍照常触发全量重验。
*   **G3（扩大纯文档快路径）**：在核验测试读取边界后，将 `docs/architecture/` 与 `docs/design/` 下非生成、非测试读取的已有 Markdown 修改纳入 `docs` 快路径，使纯文档 PR 墙钟保持在 **1 分钟以内**，同时新增、删除、改名与混改仍保持 fail-closed 走 `full`。
*   **G4（均衡 Ubuntu 测试分片）**：将 Ubuntu 两个测试分片的执行耗时差从 80s（94s vs. 174s）收敛至 **20s 以内**，并保证全量测试用例恰好执行一次、零漏测。
*   **G5（缩短发版关键路径）**：在严格遵守 `scripts/lib/repo-rules.mjs` 安全校验与同源回执契约的前提下，消除 `release-bundle.yml` 四端桌面构建的重复冷下载与可压缩串行等待，在测试 tag 上实测验证端到端发版耗时下降。
*   **G6（分阶段独立交付与秒级回滚）**：将改造拆分为 4 个独立阶段（Phase 1–4），每个阶段可独立合入、独立度量，且单次 `git revert` 即可恢复，无需仓库管理员变更分支保护设置。

## Non-Goals

*   **不修改 5 个分支保护必需状态名称**：`require selected documentation or test lane to pass (ubuntu-x64)`、`sensitive-attestation-verify`、`run Linux x64 platform, CLI launcher, enterprise bundle install, and DSH host checks (ubuntu-24.04)`、`run Linux arm64 SQLite, credential, and CLI installation checks (ubuntu-24.04-arm)`、`require Windows x64 SQLite, credential, and IAM test results (ubuntu-x64)` 名称保持不变。
*   **不削弱安全门禁与跨平台真实边界用例**：不弱化 `sensitive-attestation.yml` 的本地签名校验与 PR Issue 关联检查，不删除 Windows/Linux ARM64 的真实 OS 文件锁、路径与凭据用例。
*   **不取消 `v*` tag 的全量 `repository checks`**：`v*` tag 上 `check.yml` 与 `release-bundle.yml` 并行运行，优化 DSH 后前者不在发版关键路径上，保留其作为不可变 tag 审计证据链。
*   **不缓存 DSH 演练的运行态目录**：禁止复用安装演练产出的可变运行态环境（缓存严格限定于只读下载包），避免掩盖真实冷装故障。
*   **不修改洛神（`pr-agent.yml`）评审策略与人工 CODEOWNERS 规则**：洛神模型调用、自动批准与评论策略归属独立专项，不在本设计范围内。

## Open Questions

None — 全部核心架构边界已由作者确认并写入下方 `Technical Plan`。

## Critical User Journeys (CUJs)

### CUJ 1: 常规业务代码 PR 快速合并

*   **Given**: 开发者在同仓分支修改了 `packages/` 下业务插件代码（未改动安装器、打包脚本、patch、锁文件或 workflow），并按规范完成本地敏感扫描签名与 Issue 关联。
*   **When**: 开发者推送提交创建或更新 PR。
*   **Then**: `repository checks` 仅运行均衡后的 Ubuntu 双分片单测、静态检查、跨平台定向测试以及 L1 轻量化 DSH 契约探针（命中只读包缓存），5 个分支保护必需状态在 **2–3 分钟以内**全部变绿，且 Job Summary 清晰列出“分类命中规则、执行层级与跳过清单”。

### CUJ 2: PR 标题/正文编辑与纯文档 PR

*   **Given**: 一个已有 PR（无论其最新提交的 CI 当前处于运行中、已通过还是已失败），或一个仅修改 `docs/architecture/`、`docs/design/` 非测试读取 Markdown 的纯文档 PR。
*   **When**: 开发者仅编辑 PR 标题或正文（未改目标分支）；或推送纯文档修改提交。
*   **Then**: 仅编辑标题/正文时，不会取消正在运行的代码验证，也不会通过 `skipped` 覆盖先前失败的必需状态（`sensitive-attestation-verify` 照常重新校验 Issue 引用）；纯文档修改走 `docs` 快路径，在 **1 分钟以内**完成文档/仓库/版本/技能/changelog 校验并稳定上报全部 5 个必需状态。

### CUJ 3: 安装链路高风险 PR 与主干/发版全量保障

*   **Given**: 开发者修改了安装器、bundle 打包脚本、`cordis.patch.yml`、`runtime-lock.json`、`.dsh-version`、`pnpm-lock.yaml` 或 `.github/workflows/**`，或为 PR 手动打上 `ci:full-dsh` 标签，或代码合入 `main` / 推送 `v*` tag。
*   **When**: 对应事件触发 `repository checks`。
*   **Then**: 分类器自动路由至完整 L2 DSH 宿主安装演练（在干净隔离环境中运行 `web` + `sdk` 双 profile 完整安装/升级/回滚/卸载闭环），任何安装链路破坏均在合入或发版前被阻断。

### CUJ 4: 正式 `v*` tag 发版交付

*   **Given**: 发布负责人在已通过 `main` 验证的提交上推送 `v*` tag（或手动触发 `release-bundle.yml`）。
*   **When**: `release-bundle.yml` 与 `check.yml` 并行启动。
*   **Then**: 四端桌面构建复用隔离的只读依赖与工具链缓存，消除重复冷下载，严格遵守 `scripts/lib/repo-rules.mjs` 权限与配置密钥边界，最终通过同源回执校验与 `verify-draft-assets` 终检产出完整 Draft Release，且总发版墙钟较基线显著缩短。

## Technical Plan (Architecture)

本设计以 **4 个独立可合入、可单次 `git revert` 回滚的阶段**演进现有流水线，保持 5 个分支保护必需状态名与 `release-bundle.yml` 四端原子同源回执契约不变。

### 总体拓扑与数据流

```mermaid
flowchart TD
  PR["PR 事件 (opened / synchronize / reopened / edited-base / ci:full-dsh)"] --> Classify["classify-and-route (ci-classify-changes.mjs)"]
  MainTag["push main / v* tag / 每日定时 / workflow_dispatch"] --> Classify

  Classify -->|"test_suite = docs"| Docs["check-docs-and-repo (文档/仓库/版本/技能/changelog)"]
  Classify -->|"test_suite = full"| S1["run-unit-tests-shard-1 (均衡分片 1/2)"]
  Classify -->|"test_suite = full"| S2["run-static-and-tests-shard-2 (均衡分片 2/2 + check:static)"]

  Docs --> GateVerify["require selected documentation or test lane to pass (ubuntu-x64) [必需状态]"]
  S1 --> GateVerify
  S2 --> GateVerify

  Classify -->|"run_platforms = true"| Lx64["run Linux x64 platform, CLI launcher, enterprise bundle install, and DSH host checks (ubuntu-24.04) [必需状态]"]
  Classify -->|"run_platforms = true"| Larm["run Linux arm64 SQLite, credential, and CLI installation checks (ubuntu-24.04-arm) [必需状态]"]
  Classify -->|"run_platforms = true"| WinC["test-windows-x64-credentials"]
  Classify -->|"run_platforms = true"| WinI["test-windows-x64-iam"]
  WinC --> GateWin["require Windows x64 SQLite, credential, and IAM test results (ubuntu-x64) [必需状态]"]
  WinI --> GateWin

  Lx64 -->|"只读包缓存 + 干净 mktemp 隔离"| L1["L1 契约探针 (host-probe + forge-enterprise-host)"]
  L1 -->|"run_dsh_rehearsal = true"| L2["L2 完整演练 (bundle-install-rehearsal: web + sdk)"]
```

---

### Phase 1：安全过滤 `edited` 事件、扩展文档快路径与路由可观测性

1. **`edited` 事件防绕过机制（`.github/workflows/check.yml`）**
   * **问题根因**：`check.yml` 当前订阅 `pull_request: [opened, synchronize, reopened, edited]` 且开启 `concurrency: cancel-in-progress: true`。仅修改标题/正文时会取消正在跑的 `synchronize` 运行；若直接照搬 `pr-agent-signal.yml` 用 job `if:` 跳过非 `changes.base` 的 `edited`，GitHub 分支保护会将新产生的 `skipped` 必需状态判定为通过，存在“修改标题洗白失败提交”的漏洞。
   * **设计方案**：
     * `concurrency.group` 将 `github.event_name == 'pull_request' && github.event.action == 'edited' && github.event.changes.base == null` 隔离到独立不取消主验证的分组（不打断同 `head_sha` 正在运行的 `synchronize` 验证）。
     * 在隔离草稿 PR 上实测验证 GitHub 对同 `head_sha` 上前次 `failure`、后次 `edited` 跳过 run 的最终合并门禁判定：若 GitHub 允许新 `skipped` 覆盖旧 `failure`，则从 `check.yml` 的 `on.pull_request.types` 移除 `edited` 触发（彻底杜绝洗白漏洞，base 重定向后通过 `synchronize` / `reopened` 或手动重跑触发验证）；若 GitHub 保留同 SHA 最新非跳过结果，则仅在 `changes.base != null` 时进入验证路径。
     * `.github/workflows/sensitive-attestation.yml` 保持监听 `edited`，继续负责 PR 正文 Issue 引用与本地签名校验。

2. **扩展文档快路径（`scripts/ci-classify-changes.mjs`）**
   * 仅对 `status === 'M'`（修改已有文件）、普通文件模式（`100644`）、无大小写/Unicode 折叠冲突的纯文档变更放行 `test_suite = 'docs'`；新增、删除、改名、混改或异常 diff 保持严格 **fail-closed** 回退 `full`。
   * 在核查全仓库测试文件对 `docs/` 的直接读取清单后，将 `docs/architecture/` 与 `docs/design/` 下的非测试读取、非生成 Markdown 纳入 `DOCS_LANE_PREFIXES`（显式排除存在测试读取的 `docs/contracts/`、`docs/teamflow/`、`docs/design/plugins/`、`docs/design/services/`、`docs/design/README.md`）。

3. **路由可观测性（`$GITHUB_STEP_SUMMARY`）**
   * `changes` 作业在输出路由变量的同时，向 `$GITHUB_STEP_SUMMARY` 写入统一摘要表：变更分类结果、命中的路径规则、DSH 执行层级（跳过 / L1 契约探针 / L2 完整演练）、跳过项清单，以及通过 `ci:full-dsh` 标签强制触发全量的说明。

---

### Phase 2：DSH 宿主探针（402s）计时拆解、只读包缓存与 L1/L2 分层

1. **子步骤计时基线**
   * 在 `verify-linux-x64-platform-and-bundle` 的 `Run the locked DSH host probe` 步骤内为四段逻辑输出精确耗时日志：`npm install` 下载、L1 契约探针（`host-probe.test.mjs` + `forge-enterprise-host.test.mjs`）、L2 `web` 演练、L2 `sdk` 演练，使后续每项提速均可量化核验。

2. **只读安装包缓存（绝不缓存运行态）**
   * 使用锁定 40 位完整 commit SHA 的 `actions/cache`，仅缓存 npm 只读下载缓存目录（`$RUNNER_TEMP/dsh-npm-cache`），缓存键严格绑定 `dsh-probe-npm-${{ runner.os }}-${{ hashFiles('.dsh-version', 'services/forge-desktop/runtime-lock.json') }}`，**禁用宽泛 `restore-keys`**。
   * 每次运行仍创建全新 `mktemp -d "$RUNNER_TEMP/dsh-host-probe.XXXXXX"` 隔离目录，使用 `env -i` 与 `--prefer-offline` 执行干净冷装并校验 `dsh --version` 与 `pnpm --version`，确保不污染冷装语义。

3. **L1 / L2 分层路由与兜底机制**
   * `scripts/ci-classify-changes.mjs` 新增布尔输出 `run_dsh_rehearsal`（并同步扩展 `check.yml` 的 `Validate routing decisions` 合法组合表）：
     * **L1 契约探针（常规业务包 PR）**：改动命中 `HOST_PROBE_PACKAGES` 下的业务代码但未触及安装链路边界时，输出 `run_dsh_host_probe=true`、`run_dsh_rehearsal=false`。`verify-linux-x64-platform-and-bundle` 仅执行 `host-probe.test.mjs` 与 `forge-enterprise-host.test.mjs`，跳过 `bundle-install-rehearsal.test.mjs`。
     * **L2 完整演练（高风险 PR、标签、主干、发版与定时）**：满足以下任一条件时 `run_dsh_rehearsal=true`，执行完整 `web` + `sdk` 双 profile 演练：
       1. PR 变更命中安装链路敏感路径（`scripts/build-enterprise-bundle.mjs`、`scripts/init-enterprise-plugin.mjs`、`scripts/lib/bundle-*.mjs`、`scripts/lib/forge-*-rules.mjs`、`scripts/lib/dsh-version.mjs`、`scripts/probe/*`、`packages/*/cordis.patch.yml`、`services/forge-desktop/runtime-lock.json`、`services/forge-desktop/src/foundation-web.patch.yml`、`.dsh-version`、`.node-version`、`package.json`、`pnpm-lock.yaml`、`pnpm-workspace.yaml`、`.github/workflows/check.yml`、`scripts/ci-classify-changes.mjs`、`tests/bundle-install-rehearsal.test.mjs`）。
       2. PR 携带 `ci:full-dsh` 标签（显式全量逃生口，由分类器读取 PR labels 并在 `check.yml` 的 `pull_request` 补充 `labeled` 仅在命中 `ci:full-dsh` 时触发）。
       3. 非 PR 事件：`push` 到 `main`、`v*` tag、`merge_group`、`workflow_dispatch` 与每日定时巡检（`schedule`）。
     * **直接合并兜底策略**：维持直接合并到 `main`，由合入后的 `push main` 全量 `check.yml` 与每日定时无缓存冷装巡检兜底；若发生 L2 漏检，通过单次 `git revert` 或在 `ci-classify-changes.mjs` 将 `run_dsh_rehearsal` 固定 `true` 立即回退。

---

### Phase 3：Ubuntu 测试分片均衡与零漏测校验

* **触发前提**：在 Phase 2 落地并实测出常规 PR 新关键路径后执行。
* **均衡机制**：
  * 采集 `node --run test:unit` 各测试文件耗时，定位导致 `shard 2`（174s）显著慢于 `shard 1`（94s）的长尾文件（历史实测洛神相关测试占 ~104s）。
  * 新增轻量分片调度脚本（`scripts/run-unit-shard.mjs`），保持 `run-unit-tests-shard-1` 与 `run-static-and-tests-shard-2` 两分片结构及 `require selected documentation or test lane to pass (ubuntu-x64)` 必需状态名不变：按已知重测试权重表结合确定性贪心装箱将全部自动发现的测试文件分配到 2 个分片，未在权重表中的新测试文件按确定性排序均匀落入两片。
  * **零漏测与零重复不变量**：通过单元测试断言“shard 1 文件集 ∪ shard 2 文件集 == 仓库自动发现的全量单测文件集”且“shard 1 ∩ shard 2 == ∅”，避免手工清单漏测。

---

### Phase 4：`release-bundle.yml` 四端隔离只读缓存与最慢端提速

```mermaid
flowchart LR
  Preflight["validate-release-note (CHANGELOG 校验)"] --> Emp["build-employee-bundle (构建员工包 + 输出 source receipt)"]
  Emp --> Plug["attach-standalone-plugin-assets (提取独立插件资产)"]
  Emp --> Mac["build-desktop-macos-arm64 (隔离只读缓存 + macOS 冒烟 + DMG)"]
  Emp --> Win["build-desktop-windows-x64 (隔离只读缓存 + Pulsar SDK + NSIS)"]
  Emp --> L64["build-desktop-linux-x64-deb (隔离只读缓存 + deb)"]
  Emp --> Larm["build-desktop-linux-arm64-deb (隔离只读缓存 + deb)"]
  Mac --> Site["build-download-site (汇总下载站包)"]
  Win --> Site
  L64 --> Site
  Larm --> Site
  Plug --> Verify["verify-draft-assets (同源回执与资产闭包终检)"]
  Site --> Verify
```

1. **严格遵守 `scripts/lib/repo-rules.mjs` 静态门禁**
   * 不新增 `on:` 触发类型（仅 `push: tags: ['v*']` 与 `workflow_dispatch`）；不新增 job 级 `permissions:`；不引入任何 `vars.*` 引用；所有外部 Action（含 `actions/cache`）锁定 40 位完整 commit SHA；保持 `HELUO_RELEASE_CONFIG` 单步暂存与 `if: always()` 清理规则不变。
2. **与 PR 隔离的只读依赖与工具链缓存**
   * 为 4 个桌面端作业引入带 `release-` 专属前缀的只读缓存键（禁用宽泛 `restore-keys`），分别缓存：
     * pnpm store 目录（键绑定 `release-pnpm-store-${{ runner.os }}-${{ runner.arch }}-${{ hashFiles('pnpm-lock.yaml', '.node-version') }}`），安装步骤仍强制 `pnpm install --frozen-lockfile`。
     * 锁定版 `@deepseek-ai/dsh` 与 `pnpm` tarball 目录（键绑定 `release-runtime-tgz-${{ hashFiles('services/forge-desktop/runtime-lock.json') }}`），命中时跳过 `npm pack` 外网拉取，仍执行 `stage-primary-runtime.mjs --verify-lock` 校验锁定摘要。
     * Windows 端可选的 Pulsar SDK 下载归档缓存（键绑定 `release-pulsar-win-x64-${{ hashFiles('services/forge-desktop/runtime-lock.json', 'services/forge-desktop/pulsar-sdk/package-lock.json') }}`）。
   * **防 10GB 缓存驱逐**：PR 侧（Phase 2）仅缓存精简的 DSH npm 包而非构建产物，防止高频 PR 缓存通过 LRU 驱逐低频发版缓存。
3. **保留四端原子 Draft 契约与 `v*` tag 并行全量证据链**
   * 保持 `build-employee-bundle` → `build-desktop-*` → `build-download-site` → `verify-draft-assets` 的完整四端同源 `releaseId` / `sourceAssetId` / SHA-256 回执绑定；`v*` tag 推送继续并行触发全量 `check.yml`（Phase 2 提速后远短于 `release-bundle.yml`，不阻塞发版墙钟）。

## Alternatives Considered

### Alternative A: 直接删除 Windows / ARM64 / 静态检查等“感知偏重”的作业

*   **Pros**: 表面上减少作业数量与 runner 分钟消耗，配置最简单。
*   **Cons**: 实测数据表明 `linux-arm64`（25s）、`win32-x64-credentials`（29s）、静态检查（8s）与打包冒烟（2s）均不在 PR 关键路径上，删减它们对 429s 墙钟收益为零；且既有故障记录（`CORP-DSH-PLAN-034`）已证实 Windows IAM 曾独立拦出 Linux 无法暴露的 `EPERM` 文件锁故障。
*   **Reason for Rejection**: Rejected by author: 对缩短墙钟无实质收益，同时直接削弱已证实有效的跨平台兼容性防线。

### Alternative B: 缓存 DSH 演练后的可变运行态目录以跳过冷安装

*   **Pros**: 省去每次在隔离目录中重新初始化与执行安装的 I/O 与时间开销。
*   **Cons**: 复用可变运行态目录会破坏“干净宿主冷装”的测试语义，残留文件与权限状态会掩盖真实缺文件、权限错误与首次初始化竞态，导致 PR 绿灯但用户端或发版现场安装失败。
*   **Reason for Rejection**: Rejected by author: 以测试失真换速度不可接受；缓存仅允许用于只读安装包下载目录，演练环境必须每次干净隔离。

### Alternative C: 在 `release-bundle.yml` 中复用 `main` 结论以取消 `v*` tag 的全量 `check.yml`

*   **Pros**: 少跑一次 tag 级 `repository checks`，略微节省 GitHub Actions 分钟数。
*   **Cons**: `v*` tag 推送时 `check.yml` 与 `release-bundle.yml` 本就并行运行（历史实测 168s vs. 673s），Phase 2 提速后 `check.yml` 更不会落在发版关键路径上；取消它一秒都省不了，反而引入非 `main` tag、上游依赖漂移与不可变 tag 审计证据缺失风险。
*   **Reason for Rejection**: Rejected by author: 对缩短发版墙钟收益为零，且破坏发版前的全量证据链。

### Alternative D: 将 PR 侧与发版侧优化打包为单次大 PR 上线

*   **Pros**: 一次性交付全部改造，减少 PR 评审次数。
*   **Cons**: `check.yml`（高频 PR 门禁）与 `release-bundle.yml`（低频 tag 触发、强受 `repo-rules.mjs` 约束）的风险面、验证方式（隔离 PR vs. 测试 tag）与回滚粒度完全不同，打包上线会导致排障因果混杂、回滚牵连面过大。
*   **Reason for Rejection**: Rejected by author: 拆分为 4 个独立可单次 `git revert` 的阶段显著更安全可控。

### Alternative E: 常规业务 PR 保留单 profile（`sdk`/`web`）或并行双 profile 安装演练

*   **Pros**: 每次常规业务 PR 仍跑完整安装/升级/回滚/卸载闭环，降低路径分类漏判风险。
*   **Cons**: 单轮 `bundle-install-rehearsal` 耗时仍高（预计 150s–200s+），常规业务 PR 墙钟大概率停在 3.5–4.5 分钟，无法稳定达到 2–3 分钟目标；双 profile 并行还会放大 runner 并发占用。
*   **Reason for Rejection**: Rejected by author: 常规业务 PR 仅跑 L1 契约探针（完整演练留给安装链路 PR、`ci:full-dsh` 标签、`main` 推送、`v*` tag 与每日定时巡检）才能稳定达标 2–3 分钟目标。

### Alternative F: 启用 GitHub Merge Queue 在 `merge_group` 合入前执行 L2 全量演练

*   **Pros**: 在合入 `main` 前阻断 L2 演练回归，杜绝主干事后变红。
*   **Cons**: 需要仓库管理员开启 Merge Queue，且必须先为 `sensitive-attestation.yml` 补齐 `merge_group` 等价可信验签路径；在“着急合并并立刻打 tag 发版”的场景下，队列等待完整演练会成为新的阻塞。
*   **Reason for Rejection**: Rejected by author: 维持直接合并到 `main`，由 `push main` 全量 `check.yml` 与每日定时巡检兜底，避免引入额外队列阻塞与验签改造负担。

### Alternative G: 为 `release-bundle.yml` 的 `workflow_dispatch` 增加单端/跳过 `site` 热修通道

*   **Pros**: 单平台紧急热修时可绕开慢速或排队的其他平台 runner 快速出包。
*   **Cons**: 需要改造 `scripts/verify-draft-release.mjs` 与相关测试支持部分回执校验，且增加发布人员将单端半成品 Draft 误当全量版本对外发布的运维风险。
*   **Reason for Rejection**: Rejected by author: 保持四端 + `site` 原子 Draft Release 契约不变，优先通过隔离只读缓存与关键路径优化压缩全量发版耗时。

--------------------------------------------------------------------------------

## Non-Functional Requirements

*   **Security & Privacy**:
    *   `check.yml` 的 `edited` 过滤必须确保不能通过编辑 PR 标题/正文用 `skipped` 覆盖同 `head_sha` 的失败必需状态；`sensitive-attestation.yml` 保持独立且继续监听 `edited`。
    *   `release-bundle.yml` 严格满足 `scripts/lib/repo-rules.mjs` 全部静态安全校验：仅允许 `push: tags: ['v*']` 与 `workflow_dispatch` 触发；单一顶层 `contents: write` 且禁止 job 级 `permissions`；零 `vars.*` 引用；`HELUO_RELEASE_CONFIG` 仅在单步暂存且 `if: always()` 清理；所有外部 Action 锁定 40 位完整 commit SHA。
    *   发版缓存与 PR 缓存通过键前缀严格隔离，发版构建不得读取 PR 写入的缓存，且仍强制 `--frozen-lockfile` 与 `--verify-lock` 校验。
*   **Performance & Latency**:
    *   常规业务代码 PR：`repository checks` 墙钟 P95 ≤ 180s（2–3 分钟以内）；纯文档 PR 墙钟 ≤ 60s；Ubuntu 两分片耗时差 ≤ 20s。
    *   Actions 缓存容量管理：GitHub 单仓库默认缓存上限为 10GB，PR 侧仅缓存轻量只读 DSH/pnpm 包，避免高频 PR 缓存通过 LRU 驱逐低频发版缓存。
*   **Rollout & Rollback**:
    *   严格按 Phase 1 → Phase 2 → Phase 3 → Phase 4 顺序独立合入与验证，每阶段先在隔离分支或测试 tag 实测通过后再推进下一阶段。
    *   每个阶段均支持单次 `git revert` 立即恢复基线，无需仓库管理员修改分支保护配置；Phase 2 发生 L2 漏检时，可在 `scripts/ci-classify-changes.mjs` 将 `run_dsh_rehearsal` 固定返回 `true` 秒级切回全量。

--------------------------------------------------------------------------------

### Additional Resources

*   [Issue #1011: perf(ci): 优化 repository checks 触发与耗时](https://github.com/hrygo/heluo-forge/issues/1011)
*   [docs/plans/2026-12-03-ci-pragmatic-optimization.md](../plans/2026-12-03-ci-pragmatic-optimization.md)（`CORP-DSH-PLAN-034` 第一轮 CI 务实优化方案与验收记录）
*   [CONTRIBUTING.md](../../CONTRIBUTING.md) 与 [docs/engineering/development-conventions.md](../engineering/development-conventions.md)

### Future Improvements

*   **双 profile 并行全量演练**：若未来全量 L2 演练（安装链路 PR 或 `main`）自身耗时成为新痛点，可将 `web` 与 `sdk` 两轮 `bundle-install-rehearsal` 拆为并发进程或并行子作业后汇总到 `verify-linux-x64-platform-and-bundle`。
*   **动态历史耗时装箱分片**：待测试套件规模进一步扩大后，可由 `main` 构建定期产出文件级测试耗时快照，驱动 `scripts/run-unit-shard.mjs` 自动更新权重表，避免手工维护慢测试权重。

--------------------------------------------------------------------------------

## Detailed Implementation Plan

以下按 4 个独立可合入阶段列出所有新增、修改文件与变更目的。每个阶段完成后均独立执行本地与托管验证，满足单次 `git revert` 回滚要求。

### Target Files to Create/Modify

#### 1. `.github/workflows/check.yml` (Modify — Phase 1, Phase 2, Phase 3)

*   **Type / Scope**: GitHub Actions 核心 PR / 主干 / Tag 检查工作流
*   **Proposed Changes**:
    *   **Phase 1**：调整 `concurrency.group` 与 `pull_request.edited` 触发逻辑，使无 `changes.base` 的标题/正文编辑不取消同 `head_sha` 进行中的代码检查；结合隔离 PR 实测结果确保不会因 `skipped` 覆盖前次失败必需状态（若 GitHub 存在覆盖风险则移除 `edited` 触发）。
    *   **Phase 2**：在 `classify-and-route` 作业增加 `run_dsh_rehearsal` 输出并扩展 `Validate routing decisions` 合法组合表；在 `verify-linux-x64-platform-and-bundle` 中使用锁定 40 位完整 commit SHA 的 `actions/cache` 缓存 `$RUNNER_TEMP/dsh-npm-cache`（精确键绑定 `.dsh-version` 与 `services/forge-desktop/runtime-lock.json`，无 `restore-keys`）；拆分 `Run the locked DSH host probe` 为四段带计时日志的步骤，仅当 `run_dsh_rehearsal == 'true'`（或非 PR 事件）时执行 `bundle-install-rehearsal.test.mjs` 的 `web` 与 `sdk` 双 profile 演练；在 `pull_request` 补充 `labeled` / `unlabeled` 触发条件以支持 `ci:full-dsh` 标签显式触发全量。
    *   **Phase 3**：将 `run-unit-tests-shard-1` 与 `run-static-and-tests-shard-2` 的单测执行入口切换为 `node scripts/run-unit-shard.mjs --shard=1/2` 与 `--shard=2/2`，保持 `require selected documentation or test lane to pass (ubuntu-x64)` 必需状态名称与汇总逻辑不变。

#### 2. `scripts/ci-classify-changes.mjs` (Modify — Phase 1, Phase 2)

*   **Type / Scope**: CI 变更分类与路由脚本
*   **Proposed Changes**:
    *   **Phase 1**：在核验测试读取面后扩展 `DOCS_LANE_PREFIXES`，将 `docs/architecture/` 与 `docs/design/` 下的非测试读取、非生成 Markdown 修改（仅 `status === 'M'`、普通模式 `100644`、无路径折叠冲突）纳入 `test_suite = 'docs'`，显式排除 `docs/contracts/`、`docs/teamflow/`、`docs/design/plugins/`、`docs/design/services/` 与 `docs/design/README.md`；在 `main()` 向 `$GITHUB_STEP_SUMMARY` 输出结构化路由摘要表（分类结果、命中规则、DSH 层级、跳过项清单）。
    *   **Phase 2**：新增 `DSH_REHEARSAL_INPUTS` 敏感路径清单（覆盖安装器、bundle 构建脚本、`packages/*/cordis.patch.yml`、`runtime-lock.json`、`.dsh-version`、`.node-version`、`package.json`、`pnpm-lock.yaml`、`pnpm-workspace.yaml`、`scripts/probe/*`、`tests/bundle-install-rehearsal.test.mjs`、`scripts/ci-classify-changes.mjs`、`.github/workflows/check.yml`）；读取 PR labels 检查 `ci:full-dsh`；输出 `run_dsh_rehearsal` 布尔变量（异常或未知路径严格 fail-closed 为 `true`）。

#### 3. `.github/workflows/dsh-rehearsal-nightly.yml` (Create — Phase 2)

*   **Type / Scope**: GitHub Actions 每日定时冷装巡检工作流
*   **Proposed Changes**:
    *   新建只读工作流（`permissions: contents: read`），监听每日固定 `schedule`（cron）与 `workflow_dispatch`，在 `main` 分支无缓存环境下执行完整 `host-probe`、`forge-enterprise-host` 与 `bundle-install-rehearsal`（`web` + `sdk`）冷装演练，防范上游依赖源漂移或 L2 隐性回归积压到发版日。所有 Action 锁定 40 位完整 commit SHA。

#### 4. `scripts/run-unit-shard.mjs` (Create — Phase 3)

*   **Type / Scope**: Node 单元测试确定性均衡分片调度脚本
*   **Proposed Changes**:
    *   自动发现仓库全量单测文件，结合维护的慢测试权重表（优先将洛神相关重测试与常规单测错峰分配）使用确定性贪心装箱算法拆分为 2 个均衡分片；提供 `--shard=1/2`、`--shard=2/2` 执行参数与 `--verify-partition` 校验参数，保证两片并集严格等于全量发现文件集且交集为空。

#### 5. `tests/run-unit-shard.test.mjs` (Create — Phase 3)

*   **Type / Scope**: 分片调度器单元测试
*   **Proposed Changes**:
    *   断言 `shard 1 ∪ shard 2 == 全量发现单测文件集`、`shard 1 ∩ shard 2 == ∅`，覆盖新增未登记测试文件的确定性分配行为与非法参数报错路径。

#### 6. `tests/ci-classify-changes.test.mjs` (Modify — Phase 1, Phase 2)

*   **Type / Scope**: CI 分类器正反向回归测试
*   **Proposed Changes**:
    *   **Phase 1**：新增 `docs/architecture/` 与 `docs/design/` 普通 Markdown 修改走 `docs` 通道的正例，以及 `docs/design/README.md`、`docs/design/plugins/*`、`docs/design/services/*`、新增/删除/改名文档与混改回退 `full` 的反例。
    *   **Phase 2**：新增 `run_dsh_rehearsal` 路由测试矩阵，覆盖常规业务包改动（`run_dsh_host_probe=true, run_dsh_rehearsal=false`）、安装链路敏感路径改动（`run_dsh_rehearsal=true`）、`ci:full-dsh` 标签强制开启、非 PR 事件强制全量及异常 diff fail-closed。

#### 7. `tests/ci-workflow-conditions.test.mjs` (Modify — Phase 1, Phase 2, Phase 4)

*   **Type / Scope**: GitHub Actions 工作流拓扑与安全回归测试
*   **Proposed Changes**:
    *   **Phase 1**：断言 `check.yml` 对 `edited` 事件的并发隔离与防洗白条件，以及 `sensitive-attestation.yml` 保持监听 `edited`。
    *   **Phase 2**：断言 `check.yml` 的 DSH 只读缓存键精确绑定 `.dsh-version` 与 `runtime-lock.json` 且无宽泛 `restore-keys`，断言 `dsh-rehearsal-nightly.yml` 具备只读权限、完整 SHA 锁定且无缓存冷装。
    *   **Phase 4**：断言 `release-bundle.yml` 的缓存键均带 `release-` 隔离前缀、无 `restore-keys`，并验证全部改动通过 `scripts/lib/repo-rules.mjs` 的 `checkReleaseBundleWorkflow` 校验。

#### 8. `.github/workflows/release-bundle.yml` (Modify — Phase 4)

*   **Type / Scope**: 正式发版四端与下载站构建工作流
*   **Proposed Changes**:
    *   在 `build-desktop-macos-arm64`、`build-desktop-windows-x64`、`build-desktop-linux-x64-deb`、`build-desktop-linux-arm64-deb` 作业中引入锁定 40 位完整 commit SHA 的 `actions/cache`，仅缓存带 `release-` 专属前缀的只读依赖与归档（pnpm store、锁定版 `dsh`/`pnpm` tarball 及 Windows Pulsar SDK 归档），禁用模糊 `restore-keys`；命中 tarball 缓存时跳过 `npm pack` 外网拉取，仍强制执行 `pnpm install --frozen-lockfile` 与 `stage-primary-runtime.mjs --verify-lock`。
    *   严格维持单顶层 `contents: write`、零 job 级 `permissions`、零 `vars.*` 引用、`HELUO_RELEASE_CONFIG` 单步暂存与 `if: always()` 清理，以及 `build-employee-bundle` → 四端 → `build-download-site` → `verify-draft-assets` 同源回执契约不变。

#### 9. `CONTRIBUTING.md`、`docs/engineering/development-conventions.md`、`AGENTS.md` (Modify — Phase 1, Phase 2)

*   **Type / Scope**: 仓库工程约定与验证流说明文档
*   **Proposed Changes**:
    *   在 `CONTRIBUTING.md`（`#71-github-actions`）、`docs/engineering/development-conventions.md` 与 `AGENTS.md`（`§7.1 阶梯式验证流程`）同步记录扩展后的文档快路径范围、DSH L1/L2 分层触发规则、`ci:full-dsh` 标签用法与每日定时巡检兜底机制。

---

### Verification Plan

每个阶段均须按以下门禁完成本地与 GitHub 托管双重验收：

*   **本地静态与单测验收（每阶段必跑）**：
    *   `node --run check:static`（含 `scripts/check-repo.mjs` 对 `release-bundle.yml`、`sensitive-attestation.yml` 与全量 Action 40 位 SHA 锁定的强校验）。
    *   `node --test tests/ci-classify-changes.test.mjs tests/ci-workflow-conditions.test.mjs tests/ci-platform-suites.test.mjs`（Phase 3 补充 `tests/run-unit-shard.test.mjs`）。
    *   `actionlint` 校验所有修改与新增的 `.github/workflows/*.yml`。
    *   `pnpm check` 全量通过，`git diff --check` 无格式问题。
*   **Phase 1 托管隔离 PR 验收**：
    *   构造失败提交 PR → 编辑 PR 标题/正文 → 证实进行中的运行不被取消，且失败的必需状态不会被 `skipped` 洗白。
    *   构造 `docs/architecture/` 与 `docs/design/` 非测试读取 Markdown 修改 PR → 证实走 `docs` 通道、墙钟 ≤ 60s、5 个必需状态稳定变绿且 `$GITHUB_STEP_SUMMARY` 输出完整。
*   **Phase 2 托管隔离 PR 与主干验收**：
    *   常规业务包 PR：记录 4 段计时日志，证实 `run_dsh_rehearsal=false`、只读缓存生效、`verify-linux-x64-platform-and-bundle` 与总墙钟进入 2–3 分钟目标区间。
    *   安装链路敏感路径 PR 与挂 `ci:full-dsh` 标签 PR：证实完整跑通 `web + sdk` 双 profile 演练。
    *   手动触发 `dsh-rehearsal-nightly.yml`：证实 `main` 上无缓存冷装演练通过。
*   **Phase 3 托管与覆盖率验收**：
    *   对比改造前后 `run-unit-tests-shard-1` 与 `run-static-and-tests-shard-2` 耗时，证实两片差值 ≤ 20s 且总执行用例数与改造前完全一致。
*   **Phase 4 测试 Tag 托管验收**：
    *   在受控预发 tag（如 `v0.0.0-ci-test.*`）连续运行两次 `release-bundle.yml`（冷缓存 vs. 命中只读缓存），核对四端冷装耗时下降、14 项 Draft Release 资产与同源回执 `verify-draft-assets` 100% 通过，且同 tag `check.yml` 全量通过。

--------------------------------------------------------------------------------

*Drafted with EGM*
