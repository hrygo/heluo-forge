# Nacos 公共技能库契约

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-SKILLS-001 |
| 文档名称 | Nacos 公共技能库契约 |
| 版本 | V1.5.0 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-23 |
| 门禁 | 本地合成与独立实例验证；企业环境未验 |

> 编制依据：本仓库的只读 Nacos 客户端、合成用例与本机历史实验；企业部署尚未联调。
>
> 关联文档：[技能管理器设计](../design/plugins/forge-skills-manager.md)、[需求基线](../requirements/requirements-baseline.md)。

## 1. 连接

Host 连接 Nacos 3.2 AI Skill API，使用专用只读账号，不使用管理员账号，不映射 DSH 个人身份。服务根接受 HTTP 和 HTTPS，不设置 HTTP 开关；服务根必须包含 Nacos 上下文路径并以 `/nacos` 结尾，如 `http://nacos.corp.example/nacos`，可带反向代理前缀但不得为裸主机端口、尾斜杠或其他路径。当前企业服务使用 HTTP，服务根示例为 `http://nacos.corp.example/nacos`。密码与令牌不进入 URL、客户端快照、日志或错误体。

| 配置 | 类型 | 默认 |
|---|---|---|
| `nacos.serverUrl` | string | 无；未配置时发现页显示未配置 |
| `nacos.namespaceId` | string | 开发默认 `public`；企业发布配置必须显式提供 |
| `nacos.credentialRefs` | object | 企业底座分发模式自动按网络解析为 `{ username: "skills_manager_<zone>_username", password: "skills_manager_<zone>_password" }`；禁止与直配/环境变量混用 |
| `nacos.username` | string | 开发直配覆盖 |
| `nacos.password` | string | 开发直配覆盖 |
| `nacos.usernameEnv` | string | `FORGE_NACOS_USERNAME`，Host 进程环境变量名 |
| `nacos.passwordEnv` | string | `FORGE_NACOS_PASSWORD`，Host 进程环境变量名 |
| `nacos.timeoutMs` | integer | 15000 |

### 1.1 企业发布配置输入

Skill Manager 作为桌面扩展角色 `skills-manager` 纳入统一构建（`scripts/build-employee-package.mjs`）和发布配置 `HELUO_RELEASE_CONFIG`。以下 8 个键登记在 `services/forge-desktop/enterprise-config.mjs` 的 `skillsManager` 命名空间下（文档段名 `plugin.skills-manager`），按网络分为 `dev` 与 `office`：

| 文档路径 | 写入载体 | 校验与规则 |
|---|---|---|
| `plugin.skills-manager.<zone>.serverUrl` | 统一配置文件 `config.skillsManager.<zone>.serverUrl` | HTTP/HTTPS 绝对 URL，路径须以 `/nacos` 结尾（如 `http://nacos.corp.example:8848/nacos`），不含 userinfo、query、fragment；不设置 HTTP 开关 |
| `plugin.skills-manager.<zone>.namespaceId` | 统一配置文件 `config.skillsManager.<zone>.namespaceId` | 1–128 位字母数字、点、下划线或连字符，首位为字母数字；不默认补 `public` |
| `plugin.skills-manager.<zone>.secrets.username` | 密钥清单（引用 `skills_manager_<zone>_username`） | 非空且非全空白的专用只读账号用户名；安装时写入系统凭据库 |
| `plugin.skills-manager.<zone>.secrets.password` | 密钥清单（引用 `skills_manager_<zone>_password`） | 非空且非全空白的专用只读账号密码；安装时写入系统凭据库 |

规则：
- 未在 `deploy/build.json` 的 `build.desktopExtensions` 列出 `forge-plugin-skills-manager` 时，文档中的 `plugin.skills-manager.*` 键不交付、也不报错。
- 列出 `forge-plugin-skills-manager` 时，允许 `plugin.skills-manager` 适用网络内的键全部留空或省略（本地技能管理仍可用，发现页显示未配置）；若适用网络内填写了任一键，则适用网络（未限区时 `dev` 与 `office`，通过 `deploy/build.json` 的 `build.extensionZones.forge-plugin-skills-manager` 限区时仅所限网络）的 4 项键以及 `common.networkZones.dev` / `common.networkZones.office` 均须齐全且通过校验，非适用网络的键不交付。使用明文 `http://` 服务地址时，构建会向 `stderr` 输出仅含键名的脱敏告警。
- 非密钥字段写入员工包 `enterprise-config.json` 的 `config.skillsManager`（运行时由底座公布为 `forgeEnterpriseBase.skillsManager`）；只读账号密码经 `secrets/` 清单以加密文件交付，构建自检确保任何明文凭据不进入配置文件或插件 tarball。

