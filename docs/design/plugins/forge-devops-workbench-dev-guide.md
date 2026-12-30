# DOP 工作台多人并行开发规约与代码审查避坑指南

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-DESIGN-028B |
| 文档名称 | DOP 工作台多人并行开发规约与代码审查避坑指南 |
| 版本 | V0.2.0 |
| 文档状态 | 草案 |
| 密级 | 内部 |
| 编制 | DSH 平台组（代拟） |
| 负责 | 平台组 |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-30 |
| 门禁 | G1 新域接入与静态/结构/FinOps 守卫核验；G2 真机与内网实机验收 |

> 编制依据：依据 [AGENTS.md](../../../AGENTS.md)、[DSH 插件高阶规范](../../engineering/dsh-plugin-conventions.md)（`CORP-DSH-ENG-003`）、[常驻上下文 FinOps 规范](../../engineering/resident-context-finops-conventions.md)（`CORP-DSH-ENG-006`）、[研发三插件常驻上下文开发规范与治理方案](../../engineering/engineering-plugins-token-conventions.md)（`CORP-DSH-ENG-007`）、[DOP 工作台插件详细设计](forge-devops-workbench.md)（`CORP-DSH-DESIGN-028`）、[需求多轮澄清与文档交付详细设计](forge-devops-workbench-req-clarify.md)（`CORP-DSH-DESIGN-028A`）、[工作台数据、鉴权、工具与离线模拟契约](../../contracts/devops-workbench-contract.md)（`CORP-DSH-TOOLS-002`）以及既有插件自动化结构/设计令牌/常驻上下文守卫实现编制；内网真实企业网关、目标业务平台接口与多端实机表现须由各域开发按门禁实机核验。
>
> 关联文档：[DOP 工作台插件详细设计](forge-devops-workbench.md)、[需求多轮澄清与文档交付详设](forge-devops-workbench-req-clarify.md)、[工作台数据、鉴权、工具与离线模拟契约](../../contracts/devops-workbench-contract.md)、[DSH 插件高阶规范](../../engineering/dsh-plugin-conventions.md)、[常驻上下文 FinOps 规范](../../engineering/resident-context-finops-conventions.md)、[研发三插件常驻上下文开发规范与治理方案](../../engineering/engineering-plugins-token-conventions.md)、[SQLite 存储扩展规范](../../engineering/sqlite-storage-conventions.md)、[工程开发与发布约定](../../engineering/development-conventions.md)。

## 1. 适用范围与上位约束

本文面向即将基于 `@heluo/forge-plugin-devops-workbench`（`packages/forge-plugin-devops-workbench/`）并行开展**项目、研发、测试、交付（CICD）、洞察**等业务域开发的全部研发人员与评审人员。

所有开发工作无条件遵守以下上位硬约束：

1. **宿主隔离与构建边界（P1）**：严禁修改 `@deepseek-ai/dsh` 宿主源码；浏览器前端保持 `client.js` 单文件零相对 ESM 导入形态，严禁引入 Rollup / Vite / esbuild 等前端打包流程。
2. **薄装配与分域隔离（P2 / P9）**：依赖方向严格单向：**`src/shared/` ← `src/domains/<domain>/` ← 顶层注册/装配入口**。`src/service.mjs` 不持有任何可变状态变量；不同业务域目录之间严禁直接相互 `import`。
3. **纯企业 IAM 与零内置 Mock（P3 / P8）**：`packages/forge-plugin-devops-workbench/` 内严禁出现任何内置 Mock 数据、静态 Token、`credentialRef`、`allowMock` 开关或绕过 IAM 的降级凭据；所有外网仿真样本集中放在 `scripts/probe/`。
4. **只读优先与写回门禁**：工作台默认保持只读（或仅写回本机隔离工作区）；涉及向远端 DOP / RDP / DevOps / Gitee 写入或触发流水线的能力，必须单列设计评审并接入 `@heluo/forge-core-policy` 与人机确认门禁，严禁私自新增一键提交写接口。
5. **文档与敏感扫描合规**：所有受控文档与夹具禁止包含真实企业名称、内网真实域名、真实 IP、工号、个人姓名、真实机构图片或本机绝对路径（统一使用 `https://dop.corp.example`、`127.0.0.1:5610`、`示例企业`、`000001`、`<DSH_HOME>` 等占位符）。

## 2. 6 域架构蓝图与并行修改所有权

### 2.1 六大业务域全貌与命名映射

工作台统一按以下 **6 个规范 `domainKey`** 划分业务域与前后端目录；原规划的 `efficiency`（效能）键名已由 `insight`（洞察）承接，并通过 `src/shared/preferences.mjs` 的 `LEGACY_DOMAIN_ALIASES`（`efficiency -> insight`）对历史本地偏好静默迁移：

