# AIHUB 插件与 Skill 上架门禁 CLI 契约

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-CONTRACT-022 |
| 文档名称 | AIHUB 插件与 Skill 上架门禁 CLI 契约 |
| 版本 | V1.1.2 |
| 文档状态 | 评审稿 |
| 密级 | — |
| 编制 | DSH 平台组（代拟） |
| 负责 | 平台组（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-31 |
| 门禁 | 仓内离线单测与脱仓隔离验收（Node 24.22.3）；Node 20.11.0 与 20.20.2 已在 macOS arm64 本机实测，Linux x64、Windows 运行时及 AIHUB 企业制品库与真实流水线联调待验 |

> 编制依据：依据 [AIHUB 插件与 Skill 上架自动化门禁 CLI 详细设计（DESIGN-044）](../design/services/aihub-gate.md)、[插件索引契约（DESIGN-012）](../design/services/market-index.md)、对 `dsh-v0.3.0-rc.2` / `dsh-v0.4.0-rc.1` 上游 `@deepseek-ai/dsh-plugin-market-index` 的只读核对及仓内实现源码编制。本文档为面向 AIHUB 流水线调用方的外部 CLI、JSON 报告、退出码与错误码**唯一真源**。
>
> 关联文档：[AIHUB 门禁详设（DESIGN-044）](../design/services/aihub-gate.md)、[插件索引契约（DESIGN-012）](../design/services/market-index.md)、[企业底座设计（DESIGN-004）](../design/plugins/forge-enterprise.md)、[DSH 插件高阶规范](../engineering/dsh-plugin-conventions.md)、[Nacos 技能契约](nacos-skills.md)。

## 1. 运行前提与交付形态

| 项 | 契约 |
|---|---|
| 目标运行时 | Node.js `>=20.11.0`（零外部运行时依赖，零 `node:child_process`，全程离线无网络请求；`esbuild target: 'node20'` 打包；已在 Node `24.22.3`、`20.11.0` 与 `20.20.2` 实测（macOS arm64），Linux x64 与 Windows 运行时待验） |
| 单文件产物 | `aihub-gate.mjs`（权限 `0755`，附 `SHA256SUMS.txt` 与 `build-manifest.json`） |
| npm CLI 产物 | `@heluo/aihub-gate`（`heluo-aihub-gate-<version>.tgz`，`bin.aihub-gate` 权限 `0755`） |
| 默认底座基线 | 构建期注入 `@heluo/forge-enterprise-bundle` 当前版本与 `engines.dsh`；支持通过 CLI 参数动态覆盖 |

产物下载后校验示例（不使用 `--ignore-missing`）：

```sh
grep '  aihub-gate\.mjs$' SHA256SUMS.txt | sha256sum -c -
```

## 2. CLI 命令与参数

```sh
# 版本与帮助
aihub-gate --version
aihub-gate --help

# 1. 校验 format-1 插件市场索引
aihub-gate index <index.json> \
  --registry-allowlist <url1,url2> \
  [--base <https://aihub.corp.example/plugin-index.json>] \
  [--icon-host-allowlist <host1,host2>] \
  [--homepage-host-allowlist <host1,host2>] \
  [--allow-repository] \
  [--json]

# 2. 校验待上架的企业 Forge 或部门插件包（目录或 .tgz）
aihub-gate plugin <pkg-dir-or-tgz> \
  [--enterprise-version <0.1.0>] \
  [--enterprise-pkg <path-to-package.json-or-tgz>] \
  [--require-enterprise-peer] \
  [--allow-prerelease] \
  [--json]

# 3. 校验待上架的 Skill（目录或 .zip）
aihub-gate skill <skill-dir-or-zip> \
  [--expected-name <skill-name>] \
  [--url-allowlist <host-or-prefix-list>] \
  [--strict-urls] \
  [--security-rules <rules.json>] \
  [--max-body-tokens <4000>] \
  [--max-body-lines <500>] \
  [--json]
```

