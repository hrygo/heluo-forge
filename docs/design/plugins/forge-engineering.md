# 企业研发工具套件详细设计

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-DESIGN-019 |
| 文档名称 | 企业研发工具套件详细设计 |
| 版本 | V1.7.1 |
| 文档状态 | 评审稿 |
| 密级 | — |
| 编制 | DSH 平台组（代拟） |
| 负责 | 平台组 |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-16 |
| 门禁 | G2：包体与锁定版隔离 Host 装配已验证，伴随包（Teamflow）交付与安装离线验证；真实企业 CLI、系统凭据、内网伴随包源与双端 GUI 待联调 |
| 模块状态 | 可用（研发设置、Issue 交付 Skill、DevOps 与 Gitee、伴随包 Teamflow 交付与受管安装；须在同一 profile 先选择精确匹配的企业底座；验证见 §7） |

> 编制依据：依据 [总体架构](../../architecture/platform-architecture.md)、[企业组合包详细设计](forge-enterprise.md)、[企业设置菜单统一与 Token 收敛详细设计](../enterprise-menu-and-token-unification.md)、[DevOps 接入设计](forge-devops.md) 与 [Gitee 接入设计](forge-gitee.md) 编制；装配门基于 [ADR-34](../../architecture/platform-architecture.md#14-架构决策记录) 与锁定版隔离 Host 回归。真实企业 DevOps / Gitee CLI、OS 凭据库与双端 GUI 实机联调尚未完成。
>
> 关联文档：[文档清单](../../DOCUMENT-REGISTER.md)、[逐模块设计索引](../README.md)、[企业账号与模型组合包](forge-enterprise.md)、[设置菜单统一与 Token 收敛](../enterprise-menu-and-token-unification.md)、[DevOps 接入](forge-devops.md)、[Gitee 接入](forge-gitee.md)。

## 1. 结论

`@heluo/forge-engineering-bundle`（**企业研发工具套件 / Enterprise Engineering Suite**）是独立打包、按需选择的研发扩展。它用于小原 Work 桌面应用，要求同一 profile 中版本精确匹配、已选择且实际挂载的 [企业底座 `@heluo/forge-enterprise-bundle`](forge-enterprise.md)。具备插件管理权限的用户可在「设置 → 插件」按需启用套件。员工包可只交付底座；底座不依赖套件。

本包承担三项职责：

1. **统一研发设置入口（`heluo-engineering-ui`）**：在 DSH「设置」导航注册独立分区 `forge-engineering`（`order: 30`，中文「企业研发工具」），声明子槽位 `heluo.engineering.tab`，收纳 `DevOps`（`order: 10`）与 `Gitee`（`order: 20`）两个工具面板，并注册矢量分区图标。
2. **企业平台工具能力**：宿主在装配门内挂载制品随带的 `@heluo/forge-plugin-devops` 与 `@heluo/forge-plugin-gitee`，两者消费底座唯一的 `policy`。本机工具就绪、凭据配置与企业动作授权分别核对。
3. **按需 Issue 交付技能（`heluo-issue-delivery-skill`）**：导出 `./issue-delivery-skill`、`./skills`、`./switches` 与标准 Agent Skill 资源 `skills/issue-delivery/`，以 `enterprise-issue-delivery` 向 DSH 注册可按需加载的 Issue 交付工作流与条款装配能力；指令显式点名 `issue-delivery` 时模型可加载该入口，交接执行前仍需用户确认。正式流程沿用宿主随包技能的 `rank: 600`；技能管理器在自己的创建、导入及 provider 路径拒绝 `enterprise-*` 个人候选，既有文件保留。管理器不改变原生 provider 的同名候选选择规则，也不提供同权插件隔离。

**责任边界**：套件不禁用 DSH 官方账号、模型或凭据行，不向「设置 → 企业账号」注入研发条目；在同一 profile 的底座就绪后挂载，业务权限仍由各动作判定。

## 2. 定位、组合关系与共存机制

| 维度 | `@heluo/forge-enterprise-bundle`（企业账号与模型） | `@heluo/forge-engineering-bundle`（企业研发工具套件） |
|---|---|---|
| 适用对象 | 所有企业终端用户（个人助理底座） | 需要 DevOps / Gitee / Issue 交付的研发人员 |
| 包含组件 | 凭据、策略、IAM、品牌四个内件 | 研发容器、Issue 交付 Skill、DevOps、Gitee；不含底座及策略副本 |
| 官方行处理 | 禁用 7 个官方账号、模型与明文凭据行 | 不修改官方行（保持中性） |
| 设置侧栏条目 | `企业账号`（`order: -10`）、`企业模型`（`order: 10`） | `企业研发工具`（`order: 30`，内含 `DevOps` 与 `Gitee` 标签页） |
| 安装方式 | 必装，选择后可独立运行 | 独立打包、按需选择；必须与同一 profile 的底座精确配对 |

### 2.1 profile 底座前置校验

`heluo-policy`、共享写动作目录和审计只由底座装配；套件与单装 DevOps/Gitee 只消费 `policy`，不携带策略包或备用配置。登记不等于放行；策略、身份和必要审计仍按动作核验，生产持久审计另行取证。

套件和单装保留相同的 `heluo-devops-gate`、`heluo-gitee-gate` 与子行 ID。套件的成员行按包名（`@heluo/forge-plugin-devops`、`@heluo/forge-plugin-gitee`）声明，宿主因此仍以包身份登记、展示并解析客户端入口；安装器在装入套件后把这两个包名写成指向套件自带 `node_modules` 副本的 `link:` 依赖，登记在 profile 的 `optionalDependencies`；宿主插件清单只把 `dependencies` 视为已安装插件，链接因此只固定解析，不会在「已安装插件」里重复成两张独立卡片。底座就绪前核对两条成员名的实际解析路径与版本：只要有一条落到 profile 根目录的同名直装包、副本缺失或版本偏离套件版本，整组不装入（fail closed）。因此 profile 根目录中未选择的同名包不能遮蔽套件成员；手工 `dsh plugin add` 装入套件不会建立这些链接，覆盖链接后也不会恢复，两种情形都以重跑安装器收口。受管安装禁止同时选中套件和其单装成员；不把行 ID 收敛视为并行装配的兼容保证。需要单独管理两者时，先取消选择套件，再选择匹配底座的单装扩展。

### 2.2 伴随包（Teamflow）

研发套件可以要求另一个插件随它一起进入 profile。当前唯一的伴随包是 Teamflow（`dsh-plugin-teamflow`）：套件的研发动作要调 Teamflow 工具，但 DSH bundle 的补丁只能挂载自己包内的行，且同一扩展不能被两个 Loader 源同时挂载——因此 Teamflow 必须作为独立 bundle 装在 profile 里，由套件声明、由交付包携带，与套件在同一次安装事务中写入。

**声明面**。`packages/forge-engineering/package.json` 用 `heluo.companions` 声明交付要求：

```json
"heluo": { "companions": [{ "name": "dsh-plugin-teamflow", "version": "0.3.5" }] }
```

| 字段 | 取值 | 语义 |
|---|---|---|
| `name` | npm 包名 | 只能是非 `@heluo/` 包；底座、套件与其它 workspace 包走 `bundledDependencies`，不能声明为伴随包 |
| `version` | 精确已发布版本 | 不接受 `latest` 等飘逸 tag；交付目录里的 tgz 必须与此完全一致 |
| `required` | 布尔，可省略（默认 `false`） | 只表示「已安装版本与交付版本冲突时是否阻断本次安装」；不表示可以少交付。`required:false` 的伴随包同样随套件打包，缺来源或摘要不符一律失败 |

只允许上述三个键，未知字段、重复包名、非法包名或版本都按声明错误失败。声明校验在 `scripts/lib/companion-manifest.mjs` 的 `readCompanionDeclarations(manifest, where)`，是纯函数、不碰文件系统；安装器是单文件自包含脚本，内置同源校验（`scripts/init-enterprise-plugin.mjs` 的 `companionDeclarationsOf`），两处必须同步修改。

**交付目录结构**。仓库构建配置文件 `deploy/build.json` 的 `build.desktopExtensions` 列出 `forge-engineering-bundle`（插件在 `packages/` 下的目录名）时，员工包作业构建研发套件，套件目录除 `bundle-manifest.json` 与套件 tgz 外携带伴随清单与扁平命名的伴随 tgz。套件只随员工包交付，不作为独立的插件资产发布：

```
engineering-plugin/
  bundle-manifest.json
  heluo-forge-engineering-<version>.tgz
  companions.json
  companions/dsh-plugin-teamflow-0.3.5.tgz
```

伴随 tgz 文件名固定为 `<basename>-<version>.tgz`（作用域包取 `basename`，如 `@a/b@1.0.0` → `b-1.0.0.tgz`）。`companions.json` 是 `formatVersion: 1` 的清单，每个伴随包记录 `name`、`version`、`required` 与 `tarball: { name, sha256, bytes }`，键序固定并以换行结尾；未知 `formatVersion` 在读取侧 fail-closed。

来源二选一，只在扩展列表列出 `forge-engineering-bundle`（插件在 `packages/` 下的目录名）时有效且互斥：

- `--companions-from <dir>`：目录里已有 `<basename>-<version>.tgz`；
- `--companions-npm-registry <url>`：构建机执行 `npm pack <name>@<version> --registry <url> --pack-destination <tmp>`。

两者都不给时，套件声明了 `required: true` 的伴随包即失败 `COMPANION_SOURCE_MISSING`；只声明可选伴随包则跳过并在结果里标记 `companionsSkipped`，输出一行「未提供伴随包来源，产物不含伴随包」。`--companions-npm-registry` 要求该源对构建机匿名只读可达：本安装器不配置 npm 凭据，需要认证时先走凭据注入方案再启用该参数。发布侧的 `common.build.companionNpmRegistry` 只在 `deploy/build.json` 的列表列出 `forge-engineering-bundle`（插件在 `packages/` 下的目录名）时有效：文档给了它而列表没有列出研发套件时，构建以 `CONFIG_INVALID` 停止并点名这个路径，避免「给了来源却没带研发套件」。本地演练经命令行给出伴随包来源、而配置里没有列出研发套件时，构建以 `BAD_ARGUMENT` 拒绝，不产出「有 `companions.json`、没有套件」的资产。打包后按 tgz 内 `package/package.json` 复核 `name`/`version` 与声明一致，否则 `COMPANION_MISMATCH`。仓库与产物目录都不出现 Teamflow 的二进制或源码：伴随包由构建机从内网源取得，只有 tgz 进入交付包。`companions.json` 与伴随 tgz 都进 `SHA256SUMS`，失败清理与 `--allow-dirty`、私有构建号等既有路径一致；构建结果 JSON 的 `companions` 数组为 `[{ name, version, required, sha256, bytes }]`，空数组表示未打包。

**同事务安装与回执**。安装器在 dry-run 或任何写入之前完成伴随包读取：`companions.json` 与 `bundle-manifest.json` 同级，逐个复核 tgz 的字节数、sha256、归档内 `package/package.json` 的 `name`/`version`，以及与套件声明的版本与 `required` 一致；任何不符都在改 profile 之前失败。

清单缺失与清单不符分开处理。制包机在没有任何来源时会产出一个不含 `companions.json` 的交付（可选声明的合法形态），因此安装器对缺失清单的判定是：全部声明均可选时只记一条警告并跳过伴随包，安装照常完成；只有 `required: true` 的声明缺席才失败 `COMPANION_MANIFEST_MISSING`。清单存在但内容不全、摘要不符或与套件声明不一致，仍一律 fail-closed。

- **暂存**：真正需要写入的伴随 tgz 暂存到 `$DSH_HOME/enterprise-archives/<digest12>/engineering-plugin/companions/`（`digest12` 对桌面安装取归档摘要、对 CLI 安装取套件摘要），profile 依赖写成相对 profile 目录的 `file:` 路径，保证 `archivePathFor` 能定位。
- **计划**：复用 `planPackageInstall` 的形状；`selected` 按 profile 现状推导——首次安装或已选时保持 `true`，依赖已在但 `dsh.profile.bundles` 未选（用户停用）时保持 `false`，安装器不替用户重新启用伴随包。伴随包 package.json 必须声明 `dsh.bundle.patch`，否则 `COMPANION_NOT_BUNDLE`——核验要求 profile 的 `dependencies` 与 `dsh.profile.bundles` 同时包含该包。
- **一次 add**：底座、套件与需要写入的伴随包在同一条 `dsh plugin add` 里安装，没有第二次包操作；回滚与核验沿用同一事务。
- **回执**：每个伴随包写一份 `.heluo-companion-<sanitize>.json`（`@a/b` → `.heluo-companion-a--b.json`），在该事务核验通过后随其它回执倒序写入；内容复用 schema 1 的 `package`、`version`、`tarballName`、`tarballSha256`、`installedTreeSha256`、`installedAt`、`schema`。
- **结果**：`runInit` 结果新增 `companions: [{ name, version, required, action, recordFile }]`，人类可读输出逐包一行。

**版本策略**：

| profile 状态 | `--maintenance` | 结果 `action` | 写入 |
|---|---|---|---|
| 未安装 | — | `installed` | 暂存并入同一次 add |
| 已安装同版本且回执可核验 | — | `retained` | 不写；按回执与已安装目录核验 |
| 已安装同版本但无回执（市场通道手工装） | — | `retained` | 不写；只核对依赖与选择对齐，不拿交付摘要判失败 |
| 已安装但版本不同，`required:true` | 否 | 失败 `COMPANION_VERSION_CONFLICT` | 不写、不改 |
| 已安装但版本不同，`required:false` | 否 | `retained-version-mismatch` | 不写；输出一行提示保留已安装版本 |
| 已安装但版本不同，且有受管回执 | 是 | `upgraded` | 卸载旧版、安装交付版本并重写回执 |
| 已安装但被用户停用（`dsh.profile.bundles` 未选） | — | `retained` 或 `upgraded` | 只按需写入；保留停用，不替用户重新启用 |
| 研发套件保留已卸载状态（`--preserve-engineering-state`） | — | `skipped` | 不写、不选、不参与核验 |
| 本次交付带研发套件但未声明该包，profile 仍有它的回执且包还在 | — | 失败 `COMPANION_RECEIPT_UNDELIVERED` | 按 `required:true` 处理，避免无主回执被静默忽略；底座单装（不带研发套件）时不做此判定 |

`--maintenance` 允许自动升级伴随包；伴随包的更新与底座、套件的替换同属一次受管维护，不单独要求额外的确认参数。它只接管有受管回执的安装：市场或手工安装的包缺少旧制品归档，`--maintenance` 不会原位替换，需要先按宿主原生命令移除再从交付重装。

**回滚与卸载**。伴随包的计划直接纳入现有恢复流程：`prepareRecovery` 按计划参数化，回滚时把已装版本还原为旧 tgz，并恢复旧回执与套件用户选择记录。Windows 安装包的归档角色改为显式映射：底座 → `enterprise-plugin`，套件 → `engineering-plugin`，伴随包 → `engineering-plugin/companions`，不再按「不是底座就是套件」推断，避免把 Teamflow 归档当成套件角色。安装器不提供独立卸载命令；需要移除时用宿主原生命令 `dsh plugin --profile <profile> remove <package>`，并删除对应的 `.heluo-companion-*.json` 回执。安装器以 `profile` 下的 `.heluo-engineering-state.json` 独立记录套件用户选择与曾经存在状态（与制品来源回执 `.heluo-engineering-install.json` 解耦）：`--preserve-engineering-state` 据此及历史回执／成员固定痕迹区分「从未安装」「明确卸载（含原生安装后卸载）」与「原生重装」；保留「已卸载」选择时不重装套件也不代为清理已安装的伴随包；在整次不写包的复跑中识别旧版本残留回执时，允许按 `preserved-native` 复用合法原生重装并继续校验精确底座依赖与成员固定，不补造回执，写包流程仍严格要求受管回执与原归档。

**非受管通道与「不阻断」边界**。市场或手工安装 Teamflow 的用户不经过本安装器：profile 里可能已有同版本但没有受管回执，或已有另一版本。安装器对此只做版本策略判定，不把「没有回执」当作安装失败，也不删改非受管安装。`required:false` 的版本不一致只提示、不阻断套件安装；`required:true` 的版本冲突在写入前报错：先按宿主原生命令移除该包，再重跑受管交付；或改用匹配交付。市场/手动安装套件时的「请自行安装 Teamflow」引导由客户端设置界面负责（`packages/forge-engineering-bundle/client.js`），不属于本安装器；引导只提示，不替代受管交付，也不阻断套件启用。

**失败码**：

| 码 | 触发点 |
|---|---|
| `COMPANION_DECLARATION_INVALID` | 构建时套件 `heluo.companions` 声明非法 |
| `COMPANION_SOURCE_MISSING` | 声明了 `required:true` 但未给来源，或目录/包内缺 tgz、`npm pack` 失败 |
| `COMPANION_MISMATCH` | 伴随 tgz 内容与声明的 `name`/`version` 不符 |
| `COMPANION_MANIFEST_MISSING` | 声明为 `required:true` 的伴随包缺少交付目录的 `companions.json`；仅有可选声明时只告警并继续安装 |
| `COMPANION_MANIFEST_INVALID` | 清单格式、版本、`required`、tgz 名称或套件声明不一致 |
| `COMPANION_TARBALL_MISSING` | 清单指向的伴随 tgz 不存在 |
| `COMPANION_TARBALL_MISMATCH` | 伴随 tgz 的字节数或 sha256 与清单不符 |
| `COMPANION_NOT_BUNDLE` | 伴随包没有声明 `dsh.bundle.patch` |
| `COMPANION_VERSION_CONFLICT` | `required:true` 的伴随包版本冲突且未提供 `--maintenance` |
| `COMPANION_RECEIPT_UNDELIVERED` | profile 有该包回执且仍安装，但本次交付未声明 |

离线验证覆盖 `tests/companion-manifest.test.mjs`、`tests/build-employee-package.test.mjs` 与 `tests/init-enterprise-plugin.test.mjs`；真实内网 `npm pack`、Windows 安装包回滚目录与实机安装待验。

## 3. 清单、导出与补丁架构

### 3.1 包清单与导出边界

`@heluo/forge-engineering-bundle` 声明为私有插件包（`private: true`、`type: module`），主要分发入口与元数据如下：

| 字段 / 出口 | 值 | 用途 |
|---|---|---|
| `name` | `@heluo/forge-engineering-bundle` | DSH 组合包与 npm workspace 包名 |
| `main` | `./src/index.mjs` | 组合与 Skill / Switch 纯逻辑聚合入口 |
| `dsh.bundle.patch` | `./cordis.patch.yml` | 组合层 `insert:` 定义 |
| `engines.dsh` | 见包清单 | 宿主兼容声明；受管保护另核验实际 DSH 和 pnpm 的锁定版本 |
| `dsh.client` | `{ platform: 'web', immediately: true, inject: ['slots', 'locale'] }` | Web 设置页容器注册入口（`exports['./client'] = './client.js'`） |
| `exports['./issue-delivery-skill']` | `./src/issue-delivery-skill.mjs` | DSH Host Skill Provider 插件入口 |
| `exports['./skills']` | `./src/skills.mjs` | 条款包加载、预算校验与 Skill 装配工具 |
| `exports['./switches']` | `./src/switches.mjs` | 企业研发五类开关状态与角色预设纯计算 |
| `exports['./locale/*.json']` | `./locale/*.json` | 插件市场及详情页中英双语元数据 |
| `exports['./icon']` | `./icon.svg` | 套件 SVG 图标（逐字节复用官方 `forge-cli-app-icon.svg`） |
| `dependencies` / `bundledDependencies` | `@heluo/forge-plugin-devops`、`@heluo/forge-plugin-gitee` | 源码 `workspace:*`；发布制品携带两个成员，不携带底座或策略内件 |
| 非可选 `peerDependencies` | `@heluo/forge-enterprise-bundle` | 源码 `workspace:*`，发布固定为同一 profile 的精确底座版本；所随带的成员同样钉住该版本 |

### 3.2 `cordis.patch.yml` 插入行

| `cordis:group` | 受门禁保护的子行 |
|---|---|
| `heluo-engineering-gate` | `heluo-engineering-ui`、`heluo-issue-delivery-skill` |
| `heluo-devops-gate` | `forge-devops` |
| `heluo-gitee-gate` | `heluo-gitee` |

每组同时要求 `forgeEnterpriseBase` 和 `forgeEnterpriseBase@<version>`；条件不满足时不装入子行。发布构建同步写入组门和清单 peer。公开中性套件匹配公开底座；员工包内套件保持中性配置，但匹配该交付的私版底座精确版本。无需手工叠加补丁。

## 4. 客户端设置界面与独立凭证归位

### 4.1 研发工具设置容器（`client.js`）

`packages/forge-engineering-bundle/client.js` 以单一浏览器 IIFE 模块（`id: '@heluo/forge-engineering-bundle'`，`__ModuleLoader__.load`）向宿主注册：

1. `settings.section`：
   - `id: 'forge-engineering'`、`order: 30`、`label: () => t('section.label')`（导航「企业研发工具」 / `Enterprise Engineering`）；
   - `children: { 'heluo.engineering.tab': { kind: 'list', scope: 'root' } }`。
2. `settings.section.icon`：匹配 `id: 'forge-engineering'` 的 SVG 终端锐角标识。
3. 页首说明：只有标题与一句「调整本机研发平台与代码托管工具的执行路径、超时时间与访问凭据」，不设步进引导条，也不复述各工具的就绪状态；未安装任何研发子插件或子槽位为空时，容器内呈现明确占位引导而非静默空白。

### 4.2 工具面板与访问凭证

DevOps（`DEVOPS_API_KEY`）与 Gitee（`GITEE_TOKEN`）不再向「企业账号」注槽，而是将各自凭据条目组件（`DevopsCredentialItem`、`GiteeCredentialItem`）直接渲染在对应的 `DevopsSection` 与 `GiteeSection` 底部区域：

- 两个面板都经底座 IAM 的 `/api/forge-iam/ext-credentials` 管理相应账号的加密托管凭据，保留清除恢复、归属校验和 Gitee 明文风险告警，不重设企业账号页。
- 只有套件容器可选：底座加单装工具时，面板使用自己的独立设置分区。托管路由的可达性、本机 CLI 配置与业务授权分别判断；不以面板可见、旧 CLI 登录或已有 Key 替代当前人员／动作要求。

## 5. 按需研发 Skill 与条款开关

- **Skill 资源与分发**：`skills/issue-delivery/` 包含主正文 `SKILL.md` 与按需参考手册 `references/handoff.md`、`references/evidence.md`；由 `src/issue-delivery-skill.mjs` 注册为 provider `enterprise-clauses` / skill `enterprise-issue-delivery`。
- **调用边界**：`invocation.modelInvocable = true`、`invocation.userInvocable = true`，模型可在指令显式点名本技能时按需加载，交接执行前仍需用户确认；`list()` 只暴露轻量摘要与定位信息，`get()` 按需读取正文与目录引用。宿主的技能目录只决定可见性、不拦任何工具：`teamflow_start` 的授权仍由用户与 `heluo-policy` 决定，隐藏说明书既拦不住起 run，又让模型看不到「该走技能、不手动执行」的提示。
- **开关与条款模型**：`src/skills.mjs` 负责规范条款加载与冲突显式暴露；`src/switches.mjs` 以 fail-closed 方式计算 `read` / `research-write` / `ai-publish` / `human-review` / `observe` 五类开关及角色收窄矩阵（角色 preset 仅收紧权限，绝不放大已批准范围）。

## 6. 图标、双语简介与插件市场呈现

为确保插件在 DSH「插件管理 / 市场详情页」呈现准确、简洁且具辨识度的信息，本套件随包携带以下静态资产：

- `icon.svg`：逐字节复制自 [赛博苍螭 cli App Icon](<../../assets/branding/cyber-long/components/forge-cli-app-icon.svg>)，与 `@heluo/forge-enterprise-bundle` 主标形成视觉区分；
- `locale/zh.json` 与 `locale/en.json`：定义 `meta.title`、`meta.description` 与 `meta.detail`（指向 `./docs/DETAIL.zh.md` 与 `./docs/DETAIL.md`）；
- `docs/DETAIL.zh.md` 与 `docs/DETAIL.md`：面向终端研发人员，介绍 DevOps、Gitee 和 Issue 交付 Skill，以及同一 profile 的企业底座前置条件与启用步骤。

## 7. 验证基线与未覆盖事项

- **包结构与闭环门禁**：由 `pnpm check:repo`、`pnpm check:tarballs`、`node scripts/check-skills.mjs`、`tests/plugin-patch-layers.test.mjs`、`tests/ui-contract.test.mjs` 及 `packages/forge-engineering-bundle/test/*.test.mjs` 执行离线覆盖；伴随包的声明校验、打包、同事务安装、版本策略与回执由 `tests/companion-manifest.test.mjs`、`tests/build-employee-package.test.mjs`、`tests/init-enterprise-plugin.test.mjs` 覆盖，均离线运行；
- **隔离 Host 装配验证**：锁定 DSH 的[Host 回归](../../../tests/forge-enterprise-host.test.mjs)核对无匹配底座时无下游行或 Client、就绪时单策略且套件与单装不重复挂载、必要服务撤出后卸载；配置 dump 不单独算挂载。
- **未联调外部项**：真实企业 DevOps CLI、Gitee 内网 `gh` CLI、企业 OS 凭据库联动及双端桌面 GUI 交互流程仍待外部环境实机联调。

## 实现与验证记录

**实现边界**：`forge-engineering` 研发容器、`heluo.engineering.tab`、按需 `issue-delivery` Skill、DevOps、Gitee 与五类开关；底座拥有共享策略，套件不复制身份或策略。伴随包（Teamflow）由 `heluo.companions` 声明、随交付包携带并由受管安装器在同一次事务中安装。

**验证结果与限制**：以 §7 的离线守卫及原生 Host 探针为根据；不能据此判断目标端 GUI 或研发服务端可用。

## 准入核对要点

**设计与接入边界**：套件只依赖同一 profile 已选择且实际挂载的匹配底座；受管安装只选择套件或对应单装之一，不禁用官方行。

**CLI 工具链**：套件运行所需的 `@cli-tools/iam`、`@cli-tools/dop`、`@cli-tools/gh` 由员工包安装器在安装/更新套件时准备，坚持单版本、单路径：先看显式环境变量与 PATH，只有归属可确认（包内真实路径、包装脚本引用或 `--version` 企业标记）且版本不低于已取证下限的入口才复用；识别为 npm 全局安装且落后时原地更新，非 npm 全局的旧版只告警。身份未确认的同名外部工具（如 GitHub CLI `gh`）不按就绪复用，也不在 profile 另装副本；入口不可启动同样告警并请用户修复。只有缺失的工具才以 `dsh plugin add --allow-build` 装入目标 profile（每次取 registry 最新版）；PATH 后来出现时移除安装器装过的 profile 副本，移除失败记 `degraded`。保留同版原生安装（`preserved-native`）或已卸载状态时不接管工具链。不写入套件 `dependencies`/`bundledDependencies`，不进入 `dsh.profile.bundles`。运行期按「显式配置 > PATH > profile `node_modules/.bin`」定位入口；工具链缺失、身份未确认或安装失败只降级为工具不可用，不阻断套件安装。受管离线包操作隔离用户 `.npmrc` 与冲突环境变量：profile 没有 registry 依赖时使用空配置与哑源；已有工具链等 registry 依赖时，临时配置只保留默认与 scoped registry 行（不写令牌、代理等），并继续以 `offline=true` 禁止联网；缓存缺失或源不匹配时以 `PROFILE_OFFLINE_META_MISSING` 报告缺失依赖与源。契约见[研发套件 CLI 工具链契约](../../contracts/engineering-cli-toolchain.md)。

**准入关注点**：双端、真实 DevOps/Gitee CLI 与企业 OSS 凭据库、`ai-publish`/`human-review` 业务行、角色 preset 粒度。
