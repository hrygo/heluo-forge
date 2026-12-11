# 小原AI助手通道

状态：可用（本地开发版本，企业服务与目标终端待联调）。

在 DSH 的「设置 → 小原AI助手」选择工作区并连接手机。扫码确认后，手机端可以在原聊天向此实例的机器人交办。DSH 在每条聊天内依次执行，通过共享回包 Topic 上报连接和工作区状态、思考起止、工具调用起止及 `delta` 正文增量。任务完成时，`result` 提供完整回复。模型达到输出上限时，`result` 提供已生成的可见正文和中断原因。工作区选项由 Host 保存，可在绑定后切换。

已绑定时可在同一设置页点击「解绑」并确认。解绑后可再次点击「连接手机」扫码绑定。

开发网和办公网的绑定服务均可配置为 HTTP 或 HTTPS。Host 从当前 DSH IAM 会话读取令牌，用于企业账号取码、查询绑定状态和解绑。企业服务端按 IAM 受众和账号归属校验请求。

主 Agent 派出子任务时，手机可先看到派工状态和主 Agent 的进度说明。子任务结果交回主 Agent 汇总，同一次提问只交付一条最终回复。

DSH 发起模型追问、工具审批、应用授权或计划审阅时，Host 向原聊天上报卡片。有效答复交给当前原生等待项，等待结束时上报卡片关闭状态。小原AI助手端的卡片展示和提交待联调。

在桌面打开小原创建的会话后，可继续向原聊天同步桌面输入、追问及最终回复。单独装配并授权云文档插件后，Host 可通过它上传成品。Agent 可调用 `deliver_file` 当场上传，也可用 DSH 原生 `present` 声明成品，由 Host 在轮次完成后上传。模型直接通过 `save_to_cloud_docs` 成功上传时，Host 复用该工具返回的链接。最终回复提供文件显示名和访问地址，供小程序渲染文件卡片。本机 Markdown 链接在手机正文中以普通文字显示。云文档不可用或上传失败时，最终回包提供原因，纯文本交办可独立执行。桌面新建的会话在本地处理。