| 参数 | 适用子命令 | 类型 | 默认值 / 必填 | 契约说明 |
|---|---|---|---|---|
| `--json` | 全部 | boolean | 选填（`false`） | 仅向 `stdout` 输出唯一 JSON 报告；参数或运行错误写 `stderr` |
| `--registry-allowlist <list>` | `index` | 逗号分隔 URL 前缀（可重复） | **必填** | 允许的 `source.registry`（支持 `http://` 与 `https://`，禁凭据/query/fragment；按 `origin` + 尾斜杠路径前缀匹配）。缺失、为空或非法退出码 `2` |
| `--base <url>` | `index` | 绝对 `http://` / `https://` URL | 选填（无默认） | 索引托管基地址；省略时不回退 `file://`，相对或 `http://` 图标会被阻断 |
| `--icon-host-allowlist <list>` | `index` | 逗号分隔裸主机名（可重复） | 选填（无默认） | 允许的外链 `icon`（`https:` 或与 `--base` 严格同源的 `http:`）主机名（精确小写匹配）。未传但含外链 `icon` 时报 `INDEX_ICON_HOST_NOT_ALLOWED`（退出码 `1`）；传空或非法语法退出码 `2` |
| `--homepage-host-allowlist <list>` | `index` | 逗号分隔裸主机名（可重复） | 选填（无默认） | 允许的 `plugins[].homepage`（支持 `http:` / `https:`）主机名；未命中报 `INDEX_HOMEPAGE_HOST_NOT_ALLOWED`（退出码 `1`）；传空或非法语法退出码 `2` |
| `--allow-repository` | `index` | boolean | 选填（`false`） | 放行 `plugins[].repository`（支持 `http:` / `https:`）；默认拒绝以防「发现」页不可达 Git 请求报错 |
| `--enterprise-version <ver>` | `plugin` | exact SemVer | 选填（构建期注入值） | 覆盖期望匹配的 `@heluo/forge-enterprise-bundle` 精确版本；优先级高于 `--enterprise-pkg` |
| `--enterprise-pkg <path>` | `plugin` | 文件路径 | 选填 | 读取底座 `package.json` 或 `.tgz` 提取期望版本与 `engines.dsh` |
| `--require-enterprise-peer` | `plugin` | boolean | 选填（`false`） | 强制非 `@heluo/` 部门插件也须声明精确底座 peer 与 `cordis:group` 组门（`@heluo/forge-*` 独立插件恒为强制） |
| `--allow-prerelease` | `plugin` | boolean | 选填（`false`） | 灰度通道开关：放行插件自身版本与期望底座版本的 prerelease 后缀 |
| `--expected-name <name>` | `skill` | lowercase kebab-case | 选填 | 显式指定期望的 Skill `name`（目录模式下替代目录名；根直放 `.zip` 模式下启用一致性比对） |
| `--url-allowlist <list>` | `skill` | 逗号分隔主机名或 URL 前缀（可重复） | 选填（内置占位域与回环） | 普通下载命令允许的企业地址白名单；裸主机名同时放行 `http` 与 `https` |
| `--strict-urls` | `skill` | boolean | 选填（`false`） | 将 `SEC_UNTRUSTED_DOWNLOAD_URL` 由 `warning` 提升为 `error`；该模式下地址由变量拼出或无法解析同样报 `error` |
| `--security-rules <path>` | `skill` | JSON 文件路径 | 选填 | 叠加外部受控 `{ version: 1, rules: [...] }` 安全规则；读取、Schema 或正则非法时退出码 `2`（fail-closed）；忽略待检归档内的任何内联豁免标记 |
| `--max-body-tokens <n>` | `skill` | 正整数 | 选填（`4000`） | `SKILL.md` 正文加权 token 软预算阈值（`weighted-v1`） |
| `--max-body-lines <n>` | `skill` | 正整数 | 选填（`500`） | `SKILL.md` 正文非空行数软预算阈值 |