| 业务域 | 规范 `domainKey` | 后端目录 `src/domains/<domain>/` | 前端 `client.js` 锚点 | 同源 HTTP 路由前缀 | 模型工具前缀 | 动作键前缀 | 当前状态 |
|---|---|---|---|---|---|---|---|
| 需求 | `requirement` | `requirement/` | `// §6.1 Requirement Domain & Modals` | `/requirements*`、`/rmp/*`、`/rdp/folders`、`/templates`、`/deliverables/*`、`/docgen/*`、`/storygen/*`、`/uam/*` | `forge_workbench_requirement_*` / `req_items_read` / `story_*` / `storygen_sync` / `rmp_*` / `kb_*` / `doc_inspect` / `docgen_sync` / `oa_req_*` | `req.*` / `story.*` | 一期已实现（`phase1: true, exposed: true`） |
| 项目 | `project` | `project/` | `// §6.2 Project Domain (Phase 2 Reserved)` | `/project/*` | `forge_workbench_project_*` | `project.*` | 二期保留、页签暂隐藏（`phase1: false, exposed: false`） |
| 研发 | `dev` | `dev/` | `// §6.3 Dev Domain` | `/dev/*` | `forge_workbench_dev_*`（暂未新增） | 复用 `/api/forge-devops/prompt` | 已实现（`phase1: true, exposed: true`） |
| 测试 | `test` | `test/` | `// §6.4 Testing Domain (Phase 2 Reserved)` | `/test/*` | `forge_workbench_test_*` | `test.*` | 二期保留、页签暂隐藏（`phase1: false, exposed: false`） |
| 交付（CICD） | `delivery` | `delivery/` | `// §6.5 Delivery (CICD) Domain (Phase 2 Reserved)` | `/delivery/*` | `forge_workbench_delivery_*` | `delivery.*` | 二期新增、已开放页签占位（`phase1: false, exposed: true`） |
| 洞察 | `insight` | `insight/` | `// §6.6 Insight Domain (Phase 2 Reserved)` | `/insight/*` | `forge_workbench_insight_*` | `insight.*` | 二期新增、已开放页签占位，承接 `efficiency`（`phase1: false, exposed: true`） |

> 公共总览域 `src/domains/overview/` 负责顶部 7 路待办与三大进展板（`/summary`、`/itsm/open-url`、`forge_workbench_todo_summary`），属于跨全工作台公共概览能力，不计入 6 个底部/页签业务域。

### 2.2 并行修改所有权与冲突控制规则

为保证多名同事同时推进 `dev`、`delivery`、`insight` 等模块互不踩脚，严格区分**域私有区**与**共享公共区**：

| 区域 | 包含文件 / 区块 | 修改规则与协作约定 |
|---|---|---|
| **域私有区（并行自决）** | `src/domains/<domain>/` 全部文件、`client.js` 内对应 `// §6.x` 独占区间、专属测试 `packages/forge-plugin-devops-workbench/test/domain-<domain>.test.mjs`、专属脱敏夹具目录 `scripts/probe/fixtures/dop-workbench/<domain>/` | 由该域负责人在分支内自主开发与演进；前端 CSS 类名统一加 `.heluo-wb-<domain>-*` 前缀，弹窗状态保留在域组件或专属子组件内 |
| **公共登记聚合点（最小单行注册）** | `src/service.mjs`、`src/http.mjs`、`src/tools.mjs`、`src/resident-context.mjs`、`src/portal-links.mjs`、`src/prompt-builder.mjs`、`client.js` 中 `DOMAIN_TABS` 与 `// §6.7 Domain View Registry`、`preferences.mjs`、`locale/*.json` | **严禁在聚合点写入域业务逻辑**。每个新域仅追加 1 行导入与 1–3 行声明/注册，保持按域分组排序，降低 Git 合并冲突 |
| **共享底座区（高协调区）** | `src/shared/*`、`src/index.mjs`、`client.js` `// §1`–`// §5.5`、`client.js` `// §7`–`// §8`、`scripts/probe/mock-dop-server.mjs` 核心鉴权骨架 | **禁止在业务域特性 PR 中顺手重构共享底座**。确需新增通用能力（如共享持久化、新上游客户端方法、公共 UI 原语），须先与底座负责人对齐，拆成独立小 PR 单独合入后再由业务分支 rebase |

## 3. 新增一个业务域的 10 步标准落地 SOP

新增或开启任意二期业务域（以 `<domain>` = `dev` / `delivery` / `insight` / `project` / `test` 为例），统一按以下 10 步顺序实施：

1. **契约先行**：在 [工作台数据、鉴权、工具与离线模拟契约](../../contracts/devops-workbench-contract.md) 登记真实 HTTP API 路径、入参、响应字段与未实际联调声明，明确走 DOP 裸头还是 RDP `_tk` Bearer，或经 `cliBridge` 复用 `devops` / `gitee` CLI。
2. **沉淀脱敏夹具与进程外挡板**：
   - 将内网实测报文严格执行二次脱敏（工号 `000001`、人员 `示例用户N`、域名 `corp.example`、剔除真实组织词与长列表）后放入 `scripts/probe/fixtures/dop-workbench/<domain>/` 并更新 `manifest.json`；
   - 在 `scripts/probe/mock-dop-server.mjs` 对应 `// --- Domain: phase2 reserved` 分区扩展仿真路由；
   - 在 `tests/probe-mock-dop-server.test.mjs` 补充脱敏底线与接口协议回归测试。
