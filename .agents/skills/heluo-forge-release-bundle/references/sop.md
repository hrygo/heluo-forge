# 终端交付与配置参考 SOP

正式员工包由 GitHub Actions 的 `release-bundle` 工作流生成。日常制包、草稿验收和失败恢复按[统一构建验收与恢复](../SKILL.md#统一构建验收与恢复)执行。本文承接统一构建之外的两类工作：企业配置键的取值约束（写进 `release-bundle` 环境的一个 Secret `HELUO_RELEASE_CONFIG`，它是一份 JSON 文档；或本地演练用的配置文件），以及桌面应用终端上由管理员执行的密钥预置、轮换与升级。

员工包 zip 加启动器的自装方式、公版的二次制作与配套工具链已于 2026-12-09 退役，本文不再包含相关步骤。员工只安装桌面应用，企业插件由应用首次启动时装入独占的 `heluo-desktop` profile。 [集成方案 §4](../../../../docs/architecture/public-enterprise-bundle.md#42-官方宿主与企业插件的低成本集成)

## 1. 企业配置键与取值约束

配置键只有一个名字，就是它在发布配置文档里的路径，如 `plugin.iam.clientId`，没有 `HELUO_` 环境变量。配置按 `路径=取值` 作为数据解析：不使用 `export`、命令替换、变量展开或反引号，写成环境变量样子的键报 `CONFIG_INVALID`，未登记的键报 `CONFIG_UNKNOWN_KEY`。本地演练使用仓库外权限为 `600` 的专用文件，由 `build-employee-package.mjs --config` 读取；演练也可以用发布配置文档本身，以 `--config-json <文件>` 或 `--config-from-env` 交给构建。每个键的含义以 `node scripts/env-contract.mjs report` 的输出为准；仓库不提供配置文件模板，`node scripts/env-contract.mjs template` 输出的是发布配置文档的骨架，供统一构建的取值入口使用，不是这里说的文件。逐项约束：

1. IAM issuer：只在不用 Discovery、改用显式端点时必填；`https://` 绝对地址，不带 query/fragment，企业内网只有 http 时先说明明文风险并取得明确确认后才允许 `plugin.iam.allowInsecureHttp=true`。配置 Discovery URL 时不要提供 issuer：issuer 以文档声明为准，构建拒绝两者并存。
2. Discovery URL：由管理员提供，不自行推定实际地址。构建不在 runner 上预检 Discovery（runner 访问不到企业 IAM），回执记为未核验；文档声明的 `issuer` 与端点由应用首次启动及首次企业登录验证。
3. client_id、认证模式、方法与引用：企业 IAM 登记的客户端 ID，目标部署配置 `plugin.iam.authMode=confidential`、`plugin.iam.clientAuthMethod=client_secret_basic` 或 `client_secret_post`（须与登记的 `token_endpoint_auth_method` 一致）、`plugin.iam.clientSecretRef=<ref>`（匹配 `^[a-z][a-z0-9-]*$`）。只有明确允许无客户端认证换票和刷新的部署才使用兼容默认 `public` / `none`，同时省略引用。
4. 网关 baseURL 和 provider：地址用于 `managedModels.baseURL`，按网关实际路径填写；provider 使用准确的模型路由标识。http 同上需显式确认。
5. 回调端口与地址：端口默认 `0`（系统分配），地址默认 `127.0.0.1`（不接受 `localhost` 或 `[::1]`）。企业 IAM 按 `http://127.0.0.1:` 前缀登记回环回调，端口可随机，不需要为每个包约定固定值；只有 IAM 明确要求精确匹配固定 URI 时，才填 1024–65535，并保证与登记值逐字节一致。固定端口被占用会直接拒绝登录（`IAM_CALLBACK_PORT_UNAVAILABLE`），不回落随机端口。
6. Gitee host：在所选研发套件或独立 Gitee 的目标 profile 配置主机名（可带端口，如 `gitee.corp.example`），不带协议、路径或用户名密码。`plugin.gitee.host` 只用于含 Gitee 行的历史组合包，不用于当前底座。
7. 凭据存储：插件使用 SQLite 值级加密存储和文件 keyring，配置里没有相关键；Windows、Linux/麒麟与 macOS 的目标宿主兼容性和权限仍须实测。
8. IAM 撤销：显式提供访问令牌 D1 撤销端点 `plugin.iam.revocationEndpoint`，地址不含查询参数，并核对 GET 回执。标准私版使用默认 `access_token_query`，退出和符合清理条件的失败回调均通过 GET 撤销访问令牌。D1 回执只证明该访问令牌的撤销结果，刷新令牌的撤销仍待核验。运行时仅在存在显式或发现的撤销端点时发出远端请求。
9. IAM 刷新：插件用同一 token 端点及登记认证方法完成授权码换票与刷新。核对企业端点是否接受所选方法和两种 grant；若刷新使用独立端点，须另行适配和联调。

`plugin.iam.scopes` 按目标客户端登记显式设置，至少含 `openid`。本项目的 IAM 6.0.3 书面反馈将 `offline_access` 视为可选，通常取 `openid profile`。更换 IAM 版本或客户端登记策略时，按目标 IAM 确认的范围配置，并实测授权码换票与首轮正常计划续期。未设置该键时，插件使用含 `offline_access` 的默认值。 [IAM 6.0.3 反馈](https://github.com/hrygo/heluo-forge/blob/0c3d62a9150322032dcadf7c869222bfe34e5c93/docs/collaboration/iam-review-feedback.md)

IAM 6.0.3 配置将 `plugin.iam.gatewayResource` 留空。`plugin.iam.profileFields` 仅在 IAM 书面确认字段名后填写。该项缺省时，员工可正常登录，账户面板省略姓名。用逗号分隔 `键=claim`，键限 `workNo` 或 `name`，claim 名使用 token 格式。重复键、缺少 `=` 或非法 claim 名会报 `CONFIG_INVALID`。

`plugin.iam.defaultProvider` 使用企业网关的模型路由标识；不确定时向打包人员确认，不要编造。`plugin.gitee.host` 仅支持有 Gitee 行的历史组合包。当前底座制包不填写；将实际主机名配置在目标 profile 的研发套件或单独 Gitee 行。使用 Discovery URL 时 issuer 由文档提供，私版不写入 `issuer`；未配置 Discovery 时，须同时提供 `plugin.iam.issuer`、`plugin.iam.authorizationEndpoint`、`plugin.iam.tokenEndpoint` 和 `plugin.iam.jwksUri`。授权码换票和刷新使用同一个 `tokenEndpoint` 及登记的同一种认证方法；实际端点和方法须联调确认。仅兼容部署显式写 `plugin.iam.authMode=public`，方法省略或填 `none`，省略 `plugin.iam.clientSecretRef`。认证模式必填，构建不再把它缺省为 `public`：发布配置文档或演练文件缺少这一项时构建失败并点名该键。机密模式下，显式 `plugin.iam.allowInsecureHttp=true` 同时写入 Host 策略 `allowInsecureClientAuthHttp: true`。

插件的 `refreshSkewSeconds`、`httpTimeoutMs` 和 `logoutMode` 使用运行时默认值 `60`、`10000` 和 `local`。构建只接受白名单内的配置键。后台续期以较早的已知令牌到期点为准，目标提前量为 10 分钟，上限为排程时剩余时间的一半。`refreshSkewSeconds` 用于前台预刷新和剩余时间短于 4 分钟的后台续期。

## 2. 终端管理员预置与轮换

在员工首次登录前，管理员用目标 Host 的本机用户、凭据目录及命名空间预置密钥。通过 `HELUO_FORGE_STORE_DIRECTORY`、`HELUO_FORGE_KEYCHAIN_SERVICE` 与 `HELUO_FORGE_KEYCHAIN_ACCOUNT_PREFIX` 对齐 Host 的非默认配置。`--issuer` 使用实际 issuer（Discovery 模式读取文档的 `issuer`）；`--client-id`、`--method`、`--ref` 与登记和私版配置一致。

```sh
heluo-forge client-secret set --issuer https://iam.corp.example \
  --client-id forge-console --method client_secret_post --ref enterprise-oidc
```

直接使用 profile 内的脚本时，先以目标员工身份进入桌面应用的 profile 根目录 `$DSH_HOME/profiles/heluo-desktop`。未设置 `DSH_HOME` 时以当前用户的 `.dsh` 目录为根。将示例中的 `node` 替换为该应用随包 Node 的绝对路径。Linux DEB 默认路径为 `"/opt/Heluo Forge Enterprise/resources/primary-runtime/dependencies/node/bin/node"`。

```sh
node node_modules/@heluo/forge-enterprise-bundle/node_modules/@heluo/forge-core-iam/bin/heluo-forge.mjs client-secret set --issuer https://iam.corp.example --client-id forge-console --method client_secret_post --ref enterprise-oidc
```

由获准的密钥分发工具通过管道或重定向向命令的标准输入发送原始 UTF-8 字节。禁止交互输入、回显、将值放入参数或环境变量；只有密钥原文包含尾部换行时保留该换行。管理员命令通过专用端口保存值级加密的 `iam-client-secret/<ref>`，并绑定 issuer、client ID 和方法。

轮换使用 `client-secret set` 更新绑定一致的记录。更正同一引用的预置错误时，使用 `client-secret replace`，按私版填写目标参数，再用 `--old-issuer`、`--old-client-id`、`--old-method` 精确提供旧绑定，密钥仍由标准输入提供。公开与机密模式分别使用 V1 和 V2 会话。轮换或切换登录模式后，若 Host 正在运行，在「设置 → 企业账号」点击「刷新」核验会话，再点击「登录企业账号」。

## 3. 从旧命名包升级

当前交付按 bundle、plugin、core 三层命名。底座与研发套件的包名为 `@heluo/forge-enterprise-bundle` 与 `@heluo/forge-engineering-bundle`，旧交付的 `@heluo/forge-enterprise`、`@heluo/forge-engineering` 是不同的 npm 包；Cordis 行 ID（`heluo-enterprise-base`、`heluo-iam`、`heluo-policy`、`heluo-credentials-keychain`、`heluo-brand`、`forge-devops`、`heluo-gitee`、`heluo-xiaoyuan`）保持不变。已安装旧包名的 profile 不能直接叠加安装新交付：安装器与 pnpm 只按包名识别已装包，新包名会被视为无关包而非原位升级，旧包连同重复的行 ID 一并留存，导致有效配置校验或底座装配失败。升级按以下前置条件执行，`<p>` 为目标 profile（桌面应用为 `heluo-desktop`，操作前完全退出应用）：

1. 停止占用目标 profile 的 DSH 进程，卸载旧包：`dsh plugin --profile <p> remove @heluo/forge-enterprise` 与 `dsh plugin --profile <p> remove @heluo/forge-engineering`。旧包内嵌成员随包卸载；独立安装的旧插件按实际安装行同样处理。
2. 用 `dsh --profile <p> --dump-config` 核对旧行 ID 不再出现。无法清理干净或不确定旧安装状态时，按[安装、首启与更新](../../../../docs/architecture/public-enterprise-bundle.md#43-安装首启与更新)处理。
3. 按正常流程安装新交付（桌面应用为重新启动并完成首启）。已登记的旧版 `heluo-forge` 命令行指向旧包内路径（`node_modules/@heluo/forge-enterprise/node_modules/@heluo/forge-iam/bin/heluo-forge.mjs`），旧包卸载后失效，新交付安装时重新登记；终端管理员密钥预置按 §2 重新执行。

受管原位替换（`--maintenance`）仅适用于同一包名的版本更新，不适用于跨包名迁移。

## 4. 失败处理

| 回显 | 处理 |
|---|---|
| `PUBLIC_UNSAFE` / `PUBLIC_INCOMPLETE` | 停止。公版含敏感样本、非中性补丁或未通过包体闭包检查，按源提交排查后用新的版本 tag 重建 |
| `CONFIG_INVALID` / `CONFIG_UNKNOWN_KEY` | 按字段修正发布环境的配置；未知键不写入 |
| `CONFIG_PERMISSIONS` | 本地演练的配置文件 `chmod 600` 后重试 |
| `CONFIG_UNREADABLE` | 检查配置是否存在及可读，不在共享报告中复制文件路径 |
| `IAM_VALIDATOR_MISMATCH` / `NACOS_RUNTIME_MISMATCH` | 公版与构建环境来自不同源提交；从同一个 tag 提交重新构建 |
| `OUTPUT_INSIDE_REPO` / `OUTPUT_EXISTS` | 换仓库外的新目录；不删除或覆盖已有文件 |
| `VERIFY_FAILED` / `ARCHIVE_FAILED` | 保留现场和脱敏错误，按运行明细定位后重跑；失败不发布任何产物 |
| 凭据存储不可用 | 核对目标机 SQLite、目录权限、磁盘空间和配套 keyring |
| `IAM_CLIENT_AUTH_UNVERIFIED` | 核对实际 Host 的凭据目录、命名空间及目标绑定，按 §2 补预置 |
| `IAM_CLIENT_AUTH_CHANGED` / `IAM_CLIENT_AUTH_CONTEXT_INVALID` | 核对配置和密钥版本，再用新会话登录 |

## 5. 允许的输出与证据

- 脱敏报告可以出现配置键名、profile 名、版本号、摘要前缀、成功/失败结论、文件清单。
- 脱敏报告不得包含配置值、密钥、令牌、完整配置文件、本机绝对路径或未脱敏的原始错误；原始构建输出仍可能包含路径，不能直接作为脱敏报告。
- 应保留：源提交、tag 与构建号、配置的键名、插件包与 ZIP 摘要、安装回执、应用内设置页的确认结果。
- 企业内实测记录：宿主版本与架构、桌面平台、是否离线、升级/回退、数据保留。
- IAM 联调记录所登记方法、新登录和首轮正常计划续期。确认 `refresh-committed` 后会话仍为 `ready`；真实环境和各目标平台的安装均需实际取证。

## 6. 边界

- 官方 DSH 宿主原样使用；不重签、不公证、不修改官方载荷。
- 构建只写入声明的配置位置，输出目录须在仓库之外。必填配置缺失或输出目录非空时停止。
- 随包交付的密钥只有密文。构建输入含 IAM 客户端密钥或其他密钥时，资产包以 `secrets/` 密钥清单交付：每个密钥一个 `0600` 的加密文件，IAM 客户端密钥 `iam-client-secret.txt` 的绑定并入清单。应用首次启动核对清单并逐条写入本机凭据库，成功后删除密钥文件；受管安装的 Linux DEB 无权改动安装目录，加密文件保留并由系统包继续管理。解密的密钥材料随安装器分发，取得包的人可以解出密钥：含密钥制品仅经获准且按收件人授权的渠道分发。轮换后如需继续随包分发，用新密钥重新构建。未随包交付的密钥由终端管理员按 §2 预置，配置文件使用非秘密引用。 [Linux DEB 密钥边界](../../../../docs/design/services/desktop-shell.md#6-权限凭据与数据)
- 回调端口默认 `0`（系统分配），这是生产形态；固定端口只是 IAM 要求精确登记时的兼容选项，不是交付前提。
- 本交付只供企业内部使用，不对外分发。
- 真实 IAM 登录、PKCE、回调、个人 Key、运行期挂载、目标平台与企业网络属于企业实测项，本地工具通过不代表企业联调完成。
