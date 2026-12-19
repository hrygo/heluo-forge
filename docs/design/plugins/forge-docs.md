# 云文档接入插件（@heluo/forge-plugin-wps）详细设计

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-DESIGN-037 |
| 文档名称 | 云文档接入插件（@heluo/forge-plugin-wps）详细设计 |
| 版本 | V0.1 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | DSH 平台组（代拟） |
| 负责 | 平台组（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-18 |
| 门禁 | 设计：索引登记与评审；实机：目标内网 WPS 365 私有化实例；发布：`forge-policy` 写动作登记与凭据预置（见 §12） |
| 模块状态 | 可用（下游插件；源码树 207 项离线用例通过，仓库包 200 项通过（不含内部安装脚本探针）；目标内网验收与发布前置见 §12） |

> 编制依据：目标宿主 DSH 以仓库根 `.dsh-version` 基线为准的宿主接口（`tools`、`credentials`、`webServer`、`slots`、`locale`、`ctx.inject`/`ctx.effect`），以及 WPS 365 私有化 OpenAPI 的授权、换票、签名与 `/v7` 文件接口。接口字段、错误码与处理路径以本插件源码与测试为当前事实；真实内网实例的接口返回、`items[]` 包裹层、`Kso-Date` 容差与登出后 token 是否即时失效属未验项，登记于 §12。
>
> 关联文档：[总体架构](../../architecture/platform-architecture.md)、[需求基线](../../requirements/requirements-baseline.md)、[逐模块设计索引](../README.md)、[企业产物发布与分享设计](../enterprise-artifact-publishing.md)（CORP-DSH-DESIGN-021）、[DSH 插件高阶规范](../../engineering/dsh-plugin-conventions.md)。

## 1. 结论

`@heluo/forge-plugin-wps` 是面向企业内网 WPS 365（KSO）私有化部署的 DSH 下游插件，给个人助手提供六个工具：`forge_docs_whoami`、`forge_docs_list`、`forge_docs_search`、`forge_docs_meta`、`forge_docs_download` 与 `forge_docs_upload`。它把「列目录、搜索、看元信息、下载、上传并返回分享链接」收进对话，不代理任何云文档数据，也不修改 DSH 核心。

插件是单个安装单元（Host + Client 双半），作为 `@heluo/forge-*` 下游扩展交付，包名与目录按仓库规范为 `@heluo/forge-plugin-wps` / `packages/forge-plugin-wps`；补丁层以 `cordis:group` 版本化装配门（`forgeEnterpriseBase@<baseVersion>`）约束子行，只有同一 Profile 中版本匹配且已就绪的企业底座才装载，可经 `dsh plugin add` 或插件页单独安装。首次授权走企业统一认证的 OAuth 授权码回环（固定 `127.0.0.1:17890`）；换票与业务请求签名都在本进程完成，APPKEY 只存在本机凭据库（默认引用 `docs_appKey`），每次使用时现取，不写进配置、日志或回复。

0.4.0 起移除了 CS 中转（不再需要 `csBaseUrl`）；0.4.7 起移除了右侧预览页签、预览中转回环与输入框快捷入口——界面只保留设置页「设置 → 云文档」、文档列表/详情/下载/上传卡片以及列表内可点击的分享链接。上传是同名冲突先停先给证据、由用户拍板的受控写动作；其 `forge-policy` 动作分类尚未登记，是发布前硬前置。

## 2. 目标与非目标

**目标**

- 六个工具覆盖只读查询（账号、目录、搜索、详情、下载）与上传（返回文件名与分享链接）。
- 每条返回都有可判定的状态；失败能归因到网络、授权、权限、参数四类，并给出下一步。
- 首次授权在企业 IAM 单点完成；token 存在宿主凭据服务，支持刷新、过期重登与彻底断开。
- 列表与搜索结果中的每条文档都带分享链接；上传成功后同时返回文件名与链接。
- 同名上传不静默覆盖：先返回对比证据与一次性决策令牌，用户选择覆盖或保留两者后再执行。
- 配置缺失不使整条 entry 失活：工具照常注册，调用时返回带缺失键名的可操作错误。
- 装得上、退得掉：单包安装；卸载或插件销毁只关本地回环并清缓存，不擅自删除用户授权。