3. **实现后端分域模块（`src/domains/<domain>/`）**：
   参照 `src/domains/requirement/` 建立按需精简的标准化子模块，所有工厂函数仅从入参接收 `runtime`（含 `dopClient`、`rmpClient`、`portalLinks`、`assertActive`）与 `cliBridge`：
   - `api.mjs`：封装上游调用与字段白名单投影；
   - `links.mjs`：通过 `shared/url-safety.mjs` 的 `sanitizePortalUrl` 构造安全外链；
   - `prompts.mjs`：导出 `<DOMAIN>_PROMPT_ACTION_KEYS`（前缀 `<domain>.*`）与 `build<Domain>Prompt`；
   - `service.mjs`：编排本域查询/校验/动作，供 HTTP 路由与 Tool 共用；
   - `routes.mjs`：导出 `create<Domain>Routes(service, helpers)`，路由统一以 `/<domain>/*` 开头；
   - `tools.mjs`：导出 `<DOMAIN>_TOOL_NAMES` 与 `build<Domain>Tools(service)`，默认仅注册只读工具，统一用 `shared/tool-helpers.mjs` 的 `json()` / `toolFailure()` 输出。
4. **接入后端 6 个薄聚合点**（仅加注册行，零业务逻辑）：
   - `src/service.mjs`：实例化 `create<Domain>Domain({ runtime, cliBridge, logger: options.logger })`，登记入 `domainServices` 并暴露对外方法；
   - `src/http.mjs`：把 `create<Domain>Routes(service, helpers)` 展开接入总路由表；
   - `src/tools.mjs`：合并 `...<DOMAIN>_TOOL_NAMES` 与 `...build<Domain>Tools(service)`；
   - `src/resident-context.mjs`：按固定顺序汇总新域 `build<Domain>Tools(null)`，与运行时注册保持同源（确保 `test/resident-context.test.mjs` 通过）；
   - `src/portal-links.mjs`：合并域外链构造器导出；
   - `src/prompt-builder.mjs`：向 `DOMAIN_PROMPT_SPECS` 追加 `{ domain: '<domain>', keys: <DOMAIN>_PROMPT_ACTION_KEYS, build: build<Domain>Prompt }`。
5. **实现前端单文件分域视图（`client.js`）**：
   - 样式追加至 `// §1 Constants & Styles`（或本域容器内前缀 `.heluo-wb-<domain>-*`），严禁硬编码 Hex/`rgba()`，必须复用 `--wb-*` / `--dsw-*` 变量；
   - 视图组件、卡片、过滤器及本域专属弹窗全部写入对应的 `// §6.x` 独占分区，弹窗/抽屉必须接入 `// §5.5` 的 `useDialogA11y` 与 `createBackdropMouseDown`；所有异步切换、查询与懒加载必须接入 `// §5` 统一的 `LoadingBar` / `LoadingSpinner` 与 `onLoadingChange` 顶栏进度条联动；
   - 在 `// §6.7 Domain View Registry` 的 `DOMAIN_VIEW_RENDERERS` 注册 `<domain>(ctx) { ... }`；
   - 仅当该域完成闭环验收准备对外上线时，将 `DOMAIN_TABS` 中对应项置为 `phase1: true, exposed: true`（需要提前展示占位页签的域可单独设置 `exposed: true`），并同步在 `src/shared/preferences.mjs` 的 `DEFAULT_VISIBLE_DOMAINS` / `ROLE_PRESETS` 按业务需求开放默认展示。
6. **同步本地化、详情页与模块设计文档**：
   - 更新 `packages/forge-plugin-devops-workbench/locale/zh.json` 与 `locale/en.json`；
   - 如向用户开放了新域交互，同步修订面向终端员工的一屏详情页 `docs/DETAIL.zh.md` 与 `docs/DETAIL.en.md`（必须满足 P10，严禁出现开发命令或包外相对链接）；
   - 更新包内 `README.md` 与 [主详细设计](forge-devops-workbench.md) 的对应工具/路由/实测边界。
7. **补齐域测试与更新自动化结构守卫**：
   - 新增独立测试 `packages/forge-plugin-devops-workbench/test/domain-<domain>.test.mjs`；
   - 按实际新增工具/动作键/导出同步更新 `test/service-structure.test.mjs`；
   - 按实际新增前端组件与 `IMPLEMENTED_DOMAINS` / `EXPOSED_DOMAINS` 变更同步更新 `test/client-structure.test.mjs` 与 `test/design-tokens.test.mjs`；
   - 确保 `test/config.test.mjs` 对 6 域 `DOMAIN_KEYS` 与历史 `efficiency -> insight` 迁移继续全绿。
8. **本地挡板与桌面实机走查**：连接外网独立挡板 `mock-dop-server.mjs` + `mock-iam-gateway.mjs`，在小原 Work Web 或桌面端真机验证页签切换、深浅色主题、弹窗焦点键盘操作与报错降级提示。
9. **运行全仓门禁**：确认包内单测、跨仓元数据与挡板测试、`node --run check:static` 及 `pnpm check` 全量通过。
10. **敏感扫描验签与提交 PR**：遵守内联提交规范与 PR Issue 关联格式，确认提交签名完好后提交同仓 PR。

### 3.1 后端 5 个聚合点标准接入示例（最小冲突范式）

以新增研发域 `dev` 为例，公共聚合文件仅允许做如下轻量注册，严禁混入分支计算、HTTP 状态拼接或状态存储：

