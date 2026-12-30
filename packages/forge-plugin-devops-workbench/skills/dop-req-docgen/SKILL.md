---
name: dop-req-docgen
description: 4-stage business requirement doc workflow: clarify scope, draft outline with tables, write chapters, run optional Goldfish review, and guide manual save to RDP.
---

# 业务需求四步渐进成文与金鱼评审（dop-req-docgen）

本技能与工作台右侧「智能生成业需文档」4 步工作区实时联动，专用于编写**业务需求文档**（默认需求分析阶段《业务需求说明书 V1.6》`business-req-v1.6`，可选项目立项阶段《业务需求方案 V1.6》`business-req-initiation-v1.6`）。

全流程分工：
- **主对话助手（本技能）**：携完整上下文与知识库证据，贯穿 STEP 1→2→3→4 协作澄清、构建大纲与逐节起草；
- **金鱼盲审（内置 `@heluo/forge-plugin-egm` 的 `/egm-review`）**：在 STEP 3「金鱼审大纲」与 STEP 4「金鱼终审」由用户按需唤起，以零前序上下文记忆专门挑刺遗漏场景、口径冲突与落地风险；
- **用户**：在右侧富文档画布直接原地修改文字/表格/插图、对比「重新生成」候选结果后点击替换，并在 STEP 4 手动确认保存至需求平台。

## 硬性纪律与红线

1. **只聚焦业务需求，不调 RDP 提示词模板**：沿用 `forge_workbench_kb_search`、`forge_workbench_doc_inspect` 与 `forge_workbench_docgen_sync`（详细参数见 [sync-contract.md](references/sync-contract.md)），不调用外部 RDP 提示词模板接口。紧贴 V1.6 业务需求定位（业务背景/目标、业务范围与流程、功能规则与口径、报表/收费/核算、业务非功能与指标），**严禁越界写成开发侧技术接口设计或数据库实现说明书**。
2. **正式业务文档体裁：严禁元叙述、严禁父章水话、严禁满篇待确认**：
   - **严禁 AI 写作说明/元叙述**：正文中禁止出现“本章旨在……”“为保证开发与验收口径一致，每一功能点统一包含五要素”“各节功能与第 X 章严格对应”“在正文中统一以【待补充】标注”等自我解说式套话，直接客观陈述业务规则；
   - **分组父标题不凑导读废话**：拥有子节的一级/二级分组标题（如「4 核心功能需求」下有 4.1~4.4）在 STEP 4 **跳过不调用 `upsert_chapter`**，由实质子节承载正文（后端自动汇总完成进度，Word 仍自动保留一级标题）；
   - **「默认+可配置」收敛原则，严禁自创 `A-1~A-6` 待确认编号**：常规运营与系统参数（频次上限、免打扰时段、渠道降级顺序、留存期限、批处理规模上限等）直接落为合理行业默认值并注明“支持按业务参数配置”，**禁止在正式正文中自造 `(待确认项 A-3)` 或堆砌 `【待补充】`**；仅对影响核心业务方向的极少数分歧（≤3 项）在 STEP 2 通过 `ask_user_question` 一次拍板收敛。
3. **精炼高效、小步快跑（3–5 分钟内一次成稿不断链）**：
   - 仅在切换大阶段或开始检索资料前调 1 次 `forge_workbench_docgen_sync(action="update_progress")`；**STEP 4 逐节写稿时严禁每节前再重复调用 `update_progress`**（`upsert_chapter` 后端会自动刷新进度与耗时估算）；
   - **单次工具调用入参严禁超过 ~2500 字**：
     - STEP 2 需求分析：每写完 1 节立即调 `upsert_analysis_section`（1 节 1 调）；
     - STEP 3 构建大纲：**实质内容节控制在 12–20 节**（含一级分组标题总计 ≤24 节），严禁单次 `set_outline` 超过 6 个节点；按一级大章分批调用 `append_outline_nodes`（第 1 批传 `replace: true`，最后一批传 `done: true`）；
     - STEP 4 初稿成文：每写完 1 个实质子节立即调 `upsert_chapter` 推到右侧画布；**单节优先用“精炼要点 + 规则表”表达（250–450 字/节，整篇 8,000–13,000 字）**，不写大段重复散文。
4. **「重新生成」候选不直接覆盖原文**：
   - 当用户从右侧某节的「重新生成」面板发起改写/扩写/精简/润色/纠错/补表时，**严禁直接覆盖原文**；必须调用 `forge_workbench_docgen_sync(action="propose_revision", sessionId, scope, sectionId, paragraphs, tables)` 将新版本推送到右侧「生成结果」框，由用户对比后点击「复制」或「替换」。
