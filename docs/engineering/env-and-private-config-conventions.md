# CI 环境变量与私有配置规范

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-ENG-005 |
| 文档名称 | CI 环境变量与私有配置规范 |
| 版本 | V1.4.0 |
| 文档状态 | 生效 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 负责 | 平台组（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-29 |
| 门禁 | 新增、改名或退役发布配置键，登记可随员工包交付的桌面扩展，改动仓库构建配置文件 `deploy/build.json` 的形状或读取方式，或修改制包脚本的配置入口时对照复核；改声明后运行 `node scripts/env-contract.mjs report` 核对清单，并运行 `node scripts/env-contract.mjs schema > docs/contracts/release-config.schema.json` 重新生成 JSON Schema。各条款的实现状态见 §1.3 |
| 确认人 | 项目负责人（当前用户） |
| 确认日期 | 2026-12-19 |
| 确认事项 | 将 CI 环境变量与私有配置规范转为正式生效基线；真实环境 Secret 与发布工作流实跑仍按正文边界取证 |
| 适用范围 | `release-bundle` 工作流、制包脚本及接收私有输入或交付密钥的扩展包 |

> 编制依据：2026-12-09 至 2026-12-11 对 `.github/workflows/release-bundle.yml`、统一声明 `services/forge-desktop/enterprise-config.mjs`、`scripts/lib/release-config.mjs`、`scripts/lib/private-bundle.mjs`、`scripts/lib/nacos-release.mjs`、`scripts/lib/repo-rules.mjs`、`scripts/build-employee-package.mjs`、`scripts/stage-desktop-payload.mjs` 与相关用例的核验，以及随本规范落地的离线用例和对真实文件的变异记录。2026-12-10 项目负责人确认取值入口只有 GitHub CI，没有发布机。2026-12-11 在锁定的 DSH `0.2.2-rc.5` 的隔离 Host 上核对了宿主对行配置的处理（§6.1），并对照 cordis `4.1.0` 与 `dsh-app-boot` 的源码。2026-12-13 项目负责人确认取值入口是环境里的一个 Secret、一份 JSON 文档，并把桌面扩展开关并入（[#783](https://github.com/hrygo/heluo-forge/issues/783)）；同日裁定除企业底座外随包交付的插件都归桌面扩展、终端资产只含企业底座，并收掉密钥的管理员手工预置入口（[#955](https://github.com/hrygo/heluo-forge/issues/955)、[#956](https://github.com/hrygo/heluo-forge/issues/956)）。2026-12-14 项目负责人确认发布配置文档按插件分组、保留显式的扩展列表、文档来源的报错用文档里的路径；同日进一步确认文档提升一级，分 `common` 与 `plugin` 两部分；同日就插件的取值如何交给插件裁定直接用这份 JSON 传递，文档不拆分：插件的段去掉密钥后原样进员工包的统一配置文件，两个网络的取值都随包交付，由插件按安装器判定的网络选用，小原的办公网在配置里改叫 `office`；同日裁定密钥只写在所属分组的 `secrets` 里，引用名由路径推出。2026-12-15 项目负责人裁定：保持单一 Secret，`credential set` 保持删除，暂存文件构建读完即删、作业末尾无论成败清理；发布配置键只以它在文档里的路径为名，去掉 `HELUO_` 键名；文档的形状由入库的 JSON Schema 给出，取代类型声明；实跑在合入之后（[#966](https://github.com/hrygo/heluo-forge/issues/966)）。2026-12-16 项目负责人裁定哪些包进最终员工包不再由 CI 的文档决定，改由仓库的配置文件给出，改动随包范围时不动 CI 变量（[#1042](https://github.com/hrygo/heluo-forge/issues/1042)）；文件是 `deploy/build.json`、各扩展适用的网络一并移入，是随 [ADR-41](../architecture/platform-architecture.md#14-架构决策记录) 落地的解读；列表没列的扩展，它在文档里的键不交付也不报错，是项目负责人 2026-12-16 确认的；角色只留在员工包内部、不另行去掉，也是项目负责人同日的裁定。2026-12-19 项目负责人裁定本地演练不再需要专用的配置入口，也不设读合成取值的 CI 演练入口：制包只经统一构建，它只以 `--config-json` 读发布配置文档；读每行 `路径=取值` 文件的 `--config`、读环境变量里的文档的 `--config-from-env` 与指定另一份构建配置文件的 `--build-config`，连同只经本机文件给出的 `plugin.iam.secrets.clientSecretFile` 与只供独立制包器使用的 Gitee 5 个键一并退役（[#901](https://github.com/hrygo/heluo-forge/issues/901)）。决策见 [ADR-39、ADR-40、ADR-41、ADR-42](../architecture/platform-architecture.md#14-架构决策记录)。发布工作流没有带暂存步骤与真实的 Secret 实跑；GitHub 的 Secret 只按名称核对，取值不可读。未核验项：已投放终端的现状。
>
> 关联文档：[开发约定](development-conventions.md)、[DSH 插件高阶规范](dsh-plugin-conventions.md)、[企业配置声明与读取机制](../architecture/enterprise-config.md)、[SQLite 存储规范](sqlite-storage-conventions.md)、[IAM 凭据接入指南](../../packages/forge-core-iam/docs/credential-access.md)、[Nacos 技能契约](../contracts/nacos-skills.md)、[桌面打包计划](../plans/2026-11-19-desktop-bundle-packaging.md)、[安装期网络区域判定与消费机制](../architecture/network-zone.md)、[实施计划](../plans/2026-12-09-env-and-private-config-standardization.md)、[企业配置单一声明与统一载体实施方案](../plans/2026-12-10-enterprise-config-single-source.md)、[发布配置单一 Secret 实施方案](../plans/2026-12-13-release-config-single-secret.md)、[随包插件统一归桌面扩展实施方案](../plans/2026-12-13-desktop-extensions-single-lane.md)。

## 1. 结论

本文规定发布配置的取值如何保存、如何声明、如何进入员工包、扩展包如何消费，以及保证它们不被绕过的检查。适用于 `release-bundle` 工作流、制包脚本和接收私有输入的扩展包。

- 仓库只放声明。取值只在 GitHub 的 `release-bundle` 环境里：没有发布机，仓库里也没有取值。唯一的例外是哪些扩展随包、各自适用哪个网络：它不是取值，是这次出什么包，写在仓库的构建配置文件 `deploy/build.json` 里（§4.4）。
- 环境里只有一个配置 Secret：`HELUO_RELEASE_CONFIG`。它的取值是一份 JSON 文档（下称发布配置文档），分 `common` 与 `plugin` 两部分：不属于任何插件的取值在 `common`，插件自己的取值在 `plugin`，一个插件一段，段里用它自己配置里的字段名，每个取值是一个字符串。取值随网络变化的键写在网络的名称 `dev` 或 `office` 之下；扩展没有限定网络时，两个网络的取值都随包交付。不设配置 Variable，也不逐键保存 Secret。
- 一个键只有一个名字：它在发布配置文档里的路径，如 `plugin.iam.clientId`。声明、文档、读取方、报错与清单都只认这个路径；除承载整份文档的 `HELUO_RELEASE_CONFIG` 外，没有 `HELUO_` 键名，也没有逐键的环境变量。
- 声明只有一个文件。一个键对应一个标量、一处声明；取值落在它路径所指的配置字段上。除企业底座外，随员工包交付的插件都是桌面扩展，登记在同一个文件里；哪些随包、适用哪个网络，是仓库构建配置文件 `deploy/build.json` 里的键（§4.4），不是文档里的键。
- 扩展只走一条通道。每个桌面扩展由员工包作业构建一次，随员工包交付，不单独发布；草稿上没有插件 tarball。
- 新增一个键不改工作流。管理员在这个插件的段里加一行；工作流只有一个映射行，把整份文档交给员工包作业的暂存步骤。
- 管理员照 `node scripts/env-contract.mjs report` 录入，在 `template` 输出的骨架上填写，保存前用 `validate` 核对；文档的形状与每个键的说明另由 `schema` 生成为 JSON Schema `docs/contracts/release-config.schema.json`，在文档里写 `$schema` 指向它，编辑器即补全键名并标出不合形状的写法。这些命令都只输出路径与说明，不输出取值。
- 私有配置在制包时写入私版制品，公版制品保持中性。
- 密钥不进补丁和插件包，只经交付文件进入系统凭据库。密钥只随员工包交付，没有供管理员手工预置的命令。在文档里密钥只写在所属分组的 `secrets` 里：属于某个网络的放在那个网络里，属于插件整体的放在它那一段里；引用名由路径推出，不另行声明。

声明之外，配置在包与终端上的载体、运行时的读取入口与防护范围见[企业配置声明与读取机制](../architecture/enterprise-config.md)。

### 1.1 术语

| 术语 | 含义 |
|---|---|
| 发布配置文档 | 环境 `release-bundle` 的 Secret `HELUO_RELEASE_CONFIG` 的取值：一个 JSON 对象，分 `common` 与 `plugin` 两部分，每个命名空间在所属部分里有一段，每个键在它的段里有一个路径，取值是字符串 |
| 发布配置键 | 制包工具的一个输入项，只有一个名字：它在发布配置文档里的完整路径，如 `plugin.iam.clientId`。声明以它在所属段里的路径登记它；文档、读取方、报错与清单都用这个路径，没有环境变量名 |
| 部分 | 发布配置文档的两块之一。`common` 放不属于任何插件的取值，`plugin` 放各插件自己的取值；每个命名空间由声明的 `under` 指明在哪一个之下 |
| 段 | 发布配置文档里属于一个命名空间的那一部分，在 `common` 或 `plugin` 之下。段名缺省同命名空间名，可以由声明改写，如两个网络区域入口所在的段叫 `networkZones` |
| 路径 | 一个键在文档里的位置：部分、段名加它在段里的路径，如 `plugin.xiaoyuan.dev.apiBaseUrl`。键在段里的路径就是它所填字段的路径，落在别处时由声明的 `field` 写明。声明、文档、拒绝、步骤摘要与骨架都以它点名 |
| `secrets` 分组 | 段或段内分组里名为 `secrets` 的对象，只放密钥，排在所在分组的最后。属于某个网络的密钥放在那个网络的分组里，属于插件整体的放在段里。取插件的段时整个去掉，密钥随密钥清单交付 |
| 随网络变化的键 | 取值随终端所在网络不同的键。在所属段里写在网络名 `dev` 或 `office` 之下，每个网络一套。扩展没有限定网络时，两个网络的取值都随包交付，插件运行时按安装器判定的网络选用；限定了网络，只交付那些网络的取值。文档里没有表示当前网络的键 |
| 暂存步骤 | 员工包作业里读取 Secret、校验文档并写成文件的步骤，命令是 `node scripts/env-contract.mjs stage` |
| JSON Schema | 发布配置文档的形状与每个键的说明，由声明生成并入库的 `docs/contracts/release-config.schema.json`。编辑器据它补全键名、标出不合形状的写法；它不判定取值 |
| 凭据引用 | 系统凭据库中一条记录的名字；配置里只出现引用，不出现取值 |
| 私有配置 | 不能进入公开仓库和公版制品、但不是凭据的取值，如内网地址、应用标识 |
| 密钥 | 用于认证的取值，如客户端密钥、密码、令牌 |
| 声明 | 登记全部发布配置键的唯一文件 `services/forge-desktop/enterprise-config.mjs`，只写键，不写取值 |
| 命名空间 | 声明里按归属划分的一组键，如 `iam`、`xiaoyuan`、`desktop` |
| 桌面扩展 | 员工包里除企业底座外的一个随包插件，研发套件与小原在内；在登记表里占一行，构建配置文件按它在 `packages/` 下的目录名称呼它 |
| 登记表 | 声明里 `build.extensions` 一项：每个桌面扩展的包名、它在员工包里的短名（`role`），以及它能否限定网络；插件目录名由包名去掉作用域得出 |
| 插件目录名 | 插件的包名去掉作用域，即它在 `packages/` 下的目录，如 `@heluo/forge-plugin-xiaoyuan` 是 `forge-plugin-xiaoyuan`；构建配置文件用它称呼一个插件 |
| 构建配置文件 | `deploy/build.json`：仓库里写明哪些桌面扩展随包、各自适用哪个网络的文件，随代码评审；它不是取值入口（§4.4） |
| 员工包 | 统一构建产出的交付包，含插件、安装器和统一配置文件 |
| 统一配置文件 | 员工包根的 `enterprise-config.json`，承载构建收到的全部非密钥取值；安装器把它复制到 profile 根目录 |
| 公版制品 | 配置中性的公开制品 |
| 私版制品 | 注入企业配置后仅随受限草稿分发的制品 |

### 1.2 非目标

- 运行时的进程环境变量的命名与改名。本文只规定它与发布配置键的边界，见 §3.4。
- 上游 DSH 与第三方工具自己的变量，以及 GitHub 自动注入的 `GITHUB_*`。
- 评审与模型工作流各自的 Secret（`OCR_*`、`PR_AGENT_*` 等）。它们由各自的工作流约定，不并入发布配置文档：并入等于让那些工作流读到 IAM 客户端密钥。
- 各插件配置字段的具体形态，由模块设计与契约维护。

### 1.3 条款状态

| 条款 | 状态 | 依据 |
|---|---|---|
| §3 命名与分类 | 已实现 | 小原的键是 9 个标量键，一个键对应一个标量 |
| §4 声明与发布配置文档 | 已实现 | 全部发布配置键登记在统一声明里，加载时自检。可携带的键见 `report`。扩展列表、禁用列表与区域键从仓库的构建配置文件读取，文档写了即拒绝并指向该文件，有用例。文档的解析、渲染、骨架、逐类拒绝与按路径报错有离线用例；插件的段去掉 `secrets` 后原样进统一配置文件，密钥只写在所属分组的 `secrets` 里、引用名由路径推出，有用例与变异记录；键只以路径为名，文档与读取方认同一路径，有用例；JSON Schema 与声明一致，有用例 |
| §4.4 仓库的构建配置文件 | 已实现，离线验证 | 文件的解析与逐类拒绝、按列表裁剪键记录、禁用标记写进员工包清单并由安装器保持不选中、文档拒收扩展列表、禁用列表与区域键，都有离线用例；统一构建读 tag 里这份文件的实跑待发版时完成 |
| §5.1 GitHub 环境 | 已实现 | 无 |
| §5.2 工作流交接 | 已实现 | 全工作流只映射 `HELUO_RELEASE_CONFIG` 一个 Secret，不读 Variable；映射它的步骤运行暂存命令，不运行构建；构建步骤带 `--config-json` 与 `--remove-config-json`；同一作业在构建之后有一步无论成败都删除暂存文件。`check:repo` 核对工作流，用例对每一项约束做过变异 |
| §5.3 本机运行 | 已实现 | 统一构建、`validate` 与 `stage` 只以 `--config-json` 读文档，别的配置选项以 `BAD_ARGUMENT` 拒绝，有用例；`validate` 与 `stage` 只按所在检出的 `deploy/build.json` 判定 |
| §5.4 制包器 | 已实现 | 文档拒绝未声明的键，报错点路径；必填由声明决定；构建自身的输入只从文档读取；IAM 与小原都复用插件的校验器，IAM 的校验器与制品按字节绑定 |
| §5.5 制品落点 | 已实现 | 非密钥取值由统一配置文件承载，哪些扩展随包与各自适用的网络由员工包清单的行承载；密钥由员工包的密钥清单承载，IAM 客户端密钥的绑定与小原的两个令牌都在清单里 |
| §5.6 平台差异 | 已实现 | Linux 的 deb 保留加密的密钥文件（#833）；三平台目标机未实测 |
| §6.1 配置消费 | 已实现 | IAM 与企业底座读统一配置文件，底座按命名空间公布；小原读底座公布的 `xiaoyuan` 命名空间 |
| §6.2 密钥消费 | 已实现 | 安装器按密钥清单把密钥写入凭据库，经已安装插件 CLI 的内部入口写入一个引用；没有供管理员预置的命令。小原、遥测与技能管理器按引用经 `ctx.credentials.resolve` 读取凭据 |
| §7 守卫 | 已实现 | R1、R2 与 R8 对真实工作流文件与真实文档做过变异记录；R5 的通用自检覆盖员工包清单交付的每个密钥，小原的两个令牌在内 |

以上“已实现”指仓库内有离线用例。发布工作流没有带暂存步骤与真实的 Secret 实跑，见 §9。

## 2. 现状

### 2.1 链路

| 步骤 | 现状 |
|---|---|
| 保存 | GitHub 环境 `release-bundle`，工作流有 8 处 `environment: release-bundle`。配置只有其中这一个 Secret `HELUO_RELEASE_CONFIG` |
| 声明 | 全部键登记在 `services/forge-desktop/enterprise-config.mjs`；读取方的键表、文档的部分、段与路径、文档可携带的键、文档骨架、JSON Schema 与清单报告从它派生 |
| 录入 | 管理员用 `node scripts/env-contract.mjs template` 生成骨架，在文档里写 `$schema` 指向 `schema` 生成的 JSON Schema 的一份副本，编辑器补全键名并标出不合形状的写法；对照 `report` 的说明填写，用 `validate` 核对后保存为 Secret |
| 映射 | 员工包作业的暂存步骤映射这一个 Secret，全工作流共 1 行；其余作业不映射配置 |
| 暂存 | `node scripts/env-contract.mjs stage --output <file>`：解析文档，用构建自己的规则校验，为每个取值登记遮盖，写出 `0600` 的文件，把各部分与段的路径表写进步骤摘要 |
| 提取 | 构建步骤带 `--config-json <file>` 与 `--remove-config-json`，读完即删。文档展开成键记录后交给各读取函数，落点都取自声明；IAM、桌面更新、登录页显示名、网络区域入口、扩展列表与插件市场默认索引各走自己的提取函数，小原的段原样取用。文档的键记录先与仓库构建配置文件 `deploy/build.json` 的键并成一份，再按其中的扩展列表裁剪（§4.4）：没列的扩展的键不交付 |
| 解析 | 文档按 JSON 解析并展开成键记录；未知的部分、段或路径、放错了部分的段、文档不能携带的键按路径拒绝。文档来源的后续报错同样点路径 |
| 校验 | IAM 与小原都复用插件的校验器；IAM 的校验器与制品按字节绑定 |
| 落点 | 非密钥写入员工包根的统一配置文件。IAM 的补丁行只留 `configFrom: "unified-file"`，小原的补丁行只留 `enabled: true`，都不带取值。IAM 客户端密钥与小原的两个令牌写入员工包的密钥清单；哪些扩展随包、各自适用哪个网络写进员工包清单的行 |
| 运行期 | 安装器把统一配置文件复制到 profile 根。IAM 读它，企业底座读同一份并把每个命名空间公布在 `forgeEnterpriseBase` 上；小原读其中自己的命名空间；企业底座按 `network.zone` 选当前网络的一组 `pluginMarket.<网络>.indexes`，结合 profile 侧预置记录在原生市场用户层仍为企业预置时经原生 `pluginMarket.setIndexes` 写入或清除默认值，用户保存或清空后保留用户选择 |

### 2.2 键目录

`node scripts/env-contract.mjs report` 列出全部键。扩展列表、禁用列表与区域键由仓库的构建配置文件 `deploy/build.json` 给出（§4.4），其余键经发布配置文档传入。表中是键在文档里的路径，省略各行的共同前缀；读取方与报错用的也是它。

| 模块 | 路径 | 数量 | 类别 | 文档 | 落点 |
|---|---|---|---|---|---|
| IAM 登录 | `plugin.iam.` 加 `authMode`、`issuer`、`discoveryUrl`、`revocationEndpoint`、`clientId`、`scopes`、`callbackPort`、`callbackAddress`、`clientAuthMethod`、`clientSecretRef`、`secrets.clientSecret`、`allowInsecureHttp`、`managedModels.baseURL`、`defaultProvider` | 14 | 私有配置 13，密钥 1 | 是 | 统一配置文件的 `config.iam`，运行期由 IAM 读 profile 里那一份；密钥走员工包的密钥清单 |
| IAM 分网网关 | `plugin.iam.dev` 和 `plugin.iam.office` 下各有 `managedModels.baseURL`、`gatewayConsoleUrl` | 4 | 私有配置 | 是 | 统一配置文件的 `config.iam.dev` 和 `config.iam.office`。四项成组填写，须提供两个区域入口和共用的 `defaultProvider`，不得混填全局网关与控制台地址。[配置示例](../architecture/enterprise-config-end-to-end.md#42-填写规则) |
| IAM 其余 | `plugin.iam.` 加 `authorizationEndpoint`、`tokenEndpoint`、`jwksUri`、`userInfoEndpoint`、`profileFields`、`redirectPath`、`gatewayResource`、`gatewayConsoleUrl`、`gatewayCredentialGuideUrl`、`defaultModel`、`modelStreamIdleTimeoutMs`、`modelStreamMaxRetries`、`maxContextWindow` | 13 | 私有配置 | 是 | 统一配置文件的 `config.iam`，运行期由 IAM 读 profile 里那一份。已退役的 RP 登出键 `plugin.iam.endSessionEndpoint` 与 `plugin.iam.postLogoutRedirectUri` 随非壳登录形态移除一并从声明删除，文档携带即按未知键拒绝并指出键名；`config.iam` 段携带 `logoutMode` 等已移除键时由 IAM 在加载时以 `IAM_CONFIG_INVALID` 指出键名 |
| 登录页显示名 | `common.desktop.iamDisplayName` | 1 | 私有配置 | 是 | 统一配置文件的 `config.desktop.presentation` |
| 壳内登录会话 | `common.desktop.iam.` 加 `sessionReuse`、`trustedOpenOrigins`、`trustedOpenCallbacks` | 3 | 私有配置 | 是 | 统一配置文件的 `config.desktop.iam`；后两项是 `插件包名=地址` 的列表，构建时按插件归组并交壳的读取器判定，登记而未开 `sessionReuse` 即拒绝 |
| 桌面更新 | `common.desktop.` 加 `feedUrl`、`dev.feedUrl`、`office.feedUrl`、`channel`、`publicKey`、`allowInsecureHttp` | 6 | 私有配置 | 是 | `config.desktop.update`。共用地址与分网地址互斥。分网需两网地址和 `common.networkZones` 两个入口，通道、公钥和 HTTP 开关共用。[配置示例](../architecture/enterprise-config-end-to-end.md#42-填写规则) |
| 网络区域 | `common.networkZones.dev`、`common.networkZones.office` | 2 | 私有配置 | 是 | 统一配置文件的 `install.networkZones` |
| 包源 | `common.packageSources.dev.npmRegistry`、`common.packageSources.dev.pythonIndex`、`common.packageSources.office.npmRegistry`、`common.packageSources.office.pythonIndex` | 4 | 私有配置 | 是 | 统一配置文件的 `install.packageSources`；四个键必填，并要求 `common.networkZones` 两个入口。安装器按判定的区域取当前网络那一组，写进 profile 的 `.npmrc`、用户级 `~/.npmrc` 与 pip 的用户配置，见[安装期网络区域判定与消费机制 §5.5](../architecture/network-zone.md#55-包源规则与包管理器配置) |
| 桌面扩展 | `common.build.desktopExtensions`、`common.build.disabledExtensions`，以及每个可以限定网络的扩展一个 `common.build.extensionZones.<插件目录名>`，现在是 `common.build.extensionZones.forge-plugin-xiaoyuan`、`common.build.extensionZones.forge-plugin-skills-manager`、`common.build.extensionZones.forge-plugin-experts`、`common.build.extensionZones.forge-plugin-wps` 与 `common.build.extensionZones.forge-plugin-meeting`。这七个键不进文档，取值写在 `deploy/build.json` 的 `build` 段里（§4.4） | 7 | 普通配置 | 否 | 员工包清单 `packages` 里的行：角色、可选的 `networkZones` 与可选的 `disabled: true`；不进任何配置文件 |
| 技能管理器 | `plugin.skills-manager.` 加 `dev.`、`office.` 各接 `serverUrl`、`namespaceId`、`secrets.username`、`secrets.password` | 8 | 私有配置 4，密钥 4 | 是 | 统一配置文件的 `config.skillsManager`；四个只读账号密码走员工包的密钥清单 |
| 桌面采集 | `plugin.telemetry.` 下的 `clusterName`、`dev.clusterNodes`、`office.clusterNodes`、`secrets.username`、`secrets.password` | 5 | 私有配置 3，密钥 2 | 是 | `config.telemetry` 与密钥清单，五项一起配置或全部省略 |
| 托管依赖 | `common.runtimeDependencies` 下的 `dev.packages`、`office.packages` | 2 | 私有配置 | 是 | 统一配置文件的 `config.runtimeDependencies` |
| 云文档 | `plugin.docs` 下的 `dev`、`office` 分别填写 `ksoBaseUrl`、`appId`、`secrets.appKey` | 6 | 私有配置 4，密钥 2 | 是 | 站点和应用标识进 `config.docs`，密钥进员工包密钥清单 |
| 小原会议 | `plugin.meeting.serverUrl` | 1 | 私有配置 | 是 | 统一配置文件的 `config.meeting`：会议服务的根地址，两个网络同一个；`deploy/build.json` 的 `build.desktopExtensions` 列有 `forge-plugin-meeting` 时必填；仓库当前列出它并列入默认禁用 |
| 原生插件市场 | `common.pluginMarket.dev.indexes`、`common.pluginMarket.office.indexes` | 2 | 私有配置 | 是 | 通用配置：统一配置文件的 `config.pluginMarket.dev.indexes`、`config.pluginMarket.office.indexes`；文档里英文逗号分隔，出包按锁定宿主规则校验规范化后为该网络数组；底座按网络区域选当前网络，以 profile 侧预置记录区分企业默认与用户选择并经原生 `pluginMarket.setIndexes` 写入、更换或清除；要求 `common.networkZones` 两个入口 |
| 小原 | `plugin.xiaoyuan.` 加 `dev.`、`office.` 各接 `apiBaseUrl`、`brokerUrl`、`pulsarNamespace`、`secrets.pulsarToken`，以及 `botName` | 9 | 私有配置 7，密钥 2 | 是 | 统一配置文件的 `config.xiaoyuan`；两个令牌走员工包的密钥清单 |
| 统一构建 | `common.build.publicLicense` | 1 | 普通配置 | 是 | 构建自己的输入，不进任何文件；构建不向任何注册表取包 |
| 统一构建：PPT 汇报原版资产 | `common.build.pptReportRepository`、`common.build.pptReportAssetId`、`common.build.pptReportSha256`、`common.build.pptReportVersion` | 4 | 私有配置 | 是 | 构建自己的输入，只在 `deploy/build.json` 的 `build.desktopExtensions` 列有 `forge-plugin-ppt-report` 时由构建读取，不进任何文件或终端 |
| 统一构建：构建专用令牌 | `common.build.secrets.pptReportReadToken` | 1 | 密钥 | 是 | 只在构建期交给下载子进程，用于读取专用私有仓库的 Release Asset；不进入员工包、密钥清单、凭据库或运行时配置 |

发布配置文档分两部分。`common` 放不属于任何插件的取值：出包自己的输入、桌面壳的设置、两个网络判定入口、两个网络的企业包源与原生插件市场的企业默认索引源。`plugin` 放插件自己的取值，一个插件一段。每个命名空间在所属部分里有一段，段里每个键在它的路径上：

| 部分 | 段 | 归属 | 路径 | 例 |
|---|---|---|---|---|
| `plugin` | `iam` | `@heluo/forge-core-iam` | 字段名；客户端密钥在 `secrets.clientSecret` | `plugin.iam.authMode`、`plugin.iam.secrets.clientSecret`、`plugin.iam.managedModels.baseURL` |
| `plugin` | `telemetry` | `@heluo/forge-enterprise-bundle` | 采集按网络分组，写入账号和密码共用 | `plugin.telemetry.dev.clusterNodes` |
| `plugin` | `xiaoyuan` | `@heluo/forge-plugin-xiaoyuan` | `<网络>.<字段>`，另有 `botName`；每个网络的令牌在 `<网络>.secrets.pulsarToken` | `plugin.xiaoyuan.dev.apiBaseUrl`、`plugin.xiaoyuan.office.secrets.pulsarToken` |
| `common` | `pluginMarket` | `@heluo/forge-enterprise-bundle` | 通用配置：`<网络>.indexes` 是各网络的英文逗号分隔索引源，不是原生插件配置；统一配置文件中该网络是数组 | `common.pluginMarket.dev.indexes`、`common.pluginMarket.office.indexes` |
| `plugin` | `skills-manager` | `@heluo/forge-plugin-skills-manager` | `<网络>.<字段>`；只读凭据在 `<网络>.secrets.username`、`<网络>.secrets.password` | `plugin.skills-manager.dev.serverUrl`、`plugin.skills-manager.office.secrets.password` |
| `plugin` | `docs` | `@heluo/forge-plugin-wps` | `<网络>.<字段>`；应用密钥在 `<网络>.secrets.appKey` | `plugin.docs.dev.ksoBaseUrl`、`plugin.docs.office.secrets.appKey` |
| `plugin` | `meeting` | `@heluo/forge-plugin-meeting` | `serverUrl`，两个网络同一个地址，没有密钥 | `plugin.meeting.serverUrl` |
| `common` | `desktop` | `@heluo/forge-desktop` | 分网更新源在 `dev`、`office` 下，壳内登录会话在 `iam` 下 | `common.desktop.dev.feedUrl`、`common.desktop.allowInsecureHttp`、`common.desktop.iamDisplayName`、`common.desktop.iam.sessionReuse` |
| `common` | `networkZones` | 没有归属，供安装器探测和分网读取方核对 | `dev`、`office` | `common.networkZones.dev` |
| `common` | `packageSources` | 没有归属，只供安装器按网络区域写入终端 | `<网络>.npmRegistry`、`<网络>.pythonIndex`，四个键必填 | `common.packageSources.dev.npmRegistry`、`common.packageSources.office.pythonIndex` |
| `common` | `build` | 没有归属，统一构建自己的输入 | 各键自己的路径 | `common.build.publicLicense`、`common.build.pptReportRepository`、`common.build.secrets.pptReportReadToken`；扩展列表、禁用列表与区域键不进文档，见 §4.4 |

小原是桌面扩展的一个角色。仓库构建配置文件 `deploy/build.json` 的 `build.desktopExtensions` 列出 `forge-plugin-xiaoyuan`（插件在 `packages/` 下的目录名）时，四端载荷都保留该扩展。默认填写两个网络的 9 项配置。限定单个网络时，只填写机器人名称和该网络的 4 项配置。未列出时小原的配置不交付，文档里写了也不报错（§4.4）。文档里的两个网络叫 `dev` 与 `office`，与网络判定入口、扩展的区域键是同一组名称；小原的配置里也叫这个名字，它的段去掉各分组里的 `secrets` 后原样是统一配置文件的 `config.xiaoyuan`（§5.4）。

桌面采集是企业底座内件，`telemetry` 不加入桌面扩展列表，也不受小原的区域限制。启用采集时必须同时提供两个网络的 ES 地址和安装器的网络判定入口。

小原与桌面采集把各自的网络配置分成 `dev`、`office` 两组，文档的段里就是这两组，名字与插件配置里的相同。原生插件市场默认索引也分 `dev`、`office` 两组，但这两组是通用配置里企业底座为原生市场准备的输入，不是原生插件配置形状：底座按网络区域取当前网络的一组数组，通过 `pluginMarket.setIndexes` 写入，并用 profile 侧的预置记录区分企业默认与用户选择。扩展没有限定网络时，两个网络的取值都随包交付，因为出包时不知道包会装到哪个网络；插件在运行时按安装器判定的网络选用。管理员用扩展的区域键限定了网络，就只交付那些网络的取值，别的网络的键不能写（§5）。不拆成按网络的两份文档：那样两个网络共用的取值要写两遍，出包也要跑两次。

密钥只写在所属分组的 `secrets` 里，别处不写：属于某个网络的放在那个网络里，如 `plugin.xiaoyuan.office.secrets.pulsarToken`，与那个网络的连接信息放在一起；属于插件整体的放在它那一段里，如 `plugin.iam.secrets.clientSecret`。`secrets` 只放密钥，不是密钥的键写进去，声明加载即失败；每个分组里 `secrets` 排在最后。引用名不另行声明，由路径得出：去掉 `secrets` 是密钥在密钥清单里的名字（`xiaoyuan.office.pulsarToken`），`<命名空间>_<名字>` 转成小写下划线是凭据引用（`xiaoyuan_office_pulsar_token`）。只有插件自己的配置用一个字段给出引用名时例外，即 IAM 的 `clientSecretRef`，那时声明用 `refField` 指出那个字段。

`common.build.secrets` 下的密钥是构建专用输入：统一构建在构建期读取，用来取得受保护的上游制品，当前只有 `common.build.secrets.pptReportReadToken`（读取承载原版 PPT 汇报技能归档的专用私有 GitHub 仓库的 Release Asset，建议使用仅授予该仓库 `Contents: Read` 的 fine-grained PAT）。它不随员工包交付，不进入密钥清单、凭据库或运行时配置；可携带的密钥清单不包含它，构建自检仍核对它未出现在任何产物中。

除企业底座外，随员工包交付的插件都是桌面扩展，登记在登记表里，括号里是插件在 `packages/` 下的目录名：研发套件（`forge-engineering-bundle`）、小原（`forge-plugin-xiaoyuan`）、技能管理器（`forge-plugin-skills-manager`）、专家（`forge-plugin-experts`）、DOP 工作台（`forge-plugin-devops-workbench`）、EGM（`forge-plugin-egm`，双网通用、没有配置键）、PPT 汇报（`forge-plugin-ppt-report`，双网通用、没有运行时配置键）与桌面右键菜单（`forge-plugin-desktop-actions`，双网通用、没有配置键）、云文档（`forge-plugin-wps`）、邮件（`forge-plugin-mail`，随包但默认不启用）与小原会议（`forge-plugin-meeting`，随包但默认不启用）。`deploy/build.json` 的 `build.desktopExtensions` 是逗号分隔的插件目录名列表，写完整包名也认，取值只能是登记表里的插件，这个键或整个文件不写时员工包只带企业底座（§4.4）。列出的扩展由员工包作业各构建一次，随全部桌面安装器目标交付，不单独发布。`build.disabledExtensions` 是同一文件里的禁用列表，逗号分隔，写已列在 `build.desktopExtensions` 中的插件目录名或完整包名；列在其中的扩展仍构建、随包并安装进 profile 依赖，但安装后不写入 `dsh.profile.bundles`，不加载插件，也不要求员工重装；研发套件与小原走专属装配通道，不能写在这个列表里。小原、技能管理器、专家、云文档与小原会议可以限定网络，各有一个区域键 `build.extensionZones.<插件目录名>`，取值是 `dev`、`office` 或两者，说明这个扩展只在哪些网络运行，不写即两个网络通用。区域键只对列表里有的插件有意义，可与禁用列表同时出现：不适用当前网络的配置裁剪照常先于安装进行；小原限定了网络，必填的键也只有那些网络的（§5）。角色与实现它的包在登记表里，不是取值。适用区域在安装期的作用见[安装期网络区域判定与消费机制](../architecture/network-zone.md)。

员工包里的研发套件保持配置中性，企业底座没有 Gitee 行：Gitee 插件不随员工包交付，它的主机与命令行配置在目标 profile 上，令牌在运行时取自用户的凭据库，所以没有对应的发布配置键。技能管理器的 8 个键（`plugin.skills-manager`）按桌面扩展规则与 `dev` / `office` 双网规则接入统一构建：列表没列 `forge-plugin-skills-manager` 时其在文档里的键不交付也不报错（§4.4）；列出时允许全留空，填任意项则适用网络 4 项齐全；非密钥进 `config.skillsManager`，账号密码经密钥清单写入凭据库，运行时仅在 `network.zone` 为 `'dev'` 或 `'office'` 时启用对应网络。统一构建的输入只有一个由构建自己从文档读取：许可。构建不向任何注册表取包，伴随包的 tgz 只来自交给构建的目录。网络区域的两个键写进员工包统一配置文件的 `install.networkZones`：安装器在安装时探测两个入口并记录所在网络，IAM 和桌面更新器在各自启用分网时核对这两个入口，机制见[安装期网络区域判定与消费机制](../architecture/network-zone.md)。包源的四个键写进同一个文件的 `install.packageSources`：安装器按判定的区域取当前网络那一组，写进包管理器的配置；内网地址按 §3.1 归入私有配置，在日志里被遮盖。

### 2.3 差距

| 编号 | 差距 | 后果 |
|---|---|---|
| G1 | 已关闭：小原的键是 9 个标量键，经声明的字段自检（步骤 5）；带旧形态标记的 Nacos 键已随 `plugin.nacos` 退役 | 无 |
| G2 | 已关闭：小原的两个令牌经员工包的密钥清单交付，安装时写入凭据库（步骤 4） | 无 |
| G3 | 已关闭：员工包有密钥清单，安装器经已安装插件 CLI 的内部入口写入任一引用；没有供管理员预置的命令（步骤 4） | 无 |
| G4 | 已关闭：小原读统一配置文件的 `xiaoyuan` 段，它的补丁行只留 `enabled: true`（步骤 5） | 无 |

四项差距均已关闭，处置与步骤见[企业配置单一声明与统一载体实施方案](../plans/2026-12-10-enterprise-config-single-source.md)。

## 3. 命名与分类

### 3.1 数据分类

| 类别 | 判定 | 例 | 允许出现的位置 |
|---|---|---|---|
| 普通配置 | 可以进入公开仓库和公版制品 | 许可证标识、随包扩展列表 | 发布配置文档、代码默认值、补丁、仓库的构建配置文件 |
| 私有配置 | 不能公开，泄露后不构成凭据 | 内网地址、client ID、命名空间、实例显示名 | 发布配置文档、私版补丁 |
| 密钥 | 用于认证 | 客户端密钥、密码、令牌 | 发布配置文档、密钥交付文件、系统凭据库 |

判定按顺序进行：是凭据即为密钥；否则不能进入公开仓库的为私有配置；其余为普通配置。无法判定时取更严的一类。企业内网主机地址、账号与个人数据按 [SECURITY.md](../../SECURITY.md) 不得进入仓库，归入私有配置或密钥。

密钥不得出现在补丁、插件包、日志、命令行参数、错误信息和模型上下文中。

### 3.2 键名规则

- 一个键只有一个名字：它在发布配置文档里的完整路径，由部分、段名与它在段里的路径三段组成，如 `plugin.iam.clientId`、`common.build.extensionZones.forge-plugin-experts`。后一个不进文档：它在仓库构建配置文件里写成 `build.extensionZones.forge-plugin-experts`，报错时写作 `deploy/build.json: build.extensionZones.forge-plugin-experts`（§4.4）。声明以它在段里的路径登记它，部分与段名由所属命名空间的 `under` 与 `section` 给出。没有环境变量名，也没有第二种写法。
- 键在段里的路径就是取值所填字段的路径，字段名保持插件配置里的写法，如 `callbackPort`、`managedModels.baseURL`。取值落在别处时，声明用 `field` 写明落点，现在只有两个网络判定入口，落在统一配置文件的 `install.networkZones` 下。
- 路径的每一段是字母或数字开头的名字，可以带连字符，如插件目录名 `forge-plugin-skills-manager`；点号只用来分层。
- 一个键只对应一个标量取值，不使用 JSON 或其他结构化取值。发布配置文档分两部分、每个命名空间一段，段里可以分组，如小原的两个网络、IAM 的 `managedModels`；分组只是位置，不把几个键并成一个值，每个键仍是一个字符串。
- 取值随网络变化的键，路径是 `<网络>.<字段>`，分组来自插件自己的配置：插件按网络分组时用 `dev` 与 `office`，与网络判定入口、扩展的区域键是同一组名称。扩展没有限定网络时，两个网络的取值都随包交付，由插件运行时按安装器判定的网络选用。文档里没有表示当前网络的键，也不为单个网络出包：扩展的区域键决定它在哪些网络装、交付哪些网络的取值。
- 文档里的位置由声明给出：部分是键所属命名空间的 `under`，段名可由命名空间的 `section` 改写；密钥的路径含一层 `secrets`（§4.1）。文档、读取方、报错、步骤摘要与骨架都用这一个路径点名。
- 路径一经发布保持不变。Secret 的取值读不回，改名等于让管理员在自己的文档里重写这一行后再保存一次。退役的键列入退役名单，用于对旧配置给出明确报错。
- 运行时的进程环境变量与发布配置键没有同名关系：前者是终端上的变量，用 `HELUO_FORGE_` 等前缀，如 `HELUO_FORGE_DEVOPS_DOP_ENDPOINT`；后者只以文档里的路径为名，出包后不存在于终端的环境里。以 `HELUO_` 开头的名字只有承载整份文档的 `HELUO_RELEASE_CONFIG`，以及各插件自己的运行时变量。

### 3.3 文档的保存与遮盖

全部取值在同一个 Secret 里。类别只决定取值能出现在哪里（§3.1），不决定它怎么保存：拿不准类别的键照常写进文档，不另找保存位置。

- 文档在 GitHub 之外只以 `0600` 文件存在，放在仓库之外。保存为 Secret 之后用完即删；要改一个键时在原文档上改，或重新用 `template` 生成骨架再填。
- 可选键不写就是未配置，不需要占位取值；空白字符串与未写相同。
- runner 在日志里只遮盖 Secret 的整串取值。单独印出的一个键的取值不是整串，不会被遮盖，所以暂存步骤按声明的 `sensitivity` 另行登记遮盖（§5.2）：`secret` 只要非空即登记，`private` 仅在长度不短于 8 个字符时登记（避免把 `true` 这类短词从后续日志划掉），`public` 不登记。
- 工作流、制包脚本与错误信息都不输出取值；报错只点名键的路径（§5.4）。

### 3.4 与运行时环境变量的边界

- 发布配置键只在出包时被制包工具读取。插件在终端上看到的是配置字段与凭据引用，看不到键的路径。
- `HELUO_FORGE_` 等前缀属于运行时的进程环境变量。`packages/*/src` 与 `services/*/src` 不得从进程环境读取发布配置文档：`check:repo` 对读取 `HELUO_RELEASE_CONFIG` 的运行时源码报错。各插件自己的运行时变量不在其列。
- 密钥不设进程环境变量。唯一的例外是在执行边界为第三方命令行注入它自己的契约变量，取值来自凭据库。

## 4. 声明

### 4.1 声明文件

全部发布配置键在一个文件里声明：`services/forge-desktop/enterprise-config.mjs`。它导出 `ENTERPRISE_CONFIG`，按命名空间组织；每个命名空间写明 `owner`（所属包的包名，没有归属时为 `null`）、`under`（它的段在发布配置文档的哪个部分）、可选的 `section`（它在发布配置文档里的段名）和它的 `keys`，键的属性名是它在文档的段里的路径，支持点号，如 `dev.apiBaseUrl`、`secrets.clientSecret`。声明是键的唯一来源：读取方的键表、文档的段与路径、文档可携带的键、文档骨架、JSON Schema 与清单报告都从它派生，别处不另存一份。

声明是纯数据模块，不导入其他包的源码。取值是否被所属插件的配置接受，由出包脚本导入该插件的校验器核对；出包工具链因此只需带上这一个文件和各校验器。现有的命名空间、键数与归属见[企业配置声明与读取机制](../architecture/enterprise-config.md) §5.1。

| 属性 | 层级 | 必填 | 含义 |
|---|---|---|---|
| `owner` | 命名空间 | 是 | 所属包的包名；没有归属时为 `null` |
| `under` | 命名空间 | 是 | 这个命名空间的段在发布配置文档的哪个部分：不属于任何插件的写 `common`，属于插件的写 `plugin` |
| `section` | 命名空间 | 否 | 这个命名空间在发布配置文档里的段名，缺省同命名空间名。小写，词间用连字符，可以取角色的名字 |
| `description` | 命名空间 | 否 | 这个命名空间的段是什么，一句话；JSON Schema 把它写在段上。写了就不是空白 |
| `keys` | 命名空间 | 是 | 该命名空间的键 |
| `extensions` | 命名空间，只有 `build` 有 | 是 | 桌面扩展的登记表：除企业底座外每个可随员工包交付的插件。每项写 `package`（实现它的包名）、`role`（它在员工包里的短名，小写加连字符，清单的行与 `<role>-plugin/` 目录用）与 `zoneKey`（能否限定网络）；构建配置文件按包名去掉作用域得到的目录名称呼它。`zoneKey` 为真的扩展对应 `keys` 里的一个区域键 `extensionZones.<插件目录名>`，在声明里的路径是 `common.build.extensionZones.<插件目录名>`，取值写在仓库构建配置文件的 `build.extensionZones.<插件目录名>`（§4.4）；为假的扩展不得有区域键 |
| `sensitivity` | 键 | 是 | `public` 为普通配置，`private` 为私有配置，`secret` 为密钥 |
| `kind` | 键 | 是 | `url`、`host`、`path`、`integer`、`boolean`、`enum`、`list`、`mapping`、`text` 之一 |
| `field` | 键 | 否 | 取值的落点，只在它不是键自己的路径时写：相对所属命名空间的配置字段路径，支持点号。不写时取值落在它路径所指的字段上。密钥不占字段，构建自身的输入由构建读取，都没有这一项 |
| `refField` | 键 | 否 | 只用于引用名由插件自己配置的一个字段给出的密钥：指出那个字段，引用名取它的取值。其余密钥不写，引用名由路径推出，为 `<命名空间>_<名字>`。没有叫 `ref` 的属性，也没有叫 `path` 的属性，写了声明加载即失败 |
| `validate` | 键 | 密钥必填 | 取值校验函数；非密钥字段由插件的 `Config` 校验，不在此重复 |
| `required` | 键 | 是 | 缺失是否导致构建失败 |
| `ci` | 键 | 否 | 是否接受它从发布配置文档给出，缺省为 `true` |
| `reason` | 键 | `ci` 为 `false` 时必填 | 文档不携带它的原因 |
| `description` | 键 | 是 | 这个键的含义与填写约束，一句话；`report` 原样输出，管理员录入时读的就是它 |
| `legacy` | 键 | 否 | 旧形态标记，值写明形态；带标记的键不要求上面的必填项 |

```js
// services/forge-desktop/enterprise-config.mjs，节选
const DESKTOP_EXTENSIONS = Object.freeze([
  Object.freeze({ role: 'engineering', package: '@heluo/forge-engineering-bundle', zoneKey: false }),
  Object.freeze({ role: 'xiaoyuan', package: '@heluo/forge-plugin-xiaoyuan', zoneKey: true }),
  Object.freeze({ role: 'skills-manager', package: '@heluo/forge-plugin-skills-manager', zoneKey: true }),
  Object.freeze({ role: 'experts', package: '@heluo/forge-plugin-experts', zoneKey: true }),
  Object.freeze({ role: 'devops-workbench', package: '@heluo/forge-plugin-devops-workbench', zoneKey: false }),
]);

const extensionDirectoryOf = (packageName) => packageName.replace(/^@[^/]+\//u, '');
const extensionZonesPath = (directory) => `extensionZones.${directory}`;

export const ENTERPRISE_CONFIG = Object.freeze({
  // 网络区域入口不属于任何插件，段在 common 之下，叫 networkZones，不叫命名空间的名字 network。
  // 键的属性名是它在段里的路径；取值落在别处时才写 field，这里是统一配置文件的 install.networkZones。
  network: {
    owner: null,
    under: 'common',
    description: '网络判定入口：安装器按应答的一方判定终端所在的网络',
    section: 'networkZones',
    keys: {
      dev: {
        field: 'networkZones.dev', sensitivity: 'private', kind: 'url', required: false,
        description: '开发测试网的 DOP 入口，只接受 http(s) origin；安装器在安装时把两个入口各探测一次，按应答的一方判定所在网络',
      },
    },
  },
  build: {
    owner: null,
    under: 'common',
    extensions: DESKTOP_EXTENSIONS,
    keys: {
      // 构建自己的输入与别的键一样以路径为名，没有 field。
      // 哪些扩展随包由仓库的构建配置文件给出：文档不携带这个键，所以 ci 为假，并写 reason（§4.4）。
      desktopExtensions: {
        sensitivity: 'public', kind: 'list', required: false, ci: false, reason: EXTENSIONS_FROM_REPOSITORY,
        description: `随员工包交付的扩展，逗号分隔，写在 deploy/build.json 的 build.desktopExtensions，每项是一个插件在 packages/ 下的目录名，写完整包名也认：${EXTENSION_DIRECTORIES}；不写时员工包只带企业底座。列了 forge-engineering-bundle 时研发套件随包；列了 forge-plugin-xiaoyuan 时它在发布配置文档里的键必须齐全，几个键看 extensionZones.forge-plugin-xiaoyuan：不写即两个网络、九个键都要，限了网络则只有那些网络的键要。列表没列的扩展，它在文档里的键不交付`,
      },
      disabledExtensions: {
        sensitivity: 'public', kind: 'list', required: false, ci: false, reason: EXTENSIONS_FROM_REPOSITORY,
        description: `随员工包交付但安装后不启用的扩展，逗号分隔，写在 deploy/build.json 的 build.disabledExtensions，每项必须同时列在 build.desktopExtensions，写插件在 packages/ 下的目录名或完整包名：${EXTENSION_DIRECTORIES}；不写时列出的扩展安装后均选中启用。被禁用的扩展仍构建并随包交付，安装器只装入 profile 依赖，不写入 dsh.profile.bundles；研发套件与小原走专属装配通道，不能写在这里`,
      },
      // 每个 zoneKey 为真的插件一个区域键，键是 extensionZones.<插件目录名>，写在 deploy/build.json 的 build.extensionZones.<插件目录名>。
      [extensionZonesPath('forge-plugin-skills-manager')]: {
        sensitivity: 'public', kind: 'list', required: false, ci: false, reason: EXTENSIONS_FROM_REPOSITORY,
        description: 'forge-plugin-skills-manager 只适用的网络：dev、office 或两者，逗号分隔，不填即双网通用；只在 build.desktopExtensions 列有 forge-plugin-skills-manager 时有效',
      },
    },
  },
});
```

```js
// 密钥条目示意：都不占字段，路径含一层 secrets。
// IAM 客户端密钥属于插件整体，放在段里的 secrets 下；引用名取自 plugin.iam.clientSecretRef，由 refField 指出。
'secrets.clientSecret': {
  refField: 'clientSecretRef', sensitivity: 'secret', kind: 'text', required: false, validate: nonEmptySecret,
  description: 'IAM 客户端密钥；不进包内配置文件，随员工包以加密文件交付，安装时按 plugin.iam.clientSecretRef 给出的引用名写入系统凭据库',
},
// 小原办公网的令牌属于办公网，放在那个网络的 secrets 下；引用名由路径推出，是 xiaoyuan_office_pulsar_token。
'office.secrets.pulsarToken': {
  sensitivity: 'secret', kind: 'text', required: false, validate: nonEmptySecret,
  description: '小原办公网的 Pulsar 令牌；不进统一配置文件，随员工包以加密文件交付，安装时按引用 xiaoyuan_office_pulsar_token 写入凭据库；deploy/build.json 的 build.desktopExtensions 列有 forge-plugin-xiaoyuan 时必填',
},
```

声明规则：

- 只含名称、类型和说明，不含取值；示例一律使用 `corp.example` 等占位。
- 键是它所在命名空间里的路径，一个键只属于一个命名空间。
- 声明加载时自检，不通过即失败：键是点号分隔的路径，环境变量的写法不算；类别与类型合法；不进文档的键写明原因；密钥在所属分组的 `secrets` 之下，不占字段，不写引用名，并有校验函数；不是密钥的键不写在 `secrets` 之下，写了 `field` 时它与键的路径不同；每个键有 `description`。IAM 的键，或它的 `field`，还须是所属插件 `Config` 接受的字段；小原的键须是它的企业命名空间接受的字段，由员工构建导入它的校验器核对。写入其他文件的键，用例证明取值到达该落点。
- 路径自检，不通过即失败：两个密钥去掉 `secrets` 后路径不相同，否则凭据引用相撞；一个路径不同时是取值和分组；段名不重复，符合 §3.2 的写法；每个命名空间写明它的部分，且只有 `common` 与 `plugin` 两种。
- 登记表自检：每个扩展有实现它的包，包名以 `@heluo/forge-` 开头，一个包只实现一个扩展，插件目录名不重复；角色是小写加连字符，不与别的扩展相同；`zoneKey` 为真的扩展在 `build` 的键里有自己的区域键，为假的没有，没有对应扩展的区域键也不留。
- 文档里取值为空白的键按未设置处理，密钥也一样：可选密钥不写即未配置，不随包交付，空白取值不触发校验（与 §3.3 一致）。`required` 为真的键缺失即构建失败；取值给了而校验不过，构建同样失败。
- 仍按旧形态交付的键可通过 `legacy` 标记登记在所属命名空间下；现有各扩展（含 `skillsManager`）均已纳入统一声明，当前无 `legacy` 键。
- 同一组的键共用一个不进文档的原因，在声明文件里写成一处常量。

### 4.2 派生物

以下内容由声明派生，不手工维护第二份：

- 读取方的键表、文档的段与路径、文档与键记录互转的解析与渲染、文档可携带的键清单与未声明的键的检查，见 `scripts/lib/release-config.mjs`。
- 文档形状的 JSON Schema `docs/contracts/release-config.schema.json`，由 `node scripts/env-contract.mjs schema` 输出并入库，用 2020-12 方言：两部分、各段与各分组都是封闭的对象，每个键是它路径上的一个字符串属性，带它的 `description`，必填的键带非空与非空白约束（`minLength: 1`、`pattern: "\\S"`）并列在所在对象的 `required` 里，且 `required` 沿对象树向上汇总到各段所属部分与根对象，段上写明它是什么，每个 `secrets` 分组写明其中的密钥按哪个引用写入凭据库。用例核对入库文件与命令的输出逐字一致，并按生成器用到的关键字核对：骨架通过核对，写错的键、多出来的键、不是字符串的取值、空文档、缺必填段与空白必填键被标出；改声明后重新生成。管理员在文档顶层写 `$schema` 指向它的一份副本，编辑器即补全键名并做同样的标注。它不判定取值，也不写取决于别的键的规则：这两样由 `validate` 判。
- 清单报告与文档骨架，由 `node scripts/env-contract.mjs report` 与 `template` 输出。`report` 加 `--json` 得到结构化结果，连同登记表。两者按部分与段列出每个键的路径、类别、是否必填、文档是否携带与 `description`，不含取值。管理员照它们录入。

工作流没有由声明生成的部分：文档是一个整体，工作流不逐键引用。

### 4.3 发布配置文档

文档是 Secret `HELUO_RELEASE_CONFIG` 的取值，由 `scripts/lib/release-config.mjs` 的 `releaseConfigFromJsonText` 解析：

- 一个 JSON 对象，分 `common` 与 `plugin` 两部分：`common` 放不属于任何插件的取值，`plugin` 放插件自己的取值。每个命名空间在所属部分里有一段，段名是声明给的，缺省同命名空间名；段里每个键在它的路径上，取值是字符串；随网络变化的键在段里按网络再分一层，如 `plugin.xiaoyuan.office.apiBaseUrl`；密钥只写在所属分组的 `secrets` 里，如 `plugin.xiaoyuan.office.secrets.pulsarToken`（§2.2）。现在有 8 个段携带取值：`common` 里的 `desktop`、`networkZones`、`pluginMarket` 与 `build`，`plugin` 里的 `iam`、`xiaoyuan`、`skills-manager` 与 `telemetry`。没有取值的部分可以不写，写了的部分必须是 JSON 对象。顶层还可以有 `$schema`，写文档形状的 JSON Schema 的地址：它只给编辑器用，构建不读它，键记录与暂存写出的文件都不带它；它不是字符串时拒绝。
- 可携带的键是声明中 `ci` 为真的键。其余键写入即拒绝。声明里有、文档不携带的键报 `CONFIG_INVALID` 并说明原因（扩展列表、禁用列表与区域键），声明里没有的报 `CONFIG_UNKNOWN_KEY`，已退役的键（如 `plugin.iam.secrets.clientSecretFile`、`plugin.gitee.host`）也在其中。两类拒绝都不猜测键的归属。扩展列表、禁用列表与区域键的报错把它们指向仓库的构建配置文件（§4.4）。
- 未知的部分、未知的段与未知的路径报 `CONFIG_UNKNOWN_KEY` 并点名。段写在另一个部分之下，或仍按没有部分时的写法直接写在顶层，同样算未知，报错指出它所在的部分。部分、段与分组不是 JSON 对象，或取值不是字符串、带换行与空字节，报 `CONFIG_INVALID` 并点名路径。
- 取值为空白的键按未设置处理，不进入暂存文件。
- 不是合法 JSON 时报 `CONFIG_INVALID`，只给出行列位置。JSON 解析器自己的报错会引用出错处附近的原文，那里可能是凭据，所以不转发它。
- 解析后的键记录按声明次序排列，与保存时的书写次序无关。

文档的后续校验，即各插件的校验器与出包规则，报错都点路径：管理员是照路径写的。

暂存步骤写出的文件与 Secret 是同一种形状：按段分组，只含已设置的键，缩进两个空格。构建读它时再解析一次，适用的规则相同。读完即删：带 `--remove-config-json` 的构建在读完的那一刻删掉文件，再去判定文档，被拒的文档同样不留在磁盘上。

### 4.4 仓库的构建配置文件

哪些扩展随员工包交付、其中哪些安装后不启用、各自适用哪个网络，由仓库的 `deploy/build.json` 给出，是取值不进仓库的唯一例外（§1）：它不是密钥，也不是内网地址，说明的是这个 tag 出什么包，随代码评审，改它不动 Secret。这些键不由文档携带（§4.3）。

```json
{
  "build": {
    "desktopExtensions": "forge-engineering-bundle, forge-plugin-xiaoyuan, forge-plugin-skills-manager, forge-plugin-experts, forge-plugin-devops-workbench, forge-plugin-egm, forge-plugin-desktop-actions",
    "extensionZones": { "forge-plugin-experts": "dev" },
    "disabledExtensions": "forge-plugin-devops-workbench, forge-plugin-experts"
  }
}
```

当前构建配置保留专家插件的开发测试网限制。小原 AI 助手在开发测试网和办公网均随包安装。出包前应核对发布配置文档中的 `plugin.xiaoyuan.botName` 以及 `dev`、`office` 两组连接参数和令牌，共 9 个必填键。

- 一个 JSON 对象，只有 `build` 一段。段里是 `desktopExtensions`、可选的 `disabledExtensions`，以及可以限定网络的每个插件一个 `extensionZones.<插件目录名>`；取值都是字符串。列表、禁用列表与区域键用插件在 `packages/` 下的目录名称呼一个插件，如 `forge-plugin-xiaoyuan`，写完整包名 `@heluo/forge-plugin-xiaoyuan` 也认；登记表里的角色短名（如 `xiaoyuan`）不认，报错列出可以写的目录名。别的部分或别的键报 `CONFIG_UNKNOWN_KEY`；不是合法 JSON、不是对象、取值不是字符串，报 `CONFIG_INVALID`。报错点名文件与键在段里的位置，如 `deploy/build.json: build.desktopExtensions`，不回显取值。
- 插件与区域的规则与文档携带它们时相同：插件取自登记表，至多一次；区域键只对列表里有的插件有意义，取值是 `dev`、`office` 或两者。禁用列表只接受已列在 `desktopExtensions` 中的登记扩展，每个至多一次；未知、重复、未随包的条目与走专属装配通道的研发套件、小原均报 `CONFIG_INVALID`。禁用标记写入员工包清单对应扩展行的 `disabled: true`，不改变 tarball 内容与桌面暂存资产；安装器把该归档装入 profile 依赖，但不写入 `dsh.profile.bundles`，再次安装与升级保持不选中；从禁用列表移除后，下一次安装恢复选中。
- 统一构建从被构建的源码根目录读它，也就是打 tag 的那个提交里的那一份。`validate` 与 `stage` 读所在检出的那一份，没有指定另一份的选项：随包范围只有仓库自己说了算。源码根目录没有这个文件时员工包只带企业底座。
- 构建把文件的键与文档的取值并成一份键记录，再按列表裁剪。列表没列的扩展，它在文档里的键连同令牌都不交付，不报错；限了网络的扩展只取那些网络的键。裁掉的键由步骤摘要按路径列出，文档里登记了却没随包的扩展因此看得见。列出的扩展照旧判定：列了小原，它的键必须齐全（§5.4）。
- 管理员首次用新构建出包前，从文档里删掉 `common.build.desktopExtensions`、`common.build.disabledExtensions` 与 `common.build.extensionZones`，其余不动。不删，暂存步骤以 `CONFIG_INVALID` 停下并指向本文件。

## 5. 出包

### 5.1 GitHub 环境

- 只使用 `release-bundle` 一个环境，它是取值的唯一入口。项目没有发布机。
- 环境里只有一个配置 Secret：`HELUO_RELEASE_CONFIG`，取值是 §4.3 的文档。不设配置 Variable，也没有逐键保存的配置 Secret：它们不再被读取，留着也不生效，首次用文档出包成功后删除。
- Secret 的取值读不回。管理员在仓库之外保存文档的一份副本，重录之前先确认这份副本还在。
- 工作流不在日志里打印文档与它的任何取值。日志遮盖只是兜底，不作为保护手段。

录入步骤：

1. `node scripts/env-contract.mjs template > <仓库外的文件>`，得到带全部键的骨架，按段分组；只列必填的七个键时加 `--required`。
2. 用 `node scripts/env-contract.mjs schema > release-config.schema.json` 把 JSON Schema 写到文档旁边，在文档第一行写 `"$schema": "./release-config.schema.json"`：编辑器由此补全键名，并标出写错的键、多出来的键、不是字符串的取值与缺失的必填键。对照 `node scripts/env-contract.mjs report` 的说明填写，文件权限设为 `0600`。
3. `node scripts/env-contract.mjs validate <文件>`：用构建自己的规则核对，只输出键的数量与被拒绝的路径。
4. `gh secret set HELUO_RELEASE_CONFIG --env release-bundle < <文件>`。
5. 删除本地文件，或把它移到长期保存的位置。

### 5.2 工作流交接

员工包作业分两步取得配置，其余作业不接触配置：

| 步骤 | 做什么 | 约束 |
|---|---|---|
| 暂存 | `env:` 下映射 `HELUO_RELEASE_CONFIG: ${{ secrets.HELUO_RELEASE_CONFIG }}`，运行 `node scripts/env-contract.mjs stage --output "$RUNNER_TEMP/release-config.json"` | 全工作流只有这一行映射配置。它解析并校验文档，登记遮盖，写出 `0600` 的文件，不覆盖已有文件；把各段的路径表、随包的扩展与文档里因列表而没交付的键追加到步骤摘要 |
| 构建 | 运行 `node scripts/build-employee-package.mjs --config-json "$RUNNER_TEMP/release-config.json" --remove-config-json` | 只读暂存写出的文件，读完即删。`--config-json` 是构建唯一的配置选项，没有读环境变量或别的文件的选项。也不带 `--license` 与 `--companions-npm-registry`：这两项是文档里的键，与文档同时给出时构建拒绝。随包范围读被构建源码里的 `deploy/build.json`（§4.4） |
| 清理 | 作业的最后一步 `if: always()`，运行 `rm -f "$RUNNER_TEMP/release-config.json"` | 无论成败都运行。构建已经删过一次时它无事可做；没走到构建的运行由它收尾 |

- 暂存步骤是唯一读到整份文档的进程。构建步骤的环境里没有配置取值。暂存写出的文件与 Secret 是同一种形状（§4.3）。
- 暂存步骤写出 `0600` 文件，构建读完即删，作业末尾无论成败都清理；构建的子进程环境里没有任何取值。这是项目负责人 2026-12-15 确认的口径，取代 2026-11-24 的「配置值只存在于构建进程内存」：文件只在暂存步骤与构建读完之间存在于 runner 的临时目录，被拒的文档同样不留在磁盘上，不进任何制品与 Actions artifact。换来的是构建步骤及其子进程（包管理器、编译器、打包工具）的环境里没有任何配置取值。
- 除 runner 令牌 `GITHUB_TOKEN` 外，工作流不映射其他 Secret；不读取任何 Variable。
- 不在 `run:`、`with:` 或条件表达式里直接展开 Secret。注释可以引用映射行与表达式：注释不是展开。
- 映射后的值不参与版本号、文件名与提交信息。
- 桌面作业不读取配置，也不构建扩展。除企业底座外的每个随包插件由员工包作业构建一次；哪些扩展随包、各自适用哪个网络，由员工包清单的行说出。桌面作业照包原样暂存，不做自己的判断。
- 暂存或构建拒绝文档时，作业在这一步失败，指出路径；没有任何制品产出。

### 5.3 本机运行

统一构建、`validate` 与 `stage` 只有一个配置入口：发布配置文档，以 `--config-json <file>` 传入（§5.2）。没有为本机另设的入口：读环境变量里的文档（`--config-from-env`）、读每行 `路径=取值` 的文件（`--config <file>`）与指定另一份构建配置文件（`--build-config`）的选项均已删除，给了即以 `BAD_ARGUMENT` 拒绝。IAM 客户端密钥只经文档里的 `plugin.iam.secrets.clientSecret` 给出，指向另一个文件的 `plugin.iam.secrets.clientSecretFile` 与只供独立制包器使用的 Gitee 5 个键已从声明退役（#901）。

在本机运行与在 CI 上走的是同一个入口、同一套规则：

- 文档先经 `node scripts/env-contract.mjs validate <文件>` 核对，再由构建以 `--config-json <文件>` 读取；随包范围读所在检出的 `deploy/build.json`（§4.4），没有指定另一份的选项。
- 文档是仓库之外权限 `0600` 的文件：权限过宽时构建以 `CONFIG_PERMISSIONS` 停止。放在仓库内时必须未被 Git 跟踪且受 Git 忽略。
- 文档只放合成取值：地址指向模拟服务，密钥是合成的。真实的取值只在 `release-bundle` 环境的 Secret 里（§5.1），不写进本机文件。
- 不设读合成取值的 CI 演练入口：需要模拟包时在本机制作。

### 5.4 制包器

| 步骤 | 规则 |
|---|---|
| 读取声明 | 导入统一声明，以及待构建的每个包的 `Config` 校验器；校验器与制品按字节绑定 |
| 解析 | 文档按 §4.3 解析并展开成键记录，未知的部分、段或路径、不能携带的键即失败。构建只有这一个配置来源：它从暂存写出的文件读文档，没有读环境变量或别的文件的选项 |
| 读取输入 | 许可从文档 `common.build` 段的 `publicLicense` 读取，包源从 `common.packageSources` 段的四个键读取，哪些扩展随包、各自适用哪个网络从仓库构建配置文件 `deploy/build.json` 读取（§4.4）。列表列有 `forge-plugin-ppt-report` 时，文档还必须给出 `common.build` 的四个原版资产键与构建专用密钥 `common.build.secrets.pptReportReadToken`，由构建读取后仅在构建期使用。文档没给许可即失败；四个包源键缺一、取值不是不带账号、查询串与片段的 http(s) 地址，或没给两个区域入口，同样失败并点名路径。构建不向任何注册表取包 |
| 校验 | 非密钥经插件的 `Config` 校验并做跨字段检查；密钥经声明的 `validate` 校验。键记录先按 `deploy/build.json` 的扩展列表裁剪（§4.4）。列表列出小原时它的键必须齐全：区域键不写即九个，限了网络只有那些网络的五个；没列的扩展的键与被区域键排除的网络的键不交付，不报错 |
| 必填 | 声明中 `required` 为真的键缺失即失败，文档里的 `plugin.iam.authMode`、`plugin.iam.clientId`、`common.build.publicLicense` 与 `common.packageSources` 的四个键，共七个。另有两种按条件必填：列出小原时它的键必须齐全；列出 `forge-plugin-ppt-report` 时 `common.build.pptReportRepository`、`common.build.pptReportAssetId`、`common.build.pptReportSha256`、`common.build.pptReportVersion` 与 `common.build.secrets.pptReportReadToken` 必须齐全 |
| 插件的段 | `plugin` 里一个插件的段就是它的配置：去掉各分组里的 `secrets` 后原样是统一配置文件的 `config.<命名空间>`，段里的名字即插件配置里的名字，不按键另行拼装。小原由 `releaseSectionOf` 取段，交给它自己的校验器；IAM 的段另有出包开关与密钥绑定，由它自己的读取函数处理 |
| 写入 | 非密钥写入员工包根的统一配置文件；哪些扩展随包、各自适用哪个网络写进员工包清单的行；密钥写入密钥交付清单 |
| 报错 | 只点名键的路径，不回显取值；来自 `deploy/build.json` 的键写作 `deploy/build.json: build.<键在段里的路径>` |
| 自检 | 敏感扫描、闭包校验、独立验包；公版输入必须配置中性 |

校验失败的键在第一份制品产出之前就被拒绝。暂存步骤在构建开始之前用同一套规则再判一次，所以工作流里拒绝发生在暂存步骤。CI 上不核验 Discovery，因为 runner 访问不到企业 IAM；回执记为未核验，首次企业登录时验证。

### 5.5 制品落点

| 取值类别 | 落点 | 说明 |
|---|---|---|
| 插件的私有配置 | 统一配置文件的 `config.<命名空间>` | 员工包的插件行不带取值；已投放的旧包里写进插件补丁行 `config:` 的取值仍按原样加载 |
| 密钥 | 员工包根 `secrets/` 下的密钥清单 `secrets-delivery.json`，以及每个密钥一个 `0600` 的加密文件 | 都列入 `SHA256SUMS`。清单只有名称、摘要与绑定信息，权限与其余包内文件相同 |
| 统一配置文件 | 员工包根的 `enterprise-config.json`，列入 `SHA256SUMS`，权限与其余包内文件相同 | 没有取值的段不写；密钥取值不进这个文件 |
| 桌面壳读取的配置 | 统一配置文件的 `config.desktop`，分 `update`、`presentation`、`iam` 三段 | 文件缺失或不成形时按未配置处理 |
| 安装器读取的配置 | 统一配置文件的 `install.networkZones` 与 `install.packageSources` | 文件不可信时以 `ENTERPRISE_CONFIG_INVALID` 停止安装 |
| 哪些扩展随包 | 员工包清单 `employee-manifest.json` 的 `packages`：除企业底座外一行一个扩展，带 `role` 与可选的 `networkZones`；插件在 `<role>-plugin/` | 角色与包取自登记表。列表或区域不合规时构建在第一次构建之前以 `CONFIG_INVALID` 停止。桌面作业不判断，照包原样暂存 |
| 插件读取的配置 | 统一配置文件的 `config.<命名空间>`；运行期读底座对象上的 `forgeEnterpriseBase.<命名空间>` | 员工包的 IAM 行只写 `configFrom: "unified-file"`，不带取值 |
| profile 里的配置 | profile 根的 `.heluo-enterprise-config.json`，权限 `0600` | 安装器在安装的成功路径上原样复制 |
| 构建记录 | `heluo-private-release.json`、`employee-manifest.json` | 只记键名与密钥标志，不含取值。`employee-manifest.json` 的 `secretEmbedded` 与 `deliveredSecrets` 说出包里带了哪些密钥，只有名称 |

密钥交付清单的字段：

| 字段 | 含义 |
|---|---|
| `schema` | 固定为 `heluo-secrets-delivery/1` |
| `secrets[].plugin` | 声明该密钥的扩展包名 |
| `secrets[].namespace` | 密钥所属的命名空间 |
| `secrets[].cipher` | 加密方式，目前只有 `aes-256-gcm` |
| `secrets[].ref` | 凭据引用名 |
| `secrets[].file` | 员工包内的文件名，须为简单文件名 |
| `secrets[].sha256` 与 `secrets[].bytes` | 文件摘要与长度 |
| `secrets[].binding` | 由所属插件解释的绑定信息，只有 IAM 客户端密钥那一条带：issuer 或 Discovery 地址、client ID、认证方法与引用名 |

IAM 客户端密钥的现有流程并入同一清单，绑定信息保留；旧包里 tarball 旁的两个文件仍按原流程处理。小原的两个令牌各占清单里的一条，引用名 `xiaoyuan_dev_pulsar_token` 与 `xiaoyuan_office_pulsar_token`：扩展列表列出小原时两个键都必须给出，缺一个构建即停止。

### 5.6 平台差异

| 平台 | 密钥交付方式 |
|---|---|
| Windows、macOS | 随员工包交付；首次运行时由安装器写入系统凭据库并删除文件 |
| Linux 的 deb 包 | 保留加密的密钥文件（[#833](https://github.com/hrygo/heluo-forge/issues/833)）：首启时写入系统凭据库，原文件由系统包管理，不删除 |
| 下载站点 | 含内嵌密钥的包只随受限草稿交付，不上无认证站点 |

## 6. 消费

### 6.1 配置

宿主对插件行配置的处理（在锁定的 DSH `0.2.2-rc.5` 上核对）：

- 宿主先用插件导出的 `Config` 校验这一行。补丁行没写 `config:` 时传入的是 `undefined`，校验器必须把它当作空配置，否则整条插件不激活。
- 交给 `apply(ctx, config)` 的是校验后的归一化对象，默认值已经填好；补丁层写下的原始行配置在 `ctx.fiber.rawConfig`。
- 后一层补丁给已有的行写 `config` 时整段替换，不深合并。设置页的修改写在终端 profile 级的 `cordis.patch.yml`，覆盖一个字段时须重述该行其余要保留的字段。

企业非密钥配置在运行期只有一个读取入口：

- 安装器把统一配置文件复制到 profile 根，企业底座读它，把 `config` 段的每个命名空间公布为 `forgeEnterpriseBase.<命名空间>`。
- 扩展以自己那一段为底，以原始行配置为覆盖层，合并后交给自己的校验器。不用 `apply` 的入参当覆盖层：它带着默认值，会把文件里的取值换成默认值。
- IAM 直接读文件，运行期只有它一个读取方。它的行用 `configFrom: "unified-file"` 指明以文件为载体；文件因此成为必需，缺失或没有 `iam` 段即拒绝加载。
- 默认值只在校验器里补，全插件一处。
- 私有配置不给代码默认值；底座对象上没有自己那一段即显式的未配置状态，相关功能拒绝或停用，不猜测也不回落。
- 插件不区分一个取值来自制包还是设置页。

### 6.2 密钥

| 场景 | 入口 |
|---|---|
| 插件自己的服务令牌 | `ctx.credentials.set`、`resolve`、`unset`，以凭据引用为键；配置里只有引用名 |
| 第三方命令行需要的令牌 | 凭据描述符（`extensionId`、`storageRef`、`envKey`、`allowlistedEnvNames`），由代理在执行边界注入 |
| 当前登录人与 IAM 访问令牌 | `ctx.iam.getSession()` 与 `ctx.iam.getAccessToken()` |
| 随员工包交付的密钥 | 安装器按密钥清单逐条写入，经已安装插件 CLI 的内部入口 `--deliver-secret`。密钥只随员工包交付，没有供管理员手工预置的命令 |

规则：

- 引用未配置时功能拒绝，并给出固定的原因码。
- 每次使用前读取，不在磁盘、配置文件或进程全局变量中长期缓存。
- 读取与写入方法见 [IAM 凭据接入指南](../../packages/forge-core-iam/docs/credential-access.md)。

## 7. 守卫

| 编号 | 规则 | 判据 |
|---|---|---|
| R1 | 配置只有一个入口 | `check:repo`：工作流不读取任何 Variable；除 runner 令牌外只映射 `HELUO_RELEASE_CONFIG` 这一个 Secret，映射行与 Secret 同名，经 `env:` 块给出，全工作流恰好一次；注释行不计 |
| R2 | 取值只经暂存文件进入构建，暂存文件读完即删 | `check:repo`：映射该 Secret 的步骤必须运行 `scripts/env-contract.mjs stage`，不得运行构建，也不得携带已退役的 `--build-config`，且须位于同一作业的构建步骤之前；整个构建步骤须带与 `stage --output` 相同路径的 `--config-json` 与 `--remove-config-json`，不得携带已退役的 `--config`、`--config-from-env`、`--build-config`、`--license` 或 `--companions-npm-registry`；同一作业在构建之后必须有一步 `if: always()` 删除该暂存文件。统一构建、`validate` 与 `stage` 只认 `--config-json` 这一个配置选项，已退役的 `--config`、`--config-from-env` 与 `--build-config` 在内，别的都以 `BAD_ARGUMENT` 拒绝。用例：带标志的构建读完暂存文件后文件不在了，文档被拒时同样如此；工作流读的不是暂存写出的那份文件或混入退役选项时报出文件与行；三个命令对退役的选项各报 `BAD_ARGUMENT` |
| R3 | 清单报告、文档骨架与 JSON Schema 同声明一致 | 用例：`report` 按部分与段列出每个键的路径与它的 `description`，不列声明之外的键，不含取值；`template` 是分两部分的骨架，键集合等于文档可携带的键集合，必填的七个有标记，每个分组的 `secrets` 排在最后；入库的 `docs/contracts/release-config.schema.json` 与 `schema` 的输出逐字一致，每个可携带的键在它的路径上并带它的 `description`，必填的键带 `minLength: 1` 与 `pattern: "\\S"` 且 `required` 沿对象树向上汇总，每个对象封闭；按生成器用到的关键字核对，骨架通过，写错的键、多出来的键、不是字符串的取值、空文档、缺必填段与空白必填键被标出 |
| R4 | 声明的每个键都有读取点 | 声明加载时自检；用例证明每个键到达它的字段 |
| R5 | 密钥不出现在补丁与插件包 | 用例证明密钥不进补丁与回执。统一构建在打包前自检：每个密钥取值的字节不在 `secrets/` 之外的包内文件与任何 tarball 里，出现即以 `SECRET_EXPOSED` 停止 |
| R6 | 公版制品配置中性 | `assertNeutralPatch` |
| R7 | 运行时代码不读取发布配置文档 | `check:repo` 扫描 `packages/*/src` 与 `services/*/src` 的全部层级，不含其下的 `node_modules`、`lib` 与 `pulsar-sdk` 目录，报出从进程环境读取 `HELUO_RELEASE_CONFIG` 的源码；契约用例另核对没有运行时源码导入出包工具链的模块。各插件自己的运行时变量不在其列 |
| R8 | 拒绝不回显取值 | 用例：文档不是合法 JSON 时只报行列位置；未知的段或路径、不能携带的键、类型不对与校验不过，都只点名路径，文档来源的构建报错也是。暂存步骤的输出与步骤摘要只有路径与键的数量 |

R4 与 R7 是静态检查，运行时动态拼接的名字检不出。R1 与 R2 检查的是工作流文件本身：多一行映射、换一个命令，都会被报出文件与行。

## 8. 实现者清单

新增一个发布配置键时：

1. 在插件的 `Config` 中增加字段与校验。私有配置不给代码默认值，并确定缺失时的行为。
2. 在 `services/forge-desktop/enterprise-config.mjs` 的所属命名空间下增加一个键，属性名是它在文档的段里的路径，写明 `description`。取值落在它路径所指的配置字段上；只有落在别处时才写 `field`。密钥的路径含一层 `secrets`，放在所属分组的 `secrets` 之下，属于某个网络的写 `<网络>.secrets.<名字>`，属于插件整体的写 `secrets.<名字>`，并给出 `validate`；不写 `field`，也不写引用名，引用名由路径推出，为 `<命名空间>_<名字>`。只有插件自己的配置用一个字段给出引用名时，用 `refField` 指出那个字段。不进发布配置文档的键写 `ci: false` 与 `reason`。新命名空间写 `under`，指明它的段在 `common` 还是 `plugin`；段名要与命名空间不同时，在命名空间上写 `section`。取值按网络分组时，字段写成 `dev.<字段>`、`office.<字段>`，与插件配置里的分组同名；出包脚本里用 `releaseSectionOf` 取这一段交给插件的校验器，不按键拼装。
3. 运行 `node scripts/env-contract.mjs report` 核对路径与说明，再运行 `node scripts/env-contract.mjs schema > docs/contracts/release-config.schema.json` 重新生成 JSON Schema。工作流不需要改动：新增一个键不改它的映射行。
4. 运行时从 `forgeEnterpriseBase.<命名空间>` 读取该字段，以原始行配置为覆盖层；不读环境变量，不读统一配置文件。密钥经 `ctx.credentials` 读取，配置里只放引用名。
5. 在包的 README 中写明字段用途，示例使用占位取值。
6. 运行 `pnpm check`。

新增一个随员工包交付的扩展时：先完成模块设计并经设计索引登记，再在登记表里加一项，写角色、实现它的包与能否限定网络；可以限定网络的在 `build` 的键里加上它的区域键（§4.1）。扩展由员工包作业构建，进员工包的 `<role>-plugin/`，不单独发布。是否随包由仓库的构建配置文件决定：在 `deploy/build.json` 的 `build.desktopExtensions` 里列出它的插件目录名，随代码评审、对打 tag 的那个提交生效，改它不动 Secret；需要随包但不启用时写进同一文件的 `build.disabledExtensions`。插件自己的键写在文档里以它命名的段里（§4.4）。

需要管理员录入时，把 `report` 里对应的行、`template` 的骨架与重新生成的 JSON Schema 交给管理员：路径、类别、是否必填与说明。管理员在自己的文档副本里所属部分之下、它的段里加上这个键，`validate` 核对后重新保存 Secret。保存后读不回，录入前先确认文档副本还在。

## 9. 验收

每条对应一个可判定的断言，由离线用例覆盖，两条例外：「全新终端安装完成后」一条待目标机验证，系统包的 deb 除外，它留在原处的是密文；「IAM 的行指明以统一配置文件为载体」一条另由锁定宿主上的宿主装配用例覆盖。

- 工作流多映射一个 Secret（不论是否声明）、读取一个 Variable、把 Secret 展开进脚本，或在映射它的步骤里运行构建，`check:repo` 失败并指出文件与行。
- 构建步骤不带 `--config-json` 或 `--remove-config-json`，读的不是暂存写出的那份文件，或作业里没有构建之后无论成败都删除暂存文件的一步，`check:repo` 失败并指出文件与行。
- 统一构建、`validate` 与 `stage` 遇到 `--config`、`--config-from-env` 或 `--build-config` 时退出码为 1，报 `BAD_ARGUMENT` 并点名该选项；给构建同时传文档与 `--license` 或 `--companions-npm-registry` 时同样拒绝。
- 文档里出现未知的部分、段或路径、放错了部分的段、文档不能携带的键、非字符串取值或带换行的取值，暂存与构建都停止并点名路径；文档不是合法 JSON 时只报行列位置。平铺的旧文档，即顶层是 `HELUO_` 键名的那种，与顶层直接是各段的写法，都作为未知整体拒绝，后一种的报错指出该段所在的部分。
- 报错与步骤摘要只有路径，没有 `HELUO_` 键名。
- 暂存步骤的输出与步骤摘要不含任何取值；它写出的文件权限是 `0600`，已有的文件不被覆盖。带 `--remove-config-json` 的构建读完它即删，文档被拒时同样已删；不带时打包者自己的文件原样保留。
- 文档顶层带 `$schema` 时照常解析，键记录与暂存文件都不带它；`$schema` 不是字符串时拒绝。
- 声明里出现不是路径的键（环境变量的写法在内）、没有说明的键或所属插件不接受的字段，密钥不在所属分组的 `secrets` 之下、占着字段或写着引用名，两个密钥去掉 `secrets` 后路径相同，或不是密钥的键写在 `secrets` 之下时，声明加载失败并点名；一个路径同时是取值和分组、两个命名空间共用一个段名、命名空间没有写明部分或写了别的部分时，声明同样加载失败。
- 小原的两个网络在文档里各写一套，按网络名 `dev` 与 `office` 写在 `plugin.xiaoyuan` 段里，插件配置里的键同名；照它以前的叫法写 `plugin.xiaoyuan.oa.*`，或在配置里写 `oa`，都作为不认识的字段拒绝。文档的段去掉各分组里的 `secrets` 后原样是统一配置文件里的 `config.xiaoyuan`；令牌写在 `plugin.xiaoyuan.office.secrets.pulsarToken`，密钥清单里的名字是 `xiaoyuan.office.pulsarToken`，凭据引用是 `xiaoyuan_office_pulsar_token`，两者由路径推出。
- 密钥写在 `secrets` 之外，如 `plugin.xiaoyuan.dev.pulsarToken` 或 `plugin.iam.clientSecret`，以及 `secrets` 之下没有声明的名字，都作为未知的路径拒绝。
- 入库的 JSON Schema 与 `schema` 的输出逐字一致；每个可携带的键在它的路径上，带它的 `description`，必填的七个键在 `required` 里，每个对象封闭；骨架通过核对，写错的键、多出来的键、不是字符串的取值与缺失的必填键被标出。
- 在文档里放入未知的部分、段或路径，构建报 `CONFIG_UNKNOWN_KEY` 并点名；写成环境变量样子的键，以及已退役的 `plugin.iam.secrets.clientSecretFile` 与 `plugin.gitee.*`，同样作为未知的键拒绝。
- 文档的 `plugin.iam.authMode`、`plugin.iam.clientId`、`common.build.publicLicense` 或 `common.packageSources` 的任一键缺失时构建失败并点名路径。
- IAM 显式端点模式的必填键可以只靠发布配置文档出包。
- 列表列出的每个扩展由员工包作业构建一次，写进员工包清单的行；四个桌面目标照包原样暂存，不构建，也不做自己的判断。
- 列表列出小原而它的键不全（不写区域键要九个，限了网络只要那些网络的五个），构建在第一次构建之前停止，点名文件与缺的键。没列的扩展在文档里有键、或小原被限了网络而文档里另有别的网络的键时，构建照常通过，包里没有这些键与令牌，步骤摘要按路径列出它们。
- 文档里写扩展列表、禁用列表或区域键即被拒绝：报 `CONFIG_INVALID`，并指向 `deploy/build.json`。
- `deploy/build.json` 不是合法 JSON、不是只有 `build` 一段的对象、含别的键、名字不是登记表里的插件目录名、禁用列表写了未随包或走专属装配通道的插件、给不能限定网络的插件写了区域键，或区域键的取值不是 `dev`、`office` 的组合时，暂存与构建停止，点名文件与能定位到的键在 `build` 段里的位置；被构建的源码里没有这个文件时员工包只带企业底座。
- 草稿上出现扩展的 tarball 时导出与核对都拒绝；导出只发布企业底座。
- `heluo-forge credential set` 被拒绝，退出码是用法的 64，凭据库不被创建；安装器写入交付密钥的命令行由真实的 CLI 接受，密钥落在安装器指定的凭据库。
- 任一密钥的取值，其字节不出现在同一次构建的任何补丁与 tarball 中。
- 全新终端安装完成后，已安装目录中没有含密钥的文件（系统包的 deb 除外），密钥可由 `ctx.credentials.resolve` 读出。
- IAM 的行指明以统一配置文件为载体时，文件缺失则拒绝加载；文件在则生效的取值取自文件，不被校验器的默认值盖掉。
