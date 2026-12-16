# 例子：接入服务公告插件

这是一个假想的例子，用来说明 [SKILL.md](../SKILL.md) 的每一步落到哪些文件上。`@heluo/forge-plugin-notice` 在仓库里并不存在，地址、令牌和界面文字都是占位，代码是示意而不是可直接运行的成品。做法以仓库当前的代码和规范为准。

## 这个插件

`@heluo/forge-plugin-notice` 从内网的公告服务取当前公告，显示在自己的设置页。三个条件决定了它要做什么：

- 服务地址 `https://notice.corp.example` 由 CI 给出，属于内网地址。
- 服务要用访问令牌，令牌是密钥，只能随员工包交付。
- 公告服务只在办公网可达，插件只在办公网的终端上装。

| 谁 | 做什么 | 看哪一节 |
|---|---|---|
| 开发者 | 设计登记；建包；在登记表加一行并同步两处测试；在 `deploy/build.json` 列出它；声明两个键；写读取代码；验证后提 PR | 怎么接、怎么放、怎么取 |
| 管理员 | 把它的两个键写进发布配置文档，重新保存 Secret | 怎么放 |
| 员工 | 安装后在「设置 → 插件」里开启 | 员工怎么用 |

## 怎么接（开发者做）

目标：让这个插件有资格进员工包。

### 1. 设计登记

1. 用 `docs/templates/design-template.md` 写 `docs/design/plugins/forge-notice.md`，并在 `.dsh-version` 指定的 DSH 版本上核验真实接口。
2. 在 `docs/design/README.md` §2「安装包设计」的表里加一行，形如「`@heluo/forge-plugin-notice`｜Host + Client 插件（服务公告）｜指向详细设计」。
3. 对照同一文档 §5 的五条完成判据，全部满足才建 `package.json`。

### 2. 包的骨架

```text
packages/forge-plugin-notice/
├── package.json
├── cordis.patch.yml
├── README.md
├── icon.svg
├── client.js
├── locale/zh.json
├── locale/en.json
├── docs/DETAIL.zh.md
├── docs/DETAIL.md
├── src/
└── test/
```

`package.json`，照 `packages/forge-plugin-experts/package.json`：

```json
{
  "name": "@heluo/forge-plugin-notice",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "icon": "./icon.svg",
  "description": "服务公告插件",
  "engines": { "dsh": ">=0.2.2-rc.5" },
  "scripts": { "test": "node --test" },
  "main": "./src/index.mjs",
  "exports": {
    ".": "./src/index.mjs",
    "./package.json": "./package.json",
    "./client": "./client.js",
    "./locale/*.json": "./locale/*.json",
    "./icon": "./icon.svg"
  },
  "files": ["src", "client.js", "locale", "icon.svg", "cordis.patch.yml", "README.md", "docs"],
  "peerDependencies": {
    "@heluo/forge-enterprise-bundle": "workspace:*",
    "react": ">=18"
  },
  "peerDependenciesMeta": { "react": { "optional": true } },
  "dsh": {
    "client": { "platform": "web", "immediately": true, "inject": [] },
    "bundle": { "patch": "./cordis.patch.yml" }
  }
}
```

`cordis.patch.yml`。钉的是仓库里企业底座当前的版本号，出包时构建按 tag 版本改写：

```yaml
# 本层由已选中的企业底座约束，底座服务不可用时不加载子行。
- insert:
    - id: heluo-notice-gate
      name: cordis:group
      group: true
      inject: { forgeEnterpriseBase: true, 'forgeEnterpriseBase@0.1.0': true }
      config:
        - id: forge-notice
          name: '@heluo/forge-plugin-notice'
          config:
            enabled: false
```

README 写明 `状态：可用`、能力边界与未验项。`test/package-shape.test.mjs` 照 `packages/forge-plugin-experts/test/package-shape.test.mjs` 写。

### 3. 在登记表加一行

只在办公网装，所以 `zoneKey: true`。在 `services/forge-desktop/enterprise-config.mjs` 的 `DESKTOP_EXTENSIONS` 加一行（两个网络都装的插件写 `zoneKey: false`，后面就不写区域和网络判定入口）：

```js
Object.freeze({ role: 'notice', package: '@heluo/forge-plugin-notice', zoneKey: true }),
```

同步两处测试：

- `tests/build-employee-package.test.mjs` 的第一条用例断言整张登记表，加上这一行。
- `tests/support/employee-package-fixture.mjs` 的 `copyExtensionSources` 里加上 `forge-plugin-notice`。

插件没有原生库，出包脚本和桌面暂存脚本都不用改。

再在仓库的 `deploy/build.json` 里把它列进随包范围。列表写的是插件在 `packages/` 下的目录名（写完整包名也认），不是登记表里的短名。它只在办公网装，区域写 `office`：

