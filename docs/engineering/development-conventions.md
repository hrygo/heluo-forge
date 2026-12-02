# 工程开发与发布约定

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-ENG-002 |
| 文档名称 | 工程开发与发布约定 |
| 版本 | V0.16.0 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | DSH 平台组（代拟） |
| 负责 | 平台组（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-03 |
| 门禁 | 随首个可发布包复核 |
| 确认人 | 项目负责人 |
| 确认日期 | 2026-12-02 |
| 确认事项 | CI 结论以必需检查为准，macOS runner 排队超时按跳过处理 |
| 适用范围 | 本仓库 CI 判定与 macOS 兼容性检查 |

> 编制依据：仓库结构、`package.json`、`pnpm-workspace.yaml`、检查脚本、测试与 GitHub Actions 工作流；工具链版本以 `.node-version` 和 `package.json` 为准。托管平台的实际执行结果以对应工作流记录为准。
>
> 关联文档：[工程仓库结构设计](<repository-structure-design.md>)、[逐模块设计索引](../design/README.md)、[文档总览](../README.md)、[项目协作规范](../../AGENTS.md)。

当前工具链与声明不一致时，验证报告须写明实际版本；历史本机实测不作为当前环境证明。

## 1. 结论

仓库采用 pnpm workspace 单仓多包。`packages/` 放安装进 DSH 的扩展，`services/` 放独立运行的服务，`deploy/` 放部署资产。根工程不发布，子包只在设计完成、接口核验与测试具备后才建立清单。

合入前必须通过 `pnpm check`：文档与仓库结构检查，加上 `node --test` 自动发现的全部测试。当前已覆盖检查器、市场插件、目录参考服务与本地集成链路；仓库检查以只读权限执行同一定义。其余模块的测试矩阵仍为规划，不由市场测试代替。

## 2. 工作区与依赖

- 根 `package.json` 固定 `private: true`、`packageManager` 与 `engines.node`；工作区成员由 `pnpm-workspace.yaml` 声明。
- 平台名称统一为“河洛 / Heluo Forge”，根工程名为 `heluo-forge`，包名为 `@heluo/forge-*`，包目录为 `packages/forge-*`；DSH 指上游运行时，`CORP-DSH-*` 保留为文档编号。
- 包之间使用 `workspace:` 协议引用，禁止跨包直接导入源码路径。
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

