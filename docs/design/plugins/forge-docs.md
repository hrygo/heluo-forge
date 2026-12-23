# 云文档接入插件（@heluo/forge-plugin-wps）详细设计

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-DESIGN-039 |
| 文档名称 | 云文档接入插件（@heluo/forge-plugin-wps）详细设计 |
| 版本 | V0.5.1 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | DSH 平台组（代拟） |
| 负责 | 平台组（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-23 |
| 门禁 | 设计：索引登记与评审；实机：目标内网 WPS 365 私有化实例；发布：`forge-policy` 写动作登记与员工包交付链路（见 §12） |
| 模块状态 | 可用（0.5.0；离线用例 234 项通过、员工包/契约回归 80 项通过；V0.5 评审修订项已实现；目标内网验收与发布前置见 §12） |

> 编制依据：目标宿主 DSH 以仓库根 `.dsh-version` 基线为准的宿主接口（`tools`、`credentials`、`webServer`、`slots`、`locale`、`ctx.inject`/`ctx.effect`），以及 WPS 365 私有化 OpenAPI 的授权、换票、签名与 `/v7` 文件接口。接口字段、错误码与处理路径以本插件源码与测试为当前事实；真实内网实例的接口返回、`items[]` 包裹层、`Kso-Date` 容差与登出后 token 是否即时失效属未验项，登记于 §12。
>
> 关联文档：[总体架构](../../architecture/platform-architecture.md)、[需求基线](../../requirements/requirements-baseline.md)、[逐模块设计索引](../README.md)、[企业产物发布与分享设计](../enterprise-artifact-publishing.md)（CORP-DSH-DESIGN-021）、[DSH 插件高阶规范](../../engineering/dsh-plugin-conventions.md)。

## 1. 结论

`@heluo/forge-plugin-wps` 是面向企业内网 WPS 365（KSO）私有化部署的 DSH 下游插件，给个人助手提供六个工具：`forge_docs_whoami`、`forge_docs_list`、`forge_docs_search`、`forge_docs_meta`、`forge_docs_download` 与 `forge_docs_upload`。它把「列目录、搜索、看元信息、下载、上传并返回分享链接」收进对话，不代理任何云文档数据，也不修改 DSH 核心。

**命名对应**：文档名「云文档接入插件」；包名与目录 `@heluo/forge-plugin-wps` / `packages/forge-plugin-wps`；Host 索引入口 `src/index.mjs` 导出 `name: 'forge-wps'`（插件清单标识）；补丁子行 `id: heluo-wps`、装配门 `id: heluo-wps-gate`。`docs/design/README.md` 的插件索引按包名登记本设计，实现与验证记录按入口名 `forge-wps` 登记。

插件是单个安装单元（Host + Client 双半），作为 `@heluo/forge-*` 下游扩展交付；补丁层以 `cordis:group` 版本化装配门（`forgeEnterpriseBase@<baseVersion>`）约束子行，只有同一 Profile 中版本匹配且已就绪的企业底座才装载，可经 `dsh plugin add` 或插件页单独安装。首次授权走企业统一认证的 OAuth 授权码回环（固定 `127.0.0.1:17890`）；换票与业务请求签名都在本进程完成，APPKEY 每次使用时从本机凭据库现取，不写进配置、补丁层、插件包、日志或回复。

**交付通道（2026-12-21 评审定稿）**：非密钥配置只来自企业底座公布的 `docs` 命名空间（`forgeEnterpriseBase.docs.{dev,office}`，由发布配置文档 `plugin.docs.*` 经员工包 `enterprise-config.json` 带入），插件按底座公布的网络区域选用；APPKEY 只来自员工包加密密钥清单（`plugin.docs.{dev,office}.secrets.appKey` → 引用 `docs_dev_app_key` / `docs_office_app_key`），安装器写入本机凭据库，目标机不需要也不允许执行写密钥命令。源码树补丁层恒为中性 `config: {}`，不再有 `configure.mjs --pack` 独立打包渲染、`testAppKey` 或 `heluo-forge credential set`。`/api/forge-docs/*` 经宿主 `connection.admit` 只允许本机所有者访问。

**壳内登录会话复用（受信打开）**：桌面壳在员工包开启 `common.desktop.iam.sessionReuse` 时，插件在 `/api/forge-docs/login` 起好回环并生成 `state` 后调用 `ctx.iam.openTrusted({ pluginId: '@heluo/forge-plugin-wps', url, reason: 'cloud-docs-oauth' })`，壳在进程内保留的企业登录会话中打开授权窗口（只允许登记的伙伴 origin、壳观测到的 IAM origin 与登记的回调地址，命中回调自动关窗）。插件只得到 `{ opened, origin }`，不接触 IAM Cookie 或 token；未开启、未登记、旧宿主没有该能力或壳拒绝（`IAM_TRUSTED_OPEN_*`）时一律回退内置 `browser` 页签/系统浏览器路径。实现来自 #907 / PR #1025，开关缺省关闭且 #1195 安全裁决待定。

0.4.0 起移除了 CS 中转（不再需要 `csBaseUrl`）；0.4.7 起移除了右侧预览页签、预览中转回环与输入框快捷入口——界面只保留设置页「设置 → 云文档」、文档列表/详情/下载/上传卡片以及列表内可点击的分享链接。上传是同名冲突先停先给证据、由用户拍板的受控写动作；其 `forge-policy` 动作分类尚未登记，是发布前硬前置。

**V0.5 评审定稿（2026-12-22）**：① `forge_docs_upload` 恒为两段式——第一次调用只读预检、绝不调用 `request_upload`，返回 `status: "ready"` 或 `"conflict"` 与一次性 `decisionToken`；只有第二次带 `resolution` + `decisionToken` 的调用才可能执行上传，并命中 `tools/pre-execute` 的 `docs.file.upload` 策略门，消除“无冲突直传绕过策略门与审计”的路径。② `docs.file.upload` 登记时内容闸同时扫描待传文本文件的前 256 KiB（经 `exec.content` 私有正文通道，二进制按既有语义跳过），不再只看工具参数。③ 本地文件校验、摘要计算与上传投递都基于同一个以 `O_NOFOLLOW` 打开并 `fstat` 核验的文件句柄，`decisionToken` 额外绑定本地文件 `size + sha256`；上传时边投递边复算，未在 `commit_upload` 前核对一致即中止。④ 下载基线从凭据库迁到 Profile 数据目录下的普通状态文件（原子写 + LRU 淘汰），凭据库只留 APPKEY 与授权 token。⑤ 控制面超时与文件数据面超时拆分（新增 `transferTimeoutMs`）。⑥ 回环授权遵循单活语义（重复 `POST /login` 复用同一个进行中尝试）；双网员工包需为插件同时登记 `dev`/`office` 两个 origin。⑦ 同名检测优先 `/v7/files/search` 精确名查询，目录翻页截断不再阻断上传，改由服务端 `fail` 兜底并在 `400008007` 时定向反查冲突证据。⑧ 统一单站点默认引用名为 `docs_appKey`，分组模式固定 `docs_dev_app_key` / `docs_office_app_key`。⑨ 分支解决与 `main` 的索引冲突后再提交评审。

## 2. 目标与非目标

**目标**

- 六个工具覆盖只读查询（账号、目录、搜索、详情、下载）与上传（返回文件名与分享链接）。
- 每条返回都有可判定的状态；失败能归因到网络、授权、权限、参数四类，并给出下一步。
- 首次授权在企业 IAM 单点完成；token 存在宿主凭据服务，支持刷新、过期重登与彻底断开。
- 列表与搜索结果中的每条文档都带分享链接；上传成功后同时返回文件名与链接。
- 同名上传不静默覆盖：第一次调用只做只读预检并返回冲突证据（或可直接新建的 `ready`）与一次性决策令牌，用户选择后第二次调用才执行上传；任何实际调用 `request_upload` 的路径都先经 `docs.file.upload` 策略门。
- 上传不外发工作区外的文件：只读当前工作区内真实普通文件，拒绝符号链接、受保护文件名与 `$DSH_HOME`；令牌绑定本地文件指纹，投递字节来自已核验的文件句柄。
- 配置缺失不使整条 entry 失活：工具照常注册，调用时返回带缺失键名的可操作错误。
- 装得上、退得掉：单包安装；卸载或插件销毁只关本地回环并清缓存，不擅自删除用户授权。

**非目标**

- 不做在线编辑、协同、评论、移动、重命名、删除；上传是整份文件上传，不修改文档正文。
- 不做企业 IM 会话选择、消息发送或投递回执；该类能力属企业 IM 互通的公共能力（Epic #239），不是本插件职责。
- 不做固定版本分享链接或外链有效期控制；链接由云文档站点生成与校验权限。
- 不做分块上传（单次上传上限默认 100 MiB）、不做后台保活进程、不做 MCP 服务端。
- 不提供绕过 `docs.file.upload` 策略门的直传路径；第一次预检调用不写远端、不调用 `request_upload`。
- 不内嵌侧边栏预览、iframe 中转或对话输入框快捷菜单；文档列表直接给出可点击的分享链接，文档卡提供「在浏览器打开」。
- 不把租户密钥写进配置、补丁层或插件包；`appKey`、`testAppKey` 一并移除并拒绝。

