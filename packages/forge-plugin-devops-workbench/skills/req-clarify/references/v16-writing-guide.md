# 业务需求规范成文指南（V1.6 双模板通用）

本指南配套 `req-clarify` 技能，指导两类已发布业务需求模板的通用成文原则与 **`forge_workbench_doc_render`** 调用规范：
- 需求分析阶段《业务需求说明书（V1.6）》完整目录与 14 张标准表结构见 [tpl-business-req-v1.6.md](tpl-business-req-v1.6.md)；
- 项目立项阶段《业务需求方案（V1.6）》完整目录与 5 张特色表结构见 [tpl-business-req-initiation-v1.6.md](tpl-business-req-initiation-v1.6.md)。

## 1. 两类模板与确定性渲染引擎

工作台已预解析全部标准模板大纲及表格列头，并通过 `forge_workbench_doc_render` 直接基于**企业官方 `.docx` 母版或随包中性母版**执行无损套壳生成：
- **样式零丢失与动态目录重建**：引擎自动保留母版的页面边距、页眉/页脚与页码、封面企业图形、版本修订历史表、`Heading1~5` 多级自动编号、正文仿宋五号字体及表格表头配色；并在渲染阶段**自动重写 Word TOC 目录缓存（清除模板占位条目并绑定 `_TocWb*` 正文书签与 `<w:updateFields w:val="true"/>`）**；
- **标题自动编号防重**：模板已配置 `Heading1~5` 自动级号，传入 `heading` 建议直接使用纯章节名（如 `"背景"`、`"功能清单"`）；即使带编号前缀也会由渲染器自动去重，不会产生 `"1 1 需求概述"` 双编号；
- **不适用章节规范**：经澄清确认确不涉及的子节（如部分收费场景、凭证要素、核算场景、统计报表、数据埋点），**保留该标题并在正文写明「本次不涉及」**，禁止整段删除标准章节，也不得编造假口径。
- **原生功能分布图、流程图与低保真原型线框（`sections[].diagrams`）**：无需依赖生图大模型，也不需纯文字硬凑；所有图形均为 Word 原生可编辑表格示意（定位为清晰逻辑/低保真原型，不强求高保真系统物理视觉还原）：
  - `type: "architecture"`：面向立项模板 `[2.1] 功能分布图`，传入 `title` 与 `layers: [{ name, modules: [...], fill? }]`（模块可为纯字符串或 `{ name, tag?, items? }`）及可选 `note`，自动生成按层分色、自动折行跨行合并的功能分布图；
  - `type: "flowchart"`：面向 `[2] 业务流程`、`[3] 总体业务流程` 及 `[5] 业务功能 -> 业务流程`，传入 `title` 与 `steps: [{ label, role?, note?, branch? }]`，自动渲染带泳道角色标记、流向箭头 `↓` 与分支规则备注的纵向流程图；
  - `type: "wireframe"`：面向新建或改版界面功能（`[5] 业务功能 -> 操作步骤`），传入 `title` 与 `layout: { pageTitle?, navTabs?, filters?, cards?, tableColumns?, actions?, blocks? }`，自动渲染 12 栅格页面低保真线框（窗口标题栏、导航页签、查询条件、指标卡、数据列表与底部动作条）。

- **分段草稿累加模式（防长流超时）**：针对完整 V1.6 需求文档，请避免一次性塞入数十节超大嵌套 JSON 参数，改用 `stage` + `draftId` 顺序串行拆分（禁止同一回合并发调用同一 `draftId`，单批体积控制在 4–6 KB）：
  - **需求分析 V1.6（推荐 3 批）**：① `stage: "append"`（传 `docTitle`、`templateId: "business-req-v1.6"`、封面/修订元信息及第 1–4 章，获取 `draftId`）→ ② 传同一 `draftId` + `stage: "append"`（第 5 章业务功能、字段表与 `flowchart`/`wireframe`）→ ③ 传同一 `draftId` + `stage: "render"` + `autoDeliver: true`（第 6–9 章，合并渲染并发布卡片）。
  - **项目立项 V1.6（推荐 2 批）**：① `stage: "append"`（第 1–4 章，含 `architecture` 功能分布图与 `flowchart` 总体流程图）→ ② 传同一 `draftId` + `stage: "render"` + `autoDeliver: true`（第 5–8 章，含容灾安全与双维效益表）。
  - **短文档（≤10 节）**：可省略 `stage`/`draftId` 直接单次调用渲染。