```json
{
  "build": {
    "desktopExtensions": "forge-engineering-bundle, forge-plugin-skills-manager, forge-plugin-notice",
    "extensionZones": { "forge-plugin-notice": "office" }
  }
}
```

这个文件随 PR 评审，改它不动 Secret。

### 4. 员工看得到的部分

`locale/zh.json`，英文版 `locale/en.json` 键结构一致：

```json
{
  "meta": {
    "title": "服务公告",
    "description": "在设置页查看企业的当前公告。",
    "detail": "docs/DETAIL.zh.md"
  }
}
```

`meta.detail` 指向随包的详情页 `docs/DETAIL.zh.md`，三段，首行与 `meta.title` 一致；英文版 `docs/DETAIL.md` 同理：

```markdown
# 服务公告

在设置页查看企业发布的当前公告。

## 主要功能

- **当前公告**：进入页面即显示，不需要额外操作。

## 使用方式

1. 在「设置 → 插件」里开启「服务公告」。
2. 打开「设置 → 服务公告」查看当前公告。
```

`icon.svg` 与登记的品牌资产逐字节一致。

做完这些，插件只是可以进包。这次出包带不带它，由 `deploy/build.json` 的 `build.desktopExtensions` 决定，随代码评审；上一节已经把 `notice` 列进去了。

## 怎么放

这个插件要两样值：公告服务地址和访问令牌。两者都只有一个去处：GitHub 环境 `release-bundle` 的 Secret `HELUO_RELEASE_CONFIG`，它是一份分 `common` 与 `plugin` 两部分的 JSON 文档，每次出包都从它取值。开发者先说清要哪些键，管理员再填值。

### 开发者：声明两个键

