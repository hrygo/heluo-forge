# DOP 工作台数据、鉴权、工具与离线模拟契约

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-TOOLS-002 |
| 文档名称 | DOP 工作台数据、鉴权、工具与离线模拟契约 |
| 版本 | V0.2.2 |
| 文档状态 | 草案 |
| 密级 | 内部 |
| 编制 | DSH 平台组（代拟） |
| 负责 | 平台组 |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2027-01-02 |
| 门禁 | G1 接口事实与脱敏样本核验；G2 工具与隔离模拟冻结 |

> 编制依据：基于仓库现行 [需求与场景基线](../requirements/requirements-baseline.md)、[企业工程工具最小契约](engineering-tools.md)、[dop CLI 接口规格](dop-cli-spec.md)、[IAM 凭据访问说明](../../packages/forge-core-iam/docs/credential-access.md)，并结合内网 DOP 前端源码分析与 2026-11-27、2026-12-03、2026-12-07 多轮内网 HTTP 探针及源码核验（覆盖 P0-1~P0-5 外链、`odo_procalmation` 纯数组报文、`sprint/{sprintId}/issue/list`、`/odo/api/online/process/url`、三大进展板卡片跳转映射、需求知识库 RAG 语义检索 `/rdp/vpgatway/aiprovider/api/llm/search`、知识库列表 `status` 筛选、模板实体 `137` 与 `downloadDoc`、企业文档品牌接口 `/aic/api/workbench/doc-brand-profile` 以及 DOP 需求故事分页与附件下载）定版；RDP `/sso` 令牌同源性、RAG 多条命中顶层结构及未来鉴权变更、二期写回接口待内网联调确认。
>
> 关联文档：[需求基线](../requirements/requirements-baseline.md)、[总体架构](../architecture/platform-architecture.md)、[DOP 工作台详细设计](../design/plugins/forge-devops-workbench.md)、[需求多轮澄清与文档交付详设](../design/plugins/forge-devops-workbench-req-clarify.md)、[企业 DevOps 插件设计](../design/plugins/forge-devops.md)、[工程工具契约](engineering-tools.md)、[dop CLI 规格](dop-cli-spec.md)、[IAM 凭据访问说明](../../packages/forge-core-iam/docs/credential-access.md)、[IAM 隔离开发契约](iam-client-auth-isolated.md)。

## 1. 结论与边界

本契约定义独立扩展包 `@heluo/forge-plugin-devops-workbench`（「DOP 工作台」）一期所需的真实 HTTP 接口路由、双轨 `Authorization` 鉴权协议、数据结构、已有 CLI / 可选 MCP 分层边界、标准化提示词模板以及外网进程外挡板规范。

1. **取数主通道与分域路由**：工作台所有看板与需求/RDP 数据均由 Host 后端直调企业 DOP 服务唯一基准地址（`apiBaseUrl`），按 Path 前缀区分后台域（用户界面与提示词对外统一称呼 **DOP** 与 **RDP**，内部同源路由 `/rmp/*`、错误码 `RMP_SSO_EXCHANGE_FAILED` 与工具名 `forge_workbench_rmp_*` 保持向后兼容；平台 UI 文案同时支持由品牌接口 `uiLabels` 动态覆盖）：
   - **DOP 域**：`/uam/api/**`、`/asd/api/**`、`/ppm/api/**`、`/bpm/api/**`、`/odo/api/**`、`/tmp/api/**`；
   - **RDP 域**：同一 DOP 服务入口下的反向代理路径 `/rdp/vpgatway/**`（无独立域名，不另配 Base URL）；
   - **AIC 品牌档案域**：同一入口下的只读接口 `/aic/api/workbench/doc-brand-profile`。
2. **认证方式与内网快速切换**：认证方式统一复用 `@heluo/forge-core-iam`（「企业账号（IAM）」），不单独暴露静态凭据模式。公版默认不内置内网域名（示例使用脱敏域名 `https://dop.corp.example`），内网切换按优先级支持四层：`本机连接配置热更新` > `企业包配置 (apiBaseUrl)` > `环境变量 FORGE_DEVOPS_DOP_ENDPOINT` > `安装期判定的网络区域入口`（与 `@heluo/forge-plugin-devops` 复用同一端点和 `FORGE_DEVOPS_TIMEOUT_MS` 超时环境变量；知识库直连支持 `ekb` 插件配置与 `HELUO_EKB_*` 环境变量）。第四层取 `forgeEnterpriseBase.network` 中当前区域（`dev` 或 `office`）的 DOP 入口 `entry`；区域未判定（无记录或记录不可信）或底座未就绪时不取，等同于未配置。区域结论由企业底座统一判定与公布，工作台不自行探测或派生。判定规则、文件示例与各方读法见[安装期网络区域判定与消费机制](../architecture/network-zone.md)。
3. **分队下拉框与轻量上下文（`activeTeamId`）**：工作台顶栏提供「待办[N]▾」、分队下拉框与「⚙ 定制」。分队清单直接复用 `GET /uam/api/user/myProfile` 的轻量化全量投影结果（保留 `id`/`name`/`parentId`/`parentName`/`preferred`/`belongTo`/`asd`/`pcm`，剥离 `roles`/`permissions` 等重型权限数据，将 `preferred`/`belongTo` 分队置顶排序并全量推导 `defaultTeamId`），不调用冗余团队接口 `/uam/api/team/list` 与 `/uam/api/group/list`；下拉选项展示分队名、「默认」「归属」徽标与所属小组（`parentName`），超过 8 项时提供按分队名或小组名的本地搜索过滤；默认选中默认分队并经 `preferences.activeTeamId` 持久化（继续拒绝遗留 `squadId` / `activeSquadId` / `teamId` 字段），并透传所选 `activeTeam` 供二期跨模块使用。
4. **零内置 Mock 红线**：与 `@heluo/forge-core-iam` 一致，工作台插件源码（`packages/forge-plugin-devops-workbench/`）**零内置 Mock、零夹具文件、零 Mock 开关**；外网研发与测试通过进程外独立挡板 `scripts/probe/mock-dop-server.mjs` 提供 1:1 真实 HTTP 仿真。
5. **全流程定位与当前范围**：插件覆盖需求、项目、研发、测试、交付（CICD）与洞察研发全流程；已开放顶部待办汇聚、三大进展板、「需求」页签（含需求多轮澄清、本地参考解析与 Word 文档交付）与「研发」页签（四角色研发用户故事、故事下挂系统变更父子卡片、原台直跳与复用 `@heluo/forge-plugin-devops` 变更提示词链路一键开始开发）；「项目」「测试」「交付」「洞察」四页签留待后续按域澄清接入（历史偏好 `efficiency` 静默映射为 `insight`）。卡片快捷动作严格只生成/插入标准化工程提示词填入对话草稿箱或剪贴板，不自动调用消息发送，不直写上游平台。

## 2. 双轨鉴权与 HTTP Authorization 链路契约

内网实测确认 DOP 域与 RMP 域使用同一网关入口但执行**两套完全不同的鉴权协议与失效响应**，工作台 Host `src/shared/dop-client.mjs`（及各域 `api.mjs`）与 `src/shared/rmp-sso.mjs` 必须严格区分处理：