- `plugin` 子命令：**发布门禁推荐传入已打包的 `.tgz`**；目录模式要求传入**无 pnpm `node_modules/` 符号链接的打包前干净目录**（不会按 `files`/`.npmignore` 过滤文件，目录内出现 symlink 将按 `PLUGIN_ARCHIVE_INVALID` 拒绝）。
- `skill` 子命令：`.zip` 模式下自动忽略 macOS 访达生成的 `__MACOSX/` 与 `.DS_Store` 元数据条目（仍计入路径穿越、软链与归档体积预算校验）。
- `plugin` 子命令按运行时的类型读取 `dsh.bundle.patch`（一个路径，或按序应用的路径数组），数组里每一个文件都必须随包存在并被校验。需要装配门的插件（`@heluo/forge-*`，或传入 `--require-enterprise-peer`、声明了底座 peer 的部门插件）只能声明 `./cordis.patch.yml` 这一层。
- `plugin` 子命令对补丁层只接受一种能被精确读取的写法。DSH 运行时解析全部 YAML，门禁读不准的写法一律按 `PATCH_YAML_SYNTAX_FORBIDDEN` 拒绝，不做猜测：
  - 顶层是块序列，序列项写成 `- key: value`，`-` 后恰好一个空格，不单独成行；
  - 键是不带引号的普通键，冒号前没有空白；同一映射内不重复；
  - 注释独占一行，行尾不留注释；
  - 标量在同一行闭合；双引号标量不使用反斜杠转义；普通标量不含 `: `；`id`、`name`、`group`、`disabled` 的值写在键所在的那一行，不用块标量；
  - `insert:` 只能是顶层条目 `- insert:` 的唯一键；
  - 不使用标签、锚点、别名与合并键；流式集合不能作为序列项，也不能作为 `insert:` 或 `config:` 的值（`config: {}` 除外）。

## 3. 退出码契约

| 退出码 | 语义 | 触发条件 |
|---|---|---|
| `0` | 通过 | `summary.errors === 0`（允许存在 `warning`） |
| `1` | 阻断 | `summary.errors >= 1`（全部待检制品不合规情形，含超体积/BOM/非法 UTF-8/损坏压缩包/软链/白名单未命中） |
| `2` | 调用或配置异常 | 未知子命令/参数、缺必填参数（含 `index` 缺 `--registry-allowlist`）、参数值非法、目标不存在或不可读、`--enterprise-pkg` / `--security-rules` 读取或解析失败 |

## 4. JSON 输出契约（`schemaVersion: 1`）

```json
{
  "schemaVersion": 1,
  "toolVersion": "0.1.0",
  "gate": "plugin",
  "target": "./heluo-forge-plugin-example-0.1.0.tgz",
  "passed": false,
  "baseline": {
    "enterprisePackage": "@heluo/forge-enterprise-bundle",
    "enterpriseVersion": "0.1.0",
    "dshEngine": ">=0.3.0-rc.2"
  },
  "summary": {
    "errors": 1,
    "warnings": 1
  },
  "findings": [
    {
      "code": "ADR34_PEER_MISMATCH",
      "severity": "error",
      "file": "package.json",
      "message": "peerDependencies[\"@heluo/forge-enterprise-bundle\"] must equal 0.1.0 (got \"0.0.9\")"
    }
  ]
}
```

确定性约束：

- `findings` 严格按 `severity`（`error` 先于 `warning`）、`file`（POSIX 相对路径，UTF-16 码元序）、`line`（数值升序，缺省排在最前）、`code`（UTF-16 码元序）、`message`（UTF-16 码元序）稳定排序，绝不使用 `localeCompare`。
- `file` 不得包含运行机绝对路径。
- 任何 finding 的 `message` 都不回显个人路径与主机路径：命中 `SEC_PERSONAL_PATH` 所用规则的路径记号一律替换为 `<redacted>`。`SEC_CREDENTIAL_LEAK` 与 `SEC_CUSTOM_RULE_MATCH` 另不回显命中的原始凭据值。
- `baseline` 为具名可选对象（`enterprisePackage`、`enterpriseVersion`、`dshEngine`、`securityRulesCount`），无字段时省略。

## 5. 错误码字典

### 5.1 `index` 错误码

