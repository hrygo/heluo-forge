---
name: add-forge-plugin
description: 指导在 Heluo Forge 仓库从零接入一个随员工包交付的 DSH 插件，并带一个从头到尾的例子：怎么接、怎么放、怎么取，以及设计准入、包骨架、代码规范、配置键与密钥、扩展登记表、显示信息、验证与 PR。用户提到新增插件、新接入一个插件、加一个扩展、让插件随员工包或桌面安装包交付、给插件加内网地址或令牌这类配置、把新插件登记进包里时使用，即使没有明说“新增插件”；不用于修改既有插件、桌面宿主集成、制包发版或缺陷回归。
---
# 接入一个随员工包交付的插件

用于从零新增随员工包/桌面安装包交付的 `@heluo/forge-*` 插件；修改既有插件或桌面宿主走 [implement-forge-integration](../implement-forge-integration/SKILL.md)。完整落地示例见[服务公告插件示例](references/example.md)（`@heluo/forge-plugin-notice` 为占位示例，仓库内不存在）。

## 核心角色与数据流

| 角色 | 位置 / 作用 |
|---|---|
| 企业底座 | [packages/forge-enterprise-bundle](../../../packages/forge-enterprise-bundle/package.json)，提供登录、策略、凭据与统一配置公布 |
| 扩展登记表 | [enterprise-config.mjs](../../../services/forge-desktop/enterprise-config.mjs) 的 `DESKTOP_EXTENSIONS`（未登记无法进包） |
| 发布配置文档 | GitHub 环境 `release-bundle` 的单 Secret `HELUO_RELEASE_CONFIG`（分 `common` / `plugin`） |
| 构建配置文件 | [deploy/build.json](../../../deploy/build.json) 的 `build` 段（随代码评审，不进 Secret） |
| 员工包 | Draft Release 上的员工 ZIP 与桌面安装包 |

```text
开发者  设计登记 → 建包 → 登记 DESKTOP_EXTENSIONS → 写 deploy/build.json → 声明配置键 → 提 PR
管理员  填值并校验 → 保存 Secret HELUO_RELEASE_CONFIG
CI      出包：非密配置写进统一配置文件，密钥加密进 secrets/ 清单
员工    安装：配置落 profile、密钥入凭据库 → 在「设置 → 插件」开启
插件    运行时从 ctx.forgeEnterpriseBase 读配置、从 ctx.credentials 读密钥
```

## 怎么接：让插件有资格进员工包