| 域 | 路径前缀 | 合法请求头与换票要求 | 无效/过期响应（实测） | Host 自动恢复策略 |
|---|---|---|---|---|
| **DOP 域** | `/uam\|asd\|ppm\|bpm\|odo\|tmp/api/**` | `Authorization: <token>` **裸格式（严禁加 `Bearer ` 前缀）**；不附加额外自定义网关头 | **HTTP 403**（JSON `{timestamp, status: 403, error: "Forbidden", message: "Access Denied", path}` 或纯文本 `Access Denied`） | 当 IAM 通道启用时静默刷新 Access Token 并至多重试 1 次；仍 403 归一为 `UPSTREAM_AUTH_DENIED` / `UNAUTHORIZED` 引导重登 |
| **RDP 域** | `/rdp/vpgatway/vrmprovider/**` | IAM `AT-` 令牌不能直透；先调 `GET /rdp/vpgatway/vrmprovider/rms/api/sso?page=createRequirement&token=<SSO token>` 获取 302 `Set-Cookie: _tk`（不透明票据，非 JWT，约 12h 有效）与 `_u_info`（Base64 JSON，顶层 `userid` 为当前登录人 19 位 RDP 用户 ID，不读 `extraInfo` 空壳），再带 **`Authorization: Bearer <_tk>`** 调用业务接口 | **HTTP 401 空响应体**（非 JSON） | 进程内存按账号会话隔离缓存 `_tk` 与 `_u_info.userid`（TTL 上限不超过 11.5h）；任一 RDP 接口返回 401 时立即丢弃缓存、触发 `/sso` 重换并至多重试 1 次 |
| **RDP AI 域（知识库检索）** | `/rdp/vpgatway/aiprovider/**` | 走同一 DOP 统一网关透出至 `rdp-ai-service`；2026-12-07 生产探针实测当前免鉴权，但契约按“随时可能开启鉴权”设计，客户端保留可选令牌注入点，不得据此视作公开匿名接口 | **HTTP 200 空响应体**（无命中/缺参）或 HTTP 404/401/403 错误体 | 兼容鉴权头可选注入与 401/403 刷新引导；对 200 空响应体归一为合法 0 命中，不误判为网络或解析异常 |
| **AIC 文档品牌域** | `/aic/api/workbench/doc-brand-profile` | 当前实测免鉴权只读 `GET`，客户端按可选裸 Token 兼容注入 | HTTP 4xx/5xx、超时或 `logo.sha256` 校验不匹配 | 按端点会话周期单飞缓存；异常时静默降级为中性默认档案（`'示例企业'`/`'科技管理部门'`/`'DOP'`/`'RDP'`），绝不阻塞启动或文档生成 |

令牌向 Host 端的获取通道仍按以下 4 级规范隔离管理，严禁将任何上游令牌或 `_tk` 透出给浏览器端 `client.js`：

| 优先级 | 通道 | 适用场景 | 令牌来源与生命周期 | 安全约束 |
|---|---|---|---|---|
| 1 | Host 进程内 IAM 服务注入 | DSH 本机/Web Host 插件后端唯一主路径 | `inject = ['iam']`；`ctx.iam.getSession()` 判态，发请求前调 `await ctx.iam.getAccessToken()` 按需刷新 | 令牌与 `_tk` 仅驻留 Host 进程内存，绝不落偏好库或传回前端 |
| 2 | IAM CLI / 本地桥接复用 | 本地排查脚本或命令行联调辅助 | 使用 `heluo-forge auth whoami --json` 与 `heluo-forge auth token` 读取桌面应用的会话，没有会话选项。`HELUO_FORGE_IAM_URL=http://127.0.0.1:<port>` 必须指向桌面应用的本机 Host | 遵循退出码 `0` 正常 / `2` `NOT_SIGNED_IN` / `3` `REAUTH_REQUIRED` / `4` `UNAVAILABLE` / `64` `USAGE` |
| 3 | 同源 Web 会话态查询 | 浏览器半展示登录态、引导去 `@heluo/forge-core-iam` 重登 | 复用 `GET /api/forge-iam/session` 查非敏态；工作台同源端点接入宿主 `connection` 鉴权并强校验 `x-forge-workbench-request: 1` | 浏览器禁止拉取上游业务 Token |

待内网联调核验的鉴权确认项：`/rdp/vpgatway/vrmprovider/rms/api/sso` 所需的 `<SSO token>` 参数是否直接传入与 DOP/IAM 一致的访问令牌（或是否需单独读取网关换票参数）。

## 3. 真实工作台 HTTP API 路由与数据契约

以下接口清单与字段结构均来自内网真实前端与 HTTP 探针实测验证，供外网正式开发与 `scripts/probe/mock-dop-server.mjs` 挡板 1:1 对齐。

### 3.1 个人档案、企业品牌档案与个性化偏好

| 路由与方法 | 实测返回体与 Host 处理硬约束 | 个人定制持久化与导出摘要 |
|---|---|---|
| `GET /uam/api/user/myProfile` | 返回 14 个顶层键（含 `loginCode`、`name`、`dashboardId`、`simulating`、`firstOrg`、`secondOrg`、`roles`、`teams` 等）。实测内网全量响应高达约 **4.77 MB**（`teams` 内嵌 `roles`/`permissions` 占大头，且接口不分页、不保证默认分队位于首位）。**Host 必须在内存中按字段白名单全量投影**：保留 `loginCode`、`name`、`dashboardId`、`simulating`、`teams`（全量保留去重后的 `id`/`name`/`parentId`/`parentName`/`preferred`/`belongTo`/`asd`/`pcm`，彻底剔除 `roles`/`permissions`，并将 `preferred`/`belongTo` 分队置顶排序）及基于全量列表推导的 `defaultTeamId`（优先 `preferred===true`，次选 `belongTo===true`，再取首项）并做会话期短缓存，**严禁原样转发全量响应给浏览器**。`/uam/api/team/list` 与 `/uam/api/group/list` 本插件不调用 | `rolePreset`（`biz_mgr` \| `req_mgr` \| `dev_owner` \| `tech_lead` \| `custom`）、`visibleBoards`、`boardOrder`、`visibleDomains`、`domainOrder`、`activeTeamId`；继续拒绝 `squadId` / `activeSquadId` / `teamId` 等遗留字段 |
| `GET /aic/api/workbench/doc-brand-profile` | 返回 `{ code: 200 \| "0", data: { profileVersion, orgName, orgShortName, techDeptName, uiLabels?: { workbenchTitle, dopPlatformName, rdpPlatformName }, logo?: { mimeType, pngBase64, sha256, widthPx, heightPx, extentCx, extentCy, svg }, templates } }`。Host 强校验 PNG 魔数、<=512 KiB 上限及 `sha256` 一致性（篡改或格式非法时仅丢弃 `pngBuffer` 保留文本），超时或失败时静默降级至中性默认值 | 下发至浏览器 `/bootstrap` 的 `brand` 摘要**严格剥离二进制 `pngBuffer`/`pngBase64`/`sha256`**，仅保留 `source`、`profileVersion`、`orgName`、`orgShortName`、`techDeptName`、`uiLabels`、`hasLogoPng` 与 `templates` 文本模式 |

### 3.2 顶部待办聚合（7 路并行请求）

DOP 平台无单一待办聚合接口，Host 总览域服务 `src/domains/overview/service.mjs` 并发调用以下 7 路接口（独立 `AbortController` 超时 + 局部失败降级）并按前端页签分流统计：

