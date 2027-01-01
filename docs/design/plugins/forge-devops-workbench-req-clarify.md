# DOP 工作台需求多轮澄清与文档交付详细设计

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-DESIGN-028A |
| 文档名称 | DOP 工作台需求多轮澄清与文档交付详细设计 |
| 版本 | V0.1.0 |
| 文档状态 | 草案 |
| 密级 | 内部 |
| 编制 | DSH 平台组（代拟） |
| 负责 | 平台组 |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-14 |
| 门禁 | G1 接口与模板契约核验；G2 宿主交付卡片与内网实机联调验收 |
| 模块状态 | 已实现（本地离线 63 项单测/守卫测试与 2 项挡板测试全绿；已完成基于脱敏 22-part `*.ooxml-shell.json` 与 `doc-brand-profile` PNG/文本注入的端到端模板渲染、动态 TOC 重建、原生 `flowchart`/`architecture`/`wireframe` 三类图示、`.docx`/`.pdf` 分章节文本与内嵌图隔离抽取及 `forge_workbench_doc_render` 分段草稿累加渲染机制验证；5 场景多轮离线评测及前期基于 OpenCode Go `deepseek-v4.1-flash` 的实机多轮澄清评测已通过；内网真实 DOP/RDP/知识库/AIC 品牌接口与双端实机验收待验） |

> 编制依据：依据 [DOP 工作台插件详细设计](forge-devops-workbench.md)（`CORP-DSH-DESIGN-028`）、[工作台数据、鉴权、工具与离线模拟契约](../../contracts/devops-workbench-contract.md)（`CORP-DSH-TOOLS-002` V0.2.0）与 [DSH 插件高阶规范](../../engineering/dsh-plugin-conventions.md)（`CORP-DSH-ENG-003`），结合 2026-12-03、2026-12-07 多轮内网 P0 真实 HTTP 探针及源码核验结果（覆盖需求知识库 RAG 语义检索、知识库列表状态筛选、RDP 模板下载、`rdp-ai` 生成管线编排、DOP 需求故事分页与附件二进制流下载、企业文档品牌接口 `/aic/api/workbench/doc-brand-profile`）以及本机目标 DSH 宿主 `0.2.2-rc.5`（见 [.dsh-version](../../../.dsh-version)）原生能力实查结果（`dsh-tool-ask-user`、`dsh-attachment-local`、`dsh-skill-office`、`dsh-client-ui-deliverables`、`dsh-client-ui-chat` `turnTail` 与 `dsh-client-ui-file-actions`）编制；RAG 多条命中顶层结构及未来鉴权变更、基线宿主客户端插槽实机表现与二期写回接口仍待实测验收。
>
> 关联文档：[总体架构](../../architecture/platform-architecture.md)、[需求与场景基线](../../requirements/requirements-baseline.md)、[逐模块设计索引](../README.md)、[DOP 工作台插件详细设计](forge-devops-workbench.md)、[工作台数据、鉴权、工具与离线模拟契约](../../contracts/devops-workbench-contract.md)、[DSH 插件高阶规范](../../engineering/dsh-plugin-conventions.md)、[企业研发套件详细设计](forge-engineering.md)。

## 1. 结论

`@heluo/forge-plugin-devops-workbench` 的需求域采用 **「通用原子 Tool 打底 + 随包 `req-clarify` Skill 管方法论（预解析静态模板规范） + 随包脱敏 OOXML 模板壳（`*.ooxml-shell.json`）结合品牌接口动态渲染 + 薄工作台 UI 与对话交付卡片」** 四要素松耦合架构落地多轮需求澄清与规范文档交付闭环：底层在原有 6 个只读工具基础上增配 6 个高复用原子工具（直查需求知识库 RAG 语义检索、DOP 需求附件列举与隔离下载、`.docx`/`.pdf` 只读分章节解析与内嵌图抽取 `forge_workbench_doc_inspect`、固定语义模板目录与按需同步缓存、确定性模板壳套壳成文 `forge_workbench_doc_render`、交付文档校验与元数据发布）；中层以随包 `req-clarify` Skill 及预解析模板参考文档（`references/tpl-business-req-v1.6.md`、`references/tpl-business-req-initiation-v1.6.md`）在澄清开局即明确目标模板章节与全部标准表头（无需每次调用工具从 RDP 下载或现拆大纲），按“先查平台与知识库事实、再以 `ask_user_question` 开展多轮封闭式收敛、拍板后直接调用 `forge_workbench_doc_render` 套壳渲染生成官方版式 `.docx`（自动注入 `/aic/api/workbench/doc-brand-profile` 返回的 PNG Logo 与企业/部门称呼）并发布卡片”的方法论推进；顶层将需求页签入口收敛为单一按钮与极简弹窗（固定语义模板 ID `business-req-v1.6` 与 `business-req-initiation-v1.6`，结合品牌简称动态呈现展示名称；支持 0..N 个平台来源与点击/拖拽本地文件或原型图，页脚默认勾选「开启新会话」并配 `?` 说明提示，点击「生成提示词」一步直达写入目标会话草稿箱并挂载原生附件、同步保持右侧工作台开启，不自动发送），并在对话回复末尾经 `conversation.chat.turnTail` 渲染专属「需求文档交付卡片」，一期提供「下载 Word (.docx)」与「侧边栏预览」，二期在卡片动作上平滑扩展「保存至需求管理平台（RDP）」（在保存确认层再由用户决定是否智能标注需求条目）。

## 2. 目标与非目标

- **目标**：
  - 统一入口与极简启动：将需求页签原有双入口收口为单个「需求澄清与编写」入口；弹窗仅保留固定双业务需求模板（`business-req-v1.6` / `business-req-initiation-v1.6`）、业务诉求、可选 0..N 份平台参考资料（按品牌 `uiLabels` 动态渲染为 `<rdpPlatformName> 文档` 与 `<dopPlatformName> 需求与附件`）与支持点击/拖拽的本地文件栏（确认后随提示词同步新建会话并自动带入新会话输入框附件栏）。
  - 会话上下文隔离：默认通过宿主 `uiWorkspace.openWorkspace` + `conversation.input.requestDraftInitialization` + `createDrafts`/`addAttachments` 在干净新会话草稿箱写入提示词与本地附件，避免历史对话上下文污染需求澄清与文档生成效果。
  - Tool 与 Skill 清晰分层：知识库 RAG 检索、DOP 需求附件下载与模板缓存管理保持通用原子 Tool，全场景均可调用；多轮澄清策略与按章成文规范沉淀到可独立替换与按需加载的 `req-clarify` Skill，避免提示词膨胀与流程硬编码。
  - 原生组件最大化复用：多轮封闭式提问与最终确认拍板直接复用 DSH 原生 `ask_user_question`；本地文件解析与 Word 读写复用原生 `dsh-attachment-local` 与 `dsh-skill-office` / `dsh-tool-office`；收敛后通过 `conversation.chat.turnTail` 卡片提供 Web 一键下载（优先 `workspaceFiles.readBytes` + `fileActions.save`，缺省时自动走同源受控下载端点）与右侧栏预览。
  - 公版零敏感与动态品牌注入：仓库内零真实机构名称、零真实部门名、零内网域名、零真实 Logo 图片二进制与零敏感测试样本；公版随包内置 2 份纯净明文 `.template.json` 结构规格及 2 份剥离敏感文字并置空 1×1 占位 PNG 的 22-part 原版 `.ooxml-shell.json` 模板壳（`source: 'cached-shell'`），常规成文无需等待 RDP 下载与 XML 解析，运行时结合 `/aic/api/workbench/doc-brand-profile` 自动注入企业真实 PNG Logo、机构简称与部门称呼，并支持 `forceRefresh: true` 手动刷新在线实体 `137` 母版。
