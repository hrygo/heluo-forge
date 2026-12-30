---
name: add-forge-plugin
description: 指导在 Heluo Forge 仓库从零接入一个随员工包交付的 DSH 插件，并带一个从头到尾的例子：怎么接、怎么放、怎么取，以及设计准入、包骨架、代码规范、配置键与密钥、扩展登记表、显示信息、验证与 PR。用户提到新增插件、新接入一个插件、加一个扩展、让插件随员工包或桌面安装包交付、给插件加内网地址或令牌这类配置、把新插件登记进包里时使用，即使没有明说“新增插件”；不用于修改既有插件、桌面宿主集成、制包发版或缺陷回归。
---
# 接入一个随员工包交付的插件

## 何时使用

从零新增一个 `@heluo/forge-*` 插件，让它随员工包或桌面安装包到达员工终端。修改既有插件或桌面宿主集成走 [implement-forge-integration](../implement-forge-integration/SKILL.md)。

接入要回答三个问题，本文按这个顺序讲：

- **怎么接**：插件代码放在哪、在哪登记，它才会进员工包。开发者做。
- **怎么放**：内网地址、令牌这些值由谁放在哪里。开发者说清要哪些键，管理员填值。
- **怎么取**：插件运行时怎么拿到这些值。开发者写几行代码，其余由出包、安装器和企业底座完成。

第一次接入先读[例子](references/example.md)：它用一个假想的 `@heluo/forge-plugin-notice` 把每一步落到具体文件上。例子里的地址、令牌和包都是占位，仓库里没有这个包。

## 先认识五样东西

| 名字 | 是什么 | 在哪 |
|---|---|---|
| 企业底座 | 每个员工包必带的基础插件，提供登录、权限、凭据等能力，其他插件都依赖它 | [packages/forge-enterprise-bundle](../../../packages/forge-enterprise-bundle/package.json) |
| 扩展登记表 | 仓库里的一张表，写明除企业底座以外哪些插件可以随包。不在表里的插件进不了员工包 | [enterprise-config.mjs](../../../services/forge-desktop/enterprise-config.mjs) 里的 `DESKTOP_EXTENSIONS` |
| 发布配置文档 | 一份分 `common` 与 `plugin` 两部分的 JSON：`common` 放通用的取值；`plugin` 里一个插件一段，段里是它要的地址、令牌。管理员维护 | GitHub 环境 `release-bundle` 的 Secret `HELUO_RELEASE_CONFIG` |
| 构建配置文件 | 仓库里的 `deploy/build.json`，`build` 段写明这次带哪些插件、各自在哪些网络装。开发者随代码改，经评审，不进 Secret | [deploy/build.json](../../../deploy/build.json) |
| 员工包 | 出包的产物，含企业底座、要带的插件和配置 | Draft Release 上的员工 ZIP 和桌面安装包 |

```text
开发者  写插件 → 在登记表登记 → 在 deploy/build.json 列出它 → 声明它要哪些配置键 → 提 PR
管理员  填上值 → 保存 Secret
CI      出包：地址写进员工包的配置文件，令牌加密放进密钥清单
员工    安装：安装器把配置文件放到 profile，把令牌写进系统凭据库 → 在「设置 → 插件」开启
插件    运行时从企业底座公布的对象上读地址，从凭据库读令牌
```

## 怎么接：让插件有资格进员工包

