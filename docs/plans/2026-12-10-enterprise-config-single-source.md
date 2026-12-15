# 企业配置单一声明与统一载体实施方案

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-PLAN-043 |
| 文档名称 | 企业配置单一声明与统一载体实施方案 |
| 版本 | V0.11 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 负责 | 项目负责人（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-15 |
| 门禁 | 每个步骤独立验证后合入；步骤 2 至 5 另需目标机的安装、首启与首次企业登录证据 |

规范正文见 [CI 环境变量与私有配置规范](../engineering/env-and-private-config-conventions.md)（下称规范）。前序批次与差距编号见 [CI 环境变量统一实施方案](2026-12-09-env-and-private-config-standardization.md)（下称前序计划）。本文记录裁定、目标链路、受影响的路径、步骤与验收，接手前序计划未交付的批次 3 与批次 4。目标形态的分类、载体与防护范围写在[企业配置声明与读取机制](../architecture/enterprise-config.md)（下称机制文档）。

步骤 1 里的映射块生成与同步检查，以及 §5.1 与 §6.1 描述的 `channel`、`job` 两个属性，已由[发布配置单一 Secret 实施方案](2026-12-13-release-config-single-secret.md)（CORP-DSH-PLAN-044）取代：取值改由环境里的一个 Secret、一份发布配置文档给出，工作流不再逐键映射。本文其余步骤不受影响，正文保留为当时的记录。

步骤 4 新增的管理员命令 `heluo-forge credential set` 与步骤 5 里「令牌留空出包、由管理员预置引用」的形态，已由[桌面扩展统一通道实施方案](2026-12-13-desktop-extensions-single-lane.md)（CORP-DSH-PLAN-045）取代：不是 IAM 客户端密钥的密钥只随员工包交付，由安装器经插件 CLI 的内部入口写入，`credential set` 按未知命令拒绝；小原是否随包改由文档的扩展列表决定（现在是 `common.build.desktopExtensions`），列出时 9 个键必须齐全。§5.4 的命令说明、§7.4 第 2 项、§7.5 里令牌可选的描述，以及 §9 验收矩阵里「令牌键留空出包、用 `credential set` 预置」与「安装不带密钥的包后预置」两行是当时的记录，不再适用。