- **非目标**：
  - 严格不修改 DSH 宿主核心代码、对话内核与内建 React 组件源码；不依赖默认关闭的可选实验包 `@deepseek-ai/dsh-action-cards`。
  - 不在 Host 侧自建独立二层 LLM 对话状态服务或重实现 `office-docx` 解析器；不把多轮澄清整个黑盒封装成单一工具。
  - 启动弹窗中**不设置**「导出 Word / 标注条目 / 保存至需求管理平台」等交付偏好勾选项；本地文件不经过工作台自身 HTTP 接口上传或留存服务端，仅通过宿主原生对话附件机制挂载至目标新会话。
  - 一期保持平台只读，**不执行**向 RDP 或 DOP 平台创建/保存需求文档、拆分条目或智能标注写操作（留待二期经 `@heluo/forge-core-policy` 门禁与实机契约确认后接入）。
  - 一期暂不引入强制卡死每一轮提问的工具级状态机校验（先行以 Skill 约束 + 原生 `ask_user_question` 落地，后续若实测模型易跳过收敛检查，再在 `forge_workbench_doc_deliver` 交付卡口追加纯函数检查）。

## 3. 需求与依赖

| 需求/验收 | 关系 | 说明 |
|---|---|---|
| [需求基线](../../requirements/requirements-baseline.md) §2.3 / N7 | 支撑与约束 | 延伸需求梳理与文档工程流能力，严守不修改 DSH 核心代码（N7） |
| [DOP 工作台详细设计](forge-devops-workbench.md) §4.1 / §5 | 模块演进 | 属于 `@heluo/forge-plugin-devops-workbench` 需求域一期深化与架构收口，复用现有双轨客户端与安全基线 |
| [工作台契约](../../contracts/devops-workbench-contract.md) §3.4.1 / §4–§6 | 契约依据 | 严格对齐 RAG `200 空体`、大整数精度、知识库 `knowledgeBaseStatus=2`、实体 `137` 与 DOP 附件下载协议 |

| 依赖 | 类型 | 版本约束 | 缺失时的行为 |
|---|---|---|---|
| `@deepseek-ai/dsh` `tools` / `slots` / `locale` | 宿主核心能力 | 见 [.dsh-version](../../../.dsh-version) | 缺乏基础服务时不注册对应工具或前端视图，不影响其他已启用扩展 |
| `@deepseek-ai/dsh-tool-ask-user`（`ask_user_question`） | 宿主内置交互工具 | Web `standard` preset 默认启用 | Skill 指引回退为 Markdown 编号选项文本收集用户回答，不阻断澄清主流程 |
| `@deepseek-ai/dsh-attachment-local` & `dsh-skill-office` | 宿主附件与 Word 能力 | Web 默认启用 | 无法自动处理本地附件或直接导出 `.docx` 时，`doc_deliver` 检查缺档并向用户明确提示缺失能力与补救路径 |
| `@deepseek-ai/dsh-skill`（`skills.registerProvider`） | 宿主可选 Skill 服务 | 宿主可挂载 | `src/index.mjs` 动态探测缺失时不抛错不阻塞启动，4 个原子工具与工作台弹窗仍可用 |
| `uiConversation` / `remote:workspaceFiles` / `fileActions` | 宿主客户端可选服务 | 随 [.dsh-version](../../../.dsh-version) | `client.js` 动态检测：缺失 `uiConversation` 时不挂载 `turnTail` 卡片；缺失 `fileActions` 时下载按钮无缝回落至同源受控 HTTP 下载端点 |
| `@heluo/forge-core-iam`（`iam`） | 同仓认证服务 | `workspace:*` | 未登录时 DOP/RMP/附件/模板拉取一律 Fail-Closed 报 `UNAUTHORIZED`；内置中性母版仍可供纯离线单测与草稿参考 |

## 4. 扩展形态与边界

| 项 | 内容 |
|---|---|
| 形态 | 隶属于 `@heluo/forge-plugin-devops-workbench` 的需求域增强（Host ESM 工具/服务/路由 + 随包 Skill pack + 中性空白母版资源 + 浏览器单文件 `client.js` 扩展槽） |
| 运行位置 | 本机 Host（RAG/RMP/DOP HTTP 读取、附件隔离落盘、模板缓存、`.docx` 校验与交付索引） + 浏览器单文件 `client.js`（单入口极简弹窗、`conversation.chat.turnTail` 交付卡片、`tool.call.toolview` 过程行） |
| 目标 DSH 与 SDK | 随仓库根 [.dsh-version](../../../.dsh-version)（客户端交互与交付接口于 2026-12-04 依据本机 0.2.2-rc.5 安装包实查核验，基线发行版实机表现待验收） |
| 使用的 seam 或服务 | 既有 `sidebarRightTabs`、`slots`、`conversation.input`、`tools.register`、`webServer.register`；新增可选 `ctx.skills.registerProvider`、`ctx.uiConversation.events.register`、`conversation.chat.turnTail`、`tool.call.toolview`、`ctx.remote.workspaceFiles.readBytes`、`ctx.fileActions.save` |
| 不修改的核心 | `@deepseek-ai/dsh`、`dsh-client-ui-deliverables`、`dsh-client-ui-user-questions`、`dsh-action-cards` 及 `@heluo/forge-engineering-bundle` 代码不变 |

### 4.1 Tool 与 Skill 分层原则

对照全仓既有模式（`@heluo/forge-plugin-devops` / `@heluo/forge-plugin-gitee` 聚焦确定性工具底座、`@heluo/forge-engineering-bundle` 以随包 Skill 编排研发方法论，工作台提示词再跨包串联两者），本需求采纳**三层松耦合分工**：

| 层次 | 载体 | 职责边界 | 设计依据 |
|---|---|---|---|
| **能力底座（通用原子 Tool）** | `src/domains/requirement/` 下的 6 个 `forge_workbench_*` 新增原子工具 | 承担知识库语义检索、附件隔离下载、`.docx`/`.pdf` 只读解析与内嵌图抽取（`forge_workbench_doc_inspect`）、母版同步、`.docx` 确定性套壳生成与交付登记；只做**确定性 I/O、安全边界检查与协议归一** | 工具 Schema 每步常驻模型上下文，保持少而精、与“澄清流程”解耦，使写方案、评审或日常开发提问也可直接查知识库 RAG 或解析文档内嵌图 |
| **方法论编排（随包 Skill）** | `@heluo/forge-plugin-devops-workbench` 随包 `skills/req-clarify/` | 承载“事实先行 → 融合 `grill-me` 与三分区状态机的多轮收敛 → 确认书拍板 → 按母版章节生成 Word → 调用交付工具”的完整 SOP | Skill 目录仅占一行摘要、加载时才注入指令与写作参考，避免把 300+ 行规则塞进用户消息；同时支持工作台、直接拖附件对话与 `/req-clarify` 三入口一致进入，不把流程规则锁死在插件 JS 代码中 |
| **交互与交付壳（薄 UI）** | `client.js` 单文件视图与 `prompts.mjs` | 仅做工作台极简入口弹窗、生成短引子写入草稿箱（不自动 `send()`），以及在 `turnTail` 渲染带「下载 Word (.docx)」按钮的交付卡片 | 多轮提问直接复用宿主原生 `ask_user_question` 卡片，避免重复造轮子与状态割裂；将“导出/保存动作”后置到成文后的卡片上，减少启动前心智负担 |

`req-clarify` 随 `@heluo/forge-plugin-devops-workbench` 同包注册（而非挂到 `@heluo/forge-engineering-bundle`），保证仅安装工作台的组合即可完整跑通闭环；当与 `@heluo/forge-engineering-bundle` 并装时，宿主 `dsh-skill` 按独立 skill 名自然合并目录，无重名冲突。

### 4.2 包内新增与演进模块地图（遵循 `CORP-DSH-ENG-003`）

后端延续 `src/shared/` ← `src/domains/requirement/` ← 顶层装配入口单向依赖；浏览器端延续 `client.js` 零相对导入与 `// §N` 段落锚点架构：

