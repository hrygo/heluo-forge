# Coremail 全平台制包与接手交接

## 文档信息

| 项 | 内容 |
| --- | --- |
| 文档编号 | CORP-DSH-PLAN-041 |
| 文档名称 | Coremail 全平台制包与接手交接 |
| 版本 | V0.2.7 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 负责 | Heluo Forge 交付维护者（拟接手角色） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-12 |
| 门禁 | 接收人可凭自身权限回读首包并复跑制包。每个目标以已验签运行时、成品实测及再分发记录为放行依据 |

> 编制依据为 2026-12-07 回读的 GitHub Release、Actions、Forge 工单、工作流模板及受控交接回执。
>
> **当前状态（2026-12-12）**：交接基线（随包 Coremail 完整套件、受控制品锁、静默激活与 IAM 登录融合）曾作为 [PR #729](https://github.com/hrygo/heluo-forge/pull/729) 以 squash 方式合入 `main`，随后经 [PR #941](https://github.com/hrygo/heluo-forge/pull/941) 撤回：该批工作跨多仓、多波次，`main` 在全部完成前不承载其内容。Forge 侧交接工作统一从 `codex/coremail-platform-handoff` 拉出并合并回该分支，由该分支的总 PR 一次性进入 `main`；该分支已设保护（禁删除、禁 force-push），总 PR 以草稿常驻，全部工作完成前不合并。
>
> 关联文档按用途引用。范围以[需求基线 §2](../requirements/requirements-baseline.md#2-范围边界唯一真源)为准，行为和验收细节见[模块设计](../design/coremail-bundled-activation.md)与[实施计划](2026-12-01-coremail-bundled-activation.md#1-开工交接与放行)（`CORP-DSH-PLAN-040`）。私有制包参数见[部署资产说明](../../deploy/README.md#coremail-员工包私有构建)与[员工包工作流模板](../../deploy/clients/coremail-employee.workflow.yml)，桌面包装、首启和更新参考[桌面成套打包计划](2026-11-19-desktop-bundle-packaging.md#1-目标与范围)及[公开草稿交付 SOP](../../.agents/skills/heluo-forge-release-bundle/SKILL.md)。

## 1. 目标、非目标与方案权衡

### 1.1 目标与非目标

- **目标**：将 Heluo Forge × Coremail 随包交付从 `linux-arm64` 单个试装员工 ZIP 完整交接给接手团队，打通「统一 Forge 候选 → 上游选版与独立验签锁批 → 私有工作流逐目标产包 → 草稿汇聚与回读 → 原生目标机与企业联调 → 回退演练」的端到端操作闭环。
- **非目标**：
  - 不在公开仓库 `release-bundle.yml` 中引入真实上游仓库地址、探测地址或 Coremail 私有闭包。
  - 不在本交接批内修改 `coremail-release.mjs` 锁结构或拆分单工作流架构（相关长期架构演进见 §1.3）。
  - Windows ARM64 Desktop、macOS Intel 及额外系统版本未经项目负责人另行立项批准，不纳入本批交付矩阵。

### 1.2 关键术语与交付角色

| 术语 / 角色 | 含义与边界 |
| --- | --- |
| `DSH` / `$DSH_HOME` / `DSH profile` | DeepSeek Harness 宿主运行时、数据根目录（未设 `DSH_HOME` 时默认 `~/.dsh`）及隔离配置目录（`$DSH_HOME/profiles/<name>`）；员工终端默认使用 `web`，桌面壳专用 `heluo-desktop`。 |
| `底座`（`heluo-enterprise-base`） | 企业插件包根装配层，通过 `forgeEnterpriseBase` 服务就绪态受控挂载 Coremail Host 与 `dsh-mail`。 |
| `dsh-mail` / `既有独立服务` | `dsh-mail` 是 Coremail 提供的同版 DSH 插件；`既有独立服务` 指员工本机在 Forge/DSH 之外独立运行的 Coremail 服务，同一 OS 账户下可与 Forge 共用邮箱库或按需维持各自归属。 |
| `签名闭包` / `客户端会话公告` | `签名闭包`指 Coremail 上游按目标签发的完整组件包及 `forge-closure.json` 验签清单；`客户端会话公告`指浏览器插件向 Host POST 当前会话并轮询受管入口状态的协议。 |
| `Forge IAM` / `Discovery` / `clientSecretEmbedded` | Forge 企业身份插件、OIDC/IAM 元数据发现及是否将客户端密钥随包内嵌的标记（`false` 时由管理员在首启前预置）。 |
| `批次存储`（`batchStore`） | 私有 runner 上位于检出目录外的持久化目录，按 `<batchStore>/<tag>/corp.<privateBuild>/<sourceCommit>/` 保存选版回执 `candidate.json`、暂存回执 `stage.json`、制品锁 `release-lock.json` 与原件。 |
| `S0–S3` / `F0–F5` | Coremail 联调阶段门禁（`S0` 接缝隔离、`S1` 私版闭包、`S2` 真组件集成、`S3` 目标真机与企业试点）与 Forge 实施轨道（`F0` 渠道隔离、`F1` 锁与封包、`F2` 桌面实物回读等），详见[实施计划 §1](2026-12-01-coremail-bundled-activation.md#1-开工交接与放行)。 |
| `Heluo Forge 交付维护者` | 负责私有制包仓、环境配置、工作流触发、产物汇聚、草稿回读与接手闭环的主责角色（含原交付维护者与接手维护者）。 |
| `Forge 集成维护者` / `Coremail 上游` / `企业配置维护者` | 分别负责 Forge 主线候选提交、Coremail 目标签名闭包与源码/许可材料、企业 profile/策略与真实 IAM/网络验证。 |

### 1.3 备选方案与权衡（Alternatives Considered）

| 决策点 | 选定方案 | 被拒方案及原因 |
| --- | --- | --- |
| 制包工作流入口 | 使用私有仓 `forge-employee-package.yml`（逐目标触发） | 直接复用公开仓 `release-bundle.yml`：公开仓禁止挂载 `HELUO_COREMAIL_REPOSITORY_URL` / `HELUO_COREMAIL_PROBE_URL` 等私有变量（[repo-rules.mjs](../../scripts/lib/repo-rules.mjs) 门禁阻断）。 |
| 跨作业与产物汇聚 | 保持单工作流 `needs: employee` + `gh run rerun --failed` 补跑，显式记录私有 Artifacts 到 Forge 草稿的跨仓汇聚步骤 | 当场重构为独立生产者/消费者工作流或重写单 ZIP `verify-draft-release.mjs`：会改变已冻结的 S0–S2 / F1–F2 测试契约，超出本次接手交接范围（作为后续架构优化项登记）。 |
| 制品锁粒度 | 沿用 `release-lock.json` 整批锁定，第 2 个目标起传入首目标生成的 `approved_lock_sha256` | 当场拆分为“上游锚点 + 逐目标锁”两层结构：需改动 `coremail-release.mjs` 与 `coremail-build-context.mjs` 契约；现阶段通过同批复用 `approved_lock_sha256` 实现多目标增量构建。 |

### 1.4 风险与限度（Risks & Limits）

- **GitHub Actions 账单与存储配额**：`coremail-employee.workflow.yml` 的 `desktop` 作业使用 GitHub 托管 `macos-15`（高倍率计费）、`windows-2025` 与 `ubuntu-24.04`，且未设置 `retention-days`（默认保留 90 天）。账单受限时需提前接入隔离的 `self-hosted` macOS/Windows runner（须满足检出外独立工作目录、单次构建清理、不共享宿主凭据库），并定期清理过期 Artifacts。
- **`--config` 模式下不生成桌面更新与展示配置（本批既定裁决）**：`coremail-employee.workflow.yml` 当前以 `--config "$HELUO_EMPLOYEE_CONFIG_FILE"` 调用 [build-employee-package.mjs](../../scripts/build-employee-package.mjs)，而该脚本仅在 `--config-from-env` 下生成 `desktop-update.json` 与 `desktop-presentation.json`。**本交接批保持工作流 `--config` 模式不变，暂不携带应用内更新源或定制展示名**；严禁将 `HELUO_DESKTOP_UPDATE_*` 或 `HELUO_IAM_DISPLAY_NAME` 写入 `$HELUO_EMPLOYEE_CONFIG_FILE`（[private-bundle.mjs](../../scripts/lib/private-bundle.mjs) 会报 `CONFIG_UNKNOWN_KEY` 失败）。后续若需应用内自动更新，在交接闭环后另立变更走 `--config-from-env` 评审。
- **未签名壳与明文 HTTP 更新源风险**：按桌面打包方案，内网试点阶段在未做公证/代码签名或更新源使用明文 `http://` 且未配 `publicKey` 时，存在系统拦截提示与中间人篡改更新包风险；此类构建**仅限受控内网试点，禁止暴露公网**。
- **Coremail 跨代次数据不可逆**：若升级后 Coremail 执行了本地数据结构迁移，旧版描述符检测到新代次数据时将拒绝激活；此时禁止强行降级激活，应保留数据与回执并由 Coremail 上游提供前向修复版本。

## 2. 接手起点（2026-12-07 核验基线）

- **已经交付**。试装草稿 `v0.1.38-test.2`（`hrygo/heluo-forge` Release ID `470763729`）包含 `linux-arm64` 员工 ZIP（Asset ID `838797724`）和对应 `linux-arm64` FFmpeg 源码附件（Asset ID `838797728`）。该员工 ZIP 绑定 Forge `a7561a37a3675056c542f010f7ef0cf99a4c5eb4`、Coremail `v1.24.4`（Coremail Release `470730466`）及 `development` 通道。`2026-12-07` 回读时 `v1.24.4` 仍为最新正式版；常规新批次仍须重新执行 `Latest` 选版。
- **已经实测**。上述 `linux-arm64` 员工 ZIP 已在隔离环境下由普通用户完成安装。在目标可达与断网**两种网络状态下**，Forge 工作台均可用（可达时匿名探测通过，断网时 Coremail 保持预装停用）。使用合成邮箱完成首次连接后，`web` 与 `heluo-desktop` 两个 DSH profile 经成品内的 `dsh-mail` 共享同一邮箱库和服务进程；首端撤回后旧访问返回 `403`，另一端继续可用；最后一端撤回后核对退出回执、工作进程消失及安装保留。**本项实测仅覆盖隔离环境合成邮箱下的 DSH profile，独立 Electron 桌面安装包（`.deb` / `.dmg` / `.exe`）与真实企业邮箱均未实测。** 受控联合验收记录见 Coremail #84 评论 `7448277465`。
- **桌面作业与整次运行**。私有 Actions 运行 `47585335650` 的 `employee` 作业成功，`desktop` 作业因 GitHub Actions 账单限制在分配 runner 前失败，整次运行结论为失败；草稿 `470763729` 仅含上述两件附件。接手后可通过 `gh run view 47585335650 --repo "$DELIVERY_REPO"`、Release ID `470763729` 及 `#84` 回执重新定位产物，无需依赖原试装机本地数据目录。
- **代码合入主线进度**。[Forge #565](https://github.com/hrygo/heluo-forge/issues/565) 是功能跟踪入口。[PR #729](https://github.com/hrygo/heluo-forge/pull/729) 接续已关闭的 [PR #568](https://github.com/hrygo/heluo-forge/pull/568)，纳入企业底座首装修复 `a7561a37`，并处理客户端会话公告失败。实施计划使用 `CORP-DSH-PLAN-040`。提交验签、必需检查和代码所有者批准以当前 PR 提交为准。

## 3. FFmpeg 与再分发合规边界

员工包需支持 Coremail 在离线现场无需下载浏览器即可准备运行环境。Coremail 的离线浏览器由 Playwright 管理，内含 Chromium、Chromium Headless Shell 及目标平台随附的 FFmpeg（Playwright 用于视频编码）。**`v0.1.38-test.2` 中的额外源码 ZIP（`ffmpeg-7.0.1-playwright-1011-linux-arm64-source.zip`）仅对应当前 `linux-arm64` 试装草稿中随包分发的 FFmpeg 二进制源码**，不覆盖其余四个目标。

两条再分发合规线须分开核对、分别放行：

1. **Coremail 组件线**：[build-employee-package.mjs](../../scripts/build-employee-package.mjs) 的 `stageCoremailTarget` 会将签名闭包中的 `checked.distribution` 声明文件写入 `components/coremail/`。每个新增目标须由 `Coremail 上游` 交付完整二进制、对应源码包或获准源码取得方式、适用许可与声明、编译配置及补丁对应关系，并由 `Heluo Forge 交付维护者` 按成品逐项核对（不同目标可共用同份源码包，但须证明源码、补丁与构建记录覆盖各自实际二进制）。**Forge 维护者不得在本地增删或修改随包二进制**；任何调整（包括上游评估是否可移除未使用的 `ffmpeg`）均须由 `Coremail 上游` 重新形成签名运行时与新批次，再从冷机复验。 [FFmpeg 源码分发说明](https://ffmpeg.org/legal.html) · [Playwright 浏览器依赖说明（2026-12-07 核验 `1.x` 体系）](https://playwright.dev/docs/intro#system-requirements)
2. **Desktop 宿主与内置运行时线**：Chromium、Electron、Node、DSH 等宿主侧随包依赖按[桌面成套打包计划](2026-11-19-desktop-bundle-packaging.md#1-目标与范围)管理。按该计划 2026-12-01 裁决，[stage-desktop-payload.mjs](../../scripts/stage-desktop-payload.mjs)（`pruneLicenceDocuments`）在桌面打包阶段会主动剥离 DSH 与内置运行时的许可文本，第三方再分发许可书面结论目前仍未形成。因此，**FFmpeg 源码附件不替代整体桌面再分发许可结论，整体许可文本、版权声明与源码提供方式未结案前，不得跳过桌面发布门禁直接扩大正式分发。**

## 4. 全平台矩阵

每个平台均须先产出同目标员工 ZIP，再以该 ZIP 派生对应桌面安装包（`windows-arm64-employee-web` 除外）。员工 Web 覆盖全部 5 个目标，桌面端覆盖 4 个构建目标（`macos-arm64` DMG、`windows-x64` NSIS EXE 与目录 ZIP、`linux-x64` `amd64` DEB、`linux-arm64` `arm64` DEB）。

| 私有工作流 `target` | 交付形态 | 当前进度与下一项 |
| --- | --- | --- |
| `macos-arm64` | Apple Silicon 员工 ZIP、DMG | 私有工作流已有入口；分支曾以本机隔离试装签名构建员工 ZIP，本批仍需交付级签名运行时、同源员工 ZIP 与 DMG。用 Apple Silicon 普通用户核对离线准备、系统首开策略（未签名安装按既有企业内部例外审批策略处置）、本机授权、再启动与整套启停。 |
| `windows-x64` | 员工 ZIP、NSIS EXE（含 `.blockmap`）、桌面目录 ZIP（直接归档同次 NSIS 构建的 `win-unpacked/`） | 历史通用 Forge 工作流已有实物构建证据；本批需完整 Coremail Windows x64 签名运行时及同源成品。原生核验目标 Windows 版本（若含 Windows 10 须先核对锁定依赖与目标机实测）、Playwright/DSH、`LOCALAPPDATA`/`APPDATA` 路径与启动器、SmartScreen、首次连接及覆盖换版。 |
| `linux-x64` | 员工 ZIP、`amd64` DEB | 历史通用 Forge DEB 已有实装证据；本批需 Linux x64 签名运行时、浏览器系统依赖与目标机验收。若含银河麒麟 x86_64，须在实际发行版与终端策略下单独实测。 |
| `linux-arm64` | 员工 ZIP、`arm64` DEB | 本批员工 ZIP 已通过隔离环境合成邮箱的 DSH profile 试装（`v0.1.38-test.2`）；仍需补齐同源 `arm64` DEB 构建、独立 UAT 主机复验、银河麒麟 aarch64 实机与真实企业联调。Ubuntu/Debian 证据按实际发行版归档。 |
| `windows-arm64-employee-web` | 原生 ARM64 员工 ZIP（经 DSH Web 启动，无 Desktop） | `coremail-employee.workflow.yml` 显式跳过该目标的 `desktop` 作业。截至 `2026-12-07`，上游 Windows 启动器事项 Coremail #119 与草稿 PR #130 仍处于开启状态。须先在正式 Release 核对修复与目标运行时，再在 Windows ARM64 原生实测 Node、浏览器、DSH 与首次连接。 |

## 5. 交接与端到端执行顺序

```mermaid
flowchart TD
  S1["1. 接收权限与基线<br/>接手私有制包仓/环境/Runner，回读 470763729 与 47585335650"] --> S2["2. 统一 Forge 候选<br/>PR #729 合入 main，同步 HELUO_COREMAIL_APPROVED_FORGE_COMMIT"]
  S1 --> S3["3. 选版、签发与独立验签<br/>Coremail 交目标闭包与源码，企业交已签 profile/策略"]
  S2 --> G1{"第 2 步与第 3 步均<br/>对同一批次签收？"}
  S3 --> G1
  G1 -->|是| S4A["4a. 私有工作流阶段一<br/>首目标运行写 release-lock.json，获取 lockSha256"]
  S4A --> S4B["4b. 私有工作流阶段二<br/>传入 approved_lock_sha256 串行产出其余目标 ZIP 与桌面包"]
  S4B --> S4C["4c. 跨仓取件与草稿汇聚<br/>gh run download 取私有 Artifacts -> 逐目标核验 -> 上传 Forge Draft"]
  S4C --> S5["5. 原生目标机与企业联调<br/>预置 trust/coremail、离线安装、探测/双端共享、换版与回退演练"]
  S5 --> S6["6. 草稿回读与后续发布<br/>按固定 Release ID 回读全量附件并记录放行/阻塞"]
```

| 顺序 | 负责角色 | 核心动作 | 交付给下一环节的输出 |
| --- | --- | --- | --- |
| 1. 接收权限和基线 | 原交付维护者、接手 `Heluo Forge 交付维护者` | 交接私有制包仓（`$DELIVERY_REPO`）、交付环境（试装/正式）、Runner 权限、签发联系人与目标设备；用接手人账号回读 `hrygo/heluo-forge` 草稿 `470763729`、私有运行 `47585335650` 及 Coremail #84 回执；按**先创建并验证新凭据、再撤销旧凭据**顺序轮换 `HELUO_COREMAIL_ACTIONS_READ_TOKEN`、`HELUO_COREMAIL_RELEASE_READ_TOKEN`、`$FORGE_REPO` `contents: write` 凭据及 `$DELIVERY_REPO` 环境/Runner 访问权（不轮换 Coremail 上游私钥）。 | 可独立回读原件与回执的账号、可用隔离 runner、草稿写入权限。 |
| 2. 统一 Forge 候选与环境同步 | `Forge 集成维护者`、`Heluo Forge 交付维护者` | 推动 [PR #729](https://github.com/hrygo/heluo-forge/pull/729) 完成 `CODEOWNERS` 批准并合入 `main`；合入后将最终主线提交 SHA 同步写入试装环境变量 `HELUO_COREMAIL_APPROVED_FORGE_COMMIT`（正式批另须在 `hrygo/heluo-forge` 推送指向该提交的附注 Git Tag）。 | 已合入主线的唯一 Forge SHA、全绿 CI 记录、已同步的 `HELUO_COREMAIL_APPROVED_FORGE_COMMIT`。 |
| 3. 选版、签发和独立验签 | `Coremail 上游`、`企业配置维护者`、`Heluo Forge 交付维护者` | 从 `HELUO_COREMAIL_REPOSITORY_URL` 指定的仓库调用 `/releases/latest` 选版（正式批拒绝草稿与预发布）并按 Release ID 固定；Coremail 按目标交付完整运行时、同版 `dsh-mail`、浏览器、再分发源码（或源码取得方式）与原生回执；企业交付分别按试装/正式渠道签发 `enterpriseProfile` 与 `recipientPolicy`；Runner 备齐独立验签器与信任目录。 | 统一 Forge SHA、上游 Release ID 与标签提交、各目标签名闭包与已批准的构建目标清单。 |
| 4. 逐目标制包与草稿汇聚 | `Heluo Forge 交付维护者` | 按 §6.2 串行触发 `forge-employee-package.yml`（先首目标立锁，再以 `approved_lock_sha256` 跑其余目标）；按 §6.3 从私有 Actions 下载 Artifacts，完成逐目标摘要、锁一致性与 DEB 无密钥检查，连同对应 FFmpeg 源码附件上传至 `hrygo/heluo-forge` 草稿 Release。 | 逐目标员工 ZIP、桌面成品、FFmpeg 源码附件、私有运行 ID/次数、Artifact ID、SHA-256 及 Forge Draft Release ID。 |
| 5. 原生目标机与企业联调 | `终端验收人员`、`企业配置维护者`、`Coremail 上游` | 按 §7 在各自原生设备实测实际成品字节；隔离合成场景与真实企业网络/账号分别留证；故障按 §8 归属处置。 | 逐目标实机签收结论（缺设备、权限或上游材料的目标显式标记受阻）。 |
| 6. 草稿回读与后续发布 | `Heluo Forge 交付维护者`、项目负责人 | 按固定 Release ID（正式批含 `git ls-remote`）全量回读草稿附件；登记试装接收人与回退件；确认桌面再分发许可与各目标 `S0–S3` 门禁后，按各自授权执行正式发布、下载站准入与更新通道启用。 | 接收人可取件、安装、排障与回退；脱敏结论回填至 [Forge #565](https://github.com/hrygo/heluo-forge/issues/565) 与 Coremail #84。 |

第 1 步完成后，可并行推进第 2 步（PR #729 合入与环境 SHA 同步）和第 3 步（上游材料核验与备料）；**第 2 步与第 3 步均对同一批次签收后，才进入第 4 步**。建议优先以 **`macos-arm64` 员工 ZIP → 同源 DMG** 打通首个新增端到端闭环，期间同步准备 `windows-x64` 与银河麒麟设备、网络和上游闭包。

## 6. 制包与交付操作卡

### 6.1 交付环境隔离与文件 Schema

[coremail-build-context.mjs](../../scripts/lib/coremail-build-context.mjs) 强制校验 `trustDirectory/official-index.json` 的 `channel` 必须精确匹配运行模式（`private-test` 对应 `development`，`private` 对应 `production`），否则直接以 `COREMAIL_BUILD_CONFIG` 失败。因此，**试装（如 `forge-delivery-test`）与正式（如 `forge-delivery`）须设为两个独立 GitHub Environment**（或各自绑定对应通道的 `HELUO_COREMAIL_BUILD_INPUT`、`trustDirectory` 与 `enterpriseProfile`）。

在私有制包仓 `$DELIVERY_REPO` 打开 `Settings → Environments → <DELIVERY_ENVIRONMENT>` 复核权限。`employee` 作业要求隔离的 `self-hosted`、`Linux`、`forge-release` runner（`private-test` 与 `private` 均使用该受控 runner，避免共享宿主目录和凭据库）；所有路径均须位于检出目录外且为**无符号链接的规范绝对路径**。

| 键名 | 类型 | 消费方与必填约束 |
| --- | --- | --- |
| `HELUO_COREMAIL_REPOSITORY_URL` | Variable | 选版步骤读取；合法 GitHub HTTPS 仓库 URL（无凭据、查询参数或片段），用于比对受信 `repositoryId`。 |
| `HELUO_COREMAIL_PROBE_URL` | Variable | 制包步骤读取；合法 HTTPS URL（规范 `URL.href` 与已签 `enterpriseProfile` 精确一致）。 |
| `HELUO_COREMAIL_APPROVED_FORGE_COMMIT` | Variable | `private-test` 准入校验；必须等于触发参数 `forge_commit`（40 位小写十六进制 SHA）。 |
| `HELUO_PUBLIC_LICENSE` | Variable | 传给 `build-employee-package.mjs --license`，填写标准 SPDX 许可标识（如 `Apache-2.0`）。 |
| `HELUO_COREMAIL_ACTIONS_READ_TOKEN` | Secret | 具备 `$DELIVERY_REPO` **`Environments: read`** 权限，供 [coremail-actions-input.mjs](../../scripts/lib/coremail-actions-input.mjs) 在进程内按名读取环境 Variables。 |
| `HELUO_COREMAIL_RELEASE_READ_TOKEN` | Secret | 映射为 `GH_TOKEN` 传入 `Select and lock the release` 步骤（[coremail-release.mjs](../../scripts/lib/coremail-release.mjs)），需具备该私有仓库的 Release 只读权限；不传入 `Make and verify the employee ZIP`。 |
| `HELUO_COREMAIL_BUILD_INPUT` | Secret（路径） | 指向 runner 本地规范 JSON 文件，必填键与类型：`repositoryId`（正整数）、`targets`（目标名称字符串数组）、`batchStore`（目录路径）、`materialsDirectory`（目录路径，下设 `<target>/forge-closure.json` 及闭包声明文件）、`verifierDirectory`（目录路径，须含 `scripts/lib/coremail-forge-lock.js`、`scripts/lib/coremail-forge-closure.js`、`src/managed/trust.js`）、`trustDirectory`（目录路径，须含不同 SPKI 指纹的 Ed25519 公钥 `release.pem` 与 `enterprise.pem`，以及 `official-index.json`：`{"channel":"development"\|"production","publicKey":"<Ed25519 SPKI PEM>"}`）、`enterpriseProfile`（已签 JSON 文件路径）、`recipientPolicy`（已签策略 JSON 文件路径）。 |
| `HELUO_EMPLOYEE_CONFIG_FILE` | Secret（路径） | 指向 runner 本地 `0600` 权限 `.env` 私版配置文件（字段对齐 [企业配置声明与读取机制](../architecture/enterprise-config.md)，键名以 `services/forge-desktop/enterprise-config.mjs` 的声明为准）。`linux-x64` 与 `linux-arm64` 必须省略 `HELUO_IAM_CLIENT_SECRET` 和 `HELUO_IAM_CLIENT_SECRET_FILE`。工作流要求这两个目标的员工 ZIP 回执为 `clientSecretEmbedded: false` 才会上传，派生 DEB 同样由管理员按 §7 预置。若获准在 macOS 或 Windows 随包内嵌密钥，用独立受控批次配置 `HELUO_IAM_CLIENT_SECRET` 或绝对路径 `HELUO_IAM_CLIENT_SECRET_FILE`，并按 §6.3 隔离草稿制品。 |

- **`batchStore` 目录布局与跨阶段约束**：`coremail-release.mjs` 按 `<batchStore>/<tag>/corp.<privateBuild>/<sourceCommit>/` 存放 `candidate.json`、`stage.json`、`release-lock.json` 及 `.coremail-stage-*` 目录。当传入 `approved_lock_sha256`（含 `private` 阶段二及 `private-test` 第 2+ 个目标）时，流程**离线校验 `batchStore` 而不重连 GitHub 下载原件**，因此同批次各作业必须共享同一持久 `batchStore`（迁移 runner 时须原样保留相对目录布局与文件权限）。
- **草稿发布凭据边界**：`coremail-employee.workflow.yml` 本身不向 `hrygo/heluo-forge` 写入 Release；向 `$FORGE_REPO` 创建与上传草稿 Release 须由具备 `$FORGE_REPO` `contents: write` 权限的获准发布身份在受控终端或独立汇聚作业执行。

### 6.2 变量字典与触发命令

先核对私有仓 `.github/workflows/forge-employee-package.yml` 与本仓[员工包工作流模板](../../deploy/clients/coremail-employee.workflow.yml)是否存在差异。下表列出触发、取件与草稿汇聚共用的 Shell 变量约定：

| 变量 | 来源与格式约束 |
| --- | --- |
| `DELIVERY_REPO` | 私有制包仓（`<owner>/<repo>`） |
| `DELIVERY_WORKFLOW_REF` | 私有制包仓运行工作流所用的受控分支/标签（如 `main`） |
| `DELIVERY_ENVIRONMENT` | 交付环境名（如试装 `forge-delivery-test`、正式 `forge-delivery`，对应工作流必填输入 `delivery_environment`） |
| `FORGE_REPO` | Heluo Forge 仓库（`hrygo/heluo-forge`，承载草稿 Release `$FORGE_DRAFT_ID`） |
| `FORGE_TAG` | 试装用 `vX.Y.Z-test.N`（由工作流在本地检出创建）；正式批用已在 `$FORGE_REPO` 推送指向 `FORGE_SOURCE_COMMIT` 的附注标签 `vX.Y.Z` |
| `FORGE_SOURCE_COMMIT` | 已批准的 40 位 Forge 提交 SHA |
| `PRIVATE_BUILD` | 正整数批次号（如 `1`；若变更输入或源码字节重构同一 `FORGE_TAG` + `FORGE_SOURCE_COMMIT`，须递增） |
| `TARGET` | `macos-arm64` / `windows-x64` / `linux-x64` / `linux-arm64` / `windows-arm64-employee-web` 之一 |
| `APPROVED_LOCK_SHA256` | 64 位小写 hex；首次生成锁的摘要，从阶段一作业的 `$GITHUB_STEP_SUMMARY` 取得 |
| `RUN_ID` / `WORK_DIR` / `UPLOAD_DIR` / `DRAFT_NOTES` / `FORGE_DRAFT_ID` | 私有运行 ID、本机临时工作目录、草稿上传暂存目录、草稿说明文件路径及草稿 Release 数字 ID |

**1）试装批次（`mode=private-test`，使用 `development` 索引）**：同一批次**严禁并发触发多个目标**，且从第 2 个目标起必须传入首目标生成的 `APPROVED_LOCK_SHA256`（否则 `coremail-release.mjs` 因已存在 `release-lock.json` 报 `COREMAIL_LOCK_EXISTS`）：

```sh
# 目标 1（生成 release-lock.json 并产包）
gh workflow run forge-employee-package.yml --repo "$DELIVERY_REPO" --ref "$DELIVERY_WORKFLOW_REF" \
  -f delivery_environment="$DELIVERY_ENVIRONMENT" \
  -f forge_tag="$FORGE_TAG" -f forge_commit="$FORGE_SOURCE_COMMIT" \
  -f private_build="$PRIVATE_BUILD" -f mode=private-test -f target="$TARGET"

# 从上述运行的 Job Summary 读取 "Coremail release lock SHA-256 `<sha>`" 赋值 APPROVED_LOCK_SHA256 后，串行跑后续目标：
gh workflow run forge-employee-package.yml --repo "$DELIVERY_REPO" --ref "$DELIVERY_WORKFLOW_REF" \
  -f delivery_environment="$DELIVERY_ENVIRONMENT" \
  -f forge_tag="$FORGE_TAG" -f forge_commit="$FORGE_SOURCE_COMMIT" \
  -f private_build="$PRIVATE_BUILD" -f mode=private-test -f target="$TARGET" \
  -f approved_lock_sha256="$APPROVED_LOCK_SHA256"
```

**2）正式批次（`mode=private`，使用 `production` 索引）**：阶段一留空 `approved_lock_sha256` 仅生成整批锁摘要（此时 `$TARGET` 填任意一个有效目标即可，锁覆盖 `HELUO_COREMAIL_BUILD_INPUT` 中的全部 `targets`）；核准后再传入 `approved_lock_sha256` 逐目标产包：

```sh
# 阶段一：仅生成并输出正式制品锁摘要（不产包）
gh workflow run forge-employee-package.yml --repo "$DELIVERY_REPO" --ref "$DELIVERY_WORKFLOW_REF" \
  -f delivery_environment="$DELIVERY_ENVIRONMENT" \
  -f forge_tag="$FORGE_TAG" -f forge_commit="$FORGE_SOURCE_COMMIT" \
  -f private_build="$PRIVATE_BUILD" -f mode=private -f target="$TARGET"

# 阶段二：批准 lockSha256 后逐目标构建员工 ZIP 与 Desktop 安装包
gh workflow run forge-employee-package.yml --repo "$DELIVERY_REPO" --ref "$DELIVERY_WORKFLOW_REF" \
  -f delivery_environment="$DELIVERY_ENVIRONMENT" \
  -f forge_tag="$FORGE_TAG" -f forge_commit="$FORGE_SOURCE_COMMIT" \
  -f private_build="$PRIVATE_BUILD" -f mode=private -f target="$TARGET" \
  -f approved_lock_sha256="$APPROVED_LOCK_SHA256"
```

### 6.3 产物取件、Draft 汇聚、校验与回读

`coremail-employee.workflow.yml` 将逐目标成品上传至私有仓 Actions Artifacts。`employee` 作业用 `archive: false` 保存原始员工 ZIP，Artifact 名称就是 ZIP 文件名，并输出 `archive_id`。`desktop` 作业把桌面成品归档在 `desktop-<tag>-corp.<build>-<target>` Artifact。公开交付脚本各自依赖 `heluo-forge-employee-assets.zip` 或草稿中的 `source-receipt`，逐目标制品按以下流程汇聚与终检。 [草稿校验](../../scripts/verify-draft-release.mjs) · [站点制包](../../scripts/build-site-package.mjs) · [桌面回执](../../scripts/write-desktop-receipt.mjs)

1. **取件与本地核验**：在 Bash 中执行，`WORK_DIR` 使用本批专用的空临时目录。从同一次私有运行按 Artifact ID 下载原始员工 ZIP 并核对摘要，桌面成品单独按名称解包。`gh run download` 会解开 ZIP，员工包应通过 Artifact 下载 API 保留原件。 [Artifact 下载 API](https://docs.github.com/en/rest/actions/artifacts#download-an-artifact)
   ```sh
   mkdir -p "$WORK_DIR/$TARGET" "$UPLOAD_DIR" || exit 1
   BUNDLE="heluo-forge-${FORGE_TAG}-corp.${PRIVATE_BUILD}-${TARGET}"
   ZIP_FILE="$WORK_DIR/$TARGET/$BUNDLE.zip"
   RUN_ARTIFACTS=$(gh api --paginate --slurp "repos/$DELIVERY_REPO/actions/runs/$RUN_ID/artifacts?per_page=100") || exit 1
   EMPLOYEE_ARTIFACT=$(printf '%s\n' "$RUN_ARTIFACTS" | jq -ce --arg name "$BUNDLE.zip" '
     [.[].artifacts[] | select(.name == $name and .expired == false)] |
     if length == 1 then .[0] else error("expected one employee ZIP artifact") end') || exit 1
   EMPLOYEE_ARTIFACT_ID=$(printf '%s\n' "$EMPLOYEE_ARTIFACT" | jq -er '.id | select(type == "number")') || exit 1
   EMPLOYEE_DIGEST=$(printf '%s\n' "$EMPLOYEE_ARTIFACT" | jq -er '.digest | capture("^sha256:(?<hex>[a-f0-9]{64})$").hex') || exit 1
   gh api "repos/$DELIVERY_REPO/actions/artifacts/$EMPLOYEE_ARTIFACT_ID/zip" > "$ZIP_FILE.part" || exit 1
   printf '%s  %s\n' "$EMPLOYEE_DIGEST" "$ZIP_FILE.part" | sha256sum --status -c - || exit 1
   mv "$ZIP_FILE.part" "$ZIP_FILE" || exit 1
   if [ "$TARGET" != windows-arm64-employee-web ]; then
     DESKTOP_ARTIFACT="desktop-${FORGE_TAG}-corp.${PRIVATE_BUILD}-${TARGET}"
     gh run download "$RUN_ID" --repo "$DELIVERY_REPO" --name "$DESKTOP_ARTIFACT" \
       --dir "$WORK_DIR/$TARGET/$DESKTOP_ARTIFACT" || exit 1
   fi

   # 1) 员工 ZIP 完整性与元数据校验（ZIP 内含同名顶层目录）
   unzip -t "$ZIP_FILE" || exit 1
   EXTRACT_DIR="$WORK_DIR/$TARGET/extracted"
   mkdir -p "$EXTRACT_DIR" && unzip -q "$ZIP_FILE" -d "$EXTRACT_DIR" || exit 1
   BUNDLE_DIR="$EXTRACT_DIR/$BUNDLE"
   (cd "$BUNDLE_DIR" && sha256sum --status -c SHA256SUMS) || exit 1
   jq -e --arg c "$FORGE_SOURCE_COMMIT" --arg l "$APPROVED_LOCK_SHA256" --arg t "$TARGET" \
     '.source.commit == $c and .coremail.releaseLockSha256 == $l and .coremail.target == $t' \
     "$BUNDLE_DIR/employee-manifest.json" >/dev/null || exit 1

   # 2) Linux DEB 额外核对包内无密钥（先落包内清单再扫描，读取失败即中止，不吞错误码）
   if [ "$TARGET" = linux-x64 ] || [ "$TARGET" = linux-arm64 ]; then
     DEB_PATH=$(find "$WORK_DIR/$TARGET/$DESKTOP_ARTIFACT" -maxdepth 1 -type f -name '*.deb' -print -quit) || exit 1
     [ -n "$DEB_PATH" ] || { echo "Desktop DEB is missing for $TARGET" >&2; exit 1; }
     DEB_ARCH=$(dpkg-deb -f "$DEB_PATH" Architecture) || { echo "读取 DEB 架构失败: $DEB_PATH" >&2; exit 1; }
     case "$TARGET:$DEB_ARCH" in
       linux-x64:amd64|linux-arm64:arm64) ;;
       *) echo "DEB 架构 $DEB_ARCH 与 $TARGET 不匹配" >&2; exit 1 ;;
     esac
     DEB_CONTENTS="$WORK_DIR/$TARGET/deb-contents.txt"
     dpkg-deb --contents "$DEB_PATH" > "$DEB_CONTENTS" \
       || { echo "读取 DEB 包内清单失败: $DEB_PATH" >&2; exit 1; }
     if grep -E 'iam-client-secret\.txt|client-secret\.json' "$DEB_CONTENTS"; then
       echo "DEB 内含 IAM 客户端密钥文件，禁止上传或分发: $DEB_PATH" >&2
       exit 1
     elif [ "$?" -ne 1 ]; then
       echo "DEB 包内清单扫描失败: $DEB_PATH" >&2
       exit 1
     fi
     (set -o pipefail
       dpkg-deb --fsys-tarfile "$DEB_PATH" \
         | tar -xOf - "./opt/Heluo Forge Enterprise/resources/enterprise-assets/employee-manifest.json" \
         | jq -e '.clientSecretEmbedded == false' >/dev/null) \
       || { echo "DEB 内 employee-manifest.json 抽取失败或 clientSecretEmbedded 不为 false: $DEB_PATH" >&2; exit 1; }
   fi
   ```
   > **受限草稿隔离规则**：凡 `employee-manifest.json` 中 `clientSecretEmbedded` 为 `true` 的制品（含员工 ZIP、macOS DMG 或 Windows NSIS/目录 ZIP 在 `.env` 启用密钥内嵌时），**仅限受控草稿（具备 `$FORGE_REPO` 写权限人员）内部分发，严禁进入内网下载站或公开发布目录**；需要下载站分发的安装形态须使用 `clientSecretEmbedded: false` 的 Linux DEB 或在私有配置中不内嵌密钥改由 §7 管理员预置。
2. **暂存汇聚、补充 FFmpeg 源码并上传草稿**：若 Coremail 上游提供源码包或获准取得方式，由 `Heluo Forge 交付维护者` 在上传前核对或打包为 `ffmpeg-<ver>-playwright-<build>-<target>-source.zip`（`<ver>` 与 `<build>` 取自对应目标 Playwright FFmpeg 许可/构建记录），并将全部已验成品与 FFmpeg 源码 ZIP 集中复制到 `$UPLOAD_DIR`。上传器使用受控环境提供的 `GH_TOKEN`，支持在同一草稿中分批追加和重传。交付维护者按同一 tag 串行执行汇聚、回读和正式发布，回读完成前保持草稿状态。 [草稿上传器](../../scripts/upload-draft-release.mjs)
   ```sh
   cp -f "$ZIP_FILE" "$UPLOAD_DIR/" || exit 1
   if [ "$TARGET" != windows-arm64-employee-web ]; then
     DESKTOP_DIR="$WORK_DIR/$TARGET/$DESKTOP_ARTIFACT"
     for asset in "$DESKTOP_DIR"/*.zip "$DESKTOP_DIR"/*.dmg "$DESKTOP_DIR"/*.exe "$DESKTOP_DIR"/*.blockmap "$DESKTOP_DIR"/*.deb; do
       if [ -f "$asset" ]; then cp -f "$asset" "$UPLOAD_DIR/" || exit 1; fi
     done
   fi
   # 将对应目标的 ffmpeg-*-source.zip 复制进 "$UPLOAD_DIR"/ 后统一上传：
   forge_draft_id() {
     release_pages=$(gh api --paginate --slurp "repos/$FORGE_REPO/releases?per_page=100") || return 1
     printf '%s\n' "$release_pages" | jq -r --arg tag "$FORGE_TAG" \
       'first(.[][] | select(.tag_name == $tag and .draft == true) | .id) // empty'
   }
   FORGE_DRAFT_ID=$(forge_draft_id) || { echo "Cannot list releases for $FORGE_REPO" >&2; exit 1; }
   if [ -z "$FORGE_DRAFT_ID" ]; then
     # 同名 tag 已有非草稿 Release 时中止，不创建另一份草稿。
     if gh release view "$FORGE_TAG" --repo "$FORGE_REPO" >/dev/null 2>&1; then
       echo "Refusing to overwrite published release $FORGE_TAG" >&2
       exit 1
     fi
     gh release create "$FORGE_TAG" --repo "$FORGE_REPO" --target "$FORGE_SOURCE_COMMIT" --draft --notes-file "$DRAFT_NOTES" || exit 1
     FORGE_DRAFT_ID=$(forge_draft_id) || { echo "Cannot list releases for $FORGE_REPO" >&2; exit 1; }
   fi
   : "${FORGE_DRAFT_ID:?Draft Release ID is missing}"
   DRAFT_SNAPSHOT=$(gh api "repos/$FORGE_REPO/releases/$FORGE_DRAFT_ID") || exit 1
   printf '%s\n' "$DRAFT_SNAPSHOT" | jq -e --arg tag "$FORGE_TAG" --arg commit "$FORGE_SOURCE_COMMIT" \
     '.draft == true and .tag_name == $tag and .target_commitish == $commit' >/dev/null \
     || { echo "Draft $FORGE_DRAFT_ID does not match $FORGE_TAG at $FORGE_SOURCE_COMMIT" >&2; exit 1; }
   node scripts/upload-draft-release.mjs --tag "$FORGE_TAG" --repo "$FORGE_REPO" \
     --expect-release-id "$FORGE_DRAFT_ID" --directory "$UPLOAD_DIR" --json || exit 1
   ```
   `$UPLOAD_DIR` 只存放本批已核验的待上传普通文件。上传器逐件将文件读入内存，需为最大单件及请求缓冲预留内存。上传期间保留本地原件供回读和重传。`$DRAFT_NOTES` 按平台列出员工安装包、桌面成品、对应 `ffmpeg-*-source.zip` 名称与 SHA-256，以及未实测边界。
3. **固定 ID 回读与验收归档**：沿用上传时的草稿数字 ID 并按该 ID 有序回读全部附件。跨会话回读时从上传记录取得 `FORGE_DRAFT_ID`（`private` 正式批同时用 `git ls-remote` 核对远端附注 tag 指向；`private-test` 试装标签未推远端时核对草稿 `target_commitish == $FORGE_SOURCE_COMMIT`）：
   ```sh
   : "${FORGE_DRAFT_ID:?Set the Release ID recorded at upload}"
   # 仅 formal private 批（已推送附注 tag）执行：
   # git ls-remote --exit-code "https://github.com/$FORGE_REPO.git" "refs/tags/${FORGE_TAG}^{}"
   gh api "repos/$FORGE_REPO/releases/$FORGE_DRAFT_ID" \
     --jq '{id,tag_name,target_commitish,draft,published_at,assets:(.assets|sort_by(.id)|[.[]|{id,name,size,state,digest}])}'
   ```
   核对草稿状态、tag 和源提交，再与本批清单逐项比对附件名称、字节数和 SHA-256。若 API 未提供摘要，按 Asset ID 取回原件计算。缺件、换件或状态变化时停止分发。每份受控交接回执固定包含：`Forge commit`、私有工作流/运行 ID 与次数、`PRIVATE_BUILD`、目标（`target`）、上游 Release ID 与标签提交、制品锁与闭包 SHA-256、企业配置摘要、Asset ID / 大小 / SHA-256、实际 OS/架构与测试用户角色、操作与耗时、可公开稳定错误码、验收结论及回退件与回退责任方。脱敏存档至受控目录，公开工单仅写目标、版本、状态与受控编号。

## 7. 逐目标的成品验收与端末实操

| 场景 | 员工从正常入口执行 | 通过条件 |
| --- | --- | --- |
| 冷机离线安装与首启 | 在独立普通用户和正确架构上，按员工 ZIP 说明或原生 DMG、NSIS、DEB 启动；执行前确认 **`$DSH_HOME/trust/coremail/`**（未设 `DSH_HOME` 时默认 `~/.dsh/trust/coremail/`，或由 `COREMAIL_MANAGED_TRUST_DIR` 指定）已按企业策略预置信任锚（`release.pem` / `enterprise.pem` / `official-index.json`）。 | Forge 工作区可打开。Coremail 载荷准备与核心首启分别留证。无目标网络时软件保持安装、服务与插件保持停用。离线浏览器可准备。 |
| 正常可达及首次连接 | 接通目标网络，观察后台匿名探测；首用通过本机连接页完成授权，随后在 Forge 使用邮件能力。 | 已批准的匿名探测端点返回预期特征。Coremail 按签名配置判断，服务与同版 `dsh-mail` 随会话可用。未授权阶段由产品引导连接。邮件身份与 Forge IAM 会话分别核验。 |
| 断网、超时及恢复 | 已连接后切断目标网络，再恢复；另用受控条件复验代理门户、证书失败或未获准的重定向。 | 无有效证明时保持停用或依契约撤回旧入口，Forge 核心可用。恢复后在当前会话重新校验并按授权挂载。记录实际等待时长与稳定错误码。 |
| 双 profile 共享与撤回 | 同一 OS 账户打开 `web` 与 `heluo-desktop`，通过各自当前会话的 `dsh-mail` 读取同一合成邮件，再依次关闭连接。 | 共享同一受管库与服务进程；撤回首端后旧引用返回 `403`，另一端保持可用；最后一端退出后核对退出回执、工作进程消失及数据保留。验证 `既有独立服务` 的归属与状态。 |
| 换版、回退与卸载 | 在独立隔离数据上从获准旧版升版；**完全退出旧桌面应用后**，在桌面覆盖换版前先执行 `node <新员工包解压目录>/installer/init-enterprise-plugin.mjs --prepare-desktop-rollback --profile heluo-desktop --maintenance`；复核普通员工启动、权限与数据后，再复演回退与卸载。 | 变更前保留可核验原制品与回滚归档，受管数据未被覆盖或误删；若触发 Coremail 不可逆数据迁移，按 §1.4 规则保留数据而不强行降级激活。 |
| 企业实测和平台政策 | 在目标系统验证企业 IAM、浏览器系统依赖、软件源、Gatekeeper/SmartScreen 提示；`clientSecretEmbedded: false`（含 Linux DEB）由管理员通过安装包内 Node（Linux DEB 为 `"/opt/Heluo Forge Enterprise/resources/primary-runtime/dependencies/node/bin/node"`）进入 `$DSH_HOME/profiles/<profile>` 运行 `heluo-forge.mjs client-secret set ...`（标准输入注密）预置。仅在获准时用真实测试账号查询邮件。 | 真实企业网络、账号与浏览器互操作分别留证；离线签验、合成邮箱与模拟 IAM 边界严格分离。 |

试装与正式批次共用同一已批准匿名探测判据（仅检查连通性与目标特征，不携凭据、禁重定向、上限 16 KiB）。Linux 国内发行版（银河麒麟等）须额外覆盖包管理、原生浏览器系统库、应用沙箱与终端安全策略；Windows 目录 ZIP 与 NSIS 须各自走实入口；macOS 检查首开策略与工作区进入（挂载 `.dmg` 本身只证明镜像可读）。参考：[成品与桌面联调](../../.agents/skills/verify-app-regressions/references/installed-app-testing.md) · [终端管理员预置与轮换](../../.agents/skills/heluo-forge-release-bundle/references/sop.md#51-终端管理员预置与轮换) · [本地模拟 IAM](../../packages/forge-core-iam/docs/local-mock-testing.md) · [目标终端总验收 #123](https://github.com/hrygo/heluo-forge/issues/123)

## 8. 卡住时的归属与恢复

| 现象 | 当场处置动作 | 复工与回退条件 |
| --- | --- | --- |
| `Latest`、签名、许可、目标闭包或原生回执不齐 | `Heluo Forge 交付维护者` 冻结该目标，并请 `Coremail 上游` 在 Coremail #84 补齐明确材料；记录具体目标、Release 与缺件。 | 材料补齐后按同锁复验；若版本、闭包、签名输入或批准范围变化，递增 `PRIVATE_BUILD`（或新建批次）重新锁批制包。 |
| 账单、runner 或目标机权限导致作业未起 | `Heluo Forge 交付维护者` 先核查 Actions 失败注解、`employee` 结论和 Artifact 保留期，解决账单或调整工作流接入已批准的 `self-hosted` runner；设备提供方补齐实机。 | 工作流未变，且仅 `desktop` 失败、同次运行的员工 ZIP 仍可取件时，执行 `gh run rerun <run_id> --repo "$DELIVERY_REPO" --failed`。需要改工作流或原员工 ZIP 已不可用时，按 §6.2 重新 dispatch。已有 `release-lock.json` 且批准输入未变时可复用原 `PRIVATE_BUILD` 并传 `approved_lock_sha256`。若批准输入改变，或需重建已取件的员工 ZIP 且无法保持原字节，须递增 `PRIVATE_BUILD`。 |
| 首次试装 `employee` 失败，原触发未填写 `approved_lock_sha256` | `Heluo Forge 交付维护者` 按 §6.1 核对该批次是否已写入 `release-lock.json`。已写入时从 Job Summary 回收摘要。若写锁后未生成 Summary，在受控 runner 对该批次的 `release-lock.json` 计算 SHA-256，按下一行命令离线复验后登记并确认摘要。 | 批次尚无锁且工作流未变时可 `gh run rerun <run_id> --repo "$DELIVERY_REPO" --failed`。已有锁时，按 §6.2 的带摘要命令重新 dispatch 同一目标。批准输入未变时保持原 `PRIVATE_BUILD`。原运行的空摘要重跑会报 `COREMAIL_LOCK_EXISTS`。 |
| `batchStore` 中断残余 `.coremail-stage-*` 阻断重跑 | `Heluo Forge 交付维护者` 确认 runner 无活跃构建进程，先核实 `candidate.json` 与 `stage.json` 状态。 | **仅当 `candidate.json` 与 `stage.json` 均不存在**（`coremail-release.mjs` 报 `the batch contains staged files but has no selection receipt`）时才可移除未索引的 `.coremail-stage-*` 残余；若 `stage.json` 已存在严禁删除其引用的 `.coremail-stage-*` 目录。离线复验命令：`HELUO_COREMAIL_BUILD_MODE=<mode> HELUO_COREMAIL_BUILD_INPUT=<json> HELUO_COREMAIL_RELEASE_LOCK_SHA256=<sha> node scripts/lib/coremail-release.mjs --batch-store <store> --repository-id <id> --tag <tag> --corp <n> --source-commit <commit> --record-lock`。 |
| 企业探测或 IAM 不可达 | 公开记录仅写脱敏稳定错误码与场景；`企业配置维护者` 在受控环境核对配置值、CA、网络、代理与 `Discovery`。核心 Forge 功能保持可用。 | 目标网络与真实入口复验通过后恢复；签名策略变化时重签企业 profile 并立新锁。 |
| 安装后底座或邮件重复加载、旧权限仍有效 | `Forge 集成维护者` 记录成品摘要与实际宿主行为，先区分主线（含 PR #729 / `a7561a37`）与旧试装提交，暂停该目标推广。 | 用新制品复验原故障消除；应急恢复可通过切换旧获准制品或关闭邮件插件恢复核心工作区。 |
| 升级或数据恢复失败 | 终端管理员保留日志、旧安装与持久化数据，按原安装方式恢复获准旧制品；若涉及 Coremail 数据代次迁移，交由 `Coremail 上游` 确认迁移与格式。 | 核对工作区、历史数据与独立服务状态后解除维护；共享服务仅退出本次 Forge 持有连接。 |
| 草稿状态或资产变化 | `Heluo Forge 交付维护者` 停止取件与扩量，按固定 Release ID 与运行回执核查实际字节与上传来源。 | 经授权补齐并重新完成 `gh api`（及正式批 `git ls-remote`）全量回读一致后恢复。 |

## 9. 接手关闭条件与待确认项

**接手完成**以接手团队在自控环境独立完成一次目标构建、取件汇总、正常入口验收与回退演练为准。**全平台交付完成**以获准矩阵逐目标通过制品验签、实机试装、企业联调、再分发与草稿回读门禁为准。试装草稿与正式发布的授权范围和接收人各自登记；演练产生的临时设备、目录与测试账号按所属工具收尾清理，固定证据与受控回退件按组织约定留存。

| 待确认问题 | 回答方 | 最晚节点 |
| --- | --- | --- |
| 接手维护者、备份联系人、目标真机及可用构建配额（含自托管备用 runner）由谁提供 | 项目负责人与接手交付团队 | 第 1 步签收（阻塞第 4 步制包前关闭） |
| `macos-arm64`、`windows-x64`、`windows-arm64-employee-web`、`linux-x64` 签名闭包与原生证据何时可取，Windows 启动器修复进入哪个正式版本 | `Coremail 上游` | 第 3 步制品锁批准 |
| 所有随包二进制的许可、声明、源码取得方式（Coremail 组件线 + Desktop 宿主裁决）及企业终端安装策略 | `Heluo Forge 交付维护者`、`Coremail 上游`、`企业配置维护者` | 试装范围放入受控草稿前确认；正式分发前补齐书面结论 |
| Windows 具体系统版本（含是否纳入 Windows 10）、银河麒麟两架构试点设备及获准真实 IAM/邮箱测试账号 | `企业配置维护者` 与终端提供方 | 第 5 步企业实测 |
| `windows-arm64` Desktop、macOS Intel 或新增系统版本是否另立范围 | 项目负责人 | 宣布支持或进入制包前 |
