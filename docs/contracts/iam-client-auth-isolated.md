# IAM 客户端认证契约

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-IAM-002 |
| 文档名称 | IAM 客户端认证契约 |
| 版本 | V1.1.3 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | DSH 平台组（代拟） |
| 负责 | 平台组（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-02 |
| 确认人 | 项目负责人 |
| 确认日期 | 2026-11-02 |
| 确认事项 | 批准 IAM-002 与 DESIGN-016 进入 source/mock 实施 |
| 适用范围 | 可选机密客户端的 source/mock 隔离契约 |
| 门禁 | 目标 IAM 客户端登记、私版单包首次登录导入、员工包预置及正常计划续期须通过 G1 核验 |

> 适用范围：使用授权码与 PKCE S256 的 IAM 登录。要求刷新请求认证客户端的企业部署采用 `authMode=confidential`。客户端认证方法与 IAM 的 `token_endpoint_auth_method` 一致。
>
> 编制依据：[issue #408 的 IAM 核对结论](https://github.com/hrygo/heluo-forge/issues/408#issuecomment-7034227656)、现有来源隔离与 Host 单记录契约，以及仓库内的组合和离线用例。事故部署的登记方法、正常续期和实际平台交付仍待联合核验。
>
> 关联文档：[隔离开发设计](<../design/iam-confidential-isolated.md>)、[现行 IAM 模块](<../design/plugins/forge-iam.md>)、[IAM 回函](<../collaboration/iam-confirmation-letter.md>)。

## 1. 配置与模式

| 字段 | 提案值与约束 | 语义 |
|---|---|---|
| authMode | public / confidential；省略等价 public | public 适用于 IAM 明确允许无客户端认证换票与刷新的部署；要求客户端认证时显式使用 confidential |
| clientAuthMethod | public 省略或 none；confidential 必须显式为 client_secret_basic / client_secret_post | 授权码换票、刷新和 `rfc7009` 模式的撤销 POST 共用登记方法 |
| clientSecretBootstrap | 仅已启用随包初始化的私版机密客户端使用，含 `issuer`、`tokenEndpoint` 及可选的 `revocationEndpoint` | 绑定运行时 issuer 与获准接收共享密钥的端点，详见 §2.1 |
| clientSecretRef | 仅 confidential 必填；匹配 `^[a-z][a-z0-9-]*$` | 指向当前凭据命名空间内的 IAM 专用记录 `iam-client-secret/<ref>` |
| allowInsecureClientAuthHttp | 仅 confidential 接受可选布尔值；缺省为 `false` | 仅在显式为 `true` 时允许通过 HTTP 读取 Discovery 或发送客户端认证 POST |

公共配置出现任何 clientSecretRef（包括空、null 或显式 undefined）均拒绝；正常 public 归一化结果不产生此键。未知 mode/method、部分机密配置、原始 clientSecret/client_secret、自定义 Authorization 或认证 body 覆盖均拒绝。缺少来源、凭据或精确认可时拒绝机密登录和刷新。Discovery、401 和其他响应均不触发认证方式切换。

所有模式要求 PKCE S256、state、nonce 和 code_verifier。私版补丁注入模式、方法及非秘密引用。使用 HTTP 的企业 IAM 沿用制包项 `HELUO_IAM_ALLOW_INSECURE_HTTP=true`。机密模式的私版据此自动注入 `allowInsecureClientAuthHttp: true`，适用于 HTTP Discovery 和它选出的 HTTP 端点。统一制包的密钥初始化见 §2.1。

**轮换**：认证上下文（method/ref/revision）变化后需新登录。Host 拒绝采用旧 AT/RT，禁止用新 secret 重放旧 RT。IAM 书面答复称 secret 由管理员轮换，后台更新最迟两分钟经缓存生效，既发 AT 自然过期。实际生效窗口与目标端点行为须联调核验。见[接入确认函 §5](<../collaboration/iam-access-confirmation.md#5-客户端注册与-secret-管理>)。

## 2. 私有只读来源

IAM 服务工厂使用以下私有参数。真实 Host 从凭据组合的内部 `iam-client-secret-source` 端口装配它们：

```ts
type SecretBinding = Readonly<{ issuer: string; clientId: string; ref: string }>;
type ClientAuthScope = Readonly<SecretBinding & {
  method: 'client_secret_basic' | 'client_secret_post';
}>;
type SecretSnapshot = Readonly<SecretBinding & { revision: string; value: string }>;
interface ClientSecretSource {
  read(expected: SecretBinding): Promise<SecretSnapshot | undefined>;
  isCurrent(originalSnapshot: SecretSnapshot): boolean;
}
getClientSecretSource?: () => ClientSecretSource | undefined;
verifyClientSecretSource?: (
  credentials: object, source: ClientSecretSource, scope: ClientAuthScope,
) => boolean;
```

- 仅内置加密 SQLite 凭据组合注册 `iam-client-secret-source`，并按身份核对同一 `credentials` 实例。Host 在 confidential 模式注入该端口，为同一绑定返回稳定 source；端口解绑或重绑使已捕获的来源失效。
- verifier 在当前注入作用域检查具体 credentials、source、配置的 clientId/ref/method；记录读取再精确核对 issuer/clientId/method。只有同步字面 `true` 通过。凭据的来源证明独立于 IAM grant 单记录及网关联合写入能力。
- binding 冻结且不交给来源修改。read 只捕获一次完整内存快照，缺失不查找第二来源；service 独立核对五字段类型、精确 binding、非空 revision/value，不 trim secret。
- 当前凭据命名空间的 `iam-client-secret/<ref>` 保留给专用存储端口。通用 provider、离线记录读取和联合操作拒绝访问该域，枚举在解密前跳过。离线 CLI 的专用检查仅返回绑定与 revision 是否匹配。此边界约束凭据接口，文件保护仍依赖操作系统权限。
- 管理员预置记录沿用 `{ kind: 'grant', payload: { issuer, clientId, method, value } }` 的存储表示，已有记录和 revision 可继续使用。随包初始化的记录在同一加密信封的 `payload.bootstrap` 中保存 Discovery 地址（显式端点模式为 `null`）、token 端点及可选撤销端点。每次写入产生新加密信封。`revision` 取已认证信封的摘要。同步 `isCurrent` 确认当前存储可读，并按原快照核对当前行。密钥文件不可用、记录删除或重写时，快照失效。隔离 fixture 同样提供不可变快照和同步检查。
- service 保留原快照仅用于身份检查，另取私有字段副本用于请求与 pin；每个使用边界检查原数据仍匹配副本，不能让来源改写调用方的秘密或比较基准。
- 运行期 secret 原值仅进入专用初始化和运维入口、加密记录的读写及必要 HTTP 操作。attempt、会话 grant、pending、view、诊断、错误、日志、argv 和公开制品均不携带原值。

管理员使用 `heluo-forge client-secret set` 在目标 Host 使用的目录和命名空间预置或轮换。该命令更新已有引用时须匹配原 issuer/clientId/method。更正同一引用的绑定使用 `client-secret replace`，从标准输入读取密钥，在同一次单记录更新中检查原 issuer/clientId/method 并写入新绑定。记录缺失或旧绑定不符时中止更新并返回 `IAM_CLIENT_SECRET_BINDING_MISMATCH`。来源直接读专用加密记录，任何环境变量、配置值和其他凭据引用都不能提供 secret。运维步骤见 [IAM 凭据接入指南](../../packages/forge-iam/docs/credential-access.md)。

### 2.1 私版单包密钥初始化

在企业受控制包环境中，`build-employee-package.mjs --embed-client-secret-in-plugin` 将共享客户端密钥写入企业私版 TGZ 的 `node_modules/@heluo/forge-credentials-keychain/src/iam-client-bootstrap.json`（相对包根）。该资源采用 `heluo-iam-client-bootstrap/2`，归档权限标记为 `0600`，私版元数据声明 `config.clientSecretBootstrap: true`，IAM 补丁写入非秘密的 `clientSecretBootstrap` 绑定。公开源码仓草稿工作流默认生成的独立 TGZ 和员工 ZIP 内的同一 TGZ 均无此资源。

Discovery 模式的制包配置通过 `HELUO_IAM_BOOTSTRAP_ISSUER` 和 `HELUO_IAM_BOOTSTRAP_TOKEN_ENDPOINT` 提供独立批准的原值。文档的 `issuer` 和 `token_endpoint` 均须与批准值逐字相同，才能固定 issuer、规范化的有效 token 端点和 Discovery URL。显式端点模式从配置直接取得 issuer 与 token 端点。制包配置中若有 `HELUO_IAM_REVOCATION_ENDPOINT`，制品同时固定该端点。Host 在交互登录准备和后续解析元数据时校验运行时绑定。配置使用 Discovery 时，显式 token 端点和 Discovery 文档中的 token 端点均受已批准绑定约束。任何失配均拒绝导入或向不匹配的端点发送请求。

首次登录确认可信 issuer 和有效 token 端点后，Host 通过专用端口核对 issuer、Discovery 地址（如配置）、有效 token 端点、已批准的撤销端点（如有）、clientId、认证方法和 ref，仅为缺失的 `iam-client-secret/<ref>` 记录原子导入密钥及绑定。已有记录原样保留，包括已轮换的记录和绑定冲突的记录。此后每次读取随包初始化的密钥均校验库中绑定。配置重载后，绑定缺失或不符时客户端认证返回 `IAM_CLIENT_AUTH_UNVERIFIED`。管理员的 `set` 和 `replace` 保留记录的端点绑定。未启用随包初始化的制品仍可使用已受信的预置记录。资源格式或读取异常时拒绝并隐藏原始错误和密钥。员工 ZIP 的独立密钥附件仍由安装器预置。

持有带密钥的 TGZ 即可提取密钥，交付限企业核准的内部渠道。单包的 `heluo-install.mjs` 在解包前核验 `0700` 受限目录及无额外硬链接的 `0600` TGZ，并将 Web profile、包管理器存储、缓存和临时文件限制在受限目录中。DSH 解包可能将资源写为 `0644`，各目标平台须验证其他账户无法越过目录边界。未通过验收的终端使用管理员预置。

## 3. HTTP 认证

依 [RFC 6749 §2.3.1](<https://www.rfc-editor.org/rfc/rfc6749.html#section-2.3.1>)，每次请求只采用一种认证方法：

| 方法 | Authorization | 表单 |
|---|---|---|
| public / none | 无 | client_id；无 client_secret |
| client_secret_basic | Basic；clientId、secret 分别 form-urlencoded 后以冒号连接，再 UTF-8/Base64 | 不放 client_id/client_secret 认证参数 |
| client_secret_post | 无 | URLSearchParams 编码 client_id/client_secret |

机密模式实际读取 Discovery 时默认要求 HTTPS。未显式启用 `allowInsecureClientAuthHttp` 的 HTTP Discovery 在发出请求前返回 `IAM_CONFIG_INVALID`。显式配置已提供当前操作所需的端点和 issuer 时直接使用显式配置。

共享纯构造函数供授权码换票、刷新及 `rfc7009` 模式的撤销 POST 使用。发送前按实际选定的端点校验协议，包括运行时 Discovery 返回的端点。机密 POST 默认要求 HTTPS，显式启用 `allowInsecureClientAuthHttp` 时允许 HTTP。拒绝换票或刷新时返回 `IAM_CONFIG_INVALID`，撤销端点拒绝归入 `failed` / `IAM_REVOKE_ENDPOINT_INVALID`。刷新在写入 pending 前预检端点。保留 `redirect: 'error'`、超时、取消和现有资源/回调上下文。HTTP 会以明文传输 secret 与令牌。secret 和 Basic 编码串仅在必要的 POST 中使用。每次请求固定使用已配置的方法。

退出和失败回调清理共用 `revocationMode`。标准私版使用默认的 `access_token_query`，向 D1 端点发送访问令牌自证 GET。D1 回执只覆盖访问令牌。Host 显式配置 `rfc7009` 时，两个入口均使用表单 POST 及配置的客户端认证；有刷新令牌时优先撤销刷新令牌。含密钥 TGZ 使用独立撤销地址时，该地址必须与制品固定的 `revocationEndpoint` 一致，地址变化时须重新制包。目标端点对该方法的支持须独立验证。 [RFC 7009 §2.1](<https://www.rfc-editor.org/rfc/rfc7009.html#section-2.1>)

## 4. 会话与记录隔离

- public 使用 grant format 1，不增加机密上下文；带 `sessionInstanceId` 且无新认证字段的 V1 按现行明确 issuer/client/resource 规则读取。V1 出现 authContext/clientAuth 等认证标记（含 null/undefined/畸形）拒绝，不擦字段伪装 legacy。
- confidential 使用 grant format 2，原 grant 业务字段和 `sessionInstanceId` 继续有效；public V1 与 confidential V2 缺少 `sessionInstanceId` 时均拒绝采用，外层字段严格列举。必填 authContext 为 `{mode:'confidential', method, secretRef, secretRevision}`，method 取上表两种；拒绝未知键、public/none、秘密原文、header 或编码串。
- issuer/clientId/resource 沿用 grant 原字段；source 对象身份不持久化。V2 本身不是可信证明，仍核对当前配置、来源、binding、revision 和现有存储/生命周期前提。
- public 不采用 V2；confidential 不采用 V1。method/ref/revision 改变后不能采用旧 AT/RT/共享完成结果，需新登录，不自动迁移或拿新 secret 重放旧 RT。旧 public reader 严格 version=1，因而拒绝 V2；这不阻止被授权的旧 writer 覆盖相同 key，隔离 fixture 不混跑旧 writer。
- attempt 只固定非秘密 auth pin、精确 source/credentials/store 和现有 issuer/端点/redirect/resource/state/nonce/verifier/代际。callback 与每个 POST 重新 read 并要求同一 revision，不在 attempt 保留 value。
- 现有 refresh pending/complete 保留，完整 base、显式身份比较、完成采纳、回调 discard 均纳入 authContext。pending 不放 secret，也不因来源失效而清除/接管/重发。

## 5. 固定错误与未知结果

| 固定错误 | 语义 | HTTP |
|---|---|---|
| IAM_CONFIG_INVALID | 认证配置不完整或不支持 | 目标400；当前路由无专门映射，仍为500 |
| IAM_CLIENT_AUTH_UNVERIFIED | 无具体受信来源或 snapshot 无法验证 | 503 |
| IAM_CLIENT_AUTH_CHANGED | 当前操作的来源、代际或认证上下文变化 | 409 |
| IAM_CLIENT_AUTH_CONTEXT_INVALID | 当前 grant 与所选模式/方法/ref/revision 不符；需新登录 | 401 |

三个 IAM_CLIENT_AUTH_* 码已由实际管理 handler 验证503/409/401；不据此宣称 IAM_CONFIG_INVALID 已映射400。消息固定，不附 source 异常、原始响应、secret、ref、完整 snapshot、header 或表单。既有 OAuth 标准码只允许精确白名单；unknown/mixed error 不保留。成功业务响应不因错误脱敏而被删改。

授权码换票和刷新收到 Token 端点 HTTP 错误时，失败记录包含 `httpStatus` 和实际采用的 `clientAuthMethod`。标准 OAuth 错误在同一条记录中写入 `oauthError`。HTTP 401 缺少标准错误码时，同一条记录的 `oauthErrorResponse` 取值为 `empty`、`nonstandard` 或 `unreadable`。空或非标准响应的拒绝原因由 IAM 登记与服务端记录确认。

机密续期因 SQLite 读锁无法完成凭据快照复核时，失败返回 `IAM_CREDENTIALS_UNAVAILABLE`（503），日志记录 `CRED_LOCK_TIMEOUT`。发起方确认写入本次 pending 后，首次复核若遇到该超时，在准备发送前按 SQLite 读时限再核验一次同一凭据快照。仅在原绑定仍有效、完整 pending 匹配且原子还原得到确认后，才安排续期重试。

检查只能拒绝可观察的旧结果，不能撤回已发请求、证明远端旧 secret 失效、远端 token 后代撤销或跨进程一致。IAM 答复旧访问令牌不随 secret 轮换作废；按范围前提，轮换按运维窗口执行。未知不补偿、不借新来源重试。secret 不可用时，本地退出仍按既有精确快照和受信 grant 规则处理；远端 revoke 不发送无认证请求，不盲删其他模式/主体记录，结果如实标未确认。