设置页位于「设置 → 小原AI助手」。「当前网络」只读显示企业安装器确定的开发网或办公网。未判定且已有分网配置时，「连接环境」默认使用办公网，可切到开发网并在重启 DSH 后生效。「测试连接」检查所示环境的绑定服务和 Broker TCP 端口，也可在重启前测试新选择。工作区、连接手机和解绑也在此页操作。 [网络区域判定](../../docs/architecture/network-zone.md#44-运行期插件取用)

建立连接失败时，在开发者工具的「网络」中查看 `POST /api/forge-xiaoyuan/bind` 的响应。`details.stage` 和 `pulsarResult` 给出失败的 SDK 操作与结果，`elapsedMs` 是该操作的耗时，`failedAt` 可用于核对 Broker 日志。Host 使用私有设置解析连接地址、命名空间及令牌。

创建回包生产者超时时，`metadataCheck` 给出复查分区元数据的结果。管理员可按 `failedAt` 和当前环境在 Broker 侧核对路由和应答。

## 安装与配置

插件通过 DSH bundle 的 `heluo-xiaoyuan` 行装配，安装时与同一 Profile 内的企业底座版本匹配。Windows 客户端从 `resources/enterprise-assets/xiaoyuan-plugin/` 安装随包版本。首次安装默认关闭，覆盖升级保留同名插件的启停状态。用户在「插件」页开启「小原AI助手」，SDK 从客户端资源目录读取。随独立插件交付的 Apache Pulsar Node SDK `1.18.0` 从插件包内的 `pulsar-sdk` 目录自动定位。

| 配置 | 说明 |
|---|---|
| `enabled` | 通道开关 |
| `botName` | 此实例机器人的显示名 |
| `sdkDirectory` | 可选的受信 SDK 绝对路径，目录内含 `node_modules/pulsar-client`。省略时依次使用客户端提供的目录和插件包内目录 |
| `tlsTrustCertsFilePath` | 可选的受信 CA 文件路径 |
| `channel` / `description` / `agent` | 可选渠道、机器人描述和业务标签 |
| `stateDirectory` | 可选业务数据目录。默认放在 DSH 用户数据目录的 `forge-xiaoyuan` 下 |

已有单环境 Profile 通过原 `apiBaseUrl`、`brokerUrl`、`responseTopic` 和 `pulsarTokenRef` 配置或原保存记录继续连接，直至部署双环境配置。企业接口与协议见[小原AI助手接口契约](../../docs/contracts/yxim-dsh-channel.md)。

### 开发环境

使用 DSH 默认本地凭据服务时，将值写入仓库外的 `$DSH_HOME/.env`，限制为当前账户读取。使用默认数据目录时是 `~/.dsh/.env`。为需要连接的环境提供对应配置。每个值是一行 JSON。

```dotenv
HELUO_XIAOYUAN_DEV_CONFIG='{"apiBaseUrl":"http://bind-dev.corp.example:8080","brokerUrl":"pulsar://broker-dev.corp.example:6650","pulsarNamespace":"dev-ns","pulsarToken":"replace-with-dev-token"}'
HELUO_XIAOYUAN_OA_CONFIG='{"apiBaseUrl":"https://bind-oa.corp.example/aim-yai","brokerUrl":"pulsar://broker-oa.corp.example:6650","pulsarNamespace":"office-ns","pulsarToken":"replace-with-office-token"}'
```

使用包含网络区域规则的员工包可为开发 Profile 初始化区域。启用 `heluo-xiaoyuan` 后，在设置页核对当前网络并测试连接。未判定时可在设置页手动选择。采用企业凭据提供方的开发 Profile 通过 `ctx.credentials` 写入同名配置。集群地址可写成 `pulsar://broker-a.corp.example:6650,broker-b.corp.example:6650`，TLS 使用 `pulsar+ssl://`。

绑定服务地址 `apiBaseUrl` 可包含网关前缀。探测、取码、查状态和解绑都在该前缀下访问绑定接口。DEV 和 OA 的 `pulsarNamespace` 填命名空间，回包租户固定为 `aim`，已有的 `aim/命名空间` 写法也兼容。

### 企业打包

将同名的两条 JSON 设为 GitHub `release-bundle` 的 Environment Secrets。每条 Secret 的值是对应环境的 JSON。Windows 作业核验员工包来源回执，在装配副本上用 `--xiaoyuan-config-from-env` 生成与企业底座匹配的小原插件包。安装后 Host 将私有配置导入 DSH 凭据服务。含该配置的 Windows 安装包只随草稿 Release 交付，持包者可读取其中的值。 [发布工作流](../../.github/workflows/release-bundle.yml)

本地执行同一企业构建时，可将私有 JSON 文件传给 `--desktop-plugins-config`。文件顶层包含 `DEV`、`OA`，每项的四个字段同上。将配置文件及成品放在受控的仓库外目录。

Windows x64 构建按锁文件安装 Pulsar npm 依赖，核对 Apache 原生归档和 `pulsar.node` 的摘要后装配。技能管理和专家智能体由 Windows 桌面装配选项单独选择。 [桌面运行时锁文件](../../services/forge-desktop/runtime-lock.json)

Host 在实例数据目录生成并保存 `botId`，重启时复用。企业登录有效时，`userId` 优先取当前工号。工号不可用时使用 DSH 左下角显示的登录用户名。设置页会显示本次采用的值，扫码者在小原AI助手的 `userId` 须与之相同。只有当前 Profile 未装配企业账号组件时才开放手填工号。所有账号标识均保留前导零。

## 开发验证

从仓库根目录运行以下命令。测试使用合成身份、消息和工作区。

```sh
pnpm --filter @heluo/forge-plugin-xiaoyuan test
pnpm check
```

宿主装配、回包恢复和企业联调状态见[设计与验证记录](../../docs/design/plugins/forge-xiaoyuan.md#实现与验证记录)。