先确认它属于这一类。企业底座之外，能进员工包的只有这一类。底座的内件（身份、策略、凭据、品牌）不独立发行；不随包的工具或服务放 `services/`；业务范围以[需求基线 §2](../../../docs/requirements/requirements-baseline.md#2-范围边界唯一真源)为准，不新增未批准的范围。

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
- [cordis.patch.yml](../../../packages/forge-plugin-experts/cordis.patch.yml) 的行放进声明 `forgeEnterpriseBase` 与 `forgeEnterpriseBase@<精确底座版本>` 的 `cordis:group`，默认关闭，不复制底座内件。钉的是仓库里企业底座当前的版本号，出包时构建按 tag 版本改写。
- README 写 `状态：可用`、能力边界与未验项。
- 包之间只用 `workspace:` 引用，不相对路径导入别的包的源码。

### 3. 代码

读[DSH 插件高阶规范](../../../docs/engineering/dsh-plugin-conventions.md)的 P1–P13，交付前逐条过[复核清单](../../../docs/engineering/dsh-plugin-conventions.md#4-复核清单)。最容易出问题的是这几条：

- 用到员工身份、员工会话的功能必须经底座的 `forge-iam` 取身份并校验；IAM 缺失、停用或未就绪时入口必须拒绝。配置、缓存和第三方 CLI 的凭据都不能替代它。
- 企业配置从底座对象读，读法见「怎么取」。不读环境变量，不读统一配置文件，不在运行时导入声明。
- 自己的凭据经 `ctx.credentials` 保存，见[凭据接入指南 §3.4](../../../packages/forge-core-iam/docs/credential-access.md#34-保存业务插件自己的凭据)；凭据不进日志、视图和错误体。
- 每个对外能力先判准入，拒绝分支都要有用例；对外失败映射到固定错误码；每条结构要求落成会失败的测试。
- **内置默认启用门槛**：新增插件默认遵循「增量市场优先、默认关闭」；拟在正式 `vX.Y.Z` 标签默认启用时，须满足[平台化拓展指导纲领 §3 第 3 条](../../../docs/architecture/platform-extensibility-charter.md#3-核心边界原则存量平稳增量严控与插件市场优先)的**开箱即用与 UI 零困扰**红线（[复核清单第 15 项](../../../docs/engineering/dsh-plugin-conventions.md#4-复核清单)），否则严禁默认启用。
- **常驻上下文 FinOps 门禁**：若插件注册聊天工具（`ctx.tools.register(...)`），必须按[常驻上下文 FinOps 规范](../../../docs/engineering/resident-context-finops-conventions.md)（`CORP-DSH-ENG-006`）在 `package.json` 的 `exports` 中暴露无副作用纯函数子路径 `"./resident-context"`（`describeResidentContext()`），运行时 `apply(ctx)` 消费同一份声明，并配 `test/resident-context.test.mjs` 断言 `runtimeSchemaHash === manifestSchemaHash` 与未声明工具名白名单；在 `config/resident-context-budget.json` 登记正整数 `packageBudgets`（受 `.github/CODEOWNERS` 保护，并受 `office`/`dev` 双分区 Profile 上限与单调不增门禁约束）。若随包携带 `skills/*/SKILL.md`，frontmatter 遵循冷热分层，仅留触发动作/对象与反面边界，长示例下沉正文。
- **前端 UI 与 `@heluo/forge-ui` 门禁**：带浏览器界面的插件按[插件统一 UI 框架规范](../../../docs/design/plugin-ui-framework.md)（`CORP-DSH-DESIGN-043`）、[产品 UI 设计规范](../../../docs/design/ui-design-guidelines.md)（`CORP-DSH-DESIGN-036`）与 [@heluo/forge-ui 接入指南](../../../packages/forge-ui/README.md)实现：① `@heluo/forge-ui` 仅写入 `devDependencies`（`"workspace:*"`）在构建期静态内联进 `lib/client.js`（禁入 `dependencies` / `peerDependencies`），复合前端统一复用 `@heluo/forge-ui/build`、`./jsx-runtime` 与 `checkGeneratedArtifacts`；② 在[全局 UI 注册表](../../../scripts/lib/ui-registry.mjs)登记唯一槽位 `order`、配对图标与 `cssPrefixes`；③ 样式限定 `.fui-scope` / `[data-fui-scope]` 并经 `injectPluginStyles` 托管清理，跨新会话子页面定位复用 `createSessionHandoffStore`（P13），草稿预填复用 `writeComposerDraft`（R7 不自动发送），单测接入 `@heluo/forge-ui/testing`（`runForgeUiDesignGuards`）8 项守卫。

### 4. 登记表与出包

没有登记的包不进员工包。代码上的完整步骤见[实施方案 §6](../../../docs/plans/2026-12-13-desktop-extensions-single-lane.md#6-新增一个扩展时改哪里)；该方案把随包列表写在发布配置文档里，现已改到仓库的 `deploy/build.json`，以本文为准。

1. 在 [enterprise-config.mjs](../../../services/forge-desktop/enterprise-config.mjs) 的 `DESKTOP_EXTENSIONS` 加一行 `{ role, package, zoneKey }`。`package` 是插件的包名，列表按它在 `packages/` 下的目录名称呼它；`role` 是它在员工包里的短名，清单的行与 `<role>-plugin/` 目录用，写配置的人用不到。
   - `zoneKey: false`：不按网络限区，没有区域这一项，列出来就在两个网络都装。
   - `zoneKey: true`：可以限定只在某些网络装，声明自动多出一个区域键，键是 `build.extensionZones.<插件目录名>`。不写区域就是两个网络都装；要限定就写 `dev`、`office` 或两者。
2. 同步两处测试：[出包用例](../../../tests/build-employee-package.test.mjs)的第一条用例断言整张登记表；[测试夹具](../../../tests/support/employee-package-fixture.mjs)的 `copyExtensionSources` 里加上包目录名。
3. 能用 [buildBundle](../../../scripts/build-enterprise-bundle.mjs) 按包名出包的插件不用改出包脚本。确有特殊处理时在扩展循环里加分支，并在 PR 里说明为什么不能靠扩展点。
4. 带只在某个平台可用的原生库时，在 [stage-desktop-payload.mjs](../../../scripts/stage-desktop-payload.mjs)写明哪些桌面载荷保留它。
5. 构建配置文件里写了区域时，文档里必须同时有两个网络判定入口（见「怎么放」），否则出包以 `DESKTOP_CONFIG_INVALID` 拒绝。

随包列表在 `deploy/build.json`，是仓库里的文件：把插件的目录名（`packages/` 下，如 `forge-plugin-notice`，写完整包名也认）写进 `build.desktopExtensions`，它才随包。这个改动随同一个 PR 评审，不进 Secret，也不用等管理员操作。

不要为它另开仓库变量、命令行参数或构建作业，仓库检查会拒绝。草稿上不会出现插件 tarball，终检会拒绝任何插件 tarball 资产，这一处不用管。

### 5. 员工看得到的部分

- `locale/zh.json` 与 `locale/en.json` 写 `meta.title`、`description`、`detail`，两种语言的键结构一致。
- `meta.detail` 指向随包的 `docs/DETAIL.zh.md` 与 `docs/DETAIL.md`，不能指向 README。首行是 `# <meta.title>`，不能有越出包目录的相对链接。内容按[插件规范 P10](../../../docs/engineering/dsh-plugin-conventions.md#310-p10-插件详情页简洁且面向用户)写三段，读者是员工。
- `icon.svg` 与登记的品牌资产逐字节一致，规则见[品牌设计](../../../docs/design/plugins/forge-brand.md)。
- 这两处由 [plugin-display-metadata](../../../tests/plugin-display-metadata.test.mjs)与 [brand-assets-closure](../../../tests/brand-assets-closure.test.mjs)两个用例守着。

做完这些，插件只是可以进包。这次出包带不带它，由 `deploy/build.json` 的 `build.desktopExtensions` 决定：列进去才随包，改动随代码评审。

## 怎么放：把值放到该放的地方

插件需要内网地址、令牌这类由 CI 给出的值时才做这一节。值只有一个去处：GitHub 环境 `release-bundle` 的 Secret `HELUO_RELEASE_CONFIG`，每次出包都从它取值。

### 开发者：声明要哪些键

键只在 [enterprise-config.mjs](../../../services/forge-desktop/enterprise-config.mjs) 声明一次，放在插件自己的命名空间下，每个键写 `description`，管理员照它录入。键没有别的名字：`keys` 里的属性名就是它在段里的路径，前面加上部分与段名，就是它在文档里的完整路径。命名空间在发布配置文档的 `plugin` 部分里占一段：下面这个键在文档里是 `plugin.notice.apiBaseUrl`。这一段就是插件的配置：出包时去掉各分组里的 `secrets`，原样写进员工包的统一配置文件，文档里写什么名字，插件配置里就叫什么。命名空间可以写一句 `description`，说明这一段是什么。

```js
notice: {
  owner: '@heluo/forge-plugin-notice',
  under: 'plugin',
  description: '服务公告：在设置页查看企业发布的当前公告',
  keys: {
    apiBaseUrl: {
      sensitivity: 'private', kind: 'url', required: false,
      description: '公告服务的根地址，如 https://notice.corp.example；deploy/build.json 的 build.desktopExtensions 列有 forge-plugin-notice 时必填',
    },
  },
},
```

- 新命名空间要同时登记进 [release-config.mjs](../../../scripts/lib/release-config.mjs) 的 `NAMESPACE_ORDER`，否则声明加载失败。这个次序就是清单与文档里各段的次序。
- 新命名空间写 `under: 'plugin'`：插件的段都在文档的 `plugin` 部分，通用的取值才放 `common`。段名缺省就是命名空间名，也就是插件的角色名。命名空间名只能写小驼峰，角色名带连字符时（如 `skills-manager`）给命名空间另写 `section: '<角色名>'`。取值落在与路径同名的配置字段上；落点不是键自己的路径时才给键写 `field`（仓库里只有两个网络判定入口用到，它们落在统一配置文件的 `install.networkZones` 下），插件自己的键用不到它。
- `description` 里提到别的键时写它的名字：文档里的键写它在文档里的路径；提到随包列表时照小原的写法，写 `deploy/build.json 的 build.desktopExtensions`。管理员在 `report` 的清单里读到的就是这一行。
- `required: true` 只表示文档任何时候都必须带这个键，比如 IAM 的认证模式。只在列出插件时才必填的键写 `required: false`，把条件写进 `description`，由出包脚本里那段函数判定（见下一小节）。
- 密钥声明成 `sensitivity: 'secret'`，写 `validate`，不占插件的配置字段。键名放在所属分组的 `secrets` 之下：属于插件整体的写 `secrets.<名字>`，属于某个网络的写 `<网络>.secrets.<名字>`，与它所属的那一组放在一起；`secrets` 只放密钥。引用名不用写，由路径推出：去掉 `secrets`，前面加命名空间并转成小写下划线，`secrets.apiToken` 就是 `notice_api_token`。密钥随员工包的密钥清单交付，由安装器写进凭据库，出包脚本按声明通用处理，不用另写代码。仓库里没有供管理员手工预置密钥的命令。插件的配置里不能有一个叫 `secrets` 的字段要从文档里取：这个名字留给了密钥。
- 地址或令牌分网络时（两个网络都装、各有各的取值），在插件自己的配置里按网络分组，键写成 `dev.apiBaseUrl`、`office.apiBaseUrl`：文档里就是 `plugin.notice.dev.apiBaseUrl` 与 `plugin.notice.office.apiBaseUrl`，两边名字相同，不设映射。网络名用 `dev` 与 `office`，与网络判定入口、扩展的区域同名。扩展不限定时两个网络的取值都随包交付，插件运行时按 `network.zone` 选；`deploy/build.json` 用区域键限定了网络，就只交付那些网络的取值，区域外的键在出包时不交付，必填的键也只算区域内的网络。小原的声明就是这样：`plugin.xiaoyuan.dev.apiBaseUrl` 与 `plugin.xiaoyuan.office.apiBaseUrl`。分网络的令牌各放在那个网络的 `secrets` 里，如小原的 `plugin.xiaoyuan.dev.secrets.pulsarToken` 与 `plugin.xiaoyuan.office.secrets.pulsarToken`。
- 「列出这个扩展时某些键必须给出」的判定要自己写，目前只有[小原插件](../../../packages/forge-plugin-xiaoyuan/package.json)（`@heluo/forge-plugin-xiaoyuan`）一份可参照，它的 `xiaoyuanConfigOf` 连区域一起算：区域含哪个网络，哪个网络的键才必填。
- 改完声明运行 `node scripts/env-contract.mjs report` 核对清单，再运行 `node scripts/env-contract.mjs schema > docs/contracts/release-config.schema.json` 重新生成入库的 JSON Schema，否则用例失败。工作流与守卫都不用改：它们只认声明。

### 开发者：让出包脚本把这一段交给插件的校验器

在 [build-employee-package.mjs](../../../scripts/build-employee-package.mjs) 里加一段：用 `releaseSectionOf(record, 'notice')` 把这一段原样取出来（取出来的段没有 `secrets`），交给插件自己的校验器核对，再交给 `composeEnterpriseConfig`。不按键拼装。照同一文件里的 `xiaoyuanConfigOf` 写，例子里有一份写全的。报错里写键的路径：出包脚本收到的键记录与管理员写的文档用的是同一个名字，管理员与开发者看到的就是 `plugin.notice.apiBaseUrl`，这段里不用转换。涉及随包列表的报错用 `buildConfigKey('desktopExtensions')`，点名的是开发者在 `deploy/build.json` 里写的那一处。没列出这个插件时，交给这段的键记录已经按列表裁剪过，里面没有它的键，函数直接返回 `null`。

### 管理员：填值并保存

1. `node scripts/env-contract.mjs template > <仓库外的文件>` 得到分两部分的骨架，在 `plugin` 部分这个插件的段里对照 `report` 填写，文件权限设为 `0600`。整份文档长什么样，看入库的 JSON Schema [release-config.schema.json](../../../docs/contracts/release-config.schema.json)：用 `node scripts/env-contract.mjs schema` 把它写到文档旁边，在文档第一行写 `"$schema": "./release-config.schema.json"`，编辑器即补全键名并标出写错的键。
2. 必填的键填齐。随不随包、在哪些网络装不在文档里：那是仓库 `deploy/build.json` 的 `build.desktopExtensions` 与 `build.extensionZones.<插件目录名>`，由开发者随代码改；文档里写这两处会被拒绝，并指向该文件。
3. `node scripts/env-contract.mjs validate <文件>` 输出 `none refused`。它读所在检出的 `deploy/build.json`，用的就是出包的规则，下表的情况在这一步就会报出来，报的是文档里的路径。它只按所在检出的这一份判定，没有指定另一份的选项。
4. `gh secret set HELUO_RELEASE_CONFIG --env release-bundle -R <仓库> < <文件>`，并把文档副本留在仓库之外。步骤的正文见[配置规范 §5.1](../../../docs/engineering/env-and-private-config-conventions.md#51-github-环境)。

限定网络靠两处配合。`deploy/build.json` 的 `build.extensionZones.<插件目录名>` 说明这个插件只在哪些网络装。文档里的网络判定入口 `common.networkZones.dev` 与 `common.networkZones.office` 是开发网、办公网各一个内网入口，安装器各探测一次，按应答的一方判定终端在哪个网络。写了区域，文档里就必须两个入口都填。

| 写成 | 结果 |
|---|---|
| `deploy/build.json` 没有列出这个插件 | 不随包；文档里它的键不交付、不报错，步骤摘要列出这些键 |
| 列了，必填的键没填 | `CONFIG_INVALID`，点名 `deploy/build.json: build.desktopExtensions` 与缺的路径 |
| `deploy/build.json` 里的名字不是登记表里的插件目录名（`role` 短名也不认），或区域不是 `dev`、`office` 的组合 | `CONFIG_INVALID`，点名文件与键 |
| 写了区域，文档里却没有两个网络判定入口 | `DESKTOP_CONFIG_INVALID`，点名区域 |
| 文档里写了 `common.build.desktopExtensions` 或 `common.build.extensionZones.<插件目录名>` | `CONFIG_INVALID`，指向 `deploy/build.json` |
| 文档里写了声明里没有的部分、段或路径，或仍按旧的写法（平铺的键名，或把段直接放在顶层） | `CONFIG_UNKNOWN_KEY`，点名写错的部分、段或路径 |
| 把令牌写在 `secrets` 之外，如直接写在网络的分组里 | `CONFIG_UNKNOWN_KEY`，点名写错的路径 |

- Secret 保存后读不回。保存前把文档副本留在仓库外，以后在副本上改。
- 令牌只能放在这里随包交付，包里没有的引用在终端上无处补写。令牌写在所属分组的 `secrets` 里，与它所属的那一组放在一起；写在别处是未知路径。

## 怎么取：插件运行时怎么拿到值

值从 CI 到插件经过四步，前三步不用插件操心：

| 步骤 | 谁做 | 发生了什么 |
|---|---|---|
| 1 | CI 出包 | 地址写进员工包的 `enterprise-config.json`；令牌加密后放进密钥清单 |
| 2 | 安装器 | 把配置文件复制到 profile 目录；把令牌解密后写进系统凭据库 |
| 3 | 企业底座 | 启动时读配置文件，把每个插件那一段原样公布出来 |
| 4 | 插件 | 从企业底座公布的对象上读自己那一段；令牌从凭据库读 |

第 4 步的代码参照小原插件：读地址在 [src/index.mjs](../../../packages/forge-plugin-xiaoyuan/src/index.mjs)，按网络选地址在 [src/service.mjs](../../../packages/forge-plugin-xiaoyuan/src/service.mjs)，取令牌在 [src/connection-settings.mjs](../../../packages/forge-plugin-xiaoyuan/src/connection-settings.mjs)。地址这样取：

```js
export const inject = ['credentials', 'forgeEnterpriseBase']; // 用到别的服务再加

export async function apply(ctx, hostConfig = {}) {
  const base = ctx.forgeEnterpriseBase;            // 企业底座公布的对象
  const row = ctx.fiber?.rawConfig ?? hostConfig;   // 这一行的原始配置，优先级更高
  const config = validate(merge(base?.notice ?? {}, row)).value;
  const zone = ctx.get('forgeEnterpriseBase')?.network?.zone; // 'dev'、'office'，未判定时为 null
}
```

`merge` 与 `validate` 是插件自己配置模块里的函数，小原的在 [src/config.mjs](../../../packages/forge-plugin-xiaoyuan/src/config.mjs)，叫 `mergeConfig` 与 `validateConfig`。`hostConfig` 是宿主调 `apply` 时传入的这一行配置。

- 命名空间缺失时按未配置处理，不回落到别的来源。
- 覆盖层优先取 `ctx.fiber?.rawConfig`。宿主传入的 `hostConfig` 已经按插件声明的配置格式填过默认值，行里没写的字段在里面是默认值，拿它当覆盖层会把文件里的值逐个盖成默认值。
- 地址分网络时两个都随包（声明时每个网络一个键，见「怎么放」），运行时按 `network.zone` 选。读取次序的正文见[机制文档 §7.2](../../../docs/architecture/enterprise-config.md#72-底座对象与读取次序)。

令牌这样取，用到的那一刻才读，不在启动时读入后一直沿用：

```js
const token = (await ctx.credentials.resolve('notice_api_token'))?.value;
```

引用名是固定的，由密钥在文档里的路径推出：命名空间，加它去掉 `secrets` 后的名字，转成小写下划线。`plugin.notice.secrets.apiToken` 的引用名是 `notice_api_token`。

**三条不能做的事**：不读环境变量，不自己读配置文件，不在运行时导入声明文件。取值只在出包时由出包脚本读；配置文件由 IAM 与企业底座读，底座读完把各插件那一段公布出来；声明文件只有出包与录入的脚本在用。插件绕过它们自己去找值，值的来源就说不清了。

**开发调试时没有员工包**：开发 profile 没有底座公布的命名空间，把地址直接写在插件自己那一行，走的是同一段读取代码的覆盖层。令牌用合成值，写法见例子「开发时没有员工包」一节。

## 员工怎么用

安装带这个插件的员工包或桌面安装包，在 DSH「设置 → 插件」里按 `meta.title` 找到它，读详情页，再开启。

## 验证

1. 包内测试：`pnpm --filter <包名> test`。涉及聊天工具或随包 `SKILL.md` 时，本地用 `node scripts/check-resident-context.mjs --pkg <包目录名>` 快速核对单包，提交前跑全量 `pnpm run check:context`。
2. 声明与出包：改了声明先运行 `node scripts/env-contract.mjs report` 与 `node scripts/env-contract.mjs schema > docs/contracts/release-config.schema.json`，再运行 `node --test tests/env-contract.test.mjs tests/build-employee-package.test.mjs`。
3. 需要在真实宿主上看装载与就绪时，把包加进 [隔离宿主用例的包列表](../../../tests/support/forge-enterprise-host.mjs)，跑 `tests/forge-enterprise-host.test.mjs`。
4. 全量：`pnpm check`。涉及随包运行时、首启或系统交互时，再按 [verify-app-regressions](../verify-app-regressions/SKILL.md)补对应平台的实测。
5. 文档：模块验证记录放 `docs/design/verification/`，在设计索引 §2.2 加一行，同步文档清单与[仓库结构设计](../../../docs/engineering/repository-structure-design.md)里的包表。

## 提交与 PR

走 [prepare-forge-pr](../prepare-forge-pr/SKILL.md)。随发布交付的包都取 tag 版本，不用手工改版本号。用户可感知的新增插件与行为变更按 [changelog-entry](../changelog-entry/SKILL.md) 写 `changelog.d/` 碎片，本地 `pnpm check` 已做主路径预检。

## 最容易漏的六处

- 出包用例断言的是整张登记表，加了一行没同步用例，用例就失败。
- 测试夹具里没加包目录名，出包用例找不到源码。
- 密钥还按「留空、让管理员在各终端预置」来设计。现在密钥只能随包交付，包里没有的引用在终端上无处补写。
- 登记了却没把插件目录名写进 `deploy/build.json`，插件不随包；或者让管理员在文档里写 `common.build.desktopExtensions`，暂存步骤会拒绝并指向该文件。
- 注册聊天工具的新插件未导出 `./resident-context`、未补 `test/resident-context.test.mjs` 或未在 `config/resident-context-budget.json` 登记 `packageBudgets`，会在 `check:static` 的 `check-resident-context.mjs` 阶段直接被拦截。
- 带浏览器 UI 的新插件未在 [ui-registry.mjs](../../../scripts/lib/ui-registry.mjs) 登记槽位/样式前缀、误将 `@heluo/forge-ui` 写进运行时 `dependencies`/`peerDependencies`，或漏配 `checkGeneratedArtifacts` 与 `@heluo/forge-ui/testing` 8 项守卫，会在 `tests/ui-registry.test.mjs`、依赖规则检查或 UI 设计门禁阶段直接失败。