```js
// src/service.mjs（零状态薄装配，遵循 CORP-DSH-ENG-003 P2）
import { createDevDomain } from './domains/dev/service.mjs';
const dev = createDevDomain({ runtime, cliBridge, logger: options.logger });
const domainServices = Object.freeze({ requirement, dev });

// src/http.mjs（路由列表展开即可）
...createDevRoutes(service, routeHelpers),

// src/tools.mjs（声明清单与定义集合并）
export const WORKBENCH_TOOLS = Object.freeze([
  ...REQUIREMENT_TOOL_NAMES,
  ...DEV_TOOL_NAMES,
  ...OVERVIEW_TOOL_NAMES,
]);

// src/prompt-builder.mjs（分派注册表加 1 行）
export const DOMAIN_PROMPT_SPECS = Object.freeze([
  Object.freeze({ domain: 'requirement', keys: REQUIREMENT_PROMPT_ACTION_KEYS, build: buildRequirementPrompt }),
  Object.freeze({ domain: 'dev', keys: DEV_PROMPT_ACTION_KEYS, build: buildDevPrompt }),
]);
```

## 4. 历史代码审查高频打回点与避坑清单

以下清单提炼自 PR #871 / #872 / #873 / #875 历次洛神与人工评审打回修复记录（及桌面端深浅色实机联调缺陷），开发与自审时逐条对照即可规避绝大部分返工：

### 4.1 A 类 · 架构边界与 P1–P10 机器门禁

- [ ] **`src/service.mjs` 绝对无状态**：严禁出现 `let `、`new Map`、`new Set`、`new AbortController`。状态统一收口于 `src/shared/session-runtime.mjs` 或受控子模块工厂内部，否则 `test/service-structure.test.mjs` 会直接失败。
- [ ] **严禁域间横向耦合与共享层倒灌**：`src/shared/*` 不得导入任何 `src/domains/*` 或顶层装配文件；`src/domains/dev/*` 不得直接导入 `src/domains/requirement/*`。跨领域需要共享的逻辑抽入 `src/shared/`；跨插件复用走 `cliBridge`。
- [ ] **保持 `client.js` 单文件零导入**：严禁在 `client.js` 顶部写 `import` / `export`，仅能通过宿主注入的 `factory(require)` 获取 `react`。
- [ ] **Cordis 严格代理兼容**：`src/index.mjs` 的 `inject` 维持 `[]`，动态探测可选宿主服务（如 `ctx.iam`、`ctx.skills`、`ctx.connection`）时做好存在性与空安全判断，避免严格服务代理抛异常。
- [ ] **详情页 `DETAIL.*.md` 严守 P10**：首行 `# 标题` 必须逐字匹配 `locale/*.json` 的 `meta.title`；正文一屏简洁面向终端员工，**禁止**写开发命令、文件目录、`../../` 包外链接或暴露底层宿主工程原名（中文用「小原 Work」或「工作区右侧工作台」）。

### 4.2 B 类 · 安全认证、路径边界与 Fail-Closed

- [ ] **路径校验必须默认 Fail-Closed**：凡是接受本地文件路径、渲染输出路径、文档读取或附件暂存的逻辑，禁止在 `allowedRoots` 为空时默认放行。必须复刻或复用 `src/domains/requirement/path-guard.mjs` 的约束：
  - 空或未配置 `allowedRoots` 一律拒绝；
  - 写入或建目录前，**先向上回溯已存在的祖先目录做 `realpathSync` 校验**，防止攻击者通过未落盘路径父级符号链接实现逃逸；
  - 绝不相信模型工具入参传入的任意 `workspaceRoot`，只从受信任宿主上下文 `exec.cwd` 提取工作区根；
  - 读取与下载前二次复核边界与文件常规性（非目录、非符号链接、扩展名与二进制魔数双检）。
- [ ] **临时暂存目录隔离与清理防误删**：运行期抽取图片或暂存下载附件时，必须先在父级 `stageRootDir` 下创建独占 `run-*` 子目录；在 `dispose` / `onConfigChange` 清理时只删除该独占子目录并显式守卫不误删共享父目录本体及并发兄弟目录。
- [ ] **无参取票、零静态凭据、零内置 Mock**：一律通过 `await ctx.iam.getAccessToken()` **无参调用**取票；禁止读取本地自定义 Token 文件或新增 `credentialRef`/`mockMode` 字段。
- [ ] **同源 HTTP 防跨站伪造**：`client.js` 发起内部请求的同源路由均经 `src/http.mjs` 统一保护：**不设 CORS 头**、全响应带 `cache-control: no-store` 与 `x-content-type-options: nosniff`、强制校验 `x-forge-workbench-request: 1` 自定义请求头（浏览器 `fetch` 可加头，切勿用原生 `<a href>` 直接下载受控下载端点，否则会触发 HTTP 403）。
- [ ] **大响应 Host 裁剪与字段禁区**：禁止把 `uam_myProfile`（实测 4.77 MB）或整份后台权限表直透浏览器；统一在 Host 白名单投影。持久化与请求参数严禁使用遗留字段 `squadId`、`activeSquadId`、`teamId`、`groupId`（分队统一仅用 `activeTeamId`）。

### 4.3 C 类 · 上游协议、单飞并发与 React 18 状态细节

- [ ] **严格区分 DOP 与 RDP 鉴权协议**：
  - DOP 接口（`/uam|asd|ppm|bpm|odo|tmp/api/**`）：`Authorization` 必须是**裸令牌（无 `Bearer ` 前缀）**；403 时至多刷新 IAM 重试 1 次；
  - RDP 接口（`/rdp/vpgatway/vrmprovider/**`）：先调 `/sso` 换 `_tk`，再带 `Authorization: Bearer <_tk>`；`getOutlineTree` / `selectArtInfo` 等接口强制使用 `application/x-www-form-urlencoded` 编码，误传 JSON 在内网与挡板都会报错；
  - RDP AI 检索（`/rdp/vpgatway/aiprovider/**`）：HTTP 200 空响应体合法，按 0 命中处理，不得抛 JSON 解析异常。
