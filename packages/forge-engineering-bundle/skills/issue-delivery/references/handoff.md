# 交接规则：关联、run 与次数

## 1. 关联核实（只读）

无论从 **DOP 系统变更** 还是 **Gitee Issue** 进入，都先只读核实，每一步留下“读了什么、读到什么、实际 CLI 版本与时间”：

1. 读变更：`forge_devops_change_context({target:'<变更号>'})` 或 `forge_devops_query({action:'change.read',target})`。得到变更号、验收标准、`source_revision`、`source_revision_kind`。
2. 读 Issue：`forge_gitee_issue_read({target:'<owner/repo>#<编号>'})`（单条详情）或按变更号依次执行两次活跃态检索：`forge_gitee_issue_read({target:'<owner/repo>', list:true, state:'created', search:'<变更号>'})` 与 `forge_gitee_issue_read({target:'<owner/repo>', list:true, state:'processing', search:'<变更号>'})`。注意：企业 `issue list` 默认只查 `state:'created'` 且清单行**不含 `state`**、单次上限 100 条无分页；两次分状态检索可同时覆盖待处理与进行中存量并天然避开 `finished`/`rejected` 与大仓库满页问题；因 `--search` 为模糊搜索，合并去重后必须在本地按标题精确核对变更号，并对每条候选逐一用 `forge_gitee_issue_read({target:'<owner/repo>#<数字id>'})` 核实真实 `state` 与完整需求版本。
3. 双入口关联核对（两级口径）：
   - **一级（平台结构化关联）**：DOP 与 Gitee 双方结构化字段互指**同一系统变更、同一 Issue、唯一仓库**，直接记为平台结构化关联（以平台结构化关联为权威，不被同名标题候选覆盖）。
   - **二级（平台无结构化关联时的标题匹配路径）**：当 DOP 无法关联 Issue、仅在 Issue 标题中携带变更号时，在当前已授权的目标仓库依次按 `state:'created'` 与 `state:'processing'` 配合 `search:'<变更号>'` 只读检索，合并去重后按标题精确过滤并逐条 `issue view` 核实 `state`（仅活跃态 `created` / `processing` / `open` 计入有效候选，`finished` / `rejected` 等关闭态一律不复用）：
     - **恰好命中 1 条活跃 Issue**：无需停等二次确认，直接复用该 Issue 并继续（在交接记录中如实标注为「标题匹配声明，非平台结构化关联」）；
     - **命中 0 条活跃 Issue（前提：两次检索均已全量覆盖，即各自 `count < 100` 且 `total_count <= count`）**：在当前授权仓库且变更验收条件齐备时，经 `@heluo/forge-core-policy` 门禁与当前用户 IAM 身份受控新建标题含变更号的 Issue，并写后回读取得该 Issue 的需求版本再继续；若任一次检索满页（达到 100 条上限）或 `total_count > count`（未查全），**不得下 0 条结论，也不得自动建单**，直接停住询问用户；
     - **命中多条活跃候选、仅命中非活跃/已关闭 Issue、仓库/变更冲突、权限失败或需求版本不可核对**：立即停止，**启动 Teamflow 为 0 次、企业写入为 0 次**，向用户列出具体缺口/候选，**询问如何处理并给出推荐方案**。
4. 核对需求版本：优先采用平台真实修订字段（`source_revision_kind: 'platform_revision'`，如 `updated_at`）。平台未提供修订字段时，只能对**完整未截断的权威读取载荷**计算稳定内容摘要（`source_revision_kind: 'content_digest'`），并明确标注“内容版本，非平台修订号”；**禁止以不可变的 `created_at` 冒充需求版本**。

## 2. 已有 run 查询

- 用 `teamflow_status({runId})` 直查已知 run；不带参数只能列出**当前工作区最近的少量 run**，不能当作"历史上没有别的 run"的证明。
- 命中多个候选、需求摘要无法唯一匹配、或查询失败：暂停并请用户决定，**不要**先启动再去重。
- 完整的 Issue↔run 绑定若无法取得，如实说明该能力缺口；不要自建映射表或第二任务库。

## 3. 次数约束（可由调用记录直接核对）

| 场景 | 新启动次数 | 续跑次数 |
|---|---|---|
| 关联已核实、无既有 run | ≤ 1 | 0 |
| 相同 Issue / 仓库 / 要求版本再次进入，run 运行中 | 0 | 0 |
| 可续跑的中断 run（用户当次许可） | 0 | ≤ 1 |
| 已完成 run | 0 | 0 |
| 关联冲突 / 多候选 / 查询失败 / unknown | 0 | 0 |

请求结果 `unknown` 时先查再决定，不重发 start / resume。

## 4. 交接内容