**非目标**

- 不做在线编辑、协同、评论、移动、重命名、删除；上传是整份文件上传，不修改文档正文。
- 不做企业 IM 会话选择、消息发送或投递回执；该类能力属企业 IM 互通的公共能力（Epic #239），不是本插件职责。
- 不做固定版本分享链接或外链有效期控制；链接由云文档站点生成与校验权限。
- 不做分块上传（单次上传上限默认 100 MiB）、不做后台保活进程、不做 MCP 服务端。
- 不内嵌侧边栏预览、iframe 中转或对话输入框快捷菜单；文档列表直接给出可点击的分享链接，文档卡提供「在浏览器打开」。
- 不把租户密钥写进配置；正式包不含 `testAppKey`。

## 3. 需求与依赖

| 需求/验收 | 关系 | 说明 |
|---|---|---|
| 只读查询闭环 | 支撑 | 列目录、搜索、元信息、下载四类只读操作可完成并明确失败原因 |
| 需求基线 §2 企业产物发布/云文档托管（issue #728） | 部分支撑 | 提供文档接入、上传与链接获取；IM 发送与固定版本分享不在本模块 |
| 插件隔离（REQ-17） | 支撑 | 配置缺失、凭据服务缺失、IAM 缺失均降级为可操作错误，不阻断其他插件 |
| IAM 登录与会话 | 依赖 | 仅用于身份比对（工号与 `principal.subject`）；缺失时降级为未核验并如实标注 |

| 依赖 | 类型 | 版本约束 | 缺失时的行为 |
|---|---|---|---|
| 企业底座 `@heluo/forge-enterprise-bundle` | peer / 装配门 | 源码 `workspace:*`；产物精确到 `0.1.0`，补丁门 `forgeEnterpriseBase@0.1.0` | 目标 Profile 缺底座或版本不匹配时 `cordis:group` 门不装配插件行；工具与设置页均不出现 |
| DSH 宿主 `tools` | 宿主服务 | `engines.dsh` 跟随仓库根 `.dsh-version` 基线（见 `package.json`） | 不注册工具；日志记录注册失败，不抛装配异常 |
| DSH 宿主 `credentials` | 宿主服务 | 同上 | 工具仍注册；调用时返回 `DOCS_CREDENTIALS_UNAVAILABLE` |
| DSH 宿主 `webServer` | 宿主服务 | 同上 | 不注册 `/api/forge-docs/*`，设置页无法查询授权状态 |
| DSH 宿主 `slots`、`locale` | 宿主服务 | 同上 | 不渲染设置页与卡片，工具面不受影响 |
| DSH 宿主 `iam`（可选） | 宿主服务 | 同上 | 身份硬校验降级为未核验，不阻断授权与工具 |
| 企业 IAM 统一认证 | 外部系统 | 目标环境核验 | 授权页无法完成登录，工具返回授权类错误 |
| WPS 365 私有化（KSO）站点 | 外部系统 | 目标环境核验 | 工具返回网络或权限类错误 |
| 本机凭据库中的 `docs_appKey` | 本机凭据 | `credentialRefs.appKey` 可改 | 换票与签名前返回缺密钥错误，提示写入凭据库 |

## 4. 扩展形态与边界