- [ ] **共享单飞并发必须解耦调用方 `AbortSignal` 并带缓存代次校验（PR #872 实案）**：多个并发请求复用同一个 `/sso` 换票或缓存加载 Promise 时，绝不能把首个调用方的 `AbortSignal` 传进共享底层请求，否则第一个调用方取消会连带误杀后续正常请求；同时必须记录缓存代次（generation counter），在请求完成后比对代次是否与发起时一致，防止 `clearCache()` 或 `dispose()` 触发后迟到的旧响应把过期凭据/旧端点数据回写进内存。
- [ ] **React 18 自动批处理下的副作用禁止藏进 `setState` 更新器**：校验超限提示、错误条等外部 state 设置（如上传文件数量超限提示）必须在 `setState(prev => ...)` 回调**外部**先计算判断再单独调用提示 setter，否则在 React 18 批处理与严谨测试桩环境下容易丢失提示或产生重入问题。
- [ ] **宿主回调结果校验防假成功**：调用 `openWorkspace`、草稿箱注入 `createDrafts` / `requestDraftInitialization` 时，必须确认宿主返回值与回调是否真已执行成功；失败时及时回退至剪贴板/确认弹窗并提示原因，不给用户渲染虚假成功消息。
- [ ] **提示词只写草稿箱、不自动发送**：任何卡片动作、工作台按钮均严禁调用 `conversation.send()` 或 `.submit()`（`test/client-structure.test.mjs` 会静态拦截）。

### 4.4 D 类 · UI 设计 Token、深浅色主题、窄侧栏与无障碍

- [ ] **100% 使用宿主设计 Token 与容器级降动效（PR #752 / #753 实案）**：`test/design-tokens.test.mjs` 硬拦截任意手写 Hex 色值与 `rgba(...)`（唯一显式白名单为品牌图标常量）。新建样式全部使用 `--wb-*` 或 `--dsw-alias-*` / `--dsw-radius-*` / `--dsw-elevation-*` 与 `color-mix(in srgb, ...)`，并添加 `@media (prefers-reduced-motion:reduce)`。
- [ ] **压在 SVG 导轨/背景线上的元素必须使用实色合成底色**：若节点或卡片叠在背景连接线/SVG 上方，**禁止**直接使用带透明度的 `--wb-blue-soft` / `color-mix(..., transparent)` 作背景，否则深色主题下底层线条会直接透视穿帮。必须用 `color-mix(in srgb, var(--wb-blue) 14%, var(--wb-surface))` 等与实底 `--wb-surface` 混合出不透明底色。
- [ ] **深色主题主按钮 `:hover` 对比色防“白底白字”**：若宿主存在通用浅灰/亮色 `:hover` 背景，主实色按钮（如 `.heluo-wb-btn-primary`）与危险实色按钮的 `:hover:not(:disabled)` 规则必须显式提高优先级并在伪类中再次锁定 `background: var(--wb-blue-hover); color: var(--wb-on-primary);`，防止悬停后字体颜色被覆盖导致无法辨认。
- [ ] **仅可点击交互元素允许挂 `.heluo-wb-clickable` / `:hover` / `cursor: pointer`**：纯汇总统计数字（如「进行中」「需求总数」「异常需求」等后端未提供跳转 URL 的指标）严禁伪装成可点击按钮，避免误导用户点击无反应。
- [ ] **窄侧栏排版拒绝生造难懂缩写**：右侧栏默认宽度较窄时，优先采用多行折行、紧凑卡片或 `3×3` 蛇形网格展示完整中文阶段名（例如保持「系统测试」「设计开发」完整四字），严禁私自硬缩成「系测」「设研」等生僻简称。
- [ ] **全量弹窗、抽屉与浮层无障碍闭环（Issue #753）**：新增任何模态弹窗、侧拉抽屉或 Popover 浮层，必须接入 `// §5.5` 的 `useDialogA11y`（Escape 关闭含 busy 保护、Tab / Shift+Tab 焦点循环、打开自动聚焦、关闭恢复触发焦点）与 `createBackdropMouseDown`（防止弹窗内划词拖选时松手到遮罩上误关闭弹窗）。
- [ ] **过滤视图下的排序与状态定位**：当列表同时支持筛选/搜索和上移下移/切换操作时，排序修改必须按条目原始主键（`key` / `id`）回写原始顺序数组，严禁直接用筛选后渲染数组的下标操作原数组。
- [ ] **通知克制与品牌称谓动态绑定**：写入草稿箱等工作台局部反馈统一用 5 秒自消的内置 `notice` 横幅，禁止滥用宿主持久全局 `notify('info', ...)` 灰条。UI 中出现的平台名称统一走 `brandStore` 注入的 `uiLabels`（默认为 `DOP` / `RDP`），严禁硬编码旧词或特定企业/部门名词。
- [ ] **异步页签切换、查询与懒加载统一 Loading 反馈规范**：工作台所有涉及上游接口查询的页签切换、角色/视角切换、关键词检索、手动刷新与子项懒加载，必须遵守以下可观测反馈约定，严禁在已有旧数据时静默请求导致用户无法判断加载是否完成：
  - **顶栏全局细进度条联动**：业务域组件通过 `ctx.setDomainLoading`（`onLoadingChange`）向 `WorkbenchRoot` 实时汇报自身加载态（卸载或切离域时清零），驱动顶栏底边 2px 流动进度条（`wb-top-loading-bar`）与刷新按钮旋转指示；
  - **局部 `LoadingBar` 全量覆盖**：复用 `// §5` 公共组件 `LoadingBar`（含 `LoadingSpinner`、`role="status"`、`aria-live="polite"`），无论列表当前为空还是已有旧数据，只要处于请求中即展示清晰的中文状态条；首次空态在加载期间不得提前渲染「暂无记录」误导用户；
  - **保底柔暗防闪烁（`.heluo-wb-dimmed`）**：已有数据下二次切换视角/查询/刷新时，保留原列表或进展板内容并叠加 `.heluo-wb-dimmed` 柔暗过渡，待新响应到达后同步收起 `LoadingBar` 并恢复不透明，杜绝白屏跳动；
  - **降动效与令牌合规**：旋转微环与顶栏进度条动画一律使用 `--wb-*` / `--dsw-*` 设计 Token，并自动受容器级 `@media (prefers-reduced-motion:reduce)` 控制关闭动效。

