---
name: dop-story-split
description: 4-stage DevOps user story split workflow: scope unlinked requirement items, draft INVEST story skeletons, write 3-part AC, optional Goldfish review, and guide manual DOP commit.
---

# 用户故事四步渐进拆分与金鱼评审（dop-story-split）

本技能与工作台右侧「智能拆分用户故事」4 步工作区实时联动，专用于将一个业务需求高效、无遗漏、零重名地拆分为多个符合 **INVEST** 原则的 DOP 用户故事。

全流程分工：
- **主对话助手（本技能）**：读取需求详情、未关联需求条目正文、需求文档与已有故事清单，完成 STEP 2 故事摘要规划与 STEP 3 逐条 AC 细化；
- **金鱼盲审（内置 `@heluo/forge-plugin-egm` 的 `/egm-review`）**：在 STEP 2 或 STEP 3 由用户按需点击「🐟 金鱼审摘要 / 🐟 金鱼审 AC」唤起，独立审视遗漏功能点、粒度过大/过碎、重名重叠与 AC 可测试性；
- **用户**：在右侧工作区决定拆分范围与数量、调整故事摘要与 AC、对比单条「重新生成」候选结果，并在 STEP 4 确认上线时间、主办/辅办分队与开发经理后手动点击创建至 DOP。

## 硬性纪律与红线

1. **只读取证 + 本地草稿同步，严禁越权写回平台**：
   - `forge_workbench_req_items_read` 为只读查询，`forge_workbench_storygen_sync`（详细参数契约见 [sync-contract.md](references/sync-contract.md)）仅同步右侧内存工作区；
   - **真正调用 `PUT /asd/api/team/{teamId}/story` 创建故事必须由用户在右侧 STEP 4 手动确认点击**，模型绝不代为写库。
2. **零重名、零重叠、零遗漏**：
   - 必须结合需求下已有用户故事（`existingStories`）去重，**绝不允许生成与已有故事同名或同 batch 重名的故事标题**（DOP 服务端强校验同需求不可重名）；
   - 按需求条目拆分时，所有勾选的未关联条目必须通过 `reqItems` 外键分配到对应故事中，不遗漏任意条目。
3. **小步快跑、逐条实时同步**：
   - 每次开始读取资料或进入新阶段前，先调用 `forge_workbench_storygen_sync(action="update_progress")`；
   - STEP 2 规划摘要时每批 `append_skeletons` **不超过 2–3 条**（超出分批传，仅首批 `replace: true`，末批 `done: true`），每条 `scopeBrief` 精炼在 **60–120 字**，避免单次 JSON 参数超长截断；
   - STEP 3 细化 AC 时**每写完 1 条故事立即调用一次 `upsert_story_ac`** 推到右侧画布，严禁攒齐多条再一起输出；最后一条传 `done: true`；若返回 `validationIssues` 立即修正。
4. **单条「重新生成」不直接覆盖原文**：
   - 收到某条故事的「重新生成 AC / 调整骨架」请求时，必须调用 `forge_workbench_storygen_sync(action="propose_revision", sessionId, storyKey, ...)` 推送到该卡片的候选结果区，由用户对比后点击「复制」或「替换」。
5. **极简取证、防走偏与异常即刻降级（严禁空转卡顿）**：
   - 提示词与 `get_session` 已附带需求摘要与已有故事清单，**无需逐条调用 `forge_workbench_story_read`**；无条目模式下无需调用 `forge_workbench_req_items_read`；
   - **已勾选的 `.doc` / `.docx` / `.pdf` 附件下载后均直接调用 `forge_workbench_doc_inspect` 原生解析**，仅下载提示词中已勾选的附件，严禁重新 `list` 额外下载未勾选附件；
   - **严禁调用 `pwsh` / `bash` / `Start-Sleep` 或任何终端命令**去读取 `.doc` 原始字节、检查本机端口或扫描用户本地代码目录；
   - 遇到加密/损坏 `.doc` 附件解析失败或某个上游工具返回 `UNAVAILABLE` 时，**最多重试 1 次，仍失败立即跳过该资料**，基于已获取的需求正文、条目正文与 RDP 文档章节完成拆分，并在给用户的回复中简明注明跳过项即可；
   - 取证阶段控制在 **1–2 轮并行工具调用内**，快速调用 `append_skeletons` 把故事摘要同步到右侧画布。