| 错误码 | 级别 | 触发条件 |
|---|---|---|
| `INDEX_TOO_LARGE` | `error` | 原始索引字节数超过 `2 MiB` |
| `INDEX_BOM_FORBIDDEN` | `error` | 含 UTF-8 BOM（`0xEF 0xBB 0xBF`） |
| `INDEX_INVALID_JSON` | `error` | 非法 UTF-8 字节流或无法解析为 JSON |
| `INDEX_SCHEMA_INVALID` | `error` | `format !== 1`、缺 `title`/`title.en`、`plugins` 非数组、非法包名/时间戳/metadata 引用/重复 label 等 |
| `INDEX_DUPLICATE_PLUGIN` | `error` | 索引内存在重复 `plugins[].name` |
| `INDEX_DUPLICATE_VERSION` | `error` | 同一插件存在重复 `versions[].version` |
| `INDEX_INVALID_SEMVER` | `error` | `version` 非精确 SemVer 或 `engines.dsh` 非合法范围 |
| `INDEX_PRERELEASE_FORBIDDEN` | `error` | 严格企业模式下存在含 `-prerelease` 的版本 |
| `INDEX_VERSIONS_NOT_DESCENDING` | `error` | 原始 `versions[]` 未按 SemVer 严格降序排列 |
| `INDEX_SOURCE_NOT_NPM` | `error` | `source.type !== "npm"` |
| `INDEX_REGISTRY_MISSING` | `error` | 省略 `source.registry` |
| `INDEX_REGISTRY_NOT_ALLOWED` | `error` | `source.registry` 非 `http:`/`https:`、含凭据/query/fragment 或未命中 `--registry-allowlist` |
| `INDEX_REPOSITORY_FORBIDDEN` | `error` | 携带 `plugins[].repository` 且未传 `--allow-repository` |
| `INDEX_MISSING_PLUGIN_DESCRIPTION` | `error` | 缺少非空 `plugins[].description`（含语言对象缺 `en` 或含空白值） |
| `INDEX_HOMEPAGE_HOST_NOT_ALLOWED` | `error` | `plugins[].homepage` 非 `http:`/`https:`、含凭据，或指定 `--homepage-host-allowlist` 时主机名未命中 |
| `INDEX_ICON_INVALID` | `error` | 非法 URL、省略 `--base` 时的相对或 `http:` 图标、跨源 `http:` 图标（`resolved.origin !== base.origin`）、含凭据、非法 base64 `data:` MIME 或解码后超 `32 KiB` |
| `INDEX_ICON_HOST_NOT_ALLOWED` | `error` | 外链 `icon`（合法 `https:` 或同源 `http:`）主机名未命中 `--icon-host-allowlist` 或未提供该白名单 |
| `INDEX_UNKNOWN_FIELD` | `warning` | 存在 `format-1` 未定义成员（DSH 原生解析器将静默丢弃） |
| `INDEX_MISSING_DESCRIPTION` | `warning` | 索引顶层缺少 `$.description` |
| `INDEX_MISSING_HOMEPAGE` | `warning` | 插件条目缺少 `homepage` |
| `INDEX_MISSING_ICON` | `warning` | 插件条目缺少 `icon` |

### 5.2 `plugin` 错误码

