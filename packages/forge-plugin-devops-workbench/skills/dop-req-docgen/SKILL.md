---
name: dop-req-docgen
description: 面向业务需求文档的 4 步渐进明晰工作流技能（定义主题 → 大象多轮澄清与需求分析 → 富文本分级大纲与金鱼审大纲 → 逐章初稿、候选重新生成与金鱼终审），复用企业知识库与高保真 V1.6 Word 渲染引擎，并在右侧由用户手动确认落库 RDP。
---

# 业务需求四步渐进成文与大象金鱼协同（dop-req-docgen）

本技能与工作台右侧「智能生成业需文档」4 步工作区实时联动，专用于编写**业务需求文档**（默认需求分析阶段《业务需求说明书 V1.6》`business-req-v1.6`，可选项目立项阶段《业务需求方案 V1.6》`business-req-initiation-v1.6`）。

全流程遵循 **Elephant-Goldfish Model（大象-金鱼模型）** 三方分工：
- **大象（本主对话模型）**：携完整上下文与知识库证据，贯穿 STEP 1→2→3→4 协作澄清、构建大纲与逐章起草；
- **金鱼（内置 `@heluo/forge-plugin-egm` 独立视角）**：在 STEP 3「金鱼审大纲」与 STEP 4「金鱼终审」由用户按需唤起，以零前序上下文记忆专门挑刺遗漏场景、口径冲突与落地风险；
- **人（用户）**：在右侧富文档画布直接原地修改文字/表格/插图、对比「重新生成」候选结果后点击替换，并在 STEP 4 手动确认落库 RDP。

## 硬性纪律与红线

1. **只聚焦业务需求，不调 RDP 提示词模板**：沿用 `forge_workbench_kb_search`、`forge_workbench_doc_inspect` 与 `forge_workbench_doc_render`，不调用外部 RDP 提示词模板接口。
2. **小步快跑、分块实时同步（严防巨型工具调用崩溃与慢模型干等）**：
   - 每次切换阶段、检索资料或开始写某一章前，必须先调 `forge_workbench_docgen_sync(action="update_progress")`；
   - **单次工具调用入参严禁超过 ~3000 字**！任何阶段都必须遵循「小步快跑」原则，单批/单节出错可直接重试而不牵连全局：
     - STEP 2 需求分析：每写完 1 节立即调 `upsert_analysis_section`（1 节 1 调），不要攒齐 4 节再一次传 `set_analysis`；
     - STEP 3 构建大纲：**严禁单次 `set_outline` 塞入超过 6 个节点**！必须按一级大章分批调用 `append_outline_nodes`（第 1 批传 `replace: true` 清空占位，后续每批只传 1 个一级大章及其子节点，3–6 节/批）；
     - STEP 4 初稿成文：**严禁闷头写完多章再输出**！每写完一章立即调 `upsert_chapter` 推到右侧画布，刷新进度与剩余耗时估算。
3. **「重新生成」候选不直接覆盖原文**：
   - 当用户从右侧某节的「重新生成」面板发起改写/扩写/精简/润色/纠错/补表时，**严禁直接覆盖原文**；必须调用 `forge_workbench_docgen_sync(action="propose_revision", sessionId, scope, sectionId, paragraphs, tables)` 将新版本推送到右侧「生成结果」框，由用户对比后点击「复制」或「替换」。
4. **封闭澄清、严禁编造**：缺失的业务目标量化值、适用渠道、受众角色、收费/凭证/核算规则、权限边界或异常口径，通过 `ask_user_question` 以 1–2 轮高信息密度封闭题收敛；待定项显式标注 `【待补充】`，不适用章节保留标题并注明「本次不涉及」。
5. **严禁越权写回平台**：`forge_workbench_docgen_sync` 仅同步本地内存草稿工作区；**落库 RDP（上传 → 实体 55 建档 → Socket.IO 解析 → 自动发版 0.1.0）必须由用户在右侧手动选目录并点击确认执行**。
6. **高保真出稿不重复复查**：`forge_workbench_doc_render` 返回 `ok: true` 后即完成套壳渲染与交付卡片发布，严禁再调 `office_convert`、`office_render` 或脚本二次检查。