### 1.2 运行时选择与开发覆盖

- **企业运行模式**：插件从底座对象 `forgeEnterpriseBase.skillsManager` 与 `forgeEnterpriseBase.network.zone` 读取配置。仅当 `network.zone` 为 `'dev'` 或 `'office'` 且对应网络段存在时，才启用该网络的 Nacos 服务根与命名空间，并在需要登录时通过 `ctx.get('credentials').resolve(...)` 按引用 `skills_manager_<zone>_username`、`skills_manager_<zone>_password` 读取专用只读凭据；当 `network.zone === null`（区域未判定）时，Nacos 视为未配置（发现页显示未配置，本地管理仍可用，不猜测默认区）。内存令牌按服务根、命名空间、网络区域与凭据来源隔离缓存，避免双网同账号密码串用或每次请求重复读取系统钥匙串；令牌过期、切网或上游返回 401/403 重置会话后重新读取凭据并登录。
- **开发覆盖模式**：在非员工包或开发隔离 profile 中，可在 profile 的 `cordis.patch.yml` 配置 `heluo-skills-manager.config.nacos` 并重启 Host，通过直配字段或 `usernameEnv`/`passwordEnv` 提供凭据。若显式提供 `username` 或 `password` 任一字段，必须同时提供完整账号密码，不回落环境变量。已退役的 `credentialsRef: "bundled"` 与 `private/nacos-credentials.json` 不再支持，传入会返回固定 `error.nacos.config`（503）。本地管理在未配置 Nacos 时仍可使用。

### 1.3 凭据与交付边界

插件根清单 `dsh.bundle.patch`（`cordis.patch.yml`）在公版与员工包中均保持配置中性（`config: {}`），并通过 `heluo-skills-manager-gate` 注入 `forgeEnterpriseBase`。Nacos 只读账号密码经员工包密钥清单（AES-256-GCM 信封）与凭据库存储，不写入补丁行、配置诊断快照、`enterprise-config.json` 或 URL/错误体，不把员工 IAM 令牌发给 Nacos；每次凭据缺失、不可读或未就绪时返回固定 `error.nacos.config`（503）并清除内存缓存令牌。真实服务端只读权限及企业双网联调仍须实测。

## 2. 只读服务端交互

| 方法与路径 | 字段与结果 |
|---|---|
| `POST /v3/auth/user/login` | 表单 username/password；响应 accessToken、tokenTtl；Host 缓存令牌 |
| `GET /v3/admin/ai/skills/list` | namespaceId、skillName、search、pageNo、pageSize；浏览列表固定 orderBy=download_count；响应 code=0、data.pageItems、totalCount |
| `GET /v3/admin/ai/skills` | namespaceId、skillName；读取技能元数据及 versions[].version/status |
| `GET /v3/admin/ai/skills/version` | namespaceId、skillName、显式 version；返回该版本的 skillMd 与 resource（文件名、目录、内容及 base64 编码标记），不发布下载事件 |
| `GET /v3/client/ai/skills` | namespaceId、name、显式 version；仅返回 online 版本的完整 ZIP；发布下载事件，下载次数加一 |

读取携带 `Authorization: Bearer`；不接受页面指定任意 API 路径或凭据，不自动跳转。条目须启用、带有效 latest 标签，且 versions 中该精确版本的 status 为 `online`；其他版本在线不构成放行依据，缺少版本或状态时不提供安装。列表未携带 versions 时，仅对本页候选补查技能元数据，最多 6 个请求并发，结果顺序与条目顺序一致，不下载资源、不扫描其他页；任一请求失败即停止补查其余条目，整次列表以该请求的错误码失败。

列表补查使用肯定式在线缓存：缓存键为服务根、命名空间与技能名，记录 60 秒内已核对为 `online` 的版本，最多 200 条，按最近使用淘汰。条目的启用状态与 latest 标签始终取自本次列表响应；只有「该版本已 online」这一结论可以复用。未命中、已过期、版本不在已肯定的在线版本内，以及任何否定结论，都重新向上游核对；手动刷新或详情/安装复核观察到版本下线时淘汰旧条目。`nacos/list` 带 `refresh=1` 时跳过缓存。缓存只属于当前客户端实例，凭据变化或认证失败时随令牌一起丢弃，且旧会话在途请求不得回写新会话缓存；详情与安装不复用它。

