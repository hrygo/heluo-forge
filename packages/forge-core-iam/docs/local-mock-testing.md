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

在交付包所在的测试机上运行 `scripts/probe/mock-iam-gateway.mjs`。macOS、Linux 和 Windows 共用这一个脚本，只依赖仓库 [.node-version](../../../.node-version) 指定版本的 Node.js 标准库。也可只复制脚本到测试机，再运行 `node mock-iam-gateway.mjs`。默认的模拟服务只监听 `127.0.0.1`，测试客户端须与它同机或位于同一来宾系统。已有独立网关地址时，可设 `MOCK_GATEWAY_URL` 只保留本机模拟 IAM，见下表。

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
| `MOCK_GATEWAY_PORT` | `5600` | 内置模拟网关的监听端口，默认 base URL 为 `http://127.0.0.1:5600/v1`；与 `MOCK_GATEWAY_URL` 互斥 |
| `MOCK_GATEWAY_HOSTNAME` | `127.0.0.1` | 发布给交付包的内置模拟网关主机名；监听仍在回环地址，需要域名时配套静态 hosts；与 `MOCK_GATEWAY_URL` 互斥 |
| `MOCK_GATEWAY_PREFIX` | `/v1` | 内置模拟网关的模型目录与对话路径前缀，例如 `/gateway/v1`；与 `MOCK_GATEWAY_URL` 互斥 |
| `MOCK_GATEWAY_MODELS` | `mock-chat-1` | 逗号分隔的模拟模型清单，首个作为 `plugin.iam.defaultModel`；设置 `MOCK_GATEWAY_URL` 时仅用于显式给出默认模型偏好 |
| `MOCK_GATEWAY_URL` | 未设置 | 用户提供的完整网关 base URL，例如 `https://gateway.example/v1`。设置后只启动模拟 IAM，不再启动内置模拟网关；须为绝对 `http`/`https` URL，不带凭据、查询或片段 |
| `MOCK_CLIENT_ID` | `heluo-local-uat` | 测试客户端 ID |
| `MOCK_SUBJECT` | `E1001` | 模拟用户主体 |
| `MOCK_IAM_INTERACTIVE` | 未设置 | 设为 `1` 时启用登录和 MFA 表单及独立业务浏览器入口 |
| `MOCK_IAM_ACCESS_TTL_SECONDS` | `3600` | 模拟访问令牌有效期，单位为秒 |
| `MOCK_IAM_CLIENT_SECRET` | 未设置 | 机密客户端测试用的合成值，支持 `client_secret_basic` 和 `client_secret_post` |
| `MOCK_IAM_LOG` | 未设置 | 设为 `1` 时按请求输出单行日志（方法、路径、状态、耗时），不含查询凭据与请求体 |
| `MOCK_IAM_PRINT_CONFIG` | 未设置 | 设为 `1` 或传 `--print-config` 时只输出制作期配置块，不监听端口 |

Discovery 也接受任意以 `/.well-known/openid-configuration` 结尾的路径，例如交付包中带前缀的 `/esc-sso/oidc/.well-known/openid-configuration`。无论请求路径如何，文档里的授权、换票与 JWKS 端点都指向发布 issuer 的根路径。

### 使用用户提供的网关地址

`MOCK_GATEWAY_URL` 把 `--print-config` 的 `plugin.iam.managedModels.baseURL` 指向用户给出的地址（规范化后去掉路径末尾的 `/`），并让脚本继续用本机模拟 IAM 提供 Discovery、登录和令牌。这样可在真机验收中把登录链路留给模拟 IAM、把模型调用交给现有测试网关；脚本不探测该地址、不代理请求，也不管理其凭据，模型目录、鉴权与上游可用性由该网关及其管理员配置决定。

```sh
MOCK_GATEWAY_URL=https://gateway.example/v1 MOCK_IAM_HOSTNAME=iam.forge.test MOCK_IAM_PORT=5599 \
  node scripts/probe/mock-iam-gateway.mjs --print-config
```