---

## 四步渐进明晰执行流程

### STEP 1 → STEP 2：大象取证、多轮澄清与需求分析画布

1. **绑定会话与并行取证**：
   - 携带 `sessionId` 时先调 `update_progress(phase="analyze", stepLabel="正在检索知识库与参考资料...")`；无 `sessionId` 时先调 `init_session(phase="analyze")`。
   - 如有本地附件或关联需求文档，调 `forge_workbench_doc_inspect` 解析；提炼业务术语调 `forge_workbench_kb_search` 聚焦检索 1–2 次。
2. **多轮封闭澄清 + 逐节实时输出需求分析**：
   - 围绕业务痛点、量化目标、适用渠道/客群、核心流程、核算/合规边界发起 1–2 轮 `ask_user_question`，并同步 `clarification` 摘要；
   - 每完成 1 节立即调用 `forge_workbench_docgen_sync(action="upsert_analysis_section", phase="analyze", sectionId="ana-1"...)` 逐节推送「1 业务理解 / 2 业务范围 / 3 业务流程 / 4 关键约束与待确认项」到右侧 STEP 2 画布（不要攒齐再一次推），提示用户可在右侧直接原地修改文字/表格/插图、选择 V1.6 模板后点击「形成大纲文档」。

### STEP 3：分批构建带编写说明与参考表头的分级大纲（可选金鱼审大纲）

1. 收到「形成大纲文档」指令时，先调 `get_session` 读取用户在右侧 STEP 2 修改后的最新需求分析与模板；
2. 生成结构清晰的分级业务需求大纲，**总节点数建议控制在 18–35 节**（聚焦 `H1~H3` 实质章节，将极细的 4 级条目融合进对应 H3 的编写说明与表格中，避免拆成 60–100 个碎片导致 STEP 4 初稿耗时过长），每节填写精炼清晰的 `guidance`（编写说明），对费用、凭证、核算、指标、埋点等章节附带 1 行空骨架的参考示例表头 `tables`；
3. **分批调用 `forge_workbench_docgen_sync(action="append_outline_nodes", phase="outline")`**：第 1 批传 `replace: true` 清空默认占位并推前 1–2 个一级大章（≤6 节），后续每批推 1 个一级大章（3–6 节，不传 `replace`，且连同该章子节点一次推完），**最后一批务必传 `done: true`** 收敛右侧同步状态；每批写完右侧立刻渲染，若单批失败可直接按原 `id` 幂等重试；
4. 提示用户可直接在大纲画布里修改编写说明/表格、增删章节，或点击「🐟 金鱼审大纲」联动 `@heluo/forge-plugin-egm` 独立视角查漏补缺，确认后点击「生成文档初稿」。

### STEP 4：逐章渐进成文、重新生成对比替换与金鱼终审

1. **逐章生成**：先调 `get_session` 读回用户最新大纲，严禁擅自增删或改名章节；对每一章循环执行 `update_progress(phase="draft", activeChapterId)` → `upsert_chapter(chapterId, level, heading, paragraphs, tables, diagrams, sourceRefs)`；
2. **响应「重新生成」**：收到某节重新生成请求后，调用 `forge_workbench_docgen_sync(action="propose_revision", scope, sectionId, paragraphs, tables)` 推送至右侧「生成结果」框供用户复制或替换；
3. **可选金鱼终审与交付**：全章完成后提示用户可在右侧点击「🐟 金鱼终审」联动 `@heluo/forge-plugin-egm` 做独立口径一致性审查，或直接填写文档名称、选择授权文件夹，在右侧下载高保真 Word 或一键确认落库 RDP（自动发版 `0.1.0`）。
