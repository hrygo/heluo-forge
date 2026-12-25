# 安装期网络区域判定与消费机制

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-ARCH-008 |
| 文档名称 | 安装期网络区域判定与消费机制 |
| 版本 | V0.11.0 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | DSH 平台组（代拟） |
| 负责 | 平台组（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-24 |
| 门禁 | 进入交付前在真实办公网与开发测试网、三平台安装路径和锁定宿主上取证，判据见 §8；包源随区域写入终端的机制已离线验证，两个网络的真实源地址录入后出包并在三平台终端上从企业源取包待取证；§9 的问题由对应责任方答复 |

> 编制依据：[issue #776](<https://github.com/hrygo/heluo-forge/issues/776>) 给出的背景——同一个员工包投放到办公网与开发测试网，部分插件只在其中一个网络运行。实现依据为 2026-12-10 核对的员工安装器、统一构建、企业底座及下游插件代码；随包扩展是否启用、适用哪个网络的入口于 2026-12-13 并入发布配置文档（[#783](https://github.com/hrygo/heluo-forge/issues/783)，[ADR-39](platform-architecture.md#14-架构决策记录)），2026-12-16 起改由仓库的构建配置文件 `deploy/build.json` 给出（[#1042](https://github.com/hrygo/heluo-forge/issues/1042)，[ADR-41](platform-architecture.md#14-架构决策记录)）；除企业底座外随包交付的插件都归桌面扩展、由员工包作业各构建一次，是项目负责人 2026-12-13 裁定的（[#955](https://github.com/hrygo/heluo-forge/issues/955)，[ADR-40](platform-architecture.md#14-架构决策记录)）。区域结论用来选择当前网络的企业包源、由安装器写进包管理器的配置，是项目负责人 2026-12-20 确认的（[#1157](https://github.com/hrygo/heluo-forge/issues/1157)，实现见 [#1202](https://github.com/hrygo/heluo-forge/issues/1202)）。仓库锁定的宿主是 DSH `0.2.2-rc.5`，其依赖注入框架为 cordis `4.1.0`。底座对区域记录的发布已在锁定宿主的隔离 Profile 验证。底座与安装器的其他结果见[企业账号与模型组合包详细设计的验证记录](../design/plugins/forge-enterprise.md#实现与验证记录)，真实双网探测与三平台安装待验证。
>
> 关联文档：[企业配置声明与读取机制](enterprise-config.md)、[企业配置端到端方案](enterprise-config-end-to-end.md)、[CI 环境变量与私有配置规范](../engineering/env-and-private-config-conventions.md)、[公版插件、企业私有包与官方 DSH 集成方案](public-enterprise-bundle.md)、[企业账号与模型组合包详细设计](../design/plugins/forge-enterprise.md)、[DevOps 接入详细设计](../design/plugins/forge-devops.md)、[DOP 工作台插件详细设计](../design/plugins/forge-devops-workbench.md)、[桌面安装包与员工包制作方案](../plans/2026-11-19-desktop-bundle-packaging.md)、[DSH 插件高阶规范](../engineering/dsh-plugin-conventions.md)。

## 1. 结论

员工终端安装后保持同一网络，办公网与开发测试网访问各自的 DOP 入口，因此网络区域只在安装时判定一次。本文确定这条链路的全部环节：判定规则由发布配置文档给出，随包扩展是否启用、适用哪个网络由仓库的构建配置文件 `deploy/build.json` 给出，统一构建把结论写进员工包的统一配置文件与清单；员工安装器在安装任何插件之前确定区域，把结论写进 profile，不适用当前区域的扩展不装入；企业底座读取该记录，放进它面向下游的唯一对象 `forgeEnterpriseBase` 的 `network` 字段。下游扩展在入口读取这个字段。IAM 先于底座装配，启用分网模型网关时与底座共用区域记录读取器。

区域结论还决定终端从哪一组企业源取包。两个网络各有一个企业 npm 源和一个 Python 包索引，随员工包交付；安装器在区域确定后把当前网络的那一组写进包管理器读取的配置：profile 的 `.npmrc` 立即写入，用户级的 `~/.npmrc` 与 pip 配置在安装成功后写入。此后终端上的取包都走企业源，用户自己已配过源的文件保持不动。

安装终态包括自动唯一确定、用户显式选择和阻断。区域结论由企业底座统一承载，是仅适用单一网络的随包扩展得以启用的先决条件。真实双网上的探测、三平台安装路径与从企业源取包待验证。

## 2. 范围与非目标

- 范围
  - 统一构建输出中的判定规则与扩展适用区域声明。
  - 员工安装器的区域判定、用户兜底、记录与扩展裁剪；命令行与桌面壳内嵌 CLI 调用同一脚本，使用同一契约。
  - 企业底座把结论放进 `forgeEnterpriseBase` 的 `network` 字段，以及插件、CLI、工具与后台任务取用区域结论的方式。
  - 两个网络的企业 npm 源与 Python 包索引随员工包交付，员工安装器按判定的区域把当前网络的那一组写进终端上包管理器读取的配置。
- 非目标
  - 运行期探测、切换或派生区域与入口；对已装扩展做运行期门禁。
  - 在运行期为 DOP、npm 源与 Python 包索引以外的企业服务选择地址。区域结论只携带 DOP 入口；包源在安装期写进包管理器各自的配置文件，不进区域结论。
  - 私服本身的建设与账号。源以匿名只读的地址交付，配置里不带令牌。
  - 员工身份与授权。探测不带凭据，区域结论不授权任何操作，员工身份仍只经 `forge-iam` 校验。

## 3. 现状与约束

| 约束 | 事实与影响 |
|---|---|
| 两个网络、两个入口 | 办公网与开发测试网各有一个 DOP 入口，终端装完不换网络。适用性因此在安装期一次裁定，运行期不再判定 |
| 安装器单文件自包含 | 员工安装器只依赖 Node 内置模块，不引用仓库内模块。统一配置文件的结构在构建脚本、桌面壳与安装器各声明一份，由契约用例核对三处一致；区域记录的解析在安装器和企业底座包各实现一份，文件名、`schema` 与校验规则相同，由安装器用例核对两侧一致 |
| 宿主的服务机制 | 插件经 cordis（DSH 宿主的依赖注入框架）的 `ctx` 按名字取服务。Forge 扩展的装配门要求企业底座先登记 `forgeEnterpriseBase` 及其版本化同名服务，扩展才加载；底座交给下游的内容都在这个对象上（[DSH 插件高阶规范 §3.1](../engineering/dsh-plugin-conventions.md#31-p1-装载形态先定再谈结构)） |
| 配置入口 | 两个入口的地址是企业取值，写在 `release-bundle` 环境的 Secret `HELUO_RELEASE_CONFIG` 这一份发布配置文档里；哪些扩展随包、各自适用哪个网络由仓库的构建配置文件 `deploy/build.json` 给出（[规范 §4.4](../engineering/env-and-private-config-conventions.md#44-仓库的构建配置文件)）。仓库里另有键的声明与扩展的登记表，不含取值 |
| 随包范围随代码评审 | 哪些扩展随包由仓库的构建配置文件决定，是取值不进仓库的唯一例外：它说明这个 tag 出什么包，不是密钥，也不是内网地址。文件或列表不写时，员工包不带可选的桌面扩展 |
| 两个网络、两组企业源 | 办公网与开发测试网各有一个企业 npm 源和一个 Python 包索引，私服匿名只读，不开放公网备用源。办公网连不上公网；开发测试网连得上，但企业私服是唯一 npm 制品源。终端上的取包因此一律走当前网络的企业源，源随包交付，安装器按区域取一组写入 |

## 4. 机制

### 4.1 总览

区域的判定经手三份文件和底座对象上的一个字段，每份载体只有一个写入方，读取方固定。区域结论还决定包管理器用哪一组企业源，安装器据此写三处配置文件（§5.5）：

| 载体 | 位置 | 写入方 | 读取方 |
|---|---|---|---|
| `enterprise-config.json` 的 `install.networkZones` | 员工包根，列入 `SHA256SUMS` | 统一构建 | 安装器 |
| `employee-manifest.json` | 员工包根，列入 `SHA256SUMS` | 统一构建：每个列出的扩展一行，带它适用的区域 | 桌面壳盘点、安装器 |
| `.heluo-network-zone.json` | profile 根（`<DSH_HOME>/profiles/<名>/`），权限 `0600` | 安装器 | 企业底座、配置分网网关的 IAM、配置分网更新源的桌面壳 |
| `forgeEnterpriseBase.network` | 运行期对象字段，不落盘 | 企业底座 | DOP 插件、工作台和小原AI助手 |
| `enterprise-config.json` 的 `install.packageSources` | 员工包根，列入 `SHA256SUMS` | 统一构建 | 安装器 |
| profile 的 `.npmrc` | profile 根，安装器自己的文件 | 安装器 | 宿主的 `dsh plugin`（在 profile 目录里运行的 pnpm） |
| `~/.npmrc`、pip 的用户配置 | 用户目录 | 安装器只写带自己标记的行；用户自己的 `registry`、`index-url` 行优先 | 用户终端里的 npm、pnpm 与 pip，内置 Python 的 pip |

```mermaid
flowchart LR
  document["发布配置文档：两个区域的 DOP 入口与两个网络的包源"] -->|区域的 DOP 入口与包源| rules["enterprise-config.json"]
  build["deploy/build.json：随包的扩展与各自的适用区域"] -->|扩展列表与区域键| manifest["employee-manifest.json"]
  rules --> installer["员工安装器：确定区域，裁剪扩展"]
  manifest --> installer
  installer -->|成功路径写入| record[".heluo-network-zone.json"]
  installer -->|不适用的扩展不装入| ext["随包扩展"]
  installer -->|区域确定后写当前网络的源| sources["profile/.npmrc、~/.npmrc、pip 配置"]
  sources -->|包管理器读取| managers["dsh plugin、npm、pnpm、pip"]
  record -->|底座挂载时读取| baseRow["企业底座"]
  baseRow -->|放进唯一对象| svc["forgeEnterpriseBase.network"]
  svc -->|装配门放行后直接读| consumers["DOP 插件、工作台和小原AI助手"]
```

### 4.2 安装期：确定区域

员工安装器在任何插件安装动作开始之前确定区域。包内的统一配置文件 `enterprise-config.json` 先按 `SHA256SUMS` 核对：读不出、摘要不符或不成形时整包不可信，以 `ENTERPRISE_CONFIG_INVALID` 阻断，`--dry-run` 同样阻断。文件可信后取其中的两个入口：入口不合规时以 `NETWORK_ZONE_RULES_INVALID` 阻断安装，`--dry-run` 只告警；包内没有该文件或没有入口时不判定，其余与没有区域机制时一致，此时指定 `--network-zone` 同样被拒绝。规则可用时按下面的顺序取第一个有结论的来源：

1. **用户指定**：给了 `--network-zone <dev|office>` 时直接采用。
2. **已有记录**：profile 里已有记录，两个入口与包内规则一致，且没有通过 `--network-zone` 指定别的区域时直接沿用，不再探测。
3. **探测**：对两个入口各发一次无认证的 `GET /`，不跟随跳转、不携带凭据，两路并行，总时长 4 秒。收到任意合法 HTTP 响应（2xx、3xx、4xx、5xx）即视为该入口可达，`302` 等重定向由手动重定向直接返回，不跳转到登录页；恰好一个入口可达时取该区域。
4. **用户兜底**：两个入口都可达，或都不可达（超时、解析失败、连接被拒等未收到合法 HTTP 响应的传输失败）时自动判定失败，由用户选择运行环境——命令行交互提示，或桌面壳首启选择页。非交互且未指定、或用户取消时以 `NETWORK_ZONE_UNDETERMINED` 阻断安装，退出码为 1，此时没有安装任何插件，也不写 profile。

记录与规则不一致，或指定的区域与记录不同时不沿用，继续向下取结论。终端换网络后因此要带 `--network-zone` 重跑安装器，不带参数会沿用旧记录。结论在安装的成功路径上写入 profile 根（§5.3）：安装底座与研发套件、写入扩展都成功之后才写，安装失败不留下记录。探测结果只是安装器内部的中间结果，不构成安装结论；安装终态只有自动唯一确定、用户显式选择、阻断三种，公共契约里没有 `unknown`。

区域确定之后，安装器从同一个文件取 `install.packageSources` 里当前网络的那一组（§5.5），立即写入 profile 的 `.npmrc`。它早于这次安装里的每一次取包：工具链与随包扩展都经 `dsh plugin` 在 profile 目录里取包。用户级的 `~/.npmrc` 与 pip 配置只在安装的成功路径上写入，与区域记录同时；区域未判定、或记录写不出来时，用户级的两处不写。写入本身不发网络请求。

### 4.3 安装期：裁剪不适用的扩展

区域确定后、任何扩展写入之前，安装器读取员工包清单里各扩展条目的 `networkZones`，按当前区域裁定本次写不写入：

| 清单条目的声明 | 本次安装 |
|---|---|
| 没有 `networkZones` | 写入（双网通用） |
| `networkZones` 包含当前区域 | 写入 |
| `networkZones` 不含当前区域 | 不写入 |
| `networkZones` 有声明，区域未判定 | 不写入 |

裁剪静默执行，不提示：员工包本就同时分发两网的扩展，不适用的扩展不属于这台终端。裁定只作用于本次写入，已经装入的扩展不因之后切换区域而停用或卸载。员工终端装完不换网络，适用性在安装期一次裁定，运行期不做第二次门禁。

小原AI助手随包走自己的装配通道，只进 Windows x64 的桌面安装包；它适不适用仍按上表：清单为它声明了区域，而当前区域不在其中或未判定时，本次交付按包里没有小原处理，已经装好的不动。

### 4.4 运行期：插件取用

装配门放行时 `forgeEnterpriseBase` 已经就绪，插件在入口里直接读取它的 `network` 字段（`{ zone, source, entries, entry }`），`entry` 就是当前区域的入口地址：DevOps 插件把它作为未配置时的 `dopEndpoint`，工作台作为未配置时的 `apiBaseUrl`。

每个 Forge 扩展的 `cordis.patch.yml` 都带这道装配门，不需要为网络区域另加声明：

```yaml
# 本层由已选中的企业底座约束，底座服务不可用时不加载子行。
- insert:
    - id: heluo-devops-gate
      name: cordis:group
      group: true
      inject: { forgeEnterpriseBase: true, 'forgeEnterpriseBase@0.1.0': true }
      config:
        - id: forge-devops
          name: '@heluo/forge-plugin-devops'
          config: {}
```

```js
const network = ctx.get('forgeEnterpriseBase')?.network ?? null;
const zone = network?.zone ?? null;   // 'dev'：开发测试网；'office'：办公网；null：未判定
const entry = network?.entry ?? null; // 当前区域的 DOP 入口，已校验的 http(s) origin；未判定为 null
```

底座公布的对象在挂载期间固定。底座撤销时宿主卸载依赖它的插件，恢复后重新装载并读取区域。区域未判定时，底座提供 `zone: null`，各插件按自身的连接契约处理。只运行在单一网络的扩展经它在仓库构建配置文件里的区域键声明适用网络，由 §4.3 的安装期裁剪决定是否随包安装。

### 4.5 各方的读法

安装器命令行和桌面壳首启选择页负责确定安装区域。企业底座读取并公布结论，各插件据此选择自身的连接配置。

- **安装器**（`node scripts/init-enterprise-plugin.mjs --release <交付目录> --profile <名> [--network-zone <dev|office>] [--dry-run] [--json]`）：先按 `SHA256SUMS` 核对统一配置文件并取其中的判定规则，再按 §4.2 确定区域。区域确定后读取清单各扩展条目的 `networkZones`，把不适用当前区域的扩展从本次写入中去掉，随即把当前网络的 npm 源写进 profile 的 `.npmrc`（§5.5），随后安装底座与研发套件、写入扩展，成功后写区域记录与用户级的两处包源配置。包内有判定规则时，`--json` 的结果带 `networkZone` 字段，包内有包源时带 `packageSources` 字段；探测明细以 `http-<状态码>`（任意合法 HTTP 响应均可达，如 `http-200`、`http-302`）、`timeout`、`dns`、`tcp`、`error` 等取值描述每个入口。
- **桌面壳**：盘点员工包清单，把企业底座、研发套件与小原AI助手以外的条目对应的归档作为扩展交给安装器。安装器以 `NETWORK_ZONE_UNDETERMINED` 退出时，首启状态页显示「我在办公网」「我在开发测试网」两个选择和「重新自动检测」；用户选择后带 `--network-zone` 重跑安装器，不再探测。配置[分网更新源](enterprise-config-end-to-end.md#42-填写规则)后，桌面壳在安装结束或日常启动时调用安装器的记录读取函数，两个入口与当前包一致才按区域选择 `feedUrl`。更新请求失败不切网，记录无效不补判。
- **IAM** 在分网模式下校验两组地址和安装记录，仅在记录的两个入口与当前包一致时，选取对应的模型网关和个人凭证控制台。区域记录不可用时拒绝装配，避免沿用旧地址。共用地址模式不读该记录。[分网配置](enterprise-config-end-to-end.md#42-填写规则)
- **企业底座**：挂载时读取 profile 根的区域记录，放进 `forgeEnterpriseBase` 的 `network` 字段，不探测、不改写。改写记录文件后须重载 profile 才生效。
- **`@heluo/forge-plugin-devops`**：自身配置合并后 `dopEndpoint` 仍没有值时，取 `network.entry`，调用 dop 时追加 `--api-endpoint <入口>`；配置或环境变量已给出地址时原样保留。底座公布或被撤回时重建读面。传入的入口是否被 dop 采用须核验 CLI 版本（[DevOps 接入详细设计 §5](../design/plugins/forge-devops.md#5-接口与配置)）。
- **`@heluo/forge-plugin-devops-workbench`**：本机连接配置、插件配置与环境变量都没有给出地址时，取 `network.entry` 作为生效地址，`configSource` 记为 `network-zone`；`GET /api/forge-devops-workbench/config` 同时回报 `configSource` 与 `networkZone`（[工作台契约](../contracts/devops-workbench-contract.md)）。
- **`@heluo/forge-plugin-xiaoyuan`**：按 `network.zone` 选择 `DEV` 或 `OA`，并只读展示区域。未判定时，插件在已提供分网配置的情况下开放连接环境选择，默认办公网。该选择仅供小原AI助手使用。 [小原AI助手通道设计](../design/plugins/forge-xiaoyuan.md#22-服务地址与连通性测试)
- **CLI、工具与后台任务**：不读上述任何文件。需要区域或入口时由所在插件的 Host 侧按 §4.4 的取法读 `forgeEnterpriseBase.network`，再把结果传给命令行，例如 `--api-endpoint`。

## 5. 契约

本节的示例共用同一个员工包：技能管理器双网通用，`office-tools` 只在办公网运行，`dev-tools` 只在开发测试网运行。后两个是为说明适用区域而假设的扩展。

### 5.1 判定规则：统一配置文件的 `install.networkZones`

判定规则不是单独的文件，在员工包根的统一配置文件里；文件的整体约定见[企业配置声明与读取机制 §7.1](enterprise-config.md#71-统一配置文件)。

| 项 | 约定 |
|---|---|
| 位置 | 员工包根 `enterprise-config.json` 的 `install.networkZones`；文件列入 `SHA256SUMS` |
| 写入方 | 统一构建，取值来自发布配置文档的 `common.networkZones.dev` 与 `common.networkZones.office` |
| 读取方 | 员工安装器 |
| 结构 | `networkZones` 下 `dev` 与 `office` 各一个字符串，是该区域的 DOP 入口 |
| 入口格式 | http(s) origin：绝对的 http 或 https 地址，不带账号、路径、查询串与片段；两个入口互不相同 |
| 构建失败 | 只给一个键、两个取值相同或取值不是 origin；给了包源或市场索引却没有给两个入口（均 `CONFIG_INVALID`，点名路径） |
| 不写条目 | 两个键都不给；文件照常写出，没有 `install` 段。此时任何扩展声明 `networkZones` 都使构建失败（§5.2） |

```json
{
  "schema": "heluo-enterprise-config/1",
  "install": {
    "networkZones": {
      "dev": "http://devops.corp.example",
      "office": "http://devopsbg.corp.example"
    }
  }
}
```

### 5.2 适用区域声明

适用区域不在判定规则里，与是否启用一起由仓库的构建配置文件 `deploy/build.json` 给出，它的形状与管理见[规范 §4.4](../engineering/env-and-private-config-conventions.md#44-仓库的构建配置文件)。两个入口的地址仍是发布配置文档里的键，在 `common` 部分的 `networkZones` 段；随包的扩展与各自的适用区域在构建配置文件的 `build` 段。

| 构建配置文件里的键 | 取值 | 含义 |
|---|---|---|
| `build.desktopExtensions` | 逗号分隔的插件目录名列表（`packages/` 下的目录，写完整包名也认），取值只能是声明里登记表（`build.extensions`）的插件，每个至多一次 | 列出的扩展随员工包交付，次序就是包里的次序；不写时员工包只带企业底座 |
| `build.extensionZones.<插件目录名>` | `dev`、`office`，或两者以逗号分隔，各至多一次 | 该扩展只适用的网络，不写或留空即双网通用。只对列表里有的插件有效：列表里没有这个插件时写了即构建失败 |
| `build.disabledExtensions` | 逗号分隔的插件目录名列表（写完整包名也认），取值只能是已列在 `build.desktopExtensions` 中且走附带扩展安装通道的登记插件，每个至多一次 | 列出的扩展仍随包交付并安装依赖，但不写入 `dsh.profile.bundles`，不启用；不写时列出的扩展均选中启用。研发套件与小原走专属装配通道，不能写在这里 |

角色与实现它的包在登记表里，不是取值。除企业底座外，随员工包交付的插件都是桌面扩展，现在登记了研发套件、小原、技能管理器、专家、DOP 工作台、EGM、PPT 汇报与桌面右键菜单，构建配置文件按插件在 `packages/` 下的目录名称呼它们：`forge-engineering-bundle`、`forge-plugin-xiaoyuan`、`forge-plugin-skills-manager`、`forge-plugin-experts`、`forge-plugin-devops-workbench`、`forge-plugin-egm`、`forge-plugin-ppt-report` 与 `forge-plugin-desktop-actions`。研发套件、DOP 工作台、EGM、PPT 汇报与桌面右键菜单在两个网络都运行，没有区域键。小原、技能管理器与专家有区域键：`deploy/build.json` 不写它们的区域键，它们在两个网络都装；写了，由 §4.3 在安装期裁剪，小原不例外。小原的取值在文档的 `plugin.xiaoyuan` 段里按网络名 `dev` 与 `office` 分组，与判定规则、区域键用同一组网络名；不限定区域时两组各写一套，插件按区域选用，限定了区域就只有那些网络的随包交付，见[规范 §3.2](../engineering/env-and-private-config-conventions.md#32-键名规则)。

仓库构建配置文件 `deploy/build.json` 的一项。`forge-plugin-office-tools` 与 `forge-plugin-dev-tools` 是为说明适用区域而假设的插件，这里假定它们已经登记：

```json
{
  "build": {
    "desktopExtensions": "forge-plugin-skills-manager, forge-plugin-office-tools, forge-plugin-dev-tools",
    "extensionZones": {
      "forge-plugin-office-tools": "office",
      "forge-plugin-dev-tools": "dev"
    }
  }
}
```

统一构建校验这些键，把列出的每个扩展各构建一次，结论写进员工包清单的条目：一项一个扩展，带 `role`、可选的 `networkZones` 与可选的禁用标记 `disabled: true`，次序是列表的次序。声明了区域而文档没有给两个入口时构建失败（`DESKTOP_CONFIG_INVALID`），因为区域永远定不下来。这一结论不进任何配置文件：员工包作业已经把扩展构建进包，桌面作业照包原样暂存，不再判断。

员工包清单（`heluo-employee-package/1`）的相关条目如下，包名取自登记表，`networkZones` 照构建配置文件原样写入，没有声明的条目没有该字段；尖括号代表实际的摘要与归档文件名：

```json
{
  "schema": "heluo-employee-package/1",
  "packages": [
    { "role": "enterprise", "name": "@heluo/forge-enterprise-bundle", "version": "1.2.3",
      "file": "enterprise-plugin/forge-enterprise-1.2.3.tgz", "sha256": "<SHA-256>" },
    { "role": "skills-manager", "name": "@heluo/forge-plugin-skills-manager", "version": "1.2.3",
      "file": "skills-manager-plugin/<归档文件名>.tgz", "sha256": "<SHA-256>" },
    { "role": "office-tools", "name": "@heluo/forge-plugin-office-tools", "version": "1.2.3",
      "file": "office-tools-plugin/<归档文件名>.tgz", "sha256": "<SHA-256>", "networkZones": ["office"] },
    { "role": "dev-tools", "name": "@heluo/forge-plugin-dev-tools", "version": "1.2.3",
      "file": "dev-tools-plugin/<归档文件名>.tgz", "sha256": "<SHA-256>", "networkZones": ["dev"] }
  ]
}
```

### 5.3 区域记录 `.heluo-network-zone.json`

| 项 | 约定 |
|---|---|
| 位置 | profile 根（`<DSH_HOME>/profiles/<名>/`），权限 `0600` |
| 写入方 | 员工安装器，只在安装的成功路径 |
| 读取方 | 企业底座 |
| 字段 | `schema` 为 `1`；`zone` 为 `dev` 或 `office`；`entries` 是两个区域的入口，原样取自包内规则；`detectedAt` 是写入时间 |
| 可信条件 | JSON 可解析，`schema` 为 `1`，`zone` 在枚举内，`detectedAt` 是字符串，两个入口都是 http(s) origin。任一不满足即整条记录不可信，不部分采信 |

```json
{
  "schema": 1,
  "zone": "office",
  "entries": { "dev": "http://devops.corp.example", "office": "http://devopsbg.corp.example" },
  "detectedAt": "2026-12-09T01:00:00.000Z"
}
```

### 5.4 底座对象 `forgeEnterpriseBase` 的 `network` 字段

企业底座的 `heluo-enterprise-base` 行在装配时读取区域记录，放进 `forgeEnterpriseBase` 的 `network` 字段。`forgeEnterpriseBase` 是底座面向下游的唯一对象：装配门要的就是它，四个身份字段（`contractVersion`、`packageName`、`version`、`profile`）供下游核对底座是否就绪，`network` 是区域结论的唯一出口。profile 里有统一配置文件时，对象上另有文件的每个命名空间；它们与区域判定无关，见[企业配置声明与读取机制 §7.2](enterprise-config.md#72-底座对象与读取次序)。

| `network` 的字段 | 取值 | 含义 |
|---|---|---|
| `zone` | `dev`、`office` 或 `null` | 安装器判定的网络区域，`null` 为未判定 |
| `source` | `install`、`none` 或 `invalid` | `none` 为没有记录，`invalid` 为记录不可信，其余为安装记录 |
| `entries` | `{ dev, office }` 或 `null` | 两个区域的 DOP 入口，原样取自安装记录 |
| `entry` | http(s) origin 或 `null` | 当前区域的 DOP 入口，即 `entries[zone]`；底座公布前已校验，使用方不需要再校验 |

| profile 内的记录 | `forgeEnterpriseBase.network` |
|---|---|
| 无文件 | `{ zone: null, source: 'none', entries: null, entry: null }` |
| `schema: 1`、`zone` 为 `dev` 或 `office`、两个入口均为 http(s) origin | `{ zone, source: 'install', entries: { dev, office }, entry: entries[zone] }` |
| JSON 损坏、区域不在枚举内、缺入口或入口不是 http(s) origin | `{ zone: null, source: 'invalid', entries: null, entry: null }` |

```js
// forgeEnterpriseBase.network 的三种取值
// 记录有效：zone 取 dev 或 office，entries 是两个区域的入口，entry 是当前区域的那一个
{ zone: 'office', source: 'install', entries: { dev: 'http://devops.corp.example', office: 'http://devopsbg.corp.example' }, entry: 'http://devopsbg.corp.example' }
// profile 里没有记录
{ zone: null, source: 'none', entries: null, entry: null }
// 记录损坏或内容不合规
{ zone: null, source: 'invalid', entries: null, entry: null }
```

底座在挂载时读取并公布区域记录，按企业底座装配门提供服务。记录更新后须重载 profile 才生效。`zone: null` 表示安装区域未判定，可通过安装器补判。区域记录仅保存安装区域、入口与判定时间，员工凭据按各连接的既有鉴权流程使用。

双网通用的 `@heluo/forge-plugin-devops` 与 `@heluo/forge-plugin-devops-workbench` 在自身未配置地址且存在 `entry` 时采用该入口。小原AI助手按 §4.5 的规则选择已部署的连接环境。仅适用单一网络的随包桌面扩展由 §5.2 的声明与 §4.3 的安装期裁剪决定是否安装；Windows x64、macOS ARM64、Linux ARM64 和 Linux x86_64 的小原AI助手均遵守这一安装规则。 [DevOps 接入详细设计](../design/plugins/forge-devops.md#5-接口与配置) · [DOP 工作台插件详细设计](../design/plugins/forge-devops-workbench.md#5-接口与配置)

**增加内容**：以后底座要交给下游的新内容都加在 `forgeEnterpriseBase` 上，不另起服务名。新字段随底座发布，不需要通知任何插件——需要它的插件在同批版本里直接读，不需要的插件不受影响。插件与底座按精确版本配对，不存在新插件遇到旧底座的情况；字段清单以本节的表为唯一来源，新增字段时先改这张表。改变已有字段的含义或删去字段属于不兼容变更，须另行设计。

### 5.5 包源规则与包管理器配置

两个网络的终端各自从本网络的企业源取包：一个 npm 源，一个 Python 包索引。办公网连不上公网；开发测试网连得上，但企业私服是唯一 npm 制品源。取包因此一律走当前网络的企业源，不设公网备用。源随员工包交付，安装器按判定的区域取当前网络的那一组，写进包管理器各自读取的文件。私源匿名只读，配置里只有地址，没有令牌。

| 项 | 约定 |
|---|---|
| 位置 | 员工包根 `enterprise-config.json` 的 `install.packageSources`；文件列入 `SHA256SUMS` |
| 写入方 | 统一构建，取值来自发布配置文档 `common.packageSources` 段的四个键：`dev.npmRegistry`、`dev.pythonIndex`、`office.npmRegistry`、`office.pythonIndex` |
| 读取方 | 员工安装器 |
| 结构 | `packageSources` 下 `dev` 与 `office` 各一个对象，带 `npmRegistry` 与 `pythonIndex` 两个字符串 |
| 地址格式 | 绝对的 http 或 https 地址，可带路径（聚合入口）；不带账号、查询串与片段 |
| 构建失败 | 缺任一键，或取值不合规（`CONFIG_INVALID`，点名路径）；给了包源却没有给两个区域入口，同样失败。不带键记录的快照出包除外 |
| 安装器阻断 | 文件可信但条目不合规（少一个网络、少一个地址、地址不合规）时以 `PACKAGE_SOURCE_RULES_INVALID` 阻断安装，`--dry-run` 只告警 |

```json
{
  "schema": "heluo-enterprise-config/1",
  "install": {
    "networkZones": {
      "dev": "http://devops.corp.example",
      "office": "http://devopsbg.corp.example"
    },
    "packageSources": {
      "dev": { "npmRegistry": "https://npm-dev-3a5d.corp.example/api/npm/npm-all/", "pythonIndex": "https://pypi-dev-6c8a.corp.example/simple" },
      "office": { "npmRegistry": "https://npm-oa-7d2b.corp.example/api/npm/npm-all/", "pythonIndex": "http://pypi-oa-9f4e.corp.example/simple" }
    }
  }
}
```

安装器把当前网络的那一组写进三个文件：

| 文件 | 位置 | 读取方 | 写入时机 |
|---|---|---|---|
| profile 的 `.npmrc` | `<DSH_HOME>/profiles/<名>/.npmrc`，安装器自己的文件，新建时权限 `0600` | 宿主的 `dsh plugin`（在 profile 目录里运行包内 pnpm） | 区域确定之后立即写入，早于这次安装里的每一次取包；换网重跑即改写 |
| 用户级 `.npmrc` | `~/.npmrc`（Windows 上是 `%USERPROFILE%\.npmrc`）；`npm_config_userconfig` 或 `pnpm_config_userconfig` 指明了别的文件时以它为准 | 用户终端里的 npm 与 pnpm | 安装的成功路径 |
| pip 的用户配置 | macOS、Linux 为 `~/.config/pip/pip.conf`，Windows 为 `%APPDATA%\pip\pip.ini`；`XDG_CONFIG_HOME` 或 `PIP_CONFIG_FILE` 指明了别的位置时以它为准 | 内置 Python 的 pip 与用户自己的 pip | 安装的成功路径 |

写入规则：

1. 每个文件只写当前网络的那一组。npm 写 `registry=<npm 源>`；pip 写 `[global]` 小节的 `index-url = <Python 索引>`，索引是 http 时同时写 `trusted-host = <主机>`，是 https 时不写。
2. profile 的 `.npmrc` 由安装器说了算：文件里已有的 `registry` 行让位，其余行不动。
3. 用户级的两处以用户为先。文件里已有 `registry` 或 `index-url` 行（不论指向哪里，注释掉的不算）时文件一个字节不动，安装日志记一笔，不出告警；没有才追加，pip 追加在 `[global]` 小节内，行前留一行安装器标记。
4. 换网重跑只替换带安装器标记的那几行，用户自己后添的行原样保留；因用户自己的源而保留的文件继续保持不动。
5. 区域未判定，或区域记录写不出来时，用户级的两处不写。`--dry-run` 只预告，不落盘。
6. 重置桌面配置与卸载都不撤除这三处。环境把 pip 的配置指到空设备时视为不要 pip 配置，不另写。
7. 写入是本地文件操作：安装不为包源发任何网络请求，判定区域时对两个入口的探测不变。

`--json` 的 `packageSources` 回报区域、两个地址与每个文件的结论；文件的 `path` 是本机上的实际位置：

```json
{
  "zone": "office",
  "npmRegistry": "https://npm-oa-7d2b.corp.example/api/npm/npm-all/",
  "pythonIndex": "http://pypi-oa-9f4e.corp.example/simple",
  "files": {
    "profileNpmrc": { "status": "written", "path": "<DSH_HOME>/profiles/<名>/.npmrc" },
    "npmrc": { "status": "kept", "path": "<用户目录>/.npmrc" },
    "pip": { "status": "written", "path": "<用户目录>/.config/pip/pip.conf", "trustedHost": "pypi-oa-9f4e.corp.example" }
  }
}
```

| `status` | 含义 |
|---|---|
| `written` | 本次写入了当前网络的源 |
| `unchanged` | 文件已是当前网络的源，未改动 |
| `kept` | 用户自己已配过源，文件未改动 |
| `pending` | `--dry-run`：安装后才会写入 |
| `skipped` | 环境把文件指到空设备，安装器未写 |
| `failed` | 读不出或写不进，附 `reason`；安装照常完成并给出告警 |

`trustedHost` 只在当前网络的索引是 http 时出现。pnpm 另有一个内置的作用域源 `@jsr:registry`，默认指向公网的 `https://npm.jsr.io/`；安装器不写它，是否一并指向企业源见 §9。企业底座的补丁层同时清空上游插件管理器默认的公网回退源，企业源不可达时宿主不再转问 npmmirror（[企业账号与模型组合包详细设计 §5.1.12](../design/plugins/forge-enterprise.md#5112-插件管理器不设公网回退源)）。

## 6. 场景示例

沿用 §5 的员工包：

| 场景 | 安装器 | 区域记录 | `forgeEnterpriseBase.network` | DOP 插件与工作台 |
|---|---|---|---|---|
| 办公网机器，自动判定 | 探测得 `office=http-200`，`dev` 不可达（`dns`、`tcp` 或 `timeout`），取 `office`；装入技能管理器与 `office-tools`，不装 `dev-tools` | `zone: office` | `office` / `install` | 没有配置地址时请求发往办公网入口，工作台 `configSource` 为 `network-zone` |
| 开发测试网机器，同一个包 | 探测得 `dev=http-200`，`office` 不可达，取 `dev`；装入技能管理器与 `dev-tools`，不装 `office-tools` | `zone: dev` | `dev` / `install` | 请求发往开发测试网入口 |
| 两个入口都没有应答，桌面首启 | 以 `NETWORK_ZONE_UNDETERMINED` 退出，未安装任何插件 | 不写 | 底座尚未装配 | 用户选择「我在办公网」后带 `--network-zone office` 重跑，结果与第一行相同，`networkZone` 多出 `selectedBy: 'user'` |
| 两个入口都没有应答，命令行非交互 | 同上退出，提示用 `--network-zone` 重跑 | 不写 | 底座尚未装配 | — |
| 本机「连接配置」里手填了地址 | 不受影响 | 不受影响 | 不受影响 | 手填地址原样生效，工作台 `configSource` 为 `local-override`，区域入口不替换它 |
| 插件先于底座就绪 | — | — | 底座就绪时公布 | 起初按未配置处理，底座公布区域时接上区域入口 |
| 记录缺失或损坏 | 重跑安装器重新判定 | 无文件或不可读 | `zone: null`，`source` 为 `none` 或 `invalid` | 与底座未就绪时一致，不补默认地址 |
| 包内没有判定规则 | 不探测、不写记录，其余照常 | 不写 | `zone: null` / `none` | 同上；清单里没有带 `networkZones` 的条目 |

`--json` 结果里的 `networkZone` 随结论而变：自动判定并写入是 `{ "zone": "office", "recorded": true, "probes": { "dev": "dns", "office": "http-200" } }`；沿用已有记录是 `{ "zone": "office", "recorded": true }`；用户指定时多出 `"selectedBy": "user"`；`--dry-run` 的 `recorded` 为 `false`；阻断时是 `{ "zone": null, "probes": { "dev": "dns", "office": "tcp" } }`。

`--json` 结果里的 `packageSources` 随三处文件各自的状态而变。沿用同一个员工包，并假定它带了两个网络的包源：

| 场景 | profile 的 `.npmrc` | 用户级 `~/.npmrc` 与 pip 配置 | 各文件的状态 |
|---|---|---|---|
| 办公网机器，首次安装，用户没有配过源 | 写入办公网的 npm 源，早于第一次取包 | 安装成功后写入办公网的源；办公网的索引是 http，pip 配置多一行 `trusted-host` | 三个文件都是 `written` |
| 原样重跑 | 未改动 | 未改动，安装日志记「已是办公网络的源」 | 三个文件都是 `unchanged` |
| 用户自己的 `~/.npmrc` 已有 `registry` 行 | 照写办公网的源 | `~/.npmrc` 一个字节不动，日志记一笔，不出告警 | `profileNpmrc` 为 `written`，`npmrc` 为 `kept` |
| 换到开发测试网后带 `--network-zone dev` 重跑 | 改写为开发测试网的源 | 只改带标记的行；索引换成 https 后 `trusted-host` 撤掉；用户后添的行保留 | 三个文件都是 `written` |
| `--dry-run` | 不写 | 不写，预告安装后要写入的文件 | 三个文件都是 `pending` |
| 两个入口都没有应答 | 以 `NETWORK_ZONE_UNDETERMINED` 退出，不写 | 不写 | 结果里没有 `packageSources` |

## 7. 失败模式

| 场景 | 行为 | 使用方应对 |
|---|---|---|
| 统一配置文件读不出、摘要不符或不成形 | 以 `ENTERPRISE_CONFIG_INVALID` 阻断，不写 profile，`--dry-run` 同样阻断 | 重新取得完整的员工包；不要手工替换或修改该文件 |
| 两个入口不合规；包内没有入口却指定了 `--network-zone` | 以 `NETWORK_ZONE_RULES_INVALID` 阻断安装，`--dry-run` 只告警 | 重新取得完整未损坏的交付包；包内没有入口时去掉 `--network-zone` |
| 自动判定失败，非交互且未指定，或用户取消 | 以 `NETWORK_ZONE_UNDETERMINED` 退出，退出码 1；未安装任何插件，不写 profile | 确认所在网络后带 `--network-zone` 重跑，或联网后重试；桌面壳显示选择页 |
| 区域记录写不出来 | 其余安装照常，给出告警，`--json` 回报 `zone: null` 与 `recorded: false` | 检查 profile 目录是否可写后重跑安装器 |
| profile 里没有记录，或记录不可信 | 服务为 `zone: null`，`source` 为 `none` 或 `invalid` | 属完整性异常，不补默认地址；重跑安装器重新判定 |
| 扩展声明的区域不含当前区域 | 不写入，不提示 | 无需处理；换网络后带 `--network-zone` 重跑安装器 |
| 构建配置文件给扩展限定了网络，文档却没有给两个入口 | 统一构建以 `DESKTOP_CONFIG_INVALID` 失败，点名区域键，在第一次构建之前 | 在文档里补上两个入口，或去掉 `deploy/build.json` 里的这个区域键 |
| 包源条目不合规：少一个网络、少一个地址，或地址带账号、查询串、片段 | 以 `PACKAGE_SOURCE_RULES_INVALID` 阻断安装，`--dry-run` 只告警，结论里不带 `packageSources` | 重新取得完整未损坏的交付包 |
| 文档缺任一 `common.packageSources.*`，或给了包源却没有给两个区域入口 | 统一构建以 `CONFIG_INVALID` 失败并点名路径，在第一次构建之前 | 在发布配置文档里补上缺的键 |
| 用户自己的 `~/.npmrc` 或 pip 配置里已有源 | 保留用户的行，文件不动，日志记一笔，不出告警 | 办公网里用户若配的是公网源，取包会失败，只在安装日志里可见；需要时由用户调整自己的配置 |
| 包源写不进某个文件（位置被目录占住、读不出、不可写） | 其余安装照常，给出告警；`--json` 该文件为 `failed` 并带原因 | 检查该文件是否可写后重跑安装器 |
| 底座被撤销 | 宿主停止挂载依赖底座的插件 | 重新加载后插件重新取结论 |
| dop 不采用 `--api-endpoint` | 插件照常传参，请求仍发往 dop 自己的默认端点 | 使用目标 CLI 前核验实际请求目的地，见[DevOps 接入详细设计 §5](../design/plugins/forge-devops.md#5-接口与配置) |

## 8. 验收

| 判据 | 复跑入口 |
|---|---|
| 统一配置文件只在摘要被 `SHA256SUMS` 佐证时才算数，文件不可信时安装与演练都在写任何东西之前停止 | `tests/init-enterprise-plugin.test.mjs`、`tests/enterprise-config-file.test.mjs` |
| 两个区域各命名一个不同的 origin 时规则才算数；文件可信但没有入口时不判定 | `tests/init-enterprise-plugin.test.mjs` |
| 恰好一个入口返回任意合法 HTTP 响应（含 `302` 及 4xx/5xx）即取该区域；两个入口均应答或均无应答时保持未判定 | 同上 |
| 记录与规则一致时沿用不探测，规则变化后重新探测 | 同上 |
| 安装失败不留记录；安装器与底座包声明同一份记录格式，安装器写出的记录底座原样读出 | 同上 |
| 无法判定时在安装任何插件之前阻断，`--network-zone` 或交互选择可以兜底 | 同上 |
| 声明的区域不含结论时，对应扩展不写入 | 同上 |
| 两个键同时给出才写判定规则，只接受 origin；声明了区域而没有判定规则时构建失败，适用区域写入清单 | `tests/build-employee-package.test.mjs`、`tests/env-contract.test.mjs` |
| 包源规则只在摘要佐证时才算数，两个网络各有一个 npm 源与一个 Python 索引；条目不合规时在安装任何插件之前阻断 | `tests/init-enterprise-plugin.test.mjs` |
| profile 的 `.npmrc` 在区域确定后、每一次取包之前写入；用户级两处只在成功路径写入；原样重跑字节不变，换网只改带标记的行，http 的索引带 `trusted-host`；用户自己的源保留且无告警；演练不落盘；安装不为包源发网络请求 | 同上 |
| 四个包源键必填并要求两个区域入口，缺一即构建失败并点名路径；随包写进统一配置文件的 `install.packageSources`，安装器原样读出 | `tests/build-employee-package.test.mjs`、`tests/env-contract.test.mjs` |
| 企业底座补丁层清空上游插件管理器的回退源 | `packages/forge-enterprise-bundle/test/bundle-patch.test.mjs` |
| 扩展列表、禁用列表与区域键从仓库构建配置文件 `deploy/build.json` 读取，列出的扩展各构建一次并写进员工包清单，禁用的行带 `disabled: true`；四个桌面目标照包原样暂存，不构建 | `tests/build-employee-package.test.mjs`、`tests/stage-desktop-payload.test.mjs` |
| 清单标记为禁用的扩展安装归档依赖但不写入 `dsh.profile.bundles`，再次安装与升级保持不选中，解除禁用后恢复选中 | `tests/init-enterprise-plugin.test.mjs` |
| 挂载时底座对象带四个身份字段和 `network`，`network` 带当前区域的 `entry`；没有统一配置文件时对象只有这几项；装配门不通过时不登记 | `packages/forge-enterprise-bundle/test/base.test.mjs` |
| 记录缺失、有效、不可信三种读取结果 | `packages/forge-enterprise-bundle/test/network.test.mjs` |
| 已配置的地址原样保留，底座晚到时接上区域入口，撤回时回退 | `packages/forge-plugin-devops/test/config.test.mjs`、`packages/forge-plugin-devops/test/wiring.test.mjs`、`packages/forge-plugin-devops-workbench/test/network-zone.test.mjs` |
| 安装器以 `NETWORK_ZONE_UNDETERMINED` 退出后，桌面壳提供选择并把选择转成 `--network-zone` | `services/forge-desktop/test/shell-first-run.test.mjs` |

包源这条链在 macOS 上用锁定的 DSH `0.3.0-rc.2` 做过本机探针（2026-12-20）：把企业底座装进隔离 profile 后 `--dump-config`，`plugin-manager` 行是 `disabled: !!js "!ctx.get('profileContext')"` 加 `config: { fallbackRegistries: [] }`，整份有效配置里没有别的回退源；`dsh plugin --profile web config get registry` 在没有任何 `.npmrc` 时解析出 `https://registry.npmjs.org/`，只写用户级 `~/.npmrc` 时取它写的源，再写 profile 的 `.npmrc` 时取 profile 的源。探针没有访问任何源，不代表真实企业源可达。

上表是离线判据，随 `pnpm check` 执行。macOS 上使用锁定的 DSH `0.2.2-rc.5` 运行 `tests/forge-enterprise-host.test.mjs` 中的区域发布用例，缺失、有效和不可信三种记录均得到预期结果，耗时约 6.6 秒。其他实跑结果见[企业账号与模型组合包详细设计的验证记录](../design/plugins/forge-enterprise.md#实现与验证记录)。

| 待取证 | 环境 |
|---|---|
| 两个入口对无认证 `GET /` 的实际应答形态（含重定向与其他状态码），是否恰好一个收到 HTTP 响应 | 真实办公网与开发测试网 |
| 区域记录的落盘与首启选择页 | macOS、Windows、Linux 三平台的桌面安装器 |
| 两个网络的真实源地址录入后出包；终端上 `dsh plugin add`、工具链安装与内置 Python 的 `pip install` 都从企业源取，源不可达时不访问 npmmirror 与 pypi.org | 开发测试网、办公网各一台终端 |
| Windows 上用户级 `.npmrc` 与 pip 配置的实际位置，以及 http 索引下 `trusted-host` 的效果 | Windows 实机 |

## 9. 待确认

| 问题 | 需要谁回答 | 截止 |
|---|---|---|
| 两个 DOP 入口的真实地址 | 制包负责人，写进发布配置文档（`release-bundle` 环境的 Secret `HELUO_RELEASE_CONFIG`） | 首个携带判定规则的员工包构建前 |
| 两个网络的企业 npm 源与 Python 包索引的真实地址 | 发布管理员或 IT，写进发布配置文档的 `common.packageSources` 段；四个键必填，缺一出包失败 | 下一个员工包构建前 |
| pnpm 内置的作用域源 `@jsr:registry` 默认指向公网 `https://npm.jsr.io/`，安装器不写它：是否一并指向企业源。指向后，企业源不代理 JSR 时 `jsr:` 依赖安装失败；不指向，开发测试网里这类依赖绕开企业私服，办公网里连接超时。DSH 宿主自身不引用 `@jsr` | 项目负责人 | 办公网试点前 |
| 哪些随包扩展只适用单一网络 | 各扩展负责人，经仓库构建配置文件 `deploy/build.json` 里该扩展的区域键给出，随代码评审；扩展先由平台组登记进声明 | 同上 |
| 终端换网络后重跑安装器时，已装入的单区域扩展是否应当停用 | 项目负责人 | 首个单区域扩展交付前 |
| 目标 dop 是否遵从 `--api-endpoint` | DevOps CLI 提供方 | DevOps 接入联调前 |
