# 企业研发工具套件详细设计

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-DESIGN-019 |
| 文档名称 | 企业研发工具套件详细设计 |
| 版本 | V1.3.0 |
| 文档状态 | 评审稿 |
| 密级 | — |
| 编制 | DSH 平台组（代拟） |
| 负责 | 平台组（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-07 |
| 门禁 | G2：包体与锁定版隔离 Host 装配已验证；真实企业 CLI、系统凭据、双端 GUI 待联调 |
| 模块状态 | 可用（研发设置、Issue 交付 Skill、DevOps 与 Gitee；须在同一 profile 先选择精确匹配的企业底座；验证见 §7） |

> 编制依据：依据 [总体架构](../../architecture/platform-architecture.md)、[企业组合包详细设计](forge-enterprise.md)、[企业设置菜单统一与 Token 收敛详细设计](../enterprise-menu-and-token-unification.md)、[DevOps 接入设计](forge-devops.md) 与 [Gitee 接入设计](forge-gitee.md) 编制；装配门基于 [ADR-34](../../architecture/platform-architecture.md#14-架构决策记录) 与锁定版隔离 Host 回归。真实企业 DevOps / Gitee CLI、OS 凭据库与双端 GUI 实机联调尚未完成。
>
> 关联文档：[文档清单](../../DOCUMENT-REGISTER.md)、[逐模块设计索引](../README.md)、[企业账号与模型组合包](forge-enterprise.md)、[设置菜单统一与 Token 收敛](../enterprise-menu-and-token-unification.md)、[DevOps 接入](forge-devops.md)、[Gitee 接入](forge-gitee.md)。

## 1. 结论

`@heluo/forge-engineering-bundle`（**企业研发工具套件 / Enterprise Engineering Suite**）是独立打包、按需选择的研发扩展。它用于 Web 与企业桌面，要求同一 profile 中版本精确匹配、已选择且实际挂载的 [企业底座 `@heluo/forge-enterprise-bundle`](forge-enterprise.md)。具备插件管理权限的用户可在「设置 → 插件」按需启用套件。员工包可只交付底座；底座不依赖套件。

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

- **包结构与闭环门禁**：由 `pnpm check:repo`、`pnpm check:tarballs`、`node scripts/check-skills.mjs`、`tests/plugin-patch-layers.test.mjs`、`tests/ui-contract.test.mjs` 及 `packages/forge-engineering-bundle/test/*.test.mjs` 执行离线覆盖；
- **隔离 Host 装配验证**：锁定 DSH 的[Host 回归](../../../tests/forge-enterprise-host.test.mjs)核对无匹配底座时无下游行或 Client、就绪时单策略且套件与单装不重复挂载、必要服务撤出后卸载；配置 dump 不单独算挂载。
- **未联调外部项**：真实企业 DevOps CLI、Gitee 内网 `gh` CLI、企业 OS 凭据库联动及双端桌面 GUI 交互流程仍待外部环境实机联调。

## 实现与验证记录

**实现边界**：`forge-engineering` 研发容器、`heluo.engineering.tab`、按需 `issue-delivery` Skill、DevOps、Gitee 与五类开关；底座拥有共享策略，套件不复制身份或策略。

**验证结果与限制**：以 §7 的离线守卫及原生 Host 探针为根据；不能据此判断目标端 GUI 或研发服务端可用。

## 准入核对要点

**设计与接入边界**：套件只依赖同一 profile 已选择且实际挂载的匹配底座；受管安装只选择套件或对应单装之一，不禁用官方行。

**CLI 工具链**：套件运行所需的 `@cli-tools/iam`、`@cli-tools/dop`、`@cli-tools/gh` 由员工包安装器在安装/更新套件时准备，坚持单版本、单路径：先看显式环境变量与 PATH，已有可用入口就复用（识别为 npm 全局安装且落后时原地更新），只有缺失的工具才以 `dsh plugin add --allow-build` 装入目标 profile（每次取 registry 最新版）；PATH 后来出现时移除安装器装过的 profile 副本。不写入套件 `dependencies`/`bundledDependencies`，不进入 `dsh.profile.bundles`。运行期按「显式配置 > PATH > profile `node_modules/.bin`」定位入口；工具链缺失或安装失败只降级为工具不可用，不阻断套件安装。契约见[研发套件 CLI 工具链契约](../../contracts/engineering-cli-toolchain.md)。

**准入关注点**：双端、真实 DevOps/Gitee CLI 与企业 OSS 凭据库、`ai-publish`/`human-review` 业务行、角色 preset 粒度。
