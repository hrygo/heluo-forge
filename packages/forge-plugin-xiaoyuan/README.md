# 小原AI助手通道

状态：可用（本地开发版本，企业服务与目标终端待联调）。

在 DSH 的「设置 → 小原AI助手」选择工作区并连接手机。扫码确认后，手机端可以在原聊天向此实例的机器人交办。DSH 在每条聊天内依次执行，通过共享回包 Topic 上报连接和工作区状态、思考起止、工具调用起止及 `delta` 正文增量。任务完成时，`result` 提供完整回复。模型达到输出上限时，`result` 提供已生成的可见正文和中断原因。工作区选项由 Host 保存，可在绑定后切换。

已绑定时可在同一设置页点击「解绑」并确认。解绑后可再次点击「连接手机」扫码绑定。

开发网和办公网的绑定服务均可配置为 HTTP 或 HTTPS。Host 从当前 DSH IAM 会话读取令牌，用于企业账号取码、查询绑定状态和解绑。企业服务端按 IAM 受众和账号归属校验请求。

主 Agent 派出子任务时，手机可先看到派工状态和主 Agent 的进度说明。子任务结果交回主 Agent 汇总，同一次提问只交付一条最终回复。

DSH 发起模型追问、工具审批、应用授权或计划审阅时，Host 向原聊天上报卡片。有效答复交给当前原生等待项，等待结束时上报卡片关闭状态。小原AI助手端的卡片展示和提交待联调。

在桌面打开小原创建的会话后，可继续向原聊天同步桌面输入、追问及最终回复。登录企业账号并授权云文档插件后，Host 可将成品交付到个人云盘根目录。遇到同名文件时停止并提示用户选择，不自动覆盖。

手机端查看和下载文件需要通过云文档访问个人云盘中的成品。若收到授权提示，请在绑定的电脑上打开「小原 Work → 设置 → 云文档」，点击「云文档授权」或「重新授权」。看到「已连接」后，回到原对话说“重新发送文件”。

Agent 调用 `deliver_file` 上传成功后，可在工具结果中直接查看上传状态 `uploaded: true`、云端文件名 `display` 和查看链接 `url`。本轮通过 `forge_docs_upload` 或旧工具 `save_to_cloud_docs` 已上传的同一文件会复用云端名称和链接。Agent 也可用 DSH 原生 `present` 声明成品，由 Host 在轮次完成后上传。最终回复提供文件显示名和访问地址，供小程序渲染文件卡片。本机 Markdown 链接在手机正文中以普通文字显示。云文档不可用或上传失败时，最终回包提供原因，纯文本交办可独立执行。桌面新建的会话在本地处理。

