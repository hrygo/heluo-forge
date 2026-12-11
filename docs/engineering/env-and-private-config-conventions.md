# CI 环境变量与私有配置规范

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-ENG-005 |
| 文档名称 | CI 环境变量与私有配置规范 |
| 版本 | V0.13 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 负责 | 平台组（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-11 |
| 门禁 | 新增、改名或退役发布工作流的 Secret 与 Variable，或修改制包脚本的配置入口时对照复核；改声明后运行 `node scripts/env-contract.mjs write`。各条款的实现状态见 §1.3 |

> 编制依据：2026-12-09、2026-12-10 与 2026-12-11 对 `.github/workflows/release-bundle.yml`、统一声明 `services/forge-desktop/enterprise-config.mjs`、`scripts/lib/release-config.mjs`、`scripts/lib/release-workflow.mjs`、`scripts/lib/private-bundle.mjs`、`scripts/lib/nacos-release.mjs`、`scripts/lib/repo-rules.mjs`、`scripts/build-employee-package.mjs`、`scripts/stage-desktop-payload.mjs` 与相关用例的核验，以及随本规范落地的离线用例和对真实文件的变异记录。2026-12-10 项目负责人确认取值入口只有 GitHub CI，没有发布机。未实际触发发布工作流。GitHub 的 Secret 与 Variable 只按名称核对，取值不可读。2026-12-11 在锁定的 DSH `0.2.2-rc.5` 的隔离 Host 上核对了宿主对行配置的处理（§6.1），并对照 cordis `4.1.0` 与 `dsh-app-boot` 的源码。未核验项：已投放终端的现状。
>
> 关联文档：[开发约定](development-conventions.md)、[DSH 插件高阶规范](dsh-plugin-conventions.md)、[企业配置声明与读取机制](../architecture/enterprise-config.md)、[SQLite 存储规范](sqlite-storage-conventions.md)、[IAM 凭据接入指南](../../packages/forge-core-iam/docs/credential-access.md)、[Nacos 技能契约](../contracts/nacos-skills.md)、[桌面打包计划](../plans/2026-11-19-desktop-bundle-packaging.md)、[安装期网络区域判定与消费机制](../architecture/network-zone.md)、[实施计划](../plans/2026-12-09-env-and-private-config-standardization.md)、[企业配置单一声明与统一载体实施方案](../plans/2026-12-10-enterprise-config-single-source.md)。

## 1. 结论

本文规定 GitHub `release-bundle` 环境中的 Secret 与 Variable（下称 CI 变量）如何命名、如何声明、如何进入员工包、扩展包如何消费，以及保证它们不被绕过的检查。适用于 `release-bundle` 工作流、制包脚本和接收私有输入的扩展包。

- 仓库只放声明。取值只在 GitHub 的 `release-bundle` 环境里：没有发布机，仓库也不提供配置文件模板。
- 声明只有一个文件。一个 CI 变量对应一个标量、一个配置字段、一处声明。
- 工作流的映射块由声明生成，与声明一致。
- 管理员照 `node scripts/env-contract.mjs report` 录入。它列出每个键、取值来源与含义，是录入时对照的唯一清单。
- 私有配置在制包时写入私版制品，公版制品保持中性。
- 密钥不进补丁和插件包，只经交付文件进入系统凭据库。

声明之外，配置在包与终端上的载体、运行时的读取入口与防护范围见[企业配置声明与读取机制](../architecture/enterprise-config.md)。

### 1.1 术语

| 术语 | 含义 |
|---|---|
| CI 变量 | GitHub 环境 `release-bundle` 中保存的 Secret 或 Variable |
| 发布配置键 | 制包工具输入项的名字；CI 变量以它为名 |
| 本机配置文件 | `KEY=VALUE` 文件，不是取值入口；只供本地演练使用，见 §5.3 |
| 凭据引用 | 系统凭据库中一条记录的名字；配置里只出现引用，不出现取值 |
| 私有配置 | 不能进入公开仓库和公版制品、但不是凭据的取值，如内网地址、应用标识 |
| 密钥 | 用于认证的取值，如客户端密钥、密码、令牌 |
| 声明 | 登记全部发布配置键的唯一文件 `services/forge-desktop/enterprise-config.mjs`，只写键，不写取值 |
| 命名空间 | 声明里按归属划分的一组键，如 `iam`、`gitee`、`desktop` |
| 生成物 | 由声明写出的工作流映射块 |
| 员工包 | 统一构建产出的交付包，含插件、安装器和统一配置文件 |
| 统一配置文件 | 员工包根的 `enterprise-config.json`，承载构建收到的全部非密钥取值；安装器把它复制到 profile 根目录 |
| 公版制品 | 配置中性的公开制品 |
| 私版制品 | 注入企业配置后仅随受限草稿分发的制品 |