| 项 | 内容 |
|---|---|
| 形态 | 下游单安装单元：Host 插件（`src/index.mjs`）+ Client 插件（`client.js`），由 `cordis.patch.yml` 以 `cordis:group` 版本化企业底座装配门包住插件子行（`id: heluo-wps`，包根名 `@heluo/forge-plugin-wps`）；角色为 consumer，由 `@heluo/forge-enterprise-bundle` peer 配对，可单独经 `dsh plugin add` 或插件页安装到已有匹配底座的 Profile |
| 运行位置 | Host 在本机 DSH Host 进程；Client 在浏览器/桌面渲染端；OAuth 回环只监听 `127.0.0.1:17890` |
| 目标 DSH 与 SDK | 目标版本见仓库根 `.dsh-version`（本插件 `engines.dsh` 跟随该基线）；Node `>= 18`（使用 `AbortSignal.timeout`）；纯 ESM |
| 使用的 seam 或服务 | `tools`（注册工具）、`credentials`（token、下载基线、APPKEY 引用读取）、`webServer`（设置页接口）、`slots`（`tool.call.toolview`、`settings.section`）、`locale`（文案）、`iam`（可选身份比对） |
| 不修改的核心 | 不改 DSH 宿主、底座 bundle、其他插件；不提供后台常驻进程 |
| 装配方式 | `cordis.patch.yml` 只插入一个 `cordis:group` 门：`group: true`、`inject: { forgeEnterpriseBase: true, 'forgeEnterpriseBase@<baseVersion>': true }`，其 `config:` 下挂插件子行（`id: heluo-wps`）；子行显式写 `config: {}` 或预置值，避免宿主校验收到 `undefined` 导致整条 entry 失活。代码侧 `inject = []`，全部依赖走 `ctx.inject` 动态获取；`apply()` 不返回业务对象（清理通过 `ctx.effect` 注册），避免 Cordis 将其当无效 effect 导致整条 entry 卸载 |

**对外导出面**（`package.json` `exports`）：`.`（Host 入口）、`./client`、`./config`、`./errors`、`./sign`、`./tools`、`./locale/*.json`、`./icon`。其中 `./sign` 只导出签名纯函数，不持有密钥；客户端注册的卡片组件不额外导出数据通路。

## 5. 接口与配置

### 5.1 配置项

| 配置项 | 类型 | 默认值 | 必填 | 说明 |
|---|---|---|---|---|
| `ksoBaseUrl` | string | — | 是 | 云文档站点根地址，`http://` 或 `https://`；不得包含 `/openapi` |
| `appId` | string | — | 是 | 开发者后台 APPID，即 OAuth `client_id` |
| `apiPrefix` | string | `/openapi` | 否 | 授权、换票与业务接口共用路径前缀；公有云域名为 `openapi.wps.cn` 时显式置空串 |
| `redirectUri` | string | `http://127.0.0.1:17890/callback` | 否 | 必须与后台登记值逐字符一致；主机仅允许回环地址 |
| `loopbackPort` | number | `17890` | 否 | 授权回环监听端口；被占用时明确失败，不自动换端口 |
| `scopes` | string[] | 六项默认 | 否 | `kso.user_base.read`、`kso.drive.read`、`kso.drive.readwrite`、`kso.file.read`、`kso.file.readwrite`、`kso.file.search`；须与后台勾选并审批的能力一致 |
| `credentialRefs.appKey` | string | `docs_appKey` | 否 | APPKEY 在凭据库中的引用名 |
| `signCacheTtlSeconds` | number | `0` | 否 | 签名头复用窗口；`0` 表示每次现签 |
| `httpTimeoutMs` | number | `15000` | 否 | 单次请求超时，不自动重试 |
| `uploadMaxBytes` | number | `104857600`（100 MiB） | 否 | 单次上传文件大小上限；超限直接拒绝 |
| `identityStrict` | boolean | `true` | 否 | 要求 KSO 返回的工号等于 IAM `principal.subject`；仅当该环境 subject 非工号时关闭 |
| `testAppKey` | string | — | 否 | **仅内网测试构建**：凭据库为空时的回退密钥；正式包不得包含 |

已移除字段必须显式报错而不是静默忽略：`csBaseUrl`（0.4 起不再需要 CS）、`appKey`（禁止明文写进配置，改为凭据库引用）、`credentialRefs.csToken`。未知字段同样拒绝。缺必填项时装配不抛异常，工具调用返回 `DOCS_CONFIG_INCOMPLETE`。

### 5.2 工具面

