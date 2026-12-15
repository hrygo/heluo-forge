# IAM 本地模拟验收指南

在具备下列工具的隔离测试环境启动 DSH，使用模拟 IAM 验证登录、身份与令牌读取、网关配置和退出。脚本从当前 `HEAD` 打包企业插件，因此不包含未提交的修改，也不改动现有 DSH 配置或正在运行的验收环境。 [各平台的已验证范围](../../../docs/design/README.md#22-实现与验证入口)

身份与令牌读取、业务凭据存取的接口说明见[凭据接入指南](<credential-access.md>)；[issue #260](https://github.com/hrygo/heluo-forge/issues/260) 汇总开发者入口。

模拟 IAM 通过测试环境的回环地址提供服务。凭据插件的 `storeDirectory` 指向隔离的 SQLite 值级加密存储，IAM 通过组合注入的联合存储服务执行门禁。真实企业身份、授权和撤销须在目标环境取证。使用接入真实上游的测试网关时，对话可能产生费用。

模拟登录默认使用 `http://127.0.0.1:` 回调前缀：插件为每次登录临时建立回环监听，端口由系统分配。企业 IAM 的回调登记和实际行为需在对应环境核验。

## 准备

- 完整仓库与 DSH 命令行宿主；`dsh` 需位于 `PATH`，也可设置 `DSH_BIN` 指向可执行文件。
- 仓库 `.node-version` 指定版本的 Node.js，以及 `bash`、`npm`、`python3`、`git` 和 `tar`。在仓库根目录使用 `node --version`、`dsh --version` 和 `git status --short` 检查环境与提交状态。
- 如需验证模型对话，准备本机 OpenAI 兼容网关（例如 CLIProxyAPI），确认 `/v1/models`、对话接口、模型与访问 Key 可用。仅验证 IAM 登录、读取和退出时可跳过网关配置。Key 在本机账号页录入，不写入配置文件、命令或聊天。

隔离脚本支持以下环境变量：

| 变量 | 默认值 | 用途 |
|---|---|---|
| `IAM_UAT_HOST_PORT` | `48388` | DSH Host 端口 |
| `IAM_UAT_ENTRY_PORT` | `48389` | 测试入口端口，须与 Host 端口不同 |
| `IAM_UAT_CALLBACK_PORT` | `0` | 登录回调端口；`0` 表示系统分配，固定端口须为 1024–65535 |
| `IAM_UAT_GATEWAY` | `http://127.0.0.1:8317/v1` | 预填网关地址；仅支持 `127.0.0.1` 上以 `/v1` 结尾的 HTTP 地址 |

## 启动

在仓库根目录打开终端，执行以下命令并保持终端运行。脚本创建系统临时目录，通过 `git archive HEAD` 制作源码快照，在隔离 profile 安装企业插件，只把凭据存储目录和身份提供方指向隔离副本。`npm install` 可能需要访问已配置的包源。

```sh
bash scripts/probe/run-iam-local-uat.sh
```

非交互自检（检查打包与宿主启动，不覆盖登录或凭据写入门禁）：

```sh
IAM_UAT_SMOKE=1 bash scripts/probe/run-iam-local-uat.sh
```

脚本先检查 `node`、`npm`、`python3`、`git`、`tar` 与 `dsh`；Node 与仓库 `.node-version` 不一致时给出警告。`SMOKE OK` 表示入口 `/health` 返回 200，脚本随即停掉宿主与模拟 IAM。

构建和安装完成后，脚本打印隔离目录；宿主启动后会打印测试入口和本次的回调端口形态（系统分配或固定值）。在本机浏览器打开入口；宿主尚未就绪时稍等并刷新。入口只监听 `127.0.0.1`，跳转地址中的一次性访问参数属于本地会话信息，不要分享。另开终端可检查 `curl -i http://127.0.0.1:48389/health`；若自定义了入口端口，替换其中的 `48389`。`200` 表示宿主已给出访问入口。

## 手动验证

1. 首次进入后选择开始，用模拟企业账号登录；浏览器完成回调后应进入凭证步骤。回调端口只在该次尝试期间开放；监听行为可用下方自动用例验证。
2. 登录后、退出前，可按[读取隔离会话](#读取隔离会话)在另一个终端检查当前身份和访问令牌。只验证 IAM 时可跳过网关配置。
3. 需要验证模型对话时，检查网关地址，输入本机网关的 Key 并保存。Key 仅输入本机页面，不要截图或粘贴给他人；测试凭证写入隔离目录中的 SQLite 存储，停止进程不会自动删除。
4. 完成网关配置后，等待或手动刷新模型列表，确认显示网关提供的模型；选择模型发送一条不含敏感信息的测试消息，确认收到回复。模型是否可用取决于本机网关和上游服务；失败时检查网关认证、模型和上游状态，不记录 Key。
5. 如需观察令牌刷新，在登录状态下保持会话并等待模拟 access token 接近 120 秒有效期后再操作，观察会话仍可用；要证明刷新请求本身发生，使用下方自动探针，单凭页面状态不能证明。
6. 在“设置 → 企业账号”退出，确认账号显示未登录、企业模型不再可选，尝试访问模型时提示重新登录。重新登录可继续验证；凭证是否仍可用以页面显示为准。

退出检查后，在启动终端按 `Ctrl+C` 停止本次宿主和模拟 IAM。脚本会打印隔离目录；确认不再需要后，可按本机习惯删除该目录。重新执行会创建新目录和新状态，不影响原有配置。

## 读取隔离会话

登录完成后、停止宿主前，另开终端运行下列命令。源码 CLI 需先安装或链接工作区依赖，代码版本应与打包进 Host 的 `HEAD` 一致。未安装依赖时，可在仓库根目录运行 `node scripts/link-workspace.mjs` 离线建立同仓包链接。

将 `<隔离目录>` 替换为脚本打印的目录；如果启动时修改了 `IAM_UAT_HOST_PORT`，同时替换示例中的 `48388`。

```sh
HELUO_FORGE_STORE_DIRECTORY='<隔离目录>/dsh/credentials' \
  node packages/forge-core-iam/bin/heluo-forge.mjs auth whoami --json
HELUO_FORGE_STORE_DIRECTORY='<隔离目录>/dsh/credentials' \
  HELUO_FORGE_IAM_URL=http://127.0.0.1:48388 \
  node packages/forge-core-iam/bin/heluo-forge.mjs auth token
```

第一条读取本地身份快照；登录成功时 `signedIn` 为 `true`。第二条通过本机 Host 桥获取令牌，Host 可按需刷新；输出为测试令牌，不要记录或分享。退出成功后再次读取身份，`signedIn` 应为 `false`。读取失败时检查错误码；`whoami` 的退出码为 0 不单独证明已登录。接口与错误处理见[凭据接入指南](<credential-access.md>)。

## 负向验证

回环监听与端口拒绝可通过以下路径验证，均不依赖真实模型。

- **端口被占用时拒绝登录**：先用 `node -e "require('node:net').createServer().listen(17890,'127.0.0.1')"` 占住 `17890`，再用 `IAM_UAT_CALLBACK_PORT=17890 bash scripts/probe/run-iam-local-uat.sh` 启动。点击登录应立即提示“登录回调端口被占用，暂时无法登录”，不跳转、不改用宿主端口（`48388`）。
- **尝试过期后回调失效**：回调尝试默认在 `attemptTimeoutSeconds`（300 秒）后过期，监听也随之关闭。手工验证需要等待，通常交给单元用例覆盖，不必在 UAT 里空等。

## 目标机验证（已打包交付包）

在交付包所在的测试机上运行 `scripts/probe/mock-iam-gateway.mjs`。macOS、Linux 和 Windows 共用这一个脚本，只依赖仓库 [.node-version](../../../.node-version) 指定版本的 Node.js 标准库。也可只复制脚本到测试机，再运行 `node mock-iam-gateway.mjs`。服务和测试客户端须在同一台机器或同一个来宾系统内运行，两个服务均只监听 `127.0.0.1`。

### 启动模拟服务

在仓库根目录启动并保持终端开启。

| 平台 | 默认启动命令 |
|---|---|
| macOS、Linux | `./scripts/probe/mock-iam-gateway.mjs` |
| Windows PowerShell | `node .\scripts\probe\mock-iam-gateway.mjs` |

| 环境变量 | 默认值 | 用途 |
|---|---|---|
| `MOCK_IAM_HOSTNAME` | `127.0.0.1` | Discovery 端点和 ID Token issuer 使用的主机名。填 ASCII 主机名，端口单独配置 |
| `MOCK_IAM_PORT` | `5599` | IAM 监听及发布端口 |
| `MOCK_GATEWAY_PORT` | `5600` | 模拟网关端口，默认 base URL 为 `http://127.0.0.1:5600/v1` |
| `MOCK_GATEWAY_HOSTNAME` | `127.0.0.1` | 发布给交付包的网关主机名；监听仍在回环地址，需要域名时配套静态 hosts |
| `MOCK_GATEWAY_PREFIX` | `/v1` | 网关模型目录与对话的路径前缀，例如 `/gateway/v1` |
| `MOCK_GATEWAY_MODELS` | `mock-chat-1` | 逗号分隔的模拟模型清单，首个作为 `plugin.iam.defaultModel` |
| `MOCK_CLIENT_ID` | `heluo-local-uat` | 测试客户端 ID |
| `MOCK_SUBJECT` | `E1001` | 模拟用户主体 |
| `MOCK_IAM_INTERACTIVE` | 未设置 | 设为 `1` 时启用登录和 MFA 表单及独立业务浏览器入口 |
| `MOCK_IAM_ACCESS_TTL_SECONDS` | `3600` | 模拟访问令牌有效期，单位为秒 |
| `MOCK_IAM_CLIENT_SECRET` | 未设置 | 机密客户端测试用的合成值，支持 `client_secret_basic` 和 `client_secret_post` |
| `MOCK_IAM_LOG` | 未设置 | 设为 `1` 时按请求输出单行日志（方法、路径、状态、耗时），不含查询凭据与请求体 |
| `MOCK_IAM_PRINT_CONFIG` | 未设置 | 设为 `1` 或传 `--print-config` 时只输出制作期配置块，不监听端口 |

Discovery 也接受任意以 `/.well-known/openid-configuration` 结尾的路径，例如交付包中带前缀的 `/esc-sso/oidc/.well-known/openid-configuration`。无论请求路径如何，文档里的授权、换票与 JWKS 端点都指向发布 issuer 的根路径。

端口、客户端 ID 与认证模式确定后，用 `MOCK_IAM_PRINT_CONFIG=1` 或 `--print-config` 让脚本输出对应的配置块，避免手工改写端口时不同步：

```sh
node scripts/probe/mock-iam-gateway.mjs --print-config
```

### 配置来源与运行期覆盖

`plugin.iam.*` 这些发布配置键是**制作期**输入：员工包构建把它们写进交付包的统一配置文件 `enterprise-config.json`，安装时复制到 profile；键只有这一个名字，没有 `HELUO_IAM_*` 环境变量。已打包交付包中这些取值优先于运行期环境变量，只改进程环境（例如 Windows 的 `setx` 或当前 PowerShell 会话）不会让应用改指向模拟服务，登录会直接以 `IAM_UNREACHABLE` 失败。

让已打包交付包指向模拟服务有两种做法。

- **制作期**：按下面给出的配置块重新制包，随包资产与安装器的预置逻辑会一并带上模拟地址。
- **运行期**：在目标 profile 的用户补丁层 `<DSH_HOME>/profiles/<profile>/cordis.patch.yml` 增加 `- id: heluo-iam` 条目，字段与交付包中的同名条目保持一致，只把 `discoveryUrl` 和 `managedModels.baseURL` 改为模拟服务地址；写入前备份原文件，改完重启应用。该覆盖只影响模拟验收，不改变交付包内的资产。

切换 `public` 与 `confidential` 模式后，旧的授权记录会因客户端认证上下文不匹配而报 `IAM_CLIENT_AUTH_CONTEXT_INVALID`，重新登录一次即可；登录完成前执行 `client-secret set` 会被绑定门禁以 `IAM_CLI_BINDING_MISMATCH` 拒绝，机密模式的合成密钥须随包预置或由安装器预置，不能在登录前用 CLI 补写。

### 使用静态 hosts 域名

交付包需要经域名访问模拟 IAM 时，在测试机中以管理员权限加入专用测试映射。在 macOS、Linux 编辑 `/etc/hosts`，在 Windows 编辑 `%SystemRoot%\System32\drivers\etc\hosts`。

```text
127.0.0.1 iam.forge.test
```

macOS、Linux 在仓库根目录运行以下命令。

```sh
MOCK_IAM_HOSTNAME=iam.forge.test ./scripts/probe/mock-iam-gateway.mjs
```

Windows 在仓库根目录打开 PowerShell 运行以下命令。

```powershell
$env:MOCK_IAM_HOSTNAME = 'iam.forge.test'
node .\scripts\probe\mock-iam-gateway.mjs
```

### 验证端点与交付包

在另一终端检查 Discovery 和 JWKS。Windows PowerShell 用 `curl.exe`。采用默认回环配置时，将示例中的域名替换为 `127.0.0.1`。

```sh
curl --fail --include http://iam.forge.test:5599/.well-known/openid-configuration
curl --fail --include http://iam.forge.test:5599/jwks
```

两个请求应返回 HTTP 200。Discovery 的 `issuer` 和各 IAM 端点应使用启动时发布的主机名与端口，JWKS 应包含 RS256 公钥。

下面是制作期配置块，各键的含义见[企业配置声明](../../../services/forge-desktop/enterprise-config.mjs)中对应键的 `description`（仓库根目录运行 `node scripts/env-contract.mjs report` 可列出全部键）；也可由 `--print-config` 按当前端口生成。Discovery 提供 issuer 和 IAM 端点，`public` 模式使用无密钥换票。默认回环模式或改用其他端口时，同步修改 Discovery URL 与网关地址。

```dotenv
plugin.iam.authMode=public
plugin.iam.clientId=heluo-local-uat
plugin.iam.discoveryUrl=http://iam.forge.test:5599/.well-known/openid-configuration
plugin.iam.allowInsecureHttp=true
```

如果测试包需要预置模拟网关，设置 `plugin.iam.managedModels.baseURL`、`plugin.iam.defaultProvider=enterprise` 和 `plugin.iam.defaultModel`。网关的发布地址由 `MOCK_GATEWAY_HOSTNAME`、`MOCK_GATEWAY_PORT` 和 `MOCK_GATEWAY_PREFIX` 决定，`--print-config` 输出的 base URL 已包含三者；使用主机名时按上一节加入静态 hosts 映射，监听仍在回环地址。模型清单由 `MOCK_GATEWAY_MODELS` 提供，`/models` 返回全部条目，对话请求的 `model` 原样回显，默认模型取清单首项。

测试交付包是桌面包：安装后首次启动时应用自行装入企业插件，登录在应用内完成，步骤见[桌面内登录与业务浏览器会话](#桌面内登录与业务浏览器会话)。回调端口为 `0` 时由系统分配。如需验证模拟网关，录入非空测试 Key；模型列表应出现 `mock-chat-1`，发送消息应收到模拟回复。

### 桌面内登录与业务浏览器会话

Apple Silicon Mac 可从源码仓库启动已构建的模拟桌面包。

```sh
bash scripts/probe/run-desktop-iam-uat.sh /path/to/mock-desktop-arm64.dmg
```

测试包配置使用 `heluo-local-uat`、预置的合成客户端凭据、`http://127.0.0.1:15599/.well-known/openid-configuration` 和 `http://127.0.0.1:15600/v1`。脚本只读挂载镜像，使用包内 Node 启动模拟 IAM 和网关，并通过隔离目录启动 App。业务浏览器入口为 `http://127.0.0.1:15599/mock/business`。测试需要 `15599`、`15600`、`30810` 三个端口。退出 App 或在终端按 `Ctrl+C` 停止本轮测试，终端打印的隔离目录保留日志和合成数据。

#### 手动启动模拟服务

在桌面交付包所在的测试机上启用交互模式。桌面包与模拟服务配置相同的端口，IAM 地址使用字面回环 IP。以下命令使用默认端口和 90 秒的访问令牌有效期。

```sh
MOCK_IAM_INTERACTIVE=1 MOCK_IAM_ACCESS_TTL_SECONDS=90 node scripts/probe/mock-iam-gateway.mjs
```

如测试包使用机密模式，在启动命令中加上 `MOCK_IAM_CLIENT_SECRET=mock-local-secret`，并通过 IAM 客户端凭据入口为隔离测试实例预置同一个合成值。

1. 设置 `HELUO_DESKTOP_IAM_MOCK=1`，使用独立的 DSH 数据、凭据和桌面用户数据目录启动模拟交付包。若联调包附带 `run-iam-uat.sh`，使用该脚本准备隔离环境并启动 App。
2. 在小原 Work 桌面端打开登录，在应用内依次输入账号 `mock-user`、密码 `mock-password` 和 MFA 验证码 `123456`。有效回调后认证窗口自动关闭，桌面账号显示已登录，默认模拟主体为 `E1001`。
3. 同一台机器的普通浏览器打开 `http://127.0.0.1:5599/mock/business`，用相同账号与验证码登录。确认页面显示相同主体，再选择“退出业务会话”，应回到浏览器登录表单。记录退出时间。端口以本次联调包配置为准。
4. 保持桌面应用开启，等待退出后首次计划续期。使用默认刷新配置时，90 秒有效期的后台续期约每 45 秒触发一次。从 `DSH_HOME` 下的 `logs/forge-iam-session-renewal.jsonl` 核对同一 `renewalId` 的 `renewal-fired` 和 `refresh-committed`，确认触发时间晚于业务退出时间。确认桌面保持已登录，再从工作台发起一条新请求并取得模拟回复。

### Linux DEB 静态 hosts 验收

在仅有回环网络的 Linux 测试环境中，用全新的普通用户目录验证 DEB 首启与桌面交互。静态映射写在该环境的 `/etc/hosts`。记录发行版、架构和桌面启动方式。

1. 核对 DEB 的版本、架构和 SHA-256。统一构建制品须与同一发布运行的员工包来源回执一致。用 `dpkg-deb --contents "$deb"` 核对成品里的密钥交付：员工包带密钥清单时，`secrets/` 下恰有 `secrets-delivery.json` 与它列出的密钥文件，没有清单未列的文件；旧包则是加密的 `iam-client-secret.txt` 与 `client-secret.json` 成对出现，或两者都不在。DEB 回执的 `clientSecretEmbedded` 与 `secretEmbedded` 须与员工 ZIP 的清单一致。DEB 保留密文（[#833](https://github.com/hrygo/heluo-forge/issues/833)），首启入库后文件留在原处。独立测试构建记录实际构建环境和提交。用包管理器安装到默认目录 `/opt/Heluo Forge Enterprise`。记录目录与随包交付文件的属主和权限，以及 `dpkg -V heluo-forge-enterprise` 的初始结果；包里带密钥文件时，以运行桌面壳的普通账号确认读得到 `secrets/` 下的密文。
2. 按[静态 hosts 示例](#使用静态-hosts-域名)配置回环映射。用 `getent hosts iam.forge.test` 检查示例域名，也用 `getent hosts` 核对待验 Discovery 域名映射前后的结果。
3. 按[模拟服务步骤](#启动模拟服务)启动测试 IAM 和网关。复测正式 DEB 时，Discovery 夹具按随包配置监听对应回环端口，返回公开 OIDC 元数据和匹配的客户端认证方式。使用匿名 GET 核对 Discovery 和 JWKS，再按实际入口记录请求结果。需要登录时使用合成账号与测试凭据。
4. 从桌面入口以普通用户启动。观察首启安装完成和内置 DSH 工作台就绪。保密客户端的密钥随包交付时，首启由安装器自动入库：核对首启日志里的密钥结论，以及凭据库中该引用可解、安装目录里的密文仍在。未随包交付时，先按目标员工用户预置测试密钥，再完成首次 IAM 登录；预置命令可用随包的 `/opt/Heluo Forge Enterprise/resources/primary-runtime/dependencies/node/bin/node` 执行。退出后再启动并核对会话复用。复查安装目录与交付文件的属主、权限和 `dpkg -V` 结果。 [管理员预置与轮换](credential-access.md#9-管理员预置与轮换-iam-客户端密钥)
5. 在工作台点击以新窗口方式打开的同源链接，核对当前视图、查询参数和片段。复制账号菜单诊断、对话文本和合成 PNG，从系统剪贴板读回。将系统剪贴板的文本和截图分别粘贴到对话输入框，核对文本和图片附件预览。
6. 记录制品来源、解析结果、Discovery 状态、首启与交互结论，按下节清理测试环境。真实企业 IAM 按[打包计划](../../../docs/plans/2026-11-19-desktop-bundle-packaging.md#v0138-linux-deb-验收)在目标机单独取证。

### 停止与清理

在模拟器终端按 `Ctrl+C`，删除本次添加的静态 hosts 条目。在本次 Windows PowerShell 中执行 `Remove-Item Env:MOCK_IAM_HOSTNAME` 可恢复该会话的默认配置。测试交付包产生的本地数据按隔离 profile 管理。

模拟 IdP 使用明文 HTTP 和合成身份，令牌状态只保存在进程内。客户端可将测试令牌写入本地凭据存储。企业身份、授权策略与配额由真实 IAM 与网关验证，取证时使用本指南的读取路径矩阵。

## 读取路径矩阵

四类访问令牌读取入口的调用方式和门禁如下：

| 读取路径 | 入口 | 行为与门禁 |
|---|---|---|
| 离线 CLI | `heluo-forge auth token` | 独立进程只读本地记录，不刷新，也不校验 Host 的发行者、客户端或 resource 配置 |
| Host 服务 | `ctx.iam.getAccessToken()` | 核验 Host 上下文，可在受信存储上按需刷新 |
| 同源 HTTP | `POST /api/forge-iam/token` | 经 Connection 鉴权与请求头检查后调用 Host |
| 本机桥接 | `POST /api/forge-iam/bridge/token` | 校验回环来源与能力值后调用 Host；配置 `HELUO_FORGE_IAM_URL` 的 CLI 还会回读存储核验会话 |

身份读取使用 `heluo-forge auth whoami`、`ctx.iam.getSession()` 或 `GET /api/forge-iam/session`，不返回令牌。CLI 读取本地记录，Host 与 HTTP 返回 Host 会话视图，二者可能暂时不同。

矩阵用例 `node --test packages/forge-core-iam/test/read-paths-matrix.test.mjs` 使用合成 SQLite 会话。测试结果适用于本次运行的环境，不能以模拟的平台标识代替其他平台或宿主的验证证据。

各平台使用同一 SQLite 后端，CLI 与插件共用存储目录解析；`HELUO_FORGE_STORE_DIRECTORY` 可为 CLI 指定隔离目录。当前已验证范围以[设计索引](../../../docs/design/README.md#22-实现与验证入口)为准。

## 自动验证与排障

### 自动验证

回调监听的生命周期由单元用例确定性覆盖，不依赖浏览器时序：

```sh
node --test packages/forge-core-iam/test/callback-port.test.mjs
```

该组用例覆盖系统分配端口、固定端口、端口被占用时拒绝且不回落、回调结束后释放端口、客户端挂起连接不能拖住释放、Host 与路径与非回环对端的拒绝，以及 IPv6 回环的真实请求。

无需手动提供 Key 的宿主组合探针使用模拟 IAM、模拟模型网关和内存存储，验证模型目录、对话、令牌刷新及退出后的拒绝：

```sh
node scripts/probe/run-iam-managed-models-probe.mjs
```

探针需要已安装的 DSH；如 `dsh` 不在 `PATH`，可通过 `DSH_BIN` 指定。需要显式指定宿主模块目录时使用 `DSH_NODE_MODULES`，具体发现规则见 `scripts/lib/dsh-probe-runtime.mjs`。探针不是浏览器 GUI 或真实上游验收。

### 排障

- **端口冲突**：更换 `IAM_UAT_HOST_PORT` 和 `IAM_UAT_ENTRY_PORT` 后重新启动；不要结束其他人的进程。
- **宿主找不到或无法启动**：核对 `dsh --version`、`DSH_BIN` 和终端输出；该步骤未安装 DSH。
- **登录提示“登录回调端口被占用”**：仅当把 `IAM_UAT_CALLBACK_PORT` 固定到已被占用的端口时出现；去掉该变量即回到系统分配。
- **回调页返回 403 或 404**：Host 或路径与监听地址不一致，通常是手工改写地址或代理改写 `Host`；用脚本打印的入口重新发起，不要手工拼接回调 URL。
- **未登录或尚未保存凭证时无法获取模型**：先完成模拟登录并保存网关凭证，这是预期门禁。只运行 `packages/forge-core-iam/scripts/mock-oidc.mjs` 不会提供本指南的测试存储，不能单独解除正式组合的门禁。
- **无法获取列表或对话失败**：确认网关地址以 `/v1` 结尾、服务正在监听、Key 和上游模型可用；未授权的 `/v1/models` 返回 401 只能证明服务可到达，不能证明 Key 正确。
- **重新运行后需要重新填写**：脚本每次创建新的隔离目录，不自动复用以前的存储。停止宿主后原目录保留：凭据在脚本打印的 `dsh/credentials` 下以 SQLite 值级加密库 `credentials.sqlite` 保存，密钥在其兄弟目录 `dsh/credentials.keys` 的 `keyring.json`；两目录权限为 0700，属主为当前用户，跨宿主停止不会自动清除。确认不再需要后只删除本次运行打印的隔离目录（`rm -rf -- '<目录>'`），不要按通配删除其它目录；删除前确认没有其它进程仍在使用该目录。

如需验证未提交的源码修改，先形成可供测试的提交或独立可审阅快照；`git archive HEAD` 不包含工作区修改。
