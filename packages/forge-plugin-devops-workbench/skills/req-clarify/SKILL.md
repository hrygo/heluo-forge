---
name: req-clarify
description: 面向企业研发多源输入开展事实先行与多轮封闭式需求澄清，收敛拍板后基于预解析模板规范调用确定性渲染器生成官方样式 Word（.docx）并发布交付卡片；适用于工作台发起需求澄清、主对话附带文档/截图讨论需求或 /req-clarify 显式触发。
---

# 需求多轮澄清与规范文档交付（req-clarify）

围绕目标业务需求模板（当前支持 2 类业务需求模板：**需求分析阶段《业务需求说明书（V1.6）》** 适用常规需求及存量优化，固定 `templateId: business-req-v1.6`；**项目立项阶段《业务需求方案（V1.6）》** 适用新项目立项，固定 `templateId: business-req-initiation-v1.6`），整合用户业务诉求、对话框附件、DOP 需求与附件、RDP 在线文档及需求知识库（RAG）开展多轮收敛澄清，形成真实、完整、合规且 100% 保留官方母版样式的 Word（`.docx`）交付文档。

## 硬性边界与行为原则

1. **事实先行，工具能查不问用户**：凡可通过只读工具与需求知识库查证的平台背景、历史规则、关联单据或同类先例，必须优先检索核实，不得反问用户。
2. **模板结构前置固化，禁止重复拉取解析**：两份业务需求模板的大纲、全部标准表格及原生 OOXML 样式母版壳已随包预置缓存（并在成文时自动从品牌接口注入真实机构名称、封面 Logo 与部门名）；**全程无需向需求平台获取链接、下载或解析模板**。严禁对模板调用 `forge_workbench_rmp_section_read` 或 `forge_workbench_rmp_outline_read`。
3. **封闭收敛，严禁编造**：业务口径、阈值、渠道、收费/核算、权限或异常策略缺失时不得自行臆测；优先通过宿主 `ask_user_question` 给出 2–4 个互斥候选选项与推荐项供用户点选。
4. **只读平台，零越权写回**：一期严格只读 DOP、RDP 与需求知识库；不得在未经授权时写入/覆盖需求管理平台单据或模板正文。
5. **母版套壳成文与卡片独占交付**：拍板后调用 **`forge_workbench_doc_render`**（短文档 ≤10 节可单次直出；完整 V1.6 长文档默认拆为 2–3 批通过 `stage: "append"` + `draftId` 分段暂存，末批传同 `draftId` 与 `stage: "render"`、`autoDeliver: true` 合并渲染）基于随包原版样式母版壳与企业品牌档案确定性生成 `.docx`（自动重建目录并绑定书签）并一步发布交付卡片（不从零手写 `python-docx` 新建样式，也不重复调用原生 `present`）。
6. **禁止产后无效二次验证**：`forge_workbench_doc_render` 在 `stage: "render"` 返回 `ok: true` 即已完成动态目录重建、封面/Logo 注入与 OOXML 校验，**严禁事后再调用 `office_convert`、`office_render`、`pwsh`、LibreOffice 或 Word COM 对成品 `.docx` 转图、转 PDF 或拆包复查**，应当立即向用户简洁交付结果。
7. **相关性过滤与业务语境隔离**：对用户勾选的平台参考资料、本地附件及知识库（RAG）检索结果，进入澄清与写作前须逐项判定与本轮核心业务诉求的主题相关性；**明显无关、跨业务域或仅作泛参考的材料严禁写入「背景」「实施必要性」、正文功能章节或 `sourceRefs`**（被筛选排除的无关文档编号与附件名称**只可在对话确认书中向用户说明已忽略，严禁写入最终生成的 Word 文档正文中**）。业务需求文档面向业务与立项评审，严禁将底层源码路径（如 `*.mjs`、`*.py`、`workflows/*.yml`）、构建脚手架细节或联调 Mock 内部标识抄入业务背景。

## 四阶段执行协议

### 阶段 1：并行静态读表 + 相关性先滤后取证与多模态分层