| 错误码 | 级别 | 触发条件 |
|---|---|---|
| `PLUGIN_ARCHIVE_INVALID` | `error` | `.tgz` 损坏、超体积上限、含软硬链/路径穿越/缺 `package/` 前缀，或目录含 symlink |
| `PLUGIN_MANIFEST_MISSING` | `error` | 缺少根 `package.json` 或非法 JSON |
| `PLUGIN_ROLE_FORBIDDEN` | `error` | 独立上架底座（`base`）、底座内部件（`forge-core-*`）、历史退役包（`forge-plugin-market`）或纯构建期静态 SDK（如 `@heluo/forge-ui`、无 `dsh` 清单的 `@heluo/forge-*` 库） |
| `PLUGIN_MISSING_FIELD` | `error` | 缺少非空 `name`、`version` 或 `description` |
| `PLUGIN_INVALID_NAME` | `error` | 非法 npm 包名 |
| `PLUGIN_INVALID_VERSION` | `error` | `version` 非精确稳定 SemVer（未开 `--allow-prerelease` 时拒 prerelease） |
| `PLUGIN_MISSING_ENGINES_DSH` | `error` | 未声明 `engines.dsh` 或值为 `*` / `workspace:` / 非法范围 |
| `PLUGIN_UNRESOLVED_DEPENDENCY` | `error` | 含 `workspace:`/`file:`/`link:`/`git+`/`http:`/`https:` 等不可审计协议，或 `@heluo/forge-*` 包存在未闭合运行时依赖 |
| `PLUGIN_UNCLOSED_PEER_OR_OPTIONAL` | `error` | 存在底座与可选 `react` 之外的 `peerDependencies` 或非空 `optionalDependencies` |
| `PLUGIN_FORBIDDEN_KERNEL_DEP` | `error` | 直接依赖 `@deepseek-ai/dsh` 或在 `bundledDependencies`/`bundleDependencies` 中捆绑 `@deepseek-ai/*` |
| `PLUGIN_BUILD_SDK_RUNTIME_DEP` | `error` | 运行态依赖、`bundledDependencies`/`bundleDependencies` 或 `node_modules/` 中残留 `@heluo/forge-ui` |
| `PLUGIN_INSTALL_SCRIPT` | `error` | `scripts` 声明 `preinstall`、`install`、`postinstall` 或 `prepare` |
| `PLUGIN_ENTRY_MISSING` | `error` | `main`、`bin`、任意 `exports`（含条件导出对象与通配目录）目标不存在或越根，或捆绑依赖缺少 `node_modules/<dep>/package.json`；或 `dsh.bundle` 不是对象、`dsh.bundle.patch` 不是非空的路径或路径数组，或数组中任一路径越出包根、在包内不存在 |
| `PLUGIN_BIN_NOT_EXECUTABLE` | `error` | `.tgz` 内 `bin` 目标缺少可执行权限位（`(mode & 0o100) === 0`） |
| `PLUGIN_LOCALE_INCOMPLETE` | `error` | `locale/en.json` 与 `locale/zh.json` 未成对存在或 JSON 非法 |
| `PLUGIN_DETAIL_DOC_INVALID` | `error`（`@heluo/forge-*`）/ `warning`（第三方） | 含 `locale/` 插件缺少有效 `meta.title`/`meta.detail`、指向 `README.md`、文件缺失、首行不等于 `# ${meta.title}` 或含越根相对链接 |
| `PLUGIN_FORBIDDEN_FILE` | `error` | 含 `node_modules/@deepseek-ai/`，或 `.tgz` 夹带 `test/`、`tests/`、`coverage/`、`*.test.*`、`pnpm-lock.yaml` |
| `ADR34_PEER_MISSING` | `error` | 应声明底座 peer 的包缺少 `peerDependencies["@heluo/forge-enterprise-bundle"]` |
| `ADR34_PEER_MISMATCH` | `error` | 底座 peer 非精确版本、含未授权 prerelease、与期望底座版本不一致，或其 `peerDependenciesMeta.optional` 取 `false` 以外的任何值。门禁没有期望底座版本时（既未注入基线也未传 `--enterprise-version`）同样报此码，不回退到内置版本 |
| `ADR34_BASE_OR_INTERNAL_BUNDLED` | `error` | 依赖或捆绑底座、4 个内部件或未获套件授权的 `@heluo/forge-*` 成员 |
| `ADR34_GATE_INVALID` | `error` | 需要装配门的插件未把 `dsh.bundle.patch` 声明为且仅声明为 `./cordis.patch.yml`（字符串或单元素数组均可）、该文件缺失，或未通过 `enterpriseGroupErrors` |
| `PATCH_NOT_ARRAY` | `error` | 补丁顶层非块序列 YAML 数组 |
| `PATCH_YAML_SYNTAX_FORBIDDEN` | `error` | 含 `!`/`!!` 标签（含 `!!js`）、锚点/别名/合并键（`&`/`*`/`<<:`）、结构位流式语法，或 §2 所列规范写法之外的任何写法（引号键、冒号前空白、`-` 后多余空白、行尾注释、跨行或带转义的双引号标量、普通标量里的 `: `、重复键、不出现在顶层唯一键位置的 `insert:`）；`message` 写明具体原因 |
| `PATCH_EXTRA_LAYER_FORBIDDEN` | `error` | `@heluo/forge-*` `consumer` 夹带附加 `cordis.patch.*.yml` / `cordis.patch.*.yaml` |
| `PATCH_INCLUDE_FORBIDDEN` | `error` | 含 `cordis:include` |
| `PATCH_UNSAFE_PATH` | `error` | 补丁文本含 `../` 越界路径、绝对路径或 Windows 盘符路径；或被挂载行的 `name` 不是裸包名（可带子路径）或 `cordis:group`。运行时把 `name` 原样交给 `import()`，所以相对路径、绝对路径与 `file:`、`data:`、`http:` 等 URL 一律拒绝 |
| `PATCH_PROTECTED_ROW_OVERRIDE` | `error` | 顶层、`- insert:` 或 `cordis:group` 递归子行试图改写/挂载受保护 `id` 或受保护包 `name`（含任意 `@deepseek-ai/*`） |
| `PATCH_DISABLES_ROW` | `error` | 补丁顶层行把 `disabled` 设为 `false` 与空值以外的任何值。运行时按真值判断，`yes`、`on`、`1`、`"true"` 同样让行停用 |
| `PLUGIN_MISSING_ICON` | `warning` | 未声明 `icon` 或本地图标文件缺失 |
| `PLUGIN_MISSING_README` | `warning` | 缺少根目录 `README.md` |