## 3. 需求与依赖

| 需求/验收 | 关系 | 说明 |
|---|---|---|
| 只读查询闭环 | 支撑 | 列目录、搜索、元信息、下载四类只读操作可完成并明确失败原因 |
| 需求基线 §2 企业产物发布/云文档托管（issue #728） | 部分支撑 | 提供文档接入、上传与链接获取。小原通过 `forgeCloudDocs.publish` 交付工作区成品，IM 发送与固定版本分享不在本模块 |
| 插件隔离（REQ-17） | 支撑 | 配置缺失、凭据服务缺失、IAM 缺失均降级为可操作错误，不阻断其他插件 |
| IAM 登录与会话 | 依赖 | 上传工具和成品发布都要求有效的 IAM 员工身份及匹配的云文档授权。壳内登录复用可用时经 `openTrusted` 打开授权页 |
| 壳内登录会话复用（#907 / PR #1025） | 依赖（可选增强） | 桌面壳开启 `common.desktop.iam.sessionReuse` 并经员工包登记后，授权窗口在壳保留的登录会话中打开，复用企业统一登录；未开启、未登记或旧宿主时回退浏览器路径，不阻断授权 |
| 宿主访问准入 | 依赖 | `/api/forge-docs/*` 经 `connection.admit` 判定仅本机所有者可访问；`connection` 或 `connection.authentication` 缺失/异常一律 503（fail closed） |
| 写动作策略门与内容闸（#728 发布前置） | 依赖（发布前硬前置） | 实际执行上传的第二次调用必须经 `forge-policy` 的 `docs.file.upload` 策略门；内容闸除工具参数外还扫描待传文本文件前 256 KiB（二进制跳过），详见 §7.3 与 §12 |

| 依赖 | 类型 | 版本约束 | 缺失时的行为 |
|---|---|---|---|
| 企业底座 `@heluo/forge-enterprise-bundle` | peer / 装配门 | 源码 `workspace:*`；产物精确到 `0.1.0`，补丁门 `forgeEnterpriseBase@0.1.0` | 目标 Profile 缺底座或版本不匹配时 `cordis:group` 门不装配插件行；工具与设置页均不出现。底座未公布 `docs` 命名空间或网络区域时，工具返回 `DOCS_CONFIG_INCOMPLETE` / `DOCS_NETWORK_ZONE_UNKNOWN` |
| DSH 宿主 `tools` | 宿主服务 | `engines.dsh` 跟随仓库根 `.dsh-version` 基线（见 `package.json`） | 不注册工具；日志记录注册失败，不抛装配异常 |
| DSH 宿主 `credentials` | 宿主服务 | 同上 | 工具仍注册；调用时返回 `DOCS_CREDENTIALS_UNAVAILABLE` |
| DSH 宿主 `webServer` | 宿主服务 | 同上 | 不注册 `/api/forge-docs/*`，设置页无法查询授权状态 |
| DSH 宿主 `connection`（+ `connection.authentication`） | 宿主服务 | 同上 | 设置接口全部 503（`DOCS_HOST_UNAVAILABLE`），工具面不受影响 |
| DSH 宿主 `slots`、`locale` | 宿主服务 | 同上 | 不渲染设置页与卡片，工具面不受影响 |
| DSH 宿主 `profileContext`（可选） | 宿主服务 | 同上 | 下载基线无法落盘：不持久化基线，冲突判定退化为 `unknown`（不阻断工具，记录一次告警） |
| `forge-policy`（`docs.file.upload` 登记后） | 仓库内插件（后置接入） | 与目标底座/策略插件同版本 | 动作登记前上传不进入策略门（发布前硬前置，见 §12）；登记后由 `tools/pre-execute` 拦截实际写调用 |
| DSH 宿主 `iam` | 宿主服务 | 同上 | 不可用时禁止上传和发布。壳内登录复用不可用时授权页可在浏览器打开 |
| 企业 IAM 统一认证 | 外部系统 | 目标环境核验 | 授权页无法完成登录，工具返回授权类错误 |
| WPS 365 私有化（KSO）站点 | 外部系统 | 目标环境核验 | 工具返回网络或权限类错误 |
| 本机凭据库中的 APPKEY | 本机凭据 | 分组模式按网络使用 `docs_dev_app_key` / `docs_office_app_key`；仅本地单站点模式可用 `credentialRefs.appKey`（默认 `docs_appKey`） | 换票与签名前返回 `DOCS_KEY_MISSING`，提示确认员工包已把密钥写入凭据库 |

## 4. 扩展形态与边界

| 项 | 内容 |
|---|---|
| 形态 | 下游单安装单元：Host 插件（`src/index.mjs`，导出 `name: 'forge-wps'`）+ Client 插件（`client.js`），由 `cordis.patch.yml` 以 `cordis:group` 版本化企业底座装配门包住插件子行（`id: heluo-wps`，包根名 `@heluo/forge-plugin-wps`）；角色为 consumer，由 `@heluo/forge-enterprise-bundle` peer 配对，可单独经 `dsh plugin add` 或插件页安装到已有匹配底座的 Profile |
| 运行位置 | Host 在本机 DSH Host 进程；Client 在浏览器/桌面渲染端；OAuth 回环只监听 `127.0.0.1:17890` |
| 目标 DSH 与 SDK | 目标版本见仓库根 `.dsh-version`（本插件 `engines.dsh` 跟随该基线）；Node `>= 18`（使用 `AbortSignal.timeout`）；纯 ESM |
| 使用的 seam 或服务 | `tools`（注册工具）、`credentials`（授权 token 与 APPKEY 引用读取）、`profileContext`（可选：下载基线状态文件所在的数据目录）、`webServer`（设置页接口，`auth: 'anonymous'` + 自行经 `connection.admit` 校验）、`connection` + `connection.authentication`（访问准入）、`slots`（`tool.call.toolview`、`settings.section`）、`locale`（文案）、`iam`（可选身份比对与 `openTrusted` 受信打开）、`forgeEnterpriseBase`（`docs` 命名空间与 `network.zone`） |
| 配置与密钥来源 | 非密钥配置：发布配置文档 `plugin.docs.{dev,office}.{ksoBaseUrl,appId}` → `enterprise-config.mjs` 声明 → `build-employee-package.mjs` 校验 → 员工包 `enterprise-config.json` → 底座 `forgeEnterpriseBase.docs`。APPKEY：`plugin.docs.{dev,office}.secrets.appKey` → 员工包加密密钥清单（引用 `docs_dev_app_key` / `docs_office_app_key`）→ 安装器 `--deliver-secret --if-unchanged` 写入凭据库。目标机零命令；`docs` 未在发布配置列出时插件不随员工包交付 |
| 不修改的核心 | 不改 DSH 宿主、底座 bundle、其他插件；不提供后台常驻进程 |
| 装配方式 | `cordis.patch.yml` 只插入一个 `cordis:group` 门：`group: true`、`inject: { forgeEnterpriseBase: true, 'forgeEnterpriseBase@<baseVersion>': true }`，其 `config:` 下挂插件子行（`id: heluo-wps`）；子行显式写中性 `config: {}`（守卫测试禁止任何预置键），避免宿主校验收到 `undefined` 导致整条 entry 失活。代码侧 `inject = []`，全部依赖走 `ctx.inject` 动态获取（含 `bindConnectionAdmission` 声明的 `connection` 与 `connection.authentication`）；`apply()` 不返回业务对象（清理通过 `ctx.effect` 注册），避免 Cordis 将其当无效 effect 导致整条 entry 卸载 |

**对外导出面**（`package.json` `exports`）：`.`（Host 入口）、`./client`、`./config`、`./errors`、`./sign`、`./tools`、`./locale/*.json`、`./icon`。其中 `./sign` 只导出签名纯函数，不持有密钥；客户端注册的卡片组件不额外导出数据通路。

## 5. 接口与配置

### 5.1 配置项

