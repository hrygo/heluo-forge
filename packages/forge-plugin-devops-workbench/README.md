# @heluo/forge-plugin-devops-workbench

状态：可用（本地实现与离线单测已覆盖；目标企业 DOP/RMP 环境与终端实机验收见[工作台设计](../../docs/design/plugins/forge-devops-workbench.md)与[实现与验证记录](../../docs/design/plugins/forge-devops-workbench.md#实现与验证记录)）。

> 河洛（Heluo Forge）企业 DOP 研发协同工作台扩展：在侧栏提供个人待办与进展看板，并向对话暴露 6 个纯只读 DOP/RMP 查询工具。

## 核心能力与概览

| 项 | 内容 |
|---|---|
| 包名 / 形态 | `@heluo/forge-plugin-devops-workbench` · DSH Host + Web Client 插件（`cordis.patch.yml` + `src/index.mjs` + `client.js`） |
| 前置依赖 | 须在同一 profile 安装并选择精确匹配的[企业底座](../forge-enterprise-bundle/README.md)；兼容 DSH 见 `package.json` 的 `engines.dsh` |
| 核心职责 | 侧栏「DOP 工作台」进展/待办面板；需求澄清与用户故事拆解提示词生成；6 个只读 DOP/RMP 查询工具；RMP 域 SSO 换票（`_tk` 内存缓存）与同源 HTTP 代理 |
| 不负责 | 不内嵌真实企业内网域名或内置 Mock 数据；不接受静态 Token 替代 IAM 会话；不直接修改远端需求/工单数据 |
| 关联设计 | [详细设计](../../docs/design/plugins/forge-devops-workbench.md)（状态见[设计索引](../../docs/design/README.md#22-实现与验证入口)） |

## 目录结构与核心入口

| 路径 | 职责 |
|---|---|
| `src/index.mjs` | Host 装配入口（`inject = []`，可选绑定 `iam`/`credentials`/`devops`/`gitee`/`webServer`，卸载时中断在途请求并清空 RMP 缓存） |
| `src/service.mjs` | 工作台服务组合根，协调概览域与需求域查询 |
| `src/http.mjs` | 同源 HTTP 路由聚合器（前缀 `/api/forge-devops-workbench`，要求 `x-forge-workbench-request: 1` 头、`no-store`、`nosniff`、无 CORS） |
| `src/tools.mjs` | 面向模型的只读工具聚合入口 |
| `src/domains/overview/` | 个人待办与进展看板域（工具与路由） |
| `src/domains/requirement/` | 需求、用户故事与 RMP 文档查询域（工具与路由） |
| `src/shared/config.mjs` | Standard-Schema 配置校验与三层来源解析 |
| `src/shared/rmp-sso.mjs` | RMP 域（`/rdp/vpgatway/**`）SSO 换票客户端（`Set-Cookie: _tk` 按会话隔离缓存，TTL ≤ 11.5h，401 自动失效并至多重试 1 次） |
| `src/shared/` | DOP 客户端（`dop-client.mjs`）、运行时配置与偏好存储、CLI 桥接、URL 安全校验与脱敏错误信封 |
| `src/portal-links.mjs` / `src/prompt-builder.mjs` | DOP 门户跳转链接构造与澄清/拆分提示词构造 |
| `client.js` | Web 客户端单 bundle：注册左侧栏「DOP 工作台」入口与右侧工作台面板 |
| `cordis.patch.yml` | 随包补丁层（经 `heluo-devops-workbench-gate` 挂入底座装配门） |

## 工具与接口

### 模型只读工具（6 个）

| 工具名 | 所属域 | 说明 |
|---|---|---|
| `forge_workbench_todo_summary` | 概览域 | 查询个人待办与进展概览（只读） |
| `forge_workbench_requirement_read` | 需求域 | 读取需求详情（只读） |
| `forge_workbench_story_read` | 需求域 | 读取用户故事详情（只读） |
| `forge_workbench_rmp_doc_search` | 需求域 | 检索 RMP 需求文档（只读） |
| `forge_workbench_rmp_outline_read` | 需求域 | 读取 RMP 文档大纲树（只读） |
| `forge_workbench_rmp_section_read` | 需求域 | 读取 RMP 文档指定章节内容（只读） |

### 使用方式与连接配置

- **面板入口**：点击左侧边栏中的 **DOP 工作台**（玄螭中枢图标），在右侧打开工作台面板。
- **卡片与对话联动**：点击进展板数字、待办事项或需求/用户故事编号可跳转 DOP 对应页面；点击卡片动作会先生成澄清或拆分提示词，经用户确认后填入对话草稿箱。
- **认证与内网端点切换**：认证统一复用「企业账号（IAM）」。公版默认仅含占位符 `https://dop.corp.example`，支持四层内网切换（优先级由高到低，校验规则唯一真源见 `src/shared/config.mjs`）：
  1. **本机连接配置覆盖（热生效）**：在插件详情页下方「连接配置」或工作台右上角「⚙ 定制 → 连接设置」填写 `apiBaseUrl` 并保存；
  2. **插件配置**：由企业私版发布配置注入 `apiBaseUrl`；
  3. **环境变量（重启生效）**：复用 `FORGE_DEVOPS_DOP_ENDPOINT`（以及超时 `FORGE_DEVOPS_TIMEOUT_MS`）；
  4. **网络区域入口**：前三层都没有给出地址时，取 `forgeEnterpriseBase.network` 中当前区域（`dev` 或 `office`）的 DOP 入口 `entry`，即员工安装器在安装时判定的结果；区域未判定则等同未配置。底座晚于本插件就绪时自动接上，已配置的地址不受影响。

## 验证

```sh
pnpm --filter @heluo/forge-plugin-devops-workbench test
```

## 边界与未验范围

- **底座与 IAM 强约束**：底座缺失或未就绪时不挂载本包；挂载后所有企业数据访问均须当前 IAM 会话与服务端授权，不接受静态 Token 或内置 Mock 替代。
- **路由安全边界**：`/api/forge-devops-workbench` 接入宿主 `connection` 同源鉴权，禁用 CORS，强制要求 `x-forge-workbench-request: 1` 头与请求体上限（128 KiB）。
- **未验范围**：真实企业 DOP/RMP 网关连通性、RMP SSO 换票与权限边界、Windows/macOS/麒麟目标宿主 GUI 实机表现待企业环境验收。
