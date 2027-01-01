# 工程开发与发布约定

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-ENG-002 |
| 文档名称 | 工程开发与发布约定 |
| 版本 | V1.0.2 |
| 文档状态 | 生效 |
| 密级 | — |
| 编制 | DSH 平台组（代拟） |
| 负责 | 平台组（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-23 |
| 门禁 | 随首个可发布包复核，托管检查和发版按实施计划取证 |
| 确认人 | 项目负责人（当前用户） |
| 确认日期 | 2026-12-19 |
| 确认事项 | 发版须跑全量（2026-12-03 确认）；本文转为正式生效基线 |
| 适用范围 | 仓库工程开发、CI 检查与 `v*` tag 发版及同 tag 手动重建 |

> 编制依据：仓库结构、`package.json`、`pnpm-workspace.yaml`、检查脚本、测试与 GitHub Actions 工作流；工具链版本以 `.node-version` 和 `package.json` 为准。托管平台的实际执行结果以对应工作流记录为准。
>
> 关联文档：[工程仓库结构设计](<repository-structure-design.md>)、[逐模块设计索引](../design/README.md)、[文档总览](../README.md)、[项目协作规范](../../AGENTS.md)、[CI 实施计划](../plans/2026-12-03-ci-pragmatic-optimization.md)。

当前工具链与声明不一致时，验证报告须写明实际版本；历史本机实测不作为当前环境证明。

## 1. 结论

仓库采用 pnpm workspace 单仓多包。`packages/` 放安装进 DSH 的扩展，`services/` 放独立运行的服务，`deploy/` 放部署资产。根工程不发布，子包只在设计完成、接口核验与测试具备后才建立清单。

合入前必须通过 `pnpm check`：文档与仓库结构检查，加上 `node --test` 自动发现的全部测试。当前已覆盖检查器、市场插件、目录参考服务与本地集成链路；仓库检查以只读权限执行同一定义。其余模块的测试矩阵仍为规划，不由市场测试代替。

## 2. 工作区与依赖