| 目录 / 文件 | 归属轴 | 职责与安全红线 |
|---|---|---|
| `src/domains/requirement/kb-api.mjs` | 需求域数据源 | 实现双轨语义检索（配置了 `runtime.ekbConfig` 时优先直连 `POST /ekb/api/openapi/ai/v1/vector/search`，支持需求库/架构库 `scope` 与 `minScore` 阈值过滤 `0.002` 低分噪声，失败自动降级代理 `POST /rdp/vpgatway/aiprovider/api/llm/search` 含 200 空体归一化）、18–22 位长整型预字符串化、`listPageByDocVer`（`knowledgeBaseStatus=2` 口径及 `..docx` 规整）与 `downloadDoc` |
| `src/domains/requirement/attachment-stage.mjs` | 需求域受控附件暂存 | 封装 `/asd/api/requirement/{id}/attachment` 与 `/attachment/download`（使用附件 UUID），将附件流落盘至隔离工作区临时子目录，强制文件名净化、20 MiB 单文件上限、防路径穿越及 `dispose()` 全量清理 |
| `src/domains/requirement/doc-inspector.mjs` | 需求域只读文档解析与抽图 | 实现 `forge_workbench_doc_inspect` 后端：纯 Node 内置模块零依赖解析 `.docx` 与 `.pdf`，按章节（或 PDF 按页）抽取纯文本、表格 Markdown 行与 `ToUnicode` 中文字符；将合法 PNG/JPEG/GIF/WebP 内嵌图提取至隔离临时目录（`dispose`/`onConfigChange` 自动清理）并按章节汇总 `imageCount`/`imageSummary`/`visionGuidance`（老 `.doc` 拒收并提示转 `office_convert`） |
| `src/domains/requirement/template-store.mjs` | 需求域模板目录与壳缓存管理 | `listTemplates()` 常态零调用实体 `137`、直接以固定语义 `templateId`（`business-req-v1.6`/`business-req-initiation-v1.6`）结合 `brandProfile.orgShortName` 返回目录（`forceOnline: true` 按需走在线）；`resolveTemplateBuffer()` 按“本地预置目录 > 随包 22-part 脱敏 `.ooxml-shell.json` + 品牌档案（`cached-shell`） > 显式 `forceRefresh: true` 在线 `downloadDoc` 与持久化缓存 > `.template.json` 兜底”解析，并在 `fetchTemplate()` 中补充随包标准章节大纲树 |
| `src/domains/requirement/doc-renderer.mjs` & `ooxml.mjs` | 需求域确定性母版渲染与 OOXML 引擎 | 实现 `forge_workbench_doc_render` 后端：支持单次直出与分段草稿累加（`stage: 'append' \| 'render'`、`draftId` 句柄、有界 12 份/20 批/2 MiB/30 分钟 TTL 暂存与渲染期并发互斥锁）；基于 `ooxml-shell` 母版与预提 `styleProfile`（含精确 `colWidths`），无损保留主题、样式、`numbering.xml`、页眉页脚与封面版式，替换品牌占位符并按 `extentCx`/`extentCy` 注入真实品牌 PNG Logo；动态重写正文配套的 Word TOC 目录缓存（清除模板占位条目，保留目录 `<w:sectPr>` 分节符并关联正文 `_TocWb*` 书签与 `PAGEREF`）；支持通过 `buildDiagramXml` 将 `sections[].diagrams`（`flowchart` 泳道流程 / `architecture` 分层功能分布图 / `wireframe` 12 栅格页面线框）渲染为原生可编辑 Word 表格图形 |
| `src/domains/requirement/deliverable.mjs` | 需求域交付校验与登记 | 实现 `forge_workbench_doc_deliver` 校验（路径规范化、`.docx` 后缀、非空 ZIP 魔数 `PK\x03\x04` 及关键部件检查）与内存 `deliveryId` 短时索引，提供无 `fileActions` 时的同源受控下载支撑 |
| `src/domains/requirement/req-clarify-skill.mjs` | 需求域 Skill 提供方装配 | 按 `forge-engineering` 同款安全解析规范校验并注册随包 `skills/req-clarify/`；使用 `WeakMap` 实现同 `ctx` 幂等注册与 `ctx.effect` 释放 |
| `skills/req-clarify/SKILL.md` 及 `references/*.md` | 随包 Skill 实体资源 | 声明 `req-clarify` 主指令正文及按需加载的《封闭式澄清收敛规范》《V1.6 通用编写要点》和 2 份预解析静态模板规范（`tpl-business-req-v1.6.md`、`tpl-business-req-initiation-v1.6.md`） |
| `assets/templates/*.template.json` 与 `*.ooxml-shell.json` | 随包明文母版规格与脱敏壳资源 | 2 份明文 UTF-8 业务需求中性结构规格（`business-req-v1.6.template.json` 41 标题 14 表、`business-req-initiation-v1.6.template.json` 12 标题 5 表）+ 2 份 22-part 原版脱敏 OOXML 模板壳（`*.ooxml-shell.json`，含合法闭合 `documentShell`、占位标签、`styleProfile` 表列宽指纹及 1×1 透明占位 PNG，零真实机构词与图片二进制） |
| `src/domains/requirement/{tools,prompts,routes,service}.mjs` | 需求域对外聚合接口 | 扩展 6 个新增原子 Tool（含 `forge_workbench_doc_inspect` 与 `forge_workbench_doc_render`）、升级 `req.clarify.start` 引导读取预解析模板规范、挂载 `/templates`、`/requirements/:id/attachments`、`/deliverables/:deliveryId/download` 路由 |
| `src/index.mjs` | Host 顶层装配入口 | `inject` 维持 `[]`；以动态可选绑定探测并挂载 `skills` 服务，并在插件卸载时联动清理暂存附件目录与交付索引 |
| `client.js` | Browser 单文件 UI（P1） | 保持零相对 ESM 导入与 `// §1`–`// §8`；将 `// §6.1` 与 `// §5.5` 收敛为「需求澄清与编写」单入口弹窗；新增 `// §6.8` 锚点注册 `forge-req-deliverables` 事件投影、`conversation.chat.turnTail` 交付卡片与 `tool.call.toolview` 过程行 |

## 5. 接口与配置

本功能保留 `@heluo/forge-plugin-devops-workbench` 既有 `DEFAULTS` 4 项基础配置（`enabled`、`apiBaseUrl`、`authMode: 'iam'`、`requestTimeoutMs`）不变，同时通过 `DEFAULT_EKB_CONFIG` 内置内网开箱即用的 5 项非敏感功能性默认参数（`tenantId`、`appId`、`requirementKbIds`、`architectureKbIds`、`ipPort`）与 `minScore: 0.35`（`userId` 优先取配置/环境变量并默认动态推导当前 IAM 会话身份，不硬编码个人邮箱），支持通过插件 `ekb` 对象或环境变量 `HELUO_EKB_TENANT_ID` / `HELUO_EKB_APP_ID` / `HELUO_EKB_USER_ID` / `HELUO_EKB_REQ_KB_ID` / `HELUO_EKB_ARCH_KB_ID` / `HELUO_EKB_IP_PORT` / `HELUO_EKB_MIN_SCORE` 在运行期逐字段覆写；默认均复用同一 `apiBaseUrl`。外部 HTTP 字段细节均以 [工作台契约](../../contracts/devops-workbench-contract.md) §3.4 为唯一真源。

### 5.1 新增通用原子模型工具契约

新增 6 个需求澄清、文档解析与成文工具统一在 `src/domains/requirement/tools.mjs` 声明，通过 `src/tools.mjs` 汇总注册；失败一律经 `toolFailure` 输出脱敏可判别错误信封（不隐藏异常，不泄露本机真实 home 目录外路径与任意凭据）。

