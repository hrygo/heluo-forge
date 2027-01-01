# IAM 开发者指南

本指南说明包的现行代码、配置与验证边界，不是生产运行手册或外部 IAM 契约。返回[包入口](<../README.md>)；账户操作见[用户指南](<user-guide.md>)。

## 能力与组合边界

Host 提供 `ctx.iam`、OIDC 回调与同源管理 HTTP API；[Client](<../client.js>)优先通过 `/api/forge-iam/events` 接收 Host 的 `watch(signal)` 视图，同一页面的账户、横幅和引导共享一条事件流，各标签页分别维护连接。事件流不可用时使用 2 秒轮询并尝试恢复连接，不使用 Client Remote/watch。回退读取等待 10 秒后尝试取消；异常读取若忽略取消，最多保留两个未完成请求，达到上限后暂停新的轮询读取并继续尝试重连事件流。

内置 SQLite 凭据组合提供与当前 provider 精确绑定的 `iam-atomic-store`；[插件 apply](<../src/index.mjs>)使用它验证 IAM 单记录能力并取得网关联合 adapter。缺少受信绑定时，登录、刷新和网关写入按各自门禁拒绝。未过期且无需刷新的旧 grant 仍可能被恢复、读取，此门禁不是全面的会话或执行隔离。插件已有 Windows、麒麟、UOS、macOS 多机实测；对应版本及存储重启、权限、隔离、恢复专项仍待归档核验，企业 IAM 与网关联调仍待完成。

组合方先准备 `@heluo/forge-core-credentials-keychain`，禁用 `dsh-credentials-local`，再挂载 IAM。服务通过 `getCredentials` 延迟读取当前 `ctx.credentials`，不能以加载顺序代替存储能力验证。凭据包使用值级加密 SQLite；内存后端仅供隔离测试且不授予 IAM 信任，目标平台实测仍待完成。

官方登录、官方模型、官方 API Key 路由和官方账户 UI 由企业组合包禁用。IAM 的 `requireExclusive` 检查 `deepseekAccount` 服务残留，不证明全部官方行和执行旁路都已消失。组合禁用失败时须修正组合，不能关闭检查作为生产恢复方案。

## 配置

配置对象直接传给插件，不加额外的 `iam` 包装层。字段、默认值与校验以[配置实现](<../src/config.mjs>)为准。

| 配置 | 默认值 | 语义 |
|---|---|---|
| `clientId` | 空 | 必需的预注册客户端标识。 |
| `authMode` | `public` | public 为兼容默认。要求认证客户端的部署显式使用 confidential。 |
| `clientAuthMethod` | `none` | public 使用 none。confidential 显式选择 IAM 登记的 `client_secret_basic` 或 `client_secret_post`。 |
| `clientSecretRef` | 不产生 | confidential 必填的非秘密选择器，匹配 `^[a-z][a-z0-9-]*$`，对应加密记录 `iam-client-secret/<ref>`。 |
| `allowInsecureClientAuthHttp` | `false` | 仅 confidential 接受此可选布尔字段。仅为 `true` 时，Host 允许携带客户端密钥的 POST 使用 HTTP。 |
| `discoveryUrl` | 空 | 用于补齐缺失的 issuer、授权、token 或 JWKS 端点。 |
| `issuer` | 空 | 不使用 discovery 时必需；作为明确的发行者 pin。只配 discovery 仍可配置登录，但旧 grant 复用要求明确 pin 或本实例已验证的 metadata issuer，不能由旧记录自行提供信任。 |
| `authorizationEndpoint` / `tokenEndpoint` / `jwksUri` | 空 | 无 discovery 时与 issuer 一起必需；显式值优先。 |
| `revocationEndpoint` | 空 | 可选；显式配置及 discovery 均未提供时，退出不发送撤销请求。 |
| `scopes` | `openid profile offline_access` 数组 | 必须包含 `openid`。 |
| `redirectPath` | `/iam/callback` | 绝对路径；不能为根路径、带尾斜杠或占用 `/api/forge-iam` 前缀。 |
| `callbackPort` | 空 | 省略时沿用宿主 `webServer` 的实时 Origin，仅用于开发与兼容；`0` 由系统分配回环端口；1024–65535 固定该端口。插件自建监听，只在登录尝试期间存在，绑定失败即拒登录，不回落。 |
| `callbackAddress` | `auto` | 始终先试 `127.0.0.1`（与 IAM 登记的前缀一致），只有该地址族在本机不可用时才退到 `::1`；端口占用不触发切换。也可固定 `127.0.0.1` 或 `::1`。IPv6 需 IAM 额外登记 `http://[::1]`，回调地址写作 `http://[::1]:<port><redirectPath>`。仅与 `callbackPort` 同时生效。 |
| `redirectUri` | 空 | 可省略，由宿主 Origin 或回环监听的实时地址推导；固定端口时必须逐字节等于 `http://<callbackAddress>:<callbackPort><redirectPath>`，系统分配端口时不允许设置。显式 URI 的 path 必须与 `redirectPath` 相同，无 query/fragment。 |
| `gatewayResource` | 空 | 可选的授权/令牌请求 resource 与 grant 上下文约束；不证明已实现网关目标授权。 |
| `gatewayConsoleUrl` | 空 | 网关控制台引导链接，不参与鉴权。 |
| `gatewayCredentialGuideUrl` | 空 | 创建个人网关凭证的操作教程链接，不参与鉴权。 |
| `defaultProvider` / `defaultModel` | `enterprise` / 空 | 只读编排的观察目标；`defaultModel` 为空时该编排不注册模型注入、不取 SDK。受管目录可将其作为首跑启用的优先项，向导按最终确认的首选项初始化空白对话。 |
| `refreshSkewSeconds` | `60` | 前台预刷新窗口。后台续期以访问令牌与已知刷新令牌中较早的到期时间为准，目标提前量为 10 分钟。剩余时间短于 4 分钟时采用此配置，配置为 `0` 且刷新令牌先于或同时到期时按 1 秒计算。后台提前量以排程时剩余时间的一半为上限。 |
| `attemptTimeoutSeconds` | `300` | 登录尝试时限。 |
| `httpTimeoutMs` | `10000` | 协议请求超时参数；刷新与退出撤销请求取该值和 5000ms 的较小值，不是整个操作总时限。 |
| `requireExclusive` | `true` | 发现官方账号服务残留时拒绝就绪和相关操作。 |

登录时必须取得可用的实时回调 Origin：省略 `callbackPort` 时取宿主 `webServer` Origin，配置后取已绑定回环监听的 Origin，两者不互相回落。即使显式配置 `redirectUri`，其 Origin 也必须与所选实时 Origin 相等；不相等以 `IAM_CONFIG_INVALID` 拒绝。所选 Origin 缺失、获取异常或不是有效 HTTP(S) 地址时，以 `IAM_CALLBACK_UNAVAILABLE` 拒绝登录，不生成授权链接。复用在途登录尝试前重新检查回调地址；来源失效或变更时取消原尝试，旧回调不得继续使用。

含旧配置项 `allowInsecureHttp` 的有效 profile 仍可使用；该项按未知键忽略，不出现在规范化结果中。新配置不得设置该项，调用方不得依赖其开关行为。

显式 issuer、授权、token、JWKS 全部齐全时，不强制请求 discovery。Host 在机密换票、刷新和回调失败撤销 POST 发送前核验实际端点，默认要求 HTTPS。其他端点和网关地址接受 HTTP 或 HTTPS。HTTP 会以明文传输令牌、密钥与业务内容；经 HTTP 获取 OIDC 公钥时，网络可以替换公钥。回调须符合 IAM 登记规则。

两种模式都强制 PKCE S256。授权码换票、刷新和回调失败清理的撤销 POST 共用配置的机密认证方法。普通退出默认使用 AT 自证 GET。机密模式由 [Host](<../src/index.mjs>)注入内置凭据组合注册的 `iam-client-secret-source`，校验具体凭据实例身份与配置绑定。缺少来源或记录时拒绝机密请求。

