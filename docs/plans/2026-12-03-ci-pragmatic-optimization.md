# CI 有效覆盖与效率优化实施方案

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-PLAN-034 |
| 文档名称 | CI 有效覆盖与效率优化实施方案 |
| 版本 | V0.3.4 |
| 文档状态 | 草案，实施见 [PR #627](https://github.com/hrygo/heluo-forge/pull/627)，合入前验收证据见 §7.1 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 负责 | 项目负责人（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 确认人 | 项目负责人 |
| 确认日期 | 2026-12-03；2026-12-09 |
| 确认事项 | 按 V0.3.1 实施。日常 macOS 默认跳过，支持标签和手动触发。发版跑全量。洛神由独立任务处理。验收后更新 AGENTS.md。2026-12-09 确认 Windows ARM64 不受支持，删除其兼容检查入口 |
| 适用范围 | PR 验证、平台按需入口、辅助作业及同 `v*` tag 全量发版 |
| 最后更新 | 2026-12-09 |
| 门禁 | 每批独立验证。涉及必需状态、托管调度和发版制品的批次分别提供 GitHub 实测证据 |

> 2026-12-09 状态更新：Windows ARM64 自 2026-12-09 起不受支持（[Issue #826](https://github.com/hrygo/heluo-forge/issues/826)，[需求基线](../requirements/requirements-baseline.md) N12）。`.github/workflows/check-windows-arm64.yml` 与 `windows-arm64` 套件已删除。第 4 节的 Windows ARM64 一行与第 7.1 节批次 C 的“Windows ARM64 手动入口待默认分支注册”是当时的方案与验收记录，不再对应当前入口。

## 1. 交付目标

**Ubuntu x64 执行全量跨平台无关测试。每个额外平台只执行能够观察该平台真实差异的用例或制品验证。** PR 合并采用已经部署的五个必需检查。日常 macOS 兼容性默认本机验证，GitHub 提供只读手动运行和同仓 PR 的 `ci:macos` 标签触发。`v*` 发版须在同一 tag 提交上完成全量验证、员工包与四端构建，并通过草稿终检。

本方案交付 PR 路由、平台测试取舍、日常 macOS 默认跳过、全量发版和低价值辅助作业的实施步骤。洛神工作流、触发器、审批清理、模型策略及其覆盖适配测试由[洛神专项](2026-12-01-luoshen-pr-agent-optimization-plan.md)负责。签名与 Issue 关联的业务规则、目标终端支持范围、Dependabot 更新策略沿用现行契约。

编制依据为 2026-12-03 只读核验的远端 `main` `3ea637de`、经典分支保护、GitHub 作业与日志。本地工作区 `83a8befb` 与远端在本方案涉及的工作流上仅差 #625 的发版调整，发版以远端为准。工具链按 `.node-version` 与 `packageManager` 锁定 Node `24.21.0`、pnpm `11.28.5`。实施前复核最新 `main` 和目标文件的并行改动。

关联文档包括[工程约定](../engineering/development-conventions.md)、[贡献指南](../../CONTRIBUTING.md)和[打包实施计划](2026-11-19-desktop-bundle-packaging.md)。

| 证据 | 对实施的约束 |
|---|---|
| 53 次成功 PR 样本中 51 次由 Ubuntu 汇总最后完成。仓库工作流内四个必需状态就绪 P50 175 秒、P95 218 秒，另有独立验签 | 依赖安装中位数 6 秒，静态检查 8 秒。优先处理测试长尾和已证实的分流 |
| 5 次 Windows IAM 作业失败时 Ubuntu 汇总和两项 Linux 均通过。样本包含 Windows 打开文件报 `EPERM` | 保留真实 Windows 文件、锁和进程边界。统计按运行计，故障归因区分产品、夹具和 runner |
| #617 后 70 次 macOS 运行中至少 17 次追加尝试记录跳过，一例等待 705 秒 | 默认直接省掉 runner 申请、Ubuntu 监测和补偿重跑 |
| `v0.1.25` 的摘要跨 job 传递失败。#625 改用同源回执后，`v0.1.26` 四端和草稿终检通过、站点按受限草稿条件跳过 | 在 #625 上实施，保留同源回执。站点生成、目标机安装和企业 IAM 首启仍需各自证据 |

来源见 [Ubuntu 样本](https://github.com/hrygo/heluo-forge/actions/runs/46973096373)、[Windows 样本](https://github.com/hrygo/heluo-forge/actions/runs/46543468257)、[Mac 排队](https://github.com/hrygo/heluo-forge/actions/runs/46925293798/job/143618396109)、[#625](https://github.com/hrygo/heluo-forge/pull/625) 及 [v0.1.26](https://github.com/hrygo/heluo-forge/actions/runs/46974895767)。

## 2. 批次 A 的 macOS 默认跳过

修改 `.github/workflows/check-macos.yml`、`.github/workflows/check-macos-queue.yml`、`tests/ci-workflow-conditions.test.mjs`、`CONTRIBUTING.md` 和工程约定。该批可先独立合入。

- [x] 增加工作流回归，断言 `workflow_dispatch` 与同仓 PR 添加 `ci:macos` 各能启动一个 Apple Silicon job。普通 PR、`main` 推送、`merge_group`、无关标签和 fork PR 均不分配日常 Mac 兼容性 runner。PR 合并门禁与该可选作业独立。原实现应在触发或拓扑断言上失败。
- [x] `macOS compatibility checks` 采用 `workflow_dispatch` 和 `pull_request` 的 `labeled` 事件，保留 `contents: read`。在 job 级条件核对 `github.event.label.name == 'ci:macos'` 与同仓身份，在申请 runner 前排除其他标签。贴标运行绑定该事件的 PR 合并树，后续推送即使标签仍在也默认跳过。新提交需要复测时可重新贴标，或对所需 ref 手动发起。删除 Ubuntu 分类、队列记录作业和 `check-macos-queue.yml`，清理专用 `run_macos` 输出、守卫和测试。仓库检查继续使用现有路径冲突、文件模式、检出身份及异常差异判据。
- [x] 本批可复用现有用例。批次 C 接入同一本地和托管入口。两种触发的测试步骤均设置执行超时和 `continue-on-error: true`，摘要基于原始步骤 `outcome` 显示通过、告警或实际跳过。GitHub 自身的 runner 取消或调度故障留在独立运行历史。
- [ ] 本地执行 `node --test tests/ci-classify-changes.test.mjs tests/ci-workflow-conditions.test.mjs` 和 `pnpm check`。托管验收覆盖普通 PR、无关标签、`ci:macos`、贴标后推送新提交和手动运行，核对 runner 分配、已验证版本和独立告警。模拟 Mac 排队时确认五项合并必需状态仍可独立完成。发版依赖在批次 E 验收。

## 3. 批次 B 的 Ubuntu 必需检查提速

修改 `.github/workflows/check.yml`、`scripts/ci-classify-changes.mjs`、相应分类与工作流测试，按实际热点调整既有测试、同步贡献指南。保持以下五个远端名称。`verify` 目前的来源是任意来源，其余四项绑定 GitHub Actions。来源绑定可在证明当前 `verify` 来源后作为独立远端操作处理。 [当前分支保护](https://api.github.com/repos/hrygo/heluo-forge/branches/main/protection/required_status_checks)

| 必需状态 | 验收信号 |
|---|---|
| `verify (ubuntu-x64)` | 分类成功且所选验证实际通过 |
| `sensitive-attestation-verify` | 基线代码执行 PR Issue 关联及团队签名验证 |
| `SQLite and IAM (linux-x64, ubuntu-24.04)` | 需要时实际验证 Linux x64 运行及安装 |
| `SQLite and IAM (linux-arm64, ubuntu-24.04-arm)` | 需要时实际验证 Linux ARM64 运行及安装 |
| `SQLite and IAM (win32-x64, windows-2025)` | 需要时实际验证 Windows x64 兼容性 |

- [x] 给 `classifyChanges` 增加 `test_suite`（`docs` 或 `full`）。仅已验证的 PR 差异可进 `docs`，首版白名单是根 `README.md` 和 `docs/{design/verification,engineering,collaboration,operations,plans}/` 内的普通 Markdown 修改。新增、删除、改名、模式变化或名称折叠冲突仍走 `full`。包代码、脚本、配置与发布资产混改走 `full`。`docs/contracts/`、`docs/teamflow/`、`docs/design/plugins/`、`docs/design/services/` 及 `docs/design/README.md` 有测试读取，保留全量。正文仍按当前 Source of Truth 归类。白名单新增路径先核查直接与间接文档读取。纯叙述路径也必须经过原有差异、模式和路径安全判据。
- [x] 新增 `verify-docs`，按锁定 Node 执行 `node --run check:docs`、`node --run check:repo`、`node --run check:version`、`node scripts/check-skills.mjs`、`node --test tests/register-consistency.test.mjs`。`verify-shard-1` 与 `verify-shard-2` 在 `full` 路径执行全部 Node 测试和现有静态检查，洛神 Python 适配检查在适用的 `full` 路径仍恰好一次。`verify` 固定名称、常驻工作流，显式校验分类成功、输出合法且选中分支为 `success`，另一分支为 `skipped`。分类作业失败时汇总失败，平台对同仓变更按原有保守策略评估。汇总读取两个固定分片的具体结论，分片未取得 runner、取消或没有执行都不能使全量验收通过。 [矩阵聚合漏报样本](https://github.com/orgs/community/discussions/211624)检出前拒绝 fork，确保分类、验证和平台 fan-out 都遵守同仓条件。
- [x] 保留 `pull_request.edited` 的重定向目标分支能力，验签同时继续监听正文变动。同 SHA 的普通编辑仍按有效差异验证。必需工作流不使用顶层路径过滤，选中验证失败或缺失不可用条件跳过代替。`main`、`v*` tag、手动全量及 `merge_group` 用 `full`。现行验签缺 `merge_group` 路径，启用合并队列前先补同等可信验签并独立验收。 [GitHub 必需检查规则](https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/troubleshooting-required-status-checks)
- [x] 在同一版本按测试文件记录两片的耗时、队列和最终汇总。优先缩短 IAM 续期、未知结果恢复等 5–10 秒真实等待，用现有可控时钟或显式同步，保留少量真实跨进程边界用例。若耗时集中在单个测试文件，先拆热点文件或现有包装套件并验证全部测试仍恰好执行一次。默认保留两分片和 Node 自动发现机制。第三分片需有对照实测证明 P95 和 runner 分钟的收益。分类增加的串行开销计入对照。
- [x] 用回归覆盖纯正文、测试读取的 Markdown、混合变更、重定向 base、非法分类及通过/失败/跳过汇总。托管验收至少覆盖一个快路径、一个全量代码 PR 和一个选中分片失败的测试运行，并确认最新 SHA 的五项必需状态按预期显示。快路径漏测或汇总行为异常时，先将分类固定 `full`，保留必需状态名称。

## 4. 批次 C 的平台定向测试

改动范围为 `.github/workflows/check.yml`、`check-kylin.yml`、`check-macos.yml`、分类器和工作流测试。新增只读手动入口 `.github/workflows/check-windows-arm64.yml`，让 Windows ARM64 可独立运行。新增一个供本地和 CI 共用的 `scripts/run-ci-platform.mjs`，参数 `--suite <linux-x64|linux-arm64|windows-x64|windows-arm64|macos-arm64|openkylin-x64|openkylin-arm64>`。每套声明实际 OS/arch 与有名验收用例，记录执行、能力跳过及失败。名称过滤为零命中或必跑用例意外跳过时返回非零。可选能力仅允许事先列出的真实 8.3 短名、IPv6 等探测跳过，并展示具体原因。第一批选明确用例，其余全部留在 Ubuntu 全量。正反例从实际入口验证平台失败会沿必需状态上报。

| 验证位置 | 保留的独有证据与触发 |
|---|---|
| Ubuntu x64 | PR 单次全量离线测试、包体闭包、企业 `.tgz` 摘要验证与真实离线装包。保留锁定版 DSH 宿主探针的原有触发、版本核对和隔离执行 |
| Linux ARM64 | 原必需名称。断言 Node 和 `linux/arm64`，真实 `npm pack` 凭据包、离线安装、`installed-credential-smoke`，`sqlite-concurrent-init.test.mjs` 的双进程首次写入和中断恢复两个用例。其余 IAM/包体结构检查归 Ubuntu x64 |
| Windows x64 | 优先收敛凭据、IAM、补充扫描到一个 `windows-2025` runner，沿用原必需显示名，保留真实 `npm` 打包/离线安装。只保留下表定向用例，敏感扫描补充步骤按相关路径触发，维持其现有可选性质。用相同代码对照旧两条并行必需腿，若单 runner 使端到端 P95 退化，保留原并行拓扑并仅收敛各套件内容 |
| Windows ARM64 | 独立手动验证，Windows ARM 运行时更新及对应交付前使用。实际 ARM Node、凭据包离线安装、`bridge-real-provider` 的真 CLI 桥接和 `callback-port` 的真实占用用例 |
| openKylin x64、ARM64 | `check-kylin.yml` 仅手动，选对应已锁摘要的镜像。核对 `/etc/os-release`、Node 和架构，运行真实凭据包安装与 SQLite 冒烟。编译或容器成功只记用户态证据，银河麒麟/UOS 桌面安装到启动按目标机单独验收 |
| macOS Apple Silicon | 本机默认，批次 A 的独立工作流支持手动运行和 `ci:macos` 标签。验证默认 `Application Support`、POSIX mode、目录同步失败时的轮换、原子轮换、真 CLI 和 socket。桌面变更另用真实 `.app` 运行时探针和对应安装入口 |
| Ubuntu 26.04 | 移除仓库常驻的重复 suite。Ubuntu 基线升级时，在候选分支用新镜像执行对应基线套件对照 |

Windows x64 按可观察的实际行为选取以下用例。

| 测试入口 | 保留断言 |
|---|---|
| `default-store-directory.test.mjs`、`keyring.test.mjs`、`sqlite-concurrent-init.test.mjs`、`sqlite-read-contention.test.mjs` | 真实 `LOCALAPPDATA`、进程间轮换、SQLite 初始化和读锁恢复 |
| `cli-reader.test.mjs`、`bridge-real-provider.test.mjs` | Windows 绝对路径的 `file://` 导入、子进程打开共享凭据、冲突路径隐藏及实际 loopback 桥接 |
| `session-renewal-log.test.mjs`、`signout-sqlite-crash.test.mjs` | junction、硬链接、双进程日志滚动及真实进程中断后保持 pending |
| `callback-port.test.mjs` | TCP 真实绑定、释放、重绑、端口占用、IPv6 能力和挂起连接，同一 Windows runner 上执行一次 |
| `sensitive-scan-windows-paths.test.mjs`、`sensitive-scan-full-distribution.test.mjs`、`sensitive-scan.test.mjs`、`sensitive-scan-parent-tree.test.mjs` | Git for Windows 的路径、Unicode/空格、隐藏 `.git`、旧版 hook 安装和安装后的 commit/push/rebase。补充不依赖 8.3 短名的大小写变体回归 |

- [ ] 落平台选例前，在现有代码上记录实际用例名和计数，验证新入口保持所列行为。纯 YAML/文本的 `plugin-patch-layers.test.mjs`、纯路径变换、模拟错误和 Git tree/签名语义由 Ubuntu 全量承接。Linux x64 的静态闭包审计与实际安装冒烟只有在实测覆盖等价且能复用同一输出时才去掉重复构建。
- [x] 分类器沿用 Git 差异判据，保守地让共享运行时、`.node-version`、`.dsh-version`、锁文件、凭据/IAM、装包、CI 入口、未知变化执行相应原生检查。新增布尔输出 `run_windows_git` 调度 Windows 补充步骤，命中 `scripts/sensitive-scan/`、相关 Git hook 和测试、路径处理入口、扫描器共同依赖或差异未知时为 `true`。仅增加已查明无平台依赖的文件级白名单，首个候选为 `services/market-index/index-format.mjs` 和对应纯格式测试。分类不可证时使用所有适用原生检查。
- [ ] 以代码 PR 和匹配的真实主机运行核验平台名、Node、用例计数、安装来源和跳过理由。故意打破一个实际平台断言，核对必需项失败。在受控故障验收齐备后去掉旧作业。发生漏测时恢复该平台旧用例和调度，继续使用稳定状态名。

## 5. 批次 D 的辅助作业按需运行

- [ ] OCR 用现有 `pull_request` 的 `labeled` 动作和专用标签 `ocr:review` 明确触发。普通打开、推送和重新打开 PR 默认零 OCR 作业。保留同仓、最新 head、基线辅助脚本、报告脱敏及独立评论写权限。对无关标签、跨仓、草稿及 head 已推进覆盖跳过，确认一次显式标签动作可产出报告且按 PR 串行更新。修改 `.github/workflows/ocr-pr-review.yml`。如响应逻辑需要变更，修改 `.github/workflows/ocr-pr.mjs` 并复用实际测试入口。
- [ ] `pr-review-labels.yml` 改为默认分支 `workflow_dispatch`，使用 GitHub 原生 review 状态作为日常入口。先核对看板是否消费受管标签。有实际消费者时保持满足消费方的定时频率，其余按需。修改 `tests/pr-review-labels.test.mjs` 的触发断言并验证现有权限与幂等性。日志使用实际同步结果区分标签变化和无变化。
- [ ] 用普通 PR、显式 OCR 请求和手动标签同步的托管记录验收。Dependabot 每周按现有分组运行。需要恢复第二套自动评审或轮询时，各自单独回退。源证据供参照 [OCR 429 记录](https://github.com/hrygo/heluo-forge/actions/runs/46848816812)。

## 6. 批次 E 的全量发版门禁

发版基线固定在含 #625 的提交之后。推送 `v*` tag 时，同一提交进入全量仓库验证和完整制品构建。两条流水线可并行，全量检查与草稿终检均通过后才可交付。全量是完整测试集与全部目标制品。纯逻辑用例仍由 Ubuntu x64 执行一次，各目标平台执行对应的独有验证。

| 阶段 | 入口及产品结果 |
|---|---|
| 全量验证 | `repository checks` 由 `v*` tag 推送触发，锁定 tag 提交并走 `full`。执行静态检查、全部单元和集成测试、锁定 DSH 探针及应跑的 Linux/Windows 定向检查。手动重建时，以同一 tag 提交的有效全量记录为证，需重验时在同一 tag 手动运行 `repository checks` |
| 四端构建 | `release-bundle` 跑 `employee`、`plugin` 与 macOS arm64、Windows x64、Linux x64、Linux arm64 全部构建。桌面制品消费同一员工 ZIP 并核验摘要和草稿身份。发版用 `desktop-mac` 执行 Mac 定向冒烟并产出 DMG，其排队和结果属于发版运行 |
| 草稿终检 | `verify-draft` 要求员工包、插件及四端全部成功，回读资产、摘要和同源回执。包内状态符合站点准入时生成并验证站点包。受限时验证站点资产缺席 |

- [x] 在 `.github/workflows/check.yml` 的 `push` 增加 `tags: ['v*']`，保留只读权限与 `main` 推送验证。通过 `tests/ci-classify-changes.test.mjs` 和 `tests/ci-workflow-conditions.test.mjs` 验证 tag 强制 `full`、必需平台执行且 DSH 探针开启。发布验收记录核对两条工作流的同一 tag 提交。PR 合并提交或纯文档快路径的结果无法作为全量证据。
- [x] 沿用现有 `release-bundle.yml` 的 `verify-draft` 依赖和资产闭包。在批次 C 的平台入口可用后，将 `node scripts/run-ci-platform.mjs --suite macos-arm64` 接入 `desktop-mac` 的锁定工具链步骤，作为发版必跑验证。该步骤的失败如实阻止交付。普通 PR 的手动和 `ci:macos` 检查继续独立告警。 [#625 工作流](https://github.com/hrygo/heluo-forge/blob/3ea637de83a34a7ad59b74d92a5e8ee8e40cbc2a/.github/workflows/release-bundle.yml)
- [x] 在已有 `tests/verify-draft-release.test.mjs`、`tests/build-site-package.test.mjs` 和 `tests/stage-desktop-payload.test.mjs` 回归中核对 Mac 或任一制品缺失、回执不匹配、缺 Windows ZIP/blockmap、受限站点跳过和合规站点生成。任一制品待产、构建失败或核验失败时，发版保持待交付。保留 #625 的同源回执和受限草稿写入边界。 [草稿核验脚本](https://github.com/hrygo/heluo-forge/blob/3ea637de83a34a7ad59b74d92a5e8ee8e40cbc2a/scripts/verify-draft-release.mjs)
- [ ] 经授权用新 tag 核对全量检查、四端和草稿终检，并对允许站点和受限站点分别取证。按目标环境既有要求验证 DMG、Windows 和 Linux 安装到启动。更新[打包计划](2026-11-19-desktop-bundle-packaging.md)、[分发说明](../../deploy/clients/README.md)及工程约定的执行入口与证据。失败按既有重跑或同 tag 重建流程复核。同一 tag 的新旧员工包及回执不得混用，历史 tag 维持原指向。

当前远端 `release-bundle` 环境实测仅有 `v*` tag 策略。人工批准是文档中的要求，需以负责人确认及远端配置为准。 [远端环境规则](https://api.github.com/repos/hrygo/heluo-forge/environments/release-bundle)

## 7. 验收、上线与恢复

实施顺序为 **A → B → C → D**。E 可先验收现有四端发版链，合入 B/C 后接通 tag 全量触发和 Mac 发版套件。每批先以原版失败证实回归有效，再运行修改后的聚焦用例和 `pnpm check`。全部在仓库锁定工具链下执行。工作流解析用 `actionlint` 校验，涉及权限、跨包契约及发版的测试同时断言真实失败路径。交付前执行 `git diff --check`、`git status --short`，推送前按贡献指南验签。任务分支和隔离 CI 验收按 [AGENTS.md §2.3](../../AGENTS.md#23-决策授权与审批边界)执行。

| 交付验收 | 可观察结果 |
|---|---|
| 合并门禁 | 纯文档、平台相关、失败与重定向 PR 已对照。状态名称和来源与读回的远端保护一致，验签、Issue 校验及人工 CODEOWNERS 仍有效 |
| 平台效率 | 日常 Mac 兼容性 runner 仅在手动或添加 `ci:macos` 时分配，监测作业为零。平台作业列实际用例和唯一覆盖理由。合并 Windows 作业前后核对端到端耗时与故障拦截 |
| 反馈时效 | 按同类 PR 统计新旧中位数、P95、runner 分钟和重跑率。用相同的四个仓库状态将 P95 从 218 秒降至 180 秒以内作为阶段目标，另跟踪含验签的五项实际就绪耗时。至少收集 30 个匹配的成功运行，标记尚未凑齐的样本 |
| 发版 | 同一 tag 提交的全量验证、员工包、插件、四端构建和草稿终检均通过。缺任一制品或回执不符时保持待交付。站点 ZIP 和回执均通过草稿终检。受限草稿的站点资产仅供受限交付，下载站部署使用已核验为无内嵌密钥的制品 |
| 低价值作业 | 常规 PR 无 OCR runner，人工触发能发布报告。轮询取舍由看板实际消费决定。记录人工确认的独有发现，复盘第二套评审的使用量 |
| 触发用法 | [仓库 `AGENTS.md` §7](../../AGENTS.md#7-验证流与交付标准化闭环) 已写明可用的标签、手动入口和合并门禁关系。用法、命令与托管实测一致 |

标签与手动触发的操作入口见 [AGENTS.md §7.1](../../AGENTS.md#71-阶梯式验证流程)。该节记录触发条件、被验证版本、结果与合并门禁的关系，以及新提交的复测方式。详细参数见[贡献指南](../../CONTRIBUTING.md#71-github-actions)。

回退以相应批次的工作流与回归覆盖为单位。B/C 优先恢复 full 路由及目标平台旧覆盖，稳定状态名称在前后任一版本都可上报。Mac 需要恢复额外探针对照时仍通过手动或 `ci:macos` 显式触发。实际状态和测量结果写入各自工程约定、打包计划和验收记录。

### 7.1 分批验证记录

关联 [托管验收 Issue](https://github.com/hrygo/heluo-forge/issues/626)。本地使用 Node `24.21.0` 和 pnpm `11.28.5`。平台容器结论限于对应 Linux 用户态。

| 批次 | 本地实测 | 托管验收 |
|---|---|---|
| A | 原工作流触发回归失败。修改后，标签、手动、同仓与其他事件的作业条件通过；macOS ARM64 定向测试 9 项全过，真实凭据包离线安装与 SQLite 轮换、备份通过 | 普通打开 PR 未创建此工作流。无关标签零步骤跳过。贴标检出事件合并提交 `68d14230` 并通过 9 项。手动分支运行排队 304 秒后检出请求时的提交并通过 9 项。保留两个标签推送后续提交时，两条可选工作流均未重跑。[无关标签](https://github.com/hrygo/heluo-forge/actions/runs/46981534691) · [贴标](https://github.com/hrygo/heluo-forge/actions/runs/46981625511) · [手动](https://github.com/hrygo/heluo-forge/actions/runs/46981613745) |
| B | 原汇总对缺失分片缺少独立判定。新增失败、取消和缺失结论的回归通过；五项文档检查本机 1.26 秒。IAM 续期及读锁用例由 17.67 秒降至 6.62 秒；跨进程热点从单文件 47.79 秒拆为并行约 22–24 秒，20 个原用例均恰好执行一次。隔离仓库用真实 Git 合并快照运行工作流中的分类、分片和汇总命令。纯正文快路径 1.30 秒通过且未安装依赖。重定向的匹配快照走快路径，陈旧快照走全量。注入 1 个测试失败后，分片 1 返回失败、分片 2 通过，汇总如实失败 | 三轮代码 PR 的五个必需状态均通过，从仓库运行创建到最后一项分别耗时 209、207、171 秒。两个 Ubuntu 分片 180 秒及 98 秒，长分片的洛神既有测试约 104 秒，交专项处理。纯文档、目标分支改投和分片失败通过下表的托管隔离验收。P95 需至少 30 个匹配成功样本。[首轮仓库检查](https://github.com/hrygo/heluo-forge/actions/runs/46981472696) · [后续提交](https://github.com/hrygo/heluo-forge/actions/runs/46982338003) · [第三轮仓库检查](https://github.com/hrygo/heluo-forge/actions/runs/46985213746) · [验签](https://github.com/hrygo/heluo-forge/actions/runs/46981472917) |
| C | 选例漏选、强制跳过和断言失败均返回非零。Debian ARM64 2 项选例及离线凭据安装通过；本机 AMD64 模拟的 Debian 容器运行 Linux x64 定向选例、校验企业 tgz 与安装后凭据冒烟，合计 6.97 秒 | Linux x64 与 ARM64 原生检查通过。Windows x64 凭据、IAM 两腿通过，Git for Windows 附加用例 8 项通过，Windows 卷无独立 8.3 名时明确跳过 1 项。两次 openKylin 手动各只运行所选架构且通过。Windows ARM64 手动入口待默认分支注册。Windows 单 runner 待 P95 对照。隔离 ref `31aa8903` 手动运行仓库检查，Windows x64 原生 IAM 套件中唯一受控断言失败。凭据作业通过，沿用的必需 Windows 状态读到 `CREDENTIALS_RESULT=success` 和 `IAM_RESULT=failure` 后在运行开始 51 秒时报失败。[IAM 故障](https://github.com/hrygo/heluo-forge/actions/runs/46996601212/job/143877698490) · [必需 Windows 汇总](https://github.com/hrygo/heluo-forge/actions/runs/46996601212/job/143877997284)[x64 容器](https://github.com/hrygo/heluo-forge/actions/runs/46981525273) · [ARM64 容器](https://github.com/hrygo/heluo-forge/actions/runs/46981525304) |
| D | OCR、查看实时 PR、draft/fork/head 守卫与评论写入夹具、标签同步改动与无变更路径的 17 项回归通过 | 两个标签已注册。草稿贴标无 OCR 步骤。标签同步在非默认分支手动调度时零步骤跳过。OCR 真报告及默认分支同步待核实。当前令牌缺少 `read:project`，外部看板是否消费标签待负责人确认。[OCR 草稿](https://github.com/hrygo/heluo-forge/actions/runs/46981535184) · [非默认 ref](https://github.com/hrygo/heluo-forge/actions/runs/46981768010) |
| E | 51 项桌面暂存、草稿终检和站点回归通过，覆盖缺失制品、同源回执及受限站点。发版 Mac 必跑步骤删除、跳过和容错均被断言拒绝 | 已获授权的 `v0.1.27-ci.1` 两条运行均绑定 `cf7be81e`。全量汇总 168 秒通过。员工包、插件和四端制品均通过，Mac 冒烟先于 DMG 构建通过。从四端构建工作流创建到草稿终检完成耗时 673 秒，终检作业自身耗时 24 秒。使用同次运行的员工包来源回执独立复验 14 项资产及摘要，站点依受限草稿准入跳过。允许站点与目标机安装、首启另行取证。[全量检查](https://github.com/hrygo/heluo-forge/actions/runs/46983024809) · [四端与草稿终检](https://github.com/hrygo/heluo-forge/actions/runs/46983024688) |

**GitHub 托管隔离验收**。2026-12-03 在[隔离草稿 PR #630](https://github.com/hrygo/heluo-forge/pull/630)完成，PR 已关闭。仓库检查耗时从 GitHub 创建运行计至完成。签名与 Issue 校验由独立工作流报出。

| 场景 | 输入和判据 | GitHub 实测 |
|---|---|---|
| 纯文档快路径 | `f19a4b23` 对 `972cfb45`，只修改现有根 `README.md` | 路由 `docs`。分类、五项文档检查及 `verify (ubuntu-x64)` 通过，文档作业没有依赖安装步骤。两个分片和所有 Linux／Windows 平台作业均为 `skipped`，没有分配 runner。独立验签通过。仓库检查 46 秒，3 个 runner 作业合计运行 38 秒。[仓库检查](https://github.com/hrygo/heluo-forge/actions/runs/46993950348) · [验签](https://github.com/hrygo/heluo-forge/actions/runs/46993950406) |
| PR 改投基线 | head 保持 `f19a4b23`，仅把目标改为指向 `cf7be81e` 的 `codex/ci-validation-base`。新差异包含快路径白名单外的 `AGENTS.md` | `edited` 事件生成独立运行，路由变为 `full`。文档作业跳过，两个分片、三项平台必需检查、`verify (ubuntu-x64)` 与独立验签均通过。仓库检查 206 秒，9 个 runner 作业合计运行 386 秒。[仓库检查](https://github.com/hrygo/heluo-forge/actions/runs/46994117301) · [验签](https://github.com/hrygo/heluo-forge/actions/runs/46994117254) |
| 选中分片失败 | 目标基线保持 `cf7be81e`，隔离提交 `432a6976` 增加一个必定失败的断言 | 分片 1 只有该断言失败，分片 2 及三项平台检查通过。总门禁因 `shards=failure/success` 报失败。分类和独立验签仍通过。仓库检查 164 秒。故障提交仅在隔离分支。[仓库检查](https://github.com/hrygo/heluo-forge/actions/runs/46994755495) · [失败汇总](https://github.com/hrygo/heluo-forge/actions/runs/46994755495/job/143872419112) · [验签](https://github.com/hrygo/heluo-forge/actions/runs/46994752453) |

锁定工具链的 `pnpm check` 在原基线有 6,624 项通过、3 项跳过，整条命令耗时 76.39 秒。基于 `aa643cd4` 重验时有 6,629 项通过、3 项跳过，耗时 73.64 秒。该基线的 Python 适配检查 31 项中通过 29 项、跳过 2 项。修改的 7 条工作流已通过 `actionlint`。

| 仓库检查样本 | 成功 runner 作业数（每轮） | 作业运行分钟（逐轮） | 尝试次数（每轮） |
|---|---:|---|---:|
| 三次历史代码 PR | 10 | 8.50、9.95、9.83 | 1 |
| 同一验收 PR 的三个提交 | 9 | 7.57、7.63、7.28 | 1 |

运行分钟按有 runner 的成功作业从开始到完成累加，范围为仓库检查工作流。这组快照记录作业变化与实际占用，样本构成与数量仍不足以判断整体 P95 或重跑率。 [历史样本 1](https://github.com/hrygo/heluo-forge/actions/runs/46973096373) · [历史样本 2](https://github.com/hrygo/heluo-forge/actions/runs/46928658730) · [历史样本 3](https://github.com/hrygo/heluo-forge/actions/runs/46929460906)

| 待确认事项 | 决策方 | 截止门禁 |
|---|---|---|
| 发版环境人工保护要求与远端规则的差异 | 项目负责人 | 本次预发已单独批准。长期环境规则待处理 |
| 审查标签是否存在外部看板消费者 | 项目负责人或看板维护者 | D 批移除定时器前 |
