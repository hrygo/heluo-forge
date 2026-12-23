# @heluo/forge-plugin-wps

状态：可用（0.5.0；离线用例 234 项通过；签名算法与 `openssl` 交叉验证；真实云文档实例的接口返回、`items[]` 包裹层、`Kso-Date` 容差、登出后 token 是否失效，以及桌面壳内登录会话复用实机验收**未验**，见 [未验](#未验not-run)）

| 项 | 内容 |
|---|---|
| 形态 | 独立单安装单元（下游扩展）：`cordis.patch.yml`（`cordis:group` 版本化企业底座装配门 + 插件行）+ Node ESM 源码 + `client.js`（Host + Client 双半），往宿主注入 6 个工具：只读的 `whoami` / `list` / `search` / `meta` / `download`，加上传的 `upload` |
| 职责 | 对接私有化 WPS 365（KSO）云文档：列目录、搜文档、取详情、下载正文、上传文件（同名冲突由用户拍板）；企业 IAM 单点登录（桌面壳开启壳内登录会话复用时授权页可免二次输入）；token 存本机 `ctx.credentials` |
| 不负责 | 不做内容级编辑（上传是整份文件，不改文档里的字）、不创建或变更分享权限（只读取平台已有分享链接）、不做分块上传（v2）、不做企业 IM 发送、不代理云文档请求；**密钥不进配置与插件包**——APPKEY 由员工包密钥清单交付（引用名 `docs_dev_app_key` / `docs_office_app_key`），安装器写入本机凭据库，插件每次用到时现取，不落 profile、不进日志 |
| 衔接点 | `tools`（工具注册）、`credentials`（token 与 APPKEY）、`slots` + `locale`（界面）、`iam`（上传必需，提供员工身份和可选的壳内登录复用）、`forgeCloudDocs`（向小原提供文件交付服务）；唯一业务出口 `src/kso-client.mjs`，签名出口 `src/signer.mjs`（本地 HMAC），换票出口 `src/oauth.mjs` |
| 依赖的服务 | **无第三方服务**。只要 KSO 站点可达 + 本机凭据库可用：换票直连 `POST {ksoBaseUrl}{apiPrefix}/oauth2/token`，签名在本进程算。0.4 起已移除 CS 中转，不再需要 `csBaseUrl` |
| 详细设计 | `CORP-DSH-DESIGN-037`（随设计 PR 合入 `docs/design/plugins/forge-docs.md`；入口见[逐模块设计索引](../../docs/design/README.md)） |

本版起多了一个写动作（上传），但**仍然没有「静默覆盖」这条路**：`forge_docs_upload` 工具恒为两段式——第一次调用只读预检（`ready` / `conflict` + 证据 + 一次性令牌），一个字节都不写远端；只有第二次带 `resolution` 与令牌的调用才真正上传，令牌绑定本地文件指纹（工作区相对路径 / 大小 / sha256）与远端目标状态，任一变化即拒绝并要求重新预检。写动作的动作分类 `docs.file.upload` 尚未在 `forge-policy` 登记，是发布前的硬前置；发布前须确保工具的第二次调用和小原成品发布都经策略门与内容闸（见设计 §12）。

**签名常开**——不做「后台关掉签名就少一跳」的降级档，因为那会让 `access_token` 成为唯一凭证。

## 安装

前置：Node >= 18（运行时用 `AbortSignal.timeout`），DSH `>= 0.3.0-rc.2`（跟随仓库根 `.dsh-version` 基线）。

```sh
# profile 名以实际运行为准：桌面客户端是 heluo-desktop，Web 模式是 web
# （不确定就看 ~/.dsh/profiles/ 或 %USERPROFILE%\.dsh\profiles\ 下哪个目录在）
# 从 tarball 装：会被解包复制进 profile，装完 tgz 可以删
dsh plugin --profile heluo-desktop add -w file:/opt/heluo/heluo-forge-plugin-wps-0.4.7.tgz
# 若此前装过旧包 @heluo/forge-docs 或 heluo-plugin-wps，先卸载再装（包名改为 @heluo/forge-plugin-wps，
# 旧条目会冲突，且残留的 @heluo/forge-docs 会让企业底座初始化报 EXTENSION_VERSION_MISMATCH）：
#   dsh plugin --profile heluo-desktop remove @heluo/forge-docs
#   dsh plugin --profile heluo-desktop remove heluo-plugin-wps

# 复核条目是否进了组合树（应看到网关 id: heluo-wps-gate 与插件行 id: heluo-wps）
dsh --profile heluo-desktop --dump-config | grep -A8 "id: heluo-wps-gate"
```

`@heluo/forge-plugin-wps` 是**下游插件**（`@heluo/forge-*`）：补丁层以 `cordis:group` 版本化门（`forgeEnterpriseBase@0.1.0`）约束，只有目标 profile 中同版本且已就绪的企业底座才会装载插件行；它仍可通过上面的 `dsh plugin add` 或插件页单独安装，前提是 profile 已装匹配版本的企业底座。

`-w` 不能省：profile 自己是 pnpm workspace root，pnpm 8 起直接 add 会被拒（`ERR_PNPM_ADDING_TO_ROOT`）。装完 `dsh.profile.bundles` 会自动多出 `@heluo/forge-plugin-wps`（包内有 `dsh.bundle.patch`，宿主按 bundle 处理）。

**`ksoBaseUrl` 与 `appId` 来自企业底座公布的 `docs` 命名空间**（`forgeEnterpriseBase.docs.dev` / `.office`，由员工包里的企业配置 `enterprise-config.json` 装配；见下面「配置与密钥从哪里来」），插件按当前网络区域选用，所以装完即用、用户不需要改任何配置文件。个别机器要换运行参数（如 `scopes`）时，在 profile 的 `cordis.patch.yml` 里按 `id: heluo-wps` 覆盖，片段见 [config/cordis.example.yml](config/cordis.example.yml)。APPKEY 由员工包密钥清单交付、安装器写入凭据库，目标机上**不需要也不允许**再执行任何写密钥命令。

**`file:` 指向目录时是符号链接，不是拷贝**——`add -w file:/opt/heluo/forge-plugin-wps` 会让插件依赖那个源码目录长期存在，挪走即失效。要真拷贝就装 tgz（如上），或在 profile 的 `package.json` 里给该依赖加 `dependenciesMeta.*.injected: true` 后重跑 `pnpm install -w`。

无 pnpm 的机器（员工 PC 常见）走手工解包：把 tgz 用 `--strip-components=1` 解到 `<DSH_HOME>/profiles/<profile>/node_modules/@heluo/forge-plugin-wps`，`bundles` 数组加一行 `@heluo/forge-plugin-wps`，再补 `cordis.patch.yml`。三条路径都在内网指引里逐步验过。

页面安装等价：DSH 侧栏「插件」→「添加插件」，粘贴运行 DSH Host 的那台机器上的 **tgz 绝对路径**（不要再加 `file:`），装完重启并按提示启用；`ksoBaseUrl`、`appId` 与 APPKEY 均已随企业底座与员工包密钥清单就位，无需再手工配置。

## 使用流程（面向使用者）

1. 打开 **设置 → 云文档**，确认站点已从企业底座带入；若无法连接，请联系管理员检查企业部署后重试。
2. 点击 **云文档授权**，在企业统一认证页面确认授权；回到设置页显示「已连接」即可。桌面壳内若员工包已开启壳内登录会话复用并完成登记，授权窗口会直接复用壳内企业登录会话，不再要求输入账号密码；不满足条件时自动回退到内置浏览器页签/系统浏览器（见下面「壳内登录会话复用（受信打开）」）。
3. 在对话里让助手搜索、查看、下载或上传云文档即可；助手每次返回文档列表都会带上各文档的分享链接。

插件列表里展示的「说明页」来自 `locale/*.json` 的 `meta.detail` → `docs/DETAIL.zh.md` / `docs/DETAIL.md`（P10 要求，不指向 `README.md`）；改界面能力或使用步骤时两处要一起更新。

### 小原AI助手文件交付

上传前须登录企业账号并连接该员工的云文档。小原交办通过同一 profile 的 `forgeCloudDocs.publish({ root, path, signal })` 上传工作区成品，使用个人盘根目录。未确认个人盘、同名或目录列举不完整时停止上传。需要指定目录或处理同名文件时，使用 `forge_docs_upload`。预检结果需等待确认，只有提交成功且有查看链接的文件才会生成卡片。

接口和验证记录见[小原通道设计](../../docs/design/plugins/forge-xiaoyuan.md)。企业网络的权限、链接可读性和移动端展示待实测。

### 壳内登录会话复用（受信打开）

企业统一认证页与 DSH 桌面壳共用同一套 IAM。桌面壳按员工包配置在进程内保留壳内企业登录会话时，本插件会在 `/api/forge-docs/login` 起好本机回环与 `state` 后自动调用 `ctx.iam.openTrusted({ pluginId: '@heluo/forge-plugin-wps', url: authorizeUrl, reason: 'cloud-docs-oauth' })`：壳在保留的会话中打开独立授权窗口，OAuth 授权页命中已有企业登录会话，不再要求输入账号密码；命中 `http://127.0.0.1:17890/callback` 后壳自动关窗，授权码仍由插件自己的回环接收并换票。

**前提（由管理员随员工包配置，不增加插件配置项）**：

| 配置项 | 值 |
|---|---|
| `common.desktop.iam.sessionReuse` | `true`（缺省关闭；关闭时受信打开一律被拒） |
| `common.desktop.iam.trustedOpenOrigins` | `@heluo/forge-plugin-wps=<ksoBaseUrl 的精确 origin>`，如 `http://kso.example.com` 或 `https://docs.corp.example`，不带 `/openapi` 路径 |
| `common.desktop.iam.trustedOpenCallbacks` | `@heluo/forge-plugin-wps=http://127.0.0.1:17890/callback`（与 `redirectUri` 一致；若改了回环端口/路径，两处必须同步） |

这些键经发布配置文档写入员工包 `enterprise-config.json` 的 `config.desktop.iam`，与员工包摘要同信任链，不能写在可本机修改的 profile 里。登记使用的插件名必须是实际包名 `@heluo/forge-plugin-wps`；仓库其他文档/模板中若有 `@heluo/forge-docs` 的示例，那是旧包名，实际登记与 `pluginId` 以上表为准。

**边界与回退**：

- 插件只得到「窗口已打开」与窗口页 origin，**拿不到 IAM Cookie、IAM token 或分区句柄**；授权码只由插件本机回环接收。
- 壳只允许窗口导航到该插件登记的伙伴 origin、壳自己观测到的 IAM origin 与登记的回调地址；其他地址一律拒绝，不降级到系统浏览器；壳内登录会话登出/切号或进程退出即释放，壳不设本地过期。
- 在 Web 形态、旧宿主没有 `ctx.iam.openTrusted`、未登录 IAM（`IAM_NOT_SIGNED_IN`）、未开启开关/未登记/地址不符或壳不可用（`IAM_TRUSTED_OPEN_*`）时，插件自动回退到既有路径：宿主内置 `browser` 页签优先，其次系统浏览器，失败则展示可复制链接；仅记录固定拒绝码，日志不含授权 URL 查询串或错误消息。
- 该能力来自 #907 / PR #1025；壳内登录会话复用默认关闭，安全裁决（#1195）与目标桌面壳实机验证仍为未决项。插件侧接入本身不影响未开启时的原有登录流程。

## 配置

| 键 | 默认 | 说明 |
|---|---|---|
| `ksoBaseUrl` | — | **本地单站点模式必填**。云文档站点地址，如 `http://kso.example.com`，**不带** `/openapi` 或 `/v7`。员工包内由企业底座 `docs.dev.ksoBaseUrl` / `docs.office.ksoBaseUrl` 按网络提供，不写在这一层 |
| `appId` | — | **本地单站点模式必填**。开发者后台的 APPID（即 OAuth 的 `client_id`）。员工包内由 `docs.dev.appId` / `docs.office.appId` 按网络提供 |
| `dev` / `office` | — | 企业命名空间分组：每组只允许 `ksoBaseUrl` 与 `appId`，由企业底座命名空间注入；出现分组后按底座公布的网络区域选站点，密钥引用固定为 `docs_dev_app_key` / `docs_office_app_key` |
| `apiPrefix` | `/openapi` | 业务接口与授权/换票端点的路径前缀。官方口径是「配置域名 + `/openapi` + `/v7/...`」，且该前缀**不参与签名**；公有云（域名本身是 `openapi.wps.cn`）应显式写 `''` |
| `redirectUri` | `http://127.0.0.1:17890/callback` | 必须与后台登记值逐字符一致 |
| `loopbackPort` | `17890` | 登录回环端口；被占时**不切备用端口**（后台只登记了一个） |
| `scopes` | 六项 scope | 含 `kso.drive.readwrite`（官方「获取盘列表」要求它，缺了账号显示不出来）和 `kso.file.readwrite`（上传 `request_upload` / `commit_upload` 要求它）。与后台勾选的能力一致；**必须在后台勾选并审批通过**，否则授权页直接报 `invalid scope`。请求时按英文逗号拼接，授权链接保留原始逗号（避免网关按 `%2C` 误判） |
| `credentialRefs.appKey` | `docs_appKey` | **仅本地单站点模式**（无 `dev`/`office` 分组）可用的引用名覆盖。分组模式固定用 `docs_dev_app_key` / `docs_office_app_key`，写 `credentialRefs` 会报 `DOCS_CONFIG_INVALID` |
| `signCacheTtlSeconds` | `0` | 签名头复用窗口。`Kso-Date` 容差未验前保持 0；TTL>0 时轮换密钥后最长 ttl 秒内仍用旧值签 |
| `httpTimeoutMs` | `15000` | **控制面**单次请求超时（授权/换票/列表/搜索/元信息/`request_upload`/`commit_upload`），超时不重试 |
| `transferTimeoutMs` | `300000`（5 分钟） | **数据面**单次文件传输总超时（上传投递正文与下载正文流），与控制面独立；超时即取消流并返回 `DOCS_TIMEOUT`，不重试 |
| `uploadMaxBytes` | `104857600`（100MB） | 单次上传的大小上限（字节）；超限直接拒绝，不做分块上传 |
| `identityStrict` | `true` | 身份硬校验：要求云文档返回的 `ex_user_id`（工号）等于 IAM 的 `principal.subject`。**只有该环境的 subject 不是工号时才关**——关掉后退到「发起授权的人」这层标签比对，界面标「未核验」，串号检测能力随之丢失 |

**已移除的键**：`csBaseUrl`、`appKey`、`testAppKey`、`credentialRefs.csToken`。配置里出现它们会**明确报错**（`csBaseUrl 已移除（0.4 起不再需要 CS）` / `appKey` 与 `testAppKey` 提示密钥不进配置与插件包、由员工包写入凭据库），不会静默忽略——静默忽略会让升级后的部署带着一个"看起来还在用"的旧键继续跑。

缺必填键**不抛装配异常**（那会让整条 entry 失活、插件与 6 个工具一起消失），而是工具照常注册、调用时返回 `DOCS_CONFIG_INCOMPLETE` 并列出缺失键名；有分组但底座未公布网络区域时报 `DOCS_NETWORK_ZONE_UNKNOWN`。

**凭据归属校验**：授权页走企业统一认证，KSO 服务端知道这张票属于谁，但客户端只拿得到工号。所以在**登录回调**（写入前）与**取 token**（使用前）各比对一次，工号与当前登录用户的 IAM 主体不一致就拒绝——挡的是「共享机器上浏览器 SSO 还是上一个人的会话」这类无感串号。设置页的「身份」一行会显示核验到哪一档（已核验 / 未核验 / 未接入统一身份 / 账号不一致）。

### 密钥从哪来：员工包密钥清单 → 本机凭据库

APPKEY 与 `client_secret` 是同一个值（后台一对 AK/SK）。它**不在配置里，也不在插件包里**：

- 发布配置文档的 `plugin.docs.dev.secrets.appKey` / `plugin.docs.office.secrets.appKey` 只承载密钥本体；
- 构建员工包时，这些值进入**加密密钥清单**（不再落入 `enterprise-config.json` 或补丁层），引用名为 `docs_dev_app_key` / `docs_office_app_key`；
- 目标机由安装器经内部入口 `--deliver-secret --if-unchanged` 写入凭据库，终端**不需要、也不应该**执行任何命令。

插件侧只有一个 getter：`readSecret({ refName: config.credentialRefs.appKey })`（分组模式下按网络推导为 `docs_dev_app_key` / `docs_office_app_key`）。签名与换票**每次都现取**，不在装配时读入后沿用——密钥轮换后下一个请求立即生效，不必重启 DSH。这条也是 `test/signer.test.mjs` 里「轮换后下一次签名用新密钥」那条用例钉的东西。

为什么不许写进配置或补丁层：配置会进 profile、进 `--dump-config`、进补丁层明文文件，三处都是明文落盘。`config.mjs` 显式拒绝 `appKey` 与 `testAppKey`，就是为了不留这条路；开发调试用凭据服务里的合成值。

### 换票为什么不经过中间服务

`POST {ksoBaseUrl}{apiPrefix}/oauth2/token` 只认表单里的 `client_id` + `client_secret`，**不认 KSO-1 签名头**：

| 场景 | 走法 | 说明 |
|---|---|---|
| 非 HTTPS 站点 | `client_secret` 用 `SEC <sha256(client_id:secret:utc)>;<utc>` | 官方口径。哈希 10 秒有效，每次现算，不能缓存 |
| HTTPS 站点 | 明文 `client_secret` | 由站点协议自动判定，不需要开关 |

同一跳还负责刷新（`grant_type=refresh_token`）。**不再需要 `userKey`**：CS 当年用它做跨终端租约，直连之后那一层没有了——代价是同账号在两台终端同时刷新时，若服务端轮换 refresh_token，后刷的会让先刷的失效。同机多窗口仍由 `modifyRecord` 串行化。

四类失败分开报，因为下一步动作不同：

| 上游 | 归一为 | 用户该做什么 |
|---|---|---|
| `invalid_client` / 401 | `DOCS_KEY_MISMATCH` | 核对 APPKEY 与 `appId` 是否同一应用，重写凭据 |
| `invalid_grant` | `DOCS_NEED_REAUTH` | code 用过了或过期、refresh 被吊销 → 重新授权 |
| 404 | `DOCS_TOKEN_ENDPOINT_NOT_FOUND` | `apiPrefix` 与该实例不一致 |
| 200 但缺 `refresh_token` | `DOCS_OAUTH_BAD_RESPONSE` | 不能当成功：存下来就是一条续不了期的记录 |

`/status` 只回 `signMode: 'local'` 与站点、appId；`/healthz` 改成**只查本地**的就绪探针（`keyPresent` 布尔，不发网络请求、不回密钥值）——界面要回答的是"现在能不能签"，不是"隔壁服务活着吗"。

## 配置与密钥从哪里来（员工包 + 发布配置）

交付只有一条通道：**非密钥配置走企业底座命名空间，APPKEY 走员工包密钥清单**；目标机上不执行写密钥命令，也不运行任何插件打包脚本。

| 值 | 来源 | 落点 |
|---|---|---|
| `docs.dev.ksoBaseUrl` / `docs.office.ksoBaseUrl`、`docs.*.appId` | 发布配置文档（`HELUO_RELEASE_CONFIG`）的 `plugin.docs.{dev,office}`，声明在 `services/forge-desktop/enterprise-config.mjs` | 员工包的 `enterprise-config.json` → 宿主 `forgeEnterpriseBase.docs` → 插件按 `forgeEnterpriseBase.network.zone` 选用 |
| APPKEY | 发布配置文档 `plugin.docs.{dev,office}.secrets.appKey` | 员工包加密密钥清单（引用 `docs_dev_app_key` / `docs_office_app_key`）→ 安装器写入本机凭据库 → 插件签名/换票时按引用现取 |

- **出包校验**：扩展适用的每个网络（`common.networkZones`）都必须给全 `ksoBaseUrl`、`appId` 与密钥，缺任一项由 `build-employee-package.mjs` 以 `CONFIG_INVALID` 拒绝；`plugin.docs` 存在时 `common.networkZones.dev` / `.office` 必须同时给出，否则安装器无法选择当前网络。`docs` 是可选扩展：发布配置里未列出时插件不随员工包交付。
- **补丁层永远中性**（`config: {}`）：包内不再预置站点值，已移除独立打包渲染脚本（`configure.mjs` 的 `--pack` / `--stage` / `--print` / `--reset` / `--test-app-key` 全部删除）。统一构建只读发布配置文档，不执行插件 `scripts`，因此 `prepack` 之类钩子永远不会在构建机跑。`test/guards.test.mjs` 守住补丁层不得出现任何配置或密钥。
- **`config: {}` 是"未提供"的明确状态**，不是故障：工具照常注册，调用时报缺哪个键。
- **本地单站点模式**（无企业底座命名空间时的开发调试）：可用扁平 `ksoBaseUrl` / `appId` 与 `credentialRefs.appKey`（默认 `docs_appKey`），可通过 profile 补丁层覆盖运行参数；一旦出现 `dev`/`office` 分组就按网络选择，且 `credentialRefs` 会被拒绝。**任何密钥值都不允许出现在配置、补丁层或插件包中**——出现 `appKey` / `testAppKey` 会直接报 `DOCS_CONFIG_INVALID`。

## 界面

三处挂载，全部只用宿主槽位，不碰核心：

| 位置 | 槽位 | 内容 |
|---|---|---|
| 设置 → 云文档 | `settings.section` | 站点、账号、状态、有效期；云文档授权 / 重新授权 / 彻底断开 |
| 工具结果卡片 | `tool.call.toolview` | `list` / `search` 列表卡（每条文档显示分享链接）、`meta` 详情卡、`download` 落盘卡、`upload` 结果卡（文档名 + 分享链接）与**冲突卡**（云端版本/最后修改/版本数 + 两个「复制这句话」按钮） |

输入框右侧快捷菜单与右侧预览页签均已按需求移除；插件只保留工具结果卡片与「设置 → 云文档」页。

`link_url` 是官方「获取子文件列表」与「获取文件信息」的分享链接字段（下划线风格），`normalizeItem` 以它为主字段，只保留 `url` / `linkUrl` / `webUrl` / `shareUrl` 通用兜底，不猜私有化别名；未识别的形似 key 由 `docs.item.field_unmapped` 留痕。官方同表的 `shared` 一并识别：`shared: false` 表示未开启分享，卡片与对话回复显示「未开启分享」，不补查 meta、不编造链接；`shared` 缺省且 `link_url` 为空时才用 `meta` 补查，仍拿不到按 `isDir` 记 `docs.link.hydrate_missing`。

## 测试

```sh
node --test          # 234 项：签名（本地唯一路径 / 缺密钥即失败 / 轮换后现取）、换票（SEC 形式 / form-encoded 响应 / 五类错误映射）、错误码归一、items 解包、link_url 解包、单飞刷新、装配冒烟与界面端点访问准入（owner / 401 / 403 / 503）、壳内受信打开（请求形状/成功/拒绝与旧宿主回退/日志不泄漏查询串/客户端落点决策）、端到端验签、中性补丁层守卫、实名链路（登录带 token/老记录自愈/补不齐不报错/whoami 认六种响应形状）、安装脚本静态体检、授权链接逐参数、回环单活（重复登录复用同一 state / stop 后重新生成）、路径前缀与签名串分离、盘列表回退、whoami 降级、客户端卡片与设置页装配、授权页浏览器落点、下载基线状态文件（原子写/仅当前用户权限/200 条 LRU/缺 profile 与损坏降级）、两段式上传（首调只读预检零写入/ready 与 conflict/二次带令牌才写/令牌绑定本地指纹与相对路径/重放与 STALE/400008007 定向反查/search 优先与回退/翻页截断不阻断/正文快照文本与二进制/工作区边界）、流式下载限长与上传返回链接/权限文案
```

端到端用例起假 KSO：换票真发一次（HTTP 下 `client_secret` 必须是 SEC 形式，假 KSO 复算哈希），业务请求用同一个 APPKEY 重算待签串、与发出去的签名头逐字节比对——签名链路的对错不靠「跑通了」判断。另有一条链路证明签名**完全没走网络**（只有本地 getter，没有第二个端点）。

`oauth.mjs` 的单测用本地假端点钉线格式：`/openapi/oauth2/token`、form-encoded、SEC 哈希可复算、`invalid_client` / `invalid_grant` / 404 / 缺字段四类分支，以及"缺密钥时一次网络都不发"。`test/guards.test.mjs` 守着出口唯一：除 `kso-client.mjs` 与 `oauth.mjs` 外，`src/` 里不出现 `fetch(`。

## 未验（NOT RUN）

- 真实私有化实例的接口返回形状与 `items[]` 包裹层数（`extractItems` 目前兼容 5 种形状，实测后应删掉多余分支）
- 该实例是否提供 `/v7` 用户接口：不提供时 `whoami` 会退化为「个人盘归属人」，结果里 `identitySource` 为 `drives`（其余工具不受影响）
- 授权与换票路径均按官方对接文档核对：授权 `GET /openapi/oauth2/auth`、换票 `POST /openapi/oauth2/token`（若私有化网关另有前缀，以实机为准）；scope 用英文逗号拼接，已由 `test/login-url.test.mjs` 逐参数钉住
- 盘列表接口的权限：官方「获取已授权的盘列表」对**用户授权**也要求 `kso.drive.readwrite`。默认 scope 已包含它；若后台未勾选，授权页会报 scope 无效，勾选后需重新登录（旧 token 不带新 scope）。
- `Kso-Date` 是否有服务端时钟容差（决定签名缓存能否从 0 提到 60s）
- 网页端登出后已发出的 token 是否立即失效（需真实 APPKEY 与实例）
- `403000001` 的细分原因（能力未开通 / scope 不足 / 应用未加白名单）
- 设置页与三张卡片的实机渲染
- 桌面壳内登录会话复用（#907 / PR #1025）的实机验收：壳内登录后云文档授权窗口免二次输入、回调自动关窗、取消后仍免密、登出/切号必须重输、冷启动必须重输、壳内登录 8 小时后仍免密；本插件已按 `ctx.iam.openTrusted` 契约接入并覆盖离线回退用例，目标机尚未实测
