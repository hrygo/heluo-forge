# forge-policy 实现与验证记录

策略规则与验收判据见[策略与审计详细设计](../plugins/forge-policy.md)。本页记录已有离线与宿主探针证据，不代替生产准入。

**实现边界**：Host 侧受控写判定。动作面是企业底座 `heluo-policy` 实发的 8 条受控写目录（`gitee.issue.write`、`gitee.pr.write`、`gitee.review.publish`、`change.clarification.write`、`gitee.git.push`、`gitee.review.record`、`expert.dispatch`、`expert.followup`），读动作不入目录、不判定也不审计。判定在 `tools.pre-execute` 与 `executeAction` 内按固定顺序执行：动作解析 → 身份（写动作必须解析出 IAM 主体，无开关、总是开启）→ `denyHumanRecord` → `denyUnknownAction` → `protectPaths` → `enforceProcessRules` → `contentGate` → 确认 → 审计 → 一次性收据与执行后复验。每次受控写调用均绑定唯一 `operationId`（优先采用调用方非空 `callId`，缺省时自动生成 `op-<uuid>`），串联 `asked`/`answered`/`begin`/`settle` 完整审计链。七个研发规则开关全部默认关闭，关闭的规则不进入代码路径、只留一条 `allow / rule: disabled` 记录；未知开关键或未接入的配置面在装载期拒绝并给出键路径；组织策略信封按 `CORP-DSH-PLAN-024`（D13）保留验签与 `require_durable_audit` 校验，停用组织写拦截。确认通道走宿主 `ctx.userQuestions`，不调用 `approval`，子代理发起的确认请求转交存活根会话代问；决策复用按 `toolName + callId + action + 参数摘要` 会话内 32 条 LRU。审计恒开，落点为内存环形缓冲或 `$DSH_HOME/logs/forge-policy-<date>.jsonl`（按天轮转、保留 7 天），并以 `/policy-audit [N]` 只读命令查询。

**跨包组合装配与调用级审计离线回归（#404，2026-12-29）**：在离线隔离宿主与合成执行端口上补齐了 `packages/forge-core-policy/test/{execution-audit,execution-lifecycle,org-envelope}.test.mjs`、`packages/forge-plugin-gitee/test/coexistence.test.mjs`、`packages/forge-plugin-devops/test/policy-binding.test.mjs` 与根级 `tests/controlled-write-assembly.test.mjs`：覆盖真实底座策略与 Gitee/DevOps/Experts 单装、并装（互换顺序）、受控配置覆盖与热重载，全量枚举对外受控写入口并与 8 条目录逐项核对；验证缺 IAM 身份或目录缺项时写入口明确拒绝且零业务调用、只读入口继续通过；验证缺省 `callId` 自动生成唯一 `operationId` 并在 `memory` 与真实 `file`（JSONL）落点（含并发、热重载与历史记录）具备等价核验语义；验证前置审计不可写/超时拒绝（零业务调用且不降级）与后置 `settle` 失败/未知结果阻断后续调用、人工确认缺口恢复后零重复执行；以及 `verifyEnvelope`/`loadOrgPolicy` 验签失败矩阵与 `require_durable_audit: true` 联合不可写目录的 fail-closed 行为。真实企业 profile、目标宿主冷启动与生产持久审计落点仍待试点环境取证。

**验证结果与限制**：2026-11-23 在 `eba8a6b` 上 `node --test packages/forge-core-policy/test/*.test.mjs` 439 例通过、无跳过（720 ms）；同版本全量 `pnpm check` 4839 例、4836 通过、0 失败、3 跳过（88.7 s），仓库结构与文档检查一并通过。本机 dev profile 加 mock 模型与探针命令的端到端取证（2026-11-23，非企业环境）：干净正文的 `gitee.issue.write` 放行并执行；`.env` 路径命中 `PROTECTED_PATH`（规则标识 `name:.env`）；命中配置追加根时为 `root:1`，审计中不出现该根的绝对路径；人工留痕写动作按 `denyHumanRecord` 拒绝；未登记动作按 `denyUnknownAction` 拒绝；推送 `main` 与强制推送分别被 `push-protected-branch`、`push-force` 拒绝；建 PR 缺验收小节按软规则进入确认卡片，取消后返回 `POLICY_CONFIRM_DENIED` 且零执行。子代理路径以真实子代理调用同一受控工具取证：确认卡片出现在主会话并标注来源，允许后子代理拿到执行结果，取消返回取消文案，超过 120 秒返回超时文案。审计记录全文检索不含工作区绝对路径、夹具目录名与正文（正文参数记作 `[content]`）；`/policy-audit` 区分"有记录""已装配但为空""未装配审计"三种状态。`model-guard-probe.mjs` 已按 r19 口径改为验证"未登记动作按 out-of-scope 透传、登记动作缺 `target` 被拦、不按来源拒绝子代理"，尚未在本机重跑。

**宿主探针**：2026-12-03 使用 `.dsh-version` 指定版本的 SDK profile，在 macOS arm64 和 Linux x64 容器内运行 `node --test tests/host-probe.test.mjs`，各 7 例通过。受控写缺少 IAM 身份时在真实工具管线被拒绝，工具体零调用。普通读执行一次，审计记录数不变。探针还验证了临时 `DSH_HOME` 和显式追加保护根。真实 `fork` 以实际父、子 Agent 派发同一个合成工具，父 guard 拒绝且工具体零执行，子调用执行一次。父视图限制和双方的本地工具各自隔离。Linux x64 直接运行 `node scripts/probe/run-host-probe.mjs` 的 22 项检查全部通过，另有 1 项模型面验证因 SDK profile 无 LLM 提供方而阻断。2026-11-25 的旧探针记录为 18 项通过、12 项失败与 1 项阻断。`sandbox-order-probe.mjs` 尚未按现行策略复核。

**未完成/未测**：企业桌面实机确认卡片、真实 Gitee/DevOps 写入、企业侧 `user-questions` API 一致性均未取证；2026-12-22 复核：本机只有 DeepSeek Harness 0.3.0-rc.4 内置 CLI，`.dsh-version` 锁定的 0.3.0-rc.2 不可得（npm registry 404、本机缓存无产物），因此 `danger-full-access` + 宿主审批 `never` 的确认卡目标宿主实机验收仍未执行，阻塞所需环境见 #1174 评论；`change-in-progress` 与 `plan-confirmed` 两条流程规则依赖 dop 变更与计划事实源，尚未接入；同权 JS 可绕过进程内门禁，本插件不是安全边界。

## 准入核对要点

**设计与接入边界**：判定顺序、七个开关的开启与关闭行为、内容规则三档语义、确认卡片的分步与错误码、子代理代问与无根会话拒绝、审计字段白名单与三种空态，均由 `packages/forge-core-policy/test/` 下的离线用例覆盖；端到端只在 mock 目标与本机 dev profile 上取证，不构成企业环境证据。

**准入关注点**：确认通道在目标宿主与桌面端的实际表现、企业 IAM 身份解析的真实返回、dop 与 Gitee CLI 的结构化输出、`$DSH_HOME/logs` 在受限文件系统上的可写性，以及审计保留与轮转在长期运行下的行为。