```ts title="新增 6 个原子工具导出接口（示意）"
export interface KbSearchArgs {
  query: string;                              // 必填，RAG 语义检索语句
  scope?: 'requirement' | 'architecture' | 'all'; // 可选，EKB 直连范围（默认 requirement）
  knowledgeIds?: string[];                    // 可选，显式覆盖纯数字知识库 ID 列表（禁连字符拼接）
  topK?: number;                              // 可选，返回上限（1–20，默认 8）
  minScore?: number;                          // 可选，阈值 [0, 1]（EKB 直连默认 0.35 过滤低分噪声）
  mode?: 'auto' | 'ekb' | 'proxy';            // 可选，路由策略（默认 auto：直连优先、失败自动降级代理）
  expandDocName?: string;                     // 可选，命中 sourceName 后反查 doc_id 并拉取整篇 docx 文本摘要
  maxExpandChars?: number;                    // 可选，整篇展开最大字符数（默认 12000，上限 32000）
}

export interface RequirementAttachmentsArgs {
  requirementId: string;           // 必填，原效需求 ID 或编号
  action: 'list' | 'download';     // 必填：列举附件元数据或下载到会话可读受控目录
  attachmentId?: string;           // action === 'download' 时必填（32 位附件 UUID）
}

export interface DocInspectArgs {
  filePath: string;                // 必填，本地或工作区可访问的 .docx / .pdf 文件路径
  extractImages?: boolean;         // 可选，是否抽取内嵌 PNG/JPEG/GIF/WebP 到隔离目录供 read_image 读取（默认 true）
  maxImages?: number;              // 可选，单文档最大落盘图片张数（0–24，默认 24）
  maxChars?: number;               // 可选，各章节纯文本累计字符上限（2000–40000，默认 24000）
}

export interface TemplateFetchArgs {
  action: 'list' | 'fetch';        // 必填：列出可用模板或同步并校验指定模板母版
  templateId?: string;             // action === 'fetch' 时可选，默认业务需求说明书 V1.6
  includeOutline?: boolean;        // 默认 true，从 docx 提取 Heading1~5 章节树
  forceRefresh?: boolean;          // 默认 false，是否强制刷新本地持久化缓存
}

export interface DocRenderArgs {
  stage?: 'render' | 'append';     // 可选，默认为 'render'；'append' 暂存分批章节返回 draftId，'render' 合并渲染并出卡
  draftId?: string;                // 可选，续写或终批渲染 stage='append' 返回的草稿句柄（省略时为单次直出或新建首批草稿）
  docTitle?: string;               // 单次直出与首批 stage='append' 必填；同一 draftId 后续批次可省略继承
  templateId?: string;             // 可选，目标模板 key 或在线 ID（默认 business-req-v1.6）
  outputPath?: string;             // 可选，目标 .docx 输出路径；省略时写入受控安全目录
  coverSubject?: string;           // 可选，替换封面 XX业务 / XX项目 占位符
  version?: string;                // 可选，修订表版本号（默认 V1.0.0）
  date?: string;                   // 可选，修订表日期（默认当天）
  author?: string;                 // 可选，编制人
  reviewer?: string;               // 可选，审核人
  revisionSummary?: string;        // 可选，首条修订摘要
  sections?: Array<{
    level?: number;
    heading: string;
    paragraphs?: string[];
    tables?: Array<{ caption?: string; headers?: string[]; rows?: unknown[][]; colCount?: number; matrixRows?: unknown[][] }>;
    diagrams?: Array<{ type: 'flowchart' | 'architecture' | 'wireframe'; title?: string; description?: string; note?: string; layers?: unknown[]; steps?: unknown[]; layout?: Record<string, unknown> }>;
  }>;                              // 单次直出与每次 stage='append' 必填非空；终批 stage='render'（带 draftId）可省略以仅对已暂存草稿成文
  sourceRefs?: string[];           // 可选，引用来源摘要（同一草稿多批传入自动合并去重）
  reqCode?: string;                // 可选，关联需求号
  markdownPath?: string;           // 可选，配套 Markdown 稿路径
  autoDeliver?: boolean;           // 默认 true，仅 stage='render' 生效，渲染后自动校验并发布交付卡片
}

export interface DocDeliverArgs {
  docTitle: string;                // 必填，生成文档标题
  templateName: string;            // 必填，所用需求模板名称
  docxPath: string;                // 必填，已生成并落盘的 .docx 路径（须在授权工作区或安全输出目录内）
  markdownPath?: string;           // 可选，配套 Markdown 稿路径
  sectionCount?: number;           // 可选，已生成一级/有效章节数
  sourceRefs?: string[];           // 可选，引用来源摘要（如需求号、RMP 文档名、RAG 命中篇名、本地附件名）
  reqCode?: string;                // 可选，关联需求号（预留供二期卡片「保存至需求管理平台」默认预填）
}
```

逐工具边界约定：
1. **`forge_workbench_kb_search`**：支持双轨语义检索：配置 `ekbConfig` 且存在目标库 ID 时优先直连 `POST /ekb/api/openapi/ai/v1/vector/search`（按 `minScore` 过滤约 `0.002` 低分噪声并支持 `scope` 选择需求库或架构规范库，故障时 `auto` 模式自动降级代理）；默认/降级调用 `POST /rdp/vpgatway/aiprovider/api/llm/search`（`HTTP 200` 空体结构化返回 0 命中）。对 `pageId`/`spaceId`/`pageContentId` 保持字符串类型返回，避免 18 位长整数精度失真。指定 `expandDocName` 时对 `..docx` 双点号文件名自动规整并调 `listPageByDocVer` + `downloadDoc` 提取纯文本摘要（截取不超 `maxExpandChars`）。
2. **`forge_workbench_requirement_attachments`**：`action='list'` 查询 `/asd/api/requirement/{id}/attachment` 返回附件清单（`attachmentId`、`fileName`、`fileSize`、`uploadDate`）。`action='download'` 以 `attachmentId` 调用 `/asd/api/requirement/{attachmentId}/attachment/download` 流式写入隔离暂存目录（安全文件名 + 唯一前缀防覆盖，限额 20 MiB），返回 `{ ok: true, localPath, fileName, contentType, byteSize, needsDocConvert }`；若为老 `.doc`（OLE2/extension `.doc`）则置 `needsDocConvert: true` 并明确指引下一步调用宿主 `office_convert` 转换为 `.docx` 再调 `forge_workbench_doc_inspect` 解析。
3. **`forge_workbench_doc_inspect`**：纯只读 `.docx`/`.pdf` 分章节解析与内嵌图片隔离抽取工具。强校验文件常规性（拒收符号链接/目录/含 NUL/越界路径/超 20 MiB）、双检扩展名与 ZIP/`%PDF-` 魔数（`.doc` 明确提示先调 `office_convert`）。`.docx` 按 `Heading1~5` 切分章节、转换表格为 Markdown 行并同时提取正文与表格内图片；`.pdf` 按页解析 `FlateDecode` + `ToUnicode` 文本与 `/DCTDecode`/8-bit RGB/Gray 位图（不受支持滤镜或外链图片显式标注 `readableByVision: false`）。输出每节 `imageCount`、提取文件路径、宽高、`imageSummary` 与双路径 `visionGuidance`：支持图像输入的模型按需调 `read_image`，纯文本模型则精准告知用户某节含 N 张图未识别并提示切换模型或口述。
4. **`forge_workbench_template_fetch`**：可选的母版同步与核验工具（日常澄清已内置静态预解析参考规范，无需每轮调用解析）。`action='list'` 过滤并排序保留 2 类业务需求模板；`action='fetch'` 按“本地预置官方目录 > 持久化缓存/在线 `downloadDoc` > 随包升级公版母版”三级解析 `.docx` 母版（传 `forceRefresh: true` 可强制重刷在线缓存），严禁对其调用 `getTabContent`。
5. **`forge_workbench_doc_render`**：**首选确定性成文工具**。基于所选物理样式母版，在 Node 侧零依赖毫秒级无损套壳生成 `.docx`：完整继承原母版封面图文、`styles.xml`、`numbering.xml`（自动剥离标题手工序号防止双号）、`header*/footer*` 与标准配色/合并表格，动态重建对应正文章节与 `_TocWb*` 书签的 TOC 目录缓存、按 `sections[].diagrams` 生成原生可编辑流程图（`flowchart`）、分层功能分布图（`architecture`）与页面低保真线框（`wireframe`），替换封面主题与修订历史并注入目录刷新标记，默认 `autoDeliver: true` 一步发布交付卡片。支持**单次直出**与**分段草稿累加（`stage: 'append' \| 'render'` + `draftId`）**双模式：长文档可拆为 2–3 批串行调用，单批载荷控制在 4–6 KB 以内以规避流式网关超时，同一 `draftId` 渲染期间加互斥锁防止并发覆写，失败时保留草稿供重试，成功后销毁草稿句柄。`stage: 'render'` 返回 `ok: true` 后即代表文档校验通过，严禁再调 `office_convert`、`office_render`、`pwsh` 或外部工具二次转图拆包。
6. **`forge_workbench_doc_deliver`**：在未调用 `doc_render` 或通过 `office-docx` 二次精修 `.docx` 后使用：检查 `docxPath` 常规文件/魔数/ZIP 结构/目录白名单并发布/刷新 `deliveryId` 与 `turnTail` 交付卡片。

