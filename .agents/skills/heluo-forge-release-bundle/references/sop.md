# 两段式制包回退与终端交付 SOP

正式员工包由 GitHub Actions 的 `release-bundle` 工作流生成。日常制包、草稿验收和失败恢复按[统一构建验收与恢复](../SKILL.md#统一构建验收与恢复)执行。下文的公版核验、配置文件和 `release-delivery` 步骤适用于获准的路线 B 回退，以及与公版配套的离线工具链。

## 1. 开始前

- 公版 `.tgz` 已下载；SHA-256 来自发布页或另一条可信渠道，不采用制品同目录的 `SHA256SUMS`。
- 从与公版匹配的仓库版本或获准发布渠道取得工具链。进入含 `scripts/release-delivery.mjs` 的目录，按同目录的 `.node-version` 选择 Node.js。制包环境须支持 POSIX 文件权限。工具核对其 IAM 校验模块与公版内的运行时，只允许 LF / CRLF 换行差异。
- 打包人员能提供：企业 IAM Discovery URL（优先），或显式 issuer 与授权/token/JWKS 端点、client_id、访问令牌撤销端点、网关 baseURL 和 provider、回调地址（端口默认随机）、交付版本号。
- 输出目录在仓库之外，且不存在或为空；磁盘空间足够。
- 企业目标部署显式使用机密客户端与 PKCE S256。打包人员须知道 IAM 登记的 token 认证方法及非秘密引用，终端管理员另行预置密钥。标准预置流程使用非秘密配置和凭据引用。

## 2. 问答（逐项确认）

获准的打包人员从团队受控渠道取得与当前公版、交付版本及目标环境匹配的配置，逐项确认缺失或变更的输入。

1. 公版制品路径与 SHA-256：核对文件名、大小与摘要；摘要不一致立即停止。
2. IAM issuer：只在不用 Discovery、改用显式端点时必填；`https://` 绝对地址，不带 query/fragment，企业内网只有 http 时先说明明文风险并取得明确确认后才允许 `HELUO_IAM_ALLOW_INSECURE_HTTP=true`。配置 Discovery URL 时不要提供 issuer：issuer 以文档声明为准，制作器拒绝两者并存。
3. Discovery URL：优先由管理员提供，不自行推定实际地址。maker 请求后检查文档声明了合法 `issuer`，并检查 `authorization_endpoint`/`token_endpoint`/`jwks_uri`；未显式指定时也校验发现的撤销、登出和用户信息端点格式。Discovery 模式不把文档 issuer 与另一份配置比对，也不再要求单独的 issuer。回显只给 `checked` 与匹配到的字段名，不含端点原值。无 Discovery 时显式提供 issuer 与三个端点并记录未执行发现核验；打包机确实无法访问已配置的 Discovery 时可用 `--skip-discovery-check`，并记录未验证项。
4. client_id、认证模式、方法与引用：企业 IAM 登记的客户端 ID，目标部署配置 `HELUO_IAM_AUTH_MODE=confidential`、`HELUO_IAM_CLIENT_AUTH_METHOD=client_secret_basic` 或 `client_secret_post`（须与登记的 `token_endpoint_auth_method` 一致）、`HELUO_IAM_CLIENT_SECRET_REF=<ref>`（匹配 `^[a-z][a-z0-9-]*$`）。只有明确允许无客户端认证换票和刷新的部署才使用兼容默认 `public` / `none`，同时省略引用。
5. 网关 baseURL 和 provider：地址用于 `managedModels.baseURL`，按网关实际路径填写；provider 使用准确的模型路由标识。http 同上需显式确认。
6. 回调端口与地址：端口默认 `0`（系统分配），地址默认 `127.0.0.1`（不接受 `localhost` 或 `[::1]`）。企业 IAM 按 `http://127.0.0.1:` 前缀登记回环回调，端口可随机，不需要为每个包约定固定值；只有 IAM 明确要求精确匹配固定 URI 时，才填 1024–65535，并保证与登记值逐字节一致。固定端口被占用会直接拒绝登录（`IAM_CALLBACK_PORT_UNAVAILABLE`），不回落随机端口。
7. Gitee host：在所选研发套件或独立 Gitee 的目标 profile 配置主机名（可带端口，如 `gitee.corp.example`），不带协议、路径或用户名密码。`HELUO_GITEE_HOST` 只用于含 Gitee 行的历史组合包，不用于当前底座。
8. 版本号：私版为公版版本加 `-corp.N`（例如 `0.1.0-corp.1`，重建已发布版本时提高 N）；同名同版本不允许不同字节。
9. 输出目录：仓库外、不存在或为空。
10. 凭据存储：插件使用 SQLite 值级加密存储和文件 keyring，`.env` 不需要相关配置；Windows、Linux/麒麟与 macOS 的目标宿主兼容性和权限仍须实测。
11. IAM 撤销：显式提供访问令牌 D1 撤销端点 `HELUO_IAM_REVOCATION_ENDPOINT`，地址不含查询参数，并核对 GET 回执。标准私版使用默认 `access_token_query`，退出和符合清理条件的失败回调均通过 GET 撤销访问令牌。D1 回执只证明该访问令牌的撤销结果，刷新令牌的撤销仍待核验。制作器的 Discovery 预检只校验地址，运行时仅在存在显式或发现的撤销端点时发出远端请求。
12. IAM 刷新：插件用同一 token 端点及登记认证方法完成授权码换票与刷新。核对企业端点是否接受所选方法和两种 grant；若刷新使用独立端点，须另行适配和联调。

将本次制包的专用配置保存在仓库外的受控目录。把该文件的实际路径赋给当前 shell 的 `forge_release_config`，运行前由文件所有者核对权限为 `600`。文件按下节的键名与占位值编写，每个键的含义以 `node scripts/env-contract.mjs report` 的输出为准；仓库不提供配置文件模板。内网 HTTP 的开关按第 2 项确认。

```sh
umask 077
test -f "$forge_release_config" && chmod 600 "$forge_release_config"
```

文件不可读或权限不满足时修正配置入口后再运行。制作器按 `KEY=VALUE` 读取允许的配置，支持的注入位置由公版 `package.json` 的 `dsh.bundle.patch` 指定。当前底座写入 `cordis.patch.yml`，独立研发套件保持配置中性。 [制包边界](../SKILL.md#不可让步的边界)

```dotenv
HELUO_IAM_AUTH_MODE=confidential
HELUO_IAM_CLIENT_AUTH_METHOD=<registered token_endpoint_auth_method>
HELUO_IAM_CLIENT_SECRET_REF=<nonsecret ref>
HELUO_IAM_DISCOVERY_URL=<discovery url>
# HELUO_IAM_ISSUER=<issuer>  # 仅显式端点模式；不要与 Discovery URL 同时启用
HELUO_IAM_CLIENT_ID=<client_id>
# 确认目标 IAM 6.0.3 客户端登记与续期要求后再启用此示例
# HELUO_IAM_SCOPES=openid profile
HELUO_IAM_REVOCATION_ENDPOINT=<D1 revocation endpoint>
HELUO_IAM_CALLBACK_PORT=<0 或固定端口>
HELUO_IAM_CALLBACK_ADDRESS=<address>
HELUO_IAM_MANAGED_MODELS_BASE_URL=<gateway baseURL>
HELUO_IAM_DEFAULT_PROVIDER=<provider id>
# HELUO_IAM_PROFILE_FIELDS=name=<claim>,workNo=<claim>  # 仅字段口径确认后填写
HELUO_IAM_ALLOW_INSECURE_HTTP=<true 仅内网 http 且已确认>
```

`HELUO_IAM_SCOPES` 按目标客户端登记显式设置，至少含 `openid`。本项目的 IAM 6.0.3 书面反馈将 `offline_access` 视为可选，上例按 `openid profile` 给出。更换 IAM 版本或客户端登记策略时，按目标 IAM 确认的范围配置，并实测授权码换票与首轮正常计划续期。未设置该键时，插件使用含 `offline_access` 的默认值。 [IAM 6.0.3 反馈](https://github.com/hrygo/heluo-forge/blob/0c3d62a9150322032dcadf7c869222bfe34e5c93/docs/collaboration/iam-review-feedback.md)

IAM 6.0.3 配置将 `HELUO_IAM_GATEWAY_RESOURCE` 留空。`HELUO_IAM_PROFILE_FIELDS` 仅在 IAM 书面确认字段名后填写。该项缺省时，员工可正常登录，账户面板省略姓名。用逗号分隔 `键=claim`，键限 `workNo` 或 `name`，claim 名使用 token 格式。重复键、缺少 `=` 或非法 claim 名会报 `CONFIG_INVALID`。

`HELUO_IAM_DEFAULT_PROVIDER` 使用企业网关的模型路由标识；不确定时向打包人员确认，不要编造。`HELUO_GITEE_HOST` 仅支持有 Gitee 行的历史组合包。当前底座制包不填写；将实际主机名配置在目标 profile 的研发套件或单独 Gitee 行。使用 Discovery URL 时 issuer 由文档提供，私版不写入 `issuer`；未配置 Discovery 时，须同时提供 `HELUO_IAM_ISSUER`、`HELUO_IAM_AUTHORIZATION_ENDPOINT`、`HELUO_IAM_TOKEN_ENDPOINT` 和 `HELUO_IAM_JWKS_URI`。授权码换票和刷新使用同一个 `tokenEndpoint` 及登记的同一种认证方法；实际端点和方法须联调确认。仅兼容部署显式写 `HELUO_IAM_AUTH_MODE=public`，方法省略或填 `none`，省略 `HELUO_IAM_CLIENT_SECRET_REF`。认证模式必填，制作器不再把它缺省为 `public`：配置文件或 CI 环境缺少这一项时构建失败并点名该键。机密模式下，显式 `HELUO_IAM_ALLOW_INSECURE_HTTP=true` 同时写入 Host 策略 `allowInsecureClientAuthHttp: true`。

插件的 `refreshSkewSeconds`、`httpTimeoutMs` 和 `logoutMode` 使用运行时默认值 `60`、`10000` 和 `local`。制作器仅接受白名单内的 `.env` 配置。后台续期以较早的已知令牌到期点为准，目标提前量为 10 分钟，上限为排程时剩余时间的一半。`refreshSkewSeconds` 用于前台预刷新和剩余时间短于 4 分钟的后台续期。

## 3. 预览与确认

1. 运行 `release-delivery --dry-run`，确认 `loginReady` 和 `gatewayConfigured` 均为 `true`；配置 Discovery 且未主动跳过检查时确认 `discovery.checked` 为 `true`。`revocationConfigured` 标识显式配置；Discovery 成功时 `discovery.revocationEndpoint` 为 `configured`、`discovered` 或 `missing`。只提供显式端点或主动跳过检查时 `discovery.checked` 为 `false`，须另行核验并记录。静态校验不验证网关连通或 D1 协议兼容。
2. Discovery 输出和错误不回显企业地址；预览及交付回执仍含本地路径，制作输出按企业敏感信息保护，对外报告先人工脱敏。把键名、版本、摘要前缀交给打包人员核对，并在配置文件或企业受控渠道确认地址。
3. 用回显的摘要前缀（至少 8 位）重跑并带 `--confirm`；换制品、配置或版本必须重新预览。
4. 核对生成的私版清单、员工 ZIP、`SHA256SUMS` 和交付回执。保留专用配置供后续复用，是否处置由文件所有者决定。

将已核对的公版路径、可信摘要、私版版本和输出目录分别赋给 `forge_public_tgz`、`forge_public_sha256`、`forge_private_version` 和 `forge_output_dir`。先预览本次制作。

```sh
node scripts/release-delivery.mjs --public "$forge_public_tgz" \
  --public-sha256 "$forge_public_sha256" --config "$forge_release_config" \
  --version "$forge_private_version" --output "$forge_output_dir" --dry-run
```

将确认的摘要前缀赋给 `forge_confirm_prefix`，使用同一组输入制作。

```sh
node scripts/release-delivery.mjs --public "$forge_public_tgz" \
  --public-sha256 "$forge_public_sha256" --config "$forge_release_config" \
  --version "$forge_private_version" --output "$forge_output_dir" --confirm "$forge_confirm_prefix"
```

## 4. 交付物结构

```
heluo-enterprise-release-<version>/
  enterprise-plugin/
    heluo-forge-enterprise-bundle-<version>.tgz
    private-release.json
    bundle-manifest.json
    SHA256SUMS
  installer/
    init-enterprise-plugin.mjs
    install-macos.command
    install-linux.sh
    install-windows.cmd
  INSTALL.md
  SHA256SUMS
```

zip 与目录同名；zip 的 SHA-256 作为交付摘要。启动器把同一份 tgz 的自算摘要传给 `--sha256`，属自证（只能发现拷贝损坏）；需要独立口径时须由管理员另行核对摘要。

## 5. 员工安装

1. 终端员工使用 Node.js LTS（自带 npm）和制品锁定的 pnpm。缺官方 DSH 时启动器安装交付指定版本；受管安装器校验目标宿主实际使用的 pnpm，不自动补装其他版本。
2. macOS 双击 `installer/install-macos.command`；Windows 双击 `installer/install-windows.cmd`；麒麟/Linux 运行 `sh installer/install-linux.sh`。
3. 安装器核对归档、工具链、目标 profile、已登记依赖与有效配置。组合替换时保留旧归档原路径和两份回执，停目标宿主并用 `--maintenance`；未确认回退或凭据状态时保留维护现场。
4. 用相同工具与 profile 运行 `dsh web`（默认 profile）或 `dsh --profile <p>`，在「设置 → 插件」确认底座实际挂载及受管行限制，再登录并录入个人网关 Key。`mounted=unknown` 不等于已挂载。

小原 Work 桌面应用用随包工具与独立 `heluo-desktop`，由首启动作自行安装。官方 Desktop 的 `desktop` profile 由原生应用独占，不是受管员工安装入口；仅检测到官方 Desktop profile 时启动器返回 `DESKTOP_PROFILE_UNSUPPORTED`。

### 5.1 终端管理员预置与轮换

在员工首次登录前，管理员用目标 Host 的本机用户、凭据目录及命名空间预置密钥。通过 `HELUO_FORGE_STORE_DIRECTORY`、`HELUO_FORGE_KEYCHAIN_SERVICE` 与 `HELUO_FORGE_KEYCHAIN_ACCOUNT_PREFIX` 对齐 Host 的非默认配置。`--issuer` 使用实际 issuer（Discovery 模式读取文档的 `issuer`）；`--client-id`、`--method`、`--ref` 与登记和私版配置一致。

```sh
heluo-forge client-secret set --issuer https://iam.corp.example \
  --client-id forge-console --method client_secret_post --ref enterprise-oidc
```

直接使用 profile 内的脚本时，先以目标员工身份进入装有企业插件的 profile 根目录。桌面 profile 路径为 `$DSH_HOME/profiles/heluo-desktop`，Web 为 `$DSH_HOME/profiles/web`。未设置 `DSH_HOME` 时以当前用户的 `.dsh` 目录为根。桌面端将示例中的 `node` 替换为该应用随包 Node 的绝对路径。Linux DEB 默认路径为 `"/opt/Heluo Forge Enterprise/resources/primary-runtime/dependencies/node/bin/node"`。

```sh
node node_modules/@heluo/forge-enterprise-bundle/node_modules/@heluo/forge-core-iam/bin/heluo-forge.mjs client-secret set --issuer https://iam.corp.example --client-id forge-console --method client_secret_post --ref enterprise-oidc
```

由获准的密钥分发工具通过管道或重定向向命令的标准输入发送原始 UTF-8 字节。禁止交互输入、回显、将值放入参数或环境变量；只有密钥原文包含尾部换行时保留该换行。管理员命令通过专用端口保存值级加密的 `iam-client-secret/<ref>`，并绑定 issuer、client ID 和方法。

轮换使用 `client-secret set` 更新绑定一致的记录。更正同一引用的预置错误时，使用 `client-secret replace`，按私版填写目标参数，再用 `--old-issuer`、`--old-client-id`、`--old-method` 精确提供旧绑定，密钥仍由标准输入提供。公开与机密模式分别使用 V1 和 V2 会话。轮换或切换登录模式后，若 Host 正在运行，在「设置 → 企业账号」点击「刷新」核验会话，再点击「登录企业账号」。

### 5.2 从旧命名包升级

当前交付按 bundle、plugin、core 三层命名。底座与研发套件的包名为 `@heluo/forge-enterprise-bundle` 与 `@heluo/forge-engineering-bundle`，旧交付的 `@heluo/forge-enterprise`、`@heluo/forge-engineering` 是不同的 npm 包；Cordis 行 ID（`heluo-enterprise-base`、`heluo-iam`、`heluo-policy`、`heluo-credentials-keychain`、`heluo-brand`、`forge-devops`、`heluo-gitee`、`heluo-xiaoyuan`）保持不变。已安装旧包名的 profile 不能直接叠加安装新交付：安装器与 pnpm 只按包名识别已装包，新包名会被视为无关包而非原位升级，旧包连同重复的行 ID 一并留存，导致有效配置校验或底座装配失败。升级按以下前置条件执行：

1. 停止占用目标 profile 的 DSH 进程，卸载旧包：`dsh plugin --profile <p> remove @heluo/forge-enterprise` 与 `dsh plugin --profile <p> remove @heluo/forge-engineering`。旧包内嵌成员随包卸载；独立安装的旧插件按实际安装行同样处理。
2. 用 `dsh --profile <p> --dump-config` 核对旧行 ID 不再出现。无法清理干净或不确定旧安装状态时，按 §5 以全新 profile 重建。
3. 按正常流程安装新交付。已登记的旧版 `heluo-forge` CLI 启动器指向旧包内路径（`node_modules/@heluo/forge-enterprise/node_modules/@heluo/forge-iam/bin/heluo-forge.mjs`），旧包卸载后失效，新交付安装时重新注册；终端管理员密钥预置按 §5.1 重新执行。

受管原位替换（`--maintenance`）仅适用于同一包名的版本更新，不适用于跨包名迁移。

## 6. 允许的输出与证据

- 脱敏报告可以出现配置键名、profile 名、版本号、摘要前缀、成功/失败结论、文件清单。
- 脱敏报告不得包含配置值、密钥、令牌、完整 `.env`、本机绝对路径或未脱敏的原始错误；原始制作输出仍可能包含路径，不能直接作为脱敏报告。
- 应保留：公版文件名/摘要/来源、配置的键名与权限检查、确认摘要前缀、私版与 zip 摘要、员工安装回显与设置页确认结果。
- 企业内实测记录：宿主版本与架构、Desktop/Web profile、是否离线、升级/回退、数据保留、员工步数。
- IAM 联调记录所登记方法、新登录和首轮正常计划续期。确认 `refresh-committed` 后会话仍为 `ready`；真实环境和目标双端安装均需实际取证。

## 7. 失败处理

| 回显 | 处理 |
|---|---|
| `CONFIRM_REQUIRED` / `CONFIRM_MISMATCH` | 重新预览，重新确认；不复用旧摘要 |
| `PUBLIC_MISSING` / `PUBLIC_DIGEST_MISMATCH` | 停止，重新获取公版与可信摘要 |
| `PUBLIC_UNSAFE` | 公版含敏感样本或非中性补丁，拒绝继续并报告类别 |
| `PUBLIC_INCOMPLETE` | 重新取得通过包体闭包检查的公版制品。缺原生绑定、夹带测试文件等问题按公版构建排查 |
| `CONFIG_INVALID` / `CONFIG_UNKNOWN_KEY` | 按字段修正；未知键不写入 |
| `CONFIG_PERMISSIONS` | `chmod 600` 后重试 |
| `CONFIG_UNREADABLE` | 检查配置文件是否存在及可读，不在共享报告中复制文件路径 |
| `IAM_VALIDATOR_MISMATCH` | 换用与公版配套的工具链，重新核对来源与摘要 |
| `DISCOVERY_*` | 核对打包机网络、文档 issuer 与必需端点。只有需离线制包时用 `--skip-discovery-check` 并记录待验项 |
| 凭据存储不可用 | 核对目标机 SQLite、目录权限、磁盘空间和配套 keyring |
| `IAM_CLIENT_AUTH_UNVERIFIED` | 核对实际 Host 的凭据目录、命名空间及目标绑定，按 §5.1 补预置 |
| `IAM_CLIENT_AUTH_CHANGED` / `IAM_CLIENT_AUTH_CONTEXT_INVALID` | 核对配置和密钥版本，再用新会话登录 |
| `BUNDLE_SECRET_EMBED_UNSUPPORTED` | 不使用含 secret 的配置；修正专用 `.env` 后重新预览 |
| `OUTPUT_INSIDE_REPO` / `OUTPUT_EXISTS` | 换仓库外的新目录；不删除或覆盖已有文件 |
| `VERIFY_FAILED` / `ARTIFACT_VERIFY_FAILED` | 保留现场和脱敏错误，按制作或独立核验阶段定位清单与制品不一致的原因 |

## 8. 边界

- 官方 DSH 宿主原样使用；不重签、不公证、不修改官方载荷。
- 工具仅写入声明的配置位置，使用本次指定的仓库外输出目录。必填配置缺失、摘要不符、输出目录非空或未确认时停止。
- 内嵌 IAM 客户端密钥须显式选择 `release-delivery --embed-client-secret`。交付前核对归档内 `enterprise-plugin/iam-client-secret.txt` 是加密信封、权限为 `0600`，旁边的 `client-secret.json` 写明 `heluo-client-secret/2` 与 AES-256-GCM。解密的密钥材料随安装器分发，加密防的是解包后的直接读取；取得交付的人可以解出密钥，含密钥制品仅经获准且按收件人授权的渠道分发。轮换后如需继续内嵌分发，用新密钥重新制包。标准交付由终端管理员单独预置，配置文件使用非秘密引用。
- 回调端口默认 `0`（系统分配），这是生产形态；固定端口只是 IAM 要求精确登记时的兼容选项，不是交付前提。
- 本交付只供企业内部使用，不对外分发。
- 真实 IAM 登录、PKCE、回调、个人 Key、运行期挂载、六平台与企业网络属于企业实测项，本地工具通过不代表企业联调完成。

## 9. GitHub Actions 私版制作方案

公开源码仓的 tag 预检、全量与草稿终检、本机换版和 IAM 验收步骤见[统一构建验收与恢复](../SKILL.md#统一构建验收与恢复)。

本节描述独立私有发布仓库的代拟方案。接入输入为指定的私有发布仓库、获准的制品交付位置和终端密钥分发入口。

1. **准备发布输入。** 打包人员从团队授权渠道取得企业配置。非秘密配置使用本 SOP §2 的键名，按明确的键清单同步到私有发布仓库的 Actions Secrets。键清单与每个键能否经 CI 传入，以 `node scripts/env-contract.mjs report` 的输出为准。若由 GitHub 管理真实 `client_secret`，独立使用仅向终端预置任务开放的凭据环境。
2. **在 GitHub 制作私版。** 从发布仓库的受控 ref 手动触发私版工作流，指定公版版本、可信 SHA-256 和企业版本。工作流使用与公版配套的工具链，把制包允许的配置键写入受限临时配置文件，复用 `release-delivery` 的预览、摘要校验及制作。私版配置包含企业端点、客户端认证方法和 `HELUO_IAM_CLIENT_SECRET_REF` 等运行参数。运行记录只保留校验状态、版本及公私版摘要。成品 zip 和校验和交付到获准的私有 Release 或企业制品库。
3. **在目标终端写入 SQLite。** 企业部署工具在首次登录前，以 DSH 的本机用户身份启动随包的 `client-secret set`，从获准的密钥分发入口把原始 UTF-8 字节送入命令的标准输入。命令通过现有凭据接口在 Host 使用的 SQLite 写入 `iam-client-secret/<ref>` 记录。命令用终端本机的 `keyring` 加密写入。凭据数据库与 `keyring` 留在目标 Host，禁止将它们装入员工制品、发布包或构建附件。
4. **由 DSH 读取并验证。** Host 通过 `clientSecretRef` 读取同一凭据库，并核对 issuer、客户端 ID 和认证方法。Windows 与麒麟使用实际交付物验证预置、新登录和首次计划续期，观察 `refresh-committed` 与会话 `ready`。已有凭据库通过同一个记录 API 更新，员工的会话及个人网关凭据由各自的运行时流程管理。

GitHub 的 Release 与 Actions 制品均按来源仓库的读权限提供下载。私版的发布目标须具有与员工交付范围相符的读权限。 [GitHub Release 说明](https://docs.github.com/en/repositories/releasing-projects-on-github/about-releases) · [Actions 制品下载说明](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/download-workflow-artifacts)