| 配置项 | 类型 | 默认值 | 必填 | 说明 |
|---|---|---|---|---|
| `ksoBaseUrl` | string | — | 本地单站点模式必填 | 云文档站点根地址，`http://` 或 `https://`；不得包含 `/openapi`。员工包部署时由企业底座 `docs.{dev,office}.ksoBaseUrl` 按网络提供，不写在这一层 |
| `appId` | string | — | 本地单站点模式必填 | 开发者后台 APPID，即 OAuth `client_id`；员工包部署时由 `docs.{dev,office}.appId` 提供 |
| `dev` / `office` | object | —（底座注入） | 否 | 企业底座命名空间分组，每组只允许 `ksoBaseUrl` 与 `appId`；出现任一分组即按 `forgeEnterpriseBase.network.zone` 选中该组，密钥引用固定为 `docs_dev_app_key` / `docs_office_app_key`；分组模式下写 `credentialRefs` 报 `DOCS_CONFIG_INVALID` |
| `apiPrefix` | string | `/openapi` | 否 | 授权、换票与业务接口共用路径前缀；公有云域名为 `openapi.wps.cn` 时显式置空串 |
| `redirectUri` | string | `http://127.0.0.1:17890/callback` | 否 | 必须与后台登记值逐字符一致；主机仅允许回环地址 |
| `loopbackPort` | number | `17890` | 否 | 授权回环监听端口；被占用时明确失败，不自动换端口 |
| `scopes` | string[] | 六项默认 | 否 | `kso.user_base.read`、`kso.drive.read`、`kso.drive.readwrite`、`kso.file.read`、`kso.file.readwrite`、`kso.file.search`；须与后台勾选并审批的能力一致 |
| `credentialRefs.appKey` | string | `docs_appKey` | 否 | **仅本地单站点模式**（无 `dev`/`office` 分组）可覆盖的 APPKEY 引用名；分组模式固定为 `docs_<network>_app_key` |
| `signCacheTtlSeconds` | number | `0` | 否 | 签名头复用窗口；`0` 表示每次现签 |
| `httpTimeoutMs` | number | `15000` | 否 | **控制面**单次请求超时（授权、换票、盘/目录/搜索/元信息、`request_upload`/`commit_upload`），不自动重试 |
| `transferTimeoutMs` | number | `300000`（5 分钟） | 否 | **数据面**单次文件传输总超时（上传投递正文与下载正文流），与 `httpTimeoutMs` 独立；超时即中止流并返回 `DOCS_TIMEOUT` |
| `uploadMaxBytes` | number | `104857600`（100 MiB） | 否 | 单次上传文件大小上限；预检与执行前均校验，超限直接拒绝 |
| `identityStrict` | boolean | `true` | 否 | 要求 KSO 返回的工号等于 IAM `principal.subject`；仅当该环境 subject 非工号时关闭 |

已移除字段必须显式报错而不是静默忽略：`csBaseUrl`（0.4 起不再需要 CS）、`appKey`（禁止明文写进配置或补丁层，改为凭据库引用）、`testAppKey`（密钥不进配置与插件包，开发调试用合成凭据）、`credentialRefs.csToken`。未知字段同样拒绝。缺必填项时装配不抛异常，工具调用返回 `DOCS_CONFIG_INCOMPLETE` 并列出缺失键（分组模式形如 `dev.appId`）；有分组但底座未公布有效网络区域时返回 `DOCS_NETWORK_ZONE_UNKNOWN`；分组模式出现 `credentialRefs` 时返回 `DOCS_CONFIG_INVALID`。

**配置交付与出包校验**：非密钥值只经发布配置文档（`HELUO_RELEASE_CONFIG`）的 `plugin.docs.{dev,office}.{ksoBaseUrl,appId}` 流入，字段声明在 `services/forge-desktop/enterprise-config.mjs`，由 `scripts/build-employee-package.mjs` 的 `docsConfigOf` 按扩展适用网络（`common.networkZones`）校验并写入员工包 `enterprise-config.json` 的 `config.docs`；某网络缺任一键（每网络 3 键，两网络 6 键）即以 `CONFIG_INVALID` 拒绝，`plugin.docs` 存在而 `common.networkZones.dev`/`.office` 缺失同样拒绝。APPKEY 只存在于 `plugin.docs.{dev,office}.secrets.appKey`，随员工包加密密钥清单交付（引用名 `docs_dev_app_key` / `docs_office_app_key`），安装器经 `--deliver-secret --if-unchanged` 写入本机凭据库；`enterprise-config.json` 与补丁层永不包含密钥。插件运行时以 `mergeConfig(enterpriseBase?.docs ?? {}, ctx.fiber?.rawConfig ?? rawConfig)` 合并后调 `resolveConfig(..., { zone: enterpriseBase?.network?.zone ?? null })`。统一构建只复制 `package.json` 的 `files`、不执行插件 `scripts`（`prepack` 永不运行），因此独立打包渲染脚本（原 `scripts/configure.mjs` 的 `--pack`/`--stage`/`--print`/`--reset`/`--check`/`--test-app-key`）全部删除，包内 `scripts` 仅保留 `test`。

### 5.2 工具面

| 工具 | 类型 | 输入要点 | 输出要点 |
|---|---|---|---|
| `forge_docs_whoami` | 只读 | 无 | 连接状态、绑定核验档位、脱敏账号、scope、过期时间；实例无 `/v7` 用户接口（`users/current`）时降级用盘归属人并标注 `identitySource` 与 `degraded` |
| `forge_docs_list` | 只读 | `parentId`（默认 `"0"` 为盘根）、分页游标与页大小 | 每项含 `id`、`name`、`size`、`mtime`、`url`（分享链接）与分页游标 |
| `forge_docs_search` | 只读 | `keyword`、`scope`（`all`/`file_name`/`content`） | 匹配项同样带 `url`；缺失时按 `fileId` 调详情接口补查 |
| `forge_docs_meta` | 只读 | `fileId`、可选 `driveId` | 大小、修改时间、路径、版本等元信息与分享链接 |
| `forge_docs_download` | 只读 | `fileId`、目标本地目录（默认 `~/Downloads`，不可写时回退） | 保存路径、字节数、sha256；不覆盖同名本地文件，并记录下载基线供上传冲突判定；下载正文流式累计，超过上限立即取消读取 |
| `forge_docs_upload` | 写 | `filePath`（必填，绝对路径，须在当前工作区内）、`parentId`、`driveId`、`fileName`、`onConflict`（`ask`/`copy`/`overwrite`）；**第一次调用**不传 `resolution`/`decisionToken`，**第二次调用**必传 `resolution`（`create`/`copy`/`overwrite`）与 `decisionToken` | 第一次：只读预检，返回 `status: "ready" \| "conflict"`、一次性 `decisionToken`，冲突时附档位、证据与选项，截断时带 `listingTruncated: true`；第二次成功：`fileName`、`fileId`、`url`、`bytes`、`mode`；服务端 `400008007` 定向反查后返回 `status: "conflict"` 与新令牌（反查不可用才报 `DOCS_UPLOAD_CONFLICT`） |

工具描述明确要求：向用户呈现列表或搜索结果时**同时给出文档名称与链接**；上传成功也同时报告文件名与链接；冲突时不得替用户选择；第一次预检返回 `ready`/`conflict` 后，必须先让用户确认（或按用户原话直接选定）再发起第二次调用。

**上传的本地文件边界**：上传是独立的数据外流出口，只允许读取**当前工作区**（工具执行上下文 `exec.agent.session.header.cwd`，缺失即拒绝，不回退 `process.cwd()`）内的普通文件。单次调用内的路径校验与读取基于**同一个文件句柄**：先对工作区内路径的父目录做 `realpath` 确认仍位于工作区真实根，再以 `O_RDONLY | O_NOFOLLOW` 打开目标（拒绝符号链接），`fstat` 确认为普通文件并核对 `uploadMaxBytes`，之后的摘要计算或字节投递都从该句柄读取，**不再按路径二次打开**（消除校验后替换的 TOCTOU 窗口）。拒绝空路径/非绝对路径、`..` 或目录链接逃逸、符号链接、非普通文件、九类受保护文件名（`.env`、`.env.*`、`*.pem`、`*.key`、`id_rsa*`、`.npmrc`、`.netrc`、`credentials*`、`*.p12`）与 `$DSH_HOME` 下文件。不提供“额外允许目录”配置。**本地指纹**：预检时从该句柄流式计算 `sha256`，与工作区相对路径、字节数一并绑定进 `decisionToken`；第二次调用投递时从重新打开并核验的句柄边发送边复算 `sha256`，与令牌不一致即中止投递且不调用 `commit_upload`，返回 `DOCS_CONFLICT_STALE`。文本类待传文件的前 256 KiB 同时作为 `exec.content` 正文快照供策略内容闸扫描（二进制按既有语义跳过，见 §7.3）。