### 1.2 非目标

- 运行时的进程环境变量的命名与改名。本文只规定它与 CI 变量的边界，见 §3.4。
- 上游 DSH 与第三方工具自己的变量，以及 GitHub 自动注入的 `GITHUB_*`。
- 评审工具的 Secret（`OCR_*`、`PR_AGENT_*`），它们由各自的工作流约定。
- 各插件配置字段的具体形态，由模块设计与契约维护。
- 随公版交付的独立制包器与只走本机文件的密钥键。它们不是取值入口，去留见 issue #901。

### 1.3 条款状态

| 条款 | 状态 | 依据 |
|---|---|---|
| §3 命名与分类 | 已实现 | 小原的键是 9 个标量键，一个键对应一个标量 |
| §4 声明 | 已实现 | 全部 57 个键登记在统一声明里，加载时自检；Nacos 的 5 个键带旧形态标记，不经字段自检 |
| §5.1 GitHub 环境 | 已实现 | 无 |
| §5.2 工作流映射 | 已实现 | Secret 与 Variable 各自和声明双向相等；映射块由声明生成，`check:repo` 比对生成物与声明；构建步骤只带 `--config-from-env`；只有员工包作业映射配置键 |
| §5.3 本机配置文件 | 待退役 | 统一构建在 CI 上不读文件；解析器接受的键与声明逐个对应用例核对；独立制包器与 `HELUO_IAM_CLIENT_SECRET_FILE` 的退役见 issue #901 |
| §5.4 制包器 | 已实现 | 环境来源拒绝未声明的键；必填由声明决定；IAM、Gitee 与小原都复用插件的校验器，IAM 与 Gitee 的校验器与制品按字节绑定 |
| §5.5 制品落点 | 已实现 | 非密钥取值由统一配置文件承载；密钥由员工包的密钥清单承载，IAM 客户端密钥的绑定与小原的两个令牌都在清单里 |
| §5.6 平台差异 | 已实现 | Linux 的 deb 保留加密的密钥文件（#833）；三平台目标机未实测 |
| §6.1 配置消费 | 已实现 | IAM 与企业底座读统一配置文件，底座按命名空间公布；小原读底座公布的 `xiaoyuan` 命名空间 |
| §6.2 密钥消费 | 已实现 | 安装器按密钥清单把密钥写入凭据库，`credential set` 写入一个引用；小原在每次连接时按引用读取令牌。Nacos 独立包从包内文件读取，是 §2.2 所述的既有例外 |
| §7 守卫 | 已实现 | R5 的通用自检覆盖员工包清单交付的每个密钥，小原的两个令牌在内 |

以上“已实现”指仓库内有离线用例，发布工作流尚未带新生成的映射块实跑。

## 2. 现状

### 2.1 链路

| 步骤 | 现状 |
|---|---|
| 保存 | GitHub 环境 `release-bundle`，工作流有 8 处 `environment: release-bundle` |
| 声明 | 全部键登记在 `services/forge-desktop/enterprise-config.mjs`；制包脚本的键表、映射块与清单报告从它派生 |
| 录入 | 管理员照 `node scripts/env-contract.mjs report` 在环境里逐个保存；Secret 的取值保存后读不回 |
| 映射 | 构建步骤的 `env:` 块整行映射：员工包作业映射 2 个 Variable 与 44 个 Secret，桌面作业不映射配置键。映射 Secret 的行是生成块 |
| 提取 | 构建步骤只带 `--config-from-env`。环境来源按声明提取 IAM 的键，并拒绝未声明的 `HELUO_` 键；桌面更新、登录页显示名、网络区域入口与小原各走自己的提取函数，落点都取自声明 |
| 解析 | 环境来源先渲染成 `KEY=VALUE` 文本，再走与配置文件相同的解析器 |
| 校验 | IAM、Gitee 与小原都复用插件的校验器；IAM 与 Gitee 的校验器与制品按字节绑定 |
| 落点 | 非密钥写入员工包根的统一配置文件。IAM 的补丁行只留 `configFrom: "unified-file"`，小原的补丁行只留 `enabled: true`，都不带取值。IAM 客户端密钥与小原的两个令牌写入员工包的密钥清单 |
| 运行期 | 安装器把统一配置文件复制到 profile 根。IAM 读它，企业底座读同一份并把每个命名空间公布在 `forgeEnterpriseBase` 上；小原读其中自己的命名空间 |