### 4.5 E 类 · 随包资产、OOXML、`.doc` 解析与敏感扫描

- [ ] **严禁向仓库提交真实文档样本、二进制图片或非十六进制隐私片段**：Word 模板、品牌规则一律转为纯 UTF-8 脱敏 JSON（如 `*.template.json` / `*.ooxml-shell.json`）。校验脱敏数据时要连带检查 `customXml` GUID、批注作者、修订时间与拼写（例如曾审出 `customXml` GUID 夹带非十六进制企业简称及属性名 `xmlnx=` 拼错）。
- [ ] **OOXML 生成遵循 ECMA-376 Schema 顺序与所见即所得映射**：修改 `ooxml.mjs` 构造 `<w:rPr>` 与 `<w:pPr>` 时，必须严格按 ECMA-376 子元素顺序输出（如 `<w:ind>` 位于 `<w:jc>` 之前），否则 Word / WPS 打开报格式损坏；正文首行缩进必须按富文本段落实际前导全角空格 `\u3000` 数量精确映射 `<w:ind w:firstLineChars w:firstLine>`（用户删除缩进则导出零缩进）；图片尺寸必须读取 `widthScale` / `displayWidthPx` 同步映射至 `<wp:extent cx cy>`；深色底纹单元格自动判断亮度并反白字体颜色。
- [ ] **老版 `.doc` 零依赖解析与 Fail-Closed**：解析历史 `.doc` 附件统一复用 `src/domains/requirement/doc-ole2.mjs`（支持 `[MS-CFB]` OLE2 + `[MS-DOC]` Piece Table 及 HTML/RTF 伪 `.doc`），不引入重型外部二进制转换依赖；遇到加密或结构损坏文件一律 Fail-Closed 拒绝并返回明确错误原因。
- [ ] **内部 HTTP 路由路径与测试夹具敏感扫描避坑**：
  - 插件内部同源路由（`routes.mjs` / `client.js`）**严禁**使用与系统用户目录同名的路径段（如 `/uam/<user-dir>/...`，会大小写不敏感命中 `abs_path` 规则），统一改用 `/members/` 等业务语义路径（仅在 `api.mjs` 调用真实上游 DOP 接口时保留上游既定路径）；
  - 测试夹具与挡板样本严禁出现真实单位、人名、工号、内网域名或行业特征词，且须留意中文句中相邻两字是否意外拼成敏感词串；
  - 提交前务必通过已安装的本地团队敏感扫描 Git Hook 签名并跑通 `node scripts/sensitive-scan/verify.mjs --base origin/main --head HEAD`。**严禁在 GitHub 网页端点击 Update Branch / Rebase / Squash Edit**，否则会破坏 `Sensitive-Scan-*` 提交签名；需要更新基线时按本地重放重签 SOP 处理。

### 4.6 F 类 · 常驻上下文 Token 预算与三层冷热分层（`CORP-DSH-ENG-006 / 007`）

开发或修改本插件任意模型工具（`ctx.tools.register`）与随包 `skills/*/SKILL.md` 时，必须逐条遵守以下红线（详规见 [CORP-DSH-ENG-007](../../engineering/engineering-plugins-token-conventions.md)）：