| 工具 | 类型 | 输入要点 | 输出要点 |
|---|---|---|---|
| `forge_docs_whoami` | 只读 | 无 | 连接状态、绑定核验档位、脱敏账号、scope、过期时间；实例无 `/v7` 用户接口（`users/current`）时降级用盘归属人并标注 `identitySource` 与 `degraded` |
| `forge_docs_list` | 只读 | `parentId`（默认 `"0"` 为盘根）、分页游标与页大小 | 每项含 `id`、`name`、`size`、`mtime`、`url`（分享链接）与分页游标 |
| `forge_docs_search` | 只读 | `keyword`、`scope`（`all`/`file_name`/`content`） | 匹配项同样带 `url`；缺失时按 `fileId` 调详情接口补查 |
| `forge_docs_meta` | 只读 | `fileId`、可选 `driveId` | 大小、修改时间、路径、版本等元信息与分享链接 |
| `forge_docs_download` | 只读 | `fileId`、目标本地目录（默认 `~/Downloads`，不可写时回退） | 保存路径、字节数、sha256；不覆盖同名本地文件，并记录下载基线供上传冲突判定 |
| `forge_docs_upload` | 写 | `filePath`（必填）、`parentId`、`driveId`、`fileName`、`onConflict`（`ask`/`copy`/`overwrite`）、`resolution`、`decisionToken` | 成功返回 `fileName`、`fileId`、`url`、`bytes`、`mode`；同名返回 `status: "conflict"` 与证据、选项及一次性令牌 |

工具描述明确要求：向用户呈现列表或搜索结果时**同时给出文档名称与链接**；上传成功也同时报告文件名与链接；冲突时不得替用户选择。

### 5.3 本机 HTTP 端点

Host 通过 `webServer.register({ kind: 'prefix', path: '/api/forge-docs' })` 注册，只服务 Client 半，不代理云文档数据：

| 方法与路径 | 用途 | 返回要点 |
|---|---|---|
| `GET /api/forge-docs/status` | 设置页查询状态 | 白名单字段：`connected`、`state`、`binding`、脱敏 `account`、`scope`、`expiresAt`、`site`、`appId`、`signMode`、`pending`；不回传 token |
| `POST /api/forge-docs/login` | 发起授权 | `{ authorizeUrl, port }`；浏览器打开授权页，回环接 code 后完成换票 |
| `POST /api/forge-docs/logout` | 彻底断开 | 删除本机授权记录并关闭回环 |
| `GET /api/forge-docs/healthz` | 本机就绪探活 | `keyPresent`（布尔）、`site`、`appId`；不发远端请求，不回密钥值或长度 |

业务失败一律 HTTP 200 + `{ ok: false, error: { code, message, kind, reason, retryable } }`；只有协议层问题（未知路径、请求体超限）返回 4xx。请求体上限 8 KiB。

### 5.4 界面注册点

| 槽位 | 内容 | 边界 |
|---|---|---|
| `settings.section` | 「设置 → 云文档」：授权状态、绑定档位、登录/重新授权、断开 | 只展示白名单快照；不展示 token 与密钥 |
| `tool.call.toolview` | 文档列表卡、文档详情卡、下载卡、上传/冲突卡、账号卡、错误卡 | 只用 `presentationMeta` 渲染；列表卡片每项链接可点击，文档卡提供「在浏览器打开」 |
| 宿主 `sidebarRight` + `sidebarRightTabs` | 仅用于授权跳转：优先复用宿主内置 `browser` 页签打开授权链接；不可用时交外部浏览器；失败如实返回 `blocked` 并展示链接 | 不注册预览页签，不提供预览面板或 iframe 中转 |

## 6. 权限、凭据与数据

