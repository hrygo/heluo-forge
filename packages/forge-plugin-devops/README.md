# @heluo/forge-plugin-devops

状态：可用（变更查询、上下文卡、受控澄清回写、产物落盘、Web 配置页与新会话变更选择器均已落地并由离线单测覆盖；企业真实 `dop` CLI 与双端宿主联调待实机验证，见[实现与验证记录](../../docs/design/plugins/forge-devops.md#实现与验证记录)）。

> 河洛（Heluo Forge）DevOps（DOP）CLI 接入扩展：通过固定 `argv`、三层配置解析与策略门禁，提供变更只读查询、上下文卡、受控澄清回写与产物落盘能力。

## 核心能力与概览

| 项 | 内容 |
|---|---|
| 包名 / 形态 | `@heluo/forge-plugin-devops` · 可独立打包的企业扩展（`cordis.patch.yml` + Host `src/index.mjs` + Web Client `client.js`） |
| 前置条件 | 同一 profile 已安装并选择精确匹配的[企业底座](../forge-enterprise-bundle/README.md)；兼容 DSH 见 `package.json` 的 `engines.dsh`；查询「我的变更」及受控澄清回写须校验当前员工 IAM 会话 |
| 配置入口 | `设置 → 企业 DevOps`（单装）或 `设置 → 企业研发工具`（随研发套件安装时收拢至子槽位）；来源优先级遵循 **配置页 > 环境变量 > 自动发现**，环境变量作为 CI 与无界面 profile 的兜底 |
| 核心职责 | 复用 `dop` CLI 查询系统变更（单条 / 清单）及所属故事背景；聚合上下文卡；受控回写标题/描述/验收标准（`change update`）；经纯函数机检后落盘 `clarify`/`plan` 产物；提供新会话变更选择器与只读就绪检查面板 |
| 不负责 | 不读写仓库 / Issue / PR（由 [`@heluo/forge-plugin-gitee`](../forge-plugin-gitee/README.md) 唯一负责）；不内置平台凭据；不开放自由 `argv` 或生产写工具；不替代服务端权限 |
| 条件服务与设计 | 条件服务 [services/devops-mcp](../../services/devops-mcp/README.md)（当前不建设） · 详细设计 [CORP-DSH-DESIGN-009](../../docs/design/plugins/forge-devops.md) |

## 目录结构与核心入口

| 路径 | 职责 |
|---|---|
| `src/index.mjs` | 唯一 Host 装配点：配置三层合并 → 子进程出口 → `dop` 适配器 → 策略门禁 → 流程协作者 → 工具/路由注册 |
| `src/cli-access.mjs` / `src/cli-config.mjs` / `src/runtime-config.mjs` | 三层配置合并、校验唯一真源（`validateConfigField`）、脱敏状态输出（`describeRuntimeConfig`） |
| `src/cli-discovery.mjs` | 只读有界 `dop` 自动发现（保存侧 `isStorableEntry`、启动侧 `isSpawnableEntry` 与 npm shim 原生解析复用 `@heluo/forge-enterprise-bundle/cli-entry/*`） |
| `src/cli-runner.mjs` / `src/dop-adapter.mjs` / `src/failure-face.mjs` | 唯一子进程出口（复用 `@heluo/forge-enterprise-bundle/cli-runner` 的 `execFile` + `shell: false` + 固定 argv + 先脱敏后截断与基础环境白名单）、`dop` 适配与脱敏失败归因 |
| `src/read.mjs` / `src/change-context.mjs` / `src/flow.mjs` / `src/policy-guard.mjs` | 变更枚举只读端口（`change.read`/`change.list`）、上下文卡聚合、流程组合根与策略门禁包装 |
| `src/tools.mjs` / `src/artifacts.mjs` / `src/clarify.mjs` / `src/plan.mjs` | 4 个模型可见工具及 `clarify`/`plan` 纯函数机检与产物落盘 |
| `src/http.mjs` / `src/changes-api.mjs` / `src/prompt-api.mjs` / `src/prompt-template.mjs` / `src/readiness.mjs` | 同源 HTTP API（`/api/forge-devops/*`）、变更选择器接口、提示词模板唯一真源与本机就绪检查 |
| `src/employee-session.mjs` / `src/credential-descriptor.mjs` / `src/selfcheck.mjs` | IAM 会话连续性校验、内置凭据条目描述与固定 `dop --version` 启动自检（薄适配 `@heluo/forge-enterprise-bundle/cli-selfcheck`） |
| `client.js` / `cordis.patch.yml` | Web 设置分区、就绪面板与新会话变更选择器单 bundle，以及随包补丁层 |

## 安装与装配

- 在同一 profile 先安装并选择精确匹配的[企业底座](../forge-enterprise-bundle/README.md)。已启用 `@heluo/forge-engineering-bundle` 研发套件时不另选单装包；单装时使用配对的 DevOps TGZ。
- 可用 `dsh --profile web --dump-config` 核对 `heluo-devops-gate` 与 `forge-devops` 配置，实际可用仍须验证 Host 工具与设置入口挂载。查询「我的变更」前须先登录「企业账号」。
- **策略硬依赖**：`policy` 服务缺失或无 `executeAction` 时拒绝挂载，不降级为无策略只读。底座补丁层登记 `change.clarification.write`，策略目录只由底座提供。

## 配置（配置页优先，环境变量兜底）

插件在装配期自动查找本机 `dop`；仅当未命中或需覆盖时由用户指定。四个配置项逐字段按 **配置页 > 环境变量 > 自动发现** 取首个有值层，配置页对覆盖关系显式标注且绝不把自动发现结果回写盘面。

### 配置页（`设置 → 企业 DevOps`）

- 单独安装时在侧栏展示 `devops` 与 `devops-readiness` 两个分区；同 profile 安装 `@heluo/forge-engineering-bundle` 时自动收拢至容器子槽位 `heluo.engineering.tab`（order 10），凭据条目内置于面板中。
- 配置页仅渲染 `dopBin` 与 `timeoutMs` 两项（其余键在补丁层保存时逐字保留），保存成功后即时重建读面、无需重启，并通过 `revision` 乐观锁防止多窗口静默覆盖。
- 常用交互：
  - **改为手动指定 / 重置为自动发现**：清空输入框并保存即删键回落下一层。
  - **重新自动发现**：唯一触发重扫的动作，工具调用永不触发扫描。
  - **启动自检**：以固定 argv 运行 `dop --version`（不经 shell、超时 8 秒），只证明入口可启动，不访问远端。
  - **保存回执**：独立展示「保存 / 应用（`applied`）/ 检查」三行状态；重建失败时如实回传 `{ ok: false, reason: 'CLI_REBUILD_FAILED' }`。
- **本机可见性面板（`devops-readiness`）**：只汇总企业身份、公共参数（恒未知）、本机配置键名、DevOps/Gitee 配置状态与业务写权限（恒未知），顶部声明「本页只汇总本机可见性，不代表业务授权」。点击「检查 DevOps」请求 `GET /api/forge-devops/cli?refresh=1`。

### 四键配置与环境变量

字段校验唯一真源为 `src/runtime-config.mjs` 的 `validateConfigField`（浏览器侧 `client.js` 仅内联两项可编辑字段的长度/范围子集校验，由 `test/client-rule-parity.test.mjs` 守卫对齐）。任一已解析键非法即整包未就绪（`CLI_CONFIG_INVALID`），不静默回落下一层；两侧成对单/双引号在校验前剥除一层。

| 配置项（camelCase） | 配置页 | 环境变量（CI / 无界面兜底） | 缺省 | 说明 |
|---|---|---|---|---|
| `dopBin` | dop 可执行文件 | `FORGE_DEVOPS_DOP_BIN` | 自动发现 | 完整路径或 PATH 名称；保存校验存在且为普通文件，生效另要求可按本插件方式直接启动 |
| `dopEndpoint` | —（仅环境/补丁） | `FORGE_DEVOPS_DOP_ENDPOINT` | 留空 | 绝对 `http(s)` 地址，禁止内嵌用户名密码；留空时取 `forgeEnterpriseBase.network` 中当前区域的 DOP 入口 `entry`，区域未判定则不传 |
| `sourceType` | —（后端推导） | `FORGE_DEVOPS_SOURCE_TYPE` | 推导 | `dopBin` 解析到可启动可执行文件时推为 `enterprise`，否则 `mock`；显式配置优先 |
| `timeoutMs` | 超时（毫秒） | `FORGE_DEVOPS_TIMEOUT_MS` | `20000` | 单次 CLI 调用上限，`1000`–`600000` |

### 自动发现与「存得下 ≠ 能启动」

- **只读有界发现**：零子进程，扫描 `PATH` 及少量固定候选目录（上限 200 目录、250 ms）。Windows 候选名优先级：`dop.exe` → `dop` → `dop.cmd` → `dop.ps1` → `dop.bat` → `dop.com`；POSIX 要求无后缀 `dop` 且具执行位。
- **保存与启动双谓词（`@heluo/forge-enterprise-bundle/cli-entry/form`）**：
  - `isStorableEntry`（保存侧）：存在且为普通文件（POSIX 另需执行位）；Windows 上不按后缀拦截，方便用户直接粘贴路径。
  - `isSpawnableEntry`（启动侧）：唯一出口 `execFile` + `shell: false`，Windows 仅认原生 `.exe`；包装脚本（`.cmd`/`.ps1`/`.bat`/无后缀 shim）会先尝试沿 shim 文本（≤16 KiB，拒路径穿越）解析出包内原生 `.exe`，解析成功以原生路径入候选并标 `resolvedFrom`，解析失败入 `rejected` 且不冒充就绪（`ready=false`、`CLI_NOT_FOUND`）。
- **未就绪语义**：只读工具以 `NO_READER` 失败并在 `detail` 中返回脱敏细因（`CLI_NOT_FOUND`/`CLI_CONFIG_INVALID`）、已查类别与配置页指引；流程面产出 `blocked` 卡且零子进程调用。信封不含盘符、绝对路径与平台地址。

## 工具面与新会话变更选择器

### 模型可见工具（4 个，参数名统一用 `target`）

| 工具名 | 动作 / 性质 | 说明 |
|---|---|---|
| `forge_devops_query` | 枚举只读（`change.read` / `change.list`） | 单条读取返回读信封 + `facts`；清单仅接受 `target: '@me'` 并强校验当前 IAM 会话连续性，不提供自由 `argv` |
| `forge_devops_change_context` | 聚合只读 | 产出上下文卡；承建仓库段降级为外部指引 `REPO_FACTS_EXTERNAL`（指向 `@heluo/forge-plugin-gitee`） |
| `forge_devops_change_update` | 受控写（`change.clarification.write`） | 仅允许回写 `summary`、`description`、`aiAc`（`--ai-ac`）三字段；须过 `confirm{object}` 匹配、会话已读变更校验、策略门禁（`confirmDopWrite` 开启时弹确认卡）与写后 `change view --json` 回读，结果仅 `done`/`failed`/`unknown` |
| `forge_devops_artifact_write` | 产物落盘 | 唯一落盘出口；`clarify` 需 `data.findings`、`plan` 需 `data.items` 且须过机检，`body` 与 `data` 互斥，机检失败零落盘 |

- **写动作策略登记**：底座补丁层登记 `{ action: 'change.clarification.write', target: 'change', category: 'dev-write' }`，登记只决定由门禁负责，放行仍须 IAM 身份、前置审计与一次性收据；组织信封或删行可收紧，本机配置不能放宽。
- **已知边界**：`forge_devops_change_context` 的 `dop` 读取在挂载期校验后直连适配器，运行期不重复走准入也不写第二条审计。

### 新会话变更选择器与提示词模板

- 在宿主 `conversation.hero.options` 槽位注册 `devops.change-picker`（order -10），点开时通过 `GET /api/forge-devops/changes` 拉取当前登录人变更清单（最多 100 条，不缓存）；选中后按当前模板整体替换草稿箱文本，**不自动提交或发送**。
- **提示词模板唯一真源**：默认正文定义在 [src/prompt-template.mjs](src/prompt-template.mjs)（`DEFAULT_PROMPT_TEMPLATE`，占位符 `{code}`，核心流程为「只读核查变更与当前仓库存量 Issue → 唯一复用或新建并回读需求版本 → 携带需求版本与 `forge_gitee_delivery_snapshot` 代码版本交接 `issue-delivery` → 校验就绪后建 PR 关联 Issue」）。
- 维护者可通过活动 profile 补丁层的 `config.promptTemplate` 覆写模板（要求字符串、非空、含 `{code}`、≤4000 字），由 `GET /api/forge-devops/prompt` 下发；内容非法时回落内置默认并在响应中附 `warning`。

## 回滚与卸载

1. **配置回滚（页面）**：在「设置 → 企业 DevOps」点「重置为自动发现」并清空超时后保存；若曾手工配置 `dopEndpoint`/`sourceType`，需同步清理活动 profile 补丁层中 `forge-devops` 条目的 `config:` 段并重载。
2. **整包卸载**：执行 `pnpm uninstall:devops --profile web`（先按缩进块精确移除补丁层条目，再调用 `dsh plugin --profile web remove @heluo/forge-plugin-devops`；仅清理补丁层时可加 `--keep-plugin`）。切勿仅运行 `dsh plugin remove`，否则残留的 `- id: forge-devops` 会导致冷启动告警。
3. **复核**：卸载后 `dsh --profile web --dump-config | grep "id: forge-devops"` 应无输出，`git status --short` 无新增文件。

## 验证

```sh
# 包内全量单元测试
pnpm --filter @heluo/forge-plugin-devops test

# 相关仓库级校验（客户端模块装载、UI 契约、两包入口对齐、卸载脚本）
node scripts/check-client-module.mjs packages/forge-plugin-devops/client.js
node --test tests/ui-contract.test.mjs tests/cli-entry-parity.test.mjs tests/patch-layer-blocks.test.mjs tests/uninstall-devops.test.mjs
```

- 离线单测覆盖：三层配置与客户端/服务端校验对齐（`client-rule-parity.test.mjs`）、保存/启动双谓词（`entry-form.test.mjs`，Windows 下 `isStorableEntry` 接受普通文件而 `isSpawnableEntry` 仅接受原生 `.exe`）、发现层 shim 解析与失败归入 `rejected`（`cli-discovery.test.mjs`）、失败脱敏面、策略门禁绑定、4 个工具与流程组合根、HTTP 端点与保存后 `applied` 回执、变更选择器与模板下发、全仓脱敏自检。

## 边界与未验范围

- **交付模型边界**：按已确认的[Issue 交付模型](../../docs/requirements/requirements-baseline.md#23-issue-交付模型与受控研发目标需求已确认)，`dop` 负责变更目标与总体约束，仓库/Issue/PR 权威事实归 `@heluo/forge-plugin-gitee`；超时、断流或状态未知时不盲目重放。
- **未验范围**：
  - 真实企业 `dop` CLI 的双端产物、凭据注入、`change list` 真实分页/输出样例及 `change update --ai-ac` 落点（当前回读同时兼容变更级 `aiAcceptanceCriteria` 与故事级 `userStory.storyAC`）。
  - 真实 Windows 终端的中文/空格/长路径自动发现、真实 npm shim 启动失败、高 DPI 视口与配置页渲染。
  - 与真实企业 IAM/网关同装时的变更选择器准入表现，以及多 profile 并发编辑补丁层时的冲突表现。
