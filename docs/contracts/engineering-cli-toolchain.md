# 研发套件 CLI 工具链契约

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-CONTRACT-021 |
| 文档名称 | 研发套件 CLI 工具链契约 |
| 版本 | V1.2.1 |
| 文档状态 | 评审稿 |
| 密级 | — |
| 编制 | DSH 平台组（代拟） |
| 负责 | 平台组（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-15 |
| 门禁 | 安装器单测与 `pnpm check`；三平台实机待联调 |

> 编制依据：依据[研发套件设计](../design/plugins/forge-engineering.md)、[DOP CLI 规格](dop-cli-spec.md)、[Gitee CLI 规格](gh-cli-spec.md)与员工包安装器现有安装流程编制。三个 CLI 的包内原生程序布局、真实 registry 认证与三平台实机安装待联调核验。

> 关联文档：[研发套件设计](../design/plugins/forge-engineering.md)、[DOP CLI 规格](dop-cli-spec.md)、[Gitee CLI 规格](gh-cli-spec.md)、[工程工具契约](engineering-tools.md)。

## 1. 目的与边界

研发套件（`@heluo/forge-engineering-bundle`）在员工机上依赖三个企业 CLI：

| 包名 | CLI | 作用 |
|---|---|---|
| `@cli-tools/iam` | `iam` | 企业统一身份认证；DOP 与 Gitee 的用户认证由它统一完成 |
| `@cli-tools/dop` | `dop` | 变更流程 |
| `@cli-tools/gh` | `gh` | Gitee 代码托管 |

本契约只规定**安装与定位**，并坚持**单版本、单路径**：员工机上一个 CLI 只保留一处生效入口，不为同一工具同时维护 profile 副本与 PATH 副本。三个包不是 DSH 插件模块，不写入 `@heluo/forge-engineering-bundle` 的 `dependencies`/`bundledDependencies`，也不进入 `dsh.profile.bundles`。

不在本契约内：三个 CLI 的业务命令、凭据存储格式、离线资产、插件自身的 `forge-iam` 身份门禁。

## 2. 安装

### 2.1 触发条件

- 安装/更新 `@heluo/forge-engineering-bundle`（含已有安装的每次重跑）时执行；
- 仅当目标 profile 不是 Electron 独占的 `desktop`；`web`、`heluo-desktop` 与普通自管 profile 均适用；
- 桌面首启（`heluo-desktop` 且安装器支持 `defer-toolchain` 能力）从首启安装关键路径延后：安装阶段返回 `toolchain: { status: 'deferred' }` 并持久化待对账状态至 `first-run.json`，待工作台首个页面加载完成后再由桌面壳异步调用 `reconcileCliToolchain` 执行对账（未安装 `@heluo/forge-engineering-bundle` 时返回 `status: 'skipped'`，支持在应用退出或更新交接时通过 `AbortSignal` 以 `ABORT_ERR` 中止并在未完成时保留持久化标记供下次启动补偿完成）；
- `--dry-run`、`--preserve-engineering-state`、`--preserve-native-engineering` 不执行安装，只在结论里给出将执行的命令或“复用”结论。

### 2.2 决策顺序

安装器逐工具按下列顺序判断，命中即停止：

1. **显式环境变量**：`forge-devops` 的 `FORGE_DEVOPS_DOP_BIN` 指向可启动入口时直接复用；
2. **PATH**：按 PATH 顺序查找 `iam`、`dop`、`gh`，Windows 接受 `.exe`/`.cmd`/`.ps1`/`.bat`，并把 `.cmd`/`.ps1` 壳解析到包内原生程序；
3. **profile 安装**：仅当上述两处都没有该工具的可用入口时，才在目标 profile 安装对应包。

因此同一工具不会既装进 profile、又出现在 PATH。工具链安装只针对“缺失集合”，命令形如：

```text
dsh plugin --profile <profile> add \
  --allow-build=@cli-tools/dop \
  @cli-tools/dop
```

约束：

- 不指定版本：每次安装解析 registry 上的最新版本，已安装旧版时升级；
- 不带 `--registry`、不生成 `.npmrc`、不读取或传递令牌；
- 包源与认证沿用员工机现有 npm 配置（`npm config`/受管 `.npmrc`），与安装其他依赖的路径一致；
- `--allow-build` 保证所选包的 `postinstall`（下载各平台原生程序）在本次安装中执行完毕；
- 命令走宿主自己的 `dsh` 与 pnpm，安装器不自行拼 pnpm 路径，也不把工具链拆成多次操作。

### 2.3 已有 PATH 入口的复用与更新