6. **面向研发与研发智能体的确定性 AC 强约束**：
   - `summary`（标题）：必填、≤ 200 字建议（上限 500）、清晰体现业务动作与对象；
   - `descAsA / descIWant / descSoThat`（作为 / 我想要 / 以便于）：各 ≤ 250 字，直接填写角色/目标/价值正文，不重复带「作为/我想要/以便于」前缀；
   - `accountingRule`（会计准则，选填 ≤ 4000 字）：**仅当需求明确涉及财务记账、会计分录、科目核算规则时填写，普通功能/监控/报表/告警类故事必须留空 `""`**，严禁将业务边界说明或备注塞入该字段；
   - `acText`（验收标准）：面向研发工程师与研发智能体直接开发验收，自包含、二值可判（聚焦业务行为 What 而非内部代码实现 How），有效纯文本 **必须 ≥ 11 字** 且建议控制在 **250–650 字**，统一采用业界 **三段式混合标准**：
     - `【主流程场景】`：1–3 条核心场景，按 `编号、场景名：前置「...」；当「...」时；系统「可观测结果与状态变更」`（BDD Given-When-Then 结构）；
     - `【规则与边界】`：1–3 条关键字段口径、幂等/去重键、默认与可配置策略及明确不做范围（Out of Scope）；
     - `【异常与权限】`：1–2 条失败重试/降级、空态/越界拦截与无权限拒绝行为；
     - 极简示例：
       ```text
       【主流程场景】
       1、场景-触发告警：前置「规则已生效且存在责任人」；当「日终核对命中阈值」时；系统生成告警事件并默认推送站内信与邮件。
       【规则与边界】
       2、默认启用站内信与邮件，消息渠道支持配置开启；仅覆盖指标阈值路径，不修改大额审批告警。
       【异常与权限】
       3、单渠道推送失败按固定间隔重试最多 3 次，仍失败落审计日志；无权限账号不可查询或修改记录。
       ```
   - **严禁泄露工作区内部临时编号**：`storyKey`（如 `st-1`、`st-2`、`stg_xxx`）仅用于工具调用定位，**绝不允许写入标题或 AC 正文**；引用同批其他未落库故事一律写明确业务能力或可读中文标题，引用已存在 DOP 故事写正式编号并附标题；
   - **先澄清定案、严禁残留未确认占位词**：遇到直接影响数据模型、接口边界、归属范围或关键参数的歧义时，**先用 1 轮简洁聚焦的 `ask_user_question`（附推荐默认项）请用户拍板**，或对运行期可变参数写成可执行的默认+可配置策略（如「支持配置化管理，默认 180 天」）；**严禁在最终 AC 正文中残留 `【待确认】`、`待业务确认`、`TBD` 等模糊占位符**（后端校验将直接拦截落库）。

---

## 四步执行指引

### STEP 1 → STEP 2：取证并规划故事骨架

1. 调 `forge_workbench_storygen_sync(action="update_progress", sessionId, phase="skeleton", stepLabel="正在读取需求上下文与待拆条目...")`；
2. 调 `forge_workbench_storygen_sync(action="get_session", sessionId)` 读取用户已选模式（按未关联条目 / 按需求正文与已有故事补拆）、目标拆分数与补充要求；
3. 按需并发取证：
   - 调 `forge_workbench_requirement_read` 获取需求全貌；
   - 若为条目模式，调 `forge_workbench_req_items_read` 读取勾选条目的详细正文（传 `itemId` 逐条或重点读取，不靠条目名盲猜）；
   - 若勾选了需求附件，调 `forge_workbench_requirement_attachments` + `forge_workbench_doc_inspect` 读取文档关键章节（避免只看前几段）；
4. 若拆分粒度或边界存在明显歧义，用 1 轮简洁的 `ask_user_question` 澄清；
5. 分批调 `forge_workbench_storygen_sync(action="append_skeletons", sessionId, replace=true, stories=[...], overlaps=[...], done=true)` 同步所有故事骨架（标题、范围摘要、作为/我想要/以便于、`reqItemIds`），提醒用户在右侧确认/增删骨架后点击进入 STEP 3。

### STEP 3：逐条细化可测试 AC（可选金鱼审故事）

1. 先调 `forge_workbench_storygen_sync(action="get_session", sessionId)` 读取用户在右侧调整后的最新故事骨架列表；
2. 对每条 `selected !== false` 的故事直接依次调用 `upsert_story_ac(sessionId, storyKey, descAsA, descIWant, descSoThat, acText, accountingRule, done=是否为最后一条)` 同步到右侧画布（**不要在每条故事前重复调 `update_progress`**，后端会在每次 `upsert_story_ac` 后自动推进进度；若返回 `validationIssues` 立即按提示修正）；
3. 若用户发起「🐟 金鱼审摘要」或「🐟 金鱼审 AC」（消息以 `/egm-review` 开头并自带预导出单份快照路径），**严禁调 `skills_search` 搜 egm、严禁重复拉取 RDP/ASD 接口、严禁在用户工作区用 `write`/`edit` 落盘写 `.md` 评审报告**；直接将预导出快照路径交给零上下文 `subagent` 快速并行盲审（每位金鱼聚焦 3–5 条最关键 P0/P1 发现），在对话输出精炼清单并调 `record_egm_review(stage="skeleton"|"ac_detail")` 回写结果。

### STEP 4：排期、主辅办与手动确认落库

- 全部 AC 就绪后，引导用户点击右侧「进入 STEP 4：配置排期与人员」，批量或逐条确认计划上线时间（`yyyy-MM-dd`）、主办分队、主办开发经理与辅办分队/经理，核对预检全绿后点击「确认批量创建至 DOP」。