在 `services/forge-desktop/enterprise-config.mjs` 里加命名空间 `notice`，写 `under: 'plugin'`。它在发布配置文档的 `plugin` 部分里占一段，键在 `keys` 里的名字就是它在段里的路径（`plugin.notice.apiBaseUrl`），没有别的名字。令牌是密钥，不占字段：键名放进段里的 `secrets`，文档里是 `plugin.notice.secrets.apiToken`。地址是普通配置，令牌是密钥：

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
    'secrets.apiToken': {
      sensitivity: 'secret', kind: 'text', required: false,
      validate: nonEmptySecret,
      description: '公告服务的访问令牌；随员工包以加密文件交付，安装时按引用 notice_api_token 写入凭据库；deploy/build.json 的 build.desktopExtensions 列有 forge-plugin-notice 时必填',
    },
  },
},
```

同时在 `scripts/lib/release-config.mjs` 的 `NAMESPACE_ORDER` 里加上 `notice`。

两个键都写 `required: false`。`required: true` 的意思是文档任何时候都必须带这个键；这两个只在列出 `forge-plugin-notice` 时才必填，条件写在说明里，由下一小节的函数判定。

令牌不用再写出包代码：密钥由 `deliveredSecretsOf` 按声明通用处理，密钥清单里的条目是 `notice.apiToken`，引用名 `notice_api_token` 由路径推出，不用写。这一段去掉 `secrets` 后原样进统一配置文件，进之前先过插件自己的校验器，见下一小节。改完运行 `node scripts/env-contract.mjs report`，清单里应当出现 `plugin.notice` 段的 `plugin.notice.apiBaseUrl` 与 `plugin.notice.secrets.apiToken`，以及 `common.build.extensionZones.forge-plugin-notice`，它标为不进文档，取值在 `deploy/build.json`。再运行 `node scripts/env-contract.mjs schema > docs/contracts/release-config.schema.json`，入库的 JSON Schema 里就多出 `notice` 一段。

### 开发者：让出包脚本把这一段交给插件的校验器

在 `scripts/build-employee-package.mjs` 里加一段。文档里 `plugin.notice` 这一段就是插件的配置：出包脚本用 `releaseSectionOf` 原样把它取出来，不按键拼，取出来的段没有令牌（令牌由密钥清单交付）。这一段只做两件事：判定「列出即必填」，把段交给插件自己的校验器。下面按同一文件里 `xiaoyuanConfigOf` 的形状写全。`lists`、`record`、`secrets`、`fail` 是出包脚本里已有的名字：`record` 是键记录，每个键在它的路径上。`NOTICE_KEYS` 是脚本里照小原的 `XIAOYUAN_KEYS` 列出的键表，写法是 `DECLARED_RELEASE_KEYS.filter(({ namespace }) => namespace === 'notice')`；`validateNoticeEnterprise` 来自插件自己的配置模块，小原的是 `validateEnterpriseConfig`，出包脚本以 `validateXiaoyuanEnterprise` 的名字引入它：

```js
export function noticeConfigOf(record = {}, { listed = false, secrets = [] } = {}) {
  // 没列出 notice：交给这里的键记录已经按随包列表裁剪过，里面没有它的键，直接返回。
  if (!listed) return null;
  const handed = Array.isArray(secrets) ? secrets : [];
  // 键是否给出：地址看键的取值，令牌看密钥清单里有没有交给它的那一条。
  const given = ({ path, field }) => (typeof record[path] === 'string' && record[path].trim() !== '')
    || handed.some((secret) => secret?.namespace === 'notice' && secret?.field === field);
  // 列出了 notice：两个键必须齐全，缺哪个点哪个。
  const missing = NOTICE_KEYS.filter((entry) => !given(entry)).map(({ path }) => path);
  if (missing.length > 0) {
    fail('CONFIG_INVALID', `${buildConfigKey('desktopExtensions')} lists forge-plugin-notice, so its two keys are required; not set: ${missing.join(', ')}`);
  }
  // 这一段原样取出来：地址在，令牌不在；交给插件自己的校验器。
  const section = releaseSectionOf(record, 'notice');
  const checked = validateNoticeEnterprise(section);
  if (checked.issues) fail('CONFIG_INVALID', `invalid Notice configuration: ${checked.issues.map(({ path }) => path.join('.')).join(', ')}`);
  return checked.value;
}
```

调用处与 `xiaoyuanConfigOf` 相邻，形如 `noticeConfigOf(record, { listed: lists('@heluo/forge-plugin-notice'), secrets })`（`lists` 比对完整包名）。`buildConfigKey` 来自 `scripts/lib/release-config.mjs`，把键在 `build` 段里的路径写成 `deploy/build.json: build.desktopExtensions`，随包列表的报错都用它。最后在 `composeEnterpriseConfig` 的 `config` 里加上 `notice` 一段。

键只有一个名字：出包脚本收到的键记录、管理员写的文档与本地演练的文件用的都是文档里的路径，所以这段的报错不用转换，管理员与开发者看到的就是 `deploy/build.json: build.desktopExtensions lists forge-plugin-notice, so its two keys are required; not set: plugin.notice.apiBaseUrl`。没列出 `notice` 时，文档里留着它的键不报错，只是不交付，步骤摘要按路径列出。本地演练在开发机上跑同一个脚本，用 `--config <文件>` 读每行 `路径=取值` 的文件，或以 `--config-json <文件>`、`--config-from-env` 读一份文档，报错相同，见[配置规范 §5.3](../../../../docs/engineering/env-and-private-config-conventions.md#53-本机配置文件)。

### 管理员：填值并保存

1. 没有现成的文档时，`node scripts/env-contract.mjs template > <仓库外的文件>` 得到分两部分的骨架；已经有文档，就在仓库外的那份副本上改。文件权限设为 `0600`。用 `node scripts/env-contract.mjs schema > release-config.schema.json` 把 JSON Schema 写到文档旁边，在文档第一行写 `"$schema": "./release-config.schema.json"`：编辑器由此补全键名，并标出写错的键。
2. 在 `plugin.notice` 段填上它的两个键。随包与网络不在这里：那是仓库 `deploy/build.json` 的 `build` 段，上一节已经写好，随 PR 评审。文档里原有的其他部分与段照旧，这里只列这个例子用到的：

   ```json
   {
     "common": { "networkZones": { "dev": "http://devops.corp.example", "office": "http://devopsbg.corp.example" } },
     "plugin": { "notice": { "apiBaseUrl": "https://notice.corp.example", "secrets": { "apiToken": "<仓库外填写>" } } }
   }
   ```

   与网络有关的是两处，作用不同。`deploy/build.json` 的 `build.extensionZones.forge-plugin-notice` 是这个插件的区域，说明它只在办公网装。文档里的 `common.networkZones.dev` 与 `common.networkZones.office` 是网络判定入口，开发网、办公网各一个，安装器各探测一次，按应答的一方判定终端在哪个网络。写了区域，文档里就必须两个入口都填。

3. `node scripts/env-contract.mjs validate <文件>`，确认输出 `none refused`。它读所在检出的 `deploy/build.json`，用的就是出包的规则，下表的写错在这一步就会报出来，报的是文档里的路径。
4. `gh secret set HELUO_RELEASE_CONFIG --env release-bundle -R <仓库> < <文件>`。Secret 保存后读不回，文档副本继续留在仓库之外。
5. 下一次出包时生效。核对员工包清单 `employee-manifest.json` 的 `packages` 里有 `notice` 一行。

| 写成 | 结果 |
|---|---|
| `deploy/build.json` 没有列出 `forge-plugin-notice` | 不随包；文档里它的地址或令牌不交付、不报错，步骤摘要列出这些键 |
| 列出 `forge-plugin-notice`，地址或令牌没填 | `CONFIG_INVALID`，点名 `deploy/build.json: build.desktopExtensions` 与缺的路径 |
| 写成登记表里的短名 `notice` | `CONFIG_INVALID`，点名文件与键，并列出可以写的插件目录名 |
| 写了 `build.extensionZones.forge-plugin-notice`，文档里却没有两个网络判定入口 | `DESKTOP_CONFIG_INVALID`，点名区域 |
| 文档里写了 `common.build.desktopExtensions` 或 `common.build.extensionZones.forge-plugin-notice` | `CONFIG_INVALID`，指向 `deploy/build.json` |
| 写了声明里没有的部分、段或路径，或仍按旧的写法（平铺的键名，或把段直接放在顶层） | `CONFIG_UNKNOWN_KEY`，点名写错的部分、段或路径 |
| 把令牌写在 `secrets` 之外，如直接写 `plugin.notice.apiToken` | `CONFIG_UNKNOWN_KEY`，点名写错的路径 |

## 怎么取（插件运行时）

值从 CI 到插件经过四步，前三步不用插件操心，见 [SKILL.md](../SKILL.md)「怎么取」。插件只做两件事：读地址，取令牌。

### 读地址

```js
export const inject = ['credentials', 'forgeEnterpriseBase'];

