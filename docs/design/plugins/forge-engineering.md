# 企业研发工具套件详细设计

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-DESIGN-019 |
| 文档名称 | 企业研发工具套件详细设计 |
| 版本 | V1.2.0 |
| 文档状态 | 评审稿 |
| 密级 | — |
| 编制 | DSH 平台组（代拟） |
| 负责 | 平台组（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-04 |
| 门禁 | G2：真实企业 CLI、OS 凭据库和双端 GUI 待联调 |
| 模块状态 | 可选套件，包含设置容器、Issue 交付 Skill、DevOps 与 Gitee；实现与验证见[设计索引 §2.2](../README.md#22-实现与验证入口) |

> 编制依据：[总体架构](../../architecture/platform-architecture.md)、[企业组合包详细设计](forge-enterprise.md)、[企业设置菜单统一与 Token 收敛详细设计](../enterprise-menu-and-token-unification.md)、[DevOps 接入设计](forge-devops.md) 与 [Gitee 接入设计](forge-gitee.md)。
>
> 关联文档：[文档清单](../../DOCUMENT-REGISTER.md)、[逐模块设计索引](../README.md)、[企业账号与模型组合包](forge-enterprise.md)、[设置菜单统一与 Token 收敛](../enterprise-menu-and-token-unification.md)、[DevOps 接入](forge-devops.md)、[Gitee 接入](forge-gitee.md)。

## 1. 结论

`@heluo/forge-engineering`（**企业研发工具套件 / Enterprise Engineering Suite**）可用于 Web 或桌面。用户在同一 profile 安装并启用底座 `@heluo/forge-enterprise`（**企业账号与模型**）后，可在「设置 → 插件」启用研发套件。两包分别构建，研发套件是员工包的可选制品，企业底座可单独交付和使用。

本包承担三项职责：

1. **统一研发设置入口（`heluo-engineering-ui`）**：在 DSH「设置」导航注册独立分区 `forge-engineering`（`order: 30`，中文「企业研发工具」），声明子槽位 `heluo.engineering.tab`，收纳 `DevOps`（`order: 10`）与 `Gitee`（`order: 20`）两个工具面板，并注册矢量分区图标。
2. **企业平台工具能力**：装配 `@heluo/forge-devops` 与 `@heluo/forge-gitee`，使用底座提供的 IAM 和策略服务，支持工具就绪检查、本地命令行配置、Token 指定与受控研发操作。
3. **按需 Issue 交付技能（`heluo-issue-delivery-skill`）**：导出 `./issue-delivery-skill`、`./skills`、`./switches` 与标准 Agent Skill 资源 `skills/issue-delivery/`，以 `enterprise-issue-delivery` 向 DSH 注册可按需加载的 Issue 交付工作流与条款装配能力；指令显式点名 `issue-delivery` 时模型可加载该入口，交接执行前仍需用户确认。正式流程沿用宿主随包技能的 `rank: 600`；技能管理器在自己的创建、导入及 provider 路径拒绝 `enterprise-*` 个人候选，既有文件保留。管理器不改变原生 provider 的同名候选选择规则，也不提供同权插件隔离。

DevOps 与 Gitee 的 Token 配置及状态提示位于各自的设置面板。官方账号、模型和凭据行由企业底座统一编排。

本套件支持在应用内选择稍后启用。启用后，原生插件管理器拒绝停用或卸载本套件，并拒绝停用其成员。DevOps 和 Gitee 的设置通过原生配置编辑器保存。 [企业插件保护与运维边界](forge-enterprise.md#5-接口与配置)

## 2. 定位、组合关系与共存机制

| 维度 | `@heluo/forge-enterprise`（企业账号与模型） | `@heluo/forge-engineering`（企业研发工具套件） |
|---|---|---|
| 适用对象 | 所有企业终端用户（个人助理底座） | 需要 DevOps / Gitee / Issue 交付的研发人员 |
| 包含组件 | `forge-credentials-keychain`、`forge-policy`、`forge-iam`、`forge-brand` | `forge-engineering`（容器 + 交付 Skill）、`forge-devops`、`forge-gitee` |
| 官方行处理 | 禁用 7 个官方账号、模型与明文凭据行 | 不修改官方行（保持中性） |
| 设置侧栏条目 | `企业账号`（`order: -10`）、`企业模型`（`order: 10`） | `企业研发工具`（`order: 30`，内含 `DevOps` 与 `Gitee` 标签页） |
| 安装方式 | 员工包内置；支持单独分发 | 员工包可选随附；在已装配底座的 profile 的原生插件页安装并启用 |

### 2.1 profile 底座前置校验

前置检查随当前研发制品交付。使用早期独立研发制品的 profile 需要由运维更新研发套件，才能应用本节的装配规则。

- 安装器检查目标 profile 已保存的研发套件启用选择。已选择套件时，安装器核对当前 profile 的底座启用记录及管理保护、策略、IAM 三个必要条目。
- profile 的 `heluo-engineering` 组取得底座提供的 `forgeEnterpriseBase`、`iam` 和 `policy` 后，才创建四个研发条目与浏览器端入口。Web 与桌面使用相同装配规则。原生管理器可保留用户的启用选择，前置缺失时该选择不生效。
- 套件使用底座的 `heluo-policy`，共享六项受控写动作及审计配置。审计默认使用内存缓冲，仅适用于本地与试点验证。受控动作在策略目录或必要审计不可用时拒绝执行。配置见[企业底座接口与配置](forge-enterprise.md#5-接口与配置)。

## 3. 清单、导出与补丁架构

### 3.1 包清单与导出边界

`@heluo/forge-engineering` 声明为私有插件包（`private: true`、`type: module`），主要分发入口与元数据如下：

| 字段 / 出口 | 值 | 用途 |
|---|---|---|
| `name` | `@heluo/forge-engineering` | DSH 组合包与 npm workspace 包名 |
| `main` | `./src/index.mjs` | 组合与 Skill / Switch 纯逻辑聚合入口 |
| `dsh.bundle.patch` | `./cordis.patch.yml` | 组合层 `insert:` 定义 |
| `engines.dsh` | 与仓库 `.dsh-version` 精确对齐 | 约束原生插件管理适配版本 |
| `dsh.client` | `{ platform: 'web', immediately: true, inject: ['slots', 'locale'] }` | Web 设置页容器注册入口（`exports['./client'] = './client.js'`） |
| `exports['./issue-delivery-skill']` | `./src/issue-delivery-skill.mjs` | DSH Host Skill Provider 插件入口 |
| `exports['./skills']` | `./src/skills.mjs` | 条款包加载、预算校验与 Skill 装配工具 |
| `exports['./switches']` | `./src/switches.mjs` | 企业研发五类开关状态与角色预设纯计算 |
| `exports['./locale/*.json']` | `./locale/*.json` | 插件市场及详情页中英双语元数据 |
| `exports['./icon']` | `./icon.svg` | 套件 SVG 图标（逐字节复用官方 `forge-cli-app-icon.svg`） |
| `dependencies` / `bundledDependencies` | `@heluo/forge-devops`、`@heluo/forge-gitee` | 统一使用 `workspace:*` 并打入 tarball 闭包；底座前置由同一 profile 的宿主服务满足 |

### 3.2 `cordis.patch.yml` 插入行

```yaml
- insert:
    - id: heluo-engineering
      name: 'cordis:group'
      group: true
      inject: { forgeEnterpriseBase: true, iam: true, policy: true }
      config:
        - id: heluo-engineering-ui
          name: '@heluo/forge-engineering'
        - id: heluo-issue-delivery-skill
          name: '@heluo/forge-engineering/issue-delivery-skill'
        - id: forge-devops
          name: '@heluo/forge-devops'
          config: {}
        - id: heluo-gitee
          name: '@heluo/forge-gitee'
          config: {}
```

## 4. 客户端设置界面与独立凭证归位

### 4.1 研发工具设置容器（`client.js`）

`packages/forge-engineering/client.js` 以单一浏览器 IIFE 模块（`id: '@heluo/forge-engineering'`，`__ModuleLoader__.load`）向宿主注册：

1. `settings.section`：
   - `id: 'forge-engineering'`、`order: 30`、`label: () => t('section.label')`（默认「企业研发工具」 / `Engineering Tools`）；
   - `children: { 'heluo.engineering.tab': { kind: 'list', scope: 'root' } }`。
2. `settings.section.icon`：匹配 `id: 'forge-engineering'` 的 SVG 终端锐角标识。
3. 顶部说明：明确声明「统一管理 DevOps 与 Gitee 工具就绪状态、本地命令行路径及访问凭证」；未安装任何研发子插件或子槽位为空时，容器内呈现明确占位引导而非静默空白。

### 4.2 工具面板与访问凭证

DevOps（`DEVOPS_API_KEY`）与 Gitee（`GITEE_TOKEN`）的凭据条目位于各自面板底部。用户登录企业账号后，可通过 `/api/forge-iam/ext-credentials` 管理加密托管凭据。本机 CLI 凭据用于工具服务端认证。依赖员工身份的操作必须通过 `forge-iam` 验证当前员工身份，并遵循底座策略。

## 5. 按需研发 Skill 与条款开关

- **Skill 资源与分发**：`skills/issue-delivery/` 包含主正文 `SKILL.md` 与按需参考手册 `references/handoff.md`、`references/evidence.md`；由 `src/issue-delivery-skill.mjs` 注册为 provider `enterprise-clauses` / skill `enterprise-issue-delivery`。
- **调用边界**：`invocation.modelInvocable = true`、`invocation.userInvocable = true`，模型可在指令显式点名本技能时按需加载，交接执行前仍需用户确认；`list()` 只暴露轻量摘要与定位信息，`get()` 按需读取正文与目录引用。宿主的技能目录只决定可见性、不拦任何工具：`teamflow_start` 的授权仍由用户与 `heluo-policy` 决定，隐藏说明书既拦不住起 run，又让模型看不到「该走技能、不手动执行」的提示。
- **开关与条款模型**：`src/skills.mjs` 负责规范条款加载与冲突显式暴露；`src/switches.mjs` 以 fail-closed 方式计算 `read` / `research-write` / `ai-publish` / `human-review` / `observe` 五类开关及角色收窄矩阵（角色 preset 仅收紧权限，绝不放大已批准范围）。

## 6. 图标、双语简介与插件市场呈现

为确保插件在 DSH「插件管理 / 市场详情页」呈现准确、简洁且具辨识度的信息，本套件随包携带以下静态资产：

- `icon.svg`：逐字节复制自 [赛博苍螭 cli App Icon](<../../assets/branding/cyber-long/components/forge-cli-app-icon.svg>)，与 `@heluo/forge-enterprise` 主标形成视觉区分；
- `locale/zh.json` 与 `locale/en.json`：定义 `meta.title`、`meta.description` 与 `meta.detail`（指向 `./docs/DETAIL.zh.md` 与 `./docs/DETAIL.md`）；
- `docs/DETAIL.zh.md` 与 `docs/DETAIL.md`：面向终端研发人员，介绍 DevOps、Gitee 和 Issue 交付 Skill，以及同一 profile 的企业底座前置条件与启用步骤。

## 7. 验证基线与未覆盖事项

- **包结构与闭环门禁**：由 `pnpm check:repo`、`pnpm check:tarballs`、`node scripts/check-skills.mjs`、`tests/plugin-patch-layers.test.mjs`、`tests/ui-contract.test.mjs` 及 `packages/forge-engineering/test/*.test.mjs` 执行离线覆盖；
- **安装与装配验证**：核对员工包省略研发制品时可独立使用，已选择研发套件时安装器验证同一 profile 的底座。通过真实 DSH 验证 Web 与桌面 profile 的首次启用、缺少前置时保持未挂载、复用唯一策略实例及启用后的保护；
- **未联调外部项**：真实企业 DevOps CLI、Gitee 内网 `gh` CLI、企业 OS 凭据库联动及双端桌面 GUI 交互流程仍待外部环境实机联调。

## 实现与验证记录

macOS 上的 DSH `0.2.2-rc.5` 隔离环境验证了 Web 与桌面 profile 首次启用、四个研发成员与三个客户端模块注册、插件保护及 DevOps/Gitee 原生配置保存。底座缺失、未启用或 IAM 行停用时，宿主未注册研发成员和浏览器模块。企业环境双端 GUI 待验收。

## 准入核对要点

**设计与接入边界**：可选研发制品，四个条目均须取得同一 profile 的底座服务；企业底座独立交付。

**准入关注点**：双端、真实 DevOps/Gitee CLI 与企业 OSS 凭据库、`ai-publish`/`human-review` 业务行、角色 preset 粒度。
