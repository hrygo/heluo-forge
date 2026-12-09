# 安装期网络区域判定与消费机制

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-ARCH-008 |
| 文档名称 | 安装期网络区域判定与消费机制 |
| 版本 | V0.1.0 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | DSH 平台组（代拟） |
| 负责 | 平台组（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-10 |
| 门禁 | 进入交付前在真实办公网与开发测试网、三平台安装路径和锁定宿主上取证，判据见 §8；§9 的问题由对应责任方答复 |

> 编制依据：[issue #776](<https://github.com/hrygo/heluo-forge/issues/776>) 给出的背景——同一个员工包投放到办公网与开发测试网，部分插件只在其中一个网络运行。实现依据为 2026-12-10 核对的员工安装器、统一构建、企业底座与两个 DOP 插件的现行代码。仓库锁定的宿主是 DSH `0.2.2-rc.5`，其依赖注入框架为 cordis `4.1.0`；服务的登记时序与装配门在该版本的 cordis 上实验核对，Host 回归未在锁定宿主上复跑。底座与安装器的离线用例覆盖范围和实跑结果记录在[企业账号与模型组合包详细设计的验证记录](../design/plugins/forge-enterprise.md#实现与验证记录)，真实双网探测与三平台安装尚未验证。
>
> 关联文档：[公版插件、企业私有包与官方 DSH 集成方案](public-enterprise-bundle.md)、[企业账号与模型组合包详细设计](../design/plugins/forge-enterprise.md)、[DevOps 接入详细设计](../design/plugins/forge-devops.md)、[DOP 工作台插件详细设计](../design/plugins/forge-devops-workbench.md)、[桌面安装包与员工包制作方案](../plans/2026-11-19-desktop-bundle-packaging.md)、[DSH 插件高阶规范](../engineering/dsh-plugin-conventions.md)。

## 1. 结论

员工终端安装后保持同一网络，办公网与开发测试网访问各自的 DOP 入口，因此网络区域只在安装时判定一次。本文确定这条链路的全部环节：员工包携带判定规则，随包扩展是否启用、适用哪个网络在构建输入里声明；员工安装器在安装任何插件之前确定区域，把结论写进 profile，不适用当前区域的扩展不装入；企业底座读取该记录，以 `forgeNetworkZone` 服务向下游公布区域和当前区域的入口。插件不读文件，经宿主的服务机制取用结论。

安装终态只有自动唯一确定、用户显式选择、阻断三种，没有未判定仍可运行的 `unknown`。区域结论由企业底座统一承载，是仅适用单一网络的随包扩展得以启用的先决条件。真实双网上的探测、三平台安装路径与锁定宿主上的回归尚未验证。

## 2. 范围与非目标

- 范围
  - 统一构建输出中的判定规则与扩展适用区域声明。
  - 员工安装器的区域判定、用户兜底、记录与扩展裁剪；命令行与桌面壳内嵌 CLI 调用同一脚本，使用同一契约。
  - 企业底座公布 `forgeNetworkZone`，以及插件、CLI、工具与后台任务取用区域结论的方式。
- 非目标
  - 运行期探测、切换或派生区域与入口；对已装扩展做运行期门禁。
  - 为 DOP 以外的企业服务选择地址。区域结论只携带 DOP 入口。
  - 员工身份与授权。探测不带凭据，区域结论不授权任何操作，员工身份仍只经 `forge-iam` 校验。

## 3. 现状与约束

| 约束 | 事实与影响 |
|---|---|
| 两个网络、两个入口 | 办公网与开发测试网各有一个 DOP 入口，终端装完不换网络。适用性因此在安装期一次裁定，运行期不再判定 |
| 安装器单文件自包含 | 员工安装器只依赖 Node 内置模块，不引用仓库内模块。判定规则与记录的解析在安装器和企业底座包各实现一份，文件名、`schema` 与校验规则相同，由安装器用例核对两侧一致 |
| 宿主的服务机制 | 插件经 cordis（DSH 宿主的依赖注入框架）的 `ctx` 按名字取服务。Forge 扩展的装配门要求企业底座先登记 `forgeEnterpriseBase` 及其版本化同名服务，扩展才加载（[DSH 插件高阶规范 §3.1](../engineering/dsh-plugin-conventions.md#31-p1-装载形态先定再谈结构)） |
| 当前配置 | `desktop-extensions.json` 只启用技能管理器，没有扩展声明适用区域。两个入口的真实地址由制包方经发布环境的 Secrets 提供，不写入仓库 |

## 4. 机制

### 4.1 总览

网络区域经手四份文件和一项运行期服务。每份载体只有一个写入方，读取方固定：

| 载体 | 位置 | 写入方 | 读取方 |
|---|---|---|---|
| `desktop-extensions.json` | 仓库 `services/forge-desktop/`，是构建输入，不进包 | 工程配置 | 统一构建 |
| `network-zones.json` | 员工包根，列入 `SHA256SUMS` | 统一构建 | 安装器 |
| `employee-manifest.json` | 员工包根，列入 `SHA256SUMS` | 统一构建 | 桌面壳盘点、安装器 |
| `.heluo-network-zone.json` | profile 根（`<DSH_HOME>/profiles/<名>/`），权限 `0600` | 安装器 | 企业底座 |
| `forgeNetworkZone` | 运行期服务，不落盘 | 企业底座 | DOP 插件与工作台 |

```mermaid
flowchart LR
  secrets["发布输入：两个区域的 DOP 入口"] --> rules["network-zones.json"]
  cfg["desktop-extensions.json"] --> manifest["employee-manifest.json"]
  rules --> installer["员工安装器：确定区域，裁剪扩展"]
  manifest --> installer
  installer -->|成功路径写入| record[".heluo-network-zone.json"]
  installer -->|不适用的扩展不装入| ext["随包扩展"]
  record -->|底座挂载时读取| baseRow["企业底座"]
  baseRow -->|登记服务| svc["forgeNetworkZone"]
  svc -->|按名字取用| consumers["DOP 插件与工作台"]
```

### 4.2 安装期：确定区域

员工安装器在任何插件安装动作开始之前确定区域。先按 `SHA256SUMS` 核对包内的 `network-zones.json`：摘要不符、读不出或内容不合规时以 `NETWORK_ZONE_RULES_INVALID` 阻断安装，`--dry-run` 只告警；包内没有该文件时不判定，其余与没有区域机制时一致，此时指定 `--network-zone` 同样被拒绝。规则可用时按下面的顺序取第一个有结论的来源：

1. **用户指定**：给了 `--network-zone <dev|office>` 时直接采用。
2. **已有记录**：profile 里已有记录，两个入口与包内规则一致，且没有通过 `--network-zone` 指定别的区域时直接沿用，不再探测。
3. **探测**：对两个入口各发一次无认证的 `GET /`，不跟随跳转、不携带凭据，两路并行，总时长 4 秒。恰好一个入口返回 HTTP 200 时取该区域。
4. **用户兜底**：两个入口都可达，或都不可达（超时、解析失败、连接被拒、非 200 应答）时自动判定失败，由用户选择运行环境——命令行交互提示，或桌面壳首启选择页。非交互且未指定、或用户取消时以 `NETWORK_ZONE_UNDETERMINED` 阻断安装，退出码为 1，此时没有安装任何插件，也不写 profile。

记录与规则不一致，或指定的区域与记录不同时不沿用，继续向下取结论。结论在安装的成功路径上写入 profile 根（§5.3）：安装底座与研发套件、写入扩展都成功之后才写，安装失败不留下记录。探测结果只是安装器内部的中间结果，不构成安装结论；安装终态只有自动唯一确定、用户显式选择、阻断三种，公共契约里没有 `unknown`。

### 4.3 安装期：裁剪不适用的扩展

区域确定后、任何扩展写入之前，安装器读取员工包清单里各扩展条目的 `networkZones`，按当前区域裁定本次写不写入：

| 清单条目的声明 | 本次安装 |
|---|---|
| 没有 `networkZones` | 写入（双网通用） |
| `networkZones` 包含当前区域 | 写入 |
| `networkZones` 不含当前区域 | 不写入 |
| `networkZones` 有声明，区域未判定 | 不写入 |

裁剪静默执行，不提示：员工包本就同时分发两网的扩展，不适用的扩展不属于这台终端。裁定只作用于本次写入，已经装入的扩展不因之后切换区域而停用或卸载。员工终端装完不换网络，适用性在安装期一次裁定，运行期不做第二次门禁。

### 4.4 运行期：底座公布，插件取用

插件不读上面任何文件。安装器运行时插件还没有启动，两者不直接通信；结论由企业底座经宿主的服务机制交给插件，分三步。

1. **底座登记**。企业底座挂载时读取 profile 根的区域记录，以 `forgeNetworkZone` 为名登记为服务（`packages/forge-enterprise-bundle/src/base.mjs`）。它与准入对象 `forgeEnterpriseBase` 在同一次挂载里登记：准入对象只有身份字段，供下游核对底座是否就绪；网络区域单独成一项服务。装配门不通过时两者都不登记，依赖它们的插件也就不加载。

   ```js
   ctx.provide(BASE_SERVICE, status);   // BASE_SERVICE 即 'forgeEnterpriseBase'：准入对象
   ctx.provide(`${BASE_SERVICE}@${status.version}`, status);
   ctx.provide(NETWORK_ZONE_SERVICE, readNetworkZone(ctx.profileContext.dir));   // NETWORK_ZONE_SERVICE 即 'forgeNetworkZone'
   ```

2. **插件声明依赖**。插件在自己的 `cordis.patch.yml` 里声明依赖企业底座，这是每个 Forge 扩展的既有要求，不为 `forgeNetworkZone` 另写声明。宿主据此等底座登记之后才加载插件，底座撤销服务时停止挂载它，所以插件启动时结论已经在。下面是 DevOps 插件的声明：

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

3. **插件取用**。插件在入口函数里按名字取回服务，读 `entry`，再按自己的需要使用：DevOps 插件把它作为 dop 的地址，工作台把同一个值作为 `apiBaseUrl`。`forgeNetworkZone` 与准入对象由同一次挂载登记，装配门放行插件时它已经在了。

   ```js
   // packages/forge-plugin-devops/src/index.mjs
   const networkZoneOf = (source) => (typeof source?.get === 'function' ? source.get(NETWORK_SERVICE) ?? null : null);
   let network = networkZoneOf(ctx);   // NETWORK_SERVICE 即 'forgeNetworkZone'；得到 { zone, source, entries, entry }
   ```

底座晚于插件就绪或被撤回时，插件可以用 `ctx.inject` 订阅这项服务：底座登记时回调拿到新值，回调返回的函数在撤回时执行。

```js
// packages/forge-plugin-devops/src/index.mjs，省略错误降级分支
ctx.inject([NETWORK_SERVICE], (scope) => {
  const next = scope.forgeNetworkZone ?? null;
  if (next !== network) {
    network = next;
    syncFaces({ rebuild: true });   // 底座公布：接上区域入口
  }
  return () => {
    if (network !== next) return;
    network = null;
    syncFaces({ rebuild: true });   // 撤回：回到不带区域入口的配置
  };
});
```

这段订阅是可选的。插件都在装配门里：底座撤销时宿主卸载插件，底座恢复时重新加载，插件重新读一次就有新结论；`forgeNetworkZone` 发布后不变。现有两个 DOP 插件保留它作为保险，并有用例覆盖底座晚到的情况。

需要区域结论的新插件不需要改安装器与底座：它的 `cordis.patch.yml` 已按 Forge 扩展的既有要求声明对底座的依赖，在入口函数里读 `ctx.get('forgeNetworkZone')?.entry` 即可。只运行在单一网络的扩展另在 `desktop-extensions.json` 里声明 `networkZones`，由 §4.3 的安装期裁剪决定它装不装。

### 4.5 各方的读法

判定交互只发生在安装器命令行与桌面壳首启选择页。其余各方只读结论，不探测、不询问、不派生：

- **安装器**（`node scripts/init-enterprise-plugin.mjs --release <交付目录> --profile <名> [--network-zone <dev|office>] [--dry-run] [--json]`）：先按 `SHA256SUMS` 核对判定规则，再按 §4.2 确定区域。区域确定后读取清单各扩展条目的 `networkZones`，把不适用当前区域的扩展从本次写入中去掉，随后安装底座与研发套件、写入扩展，成功后写区域记录。包内有判定规则时，`--json` 的结果带 `networkZone` 字段；探测明细以 `http-200`、`http-<状态码>`、`timeout`、`dns`、`tcp`、`error` 等取值描述每个入口。
- **桌面壳**：盘点员工包清单，把企业底座、研发套件与小原AI助手以外的条目对应的归档作为扩展交给安装器。安装器以 `NETWORK_ZONE_UNDETERMINED` 退出时，首启状态页显示「我在办公网」「我在开发测试网」两个选择和「重新自动检测」；用户选择后带 `--network-zone` 重跑安装器，不再探测。桌面壳只在执行安装器的启动路径上获得记录，不执行安装器的启动不补判。
- **企业底座**：挂载时读取 profile 根的区域记录，以 `forgeNetworkZone` 为名登记为服务，不探测、不改写。改写记录文件后须重载 profile 才生效。
- **`@heluo/forge-plugin-devops`**：自身配置合并后 `dopEndpoint` 仍没有值时，取服务里的 `entry`，调用 dop 时追加 `--api-endpoint <入口>`；配置或环境变量已给出地址时原样保留。底座公布或撤回区域时重建读面。传入的入口是否被 dop 采用须核验 CLI 版本（[DevOps 接入详细设计 §5](../design/plugins/forge-devops.md#5-接口与配置)）。
- **`@heluo/forge-plugin-devops-workbench`**：本机连接配置、插件配置与环境变量都没有给出地址时，取服务里的 `entry` 作为生效地址，`configSource` 记为 `network-zone`；`GET /api/forge-devops-workbench/config` 同时回报 `configSource` 与 `networkZone`（[工作台契约](../contracts/devops-workbench-contract.md)）。
- **CLI、工具与后台任务**：不读上述任何文件。需要区域或入口时由所在插件的 Host 侧按 §4.4 的取法读 `forgeNetworkZone`，再把结果传给命令行，例如 `--api-endpoint`。

## 5. 契约

本节的示例共用同一个员工包：技能管理器双网通用，`office-tools` 只在办公网运行，`dev-tools` 只在开发测试网运行。后两个是为说明适用区域而假设的扩展。

### 5.1 判定规则 `network-zones.json`

| 项 | 约定 |
|---|---|
| 位置 | 员工包根，列入 `SHA256SUMS` |
| 写入方 | 统一构建，取值来自发布输入 `HELUO_NETWORK_ZONE_DEV_DOP` 与 `HELUO_NETWORK_ZONE_OFFICE_DOP` |
| 读取方 | 员工安装器 |
| 结构 | `schema` 为 `heluo-network-zones/1`；`zones` 为 `dev` 与 `office` 各一项，`dop` 是该区域的 DOP 入口 |
| 入口格式 | http(s) origin：绝对的 http 或 https 地址，不带账号、路径、查询串与片段；两个入口互不相同 |
| 构建失败 | 只给一个键、两个取值相同或取值不是 origin（`CONFIG_INVALID`） |
| 不写文件 | 两个键都不给；此时任何扩展声明 `networkZones` 都使构建失败（§5.2） |

```json
{
  "schema": "heluo-network-zones/1",
  "zones": [
    { "id": "dev", "dop": "http://devops.corp.example" },
    { "id": "office", "dop": "http://devopsbg.corp.example" }
  ]
}
```

### 5.2 适用区域声明

适用区域不在判定规则里，与是否启用一起声明在统一构建的输入 `services/forge-desktop/desktop-extensions.json`（`heluo-desktop-extensions/1`）。`enabled` 决定是否随包，`networkZones` 决定适用哪个网络，不写即双网通用。

| 字段 | 取值 | 含义 |
|---|---|---|
| `role` | 非空字符串，条目间不重复 | 扩展在员工包里的角色名 |
| `package` | `@heluo/forge-` 开头的包名，条目间不重复 | 扩展包 |
| `enabled` | 布尔 | 是否随包 |
| `networkZones` | 可选；`dev`、`office` 组成的非空不重复数组 | 适用区域，缺省为双网通用 |

```json
{
  "schema": "heluo-desktop-extensions/1",
  "extensions": [
    { "role": "skills-manager", "package": "@heluo/forge-plugin-skills-manager", "enabled": true },
    { "role": "office-tools", "package": "@heluo/forge-plugin-office-tools", "enabled": true, "networkZones": ["office"] },
    { "role": "dev-tools", "package": "@heluo/forge-plugin-dev-tools", "enabled": true, "networkZones": ["dev"] },
    { "role": "experts", "package": "@heluo/forge-plugin-experts", "enabled": false }
  ]
}
```

统一构建校验声明，把 `networkZones` 原样写入员工包清单 `employee-manifest.json`（`heluo-employee-package/1`）的对应条目；未声明的条目没有该字段。`enabled: false` 的扩展不随包，清单里没有它。声明了区域而包内没有判定规则时构建失败（`DESKTOP_CONFIG_INVALID`）。清单的相关条目如下，尖括号代表实际的摘要与归档文件名：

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

### 5.4 运行期服务 `forgeNetworkZone`

企业底座的 `heluo-enterprise-base` 行在装配时读取区域记录，与准入对象在同一次挂载里以 `forgeNetworkZone` 为名登记为服务。它是网络区域结论对下游的唯一出口，与 `forgeEnterpriseBase` 分开：后者只承载准入所需的身份字段。

| 字段 | 取值 | 含义 |
|---|---|---|
| `zone` | `dev`、`office` 或 `null` | 安装器判定的网络区域，`null` 为未判定 |
| `source` | `install`、`none` 或 `invalid` | `none` 为没有记录，`invalid` 为记录不可信，其余为安装记录 |
| `entries` | `{ dev, office }` 或 `null` | 两个区域的 DOP 入口，原样取自安装记录 |
| `entry` | http(s) origin 或 `null` | 当前区域的 DOP 入口，即 `entries[zone]`；底座公布前已校验，使用方不需要再校验 |

| profile 内的记录 | `forgeNetworkZone` |
|---|---|
| 无文件 | `{ zone: null, source: 'none', entries: null, entry: null }` |
| `schema: 1`、`zone` 为 `dev` 或 `office`、两个入口均为 http(s) origin | `{ zone, source: 'install', entries: { dev, office }, entry: entries[zone] }` |
| JSON 损坏、区域不在枚举内、缺入口或入口不是 http(s) origin | `{ zone: null, source: 'invalid', entries: null, entry: null }` |

```js
// 记录有效：zone 取 dev 或 office，entries 是两个区域的入口，entry 是当前区域的那一个
{ zone: 'office', source: 'install', entries: { dev: 'http://devops.corp.example', office: 'http://devopsbg.corp.example' }, entry: 'http://devopsbg.corp.example' }
// profile 里没有记录
{ zone: null, source: 'none', entries: null, entry: null }
// 记录损坏或内容不合规
{ zone: null, source: 'invalid', entries: null, entry: null }
```

底座只读取和公布：不探测、不改写记录，也不因区域结论改变自身装配门。服务在底座挂载时生成，之后改写记录文件须重载 profile 才生效。未判定（`zone` 为 `null`）不是可运行的稳态，而是完整性异常的信号，修复路径是重跑安装器重新判定。记录不含凭据；员工凭据只随请求发往记录内的入口。

消费方分两类。双网通用的 `@heluo/forge-plugin-devops` 与 `@heluo/forge-plugin-devops-workbench` 只在自身没有配置地址时取 `entry`，区域未判定或服务未就绪时不补默认地址（[DevOps 接入详细设计 §5](../design/plugins/forge-devops.md#5-接口与配置)、[DOP 工作台插件详细设计 §5](../design/plugins/forge-devops-workbench.md#5-接口与配置)）。仅适用单一网络的随包桌面扩展由 §5.2 的声明与 §4.3 的安装期裁剪决定装不装，不在运行期再按区域判断是否启用。

**增加字段**：新字段加在 `forgeNetworkZone` 对象上，随底座发布，不需要通知任何插件——需要它的插件在同批版本里直接读，不需要的插件不受影响。插件与底座按精确版本配对，不存在新插件遇到旧底座的情况；字段清单以本节的表为唯一来源，新增字段时先改这张表。改变已有字段的含义或删去字段属于不兼容变更，须另行设计。`forgeNetworkZone` 发布后不变；将来若有运行期会变的值，使用方用 `ctx.inject(['forgeNetworkZone'], …)` 订阅。

## 6. 场景示例

沿用 §5 的员工包：

| 场景 | 安装器 | 区域记录 | `forgeNetworkZone` | DOP 插件与工作台 |
|---|---|---|---|---|
| 办公网机器，自动判定 | 探测得 `office=http-200`，`dev` 不可达（`dns`、`tcp` 或 `timeout`），取 `office`；装入技能管理器与 `office-tools`，不装 `dev-tools` | `zone: office` | `office` / `install` | 没有配置地址时请求发往办公网入口，工作台 `configSource` 为 `network-zone` |
| 开发测试网机器，同一个包 | 探测得 `dev=http-200`，`office` 不可达，取 `dev`；装入技能管理器与 `dev-tools`，不装 `office-tools` | `zone: dev` | `dev` / `install` | 请求发往开发测试网入口 |
| 两个入口都没有应答，桌面首启 | 以 `NETWORK_ZONE_UNDETERMINED` 退出，未安装任何插件 | 不写 | 底座尚未装配 | 用户选择「我在办公网」后带 `--network-zone office` 重跑，结果与第一行相同，`networkZone` 多出 `selectedBy: 'user'` |
| 两个入口都没有应答，命令行非交互 | 同上退出，提示用 `--network-zone` 重跑 | 不写 | 底座尚未装配 | — |
| 本机「连接配置」里手填了地址 | 不受影响 | 不受影响 | 不受影响 | 手填地址原样生效，工作台 `configSource` 为 `local-override`，区域入口不替换它 |
| 插件先于底座就绪 | — | — | 底座就绪时公布 | 起初按未配置处理，底座公布区域时接上区域入口 |
| 记录缺失或损坏 | 重跑安装器重新判定 | 无文件或不可读 | `zone: null`，`source` 为 `none` 或 `invalid` | 与服务未就绪时一致，不补默认地址 |
| 包内没有判定规则 | 不探测、不写记录，其余照常 | 不写 | `zone: null` / `none` | 同上；清单里没有带 `networkZones` 的条目 |

`--json` 结果里的 `networkZone` 随结论而变：自动判定并写入是 `{ "zone": "office", "recorded": true, "probes": { "dev": "dns", "office": "http-200" } }`；沿用已有记录是 `{ "zone": "office", "recorded": true }`；用户指定时多出 `"selectedBy": "user"`；`--dry-run` 的 `recorded` 为 `false`；阻断时是 `{ "zone": null, "probes": { "dev": "dns", "office": "tcp" } }`。

## 7. 失败模式

| 场景 | 行为 | 使用方应对 |
|---|---|---|
| 规则的摘要不符、读不出或内容不合规；包内没有规则却指定了 `--network-zone` | 以 `NETWORK_ZONE_RULES_INVALID` 阻断安装，`--dry-run` 只告警 | 重新取得完整未损坏的交付包；包内没有规则时去掉 `--network-zone` |
| 自动判定失败，非交互且未指定，或用户取消 | 以 `NETWORK_ZONE_UNDETERMINED` 退出，退出码 1；未安装任何插件，不写 profile | 确认所在网络后带 `--network-zone` 重跑，或联网后重试；桌面壳显示选择页 |
| 区域记录写不出来 | 其余安装照常，给出告警，`--json` 回报 `zone: null` 与 `recorded: false` | 检查 profile 目录是否可写后重跑安装器 |
| profile 里没有记录，或记录不可信 | 服务为 `zone: null`，`source` 为 `none` 或 `invalid` | 属完整性异常，不补默认地址；重跑安装器重新判定 |
| 扩展声明的区域不含当前区域 | 不写入，不提示 | 无需处理；换网络后重跑安装器 |
| 底座撤销服务 | 宿主停止挂载依赖底座的插件；订阅了该服务的插件回到不带区域入口的配置 | 重新加载后插件重新取结论 |
| dop 不采用 `--api-endpoint` | 插件照常传参，请求仍发往 dop 自己的默认端点 | 使用目标 CLI 前核验实际请求目的地，见[DevOps 接入详细设计 §5](../design/plugins/forge-devops.md#5-接口与配置) |

## 8. 验收

| 判据 | 复跑入口 |
|---|---|
| 规则只在摘要被 `SHA256SUMS` 佐证、且两个区域命名不同 origin 时才算数 | `tests/init-enterprise-plugin.test.mjs` |
| 恰好一个入口应答 200 即取该区域，其余保持未判定 | 同上 |
| 记录与规则一致时沿用不探测，规则变化后重新探测 | 同上 |
| 安装失败不留记录；安装器与底座包声明同一份记录格式，安装器写出的记录底座原样读出 | 同上 |
| 无法判定时在安装任何插件之前阻断，`--network-zone` 或交互选择可以兜底 | 同上 |
| 声明的区域不含结论时，对应扩展不写入 | 同上 |
| 两个键同时给出才写判定规则，只接受 origin；声明了区域而包内没有规则时构建失败，适用区域写入清单 | `tests/build-employee-package.test.mjs` |
| 四个桌面目标都暂存可选扩展 | `tests/stage-desktop-payload.test.mjs` |
| 挂载时准入对象只含身份字段，`forgeNetworkZone` 单独登记并带 `entry`；装配门不通过时两者都不登记 | `packages/forge-enterprise-bundle/test/base.test.mjs` |
| 记录缺失、有效、不可信三种读取结果 | `packages/forge-enterprise-bundle/test/network.test.mjs` |
| 已配置的地址原样保留，底座晚到时接上区域入口，撤回时回退 | `packages/forge-plugin-devops/test/config.test.mjs`、`packages/forge-plugin-devops/test/wiring.test.mjs`、`packages/forge-plugin-devops-workbench/test/network-zone.test.mjs` |
| 安装器以 `NETWORK_ZONE_UNDETERMINED` 退出后，桌面壳提供选择并把选择转成 `--network-zone` | `services/forge-desktop/test/shell-first-run.test.mjs` |

上表是离线判据，随 `pnpm check` 执行；底座与安装器的实跑结果及锁定宿主上的取证状态记录在[企业账号与模型组合包详细设计的验证记录](../design/plugins/forge-enterprise.md#实现与验证记录)。下列各项没有离线替代，须在对应环境取证：

| 待取证 | 环境 |
|---|---|
| 真实底座在 Host 上公布三种结果 | 锁定 DSH `0.2.2-rc.5` 的隔离 Host，入口 `tests/forge-enterprise-host.test.mjs` |
| 两个入口对无认证 `GET /` 的实际应答形态，是否恰好一个返回 200 | 真实办公网与开发测试网 |
| 区域记录的落盘与首启选择页 | macOS、Windows、Linux 三平台的桌面安装器 |

## 9. 待确认

| 问题 | 需要谁回答 | 截止 |
|---|---|---|
| 两个 DOP 入口的真实地址 | 制包负责人，经发布环境的 Secrets 提供 | 首个携带判定规则的员工包构建前 |
| 哪些随包扩展只适用单一网络 | 各扩展负责人，在 `desktop-extensions.json` 声明 `networkZones` | 同上 |
| 终端换网络后重跑安装器时，已装入的单区域扩展是否应当停用 | 项目负责人 | 首个单区域扩展交付前 |
| 目标 dop 是否遵从 `--api-endpoint` | DevOps CLI 提供方 | DevOps 接入联调前 |
