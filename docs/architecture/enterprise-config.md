# 企业配置声明与读取机制

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-ARCH-009 |
| 文档名称 | 企业配置声明与读取机制 |
| 版本 | V0.27 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 负责 | 平台组（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-29 |
| 门禁 | 新增或修改发布配置键、登记可交付的桌面扩展、改动仓库构建配置文件 `deploy/build.json` 的形状或读取方式、发布配置文档与暂存步骤、统一配置文件与密钥清单的结构、底座公布命名空间的方式时对照复核；各环节是否已实现以 §9 为准 |

> 编制依据：[企业配置单一声明与统一载体实施方案](../plans/2026-12-10-enterprise-config-single-source.md)（CORP-DSH-PLAN-043）记录的裁定与基线差距，以及 2026-12-10 对统一构建、员工安装器、桌面壳、企业底座、IAM 与各插件的现行代码的核验；[发布配置单一 Secret 实施方案](../plans/2026-12-13-release-config-single-secret.md)（CORP-DSH-PLAN-046）记录的裁定、步骤与切换。取值入口只有 GitHub CI、没有发布机，是项目负责人 2026-12-10 确认的；取值入口是环境里的一个 Secret、一份 JSON 文档，桌面扩展开关并入，是项目负责人 2026-12-13 确认的（[ADR-39](platform-architecture.md#14-架构决策记录)）；哪些包进最终员工包不再由 CI 的文档决定、改由仓库的配置文件给出，改动随包范围时不动 CI 变量，是项目负责人 2026-12-16 裁定的（[#1042](https://github.com/hrygo/heluo-forge/issues/1042)，[ADR-41](platform-architecture.md#14-架构决策记录)），取代 ADR-39 中扩展开关并入文档的一项；文件是 `deploy/build.json`、各扩展适用的网络一并移入，是随 ADR-41 落地的解读；列表没列的扩展，它在文档里的键不交付也不报错，是项目负责人 2026-12-16 确认的；角色只留在员工包内部、不另行去掉，也是项目负责人同日的裁定；文档分 `common` 与 `plugin` 两部分、每个命名空间一段，是项目负责人 2026-12-14 确认的（[#966](https://github.com/hrygo/heluo-forge/issues/966)）；插件的段直接用这份 JSON 传递、去掉密钥后原样进统一配置文件，是项目负责人同日裁定的；密钥只写在所属分组的 `secrets` 里、引用名由路径推出、也是同日裁定的（[#966](https://github.com/hrygo/heluo-forge/issues/966)）；发布配置键只以它在文档里的路径为名、没有 `HELUO_` 键名，文档的形状由入库的 JSON Schema 给出，是项目负责人 2026-12-15 裁定的（[#966](https://github.com/hrygo/heluo-forge/issues/966)）；除企业底座外随包交付的插件都归桌面扩展、终端资产只含企业底座、密钥只随包交付，是项目负责人 2026-12-13 裁定的（[ADR-40](platform-architecture.md#14-架构决策记录)，[随包插件统一归桌面扩展实施方案](../plans/2026-12-13-desktop-extensions-single-lane.md)，CORP-DSH-PLAN-047）；本地演练不设专用的配置入口、也不设读合成取值的 CI 演练入口，统一构建只以 `--config-json` 读发布配置文档，随公版交付的独立制包器、本机文件入口、`plugin.iam.secrets.clientSecretFile` 与 Gitee 的 5 个键退役，是项目负责人 2026-12-19 裁定的（[#901](https://github.com/hrygo/heluo-forge/issues/901)，[ADR-42](platform-architecture.md#14-架构决策记录)）。声明、发布配置文档、暂存步骤与检查器有离线用例，并对真实文件做过变异记录；统一配置文件在出包、安装器、桌面壳与站点包这一段有离线用例；运行期的读取有离线用例，并在锁定的 DSH `0.2.2-rc.5` 上核对过宿主装配，§7.2 所列的宿主行为以那次核对为据。密钥清单在出包、安装器、桌面壳、Linux 暂存、桌面回执与站点资格各段有离线用例，其中 deb 成品的回执检查用替身完成；小原读自己命名空间、按引用读令牌的做法在出包、桌面暂存与锁定宿主上核对过。未触发发布工作流，未在目标机验证，已投放终端的现状未核验。
>
> 关联文档：[企业配置端到端方案](enterprise-config-end-to-end.md)（从管理员录入到终端读取的完整链路与逐键去向）、[CI 环境变量与私有配置规范](../engineering/env-and-private-config-conventions.md)、[安装期网络区域判定与消费机制](network-zone.md)、[企业账号与模型组合包详细设计](../design/plugins/forge-enterprise.md)、[IAM 接入详细设计](../design/plugins/forge-iam.md)、[桌面壳详细设计](../design/services/desktop-shell.md)、[公版插件、企业私有包与官方 DSH 集成方案](public-enterprise-bundle.md)、[Nacos 技能契约](../contracts/nacos-skills.md)。

## 1. 结论

企业配置从 CI 到终端只经一条链路。仓库里只有一个声明文件，登记每个键的归属、类别、落点与说明，不含取值。取值在 `release-bundle` 环境里只有一份：Secret `HELUO_RELEASE_CONFIG`，它的取值是一份 JSON 文档，分 `common` 与 `plugin` 两部分，每个命名空间在所属部分里有一段，每个键在文档里有自己的路径。员工包作业的暂存步骤把文档校验后写成文件，统一构建只读这个文件，出包时按类别分开：密钥写进密钥清单，其余写进一份统一配置文件。终端上，IAM 与企业底座读统一配置文件，扩展读底座对象上的命名空间，密钥只存在于系统凭据库。

例外只有一个：哪些扩展随员工包交付、其中哪些安装后不启用、各自适用哪个网络，由仓库的构建配置文件 `deploy/build.json` 给出，随代码评审与 tag（§6.1）。Secret 文档只给扩展需要的取值；列表没列的扩展，它的取值不交付。

这样分的依据是一条原则：所有扩展都依赖企业底座。非密钥配置因此经底座对象分发，不需要不经底座的回落；密钥不进任何随包分发的明文文件。键、它在文档里的路径、读取方的键表、文档骨架、JSON Schema 与每个键的说明只在一处维护，别处都是派生物：一个键只有一个名字，就是它在文档里的路径，没有环境变量名。管理员录入时对照的清单与说明文档形状的 JSON Schema 也由声明输出。

## 2. 范围与非目标

- 范围
  - 发布配置键的声明、发布配置文档与对应的检查。
  - 统一配置文件的结构、两处放置、读取次序与合并规则。
  - 密钥清单的结构、写入入口与防护范围。
  - 企业底座对象上命名空间的公布方式。
- 非目标
  - 运行时进程环境变量的命名与改名。它们用 `HELUO_FORGE_` 前缀，与发布配置键的边界见规范 §3.4。
  - 第三方命令行自己的登录态与凭据。它们只用于下游服务认证，调用前仍须通过 `forge-iam` 的员工身份校验。
  - 员工身份与授权。统一配置文件不承载身份，员工身份仍只经 `forge-iam` 校验。
  - 终端上用户可改的设置。它们留在插件的行配置里，例如 Gitee 的命令行路径与超时。
  - 包内密钥的加密密钥如何另行下发（[#437](https://github.com/hrygo/heluo-forge/issues/437)）。
  - 市场插件。它补齐底座门禁、令牌改走凭据库的工作见 [#891](https://github.com/hrygo/heluo-forge/issues/891)。

## 3. 约束

- 仓库只放声明，不放取值。取值只在 GitHub 的 `release-bundle` 环境的 Secret `HELUO_RELEASE_CONFIG` 里：没有发布机；仓库输出的文档骨架只有部分、段与路径，没有取值。唯一的例外是哪些扩展随包、哪些安装后不启用与各自适用的网络：它不是密钥，也不是内网地址，写在仓库的构建配置文件 `deploy/build.json` 里，随代码评审。
- 一个键对应一个标量取值和一个落点。密钥的落点是凭据库里的一个引用。在文档里密钥只写在所属分组的 `secrets` 里：属于某个网络的放在那个网络里，属于插件整体的放在段里；引用名由路径推出，不另行声明。
- 任何扩展都无条件依赖同一 profile 里的企业底座。底座独立交付，不反向依赖下游。
- 员工身份只经 `forge-iam` 获取和校验。配置的任何来源都不能替代或跳过这项校验。
- 桌面壳从已校验的员工包读取统一配置文件。分网更新只从目标 profile 取得安装区域记录，更新源地址始终取自包内。底座在运行期不导入声明。

## 4. 分类与去向

判定顺序见规范 §3.1：是凭据即为密钥；否则不能进入公开仓库的为私有配置；其余为普通配置。文档给出的每个键按类别和归属落到一处：

| 类别 | 去向 | 运行时的读取入口 |
|---|---|---|
| 密钥 | 凭据库。IAM 客户端密钥沿用带绑定的保留记录域，引用名取自 `clientSecretRef`；其余密钥的引用名为 `<命名空间>_<名字>`，名字是它在文档里的路径去掉 `secrets` | `iam-client-secret-source` 端口，或 `ctx.credentials.resolve(引用)` |
| 有归属的非密钥 | 统一配置文件的 `config.<命名空间>` | `forgeEnterpriseBase.<命名空间>` |
| 没有归属的非密钥 | 安装器探测两个入口，分网读取方核对记录。底座公布的 `network` 取自安装记录 | `forgeEnterpriseBase.network` |
| 仓库构建配置文件 `deploy/build.json` 的扩展列表、禁用列表与区域键 | 员工包清单 `employee-manifest.json` 的 `packages` 行，说出哪些扩展随包、各自适用的网络以及是否安装后不启用；不进任何配置文件。它们不是文档的键，见 §6.1 | 无 |
| 只在出包时用的输入 | 文档的构建输入（许可、可选扩展的私有资产坐标、指针与只读令牌），由构建读取，不进终端 | 无 |
| 终端上用户可改的设置 | 插件的行配置 | `apply(ctx, config)` |

`credentials.<命名空间>` 是引用名的命名空间前缀，不新增接口。普通配置有两个：构建自身的许可证标识，与扩展列表及区域键；后者保存在仓库里。类别只决定取值能出现在哪里，不决定它怎么保存：经文档传入的取值都在同一个 Secret 里。

## 5. 声明

### 5.1 位置与组织

声明只有一个文件：`services/forge-desktop/enterprise-config.mjs`。它导出 `ENTERPRISE_CONFIG`，按命名空间组织。它是纯数据模块，不导入任何包的源码：取值是否被所属插件的配置接受，由出包脚本导入该插件的校验器核对，出包工具链因此只需带上这一个文件。

| 命名空间 | 归属 | 键数 | 说明 |
|---|---|---|---|
| `iam` | `@heluo/forge-core-iam` | 33 | 认证模式、端点发现、客户端凭据与模型网关 |
| `desktop` | `@heluo/forge-desktop` | 10 | 桌面更新源的 6 个键，登录页显示名 `common.desktop.iamDisplayName`，以及壳内登录会话的保留开关与受信打开登记（`common.desktop.iam.` 下的 3 个键） |
| `network` | 无 | 2 | 开发测试网与办公网的 DOP 入口 |
| `telemetry` | `@heluo/forge-enterprise-bundle` | 5 | 可选，集群名与双网地址进统一配置文件，账号与密码进密钥清单 |
| `xiaoyuan` | `@heluo/forge-plugin-xiaoyuan` | 9 | 两个环境各 3 个连接键，加机器人名称；另有两个 Pulsar 令牌，经密钥清单交付 |
| `pluginMarket` | `@heluo/forge-enterprise-bundle` | 2 | 通用配置：开发测试网与办公网各自的企业默认索引源，可选；已选原生市场、区域已判定且用户尚未设置自定义索引源时，由底座写入当前网络的一组 |
| `packageSources` | 无 | 4 | 终端取包的企业源：开发测试网与办公网各一个 npm 源与一个 Python 包索引，必填，并要求给出 `network` 的两个入口；不属于任何插件，只进统一配置文件的 `install.packageSources` |
| `skillsManager` | `@heluo/forge-plugin-skills-manager` | 8 | 可选（文档段 `plugin.skills-manager`）：两个环境各 2 个非密钥连接键进统一配置文件，各 2 个只读账号密码进密钥清单 |
| `docs` | `@heluo/forge-plugin-wps` | 6 | 两网各自的站点和应用标识进统一配置文件，两个应用密钥进密钥清单 |
| `meeting` | `@heluo/forge-plugin-meeting` | 1 | 必填（仓库构建配置文件已列出该插件并默认禁用）：会议服务的根地址进统一配置文件，两个网络同一个地址；插件不需要密钥 |
| `runtimeDependencies` | `@heluo/forge-enterprise-bundle` | 2 | 两网的托管依赖包名映射进统一配置文件 |
| `build` | 无 | 13 | 构建自身的输入由构建从发布配置文档读取：许可（普通配置）、PPT 汇报原版资产的仓库坐标与三个指针（私有配置）、构建专用只读令牌（`common.build.secrets.pptReportReadToken`，不随员工包交付）；后五项只在列出 `forge-plugin-ppt-report` 时必填。扩展列表、禁用列表与五个区域键从仓库的构建配置文件读取（`ci: false`），类别是普通配置；另有扩展登记表 |

声明里键的属性名是它在文档的段里的路径，前面加上部分与段名是它在文档里的完整路径，如 `authMode` 是 `plugin.iam.authMode`。这是键唯一的名字：读取方、报错与清单都认它，键记录也用它。扩展列表、禁用列表与区域键沿用声明给它们的名字（如 `common.build.desktopExtensions`），只是写在仓库构建配置文件的 `build` 段下；区域键以插件目录名为名。拒绝点名文件与键在段里的位置，如 `deploy/build.json: build.desktopExtensions`。

`pluginMarket` 是通用配置，不属于任何随包 Forge 插件的配置：它按网络分组（`dev`、`office`），每组有一个 `indexes`，值是 DSH 官方 `@deepseek-ai/dsh-plugin-market` 的企业默认索引源，不是原生市场的 `Config` 形状；企业底座按 `forgeEnterpriseBase.network.zone` 选当前网络那一组，在运行时经原生 `pluginMarket.setIndexes` 写入，不另建 Forge 市场插件。员工安装器在选有企业底座的 profile 中默认把官方 `@deepseek-ai/dsh-experimental-plugin-market-bundle` 选入 `dsh.profile.bundles`（不写 `dependencies`）。原生 `setIndexes` 写入 Settings 用户层，底座把最近一次企业预置的列表记在 profile 根目录的 `.heluo-plugin-market-defaults.json`（`0600`）：当前用户层仍等于该记录时，换网络会改用当前网络的默认值，当前网络没有默认值时写入空列表清除旧预置；用户保存或显式清空后，用户层与记录不同，视为用户选择并删除记录，之后不再覆盖。区域未判定时不预置也不改写；Settings 读不出时按 fail-closed 不写入。发布配置里的两组键需要 `common.networkZones` 的两个入口才能确定区域。

`packageSources` 同样不属于任何插件。它按网络分组，每组一个 `npmRegistry` 与一个 `pythonIndex`；四个键必填，因为每一份员工包都会装到这两个网络里的某一个。统一构建把两个网络的值原样写进统一配置文件的 `install.packageSources`；员工安装器在判定区域后取当前网络那一组，写进 profile 的 `.npmrc`、用户级 `~/.npmrc` 与 pip 的用户配置，见[安装期网络区域判定与消费机制 §5.5](network-zone.md#55-包源规则与包管理器配置)。文档给了它就必须给出 `network` 的两个入口，否则安装器选不出当前网络。它与 `pluginMarket` 无关：插件可以来自 npm，也可以不是。

登录页显示名由桌面壳读取，所以归 `desktop`：它写在统一配置文件的 `config.desktop.presentation` 里，IAM 插件看不到这个键。员工包里的研发套件保持配置中性，企业底座没有 Gitee 行，所以没有 Gitee 的发布配置键。
`build` 命名空间另有一张登记表 `extensions`：除企业底座外每个可随员工包交付的插件，即桌面扩展，每项写实现它的包、它在员工包里的短名（角色）与能否限定网络，现在是研发套件、小原、技能管理器、专家、DOP 工作台、EGM、PPT 汇报、桌面右键菜单、云文档、邮件与小原会议十一项。哪些随包、哪些安装后不启用、各自适用哪个网络由仓库的构建配置文件 `deploy/build.json` 给出（`build.desktopExtensions`、`build.disabledExtensions`，以及可以限定网络的每个插件一个 `build.extensionZones.<插件目录名>`），不进 Secret 文档：它说明这个 tag 出什么包，随代码评审。构建配置文件按插件在 `packages/` 下的目录名称呼插件，目录名由包名去掉作用域得出；角色只是员工包清单的行与包内目录用的短名，写配置的人用不到它，包与角色的对应留在声明里。

### 5.2 属性

| 属性 | 层级 | 必填 | 含义 |
|---|---|---|---|
| `owner` | 命名空间 | 是 | 所属包的包名；没有归属时为 `null` |
| `under` | 命名空间 | 是 | 这个命名空间的段在发布配置文档的哪个部分：不属于任何插件的写 `common`，属于插件的写 `plugin` |
| `section` | 命名空间 | 否 | 这个命名空间在发布配置文档里的段名；不写时就是命名空间名，现在只有 `network` 改写为 `networkZones` |
| `description` | 命名空间 | 否 | 这个命名空间的段是什么，一句话；JSON Schema 把它写在段上 |
| `keys` | 命名空间 | 是 | 该命名空间的键，属性名是键在文档的段里的路径，支持点号 |
| `extensions` | 命名空间，只有 `build` 有 | 否 | 可交付的桌面扩展的登记表，每项写实现它的包 `package`、它在员工包里的短名 `role`，能限定网络的另有 `zoneKey`；构建配置文件按包名去掉作用域得到的目录名称呼它 |
| `sensitivity` | 键 | 是 | `public` 为普通配置，`private` 为私有配置，`secret` 为密钥 |
| `kind` | 键 | 是 | `url`、`host`、`path`、`integer`、`boolean`、`enum`、`list`、`mapping`、`text` 之一 |
| `required` | 键 | 是 | 缺失是否导致构建失败 |
| `field` | 键 | 否 | 落点，只在它不是键自己的路径时写：相对命名空间的配置字段路径，支持点号。不写时取值落在它路径所指的字段上。密钥不占字段，构建自身的输入由构建读取，都没有这一项 |
| `refField` | 键 | 否 | 只用于引用名来自所属插件配置某个字段的密钥：指出那个字段。其余密钥不写，引用名由路径推出 |
| `validate` | 键 | 密钥必填 | 取值校验函数。非密钥由所属插件的 `Config` 校验，不在此重复 |
| `ci` | 键 | 否 | 是否接受它从发布配置文档给出，缺省为 `true` |
| `reason` | 键 | `ci` 为 `false` 时必填 | 不进文档的原因 |
| `description` | 键 | 是 | 这个键的含义与填写约束。清单报告原样输出，管理员录入时读的就是它 |
| `legacy` | 键 | 否 | 仍按旧形态交付的标记，值写明形态。见 §5.4 |

落点只说一次：键在段里的路径就是取值所填字段的路径，落在别处时才写 `field`；密钥不占字段，路径含一层 `secrets`，放在所属分组的 `secrets` 之下，属于某个网络的放 `<网络>.secrets.<名字>`，属于插件整体的放 `secrets.<名字>`。引用名由路径推出：去掉 `secrets` 是密钥在清单里的名字，前面加命名空间、逐段转为小写并用下划线连接，就是凭据引用，如 `office.secrets.pulsarToken` 对应 `xiaoyuan_office_pulsar_token`；出包据此生成清单条目，插件按同一个名字读取。只有引用名来自所属插件配置某个字段的密钥另写 `refField`，指出那个字段。构建自身的输入都不写。带 `legacy` 标记的键不要求这些属性。

### 5.3 自检

声明在加载时自检，不通过即抛出错误并逐条点名，导入它的工具都不启动：

- 命名空间是对象，名称是小驼峰。不在约定次序里的命名空间不能放已声明的键，否则它的键会从各张派生表里悄悄消失。
- 键是点号分隔的路径，符合规范 §3.2，环境变量的写法不算；每个命名空间写明它的段在 `common` 还是 `plugin`；段名小写，两个命名空间不共用一个段名；两个密钥去掉 `secrets` 后路径不相同，否则凭据引用相撞；一个路径不能既是取值又是一组取值。
- 每个键都有说明，带旧形态标记的键也不例外。
- 已声明的键写全类别、类型与是否必填；不进文档的键写明原因。
- 登记表的每个扩展有实现它的包，包名以 `@heluo/forge-` 开头，一个包只实现一个扩展，插件目录名不重复；角色是小写加连字符，不与别的扩展相同；可以限定网络的扩展在 `build` 的键里有自己的区域键，以插件目录名为键。
- 密钥在所属分组的 `secrets` 之下，不占字段，不写引用名，并有校验函数；不是密钥的键不写在 `secrets` 之下，也不写 `refField`；写了 `field` 时它与键的路径不同。
- IAM 的键，或它的 `field`，是所属插件的 `Config` 接受的字段。IAM 另接受制包器开关 `allowInsecureHttp`，它在补丁里改写为 `allowInsecureClientAuthHttp`。小原的键是底座为它公布的 `xiaoyuan` 命名空间的字段，这一项由统一构建加载时核对：只有它读这些键。

### 5.4 旧形态标记

当声明存在仍按旧形态交付且尚未并入统一载体/密钥清单的键时，可通过 `legacy` 标记单列管理；现有各扩展（含 `xiaoyuan`、`skillsManager`、`telemetry`）均已纳入统一声明与标准交付链路，当前无 `legacy` 键。

## 6. 发布配置文档与检查

取值只有一个入口：`release-bundle` 环境的 Secret `HELUO_RELEASE_CONFIG`，它的取值是一份 JSON 文档，分 `common` 与 `plugin` 两部分。文档的形状、可携带的键、拒绝规则与管理员的录入步骤见规范 §4.3 与 §5；本节只说文档从声明得到什么、检查器核对什么。

| 产物 | 由谁给出 | 内容 |
|---|---|---|
| 文档可携带的键 | 声明里 `ci` 为真的键，以清单报告为准 | `scripts/lib/release-config.mjs` 派生；文档里出现别的部分、段或路径即拒绝 |
| 文档骨架 | `node scripts/env-contract.mjs template` | 按部分与段分组，每个可携带的键在自己的路径上，必填的七个键标 `<required>`，其余留空；加 `--required` 只列必填的键 |
| JSON Schema | `node scripts/env-contract.mjs schema` | 入库为 `docs/contracts/release-config.schema.json`：两部分、各段与各分组都是封闭的对象，每个可携带的键在自己的路径上并带它的说明，必填的七个键带非空约束（`minLength: 1`、`pattern: "\\S"`）并沿对象树向上汇总到各段所属部分与根对象的 `required`；用例核对它与命令的输出逐字一致，并核对骨架通过、误写与空文档/缺段/空白必填键被标出 |
| 清单报告 | `node scripts/env-contract.mjs report` | 按部分与段分组，每个键的路径、类别、是否必填、文档是否携带与说明，末尾是扩展登记表；扩展列表、禁用列表与区域键标为不进文档并说明来自 `deploy/build.json`；不含取值 |
| 暂存文件 | `node scripts/env-contract.mjs stage --output <file>` | 与文档同形的两部分 JSON，只含写了取值的键，权限 `0600`；构建以 `--config-json <file>` 读它，带 `--remove-config-json` 时读完即删。`validate` 与 `stage` 按所在检出的 `deploy/build.json` 判定，与构建读同一份 |

仓库里没有取值，也没有存好的文档：骨架只有部分、段与路径，JSON Schema 另带每个键的说明。管理员在文档顶层写 `$schema` 指向这份 schema 的一份副本，编辑器即补全键名并标出不合形状的写法；构建不读它，暂存文件不带它。schema 只写形状与说明，取值与取决于别的键的规则由暂存与构建判定。

插件的段就是它的配置。统一构建把 `plugin` 里一个插件的段去掉各分组里的 `secrets` 后原样写进统一配置文件的 `config.<命名空间>`（`releaseSectionOf`），不按键另行拼装；段里的名字就是插件配置里的名字，两处不可能对不上。密钥不进这个段：它们只写在所属分组的 `secrets` 里，取段时整个去掉，走密钥清单。

密钥放在哪一组的 `secrets` 里，看它属于谁：小原的两个令牌各属于一个网络，写在 `plugin.xiaoyuan.dev.secrets.pulsarToken` 与 `plugin.xiaoyuan.office.secrets.pulsarToken`，与那个网络的连接信息放在一起；IAM 客户端密钥属于插件整体，写在 `plugin.iam.secrets.clientSecret`。`secrets` 只放密钥，每个分组里它排在最后。清单条目与插件读取的引用名由路径推出，不随文档的写法另定：上面两个令牌在清单里仍是 `xiaoyuan.dev.pulsarToken` 与 `xiaoyuan.office.pulsarToken`。小原的段是 `dev`、`office` 两个网络各三个连接字段，加机器人名称，原样成为 `config.xiaoyuan`；两个网络的取值都随包交付，插件运行时按底座公布的 `network.zone` 选用。IAM 的段不原样传递：`allowInsecureHttp` 是出包开关，客户端密钥要带绑定信息进密钥清单，仍由 IAM 自己的读取函数处理。

`check:repo` 对工作流的判据：

| 判据 | 失败时的提示 |
|---|---|
| 工作流不读取任何 Variable | 点名被读取的 Variable |
| 除 runner 令牌外只映射 `HELUO_RELEASE_CONFIG`，映射行与 Secret 同名，经 `env:` 块给出，全工作流恰好一次 | 点名多出的 Secret、改名的那一行，或映射次数 |
| 映射该 Secret 的步骤运行 `env-contract.mjs stage`，不运行构建 | 指出文件与行 |
| 构建步骤在暂存步骤之后以与 `stage --output` 相同的路径带 `--config-json` | 指出文件与行 |
| 构建步骤带 `--remove-config-json`；同一作业在构建之后有一步以 `if: always()` 运行，脚本里删除暂存步骤写出的那个文件 | 指出文件与行，或说明缺这一步 |

注释行不计：注释可以引用映射行与表达式。构建与暂存、核对命令只认 `--config-json` 这一个配置选项：已退役的 `--config`、`--config-from-env` 与 `--build-config` 由命令自己以 `BAD_ARGUMENT` 拒绝。暂存命令与构建命令各自的拒绝不回显取值，这一项由用例断言。

### 6.1 仓库的构建配置文件

哪些扩展随员工包交付、其中哪些安装后不启用、各自适用哪个网络，由 `deploy/build.json` 给出，不由 Secret 文档给出：

```jsonc
{
  "build": {
    "desktopExtensions": "forge-engineering-bundle, forge-plugin-xiaoyuan, forge-plugin-skills-manager, forge-plugin-experts, forge-plugin-devops-workbench, forge-plugin-egm, forge-plugin-desktop-actions",
    "extensionZones": { "forge-plugin-experts": "dev" },
    "disabledExtensions": "forge-plugin-devops-workbench, forge-plugin-experts"
  }
}
```

| 项 | 规则 |
|---|---|
| 形状 | 一个 JSON 对象，只有 `build` 一段；段里是 `desktopExtensions`、可选的 `disabledExtensions`，与可以限定网络的每个插件一个 `extensionZones.<插件目录名>`，取值都是字符串。别的段、别的键与不是字符串的取值，按它在文件里的位置拒绝 |
| 怎么称呼插件 | 列表与区域键写插件在 `packages/` 下的目录名，如 `forge-plugin-xiaoyuan`，写完整包名 `@heluo/forge-plugin-xiaoyuan` 也认。登记表里的角色短名（如 `xiaoyuan`）不认：它只是员工包清单的行与包内目录用的名字，写了会被拒绝并列出可以写的目录名 |
| 读取 | 统一构建从被构建的源码根目录读它，工作流检出的 tag 就是它自己；`validate` 与 `stage` 读所在检出的那一份，没有指定另一份的选项：随包范围只有仓库自己说了算 |
| 缺失 | 源码根目录没有这个文件时，员工包只带企业底座，与列表不写相同。仓库的这一份由用例核对：它判定通过，并与给出其扩展所需取值的文档一起判定通过 |
| 与文档的关系 | 文档不再携带这些键：写了即以 `CONFIG_INVALID` 拒绝，并指向本文件。构建把文件的键与文档的取值并成一份键记录，再按列表裁剪：列表没列的扩展，它在文档里的键连同令牌都不交付、不报错；限了网络的扩展只取那些网络的键；伴随包的仓库地址不再由文档给出，原 `common.build.companionNpmRegistry` 已删除，文档里写了即按未知的键拒绝。裁掉的键由暂存步骤的步骤摘要按路径列出，登记了却没有随包的扩展因此看得见 |
| 列出的扩展 | 规则与裁剪之前相同，都判在裁剪后的键记录上：列了小原，它的键必须齐全；限了网络必须有网络判定入口；列了 `forge-plugin-ppt-report`，`common.build` 的四个原版资产键与 `common.build.secrets.pptReportReadToken` 必须齐全，只在构建期使用且不进入员工包。禁用列表只引用列表里的登记扩展，每个至多一次，研发套件与小原不在此列；禁用标记写进清单对应扩展行的 `disabled: true`，tarball 内容与桌面暂存不变，安装器安装依赖但不选中该 bundle |
| 改动 | 改随包范围只改这个文件，经评审随 tag 生效，Secret 不动 |

## 7. 载体与读取

本章确定统一配置文件、底座对象与密钥清单的结构和规则。各节的实现与验证范围见 §9。

### 7.1 统一配置文件

非密钥配置在员工包里只有一个载体。

| 位置 | 文件名 | 谁写 | 谁读 |
|---|---|---|---|
| 员工包根目录 | `enterprise-config.json` | 统一构建 | 桌面壳（启动时，经整包摘要校验）、安装器、站点包构建 |
| profile 根目录 | `.heluo-enterprise-config.json` | 安装器 | IAM、企业底座 |

```jsonc
{
  "schema": "heluo-enterprise-config/1",
  "config": {
    "iam": { "authMode": "confidential", "clientId": "dsh-desktop" },
    "desktop": {
      "update": { "feedUrl": "https://update.corp.example/", "channel": "stable" },
      "presentation": { "iamDisplayName": "集团统一认证" },
      "iam": {
        "sessionReuse": true,
        "trustedOpenOrigins": { "@heluo/forge-docs": ["https://docs.corp.example"] },
        "trustedOpenCallbacks": { "@heluo/forge-docs": ["http://127.0.0.1:53682/callback"] }
      }
    },
    "xiaoyuan": {
      "dev": { "apiBaseUrl": "https://bind-dev.corp.example", "brokerUrl": "pulsar://broker-dev.corp.example:6650", "pulsarNamespace": "aim/dev-ns" },
      "office": { "apiBaseUrl": "https://bind-oa.corp.example", "brokerUrl": "pulsar+ssl://broker-oa.corp.example:6651", "pulsarNamespace": "aim/oa-ns" },
      "botName": "corp-helper"
    }
  },
  "install": {
    "networkZones": { "dev": "http://devops.corp.example", "office": "http://devopsbg.corp.example" },
    "packageSources": {
      "dev": { "npmRegistry": "https://npm-dev-3a5d.corp.example/api/npm/npm-all/", "pythonIndex": "https://pypi-dev-6c8a.corp.example/simple" },
      "office": { "npmRegistry": "https://npm-oa-7d2b.corp.example/api/npm/npm-all/", "pythonIndex": "http://pypi-oa-9f4e.corp.example/simple" }
    }
  }
}
```

- `config` 下的每个命名空间，是所属插件过去在补丁行里收到的那个对象，字段名与形态不变。小原的命名空间就是发布配置文档里 `plugin.xiaoyuan` 段去掉各分组里的 `secrets` 后的样子，逐组同名。`config.iam` 是做过 `allowInsecureHttp` 改写之后的运行形态。`config.desktop` 下分 `update`、`presentation`、`iam` 三段，分别是更新源、登录页显示名和桌面壳放行的明文 HTTP 来源；最后一段只在允许内网 HTTP 且有 HTTP 端点时出现。
- 没有取值的命名空间与子项不写。密钥的取值不进这个文件，出包时自检每个密钥取值的字节都不在其中。
- `config.telemetry` 由企业底座内件读取，按安装网络区域选择 ES 地址。账号和密码分别通过 `telemetry_username` 与 `telemetry_password` 引用取得。见[桌面数据采集与存储](../design/client-data-collection.md)。
- `config.xiaoyuan` 是小原的命名空间：随包的网络各自的连接信息，加机器人名称。不限定时两个环境都有，用哪个由底座公布的网络区域决定；`deploy/build.json` 的 `build.extensionZones.forge-plugin-xiaoyuan` 限定了网络，就只有那些网络的。扩展列表没有列出小原时没有这一段，员工包也不带小原插件。两个 Pulsar 令牌不在其中，它们是密钥清单里的 `xiaoyuan.dev.pulsarToken` 与 `xiaoyuan.office.pulsarToken`。
- `config.skillsManager` 是技能管理器的企业 Nacos 命名空间：`deploy/build.json` 列出 `forge-plugin-skills-manager` 时允许适用网络全部键留空（无此段，发现页显示未配置）；填写任意项时，适用网络（由 `build.extensionZones.forge-plugin-skills-manager` 决定，不写即双网）的 `serverUrl` 与 `namespaceId` 进该段，只读账号密码进密钥清单（`skills_manager_<zone>_username`、`skills_manager_<zone>_password`）；未列或非适用网络的键不交付；运行时按底座 `network.zone` 选用，`zone === null` 时 Nacos 视为未配置。
- `config.desktop.update` 可使用共用的 `feedUrl`，也可使用 `dev.feedUrl` 和 `office.feedUrl`。两组地址校验通过后，桌面壳按安装区域选用一组。通道、公钥和 HTTP 开关在 `update` 下共用。
- `install.networkZones` 存放两个区域入口。安装器据此探测并写区域记录，分网配置的 IAM 和桌面更新器据此核对记录。探测算法见[安装期网络区域判定与消费机制](network-zone.md)。两个网络的包源也写在这里（`packageSources`）：安装器按判定的区域取当前网络那一组，写进包管理器的配置。哪些扩展随包、各自适用哪个网络、是否安装后不启用不在这里：它们是员工包清单 `packages` 的行，一项一个扩展，带 `role`、可选的 `networkZones` 与可选的 `disabled: true`，次序是 `deploy/build.json` 里 `build.desktopExtensions` 的次序；包名不写，按登记表取。
- 包内那份与其余包内文件权限相同，并列入 `SHA256SUMS`：Linux 的 deb 以 root 安装它，运行桌面壳的账号要读得到。profile 里那份权限 `0600`。
- 安装器在写任何东西之前核对包内那份在 `SHA256SUMS` 里的那一行：读不出、摘要不符或不成形时以 `ENTERPRISE_CONFIG_INVALID` 停止，`--dry-run` 同样停止。核对通过后，在安装的成功路径上把它原样复制到 profile 根目录；包里没有该文件时，清掉 profile 里旧的那一份。
- 文件的结构在四处各声明一份：构建脚本、桌面壳、安装器与运行期。前三处导入不了构建脚本的模块；运行期只有 IAM 包里的一个读取方（§7.2），底座从它导入。文件名、`schema`、大小上限与接受范围由仓库的契约用例核对一致，各段取值由各自的读取方校验。
- 在开发机上模拟企业环境：在 profile 级补丁里给 `heluo-iam` 行写 `configFrom: "unified-file"`，在 profile 根目录放一份合成取值的文件，再用管理员命令把合成密钥写进重定向的凭据库目录（`HELUO_FORGE_STORE_DIRECTORY`）。员工包安装出来的 profile 已经带着这个标记，不用手写。

### 7.2 底座对象与读取次序

`forgeEnterpriseBase` 在 `contractVersion`、`packageName`、`version`、`profile`、`network` 之外，增加 `config` 段里的每个命名空间。这五个名字是保留名。

底座读 profile 里的统一配置文件，只做结构校验，不对照声明：

- 文件是常规文件，内容是 JSON 对象，`schema` 等于 `heluo-enterprise-config/1`。
- profile 中的 `.heluo-enterprise-config.json` 默认按 UTF-8 解码。读取器识别文件开头的单个 UTF-8、UTF-16 LE 或 UTF-16 BE 字节序标记（BOM），不猜测其他编码，不改写文件。原文件（含 BOM）和解码后的 UTF-8 文本各自不得超过 256 KiB。非法字节导致整份配置被拒绝。此规则仅用于运行期副本，包内文件仍按 §7.1 校验。
- `config` 是对象；命名空间名匹配 `/^[a-z][A-Za-z0-9]*$/` 且不是保留名；每个命名空间是对象，值只含 JSON 标量、数组与对象。
- 通过时原样公布并深冻结。不通过时不公布任何命名空间，在控制台输出一行不含取值的 `ENTERPRISE_CONFIG_INVALID`。文件不存在时只有身份字段与 `network`。

`contractVersion` 保持 `1`。

运行期只有一个读取方。IAM 是运行期第一个读这份文件的插件，读取与解析在它导出的子路径 `@heluo/forge-core-iam/enterprise-config` 里；底座公布任何内容之前都要等 IAM 就绪，所以从这一个入口导入，不另行声明文件。

读取次序取决于宿主交给插件的是什么。以下三点在锁定的 DSH `0.2.2-rc.5` 上核对过：

- 宿主先用插件的 schema 校验行，再把填好了默认值的归一化结果交给 `apply`。
- 补丁层写下的原始行配置在 `ctx.fiber.rawConfig`。
- 后一层补丁给一个已有的行写 `config` 时，整段替换该行的 `config`，不与包内补丁里的取值合并。

据此：

- IAM 的行用 `configFrom` 指明企业配置的载体，取值 `patch`（默认）或 `unified-file`。`patch` 表示只看行配置、不读文件：公版与已投放的旧包不带这个字段。`unified-file` 表示以文件为底：员工包里的 IAM 行只写 `configFrom: "unified-file"`，不带取值。
- `unified-file` 使文件成为必需。profile 里没有这份文件，或文件的 `config` 里没有 `iam` 段，IAM 以 `IAM_CONFIG_INVALID` 拒绝加载，不回落到校验器的默认值。员工终端不会因为文件缺失而落到公版模式。
- 分网网关的 `config.iam.dev` 和 `config.iam.office` 各含 `managedModels.baseURL` 与 `gatewayConsoleUrl`。IAM 与底座共用 `@heluo/forge-core-iam/enterprise-config` 导出的区域记录读取器。IAM 先校验两个分组，再依据安装记录选一组，作为文件层的两个生效字段。底座仍公布原始命名空间。共用地址配置不依赖区域记录。[配置示例与约束](enterprise-config-end-to-end.md#42-填写规则)
- 文件可用时，IAM 以文件的 `config.iam` 为底，上面覆盖原始行配置，交给现有校验器。对象逐层合并，数组与标量整体覆盖。覆盖层是原始行配置而不是 `apply` 的入参：入参带着 schema 的默认值，盖在文件上会把文件里的取值逐个换成默认值。没有 fiber 的直接嵌入以入参为行配置。
- 其余扩展读取 `forgeEnterpriseBase.<命名空间>`，同样以原始行配置为覆盖层，交给自己的校验器，原因相同。小原是第一个这样读的插件：员工包里它的行只写 `enabled: true`，连接信息与机器人名称都来自命名空间。宿主先单独校验这一行，所以小原的 schema 接受没有 `botName` 的行，这个字段由命名空间提供；合并后的配置在装配时由同一个校验器判定。
- 文件存在而 IAM 那一段通不过校验时，IAM 拒绝加载，底座随之不公布，与行配置非法的结果相同。
- profile 级补丁要覆盖 IAM 的一个字段时，写出的行整段替换包内的行：须重写 `configFrom: "unified-file"`，再写出要覆盖的字段。漏写标记，这一行就成了唯一的来源，IAM 按行配置运行。
- profile 级补丁要覆盖小原的一个字段时同理：写出的行须重写 `enabled: true`，再写出要覆盖的字段。漏写 `enabled`，这一行就让插件处于关闭状态。

行配置仍是各插件的覆盖层，不被取消：终端上用户可改的设置写在 profile 级补丁里。

IAM 拒绝加载时，原因写在错误的消息里：`IAM configuration is invalid:` 之后逐项列出字段与固定的原因，文件缺失时带一句重新运行员工安装器。消息不含取值。宿主对未激活的条目只报告错误的消息，启动期间不输出插件的日志记录，所以原因不另走日志；底座那条 `ENTERPRISE_CONFIG_INVALID` 因此写在控制台上。

### 7.3 密钥清单与预置

员工包根目录下的 `secrets/` 存放清单与密钥文件，都列入 `SHA256SUMS`：

```jsonc
// secrets/secrets-delivery.json
{
  "schema": "heluo-secrets-delivery/1",
  "secrets": [
    {
      "plugin": "@heluo/forge-core-iam", "namespace": "iam", "ref": "corp-iam-client-secret",
      "file": "iam-client-secret.txt", "cipher": "aes-256-gcm", "sha256": "…", "bytes": 0,
      "binding": { "discoveryUrl": "https://iam.corp.example/.well-known/openid-configuration", "issuer": null, "clientId": "dsh-desktop", "clientAuthMethod": "client_secret_basic", "previousIssuers": [] }
    },
    {
      "plugin": "@heluo/forge-plugin-xiaoyuan", "namespace": "xiaoyuan", "ref": "xiaoyuan_dev_pulsar_token",
      "file": "xiaoyuan-dev-pulsar-token.txt", "cipher": "aes-256-gcm", "sha256": "…", "bytes": 0
    }
  ]
}
```

| 规则 | 内容 |
|---|---|
| 清单 | 每条列出扩展包名、命名空间、引用名、文件名、加密方式、摘要与长度。`binding` 由所属扩展解释；只有 IAM 客户端密钥那一条带它，字段与原先绑定文件里的相同 |
| 文件 | 每个密钥一个加密文件，权限 `0600`。IAM 的文件名不变；其余的文件名为 `<命名空间>-<字段>.txt`，引用名为 `<命名空间>_<字段>`，其中字段逐段转为小写并用下划线连接 |
| 清单文件 | 与其余包内文件权限相同。它只有名称、摘要与绑定信息，没有密钥。Linux 的 deb 以 root 安装它，运行桌面壳的账号必须读得到 |
| 标志 | 员工包清单 `employee-manifest.json` 与构建结果带 `secretEmbedded` 与 `deliveredSecrets`：清单非空即 `secretEmbedded` 为真，`deliveredSecrets` 逐条列出 `<命名空间>.<字段>`。`clientSecretEmbedded` 保持原义，只说 IAM 客户端密钥 |
| 标志的读法 | 各道检查按 `secretEmbedded` 判断；没有这一项的旧包与旧回执按 `clientSecretEmbedded`。私版包自述 `heluo-private-release.json` 里的 `embeddedSecrets` 是另一个列表，指内联在 tarball 里的 Nacos 口令，与密钥清单无关 |
| 核对 | 安装器先按包内 `SHA256SUMS` 核对清单本身；`secrets/` 里只能有清单与清单列出的文件，每个文件的长度与摘要同清单一致。核对通过后才逐条解密 |
| 信封 | 沿用 `heluo-client-secret/2` 的 AES-256-GCM 信封与密钥派生。附加认证数据绑定清单的 schema、扩展包名与引用名，IAM 另绑定客户端与端点。一个密钥文件只能用在清单为它写的那一条上 |
| 写入 | IAM 那一条走现有的 `client-secret set`，含 Discovery 解析、换绑定与失败诊断；其余各条在其后走已安装插件 CLI 的内部入口：单条走 `--deliver-secret --ref <引用> --if-unchanged`，一次交付多条时走 `--deliver-secrets --if-unchanged` 在一个进程内逐条写入并回报各条状态，经同一个执行器写入同一个凭据库目录。2026-12-18 项目负责人改判合并且保留 IAM 独立命令、记录域、`onCredentialWrite` 语义与失败时保留密文 |
| 清理 | 单条写入路径在每条成功后删除对应文件，任何失败都保留失败的那一条及后面的文件并以错误码中止；一次交付多条合并为一个进程时，只有全部条目回报成功才删除本批密文文件，任一条失败整批保留并以错误码中止；重跑时已写入的各条按 `--if-unchanged` 视为已预置 |
| 兼容 | 没有清单、只有 `client-secret.json` 的旧包按原流程处理。清单在时它是唯一的来源，两种形态不混用 |

内部入口的取值只从标准输入读，须非空；标准输入是终端时拒绝。引用名符合凭据存储的规则，凭据库目录的解析与 `client-secret set` 相同。它是安装器专用的入口，不在用法里列出，不使用员工身份。没有供管理员预置这类引用的命令：不是 IAM 客户端密钥的密钥只随员工包交付，包里没有的引用在终端上无处补写。扩展运行时仍经 `ctx.credentials` 读取。

出包时，统一构建在打包之前自检：每个密钥取值的字节不出现在 `secrets/` 之外的任何包内文件里，也不出现在任何 tarball 的任何条目里。出现即以 `SECRET_EXPOSED` 停止，点名密钥与文件，什么也不发布。描述一个密钥的输入不成形时以 `CONFIG_INVALID` 拒绝，只点名键，不回显取值，在第一份制品产出之前。

员工包离开构建之后，各道检查按清单判断：

| 环节 | 做什么 |
|---|---|
| 桌面壳首启前的盘点 | 清单是包内的普通文件并列入 `SHA256SUMS`；清单列出的文件同样列入；`secrets/` 里没有清单未列的文件。安装器写入后删除的文件可以不在，包不算缺损 |
| Linux 暂存与制包 | 清单不可信时不暂存、不打包；清单列出的每个文件都是加密信封才打包 |
| 桌面回执 | 回执多一项 `secretEmbedded`。deb 成品逐项对照暂存的员工包：清单一致，密钥文件恰好是清单列出的那些，每个都是加密信封 |
| 站点资格与草稿终检 | 员工包或任一桌面回执说它带密钥，就不能上无认证站点，草稿只走受限渠道；包里出现 `secrets/` 时不论标志怎么写都拒绝 |

Linux 的 deb 保留加密的密钥文件（[#833](https://github.com/hrygo/heluo-forge/issues/833)）：系统包里的文件不能由运行桌面壳的账号删除。桌面壳判定交付位于系统包内时，让安装器写入凭据库后不删除原文件。deb 里不能有的是明文密钥，或没有清单为其担保的密钥文件。

应用重新安装会把密钥文件解回安装目录，而首启记录说明这次交付的密钥已经写入过。桌面壳用插件自己的 CLI 确认 IAM 客户端密钥仍在凭据库里之后，删除这次交付的全部密钥文件；确认不了就保留，并提示管理员核查。交付里没有 IAM 客户端密钥时没有这条确认命令：重新解回的密文文件留在安装目录，到下一次首启安装时由安装器按清单核对，取值未变则不重写，随后删除。

### 7.4 防护范围

下表是这套机制的防护范围。

| 威胁 | 是否防护 | 依靠什么 |
|---|---|---|
| 取值进入公开仓库或公版制品 | 是 | 仓库只有声明；文档骨架与 JSON Schema 只有部分、段、路径与说明；公版制品配置中性，由 `assertNeutralPatch` 校验 |
| 取值出现在 CI 日志 | 是 | 全部取值经一个 Secret 传入，runner 遮盖它的整串；暂存步骤按声明的 `sensitivity` 另行登记遮盖：`secret` 非空即登记，`private` 在长度不短于 8 个字符时登记，`public` 不登记。文档不进脚本文本、命令行参数与错误信息：报错只点名键的路径，文档不成形时只报位置 |
| 配置取值被构建的子进程继承 | 是 | 配置只出现在暂存步骤的环境里。构建步骤及其子进程的环境里没有任何配置取值，构建只读暂存文件 |
| 配置取值留在 runner 的磁盘上 | 限于读完之前 | 暂存步骤写出权限 `0600` 的文件，构建读完即删，文档被拒时同样已删；作业末尾无论成败再删一次，覆盖没走到构建的运行。文件在 runner 的临时目录，不进制品与 artifact。这是项目负责人 2026-12-15 确认的口径，取代「配置值只存在于构建进程内存」：构建步骤及其子进程的环境里因此可以没有任何配置取值，取舍见 [CORP-DSH-PLAN-046](../plans/2026-12-13-release-config-single-secret.md) §10 |
| 员工包被解包或转发后直接读出密钥 | 是 | 包内只有密文 |
| 持有员工包的人解出密钥 | 否 | 解密密钥材料写在安装器里并随包分发。密钥如何另行下发属于 [#437](https://github.com/hrygo/heluo-forge/issues/437) |
| profile 里的统一配置文件被改动 | 否 | 它与 profile 级补丁是同一个信任边界。安装器复制前核对摘要，IAM 校验自己那一段，底座只做结构校验 |
| 密钥取值混进包内别的文件或 tarball | 是 | 出包自检以 `SECRET_EXPOSED` 停止，什么也不发布 |
| 已安装目录留有含密钥的文件 | 是，系统包里的 deb 除外 | 安装器写入凭据库后删除密钥文件；任一步失败则中止并保留文件，不留下半完成状态。重新解回的副本由桌面壳在确认凭据库之后删除。deb 的文件由系统包管理，留在原处的是密文 |
| 运行时代码绕过配置直接读发布配置文档 | 是 | `check:repo` 扫描 `packages/*/src` 与 `services/*/src`，报出从进程环境读取 `HELUO_RELEASE_CONFIG` 的源码；用例另行证明运行时源码不导入声明与出包工具链 |

## 8. 失败模式

| 场景 | 行为 |
|---|---|
| 声明不合法 | 声明加载失败，点名命名空间与键；导入它的检查器与制包脚本都不启动 |
| 工作流为配置多开一个入口：多映射一个 Secret、读取 Variable、在映射 Secret 的步骤里运行构建，或让构建读的不是暂存写出的那份文件 | `check:repo` 失败，指出文件与行 |
| 构建、暂存或核对命令遇到已退役的配置选项：`--config`、`--config-from-env` 与 `--build-config` | 命令以 `BAD_ARGUMENT` 退出，点名该选项，不读任何取值 |
| 发布配置文档不是合法 JSON | 暂存步骤以 `CONFIG_INVALID` 停止，只给出行列位置，不回显内容 |
| 文档带声明之外的部分、段或路径，段放错了部分，或仍按旧的写法给出（平铺的键名，或顶层直接是各段） | 暂存步骤以 `CONFIG_UNKNOWN_KEY` 停止，点名路径 |
| 文档带声明里有、文档不能携带的键（扩展列表、禁用列表与区域键） | 暂存步骤以 `CONFIG_INVALID` 停止，点名路径并说明原因，并指向 `deploy/build.json` |
| 文档带已退役的键，如 `plugin.iam.secrets.clientSecretFile` 与 `plugin.gitee.*` | 暂存步骤以 `CONFIG_UNKNOWN_KEY` 停止，点名路径：声明里已经没有它们 |
| 文档的某个部分、某一段或某一组不是 JSON 对象，取值不是字符串、带换行，或通不过所属读取方的校验 | 暂存步骤停止，点名路径，不回显取值。错误码是各读取方自己的：绝大多数是 `CONFIG_INVALID`，扩展限定了网络而文档没给网络区域入口是 `DESKTOP_CONFIG_INVALID` |
| 文档缺必填的键 | 暂存步骤以 `CONFIG_INVALID` 停止，点名路径；`common.build.publicLicense` 与 `common.packageSources` 的四个键也是必填 |
| 暂存要写出的文件已存在 | 暂存步骤失败，不覆盖已有文件 |
| 仓库的构建配置文件不成形：不是 JSON 对象、没有 `build` 段、带别的键、取值不是字符串，列了登记表之外的插件（写成角色短名也算）或重复列出，禁用列表写了未随包、重复或走专属装配通道的插件，区域键给了没有列出的插件，或区域不是 `dev`、`office` | 暂存步骤以 `CONFIG_INVALID` 或 `CONFIG_UNKNOWN_KEY` 停止，点名文件与键在段里的位置 |
| 统一配置文件结构不合法 | 底座不公布任何命名空间，在控制台记一行 `ENTERPRISE_CONFIG_INVALID`，不含取值 |
| 统一配置文件不存在 | IAM 的行不带 `configFrom: "unified-file"`（公版与已投放的旧包）时，底座只公布身份字段与 `network`，各扩展按未配置运行 |
| IAM 的行指明以文件为载体，而文件不存在、不可信或没有 `iam` 段 | IAM 以 `IAM_CONFIG_INVALID` 拒绝加载，消息点名文件并提示重新运行员工安装器；底座随之不公布。不会落到公版模式 |
| 使用分网更新源，区域记录缺失、无效或入口与包内规则不符 | 更新器拒绝选择地址，不发起更新请求。已生效的强制更新策略继续执行。重跑安装器并重启应用 |
| 使用分网网关，区域记录缺失、无效或入口与包内规则不符 | IAM 以 `IAM_CONFIG_INVALID` 拒绝加载，底座不公布。重跑安装器并重载 profile |
| IAM 那一段通不过校验 | IAM 拒绝加载，消息逐项列出字段与原因；底座随之不公布，与行配置非法的结果相同 |
| profile 级补丁覆盖 IAM 的行 | 宿主整段替换该行的 `config`。新的行须重写 `configFrom: "unified-file"`；漏写时这一行成为唯一来源，IAM 按行配置运行 |
| 包内的统一配置文件读不出、摘要不符或不成形 | 安装器以 `ENTERPRISE_CONFIG_INVALID` 停止，不写 profile，`--dry-run` 同样停止；回显带文件名与原因，不带内容 |
| 桌面壳与包版本不一致，读不到统一配置文件 | 按未配置处理：更新停用、名称用内置值、只允许 HTTPS。不回落旧文件 |
| 包内文件在摘要清单里，但内容被改动，或是链接 | 桌面壳盘点员工包时判为不完整，不执行安装器 |
| 密钥清单不在摘要清单里、内容被改动、不成形，或 `secrets/` 里有清单未列的文件 | 安装器以 `SECRETS_DELIVERY_INVALID` 停止，不写 profile，不写凭据库，`--dry-run` 同样停止；回显带文件名与原因，不带内容 |
| 私版包自述与密钥清单说的不是一回事 | 安装器以 `SECRET_EMBEDDED` 停止 |
| 密钥写不进凭据库 | IAM 那一条按它自己的错误码处理；其余各条以 `SECRET_PROVISION_FAILED` 中止并点名引用名。失败的那一条及后面的文件保留，修复后重跑，已写入的各条跳过。IAM 客户端密钥已经写入之后才失败的，凭据库的写入无法由包回滚撤销，恢复结论交管理员确认，与 IAM 那一条自己失败时相同 |
| 出包时发现密钥取值出现在包内别处 | 统一构建以 `SECRET_EXPOSED` 停止，点名密钥与文件，什么也不发布 |
| 凭据引用未配置 | 相关功能拒绝，给出固定的原因码 |
| 小原的行已启用，而统一配置文件没有 `xiaoyuan` 段 | 小原装配以 `CONFIG_INVALID` 失败，宿主在控制台报出；底座照常公布其余命名空间，其他扩展不受影响 |
| 小原某个环境的令牌引用在凭据库里不存在 | 该环境的连接以 `CREDENTIALS_UNAVAILABLE` 结束，设置页给出原因码；启动与装配不受影响。这个引用只随员工包交付并由安装器写入，没有补写的命令 |
| 仓库的构建配置文件列出小原而它的键不全（区域键不写要九个，限了网络只要那些网络的五个） | 统一构建以 `CONFIG_INVALID` 停止，点名文件与缺的键，在第一次构建之前；任何制品都不产出 |
| 文档给了包源（`common.packageSources`）却没有给两个区域入口，或某个包源的取值不是不带账号、查询串与片段的 http(s) 地址 | 统一构建以 `CONFIG_INVALID` 停止，点名路径，在第一次构建之前；任何制品都不产出 |
| 文档仍带已删除的 `common.build.companionNpmRegistry` | 暂存步骤以 `CONFIG_UNKNOWN_KEY` 停止，点名路径。构建不向任何注册表取伴随包，终端的源由 `common.packageSources` 给出 |
| `deploy/build.json` 列了 `forge-plugin-ppt-report`，而文档缺 `common.build` 的四个原版资产键或 `common.build.secrets.pptReportReadToken`，或取值形状非法 | 构建以 `CONFIG_INVALID` 停止，点名缺失或非法的路径，不回显取值；第一次构建前中止，任何制品都不产出 |
| 列表没列的扩展在文档里有键，或被限了网络的扩展写了别的网络的键 | 不报错：这些键不交付，统一配置文件与密钥清单里没有它们；步骤摘要按路径列出 |

## 9. 实现状态

各项以离线用例为证的部分不代表已与企业环境联调。步骤编号指实施方案 CORP-DSH-PLAN-043 的 §7，只有“发布配置文档与暂存”一行指 CORP-DSH-PLAN-046。

| 环节 | 状态 | 依据 |
|---|---|---|
| 声明、自检与派生表 | 已实现，离线验证 | 三个包内的声明与工具侧的三张表并入一个文件；加载自检有用例，扩展登记表的自检在内；密钥只在所属分组的 `secrets` 之下、引用名由路径推出、两个密钥的引用不相撞，各有用例与变异记录 |
| 发布配置文档与暂存 | 已实现，离线验证 | CORP-DSH-PLAN-046。取值入口是环境里的一个 Secret、一份分 `common` 与 `plugin` 两部分的 JSON 文档；暂存命令解析文档、用构建的规则校验、按 `sensitivity` 登记遮盖并写出 `0600` 文件；工作流只映射这一个 Secret，构建在暂存之后带同一路径的 `--config-json` 与 `--remove-config-json`，读完即删，作业末尾无论成败再删一次。密钥写在 `secrets` 之外作为未知路径拒绝；`schema` 的输出入库为 `docs/contracts/release-config.schema.json`，用例核对它与命令的输出逐字一致，并核对骨架通过、误写与空文档/缺段/空白必填键被标出；键只以路径为名，文档与读取方认同一路径，有用例。`tests/env-contract.test.mjs` 核对文档的每一类拒绝都不回显取值、按 `sensitivity` 遮盖与文件权限、步骤摘要只有部分、段与路径；`tests/check-repo.test.mjs` 对真实工作流的每一种偏离做过变异记录。发布工作流没有带暂存步骤与真实的 Secret 实跑 |
| 本机配置入口与独立制包器退役 | 已实现，离线验证 | [#901](https://github.com/hrygo/heluo-forge/issues/901)。制包只经统一构建，它只以 `--config-json` 读发布配置文档：资产包构建从 `scripts/lib/delivery.mjs` 取用，没有独立的命令行；读每行 `路径=取值` 文件的 `--config`、读环境变量里的文档的 `--config-from-env`、指定另一份构建配置文件的 `--build-config` 与私包制作里的文件解析一并删除，IAM 客户端密钥只经文档里的 `plugin.iam.secrets.clientSecret` 给出。`tests/build-employee-package.test.mjs`、`tests/env-contract.test.mjs` 与 `tests/check-repo.test.mjs` 核对三个命令对退役的选项各报 `BAD_ARGUMENT`、文档对退役的键报 `CONFIG_UNKNOWN_KEY`；`tests/private-bundle.test.mjs`、`tests/private-bundle-boundary.test.mjs` 与 `tests/delivery.test.mjs` 核对私包制作与资产包构建只接受经校验签发的配置快照，已退役的密钥文件键在制作这一步同样被拒绝。本机以合成文档运行统一构建未实测 |
| 统一配置文件贯通出包、安装器与桌面壳 | 已实现，离线验证 | 步骤 2。统一构建在员工包根写 `enterprise-config.json`，不再写四个按文件分开的配置文件；安装器核对摘要后复制到 profile 根；桌面壳与站点包构建读其中的桌面段。IAM 的 CI 取值已不再写进补丁行，小原的取值也不写；真实员工包与三平台安装未实测 |
| IAM 分网网关 | 已实现，离线与锁定宿主验证 | [IAM 实测记录](../design/verification/forge-iam.md)覆盖制包、区域选择、凭据复用与拒绝场景。真实双网待验 |
| 分网桌面更新源 | 已实现，离线验证 | [桌面壳测试矩阵](../design/services/desktop-shell/06-testing-and-open-issues.md#10-测试矩阵)覆盖配置校验、安装区域切换、更新请求和启动门禁。真实双网与成品安装包待验 |
| IAM 与底座改读统一配置文件 | 已实现，离线与锁定宿主验证 | 步骤 3。IAM 持有运行期唯一的读取入口，员工包的 IAM 行只写 `configFrom: "unified-file"`；底座在对象上公布文件里的每个命名空间并深冻结。`tests/forge-enterprise-host.test.mjs` 在锁定的 DSH `0.2.2-rc.5` 上核对：文件就位时 IAM 按文件运行、回调路由在文件写的路径上；文件缺失、不可信或那一段不合法时 IAM 拒绝加载、底座不公布；profile 级行整段替换。真实企业 IAM 未联调 |
| 小原读自己的命名空间，令牌按引用读取 | 已实现，离线与锁定宿主验证 | 步骤 5。小原按底座公布的网络区域选用环境，把底座公布的 `xiaoyuan` 与原始行配置合并后交给自己的校验器；两个令牌在每次连接时经 `ctx.credentials` 按引用读取，启动时不读写凭据库；插件包内不再有 `private-environments.json`。`tests/forge-enterprise-host.test.mjs` 在锁定的 DSH `0.2.2-rc.5` 上核对：只写 `enabled: true` 的行通过宿主的 schema 校验；文件没有 `xiaoyuan` 段时装配以 `CONFIG_INVALID` 失败，有则原样公布、插件注册管理入口；profile 级行整段替换；没有区域记录时装配照常成立，写入记录后区域与 `xiaoyuan` 段出现在同一个底座对象上；带 `defaultEnvironment` 的旧行照常装配；开发 Profile 在行里写连接信息同样装配；装有底座的 Profile 只从凭据库读到令牌，不读 `$DSH_HOME/.env`。真实企业服务与目标机未联调 |
| 密钥清单与写入入口 | 已实现，离线验证 | 步骤 4。员工包以 `secrets/` 清单交付密钥，IAM 客户端密钥的绑定并入清单；安装器核对清单、逐条解密写入并删除，旧包按原流程；安装器经已安装插件 CLI 的内部入口 `--deliver-secret` / 多条时 `--deliver-secrets` 写入引用，没有供管理员预置这类引用的命令。出包自检、桌面壳、Linux 暂存与制包、桌面回执、站点资格、草稿终检与工作流按清单判断。deb 成品的回执检查用替身在本地验证，真实 `dpkg-deb` 由 CI 的 Linux 作业运行；目标机未实测 |
| 小原的键展平与桌面暂存 | 已实现，离线验证 | 步骤 5。双网交付时，`xiaoyuan` 命名空间有 9 个标量键，全部由发布配置文档给出：统一构建把文档的段去掉各分组里的 `secrets` 后原样写进 `config.xiaoyuan`（令牌写在 `dev.secrets.pulsarToken` 与 `office.secrets.pulsarToken`）（办公网的键是 `office`，与插件配置同名），两个令牌写进密钥清单，缺键以 `CONFIG_INVALID` 在第一次构建之前停止。小原可以限定网络（`deploy/build.json` 的 `build.extensionZones.forge-plugin-xiaoyuan`，#993）：限定了就只有那些网络的键必填并进包，别的网络的键不交付；安装器按清单行的区域裁剪，不在那些网络的终端不装。桌面作业不读取任何配置取值，员工包带小原插件时才取 Pulsar SDK；四端保留插件、适用网络的加密令牌与连接信息，并校验目标架构的原生库。发布工作流与目标端安装待验 |
| DOP 工作台登记为桌面扩展 | 已实现，离线验证 | [#993](https://github.com/hrygo/heluo-forge/issues/993)。登记表多一行 `devops-workbench`（`@heluo/forge-plugin-devops-workbench`），不限区，没有自己的配置键：地址取安装期判定的网络区域入口，或工作台自己的四层配置。员工包作业用同一个出包器构建它，桌面作业照包原样暂存，草稿终检按登记表认它的清单行。`tests/build-employee-package.test.mjs`、`tests/stage-desktop-payload.test.mjs` 与 `tests/upload-draft-release.test.mjs` 核对；真实包经 `buildBundle` 出包并通过核验，真实 tag 构建与目标机安装未实测 |
| 随包插件统一归桌面扩展 | 已实现，离线验证 | CORP-DSH-PLAN-046、CORP-DSH-PLAN-047。哪些扩展随包、各自适用哪个网络由仓库构建配置文件的键给出，研发套件与小原是登记表里的角色；统一构建把每个列出的扩展各构建一次，写进员工包清单的行，桌面作业照包原样暂存。`tests/build-employee-package.test.mjs` 核对登记表、列表、区域与每一类坏取值在第一次构建之前被拒绝；`tests/stage-desktop-payload.test.mjs` 核对四个目标照包暂存、自己不构建；`tests/verify-draft-release.test.mjs` 核对插件不作为资产发布、草稿上出现的插件 tarball 被拒绝。发布工作流未实跑 |
| 随包范围改由仓库的构建配置文件给出 | 已实现，离线验证 | [#1042](https://github.com/hrygo/heluo-forge/issues/1042)。`deploy/build.json` 的 `build` 段给出扩展列表与区域键；文档不携带它们，写了即拒绝并指向该文件。统一构建、`validate` 与 `stage` 把文件的键与文档的取值并成一份键记录并按列表裁剪，没列的扩展的键与令牌不交付，暂存摘要列出它们。`tests/env-contract.test.mjs`、`tests/build-employee-package.test.mjs` 与 `tests/check-repo.test.mjs` 核对，含对真实工作流的变异记录。仓库这一份按 #993 的裁定取值，用例核对它判定通过。真实 tag 构建、以及管理员从文档里删去两个键的迁移待验 |
| 随包但安装后不启用 | 已实现，离线验证 | [#1054](https://github.com/hrygo/heluo-forge/issues/1054)。`deploy/build.json` 的 `build.disabledExtensions` 列出已随包的登记扩展，统一构建把 `disabled: true` 写进员工包清单对应行，安装器仍安装归档依赖但不写入 `dsh.profile.bundles`，再次安装与升级保持不选中；从列表移除后下一次安装恢复选中。研发套件与小原走专属装配通道，不能写进禁用列表。`tests/env-contract.test.mjs`、`tests/build-employee-package.test.mjs` 与 `tests/init-enterprise-plugin.test.mjs` 核对；真实 tag 构建与目标机安装未实测 |
| 原生插件市场默认启用与索引预置 | 已实现，离线与锁定宿主验证 | 员工安装器把官方实验性插件市场 bundle 选入有企业底座的 profile 的 `dsh.profile.bundles`（不写 dependency），选择在首次包操作成功后写入、失败时随安装事务回滚，首次操作因 store 不一致失败时清单保持原字节；统一构建按锁定宿主规则校验并规范化地址，把 `common.pluginMarket.dev.indexes` 与 `.office.indexes` 写成 `config.pluginMarket.dev.indexes` 与 `.office.indexes`；底座按 `network.zone` 选当前网络那一组，通过 profile 侧预置记录区分企业默认值与用户选择，换网络时更新或清除企业默认值，用户保存或显式清空后不覆盖，Settings 读不出时 fail-closed。`tests/plugin-market-config.test.mjs`、`packages/forge-enterprise-bundle/test/plugin-market-defaults.test.mjs`、`tests/init-enterprise-plugin.test.mjs` 与 `tests/forge-enterprise-host.test.mjs` 在锁定 DSH `0.3.0-rc.2` 上核对；企业内网索引与三平台安装未实测 |
| 企业包源随包交付并按区域写入终端 | 已实现，离线验证 | [#1202](https://github.com/hrygo/heluo-forge/issues/1202)。声明新增 `packageSources` 四个必填键，统一构建校验后把两个网络的源写进统一配置文件的 `install.packageSources`；安装器在判定区域后写 profile 的 `.npmrc`，在成功路径写用户级的 `~/.npmrc` 与 pip 配置，用户自己配过源的文件不动；企业底座的补丁层清空插件管理器的公网回退源；`common.build.companionNpmRegistry` 删除。`tests/env-contract.test.mjs`、`tests/build-employee-package.test.mjs` 与 `tests/init-enterprise-plugin.test.mjs` 核对声明、出包与写入；真实企业源与三平台终端上的取包未实测 |
| 目标机的安装、首启与首次企业登录 | 待验证 | 步骤 2 起按 `verify-app-regressions` 技能在三个平台取证 |

## 10. 验收

判据、角色与各项所属的步骤见实施方案 §9。与声明和发布配置文档有关的几项已有离线用例：工作流多映射一个 Secret、读取一个 Variable，或在映射 Secret 的步骤里运行构建，`pnpm check` 失败并指出文件与行；构建步骤不带 `--config-json` 或 `--remove-config-json`，或作业里没有构建之后无论成败都删除暂存文件的一步，`pnpm check` 失败；带 `--remove-config-json` 的构建读完暂存文件后文件不在了，文档被拒时同样如此，不带时打包者自己的文件原样保留；文档里出现声明之外的键、不能携带的键或缺必填的键，暂存停止并点名，任何取值都不出现在输出里；声明里出现不是路径的键、没有说明的键或所属插件不接受的字段，密钥不在所属分组的 `secrets` 之下、占着字段或写着引用名，两个密钥去掉 `secrets` 后路径相同，或不是密钥的键写在 `secrets` 之下，声明加载失败并点名；密钥写在 `secrets` 之外，作为未知路径拒绝；入库的 JSON Schema 与 `schema` 的输出逐字一致，骨架通过核对，误写被标出；三个命令遇到已退役的配置选项时报 `BAD_ARGUMENT`。随包范围只由 `deploy/build.json` 给出：文档里再写扩展列表即被拒绝，并被指向该文件；列表没列的扩展在文档里有键时构建照常通过，包里没有它们，令牌也不交付；仓库的这一份判定通过。

运行期读取在锁定宿主上的判据由 `tests/forge-enterprise-host.test.mjs` 覆盖，CI 安装同一版本的 DSH 后以必需检查运行：IAM 的行指明文件为载体时，没有文件则底座不公布任何内容，有文件则 IAM 的回调路由在文件写的路径上而不是 schema 的默认路径上；profile 级补丁重写标记后逐字段覆盖，漏写标记则整行回到行配置；文件不可信时底座只公布身份字段与 `network`。IAM 的合并次序另见 `packages/forge-core-iam/test/enterprise-config.test.mjs`，它按宿主的做法挂载插件：行经 schema 归一化后交给 `apply`，原始行挂在 fiber 上。

小原在锁定宿主上的判据同在 `tests/forge-enterprise-host.test.mjs`：只写 `enabled: true` 的行通过宿主的 schema 校验；统一配置文件没有 `xiaoyuan` 段时装配以 `CONFIG_INVALID` 失败、底座不公布该段，有则原样公布、插件注册管理入口；profile 级行整段替换，漏写 `enabled` 即关闭，带 `defaultEnvironment` 的旧行照常装配；区域记录与 `xiaoyuan` 段出现在同一个底座对象上；不装企业底座的 Profile 由宿主默认本地凭据服务从 `$DSH_HOME/.env` 解析两个令牌引用。出包与暂存的判据是离线用例：`tests/build-employee-package.test.mjs` 核对 7 个非密钥键写进 `config.xiaoyuan`、两个令牌进密钥清单、插件的行只写 `enabled: true`、包内其余文件不含令牌取值、缺键时在第一次构建之前停止；`tests/stage-desktop-payload.test.mjs` 核对 四端保留插件、加密令牌和连接信息并要求匹配原生库，以及工作流里没有任何桌面作业映射配置；`tests/env-contract.test.mjs` 核对 9 个键的落点与两个令牌的引用名。

与统一配置文件在包内这一段有关的判据同样只有离线用例：`tests/enterprise-config-file.test.mjs` 核对构建脚本、桌面壳与安装器对同一个文件的接受范围一致；`tests/build-employee-package.test.mjs` 核对出包写出的内容不含密钥取值、两个取值入口写出同一份文件、包内不再有按文件分开的配置；`tests/init-enterprise-plugin.test.mjs` 核对文件不可信时在写任何东西之前停止、安装成功后原样复制；`services/forge-desktop/test/first-run.test.mjs` 与 `updater.test.mjs` 核对桌面壳的读取与拒绝。

与企业包源有关的判据同样只有离线用例：`tests/env-contract.test.mjs` 核对四个包源键在骨架、报告与 schema 里都必填，取值只收不带账号、查询串与片段的 http(s) 地址；`tests/build-employee-package.test.mjs` 核对缺任一键、取值不合规或给了包源却没有两个区域入口时在第一次构建之前被拒绝并点名路径，两个网络的源原样进统一配置文件的 `install.packageSources`；`tests/init-enterprise-plugin.test.mjs` 核对安装器按判定的区域把源写进终端（判据见[安装期网络区域判定与消费机制 §8](network-zone.md#8-验收)）。真实企业源与三平台终端上的取包未实测。

与密钥清单有关的判据也是离线用例：`tests/build-employee-package.test.mjs` 核对出包写出的清单与加密文件、两个标志，以及自检在取值出现在统一配置文件或 tarball 里时停止；`tests/init-enterprise-plugin.test.mjs` 核对清单只在摘要清单担保时才被采信、每一种不可信各有其原因、安装器先写 IAM 再写其余各条并删除文件、失败时保留文件并点名引用、重跑时跳过已写入的各条；`tests/desktop-shell-contract.test.mjs` 让统一构建的真实产物经过仓库的安装器与桌面壳的真实执行器，并核对两边对清单的声明一致；`services/forge-desktop/test/first-run.test.mjs` 核对桌面壳对 `secrets/` 的盘点与重新解包副本的清理；`tests/stage-desktop-payload.test.mjs`、`tests/build-desktop-installer.test.mjs` 与 `tests/build-site-package.test.mjs` 核对 Linux 暂存、制包、deb 回执、站点资格与工作流按清单判断，其中 deb 回执用替身 `dpkg-deb`。