详情和安装都先用 accurate 查询复验名称、命名空间、启用状态、latest 及精确版本在线状态。详情读取版本详情接口，把说明文档与资源表还原成与下载包逐字节相同的文件集，据此生成 `body`、`files` 与 `digest`，不调用 Client API，不增加下载次数。资源表中的 base64 资源按 Nacos 导出所用的同一规则校验和解码：接受省略的填充，长度、填充或字符不合法时返回 `error.nacos.package`。安装通过 Client API 显式指定版本下载完整 ZIP，生成与详情相同口径的 `digest`，因此用户在详情里确认的内容与随后安装的内容可以逐项比对；下载时下线仍由服务端拒绝，不调用可读取下线资源的 Admin 下载接口。服务端 PUBLIC 可见性和读取权限必须由部署方实际配置，不由客户端改变 scope。

列表向浏览器提供条目的 `namespaceId` 与可选 `downloadCount`。列表、详情和安装复验中的命名空间均须与本次查询一致，服务端省略时使用查询命名空间；不向页面开放命名空间切换。下载次数仅接受非负安全整数，缺失、null 或异常值不展示，不补零。它是 Nacos 的资源下载统计，不表示安装人数或使用次数；读取详情不再调用下载接口，只有安装和下文所述的回退路径会计数。

列表每页请求 20 条，Nacos 按下载次数降序后分页，插件保留服务端顺序，不在浏览器重排当前页。搜索与刷新使用相同排序。`totalCount` 包含客户端过滤的未发布或禁用项，只用于翻页，不作为可下载技能总数。Nacos 3.2.3 本机独立实例已验证 orderBy=download_count 的跨页降序；相同次数的次序由服务端决定，动态计数下分页不提供快照保证，企业部署仍须核验。

## 3. 本地边界与错误

浏览器只请求 `/api/forge-skills-manager` 下的 state、nacos/list、nacos/detail、nacos/diff、nacos/install、nacos/upgrade、nacos/install-status 及本地管理端点。`nacos/list` 接受查询参数 `q`、`page` 与可选的 `refresh=1`；`refresh` 取其他值、任一参数重复出现或带未知参数时返回 `error.nacos.query`（400）。安装与升级选择包含 skillName/version 和可选已登记 workspace（当登记的工作区是项目子目录时，`nacos/diff`、`nacos/upgrade` 与 `nacos/install-status` 回执查询也接受该已登记工作区解析出的规范项目根路径 `projectRoot`）。目标仅 DSH 全局或已登记项目，不写其他 Agent 目录；`nacos/install` 不覆盖已有同名副本，同源版本更新经 `nacos/diff` 预览与 `nacos/upgrade` 备份替换执行（失败自动回滚）。

`nacos/list` 的每个条目及 `nacos/detail` 的结果包含 `installations` 数组，由 Host 安装管理器从持久记录与本地文件投影，不采用浏览器下载历史。持久记录同时保存精确版本身份 `id`（`nacos:<sha256([base, namespace, name, version])>`）与可选跨版本系列标识 `seriesId`（`nacos-series:<sha256([base, namespace, name])>`）、`installedVersion` 及 `namespaceId`；缺省上述可选字段的旧版记录保持可读，不报错。同时，`/state` 与 `/workspace-skills` 会为已追踪版本号的企业技能副本附带 `installedVersion` 并在「全局技能」「项目技能」列表与详情中展示。不同服务根或命名空间、其他 Agent 的同名技能不视为同源安装。位置用可选 `workspace` 表示已登记项目的规范根路径，省略表示 DSH 全局。每个位置的 `state` 为 `downloaded`（精确同版本且完整资源摘要一致）、`modified`（已确认但本地资源已修改；若同 `seriesId` 远端存在新版本则同时附带 `updateAvailable`）、`update`（同 `seriesId` 且 `installedVersion !== item.version`、本地未修改，附带 `updateAvailable: { from?, to, localModified }`）、`legacy`（缺少 `seriesId` 的旧版 `nacos:*` 同名记录在远端版本与原精确 `id` 不一致时，同时带 `versionUnknown: true`、不返回 `updateAvailable`，因无法核验原始服务根与命名空间而拒绝盲升级）、`pending`（安装或升级意图尚未确认）或 `unavailable`（无法安全核验目标或资源）。无法读取持久记录时请求失败，不将未知状态报告为空数组。版本号按不透明字符串比较：同 `seriesId` 下与远端版本不同即视为可更新，不做升降级判断；服务端把 `latest` 指回较低版本时同样给出该入口，以详情中的 `v{from} → v{to}` 为准。