1. **并行首轮拉取与静态模板读表（提速关键）**：
   - 若目标是需求分析阶段《业务需求说明书（V1.6）》（默认），立即读取 [业务需求说明书 V1.6 预解析规范](references/tpl-business-req-v1.6.md)；
   - 若目标是项目立项阶段《业务需求方案（V1.6）》，立即读取 [业务需求方案 V1.6 预解析规范](references/tpl-business-req-initiation-v1.6.md)；
   - 与上述静态模板读取**同轮并行**调用 `forge_workbench_requirement_read`、`forge_workbench_rmp_outline_read` 及 **1–2 次聚焦** `forge_workbench_kb_search`，避免串行空等耗时。
2. **对话框与下载参考文档解析及多模态分层降级**：
   - 自动纳入当前会话用户附加或经 `forge_workbench_requirement_attachments` 下载的 `.docx` / `.pdf` / Markdown / 界面原型图：
     - 老旧二进制 `.doc` 先调宿主 `office_convert` 转为 `.docx`；
     - **对 `.docx` 与 `.pdf` 文档优先调用 `forge_workbench_doc_inspect`** 按章节（或 PDF 按页）读取文字、表格，并将内嵌图片提取到隔离临时目录（同时返回每节 `imageCount`、`imageSummary` 与 `visionGuidance`）。
   - **支持图像输入的模型**：对独立截图或 `forge_workbench_doc_inspect` 解出 `filePath` 的关键界面/流程图图片按需调用 `read_image` 识图，提取页面区域、筛选字段、表格列头、按钮动作与流程分支，沉淀为后续 `sections[].diagrams` 规格；
   - **纯文本模型或图像输入受限**：若运行时提示不支持图片，或 `forge_workbench_doc_inspect` 返回 `totalImageCount > 0` 但当前模型无法看图，**严禁重复调用、盲猜图内细节或报错重试**，须在首轮澄清前言中向用户清晰告知「文档 `<sectionLabel>` 含 `N` 张图未识别（当前模型不支持图片识别），请切换支持图片的模型以启用自动识图，或直接补充说明图片中的关键区块/字段/流程分支后继续」，成文时仍使用 `sections[].diagrams` 输出原生可编辑 Word 低保真线框与流程图。
3. **平台关联对象按相关性过滤后取证**：
   - 对用户勾选或关联的 DOP 需求、RDP 大纲与附件清单，**先根据标题与摘要判定相关性；明显无关的噪音材料直接跳过，禁止盲目下载无关附件或拉取无关正文**。
   - 确认相关后再按需调 `forge_workbench_requirement_attachments`、`forge_workbench_story_read`、`forge_workbench_rmp_section_read`（自动识别 `<p class="nodata"></p>` 占位）。
4. **知识库 RAG 精准直查**：提炼核心业务术语调用 `forge_workbench_kb_search`（默认 `scope: "requirement"`；涉及架构/接口规范查 `"architecture"` 或 `"all"`），**全过程聚焦控制在 1–2 次精准查询内**；仅在高相关命中需全文依据时传 `expandDocName`。若返回 0 命中，明确标注「无直接历史先例」后继续，不把低相关命中凑进背景。

### 阶段 2：高信息密度多轮封闭澄清（决策树前沿 + 三分区状态机）

对照阶段 1 读取的模板规范持续维护三分区状态（细节规则按需读取 [封闭式澄清与收敛协议](references/clarification-protocol.md)）：
- `understood`：已从各来源或用户回答确认，标注出处；
- `ambiguous`：不同来源互相冲突或存在多解分支；
- `missing`：目标模板必需但所有来源均未说明，分级为 `blocking` / `important` / `nice`。