- [ ] **唯一声明源与 KV-Cache 确定性**：所有工具必须经 `src/resident-context.mjs`（`describeResidentContext()`）无副作用导出并由 `apply(ctx)` 消费同一份定义，注册顺序与参数键序固定；严禁在描述中拼接时间、分支名、路径或会话变量，必过 `test/resident-context.test.mjs` 的 `runtimeSchemaHash === manifestSchemaHash` 守卫。
- [ ] **严守包级预算上限（只收紧不放松）**：`@heluo/forge-plugin-devops-workbench` 包级工具上限已收紧至 `3,426 tokens`（全仓单工具上限 `900 tokens`，新增单工具建议 `≤ 350`、超 `500` 须在 PR 给出冷热分层论证）。新增工具或字段必须在同包内压缩既有描述腾出等量以上预算，并同步刷新 `config/resident-context.baseline.json` 与 `tests/resident-context-golden.test.mjs`。
- [ ] **禁黑盒退化与删减负向边界**：压降 Token 严禁将强类型对象/枚举/数组压扁为 `payload: string` 或自由对象，必须保留 `required`、`enum` 与 `additionalProperties: false`；只读与本地草稿工具必须显式保留负向边界（如 `Never writes.`、`Never writes to DOP/RDP`、`mode="draft"` 预演门禁）。
- [ ] **零内部路由与界面词条泄漏**：常驻工具描述严禁写入内部上游 HTTP 路径（如 `/ekb/api/...`、`/rdp/vpgatway/...`）、内部接口方法名或桌面中文按钮词条，防止模型将其混入用户文档或生成的技能中。
- [ ] **公共参数复用 + L3 参考文档 + JIT `hint` 自愈**：跨工具公共参数统一复用 `SHARED_PARAMS` 常量消除跨工具复读；复杂多动作同步工具（如 `docgen_sync` / `storygen_sync`）L1 仅保留一级参数骨架，完整协议与示例下沉至 `skills/<name>/references/*.md`（L3，0 常驻成本），并在参数校验失败时返回按 `action` 分发的紧凑 `hint` 字段实现一轮自愈。
- [ ] **`SKILL.md` 热层紧凑与冷正文控长**：随包 `SKILL.md` frontmatter `description` 须同时包含清晰动作与目标对象且单条建议 `≤ 150 tokens`（当前双技能合计 `121`）；冷正文严格控制在 `< 4,000 tokens` 以内避免触发软告警，已由新工作区替代的废弃技能应彻底下线删除而非留置占槽。

### 4.7 G 类 · 多步 AI 工作区、跨新会话定位（P13）与统一富文本画布

新增或迭代多步 AI 协作工作区（如「智能生成业需文档」「智能拆分用户故事」及后续新域多步流程）时，统一遵循以下交互与架构约束：

- [ ] **跨新会话必回来源子页面（`CORP-DSH-ENG-003` P13）**：任意子工作区触发「开启新会话并写草稿」时，无论是 `openWorkspace` 还是兜底 `startSession`，都必须经通用对象透传的 `registerSessionHandoff` / `consumeSessionHandoff` 完整保留来源域、页签与子工作区定位载荷（严禁手工白名单逐项拷贝导致新增子页面被丢弃），并同步在 `test/client-structure.test.mjs` 补齐会失败的回归单测。
- [ ] **未发送不提前跳步 + 按钮旁统一引导条**：写入左侧草稿箱但用户尚未点击发送前，右侧停留在当前步骤并复用共享 `DraftHandoffCue` 紧贴触发按钮左侧展示待发送提示（禁止自动淡出，禁止另占整行）；用户点击发送后在按钮左侧原位平滑切换为精简等待态（如 `已发送，等待响应后自动进入下一步...`），待模型真实回写进度后再切入下一步。
- [ ] **重新生成卡片内联展开与候选隔离**：章节或故事的「重新生成」输入面板必须紧贴对应卡片按钮正下方展开；AI 返回的候选修订按 `targetStage` 物理隔离存放，严禁直接覆盖原文，仅用户显式确认替换后生效。
- [ ] **统一连续富文本画布（`<UnifiedRichEditor>`）**：涉及文档正文或故事 AC 富文本编辑时，统一复用 `<UnifiedRichEditor>`，在单一连续画布内提供正文、内联表格（悬浮增删行列与 `Tab` 跳格）、`Ctrl+V` 贴图、点击选中缩放工具栏与 60 步结构化 Undo/Redo（`Ctrl+Z` / `Ctrl+Y` / `Ctrl+Shift+Z` 覆盖打字、格式化、贴图/删图/缩放与表格操作），严禁把正文、表格、图片拆成割裂的多块输入区。
- [ ] **图片原尺寸缩放与多端格式保真**：图片缩放按钮 `30% / 50% / 100%` 统一调用 `computeImageScaleWidthPx` 按原图实际尺寸计算（小图按自身尺寸缩放绝不拉伸铺满画布，超宽大图以可见画布宽作 100% 基准）；前端上传 `webp/gif` 时先经 Canvas 转为 PNG 以免 Word 静默丢图；AC 图片以画布 HTML 内的 `ac-img://<id>` 为唯一真源（支持删图后撤销复活，落库时仅上传画布最终留存的图片）。
- [ ] **所见即所得中文缩进与空白保护**：AI 生成的普通正文段落默认在富文本中写入 2 个全角空格 `\u3000\u3000`（列表与小标题不加），支持工具栏与快捷键自由增删；前后端文本归一化统一用 `trimPreservingFullWidthIndent`，严禁调用普通 `.trim()` 吞掉全角缩进。
- [ ] **防模型跑偏与提速约定**：工作台内存托管的图片资产同步给模型时剥离剪贴板泛名 `image.png` 并附带 `assetHint`，严禁模型调用 `glob`/`pwsh` 搜本地磁盘；无内容分组父标题默认折叠为清爽分节条并免水话、随子节自动收敛进度；大纲要求输出可审阅干货要点与预填表格（禁止空表壳）；完成态进度与可交付节点对齐（如初稿完成即为 `100%`）；用户故事 AC 遵循三段式混合标准并硬拦截草稿占位词（如 `st-1`、`【待确认】`）。
- [ ] **UI 真实性、计数真源与单色图标统一**：工作台入口与域内图标统一采用单色线性风格；严禁放置未实际调用后端/技能的装饰性标签；列表与卡片顶部总数统一取分页/接口 `totalItems` 单一真源避免与明细条数漂移；批量动作（如「批量 OA 审批」）由常驻按钮按需展开复选框，常规态保持列表简洁。