### 5.3 `skill` 错误码

| 错误码 | 级别 | 触发条件 |
|---|---|---|
| `ZIP_INVALID_ARCHIVE` | `error` | ZIP 损坏、CRC-32 不一致、加密、ZIP64 或不支持的压缩方式 |
| `ZIP_PATH_TRAVERSAL` | `error` | 含 `..`、绝对路径、反斜杠、`\0`、Windows 保留设备名、控制字符或大小写碰撞重复路径 |
| `ZIP_SYMLINK_FORBIDDEN` | `error` | ZIP 含 Unix symlink/特殊文件，或目录含符号链接 |
| `ZIP_LIMIT_EXCEEDED` | `error` | 归档超 `10 MiB`、解压总大小超 `32 MiB`、单文件超 `10 MiB`、文件数超 `1000`、路径超 `512` 字符或深度超 `64` |
| `SKILL_TEXT_ENCODING_INVALID` | `error` | 已知文本/脚本扩展名或 `#!` 脚本含 UTF-16 BOM、非法 UTF-8 或裸 NUL 字节 |
| `SKILL_TEXT_FILE_TOO_LARGE` | `error` | 单个待扫描文本文件超过 `1 MiB` |
| `SKILL_MD_MISSING` | `error` | 根目录与唯一顶层目录下均未找到 `SKILL.md`，或 `SKILL.md` 超 `256 KiB` |
| `SKILL_FRONTMATTER_INVALID` | `error` | 缺少或未闭合 YAML frontmatter、语法非法 |
| `SKILL_NAME_INVALID` | `error` | 缺 `name`、非 lowercase kebab-case、超 64 UTF-16 码元，或与目录名 / 顶层目录名 / `--expected-name` 不一致（根直放 `.zip` 不比对外部 `.zip` 文件名） |
| `SKILL_DESCRIPTION_INVALID` | `error` | 缺 `description`、`.trim()` 为空、使用块标量或超 1024 UTF-16 码元 |
| `SKILL_H1_COUNT_INVALID` | `error` | 正文（排除代码围栏）H1 标题数不等于 1 |
| `SKILL_BROKEN_LINK` | `error` | 经 `decodeURIComponent` 与 `?`/`#` 剥离后相对链接越出 Skill 根、指向不存在目标或 `#anchor` 不匹配目标标题 |
| `SEC_PERSONAL_PATH` | `error` | 命中本机绝对路径或个人 Agent 环境路径 |
| `SEC_CREDENTIAL_LEAK` | `error` | 命中私钥块、已知形态的 Token（GitHub、`sk-`、云访问密钥 ID、带口令的 URL）、硬编码密钥或明文 Bearer 令牌。硬编码密钥指给 `password`、`token`、`secret`、`api_key` 等键（可带 `AWS_` 这类环境变量前缀）赋的字面量，带引号或不带引号；值是变量引用、设置对象路径或占位符时不报。除带引号的口令外，值须在某个分隔段内同时含字母与数字，代码表达式与占位短语不满足 |
| `SEC_DANGEROUS_PIPE_EXEC` | `error` | 折叠 Shell/PowerShell 续行符后，按 shell 词法切分判定远程内容进入解释器，每条逻辑行至多报一次：下载命令（`curl`、`wget`、`aria2c`）的输出经任意级管道进入解释器或 shell，含 `\| 'sh'`、`\|s\h`、`\| { bash; }`、`\| (…)`、`\| sudo … bash`、`\| xargs … sh`、`while read …; do eval …; done` 等写法；`bash "$(curl …)"`、`python3 <(curl …)` 这类解释器参数里的命令或进程替换；`eval`、`exec`、`source` 消费 `$(curl …)` 或反引号替换；`exec(`、`eval(` 同行消费 `urlopen(`、`fetch(`；`awk` 的 `system()`；PowerShell 的 `iex` 与下载同在一行，或 `-enc`、`-EncodedCommand`。解释器只做版本查询、语法检查（shell 的 `-n`）或 `python -m json.tool` 时不报 |
| `SEC_CUSTOM_RULE_MATCH` | `error` / `warning` | 命中外部 `--security-rules` 规则（忽略归档内任何内联豁免标记） |
| `SEC_UNTRUSTED_DOWNLOAD_URL` | `warning`（`--strict-urls` 为 `error`） | 下载命令或下载调用引用非白名单公网域名。识别的下载方式：`curl`、`wget`、`aria2c`、`Invoke-WebRequest`、`iwr`、`irm`、`urlopen(`、`urlretrieve(`、`DownloadString(`、`DownloadFile(`、`certutil -urlcache`、`bitsadmin /transfer`、`Start-BitsTransfer`。`--strict-urls` 下地址由变量拼出或无法解析同样报 `error` |
| `SKILL_BODY_OVER_BUDGET` | `warning` | `SKILL.md` 正文超 token（`4000`）、非空行数（`500`）或字节（`32 KiB`）推荐预算 |
| `SKILL_MISSING_EXAMPLES` | `warning` | `SKILL.md` 与 `references/*.md` 均缺少示例章节、代码块、`positive_examples` 或场景→工具映射 |

