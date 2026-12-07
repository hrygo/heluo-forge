# 洛神 PR-Agent 0.51.0 迁移与批准恢复实施方案

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-PLAN-039 |
| 文档名称 | 洛神 PR-Agent 0.51.0 迁移与批准恢复实施方案 |
| 版本 | V0.2.0 |
| 文档状态 | 实施中（W1–W3 离线验证通过，§6 隔离验收待定） |
| 密级 | — |
| 编制 | Agent（代拟） |
| 负责 | 平台组（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-07 |
| 门禁 | 固定镜像回归与离线检查已通过；隔离仓库四段验收、人工合入与默认分支复核见 §5–§7 |

> 编制依据为 [Issue #688](https://github.com/hrygo/heluo-forge/issues/688)。2026-12-07 核对 `origin/main` 的 `99e217f5`、本地归档 `340dcd18`、历史 Actions 记录及上游 v0.51.0 源码与镜像清单。
>
> 关联文档为[贡献指南 §9.2](../../CONTRIBUTING.md#92-洛神-pr-自动评审)和[洛神优化方案 §3](2026-12-01-luoshen-pr-agent-optimization-plan.md#3-自动批准与覆盖门禁)。

## 1. 目标与范围

维护者在同仓、非草稿 PR 上收到洛神持久评审；对符合现有批准门禁的普通 PR，洛神在同一 GitHub Actions 运行尝试中核验 v3 覆盖证明并由专用 GitHub App 提交辅助批准。评审发现、缺证、版本漂移和发布失败仍按现行规则处理。代码所有者人工审批继续作为合入条件。

交付覆盖固定镜像、双提供方原生路由、评审证据的采集和提交时机、迁移回归及回退。本工作项归属仓库 CI，与[需求范围基线](../requirements/requirements-baseline.md#2-范围边界唯一真源)中的产品运行时、企业部署及接口无关。覆盖协议、批准范围、线程授权、GitHub 保护规则和[团队提交签名](../../scripts/sensitive-scan/README.md)继续沿用现行约定。Issue 所称的评审「验签」指 v3 覆盖证明与 GitHub 差异、结构化评审和运行版本的对账。

## 2. 基线与待复现问题

| 证据 | 核对结论 |
|---|---|
| `main` `99e217f5`，[双提供方 PR #686](https://github.com/hrygo/heluo-forge/pull/686) | 工作流将摘要、评审及两处刷新重试固定在 v0.50.0。Node 探活按顺序选主备，两家统一输出为 `openai/`，Python 通过 `PR_AGENT_MODEL_ROUTES` 分别注入端点、密钥和会话头。 |
| [超时恢复 PR #709](https://github.com/hrygo/heluo-forge/pull/709) | 最新基线对 Go 评审请求的 180 秒超时追加一次至多 120 秒的同提供方恢复，恢复失败再由 PR-Agent 尝试备用。真实传输次数计入覆盖判断。OpenAI 评审现有 `medium`／12000 上限，摘要独立使用 `low`／6000。 |
| [2026-12-05 canary 成功](https://github.com/hrygo/heluo-forge/actions/runs/47475343359)与[截断样本](https://github.com/hrygo/heluo-forge/actions/runs/47474686147) | Issue 记录了 #686 的真实 Go 评审、3 条差异评论和约 20 秒耗时。归档运行使用 `low`／32000；成功运行日志出现 schema 校验告警，证据检查没有显示覆盖文件或扣留诊断文件。截断样本日志包含 `finish_reason: length`。归档工作流未串接当前 `validate` 和 App 作业，历史成功只覆盖模型与发布路径。 |
| [v0.51.0 评审实现](https://github.com/The-PR-Agent/pr-agent/blob/v0.51.0/pr_agent/commands/pr_reviewer.py#L837)及归档诊断 `6fd79548` | `_run_review` 经 `_run_prepare_pr_review` 调用 `_prepare_pr_review`（正常 Action 入口经 `_action_settings_scope` 深拷贝配置后会卸载至工作线程执行），然后交付可选 sink，再执行 GitHub 持久发布。v0.51.0 中 `KeyIssuesComponentLink` 采用 `extra="forbid"`（`Review` 为 `extra="allow"`），且开启 `require_merge_recommendation` 时 `_prepare_pr_review` 会在 `github_action_output` 之前调用 `compute_merge_verdict` 覆写 `merge_recommendation`。旧观察器可在调用次数、渲染结果或 schema 检查处提前退出，归档诊断位于这些分支之后，历史日志无法判定具体扣留点。 |
| [v0.51.0 发布说明](https://github.com/The-PR-Agent/pr-agent/releases/tag/v0.51.0)及[依赖清单](https://github.com/The-PR-Agent/pr-agent/blob/v0.51.0/pyproject.toml) | 发布版改用 `pr_agent.commands`，错误传播和工具选择键改用 command 命名，包含 LiteLLM 1.110.1、启动前提供方密钥预检（`missing_provider_key_env_vars`）和上游自动批准。目标镜像清单已从注册表核对，包含 GitHub Ubuntu x64 所需的 `linux/amd64`。 |

实施从最新 `origin/main` 开始，逐项参考本地 `archive/pr-agent-0.51-migration`（`340dcd18`）的导入与 canary 参数。归档早于 #709，现行工作流的超时策略、发布核对和后续修复以基线为准。#686 已合并，新的端到端验收使用开放的隔离 PR，由受信默认分支工作流执行。归档 `pull_request` canary 只供历史对照。

## 3. 实现设计

### 3.1 镜像、命令与提供方

| 改动位置 | 实施要求 |
|---|---|
| [洛神工作流](../../.github/workflows/pr-agent.yml) | 摘要、评审、两处重试同时固定为 `pragent/pr-agent@sha256:94c7134dc1d6addde4e3d62738d6076996e3cf0ef561fc5e15eb72d46667e2dd`，保留 Python Action 入口。所有 v0.51 运行使用 `CONFIG__PROPAGATE_COMMAND_ERRORS=true`、`GITHUB_ACTION_CONFIG__FAIL_ON_COMMAND_ERRORS=true`、`ARTIFACTS__TARGET_COMMANDS='[]'`（同时阻止 `workflow_run` 入口的 `_inject_ci_conclusion` 将轻量 `pr-agent-signal` 的 `success` 注入 `extra_instructions`）及 `CONFIG__RETRY_SAME_MODEL_ON_LENGTH=false`。保留 `GITHUB_ACTION_CONFIG__AUTO_IMPROVE=false`（v0.51.0 仍读取该键且 `/improve` 已合并为 `/review` 别名，防止摘要步骤误触发评审）。显式设置 `CONFIG__ENABLE_AUTO_APPROVAL=false`、`CONFIG__SKIP_UNCHANGED_DIFF=false`，保持外部 sink、PR-Agent 状态发布和 artifacts 关闭。保留现有摘要／评审分步、事件、并发、权限和刷新条件。 |
| [提供方探活](../../scripts/pr-agent-providers.mjs) | 保留 `PR_AGENT_PROVIDER_ORDER`、`PR_AGENT_OPENCODE_MODEL`、`PR_AGENT_OPENCODE_BASE` 的使用入口和健康判定。模型输出采用 `opencode_go/<model>` 或 `openai/<model>`，备用列表继续通过 JSON 输出。新增 `opencode_go_api_base` 输出：仅当 Go 入选主或备时输出探活确认的地址并注入同一运行四处容器步骤的 `OPENCODE_GO_API_BASE`；仅 OpenAI 入选时输出空字符串 `""`，避免传入未探活地址。只有已配置的提供方能入选，两家探活均不可用时停止模型步骤，保留 OpenAI 延后探测与同轮备用切换。 |
| [评审配置](../../.pr_agent.toml) | 静态主备为 `opencode_go/deepseek-v4.1-flash`、`openai/gpt-6.2-sol`，评审默认 `reasoning_effort=low`、`max_output_tokens=32000`。把 `propagate_command_errors = true` 等命令错误传播键同步到 TOML。继续显式固定 64000 的请求上下文预算、10 条发现上限、5 次分块上限及各命令启用状态。保留现行评审指令、历史复核与差异侧别。 |
| [Python 入口](../../scripts/pr-agent-coverage.py) | 导入改用 `pr_agent.commands`，同步测试和工作流约束。移除 `PR_AGENT_MODEL_ROUTES` 及逐请求的端点、密钥和 header 注入。密钥由镜像从各自环境变量读取，设置 `LITELLM__ADD_SESSION_ID_TO_REQUESTS=true` 由上游为 Go 的实际请求派生会话，保留 Node 探活所需的探活会话头。核对同一 PR 会话稳定、不同 PR 会话独立，日志只留提供方、预算和结果类别。 |
| 预算与超时兼容 | 保留 Go 评审的 `low`／32000 和 #709 的单次有界超时恢复，以及 OpenAI 评审 `medium`／12000。恢复请求须受现有作业时限约束。优先使用固定镜像可表达的原生配置；移除 `PR_AGENT_MODEL_ROUTES` 后，局部预算／超时适配改为按原生模型前缀分发（`opencode_go/` 应用 120 秒单次有界超时恢复，`openai/` 在评审步骤应用 `medium`／12000 输出上限），不处理认证、端点或会话。摘要保留 `low`／6000 并在真实 Go canary 核验有效输出；如发生截断，先记录耗时和 token，再比较提高摘要预算与备用恢复，超出既定预算的选择交维护者裁定。 |

上游原生 Go 入口读取 `OPENCODE_GO_API_KEY` 和 `OPENCODE_GO_API_BASE`。Issue 提及的 `OPENCODE_BASE` 在所核对的固定实现中没有该路由职责。探活与容器使用同一个确认可用的端点，OpenAI 使用自身配置。上线前从实际请求核对模型前缀、会话头、预算及计费来源。 [PR-Agent 提供方配置](https://github.com/The-PR-Agent/pr-agent/blob/v0.51.0/pr_agent/algo/ai_handlers/cloud_auth.py#L157) · [LiteLLM 1.110.1 Go 提供方](https://github.com/BerriAI/litellm/blob/v1.110.1/litellm/llms/opencode/common_utils.py#L39)

### 3.2 把覆盖证据绑定到实际评审输出与发布

`capture` 继续为自动评审及无参数 `/review` 生成可信上下文。采用 v0.51 的 GitHub Action 结构化输出和已存在的 GitHub 持久发布边界作为观察点。可选 sink 在持久评论前执行，分块结果可能只覆盖部分差异，二者用于诊断。

1. **取证目标。** 在固定镜像内从 GitHub Action 入口进入，使用可信 context 和合成小 PR，观察 `_get_prediction`、实际传输、schema、`github_action_output` 及持久评论五个阶段。先核对两个版本的真实方法参数、传输返回形态、解析字段（重点排查 `KeyIssuesComponentLink` 严格 schema）和 `_action_settings_scope` 触发的工作线程执行，再把缺证场景写为失败回归。依次定位早退、字段约束、差异格式、有效输出以及评论写入。
2. **绑定模型请求。** 在同一 `PRReviewer._run_review` 调用内持续关联当前 reviewer、真实 `_get_completion`、差异和结构化结果。保留现有单块、精确一次传输、正常终止 `stop`、所用 prediction 一致、schema 通过、仓库与版本匹配的判据。请求的 user 消息须包含完整 diff、必要的文件状态／路径元数据及增量上下文。重点验证 `ContextVar` 在异步分块及 `_run_prepare_pr_review` 的 `asyncio.to_thread` 准备路径中的边界。取消、分块缺失、多次尝试、部分文件和输出截断均保留拒签。
3. **采集实际结构化结果并隔离上游裁决降级。** 观察 `pr_reviewer` 模块绑定的 `github_action_output(data, "review")`，冻结该调用的 `review`。在调用前后记录 `GITHUB_OUTPUT` 文件字节偏移，仅解析本次新增片段并核对恰有一条有效 `review=` 记录且与冻结值严格一致（拒绝 `NaN`/`Infinity`）。该函数自身会吞掉写入错误，调用返回须结合输出文件确认。v0.51.0 在 `require_merge_recommendation=true` 时，`_prepare_pr_review` 会在 `github_action_output` 前调用 [`compute_merge_verdict`](https://github.com/The-PR-Agent/pr-agent/blob/v0.51.0/pr_agent/algo/merge_verdict.py)（检查实时 CI 是否已 `passed`、`max_changed_lines=100`、`enable_risk_checks=true` 含删除文件，并在增量模式下读取全量 `get_verdict_diff_files()`），任一项不满足即将 `merge_recommendation` 覆写为 `needs_review`。因本仓自动评审由 `pr-agent-signal` 提前触发（主 CI 常为 `pending`），且本仓 `validate`（`assessReview`、`sensitive_path_guard`、v3 覆盖）与 `approve` 作业是唯一批准门禁，实现层须保留模型原始 `merge_recommendation` 供 `REVIEW_RESULT` 与 v3 证明消费，避免上游确定性裁决误降级而击穿 `confirmBaseline` 与自动批准；同时核对 `history_recheck` 与现行 P0/P1 锚点可被 Node 正常读取。契约不符时从输入模板／兼容层解决，无法核对的结论交人工审查。 [GitHub Action 输出函数](https://github.com/The-PR-Agent/pr-agent/blob/v0.51.0/pr_agent/algo/run_output.py#L59)
4. **绑定评论发布与收尾。** 复用 `run_with_review_context` 的持久发布适配。锁定正确的 reviewer、目标版本与评论身份，保留授权作者校验、版本复核、禁止失败后降级另发及末块 receipt。因 `PR_REVIEWER__PERSISTENT_FINDING_STATE=false` 时上游 `_run_review` 调用 `publish_persistent_comment` 会忽略返回值，本仓对 `publish_persistent_comment_full` 的包装层须独立校验返回对象非 `None` 且非 `False`。只有 `publish_persistent_comment_full` 确认成功、存在匹配的结构化输出且原生 Action 正常结束时，才独占创建同次调用的 v3 文件。观察器从 `_prepare_pr_review` 移到上述边界；用于范围信息及展示折叠的渲染适配继续独立工作。`False`、`None`、异常、取消、旧评论、仅 scope-only 文案和仅 check run 的结果均不能签发证明。验证器继续独立从 GitHub 回读评论和本轮差异。
5. **保持协议与消费者。** `version: 3`、`mode`、`previousHead`、`pr` 版本、`review`、`files`、`excludedFiles`、`runId/runAttempt/invocation` 保持现有格式。`base` 绑定捕获的目标分支 tip，`mergeBase` 记录上游比较基准。保持原有行哈希、两侧路径、缺尾换行、文件模式和排除规则。保留现有 `multi_chunk_pr`、`revision_mismatch` 诊断。其他扣留只在可信运行摘要记有限原因，例如 schema 无效、传输未覆盖、输出未写入或发布未确认。日志省略提示词、模型原文、凭据和完整证据。复用 [v3 验证器](../../scripts/pr-agent-coverage.mjs)与[工作流控制器](../../scripts/pr-agent-workflow.mjs)的入口和比较逻辑。

### 3.3 评审与批准动作

自动评审仍需刷新持久摘要和评审，随后 `validate` 对账同次 GitHub 版本、覆盖、文件清单、Git 模式、线程和发布记录，并由 Node 按现有分级、侧别和去重规则发布 P0/P1。全量与同 base 增量沿用同一覆盖协议。保留纯排除增量仅发布范围说明、`/review` 全量重建、带参数的上游评审与 `/describe`、`/ask` 的支路；验证这些支路不能自动批准。

覆盖完整、审查结论与有效门禁满足时，才生成 `Confirm approval coverage` 和同运行尝试的批准候选。Approve 作业复查现有保护、App 身份、批准范围、版本与有效修改请求，保留去重、发布后查回及撤销。摘要或评审的原生发布失败、证据缺失、敏感路径、失配、未解决门禁和重复使用旧尝试均不能产生新批准。以 `validate` 与专用 App 的实际输出为准。 [批准作业](../../.github/workflows/pr-agent.yml) · [批准实现](../../scripts/pr-agent-approval.mjs)

## 4. 实施顺序与交接

| 步骤 | 负责人（代拟） | 受影响路径与交付 | 完成判据 |
|---|---|---|---|
| W1 固定版复现 | CI 实施者 | `tests/pr-agent-coverage.test.py` 的固定镜像用例，从 v0.51 Action 正常入口运行，以合成事件替换 GitHub 读写端、以受控响应替换模型传输。取真实输出、评论与证据三个副作用。 | 区分 schema、单块实例、线程卸载、上游裁决覆写、输出及持久发布。保留旧逻辑失败、新逻辑成功的同用例结果。 |
| W2 证据与发布 | CI 实施者 | `scripts/pr-agent-coverage.py` 落地 §3.2，`tests/pr-agent-coverage.test.py`、`tests/pr-agent-coverage.test.mjs`、`tests/pr-agent-review.test.mjs` 复用原有桩与固定镜像用例。 | v3 能由原样 `validate` 消费。正常、恢复和缺证路径达到 §5。 |
| W3 镜像和路由 | CI 实施者 | `.github/workflows/pr-agent.yml`、`.pr_agent.toml`、`scripts/pr-agent-providers.mjs`、`scripts/pr-agent-coverage.py` 与 `tests/pr-agent-providers.test.mjs` 同步修改。 | 四个步骤使用同一 digest，原生配置能从探活选择到最终请求对账。摘要、命令、备用和超时回归达到 §5。 |
| W4 交付与上线 | 仓库维护者、CI 实施者 | 在隔离仓库核验 §6。实现 PR 同步 `CONTRIBUTING.md` §9.2 的固定版本、有效配置、故障判据及验收证据，更新本方案门禁和验证状态，并关联 Issue。 | 隔离测试跑通真实四段闭环，实现差异签名及必需检查齐全，合入、默认分支观察与回退按 §7。 |

W1 可先行。W2、W3 在同一实现 PR 中合验，避免镜像、导入路径和协议观察边界分次生效。实现 PR 触碰敏感路径，由代码所有者人工审查。开工前维护者确认隔离仓库、目标模型调用及 GitHub App 测试授权。Go／OpenAI 凭据可用性、真实发布和批准结果在隔离验收取证。隔离准入欠缺时仍可完成 W1–W3 的离线部分。

## 5. 离线回归与通过条件

| 场景 | 从正常入口执行 | 通过条件 |
|---|---|---|
| 合格单块及同 base 增量 | 固定镜像跑 Action 入口，将本次 `review=` 和 v3 一并交给 Node `validate`。增量先建立有效全量基线。覆盖主 CI 为 `pending`／不可用、超过 100 行变更、含删除文件及增量模式下的 `compute_merge_verdict` 边界。 | 请求与覆盖的文本指纹、文件模式、receipt 和版本一致。无 P0/P1 样本的 `merge_recommendation` 不被上游裁决误降级为 `needs_review`，合格样本确认覆盖并可由 `approve` 在同一 attempt 中消费。 |
| 实际覆盖与 schema | 合成删除、有无尾换行、带内容或纯重命名、空文件和白名单二进制；分别制造裁剪、重复路径、旧侧坐标误差、无效 schema（含 `KeyIssuesComponentLink` 额外字段）、增量线程 ID 类型错误。 | 正例由既有 v3 核验通过。覆盖或 schema 不足时，普通结果按原规则展示且拒绝批准；P0/P1 显示和行侧保持。 |
| 输出与持久发布时序 | 模拟结构化写失败、重复或旧的 `review=`、持久发布返回 `None`／`False`／异常（含 `persistent_finding_state=false` 路径）、退化结果、取消、仅 sink、仅 scope-only，以及完成输出前后的 head／base 变化。 | 部分成功不出批准证明，不消费旧尝试。自动场景的目标基准漂移只允许现有的一次刷新。确认 initial 与 retry 使用各自文件和 receipt。 |
| 原生提供方与容量 | 复用探活测试，覆盖 Go 单独可用、OpenAI 单独可用、Go 主且 OpenAI 延后、顺序反转、两家不可用、Go 备用端点；并在固定镜像内验证仓库 `.pr_agent.toml` 声明 `opencode_go/...`、环境仅提供 `OPENAI_API_KEY` 且 `CONFIG__MODEL=openai/...` 时的启动预检。以合成响应复现 Go 超时恢复成功、超时后转 OpenAI 和额度不足。 | 探活与运行地址匹配，密钥与会话各归其提供方，单 OpenAI 场景不触发 `missing_provider_key_env_vars` 误杀。请求预算与重试次数符合 §3.1。重试、多块或备用恢复样本仍可发布，覆盖按单次传输门禁拒签。 |
| 命令、权限及副作用 | 回归摘要、自动及手动评审、带参数评审、截图引用 `/ask`、暂停／恢复和维护者修改请求。用 Node 桩验证敏感路径、草稿／fork、失效线程、变更请求、旧运行重放及撤销。 | 适用命令与可观察结果符合贡献指南。只有专用 App 可在门禁通过后发出新批准。评审容器的令牌与 App 令牌分开，原生批准的写入路径保持关闭。旧批准的撤销和失败恢复继续有效。 |

使用仓库固定的 Node、pnpm 和 v0.51 镜像。在断网容器内以合成数据执行 Python 用例，测试挂载只读源码，无真实凭据；镜像内部测试不得因缺少 `pr_agent` 被跳过。Node 的模拟 GitHub API 用例继续运行在宿主。

```sh
review_image='pragent/pr-agent@sha256:94c7134dc1d6addde4e3d62738d6076996e3cf0ef561fc5e15eb72d46667e2dd'
docker run --rm --platform linux/amd64 --network none \
  --mount "type=bind,source=$PWD,target=/github/workspace,readonly" \
  --workdir /github/workspace --entrypoint /app/.venv/bin/python "$review_image" \
  -B tests/pr-agent-coverage.test.py
node --test tests/pr-agent-*.test.mjs
pnpm check
git diff --check
```

提交后、推送前执行 `node scripts/sensitive-scan/verify.mjs --base origin/main --head HEAD`。实现 PR 核对确切 head 的 `gh pr checks <PR号> --required`，同时记录上述镜像测试结果。

## 6. GitHub 隔离验收

维护者在获准的隔离仓库以候选提交作为受信默认分支 `main`，配置现有 enable 变量、专用 App、环境及真人守卫。测试使用合成 PR 内容、隔离凭据及真实模型通路。候选代码从该仓库的可信 `main` 加载，生产仓库的普通 PR 检查不会执行其分支上的特权洛神工作流。测试批准在隔离 PR 上验证，业务 PR 无需参与。保留人工代码所有者门禁，扩展能力只在对应案例按权限配置。

| 用例 | 操作与可观察结果 |
|---|---|
| Go 主路由与四段闭环 | 以真人作者打开同仓非草稿、小型单块且无敏感路径的 PR，自动运行须在主 CI 仍为 `pending` 时依序留下①同次 Actions 新鲜持久摘要和带正确末块 receipt 的评审（确认 `merge_recommendation` 未被上游裁决误降级为 `needs_review`），②同一 `runId/runAttempt/invocation` 的有效 v3 证明，③ `validate` 对账成功及 `Confirm approval coverage`，④期待的专用 App 对该 `head` 的唯一 `APPROVED`。记录 Go 调用、实际模型、无截断及脱敏计费来源。仅有 App 批准时 GitHub 仍要求真人审查。 |
| OpenAI 兜底与手动入口 | 在隔离配置中通过受控 Go 不可用或探活顺序让真实 OpenAI 请求得到验证。运行无参数 `/review`，确认全量、持久评论及结构化结果可用。单独验证同一轮评审中的提供方切换，核对实际模型和重试次数；触发多次传输时结论不得产生新批准。 |
| 负向与恢复 | 选一个包含受保护路径或已知 P1 的 PR，证明普通评审可见而无新批准；在小型无风险样本建立有效批准后推进版本或触发等效的隔离清理，回读原审查为 `DISMISSED`；用单独重跑批准作业核对旧 attempt 不产生新批准。验证一次 base 刷新后仍以新 receipt 和新证明为准。 |
| 增量和真人门禁 | 用已有全量已确认覆盖的隔离 PR，在可用的增量基线及扩展开关下追加小改动，核对 `previousHead` 和已核验的线程。跨 base 则由无参数 `/review` 重建。首次完整验证真人计票时使用贡献指南的隔离分支 SOP，保留同一提交的 GitHub 审查结果。 |

验收表记录日期、测试仓库与 PR、模型提供方、镜像 digest、候选提交、`head/base/baseRef`、Actions URL／attempt、证据版本与门禁原因、评论及审查记录链接、实际耗时和清理结果。可保留覆盖结果的字段级断言及脱敏摘要，原始模型回复、真实请求头和凭据不进入制品。两家真实服务或 App 无法验证时，记录缺项和恢复条件，四段闭环保持待验。测试完撤回测试批准、关闭自建临时 PR，按测试授权清理隔离配置与临时数据。

## 7. 切换、观察与回退

1. **切换条件。** §5 和 §6 均有候选版本的证据，必需检查与真人 CODEOWNERS 审查满足。维护者记录合入前可运行的 v0.50.0 提交和批准开关，再按授权关闭新自动批准，确认已启动的旧批准写入完成。保留专用 App 配置与清理能力。随后合入由工作流、配置、探活和 Python 入口组成的一组变更。
2. **默认分支复核。** 用经批准的独立样本复核最新默认分支的持久评审、覆盖和 `validate`。若切换前已启用自动批准，通过后按原门禁恢复 `PR_AGENT_AUTO_APPROVE`，对同一合格样本触发一轮新评审，回读新批准与真人门禁。首次启用按贡献指南的计票验收和维护授权执行。观察首个工作日，比较 Go／OpenAI 的实际调用、空输出、缺证原因、重复评论、批准或撤销和运行耗时。
3. **触发回退。** 任一错误批准、陈旧证据被接受或权限边界异常时立即停止新批准，按受控清理核对并撤回受影响审查。固定合格样本连续两轮缺证、原生路由或持久发布不能恢复时，维护者以签名回退 PR 原子恢复 v0.50.0 digest、配置、探活和入口，再以干净测试 PR 复核评审发布、原有证据判断及清理。复核完成后由维护者决定恢复批准开关。
4. **退出条件。** 隔离和默认分支运行证据齐全，工作流变更与回退点可追溯，验收结果回写到实现 PR 与本计划。评审状态以实际运行记录为准。

## 8. 实施与验证状态

| 项 | 状态（2026-12-07） |
|---|---|
| 实现 PR | [#738](https://github.com/hrygo/heluo-forge/pull/738)（草稿，基于 `origin/main` `3fd4e5a0`） |
| W1 固定版复现 | 离线部分完成。固定 0.51.0 镜像复现 `pr_agent.tools` 导入失败与删除行在打包阶段被移出提示词；修复后镜像用例通过。真实 `workflow_run` 事件级的 Action 入口合成未执行。 |
| W2 证据与发布 | 已落地 §3.2。v3 证明绑定本次运行写出的 `review=`、单次传输与确认发布；缺证时写 `.withheld.json` 有界原因。镜像与 Node 用例覆盖正常、超时恢复、多块、发布缺失与未确认路径。 |
| W3 镜像与路由 | 已完成。四个步骤固定 `94c7134d…`；原生前缀替代路由表，探活确认的地址才注入；摘要、评审预算、超时恢复与备用回归通过。 |
| W4 交付与上线 | 部分完成。`CONTRIBUTING.md` §9.2 已同步。`pnpm check` 7205 项、`node --test tests/pr-agent-*.test.mjs` 455 项、镜像用例 44 项与敏感扫描验签均通过。§6 隔离仓库四段闭环、必需检查与合入由维护者执行。 |