此模式不监听 `MOCK_GATEWAY_PORT`；设置 `MOCK_GATEWAY_HOSTNAME`、`MOCK_GATEWAY_PORT` 或 `MOCK_GATEWAY_PREFIX` 中任一项会启动失败，避免同一个地址有两套来源。默认不输出 `plugin.iam.defaultModel`（模型目录以该网关的 `/models` 为准）；需要制作期默认模型偏好时同时设置 `MOCK_GATEWAY_MODELS`，其首项写入 `defaultModel`。不设置 `MOCK_GATEWAY_URL` 时，以下内置网关的地址、前缀与模型清单说明继续适用。

端口、客户端 ID 与认证模式确定后，用 `MOCK_IAM_PRINT_CONFIG=1` 或 `--print-config` 让脚本输出对应的配置块，避免手工改写端口时不同步：

```sh
node scripts/probe/mock-iam-gateway.mjs --print-config
```

### 配置来源与运行期覆盖

`plugin.iam.*` 这些发布配置键是**制作期**输入：员工包构建把它们写进交付包的统一配置文件 `enterprise-config.json`，安装时复制到 profile；键只有这一个名字，没有 `HELUO_IAM_*` 环境变量。已打包交付包中这些取值优先于运行期环境变量，只改进程环境（例如 Windows 的 `setx` 或当前 PowerShell 会话）不会让应用改指向模拟服务，登录会直接以 `IAM_UNREACHABLE` 失败。

让已打包交付包指向模拟服务有两种做法。

- **制作期**：按下面给出的配置块重新制包，随包资产与安装器的预置逻辑会一并带上模拟地址。
- **运行期**：先备份，再在目标 profile 的补丁层 `<DSH_HOME>/profiles/<profile>/cordis.patch.yml` 增加 `- id: heluo-iam` 条目并重启应用。采用统一企业配置 `.heluo-enterprise-config.json` 的包，随包 `heluo-iam` 行只有 `configFrom: unified-file`，字段来自该文件的 `config.iam`；运行期条目必须保留 `configFrom: unified-file`，只覆盖两个地址：

  ```yaml
  - id: heluo-iam
    config:
      configFrom: unified-file
      discoveryUrl: http://127.0.0.1:15599/.well-known/openid-configuration
      managedModels:
        baseURL: http://127.0.0.1:15600/v1
  ```

  DSH 的补丁层对同名行的 `config` 是整段替换，不是深合并。只写 `discoveryUrl` 和 `managedModels` 会连 `configFrom` 一起丢掉，插件拿不到 `clientId`、`authMode` 等字段而以 `IAM_UNCONFIGURED` 失败，界面只表现为登录失败。不要把统一文件里的 `authMode`、`clientId`、`scopes` 等字段抄进补丁 config 来代替 `configFrom`。较早的交付包把 IAM 字段内联在随包 `cordis.patch.yml` 的 `heluo-iam` 行里；这类包须从随包行整段复制 config 再改两个地址，不能加 `configFrom`。补丁只影响该 profile，不改变交付包内资产。