5. **严禁越权写回平台**：`forge_workbench_docgen_sync` 仅同步本地内存草稿工作区；**Word 导出与保存至需求平台（自动发版 0.1.0）由用户在右侧工作区手动触发**，严禁再调 `office_convert`、`office_render` 或外部脚本重复检查。
6. **内嵌插图禁搜本地磁盘**：用户在右侧粘贴或上传的插图由工作台内存资产库托管，**严禁使用 `glob`、`pwsh`/`bash` 或 `read_file` 在本地工作区或 `.dsh` 目录查找 `image.png` / `assetId` 文件**；在大纲与初稿中直接透传 `{ assetId, caption }` 即可。最后一个批次传 `done: true` 后无需再次调 `get_session` 回读校验。

---

## 四步渐进明晰执行流程

### STEP 1 → STEP 2：资料取证、多轮澄清与需求分析画布

1. **绑定会话与并行取证**：
   - 携带 `sessionId` 时先调 `update_progress(phase="analyze", stepLabel="正在检索知识库与参考资料...")`；无 `sessionId` 时先调 `init_session(phase="analyze")`。
   - 如有本地附件或关联需求文档，调 `forge_workbench_doc_inspect` 解析；提炼业务术语调 `forge_workbench_kb_search` 聚焦检索 1–2 次。
2. **多轮封闭澄清 + 逐节实时输出需求分析**：
   - 围绕业务痛点、量化目标、适用渠道/客群、核心流程、核算/合规边界发起 1–2 轮 `ask_user_question`，并同步 `clarification` 摘要；
   - 每完成 1 节立即调用 `forge_workbench_docgen_sync(action="upsert_analysis_section", phase="analyze", sectionId="ana-1"...)` 逐节推送「1 业务理解 / 2 业务范围 / 3 业务流程 / 4 关键约束与待确认项」到右侧 STEP 2 画布（不要攒齐再一次推），提示用户可在右侧直接原地修改文字/表格/插图、选择 V1.6 模板后点击「形成大纲文档」。

### STEP 3：分批构建可审阅的实质分级大纲（可选金鱼审大纲）

1. 收到「形成大纲文档」指令时，先调 `get_session` 读取用户在右侧 STEP 2 修改后的最新需求分析与模板；
2. 生成结构清晰、**内容扎实可直接审阅修改**的分级业务需求大纲：
   - **粒度**：实质内容节控制在 **12–20 节**（含一级大章分组总计 ≤24 节，聚焦业务需求，不越界拆写技术接口/数据库细节，不适用章节合并为单节标明「本次不涉及」）；
   - **分组父标题留空**：下挂子节的一级分组标题（如「1 业务理解与背景目标」「4 产品范围」）`guidance` 传 `""`，不写“总纲：三段式展开”这类空泛套话；
   - **实质子节写干货要点（禁写空洞方法论）**：每节写 **3–5 条具体业务要点（100–220 字）**，直接呈现客群、渠道、规则阈值、默认+可配置口径与边界，**严禁只写一句“以表格承载、说明与 XX 区别”这类让用户无从下手的虚话**；
   - **表格预填真实内容（禁空表壳）**：关键章节的 `tables` 必须预填 **2–4 行具体业务数据**（绝不留全空行骨架），让用户在大纲阶段就能直接修改单元格敲定业务口径；
3. **分批调用 `forge_workbench_docgen_sync(action="append_outline_nodes", phase="outline")`**：第 1 批传 `replace: true` 清空默认占位并推前 1–2 个一级大章（≤6 节），后续每批推 1 个一级大章（3–6 节，不传 `replace`，且连同该章子节点一次推完），**最后一批务必传 `done: true`** 收敛右侧同步状态；传完 `done: true` 后无需再调 `get_session` 回读；
4. 提示用户可直接在大纲画布里修改业务要点与表格内容、增删章节，或点击「🐟 金鱼审大纲」联动 `@heluo/forge-plugin-egm` 独立视角查漏补缺，确认后点击「生成文档初稿」。

### STEP 4：逐节精炼成文、重新生成对比替换与金鱼终审

1. **逐节生成（跳过父级分组标题、省去冗余 `update_progress`）**：先调 1 次 `get_session` 读回用户最新大纲，严禁擅自增删或改名章节；对**每个实质内容节（叶子节）**直接调用 `upsert_chapter(chapterId, level, heading, paragraphs, tables, images, diagrams, sourceRefs)`（**不要在每节前重复调用 `update_progress`**，也**不要给带有子节的纯分组父标题凑导读废话**）；每节聚焦业务口径与规则表（250–450 字/节），禁用元叙述与 `A-1`/`【待补充】` 占位词；
2. **响应「重新生成」**：收到某节重新生成请求后，调用 `forge_workbench_docgen_sync(action="propose_revision", scope, sectionId, paragraphs, tables)` 推送至右侧「生成结果」框供用户复制或替换；
3. **可选金鱼终审与交付**：全章完成后提示用户可在右侧点击「🐟 金鱼终审」联动 `@heluo/forge-plugin-egm` 做独立口径一致性审查，或直接填写文档名称、选择授权文件夹，在右侧下载高保真 Word 或一键保存至需求平台（自动发版 `0.1.0`）。