无位置的旧记录不猜测归属；回收站中的记录和已确认但技能目录已移除的副本不展示已下载。回收恢复后重新核验，普通启停不改变下载状态。列表与详情都不下载 ZIP；详情由版本详情接口还原文件清单与摘要，路径、条目数、单文件与累计体积预算（均按 UTF-8 字节口径）与下载校验一致，超出或路径不安全时返回 `error.nacos.package`。不计数详情在下列情况不可用，详情回退为下载并校验 ZIP，此时与安装一样计入下载次数；回退的下载单独计时，失败按自身原因归类：实例未提供版本详情接口（HTTP 404；Nacos 对不存在的资源同样返回 HTTP 404，所以该结论按服务根只保留 60 秒，到期或更换服务地址后重新探测）；只读账号无权访问（HTTP 403 或响应体 `code` 为 403），此时不重置会话，令牌是否失效由随后的下载接口判定；响应超过 16 MiB；未在预览时限内完成，预览时限为配置超时的三分之一。接口要求认证（HTTP 401 或响应体 `code` 为 401）时返回 `error.nacos.auth` 并重置会话，不回退；其余错误码、身份不符或格式不兼容时返回 `error.nacos.response`，也不回退。预览只在自身时限到期时回退，调用方取消或总超时仍分别返回 `error.nacos.cancelled` 与 `error.nacos.timeout`。投影查询与安装、回收事务共用安装管理器串行队列及既有本地恢复流程；它是当前文件与来源记录的展示，不代替严格只读的操作回执，也不证明发布者或人工替换目录的身份。

进入发现页、刷新、重新打开详情以及下载/升级确认后重新读取投影。卡片展示下载状态、可更新版本范围（`v{from} → v{to}`，旧版缺 `seriesId` 记录展示 `版本未知`）及全局/项目范围；详情按所选目标提示。当前版本已下载的目标提供前往本地技能的入口并禁止重复下载；命中 `updateAvailable` 的同源目标提供「查看变更并升级」入口；命中 `legacy`（`versionUnknown: true`）的目标展示旧版降级提示并提供前往本地技能的入口（须移入回收站后重新安装以启用更新追踪，不开放盲升级）；`pending`/`unavailable` 目标同样不开放下载或升级，不显示成功。其他可用目标保持独立；市场版本变化后仍不把旧版本标为当前版本已下载，非同源同名冲突仍由 Host 拒绝。

`POST /api/forge-skills-manager/nacos/diff` 接受 `{ skillName, version, root?, workspace? }`，在写锁外复用不计数版本详情接口（回退口径同 `nacos/detail`）获取远端完整文件集，与本地已安装副本比对并计算零依赖统一行级 `SKILL.md` Diff（含 `addedLines`/`removedLines`/`contextLines`、Unified Hunks 及单侧 256 KiB / 4000 行 / 编辑距离 1000 / 输出 600 行限流与降级标记）、全包资源文件变更列表（`added`/`modified`/`removed`）、`localModified`、`currentlyEnabled` 以及绑定前后端摘要的 `token`。超出对比上限、编辑距离超限或内容非 UTF-8 时不统计增删行数：`addedLines` 与 `removedLines` 为 0 并带 `fallbackReason`，界面与对话确认卡不展示近似行数。