切换 `public` 与 `confidential` 模式会改变客户端认证上下文：旧的授权记录会因不匹配在启动时触发 `IAM_CLIENT_AUTH_CONTEXT_INVALID`，界面显示授权失效或「登录需要处理」；在界面点「登录」重新登录一次即可。`confidential` 模式在登录前必须已有与统一配置中 issuer、clientId、clientSecretRef 和 clientAuthMethod 匹配的合成客户端密钥：可由测试包预置，也可按「手动启动模拟服务」用随包的 Node 入口预置。直接用 `node` 运行该 profile 的 `heluo-forge.mjs client-secret set`（不设置 `HELUO_FORGE_CLI_MANAGEMENT`、不传内部的 `--managed-client-secret`）调用普通客户端密钥写入，不做受管 CLI 的绑定校验。已安装的 `heluo-forge` 启动器则会在调用此子命令时自动注入 `--managed-client-secret` 与 `HELUO_FORGE_CLI_MANAGEMENT` 证明，按 Host 绑定回执校验；缺失或不匹配时报 `IAM_CLI_BINDING_MISMATCH`。不要把已安装的 `heluo-forge client-secret set` 当作不受门禁的普通入口，也不要为绕过这个错误修改环境变量或伪造证明；本机模拟按下面的完整 Node 示例命令预置，真实环境按受管绑定流程处理。同一 ref 的 issuer、clientId 或认证方式探到不同值时要走 `client-secret replace`，见[管理员预置与轮换](credential-access.md#9-管理员预置与轮换-iam-客户端密钥)。

### 已安装测试包的首启与升级

换包首启时，若内嵌 DSH 版本改变，桌面壳先把旧 profile 归档到 `<DSH_HOME>/profiles/<profile>.bak-<时间戳>` 再重建当前 profile；旧 profile 里的本地 `link:` 依赖、bundle 增删和 `cordis.patch.yml` 覆盖不会自动带到新 profile。升级前退出应用，并备份旧应用、`<DSH_HOME>/profiles/<profile>` 与桌面 userData（macOS：`~/Library/Application Support/@heluo/forge-desktop`），升级后不要把旧补丁整份复制回来。首启日志在 userData 的 `logs/first-run.log`，成功后记录在 `<userData>/first-run.json`。

安装器在预置 IAM 客户端密钥时，用交付包 `enterprise-assets` 的交付清单绑定的 `discoveryUrl` 做 Discovery，不读 profile 的用户补丁。即使已把 `heluo-iam` 指到模拟 IAM，从状态页点「重试」仍会以 `FIRST_RUN_FAILED（安装器 IAM_DISCOVERY_FAILED）` 停在等待企业网络。这个失败发生前 profile 已生成，安装器日志的结论为 `already-installed`。在只做本地 mock 验收的机器上，可退出应用并按以下顺序进入工作台：

1. 备份 `<profile>/cordis.patch.yml` 和 `<profile>/.heluo-enterprise-config.json`，按上一节写入带 `configFrom: unified-file` 的 `heluo-iam` 补丁。机密模式还须在启动 App 前预置与统一配置一致的合成客户端密钥（见下一节）。
2. 手工写入 `<userData>/first-run.json`，作为已经完成首启的记录：

   ```json
   {
     "schema": "heluo-first-run/2",
     "manifestDigest": "<交付包 enterprise-assets/employee-manifest.json 的 SHA-256>",
     "profile": "heluo-desktop",
     "dshVersion": "<交付包内嵌的 DSH 版本>"
   }
   ```

   macOS 的 userData 为 `~/Library/Application Support/@heluo/forge-desktop`。`manifestDigest` 用 `shasum -a 256 <app>/Contents/Resources/enterprise-assets/employee-manifest.json` 取得；`dshVersion` 与该包启动日志报告的内嵌 DSH 版本一致。该标记只记录「首启已完成」，之后是否工作台就绪仍由 profile 验证器的实际检查决定。
3. 按下一节带 `HELUO_DESKTOP_IAM_MOCK=1` 重新启动 App，再走登录。这个变量只让桌面壳接受回环 HTTP 的登录授权地址；它不是 IAM 地址的配置开关，Discovery 与网关仍由 profile 补丁决定。

手写首启标记会跳过安装器的密钥预置。仅限已装好并预置合成密钥的 mock 测试 profile 使用；准备接回企业 IAM 的安装不要保留这个标记，应恢复原补丁和原首启记录后按正常首启重试。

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

如果测试包需要预置模拟网关，设置 `plugin.iam.managedModels.baseURL`、`plugin.iam.defaultProvider=enterprise`，并按需设置 `plugin.iam.defaultModel`。不设 `MOCK_GATEWAY_URL` 时，内置网关的发布地址由 `MOCK_GATEWAY_HOSTNAME`、`MOCK_GATEWAY_PORT` 与 `MOCK_GATEWAY_PREFIX` 拼出，`--print-config` 输出的 base URL 已包含三者；使用主机名时按上一节加入静态 hosts 映射，监听仍在回环地址。内置网关的模型清单由 `MOCK_GATEWAY_MODELS` 提供，`/models` 返回全部条目，对话请求的 `model` 原样回显，默认模型取清单首项。设 `MOCK_GATEWAY_URL` 时，`managedModels.baseURL` 直接取用户提供的网关地址并只启动模拟 IAM；默认不输出 `defaultModel`，显式设置 `MOCK_GATEWAY_MODELS` 才把首项写为默认模型偏好，模型目录以该网关的 `/models` 为准。

测试交付包是桌面包：安装后首次启动时应用自行装入企业插件，登录在应用内完成，步骤见[桌面内登录与业务浏览器会话](#桌面内登录与业务浏览器会话)。回调端口为 `0` 时由系统分配。若首启被安装器 Discovery 阻塞，按[已安装测试包的首启与升级](#已安装测试包的首启与升级)处理。登录后验证模型对话时，从模型菜单选择网关提供的企业模型并发送一条不含敏感信息的测试消息；内置 mock 网关默认目录为 `mock-chat-1`，会返回模拟回复。若界面要求录入测试 Key，应录入非空值，且只留在本机账号页。

### 桌面内登录与业务浏览器会话

Apple Silicon Mac 可从源码仓库启动已构建的模拟桌面包。

```sh
bash scripts/probe/run-desktop-iam-uat.sh /path/to/mock-desktop-arm64.dmg
```

测试包配置使用 `heluo-local-uat`、预置的合成客户端凭据、`http://127.0.0.1:15599/.well-known/openid-configuration` 和 `http://127.0.0.1:15600/v1`。脚本只读挂载镜像，使用包内 Node 启动模拟 IAM 和网关，并通过隔离目录启动 App。业务浏览器入口为 `http://127.0.0.1:15599/mock/business`。测试需要 `15599`、`15600`、`30810` 三个端口。退出 App 或在终端按 `Ctrl+C` 停止本轮测试，终端打印的隔离目录保留日志和合成数据。

#### 已安装包一键启动

已按[配置来源与运行期覆盖](#配置来源与运行期覆盖)让当前 `heluo-desktop` 的 Discovery 与 `managedModels.baseURL` 指向本轮 mock，且 `dsh --profile heluo-desktop --dump-config` 能看到生效的 `heluo-iam` 行后，在仓库根目录运行 [run-installed-mock-iam.mjs](../../../scripts/probe/run-installed-mock-iam.mjs)。脚本以 `DSH_HOME`（默认 `~/.dsh`）下当前 profile 的统一配置与生效行确定 IAM 端口、客户端 ID 与网关；不改 profile、凭据或业务数据。

```sh
node scripts/probe/run-installed-mock-iam.mjs
# 指定模拟工号
node scripts/probe/run-installed-mock-iam.mjs --subject 001533
```

`public` 模式无需密钥。`confidential` 模式默认从本机凭据库读取与回环模拟 IAM 绑定且与生效配置匹配的预置合成密钥，无需再手工导出；需要临时覆盖时用环境变量 `MOCK_IAM_CLIENT_SECRET`（优先于凭据库），仅经环境传给本轮 mock，启动的 App 不带该变量。不要把密钥或真实网关 Key 写进命令参数、补丁、日志或对话。模拟工号默认 `E1001`，用 `--subject <工号>` 或 `MOCK_SUBJECT` 指定，`--subject` 优先。默认启动 `/Applications/heluo-forge-enterprise.app`，安装到别处用 `--app <路径>`；默认模拟访问令牌有效期 90 秒，要改时用 `--ttl-seconds <秒>`。`--check` 只校验配置并打印启动计划，不启动任何进程、不发信号；它不要求预先提供 `MOCK_IAM_CLIENT_SECRET`，只注明密钥是否已提供，进程列表不可查询时也仅提示未校验。

需要隔离 DSH_HOME 时用 `--isolated-home`（默认 `~/.dsh-heluo-mock`），源 profile 更新后用 `--refresh-profile` 重新同步。隔离只作用于 DSH_HOME；桌面 userData、默认凭据库与 CLI 登记仍共用默认目录。同步隔离 profile 时启动器保留相对符号链接、改写 profile 元数据中的源路径引用，并移除隔离副本的 `.heluo-iam-cli-target.json`，不把默认 profile 的 CLI 登记算作隔离副本自己的，避免后续升级安装报 `IAM_CLI_TARGET_CONFLICT`。

- 分网配置包按安装时写入的区域记录取当前网络的 `managedModels.baseURL`。安装记录必须与包内两处判定入口匹配。显式写在 profile 的回环地址只覆盖本轮测试目标，不改包内的网关和控制台地址。验证分网选址时移除这项本地地址覆盖，使用合成配置。
- 启动前从生效 `heluo-iam` 行取 `discoveryUrl`，以其主机名、端口启动交互模拟 IAM，并开启逐请求日志（常见端口 15599）。以 `managedModels.baseURL` 决定网关：`127.0.0.1` 的该端口已有服务监听时作为用户网关复用（不监听内置模拟网关）；端口空闲时用内置模拟网关在该主机、端口与路径前缀启动；远端地址原样经 `MOCK_GATEWAY_URL` 交给模拟 IAM，不探测也不管理其凭据。
- 已有旧 App 进程时脚本拒绝启动并列出 PID；先按 `⌘Q` 完全退出，或显式传 `--quit-old-app` 让脚本向旧进程发 `SIGTERM` 并等待退出。Discovery 端口已被监听时同样拒绝启动，先在原终端停掉自己启动的上轮 mock。脚本不会杀占用者，也不接管别人的 mock。
- 脚本等 Discovery 与 JWKS 均成功后才启动 App：给 App 设置 `HELUO_DESKTOP_IAM_MOCK=1`，并去掉继承的 `ELECTRON_RUN_AS_NODE`；App 退出时自动停止本轮 mock，在启动终端 `Ctrl+C` 会停止两个子进程。只关闭窗口只会隐藏 App，不会退出或停止本轮 mock，此时仍按 `⌘Q` 或 `Ctrl+C` 收尾。
- 启动器需要 `dsh` 在 `PATH` 或经 `DSH_BIN` 指定，且目标 profile 已装好企业插件并能执行 `dsh --profile heluo-desktop --dump-config`。需要分步排障、脚本不适用或手工替换环境时，用下面的手动方式。

#### 手动启动模拟服务

无法使用启动器或需要分步排障时，用下面的命令手动启用交互模式。桌面包与模拟服务配置相同的端口，IAM 地址使用字面回环 IP。以下命令使用测试包的 `15599` / `15600` 端口和 90 秒的访问令牌有效期。

```sh
MOCK_IAM_PORT=15599 MOCK_GATEWAY_PORT=15600 MOCK_IAM_INTERACTIVE=1 MOCK_IAM_ACCESS_TTL_SECONDS=90 node scripts/probe/mock-iam-gateway.mjs
```

macOS 已安装的应用用以下命令启动；`env -u ELECTRON_RUN_AS_NODE` 用于避免继承的 `ELECTRON_RUN_AS_NODE=1` 把 Electron 切到 Node 模式并立即退出。

```sh
env -u ELECTRON_RUN_AS_NODE HELUO_DESKTOP_IAM_MOCK=1 \
  /Applications/heluo-forge-enterprise.app/Contents/MacOS/heluo-forge-enterprise
```

macOS 上关闭窗口只会隐藏 App，旧进程及启动时的环境变量仍然存在。要切换启动开关，先从菜单或按 `⌘Q` 完全退出旧进程，再从终端重新执行上面的命令；从 Dock 或 Finder 重开不会继承 `HELUO_DESKTOP_IAM_MOCK=1`。缺少该变量时，登录在 `target-validation` 以 `AUTHORIZATION_INSECURE_HTTP` 拒绝回环 HTTP 授权地址。模拟服务停止后 15599 不再监听，重新登录前也要先重启本轮 mock。

如测试包使用 confidential 模式，在启动命令中加 `MOCK_CLIENT_ID=<clientId> MOCK_IAM_CLIENT_SECRET=<合成密钥>`（`MOCK_CLIENT_ID` 默认 `heluo-local-uat`，要与统一配置里的 `clientId` 相同），并在登录前用随已安装 profile 的 Node 入口把同一合成值写入与 App 相同的凭据库。`--issuer` 填 Discovery 文档声明的 issuer（模拟 IAM 为 `http://127.0.0.1:15599`），不是带 `/.well-known/...` 的 `discoveryUrl`；`--client-id`、`--method`、`--ref` 分别取统一配置的 `clientId`、`clientAuthMethod`、`clientSecretRef`。示例（0.2.10-test.2 的字段值为 `DSH` / `client_secret_post` / `enterprise-oidc`，按实际包替换）：

```sh
CLI="$HOME/.dsh/profiles/heluo-desktop/node_modules/@heluo/forge-enterprise-bundle/node_modules/@heluo/forge-core-iam/bin/heluo-forge.mjs"
printf %s 'mock-local-secret' | env -u HELUO_FORGE_CLI_MANAGEMENT \
  HELUO_FORGE_STORE_DIRECTORY="$HOME/Library/Application Support/HeluoForge" \
  node "$CLI" client-secret set --issuer http://127.0.0.1:15599 --client-id DSH \
    --method client_secret_post --ref enterprise-oidc
```

`DSH_HOME` 非默认的隔离环境须把 `HELUO_FORGE_STORE_DIRECTORY` 换成 App 实际使用的凭据目录；同一用户的默认目录如示例。密钥只从标准输入传入，不要放进命令行参数。成功输出「已预置 IAM 客户端密钥。」。这份示例直接以 `node` 执行随包 `heluo-forge.mjs`，不是已安装的 `heluo-forge` 启动器；`env -u HELUO_FORGE_CLI_MANAGEMENT` 只用于确保不继承受管证明。不要把该变量或 `--managed-client-secret` 当作手工绕行凭据。

1. 设置 `HELUO_DESKTOP_IAM_MOCK=1`，使用独立的 DSH 数据、凭据和桌面用户数据目录启动模拟交付包。若联调包附带 `run-iam-uat.sh`，使用该脚本准备隔离环境并启动 App。若当前 shell 导出了 `ELECTRON_RUN_AS_NODE=1`，按上面的命令用 `env -u` 去掉它。
2. 在小原 Work 桌面端打开登录，在应用内依次输入账号 `mock-user`、密码 `mock-password` 和 MFA 验证码 `123456`。有效回调后认证窗口自动关闭，桌面账号显示已登录，默认模拟主体为 `E1001`。
3. 同一台机器的普通浏览器打开 `http://127.0.0.1:15599/mock/business`，用相同账号与验证码登录。确认页面显示相同主体，再选择“退出业务会话”，应回到浏览器登录表单。记录退出时间。端口以本次联调包配置为准。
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

在模拟器终端按 `Ctrl+C`，删除本次添加的静态 hosts 条目。在本次 Windows PowerShell 中执行 `Remove-Item Env:MOCK_IAM_HOSTNAME` 可恢复该会话的默认配置。若用手写 `first-run.json` 进入了 mock 验收，清理时恢复原补丁和原首启记录（或移除手写标记），不要把它留在将转用企业 IAM 的安装上。测试交付包产生的本地数据按隔离 profile 管理。

模拟 IdP 使用明文 HTTP 和合成身份，令牌状态只保存在进程内；重启模拟 IAM 后旧授权不再有效，要重新登录。客户端可将测试令牌写入本地凭据存储。企业身份、授权策略与配额由真实 IAM 与网关验证，取证时使用本指南的读取路径矩阵。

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

`node --test tests/probe-mock-iam-gateway.test.mjs` 覆盖模拟 IAM、内置网关、交互登录与 MFA 表单、请求日志、`--print-config`，以及 `MOCK_GATEWAY_URL` 指向用户网关时的配置输出、不监听内置网关和非法地址拒绝。

### 排障

- **端口冲突**：更换 `IAM_UAT_HOST_PORT` 和 `IAM_UAT_ENTRY_PORT` 后重新启动；不要结束其他人的进程。
- **宿主找不到或无法启动**：核对 `dsh --version`、`DSH_BIN` 和终端输出；该步骤未安装 DSH。
- **登录提示“登录回调端口被占用”**：仅当把 `IAM_UAT_CALLBACK_PORT` 固定到已被占用的端口时出现；去掉该变量即回到系统分配。
- **回调页返回 403 或 404**：Host 或路径与监听地址不一致，通常是手工改写地址或代理改写 `Host`；用脚本打印的入口重新发起，不要手工拼接回调 URL。
- **未登录或尚未保存凭证时无法获取模型**：先完成模拟登录并保存网关凭证，这是预期门禁。只运行 `packages/forge-core-iam/scripts/mock-oidc.mjs` 不会提供本指南的测试存储，不能单独解除正式组合的门禁。
- **升级后旧的本地定制消失**：内嵌 DSH 版本变化的首次启动会归档并重建 profile（`<DSH_HOME>/profiles/<profile>.bak-<时间戳>`），旧 profile 的 `link:` 依赖、bundle 增删与补丁覆盖不会迁入。从归档取回所需内容后，在新 profile 上按新配置形态重新应用，不要整份覆盖 `package.json` 或 `cordis.patch.yml`。
- **首启停在 `FIRST_RUN_FAILED（安装器 IAM_DISCOVERY_FAILED）`**：安装器用交付包内清单的 Discovery 绑定做预检，不读取 profile 的用户补丁。确认 profile 已生成并写有 `already-installed` 的安装器结论后，按[已安装测试包的首启与升级](#已安装测试包的首启与升级)处理；不要误判为 mock IAM 未启动。
- **`IAM_UNCONFIGURED`**：运行期 `heluo-iam` 补丁的 `config` 整段替换了原行。统一配置包必须保留 `configFrom: unified-file`，否则 `clientId`、`authMode` 等字段全部丢失；用 `--dump-config` 核对合并后的 `heluo-iam` 行。
- **切换 public / confidential 后 `IAM_CLIENT_AUTH_CONTEXT_INVALID`**：旧授权属于另一种客户端认证上下文；在界面点「登录」重签即可。
- **应用一启动就退出**：若当前 shell 导出了 `ELECTRON_RUN_AS_NODE=1`，Electron 会按 Node 模式运行并退出；用 `env -u ELECTRON_RUN_AS_NODE` 重启，并用 `pgrep -x heluo-forge-enterprise` 等确认主进程仍在。
- **无法获取列表或对话失败**：确认网关地址以 `/v1` 结尾、服务正在监听、Key 和上游模型可用；未授权的 `/v1/models` 返回 401 只能证明服务可到达，不能证明 Key 正确。
- **重新运行后需要重新填写**：脚本每次创建新的隔离目录，不自动复用以前的存储。停止宿主后原目录保留：凭据在脚本打印的 `dsh/credentials` 下以 SQLite 值级加密库 `credentials.sqlite` 保存，密钥在其兄弟目录 `dsh/credentials.keys` 的 `keyring.json`；两目录权限为 0700，属主为当前用户，跨宿主停止不会自动清除。确认不再需要后只删除本次运行打印的隔离目录（`rm -rf -- '<目录>'`），不要按通配删除其它目录；删除前确认没有其它进程仍在使用该目录。

如需验证未提交的源码修改，先形成可供测试的提交或独立可审阅快照；`git archive HEAD` 不包含工作区修改。