### 2.2 键目录

共 57 个发布配置键，46 个经 CI 传入，其中 2 个是 Variable。表中省略各行的共同前缀。

| 模块 | 键 | 数量 | 类别 | CI | 落点 |
|---|---|---|---|---|---|
| IAM 登录 | `HELUO_IAM_` 加 `AUTH_MODE`、`ISSUER`、`DISCOVERY_URL`、`REVOCATION_ENDPOINT`、`CLIENT_ID`、`SCOPES`、`CALLBACK_PORT`、`CALLBACK_ADDRESS`、`CLIENT_AUTH_METHOD`、`CLIENT_SECRET_REF`、`CLIENT_SECRET`、`ALLOW_INSECURE_HTTP`、`MANAGED_MODELS_BASE_URL`、`DEFAULT_PROVIDER` | 14 | 私有配置 13，密钥 1 | 是 | 统一配置文件的 `config.iam`，运行期由 IAM 读 profile 里那一份；密钥走员工包的密钥清单 |
| IAM 其余 | `HELUO_IAM_` 加 `AUTHORIZATION_ENDPOINT`、`TOKEN_ENDPOINT`、`JWKS_URI`、`USERINFO_ENDPOINT`、`END_SESSION_ENDPOINT`、`PROFILE_FIELDS`、`REDIRECT_PATH`、`POST_LOGOUT_REDIRECT_URI`、`GATEWAY_RESOURCE`、`GATEWAY_CONSOLE_URL`、`DEFAULT_MODEL`、`MODEL_STREAM_IDLE_TIMEOUT_MS`、`MODEL_STREAM_MAX_RETRIES` | 13 | 私有配置 | 是 | 统一配置文件的 `config.iam`，运行期由 IAM 读 profile 里那一份 |
| 登录页显示名 | `HELUO_IAM_DISPLAY_NAME` | 1 | 私有配置 | 是 | 统一配置文件的 `config.desktop.presentation` |
| IAM 密钥文件 | `HELUO_IAM_CLIENT_SECRET_FILE` | 1 | 密钥 | 否 | 与 `HELUO_IAM_CLIENT_SECRET` 相同；只能经本机文件给出，退役见 issue #901 |
| 桌面更新 | `HELUO_DESKTOP_UPDATE_` 加 `URL`、`CHANNEL`、`PUBLIC_KEY`、`ALLOW_INSECURE_HTTP` | 4 | 私有配置 | 是 | 统一配置文件的 `config.desktop.update` |
| 网络区域 | `HELUO_NETWORK_ZONE_` 加 `DEV_DOP`、`OFFICE_DOP` | 2 | 私有配置 | 是 | 统一配置文件的 `install.networkZones` |
| Gitee | `HELUO_GITEE_` 加 `CLI_PATH`、`HOST`、`TIMEOUT_MS`、`AUTH_ENV`、`PERSISTENT_TOKEN` | 5 | 私有配置 | 否 | 历史组合包的 `heluo-gitee` 补丁行；不进员工包 |
| Nacos | `HELUO_NACOS_` 加 `SERVER_URL`、`NAMESPACE_ID`、`USERNAME`、`TIMEOUT_MS`、`PASSWORD` | 5 | 私有配置 4，密钥 1 | 否 | 技能管理器独立包的补丁行或包内文件；不进员工包 |
| 小原 | `HELUO_XIAOYUAN_` 加 `DEV_`、`OA_` 各接 `API_BASE_URL`、`BROKER_URL`、`PULSAR_NAMESPACE`、`PULSAR_TOKEN`，以及 `BOT_NAME` | 9 | 私有配置 7，密钥 2 | 是 | 统一配置文件的 `config.xiaoyuan`；两个令牌走员工包的密钥清单 |
| 统一构建 | `HELUO_PUBLIC_LICENSE`、`HELUO_WITH_ENGINEERING`、`HELUO_COMPANION_NPM_REGISTRY` | 3 | 普通配置 2，私有配置 1 | 是 | 命令行参数 |