- 入口可启动：直接复用，不装 profile；
- 入口属于 npm 全局安装的 `@cli-tools/<tool>` 且版本落后：各工具并发查询 `npm view <pkg> version --json`（单次超时 15 秒），再执行 `npm install -g <pkg>@latest` 原地更新；更新失败保留原入口并告警，不制造第二份；
- 入口不能启动（壳解析失败、缺原生程序）：不再另装，按 `degraded` 告警并请用户修复或移除该入口；
- 上一版安装器装进 profile、本次 PATH 已能提供的副本：以 `.heluo-cli-toolchain.json` 中 `source="profile"` 为凭据，执行 `dsh plugin remove` 删除，确保只剩一处。

### 2.4 平台

Windows、macOS、Linux 同一决策与命令。原生程序由各包 `postinstall` 放入包内（如 `node_modules/@cli-tools/dop/bin/dop.exe`）；npm/pnpm 在 `node_modules/.bin` 留下的 `.cmd`/`.ps1` 壳不可直接以 `shell:false` 启动，运行期必须解析到包内原生程序。

### 2.5 核验

对最终选中的入口并发读取版本，并以 `--version` 探测（单工具超时 10 秒、`shell:false`、不传令牌）：

- 探测成功：记 `probe.ok=true` 与首行输出；
- 入口是 Windows 包装脚本（`.cmd`/`.ps1`/`.bat`）或找不到：记 `entry=null`、`probe.ok=false`，不把壳当可用入口。

## 3. 安装证据

安装器在 profile 根写入 `.heluo-cli-toolchain.json`，与插件回执相互独立：

```json
{
  "schema": 1,
  "status": "installed",
  "command": ["plugin", "--profile", "web", "add", "--allow-build=@cli-tools/dop", "@cli-tools/dop"],
  "packages": {
    "@cli-tools/dop": {
      "version": "1.0.4",
      "source": "path",
      "entry": "C:\\npm-global\\node_modules\\@cli-tools\\dop\\bin\\dop.exe",
      "probe": { "ok": true, "code": 0, "output": "1.0.4" }
    }
  },
  "updatedAt": "2026-12-07T00:00:00.000Z"
}
```

- `source`：`path`（复用 PATH）、`env`（显式环境变量）、`profile`（本次装入 profile）；
- `status`：`installed`（本次有写入/更新/移除）、`unchanged`（全部复用且版本未变）、`degraded`（安装或探测失败）；交互式桌面首启期间另可在返回结论中返回 `deferred`（待工作台加载后后台对账再写入本记录）或 `skipped`（目标 profile 未安装研发套件）；
- `degraded` 时附 `error: { code, message }`；记录不含令牌、不含 registry 凭据；
- 该文件可缺失或损坏：下次安装视为无记录并重写。

## 4. 失败语义

- 工具链安装或探测失败**不阻断**研发套件安装：套件照常写入、核验、注册，结论带 `toolchain.status='degraded'` 与告警；
- 失败**不触发**套件回滚，也不卸载已安装的 CLI；插件升级失败时工具链保持原样；
- 修复入口：修好 PATH 上的入口，或重跑安装器（`--maintenance` 视 profile 现状），或手工执行第 2.2 节命令。

## 5. 运行期解析

插件按以下顺序选择入口，前一层命中即停止：

1. **显式配置**：`forge-devops` 的 `dopBin`、`forge-gitee` 的 `cliPath`（配置页/覆盖层/环境变量）；
2. **PATH**：既有自动发现；
3. **profile 工具链**：仅当 PATH 没有可启动入口时，才使用 `<profile>/node_modules/.bin/dop`、`<profile>/node_modules/.bin/gh`（含 Windows `.cmd`/`.exe` 候选），交给各包现有的 shim/原生入口解析。

约束：

- 只读 `node_modules/.bin` 与包内清单，不起子进程、不写盘；
- 解析失败回落到下一层，不把不可启动的包装脚本当作可用入口；
- 入口缺失或不可启动时，插件按既有错误码如实报告（`forge-devops` 的 `CONFIG_MISSING`/不可用信封、`forge-gitee` 的 `cliPath.reason`/`SPAWN_FAILED`），套件其他功能不受影响。

## 6. 身份边界

- Forge 自身的员工身份门禁仍只经 `forge-iam`，不因本工具链改变；
- 三个 CLI 处理用户认证时优先读取/复用 `forge-iam` 的当前员工会话；取不到时按 CLI 自身登录逻辑完成认证；
- 安装器不读取、不传递、不落盘任何 CLI 令牌。

## 7. 验收

- 安装器单测：PATH 命中不装 profile、缺失才装、旧版 npm 全局更新、profile 副本清理、`degraded` 不阻断、回执字段、dry-run 不写盘、重跑幂等；
- `pnpm check`；
- 三平台实机：全新安装、PATH 已有旧版、PATH 已有新版、registry 不可达、`postinstall` 失败、PATH 与 profile 并存时只保留一处。