| 分类 | Method | Path | 参数与载体 | 核心返回字段 |
|---|---|---|---|---|
| 全局待办 | `GET` | `/asd/api/todo/list` | Query: `pageNum, pageSize` | `{ items[], pageNum, pageSize, totalItems, totalPages }` |
| 故事/任务待办 | `GET` | `/asd/api/issue/myIssue/list` | Query: `pageNum, pageSize, typeIds=main_story,assistance_story` | `{ items[{ id, code, summary, type, state, progressState, planOnlineDate, parentId, mainStoryId, assignee, manager, businessOwner, scheduleDelay, releaseDelay }], totalItems }` |
| 流程/评审会待办 | `GET` | `/odo/api/bizFlow/myTasks` | Query: `pageNum, pageSize` | `{ code, data: { pageNum, pageSize, total, workItems[] }, message, total }` |
| 阻塞缺陷 | `POST` | `/tmp/api/app/defect/myDefect/query` | JSON Body: `{ pageNum, pageSize }` | `{ items[], pageNum, pageSize, totalItems, totalPages }` |
| 公告/发布窗口 | `GET` | `/odo/api/procalmation/list` | Query: `page, size` | `{ code, data: [{ id, procalmationTitle, startTime, endTime, createTime, releaseFlag, publishStatus }], total, message }`（实测 `data` 为纯数组，总条数在顶层 `total`） |
| ITSM 待办与换票 | `GET` | `/odo/api/online/process/list` & `/odo/api/online/process/url` | 列表：`page, size, type`；换票：`wjbiid` | 列表：`{ code, data: { totalPage, pageSize, totalRecord, pageNum, results[{ BUSINESS_ID, WJBIID, title, typeName, ASSIGN_TIME, STATUS, CREATETIME, USERTASK_NAME }] } }`；换票：`{ code: 0, data: "<ticketUrl>" }` |
| 需求平台待办 | `POST` | `/rdp/vpgatway/vrmprovider/rms/api/listAllTodoTask` | JSON Body: `{ userName, currentPage, numPerPage }` | `{ timestamp, infocode, msg, data: { numPerPage, totalRows, totalPages, currentPage, resultList[] }, status, requestTraceId }` |

### 3.3 三大进展板真实接口与字段表

| 看板与视角参数 | Method & Path | 实测返回核心字段（原样映射，禁止改名猜词） |
|---|---|---|
| **需求进展 KPI**<br>（`type=manager \| business`） | `GET /asd/api/dashboard/requirement/progress` | `total`, `unAnalyzed`, `notAccepted`, `notCompleteAcceptance`, `averageAcceptDays`, `averageAnalyzeDays`, `userId`（`type=business` 时两个 `average*Days` 返回 `null`，UI 须渲染为 `--`） |
| **需求进展 U 型 5 阶段**<br>（`type=manager \| business`） | `GET /asd/api/dashboard/requirement/inProgress` | `pending`, `reviewed`, `inOperation`, `accepted`, `released`, `progressTotal` |
| **实施进展 5 列排期**<br>（`personnel=responsible \| participate \| creator`） | `GET /asd/api/release/progress` | `approvingNum`, `changingNum`, `waitReleasingNum`, `releasingNum`, `delayedNum` |
| **实施进展故事 4 态健康条**<br>（`personnel=responsible \| participate \| creator`） | `GET /asd/api/story/progress` | `normalNum`, `pauseNum`, `releaseDelayNum`, `scheduleDelayNum` |
| **项目进展 9 里程碑 + 延期**<br>（`qType=responsible \| participant`） | `GET /ppm/api/project/progress` | `newCreateNum`, `projectApplicationNum`, `projectPlanningNum`, `requirementAnalysisNum`, `designAndDevelopmentNum`, `systemTestingNum`, `regressionTestingNum`, `acceptanceTestingNum`, `releaseNum`, `delayNum` |

### 3.4 「需求」页签与 RMP 文档接口表