小原的 9 个键都可选：一个也不保存时员工包不带小原插件；保存了任一个时 7 个非密钥键必须齐全。它们随统一配置文件与密钥清单进员工包，插件只在 Windows x64 的桌面载荷里保留。用哪个环境不是键：插件按安装器判定的网络区域在两个环境里选用一个。

Gitee 的令牌不进出包：5 个键都是连接参数，令牌在运行时取自用户的凭据库。员工包里的研发套件保持配置中性，企业底座没有 Gitee 行，Gitee 主机配置在目标 profile 上，所以工作流不映射这组键。Nacos 的 5 个键不并入员工构建，继续作为技能管理器独立包的输入；它的账号密码按 [Nacos 技能契约](../contracts/nacos-skills.md)已确认的要求随独立包预置，是本文之前已有的例外，不随本文改动。员工包构建不从环境读取这两组键。统一构建的三个输入经命令行参数给出。其中伴随包的 npm 源是内网地址，按 §3.3 存为环境的 Secret，由工作流映射给构建步骤；它在日志里被遮盖，未保存时构建不带可选的伴随包。网络区域的两个键由统一构建读进员工包统一配置文件的 `install.networkZones`：安装器在安装时探测两个入口并记录所在网络，插件不读取这两个键，机制见[安装期网络区域判定与消费机制](../architecture/network-zone.md)。

### 2.3 差距

| 编号 | 差距 | 后果 |
|---|---|---|
| G1 | 已关闭：小原的键是 9 个标量键，经声明的字段自检（步骤 5）；带旧形态标记的只剩 Nacos 的 5 个键 | 无 |
| G2 | 已关闭：小原的两个令牌经员工包的密钥清单交付，安装时写入凭据库（步骤 5） | 无 |
| G3 | 已关闭：员工包有密钥清单，`credential set` 可以预置任一引用（步骤 4） | 无 |
| G4 | 已关闭：小原读统一配置文件的 `xiaoyuan` 段，它的补丁行只留 `enabled: true`（步骤 5） | 无 |

四项差距均已关闭，处置与步骤见[企业配置单一声明与统一载体实施方案](../plans/2026-12-10-enterprise-config-single-source.md)。

## 3. 命名与分类

### 3.1 数据分类

| 类别 | 判定 | 例 | 允许出现的位置 |
|---|---|---|---|
| 普通配置 | 可以进入公开仓库和公版制品 | 许可证标识、是否附带研发扩展包 | CI 的 Variable、代码默认值、补丁 |
| 私有配置 | 不能公开，泄露后不构成凭据 | 内网地址、client ID、命名空间、实例显示名 | CI 的 Secret、私版补丁 |
| 密钥 | 用于认证 | 客户端密钥、密码、令牌 | CI 的 Secret、密钥交付文件、系统凭据库 |

判定按顺序进行：是凭据即为密钥；否则不能进入公开仓库的为私有配置；其余为普通配置。无法判定时取更严的一类。企业内网主机地址、账号与个人数据按 [SECURITY.md](../../SECURITY.md) 不得进入仓库，归入私有配置或密钥。

密钥不得出现在补丁、插件包、日志、命令行参数、错误信息和模型上下文中。

### 3.2 键名规则

- 格式为 `HELUO_<模块>_<键>`，全部大写，下划线分隔。
- `<模块>` 取包名去掉作用域、`forge-` 前缀与 `plugin-`、`core-` 层级词后的部分，如 `@heluo/forge-plugin-gitee` 对应 `GITEE`，`@heluo/forge-plugin-devops-workbench` 对应 `DEVOPS_WORKBENCH`。层级词不进键名，现有键的模块段保持不变。
- `<键>` 对应配置字段，字段名转为大写下划线，如 `callbackPort` 对应 `CALLBACK_PORT`。
- 一个键只对应一个标量取值，不使用 JSON 或其他结构化取值。
- 键名一经发布保持不变。Secret 的取值读不回，改名等于让管理员重新录入。退役的键列入退役名单，用于对旧配置给出明确报错。
- 同一个字段既有运行时环境变量又有发布配置键时，后缀相同、前缀不同：运行时环境变量用 `HELUO_FORGE_`，如 `HELUO_FORGE_DEVOPS_DOP_ENDPOINT`；发布配置键用 `HELUO_`。