## 2. 数据真实性与防编造红线

1. **严禁伪造外部数据与机构标识符**：不虚构具体机构全称、真实部门名、真实生产接口 URI、内网 IP 或真实员工信息；
2. **严禁凭空编造非功能阈值与效益金额**：性能要求（TPS/并发/耗时）、容灾指标（RTO/RPO）与业务运营目标额仅填入用户确认或知识库明文依据；未约定者统一写「沿用企业同级别系统常规基线，本次无新增特殊指标要求」；
3. **占位尖括号必须替换**：`<业务/模块名称>`、`<一级功能名称>`、`<二级功能名称>` 必须替换为澄清后确认的真实模块与功能名称，所有字段表中的示例行不得残留模板示例文本；
4. **产后零冗余检查**：`forge_workbench_doc_render`（`autoDeliver: true`）返回 `ok: true` 即已完成动态目录重建、样式封包、ZIP 完整度校验与工作台交付卡发布；**严禁事后再调用 `office_convert`、`office_render`、`pwsh`、Word COM 或 LibreOffice 转图、转 PDF 或拆包验证**。仅当用户明确要求额外人工局部排版微调时，才调用 `office-docx` 编辑副本后用 `forge_workbench_doc_deliver` 刷新。
5. **相关性门禁与防串题**：若勾选的平台需求、RDP 文档、本地附件或知识库命中内容与当前业务诉求不属于同一业务域，严禁将其背景、条款、甚至「已排除某材料」的文档/附件名写入最终 Word 的「背景」「实施必要性」、正文功能章节或 `sourceRefs`（排除说明仅留存对话确认书阶段），确保交付 Word 纯净聚焦单主题。
6. **业务语言隔离**：正文须使用业务角色、业务对象与业务规则语言编写，严禁将底层源码文件路径（`*.mjs` / `*.py` / `*.yml`）、内部工程脚本名或联调 Mock 调试字段抄入业务背景。

## 3. 交付前自检清单

调用 `forge_workbench_doc_render` 前核对以下 7 项：
1. 章节层次与所选阶段模板匹配（需求分析 V1.6 展开到 12 子项；项目立项 V1.6 聚焦立项必要性、分系统功能范围、非功能容灾与业务/管理效益双表）；
2. 已完全替换所有占位符，合并表（如服务模式、敏感数据安全评估、RTO/RPO）`colCount` 与 `matrixRows` 列网格一致；
3. 已确认的收费、凭证、核算、授权、敏感数据脱敏评估结果均已完整落表或明确声明「本次不涉及」；
4. 传齐 `docTitle`、`templateId`、`coverSubject`、`sourceRefs` 与 `reqCode`（如有），使交付卡片信息完整可溯源；
5. 「背景」与「实施必要性」仅陈述与本轮主题直接相关的业务事实，无无关参考资料串题、无底层源码路径及联调调试痕迹；
6. 按模板补齐结构化图示 `sections[].diagrams`：立项方案（`business-req-initiation-v1.6`）在「2.1 功能分布图」配 `architecture`、在「3 总体业务流程」配 `flowchart`；需求说明书（`business-req-v1.6`）在「2 业务流程」及核心子功能「业务流程」配 `flowchart`、在涉及新建或改版界面的「操作步骤」配低保真 `wireframe`（避免不涉及模块的空画）；
7. **精简思考 + 分段直出**：确认拍板后禁止在思考中预先草拟全文；完整 V1.6 长文档优先按 2–3 批串行调用 `forge_workbench_doc_render`（前批 `stage: "append"` 获取 `draftId`，末批同 `draftId` 传 `stage: "render"`、`autoDeliver: true`），缩短单步流式参数生成耗时，避免长流请求被网关空闲断开。