| 用途 | Method & Path | 参数与请求体约定 | 返回结构与字段事实 |
|---|---|---|---|
| 我的需求列表 | `GET /asd/api/commonDashboard/requirement/query` | Query: `search`, `pageNum`, `pageSize` 及 4 个互斥布尔视角（**恰一个为 `true`**：`managedByMe` / `acceptanceByMe` / `appliedByMe` / `participantHasMe`） | `items[{ requirementId, requirementNo, requirementName, projectCode, projectId, projectName, mode, stage, state, errorState, managerUser, businessOwnerUser, archManagerUser, projectManager }]` |
| 单条需求详情 | `GET /asd/api/requirement/one/<id>` | Path 参数 `id` | 77 个字段，含双负责人 `manager`（需求经理）与 `businessOwner`（业务负责人）、澄清阶段 `stage`+`state`、`backGround`、`description`、`reqBenefit`、`reqDocs[]` |
| 单条用户故事详情 | `GET /asd/api/story/one/<id>` | Path 参数 `id` | 64 个字段：`requirement{ no, name, id }` 与 `systemChanges[]` 可直接用于提示词与跳转；实测 `priority`、`storyPoint` 恒为 `null` 且顶层无 `sprint` 字段 |
| 故事迭代与估算补充（可选增强） | `GET /asd/api/sprint/<sprintId>/issue/list` | Path 参数 `sprintId`（旧无参 `/asd/api/sprint/issue/list?storyId=` 内网实测 HTTP 404） | 仅在故事详情存在 `sprintId` 且生成排期类提示词时按需调用（实测返回 63 字段故事条目含 `storyPoints`/`sprint`） |
| 故事→RMP 条目映射 | `GET /asd/api/story/reqItem/query` | Query: `storyId, pageNum, pageSize` | `{ items[], pageNum, pageSize, totalItems, totalPages }`（无关联时 `totalItems=0` 为合法空态） |
| 我的需求文档分页（「我的需求文档」子页签） | `POST /rdp/vpgatway/vrmprovider/vrm/doc/listPage` | **`application/x-www-form-urlencoded` 表单参数（严禁 JSON Body，否则后端静默忽略过滤返回全量）**：`currentPage`、`numPerPage`、可选 `condition`（`JSON.stringify([{field_name, field_value}])`；**严禁带 `expression:"like"`，否则报 `VP302503` 500**）。视角映射：「我负责的」传 `inamerole=<_u_info.userid 19位串>`（6 位工号/姓名与 `inamerolevpval` 均无效）；「全部」不传视角条件；名称搜索追加 `sname`（字面多词 OR 模糊匹配，提交前 `.trim()`）；「分给我的」不可下推，由 Host 以 `numPerPage=500` 有界扫描并筛选 `_writingtask === "1"` | `{ infocode: "VP000000", data: { currentPage, numPerPage, totalPages, totalRows, resultList[{ idoc_id, iid, scode, sname, sdoc_version, slast_pub_version, inamerole, inamerolevpval, idepartmentid, currentHandlerUser, scurrenttaskname, idoc_type, _writingtask, dcreatordate, dmodified }] }, status: 200 }`（实测 `idepartmentid` 值为部门名、`currentHandlerUser` 为姓名字符串、`_writingtask` 命中为字符串 `"1"` 未命中为 `null`；无结果 `totalRows: 0, resultList: []`） |
| 查询可提交 OA 审批的未提出需求文档 | `POST /rdp/vpgatway/vrmprovider/rms/api/listReqDoc` | `Bearer <_tk>`；JSON Body: `{"userId": "<_u_info.username 6位工号>", "listAll"?: true}` | `{ infocode: "VP000000", data: [{ ver, docName, code, iid, docId, unitid }], status: 200 }`；返回当前用户已发版且提出状态 `iraisestate` 为 `null` 或 `1002234`（未提出）的需求文档清单；工作台「我的需求文档」加载时并联调用标注可提状态，异常时静默降级不阻塞主列表 |
| OA审批第 1 步：创建业务需求申请单 | `POST /rdp/vpgatway/vrmprovider/vrm/business/createBusinessTask` | `Bearer <_tk>`；**`multipart/form-data`** 单字段 `sparam`（JSON 字符串）：`{ sbussinessname, rbrproposerperson, tbr_assign_time, sdemandbackground, sdescription, sfileinifo }`（严格保留后端字段拼写 `sbussinessname` 双 `s` 与 `sfileinifo`；`rbrproposerperson` 取 `_u_info.userid` 19 位串；`tbr_assign_time` 为 `YYYY-MM-DD 00:00:00`） | `{ infocode: "VP000000", data: { iid, sname }, status: 200 }`；返回的 `data.iid` 即为第 2 步 `demandSynchronization` 所需的 `busReqId` |
| OA审批第 2 步：关联文档并同步发起 OA 流程 | `POST /rdp/vpgatway/vrmprovider/rms/dataSync/demandSynchronization` | `Bearer <_tk>`；**`multipart/form-data`** 两字段：`busReqId`（第 1 步返回 `data.iid`）与 `filesStr`（JSON 数组字符串，每项以 `docid` 为文档主键 `idoc_id`，同时携带标准列表元数据字段；支持 1..20 份文档合并关联） | `{ infocode: "VP000000", data: { flag: true }, status: 200 }`；成功后 OA 流程先流转至发起人本人节点，后续状态机（`1002234 未提出 → 1002235 已提出 → 1002236 审批通过 / 退回 1002234`）由 RDP 平台原生维护，插件不直连 OA 也不自建审批状态机 |
| 查询需求文档授权目录树 | `GET /rdp/vpgatway/vrmprovider/vrm/documentfolder/getFolderTreeData` | `Bearer <_tk>`；Query: `authTree=true`（一次返回全量授权树，非懒加载） | `{ data: { resultList: { id, name, parentId, path, useAuth, createAuth, childFolders[] } } }`；**仅 `useAuth === 2` 的节点允许用户点选上传，其余节点置灰禁用**；插件运行时动态匹配 `path === "/业务需求文档"` 作为默认归档目录（零硬编码目录 ID），并允许用户自由切换其他 `useAuth === 2` 目录 |
| 查询上传文件大小上限 | `POST /rdp/vpgatway/vrmprovider/vrm/doc/getUploadFileSize` | `Bearer <_tk>`；**`application/x-www-form-urlencoded` 表单参数** `code=file_size`（传 JSON Body 会触发 HTTP 500 `VP300500`） | `{ data: "100" }`（单位 MB 字符串，默认 100 MB；接口异常时前端与 Host 静默回退 100 MB） |
| 业务需求文档上传第 1 步：上传文件本体 | `POST /rdp/vpgatway/vrmprovider/vrm/upload` | `Bearer <_tk>`；**`multipart/form-data`** 字段 `file`（二进制流）与文件名/大小元数据；当前仅开放业务需求说明书（`.doc` / `.docx` / `.wps`） | `{ data: { fileid, filename, size, fileextension, iid, viewurl } }`；扩展名不合法或超限时上游返回 HTTP 500 + `{ infocode: "VP203", msg: "..." }`，Host 解析 `VP2xx` 业务文案清晰透传 |
| 业务需求文档上传第 2 步：保存需求文档记录 | `POST /rdp/vpgatway/vrmprovider/vrm/doc/saveDoc` | `Bearer <_tk>`；**`multipart/form-data`** 字段 `sparam`（JSON 字符串）、`entityid=55`、`viewcode=all`。仅开放业务需求说明书（`idoc_type: "1"`）：① 工作台本地上传传 `{ idoc_type: "1", screaterequirementcp: { file, file_label }, rfolder, rbelong_sys: "", icreate_type: "1", sdoc_source: "1" }`；② 需求澄清 Word 交付卡片上传传 `{ sname, file, file_label, ai_doc_flag: "1", rbelong_sys: "", rfolder, icreate_type: "3", idoc_type: "1" }`（不传 `aidoctplDocId`） | `{ data: { iid, docId } }`（生成 `v0.1.0` 文档，前端提供直跳 `/rdp/#/createRequirement/detail?docId={docId}` 链接并刷新列表）；存在修订模式或非法 Word 时上游返回 HTTP 500 + `VP203` 中文错误，Host 原样透出 |
| RMP 文档检索（全版本 / 最新版 / 按需求号） | `POST /rdp/vpgatway/vrmprovider/rms/api/listAllVerDoc` / `listAllNewVerDoc` / `listRelDocByReqCode` | JSON Body: `{ reqCode, userIds, quickSearch, currentPage, numPerPage }` 或 `{ reqCode }` | `{ infocode: "VP000000", data: { resultList[{ code, docver, iid, docid, docname, reqcode, docstatus, username, deptname }], totalRows }, status: 200 }` |
| RMP 单篇大纲树 & 条目列表 | `POST /rdp/vpgatway/vrmprovider/vrm/docArt/getOutlineTree` / `selectArtInfo` | **`application/x-www-form-urlencoded` 表单参数（非 JSON）**：`selectType=1`, `docId`, `associatedSystem`, `currentPage`, `numPerPage` | `data[{ scode, doc_name, parent_id, sname, idoc_id, disp_indx, doc_outline_id, sys_name, sbus_version }]` |
| RMP 条目正文读取 | `GET /rdp/vpgatway/vrmprovider/vrm/docArt/getTabContent` | Query: `entityid=56&iid=<iid>` | `data{ sname, entityid, html }`；无正文时返回 `<p class="nodata"></p>`，前端与提示词构造器须识别空正文占位 |

#### 3.4.1 需求知识库 RAG、模板与 DOP 需求附件扩展接口契约（2026-12-07 探针补采）

以下接口用于支撑需求多轮澄清、知识库语义检索、需求模板母版按需同步以及 DOP 需求附件读取，协议事实均以 2026-12-03 与 2026-12-07 内网 P0 HTTP 探针及服务端源码核验为依据：

