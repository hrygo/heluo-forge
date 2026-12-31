# 例子：接入服务公告插件

假想示例，用以演示 [SKILL.md](../SKILL.md) 每一步的落点。`@heluo/forge-plugin-notice` 在仓库中不存在，地址与令牌均为占位；假设条件：地址 `https://notice.corp.example` 由 CI 下发、访问令牌仅随包交付、仅在办公网（`office`）安装。

## 1. 设计与包骨架

1. 用 `docs/templates/design-template.md` 写 `docs/design/plugins/forge-notice.md`，核验 `.dsh-version` 宿主接口，在 `docs/design/README.md` §2 登记并满足 §5 完成判据。
2. 建包目录（参照 `packages/forge-plugin-experts`）：

```text
packages/forge-plugin-notice/
├── package.json  cordis.patch.yml  README.md  icon.svg  client.js
├── locale/{zh,en}.json
├── docs/{DETAIL.zh.md,DETAIL.md}
└── {src,test}/
```

`package.json`：

```json
{
  "name": "@heluo/forge-plugin-notice",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "icon": "./icon.svg",
  "description": "服务公告插件",
  "engines": { "dsh": ">=<对齐 .dsh-version 主次线>" },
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

`cordis.patch.yml`（钉仓库内底座当前版本，出包按 tag 重写）：

```yaml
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

`locale/zh.json` 与 `docs/DETAIL.zh.md`（英文对称，三段且首行匹配 `meta.title`）：

```json
{
  "meta": {
    "title": "服务公告",
    "description": "在设置页查看企业的当前公告。",
    "detail": "docs/DETAIL.zh.md"
  }
}
```

```markdown
# 服务公告

在设置页查看企业发布的当前公告。

## 主要功能

- **当前公告**：进入页面即显示，不需要额外操作。

## 使用方式

1. 在「设置 → 插件」里开启「服务公告」。
2. 打开「设置 → 服务公告」查看当前公告。
```

## 2. 登记表与 `deploy/build.json`

在 `services/forge-desktop/enterprise-config.mjs` 的 `DESKTOP_EXTENSIONS` 添加（双网均装用 `zoneKey: false`）：

```js
Object.freeze({ role: 'notice', package: '@heluo/forge-plugin-notice', zoneKey: true }),
```

同步 `scripts/lib/forge-dependency-rules.mjs`、`tests/forge-enterprise-dependencies.test.mjs`、`scripts/lib/ui-registry.mjs`（含唯一槽位 `order`、图标与 `cssPrefixes`）、`docs/assets/branding/cyber-long/manifest.json`（图标逐字节登记）、`tests/build-employee-package.test.mjs` 整表断言与 `tests/support/employee-package-fixture.mjs` 的 `copyExtensionSources`，再在 `deploy/build.json` 写入插件目录名与区域（默认关闭的插件必须同步列入 `build.disabledExtensions`，否则安装后默认激活并计入活跃 FinOps 预算）：

```json
{
  "build": {
    "desktopExtensions": "forge-engineering-bundle, forge-plugin-skills-manager, forge-plugin-notice",
    "disabledExtensions": "forge-plugin-notice",
    "extensionZones": { "forge-plugin-notice": "office" }
  }
}
```

## 3. 配置键声明与出包校验

在 `services/forge-desktop/enterprise-config.mjs` 新增命名空间，并把 `'notice'` 加入 `scripts/lib/release-config.mjs` 的 `NAMESPACE_ORDER`：

```js
notice: {
  owner: '@heluo/forge-plugin-notice',
  under: 'plugin',
  description: '服务公告：在设置页查看企业发布的当前公告',
  keys: {
    apiBaseUrl: {
      sensitivity: 'private', kind: 'url', required: false,
      description: '公告服务根地址；deploy/build.json 列有 forge-plugin-notice 时必填',
    },
    'secrets.apiToken': {
      sensitivity: 'secret', kind: 'text', required: false,
      validate: nonEmptySecret,
      description: '公告服务访问令牌；按引用 notice_api_token 写入凭据库；列有 forge-plugin-notice 时必填',
    },
  },
},
```

