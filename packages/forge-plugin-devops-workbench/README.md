# @heluo/forge-plugin-devops-workbench

状态：可用（本地实现、离线单测与进程外脱敏挡板已覆盖；目标企业 DOP / RDP / 知识库 / AIC 品牌接口与多端实机验收见[工作台设计](../../docs/design/plugins/forge-devops-workbench.md)与[实现与验证记录](../../docs/design/plugins/forge-devops-workbench.md#实现与验证记录)）。

> 河洛（Heluo Forge）企业 DOP 研发协同工作台扩展：面向需求、项目、研发、测试、交付（CICD）与洞察 6 大业务域；当前开放总览看板，并在工作台默认展示「需求、研发、交付、洞察」4 个领域页签（「需求」域已支持 7 路待办与三大进展板、多轮需求澄清、知识库双轨 RAG、本地参考文档/原型图解析、模板化 Word `.docx` 交付卡片及 12 个工作台模型工具；「研发」域已支持四角色用户故事与下挂系统变更父子卡片、原台直跳与复用 `@heluo/forge-plugin-devops` 变更提示词链路一键开始开发；交付/洞察展示二期只读占位卡，项目与测试暂隐藏并保留在 6 域 schema 中）。

## 核心能力与概览

| 项 | 内容 |
|---|---|
| 包名 / 形态 | `@heluo/forge-plugin-devops-workbench` · DSH Host + Web Client 插件（`cordis.patch.yml` + `src/index.mjs` + `client.js`） |
| 前置依赖 | 须在同一 profile 安装并启用精确匹配的[企业底座](../forge-enterprise-bundle/README.md)；兼容宿主版本见 `package.json` 的 `engines.dsh` |
| 核心职责 | 右侧常驻工作台（待处理流程 5-Tab 分页/搜索汇聚、三大进展板、轻量化分队筛选与动态品牌标签）；需求与故事深读、单入口「需求澄清与编写」（自动新建会话写入草稿箱并带入本地附件）；随包 `dop-req-docgen` / `dop-story-split` Skill 与脱敏模板壳确定性渲染 `.docx`；对话流 `turnTail` 交付卡片；DOP 裸头与 RDP `/sso`（`_tk` 内存缓存）双轨请求及同源 HTTP 代理 |
| 不负责 | 不修改 DSH 核心代码；不内置真实企业域名、真实机构图片或内置 Mock 数据；不接受静态 Token 替代 IAM 会话；当前不向远端 DOP/RDP 平台发起修改或创建写入，也不自动发送对话消息 |
| 关联设计 | [主详细设计](../../docs/design/plugins/forge-devops-workbench.md) · [需求澄清与文档交付详设](../../docs/design/plugins/forge-devops-workbench-req-clarify.md) · [数据与模拟契约](../../docs/contracts/devops-workbench-contract.md)（验证边界见[设计索引](../../docs/design/README.md#22-实现与验证入口)） |
| 多人并行开发 | 新增/扩展项目、研发、测试、交付（CICD）、洞察等业务域前，请先阅读 [DOP 工作台多人并行开发规约与代码审查避坑指南](../../docs/design/plugins/forge-devops-workbench-dev-guide.md) 与 [DSH 插件高阶规范](../../docs/engineering/dsh-plugin-conventions.md) |

## 目录结构与核心入口

| 路径 | 职责 |
|---|---|
| `src/index.mjs` | Host Cordis 装配入口（`inject = []`，可选绑定 `iam` / `connection` / `devops` / `gitee` / `webServer` / `tools` / `skills`，兼容严格代理并在销毁/变更配置时清理缓存与临时目录） |
| `src/service.mjs` | 无状态薄装配服务门面（P2）：零可变状态变量，协调 `session-runtime` 与各业务域实例 |
| `src/http.mjs` | 同源 HTTP 路由聚合器（前缀 `/api/forge-devops-workbench`，强制 `x-forge-workbench-request: 1` 头、`no-store`、`nosniff`、零 CORS、128 KiB 请求体上限） |
| `src/tools.mjs` / `portal-links.mjs` / `prompt-builder.mjs` | 面向大模型的 12 个工具聚合入口、安全外链构造入口与 5 类标准化提示词路由分派表 |
| `src/shared/` | 运行时中枢与基础设施：`config.mjs`（含四层端点与 `ekb` 双轨配置）、`runtime-config.mjs`、`preferences.mjs`（6 域 schema、默认展示 `requirement`/`dev`/`delivery`/`insight`、历史 `efficiency -> insight` 迁移及旧单域内置预设升级）、`session-runtime.mjs`、`dop-oidc-exchange.mjs`（`POST /uam/api/auth/oidcExchange` 短期会话换票与单飞内存缓存）、`dop-client.mjs`、`rmp-sso.mjs`（单飞换票与代次防脏回写）、`brand-profile.mjs`（`/aic/api/workbench/doc-brand-profile` 品牌图片校验与 `uiLabels`）、`cli-bridge.mjs`、`errors.mjs`、`url-safety.mjs`、`prompt-utils.mjs`、`tool-helpers.mjs` |
| `src/domains/overview/` | 总览业务域：待处理流程 5-Tab（旧版流程/新版流程/需求平台/测试平台/ITSM）与三大进展板聚合、单 Tab 分页/筛选及安全跳转（`api.mjs` / `links.mjs` / `service.mjs` / `routes.mjs` / `tools.mjs`） |
| `src/domains/requirement/` | 需求业务域：需求/故事查询、`kb-api.mjs`（EKB 直连与 RDP AI 代理双轨 RAG）、`attachment-stage.mjs`、`doc-inspector.mjs`（`.docx`/`.pdf` 分章节解析与内嵌图隔离抽取）、`template-store.mjs`、`ooxml.mjs`、`doc-renderer.mjs`、`deliverable.mjs`、`path-guard.mjs`、`req-clarify-skill.mjs`、`links.mjs`、`prompts.mjs`、`service.mjs`、`routes.mjs`、`tools.mjs` |
| `src/domains/dev/` | 研发业务域：四角色研发用户故事查询、故事下挂系统变更懒加载与模式字典缓存、主办/辅办故事及系统变更安全外链构造（`api.mjs` / `links.mjs` / `service.mjs` / `routes.mjs`） |
| `skills/dop-req-docgen/` & `skills/dop-story-split/` | 随包业务需求文档生成与用户故事拆分 Skill（`SKILL.md` 及 `references/sync-contract.md` 工作区同步契约） |
| `assets/templates/` | 2 份业务需求明文结构规格（`*.template.json`）与 2 份 22-part 脱敏原版 OOXML 模板壳（`*.ooxml-shell.json`） |
| `client.js` | Web 客户端单文件 bundle（零相对 ESM 导入、`// §1`–`// §8` 区块划分、`// §6.1`–`// §6.6` 6 域分区、`IMPLEMENTED_DOMAINS`/`EXPOSED_DOMAINS` 开放「需求/研发/交付/洞察」四页签、`// §6.7` 视图注册表、`// §6.8` 对话交付卡片与 `tool.call.toolview`、`brandStore` 与 `useDialogA11y` 无障碍 Hook） |
| `locale/` & `docs/` | 中英文界面语言包（`zh.json` / `en.json`）与用户向单屏详情页（`docs/DETAIL.zh.md` / `docs/DETAIL.en.md`） |
| `cordis.patch.yml` | 随包补丁层（经 `heluo-devops-workbench-gate` 挂入底座装配门） |
| `test/` | 包内单元测试、文档渲染验证、结构隔离守卫（`service-structure.test.mjs` / `client-structure.test.mjs`）与设计 Token 门禁（`design-tokens.test.mjs`） |

## 能力与接口总览

### 模型工具（12 个）

除 `forge_workbench_doc_render` 在本地工作区写盘输出 `.docx` 与 `forge_workbench_doc_deliver` 登记本机交付卡片索引外，其余 10 个工具均为只读/解析工具；全部工具不修改远端 DOP/RDP 平台数据：

| 工具名 | 所属域 | 性质 | 说明 |
|---|---|---|---|
| `forge_workbench_todo_summary` | 总览域 | 只读 | 查询待处理流程 5-Tab（旧版流程/新版流程/需求平台/测试平台/ITSM）与三大进展板汇总 |
| `forge_workbench_requirement_read` | 需求域 | 只读 | 读取需求详情、负责人、关联 RDP 文档与外链 |
| `forge_workbench_story_read` | 需求域 | 只读 | 读取用户故事详情、验收标准与关联变更号 |
| `forge_workbench_rmp_doc_search` | 需求域 | 只读 | 经 RDP `/sso` 检索需求文档列表 |
| `forge_workbench_rmp_outline_read` | 需求域 | 只读 | 读取单篇 RDP 文档大纲树 |
| `forge_workbench_rmp_section_read` | 需求域 | 只读 | 读取 RDP 文档指定章节正文 |
| `forge_workbench_kb_search` | 需求域 | 只读 | EKB 直连 / RDP 代理双轨需求与架构知识库 RAG 检索 |
| `forge_workbench_requirement_attachments` | 需求域 | 只读/暂存 | 列举 DOP 需求附件或下载至隔离暂存子目录 |
| `forge_workbench_doc_inspect` | 需求域 | 只读解析 | 解析 `.docx`/`.pdf` 章节正文并隔离抽取内嵌图片 |
| `forge_workbench_template_fetch` | 需求域 | 只读缓存 | 获取固定语义业务需求模板目录与章节结构/母版来源 |
| `forge_workbench_doc_render` | 需求域 | 确定性渲染 | 支持单次直出或 `stage: 'append' \| 'render'` 分段草稿累加，基于脱敏模板壳与品牌档案确定性生成 `.docx` 并自动出卡 |
| `forge_workbench_doc_deliver` | 需求域 | 本地校验登记 | 校验目标 `.docx`（白名单路径、ZIP 魔数及关键部件）并登记 `deliveryId` 触发对话交付卡片 |

### 同源 HTTP 路由与提示词动作键

- **同源路由**（前缀 `/api/forge-devops-workbench`）：
  - 公共：`GET /bootstrap`、`GET /config`、`PUT /config`、`POST /prompt/build`、`PUT /preferences`
  - 总览域：`GET /summary`、`GET /todos`、`GET /todos/process-configs`、`GET /itsm/open-url`
  - 需求域：`GET /requirements`、`GET /requirements/:id/attachments`、`GET /rmp/docs`、`GET /rmp/outline`、`GET /templates`、`GET /deliverables/:deliveryId/download`
  - 研发域：`GET /dev/stories`、`GET /dev/stories/:storyId/changes`、`GET /dev/changes/:changeId/detail`（支持验收标准弹窗只读展示，以及「开始开发」直接复用 `/api/forge-devops/prompt` 模板链路写入当前草稿箱）
- **需求域提示词动作键**（仅填入草稿箱或复制，严禁自动发送）：`req.clarify.start`、`req.create.one_sentence`、`req.clarify.from_doc`、`req.card.clarify_and_split`、`story.card.design_and_prep`。

### 连接配置与四层内网切换

认证统一复用「企业账号（IAM）」。公版默认仅含占位符 `https://dop.corp.example`，支持四层端点解析（优先级由高到低，规则真源见 `src/shared/config.mjs`）：

1. **本机连接配置覆写（热生效）**：在插件详情页下方「连接配置」或工作台右上角「⚙ 定制 → 连接设置」填写 `apiBaseUrl` 并保存；
2. **插件配置**：由企业私版打包预设注入 `apiBaseUrl` 与可选 `ekb`；
3. **环境变量（重启生效）**：复用 `FORGE_DEVOPS_DOP_ENDPOINT` / `FORGE_DEVOPS_TIMEOUT_MS`，并支持 `HELUO_EKB_*` 知识库参数注入；
4. **安装期网络区域入口**：前三层未指定时，读取底座 `forgeEnterpriseBase.network` 公布的当前区域（`dev` / `office`）入口 `entry`。

## 随员工包交付

本包登记为桌面扩展 `devops-workbench`（[登记表](../../services/forge-desktop/enterprise-config.mjs)）。仓库构建配置文件 `deploy/build.json` 的 `build.desktopExtensions` 列出 `forge-plugin-devops-workbench` 时，员工包作业用统一的出包器把它构建一次，四个桌面安装包照包原样暂存，安装器写入；不列出就不随包。它不限网络，两个网络都装，也没有自己的发布配置键：随包安装的终端没有做上面前三层配置时，地址取安装期判定的网络区域入口。单独安装的方式不变。录入步骤见[企业配置规范](../../docs/engineering/env-and-private-config-conventions.md)。

## 本地验证

在仓库根目录执行：

```sh
node --test packages/forge-plugin-devops-workbench/test/*.test.mjs
node --test tests/plugin-display-metadata.test.mjs tests/probe-mock-dop-server.test.mjs
node --run check:static
```

提交 PR 前按全仓门禁执行全量检查与敏感扫描验签（详见 [CONTRIBUTING.md](../../CONTRIBUTING.md#7-检查命令)）：

```sh
pnpm check
node scripts/sensitive-scan/verify.mjs --base origin/main --head HEAD
```

## 边界与未验范围

- **底座与 IAM 强约束**：底座缺失或未就绪时不挂载本包；挂载后所有企业数据访问均须通过 `ctx.iam` 鉴权与服务端校验，禁止内置 Mock 或静态凭据替代。
- **路由与路径 Fail-Closed**：`/api/forge-devops-workbench` 接入宿主同源鉴权与自定义头防伪造校验；本地文档解析、渲染输出与附件暂存全部采用空允许根 Fail-Closed 拦截，防止目录穿越与符号链接逃逸。
- **未验范围**：真实企业 DOP / RDP / 知识库 / AIC 品牌网关连通性、RDP SSO 换票同源性及目标多端桌面环境 GUI 实机表现待企业环境验收。