**两段式上传与令牌语义**：`forge_docs_upload` 恒为两段式。**第一次调用**（无 `decisionToken`）只读预检，绝不调用 `request_upload`、不触发 `docs.file.upload` 写裁决：先按上面的边界核验本地文件并计算指纹，再做同名检测——优先 `GET /v7/files/search` 按文件名精确查询（实例支持目录限定时带 `parentId`，否则在结果中按父目录过滤）；该接口不可用/无权限时回退目录翻页（最多 5 页）。找到同名文件则按下载基线与版本历史判定冲突档位（`same_as_baseline` / `self` / `others_after_download` / `others` / `unknown`），返回 `status: "conflict"` 与证据、选项；无同名返回 `status: "ready"`；目录翻页被截断且未找到同名时不再阻断上传，返回 `status: "ready"` 并标记 `listingTruncated: true`（是否同名由第二阶段服务端 `fail` 兜底）。两种结果都签发一次性 `decisionToken`：以进程内随机 32 字节密钥做 HMAC（密钥启动时生成、不落盘，重启后旧令牌全部失效），绑定盘、目录、文件名、已有文件 ID、版本与修改时间（`ready` 时为 `null`），以及本地文件工作区相对路径、大小与 `sha256`，载荷带随机 `jti`；只读 `verify()` 供作用域预检，执行前 `consume()` 一次消费（已消费集合 `MAX_CONSUMED_TOKENS=500` 有界并按过期清理），重复提交返回 `DOCS_DECISION_USED`，过期 `DOCS_DECISION_EXPIRED`，作用域不符 `DOCS_DECISION_SCOPE`。**第二次调用**必须同时带 `resolution` 与 `decisionToken`：先只读核对令牌作用域，再消费 `jti`，随后复查远端目标与本地文件——`overwrite` 时目标文件已被删除、版本/修改时间变化，或本地指纹（大小/`sha256`）变化，一律返回 `DOCS_CONFLICT_STALE` 要求重新发起预检，不带失效的 `file_id` 调 `request_upload`。实际写请求：新文件带上 `on_name_conflict: 'fail'`；覆盖带 `file_id` 与 `on_name_conflict: 'overwrite'`；`copy` 带上 `on_name_conflict: 'rename'`（客户端可另给出 `name (1).ext` 建议名，但不依赖完整目录列表）。若服务端在写入阶段返回同名冲突 `400008007`（预检截断或并发新出现同名），不自动覆盖、不自动改名、不自动重试：插件按开关定向调用 `/v7/files/search`（或详情接口）反查同名文件元信息，构造冲突证据与新的 `decisionToken`，以 `status: "conflict"` 返回；反查失败或无权限时返回 `DOCS_UPLOAD_CONFLICT` 并提示重新发起预检。上传目标为已有文件时同时带 `file_id` 与 `on_name_conflict: 'overwrite'`。若实例只签发 `store_response_keys.body_keys` 而未给 `header_keys`，返回 `DOCS_UPLOAD_UNSUPPORTED`（响应体凭据格式未核验，不猜测解析）。授权会话变化（`broker.epoch()` 于登录写入/断开递增）后，工具层缓存的盘 ID 与当前用户身份立即失效重取。

**超时与取消（数据面 vs 控制面）**：`httpTimeoutMs`（默认 15 s）只约束控制面请求（授权、换票、盘/目录/搜索/元信息、`request_upload`/`commit_upload`）；文件字节投递与下载正文流使用 `transferTimeoutMs`（默认 300 s，独立计时，覆盖单个文件的完整传输），避免 100 MiB 大文件在 15 s 超时下必现失败。超时立即取消流并返回 `DOCS_TIMEOUT`；写操作不自动重试，同一进程内刷新与上传由串行队列或单次请求约束。