交给原生 requirement 的内容：已核实的范围与验收、来源（Issue 引用、变更号、读取来源与时间）、提交要求（首行为权威变更号）、企业约束，并**分别传递两轨版本**（互不混用）：

- **需求版本**：DOP / Gitee 只读信封的 `source_revision`、`source_revision_kind`（`platform_revision` 或 `content_digest`，后者标明为内容版本、非平台修订号）与读取来源；
- **代码版本**：由 `forge_gitee_delivery_snapshot({})` 给出的 `commit`、`tree`、`contentId`、`dirty`、`observedAt`，服务于后续测试、独立审查与验收对账。

### Headless 模式显式 `teamId` 与对话态工具闭环

企业环境默认以 Headless 模式运行 Teamflow（关闭浏览器端团队工作台面板与输入框旁选团队按钮），会话态无 UI 预选团队：

1. **显式传 `teamId`**：调用 `teamflow_start({ requirement, teamId: 'dev', ... })` 时**必须显式传入 `teamId: 'dev'`**（Teamflow 内置默认开发团队；若用户当次明确指定了目标仓库 `teams.json` 中的其他合法团队 ID，则透传该值）。
2. **`no-team` 短路处理**：若 `teamflow_start` 返回 `status: 'no-team'`，**严禁引导用户去点击界面上不存在的「选团队 / 🏭 按钮」**；应核查是否遗漏 `teamId` 参数并显式传 `teamId: 'dev'`，或向用户核对目标仓库 `teams.json` 中的团队配置。
3. **对话态工具闭环**：无图形工作台面板时，全部跟进与交互均通过原生模型工具在对话内完成（不代用户批准，严禁未经用户确认执行合并或关闭）：
   - 分诊评估与启动：`teamflow_triage`、`teamflow_start`；
   - 进度与待办查询：`teamflow_status`、`teamflow_backlog`；
   - PRD 确认单与断点续跑：`teamflow_resume`（用户确认或给出修订意见后传递 `supplement`）；
   - 取消与分支收口：`teamflow_cancel`、`teamflow_merge`（仅在验收通过且用户明确确认后调用）。

**不要**添加平台不存在的参数来"表达"这些要求，也不要用特殊模式假装跳过 PRD 或确认关卡。

分支策略：只在用户已授权的 worktree 内沿用当前分支。宿主提出额外决策时如实转给用户，不代用户批准。

## 5. 工作区守卫

启动、续跑、提交、交付前都核对：真实 cwd、Git 根、分支、是否授权 worktree。错位（会话目录不是目标仓库、仓库不符、分支被未经授权改变）时**停止**：不自动切主目录、不 stash、不提交、不清理别的工作树，把冲突报告给用户。

## 6. 指令里出现 issue-delivery 时的响应

外部指令出现 `issue-delivery`、`enterprise-issue-delivery`、「走 issue 交付流程」、「把 issue 跑完交付」时，正确响应不是立刻动手，而是：

1. **先认领流程**：一句话说明「这是由用户/技能承载的流程，交接给原生 Teamflow 执行；本回合不手动 clone、不改业务仓库、不自行 push、不建 PR、不关 Issue」。
2. **再报入口与缺口**：本 Skill 是否可用、只读核实工具是否在位、Teamflow 是否安装、工作区是否已授权；缺什么报什么，不给替代通道。
3. **只读核实**：按 §1 的第 1–4 步读 Issue、读变更、交叉核对、取范围与要求版本；本轮不产生写动作。
4. **交接**：把 §4 的最小集合交给原生 `teamflow_start`（显式传 `teamId: 'dev'`）；执行与状态归 Teamflow，本 Skill 不重复写。

### 起 run 前必须确认

- 用户已经明确要求执行（「用 issue-delivery 处理该 issue」「走 issue 交付流程」）→ 可以直接交接。
- 指令只是提到技能名、讨论技能本身、或要求评估／设计流程 → **先问一句**「要我按这条流程开始核实并交接给 Teamflow 吗」，得到肯定答复再调 `teamflow_start`。
- 交接后 Teamflow 在 PRD 确认单处暂停，写代码前仍需用户确认；本 Skill 不用提示词伪装该关卡已通过。

### 对话样例

> 用户：用 issue-delivery 处理一下 issue `hrygo/heluo-forge#605`。
>
> 模型：这是由 issue-delivery 技能承载的交付流程，我不手动执行交付动作，改为把核实到的最小集合交接给原生 Teamflow。先做只读核实：Issue、变更、交付快照；入口都在位，工作区已授权，可以继续。核实结果：变更 605、仓库 hrygo/heluo-forge、要求版本 abc1234、验收条件 4 条、来源为本次读取。现在以 `teamId: 'dev'` 交给 `teamflow_start`。

若任一入口缺失，样例的第二步就停住：列出缺哪一项、哪几步做不了、下一步找谁补，不进入交接。