export async function apply(ctx, hostConfig = {}) {
  const base = ctx.forgeEnterpriseBase;
  const row = ctx.fiber?.rawConfig ?? hostConfig;
  const config = validateConfig(mergeConfig(base?.notice ?? {}, row)).value;
  // config.apiBaseUrl 就是 https://notice.corp.example
  // 装配、注册设置页路由……
}
```

`mergeConfig` 与 `validateConfig` 是插件自己配置模块里的函数；`hostConfig` 是宿主调 `apply` 时传入的这一行配置。

这个插件只在办公网装，不用按网络选地址。地址分网络时（两个网络都装、各有各的地址），在插件自己的配置里按网络分组，键写成 `dev.apiBaseUrl`、`office.apiBaseUrl`，文档里就是 `plugin.notice.dev.apiBaseUrl` 与 `plugin.notice.office.apiBaseUrl`，两边名字相同。分网络的令牌各放在那个网络的 `secrets` 里，声明写 `dev.secrets.apiToken` 与 `office.secrets.apiToken`，文档里是 `plugin.notice.dev.secrets.apiToken` 与 `plugin.notice.office.secrets.apiToken`，引用名是 `notice_dev_api_token` 与 `notice_office_api_token`。扩展不限定时两个网络的取值都随包交付，运行时用 `ctx.get('forgeEnterpriseBase')?.network?.zone` 选，限定了网络就只交付区域内的，说明见 [SKILL.md](../SKILL.md)「怎么取」，现成的例子是小原插件 `packages/forge-plugin-xiaoyuan`。

### 取令牌

取公告时才读：

```js
const token = (await ctx.credentials.resolve('notice_api_token'))?.value;
if (typeof token !== 'string' || token.trim() === '') throw new NoticeError('NOTICE_CREDENTIALS_UNAVAILABLE');
```

引用名 `notice_api_token` 由密钥在文档里的路径推出：命名空间 `notice`，加 `secrets.apiToken` 去掉 `secrets` 后的名字转成小写下划线。声明里不用写，插件按这个名字读。

### 开发时没有员工包

开发 profile 没有底座公布的命名空间，连接信息直接写在插件自己那一行，走的是同一段读取代码的覆盖层：

```yaml
- id: forge-notice
  name: '@heluo/forge-plugin-notice'
  config:
    enabled: true
    apiBaseUrl: https://notice.corp.example
```

令牌用合成值。装有企业底座的 profile 用底座的凭据库，开发调试时在插件代码里用 `ctx.credentials.set('notice_api_token', 令牌)` 写入；用 DSH 默认本地凭据服务的 profile 把它写在仓库外的 `$DSH_HOME/.env`，每行一个引用名和令牌。令牌不写进行里。

## 员工怎么用

1. 在办公网的机器上安装员工包或桌面安装包。开发网的机器上安装器不装这个扩展。
2. 打开 DSH「设置 → 插件」，找到「服务公告」，读详情页，开启。
3. 打开「设置 → 服务公告」查看当前公告。

## 验证

```sh
pnpm --filter @heluo/forge-plugin-notice test
node scripts/env-contract.mjs report
node scripts/env-contract.mjs schema > docs/contracts/release-config.schema.json
node --test tests/env-contract.test.mjs tests/build-employee-package.test.mjs
pnpm check
```

## 提交与 PR

按 `.agents/skills/prepare-forge-pr/SKILL.md` 走。
