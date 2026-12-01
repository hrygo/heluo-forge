# 洛神 PR-Agent 全量优化方案

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-PLAN-031 |
| 文档名称 | 洛神 PR-Agent 全量优化方案 |
| 版本 | V1.0.0 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 负责 | 平台组（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-01 |
| 门禁 | 方案评审通过后按 Phase 1 → Phase 2 → Phase 3 分阶段实施与回归验收 |

> 编制依据：[Issue #563](https://github.com/hrygo/heluo-forge/issues/563) 与 `origin/main` 当前洛神 PR-Agent 实现（`.pr_agent.toml`、`.github/workflows/pr-agent.yml`、`scripts/pr-agent-*.mjs/.py`）。
>
> 关联文档：[贡献说明 §9.2](../../CONTRIBUTING.md#92-洛神-pr-自动评审)、[洛神 PR 增量评审与评论收敛实施方案（CORP-DSH-PLAN-030）](./2026-11-28-issue-530-luoshen-review.md)。

## 1. 背景与核心问题

当前洛神 PR-Agent 在实际团队使用中集中暴露出三类相互耦合的问题：

1. **无 P0–P2 问题的 PR，自动 Approve 未生效**：增量评审硬性禁止自动批准（`!deltaFiles`）；覆盖率证明对常见非代码变更（锁文件、重命名、可执行脚本、`No newline at end of file`、多 chunk 分块）极易静默失败；`security_concerns` 中文输出与英文 `"No"` 硬编码冲突；且审批门禁跳过时无明确诊断输出。
2. **Findings 分级标准不够科学稳定**：展示层将 P2 与 P3 折叠进“可选改进建议”，但自动批准层却将 P2 作为阻断条件，语义自相矛盾；Prompt 缺少“影响面 × 证据确定性”的客观判定锚点与显式禁报清单（What NOT to Flag），模型容易将推测性风险或风格偏好标为高优先级。
3. **修复一批评论后反复冒出新评论（无限循环）**：`main` 分支推进、文件删除或重命名都会导致增量基线静默回退为全量重审；去重依赖完整正文 SHA-256 哈希，换词即失效；修复轮次仍按满额预算开放式找新问题；merge commit 重复触发评审；已修复的旧线程不会自动闭环。

## 2. 总体设计原则与安全不变量

- **保留人类最终把关**：不改变 `main` 分支必须由 `.github/CODEOWNERS` 中人工账号批准的合入保护模型；洛神自动 Approve 仅在可验证覆盖的前提下代表“AI 审查无阻断问题”，并继续保留版本绑定与过期自动撤回机制。
- **高信噪比优先、偏向放行**：借鉴 [Google Engineering Practices: The Standard of Code Review](https://google.github.io/eng-practices/review/reviewer/standard.html) 与 [Cloudflare 大规模 AI Code Review 实践](https://blog.cloudflare.com/ai-code-review/)，将 AI 定位为“拦截确定性高风险故障 + 加速低风险合入”，而非追求零瑕疵的无限挑刺。
- **全链路可观测**：任何自动 Approve 跳过、增量回退全量、轮次熔断或线程自动关闭，均在 Actions 日志与 PR 持久化摘要中输出明确原因。

## 3. 模块 A：自动 Approve 生效修复与全链路可观测性

### 3.1 代码级根因定位

- **增量评审硬性禁止自动批准**：`scripts/pr-agent-workflow.mjs` 的 `validateReview` 中 `eligible` 包含 `&& !deltaFiles`。PR 经历首轮评审并推送修复提交后，后续自动评审进入 `incremental` 模式，`eligible` 恒为 `false`。
- **覆盖率证明过于脆弱**：
  - `scripts/pr-agent-coverage.py` 的 `diff_files` 要求 `len(source) == changed_files` 且 `observe_review` 要求 `review_chunk_count == 1`，任何被 `file_filter` 忽略的文件（如 `pnpm-lock.yaml`、图片/二进制）或大 PR 分块均会静默放弃生成证明；
  - `scripts/pr-agent-coverage.mjs` 的 `changedRowFingerprint` 排除了 `renamed` 文件与 `hasNoNewlineMarker`（缺少末尾换行）；`verifyReviewFileModes` 要求新增/删除文件模式必须为 `100644`（排除了 `100755` 可执行脚本）。
- **中英文断言不匹配**：`reviewCanBeApproved` 要求 `review.security_concerns.trim() === 'No'`，而 `.pr_agent.toml` 配置了 `response_language = "zh-CN"`，模型输出中文 `"无"` 或 `"无安全问题"` 时直接判定失败。
- **可观测性缺失**：环境变量、分支保护策略、覆盖率证明或 `merge_recommendation` 任一条件不满足时均静默跳过，无法从 PR 页面或日志快速定位卡点。

### 3.2 修复设计

1. **打通“增量收敛通过 → 自动 Approve”**（`scripts/pr-agent-workflow.mjs`、`scripts/pr-agent-approval.mjs`）
   - 将自动批准资格拆分为两条显式路径：
     - **全量路径（`mode === 'full'`）**：`verifiedCoverage === true`，无 P0/P1、无安全风险、无敏感路径守卫拦截。
     - **增量收敛路径（`mode === 'incremental'`）**：同时满足以下 5 项条件：
       1. `previousReviewedHead` 来自已通过 `Confirm incremental baseline` 的可信基线；
       2. 本轮增量覆盖率校验通过（`textCovered === true`）；
       3. 捕获到的全部历史 `openBlockers`（P0/P1）要么已被维护者手动 Resolve，要么在本轮 `history_recheck` 中全部给出 `status === 'fix_evidence_found'` 及非空证据；
       4. 本轮增量无新增 P0/P1，且无活跃的人类或洛神 `CHANGES_REQUESTED`；
       5. 未命中敏感路径守卫（见 §4.3）。
   - `scripts/pr-agent-approval.mjs` 区分全量与增量批准文案（增量写明：`洛神自动审批。基线审查及增量修复复核未发现未决 P0/P1 问题。`），保持 receipt 格式与过期撤回机制不变。

2. **放宽覆盖率证明对非代码噪音的误杀**（`scripts/pr-agent-coverage.py`、`scripts/pr-agent-coverage.mjs`）
   - 覆盖证明升级至 `version: 3`，增加 `excludedFiles` 字段记录被原生规则过滤的非代码文件，校验 `len(reviewed_files) + len(excluded_files) == changed_files`。
   - Node 侧校验 `excludedFiles` 中的每个路径必须命中仓库显式白名单 `ALLOWED_EXCLUDED_PATTERNS`（如 `pnpm-lock.yaml`、`*.png`、`*.svg`、`*.ico`、`docs/assets/**` 等），避免业务代码被静默跳过。
   - `changedRowFingerprint` 支持 `status === 'renamed'`（纯重命名使用空哈希对账，有修改时核对 patch 变更行）并兼容 `hasNoNewlineMarker`。
   - `verifyReviewFileModes` 允许新增/删除文件模式为 `100644` 或 `100755`。
   - 支持多 chunk 完整覆盖：跨 chunk 汇总文件集合与行哈希，仅在 `review_failed_chunk_count > 0` 或 `remaining_files_list` / `partial_files_list` 非空时拒绝生成覆盖证明。

3. **归一化 `security_concerns` 字段**（`scripts/pr-agent-workflow.mjs`、`.pr_agent.toml`）
   - 新增 `hasNoSecurityConcerns(value)`，归一化匹配 `/^(?:no|none|无|没有|无安全问题|未发现安全(?:问题|隐患|风险))\.?$/iu`；同时在 `.pr_agent.toml` 中明确要求无确定安全漏洞时固定输出英文 `"No"`。

4. **全链路门禁诊断与线上自检**（`scripts/pr-agent-workflow.mjs`、`scripts/pr-agent-coverage.py`）
   - `validateReview` 汇总结构化诊断原因 `approvalGateReasons`（如 `auto_approve_disabled`、`app_not_configured`、`draft_pr`、`non_main_base`、`has_p0_p1`、`security_concerns_flagged`、`coverage_unverified:<detail>`、`sensitive_path_guard:<path>`、`open_blockers_remaining`、`protection_policy_mismatch`）。
   - 在 Actions 日志输出完整原因列表，并在 PR 持久化评审摘要尾部追加一行可读状态：`自动批准状态：已提交批准` 或 `自动批准状态：未触发（原因：...）`。
   - 实施 Phase 1 时同步核对线上配置：Repository Variables（`PR_AGENT_ENABLED=true`、`PR_AGENT_AUTO_APPROVE=true`、`PR_AGENT_APPROVAL_APP_CLIENT_ID`、`PR_AGENT_APPROVAL_EXPECTED_APP_SLUG`、`PR_AGENT_HUMAN_CODEOWNERS=hrygo,miniceM,flyyang`）、`luoshen-approval` Environment Secret（`PR_AGENT_APPROVAL_APP_PRIVATE_KEY`）及 `main` 分支保护规则。

## 4. 模块 B：Findings 分级标准科学化与稳定性重构

### 4.1 业界最佳实践依据

- **Google Engineering Practices**（[The Standard of Code Review](https://google.github.io/eng-practices/review/reviewer/standard.html)）：以持续改善代码健康度为目标，明确区分阻塞性缺陷与非阻塞 `Nit`，技术事实优先于个人风格偏好。
- **Conventional Comments**（[conventionalcomments.org](https://conventionalcomments.org/)）：将问题类型（`issue` / `suggestion` / `question` / `nitpick`）与门禁属性（`blocking` / `non-blocking`）解耦。
- **CodeRabbit**（[Pull Request Reviews Overview](https://docs.coderabbit.ai/guides/code-review-overview)）：采用领域维度 × 严重级别二维分类，隔离静态分析发现与 AI 推理。
- **Cloudflare 大规模 AI Review 实践**（[Orchestrating AI Code Review at scale](https://blog.cloudflare.com/ai-code-review/)）：13 万+次评审验证，明确“什么不该报（What NOT to Flag）”对信噪比提升最关键；平均每 PR 控制在约 1.2 条发现；门禁偏向放行（单条 Warning 不阻断）。
- **Qodo Auto Approval Workflows**（[Auto Approval Workflows](https://www.qodo.ai/blog/introducing-auto-approval-workflows-and-agent-session-review/)）：门禁结合严重度、类别与敏感路径守卫（如 `auth/**` 强制人工审批）。

### 4.2 新版 P0–P3 正交分级与门禁矩阵

彻底消除当前“展示层把 P2 折叠为可选建议、批准层却把 P2 作为阻断项”的语义冲突：

| 等级 | 判定标准（影响面 × 证据确定性） | 典型触发场景 | 发布位置 | 是否阻断自动 Approve |
|---|---|---|---|---|
| **P0** | **阻断级确定性严重故障**（可由当前 diff 直接推导触发路径与后果） | 可利用安全漏洞（注入/越权/路径穿越/凭据泄露）、不可恢复数据丢失、必然崩溃/死锁、核心主链路不可用 | 逐行评论 + 摘要置顶 | **是** |
| **P1** | **合入前必修复的确定性缺陷**（可复现且无兜底） | 明确功能回归、边界条件导致确定性错误、破坏公开契约/状态兼容性、核心行为变更缺失对应正反向测试 | 逐行评论 + 摘要置顶 | **是** |
| **P2** | **局部非阻断改进建议**（范围有限或已有兜底） | 局部可维护性/结构优化、非热路径性能改进、有兜底的次要边缘情况、非关键文档偏差 | 仅摘要 `<details>` 折叠区（不发阻塞逐行评论） | **否**（护栏：单 PR P2 ≥ 4 条转 `needs_review`） |
| **P3** | **Nit / 风格偏好 / 存量代码问题** | 命名偏好、排版、已有 linter/typecheck 覆盖项、与本次改动无关的旧代码 | **默认静默抑制（不输出）** | **否** |

### 4.3 证据降级规则、禁报清单与敏感路径守卫

- **证据降级规则**：仅凭当前 diff 无法证实的高影响猜测（依赖未展示的外部调用方或假设性并发条件），严禁标为 P0/P1；统一归入摘要“待人工核实”并配合 `needs_review`，写明需核对的文件或契约。
- **显式禁报清单（What NOT to Flag）**：
  1. TypeScript / ESLint / Prettier / CI 已覆盖的语法、类型或格式问题；
  2. 未修改存量代码的旧问题（除非本次改动直接扩大了其故障面）；
  3. 无具体触发条件的泛泛防御性建议（如“建议补充 try-catch/日志”）；
  4. 纯个人风格偏好类重构。
- **敏感路径自动批准守卫（Path Guards）**：在 `scripts/pr-agent-approval-policy.mjs` 中新增 `matchesSensitivePathGuard(files)`，命中以下路径时正常完成 AI 审查，但跳过自动 Approve 并标注 `sensitive_path_guard` 交由人工复核：
  - `.github/workflows/**`
  - `.github/CODEOWNERS`
  - `.pr_agent.toml`
  - `scripts/pr-agent*`
  - `scripts/sensitive-scan/**` 及安全/鉴权核心策略路径

### 4.4 新版 `.pr_agent.toml` `[pr_reviewer]` 配置草案

```toml
num_max_findings = 6
extra_instructions = """
用简体中文，保留输出字段、枚举（merge_recommendation、security_concerns 的 "No"）和代码标识。仅以可见差异、PR 明确承诺和适用的 AGENTS.md 规则判断本次影响。

【核心原则：高信噪比与证据确定性】
- 只有能在当前 diff 中直接推导出“触发条件 → 可观察错误后果”的确定性问题，才允许标为 [P0] 或 [P1]。
- 缺乏上下文证据的推测性风险，严禁标为 [P0]/[P1]；写入摘要说明需人工核对的文件或契约，并将 merge_recommendation 设为 needs_review。
- 严禁报告以下内容（What NOT to Flag）：1) TypeScript/ESLint/CI 已检查的语法或格式问题；2) 未改动存量代码的旧问题；3) 无明确触发条件的泛泛防御性建议（如“建议补充兜底/日志”）；4) 纯命名与代码风格偏好（P3 默认不输出）。

【分级标准与校准锚点】
- [P0] 确定性安全漏洞（注入/越权/凭据泄露）、不可恢复数据丢失、必然崩溃/死锁或核心主链路不可用。
  示例：拼接未校验用户输入执行 shell 命令；删除前未校验路径导致误删用户目录。
- [P1] 可复现的功能回归、边界条件导致确定性错误结果、破坏公开契约/状态兼容性、核心行为变更缺少对应正反向测试。
  示例：新增状态分支未处理 null 导致运行期 TypeError；修改配置文件 schema 未兼容旧版字段。
- [P2] 范围有限且有兜底的局部缺陷、可维护性或次要性能改进。每轮最多列 3 条，不凑数。
  示例：重复解析同一正则可提升为模块常量；非关键错误提示文案不够清晰。
- 证据充分的问题为零时输出空列表，禁止凑数。同一根因只报一次，按 P0 → P1 → P2 排序。

【坐标与格式】
- 每条发现的 issue_header 以 [P0]/[P1]/[P2] 开头。新增行用 `[P1] [RIGHT] 标题`（start_line/end_line 填新文件行号）；删除行用 `[P1] [LEFT 12-14] 标题`（start_line/end_line 填 0）。起止行须在同一差异片段且限于直接引发问题的变更行。无法确认坐标时省略侧别并将两行号填 0。

【增量与收敛验证模式（mode == incremental 时严格遵守）】
- 首要任务是通过 history_recheck 逐条复核 openBlockers 中的未决 P0/P1 线程（thread_id 填整数 ID）：
  - 若本次可见差异明确修复了问题，标 fix_evidence_found 并在 evidence 写出文件、行号与修复依据；
  - 若问题依然存在，标 still_present 并说明依据；
  - 若本次差异未涉及该文件/上下文不足，标 insufficient_evidence 且 evidence 留空。
- 增量模式下，新发现列表（key_issues_to_review）仅允许报告本次新增/修改代码行引入的新的确定性 P0/P1 回归；严禁对未改动代码补发新评论，严禁在修复轮次继续发散新的 P2 建议。
- 对 suppressedFindings（已解决且作者已回复说明）中的同位置同根因问题，严禁重新报告。

【结论字段】
- security_concerns：无确定安全漏洞时必须严格输出英文 "No"；有确定漏洞时简述风险与位置。
- merge_recommendation：存在确定性 P0/P1 时用 changes_required；无 P0/P1 但存在无法证实的高影响风险或 P2 ≥ 4 条时用 needs_review；其余情况用 no_concerns_found。
"""
```

## 5. 模块 C：根治“修完又冒出一批”的无限循环（收敛状态机）

针对业界普遍反馈的 AI 复审死循环问题（参见 [GitHub Community Discussion #189767](https://github.com/orgs/community/discussions/189767) 与 [CodeAnt AI 过载治理](https://codeant.ai/blogs/prevent-ai-code-review-overload)），在洛神侧实施五项收敛机制：

### 5.1 双阶段评审状态机与轮次熔断

在 `scripts/pr-agent-review-context.mjs` 与 `scripts/pr-agent-workflow.mjs` 中通过持久化评论 receipt 追踪 `round=<N>` 与 `cleanStreak=<M>`：

1. **Round 1（Initial Full Review）**：执行完整全量审查，总上限 `num_max_findings = 6`（P0/P1 不限，P2 ≤ 3），一次性输出高价值问题。
2. **Round 2+（Verification-First 收敛模式）**：
   - 自动进入 `incremental` 模式；
   - `scripts/pr-agent-coverage.py` 在增量模式下执行**代码级后置过滤**：自动剔除模型违规输出的 P2/P3 新发现，仅保留落在本次 delta 变更行上的新 P0/P1；
   - 仅当存在未修旧 P0/P1 或 delta 引入新 P0/P1 时阻断，否则进入自动 Approve 流程。
3. **自动审查轮次上限（默认 `MAX_AUTO_REVIEW_ROUNDS = 3`）**：
   - 达到自动审查轮次上限且无未决 P0/P1（或连续 2 轮无新增 P0/P1）时，后续自动 push 停止调用模型发散新评论，并在摘要提示“已达到自动审查收敛上限，如需重审请评论 `/review`”；
   - 显式人工指令 `/review` 不受轮次上限约束。

### 5.2 增量基线加固（避免无谓回退全量）

- **关闭 Merge Commit 触发**：`.pr_agent.toml` 与 `.github/workflows/pr-agent.yml` 将 `push_trigger_ignore_merge_commits` 改为 `true`；在 `capture` 阶段识别纯同步 `baseRef` 的合并提交并跳过无效重审。
- **`main` 推进不再强制退回全量**：`previousReviewedHead` 匹配基线时允许 `base !== revision.base`，只要 `previousHead` 仍是 `head` 的祖先且 `compare/${previousHead}...${head}` 有效即保持增量模式；仅在 `baseRef` 变更或 force-push 导致 `previousHead` 不可达时退回全量。
- **放宽 `readDelta` 文件状态**：允许 `['added', 'modified', 'removed', 'renamed']`，不再因为删除或重命名文件就退回全量。
- **降级全量时携带抑制上下文**：即使因 rebase/force-push 被迫退回全量，仍注入 `suppressedFindings` 与已解决线程指纹，防止重翻旧账。

### 5.3 语义级去重与作者抑制（Respect `won't fix`）

- 升级 `scripts/pr-agent-review-comments.mjs` 的 `isResolvedDuplicate` 为两层匹配：
  1. 保留现有精确哈希匹配；
  2. **位置邻域 + 优先级/作者意向匹配**：同一文件、同侧、行号区间重叠或距离 ≤ 5 行、且已 Resolve 并含作者回复的线程，若新发现优先级不高于原线程，或作者回复匹配 `won't fix` / `by design` / `wontfix` / `已确认` / `忽略` / `不修改`，则抑制发布。
- 在 `review_context_text` 中下发 `suppressedFindings`，实现 Prompt 与后端发布双重拦截。

### 5.4 已修复旧线程自动闭环（Auto-Resolve）

- `readReviewThreads` 的 GraphQL 查询补充拉取线程全局节点 `id`；
- `validateReview` 收到 `history_recheck` 中 `status === 'fix_evidence_found'` 且非空证据、且线程根作者为 `github-actions[bot]` 时：
  1. 通过 GraphQL `addPullRequestReviewThreadReply` 回复：`已在 \`${head.slice(0, 12)}\` 中验证修复：${evidence}`；
  2. 通过 GraphQL `resolveReviewThread` 自动关闭该线程。
- **安全边界**：绝不自动关闭人类维护者发起的讨论线程。

### 5.5 开发者掌控开关（Pause / Resume）

- 在 `.github/workflows/pr-agent-signal.yml` 的 `if` 条件中增加 `!contains(github.event.pull_request.labels.*.name, 'luoshen:pause')`；
- 在 `scripts/pr-agent-workflow.mjs` 的 `capture` 中支持维护者或 PR 作者评论 `/review pause`（添加 `luoshen:pause` 标签并确认）与 `/review resume`（移除标签并触发一次增量复核）。

## 6. 分阶段实施路线图与文件清单

### 6.1 改动文件矩阵

| 文件 | 改动摘要 | 阶段 |
|---|---|---|
| `.pr_agent.toml` | 新版分级矩阵、禁报清单、Few-shot 锚点、收敛指令、`num_max_findings = 6`、`push_trigger_ignore_merge_commits = true` | Phase 1 / 2 |
| `.github/workflows/pr-agent.yml` | 同步 `PUSH_TRIGGER_IGNORE_MERGE_COMMITS="true"`、透传诊断与路径守卫配置 | Phase 1 / 2 |
| `.github/workflows/pr-agent-signal.yml` | 增加 `luoshen:pause` 标签跳过条件 | Phase 3 |
| `scripts/pr-agent-coverage.py` | 覆盖证明升级 `version: 3`（`excludedFiles`、多 chunk 聚合）、增量后置过滤 P2/P3、摘要输出审批门禁状态 | Phase 1 / 2 |
| `scripts/pr-agent-coverage.mjs` | 支持白名单 `excludedFiles`、`renamed`、`100755` 与 `hasNoNewlineMarker` | Phase 1 |
| `scripts/pr-agent-workflow.mjs` | 归一化 `security_concerns`、打通增量收敛自动 Approve、诊断原因输出、轮次熔断、自动回复并 Resolve 洛神线程、`/review pause|resume` | Phase 1 / 2 / 3 |
| `scripts/pr-agent-approval-policy.mjs` | 新增敏感路径自动批准守卫（`matchesSensitivePathGuard`） | Phase 2 |
| `scripts/pr-agent-approval.mjs` | 区分全量/增量自动批准文案 | Phase 2 |
| `scripts/pr-agent-review-context.mjs` | `main` 推进不退回全量、`readDelta` 支持 `removed`/`renamed`、拉取 thread node ID、提取 `suppressedFindings` 与轮次计数 | Phase 2 / 3 |
| `scripts/pr-agent-review-comments.mjs` | 升级 `isResolvedDuplicate` 为邻域 + 语义去重，支持作者 `won't fix` 抑制 | Phase 3 |
| `CONTRIBUTING.md` | 同步更新 §9.2 分级定义、增量自动批准条件与 `/review pause|resume` 说明 | Phase 3 |

### 6.2 分阶段实施计划

- **Phase 1（止血与可观测性，1–2 天）**：上线门禁诊断日志与 PR 摘要状态行、核对线上 Variables/分支保护、归一化中文 `security_concerns`、放宽覆盖率误杀、关闭 merge commit 触发。
- **Phase 2（分级重构与收敛核心，2–3 天）**：落地新版 `.pr_agent.toml` 分级矩阵与收敛指令、打通增量收敛自动 Approve、新增敏感路径守卫、实现 `main` 推进不退回全量与增量后置过滤 P2/P3。
- **Phase 3（闭环体验与度量，2 天）**：上线邻域语义去重与 `won't fix` 抑制、自动回复并 Resolve 已修复洛神线程、`/review pause|resume` 开关与 3 轮熔断，同步更新 `CONTRIBUTING.md`。

## 7. 测试矩阵与验收指标

### 7.1 单元测试回归覆盖

- `tests/pr-agent-coverage.test.mjs` & `tests/pr-agent-coverage.test.py`：覆盖锁文件白名单排除、非白名单代码文件被拦截、`renamed`、`100755`、缺尾换行、多 chunk 覆盖聚合、增量模式后置过滤 P2/P3。
- `tests/pr-agent-review.test.mjs`：覆盖增量收敛清空 P0/P1 后签发 `APPROVE`、中文 `security_concerns` 归一化、`main` 推进不退回全量、merge commit 跳过、自动轮次上限熔断与诊断原因展示。
- `tests/pr-agent-approval.test.mjs` & `tests/pr-agent-approval-policy.test.mjs`：覆盖敏感路径守卫阻断自动 Approve、增量批准后的过期撤回与重审对账。
- `tests/pr-agent-review-comments.test.mjs`：覆盖改写措辞后的邻域去重、作者 `won't fix` 抑制重提、已修复洛神线程自动回复与 Resolve（且不关闭人类维护者线程）。

### 7.2 上线量化验收指标（观察 2 周）

- **自动 Approve 生效率**：无 P0/P1 且未命中敏感路径的普通 PR，自动批准成功率 ≥ 90%；未触发的 PR 100% 在摘要中展示明确原因。
- **评审收敛效率**：单个 PR 平均自动评审轮次 ≤ 2.2 轮，消除 4+ 轮“打地鼠”循环。
- **信噪比**：首轮平均 finding 数控制在 1–4 条；P0/P1 的有效采纳率（实际修复比例）≥ 80%。
