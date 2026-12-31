# 河洛桌面壳详细设计

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-DESIGN-025 |
| 文档名称 | 河洛桌面壳详细设计 |
| 版本 | V0.8.0 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | DSH 平台组（代拟） |
| 负责 | 平台组（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-18 |
| 门禁 | G2 |
| 模块状态 | 可用（设计阶段；实现与验证见设计索引 §2.2） |

> 编制依据：实施计划 [CORP-DSH-PLAN-026 §4.3](../../plans/2026-11-19-desktop-bundle-packaging.md#43-p2-壳工程核心实现与-windows-x64-打包g2)。已核验（2026-11-23 及 2026-11-26 离线包核验 `@deepseek-ai/dsh` 0.2.2-rc.5）：`lib/bin.js` 导出 `runCli({ packageManager })`、`@deepseek-ai/dsh-web-app` 的 `--host`/`--port`/`--no-open` 与 stdout `dsh web: <认证地址>` 行、`node-addon-require-builtin-darwin-arm64@0.1.10` 的 Electron 指纹白名单含 `44.7.0`（`{43.0.0, 44.0.0, 44.7.0, 44.11.5, 45.0.0-alpha.6}`）；以及仓库安装器 `scripts/init-enterprise-plugin.mjs`、私版 tgz 经 `dsh.bundle.patch` 随包携带配置的装载方式。本机 macOS 开发构建已证实 Electron 44.7.0 自承载启动内嵌 dsh、随包 pnpm 安装企业插件及内嵌 Node 下 `node:sqlite` 凭据写入。未核验：Windows 与 Linux 自承载及 `node:sqlite` 实机表现、独占 profile `heluo-desktop` 与固定端口的真机表现、三平台实机安装与打包链。按项目负责人 2026-11-23 的决定，本模块的实现先于计划 P0 探针进行，上述未核验项以计划 P0 探针结论为准。按项目负责人 2026-11-24 的决定，本目录先建立 `package.json` 并标「状态：可用」，Electron 跨平台运行与打包链的验证后置；「可用」指模块、用例与清单已具备，不表示可分发。内置运行时部分以 2026-11-26 在同一锁定版上的本机实测为依据（上游 `web` profile 补丁层里的相关两行、已发布包导出的载荷布局函数、Electron 44.7.0 Node 模式下的到达性），记录见 [验证记录](../verification/desktop-primary-runtime.md)。按项目负责人 2026-11-26 的决定，壳不再与终端 CLI 共用 `web` profile，改为独占 `heluo-desktop` profile 并监听固定端口 30810，终端 `dsh web` 是否带企业插件由员工包内的启动器决定。端口固定的原因是窗口的本地存储按源隔离而源含端口：端口交由系统分配时，草稿、快捷键等状态每次启动都会重置。profile 归属依据上游 `apps/desktop`（`dsh-v0.2.2-rc.5`）的规则：Electron 应用独占 `$DSH_HOME/profiles/desktop`，与 CLI 只共享 `$DSH_HOME` 下的产品数据，不共享可执行包、插件激活、锁文件与 `node_modules`。安装包的装载布局以 2026-11-27 在同一锁定版上的本机实测为依据（macOS arm64：`--dir` 构建、构建期对归档的逐文件核对，以及以打出来的应用包为准的运行层核对，含原生库加载、ripgrep、pty 与 Office 引擎的真实转换），记录见 §10；Windows 与 Linux 上的构建、安装与运行未验，见 §12。
>
> 关联文档：[总体架构](../../architecture/platform-architecture.md)、[需求基线](../../requirements/requirements-baseline.md)、[设计索引](../README.md)、[公版插件、企业私有包与官方 DSH 集成方案](../../architecture/public-enterprise-bundle.md)、[工程开发与发布约定](../../engineering/development-conventions.md)、[DSH 插件高阶规范](../../engineering/dsh-plugin-conventions.md)。

## 1. 结论

桌面壳是自有的 Electron 应用。主窗口加载本机 `dsh --profile heluo-desktop`，应用在系统支持时驻留托盘。在 profile 上，壳只创建、安装、启动并读写 `heluo-desktop`：profile 设置和企业 IAM 授权独立保存，DSH 工作会话保存在 `$DSH_HOME` 顶层。其他 profile 不读不写。壳调用官方 DSH 运行时，管理 dsh 子进程、窗口导航与权限、首启资产装载、企业登录、退出、窗口外观及应用内更新，并把做过的事按时间写进应用数据目录下的事件日志。判断逻辑位于可离线测试的模块，装配层通过注入 Electron 接口接受测试。

应用随包携带上游的内置运行时：独立 Node.js、pnpm、CPython 与 Office 创作库组成的一份可搬迁载荷。壳对它只做一件事——把它的位置交给 `heluo-desktop` profile；读取、安装与运行都由上游自己的工具完成，企业底座的补丁层只是让上游 `web` 模板里的那两行对这个 profile 生效。

安装包里，内嵌运行时整棵收在应用归档 `app.asar` 一个文件里，安装器不再为它的三万多个文件逐个落盘。归档里只有运行需要的闭包：暂存只留目标的一个 Office 引擎，并把一方包各自嵌着的同版本依赖合并为一份；第三方包的开发用件不进归档。留在归档外的只有两类：运行时交给操作系统的东西（原生库、可执行程序、原生进程要读的目录），以 `app.asar.unpacked` 的名义按原相对路径解包在归档旁；以及不参与壳自身运行的内置运行时、品牌资产、员工包与随包 Pulsar SDK，按暂存时的样子随包。构建在打包之后把归档与暂存树逐文件核对；还要求新版首启核验器及工作台门禁补丁为归档内的常规文件，逐字节匹配源码。校验失败即停止构建。许可与声明文件不随包：暂存阶段按文件名从闭包与内置运行时里删除，这是项目负责人的裁决，再分发许可对保留许可文本的要求因此未满足（见 §12）；随包 Pulsar SDK 的原作者许可与声明文件除外，按 SDK 整包原样保留。Windows 的载荷把标准库的纯 Python 打成一个归档，并在桌面壳交出的位置上被使用，不复制到 Harness home。

进入可分发状态仍须完成计划 P0 与 P2–P4 的跨平台验证：Windows 与 Linux 自承载及凭据存储、内置运行时在 Windows 与 Linux 上的载荷构建与运行、独占 profile `heluo-desktop` 与固定端口的真机表现、第三方组件再分发许可书面结论与三平台安装包验收。在此之前已接入的 CI 构建产物仅作内部构建验证，不可对外分发。

## 2. 目标与非目标

**目标**

- 自有壳以「小原 Work」呈现窗口、托盘和启动状态，内嵌锁定版 dsh 运行时。
- 壳只读写 `heluo-desktop` profile：profile 设置和企业 IAM 授权独立保存，DSH 工作会话保存在 `$DSH_HOME` 顶层。
- web 服务只绑定 `127.0.0.1` 的固定端口 30810，窗口的源跨启动不变。工作区只加载本机服务，企业认证在壳控制的独立视图完成。
- 首启校验并装载工作台所需的企业资产。可选小原AI助手的安装结果独立记录。
- 随包携带内置运行时并交出其位置：员工机器上没有 Node.js 或 Python 时，Office 创作技能与工作区依赖查询照常可用。
- 内嵌运行时以一个归档文件随包：安装器逐文件写入的数量不随运行时闭包的文件数增长，只与必须落盘的那部分有关。
- 关窗只是收起窗口，运行中任务继续执行。退出只从明确要求它的入口发生（托盘「退出」、系统的退出命令、更新交接），先停本机服务再离开，不再确认。
- 从随包配置的企业更新源检查、下载并校验桌面更新。普通更新从工作台右上角处理，强制更新在启动工作台前处理。交接动作按平台和安装形态显示，见 §11.1。
- macOS 与 Windows 使用无边框窗口：系统标题栏隐藏，最小化、最大化（macOS 为缩放）与关闭是系统的原生按钮，叠在内容上，页面为它们留出位置。macOS 上窗口顶边整条与侧栏为红绿灯让出的空间都是拖拽区，系统的双击在此缩放窗口，再次双击还原。Linux 使用系统窗口框架。macOS 提供以「小原 Work」命名的本地化原生中文应用菜单；Windows 与 Linux 有托盘时不挂窗口应用菜单栏，通过托盘提供包含「设置…」「关于 小原 Work」在内的对等入口；无托盘时通过窗口「帮助」菜单兜底恢复、日志与关于入口。
- 工作台提供本地化中文右键菜单（编辑操作、选区复制、经 `classifyTarget` 校验的外链打开与复制；生产构建不暴露开发者入口）与视图缩放（`Cmd/Ctrl +`/`-`/`0`，范围 `[0.8, 1.5]`，偏好跨重启保留且不影响 IAM 认证窗口、状态页与更新浮层）。
- 打包版默认注册开机自启（`--hidden` 静默启动驻留托盘，首启、强制更新或启动失败仍显示窗口），托盘可关闭；全局唤起热键默认关闭，托盘可开启（`CommandOrControl+Shift+X`），注册冲突时温和降级，退出时注销。
- 壳把启动、首启、本机服务的阶段、页面加载、更新、企业登录结果、页面报错与退出按时间写进应用数据目录下的事件日志，按天分文件、限期保留、单日体积有界。状态页所指的首启日志保持不变（§6）。
- 托盘首行展示版本号与运行状态，图标提示随关键状态同步。

**非目标**

- 不修改 DSH 源码或官方 `apps/desktop`，不重打包官方客户端。
- 不签名、不公证。
- 企业底座、研发套件与 IAM 凭据由仓库安装器装配。底座核验成功后，壳使用内嵌 DSH 离线安装首启附带插件，工作台所需配置完成后写入首启标记。四端交付登记的 `@heluo/forge-plugin-xiaoyuan` 在适用网络随首启装入 `heluo-desktop`，首次安装保持关闭。
- 不向 `heluo-desktop` profile 写入 `cordis.patch.yml` 或企业 npm 源 / 索引 preset。是否需要，待计划 P0 第 6 项结论后确定（见 §12）。
- 不安装、不改动、不清理 `heluo-desktop` 之外的 profile。产品只以桌面应用发布（[ADR-38](../../architecture/platform-architecture.md#14-架构决策记录)）；本机 Web 版退役前留在机器上的 `web` profile 及其命令行登记不在壳的范围内。

## 3. 需求与依赖

| 需求/验收 | 关系 | 说明 |
|---|---|---|
| 需求基线 N5（仅回环监听） | 支撑 | 绑定地址与导航策略都只放行 `127.0.0.1` |
| 需求基线 S9 / N2（凭据边界） | 支撑 | 沿用 forge-credentials-keychain，壳不新增凭据存储 |
| 计划 G2（首启企业配置、托盘与退出） | 支撑 | §7 |

| 依赖 | 类型 | 版本约束 | 缺失时的行为 |
|---|---|---|---|
| Electron | 运行时 | 精确 `44.11.5`：内置 Node 24.22.3 满足仓库 `>=24.22.3` 的运行时下限；处于 dsh 原生加载器（node-addon-require-builtin@0.1.10）的 Electron 指纹白名单（43.0.0、44.0.0、44.7.0、44.11.5、45.0.0-alpha.6），白名单外版本在宿主启动准备阶段失败；浮动解析会被包体检查拒绝 | 壳不启动；版本断言是包体检查的一部分 |
| `@deepseek-ai/dsh` | 内嵌运行时 | [.dsh-version](../../../.dsh-version) 锁定版，npm 制品字节原样并校验 SHA-256 | 缺失或摘要不符时拒绝启动 |
| pnpm | 载荷内工具 | 内置运行时载荷里的 pnpm，与根 `package.json` 的 `packageManager` 同版（现 `11.28.5`）；npm 制品按 `runtime-lock.json` 核验字节与 SHA-256 后随载荷解包到 `primary-runtime/dependencies/pnpm/`，壳不再另解包一份 `resources/pnpm` | 暂存拒绝；运行时缺失则壳拒绝启动 |
| 员工包企业资产 | 随包目录 | `enterprise-plugin/`（私版 tgz、`private-release.json`）、可选的 `secrets/`（密钥清单与加密的密钥文件；旧包是 `enterprise-plugin/` 内客户端密钥的两个文件）、员工清单登记的附带插件、`installer/` | 首启失败，不进入工作区 |
| 安装器 `scripts/init-enterprise-plugin.mjs` | 随包脚本 | 员工包 `installer/` 内的那一份，经摘要清单校验；须声明壳探测的能力（`CAPABILITIES` 导出，或旧版安装器的回显行常量） | 首启失败（`INSTALLER_CAPABILITY_MISSING`） |
| 内置运行时 | 随包载荷 | 上游为同一 dsh 版本锁定的 primary runtime，钉在 `primary-runtime-lock.json`：Node.js 与 `.node-version` 同版（现 `24.22.3`）、CPython 3.12.14、pnpm 与 `runtime-lock.json` 的同一制品，每个归档核对 SHA-256；Windows 目标不带解释器的 Tcl/Tk、tkinter、IDLE、turtle 演示、lib2to3、头文件与导入库 | 缺失、清单不可读或不是为本机构建时壳拒绝启动 |
| 企业 npm 源 / 索引 preset、profile 级补丁层 | 企业资产 | 尚未定义 | 不写入；见 §12 |

### 3.1 自动电脑操作平台准入

官方《自动电脑操作》只支持 macOS 14 及以上版本与 Windows 11 x64，不支持 WSL。Forge 不自建 CUA provider；企业底座在 [cordis.patch.yml](../../../packages/forge-enterprise-bundle/cordis.patch.yml) 的 `ui-cua` 行按以下矩阵停用入口，未列出的环境不显示「自动电脑操作」开关，也不加载 CUA 工具，其他桌面能力不变。

| 环境 | CUA | 企业底座的入口 |
|---|---|---|
| macOS 14+（arm64、x64） | 支持 | 保留开关 |
| Windows 11 x64 | 支持 | 保留开关 |
| macOS 13 及以下 | 不支持 | `ui-cua` 行停用，入口隐藏 |
| Windows 10、Windows ARM64 | 不支持 | `ui-cua` 行停用，入口隐藏 |
| 银河麒麟等 Linux 终端、WSL | 不支持 | `ui-cua` 行停用，入口隐藏 |

判据在 Loader 挂载该行时求值：`process.platform` 为 `darwin` 时 Darwin 主版本 ≥ 23（macOS 14 起）；为 `win32` 时 `process.arch === 'x64'` 且 NT build ≥ 22000（Windows 11 起）；其他平台停用。`ui-cua` 的 `name` 守卫限定为 `@deepseek-ai/dsh-cua` 并声明 `inject: ['forgeEnterpriseBase']`、不写行级 `config`；企业底座在 `heluo-compaction-defaults` 的 `internal/config` 钩子中为未显式配置的 `@deepseek-ai/dsh-cua` 补默认 `enabled: false`，并为 `@deepseek-ai/dsh-cua-macos` / `@deepseek-ai/dsh-cua-windows` 补默认 `blockSystemInput: true`（在原生 provider 层默认阻止系统键鼠输入，保留用户显式开启 CUA 的能力而不覆盖显式配置）。CUA 监听不设 `prepend`：Cordis 4.3 内置监听先 `next()` 再校验配置，非前置才能先补原始配置、再由 schema 生成 `enabled` 默认值。

此外，桌面壳与随包 CLI 共享入口 `src/embedded-cli.mjs` 在 `loadStart` 计时与导入 DSH 0.4 模块前强制执行 `src/dsh-upgrade-state.mjs` 状态快照门禁：检测到 `<DSH_HOME>/storages/{workspace,schedule}.json` 存在 `unit.version < 3` 时先原子快照至 `<DSH_HOME>/enterprise-archives/dsh-state/` 并回读校验 SHA-256，失败则以 `UPGRADE_STATE_FAILED` fail closed 阻断启动并由 `src/runtime.mjs` 呈现本地可读指引；该门禁对存在的嵌入入口默认执行（不因注入 `load` 跳过），stderr 仅保留 `UPGRADE_STATE_*` 子码并归一化原始文件系统错误。安装器与桌面首启保留 `UPGRADE_STATE_FAILED` 顶层错误，状态页在 `retry-setup` 下提示数据尚未迁移。离线回退通过 `init-enterprise-plugin.mjs --restore-dsh-state` 配合重装上一版应用完成；恢复事务在挪旁后任一步失败会自动把活动文件回滚到恢复前状态，失败回执记录 `rolledBack` / `rollbackFailures`（详见 `05-packaging-and-updater.md`）。

验收状态见 §10：macOS arm64 已完成核心 CUA 实机与 DSH 0.4 默认钩子核验；Windows 11 x64、macOS 13、Windows 10、Windows ARM64 与银河麒麟的界面表现未实机验收，当前证据限于配置求值与单测。

## 子文档索引与并行维护约定

为避免多条桌面端 PR 并行修改同一设计文件导致合并冲突，本设计按高内聚子域拆分为主索引与 6 份专题子文档。跨文档历史锚点在下方保留兼容跳转入口。

| 编号 | 子文档 | 承接内容 |
|---|---|---|
| CORP-DSH-DESIGN-025A | [模块边界、接口与窗口配置](desktop-shell/01-architecture-and-modules.md) | §4 扩展形态与边界、§5 接口与配置、窗口外观与主窗口几何 |
| CORP-DSH-DESIGN-025B | [壳内企业认证、权限、凭据与数据](desktop-shell/02-iam-security-and-data.md) | 壳内企业认证、会话保留与受信打开、§6 权限、凭据与数据 |
| CORP-DSH-DESIGN-025C | [启动流程与失败模式](desktop-shell/03-lifecycle-and-failure-modes.md) | §7 流程与状态机、§8 失败模式 |
| CORP-DSH-DESIGN-025D | [可观测性与诊断日志](desktop-shell/04-observability.md) | §9 事件日志、轮转、诊断与遥测 |
| CORP-DSH-DESIGN-025E | [打包、升级与回退](desktop-shell/05-packaging-and-updater.md) | §11 打包/NSIS/归档约束、§11.1 应用内升级交互 |
| CORP-DSH-DESIGN-025F | [测试矩阵与未决事项](desktop-shell/06-testing-and-open-issues.md) | §10 测试矩阵基线、§12 未决事项 |

**并行 PR 维护规则**：
- 日常功能、性能与缺陷修复 PR 只修改对应子文档，**不改动本主文档的版本号与最后更新日期**；子文档日常增量更新亦不递增版本号，仅在里程碑归档或架构大改时统一升版。
- 逐 PR 新增的离线用例明细、目标机实测取证与阶段验收记录优先写入 `docs/design/verification/`（免受控编号），`06-testing-and-open-issues.md` 仅维护基线测试矩阵与跨版本未决项。
- 同一优化主线下的多条并行 PR（如批量性能优化），代码 PR 先随 `changelog.d/` 合入，主线收尾时再统一同步专题子文档。

## 4. 扩展形态与边界

详见 [桌面壳模块边界、接口与窗口配置 §4](desktop-shell/01-architecture-and-modules.md#4-扩展形态与边界)。

## 5. 接口与配置

详见 [桌面壳模块边界、接口与窗口配置 §5](desktop-shell/01-architecture-and-modules.md#5-接口与配置)。

### 壳内企业认证

详见 [桌面壳内企业认证、权限、凭据与数据](desktop-shell/02-iam-security-and-data.md#壳内企业认证)。

## 6. 权限、凭据与数据

详见 [桌面壳内企业认证、权限、凭据与数据 §6](desktop-shell/02-iam-security-and-data.md#6-权限凭据与数据)。

## 7. 流程

详见 [桌面壳启动流程与失败模式 §7](desktop-shell/03-lifecycle-and-failure-modes.md#7-流程)。

## 8. 失败模式

详见 [桌面壳启动流程与失败模式 §8](desktop-shell/03-lifecycle-and-failure-modes.md#8-失败模式)。

## 9. 可观测性

详见 [桌面壳可观测性与诊断日志 §9](desktop-shell/04-observability.md#9-可观测性)。

## 10. 测试矩阵

详见 [桌面壳测试矩阵与未决事项 §10](desktop-shell/06-testing-and-open-issues.md#10-测试矩阵)。

## 11. 打包、升级与回退

详见 [桌面壳打包、升级与回退 §11](desktop-shell/05-packaging-and-updater.md#11-打包升级与回退)。

### 11.1 应用内升级交互

详见 [桌面壳打包、升级与回退 §11.1](desktop-shell/05-packaging-and-updater.md#111-应用内升级交互)。

## 12. 未决事项

详见 [桌面壳测试矩阵与未决事项 §12](desktop-shell/06-testing-and-open-issues.md#12-未决事项)。
