# CI 合并与发版链路分阶段耗时优化设计

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-DESIGN-038 |
| 文档名称 | CI 合并与发版链路分阶段耗时优化设计 |
| 版本 | V1.0.0 |
| 文档状态 | 草案（当前实现 as-built 与整改方案） |
| 密级 | — |
| 编制 | DSH 平台组（代拟） |
| 负责 | 平台组（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 适用范围 | PR 合并门禁、定时冷装巡检、发版构建的触发、路由、分片、缓存与性能验收 |
| 最后更新 | 2026-12-20 |
| 门禁 | G1–G6；分阶段交付与验收证据以 [issue #1204](https://github.com/hrygo/heluo-forge/issues/1204) 为准 |

> 编制依据：[issue #1011](https://github.com/hrygo/heluo-forge/issues/1011)、[issue #1204](https://github.com/hrygo/heluo-forge/issues/1204)、[PR #1023](https://github.com/hrygo/heluo-forge/pull/1023)、[CI 务实优化计划](../plans/2026-12-03-ci-pragmatic-optimization.md)及 [CI 优化基线与验收方案](../plans/2026-12-20-ci-optimization-baseline.md)。本文记录当前 `main` 的真实实现、未关闭缺口和 Phase 0–5 的收敛架构，不把历史方案或局部测试通过当作完整验收。
>
> 关联文档：[CI 优化基线与验收方案](../plans/2026-12-20-ci-optimization-baseline.md)、[开发约定](../engineering/development-conventions.md)、[贡献指南](../../CONTRIBUTING.md)。

## 1. 结论与不可后退约束

当前 `main`（基线 `dd849034ee80`）已经落地 PR 文档快路径、DSH L1/L2 雏形、独立夜间巡检、自建分片调度和四端缓存等局部能力，但尚未满足门禁正确性、缓存完整性及性能可复现要求。特别是 PR 目标分支变化不会自动重验、任意标签会触发并取消必需检查、DSH 未知路径默认跳过 L2、自建分片发现器自证覆盖以及发版缓存缺少完整校验，均不能以“已有提速数据”替代验收。

本设计对实现施加以下不可后退约束：

- **G1 门禁不后退**：标题或正文编辑不取消代码验证，也不能用 `skipped` 覆盖失败状态；PR `base` 改变后，旧结论不得继续放行当前差异。
- **G2 DSH fail-closed**：只有明确列入短安全 allowlist 且全部变更都命中的业务源码可走 L1；安装闭包、未知路径、分类异常、缺失输出、非 PR 事件和手动强制请求均走 L2。
- **G3 夜间单一所有者**：每日无缓存冷装只由 `.github/workflows/dsh-rehearsal-nightly.yml` 负责，只验证 `main`，覆盖完整 L1 与 L2。
- **G4 分片可由 Node 自证**：复用 Node 24 原生测试发现与 `--test-shard`，删除第二套发现器和权重表；两片与全量运行的文件、测试计数独立对照。
- **G5 缓存可隔离、可校验、可重建**：PR 不写入共享发版缓存；键完整绑定平台、版本、锁文件、脚本和格式；命中后验证闭包/版本/摘要，损坏时删除并重建。
- **G6 性能可复现**：L1 合格业务 PR 墙钟 P95 ≤ 180s，文档快路径 ≤ 60s，两分片差值中位数 ≤ 20s；发版以同一受控 commit 的冷/热测试 tag 对照，冷运行中位数下降 ≥ 10%、热重跑下降 ≥ 20%，且不增加四端回执失败率。

### 1.1 术语

| 术语 | 定义 |
|---|---|
| `none` | 不运行 DSH 探针，只用于经清单证明与 DSH 无关的文档或隔离变更 |
| `contract`（L1） | 锁定版 DSH 冷装后运行 `host-probe.test.mjs`、`forge-enterprise-host.test.mjs`、`forge-egm-host.test.mjs` |
| `rehearsal`（L2） | 在 L1 之上依次运行 `bundle-install-rehearsal.test.mjs` 的 `web`、`sdk` 两轮完整安装/升级/回滚/卸载 |
| PR 基线路由 | 由 `pull_request_target` 读取可信 base 定义，并通过 `workflow_dispatch` 绑定精确 `(head, base)` 重新验证当前 PR 差异 |

### 1.2 非目标

- 不修改五个分支保护必需状态名称，不删除 Windows、Linux ARM64、静态检查、企业包构建、离线安装或验签门禁。
- 不缓存 DSH 演练后的可变运行态目录，不绕过 `scripts/lib/repo-rules.mjs` 的权限、配置密钥与 Action SHA 约束。
- 不取消 `v*` tag 上的全量 `check.yml`，不改变四端同源 Draft Release 回执契约。

## 2. 当前实现（As-Built）

以下事实对应 `2026-12-20` 的 `main` 基线 `dd849034ee80`；性能样本见[基线方案](../plans/2026-12-20-ci-optimization-baseline.md)。

### 2.1 PR 事件与门禁状态

- `.github/workflows/check.yml` 已不再监听 `pull_request.edited`，`sensitive-attestation.yml` 仍监听 `edited` 并于 base 代码上校验 Issue 关联与签名。
- `check.yml` 已监听 `labeled`、`unlabeled`，分类器读取 `ci:full-dsh`；任意标签增删都会创建 PR 运行，并可能按 `cancel-in-progress: true` 取消在途验证。
- 变更 PR 的 `base` 不会产生新的同 head 验证；已有绿灯仍绑定旧 diff。原始 `pull_request` 运行中，`actions/checkout` 默认可能取得最新 merge ref，分类器已因此多次因 `checkout is not the PR head or its merge` 强制全量。

### 2.2 DSH 路由、缓存与夜间巡检

- `scripts/ci-classify-changes.mjs` 以 `run_dsh_host_probe`、`run_dsh_rehearsal` 两个布尔输出表达三档路由；L2 主要依赖 `DSH_REHEARSAL_INPUTS` denylist，未覆盖部分 L2 自身脚本与 support fixture，未知路径也不自然进入 L2。
- `check.yml` 使用单一 `actions/cache` 恢复并保存 DSH npm 缓存；键只含 OS 与 `.dsh-version`、`runtime-lock.json` 哈希，缺架构、pnpm 版本、Node 版本和格式版本，命中后不做内容校验。
- `.github/workflows/dsh-rehearsal-nightly.yml` 是唯一 `schedule` 所有者，无缓存，执行三项 L1 与 `web`/`sdk` L2；但 `workflow_dispatch` 可选择任意 ref，且探针 shell 与 `check.yml` 重复维护。

### 2.3 文档快路径与 Ubuntu 分片

- 分类器已对部分 `docs/architecture/`、`docs/design/` 及其他白名单前缀的既有 Markdown 修改放行 `docs`；尚无仓库消费者清单守卫，新增测试直接读取某文档时不会自动关闭快路径。#1050 的 `CHANGELOG.md` 修改与 `changelog.d/*.md` 删除组合仍未闭环。
- Ubuntu 两个 job 通过 `scripts/run-unit-shard.mjs` 自建测试发现、权重和贪心装箱；测试复用同一发现函数自证覆盖。最近三次 `main` 运行两片 job 时长差分别为 42s、8s、96s，中位数 42s，未达到 20s 目标。

### 2.4 发版缓存与关键路径

- `release-bundle.yml` 的四端构建已在部分步骤恢复 `release-*` 缓存，但 pnpm store key 缺 `package.json`/workspace/Node/架构/格式版本，runtime tarball key 缺 OS/架构/脚本/schema，Windows Pulsar key 也不完整。
- 缓存命中后主要依赖下游命令失败，未在命中时校验 store 可读性、文件闭包、字节数或 SHA-256；四端仍各自执行 runtime 准备，没有经校验的共享 workflow artifact。
- `actions/cache` 的默认保存行为与不完整 key 无法证明 PR/发版隔离和损坏重建；当前 8 个成功发版样本只作现状观察，不能替代同一受控 commit 的冷/热 tag 对照。

### 2.5 实现矩阵

| 能力 | 当前 `main` 状态 | 未关闭缺口 | 承接阶段 |
|---|---|---|---|
| PR 元数据与 base 重验 | 已移除 `edited`，保留独立验签 | base 改投不重验；标签触发取消；旧绿灯阻断未证明 | Phase 1 |
| DSH 三档路由 | 双布尔 + denylist 雏形 | 未知路径默认跳过；非法组合可表达；异常/缺失输出未统一 fail-closed | Phase 2 |
| 夜间冷装 | 独立 workflow、无缓存、完整 L1/L2 命令 | 手动 ref 未限制 `main`；与 PR 探针重复实现 | Phase 2 |
| 文档快路径 | 前缀白名单与基础正反例 | 缺消费者守卫；#1050 组合未闭环；文档运行仍多为 full | Phase 3 |
| Ubuntu 分片 | 自建两片发现与权重表 | 发现器自证；不均衡；未使用 Node 原生分片 | Phase 3 |
| PR/发版缓存 | 已引入 DSH 与 release 缓存 | key 不完整、PR 可写、无摘要校验、运行态边界未审计 | Phase 4 |
| 性能基线 | 已有 30 个 PR、22 个文档相关与 8+8 发版观察样本 | 缺受控冷/热 tag、分片独立对照与目标阈值验证 | Phase 0、Phase 4、Phase 5 |

## 3. 目标架构与阶段边界

每个 Phase 使用独立分支和提交/PR，只修改该阶段声明的文件边界。后续阶段必须基于已合入的前序实现测量，不能复用实现前样本宣称收益。

### 3.1 Phase 1：PR 事件与门禁状态

- `.github/workflows/pr-base-revalidation.yml` 使用 `pull_request_target`，不检出 PR 代码；标题/正文编辑直接退出，不改必需状态；仅 `changes.base != null` 时触发重验。
- 路由器通过 `workflow_dispatch` 请求精确 `(pr_number, head_sha, base_sha)`，`check.yml` 只接受与运行 ref、checkout commit 一致的值，并执行全量验证。dispatch 失败、ref 前进或输入不一致时失败关闭。
- 合入前必须在隔离 PR 证明：base 变化后旧绿灯在重验完成前不能放行。若 GitHub 当前能力无法提供绑定和阻断保证，停止实现并提交 GitHub App、调整分支保护或修改 G2 的显式裁决。
- 删除 `check.yml` 的 `labeled`/`unlabeled` 触发和 `ci:full-dsh` 标签读取；手动强制 L2 改用 `workflow_dispatch` 的 `force_full_dsh=true` 输入。保留 `sensitive-attestation.yml` 对 `edited` 的独立校验。

### 3.2 Phase 2：DSH 路由与夜间巡检

- 以单一 `dsh_mode = none | contract | rehearsal` 取代双布尔；`rehearsal` 隐含 `contract`，`contract` 隐含 `run_platforms=true`。工作流验证完整真值表，分类失败、输出缺失或非法值时按 `rehearsal` 执行并让必需汇总失败。
- 新增短 allowlist `DSH_L1_SAFE_INPUTS`；只有变更集全部命中安全业务源码才返回 `contract`，其他产品/平台路径、锁文件、包清单、测试/support、L2 自身实现与未知路径均返回 `rehearsal`。
- 新增 `scripts/ci/run-dsh-probe-suite.mjs`，显式接受 `mode=contract|rehearsal` 与 `cache=on|off`，统一 L1 三项、L2 `web`/`sdk`、隔离临时目录、清理和分段计时。
- `dsh-rehearsal-nightly.yml` 只允许 `schedule` 与指向 `refs/heads/main` 的 `workflow_dispatch`；保留只读权限、并发不取消、15 分钟超时、`fetch-depth: 1`，禁止 `actions/cache`，并实际运行完整 L1/L2。
- PR 侧 DSH 缓存改为只恢复不保存，主分支完整 L2 运行负责保存；键绑定 OS/架构、`.dsh-version`、pnpm 版本、`runtime-lock.json`、Node 版本与 schema，禁用宽泛 `restore-keys`，命中前后校验可读性。

### 3.3 Phase 3：文档快路径与 Node 原生分片

- 新增 `scripts/ci/check-docs-lane-guard.mjs` 与消费者清单，扫描 `scripts/`、`tests/`、`.github/`、`packages/`、`services/` 的直接路径引用，并对动态或间接消费者保守回退 `full`。守卫进入 `check:static`，消费者关系变化使分类测试失败，而非静默漏跑。
- 文档快路径只允许清单证明无外部消费者的既有普通 Markdown 修改；新增、删除、改名、模式异常、折叠冲突或混改仍走 `full`。单独许可 `CHANGELOG.md` 修改与 `changelog.d/*.md` 删除的受控组合，覆盖 #1050。
- 删除 `scripts/run-unit-shard.mjs` 与 `tests/run-unit-shard.test.mjs`，两个 Ubuntu job 直接运行 `node --test --test-shard=1/2 --test-timeout=120000` 与 `2/2`；先拆分最慢测试文件，使两片连续三次 `main` 运行差值中位数 ≤ 20s。
- 以改动前的 Node 全量文件和 TAP 测试计数为独立基准，对照两片并集、交集和总数；不得再用同一发现函数同时生成输入和断言。

### 3.4 Phase 4：缓存与发版关键路径

- pnpm store 键加入 `package.json`、`pnpm-workspace.yaml`、`.node-version`、`pnpm-lock.yaml`、OS/架构与 schema；命中后校验 store 可读，损坏则删除重建，安装仍强制 `--frozen-lockfile`。
- 运行时 tarball 由单一 `prepare-desktop-runtime` 作业执行 `npm pack`，按 `runtime-lock.json` 校验字节数与 SHA-256，再以 workflow artifact 分发给四端，下载端再次校验。是否保留该作业以 Phase 0 关键路径测量和受控 tag 对照为准；若无收益则删除无效优化但保留校验。
- Windows Pulsar SDK 缓存键包含 `runtime-lock.json`、Pulsar lock、`scripts/prepare-pulsar-sdk.mjs`、`scripts/lib/pulsar-sdk.mjs`、`package.json` 与 schema；命中后校验闭包、版本和摘要，缺失或不匹配即删除重建。
- 所有缓存只允许只读下载物或可验证构建产物；不得包含 `HELUO_RELEASE_CONFIG`、临时配置、凭据、用户数据或可变 DSH 运行态。每个 job 在摘要报告命中状态、关键路径时长、校验结果和重建原因。

### 3.5 Phase 5：文档与收尾

- 将本设计、设计索引、`CONTRIBUTING.md`、开发约定与仓库 `AGENTS.md` 更新到实际生效规则，修复不准确标题、术语、证据链接与风险闭环。
- 汇总 G1–G6 的托管负向证据、性能阈值、缓存命中/重建记录和回滚验证；只有实现 PR 合入 `main`、人工/托管验收均通过后，才关闭 #1204。

## 4. 关键风险与缓解

| 风险 | 影响 | 缓解与验证 |
|---|---|---|
| base 变化后旧绿灯继续可用 | 旧 diff 结论放行新 diff | 隔离 PR 托管负例；阻断状态写入与精确绑定未证明前不合入 |
| 任意标签触发并取消在途验证 | 失败状态被取消或跳过 | 删除标签触发；只保留 `workflow_dispatch` 强制输入；负例验证增删标签无新 run |
| 分类异常或未知路径默认 L1 | 安装链路故障漏检 | 短 allowlist + 枚举 fail-closed；未知/异常/缺失输出真值表测试 |
| 夜间巡检验证错误 ref | 每日证据不覆盖 `main` | workflow 入口拒绝非 `main`；托管手动负例验证失败 |
| 文档消费者变化后静默走 docs | 文档修改漏跑读取它的测试 | 仓库消费者守卫 + 分类正反例；守卫随 `check:static` 运行 |
| 自建分片漏测或依赖同一发现器 | 看似均衡但测试未执行 | 删除自建发现器；以全量 TAP 计数独立对照两片 |
| 缓存截断、旧脚本或跨环境内容 | 构建使用错误产物 | 完整 key、字节/SHA-256 与闭包校验、损坏重建测试；检查摘要记录 |
| 把观察样本误当受控 A/B | 虚报性能收益 | Phase 0 明确样本局限；Phase 4 在同一受控 commit 跑 5 次冷/5 次热 tag |

## 5. 验收与证据

### 5.1 性能口径

- **PR**：至少 30 个同分支类型、同 `dsh_mode`、同 workflow 版本的成功运行，报告 P50/P95、排队、job 执行与总墙钟；L1 业务 PR P95 ≤ 180s。
- **文档**：至少 10 个同类成功运行，P50/P95 与样本列表；纯文档快路径 ≤ 60s。
- **分片**：连续 3 次 `main` 运行两片执行时长差中位数 ≤ 20s，且全量文件/测试计数独立一致。
- **发版**：同一受控 commit 的 5 次冷缓存 tag 与 5 次同 tag 热重跑，报告关键 job/step 中位数、范围、墙钟与缓存命中；冷降 ≥ 10%、热降 ≥ 20%，四端回执失败率不升。

### 5.2 必测矩阵

1. 失败提交编辑标题/正文：不取消在途运行、不新增覆盖失败的 `skipped` 状态，独立验签正常更新。
2. 已通过/失败提交修改 base：绑定新 `(head, base)` 重验，旧绿灯在重验完成前不能放行，dispatch/API 失败阻断。
3. 增删普通标签或 `ci:full-dsh`：不触发或取消必需检查；只有手动强制输入产生 L2。
4. `dsh_mode` 真值表：doc/无关路径 `none`，安全业务白名单 `contract`，L2 自身脚本、包清单、未知路径、异常、缺失输出与非 PR 均 `rehearsal`。
5. 夜间非 `main` ref 失败、不含 `actions/cache`、完整运行三项 L1 与 `web`/`sdk`。
6. 文档守卫：新增消费者、动态路径、排除/生成路径、增删改名、模式异常和 #1050 组合均有正反例。
7. 分片：与改动前全量文件清单和 TAP 测试计数一致，无交集、无遗漏，子进程失败可传播。
8. 缓存：截断、缺文件、坏摘要、错误 OS/架构/脚本/schema 均触发重建；不读取或写入配置暂存和凭据；PR 无写缓存步骤。
9. 回滚：后续阶段已合入时按反序 revert，每个 Phase 恢复后工作流可解析、必需状态可产生、相关测试通过。

### 5.3 发布与回滚

- 按 Phase 0 → 1 → 2 → 3 → 4 → 5 顺序推进；每个阶段先本地与静态验收，再以托管负例和样本数据验收。
- 各阶段独立提交、独立 PR、独立回滚。后续阶段存在时按反序 `git revert`；不将“单次 revert 任意早期 Phase”写成保证。
- Phase 1 平台能力、Phase 2 缓存写权限或 Phase 4 关键路径未达到预期时，停止后续实现并保留现有安全门禁，不以放宽验收解决。

### 5.4 证据索引

- [Issue #1204](https://github.com/hrygo/heluo-forge/issues/1204)：Phase 0–5 完整范围、文件边界与必测矩阵。
- [CI 优化基线与验收方案](../plans/2026-12-20-ci-optimization-baseline.md)：当前 30 个 PR、22 个文档相关运行、3 个 `main` 分片与 8+8 发版观察样本。
- [CI 务实优化计划](../plans/2026-12-03-ci-pragmatic-optimization.md)：前序 PR 路由、跨平台与发版改造的既有边界。

## 6. 替代方案与取舍

| 方案 | 结论 | 依据 |
|---|---|---|
| 保留双布尔与敏感路径 denylist | 拒绝 | 未知路径自然跳过 L2，且无法表达完整非法组合；改为短 allowlist 与单一枚举 |
| 重新监听 `edited` 后按 job 跳过 | 拒绝 | 会重新引入取消、`skipped` 覆盖和不绑定 base 的风险；改用独立 `pull_request_target` 路由 |
| 用 `ci:full-dsh` 标签触发 | 拒绝 | 任意标签事件无法在 `on:` 层过滤，扩大取消面；改用 `workflow_dispatch` 强制输入 |
| 继续维护自建分片发现器 | 拒绝 | 发现器与测试共用同一函数会自证；Node 24 原生分片可直接对照全量计数 |
| 用 10GB Actions cache 存四端 tarball 和 tag 产物 | 拒绝 | 无强隔离且高频 PR 会驱逐低频发版缓存；改用恢复只读、受控保存和 workflow artifact |
| 缓存 DSH 可变运行态以跳过冷装 | 拒绝 | 复用残留文件和权限状态会掩盖真实首次安装故障 |
| 把所有优化打成单 PR | 拒绝 | 门禁、分片、缓存与发版风险面不同，无法独立测量和回滚 |
