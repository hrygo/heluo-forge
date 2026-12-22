---
name: issue-delivery
description: 把用户选定的 Issue 变成可追溯的待验收交付：核验唯一变更、唯一仓库与要求版本，交给原生 Teamflow 执行，并给出证据边界与来源分层。任务出现 issue-delivery、走 issue 交付流程或把 Issue 跑完交付时使用。
---
# 单 Issue 可信待验收交付

## 用途

把用户选定的 Issue 变成可追溯的待验收交付：核实唯一变更、仓库与要求版本，交原生 Teamflow 执行，并用实际代码版本绑定验证与独立审查。本 Skill 只补企业语义与证据边界，**不接管**排程、状态、授权与关闭判定；执行事实归 Teamflow，业务事实归 DevOps / Gitee。

## 何时使用

用户点名 Issue 要求待验收交付，或指令含 `issue-delivery`、`enterprise-issue-delivery`、「走 issue 交付流程」时加载。**可见不等于授权**：调用 `teamflow_start` 前须有用户明确执行意图；仅提及技能名时先确认。不适用：普通查询、只读排查、单文件修改、发布/合并/关闭 Issue。

## 指令命中 issue-delivery 时

1. 先声明：本回合不手动交付（不 clone/改码/push/建 PR/关 Issue）。
2. 只读核实：`forge_gitee_issue_read`、`forge_devops_change_context`、`forge_gitee_delivery_snapshot`。
3. 核实最小集合后以 `teamId: 'dev'` 交接原生 `teamflow_start`；执行权归 Teamflow。
4. 缺入口如实列出缺项，不臆造替代通道。

## 依赖与短路

以下任一缺失时**停止并说明缺哪一项、影响哪些步骤、下一步做什么**，不要用提示词补齐能力：

| 依赖 | 缺失时的表现 | 下一步 |
|---|---|---|
| `forge_gitee_issue_read` / `forge_devops_change_context` | 拿不到 Issue 与变更 | 在 DevOps 配置页核对企业 CLI 与凭据 |
| 原生 Teamflow 工具 | 无法交接执行 | 安装/启用 Teamflow；本 Skill 不提供替代执行器 |
| `forge_gitee_delivery_snapshot` | 无法绑定代码版本 | 不生成交付候选；只报缺口 |
| 已授权工作区 | 不知道在哪工作 | 请用户确认 worktree，不猜目录、不切主目录 |

短路优先于先跑流程：宁可报阻塞，也不产出无版本或关联的交付。

## 只读关联核实

启动前必须拿到：**恰一个变更、恰一个代码仓库、范围、验收条件、依赖、要求版本**，标明读取来源。

参数、标题相似度、推断与口头补充只能标为**声明**，不能标成独立核验。缺关联、多变更、多仓库或冲突时只做只读澄清，**不自行挑第一个**，不写回关联；补充线索后必须**重新读取**。

## 原生交接

把已核实的范围、验收、提交要求和来源交给原生 Teamflow；默认 Headless 无浏览器 UI 运行，调用 `teamflow_start` **必传 `teamId: 'dev'`**（指定他队则透传），遇 `no-team` 不引导点 UI 按钮，进度与续跑经原生工具对话闭环。由原生决定阶段与澄清，本 Skill **不声称跳过**阶段、不臆造参数。相同 Issue、仓库与要求版本再次进入时先查已有 run：运行中只跟踪，可续跑的原生续跑一次，已完成先核对版本；不完整或多候选交用户定。

## 证据边界

交付候选要求：真实关联、实际版本一致、必需本地验证通过、独立只读审查通过。原生 `completed` 只证明执行状态，不证明以上任何一条。

- 版本以 `forge_gitee_delivery_snapshot` 的 `contentId` 为准；只有分支名、runId 或不可复核文本**不合格**。
- 代码、测试、依赖或验收要求变化后，旧验证与旧审查**不得自动沿用**。
- 本 Skill 的输出是证据摘要，不是硬门禁，也不能替代用户验收结论。

## 加载指引

动手前按需读：`references/handoff.md`（核实、交接与 Headless 规则）、`references/evidence.md`（版本绑定与失效判定）。冲突时以企业读取与原生记录为准。
