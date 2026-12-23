# 研发套件 CLI 工具链契约

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-CONTRACT-021 |
| 文档名称 | 研发套件 CLI 工具链契约 |
| 版本 | V1.4.0 |
| 文档状态 | 评审稿 |
| 密级 | — |
| 编制 | DSH 平台组（代拟） |
| 负责 | 平台组（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-22 |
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

本契约规定**安装、定位与 IAM CLI 认证状态探测**，并坚持**单版本、单路径**：员工机上一个 CLI 只保留一处生效入口，不为同一工具同时维护 profile 副本与 PATH 副本。三个包不是 DSH 插件模块，不写入 `@heluo/forge-engineering-bundle` 的 `dependencies`/`bundledDependencies`，也不进入 `dsh.profile.bundles`。

不在本契约内：三个 CLI 的业务命令、凭据存储格式、离线资产、插件自身的 `forge-iam` 身份门禁。

## 2. 安装

### 2.1 触发条件

- 安装/更新 `@heluo/forge-engineering-bundle`（含已有安装的每次重跑）时执行；
- 仅当目标 profile 不是 Electron 独占的 `desktop`；`web`、`heluo-desktop` 与普通自管 profile 均适用；
- 桌面首启（`heluo-desktop` 且安装器支持 `defer-toolchain` 能力）从首启安装关键路径延后：安装阶段返回 `toolchain: { status: 'deferred' }` 并持久化待对账状态至 `first-run.json`，待工作台首个页面加载完成后再由桌面壳异步调用 `reconcileCliToolchain` 执行对账（未安装 `@heluo/forge-engineering-bundle` 时返回 `status: 'skipped'`，支持在应用退出或更新交接时通过 `AbortSignal` 以 `ABORT_ERR` 中止并在未完成时保留持久化标记供下次启动补偿完成）；
- `--dry-run` 不执行安装，只在结论里给出将执行的命令或“复用”结论；
- `--preserve-engineering-state` 下安装器不接管 profile：保留同版原生安装（`preserved-native`）或保留已卸载状态（`preserved-uninstalled`）时都不安装、不更新工具链，也不改写 `.heluo-cli-toolchain.json`。

### 2.2 决策顺序

安装器逐工具按下列顺序判断，命中即停止：

1. **显式环境变量**：`forge-devops` 的 `FORGE_DEVOPS_DOP_BIN` 指向可启动入口时直接复用；
2. **PATH**：按 PATH 顺序查找 `iam`、`dop`、`gh`，Windows 接受 `.exe`/`.cmd`/`.ps1`/`.bat`（候选顺序 `.exe` 先于 `.cmd`），并把 `.cmd`/`.ps1` 壳解析到包内原生程序；入口还必须通过 §2.3 的身份校验才算命中；
3. **profile 安装**：仅当上述两处都没有该工具的入口时，才在目标 profile 安装对应包；PATH 上有同名但身份未确认的入口时不另装，按 §2.3 告警并记 `degraded`。

因此同一工具不会既装进 profile、又出现在 PATH。工具链安装只针对“缺失集合”，命令形如：

```text
dsh plugin --profile <profile> add \
  --allow-build=@cli-tools/dop \
  @cli-tools/dop
```

约束：

