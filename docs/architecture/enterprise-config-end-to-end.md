# 企业配置端到端方案

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-ARCH-010 |
| 文档名称 | 企业配置端到端方案 |
| 版本 | V0.27 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 负责 | 平台组（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-29 |
| 门禁 | 修改取值入口、发布配置文档、仓库构建配置文件 `deploy/build.json`、统一配置文件的结构、安装器的预置步骤或底座公布命名空间的方式时对照复核；各环节是否已实现以[企业配置声明与读取机制 §9](enterprise-config.md#9-实现状态)为准 |

> 编制依据：2026-12-10 与 2026-12-11 对统一构建、员工安装器、桌面壳、站点包构建、企业底座、IAM、小原插件与凭据存储的现行代码的核验。取值入口只有 GitHub CI、没有发布机，以及所有扩展都依赖企业底座，是项目负责人 2026-12-10 确认的；取值入口是环境里的一个 Secret、一份 JSON 文档，桌面扩展开关并入，是项目负责人 2026-12-13 确认的（[#783](https://github.com/hrygo/heluo-forge/issues/783)，[ADR-39](platform-architecture.md#14-架构决策记录)）；文档分 `common` 与 `plugin` 两部分、每个命名空间在所属部分里有一段、段里按路径写取值，是项目负责人 2026-12-14 确认的（[#966](https://github.com/hrygo/heluo-forge/issues/966)）；插件的段直接用这份 JSON 传递、去掉各分组里的 `secrets` 后原样进统一配置文件，是项目负责人同日裁定的；密钥只写在所属分组的 `secrets` 里、引用名由路径推出，是同日裁定的（[#966](https://github.com/hrygo/heluo-forge/issues/966)）；发布配置键只以它在文档里的路径为名、没有 `HELUO_` 键名，文档的形状由入库的 JSON Schema 给出，是项目负责人 2026-12-15 裁定的（[#966](https://github.com/hrygo/heluo-forge/issues/966)）；除企业底座外随包交付的插件都归桌面扩展、终端资产只含企业底座、密钥只随包交付，是项目负责人 2026-12-13 裁定的（[#955](https://github.com/hrygo/heluo-forge/issues/955)、[#956](https://github.com/hrygo/heluo-forge/issues/956)，[ADR-40](platform-architecture.md#14-架构决策记录)）；哪些包进最终员工包不再由 CI 的文档决定、改由仓库的配置文件给出，是项目负责人 2026-12-16 裁定的（[#1042](https://github.com/hrygo/heluo-forge/issues/1042)，[ADR-41](platform-architecture.md#14-架构决策记录)），文件是 `deploy/build.json`、各扩展适用的网络一并移入，是随 ADR-41 落地的解读；列表没列的扩展，它在文档里的键不交付也不报错，是项目负责人 2026-12-16 确认的；独立制包器与本机专用的配置入口退役、不设读合成取值的 CI 演练入口，制包只经统一构建并以 `--config-json` 读文档，是项目负责人 2026-12-19 裁定的（[#901](https://github.com/hrygo/heluo-forge/issues/901)）。各环节已有的证据见[企业配置声明与读取机制 §9](enterprise-config.md#9-实现状态)。发布工作流没有带这些改动实跑，目标机的安装、首启与首次企业登录未验证。
>
> 关联文档：[企业配置声明与读取机制](enterprise-config.md)（统一配置文件的结构、读取次序与防护范围只见该文）、[CI 环境变量与私有配置规范](../engineering/env-and-private-config-conventions.md)（键名、分类与守卫）、[安装期网络区域判定与消费机制](network-zone.md)、[企业账号与模型组合包详细设计](../design/plugins/forge-enterprise.md)、[IAM 接入详细设计](../design/plugins/forge-iam.md)、[桌面壳详细设计](../design/services/desktop-shell.md)、[企业配置单一声明与统一载体实施方案](../plans/2026-12-10-enterprise-config-single-source.md)、[发布配置单一 Secret 实施方案](../plans/2026-12-13-release-config-single-secret.md)、[随包插件统一归桌面扩展实施方案](../plans/2026-12-13-desktop-extensions-single-lane.md)（步骤与验收）。

## 1. 结论

企业配置从录入到终端只有一条路。管理员在 GitHub 的 `release-bundle` 环境里保存一份分 `common` 与 `plugin` 两部分的 JSON 文档，作为一个 Secret；发布工作流的员工包作业把它暂存成文件，交给构建；构建按类别把取值分写进两个载体，随员工包交付；安装器把非密钥的载体复制到 profile，把密钥写进系统凭据库；运行时各扩展从企业底座对象上读自己那一段，密钥按引用从凭据库取。

- 仓库里只有一个声明文件，登记每个键，键的名字就是它在文档里的路径，不含取值。管理员录入时对照的清单、文档的骨架与说明文档形状的 JSON Schema 由它输出。
- 环境里只有一个配置 Secret。新增一个键不改工作流，管理员在文档里该插件那一段加一行。
- 非密钥配置只有一个载体，终端上只有一个读取入口：`forgeEnterpriseBase.<命名空间>`。
- 密钥不进任何随包分发的明文文件，只存在于系统凭据库。
- 这条链路的各环节已实现；每一环的验证范围与未验项见 §11。

## 2. 范围与非目标

- 范围
  - 从管理员录入到终端读取的完整链路：配置、CI、制包、安装、运行。
  - 发布配置键的去向（完整清单由 `node scripts/env-contract.mjs report` 给出），以及命名空间、文档里两部分与各段的划分规则。
- 非目标
  - 统一配置文件的字段结构、底座的结构校验与防护范围，见[企业配置声明与读取机制](enterprise-config.md)。
  - 键名、文档形状的规则、数据分类与守卫，见[CI 环境变量与私有配置规范](../engineering/env-and-private-config-conventions.md)。
  - 实施步骤、验收判据与证据，见[实施方案](../plans/2026-12-10-enterprise-config-single-source.md)与[发布配置单一 Secret 实施方案](../plans/2026-12-13-release-config-single-secret.md)。

## 3. 角色与总览

| 角色 | 做什么 | 在哪里 |
|---|---|---|
| 环境管理员 | 照清单填写文档，保存与轮换 Secret `HELUO_RELEASE_CONFIG` | GitHub 的 `release-bundle` 环境 |
| 发布 | 推送版本标签，触发统一构建；保护规则要求时批准部署 | GitHub Actions |
| 统一构建 | 解析、校验、分流，写出员工包 | `release-bundle` 工作流 |
| 安装器 | 核对包、复制统一配置文件、预置密钥、探测网络区域 | 员工终端 |
| 企业底座 | 读 profile 里的统一配置文件，按命名空间公布 | DSH 的 profile |
| IAM | 读 profile 里同一份文件的 `config.iam`；底座公布之前先等它就绪 | DSH 的 profile |
| 各扩展 | 读 `forgeEnterpriseBase.<命名空间>`，密钥按引用读凭据库 | DSH 的 profile |

```mermaid
flowchart LR
  A["环境管理员"] -->|保存一份分 `common` 与 `plugin` 两部分的 JSON 文档| E["release-bundle 环境<br/>Secret HELUO_RELEASE_CONFIG"]
  D["声明<br/>只有键与位置"] -->|template 骨架、schema JSON Schema 与 report 清单| A
  E -->|暂存步骤映射这一个 Secret| W["发布工作流"]
  W --> B["统一构建"]
  B --> C["enterprise-config.json"]
  B --> S["secrets/ 密钥清单"]
  C -->|安装器复制到 profile 根目录| P["profile 里的统一配置文件"]
  S -->|安装器写入| K["系统凭据库"]
  P --> I["IAM"]
  P --> F["企业底座"]
  F -->|forgeEnterpriseBase.命名空间| X["扩展"]
  K -->|按引用| X
```

## 4. 管理员怎么配置

### 4.1 步骤

1. 在仓库根目录运行 `node scripts/env-contract.mjs report`。它按部分与段列出每个键在文档里的路径、类别、是否必填、文档是否携带与说明，不含取值。整份文档的形状另见入库的 JSON Schema `docs/contracts/release-config.schema.json`，由 `node scripts/env-contract.mjs schema` 生成。
2. 运行 `node scripts/env-contract.mjs template > <仓库外的文件>`，得到分两部分、带全部键的骨架；只要必填键时加 `--required`。
3. 用 `node scripts/env-contract.mjs schema > release-config.schema.json` 把 JSON Schema 写到文档旁边，在文档第一行写 `"$schema": "./release-config.schema.json"`：编辑器由此补全键名，并标出写错的键、多出来的键、不是字符串的取值与缺失的必填键。对照清单填写。文件放在仓库之外，权限设为 `0600`。`$schema` 只给编辑器用，构建不读它，保存为 Secret 时可以留着。
4. 运行 `node scripts/env-contract.mjs validate <文件>`。它用构建自己的规则核对文档，只输出键的数量与被拒绝的路径。
5. 运行 `gh secret set HELUO_RELEASE_CONFIG --env release-bundle < <文件>`。
6. 在仓库的 Settings → Environments → `release-bundle` 里配置保护规则：必需的审批人，以及允许部署的分支与标签（`v*`）。

### 4.2 填写规则

- 文档是一个 JSON 对象，分 `common` 与 `plugin` 两部分。不属于任何插件的取值在 `common`：构建自己的输入、桌面壳的设置、网络判定用的两个入口、原生插件市场的默认索引源与终端取包的企业源各占一段，即 `build`、`desktop`、`networkZones`、`pluginMarket` 与 `packageSources`。插件自己的取值在 `plugin`，一个插件一段，段名是插件的角色名。段里的取值按路径写，小原的两个网络与 IAM 的 `managedModels` 各是一组；每个取值是字符串。插件的段就是插件的配置：去掉各分组里的 `secrets` 后原样进员工包的统一配置文件，段里的名字就是插件配置里的名字。密钥只写在所属分组的 `secrets` 里：属于某个网络的放在那个网络里，如 `plugin.xiaoyuan.office.secrets.pulsarToken`；属于插件整体的放在段里，如 `plugin.iam.secrets.clientSecret`。取值随网络变化的键按网络名 `dev`、`office` 分组，与网络判定入口、扩展的区域是同一组名称；两个网络的取值都写在这一个文档里，都随包交付，插件运行时按安装器判定的网络选用。全部取值都写在这一个文档里，不按类别分开保存；清单标明每个键的类别，它只决定取值能出现在哪里。哪些扩展随包、哪些安装后不启用、各自适用哪个网络不是取值，不在这个文档里：它们由仓库的构建配置文件 `deploy/build.json` 给出（[规范 §4.4](../engineering/env-and-private-config-conventions.md#44-仓库的构建配置文件)）。
- 必填的键有七个：`plugin.iam.authMode`、`plugin.iam.clientId`、`common.build.publicLicense`，以及 `common.packageSources` 两个网络各一个 npm 源与一个 Python 包索引（`dev.npmRegistry`、`dev.pythonIndex`、`office.npmRegistry`、`office.pythonIndex`）。缺任何一个，构建失败并点名该路径；包源还要求给出 `common.networkZones` 的两个网络入口，安装器才能选出当前网络的那一组。
- 可选的键不写就是未配置，不需要占位取值；留空字符串与不写相同。清单上标“not in document”的键文档不携带，写进去会被拒绝并点名路径。
- 每个键的含义与填写约束就是清单里它下面那一行，来自声明里的 `description`。
- Secret 保存后读不回。在仓库之外保留文档的一份副本；改一个键时在副本上改，重新 `validate` 后再保存。录入前先确认取值的来源仍在。
- 小原是桌面扩展的一个角色，它的 9 个键都是可选的。仓库构建配置文件 `deploy/build.json` 的 `build.desktopExtensions` 没有列出 `forge-plugin-xiaoyuan`（插件在 `packages/` 下的目录名）时，员工包不带小原，这 9 个键在文档里不交付，写了也不报错；列出时它的键必须齐全，两个令牌在内：区域键 `build.extensionZones.forge-plugin-xiaoyuan` 不写，9 个键都要；写了，只要列出的网络的 5 个，即机器人名称加那个网络的四个，别的网络的键不交付。不齐时出包以 `CONFIG_INVALID` 停止并点名文件与缺失的键。密钥只随员工包交付，没有在终端上补写的命令。
- 桌面扩展：除企业底座外，随员工包交付的插件都是桌面扩展。哪些随包不在文档里，在仓库的构建配置文件 `deploy/build.json`：`build.desktopExtensions` 写随包的插件，逗号分隔，每项是它在 `packages/` 下的目录名，写完整包名也认；可以列出哪些见 `report` 末尾的登记表：研发套件、小原、技能管理器、专家、DOP 工作台、EGM、PPT 汇报、桌面右键菜单与云文档。不写时员工包只带企业底座。只在一个网络运行的扩展，再写它的区域 `build.extensionZones.<插件目录名>`，取值是 `dev`、`office` 或 `dev, office`；区域只对列表里有的插件有意义。随包但安装后不启用的扩展写进同一文件的 `build.disabledExtensions`，逗号分隔，每项必须同时在 `build.desktopExtensions` 中且不是研发套件或小原；安装器保留依赖安装但不把它写入 `dsh.profile.bundles`，再次安装与升级保持不选中。文档里再写扩展列表、禁用列表或区域键会被拒绝并指向该文件。

**分网预置模型网关**。在 `HELUO_RELEASE_CONFIG` 的 `plugin.iam` 段内，保留登录配置和实际路由标识 `defaultProvider`，将原来的 `managedModels` 和 `gatewayConsoleUrl` 移入各网络分组。以下是该段的局部示例，地址和路由标识均为占位符。

```json
{
  "defaultProvider": "enterprise",
  "dev": {
    "managedModels": { "baseURL": "https://gateway-dev.corp.example/v1" },
    "gatewayConsoleUrl": "https://console-dev.corp.example/keys"
  },
  "office": {
    "managedModels": { "baseURL": "https://gateway-office.corp.example/v1" },
    "gatewayConsoleUrl": "https://console-office.corp.example/keys"
  }
}
```

- 分网时两组四个地址均须填写，同时配置 `common.networkZones.dev` 与 `common.networkZones.office` 两个不同的 DOP 入口。网关 API 地址不带用户信息、查询或片段。控制台地址不带用户信息。两类地址沿用原有 HTTPS 策略。缺项或与共用地址混填时，`validate` 和构建按路径拒绝。
- 仅使用原有共用地址时，无需调整配置。两种方式均共用 `defaultProvider`、`defaultModel`、`auxiliaryModel` 和 `gatewayCredentialGuideUrl`。辅助模型不向用户开放配置：当前默认留空 `plugin.iam.auxiliaryModel`，会话标题、时间线摘要与翻译自动跟随用户选择的默认模型（未就绪时回退当前会话主模型，自动审查固定走当前会话主模型）；后续企业可通过 `plugin.iam.auxiliaryModel` 统一指定当前网关目录提供且支持流式的辅助模型。个人 Key 由员工保存，两个网络互通，不写入发布配置。
- 两组地址随同一员工包交付。IAM 在启动时根据[安装区域记录](network-zone.md#42-安装期确定区域)选择一组。安装区域变化时重新运行安装器并重载 profile。网关访问失败不会触发切网。

**分网预置桌面更新源**。桌面更新源可以独立于 IAM 网关启用分网。保留 `common.networkZones.dev`、`common.networkZones.office` 两个判定入口，在 `common.desktop` 中去掉共用的 `feedUrl`，按下例配置两个地址。

```json
{
  "dev": { "feedUrl": "https://updates-dev.corp.example/desktop" },
  "office": { "feedUrl": "https://updates-office.corp.example/desktop" },
  "channel": "stable"
}
```

- 两个网络共用 `channel`、`publicKey` 和 `allowInsecureHttp`。地址不带账号、密码、查询串或片段，默认使用 HTTPS。两个地址缺一或与共用地址混填时，校验和构建均拒绝。
- 安装区域确定后，桌面壳只向对应更新源请求清单、签名和安装包。重选安装区域后重启应用。继续使用 `common.desktop.feedUrl` 的员工包无需迁移，所有地址留空时不启用更新源。

### 4.3 什么时候生效

- 环境里的文档在下一次出包时生效。已安装的终端不随环境变化，要拿到新取值须重新出包并升级。
- 构建产物里的回执、清单与日志只出现键名与它在文档里的路径，不出现取值。

## 5. CI 怎么工作

入口只有一个：推送 `v*` 标签，或在这样的标签上手动触发。工作流是仓库里唯一带写权限的那个，检查器对它的触发条件、权限与取值的交接方式都有约束。

| 作业 | 做什么 | 读取的取值 |
|---|---|---|
| `build-employee-bundle` | 暂存发布配置文档，运行统一构建：产出员工包，列出的每个扩展各构建一次，与归档摘要 | 一个 Secret `HELUO_RELEASE_CONFIG`，整份文档 |
| `build-desktop-windows-x64`、`build-desktop-macos-arm64`、`build-desktop-linux-x64-deb`、`build-desktop-linux-arm64-deb` | 逐端构建桌面安装包，员工包带小原插件时取对应目标的 Pulsar SDK | 下游，读草稿里的员工包 |
| `build-download-site` | 构建内网下载站包 | 下游 |
| `verify-draft-assets` | 终检草稿上的每一项资产 | 下游 |

- 七个作业都声明 `environment: release-bundle`，只有进入该环境的作业能读到环境的 Secret；工作流只在员工包作业映射它。
- 员工包作业先暂存再构建。暂存步骤在 `env:` 下映射这一个 Secret，运行 `node scripts/env-contract.mjs stage --output "$RUNNER_TEMP/release-config.json"`：解析文档，用构建自己的规则校验，为每个取值登记遮盖，写出 `0600` 的文件，并把各部分与段里写出的路径写进步骤摘要。构建步骤带 `--config-json` 与 `--remove-config-json` 读这个文件，读完即删，不读环境，也不读自带的文件；作业的最后一步无论成败都再删一次，覆盖没走到构建的运行。`check:repo` 核对这几步的形态。
- 只有员工包作业读取配置取值。桌面作业读草稿里的员工包：员工包作业已经把列出的每个扩展各构建一次，哪些随包、各自适用哪个网络写在员工包清单的行里。桌面作业照包原样暂存，不构建。各桌面作业是否取 Pulsar SDK，由同次运行里员工包暂存步骤的输出决定。
- 文档里出现声明不知道的部分、段或路径，段放错了部分，或声明里有、文档不携带的键，暂存步骤以 `CONFIG_UNKNOWN_KEY` 或 `CONFIG_INVALID` 停止并点名路径。
- 构建不在 CI 上核验 Discovery，因为 runner 访问不到企业 IAM；回执记为未核验，首次企业登录时验证。

## 6. 制包怎么处理

### 6.1 解析与校验

统一构建读暂存步骤写出的文件，读完即删，按声明解析，再用各插件自己的校验器校验。密钥经声明的 `validate` 校验；取值为空的密钥按未设置处理，不进密钥清单，`required` 为真的键缺失即失败。有问题的键在第一份制品产出之前就被拒绝，报错只点名键在文档里的路径。暂存步骤在构建开始之前用同一套规则判一次，所以工作流里的拒绝发生在暂存步骤。

小原的键按同一规则处理。列表列出小原时，7 个非密钥键就是文档那一段去掉 `secrets` 后的样子，原样成为 `xiaoyuan` 命名空间，交给小原插件自己的校验器；两个令牌进密钥清单；键不齐（几个键看小原的区域键，见 §9.2），限了网络却写了别的网络的键，或没有列出小原却有它的键，都以 `CONFIG_INVALID` 停止并点名。

### 6.2 按类别分流

| 类别 | 去向 | 运行时的读取入口 |
|---|---|---|
| 密钥 | 凭据库。IAM 客户端密钥沿用带绑定的保留记录域，引用名取自 `clientSecretRef`；其余密钥的引用名为 `<命名空间>_<名字>`，名字是它在文档里的路径去掉 `secrets` | `iam-client-secret-source` 端口，或 `ctx.credentials.resolve(引用)` |
| 有归属的非密钥 | 统一配置文件的 `config.<命名空间>` | `forgeEnterpriseBase.<命名空间>` |
| 没有归属的非密钥 | 网络区域的入口与终端取包的企业源写进统一配置文件的 `install` 段，IAM 和桌面更新器在各自启用分网时核对区域入口；扩展列表、禁用列表与各扩展的区域（在仓库构建配置文件 `deploy/build.json` 里）决定员工包带哪些扩展以及哪些安装后不启用，写进员工包清单的行 | 安装器、桌面作业 |
| 只在出包时用的输入 | 由构建从文档读取，不进任何文件 | 无 |
| 终端上用户可改的设置 | 插件的行配置，例如 Gitee 的命令行路径与超时 | `apply(ctx, config)` |

判定顺序：是凭据即为密钥；否则不能进入公开仓库的为私有配置；其余为普通配置。

### 6.3 包内布局

```text
<员工包>/
  employee-manifest.json          只记键名与密钥标志，不含取值
  SHA256SUMS
  enterprise-config.json          非密钥配置，普通文件权限
  secrets/
    secrets-delivery.json         密钥清单
    <命名空间>-<字段>.txt          每个密钥一个加密文件，权限 0600
  enterprise-plugin/              企业底座与内件
  engineering-plugin/             研发套件（列表列出 forge-engineering-bundle 时）
  xiaoyuan-plugin/                小原（列表列出 forge-plugin-xiaoyuan 时）
  <role>-plugin/                  其余列出的桌面扩展，如 skills-manager-plugin/
  installer/                      安装器与各平台启动器
  INSTALL.md
```

- `enterprise-config.json` 与 `secrets/` 都列入 `SHA256SUMS`。没有取值的命名空间与子项不写。
- 密钥清单只有名称、摘要与绑定信息，权限与其余包内文件相同；加密的密钥文件是 `0600`。`employee-manifest.json` 用 `secretEmbedded` 与 `deliveredSecrets` 说出包里带了哪些密钥，只有名称。
- 包内的 `enterprise-config.json` 与其余包内文件权限相同。Linux 的 deb 以 root 安装它，运行桌面壳的账号必须读得到；复制到 profile 的那一份才是 `0600`。
- 出包时自检：每个密钥取值的字节不出现在统一配置文件、任何补丁与 tarball 中。
- 公版制品保持配置中性，由 `assertNeutralPatch` 校验。
- `xiaoyuan-plugin/` 里插件的补丁行只写 `enabled: true`，连接信息与令牌都不在插件包内。
- 除企业底座外的每个随包插件都在员工包里，由员工包作业各构建一次。`employee-manifest.json` 的 `packages` 除企业底座外一行一个扩展，带角色与可选的适用网络；桌面作业照包原样暂存，不构建。
- 员工包带小原插件时，四个桌面作业均保留插件归档、统一配置文件的 `xiaoyuan` 段及密钥清单中的加密令牌，并按制品的操作系统和 CPU 架构装配 Pulsar SDK。归档摘要、原生库架构或原生库摘要不匹配时停止构建。桌面回执中的 `xiaoyuanConfigEmbedded` 必须与同次员工包一致。

## 7. 安装与首启

安装器是随包交付的单文件脚本，只依赖 Node 的内置模块。命令行的员工直接运行它；桌面壳在首启时用自己的执行器调用同一个模块。

1. 核对员工包：清单、摘要清单与每一个列出的文件，`enterprise-config.json` 与密钥清单也在其中。任何一处不符都停止，不写 profile，`--dry-run` 同样停止；统一配置文件读不出、摘要不符或不成形时的错误码是 `ENTERPRISE_CONFIG_INVALID`，密钥清单不可信时是 `SECRETS_DELIVERY_INVALID`。
2. 安装企业底座与随包的扩展，校验实际装载的版本。
3. 把核对过的 `enterprise-config.json` 原样复制到 profile 根目录，文件名 `.heluo-enterprise-config.json`，权限 `0600`；包里没有该文件时，清掉 profile 里旧的那一份。
4. 按密钥清单逐条核对、解密，写入系统凭据库：先 IAM 客户端密钥，再其余各条。每条写成功后删除对应的文件。任何一步失败都保留该条及后面的文件并以错误码中止；修复后重跑，已写入的各条跳过。
5. 读统一配置文件 `install` 段的两个网络入口，各探测一次，按应答的一方判定所在网络并写区域记录；再按各扩展声明的适用区域决定装不装。包里没有入口时不做判定；入口不合规时以 `NETWORK_ZONE_RULES_INVALID` 停止，`--dry-run` 只告警。
6. 写安装记录。

Linux 的 deb 保留加密的密钥文件（[#833](https://github.com/hrygo/heluo-forge/issues/833)）：系统包里的文件不能由运行桌面壳的账号删除，首启把它们写进凭据库之后，原文件留在原处。不带 IAM 客户端密钥的包，这一条在目标机上由管理员用 `client-secret set` 写入，命令格式见[企业配置声明与读取机制](enterprise-config.md) §7.3；不是 IAM 客户端密钥的密钥没有对应的命令，它们只随包交付。

## 8. 终端上怎么用

### 8.1 读取入口

| 使用方 | 读什么 | 怎么读 |
|---|---|---|
| 企业底座 | profile 根目录的统一配置文件 | 结构校验后原样公布 `config` 段的每个命名空间，并深冻结 |
| IAM | `config.iam`，分网时还核对 `install.networkZones` 和安装区域记录 | `configFrom: "unified-file"` 以文件为底，分网时先选网关与控制台，再应用原始行覆盖。文件缺失或分网时无法确定区域则拒绝加载 |
| 其他扩展 | `forgeEnterpriseBase.<命名空间>` | 以它为底，原始行配置覆盖其上，交给自己的校验器 |
| 任何扩展的密钥 | 系统凭据库 | `ctx.credentials.resolve(引用)`；配置里只有引用名 |
| 桌面壳 | 包内的统一配置文件，分网更新时还读取安装区域记录 | 从校验过的包目录读 `config.desktop`。分网时核对记录与 `install.networkZones`，按区域选择更新源 |

合并次序：统一配置文件里的取值先，行配置里显式写出的字段覆盖它。

有两处与直觉不同，都是宿主的做法（在锁定的 DSH `0.2.2-rc.5` 上核对）：

- `apply` 收到的 `config` 不是行里写的内容，而是经插件 schema 归一化、填好了默认值的对象。拿它当覆盖层，默认值会把文件里的取值逐个盖掉。覆盖层要用原始行配置 `ctx.fiber.rawConfig`。
- 后一层补丁给一个已有的行写 `config` 时，是整段替换，不是合并。IAM 的行靠 `configFrom: "unified-file"` 这个字段指明以文件为载体，所以 profile 级补丁要覆盖 IAM 的某个字段时，得把 `configFrom` 一并重写；漏写就等于告诉 IAM 只看这一行。小原的行同理：要覆盖它的某个字段，得把 `enabled: true` 一并重写。

### 8.2 代码怎么写

扩展从底座对象上读自己那一段，不读环境变量，也不读声明。下面的代码是示意，用来说明读取与合并的次序：

```js
export const inject = ['profileContext', 'forgeEnterpriseBase'];

export async function apply(ctx, config = {}) {
  // 宿主交来的 config 已填好 schema 的默认值，不能拿它当覆盖层：
  // 覆盖层是补丁层写下的原始行配置。
  const row = ctx.fiber?.rawConfig ?? config;
  // 底座公布的命名空间与原始行配置深合并；行里显式写出的字段优先。
  const merged = mergeDeep(ctx.forgeEnterpriseBase.xiaoyuan ?? {}, row);
  const parsed = validateConfig(merged);
  if (parsed.issues) throw new PluginError('CONFIG_INVALID');
  // 密钥只按引用读，取值不进配置。
  const token = await ctx.credentials.resolve('xiaoyuan_dev_pulsar_token');
}
```

- 所有扩展都依赖企业底座。底座对象上没有自己那一段时，表示该扩展没有企业配置，按各自的未配置状态处理；不回落到别的来源。
- 插件自己有 schema 时，覆盖层用原始行配置，不用 `apply` 的入参，原因见 §8.1。小原就是这样读的，上面的示意与它的做法一致。
- 宿主先单独校验行，行必须自己成立。员工包里小原的行只写 `enabled: true`，所以它的 schema 接受缺 `botName` 的行，这个字段由命名空间提供；合并后的配置在装配时由同一个校验器判定。
- 密钥在用到它的那一刻读，不在启动时读入后一直沿用。小原在每次连接时读所在区域环境的令牌，管理员换掉令牌后，下一次连接用新的。
- 运行时源码不从进程环境读取发布配置键，也不导入声明。`check:repo` 扫描这两点。
- 使用员工身份的功能照旧经 `forge-iam` 校验，与配置的来源无关。

### 8.3 模拟与测试

- 在开发机上模拟企业环境：在 profile 级补丁里给 `heluo-iam` 行写 `configFrom: "unified-file"`，在 profile 根目录放一份合成取值的 `.heluo-enterprise-config.json`，再用 `client-secret set` 把合成的 IAM 客户端密钥写进重定向的凭据库目录（`HELUO_FORGE_STORE_DIRECTORY`）。小原令牌没有供人执行的写入命令，开发调试用 `ctx.credentials.set` 写入。用员工包安装出来的 profile 已带这个标记。
- 不写标记时 IAM 只看行配置：想让 IAM 也读文件，标记不能省。
- 测试里拼一份底座对象即可，不需要经过出包：各命名空间就是扩展过去在补丁行里收到的那个对象，字段名与形态不变。

## 9. 现有的键放到哪里

### 9.1 对照表

两张表的第一列是键在发布配置文档里的路径，也是它唯一的名字：读取方与报错用的同一路径。对照见 `node scripts/env-contract.mjs report`。

IAM 的非密钥键落进 `config.iam`，字段名与 IAM 插件的配置字段相同。

| 文档里的路径 | 统一配置文件里的位置 | 必填 | 说明 |
|---|---|---|---|
| `plugin.iam.authMode` | `config.iam.authMode` | 必填 | 认证模式：confidential（企业目标部署必填）或 public（仅兼容无认证换票与刷新的部署） |
| `plugin.iam.clientAuthMethod` | `config.iam.clientAuthMethod` | 可选 | 客户端认证方法，confidential 必填，须与 IAM 登记的 token_endpoint_auth_method 一致 |
| `plugin.iam.clientSecretRef` | `config.iam.clientSecretRef` | 可选 | 客户端密钥的凭据引用名，confidential 必填；它不是密钥 |
| `plugin.iam.clientId` | `config.iam.clientId` | 必填 | 在 IAM 管理台登记的应用 client_id |
| `plugin.iam.discoveryUrl` | `config.iam.discoveryUrl` | 可选 | OIDC Discovery 文档地址（推荐）；设置后不得再设置 `plugin.iam.issuer` |
| `plugin.iam.issuer` | `config.iam.issuer` | 可选 | 受信任的 issuer；仅在显式端点模式下填写 |
| `plugin.iam.authorizationEndpoint` | `config.iam.authorizationEndpoint` | 可选 | 授权端点；显式端点模式必填 |
| `plugin.iam.tokenEndpoint` | `config.iam.tokenEndpoint` | 可选 | 令牌端点；显式端点模式必填 |
| `plugin.iam.jwksUri` | `config.iam.jwksUri` | 可选 | JWKS 地址；显式端点模式必填 |
| `plugin.iam.scopes` | `config.iam.scopes` | 可选 | 授权范围，必须包含 openid；IAM 6.0.3 下填 openid profile |
| `plugin.iam.revocationEndpoint` | `config.iam.revocationEndpoint` | 可选 | 访问令牌撤销端点 |
| `plugin.iam.userInfoEndpoint` | `config.iam.userInfoEndpoint` | 可选 | UserInfo 端点 |
| `plugin.iam.profileFields` | `config.iam.profileFields` | 可选 | UserInfo 字段映射，如 `workNo=work_no,name=pinyin` |
| `plugin.iam.callbackAddress` | `config.iam.callbackAddress` | 可选 | 回环监听地址，不接受 localhost |
| `plugin.iam.callbackPort` | `config.iam.callbackPort` | 可选 | 回环监听端口，0 为系统动态分配 |
| `plugin.iam.redirectPath` | `config.iam.redirectPath` | 可选 | 回调路径，默认 `/iam/callback` |
| `plugin.iam.managedModels.baseURL` | `config.iam.managedModels.baseURL` | 可选 | 企业模型网关的 Base URL，通常以 `/v1` 结尾 |
| `plugin.iam.<网络>.managedModels.baseURL` | `config.iam.<网络>.managedModels.baseURL` | 分网必填 | `dev`、`office` 各一处，按网关实际 API 前缀填写 |
| `plugin.iam.<网络>.gatewayConsoleUrl` | `config.iam.<网络>.gatewayConsoleUrl` | 分网必填 | 同一网络的个人 Key 申请页面，可包含路径、查询和片段 |
| `plugin.iam.defaultProvider` | `config.iam.defaultProvider` | 可选 | 默认模型路由的 Provider ID，配置网关时必填 |
| `plugin.iam.defaultModel` | `config.iam.defaultModel` | 可选 | 默认模型 ID |
| `plugin.iam.auxiliaryModel` | `config.iam.auxiliaryModel` | 可选 | 企业统一指定的辅助模型 ID（两网共用，用户无设置入口；当前默认留空以跟随用户选择的默认模型，后续企业统一设置后由网关目录提供流式能力接管会话标题、时间线摘要与翻译） |
| `plugin.iam.modelStreamIdleTimeoutMs` | `config.iam.modelStreamIdleTimeoutMs` | 可选 | 企业受管流的空闲超时毫秒数，缺省 630000 |
| `plugin.iam.modelStreamMaxRetries` | `config.iam.modelStreamMaxRetries` | 可选 | 流中断的重试上限，缺省 5 |
| `plugin.iam.maxContextWindow` | `config.iam.maxContextWindow` | 可选 | 企业模型上下文窗口上限，两网共用 |
| `plugin.iam.gatewayConsoleUrl` | `config.iam.gatewayConsoleUrl` | 可选 | 企业网关控制台地址 |
| `plugin.iam.gatewayCredentialGuideUrl` | `config.iam.gatewayCredentialGuideUrl` | 可选 | 创建个人网关凭证的操作教程地址 |
| `plugin.iam.gatewayResource` | `config.iam.gatewayResource` | 可选 | RFC 8707 resource 参数；IAM 6.0.3 不支持，保持不设 |

其余键的去向：

| 文档里的路径 | 去向 | 说明 |
|---|---|---|
| `plugin.iam.allowInsecureHttp` | `config.iam.allowInsecureClientAuthHttp`，另派生 `config.desktop.iam.allowedHttpOrigin` | 前者只在机密模式下为真；后者是桌面壳放行的唯一明文 HTTP 来源，只在允许且存在 HTTP 端点时出现 |
| `plugin.iam.secrets.clientSecret` | 凭据库记录 `iam-client-secret/<clientSecretRef>` | 不进统一配置文件；随包以加密文件交付，安装时写入 |
| `common.desktop.feedUrl` | `config.desktop.update.feedUrl` | 两网共用的桌面更新源地址 |
| `common.desktop.<网络>.feedUrl` | `config.desktop.update.<网络>.feedUrl` | 分网更新源，`dev`、`office` 各一处，与共用地址互斥 |
| `common.desktop.channel` | `config.desktop.update.channel` | 更新通道，缺省 stable |
| `common.desktop.publicKey` | `config.desktop.update.publicKey` | 更新包签名的 Ed25519 公钥 |
| `common.desktop.allowInsecureHttp` | `config.desktop.update.allowInsecureHttp` | 是否接受内网明文更新源；与 IAM 的同名开关相互独立 |
| `common.desktop.iamDisplayName` | `config.desktop.presentation.iamDisplayName` | 登录页与工具栏上身份平台的名称 |
| `common.desktop.iam.sessionReuse` | `config.desktop.iam.sessionReuse` | 壳内登录会话是否在进程内保留，供插件的授权页复用统一登录；只写 `true` 或 `false`，缺省关闭 |
| `common.desktop.iam.trustedOpenOrigins` | `config.desktop.iam.trustedOpenOrigins`，每个插件一组 | 可在保留的会话中打开授权页的插件及其伙伴站点的精确 origin；每项以第一个 `=` 分隔 `插件包名=origin`，插件包名最长 214 字符。只在 `sessionReuse` 为 `true` 时接受，身份平台的 origin 不在这里登记 |
| `common.desktop.iam.trustedOpenCallbacks` | `config.desktop.iam.trustedOpenCallbacks`，每个插件一组 | 这些插件自己的授权回调地址；每项以第一个 `=` 分隔 `插件包名=http://127.0.0.1:端口/路径`（或 `http://[::1]:端口/路径`），回环字面量、固定端口与非根路径，路径段可含等号。插件须在 `trustedOpenOrigins` 登记过 origin |
| `common.networkZones.dev` | `install.networkZones.dev` | 开发测试网的 DOP 入口，只供安装器探测 |
| `common.networkZones.office` | `install.networkZones.office` | 办公网的 DOP 入口，只供安装器探测 |
| `deploy/build.json` 的 `build.desktopExtensions`（不在文档里） | `employee-manifest.json` 的 `packages[].role` | 随员工包交付的扩展；不写时员工包只带企业底座。见 §9.2 |
| `deploy/build.json` 的 `build.disabledExtensions`（不在文档里） | `employee-manifest.json` 的 `packages[].disabled` | 随包但安装后不启用的扩展，条目带 `disabled: true`；不写时列出的扩展均选中启用。安装器装入依赖但不写入 `dsh.profile.bundles` |
| `deploy/build.json` 的 `build.extensionZones.<插件目录名>`（不在文档里） | `employee-manifest.json` 的 `packages[].networkZones` | 该扩展只适用的网络；不写为两个网络通用 |
| `plugin.xiaoyuan.<网络>.apiBaseUrl`、`.brokerUrl`、`.pulsarNamespace`（6 个，网络是 `dev` 或 `office`，统一配置文件里的键同名） | `config.xiaoyuan.<网络>.apiBaseUrl`、`.brokerUrl`、`.pulsarNamespace`，原样 | 两个环境 DEV、OA 的连接信息；命名空间写出时带 `aim/` 租户前缀。见 §9.2 |
| `plugin.xiaoyuan.botName` | `config.xiaoyuan.botName` | 机器人名称 |
| `plugin.xiaoyuan.<网络>.secrets.pulsarToken`（2 个） | 凭据库引用 `xiaoyuan_dev_pulsar_token`、`xiaoyuan_office_pulsar_token` | 不进统一配置文件；随包以加密文件交付，安装时写入。列表列出小原时，区域内的网络必须给出 |
| `plugin.skills-manager.<网络>.serverUrl`、`.namespaceId`（4 个，网络是 `dev` 或 `office`） | `config.skillsManager.<网络>.serverUrl`、`.namespaceId`，原样 | 企业 Nacos 服务根与命名空间；`deploy/build.json` 列出 `forge-plugin-skills-manager` 时可全部留空，填写任意项则适用网络与 `common.networkZones` 均须齐全，未列或非适用网络不交付；运行时仅在 `network.zone` 为 `dev`/`office` 时启用 |
| `plugin.skills-manager.<网络>.secrets.username`、`.password`（4 个） | 凭据库引用 `skills_manager_<网络>_username`、`skills_manager_<网络>_password` | 不进统一配置文件；随包以加密文件交付，安装时写入 |
| `common.pluginMarket.<网络>.indexes`（2 个） | `config.pluginMarket.<网络>.indexes` | 原生插件市场按网络的企业默认索引源，通用配置，不是原生插件的 `Config`。逗号分隔的字符串在出包时按锁定宿主规则校验规范化，写成该网络数组。安装器默认选择原生市场 bundle；底座按 `network.zone` 选当前网络，用 profile 侧预置记录区分企业默认与用户选择，经原生 `setIndexes` 写入、换网络时更新或清除，用户保存或清空后不覆盖 |
| `common.packageSources.<网络>.npmRegistry`、`.pythonIndex`（4 个，网络是 `dev` 或 `office`） | `install.packageSources.<网络>.npmRegistry`、`.pythonIndex`，原样 | 终端取包的企业源，必填，并要求 `common.networkZones` 齐全。安装器按判定的区域取当前网络那一组，写进 profile 的 `.npmrc`、用户级 `~/.npmrc` 与 pip 的用户配置，见[安装期网络区域判定与消费机制 §5.5](network-zone.md#55-包源规则与包管理器配置) |
| `common.build.publicLicense` | 构建自己的输入 | 由构建从文档读取，不进任何文件，不进终端 |
| `common.build.pptReportRepository`、`.pptReportAssetId`、`.pptReportSha256`、`.pptReportVersion`（4 个） | 构建自己的输入 | 由构建从文档读取，只在 `deploy/build.json` 列出 `forge-plugin-ppt-report` 时必填；不进任何文件，不进终端。四个键分别是承载原版资产的专用私有 GitHub 仓库坐标、Release Asset ID、归档 SHA-256 与归档版本 |
| `common.build.secrets.pptReportReadToken` | 构建自己的输入（密钥） | 只交给构建期下载子进程，用于读取专用私有仓库的 Release Asset；不进统一配置文件、密钥清单、凭据库、员工包或终端。建议使用仅授予该仓库 `Contents: Read` 的 fine-grained PAT |

### 9.2 需要单独说明的键

- **IAM 客户端密钥**：取值只在环境里的那一份文档中。出包后它是密钥清单里的一条，带 issuer、client ID 与认证方法等绑定信息，对应 `secrets/` 下一个加密文件。安装器解密后用 `client-secret set` 写入凭据库的保留记录域，再删除文件。运行时 IAM 经 `iam-client-secret-source` 端口读取，配置里只有引用名。密钥轮换后，已有会话按失效处理，员工重新登录。
- **内网 HTTP 开关**：`plugin.iam.allowInsecureHttp` 与 `common.desktop.allowInsecureHttp` 是两个独立的开关，分别确认。前者在机密模式下同时允许客户端密钥走明文 HTTP，所以它只用于受控内网。
- **桌面采集**由底座装配，`plugin.telemetry` 五项同进同退，不占用扩展列表。配置与密钥分开交付，网络边界见[桌面数据采集与存储](../design/client-data-collection.md)。
- **原生插件市场**：通用配置按网络分别提供 `common.pluginMarket.dev.indexes`（开发测试网）和 `common.pluginMarket.office.indexes`（办公网）；出包时按锁定 DSH `0.3.0-rc.2` 的地址规则校验并规范化各项，转成数组写入统一配置文件的 `config.pluginMarket.dev.indexes` 与 `config.pluginMarket.office.indexes`，无效 Git 地址或规范化后重复按该网络键路径以 `CONFIG_INVALID` 拒绝。它们是 DSH 原生 `@deepseek-ai/dsh-plugin-market` 的企业默认索引源，不是该插件的 `Config` 形状；由企业底座按 `network.zone` 选当前网络那一组，通过该服务的 `setIndexes` 写入。员工安装器把官方实验性市场 bundle `@deepseek-ai/dsh-experimental-plugin-market-bundle` 选入有企业底座的 profile 的 `dsh.profile.bundles`（不写 `dependencies`），选择在首次包操作成功后写入并随安装事务回滚；同版本维护只在全部核验成功后写入。底座把最近一次企业预置列表记在 profile 根 `.heluo-plugin-market-defaults.json`（`0600`）：Settings 用户层仍等于该记录时，换网络会更新为当前网络默认值，当前网络没有默认值时写入空列表清除旧预置；用户保存或显式清空后删除记录并永久保留用户选择；区域未判定时不预置也不改写，Settings 不可读时不写入。发布配置写了任意一组时，`common.networkZones.dev` 与 `.office` 必须同时给出，否则出包以 `CONFIG_INVALID` 停止。它归属于底座预置行为，不属于桌面扩展列表，也不新增 Forge 插件。
- **小原**：文档的 `plugin.xiaoyuan` 段去掉各分组里的 `secrets` 后原样是统一配置文件里的 `config.xiaoyuan`。每个环境三个连接字段（`apiBaseUrl`、`brokerUrl`、`pulsarNamespace`）进 `config.xiaoyuan.<网络>`，另有机器人名称 `botName`。小原没有限定网络时，两个环境都随包交付，用哪个环境不由配置决定：插件按底座公布的 `network.zone` 选用一个，没有键也没有字段表示默认环境。两个网络在文档、统一配置文件和插件配置里都叫 `dev` 与 `office`；照小原以前的叫法写 `oa`，会作为未知路径被拒绝。两个 Pulsar 令牌各写在所属网络的 `secrets` 里（`plugin.xiaoyuan.dev.secrets.pulsarToken`、`plugin.xiaoyuan.office.secrets.pulsarToken`），经密钥清单交付；清单里的名字是 `xiaoyuan.dev.pulsarToken` 与 `xiaoyuan.office.pulsarToken`，引用名是 `xiaoyuan_dev_pulsar_token` 与 `xiaoyuan_office_pulsar_token`，都由路径推出。小原是桌面扩展的一个角色：仓库构建配置文件 `deploy/build.json` 的 `build.desktopExtensions` 没有列出它时员工包不带小原插件，它在文档里的键不交付，写了也不报错；列出时它的键必须齐全：区域键 `build.extensionZones.forge-plugin-xiaoyuan` 不写即 9 个；限定了网络，只要那些网络的键，每个网络三个连接字段加一个令牌，别的网络的键不交付，安装器也只在那些网络的终端上装它（[安装期网络区域判定 CORP-DSH-ARCH-008 §4.3](network-zone.md#43-安装期裁剪不适用的扩展)）。不齐时出包以 `CONFIG_INVALID` 停止并点名。密钥只随员工包交付，没有在终端上补写的命令。插件在每次连接时按引用读取所在区域环境的令牌。
- **网络区域**由安装器判定。分网时 IAM 和桌面更新器将安装记录中的两个入口与配置核对。底座公布的 `network` 来自安装记录，机制见[安装期网络区域判定与消费机制](network-zone.md)。
- **桌面扩展**：除企业底座外，随员工包交付的插件都是桌面扩展，登记在声明里，构建配置文件按插件在 `packages/` 下的目录名称呼它们：研发套件（`forge-engineering-bundle`）、小原（`forge-plugin-xiaoyuan`）、技能管理器（`forge-plugin-skills-manager`）、专家（`forge-plugin-experts`）、DOP 工作台（`forge-plugin-devops-workbench`）、EGM（`forge-plugin-egm`）、PPT 汇报（`forge-plugin-ppt-report`）、桌面右键菜单（`forge-plugin-desktop-actions`）、云文档（`forge-plugin-wps`）与小原会议（`forge-plugin-meeting`）。哪些随包由仓库构建配置文件 `deploy/build.json` 的 `build.desktopExtensions` 决定，哪些安装后不启用由同一文件的 `build.disabledExtensions` 决定，各自适用哪个网络由同一文件的 `build.extensionZones.<插件目录名>` 决定；员工包作业把每个列出的扩展各构建一次，结论写进员工包清单的行（禁用的行带 `disabled: true`），四个桌面目标照包原样暂存。列出 `forge-plugin-ppt-report` 时，构建期还要求 `common.build` 的四个原版资产键与 `common.build.secrets.pptReportReadToken`；该令牌只供构建读取专用私有仓库的 Release Asset，不随包交付。禁用只让安装器保留依赖安装而不写入 `dsh.profile.bundles`，不改变 tarball 内容；草稿上不发布任何插件 tarball，企业底座与扩展都只随员工包交付。

## 10. 命名空间怎么划分

一个命名空间对应一个归属：谁的配置，就以谁命名，并登记在这个归属名下。

| 规则 | 做法 |
|---|---|
| 按归属划分 | 声明里每个命名空间写明 `owner`，取值是所属包的包名。键的 `field` 相对该命名空间的配置对象 |
| 归属是插件的 | 命名空间名取包名去掉作用域与 `forge-`、`plugin-`、`core-` 前缀后的部分：`@heluo/forge-core-iam` 对应 `iam`，`@heluo/forge-plugin-xiaoyuan` 对应 `xiaoyuan` |
| 归属是桌面壳的 | 桌面壳从包内读取 `desktop` 命名空间，按读取方分为 `update`、`presentation`、`iam` 三个子段 |
| 没有归属的 | 归属是安装器或构建的取值单列没有 `owner` 的命名空间：`network` 写进 `install` 段，供安装器探测和分网读取方核对；`build` 是构建自己的输入，不进任何配置文件 |
| 一个键只属于一个命名空间 | 键在它所在的命名空间里只有一个路径，一个路径也只属于一个键 |
| 文档的部分与段 | 文档分 `common` 与 `plugin` 两部分，命名空间的 `under` 指明它的段在哪一个之下：不属于任何插件的在 `common`，属于插件的在 `plugin`。每个命名空间一段，段名由命名空间的 `section` 给出，不给时就是命名空间名；归属是插件的，段名是插件的角色名。段里的路径就是键在声明里的属性名，规则见[规范 §4.3](../engineering/env-and-private-config-conventions.md)。插件的段去掉各分组里的 `secrets` 后原样是统一配置文件里的 `config.<命名空间>`，段里的名字就是插件配置里的名字 |
| 保留名 | `contractVersion`、`packageName`、`version`、`profile`、`network` 是底座对象自己的字段，命名空间不得使用 |
| 密钥不占字段 | 密钥只写在所属分组的 `secrets` 里，落点是凭据库里的一个引用。引用名由路径推出：去掉 `secrets` 是清单里的名字，前面加命名空间并转为小写下划线是引用名，如 `xiaoyuan_office_pulsar_token` |

现有的命名空间：

| 命名空间 | 归属 | 键数 | 进不进员工包 |
|---|---|---|---|
| `iam` | `@heluo/forge-core-iam` | 33 | 进 |
| `desktop` | `@heluo/forge-desktop` | 10 | 进，由桌面壳读 |
| `network` | 无 | 2 | 进，安装器探测，分网配置的 IAM 和桌面更新器核对记录；在文档的 `common` 部分，段名是 `networkZones` |
| `telemetry` | `@heluo/forge-enterprise-bundle` | 5 | 可选，集群名与双网地址进统一配置文件，账号与密码进密钥清单 |
| `xiaoyuan` | `@heluo/forge-plugin-xiaoyuan` | 9 | 可选：7 个进统一配置文件，2 个令牌进密钥清单 |
| `pluginMarket` | `@heluo/forge-enterprise-bundle` | 2 | 进：通用配置，可选，按网络写成 `config.pluginMarket.dev.indexes`、`config.pluginMarket.office.indexes`，供原生插件市场；由底座按当前网络和用户选择预置/清除企业默认值，并要求 `common.networkZones` |
| `skillsManager` | `@heluo/forge-plugin-skills-manager` | 8 | 可选（文档段 `skills-manager`）：4 个连接键进统一配置文件，4 个账号密码进密钥清单 |
| `packageSources` | 无 | 4 | 进，只供安装器；在文档的 `common` 部分，段名是 `packageSources`，必填并要求 `common.networkZones` |
| `docs` | `@heluo/forge-plugin-wps` | 6 | 两网各自的站点和应用标识进统一配置文件，两个应用密钥进密钥清单 |
| `meeting` | `@heluo/forge-plugin-meeting` | 1 | 必填（仓库构建配置文件已列出该插件并默认禁用）：会议服务的根地址进统一配置文件，两个网络同一个地址；插件不需要密钥 |
| `runtimeDependencies` | `@heluo/forge-enterprise-bundle` | 2 | 两网的托管依赖包名映射进统一配置文件 |
| `build` | 无 | 13 | 不进：构建自身的输入 6 个在文档里（许可、4 个原版资产键与 1 个构建专用只读令牌，其中后五项只在列出 `forge-plugin-ppt-report` 时必填，令牌不随包交付）；扩展列表、禁用列表与区域键 7 个在仓库的构建配置文件 `deploy/build.json`，写进员工包清单的行 |

表里的命名空间在文档里的位置：`iam`、`xiaoyuan`、`skillsManager`（段名 `skills-manager`）、`telemetry`、`docs` 在 `plugin` 部分，`desktop`、`network`、`pluginMarket`、`runtimeDependencies`、`packageSources`、`build` 在 `common` 部分。

新增一个扩展的企业配置时：在插件的 `Config` 里加字段，在声明的该扩展命名空间下（`under: 'plugin'`）加键并写明路径与说明。段里的名字就是插件配置里的名字：文档的段去掉各分组里的 `secrets` 后原样进统一配置文件的 `config.<命名空间>`，取值按网络分组时，插件配置里就用 `dev`、`office`。密钥不占字段，写在所属分组的 `secrets` 之下：属于某个网络的放 `<网络>.secrets.<名字>`，属于插件整体的放 `secrets.<名字>`，引用名由路径推出。运行 `node scripts/env-contract.mjs report` 核对，再运行 `node scripts/env-contract.mjs schema > docs/contracts/release-config.schema.json` 重新生成 JSON Schema，然后运行 `pnpm check`。工作流不需要改动。扩展代码里读 `forgeEnterpriseBase.<命名空间>`，不需要改底座。

## 11. 实现状态与未验项

本文描述的是目标链路。其中哪些环节已实现、哪些环节现在仍按旧方式运行，只在[企业配置声明与读取机制](enterprise-config.md#9-实现状态) §9 维护一份；该表“未实现”的环节，在落地之前按它“现状”一列描述的方式运行。

与整条链路有关的验证边界：

- 已有的证据都是仓库内可复跑的离线用例，以及 CI 在锁定的 DSH 上运行的宿主装配用例，不表示已与企业环境联调或可在生产使用。
- 发布工作流没有带这些改动实跑，也没有带真实的 Secret `HELUO_RELEASE_CONFIG` 跑过暂存步骤。首次出包时核对步骤摘要与回执列出的路径。
- 目标机的安装、首启与首次企业登录未测，按 `verify-app-regressions` 技能在三个平台取证。
- 小原读命名空间、按底座公布的网络区域选用环境并按引用读令牌的做法在锁定的 DSH `0.2.2-rc.5` 上核对过；三个平台的桌面安装包、真实企业服务与两个环境的真实连接未测。

## 12. 待确认

| 问题 | 需要谁回答 | 截止 |
|---|---|---|
| 小原的 9 个键由谁在何时写进发布配置文档 | 项目负责人 | 首次制包前。`deploy/build.json` 列出小原而文档里不写，出包停止并点名缺失的键；列表不列小原，出包就不带小原插件 |
| 小原的取值在员工包作业里随统一配置文件与清单一并写出，各桌面作业只取 Pulsar SDK 与暂存 | 项目负责人 | 已按[实施方案 §10](../plans/2026-12-10-enterprise-config-single-source.md#10-开工前须裁定的选择)的建议实施，待确认 |
| Windows x64、macOS ARM64 和 Linux 双架构按同一扩展清单随包交付小原插件 | 项目负责人 | 2026-12-15 确认平台范围。原生依赖与目标端验证见[小原插件设计](../design/plugins/forge-xiaoyuan.md#2026-12-15-四端桌面装配验证) |
| 环境里逐键保存的 Secret、两个 Variable（`HELUO_PUBLIC_LICENSE`、`HELUO_WITH_ENGINEERING`），以及两条旧 JSON 形态的 Secret 与仓库级的同名 Variable（`HELUO_XIAOYUAN_DEV_CONFIG`、`HELUO_XIAOYUAN_OA_CONFIG`）何时删除 | 项目负责人 | 首次用文档出包成功之后。它们不再被读取，留着也不生效。并入时把 `HELUO_WITH_ENGINEERING` 的现行取值换成扩展列表里的一项 `forge-engineering-bundle`（插件在 `packages/` 下的目录名；列表在仓库的构建配置文件 `deploy/build.json`）；文档里留着 `HELUO_WITH_ENGINEERING` 这个键会被拒绝 |
| 独立制包器与本机文件入口的退役（#901） | 项目负责人 | 2026-12-19 裁定：退役，不设读合成取值的 CI 演练入口。本机运行与 CI 走同一个入口，构建只以 `--config-json` 读文档 |
