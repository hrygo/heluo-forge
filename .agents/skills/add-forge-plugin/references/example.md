# 例子：接入服务公告插件

这是一个假想的例子，用来说明 [SKILL.md](../SKILL.md) 的每一步落到哪些文件上。`@heluo/forge-plugin-notice` 在仓库里并不存在，地址、令牌和界面文字都是占位，代码是示意而不是可直接运行的成品。做法以仓库当前的代码和规范为准。

## 这个插件

`@heluo/forge-plugin-notice` 从内网的公告服务取当前公告，显示在自己的设置页。三个条件决定了它要做什么：

- 服务地址 `https://notice.corp.example` 由 CI 给出，属于内网地址。
- 服务要用访问令牌，令牌是密钥，只能随员工包交付。
- 公告服务只在办公网可达，插件只在办公网的终端上装。

| 谁 | 做什么 |
|---|---|
| 开发者 | 设计登记；建包；声明两个键；写读取代码；在登记表加一行并同步两处测试；验证后提 PR |
| 管理员 | 把 `notice` 和它的三个键写进发布配置文档，重新保存 Secret |
| 员工 | 安装后在「设置 → 插件」里开启 |

## 开发者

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

README 写明 `状态：可用`、能力边界与未验项。`locale/zh.json` 与 `locale/en.json`：

```json
{
  "meta": {
    "title": "服务公告",
    "description": "在设置页查看企业的当前公告。",
    "detail": "docs/DETAIL.zh.md"
  }
}
```

`docs/DETAIL.zh.md` 三段，英文版同理，首行与 `meta.title` 一致：

```markdown
# 服务公告

在设置页查看企业发布的当前公告。

## 主要功能

- **当前公告**：进入页面即显示，不需要额外操作。

## 使用方式

1. 在「设置 → 插件」里开启「服务公告」。
2. 打开「设置 → 服务公告」查看当前公告。
```

`test/package-shape.test.mjs` 照 `packages/forge-plugin-experts/test/package-shape.test.mjs` 写。

### 3. 配置键

在 `services/forge-desktop/enterprise-config.mjs` 里加命名空间。地址是普通配置，令牌是密钥：

```js
notice: {
  owner: '@heluo/forge-plugin-notice',
  keys: {
    HELUO_NOTICE_API_BASE_URL: {
      field: 'apiBaseUrl', sensitivity: 'private', kind: 'url', required: false,
      description: '公告服务的根地址，如 https://notice.corp.example；HELUO_DESKTOP_EXTENSIONS 列有 notice 时必填',
    },
    HELUO_NOTICE_API_TOKEN: {
      field: 'apiToken', ref: 'notice_api_token', sensitivity: 'secret', kind: 'text', required: false,
      validate: nonEmptySecret,
      description: '公告服务的访问令牌；随员工包以加密文件交付，安装时按引用 notice_api_token 写入凭据库；HELUO_DESKTOP_EXTENSIONS 列有 notice 时必填',
    },
  },
},
```

同时在 `scripts/lib/release-config.mjs` 的 `NAMESPACE_ORDER` 里加上 `notice`，在 `MODULE_OF` 里加上 `notice: 'NOTICE'`。

令牌不用再写出包代码：带 `ref` 的密钥由 `deliveredSecretsFromEnv` 按声明通用处理。地址要在 `scripts/build-employee-package.mjs` 里拼成命名空间。下面按 `xiaoyuanConfigFromEnv` 的形状写全，`NOTICE_KEYS`、`validateNoticeEnterprise` 与 `fail` 是这个假想包里的叫法，真实接入时照小原那份对应的来：

```js
export function noticeConfigFromEnv(inputs = {}, { listed = false, secrets = [] } = {}) {
  const handed = Array.isArray(secrets) ? secrets : [];
  // 键是否给出：地址看键的取值，令牌看密钥清单里有没有交给它的那一条。
  const given = ({ key, field }) => (typeof inputs[key] === 'string' && inputs[key].trim() !== '')
    || handed.some((secret) => secret?.namespace === 'notice' && secret?.field === field);
  if (!listed) {
    // 没列出 notice：它的键一个也不能写。
    const stray = NOTICE_KEYS.find(given);
    if (stray !== undefined) fail('CONFIG_INVALID', `${stray.key} is set, but HELUO_DESKTOP_EXTENSIONS does not list notice`);
    return null;
  }
  // 列出了 notice：两个键必须齐全，缺哪个点哪个。
  const missing = NOTICE_KEYS.filter((entry) => !given(entry)).map(({ key }) => key);
  if (missing.length > 0) {
    fail('CONFIG_INVALID', `HELUO_DESKTOP_EXTENSIONS lists notice, so its two keys are required; not set: ${missing.join(', ')}`);
  }
  // 地址进命名空间并交插件自己的校验器；令牌不进，它已经由密钥清单交付。
  const namespace = { apiBaseUrl: inputs.HELUO_NOTICE_API_BASE_URL.trim() };
  const checked = validateNoticeEnterprise(namespace);
  if (checked.issues) fail('CONFIG_INVALID', `invalid Notice configuration: ${checked.issues.map(({ path }) => path.join('.')).join(', ')}`);
  return checked.value;
}
```

