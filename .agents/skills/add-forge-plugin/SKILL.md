---
name: add-forge-plugin
description: 指导在 Heluo Forge 仓库从零接入一个随员工包交付的 DSH 插件，并带一个从头到尾的例子：定类、设计准入、包骨架、代码规范、配置键与密钥、扩展登记表、显示信息、验证与 PR。用户提到新增插件、新接入一个插件、加一个扩展、让插件随员工包或桌面安装包交付、给插件加内网地址或令牌这类配置、把新插件登记进包里时使用，即使没有明说“新增插件”；不用于修改既有插件、桌面宿主集成、制包发版或缺陷回归。
---
# 接入一个随员工包交付的插件

## 何时使用

从零新增一个 `@heluo/forge-*` 插件，让它随员工包或桌面安装包到达员工终端。修改既有插件或桌面宿主集成走 [implement-forge-integration](../implement-forge-integration/SKILL.md)。

先读一遍 [例子](references/example.md)：它用一个假想的 `@heluo/forge-plugin-notice` 把下面每一步落到具体文件上。例子里的地址、令牌和包都是占位，仓库里没有这个包。

## 先定它属于哪一类

- 企业底座的内件（身份、策略、凭据、品牌）不独立发行，也不走这里。
- 随员工包交付的扩展按本文走。企业底座之外，能进员工包的只有这一类。
- 不随包的工具或服务放 `services/`。
- 业务范围以[需求基线 §2](../../../docs/requirements/requirements-baseline.md#2-范围边界唯一真源)为准，不新增未批准的范围。

## 按顺序做完

### 1. 设计准入

设计没有通过之前不要建 `package.json`。仓库检查要求有清单的包必须写 `状态：可用` 并带可跑的测试，提前建包等于把未准入的东西标成可用。

1. 在[设计索引 §2](../../../docs/design/README.md#2-安装包设计)的包登记表里加一行，写包名、形态与设计链接。
2. 用[设计模板](../../../docs/templates/design-template.md)写详细设计，并在 [`.dsh-version`](../../../.dsh-version)指定的 DSH 版本上核验真实接口。
3. 对照[设计索引 §5](../../../docs/design/README.md#5-完成判据)的五条完成判据，全部满足再进入下一步。
4. 受控文档标「代拟」，审核与批准写「待定」；确有确认时按实际记录确认人、日期、事项与适用范围。

### 2. 包的骨架

照 [packages/forge-plugin-experts](../../../packages/forge-plugin-experts/package.json) 抄，它的清单、补丁层和 [package-shape 测试](../../../packages/forge-plugin-experts/test/package-shape.test.mjs)是一套完整参照。

- `package.json` 写 `private: true`、`engines.dsh`、`test` 脚本与 `dsh.bundle.patch`，不声明安装期脚本。
- 企业底座是必选的 peer，源码里写 `workspace:*`。出包时它被钉成精确底座版本，[依赖规则](../../../scripts/lib/forge-dependency-rules.mjs)会检查每个带 `dsh` 字段的 `@heluo/forge-*` 包。
- [cordis.patch.yml](../../../packages/forge-plugin-experts/cordis.patch.yml) 的行放进声明 `forgeEnterpriseBase` 与 `forgeEnterpriseBase@<精确底座版本>` 的 `cordis:group`，默认关闭，不复制底座内件。
- README 写 `状态：可用`、能力边界与未验项。
- 包之间只用 `workspace:` 引用，不相对路径导入别的包的源码。

### 3. 代码

读[DSH 插件高阶规范](../../../docs/engineering/dsh-plugin-conventions.md)的 P1–P11，交付前逐条过[复核清单](../../../docs/engineering/dsh-plugin-conventions.md#4-复核清单)。最容易出问题的是这几条：

- 用到员工身份、员工会话的功能必须经底座的 `forge-iam` 取身份并校验；IAM 缺失、停用或未就绪时入口必须拒绝。配置、缓存和第三方 CLI 的凭据都不能替代它。
- 企业配置从底座对象读，读法见下一节。不读环境变量，不读统一配置文件，不在运行时导入声明。
- 自己的凭据经 `ctx.credentials` 保存，见[凭据接入指南 §3.4](../../../packages/forge-core-iam/docs/credential-access.md#34-保存业务插件自己的凭据)；凭据不进日志、视图和错误体。
- 每个对外能力先判准入，拒绝分支都要有用例；对外失败映射到固定错误码；每条结构要求落成会失败的测试。

### 4. 配置键与密钥

插件需要内网地址、令牌这类由 CI 给出的值时才做这一节。键只在 [enterprise-config.mjs](../../../services/forge-desktop/enterprise-config.mjs) 声明一次，放在插件自己的命名空间下，每个键写 `description`，管理员照它录入：

```js
notice: {
  owner: '@heluo/forge-plugin-notice',
  keys: {
    HELUO_NOTICE_API_BASE_URL: {
      field: 'apiBaseUrl', sensitivity: 'private', kind: 'url', required: false,
      description: '公告服务的根地址，如 https://notice.corp.example',
    },
  },
},
```

- 新命名空间要同时登记进 [release-config.mjs](../../../scripts/lib/release-config.mjs) 的 `NAMESPACE_ORDER` 与 `MODULE_OF`，否则声明加载失败。
- 在 [build-employee-package.mjs](../../../scripts/build-employee-package.mjs) 里加一段，把键按 `field` 拼成命名空间对象，用插件自己的校验器核对，再交给 `composeEnterpriseConfig`。照 `xiaoyuanConfigFromEnv` 写。
- 密钥声明成 `sensitivity: 'secret'` 并给出 `ref`。它随员工包的密钥清单交付，由安装器写进凭据库，出包脚本按声明通用处理，不用另写代码。仓库里没有供管理员手工预置密钥的命令。
- 「列出这个扩展时某些键必须给出」的判定要自己写，目前只有小原一份可参照。
- 改完声明运行 `node scripts/env-contract.mjs report` 核对清单。工作流与守卫不用改。

Host 侧这样读，参照 [forge-plugin-xiaoyuan 的入口](../../../packages/forge-plugin-xiaoyuan/src/index.mjs)：

```js
export const inject = ['credentials', 'forgeEnterpriseBase'];

export async function apply(ctx, hostConfig = {}) {
  const base = ctx.forgeEnterpriseBase;
  const row = ctx.fiber?.rawConfig ?? hostConfig; // 原始行配置覆盖命名空间的同名字段
  const config = validate(merge(base?.notice ?? {}, row)).value;
  const zone = ctx.get('forgeEnterpriseBase')?.network?.zone; // 'dev'、'office'，未判定时为 null
}
```

- 命名空间缺失时按未配置处理，不回落到别的来源。
- 覆盖层用 `ctx.fiber?.rawConfig`。`apply` 的入参是 schema 填过默认值的结果，拿它当覆盖层会把文件里的值逐个盖成默认值。
- 令牌在用到的那一刻读：`await ctx.credentials.resolve(ref)`。不要在启动时读入后一直沿用。
- 分网络的地址两个都随包，按 `network.zone` 选。读取次序的正文见[机制文档 §7.2](../../../docs/architecture/enterprise-config.md#72-底座对象与读取次序)。

### 5. 登记表与出包

没有登记的包不进员工包。完整步骤见[实施方案 §6](../../../docs/plans/2026-12-13-desktop-extensions-single-lane.md#6-新增一个扩展时改哪里)。

1. 在 `enterprise-config.mjs` 的 `DESKTOP_EXTENSIONS` 加一行 `{ role, package, zoneKey }`。`zoneKey: false` 表示不按网络限区：没有区域键，列出来就在两个网络都装。`zoneKey: true` 表示可以限定网络，声明会自动多出一个区域键。
2. 同步两处测试：[出包用例](../../../tests/build-employee-package.test.mjs)的第一条用例断言整张登记表；[测试夹具](../../../tests/support/employee-package-fixture.mjs)的 `copyExtensionSources` 里加上包目录名。
3. 能用 `buildBundle` 按包名出包的插件不用改出包脚本。确有特殊处理时在扩展循环里加分支，并在 PR 里说明为什么不能靠扩展点。
4. 带只在某个平台可用的原生库时，在 [stage-desktop-payload.mjs](../../../scripts/stage-desktop-payload.mjs)写明哪些桌面载荷保留它。
5. 声明可限区并写了区域键时，文档里必须同时有网络判定规则，否则出包被拒绝。

不要为它另开仓库变量、命令行参数或构建作业，仓库检查会拒绝。终端资产自动只有企业底座，草稿清理与终检按登记表认包，这两处不用管。

### 6. 用户可见的部分

- `locale/zh.json` 与 `locale/en.json` 写 `meta.title`、`description`、`detail`，两种语言的键结构一致。
- `meta.detail` 指向随包的 `docs/DETAIL.zh.md` 与 `docs/DETAIL.md`，不能指向 README。首行是 `# <meta.title>`，不能有越出包目录的相对链接。内容按[插件规范 P10](../../../docs/engineering/dsh-plugin-conventions.md#310-p10-插件详情页简洁且面向用户)写三段，读者是员工。
- `icon.svg` 与登记的品牌资产逐字节一致，规则见[品牌设计](../../../docs/design/plugins/forge-brand.md)。
- 这两处由 [plugin-display-metadata](../../../tests/plugin-display-metadata.test.mjs)与 [brand-assets-closure](../../../tests/brand-assets-closure.test.mjs)两个用例守着。

### 7. 验证

1. 包内测试：`pnpm --filter <包名> test`。
2. 声明与出包：`node --test tests/env-contract.test.mjs tests/build-employee-package.test.mjs`。
3. 需要在真实宿主上看装载与就绪时，把包加进 [隔离宿主用例的包列表](../../../tests/support/forge-enterprise-host.mjs)，跑 `tests/forge-enterprise-host.test.mjs`。
4. 全量：`pnpm check`。涉及随包运行时、首启或系统交互时，再按 [verify-app-regressions](../verify-app-regressions/SKILL.md)补对应平台的实测。
5. 文档：模块验证记录放 `docs/design/verification/`，在设计索引 §2.2 加一行，同步文档清单与[仓库结构设计](../../../docs/engineering/repository-structure-design.md)里的包表。

### 8. 提交与 PR

走 [prepare-forge-pr](../prepare-forge-pr/SKILL.md)。随发布交付的包都取 tag 版本，不用手工改版本号。

## 另外两方要做的事

**管理员启用**：把角色写进发布配置文档的 `HELUO_DESKTOP_EXTENSIONS`，必填的键填齐，`node scripts/env-contract.mjs validate <文件>` 通过后重新保存 Secret，步骤见[配置规范 §5.1](../../../docs/engineering/env-and-private-config-conventions.md#51-github-环境)。没写就不会随包，也不会有提示。

**员工使用**：安装带这个插件的员工包或桌面安装包后，在 DSH「设置 → 插件」里按 `meta.title` 找到它，读详情页，再开启。

## 最容易漏的三处

- 出包用例断言的是整张登记表，加了一行没同步用例，用例就失败。
- 测试夹具里没加包目录名，出包用例找不到源码。
- 密钥还按「留空、让管理员在各终端预置」来设计。现在密钥只能随包交付，包里没有的引用在终端上无处补写。