## 6. 外部 `--security-rules` Schema

```json
{
  "version": 1,
  "exclude": ["^assets/"],
  "rules": [
    {
      "id": "NO_INTERNAL_TOKEN",
      "severity": "high",
      "pattern": "CORP_SECRET_[A-Z0-9]{8,}",
      "flags": "g",
      "paths": ["^scripts/", "\\.md$"],
      "exclude": ["^scripts/fixtures/"],
      "description": "forbidden internal token pattern"
    }
  ]
}
```

- `severity`：`high` / `critical` / `error` 映射为 `error`；`medium` / `low` / `warning` 映射为 `warning`；其他值启动即失败（退出码 `2`）。
- 单条 `pattern` / `paths[]` / `exclude[]` 长度上限 `1024` 字符；非法正则或非法 `flags` 启动即失败（退出码 `2`）。
- 匹配前强制重置 `regex.lastIndex = 0`，防止 `/g` 或 `/y` 标志状态漂移漏报。
- 待检 Skill 归档内任何 `security-scan: allow` 等内联注释均**无效**。

## 7. 纯内存内核导出（供构建期静态打包复用）

`services/market-index/lib/` 模块零 `node:child_process`，且 `gate-index.mjs`、`gate-plugin.mjs`、`gate-skill.mjs` 均只接收内存字节/虚拟文件条目：

- `auditIndexBytes(bytes, options)`（`services/market-index/lib/gate-index.mjs`）
- `auditPluginEntries(entries, options)`（`services/market-index/lib/gate-plugin.mjs`）
- `auditSkillEntries(entries, options)`（`services/market-index/lib/gate-skill.mjs`）
- `compileSecurityRules(input, sourceLabel)` / `normalizeUrlAllowlist(entries)`（`services/market-index/lib/security-rules.mjs`）

其他插件或扩展（如后续 `issue #1191`）复用时须在构建期用 `esbuild`（`bundle: true`）静态内联打包，严禁运行期跨包相对导入。