| 项 | 处理方式 | 生命周期 | 失败时 |
|---|---|---|---|
| APPKEY（=`client_secret`） | 仅存本机凭据库，按引用 `docs_appKey` 现取；签名与换票共用同一 getter；正式包不写入配置 | 长期；轮换后下一次请求生效 | 缺失时返回 `DOCS_APPKEY_MISSING`，提示写入凭据库 |
| access/refresh token 与 grant | 存宿主 `credentials`，作用域 `forge-docs`、记录键派生自 `session`；由 token broker 串行刷新 | 授权期间；断开或收到明确失效时清除 | 刷新失败按错误码区分重新授权与暂时失败 |
| 下载基线 | 存 `credentials` 的 `baselines` 记录，按 `fileId` 保存版本、修改时间与下载时间；上限 200 条 | 随工作上下文保留；断开连接不清基线 | 无基线时冲突判定落到 `unknown`，不冒充安全 |
| 决策令牌 | 进程内 HMAC 签名的短期令牌（10 分钟），绑定盘、目录、文件名、已有文件 ID、版本与修改时间；一次性使用 | 10 分钟 | 过期、范围不符或证据已变时返回明确错误，要求重新发起 |
| 日志 | 只记事件名与元数据（工具名、原因码、冲突档位、版本数量）；不记 token、APPKEY、文档正文、姓名与完整工号 | 宿主日志保留 | 日志不可用不影响功能 |
| 文档数据 | 不经插件落盘缓存；下载写用户指定目录；上传读取用户指定本地文件 | 由用户目录与云文档站点管理 | 读写失败返回参数或权限错误 |

**身份归属校验**：授权回调写入前与取 token 使用前各比对一次。开启 `identityStrict` 时要求 KSO 返回工号等于 IAM `principal.subject`（`verified`）；实例不返回工号时只能按发起授权人标签比对（`tagged`）；无 IAM 会话为 `unverified`；不一致时 `connected=false` 并拦截。工号只以脱敏形式（如 `***86`）进入界面状态，工具返回值不含姓名与工号原文。

**OAuth 回环与换票**：授权链接为 `{ksoBaseUrl}{apiPrefix}/oauth2/auth?client_id&redirect_uri&response_type=code&state&scope=...`，`state` 为 32 字节随机数且逐次校验；`scope` 以原始逗号拼接（不编码为 `%2C`，避免网关误判 `invalid scope`）；授权页超时后关闭回环。换票请求为 `POST {ksoBaseUrl}{apiPrefix}/oauth2/token`：HTTPS 站点的 `client_secret` 明文提交；非 HTTPS 站点使用 `SEC {sha256(client_id:client_secret:utc).hex};{utc}` 形式，每次现算、不缓存。响应缺 `access_token` / `refresh_token` / `expires_in` 视为失败；换票响应未带 `scope` 时回退保存本次请求的 scope，避免状态被空值覆盖。

**请求签名**：每个业务请求带 `X-Kso-Date` 与 `X-Kso-Authorization`（`KSO-1`，HMAC-SHA256）。签名 URI 只取 `/v7/...` 相对路径（不含站点与 `/openapi` 前缀）；签名恒开，不设关闭降级档。

## 7. 流程

### 7.1 首次授权

```mermaid
flowchart TD
  A[设置页点击登录] --> B[POST /api/forge-docs/login]
  B --> C[监听 127.0.0.1:loopbackPort 并生成 state]
  C --> D[浏览器打开企业授权页]
  D --> E{回环收到回调}
  E -->|state 不符或超时| F[拒绝并提示重新发起]
  E -->|code 有效| G[POST oauth2/token 换票]
  G --> H[身份比对并写入 credentials]
  H --> I[状态返回 connected]
```

### 7.2 工具查询与下载

每次工具调用先确保运行时就绪（配置校验、凭据服务就绪），再从凭据读取当前 token；临近过期先刷新再请求。目录、搜索、详情统一走盘解析：列出盘（`/v7/drives`，回退 `/v7/drives/authorized`）取 `drive_id`，再拼 `/v7/drives/{drive}/files/{parent}/children`、`/v7/files/search`、`/v7/drives/{drive}/files/{id}/meta` 与 `/download`。任一文档缺 `url` 时按 `fileId` 补查详情并归一化 `url` / `link_url` 等字段。下载写入目标目录时若重名自动避免覆盖，成功后保存基线。

### 7.3 上传与同名冲突

