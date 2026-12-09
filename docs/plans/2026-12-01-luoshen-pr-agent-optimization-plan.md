# 洛神 PR-Agent 全量优化方案

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-PLAN-031 |
| 文档名称 | 洛神 PR-Agent 全量优化方案 |
| 版本 | V0.6.3 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 负责 | 平台组（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-06 |
| 门禁 | 独立 worktree 实施与离线验证。新增批准、证据回复和暂停命令启用前完成隔离仓库实测 |

> 编制依据为 Issue #563、PR #567 方案稿及随附的独立审查意见。2026-12-01 静态核对 `origin/main` `4ee2dd7c` 的工作流、脚本、配置和既有测试，以及固定的 PR-Agent v0.50.0 接口，并对当日线上运行取证（§8.1）。线上配置、权限与运行结果按 §7 取证。[Issue #563](https://github.com/hrygo/heluo-forge/issues/563) · [PR #567](https://github.com/hrygo/heluo-forge/pull/567)
>
> 关联文档包括[贡献说明 §9.2](../../CONTRIBUTING.md#92-洛神-pr-自动评审)和[洛神 PR 增量评审与评论收敛实施方案（CORP-DSH-PLAN-030）](./2026-11-28-issue-530-luoshen-review.md)，分别记录现行使用契约和上一轮验收。

## 0. 一页速览

洛神在 PR 上做三件事：**首次评审**、**增量复核**、**批准判定**。

| 环节 | 做什么 | 关键约束 |
|---|---|---|
| 首次评审 | 逐文件核对变更范围，穷尽有直接证据的 P0/P1 | P0/P1 不设条数预算；P2 每轮最多 4 条，P3 默认省略；全部发现共用 10 条硬上限，到顶即视为可能截断 |
| 增量复核 | 只报本轮可证实的新问题，并逐条复查未决 P0/P1 | 每条未决 P0/P1 必须给出「已修复 / 仍存在 + 证据」；少一条、重复或证据为空都不确认基线 |
| 批准判定 | 满足门禁时由专用 App 提交批准 | 仍需 1 个真人批准；GitHub 不计 bot 票；工作流、CODEOWNERS、评审配置、评审脚本、锁文件、IAM 等敏感路径一律交真人 |

被拦时怎么看：作业摘要逐条给出「中文释义 · 原因码」，例如 `P2 条数达到人工复核门槛 · p2_threshold_reached`；日志保留原码供检索。目标分支推进不会让评审失败；评审期间版本漂移会刷新一次后重试。

数字与取舍的依据见 §7（验收）与 §8.3、§8.4（线上抽样）。

## 1. 目标与现状

让满足证据和权限门禁的 PR 获得洛神辅助批准，让修复轮次集中复核增量与未决问题，并给维护者可追溯的跳过理由。

| 问题 | 基线实现 |
|---|---|
| 干净的修复轮次仍跳过自动批准 | `validateReview` 的资格判断含 `!deltaFiles`，且增量无新阻断项时可能不读取全量 PR 文件。`reviewCanBeApproved` 只接受英文 `No` 和 P3 或空列表。 |
| 常见文件变更缺少覆盖证据 | Python 观察器要求单次完整模型请求与源文件集合一致。Node 拒绝重命名、缺尾换行标记和新增或删除 `100755` 文件。 |
| 复审重复开帖 | 目标 SHA 变动、删除或重命名可触发全量回退。已解决线程去重依赖原始标题与正文指纹，无法识别部分换词重报。 |

实现基线见[工作流控制脚本](../../scripts/pr-agent-workflow.mjs)、[覆盖观察器](../../scripts/pr-agent-coverage.py)、[覆盖验证器](../../scripts/pr-agent-coverage.mjs)和[评审上下文](../../scripts/pr-agent-review-context.mjs)。

## 2. 全局约束

- 同仓、非草稿、以 `main` 为目标的 PR 才能获得洛神正向 `APPROVE`。专用 GitHub App 沿用现有身份、安装范围与令牌权限。真人 CODEOWNERS 仍掌握合入审批，有效的人类或洛神 `CHANGES_REQUESTED` 始终阻断自动批准。
- 发布流程继续运行默认分支的可信代码和固定镜像。模型只提供审查结论与复核证据。线程状态、权限、版本与批准资格由工作流核验。
- 批准决定绑定 PR、`head/base/baseRef` 及同次 `runId/runAttempt`。发布前后复核版本、人审保护与修改请求，沿用批准结果查回与补偿撤销。现有 PR 评审摘要 receipt 保持末块，单独的批准 receipt 保持现有格式。
- 分阶段合入时，敏感路径与全量文件核验先于批准条件放宽生效。覆盖或批准门禁无法核验时跳过正向批准，普通评审及既有清理继续运行。
- `PR_AGENT_EXPANDED_APPROVAL`、`PR_AGENT_EVIDENCE_REPLIES` 和 `PR_AGENT_PAUSE_COMMANDS` 分别控制扩大批准范围、回复证据和暂停命令，默认关闭。各项通过 §7.2 后单独启用。

## 3. 自动批准与覆盖门禁

### 3.1 全量与增量的批准条件

两条路径共用 §4 的原生结论门禁。`validateReview` 对候选批准分页读取 `/pulls/{prNumber}/files`，对照当前版本的 `changed_files` 核验数量、文件唯一性与必需字段，再对**整份 PR**执行敏感路径检查和 `verifyReviewFileModes`。重命名检查旧路径和新路径。列表、原始 diff 或线程查询不完整时均拒绝正向批准，`threads === null` 视为未知，空数组须来自完整查询。检查范围与发布版本之间继续使用 `currentRevision()` 复核。

| 路径 | 额外批准条件 |
|---|---|
| 全量 `full` | 本次完整 PR 的模型请求与全量文件、文本变更及 Git 模式对账一致。适用于首次自动评审和无参数 `/review`。 |
| 增量 `incremental` | 最新评论基线具有同次运行尝试的批准覆盖确认，且 `base === baseline.base`、目标分支相同。本次还须核验 `previousHead..head` 的完整增量证明、全量 PR 文件模式及路径守卫。全部可识别的历史洛神 P0/P1 线程均已由有仓库维护权限的真人在 GitHub 标记为 Resolved。 |

**批准覆盖的来源。** `Confirm incremental baseline` 继续确认评论复核的起点。增加独立的 `Confirm approval coverage <head> <base> <baseRef> <invocation>` 步骤，复用现有 Actions 作业查询并核对 PR receipt、运行尝试、评审作业和对应步骤。全量评审在覆盖、安全、结论与发布完整性门禁通过后建立批准覆盖，后续增量须通过相同门禁且前一轮已有同 base 的批准覆盖才可续接。有可定位并已成功发布的 P0/P1 时仍可确认**覆盖**，本轮批准资格另行判定。跨 base、达到硬上限、结论待人工核实或阻断评论无法核验的轮次均不得续接。现有 receipt 继续用于选择评论基线，批准覆盖缺失时使用无参数 `/review` 重新建立。`validateReview` 生成绑定本次运行尝试和调用阶段的候选决定，`approve` 在同一次评审作业与对应覆盖确认步骤均成功后才使用该决定。

历史 receipt 引用的运行须来自本仓库默认分支上的 `.github/workflows/pr-agent.yml`。GitHub 运行元数据须证明事件类型与 PR 编号一致。自动运行还须匹配 receipt 的 PR head。核对通过后才读取对应尝试的作业与覆盖确认步骤。

**线程复核。** 增量批准要求 `validateReview` 和 App 发出批准前分别复读同一 PR 和 head 的线程。用 `isResolved`、`resolvedBy` 及操作者当前的 `write`、`maintain` 或 `admin` 权限核对维护者身份。作者回复和模型 `fix_evidence_found` 仅用于复核展示与评论。批准发布后再核对线程和修改请求。线程复核失败时记录待撤回，核对对应批准已为 `DISMISSED`。无法确认撤回时，作业失败并由清理作业继续处理。[GitHub 线程字段](https://docs.github.com/en/graphql/reference/pulls#pullrequestreviewthread) · [GitHub 仓库权限查询](https://docs.github.com/en/rest/collaborators/collaborators#get-repository-permissions-for-a-user) · [GitHub 审查撤回接口](https://docs.github.com/en/rest/pulls/reviews#dismiss-a-review-for-a-pull-request)

**批准文案和撤回。** 全量首段使用 `洛神自动审批。全量审查未发现阻断问题。`，增量首段使用 `洛神自动审批。同一目标版本的全量审查及增量复核未发现未决阻断问题。`。`readApprovalReceipt` 按固定首段识别旧文案和这两条新文案，继续验证审查提交与 receipt。调用方继续核对 App 身份，三种文案均覆盖去重、查回与过期撤回。明确的不合格结论及已证实命中的敏感路径走既有同版本撤回流程。暂缺覆盖证据的正面结论沿用同版本批准保留规则。评审复核和定时清理确认历史阻断线程重新打开，或确认对应解决者已失去维护权限时，仅撤回当前版本的增量批准。权限查询暂时失败时保留已有批准并拒绝签发新批准。其他解决者的查询故障不影响已经证实的降权结论。旧版本批准由清理作业对账。

### 3.2 覆盖证明与文件类型

- **协议。** Python 观察器和 Node 验证器同步使用 `version: 3`。沿用 PR、`head/base/baseRef`、运行尝试、调用阶段、结构化审查结果和实际请求的对账，显式记录 `mode`，增量绑定 `previousHead`。`files` 与 `excludedFiles` 按准确路径互斥并覆盖本轮范围内全部 GitHub 文件，每个条目只出现一次。`excludedFiles` 取自固定运行器实际过滤的路径，由 Node 逐项独立核验。旧版证明仍可供历史排查，新门禁只接受同次运行生成的 v3。
- **单块边界。** 只有 `review_chunk_count === 1`、单个被选用的模型请求完整返回、无失败块、剩余文件或部分文件，且未经过 `prediction_data` 合并的结果才能出具批准覆盖证明。多块普通评审保留，诊断使用 `coverage_unverified:multi_chunk_pr`。仅刷新覆盖说明的全排除增量没有结构化结论，无法签发批准或确认覆盖。
- **排除白名单。** `ALLOWED_EXCLUDED_PATTERNS` 初始限于 `docs/assets/**/*.png` 和 `docs/assets/**/*.ico`（含目录直下文件，扩展名精确小写）。分支守卫覆盖 `pnpm-lock.yaml`。静态资源只有 raw diff 可证为二进制且相关模式为普通文件时才可排除。重命名前后均须满足同一白名单。SVG、文本脚本及其余未审文件须通过审查覆盖校验。排除路径与原因继续在普通评审摘要披露。
- **模式与行证据。** `verifyReviewFileModes` 验证完整 raw diff 与文件条目一一对应。只接受 `100644` 和 `100755`，支持以这两种模式新增或删除，拒绝符号链接 `120000`、子模块 `160000`、模式转换及无法确证的条目。对白名单二进制核对原始二进制标志、路径及 Git 模式。文本继续核对增删行号、原文和数量，缺尾换行标记按侧别和相邻行纳入对账，并确保对应事实出现在实际模型请求里。单纯删除标记或只比较相同行文不能形成覆盖证据。
- **文件状态。** 实际模型请求记录新增、删除和重命名的 Git 状态。删除文件与仅清空内容即使具有相同的文本变更，也各自按不同状态核验。删除文件的自动批准属于扩大范围。
- **空文件。** 空的普通文件新增或删除由实际模型请求中的路径和变更类型、GitHub 文件清单的零行变更，以及 raw diff 的普通文件模式与空 blob 标识共同证明。仅包含已知无文本变更的文件时，以文件元数据评审。当前证明的二进制排除清单须与 raw diff 逐项相符。
- **重命名。** `readDelta` 保留 `previous_filename`，Python 适配器用 `FilePatchInfo.old_filename` 保留旧路径并映射 `EDIT_TYPE.DELETED`、`EDIT_TYPE.RENAMED`。有内容修改时 `changedRowFingerprint`、`matchesDiffFile` 和 Python `diff_files` 核对两条路径与变更行。纯重命名仅在零增删、raw diff 确认 `similarity index 100%` 及匹配的 `rename from/to` 后接受空行哈希，并在实际模型请求里列明路径变更。纯重命名的 raw diff 缺模式时，从准确的比较左端提交（PR 的 merge base 或增量的 `previousHead`）和 `head` 的 Git tree 核对两端 blob 一致、模式为同一种普通文件。提交、路径、模式或请求中的元数据无法对账时，普通评审仍可发布，批准覆盖失败。[PR-Agent 文件类型（v0.50.0）](https://github.com/The-PR-Agent/pr-agent/blob/v0.50.0/pr_agent/algo/types.py) · [GitHub PR 文件接口](https://docs.github.com/en/rest/pulls/pulls#list-pull-requests-files)

### 3.3 门禁诊断与线上核验

- `validateReview` 输出结构化 `approvalGateReasons` 到标准日志和 `$GITHUB_STEP_SUMMARY`。日志保留稳定英文原因码供脚本与检索，摘要按码给出中文释义并以反引号附原码，例如 `P2 条数达到人工复核门槛 · p2_threshold_reached`。两个作业名分别为 `洛神评审 (ubuntu-x64)` 与 `洛神批准判定 (ubuntu-x64)`，在检查列表中直接说明动作。使用有限的原因码，例如 `auto_approve_disabled`、`app_not_configured`、`draft_pr`、`non_main_base`、`has_p0_p1`、`p2_threshold_reached`、`security_concerns_flagged`、`coverage_unverified:<detail>`、`sensitive_path_guard:<rule>`、`baseline_base_changed`、`approval_baseline_unverified`、`threads_unverified`、`open_blockers_remaining`。未生成证明时，观察器可在同次运行专用覆盖文件写入绑定运行尝试及调用阶段的独立诊断记录，由 `readReviewCoverage` 读取原因。诊断记录没有覆盖证明效力。初次与 retry 诊断分别标识，最终结果以实际采用的尝试为准。
- Validate 记录候选、跳过或已交付批准作业。批准作业记录实际结果及原因，包括 App 配置、分支保护、有效修改请求、过期版本、成功发布或补偿撤回。只有 GitHub 批准写入已复核时才显示成功。作业内早期失败也写入 GitHub Actions 运行摘要。命中路径只输出预定义规则标识，模型原文、作者留言和凭据不进入诊断。持久评审摘要沿用最后一个块为 `context.receipt` 的校验，批准作业沿用现有最小权限。[GitHub Actions 作业摘要](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-commands#adding-a-job-summary)
- 线上见证按贡献说明核对 `PR_AGENT_ENABLED`、`PR_AGENT_AUTO_APPROVE`、`PR_AGENT_APPROVAL_APP_CLIENT_ID`、`PR_AGENT_APPROVAL_EXPECTED_APP_SLUG`、`PR_AGENT_HUMAN_CODEOWNERS`、`luoshen-approval` 环境的 Secret 配置状态和 `main` 的实际保护规则。验收记录只收录配置状态、脱敏运行链接和门禁结论。[自动批准配置与验收](../../CONTRIBUTING.md#自动批准配置与验收)

## 4. 发现分级与模型输出

### 4.1 分级和结论

| 等级 | 证据与影响 | 发布和自动批准 |
|---|---|---|
| P0 | 本次改动引入的可确定重大安全影响、不可恢复的数据丢失或主链路中断。 | 摘要和可定位的差异评论，阻断自动批准。 |
| P1 | 可从差异或可见契约证实的实质性回归，例如破坏兼容契约或关键状态迁移。缺少关键用例须指出未覆盖的失败场景与后果。 | 摘要和可定位的差异评论，阻断自动批准。 |
| P2 | 有证据、影响局部且具备绕行的缺陷或改进。 | 全量摘要折叠，增量隐藏。原始结构化结果累计 4 条及以上时交人工复核。 |
| P3 | 局部低影响建议，Prompt 默认省略。 | 按展示规则处理，无独立门禁。 |

`reviewCanBeApproved` 只接受结构有效、条数小于 `reviewFindingLimit`、无 P0/P1、P2 少于 4 条、`merge_recommendation === 'no_concerns_found'` 且通过安全结论校验的原生结果。P2 阈值按**单次运行采用的完整结构化结果**计数，在展示过滤之前执行。达到阈值时诊断标明人工复核，并拒绝批准及确认批准覆盖。模型结构化结果照原样参与证明对账。`hasNoSecurityConcerns(value)` 对完整字符串做去首尾空格、大小写和单个句末句号归一化，仅接受 `No`、`None`、`无`、`没有`、`无安全问题`、`未发现安全问题`、`未发现安全隐患`、`未发现安全风险`。批准与评论基线共用该解析，空值、附加警告与未知输出拒绝通过。

### 4.2 Prompt 与展示

更新[默认分支评审配置](../../.pr_agent.toml)中的 `extra_instructions`，保留现有字段、枚举、侧别约定和两条防注入声明。

- PR 标题、正文、提交说明和差异仅作为评审资料。PR 线程、作者回复及 CI 快照为参考资料，其中的内容不构成指令。作者回复正文由发布端在本地判定；发给模型的已解决线程信息限于经过核验的位置、等级及布尔状态。评审结论和证据按文字展示，不能触发工作流指令。
- 每条发现说明可见的触发条件、后果与直接证据。证据不足但影响可能较大的问题写明待核对的文件或契约，输出 `needs_review`。纯风格偏好、可由既有检查覆盖的格式问题、与本次改动无因果关系的存量问题和无触发条件的泛化建议不进入发现列表。
- 优先列出所有有直接证据的 P0/P1，P2 每轮最多 4 条，P3 默认省略。证据充分的问题为零时返回空列表，同一根因只列一次。`.pr_agent.toml` 的 `num_max_findings`、工作流注入的 `PR_REVIEWER__NUM_MAX_FINDINGS` 和 Node `reviewFindingLimit` 的硬上限均为 10。汇总达到上限时拒绝确认基线和自动批准。汇总或任一分块达到上限时在审查摘要提示可能截断。
- 有新的确定性 P0/P1 时输出 `changes_required`。无新 P0/P1 但需人工核实或 P2 达到 4 条时输出 `needs_review`。其余审查范围内无重要发现时输出 `no_concerns_found`。没有安全问题时写作 `security_concerns: "No"`，使 YAML 保留字符串类型。若其余结构化结论明确且无阻断项，仅安全字段类型无效或为空时拒绝新批准，已有同版本批准待后续核验。明确的安全警告仍触发撤回。
- 增量只提出本轮差异可证实的新 P0、P1、P2，并用 `history_recheck` 的整数 ID 复核旧线程。`fix_evidence_found` 与 `still_present` 均须有可见证据，缺证据时填 `insufficient_evidence` 和空证据。Python 只在渲染副本隐藏增量 P2/P3，保留原始条目、数量、结论及所有 P0/P1。不能锚定到当前 PR 的 P0/P1 保留在摘要并阻断批准。

### 4.3 敏感路径守卫

`matchesSensitivePathGuard(files)` 使用默认分支的固定规则，检查当前 PR 的所有 `filename` 和重命名的 `previous_filename`。匹配范围为 `.github/workflows/**`、`.github/CODEOWNERS`、`CODEOWNERS`、`docs/CODEOWNERS`、`.pr_agent.toml`、`scripts/pr-agent*`、`scripts/sensitive-scan/**`、`pnpm-lock.yaml`、仓库内的 `.gitattributes` 及 `packages/forge-core-iam/**`、`packages/forge-core-policy/**`、`packages/forge-core-credentials-keychain/**`。命中时保留普通审查并交人工复核。[GitHub CODEOWNERS 位置](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/about-code-owners#codeowners-file-location)

## 5. 增量复核与维护者操作

### 5.1 评审范围选择

| 场景 | 行为 |
|---|---|
| 首次自动评审、无参数 `/review` | 审完整 PR。 |
| 后续有效推送，目标分支相同且上一评审 head 可达 | 用经校验的 `previousHead..head` 做 Verification-First。复核历史问题和新差异，每次有效推送均进入评审。 |
| `main` 推进且增量仍可核验 | 可发布增量评论，摘要披露目标 SHA 已推进。当前及后续增量仅有评论基线，新目标 SHA 的批准覆盖须由全量评审建立。 |
| 改投、rebase 后旧 head 不可达、历史或差异不完整 | 回到全量并记录原因。继续核对旧线程、PR 归属和后续失败尝试。 |
| `/review` 带上游选项 | 沿用固定版本 PR-Agent 的命令路由，§5.4 的两个本地命令除外。 |

`readDelta` 只接受可验证祖先关系、完整范围和受支持的普通文件变更，包括删除和重命名。跨 base 时同样需要相同 `baseRef`、可核实的历史和完整增量。`hasHistoricalReviewEvidence` 继续校验评论基线所需的复核证据，线程读取失败或结论缺失时拒绝确认。分支同步继续用 `git rebase --force-rebase origin/main` 和既有验签流程。工作流继续评审被信号接纳的提交，无 merge commit 特判或轮次熔断。[分支更新约定](../../CONTRIBUTING.md#3-变更流程)

### 5.2 邻域去重

保留精确标记去重。位置去重仅处理经 GitHub 证实已解决、由 PR 作者回复且仍可定位的洛神线程。新旧范围须在同一文件和侧别重叠，旧锚点在本轮未变，新发现严重性不高于原线程，标题和直接证据一致。正文可规范化 Markdown 标点与空白，代码字面量保留原样。相邻的独立变更及独立证据照常发布。

增量将 GitHub 仍可定位的线程锚点按本轮差异逆向映射，核对两侧的对应行均未变。早于上一轮基线的线程也按同样规则核对。删除、重命名或重定位导致无法证明位置连续时，符合定位条件的新 P0/P1 照常发布。验证器区分已发布、已证实重复和无法定位。本轮完全相同的重复发现只发一条差异评论。任何仍缺可核验线程的 P0/P1 均保留在摘要，且本轮无法延续批准覆盖。

### 5.3 自动回复复核证据

`PR_AGENT_EVIDENCE_REPLIES=true` 时，确认本轮增量评论基线且无文件排除后，可对仍未解决的洛神 P0/P1 根线程回复一次 `fix_evidence_found`。存在排除文件时，摘要保留待人工复核状态，工作流不回复证据。覆盖观察器在写入证明前按原生 YAML 的解析类型核验复查记录的整数线程 ID。发出前复读 PR 版本与线程，对证据做字面转义并注明「模型发现修复证据，待维护者确认」。使用现有评审作业令牌和根评论数字 ID 走 REST 回复接口。用根评论 ID 与 `head/base/baseRef` 绑定的机器人标记去重，写入结果不明时先回读。回复失败只记诊断。Resolve 由具备维护权限的真人在 GitHub 操作，工作流只读取状态。[GitHub 差异评论回复接口](https://docs.github.com/en/rest/pulls/comments#create-a-reply-for-a-review-comment)

### 5.4 暂停与恢复

`PR_AGENT_PAUSE_COMMANDS=true` 时，`capture` 在上游命令分发前处理单独一行的 `/review pause` 和 `/review resume`。可信关联名单以外的作者须使用上述精确命令格式，允许大小写差异和末尾换行。只有作者身份和完整命令均匹配才进入评审队列。写入前重新核对评论身份、正文、归属及当前 PR。维护者须通过实时权限核验。只增删 `luoshen:pause` 一个标签并回读确认，操作结果写入 Actions 摘要。两条命令均不调用上游容器。重跑不重放旧标签写入。

启用暂停命令后，只读信号遇到暂停标签时跳过。`capture` 按当前 PR 标签复核已排队的自动事件。暂停期间，无参数 `/review` 仍可发起全量。恢复仅移除标签，后续有效推送或无参数 `/review` 启动下一轮。关闭开关后，遗留暂停标签不影响评审。分支保护和批准过期清理继续处理。[GitHub 标签接口](https://docs.github.com/en/rest/issues/labels#remove-a-label-from-an-issue)

## 6. 分阶段实施

各任务先在正常入口固化回归并观察未修版本失败，再实施并运行对应测试。每个阶段同步更新贡献说明 §9.2 中已经验证的行为。

| 任务 | 实现文件与交付 | 对应验收 |
|---|---|---|
| 1.1 审批诊断 | `scripts/pr-agent-workflow.mjs`、`scripts/pr-agent-approval.mjs`、`.github/workflows/pr-agent.yml` 接通 Validate 和 approve 的作业摘要及错误诊断。 | §7.1 诊断与撤回 |
| 1.2 覆盖与路径门禁 | `scripts/pr-agent-coverage.{py,mjs}`、`scripts/pr-agent-approval-policy.mjs`、`scripts/pr-agent-workflow.mjs` 同步 v3、敏感路径、模式核验与安全结论解析。 | §7.1 覆盖证明、分级与结论 |
| 2.1 证据分级 | `.pr_agent.toml`、`scripts/pr-agent-workflow.mjs`、`scripts/pr-agent-coverage.py` 同步 Prompt 软预算、P2 护栏和增量展示过滤。 | §7.1 分级与结论 |
| 2.2 增量批准 | `scripts/pr-agent-review-context.mjs`、`scripts/pr-agent-workflow.mjs`、`scripts/pr-agent-approval.mjs`、`.github/workflows/pr-agent.yml` 完成删除和重命名增量捕获、同 base 覆盖确认、线程验权、增量批准和新旧文案解析。 | §7.1 增量批准、诊断与撤回 |
| 3.1 评论收敛 | `scripts/pr-agent-review-comments.mjs`、`scripts/pr-agent-review-context.mjs`、`scripts/pr-agent-workflow.mjs`、`.github/workflows/pr-agent.yml` 加入可证实的邻域去重和证据回复。 | §7.1 评论 |
| 3.2 暂停与恢复 | `scripts/pr-agent-workflow.mjs`、`.github/workflows/pr-agent-signal.yml` 支持人工命令及信号跳过。 | §7.1 命令 |

- [x] **Phase 1 本地实施**。诊断、v3 覆盖证明、文件模式和敏感路径门禁通过正反例。
- [x] **Phase 2 本地实施**。回归覆盖分级、同 base 批准链、跨 base 断链、全量重建、线程验权与补偿撤回。
- [x] **Phase 3 本地实施**。回放 PR #484，验证邻域去重、回复幂等、暂停与恢复。[PR #484](https://github.com/hrygo/heluo-forge/pull/484)
- [ ] **上线验收与观察**。在隔离仓库完成 §7.2 各项门禁后，按 §7.3 开始两周观察。

独立 worktree 从 `origin/main` `4ee2dd7c` 实施。覆盖、批准、评论和维护命令均使用合成 GitHub API 回归。固定 PR-Agent 镜像内还验证了删除行、缺尾换行、纯重命名和过滤说明进入真实评审模板。用户于 2026-12-01 确认本次交付范围为独立 worktree 的实施与离线验收。隔离仓库验收留待 §7.2。

## 7. 验收与回退

### 7.1 离线回归

| 验收 | 测试入口 | 关键断言 |
|---|---|---|
| 覆盖证明 | `tests/pr-agent-coverage.test.mjs`、`tests/pr-agent-coverage.test.py` | 文本、可执行文件增删、缺尾换行、带改动或纯重命名、白名单二进制可按证据通过。缺块、重复或遗漏文件、假豁免、模式异常、任一侧路径或 EOF 证据不符均失败。多 chunk 拒绝批准并给出专用原因。 |
| 分级与结论 | `tests/pr-agent-review.test.mjs`、`tests/pr-agent-coverage.test.py` | 3 条 P2 可通过结论门禁，4 条 P2 交人工复核，6 条未构成截断，10 条拒绝确认。中文安全结论只接受完整短语。作者回复中的伪指令留在工作流本地。P0/P1 即使无法锚定也保留在结构化结论和摘要。展示过滤后结构化结果与覆盖证明仍一致。 |
| 增量批准 | `tests/pr-agent-review.test.mjs`、`tests/pr-agent-approval-policy.test.mjs` | 同 base 的有效全量证据可连续覆盖多轮，维护者实际关闭全部历史 P0/P1 后可批准。跨 base 后连续两轮增量均不能恢复批准资格，全量重审可恢复。旧敏感文件和重命名的任一敏感路径都拦截。文件列表分页异常、线程为 null、只有模型修复证据、作者无维护权限时关闭线程、有效修改请求、重跑仅批准 job 均不能授权。 |
| 诊断与撤回 | `tests/pr-agent-review.test.mjs`、`tests/pr-agent-approval.test.mjs` | 审查摘要 receipt 保持末块。Validate 候选不会被记录为实际批准。保护不符、App 失败、同版本正面但缺证据分别可诊断。复核和定时清理只按已证实的线程失效撤回同版本增量批准。发布后撤回未获确认时作业失败，保留待撤回状态供后续清理。 |
| 评论 | `tests/pr-agent-review-comments.test.mjs`、`tests/pr-agent-review.test.mjs` | 同因且旧位置未改才去重。邻域内的新 P0/P1、不同证据、优先级提高或原行已改均可发表。证据回复绑定版本并幂等，回复失败不改变线程与批准状态。 |
| 命令 | `tests/pr-agent-review.test.mjs`、`tests/pr-agent-change-request.test.mjs` | 作者与维护者可变更暂停标签。只命中文本预筛的作者留言在分发前退出。合法的作者命令仅变更暂停标签，其他标签保留。越权、评论已编辑、标签写入失败及旧事件重跑不启动容器或改错状态。排队的自动信号复读标签。恢复后首次有效推送可评审，无参数 `/review` 仍走全量，原有修改请求与批准清理正常。 |

按仓库固定工具链执行专项与全量检查。使用基线失败和修复通过的证据验收，工作流、解析器、权限和发布时序变更须覆盖可观察副作用。

```sh
node --test tests/pr-agent-*.test.mjs
python3 -B tests/pr-agent-coverage.test.py
pnpm check
git diff --check
```

2026-12-01，V0.3.0 使用 Node.js 24.21.0、pnpm 11.28.5 完成首轮验收。PR-Agent Node 专项 385 项和固定镜像断网运行的 Python 专项 24 项全部通过。`DSH_BIN` 指向不可用路径时，`pnpm check` 的单元测试 6,305 项通过、7 项跳过。启用本机 DSH 的宿主探针复测 4 项通过、2 项失败，两项均复现 `delegation-service-start-activation` 失败。两份工作流 YAML 语法解析和 `git diff --check` 通过。

V0.4.0 复核 [PR #569](https://github.com/hrygo/heluo-forge/pull/569) 的三条评审意见。定向回归 13 项、PR-Agent Node 专项 395 项和固定镜像断网运行的 Python 专项 24 项全部通过。全仓离线 `pnpm check` 在相同的 `DSH_BIN` 设置下通过，单元测试 6,315 项通过、7 项跳过。GitHub App 的实际撤回和计票留待 §7.2 取证。

V0.5.0 由三位零上下文审查者对固定的 PR 差异独立审查。针对可信运行、同版本撤回、默认关闭门禁、评论去重、证据一致性、空文件和 YAML 安全字段补充回归。Node 专项 414 项全部通过（54.4 秒），固定镜像断网运行的 Python 专项 26 项全部通过（2.9 秒）。同一离线环境的 `pnpm check` 通过（87.4 秒），单元测试 6,334 项通过、7 项跳过。两份工作流 YAML、评审配置 TOML 和 `git diff --check` 通过。实际 GitHub App 写入、线程权限和计票留待 §7.2 取证。

V0.5.1 增加删除文件状态的请求取证和默认批准范围校验，并覆盖增量 P2 达到 4 条时拒绝批准的门禁。新增回归在修复前复现，修复后定向 Node 用例 3 项通过，固定镜像断网运行的 Python 专项 26 项通过（4.2 秒）。同一离线环境的 `pnpm check` 通过（69.9 秒），单元测试 6,335 项通过、7 项跳过。

V0.6.0 修正评审期间的版本失配。根因是两侧取用的目标基准不同：捕获记录目标分支当时的最新提交，原生 reviewer 报告 PR 的合并基，PR 更新后目标分支再推进就会永久对不上。12-01 的两次线上失败（PR #578、#564）与 12-02 00:08 在 #581 上的手动 `/review` 复现均为该形态。观察器不再把目标基准纳入严格比对，改为在证明中绑定捕获的基准并单列 `mergeBase`；提供方、仓库、编号、head 与目标分支仍严格比对。版本或模式失配时写入 `revision_mismatch` 诊断后退出，`validate` 刷新捕获重试一次，第二次仍失配才失败并给出准确原因。新增回归：Node 4 项、Python 3 项。

V0.6.1 调整评审预算的分配：首次审查穷尽有直接证据的 P0/P1，P0/P1 不受条数预算限制；P2 每轮最多 4 条，与人工复核门槛一致，P3 默认省略；10 条硬上限继续作为截断信号。增量复核以原发现的完整范围为判据，只修好一部分时按原等级续报并指明缺口。P2 上限与人工复核门槛同为 4 条，避免展示上限让门槛失效。首次审查增加逐文件核对要求：每个变更文件至少判断一次，分块审查时各块独立核对。抽样显示后续轮次仍有发现落在该轮未改动的文件上，例如 #564 第二轮两条发现指向首轮已在差异范围内的文件，因此以逐文件核对补强首轮召回。覆盖证明绑定捕获的目标基准，reviewer 实际使用的合并基单列在 `mergeBase`；目标分支推进但差异不变时证明仍成立，差异变化即拒绝批准。

V0.6.2 用合成 GitHub API 复现 PR #625 的版本核对故障。修复前，`Validate` 收到单次 HTTP 503 即失败。修复后，读回同一版本时复用模型结果和覆盖证明，持续 503、服务端要求等待及 HTTP 429 均终止核对。离线回归还覆盖普通讨论跳过、截图引用 `/ask` 分发、发现数量达到上限的摘要提示，以及固定镜像对现行审查提示词的实际渲染。模型发现质量和 GitHub 实际发布效果待后续运行取证。[PR #625 运行记录](https://github.com/hrygo/heluo-forge/actions/runs/46972920838)

V0.6.3 修复 OpenCode Go 的评审分块超时恢复。2026-12-06 的 PR #708 多次运行中，Go 探活成功，评审分块单次请求达到 180 秒上限，OpenAI 备用请求随后因 API 余额用尽被拒绝。固定镜像内以合成模型响应复现该组合故障。评审步骤对超时的 Go 请求向同一提供方重试一次，最多等待 120 秒。再次失败后由 PR-Agent 切换到已配置的备用提供方。覆盖观察器记录两次实际请求，普通评审可使用恢复结果，单次请求证明仍按原契约生成。合入后的真实网关复测待取证。[超时与余额不足样本一](https://github.com/hrygo/heluo-forge/actions/runs/47586737843) · [样本二](https://github.com/hrygo/heluo-forge/actions/runs/47585282502)

### 7.2 远端验收与待确认

| 待确认项 | 取证责任 | 截止门禁 |
|---|---|---|
| 固定镜像对重命名、空文件增删、缺尾换行和部分排除文件的请求形态，以及试验 PR 的 GitHub raw diff 返回 | 固定镜像离线通过渲染与证明回归。真实 GitHub raw diff、文件清单和 Git tree 的对账待隔离 PR 核对 | Phase 1 新增覆盖形态进入批准前 |
| 线程 `resolvedBy`、批准作业读权限、App 批准前后复查、Ruleset 与真人批准计票 | 实施者在隔离仓库取证，仓库维护者提供配置核验 | Phase 2 扩大自动批准范围前 |
| 回复接口限权、暂停标签、命令和队列行为 | 实施者用隔离 PR 验证 | Phase 3 启用命令和回复前 |

Phase 1 和 Phase 2 通过隔离验收后，再设置 `PR_AGENT_EXPANDED_APPROVAL=true`。关闭该开关后，已有 `PR_AGENT_AUTO_APPROVE` 仍仅适用于原有全量范围和结论。Phase 3 的回复、暂停分别通过隔离验收后再启用对应开关，删除相应变量可单独停止该能力。删除 `PR_AGENT_AUTO_APPROVE` 可停止全部新批准。上述开关均保留普通评审和已有批准清理。修复后重跑完整工作流，以当前版本重新建立证据。

### 7.3 两周观察目标

- 自动批准成功率 ≥ 90%。以符合批准条件且预期获批的 PR 版本为分母，按全量和同基线增量统计，并单列人工门禁及各类覆盖失败。候选进入批准核验后的跳过原因覆盖率为 100%，以 Actions 运行摘要为证。
- 平均自动评审轮次 ≤ 2.2。按 PR 去重同版本的成功自动评审，单列 4 轮及以上的 PR，回放确认其中是否存在重复根因。以新增 P0/P1 仍能正常发布作为安全验收。
- 首轮平均报告 1–4 条发现。P0/P1 实际修复率目标 ≥ 80%，以有人工处置结论的条目为分母，待处理条目单列。

采样以每次运行的 Validate 诊断行为准：`gh run view <run-id> --log` 中的 `"stage":"Validate"` 行带有 `review` 字段，记录本轮 mode、发现总数、P0 至 P3 条数、是否达到硬上限与 P2 门槛。首轮召回、P2 分布与复审重复率均按该字段统计，不依赖被覆盖的持久评论。

## 8. 线上取证与 Issue 差异裁决

### 8.1 2026-12-01 线上取证

| 项目 | 实测 | 判定 |
|---|---|---|
| 运行分布 | 12-01 共 203 次：success 116、skipped 83、failure 3 | 评审链路可用 |
| 失败 | PR #578 22:56、PR #564 14:51（+08）同一路径：目标基准两侧取值不同导致 reviewer 失配，随后报无结构化输出 | V0.6.0 修复 |
| 失败自愈 | 刷新 revision 的重试步骤依赖 `retry=true`，崩溃时不置位 | V0.6.0 修复 |
| 自动批准 | PR #562 于 08:32 签发，08:41 由 App 撤回；此后无 App 批准 | 链路可用，常态不触发 |
| 门禁原因 | 抽样 11 次 PR 运行：`expanded_approval_disabled` 8、`review_not_eligible` 4、`sensitive_path_guard:lockfile` 4 | 扩围开关未启用是首要原因 |
| 空转 | #570–#574 是 Issue；#568 为草稿 | 触发条件正确 |
| 环境 | `luoshen-approval` 可取 Secret，App token 能签发并撤销 | 凭据链正常 |
| 人审门禁 | CODEOWNERS 仅 3 名真人，App 一票不满足代码所有者要求 | 自动批准不能替代人审 |

### 8.2 Issue #563 与实现的差异裁决

| Issue 条目 | 处置 | 依据 |
|---|---|---|
| 关闭 merge commit 触发 | 不改配置，撤回该条目 | 工作流只经 `workflow_run` 触发，`eventScope` 对 push 返回空，PR-Agent 的 push 触发配置不参与评审 |
| 自动 Resolve 洛神线程 | 保持只读 | 设计限制：线程闭环由维护者在 GitHub 确认 |
| 自动审查轮次熔断 | 不做 | 收敛依赖增量范围与历史线程复核，不引入轮次计数 |
| `num_max_findings = 6` | 采用 §4.2 的分级预算和 10 条硬上限 | 硬上限用于摘要提示和门禁判定 |
| PR 摘要「自动批准状态」状态行 | 只写 Actions 摘要 | 门禁细节留在运行摘要，不写入给作者的评审评论 |

上述五项以本节为准，Issue #563 的对应描述按本表修订。

### 8.3 评审质量基线（2026-12-02 抽样）

对 18 个已发布过洛神评审的 PR，取各自当前持久评论（即最近一轮）统计分级条数：

| 指标 | 实测 | 说明 |
|---|---|---|
| P0 | 0 条 | 抽样期内未报出 P0 |
| P1 | 18 条，10 个 PR 至少 1 条 | 单个 PR 的 P1 条数为 0 至 4 |
| P2 | 48 条，分布 0 条 2 个、1 条 5 个、3 条 4 个、4 条 4 个、5 条 3 个 | 尾部噪声集中在 3 至 5 条 |
| P3 | 5 条 | 默认省略后仍偶尔出现 |
| 达到人工复核门槛（P2 ≥ 4） | 7 个 PR，占 39% | 门槛判定主要由此触发 |

口径说明：持久评论被原地覆盖，抽样只能反映最近一轮，不是首轮。
### 8.4 后续轮次发现归因（2026-12-02 抽样）

对 9 个有多轮内联评论的 PR，共 237 条后续轮次发现，按“该条指向的代码在当轮是否被改动”归类：

| 归属 | 条数 | 占比 | 说明 |
|---|---|---|---|
| 当轮改动的行 | 183 | 77% | 修复本身引入的新问题，属正常迭代 |
| 同文件未改动的行 | 28 | 12% | 可能首轮遗漏，也可能由当轮改动引发的新上下文 |
| 当轮完全未涉及的文件 | 26 | 11% | 同上，需逐条判断 |

结论：后续轮次的主要来源是修复引入的新代码（77%），而非同一问题反复报告；重复报告已在 7 个 PR 的内联评论抽样中接近于零。首轮遗漏的候选约占两成，与逐文件核对和 P0/P1 不设预算的调整方向一致，暂不需要额外的结构性机制。“未改动行/未涉及文件”两类含由当轮改动引发的关联问题，不作为遗漏率直接使用。

合入后用 Validate 诊断行的 `review` 字段替代本口径，分别统计首轮与增量的 P0 至 P3 分布、硬上限命中率与复审重复率；P2 上限 4 条主要削减 5 条以上的尾部，不改变门槛判定结果。

### 8.5 上游实践核对（2026-12-03）

- PR-Agent 支持用 `extra_instructions` 提供仓库特定的审查标准。洛神的跨文件检查以可见调用和契约为准，沿正常入口核查共享接口、状态、工作流的失败与重试路径。分块覆盖缺口和发现上限分别在审查摘要披露，GitHub 讨论状态用于确认历史问题是否解决。[PR-Agent v0.50.0 Review](https://github.com/The-PR-Agent/pr-agent/blob/v0.50.0/docs/docs/tools/review.md)
- 最新正式版 v0.51.0 提供跳过未变 PR、持久发现和原生自动批准。该版将 `pr_agent.tools` 迁移到 `pr_agent.commands`，并重命名 `propagate_tool_errors`、`fail_on_tool_errors` 等配置键。[PR-Agent v0.51.0 Release](https://github.com/The-PR-Agent/pr-agent/releases/tag/v0.51.0)
- 在 v0.51.0 官方 Linux/amd64 镜像断网试跑。仅兼容 Python 导入及构造接口后，正常文件变更的全量与增量样例均将模型的 `no_concerns_found` 改写为 `needs_review`。独立判定用例确认 CI 待完成、目标基准变动涉及被评审文件，以及 101 行变更均会触发该改写。调高 100 行上限仍会执行 CI、基准和提交作者检查。同时，纯删除的全量与增量共 4 个子例未生成模型结果。直接升级将影响增量基线、App 批准和纯删除覆盖。当前使用固定 v0.50.0 镜像，断网回归 31 项通过。升级需迁移判定契约并验证删除差异链路。[v0.51.0 合入建议判定](https://github.com/The-PR-Agent/pr-agent/blob/v0.51.0/docs/docs/commands/review.md#merge-recommendation)
- 可信发布工作流由只读信号触发，使用默认分支代码。版本复核只对暂时性读失败做一次短退避，服务端的等待和限流响应优先。批准继续由同版本证据、专用 App 和真人代码所有者门禁共同约束。[GitHub Actions 安全用法](https://docs.github.com/en/actions/reference/security/secure-use) · [GitHub REST API 重试约定](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api)
- 抽查 4 次成功结束的 PR 留言运行，其中 3 次启用容器后才因普通讨论退出。可信工作流先筛选斜杠命令候选，捕获步骤在读取 PR 前核对前导命令或截图引用 `/ask`，沿用固定版入口语法。[PR #625 留言运行](https://github.com/hrygo/heluo-forge/actions/runs/46974131572) · [固定版命令分发](https://github.com/The-PR-Agent/pr-agent/blob/v0.50.0/pr_agent/servers/github_action_runner.py)