### 5.2 同源 HTTP 新增路由

所有新增端点沿用 `src/http.mjs` 统一同源认证与 `x-forge-workbench-request: 1` 请求头防 CSRF 校验：
- `GET /api/forge-devops-workbench/templates`：返回弹窗模板下拉列表（在线实体 `137` 过滤保留的 2 类业务需求模板，或离线内置 2 份业务需求模板，标注 `source: 'online' | 'bundled'`，默认项为需求分析阶段业务需求说明书 V1.6）。
- `GET /api/forge-devops-workbench/requirements/:id/attachments`：返回指定原效需求的附件列表，供前端勾选多源参考资料时展开联动勾选具体附件。
- `POST /api/forge-devops-workbench/prompt/build`（扩展动作 `req.clarify.start`）：校验输入参数 `{ templateId, templateName, idea, rmpDocs[], requirements[], localFiles[] }`；允许仅填诉求、仅选平台资料或仅附带本地文件，四者**不可同时全空**。生成的提示词仅包含模板名称、阶段适用提示、诉求全文、已选平台对象 ID/标题、已选附件 UUID 及已附带本地文件摘要，并显式指示调用 `req-clarify` Skill。
- `GET /api/forge-devops-workbench/deliverables/:deliveryId/download`：受控下载兜底路由；校验 `deliveryId` 合法存在且对应本地文件未越界篡改后，以 `Content-Type: application/vnd.openxmlformats-officedocument.wordprocessingml.document` 与 RFC 5987 `Content-Disposition: attachment` 流式下发；文件已移走或过期返回 HTTP `404` JSON。注意该路由经 `src/http.mjs` 强制校验同源 `connection` 鉴权与 `x-forge-workbench-request: 1` 请求头，不可直接用于浏览器 `<a href>` 或 `window.open`，调用方须通过 `fetch` 携带请求头拉取 Blob 后下载。

### 5.3 `req-clarify` Skill 规范（随包 `skills/req-clarify/`）

- **注册规范**：`name: req-clarify`，YAML frontmatter 仅保留平铺键值对并由单测按 `forge-engineering` 规则校验；注册策略设为 `{ modelInvocable: true, userInvocable: true }`。主 `SKILL.md` 控制在 150 行以内，详细提问表格、V1.6 五层大纲写实示例拆入 `references/clarification-protocol.md` 与 `references/v16-writing-guide.md`。
- **四阶段核心行为准则**：
  1. **阶段 1 · 并行静态规范读取 + 相关性先滤后取证与多模态分层**：
     - 首轮并行读取目标预解析静态规范（`references/tpl-business-req-v1.6.md` 或 `references/tpl-business-req-initiation-v1.6.md`）并聚焦开展 1–2 次 `forge_workbench_kb_search`；
     - 对勾选的平台参考资料先按标题与摘要过滤相关性后再决定是否读取正文与下载附件，已被排除的无关文档/附件名称仅在对话确认书中提及，**严禁写入最终 Word `sections` 或 `sourceRefs`**；
     - 自动纳入对话框或下载附件（`.doc` 先调 `office_convert`，`.docx`/`.pdf` 调 `forge_workbench_doc_inspect` 抽取分节文本与内嵌图）；支持图像输入模型对关键图调 `read_image`，纯文本模型则依据 `imageSummary` 在首轮澄清明确告知用户切换支持图片的模型或直接口述关键信息，成文阶段按模板通过 `sections[].diagrams` 产出原生 Word 功能分布图（`architecture`）、流程图（`flowchart`）与低保真原型线框（`wireframe`）。
  2. **阶段 2 · 高信息密度多轮封闭澄清（`grill-me` 决策树前沿 + 三分区状态机）**：
     - 内部追踪 `understood` / `ambiguous` / `missing`，通过 `ask_user_question` 高信息密度合并提问（2–3 轮收敛，每轮 3–5 题：至多 3 `blocking` + 1–2 `important`）。
  3. **阶段 3 · 硬收敛与确认书拍板**：
     - 输出《需求理解确认书》并用 `ask_user_question` 拍板。
  4. **阶段 4 · 确定性母版套壳成文与零冗余复查交付**：
     - 依据已确认内容流式组装结构化 `sections`、`tables` 与 `diagrams`，调用 **`forge_workbench_doc_render`**（完整 V1.6 文档优先按 2–3 批串行调用：`stage: "append"` 获取并复用 `draftId` 累加章节，末批传同 `draftId`、`stage: "render"` 与 `autoDeliver: true`；短文档 ≤10 节可单次直出；严禁同批并发操作同一 `draftId`）在母版上确定性渲染 `.docx`（同步完成动态目录重建）并发布交付卡片，`stage: "render"` 返回 `ok: true` 后立即交付结果，严禁再调用 `office_convert`、`office_render`、`pwsh` 等二次转图复查（不再额外调用原生 `present`）。

### 5.4 前端单入口极简弹窗与 `turnTail` 交付卡片设计

1. **需求页签入口简化与新会话写入（`client.js` `// §4`、`// §6.1` & `// §5.5`）**：
   - 页签顶部操作区由原来的 2 个按钮收敛为 **1 个主按钮「需求澄清与编写」**。
   - 弹窗仅包含 4 块简洁输入：
     - **目标文档模板**：单选下拉框，加载自 `/templates` 并经前端与服务端双重业务需求过滤排序（仅提供需求分析阶段与项目立项阶段 2 份业务需求模板），默认选中需求分析阶段《业务需求说明书（V1.6）》并随切换展示阶段适用说明；
     - **业务诉求 / 澄清说明**：自由文本输入框（不强制选平台资料；不选资料只填此栏即自然作为一句话新需求发起）；
     - **参考资料（可选，0 个 / 1 个 / 多个任意组合）**：支持同时检索并勾选多份 RMP 文档，以及勾选多个原效需求（勾选需求时展开联动显示 `/requirements/:id/attachments` 附件供按需带入）；
     - **本地参考文件 / 原型图（可选）**：提供统一拖拽区（`wb-clarify-file-dropzone`）及隐藏原生文件选择器（`wb-clarify-file-input`），支持直接拖入或点击弹出系统选择对话框选取本地 Word、PDF、Markdown、界面原型图，展示文件芯片并支持单独移除。
   - 弹窗页脚左侧提供默认勾选的 **`☑ 开启新会话`** 复选框（`wb-clarify-new-session-checkbox`）及小圆圈问号 **`?`** 提示（`wb-clarify-new-session-tip`，悬停/聚焦/点击展示说明：推荐开启新会话以避免旧对话历史干扰，生成效果更好；宿主不支持自动新建会话时自动禁用并提示写入当前会话），右侧主按钮文案为 **「生成提示词」**；弹窗内**不渲染**「导出 Word / 标注需求条目 / 保存至需求管理平台」等交付勾选项。点击「生成提示词」后**一步直达**写入目标会话草稿箱（默认通过宿主 `uiWorkspace.openWorkspace` + `conversation.input.requestDraftInitialization` + `conversation.createDrafts`/`addAttachments` 在全新干净会话中写入提示词并挂载本地附件；取消勾选时写入当前会话草稿箱）并关闭弹窗，**严格不自动 `send()`**；仅当直写失败（如工作区未选定）或宿主未暴露直写接口时，才回退弹出确认框供复制提示词兜底（需求/故事卡片动作仍保留预览确认框）。
   - **新会话自动保持右侧 DOP 工作台开启**：针对宿主 `sidebarRight` 的单会话隔离（per-session）绑定机制，`apply(ctx)` 顶层维护会话工作台跟随状态与安全重试句柄；无论通过弹窗新建会话还是用户点击左侧栏「+ 新会话」进入空白新会话，均通过 `sidebarRight.mounted` 监听并温和重试调用 `openTab('forge-devops-workbench')` 为新会话自动打开 DOP 工作台（切回已有其他页签的历史会话或同会话手动关闭后再切会话时不强弹，且超时不误弹抽屉）。
