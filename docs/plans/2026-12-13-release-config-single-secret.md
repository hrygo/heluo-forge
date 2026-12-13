# 发布配置单一 Secret 实施方案

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-PLAN-044 |
| 文档名称 | 发布配置单一 Secret 实施方案 |
| 版本 | V0.1 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 负责 | 项目负责人（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-13 |
| 门禁 | 合入前：草稿 PR 的必需检查通过。首次出包前：管理员把发布配置文档保存为环境 Secret `HELUO_RELEASE_CONFIG`。首次出包后：核对步骤摘要与回执列出的键名，再删除旧的逐键 Secret 与 Variable |

规范正文见 [CI 环境变量与私有配置规范](../engineering/env-and-private-config-conventions.md)（下称规范），本文记录裁定、受影响的路径、步骤、切换与验收。配置在包与终端上的载体不变，见[企业配置声明与读取机制](../architecture/enterprise-config.md)（下称机制文档）与[企业配置单一声明与统一载体实施方案](2026-12-10-enterprise-config-single-source.md)（CORP-DSH-PLAN-043）。

并入同一任务分支的后续变更由[桌面扩展统一通道实施方案](2026-12-13-desktop-extensions-single-lane.md)（CORP-DSH-PLAN-045，[ADR-40](../architecture/platform-architecture.md#14-架构决策记录)）记录：研发套件与小原并入扩展登记表，仓库变量 `HELUO_WITH_ENGINEERING` 由文档的 `HELUO_DESKTOP_EXTENSIONS` 里的一项 `engineering` 取代；员工包不再写 `install.desktopExtensions`，列出的扩展由员工包作业各构建一次、随包交付，终端的插件资产只有企业底座。§3 第二项裁定、§4「落点」、§5.3、§5.4、§6、§7.2 第 2 步、§8.2 至 §8.3 与 §9 里涉及研发套件开关、包内扩展声明与小原键的描述是当时的记录；管理员切换以 PLAN-045 §8.2 为准。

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
- 随公版交付的独立制包器与本机 `KEY=VALUE` 文件的去留（[#901](https://github.com/hrygo/heluo-forge/issues/901)）。本机文件与环境来源两个入口保留给本地演练与用例。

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

裁定之内的实现选择由 Agent 作出，列出供审阅：

| 选择 | 理由 |
|---|---|
| 工作流在构建之前加一个暂存步骤，构建不直接读 Secret | 构建原有的环境入口要求每个键是一个环境变量，把整份文档交给它就得在脚本里展开。暂存步骤单独一个进程读 Secret，校验后写成 `0600` 文件；构建步骤的环境里没有配置取值。这一项改变了 2026-11-24 确认的「配置值只存在于构建进程内存」口径，尚待项目负责人确认（§10） |
| 暂存步骤为每个不短于 8 个字符的取值登记遮盖 | runner 只遮盖 Secret 的整串取值。单独印出的一个键的取值不会被遮盖；过短的取值登记为遮盖会把 `true` 这样的词从之后每一行日志里划掉 |
| 文档只携带声明里 `ci` 为真的 49 个键，其余写入即拒绝 | Gitee、Nacos 与 `HELUO_IAM_CLIENT_SECRET_FILE` 不进员工构建。拒绝并点名比悄悄忽略好定位，也不给人“文档什么都能放”的印象 |
| 以文档为来源时，构建拒绝再收到许可、研发套件与伴随包源三个选项 | 两处都能给，就说不清哪处算数 |
| 扩展的角色与包名作为登记表并入声明，不再留单独的文件 | 角色与包名的对应不是取值；声明本来就是键的唯一来源 |
| 环境来源（`--config-from-env`）与本机文件（`--config`）保留 | 本地演练与既有用例在用；去留随 #901 |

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

环境里现在有 19 个环境 Secret：17 个是逐键保存的配置，2 个是旧 JSON 形态（§8.3）。逐键保存的 17 个，加上仓库 Variable 里的两个构建输入与扩展开关，是重现当前发版结果所需的键：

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
| 暂存文件改变了「不落临时文件」的口径，待项目负责人确认 | [桌面打包计划](2026-11-19-desktop-bundle-packaging.md)在 2026-11-24 确认的口径是配置值只存在于构建进程内存。现在整份文档在作业期间是 runner 临时目录里的一个 `0600` 文件 | 取舍：构建步骤及其子进程的环境里不再有任何配置取值，而此前 46 个键都在构建步骤的环境里，由每个子进程继承。文件不进制品与 artifact，随作业的 runner 销毁。要保持原口径，须把 Secret 直接映射给构建步骤并由构建自己读环境变量，代价是全部子进程重新继承整份文档 |
| 工作流未实跑 | 暂存步骤、遮盖与 `--config-json` 只有离线用例；GitHub runner 上对多行 Secret 的传递未实测 | 步骤 4 的第一次出包就是实测；失败在暂存步骤，不产出任何制品 |
| 技能管理器不再默认随包 | 仓库原来替每个企业启用了它。文档不写 `HELUO_DESKTOP_EXTENSIONS`，员工包与桌面安装包就不带它 | §8.2 把它列为必写项；步骤摘要会显示这个键有没有给 |
| 取值读不回 | 从逐键 Secret 变成一份文档，管理员仍拿不回已保存的取值，改动只能整份覆盖 | 在仓库外保存文档副本；重录前确认 17 个取值的来源仍在 |
| 明文 Variable 可能带过真实令牌 | `HELUO_XIAOYUAN_DEV_CONFIG` 与 `HELUO_XIAOYUAN_OA_CONFIG` 是明文，只核对了名字，没有读取值 | 由项目负责人判断是否轮换其中的令牌，再删除 |
| 过短的取值没有遮盖 | 不短于 8 个字符才有遮盖；更短的取值若被某个步骤印出来，日志里看得到 | 工作流与构建都不输出取值，报错只点名键名；这是兜底之外的兜底，不作为保护手段 |
| 旧条目与新文档不一致 | 删除旧 Secret 之前，环境里同时存在两套取值 | 只有一套被读取。回退到旧提交之前不要删除（§8.1） |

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