```mermaid
flowchart TD
  A[forge_docs_upload 发起] --> B{带 resolution 与 decisionToken?}
  B -->|是| C[校验令牌范围与有效期]
  C --> D[复查目标文件仍与决策时一致]
  D -->|不一致| E[返回过期/失效，请重新发起]
  D -->|copy| F[按建议名上传副本]
  D -->|overwrite| G[以 file_id 上传新版本]
  B -->|否| H[在目标目录查找同名文件]
  H -->|无同名| I[申请上传→投递字节→提交上传]
  H -->|有同名| J[结合下载基线与版本历史判定冲突档位]
  J --> K{调用方 onConflict}
  K -->|copy| F
  K -->|overwrite 且判定安全| G
  K -->|ask 或判定危险| L[返回 status=conflict、证据、选项与一次性决策令牌]
  I --> M[补查详情取得分享链接并返回文件名与链接]
  F --> M
  G --> M
```

上传协议为 `POST /v7/drives/{drive}/files/{parent}/request_upload` → 向服务端签发的上传地址投递文件字节 → `POST .../commit_upload`；覆盖时在请求中带 `file_id` 并设置同名策略。冲突档位按证据从安全到危险分为：`same_as_baseline`（与本地下载基线一致）、`self`（最新版是本人修改）、`others_after_download`（下载后他人修改）、`others`（同名文件非本人创建或最新版由他人修改）、`unknown`（缺少版本权限或基线，证据不足）。`others_after_download`、`others`、`unknown` 为危险档：即使调用方写 `overwrite` 也必须停下让用户确认。`ask`/`copy` 的改名建议由目标目录现有文件名推导（如 `name (1).ext`）。

并发与取消：同一进程内刷新与上传由串行队列或单次请求约束；请求带超时，不自动重试写操作；冲突令牌绑定单次决策，重复提交按过期处理。退出或卸载时关闭回环、清签名缓存并停止进行中的授权；token 与基线保留在凭据库。

## 8. 失败模式

| 场景 | 行为 | 用户可见结果 | 是否可重试 |
|---|---|---|---|
| 配置缺 `ksoBaseUrl` / `appId` | 工具仍注册，调用返回 `DOCS_CONFIG_INCOMPLETE` 并列出缺失键名 | 明确提示需补哪些配置 | 补配置后重试 |
| 凭据服务未就绪 | 返回 `DOCS_CREDENTIALS_UNAVAILABLE` | 提示宿主凭据服务不可用 | 服务到达后重试 |
| 缺 APPKEY | 换票或签名前返回缺密钥错误 | 提示执行 `heluo-forge credential set --ref docs_appKey` | 写入后重试 |
| 未授权或 token 过期且刷新失败 | 按授权类错误返回，状态标记未连接 | 提示在设置页重新登录 | 重新授权 |
| 回环端口被占用 | 发起登录失败并提示占用端口 | 提示关闭占用程序 | 释放端口后重试 |
| 授权回调 state 不符或超时 | 拒绝回调并关闭回环 | 提示重新发起授权 | 重新发起 |
| 身份不一致（工号与 IAM 主体不等） | 不写入或清除授权，`connected=false` | 提示当前凭据属于其他账号 | 切换正确账号后重新授权 |
| 后台 scope 缺 `kso.file.readwrite` 或权限被撤 | 上传返回 `DOCS_UPLOAD_FORBIDDEN`，说明需勾选审批并在本机重新授权，附当前 scope | 明确缺哪类权限及当前 scope | 后台勾选审批并重新授权 |
| 站点不可达或超时 | 返回网络类错误，不重试 | 提示检查站点地址与网络 | 可重试 |
| 同名上传且需确认 | 返回 `ok:true`、`status:"conflict"` 与证据、选项、一次性令牌 | 展示证据由用户选覆盖或保留两者 | 带令牌二次调用 |
| 决策令牌过期或目标已变化 | 返回 `DOCS_DECISION_EXPIRED` 等参数类错误 | 提示重新发起上传 | 重新发起 |
| 超过 `uploadMaxBytes` | 上传前拒绝 | 提示文件超过单次上限 | 不可重试，需缩小文件 |
| 同名本地文件已存在（下载/改名） | 自动选择不冲突的文件名，不覆盖 | 返回实际保存路径 | 无需重试 |