- 根 `package.json` 固定 `private: true`、`packageManager` 与 `engines.node`；工作区成员由 `pnpm-workspace.yaml` 声明。
- 平台名称统一为“河洛 / Heluo Forge”，根工程名为 `heluo-forge`，包名为 `@heluo/forge-*`，包目录为 `packages/forge-*`；DSH 指上游运行时，`CORP-DSH-*` 保留为文档编号。
- 包之间使用 `workspace:` 协议引用，禁止跨包直接导入源码路径。所有可独立安装的 Forge 扩展必须直接声明非可选 `peerDependencies["@heluo/forge-enterprise-bundle"] = "workspace:*"`；发布时改写为精确底座版本，且同步写入补丁层的版本化服务门。禁止将底座标为 optional、列入普通/可选/捆绑依赖或嵌入归档。底座及其内件不反向依赖扩展；新增 Forge bundle 必须先纳入分类与验包规则。参见[插件装载规范 §3.1](dsh-plugin-conventions.md#31-p1-装载形态先定再谈结构)。
- 新增依赖须有真实消费者，并在变更说明中写清用途与许可证；不为“可能用到”预装框架、SDK 或构建缓存。
- 升级 Node 主版本、pnpm 主版本或引入构建编排工具，单独提案并记录理由，不夹带在功能变更中。
- 锁文件提交入库；安装使用 `--frozen-lockfile`，避免不同机器解析结果漂移。

## 3. 分支与提交

| 项 | 约定 |
|---|---|
| 主分支 | `main` 保持可检查、可评审；不直接堆积未验证改动 |
| 分支 | 短生命周期，按 `feat/`、`fix/`、`docs/`、`chore/` 命名，合并后删除 |
| 提交 | 一次提交只做一件事；类型使用 `feat:`、`fix:`、`docs:`、`refactor:`、`test:`、`chore:` |
| 说明 | 写“改了什么、为什么”，不写“按用户要求”；不把格式化与行为变更混在一起 |
| 迁移 | 文件移动使用 `git mv`，同一提交内更新全部引用 |
| 分支更新 | 本地 `git fetch` 与 `git rebase --force-rebase`；网页的 Update branch 与 Update with rebase 由服务端重写提交，本地钩子无法重签，会直接让验签检查失败 |

推送与发布是独立动作：提交不自动触发推送，推送不自动触发发布。

## 4. 设计先行

- 新模块先写详细设计并登记[设计索引](../design/README.md)，再创建 `package.json` 与源码。
- 设计须核验目标 DSH 版本的真实接口，并记录核验方式与日期；未核验的接口只能标注为待确认。
- 实现与设计不一致时，先改设计再改代码；契约字段变化先改 `docs/contracts/`。
- 设计未完成、测试未建立时，`packages/` 与 `services/` 中只保留职责 README，状态写“规划”。
- 涉及 SQLite 的存储选择、现有凭据接口、数据所有权、迁移及验证遵循 [SQLite 存储扩展与使用规范](sqlite-storage-conventions.md)；凭据后端不作为通用业务数据库。

### 4.1 结构约定：宿主按轴、客户端按段

- **宿主**：`service.mjs` 只做装配与出口。会话状态按轴落到 `src/service-*.mjs`，每个模块只有一份可写状态，跨模块读写一律经工厂参数（端口）注入。不允许横向 import 兄弟轴；唯一的聚合点是 `service.mjs`。判据不是行数，而是「谁能写这份状态」可被静态断言。落点表见[模块 README](../../packages/forge-core-iam/README.md#host-分轴模块)。
- **客户端**：单文件、单 factory，边界靠分区锚点（`// §<序号> <职责>`）而不是文件。段间单向依赖：纯函数与常量 ← IO 边界 ← 状态所有权 ← 视图与出口。守卫按符号归属判，不按行号区间，因此行号漂移不会让守卫失效。
- 两条约定都由包内守卫测试执行（`test/service-state-structure.test.mjs`、`test/client-structure.test.mjs`），`pnpm check` 的定义不变；结构调整不需要改检查器。
- 结构守卫失败时先判断是「代码越界」还是「守卫基线该降」：新增参数或新增状态读取一律视为越界，只有删除代码才允许下调基线。

## 5. 测试分层

| 层级 | 位置 | 负责验证 | 当前状态 |
|---|---|---|---|
| 工程工具测试 | `tests/` | 文档与仓库检查器本身的正反向行为 | 已建立 |
| 模块单元测试 | `packages/forge-plugin-market/test/`、`services/market-index/test/` | 历史市场包契约与索引校验 | 已建立；市场服务/生成器不再建设 |
| 契约测试 | 市场包 `test/` | 市场自有协议、错误码、配置与包形态 | 市场已有本地用例；IAM、网关、DevOps 等企业契约仍待联调 |
| 集成测试 | `packages/forge-plugin-market/test/integration.test.mjs`、`tests/integration/` | 历史归档安装链路与失败传播 | 已建立；临时目录与仿服务，不访问企业系统 |
| 宿主与终端验收 | DESIGN-007 历史记录；后续实机证据 | DSH 挂载、Windows 与银河麒麟业务路径 | 有测试 profile 挂载/面板记录，已恢复；双端企业路径未验，无 `tests/e2e/` 自动化入口 |

### 5.1 包体闭包检查

`scripts/lib/bundle-rules.mjs` 接入 `scripts/lib/repo-rules.mjs`，对 `packages/*` 做静态闭包核验：包名与目录一致、`engines.dsh` 具体、无 install 期构建脚本、不依赖 DSH 内核、`files`/`main`/`bin`/`exports` 目标存在、`@heluo/*` 依赖必须 `workspace:` 且可解析、不跨包导入源码路径、补丁层随包发行且 `insert:` 不指向不存在的包、不挂历史市场包、`locale` 双语文案随包发行。规则来源与用途见[企业组合设计 §5.3](../design/plugins/forge-enterprise.md#53-组合与包体闭包e01-37)；正反向夹具在 `tests/bundle-closure.test.mjs`。静态规则不替代真实 tarball 与安装语义验证。底座与扩展角色、非可选 peer、归档内精确版本、版本化服务与无底座副本由 [依赖规则](../../scripts/lib/forge-dependency-rules.mjs) 和[装配门规则](../../scripts/lib/forge-gate-rules.mjs)检查；原生 DSH 的选择、实际挂载、依赖撤销与重复来源验证用 [隔离 Host 回归](../../tests/forge-enterprise-host.test.mjs)，不能只核对 YAML。

企业制品的离线验包统一走 `scripts/verify-enterprise-bundle.mjs` 的 `verifyBundle()`：`verify:bundle`、私版制作预检与交付预检都调用这一个入口，不各自复制校验逻辑。归档读取层（`scripts/lib/bundle-archive.mjs`）对压缩输入、解压总量与单文件设三档预算，默认值按实测制品定：企业包 0.41 MB 压缩 / 1.46 MB 解压 / 264 KB 最大单文件，工程包 0.51 MB / 1.64 MB / 189 KB（2026-11-24 实测），预算取 32 MiB / 128 MiB / 64 MiB，保留约两个数量级余量以容纳原生扩展与镜像。超预算、内容损坏与摘要不符分别给出 `archive budget exceeded`、`archive unreadable`、`digest mismatch` 三类诊断；有随包清单的可信摘要时先比对摘要再解析结构，结构检查仍继续，用于指出具体漂移。团队敏感扫描对无法解析的工作簿只回固定类别「工作簿格式不受支持（范围：workbook）」，不把解析器内部信息带给提交者。

公开发布的 Git 源码归档包含文档和品牌素材。发布构建仅在读取本地生成的源码归档时使用 128 MiB 压缩输入预算，解压内容总量和单文件上限分别为 128 MiB 与 64 MiB。发布前按归档实际条目执行敏感扫描。

`scripts/check-bundle-tarballs.mjs` 对每个有清单的包跑 `npm pack --dry-run --json`，核对实际进包的文件与模式位（声明项、入口、`bin` 执行位、locale 成对、不得混入测试/lockfile）。归档检查使用 npm；CI 另安装固定 pnpm 与开发依赖，用于技能管理器构建及类型检查。`node --run check` 已包含该步，也可单跑 `pnpm check:tarballs`。

该步固定使用**与当前 Node 同目录的 npm**（`npmExecutable()`），不走 `PATH` 上的任意 npm：npm 11 输出数组、npm 12 输出按包名索引的对象，`--dry-run` 的文件选择也按 npm 版本变化，混用会让"tarball 内容"这一断言随机器漂移。解析失败时错误信息带 npm 路径、版本与 stdout 开头，不再只说"没有可解析的文件列表"。（2026-10-24 在 Linux aarch64 + Node 24.21.0 上复现并按此修复。）

- 没有真实用例时不建立会“零用例成功”的业务测试入口。
- 安全负向用例（拒绝、超时、结果未知、权限不足）与正向用例同等对待。
- 测试不得依赖真实生产凭据；使用占位身份与受控测试环境。

## 6. 检查与 CI

- PR 合并以分支保护配置的必需状态为准。`main` 或 `v*` tag 推送核对同一提交在 `repository checks` 中的必需作业。日常 macOS 检查独立报告兼容性结果。托管结果按实际运行和步骤结论取证。[GitHub 必需检查规则](https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/troubleshooting-required-status-checks)
- 本地先按固定工具链执行 `pnpm install --frozen-lockfile --ignore-scripts`。`pnpm check` 串行执行 `check:static` 与 `test:unit`。前者链接 workspace，校验技能管理器生成物与类型、文档、仓库结构、包体 tarball 闭包和 DSH 版本。后者使用 Node 自动发现工程、包与集成测试。
- 需要链接的原因：根工程未声明各成员运行时依赖，而包内测试按裸包名 import 同仓兄弟包（如 `@heluo/forge-core-policy`），没有链接即 `ERR_MODULE_NOT_FOUND`。该步只补解析路径，不替代 `pnpm install`：本地装过依赖时已有同指向链接，脚本计为 kept 且不重写；被占位时只报告、不覆盖。
- 需要缩小范围定位时使用[贡献指南的按模块命令](../../CONTRIBUTING.md#7-检查命令)；全量检查已覆盖的有效结果无需重复执行。真实仓库归档、DSH 宿主探针和企业实机操作均独立于离线测试分片。
- `check:docs` 校验正文元数据、编号唯一性、无正文保留记录、链接与锚点、表格列数、禁写修订记录与询问函问题序列；派生目录与检查共用正文扫描。
- `check:skills-manager` 先由插件自己的 `scripts/check-sdk.mjs` 校验其开发 SDK 精确版本与根 `.dsh-version` 一致，再在临时目录重建并逐文件比对生成物，最后执行 TypeScript 类型检查；不反向覆盖已提交生成物，也不扫描其他插件的 SDK。更新基线时同步清单与锁文件。fflate 仅在构建期内联，运行制品不携带开发依赖。
- 技能管理器默认回归只安装构建、组件及 Cordis/SkillRegistry 测试所需依赖。原生技能 provider、scope 和实际调用链使用 `pnpm --filter @heluo/forge-plugin-skills-manager test:compat <installed-dsh-dir>` 独立验证，不进入默认全量检查；指定宿主及相关 SDK 必须与 `.dsh-version` 一致，缺依赖或版本不符直接失败，不跳过、不回落开发依赖。发布、升级宿主基线及修改技能发现、候选优先级或启停逻辑时必须执行，结果与默认回归分别记账。
- `check:repo` 校验必需文件、根目录入口面（未登记的一级文件与目录，含未提交的未忽略文件）、工作区配置、模块状态声明、工作流权限与动作固定、凭据与本机绝对路径，以及包体闭包（清单/入口/workspace 依赖/补丁层/locale）。
- `check:tarballs` 校验真实 tarball 内容与模式位。Windows 源码可执行入口校验解释器声明，组合构建对清单声明的嵌套 bin 写入执行位后重新读取最终归档审计；POSIX 源码与最终归档的执行位校验保留。
- `check:version` 校验 DSH 版本单一真源：声明位置的非历史命中必须等于 `.dsh-version`（同一文件里出现第二处过期表述也会失败）、目标声明行不得写死目标版本、代码与脚本（全仓，排除 `docs/` 与依赖/产物目录）不得硬编码版本、`engines.dsh` 下限必须与基线同发布线且不得高于基线。清单仅在 `engines.dsh` 值及与基线精确一致的顶层 DSH 开发依赖值中允许版本字面量，按 JSON 字段和原文位置识别，不依赖缩进或换行；运行时、可选、peer 依赖及嵌套同名字段不获开发期豁免。生成的 `pnpm-lock.yaml` 由冻结安装核验。
- [`repository checks`](../../.github/workflows/check.yml) 使用 `contents: read` 与 `pull-requests: read`，触发事件包括 `main` 与 `v*` tag 推送、`pull_request` 的 `opened`、`synchronize`、`reopened`、`merge_group` 的 `checks_requested`、手动运行，并作为本地 reusable workflow 供受信任的 base 重验调用；标签增删不再触发 PR 工作流。非 PR 事件与手动 `workflow_dispatch` 执行全量 L2 验证，手动输入 `force_full_dsh=true` 会作为显式意图记录，但不改变非 PR 全量策略。分类作业在检出前拒绝 fork PR。同仓 PR 的平台作业在分类失败时按保守范围运行。PR 工作流定义来自合并提交，可信基线门禁由 `sensitive-attestation`、`pr-base-revalidation` 与 CODEOWNERS 评审提供。[触发与依赖固定策略](../../CONTRIBUTING.md#71-github-actions)
- `classify changes, enforce changelog policy, and route verification (ubuntu-x64)` 核对精确检出 SHA、合并提交的父提交和完整 Git 历史，再比较检出树与 PR base。普通 PR 显式检出事件 `GITHUB_SHA`，避免可变的 `pull/N/merge` ref 在 base 前进后使分类身份失配。目标分支改变时，受信任的 `pr-base-revalidation.yml` 先在精确 head 上创建全部 5 个 pending 必需上下文，再以只读 job token 调用本地 reusable `check.yml` 执行全量重验和 changelog 策略；重验校验 `pull_request_target` 运行 SHA、`refs/pull/N/merge` 父提交、PR API 元数据与同仓身份，任一不符即失败，下游作业只检出分类作业确认的 `checkout_ref`。受信任收尾 job 等待本次编辑后的 `sensitive-attestation-verify` 结果并再次核对 PR 元数据，按真实结果更新精确 head 上的 5 个上下文；调用、发布或元数据校验失败时保持或写入失败状态，不得静默放行。直接检出 PR head 时，base 顶点必须是 head 的祖先。非便携路径、名称折叠冲突、文件类型或模式异常，以及检出身份或差异无法确证时，采用保守的全量路径。空差异同样执行全量。
- Ubuntu 的 `docs` 路径仅适用于已有普通 Markdown 文件的修改。白名单是根 `README.md` 以及 `docs/design/verification/`、`docs/engineering/`、`docs/collaboration/`、`docs/operations/`、`docs/plans/` 下的 Markdown。新增、删除、改名及与清单外路径混改时执行 `full`。`docs` 运行文档、仓库、版本、技能和登记一致性检查。`full` 按 `--test-shard` 运行两片完整 Node 测试，分片 2 执行静态检查。`require selected documentation or test lane to pass (ubuntu-x64)` 要求分类成功、选中的路径成功且另一条路径跳过。
- 平台作业按独立的 `run_platforms` 判定。普通 Markdown、仓库批准的根文档、技能、部署、桌面隔离路径及列明的纯格式文件可在安全差异条件满足时跳过平台验证。共享运行时、工具链、凭据、IAM、装包、CI 入口和未识别变化采用保守判定。新增普通文件须通过大小写及 Unicode 归一化重名检查。文件级规则以[分类器](../../scripts/ci-classify-changes.mjs)为准。

| PR 必需状态 | 验收信号 |
|---|---|
| `require selected documentation or test lane to pass (ubuntu-x64)` | 分类成功且所选验证路径通过 |
| `sensitive-attestation-verify` | 可信基线执行 Issue 关联与团队签名校验 |
| `run Linux x64 platform, CLI launcher, enterprise bundle install, and DSH host checks (ubuntu-24.04)` | Linux x64 平台检查通过或由有效分类跳过 |
| `run Linux arm64 SQLite, credential, and CLI installation checks (ubuntu-24.04-arm)` | Linux ARM64 平台检查通过或由有效分类跳过 |
| `require Windows x64 SQLite, credential, and IAM test results (ubuntu-x64)` | Windows x64 的凭据与 IAM 两个作业均成功或由有效分类跳过 |

2026-12-03 的分支保护核验记录见 [CI 实施计划](../plans/2026-12-03-ci-pragmatic-optimization.md#3-批次-b-的-ubuntu-必需检查提速)。合并队列启用前须单独核验 `merge_group` 的可信验签能力。

- 平台作业通过 `node scripts/run-ci-platform.mjs --suite <name>` 核对锁定 Node、系统及架构，逐项报告通过、能力跳过和失败。名称缺失、重复匹配和未声明的跳过使测试失败。能力跳过须匹配已声明的探测原因，包括卷缺少独立的 8.3 别名或主机缺少 IPv6 loopback。离线凭据安装使用独立临时目录、npm tarball 与合成数据。[平台套件定义](../../scripts/run-ci-platform.mjs)
- Linux x64 执行平台用例、企业组合包摘要核验及真实离线安装。宿主基线、探针及其依赖变化，差异无法确证，或非 PR 全量入口均执行目标 DSH 的 SDK 探针。探针从 npm 安装 `.dsh-version` 指定的版本，核对 CLI 版本并在隔离目录运行。版本查询失败或版本不符使作业失败。Linux ARM64 执行 SQLite 双进程首次写入、中断初始化恢复及凭据包离线安装。[宿主探针](../../scripts/probe/README.md)
- Windows x64 的凭据和 IAM 套件在两个 Windows Server 2025 runner 上并行，单作业拓扑的采纳以同版本的端到端 P95 对照为门禁。IAM 作业按 `run_windows_git` 补充 Git for Windows 路径与钩子检查。扫描器、钩子、相关测试、共同依赖及差异未知时执行补充检查。补充步骤独立记录结果，必需状态取凭据和 IAM 的主验证结果。
- 日常 macOS 优先使用本机 `macos-arm64` 套件。[macOS compatibility checks](../../.github/workflows/check-macos.yml) 使用 `contents: read`，手动运行或在同仓 PR 添加 `ci:macos` 时进入 `macos-15`。贴标运行绑定该事件的 PR 合并提交，同一 PR 的后续提交可重新贴标或手动验证。测试步骤上限为 10 分钟并以独立摘要报告通过、告警或实际跳过。日常检查的排队和结论与合并门禁独立。发版的 `build-desktop-macos-arm64` 使用同一套件作为必跑验证。
- Windows 只在 x64 runner 上取证，Windows ARM64 不受支持（[需求基线](../requirements/requirements-baseline.md) N12），没有对应的兼容检查入口。[Kylin compatibility checks](../../.github/workflows/check-kylin.yml) 手动选择 `architecture`，支持 `x64` 和 `arm64`，默认 `x64`。按选择使用固定摘要容器镜像，核对 `/etc/os-release`、Node 与架构并验证凭据安装和 SQLite。openKylin 容器只提供对应用户态证据，目标桌面环境独立验收。
- `pull_request_target` 仅允许两个窄例外。`.github/workflows/sensitive-attestation.yml` 从 PR 基线加载受信任的 Issue 校验和验签脚本及单一团队公钥，checkout 基线、只 fetch PR 的 Git 对象并校验事件 head，不 checkout、不执行 PR 代码，不读取 secrets，权限为 `contents: read`、`issues: read`、`pull-requests: read`。正文编辑时重新读取并校验当前 PR，Issue 不存在、引用 PR 或 API 失败时拒绝。工作流始终验签，基线缺少或无效公钥时失败；新门禁合入目标基线后生效，并须实测正反例。该上下文名保持不变：`pull_request_target` 工作流由基线加载，改名要先合并再同步切换必需检查，不能一步完成。团队 v2 签名绑定实际扫描的 HEAD tree，远端要求唯一父提交 tree 与签名基线一致并拒绝 v1；基线 tree 改变的 rebase 和普通 amend 须重新扫描签名。旧 `sensitive:scan` / `sensitive:install` 是不同规则格式和路径的 legacy v1，不能满足 v2。Git 仓库内容正常推送，私钥、真实规则与扫描结果不上远端；签名不证明规则有效，也不能防止扫描竞态或恶意持钥人伪造签名。共享 Git common dir 安装、引导与限制见[敏感扫描说明](../../scripts/sensitive-scan/README.md)；工作流合入、远端实测及分支保护配置均须分别取证。`.github/workflows/pr-base-revalidation.yml` 只监听 `pull_request_target.edited`，标题/正文编辑时所有 job 跳过，不触碰必需上下文；`changes.base != null` 时以 `checks: write`、`contents: read`、`pull-requests: read` 在精确 head 写入 5 个 pending 必需上下文，并只调用本地 `./.github/workflows/check.yml`。该 reusable 调用所在 job 的权限降为 `contents: read`、`pull-requests: read`，不向 PR 代码传递 `checks: write`；路由自身不 checkout、不执行 PR 代码、不读取 secrets，也不调用任何外部 Action。收尾 job 以本次编辑后的 `sensitive-attestation-verify` 结果为准并复核 PR 元数据，任一失败、超时或状态变更均写入失败或保留 pending，不能在旧绿灯上放行。该路由的旧绿灯阻断语义必须在隔离 PR 上完成托管正反例验收，未证明前不得启用。
- `contents: write` 的窄例外是 `.github/workflows/release-bundle.yml`（统一构建，[CORP-DSH-PLAN-026](../plans/2026-11-19-desktop-bundle-packaging.md) §4.0）。检查器只在该工作流同时满足以下条件时放行：触发仅推 `v*` tag 与手动触发；顶层 `permissions` 仅 `contents: write` 一项，且不得声明作业级 `permissions`；每个 `actions/checkout` 写 `persist-credentials: false`，令牌只经环境变量 `GH_TOKEN` 提供给需要读草稿或上传资产的步骤。`secrets` 引用只允许环境变量映射形式，即 `env:` 之下整行为 `NAME: ${{ secrets.NAME }}`，除 runner 令牌 `GITHUB_TOKEN` 外只允许 `HELUO_RELEASE_CONFIG` 一个：它是 `release-bundle` 环境的 Secret，取值是一份分 `common` 与 `plugin` 两部分的 JSON 文档，承载全部发布配置键（键名与它在文档里的位置只在统一声明 `services/forge-desktop/enterprise-config.mjs` 里，见[CI 环境变量与私有配置规范](env-and-private-config-conventions.md)）。映射行须与 Secret 同名，全工作流恰好一次；映射它的步骤必须运行 `node scripts/env-contract.mjs stage`，不得运行统一构建；统一构建的步骤必须带 `--config-json`（读的是暂存写出的那份文件），且暂存与构建步骤均不得携带已退役的配置或输入选项（`--config`、`--config-from-env`、`--build-config`、`--license`、`--companions-npm-registry`）。展开进脚本、`run:` 块内形似映射的文本、`with:` 输入、任何别的 Secret、任何 `vars.` 读取，以及其他任何工作流出现 `contents: write`，均使 `check:repo` 失败。企业配置存为 `release-bundle` 环境的这一个 Environment Secret，不存仓库级 Secret，也不存 Variable：只有进入该环境的作业能读取。进入条件以仓库配置的部署分支限制和必需评审人为准，检查器不校验远端设置。
- `release-runner-recovery.yml` 由默认分支上的 `workflow_run` 监听 `release-bundle` 的完成事件，是唯一获准声明 `actions: write` 的工作流，权限恰为 `actions: write`、`checks: read`、`contents: read`。它只在默认分支、同仓且来源 `head_branch` 以 `v` 开头的 `push` 或 `workflow_dispatch` 的 `release-bundle` 运行失败时读取 GitHub 元数据，不检出也未执行 tag 源码。若该次尝试有且仅有一个 `cancelled` 作业的 `runner_id == 0`、`steps` 为空且带 GitHub 的 runner 未获取 annotation，并且其余失败仅是 `verify-draft-assets` 的 `Refuse an incomplete release workflow` 门禁，则先退避（第 1 次尝试 5 分钟、第 2 次尝试 15 分钟）再复核 run attempt 未变，调用单作业重跑 API，在原 run ID 上重跑该作业及其依赖作业。仅 `run_attempt` 为 1 或 2 时允许自动恢复，最多追加到第 3 次尝试；真实失败、人工取消、已分配 runner 的取消及并发未知情形都不自动重跑，交人工处理。
- OCR 仅由同仓非草稿 PR 显式添加 `ocr:review` 请求。实时 PR 状态与 head 在检出、报告上传及评论写入前复核。PR 展示标签同步仅接受默认分支手动运行，日志统计发生变更和无需变更的 PR。日常审查状态以 GitHub 原生结果为准。[操作入口](../../CONTRIBUTING.md#71-github-actions) · [OCR 配置](../../CONTRIBUTING.md#91-ocr-pr-自动评审)
- 本地测试记录覆盖用例选择、失败传播及可实测的本机行为。托管触发、runner 分配、分支保护、四端资产与草稿终检分别按实际 GitHub 记录取证。Windows 10、UOS、银河麒麟、目标 DSH/Electron、Windows NTFS ACL 和企业 IAM 分别按目标环境验收。当前版本的托管验收进度见 [CI 实施计划](../plans/2026-12-03-ci-pragmatic-optimization.md)。

## 7. 版本与发布

- 包版本按语义化版本管理；`0.x` 阶段允许接口调整，`1.0.0` 起不兼容变更必须升主版本。
- 版本更新与说明在准备发布时生成，不手工散改；具体工具在首个可发布包时确定并回写本文。
- 发布前置条件：设计已评审、接口已核验、测试通过、`engines.dsh` 明确；读取真实 npm tarball 核验 Host/Client/patch/资源与 exports/files 闭包，不以本地 link 代替实际包验收。自身和内部定制补 en/zh meta.title/description、授权图标及导出；第三方缺显示资源允许明确 fallback，不一刀切拒收。
- [ADR-11/13](<../architecture/plugin-registry-source-decision.md>)确定企业私有 npm 为唯一 npm 制品源：公网包由仓库同步，内部定制包从固定 Gitee group 源码构建后发布；企业私版也可经授权的内部文件交付。AIHUB 维护并托管 format-1 索引，只列发布前策展的精确稳定版；本项目只校验索引契约，不生成索引、不保存逐版本证据；内部 scope 不回落公网。
- [ADR-12](<../architecture/plugin-registry-source-decision.md>)限定首版自包含双端稳定包，不允许终端另解运行时 npm 依赖、自动补 peer 或现场编译；devDependencies/普通build脚本属于上游CI，不据键名误拒。源码workspace依赖如需进入首版，须在构建产物内闭合，不能带workspace/runtime引用发布。统一索引取双端交集，同一profile只用一个规范企业registry；展示资源仅获准内网或省略。
- 同名同版本不可变；上传/发布权限与包名准入分开，无逐版审批。原生索引只承载目录：索引可读即可安装，没有写前授权/租约/当前许可；不要把它描述成强门禁。更版按原生能力，没有通用 upgrade 时卸载后安装；不私改 profile、不承诺原子升级或自动回滚。实际通道与角色覆盖由 G1/G2 验证，不足只读且不算准入通过。
- 统一构建由 `release-bundle` 工作流执行，入口是 `scripts/changelog.mjs` 的严格提取、`scripts/build-employee-package.mjs` 与 `scripts/upload-draft-release.mjs`：一个 `v*` tag 对应一套员工包，从 tag 的干净检出构建企业插件包、按配置清单注入配置、组装员工包，并作为该 tag 草稿 Release 的资产交付。Draft Release 正文只允许等于 tag 提交中 `CHANGELOG.md` 对应版本的正文；规范化摘要由预检生成，上传器写前校验并在回读时复核，终检再从同一 tag 独立提取。正文不拼接 `## 更新说明`、构建溯源、资产表或 Compare 链接，构建信息写入独立的 `heluo-forge-release-manifest.json`。工作流只创建或更新草稿，所有写请求显式保持 `draft:true`，终检要求 `published_at:null`；不存在正式发布步骤，已发布 Release 一律拒绝写入。草稿可见范围由仓库权限决定，仅仓库 `write` 成员可见。版本统一为 lockstep：随发布交付的每个包（企业底座、研发扩展及包内全部依赖成员）都取 tag 版本，只有私版制品追加 `-corp.N`（`--corp` 指定，默认 1）。同名同版本只对应一份字节是**发布约束**：只要重建会改变字节（改了注入配置、升级了基线、重跑了构建），就必须提高 N，哪怕对应 Release 还是草稿；tag 版本按 SemVer 2.0.0 严格校验，`-corp.N` 只能由构建号产生。构建号只升不降：构建前由 `scripts/check-private-build-number.mjs` 读取该 tag 草稿上已有的 `-corp.N`，请求值更低时以 `BUILD_NUMBER_BEHIND` 拒绝。交付制品仅挂草稿 Release。同一 tag 重跑覆盖同名资产。员工包作业经草稿回读确认上传后，使用同运行 Actions artifact 向插件和桌面作业交接一份 7 天保留期的校验回执，内容限于构建时的 ZIP SHA-256、草稿 Release ID 与员工 ZIP 资产 ID。员工包清单记录源提交、插件包摘要与配置键名，不记录配置值；选择内嵌客户端密钥时，以独立的 `0600` 明文文件随员工包交付。构建不做 Discovery 预检，回执记为未核验。员工包上传链路已由首次推 tag 远端实测（`v0.1.0`）验证环境进入、Environment Secrets 读取与草稿创建及可见性；资产上传因流式请求体不携带 Content-Length 被上传端点拒绝，已改为缓冲请求体并以回归用例锁定，端到端资产交付已由 `v0.1.1` 重跑核验。
- `v*` tag 推送在同一提交分别运行 `repository checks` 全量验证和 `release-bundle` 完整制品构建。标签可达性由 `scripts/check-release-tag-ancestry.mjs` 强制校验：正式及非 alpha 标签须可达自受保护的 `main` 分支；`vX.Y.Z-alpha*` 测试标签允许可达自 `main` 或受保护的 `alpha` 分支（`alpha` 分支作为并行 alpha 发版路线，不要求所有 alpha 测试版均基于 `alpha` 分支发布），使用 `alpha` 分支时强制要求 `main` 必须是 `alpha` 的祖先。`alpha` 分支采用 Repository Ruleset `alpha-release-branch` 分级保护（保留 5 项必需检查、禁强推、禁删、PR 线程解决；允许 0 approve 与 `merge`/`squash`/`rebase`，仅 Repository Admin 具 bypass 用于 `main -> alpha` 的 `merge --no-ff` 单向同步，严禁 rebase 强推或将 `alpha` 整支反向合并回 `main`；操作见[alpha-release-branch](../../.agents/skills/alpha-release-branch/SKILL.md)）。两条运行均通过后进入交付验收。同 tag 手动重建采用该提交的有效全量记录。需要重验时，在同一 tag 手动运行 `repository checks`。验收分别记录全量检查、草稿终检及目标机安装首启。
- **正式标签默认启用红线**：推送正式 `vX.Y.Z` 标签前，须核验所有内置默认启用功能均满足[平台化拓展指导纲领 §3 第 3 条](../architecture/platform-extensibility-charter.md#3-核心边界原则存量平稳增量严控与插件市场优先)的**开箱即用与 UI 零困扰**红线；不达标者严禁在正式标签默认启用或正式发布。
- 桌面作业在安装构建依赖、下载锁定运行时之前核验同一员工 ZIP。Linux 作业从 DEB 暂存载荷排除 IAM 客户端密钥及其绑定文件，核对成品目录后写回执。macOS arm64 的 `build-desktop-macos-arm64` 必跑 `macos-arm64` 定向冒烟。`verify-draft-assets` 要求员工包、四端桌面及站点作业均成功，按同运行回执及员工包清单核对草稿、tag、提交、资产与摘要。含内嵌客户端密钥时，站点包和同批资产按受限草稿交付规则处理。终检失败时停止交付。草稿说明或标题修改后按固定 ID 回读核对。重跑尽量复用原员工包字节与锁定工具链。取件、验收与恢复步骤见[统一构建验收与恢复](../../.agents/skills/heluo-forge-release-bundle/SKILL.md#统一构建验收与恢复)。
- 草稿 Release 的保留策略是「保留最近 5 个、其余清理」，由 `scripts/prune-draft-releases.mjs` 执行：默认 dry-run 只列出待删草稿，加 `--apply` 才删除；已发布的 Release 永不在候选内，每次删除前先复核保留名单、再复核待删项自身的 `draft` 与 `published_at`。删除只作用于草稿及其资产，tag 保留。GitHub 的 `DELETE /releases/{id}` 没有条件删除，最后一次读取与请求之间的瞬时发布会连同资产一起被删，这个窗口无法由客户端消除，是以人工执行与默认 dry-run 兜底的已知风险。清理分两步：预览打印计划指纹（仓库、保留数量、每个待删项的 ID、资产签名与说明文本摘要），执行必须带 `--apply --expect-plan <指纹>`，指纹与当前计划不一致时以 `PLAN_CHANGED` 拒绝，不发送任何删除——预览之后新建的草稿会把保留边界往后推，按新计划删除就等于删掉了操作者没确认过的草稿。携带 `-corp.N`（N > 1）的草稿默认保留：它是该 tag 已交付构建号的唯一记录，`check-private-build-number.mjs` 依赖它拒绝降号，删掉就等于抹掉下限；确需删除时用 `--prune-numbered` 显式指定。复核还要求草稿仍绑定原 tag：同一 ID 换绑到别的 tag 时视为计划失效，不删除。带 `Retry-After`、配额耗尽或明确限流措辞的 403 视为限流而非拒绝：记结果未知并停止，不在冷却期继续发写请求。回执只带 ID、tag 与资产名，不带发布说明原文。删除请求发出但响应丢失，或服务端/网关返回 5xx 时，回执记为「结果未知」并停止后续删除，不写成「未删除」；删除之后重新列举一次，仍有超出保留上限的草稿时提示重新预览，不按陈旧清单扩大删除。预览不发写请求，但草稿只对有推送权限的身份可见，空结果不能当成保留策略已满足。2026-11-30 的首次清理把 13 个草稿、8.05 GiB 收敛到 5 个、4.32 GiB。
- 路线 B（员工包 zip 加启动器的自装方式）及其两段式制作流程已退役（[#826](https://github.com/hrygo/heluo-forge/issues/826)）：三平台启动器、`make-private-bundle.mjs`、`release-delivery.mjs` 的独立命令行和公版里的制作工具链压缩包均已删除。统一构建继续复用 `build-public-release.mjs` 的公版构建（插件包构建与中性校验）和资产包构建 `scripts/lib/delivery.mjs`（即原 `release-delivery.mjs` 的 `buildDelivery`，已无独立命令行）；员工包的 `INSTALL.md` 面向管理员，员工只安装桌面应用。制包只有这一条路径（[#901](https://github.com/hrygo/heluo-forge/issues/901)）：统一构建、`validate` 与 `stage` 只以 `--config-json` 读发布配置文档，本机专用的配置入口（`--config`、`--config-from-env`、`--build-config`）均已删除。
- 根工程永不发布；未通过门禁的包不得出现在市场目录。

### 7.1 DSH 版本的单一真源

- 当前目标 DSH 版本只写在仓库根 `.dsh-version`；文档、脚本与测试一律不写死版本号。
  包清单的 `engines.dsh` 是宿主安装时直接读取的兼容下限，必须是字面量，属唯一例外；
  市场插件 `packages/forge-plugin-market/package.json` 的下限取“不高于锁定基线的同线版本”：基线补丁号大于 0 时按基础版本表达，
  基线本身是 `x.y.0` 预发布时直接写基线，避免基础版本宿主被自判不兼容。
- 工具：`node scripts/dsh-version.mjs report | check | apply <version>`。
  `apply` 默认演练，只改声明的"基线位置"（`锁版本`、`一期兼容目标`），
  **带日期或标注为编制依据/实测/探针的历史记录不会被改写**；`--write` 落盘，
  `--engines` 才一并提升包清单下限（跳过登记过的例外）。
- `check` 已并入 `node --run check`：正文基线位置与 `.dsh-version` 不一致、或
  代码/脚本里出现硬编码版本（测试夹具与清单除外）都会失败。
- 改版本后按文档总览 §6 升受影响的受控文档版本与登记行，并复核 `report` 里"未分类"的记录：
  它们既没被声明为基线位置、也不在带日期的证据块里，可能是漏标的"当前基线"表述，也可能是该补日期的证据；
  确认后补进声明位置或补证据日期，不要为了让报告好看而扩大声明范围。
- 下限口径：`engines.dsh` 声明安装下限。各产品包以目标基线为下限，目标版本上的模块兼容性、安装和目标平台验收仍以各模块验证记录为准；市场插件的下限取不高于锁定基线的同线版本（基线补丁号大于 0 时写基础版本，基线为 `x.y.0` 预发布时写基线本身），由 `apply --engines` 按同一公式提升，`check` 对市场包精确核对这一值，不再是 `ENGINE_FLOOR_EXCEPTIONS` 例外。
- 代码扫描面是全仓（跳过 `node_modules`/`.git`/`dist`/`build`/`coverage` 等，排除 `docs/`），覆盖
  `.mjs/.cjs/.js/.ts/.json/.yml/.yaml/.sh`；带 `v` 前缀与清单里的版本都会被解析。清单只放行 `engines.dsh`
  里实际写的那个版本，`dependencies` 里钉死的 DSH 版本仍算硬编码。测试夹具若确需写死版本（模拟旧宿主或
  第三方包形状），登记在 `TEST_FIXTURE_EXCEPTIONS` 并在 `report`/`check` 里逐条列出，不做静默放行。
- 能力边界：该检查拦的是**字面量**。把版本拆成字符串拼接（`'0.2.' + '1-rc.3'`）、用全角字符书写、
  或从别处算出再写回，正则都看不出来；这类只能靠评审。反例自证见本文件 §7.1 的注入用例与 `tests/dsh-version.test.mjs`。
- 分类口径：`基线位置`＝声明式命中；`历史记录`＝版本的**紧邻处**有"曾/当时/此前/历史"一类措辞（整行提到
  "历史节奏"或"已实测"不改变这句就是当前声明），或所在小节/加粗小标题带日期或实测/核验/探针/编制依据等判据；
  `example`＝格式示例（如 `engines` 语法），版本有意固定；登记行（`| CORP-DSH-…`）按其结构排除，因为末列是文档版本；
  DSH 名称与版本的距离超过 24 字符且本行与本块都不涉及 DSH 时，不视为 DSH 版本。

## 8. 安全

- 不提交令牌、密钥、证书、真实用户数据或内网地址；示例使用 `corp.example` 等占位。
- 凭据经受控存储获取，不进入日志、命令参数、提示词或模型上下文。
- 发现疑似泄露时停止提交、轮换凭据并按内部安全渠道处理，不把秘密写入工单或聊天记录。
- 外部动作与依赖升级须审查来源与固定版本；不因便利放宽权限或关闭检查。

## 9. 待确认

| 问题 | 需要谁回答 | 影响 |
|---|---|---|
| 版本与变更日志工具、发布审批人 | 平台与发布责任方 | 首个可发布包的发布流程 |
| 私有 registry 的认证方式与保留策略 | IT、安全 | 发布与回滚手册 |
| 分支保护、必需评审与 CODEOWNERS 是否启用 | 项目负责人 | 合入约束强度 |
