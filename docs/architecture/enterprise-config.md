# 企业配置声明与读取机制

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-ARCH-009 |
| 文档名称 | 企业配置声明与读取机制 |
| 版本 | V0.1 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 负责 | 平台组（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-10 |
| 门禁 | 新增或修改发布配置键、统一配置文件与密钥清单的结构、底座公布命名空间的方式时对照复核；各环节是否已实现以 §9 为准 |

> 编制依据：[企业配置单一声明与统一载体实施方案](../plans/2026-12-10-enterprise-config-single-source.md)（CORP-DSH-PLAN-041）记录的裁定与基线差距，以及 2026-12-10 对统一构建、独立制包器、员工安装器、桌面壳、企业底座、IAM 与各插件的现行代码的核验。声明、生成物与检查器有离线用例，并对真实文件做过变异记录；统一配置文件、密钥清单与运行时读取尚未实现，见 §9。未触发发布工作流，未在目标机验证，已投放终端的现状未核验。
>
> 关联文档：[CI 环境变量与私有配置规范](../engineering/env-and-private-config-conventions.md)、[安装期网络区域判定与消费机制](network-zone.md)、[企业账号与模型组合包详细设计](../design/plugins/forge-enterprise.md)、[IAM 接入详细设计](../design/plugins/forge-iam.md)、[桌面壳详细设计](../design/services/desktop-shell.md)、[公版插件、企业私有包与官方 DSH 集成方案](public-enterprise-bundle.md)、[Nacos 技能契约](../contracts/nacos-skills.md)。

## 1. 结论

企业配置从 CI 到终端只经一条链路。仓库里只有一个声明文件，登记每个键的归属、类别、落点与说明，不含取值；工作流的映射块与配置文件模板由它生成，检查器校验生成物与声明一致。取值在出包时按类别分开：密钥写进密钥清单，其余写进一份统一配置文件。终端上，IAM 与企业底座读统一配置文件，扩展读底座对象上的命名空间，密钥只存在于系统凭据库。

这样分的依据是一条原则：所有扩展都依赖企业底座。非密钥配置因此经底座对象分发，不需要不经底座的回落；密钥不进任何随包分发的明文文件。键名、键表、映射行与模板说明只在一处维护，别处都是生成物或派生物。

## 2. 范围与非目标

- 范围
  - 发布配置键的声明、生成物与对应的检查。
  - 统一配置文件的结构、两处放置、读取次序与合并规则。
  - 密钥清单的结构、管理员预置命令与防护范围。
  - 企业底座对象上命名空间的公布方式。