底座内件不独立发行，不随包的工具放 `services/`，业务范围以[需求基线 §2](../../../docs/requirements/requirements-baseline.md#2-范围边界唯一真源)为准。

### 1. 设计准入（先于 `package.json`）

1. 在[设计索引 §2](../../../docs/design/README.md#2-安装包设计)登记包名、形态与设计链接。
2. 用[设计模板](../../../docs/templates/design-template.md)完成详细设计，并在 [`.dsh-version`](../../../.dsh-version) 指定的 DSH 版本上核验真实接口。
3. 满足[设计索引 §5](../../../docs/design/README.md#5-完成判据)五条完成判据后再建 `package.json`。受控文档标「代拟」，审核/批准默认「待定」。

### 2. 包骨架

参照 [packages/forge-plugin-experts](../../../packages/forge-plugin-experts/package.json)、其 [cordis.patch.yml](../../../packages/forge-plugin-experts/cordis.patch.yml) 与 [package-shape 测试](../../../packages/forge-plugin-experts/test/package-shape.test.mjs)。`cordis.patch.yml` 的行放入声明 `forgeEnterpriseBase` 与 `forgeEnterpriseBase@<精确底座版本>` 的 `cordis:group` 且默认关闭（构建按 tag 版本改写）。包形状、依赖方向、`locale/` 配对、`meta.detail` 与图标一致性由 `pnpm check` 自动拦截。

### 3. 代码与规范红线

阅读 [DSH 插件高阶规范](../../../docs/engineering/dsh-plugin-conventions.md)（P1–P13）并逐条过[复核清单](../../../docs/engineering/dsh-plugin-conventions.md#4-复核清单)：

- **身份与凭据**：涉及员工身份/会话的功能必须经底座 `forge-iam` 校验，不可用时拒绝；业务凭据经 `ctx.credentials` 保存（[凭据接入指南 §3.4](../../../packages/forge-core-iam/docs/credential-access.md#34-保存业务插件自己的凭据)），禁入日志/视图/错误体。
- **配置来源**：仅从底座对象读取（见「怎么取」），禁读环境变量、统一配置文件或运行时导入声明文件。
- **默认启用门槛**：默认关闭、走市场优先——除了 `cordis.patch.yml` 设 `enabled: false` 外，**必须同步把插件目录名列入 [deploy/build.json](../../../deploy/build.json) 的 `build.disabledExtensions`**（未列入的扩展安装后即默认启用并计入活跃 FinOps 预算）。拟在正式 `vX.Y.Z` 默认启用须满足[纲领 §3 第 3 条](../../../docs/architecture/platform-extensibility-charter.md#3-核心边界原则存量平稳增量严控与插件市场优先)。
- **常驻上下文 FinOps**：注册聊天工具（`ctx.tools.register`）须按[常驻上下文 FinOps 规范](../../../docs/engineering/resident-context-finops-conventions.md)暴露纯导出 `"./resident-context"`（`describeResidentContext()`），配 `test/resident-context.test.mjs` 断言哈希一致与白名单，并在受 `CODEOWNERS` 保护的 `config/resident-context-budget.json` 登记 `packageBudgets`；随包 `SKILL.md` frontmatter 按冷热分层。
- **前端 UI**：遵循[插件统一 UI 框架规范](../../../docs/design/plugin-ui-framework.md)、[产品 UI 设计规范](../../../docs/design/ui-design-guidelines.md)与 [@heluo/forge-ui 接入指南](../../../packages/forge-ui/README.md)，在[全局 UI 注册表](../../../scripts/lib/ui-registry.mjs)登记唯一槽位 `order`、配对图标与 `cssPrefixes`；跨新会话定位用 `createSessionHandoffStore`（P13），草稿预填用 `writeComposerDraft`（R7 不自动发送），单测接入 `@heluo/forge-ui/testing` 8 项守卫；复合 UI 插件采用 TSX → `@heluo/forge-ui/build` → `lib/client.js` + `check-generated.mjs` 轨道，而 `icon.svg` 须在 `docs/assets/branding/cyber-long/manifest.json` 登记并逐字节一致。

### 4. 登记表与出包接线

参考[实施方案 §6](../../../docs/plans/2026-12-13-desktop-extensions-single-lane.md#6-新增一个扩展时改哪里)（随包列表现已迁至 `deploy/build.json`，以本文为准）：

1. 在 [enterprise-config.mjs](../../../services/forge-desktop/enterprise-config.mjs) 的 `DESKTOP_EXTENSIONS` 加 `{ role, package, zoneKey }`。`zoneKey: true` 会自动产生 `build.extensionZones.<插件目录名>`，启用区域限定后配置文档必须同时提供 `common.networkZones.dev` 与 `common.networkZones.office`。
2. 同步三处：`scripts/lib/forge-dependency-rules.mjs` 的 `existingConsumers`、`tests/forge-enterprise-dependencies.test.mjs` 现役包列表与 [build-employee-package.test.mjs](../../../tests/build-employee-package.test.mjs) 整表断言，以及 [employee-package-fixture.mjs](../../../tests/support/employee-package-fixture.mjs) 的 `copyExtensionSources`。
3. 仅在需要平台原生库或特殊打包逻辑时改 [stage-desktop-payload.mjs](../../../scripts/stage-desktop-payload.mjs) 或 [build-enterprise-bundle.mjs](../../../scripts/build-enterprise-bundle.mjs)（并在 PR 说明为何扩展点不足）。
4. 把插件在 `packages/` 下的目录名写进 [deploy/build.json](../../../deploy/build.json) 的 `build.desktopExtensions`（默认关闭者同步写入 `build.disabledExtensions`）。草稿不发布任何插件 tarball。

## 怎么放：声明配置键与管理员录入

仅当插件需要 CI 下发的内网地址或密钥时执行。值唯一存于 GitHub `release-bundle` 环境的 `HELUO_RELEASE_CONFIG`。

### 开发者：声明键与出包校验

在 [enterprise-config.mjs](../../../services/forge-desktop/enterprise-config.mjs) 新增命名空间并同步登记到 [release-config.mjs](../../../scripts/lib/release-config.mjs) 的 `NAMESPACE_ORDER`：

```js
notice: {
  owner: '@heluo/forge-plugin-notice',
  under: 'plugin',
  description: '服务公告：在设置页查看企业发布的当前公告',
  keys: {
    apiBaseUrl: {
      sensitivity: 'private', kind: 'url', required: false,
      description: '公告服务根地址；deploy/build.json 的 build.desktopExtensions 列有 forge-plugin-notice 时必填',
    },
  },
},
```

非显然规则：

- 命名空间写 `under: 'plugin'`（仅通用项用 `common`），默认小驼峰；角色名含连字符时加 `section: '<角色名>'`。
- 仅“列出该插件才必填”的键写 `required: false`，条件写进 `description`，并在 [build-employee-package.mjs](../../../scripts/build-employee-package.mjs) 中照 `xiaoyuanConfigOf` 用 `releaseSectionOf(record, '<ns>')` 整段取出交插件校验器、`buildConfigKey('desktopExtensions')` 报错；未列出时直接返回 `null`。
- 密钥声明 `sensitivity: 'secret'` 与 `validate`，放所属分组的 `secrets.<名>`（或 `<网络>.secrets.<名>`）。引用名自动由路径推导为 `<ns>_<path>` 小写下划线（如 `secrets.apiToken` → `notice_api_token`），由安装器写入凭据库；**包内没有的引用在终端无处补写**，且插件自身配置不得占用 `secrets` 字段。
- 分网络取值键名用 `dev.*` / `office.*`（与 `network.zone` 与 `extensionZones` 同名）；限定网络时只交付区域内取值与必填检查。
- 改完运行 `node scripts/env-contract.mjs report` 与 `node scripts/env-contract.mjs schema > docs/contracts/release-config.schema.json`（测试校验一致性）。

### 管理员：录入与校验

1. 骨架：`node scripts/env-contract.mjs template > <仓库外文件>`（权限 `0600`），可配 `"$schema": "./release-config.schema.json"`。
2. 校验：`node scripts/env-contract.mjs validate <文件>` 须输出 `none refused`（按所在检出的 `deploy/build.json` 执行完整规则并点名错误路径）。
3. 保存：`gh secret set HELUO_RELEASE_CONFIG --env release-bundle -R <仓库> < <文件>`，副本留在仓库外（Secret 保存后读不回）。步骤见[配置规范 §5.1](../../../docs/engineering/env-and-private-config-conventions.md#51-github-环境)。

## 怎么取：插件运行时读取

参照小原插件 [src/index.mjs](../../../packages/forge-plugin-xiaoyuan/src/index.mjs)、[src/service.mjs](../../../packages/forge-plugin-xiaoyuan/src/service.mjs)、[src/connection-settings.mjs](../../../packages/forge-plugin-xiaoyuan/src/connection-settings.mjs) 与 [src/config.mjs](../../../packages/forge-plugin-xiaoyuan/src/config.mjs)：

```js
export const inject = ['credentials', 'forgeEnterpriseBase'];

export async function apply(ctx, hostConfig = {}) {
  const base = ctx.forgeEnterpriseBase;
  const row = ctx.fiber?.rawConfig ?? hostConfig; // 必须取 rawConfig，避免 hostConfig 默认值盖掉文件值
  const config = validateConfig(mergeConfig(base?.notice ?? {}, row)).value; // 来自插件自建 src/config.mjs
  const zone = ctx.get('forgeEnterpriseBase')?.network?.zone; // 'dev' | 'office' | null
}
```

密钥在使用那一刻读取，不在启动时缓存：`const token = (await ctx.credentials.resolve('notice_api_token'))?.value;`。命名空间缺失按未配置处理，不回落到环境变量、配置文件或 declaration 模块（[机制文档 §7.2](../../../docs/architecture/enterprise-config.md#72-底座对象与读取次序)）。开发调试无员工包时把地址写在插件行配置，令牌用合成值。

## 验证与 PR

1. 包内与专项：`pnpm --filter <包名> test`；涉及聊天工具/技能跑 `node scripts/check-resident-context.mjs --pkg <包目录名>` 与全量 `pnpm run check:context`。
2. 声明与出包：`node --test tests/env-contract.test.mjs tests/build-employee-package.test.mjs`；需验真实宿主装载时把包加入[隔离宿主用例列表](../../../tests/support/forge-enterprise-host.mjs)跑 `tests/forge-enterprise-host.test.mjs`。
3. 文档与全量：模块验证记录放 `docs/design/verification/` 并登记设计索引 §2.2、文档清单与[仓库结构设计](../../../docs/engineering/repository-structure-design.md)；跑 `pnpm check`，桌面/首启/系统交互按 [verify-app-regressions](../verify-app-regressions/SKILL.md) 补实机证据。
4. 提交走 [prepare-forge-pr](../prepare-forge-pr/SKILL.md)，用户可见新增按 [changelog-entry](../changelog-entry/SKILL.md) 写碎片。
