# Changelog

本文件记录 **小原 Work（HeLuoForge）** 项目的所有重要变更，并作为 GitHub Draft Release Notes 的唯一事实源（Single Source of Truth）。

格式遵循 [Keep a Changelog 2.0.0](https://keepachangelog.com/en/2.0.0/)，版本编号遵循 [Semantic Versioning 2.0.0](https://semver.org/spec/v2.0.0.html)。

每个版本章节以一段面向用户的价值摘要开头，说明本版带来的可感知能力、交互改善或成本变化；摘要之后按标准分类记录可核验的详细变更。`Unreleased` 按相同结构维护，发版时与详细条目一并晋升。

## [Unreleased]

## [0.2.10-test.9] - 2026-12-17

本版优化 Windows 升级安装耗时与首启诊断信息，并将随包扩展归档纳入升级回滚保留，修复旧版恢复后成员钉定可能失败的问题。

### Changed

- 优化 Windows 升级安装耗时：旧版安装目录改为顶层目录级改名搬移并在安装完成后分离删除旧文件，进程检测先走进程内插件并在运行时才回退按用户过滤，固定等待改为有界短轮询；安装耗时回执补充进程检测耗时与目录级搬运标记，首启日志补充安装盘类型与杀软产品（#1063）。

### Fixed

- 修复桌面升级回滚缺少旧版随包扩展归档导致的 ENOENT 与恢复未确认：随包扩展安装时归档到持久目录，升级前准备覆盖全部受管 file: 依赖归档，回滚从本地归档恢复旧扩展，旧套件恢复失败时不再执行成员钉定（#1072）。

## [0.2.10-test.8] - 2026-12-17

本版新增 Windows 安装耗时记录并在首启日志输出安装统计，同时修复带研发 CLI 工具链依赖的旧 profile 离线升级失败问题，并提供更清晰的缺失离线元数据错误提示。

### Added

- Windows 安装器记录安装总耗时、旧卸载器与解压等分段耗时，并在首启日志输出 install.timing 一行便于排查安装慢的问题（#1069）。

### Fixed

- 修复带研发 CLI 工具链依赖的旧 profile 升级时因隔离环境哑源导致 ERR_PNPM_NO_OFFLINE_META 失败的问题：受管离线包操作按 profile 是否存在 registry 依赖选择空配置哑源或只含默认与 scoped registry 行的最小配置，继续 offline=true；缺失离线元数据以独立错误码 PROFILE_OFFLINE_META_MISSING 报告并保留重置并重试入口（#1071）。

## [0.2.10-test.7] - 2026-12-17

本版新增随包扩展禁用配置、云端专家委派与一次性沙箱执行、DOP 工作台企业内网 OIDC 自动换票能力，修复打包版 CLI 绑定失败和技能管理器 Nacos 地址校验问题，并支持开发测试网与办公网共用 HTTP/HTTPS 客户端数据采集地址。

### Added

- 员工包构建配置 deploy/build.json 支持 disabledExtensions：列出的桌面扩展照常随包并安装，但安装后不选中、不启用；仓库当前将 DOP 工作台与专家智能体设为随包禁用（#1054）。
- 在 DSH 对话中输入 @ 即可选择云端专家，确认委派后可在同一会话追问，并从回复下方下载专家交付的文件（#1047）。
- DOP 工作台新增 UAM OIDC 自动换票支持：使用企业账号令牌换取短期 DOP 会话并仅在进程内存按会话隔离缓存，解决企业内网登录后接口返回 403 的问题（#1056）。

### Changed

- 客户端数据采集支持开发测试网和办公网共用 Elasticsearch 地址。可配置 HTTP 或 HTTPS。HTTP 会明文传输写入凭据和事件数据，推荐使用 HTTPS。未配置上报时，桌面插件仍可注册统计接口，事件不落盘、不补传（#949）。

### Fixed

- 修复打包版小原 Work 启动时读取 app.asar 内置覆盖层失败导致终端 heluo-forge 报 IAM_CLI_BINDING_MISMATCH 的问题，并在覆盖层不可读时先撤回旧绑定（#1060）。
- 修复技能管理器 Nacos 服务地址校验：dev 与 office 的 serverUrl 必须包含并以 /nacos 上下文路径结尾，缺失时在制包阶段拒绝并提示，避免出包后才在运行期发现企业技能库不可用（#1065）。

## [0.2.10-test.6] - 2026-12-16

修复 Windows 桌面端 NSIS 安装包构建阶段重试标签展开异常导致构建中止的问题，恢复 Windows x64 安装包产出并重新校验全端测试交付包。

### Fixed

- 修复 Windows 桌面安装包在生成 NSIS 安装器时因解压失败重试标签无法解析而构建中止的问题，Windows x64 安装包恢复产出（#1051）。

## [0.2.10-test.5] - 2026-12-16

本版提供完整的四端带壳桌面安装包与中文化桌面菜单体验，支持首次启动强制完成企业认证与 256K 上下文模型配置、进程内企业会话复用、Git 与企业 Nacos 技能订阅、多网络小原 AI 助手与 EGM 交付，以及日志定量轮转与托盘状态展示；同时修复企业模型图文请求、Windows 研发套件首启安装隔离、离线强制更新及 Linux 打包兼容等问题，随包扩展与区域配置改由仓库构建配置统一管理。

### Added

- 企业包可选启用桌面数据采集，记录应用运行、对话计数、任务时长、模型结果及插件与技能使用情况。断网时在本地限量暂存，恢复后按安装网络区域写入 ES 7.x 月索引。采集内容不含对话正文、业务文件或明文账号（#949）。
- 小原AI助手支持随 macOS ARM64、Linux ARM64 和 Linux x86_64 桌面应用交付。与 Windows x64 一样，首次安装默认关闭，升级保留启停状态。绑定后在支持的平台上请求防止系统空闲休眠（#240）。
- 内网下载页增加 macOS arm64 DMG 与 Linux x64、arm64 DEB，四端安装包随站点 ZIP 交付。下载和校验清单链接统一使用 `/heluo-forge/` 前缀（#921）。
- `forge-plugin-skills-manager` 支持 Git 仓库技能订阅与受控对话内操作能力（#888）。
- 建立项目 `CHANGELOG.md` 规范与 Release Notes 自动联动机制（支持 `check:changelog`、`changelog:draft`、`changelog:release`、`changelog:extract`）。
- `node scripts/env-contract.mjs` 新增 `template`（输出发布配置文档的骨架）、`validate`（保存前用构建的规则核对文档）与 `stage`（工作流的暂存步骤）三个子命令。
- DOP 工作台随员工包交付：登记为桌面扩展 `devops-workbench`，发布配置文档的 `common.build.desktopExtensions` 列出它时，员工包作业构建它一次并随四个桌面安装包交付，两个网络都装，没有自己的配置键；地址取安装期判定的网络区域入口或工作台自己的连接配置。单独安装的方式不变（#993）。
- `node scripts/env-contract.mjs` 新增 `schema` 子命令，输出发布配置文档形状的 JSON Schema 并入库为 `docs/contracts/release-config.schema.json`：每个可携带的键在它的路径上并带说明，必填的键在 `required` 里。管理员在文档里写 `$schema` 指向它的一份副本，编辑器即补全键名并标出写错的键；取值仍由 `validate` 核对（#966）。
- 新增随包扩展 `@heluo/forge-plugin-egm`（`egm` 桌面扩展角色），随员工包交付完整 Elephant-Goldfish Model（9 个 `/egm*` 技能、`agents/`、`resources/`、`docs/` 与 DSH 适配手册）：构建期按仓库内审查通过的 lock 固定上游 commit、版本与归档摘要后下载并校验白名单快照，记录溯源元数据；小原 Work 的 `/egm` 未指定流程时默认 `egm-lite`，9 个技能保持上游仅用户显式调用策略，停用扩展即移除全部技能且不修改 `~/.dsh/skills`（#992）。
- env-contract.mjs 的 validate 与 stage 新增 --build-config <file>，本地演练可以指定另一份随包范围，缺省读所在检出的 deploy/build.json；工作流不带这个参数，check:repo 对带它的暂存或构建步骤报错（#1042）。
- 桌面端新增日志定量轮转与托盘版本状态展示：首启日志超 2 MiB（保留 1 份副本）与事件日志单日超 10 MiB（保留 3 份副本）自动轮转并在跨日切换时清理过期副本；系统托盘首行展示应用版本号与当前运行状态，图标提示同步反映工作台与更新状态（#794）。
- 新增「小原 Work」产品 UI 设计规范，统一产品命名、品牌 Design Tokens、排版度量、设置侧栏排序、渐进式披露与无障碍等前端设计基线（#887）。
- 新增壳内企业登录会话的进程内保留与受信打开：开启后，壳内登录过的企业账号可被插件经底座的 ctx.iam.openTrusted 借用到自己的授权页，用户不必再输一次账号密码。会话不落盘，进程退出即失效，登出或切换账号时清空。默认关闭，由发布配置 common.desktop.iam.sessionReuse 开启，可借用会话的插件、伙伴站点与回调地址随员工包登记（#907）。

### Changed

- DSH 基线升至 `0.3.0-rc.2`：同源守卫改用唯一的 owner `connection.admit`（来源策略与凭据一并校验），压缩默认值钩子在 Loader 兄弟行就绪后才公布底座服务，安装演练与锁定宿主用例在 rc.2 上复验（#963）。
- 桌面壳 Electron 钉在 `44.11.5`：内置 Node 24.22.3 满足根工程 `>=24.22.3` 的运行时下限，并位于 dsh 原生加载器的 Electron 指纹白名单内；桌面钉版测试与锁文件同步更新。市场插件的 `engines.dsh` 下限在非零补丁基线上保持同线基础版本，`apply --engines` 与 `check` 使用同一公式。
- Draft Release 正文改为严格取自 tag 中对应 `CHANGELOG.md` 版本正文，构建溯源移入独立清单资产；发布链路保持 Draft-only，并在终检复核正文摘要、草稿状态与 `published_at:null`。
- `forge-plugin-experts` 完成 V1.1.0 Phase 1 架构收敛：退役 Track B `@` 语法，引入 `LOCKED_REVOKED` 锁定态与策略绑定校验（#880）。
- `forge-plugin-devops-workbench` 重构 RMP SSO singleflight 取消解耦与缓存代次管理，避免并发请求互相取消导致登录态失效（#872）。
- `forge-core-iam` 个人访问凭证不再按网关地址绑定（ADR-37）：企业迁移 AI 网关地址后，已保存的凭证继续用于新地址，员工升级无需重新申请或录入，已启用模型与首选模型保留；需要重录时界面说明原因并提供网关控制台入口（#910）。
- 发布配置的取值入口改为 `release-bundle` 环境的一个 Secret `HELUO_RELEASE_CONFIG`，取值是一份分 `common` 与 `plugin` 两部分的 JSON 文档（ADR-39）：不属于任何插件的取值在 `common`，每个插件在 `plugin` 里有一段，取值按路径写在段里，如 `plugin.iam.clientId`、`plugin.xiaoyuan.dev.apiBaseUrl`、`common.build.desktopExtensions`。插件的段就是插件的配置：出包时去掉各分组里的 `secrets`，原样写进员工包的统一配置文件，文档与插件配置之间不另设名字映射。密钥只写在所属分组的 `secrets` 里：属于某个网络的放在那个网络里，如 `plugin.xiaoyuan.office.secrets.pulsarToken`；属于插件整体的放在它那一段里，如 `plugin.iam.secrets.clientSecret`。引用名由路径推出，如 `xiaoyuan_office_pulsar_token`，密钥清单里的条目不变。取值随网络变化的键按网络名 `dev`、`office` 分组，两个网络的取值都随包交付，由插件按安装器判定的网络选用。工作流只映射这一个 Secret，由暂存步骤校验后交给统一构建，新增发布配置键只改声明；报错与步骤摘要按文档里的路径点名。桌面扩展是否随包、适用哪个网络并入同一份文档，由企业的配置决定；首次出包前须先保存该 Secret，文档里用 `common.build.desktopExtensions` 指定随包的扩展（#783，#966）。
- 发布配置键只以它在文档里的路径为名，如 `plugin.iam.clientId`、`plugin.nacos.serverUrl`：声明、发布配置文档、本地演练的配置文件、报错与清单都认这一个名字，不再有 `HELUO_<模块>_<键>` 形式的键名，也不从环境逐键读取。本地演练的配置文件改为每行 `路径=取值`，`--config-from-env` 读 `HELUO_RELEASE_CONFIG` 变量里的整份文档；技能管理器独立制包的专用配置文件同样改用 `plugin.nacos.*` 路径，照旧写法 `HELUO_NACOS_*` 报 `CONFIG_INVALID`。运行时源码读取 `HELUO_RELEASE_CONFIG` 由 `check:repo` 报出（#783，#966）。
- 暂存文件读完即删：统一构建带 `--remove-config-json`，读完暂存文件就删除它，文档被拒时同样已删；员工包作业末尾无论成败都清理暂存文件。构建步骤及其子进程的环境里没有任何配置取值（#783）。
- 更新公钥 `common.desktop.publicKey` 在发布配置文档里写成一行：去掉 PEM 的换行，可省去 BEGIN 与 END 两行，出包时还原为标准 PEM（#966）。
- 随员工包交付的插件除企业底座外统一归桌面扩展（ADR-40）：研发套件与小原并入扩展登记表，是否随包只看发布配置文档的 `common.build.desktopExtensions`；每个列出的扩展由员工包作业构建一次并随员工包交付，桌面作业只搬运核对。终端的插件资产只含企业底座。首次用新构建出包前须在文档里写出要随包的扩展，要带研发套件写 `engineering`（#955）。
- 小原可以限定网络：发布配置文档的区域键 `common.build.extensionZones.xiaoyuan` 写 `dev`、`office` 或两者，不写即两个网络都装、九个键都必填，与此前一致；限定了网络，员工包只带那些网络的连接与令牌，必填的键只有机器人名称与那些网络的四个，别的网络的键被拒绝。安装器按与其它扩展相同的规则裁剪，小原只在适用网络的终端上安装，此前已经装好的小原不动（#993）。
- `forge-plugin-xiaoyuan` 办公网环境的配置键由 `oa` 改为 `office`，与开发测试网的 `dev` 及发布配置文档里的网络名一致：企业命名空间与开发 Profile 的行配置都只认 `office`，照旧名 `oa` 写的配置在启动时被拒绝，不会被悄悄忽略。令牌的凭据引用由 `xiaoyuan_oa_pulsar_token` 改为 `xiaoyuan_office_pulsar_token`，密钥清单里的条目相应改名；开发 Profile 的行里把 `oa:` 改成 `office:` 即可，旧引用没有随已发布的版本交付过，不涉及迁移（#966）。
- 变更日志日常协作改为 changelog.d/ 单 PR 碎片文件模式，新增 pnpm changelog:add、CI PR 门禁与 changelog-entry/changelog-release 两个 Agent Skills，消除多并发 PR 编辑 CHANGELOG.md 的合并冲突（#1009）。
- macOS 桌面应用菜单统一为中文，新增“关于 小原 Work”“检查更新…”和“设置…”入口，并消除菜单中泄露的内部包名（#1020）。
- 强制所有非发版 PR 通过 changelog.d/ 提交变更碎片，支持 no-changelog 受控豁免与 dependabot 自动豁免；支持从分支自动推断碎片 id 与 slug、本地零参数 check-pr 预检、防重命名绕过及发版预检零碎片残留校验（#1029）。
- 企业模型默认容量调整为 256K 上下文与 64K 最大输出，用户可设置的上下文上限为 256K（#1035）。
- 优化首装引导体验：强制完成企业认证与网关 Key 绑定，支持按配置展示网关控制台与创建凭证教程双入口及排障摘要复制兜底，自动选中首个可用流式模型并补全登录取消与凭证失效状态回退（#1036）。
- 哪些桌面扩展随员工包交付、各自适用哪个网络，改由仓库的构建配置文件 deploy/build.json 的 build 段决定（build.desktopExtensions 与 build.extensionZones.<插件目录名>），随代码评审、对打 tag 的提交生效；列表与区域键写插件在 packages/ 下的目录名，写完整包名也认，不再使用扩展的角色短名，调整随包范围不再需要修改 release-bundle 环境的 Secret；发布配置文档与本地 KEY=VALUE 文件不再携带 common.build.desktopExtensions 与 common.build.extensionZones，写了即被拒绝并指向该文件。列表没列的扩展，它在文档里的键与令牌不交付、不报错，步骤摘要按路径列出这些键。迁移：管理员首次用新构建出包前，从文档里删掉这两个键，其余不动；不删则暂存步骤以 CONFIG_INVALID 停下（#1042）。
- 技能管理器的企业 Nacos 配置迁入发布配置 `HELUO_RELEASE_CONFIG` 的 `plugin.skills-manager`（支持 `dev` 与 `office` 双网、允许全留空，填任意项时对应适用网络的 4 项键须完整并通过校验；账号密码随 `secrets/` 清单加密交付并写入凭据库，运行时依据 `forgeEnterpriseBase.network.zone` 选用网络并在未判定区域时视为未配置），并移除已废弃的 `plugin.nacos.*` 旧形态与独立预置打包入口（#1044）。
- 企业启用客户端数据采集后，使用事件可附上当前企业账号的姓名、工号、部门和所属中心。插件详情页说明采集范围和补传方式，带 `-test.N` 后缀的测试版也能正常上报。管理员升级前需核对 IAM 字段映射，并在 ES 模板和已有月索引中添加 `user_name`、`work_no`、`department` 和 `parent_department` 字段（#949）。

### Removed

- 移除本机 Web 版本适配，产品仅以带壳桌面应用发布（ADR-38）：员工包 zip 加启动器的自装方式与两段式制作流程退役，三平台终端验收完成前没有回退形态；品牌包不再接管 Web 应用清单（#826）。
- `heluo-forge` 命令行入口删除 `--session` 选项，只读取桌面会话，带该选项的调用退出码为 64；安装器 `init-enterprise-plugin.mjs` 只接受 `heluo-desktop` profile，删除 `--install-host` 与 `--host-version`，命令行登记只保留桌面会话（#826）。
- 删除 Windows ARM64 支持：兼容检查工作流与 `windows-arm64` 套件移除，Windows 只在 x64 取证（#826）。
- 删除工作流里逐键映射的配置块及其生成与同步检查（`node scripts/env-contract.mjs write`、`check-sync`），以及仓库内的桌面扩展开关文件 `services/forge-desktop/desktop-extensions.json`（#783）。
- 删除仓库变量 `HELUO_WITH_ENGINEERING` 及出包参数 `--with-engineering`、桌面暂存参数 `--with-desktop-extensions`；员工包统一配置文件不再写 `install.desktopExtensions`，扩展与适用网络只在员工包清单的行上（#955）。
- 删除管理员命令 `heluo-forge credential set`：不是 IAM 客户端密钥的密钥只随员工包交付，由安装器写入；小原随包时两个令牌必须随包给出，不再支持留空后由管理员在各终端预置。`heluo-forge client-secret set|replace` 不变（#956）。

### Fixed

- 「自动电脑操作」按官方支持范围提供入口：只有 macOS 14 及以上版本和 Windows 11 x64 可开启；macOS 13、Windows 10、Windows ARM64、银河麒麟等 Linux 终端与 WSL 不再显示一个开启后无法工作的开关，核心桌面功能不受影响（#980）。
- 停用依赖官方 Desktop 共享纹理链路的 `app-cast` 预览入口（带 `name` 守卫）；Computer use 权限页不再显示「显示实时预览」开关。核心 CUA 的权限、观察、截图与输入不受影响，`ui-cua` 用户配置与共享 `frame-forwarding` 行不改动（#979）。
- 修复 `scripts/stage-desktop-payload.mjs` 的 `pruneRedundantOfficeEngine` 未识别 `@deepseek-ai/libreoffice-kit-linux-*-glibc` 导致 Linux DEB 暂存报错 `STAGE_LAYOUT_INVALID` 的问题，并补充正反向回归测试。
- 修复 `release-bundle.yml` 中 `employee` 作业内联 `node -e` 脚本因注释单引号提前闭合导致的 `ENOENT: open 'flag'` 失败，并补充工作流引号与语法回归测试。
- 修复桌面安装包启用「自动电脑操作」后 Computer Use 助手因原生包解包规则不匹配而无法准备的问题：macOS arm64 安装包现按实际 CUA 包名解包原生树，助手可正常启动并对前台应用完成观察与文本操作；同时补齐暂存树缺失时的容错与相应打包回归（#978）。
- 宿主探针在 `DSH_HOST_PROBE_ONLY` 指定未知检查或没有任何选中项时不再以 `0/0` 退出 0；子代理启动失败时探针模型适配器也会注销。
- 凭据 CLI 绑定把缺失的 `overlayPaths` 视为不可读并撤销离线授权，不再跳过桌面就绪 overlay 检查；`fail-loud` 只走一个致命通道。
- 修复 CI 环境下 git 启动竞态条件与 IAM 日志轮转偶发失败问题（#897）。
- `@heluo/forge-plugin-devops-workbench` 本地文档澄清超 32 KiB 时改为按字节边界截断并在警告中说明，不再直接拒绝（#751）。
- `@heluo/forge-plugin-devops` 补齐告警框内边距度量常量，生成 CSS 不再出现 `undefinedpx`（#749）。
- `@heluo/forge-plugin-devops` 子进程出口统一脱敏注入的 `DEVOPS_API_KEY`（含托管解析注入），回调与 Promise 两路一致；按字节截断不残留末尾无效替换字符（#747）。
- 品牌包与研发套件的详情页不再把 Web 应用清单、主屏安装名和「Web 与企业桌面」写成受支持内容，与产品仅以带壳桌面应用发布一致（#826）。
- 员工包带小原插件时，统一构建的终端插件资产导出与草稿核对不再以 `PACKAGE_UNEXPECTED` 中止；站点包在受限渠道下照常组装，无认证站点仍拒绝带小原私有配置的包。
- 本地演练用配置文件且带小原的键时，统一构建以「不是这一步写入的键」拒绝出包；现在只把 IAM 的键交给制包器判定，小原、桌面壳、网络区域与扩展列表的键各走自己的读取函数，带小原键的配置文件与文档出同一个包（#783）。
- 修复升级后企业模型发图、带图追问或读取图片文件时误报网关调用失败的问题。图片无效或超限时，开启调用统计也能正常省略图片重试（#1039）。
- 修复桌面端强制更新离线重启后未持续拦截的问题：已生效的强制版本要求会持久保存并继续校验，本地缓存已通过 SHA-512 校验时可离线安装或交接；历史员工包不再覆盖已采用受管底座契约的 profile；研发套件以独立用户选择记录保留「已卸载」选择并支持合法原生重装复用，不再因旧回执损坏或版本差异被误拒；受管安装首次写入因 pnpm store 不一致被拒时，若核对原状态未变则释放维护锁以便纠正后重试（#671）。
- `@heluo/forge-plugin-skills-manager` 发现页列表改为并发核对技能在线状态，重复进入与翻页复用 60 秒内的核对结果，点「刷新」可强制重新核对；查看技能详情不再下载完整安装包，也不再计入下载次数，下载到本地时仍只下载一次。企业 Nacos 实例未提供版本详情接口、只读账号无权访问或响应过大时，详情自动回退为原有下载方式并计入下载次数（#798）。
- 修复员工包安装器把 PATH 上同名外部 CLI（如 GitHub CLI gh）误当企业 CLI 复用的问题：按包目录、包装脚本与 --version 标记确认归属，低于已取证版本的入口不按就绪复用，并如实记录就绪状态与移除失败（#900）。
- 修复 Windows 员工端首次启动安装研发套件时因个人 npm 配置干扰导致失败且缺少根因输出的问题：受管安装自动隔离用户与全局 .npmrc，钉定研发套件离线执行，失败与回滚诊断保留退出码与关键错误信息；安装失败且留存可恢复锁时直接提供「重置并重试」入口（#983）。

## [0.2.7] - 2026-12-10

用户在工程套件安装后可开箱使用 Teamflow，并在办公网与研发网之间自动获得正确的网关路由；桌面窗口、IAM 身份信息与宣传视频工具链也同步完善，减少环境切换和手工配置。

### Added

- 工程套件安装时自动伴生安装 Teamflow 插件，实现研发协作开箱即用（#857）。
- 新增办公网与研发网网络域自动识别能力，按运行环境自动路由 DOP 与小原助手网关（#779, #893）。
- IAM UserInfo 接口新增 `email` 字段支持（#852）。
- 桌面端新增顶部边缘双击缩放窗口与拖拽热区优化（#863）。
- 新增 HyperFrames 驱动的 `promo-kit` 宣传视频渲染模板与脚本能力（#859, #866）。

### Changed

- 重构 `@heluo/forge-plugin-experts` 设置面板交互并沉淀 V1.1.0 设计方案（#860, #876）。
- 更新官网下载页与桌面首页品牌标语（#881）。
- 新增插件工程规范 P10（#878）；发布流水线改为始终构建并校验站点离线包（#844）。

### Fixed

- 修复 IAM CLI 文件锁持有者校验，结合 PID 与进程启动时间防止误判陈旧锁（#890）。
- 修复 Linux 桌面端 `nativeTheme` 主题与系统浅/深色偏好不同步的问题（#848）。
- 修复桌面端快捷键提示文案展示异常（#851）。

## [0.2.6] - 2026-12-09

用户可获得更稳定、可暂停续传的桌面更新体验，并在扩展插件升级时由统一清单自动协调版本；UOS/Linux 安装与网关接入问题同步修复。

### Added

- 内网更新器新增实时下载进度展示、并发 blockmap 差分拉取与断点续传能力（#839）。

### Changed

- **BREAKING**：桌面端扩展插件改为可配置化清单驱动、统一锁步升级，并移除包版本号中的 `-corp.N` 后缀（#812）。
- 调整小原助手网关路径前缀并固定租户上下文（#841）。

### Fixed

- 修复 UOS/Linux DEB 安装包沙箱权限与菜单栏显示异常（#842）。

## [0.2.5] - 2026-12-09

Windows 用户可按系统主题自动切换深色界面，Linux 用户可在 DEB 安装时完成 IAM 客户端凭据配置；覆盖重装不再依赖旧归档包。

### Added

- Windows 桌面端新增深色模式与系统主题实时同步（#838）。
- Linux DEB 安装包支持内置加密 IAM 客户端凭证配置（#834）。

### Changed

- 优化桌面端覆盖重装流程，无需依赖历史归档包即可前向重装（#836）。

### Fixed

- 修复 DevOps 插件对 `HEAD` 请求返回非空响应体及 `405 Method Not Allowed` 缺失 `Allow` 响应头的问题（#832）。

## [0.2.4] - 2026-12-09

用户可从站点下载页直接获取包含 XiaoYuan Code 的安装引导，桌面端休眠唤醒、扩展包命名与更新路径更一致；Windows 分发统一收敛为 NSIS 安装包。

### Added

- 新增包含 XiaoYuan Code 的站点下载引导页（#828）。
- 桌面壳集成 `powerMonitor` 系统休眠/唤醒状态监听（#820）。
- 新增 Gitee CLI 环境自检能力（#810）。
- `promo-kit` 升级至 V2/V2.2 资产与渲染能力（#813）。

### Changed

- **BREAKING**：重构扩展包三层命名规范（`bundle` / `plugin` / `core`）（#670, #809）。
- 桌面壳采用懒加载策略并拆分 `shell.mjs` 模块以降低启动开销与圈复杂度（#821, #822）。
- 在 `AGENTS.md` 中固化 DRY/SOLID 工程约束（#824）。

### Removed

- 移除 Windows 便携版（portable zip）分发产物，统一收敛至 NSIS 安装包（#818）。

### Fixed

- 修复桌面端更新校验、包名解析、权限初始化与多平台边界问题（#805, #807, #808, #816, #819, #825, #829）。

## [0.2.3] - 2026-12-08

用户可在不同设备间接力小原 AI 任务，并通过专家选择器与协作卡片更快发起协作；品牌视觉、Mock IAM 联调和启动性能同步改善。

### Added

- 新增小原 AI 助手跨设备任务接力（handoff）能力（#773）。
- 新增「孙悟原（Sun Wuyuan）」浅/深色双模品牌视觉资产（#775）。
- 新增 Experts 专家选择器与协作卡片视图（#710）。
- 新增目标环境 Mock IAM 联调支持（#771）与 `promo-kit` 工具能力（#743, #761）。

### Changed

- 官方产品品牌统一为「**小原 Work（XiaoYuan Work）**」（#770）。
- 桌面端改为并行化启动初始化流程以缩短冷启动耗时（#774）。
- 站点离线包收敛为仅打包 Windows EXE 安装器（#781）；PR-Agent 升级至 `0.51.0`（#724, #738）。

### Fixed

- 修复 Windows 首次启动引导、CLI 路径解析与工程插件初始化问题（#725, #739, #767, #772）。

## [0.2.2] - 2026-12-07

开发者可用 PATH 优先的单版本企业 CLI 减少命令冲突，并可直接使用宣传视频技能与 promo-kit 工作流；自动更新后的缓存残留同步清理。

### Added

- 企业版 CLI 升级为 `PATH` 优先的单版本管理模式（#727）。
- 新增 `produce-promo-video` 技能与 `promo-kit` 视频渲染工作流（#736）。

### Fixed

- 修复自动更新交互体验与历史缓存残留清理问题（#735）。

## [0.2.1] - 2026-12-07

Windows 用户可在桌面端手动或定时检查更新并获得自动升级；工程套件的包名映射与首次使用路径更加一致。

### Added

- Windows NSIS 桌面端新增自动更新与定时/手动检查更新能力（#723）。

### Changed

- 重构 `CONTRIBUTING.md` 贡献指南结构（#716）。

### Fixed

- 修复工程套件成员包名映射不一致问题（#719）。

## [0.2.0] - 2026-12-07

用户获得更精简的工程套件设置与更安全的 Gitee 只读操作体验，同时修复 Windows 无边框窗口顶部边框显示问题。

### Changed

- 简化工程套件设置界面交互与配置项（#717）。
- Gitee 插件改为不可变提交绑定模式，本地只读 git 操作不再触发凭证请求（#596）。

### Fixed

- 修复 Windows 无边框窗口顶部 1px 边框渲染瑕疵（#720）。

## [0.1.39] - 2026-12-06

企业用户可依托内网增量更新与站点离线包保持桌面端及时更新，在壳内完成 IAM 登录与 MFA，并从研发工作台、Experts 和技能对话中获得一体化协作能力；该阶段同时完成试点交付所需的品牌与安全加固。

> **历史基线归并（`v0.1.22`–`v0.1.39`，共 194 次提交）**：本阶段聚焦内网增量更新闭环、桌面壳内身份认证、研发工作台插件与试点 Day-1 交付就绪。

### Added

- 内网更新体系：上线 Blockmap 增量更新、HTTP 内网源切换与站点离线包构建能力（#564, #589, #598, #648）。
- 认证与 CLI：支持桌面壳内 IAM 登录与 MFA 校验，交付 `heluo-forge` CLI 工具（#632, #652, #659, #696）。
- 插件与协作能力：新增 `@heluo/forge-devops-workbench` 研发工作台（#531）、Experts `@` 绑定/选择器/卡片（#481, #539, #543）、Skills 对话查询（#657）以及内置工程套件支持（#646）。
- 独立插件分发与品牌资产：支持独立插件 `.tgz` 与开发者集成指南自动随 Draft Release 交付并清理陈旧归档（#549, #555, #628）；落地完整品牌系统与试点 Day-1 资产（#576–#581, #588, #634, #649, #681, #684）。

### Changed

- 统一多包锁步版本策略（#556），持续瘦身桌面安装包体积（#547, #561）。

### Security

- 强化企业级策略禁用锁（disable lock）机制，防止终端绕过企业管控开关（#647, #669）。

### Fixed

- 集中修复 macOS/Windows/Linux 桌面端、IAM 认证刷新与 Gitee 集成的 20 余项稳定性与兼容性缺陷（#594, #602, #604, #608, #613, #622, #623, #625, #643, #644, #656, #668, #675, #678, #679, #690, #694, #698, #700, #702）。

## [0.1.21] - 2026-11-27

用户可安装适用于 Windows、macOS 与 Linux 的桌面客户端，通过首次启动引导、系统托盘和技能管理进入统一工作环境；多平台安装器与凭证绑定在该阶段形成可交付基线。

> **历史基线归并（`v0.1.1`–`v0.1.21`，共 97 次提交）**：本阶段完成 Electron 桌面壳从雏形到三端可安装交付的跨越。

### Added

- Electron 桌面端：交付无边框窗口壳、首次启动引导与系统托盘能力（#464, #467, #490），集成内置运行时与 `app.asar` 打包链路（#488, #492, #502, #503, #519）。
- 多平台安装器与流水线：支持 Windows NSIS 自定义安装目录（#523）及 macOS/Windows/Linux（含 Kylin DEB）多端 `release-bundle` 自动构建（#468, #516, #520）。
- 技能与品牌：新增 `@heluo/forge-skills-manager` 技能管理插件并接入 Nacos（#465）；沉淀统一品牌设计 Token（#460–#462）；接入 PR-Agent 自动审批流程（#515）。

### Changed

- 桌面宿主（DSH）升级至 `0.2.2-rc.5`（#479）；Draft Release 上传改为全量缓冲提交以满足 GitHub Upload API `Content-Length` 要求（#455）。

### Security

- 强化凭证绑定校验（#440）并在策略引擎中增加 IAM 守卫（#457）。

## [0.1.0] - 2026-11-24

项目完成企业插件平台与桌面端基础能力的奠基，用户与开发者可通过 OIDC IAM、AIHUB 市场、DevOps/Gitee、Experts 与策略引擎获得统一身份、安全准入和可扩展的插件工作流。

> **历史基线归并（建仓至 `v0.1.0`，共 558 次提交）**：项目完成从零建仓到企业级插件平台与桌面端基础架构的全面奠基。

### Added

- 工程与文档治理：建立 Monorepo 架构、文档治理规则、DSH 版本单一事实源（#93）与根目录白名单门禁（#346）。
- 身份认证与安全策略：实现 OIDC IAM 登录、网关 V2.1 与 RFC 8693 Token Exchange（#16, #195, #208, #261, #426），落地跨平台凭证存储与 SQLite 持久化（#185, #190, #194, #253），建成 `@heluo/forge-policy` P0–P3 策略引擎（#44–#47, #73, #332, #400, #401, #411, #417, #442）及敏感信息扫描鉴证流水线（#184, #267, #271）。
- 插件生态与桌面初始化：交付 AIHUB 市场（#11）、DevOps/Gitee 集成（#83, #367）、`@heluo/forge-experts` 专家插件（#425, #450）、OCR/PR-Agent 能力（#415）以及 `release-bundle` 打包与桌面壳初始化（#237, #431）。
- 品牌与手册：完成初代品牌视觉体系与使用手册（#18, #270, #272, #377）。

### Changed

- 完成 `forge-iam` 模块化重构（#161），并正式退役早期 SDD 流程文档。

[Unreleased]: https://github.com/hrygo/heluo-forge/compare/v0.2.10-test.9...HEAD
[0.2.10-test.9]: https://github.com/hrygo/heluo-forge/compare/v0.2.10-test.8...v0.2.10-test.9
[0.2.10-test.8]: https://github.com/hrygo/heluo-forge/compare/v0.2.10-test.7...v0.2.10-test.8
[0.2.10-test.7]: https://github.com/hrygo/heluo-forge/compare/v0.2.10-test.6...v0.2.10-test.7
[0.2.10-test.6]: https://github.com/hrygo/heluo-forge/compare/v0.2.10-test.5...v0.2.10-test.6
[0.2.10-test.5]: https://github.com/hrygo/heluo-forge/compare/v0.2.7...v0.2.10-test.5
[0.2.7]: https://github.com/hrygo/heluo-forge/compare/v0.2.6...v0.2.7
[0.2.6]: https://github.com/hrygo/heluo-forge/compare/v0.2.5...v0.2.6
[0.2.5]: https://github.com/hrygo/heluo-forge/compare/v0.2.4...v0.2.5
[0.2.4]: https://github.com/hrygo/heluo-forge/compare/v0.2.3...v0.2.4
[0.2.3]: https://github.com/hrygo/heluo-forge/compare/v0.2.2...v0.2.3
[0.2.2]: https://github.com/hrygo/heluo-forge/compare/v0.2.1...v0.2.2
[0.2.1]: https://github.com/hrygo/heluo-forge/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/hrygo/heluo-forge/compare/v0.1.39...v0.2.0
[0.1.39]: https://github.com/hrygo/heluo-forge/compare/v0.1.21...v0.1.39
[0.1.21]: https://github.com/hrygo/heluo-forge/compare/v0.1.0...v0.1.21
[0.1.0]: https://github.com/hrygo/heluo-forge/releases/tag/v0.1.0