| 用途 | Method & Path | 鉴权与请求约定 | 返回结构、边界坑点与客户端约束 |
|---|---|---|---|
| **需求知识库 RAG 语义检索（代理）** | `POST /rdp/vpgatway/aiprovider/api/llm/search` | JSON Body: `{"search": "<查询语句>"}`。无 `topK`/阈值/按系统过滤入参（由服务端库表配置固定控制）；保留可选鉴权头注入点 | 命中返回 15 字段：`query`、`sourceText`（含章节号正文）、`sourceName`、0 起 `sourcePage`、`score: { type: "rerank", value }`、`pageId`、`spaceId`、`spaceTitle`、`filePath`、`fileMdPath`、`pageUrl`、`sourceType`、`knowledgeType`、`category`、`tags`、`attributes`。<br>硬性边界：① **无命中与缺 `search` 参数均返回 `HTTP 200 + 空响应体`**（非 404/空数组），解析器须先判断空体并判为 0 命中；错误路径返回 Spring 标准 404 JSON。② `pageId`/`spaceId`/`pageContentId` 生产为 **18–22 位裸整数**，JS 直接 `JSON.parse()` 会丢精度，解析前须将长整型数值字段转为字符串。③ 兼容数组 `[{...}]`、`{ data: [...] }` 与单对象 `{...}` 三种形态。 |
| **知识库向量直连检索（EKB）** | `POST /ekb/api/openapi/ai/v1/vector/search` | 默认免 Token（`401/403` 时复用可选会话头重试 1 次）；JSON Body: `{ appId, userId, tenantId, ipPort, query, knowledgeIdList }`（保留 `DEFAULTS` 4 基础字段不变，通过 `DEFAULT_EKB_CONFIG` 内置内网开箱即用的 5 项非敏感功能性默认参数 `tenantId` / `appId` / `requirementKbIds` / `architectureKbIds` / `ipPort` 与 `minScore: 0.35`；`userId` 优先取配置/环境变量并默认动态推导当前 IAM 会话身份，不硬编码个人邮箱；支持插件 `ekb` 与 `HELUO_EKB_*` 逐字段覆写） | ① **返回信封**：成功固定为 `{ code: "1", msg: "", data: [...] }`（同 15 字段结构与 18–22 位大整数防丢失处理）；`ipPort` 缺失报错 `{ code: "0" }`（仅非空存在性校验，非白名单），`appId`/参数错报 `{ code: "0" }`。② **裸 ID 规则**：`knowledgeIdList` 与 `tenantId` 均须传纯数字 ID 串，**禁止传 `<tenantId>-<kbId>` 拼接串**（否则报 `code: "99"` 知识库不存在）。③ **低分噪点过滤**：无命中时仍返回约 `0.002` 低分 chunk，插件按 `minScore`（默认 `0.35`）过滤并按 `topK` 截断；直连失败时（`auto` 模式）自动降级 `/aiprovider/api/llm/search`。 |
| **知识库文档列表与状态筛选** | `POST /rdp/vpgatway/vrmprovider/rms/newService/listPageByDocVer` | `Bearer <_tk>`；`application/x-www-form-urlencoded` 表单参数：`currentPage`、`numPerPage`、可选筛选 `docName`（模糊）、`docType`（精确）、`systemId`、`demandManager`、`knowledgeBaseStatus`、`folderIds`、`inamerole`、`isnew`、`rang` | 返回 `{ data: { totalRows, resultList[{ scode, iid, doc_ver, sfilename, fileExt, doc_id, idoc_type, docStatus, status, roleName, sys_name, ... }] } }`。<br>**重要纠正**：响应中**不存在 `analysis` 字段**；已解析入向量库可被 RAG 检索的真实口径为 `status == "上架成功"`，对应入参 **`knowledgeBaseStatus=2`**（`0=待上传`、`1=待上架`、`2=上架成功`、`3=下架成功`、`4=上架失败`）；`docStatus` 仅为文档发版状态，勿混用。当 RAG 命中条目 `sourceName` 含双点号后缀（`..docx`）时，客户端规整单点号及去后缀再反查以防漏查。 |
| **RDP 文档 / 模板原件二进制下载** | `GET /rdp/vpgatway/vrmprovider/rms/api/downloadDoc` | `Bearer <_tk>`；Query: `docId=<docId>`（19 位长数字 ID） | 直接返回 `.docx` 二进制文件流。<br>承担双用途：① 按需（`forceRefresh: true`）拉取实体 `137` 需求模板真实母版（常规成文默认直接走随包脱敏 `*.ooxml-shell.json` 模板壳 + `doc-brand-profile` 品牌档案，`source: 'cached-shell'`，零下载耗时）；② RAG 召回需要展开整篇文档正文时，以 `sourceName` 查 `listPageByDocVer(docName=...)` 取 `doc_id` 后直接下载，无需依赖 `https://ekb.corp.example` 直连出口。 |
| **需求模板目录（实体 137）与需求条目（实体 56）** | `POST /rdp/vpgatway/vrmprovider/api/all/pageData` | `Bearer <_tk>`；`entityid=137`（需求模板列表）或 `entityid=56&reqCode=<code>`（需求条目） | 模板清单返回 `{ data: { resultList[{ iid, idoc_id, scode, sname, sfilename, ireq_type, ireq_typevpval, istatus, iflagdsp }] } }`。工作台弹窗 `listTemplates()` 与常态获取固定返回语义标识 `business-req-v1.6`、`business-req-initiation-v1.6`（不主动请求实体 `137`），仅显式 `forceOnline: true` / `forceRefresh: true` 时按需拉取在线清单。<br>**避坑约束**：模板 `iid`/`idoc_id` 严禁调用 `getTabContent` 或 `getOutlineTree` 读取模板结构——实测前者恒返回 `<p class="nodata">`，后者返回的是已关联条目的反查树，而非模板章节结构。 |
| **DOP 需求故事分页** | `GET /asd/api/requirement/<id>/story/paged` | DOP 裸 `Authorization`；Query: `pageSize=<n>` | 数据位于 **`data.items`**（不是 `resultList`）；`totalItems` 包含已删除故事，统计有效数量必须以实拉 `items` 为准。 |
| **DOP 需求附件列表与二进制下载** | 列表：`GET /asd/api/requirement/<id>/attachment`<br>下载：`GET /asd/api/requirement/<attachmentId>/attachment/download` | DOP 裸 `Authorization`；下载路径参数是列表项的 32 位 UUID **`attachmentId`**（非 `requirementId`），无 Query 参数 | 列表返回 `[{ id, requirementId, fileName, fileSize, type, uploadDate, uploadUser }]`。下载成功返回 HTTP `200` 原始文件流（如 `.doc` OLE2 流）+ 随文件变化的 `Content-Type` + `Content-Disposition: attachment;filename=<URL编码原始文件名>`（无预签名 URL）；附件不存在返回 HTTP `400` `{"error":"Common Exception","message":"附件不存在","status":400}`。 |

#### 3.4.2 「研发」页签与系统变更扩展接口契约（2026-12-17 探针采得）

以下接口走 DOP 域统一裸 `Authorization` 头（403 刷新重试 1 次），支撑工作台「研发」页签四角色用户故事列表与故事下挂系统变更查询（全只读，无写接口）：

| 用途 | Method & Path | 参数与请求体约定 | 返回结构与实测边界 |
|---|---|---|---|
| **四角色研发用户故事列表** | `GET /asd/api/issue/myIssue/list` | Query: `typeIds=main_story,assistance_story` + **互斥角色旗标四选一**（`assignedToMe=true` / `managedByMe=true` / `acceptanceByMe=true` / `createdByMe=true`）、`pageNum`、`pageSize` | 信封 `{ items[], pageNum, pageSize, totalItems, totalPages }`；故事分主办（`type.id=main_story`）与辅办（`type.id=assistance_story`），含 `state{id,name}`、`progressState{id,name}`、`scheduleDelay`/`releaseDelay`（`0/1`）、`planOnlineDate`、`assignee`、`manager`。不带角色旗标返回四角色并集计数。 |
| **故事下挂系统变更列表** | `GET /asd/api/story/<storyId>/systemChange/list` | Path: 32 位故事 `storyId` | **纯数组**（无分页信封）；无变更时返回 `[]`（合法空态）。每项含 `id`、`code`（编号前缀不定，渲染与跳转只认 `code`/`id`，不做前缀假设）、`summary`、`parentId`、`state{id,name}`、`assignee`、`planOnlineDate`。实测列表项不含 `mode` 字段，前端不强求展示，若后续返回则原样/字典翻名渲染。 |
| **扁平系统变更列表 / 总数** | `GET /asd/api/issue/myIssue/list` | Query: `typeIds=system_change`、`pageNum`、`pageSize` | 同信封结构，`totalItems` 为当前用户系统变更总数。 |
| **系统变更详情 / 简要 / 模式字典** | `GET /asd/api/systemChange/one/<id>`<br>`GET /asd/api/systemChange/code/<code>/brief`<br>`GET /asd/api/systemChange/mode/all` | Path `id`（32 位 UUID）或 `code`；字典无参数 | 详情含 51 字段（`mode{id,name}`、各阶段排期、`subSystems[]`、`description`）；简要含 `mode`/`state.nextStates`/`parentId`；模式字典返回 4 项（`code_development` / `cooperate_test` / `data_change` / `parameter_configuration`）。 |