### 3.3 Secret 与 Variable 的选择

| 种类 | 用于 | 现有 |
|---|---|---|
| Secret | 私有配置与密钥 | 其余 37 个 |
| Variable | 可以公开的取值 | `HELUO_PUBLIC_LICENSE`、`HELUO_WITH_ENGINEERING` |

拿不准时用 Secret。可选键不设 Secret 即为未配置，不需要占位取值；工作流传入的空字符串按未设置处理。

### 3.4 与运行时环境变量的边界

- CI 变量只在出包时被制包工具读取。插件在终端上看到的是配置字段与凭据引用，看不到键名。
- `HELUO_FORGE_` 前缀属于运行时的进程环境变量。`packages/*/src` 与 `services/*/src` 不得从进程环境读取已声明的发布配置键。
- 密钥不设进程环境变量。唯一的例外是在执行边界为第三方命令行注入它自己的契约变量，取值来自凭据库。

## 4. 声明

### 4.1 声明文件

全部发布配置键在一个文件里声明：`services/forge-desktop/enterprise-config.mjs`。它导出 `ENTERPRISE_CONFIG`，按命名空间组织；每个命名空间写明 `owner`（所属包的包名，没有归属时为 `null`）和它的 `keys`，键的属性名即键名。声明是键名的唯一来源：制包脚本的键表、工作流的映射块与清单报告都从它派生，别处不另存一份。

声明是纯数据模块，不导入其他包的源码。取值是否被所属插件的配置接受，由出包脚本导入该插件的校验器核对；出包工具链因此只需带上这一个文件和各校验器。现有的命名空间、键数与归属见[企业配置声明与读取机制](../architecture/enterprise-config.md) §5.1。

| 属性 | 层级 | 必填 | 含义 |
|---|---|---|---|
| `owner` | 命名空间 | 是 | 所属包的包名；没有归属时为 `null` |
| `sensitivity` | 键 | 是 | `public` 为普通配置，`private` 为私有配置，`secret` 为密钥 |
| `kind` | 键 | 是 | `url`、`host`、`path`、`integer`、`boolean`、`enum`、`list`、`mapping`、`text` 之一 |
| `field` | 键 | 非密钥必填 | 取值的落点，支持点号：相对所属命名空间的配置字段路径。带固定引用的密钥也写它，说明这个密钥填哪个字段，这时它不写进任何文件。构建自身的输入是命令行参数，没有这一项 |
| `ref` 或 `refField` | 键 | 密钥必填 | 凭据引用名，或指出引用来自哪个配置字段。写 `ref` 时须同时写 `field`，引用名须等于 `<命名空间>_<字段>` |
| `validate` | 键 | 密钥必填 | 取值校验函数；非密钥字段由插件的 `Config` 校验，不在此重复 |
| `required` | 键 | 是 | 缺失是否导致构建失败 |
| `ci` | 键 | 否 | 是否映射进发布工作流，缺省为 `true` |
| `channel` | 键 | 否 | `secret` 或 `variable`，缺省为 `secret` |
| `job` | 键 | 否 | 映射到哪个作业，缺省为员工包作业；取值为 `employee` 或 `desktop-windows` |
| `reason` | 键 | `ci` 为 `false` 时必填 | 不映射的原因 |
| `description` | 键 | 是 | 这个键的含义与填写约束，一句话；`report` 原样输出，管理员录入时读的就是它 |
| `legacy` | 键 | 否 | 旧形态标记，值写明形态；带标记的键不要求上面的必填项 |

```js
// services/forge-desktop/enterprise-config.mjs，节选
export const ENTERPRISE_CONFIG = Object.freeze({
  desktop: {
    owner: '@heluo/forge-desktop',
    keys: {
      HELUO_DESKTOP_UPDATE_URL: {
        field: 'feedUrl', sensitivity: 'private', kind: 'url', required: false,
        description: '桌面更新源地址，必须是 https；内网 http 需同时设 HELUO_DESKTOP_UPDATE_ALLOW_INSECURE_HTTP=true',
      },
    },
  },
});
```