[认证实现](<../src/client-auth.mjs>)固定来源与操作绑定，并组装 HTTP 请求。密钥只由专用记录供应。公共配置带 selector、机密配置缺字段、配置含原文 secret、自定义认证 header/body 或停用 S256 均拒绝。预置、轮换及终端配置见[管理员指引](credential-access.md#9-管理员预置与轮换-iam-客户端密钥)。

## 机密客户端与会话边界

来源独立核对 credentials、source 和 issuer/clientId/ref/method。插件在网络和写入边界复验来源及记录 revision 的连续性。attempt 只保存非秘密绑定。Basic 分别对标识和 secret 做表单编码，Post 在表单携带客户端参数。认证方式在两种 grant 之间固定。

public 使用 V1，不采用或盲删 V2；confidential 使用 V2 和完整 authContext，不迁移 V1。两种会话均要求 `sessionInstanceId`，缺少时不被采用。机密 grant 的方法、selector 或 revision 不符时拒绝；有效 AT、恢复、共享刷新完成和最终 token 返回同样复验来源。V2 不是防旧 writer 回滚机制，测试组合不混跑可覆盖同一键的旧 writer。

来源准备在 grant 锁外。刷新先确认持久 pending，再最多发送一次原请求；来源变化、回执异常或结果未知不能接管、清除 pending 或重发。每个 await、提交和结果采用边界复验原操作；取消、退出或卸载后的旧成功和旧错误不覆盖新会话。检查不能撤回已经发出的 HTTP。

普通 signOut 校验受信存储、issuer 和客户端绑定及完整 grant 快照，但不读取 secret；来源消失后，满足这些条件的冷启动 V2 仍可用 AT 自证撤销并完成本地清理。撤销失败或结果未确认时保留 pending，不报告清理完成、不重发旧令牌；不同 issuer、客户端或不匹配的会话快照不盲删。回调失败后的认证 POST 清理仍要求原来源及认证上下文有效。

离线测试覆盖实际 Host 注入、管理员 CLI、SQLite 存储和 mock IdP。企业 IAM 登记、终端预置和实际续期须在目标环境独立取证。

### 隔离会话见证不授予业务权限

[显式测试工厂](<../src/isolated-testing.mjs>)导出实际服务工厂，不注册插件或模型路由。[会话见证](<../src/consumption-witness.mjs>)只证明已采纳会话与精确非秘密绑定仍连续；见证不含令牌、secret、原snapshot或整grant。普通apply不注入这些选项，capture/current不读取秘密。

明确issuer的public/Basic/Post登录、恢复、刷新已有57项新测试及760项必要合并证据，独立审查关闭；没有因此接通真实提供方人员授权、原生工具/模型或真实profile。首次discovery-only开始时没有已知issuer，就没有原ticket；callback不能补票，所以首次ready不提供见证。后续真实sync/resolve成功重验证后才可能取得；不宣称首次discovery正向已验。

下游工具与模型必须固定同一实际工厂交出的source及原会话见证，并取得独立的当前人员/精确用途许可；缓存ready/getPrincipal不能代替。消费端C/D的私有SDK-shaped工具/命令与模型接缝已分段验收，根E已由公开测试导出的实际IAM工厂及mock IdP联合验证16项，包含public/Basic和不同issuer/person整体替换；不把分段fixture或该联合子集写成真实提供方证据。普通apply不注入这些私有来源或启用合成route，详细隔离边界按CORP-DSH-IAM-003与CORP-DSH-PLAN-007评审，不构成真实接通教程。

### 隔离只读订阅接缝

[测试入口](<../src/isolated-testing.mjs>) 另导出 `createIamViewObserver` 与 `createIamViewConsumer`。接口与边界见仓库私有契约 CORP-DSH-IAM-004；该契约随仓库维护，不随包分发，也不是 SDK 方法或生产端点。

- 观察组：由实际工厂实例驱动；一次串行读为 `syncFromStore → loadGatewayCredential → getView`；`watch` 只唤醒当前读；每个读周期与每帧交付前复验管理证明。
- 消费者：按代际接收；`start()` 幂等；`restart()` 先取消旧代际；异步 `open` 按非法句柄拒绝；`dispose()` 结束自有循环。
- 未接线：真实 [Client](<../client.js>) 使用同源 HTTP 事件流及轮询回退；`apply` 不注册此隔离 Remote 贡献，也不改 HTTP 路由。取消只结束本订阅，不撤回已经发出的请求。
- 证据：18 项定向用例通过；完整检查 2599 项中 2597 通过、0 失败、2 项平台跳过，明细见仓库计划 CORP-DSH-PLAN-008 §8。

## 实际接口

跨模块与下游 CLI 读取「用户令牌 + 身份」的对外契约（存储内容、位置、获取方法与样例）单独成文：[FORGE-IAM 凭据接入指南](<credential-access.md>)。本节只列 Host 与 HTTP 的当前方法，不重复该契约。

### Host 服务

[服务工厂](<../src/service.mjs>)为 `createIamService(config, options)`；插件将返回对象注册为 `ctx.iam`。`service.mjs` 是唯一装配入口，内部按轴分给 `src/service-*.mjs`，各轴的状态归属与改动落点见[模块 README](<../README.md#host-分轴模块>)。以下均为现行接口，不是未来 Remote 定义。

| 方法 | 返回与用途 |
|---|---|
| `getView()` | 同步返回非敏感快照。 |
| `hydrate()` / `syncFromStore()` | 异步恢复或同步共享会话；`hydrate` 还加载网关凭据摘要。 |
| `startSignIn()` | 无参，返回 `{view, authorizationUrl, attemptExpiresAt}`；`attemptExpiresAt` 是同一 Attempt 的截止时间（Unix 毫秒），恒在结果中。可返回当前共享尝试的链接，已 ready 时链接可为空；视图恒带 `loginPresentation: 'desktop'`。 |
| `cancelSignIn()` | 无参，取消本实例当前尝试，返回 view；不是按指定 attempt 条件取消。 |
| `handleCallback(rawUrl)` | 接受完整回调 URL，校验并处理授权码；仅 Host 使用。 |
| `signOut()` | 返回 `{view, revocation, revocationError?}`；结果可能是已清理、撤销失败或未知。退出不生成浏览器全局登出地址。 |
| `resolveToken()` | 返回 access token 字符串或拒绝；refresh token 不通过此方法交给调用方。 |
| `getPrincipal()` | 返回最小 `{issuer, subject}` 或 `undefined`，供 Host 使用；不是独立的服务端授权证明。 |
| `openTrusted({pluginId, url, reason?})` | 请求桌面壳在保留的登录会话中打开插件自己的授权页；返回 `{opened: true, origin}` 或抛出固定错误码，不返回任何凭据。只在桌面壳内、壳开启会话保留且员工包为该插件登记时可用：不在桌面壳内或壳未开启会话保留时以 `IAM_TRUSTED_OPEN_UNAVAILABLE` 拒绝，未登记、地址不在登记内等情形各有固定错误码，调用方走自己的既有路径；错误码与边界见仓库设计文档 `docs/design/plugins/forge-iam.md` §5.8。 |
| `saveGatewayCredential({key, deviceLabel?, baseURL?, expectedPrincipal?})` | 在独立受信联合存储上保存新格式值及元数据，返回 view；还要求可取得会话主体和可变更的目标 pair。 |
| `clearGatewayCredential()` / `loadGatewayCredential({force})` | 清除同样需要独立联合能力及可变更目标；读取不自动迁移，不探测网关。 |
| `watch(signal)` / `dispose()` | Host 内部状态观察与释放运行时资源。 |

view 包含 `state`、`configured`、`signedIn`、`canSignIn`、`canSignOut`、`missing`、`error`、`exclusive`、`principal`、`accessExpiresAt`、`gatewayCredential`、`gatewayConsoleUrl`、`gatewayCredentialGuideUrl` 与 `modelAccess`，并恒带 `loginPresentation: 'desktop'`。`principal` 为主体字符串或 null，`error` 为错误码字符串或 null；view 不含 token、`authorizationUrl` 或 `attemptId`。授权 URL 随 `startSignIn` 单独返回。

### 同源 HTTP

[管理路由](<../src/routes.mjs>)位于 `/api/forge-iam`，只经宿主 Connection 的唯一 `connection.admit` 准入；两个服务必须在同一注入作用域声明（内部读取 `connection.authentication`），它同步应用 Host/Origin 来源策略与凭据校验。`{ rejection: 401 | 403 }` 按原状态拒绝；`{ peer }` 中 `peer.principal.kind === 'owner'` 才放行，其他已构造的 peer 返回 403；Connection 或 `admit` 缺失、调用异常、Promise 返回、格式不合法的回答以及其他拒绝值均以 503 拒绝，不进入 service。没有 `connection.authentication.authenticate` 或 `connection.requestRejection` 回退。自定义请求头不能替代认证。所有变更请求要求 `x-forge-iam-request: 1` 和 `content-type: application/json`；凭据保存接口读取的 JSON 正文上限为 8 KiB。

| 方法与路径 | 输入 | 返回 |
|---|---|---|
| `GET /api/forge-iam/view` | 无 | 同步共享记录及凭据摘要后直接返回 view；读取可能触发过期会话的后台刷新。 |
| `POST /api/forge-iam/sign-in` | `{}` | `{view, authorizationUrl, attemptExpiresAt}`。仅当请求头 `x-forge-iam-desktop: 1` 在场时处理——该请求只由桌面壳发出；缺少桌面标头返回 403 `IAM_DESKTOP_PRESENTATION_REQUIRED`。 |
| `POST /api/forge-iam/cancel` | `{}` | `{view}`。 |
| `POST /api/forge-iam/sign-out` | `{}` | 退出结果对象 `{view, revocation, revocationError?}`；本地清理失败返回 503。 |
| `GET /api/forge-iam/credential` | 无 | `{credential}`。 |
| `PUT /api/forge-iam/credential` | `{key, deviceLabel?, baseURL?, expectedPrincipal?}` | `{view}`。向导提交草稿对应的主体。Host 若读到其他登录主体，在写入前返回 `409 IAM_GATEWAY_CHANGED`。 |
| `DELETE /api/forge-iam/credential` | 无 | `{view}`。 |

错误通常返回 `{error: {code, message?}}`；退出失败还可携带 view 与撤销结果。客户端必须检查 HTTP 状态和返回结果，不能只看是否收到 JSON。凭据原文不回显。

后端失败响应的 error 只按有限标准码精确识别，任意文本、拼接/空白变体或编码凭据不进入 OidcError.details.oauthError；error_description 与原始错误体也不输出。合法 invalid_grant 保持现有分类；成功业务 JSON 不受错误分支过滤影响。这些回归同时覆盖隔离机密认证，不证明真实企业端点已联调。

回调为 `GET <redirectPath>`，返回最小 HTML 而非管理 API JSON；使用 state、PKCE、回调来源及 Host 校验，不套用管理 API 的变更头。回调页不包含 code/token 或外部资源。真实 Desktop 浏览器调度、launch token 与代理环境的可达性仍待验证。

## 存储与会话生命周期

[记录校验](<../src/record.mjs>)与[存储适配](<../src/store.mjs>)使用以下分离内容：

| 内容 | 保存位置与边界 |
|---|---|
| IAM grant | `heluo-iam/desktop-session` 的 `GrantRecord.payload`；含 access/refresh token、身份与到期信息。ID Token 只在内存中验签，不写入记录；旧记录中的 `idToken` 仍作为可选字段可读，下一次刷新后不再保留。 |
| 网关 Key | 凭据引用 `ENTERPRISE_STATIC_KEY`。 |
| 网关元数据 | 独立记录 `heluo-iam/gateway-credential`，记录录入人、可信 issuer、归一化目标地址、设备标签、录入和建议到期时间。 |
| 旧 IAM 镜像 | 新令牌不再写 `ENTERPRISE_ACCESS_TOKEN`；启动不自动删除现存旧引用。保留不等于隔离，其他消费者仍可能解析它。 |

网关状态只有 `unconfigured`、`configured`、`rebind-required`、`owner-mismatch`、`invalid`；读取失败还可让摘要未知。`ownerSubject` 只是录入人；Key 属于哪个身份，由记录版本 3 的 `issuer` 与当前可信 issuer 证明（判定集中在 `src/gateway-binding.mjs`）。网关地址不是绑定锚点：目标地址由 Host 从 `managedModels.baseURL` 读取并归一化，未配置时取记录里保存的地址；企业配置的地址变更后，已保存的 Key 发往新地址，记录不改写，员工不需要重录（issue #910）。配置了权威地址时界面输入不能把它改掉：保存请求携带的地址不一致时整单拒绝，且不保存该请求里的 Key。绑定不成立（可信 issuer 变化、记录缺 issuer 或地址）时进入 `rebind-required`，发送路径以 `IAM_GATEWAY_CREDENTIAL_REBIND_REQUIRED` 拒绝，旧 Key 不发送、也不自动迁移，只由用户一次性重录替换。版本 2 记录视为未绑定，可由一次显式重录替换为版本 3；版本 1 没有值摘要，读取结果为 `invalid`，记录与 Key 保留且不覆盖，也不自动迁移。


网关读取在检查缓存或复用在途请求前重取当前 provider。一次加载固定同一 store/provider 读取元数据、值与存储描述，每次异步完成后复查；旧 provider 的结果、错误和收尾不会覆盖另一 provider 的摘要或释放其单飞 guard。账户匹配只使用同一 store 已采纳的 IAM 主体，不借用其他 provider 的缓存身份。

保存从捕获的当前 store 重读并校验 grant，以该记录主体写入元数据；读取完成后及返回前检查 provider、认证代际和卸载状态。清除也固定原 provider 并在返回前核实上下文。进行中的登录、退出或 provider 变化可能使保存被拒绝；已提交给 provider 的请求不能撤回，拒绝或异常不能证明先前 I/O 未发生，不自动重放。

网关不使用分步 SDK 写入和失败补偿。内置 SQLite 组合提供联合快照与条件提交；缺少受信联合能力时，保存和清除在任何持久变更前拒绝。异常或无效回执报告未知，可能已提交，但不重试、不补偿、不通过重新读取后续 writer 的状态猜测本次提交。页面摘要不是执行授权屏障，不能据“已配置”推断实际消费方已接线。

### 原子存储信任

IAM 会话的单记录信任仅由受信宿主组合代码提供：同步 `verifyAtomicStore(credentials)` 对当前精确实例返回 literal `true`，服务才接受其原子存储信任声明。缺失、异常、Promise 和其他返回值均拒绝。provider 自报的 `kind`、`durable`、`crossProcessLock` 或 `transaction` 不能代替证据；不能从用户配置、环境变量或 Client 推导 verifier。

这些声明不是后端能力的自动证明，也不是同权 JS 之间的隔离边界。同权代码仍可直接使用底层存储；隔离测试只承认其明确绑定的 fixture，不是产品开关或生产证明。

### 网关联合存储的组合接口

现行 SDK 没有联合修改 `CredentialRef` 与 `CredentialKey` 的方法。不得把 `set/unset` 放进 `modifyRecord` 冒充事务：共享逻辑锁可能自锁，分步操作也不能抵抗迟到写入。服务工厂的以下依赖仅供受信组合及隔离测试，不是配置、Host Service 新方法或 Remote 接口：

```text
getGatewayAtomicStore(credentials) -> adapter 或 undefined（同步、非 thenable）
verifyGatewayAtomicStore(credentials, adapter, scope) -> 仅字面 true 放行（同步）

// scope 固定 recordKey 与 ref；缺失字段使用 undefined，不使用环境回落值
adapter.snapshot(scope) -> Promise<{ record, value }>
adapter.compareAndSwap(scope, expectedPair, nextPair, guard)
  -> Promise<{ ok: false } 或 { ok: true, snapshot: committedPair }>
```

getter 与 verifier 绑定具体 credentials、adapter 和作用域。只比方法形状、自报属性或复用 grant verifier 均不足以放行。联合快照必须脱离后端引用；CAS 比较完整 record 和精确存储值，expected 不随失败更新、不重试。比较成功后，adapter 在同一不可让出的提交临界段恰好调用一次同步 guard；只有字面 `true` 可联合写入。guard 内重验专用信任及现有 provider、认证代际、独占状态和卸载状态。store 私有保留原始 expected 与 next，只把独立深拷贝交给 adapter；guard 还核对可见参数没有偏离原始快照或意图，回执只对私有原始 next 比较。不能用 adapter 改过的对象反过来定义“成功”；已提交后才发现偏离仍报告未知，不补偿。仅修改提交后的局部参数不改变该次真实回执的含义，返回元数据也不与 adapter 参数共享。此保护不证明 adapter 任意内部实现可靠，更不隔离恶意同权 JS。

新元数据采用内部格式 `version: 2`，增加随机 `writeOperationId` 和 `valueDigest`。前者区分写入代际，后者在分开读取值和元数据时检出错配；都不是原子能力或真实 Key 归属证明，不进入 HostView 或诊断。Key 原文仍只在引用中，不放进元数据。网关元数据格式 1 不被采用或覆盖；这不是产品一期 V1 或 IAM grant 格式版本的变更。

每次成功 clear，包括空状态与重复 clear，都联合写入新代际逻辑墓碑和缺失引用值，废止先前快照，不物理删除元数据记录。orphan、未知版本、错误 kind、digest 错配或墓碑配值均拒绝变更，不自动修复。回执只核对本次 committedPair，不读取随后当前 pair 判断此前提交；回执畸形、异常、无异常值的拒绝也统一报告未知，不输出底层原文。

| 错误码 | HTTP | 现行含义 |
|---|---|---|
| `IAM_GATEWAY_ATOMIC_UNVERIFIED` | 503 | 联合能力未核验；拒绝任何持久变更。 |
| `IAM_GATEWAY_LEGACY_READ_ONLY` | 409 | 旧格式或不一致目标保留，不自动迁移。 |
| `IAM_GATEWAY_CHANGED` | 409 | 快照冲突或提交前 guard 拒绝；不自动重试。 |
| `IAM_GATEWAY_WRITE_UNKNOWN` | 503 | 提交、回执或提交后的状态无法确认；可能已生效，不补偿或重放。 |

内置 SQLite adapter 实现该契约，并有本地合成测试；目标平台对应版本的原子提交、权限与恢复专项和企业环境联调仍待验证。双键事务不包含其他进程的 IAM grant 授权事实；同步本地 guard 也不证明整个异步耐久写入期间授权不变。后置检查拒绝仅阻止发布旧上下文结果，不代表可撤回提交。清除保持原有允许未登录调用的策略，但仍受联合能力和记录状态限制。旧客户端及同权代码混用不享有本协议保证。

已确认的网关提交使该 provider 提交前的状态读取失效。提交后使用新的读取核对当前状态；保存还核对写入代际和会话身份，迟到的旧读取不得覆盖新结果。确认读取的等待上限为 10 秒，超时或无法确认返回 `IAM_GATEWAY_WRITE_UNKNOWN`，不撤销已提交数据。当前操作返回未知结果后，不再展示此前的网关摘要，模型调用可能因此中断，直至状态重新读取成功。核对结果是读取时的快照，不能阻止另一进程随后修改；网关事务与 IAM grant 也不是同一跨进程原子事务。此上限不包括提交前的各个存储阶段，也不保证同步系统调用可以中断。

网关保存按固定阶段输出可选 debug 日志，只包含阶段名和累计耗时，不含 Key、账号、地址或异常原文；能否查看取决于宿主日志配置。界面对保存请求及响应读取使用有界等待，结果未知时在当前页面会话内禁止重复保存与清除。页面重载会丢失该内存屏障，不能证明 Host 中的旧请求已经停止。

### 会话读取与同步

会话使用的 issuer 来自明确配置或本实例已验证的 metadata，不来自旧 grant 自证。操作在异步边界前捕获固定上下文，之后同步复查；锁内不获取 metadata/JWKS。恢复旧有效会话不为补齐未知上下文而新增网络请求。

登录 URL 生成、换码、回调写入/清理与刷新关键边界复核 provider 实例及声明；无需刷新的令牌在采用 grant 前也复查 provider 身份。共享同步在读取前后复查 provider 与本地操作，provider 失效或被替换时只丢弃本次仍持有的旧身份，不覆盖新会话。

同 provider 并发同步使用本地采纳版本与缓存身份快照保护结果。确认空记录也推进版本；旧读取及旧错误不能覆盖较新同步已采纳的身份或空状态。仅启动另一次读取不使先完成的有效读取失效，避免慢存储被轮询持续饿死；该版本不是持久存储版本或跨进程顺序屏障。

`getView()` 与 `getPrincipal()` 本身只读缓存，不进行实时 provider 查询，不构成即时撤权屏障。检查不能撤回 provider 在 mutator 返回后才发生的提交或迟到写入；生命周期协调与可靠提交确认仍是后端和受信组合的责任。

### 登录与回调清理

> 仓库评审依据为 CORP-DSH-DESIGN-002；该整仓材料不随安装包分发。本节说明包内实际登录与回调行为，不依赖包外链接。

Host 为登录尝试生成 state、nonce 和 PKCE S256；授权码只兑换一次。ID Token 校验签名（RS256/PS256/ES256）、issuer、audience/azp、nonce 与有效期等条件，拒绝 `none`/HS*；JWKS 未命中 `kid` 时重新获取一次。

`iat` 晚于本机时钟的容差为 300 秒（`src/service-helpers.mjs` 的 `ID_TOKEN_ISSUED_AT_SKEW_SECONDS`，对应 `verifyIdToken` 的 `issuedAtSkewSeconds`）；`nbf` 晚于本机时钟的容差与 `exp` 的过期宽限保持 60 秒（`ID_TOKEN_CLOCK_SKEW_SECONDS`，对应 `skewSeconds`）。登录回调与刷新换票共用这两个常量。仓库内 IAM 确认函（`docs/collaboration/iam-confirmation-letter.md` §4.5.2，不随安装包分发）记录的实测样例中，企业 IAM 签发的 `nbf` 早于 `iat` 300 秒，为时钟滞后的终端预留了该窗口；在该签发规则下，未做时间同步的终端慢几分钟时登录仍然成立。该规则来自样例记录而非签发契约：签发方的 `nbf` 若不回拨，滞后超过 60 秒的终端仍以 `IAM_ID_TOKEN_NOT_BEFORE` 拒绝，并看到同样的校时指引。`nbf` 是签发方的生效时间，不提前接受；过期同样不放宽，`exp` 早于本机时钟满 60 秒即拒绝，刷新换票收到这样的 ID Token 时不采纳、不提交会话。

`iat` 与 `exp` 必须存在且为数值，`nbf` 可省略、存在时必须为数值，否则与越出窗口一样以 `IAM_ID_TOKEN_ISSUED_AT`、`IAM_ID_TOKEN_NOT_BEFORE` 或 `IAM_ID_TOKEN_EXPIRED` 拒绝，三个码均登记在错误契约中（HTTP 401）。两条路径对外公布的原因不同。登录回调不写入会话，视图的 `error` 保留该时间错误码，回调页与工作台据此把校准本机时间作为排查的第一步，而不是确定诊断。刷新换票不采纳、不提交会话，视图与模型调用看到的是 `IAM_REAUTH_REQUIRED`，具体时间错误码只记录在续期日志 `refresh-failed` 行的 `causeCode` 中，排障时查该日志而不是界面。窗口只作用于时间声明，不放宽签名、`nonce` 与 PKCE 的绑定。

回调写 grant 的锁内 mutator 同步复查本进程 attempt、代际与到期状态，失效时抛错而非把未写入当成功。新 grant 带随机 32 字节 canonical base64url `sessionInstanceId`，刷新保持该标识不变；它只用于记录匹配，不是认证凭据。

失败或取消后的回调清理只针对该回调记住的 store、会话标识及固定上下文。匹配时写 `{version: 1, type: 'heluo-iam-session-tombstone'}` 的固定逻辑墓碑（`kind: grant`），读取将严格匹配的墓碑视为空，新登录可以覆盖；物理记录仍存在。缺少 `sessionInstanceId` 的旧会话不被采用。坏记录、无标识、异常提交或回执不符均不能报告清理成功；远端只尽力撤销该回调自己的 refresh token。

### 刷新防重放

1. 读取并校验会话，锁外获取当前 metadata，精确比较旧 grant issuer 与该 metadata issuer；匹配后才取 JWKS 及 claim，不能借刷新响应改绑到另一 issuer。
2. 同一 grant 的短事务内复查完整记录，写入随机唯一 `refreshOperation={version,state:'pending',id,base}`；`base` 绑定原记录。只有提交回执得到确认才发送请求。
3. 在锁外发送一次刷新并校验响应。缺少新 refresh token、返回原 refresh token 或响应结果不确定时，不推测旧 token 可以复用。
4. 第二次短事务比较完整 pending 记录及操作标记，提交新 grant 和同操作 `complete` 标记；不能让迟到刷新覆盖另一登录。

同进程且 provider、issuer 上下文匹配的调用共用刷新 promise。其他参与者在原等待窗口内核验操作标记、会话身份和令牌变化。后台失败保留同一未到期会话的 `ready` 展示和原凭据。`invalid_grant`、网络不确定、校验或提交失败沿用 `pending` 门禁，停止令牌消费和刷新重放。若 `complete` 已提交但回复丢失，其他实例仍可能取得匹配结果。轮换响应缺少新 refresh token 的期限时，由 IAM 在下次刷新时判断其有效性。

后台续期收到完整的 HTTP `401` 且响应为 `invalid_client`、空内容或非标准错误时，拥有者可在原绑定下对完整的 `pending` 记录作条件提交，写入同操作的 `rejected` 标记。该提交保留两枚令牌及原到期时间，停止使用该刷新令牌。访问令牌在原有效期内仍需通过既有会话绑定与鉴权。提交未知时沿用 `pending` 门禁。

原生直连传输确认连接在 `connect` 阶段被拒绝时，刷新拥有者可在短事务内比较完整 pending 记录，恢复原 grant 并核对提交结果。等待者只接受与已观察到的操作基线完整匹配的原记录。Host 保留退避，仍在有效期的访问令牌可继续通过鉴权。访问令牌已过期时暂停调用，刷新令牌已过期时停止续期。其他传输故障和注入 fetch 的异常不作为未发送证明。

旧 grant 含 `resource` 而刷新结果删除该字段时，完整会话身份不一致，等待者和桥接拒绝本次结果；不复制旧 `resource`，也不自动迁移。

配置 Host 桥接时，Host 先核验 issuer 信任上下文并解析令牌，CLI 回读合法、未过期且无退出 pending 的当前会话，只输出与 Host 响应一致的 access token。缺少 `sessionInstanceId` 的会话不被采用。结果未确认、操作或会话不匹配时拒绝；不为桥接补齐标识或迁移存储。同权进程仍可直接写入底层存储。

等待阶段采用单调时钟的 5 秒截止；只对无副作用的读取竞速超时，底层 I/O 不会被取消。首次读取、claim/写入、事件循环阻塞及退出自身 I/O 不在这一总等待界限内。迟到读取结果不能更新该次等待的视图。

Host 在运行期间按较早的已知令牌期限调度续期，并在退出或卸载时取消计时。前置元数据或 JWKS 网络检查不可达、且尚未尝试写入 pending 时，仍有效的会话保持不变，Host 在期限内退避重试。claim 写锁超时且回调尚未进入时，使该次回调失效，并对未变的可刷新会话按同一退避策略重试；本次调用仍返回 `IAM_REAUTH_REQUIRED`。超时时回调已进入，或提交结果未知时，失败关闭；请求已发送或结果不确定时不得重试原 refresh token。停止 Host、设备休眠或断网超过刷新令牌期限后，须重新登录。普通 `/view` 对无标记、可刷新的过期会话仍可触发后台刷新，使用 30 秒退避。

读取本 Host 自己正在执行的 pending 时，最多等待 5 秒取得结果。尚无已采用的有效授权时，观察到其他 Host 的 pending 进入 error。Host 在首次观察时固定受信 `iam-atomic-store` 作用域，只在同一作用域的 5 秒窗口内核验匹配回执或恢复原记录。读锁恢复时发现 pending 会启动后台只读观察，面板可共享这次读取。窗口内再次遇到 `CRED_LOCK_TIMEOUT` 时按剩余时间退避，沿用原截止时间。存储信任、操作身份、会话或客户端认证绑定变化，以及观察到期、其他错误、退出、卸载及新登录都会终止该恢复。确认对端未发送请求且读回原授权时恢复原续期安排，原时间已到则用续期退避安排重试。恢复后的模型调用仍须独立通过有效网关凭据和会话绑定核验。

未知版本、状态或损坏操作标记拒绝使用。无刷新操作标记且带 `sessionInstanceId` 的有效 grant 可由遵守协议的进程在事务内声明刷新；旧客户端混跑不享有这些保证。

### 退出与卸载

显式退出先使本实例登录尝试失效。对受信存储，退出核验发行者并在同记录锁内核对完整 grant 快照，写入 `signOutOperation` pending。issuer 已核验、撤销端点仍待发现时，先持久化绑定发现来源的退出意图，再在锁外查询 Discovery，条件绑定解析出的撤销端点。发现失败保留同一待确认操作。冷启动缺少已核验 issuer 时，先建立发行者信任，才能封存记录。

默认 D1 在锁外以 `GET <revocationEndpoint>?access_token=…` 撤销访问令牌，`result=true` 或 `result=false` 且 `errcode=2002` 记为 ok。显式 RFC 7009 先确认持久退出绑定，再取得原授权的客户端认证，优先撤销刷新令牌。明确拒绝记为 failed，超时、5xx 或无法解析时记为 unknown。撤销确认后，只有短事务内核对到同一 pending 才写入逻辑墓碑。确认为无撤销端点时，可完成本地清理并记为 skipped。撤销 HTTP 请求最多 5 秒。

未验证 provider 的退出不修改持久记录、不发撤销请求，只清运行时会话并报告 `IAM_CREDENTIALS_CLEAR_FAILED`、`revocation: 'unknown'`；重启仍可能恢复。存储异常、mutator 未执行、提交/回执不确定均不报告成功。已写入 pending 后，撤销失败、结果未知或进程中断会保留该状态；不重发旧令牌、不返回旧令牌，也不报告本地清理完成。撤销成功响应不证明当前授权及所有刷新后代被撤销。用户侧结果与边界见[退出说明](<user-guide.md#退出的结果与边界>)。

退出与同一 Host 已发出的轮换重叠时，立即关闭本地令牌发布和使用，至多等待其结果 5 秒。轮换结果通过原授权校验后，仅向该次退出提供。退出在受信存储中匹配原刷新操作并将它转换为退出 pending，再撤销新的访问令牌。其他 Host 所有的 pending、超时、响应未知以及替换会话均不能授权该转换。

`dispose()` 停止订阅、attempt 和内存状态，保留持久 grant 与网关 Key，不执行撤销。Cordis 对普通函数插件的返回值不提供这里需要的生命周期托管；插件通过 `ctx.effect` 显式拥有 service、`ctx.iam` 注册与 webServer fiber 的释放。

### Client 请求顺序

账户页的本地代际使先前请求响应失效，退出时隐藏旧视图，并拒绝操作前及操作中的迟到轮询；非 2xx 返回视图和网络未知分别展示。发起新的企业登录的入口由桌面壳承载：工作区界面把登录入口导航到壳路由 `/__heluo_desktop_iam__/sign-in`，`POST /api/forge-iam/sign-in` 只由桌面壳发出。同页防重，不自动取消或重试。取消/退出释放本页防重，旧请求的收尾不能解锁新请求。

这些规则不能撤回已发送请求或重排 Host。旧登录可能在退出后才被处理，随后页面显示登录中状态；恢复按钮只恢复可操作性。同一页面的组件共享事件流和回退轮询，并各自检查会话代际；跨入口/标签/实例意图排序与条件取消均不在此保证内。onboarding 遮罩显式接收 pointer events，完成屏不因重复 ready 轮询倒退。

### 用户自助复制

“复制脱敏诊断”是设置账户页的复制入口，采用浏览器 `clipboard.writeText`，只由用户点击触发。[MDN 接口说明](<https://developer.mozilla.org/en-US/docs/Web/API/Clipboard/writeText>)（2026-11-02 核对）要求安全上下文及允许写入；本插件不申请额外扩展权限、不绕过浏览器拒绝。

诊断从点击时已取得的页面状态作固定白名单投影；不展开或序列化原始 view。只输出有限枚举、严格布尔值、数量及固定白名单错误码，未知值保持 unknown/null，不把缺失状态当成未登录或未配置。诊断版本是本地格式版本，不是包或宿主版本；不导出主体、配置值、URL、期限、设备标签、异常原文或输入草稿。

复制不会额外请求 Host、读取剪贴板或发起遥测/下载，也不会暂停既有轮询。API 不可用、同步异常或权限拒绝均显示通用提示，不输出异常内容，不自动重试。复制中的同步 guard 防止同页重复发送；退出、取消、新登录及卸载使旧提示失效。已发出的浏览器 I/O 不能撤回，不清空用户剪贴板，不承诺跨组件或外部应用的剪贴板顺序。真实浏览器权限、原生剪贴板和双端 WebView 仍需另测。

诊断 JSON 的固定字段如下；任何新字段均需显式评审，不能透传 Host 扩展字段。

| 字段 | 内容与未知值 |
|---|---|
| `format` / `version` | 固定 `forge-iam-diagnostic` / `1`；不是包版本 |
| `pagePhase` | `loading`、`ready`、`error`；其他为 `unknown` |
| `iamState` | 页面支持的 IAM 状态枚举；其他为 `unknown` |
| `configured` / `signedIn` | 严格布尔值；缺失或其他类型为 `null` |
| `exclusive` | `ok`、`not-ok`、`unknown`；不复制原因原文 |
| `gatewayState` | 页面支持的网关状态枚举；其他为 `unknown` |
| `errorCode` | 固定代码白名单；无错误为 `null`，其他为 `unknown` |
| `missingConfigCount` | 缺失配置数组的长度；非数组为 `null`，不复制数组内容 |

## 本地开发与验证

需要完整体验模拟登录和模型对话时，参见[本地 mock 用户流程测试](<local-mock-testing.md>)。

以下命令在完整源码仓库根目录执行。测试、mock 脚本和仓库工具链声明不随安装包分发；不能在只有本包制品时照搬这些路径。使用仓库声明的 Node/pnpm 版本，不以本机默认版本替代。

```sh
# IAM 包的离线用例，按文件通配运行
node --test "packages/forge-core-iam/test/*.test.mjs"

# 聚焦仿 OIDC 登录、刷新、撤销
node --test packages/forge-core-iam/test/login.test.mjs

# 仓库检查
pnpm check
git diff --check

# 启动本地仿 OIDC；在另一个终端执行，Ctrl+C 停止
DSH_WEB_ORIGIN=http://127.0.0.1:<dsh-port> node packages/forge-core-iam/scripts/mock-oidc.mjs
```

最后一条命令中的 `<dsh-port>` 先替换为实际测试端口。脚本打印端点配置；它只启动模拟身份提供方，不改变凭据存储，也不改变门禁判定——能否登录取决于该 profile 的存储是否已通过受信联合存储校验。不要使用真实身份、Key 或企业凭据。协议用例通过受信测试代码注入合成 provider/verifier；不要把测试注入搬进产品配置。

本地模拟配置形态如下，端口使用占位值。JSON 只说明配置字段，不证明真实 IAM 登录或环境准入：

```json
{
  "issuer": "http://127.0.0.1:<mock-port>",
  "authorizationEndpoint": "http://127.0.0.1:<mock-port>/authorize",
  "tokenEndpoint": "http://127.0.0.1:<mock-port>/token",
  "jwksUri": "http://127.0.0.1:<mock-port>/jwks",
  "revocationEndpoint": "http://127.0.0.1:<mock-port>/revoke",
  "clientId": "dsh-desktop",
  "redirectUri": "http://127.0.0.1:<dsh-port>/iam/callback"
}
```

不把本地 HTTP 或 mock 端点用于生产。纯算法、组件 mock、内存 provider 与文件锁子进程夹具仅证明其受控输入和时序。账户恢复也有真实 service 加内存 provider 的受控请求交付验证，但不证明真实宿主调度。历史探针、源码检查与包体检查均不能替代当前双端、GUI、生产存储或真实 IAM/UAG 联调；具体执行结果与状态摘要在源码仓库的设计索引维护，不随包复制测试计数。

## 默认模型判定与写入结果

Host 已接入严格只读编排：可选绑定 llm 与 agentDefaultModel，在 IAM 就绪、网关状态变更和 llm/adapters-updated 时合并观察。defaultModel 为空时不注册模型注入，也不调用私有 SDK getter；缺 SDK、不满足 ready、凭据不匹配或选择无法证明时保守返回。该观察只调用 listProviders/currentSelection，不读 saveSelection 属性、不发模型请求、不做额外 discovery。企业模型运行时的独立观察也不写宿主设置；所有现有选择和 reasoningEffort 均保留。

`reconcileDefaultModel()` 仅为本包 Host 协调方法，不是 DSH 新增 SDK API 或 Remote/HTTP 接口。返回冻结的 `{ mode: 'read-only', written: false, verified: false, reason }`；reason 为固定代码，不带主体、原始选择、Key、令牌或 SDK 异常。结果没有放行含义，不证明目标模型存在、凭据有效、当前人员/用途或服务端权限。

工厂的私有 `getModelSelectionServices()` 同步提供 `{ llm, agentDefaultModel }` 或缺失。同一注入作用域必须返回同一个 binding 对象，并固定这两个实例；解绑返回缺失，再绑定使用新对象，即使复用同一 SDK 实例也不能复用旧作用域。标准 apply 已管理这一约定。该接缝只提供读取依赖，不接保存器或写能力。

观察复查认证代际、grant/credentials/SDK 与注入作用域身份；网关变更开始即使旧观察失效。单飞与一个待执行位合并外部触发，自身强制网关读取不形成反馈循环。getView/getPrincipal 本身不启动观察；模型失败不进入 OIDC 成功回调的 grant 清理或撤销分支。解绑与卸载清理监听器，旧结果不得发布为新上下文结果。观察可能发起或复用既有 gatewayLoading，退出也可能等待同一 provider I/O；这不是超时、取消或退出总耗时保证。

`evaluateModelGate` 与 `applyModelSelection` 仍是独立的纯判定加可注入写入器适配。Host 不把假设切换目标交给保存器；记录式 sink 的成功路径不是当前真实模型切换，input.selection.explicit 也不是 SDK 原生字段。

`applyModelSelection` 的 `written` 是三态，调用方应严格区分：

| written | verified | 含义 |
|---|---|---|
| `false` | `false` | 没有调用写入器；被门禁、保留规则或不可证明的当前选择阻止。 |
| `null` | `false` | 已调用写入器但调用抛错；提交结果未知，可能已经修改，保留 attempted，不补偿或自动重试。 |
| `true` | `false` | 写入调用返回；未提供回读、回读失败或不一致，不能证明实际持久修改。 |
| `true` | `true` | 调用返回且本次回读与目标一致；只证明这一观察，不证明排他、持久提交或是本次调用造成。 |

为兼容现有原因码，`selection-write-failed` 仍表示写入调用报错，不表示设置必然未变。 调用方应使用 `written === false` 判断未调用，不能用 `!written` 将 `null` 误当作可安全重试的未写入。SDK 异常与不一致回读的原文不进入 notes；结果对象仍含调用方模型标识，不能未经筛选当作脱敏诊断导出。

SDK 的 `currentSelection()` 声明始终返回 provider/model 对象，没有 explicit 或已定义的空态；`saveSelection(next)` 完整覆盖选择，省略 reasoningEffort 会清除该设置。保存按提交顺序排队，没有比较快照、同步 guard 或取消接口；无配置 editor 时，调用可能未改设置但正常返回。因此不能将 null/undefined、双方空串或 provider 暂时未注册直接解释为“用户没有显式选择”，也不能承诺写前检查能撤回已排队的保存。后台观察保留宿主选择。首次完成向导时使用带修订号的 `settings.update`。

### 新对话默认模型只读观察

企业补丁禁用官方模型后，空白对话仍可能继承官方默认值。首次完成向导时，`POST /api/forge-iam/models/preference/finish` 核验账号、凭证和已保存的模型，调用 `initializeHostDefaultModel`。它检查 `agent-default-model` 的用户层，仅在没有用户设置且仍继承官方模型时按修订号写入，并回读确认。冲突时不盲目重试。

企业模型运行时在目录就绪或启用集保存后调用 `src/host-default-model.mjs` 只读观察，保留既有 `syncDefaultModel()` 接口与结果字段：

- 当前选择无论可用与否都不会被修改，也不读取 `saveSelection` 属性。`currentSelection()` 读不出、返回异步值或 `listModels` 抛错时按未知处理。
- 观察采用单飞，进行中再次触发只补跑一次；会话或模型上下文失效时不采纳旧结果。
- `modelAccess.hostDefaultModel` 保留固定结果代码：`kept` 表示选择未被更改，不证明模型可用；`no-target`、`unsupported`、`unknown`、`stale`、`failed` 表示无法完成观察的不同原因。仅向导完成请求的顶层 `hostDefaultModel` 会返回 `aligned`，表示写入后已回读确认。结果不含选择原文、主体或 SDK 异常。
- `modelAccess.defaultModelId` 是企业目录启用集的首选项，不是宿主新对话默认模型。首次同步可自动启用目录中的一个模型。此后刷新目录不会切换对话模型。

## 会话续期诊断

自动续期和面板同步遇到 SQLite 首次读锁 `CRED_LOCK_TIMEOUT` 时，Host 暂停令牌消费并安排一次 1 秒后的凭据重读。面板轮询共享该重试，持续锁争用时每次失败后继续退避。读回同一绑定中的有效授权后，Host 发布授权、状态和错误码，账号页与服务会话据此恢复。迟到的计时器读锁错误将到期时间交给当前的同一授权重读，包括正在观察 `pending` 的读取。若确认请求未发送且原授权已还原，Host 保留原续期时间，到期后的退避受剩余刷新有效期限制。网关摘要独立核验，普通账号切换等待摘要返回后再次校验当前会话的凭据库和客户端认证绑定。所有 `pending` 等待均固定原子信任绑定及观察截止时间，换绑后旧等待失败关闭。读取后的 claim、Token 端点和提交继续遵守防重放协议。

仅配置 Discovery 的冷启动在解析 issuer 时遇到网络不可达、超时、HTTP 408/429/5xx 或非法响应，Host 不丢弃已保存授权，也不把它判成上下文不匹配，而是发布 `unreachable` + `IAM_CREDENTIALS_UNAVAILABLE` 的可重试恢复态，记录一条 `store-sync`（`stage=discovery`、`reason=discovery-unreachable`、`delayMs`、`causeCode`），按 5 秒起、翻倍、上限 30 秒的延迟重新拉取 Discovery；拉取成功后记录 `reason=discovery-recovered` 并恢复会话。此期间的普通同步与面板轮询不重复探测 Discovery，直接沿用恢复态。文档 issuer 不匹配、文档不符合配置契约或其它不可重试的 HTTP 状态属于永久失败，仍按 `IAM_GRANT_CONTEXT_MISMATCH` 失败关闭且本进程内不再探测。

Host 将授权码换票失败和会话续期事件写入 `$DSH_HOME/logs/forge-iam-session-renewal.jsonl`。`DSH_HOME` 为空时使用 `~/.dsh/logs/forge-iam-session-renewal.jsonl`。按故障时间查找对应记录，使用 `hostId` 区分插件运行实例，使用 `renewalId` 关联同一实例的后台计时器与刷新尝试。每条记录包含 UTC 时间和插件版本，到期时间和计时器截止时间使用 Unix 毫秒值。

每个日志目录保留 1 MiB 活跃文件和一份 1 MiB 的 `.1` 归档，写入时清理已超限的旧文件。共享实际目录的 Host 使用同名 `.lock.sqlite` 空文件串行执行大小检查、轮转和追加。目录重定向使用实际目录的同一把锁，进程退出由操作系统释放该锁。每进程每路径最多积压 128 条待写事件，包含正在写入的一条。争用锁最多等待 250 毫秒，锁等待超时、队列满或 I/O 失败时舍弃对应事件并发出固定告警。日志队列独立于续期和卸载。

| 事件 | 排查内容 |
|---|---|
| `host-start`、`host-stop`、`binding-changed`、`session-state`、`store-sync` | 插件装卸、凭据与原子存储绑定、会话状态、读库与跨 Host 轮换观察 |
| `code-exchange-failed` | 授权码换票的 Token 端点 HTTP 错误与请求认证方式 |
| `renewal-scheduled`、`renewal-fired`、`renewal-blocked`、`renewal-cancelled`、`renewal-failed` | 计划时间、实际触发延迟、退避以及跳过、取消或失败原因 |
| `refresh-stage`、`refresh-retry`、`refresh-failed`、`refresh-committed`、`refresh-adopted` | 凭据读取、Discovery/JWKS、刷新占位、Token 请求与校验、条件提交、同一会话的已确认轮换 |

`refresh-failed` 的 `code` 表示 Host 对调用方返回的错误分类，`causeCode` 记录已登记的内部错误。换票和刷新收到 Token 端点错误响应时，失败记录包含 `httpStatus` 和实际采用的 `clientAuthMethod`。标准 OAuth 错误在同一条记录中写入 `oauthError`。HTTP 401 缺少标准错误码时，同一条记录的 `oauthErrorResponse` 取值为 `empty`、`nonstandard` 或 `unreadable`。

`clientAuthMethod=none` 表示请求未发送客户端认证。`oauthError=invalid_client` 表示服务端拒绝客户端认证，`refresh-failed` 上的 `oauthError=invalid_grant` 表示服务端拒绝刷新授权。空或非标准响应的拒绝原因由 IAM 登记和服务端记录确认。 [RFC 6749 §5.2](https://www.rfc-editor.org/rfc/rfc6749.html#section-5.2)

`timedOut` 表示观察到本地请求超时，`requestUnsent` 表示传输层已确认请求未送出。`refresh-committed` 在存储确认新令牌后记录，可用新的到期时间核对授权是否延长。日志字段使用白名单，排除凭据、账号标识、地址、请求和响应原文及异常堆栈。日志写入失败时 Host 发出固定告警。

## 限制与生产门禁

**现行限制**：

- IAM 单记录事务依赖所有参与者遵守协议，且同记录跨进程排他与提交确认可靠；provider 迟到提交无法靠回读自证已消除。此事务不提供网关两键或会话整体线性一致性，网关另受独立联合能力门禁约束。
- 默认组合经 `iam-atomic-store` 绑定 verifier；未知 provider 上旧有效 grant 仍可 ready/读取，退出保留持久记录。存储门禁不能抵御同权 JS 直接写存储。
- 旧 V1 不携带 discovery 来源，不能从旧记录自己取得可信 issuer。显式 issuer 模式启动不联网；discovery-only 模式在恢复已保存会话前解析一次 Discovery 文档（仅遇到可重试的瞬时失败时按退避自动重新拉取，永久失败不重试），无明确 issuer pin 且本实例尚未取得已验证 metadata 上下文时，拒绝恢复身份、返回 AT 或采用其主体保存网关 Key，保留持久记录。公共 V1 会话需具备 `sessionInstanceId` 且匹配可信 issuer 上下文；缺少标识时拒绝采用，不自动补齐或迁移。只配 discovery 的新登录仍是有效配置，本实例取得可信 metadata 后可按其固定上下文处理会话。
- [只读模型采样](<../src/model-selection-host.mjs>)已接入 Host 生命周期，本身不保存设置或授予模型/工具执行权限。独立的[判定与记录式适配](<../src/model-gate.mjs>)覆盖显式选择、未知写入和回读缺口；企业模型运行时的默认模型观察同样只读，条件和限制见前文。
- 本地模型执行门禁与网关消费方已接入；真实企业授权和工具执行入口仍须分别核验。前端隐藏、Key 保存、ownerSubject 匹配及旧引用保留均不能证明实际调用已安全隔离；个人 A/B 授权路线及服务端归属校验未完成。
- 自动迁移旧凭据存储、Client Remote/watch 与凭据探测未实现；真实 GUI/浏览器调度、跨入口顺序、Windows/麒麟平台及真实 IAM/UAG 路径缺少完整验证。界面文案仍为中文，locale 元数据不等于界面全量本地化。

**生产开放前必须另行满足**：IAM 支持且落地的客户端认证与 secret 下发/存储/轮换/吊销；经审核并验证的目标平台存储、原子排他及提交语义；真实执行入口的身份/用途/授权检查与无官方或旧引用绕行；五分钟撤权、当前授权及刷新后代撤销的正式契约和联调；目标双端、GUI 与组合验收，以及责任方批准。现行代码和本地测试不能替代这些门禁。

仓库详细设计、外部契约、回函与设计索引是扩展评审材料，不随本包分发；安装包使用不依赖这些材料，但生产准入必须由对应权威证据判断。


## 可配置网关与动态模型目录

`managedModels` 仅接受可选的 `{baseURL}` 作为预填地址，不接受 Key、静态模型清单、协议或任意头。企业账号页将 `baseURL` 与个人访问凭证一并送至原凭证 PUT 路由；V2 元数据新增可选 `baseURL`，与 Key 在现有联合 CAS 中提交，不迁移旧记录。Key 按不透明字符串处理：页面和 HTTP 路由去除首尾空白并要求非空，不按固定前缀校验；持久化受凭据 provider 的约束，有效性由网关判断。发送前还按传输层的实际规则校验（fetch/Headers 要求 ByteString，实测拒 CR/LF、NUL、DEL、其余控制字符及高于 Latin-1 的字符，放行 TAB 与 Latin-1）：超出的值按 `ENTERPRISE_GATEWAY_CREDENTIAL_UNSENDABLE` 确定性拒绝，不进入传输层，错误体与日志不回显原文。企业网关对这些字符值的接受度未验证，此项是传输层本地约束，不构成网关兼容性结论。Key 原文不进入视图、日志或错误响应。

同源 `GET /api/forge-iam/models` 在既有 Connection 认证后调用 Host 的 `refreshGatewayModels()`；返回 `{models,view}` 或精确错误码。该入口是用户主动刷新，直接发起一次目录同步。`modelAccess` 提供目录 `state`、`error`、`stale`、`retryAt`、`syncedAt`、`models` 及已保存地址；`stale` 表示列表仍是上次成功目录、此后的目录刷新未成功，`retryAt` 是下一次自动重试时间（不可重试的失败为空），`syncedAt` 是最近一次成功时间。它不是网关授权证明：调用仍按 `permit()` 与启用集合裁决。`resolveGatewayConnection()` 仅供 Host 返回绑定的地址、Key 与代际：内存无 grant 时先调用 `resolveToken()`，之后核对会话可继续、Key owner 与生命周期，异步读取后再次复查；该接口不返回访问令牌。模型运行时另按请求解析当前访问令牌，并按路线 B 放入 `X-IAM-Token`。

[模型运行时](<../src/managed-models.mjs>)通过公开 `llm.registerAdapter` 注册单一企业路由，通过 `llm/stream` 阻断其他提供方和本机未启用的模型。目录请求带宿主 `attributionHeaders()`，只请求 `${baseURL}/models`，禁用重定向、限制响应大小与数量、去重校验 ID；例如 `baseURL` 为 `https://gateway.corp.example/v1` 时，请求路径为 `/v1/models`。Host 先从当前账号本机记录和同一网关上次成功目录还原已启用模型，再请求目录。目录在途或失败时保留已装配的适配器，目录错误在设置页单独提示，最近一次成功目录标记 `stale`。连接、超时、限流等可重试错误按 2/5/15/30/60 秒退避。目录返回 `401` 或 `403` 时仍独立执行推理鉴权，调用使用当前网关连接、IAM 令牌、凭据归属及启用校验。身份或网关变化、显式退出会清空目录。准备阶段的调用复查配置代际；已启动的流在同主体且授权仍有效时，不因保存 Key、停用或切换模型而中止。主体、会话或凭据授权丢失以及显式退出会中止本地流；迟到目录和内容不交付。展示用目录不随访问令牌过期清空：同一主体与网关下保留列表并以 `stale` 标注，新请求在原会话仍可续期时最多等待现有 IAM 单飞 5 秒，之后重新检查会话实例、当前访问令牌、Key 归属及启用校验。显式退出或授权会话切换使等待中的旧请求失效。传输复用宿主公开 `PiAiAdapter` 与 SDK OpenAI-compatible 协议，不自写流协议。目录条目按网关声明解释：`capabilities` 的上下文长度、最大输出、输入模态与流式能力按声明值采用，用户覆盖优先；`compliance` 的合规等级与部署区域只用于界面展示、不参与授权判定；声明 `streaming: false` 的模型不进入可选集合。契约只固定这些语义，未固定 JSON 字段名，因此解析器接受一组已记录的别名（如 `context_length`/`contextWindow`、`max_output_tokens`/`maxTokens`、`input_modalities`/`modalities`），字段名以网关书面确认为准。未声明或声明不可用（非正整数、超过网关容量解析上限、含未知模态）时按缺失处理，回落 `min(256000, maxContextWindow)` 上下文窗口（`maxContextWindow` 来自企业配置 SSOT `plugin.iam.maxContextWindow`，缺省 `256000`）、`32000`（`32K`）最大输出（若 `contextWindow` 过小则在可解范围内钳位）与纯文本输入，不因此判目录非法；缺失或重复模型 ID 仍按目录非法 fail closed。

宿主公共模块经 `loader.import` 读取；能力缺失关闭模型入口。企业补丁同时关闭 `llm-pi-ai` 与 `ui-settings-models`，不创建其可写 namespace；IAM Standard Schema 不提供 volatile 配置字段，通用设置写接口不能添加自由提供方。用户对网关的修改统一走账号页及受信凭据事务；完成向导后可在对话中手动切换模型。`IAM_LOGIN_REQUIRED` 与网关凭证拒绝、403、目录异常分别展示；不使用原生 `AUTH` 表示退出。绑定恢复与建连恢复共用一次重试预算。只有直接发往已绑定推理端点的首次 POST 在 `connect` 阶段明确被 `ECONNREFUSED` 拒绝时，才允许按建连失败重试。等待 200 毫秒后重新检查取消和准入，再由 SDK 解析凭据。推理拒绝自动跟随重定向，HTTP 错误和派发状态不明的传输故障均禁止建连重试。

插件将企业模型调用失败和目录同步期间的适配器初始化异常写入 `$DSH_HOME/logs/forge-iam-model-failures.jsonl`，未设置 `DSH_HOME` 时使用 `~/.dsh/logs/forge-iam-model-failures.jsonl`。记录包含固定文案、已登记错误码、时间、阶段以及调用所带 provider、model 和可选 session ID 的 SHA-256 摘要。日志排除异常原文、堆栈、请求内容和凭据。插件本地门禁拒绝标为 `local`，无法判断是否派发时标为 `unknown`。适配器初始化异常标为 `adapter-initialization`，用白名单区分模块缺失、常见程序异常和其他初始化失败。推理诊断还可记录 `transport`，提供派发阶段、白名单网络码、HTTP 状态、限长后的 `Retry-After` 毫秒值、是否已有输出和是否计划重试。目录同步独立报告网关结果，已装配且配置仍匹配的模型可以继续通过鉴权调用。日志写入失败时发出固定警告，调用与目录结果照常返回。本地日志由使用者清理，不替代审计或宿主调试视图。摘要可能被用于猜测常见标识，分享日志前应评估其敏感性。

访问令牌已过期时，新调用的续期等待最多 5 秒。即使首次读库未返回，等待者也可接收本 Host 已完成的同一登录轮换通知，或在预算内独立读回另一 Host 的已提交结果。SDK 构造请求时只取本机令牌快照，仍有效的访问令牌无需等待尚未声明轮换的续期预检。发送前仍复核同一登录的持久 grant，重设 `X-IAM-Token`，同步本机授权截止时间，并检查网关绑定、启用模型、凭据归属及取消状态。未决轮换或会话替换阻止发送，HTTP 错误响应不会触发重放。持久记录复核后到服务器收包前仍可能轮换，最终准入由网关裁决。

正在接收已被网关接受的推理响应时，Host 在旧截止时间前为活跃流共享最多两次只读授权复核。复核确认同一登录、同一受信存储且基线匹配的持久轮换后，原 HTTP 流可继续到新期限。缺少有效后继、未决轮换、授权丢失或回读迟到时不延长本机授权。该路径不写入持久授权或模型配置，也不重新派发推理。双 Host 使用独立 SQLite 句柄共享同一凭据库的用例覆盖截止时间和拒绝场景，真实企业网关的在途断流行为待联调。

模型启用与参数覆盖分两层。**启用集合**决定可用性：`modelOptions` 的键即"已启用"，值为覆盖参数（可为空对象）。未启用的目录模型照旧出现在企业模型页，但 `listModels` 不返回它，`prepareCall`/`resolveModel`/`llm/stream` 都以 `ENTERPRISE_MODEL_NOT_ALLOWED` 拒绝，避免"能选不能用"。首跑（该 subject 从未保存过）自动启用目录第一个模型并尝试保存；管理员配置了 `defaultModel` 且网关仍提供时优先用它。显式保存空集合是合法状态，不会被打回默认值——区分"从未保存"与"保存为空"的是 `readModelSelection()` 返回的 `saved` 标志。

`PUT /api/forge-iam/models` 的请求体为 JSON 对象，接受可选的 `options` 和 `defaultModelId`。空对象沿用空启用集的既有语义。只传首选模型 ID 时，Host 在写锁内读取当前账号的最新记录，必要时启用目标模型，并保留其他模型、参数及手动声明。两个字段一起提交时，首选模型须包含在新集合中。显式首选项须是当前可选且支持流式的模型；无效请求返回 `400 IAM_REQUEST_INVALID`，已保存的配置保持原值。向导先用 `POST /api/forge-iam/models/preference` 提交 `defaultModelId` 和点击时的 `expectedBinding: { principal, baseURL, generation, sessionBinding }`。`sessionBinding` 来自 `IamView`，是当前登录代次的摘要。同一次登录内保持稳定，重新登录会产生新的摘要。Host 在签发一次性 `attemptId` 前核对当前绑定，发生变化时返回 `409 IAM_MODEL_CONTEXT_CHANGED`。写入请求携带已签发的票据，并在存储写锁内再次核对绑定。旧版客户端仍可直接提交启用集。

写入回执丢失时，向导用 `POST /api/forge-iam/models/preference/check` 核对本次票据。宿主可以关闭尚未受理的票据，迟到的写入随即被拒绝。正在处理的请求保持待定；已确认未写入时用户可重新选择；已落盘时还要核对当前目录中的启用与流式能力。`GET /api/forge-iam/models/preference` 单独读取当前绑定的持久首选项及 Host 视图。

**持久化**在宿主侧凭证记录的独立键 `heluo-iam/model-selection`（`createModelSelectionStore`，`grant` 类载荷，保存 subject、模型 ID、覆盖参数与手动声明，不含凭据）。模型设置按当前会话读取持久记录并核对账号。跨 Host 换绑或同主体重新登录会让原请求失效。写入前固定登录身份和存储绑定，并在 SQLite 写入锁内回读会话，确认仍属该次登录。该记录不参与网关凭证的联合事务，同一会话的并发写入由最后一次确认提交决定。模型配置或手动声明写入失败时，本次变更可在当前运行时生效并返回 `persisted: false`，面板提示持久化失败；刷新目录或重启可能恢复旧配置。一次同步先用本机记录还原手动声明与启用集，再请求网关目录，因此目录被拒或不可达时面板仍显示已保存的条目；提交的启用集与手动列表是整条记录的替换，写入前必须先成功读取记录，存储读取失败抛 `IAM_MODEL_SELECTION_UNREADABLE`（`USER_CODE_BY_INTERNAL` 映射为 `ENTERPRISE_CREDENTIAL_STORAGE_UNAVAILABLE`）并拒绝写入；只有记录属于他人（`IAM_MODEL_SELECTION_FOREIGN`）或载荷不可解析（`IAM_MODEL_SELECTION_INVALID`）才按未保存处理；目录请求失败时保存启用集不删除当前不可见的已启用条目；目录成功读取后（含成功返回空列表）按目录裁剪，撤下的条目不会随保存复活。删除不存在的有效手动 ID 则是幂等成功，返回 `removed: false, persisted: false`，不发生变更或写入；调用方须区分这两种情况。`PUT /api/forge-iam/models` 只改本地 `PiAiAdapter` 目录，不写 profile 配置、不改网关目录。面板以当前账号的宿主选择为准（包括显式空集合），浏览器缓存仅作副本，不向宿主自动回推；账号或宿主选择变化时更新显示，避免旧缓存覆盖已保存选择。

模型设置页通过 `modelAccess.models[].gatewayContextWindow` 与 `gatewayMaxTokens` 读取原始网关声明，无声明时为 `null`。`modelAccess.maxContextWindow` 来自企业统一配置 SSOT `plugin.iam.maxContextWindow`（缺省 `MAX_USER_CONTEXT_WINDOW = 256000` / `256K`，由宿主校验并下发给前端，不硬编码），是系统设置的上下文窗口强制上限，任何用户设置及历史配置恢复均不得超过此上限；未声明容量时的默认容量为上下文 `256K`、最大输出 `32K`（`DEFAULT_MAX_TOKENS = 32000`）。输入框留空和预设比较使用网关声明或未声明时的默认容量；生效值 `contextWindow` / `maxTokens` 还包含用户覆盖。用户覆盖受系统强制上限 `modelAccess.maxContextWindow` 及 `modelAccess.compactionBudget`（`headroomTokens: 32000`、`thresholdRatio: 0.8`、`retainRatio: 0.16`）压缩预算可解性校验约束；纯网关声明导致不可解且用户未覆盖容量时允许保存其他模型；旧配置恢复按最小损失顺序自动钳位至允许上限（非法单字段删除、`contextWindow` 超上限钳位至系统强制上限 `maxContextWindow`、组合不可解优先将 `maxTokens` 钳位至 `maxSolvableMaxTokens(W)`，无正整数解时再回退 `contextWindow`）；前端 `contextWindow` 与 `maxTokens` 预设双向严格禁用超上限或不可解项。

加载旧选择、目录刷新缩容和合并首选模型写入回执时，宿主按上述最小损失顺序自动钳位或回退（单字段无效删除、`contextWindow` 超上限钳位、组合不可解优先钳位 `maxTokens`，无正整数解时再回退 `contextWindow`）；目录暂缺时仅对双字段均显式给出的条目立即校验，单字段覆盖延迟至目录就绪。客户端恢复缓存或同步宿主视图时遵循相同规则。读取不回写宿主存储。用户编辑期间按完整草稿计算校验提示，筛选或收起行不会隐藏出错模型的标识，改回原值无需发请求。新提交仍需通过前后端校验，非法值不得静默改为默认值。

模型行提供“一键启用”“一键停用”与“全部默认启用”快捷操作。持久化失败按上述回执提示。已启用模型的行可直接停用，不必展开精细配置。行上停用与一键启用对称：改完启用集立即提交整份集合，因此会连同其他未保存的面板修改一并生效；停用不会改写宿主新对话默认模型；用户需要时自行选择其他已启用模型。停用最后一个模型提交显式空集合，重新启用前新对话无企业模型可选。

推理等级仅开放 `'off'`、`'low'`、`'medium'`、`'high'`、`'xhigh'`、`'max'`，按宿主 `thinkingLevelMap` 语义生成，支持快捷档位及自由选择推理强度下界（最低档）与上界（最高档，`buildReasoningEffortRange` / `getReasoningEffortBounds`），所选区间外档位显式置 `null`；线名由档位名推导，暂不支持逐档自定义字符串；`off` 不下发线值，`thinkingLevelMap.off` 恒为 `null`，请求以省略 `reasoning_effort` 表示不抑制推理；宿主传来不支持的档位时返回 `ENTERPRISE_MODEL_REASONING_UNSUPPORTED`，网关返回 4xx 时返回 `ENTERPRISE_GATEWAY_REQUEST_REJECTED`，两者都不再伪装成不可达。手动模型经同源 `POST /api/forge-iam/models/manual`（`{ action: 'add' | 'remove', id }`）与独立“设置 → 企业模型”（`forge-models`，`order: 10`）中的“手动添加”内联表单 / “手动”条目删除按钮维护；“设置 → 企业账号”（`forge-iam`，`order: -10`）仅保留通用企业认证、AI 服务凭证与诊断折叠区，不注册研发凭据子槽位；扩展令牌同源 API `/api/forge-iam/ext-credentials*` 由独立研发扩展面板按需调用（当前仅由本地离线单测、UI 契约及合成宿主探针覆盖，外部网关与双端 GUI 未实机验证）。`contextWindow`/`maxTokens` 接受安全正整数或 `K`/`M` 后缀；所有归一化后为安全正整数的 `maxTokens`（含默认兜底与网关声明）均计入 `configuredMaxTokens` 以便宿主正确感知真实输出预算。回归：`node --test packages/forge-core-iam/test/managed-models.test.mjs packages/forge-core-iam/test/manual-models-backend.test.mjs packages/forge-core-iam/test/model-selection-store.test.mjs packages/forge-core-iam/test/model-selection-service.test.mjs packages/forge-core-iam/test/client-managed-models.test.mjs packages/forge-core-iam/test/client-manual-models.test.mjs packages/forge-core-iam/test/model-options.test.mjs`。

回归命令：`node --test packages/forge-core-iam/test/managed-models.test.mjs packages/forge-core-iam/test/gateway-atomic-service.test.mjs`。安装宿主组合探针：`node scripts/probe/run-iam-managed-models-probe.mjs`；支持现有 `DSH_BIN` / `DSH_NODE_MODULES` 定位参数。探针使用实际 Cordis/LLM/PiAiAdapter、模拟 IAM 与网关及显式内存事务夹具，验证登录、标准目录与手动模型增删、流式对话、刷新和退出后零模型请求；不构成生产存储、真实 IAM/UAG 或双端 GUI 验收。