## 9. 可观测性

| 事件 | 字段 | 去向 | 保留 |
|---|---|---|---|
| `docs.runtime.ready` | `ksoBaseUrl`、`appId`、`signMode` | 宿主日志 | 按宿主日志策略 |
| `docs.config.incomplete` | `code`、`detail` | 宿主日志 | 同上 |
| `docs.login.started` / `docs.login.state_mismatch` / `docs.login.timeout` | `port`、身份来源类别 | 宿主日志 | 同上 |
| `docs.oauth.refreshed` | `expiresIn` | 宿主日志 | 同上 |
| `docs.tool.failed` | `tool`、`reason` | 宿主日志 | 同上 |
| `docs.upload.conflict` | `level`、`versions`、`truncated` | 宿主日志 | 同上 |
| `docs.identity.repaired` / `docs.identity.repair_failed` | `hasName`/`hasId` 或 `reason` | 宿主日志 | 同上 |

日志不含 token、APPKEY、文档正文、姓名、完整工号或 decisionToken；`/healthz` 只回布尔值与地址。界面状态接口只回白名单字段。

## 10. 测试矩阵

| 层级 | 覆盖 | 命令 |
|---|---|---|
| 单元 | 配置校验与已移除键报错、签名向量与跨实现交叉验证、OAuth 表单与 SEC 形式、token broker 刷新与 scope 回退、冲突档位判定与决策令牌、错误归一化、上传文件名与大小上限 | `node --test test/config.test.mjs test/kso-sign.test.mjs test/signer.test.mjs test/oauth.test.mjs test/token-broker.test.mjs test/upload.test.mjs test/errors.test.mjs` |
| 契约/装配 | 宿主 `apply()` 返回 `undefined`、工具注册六个、配置缺失降级、`ctx.inject` 动态到达、`webServer` 路由挂载与卸载 | `node --test test/host.test.mjs test/tools.test.mjs test/integration.test.mjs` |
| 客户端 | 卡片与设置页渲染数据、分享链接与「在浏览器打开」、授权跳转落点；确认无预览页签与输入框入口 | `node --test test/client-preview.test.mjs` |
| 上传链路 | `request_upload`/`commit_upload` 报文、覆盖参数、补查链接、403 权限文案、多文件冲突 | `node --test test/upload.test.mjs test/upload-wire.test.mjs test/tools.test.mjs` |
| 全量 | 源码树 `node --test` 应 207 项全通过；仓库包剔除内部安装脚本探针用例后应 200 项全通过（0 跳过） | `node --test` |
| 实机 | 目标内网实例完成授权、列目录、搜索、详情、下载、上传与冲突、撤权后拒绝；见 §12 未验项 | 目标环境人工/联调取证 |

## 11. 打包、升级与回退

