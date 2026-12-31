# 插件索引校验与 AIHUB 上架门禁（轻量模式）

状态：规划（只读校验器与离线门禁 CLI `aihub-gate` 已实现并完成脱仓离线测试；不构成服务上线，AIHUB 企业制品库与真实流水线联调待验）。核对日期：2026-12-31。

本目录只保留 **`format-1` 索引只读校验器**与**纯离线 AIHUB 上架门禁 CLI（`aihub-gate`）**，不包含市场服务、索引生成器、发布控制或入库的 `package.json`（严守 [issue #12](https://github.com/hrygo/heluo-forge/issues/12)）。

## 目标链路

```text
AI 开发者平台（AIHUB）
  上架流水线执行 aihub-gate（index / plugin / skill，离线零依赖）
  维护并托管 format-1 索引 JSON（只读 URL）
        │
        ▼
DSH 原生「插件市场 → 索引源」
        │ 选择精确 name@version
        ▼
官方 pluginManager + pnpm
        │
        ▼
企业 Artifactory（包体、ACL、同版不可变）
```

- 本项目不生成索引、不托管包体、不代理下载、不参与安装。
- 索引契约见 [DESIGN-012](<../../docs/design/services/market-index.md>)，AIHUB 门禁详设见 [DESIGN-044](<../../docs/design/services/aihub-gate.md>)，外部 CLI/JSON/错误码唯一真源见 [CONTRACT-022](<../../docs/contracts/aihub-gate.md>)。
- AIHUB 交付项与验收见 [issue #12](https://github.com/hrygo/heluo-forge/issues/12) 与 [issue #799](https://github.com/hrygo/heluo-forge/issues/799)。

## AIHUB 门禁 CLI（`aihub-gate`）

```sh
# 仓内直接运行
pnpm gate:aihub --version
pnpm gate:aihub index ./index.json \
  --base https://aihub.corp.example/plugin-index.json \
  --registry-allowlist https://artifactory.corp.example/artifactory/api/npm/ \
  --icon-host-allowlist aihub.corp.example \
  --json
pnpm gate:aihub plugin ./candidate.tgz --enterprise-version 0.1.0 --json
pnpm gate:aihub skill ./candidate-skill.zip --json

# 构建脱离仓库的独立产物（输出至 dist/aihub-gate/：单文件 .mjs + .tgz + SHA256SUMS.txt）
pnpm build:aihub-gate
```

- 独立产物面向 Node.js `>=20.11.0`，零外部运行时依赖、零 `node:child_process`，`.tgz` 内 `aihub-gate.mjs` 固定为 `0755` 可执行权限；`20.11.0` 与 `20.20.2` 已在 macOS arm64 实测，Linux x64 与 Windows 运行时待验。
- `plugin` 发布门禁推荐传入已打包 `.tgz`；目录模式仅适用于无 pnpm `node_modules/` 符号链接的打包前干净目录（不会按 `files`/`.npmignore` 过滤）。`skill` 的 `.zip` 模式自动忽略 macOS 访达元数据（`__MACOSX/`、`.DS_Store`），仍计入安全与体积预算。
- 退出码：`0` 通过，`1` 门禁阻断，`2` 参数或配置异常。完整参数、JSON schema 与错误码见 [CONTRACT-022](<../../docs/contracts/aihub-gate.md>)。
- `plugin` 按运行时的类型读取 `dsh.bundle.patch`（路径或路径数组）并校验其中每一个文件；补丁层只接受一种能被精确读取的规范写法（整行注释、`- key: value`、不带引号的键、单行标量），其余 YAML 写法按 `PATCH_YAML_SYNTAX_FORBIDDEN` 拒绝并写明原因。规范写法的范围见 CONTRACT-022 §2。

## 索引校验器（`validate-index.mjs`）

```sh
# 宽松模式
node services/market-index/validate-index.mjs https://aihub.example/plugin-index.json
node services/market-index/validate-index.mjs ./index.json --base https://aihub.example/plugin-index.json

# 严格企业模式
node services/market-index/validate-index.mjs ./index.json \
  --strict-enterprise \
  --base https://aihub.corp.example/plugin-index.json \
  --registry-allowlist https://artifactory.corp.example/artifactory/api/npm/ \
  --icon-host-allowlist aihub.corp.example
```

- 只读：`GET` 不跟随重定向，超时 15 秒，上限 2 MiB。
- 本地文件含相对或 `http:` `icon` 时必须给 `--base`（且 `http:` `icon` 须与 `--base` 严格同源）。
- 退出码：`0` 合法，`1` 不合法，`2` 参数错误。
- `parseSemver` 按首个 `-` 分割预发布标识；`--strict-enterprise` 拒绝 prerelease、校验原始降序、强制 `source.registry` 必填且命中白名单、默认拒绝 `repository`、必填插件 `description`，并对未知字段给出警告。
- `--registry-allowlist`、`--icon-host-allowlist`、`--homepage-host-allowlist` 与 `--allow-repository` 只在 `--strict-enterprise` 下有意义；不带该开关时按参数错误退出（退出码 `2`），不会被静默忽略。

## 允许的例外

- `source.registry` 与 `homepage` 可为内网 HTTP；`icon` 接受 `data:`（≤32 KiB）、HTTPS 及与索引地址严格同源的 HTTP。
- 索引不得包含 token；终端通过 `.npmrc` 或受管配置获得 Artifactory 读权限。
- 首版只放稳定版、自包含包；三目标兼容由 AIHUB/平台在发布前验证。

## 历史

旧的生成器、发布器、更版状态机与 HTTP 参考服务已移除；需要追溯时见 Git 历史与 [DESIGN-007 附录 A](<../../docs/design/plugins/forge-market.md>)。它们不属于当前目标，也不参与 `pnpm check`。