### 3.5 统一错误与降级信封

当工作台局部或全局 HTTP API 查询失败时，后端返回与 [企业工程工具最小契约](engineering-tools.md) 一致的可判别错误信封，严禁伪造空列表掩盖失败：

```json
{
  "ok": false,
  "endpointKind": "enterprise",
  "error": {
    "code": "UPSTREAM_AUTH_DENIED",
    "message": "DOP认证凭据已失效（HTTP 403），请前往企业账号重新登录后重试",
    "retryable": false,
    "upstream": "dop-api",
    "httpStatus": 403,
    "requestId": "req_000001_workbench"
  },
  "partialData": null
}
```

标准错误码枚举：`UNAUTHORIZED`（无登录态 / CLI 退出码 `2` 或 `3`）、`UPSTREAM_AUTH_DENIED`（DOP HTTP `403 Access Denied` 且刷新重试仍失败）、`RMP_SSO_EXCHANGE_FAILED`（`/rdp/vpgatway/.../sso` 换票失败或续换后仍 `401`）、`FORBIDDEN`（有身份但业务越权）、`UNAVAILABLE`（`502`/`503`/CLI 退出码 `4`）、`RATE_LIMITED`（`429` 透传 `retryAfterSec`）、`UPSTREAM_SCHEMA_DRIFT`（响应非预期 JSON，例如被网关重定向 HTML 拦截页）、`CONFLICT_BUSY`（串行刷新去抖丢弃）。

### 3.6 页面外链跳转路由模板（对齐内网实测 P0-1~P0-5，集中配置）

点击工作台需求编号、用户故事编号、RMP 文档、待办明细以及三大进展板统计数字/阶段节点时，一律通过系统默认浏览器或外部新标签页（`window.open(url, '_blank', 'noopener,noreferrer')`）直跳外部页面，不占用 DSH 右侧多页签栏。所有路由集中由 `src/portal-links.mjs` 基于当前生效的 DOP 服务地址 `apiBaseUrl` 构造（公版示例占位为 `https://dop.corp.example`，支持环境变量与可视化热更新）：

| 目标实体 / 入口 | 构造器方法 | 内网实测外链路由模板 | 安全校验与约束 |
|---|---|---|---|
| 需求详情页 | `requirementUrl(id)` | `${apiBaseUrl}/dop/asd/requirement?id=<encodeURIComponent(id)>` | 由 `sanitizePortalUrl` 强校验仅允许 `http:`/`https:` 协议；严禁包含 userinfo，严禁向 URL 附加任何 Token 或 `_tk` |
| 用户故事详情页 | `storyUrl(id)` / `devStoryUrl(id, typeId)` | 主办：`${apiBaseUrl}/dop/asd/storyDetail?id=<encodeURIComponent(id)>`<br>辅办（`type.id=assistance_story`）：`${apiBaseUrl}/dop/asd/assisStoryDetail?id=<encodeURIComponent(id)>` | 优先传故事 UUID（`id`），外网由 `mock-dop-server.mjs` 提供脱敏 HTML 详情示意页 |
| 系统变更详情页 | `systemChangeUrl(id)` | `${apiBaseUrl}/dop/asd/systemChange?id=<encodeURIComponent(id)>` | 仅传 32 位变更 UUID（`id`），不做变更编号前缀假设，严禁附加 Token |
| RMP 文档正文页 | `rmpDocUrl(docId)` | `${apiBaseUrl}/rdp/vpgatway/vrmprovider/rms/api/viewDocContent?docId=<encodeURIComponent(docId)>` | 仅传 `docId`，不拼接 `_tk`/`token`；网关按需 302 跳转 `/rdp/#/sso_login` |
| RDP 需求平台入口 | `rdpPortalUrl()` | `${apiBaseUrl}/rdp/#/createRequirement` | 仅基于生效 `apiBaseUrl` 动态构造，不硬编码内网域名 |
| RDP 需求文档详情页 | `rdpDocDetailUrl(docId)` | `${apiBaseUrl}/rdp/#/createRequirement/detail?docId=<encodeURIComponent(docId)>` | `docId` 必须使用列表行中的文档级 19 位 `idoc_id`（非 `iid`），不附加额外 query 参数与令牌 |
| ITSM 工单详情页 | `itsmUrl(wjbiid)` | `${apiBaseUrl}/backstage/workflow/serviceApply/applyCopyView?wjbiid=<encodeURIComponent(wjbiid)>` | 优先调 `GET /api/forge-devops-workbench/itsm/open-url` 换取单一实例免密链接，不可用时安全回退本模板 |
| 流程审批任务页 | `bizFlowUrl(key, taskId)` | `${apiBaseUrl}/dop/asd/<definitionKey>?taskId=<taskId>` | 缺参数时回退 `${apiBaseUrl}/dop/asd/dashboard` |
| 全局待办中心 | `todoCenterUrl()` | `${apiBaseUrl}/dop/asd/dashboard` | 兜底全局 DOP 工作台中心 |
| 需求进展 5 阶段节点 | `boardLink('requirement', metric, view, { loginCode })` | 5 阶段节点：`${apiBaseUrl}/dop/asd/listmode?stageId=<pending\|accepted\|reviewed\|in_operation\|released>&from=dashboard&<managerUserId\|businessOwnerUserId>=<loginCode>` | 5 阶段节点按当前视角携带 `managerUserId` / `businessOwnerUserId`；`inOperation` 映射 `stageId=in_operation`；`inProgress`/`total`/`abnormal`/`avgAccept`/`avgAnalyze` 无平台目标页，返回空串且 UI 不添加 `.heluo-wb-clickable`、不渲染悬停动效 |
| 实施进展 · 排期状态 | `boardLink('implementation', 'release.*', view)` | `${apiBaseUrl}/dop/asd/relManage?<processStateId\|progressStatusId>=<val>&personnelId=<1\|2\|3>&personnelValue=<responsible\|creator\|participate>&activeName=person` | `waitReleasing` 映射 `processStateId=approved`，`delayed` 映射 `progressStatusId=delay`，其余 3 项走 `processStateId` |
| 实施进展 · 故事状态 | `boardLink('implementation', 'story.*', view)` | `${apiBaseUrl}/dop/asd/story?paramName=<progressState\|delayState>&paramValue=<val>&personnelId=<1\|2\|3>&personnelValue=<responsible\|creator\|participate>&activeName=person` | 正常/暂停走 `progressState`，规划延期/实施延期走 `delayState`；`story.total` 返回空串不跳转 |
| 项目进展阶段节点 | `boardLink('project', stage, view)` | `${apiBaseUrl}/dop/asd/projectManage?stageId=<snake_case_stage>&tabName=<responsible\|participant>` | 9 个阶段节点映射为蛇形小写 `stageId`；`total`/`delay` 返回空串不跳转 |