设置页位于「设置 → 小原AI助手」。「当前网络」只读显示企业安装器确定的开发网或办公网。未判定且已有分网配置时，「连接环境」默认使用办公网，可切到开发网并在重启 DSH 后生效。「测试连接」检查所示环境的绑定服务和 Broker TCP 端口，也可在重启前测试新选择。工作区、连接手机和解绑也在此页操作。 [网络区域判定](../../docs/architecture/network-zone.md#44-运行期插件取用)

建立连接失败时，在开发者工具的「网络」中查看 `POST /api/forge-xiaoyuan/bind` 的响应。`details.stage` 和 `pulsarResult` 给出失败的 SDK 操作与结果，`elapsedMs` 是该操作的耗时，`failedAt` 可用于核对 Broker 日志。Host 使用私有设置解析连接地址、命名空间及令牌。

创建回包生产者超时时，`metadataCheck` 给出复查分区元数据的结果。管理员可按 `failedAt` 和当前环境在 Broker 侧核对路由和应答。

## 安装与配置

插件通过 DSH bundle 的 `heluo-xiaoyuan` 行装配，依赖同一 Profile 内版本匹配且已就绪的企业底座。Windows x64、macOS ARM64、Linux x86_64 和 Linux ARM64 客户端从 `resources/enterprise-assets/xiaoyuan-plugin/` 安装随包版本。首次安装默认关闭，覆盖升级保留同名插件的启停状态。用户在「插件」页开启「小原AI助手」，SDK 从客户端资源目录读取。随独立插件交付的 Apache Pulsar Node SDK `1.18.0` 从插件包内的 `pulsar-sdk` 目录自动定位。

员工包的企业配置由底座公布，插件的行只写 `enabled: true`。两个环境的连接信息和机器人名称写在员工包的统一配置文件里，安装器把它复制到 Profile 根，底座读出后以 `forgeEnterpriseBase.xiaoyuan` 公布。用哪个环境由安装器判定的网络区域决定，同一个底座对象的 `network.zone` 给出。两个 Pulsar 令牌经员工包的密钥清单交付，安装器按引用 `xiaoyuan_dev_pulsar_token` 与 `xiaoyuan_office_pulsar_token` 写入凭据库。插件在每次连接时按引用读取所在区域环境的令牌，启动时不读写凭据库；引用没有预置时连接以 `CREDENTIALS_UNAVAILABLE` 结束。行里写出的字段覆盖命名空间的同名字段。

| 配置 | 说明 |
|---|---|
| `enabled` | 通道开关 |
| `dev` / `office` | 两个网络的连接信息，键名就是网络名（`office` 即 OA 环境）：`apiBaseUrl`、`brokerUrl`、`pulsarNamespace` 三项齐全。员工包由底座公布的命名空间提供；开发 Profile 写在行里。用哪个环境由网络区域记录决定，没有记录时默认办公网并可在设置页选择 |
| `botName` | 此实例机器人的显示名，必填，最长 256 个字符 |
| `sdkDirectory` | 可选的受信 SDK 绝对路径，目录内含 `node_modules/pulsar-client`。省略时依次使用客户端提供的目录和插件包内目录 |
| `tlsTrustCertsFilePath` | 可选的受信 CA 文件路径 |
| `description` / `agent` | 可选的机器人描述和业务标签 |
| `stateDirectory` | 可选业务数据目录。默认放在 DSH 用户数据目录的 `forge-xiaoyuan` 下 |

已有单环境 Profile 通过原 `apiBaseUrl`、`brokerUrl`、`responseTopic` 和 `pulsarTokenRef` 配置或原保存记录继续连接，不需要网络区域。环境与单连接是两种写法，不能同时写。旧版企业包把两个环境的连接信息和令牌作为 JSON 存在凭据库的 `HELUO_XIAOYUAN_DEV_CONFIG` 与 `HELUO_XIAOYUAN_OA_CONFIG` 两个引用下，并在行里写出 `defaultEnvironment`；新版不再读取这三处，升级后的终端由新员工包按新引用交付令牌，旧记录留在凭据库。企业接口与协议见[小原AI助手接口契约](../../docs/contracts/yxim-dsh-channel.md)。

取码时，插件把[桌面应用 ID](../forge-enterprise-bundle/src/desktop-identity.json) 作为 `packageName` 发送。开发网、办公网的绑定服务均须在 `bot_app_mapping` 中登记 `com.heluo.forge.enterprise` 对应的小程序。无映射时服务端返回 HTTP 400，不签发二维码。状态查询和解绑只传 `userId`、`botId`。旧行中的 `channel` 仅用于定位原有本地记录和订阅，不随请求发送。

### 开发环境

开发 Profile 没有底座公布的命名空间，连接信息写在 `heluo-xiaoyuan` 行里。写出环境就是分网部署，插件按 Profile 的网络区域选用一个环境，区域记录由安装器写入。只调试开发网时只写 `dev`，Profile 的区域须是开发网：

```yaml
- id: heluo-xiaoyuan
  config:
    enabled: true
    botName: dev-bot
    dev:
      apiBaseUrl: http://bind-dev.corp.example:8080
      brokerUrl: pulsar://broker-dev.corp.example:6650
      pulsarNamespace: dev-ns
```

使用包含网络区域规则的员工包可为开发 Profile 初始化区域。令牌不写进行里。装有企业底座的 Profile 使用底座的凭据库：随员工包交付的令牌由安装器写入，没有供人执行的预置命令；开发调试用 `ctx.credentials.set('xiaoyuan_dev_pulsar_token', 令牌)` 写入。使用 DSH 默认本地凭据服务的 Profile 把它写入仓库外的 `$DSH_HOME/.env`，限制为当前账户读取；使用默认数据目录时是 `~/.dsh/.env`。每行是一个引用名和令牌本身。

```dotenv
xiaoyuan_dev_pulsar_token=replace-with-dev-token
xiaoyuan_office_pulsar_token=replace-with-office-token
```

启用 `heluo-xiaoyuan` 后重启 DSH，在设置页核对「当前网络」并测试连接。区域已判定时只读展示；未判定而写了两个环境时默认办公网，可在设置页选择连接环境，重启 DSH 后生效。集群地址可写成 `pulsar://broker-a.corp.example:6650,broker-b.corp.example:6650`，TLS 使用 `pulsar+ssl://`。只调试一个网络时用上面的单连接写法。

绑定服务地址 `apiBaseUrl` 可包含网关前缀。探测、取码、查状态和解绑都在该前缀下访问绑定接口。DEV 和 OA 的 `pulsarNamespace` 填命名空间，回包租户固定为 `aim`，已有的 `aim/命名空间` 写法也兼容。

### 企业打包

小原的配置写进发布配置文档，也就是 GitHub `release-bundle` 环境 Secret `HELUO_RELEASE_CONFIG` 的取值。它们在文档 `plugin` 部分的 `xiaoyuan` 段，路径与说明以 `node scripts/env-contract.mjs report` 的清单为准：`plugin.xiaoyuan.dev.apiBaseUrl`、`plugin.xiaoyuan.dev.brokerUrl`、`plugin.xiaoyuan.dev.pulsarNamespace`、`plugin.xiaoyuan.dev.secrets.pulsarToken`，`plugin.xiaoyuan.office.apiBaseUrl`、`plugin.xiaoyuan.office.brokerUrl`、`plugin.xiaoyuan.office.pulsarNamespace`、`plugin.xiaoyuan.office.secrets.pulsarToken`，另加 `plugin.xiaoyuan.botName`。两个令牌各写在所属网络的 `secrets` 里，与那个网络的连接信息放在一起；整份文档的形状见[JSON Schema](../../docs/contracts/release-config.schema.json)。文档的 `plugin.xiaoyuan` 段去掉各分组里的 `secrets` 后原样是统一配置文件的 `xiaoyuan` 段，两个网络在文档、统一配置文件和插件配置里都叫 `dev` 与 `office`，`office` 即 OA 环境；不限定网络时两个网络的取值都随包交付，用哪个由安装器判定的网络决定；限定了网络，只写那些网络的。员工包作业把机器人名和适用网络的连接信息写入统一配置文件，每个适用网络的令牌在密钥清单中各占一个加密文件。

小原是桌面扩展的一个角色。仓库构建配置文件 `deploy/build.json` 的 `build.desktopExtensions` 列出 `forge-plugin-xiaoyuan`（插件在 `packages/` 下的目录名）时员工包带小原插件，这时它在发布配置文档里的键必须齐全：`build.extensionZones.forge-plugin-xiaoyuan` 不写即两个网络都装，9 个键都要；写 `office` 即只在办公网的受支持终端上装，只要 `plugin.xiaoyuan.botName` 与 `office` 下四个键，`dev` 的键不交付。不齐时出包以 `CONFIG_INVALID` 停止并点名缺失的键；没有列出时这些键不交付，写了也不报错。适用网络的令牌只随员工包交付，由安装器写入凭据库，没有供管理员预置的命令。令牌不进统一配置文件，`secrets/` 之外的包内文件都不含它的取值。键的说明与录入步骤见[企业配置规范](../../docs/engineering/env-and-private-config-conventions.md)。

四个桌面作业从同次运行的员工包清单判断是否包含小原插件。包含时保留插件、连接配置和加密令牌，并按目标平台装配 Pulsar SDK。各桌面作业只读交付物，不读取发布配置的原始取值。带令牌的员工包和桌面制品仅经受限草稿交付。

`scripts/prepare-pulsar-sdk.mjs` 根据目标平台选取 [Apache Pulsar Node SDK 1.18.0](https://downloads.apache.org/pulsar/pulsar-client-node/pulsar-client-node-1.18.0/) 对应的预编译包。构建核验归档 SHA-512、原生库架构和 SHA-256，安装后对上游绑定与证书路径做 fail-closed 锚点检查并改写为固定位置，再用 esbuild 按运行时依赖图（含 `protobufjs`）打成单个 `node_modules/pulsar-client/index.js`，保留原 `package.json`、原生库 `lib/binding/pulsar.node`、`src/cert.pem`、上游 `LICENSE`/`NOTICE` 与第三方声明；暂存校验封闭的 7 个文件、12 个条目布局（预算 16 条目、24 MiB）并写入暂存记录 `pulsarSdk`。Linux 使用 glibc 版本的库，要求系统提供 `GLIBC_2.30` 和 `GLIBCXX_3.4.26` 等所需符号。构建机可交叉装配 Linux ARM64。 [桌面运行时锁文件](../../services/forge-desktop/runtime-lock.json)

Host 在实例数据目录生成并保存 `botId`，重启时复用。企业登录有效时，`userId` 优先取当前工号。工号不可用时使用 DSH 左下角显示的登录用户名。设置页会显示本次采用的值，扫码者在小原AI助手的 `userId` 须与之相同。只有当前 Profile 未装配企业账号组件时才开放手填工号。所有账号标识均保留前导零。

## 开发验证

从仓库根目录运行以下命令。测试使用合成身份、消息和工作区。

```sh
pnpm --filter @heluo/forge-plugin-xiaoyuan test
pnpm check
```

宿主装配、回包恢复和企业联调状态见[设计与验证记录](../../docs/design/plugins/forge-xiaoyuan.md#实现与验证记录)。