步骤 1 的声明示例与各节里的 `HELUO_<模块>_<键>` 键名、`field` 与 `path` 两个属性，已由[发布配置单一 Secret 实施方案](2026-12-13-release-config-single-secret.md#18-键只以文档路径为名)（CORP-DSH-PLAN-044 §18）取代：键的属性名就是它在文档的段里的路径，没有 `path`，`field` 只在落点不是键自己的路径时写；以 `HELUO_` 开头的名字只剩承载文档的 `HELUO_RELEASE_CONFIG` 与各插件自己的运行时变量。本文的声明示例保留为当时的记录。

> 编制依据：2026-12-10 对任务分支 `feat/ci-env-private-config`（提交 `01e50255`）上声明、出包、安装器、桌面壳、底座、各插件与凭据存储的只读核验，以及 `main` 的提交 `d2e22990` 上 #857 对同一批文件的改动。§3 的裁定由任务提出人于 2026-12-10 作出，其中取值入口与独立制包器两项在同日步骤 1 首版之后作出。未触发发布工作流，未在目标机安装，已投放终端的现状未核验。
>
> 关联文档：[企业配置声明与读取机制](../architecture/enterprise-config.md)、[安装期网络区域判定与消费机制](../architecture/network-zone.md)、[桌面壳设计](../design/services/desktop-shell.md)、[IAM 设计](../design/plugins/forge-iam.md)、[企业底座设计](../design/plugins/forge-enterprise.md)、[DSH 插件高阶规范](../engineering/dsh-plugin-conventions.md)、[SQLite 存储规范](../engineering/sqlite-storage-conventions.md)、[IAM 凭据接入指南](../../packages/forge-core-iam/docs/credential-access.md)、[机密客户端接入契约](../contracts/iam-client-auth-isolated.md)、[Nacos 技能契约](../contracts/nacos-skills.md)、[桌面打包计划](2026-11-19-desktop-bundle-packaging.md)。

## 1. 交付目标

**CI 给出的信息只在一个文件里声明键；出包时写进一个配置文件和一份密钥清单；运行时非密钥经底座对象按命名空间读取，密钥经凭据库按引用读取。**

| 交付内容 | 状态 | 步骤 |
|---|---|---|
| 声明收拢为一个文件，Nacos 的 5 个键一并登记；工作流映射块由声明生成 | 已实现，草稿 PR 待审 | 1 |
| 出包写统一配置文件；安装器、桌面壳与站点包改读它；四个侧车文件删除 | 已实现，草稿 PR 待审；目标机未验 | 2 |
| IAM 与底座改读统一配置文件；底座按命名空间公布；IAM 的 CI 取值不再写进补丁行 | 已实现，草稿 PR 待审；目标机未验 | 3 |
| 密钥清单贯通安装器与凭据库；IAM 客户端密钥的流程并入 | 已实现，草稿 PR 待审；目标机未验 | 4 |
| 小原的键展平为 9 个标量；令牌走密钥清单；插件读底座公布的命名空间 | 已实现，草稿 PR 待审；目标机未验 | 5 |

范围是统一构建产出的员工包，以及它的安装、首启与运行。

不在范围：

- 运行时进程环境变量的命名与改名，见规范 §1.2。
- 伴随清单 `companions.json` 与 `companions/`（#857）。它记录随包的安装包与摘要，不是 CI 给出的配置。
- 随公版交付的独立制包器与只走本机文件的密钥键 `HELUO_IAM_CLIENT_SECRET_FILE`。它们不是取值入口，退役的范围与风险见 [#901](https://github.com/hrygo/heluo-forge/issues/901)；IAM 与各插件继续接受行配置，作为覆盖层，见 §5.3。
- Nacos 的交付方式。它的 5 个键在步骤 1 收进统一声明，但不并入员工构建，继续作为技能管理器独立包的输入。
- 包内密钥的加密密钥如何下发（#437）。清单沿用现有的信封，见 §5.4。
- 市场插件。它没有底座门禁，令牌取自进程环境，另见 [#891](https://github.com/hrygo/heluo-forge/issues/891)。

开工前提：#784 合入 `main`。它交付的规范、前序计划与环境来源的键表是本文的起点。

## 2. 基线差距

| 编号 | 差距 | 实施动作 | 步骤 |
|---|---|---|---|
| D1 | 声明分散在三个包的 `src/private-config.mjs` 与 `scripts/lib/` 的三张表里；小原与 Nacos 的 7 个键没有归包 | 声明收拢为一个文件 | 1 |
| D2 | 工作流映射与配置文件模板手工维护，靠检查器发现漂移 | 映射块由声明生成，检查器比对生成物；模板删除，见 §3 | 1 |
| D3 | CI 给出的非密钥有四类落点：插件补丁行、三个桌面侧车文件、区域规则文件 | 一个统一配置文件 | 2 |
| D4 | 插件从各自的行配置取企业取值，没有按归属的命名空间；测试与模拟要逐个拼行配置 | 底座按命名空间公布，IAM 读同一份文件 | 3 |
| D5 | 只有 IAM 客户端密钥有交付流程；没有通用的密钥清单，也没有按引用写凭据的管理员命令（规范 G3） | 密钥清单、通用命令，IAM 的流程并入 | 4 |
| D6 | 小原的两个键取 JSON 值，令牌以明文写在插件包内（规范 G1、G2） | 展平为 9 个标量，令牌走清单 | 5 |
| D7 | Nacos 的 5 个键留在工具侧名单，不在任何声明里（规范 G1） | 键收进统一声明；交付方式不变 | 1 |

证据位置：`scripts/lib/release-config.mjs`、`scripts/lib/private-bundle.mjs` 的 `injectPatchConfig`、`scripts/build-employee-package.mjs` 的 `buildEmployeePackage`、`services/forge-desktop/src/first-run.mjs` 与 `updater.mjs`、`scripts/init-enterprise-plugin.mjs` 的 `provisionClientSecret`、`packages/forge-enterprise-bundle/src/base.mjs`。

## 3. 裁定记录

| 事项 | 裁定 | 依据与状态 |
|---|---|---|
| 扩展对底座的依赖 | 所有扩展都依赖企业底座 | 任务提出人 2026-12-10 确认的原则。不经底座独立运行的回落不再需要 |
| 信息的分类 | CI 给出的密钥进凭据库，按归属分命名空间；其余进底座对象，按归属分命名空间；没有归属的放顶层 | 任务提出人 2026-12-10。落地形式见 §4 与 §5 |
| 声明的位置 | 仓库只声明键，全部写在 `services/forge-desktop/enterprise-config.mjs`；取值只在 CI 里 | 任务提出人 2026-12-10。桌面壳不进 profile，底座运行期不导入声明，只对统一配置文件做结构校验 |
| IAM 的配置来源 | IAM 直接读统一配置文件；IAM 就绪后底座读同一份文件并公布 `iam` 命名空间 | 任务提出人 2026-12-10。全链路只有一个载体；IAM 的读取方式随步骤 3 写进它的详细设计 |
| 侧车文件 | 并入统一配置文件，随步骤 2 一次到位 | 任务提出人 2026-12-10 |
| 工作流映射与配置文件模板 | 映射块由声明生成，检查器校验生成物与声明一致。模板的生成见下一行 | 任务提出人 2026-12-10。取代前序计划批次 1 里「模板保持手工维护」的做法 |
| 取值的入口 | 只有 GitHub CI，没有发布机。配置文件模板连同它的生成与检查一并删除，生成物只留工作流的映射块；`report` 输出每个键的说明，是管理员录入时对照的唯一清单 | 任务提出人 2026-12-10，在步骤 1 首版之后。`description` 因此改为必填并受加载自检 |
| 独立制包器与 `HELUO_IAM_CLIENT_SECRET_FILE` | 另立 [#901](https://github.com/hrygo/heluo-forge/issues/901) 退役，不在本文范围。步骤 1 只把它们移出统一构建的文档，不改它们的代码 | 任务提出人 2026-12-10，在步骤 1 首版之后 |
| Nacos 的键 | 不并入员工构建。5 个键收进统一声明，继续作为技能管理器独立包的输入，交付方式不变 | 任务提出人 2026-12-10。规范 §10 第一项的裁定；[Nacos 技能契约](../contracts/nacos-skills.md)已确认的预置要求保持 |
| 市场插件 | 由 [#891](https://github.com/hrygo/heluo-forge/issues/891) 补齐底座门禁，令牌改走凭据库；不在本文范围 | 任务提出人 2026-12-10。它是唯一不依赖底座的扩展 |

## 4. 目标链路

| 环节 | 做什么 | 产物 |
|---|---|---|
| 声明 | 一个文件登记每个键的归属、类别、落点、映射到哪个作业与说明；不含取值 | 键的清单 |
| 生成 | `node scripts/env-contract.mjs write` 按声明写出工作流的映射块；`report` 列出每个键与它的说明，管理员照它在 `release-bundle` 环境里录入 | `release-bundle.yml` 的两段映射块 |
| 出包 | 工作流把环境里的取值映射给构建步骤；构建按声明解析与校验；非密钥写进统一配置文件；密钥各写一个加密文件并列入密钥清单 | `enterprise-config.json`、`secrets/` |
| 安装 | 核对摘要；统一配置文件复制到 profile 根目录；按密钥清单写入凭据库后删除密钥文件；探测网络区域并写区域记录 | profile 里的统一配置文件、凭据库记录、区域记录 |
| 运行 | 桌面壳启动时从校验过的包目录读统一配置文件；IAM 读 profile 里的那一份；底座读同一份并公布各命名空间；插件读底座对象与凭据库 | 底座对象上的命名空间 |

```mermaid
flowchart LR
  D["声明<br/>只有键"] -->|生成映射块| W["发布工作流"]
  D --> B["出包"]
  V["release-bundle 环境<br/>Secret 与 Variable"] -->|映射| W
  W --> B
  B --> P["员工包<br/>enterprise-config.json 与 secrets/"]
  P -->|启动时从校验过的包目录读取| S["桌面壳"]
  P -->|安装器复制到 profile| C["profile 里的统一配置文件"]
  P -->|安装器写入| K["凭据库"]
  C --> I["IAM"]
  C --> E["企业底座"]
  E -->|forgeEnterpriseBase.命名空间| R["插件"]
  K -->|ctx.credentials| R
```

CI 给出的每个键按归属落到一处：

| 类别 | 去向 | 运行时的读取入口 |
|---|---|---|
| 密钥 | 凭据库。IAM 客户端密钥沿用带绑定的保留记录域，引用名取自 `clientSecretRef`；其余密钥的引用名为 `<命名空间>_<字段>` | `iam-client-secret-source` 端口，或 `ctx.credentials.resolve(引用)` |
| 有归属的非密钥 | 统一配置文件的 `config.<命名空间>` | `forgeEnterpriseBase.<命名空间>` |
| 没有归属的非密钥 | 网络区域的两个入口供安装器探测；底座公布的 `network` 取自探测记录，保持现状 | `forgeEnterpriseBase.network` |
| 只在出包时用的输入 | 命令行参数，不进终端 | 无 |
| 终端上用户可改的设置 | 插件的行配置，例如 Gitee 的命令行路径与超时 | `apply(ctx, config)` |

## 5. 文件与接口

### 5.1 声明

`services/forge-desktop/enterprise-config.mjs` 导出 `ENTERPRISE_CONFIG`，按命名空间组织。它是纯数据模块，不导入其他包的源码；取值的校验由出包脚本导入所属插件的校验器完成，与现状相同。

| 层级 | 属性 | 含义 |
|---|---|---|
| 命名空间 | `owner` | 所属包；没有归属时为空 |
| 命名空间 | `keys` | 该命名空间声明的键 |
| 键 | `sensitivity`、`kind`、`required`、`channel`、`description` | 与规范 §4.1 相同 |
| 键 | `field` | 落点，相对命名空间；安装器读取的键以 `install.` 开头。随员工包交付的密钥也写它，只说明这个密钥填哪个字段，不写进任何文件 |
| 键 | `ref`（同时写 `field`，引用名为 `<命名空间>_<字段>`）或 `refField`、`validate` | 密钥必填，与规范 §4.1 相同 |
| 键 | `ci`、`reason` | 是否映射进工作流；不映射时写原因 |
| 键 | `job` | 映射到哪个作业，缺省为员工包作业 |
| 键 | `legacy` | 旧形态标记；带标记的键不经字段自检，见下文 |

```js
// services/forge-desktop/enterprise-config.mjs，示意，只列键
export const ENTERPRISE_CONFIG = Object.freeze({
  iam: {
    owner: '@heluo/forge-core-iam',
    keys: {
      HELUO_IAM_AUTH_MODE: { field: 'authMode', sensitivity: 'private', kind: 'enum', required: true, description: '…' },
      HELUO_IAM_CLIENT_SECRET: { refField: 'clientSecretRef', sensitivity: 'secret', kind: 'text', validate: nonEmptySecret, description: '…' },
    },
  },
  xiaoyuan: {
    owner: '@heluo/forge-plugin-xiaoyuan',
    keys: {
      HELUO_XIAOYUAN_DEV_API_BASE_URL: { field: 'dev.apiBaseUrl', sensitivity: 'private', kind: 'url', description: '…' },
      HELUO_XIAOYUAN_DEV_PULSAR_TOKEN: { field: 'dev.pulsarToken', ref: 'xiaoyuan_dev_pulsar_token', sensitivity: 'secret', kind: 'text', validate: nonEmptySecret, description: '…' },
    },
  },
  desktop: {
    owner: '@heluo/forge-desktop',
    keys: { HELUO_DESKTOP_UPDATE_URL: { field: 'update.feedUrl', sensitivity: 'private', kind: 'url', description: '…' } },
  },
  network: {
    owner: null,
    keys: { HELUO_NETWORK_ZONE_DEV_DOP: { field: 'install.networkZones.dev', sensitivity: 'private', kind: 'url', description: '…' } },
  },
});
```

声明加载时自检，不通过即失败：

- 键名在全部声明中唯一，并符合规范 §3.2。
- 命名空间是小驼峰。公布时与底座对象保留名的冲突由 §5.3 的结构校验拦截。
- 密钥有引用与校验函数；不映射的键写明原因；每个键都有说明。
- 带旧形态标记的键不参加上述自检中关于落点的各项，仍须键名合法、唯一且有说明。

并入这一个文件的现有声明：三个包的 `src/private-config.mjs`，`scripts/lib/release-config.mjs` 里的 `BUILD_INPUTS`、`PACKAGE_INPUTS` 与 `LEGACY_RELEASE_KEYS`，以及 `scripts/lib/nacos-release.mjs` 的 `NACOS_ENV_MAP`。后两者改为从声明派生的导出，读取方不变。Nacos 的 5 个键登记在 `nacos` 命名空间下，不映射进工作流，只供技能管理器独立包的制包读取。

生成物只有映射块：`.github/workflows/release-bundle.yml` 里带注释标记的映射块，属于声明给了配置密钥的作业。小原的 9 个键归员工包作业之后只有这一段，Windows 桌面作业不再映射任何配置键。管理员录入时对照的清单由 `node scripts/env-contract.mjs report` 输出，每个键的说明来自声明。

构建自身的输入（许可证、是否带研发包、伴随包的 npm 源）仍以命令行参数传入。前两个的映射行手写在标记块之外，登记为 Variable；伴随包的 npm 源是内网地址，登记为 Secret，映射行在生成的块里。

### 5.2 统一配置文件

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
      "presentation": { "iamDisplayName": "集团统一认证" }
    }
    // desktop.iam 只在允许内网 HTTP 且有 HTTP 端点时出现
  },
  "install": {
    "networkZones": { "dev": "http://devops.corp.example", "office": "http://devopsbg.corp.example" }
  }
}
```

规则：

- `config` 下的每个命名空间，就是所属插件过去在补丁行里收到的那个对象，字段名与形态不变。`config.iam` 是已经做过 `allowInsecureHttp` 改写之后的运行形态。
- 没有取值的命名空间与子项不写。密钥的取值不进这个文件，出包时自检。
- `install` 段只给安装器。网络区域的两个入口写在这里，安装器据此探测并写区域记录，探测算法不变。
- 包内那份与其余包内文件权限相同，并列入 `SHA256SUMS`：Linux 的 deb 以 root 安装员工包，运行桌面壳的账号要读得到。安装器先核对它在 `SHA256SUMS` 里的那一行，再以 `0600` 复制到 profile 根目录。
- 在开发机上模拟企业环境，只需在 profile 根目录放一份合成取值的文件，并用管理员命令把合成密钥写进重定向的凭据库目录（`HELUO_FORGE_STORE_DIRECTORY`）。

### 5.3 底座对象与读取次序

`forgeEnterpriseBase` 在现有的 `contractVersion`、`packageName`、`version`、`profile`、`network` 之外，增加统一配置文件 `config` 段里的每个命名空间。这五个名字是保留名。

底座读 profile 里的统一配置文件，只做结构校验，不对照声明：

- 文件是常规文件，不超过 256 KiB，是 JSON 对象，`schema` 等于 `heluo-enterprise-config/1`。
- `config` 是对象；命名空间名匹配 `/^[a-z][A-Za-z0-9]*$/` 且不是保留名；每个命名空间是对象，值只含 JSON 标量、数组与对象。
- 通过时原样公布并深冻结。不通过时不公布任何命名空间，记一条不含取值的日志 `ENTERPRISE_CONFIG_INVALID`。文件不存在时与现在相同，只有身份字段与 `network`。

`contractVersion` 保持 `1`。各门禁行注入的 `forgeEnterpriseBase@0.1.0` 别名随底座的包版本公布，本文不改版本。

读取次序：

- IAM 注入 `profileContext`，读 profile 里的统一配置文件的 `config.iam`，与行配置深合并后交给现有校验器。对象逐层合并，数组与标量整体覆盖。
- 其余插件读取 `forgeEnterpriseBase.<命名空间>`，与行配置深合并后交给自己的校验器。
- 行配置里显式写出的字段覆盖统一配置文件里的同名取值。这与现在 profile 级补丁覆盖包内补丁的次序一致；企业取值是否应当优先是另一个决定，本文不改。
- 文件不存在时各插件按现状运行。文件存在但 IAM 那一段通不过校验时，IAM 拒绝加载，底座随之不公布，与现在行配置非法的结果相同。

`credentials.<命名空间>` 在实现上是引用名的命名空间前缀，不新增接口。IAM 客户端密钥保持在它的保留记录域里，经专用端口读取。

### 5.4 密钥清单与管理员命令

员工包根目录下的 `secrets/` 存放清单与密钥文件，都列入 `SHA256SUMS`。密钥文件是 `0600`；清单只有名称、摘要与绑定信息，以普通文件权限写出，Linux 的 deb 以 root 安装它，运行安装器的账号要读得到：

```jsonc
// secrets/secrets-delivery.json
{
  "schema": "heluo-secrets-delivery/1",
  "secrets": [
    {
      "plugin": "@heluo/forge-core-iam", "namespace": "iam", "ref": "corp-iam-client-secret",
      "file": "iam-client-secret.txt", "cipher": "aes-256-gcm", "sha256": "…", "bytes": 0,
      "binding": { "discoveryUrl": "https://iam.corp.example/.well-known/openid-configuration", "issuer": null, "clientId": "dsh-desktop", "clientAuthMethod": "client_secret_basic", "clientSecretRef": "corp-iam-client-secret", "previousIssuers": [] }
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
| 清单 | 字段沿用规范 §5.5，另加 `namespace` 与 `cipher`。`binding` 由所属插件解释，IAM 的绑定字段原样放入 |
| 文件 | 每个密钥一个文件。IAM 的文件名不变，其余为 `<命名空间>-<字段>.txt` |
| 信封 | 沿用 `heluo-client-secret/2` 的 AES-256-GCM 信封与密钥派生；附加认证数据绑定清单的 schema、插件名与引用名，IAM 另绑定客户端与端点 |
| 防护范围 | 包内只有密文。解密密钥材料写在安装器里并随包分发，所以它防的是包被解包或转发后的直接读取，不是对持包人的保密。密钥如何另行下发属于 #437 |
| 写入 | IAM 那一条走现有的 `client-secret set`，含 Discovery 解析、换绑定与失败诊断。其余各条走新增的管理员命令 |
| 清理 | 写入成功后删除密钥文件；任何失败都保留失败的那一条及后面的文件，并以错误码中止。Linux 的 deb 保留密文（#833），交付位于系统包内时不删除 |
| 兼容 | 没有清单、只有 `client-secret.json` 的旧包按原流程处理 |
| 标志 | 清单非空即 `secretEmbedded` 为真，`deliveredSecrets` 逐条列出 `<命名空间>.<字段>`；`clientSecretEmbedded` 只表示 IAM 那一条。没有 `secretEmbedded` 的旧包与旧回执按 `clientSecretEmbedded` 判断。站点资格、桌面回执与草稿终检改按清单判断 |

新增管理员命令 `heluo-forge credential set --ref <引用> [--if-unchanged]`：

- 取值只从标准输入读，非空；标准输入是终端时拒绝。
- 引用名符合凭据存储的规则，即字母、数字与下划线，不以数字开头。
- `--if-unchanged` 在取值与已存的一致时不重写，安装器带这一项调用。
- 与 `client-secret set` 用同一个凭据库目录的解析规则。
- 它是管理员预置命令，不使用员工身份；插件运行时仍经 `ctx.credentials` 读取。

安装器的 JSON 结论增加 `secrets`，只列引用名与每条的状态。

## 6. 受影响的路径与行为变化

### 6.1 声明与生成物

| 路径 | 变化 |
|---|---|
| `services/forge-desktop/enterprise-config.mjs` | 新增，唯一的声明 |
| `packages/forge-core-iam/src/private-config.mjs`、`packages/forge-plugin-gitee/src/private-config.mjs`、`services/forge-desktop/src/private-config.mjs` | 删除，内容并入声明 |
| `scripts/lib/release-config.mjs` | 只保留从声明派生的函数与各段的构造函数；三张手工表删除；加载时自检声明 |
| `scripts/lib/nacos-release.mjs` | `NACOS_ENV_MAP` 改为从声明派生 |
| `scripts/lib/release-workflow.mjs` | 新增：渲染映射块，比对已提交的生成物，按标记重写映射块 |
| `scripts/env-contract.mjs` | 新增 `write` 与 `check-sync`，后者取代 `check-template`；`report` 输出每个键的说明 |
| `scripts/lib/repo-rules.mjs` | 工作流映射的集合检查不变；另做生成物比对，并检查标记块之外没有已声明键的引用 |
| `.github/workflows/release-bundle.yml` | 两段映射块改为生成物；映射集合不变，块内按声明次序排列 |
| `deploy/private-bundle.env.example` | 删除。取值只经 CI 录入，仓库不再提供配置文件模板 |
| `tests/env-contract.test.mjs`、`tests/check-repo.test.mjs` | 断言随声明位置与生成物重写；`tests/build-employee-package.test.mjs` 只改导入；`tests/employee-skills-boundary.test.mjs` 的断言不变 |

### 6.2 出包、安装器与桌面壳

| 路径 | 变化 |
|---|---|
| `scripts/build-employee-package.mjs` | `buildEmployeePackage` 写统一配置文件，停止写四个侧车文件；`addDesktopExtensions` 对区域规则的存在性检查改看统一配置文件 |
| `scripts/lib/private-bundle.mjs` | 员工构建不再向 `heluo-iam` 行注入 CI 取值，`heluo-xiaoyuan` 行只注入 `enabled: true`；`injectPatchConfig` 留给历史组合包，独立制包器的退役见 #901 |
| `scripts/init-enterprise-plugin.mjs` | 读包内的统一配置文件并复制到 profile；`readNetworkZoneRules` 改读 `install.networkZones`；`provisionClientSecret` 扩为按清单逐条处理；各条安装分支都调用 |
| `services/forge-desktop/src/first-run.mjs` | `readDesktopIamPolicy` 与 `readDesktopPresentation` 改读统一配置文件；`inspectEmployeePackage` 的必需覆盖项随之调整 |
| `services/forge-desktop/src/updater.mjs` | `readUpdateConfig` 改读统一配置文件 |
| `scripts/build-site-package.mjs` | 更新通道改读统一配置文件；含密钥的判断改按清单 |
| `scripts/stage-desktop-payload.mjs`、`scripts/build-desktop-installer.mjs`、`scripts/write-desktop-receipt.mjs`、`scripts/verify-draft-release.mjs`、`scripts/lib/desktop-update-feed.mjs` | 密钥文件的核对改按清单；标志按 `secretEmbedded` 读，没有时按 `clientSecretEmbedded` |
| `scripts/release-delivery.mjs` | 员工构建经它写 `secrets/` |

### 6.3 运行时

| 路径 | 变化 |
|---|---|
| `packages/forge-core-iam/src/index.mjs`、`config.mjs` | 注入 `profileContext`；读统一配置文件的 `iam` 段，以原始行配置为覆盖层深合并；新增受校验字段 `configFrom` |
| `packages/forge-core-iam/src/enterprise-config-file.mjs` | 新增：运行期唯一的读取与解析入口，经子路径 `@heluo/forge-core-iam/enterprise-config` 导出 |
| `packages/forge-enterprise-bundle/src/namespaces.mjs`、`base.mjs` | 从 IAM 的入口读统一配置文件，结构校验后公布各命名空间并深冻结 |
| `scripts/lib/private-bundle.mjs`、`scripts/release-delivery.mjs`、`scripts/build-employee-package.mjs` | `iamConfigCarrier`：员工构建指明 IAM 行以统一配置文件为载体，行里只留 `configFrom`；默认仍是补丁行 |
| `packages/forge-core-iam/bin/heluo-forge.mjs` 与凭据存储包的导出 | 新增 `credential set` |
| `packages/forge-plugin-xiaoyuan/src/index.mjs`、`config.mjs`、`connection-settings.mjs`；`deployment-environments.mjs` 删除 | 连接信息改读 `forgeEnterpriseBase.xiaoyuan`，以原始行配置为覆盖层；令牌在每次连接时按引用读；删除 `private-environments.json` 与启动时的写入 |
| `scripts/stage-desktop-payload.mjs`、`scripts/stage-release-employee-package.mjs` | 前者只在 Windows x64 保留小原插件，其余目标把插件连同令牌与连接信息从员工包副本里拿掉；后者说出员工包是否带小原插件，供 Windows 作业决定取不取 Pulsar SDK |

Gitee 与 DevOps 的行配置在员工包里本来就是中性的，不改。现在读底座对象内容的只有 DevOps 与 DevOps 工作台，读的都是 `network.entry`，不受影响。技能管理器在员工包里不带 Nacos 取值，步骤 1 只改它的键名声明位置。

### 6.4 文档

| 文档 | 变化 | 步骤 |
|---|---|---|
| `docs/architecture/enterprise-config.md`（CORP-DSH-ARCH-009，新增） | 分类规则、裁定、两处放置、读取次序与防护范围 | 1 |
| 规范 CORP-DSH-ENG-005 | §1、§4、§5.2 至 §5.5、§6、§7、§8 按本文改写；§10 的待确认项移入本文 §10 | 1 至 5 |
| [网络区域机制](../architecture/network-zone.md) §5.1 | 判定规则的落点改为统一配置文件的 `install` 段 | 2 |
| [桌面壳设计](../design/services/desktop-shell.md) §5、§11 | 三个读取方改为一个文件；版本混用的处理 | 2 |
| [IAM 设计](../design/plugins/forge-iam.md) §5.1、[机密客户端接入契约](../contracts/iam-client-auth-isolated.md) | 配置来源与合并次序；交付文件并入清单 | 3、4 |
| [企业底座设计](../design/plugins/forge-enterprise.md) §5 | 对象上的命名空间与结构校验 | 3 |
| [SQLite 存储规范](../engineering/sqlite-storage-conventions.md) §2.1、[IAM 凭据接入指南](../../packages/forge-core-iam/docs/credential-access.md) | 管理员可预置声明中登记的引用；新增读取企业配置一节 | 3、4 |
| [DSH 插件高阶规范](../engineering/dsh-plugin-conventions.md) | 企业配置经底座命名空间读取的规则与复核项 | 3 |
| [桌面壳设计](../design/services/desktop-shell.md) §6 与 §7、[集成方案](../architecture/public-enterprise-bundle.md)、发布技能与它的 SOP、[IAM 本地模拟验收指南](../../packages/forge-core-iam/docs/local-mock-testing.md)、[下载站说明](../../deploy/clients/README.md) | 随包交付的密钥按清单处理；Linux DEB 保留密文（#833）之后各处仍写省略密钥文件、回执固定为假，一并改正 | 4 |
| [小原设计](../design/plugins/forge-xiaoyuan.md)、小原插件的 README、机制文档 §2、§5、§7、§9、§10，端到端方案 §4 至 §12，规范 §1.3、§2、§4 至 §7，[DSH 插件高阶规范](../engineering/dsh-plugin-conventions.md) P11，发布技能的小原一段 | 命名空间与令牌引用的读取方式、9 个键的录入与出包规则、桌面载荷只在 Windows x64 带小原、各项的实现状态；通道契约不涉及配置来源，未改 | 5 |
| [Nacos 技能契约](../contracts/nacos-skills.md) §1.1 | 键名的声明位置改为统一声明；交付方式不变 | 1 |
| `AGENTS.md` 的「CI 变量」路由、`CONTRIBUTING.md` §7、`docs/README.md`、`docs/design/README.md` §2.2、发布 SOP、`docs/engineering/development-conventions.md` 的工作流权限一段、[桌面打包计划](2026-11-19-desktop-bundle-packaging.md) | 声明位置、新命令、新架构文档的导航 | 1 至 5 |

## 7. 步骤

每个步骤单独提交 PR，基于前一步合入后的 `main`。步骤 2 与步骤 3 之间，IAM 的取值同时存在于统一配置文件与补丁行，两者由同一次构建从同一份已校验的配置写出。两步连续合入，或合并为一个 PR。

### 7.1 步骤 1：声明收拢与生成物

目标是 D1、D2。只改工具链与文档，不改产物。

- [x] 新增架构文档，写入 §3 的裁定与 §4、§5 的规则。
- [x] 新增声明文件；三个包内声明与工具侧的三张表并入。Nacos 的 5 个键登记后不映射进工作流，独立制包读取从声明派生的名单。
- [x] `env-contract.mjs write` 写出两段映射块；`report` 输出每个键的说明；`check:repo` 比对生成物，并检查标记块之外没有已声明键的引用。
- [x] 用例：声明的自检，含每个键都有说明；删去或手改生成物的一行；在标记块之外映射一个已声明的键；每个键仍有唯一落点；构建步骤只带 `--config-from-env`。
- [x] 规范按 §6.4 升版，记录声明位置与生成方式。

记录：实现叠在 #784 的分支 `feat/ci-env-private-config` 上，草稿 PR 以它为基线；#784 合入后改基到 `main`。与原设想不同之处：

- 旧形态标记 `legacy`。小原与 Nacos 的 7 个键不满足「一个键一个落点」的自检，按已声明键登记会让声明加载失败。实际把它们登记进所属命名空间并加标记：自检对标记键豁免落点各项，清单报告仍单列。这样 50 个键都在一个文件里，Nacos 的键与字段对照表也从声明派生。
- 变异中发现并修掉一处缺陷。声明里出现非对象的条目时，字段自检先抛类型错误，盖住了自检本应给出的说明；现在这类条目由声明自检点名，字段自检跳过它们。
- 模板先随映射块一起生成，随后按 §3 的裁定删除。步骤 1 首版给声明加了 `template` 属性与模板的章节表，模板由声明生成并受同一项比对。项目负责人确认没有发布机之后，模板、它的生成与检查、声明里只供模板使用的属性与两张派生表一并删除：它们已没有读取方，只剩一条用例拿它们自证。管理员对照的清单只留 `report`，随之补上两项：`report` 输出每个键的说明；`description` 改为必填并受加载自检，否则清单里会出现没有说明的键。文件解析器接受的键改由用例直接调用解析器核对。
- 映射块缺少标记时 `write` 在写任何文件之前停止，不猜测落点。
- 用例不改写仓库。命令行用例起初在仓库根目录执行 `write`：仓库同步时什么都不写，但一旦有未重生成的漂移，跑单测就会改写被跟踪的生成物。变异复跑时发现，已改为只在临时副本上执行；变异脚本同时核对用例运行前后工作流的摘要。

验证：`pnpm check`；对真实的工作流与声明逐个做变异，检查器与用例全部报错后逐字节还原，见 §12。

回退：整步回退。映射块的映射集合与改动前相同。

### 7.2 步骤 2：统一配置文件贯通出包、安装器与桌面壳

目标是 D3。

- [x] `buildEmployeePackage` 写 `enterprise-config.json`，停止写 `desktop-update.json`、`desktop-iam.json`、`desktop-presentation.json`、`network-zones.json`。
- [x] 安装器核对摘要后把统一配置文件复制到 profile 根目录；区域规则改读 `install.networkZones`；各条安装分支都执行。
- [x] 桌面壳的三个读取方、站点包的更新通道改读统一配置文件。
- [x] 用例：出包写出的文件能被桌面壳原样读回；安装器的复制与摘要核对；区域探测的结果与改动前一致；包内没有四个侧车文件。
- [x] 文档按 §6.4 更新。

记录：实现叠在步骤 1 的分支上，草稿 PR 以 `docs/enterprise-config-e2e` 为基线（见 §11 的 #784 一行）。与原设想不同之处：

- 包内那份统一配置文件是普通文件权限，不是 `0600`。Linux 的 deb 以 root 安装员工包，运行桌面壳的普通账号要读得到它；只有复制到 profile 根目录的那一份是 `0600`。机制文档与端到端方案原先写的是两处都 `0600`，已随之改正。
- 文件不可信时的处理比原先严。统一配置文件读不出、摘要不符或不成形，安装器在写任何东西之前以 `ENTERPRISE_CONFIG_INVALID` 停止，`--dry-run` 同样停止：演练若报通过而真安装会失败，就是一次误报。文件可信而两个网络入口不合规时，仍是 `NETWORK_ZONE_RULES_INVALID`，演练只告警。
- 换回不带该文件的包重装时，安装器清掉 profile 里旧的那一份，运行期不会读到别的包的配置。
- 三个提取函数直接返回运行时形状，去掉按文件分开时各自带的 `schema`；IAM 那一段由同一个函数 `runtimeIamConfig` 产生，补丁行与统一配置文件取自它。
- 变异与全量检查中暴露并修掉的缺陷：
  - 安装器的两条报错文案还在引用已删掉的常量，运行到那里才会抛错，语法检查看不出来。
  - 可信的文件没有网络入口时被当成规则无效，现在是没有规则。
  - 三处解析器对保留的命名空间名规则不一，已对齐并由契约用例核对。
  - 首版把 IAM 配置放进交付构建的返回值。独立制包器会把它当 JSON 回显，既有的守卫用例报了出来；改为构建脚本自己调用 `runtimeIamConfig`，返回值照旧不含取值。

验证：`pnpm check` 通过，数字见 §12。`tests/stage-desktop-payload.test.mjs` 随全量执行，未改动：它整目录复制员工包，对配置文件没有名单。变异 14 处全部被报出，见 §12。按 `verify-app-regressions` 技能复测员工包首启尚未进行，真实员工包与三平台安装未实测。

回退：整步回退。已安装的 profile 里多出的统一配置文件没有读取方，不影响运行。

### 7.3 步骤 3：IAM、底座与插件改读

目标是 D4。

- [x] IAM 注入 `profileContext`，读统一配置文件并与行配置深合并；详细设计写进 IAM 设计 §5.1。
- [x] 底座读同一份文件，结构校验后公布各命名空间。
- [x] 员工构建停止向 `heluo-iam` 行注入 CI 取值。
- [ ] 员工构建停止向 `heluo-xiaoyuan` 行注入 CI 取值。随步骤 5，见下面的记录。
- [x] 用例：底座公布全部命名空间并深冻结；保留名与不合法的文件；文件不存在时与现在一致；IAM 的合并次序；带统一配置文件的宿主装配。
- [x] 文档按 §6.4 更新。

记录：实现叠在步骤 2 的分支 `feat/enterprise-config-carrier` 上，草稿 PR 以它为基线（见 §11 的 #784 一行）。与原设想不同之处：

- IAM 的行带一个标记。IAM 的校验器对缺省的配置给出公版默认值；取值搬出补丁行以后，文件缺失会让一台员工终端静默变成公版模式。员工包的 IAM 行因此只写 `configFrom: "unified-file"`。它是 IAM 配置里一个受校验的字段，使文件成为必需：没有文件，或文件没有 `iam` 段，IAM 以 `IAM_CONFIG_INVALID` 拒绝加载。公版与独立制包器的包不带这个字段，IAM 不读文件。
- 覆盖层是原始行配置，不是 `apply` 的入参。在锁定的宿主上核对：宿主先用插件的 schema 校验行，再把填好了默认值的归一化结果交给 `apply`；拿它盖在文件上，文件里的取值被逐个换成默认值（回调路径回到 `/iam/callback`，认证模式回到 `public`）。离线用例起初把原始行直接传给 `apply`，看不到这一点；用例已改为按宿主的做法挂载。
- 运行期只有 IAM 一个读取方。原设想由底座新增一个解析模块；实际读取与解析在 IAM 包里，经子路径导出，底座从它导入。底座公布任何内容之前都要等 IAM 就绪，再声明一次文件只会多一处要同步的结构。文件的结构仍在构建脚本、桌面壳、安装器与运行期各声明一份，由契约用例核对一致。
- profile 级行整段替换。核对确认 §5.3 依赖的次序：后一层补丁给已有的行写 `config` 时，不与包内补丁合并。对 IAM 的后果是 profile 级补丁覆盖字段时须重写 `configFrom`；漏写时这一行成为唯一的来源。这是宿主的现行行为，不在本步改动。
- 小原行的注入留到步骤 5。小原插件在本步之后仍只读行配置，停掉注入会让它失去配置；上面第三项因此拆成两半。
- 拒绝加载的原因写进消息。宿主对未激活的条目只报告错误的消息，启动期间不输出插件的 `ctx.logger` 记录；首版把原因写进日志，在真实宿主上看不到。IAM 的消息现在逐项列出字段与固定的原因，文件缺失时带一句重新运行员工安装器；底座的 `ENTERPRISE_CONFIG_INVALID` 写在控制台上。
- 员工构建经 `iamConfigCarrier` 指明载体。`buildPrivateTarball` 多一个参数，默认仍是补丁行，独立制包器与历史组合包的行为不变（#901）。
- IAM 静态注入 `profileContext`，激活因此依赖宿主提供它。锁定的 DSH 在启动时提供，宿主装配用例覆盖这一点；仓库里在裸 cordis `Context` 上挂载 IAM 的一条跨包契约用例（`tests/skills-manager-iam.test.mjs`）随之补上这个服务。
- 两个运行期模块不叫 `enterprise-config.mjs`。仓库有一条守卫：运行时源码里不得出现这个文件名，用来防止导入同名的声明文件。IAM 的读取入口因此叫 `enterprise-config-file.mjs`，底座的叫 `namespaces.mjs`；子路径导出名 `@heluo/forge-core-iam/enterprise-config` 不变。

验证：`pnpm check` 通过，数字见 §12。`tests/forge-enterprise-host.test.mjs` 新增两条，在锁定的 DSH `0.2.2-rc.5` 的隔离 Host 上实跑，数字见 §12；CI 以必需检查运行同一个文件。变异 15 处全部被报出，见 §12。按 `verify-app-regressions` 技能复测首次企业登录尚未进行，真实员工包与企业 IAM 未实测。

回退：整步回退。IAM 行的注入随回退恢复；profile 里的统一配置文件没有读取方。

### 7.4 步骤 4：密钥清单

目标是 D5，即前序计划的批次 3。

- [x] 员工包增加 `secrets/`；IAM 客户端密钥的独立绑定文件并入清单，绑定字段保留。
- [x] 新增 `heluo-forge credential set`，取值只从标准输入读。
- [x] 安装器按清单逐条核对、解密、写入、删除；IAM 那一条保留 Discovery 解析、换绑定与失败诊断。
- [x] 密钥标志贯通站点资格、Linux 打包、桌面回执与草稿终检。
- [x] 出包自检：每个密钥取值的字节不出现在统一配置文件、补丁与 tarball 中。
- [x] 文档按 §6.4 更新。

记录：实现叠在步骤 3 的分支 `feat/enterprise-config-runtime` 上，草稿 PR 以它为基线（见 §11 的 #784 一行）。与原设想不同之处：

- 标志改名。员工包清单与构建结果多一项 `secretEmbedded`（清单非空即真），逐条列出密钥的列表叫 `deliveredSecrets`。原设想叫它 `embeddedSecrets`，而私版包自述 `heluo-private-release.json` 里已有同名的列表，指内联在 tarball 里的 Nacos 口令，两者不是一回事。`clientSecretEmbedded` 保持只说 IAM 那一条；各道检查按 `secretEmbedded` 判断，没有这一项的旧包与旧回执按 `clientSecretEmbedded`。私版包自述不改：它仍只说 IAM 与 Nacos，公开客户端加其余密钥的包里，它说两个标志都是假，员工包清单说 `secretEmbedded` 为真。
- 清单文件是普通权限。§5.4 原先写清单与密钥文件都是 `0600`。密钥文件是 `0600`；清单只有名称、摘要与绑定，以普通文件权限写出，理由与步骤 2 的统一配置文件相同。DEB 里的密文由打包工具放开读权限，普通账号读得到：这是从固定版本 `26.0.12` 的打包工具源码读出的，成品里的属主与权限尚未在目标机核对。
- 列出与解密分开。安装器、Linux 暂存、制包与回执经 `listSecretsDelivery` 只核对不解密，这几处都不需要密钥材料；安装器写凭据库之前才经 `readSecretsDelivery` 解密。清单不可信的原因逐项给出，安装器以 `SECRETS_DELIVERY_INVALID` 停止，不写 profile、不写凭据库，`--dry-run` 同样停止。
- 独立制包器不变。员工构建经 `secretsCarrier` 指明以清单为载体；独立制包器与历史组合包仍用 tarball 旁的两个文件（#901），不认识其余密钥，描述了就以 `CONFIG_INVALID` 拒绝。
- 描述密钥的输入先校验。不成形的输入（不是列表、条目不是对象、扩展包名或命名空间不合规、重名、取值为空或超过 16 KiB）在第一份制品产出之前以 `CONFIG_INVALID` 拒绝，只点名键名。
- 通用写入不标记 IAM 的写入状态。首版在每条通用写入前调用了 `onCredentialWrite`。它标记的是 IAM 客户端凭据已开始写入，安装器据此在写入状态不明时保留维护锁；通用写入是单条、可重跑的事务，失败时状态明确，没有写进去、文件还在。用例报出之后去掉了这一调用，失败按 `SECRET_PROVISION_FAILED` 处理并点名引用。
- 重跑与系统包。安装成功后文件已删除的条目，重跑时记 `already-removed`，结论同样带 `secrets`。交付位于 Linux DEB 的系统目录时不删除密文（#833，2026-12-09 合入）。
- 交付里没有 IAM 客户端密钥时，应用重装解回的密文没有确认命令可用。文件留到下一次首启安装，由安装器核对后删除；机制文档 §7.3 写明了这一点。
- 文档回写。#833 经 #834 合入时只改了代码：桌面壳设计、集成方案、发布技能与它的 SOP、IAM 本地模拟验收指南和下载站说明仍写 DEB 省略密钥文件、回执固定为假，安装器的一条提示语也还在说系统只读安装要用不带密钥的制品。已随本步改正，目标机上的行为仍标为未实测。

变异第一轮有两处没有报出，都在 Linux 暂存：

- 核对 IAM 标志的那一半没有单独的用例。包里只有另一个扩展的密钥却说自己带 IAM 客户端密钥、清单里有 IAM 那一条而包说没带，这两种情形只有它拦得住；原有的用例都被另一半顺带拦下。补了这两种情形。
- 暂存器里对密钥清单的核对是走不到的代码：`readPrivateRelease` 先一步以 `SECRETS_DELIVERY_INVALID` 拒绝了同一份清单。已删掉，改为把这个拒绝连同它的原因报出来。

同一次核对还发现用例写法有误：`assert.throws(fn, 校验函数, 正则)` 的第三个参数是断言失败时的说明，不参与校验，消息其实从未被检查过。「密钥文件被换掉」那一条也是被通用的摘要盘点拦下的，没有走到对清单的核对。用例已改为同时校验错误码与消息，并另造了一份摘要清单跟着改过的包。

`credential set` 拒绝终端的那一条原先没有用例，因为测试进程的标准输入不是终端。用例现在用一个预加载模块让子进程把标准输入当成终端。

验证：`pnpm check` 通过，数字见 §12。变异 34 处全部被报出，文件逐字节还原，见 §12。按 `verify-app-regressions` 技能复测全新终端安装后的首次企业登录尚未进行，真实员工包、三平台安装与真实 DEB 成品未实测。

回退：整步回退。已写入凭据库的记录保留，不随回退删除。

### 7.5 步骤 5：小原迁移

目标是 D6，即前序计划的批次 4。依赖步骤 4。

- [x] 声明 `xiaoyuan` 命名空间的 9 个标量键：每个环境的 `API_BASE_URL`、`BROKER_URL`、`PULSAR_NAMESPACE`、`PULSAR_TOKEN`，加 `BOT_NAME`。立项时另有 `DEFAULT_ENVIRONMENT`，随 #893 取消，见下方记录。
- [x] 连接信息写入 `config.xiaoyuan`；两个令牌经密钥清单交付，引用名为 `xiaoyuan_dev_pulsar_token` 与 `xiaoyuan_oa_pulsar_token`。
- [x] 插件改读 `forgeEnterpriseBase.xiaoyuan` 与凭据库；删除 `private-environments.json` 与启动时写入凭据库的逻辑。
- [x] 与前序计划不同的一点：小原的取值在员工包作业里随统一配置文件与清单一并写出，Windows 桌面作业只负责取 Pulsar SDK 与暂存。这样两份文件只在一处组装。
- [x] 未配置任何小原键时不带小原插件；配置了任一键时 7 个必填键必须齐全。
- [x] 文档按 §6.4 更新。

验证：`pnpm check`；`node --test tests/stage-desktop-payload.test.mjs packages/forge-plugin-xiaoyuan/test/*.test.mjs`；按 `verify-app-regressions` 技能复测全新安装与升级安装后小原两个环境可用。

回退：整步回退。回退后终端读不到按新引用写入的令牌，需要随包重新交付旧结构。

记录：实现叠在步骤 4 的分支 `feat/enterprise-config-secrets` 上，草稿 PR 以它为基线。与原设想不同之处，以及实现中定下、待项目负责人确认的三点：

- **用哪个环境由安装区域决定，不再有默认环境键。** 实现期间 #893（小原根据安装区域自动选网）合入 `main`：插件按安装器判定的网络区域在 `DEV` 与 `OA` 里选用一个，`defaultEnvironment` 成为行里被丢弃的旧字段，手选环境的接口与 `environment.json` 一并移除。步骤 5 对齐 `main` 时据此调整，两侧在 8 个文件上文本冲突：命名空间从 10 个键减为 9 个，必填的非密钥键从 8 个减为 7 个，`config.xiaoyuan` 只有 `dev`、`oa` 与 `botName`；区域与命名空间由同一个底座对象公布，令牌按所在区域环境的引用读取。
- **9 个键都映射给员工包作业，Windows 桌面作业不读取任何配置取值**（§10 第二行，按建议实施，待项目负责人确认）。员工包作业一次写出插件、统一配置文件的 `xiaoyuan` 段和密钥清单里的两个令牌。Windows 作业只暂存：同次运行里员工包的暂存步骤多输出一项 `xiaoyuan`，说明包里有没有小原插件，Windows 作业据此决定取不取 Pulsar SDK。工作流的映射块因此只剩员工包作业一段。
- **7 个必填键是 6 个连接字段加机器人名称，可选的只有两个令牌**。任一个小原键有取值（令牌也算）而 7 个键不齐时，出包以 `CONFIG_INVALID` 停止并点名缺失的键，在第一次构建之前。两个令牌留空或只有空白视为未设置，清单里没有对应条目，由管理员预置引用。插件自己的校验器拒绝没有机器人名称的配置，所以这个键没有缺省值。
- **只有 Windows x64 的桌面载荷保留小原插件**（待项目负责人确认）。Pulsar 原生库只有 Windows x64 的构建随桌面安装包交付，所以 macOS 与 Linux 的桌面作业暂存时把插件从员工包副本里拿掉：`xiaoyuan-plugin/`、它在密钥清单里的两条与对应文件、统一配置文件的 `xiaoyuan` 段、`employee-manifest.json` 的包条目与 `configKeys`，`SHA256SUMS` 同步改写，拿掉之后剩下的包重新盘点。可选扩展的配置里列了小原插件时拒绝暂存：插件连同连接信息与令牌只由员工包携带。
- **声明多一种落点写法。** §5.1 原先写密钥用 `ref` 或 `refField`，与非密钥的 `field` 三取一。随员工包交付的密钥有固定的引用名，又要说明它填哪个字段，所以它同时写 `ref` 与 `field`，`field` 不写进任何文件，引用名须等于 `<命名空间>_<字段>`；加载自检核对这一条，非密钥不得落进引用。引用名与文件名的算法从交付脚本移到 `scripts/lib/release-config.mjs`，声明、交付与清单条目用同一处。
- **宿主先单独校验行。** 员工包里小原的行只写 `enabled: true`，宿主拿插件的 schema 校验这一行时，命名空间还没有合并进来。所以插件的 schema 接受缺 `botName` 的行，合并后的配置在装配时由同一个校验器判定。合并的次序与 IAM 相同：命名空间为底，原始行配置 `ctx.fiber.rawConfig` 为覆盖层，行优先；行里写环境与写单连接是两种写法，同时写出即配置无效。
- **令牌在每次连接时读。** 插件装配时不读写凭据库；连接时按引用读所在区域环境的令牌，没有预置以 `CREDENTIALS_UNAVAILABLE` 结束，换掉后下一次连接用新的。插件自己不再校验令牌是否为空：连接器本来就拒绝空白令牌，报同一个原因码。
- **小原字段的核对放在统一构建里。** 声明的字段自检在 `scripts/lib/release-config.mjs`，而它随独立制包器的工具链走，不导入小原插件。小原的 `field` 须是它的命名空间接受的字段、两个令牌引用须有键交付，这两条由统一构建加载时核对，因为只有它读这些键。核对写成一个接受声明条目的函数，用例拿改过的条目调用它。
- **开发环境的写法变了。** 没有底座公布命名空间的开发 Profile 把连接信息写在行里（`dev`、`oa` 两个对象），写出环境就是分网部署，按 Profile 的网络区域选用一个；只调试一个网络而不判定区域时用单连接写法。令牌按同一引用写进该 Profile 的凭据服务。装有企业底座的 Profile 用底座的凭据库，不读 `$DSH_HOME/.env`；不装底座的 Profile 由宿主默认本地凭据服务从 `$DSH_HOME/.env` 解析同一引用。两点都在锁定的 DSH 上核对过。

变异第一轮有三处没有报出（下列第一条是对齐 `main` 之前的情况；#893 之后 `defaultEnvironment` 是被丢弃的旧字段，那一条断言已撤掉，改为断言带它的旧行照常装配）：

- 插件的 schema 放宽到连非法的默认环境也放行，没有用例拦住。补了一条：行里写出非法的默认环境时 schema 拒绝。
- 令牌只在第一次连接时读、之后沿用，没有用例拦住。原有的用例只走了「没有预置到预置」，补上了「连上之后换掉令牌，下一次连接用新的」。
- 没有活动连接时不读令牌的守卫走不到：连接器只在有活动连接时被调用。守卫已删去。

另一处变异报出的是重复的校验：`connection-settings.mjs` 里对空白令牌的拒绝与连接器里的那一条重复，已简化为只读出值，由连接器判定。

验证：`pnpm check` 通过，数字见 §12。变异见 §12，文件逐字节还原。`tests/forge-enterprise-host.test.mjs` 新增两条用例，在锁定的 DSH `0.2.2-rc.5` 上核对小原的装配与两个令牌引用，数字见 §12。对齐 `main` 之后重跑了全量检查、宿主装配与一轮针对区域、命名空间与令牌读取的变异，数字见 §12。按 `verify-app-regressions` 技能复测全新安装与升级安装后小原两个环境可用尚未进行；真实员工包、三种桌面安装包、真实企业服务与目标机未实测。

## 8. 切换与运维

| 对象 | 动作 | 时点 |
|---|---|---|
| GitHub 环境里已有的 Secret 与 Variable | 键名不变。小原的两个 JSON 键换成 9 个标量键，由管理员录入；录入之前出包不带小原插件。环境里两条旧 JSON 形态的 Secret 与仓库级的同名 Variable 不再被工作流读取，何时删除另行裁定 | 步骤 5 合入后首次制包前 |
| 安装命令与员工可见的操作 | 不变。安装器照常核对摘要、写入凭据库、删除密钥文件 | 无 |
| 旧版员工包 | 不迁移，包目录随新版整体替换。壳与包版本不一致时读不到统一配置文件，按未配置处理：更新停用、名称用内置值、只允许 HTTPS | 持续 |
| 凭据库里小原的旧引用 | 步骤 5 之后不再读取，不自动清除。升级后的终端由新员工包按新引用交付令牌，或由管理员预置 | 步骤 5 合入后 |
| 旧 tag 重建 | 使用该 tag 提交上的工作流与脚本，不受影响 | 持续 |

## 9. 验收

| 角色 | 入口 | 动作 | 预期 | 状态 |
|---|---|---|---|---|
| 仓库维护者 | `pnpm check` | 手改映射块的一行 | 失败并指出文件 | 已由离线用例覆盖（步骤 1） |
| 仓库维护者 | `pnpm check` | 在标记块之外映射一个已声明的键 | 失败 | 已由离线用例覆盖（步骤 1） |
| 仓库维护者 | `pnpm check` | 声明里出现重名的键、没有引用的密钥或没有说明的键 | 声明加载失败 | 已由离线用例覆盖（步骤 1） |
| 管理员 | `node scripts/env-contract.mjs report` | 对照 `release-bundle` 环境里已保存的 Secret 与 Variable 的名字 | 清单上的键都已保存，环境里没有清单之外的 `HELUO_` 键 | 报告的输出已由离线用例覆盖（步骤 1）；环境一侧待管理员核对 |
| 发布工程师 | 本地制包演练 | 查看出包目录 | 有 `enterprise-config.json`，没有四个侧车文件 | 已由离线用例覆盖（步骤 2）；目标机待验 |
| 开发者 | 开发机 | 给 `heluo-iam` 行写 `configFrom: "unified-file"`，在 profile 根目录放一份合成取值的统一配置文件后启动 Host | 底座对象带出各命名空间；IAM 的回调路由与配置取自文件，不被默认值盖掉 | 已由离线用例与锁定宿主上的宿主装配用例覆盖（步骤 3） |
| 发布工程师 | 本地制包演练 | 在密钥键里放入合成取值后出包 | 该取值的字节不出现在统一配置文件、补丁、包内其他文件与 tarball 中；描述密钥的输入不成形时在产出任何制品之前被拒 | 已由离线用例覆盖（步骤 4） |
| 普通员工 | 全新终端安装，包里带密钥 | 首启后检查安装目录与凭据库 | 安装目录里没有密钥文件；清单列出的引用逐个写进凭据库；写不进去的那一条保留文件并点名引用，重跑时跳过已写入的各条 | 安装器与桌面壳由离线用例覆盖（步骤 4）；目标机待验 |
| 普通员工 | 全新终端安装 | 检查 profile 与安装目录 | profile 根目录有统一配置文件；安装目录里没有密钥文件 | 待目标机 |
| 普通员工 | 首次启动 | 打开登录页并登录 | 平台名称、允许的内网地址与更新配置与 CI 给出的一致；登录成功 | 待目标机 |
| 普通员工 | 升级安装 | 用旧版安装后装新版 | IAM 登录可用；小原两个环境可用；区域记录按新规则重新判定 | 待目标机 |
| 仓库维护者 | 本地制包演练 | 只配置小原的一部分键后出包 | 以 `CONFIG_INVALID` 停止，点名缺失的键，没有产出任何制品 | 已由离线用例覆盖（步骤 5） |
| 仓库维护者 | 本地制包演练 | 配置全部小原键后出包，再分别暂存 Windows x64 与 macOS、Linux 的桌面载荷 | 连接信息在统一配置文件的 `xiaoyuan` 段，两个令牌在密钥清单，包内其余文件不含令牌取值；Windows x64 保留插件并要求 Pulsar 原生库，macOS 与 Linux 的副本不含插件、令牌与连接信息 | 已由离线用例覆盖（步骤 5） |
| 开发者 | 开发机 | 员工包里的行只写 `enabled: true`，统一配置文件带 `xiaoyuan` 段，启动 Host | 底座原样公布该段，小原装配并注册管理入口；文件没有该段时装配以 `CONFIG_INVALID` 失败 | 已由离线用例与锁定宿主上的宿主装配用例覆盖（步骤 5） |
| 管理员 | 终端 | 令牌键留空出包并安装后，用 `heluo-forge credential set` 预置两个引用 | 预置之前小原连接以 `CREDENTIALS_UNAVAILABLE` 结束；预置之后两个环境可用 | 目标机待验 |
| 管理员 | Linux DEB | 安装不带密钥的包后预置 | 按清单列出的引用逐个预置后功能可用 | 待目标机 |
| 普通员工 | Linux DEB，包里带密钥 | 安装后以普通账号首启 | 密文留在系统包内、普通账号读得到；首启把它写进凭据库；功能可用 | 回执对成品的核对用替身 `dpkg-deb` 覆盖（步骤 4）；真实成品与目标机待验 |

标「已由离线用例覆盖」的各行已由离线用例覆盖，两条开发者一行另有锁定宿主上的宿主装配用例。保留的命名空间名由底座的结构校验拦截，已随步骤 3 由用例验证。标「待目标机」的各项按 `verify-app-regressions` 技能在 Windows、macOS 与 Linux 上取证。

## 10. 开工前须裁定的选择

| 选择 | 建议 | 截止 |
|---|---|---|
| 小原展平后的 9 个 Secret 由谁在何时录入（#783 遗留） | 环境管理员在步骤 5 合入后、首次制包前录入 | 步骤 5 开工前 |
| 小原的取值是否按 §7.5 移到员工包作业组装 | 移。两份文件只在一处组装，Windows 桌面作业只做暂存 | 步骤 5 开工前 |

两项按建议实施，待项目负责人确认。代码不依赖录入的时点：9 个 Secret 一个也没有保存时，出包不带小原插件。

实现中另定下一点，同样待项目负责人确认：只有 Windows x64 的桌面载荷保留小原插件，macOS 与 Linux 的桌面作业暂存时把插件从员工包副本里拿掉，见 §7.5 的记录。

## 11. 风险与未核实项

| 项 | 影响 | 处置 |
|---|---|---|
| IAM 的启动方式要改 | IAM 是核心身份插件，底座要等它就绪 | 已按此落地：IAM 多注入宿主启动时就提供的 `profileContext`，其余不变；读取方式写进详细设计，合并次序、宿主装配与 macOS 平台套件有用例，见 §12。步骤 2 与 3 连续合入 |
| #784 尚未合入 | 本文的步骤以它合入后的 `main` 为基线 | 它已于 2026-12-10 对齐到 `main` 的 `d2e22990`：#857 新增的伴随包 npm 源是内网地址，按规范改为环境 Secret，在声明中登记为构建自身的私有输入。合入前，实现叠在它的分支上：步骤 1 的草稿 PR 以 `feat/ci-env-private-config` 为基线，#784 合入后改基到 `main`。步骤 2 起同样叠在前一步的分支上，§7 所说的“基于前一步合入后的 `main`”在 #784 与 #898 合入后兑现：届时各分支依次本地变基，不用网页端的更新分支 |
| 壳与包版本不一致 | 应用内更新后若两者不同版，读不到统一配置文件 | 按未配置处理，不回落旧文件；在目标机确认应用内更新同时替换两者 |
| 底座不对照声明校验 | profile 里的文件被改动后会公布任意命名空间 | 与 profile 级补丁是同一个信任边界；IAM 校验自己那一段；安装器复制前核对摘要 |
| 信封的密钥随安装器分发 | 持包人可以解出密钥 | 文档写明防护范围；另行下发属于 #437 |
| 生成物改写带 `contents: write` 的工作流 | 该工作流的映射形态受检查器约束 | 生成块保持整行映射，映射集合不变；用例与对真实文件的变异覆盖手改与块外引用，见 §12 |
| 独立制包器与本机文件入口仍在仓库里 | 与「取值只经 CI」并存的第二条制包路径，靠文档与用例约束，不靠代码隔离 | 退役的范围、风险与待裁定见 #901；裁定前统一构建的工作流只带 `--config-from-env`，由用例断言 |
| 发布工作流未实跑 | 生成的映射块只有离线用例证明 | 首次出包时核对回执列出的键名 |
| Linux DEB 保留密文（#833），文档曾与之不符 | 打包人员按文档会把带密文的 DEB 判为异常，或以为 DEB 不能带密钥 | 步骤 4 已回写受影响的文档；成品里密钥文件的属主与权限、普通账号首启入库，待目标机核对 |
| 包内密钥的加密材料随安装器分发 | 取得员工包或 DEB 的人可以解出密钥 | 机制文档 §7.4 写明防护范围；另行下发属于 #437 |
| 宿主合并多层补丁的顺序 | 行配置覆盖统一配置文件的次序依赖它 | 已核对：2026-12-11 对照 cordis `4.1.0` 与 `dsh-app-boot` 的源码，并在锁定的 DSH `0.2.2-rc.5` 上实测。后一层补丁整段替换行配置；交给 `apply` 的是填好默认值的归一化结果，原始行在 `ctx.fiber.rawConfig`。步骤 3 的设计据此修正，见 §7.3 的记录 |
| 已投放终端的现状未核验 | 旧版包与新壳的混用窗口不确定 | 随步骤 2 的目标机验收取证 |
| 新包不带小原插件时，已装旧版小原插件的终端升级后是什么状态 | 9 个 Secret 录入之前出的包不带插件；旧版插件与新的底座版本是否匹配、是被暂停还是继续按旧方式运行，没有核验 | 目标机取证；在此之前先录入 9 个 Secret 再出包 |
| 小原的两个令牌引用在目标终端的预置 | 令牌键留空时，管理员须在每个终端预置两个引用，否则该环境的连接以 `CREDENTIALS_UNAVAILABLE` 结束 | 目标机取证；出包时带上两个令牌则不需要预置 |

## 12. 证据

| 验证 | 命令与范围 | 结果 |
|---|---|---|
| 基线 | `pnpm check`，`feat/ci-env-private-config` 的 `e74b3323`（#784 合入前以它代替 `main`） | 7589 条用例：7549 通过、40 跳过、0 失败，96 秒；见前序计划 §8 末行 |
| 步骤 1 全量 | `pnpm check`，步骤 1 删除模板后的工作树 | 7597 条用例：7557 通过、40 跳过、0 失败；静态检查全部通过，其中 `check:docs` 核对 297 个文件、122 份受控文档；全程 85 秒 |
| 映射块同步 | `node scripts/env-contract.mjs write`，再运行 `check-sync` | `write` 报告已与声明同步，不写文件；`check-sync` 输出 `release workflow mapping blocks: ok`。映射集合与改动前相同（员工包作业 35 个 Secret，Windows 桌面作业 2 个），块内按声明次序排列 |
| 清单报告 | `node scripts/env-contract.mjs report`，加 `--json` 核对数量 | 43 个已声明键与 7 个旧形态键逐个列出，每个键带取值来源与说明，不进 CI 的键写明原因；CI 一侧是 37 个 Secret 与 2 个 Variable |
| 真实文件的变异 | 逐个改动 `release-bundle.yml` 与声明共 21 处（工作流 11 处、声明 9 处、加键流程 1 处），每处运行 `node scripts/check-repo.mjs` 与 `node --test tests/env-contract.test.mjs tests/check-repo.test.mjs`，随后按 SHA-256 核对还原 | 21 处全部被报出，用例运行没有改写这两个文件，两个文件逐字节还原。其中两处让构建步骤改读配置文件，`check:repo` 对此没有规则，由用例报出。变异暴露并修掉的缺陷见 §7.1 的记录 |
| 加键流程 | 在声明里加一个带说明的键，不重新生成 | `check:repo` 报映射块差异并点名缺映射的键；运行 `write` 后通过，新键出现在映射块里，`report` 列出它的说明 |
| 退役一个键 | 从声明里删去一个已映射的键，不重新生成 | `check:repo` 报工作流引用了清单之外的 Secret，并指出映射块的差异所在行 |
| 步骤 2 全量 | `pnpm check`，步骤 2 的工作树 | 7605 条用例：7565 通过、40 跳过、0 失败；静态检查全部通过，其中 `check:docs` 核对 298 个文件、123 份受控文档；全程 85 秒 |
| 步骤 2 的变异 | 逐个改动安装器 4 处、构建 3 处、桌面壳 4 处、站点包 2 处、安装器解析器 1 处，共 14 处，每处运行对应的用例文件，随后按 SHA-256 核对还原 | 14 处全部被报出，文件逐字节还原。第一轮有一处没有用例覆盖：换回不带统一配置文件的包重装时，profile 里的旧副本没有被清掉；补上对应用例后复测报出。暴露的缺陷见 §7.2 的记录 |
| 步骤 3 的宿主装配 | DSH `0.2.2-rc.5` 按 CI 的方式从 `registry.npmjs.org` 装在临时目录；`DSH_HOST_PROBE_REQUIRED=1 node --test tests/host-probe.test.mjs tests/forge-enterprise-host.test.mjs` | 37 条：35 通过、2 失败。失败的两条需要 Go（`spawnSync go ENOENT`），本机未装，与改动无关；新增两条用例之前，同一套件是 35 条中 33 通过、同样两条失败。两条新用例核对文件缺失时拒绝加载、文件就位时按文件运行、profile 级行整段替换、文件不可信时不公布命名空间，以及原因到达控制台 |
| 宿主对行配置的处理 | 上一行安装里的 cordis `4.1.0` 与 `dsh-app-boot` 源码，加一个最小探针 | 后一层补丁整段替换行配置；`apply` 收到填好默认值的归一化结果；`ctx.fiber.rawConfig` 是原始行；`profileContext` 由宿主在启动时提供；启动期间插件的 `ctx.logger` 记录不进控制台，未激活的条目只报告错误的消息 |
| 步骤 3 的变异 | 逐个改动 IAM 入口 5 处、IAM 校验器 1 处、IAM 解析 3 处、底座 3 处、构建与交付 3 处，共 15 处，每处运行对应的用例文件，随后按 SHA-256 核对还原；其中 2 处另跑两条宿主装配用例 | 15 处全部被报出，文件逐字节还原。暴露的缺陷见 §7.3 的记录：合并时误用归一化入参，离线用例原先发现不了 |
| 步骤 3 的平台套件 | `node scripts/run-ci-platform.mjs --suite macos-arm64`，macOS arm64、Node `v24.21.0` | 通过：9 条用例全部通过，0 条因能力跳过，0 条失败；随后对已安装的凭据包做合成 SQLite 往返（轮换与备份）通过。运行前后工作树的 `git status --short` 相同 |
| 步骤 3 全量 | `pnpm check`，步骤 3 的工作树 | 7619 条用例：7577 通过、42 跳过、0 失败；静态检查全部通过，其中 `check:docs` 核对 298 个文件、123 份受控文档；全程 86 秒。比步骤 2 多出的 2 条跳过是两条新的宿主装配用例：`pnpm check` 不带 `DSH_BIN`，它们在 CI 的宿主探针一步运行 |
| 步骤 4 全量 | `pnpm check`，步骤 4 的工作树 | 7647 条用例：7605 通过、42 跳过、0 失败；静态检查全部通过，其中 `check:docs` 核对 298 个文件、123 份受控文档；全程 87 秒 |
| 步骤 4 的变异 | 逐个改动安装器 8 处、出包 6 处、桌面壳 5 处、标志读取与工作流 2 处、站点资格 2 处、草稿终检 1 处、DEB 回执 3 处、制包 1 处、Linux 暂存 3 处、凭据存储 1 处、命令行 3 处，共 34 处，每处运行对应的用例文件，随后按 SHA-256 核对还原 | 34 处全部被报出，文件逐字节还原。第一轮有两处没有报出，都在 Linux 暂存；补上的用例与删掉的走不到的核对见 §7.4 的记录 |
| DEB 回执对成品的核对 | `tests/build-site-package.test.mjs`：一条用替身 `dpkg-deb`，三个平台都运行；一条用真实的 `dpkg-deb`，只在 Linux 运行 | 替身那一条本机通过；真实那一条本机是 macOS，跳过，由 CI 的 Linux 作业运行 |
| 步骤 5 全量 | `pnpm check`，步骤 5 的工作树 | 7659 条用例：7615 通过、44 跳过、0 失败；静态检查全部通过，其中 `check:docs` 核对 298 个文件、123 份受控文档；全程 86 秒。比步骤 4 净多 12 条，其中 2 条是宿主装配用例：`pnpm check` 不带 `DSH_BIN`，它们在本机跳过，在 CI 的宿主探针一步运行 |
| 步骤 5 的宿主装配 | 同步骤 3 的安装方式；`tests/forge-enterprise-host.test.mjs` 新增两条用例 | 39 条：37 通过、2 失败。失败的两条需要 Go（`spawnSync go ENOENT`），本机未装，与改动无关；新增两条用例之前，同一套件是 37 条中 35 通过、同样两条失败。一条核对小原的装配：只写 `enabled: true` 的行通过宿主的 schema 校验；统一配置文件没有 `xiaoyuan` 段时装配以 `CONFIG_INVALID` 失败、底座不公布该段，有则原样公布、插件注册管理入口；profile 级行整段替换，漏写 `enabled` 即关闭；开发 Profile 在行里写连接信息同样装配；装有底座的 Profile 只从凭据库读到令牌，不读 `$DSH_HOME/.env`。另一条核对不装底座的 Profile 由宿主默认本地凭据服务从 `$DSH_HOME/.env` 解析两个令牌引用 |
| 步骤 5 的变异 | 逐个改动小原插件 13 处、统一构建 12 处、声明与派生表 9 处、交付脚本 1 处、员工包暂存 1 处、桌面暂存 14 处、发布工作流 3 处，共 53 处，每处运行对应的用例文件，随后把文件按改动前读到的字节写回并核对摘要；另以小原插件的 2 处变异运行两条宿主装配用例 | 53 处全部被报出，2 处针对宿主装配用例的变异也被报出，用时 131 秒。第一轮是 54 处：48 处被报出，4 处存活，2 处因锚点写错没有跑上；存活的三处补了用例或删了代码，一处是重复的校验，修正后第二轮连同没跑上的两处全部报出。文件逐字节还原。第一轮暴露的问题与补上的用例见 §7.5 的记录 |
| 步骤 5 对齐 `main` 后的全量 | `pnpm check`，并入 `main` 在分叉之后新增的 6 个提交（含 #893）并解决冲突之后的工作树 | 7707 条用例：7663 通过、44 跳过、0 失败；静态检查全部通过，其中 `check:docs` 核对 298 个文件、123 份受控文档；全程 101 秒 |
| 步骤 5 对齐 `main` 后的宿主装配 | 同步骤 3 的安装方式；同两条用例，小原那条多出区域记录与旧版行的断言 | 39 条：37 通过、2 失败，失败的仍是需要 Go 的那两条。小原那条多核对三点：没有区域记录时装配照常成立；写入安装器的区域记录后，区域与 `xiaoyuan` 段出现在同一个底座对象上；带 `defaultEnvironment` 的旧行照常装配 |
| 步骤 5 对齐 `main` 后的变异 | 逐个改动小原插件的连接设置 9 处、小原配置 3 处、统一构建 3 处、声明 2 处，共 17 处，每处运行对应的用例文件，随后把文件按改动前读到的字节写回并核对摘要；另以其中 1 处变异运行锁定宿主上的小原装配用例 | 17 处全部被报出，针对宿主用例的那 1 处也被报出，用时 46 秒。文件逐字节还原 |
| 打包工具对文件权限的处理 | 固定版本 `26.0.12` 的 `builder-util` 源码，`copyOrLinkFile` | 复制文件时把读与执行权限放开给同组与其他用户，目录按默认权限创建。DEB 里暂存时为 `0600` 的密文因此普通账号读得到；这是读源码得出的，成品未实测 |