**小原成品发布。** 同一 Profile 中的受信 Host 调用 `forgeCloudDocs.publish({ root, path, signal })`。工作区由调用方提供。插件通过 IAM 和云文档授权确认员工身份，复用上传工具的文件边界校验、单句柄读取、摘要复核、传输超时和提交逻辑。账户变更、授权失效或交办取消时停止后续请求。自动交付只在个人盘根目录新建文件，按盘列举目录，目录不完整或有同名文件时停止。上传时指定同名失败，避免并发创建导致覆盖。已由工具预检的文件仍须等待用户确认。接口返回值和去重规则见[小原文件交付](forge-xiaoyuan.md#2-连接与执行)。

### 5.3 本机 HTTP 端点

Host 通过 `webServer.register({ kind: 'prefix', path: '/api/forge-docs', auth: 'anonymous' })` 注册（声明 `anonymous` 是因为处理器自行校验，避免宿主提前拦截），只服务 Client 半，不代理云文档数据：

**访问准入**：每个请求先经 `connectionRejection(req, getConnection)`（`@heluo/forge-enterprise-bundle/connection-admission`，装饰 `bindConnectionAdmission(ctx)` 并声明 `connection` 与 `connection.authentication` 注入）。只有 `connection.admit(req)` 判定为 `principal.kind === 'owner'` 才放行；`admit` 返回 401/403 时相应拒绝，`connection` 缺失、未声明、同步接口异常或返回 Promise（异步）一律按 503 fail closed，不退化成"只看凭据"。拒绝响应不泄露配置、站点或账号信息：401 `DOCS_AUTH_REQUIRED`、403 `DOCS_FORBIDDEN`、503 `DOCS_HOST_UNAVAILABLE`。

| 方法与路径 | 用途 | 返回要点 |
|---|---|---|
| `GET /api/forge-docs/status` | 设置页查询状态 | 白名单字段：`connected`、`state`、`binding`、脱敏 `account`、`scope`、`expiresAt`、`site`、`appId`、`signMode`、`pending`；不回传 token |
| `POST /api/forge-docs/login` | 发起授权 | `{ authorizeUrl, port, openedVia: 'trusted' \| 'browser' }`；回环起好并生成 `state` 后先尝试 `ctx.iam.openTrusted` 在壳内登录会话打开授权页（`trusted` 时客户端不再开浏览器）；不可用时 `browser` 由客户端走内置 browser 页签/系统浏览器回退；回环接 code 后完成换票。**单活语义**：同一时刻只保留一个进行中的授权尝试——已有进行中尝试时重复 `POST /login` 直接复用同一个 `authorizeUrl` 与 `state`，不重复监听端口、不新起第二个回环；回调完成、超时或出错时先关闭旧回环并清空进行中状态，下一次调用才重新监听并生成新 `state`；端口被外部进程占用时返回 `DOCS_PORT_IN_USE`（被安全软件拦截返回 `DOCS_PORT_BLOCKED`），不切备用端口 |
| `POST /api/forge-docs/logout` | 彻底断开 | 删除本机授权记录并关闭回环 |
| `GET /api/forge-docs/healthz` | 本机就绪探活 | `keyPresent`（布尔）、`site`、`appId`；不发远端请求，不回密钥值或长度 |

业务失败一律 HTTP 200 + `{ ok: false, error: { code, message, kind, reason, retryable } }`；协议层问题（未知路径 404、请求体超限 413）与访问准入拒绝（401/403/503）用对应 4xx/5xx 状态码。请求体上限 8 KiB。

### 5.4 界面注册点

| 槽位 | 内容 | 边界 |
|---|---|---|
| `settings.section` | 「设置 → 云文档」：授权状态、绑定档位、登录/重新授权、断开 | 只展示白名单快照；不展示 token 与密钥 |
| `tool.call.toolview` | 文档列表卡、文档详情卡、下载卡、上传/冲突卡、账号卡、错误卡 | 只用 `presentationMeta` 渲染；列表卡片每项链接可点击，文档卡提供「在浏览器打开」 |
| 宿主 `sidebarRight` + `sidebarRightTabs`、`ctx.iam.openTrusted` | 授权页落点：优先经桌面壳受信打开（复用壳内登录会话）；不可用时回退宿主内置 `browser` 页签，其次外部浏览器；失败如实返回 `blocked` 并展示链接 | 不注册预览页签，不提供预览面板或 iframe 中转；受信打开窗口仅由壳按员工包登记约束 |

## 6. 权限、凭据与数据

| 项 | 处理方式 | 生命周期 | 失败时 |
|---|---|---|---|
| APPKEY（=`client_secret`） | 仅存本机凭据库：分组模式按网络引用 `docs_dev_app_key` / `docs_office_app_key`（由员工包密钥清单经安装器写入），**本地单站点模式**默认 `docs_appKey`（可经 `credentialRefs.appKey` 覆盖）；签名与换票共用同一 getter、每次现取 | 长期；轮换后下一次请求生效，切换网络/账号后下一次请求立即按当前网络取 | 缺失时统一返回 `DOCS_KEY_MISSING`，提示确认员工包已把对应网络密钥写入凭据库 |
| access/refresh token 与 grant | 存宿主 `credentials`，作用域 `forge-docs`、记录键派生自 `session`；由 token broker 串行刷新；`saveGrant` / `disconnect` 递增进程内会话版本 `epoch()` | 授权期间；断开或收到明确失效时清除 | 刷新失败按错误码区分重新授权与暂时失败 |
| 工具层账号缓存 | 盘 ID（`cachedDriveId`）与当前用户身份（`selfCache`，60 秒）随 `broker.epoch()` 失效，切号或断开后不沿用上一个账号结果 | 进程内 | 取不到 epoch 时按 0，缓存仍按原有 TTL 行为 |
| 下载基线 | 不再存 `credentials`：改存 Profile 数据目录下的普通状态文件 `forge-docs/baselines.json`（`profileContext.home`，缺失时回退 `profileContext.dir`），按 `fileId` 保存版本、修改时间、sha256 与时间；写入用临时文件 + `fsync` + 原子 `rename`，目录/文件仅当前用户可读写；上限 200 条，超限按最近使用时间 LRU 淘汰 | 随 Profile 保留；断开连接不清基线；旧版存于凭据库的 `forge-docs/baselines` 记录不再读取（可留在原处不迁移） | `profileContext` 缺失、目录不可写或文件损坏：记录日志并退化为无基线（冲突判定落 `unknown`，不冒充安全），不阻断上传/下载 |
| 决策令牌 | 进程内 HMAC 签名的短期令牌（10 分钟，签名密钥为进程启动时随机生成的 32 字节、不落盘，重启后未使用令牌自动失效），绑定盘、目录、文件名、已有文件 ID、版本与修改时间，以及**本地文件工作区相对路径、大小与 `sha256`**，载荷带随机 `jti`；只读 `verify()` 供作用域预检，执行前 `consume()` 一次消费（已消费 `jti` 集合有界，过期清理）；上传投递时边发送边复算本地 `sha256`，一致才 `commit_upload` | 10 分钟；一次性；仅当前进程有效 | 过期 `DOCS_DECISION_EXPIRED`、重放 `DOCS_DECISION_USED`、范围不符 `DOCS_DECISION_SCOPE`、远端证据已变/目标已删或本地文件指纹变化 `DOCS_CONFLICT_STALE`，均要求重新发起预检 |
| 壳内企业登录会话（受信打开） | 不进入插件进程：桌面壳按员工包配置在进程内保留登录会话，插件只调用 `ctx.iam.openTrusted` 并得到 `{ opened, origin }`；授权码仍走插件自己的本机回环 | 壳会话生命周期（登出/切换账号/进程退出释放；服务端票据 7 天，壳不设本地过期） | 被拒时仅记固定 `IAM_TRUSTED_OPEN_*` 码并回退浏览器；插件不读取、不缓存、不落盘 Cookie 或 IAM token |
| 日志 | 只记事件名与元数据（工具名、原因码、冲突档位、版本数量、页截断标记）；不记 token、APPKEY、决策令牌、文档正文、姓名与完整工号 | 宿主日志保留 | 日志不可用不影响功能 |
| 文档数据 | 不经插件落盘缓存；下载写用户指定目录（默认 `~/Downloads`，重名另起文件名）；上传只读取当前工作区内普通文件（见 §5.2 边界），不读取符号链接、受保护文件或工作区外路径；文本类待传文件前 256 KiB 作为策略内容闸扫描快照，不写盘 | 由用户目录与云文档站点管理 | 读写失败返回参数或权限错误 |

**身份归属校验**：授权回调写入前与取 token 使用前各比对一次。开启 `identityStrict` 时要求 KSO 返回工号等于 IAM `principal.subject`（`verified`）；实例不返回工号时只能按发起授权人标签比对（`tagged`）；无 IAM 会话为 `unverified`；不一致时 `connected=false` 并拦截。工号只以脱敏形式（如 `***86`）进入界面状态，工具返回值不含姓名与工号原文。

**OAuth 回环与换票**：授权链接为 `{ksoBaseUrl}{apiPrefix}/oauth2/auth?client_id&redirect_uri&response_type=code&state&scope=...`，`state` 为 32 字节随机数且逐次校验；`scope` 以原始逗号拼接（不编码为 `%2C`，避免网关误判 `invalid scope`）；授权页超时后关闭回环。换票请求为 `POST {ksoBaseUrl}{apiPrefix}/oauth2/token`：HTTPS 站点的 `client_secret` 明文提交；非 HTTPS 站点使用 `SEC {sha256(client_id:client_secret:utc).hex};{utc}` 形式，每次现算、不缓存。非 HTTPS 仅限受控内网使用：此时授权码、token 响应与业务请求均为明文传输，`SEC` 换票依赖本机与服务端时钟同步（10 秒窗口），时钟偏差导致换票被拒时统一返回 `DOCS_OAUTH_REJECTED` 并带服务端描述，排查时先核对该描述与请求 `Kso-Date`。响应缺 `access_token` / `refresh_token` / `expires_in` 视为失败；换票响应未带 `scope` 时回退保存本次请求的 scope，避免状态被空值覆盖。

**请求签名**：每个业务请求带 `X-Kso-Date` 与 `X-Kso-Authorization`（`KSO-1`，HMAC-SHA256）。签名 URI 只取 `/v7/...` 相对路径（不含站点与 `/openapi` 前缀）；签名恒开，不设关闭降级档。

**壳内登录会话复用（受信打开）**：`POST /api/forge-docs/login` 在 `login.begin()` 起好回环监听并生成 `state` 之后，调用 `ctx.iam.openTrusted({ pluginId: '@heluo/forge-plugin-wps', url: authorizeUrl, reason: 'cloud-docs-oauth' })`。成功（`opened === true`）时端点返回 `openedVia: 'trusted'` 并记录 `docs.login.trusted_opened`（仅 `origin`），客户端不再打开内置页签或系统浏览器；壳在进程内保留的 `forge-iam-session` 中打开独立授权窗口，OAuth 授权页命中已有企业登录会话，授权码跳回登记的回调（`http://127.0.0.1:17890/callback`）后壳自动关窗，插件回环照常换票。任何失败（`IAM_TRUSTED_OPEN_UNAVAILABLE` / `IAM_NOT_SIGNED_IN` / `IAM_TRUSTED_OPEN_INVALID` / `IAM_TRUSTED_OPEN_PLUGIN_UNKNOWN` / `IAM_TRUSTED_OPEN_NOT_ALLOWED` / `IAM_TRUSTED_OPEN_TIMEOUT` / `IAM_TRUSTED_OPEN_FAILED`，或旧宿主没有 `openTrusted`）都不抛给调用方：记录 `docs.login.trusted_open_failed`（仅固定码，不含拒绝消息或 URL 查询串）并返回 `openedVia: 'browser'`，由客户端走既有浏览器回退链。员工包侧前提（不增加插件配置项）：`common.desktop.iam.sessionReuse=true`、`trustedOpenOrigins` 含 `@heluo/forge-plugin-wps=<ksoBaseUrl 的精确 origin>`、`trustedOpenCallbacks` 含 `@heluo/forge-plugin-wps=http://127.0.0.1:17890/callback`（若改 `redirectUri`/`loopbackPort` 须同步）；**双网场景（员工包同时启用 `dev` 与 `office`）必须把两个网络对应的站点 origin 都登记进去**，即发布配置写成 `@heluo/forge-plugin-wps=<dev 站点 origin>, @heluo/forge-plugin-wps=<office 站点 origin>`（两网络同一 origin 时去重只写一项，每项只到精确 origin、不带路径）；回调地址固定一个即可。三个键经发布配置写入员工包 `enterprise-config.json`，不能写本机 profile。壳内会话默认关闭、#1195 安全裁决待定；开启后也只在员工包登记且本进程内壳已登录 IAM 时生效，未命中时回退浏览器，不阻断授权。

## 7. 流程

### 7.1 首次授权

```mermaid
flowchart TD
  A[设置页点击登录] --> B[POST /api/forge-docs/login]
  B --> C[监听 127.0.0.1:loopbackPort 并生成 state]
  C --> T{ctx.iam.openTrusted 成功?}
  T -->|是：openedVia=trusted| D1[壳在保留会话中打开授权窗口，复用企业登录]
  T -->|否或不可用：openedVia=browser| D2[回退：内置 browser 页签或系统浏览器]
  D1 --> D[企业授权页]
  D2 --> D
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
  A[forge_docs_upload 发起] --> W[单次打开当前工作区文件：realpath 父目录 + O_NOFOLLOW + fstat]
  W --> B{带 resolution 与 decisionToken?}
  B -->|否：第一次只读预检| P[查同名：/v7/files/search 精确名优先，回退目录翻页≤5页]
  P --> P1{找到同名?}
  P1 -->|是| P2[结合下载基线与版本历史判定冲突档位与证据]
  P1 -->|否| P3[status=ready；目录截断时标 listingTruncated]
  P2 --> R[签发一次性 decisionToken：远端 + 本地路径/大小/sha256 + jti]
  P3 --> R
  R --> RET[返回 ready/conflict、证据、选项与令牌；不调用 request_upload]
  B -->|是：第二次写入| G[经 tools/pre-execute 的 docs.file.upload 策略门：身份/受保护路径/内容闸/确认]
  G -->|拒绝或取消| GD[不执行；令牌保持未消费]
  G -->|放行| C[只读校验令牌：签名/有效期/未消费/作用域]
  C --> C2[消费 jti：一次性]
  C2 --> D[复查远端目标与本地指纹]
  D -->|overwrite 目标已删/变了，或本地指纹变了| E[DOCS_CONFLICT_STALE，要求重新预检]
  D -->|create| U1[request_upload + 投递句柄字节并复算 sha256，on_name_conflict=fail]
  D -->|copy| U2[同投递，on_name_conflict=rename]
  D -->|overwrite| U3[同投递，带 file_id + on_name_conflict=overwrite]
  U1 --> H{投递期间 sha256 与令牌一致?}
  U2 --> H
  U3 --> H
  H -->|否| HA[中止投递，不 commit，返回 DOCS_CONFLICT_STALE]
  H -->|是| F{服务端写入结果}
  F -->|400008007 同名冲突| RV[定向反查同名元信息：返回 status=conflict 与新令牌]
  F -->|成功| CMT[commit_upload]
  CMT --> M[补查详情取得分享链接并返回文件名与链接]
```

上传协议为 `POST /v7/drives/{drive}/files/{parent}/request_upload` → 向服务端签发的上传地址投递文件字节 → `POST .../commit_upload`；覆盖时在请求中带 `file_id` 并设置 `on_name_conflict: 'overwrite'`；新文件上传带 `on_name_conflict: 'fail'`；副本上传带 `on_name_conflict: 'rename'`。冲突档位按证据从安全到危险分为：`same_as_baseline`（与本地下载基线一致）、`self`（最新版是本人修改）、`others_after_download`（下载后他人修改）、`others`（同名文件非本人创建或最新版由他人修改）、`unknown`（缺少版本权限或基线，证据不足）。`others_after_download`、`others`、`unknown` 为危险档：即使调用方写 `overwrite` 也必须停下让用户确认。`ask`/`copy` 的改名建议由目标目录现有文件名推导（如 `name (1).ext`）。同名预检优先 `/v7/files/search` 精确名查询，只有该接口不可用或无权限时才回退目录翻页；翻页截断且未找到同名不再报 `DOCS_LISTING_TRUNCATED` 阻断，而以 `listingTruncated: true` 标记并依靠服务端 `fail` 兜底。服务端返回 `400008007` 时，插件定向反查同名文件元信息，返回 `status: "conflict"` 与新的 `decisionToken`（不自动覆盖、不自动改名、不自动重试）；反查不可用才返回 `DOCS_UPLOAD_CONFLICT` 并提示重新预检。

并发与取消：同一进程内刷新与上传由串行队列或单次请求约束；控制面请求用 `httpTimeoutMs`，文件数据面用 `transferTimeoutMs`，超时即取消流、不自动重试写操作；冲突令牌绑定单次决策并一次性消费，重复提交返回 `DOCS_DECISION_USED`。退出或卸载时关闭回环、清签名缓存并停止进行中的授权；token 保留在凭据库、基线保留在 Profile 状态文件。

**与 `forge-policy` 的分工（动作分类登记后生效）**：`forge-policy` 在 `tools/pre-execute` 统一裁决写动作 `docs.file.upload`（写/外发类，目标为文档；动作分类目录登记时映射 `filePath`/`fileName` 等既有工具参数字段），并按既有顺序执行身份校验 → 受保护路径 → 内容闸 → 确认（若策略配置）→ 审计与一次性收据，之后才进入插件 `execute`。**任何实际调用 `request_upload` 的路径都只发生在第二次带 `resolution` + `decisionToken` 的调用**（新文件 `create`、副本 `copy`、覆盖 `overwrite` 以及服务端冲突后的再次决策），第一次预检只读、不触发写动作裁决与审计，因此无冲突直传、`copy`、`overwrite` 与并发冲突路径全部受策略门覆盖，不存在绕过路径。

**内容闸读取待传文件**：登记 `docs.file.upload` 时，插件/策略适配需为 `forge_docs_upload` 提供 `exec.content` 正文快照来源——按 §5.2 同一工作区边界与 `O_NOFOLLOW` 句柄读取待传文件**前 256 KiB** 文本（与工具参数共享单次调用 256 KiB 扫描预算；能判定为二进制的文件按既有 `binary-skipped` 语义跳过、仍记审计；截断标 `truncated`；读不到记 `content:unreadable` 并按策略既有 D48 语义审计后放行，不把异常当命中）。内容闸复用 9 条内置规则：HARD 命中零执行拒绝，可确认命中并入确认流程；正文摘要参与策略的确认复用与执行前复验（`contentDigest`），等待确认期间正文被改写按 `content-changed` 拒绝。二进制不扫描不代表放行其外发：文件本身仍先经插件的工作区边界、九类受保护文件名与 `$DSH_HOME` 规则，且上传工具只读普通文件；策略层负责身份、受保护路径、内容规则、审计与外发开关，不重复判定同名冲突，插件也不另弹通用审批卡。

**确认顺序（避免两次确认）**：冲突证据与选项由第一次预检调用给出、由用户/模型侧选定 `resolution`；第二次调用进入策略门时，若策略配置了 `userQuestions` 确认，该卡片是本次写入唯一的策略确认，先于插件消费令牌——策略拒绝、用户取消或超时均不执行上传且令牌保持未消费（可重试），策略通过后插件才做令牌消费与投递。插件不对同一决策重复询问；策略默认不对同名冲突再弹一次选择。重试语义以本节为准。

## 8. 失败模式

| 场景 | 行为 | 用户可见结果 | 是否可重试 |
|---|---|---|---|
| 配置缺 `ksoBaseUrl` / `appId`（含分组键） | 工具仍注册，调用返回 `DOCS_CONFIG_INCOMPLETE` 并列出缺失键名（如 `dev.appId`） | 明确提示需补哪些配置 | 补配置后重试 |
| 有 `dev`/`office` 分组但底座未公布有效网络区域 | 返回 `DOCS_NETWORK_ZONE_UNKNOWN` | 提示无法确定当前网络区域 | 底座就绪后重试 |
| 配置含 `appKey` / `testAppKey` / `csBaseUrl` 等已移除键 | 返回 `DOCS_CONFIG_INVALID` 并指明移除原因 | 提示删除旧键，密钥由员工包交付 | 修正后重试 |
| 凭据服务未就绪 | 返回 `DOCS_CREDENTIALS_UNAVAILABLE` | 提示宿主凭据服务不可用 | 服务到达后重试 |
| 缺 APPKEY | 换票或签名前返回 `DOCS_KEY_MISSING` | 提示确认员工包密钥清单已写入凭据库（分组模式引用 `docs_dev_app_key` / `docs_office_app_key`） | 员工包重新安装/密钥写入后重试 |
| 设置接口拒绝非本机所有者或缺准入服务 | 401 `DOCS_AUTH_REQUIRED` / 403 `DOCS_FORBIDDEN` / 503 `DOCS_HOST_UNAVAILABLE` | 拒绝访问，不返回配置与账号信息 | 本机设置页/宿主服务就绪后重试 |
| 未授权或 token 过期且刷新失败 | 按授权类错误返回，状态标记未连接 | 提示在设置页重新登录 | 重新授权 |
| 回环端口被占用 | 发起登录失败并提示占用端口 | 提示关闭占用程序 | 释放端口后重试 |
| 受信打开不可用或被拒（未开启开关 / 未登记 / 未登录 IAM / 旧宿主 / 壳拒绝） | `/login` 仍返回 `ok:true`，`openedVia:"browser"`；日志只记固定 `IAM_TRUSTED_OPEN_*` 码 | 自动回退内置 `browser` 页签或系统浏览器，不阻断授权 | 无需重试，按员工包登记或改用浏览器即可 |
| 受信打开成功 | `/login` 返回 `openedVia:"trusted"`；壳在保留会话中打开授权窗口，命中回调自动关窗 | 授权页复用企业登录，不再要求输入账号密码 | 无需重试 |
| 授权回调 state 不符或超时 | 拒绝回调并关闭回环 | 提示重新发起授权 | 重新发起 |
| 身份不一致（工号与 IAM 主体不等） | 不写入或清除授权，`connected=false` | 提示当前凭据属于其他账号 | 切换正确账号后重新授权 |
| 上传文件不在当前工作区 / 是符号链接 / 受保护文件 / 无工作区上下文 | 分别返回 `DOCS_OUTSIDE_WORKSPACE` / `DOCS_BAD_PATH` / `DOCS_PROTECTED_FILE` / `DOCS_WORKSPACE_UNAVAILABLE` | 明确拒绝原因 | 改用当前工作区内真实普通文件 |
| 后台 scope 缺 `kso.file.readwrite` 或权限被撤 | 上传返回 `DOCS_UPLOAD_FORBIDDEN`，说明需勾选审批并在本机重新授权，附当前 scope | 明确缺哪类权限及当前 scope | 后台勾选审批并重新授权 |
| 站点不可达或超时 | 控制面返回 `DOCS_NETWORK`（reason `NETWORK_UNREACHABLE`）/ `DOCS_TIMEOUT`；文件数据面超过 `transferTimeoutMs` 取消流并返回 `DOCS_TIMEOUT`，不重试 | 提示检查站点地址与网络 | 可重试 |
| 下载超过大小上限 | 流式读取超过上限立即取消，未保存 | 提示超过单次上限 | 不可重试 |
| 第一次上传预检 | 只读：不做任何远端写入，返回 `status:"ready"` 或 `"conflict"`、证据、选项与一次性令牌 | 有同名时展示证据由用户选覆盖/保留两者；`ready` 时可直接确认新建 | 带 `resolution` + 令牌二次调用 |
| 目标目录列表被截断且未找到同名 | 预检返回 `status:"ready"` 并带 `listingTruncated:true`，记录 `docs.upload.listing_truncated`；第二阶段新文件以 `on_name_conflict:'fail'` 兜底，命中 `400008007` 转定向反查（见下） | 不阻断上传；若服务端发现同名则返回冲突证据供选择 | 无需因截断重试；遇冲突按新证据决策 |
| 策略门拒绝、需确认被取消或超时（`docs.file.upload` 登记后） | 不执行上传，不消费 `decisionToken`；按策略错误码返回（如 `POLICY_*`） | 明确策略拒绝/确认取消原因，可重新发起 | 调整后原令牌仍可重试 |
| 决策令牌过期 / 重放 / 范围不符 / 远端已变或已删 / **本地文件指纹变化** | 分别返回 `DOCS_DECISION_EXPIRED` / `DOCS_DECISION_USED` / `DOCS_DECISION_SCOPE` / `DOCS_CONFLICT_STALE`（本地 `sha256`/大小变化同属证据已变）；上传投递期间复算 `sha256` 不一致即中止且不调用 `commit_upload` | 提示重新发起预检或文件已变化 | 重新发起预检 |
| 服务端在写入阶段返回同名冲突（`400008007`） | 不自动覆盖/改名/重试：定向反查同名元信息，返回 `status:"conflict"` 与新的一次性令牌；反查不可用或无权限才返回 `DOCS_UPLOAD_CONFLICT` | 展示冲突证据由用户重新选择 | 按新令牌二次调用或重新预检 |
| 下载基线状态文件不可写 / 损坏 / 缺 `profileContext` | 记日志并退化为无基线（冲突判定落 `unknown`），不阻断上传/下载 | 无额外阻断；冲突时按证据不足提示 | 修复目录/恢复 Profile 后自然恢复 |
| 存储端只签发 `body_keys` 回传凭据 | 返回 `DOCS_UPLOAD_UNSUPPORTED`，不猜测解析响应体 | 说明实例仅给响应体凭据、暂不支持 | 联系管理员/实例适配 |
| 超过 `uploadMaxBytes` | 预检与执行前均拒绝 `DOCS_TOO_LARGE` | 提示文件超过单次上限 | 不可重试，需缩小文件 |
| 同名本地文件已存在（下载） | 自动选择不冲突的文件名，不覆盖 | 返回实际保存路径 | 无需重试 |

## 9. 可观测性

| 事件 | 字段 | 去向 | 保留 |
|---|---|---|---|
| `docs.runtime.ready` | `ksoBaseUrl`、`appId`、`signMode` | 宿主日志 | 按宿主日志策略 |
| `docs.config.incomplete` | `code`、`detail` | 宿主日志 | 同上 |
| `docs.login.started` / `docs.login.state_mismatch` / `docs.login.timeout` | `port`、身份来源类别 | 宿主日志 | 同上 |
| `docs.login.trusted_opened` | `origin` | 宿主日志 | 同上 |
| `docs.login.trusted_open_failed` | `code`（固定 `IAM_TRUSTED_OPEN_*` / `IAM_NOT_SIGNED_IN`，未知异常归 `IAM_TRUSTED_OPEN_FAILED`） | 宿主日志 | 同上 |
| `docs.oauth.refreshed` | `expiresIn` | 宿主日志 | 同上 |
| `docs.tool.failed` | `tool`、`reason` | 宿主日志 | 同上 |
| `docs.upload.conflict` | `level`、`versions`、`truncated` | 宿主日志 | 同上 |
| `docs.upload.listing_truncated` | `parentId`、`onConflict` | 宿主日志 | 同上 |
| `docs.upload.input_changed` | `reason`（`size` / `sha256` / `stat`，不含路径或正文） | 宿主日志 | 同上 |
| `docs.upload.policy_denied` | `code`（固定策略错误码，不含参数原文） | 宿主日志 | 同上 |
| `docs.baseline.store_unavailable` | `reason`（`no-profile` / `io` / `corrupt`） | 宿主日志 | 同上 |
| `docs.token.refresh_failed` / `docs.token.identity_mismatch` | `reason` / `binding` | 宿主日志 | 同上 |
| `docs.identity.repaired` / `docs.identity.repair_failed` | `hasName`/`hasId` 或 `reason` | 宿主日志 | 同上 |

日志不含 token、APPKEY、文档正文、待传文件内容、完整本地路径、姓名、完整工号、授权 URL 查询串或 decisionToken；`/healthz` 只回布尔值与地址。界面状态接口只回白名单字段。

## 10. 测试矩阵

| 层级 | 覆盖 | 命令 |
|---|---|---|
| 单元 | 配置校验、分组与已移除键报错、`httpTimeoutMs`/`transferTimeoutMs`/`uploadMaxBytes` 透传、签名向量与跨实现交叉验证、OAuth 表单与 SEC 形式、token broker 刷新与会话版本 `epoch`、冲突档位判定与决策令牌一次性消费及本地 `sha256` 指纹绑定、错误归一化、流式下载限长、上传文件名与大小上限、下载基线状态文件原子写/损坏回退/200 条 LRU、壳内受信打开（请求形状与包名/成功日志/拒绝与旧宿主回退/日志不含查询串）、补丁层中性与无打包脚本守卫 | `node --test test/config.test.mjs test/kso-client.test.mjs test/baselines.test.mjs test/kso-sign.test.mjs test/signer.test.mjs test/oauth.test.mjs test/token-broker.test.mjs test/upload.test.mjs test/errors.test.mjs test/guards.test.mjs test/trusted-open.test.mjs` |
| 契约/装配 | 宿主 `apply()` 返回 `undefined`、工具注册六个、配置缺失降级、`ctx.inject` 动态到达、`webServer` 路由挂载与卸载、`connection.admit` 所有者准入（owner / 401 / 403 / 503 fail closed）、`/login` 经 `ctx.iam.openTrusted` 与回退及重复调用复用同一进行中尝试（单活）、`profileContext` 缺失退化为无基线 | `node --test test/host.test.mjs test/tools.test.mjs test/integration.test.mjs test/api-prefix.test.mjs` |
| 客户端 | 卡片与设置页渲染数据、分享链接与「在浏览器打开」、授权跳转落点（受信打开不再开浏览器、回退内置页签/系统浏览器）；确认无预览页签与输入框入口 | `node --test test/client-preview.test.mjs` |
| 上传链路 | 两段式：第一次预检零 `request_upload`（`ready`/`conflict`/`listingTruncated`）、第二次带 `resolution`+令牌才写；`request_upload`/`commit_upload` 报文、`create`/`copy(rename)`/`overwrite` 参数、令牌重放 `DOCS_DECISION_USED`、目标删除/版本变化与本地指纹变化 `DOCS_CONFLICT_STALE`、投递期间复算 `sha256` 不一致不提交、服务端 `400008007` 定向反查生成新令牌/反查失败降级、工作区边界（符号链接/越界/受保护文件/单句柄 `O_NOFOLLOW`）、切号缓存失效、数据面超时与流取消、补查链接、403 权限文案、正文快照（前 256 KiB 文本/二进制跳过/工作区外为空）、策略拒绝时令牌不被消费（第二次调用才消费） | `node --test test/upload.test.mjs test/upload-wire.test.mjs test/tools.test.mjs` |
| 员工包/发布配置契约（仓库根） | `plugin.docs` 命名空间声明、6 键校验与缺键拒绝、密钥清单引用 `docs_dev_app_key` / `docs_office_app_key`、双网 `trustedOpenOrigins` 双 origin 登记形态、`enterprise-config.json` 不含密钥、schema 与骨架同步、构建不执行插件脚本 | `node --test tests/build-employee-package.test.mjs tests/env-contract.test.mjs` |
| 全量 | V0.5 实现后：`packages/forge-plugin-wps` 离线用例 234 项全通过（0 跳过）；仓库根员工包/契约回归 80 项通过 | `cd packages/forge-plugin-wps && node --test` |
| 实机 | 目标内网实例完成授权、列目录、搜索、详情、下载、上传与冲突（含 `/v7/files/search` 精确名及 `parentId` 过滤行为、`400008007` 实测）、撤权后拒绝；见 §12 未验项 | 目标环境人工/联调取证 |

## 11. 打包、升级与回退

- 包名 `@heluo/forge-plugin-wps`、目录 `packages/forge-plugin-wps`（按仓库 `packages/forge-*` 与 `@heluo/forge-*` 规范），角色为下游 consumer，`private: true`；`peerDependencies` 声明 `@heluo/forge-enterprise-bundle: workspace:*`（产物写成精确版本）与可选 `react`；`files` 只含 `src`、`client.js`、`cordis.patch.yml`、`locale`、`docs/DETAIL*.md`、`README.md`、`icon.svg`。`scripts` 仅 `test`；包内不存在打包渲染脚本。
- `cordis.patch.yml` 在源码树恒为中性（子行 `config: {}`）：只插入一个 `cordis:group` 门（`id: heluo-wps-gate`、`inject: { forgeEnterpriseBase: true, 'forgeEnterpriseBase@0.1.0': true }`）与 `id: heluo-wps`、`name: '@heluo/forge-plugin-wps'` 子行；守卫测试禁止补丁层出现 `ksoBaseUrl` / `appId` / `scopes` / `testAppKey` / `appKey` 等预置键。统一构建只复制 `package.json` 的 `files`、删除 `scripts` 并以 `npm pack --ignore-scripts` 打包，插件 `scripts`/`prepack` 永不执行，因此不再需要独立打包渲染（原 `scripts/configure.mjs` 的 `--pack`/`--stage`/`--print`/`--reset`/`--check`/`--test-app-key` 已删除）。
- 配置与密钥交付：非密钥的 `ksoBaseUrl` / `appId` 由发布配置文档 `plugin.docs.{dev,office}` 写入员工包 `enterprise-config.json`，经企业底座 `forgeEnterpriseBase.docs` 与 `network.zone` 注入；APPKEY 只随员工包加密密钥清单交付（引用 `docs_dev_app_key` / `docs_office_app_key`），安装器写凭据库，目标机零命令、`heluo-forge credential set` 已删除。正式包与测试包均不含 `testAppKey`；开发调试使用凭据服务中的合成值，配置里出现 `appKey` / `testAppKey` 直接报 `DOCS_CONFIG_INVALID`。
- 升级：替换安装包并重启 DSH；凭据库中的 token 与 Profile 状态文件 `forge-docs/baselines.json` 保留（旧版存于凭据库的 `forge-docs/baselines` 记录不再读取、不迁移），版本兼容以 `engines.dsh` 与所配对企业底座版本为准（补丁门与 peer 为精确版本，换底座版本需同步重打插件包）。若旧 Profile 仍写 `csBaseUrl` / `appKey` / `testAppKey` / `credentialRefs.csToken`，启动后调用会明确报移除原因；删除旧键后由底座 `docs` 命名空间提供站点与应用 ID、由员工包密钥清单写入凭据库。
- 回退：卸载插件并重启 DSH；本机凭据库中的 token 与 Profile 状态文件中的下载基线不会自动删除，用户可在设置页先断开授权再卸载。重新安装旧版时需确认其配置字段与本版不冲突（旧版会继续从凭据库读基线，本版写入状态文件的基线旧版不可见，回退后基线需重新累积）。

## 12. 未决事项

| 问题 | 需要谁回答 | 影响 |
|---|---|---|
| 上传写动作 `docs.file.upload` 尚未在 `forge-policy` 编译期动作分类登记，插件当前不调用策略门，补丁层也未插入 `heluo-policy` | 策略负责人 / 平台组 | 发布前硬前置；未登记前上传不具备统一策略拦截与审计口径。登记后按 §7.3 分工生效：上传工具的写调用与成品发布都须在 `request_upload` 前进入策略门；策略侧需提供动作字段映射与待传文件正文来源（`exec.content` 私有通道读取前 256 KiB 文本、二进制跳过、共享 256 KiB 预算），`userQuestions` 确认（如配置）先于插件消费令牌 |
| 真实内网实例的 `/v7` 响应包裹层（`items[]`）、字段别名、`/v7/files/search` 的精确名查询与 `parentId` 过滤支持、`400008007` 冲突响应形态、`Kso-Date` 容差与时钟偏差、登出后 token 是否即时失效未留脱敏实测记录 | 目标环境验证人 | 影响错误归因与「断开」语义；不影响离线用例结论 |
| 壳内登录会话复用（#907 / PR #1025）默认关闭，安全代价裁决（#1195）待项目负责人确认；目标桌面壳实机验收未完成（壳内登录后授权页免二次输入、回调自动关窗、取消/登出/切号、冷启动与 8 小时） | 项目负责人 / 目标桌面壳验证人 | 不影响未开启时的浏览器授权路径；插件已按 `ctx.iam.openTrusted` 接入并覆盖离线回退 |
| 后台已批准的 scope 是否为默认六项（尤其 `kso.file.readwrite`、`kso.drive.readwrite`） | 开发者后台管理员 | 缺项时授权报 `invalid scope` 或上传 403；可用 `scopes` 配置子集并重新授权 |
| 小原通道发布与上传工具的写动作管控 | 平台组 / 策略负责人 | 发布前须验证 `forgeCloudDocs.publish` 和工具实际写入均受 `docs.file.upload` 策略及内容检查约束。仅拦截工具的第二次调用不能覆盖跨插件发布 |
| 目标企业 IM 发送与会话选择不在本插件范围，依赖企业协作聊天 Epic #239 与后续公共能力 | 项目负责人 / 平台组 | 影响 #728 的完整验收，不影响本插件的上传与取链接交付 |
| 是否支持分块上传、固定版本分享链接与更多写动作 | 项目负责人 | 当前明确不做，列入后续版本评估 |

## 实现与验证记录

- 离线回归（2026-12-21，包含壳内登录会话复用接入）：`packages/forge-plugin-wps` `node --test` **216 项通过、0 跳过**；仓库根 `tests/build-employee-package.test.mjs` 与 `tests/env-contract.test.mjs` **79 项通过**。覆盖配置与员工包通道（`plugin.docs` 命名空间、6 键校验、密钥清单引用 `docs_dev_app_key`/`docs_office_app_key`、`enterprise-config.json` 不含密钥、schema 与骨架）、签名（与 `openssl` 交叉验证）、OAuth、token broker 与 `epoch` 缓存失效、上传协议与冲突决策（一次性令牌、重放、目标删除、列表截断、新文件 `fail` 与 `400008007`）、工作区文件边界、流式下载限长、界面端点 `connection.admit` 准入（owner/401/403/503）、壳内受信打开（插件包名与默认回调、请求形状、成功/拒绝/旧宿主回退、日志不泄漏授权 URL 查询串、客户端落点决策）、中性补丁层与无打包脚本守卫、客户端卡片与分享链接。
- 历史离线回归（2026-12-17/18）：源码树与仓库包均通过当时全部用例；本次修订删除 `scripts/configure.mjs` 与 `test/baked-config.test.mjs`，旧计数不再适用。
- 目标内网人工验证（2026-12-15 至 2026-12-17，测试实例）：完成企业授权、工具列表可见、列目录与上传流程；曾定位并修复「`apply()` 返回普通对象导致工具不可见」「默认 scope 缺 `kso.file.readwrite` 且换票空 scope 覆盖导致上传 403」「列表与上传缺分享链接」三类问题。上述实测未保留脱敏截图与请求日志，仓库不以此为完整验收证据；完整实机验收仍按 §12 未决项补齐。
- 设计修订 V0.5（2026-12-22，第二轮评审 9 项）：两段式上传（首次只读预检 + 第二次带令牌写入，全部实际写路径经 `docs.file.upload` 策略门）、内容闸读取待传文件前 256 KiB、单句柄 `O_NOFOLLOW` 与令牌绑定本地 `sha256`/投递期复算、下载基线迁至 Profile 状态文件、控制面/数据面超时拆分 `transferTimeoutMs`、回环单活与双网 origin 登记、`/v7/files/search` 优先检测与 `400008007` 定向反查、默认引用名 `docs_appKey` 统一、设计分支 rebase `main` 解决索引冲突。
- V0.5 实现与验证（2026-12-22，PR #1093）：9 项评审修订已在插件实现并落测试——`forge_docs_upload` 恒两段式（首调只读预检返回 `ready`/`conflict` + 令牌、零 `request_upload`，次调带 `resolution`+令牌才写）；`decisionToken` 绑定工作区相对路径/大小/`sha256` 与远端目标，投递前后各复算一次 `sha256`；单句柄 `O_NOFOLLOW` + `fstat` 校验与读取；下载基线落 Profile 状态文件 `forge-docs/baselines.json`（原子写/0600/200 条 LRU/缺 profile 与损坏降级为 `unknown`）；`transferTimeoutMs` 拆分数据面超时；回环单活（重复 `begin` 复用同一 state）；同名检测 `/v7/files/search` 优先、失败回退目录翻页、翻页截断不阻断；`400008007` 定向反查生成新令牌、反查失败降级 `DOCS_UPLOAD_CONFLICT`；导出 `contentSnapshotOf` 供 `docs.file.upload` 登记时作为 `exec.content` 来源（前 256 KiB 文本/二进制跳过/工作区外为空）。插件侧不调用策略门——`docs.file.upload` 动作登记仍是 §12 发布前置，登记后所有实际写路径集中在第二次调用、统一经 `tools/pre-execute`。离线回归 `packages/forge-plugin-wps` **234 项通过、0 跳过**，仓库根员工包/契约回归 **80 项通过**。
- 未验：真实实例响应包裹层与字段差异、`/v7/files/search` 精确查询与 `parentId` 过滤、`Kso-Date` 容差、登出后 token 失效、撤权后访问拒绝、Windows/银河麒麟目标终端安装与升级，以及桌面壳内登录会话复用的实机验收（#907 / PR #1025 / #1195）。

### 小原与 WPS 文件交付验证

| 验证层级 | 结果 |
|---|---|
| 2026-12-21 通道与上传 | Node 24.22.3，`node --test tests/forge-xiaoyuan-wps.test.mjs packages/forge-plugin-xiaoyuan/test/channel.test.mjs`。未修版缺少发布服务，且无法从 WPS 上传结果生成卡片。修复后以合成身份和模拟 HTTP 响应验证上传、取消、重投、同名冲突、断开授权及失败恢复。 |
| 2026-12-23 隔离宿主复测 | macOS ARM64 上使用 DSH 0.3.0-rc.2、企业底座与两个插件的本地归档，在隔离 Profile 观察到小原装配行和云文档发布服务。未登录调用返回 `IAM_REQUIRED`，停用 IAM 后服务撤下。 |
| 2026-12-23 离线回归 | 两插件、[跨插件文件交付](../../../tests/forge-xiaoyuan-wps.test.mjs)及草稿制品清单共 408 项通过。覆盖先预检再确认、复用已提交的链接、个人盘目录截断和写入时同名冲突。 |
| 待验 | 办公网员工包登录并绑定小原，授权云文档后从手机交办生成一份报告，核对个人盘只新增一份、手机卡片可打开、同名重试不覆盖、停止后无后续提交。企业 IAM、WPS、Pulsar 与小程序仍需实机联调。云文档上传动作的策略分类与策略门接入仍为发布前置。 |
