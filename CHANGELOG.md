# Changelog

本文件记录 **小原 Work（HeLuoForge）** 项目的所有重要变更，并作为 GitHub Draft Release Notes 的唯一事实源（Single Source of Truth）。

格式遵循 [Keep a Changelog 2.0.0](https://keepachangelog.com/en/2.0.0/)，版本编号遵循 [Semantic Versioning 2.0.0](https://semver.org/spec/v2.0.0.html)。

## 项目演进总览

自 `2026-10-20` 建仓至 `2026-12-10`，项目累计完成 **920 次提交**、发布 **48 个 SemVer 标签**（`v0.1.0`–`v0.2.7`）。早期高频迭代阶段（`v0.1.0`–`v0.1.39`）通过按阶段分片 MapReduce 归并形成三大历史基线；自 `v0.2.0` 起按版本逐条维护详细变更记录。

| 里程碑阶段 | 版本范围 | 时间跨度 | 提交数 | 阶段核心成果 |
| :--- | :--- | :--- | :---: | :--- |
| 平台奠基与核心底座 | 建仓 – `v0.1.0` | `2026-10-20` – `2026-11-24` | 558 | Monorepo 治理、DSH 版本单一事实源、OIDC IAM 与网关 V2.1、`@heluo/forge-policy` 策略引擎、AIHUB / DevOps / Experts 插件体系及发布流水线初始化 |
| 桌面壳与多端交付成型 | `v0.1.1` – `v0.1.21` | `2026-11-24` – `2026-11-27` | 97 | Electron 无边框桌面壳、托盘与新手引导、内置运行时与 `app.asar` 打包、Windows NSIS 自定义目录、macOS/Windows/Linux（含 Kylin DEB）多端发布与技能管理插件 |
| 内网增量更新与试点就绪 | `v0.1.22` – `v0.1.39` | `2026-11-28` – `2026-12-06` | 194 | Blockmap 内网增量更新与站点离线包、壳内 IAM 登录/MFA 与 `heluo-forge` CLI、DevOps Workbench、专家协作卡片与工程套件内置、Day-1 品牌资产与试点就绪 |
| 品牌统一与工程体验跃升 | `v0.2.0` – `v0.2.7` | `2026-12-07` – `2026-12-10` | 67 | 官方品牌统一为「小原 Work」、Windows NSIS 自动更新与并发断点续传、三层包命名重构、网络域自动识别（办公网/研发网）、Teamflow 伴生安装与宣传视频工具链 |
| 下个版本开发中 | `Unreleased` | `2026-12-10` 至今 | 4 | Experts V1.1.0 Phase 1 安全收敛、Skills Git 仓库订阅与受控对话操作、Workbench RMP SSO 并发解耦及 CI 稳定性修复 |

## [Unreleased]

### Added

- 内网下载页增加 macOS arm64 DMG 与 Linux x64、arm64 DEB，四端安装包随站点 ZIP 交付。下载和校验清单链接统一使用 `/heluo-forge/` 前缀（#921）。
- `forge-plugin-skills-manager` 支持 Git 仓库技能订阅与受控对话内操作能力（#888）。
- 建立项目 `CHANGELOG.md` 规范与 Release Notes 自动联动机制（支持 `check:changelog`、`changelog:draft`、`changelog:release`、`changelog:extract`）。

### Changed

- `forge-plugin-experts` 完成 V1.1.0 Phase 1 架构收敛：退役 Track B `@` 语法，引入 `LOCKED_REVOKED` 锁定态与策略绑定校验（#880）。
- `forge-plugin-devops-workbench` 重构 RMP SSO singleflight 取消解耦与缓存代次管理，避免并发请求互相取消导致登录态失效（#872）。
- `forge-core-iam` 个人访问凭证不再按网关地址绑定（ADR-37）：企业迁移 AI 网关地址后，已保存的凭证继续用于新地址，员工升级无需重新申请或录入，已启用模型与首选模型保留；需要重录时界面说明原因并提供网关控制台入口（#910）。

### Removed

- 移除本机 Web 版本适配，产品仅以带壳桌面应用发布（ADR-38）：员工包 zip 加启动器的自装方式与两段式制作流程退役，三平台终端验收完成前没有回退形态；品牌包不再接管 Web 应用清单（#826）。
- `heluo-forge` 命令行入口删除 `--session` 选项，只读取桌面会话，带该选项的调用退出码为 64；安装器 `init-enterprise-plugin.mjs` 只接受 `heluo-desktop` profile，删除 `--install-host` 与 `--host-version`，命令行登记只保留桌面会话（#826）。
- 删除 Windows ARM64 支持：兼容检查工作流与 `windows-arm64` 套件移除，Windows 只在 x64 取证（#826）。

### Fixed

- 修复 CI 环境下 git 启动竞态条件与 IAM 日志轮转偶发失败问题（#897）。

## [0.2.7] - 2026-12-10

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

### Added

- 内网更新器新增实时下载进度展示、并发 blockmap 差分拉取与断点续传能力（#839）。

### Changed

- **BREAKING**：桌面端扩展插件改为可配置化清单驱动、统一锁步升级，并移除包版本号中的 `-corp.N` 后缀（#812）。
- 调整小原助手网关路径前缀并固定租户上下文（#841）。

### Fixed

- 修复 UOS/Linux DEB 安装包沙箱权限与菜单栏显示异常（#842）。

## [0.2.5] - 2026-12-09

### Added

- Windows 桌面端新增深色模式与系统主题实时同步（#838）。
- Linux DEB 安装包支持内置加密 IAM 客户端凭证配置（#834）。

### Changed

- 优化桌面端覆盖重装流程，无需依赖历史归档包即可前向重装（#836）。

### Fixed

- 修复 DevOps 插件对 `HEAD` 请求返回非空响应体及 `405 Method Not Allowed` 缺失 `Allow` 响应头的问题（#832）。

## [0.2.4] - 2026-12-09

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

### Added

- 企业版 CLI 升级为 `PATH` 优先的单版本管理模式（#727）。
- 新增 `produce-promo-video` 技能与 `promo-kit` 视频渲染工作流（#736）。

### Fixed

- 修复自动更新交互体验与历史缓存残留清理问题（#735）。

## [0.2.1] - 2026-12-07

### Added

- Windows NSIS 桌面端新增自动更新与定时/手动检查更新能力（#723）。

### Changed

- 重构 `CONTRIBUTING.md` 贡献指南结构（#716）。

### Fixed

- 修复工程套件成员包名映射不一致问题（#719）。

## [0.2.0] - 2026-12-07

### Changed

- 简化工程套件设置界面交互与配置项（#717）。
- Gitee 插件改为不可变提交绑定模式，本地只读 git 操作不再触发凭证请求（#596）。

### Fixed

- 修复 Windows 无边框窗口顶部 1px 边框渲染瑕疵（#720）。

## [0.1.39] - 2026-12-06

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

> **历史基线归并（建仓至 `v0.1.0`，共 558 次提交）**：项目完成从零建仓到企业级插件平台与桌面端基础架构的全面奠基。

### Added

- 工程与文档治理：建立 Monorepo 架构、文档治理规则、DSH 版本单一事实源（#93）与根目录白名单门禁（#346）。
- 身份认证与安全策略：实现 OIDC IAM 登录、网关 V2.1 与 RFC 8693 Token Exchange（#16, #195, #208, #261, #426），落地跨平台凭证存储与 SQLite 持久化（#185, #190, #194, #253），建成 `@heluo/forge-policy` P0–P3 策略引擎（#44–#47, #73, #332, #400, #401, #411, #417, #442）及敏感信息扫描鉴证流水线（#184, #267, #271）。
- 插件生态与桌面初始化：交付 AIHUB 市场（#11）、DevOps/Gitee 集成（#83, #367）、`@heluo/forge-experts` 专家插件（#425, #450）、OCR/PR-Agent 能力（#415）以及 `release-bundle` 打包与桌面壳初始化（#237, #431）。
- 品牌与手册：完成初代品牌视觉体系与使用手册（#18, #270, #272, #377）。

### Changed

- 完成 `forge-iam` 模块化重构（#161），并正式退役早期 SDD 流程文档。

[Unreleased]: https://github.com/hrygo/heluo-forge/compare/v0.2.7...HEAD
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