```js
// 密钥条目示意：IAM 客户端密钥，引用名来自 HELUO_IAM_CLIENT_SECRET_REF
HELUO_IAM_CLIENT_SECRET: {
  refField: 'clientSecretRef', sensitivity: 'secret', kind: 'text', required: false, validate: nonEmptySecret,
  description: 'IAM 客户端密钥；不进补丁，随员工包以独立文件交付，安装时写入系统凭据库',
},
```

声明规则：

- 只含名称、类型和说明，不含取值；示例一律使用 `corp.example` 等占位。
- 键名在全部声明中唯一，一个键只属于一个命名空间。
- 声明加载时自检，不通过即失败：键名符合 §3.2；类别、类型、渠道与作业名合法；只有普通配置走 `variable`；不映射的键写明原因；密钥有引用与校验函数，私有配置有落点；每个键有 `description`。IAM 与 Gitee 的 `field` 还须是所属插件 `Config` 接受的字段，小原的 `field` 须是它的企业命名空间接受的字段。写入其他文件的键，用例证明取值到达该落点。
- 环境来源里取值为空的键按未设置处理，密钥也一样：可选密钥不录入即未配置，不随包交付，工作流传入的空字符串不触发校验（与 §3.3 一致）。`required` 为真的键缺失即构建失败；取值给了而校验不过，构建同样失败。
- 仍按旧形态交付的键带 `legacy` 标记，登记在所属命名空间下：现在只有 Nacos 的 5 个键。它们不经字段自检，在清单报告中单列，不再增加。
- 同一组的键共用一个不映射的原因，在声明文件里写成一处常量。

### 4.2 派生物

以下内容由声明派生，不手工维护第二份：

- 制包器的键表、环境的未知键检查与各模块的声明视图，见 `scripts/lib/release-config.mjs`。
- Nacos 的键与字段对照表，见 `scripts/lib/nacos-release.mjs`。
- 清单报告，由 `node scripts/env-contract.mjs report` 输出，加 `--json` 得到结构化结果。它列出每个键的名称、类别、取值来源与 `description`，不含取值；管理员照它录入。

### 4.3 生成物

工作流的映射块由声明写出，不手工编辑：

| 生成物 | 位置 | 内容 |
|---|---|---|
| 映射块 | `.github/workflows/release-bundle.yml`，每个作业一段 | 起止各一行标记 `# >>> release-config:<作业>` 与 `# <<< release-config:<作业>`；块内每个键一行 `键名: ${{ secrets.键名 }}`，按声明次序排列 |

`node scripts/env-contract.mjs write` 写出映射块。`node scripts/env-contract.mjs check-sync` 把它与声明比较，`check:repo` 执行同一项检查，下列任一情况都失败并指出文件与行：

- 某个作业没有完整的映射块：起止标记缺失、重复或先后颠倒。
- 映射块的内容与声明生成的不是逐行相同，包括块内多出或少掉一行。
- 已声明的密钥在映射块之外被引用。

映射块缺少标记时 `write` 在写任何文件之前停止，不猜测落点。仓库里没有配置文件模板：取值只经环境录入，管理员对照的是 `report`。

## 5. 出包

### 5.1 GitHub 环境

- 只使用 `release-bundle` 一个环境，它是取值的唯一入口。项目没有发布机。
- Secret 的名字与键名一致，一个 Secret 对应一个标量取值。
- Secret 的取值读不回：录入后仓库只能看到名字。重录之前先确认取值的来源仍在。
- 工作流不在日志里打印映射后的变量。日志遮盖只是兜底，不作为保护手段。

### 5.2 工作流映射

- 只在构建步骤的 `env:` 块整行映射，写成 `键名: ${{ secrets.键名 }}`。
- 映射 Secret 的行写在生成块里，由声明生成，不手工增删。Variable 的映射行手写在块外。
- 映射的 Secret 集合与声明中 `ci` 为真、`channel` 为 `secret` 的键相等，两个方向都检查。
- 读取的 Variable 集合与声明中 `channel` 为 `variable` 的键相等，两个方向都检查。
- 已声明的密钥不在生成块之外被引用。
- 不在 `run:`、`with:` 或条件表达式里直接展开 Secret。
- 映射后的变量只传给制包脚本，不参与版本号、文件名与提交信息。
- 构建步骤只带 `--config-from-env`，工作流不读任何配置文件。