- 不指定版本：每次安装解析 registry 上的最新版本，已安装旧版时升级；
- 不带 `--registry`、不读取或传递令牌，这一步也不写 `.npmrc`：默认的 `registry` 取自 profile 的 `.npmrc`，员工包安装器在判定网络区域之后、任何取包之前把当前网络的企业 npm 源写进它（[安装期网络区域判定与消费机制 §5.5](../architecture/network-zone.md#55-包源规则与包管理器配置)）；
- 包源沿用包管理器自己的配置链（profile 的 `.npmrc`，其次是用户级 `~/.npmrc`），与安装其他依赖的路径一致；企业源匿名只读，没有令牌，宿主的插件管理器也不回落公网源；
- `--allow-build` 保证所选包的 `postinstall`（下载各平台原生程序）在本次安装中执行完毕；
- 命令走宿主自己的 `dsh` 与 pnpm，安装器不自行拼 pnpm 路径，也不把工具链拆成多次操作。

### 2.3 已有 PATH 入口的复用与更新

PATH 上的同名文件不天然等于企业 CLI。安装器按以下证据逐项确认归属，命中一条即可：

- `realpath(entry)` 落在 `node_modules/@cli-tools/<tool>/` 包目录内，记 `identity="verified"`、`evidence="package-dir"`；
- 包装脚本引用 `@cli-tools/<tool>`，记 `evidence="wrapper"`；
- `--version` 输出带企业标记 `iam-cli`、`dop-cli`、`gitee-cli` 或包名，记 `evidence="version"`。

处置：

- 身份确认、`--version` 可启动、能解析出版本且不低于 §2.5 的已取证版本：直接复用，不装 profile；
- 身份确认且属于 npm 全局安装的 `@cli-tools/<tool>`、版本落后：各工具并发查询 `npm view <pkg> version --json`（单次超时 15 秒），再执行 `npm install -g <pkg>@latest` 原地更新；更新失败保留原入口并告警，不制造第二份；
- 身份确认但属于非 npm 全局入口且版本落后：只告警请用户手动升级，不自动改写该入口；
- 身份未确认（如 PATH 上的 GitHub CLI `gh`）：不按就绪复用，也不另装 profile 副本（避免两份并存），以 `degraded` 告警并请用户移除/替换该入口或设置显式路径；
- 入口不能启动（壳解析失败、缺原生程序）：同样不再另装，按 `degraded` 告警并请用户修复或移除该入口；
- 上一版安装器装进 profile、本次 PATH 已能提供就绪入口的副本：以 `.heluo-cli-toolchain.json` 中 `source="profile"` 为凭据，执行 `dsh plugin remove` 删除，确保只剩一处；移除失败记 `degraded`，不得报告 `installed`。

### 2.4 平台

Windows、macOS、Linux 同一决策与命令。原生程序由各包 `postinstall` 放入包内（如 `node_modules/@cli-tools/dop/bin/dop.exe`）；npm/pnpm 在 `node_modules/.bin` 留下的 `.cmd`/`.ps1` 壳不可直接以 `shell:false` 启动，运行期必须解析到包内原生程序。安装器的 PATH 候选与运行期的 profile 候选都按 `.exe`、`.cmd`、`.ps1`/`.bat`、无后缀的顺序查找，优先选中可直接启动的原生程序。

### 2.5 核验

对最终选中的入口并发读取版本，并以 `--version` 探测（单工具超时 10 秒、`shell:false`、不传令牌）：

- 探测成功：记 `probe.ok=true`、退出码与首行输出；
- 身份证据按 §2.3 记为 `identity`/`evidence`，确认不了归属时记 `identity="foreign"`；
- 已取证版本下限：`@cli-tools/dop` 为 `1.0.4`、`@cli-tools/gh` 为 `1.0.6`（`@cli-tools/iam` 尚无取证版本）；低于下限的复用入口记 `ready=false` 并告警；
- 就绪：仅当身份已确认、`--version` 退出 0、能解析出版本且不低于下限时记 `ready=true`；单个 `probe.ok=true` 不构成就绪证据；
- 入口是 Windows 包装脚本（`.cmd`/`.ps1`/`.bat`）且解析不到包内原生程序：记 `entry=null`、`probe.ok=false`、`ready=false`，不把壳当可用入口。

### 2.6 IAM CLI 认证状态

安装器对 `@cli-tools/iam` 在版本探测之后额外执行一次非交互认证探测：`iam auth status --json`（单次超时 10 秒、`shell:false`、不传令牌），仅当入口可启动时执行。

- 退出码 0，且 stdout 是 JSON 对象、含 `credentials` 数组；数组至少两条且每条 `status === "logged"` 才记 `authenticated`（DOP 与 Gitee 各一条；IAM CLI 输出不带系统名，按条数与状态判定）；
- 条数不足或存在非 `logged` 记 `not-authenticated`；
- 非 0 退出或无法启动记 `unavailable`；超时记 `timeout`；JSON 或 `credentials` 形状不合法记 `invalid-output`；
- `--version` 成功不等于已登录。探测不读取、不输出、不落盘用户名与令牌，只记录状态与凭据条数；
- 认证状态只告警、不阻断研发套件安装；未认证时安装结论提示执行 `iam auth login`。

> 探测命令与输出形状依据 IAM CLI 2026-06-22 校准契约；IAM CLI 提供方书面确认与目标终端实机验证仍为待验项。


## 3. 安装证据

安装器在 profile 根写入 `.heluo-cli-toolchain.json`，与插件回执相互独立：

```json
{
  "schema": 1,
  "status": "installed",
  "command": ["plugin", "--profile", "heluo-desktop", "add", "--allow-build=@cli-tools/dop", "@cli-tools/dop"],
  "packages": {
    "@cli-tools/iam": {
      "version": "1.0.0",
      "source": "profile",
      "entry": "/opt/heluo/node_modules/@cli-tools/iam/bin/iam",
      "identity": "profile",
      "evidence": "install",
      "probe": { "ok": true, "code": 0, "output": "iam-cli 1.0.0" },
      "ready": true,
      "auth": { "state": "authenticated", "credentials": 2 }
    },
    "@cli-tools/dop": {
      "version": "1.0.4",
      "source": "path",
      "entry": "C:\\npm-global\\node_modules\\@cli-tools\\dop\\bin\\dop.exe",
      "identity": "verified",
      "evidence": "package-dir",
      "probe": { "ok": true, "code": 0, "output": "dop version dop-cli 1.0.4" },
      "ready": true
    }
  },
  "updatedAt": "2026-12-10T00:00:00.000Z"
}
```

- `source`：`path`（复用 PATH）、`env`（显式环境变量）、`profile`（本次装入 profile）；
- `identity`：`verified`（企业 CLI 身份已确认）、`foreign`（PATH 上有同名入口但确认不了归属）、`explicit`（显式环境变量指定，按用户选择复用）、`profile`（本次装入 profile）；
- `evidence`：`package-dir`、`wrapper`、`version`、`environment`、`install` 或 `none`，与 `identity` 一起构成归属证据；
- `ready`：该入口是否可当作就绪工具；只有身份、可启动与版本三项都成立才为 `true`，`probe.ok` 单独为 `true` 不代表就绪；
- `auth`：仅 `@cli-tools/iam` 携带，记录 `{ state, credentials }`；`state` 取 `authenticated`、`not-authenticated`、`invalid-output`、`unavailable`、`timeout`、`not-installed`，`credentials` 为凭据条数；不记录用户名或令牌；
- `status`：`installed`（本次有写入/更新/移除，含来源从 `path`/`env` 变为 `profile` 或 profile 版本变化）、`unchanged`（全部复用且本次无写入）、`degraded`（安装、身份确认、探测或移除失败，或存在 `ready=false`）；交互式桌面首启期间另可在返回结论中返回 `deferred`（待工作台加载后后台对账再写入本记录）或 `skipped`（目标 profile 未安装研发套件）；
- `degraded` 时附 `error: { code, message }`；记录不含令牌、不含 registry 凭据；
- 该文件可缺失或损坏：下次安装视为无记录并重写。

## 4. 失败语义

- 工具链安装或探测失败**不阻断**研发套件安装：套件照常写入、核验、注册，结论带 `toolchain.status='degraded'` 与告警；
- 失败**不触发**套件回滚，也不卸载已安装的 CLI；插件升级失败时工具链保持原样；
- 受管插件离线安装、钉定与回滚执行时使用隔离的临时 npm 配置与 `offline=true`：profile 无 registry 依赖时保持空配置与哑源；profile 已存在工具链等 registry 依赖时，临时配置只保留当时使用的默认与 scoped registry 行（不含令牌、代理、store 或 peer 设置），使 pnpm 命中本机元数据缓存；缓存缺失或源不匹配以 `PROFILE_OFFLINE_META_MISSING` 报告；
- 修复入口：修好 PATH 上的入口，或重跑安装器（`--maintenance` 视 profile 现状），或手工执行第 2.2 节命令。

## 5. 运行期解析

插件按以下顺序选择入口，前一层命中即停止：

1. **显式配置**：`forge-devops` 的 `dopBin`、`forge-gitee` 的 `cliPath`（配置页/覆盖层/环境变量）；
2. **PATH**：既有自动发现；
3. **profile 工具链**：仅当 PATH 没有可启动入口时，才使用 `<profile>/node_modules/.bin/dop`、`<profile>/node_modules/.bin/gh`（Windows 候选 `.exe` 先于 `.cmd`），交给各包现有的 shim/原生入口解析。

约束：

- 只读 `node_modules/.bin` 与包内清单，不起子进程、不写盘；
- 解析失败回落到下一层，不把不可启动的包装脚本当作可用入口；
- 运行期的 PATH 自动发现沿用既有行为，不执行安装器的包归属校验；PATH 上是同名外部工具时，安装器在回执与告警中记 `degraded`，运行期按实际命令结果报告错误；
- 入口缺失或不可启动时，插件按既有错误码如实报告（`forge-devops` 的 `CONFIG_MISSING`/不可用信封、`forge-gitee` 的 `cliPath.reason`/`SPAWN_FAILED`），套件其他功能不受影响。

### 5.1 IAM CLI 使用前门禁

- profile 上下文可用时，`forge-devops` 的每次 `dop` 子进程与 `forge-gitee` 需要认证的调用（Gitee CLI 与远端 git push）启动前，重新读取 `<profile>/.heluo-cli-toolchain.json` 并对 `iam auth status --json` 重新探测；每次调用都重新判定，不缓存旧结论。本地 git 读取不触发门禁。
- 工具链记录缺失、损坏或旧记录标记不可用（未 ready、身份未确认、版本不可识别）时，回落做一次有界入口发现：按 PATH → `<profile>/node_modules/.bin` 的顺序取最多 4 个候选，以 2 秒超时的 `--version` 输出校验 `@cli-tools/iam` / `iam-cli` 企业标记并取版本；同名外部程序身份未确认时记 `unverified`，入口触发 `ENOENT` 时归类为 `missing`。这样手工修复 PATH 或记录尚未生成时也能刷新。
- 只有运行期状态 `available` 放行；`missing`、`unverified`、`version-unknown`、`not-authenticated`、`invalid-output`、`probe-failed`、`probe-timeout` 一律拒绝且不启动子进程。运行期与安装器词表映射：安装期 `auth.state` 的 `authenticated` 对应运行期 `available`，`timeout` → `probe-timeout`，`unavailable` → `probe-failed`，`not-installed` → `missing`；`not-authenticated`、`invalid-output` 同名。
- 拒绝结果：`forge-devops` 以 `NO_READER` 返回，`detail.reason='IAM_CLI_NOT_READY'` 并带 `iamState` 与修复提示；`forge-gitee` 抛 `GiteeCliError`，`code='IAM_CLI_NOT_READY'`，带 `detail.iamState` 与修复提示。修复提示不包含凭据或用户名。
- 显式配置 `DEVOPS_API_KEY` / `GITEE_TOKEN` 等凭据不绕过该门禁：当前版本只要 IAM CLI 未就绪就拒绝，是否允许显式凭据单独放行需另行评审并修订本契约。
- 认证条数判定目前固定为 `credentials.length >= 2 && 全部 status=logged`（IAM CLI 输出不带系统名，按 DOP 与 Gitee 各一条假设）；接入第三个系统或只要求单一系统时需 IAM CLI 提供方确认后修订。
- 该门禁不改变 Forge 员工身份门禁：`forge-iam` 的当前员工会话检查仍在最前，不因 IAM CLI 状态被跳过或放宽。

### 5.2 设置页状态

- `GET /api/forge-engineering/iam-cli` 返回当前 IAM CLI 的安装位置、来源、版本、认证状态、修复提示与探测时刻；每次 GET 重新读取工具链记录并重新探测，不缓存旧结论，页面刷新或「重新检测」即可看到最新状态。同 profile、同执行器的并发探测共享一次进行中的请求（single-flight），完成后不保留结果缓存。
- `forge-devops` 与 `forge-gitee` 的配置快照 GET 在 profile 上下文可用时合并同一份 `iamCli` 状态；`forge-devops` 的保存 POST 与 `forge-gitee` 的保存 POST、自检 POST 返回的 `snapshot` 也合并同一份 `iamCli`，避免页面用响应覆盖状态后误报「已就绪」。
- IAM CLI 状态探测自身抛错时，HTTP 响应仍写入显式的 `probe-failed` / `ready:false` 结果（fail-closed），不能因缺少 `iamCli` 字段退回就绪。
- IAM CLI 未就绪时，设置页的就绪结论按未就绪处理并显示修复提示，不再显示「已就绪/验证通过」。
- 状态文案不显示令牌或用户名；`entry` 只在本机同源设置页展示。

## 6. 身份边界

- Forge 自身的员工身份门禁仍只经 `forge-iam`，不因本工具链改变；
- 三个 CLI 处理用户认证时优先读取/复用 `forge-iam` 的当前员工会话；取不到时按 CLI 自身登录逻辑完成认证；
- 安装器不读取、不传递、不落盘任何 CLI 令牌。

## 7. 验收

- 安装器单测：PATH 命中不装 profile、缺失才装、旧版 npm 全局更新、profile 副本清理、身份未确认（外部 `gh`）不就绪也不另装、`--version` 企业标记确认归属、低于已取证版本不按就绪复用、来源从 PATH 变为 profile 记 `installed`、移除失败记 `degraded`、保留原生安装不写工具链、`degraded` 不阻断、回执字段、dry-run 不写盘、重跑幂等；IAM CLI 认证状态覆盖已认证、仅登录一条凭据、空凭据、输出不可解析、探测超时与不可用，并确认记录不含用户名；
- 运行期门禁：IAM CLI 未就绪时 `dop` 与 Gitee 需要认证的调用零子进程并返回上述拒绝；就绪后放行；本地 git 读取不受影响；设置页状态端点每次 GET 重探测并渲染安装位置、来源、版本、认证状态与修复提示；
- `pnpm check`；
- 三平台实机：全新安装、PATH 已有旧版、PATH 已有新版、PATH 上是同名外部工具、registry 不可达、`postinstall` 失败、PATH 与 profile 并存时只保留一处。