## 4. 一期接口、CLI 与工具复用边界

| 类别 | 通道 / 工具标识 | 载体与来源 | 一期权限 | 用途说明 |
|---|---|---|---|---|
| 工作台 UI 聚数主通道 | DOP 19 条 HTTP API（见 §3） | Host `src/shared/dop-client.mjs` + `src/domains/{overview,requirement}/api.mjs` + `src/shared/rmp-sso.mjs` | 一期 P0 只读 | 支撑 7 路待办、三大进展板、「我的需求」「我的用户故事」「RMP 文档检索/大纲/正文」全部面板与提示词上下文 |
| 工作台查询、交付与受控 OA 审批工具 | 只读与本地交付工具（13 个）：`forge_workbench_requirement_read`、`forge_workbench_story_read`、`forge_workbench_rmp_doc_search`、`forge_workbench_rmp_outline_read`、`forge_workbench_rmp_section_read`、`forge_workbench_todo_summary`、`forge_workbench_kb_search`（EKB 直连/代理双轨）、`forge_workbench_requirement_attachments`、`forge_workbench_doc_inspect`（`.docx`/`.pdf` 分章节文本与内嵌图隔离抽取）、`forge_workbench_template_fetch`（固定语义模板清单/按需同步缓存母版）、`forge_workbench_doc_render`（基于脱敏 OOXML 壳 + 品牌档案确定性套壳渲染，支持 `stage: 'append' \| 'render'` 分段草稿累加并自动交付）、`forge_workbench_doc_deliver`（独立校验与刷新交付卡片）、`forge_workbench_oa_req_docs_list`（查询当前用户未提出已发版文档）<br>受控写工具（1 个）：`forge_workbench_oa_req_propose`（两步提交 OA审批：`createBusinessTask` → `demandSynchronization`；强制要求显式 `confirmed: true` 人工确认门禁，支持第 2 步失败后传回 `busReqId` 幂等重试） | `@heluo/forge-plugin-devops-workbench` Host `src/tools.mjs`（经 `ctx.tools.register`） | 绝大多数只读；`forge_workbench_oa_req_propose` 经强确认门禁写回 RDP OA审批 | 在现有需求/故事/RDP 读面、RAG 检索与确定性成文交付之外，补齐基于真实文档正文自动提炼需求名称/背景/概述并经用户确认后发起 RDP OA审批的闭环 |
| 随包需求与故事工作区 Skill | `dop-req-docgen`、`dop-story-split`（注册名与可见策略：`{ modelInvocable: true, userInvocable: true }`；旧版 `req-clarify` 已退役） | `@heluo/forge-plugin-devops-workbench` 随包 `skills/dop-req-docgen/` 与 `skills/dop-story-split/`（含按需参考 `references/sync-contract.md`） | 方法论编排（仅同步本地内存草稿，零远端写权限） | 分别联动右侧「业务需求文档工作区」与「智能拆分用户故事」4 步工作区，完成多轮澄清、大纲/骨架规划、逐节成文/三段式 AC 细化与可选金鱼盲审，最终由用户在右侧手动保存或提交至 RDP / DOP |
| 对话框交互式澄清选单与交付卡片 | 提问：`ask_user_question`<br>产物卡片：`conversation.chat.turnTail` + `fileActions` | DSH 内置 `dsh-tool-ask-user` / `dsh-client-ui-user-questions` 与宿主公开 `turnTail` / `workspaceFiles` / `fileActions` | 对话交互协同 | 多轮澄清与确认书拍板直接复用原生 `ask_user_question` 交互选单；文档生成并调用 `forge_workbench_doc_deliver` 后，由工作台浏览器插件在回复尾部渲染带「下载 Word (.docx)」与「侧边栏预览」按钮的交付卡片（二期预留「保存至需求管理平台」） |
| 已有 CLI 复用 | `forge_devops_query`、`forge_devops_change_context` | `@heluo/forge-plugin-devops`（`dop`） | 只读启用 | 联合读取故事关联 `systemChanges` 的变更详情、子系统与独立验收要求 |
| 已有 CLI 复用 | `forge_devops_artifact_write` | `@heluo/forge-plugin-devops`（`dop`） | 本地产物 | 将 AI 生成的需求澄清纪要或方案草稿写入本机隔离工作区产物目录 |
| 已有 CLI 复用 | `forge_devops_change_update` | `@heluo/forge-plugin-devops`（`dop`） | 默认拒绝 | 需经 `change.clarification.write` 策略与用户确认，一期不从工作台触发 |
| 已有 CLI 复用 | `forge_gitee_*`（只读查询与评审判定） | `@heluo/forge-plugin-gitee`（`gh`） | 只读启用 | 核查待评审 PR/MR 与代码库上下文；写与 push 保持默认拒绝 |
| 已有鉴权复用 | `heluo-forge auth whoami` / `token` | `@heluo/forge-core-iam` CLI 与 `ctx.iam` | 只读/刷新 | 为工作台 API 适配器与调试脚本提供统一会话判态与 Access Token |
| 对话 Agent 可选扩展 | DOP MCP Server | DSH 原生 `dsh-mcp-client` | 可选独立配置 | 供用户在将提示词填入对话并发送后，主对话大模型按需补充调用，不作为工作台看板轮询后端 |
| 待定 / 二期候选 | 新建需求/流转写 API 及 `project` / `dev` / `test` / `delivery` / `insight` 五页签接口 | DOP API / 各领域平台 | 一期禁用 | 涉及写回平台与二期五个未定页签，需经需求澄清与策略 G2 审批后单列契约 |

## 5. 一期提示词模板契约

工作台右侧 UI 触发的标准化提示词生成动作必须携带显式来源标头、结构化上下文坐标、人机确认边界并指向随包 `dop-req-docgen` / `dop-story-split` Skill 与 `forge_workbench_*` 只读/本地草稿同步工具（方法论细节留在技能包内按需加载，不把长篇规则硬编码进提示词），工作台绝不自动发送。详见 [需求多轮澄清与文档交付详设](../design/plugins/forge-devops-workbench-req-clarify.md)。

| 场景键 | 触发入口 | 注入上下文来源 | 输出上限与裁剪规则 | 送入对话行为 |
|---|---|---|---|---|
| `req.clarify.start` | 「需求」页签顶部唯一主入口「需求澄清与编写」 | 目标模板（默认业务需求说明书 V1.6，`templateId`/`templateName`）、用户输入业务诉求（允许空选平台资料，纯文本即一句话需求）、0..N 份已选 RDP 文档坐标及大纲摘要、0..N 个已选 DOP 需求与选中附件 ID；对话框本地附件支持点选/拖拽并随新会话原生自动纳入，不设独立勾选开关 | 业务诉求上限 4,000 字符；平台背景汇总上限 16 KiB，仅注入坐标与关键摘要，具体大纲/正文/RAG 由模型调用工具拉取 | 填入新会话或当前会话草稿箱（不自动 `send()`），弹窗中不配置“导出/标注/保存 RDP”选项 |
| `req.oa.propose` | 「我的需求文档」卡片 `OA审批` 按钮或勾选多文档后的批量 `OA审批` 按钮 | 选中的 1..20 份已发版需求文档坐标（`docId`、`iid`、`code`、`name`、`version`、`departmentName`）及当前申请人姓名 | 仅注入文档坐标与任务指令，由小原调用 `forge_workbench_rmp_outline_read` / `forge_workbench_rmp_section_read` 通读正文后自动生成需求名称、需求背景及必要性分析、需求概述并展示预览卡；强约束未经用户明确确认不得向 `forge_workbench_oa_req_propose` 传入 `confirmed: true` | 优先新建会话写入草稿箱，宿主不支持时回退当前会话草稿箱（绝不自动 `send()`） |
| `req.card.clarify_and_split` | 「我的需求」卡片操作 | `/asd/api/requirement/one/<id>`（77 字段中的核心描述、双负责人与 `reqDocs`） | 仅提取核心业务背景与附件目录，不塞入无关系统/审批冗余字段 | 提示词携带 `reqNo`，引导 Agent 按需深挖 |
| `story.card.design_and_prep` | 「我的用户故事」卡片操作 | `/asd/api/story/one/<id>`（`requirement` + `systemChanges` + `storyAC`）+ 可选 `/asd/api/sprint/issue/list` 与 `forge_devops_change_context` | 单条故事完整字段与验收准则，附加 `systemChanges` 变更号便于串联查询 | 用户确认后填入草稿箱，支持一键切换/复制到当前对话 |