### 5.3 本机配置文件

本机配置文件不是取值入口。它只供本地演练使用：在开发机上用一份 `KEY=VALUE` 文件跑制包脚本，得到指向模拟服务的测试包。统一构建在 CI 上不读它（§5.2）。随公版交付的独立制包器读同一种文件，它与只走文件的 `HELUO_IAM_CLIENT_SECRET_FILE` 的退役见 issue #901。

- 权限 0600。
- 放在仓库之外；放在仓库内时必须未被 Git 跟踪且受 Git 忽略。
- 按纯数据解析：不接受 `export`、命令替换、变量展开与续行；引号只用于包裹取值。
- 只接受声明里配置各包的键：IAM、Gitee、小原、桌面壳与网络区域的已声明键，以及 Nacos 的键。统一构建自己的输入报 `CONFIG_UNKNOWN_KEY`；解析器接受的键与声明逐个对应，由用例核对。
- `HELUO_IAM_CLIENT_SECRET_FILE` 是唯一不映射进工作流的密钥键，它指向另一个 0600 文件。

真实的取值只在 `release-bundle` 环境里；本机文件只放演练用的合成取值。

### 5.4 制包器

| 步骤 | 规则 |
|---|---|
| 读取声明 | 导入统一声明，以及待构建的每个包的 `Config` 校验器；校验器与制品按字节绑定 |
| 解析 | 环境来源渲染成 `KEY=VALUE` 文本后走与配置文件相同的解析器；环境中出现未声明的 `HELUO_` 键即失败 |
| 校验 | 非密钥经插件的 `Config` 校验并做跨字段检查；密钥经声明的 `validate` 校验 |
| 必填 | 声明中 `required` 为真的键缺失即失败，`HELUO_IAM_AUTH_MODE` 是其中之一 |
| 写入 | 非密钥写入员工包根的统一配置文件；各插件的命名空间同时写入该插件补丁行的 `config:`；密钥写入密钥交付清单 |
| 报错 | 只点名键名，不回显取值 |
| 自检 | 敏感扫描、闭包校验、独立验包；公版输入必须配置中性 |

校验失败的键在第一份制品产出之前就被拒绝。CI 上不核验 Discovery，因为 runner 访问不到企业 IAM；回执记为未核验，首次企业登录时验证。

### 5.5 制品落点

| 取值类别 | 落点 | 说明 |
|---|---|---|
| 插件的私有配置 | 统一配置文件的 `config.<命名空间>` | 员工包里只有历史组合包与独立制包器的包仍把取值写进插件补丁行的 `config:` |
| 密钥 | 员工包根 `secrets/` 下的密钥清单 `secrets-delivery.json`，以及每个密钥一个 `0600` 的加密文件 | 都列入 `SHA256SUMS`。清单只有名称、摘要与绑定信息，权限与其余包内文件相同 |
| 统一配置文件 | 员工包根的 `enterprise-config.json`，列入 `SHA256SUMS`，权限与其余包内文件相同 | 没有取值的段不写；密钥取值不进这个文件 |
| 桌面壳读取的配置 | 统一配置文件的 `config.desktop`，分 `update`、`presentation`、`iam` 三段 | 文件缺失或不成形时按未配置处理 |
| 安装器读取的配置 | 统一配置文件的 `install.networkZones` | 文件不可信时以 `ENTERPRISE_CONFIG_INVALID` 停止安装 |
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

IAM 客户端密钥的现有流程并入同一清单，绑定信息保留；旧包里 tarball 旁的两个文件仍按原流程处理。小原的两个令牌各占清单里的一条，引用名 `xiaoyuan_dev_pulsar_token` 与 `xiaoyuan_oa_pulsar_token`；这两个键留空时清单里没有对应条目，引用由管理员预置。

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
| 随员工包交付的密钥 | 安装器按密钥清单逐条写入；管理员在不带密钥的包上用 `heluo-forge credential set --ref <引用>` 预置 |

规则：

- 引用未配置时功能拒绝，并给出固定的原因码。
- 每次使用前读取，不在磁盘、配置文件或进程全局变量中长期缓存。
- 读取与写入方法见 [IAM 凭据接入指南](../../packages/forge-core-iam/docs/credential-access.md)。