在 `scripts/build-employee-package.mjs` 中参照 `xiaoyuanConfigOf` 新增校验并挂到 `composeEnterpriseConfig`（`NOTICE_KEYS = DECLARED_RELEASE_KEYS.filter(({ namespace }) => namespace === 'notice')`）：

```js
export function noticeConfigOf(record = {}, { listed = false, secrets = [] } = {}) {
  if (!listed) return null;
  const handed = Array.isArray(secrets) ? secrets : [];
  const given = ({ path, field }) => (typeof record[path] === 'string' && record[path].trim() !== '')
    || handed.some((secret) => secret?.namespace === 'notice' && secret?.field === field);
  const missing = NOTICE_KEYS.filter((entry) => !given(entry)).map(({ path }) => path);
  if (missing.length > 0) {
    fail('CONFIG_INVALID', `${buildConfigKey('desktopExtensions')} lists forge-plugin-notice, so its two keys are required; not set: ${missing.join(', ')}`);
  }
  const checked = validateNoticeEnterprise(releaseSectionOf(record, 'notice'));
  if (checked.issues) fail('CONFIG_INVALID', `invalid Notice configuration: ${checked.issues.map(({ path }) => path.join('.')).join(', ')}`);
  return checked.value;
}
```

管理员配置片段（**须合入 `node scripts/env-contract.mjs template` 生成的完整文档**再跑 `node scripts/env-contract.mjs validate <文件>`，直接校验此片段会因缺 `common.packageSources.*` 等必填键失败；步骤见[配置规范 §5.1](../../../../docs/engineering/env-and-private-config-conventions.md#51-github-环境)）：

```json
{
  "common": { "networkZones": { "dev": "http://devops.corp.example", "office": "http://devopsbg.corp.example" } },
  "plugin": { "notice": { "apiBaseUrl": "https://notice.corp.example", "secrets": { "apiToken": "<仓库外填写>" } } }
}
```

## 4. 运行时读取与开发调试

```js
export const inject = ['credentials', 'forgeEnterpriseBase'];

export async function apply(ctx, hostConfig = {}) {
  const base = ctx.forgeEnterpriseBase;
  const row = ctx.fiber?.rawConfig ?? hostConfig;
  const config = validateConfig(mergeConfig(base?.notice ?? {}, row)).value;
  // 需要发请求时按需读取：
  // const token = (await ctx.credentials.resolve('notice_api_token'))?.value;
  // if (typeof token !== 'string' || token.trim() === '') throw new NoticeError('NOTICE_CREDENTIALS_UNAVAILABLE');
}
```

分网络地址与令牌分别声明 `dev.*`/`office.*` 与 `<net>.secrets.*`（引用名为 `notice_dev_api_token` / `notice_office_api_token`），按 `ctx.get('forgeEnterpriseBase')?.network?.zone` 选择。`validateConfig`/`mergeConfig` 来自插件自建 `src/config.mjs`；复合 UI 插件走 TSX + `@heluo/forge-ui/build` → `lib/client.js`（参考 `packages/forge-plugin-mail/scripts/build.mjs`），不要在 Host `src/` 或打包产物中保留运行期 `@heluo/forge-ui` 导入。无员工包的开发 profile 直接写在行配置（`$DSH_HOME/.env` 仅是 DSH 默认本地凭据服务的存储介质，插件严禁直接读 `process.env`，令牌通过 `ctx.credentials.set` 写入，禁写进 YAML）：

```yaml
- id: forge-notice
  name: '@heluo/forge-plugin-notice'
  config:
    enabled: true
    apiBaseUrl: https://notice.corp.example
```

## 5. 验证命令

```sh
pnpm --filter @heluo/forge-plugin-notice test
node scripts/env-contract.mjs report
node scripts/env-contract.mjs schema > docs/contracts/release-config.schema.json
node --test tests/env-contract.test.mjs tests/build-employee-package.test.mjs
pnpm check
```