2. **对话流专属交付卡片（`client.js` `// §6.8`）**：
   - 在 `apply(ctx)` 阶段安全检测 `ctx.uiConversation?.events?.register` 是否存在；存在时注册 `kind: 'forge-req-deliverables'` 的 Turn 折叠器：同时识别同一 Turn 内工具名为 `forge_workbench_doc_render` 或 `forge_workbench_doc_deliver` 且 `isError !== true` 的 `tool/result`，解析其中的 `{ ok: true, delivery }` 结构放入该 Turn 数据（同路径自动去重）；
   - 向 `conversation.chat.turnTail` 注册列表卡片 `ForgeReqDeliverableCard`（`id: '@heluo/forge-plugin-devops-workbench:req-deliverable'`）：
     - 仅当当前 Turn 存在有效 `delivery` 记录时渲染，位于最终回复正文正下方、消息动作页脚上方，复用宿主圆角、边框与字体变量；
     - **卡片展示内容**：Word 文档标题与文件名、所选模板徽章、文件体积、参考来源胶囊标签（如有 `reqCode` 与关联资料数）；
     - **一期动作按钮**：
       - 主按钮 **`下载 Word (.docx)`**：优先通过宿主原生 `ctx.remote.workspaceFiles.readBytes(sessionId, { path: docxPath, ...(hostId ? { hostId } : {}) }, {}, signal)` 读出 `Uint8Array` 后调用 `ctx.fileActions.save({ url: ..., name: fileName, mediaType: DOCX_MIME, read }, 'download')` 触发浏览器原生下载（Desktop 端兼容另存为）；若当前运行环境未暴露 `workspaceFiles` 或 `fileActions`，自动降级为携带 `x-forge-workbench-request: 1` 请求 `/api/forge-devops-workbench/deliverables/${deliveryId}/download` 触发 `Blob` 下载并带明确失败与重试状态反馈；
       - 次按钮 **`侧边栏预览`**：直接调用 `owner.openFile(docxPath)` 在 DSH 右侧栏预览生成结果；
     - **二期扩展预留（一期界面零暴露）**：卡片组件结构与 `delivery` 模型预留 `reqCode`、`canSaveToRdp` 等扩展槽，二期启用后在卡片右侧增加「保存至需求管理平台」按钮，点击后弹出独立确认弹窗，在其中确认目标需求、文档名并由用户主动决定是否勾选「智能标注需求条目」，确认后再发起受控写入；
   - 同时向 `tool.call.toolview`（`key: 'forge_workbench_doc_render'` 与 `'forge_workbench_doc_deliver'`）注册单行过程视图，折叠展示文档名、模板名与渲染/校验状态；针对 `forge_workbench_doc_render` 的 `stage: 'append'` 中间响应展示「已暂存文档草稿（第 N 批，+X 节，累计 Y 节）」进度提示，且不在 `turnTail` 触发空白交付卡片。

## 6. 权限、凭据与数据

严格遵循 [工作台契约](../../contracts/devops-workbench-contract.md) §2、§6–§7 及 `CORP-DSH-ENG-003` P7–P8：

| 项 | 处理方式 | 生命周期 | 失败时 |
|---|---|---|---|
| 上游鉴权凭据 | DOP 原效附件/故事走 `ctx.iam.getAccessToken()` 裸头；RMP 模板列表/`downloadDoc`/`listPageByDocVer` 走 `rmp-sso` `_tk` Bearer；RAG 检索端点当前按内网探针适配并预留可选授权头注入，不新增任何配置级明文令牌 | 仅存 Host 进程内存，切换账号或卸载即清理，绝不传给浏览器 | 任一需登录上游返回 401/403 经刷新/重换 1 次仍失败时，明确 Fail-Closed 报 `UNAUTHORIZED` / `UPSTREAM_AUTH_DENIED` |
| 原效临时下载附件与交付索引 | 下载至按进程/插件作用域隔离的临时子目录（文件名经白名单清洗为安全文件名 + 随机前缀，禁用原文路径拼接，限额 20 MiB）；`deliveryId` 索引仅存进程内存（上限 100 条）且要求下载前复核真实路径白名单 | 随会话重置或 Host 插件 `dispose()` 递归删除暂存目录并清空内存索引 | 路径越界、非 `.docx`、非有效 ZIP 头、超出体积上限一律拒收，不交付半残文件 |
| 模板母版与脱敏底线 | 仓库 `assets/templates/*.template.json` 仅以纯明文 JSON 保留中性空白结构与 `Heading1~5`/表格样式，不含二进制、机构名、Logo 图片与任何真实业务数据，满足团队敏感扫描明文审计；企业环境在线 `downloadDoc` 拉取的母版仅缓存在本机运行时目录，不写回源码仓 | 运行时缓存随配置更改或插件重置失效 | 在线下载模板超时或未就绪时由规格实时构建内置对应中性 `.docx` 母版，并在结果元数据标明 `source: 'bundled'` |
| RAG 长整型与日志规范 | 对 `/api/llm/search` 原始文本响应先执行长整型字符串化后再 `JSON.parse`；日志仅记 `queryLength`、`hitCount`、`templateId`、`byteSize`、`durationMs` 与错误码 | 随宿主日志轮转策略 | 严禁把知识库 chunk 正文、附件正文、对话回答与令牌打入日志 |

## 7. 流程

### 7.1 端到端闭环时序

```mermaid
flowchart TD
  Start["工作台「需求澄清与编写」弹窗 或 对话区直接拖附件触发 /req-clarify"] --> Inject["填入草稿箱后用户发送（宿主 dsh-attachment-local 自动接管本地附件）"]
  Inject --> LoadSkill["Agent 加载 req-clarify Skill（按需读 references）"]
  LoadSkill --> Gather["阶段 1：静默多源取证（附件 / 需求故事 / RMP 大纲正文 / 原效附件下载 / forge_workbench_kb_search 直查 RAG）"]
  Gather --> NeedConvert{"本地或原效附件是否为老 .doc？"}
  NeedConvert -->|"是"| Convert["调原生 office_convert 转为 .docx 后读取"]
  NeedConvert -->|"否"| StateEval
  Convert --> StateEval["阶段 2：更新三分区状态（understood / ambiguous / missing）"]
  StateEval --> Converged{"ambiguous 为空 且 blocking missing 为空？"}
  Converged -->|"否"| Ask["按决策树前沿选 ≤3 blocking + 1 important 调 ask_user_question（2–4 封闭选项 + 推荐）"]
  Ask --> StateEval
  Converged -->|"是"| Confirm["阶段 3：输出《需求理解确认书》并用 ask_user_question 拍板确认"]
  Confirm -->|"用户补充调整"| StateEval
  Confirm -->|"用户确认生成"| RenderDoc["阶段 4：调 forge_workbench_doc_render 按样式母版确定性套壳生成 .docx 并自动交付"]
  RenderDoc --> Card["conversation.chat.turnTail 渲染交付卡片：下载 Word (.docx) / 侧边栏预览"]
```

### 7.2 并发、超时、取消与退出约定