调用处与 `xiaoyuanConfigFromEnv` 相邻，形如 `noticeConfigFromEnv(packageInputs, { listed: lists('notice'), secrets })`。最后在 `composeEnterpriseConfig` 的 `config` 里加上 `notice` 一段。

### 4. Host 读取

```js
export const inject = ['credentials', 'forgeEnterpriseBase'];

export async function apply(ctx, hostConfig = {}) {
  const base = ctx.forgeEnterpriseBase;
  const row = ctx.fiber?.rawConfig ?? hostConfig;
  const config = validateConfig(mergeConfig(base?.notice ?? {}, row)).value;
  // 装配、注册设置页路由……
}
```

取公告时才读令牌：

```js
const token = (await ctx.credentials.resolve('notice_api_token'))?.value;
if (typeof token !== 'string' || token.trim() === '') throw new NoticeError('NOTICE_CREDENTIALS_UNAVAILABLE');
```

### 5. 登记表

只在办公网装，所以 `zoneKey: true`。在 `enterprise-config.mjs` 的 `DESKTOP_EXTENSIONS` 加一行：

```js
Object.freeze({ role: 'notice', package: '@heluo/forge-plugin-notice', zoneKey: true }),
```

同步两处测试：

- `tests/build-employee-package.test.mjs` 的第一条用例断言整张登记表，加上这一行。
- `tests/support/employee-package-fixture.mjs` 的 `copyExtensionSources` 里加上 `forge-plugin-notice`。

插件没有原生库，出包脚本和桌面暂存脚本都不用改。

### 6. 验证

```sh
pnpm --filter @heluo/forge-plugin-notice test
node scripts/env-contract.mjs report
node --test tests/env-contract.test.mjs tests/build-employee-package.test.mjs
pnpm check
```

### 7. 提交与 PR

按 `.agents/skills/prepare-forge-pr/SKILL.md` 走。

## 管理员

发布配置文档里写上这些键，地址与令牌的取值从各自的来源取得：

```json
{
  "HELUO_PUBLIC_LICENSE": "<公开制品声明的许可证标识>",
  "HELUO_DESKTOP_EXTENSIONS": "engineering, skills-manager, notice",
  "HELUO_DESKTOP_EXTENSION_NOTICE_ZONES": "office",
  "HELUO_NETWORK_ZONE_DEV_DOP": "http://devops.corp.example",
  "HELUO_NETWORK_ZONE_OFFICE_DOP": "http://devopsbg.corp.example",
  "HELUO_NOTICE_API_BASE_URL": "https://notice.corp.example",
  "HELUO_NOTICE_API_TOKEN": "<仓库外填写>"
}
```

1. `node scripts/env-contract.mjs validate <文件>`，确认输出 `none refused`。
2. `gh secret set HELUO_RELEASE_CONFIG --env release-bundle -R <仓库> < <文件>`。
3. 把文档副本留在仓库之外。Secret 保存后读不回。
4. 下一次出包时生效。核对员工包清单有 `notice` 一行。

| 文档写成 | 结果 |
|---|---|
| 没有列出 `notice` | 不随包，也没有提示 |
| 列出 `notice` 而两个键不齐，或没列出却写了它的键 | `CONFIG_INVALID`，点名键 |
| 写了 `HELUO_DESKTOP_EXTENSION_NOTICE_ZONES`，却没有两个网络判定入口 | 出包以 `DESKTOP_CONFIG_INVALID` 拒绝 |

## 员工

1. 在办公网的机器上安装员工包或桌面安装包。开发网的机器上安装器不装这个扩展。
2. 打开 DSH「设置 → 插件」，找到「服务公告」，读详情页，开启。
3. 打开「设置 → 服务公告」查看当前公告。

## 开发时没有员工包

开发 profile 没有底座公布的命名空间，连接信息直接写在插件自己那一行，走的是同一段读取代码的覆盖层：

```yaml
- id: forge-notice
  name: '@heluo/forge-plugin-notice'
  config:
    enabled: true
    apiBaseUrl: https://notice.corp.example
```

令牌用合成值。装有企业底座的 profile 用底座的凭据库，开发调试时在插件代码里用 `ctx.credentials.set('notice_api_token', 令牌)` 写入；用 DSH 默认本地凭据服务的 profile 把它写在仓库外的 `$DSH_HOME/.env`，每行一个引用名和令牌。令牌不写进行里。
