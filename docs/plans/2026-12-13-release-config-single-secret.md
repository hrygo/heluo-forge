# 发布配置单一 Secret 实施方案

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-PLAN-046 |
| 文档名称 | 发布配置单一 Secret 实施方案 |
| 版本 | V0.10 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 负责 | 项目负责人（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-15 |
| 门禁 | 合入前：草稿 PR 的必需检查通过。首次出包前：管理员把发布配置文档保存为环境 Secret `HELUO_RELEASE_CONFIG`。首次出包后：核对步骤摘要与回执列出的路径，再删除旧的逐键 Secret 与 Variable |

规范正文见 [CI 环境变量与私有配置规范](../engineering/env-and-private-config-conventions.md)（下称规范），本文记录裁定、受影响的路径、步骤、切换与验收。配置在包与终端上的载体不变，见[企业配置声明与读取机制](../architecture/enterprise-config.md)（下称机制文档）与[企业配置单一声明与统一载体实施方案](2026-12-10-enterprise-config-single-source.md)（CORP-DSH-PLAN-043）。

并入同一任务分支的后续变更由[桌面扩展统一通道实施方案](2026-12-13-desktop-extensions-single-lane.md)（CORP-DSH-PLAN-047，[ADR-40](../architecture/platform-architecture.md#14-架构决策记录)）记录：研发套件与小原并入扩展登记表，仓库变量 `HELUO_WITH_ENGINEERING` 由文档的扩展列表里的一项 `engineering` 取代；员工包不再写 `install.desktopExtensions`，列出的扩展由员工包作业各构建一次、随包交付，终端的插件资产只有企业底座。§3 第二项裁定、§4「落点」、§5.3、§5.4、§6、§7.2 第 2 步、§8.2 至 §8.3 与 §9 里涉及研发套件开关、包内扩展声明与小原键的描述是当时的记录；管理员切换以 PLAN-047 §8.2 为准。

> 后续变更（2026-12-16，[#1042](https://github.com/hrygo/heluo-forge/issues/1042)）：扩展列表与区域键离开发布配置文档，改由仓库的构建配置文件 `deploy/build.json` 给出并按插件目录名写，文档与本机 `路径=取值` 文件不再携带它们，ADR-39 的这一项由 [ADR-41](../architecture/platform-architecture.md#14-架构决策记录) 取代。本文各节把扩展列表与区域键当作文档的键、本机文件的键的描述，是当时的记录；管理员首次用新构建出包前，从文档里删掉 `common.build.desktopExtensions` 与 `common.build.extensionZones`，现行规则见[规范 §4.4](../engineering/env-and-private-config-conventions.md#44-仓库的构建配置文件)。

发布配置文档的形状由 §12 与 §13 记录：2026-12-14 项目负责人确认文档按插件分组（[#966](https://github.com/hrygo/heluo-forge/issues/966)），同日又指示往上一级分成 `common` 与 `plugin` 两部分。§3 第一项裁定里的「每个键在文档里占一项」自此指每个键在所属部分的段里占一个路径。§4「暂存」、§5.1、§5.2、§5.3、§6、§8.2、§8.4、§9 与 §10 里以 `HELUO_` 键名描述文档的句子，是文档还平铺时的记录；现状以 §13 与规范 §4.3 为准，§12 记录的是分成两部分之前的那一步。§14 记录插件的段原样传递：小原的办公网在文档与插件配置里自此都叫 `office`，§12.3 与 §13.3 示意里的 `oa` 是那两步的写法。§17 至 §19 记录 2026-12-15 评审后的裁定：暂存文件读完即删（§17），键只以它在文档里的路径为名（§18），文档的形状由类型声明换成 JSON Schema（§19）。§1 至 §16 里以 `HELUO_` 键名指代键、环境来源或本机文件的句子，以及 `types`、`release-config.d.ts` 与逐键的 R7 扫描，都是那之前的记录；现状以 §17 至 §19 与规范为准。

> 编制依据：2026-12-13 在任务分支 `feat/release-config-single-json-secret`（基于 `main` 的 `f5748c8b`）上的实现与核验，核验对象是声明、文档解析、暂存命令、统一构建、桌面暂存、发布工作流与仓库守卫。§3 的三项裁定由项目负责人于 2026-12-13 作出（[#783](https://github.com/hrygo/heluo-forge/issues/783)，[ADR-39](../architecture/platform-architecture.md#14-架构决策记录)）。§8 的环境现状于 2026-12-13 经 GitHub CLI 只读核对，只取名字，不读取值。发布工作流没有带暂存步骤与真实的 Secret 实跑；目标机未验证。
>
> 关联文档：[CI 环境变量与私有配置规范](../engineering/env-and-private-config-conventions.md)、[企业配置声明与读取机制](../architecture/enterprise-config.md)、[企业配置端到端方案](../architecture/enterprise-config-end-to-end.md)、[安装期网络区域判定与消费机制](../architecture/network-zone.md)、[桌面安装包与员工包制作方案](2026-11-19-desktop-bundle-packaging.md)、[DSH 插件高阶规范](../engineering/dsh-plugin-conventions.md)。

## 1. 交付目标

**发布配置的全部取值在环境里的一个 Secret 里，是一份 JSON 文档；新增一个键只改声明；桌面扩展是否随包、适用哪个网络由同一份文档决定。**

| 交付内容 | 状态 | 步骤 |
|---|---|---|
| 声明并入扩展开关与扩展登记表；文档的解析、骨架与逐类拒绝 | 已实现，离线验证；草稿 PR 待审 | 1 |
| 暂存命令与构建的文档入口；构建自身的输入只从文档读取 | 已实现，离线验证；草稿 PR 待审 | 2 |
| 工作流改为一个映射行与暂存、构建两步；守卫改为核对这一个入口 | 已实现，离线验证；草稿 PR 待审；工作流未实跑 | 3 |
| 管理员保存 Secret；首次出包后删除旧的逐键 Secret 与 Variable | 未做，由管理员在 GitHub 上操作 | 4 |

范围是统一构建取值的方式，以及员工包里对随包桌面扩展的声明。

不在范围：

- 评审与模型工作流各自的 Secret（`OCR_*`、`OPENAI_API_KEY` 等）。并入会让那些工作流读到 IAM 客户端密钥。
- 运行期的读取。统一配置文件、密钥清单、底座对象与凭据库都不因本文改动；变的只有统一配置文件 `install` 段多出扩展开关一项。
- 随公版交付的独立制包器与本机 `路径=取值` 文件的去留（[#901](https://github.com/hrygo/heluo-forge/issues/901)）。本机文件与环境来源两个入口保留给本地演练与用例。

## 2. 基线差距

| 编号 | 差距 | 后果 |
|---|---|---|
| G-A | 取值逐键保存，工作流用一段由声明生成的映射块逐键映射到构建步骤 | 环境里有多少个键、各自属于谁不直观；新增一个键要改声明、重新生成映射块、再过同步检查三处 |
| G-B | 桌面扩展是否启用、适用哪个网络写在仓库的工程文件 `services/forge-desktop/desktop-extensions.json` 里 | 这是企业的取值，却由仓库决定；每个企业拿到同一份开关，要改只能改仓库 |
| G-C | 统一构建自己的两个输入走仓库 Variable | Variable 是明文，有仓库读权限的协作者都能读到，日志里也不遮盖 |
| G-D | 环境里留着两条旧 JSON 形态的 Secret，仓库里留着同名的两条明文 Variable；工作流已不读它们 | 没人能说清哪些还在用；明文 Variable 里若有真实令牌，任何协作者都看得到 |

## 3. 裁定记录

| 日期 | 裁定 | 裁定人 | 适用范围 |
|---|---|---|---|
| 2026-12-13 | 取值入口是环境里的一个大 Secret，取值是一份 JSON 文档，每个键在文档里占一项 | 项目负责人 | `release-bundle` 工作流与统一构建的取值 |
| 2026-12-13 | 并入文档的「是否开启 / office·dev」配置指桌面扩展开关 | 项目负责人 | 随员工包交付的桌面扩展是否启用、适用哪个网络 |
| 2026-12-13 | 一步到位：文档与扩展开关两部分在同一个变更里实施 | 项目负责人 | 本文步骤 1 至 3 |
| 2026-12-14 | 发布配置文档按插件分组：段名用插件的角色名，不属于插件的取值各占一段；保留显式的扩展列表；文档来源的报错用文档里的路径（[#966](https://github.com/hrygo/heluo-forge/issues/966)，§12） | 项目负责人 | 发布配置文档、读取它的命令与构建入口 |
| 2026-12-14 | 发布配置文档再提升一个层级：通用的放在 `common` 里，其他配置放在 `plugin` 里（[#966](https://github.com/hrygo/heluo-forge/issues/966)，§13） | 项目负责人 | 发布配置文档、读取它的命令与构建入口 |
| 2026-12-15 | 暂存步骤写 `0600` 文件，构建读完即删，作业末尾无论成败都清理，构建的子进程环境里没有任何取值；2026-11-24 的口径改写为这一条（§17） | 项目负责人 | `release-bundle` 工作流的员工包作业 |
| 2026-12-15 | 保持单一 Secret，不分层；PR #954 不拆分；`credential set` 保持删除（#956）；带这些改动的实跑放在合入之后（§17） | 项目负责人 | PR #954 的范围与首次出包 |
| 2026-12-15 | 声明与读取改成按路径，去掉 `HELUO_` 键名，并入本 PR，合入前做完（§18） | 项目负责人 | 声明、键记录、读取方与本地演练入口 |
| 2026-12-15 | 文档形状的载体由 TypeScript 类型声明换成 JSON Schema：由声明生成 `release-config.schema.json`，管理员在 JSON 文件里写 `$schema` 即得补全与校验，`types` 子命令换成 `schema`（§19） | 项目负责人 | `env-contract.mjs`、入库的契约文件与相关文档 |

裁定之内的实现选择由 Agent 作出，列出供审阅：

| 选择 | 理由 |
|---|---|
| 工作流在构建之前加一个暂存步骤，构建不直接读 Secret | 构建原有的环境入口要求每个键是一个环境变量，把整份文档交给它就得在脚本里展开。暂存步骤单独一个进程读 Secret，校验后写成 `0600` 文件；构建步骤的环境里没有配置取值。这一项改变了 2026-11-24 确认的「配置值只存在于构建进程内存」口径；项目负责人 2026-12-15 确认保留文件并裁定读完即删（§17） |
| 暂存步骤为每个不短于 8 个字符的取值登记遮盖 | runner 只遮盖 Secret 的整串取值。单独印出的一个键的取值不会被遮盖；过短的取值登记为遮盖会把 `true` 这样的词从之后每一行日志里划掉 |
| 文档只携带声明里 `ci` 为真的 49 个键，其余写入即拒绝 | Gitee、Nacos 与 `HELUO_IAM_CLIENT_SECRET_FILE` 不进员工构建。拒绝并点名比悄悄忽略好定位，也不给人“文档什么都能放”的印象 |
| 以文档为来源时，构建拒绝再收到许可、研发套件与伴随包源三个选项 | 两处都能给，就说不清哪处算数 |
| 扩展的角色与包名作为登记表并入声明，不再留单独的文件 | 角色与包名的对应不是取值；声明本来就是键的唯一来源 |
| 环境来源（`--config-from-env`）与本机文件（`--config`）保留 | 本地演练与既有用例在用；去留随 #901 |
| 文档平铺，键名沿用逐键 Secret 时的 `HELUO_<模块>_<键>`（2026-12-13 的选择，2026-12-14 由下一组选择取代） | 三个入口解析成同一种键记录，后面的规则只写一遍；没有把「平铺还是按插件分组」作为选择提交裁决，是当时的遗漏 |
| 只换文档的形状：解析把分组文档展开成原有的键记录，下游的读取、校验与拼装不动（2026-12-14，§12） | 出包脚本、独立制包器、发布终检、站点包与草稿上传都不用改；运行时的字段名与凭据引用名不变 |
| 段名与路径在声明里给出：命名空间可写 `section`，键可写 `path`，缺省分别是命名空间名与 `field` | 声明本来就是键的唯一来源；多数键的路径就是它填的字段，不用另写 |
| 暂存写出的文件与 Secret 是同一种形状（2026-12-14，§12） | 全程只有一种格式；构建读回时用同一个解析器 |
| 文档来源的报错在读取入口把键名换成路径（2026-12-14，§12） | 各读取函数是为环境入口写的，报错点键名。只在一个入口转换，环境与本机文件来源的报错不变 |
| 部分由声明给出：命名空间写 `under`，取值 `common` 或 `plugin`；文档只有这两部分，`common` 写在前（2026-12-14，§13） | 声明本来就是文档位置的唯一来源；不按包名推断哪个命名空间属于插件 |
| 段放在另一个部分之下，或按上一版的写法直接放在顶层，都按未知拒绝，并指出它所在的部分（2026-12-14，§13） | 上一版的文档没有保存过，不做兼容；报错指出位置，照着改一次就对 |
| 声明以键在段里的路径为属性名，没有 `path`；`field` 只在落点不是键自己的路径时写（2026-12-15，§18） | 一个名字只写一处；多数键的路径就是它填的字段 |
| `--config-from-env` 读 `HELUO_RELEASE_CONFIG` 变量里的整份文档，不再逐键读环境（2026-12-15，§18） | 没有逐键的环境变量可读；读的与暂存步骤交给构建的相同 |
| 员工构建只把 IAM 的键交给制包器判定（2026-12-15，§18） | 制包器只为 IAM 与 Gitee 写，其余键各有读取函数。顺带修掉带小原键的本机文件被拒绝的缺陷 |
| R7 改为报出读取 `HELUO_RELEASE_CONFIG` 的运行时源码，不再逐键扫描（2026-12-15，§18） | 没有逐键的名字可扫；文档只有一个入口，读它就是违规 |
| JSON Schema 用 2020-12 方言，只有部分与段是 `$defs`，分组写在它所在的位置（2026-12-15，§19） | 当前标准；一个段读起来像它描述的 JSON |
| 解析器接受顶层 `$schema`，不读它（2026-12-15，§19） | 它是管理员工具的指针，不是配置 |
| Schema 不写取决于别的键的规则（2026-12-15，§19） | 这些规则在出包校验里只有一份，写进 schema 就成了两处 |

## 4. 目标链路

| 步骤 | 做法 |
|---|---|
| 声明 | 全部键与扩展登记表在 `services/forge-desktop/enterprise-config.mjs`；文档可携带的键、文档骨架与清单报告从它派生 |
| 录入 | 管理员用 `template` 生成骨架，对照 `report` 填写，`validate` 核对后保存为环境 Secret `HELUO_RELEASE_CONFIG` |
| 映射 | 员工包作业的暂存步骤映射这一个 Secret，全工作流共一行 |
| 暂存 | `node scripts/env-contract.mjs stage --output "$RUNNER_TEMP/release-config.json"`：解析文档，用构建自己的规则校验，为每个取值登记遮盖，写出 `0600` 文件，把键名表写进步骤摘要 |
| 构建 | `node scripts/build-employee-package.mjs --config-json "$RUNNER_TEMP/release-config.json"`；许可、研发套件与伴随包源也从文档读取 |
| 落点 | 与 [PLAN-043](2026-12-10-enterprise-config-single-source.md) 相同，另加一项：启用的桌面扩展写进统一配置文件的 `install.desktopExtensions`，桌面作业照它暂存 |

## 5. 文件与接口

### 5.1 发布配置文档

一个 JSON 对象，只有一层；键是发布配置键名，值是字符串。可选键不写或留空即未配置。拒绝规则、骨架与清单报告见规范 §4.3 与 §5.1。

文档里与桌面扩展有关的三项：

```json
{
  "HELUO_DESKTOP_EXTENSIONS": "skills-manager, experts",
  "HELUO_DESKTOP_EXTENSION_SKILLS_MANAGER_ZONES": "",
  "HELUO_DESKTOP_EXTENSION_EXPERTS_ZONES": "office"
}
```

上例表示两个扩展都随包，技能管理器两个网络通用，专家只在办公网运行。区域键留空与不写相同。

### 5.2 命令

`node scripts/env-contract.mjs` 的四个子命令，都不输出取值：

| 子命令 | 给谁用 | 做什么 |
|---|---|---|
| `report [--json]` | 管理员录入、实现者改声明 | 列出每个键的名称、类别、是否必填、文档是否携带与说明，末尾是扩展登记表 |
| `template [--required]` | 管理员录入 | 输出文档骨架：每个可携带的键一行，必填的三个键标 `<required>` |
| `validate <file>` | 管理员保存前 | 用构建自己的规则核对一份文档，只输出键的数量与被拒绝的键名 |
| `stage --output <file>` | 发布工作流 | 从环境读 Secret，校验、登记遮盖并写出文件；只在工作流里用 |

原有的 `write` 与 `check-sync` 随映射块一起删除。

### 5.3 构建入口

统一构建的配置来源三选一：`--config <file>`、`--config-from-env`、`--config-json <file>`。工作流用第三种。以它为来源时：

- 文件须是 `0600` 的常规文件，规则与 `--config <file>` 相同。
- 许可、研发套件与伴随包源取自文档的 `HELUO_PUBLIC_LICENSE`、`HELUO_WITH_ENGINEERING`、`HELUO_COMPANION_NPM_REGISTRY`，再以 `--license`、`--with-engineering`、`--companions-npm-registry` 给出即拒绝。`--companions-from <dir>` 是交接路径，不是取值，照常可用。
- 三个来源写出的包相同：`tests/build-employee-package.test.mjs` 用同一份配置分别出包，核对统一配置文件逐字节相同、密钥条目相同。

### 5.4 员工包里的扩展声明

统一构建把启用的扩展写进员工包根 `enterprise-config.json` 的 `install.desktopExtensions`：一项一个扩展，只有 `role` 与可选的 `networkZones`。没有启用任何扩展时没有这一项，员工包清单的 `configKeys` 里也没有 `desktopExtensions`。契约与安装期的裁剪见[安装期网络区域判定与消费机制 §5.2](../architecture/network-zone.md)。

## 6. 受影响的路径与行为变化

| 路径 | 变化 |
|---|---|
| `services/forge-desktop/enterprise-config.mjs` | 声明并入扩展登记表与三个扩展键；去掉 `channel` 与 `job` 两个属性；`ci` 的含义改为“是否接受它从文档给出” |
| `services/forge-desktop/desktop-extensions.json` | 删除 |
| `scripts/lib/release-config.mjs` | 新增文档解析、扩展开关的读取与包内声明的校验；删除映射块的生成与比对 |
| `scripts/lib/release-workflow.mjs` | 删除 |
| `scripts/env-contract.mjs` | 重写为 `report`、`template`、`validate`、`stage` |
| `scripts/build-employee-package.mjs` | 新增 `--config-json`；构建自身的输入取自文档；扩展开关写进统一配置文件；桌面暂存改读包内声明 |
| `scripts/lib/repo-rules.mjs` | 对发布工作流的检查从“映射块与声明一致”改为“配置只有一个入口” |
| `.github/workflows/release-bundle.yml` | 员工包作业的映射块与脚本里的参数拼接换成暂存步骤与 `--config-json` |
| `tests/env-contract.test.mjs` 等六个用例文件 | 随契约改写，新增等价、拒绝与不泄露用例 |
| 规范、机制文档、端到端方案、网络区域机制与本文 | 按 ADR-39 改写 |

使用上的变化：

- 发版前必须先保存 Secret `HELUO_RELEASE_CONFIG`。没有它，暂存步骤以 `CONFIG_UNREADABLE` 失败，不产出任何制品。
- 员工包不再默认带技能管理器扩展。原来的工程文件对每个企业都启用它；现在由文档决定，要继续随包须在文档里写 `"HELUO_DESKTOP_EXTENSIONS": "skills-manager"`。
- 环境里逐键保存的 Secret 与仓库 Variable 不再被读取，留着也不生效。
- 新增一个键只改声明，然后运行 `node scripts/env-contract.mjs report` 核对；工作流与守卫都不用改。

## 7. 步骤

### 7.1 步骤 1 至 3：实现

三步在同一个变更里完成，各有离线用例：

| 步骤 | 做了什么 | 怎么验证 |
|---|---|---|
| 1 声明与文档 | 扩展登记表与三个扩展键并入声明；`releaseConfigFromJsonText` 解析文档并逐类拒绝；`env-contract.mjs` 改为四个子命令 | `tests/env-contract.test.mjs`：声明的自检、文档的形状与每一类拒绝、坏 JSON 只报位置、命令的输出不含取值 |
| 2 构建与暂存 | `--config-json` 入口；构建自身的输入取自文档；扩展开关写进统一配置文件；`stage` 读 Secret、登记遮盖、写文件 | `tests/build-employee-package.test.mjs`：三个来源出包等价、输入只来自文档、开关与区域的每一种坏取值在第一次构建之前被拒绝；`tests/env-contract.test.mjs` 的暂存用例 |
| 3 工作流与守卫 | 工作流改为暂存与构建两步；守卫改为核对这一个入口 | `tests/check-repo.test.mjs` 对真实工作流的每一种偏离做变异；`node scripts/check-repo.mjs` 对真实仓库通过 |

实现中发现并修正的一处缺陷：统一构建最初把扩展开关包成一层数组对象写进统一配置文件，而桌面暂存按数组读取，两步的形状不一致，各自的单测都通过，串起来才失败。修正为同一种形状，并补了一条从出包到桌面暂存的贯穿用例；该用例在未修的形状下失败、修正后通过（§11）。

### 7.2 步骤 4：管理员切换

这一步在 GitHub 上操作，仓库里没有对应的改动。顺序如下，每一步完成再做下一步：

1. 在仓库根目录运行 `node scripts/env-contract.mjs template > <仓库外的文件>`，权限设为 `0600`。
2. 对照 `node scripts/env-contract.mjs report` 填写。要重现当前的发版结果，文档至少写出 §8.2 列出的键。
3. 运行 `node scripts/env-contract.mjs validate <文件>`，确认输出 `none refused`。
4. 运行 `gh secret set HELUO_RELEASE_CONFIG --env release-bundle -R <仓库> < <文件>`。
5. 把文档移到长期保存的位置。Secret 保存后读不回，之后的改动都在这份副本上做。
6. 推送一个版本标签，或手动触发一次发布，确认员工包作业的步骤摘要列出的键与文档一致，草稿资产齐全。
7. 确认不再回退到逐键 Secret 之后，删除 §8.3 列出的旧 Secret 与 Variable。

## 8. 切换与运维

### 8.1 生效时点

环境里的文档在下一次出包时生效。删除旧的逐键 Secret 与 Variable 不影响新流程；在那之前回退到旧提交，旧流程仍能读到它们。

### 8.2 文档至少要写的键

环境里现在有 19 个环境 Secret：17 个是逐键保存的配置，2 个是旧 JSON 形态（§8.3）。逐键保存的 17 个，加上仓库 Variable 里的两个构建输入与扩展开关，是重现当前发版结果所需的键。下表按旧 Secret 的名字列出；写进文档时各放在自己的段与路径上，对照 `report`（§12.3）：

| 来源 | 键 |
|---|---|
| 环境里的逐键 Secret，照原值写入 | `HELUO_IAM_AUTH_MODE`、`HELUO_IAM_DISCOVERY_URL`、`HELUO_IAM_CLIENT_ID`、`HELUO_IAM_SCOPES`、`HELUO_IAM_CALLBACK_PORT`、`HELUO_IAM_CALLBACK_ADDRESS`、`HELUO_IAM_CLIENT_AUTH_METHOD`、`HELUO_IAM_CLIENT_SECRET_REF`、`HELUO_IAM_CLIENT_SECRET`、`HELUO_IAM_ALLOW_INSECURE_HTTP`、`HELUO_IAM_MANAGED_MODELS_BASE_URL`、`HELUO_IAM_DEFAULT_PROVIDER`、`HELUO_NETWORK_ZONE_DEV_DOP`、`HELUO_NETWORK_ZONE_OFFICE_DOP`、`HELUO_DESKTOP_UPDATE_URL`、`HELUO_DESKTOP_UPDATE_CHANNEL`、`HELUO_DESKTOP_UPDATE_ALLOW_INSECURE_HTTP` |
| 仓库 Variable，照原值写入 | `HELUO_PUBLIC_LICENSE`、`HELUO_WITH_ENGINEERING` |
| 新增，延续当前行为 | `HELUO_DESKTOP_EXTENSIONS` 写 `skills-manager` |

Secret 的取值读不回：写入文档前，管理员要先从各自的来源重新取得这 17 个取值。清单里其余的键按需填写，不填即未配置。

### 8.3 首次出包成功后删除的旧条目

| 位置 | 名字 | 说明 |
|---|---|---|
| 环境 `release-bundle` 的 Secret | §8.2 第一行的 17 个 | 已由文档取代 |
| 环境 `release-bundle` 的 Secret | `HELUO_XIAOYUAN_DEV_CONFIG`、`HELUO_XIAOYUAN_OA_CONFIG` | 旧的 JSON 形态，工作流早已不读 |
| 仓库 Variable | `HELUO_PUBLIC_LICENSE`、`HELUO_WITH_ENGINEERING` | 已由文档取代 |
| 仓库 Variable | `HELUO_XIAOYUAN_DEV_CONFIG`、`HELUO_XIAOYUAN_OA_CONFIG` | 明文，工作流早已不读；里面若有真实的令牌，先轮换再删除 |

评审与模型工作流的 Secret 与 Variable（`OCR_*`、`OPENAI_API_KEY`、`PR_AGENT_*` 等）不在其列，保持原样。

### 8.4 之后的日常

- 新增或改一个键：在文档副本上改，`validate` 核对，重新 `gh secret set`。
- 忘记文档里写了什么：Secret 读不回。步骤摘要列出每次出包用到的键名，`report` 列出全部键与说明。
- 轮换一个密钥：在文档副本上改那一项，重新保存。其余取值原样保留。

## 9. 验收

每条对应一个可判定的断言，都有离线用例（§11）。

- 工作流多映射一个 Secret（声明过的或没有的）、读取一个 Variable、把 Secret 展开进脚本、在映射 Secret 的步骤里运行构建，或让构建读环境与自带的文件，`check:repo` 失败并指出文件与行。真实工作流通过检查。
- 暂存步骤在没有 Secret、文档被拒绝或文档不是合法 JSON 时不写出文件，输出里没有任何取值。
- 文档里出现声明之外的键、文档不能携带的键、非字符串或带换行的取值，解析停止并点名键名；文档不是合法 JSON 时只报行列位置。
- 暂存步骤为每个不短于 8 个字符的取值登记遮盖，过短的不登记；写出的文件权限是 `0600`，已有的文件不被覆盖；步骤摘要只有键名。
- 同一份配置经文档、本机文件与环境出包，统一配置文件逐字节相同，密钥条目相同，构建被要求的许可相同。
- 以文档为来源时，许可、研发套件与伴随包源取自文档；再以选项给出即拒绝；文档没给许可即失败。
- 桌面扩展开关与区域键写进统一配置文件的 `install.desktopExtensions`，次序同文档；四个桌面目标照它暂存，包没有声明时不暂存；每一种坏取值在第一次构建之前被拒绝。
- 包内声明带了别的字段、角色没有登记或区域不合法时，桌面暂存以 `DESKTOP_CONFIG_INVALID` 停止。
- 声明里出现重名的键、没有引用的密钥、没有说明的键、所属插件不接受的字段，或登记表的角色、包名、区域键不成形时，声明加载失败并点名。
- Nacos 的 5 个键与 Gitee 的 5 个键写入文档即被拒绝，工作流里不出现任何一个键名。

尚未满足、只能在真实环境判定的：

- 员工包作业在真实的 Secret 上跑通，步骤摘要列出的键与文档一致。
- 三平台安装包与目标机的安装、首启沿用 [PLAN-043](2026-12-10-enterprise-config-single-source.md) 的未验项，本文不新增。

## 10. 风险与未核实项

| 项 | 说明 | 应对 |
|---|---|---|
| 暂存文件与「不落临时文件」的口径 | 已裁定，见 §17 第一项：项目负责人 2026-12-15 确认保留 `0600` 文件并读完即删，2026-11-24 的口径改写为这一条 | 构建带 `--remove-config-json`，读完暂存文件即删，文档被拒时同样已删；作业的最后一步 `if: always()` 再删一次。构建步骤及其子进程的环境里没有任何配置取值。文件不进制品与 artifact |
| 工作流未实跑 | 暂存步骤、遮盖、`--config-json` 与读完即删只有离线用例；GitHub runner 上对多行 Secret 的传递未实测。项目负责人 2026-12-15 裁定合入后再跑（§17） | 步骤 4 的第一次出包就是实测；失败在暂存步骤，不产出任何制品 |
| 技能管理器不再默认随包 | 仓库原来替每个企业启用了它。文档不写 `HELUO_DESKTOP_EXTENSIONS`，员工包与桌面安装包就不带它 | §8.2 把它列为必写项；步骤摘要会显示这个键有没有给 |
| 取值读不回 | 从逐键 Secret 变成一份文档，管理员仍拿不回已保存的取值，改动只能整份覆盖 | 在仓库外保存文档副本；重录前确认 17 个取值的来源仍在 |
| 明文 Variable 可能带过真实令牌 | `HELUO_XIAOYUAN_DEV_CONFIG` 与 `HELUO_XIAOYUAN_OA_CONFIG` 是明文，只核对了名字，没有读取值 | 由项目负责人判断是否轮换其中的令牌，再删除 |
| 过短的取值没有遮盖 | 不短于 8 个字符才有遮盖；更短的取值若被某个步骤印出来，日志里看得到 | 工作流与构建都不输出取值，报错只点名键名；这是兜底之外的兜底，不作为保护手段 |
| 旧条目与新文档不一致 | 删除旧 Secret 之前，环境里同时存在两套取值 | 只有一套被读取。回退到旧提交之前不要删除（§8.1） |
| 本机配置文件的旧写法不再被接受（§18） | 演练用的 `HELUO_*` 写法的文件、技能管理器独立制包的专用配置文件要改成路径写法 | 报错提示写法（`CONFIG_INVALID`）。这些文件只在本地演练与独立制包里用，不在 CI 上 |
| JSON Schema 没有与真实的编辑器核对（§19） | 补全与标注只以生成器用到的关键字在用例里核对；只支持 draft-07 的工具不认 `$defs` | 管理员录入前在自己的编辑器里用骨架试一次；编辑器不认时 `validate` 仍判取值 |
| `$schema` 的取法没有经项目负责人确认（§19） | 仓库不公开时编辑器取不到远端的 schema；现在写的是文档旁边的相对路径 | Agent 的判断，列入待确认 |

## 11. 证据

均在仓库根目录执行，Node 版本取自 `.node-version`。

| 命令 | 结果 |
|---|---|
| `node --test tests/env-contract.test.mjs tests/check-repo.test.mjs tests/build-employee-package.test.mjs tests/stage-desktop-payload.test.mjs tests/employee-skills-boundary.test.mjs tests/stage-primary-runtime.test.mjs` | 164 个用例全部通过，约 8 秒 |
| `node --test --test-name-pattern="optional desktop extensions are staged on demand" tests/build-employee-package.test.mjs`，在隔离副本里把写入形状改回未修的样子 | 未修的形状下该用例失败（`install.desktopExtensions must be a non-empty array`），修正后通过 |
| `node scripts/check-repo.mjs` | `repo: ok` |
| `node scripts/check-docs.mjs` | `docs: ok`，310 个文件、3011 个本地链接、650 个锚点 |
| `pnpm check:changelog` | `changelog: ok` |
| `pnpm check` | 退出码 0。静态检查（文档、仓库、技能、包体、版本）全部通过；单元测试 7856 个，7812 通过，0 失败，44 个按环境跳过（本机没有目标 DSH，或只在 Windows、Linux 上运行）；共约 1 分 31 秒 |
| `git diff --check`、`git diff --cached --check` | 没有空白符错误 |
| GitHub 环境现状 | `gh secret list --env release-bundle`、`gh secret list`、`gh variable list` 只取名字：环境 Secret 19 个，仓库 Secret 6 个，仓库 Variable 10 个 |

未做的事：没有触发发布工作流，没有写入或删除任何 Secret 与 Variable，没有读取任何取值，没有在目标机安装。

## 12. 文档按插件分组

> 本节记录分成两部分之前的那一步，写于 2026-12-14。同日文档又往上一级分成 `common` 与 `plugin` 两部分，见 §13；本节写出的路径现状一律以 `plugin.` 或 `common.` 为前缀。

2026-12-14 的变更，记录裁定、做法、受影响的路径、验收与证据。规范正文见规范 §2.2、§3.2、§4.1 与 §4.3。

### 12.1 起因

文档平铺是从逐键 Secret 沿用下来的：一个键一个标量，文档是这些键名的信封。声明按命名空间组织并写明所属的包，员工包里的统一配置文件也是 `config.<命名空间>`，插件读 `forgeEnterpriseBase.<命名空间>`，只有 Secret 这份文档是平铺的。一个插件的配置和别的插件混在一起，看不出谁是谁的，也不跟插件自己的字段名对应。§3 第一项裁定说到「每个键在文档里占一项」，「平铺还是按插件分组」没有作为选择提交裁决，是当时的遗漏。

### 12.2 裁定

项目负责人于 2026-12-14 确认（[#966](https://github.com/hrygo/heluo-forge/issues/966)），适用范围是 `HELUO_RELEASE_CONFIG` 文档与读取它的命令、构建入口：

1. 段名用插件的角色名（`iam`、`xiaoyuan`、`skills-manager` 等）。不属于插件的取值各占一段：出包自己的输入 `build`、桌面壳的设置 `desktop`、两个网络判定入口 `networkZones`。
2. 保留显式的扩展列表 `build.desktopExtensions`，不改成「写了某个插件的段就算带」。登记了却没有启用时要有提示，是 ADR-40 的裁定。
3. 文档来源的报错与摘要用文档里的路径。`HELUO_` 键名留给环境变量与本机 `KEY=VALUE` 文件这两个本地演练入口。

### 12.3 做法

文档是一个 JSON 对象，一个命名空间一段，段里每个键在它的路径上，取值是字符串。示意如下，取值都是占位：

```json
{
  "iam": { "authMode": "confidential", "clientId": "svc-ci", "discoveryUrl": "https://iam.corp.example", "clientSecret": "<仓库外填写>" },
  "xiaoyuan": {
    "botName": "<仓库外填写>",
    "dev": { "apiBaseUrl": "https://dev.corp.example", "pulsarToken": "<仓库外填写>" },
    "oa": { "apiBaseUrl": "https://oa.corp.example", "pulsarToken": "<仓库外填写>" }
  },
  "desktop": { "feedUrl": "https://update.corp.example/feed/", "channel": "stable" },
  "networkZones": { "dev": "http://devops.corp.example", "office": "http://devopsbg.corp.example" },
  "build": { "publicLicense": "<仓库外填写>", "desktopExtensions": "engineering, xiaoyuan" }
}
```

- 位置由声明给出：命名空间可写 `section`，键可写 `path`，缺省分别是命名空间名与 `field`。现在 7 个命名空间各有一段，5 个段携带取值；`gitee` 与 `nacos` 两段文档不携带，写入即拒绝并说明原因。
- 解析把分组文档展开成原有的键记录，按声明次序。读取、校验与拼装不变：同一组取值经文档、本机文件与环境出包，写出同一个包。
- `template` 输出分组骨架；`report` 按段列出路径、类别、是否必填与说明，另列本地演练用的键名；`validate` 与 `stage` 按路径报错；步骤摘要按段列出路径。
- 暂存写出的文件与 Secret 同形。构建读回时，文档来源的报错在读取入口把键名换成路径。
- 运行时不变：插件读到的字段名与凭据引用名都不变。
- CI 不需要迁移：`HELUO_RELEASE_CONFIG` 尚未保存，没有已录入的文档要重写。

### 12.4 受影响的路径

| 路径 | 变化 |
|---|---|
| `services/forge-desktop/enterprise-config.mjs` | 命名空间支持 `section`，键支持 `path`；网络区域入口所在的段叫 `networkZones`；出包自己的 5 个键、IAM 客户端密钥及其文件变体、两个网络判定入口写明路径；说明里提到别的键时写它的路径 |
| `scripts/lib/release-config.mjs` | 声明自检增加文档位置的四项；新增文档的段与路径、渲染、把键名换成路径的函数；`releaseConfigFromJsonText` 改为读分组文档，按路径拒绝 |
| `scripts/env-contract.mjs` | `report`、`template`、`validate`、`stage` 按段与路径工作；`--json` 的结构化结果增加 `sections`，每个键带 `path`，schema 升为 `heluo-release-config-contract/2` |
| `scripts/build-employee-package.mjs` | 读取入口把文档来源的报错换成路径；两条提示改用路径或中性的说法 |
| `tests/env-contract.test.mjs`、`tests/build-employee-package.test.mjs`、`tests/employee-skills-boundary.test.mjs` | 用例改用分组文档；新增形状、往返渲染、路径报错与平铺文档整体拒绝的断言 |
| 规范、ADR-39 与 ADR-40、端到端方案、机制文档、网络区域机制、研发套件与小原的设计、小原 README、插件规范、工程约定、`AGENTS.md` §3、`deploy/README.md`、CHANGELOG 与制包技能 | 按 §12.3 改写现状描述；端到端方案与机制文档里自 #955 起过时的键数一并改正 |
| PLAN-026、PLAN-047 | 各加一条 2026-12-14 的口径变化；PLAN-047 §8.2 的切换表按文档里的写法更新 |
| 接入技能 `add-forge-plugin` 及其例子（[#958](https://github.com/hrygo/heluo-forge/pull/958)） | 在叠放的分支上随本次改动更新 |

### 12.5 验收

- 手写的分组文档解析成预期的键记录，按声明次序；空白取值不算设置；同一记录渲染回文档时与原文一致。
- 同一组取值经文档、本机文件与环境出包，写出同一个包。
- 未知的段、未知的路径、不能携带的键、非字符串取值、不是对象的段与分组，都按路径点名拒绝，不回显取值；平铺的旧文档作为未知段整体拒绝。
- 文档来源的报错与步骤摘要只有路径，没有 `HELUO_` 键名。
- 暂存写出的文件与 Secret 同形，权限 `0600`，逐个取值登记遮盖。
- 声明里文档可携带的键没有位置、两个键占同一路径、一个路径同时是取值和分组、两个命名空间共用段名时，加载失败并点名。

### 12.6 证据

均在仓库根目录执行，Node 版本取自 `.node-version`。

| 命令 | 结果 |
|---|---|
| `node --test tests/env-contract.test.mjs` | 23 个用例全部通过 |
| `node --test tests/employee-skills-boundary.test.mjs tests/check-repo.test.mjs tests/upload-draft-release.test.mjs` | 74 个用例全部通过 |
| 变异：旧形态的 Nacos 键在段里被标成可携带 | 契约与边界用例失败 7 个，恢复后通过 |
| 变异：非字符串取值放行 | 失败 1 个，恢复后通过 |
| 变异：未知的段被忽略 | 失败 2 个，恢复后通过 |
| 变异：读取入口不把键名换成路径 | 契约与出包用例失败 4 个，恢复后通过 |
| 变异：暂存写回平铺的键记录 | 失败 1 个，恢复后通过 |
| 变异：骨架不分段 | 失败 1 个，恢复后通过 |
| `node scripts/check-skills.mjs`、`pnpm -s check:docs`、`pnpm -s check:repo`、`pnpm -s check:changelog`、`git diff --check` | 全部通过 |
| `pnpm check` | 通过：静态检查全部通过；单元测试 7862 个，7818 通过，0 失败，44 个按环境跳过，约 97 秒。跑完之后只补写了本表的后两行，补写后重跑 `check:docs`、`check:repo` 与 `git diff --check` |

六项变异各改坏一处实现，跑对应用例，再原样恢复并核对文件的 SHA-256。

未做的事：没有触发发布工作流，没有写入或删除任何 Secret 与 Variable，没有读取任何取值。

### 12.7 风险与回退

| 项 | 说明 | 应对 |
|---|---|---|
| 一个取值有两个名字 | 文档里是路径（`xiaoyuan.dev.apiBaseUrl`），环境变量与本机文件里是键名（`HELUO_XIAOYUAN_DEV_API_BASE_URL`） | 面向管理员的输出都用路径；`report` 另列键名，供本地演练对照。两个本地入口的去留随 #901 |
| 工作流仍未实跑 | 暂存步骤读分组文档、构建读回同形的文件，都只有离线用例 | §7.2 第 6 步的第一次出包就是实测 |
| 与 `main` 的合并冲突 | 本分支与 `main`（#831 合入后）在 9 个文件上冲突，本次改动落在其中 4 个文件上：`scripts/build-employee-package.mjs`、ARCH-001、小原设计与 PLAN-026 | 已解决：2026-12-15 更新基线时由 Agent 处理，见 §16 |
| 文档的版本号 | `main` 上 ARCH-001 已是 V4.0.0、PLAN-026 已是 V0.13.2，高于本分支的 V3.16.0 与 V0.12.16 | 更新基线时取两边较高的版本号，再按改动递增；取值见 §16.2 |

回退：整步回退。文档还没有保存过，回退不需要迁移。

## 13. 文档分 common 与 plugin 两部分

2026-12-14 的变更，紧接 §12，记录裁定、做法、受影响的路径、验收与证据。规范正文见规范 §1.1、§2.2、§3.2、§4.1 与 §4.3。

### 13.1 起因

§12 把文档按插件分段之后，各段并排放在顶层：属于插件的（`iam`、`xiaoyuan`）与不属于任何插件的（`build`、`desktop`、`networkZones`）在同一层，哪些取值不属于插件要看说明才知道。项目负责人指示再提升一个层级：通用的放在 `common` 里，其他配置放在 `plugin` 里。

### 13.2 裁定

项目负责人于 2026-12-14 指示（[#966](https://github.com/hrygo/heluo-forge/issues/966)）：文档提升一个层级，通用的放在 `common` 里，其他配置放在 `plugin` 里。适用范围同 §12.2。指示没有细说的地方按原话落实，以下两处是 Agent 的理解，已在交付时向项目负责人说明：

1. 「通用的」指不属于任何插件的取值：出包自己的输入 `build`、桌面壳的设置 `desktop`、两个网络判定入口 `networkZones`，与 §12.2 第 1 项一致。
2. `common` 里保留这三段，不把它们的键直接摊开；`plugin` 里一个插件一段。

### 13.3 做法

文档是一个 JSON 对象，只有 `common` 与 `plugin` 两部分。`common` 在前，里面是 `build`、`desktop` 与 `networkZones` 三段；`plugin` 里是各插件的段。示意如下，取值都是占位：

```json
{
  "common": {
    "build": { "publicLicense": "<仓库外填写>", "desktopExtensions": "engineering, xiaoyuan" },
    "desktop": { "feedUrl": "https://update.corp.example/feed/", "channel": "stable" },
    "networkZones": { "dev": "http://devops.corp.example", "office": "http://devopsbg.corp.example" }
  },
  "plugin": {
    "iam": { "authMode": "confidential", "clientId": "svc-ci", "discoveryUrl": "https://iam.corp.example", "clientSecret": "<仓库外填写>" },
    "xiaoyuan": {
      "botName": "<仓库外填写>",
      "dev": { "apiBaseUrl": "https://dev.corp.example", "pulsarToken": "<仓库外填写>" },
      "oa": { "apiBaseUrl": "https://oa.corp.example", "pulsarToken": "<仓库外填写>" }
    }
  }
}
```

- 部分由声明给出：命名空间写 `under`，取值 `common` 或 `plugin`，加载时自检。现在 `desktop`、`network` 与 `build` 在 `common`，其余四个命名空间在 `plugin`。
- 路径多一级：`plugin.iam.clientId`、`common.build.desktopExtensions`。解析把两部分里的段展开成 §12.3 的键记录，读取、校验与拼装不动。
- `template`、`report` 与步骤摘要按部分再按段排列，`common` 在前；没有取值的部分不写出。`validate` 与 `stage` 按路径报错。
- 顶层只认这两部分。未知的部分、放在另一个部分之下的段、仍按 §12 的写法直接放在顶层的段，都报 `CONFIG_UNKNOWN_KEY`，并指出该段所在的部分；不是 JSON 对象的部分报 `CONFIG_INVALID`。
- 同 §12：Secret 尚未保存，CI 不需要迁移。

### 13.4 受影响的路径

| 路径 | 变化 |
|---|---|
| `services/forge-desktop/enterprise-config.mjs` | 每个命名空间写 `under`；说明里提到的路径加上部分 |
| `scripts/lib/release-config.mjs` | 声明自检增加一项；段表带部分，路径带前缀；解析读两部分并拒绝放错的段；渲染先写 `common` |
| `scripts/env-contract.mjs` | `report` 按部分与段排列；`--json` 的结构化结果增加 `parts`，每个段带 `under`，schema 升为 `heluo-release-config-contract/3` |
| `scripts/build-employee-package.mjs` | 一条提示改用新路径 |
| `tests/env-contract.test.mjs`、`tests/build-employee-package.test.mjs`、`tests/employee-skills-boundary.test.mjs` | 文档与断言改为两部分；新增放错的段、顶层的段与不是对象的部分的拒绝 |
| 规范、ADR-39 与 ADR-40、PLAN-026 与 PLAN-047、端到端方案、机制文档、网络区域机制、研发套件与小原的设计、小原 README、插件规范、工程约定、`AGENTS.md` §3、`deploy/README.md`、CHANGELOG 与制包技能 | 路径加前缀，现状描述改为两部分 |
| 接入技能 `add-forge-plugin` 及其例子 | 在叠放的分支上随本次改动更新 |

### 13.5 验收

- 手写的两部分文档解析成预期的键记录；同一记录渲染回文档时 `common` 在前，没有取值的部分不写出。
- 放在另一个部分之下的段、直接放在顶层的段、未知的部分、不是对象的部分，都按位置拒绝并指出所在的部分，不回显取值。
- 骨架、清单与步骤摘要按部分与段排列，路径带前缀，没有 `HELUO_` 键名。
- 声明里命名空间没有写部分或写了别的部分时，加载失败并点名。

### 13.6 证据

均在仓库根目录执行，Node 版本取自 `.node-version`。

| 命令 | 结果 |
|---|---|
| `node --test tests/env-contract.test.mjs` | 23 个用例全部通过 |
| `node --test tests/build-employee-package.test.mjs` | 47 个用例全部通过 |
| `node --test tests/employee-skills-boundary.test.mjs tests/check-repo.test.mjs tests/upload-draft-release.test.mjs` | 74 个用例全部通过 |
| 变异：段放在另一个部分之下也被接受 | 失败 1 个，恢复后通过 |
| 变异：段直接放在顶层也被接受 | 失败 1 个，恢复后通过 |
| 变异：部分不是对象也被接受 | 失败 1 个，恢复后通过 |
| 变异：骨架与暂存文件不分两部分 | 失败 5 个，恢复后通过 |
| 变异：`plugin` 写在 `common` 之前 | 失败 3 个，恢复后通过 |
| 变异：自检不要求命名空间写部分 | 失败 1 个，恢复后通过 |
| `node scripts/check-skills.mjs`、`pnpm -s check:docs`、`pnpm -s check:repo`、`pnpm -s check:changelog`、`git diff --check` | 全部通过 |
| `pnpm check` | 通过：静态检查全部通过；单元测试 7862 个，7818 通过，0 失败，44 个按环境跳过，约 97 秒。跑完之后只补写了本表的后两行，补写后重跑 `check:docs`、`check:repo` 与 `git diff --check` |

六项变异各改坏 `scripts/lib/release-config.mjs` 的一处，跑契约用例，再原样恢复并核对文件的 SHA-256。

未做的事：同 §12.6。

### 13.7 风险与回退

| 项 | 说明 | 应对 |
|---|---|---|
| 路径再长一级 | `plugin.xiaoyuan.dev.apiBaseUrl` 比上一版多 7 个字符 | 面向管理员的输出都是可以照抄的路径；`report` 按部分与段分组，不必手记 |
| 两处按原话落实 | 部分叫 `plugin` 而不是 `plugins`，`common` 里保留三段，是 §13.2 的两处理解 | 项目负责人另有说法时，改声明里的 `under` 取值与渲染用的常量即可，没有已保存的文档要迁移 |
| 同 §12.7 | 与 `main` 的合并冲突、文档的版本号 | 同 §12.7；本分支的版本号再各进一位 |

回退：整步回退。文档还没有保存过，回退不需要迁移。

## 14. 插件的段原样传递

2026-12-14 的变更，紧接 §13，记录裁定、做法、受影响的路径、验收与证据。规范正文见规范 §2.2、§3.2、§5.4 与 §9。

### 14.1 起因

项目负责人提出：`plugin` 里的变量应支持 `dev` 与 `office` 两种配置，并问是否应拆成两个配置文件。Agent 的意见是不拆：网络在安装时才判定，一个员工包必须带两个网络的取值。同日先落了第一步（`09a4e38e`）：按「参考小原来实现」，在声明里加 `networks`，把网络名映射到小原配置里环境的前缀。项目负责人看过小原这一段从文档到插件的交接后认为仍然太复杂，指示直接用这份 JSON 传递，并在两种命名里选定小原改叫 `office`。第一步的映射与自检随本步整体撤掉，没有与原样传递并存。

### 14.2 裁定

项目负责人于 2026-12-14 裁定（[#966](https://github.com/hrygo/heluo-forge/issues/966)）：

1. 插件的段原样传递，文档不拆分：`plugin.<角色>` 这一段去掉密钥后，就是员工包统一配置文件里的 `config.<命名空间>`，段里的名字就是插件配置里的名字，出包脚本不再把段拆成逐个键再拼回去。
2. 小原办公网的配置键改叫 `office`：整份文档统一用 `dev`、`office`，与网络判定入口、扩展的区域键同名。

适用范围同 §12.2。原话没有细说的地方按下面的理解落实，已在交付时向项目负责人说明：

- IAM 的段保持自己的读取函数，不原样传递：`allowInsecureHttp` 是出包开关，客户端密钥要带绑定信息进密钥清单，它的校验器读的是键，且与制品按字节绑定。`common` 部分不变：`build` 是出包自己的输入，`desktop` 与 `networkZones` 本来就是原样搬运。
- 令牌、令牌的引用与清单条目跟着改名（`xiaoyuan_office_pulsar_token`）；环境在小原内部仍叫 `OA`，界面上的名称不变。
- 照旧名 `oa` 写的配置在启动时被拒绝，不悄悄忽略，也不兼容两种写法。

### 14.3 做法

- 取段：`releaseSectionOf(record, namespace)` 给出一个命名空间的全部非密钥键按路径组成的对象，值去掉首尾空白，空白键不算；带固定引用的密钥不在其中，它走密钥清单。出包脚本用 `releaseSectionOf(inputs, 'xiaoyuan')` 取小原的段，交给小原自己的校验器，逐键拼装的代码删除。小原的九键规则（列出即齐全，没列出即一个不能写）不变。
- 小原插件：企业命名空间与行配置里办公网的键由 `oa` 改为 `office`，令牌引用改为 `xiaoyuan_office_pulsar_token`；密钥清单的条目是 `xiaoyuan.office.pulsarToken`，文件是 `xiaoyuan-office-pulsar-token.txt`。
- 声明：小原办公网的四个键改名为 `HELUO_XIAOYUAN_OFFICE_*`，字段是 `office.*`。文档路径仍是 `plugin.xiaoyuan.office.*`，与第一步相同。
- 撤掉第一步的机制：命名空间上的 `networks` 与五项自检、`RELEASE_NETWORKS`、段表的 `networks` 与叶子的 `network`；结构化结果回到 `heluo-release-config-contract/3` 的形状。
- 保留：声明（管理员的清单、骨架、日志遮盖、未知键的拒绝仍靠它）、键记录（环境变量与本机 `KEY=VALUE` 文件两个本地演练入口、IAM 的校验器仍读它）。两个入口经「键记录渲染回文档」取到同一个段。
- 同 §12：Secret 尚未保存，CI 上没有已录入的文档要迁移。至 v0.2.9 的版本里没有按引用交付的小原令牌，改名不涉及已发布的包。

### 14.4 受影响的路径

| 路径 | 变化 |
|---|---|
| `scripts/lib/release-config.mjs` | 新增 `releaseSectionOf`；撤掉 `networks` 的全部逻辑 |
| `scripts/build-employee-package.mjs` | 小原的命名空间改为取段，删除逐键拼装 |
| `services/forge-desktop/enterprise-config.mjs` | 小原办公网的四个键改名；撤掉 `networks` |
| `scripts/env-contract.mjs` | 结构化结果回到 `/3`；清单说明写明插件段原样传递 |
| `packages/forge-plugin-xiaoyuan/src/config.mjs` 及其用例、README | 办公网的键与令牌引用改名；旧名被拒绝 |
| `tests/env-contract.test.mjs`、`tests/build-employee-package.test.mjs`、`tests/desktop-shell-contract.test.mjs`、`tests/forge-enterprise-host.test.mjs`、测试夹具 | 改用新键名与引用；新增取段与原样写入的断言 |
| 规范、机制文档、端到端方案、ADR-39、小原设计、CHANGELOG、制包技能 | 写明原样传递与新的名字 |
| 接入技能 `add-forge-plugin` 及其例子 | 在叠放的分支上随本次改动更新 |

### 14.5 验收

- 文档里 `plugin.xiaoyuan` 段去掉两个令牌后，逐组同名地成为统一配置文件里的 `config.xiaoyuan`；经小原的校验器只多出 `aim/` 租户前缀。
- 取段：值去掉首尾空白，空白键不算，两个令牌不在段里，别的命名空间的键不进来；声明里没有的命名空间没有段。
- 小原插件：办公网的键是 `office`，令牌引用是 `xiaoyuan_office_pulsar_token`；命名空间或行配置里写 `oa` 在启动时以 `CONFIG_INVALID` 拒绝。
- 照 `oa` 写进文档的路径作为未知路径拒绝，报错不回显取值。
- 密钥清单的条目与安装器写入的引用是新名字；三个来源出包写出同一个包（既有用例不变）。

### 14.6 证据

均在仓库根目录执行，Node 版本取自 `.node-version`。

| 命令 | 结果 |
|---|---|
| `node --test tests/env-contract.test.mjs` | 24 个用例全部通过 |
| `node --test tests/build-employee-package.test.mjs tests/employee-skills-boundary.test.mjs tests/desktop-shell-contract.test.mjs` | 62 个用例全部通过 |
| `pnpm -s --filter @heluo/forge-plugin-xiaoyuan test` | 109 个用例全部通过，约 2 秒 |
| 变异：取段不去掉首尾空白 | 失败 2 个，恢复后通过 |
| 变异：令牌留在段里 | 失败 3 个，恢复后通过 |
| 变异：空白键也写进段 | 失败 1 个，恢复后通过 |
| 变异：空段返回对象而不是无 | 失败 2 个，恢复后通过 |
| 变异：声明里没有的命名空间也取到小原的段 | 首轮存活，补一条断言后失败 1 个，恢复后通过 |
| 变异：出包不跑插件的校验器 | 失败 1 个，恢复后通过 |
| 变异：把令牌写回统一配置文件的段 | 失败 7 个，恢复后通过 |
| 变异：小原仍接受 `oa` 这个键 | 失败 3 个，恢复后通过 |
| 变异：小原办公网的配置键仍是 `oa` | 失败 2 个，恢复后通过 |
| 变异：令牌引用保留旧名 | 失败 1 个，恢复后通过 |
| `node scripts/check-skills.mjs`、`pnpm -s check:docs`、`pnpm -s check:repo`、`pnpm -s check:changelog`、`git diff --check` | 全部通过 |
| `pnpm check` | 通过：静态检查全部通过；单元测试 7863 个，7819 通过，0 失败，44 个按环境跳过，约 109 秒。跑完之后只补写了本表的后两行，补写后重跑 `check:docs`、`check:repo` 与 `git diff --check` |

十项变异各改坏一处，跑对应的用例文件，再原样恢复并核对被改文件的 SHA-256。

未做的事：同 §12.6。目标机上用新名字走一遍安装、首启与小原连接未做。

### 14.7 风险与回退

| 项 | 说明 | 应对 |
|---|---|---|
| 开发 Profile 的行配置 | 行里写着 `oa:` 的开发 Profile 升级后启动即报 `CONFIG_INVALID` | 改成 `office:`；报错是响亮的，不会悄悄丢掉办公网的连接 |
| IAM 仍是逐键读取 | 只有 IAM 一个例外，规则在规范 §5.4 写明 | IAM 的校验器与制品按字节绑定，另立任务再评估，不并入本步 |
| 同 §12.7 | 与 `main` 的合并冲突、文档的版本号 | 同 §12.7；本分支的版本号再各进一位 |

回退：整步回退。文档还没有保存过，旧引用没有随已发布的版本交付过，回退不需要迁移。

## 15. 密钥归入 secrets 与类型声明

2026-12-14 的变更，紧接 §14，记录裁定、做法、受影响的路径、验收与证据。规范正文见规范 §2.2、§4.1 至 §4.3 与 §9。§14.3 里「带固定引用的密钥」与「令牌、令牌的引用跟着改名」两处关于密钥在文档里的位置与声明写法的描述是当时的记录，以本节为准。

### 15.1 起因

项目负责人指出文档要有地方放密钥，提议在插件的段里加 `secrets` 字段，并把模板改成类似 TypeScript（或 JSDoc）的声明，给用户和管理员看；随后就两点要求论证：引入 TypeScript 是否过重，`secrets` 是否应放进 `dev` 与 `office` 里。Agent 先按「段里另起一个 `secrets`、用名字的前缀区分网络」（`secrets.devPulsarToken`）开了头，只改了辅助模块的一处，没有提交；论证之后按下面的裁定撤掉重做。

### 15.2 裁定

项目负责人于 2026-12-14 裁定（[#966](https://github.com/hrygo/heluo-forge/issues/966)）：

1. 所有密钥统一放进 `secrets`，不再与连接信息混写。`secrets` 随作用域放置：属于某个网络的放在那个网络里，属于插件整体的放在它那一段里。
2. 模板保留 TypeScript 的形式：由声明生成一份带说明的类型声明并入库。

论证的要点，已在交付时向项目负责人说明：

- TypeScript 不引入工具链：根工程不加依赖，生成的只是一个文本文件，不编译，不参与运行。`.d.ts` 不能直接填写，Secret 仍是 JSON，所以骨架 `template` 保留，类型声明只用来说明文档长什么样；取值仍由 `validate` 判。
- `secrets` 放进所属的分组：令牌离不开它那个网络的连接，写在一起，改一套网络不用跨块找密钥，也不用在前缀里再写一遍网络。取段时按路径里有没有 `secrets` 整个去掉，与只剥顶层是同一段代码。引用名「路径去掉 `secrets`」正是原来的 `xiaoyuan_dev_pulsar_token`，插件读取令牌的代码、清单条目与加密文件名都不用改。代价是 `secrets` 成了任何分组里都保留的名字，插件的配置不能有一个叫 `secrets` 的字段要从文档里取。

原话没有细说的地方按下面的理解落实：

- 引用名不再在声明里写：`ref` 取消，引用名由路径推出。只有插件自己的配置用一个字段给出引用名时，即 IAM 的 `clientSecretRef`，用 `refField` 指出那个字段。
- `secrets` 只放密钥：不是密钥的键写进去，声明加载即失败；两个密钥去掉 `secrets` 后路径相同，凭据引用相撞，也失败。
- 每个分组里 `secrets` 排在最后，与声明的先后无关。
- 命名空间可以写一句 `description`，类型声明把它写在段上。

### 15.3 做法

- 声明：小原两个令牌的路径改为 `dev.secrets.pulsarToken` 与 `office.secrets.pulsarToken`，IAM 客户端密钥改为 `secrets.clientSecret`，它的文件变体改为 `secrets.clientSecretFile`；密钥不再写 `field` 与 `ref`。五个携带取值的命名空间各加一句 `description`。
- 辅助模块 `scripts/lib/release-config.mjs`：自检改为「密钥在所属分组的 `secrets` 之下，不占字段，不写引用名，有校验函数；不是密钥的键有落点，不写在 `secrets` 之下」，并拒绝引用名相撞；聚合声明键时为引用名由路径推出的密钥补出 `field` 与 `ref`，密钥清单与出包脚本照旧读这两个属性；段表按书写次序列出键，每个分组的 `secrets` 最后；`releaseSectionOf` 按路径跳过 `secrets`。
- 命令 `scripts/env-contract.mjs`：新增 `types`，输出一个接口 `ReleaseConfig`，是与骨架同形的一棵树，每个键带它的 `description`，必填的三个键没有问号，段上写明它是什么；入库为 `docs/contracts/release-config.d.ts`。`report` 说出它的位置与生成命令。
- 用例：自检的每条拒绝、取段、骨架的次序、旧位置被拒；入库的类型声明与命令的输出逐字一致，键集合与说明逐个核对，并用 TypeScript 的解析器确认语法。段上的标题：命名空间写了 `description` 就写说明与归属，没写只写归属，两者都没有不写；`types` 为此可以传入段表。
- 不变：密钥清单的条目（`xiaoyuan.dev.pulsarToken`、`xiaoyuan.office.pulsarToken`、`iam.clientSecret`）、凭据引用与加密文件名，插件读取令牌的代码，安装器与交付脚本。

### 15.4 受影响的路径

| 路径 | 变化 |
|---|---|
| `services/forge-desktop/enterprise-config.mjs` | 三个密钥的路径归入 `secrets`；去掉 `ref` 与密钥的 `field`；命名空间加 `description`；头部的属性说明改写 |
| `scripts/lib/release-config.mjs` | 自检、`deliveredAs`、`inWritingOrder`、`RELEASE_SECRETS`、段表的 `description`；取段按路径跳过 `secrets` |
| `scripts/env-contract.mjs` | 新增 `types` 与同名子命令；清单说明补密钥的位置与类型声明的位置；用法行 |
| `docs/contracts/release-config.d.ts` | 新增，由 `types` 生成 |
| `tests/env-contract.test.mjs` | 自检与落点的断言重写；路径、骨架与拒绝改用新位置；新增类型声明的用例 |
| 规范、机制文档、端到端方案、ADR-39、小原 README、CHANGELOG、制包技能、CONTRIBUTING、AGENTS.md | 写明密钥的位置、引用名的得出与类型声明 |
| 接入技能 `add-forge-plugin` 及其例子 | 在叠放的分支上随本次改动更新 |

出包、交付与安装的脚本没有改：清单条目、凭据引用与加密文件名由路径推出，与此前相同，相关的八个用例文件一行未改。

### 15.5 验收

- 密钥写在所属分组的 `secrets` 里。写在别处，如 `plugin.xiaoyuan.dev.pulsarToken` 或 `plugin.iam.clientSecret`，以及 `secrets` 之下没有声明的名字，作为未知路径拒绝，报错不回显取值。
- 取段时 `secrets` 整个不进统一配置文件；密钥清单的条目、凭据引用与加密文件名不变。
- 骨架里每个分组的 `secrets` 排在最后。入库的类型声明与 `types` 的输出逐字一致，键集合等于文档可携带的键，每个键带它的 `description`，必填的三个键没有问号，语法经 TypeScript 的解析器确认。

### 15.6 证据

均在仓库根目录执行，Node 版本取自 `.node-version`。

| 命令 | 结果 |
|---|---|
| `node --test tests/env-contract.test.mjs` | 25 个用例全部通过 |
| `node --test tests/build-employee-package.test.mjs tests/desktop-shell-contract.test.mjs tests/build-site-package.test.mjs tests/stage-desktop-payload.test.mjs tests/release-delivery.test.mjs tests/private-bundle.test.mjs tests/check-repo.test.mjs tests/init-enterprise-plugin.test.mjs` | 47、11、44、29、34、51、25、194 个用例全部通过；这八个文件没有改 |
| 变异：取段不跳过 `secrets` | 失败 3 个，恢复后通过 |
| 变异：引用名的推导不去掉路径里的 `secrets` | 失败 5 个，恢复后通过 |
| 变异：不检查密钥是否在 `secrets` 之下 | 失败 1 个，恢复后通过 |
| 变异：不检查两个密钥的引用名相撞 | 失败 1 个，恢复后通过 |
| 变异：`secrets` 不排在分组的最后 | 失败 2 个，恢复后通过 |
| 变异：类型声明不标必填 | 失败 1 个，恢复后通过 |
| 变异：类型声明的 `secrets` 组不带说明 | 失败 1 个，恢复后通过 |
| 变异：允许不是密钥的键写在 `secrets` 之下 | 失败 1 个，恢复后通过 |
| 变异：允许密钥占着字段 | 失败 1 个，恢复后通过 |
| 变异：允许在声明里写 `ref` | 失败 1 个，恢复后通过 |
| 变异：引用名推错 | 失败 5 个，恢复后通过 |
| 变异：类型声明的段不带标题 | 失败 1 个，恢复后通过 |
| 变异：不检查 `refField` | 失败 1 个，恢复后通过 |
| 变异：允许不是密钥的键写 `refField` | 失败 1 个，恢复后通过 |
| 变异：不检查命名空间的 `description` | 失败 1 个，恢复后通过 |
| 变异：去掉 `types` 子命令 | 失败 2 个，恢复后通过 |
| 变异：类型声明里没有说明的段，标题只剩带括号的包名 | 失败 1 个，恢复后通过 |
| `node scripts/check-skills.mjs`、`pnpm -s check:docs`、`pnpm -s check:repo`、`pnpm -s check:changelog`、`git diff --check` | 全部通过 |
| `pnpm check` | 通过：静态检查全部通过；单元测试 7864 个，7820 通过，0 失败，44 个按环境跳过，约 93 秒。接入技能的例子试跑后发现，命名空间不写 `description` 时类型声明的段上只剩带括号的包名，补上「没写的只写归属」之后全量再跑一次通过，约 93 秒；跑完之后只补写了本表的后三行，补写后重跑 `check:docs`、`check:repo` 与 `git diff --check` |

十七项变异各改坏一处，跑对应的用例文件，再原样恢复并核对被改文件的 SHA-256。

未做的事：同 §12.6。目标机上用新的文档走一遍安装、首启与小原连接未做；类型声明没有与真实的 IDE 核对悬停提示，只由解析器确认了语法。

### 15.7 风险与回退

| 项 | 说明 | 应对 |
|---|---|---|
| `secrets` 成了保留的名字 | 任何分组里叫 `secrets` 的对象都不进统一配置文件。现在的插件配置没有这个字段；有的话，声明自检会拒绝把非密钥写在 `secrets` 之下，问题在改声明时暴露 | 接入技能写明这一条；插件配置需要同名分组时另立任务 |
| 类型声明可能过期 | 改了声明没有重新生成 | 用例核对入库文件与 `types` 的输出逐字一致，`pnpm check` 失败；规范、AGENTS.md 与 CONTRIBUTING 写明重新生成的命令 |
| 解析器确认的只是语法 | Node 自带的去类型工具不检查类型是否与取值相符 | 取值由 `validate` 与暂存步骤判，类型声明只用来说明 |
| 同 §12.7 | 与 `main` 的合并冲突、文档的版本号 | 同 §12.7；本分支的版本号再各进一位 |

回退：整步回退。文档还没有保存过，清单条目与凭据引用没有变，回退不需要迁移。

## 16. 更新基线

2026-12-15 的变更：任务分支重放到 `main`（`075ff3a3`）之上。`main` 自 #831 合入后与任务分支在 23 个文件上都有改动，其中 9 个文件文本冲突，两边的决策记录还占用了同一个编号。项目负责人于 2026-12-14 指示由 Agent 解决冲突。各文档正文里的现状描述随重放后的提交更新，本节记录做法、文档版本与验收。

### 16.1 做法

按验签 SOP 在本地重放，不产生合并提交，不经网页更新基线：`git fetch origin` 后 `git rebase --force-rebase origin/main` 重放任务分支的 11 个提交，钩子重签。每个冲突点保留两边的改动。

| 冲突点 | 处理 |
|---|---|
| 版本号与日期 | 重放时取两边较高的版本号；收尾时按改动递增，见 §16.2 |
| ARCH-001 的决策记录表 | 保留 `main` 的 ADR-38（产品仅以带壳桌面应用发布）。本分支的两条决策顺延为 ADR-39（发布配置的取值入口）与 ADR-40（随包插件统一归桌面扩展），各文档与提交说明里的引用一并顺延 |
| 出包脚本的公开构建输入 | 保留 `main` 的写法（`toolRoot` 已随本机 Web 版退役删除），并入本分支的发布配置文档入口 |
| `heluo-forge` 命令行入口 | 保留 `main` 的会话范围（只读桌面会话，`--session` 返回 64），并入本分支的 `--deliver-secret` 内部入口；`credential set` 按本分支删除 |
| 制包技能的参考 SOP | 以 `main` 重排后的结构为准（本机 Web 版与私版制作的步骤已删），只在「企业配置键与取值约束」一节写明 Secret 与本地演练用的配置文件的关系 |
| `tests/iam-cli-registration.test.mjs` | 启动器超时的用例改用桌面 profile（`web` profile 已退役），保留 `main` 改名后的用例标题 |
| 模块设计里的命令与路径 | 保留 `main` 对本机 Web 版的表述，并入本分支的密钥交付入口与文档形状 |

合并带来的两处整理放在重放之后的收尾提交里：CHANGELOG 的 `Unreleased` 合并后有两个 `### Removed` 分类，并为一节；本文 §13.4 的一行把两条决策都写成了 ADR-40，改回 ADR-39 与 ADR-40。提交号随重放变化，PLAN-047 与本文 §14.1 引用的提交号已换成新的。

### 16.2 文档版本

按 §12.7 的规则取两边较高的版本号，再按改动递增。编号前缀同为 `CORP-DSH-`。

| 文档 | `main` | 重放前 | 现行 | 递增依据 |
|---|---|---|---|---|
| ARCH-001 | V4.0.0 | V3.20.0 | V4.1.0 | 新增两条决策记录与发布配置的章节 |
| DESIGN-002 | V3.17.2 | V3.18.0 | V3.18.1 | 并入 `main` 对本机 Web 版退役的表述 |
| DESIGN-031 | V0.29.2 | V0.35.0 | V0.35.1 | 并入 `main` 对本机 Web 版退役的表述 |
| DESIGN-025 | V0.7.3 | V0.7.3 | V0.7.4 | 两边各自修订过一次，合并后的内容包含两边 |
| DOC-001 | V1.60.6 | V1.60.6 | V1.60.7 | 两边各自修订过一次，合并后的内容包含两边 |
| PLAN-026 | V0.13.2 | V0.12.17 | V0.13.3 | 本分支的口径记录 |

### 16.3 验收

| 命令 | 结果 |
|---|---|
| `git log --merges --oneline origin/main..HEAD` | 空 |
| `node scripts/sensitive-scan/verify.mjs --base origin/main --head HEAD` | 重放的 11 个提交与收尾提交验签通过 |
| `pnpm check` | 通过：7841 项，7797 通过、0 失败、44 跳过，约 93 秒 |
| 两边内容的核对 | 重放前后本分支相对基线的差异是同一批 64 个文件，各文件增删行数的变化不超过 3 行；`main` 新增的行与它的 ADR-38 各行在重放后仍在，本分支引用旧编号的每一行按顺延后的编号各出现一次 |

## 17. 评审后的裁定（2026-12-15）

### 17.1 起因

PR #954 更新基线后，自动评审给出「请求修改」。必改三项：更新公钥只能以单行写进文档，原样进包后桌面壳验签失败；工作流顶部注释仍点名逐键映射时期的三个环境变量名；暂存文件没有清理步骤。另有几项意见的事实成立，但主张回到更新前的做法。Agent 逐项核对后，把需要项目负责人裁决的七项提交裁决。

### 17.2 裁定

| 项 | 裁定 | 裁定人 | 适用范围 |
|---|---|---|---|
| Secret 是否分层 | 保持单一 Secret（[ADR-39](../architecture/platform-architecture.md#14-架构决策记录)） | 项目负责人 | `release-bundle` 环境 |
| 暂存方式 | 保留 `0600` 文件并即删：暂存步骤写 `0600` 文件，构建读完即删，作业末尾无论成败都清理；构建的子进程环境里没有任何取值。2026-11-24 的口径改写为这一条 | 项目负责人 | `release-bundle` 工作流的员工包作业；[桌面打包计划](2026-11-19-desktop-bundle-packaging.md)的口径记录 |
| `credential set` | 保持删除（[#956](https://github.com/hrygo/heluo-forge/issues/956)，[ADR-40](../architecture/platform-architecture.md#14-架构决策记录)） | 项目负责人 | `heluo-forge` 命令行 |
| 文档形状的载体 | 换成 JSON Schema：由声明生成 `release-config.schema.json`，管理员在 JSON 文件里写 `$schema` 即得补全与校验，`types` 子命令换成 `schema` | 项目负责人 | `env-contract.mjs`、入库的契约文件与相关文档；做法见 §19 |
| PR 是否拆分 | 不拆，#954 保持一个 PR | 项目负责人 | PR #954 |
| `HELUO_` 键名 | 并入 #954，合入前做完：声明与读取改成按路径，去掉 `HELUO_` 键名 | 项目负责人 | 声明、键记录、读取方与本地演练入口；做法见 §18 |
| 实跑时机 | 合入后再跑 | 项目负责人 | 带这些改动的首次出包 |

裁定日期均为 2026-12-15。本地演练的两个入口（`--config <file>` 与 `--config-from-env`）去留的提问没有得到答复：按 [#901](https://github.com/hrygo/heluo-forge/issues/901)「裁定前不动代码」，两个入口保留，只随 §18 改变它们读取的键。这是 Agent 的判断，未经项目负责人确认。

### 17.3 做法

| 项 | 做法 |
|---|---|
| 更新公钥 | 文档的每个取值只有一行，标准的 PEM 带换行，写进文档即被拒绝；去掉换行后原样进包，桌面壳以它验签时报 `ERR_OSSL_UNSUPPORTED`，更新检查在终端上失败。出包时把这个取值按 SPKI 读入，再写回标准的 PEM；不是 Ed25519 公钥的取值在构建里按路径拒绝。可省去 BEGIN 与 END 两行，环境与本机文件里原样的 PEM 照旧可读 |
| 工作流顶部注释 | 三个键改按文档路径点名：`common.build.publicLicense`、`common.build.desktopExtensions` 与 `common.build.companionNpmRegistry` |
| 暂存文件 | 构建带 `--remove-config-json`：读完暂存文件即删，再判定文档，被拒的文档同样不留在磁盘上；读不到的文件不碰。标志只跟 `--config-json` 一起给，本地演练自带的文档原样保留。员工包作业的最后一步以 `if: always()` 运行 `rm -f`，没走到构建的运行由它收尾。`check:repo` 核对两处：构建步骤带 `--remove-config-json`；构建所在的作业在构建之后有一步 `if: always()`，脚本删除暂存命令 `--output` 写出的那个文件 |

### 17.4 受影响的路径

| 路径 | 变化 |
|---|---|
| `scripts/lib/release-config.mjs` | 新增 `updatePublicKeyPem`，桌面更新的读取函数经它还原公钥 |
| `scripts/build-employee-package.mjs` | 新增 `--remove-config-json` 与同名输入；`readReleaseConfiguration` 读完即删 |
| `.github/workflows/release-bundle.yml` | 构建步骤带 `--remove-config-json`；员工包作业新增最后一步清理；顶部注释按路径点名 |
| `scripts/lib/repo-rules.mjs` | `checkReleaseBundleWorkflow` 新增两条判据 |
| `docs/architecture/enterprise-config.md`、`docs/architecture/enterprise-config-end-to-end.md`、规范 | 暂存文件的生命周期、防护范围、守卫与验收按新口径改写 |
| `docs/plans/2026-11-19-desktop-bundle-packaging.md` | 2026-11-24 的口径改写 |

### 17.5 验收

- 用例用真实生成的 Ed25519 密钥：文档里的一行写法与省去首尾两行的写法都写出同一份统一配置文件，壳读出的公钥能验过签名；多行的 PEM 写进文档、截断的密文体与 RSA 公钥都被拒绝并点名路径，未设置时统一配置文件里没有 `publicKey`。
- 带 `--remove-config-json` 时，读完暂存文件后文件不在了，文档被拒时同样如此；不带时文件原样保留；读不到的文件不碰；标志跟在别的来源后面被拒绝。
- 真实工作流通过 `check:repo`。对它逐项变异：去掉标志、去掉清理步骤、清理步骤没有 `if: always()`、删除的是别的路径、清理步骤在别的作业里、清理步骤排在构建之前，各自被拒绝并说明原因。

### 17.6 证据

| 命令 | 结果 |
|---|---|
| `node --test tests/env-contract.test.mjs tests/build-employee-package.test.mjs tests/desktop-shell-contract.test.mjs tests/build-site-package.test.mjs` | 128 通过、1 跳过、0 失败 |
| `node --test tests/check-repo.test.mjs` | 25 通过 |
| 读工作流的九个用例文件一起运行 | 257 通过、1 跳过、0 失败 |
| `pnpm check:repo` | 通过 |

修复前，公钥用例里一行写法原样进了配置文件，命令也接受不是密钥的取值；暂存文件用例在第一条断言失败（文件仍在），工作流规则用例在第一条新变异上没有被拒绝。

### 17.7 风险与回退

- 发布工作流仍未带这些改动实跑，负责人裁定合入后再跑；清理步骤在真实 runner 上的行为以首次运行为准。
- 回退：去掉构建步骤的 `--remove-config-json` 与清理步骤，`check:repo` 的两条判据随之删除。公钥的还原不回退，回退即恢复终端上更新检查失败的缺陷。

## 18. 键只以文档路径为名

### 18.1 起因

§17.2 的裁定：「`HELUO_` 键名并入 #954，合入前做完：声明与读取改成按路径，去掉 `HELUO_` 键名」。此前一个键有两个名字：文档里是路径，声明、环境变量与本机文件里是 `HELUO_<模块>_<键>`。代价有三处：文档的报错要先在入口把键名换成路径（§12）；本地演练的环境入口先把文档渲染成 `KEY=VALUE` 文本、再解析回键记录；`report` 要另列一遍键名。改写中另发现一个缺陷：本机文件里带小原的键时，员工构建把它交给只为 IAM 与 Gitee 写的制包器，以「不是这一步写入的键」拒绝出包。

### 18.2 裁定

| 项 | 裁定 | 裁定人 | 适用范围 |
|---|---|---|---|
| `HELUO_` 键名 | 并入 #954，合入前做完：声明与读取改成按路径，去掉 `HELUO_` 键名 | 项目负责人 | 声明、键记录、读取方与本地演练入口 |

裁定日期为 2026-12-15。本地演练的两个入口（`--config <file>` 与 `--config-from-env`）保留，是 Agent 按 [#901](https://github.com/hrygo/heluo-forge/issues/901)「裁定前不动代码」作出的判断（§17.2），只改变它们读取的键。

### 18.3 做法

| 项 | 做法 |
|---|---|
| 声明 | `keys` 的属性名是键在文档的段里的路径，支持点号：`authMode`、`managedModels.baseURL`、`secrets.clientSecret`、`extensionZones.skills-manager`。没有 `path` 属性。`field` 只在落点不是键自己的路径时写，现在只有两个网络判定入口 |
| 键记录 | 一个键的完整路径是「部分.段.段内路径」，如 `plugin.iam.clientId`。声明的键记录、读取方、制包器与报错都按它取名；密钥的条目带由路径推出的 `field` 与 `ref`，IAM 客户端密钥另带 `refField` |
| 本机文件 | `--config <file>` 读每行 `路径=取值` 的文件。键不是路径的写法（环境变量的样子在内）报 `CONFIG_INVALID` 并提示写法；未声明的路径报 `CONFIG_UNKNOWN_KEY`。构建自己的许可与伴随包 npm 源不是文件键，演练以 `--license` 与 `--companions-npm-registry` 给出；扩展列表与区域键是文件键 |
| 环境来源 | `--config-from-env` 读 `HELUO_RELEASE_CONFIG` 变量里的整份文档，与暂存步骤交给构建的相同；变量没有设置报 `CONFIG_UNREADABLE`。环境里的其他变量不读 |
| 员工构建 | 只把 IAM 的键交给制包器判定；小原、桌面壳、网络区域与扩展列表的键各走自己的读取函数。带小原键的本机文件与文档出同一个包 |
| 技能管理器独立制包 | 专用配置文件改用 `plugin.nacos.<字段>`；模拟 IAM 探针的 `--print-config` 输出 `plugin.iam.*` |
| 声明自检 | 键必须是点号分隔的路径；「重名的键」与「两个键占同一路径」两项随对象属性名的唯一性去掉；两个密钥去掉 `secrets` 后路径相同、一个路径同时是取值和分组，照旧拒绝。字段自检核对落点，即键或它的 `field` |
| R7 | 不再逐键扫描运行时源码。`check:repo` 对从进程环境读取 `HELUO_RELEASE_CONFIG` 的运行时源码报错；运行时源码不导入声明与出包工具链的守卫留在契约用例。各插件自己的运行时变量不在其列 |

### 18.4 受影响的路径

| 路径 | 变化 |
|---|---|
| `services/forge-desktop/enterprise-config.mjs` | 键的属性名改为段内路径；去掉 `path`；头部说明改写 |
| `scripts/lib/release-config.mjs` | 键记录、各命名空间的路径表与读取方按路径取名；自检按 §18.3 改写 |
| `scripts/lib/private-bundle.mjs`、`scripts/lib/nacos-release.mjs` | 文件解析器接受路径写法；制包器按路径取值与报错 |
| `scripts/build-employee-package.mjs` | 三个来源展开成同一份键记录；只把 IAM 的键交给制包器 |
| `scripts/env-contract.mjs` | `report`、`template` 与结构化清单按路径；`contract` 的版本升为 `heluo-release-config-contract/4` |
| `scripts/lib/repo-rules.mjs` | R7 改为读取文档的扫描 |
| `packages/forge-plugin-skills-manager/scripts/package.mjs`、`verify-preset-host.mjs`、`scripts/probe/mock-iam-gateway.mjs` | 配置行改用路径 |
| 规范、机制文档、端到端方案、ADR-39、小原与技能管理器的契约与说明、IAM 模拟联调指南、制包技能、CONTRIBUTING、AGENTS.md、CHANGELOG | 键名改路径，本机文件与 R7 的表述改写 |

### 18.5 验收

- 文档、`HELUO_RELEASE_CONFIG` 变量与本机文件三个来源给出同一份配置；每个 IAM 与 Gitee 键的样本值到达它的字段，拒绝的取值在三个来源下报同一路径，不回显取值。
- 本机文件里写成环境变量样子的键报 `CONFIG_INVALID`，未声明的路径报 `CONFIG_UNKNOWN_KEY`；声明里的每个键除构建自己的许可与伴随包 npm 源外都是文件键，由用例逐个核对。
- 带小原键的本机文件与文档出同一个包：同样的清单行、统一配置文件与交付的令牌。
- 修复前（`701d55c5` 的隔离副本），同一份带小原键的本机文件被制包器以「`HELUO_XIAOYUAN_BOT_NAME` is not written by this build step」拒绝，只有 IAM 键的文件通过。
- 声明自检拒绝每一种畸形并点名：不是路径的键、密钥不在 `secrets` 之下、密钥占着字段或写着引用名、两个密钥的引用相撞、一个路径同时是取值和分组、段名重复、命名空间没有写明部分。
- `check:repo` 对读取 `HELUO_RELEASE_CONFIG` 的运行时源码报出文件；形近的名字与各插件的运行时变量不报；真实的运行时源码没有被报出的。

### 18.6 证据

| 命令 | 结果 |
|---|---|
| 导入受影响模块的 20 个用例文件逐个运行 | 全部通过：制包 49、契约 25、仓库守卫 25、站点包 44、独立制包 52 与边界 24、交付 31、桌面壳契约 11、技能边界 4、技能管理器包 4 等 |
| `node --test tests/release-public.test.mjs` | 23 通过 |
| `pnpm check`（提交 `2b3ad090` 的工作树） | 通过：静态检查全部通过；单元测试 7844 个，7800 通过，0 失败，44 个按环境跳过，约 105 秒 |
| 隔离副本（`git worktree`，`701d55c5`）运行带小原键的本机文件 | 复现原缺陷：`PrivateBundleError CONFIG_INVALID`，第一条是 `HELUO_XIAOYUAN_BOT_NAME is not written by this build step` |

### 18.7 风险与回退

- 环境里仍有 19 个逐键保存的旧 Secret，已不被读取；首次用文档出包成功后删除（§8.3）。
- 已有的演练文件与技能管理器独立制包的专用配置文件须改写成路径写法，报错提示写法；这些文件不在 CI 上。
- 本地演练两个入口的去留未经项目负责人确认（§17.2）。
- 回退：还原提交 `2b3ad090`，须连同 §19 的 `8613728d` 一起还原，两个提交改了同一批文件（`env-contract.mjs`、`release-config.mjs`、声明与契约用例）。

## 19. 文档形状改为 JSON Schema

### 19.1 起因

§15 把文档的形状做成入库的类型声明 `docs/contracts/release-config.d.ts`。管理员填写的是 JSON，类型声明只供阅读，给不了编辑器里的补全与标注。§17.2 裁定换成 JSON Schema。

### 19.2 裁定

| 项 | 裁定 | 裁定人 | 适用范围 |
|---|---|---|---|
| 文档形状的载体 | 换成 JSON Schema：由声明生成 `release-config.schema.json`，管理员在 JSON 文件里写 `$schema` 即得补全与校验，`types` 子命令换成 `schema` | 项目负责人 | `env-contract.mjs`、入库的契约文件与相关文档 |

裁定日期为 2026-12-15。

### 19.3 做法

| 项 | 做法 |
|---|---|
| 生成 | `node scripts/env-contract.mjs schema` 输出 JSON Schema（2020-12 方言），入库为 `docs/contracts/release-config.schema.json`；`types` 子命令与 `release-config.d.ts` 删除 |
| 形状 | 根对象只允许 `$schema`、`common` 与 `plugin`。两部分与各段是 `$defs`，段里的分组写在它所在的位置。每个对象 `additionalProperties: false`；每个键是一个字符串属性，带它的 `description`；必填的键列在所在对象的 `required` 里；段带说明与归属；每个 `secrets` 分组写明其中的密钥按哪个引用写入凭据库。次序与骨架相同，`secrets` 排在所在分组的最后 |
| `$schema` | 文档解析器接受顶层的 `$schema`，须是字符串，不读它：键记录与暂存写出的文件都不带它。`report` 说出 schema 的位置、生成命令与 `$schema` 的写法 |
| 范围 | Schema 只写形状与说明。取值是否被接受、取决于别的键的规则（如列出小原时九个键必须齐全），仍由 `validate` 与暂存步骤按出包自己的规则判定 |

### 19.4 受影响的路径

| 路径 | 变化 |
|---|---|
| `scripts/env-contract.mjs` | `types()` 换成 `schema()`；用法行与 `report` 相应改写 |
| `scripts/lib/release-config.mjs` | 文档解析器接受顶层 `$schema` |
| `docs/contracts/release-config.schema.json` | 新增，由 `schema` 生成 |
| `docs/contracts/release-config.d.ts` | 删除 |
| `services/forge-desktop/enterprise-config.mjs` | 头部说明改指 schema |
| `tests/env-contract.test.mjs` | 类型声明的用例换成 schema 的用例；`$schema` 的解析与暂存各加断言 |
| 规范、机制文档、端到端方案、ADR-39、制包技能、CONTRIBUTING、AGENTS.md、CHANGELOG | 类型声明的表述改为 JSON Schema |

### 19.5 验收

- 入库的 schema 与 `schema` 的输出逐字一致，同一份声明总生成同一份；方言是 2020-12；根上只有 `$schema`、`common`、`plugin` 三项且封闭。
- 每个可携带的键在它的路径上，是字符串属性，带它在 `report` 里的说明；文档不能携带的键不在形状里。必填的三个键在 `required` 里，其余不在；每个对象封闭。
- 每个 `secrets` 分组排在所在分组的最后，并写明引用：IAM 那一组按 `plugin.iam.clientSecretRef` 给出的引用名，小原两组分别是 `xiaoyuan_dev_pulsar_token` 与 `xiaoyuan_office_pulsar_token`。段上有说明与归属；命名空间没有说明时只有归属，没有归属时没有说明。
- 按生成器用到的关键字（`type`、`properties`、`required`、`additionalProperties`、指向 `$defs` 的 `$ref`）核对：骨架通过；写错的键、文档不能携带的键、写成数组的取值与缺失的必填键各自被标出，并指出位置。取决于别的键的规则不标，留给 `validate`。
- 文档带 `$schema` 时照常解析，键记录与暂存文件都不带它；`$schema` 不是字符串时拒绝。`types` 子命令不再存在，调用它只打印用法行，退出码为 1。

### 19.6 证据

| 命令 | 结果 |
|---|---|
| `node --test tests/env-contract.test.mjs` | 25 通过 |
| 导入受影响模块的 20 个用例文件逐个运行 | 全部通过 |
| `pnpm check`（提交 `8613728d` 与随后的文档改动的工作树） | 通过：静态检查全部通过；单元测试 7844 个，7800 通过，0 失败，44 个按环境跳过，约 117 秒 |

### 19.7 风险与回退

- 没有与真实的编辑器核对。用例里的判定器只实现生成器用到的关键字，证明的是 schema 自身的一致与封闭，不是某一款编辑器的表现。管理员录入前应在自己的编辑器里用骨架试一次。
- 2020-12 方言：只支持 draft-07 的工具不认 `$defs`。VS Code 与 JetBrains 的当前版本支持，未实测。
- `$schema` 指向哪里由管理员定。仓库不公开时编辑器取不到远端的 schema，规范写的是把 schema 写到文档旁边、填相对路径；这一取法是 Agent 的判断，未经项目负责人确认。
- 回退：还原提交 `8613728d`，恢复类型声明与 `types`。

## 20. 第二次更新基线与计划改号

### 20.1 起因

§16 更新基线之后，`main` 又合入 8 个提交（`62c724d4` 至 `9029a6f1`）。其中 #869 登记了 CORP-DSH-PLAN-044，是[策略插件敏感目录与系统高危目录保护方案](2026-12-10-policy-sensitive-and-system-paths.md)，与本文在分支上用的编号相同，`check:docs` 报 `duplicate ID CORP-DSH-PLAN-044`。分支同时与 `main` 冲突，冲突的头上必需检查不运行。

### 20.2 做法

本地重放到 `main` 的 `9029a6f1`，不用网页更新基线，提交由钩子重签。冲突只在双方都改过的三个文件里，逐个按规则解；每解完一处，先确认工作树里没有冲突标记，再暂存并继续：

| 文件 | 冲突 | 解法 |
|---|---|---|
| `AGENTS.md` | 首部的版本号与日期 | 取较高的版本；版本相同时取较晚的日期 |
| `CHANGELOG.md` | `Unreleased` 的摘要段与分类条目 | 摘要段保留 `main` 新增的一句，再接本分支的句子；条目两边都留 |
| `docs/design/plugins/forge-engineering.md` | 版本与日期两行 | 取较高的版本 V1.6.0 与较晚的日期 2026-12-14 |

`packages/forge-core-iam/docs/local-mock-testing.md` 双方改的不是同一处，自动合并。重放后相对 `main` 的增删行，与重放前相对旧基线的增删行逐行对照，只在这四个文件上不同，不同的就是上表的解法与自动合并的结果。

### 20.3 计划改号

本文改为 CORP-DSH-PLAN-046，[桌面扩展统一通道实施方案](2026-12-13-desktop-extensions-single-lane.md)改为 CORP-DSH-PLAN-047。045、046、047 没有被 `main` 或在途 PR 占用；已合并的 CORP-DSH-PLAN-044 不动。引用两个编号的七个文件一并改：机制文档、平台架构里 ADR-39 与 ADR-40 两行、PLAN-026、PLAN-042、PLAN-043 与两份计划自身。编号从未进入 `main`，改号不进 CHANGELOG。两份计划各自的版本号递增一次，其余五份文档的改动并入本分支已经递增过的版本。

### 20.4 验收

| 命令 | 结果 |
|---|---|
| `git merge-base origin/main HEAD` | 等于 `origin/main` |
| `git log --merges --oneline origin/main..HEAD` | 空 |
| `node scripts/sensitive-scan/verify.mjs --base origin/main --head HEAD` | 重放的 19 个提交与改号的提交验签通过 |
| 重放前后增删行对照 | 只在 §20.2 列出的四个文件上不同 |
| `pnpm check` | 通过：静态检查全部通过；单元测试 7846 个，7802 通过，0 失败，44 个按环境跳过，约 102 秒 |

## 21. 第三次更新基线

### 21.1 起因

§20 的提交推送后不到一分钟，`main` 又合入 6 个提交（`98b34e22` 至 `afa09649`，桌面首装与安装器的改动，#970），PR 再次冲突，必需检查在冲突的头上不运行。

### 21.2 做法

分支重放到 `main` 的 `afa09649`，做法同 §20.2。

| 文件 | 情况 | 处理 |
|---|---|---|
| `docs/design/services/desktop-shell.md`（DESIGN-025） | 版本与日期两行在三个提交上冲突 | 取 `main` 的 V0.7.6 与 2026-12-15，再按 §16.2 的规则递增为 V0.7.7：合并后的内容包含两边的改动 |
| `.github/workflows/release-bundle.yml`、`scripts/init-enterprise-plugin.mjs`、`tests/init-enterprise-plugin.test.mjs`、`tests/desktop-shell-contract.test.mjs`、`services/forge-desktop/test/diagnostic.test.mjs` | 双方都改过，改的不是同一处，自动合并 | 由 §21.3 的 `pnpm check` 验证 |

重放后相对 `main` 的增删行，与 §20 那次重放的增删行逐行对照，只在 DESIGN-025 的版本与日期两行上不同。两份计划里引用的本分支提交号再次换成重放后的。

### 21.3 验收

| 命令 | 结果 |
|---|---|
| `git merge-base origin/main HEAD` | 等于 `origin/main` |
| `git log --merges --oneline origin/main..HEAD` | 空 |
| `node scripts/sensitive-scan/verify.mjs --base origin/main --head HEAD` | 重放的 20 个提交与整理提交验签通过 |
| 重放前后增删行对照 | 只在 DESIGN-025 的版本与日期两行上不同 |
| `pnpm check` | 通过：静态检查全部通过；单元测试 7879 个，7835 通过，0 失败，44 个按环境跳过，约 116 秒 |

## 22. 复审阻断项与工程问题修复（2026-12-15）

### 22.1 处理项

针对 PR #954 复审指出的 2 项阻断性缺陷、3 项工程/安全问题及 1 项测试展开顺序问题逐项修复：

1. **`--config-from-env` 与 `--config-json` 等价（Blocker 1）**：`readReleaseConfiguration` 在传入 `env` 时同步解析 `HELUO_RELEASE_CONFIG` 并把文档传给 `buildInputsOfDocument`，`buildEmployeePackage` 将禁止同时传入 `--license` / `--companions-npm-registry` 的 `BAD_ARGUMENT` 校验覆盖到 `input.env !== undefined`（且先于读取与删暂存文件执行），确保三入口构建输入与校验语义一致。
2. **JSON Schema 祖先 `required` 与非空约束（Blocker 2）**：`scripts/env-contract.mjs` 的 `schema()` 在 `objectOf` 与两级部分/根对象上沿对象树向上汇总 `required`（`$` 根对象要求 `common`、`plugin`；`common` 要求 `build`；`plugin` 要求 `iam`），并为 `required: true` 叶子补充 `minLength: 1` 与 `pattern: "\\S"`；重新生成 `docs/contracts/release-config.schema.json`。
3. **`stage` 按 `sensitivity` 分层注册遮盖（Major 3）**：`scripts/env-contract.mjs` 的 `stage()` 改为按声明的 `sensitivity` 注册 `::add-mask::`——`secret` 非空即注册（含短于 8 字符的密钥），`private` 保留 `>= 8` 字符阈值，`public`（如许可证标识）不再注册。
4. **`checkReleaseBundleWorkflow` 校验全步骤与路径一致（Major 4）**：`scripts/lib/repo-rules.mjs` 复用 `stepLines(lines, build)` 检查整个构建步骤（取消前 8 行窗口限制），校验 `stage` 与 `build` 同作业且满足 `stage < build < cleanup`，并断言 `--config-json` 路径等于 `stage --output` 写出的暂存文件路径。
5. **剥离无关超时放宽改动（Major 5）**：还原 `scripts/lib/cli-registration.mjs`、`tests/iam-cli-registration.test.mjs`、`CHANGELOG.md` 与 `PLAN-047` 中将 `verifyLauncher` `--version` 超时从 5 秒放宽至 15 秒的改动（相对 `origin/main` 不再改动 `cli-registration.mjs` 及其测试）。
6. **测试辅助对象展开顺序修复（P3）**：`tests/build-employee-package.test.mjs` 中 `build` 辅助函数改为先展开 `...builds` 再展开 `...source`，避免调用方传入的 `buildPublicReleaseImpl`（含 `calls` 记录）被覆盖。

### 22.2 校验与未验项

- 补齐上述 6 项对应的回归用例：`tests/build-employee-package.test.mjs`、`tests/env-contract.test.mjs` 与 `tests/check-repo.test.mjs`。
- 待本轮全量 `pnpm check` 与提交验签通过后记录最终结果；真实工作流实跑仍按 §17 裁定留待合入后执行。