提问规则：
1. 每轮沿决策树上游到下游收敛，**力争 2–3 轮高信息密度合并提问完成收敛**：将同阶段决策（主流程规则、异常口径、边界范围及关键页面要素）打包成单轮 `ask_user_question`（每轮 **3–5 题**：严控至多 3 个 `blocking` + 1–2 个 `important`），避免单题挤牙膏式碎问。
2. 每题提供 **2–4 个实质互斥选项**，用 `"(Recommended)"` 标出结合知识库研判的推荐答案并简述影响；若涉及「收费/凭证/核算/报表/埋点」等专项通常不涉及，可合并提供打包确认选项。
3. 若用户明确表示某维度按行业或推荐方案处理，立即固化为显式假设并移入 `understood`，不再追问。
4. 若当前环境不具备 `ask_user_question` 工具，降级为结构化 Markdown 编号选项清单收集回答。

### 阶段 3：硬收敛检查与《需求理解确认书》拍板

仅当 `ambiguous` 集合为空且全部 `blocking` 级 `missing` 清零时进入拍板阶段；不得提前跳步生成 Word：
1. 输出简明结构化的 **《需求理解确认书》**，依次列明：业务目标与背景、受众角色与渠道范围、核心业务流程与规则清单（含必要流程图/低保真原型要点）、收费/凭证/核算/报表/埋点涉及说明（或立项双维效益）、非功能与安全管控要点、引用知识库依据，以及 `nice` 级显式假设清单。
2. 再发起最后一次 `ask_user_question` 确认：提供「确认无误，按目标模板生成 Word（.docx）并交付」`"(Recommended)"` 与「补充或调整上述某项结论」选项。确认后再进入阶段 4。

### 阶段 4：母版套壳渲染与交付卡片一步发布

1. **精简思考、分段草稿累加直出（提速防长流断连）**：拍板确认后仅需在思考过程中做极简结构核对（几百字内），**严禁在思考过程中预先草拟整篇正文、表格内容或逐节复述**；对照 [V1.6 通用编写要点](references/v16-writing-guide.md) 与对应静态模板规范，流式组装 `sections`（包含五级标题、正文段落、完整列头的 `headers`/`rows` 或合并 `matrixRows` 表格，以及按需附带的原生 **`diagrams[]`**：`architecture` 分层功能分布图、`flowchart` 业务流程图、`wireframe` 页面低保真线框），确保无占位尖括号与虚构数据，不适用子项保留标题并标注「本次不涉及」。短文档（≤10 节）可单次调用 `forge_workbench_doc_render` 直出；**完整 V1.6 长文档默认拆分为 2–3 批串行调用（严禁同轮并发操作同一 `draftId`）**：
   - **需求分析 V1.6（推荐 3 批）**：第 1 批传 `stage: "append"` 与封面/修订元信息（`docTitle`、`templateId: "business-req-v1.6"`、`coverSubject`、`version`、`author`、`revisionSummary`、`sourceRefs`、`reqCode`）+ 第 1–4 章，取得 `draftId`；第 2 批传同 `draftId` 与 `stage: "append"` + 第 5 章业务功能、字段表、业务流程图与原型线框；第 3 批传同 `draftId`、`stage: "render"` 与 `autoDeliver: true` + 第 6–9 章收尾并一步出 `.docx` 与交付卡片。
   - **项目立项 V1.6（推荐 2 批）**：第 1 批传 `stage: "append"` 与封面/修订元信息（`templateId: "business-req-initiation-v1.6"`）+ 第 1–4 章（含 `architecture` 功能分布图与 `flowchart` 总体流程图），取得 `draftId`；第 2 批传同 `draftId`、`stage: "render"` 与 `autoDeliver: true` + 第 5–8 章（含容灾安全与双维效益表）完成渲染出卡。
2. **交付收口**：
   - `stage: "render"` 自动动态重建 Word TOC 目录并关联正文书签，保留母版封面、版本修订表、页眉页脚与页码、五级自动编号及表格配色，写入 `.docx` 并同步发布工作台交付卡片；
   - **返回 `ok: true` 后直接向用户简要交付成文结果、输出路径与待决假设清单，严禁任何事后转图、截图或脚本反解检查**。
3. **特殊定制精修（仅用户显式要求）**：仅当用户明确要求额外人工排版微调时，才使用 `office-docx` 编辑 `docxPath` 后调用 `forge_workbench_doc_deliver` 刷新交付卡片。