## 6. 外网独立挡板与内网零 Mock 硬约束

遵循与 `@heluo/forge-core-iam` 一致的“插件本体零内置 Mock + 进程外独立 HTTP 挡板”架构，从物理与工程双重维度保证内网环境绝不可能使用假数据：

1. **插件代码与配置红线**：
   - `packages/forge-plugin-devops-workbench/` 源码中禁止存在 `mock-provider`、测试 fixture JSON 文件、`authMode: 'mock'`、`credentialRef` 或 `allowMock` 开关。
   - 公版默认不内置真实内网域名（UI 示例占位 `https://dop.corp.example`）；内网可通过「本机连接配置（`apiBaseUrl` 热更新持久化）」>「企业私版包配置」>「环境变量 `FORGE_DEVOPS_DOP_ENDPOINT`（及 `FORGE_DEVOPS_TIMEOUT_MS`）」>「安装期判定的网络区域入口」四层快速切换（持久化文件仅保存 `apiBaseUrl` 与 `requestTimeoutMs`；第四层只读企业底座公布的记录，不派生入口、不对多个地址竞速）；若四者均未配置则按 Fail-Closed 报错引导，不回退、不伪造空/假看板数据。
   - 若配置的 `apiBaseUrl` 主机为 `127.0.0.1` 或 `localhost`，UI 仅在顶部渲染只读提示「当前连接本地联调端点」，用以防止本地调试与内网生产混淆，不改变真实请求行为。
2. **外网进程外独立挡板（`scripts/probe/mock-dop-server.mjs`）**：
   - 位于仓库 `scripts/probe/` 目录下（打包审计规则 [scripts/lib/bundle-rules.mjs](../../scripts/lib/bundle-rules.mjs) 禁止测试与脚本文件进入发布 tarball），完全独立于插件包运行。
   - 仅使用 Node.js 内置模块实现，强制监听 `127.0.0.1` 本地回环地址，读取 [fixtures/dop-workbench](../../scripts/probe/fixtures/dop-workbench/manifest.json) 二次脱敏夹具，1:1 仿真全部 DOP 裸头+403、RDP `/sso` 换 `_tk` 与 `_u_info` Cookie + Bearer + 401、form-urlencoded 与 `multipart/form-data` 强校验、`POST /rdp/vpgatway/vrmprovider/vrm/doc/listPage`（含 JSON body 静默忽略过滤、`expression:"like"` 报 `VP302503`、19 位 `inamerole` 与 `_writingtask:"1"` 标注）、`POST /rdp/vpgatway/vrmprovider/rms/api/listReqDoc`、`POST /rdp/vpgatway/vrmprovider/vrm/business/createBusinessTask`、`POST /rdp/vpgatway/vrmprovider/rms/dataSync/demandSynchronization`（含提出状态机 `1002234 → 1002235 → 1002236 / 1002234` 与 `rms/api/syncOAReqStatus` 回调仿真）、`GET /rdp/vpgatway/vrmprovider/vrm/documentfolder/getFolderTreeData`、`POST /rdp/vpgatway/vrmprovider/vrm/doc/getUploadFileSize`、`POST /rdp/vpgatway/vrmprovider/vrm/upload`、`POST /rdp/vpgatway/vrmprovider/vrm/doc/saveDoc`（含 `VP203` 修订模式与非法文档错误及动态写入列表）、`POST /rdp/vpgatway/aiprovider/api/llm/search`（含 18–22 位长整型模拟与 `200 空体` 命中失败语义）、`listPageByDocVer` `knowledgeBaseStatus` 筛选、`api/all/pageData?entityid=137` 模板目录、`rms/api/downloadDoc` 纯净中性空白 `.docx` 流、`/aic/api/workbench/doc-brand-profile`（`示例企业`、`uiLabels` 与动态 204×48 PNG + SHA-256 及 `x-mock-brand-labels` 覆盖）、`/asd/api/requirement/<id>/story/paged` 与 `/attachment` + `/attachment/download`（含 `400 附件不存在` 故障）及 `x-mock-scenario` / `x-mock-fault` 可控故障注入。
   - 外网可与 `scripts/probe/mock-iam-gateway.mjs` 联合启动完成从企业 IAM 登录到工作台看板及提示词生成的完整端到端闭环；进入内网发布时通过 [private-bundle.mjs](../../scripts/lib/private-bundle.mjs) 注入真实企业 `apiBaseUrl`，即可直接联调上线。

## 7. 夹具脱敏审计规则

纳入仓库 `scripts/probe/fixtures/dop-workbench/` 的所有样本必须满足二次脱敏审计底线，并纳入自动化单元测试守卫：

1. **网络与服务标识**：所有域名与内网 IP 剔除或改为 `corp.example` / `dop.example` / `rmp.example` / `127.0.0.1`。
2. **人员、电话与组织脱敏**：所有工号（`000001`）、人员中文名（`示例用户N`，含 ITSM 工单 `ASSIGN_NAME`/`CREATOR`/`applicantName`/`CURRENT_ACCEPTANCEMAN_NAME`）、部门全称与部门编码（`ORG-MOCK-NNN` / `示例一级部门` / `示例二级部门`）、手机号（采用 `000-0000-0001` 等非 11 位真实号段占位）与邮箱（采用 `user01[at]corp.example` 或 `null`，严禁含标准邮箱地址格式）均须彻底泛化，禁止保留具体单位、分支机构或个人隐私。
3. **文件体积裁薄与代表性**：例如 `/uam/api/user/myProfile` 实测响应达 4.77 MB，入库测试夹具必须裁剪 `teams`/`roles` 数组至 1–2 条代表项（控制在 10 KiB 以内），不得触及仓库单文件体积限制。
4. **字段契约零失真**：所有 JSON 顶层键名、数据类型、合法空态（如 `story_one` 的 `sprint: null`、`requirement_progress_business` 的 `averageAcceptDays: null`、`rmp_getTabContent` 的 `<p class="nodata"></p>`）与枚举结构原样保留；`odo_procalmation.json`（纯数组 `data` + `total`）、`sprint_issue_list.json`（63 字段实测样本）与 `odo_itsm_process_url.json` 已由 2026-11-27 补充语料完成对齐并彻底二次脱敏（清除内网残留 IP/域名/真实姓名）。