- 包名 `@heluo/forge-plugin-wps`、目录 `packages/forge-plugin-wps`（按仓库 `packages/forge-*` 与 `@heluo/forge-*` 规范），角色为下游 consumer，`private: true`；`peerDependencies` 声明 `@heluo/forge-enterprise-bundle: workspace:*`（产物写成精确版本）与可选 `react`；`files` 只含 `src`、`client.js`、`cordis.patch.yml`、`locale`、`docs/DETAIL*.md`、`README.md`、`icon.svg`。
- `cordis.patch.yml` 在源码树保持中性（子行 `config: {}`）：只插入一个 `cordis:group` 门（`id: heluo-wps-gate`、`inject: { forgeEnterpriseBase: true, 'forgeEnterpriseBase@0.1.0': true }`），其 `config:` 下挂 `id: heluo-wps`、`name: '@heluo/forge-plugin-wps'` 子行并显式给出空配置；工具照常注册，调用时提示缺失配置。真实 `ksoBaseUrl` / `appId` 由 `scripts/configure.mjs --pack` 写入产物副本（同时把 peer 写成底座精确版本），不改源码树。
- 正式包不含 `testAppKey`；APPKEY 由目标机凭据库按 `docs_appKey` 提供。内网测试可用 `--test-app-key` 生成带 `-test` 后缀的临时包，验证后轮换密钥并改用正式包，临时包不得分发或提交。
- 升级：替换安装包并重启 DSH；凭据记录与基线保留，版本兼容以 `engines.dsh` 与所配对企业底座版本为准（补丁门与 peer 为精确版本，换底座版本需同步重打插件包）。若旧 Profile 仍写 `csBaseUrl` / `appKey` / `credentialRefs.csToken`，启动后调用会明确报移除原因，需删除旧键并按新配置补 `ksoBaseUrl` 与 `appId`。
- 回退：卸载插件并重启 DSH；本机凭据库中的 token 与基线不会自动删除，用户可在设置页先断开授权再卸载。重新安装旧版时需确认其配置字段与本版不冲突。

## 12. 未决事项

| 问题 | 需要谁回答 | 影响 |
|---|---|---|
| 上传写动作 `docs.file.upload` 尚未在 `forge-policy` 编译期动作分类登记，插件当前不调用策略门，补丁层也未插入 `heluo-policy` | 策略负责人 / 平台组 | 发布前硬前置；未登记前上传不具备统一策略拦截与审计口径 |
| 真实内网实例的 `/v7` 响应包裹层（`items[]`）、字段别名、`Kso-Date` 容差与时钟偏差、登出后 token 是否即时失效未留脱敏实测记录 | 目标环境验证人 | 影响错误归因与「断开」语义；不影响离线用例结论 |
| 后台已批准的 scope 是否为默认六项（尤其 `kso.file.readwrite`、`kso.drive.readwrite`） | 开发者后台管理员 | 缺项时授权报 `invalid scope` 或上传 403；可用 `scopes` 预置子集并重新授权 |
| 小原通道插件的文件交付读取宿主 `forgeCloudDocs.publish`；本插件 0.4.7 尚未导出该宿主服务 | 平台组 / 小原插件负责人 | 小原的 `deliver_file` 目前找不到提供方；是否作为跨插件公共集成面需确认接口与归属 |
| 目标企业 IM 发送与会话选择不在本插件范围，依赖企业协作聊天 Epic #239 与后续公共能力 | 项目负责人 / 平台组 | 影响 #728 的完整验收，不影响本插件的上传与取链接交付 |
| 是否支持分块上传、固定版本分享链接与更多写动作 | 项目负责人 | 当前明确不做，列入后续版本评估 |

## 实现与验证记录

- 源码树离线回归（2026-12-17）：`node --test` 207 项通过；覆盖配置、签名（与 `openssl` 交叉验证）、OAuth、token broker、上传协议与冲突决策、宿主装配、客户端预览移除与分享链接、安装脚本。
- 仓库包离线回归（2026-12-18）：`node --test` 200 项通过、0 跳过（仓库包不含历史 `cs/` 与内部安装脚本探针 `test/install-script.test.mjs`）；`node scripts/check-repo.mjs`、`node scripts/dsh-version.mjs check`、`node scripts/check-bundle-tarballs.mjs` 通过（底座门与 peer 改写经闭包审计）。
- 目标内网人工验证（2026-12-15 至 2026-12-17，测试实例）：完成企业授权、工具列表可见、列目录与上传流程；曾定位并修复「`apply()` 返回普通对象导致工具不可见」「默认 scope 缺 `kso.file.readwrite` 且换票空 scope 覆盖导致上传 403」「列表与上传缺分享链接」三类问题。上述实测未保留脱敏截图与请求日志，仓库不以此为完整验收证据；完整实机验收仍按 §12 未决项补齐。
- 未验：真实实例响应包裹层与字段差异、`Kso-Date` 容差、登出后 token 失效、撤权后访问拒绝、Windows/银河麒麟目标终端安装与升级。