- **宿主**：`service.mjs` 只做装配与出口。会话状态按轴落到 `src/service-*.mjs`，每个模块只有一份可写状态，跨模块读写一律经工厂参数（端口）注入。不允许横向 import 兄弟轴；唯一的聚合点是 `service.mjs`。判据不是行数，而是「谁能写这份状态」可被静态断言。落点表见[模块 README](../../packages/forge-iam/README.md#host-分轴模块)。
- **客户端**：单文件、单 factory，边界靠分区锚点（`// §<序号> <职责>`）而不是文件。段间单向依赖：纯函数与常量 ← IO 边界 ← 状态所有权 ← 视图与出口。守卫按符号归属判，不按行号区间，因此行号漂移不会让守卫失效。
- 两条约定都由包内守卫测试执行（`test/service-state-structure.test.mjs`、`test/client-structure.test.mjs`），`pnpm check` 的定义不变；结构调整不需要改检查器。
- 结构守卫失败时先判断是「代码越界」还是「守卫基线该降」：新增参数或新增状态读取一律视为越界，只有删除代码才允许下调基线。

## 5. 测试分层

| 层级 | 位置 | 负责验证 | 当前状态 |
|---|---|---|---|
| 工程工具测试 | `tests/` | 文档与仓库检查器本身的正反向行为 | 已建立 |
| 模块单元测试 | `packages/forge-market/test/`、`services/market-index/test/` | 历史市场包契约与索引校验 | 已建立；市场服务/生成器不再建设 |
| 契约测试 | 市场包 `test/` | 市场自有协议、错误码、配置与包形态 | 市场已有本地用例；IAM、网关、DevOps 等企业契约仍待联调 |
| 集成测试 | `packages/forge-market/test/integration.test.mjs`、`tests/integration/` | 历史归档安装链路与失败传播 | 已建立；临时目录与仿服务，不访问企业系统 |
| 宿主与终端验收 | DESIGN-007 历史记录；后续实机证据 | DSH 挂载、Windows 与银河麒麟业务路径 | 有测试 profile 挂载/面板记录，已恢复；双端企业路径未验，无 `tests/e2e/` 自动化入口 |

### 5.1 包体闭包检查

`scripts/lib/bundle-rules.mjs` 接入 `scripts/lib/repo-rules.mjs`，对 `packages/*` 做静态闭包核验：包名与目录一致、`engines.dsh` 具体、无 install 期构建脚本、不依赖 DSH 内核、`files`/`main`/`bin`/`exports` 目标存在、`@heluo/*` 依赖必须 `workspace:` 且可解析、不跨包导入源码路径、补丁层随包发行且 `insert:` 不指向不存在的包、不挂历史市场包、`locale` 双语文案随包发行。规则来源与用途见[企业组合设计 §5.3](../design/plugins/forge-enterprise.md#53-组合与包体闭包e01-37)；正反向夹具在 `tests/bundle-closure.test.mjs`。静态规则不替代真实 tarball 与安装语义验证。

企业制品的离线验包统一走 `scripts/verify-enterprise-bundle.mjs` 的 `verifyBundle()`：`verify:bundle`、私版制作预检与交付预检都调用这一个入口，不各自复制校验逻辑。归档读取层（`scripts/lib/bundle-archive.mjs`）对压缩输入、解压总量与单文件设三档预算，默认值按实测制品定：企业包 0.41 MB 压缩 / 1.46 MB 解压 / 264 KB 最大单文件，工程包 0.51 MB / 1.64 MB / 189 KB（2026-11-24 实测），预算取 32 MiB / 128 MiB / 64 MiB，保留约两个数量级余量以容纳原生扩展与镜像。超预算、内容损坏与摘要不符分别给出 `archive budget exceeded`、`archive unreadable`、`digest mismatch` 三类诊断；有随包清单的可信摘要时先比对摘要再解析结构，结构检查仍继续，用于指出具体漂移。团队敏感扫描对无法解析的工作簿只回固定类别「工作簿格式不受支持（范围：workbook）」，不把解析器内部信息带给提交者。

公开发布的 Git 源码归档包含文档和品牌素材。发布构建仅在读取本地生成的源码归档时使用 128 MiB 压缩输入预算，解压内容总量和单文件上限分别为 128 MiB 与 64 MiB。发布前按归档实际条目执行敏感扫描。

`scripts/check-bundle-tarballs.mjs` 对每个有清单的包跑 `npm pack --dry-run --json`，核对实际进包的文件与模式位（声明项、入口、`bin` 执行位、locale 成对、不得混入测试/lockfile）。归档检查使用 npm；CI 另安装固定 pnpm 与开发依赖，用于技能管理器构建及类型检查。`node --run check` 已包含该步，也可单跑 `pnpm check:tarballs`。

该步固定使用**与当前 Node 同目录的 npm**（`npmExecutable()`），不走 `PATH` 上的任意 npm：npm 11 输出数组、npm 12 输出按包名索引的对象，`--dry-run` 的文件选择也按 npm 版本变化，混用会让"tarball 内容"这一断言随机器漂移。解析失败时错误信息带 npm 路径、版本与 stdout 开头，不再只说"没有可解析的文件列表"。（2026-10-24 在 Linux aarch64 + Node 24.21.0 上复现并按此修复。）

- 没有真实用例时不建立会“零用例成功”的业务测试入口。
- 安全负向用例（拒绝、超时、结果未知、权限不足）与正向用例同等对待。
- 测试不得依赖真实生产凭据；使用占位身份与受控测试环境。

## 6. 检查与 CI

- CI 结论以分支保护配置的必需检查为准。`main` 推送核对同一提交在 `repository checks` 中对应的必需作业。可选 macOS 作业的 `cancelled` 表示兼容性验证未完成。GitHub 提交总览包含可选检查，可能因该取消显示 `FAILURE`。[GitHub 必需检查规则](https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/troubleshooting-required-status-checks) · [主 CI 运行](https://github.com/hrygo/heluo-forge/actions/runs/46857488824) · [同一提交的 macOS 取消记录](https://github.com/hrygo/heluo-forge/actions/runs/46857488783)
- 本地先按固定工具链执行 `pnpm install --frozen-lockfile --ignore-scripts`。`pnpm check` 串行执行 `check:static` 与 `test:unit`。前者链接 workspace，校验技能管理器生成物与类型、文档、仓库结构、包体 tarball 闭包和 DSH 版本。后者使用 Node 自动发现工程、包与集成测试。
- 需要链接的原因：根工程未声明各成员运行时依赖，而包内测试按裸包名 import 同仓兄弟包（如 `@heluo/forge-policy`），没有链接即 `ERR_MODULE_NOT_FOUND`。该步只补解析路径，不替代 `pnpm install`：本地装过依赖时已有同指向链接，脚本计为 kept 且不重写；被占位时只报告、不覆盖。
- 需要缩小范围定位时使用[贡献指南的按模块命令](../../CONTRIBUTING.md#7-检查命令)；全量检查已覆盖的有效结果无需重复执行。真实仓库归档、DSH 宿主探针和企业实机操作均独立于离线测试分片。
- `check:docs` 校验正文元数据、编号唯一性、无正文保留记录、链接与锚点、表格列数、禁写修订记录与询问函问题序列；派生目录与检查共用正文扫描。
- `check:skills-manager` 先由插件自己的 `scripts/check-sdk.mjs` 校验其开发 SDK 精确版本与根 `.dsh-version` 一致，再在临时目录重建并逐文件比对生成物，最后执行 TypeScript 类型检查；不反向覆盖已提交生成物，也不扫描其他插件的 SDK。更新基线时同步清单与锁文件。fflate 仅在构建期内联，运行制品不携带开发依赖。
- 技能管理器默认回归只安装构建、组件及 Cordis/SkillRegistry 测试所需依赖。原生技能 provider、scope 和实际调用链使用 `pnpm --filter @heluo/forge-skills-manager test:compat <installed-dsh-dir>` 独立验证，不进入默认全量检查；指定宿主及相关 SDK 必须与 `.dsh-version` 一致，缺依赖或版本不符直接失败，不跳过、不回落开发依赖。发布、升级宿主基线及修改技能发现、候选优先级或启停逻辑时必须执行，结果与默认回归分别记账。
- `check:repo` 校验必需文件、根目录入口面（未登记的一级文件与目录，含未提交的未忽略文件）、工作区配置、模块状态声明、工作流权限与动作固定、凭据与本机绝对路径，以及包体闭包（清单/入口/workspace 依赖/补丁层/locale）。
- `check:tarballs` 校验真实 tarball 内容与模式位。Windows 源码可执行入口校验解释器声明，组合构建对清单声明的嵌套 bin 写入执行位后重新读取最终归档审计；POSIX 源码与最终归档的执行位校验保留。
- `check:version` 校验 DSH 版本单一真源：声明位置的非历史命中必须等于 `.dsh-version`（同一文件里出现第二处过期表述也会失败）、目标声明行不得写死目标版本、代码与脚本（全仓，排除 `docs/` 与依赖/产物目录）不得硬编码版本、`engines.dsh` 下限必须与基线同发布线且不得高于基线。清单仅在 `engines.dsh` 值及与基线精确一致的顶层 DSH 开发依赖值中允许版本字面量，按 JSON 字段和原文位置识别，不依赖缩进或换行；运行时、可选、peer 依赖及嵌套同名字段不获开发期豁免。生成的 `pnpm-lock.yaml` 由冻结安装核验。
- `repository checks` 使用 `contents: read`。两个 Ubuntu 作业与变更分类并行启动，分片 2 执行 `check:static`，两个分片按 `--test-shard` 运行完整 Node 测试集。`verify (ubuntu-x64)` 汇总分类和两个分片结果，分类失败、输出无效或分片未成功均阻断合入。两个分片在检出前拒绝来自其他仓库的 PR。该判定从 PR 合并提交加载，可信基线门禁由 `sensitive-attestation` 与 CODEOWNERS 评审提供。触发与依赖固定策略见[贡献指南](../../CONTRIBUTING.md#71-github-actions)。
- `classify changes (ubuntu-x64)` 按检出的 PR 合并提交相对 base 顶点的差异分类：PR 事件检出的是 GitHub 的测试合并提交，其父提交即 base 顶点与 PR head，该差异正是本 PR 相对基线新增的内容，而 base 顶点自身的平台行为已由 `main` 推送触发的全量运行覆盖。仅修改、删除或新增白名单内的隔离路径——即 `docs/` 中普通 Markdown、根 `README.md` / `CONTRIBUTING.md` / `SECURITY.md`、`.agents/skills/`、`deploy/`、`services/forge-desktop/` 及桌面打包/运行时暂存/图标派生相关脚本与用例（不触及 `packages/`、`scripts/sensitive-scan/`、企业包构建链路、`.github/workflows/`、`.node-version` 与 `package.json`）——时允许跳过平台作业；`verify (ubuntu-x64)` 仍全量运行。新增路径须为普通文件，且不与其他路径在大小写或 Unicode 归一化下折叠为重名。非便携路径、折叠重名、分类不能确认、文件类型或模式异常、混合其他路径、检出身份或差异无法确证时全跑；检出为 PR head 而非合并提交时还要求 base 顶点是 head 祖先。分类作业失败或输出无效时 `verify` 失败。`main` 推送、合并队列和手动运行均执行 Linux 与 Windows x64 基线检查。跨平台必需检查使用固定 job，避免整组矩阵被跳过时缺失检查上下文；分支保护的必需检查名称须与实际显示名称一致，远端配置以实测为准。分类只优化 CI，不构成防止恶意 PR 修改工作流的安全边界。
- Linux x64 必需检查在宿主基线、探针或其运行依赖变更时运行目标 DSH 的 SDK 探针。变更分类按已核验的 Git 差异判定，普通文档和无关路径可跳过此步骤。差异无法确证、推送、合并队列及手动运行时执行。步骤从 npm 安装 `.dsh-version` 指定的版本，核对 CLI 版本后在隔离目录中运行。必需步骤内，任何版本查询失败或版本不符均使作业失败。本地全量测试允许跳过缺少目标宿主的用例。详见[宿主探针](../../scripts/probe/README.md)。
- 平台作业运行 Node SQLite 凭据测试、IAM 读取路径测试和离线安装冒烟。必需平台上下文为 `SQLite and IAM (linux-x64, ubuntu-24.04)`、`SQLite and IAM (linux-arm64, ubuntu-24.04-arm)`、以及 `SQLite and IAM (win32-x64, windows-2025)`。Windows x64 的凭据测试和安装冒烟、IAM 测试分别在两个 Windows Server 2025 runner 上执行，两个结果都成功后汇总作业才通过。Windows ARM64 在 `main` 推送和手动触发时独立运行，覆盖 SQLite 凭据、IAM 和离线安装冒烟。
- `macOS compatibility checks` 是独立的可选工作流，使用 `macos-15` 验证 Apple Silicon。同仓 PR 使用与仓库检查相同的完整 Git 差异分类器，便携的纯文档、技能及部署资料变更可跳过，无法确证差异时执行。`main` 推送、合并队列和手动触发均执行兼容性检查。同一 PR 的新运行取消该 PR 的旧 macOS 运行。
- `macOS compatibility checks` 使用 `contents: read`，新运行和人工全量重跑由 Ubuntu 分类作业先启动。默认分支上的 [`macOS runner queue monitor`](../../.github/workflows/check-macos-queue.yml) 监听 `workflow_run.in_progress`，按源运行 ID 与尝试编号独立并发。监测作业使用 `actions: write`，只执行默认分支的内联代码。监测以 GitHub 元数据核对仓库、工作流、运行及当前尝试，然后按尝试编号查询作业。作业响应提供尝试编号时须与源运行相符。工作流定义查询遇到瞬时故障时在监测窗口内重试。
- 排队时间从 macOS 作业创建时起计算。监测作业有 7 分 20 秒的发现窗口，发现目标作业后为完整排队时长及取消复查保留至少 3 分钟，作业执行上限为 11 分钟。监测通常每 15 秒查询一次，临近阈值时按剩余时间查询。遇 GitHub API 限流时按响应头退避，缺少复位时间时从 60 秒起倍增。等待满 120 秒后，监测作业确认当前尝试的同一作业仍无 runner 或执行步骤，再请求取消。取消请求遇到连接故障、HTTP 5xx 或限流时，在窗口内复查后最多重试一次。阈值依据是 2026-11-27 至 2026-12-02 的 50 次独立运行。47 次成功作业的排队 P95 为 97 秒，其中 46 次在 120 秒内开始执行，执行最长 48 秒。 [macOS 工作流记录](https://github.com/hrygo/heluo-forge/actions/workflows/check-macos.yml) · [未分配 runner 的作业](https://github.com/hrygo/heluo-forge/actions/runs/46782016988/job/143122356716)
- 取消请求获接受后，监测器对分类成功且支持超时记录的首次或人工全量尝试最多复查 30 秒。复查确认同一尝试的 macOS 作业已取消、排队满 120 秒且始终没有 runner 或执行步骤，才请求在同一 run ID 下追加一次尝试。GitHub Actions 发起的这次重跑使用 `actions: read` 在 Ubuntu 上复核原尝试的分类结果和作业。遇到连接失败或 HTTP 5xx 时重试一次。复核通过时工作流结论为 `success`，macOS 作业为 `skipped`。独立的并发组隔离这次重跑和 PR 的新运行。原尝试保留 `cancelled`。监测器无法确认取消状态或重跑请求结果时告警并退出。runner 分配后的执行限制为 2 分钟，测试失败和执行超时由兼容性工作流报告。GitHub 写接口以运行 ID 定位目标，读取与写入之间仍可能切换尝试或分配 runner。[GitHub 取消语义](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-cancellation) · [重跑接口](https://docs.github.com/en/rest/actions/workflow-runs#re-run-a-workflow)
- 人工 `Re-run all jobs` 重新执行 Ubuntu 分类并启用排队监测。分类已通过后的 `Re-run failed jobs` 或单作业重跑复用分类结果，排队阶段可能缺少 120 秒监测。托管验收在监测器进入默认分支后，核对同一 run ID 下原尝试 `cancelled`、新尝试 `success`、macOS 作业 `skipped` 与必需检查结果。[GitHub 重跑规则](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/re-run-workflows-and-jobs)
- Linux 和 macOS 作业构建、核验并离线安装企业组合包；Windows 作业打包并离线安装凭据独立包。安装冒烟使用临时 SQLite 存储和合成值，不代表 Windows 已安装企业组合包。凭据使用值级加密 SQLite 和文件 keyring，不使用系统钥匙串或原生 addon；文件权限与隔离边界见[凭据包说明](../../packages/forge-credentials-keychain/README.md)。
- Ubuntu 26.04 的前瞻检查由手动运行触发。
- `sensitive scan and IAM callback (win32-x64)` 在 Windows Server 2025 同一次 `node --test` 中运行敏感扫描、补丁层及 IAM 回调端口测试。路径测试覆盖 `icase` pathspec、反斜杠归一化和补丁层包名识别。真实 8.3 短名用例依赖卷提供独立短别名。回调测试检查平台 socket 行为。
- `pull_request_target` 的窄例外是 `.github/workflows/sensitive-attestation.yml`：从 PR 基线加载受信任的 Issue 校验和验签脚本及单一团队公钥，checkout 基线、只 fetch PR 的 Git 对象并校验事件 head，不 checkout、不执行 PR 代码，不读取 secrets，权限为 `contents: read`、`issues: read`、`pull-requests: read`。正文编辑时重新读取并校验当前 PR，Issue 不存在、引用 PR 或 API 失败时拒绝。工作流始终验签，基线缺少或无效公钥时失败；新门禁合入目标基线后生效，并须实测正反例。该上下文名保持不变：`pull_request_target` 工作流由基线加载，改名要先合并再同步切换必需检查，不能一步完成。团队 v2 签名绑定实际扫描的 HEAD tree，远端要求唯一父提交 tree 与签名基线一致并拒绝 v1；基线 tree 改变的 rebase 和普通 amend 须重新扫描签名。旧 `sensitive:scan` / `sensitive:install` 是不同规则格式和路径的 legacy v1，不能满足 v2。Git 仓库内容正常推送，私钥、真实规则与扫描结果不上远端；签名不证明规则有效，也不能防止扫描竞态或恶意持钥人伪造声明。共享 Git common dir 安装、引导与限制见[敏感扫描说明](../../scripts/sensitive-scan/README.md)；工作流合入、远端实测及分支保护配置均须分别取证。
- `contents: write` 的窄例外是 `.github/workflows/release-bundle.yml`（统一构建，[CORP-DSH-PLAN-026](../plans/2026-11-19-desktop-bundle-packaging.md) §4.0）。检查器只在该工作流同时满足以下条件时放行：触发仅推 `v*` tag 与手动触发；顶层 `permissions` 仅 `contents: write` 一项，且不得声明作业级 `permissions`；每个 `actions/checkout` 写 `persist-credentials: false`，令牌只经环境变量 `GH_TOKEN` 提供给需要读草稿或上传资产的步骤。`secrets` 引用只允许环境变量映射形式，即 `env:` 之下整行为 `NAME: ${{ secrets.NAME }}`，键名限定为[统一构建配置清单](../../scripts/lib/release-config.mjs)与 `GITHUB_TOKEN`；展开进脚本、`run:` 块内形似映射的文本、`with:` 输入、清单之外的键，以及其他任何工作流出现 `contents: write`，均使 `check:repo` 失败。企业配置存为 `release-bundle` 环境的 Environment Secrets，不存仓库级 Secrets：只有进入该环境的作业能读取，进入须审批。必需评审人与部署分支限制属于仓库设置，检查器不校验，以远端实测为准。
- Ubuntu 分片执行全量离线检查；平台作业不配置 npm 包缓存或使用系统钥匙串，离线安装使用 runner 工作区内的独立前缀，冒烟存储位于系统临时目录并使用合成数据。托管 runner 的结果不等于 Windows 10、UOS、银河麒麟、目标 DSH/Electron、Windows NTFS ACL 或企业 IAM 的实测；这些环境及企业联调分别取证。CI 不接触企业系统、不注入生产密钥、不自动发布。

## 7. 版本与发布

- 包版本按语义化版本管理；`0.x` 阶段允许接口调整，`1.0.0` 起不兼容变更必须升主版本。
- 版本更新与说明在准备发布时生成，不手工散改；具体工具在首个可发布包时确定并回写本文。
- 发布前置条件：设计已评审、接口已核验、测试通过、`engines.dsh` 明确；读取真实 npm tarball 核验 Host/Client/patch/资源与 exports/files 闭包，不以本地 link 代替实际包验收。自身和内部定制补 en/zh meta.title/description、授权图标及导出；第三方缺显示资源允许明确 fallback，不一刀切拒收。
- [ADR-11/13](<../architecture/plugin-registry-source-decision.md>)确定企业私有 npm 为唯一 npm 制品源：公网包由仓库同步，内部定制包从固定 Gitee group 源码构建后发布；企业私版也可经授权的内部文件交付。AIHUB 维护并托管 format-1 索引，只列发布前策展的精确稳定版；本项目只校验索引契约，不生成索引、不保存逐版本证据；内部 scope 不回落公网。
- [ADR-12](<../architecture/plugin-registry-source-decision.md>)限定首版自包含双端稳定包，不允许终端另解运行时 npm 依赖、自动补 peer 或现场编译；devDependencies/普通build脚本属于上游CI，不据键名误拒。源码workspace依赖如需进入首版，须在构建产物内闭合，不能带workspace/runtime引用发布。统一索引取双端交集，同一profile只用一个规范企业registry；展示资源仅获准内网或省略。
- 同名同版本不可变；上传/发布权限与包名准入分开，无逐版审批。原生索引只承载目录：索引可读即可安装，没有写前授权/租约/当前许可；不要把它描述成强门禁。更版按原生能力，没有通用 upgrade 时卸载后安装；不私改 profile、不承诺原子升级或自动回滚。实际通道与角色覆盖由 G1/G2 验证，不足只读且不算准入通过。
- 统一构建由 `release-bundle` 工作流执行，入口是 `scripts/build-employee-package.mjs` 与 `scripts/upload-draft-release.mjs`：一个 `v*` tag 对应一套员工包，从 tag 的干净检出构建企业插件包、按配置清单注入配置、组装员工包，并作为该 tag 草稿 Release 的资产交付。版本统一为 lockstep：随发布交付的每个包（企业底座、研发扩展及包内全部依赖成员）都取 tag 版本，只有私版制品追加 `-corp.N`（`--corp` 指定，默认 1）。同名同版本只对应一份字节是**发布约束**：只要重建会改变字节（改了注入配置、升级了基线、重跑了构建），就必须提高 N，哪怕对应 Release 还是草稿；tag 版本按 SemVer 2.0.0 严格校验，`-corp.N` 只能由构建号产生。构建号只升不降：构建前由 `scripts/check-private-build-number.mjs` 读取该 tag 草稿上已有的 `-corp.N`，请求值更低时以 `BUILD_NUMBER_BEHIND` 拒绝。交付制品仅挂草稿 Release。同一 tag 重跑覆盖同名资产，已发布的 Release 拒绝写入。员工包作业经草稿回读确认上传后，使用同运行 Actions artifact 向插件和桌面作业交接一份 7 天保留期的校验回执，内容限于构建时的 ZIP SHA-256、草稿 Release ID 与员工 ZIP 资产 ID。员工包清单记录源提交、插件包摘要与配置键名，不记录配置值；客户端密钥随包以 0600 明文文件携带，不进入补丁层。构建不做 Discovery 预检，回执记为未核验。员工包上传链路已由首次推 tag 远端实测（`v0.1.0`）验证环境进入、Environment Secrets 读取与草稿创建及可见性；资产上传因流式请求体不携带 Content-Length 被上传端点拒绝，已改为缓冲请求体并以回归用例锁定，端到端资产交付已由 `v0.1.1` 重跑核验。
- tag 发布分别记录仓库必需 CI、草稿资产终检与目标机安装首启的结论。桌面作业在安装构建依赖、下载锁定运行时之前先核验员工 ZIP。草稿终检按同运行回执和员工包清单核对草稿、tag、源提交及整套资产，终检失败时停止交付。草稿说明或标题修改后按固定 ID 回读核对。重跑尽量复用原员工包字节与锁定工具链。取件、验收与恢复步骤见[统一构建验收与恢复](../../.agents/skills/heluo-forge-release-bundle/SKILL.md#统一构建验收与恢复)。
- 草稿 Release 的保留策略是「保留最近 5 个、其余清理」，由 `scripts/prune-draft-releases.mjs` 执行：默认 dry-run 只列出待删草稿，加 `--apply` 才删除；已发布的 Release 永不在候选内，每次删除前先复核保留名单、再复核待删项自身的 `draft` 与 `published_at`。删除只作用于草稿及其资产，tag 保留。GitHub 的 `DELETE /releases/{id}` 没有条件删除，最后一次读取与请求之间的瞬时发布会连同资产一起被删，这个窗口无法由客户端消除，是以人工执行与默认 dry-run 兜底的已知风险。清理分两步：预览打印计划指纹（仓库、保留数量、每个待删项的 ID、资产签名与说明文本摘要），执行必须带 `--apply --expect-plan <指纹>`，指纹与当前计划不一致时以 `PLAN_CHANGED` 拒绝，不发送任何删除——预览之后新建的草稿会把保留边界往后推，按新计划删除就等于删掉了操作者没确认过的草稿。携带 `-corp.N`（N > 1）的草稿默认保留：它是该 tag 已交付构建号的唯一记录，`check-private-build-number.mjs` 依赖它拒绝降号，删掉就等于抹掉下限；确需删除时用 `--prune-numbered` 显式指定。复核还要求草稿仍绑定原 tag：同一 ID 换绑到别的 tag 时视为计划失效，不删除。带 `Retry-After`、配额耗尽或明确限流措辞的 403 视为限流而非拒绝：记结果未知并停止，不在冷却期继续发写请求。回执只带 ID、tag 与资产名，不带发布说明原文。删除请求发出但响应丢失，或服务端/网关返回 5xx 时，回执记为「结果未知」并停止后续删除，不写成「未删除」；删除之后重新列举一次，仍有超出保留上限的草稿时提示重新预览，不按陈旧清单扩大删除。预览不发写请求，但草稿只对有推送权限的身份可见，空结果不能当成保留策略已满足。2026-11-30 的首次清理把 13 个草稿、8.05 GiB 收敛到 5 个、4.32 GiB。
- 公版发布与私版制作的两段式流程（`build-public-release`、`make-private-bundle`、`release-delivery`）不再参与统一构建，过渡期保留作路线 B 的回退路径；其中的公版构建步骤仍被统一构建复用为插件包构建与中性校验。
- 根工程永不发布；未通过门禁的包不得出现在市场目录。

### 7.1 DSH 版本的单一真源

- 当前目标 DSH 版本只写在仓库根 `.dsh-version`；文档、脚本与测试一律不写死版本号。
  包清单的 `engines.dsh` 是宿主安装时直接读取的兼容下限，必须是字面量，属唯一例外；
  `forge-market` 故意按基础版本表达下限（预发布 `-rc.N` 在比较上小于基础版本），
  该例外在工具里登记了原因。
- 工具：`node scripts/dsh-version.mjs report | check | apply <version>`。
  `apply` 默认演练，只改声明的"基线位置"（`锁版本`、`一期兼容目标`），
  **带日期或标注为编制依据/实测/探针的历史记录不会被改写**；`--write` 落盘，
  `--engines` 才一并提升包清单下限（跳过登记过的例外）。
- `check` 已并入 `node --run check`：正文基线位置与 `.dsh-version` 不一致、或
  代码/脚本里出现硬编码版本（测试夹具与清单除外）都会失败。
- 改版本后按文档总览 §6 升受影响的受控文档版本与登记行，并复核 `report` 里"未分类"的记录：
  它们既没被声明为基线位置、也不在带日期的证据块里，可能是漏标的"当前基线"表述，也可能是该补日期的证据；
  确认后补进声明位置或补证据日期，不要为了让报告好看而扩大声明范围。
- 下限口径：`engines.dsh` 声明安装下限。各产品包以目标基线为下限，目标版本上的模块兼容性、安装和目标平台验收仍以各模块验证记录为准；`forge-market` 按基础版本写 `>=0.2.0`（2026-10-25 复核：预发布比较上小于基础版本，写 `-rc.N` 会让基础版本宿主自判不兼容），是登记在 `ENGINE_FLOOR_EXCEPTIONS` 的例外。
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