### 4.8 H 类 · 外网本地 Mock 与桌面端联调工程排障速查

本地连接 `scripts/probe/mock-dop-server.mjs`（默认端口 `5610`）与 `mock-iam-gateway.mjs`（默认端口 `5599`）做桌面端/Web 真机联调时，注意以下 4 个高频环境坑：

1. **系统代理拦截回环地址**：若开发机开启系统代理或 VPN，启动桌面端/浏览器进程前必须配置 `--proxy-bypass-list="<-loopback>;localhost;127.0.0.1"`。在 Windows `.bat` 启动脚本的双引号字符串内**禁止使用 `^` 转义 `<` / `>`**（双引号内 `^` 会被当成字面量字符传入 Chromium 导致回环绕过失效）。
2. **pnpm 本地覆盖安装同一 `.tgz` 命中旧 `integrity` 缓存**：热更新本插件进独立桌面壳目录时，如果两次生成同名同版本号的 `.tgz`（例如直接覆写 `0.1.0.tgz`），pnpm Store 可能直接命中旧缓存不刷新代码。安装前建议在临时 `.tgz` 文件名拼接内容 SHA-256 短哈希并清理旧产物，安装完成后立即抽检目标目录里的 `client.js` 关键标记确认已真正落盘。
3. **纯内存 Mock IAM 默认过期导致长会话续期报错**：进程内 Mock IAM 的默认 Access Token 若设较短且进程重启过，历史落盘的 `refresh_token` 会失效并在约 55 分钟后自动续期返回 `400 invalid_grant` 导致面板报“未登录”。联调长会话或 UI 验证脚本可按需调高 `MOCK_IAM_ACCESS_TTL_SECONDS`（如 `86400`），或在重启 Mock IAM 后重新登录刷新。
4. **Windows PowerShell 拉起 GUI 子系统桌面应用**：由于 Windows 版 DSH 桌面可执行文件为 `WINDOWS_GUI` 子系统，直接调用会在控制台立即异步返回；自动化启动脚本应以持久包装方式拉起或结合桌面日志（`shell-*.log`）判定就绪状态，注意本地安全控制端口匿名探活返回 `401` 属于正常保护。

## 5. PR 提交前必过门禁与审查闭环清单

每次代码或文档改动提交 PR 前，在仓库根目录按顺序完成以下自检与闭环：

```sh
# 1. 本插件全部单元测试与结构/设计令牌/常驻上下文守卫
node --test packages/forge-plugin-devops-workbench/test/*.test.mjs

# 2. 常驻上下文 FinOps 计量与黄金回归集（改动工具或 SKILL.md 必跑）
node scripts/check-resident-context.mjs --pkg forge-plugin-devops-workbench
node --test tests/resident-context-golden.test.mjs

# 3. 插件详情页元数据校验 & 进程外脱敏挡板协议测试
node --test tests/plugin-display-metadata.test.mjs tests/probe-mock-dop-server.test.mjs

# 4. 静态规范、文档编号/表格/链接、changelog 碎片与仓库入口检查
node --run check:static

# 5. 提交前全量离线检查（静态检查 + 全仓自动发现单测）
pnpm check

# 6. 提交后推送前单独验证敏感扫描签名完整性（按需替换对比基线）
node scripts/sensitive-scan/verify.mjs --base origin/main --head HEAD

# 7. 创建/更新 PR 后核验正文 Issue 关联、PR head 与托管必需检查
pnpm pr:check
gh pr checks <PR号> --required

# 8. 工作区空白符与干净度复核
git diff --check
git status --short
```

提交、里程碑与 PR 规范（详见 [AGENTS.md](../../../AGENTS.md) 与 [CONTRIBUTING.md](../../../CONTRIBUTING.md#7-检查命令)）：

- **Issue 先查存量且必挂里程碑**：新建 Issue 前必须检索仓库现有 Issue（open + 近期 closed）与 PR 避免重复；创建时必须查询开放里程碑并通过 `--milestone "<里程碑标题>"` 归入对应里程碑，禁止创建游离 Issue；提交 PR 时同步将 PR 关联至同一里程碑保持看板一致。
- **变更碎片与提交说明**：非发版 PR 严禁直接编辑根目录 `CHANGELOG.md`，统一使用 `node scripts/changelog.mjs add` 在 `changelog.d/` 写入面向用户的变更碎片；Git 提交信息中统一使用内联写法（例如 `关联 issue #1432`），避免 `#` 置于行首被提交钩子裁剪；PR 正文独立一行使用 `Closes #<编号>` 或 `Part of #<编号>`，涉及工具/技能变更时附带 `pkg → file → tool/skill → field` 四级 Delta 归因表。
- **行为回归证据**：修复缺陷时，新补充或扩展的自动化回归用例必须验证“未修版本因原缺陷失败、修复后通过”，保留既有保护性断言，并在交付中如实区分外网挡板验证结论与内网真实网关/双端待验边界。
- **审查意见闭环**：逐条对照当前 Diff 与可复跑测试核实人工与自动审查建议；对不采纳项给出客观代码与契约依据，全部修改复跑门禁通过并本地重签后再推送。
