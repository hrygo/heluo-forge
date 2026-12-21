# 小原办公 IAM 命令行工具分发与会话选择方案

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-PLAN-036 |
| 文档名称 | 小原办公 IAM 命令行工具分发与会话选择方案 |
| 版本 | V1.29 |
| 文档状态 | 评审稿 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-11 |
| 门禁 | 按第 7 节核验实际安装包后，按平台记录可用性 |

跟踪事项：[Issue #658](https://github.com/hrygo/heluo-forge/issues/658)。方案与实现统一在 [PR #659](https://github.com/hrygo/heluo-forge/pull/659) 交付。

> 2026-12-09 状态更新：项目负责人裁决今后仅以带壳桌面应用发布（[Issue #826](https://github.com/hrygo/heluo-forge/issues/826)），本机 Web 版退役。`--session` 选项与 Web 回退已删除：`heluo-forge` 只读取桌面会话，带 `--session` 的调用在打开凭据库前返回 64。第 1 节的双账号示例、第 2 节的 Web 入口和第 3.1 节的选端表是当时的方案记录，不再对应当前实现；当前契约见 [IAM 模块设计 §5.5.2](../design/plugins/forge-iam.md#552-cli-访问规范与退出码)。Windows ARM64 同日起不受支持（[需求基线](../requirements/requirements-baseline.md) N12）：第 4.1 节“Windows 11 ARM64 上的原生 Node 安装器选用包内 Windows x64 启动器”与第 7 节对应的验收动作随之取消，登记器只按运行中的 Node 选择原生启动器，没有对应启动器的平台按 `IAM_CLI_TARGET_INCOMPATIBLE` 拒绝登记。第 7 节里涉及 Web 账号、两端选择优先级与 `--session` 的验收动作同样是当时的方案记录，不再执行；只涉及桌面会话的验收项随统一构建的桌面成品在目标终端取证，终端密钥预置、登录与计划续期的剩余证据归同一构建，不再挂在本机 Web 版或二次制包流程上（[#585](https://github.com/hrygo/heluo-forge/issues/585)）。

## 1. 产品目标

员工安装 Web 员工包或完成小原办公桌面版首次初始化后，新开的终端和从该环境启动的业务程序都能按名称调用 `heluo-forge`。普通调用优先选择通过安装与绑定校验的桌面版。两端分别登录 Web 账号 A、桌面账号 B 时，下例分别返回 B、A。需要固定账号来源的业务脚本使用显式选项。

```sh
# 默认读取可用的桌面身份；显式指定 Web 则固定读取 Web
heluo-forge auth whoami --json
heluo-forge --session web auth whoami --json
```

本方案交付用户级命令、安装登记和既有 IAM（统一身份认证）读取入口的会话选择。用户仍在所选产品中登录。身份快照可用于查询登录状态和主体，业务接口需要用户令牌时由受信程序单独取用。业务范围以[需求基线 §2](../requirements/requirements-baseline.md#2-范围边界唯一真源)为准。

关联文档包括定义会话与取票语义的 [IAM 模块设计](../design/plugins/forge-iam.md)，以及定义首启和运行时归属的[桌面壳设计](../design/services/desktop-shell.md)。

## 2. 编制依据与当前版本用法

| 核验对象（2026-12-04） | 证据与适用范围 |
|---|---|
| `73d044cb` 的已安装插件 | macOS、Node.js 24.21.0、DSH 0.2.2-rc.5。用 `dsh plugin --profile <name> add <tgz>` 分别安装到隔离的 `web` 和 `heluo-desktop`。两处均有 IAM 脚本，标准终端按名称查找命令未命中。本项覆盖 DSH 安装步骤和合成会话，成品员工包入口另行验收。[安装器](../../scripts/init-enterprise-plugin.mjs) · [凭据接入指南](../../packages/forge-core-iam/docs/credential-access.md) |
| 新语法与旧组件混装 | 五组身份查询中，`73d044cb` 能按桌面环境变量读取 B。在命令**末尾**追加尚未支持的 `--session desktop` 会退出 0 并返回 A，把该选项放在 `auth` **之前**则退出 64。父提交 `d937f2b4` 即使收到桌面环境变量也返回 A。两条记录使用同一隔离库中的不同合成主体。[当前解析逻辑](../../packages/forge-core-iam/bin/heluo-forge.mjs) · [父版本](https://github.com/hrygo/heluo-forge/blob/d937f2b4d13c7a9625804a921769ba4d82e13cb7/packages/forge-core-iam/bin/heluo-forge.mjs#L167-L193) |
| 已有覆盖与交付边界 | CLI 读取与四入口一致性的 73 项用例在上述基线通过。它们覆盖现有行为。用户级启动器、Windows 默认子进程调用、图形安装及企业 IAM 属于目标版本验收项。[CLI 用例](../../packages/forge-core-iam/test/cli-reader.test.mjs) · [读取矩阵](../../packages/forge-core-iam/test/read-paths-matrix.test.mjs) |
| 外部调用约束 | 对照 Node.js v24.21.0，Windows 的 `execFile()` 默认直接启动可执行文件，单独交付批处理脚本无法满足指南中的示例。进程通常继承父进程的环境，修改用户 `PATH` 后须从取得新环境的进程验证。[Node.js 子进程文档](https://github.com/nodejs/node/blob/v24.21.0/doc/api/child_process.md#spawning-bat-and-cmd-files-on-windows) · [Windows 环境变量](https://learn.microsoft.com/en-us/windows/win32/procthread/environment-variables) |

**现有版本的可用入口。** 以下适用于有 Node.js 24 的 macOS/Linux 终端，以及采用上述布局、支持桌面会话选择的版本。按实际登录端选择命令。企业 Host 自定义了存储目录或命名空间时，调用方须传入与 Host 一致的值。旧制品应查其随包指南。

```sh
profiles="${DSH_HOME:-$HOME/.dsh}/profiles"
iam_cli="node_modules/@heluo/forge-enterprise-bundle/node_modules/@heluo/forge-core-iam/bin/heluo-forge.mjs"

HELUO_IAM_DESKTOP=0 node "$profiles/web/$iam_cli" auth whoami --json
HELUO_IAM_DESKTOP=1 node "$profiles/heluo-desktop/$iam_cli" auth whoami --json
```

## 3. 目标命令契约

### 3.1 选择账号

```text
heluo-forge [--session web|desktop] auth whoami [--json]
heluo-forge [--session web|desktop] auth token [--json]
```

`--session` 是新增的全局选项，只接受放在 `auth` 前的两个独立参数，例如 `--session desktop`。参数缺值、重复、未知取值或放在子命令末尾均以 64 退出，在打开凭据库前报告用法错误。调用方只需选择产品形态，安装器负责解析对应 profile 和脚本位置。

| 调用上下文 | 选中目标 | 预期结果 |
|---|---|---|
| 显式 `--session web` 或 `--session desktop` | 参数指定的形态，优先于继承的环境变量 | 仅读取该形态。它的安装或绑定不可用时明确失败 |
| 省略选项，`HELUO_IAM_DESKTOP=1` | 桌面 | 固定查询桌面 Host 对应的会话，绑定不可用时退出 4 |
| 省略选项，桌面变量未设或不等于 `1` | 按桌面、Web 的顺序校验 | 桌面安装与绑定通过校验即选桌面；仅当桌面未通过才检查 Web；两端均未通过时退出 4 |
| 所选端已退出，另一端仍登录 | 仍为所选端 | 存储可读时 `whoami --json` 返回 `status: signed-out`、`signedIn: false`，取票退出 2 |

自动选择只以安装登记、配置与 Host 绑定回执为依据，在接触凭据前完成；Host URL 不参与选端。显式选端或继承桌面环境时只校验指定端。选定后，不因未登录、调用环境冲突、取票失败或在途绑定失效而换端。

### 3.2 输出、错误与调用边界

- `whoami --json` 返回现有字段。已登录判据是预期的 `status`、`signedIn`、`principal.issuer` 与 `principal.subject`。退出 0 表示读到了快照。姓名和部门通过获授权的业务数据源获取。
- `auth token` 成功时 stdout 只有一行访问令牌。保留现有 `auth token --json` 的兼容行为，其成功输出仍是一行原始令牌。失败时 stdout 为空，错误写入 stderr，携带 `--json` 时沿用 `{"error":{"code":"…","message":"…"}}` 结构。调用方按退出码和错误码分支。
- 命令行登记只回答「新终端能否按名称执行」。POSIX 上以两类证据判定：安装器自己写入的启动片段，或桌面壳已核验的登录 shell PATH 直接包含目标目录。两者都不成立时保留需用完整路径的结论和「复制命令」入口；登记本身与 PATH 结论分离，登录 PATH 不可得或启动文件不可管理不影响登记。
- 已有退出码保持为 0（读取成功）、2（取票时未登录）、3（需重新认证或令牌不可用）、4（目标、凭据或 Host 不可用）、64（参数错误）。启动器新增的诊断按原因区分为 `IAM_CLI_TARGET_UNAVAILABLE`、`IAM_CLI_TARGET_INCOMPATIBLE` 和 `IAM_CLI_BINDING_MISMATCH`，均对应 4。IAM 已有错误按原契约转交。
- `whoami` 始终只读本地会话。离线取票保持现有 30 秒边界。只有调用方显式设置 `HELUO_FORGE_IAM_URL` 时才走选中形态的本机 Host 桥，由 Host 按需刷新、CLI 回读核验。地址错配、不可达、刷新或登出结果未确认时，按现有规则失败，不取另一端或旧令牌。[凭据接入指南 §3.1](../../packages/forge-core-iam/docs/credential-access.md#31-独立进程heluo-forge)
- 既有 `client-secret set` 和 `client-secret replace` 保留原语法和专用管理入口。`--session` 只作用于 `auth`。用户级入口在已确认绑定的安装中按既有环境选择目标，原样转交管理参数与标准输入，写操作不自动重试。首次部署仍由员工安装器按明确的 profile 路径和预置配置执行。脚本、日志、安装收据和诊断均不记录令牌或密钥。产品内 Agent 沿用身份自查与受信业务组件取票的既有边界。[凭据接入指南 §9](../../packages/forge-core-iam/docs/credential-access.md#9-管理员预置与轮换-iam-客户端密钥) · [现有工具策略](../../packages/forge-core-policy/src/store-protection.mjs)

## 4. 安装、调用与版本绑定

### 4.1 一个用户级入口，两份独立登记

本稿选用一份仅依赖 Go 标准库的薄启动器，按现有分发矩阵生成 macOS arm64、Windows x64、Linux x64 和 Linux arm64 制品。Windows 11 ARM64 上的原生 Node 安装器选用包内 Windows x64 启动器，实际运行通过后才登记。终端不需安装 Go。启动器的职责限于选择安装、核验绑定、按参数数组调用 Node 及转交本次结果。身份、令牌、凭据加密和刷新逻辑继续由现有插件负责。桌面使用载荷中的独立 Node，Web 使用安装器核验过的 Node 绝对路径。[Go 标准库进程接口](https://pkg.go.dev/os/exec) · [Windows 11 ARM 仿真](https://learn.microsoft.com/en-us/windows/arm/apps-on-arm-x86-emulation)

| 平台 | 用户级命令 | 登记目录 |
|---|---|---|
| macOS | `$HOME/.local/bin/heluo-forge` | `$HOME/Library/Application Support/HeluoForge/cli` |
| Linux | `$HOME/.local/bin/heluo-forge` | `$HOME/.local/share/heluo-forge/cli` |
| Windows | `%LOCALAPPDATA%\HeluoForge-CLI\bin\heluo-forge.exe` | `%LOCALAPPDATA%\HeluoForge\cli` |

标准 Web 员工安装器仅登记 `web`，小原办公桌面首启仅登记 `heluo-desktop`，对外选择值分别为 `web`、`desktop`。自有 App、临时 UAT 和自定义命名的 DSH profile 继续使用各自安装目录中的入口。调用方显式指定 `DSH_HOME` 时，登记必须属于同一个物理根目录。相对值按调用进程的工作目录解析。同一物理 profile 的路径别名可用于 Host 确认、修复或撤销，包括大小写不敏感卷上的大小写别名。来自不同根目录的安装不得静默接管已有目标。macOS 和 Linux 的登记目录、共享入口和安装锁都以同一个用户主目录为基准。未设置 `HOME` 时采用系统账号的主目录，显式设置时须提供绝对路径。Linux 的 `XDG_DATA_HOME` 仍按凭据包规则参与凭据目录选择。

安装成功和凭据绑定生效分别取证。记录按职责归属安装器和 Host。

| 记录 | 写入方与时机 | 内容及用途 |
|---|---|---|
| 用户级安装登记 `web.json` 或 `desktop.json` | 安装器核验制品成功后原子发布，并在 profile 保存同一份 `.heluo-iam-cli-target.json` 供 Host 读取 | 格式 `schema: 2`，含形态、安装代号、profile 的物理路径、DSH 根目录的文件系统标识 `profileRootIdentity`、Node 的绝对路径、安装证据文件及 IAM 入口摘要。脚本位置按固定包内相对路径推导 |
| profile 内的当前绑定代号 `.heluo-iam-cli-binding.json` | 内置凭据插件每次激活时原子更新 | 唯一指定当前回执。更新代号后，旧激活只能写入自己的回执 |
| profile 内的绑定回执 `.heluo-iam-cli-binding-<bindingId>.json` | 内置凭据插件在对应 Host 启动、企业 IAM 就绪且实际策略核验通过后原子写入 | 格式 `schema: 2`，含安装与绑定代号、凭据目录和密钥目录的规范路径及文件系统标识、service、account prefix、配置与生效策略指纹。回执缺失时本次绑定保持待定 |

启动器、Host 回执、受管写入、安装修复与撤销均核对登记所保存的 DSH 根目录标识。其他根目录即使沿用原路径、大小写或本地登记副本也无法接管新格式登记。同一根目录仅改变大小写时可按标识修复或继续撤销。`profiles` 及具体 profile 均须为实际子目录，大小写不敏感卷上的同一 profile 在下一次 Host 激活时切换绑定代号。

共享启动器升级后继续接受另一端现存的 `schema: 1` 登记。处理两份旧登记时，安装器要求内容一致且使用原登记的实际路径。旧格式绑定无法更新时，Host 持锁撤销绑定代号并保留两个安装登记副本，供安装器修复或卸载。无法撤销代号时中止挂载。可确认归属时，安装器先在用户级登记保存物理根标识并保留旧安装代号，再发布两份新代号。迁移中断后，原根目录可凭标识和既有代号继续修复或撤销。归属有歧义时保留原有登记，待恢复原路径和证据后处理。

凭据插件激活受管 profile 时先更新绑定代号，再发布对应回执，正常退出时保留当前代号和回执。读取登记、核验目录、获取绑定锁或更新代号发生 I/O 错误时，凭据服务仅在能确认旧绑定不可用时继续挂载。有其他进程持绑定锁且代号文件尚未出现时，中止本次挂载，待写入完成后可重新启动。撤销有效的本地登记必须持绑定锁。

启动器核对绑定代号、回执、登记和配置指纹。指纹覆盖 profile 清单、DSH 生成的空根、profile 与 DSH 根的补丁层，以及实际载入的全部 profile 已装组合包清单和声明的补丁。可编辑补丁使用锁定宿主的解析器核验，含 Cordis 表达式节点时拒绝发布。锁定宿主交付的组合包和受管 `@heluo/forge-enterprise` 组合包保留原有表达式支持。官方组合包须能确认来自锁定宿主安装。

`$DSH_HOME/cordis.patch.yml` 存在时须在 Host 启动前稳定。该文件缺席且 `$DSH_HOME` 的目录时间戳在启动期间变化时，凭据插件按其余已核验的层重算组合配置，再与 DSH 根 Include 实际挂载的配置比较。两者一致时以缺席状态登记；不一致或无法核对时，本次启动不发布回执。

受管凭据插件挂载时确定数据目录 `D` 与密钥目录 `D.keys` 的实际路径，守卫从挂载时保护这两个路径。工具参数命中存档指纹时，守卫核对直读 CLI 按环境变量或平台默认值解析的当前目录。若该目录与 Host 不一致或无法确认一致，同时按文件名和目录名拒绝直接访问。无可用 CLI 绑定时，保护范围继续生效，存储仍按需初始化。准备发布回执时可预留空目录。启动器核对配置路径与规范路径对应的目录标识，并向凭据子进程传递规范路径。父目录别名重指向、目录重建或旧格式回执均需由当前版本的 Host 重新确认。

用户可改的配置来源须在本次 Host 启动前稳定。运行中改动配置后，用对应 Host 重启确认。发布回执前，凭据插件核对同一 profile 的企业底座与 IAM 服务已就绪，并核对实际挂载的 `heluo-policy`。这里不要求用户已登录。有效回执在 Host 正常退出后仍可用于离线读取。生效策略的实际模块入口及源码须与底座交付物一致，指纹包括装配取票门禁的 pipeline。缺少该指纹的旧回执必须由 Host 重新确认。外部 CLI overlay、活动动态 YAML、未识别的组合来源、配置改变、策略不匹配或挂载失败均不能发布可用回执。指定该端的命令返回 4，提示检查对应 Host 或修复登记。默认选择按 §3.1 执行。登记和回执保留路径、凭据定位参数及摘要。

`DSH_HOME` 和 profile 定位安装。身份隔离取决于凭据目录、命名空间及会话形态，UAT 与正式安装应使用不同的凭据绑定。仅更换 `DSH_HOME` 仍可能读到同一份同形态记录。[安装证据](../../scripts/init-enterprise-plugin.mjs) · [实际凭据配置与服务发布](../../packages/forge-core-credentials-keychain/src/index.mjs) · [随包 Node 定位](../../services/forge-desktop/src/layout.mjs)

### 4.2 选择必须在接触凭据之前确定

```mermaid
flowchart TD
    Installer["Web 安装或桌面首启"] --> Registration["登记本端 profile、Node 与脚本摘要"]
    Registration --> Activation["所选 Host 启动并写入当前绑定代号"]
    Activation -->|写入失败| Revocation{"能否确认旧绑定已失效？"}
    Revocation -->|能| CliDisabled["仅停用该端 CLI"]
    Revocation -->|不能| HostFailure["凭据插件中止挂载"]
    Activation -->|企业 IAM 就绪且策略匹配| Receipt["发布对应代号的凭据绑定回执"]
    Caller["终端或业务进程调用 heluo-forge"] --> Select{"显式指定或继承桌面环境？"}
    Select -->|是| Verify{"指定端通过安装与绑定校验？"}
    Select -->|否| Desktop{"桌面通过安装与绑定校验？"}
    Registration -.-> Verify
    Receipt -.-> Verify
    Receipt -.-> Desktop
    Desktop -->|否| Web{"Web 通过安装与绑定校验？"}
    Verify -->|是| Env{"固定目标；核对调用环境"}
    Desktop -->|是| Env
    Web -->|是| Env
    Verify -->|否| Reject["退出 4，stdout 为空"]
    Web -->|否| Reject
    Env -->|否| Reject
    Env -->|是| IAM["用登记的 Node 执行 IAM 脚本"]
    IAM --> Review{"返回前再次核对安装与绑定"}
    Review -->|证据有效| Output["转交本次 IAM 结果"]
    Review -->|证据变化| Reject
```

1. 构建端从最终企业 tarball 提取 IAM CLI 入口摘要，写入员工清单。前置选择语法由独立回归和成品双账号验收覆盖。安装器核对制品、安装证据及入口字节后写登记。启动器根据 §3.1 核对候选 profile 的运行时、安装证据、入口摘要及当前绑定，并固定本次目标。安装过程无需读取员工身份来判断版本。
2. 使用已核验的 Host 回执中的目录和命名空间。调用方传入的 `HELUO_FORGE_STORE_DIRECTORY`、`HELUO_FORGE_KEYCHAIN_SERVICE`、`HELUO_FORGE_KEYCHAIN_ACCOUNT_PREFIX` 与所选 Host 的有效绑定一致时继续，冲突时退出 4。账号登出、令牌续期和密钥轮换仍由 IAM 处理。
3. 以核验过的 Node 和 IAM 脚本执行 `auth`，**始终把已选形态放在 `auth` 之前传给插件**，包括调用方没有显式选项的情况。新插件也严格解析同一前置语法。无法识别时在读取凭据前失败。禁止重试一次删去选项，或退化为仅设置旧环境变量再调用。
4. 安装器在变更本形态包之前撤下其可用登记，核验新包后再发布。已有登记无法撤下时，安装器在写入插件前停止。该形态没有登记时没有可撤下的内容，登记锁被占用不中止安装，登记在安装后补做并给出结论。同一用户的安装与卸载在独立的启动器锁下更新共享命令及 PATH。锁内记录持有进程号。持有进程已退出，或该进程号当前所属进程的启动时间比锁的创建时间晚两秒以上时，锁视为遗留：Windows 会立即重新分配进程号，晚于锁启动的进程不可能是取锁的一方。启动时间无法读取、晚于当前时间，或只比锁的创建时间晚不到两秒时，锁按在用处理，不回收。登记未变化时只回收这类遗留锁。取不到锁时，安装器与桌面壳在首启日志记下锁名、属主进程号及两者的时间，不含路径。实际发布或撤销登记持短锁，短锁覆盖登记读写。一次 `auth` 调用固定一对安装、绑定代号。返回前再次核对指纹，在与发布、撤销共用的登记锁内复核登记、绑定代号和物理目录。登记锁忙或任一证据失效时丢弃本次输出并退出 4。执行环境禁止写登记目录时无法加锁：此时不创建锁，改为按同一组登记、绑定与物理目录证据复核后返回，复核不通过仍丢弃输出并退出 4。成功采用结果后释放登记锁，再按原输出字节和退出码返回，诊断写入 stderr。
5. 用户级 `client-secret set/replace` 保持原有的管理选端方式。启动器调用受管管理入口，IAM 脚本在读取 stdin 前确认所选凭据包提供受管写入接口。收完 stdin 后，写入进程获取所选端的安装维护锁和 Host 绑定锁，复核登记、安装回执、IAM 入口、绑定、命名空间、物理目录及输入指纹。SQLite 取得写事务后，进程在写入专用记录前再次复核。等待 stdin 期间可进行安装维护或 Host 激活。旧入口不支持受管协议、缺少受管写入接口、提交前证据变化或锁被占用时退出 4，原记录保留。受管入口认得命令但参数错误时退出 64。

登记与摘要用于识别误配置、损坏和版本混装。同一操作系统账号下能够改写启动器和登记的进程仍处于现有本机信任边界内。Host 的桥接鉴权和 IAM 授权继续独立执行。[凭据存储说明](../../packages/forge-core-credentials-keychain/README.md)

### 4.3 可发现性、修复与卸载

- **安装与首次启动。** 命令行启动器随统一员工包交付。Web 在企业插件安装核验成功后登记。两段式交付携带更新前撤销登记所需的助手。桌面在首次初始化时登记，在已有有效安装标记的启动中核对和修复登记。自动登记和修复无需用户操作。失败记录错误码，工作台继续启动。托盘「修复命令行工具」显示登记状态。无托盘时从窗口的「帮助」菜单进入。用户主动修复后显示结果。需要完整路径时，可复制能在当前平台终端执行的检查命令。指定端尚无 Host 回执时，命令提示启动对应 Host。Web 和桌面各自管理本端登记。
- **用户 PATH。** Windows 按不区分大小写的变量名读取安装环境，并使用系统生成的当前用户新进程环境核对 `Path`，包含已保存的变量展开值。产品入口会被在先的同名命令遮挡时，保留原值并提供绝对路径。否则将产品私有 `bin` 目录幂等加入当前用户的 `Path`，保留原值和顺序。macOS/Linux 优先使用 `SHELL`。变量缺失时，桌面壳和安装器读取系统账号的登录 shell。登录 PATH 未得到核对时，桌面提供绝对命令。Linux 原生启动器在缺少 `HOME` 时通过系统账号数据库查询主目录，支持由 NSS 提供的账号。识别到 zsh 或 bash 后写入幂等启动片段，沿用已存在的 `$HOME/.local/bin` 元素。PATH 未设置或为空时，片段只加入产品目录。修复时更新可识别的旧片段，最后一端撤销时按归属清理新旧片段。写入每个启动文件前先记录片段归属，保存失败时保留对应文件并提示手动设置。遇到受管配置、zsh 启动目录不明或存在可能覆盖 PATH 的 `.zlogin`、其他 shell、同名第三方入口时，提供安装绝对路径和对应的配置办法。验收使用新登录环境。已有 GUI 程序或有独立 PATH 的服务可配置绝对入口。
- **重装与升级。** 安装器先核验启动器协议并发布两份安装登记。桌面 DSH 升级或托盘重置须先取得安装维护锁并撤销该端登记，再归档旧 profile。锁忙时原 profile 和首启记录保留。替换共享入口前记录新旧二进制的摘要和文件标识，替换完成后确认新归属，再设置 PATH。中断后的修复或最后一端撤销按现存文件的摘要识别归属。兼容当前登记、回执和受管写入协议的较新启动器可继续共用。修复时按启动器协议和账号主目录查询修订号识别旧启动器。同一员工包版本也能升级旧入口，兼容的较新版本可继续共用。共享文件缺失时，仍安装的任一形态可用自己的同协议资产恢复。修复缺失或不一致的登记使用新的安装代号，旧回执不再被采纳。成功登记以实际可执行、可发现及无凭据的版本契约核验为准。
- **用户级卸载。** 员工包安装器提供独立的 `--unregister-cli --profile <name>` 模式，可在已移除插件或桌面应用后，从员工包运行。撤销仅清理命令行登记，不移除受管底座或凭据。受管底座沿用其安装维护流程。Windows NSIS 在当前用户以普通权限卸载时，调用应用随附的 `cli-maintenance` 助手，按登记中的运行时确认归属，包括发布登记后中断 PATH 设置的安装。此助手独立于员工资产，兼容旧员工包和没有内置员工资产的应用。没有匹配登记时正常完成，员工包命令报告 `unregister-skipped`。撤销先移除 profile 内登记，另一端仍登记时再删除本端用户级登记并保留共享命令。最后一端在共享入口和专用 PATH 均清理后删除用户级登记。清理中断时保留归属记录。助手文件缺失、无法启动或返回失败时，NSIS 卸载工作进程在删除安装文件前以非零状态退出，同一安装可重试。清理助手在后台运行。图形卸载失败时提示关闭相关终端再试，静默卸载通过进程状态和安装目录核对结果。系统登记的静默入口在启动临时工作进程后独立退出，实际卸载结果通过安装目录和卸载登记核对。通用 bin 目录及其他程序的 PATH 保留。 [NSIS 退出状态](https://nsis.sourceforge.io/Docs/AppendixD.html#D.1)
- **绕过用户级卸载与版本回退。** 直接使用 `dsh plugin remove`、手工删除 profile、拖走 macOS App 或系统级卸载 Linux deb 时，用户回调无法保证执行。指定已移除的目标时退出 4，不换端；普通调用按 §3.1 选端。残留登记由该用户的修复或撤销入口清理。系统卸载程序不得遍历所有用户目录。管理式回退到旧插件前先撤销相应登记，旧版继续使用随包指南中的入口。上述操作均保留用户凭据资料。

## 5. 方案取舍

| 方案 | 收益 | 成本与处置 |
|---|---|---|
| 文档给出实际 profile 的 Node 命令 | 当前版本即可使用，独立于启动器实施 | 调用方需定位 Node、插件与会话，作为第 6 节第一步交付 |
| 用户级启动器、默认桌面优先、支持显式选端 | 同一套命令可从终端或无 shell 的子进程按名称调用。只有桌面未通过安装或绑定校验才检查 Web | 增加一套构建时工具链与四份目标制品；业务脚本按需通过 `--session` 固定账号。本稿采用此方案 |
| POSIX 脚本加 Windows 专用启动器 | 可以少交付三个 POSIX 原生制品 | 需维护两份选择与错误转交实现。单独在 Windows 提供 `.cmd` 还会改变已有 `execFile()` 调用方式 |
| 默认跟随首次注册或最近登录 | 部分桌面用户可以少输入一个选项 | 另一个产品的安装或登录会改变脚本所用账号，无法满足固定身份的验收条件 |

## 6. 实施顺序与产物

| 批次 | 交付与改动位置 | 退出条件 |
|---|---|---|
| 1．当前版说明 | 在[凭据接入指南](../../packages/forge-core-iam/docs/credential-access.md)整理 Web、桌面、运行时及自定义目录示例，与开发者入口 [issue #260 第 4 节](https://github.com/hrygo/heluo-forge/issues/260)保持同一版本口径 | 示例在对应已安装的 profile 中能查到预设合成账号。当前用法与目标语法分开标注 |
| 2．IAM 命令契约 | 修改[插件 CLI](../../packages/forge-core-iam/bin/heluo-forge.mjs)，复用已有会话判定和读存储端口。在[内置凭据插件](../../packages/forge-core-credentials-keychain/src/index.mjs)接入实际绑定的发布与失效。同批更新[工具策略](../../packages/forge-core-policy/src/store-protection.mjs)对原生命令名及新语法的判定，扩充[CLI 回归](../../packages/forge-core-iam/test/cli-reader.test.mjs)、[读取矩阵](../../packages/forge-core-iam/test/read-paths-matrix.test.mjs)和[策略用例](../../packages/forge-core-policy/test/store-protection.test.mjs) | 前置选项及冲突处理确定。Windows 和 POSIX 上，Agent 身份自查放行，Agent 直接取票仍受原有约束。既有业务调用、管理命令、离线读取和桥接通过回归 |
| 3．启动器与员工包 | 独立工具拟置于 `services/forge-cli-launcher/`。构建端锁定 Go 工具链，产物附目标平台、架构、版本和摘要。接入[员工包构建](../../scripts/build-employee-package.mjs)、[交付脚本](../../scripts/lib/delivery.mjs)（原 `scripts/release-delivery.mjs`，已迁入 `scripts/lib/`）及[企业插件安装器](../../scripts/init-enterprise-plugin.mjs)，保证安装脚本及辅助文件随包完整 | 从成品员工包离线完成登记。缺文件、错误架构、错版本、同名冲突均有可观察结果。记录各制品实际体积与构建耗时 |
| 4．桌面和平台交付 | 通过[桌面载荷暂存](../../scripts/stage-desktop-payload.mjs)消费员工包。在[桌面装配](../../services/forge-desktop/src/main.mjs)、[首启流程](../../services/forge-desktop/src/first-run.mjs)和[安装包构建](../../scripts/build-desktop-installer.mjs)接入登记与撤销。把目标架构的启动器列为员工包摘要清单和桌面首启检查的必需项，已有首启标记也须核验 CLI 登记 | 同次构建的员工包与桌面包可追溯。包内缺项、架构错误或已装入口丢失可区分并修复。完成第 7 节相应行，再在[模块验证记录](../design/verification/forge-iam.md)登记平台、版本、证据及余项 |

## 7. 产品验收

所有身份和令牌断言使用隔离环境、同一凭据库中的两个已知合成身份，或受控模拟身份服务。测试记录实际命令、退出码、身份匹配或令牌匹配的布尔结果。平台交付状态分别登记。

| 场景 | 验收动作及通过条件 |
|---|---|
| 新装与普通调用 | 用实际员工包或桌面安装包完成初始化，新终端按名称运行。macOS/Linux 另测缺少 `SHELL` 的桌面启动、缺少 `HOME` 的原生调用、空 PATH 及旧片段修复。只装桌面的机器在无系统 Node 的环境中，普通调用查到桌面账号。Windows 安装路径含空格，独立 Node 程序以 `execFile('heluo-forge', ['auth', 'whoami', '--json'])` 取得同一预设主体。Windows 11 ARM64 使用原生 Node 验证包内 x64 启动器。使用旧进程环境启动安装器时，确认持久化 Path 中的同名冲突仍可识别 |
| 两个账号与选择优先级 | Web 为 A，桌面为 B，交换安装顺序。两端均通过校验时，普通终端默认返回 B，显式选 Web 返回 A。桌面登记移除或回执失效时，普通调用返回 A，显式桌面或继承 `HELUO_IAM_DESKTOP=1` 的调用退出 4；桌面校验恢复后默认重新返回 B。显式 `--session web` 优先于环境变量。成功时核对 `status: ready`、`signedIn: true` 和预设的 `principal.issuer`、`principal.subject` |
| 错误语法与混装 | 缺值、重复、后置及未知选项退出 64。显式选中的安装为旧插件、未登记目标或入口被替换时按 §3.2 退出 4，stdout 为零字节 |
| 已退出与不可读 | 所选端退出、另一端仍在线时，已初始化存储中的身份查询显示已退出，取票退出 2。未初始化或无法打开存储时退出 4。核对 stderr 中的原因 |
| 绑定切换与离线读取 | 冷安装无 Host 回执时，指定该端退出 4。首次挂载发布后，关闭 Host 仍可离线读同一账号。编辑目录或命名空间、重指向父目录别名、重建数据或密钥目录后，显式查询该端在对应 Host 重新确认前退出 4 且 stdout 为空。查询开始后所选端发生变化时丢弃本次结果。另测调用方传入冲突目录、旧格式回执及来自另一 `DSH_HOME` 的登记 |
| 客户端密钥管理 | 在相同绑定下从 stdin 预置合成密钥，由 Host 读回。输入尚未结束时切换 Host 绑定或开始安装维护，命令退出 4 且旧记录保持原状 |
| 令牌与 Host | 两端分别核对合成令牌。覆盖离线剩余 30 秒的拒绝、正确 Host 成功、桥接地址错配或不可达时失败，以及未确认的登出或刷新。成功 stdout 精确一行，失败 stdout 为空。Agent 身份自查和既有取票限制对新入口同样生效 |
| 注册生命周期 | 两种安装顺序各验证一次重跑、升级和单端卸载。相对及等价 `DSH_HOME` 路径可用于修复，等价路径可撤销。正常修复清理已退出进程遗留的锁和进程号已被重新分配的锁，并保留在用的锁；进程号被重新分配时，该进程号当前所属的无关进程不受影响。该形态没有登记时，登记锁被占用不中止首启，首启日志记下锁与属主。启动器替换前后中断均可修复或撤销。验证 Windows 在 PATH 设置中断或启动器短暂被占用时按应用归属清理。指定已卸载端明确失败，另一端仍可显式调用。保留第三方同名文件、用户配置与凭据库 |
| Windows NSIS 成品卸载 | 使用完整的当前用户安装包，分别执行图形卸载和 `/S` 静默卸载。清理期间没有额外控制台窗口。成功时核对桌面登记、受管入口和用户 `Path` 按归属清理。让清理助手启动失败或持续占用启动器，图形卸载给出可重试提示，静默卸载无需确认且工作进程以非零状态退出。安装文件和卸载登记仍可用，解除占用后重试完成。 |

受管 profile 的绑定代号写入失败时，验收记录分别核对凭据插件挂载、Host 登录及恢复后的 CLI 结果。隔离用例区分可确认旧绑定失效与无法确认的故障；目标机的权限与文件占用场景仍待核验。[IAM 模块验证记录](../design/verification/forge-iam.md)

## 8. 待确认与放行

| 事项 | 责任 | 截止门禁 |
|---|---|---|
| 普通身份与取票调用优先选择已确认的桌面，显式选端固定目标 | 项目负责人 | 2026-12-04 确认，按第 7 节验收 |
| Go 启动器与随包构建 | 实施者提交实测，项目负责人核对 | 与实现一并评审 |
| 对应平台的用户 PATH、随包运行时、无 shell 调用、升级与卸载是否满足验收表 | 实施者提交实测，项目负责人核对 | 各平台声明启动器可用前。缺少成品证据的平台保持待验 |
| 企业真实 IAM 和目标业务接口能否接受该用户令牌 | 项目负责人按获授权的企业测试条件核验 | 声明企业联调结果前。隔离试验只证明本地选择与传递契约 |