## 7. 守卫

| 编号 | 规则 | 判据 |
|---|---|---|
| R1 | 工作流映射与声明双向相等 | `check:repo`，Secret 与 Variable 各自检查；映射 Secret 的行须与密钥同名（runner 令牌除外），注释行不计 |
| R2 | 取值只经环境进入构建 | 用例：工作流的构建步骤只带 `--config-from-env`，不读配置文件 |
| R3 | 清单报告与声明一致 | 用例：`report` 列出每个键与它的 `description`，不列声明之外的键，不含取值 |
| R4 | 声明的每个键都有读取点 | 声明加载时自检；用例证明每个键到达它的字段 |
| R5 | 密钥不出现在补丁与插件包 | 用例证明密钥不进补丁与回执。统一构建在打包前自检：每个密钥取值的字节不在 `secrets/` 之外的包内文件与任何 tarball 里，出现即以 `SECRET_EXPOSED` 停止 |
| R6 | 公版制品配置中性 | `assertNeutralPatch` |
| R7 | 运行时代码不读取已声明的发布配置键 | `check:repo` 扫描 `packages/*/src` 与 `services/*/src` 的全部层级，不含其下的 `node_modules`、`lib` 与 `pulsar-sdk` 目录 |
| R8 | 工作流的映射块与声明一致 | `check:repo`：声明给了配置密钥的每个作业的块完整，内容与声明生成的逐行相同，已声明的密钥不在块外被引用；注释行不计 |

R4 与 R7 是静态检查，运行时动态拼接的名字检不出。R8 比较的是生成物本身，手改一个空格也会被报出。

## 8. 实现者清单

新增一个 CI 变量时：

1. 在插件的 `Config` 中增加字段与校验。私有配置不给代码默认值，并确定缺失时的行为。
2. 在 `services/forge-desktop/enterprise-config.mjs` 的所属命名空间下增加一个键，写明 `description`。密钥同时给出 `ref` 或 `refField` 与 `validate`，随员工包交付的密钥写 `ref` 与它填的 `field`，引用名为 `<命名空间>_<字段>`；不映射进工作流的键写 `ci: false` 与 `reason`。
3. 运行 `node scripts/env-contract.mjs write`，写出工作流的映射块。
4. 运行 `node scripts/env-contract.mjs report` 核对键名与说明。
5. 运行时从 `forgeEnterpriseBase.<命名空间>` 读取该字段，以原始行配置为覆盖层；不读环境变量，不读统一配置文件。密钥经 `ctx.credentials` 读取，配置里只放引用名。
6. 在包的 README 中写明字段用途，示例使用占位取值。
7. 运行 `pnpm check`。

需要管理员录入的键，把 `report` 里对应的几行交给管理员：键名、类别、取值来源与说明。Secret 保存后读不回，录入前先确认取值的来源仍在。

## 9. 验收

每条对应一个可判定的断言。前七条由离线用例覆盖；第八条对员工包清单交付的每个密钥有用例，小原的两个令牌在内；第九条待目标机验证，系统包的 deb 除外，它留在原处的是密文；第十条由离线用例与锁定宿主上的宿主装配用例覆盖。

- 从工作流删去任一映射行，或映射一个未声明的键，`check:repo` 失败。
- 手改映射块的一行，或在映射块之外引用一个已声明的密钥，`check:repo` 失败并指出文件与行。
- 声明里出现重名的键、没有引用的密钥、没有说明的键或所属插件不接受的字段时，声明加载失败并点名。
- 在环境来源放入未声明的 `HELUO_` 键，构建报 `CONFIG_UNKNOWN_KEY`。
- `HELUO_IAM_AUTH_MODE` 缺失时构建失败。
- IAM 显式端点模式的必填键可以只靠 CI 变量出包。
- 工作流的构建步骤只带 `--config-from-env`；`report` 列出每个键与它的说明。
- 任一密钥的取值，其字节不出现在同一次构建的任何补丁与 tarball 中。
- 全新终端安装完成后，已安装目录中没有含密钥的文件（系统包的 deb 除外），密钥可由 `ctx.credentials.resolve` 读出。
- IAM 的行指明以统一配置文件为载体时，文件缺失则拒绝加载；文件在则生效的取值取自文件，不被校验器的默认值盖掉。
