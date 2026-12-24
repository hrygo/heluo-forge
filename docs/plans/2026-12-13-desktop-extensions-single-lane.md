# 桌面扩展统一通道实施方案

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-PLAN-047 |
| 文档名称 | 桌面扩展统一通道实施方案 |
| 版本 | V0.9 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 负责 | 项目负责人（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-15 |
| 门禁 | 合入前：草稿 PR 的必需检查通过。首次出包前：管理员在发布配置文档里写出要随包的扩展。首次出包后：核对员工包清单的扩展行、草稿上的插件 tgz 与四个桌面回执。目标机：带全部扩展的安装与升级 |

规范正文见 [CI 环境变量与私有配置规范](../engineering/env-and-private-config-conventions.md)（下称规范）、[企业配置声明与读取机制](../architecture/enterprise-config.md)（下称机制文档）与[企业配置端到端方案](../architecture/enterprise-config-end-to-end.md)，本文记录裁定、做法、步骤、切换与验收。取值入口与暂存步骤见[发布配置单一 Secret 实施方案](2026-12-13-release-config-single-secret.md)（CORP-DSH-PLAN-046，下称 PLAN-046），本文沿用，不重复。

> 口径变化（2026-12-14）：发布配置文档改为分 `common` 与 `plugin` 两部分、每个命名空间一段，由项目负责人确认（[#966](https://github.com/hrygo/heluo-forge/issues/966)）。本文各节写出的键名（`HELUO_DESKTOP_EXTENSIONS`、`HELUO_DESKTOP_EXTENSION_<角色>_ZONES`、`HELUO_PUBLIC_LICENSE`、`HELUO_COMPANION_NPM_REGISTRY`）是环境变量与本机 `KEY=VALUE` 文件里的名字；在发布配置文档里，它们是 `common.build` 段的 `desktopExtensions`、`extensionZones.<角色>`、`publicLicense` 与 `companionNpmRegistry`，报错与步骤摘要也按这些路径点名。§8.2 已按文档里的写法更新，其余各节保留 2026-12-13 的记录；做法与验收见 [PLAN-046 §12](2026-12-13-release-config-single-secret.md#12-文档按插件分组) 与 [§13](2026-12-13-release-config-single-secret.md#13-文档分-common-与-plugin-两部分)。

> 口径变化（2026-12-15）：发布配置键只以它在文档里的路径为名，本文各节写出的 `HELUO_*` 键名不再存在，本地演练的本机文件也用同样的路径；§8.2 已按文档里的写法给出，其余各节保留当时的记录。做法与验收见 [PLAN-046 §18](2026-12-13-release-config-single-secret.md#18-键只以文档路径为名)。

> 口径变化（2026-12-15，#993）：小原改为可限区的角色，生产包把它限定在办公网；DOP 工作台登记为 `devops-workbench`，两个网络都装。§3 与 §5.1 里「小原不限区、两个网络都装」与四个角色的登记表是当时的记录；现行规则见规范 §3.2、§4 与 §5，做法与验收见 §12 与 §13。

> 口径变化（2026-12-16，[#1042](https://github.com/hrygo/heluo-forge/issues/1042)）：随包列表与区域键改由仓库的构建配置文件 `deploy/build.json` 给出，不再并入发布配置文档，并按插件在 `packages/` 下的目录名写（角色短名不认）；文档与本机文件里写这两个键即被拒绝并指向该文件；列表没列的扩展，它在文档里的键不交付、不报错。本文「管理员在发布配置文档里写出要随包的扩展」「没列却写了键即拒绝」与 §12 的切换步骤是当时的记录；现行规则见[规范 §4.4](../engineering/env-and-private-config-conventions.md#44-仓库的构建配置文件)，决策见 [ADR-41](../architecture/platform-architecture.md#14-架构决策记录)。

> 编号变化（2026-12-15）：本文的文档编号由 CORP-DSH-PLAN-045 改为 CORP-DSH-PLAN-047，发布配置单一 Secret 实施方案同时由 CORP-DSH-PLAN-044 改为 CORP-DSH-PLAN-046。起因与做法见 [PLAN-046 §20](2026-12-13-release-config-single-secret.md#20-第二次更新基线与计划改号)。

> 编制依据：2026-12-13 在任务分支 `feat/release-config-single-json-secret`（基于 `main` 的 `f5748c8b`）上的实现与核验，核验对象是声明、出包、桌面暂存、终端资产导出、草稿上传与终检、站点包、插件 CLI 与员工安装器。§3 的四项裁定由项目负责人于 2026-12-13 作出（[#955](https://github.com/hrygo/heluo-forge/issues/955)、[#956](https://github.com/hrygo/heluo-forge/issues/956)，[ADR-40](../architecture/platform-architecture.md#14-架构决策记录)）。发布工作流未实跑，发布配置文档的真实取值未读取；目标机未验证。
>
> 关联文档：[CI 环境变量与私有配置规范](../engineering/env-and-private-config-conventions.md)、[企业配置声明与读取机制](../architecture/enterprise-config.md)、[企业配置端到端方案](../architecture/enterprise-config-end-to-end.md)、[安装期网络区域判定与消费机制](../architecture/network-zone.md)、[DSH 插件高阶规范](../engineering/dsh-plugin-conventions.md)、[凭据接入指南](../../packages/forge-core-iam/docs/credential-access.md)、[桌面安装包与员工包制作方案](2026-11-19-desktop-bundle-packaging.md)。

## 1. 交付目标

**企业底座之外，随员工包交付的插件只有一类：桌面扩展。一张登记表、一个列表键，在员工包作业里构建一次。不是 IAM 客户端密钥的密钥只随员工包交付，由安装器写入。**

| 交付内容 | 状态 | 步骤 |
|---|---|---|
| 登记表收下研发套件与小原；进包只看 `HELUO_DESKTOP_EXTENSIONS`；旧键与旧参数删除 | 已实现，离线验证；草稿 PR 待审 | 1 |
| 列出的扩展由员工包作业各构建一次，清单逐个有一行；桌面作业只搬运核对；终端的插件资产只有企业底座 | 已实现，离线验证；草稿 PR 待审 | 2 |
| 交付密钥的写入收为插件 CLI 的内部入口，`credential set` 按未知命令拒绝；列出小原时九个键必须齐全 | 已实现，离线验证；草稿 PR 待审 | 3 |
| 管理员在文档里写出要随包的扩展 | 未做，由管理员在仓库外的文档副本上操作 | 4 |

范围：

- 随员工包交付的扩展如何登记、启用、构建、随包交付与导出。
- 小原两个令牌的交付形态。

不在范围：

- IAM 客户端密钥自己的 `client-secret set|replace`。它是另一条手工命令，是否保留待另行裁定（[#956](https://github.com/hrygo/heluo-forge/issues/956)）。
- 运行期。统一配置文件、底座对象、凭据库读取与各插件的装配不因本文改动；变的是员工包清单多出扩展的行，统一配置文件不再有 `install.desktopExtensions` 一项。
- 研发套件的安装步骤（伴随包、工具链、保留状态）；小原只在 Windows x64 桌面保留；研发套件保持一个角色，不拆 DevOps 与 Gitee（[#782](https://github.com/hrygo/heluo-forge/issues/782)）。
- 独立插件形态与独立制包器的去留（[#826](https://github.com/hrygo/heluo-forge/issues/826)、[#901](https://github.com/hrygo/heluo-forge/issues/901)）。本文只把终端的插件资产收窄为企业底座。

## 2. 基线差距

| 编号 | 差距 | 后果 |
|---|---|---|
| G-A | 进不进包有四套规则：企业底座恒在；研发套件看仓库 Variable `HELUO_WITH_ENGINEERING`；技能管理与专家看文档的列表；小原看「任一个小原键填了就进包」 | 新增一个带配置的扩展没有可复用的接入路径；研发套件是否随包由仓库决定，不由企业决定 |
| G-B | 技能管理与专家不在员工包里，四个桌面作业各自从检出的源码再构建一次 | 同一个扩展构建四次；桌面作业要在没有配置取值的条件下判断该不该构建 |
| G-C | 员工包清单可以有小原的行，但终端资产导出与草稿核对只认企业底座和研发套件两种行，站点包对带小原私有配置的包一律拒绝 | 带小原的员工包让 `plugin` 作业报 `PACKAGE_UNEXPECTED`、`site` 作业报 `PRIVATE_XIAOYUAN_CONFIG_EMBEDDED`，草稿终检随之拒绝，统一构建走不完。这一项是离线复现的结论，未在真实的 tag 构建上确认 |
| G-D | 列表没有列出某个登记了的扩展时没有提示；小原的令牌可以留空，留给管理员在各终端用 `heluo-forge credential set` 预置 | 可能出现装着插件却没有令牌；手工预置只有离线用例，没有交付流程用过它 |

G-C 在同一条任务分支上先行修复（提交 `5fb4d4d4`）：终端资产导出与草稿核对认下清单里的任一扩展行，站点包改按内嵌密钥的同一个开关判断。其余三项由本文的步骤 1 至 3 关闭。

## 3. 裁定记录

| 日期 | 裁定 | 裁定人 | 适用范围 |
|---|---|---|---|
| 2026-12-13 | 除企业底座外，随包交付的插件都归桌面扩展 | 项目负责人 | 随员工包交付的插件 |
| 2026-12-13 | 终端的插件资产只含企业底座；研发套件只随桌面安装包交付 | 项目负责人 | `plugin` 作业与草稿上的插件 tgz |
| 2026-12-13 | 并入当时的草稿 PR #954，一次评审、一次配置迁移 | 项目负责人 | 本文步骤 1 至 3 的落地方式 |
| 2026-12-13 | 管理员预置连命令一起收掉：去掉 `credential set` 的手工入口，只留安装器的内部调用 | 项目负责人 | 不是 IAM 客户端密钥的密钥 |

裁定之内的实现选择由 Agent 作出，列出供审阅：

| 选择 | 理由 |
|---|---|
| 研发套件与小原登记为不限区的角色（`zoneKey: false`），没有区域键 | 研发套件在两个网络都装；小原按网络区域选用哪个环境，不是只在一个网络里装 |
| 员工包不再写 `install.desktopExtensions`，扩展与各自适用的网络只在清单的行上 | 清单的行本来就逐个记下包、版本、摘要与路径；两处写同一件事还得再定谁算数。安装器与桌面壳改读清单的行 |
| 每个列出的扩展在员工包作业里构建，桌面作业只复制并核对包里那一份 | 构建一次，四端拿到同一份字节；桌面作业不装依赖，也就不再各自判断该不该构建 |
| 终端资产的可导出项收为企业底座；上传器的清理与终检的拒绝按登记表认出扩展的 tgz | 草稿上残留的研发套件或扩展 tgz 由下一次上传清掉，或在终检被拒绝；登记表新增角色时这两处不用再改 |
| 小原是否随包只看列表：列了则九个键必须齐全，没列则九个键一个也不能写 | 「写了任一个键即随包」会让管理员无意间把带令牌的包发给所有员工；规则与研发套件、技能管理一致 |
| `credential set` 改为内部入口 `--deliver-secret`，不在用法里列出，不鉴别调用方 | 本机用户本来就能读写自己的凭据库，鉴别不构成边界（[DSH 插件高阶规范 §3.4](../engineering/dsh-plugin-conventions.md)）；安装器与 CLI 同在一个包里，不需要对外约定 |
| 站点包对带小原私有配置的包改按内嵌密钥的同一个开关判断 | 受限渠道本来就把整批资产按带密钥的制品管理，小原的令牌已在密钥清单里；无认证站点仍然拒绝。这一项早于裁定作出，列出供审阅 |

## 4. 目标链路

| 步骤 | 做法 |
|---|---|
| 登记 | `services/forge-desktop/enterprise-config.mjs` 的 `build.extensions` 记下每个随包扩展的角色、实现它的包与是否按网络限区 |
| 录入 | 管理员在文档的 `HELUO_DESKTOP_EXTENSIONS` 里写出要随包的角色；限区的扩展另用它的区域键 |
| 构建 | 员工包作业按列表的次序为每个角色出包，放进 `<角色>-plugin/`，在员工包清单里写一行 |
| 暂存 | 四个桌面作业读清单的行，复制并核对包里已有的那一份，不构建 |
| 导出 | `plugin` 作业只把企业底座 tgz 挂到草稿；其余扩展只在员工包里 |
| 写入 | 安装器按密钥清单逐条调用已安装插件 CLI 的 `--deliver-secret`，写完删除密文文件；交付位于 Linux DEB 的系统目录时保留文件（[#833](https://github.com/hrygo/heluo-forge/issues/833)） |

## 5. 文件与接口

### 5.1 登记表

| 角色 | 包 | 网络 |
|---|---|---|
| `engineering` | `@heluo/forge-engineering-bundle` | 两个网络都装，没有区域键 |
| `xiaoyuan` | `@heluo/forge-plugin-xiaoyuan` | 两个网络都装，没有区域键 |
| `skills-manager` | `@heluo/forge-plugin-skills-manager` | 可限区，区域键 `HELUO_DESKTOP_EXTENSION_SKILLS_MANAGER_ZONES` |
| `experts` | `@heluo/forge-plugin-experts` | 可限区，区域键 `HELUO_DESKTOP_EXTENSION_EXPERTS_ZONES` |

区域键由角色名派生。`node scripts/env-contract.mjs report` 的末尾列出整张表。登记表只有一个来源：`scripts/lib/release-config.mjs` 导出同一份，给出包、终端资产导出、草稿上传与终检都用它。

### 5.2 文档里的键

`build` 命名空间有五个键：`HELUO_PUBLIC_LICENSE`（必填）、`HELUO_DESKTOP_EXTENSIONS`、两个区域键与 `HELUO_COMPANION_NPM_REGISTRY`。声明共 54 个键，文档可携带 48 个，比 [PLAN-046 §3](2026-12-13-release-config-single-secret.md) 记录的少一个：删除的是 `HELUO_WITH_ENGINEERING`，此外没有增减键。

读取列表的规则：

- 列表以逗号分隔，次序就是清单的次序。出现没有登记的角色或同一个角色写了两遍时，`CONFIG_INVALID` 并点名。
- 某个限区的扩展没有被列出时，它的区域键不能写；没有列出 `engineering` 时，伴随包源不能写。
- 列出 `xiaoyuan` 时它的九个键必须齐全，包括两个令牌；没有列出时这九个键一个也不能写。两种情况都以 `CONFIG_INVALID` 点名。
- 文档里出现 `HELUO_WITH_ENGINEERING` 时，暂存步骤以 `CONFIG_UNKNOWN_KEY` 停下，没有制品产出。

### 5.3 员工包里的落点

- 清单的 `packages`：企业底座一行恒在，之后每个列出的扩展一行，记 `role`、`name`、`version`、`file` 与 `sha256`，限区的另有 `networkZones`。文件在 `<角色>-plugin/` 下。
- 研发套件保持配置中性，出包时带 `bundle-manifest.json` 与伴随包，它的清单与装配门指明同一员工包里企业底座的精确版本。其余扩展按包名出包；小原的行只写 `enabled: true`，连接信息在统一配置文件的 `xiaoyuan` 段。
- 每个扩展取 tag 版本，与企业底座同一套 lockstep 规则。
- 统一配置文件不再有 `install.desktopExtensions`。安装器判定的网络区域与每个扩展适用的网络，由清单的行给出。

### 5.4 交付密钥的写入入口

- `heluo-forge --deliver-secret --ref <引用> [--if-unchanged]` 把标准输入的一个密钥写入内置凭据组合的一个引用。取值只从标准输入读：标准输入是终端、没有给出 `--ref` 或引用名不合规时打印用法并退出 64，此时还没有读任何输入；取值为空或凭据库写不进时以 `IAM_CREDENTIAL_PROVISION_FAILED` 退出，错误输出里没有取值。`--if-unchanged` 在取值与已存的一致时不重写。
- 它不在用法里列出，不鉴别调用方，不使用员工身份，也写不到 IAM 客户端密钥的记录域。用户级的启动器入口只转交 IAM 客户端密钥的命令，不转交它。安装器是它唯一的使用方，调用形如 `[<CLI>, '--deliver-secret', '--ref', <引用>, '--if-unchanged']`。
- `heluo-forge credential set` 按未知命令处理：打印用法，退出 64，不创建凭据库。
- IAM 客户端密钥的 `client-secret set|replace` 不变。

## 6. 新增一个扩展时改哪里

一个 `@heluo/forge-*` 包要随员工包到达终端，只有这一条路。按 [AGENTS.md §4](../../AGENTS.md) 完成详细设计与设计登记、满足准入之后：

1. **登记表加一行**：在 `services/forge-desktop/enterprise-config.mjs` 的 `DESKTOP_EXTENSIONS` 里写 `{ role, package, zoneKey }`。`zoneKey: true` 时声明自动多出一个区域键，不用另行登记。
2. **配置键**：扩展的企业配置键登记在声明里它自己的命名空间下；随包时必须给出的键，在 `description` 里写明「`HELUO_DESKTOP_EXTENSIONS` 列有 <角色> 时必填」。键是否齐全的判定写在 `scripts/build-employee-package.mjs`，小原的 `xiaoyuanConfigFromEnv` 是参照；判定随包时键齐不齐的逻辑目前只有这一份，第三个扩展需要时再抽成公共的。
3. **出包**：能用 `buildBundle` 按包名出包的插件经 `buildDesktopExtension` 出包，不需要改脚本。确有特殊处理（行里只写开关、伴随包、绑定企业底座的精确版本）时在出包脚本的扩展循环里加分支，并在 PR 里说明为什么不能靠扩展点。
4. **桌面目标**：有原生依赖的扩展须在 `scripts/stage-desktop-payload.mjs` 中按目标架构校验。小原的 Pulsar 原生库按 Windows x64、macOS ARM64、Linux x86_64 和 Linux ARM64 分别装配。
5. **用例**：`tests/build-employee-package.test.mjs` 的第一条用例断言登记表的全部内容，改表即失败。按受影响的脚本更新 `tests/stage-desktop-payload.test.mjs`、`tests/extract-plugin-assets.test.mjs`、`tests/upload-draft-release.test.mjs` 与 `tests/verify-draft-release.test.mjs` 的夹具，终端资产导出、草稿清理与终检按登记表认包，脚本本身不用改。
6. **文档**：规范的键表、端到端方案的包内布局、设计索引与该模块的验证记录。
7. **启用**：管理员把角色写进文档的 `HELUO_DESKTOP_EXTENSIONS`，并重新保存 Secret。没有写就不会随包。

## 7. 受影响的路径与行为变化

| 路径 | 变化 |
|---|---|
| `services/forge-desktop/enterprise-config.mjs` | 登记表收下研发套件与小原；`build` 命名空间的键换成列表、两个区域键、伴随包源与许可 |
| `scripts/lib/release-config.mjs` | 读取列表与区域键并校验；`registeredExtension` 给出角色对应的包 |
| `scripts/build-employee-package.mjs` | 删除 `--with-engineering` 与 `HELUO_WITH_ENGINEERING`；按列表为每个扩展出包；小原按列表判定键是否齐全；不再写 `install.desktopExtensions` |
| `scripts/stage-desktop-payload.mjs` | 删除 `--with-desktop-extensions`；按清单的行复制并核对，总是核对暂存的那一份 |
| `scripts/extract-plugin-assets.mjs` | 可导出项只有企业底座；其余扩展行按 `<角色>-plugin/` 的布局在包内核对 |
| `scripts/upload-draft-release.mjs` | 清理与拒绝认出的 tgz 按登记表派生 |
| `scripts/verify-draft-release.mjs` | 草稿上多出的扩展 tgz 以 `ASSET_UNEXPECTED` 拒绝 |
| `scripts/build-site-package.mjs` | 带小原私有配置的包按内嵌密钥的同一个开关判断 |
| `packages/forge-core-iam/bin/heluo-forge.mjs` | `credential set` 换成内部入口 `--deliver-secret` |
| `scripts/init-enterprise-plugin.mjs` | 写入交付密钥改调内部入口 |
| `.github/workflows/release-bundle.yml` | 四个桌面作业不再带扩展开关的参数 |
| 规范、机制文档、端到端方案、网络区域机制、平台架构 ADR-40、模块设计、包 README 与本文 | 按 ADR-40 改写 |

使用上的变化：

- 研发套件不再因仓库 Variable 而随包。要带它，在文档里列出 `engineering`。
- `HELUO_WITH_ENGINEERING` 不再被读取；文档里留着它即被拒绝。
- 文档里没有列出任何扩展时，员工包只带企业底座。
- 草稿上不再有研发套件的 tgz。只装插件的终端从草稿上只取得到企业底座。
- `heluo-forge credential set` 不再可用。小原随包时两个令牌必须随包交付。
- 桌面暂存总是核对暂存的那一份，不再有“按需构建”与“只搬运”两种路径。

## 8. 步骤

### 8.1 步骤 1 至 3：实现

三步在同一条任务分支上完成，各有离线用例：

| 步骤 | 做了什么 | 怎么验证 |
|---|---|---|
| 1 登记与开关 | 研发套件与小原并入登记表；`build` 命名空间的键换成列表、区域键与伴随包源；旧键、`--with-engineering` 删除；小原按列表判定九个键 | `tests/env-contract.test.mjs`：登记表成形、列表与区域键的每一种坏取值、旧键被拒绝；`tests/build-employee-package.test.mjs`：登记表的全部内容、研发套件随包与不随包、小原的九键规则 |
| 2 构建一次与终端资产 | 扩展循环为每个列出的角色出包并写清单的行；桌面暂存只搬运核对；终端资产只导出企业底座；清理与终检按登记表认 tgz | `tests/build-employee-package.test.mjs` 的第一条用例从出包走到桌面暂存；`tests/stage-desktop-payload.test.mjs`、`tests/extract-plugin-assets.test.mjs`、`tests/upload-draft-release.test.mjs`、`tests/verify-draft-release.test.mjs` |
| 3 写入入口 | CLI 的 `credential set` 改为 `--deliver-secret`；安装器改调它；用法说明不再出现任一手工预置命令 | `packages/forge-core-iam/test/credential-set.test.mjs`（含 `credential set` 被拒绝）；`tests/init-enterprise-plugin.test.mjs` 有一条用例在真实的 CLI 上核对安装器拼出的命令行；`tests/desktop-shell-contract.test.mjs` |

### 8.2 步骤 4：管理员切换

这一步在仓库外的文档副本与 GitHub 上操作，仓库里没有对应的改动。[PLAN-046 §7.2](2026-12-13-release-config-single-secret.md) 的七步照做，其中与扩展有关的取值如下：

| 要随包的扩展 | `common.build.desktopExtensions` | 另外要写的路径 |
|---|---|---|
| 重现当前的发版结果 | `engineering, skills-manager` | 照原值；研发套件的伴随包源 `common.build.companionNpmRegistry` 照原值写 |
| 只带企业底座 | 不写 | 都不写 |
| 在上面的基础上再带小原 | 加上 `xiaoyuan` | 小原的九个键必须齐全，包括两个令牌 |
| 再带专家智能体，且只在办公网运行 | 加上 `experts` | `common.build.extensionZones.experts` 写 `office` |

文档里不写 `HELUO_WITH_ENGINEERING`。[PLAN-046 §8.2](2026-12-13-release-config-single-secret.md) 曾把它列为要照原值写入的键，按那一节准备过文档副本的，删去这一项，把它的现行取值换成列表里的 `engineering`。

出包后核对三处：员工包作业步骤摘要 `Release configuration` 列出的路径与文档一致；员工包清单的 `packages` 有列出的每一个扩展各一行；草稿上的插件 tgz 只有 `heluo-forge-enterprise-bundle-<版本>.tgz` 一个。

### 8.3 失配时的表现

| 文档写成 | 结果 |
|---|---|
| 留着 `HELUO_WITH_ENGINEERING` | 暂存步骤以 `CONFIG_UNKNOWN_KEY` 停下并点名键名，没有制品 |
| 没有列出 `engineering` | 出包成功，员工包不带研发套件。已装套件的员工升级到它时，首启以 `ENGINEERING_RELEASE_REQUIRED` 停止：安装器不会在没有同批套件的情况下更换底座 |
| 列出 `xiaoyuan` 而九个键不齐 | `CONFIG_INVALID`，点名缺失的键 |
| 没有列出 `xiaoyuan` 而写了它的键 | `CONFIG_INVALID`，点名的键 |
| 列出没有登记的角色，或同一个角色写了两遍 | `CONFIG_INVALID`，列出已登记的角色 |
| 列出 `engineering` 而没有写伴随包源 | 出包成功，构建日志告警，产物不含可选的伴随包；研发套件声明 `required` 的伴随包缺失时构建失败 |

这些都是出包或首启时的失败，不会产出带错内容的包。

## 9. 验收

每条对应一个可判定的断言，都有离线用例（§11）。

- 登记表里企业底座之外的每个随包插件各有一个角色，角色的键齐全；用例断言登记表的全部内容与次序。
- 列出 `engineering` 时文档被接受，员工包清单有研发套件一行并带伴随包；不列出时包里只有企业底座。
- 四个桌面目标各照清单的行暂存包里的扩展，并把每一行交给安装器，自己不构建。用例以技能管理与专家两行覆盖四个目标；研发套件的行由出包、终端资产导出与草稿终检的用例覆盖，暂存脚本对它的处理与这两个角色相同。
- 列出 `xiaoyuan` 而任一键缺失，或没有列出而写了任一键，都在第一次构建之前以 `CONFIG_INVALID` 点名。
- 文档里出现 `HELUO_WITH_ENGINEERING` 时暂存步骤以 `CONFIG_UNKNOWN_KEY` 停下；出包脚本的 `--with-engineering`、`--with-desktop-extensions` 与暂存脚本的 `--with-desktop-extensions` 以 `BAD_ARGUMENT` 拒绝。
- 发布工作流里不再有扩展开关的参数，也不读仓库变量。
- 终端资产只有企业底座一个 tgz。员工包带研发套件或小原时，`plugin`、`site` 与草稿终检的用例走完。
- 草稿上多出研发套件或任一扩展的 tgz 时终检以 `ASSET_UNEXPECTED` 拒绝；上传器的清理认出的 tgz 是企业底座与登记表里的每个包。
- `heluo-forge credential set --ref <引用>` 退出 64、打印用法、不创建凭据库；安装器拼出的 `--deliver-secret` 命令行被真实的 CLI 接受，密钥落在安装器指定的凭据库。
- 安装器把密钥清单里的每一条写入凭据库并删除密文文件；一条写不进时保留它的文件并点名引用。

尚未满足、只能在真实环境判定的：

- 一次 tag 草稿构建：步骤摘要列出的键与文档一致，清单的扩展行与草稿资产如 §8.2。
- Windows 目标机上带全部扩展的安装与升级；其余平台沿用 PLAN-046 的未验项。
- 目标机上的首启把小原的两个令牌写入凭据库，连接可用。PLAN-043 的目标机待验项不变。

## 10. 风险与未核实项

| 项 | 说明 | 处置 |
|---|---|---|
| 内部入口不鉴别调用方 | 本机用户本来就能读写自己的凭据库，`--deliver-secret` 不构成新的边界，也不放宽既有的边界 | 不在用法里列出；是否保留 `client-secret set\|replace` 另行裁定 |
| 管理员漏写 `engineering` | 新包不带研发套件；已装套件的员工升级时首启停止 | §8.3 的失败是响亮的；§8.2 给出要重现当前结果时应写的列表 |
| 遮盖的副作用 | 暂存步骤按声明的 `sensitivity` 登记遮盖：`secret` 只要非空即登记，`private` 在长度不短于 8 个字符时登记，`public` 不登记。列表只写一个角色且角色名不短于 8 个字符时（`engineering`、`skills-manager`），这个词在其后的作业日志里显示为 `***`，例如目录名 `engineering-plugin` | 只影响日志的可读性，不影响产物；沿用 PLAN-046 的遮盖规则 |
| 独立插件形态 | 终端的插件资产收窄为企业底座，只装插件的终端不再从草稿取研发套件 | 是裁定的直接结果；独立插件形态的去留见 #826、#901 |
| 暂存文件 | 文档在作业期间是一个 `0600` 文件 | 已裁定，与 PLAN-046 §10 相同：保留 `0600` 文件，构建读完即删，作业末尾无论成败都清理（2026-12-15，PLAN-046 §17） |
| 存量 Variable 与 Secret | `HELUO_WITH_ENGINEERING` 等旧条目留在仓库与环境里，不再被读取 | 首次用文档出包成功后按 PLAN-046 §8.3 删除 |

## 11. 证据

以下命令在仓库根目录运行，结果为 2026-12-13 任务分支上的离线结果，零失败。

| 命令 | 结果 |
|---|---|
| `node --test tests/env-contract.test.mjs` | 23 项通过 |
| `node --test tests/build-employee-package.test.mjs` | 47 项通过 |
| `node --test tests/stage-desktop-payload.test.mjs` | 29 项通过 |
| `node --test tests/extract-plugin-assets.test.mjs tests/upload-draft-release.test.mjs tests/verify-draft-release.test.mjs` | 38、45、13 项通过 |
| `node --test tests/build-site-package.test.mjs` | 44 项通过、1 项跳过（只在 Linux 上运行的 DEB 用例，与本文无关） |
| `node --test tests/desktop-shell-contract.test.mjs` | 11 项通过 |
| `node --test packages/forge-core-iam/test/credential-set.test.mjs` | 5 项通过 |
| `node --test --test-name-pattern="secrets delivery" tests/init-enterprise-plugin.test.mjs` | 10 项通过。其中一条在真实的插件 CLI 上核对安装器拼出的命令行，一条核对 `credential set` 被拒绝且不写任何东西 |
| `node scripts/stage-desktop-payload.mjs --with-desktop-extensions` | `BAD_ARGUMENT: unknown argument` |
| `node scripts/env-contract.mjs report` | 列出 54 个声明键、5 个 legacy 键、48 个可携带键与四个角色的登记表，不含任何取值 |
| `pnpm check` | 通过：7861 项，7817 通过、0 失败、44 跳过，约 100 秒 |
| `pnpm check:docs`、`pnpm check:repo`、`pnpm check:changelog`、`git diff --check` | 通过 |

同一工作区连续三次 `pnpm check` 中有一次失败：`tests/iam-cli-registration.test.mjs` 的一条用例在启动器 `--version` 的 5000 毫秒超时处停止，其余两次通过。该文件与它依赖的登记脚本本次没有改动，单独运行三次都通过；这是全量并发下贴近超时的一次抖动，未在本 PR 中修改超时，交由单独 Issue 追踪。

新旧 CLI 的对照在同一台开发机上完成：改动前的 CLI（`5fb4d4d4`）接受 `credential set`，退出 0，凭据库文件被创建；改动后的 CLI 对同一命令行退出 64，用法里没有这个命令，凭据库没有被创建。对照用的是隔离目录与合成值。

回退：整步回退。旧提交读 `HELUO_WITH_ENGINEERING` 并认 `credential set`；回退到旧提交并沿用旧的逐键 Secret 时，旧流程照常工作。

## 12. 补充：小原限定办公网

2026-12-15，#954 合入 `main` 之后，项目负责人决定生产包的取值：「全部进生产包，xiaoyuan 只在办公网生效。experts 只在开发测试网生效。DOP也进包。两网都支持。」（[#993](https://github.com/hrygo/heluo-forge/issues/993)）。专家只在开发测试网现在就支持，把 `common.build.extensionZones.experts` 写成 `dev` 即可；其余两项要改代码，本节记小原一项。

### 12.1 做法

| 项 | 做法 | 理由 |
|---|---|---|
| 登记表 | `xiaoyuan` 改为 `zoneKey: true`，声明多出区域键 `common.build.extensionZones.xiaoyuan` | 与技能管理、专家用同一个机制；不填区域时行为与从前一致，已保存的文档不用改 |
| 必填键按区域算 | `xiaoyuanConfigOf` 接受扩展适用的网络：区域含哪个网络，那个网络的四个键就必填，机器人名列出即必填；区域之外那个网络的键被拒 | 令牌只随包交付，用不到的令牌没有必要随包发到终端 |
| 安装期裁剪 | 区域判定提到各个安装计划之前；小原的交付按清单行的区域裁定，不适用时按包里没有小原处理 | 小原走自己的装配通道，原先不经按区域裁剪。判定提前之后，区域定不下来时停止得更早，停用旧扩展那一步不会先于它发生 |
| 不做运行时禁用 | 办公网以外的终端不安装小原，而不是装上以后在运行时禁用 | 这是「只在办公网生效」最直接的做法；终端装完不换网络是 #776 起的既有前提 |

### 12.2 受影响的路径

- `services/forge-desktop/enterprise-config.mjs`：登记表一行与键的说明。
- `scripts/lib/release-config.mjs`：导出网络的名单 `NETWORKS`。
- `scripts/build-employee-package.mjs`：`xiaoyuanConfigOf` 与 `judgeConfiguration`。
- `scripts/init-enterprise-plugin.mjs`：`extensionAppliesToZone`、区域判定前移、小原交付的裁定。
- `scripts/env-contract.mjs` 与 `docs/contracts/release-config.schema.json`：说明与重新生成的 Schema。
- 文档：规范 §1、§2、§3、§4、§5、§9，机制文档 §7、§8、§9，端到端文档 §3、§5、§8、§9.2，网络区域架构 §4.3、§5.2、§5.4，小原的 README 与设计，发版技能。

### 12.3 边界

- 小原仍只进 Windows x64 的桌面安装包，因为 Pulsar 原生模块只有这一个目标；本项不改变这一点，区域只决定 Windows x64 终端装不装。
- 裁剪只管这一次装不装。终端上此前已经装好并选中的小原，不因新的区域声明被拿掉，与其它扩展一致。
- 区域判定不出来时，安装器要求选择网络或停止，是既有行为。

### 12.4 验证

| 命令 | 结果 |
|---|---|
| `node --test tests/env-contract.test.mjs tests/build-employee-package.test.mjs tests/stage-desktop-payload.test.mjs tests/init-enterprise-plugin.test.mjs services/forge-desktop/test/first-run.test.mjs` | 346 项通过、0 失败，约 13 秒。新增三条：出包按区域算必填键并拒绝区域外的键；安装期按区域裁剪小原，覆盖不适用不装、适用照装、区域未判定即停、未声明区域照装、已装的不动；Windows x64 的暂存副本带着区域声明。登记表里的角色全部列出、小原限办公网、专家限开发测试网时，员工包清单有五行扩展，次序照列表，两个限区的角色各带网络，包里只有办公网的小原连接与令牌，对应 #993 的第一条完成标准 |
| 变异 | 出包脚本去掉按区域的判定、安装器去掉小原的裁剪，对应的新用例各自失败；还原后两个文件的摘要与改动前一致 |
| `node scripts/env-contract.mjs validate <文件>` | 合成取值。四个角色都列、小原限办公网且只写办公网四个键与机器人名的文档通过，49 个可携带键里设了 17 个；多写 `dev` 的键被按键名拒绝；办公网令牌缺失时提示五个键必填 |

尚未满足、只能在真实环境判定的：一次 tag 草稿构建；办公网与开发测试网各一台 Windows x64 目标机上的安装，办公网装小原，开发测试网不装。

## 13. 补充：登记 DOP 工作台

决定同 §12：「DOP也进包。两网都支持。」

### 13.1 做法

| 项 | 做法 | 理由 |
|---|---|---|
| 登记表 | 多一行 `devops-workbench`（`@heluo/forge-plugin-devops-workbench`），`zoneKey: false` | 两个网络都装，与研发套件同类；登记表是唯一要改的地方，出包、暂存、终端资产导出、草稿上传与终检都从它读 |
| 不加「必须同列研发套件」的规则 | 工作台对 `devops`、`gitee` 是可选绑定，只靠企业底座也能运行 | 没有这个依赖就不立这条规则；生产包的取值里两者都在 |
| 不新增配置键 | 地址沿用工作台自己的四层解析，随包的终端落在安装期判定的网络区域入口 | 两个入口 `common.networkZones.dev` 与 `common.networkZones.office` 已经随包交付，工作台没有另一个要填的值 |
| 包本身不改 | 清单、测试入口、补丁层、详情页与图标沿用 | 登记只是让它进包；真实的包经 `buildBundle` 出包并通过核验 |

### 13.2 受影响的路径

- `services/forge-desktop/enterprise-config.mjs`：登记表一行与说明；`docs/contracts/release-config.schema.json` 重新生成。
- `tests/support/employee-package-fixture.mjs`：出包用例的源码夹具多一个包目录。
- 文档：规范 §2、§4，机制文档 §3、§9，端到端文档 §3、§8，网络区域架构 §5.2，DOP 工作台的设计与 README，需求基线的确认事项。

### 13.3 边界

- 工作台仍可单独安装，独立插件形态的去留仍按 #826 待裁定（2026-12-24 状态注记：该「独立 DSH 宿主 App 集成企业插件 TGZ」交付形态已按 [issue #1192](https://github.com/hrygo/heluo-forge/issues/1192) 裁定退役）。随包与单独安装的是同一个包名，安装器按现有规则对齐版本与选择。
- 不限网络：两个网络都装。将来的 EGM（#992）若随包，同样是在登记表加一行，登记表的形状不变。

### 13.4 验证

| 命令 | 结果 |
|---|---|
| `buildBundle` 按包名出真实的包 | 56 个条目，含 `skills/`、`assets/`、`cordis.patch.yml` 与 `locale/`；对底座版本的钉定与出包时给出的一致；`verifyBundle` 通过 |
| `node --test tests/env-contract.test.mjs tests/build-employee-package.test.mjs tests/stage-desktop-payload.test.mjs tests/init-enterprise-plugin.test.mjs services/forge-desktop/test/first-run.test.mjs tests/extract-plugin-assets.test.mjs tests/upload-draft-release.test.mjs tests/verify-draft-release.test.mjs tests/build-site-package.test.mjs tests/desktop-shell-contract.test.mjs` | 498 项，497 项通过、1 项跳过（只在 Linux 上运行的 DEB 用例），0 失败，约 21 秒。列出工作台时员工包清单有它一行，桌面壳盘点到它的归档，四个桌面目标都原样暂存，上传器的清理认得它的 tgz；为它写区域键以 `CONFIG_UNKNOWN_KEY` 被拒 |
| `node scripts/env-contract.mjs validate <文件>` | 合成取值，五个角色都列、小原限办公网、专家限开发测试网的文档通过，49 个可携带键里设了 17 个 |

尚未满足、只能在真实环境判定的：一次 tag 草稿构建，草稿上四个桌面回执都带工作台；两类网络各一台目标机上工作台可打开并取到所在网络的 DOP 入口。