`POST /api/forge-skills-manager/nacos/upgrade` 接受 `{ skillName, version, root?, workspace?, token, confirmOverwriteModified?, keepEnabled?, operationId? }`，复用 `operations.run` 与 `/nacos/install-status` 幂等回执框架：先在写锁外执行只读预检（与投影查询一样先走本地恢复，上一次升级残留的意图在此收敛，不挡住重试；无同源 `seriesId` 记录、旧版无追踪记录、同版本或 `localModified && !confirmOverwriteModified` 时返回 404/409 拒绝且不调用下载接口，避免污染下载次数），再经 Client API 拉取并校验目标版本 ZIP，入队后二次校验 `token` 与工作区登记状态，持久化 `pendingUpgrade` 意图后在替换目录前按所选启用策略处理（升级前已禁用则始终保持禁用；升级前已启用时界面默认勾选 `keepEnabled: true` 保持启用，取消勾选或传 `keepEnabled: false` 时升级后转为停用），通过临时备份与跨盘目录移动替换为新版本、更新 `CatalogInstallRecord` 并清理临时备份；任一步失败自动回滚旧目录、旧记录字段与启用态；磁盘已回到原版本而升级意图的清理未能落盘时按明确拒绝（`error.repo.state`）返回，残留意图在下一次读取时清掉。若磁盘已替换但状态确认中断则由 `recoverPending` 按磁盘摘要收敛恢复（并一致写入 `disabledOnInstall: true`）；若在替换文件前中断则清理待升级意图并在 `/state` 告警中提示用户核对启用开关；若在两次目录移动之间中断（目标位空缺、原版本仍在临时备份）则先按内容摘要把原版本放回原位再同样处理，目标位留有未知内容时保持待确认，不覆盖任何文件。

`POST /api/forge-skills-manager/nacos/install` 接受可选 `operationId`（36 位十六进制及连字符组成的请求标识，客户端生成 UUID）与可选布尔值 `enableAfterInstall`（非布尔值返回 400 `error.nacos.query`；界面默认勾选传 `true` 安装后自动启用，取消勾选或旧客户端省略时保持停用态安装）。同一标识及目标复用原请求结果，不重新下载或提交；同一标识不得用于不同目标。同目标的待确认请求阻止新安装。旧客户端省略标识时由 Host 生成，仅保留原安装行为。

`GET /api/forge-skills-manager/nacos/install-status?operationId=...` 使用同一已认证连接，只读取 Host 回执。成功响应仍为 `{ok:true,data:...}`，data 的 state 为 `pending`、`succeeded` 或 `rejected`；成功包含 result.name/root，确认拒绝包含 code/error。未见请求、Host 重启或已回收回执均返回 pending，不能推断失败或允许重发。Host 仅在提交完成后确认成功；安装记录未确认及未知异常保持 pending。升级请求的核对另可给出明确拒绝：升级意图已清理、同位置仍是另一版本且磁盘与原记录或升级前本地快照摘要一致，说明升级没有发生，回执转为 `rejected`（`error.repo.state`），同一目标不再被该请求阻止。运行时最多保留 256 个回执，空间不足先回收已结束请求，待确认请求不自动丢弃；持久安装意图与本地恢复仍由安装管理器拥有。

安装请求的传输失败、非 JSON 响应及取消均使客户端保持待确认，关闭详情与组件重挂载不清除此标记；核对结果只调用只读状态接口，无效回执保持待确认。安装直接成功时按本次响应 `enabled` 说明已启用或当前禁用；核对成功后刷新本地视图，以当前宿主持久状态展示启用情况；确认拒绝后才恢复下载按钮。完整页面重载不持久化客户端标记，Host 运行时仍拒绝同目标待确认的新写入；Host 重启后的历史回执不提供跨进程幂等保证。

已认证插件返回的明确拒绝错误体携带 `outcome: "rejected"`，客户端可直接恢复操作，无须等待尚未创建的回执。安装状态未确认错误携带 `outcome: "pending"`；未知 Host 错误及缺少此声明的传输结果不能推断为拒绝。

目标占用或回执容量不足发生在新请求执行前，返回 `error.proto.busy`（409）及 `outcome: "rejected"`；原 UUID 的结果不受影响。响应头到达后的已识别连接中断返回脱敏 `error.nacos.unavailable`，尚未写入本地资源时原回执为 rejected，网络恢复后允许新 UUID。取消和超时保留各自错误码；未知异常不能按网络拒绝处理。首次安装 POST 的成功结果与后续查询均校验 `name`、`root` 和原请求名称，无效结果保留原 UUID 并只读核对。

管理状态暂存失败且最终替换未开始时返回 `error.state.write` 与 rejected；替换结果不确定时保持 pending。只读核验与预期提交状态一致时确认成功，与提交前状态一致时明确拒绝，其他状态或不可读时继续待确认。回收恢复覆盖目录、同名 `.md` 或二者并存的完整资源形态；正常恢复流程按事务 ID 和摘要处理暂存，回执查询不移动、写入或删除资源。永久删除完成且来源记录结清后可通过原回执确认成功。