1. **下载与检索超时及取消**：`kb_search`、附件下载与模板下载分别绑定独立的 `AbortController`（复用全局 `requestTimeoutMs`；二进制流下载放宽为 `Math.max(requestTimeoutMs, 30000)`，最大 60 秒）并透传工具调用传入的取消信号；中断时立刻销毁未写完的临时文件，不保留截断残片。
2. **弹窗与列表请求防竞态**：浏览器端选单拉取模板清单、原效需求及挂接附件沿用 Last-Request-Wins 请求序号校验，切换筛选或关闭弹窗时忽略过期回调。
3. **浏览器端下载防重入与渲染草稿串行互斥（P6）**：交付卡片上的「下载 Word (.docx)」按钮在下载进行期间进入单飞锁定（`pending` 禁用防连击），完成后或失败返回明确状态后再解锁，不并发触发多个重复下载；Host 侧 `doc-renderer.mjs` 对分段草稿限制有界容量（最多 12 份活跃草稿、单草稿最多 20 批、250 节及 2 MiB JSON 上限，30 分钟未更新自动过期回收），在 `stage: 'render'` 异步成文期间对目标 `draftId` 持有排他锁（并发写/重放报错 `CONFLICT_BUSY`），渲染失败自动释放锁并保留草稿供重试，成功后即时销毁草稿句柄。
4. **插件卸载清理**：`apply(ctx)` 注册 `ctx.effect` 清理钩子，在 Cordis 卸载、配置切换或插件重启时清空内存中 `deliveryRegistry`、未渲染的文档草稿映射、模板临时缓存映射并递归清理本次运行创建的临时附件目录与文档解析目录。

## 8. 失败模式

| 场景 | 行为 | 用户可见结果 | 是否可重试 |
|---|---|---|---|
| RAG `POST /api/llm/search` 返回 HTTP `200` 空响应体 | 归一为合法 0 命中（不抛 JSON 解析错误），告知模型“知识库无直接命中” | Agent 正常推进澄清，明确标识缺少知识库先例、基于现有材料提问 | 可调整关键词重试 |
| RAG 接口返回 HTTP `404` / `5xx` / 网络超时 | 工具返回可控脱敏失败信封 `UNAVAILABLE` / `UPSTREAM_SCHEMA_DRIFT`，不阻断其余来源澄清 | 模型可向用户说明知识库检索暂时不可用，继续基于已提供材料澄清 | 是 |
| RAG 接口未来启用鉴权后返回 `401` / `403` | 刷新并尝试注入配置令牌重试至多 1 次；仍失败返回 `UPSTREAM_AUTH_DENIED` | 提示知识库服务需要登录授权或当前权限未开通 | 重登或开通权限后重试 |
| 原效附件不存在（HTTP `400`）或体积超 `20 MiB` | 直接终止写入并删除空文件，返回 `ITEM_NOT_FOUND` 或 `PAYLOAD_TOO_LARGE` | 提示具体附件缺失或体积过大无法下载，建议手动导出后拖入对话附件 | 更换附件可重试 |
| 老 `.doc` 转换失败或无 LibreOffice 环境 | 工具提示 `office_convert` 执行失败详情，引导手动另存为 `.docx` 后附入对话框 | 用户看到明确文件格式提醒并可手动补传 | 转换/补传后可继续 |
| 在线 `downloadDoc` 获取模板失败 | 记录告警日志并透明降级返回随包 `assets/templates/*.docx` 中性空白母版与 `source: 'bundled'` | 正常完成 Word 导出，提示当前使用的是标准结构母版 | 配置内网连通后自动切回在线母版 |
| `forge_workbench_doc_render` 草稿不存在或已过期 | 返回 `ITEM_NOT_FOUND` 并提示可能已渲染完成、已过期或工作台已重置 | 模型重新从第 1 批 `stage: "append"`（不带旧 `draftId`）或单次直出生成，不产出坏文件 | 是 |
| `forge_workbench_doc_render` 同一 `draftId` 并发追加或重复渲染 | 返回 `CONFLICT_BUSY` 拒绝并发修改与重复提交 | 保护正在渲染的草稿不被竞态覆写；等待完成或失败解锁后按需重试 | 是 |
| `forge_workbench_doc_deliver` 校验失败（路径越界 / 非有效 `.docx` / 空文件） | 拒绝登记 `deliveryId` 并返回具名修正原因（`INVALID_DELIVERABLE`） | 模型看到报错后就地修复或重跑 `office-docx`，**不会在对话底部误出打不开的卡片** | 是 |
| 宿主缺少 `skills` / `uiConversation` / `fileActions` | `skills` 缺失仅降级工作台/工具；缺失 `fileActions` 时自动切至 `/deliverables/:deliveryId/download`；缺失 `uiConversation` 时隐藏卡片并以文本路径收尾 | 仍可在工作台、工具或同源下载路径中取回产物 | 是 |

## 9. 可观测性

所有新增日志严格遵守零敏感约束，仅写入脱敏事件与耗时统计，严禁记录任何正文、提问内容、答案文本或真实 Token：

| 事件 | 字段 | 去向 | 保留 |
|---|---|---|---|
| `workbench.kb.search` | `queryLength`, `hitCount`, `expanded`, `httpStatus`, `emptyBody`, `durationMs` | Host 诊断日志 | 随宿主日志周期 |
| `workbench.attachment.stage` | `requirementId`（脱敏/摘要）, `action`, `byteSize`, `needsDocConvert`, `outcome` | Host 诊断日志 | 随宿主日志周期 |
| `workbench.doc.inspect` | `format`（`docx` \| `pdf`）, `sectionCount`, `totalImageCount`, `extractedImageCount`, `unsupportedImageCount`, `textTruncated`, `outcome` | Host 诊断日志 | 随宿主日志周期 |
| `workbench.template.fetch` | `templateId`, `source`（`online` \| `bundled`）, `headingCount`, `outcome` | Host 诊断日志 | 随宿主日志周期 |
| `workbench.doc.render_draft` | `stage`（`append`）, `draftId`, `chunkIndex`, `addedSections`, `totalSections`, `outcome` | Host 审计 / 诊断日志 | 随宿主日志周期 |
| `workbench.doc.render` | `templateId`, `templateSource`, `sectionCount`, `tableCount`, `diagramCount`, `byteSize`, `autoDeliver`, `drafted`, `chunksMerged`, `outcome` | Host 审计 / 诊断日志 | 随宿主日志周期 |
| `workbench.doc.deliver` | `deliveryId`, `templateName`, `byteSize`, `sectionCount`, `sourceRefCount`, `outcome` | Host 审计 / 诊断日志 | 随宿主日志周期 |

## 10. 测试矩阵

