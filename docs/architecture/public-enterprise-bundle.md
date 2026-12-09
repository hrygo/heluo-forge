# 公版插件、企业私有包与官方 DSH 集成方案

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-ARCH-006 |
| 文档名称 | 公版插件、企业私有包与官方 DSH 集成方案 |
| 版本 | V0.10.7 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | DSH 平台组（代拟） |
| 负责 | 平台组（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-10 |
| 门禁 | 轻量集成方案待用户确认。正式员工包统一构建与草稿终检已通过。两段式回退与员工启动器已本地验证。安装期网络区域判定、扩展适用区域裁剪与各桌面目标的可选扩展暂存已过离线用例；`forgeNetworkZone` 服务的 Host 回归待在锁定宿主上复跑。企业接口与目标平台待实测 |
| 交付门禁 | 受管底座和扩展的精确配对、实际挂载、管理保护、替换／回退分别验收；企业 IAM 与目标端待实测 |

> 编制依据：官方宿主集成、IAM 客户端认证和单向底座依赖依据[总体架构 ADR-26、ADR-31、ADR-34](<platform-architecture.md#14-架构决策记录>)。现有实现与验证见[设计索引 §2.2](<../design/README.md#22-实现与验证入口>)；安装回执、本机隔离探针、目标端与企业接口证据分别记账。
>
> 关联文档：[需求与场景基线](<../requirements/requirements-baseline.md>)、[总体架构](<platform-architecture.md>)、[企业插件制品源决策](<plugin-registry-source-decision.md>)、[企业组合包设计](<../design/plugins/forge-enterprise.md>)、[IAM 机密认证契约](<../contracts/iam-client-auth-isolated.md>)、[工程开发与发布约定](<../engineering/development-conventions.md>)。

## 1. 目标与范围

正式员工包及配套制品由 GitHub Actions 的 `release-bundle` 工作流生成。工作流从已批准的 tag 构建企业插件、员工 ZIP、桌面安装包和下载站包，并核验同一草稿 Release 中的产物。企业配置来自 `release-bundle` 环境的 Secrets 和仓库变量，员工安装时直接使用随包配置。 [统一构建与草稿验收](../../.agents/skills/heluo-forge-release-bundle/SKILL.md#统一构建验收与恢复) · [v0.1.38 构建记录](https://github.com/hrygo/heluo-forge/actions/runs/47514251836)

独立公版 DSH 插件 `.tgz` 与制作工具使用公开源码构建，保持配置中性。公版与配套工具链供获准的两段式回退使用。 [两段式回退 SOP](../../.agents/skills/heluo-forge-release-bundle/references/sop.md)

| 事项 | 已确认目标 |
|---|---|
| 公版 | 一个跨平台 DSH 插件 `.tgz`，通过公开 Release 提供；制作工具单独提供 |
| 私版 | 一个预置企业非个人配置的跨平台企业插件包，支持企业私有 npm / AIHUB 与内部文件交付 |
| 宿主 | 保持官方 DSH 宿主及签名载荷原样，以受支持的插件机制集成企业插件；不修改 DSH 核心或创建 fork |
| 安装 | 不要求自建双击安装器；允许企业内成套提供原样官方宿主和插件，或通过官方渠道取得宿主后执行企业初始化；由 miniceM 调研选择 |
| 签名与公证 | 不重新签名或公证官方宿主；上游载荷来源、实际签名状态及系统信任分别核验，不预设全部平台可用 |
| 企业 IAM | 目标企业部署显式使用 `authMode=confidential`，预注册授权码与刷新权限，两个 grant 共用 IAM 登记的客户端认证方法，授权码使用 PKCE S256。私版只携带对交付对象可见的非秘密认证元数据 |
| 个人 Key | 员工首次登录后录入，不进入企业配置或私版；与 issuer / 网关地址绑定的增强另由 [issue #226](<https://github.com/hrygo/heluo-forge/issues/226>) 跟踪 |
| 制包入口与 Skill | 正式制品统一使用 GitHub Actions。两段式回退按工具链的适用平台和权限执行。制作端与员工端既有研发 Skill 按 Agent Skills 标准整理 |
| 目标平台 | Windows x64 / ARM64、麒麟 x86_64 / ARM64、Apple Silicon macOS（见[需求基线](<../requirements/requirements-baseline.md#21-一期范围>) S9）；目标环境验收由 [issue #123](<https://github.com/hrygo/heluo-forge/issues/123>) 跟踪 |

麒麟采用 Web 形态，Windows ARM64 允许 Web 形态。原样内部分发官方宿主取决于对应发行物及第三方组件的许可、可获取性和企业策略；通过官方渠道取得宿主不代表所有目标架构均已有官方预编译发行物。员工终端与制包机职责不同，企业服务仍须可达。

```mermaid
flowchart LR
  A[获准的源码 tag] --> B[GitHub Actions release-bundle]
  C[发布环境配置] --> B
  B --> D[草稿 Release 与终检]
  D --> E[企业交付]
  A --> F[中性公版插件与配套工具]
  F --> G[获准的两段式回退]
  G --> E
```

## 2. 角色、制品与信任边界

| 角色或制品 | 责任与边界 |
|---|---|
| 公版构建 | 公开源码构建闭包并核验目标组件；不读取企业配置 |
| 制包人员 | 核对发布输入、源提交及授权，触发统一构建并验收草稿。执行获准回退时，核验公版与配套工具链 |
| 员工 / 管理员 | 通过选定的简便步骤完成宿主与企业插件集成，员工只输入个人 Key 等个人信息 |
| 公版 `.tgz` | 中性可定制基础制品；缺少企业配置时不伪装为已接入企业环境 |
| 私版 `.tgz` | 注入允许的非个人配置，保留平台组件和依赖闭包；仅经企业渠道交付 |
| 官方宿主 | 由官方渠道取得或在许可允许时原样随企业材料提供；不改写已签名载荷，不把外层材料的完整性与上游签名混为一谈 |
| 制作工具 | 与公版匹配的项目级 Skill、SOP、脚本和示例；公开 Release 单独提供，不要求制包人员取得源码 |

已有 DSH 的插件安装遵循现行角色策略：具备插件管理权限的用户可自行安装，受限角色采用经验证的管理员或受管理预置路径，不放宽 `plugin_manager` 权限。公开下载不自动授予使用或再分发许可；项目插件、制作工具及上游二进制和第三方组件的许可分别核验。

原生插件页面和 `plugin_manager` 共用宿主管理服务。两者均按 [§4.3](#43-安装首启与更新) 区分受管底座保护与普通扩展管理；安装与回退不需要放宽原生管理权限。

本机进程内门禁不能阻止同权限 JavaScript 或本机管理员绕过；企业服务端须独立鉴权。归档摘要证明字节一致性，不单独证明来源可信或系统信任。公开源码归档、Release 资产、日志和缓存分别检查，通用扫描不能证明未知企业命名均已识别。

## 3. 配置分类与交互

统一构建的发布输入按工作流配置清单提供。两段式回退的公版摘要、输出目录及本地配置文件按配套 SOP 核对。 [统一构建配置清单](../plans/2026-11-19-desktop-bundle-packaging.md#40-统一构建与发布流水线贯穿-p1p4)

| 输入类别 | 内容与映射 | 缺失处理 |
|---|---|---|
| 基础制品 | 公版来源、版本及可核对摘要；选定路径所需官方宿主及目标架构 | 文件、来源、架构或版本不匹配时停止 |
| 输出信息 | 企业包版本、输出目录、目标能力 | 必填项缺失或目标文件已存在时停止 |
| IAM 企业配置 | 企业 `clientId`、OIDC Discovery 地址（优先，`issuer` 由文档提供）或显式端点模式下的 `issuer` 与授权/token/JWKS 端点、回调路径、端口及地址族；`authMode=confidential`、与登记的 `token_endpoint_auth_method` 一致的 `clientAuthMethod`（`client_secret_basic` 或 `client_secret_post`）及非秘密 `clientSecretRef` | 缺失必填字段、同时在 Discovery URL 之外再固定 `issuer`，或显式端点模式缺少 `issuer` 时停止；原始密钥仅在显式选择 `--embed-client-secret` 时按独立文件流程交付，不写入插件补丁 |
| 网关企业配置 | 企业网关地址及所启用能力需要的默认配置 | 能力启用而配置缺失时停止 |
| 其他企业配置 | 企业统一且与个人无关的已启用能力配置 | 按能力检查，未启用能力不强加字段 |
| 个人数据 | 个人 Key、账号、token、密码 | 不作为企业配置或私版输入 |

两段式回退时，制包人员从团队受控渠道取得企业配置，写入仓库外受控目录中权限为 `600` 的专用文件。已有配置按制品及环境核对后复用。制作器以 `--config` 读取专用文件并按数据解析，不使用 shell `source`、`eval` 或将完整文件打入插件；允许的企业配置转写到私版 `cordis.patch.yml`，因此对交付对象可见。IAM 客户端密钥仅在显式选择独立文件交付时接受，不进入插件补丁。个人凭据与访问令牌不作为配置输入。制作器复用 IAM 运行时配置校验，并核对配套工具链与公版内校验模块；不匹配时拒绝制作。Discovery 预检的结果与错误不回显企业地址；预览和回执仍包含本地路径，分享前须脱敏。静态校验不证明企业登录、网关或撤销协议可用。

使用 OIDC Discovery 时私版不固定 `issuer`：运行时采用 Discovery 文档声明的 `issuer`，并以 ID Token 的 `iss` 与其精确比对；制作器校验文档包含合法 issuer 及授权、token、JWKS 端点。显式端点模式不使用 Discovery，必须在私版中提供 `issuer`。同一份配置同时给出 `discoveryUrl` 与 `issuer` 会被制作器拒绝：企业环境已验证，两者不一致时固定 issuer 会使登录无法跳转，Discovery 已是该模式的唯一 issuer 来源。运行时在冷启动恢复已保存会话前解析该文档；文档不可达或声明的 issuer 与记录不一致时不恢复身份并保留记录，需重新启动或重新登录后重试。生产回调的路径、端口与 IPv4 / IPv6 策略按企业注册规则核验。企业 IAM 登记、S256 和回调行为均须在企业环境验证。


两段式回退 SOP 逐项确认公版摘要、企业版本、IAM 登录和撤销端点、client_id、客户端认证模式、方法和非秘密引用、网关地址与 provider、回调信息和输出位置。当次企业底座不设置 Gitee host；通过目标 profile 的研发套件或独立 Gitee 行配置，历史组合包的旧制包键不用于新底座。`release-delivery` 从 `--config` 指定的仓库外专用文件读取允许的配置。交付物仅携带经允许的配置字段。IAM 客户端密钥沿用显式选择的独立文件预置流程。用户核对配置与预览摘要后才生成；取消或校验失败不输出被标为成功的包，也不覆盖已有文件。制作器默认只接受 HTTPS；确需内网 HTTP 时由打包人员显式确认明文传输风险，再设置 `HELUO_IAM_ALLOW_INSECURE_HTTP=true`。机密模式下该设置写入 Host 的 `allowInsecureClientAuthHttp: true`。Host 默认要求携带客户端密钥的 POST 使用 HTTPS，并按运行时选中的端点逐次检查。员工端初始化脚本按 `--release` 与 `--profile` 执行；交付 zip 内的 macOS/Linux/Windows 启动器以 `--profile auto --install-host` 运行：终端需准备 Node.js（含 npm）和锁定 pnpm；缺少官方 dsh 时由脚本以 npm 全局安装锁定版本。已有 profile 复用，仅在目标目录不存在时调用官方 web 模板创建。受管 profile 的安装、选择、同版本核验及异版本替换按 [§4.3](#43-安装首启与更新) 执行。官方 Desktop 应用独占 desktop profile，且锁定版公开 CLI 无条件拒绝管理该 profile；启动器因此在只检测到 desktop profile 时报 `DESKTOP_PROFILE_UNSUPPORTED`，提示改用 Web 或使用独立的企业桌面发行，不会误改 Electron 的 profile。员工不需要手工填写任何企业字段，也不需要预装 DSH。Windows 同时兼容原生 `dsh.exe` 与 npm 全局安装的 `dsh.cmd`/`dsh.bat`：启动器与初始化脚本解析 shim 中的 JS 入口后直接用 node 执行，不要求员工机存在 `dsh.exe`，也不通过 shell 拼接命令。包含企业配置的暂存文件与私版插件置于仓库外，按平台使用受限制的文件权限；失败时只清理本次运行可确认归属的暂存，不清理用户已有数据。

## 4. 公版构建与本地二次制作

### 4.1 公版与企业插件包

独立公版及二次制作工具服务于过渡回退。公版构建复用现有企业组合包的依赖闭包与原生组件核验，增加明确的中性配置入口和公版检查。公开 Release 除一个插件 `.tgz` 外，须提供版本匹配、可独立取得的 Skill／脚本／SOP 与公版摘要；这些资源不属于员工安装单元。制作流程须在没有源码工作区时验证 Skill 的发现和脚本调用。Release 生成的源码归档与插件 `.tgz` 分别检查。

制作资源展开后保留 `.agents/skills/heluo-forge-release-bundle/` 及其相对脚本、手册路径；SOP 说明如何从该工作目录加载 Skill，并说明不同助手的发现方式可能有差异。真实 `.env` 与私版不放进制作资源归档；验收须检查隐藏的 `.agents` 目录确已随资源交付。

建议以明确的发布 tag 为工作流入口，按 tag 指向的公开提交构建并通过检查后上传 Release 资源；公开构建不接收企业 `.env`。工作流使用固定版本的 Action 与最小必需权限，原生组件按已固定的来源、摘要和许可证核验。发布失败不得将不完整资产报告为成功；触发公开发布和实际远端状态按已授权的发布操作分别核验。

二次制作必须读取并核验**实际下载的公版**，而不是以制包人员当前源码或 Git 工作区代替。制作人员从已知项目的公开 Release 取得目标版本及摘要，并独立确认来源；只拿到一个与包同处的不可信摘要时不能把它当成来源证明。离线验证需事先通过可信渠道取得预期摘要或可验证证明。制作器只需在 macOS 执行，只修改约定的配置和私版清单位置；其余文件的内容、可执行位、各目标平台原生组件、许可证、依赖闭包和宿主元数据应保持一致。读取归档时拒绝越界路径、重复路径及未允许的链接类型；写出前检查产物结构与完整性。

公版和私版是不同字节的制品。制作完成后，从私版实际文件重新生成私版摘要与清单；记录公版版本和摘要、制作工具版本、企业包版本及私版摘要，不记录配置值。校验和证明字节一致性，不单独证明制作者身份；公版发布来源可按需要增加可离线核验的制品证明。同名同版本必须对应同一制品摘要；配置、公版或制作工具变化导致字节变化时均须使用新版本。面向企业索引的版本按既有稳定 SemVer 规则分配；离线制作只能得到候选版本，私服发布和文件交付前分别核对实际发布记录与版本冲突。

现有企业包清单为 `private: true`，标准 npm 发布会拒绝该标志，即使目标是私有 registry。企业发布需设计生成物清单与私服目标约束，或验证企业制品库的导入方式；不改变源码包清单的既有保护来假装发布已打通。现行制品源决策允许内网 HTTP；若实际通过 HTTP 传输私版，其配置和包体在该链路上不受 TLS 保护，实际传输路径及企业措施须核验。见 [npm package.json 文档](<https://docs.npmjs.com/cli/configuring-npm/package-json/#private>)。

### 4.2 官方宿主与企业插件的低成本集成

官方 DSH 由可核验渠道获取，记录版本、来源、目标架构和摘要。企业插件包继续通过私有 npm / AIHUB 或内部文件交付；公开 Release 不代为提供官方宿主。

两段式回退的员工 ZIP 包含私版 `.tgz`、`private-release.json`、`scripts/init-enterprise-plugin.mjs` 与面向员工的按平台启动器。回退工具 `scripts/release-delivery.mjs` 统一完成制作、独立核验、目录组织、启动器生成与 ZIP 打包。回退 SOP 指导企业字段核对和脱敏确认。配置 Discovery 时制作器检查 HTTP 200、文档声明的合法 `issuer`以及 `authorization_endpoint`/`token_endpoint`/`jwks_uri`，未显式指定时也校验发现的撤销、登出和用户信息端点格式；只提供显式端点或使用 `--skip-discovery-check` 时，Discovery 未核验。预检不请求撤销端点，也不验证其协议兼容性。来源记录沿用 `heluo-private-release/1` 模式，至少包含入口包名与版本、公版基线版本与摘要、制品文件名、大小与 SHA-256，如实声明是否预置凭据及其类别；安装器只接受受支持的凭据声明，兼容无秘密的旧版回执。初始化脚本单文件自包含，只依赖 Node 内置模块，不 import 仓库内模块，可在没有源码工作区的员工机上直接运行。

miniceM 对比并选择以下两条候选：

| 候选 | 员工或管理员操作 | 成本与待核验项 |
|---|---|---|
| A：企业内成套提供 | 取得原样官方宿主、企业插件及简明步骤或初始化脚本，按指引完成安装集成 | 宿主与插件一起管理便于线下交付；须核验官方二进制和第三方组件的企业内再分发许可、版本与更新责任 |
| B：官方渠道加企业初始化 | 从官方渠道取得并安装宿主，再执行企业脚本或按简明步骤集成插件 | 无需随企业材料分发宿主；需核验终端取得官方宿主的实际途径，以及不同系统的脚本、权限和离线依赖 |

| 维度 | A：企业内成套提供 | B：官方渠道加企业初始化 |
|---|---|---|
| 员工操作步数 | 解压企业材料 → 运行启动器（host 与插件同包）→ 重启登录；未含 Node.js 安装步骤 | 安装 Node.js LTS（如缺）→ 运行启动器（缺宿主时 npm 自动安装、缺 profile 时自动创建）→ 重启登录；macOS web 已实测，Desktop 未实测 |
| 管理员/受限角色 | 需管理员分发宿主、运行依赖与更新，受限角色依赖受管预置 | 员工可自助安装插件；受限角色是否允许 `dsh plugin` 与 npm 安装须实测，不放宽 `plugin_manager` |
| 平台宿主与运行依赖 | 每个目标需准备并核验宿主、Node/Electron 依赖与架构；macOS arm64 已有本地证据 | 宿主由官方渠道按平台提供；npm 自动安装需要可用的官方 registry 或企业镜像，麒麟/Windows 离线场景未实测 |
| 离线依赖 | 可在内网分发完整材料，但宿主与依赖需随包校验 | 终端无公网时需要企业镜像或预置宿主；启动器未内置离线宿主包，离线路径未实测 |
| 更新与回退 | 同时管理宿主、底座与扩展匹配版本；保留可核验的旧制品组 | 宿主走官方渠道，受管底座按锁定版本验收；完好同版本复用，替换在停宿主维护时原位进行，旧归档或旧安装证据不可验证则拒绝。受管 profile 的 pnpm store 不一致时报 `PROFILE_STORE_MISMATCH`，不清空现有依赖树，交管理员维护 |
| 用户数据保留 | 取决于安装位置；当前启动器不改 profile 数据，未做保留测试 | 当前启动器不改用户 profile/数据，未做保留测试；卸载与恢复按 #123 |
| 许可与再分发 | 必须取得官方宿主及第三方组件的企业内再分发许可，结论未出 | 不随企业材料分发宿主，许可风险较低；官方制品来源与版本须可核验 |
| 签名与系统信任 | 不重签；外层材料完整性不等于上游签名，Gatekeeper/SmartScreen 未验证 | 同左；宿主走官方签名载荷，企业插件为未签名 npm 包 |
| 实现与维护成本 | 需维护宿主版本组合、安装包与更新通道；人日待测 | 已实现启动器与 npm 安装、web profile 创建；后续主要跟随官方版本与 npm 可用性；人日待测 |

路线选择：**候选 B**。依据是 issue #222 明确优先低成本集成、官方载荷原样、不新增宿主再分发；A 保留为内网离线成套交付的替代方案，使用前补宿主许可、平台组合与更新责任结论。miniceM 的最终确认记录仍待补于 issue #222。

两条路线都不要求重新签名、公证或新增双击安装器；不修改上游签名载荷，集成到宿主支持的 profile 或插件位置。企业内部不连接公网的终端可由授权人员提前取得所需官方制品；不假定必须由终端直接联网。若任何候选要求修改已签名宿主，不能沿用原签名或默认增加重签，须记录缺口并重新评估。

调研记录应包括实际用户操作步数、管理员与受限角色路径、各平台宿主和运行依赖、安装与更新、数据保留、许可、系统信任及实现和运维成本；比较结果列出实现人日、后续维护投入及其估算依据，不以未经测量的数值作承诺。无法核实的能力保持待验证；路线选择与实现结果在 [issue #222](<https://github.com/hrygo/heluo-forge/issues/222>) 记录。

锁定版 [DSH Desktop 打包文档](<https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.1-rc.3/apps/desktop/packaging/README.md>)列出 macOS arm64 / x64 与 Windows x64 构建目标，未将 Linux 列为 Desktop 目标。各目标的宿主输入与兼容性按锁定版和目标设备实测确认。

上游可执行载荷签名、企业插件摘要与外层交付材料完整性是不同事实。无需新增企业签名并不证明 Gatekeeper、SmartScreen 或离线信任必然通过；目标环境实际表现归 [#123](<https://github.com/hrygo/heluo-forge/issues/123>) 记录。不得未经授权将企业私版或配置上传外部公证服务。

### 4.3 安装、首启与更新

集成使用目标 DSH 版本支持的插件管理和 profile 机制，不以插件文件存在代替实际挂载。官方原生 `desktop` profile 由 Electron 管理，员工安装器不将其作为受管入口。历史的 [Desktop 官方文档](<https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.1-rc.3/apps/desktop/README.md>)给出了 CLI 安装流程，但 2026-11-11 的独立 npm 版 `0.2.1-rc.5` 实测中，针对原生 `desktop` 的 `--dump-config` 与 `plugin add` 均被拒绝。启动器只检测到该 profile 时以 `DESKTOP_PROFILE_UNSUPPORTED` 停止；受管部署使用 Web 或企业桌面发行，不把原生应用内手工安装作为等价路径。现有用户 profile、对话、工作区、非企业设置和个人凭据均须保留；覆盖层使企业必需配置失效时，保留原文件、报告冲突并使受保护能力 fail closed。

**受管企业安装**以员工包初始化器为入口，桌面壳用内嵌 CLI 对独占的 `heluo-desktop` profile 执行同一契约；原生 `desktop` profile 不是这一入口。先核验并选择私版底座，再按 `--engineering` 选择匹配套件。员工包内套件保持配置中性；其非可选 peer 与版本化装配门均固定为**当次私版**底座的精确版本。受管安装不接受同套件与单装 DevOps/Gitee 同时选中。套件补丁层的两条成员行以包名声明；安装器装入套件后把成员名写成指向套件内嵌副本的 `link:` 依赖并重跑一次 profile 安装，使裸名固定在该副本；链接登记在 profile 的 `optionalDependencies`，宿主插件清单只把 `dependencies` 当作已安装插件，成员因此不会重复列为独立插件。底座就绪前复核两条成员名的解析路径与版本，偏离（直装同名包、副本缺失、版本不符）即整组不装入。其他扩展按需交付，不写入底座闭包。套件维护保留已停用的选择。安装器核验实际 DSH 与目标 profile 使用的 pnpm 双版本；终端管理员准备锁定 pnpm 并用于后续启动，桌面壳复用随包载荷。支持归档暂存的桌面安装器将已核验的底座及研发套件 `.tgz` 暂存到 `$DSH_HOME/enterprise-archives/`，以其中的路径安装并支撑后续回退。Linux DEB 与系统只读交付使用未内嵌 IAM 客户端密钥的制品。普通用户可从默认安装目录首启，部署采用保密客户端时由管理员通过凭据接口在首次 IAM 登录前预置。获准在可写交付目录内嵌密钥时，桌面壳在变更 profile 前核对源文件是否可清理，预检失败以 `IAM_SECRET_DELIVERY_NOT_WRITABLE` 停止。安装器入库成功后删除源文件，清理出错时本次安装报告失败。 [Linux DEB 密钥边界](../design/services/desktop-shell.md#6-权限凭据与数据)

**安装期网络区域判定**：员工终端安装后保持同一网络，办公网与开发测试网访问各自的 DOP 入口，安装器据此在安装时判定一次终端所在的网络区域；区域结论由企业底座统一承载，同时是随包受管扩展是否启用集成的先决条件（[issue #776](<https://github.com/hrygo/heluo-forge/issues/776>)）。各中间文件的示例与各方的读法见 §4.3.1。

- **规则来源**：员工包可携带 `network-zones.json`（`schema: heluo-network-zones/1`，`zones` 为 `dev` 与 `office` 各一个 `dop` 入口）。统一构建按 `HELUO_NETWORK_ZONE_DEV_DOP` 与 `HELUO_NETWORK_ZONE_OFFICE_DOP` 两个键写出该文件并列入 `SHA256SUMS`；两个键须同时给出且互不相同，只给一个或取值不是 http(s) origin 时构建失败，都不给则不写该文件。安装器先按 `SHA256SUMS` 核对该文件，摘要不符、读不出或内容不合规时以 `NETWORK_ZONE_RULES_INVALID` 阻断安装（`--dry-run` 仅告警）。区域适用声明不在本文件，由统一构建的桌面扩展配置承载（见「判定归属与区域启用门禁」）。
- **探测与兜底**：对两个入口各发一次无认证的 `GET /`，不跟随跳转、不携带凭据，两路并行，总时长 4 秒。恰好一个入口返回 HTTP 200 时取该区域；两个都可达，或都不可达（超时、解析失败、连接被拒、非 200 应答）时自动判定失败：在任何插件安装动作开始之前由用户选择运行环境（`office` 或 `dev`）兜底（CLI 交互提示、`--network-zone <dev|office>` 参数或桌面壳首启选择页），非交互且未指定或取消时以 `NETWORK_ZONE_UNDETERMINED` 阻断安装，不修改 profile。只有环境确定后才开始安装后续插件。探测矩阵只是安装器内部的中间结果，不构成安装结论——终态只有唯一确定、用户显式选择、阻断三种，公共契约不存在 `unknown` 状态。
- **记录**：结论写入 profile 根的 `.heluo-network-zone.json`（`schema: 1`、`zone`、两个 `entries` 与 `detectedAt`）。只有安装的成功路径写记录：`--dry-run` 只回报、不阻断；已有记录的两个入口与包内规则一致（且未通过 `--network-zone` 指定不同区域）时直接沿用、不再探测；规则变化或显式切换时重新确定并覆盖。安装失败不留下记录。
- **判定归属与区域启用门禁**：区域结论由企业底座统一承载，判定规则与记录格式在底座包与安装器之间是同一契约（安装器按单文件自包含约束复刻实现，离线用例锁定两侧一致）。判定交互只发生在安装器 CLI 与桌面壳首启选择页两个入口；插件、CLI、工具与后台任务一律读取 `forgeNetworkZone` 服务公布的结论，不探测、不询问、不派生。随包桌面扩展的适用区域在统一构建的 `desktop-extensions.json`（`heluo-desktop-extensions/1`）里与 `enabled` 一并声明：每项可选 `networkZones`（`dev`/`office` 数组，缺省视为双网通用），声明了区域而包内没有判定规则时构建失败；构建校验声明并把适用区域写入员工包清单对应条目。安装器在区域确定后、装配动作之前裁剪不适用区域的扩展——区域不适用即不装入。员工终端装完不换网络，适用性在安装期一次裁定；运行期记录缺失按完整性异常处理（诊断可见、DOP 不取区域入口），已装扩展不做第二次门禁。
- **消费**：企业底座读取同一文件，以 `forgeNetworkZone` 为名登记为服务（字段表见[企业账号与模型组合包详细设计 §5.1.8](../design/plugins/forge-enterprise.md#518-安装期网络区域记录)）。`zone` 仅在记录有效时为 `dev` 或 `office`，`entry` 是当前区域已校验的 DOP 入口；无记录为 `{ zone: null, source: 'none', entries: null, entry: null }`，记录损坏或不合规为 `{ zone: null, source: 'invalid', entries: null, entry: null }`。未判定不是可运行的稳态，而是完整性异常信号，修复路径是重跑安装器重新判定。`@heluo/forge-plugin-devops` 与 `@heluo/forge-plugin-devops-workbench` 在没有配置地址时取 `entry`，插件配置、环境变量或本机覆写给出的地址原样优先；区域未判定时两者行为与从前一致，不补默认地址。
- **边界**：入口只来自员工包，运行期不派生、不对多个地址竞速；员工凭据只发往记录内的入口。终端更换网络后须重跑安装器重新判定。桌面壳只在执行安装器的启动路径上获得记录，不执行安装器的启动不补判；记录缺失按完整性异常处理：DOP 不取区域入口，已装扩展保持原状，重跑安装器后恢复。

未验：真实办公网与开发测试网上的探测结果、两个入口的实际应答形态，以及三平台安装路径上的落盘。

完整公版发布器的入口限于企业底座与研发套件。制作其他配置中性的扩展时，通过 `node scripts/build-enterprise-bundle.mjs --entry <forge-package> --version <private-base-version> <output-dir>` 与目标私版底座配对。制品清单和组门同步钉住版本，不复制 IAM 配置。技能管理器私版制作使用 [独立入口的 `--enterprise-version`](../../packages/forge-plugin-skills-manager/docs/packaging.md#2-构建并核验) 指定底座版本；公版扩展与公版对应底座配对。

安装回执记录制品身份与核验范围，不代表实时挂载或登录；不得用回执、包文件或 dump 代替 Host 验收。只对已核验的本次底座与锁定宿主启用进程内原生管理保护；普通管理入口不可停用、卸载或替换受管底座，仍可选择、停用或卸载可选扩展。桌面验证底座回执；合法原生安装的可选套件仍须验证精确依赖、装配门和实际来源，但不要求受管维护回执。桌面重复首启不重新安装已明确卸载的套件，管理员可在维护入口显式安装。若整次操作不写包，重复首启可保留同版、精确配对的原生套件及其选择，不为它补造受管回执。升级、修复和回退不放宽员工角色权限。锁失效应诊断并修复，不能回落到官方账号、仅 Key 或公网能力。

升级／回退前准备完整匹配制品组和 profile 回退材料，不只保存 YAML。管理员确认目标 Host 已停止后，使用安装器 `--maintenance` 核验旧安装记录及对应归档并原位替换；该参数是维护声明，不是系统级权限证明。替换桌面应用前应保存旧交付归档及原签名应用。若旧 `heluo-desktop` profile 的引用指向应用内部，管理员在覆盖前按[历史安装的覆盖升级](../../services/forge-desktop/README.md#历史安装的覆盖升级)依据安装回执保存原归档。原引用失效后，安装器核验保留归档的包名、版本与 SHA-256，通过宿主恢复旧制品及可持续访问的 `file:` 引用。缺少可核验归档时，保留现场并恢复原签名应用；应用包保持原签名内容。Windows 员工壳在停机后自动调用安装器保留受管回滚归档，确认唯一安装范围时执行标准 NSIS 更新；无法确认安装范围时在应用内定位核验通过的安装包。管理员升级须确认新版工作台实际就绪，不能以应用进程仍在作为依据。字节一致且整次不写包的同版复用不需要原解压路径在场，不改包、安装回执或旧制品引用；实际写包须核实旧组合的原归档，包括本次保留的成员。缺旧归档或证据时默认以 `ROLLBACK_UNAVAILABLE` 停止；`heluo-desktop` 在停宿主维护且显式声明 `--reinstall-without-rollback` 时，允许记录告警并清理缺少回滚证据的旧包与旧回执后按当前已核验交付向前重装（不保留旧版回滚能力，保留已有用户配置与未变更的 IAM 客户端密钥记录）。旧 DOP/Gitee 覆盖层仍以原裸包名绑定的，维护者先核对并将该已知子行的覆盖改用稳定 ID，安装器不代写。安装异常时验证是否恢复原制品、选择、有效配置与回执。安装期间各员工安装器按目标 profile 互斥，管理员仍须停止目标 Host，并避免并发执行外部包操作。已开始写入企业凭据且结果不明时，即使原制品恢复也不得报完整回退。只有 Discovery 等凭据写入前步骤失败、其余恢复证据齐全时，释放维护锁以便重试。恢复未确认时保留现场，不启动该 profile，不用删除 profile 代替恢复。安装及恢复均不代表实际挂载、O3 独占或企业业务授权。目标端、真实企业续期／撤销、DOP/Gitee 账户与权限，以及目标端离线回退另行取证。

Windows NSIS 在卸载同一作用域的旧应用前暂存底座与套件归档。每份归档复制完成后使用原文件名。恢复登记保留旧安装路径，旧卸载器清除安装登记、或新安装的解压中断后仍可重试。新版解压后将仍缺失的归档恢复到原引用路径，同名冲突时原归档留在暂存位置供核验。

桌面在已核验的组合上遇到暂时不可达的 Discovery 时保留本机安装与回执，联网后继续预置。工作台、首启标记与 CLI 登记须等预置成功。若续跑发现配置错误，保留这次已核验的组合和交付文件供处理；配置仍须修复并通过核验才能启动工作台。

Web 目标只监听本机回环；回环本身不证明多用户隔离。[锁定版 Web 文档](<https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.1-rc.3/packages/bundle/web-app/README.md>)说明启动 URL 包含进程凭据，`printUrl: false` 可阻止输出该行；是否能配合浏览器启动和重复入口安全使用仍须验证。会话隔离、并发、重启、端口冲突及令牌泄露均需检查；令牌不得进入其他用户可读的日志或输出。目标终端禁公网、更新与恢复行为和系统卸载数据保留均按 #123 在实际环境验证。

Windows、麒麟和 macOS 的运行时、系统库、浏览器、Secret Service、插件原生组件与实际进程架构分别核验。宿主或必要依赖缺失时保留该目标缺口，不用其他架构的结果代替。

#### 4.3.1 安装期网络区域的中间文件与消费示例

安装期网络区域经手四份文件和一项运行期服务。每份载体只有一个写入方，读取方固定：

| 载体 | 位置 | 写入方 | 读取方 |
|---|---|---|---|
| `desktop-extensions.json` | 仓库 `services/forge-desktop/`，是构建输入，不进包 | 工程配置 | 统一构建 |
| `network-zones.json` | 员工包根，列入 `SHA256SUMS` | 统一构建 | 安装器 |
| `employee-manifest.json` | 员工包根，列入 `SHA256SUMS` | 统一构建 | 桌面壳盘点、安装器 |
| `.heluo-network-zone.json` | profile 根（`<DSH_HOME>/profiles/<名>/`），权限 `0600` | 安装器 | 企业底座 |
| `forgeNetworkZone` | 运行期服务，不落盘 | 企业底座 | DOP 插件与工作台 |

下面的示例共用同一个员工包：技能管理器双网通用，`office-tools` 只在办公网运行，`dev-tools` 只在开发测试网运行。后两个是为说明适用区域而假设的扩展；仓库当前配置只启用技能管理器，没有扩展声明区域。

**构建输入**是 `services/forge-desktop/desktop-extensions.json`。`enabled` 决定是否随包，`networkZones` 决定适用哪个网络，不写即双网通用。

```json
{
  "schema": "heluo-desktop-extensions/1",
  "extensions": [
    { "role": "skills-manager", "package": "@heluo/forge-plugin-skills-manager", "enabled": true },
    { "role": "office-tools", "package": "@heluo/forge-plugin-office-tools", "enabled": true, "networkZones": ["office"] },
    { "role": "dev-tools", "package": "@heluo/forge-plugin-dev-tools", "enabled": true, "networkZones": ["dev"] },
    { "role": "experts", "package": "@heluo/forge-plugin-experts", "enabled": false }
  ]
}
```

**判定规则**是员工包根的 `network-zones.json`，由统一构建从 `HELUO_NETWORK_ZONE_DEV_DOP` 与 `HELUO_NETWORK_ZONE_OFFICE_DOP` 写出。两个键都不给时不写该文件，此时任何扩展声明 `networkZones` 都会使构建失败。

```json
{
  "schema": "heluo-network-zones/1",
  "zones": [
    { "id": "dev", "dop": "http://devops.corp.example" },
    { "id": "office", "dop": "http://devopsbg.corp.example" }
  ]
}
```

**员工包清单** `employee-manifest.json` 的相关条目如下，尖括号代表实际的摘要与归档文件名。适用区域随扩展条目写入，未声明区域的条目没有该字段；`experts` 因 `enabled: false` 不随包，清单里没有它。

```json
{
  "schema": "heluo-employee-package/1",
  "packages": [
    { "role": "enterprise", "name": "@heluo/forge-enterprise-bundle", "version": "1.2.3",
      "file": "enterprise-plugin/forge-enterprise-1.2.3.tgz", "sha256": "<SHA-256>" },
    { "role": "skills-manager", "name": "@heluo/forge-plugin-skills-manager", "version": "1.2.3",
      "file": "skills-manager-plugin/<归档文件名>.tgz", "sha256": "<SHA-256>" },
    { "role": "office-tools", "name": "@heluo/forge-plugin-office-tools", "version": "1.2.3",
      "file": "office-tools-plugin/<归档文件名>.tgz", "sha256": "<SHA-256>", "networkZones": ["office"] },
    { "role": "dev-tools", "name": "@heluo/forge-plugin-dev-tools", "version": "1.2.3",
      "file": "dev-tools-plugin/<归档文件名>.tgz", "sha256": "<SHA-256>", "networkZones": ["dev"] }
  ]
}
```

**区域记录**是安装器在安装成功路径上写入 profile 根的 `.heluo-network-zone.json`。两个入口原样取自包内规则。

```json
{
  "schema": 1,
  "zone": "office",
  "entries": { "dev": "http://devops.corp.example", "office": "http://devopsbg.corp.example" },
  "detectedAt": "2026-12-09T01:00:00.000Z"
}
```

**运行期服务**是企业底座以 `forgeNetworkZone` 为名登记的服务，共三种取值。`entry` 是当前区域的入口，由底座算好并校验，使用方直接读它。

```js
// 记录有效：zone 取 dev 或 office，entries 是两个区域的入口，entry 是当前区域的那一个
{ zone: 'office', source: 'install', entries: { dev: 'http://devops.corp.example', office: 'http://devopsbg.corp.example' }, entry: 'http://devopsbg.corp.example' }
// profile 里没有记录
{ zone: null, source: 'none', entries: null, entry: null }
// 记录损坏或内容不合规
{ zone: null, source: 'invalid', entries: null, entry: null }
```

**插件怎样拿到结论**：插件不读上面任何文件。安装器运行时插件还没有启动，两者不直接通信；结论由企业底座经宿主的服务机制交给插件，分三步。

1. **底座登记**。企业底座挂载时读取 profile 根的区域记录，以 `forgeNetworkZone` 为名登记为服务（`packages/forge-enterprise-bundle/src/base.mjs`）。它与准入对象 `forgeEnterpriseBase` 在同一次挂载里登记：准入对象只有身份字段，供下游核对底座是否就绪；网络区域单独成一项服务。装配门不通过时两者都不登记，依赖它们的插件也就不加载。

```js
ctx.provide(BASE_SERVICE, status);   // BASE_SERVICE 即 'forgeEnterpriseBase'：准入对象
ctx.provide(`${BASE_SERVICE}@${status.version}`, status);
ctx.provide(NETWORK_ZONE_SERVICE, readNetworkZone(ctx.profileContext.dir));   // NETWORK_ZONE_SERVICE 即 'forgeNetworkZone'
```

2. **插件声明依赖**。插件在自己的 `cordis.patch.yml` 里声明需要这项服务。宿主据此等底座登记之后才加载插件，底座撤销服务时停止挂载它，所以插件启动时结论已经在。下面是 DevOps 插件的声明：

```yaml
# 本层由已选中的企业底座约束，底座服务不可用时不加载子行。
- insert:
    - id: heluo-devops-gate
      name: cordis:group
      group: true
      inject: { forgeEnterpriseBase: true, 'forgeEnterpriseBase@0.1.0': true }
      config:
        - id: forge-devops
          name: '@heluo/forge-plugin-devops'
          config: {}
```

3. **插件取用**。插件在入口函数里按名字取回服务，读 `entry`，再按自己的需要使用：DevOps 插件把它作为 dop 的地址，工作台把同一个值作为 `apiBaseUrl`。`forgeNetworkZone` 与准入对象由同一次挂载登记，装配门放行插件时它已经在了。

```js
// packages/forge-plugin-devops/src/index.mjs
const networkZoneOf = (source) => (typeof source?.get === 'function' ? source.get(NETWORK_SERVICE) ?? null : null);
let network = networkZoneOf(ctx);   // NETWORK_SERVICE 即 'forgeNetworkZone'；得到 { zone, source, entries, entry }
```

底座晚于插件就绪或被撤回时，插件可以用 `ctx.inject` 订阅这项服务：底座登记时回调拿到新值，回调返回的函数在撤回时执行。

```js
// packages/forge-plugin-devops/src/index.mjs，省略错误降级分支
ctx.inject([NETWORK_SERVICE], (scope) => {
  const next = scope.forgeNetworkZone ?? null;
  if (next !== network) {
    network = next;
    syncFaces({ rebuild: true });   // 底座公布：接上区域入口
  }
  return () => {
    if (network !== next) return;
    network = null;
    syncFaces({ rebuild: true });   // 撤回：回到不带区域入口的配置
  };
});
```

这段订阅是可选的。插件都在装配门里：底座撤销时宿主卸载插件，底座恢复时重新加载，插件重新读一次就有新结论；`forgeNetworkZone` 发布后不变。现有两个 DOP 插件保留它作为保险，并有用例覆盖底座晚到的情况。

需要区域结论的新插件照前两步做：按 Forge 扩展的既有要求声明对底座的依赖并在 `cordis.patch.yml` 里 `inject`，在入口函数里读 `ctx.get('forgeNetworkZone')?.entry`。安装器与底座不需要改动。只运行在单一网络的扩展另在 `desktop-extensions.json` 里声明 `networkZones`，由安装期裁剪决定它装不装。

以后增加字段时加在 `forgeNetworkZone` 对象上：字段随底座一起发布，需要它的插件直接读，不需要的插件不受影响，不需要通知任何人。插件与底座按精确版本配对，新字段和新插件同批发布即可。字段清单与增加字段的规则见[企业账号与模型组合包详细设计 §5.1.8](../design/plugins/forge-enterprise.md#518-安装期网络区域记录)。

**各方的读法**：

- **安装器**（`node scripts/init-enterprise-plugin.mjs --release <交付目录> --profile <名> [--network-zone <dev|office>] [--dry-run] [--json]`）：先按 `SHA256SUMS` 核对判定规则，再确定区域。profile 里已有记录且入口与规则一致时沿用；给了 `--network-zone` 时直接采用；否则探测两个入口，恰好一个返回 200 即取该区域，其余情况转交互提示，仍无结论时以 `NETWORK_ZONE_UNDETERMINED` 退出（退出码 1），此时没有安装任何插件，也不写 profile。区域确定后读取清单各扩展条目的 `networkZones`，把不适用当前区域的扩展从本次写入中去掉，随后安装底座与研发套件、写入扩展，成功后写区域记录。`--json` 的结果带 `networkZone` 字段；探测明细以 `http-200`、`http-<状态码>`、`timeout`、`dns`、`tcp`、`error` 等取值描述每个入口。
- **桌面壳**：盘点员工包清单，把企业底座、研发套件与小原AI助手以外的条目对应的归档作为扩展交给安装器。安装器以 `NETWORK_ZONE_UNDETERMINED` 退出时，首启状态页显示「我在办公网」「我在开发测试网」两个选择和「重新自动检测」；用户选择后带 `--network-zone` 重跑安装器，不再探测。
- **企业底座**：挂载时读取 profile 根的区域记录，以 `forgeNetworkZone` 为名登记为服务，不探测、不改写。改写记录文件后须重载 profile 才生效。
- **`@heluo/forge-plugin-devops`**：自身配置合并后 `dopEndpoint` 仍没有值时，取服务里的 `entry`，调用 dop 时追加 `--api-endpoint <入口>`；配置或环境变量已给出地址时原样保留。底座公布或撤回区域时重建读面。传入的入口是否被 dop 采用须核验 CLI 版本（[DevOps 接入详细设计 §5](../design/plugins/forge-devops.md#5-接口与配置)）。
- **`@heluo/forge-plugin-devops-workbench`**：本机连接配置、插件配置与环境变量都没有给出地址时，取服务里的 `entry` 作为生效地址，`configSource` 记为 `network-zone`；`GET /api/forge-devops-workbench/config` 同时回报 `configSource` 与 `networkZone`（[工作台契约](../contracts/devops-workbench-contract.md)）。
- **CLI、工具与后台任务**：不读上述任何文件。需要区域或入口时由所在插件的 Host 侧按上面的取法读 `forgeNetworkZone`，再把结果传给命令行，例如 `--api-endpoint`。

**场景示例**沿用上面的员工包：

| 场景 | 安装器 | 区域记录 | `forgeNetworkZone` | DOP 插件与工作台 |
|---|---|---|---|---|
| 办公网机器，自动判定 | 探测得 `office=http-200`，`dev` 不可达（`dns`、`tcp` 或 `timeout`），取 `office`；装入技能管理器与 `office-tools`，不装 `dev-tools` | `zone: office` | `office` / `install` | 没有配置地址时请求发往办公网入口，工作台 `configSource` 为 `network-zone` |
| 开发测试网机器，同一个包 | 探测得 `dev=http-200`，`office` 不可达，取 `dev`；装入技能管理器与 `dev-tools`，不装 `office-tools` | `zone: dev` | `dev` / `install` | 请求发往开发测试网入口 |
| 两个入口都没有应答，桌面首启 | 以 `NETWORK_ZONE_UNDETERMINED` 退出，未安装任何插件 | 不写 | 底座尚未装配 | 用户选择「我在办公网」后带 `--network-zone office` 重跑，结果同第一行，`networkZone` 多出 `selectedBy: 'user'` |
| 两个入口都没有应答，命令行非交互 | 同上退出，提示用 `--network-zone` 重跑 | 不写 | 底座尚未装配 | — |
| 本机「连接配置」里手填了地址 | 不受影响 | 不受影响 | 不受影响 | 手填地址原样生效，工作台 `configSource` 为 `local-override`，区域入口不替换它 |
| 插件先于底座就绪 | — | — | 底座就绪时公布 | 起初按未配置处理，底座公布区域时接上区域入口 |
| 记录缺失或损坏 | 重跑安装器重新判定 | 无文件或不可读 | `zone: null`，`source` 为 `none` 或 `invalid` | 与服务未就绪时一致，不补默认地址 |
| 包内没有判定规则 | 不探测、不写记录，其余照常 | 不写 | `zone: null` / `none` | 同上；清单里没有带 `networkZones` 的条目 |

`--json` 结果里的 `networkZone` 随结论而变：自动判定并写入是 `{ "zone": "office", "recorded": true, "probes": { "dev": "dns", "office": "http-200" } }`；沿用已有记录是 `{ "zone": "office", "recorded": true }`；用户指定时多出 `"selectedBy": "user"`；`--dry-run` 的 `recorded` 为 `false`；阻断时是 `{ "zone": null, "probes": { "dev": "dns", "office": "tcp" } }`。

## 5. Agent Skills 与项目技能

项目级制作 Skill 保存在 `.agents/skills/heluo-forge-release-bundle/`。其 `SKILL.md` 使用符合 [Agent Skills 规范](<https://agentskills.io/specification>)的 YAML frontmatter、`name` 和 `description`，目录名与 `name` 一致；操作步骤、脚本、示例及手册按 `scripts/`、`references/`、`assets/` 的需要组织。规范不规定助手如何扫描目录或允许运行脚本，因此标准格式、实际发现、交互能力和脚本执行能力分别验证。规范核验日期为 2026-11-10。

仓库内的项目级技能统一放在 `.agents/skills/<name>/`。随公开发布工具链交付的只有 `heluo-forge-release-bundle`，其余为贡献者侧的研发技能，不进入公开发布资源。部分技能附带 `agents/openai.yaml`，该文件只承载宿主界面的显示名与简短描述，不承载技能语义；技能正文与引用资源仍是唯一事实来源。

Skill 不依赖 Codex 专有接口、工具名或路径；由具备读取技能资源和运行脚本能力的兼容助手执行。脚本及普通 SOP 应可由制包人员直接调用，Agent 不代替确定性配置校验或归档处理。跨助手能力取决于各宿主的发现、权限与交互实现，不能仅凭文件格式宣称所有助手均已验证。

实施范围包括新增的制作 Skill 与现有员工研发 Skill：

| Skill | 实施范围 | 兼容性要求 |
|---|---|---|
| `.agents/skills/heluo-forge-release-bundle/` | 引导获准的 GitHub Actions 构建、草稿验收和失败恢复。配套 SOP 提供获准的两段式回退与终端交付步骤 | 兼容能读取项目技能和相对引用的宿主。离线工具链的回退步骤可由打包人员直接执行 |
| `packages/forge-engineering-bundle/skills/issue-delivery/` | 维护已有研发 Skill 的标准 frontmatter 与引用资源 | `name` 与 `issue-delivery` 目录一致；DSH 以 `enterprise-issue-delivery` 入口注册，保持按需加载（指令显式点名时模型可加载，交接执行前需用户确认）、卸载清理和原有 Teamflow 职责 |

现有 DSH provider 从 `clauses.json` 提供发现摘要并读取包内 Skill 正文。标准元数据与宿主摘要须有一致性约束，避免形成互相矛盾的维护入口；实际注册名称是宿主的命名空间映射，不要求改名或迁移已有 DSH 入口。元数据变更后须验证候选、正文及相对 `references/` 在真实目标宿主仍可读取，不能只凭标准文件校验宣称 DSH 已兼容。

仓库已有项目级制作 Skill 与员工侧研发 Skill，二者的 `SKILL.md` 均含 frontmatter。本机 `skill-creator` 快速校验器未覆盖目录名一致等全部规范规则，也与规范可选字段的支持范围不同，不能单独作为标准合规判据；标准格式、宿主实际发现和引用资源可读性仍须分别验证。项目级制作 Skill 不因存在于源码树而自动出现在 Release 下载或 DSH 员工环境。

## 6. IAM、个人 Key 与升级

目标企业部署使用预注册的机密客户端，授权码采用 PKCE S256 与回环回调。小原 Work 桌面版在独立浏览会话中承载认证，DSH Web 在浏览器内交互。管理员通过受控运维流程在目标终端预置密钥，使用 `heluo-forge client-secret set --issuer ... --client-id ... --method ... --ref ...` 从标准输入将原始密钥写入现有加密 SQLite 凭据库。Host 通过独立受信来源读取。插件包内 IAM 字段限于企业地址与非秘密元数据。管理员显式选择 `--embed-client-secret` 时，交付目录以独立密钥文件和摘要绑定描述携带客户端密钥；安装器按绑定信息写入目标凭据库，源文件按 [§4.3](#43-安装首启与更新) 的交付条件处置。未选择该方式时由管理员独立预置。两种流程均须在首登前完成；运行时只从受信凭据库读取。见[桌面壳详细设计](../design/services/desktop-shell.md#壳内企业认证)。

public / none 是兼容默认值，仅适用于已验证授权码换票与刷新均允许免客户端认证的部署。机密授权使用 V2，公共授权使用 V1。模式、认证方法或密钥修订变化后重新登录，旧授权禁止迁移或重放。企业登记、实际方法、回调与首次计划续期由 [#408](https://github.com/hrygo/heluo-forge/issues/408) 和平台验收 [#123](https://github.com/hrygo/heluo-forge/issues/123) 取证。

两种模式均执行 IAM grant、个人 Key 存储和模型 / 工具消费的原子性、可信来源与 fail-closed 门禁。凭据组合和目标平台分别按 [#121](<https://github.com/hrygo/heluo-forge/issues/121>)、[#182](<https://github.com/hrygo/heluo-forge/issues/182>) 核验。

个人 Key 与可信 issuer、用户和规范化网关地址的绑定、旧记录迁移、地址变更提示和 A→B→A 并发处理由 [#226](<https://github.com/hrygo/heluo-forge/issues/226>) 单独跟踪，不作为 #222 的验收条件。在该项完成前不能宣称现有实现已防止旧 Key 向新地址发送；网关地址切换的运行安排须考虑这一已知缺口。

## 7. 与受控文档的关系

[需求基线](<../requirements/requirements-baseline.md>)定义范围；[总体架构](<platform-architecture.md>)记录 IAM 客户端认证和官方宿主集成决策；[IAM 主设计](<../design/plugins/forge-iam.md>)定义身份与凭据准入。历史企业回函保留原文，真实支持情况以实际联调为准。企业组合、制品源和推广实施文档明确内部文件交付与官方宿主的许可边界；根 README 保持产品宣介职责。

[机密认证隔离契约](<../contracts/iam-client-auth-isolated.md>)定义受信来源、配置校验与登录授权隔离。仓库已有制作与公版构建脚本及离线测试，制作脚本、发布工作流和员工初始化脚本的实现及本地验证边界见[设计索引 §2.2](<../design/README.md#22-实现与验证入口>)；实际公开 Release、员工终端安装与企业环境须分别验收。

## 8. 验证与验收

| 验证层次 | 判据与归属 |
|---|---|
| Skill 与公版 | frontmatter、名称、目录和资源路径有正反例；公开包无企业配置并核验目标组件、许可证与依赖闭包 |
| 制作器 | 必填项、来源摘要、特殊字符、路径越界、已有输出和取消操作均有正反例；日志和报告不含敏感值 |
| 制品一致性 | 仅约定配置 / 清单发生变化，平台组件字节、模式与依赖闭包保持，私版摘要从最终文件计算 |
| 宿主集成 | miniceM 对候选作记录并选定简便方式；本地可重复检查插件实际安装挂载、权限、失败提示和数据保留，不重新签名或公证 |
| 身份与存储 | 本地核验私版仅含非秘密配置、密钥独立预置、双 grant 认证、S256、issuer、回调与凭据门禁。企业 IAM 和网关另做目标环境联调 |
| 目标环境 | §1 所列目标的安装、升级、回退及安全检查由 [#123](<https://github.com/hrygo/heluo-forge/issues/123>) 独立验收；缺环境标 BLOCKED，未运行标 NOT RUN |
| 网关地址绑定 | 由 [#226](<https://github.com/hrygo/heluo-forge/issues/226>) 独立设计、实现和验收，不作为本方案实施 issue 的关闭条件 |

正式员工包构建与草稿资产通过 Actions 终检。公版构建、两段式回退和员工初始化具备本地验证基础。目标终端及真实企业联调继续按目标环境实测，验证状态以[设计索引 §2.2](<../design/README.md#22-实现与验证入口>)为准。

## 9. 实施顺序

1. 完成受控文档同步；miniceM 调研并选择官方宿主轻量集成方式，记录成本、许可与未验条件。
2. 构建公版、制作 Skill 与私版制作器，并完成可重复的离线正反例；核验机密认证配置与凭据隔离，同时覆盖 public 兼容路径。
3. 按选定方案完成宿主与插件的安装引导及本地核验；个人 Key 网关绑定按 #226 独立排期。
4. #123 在六类目标环境及原有 UOS 目标记录真实安装、运行、安全和企业联调结果；目标平台开放以各自证据为准。

## 10. 待核验事项

| 事项 | 责任与处理 |
|---|---|
| 两条低成本宿主集成候选 | miniceM 比较用户步骤、平台可用性、许可、数据保留及实现 / 运维成本，选择并记录 |
| 机密客户端登记、两个 grant 的认证、S256、issuer、回调和首次计划续期 | 在实际企业 IAM 与目标终端取证，包含首次计划续期提交新授权及会话维持可用 |
| 各架构官方宿主及企业再分发许可 | 按实际版本、来源、架构、签名状态和上游许可核验；不假定所有平台有官方预编译发行物 |
| 本项目公开插件及工具许可 | 公开 Release 前明确下载、使用与再分发范围 |
| 平台凭据与运行依赖 | #182 负责后端逐目标取证，#123 负责端到端和安装生命周期；未取证不开放相关能力 |
| 私服、AIHUB 与内部文件交付 | 分别验证实际导入、权限、版本与完整性；本地打包不等于企业交付通过 |
| 网关 Key 地址绑定 | #226 单独跟踪，未实施前保留风险和未验证状态 |