- 非目标
  - 运行时进程环境变量的命名与改名。它们用 `HELUO_FORGE_` 前缀，与发布配置键的边界见规范 §3.4。
  - 第三方命令行自己的登录态与凭据。它们只用于下游服务认证，调用前仍须通过 `forge-iam` 的员工身份校验。
  - 员工身份与授权。统一配置文件不承载身份，员工身份仍只经 `forge-iam` 校验。
  - 终端上用户可改的设置。它们留在插件的行配置里，例如 Gitee 的命令行路径与超时。
  - 技能管理器独立包的 Nacos 交付方式。它的 5 个键登记在统一声明里，但不并入员工构建。
  - 包内密钥的加密密钥如何另行下发（[#437](https://github.com/hrygo/heluo-forge/issues/437)）。
  - 市场插件。它补齐底座门禁、令牌改走凭据库的工作见 [#891](https://github.com/hrygo/heluo-forge/issues/891)。

## 3. 约束

- 仓库只放声明，不放取值。取值只在 GitHub 的 `release-bundle` 环境或仓库外的配置文件里。
- 一个键对应一个标量取值和一个落点。密钥的落点是凭据库里的一个引用。
- 任何扩展都无条件依赖同一 profile 里的企业底座。底座独立交付，不反向依赖下游。
- 员工身份只经 `forge-iam` 获取和校验。配置的任何来源都不能替代或跳过这项校验。
- 桌面壳不进 profile，底座在运行期不导入声明。两者都只读统一配置文件。

## 4. 分类与去向

判定顺序见规范 §3.1：是凭据即为密钥；否则不能进入公开仓库的为私有配置；其余为普通配置。CI 给出的每个键按类别和归属落到一处：

| 类别 | 去向 | 运行时的读取入口 |
|---|---|---|
| 密钥 | 凭据库。IAM 客户端密钥沿用带绑定的保留记录域，引用名取自 `clientSecretRef`；其余密钥的引用名为 `<命名空间>_<字段>` | `iam-client-secret-source` 端口，或 `ctx.credentials.resolve(引用)` |
| 有归属的非密钥 | 统一配置文件的 `config.<命名空间>` | `forgeEnterpriseBase.<命名空间>` |
| 没有归属的非密钥 | 网络区域的两个入口只供安装器探测；底座公布的 `network` 取自探测记录 | `forgeEnterpriseBase.network` |
| 只在出包时用的输入 | 命令行参数，不进终端 | 无 |
| 终端上用户可改的设置 | 插件的行配置 | `apply(ctx, config)` |

`credentials.<命名空间>` 是引用名的命名空间前缀，不新增接口。普通配置只有两个，都是构建自身的输入，经 Variable 传入；其余经 CI 传入的取值都是 Secret。

## 5. 声明

### 5.1 位置与组织

声明只有一个文件：`services/forge-desktop/enterprise-config.mjs`。它导出 `ENTERPRISE_CONFIG`，按命名空间组织，另导出配置文件模板的章节 `ENTERPRISE_CONFIG_TEMPLATE`。它是纯数据模块，不导入任何包的源码：取值是否被所属插件的配置接受，由出包脚本导入该插件的校验器核对，独立交付的工具链因此只需带上这一个文件。

| 命名空间 | 归属 | 键数 | 说明 |
|---|---|---|---|
| `iam` | `@heluo/forge-core-iam` | 28 | 认证模式、端点发现、客户端凭据与模型网关 |
| `desktop` | `@heluo/forge-desktop` | 5 | 桌面更新源的 4 个键，加登录页显示名 `HELUO_IAM_DISPLAY_NAME` |
| `network` | 无 | 2 | 开发测试网与办公网的 DOP 入口 |
| `gitee` | `@heluo/forge-plugin-gitee` | 5 | 连接参数，不映射进工作流 |
| `xiaoyuan` | `@heluo/forge-plugin-xiaoyuan` | 2 | 两个环境的连接信息与令牌，仍是 JSON 取值 |
| `nacos` | `@heluo/forge-plugin-skills-manager` | 5 | 技能管理器独立包的输入，不映射进工作流 |
| `build` | 无 | 3 | 构建自身的输入，经命令行参数传入 |

登录页显示名由桌面壳读取，所以归 `desktop`：它写在侧车文件 `desktop-presentation.json` 里，IAM 插件看不到这个键。Gitee 的 5 个键只供含 Gitee 行的历史组合包在发布机上出包时使用，员工包里的研发套件保持配置中性，所以不映射进工作流。

### 5.2 属性

| 属性 | 层级 | 必填 | 含义 |
|---|---|---|---|
| `owner` | 命名空间 | 是 | 所属包的包名；没有归属时为 `null` |
| `keys` | 命名空间 | 是 | 该命名空间的键，属性名即键名 |
| `sensitivity` | 键 | 是 | `public` 为普通配置，`private` 为私有配置，`secret` 为密钥 |
| `kind` | 键 | 是 | `url`、`host`、`path`、`integer`、`boolean`、`enum`、`list`、`mapping`、`text` 之一 |
| `required` | 键 | 是 | 缺失是否导致构建失败 |
| `field` | 键 | 非密钥必填 | 落点，相对命名空间的配置字段路径，支持点号。构建自身的输入是命令行参数，没有这一项 |
| `ref` 或 `refField` | 键 | 密钥必填 | 凭据引用名，或指出引用来自哪个字段 |
| `validate` | 键 | 密钥必填 | 取值校验函数。非密钥由所属插件的 `Config` 校验，不在此重复 |
| `ci` | 键 | 否 | 是否映射进发布工作流，缺省为 `true` |
| `channel` | 键 | 否 | `secret` 或 `variable`，缺省为 `secret`。只有普通配置可以是 `variable` |
| `job` | 键 | 否 | 映射到哪个作业，缺省为员工包作业。取值为 `employee` 或 `desktop-windows` |
| `reason` | 键 | `ci` 为 `false` 时必填 | 不映射的原因 |
| `description` | 键 | 是 | 一句话用途 |
| `template` | 键 | 否 | 配置文件模板里这个键的 `note`（说明行）、`example`（占位取值）与 `active`（为 `true` 时模板里这一行不带注释） |
| `legacy` | 键 | 否 | 仍按旧形态交付的标记，值写明形态。见 §5.4 |

同一个键的 `field`、`ref`、`refField` 三者只出现一个。带 `legacy` 标记的键不要求这些属性。

### 5.3 自检

声明在加载时自检，不通过即抛出错误并逐条点名，导入它的工具都不启动：

- 命名空间是对象，名称是小驼峰。不在约定次序里的命名空间不能放已声明的键，否则它的键会从各张派生表里悄悄消失。
- 键名符合规范 §3.2，并在全部命名空间里唯一。
- 已声明的键写全类别、类型、是否必填与渠道；渠道为 `variable` 的必须是普通配置；不映射的键写明原因；作业名是两个已知作业之一。
- 密钥有引用和校验函数；私有配置有落点字段。
- IAM 与 Gitee 的 `field` 是所属插件的 `Config` 接受的字段。IAM 另接受制包器开关 `allowInsecureHttp`，它在补丁里改写为 `allowInsecureClientAuthHttp`。
- 模板的章节列出配置文件接受的每一个键，各一次，且没有声明之外的键。

### 5.4 旧形态标记

仍按旧形态交付的键带 `legacy` 标记，登记在所属命名空间下，但不参与字段自检，清单报告把它们单列：

| 形态 | 键 | 现状 | 去向 |
|---|---|---|---|
| `json` | 小原的 `HELUO_XIAOYUAN_DEV_CONFIG`、`HELUO_XIAOYUAN_OA_CONFIG` | 取值是一段 JSON，内含令牌，映射给 Windows 桌面作业 | 展平为 10 个标量键，令牌走密钥清单 |
| `standalone-package` | Nacos 的 5 个键 | 技能管理器独立包的输入，不映射进工作流 | 保持不变 |

Nacos 的键与字段对照表由声明派生，独立制包器与交付预检读取同一个导出。

## 6. 生成物与检查

以下两个文件由声明生成，不手工编辑。`node scripts/env-contract.mjs write` 写出它们，`check:repo` 把它们与声明逐行比较；`node scripts/env-contract.mjs check-sync` 单独做这项比较。

| 生成物 | 位置 | 内容 |
|---|---|---|
| 映射块 | `.github/workflows/release-bundle.yml`，每个作业一段 | 起止各一行标记 `# >>> release-config:<作业>` 与 `# <<< release-config:<作业>`，中间是两行生成说明和每个键一行 `键名: ${{ secrets.键名 }}`，按声明次序排列 |
| 配置文件模板 | `deploy/private-bundle.env.example`，全文 | 用法说明与十个章节；每个键的说明与占位取值来自声明的 `template`，章节与分组来自 `ENTERPRISE_CONFIG_TEMPLATE` |

映射块收录 `ci` 为真、`channel` 为 `secret` 的键。Variable 的映射行、手动触发的输入和 `GH_TOKEN` 手写在标记块之外。模板只收录配置文件接受的键：Gitee 的 5 个键在内，构建自身的输入、小原与 Nacos 的键不在内。

`check:repo` 对这两个文件的判据：

| 判据 | 失败时的提示 |
|---|---|
| 每个作业有一段完整的映射块：起止标记各一行，先后有序 | 没有完整的生成块，写出应恢复的两行标记 |
| 映射块的内容与声明生成的逐行相同 | 指出差异所在的行，提示运行 `write` |
| 已声明的密钥不在映射块之外被引用 | 指出那一行把哪个键映射在生成块之外 |
| 模板全文与声明生成的相同，文件存在 | 指出差异所在的行；文件缺失时提示运行 `write` |
| 映射的 Secret 集合与读取的 Variable 集合各自与声明双向相等 | 点名缺失或多出的键 |

模板的全文比较意味着手工加一个空行也会被报出：生成物只被重写，不与手改合并。

## 7. 载体与读取

本章确定统一配置文件、底座对象与密钥清单的结构和规则。其中只有声明已有实现；载体、读取与清单按步骤 2 至 5 落地，现状见 §9。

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
      "presentation": { "iamDisplayName": "集团统一认证" }
    }
  },
  "install": {
    "networkZones": { "dev": "http://devops.corp.example", "office": "http://devopsbg.corp.example" }
  }
}
```

- `config` 下的每个命名空间，是所属插件过去在补丁行里收到的那个对象，字段名与形态不变。`config.iam` 是做过 `allowInsecureHttp` 改写之后的运行形态；其中的 `desktop.iam` 子项只在允许内网 HTTP 且有 HTTP 端点时出现。
- 没有取值的命名空间与子项不写。密钥的取值不进这个文件，出包时自检每个密钥取值的字节都不在其中。
- `install` 段只给安装器。网络区域的两个入口写在这里，安装器据此探测并写区域记录，探测算法见[安装期网络区域判定与消费机制](network-zone.md)。
- 两处文件的权限都是 `0600`。包内那份列入 `SHA256SUMS`，安装器先核对它在其中的那一行，再复制。
- 在开发机上模拟企业环境，只需在 profile 根目录放一份合成取值的文件，并用管理员命令把合成密钥写进重定向的凭据库目录（`HELUO_FORGE_STORE_DIRECTORY`）。

### 7.2 底座对象与读取次序

`forgeEnterpriseBase` 在 `contractVersion`、`packageName`、`version`、`profile`、`network` 之外，增加 `config` 段里的每个命名空间。这五个名字是保留名。

底座读 profile 里的统一配置文件，只做结构校验，不对照声明：

- 文件是常规文件，不超过 256 KiB，是 JSON 对象，`schema` 等于 `heluo-enterprise-config/1`。
- `config` 是对象；命名空间名匹配 `/^[a-z][A-Za-z0-9]*$/` 且不是保留名；每个命名空间是对象，值只含 JSON 标量、数组与对象。
- 通过时原样公布并深冻结。不通过时不公布任何命名空间，记一条不含取值的日志 `ENTERPRISE_CONFIG_INVALID`。文件不存在时只有身份字段与 `network`。

`contractVersion` 保持 `1`。

读取次序：

- IAM 注入 `profileContext`，读统一配置文件的 `config.iam`，与行配置深合并后交给现有校验器。对象逐层合并，数组与标量整体覆盖。
- 其余扩展读取 `forgeEnterpriseBase.<命名空间>`，与行配置深合并后交给自己的校验器。
- 行配置里显式写出的字段覆盖统一配置文件里的同名取值。这与现在 profile 级补丁覆盖包内补丁的次序一致。
- 文件不存在时各扩展按现状运行。文件存在但 IAM 那一段通不过校验时，IAM 拒绝加载，底座随之不公布。

独立制包器与历史组合包继续向补丁行注入配置。行配置因此仍是各插件的覆盖层，不被取消。

### 7.3 密钥清单与预置

员工包根目录下的 `secrets/` 存放清单与密钥文件，权限都是 `0600`，列入 `SHA256SUMS`：

```jsonc
// secrets/secrets-delivery.json
{
  "schema": "heluo-secrets-delivery/1",
  "secrets": [
    {
      "plugin": "@heluo/forge-core-iam", "namespace": "iam", "ref": "corp-iam-client-secret",
      "file": "iam-client-secret.txt", "cipher": "aes-256-gcm", "sha256": "…", "bytes": 0,
      "binding": { "discoveryUrl": "https://iam.corp.example/.well-known/openid-configuration", "clientId": "dsh-desktop", "clientAuthMethod": "client_secret_basic", "previousIssuers": [] }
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
| 清单 | 每条列出扩展包名、命名空间、引用名、文件名、加密方式、摘要与长度。`binding` 由所属扩展解释，IAM 的绑定字段原样放入 |
| 文件 | 每个密钥一个文件。IAM 的文件名不变，其余为 `<命名空间>-<字段>.txt` |
| 信封 | 沿用 `heluo-client-secret/2` 的 AES-256-GCM 信封与密钥派生。附加认证数据绑定清单的 schema、扩展包名与引用名，IAM 另绑定客户端与端点 |
| 写入 | IAM 那一条走现有的 `client-secret set`，含 Discovery 解析、换绑定与失败诊断；其余各条走 `heluo-forge credential set --ref <引用> [--if-unchanged]` |
| 清理 | 写入成功后删除密钥文件。任何失败都保留文件并以错误码中止 |
| 兼容 | 没有清单、只有 `client-secret.json` 的旧包按原流程处理 |
| 标志 | 清单非空即 `secretEmbedded` 为真，`embeddedSecrets` 逐条列出；站点资格、桌面回执与草稿终检按清单判断 |

`credential set` 的取值只从标准输入读，须非空；标准输入是终端时拒绝。引用名符合凭据存储的规则，凭据库目录的解析与 `client-secret set` 相同。它是管理员预置命令，不使用员工身份；扩展运行时仍经 `ctx.credentials` 读取。

Linux 的 deb 包不内嵌密钥，由管理员按清单列出的引用逐个预置。

### 7.4 防护范围

下表是这套机制完整落地后的防护范围。在此之前，小原的令牌仍是插件包内的明文，也没有密钥清单，见 §9。

| 威胁 | 是否防护 | 依靠什么 |
|---|---|---|
| 取值进入公开仓库或公版制品 | 是 | 仓库只有声明；公版制品配置中性，由 `assertNeutralPatch` 校验 |
| 取值出现在 CI 日志 | 是 | 私有配置与密钥都经 Secret 传入，日志遮盖；映射不进脚本文本、命令行参数与错误信息 |
| 员工包被解包或转发后直接读出密钥 | 是 | 包内只有密文 |
| 持有员工包的人解出密钥 | 否 | 解密密钥材料写在安装器里并随包分发。密钥如何另行下发属于 [#437](https://github.com/hrygo/heluo-forge/issues/437) |
| profile 里的统一配置文件被改动 | 否 | 它与 profile 级补丁是同一个信任边界。安装器复制前核对摘要，IAM 校验自己那一段，底座只做结构校验 |
| 已安装目录留有含密钥的文件 | 是 | 安装器写入凭据库后删除密钥文件；任一步失败则中止并保留文件，不留下半完成状态 |
| 运行时代码绕过配置直接读 CI 键 | 是 | `check:repo` 扫描 `packages/*/src` 与 `services/*/src`，禁止从进程环境读取已声明的发布配置键；用例另行证明运行时源码不导入声明 |

## 8. 失败模式

| 场景 | 行为 |
|---|---|
| 声明不合法 | 声明加载失败，点名命名空间与键；导入它的检查器与制包脚本都不启动 |
| 生成物与声明不一致 | `check:repo` 失败，指出文件与行，提示运行 `write` |
| 映射块缺少标记 | `write` 在写任何文件之前拒绝并报 `BLOCK_MISSING`，不猜测落点，也不留下只改了一半的一对生成物 |
| 模板文件缺失 | `check:repo` 失败并提示运行 `write`；`write` 重新写出 |
| 统一配置文件结构不合法 | 底座不公布任何命名空间，记 `ENTERPRISE_CONFIG_INVALID`，日志不含取值 |
| 统一配置文件不存在 | 底座只公布身份字段与 `network`；各扩展按未配置运行 |
| IAM 那一段通不过校验 | IAM 拒绝加载，底座随之不公布，与行配置非法的结果相同 |
| 桌面壳与包版本不一致，读不到统一配置文件 | 按未配置处理：更新停用、名称用内置值、只允许 HTTPS。不回落旧文件 |
| 凭据引用未配置 | 相关功能拒绝，给出固定的原因码 |
| 密钥文件写入凭据库失败 | 保留文件并以错误码中止安装 |

## 9. 实现状态

各项以离线用例为证的部分不代表已与企业环境联调。步骤编号指实施方案 CORP-DSH-PLAN-041 的 §7。

| 环节 | 状态 | 依据 |
|---|---|---|
| 声明、自检与派生表 | 已实现，离线验证 | 三个包内的声明与工具侧的三张表并入一个文件；加载自检有用例 |
| 映射块、模板与同步检查 | 已实现，离线验证 | 生成物与改动前的内容一致，映射集合不变；对真实文件做过变异记录；发布工作流未实跑 |
| 统一配置文件贯通出包、安装器与桌面壳 | 未实现 | 步骤 2。现在仍写四个侧车文件，CI 取值仍写进插件补丁行 |
| IAM、底座与扩展改读统一配置文件 | 未实现 | 步骤 3。底座对象现在只有身份字段与 `network` |
| 密钥清单与 `credential set` | 未实现 | 步骤 4。现在只有 IAM 客户端密钥走交付文件，管理员命令只有它的专用两条 |
| 小原的键展平 | 未实现 | 步骤 5。两个键仍取 JSON 值，令牌在插件包内 |
| 目标机的安装、首启与首次企业登录 | 待验证 | 步骤 2 起按 `verify-app-regressions` 技能在三个平台取证 |

## 10. 验收

判据、角色与各项所属的步骤见实施方案 §9。与声明和生成物有关的三项已有离线用例：手改映射块或模板的一行，`pnpm check` 失败并指出文件；在映射块之外引用一个已声明的密钥，`pnpm check` 失败；声明里出现重名的键、没有引用的密钥或所属插件不接受的字段，声明加载失败。