| 层级 | 覆盖 | 命令 |
|---|---|---|
| 文档与仓库规则 | 本详设与契约编号唯一性、元数据、内部锚点、表格列宽与零敏感扫描验证 | `pnpm check:docs`、`pnpm check:repo`、`pnpm check:version` |
| 后端单元与安全边界测试 | `kb-api`（`200 空体` 判空、18 位长整型字符串保真、数组/包装/单对象兼容）、`attachment-stage`（路径防穿越、20 MiB 截断、`400` 错误映射、`dispose()` 清理）、`template-store`（OOXML `Heading1~5` 解析、离线母版回退）、`deliverable`（非 `.docx`/伪造 ZIP/越界拦截）、`req-clarify-skill`（frontmatter 校验、幂等装配、缺 `skills` 安全降级） | `node --test "packages/forge-plugin-devops-workbench/test/*.test.mjs"` |
| 结构守卫与变异防线 | 更新 `test/service-structure.test.mjs` 与 `test/client-structure.test.mjs`：单向依赖守卫、装配点零业务状态、`client.js` 零相对导入与 `// §6.8` 锚点符号归属校验及对应变异必败断言 | `node --test packages/forge-plugin-devops-workbench/test/service-structure.test.mjs packages/forge-plugin-devops-workbench/test/client-structure.test.mjs` |
| 独立挡板集成测试 | 扩展 `scripts/probe/mock-dop-server.mjs` 与纯合成脱敏夹具，验证 `/aiprovider/api/llm/search`、`listPageByDocVer?knowledgeBaseStatus=2`、`entityid=137` 模板列表、`downloadDoc` 中性 `.docx` 流、`/story/paged` 与 `/attachment/download` 全链路协议仿真 | `node --test tests/probe-mock-dop-server.test.mjs` |
| 产物与敏感扫描 | 验证发布 tarball 携带 `skills/` 与纯净明文 `assets/templates/*.template.json`，同时零泄漏 `scripts/probe/`、`test/`、内网域名及敏感图片；校验敏感扫描团队词库零命中、零二进制阻断 | `node scripts/audit-tarball.mjs` 与团队敏感词库只读检查 |
| 真实宿主与多轮自动化评测 | 在隔离 `DSH_HOME` 启动 DSH Web + 本地代理/真实推理模型 + `mock-dop-server.mjs` 验证完整交互闭环；同时通过 `scripts/probe/run-req-clarify-eval.mjs`（支持 `--offline` 5 场景评分校验与 `--live` 多轮工具调用闭环评测，覆盖动态 TOC 清理、相关性隔离、多模态降级与双原生图示产出）持续回归验证 | `node scripts/probe/run-req-clarify-eval.mjs --offline` / `--live` 与隔离浏览器实测清单 |

## 11. 打包、升级与回退

1. **包清单与随包资源**：`packages/forge-plugin-devops-workbench/package.json` 的 `files` 白名单在现有 `["src", "client.js", "cordis.patch.yml", "locale", "icon.svg", "README.md", "docs"]` 基础上已增列 `"skills"` 与 `"assets"`，随包分发 `req-clarify` Skill 与 2 份业务需求明文中性 `.template.json` 母版规格；`auditTarball` 确认包内零夹具、零内网域名、母版零机构图片与隐私属性。
2. **向后兼容**：新增的 6 个 Tool 仅作增量补充，原有 6 个只读 Tool 名称与参数契约保持不变；`forge_workbench_doc_render` 在省略 `stage` 与 `draftId` 时仍保持单次直出完全向后兼容；`POST /prompt/build` 在新增 `req.clarify.start` 的同时，保留卡片侧 `req.card.clarify_and_split` 与 `story.card.design_and_prep`；`skills`、`uiConversation` 与 `fileActions` 全部走动态可选探测，不影响低版本或不挂完整 UI 服务的运行模式。
3. **升级与回退**：升级覆盖包体即可无迁移生效，旧版已写入草稿箱的文本不受影响；如需快速停用或回退，在插件 `dispose` 后清理临时暂存目录，回退包版本或摘除相关注册即恢复，对既有插件无副作用。

## 12. 未决事项

| 问题 | 需要谁回答 | 影响 | 门禁 |
|---|---|---|---|
| `POST /rdp/vpgatway/aiprovider/api/llm/search` 在多条文档命中时，生产返回的顶层 JSON 是对象数组 `[{...}, ...]` 还是仅返回单条对象 `{...}`，或是包裹在 `{ data: [...] }` 中？ | 内网智能体 / 需求平台提供方 | 影响召回结果排序展示条数与去重策略（工具解析层将提前兼容三种形态，不阻塞开发） | G1 |
| `/rdp/vpgatway/aiprovider/api/llm/search` 后续若收紧免鉴权策略，预期采用裸头、IAM Bearer、还是 `_tk` Bearer？ | 需求平台 / AI 网关提供方 | 决定生产环境加鉴权时 `kb-api.mjs` 请求头默认注入链路 | G1 |
| 目标仓库基线 DSH 版本（[.dsh-version](../../../.dsh-version) `0.2.2-rc.5`）在 Windows / 银河麒麟 Web 与桌面端上，`uiConversation.events`、`conversation.chat.turnTail`、`remote:workspaceFiles` 与 `fileActions` 的实机兼容与样式表现如何？ | 本机基线实机探针与双端联调 | 决定直接走宿主原生文件读取下载还是启用同源 HTTP `/deliverables/:deliveryId/download` 下载通道 | G2 |
| 二期「保存至需求管理平台」按钮所需的 `saveDoc` 创建/覆写文档接口、实体 `56` 条目写入接口、「智能标注条目」调用协议与权限校验口径 | 需求管理平台提供方与安全策略组 | 仅影响二期受控写回交付与条目智能标注能力，一期本地生成与下载完全不受阻塞 | 二期 G2 |

## 13. 一期实施内容与实测边界

1. **波次 1 · 挡板契约底座与 3 个只读原子 Tool（已落地并离线验收）**：扩展 `mock-dop-server.mjs` 与纯合成脱敏夹具（覆盖 RAG 搜索含 200 空体与 18 位长整型、`listPageByDocVer` `knowledgeBaseStatus=2`、`entityid=137`、`.docx` 流与 DOP 需求附件流），落地 `kb-api.mjs`、`attachment-stage.mjs`、`template-store.mjs` 及对应 3 个只读 Tool 与单测。
2. **波次 2 · 随包预解析模板规范、脱敏 OOXML 模板壳、动态目录与原生图示引擎（已落地并离线验收）**：按最新官方 2 份业务需求模板产出全量脱敏明文 `.template.json` 规格（需求分析 9 章 41 标题 14 表 + 项目立项 7 章 12 标题 5 表）、22-part 脱敏 OOXML 壳 `*.ooxml-shell.json`（`source: 'cached-shell'`）与静态预解析参考 `tpl-business-req-v1.6.md` / `tpl-business-req-initiation-v1.6.md`，升级 `ooxml.mjs` 支持动态重构 TOC 目录缓存与正文 `_TocWb*` 书签绑定以及原生可编辑 `flowchart`/`wireframe` 图示渲染（`sections[].diagrams`）、`template-store.mjs`（常态零下载解析 + `forceRefresh: true` 在线刷新）、新增 `brand-profile.mjs`（`/aic/api/workbench/doc-brand-profile`）、`doc-renderer.mjs`（`forge_workbench_doc_render`）以及 `deliverable.mjs`（`forge_workbench_doc_deliver`）和对应单测；并已验证随包壳结合官方 PNG 渲染的 22 部件完整性、目录无旧占位符残留与双图渲染能力。
3. **波次 3 · 工作台单入口极简弹窗、动态平台称呼、多模态分层与 `turnTail` 下载卡片（已落地并离线验收）**：工作台需求页签收口为单入口「需求澄清与编写」弹窗（固定双语义业务需求模板 + 支持点击/拖拽本地文件 + 默认勾选「开启新会话」与 `?` 说明提示 + 「生成提示词」一步直达写入草稿箱与原生附件 + 新会话自动保持右侧工作台开启，草稿提示改由工作台自身 5 秒自消横幅提示且不触发宿主持久灰条），弹窗与工作台全局统一采用 `DOP`/`RDP`（经 `brandStore` 响应 `uiLabels`），强化 `req-clarify` 首轮并行取证、无关材料隔离、纯文本多模态降级与禁用产后二次复查规范，同步新增 `/templates`、`/requirements/:id/attachments`、`/deliverables/:deliveryId/download` 路由与 `// §6.8` 交付卡片及守卫用例。
4. **波次 4 · 隔离真机与自动化多轮澄清评测（已落地外网实测，内网实机待验）**：已完成 5 场景离线评测集与基于 OpenCode Go `deepseek-v4.1-flash` + 独立挡板的多轮实机澄清自动化验证（覆盖一句话新需求、无关参考材料隔离、图文多模态入参及 `flowchart`+`wireframe` 双图生成，所有目标案例均 100/100 通过且产后零冗余检查）；前期基线亦在隔离 DSH `0.2.2-rc.5` Web 跑通真浏览器全链路闭环；内网真实 DOP/RDP/知识库/AIC 品牌接口及 Windows/银河麒麟桌面端双端实机验收尚待内网环境复测完成。