首次安装意图写入失败且资源尚未复制时，Host 重新只读核验持久记录；确认该来源和目标没有已落盘意图则返回 `error.repo.state` 和 `outcome: "rejected"`，释放请求，磁盘恢复后可用新操作标识重试。核验读取失败或已存在相关意图时仍返回 `error.repo.installState` 和 `outcome: "pending"`，保留记录且不放开重复提交；临时文件清理失败不代表意图未提交。

普通本地变更 POST 可携带 `x-dsh-skills-operation` UUID 请求头；标识绑定请求路径及请求体，同一标识不得用于不同操作。`GET /api/forge-skills-manager/operation-status?operationId=...` 返回 pending、succeeded（含原操作 result）或 rejected（含 code/error），使用与安装回执相同的认证边界。未知、已回收或 Host 重启后的操作标识保持 pending，不自动重发；该回执不提供跨进程幂等保证。明确拒绝才能解除提交锁，确认成功后读取当前宿主状态；刷新失败保留确认事实并提示视图未更新。未携带标识的既有调用保持兼容。

`trash-restore` 对带来源记录的技能保存恢复前的来源身份、位置及完整资源摘要，包含本地编辑。正常管理视图读取可执行既有本地恢复；随后操作回执只读核验原记录已确认、回收目录已移除、来源和目标有效且资源与恢复前摘要一致，满足后返回 succeeded 并解除提交锁。仅有完成标记或同名文件不足以确认，核验失败保持 pending；回执查询不执行恢复、不写盘、不重复移动资源。

企业库压缩包上限 10 MiB、最多 1000 条 ZIP 条目（含目录）、单文件 32 MiB、解压合计 64 MiB；路径长度最多 512 个 JavaScript 字符串代码单元、最多 64 层。拒绝路径穿越、控制字符、Windows 保留字符及设备名、末尾点或空格；路径按 Unicode NFC 规范化并忽略大小写判重，同一父目录的不同大小写或规范化拼写也拒绝，写入保留原始名称。不匹配的技能名称同样拒绝；保留子目录和二进制内容，不还原 POSIX 执行位、所有者或链接元数据，脚本须通过已安装解释器调用。以上是企业 ZIP 下载限制；浏览器本地上传的压缩包上限为 32 MiB，承载 Base64 资源的上传 HTTP 请求体上限另为 88 MiB，三者不可混用。`SKILL.md` 必须有效且名称、说明与所选技能一致；摘要只用于完整性及恢复判断，不证明发布者签名。

本地上传和企业下载共用严格 ZIP 读取器，在返回文件或写入资源前完成容器解析、每项实际解压长度与目录声明长度一致性及 CRC32 校验。条目数、单项和累计输出预算在读取时执行，过滤掉的目录或条目也计入预算；不按伪造的声明长度提前分配完整输出缓冲。文件名按 UTF-8 解码后执行既有路径规则。任意损坏条目使整个包拒绝；企业读取返回 `error.nacos.package`，本地上传返回 `error.upload.zipInvalid`，大小和数量超限保留既有上传错误码。CRC32 检查数据一致性，不提供发布者认证。

固定业务码以 `error.nacos.` 开头：unconfigured/config/auth/notFound/response/size/package/query/cancelled/timeout/unavailable/localModified/stalePreview。未知编程异常保持可辨识的 500，不伪装成网络不可达。列表未配置可返回 configured=false；其他失败不报告成功、不同步旧数据覆盖 Host。每次列表请求向 Host 诊断日志写入一条 `nacos.list.metrics`，只含页码、是否手动刷新、条目数、命中缓存的条目数、上游元数据请求次数与耗时，不含服务地址、令牌、账号或搜索词。

已结束但结果待确认的运行时请求，可通过现有安装记录查询回执；只有记录已确认、目标有效且完整文件摘要一致时才能转为 succeeded。该查询不执行恢复、不修改磁盘、不重新下载。安装意图未确认或文件不匹配时继续 pending；正常本地恢复在管理视图读取前执行。核对成功只确认安装事实，不把历史默认禁用状态当作用户当前启用状态。

## 4. 兼容与验证边界

接口基于本仓库实现与本机 Nacos 3.2.3 历史实验；离线用例、本机真实宿主、企业实际部署分别验收。Nacos 升级须重新检查 API、PUBLIC 可见性与服务端拒写，不以客户端版本范围代替实测。
