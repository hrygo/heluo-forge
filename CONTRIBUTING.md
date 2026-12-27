# 贡献指南

感谢参与 Heluo Forge 开发。本指南面向全体团队贡献者与维护者，说明通用环境准备、开发提交流程、检查命令与评审机制。

- **项目概览与目录**：[README.md](README.md)
- **AI Agent 执行规范**：[AGENTS.md](AGENTS.md)
- **文档治理与编写规范**：[文档总览](docs/README.md#6-编写约定)
- **工程细则与 CI 判定**：[开发约定](docs/engineering/development-conventions.md)

> [!NOTE]
> 本仓库为团队内部方案与扩展工程（根工程与现有包均为 `private: true`），采用**同仓分支 + PR** 协作模式，不接受来自 fork 的 PR。贡献者需具备仓库 `write` 权限并在 `origin` 建立短分支提交（详见[变更流程](#3-变更流程)）。

---

## 1. 环境

开始前请准备与团队一致的锁定工具链，避免因本机环境差异引入锁文件或构建漂移：

| 依赖项 | 版本要求 | 说明 |
|---|---|---|
| Node.js | 见 [.node-version](.node-version) | 使用各自平台的版本管理工具切换并核对 `node --version` |
| pnpm | 见 [package.json](package.json) `packageManager` | 核对 `pnpm --version`，需同时满足 `engines` 约束 |
| 工作区依赖 | 锁定 `pnpm-lock.yaml` | 技能管理器构建与类型检查使用开发依赖，运行制品自包含；市场客户端的 React 由 DSH 提供 |

### 快速初始化

```sh
# 1. 按锁定版本安装依赖（不执行生命周期脚本）
pnpm install --frozen-lockfile --ignore-scripts

# 2. 安装团队敏感扫描与签名钩子（向团队保管人获取完整分发包后按说明安装）
#    见 scripts/sensitive-scan/TEAM-FULL-INSTALL.md

# 3. 运行离线全量检查，确认本地环境就绪
pnpm check
```

- **敏感扫描钩子说明**：新克隆的仓库默认未安装 `commit-msg` 钩子，而远端 PR 会强制校验提交签名。请勿自行生成个人密钥或改用旧版 `sensitive:scan` / `sensitive:install`（不兼容远端 v2 验签）；独立 clone 需各自安装，linked worktree 在默认共享配置下共用同一套钩子。详情见[团队完整分发包安装说明](<scripts/sensitive-scan/TEAM-FULL-INSTALL.md>)与[敏感扫描说明](<scripts/sensitive-scan/README.md>)。
- **环境不符时**：不要修改仓库约束来消除告警，应在验证记录中如实注明实际版本与限制。

---

## 2. 选择变更入口

| 变更类型 | 动笔前先核对 |
|---|---|
| 新增/修改插件或服务 | [设计索引](docs/design/README.md)与对应模块 README，确认设计准入与接口边界 |
| 工程脚本、测试或 CI | [开发约定](docs/engineering/development-conventions.md)，定位现有检查规则与用例 |
| 部署资产或运行手册 | [部署说明](deploy/README.md)与[运维索引](docs/operations/README.md)，确认授权与实测条件 |

---

## 3. 变更流程

1. **确认工作区干净**：运行 `git status --short`，保留未涉及的已有改动；发现同一处存在并行编辑时先协调。
2. **明确范围与归属**：新模块先完成设计准入，契约字段先改对应契约文档；未决事项保留待确认。
3. **建立同仓短分支**：从目标基线创建短分支（命名规范见[开发约定](docs/engineering/development-conventions.md)），不擅自切换他人工作分支。
4. **修改并保持引用同步**：直接修改事实所在文件；移动或重命名文件使用 `git mv`，并在同一次变更中更新全部受影响的链接与引用。
5. **本地验证与验签**：
   - 运行 `pnpm check` 与 `git diff --check`，审阅最终 diff（变更涉及企业接口或目标机环境时按对应指南补充实测）。
   - 禁止以 `check:repo`、`check:docs` 等单项检查替代 `pnpm check`；本地 `pnpm check:static` 也包含 PR changelog 预检，缺失碎片会在本地直接失败。
   - 推送前务必执行验签，确保全部待推提交为 `verified`：
     ```sh
     node scripts/sensitive-scan/verify.mjs --base origin/main --head HEAD
     ```
   - **同步基线规范**：更新 PR 分支时仅使用本地 `git fetch origin && git rebase --force-rebase origin/main`（`post-rewrite` 钩子会自动重签；`reset` 与 `cherry-pick` 不会自动重签，需人工复验）。**严禁**使用 GitHub 网页端的 *Update branch* / *Update with rebase*，也不要在并行会话中改写当前分支父提交，否则会导致 `sensitive-attestation-verify` 报 `parent-tree does not match`。详见[更新 PR 分支](<scripts/sensitive-scan/README.md#updating-a-pull-request-branch>)。
6. **提交同仓 PR**：
   - 遵循 [PR 模板](.github/PULL_REQUEST_TEMPLATE.md)填写变更依据、验证结果、未验项与风险。
   - 正文必须单独一行填写 `Closes #<Issue编号>` 或 `Part of #<Issue编号>`（由 CI 强制校验；Dependabot PR 同样需维护者补填，注意 `@dependabot recreate` 会覆盖正文）。
   - 创建或更新 PR 后运行 `pnpm pr:check`，校验 PR 正文 Issue 引用与 PR head 是否和本地 HEAD 一致；失败时先修正再宣称就绪。
   - `main` 受分支保护约束，须通过必需检查与 `CODEOWNERS` 审查后合并；合并到 `main` 不自动触发包发布。

---

## 4. 提交信息与变更日志

采用简洁的约定式提交（Conventional Commits）：

- **前缀类型**：`feat:`、`fix:`、`docs:`、`refactor:`、`test:`、`chore:`。
- **内容原则**：标题写清“改了什么”，正文说明“为什么”；不将格式化、重命名与行为变更混在同一提交。
- **避免 `#` 起头**：由于 `sensitive-scan` 钩子底层使用 `git stripspace --strip-comments`，**以 `#` 开头的行会被整段静默删除**。引用 Issue 请使用内联写法（如 `issue #125`）。

### 4.1 CHANGELOG 与 Release Notes 联动

根目录 [CHANGELOG.md](CHANGELOG.md) 遵循 [Keep a Changelog 2.0.0](https://keepachangelog.com/en/2.0.0/) 与 [SemVer 2.0.0](https://semver.org/spec/v2.0.0.html)，作为用户可见变更与 GitHub Release Notes 的唯一真源：

- **章节摘要**：`## [Unreleased]` 和非空的已发布版本章节，都必须在首个 `###` 分类前独占一段面向用户的中文摘要。摘要说明用户在真实场景中获得了什么能力、原有交互如何改善、哪些成本或风险被消除；不得只复述提交类型、模块名、实现细节或内部工程指标。该段是一段连续正文，不是列表、引用、标题或代码块。
- **详细条目**：摘要之后按 `Added`、`Changed`、`Deprecated`、`Removed`、`Fixed`、`Security` 分类列出可核验的变更。条目应写清用户可感知的行为、适用场景、兼容性或迁移影响，并尽量关联 Issue/PR；摘要不能替代详细条目。
- **日常合入（强制碎片机制 + 受控豁免，禁止直接改 `CHANGELOG.md`）**：为避免并发 PR 冲突并杜绝漏记，**所有非发版 PR 严禁直接编辑 `CHANGELOG.md`，且默认必须至少新增或修改一个 `changelog.d/` 碎片文件**（CI 会在 `check.yml` 首个阶段即时拦截并在作业摘要给出可直接复制的修复命令）。推荐使用确定性命令创建（日常 PR 无需修改 `changelog.d/README.md`）：
  ```sh
  pnpm changelog:add -- --id <issue或pr编号> --slug <短slug> --type <added|changed|deprecated|removed|fixed|security> --text "<面向用户的中文条目（#编号）。>"
  ```
  `pnpm check:changelog` 会同时校验 `CHANGELOG.md` 与 `changelog.d/` 内全部碎片的文件名、分类与正文。对于纯内部重构、单测补齐、CI 微调或排版修正等无用户/运维感知的改动，由协作者或评审人在 PR 上添加 `no-changelog` 标签即可受控豁免（贴标后自动重跑放行）；`dependabot[bot]` 依赖升级 PR 在未附带碎片时自动豁免。本地 `pnpm check` 与 `pnpm check:static` 通过 `check:pr`/`check-pr-local.mjs` 对 `origin/main` 的 merge-base 至当前工作区（含未提交与未跟踪文件）执行同一碎片规则预检，无差异时跳过；使用 `no-changelog` 豁免的 PR 用 `CHANGELOG_PR_LABELS=no-changelog pnpm check` 传入标签。GitHub Actions 的静态 lane 跳过该本地预检，由 `classify-and-route` 作业按 PR 标签与作者信息执行权威策略校验。
- **发版晋升**：在发版分支（`release/*` / `chore/release-*`）或带 `release` 标签的发版 PR 中，审阅 `changelog.d/` 全部碎片并撰写一段面向用户的版本价值摘要，运行 `pnpm changelog:release -- --tag vX.Y.Z --summary "<单段中文价值摘要>"`。脚本会自动聚合全部碎片（及 `Unreleased` 残留条目）为带 ISO 日期的版本章节、更新底部 Compare 链接并删除已消费的碎片文件；提交前须通过 `node scripts/changelog.mjs check --require-empty-fragments`，确保 `changelog.d/` 零残留。tag 缺少对应章节、摘要、分类条目或残留未消费碎片时，预检必须失败，不得使用提交摘要替代。
- **严格正文**：推送 `v*` 标签触发 `release-bundle.yml` 时，预检先校验 `changelog.d/` 零残留，再从 tag 提交的 `CHANGELOG.md` 提取对应版本正文，计算规范化 SHA-256，并只把这段正文写入 Draft Release。正文不添加 `## 更新说明`、构建溯源、资产表或 Compare 链接；构建来源、员工包摘要和配置键名写入独立的 `heluo-forge-release-manifest.json` 资产。最终人工点击 Publish 时禁止使用 GitHub 页面的 “Generate release notes” 覆盖绑定正文。
- **Draft-only**：工作流只创建或更新 Draft Release，所有写请求显式保持 `draft:true`，终检要求 `published_at:null`。制品只挂在草稿上，不进入公开下载站或正式 Release；Draft Release 的可见范围由仓库权限控制，仅仓库 `write` 成员可见。

版本章节以“用户价值摘要 + 详细分类条目”组成，可参照以下结构：

```markdown
## [1.2.3] - 2026-12-12

用户可在同一工作流中完成跨端交付，并直接从升级提示进入迁移向导，减少手工配置与中断。

### Added

- 新增……，用户可……（#123）。
```

---

## 5. 文档规则

- 元数据（版本、日期、状态）以文档正文为唯一真源，按[文档治理规则](docs/README.md#6-编写约定)维护；普通新增或升版无需改动 [DOCUMENT-REGISTER.md](docs/DOCUMENT-REGISTER.md)。
- 范围或架构决策变更时，沿依赖链同步更新下游设计、契约、计划与验证记录。

---

## 6. 新增模块

1. 在[设计索引](docs/design/README.md)登记模块、形态与状态。
2. 使用[模块设计模板](docs/templates/design-template.md)编写详细设计并核验目标 DSH 接口。
3. 设计准入通过后再创建 `package.json`（声明 `engines.dsh`、`private: true` 与真实有效的 `test` 脚本）。`services/market-index` 仅保留只读校验器，不建服务或独立清单（见 issue #12）。
4. 补齐实现与包内测试后，再更新对应模块 README 状态并写明能力边界与未验项。未建清单前不预建无测试的空壳代码。

---

## 7. 检查命令

以下为全团队通用的离线检查与测试入口（完整脚本定义以 [package.json](package.json) 为准，分层策略见[开发约定](docs/engineering/development-conventions.md)）：

| 命令 | 验证范围 |
|---|---|
| `pnpm check` | 运行全部静态检查器、本地 changelog PR 预检与 Node 自动发现的单元测试（提交前必跑） |
| `pnpm pr:check` | PR 创建/更新后本地预检：changelog 碎片、当前 PR head 与本地 HEAD 一致、正文独立行 Issue 引用有效（需 `gh`） |
| `pnpm check:docs` | 校验文档元数据、编号唯一性、本地链接与锚点、表格及问询序列 |
| `pnpm docs:catalog` | 只读输出按编号排序的文档清单 |
| `pnpm check:skills-manager` | 比对技能管理器生成物与源码并执行类型检查 |
| `pnpm check:repo` | 校验工程结构、根目录入口面、工作区、模块状态、工作流权限、敏感信息与包体闭包 |
| `pnpm check:tarballs` | 核对各包 `npm pack --dry-run` 实际内容与权限位声明 |
| `pnpm check:version` | 校验正文基线版本与 [.dsh-version](.dsh-version) 一致且代码无硬编码版本 |
| `pnpm check:changelog` | 校验 `CHANGELOG.md` 格式及 `changelog.d/` 下全部变更碎片 |
| `pnpm check:pr` | 按 `origin/main` 的 merge-base 至当前工作区（含未提交与未跟踪文件）的差异预检 changelog 碎片；`no-changelog` 通过 `CHANGELOG_PR_LABELS` 传入 |
| `pnpm changelog:add` | 按规范在 `changelog.d/` 创建单 PR 变更碎片文件 |
| `pnpm test:unit` | 运行 `node --test --test-timeout=120000` 自动发现的全部单元测试 |
| `node --test packages/forge-core-iam/test/*.test.mjs packages/forge-core-credentials-keychain/test/*.test.mjs` | 单独验证 IAM 与凭据存储包 |
| `node --test packages/forge-plugin-market/test/*.test.mjs` | 单独验证市场插件逻辑、契约与本地安装链路 |
| `node --test services/market-index/test/*.test.mjs` | 单独验证市场索引校验器 |
| `node scripts/run-ci-platform.mjs --suite macos-arm64` | 在 Apple Silicon（macOS）开发机上按锁定 Node 版本验证凭据、IAM 回调与离线安装 |
| `node scripts/sensitive-scan/verify.mjs --base <rev> --head <rev>` | 使用团队公钥验证敏感扫描 attestation（私钥与真实规则不上远端） |
| `node scripts/env-contract.mjs report` | 列出声明的发布配置键、类别、是否必填、发布配置文档是否携带与每个键的说明，末尾是桌面扩展登记表，并说明 `deploy/build.json` 的 `build.desktopExtensions` 可以列出哪些插件目录；管理员录入与改声明时对照它 |
| `node scripts/env-contract.mjs template [--required]` | 输出发布配置文档的骨架：每个可携带的键一行，必填的三个键标 `<required>`；只有路径，不含取值 |
| `node scripts/env-contract.mjs schema` | 输出发布配置文档形状的 JSON Schema，入库为 `docs/contracts/release-config.schema.json`：每个可携带的键在它的路径上并带说明，必填的键在 `required` 里。改声明后用 `> docs/contracts/release-config.schema.json` 重新生成，用例核对入库文件与输出一致；管理员在文档里写 `$schema` 指向它的一份副本，编辑器即补全键名并标出不合形状的写法 |
| `node scripts/env-contract.mjs validate <file>` | 用构建自己的规则核对一份发布配置文档，只输出键的数量与被拒绝的路径；随包范围读所在检出的 `deploy/build.json`。保存为 Secret 之前运行 |
| `node scripts/env-contract.mjs stage --output <file>` | 供 `release-bundle` 工作流的暂存步骤使用：读 Secret、校验、登记遮盖并写出 `0600` 文件，随包范围读所在检出的 `deploy/build.json`；规则见[CI 环境变量规范](docs/engineering/env-and-private-config-conventions.md) |

> [!TIP]
> 修改检查器自身规则时，需同时补充正反向测试用例，避免规则失效。

### 7.1 GitHub Actions

使用 `gh pr checks <PR号> --required` 可查看 PR 的必需检查状态（[判定约定](docs/engineering/development-conventions.md#6-检查与-ci)）：

- **主检查流（[repository checks](.github/workflows/check.yml)）**：在 PR、`main`/`v*` 推送、合并队列及手动触发时运行。分类作业在检出前拒绝 fork PR；纯白名单文档改动走轻量静态检查，代码/配置改动运行 Ubuntu 24.04 双分片与 Linux/Windows 平台校验（仅授予 `contents: read`，Actions 固定完整提交 SHA，Docker 镜像固定 `sha256` digest）。
- **可选平台兼容性检查**：
  - macOS：在同仓 PR 添加 `ci:macos` 标签，或手动触发 [check-macos.yml](.github/workflows/check-macos.yml)（新提交复测需重贴标签或手动重跑）。
  - 银河麒麟（Kylin）：从 Actions 手动触发 [check-kylin.yml](.github/workflows/check-kylin.yml)（可选 `x64`/`arm64`）。Windows 只验证 x64，Windows ARM64 不受支持。
- **敏感扫描与 Issue 校验（[sensitive-attestation](.github/workflows/sensitive-attestation.yml)）**：以 `pull_request_target` 从目标基线校验 PR 正文 Issue 关联与团队公钥签名。注意独立 `sensitive-attestation-verify` 暂不支持 `merge_group`，启用合并队列前须确保其验证路径就绪。
- **审查状态标签（[pr-review-labels.yml](.github/workflows/pr-review-labels.yml)）**：日常以 GitHub 原生审查状态为准；需同步展示标签时可从默认分支手动触发。
- **发版构建（[release-bundle.yml](.github/workflows/release-bundle.yml)）**：在推送 `v*` tag 时与全量检查在同一提交上执行；构建产物需经过对应目标平台实机验收。
- **发版 runner 恢复（[release-runner-recovery.yml](.github/workflows/release-runner-recovery.yml)）**：默认分支监听 `release-bundle` 完成事件，且只接受同仓、来源名以 `v` 开头的 `push`/`workflow_dispatch` 运行；仅对 runner 从未分配的 cancelled 作业，在 `run_attempt` 为 1 或 2 时退避后于原 run ID 重跑该作业及依赖作业，最多追加到第 3 次尝试。真实构建或校验失败不会自动重跑。

---

## 8. 安全

严禁提交任何令牌、私钥、证书、真实用户数据或生产配置。发现疑似凭据泄露时立即停止操作并按 [SECURITY.md](SECURITY.md) 流程处置，不在 Issue 或公开频道扩散。

---

## 9. 评审

人工评审重点核查：设计一致性、失败模式与恢复、权限边界、负向测试覆盖，以及文档编号与链接的有效性；未经真实环境验证的接口或能力须如实标注为待验。

### 9.1 OCR PR 自动评审

[OCR 工作流](.github/workflows/ocr-pr-review.yml)通过向同仓非草稿 PR 添加 `ocr:review` 标签按需触发（推送新提交后需重新贴标复测）。

- **Secrets 配置**：在仓库 Actions Secrets 配置 `OCR_LLM_URL`、`OCR_LLM_TOKEN`、`OCR_LLM_MODEL`（Anthropic 兼容端点另设 `OCR_LLM_USE_ANTHROPIC=true`）。
- **常用 Variables**：`OCR_ENABLED`（默认 `true`）、`OCR_CONCURRENCY`（`4`）、`OCR_NO_PLAN`（`1`）、`OCR_MAX_TOKENS_BUDGET`（`2000000`）、`OCR_EXCLUDES`（`__DEFAULT__`）、`OCR_OUTPUT_LANGUAGE`（`中文`）、`OCR_RUN_PREVIEW`（`1`）。

### 9.2 洛神 PR 自动评审

[洛神工作流](.github/workflows/pr-agent.yml)基于固定的 PR-Agent v0.51.0 镜像加载默认分支的 [仓库审查配置](.pr_agent.toml)，在同仓非草稿 PR 上运行自动评审。评审按原生提供方前缀路由：`opencode_go/<model>` 使用 `OPENCODE_GO_API_KEY` 与探活确认的 `OPENCODE_GO_API_BASE`，`openai/<model>` 使用 `OPENAI_API_KEY`。两家都完成探活后择一为主、另一家为同轮备用，只有健康且已配置的提供方能进入运行。

- **评审超时**。OpenCode Go 正式评审的每次模型请求首轮上限为 240 秒，超时后同模型重试一次，最多等待 60 秒。再次失败时由 PR-Agent 调用已配置的备用模型。评审作业总时限为 10 分钟。
- **启用与开关**：在 Actions Secrets 配置 `OPENAI_API_KEY` 和/或 `OPENCODE_GO_API_KEY`，并在 Actions Variables 按需配置（除 `PR_AGENT_ENABLED` 外默认均关闭）：

  | Actions Variable | 作用 |
  |---|---|
  | `PR_AGENT_ENABLED` | 设为 `true` 启用同仓非草稿 PR 自动评审与斜杠命令 |
  | `PR_AGENT_PROVIDER_ORDER` | `opencode_go,openai`（默认）或 `openai,opencode_go`，决定健康提供方的主备顺序 |
  | `PR_AGENT_OPENCODE_MODEL` / `PR_AGENT_OPENCODE_BASE` | 覆盖 OpenCode Go 模型或网关地址；仅在配置了该提供方的密钥时生效 |
  | `PR_AGENT_AUTO_APPROVE` | 设为 `true` 允许专用 GitHub App 对符合全量门禁的 PR 提交 `APPROVE` |
  | `PR_AGENT_EXPANDED_APPROVAL` | 设为 `true` 扩展批准范围至经核验的增量、少于 4 条 P2 及常规删改/资源 |
  | `PR_AGENT_EVIDENCE_REPLIES` | 设为 `true` 允许在确认增量基线后对未决 P0/P1 线程回复修复证据 |
  | `PR_AGENT_PAUSE_COMMANDS` | 设为 `true` 启用 `/review pause` 与 `/review resume`（需预建 `luoshen:pause` 标签） |

- **常用斜杠命令**：
  - `/review`（全量或增量复查）、`/describe` 或 `/describe_pr`（生成摘要）、`/ask`（针对变更提问，支持截图引用）。
  - `/review pause` / `/review resume`：维护者（`write`/`maintain`/`admin`）或授权作者控制自动评审暂停/恢复。
  - `/request-changes P1 <head SHA> <base SHA> <target branch>`：维护者确认 P0/P1 后代发 GitHub `Request changes`（无需模型调用）。
- **评审与人审门禁**：
  - 发现按 P0/P1/P2/P3 分级（单轮合并上限 10 条），P0/P1 锚定差异行发布并按标记去重；模型返回后工作流会二次校验 PR 头提交与目标分支（状态机与重试细节见 [pr-agent.yml](.github/workflows/pr-agent.yml) 与[优化方案](docs/plans/2026-12-01-luoshen-pr-agent-optimization-plan.md)）。
  - 覆盖证明由同一次运行的结构化输出（`review`）和持久评论绑定：Python 入口只解析本次新增的输出行，确认评论发布成功且评审版本未变化后才写出 v3 证明；缺证、输出不一致或发布未确认时只记录有界原因且不产生批准依据。自动批准仅消费该证明与 `validate` 的复核结果，上游确定性合入建议不作为批准凭据。
  - 专用 App 的 `APPROVE` 仅供辅助参考，合入 `main` 仍强制要求 `.github/CODEOWNERS`（单条全路径 `*` 规则）中的代码所有者人工批准；工作流、CODEOWNERS、评审配置、验签脚本、锁文件、Git 属性与凭据等敏感路径一律交真人评审。当主分支推进或保护规则变更时，清理任务会自动复核并撤回不再满足条件的 App 批准。

#### 自动批准配置与验收

仅需为仓库启用 `PR_AGENT_AUTO_APPROVE` 时，由仓库管理员按以下最小步骤配置并验收：

1. 注册专用私有 GitHub App（关闭 webhook），授予 `Pull requests: Read and write` 与 `Administration: Read-only`，仅安装到本仓库。
2. 创建仅允许 `main` 分支部署的 `luoshen-approval` Actions 环境，将私钥存入 Secret `PR_AGENT_APPROVAL_APP_PRIVATE_KEY`。
3. 在 Actions Variables 配置 `PR_AGENT_APPROVAL_APP_CLIENT_ID`、`PR_AGENT_APPROVAL_EXPECTED_APP_SLUG`（裸 slug，不含 `[bot]`）与 `PR_AGENT_HUMAN_CODEOWNERS`（逗号分隔的代码所有者登录名，不含 `@`）。
4. 在隔离分支验证门禁计票：确认仅有 App 批准时 `reviewDecision=REVIEW_REQUIRED` 且 `mergeStateStatus=BLOCKED`，另一名具有写权限的协作者批准后转为 `APPROVED`（验证后恢复隔离分支规则再开启 `PR_AGENT_AUTO_APPROVE=true`）。可通过 GraphQL 查询核对 `reviews` 与 `reviewDecision`：

   ```sh
   gh api graphql -f query='
     query($owner: String!, $repo: String!, $pr: Int!) {
       repository(owner: $owner, name: $repo) {
         pullRequest(number: $pr) {
           reviewDecision mergeStateStatus
           reviews(first: 100) { nodes { id state author { login __typename } commit { oid } } }
         }
       }
     }' -f owner=OWNER -f repo=REPO -F pr=123 --jq '.data.repository.pullRequest'
   ```

5. 使用带 `[skip ci]` 的小型同仓测试 PR 改投 `main` 触发 `/review` 验证 `APPROVED` 与真人审批门禁，改回隔离分支触发清理验证 `DISMISSED` 后关闭测试 PR（详见[上线验收与待确认](docs/plans/2026-12-01-luoshen-pr-agent-optimization-plan.md#72-远端验收与待确认)）。

## 10. 项目组成员

下表列出仓库协作者与分工，账号为 GitHub 登录名，称呼采用姓氏加名字拼音首字母简写。成员或分工变动时同步更新本表。

| GitHub | 称呼 | 分工 |
|---|---|---|
| @hrygo | Huang FH | 项目负责人 |
| @miniceM | Ma Z | 核心开发、评审 |
| @flyyang | Yang PF | 小原桌面壳完善 |
| @wangdonghello | Wang D | 研发工具（Gitee / DevOps） |
| @lchqq | Liu CH | IAM / DevOps 验收 |
| @lizhou0 | Li Z | 技能管理 |
| @xiaolin777 | Chen YL | IAM（收口、UserInfo 等） |
| @MapleLoop1013 | Shao YF | 专家智能体 |
| @wozaizhe55 | Yu YR | 记忆与知识库 |
| @mason-Wang | Wang MX | 移动端打通、IM/聊天 |
| @WeiHuiTu | Tu WH | API 治理、MCP Server |
| @Nigtunt | Yu HQ | Gitee、CLI |
| @xudagongzi | Xu ZL | 云文档接入 |
| @seliyaHuang | Huang XY | AIHub |
