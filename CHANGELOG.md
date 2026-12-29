# Changelog

本文件记录 **小原 Work（HeLuoForge）** 项目的所有重要变更，并作为 GitHub Draft Release Notes 的唯一事实源（Single Source of Truth）。

格式遵循 [Keep a Changelog 2.0.0](https://keepachangelog.com/en/2.0.0/)，版本编号遵循 [Semantic Versioning 2.0.0](https://semver.org/spec/v2.0.0.html)。

每个版本章节以一段面向用户的价值摘要开头，说明本版带来的可感知能力、交互改善或成本变化；摘要之后按标准分类记录可核验的详细变更。`Unreleased` 按相同结构维护，发版时与详细条目一并晋升。

## [Unreleased]

## [0.3.2-alpha-9.2] - 2026-12-29

本版完成小原邮件的 DSH 原生化跨代际升级与统一插件 UI 框架落地：新增对话输入区邮件胶囊与快捷浮窗、7 个只读原生工具、SQLite v5、安全附件预览、人工二步撤回、今日驾驶舱、模板库与结构化全局检索等核心能力，全面修复发信快捷键误发、收件人截断及双主题对比度问题，并上线 @heluo/forge-ui 静态 UI SDK 与全局 UI 登记表以统一双主题视觉、消除设置页冲突与样式泄漏，同时优化本地模拟挡板的深浅色体验。

### Added

- 小原邮件吸收小原 Mail 高价值能力并完成 DSH 原生化跨代际升级：支持安装期旧版 dsh-mail 冲突停用治理、对话输入区胶囊与三区快捷浮窗（实时指标、5 项快捷提问与 5 视图原生导航）；提供零前置一键登录引导卡、7 个只读原生工具（常驻上下文 812 / 1000 tokens）与冷热分层 xiaoyuan-mail 技能及增强对话卡片；升级 SQLite v5（27 张 STRICT 表与 19 索引）并落地安全附件下载与按需 Blob 预览、人工二步确认发后撤回（recall_unverified 保守态且不自动重试）、自定义模板 CRUD 与占位符实时预览、NFKC 与内联语法结构化全局检索、写信编辑/预览切换与签名开关及崩溃暂存恢复、已发送文件夹筛选适配、今日驾驶舱（待人工确认提醒、排期容量 N/5、延后预设、新建派单追踪/自动核对/免回）、确定性优先级规则/分诊与 5 秒撤销、严格线索富时间线、持久化多批晨报与读信研判卡、多口径截止日冲突识别，以及安全实体货架与可选 DOP/Gitee 只读联动，并完成全量 CSS/无障碍/架构守卫与 UnifiedBannerSlot 收敛（离线单测与本地 mock-host Playwright 双主题预览通过；真实企业 IAM/Coremail M2 联调、桌面端二进制附件代理与真实桌面宿主目视验收待完成；#1311）。
- 建立插件统一 UI 框架与公共组件规范（`CORP-DSH-DESIGN-043`）及构建期静态 SDK `@heluo/forge-ui`，同步落地全局静态 UI 登记表、标杆迁移与存量高风险 UI 债务治理（关联 issue #884）。

- 新增 `@heluo/forge-ui`（`devDependencies` 零运行时依赖）：提供 `--fui-*` 双主题 WCAG 2.1 AA 语义令牌、DSH `ui-primitives` 统一门面与降级、14 个企业级高阶模式组件、运行时辅助、共享 `esbuild` 构建预设及 8 项自动化设计守卫。
- 新增 `scripts/lib/ui-registry.mjs` 与 `tests/ui-registry.test.mjs`，登记全部 13 个带 UI 插件包的槽位顺序、图标覆盖、CSS 前缀与 `<style>` 清理生命周期。
- 修复 `forge-experts` 与 `forge-docs` 两处设置侧栏 `order` 冲突（`25→26` 并补齐侧栏图标、`60→56`），修复 `experts`、`devops-workbench`、`skills-manager` 共 5 处 `<style>` 永久泄漏。
- 将 `@heluo/forge-plugin-mail` 迁移为首个消费 `@heluo/forge-ui` 的标杆插件，复用构建预设、双主题运行态、焦点圈定、错误边界、`AvatarBadge`、`CountText` 与共享守卫。
- 治理 `forge-core-iam`、`forge-plugin-experts`、`forge-plugin-skills-manager`、`forge-plugin-xiaoyuan` 与 `forge-plugin-wps` 的存量高风险 UI 债务（废弃 Token、裸色值、`font-size` 简写误用、骨架屏层色、`corner-shape: round`、原生 `window.confirm` 替换为页面内无障碍确认对话框、引导弹窗焦点恢复、JSX 运行时数组展开与 `jsxDEV` 导出）。

### Fixed

- 修复小原邮件 ⌘Enter/Ctrl+Enter 误发、收件人截断与同步回覆盖、宽屏返回死按钮、浮层灰雾与拦截图片空白问题，并优化写信浮窗、自动保存、快捷键面板、后台同步、设置页、已发送收件人摘要、附件元数据展示、远端翻页、已读回写、顶栏搜索筛选及侧栏未读角标（#1311）。
- 优化小原邮件收发件箱闭环、双模式视觉与可读性：为发送作业补齐自动到期调度与取消清理闭环，扩展草稿/发件队列摘要与活跃草稿计数；重构设计 Token 以真实 DSH 浅/暗色板满足双模式 WCAG AA 对比度并消除暗色投影泛白光；阅读器实时跟随宿主 `data-ds-dark-theme` 切换亮/暗纸面与暗色内联样式纠偏；并上线列表独立筛选子栏、列表行快捷已读切换、关键词高亮、上下封步进、联系人首字头像与复制邮箱、跨栏收件人去重提示、草稿原地舍弃及发送成功直达发件箱（#1311）。

## [0.3.2-alpha-9.1] - 2026-12-28

本 alpha 测试版打通小原邮件在企业邮箱登录后从归属校验、目录同步、正文查看到回复发信的完整使用链路：支持工号邮箱与主邮箱自动识别归属、2FA 页面自动勾选 30 天设备信任、多地址账号在全部回复与联系人建议中自动排除本人邮箱，并修复邮件摘要、北京时间解析、正文按需加载及投递协议兼容问题；同时优化小原 AI 助手设置页的分组布局与扫码交互，在窄窗口下也能清晰查看连接状态与完整设备编号。

### Changed

- 小原 AI 助手设置页按「连接设置」和「手机绑定」分组，连接状态与操作并排显示，扫码时二维码居中，窄窗口下可换行查看完整编号（#884）。

### Fixed

- 修复小原邮件 Coremail XT5 登录后归属反核未识别工号目录邮箱（`dn_email`）、2FA 页面未自动勾选 30 天设备信任、多地址本人邮箱在全部回复与联系人建议中未排除，以及邮件目录递归、摘要与 CST 时间解析、`readMessage.jsp` 正文懒加载与两步投递（`compose.jsp`）协议不兼容的问题（#1311）。

## [0.3.2-alpha-9] - 2026-12-28

本版修复小原邮件完成企业邮箱登录并关闭弹窗后的凭据保存与状态机闭环问题：统一凭据读写接口以正确持久化会话，消除误报网络异常与会话过期状态死锁，补齐设置页首屏初始化、状态轮询与重试按钮复位，并增强核验与代理日志可观测性，让登录后立即可用且状态准确。

### Fixed

- 修复小原邮件完成 Coremail 登录并关闭窗口后因凭据读写接口不匹配导致会话保存失败、误报网络异常及状态机闭环缺口（`SESSION_EXPIRED` 状态同步、设置页首屏初始化与轮询、重试按钮 spinner 复位），并补齐核验与代理日志（#1311）。

## [0.3.2-alpha-8] - 2026-12-28

本版全面打通小原邮件隔离登录与连接引导体验：修复企业邮箱登录弹窗用户名预填锁定、短信二次验证短路、域名模式自动识别与登录后协议级自动关窗及 Cookie 持久化问题，并优化「连接企业邮箱」引导页的品牌徽标、只读身份槽、双步验证指引与状态反馈，让首次连接和重新登录更加可靠清晰。

### Changed

- 优化小原邮件「连接企业邮箱」引导页的视觉与交互体验：新增小原邮件品牌渐变徽标与克制的顶部环境光，将邮箱地址重构为只读自动匹配身份槽以区别于输入框，为取消/超时/过期/归属不一致等状态提供语义化提示条与等待验证双步指引，补齐加载骨架屏与主按钮点击即时反馈，并修复品牌名「小原 Work」断行（#1311）。

### Fixed

- 修复小原邮件桌面壳隔离登录窗无法预填用户名（仅单次注入且吞错、未兼容同源 iframe 与 `input[name="uid"]`、未派发 `input`/`change` 事件）、登录后未按协议级判定自动关闭弹窗与持久化会话（忽略 hash/Cookie `sid` 与 `Path=/coremail` 子路径 Cookie、强依赖顶层 `#mailList`、未调用 `flushStore()` 且缺少脱敏诊断日志）、`host-coremail` `referer` 漏 `/coremail` 前缀，以及 `ctx.credentials` 延迟注入时会话恢复锁死不重试的问题（#1311）。

## [0.3.2-alpha-7] - 2026-12-28

本 alpha 测试版修复小原邮件在 IAM UserInfo 未显式返回 email 声明时仅凭工号无法解析企业邮箱，以及桌面壳 Coremail 通道冷启动未加载 emailDomain 导致首次鉴权死锁返回 AUTH_UNAVAILABLE 的问题，并补齐本地模拟 IAM 的工号与邮箱声明返回、--email 参数及 macOS 软链路径启动判断；同时统一小原邮件、PPT 汇报、云文档与 EGM 插件图标的品牌色 token，确保浅底与深底展示的视觉一致性。

### Fixed

- 修复小原邮件在 IAM UserInfo 未显式返回 email 声明时仅凭工号无法解析企业邮箱的问题，修复桌面壳 Coremail 通道冷启动未加载 emailDomain 导致首次鉴权死锁返回 AUTH_UNAVAILABLE 的问题，并补齐本地模拟 IAM 的 /userinfo 工号与邮箱声明返回、--email 参数及 macOS 软链路径启动判断（#1311）。
- 统一小原邮件、PPT 汇报、云文档与 EGM 插件图标的品牌色 token（浅底/插件图标 #2563EB → #0284C7 → #0891B2，深底展示 #2563EB → #00D2FE → #00F5FF），移除 PPT 浅底方块与邮件/云文档 currentColor 描边并保留各插件语义图形与 EGM 原始几何，同步更新 cyber-long/manifest.json（#1311）。

## [0.3.2-alpha-6] - 2026-12-27

本 alpha 测试版将小原邮件的运行期探针、登录归属校验、业务 API、心跳保活及首启安装期可达性探测统一切换到 Electron 主进程原生 Chromium 网络栈代理，复用系统代理与证书信任链并强化同源与白名单校验；同时优化 macOS 本地 mock 一键启动器，隔离 profile 复制与刷新会保留相对符号链接、改写 pnpm 状态并移除 CLI 归属登记，修复升级时的 IAM_CLI_TARGET_CONFLICT 与 WORKSPACE_FOUNDATION_UNVERIFIED，并支持默认从本机凭据库读取预置合成密钥及通过 --subject <工号> 指定模拟身份。

### Changed

- 小原邮件运行期探针、登录归属校验、业务 API、心跳保活及首启安装期可达性探测统一切换至 Electron 主进程原生 Chromium 网络栈代理（electron.net.request），复用系统代理与证书信任链并强化同源与白名单校验（#1368）。

### Fixed

- 优化 macOS 本地 mock 一键启动器：隔离 profile 复制与刷新保留相对符号链接、改写 pnpm 状态路径并移除 CLI 归属登记，避免升级时出现 IAM_CLI_TARGET_CONFLICT 与 WORKSPACE_FOUNDATION_UNVERIFIED；confidential 模式默认从本机凭据库读取预置合成密钥，新增 --subject <工号> 参数，并在 --check 计划中展示模拟身份（#1364）。

## [0.3.2-alpha-5] - 2026-12-27

本 alpha 测试版修复 Windows 受控环境下命令行工具未写入用户 Path 与同版本重打启动器不替换旧文件的问题，恢复企业邮箱可达时小原邮件的侧栏入口与邮件面板挂载，并修复左下角账号启动器浮层被裁剪、切换生肖头像时底部重叠与名称重复用字的问题，将工号并入浮层姓名并精简浮层卡片的网关与模型概览信息；同时将 macOS 菜单栏托盘升级为 20pt 原生单色模板图标以适配深浅色菜单栏，并强化本地 PR 预检门禁，在提交前校验 changelog 碎片、PR 正文 Issue 引用与 PR head 一致性。

### Changed

- 强化本地 PR 预检门禁：本地 `pnpm check:static` 与 `pnpm check` 自动预检 changelog 碎片，新增 `pnpm pr:check` 校验 PR 正文 Issue 引用与 PR head 一致性，避免缺碎片或漏关联 Issue 的改动流到远端 CI（#1159）。

### Fixed

- 修复 Windows 受控环境下动态编译不可用导致命令行工具未写入用户 Path、同版本重打启动器不替换旧文件，以及替换时遇到临时文件锁失败的问题（#1293）。
- 修复左下角账号启动器浮层被侧边栏裁剪与切换十二生肖头像时底部重叠残留问题，将工号合并至浮层头部姓名后展示，移除独立工号区与网关凭证/企业模型概览卡，并优化十二生肖短/长名称避免重复用字（#1298）。
- 修复小原邮件入口因 Connection 准入校验缺少注入而被可用性检查隐藏的问题，企业邮箱可达时侧栏入口与邮件面板可正常挂载（#1311）。
- 修复 macOS 菜单栏托盘图标偏小且无法适配深浅色菜单栏的问题，改用 20pt 原生单色模板图标并保留 Retina 切图（#1360）。

## [0.3.2-alpha-4] - 2026-12-27

本 alpha 测试版在 0.3.2-alpha-3 基础上将左下角账号入口升级为 12 款可爱十二生肖矢量头像并重构 356px 三段式分层设置卡，优化头像切换、随机抽取、本地图片上传与失败提示；同步将 PPT 汇报技能转入 Heluo 维护分支并支持 .rN 维护版号校验，修复 EGM 与 PPT 汇报插件因遥测模块缺少 known 导入而被判异常的问题，并将 Host、插件与桌面端全链路遥测失败与业务功能隔离，避免遥测异常影响插件激活与日常使用。

### Changed

- 左下角账号入口升级为 12 款寓意吉祥的可爱十二生肖纯矢量 SVG 头像，菜单入口更名为「设置头像」且界面隐藏内部马赛克术语，同时将悬浮设置卡拓宽至 356px 并重构为三段式分层卡片布局，支持预设切换、随机抽取、本地图片上传/拖拽及保存失败显式提示（#1298）。
- PPT 汇报技能转入 Heluo 维护分支并发布 24.1.1.r2：版本校验支持 .rN 维护后缀，发布配置指针指向含 fontTools 的 builtin 归档；不再跟随原上游版本（#1306）。

### Fixed

- 修复桌面端 EGM 与 PPT 汇报插件因遥测模块缺少 known 导入而被判为异常，并将 Host、插件与桌面端全链路遥测失败与业务功能完全隔离（#1351）。

## [0.3.2-alpha-3] - 2026-12-27

本 alpha 测试版在 0.3.2-alpha-2 基础上修复员工包草稿终检对 PPT 汇报上游溯源结构的误判，使发布制品可正常完成发布核验；同时承接 0.3.2-alpha-1 的全部能力（IAM 登录浏览器壳交互优化、自定义马赛克头像、小原邮件原生集成第一阶段底座与 PPT 汇报构建加固、DevOps 启动失败修复）及 0.3.2-alpha-2 的 PPT 汇报维护修订版号构建校验修复。

### Fixed

- 修复员工包草稿终检对 PPT 汇报上游溯源结构的误判，确保近期发布制品可正常完成发布核验（#1349）。

## [0.3.2-alpha-2] - 2026-12-27

本 alpha 测试版承接 0.3.2-alpha-1 的全部能力（IAM 登录浏览器壳交互优化、自定义马赛克头像、小原邮件原生集成第一阶段底座与 PPT 汇报构建加固、DevOps 启动失败修复），并修复随员工包构建对 PPT 汇报维护修订版号（如 24.1.1.r2）的校验，确保员工包可正常携带该版本完成打包。

### Fixed

- 修复随员工包构建对 PPT 汇报维护修订版号（如 24.1.1.r2）的校验，使员工包可正常携带该版本完成打包（#1347）。

## [0.3.2-alpha-1] - 2026-12-27

本 alpha 测试版优化 IAM 登录浏览器壳的首登过渡、状态反馈与内网信任呈现并消除明暗主题切换白屏闪烁，新增可自定义的账号马赛克头像，落地小原邮件原生集成第一阶段底座（随包默认禁用），同时加固随员工包交付的 PPT 汇报技能构建链路，并修复 DevOps 命令行工具启动失败时误报未登录与设置页状态不一致的问题。

### Added

- 新增 `@heluo/forge-plugin-mail` Stage 1 插件骨架、16 表 `STRICT` SQLite 存储、共享 DLP 公开内容扫描端口（`ctx.policy`）、桌面壳 Coremail 融合登录窗与 `heluo-coremail-auth` IPC 通道、`plugin.mail.{webmailUrl,emailDomain}` 配置声明及随包默认禁用登记（`disabledExtensions`）（关联 issue #1311、#1312、#1313、#1314、#1315、#1316、#1317、#1318、#1319、#1320）。

### Changed

- 左下角账号入口改用基于宿主语义令牌配色的 5×5 对称马赛克 SVG 头像，精简身份弹窗头部并支持预设切换、随机生成、本地图片上传/拖拽自定义头像及保存失败显式提示（#1298）。
- 优化 IAM 登录浏览器壳的界面与交互：完善首登过渡、成功与错误态反馈、快捷键及内网 HTTP/HTTPS 信任呈现，并同步明暗主题背景避免白屏闪烁（#1344）。

### Fixed

- 修复 DevOps 插件在 CLI 进程无法启动时误报「dop 未登录」、子进程环境白名单遗漏 HELUO_FORGE_BIN，以及环境变量指向失效路径时设置页仍显示可用且运行面复活旧路径的问题（#1326）。
- 加固随员工包交付的 ppt-report 汇报技能：收紧注入快照的准入校验与上游归档下载安全、隔离构建令牌，并将随包技能遥测纳入通用注册（#1341）。

## [0.3.1] - 2026-12-25

本版为 0.3.1 正式版，整合全部 0.3.1-test.1 至 0.3.1-test.8 测试版与后续待发版变更：新增企业云文档插件、统一运行期依赖管理与双网包源自动配置，支持同一员工包按安装网络选择模型网关、个人凭证控制台与桌面更新源，并上线 DOP 工作台「我的需求文档」、「研发」页签、五平台「待处理流程」汇聚、4 步智能业需文档生成与会话内 OA 审批单；桌面端全面补齐右键快速对话、后台确认系统通知、使用统计（含输出速度与缓存命中率）、企业技能 Diff 对比与受控回滚升级、持久化的 IAM 受信会话及多端图标与菜单体验，同时通过 V8 编译缓存、Office 引擎按需解压、Pulsar SDK 精简和目标平台 CLI 裁剪显著优化安装包体积与启动性能，收敛旧版 Coremail 集成与本机独立制包入口，并修复升级恢复、授权引导、模型压缩预算及多项跨平台稳定性问题。

### Added

- 新增云文档接入插件（`@heluo/forge-plugin-wps`），可在对话中列目录、搜索、查看详情、下载与上传企业云文档，列表和上传结果均带分享链接；桌面壳开启壳内登录会话复用时授权窗口可复用企业登录；同名上传采用两段式预检与一次性决策令牌（单句柄 `O_NOFOLLOW` 读取、精确名搜索与 `400008007` 定向反查、失效返回 `DOCS_CONFLICT_STALE`）并由用户选择覆盖或保留两者；下载基线改存 Profile 数据目录下的状态文件（原子写、仅当前用户可读、200 条 LRU），控制面与数据面超时拆分（`transferTimeoutMs` 默认 5 分钟），授权回环遵循单活语义（#728）。
- DOP 工作台上线「研发」一级页签并补全全工作台页签切换与查询 Loading 反馈：支持四角色查看研发用户故事与缩进系统变更父子卡片、本地轻量筛选、直达平台详情页、复用企业 DevOps 变更提示词一键开始开发，以及系统变更验收标准弹窗（#1239）。
- 在 DOP 工作台「需求」领域最左侧新增默认激活的「我的需求文档」子页签，支持「我负责的 / 分给我的 / 全部」三视角切换、按文档名称搜索、状态/类型/版本/负责人/部门展示、分页加载更多及跳转 RDP 文档详情页；支持单文档与多选合并「OA审批」（由小原通读文档自动生成需求名称、需求背景及必要性分析与需求概述，经用户确认后提交 RDP 发起 OA 审批）；并在「我的需求文档」页签与需求澄清 Word 交付卡片同步新增业务需求文档上传至 RDP 能力（默认归档 `/业务需求文档` 且支持从授权目录树切换 `useAuth=2` 目录，交付卡片上传自动标记 `ai_doc_flag=1`）（#1249）。
- 重构 DOP 工作台「智能生成业需文档」4 步渐进所见即所得富文本工作区、EGM 独立评审单文件快照联动与一键「保存至需求平台」闭环；同步优化「我的需求文档」彩色状态徽标（OA已提出/OA未提出、已发版/草稿）与「批量OA审批」，并新增会话内可编辑「OA 需求提出审批单」表单卡片及按钮旁自动淡出发送提示（#1301）。
- 技能管理新增企业技能版本更新检测、零依赖 SKILL.md 行级 Diff 对比与失败自动回滚升级闭环（默认保持当前启用状态，可取消勾选转为停用；新技能下载/安装提供默认勾选的自动启用选项），支持本地修改强确认与对话内受控升级（#800）。
- 企业底座新增统一运行期依赖管理能力（`forgeEnterpriseBase.deps`，复用内置 pnpm 与既有 `.npmrc`，支持三层配置合并、无状态实时解析、串行优先级队列与单飞去重），并接入 DevOps 与 Gitee 插件热重载。
- 接入基于 `runtime-deps`（`forgeEnterpriseBase.deps`）的 IAM CLI 就绪探测与设置页展示：新增 `@heluo/forge-enterprise-bundle/iam-cli-readiness` 与 `GET /api/forge-engineering/iam-cli`，优先解析受管 `iam-cli` 并按需执行 `iam auth status --json` 校验登录态；设置页展示安装位置、来源（含运行期依赖托管）、版本与认证状态（#1203）。
- 员工包安装器按判定的网络区域把企业源写进终端：开发测试网、办公网各一个 npm 源和一个 Python 包索引，取自发布配置文档新增的 `common.packageSources` 段（四个键必填，并要求给出两个网络判定入口）。profile 的 `.npmrc` 在任何取包之前写入，用户级 `~/.npmrc` 与 pip 配置在安装成功后写入；用户自己已配过源的文件保持不动，只在安装日志里记一笔；http 的 Python 索引同时写 `trusted-host`。迁移：发布管理员或 IT 在 `HELUO_RELEASE_CONFIG` 录入四个新键后再出包，缺一出包失败并点名路径（#1202）。
- 同一员工包可为开发测试网和办公网分别预置模型网关、个人凭证控制台和桌面更新源。应用按安装时确定的网络选择地址，已保存的通用个人 Key 继续使用。原有单地址配置保持有效。分网更新时，将 `common.desktop.feedUrl` 替换为 `common.desktop.dev.feedUrl` 和 `common.desktop.office.feedUrl`（关联 #776）。
- 支持在企业遥测节点 `clusterNodes` 中配置反向代理路径前缀（如 `https://proxy.corp.example/api/telemetry`）（#1278）。
- 已登录员工可从头像菜单或设置打开「使用统计」，查看本机 Token 用量、输入输出、缓存命中、每日活动、跨设备使用概览及个人维度统计（复用上报账号按本人查询，账号没有读取权限时仍可查看本机用量）；启用桌面采集后各来源技能名称与实际调用模型 ID 会进入本机待发送队列和统计索引，使用统计可区分自定义模型，历史匿名记录保留汇总（#949）。
- 「使用统计」按模型展示平均输出速度（tok/s），可切换今天、近 7 天和近 30 天。缺少有效样本时显示「—」，历史调用仍计入次数和首响统计（#1197）。
- 首次安装研发套件时离线登记待安装状态，待宿主启动后在后台异步从已配置的软件源安装兼容的 Teamflow（不阻塞安装与启动）；失败会在应用内显示原因并支持按需重试，已有安装不会被覆盖（#1038）。
- 新增小原 Work 系统文件管理器右键菜单「小原 Work 打开并对话 / 作为工作区打开」：右键文件在新对话中直接引用该文件（工作区内写相对路径、工作区外写绝对路径；Windows 多选文件合并到同一新会话），右键文件夹自动添加为工作区或按需复用现有工作区、独立添加或取消（Windows 支持文件夹内空白处右键）；仅写入草稿，不自动发送（#1058）。
- 桌面壳补齐本地化中文右键菜单、工作台视图缩放持久化（0.8–1.5）、默认开启的开机自启与 `--hidden` 静默启动，以及默认关闭的全局唤起热键（`CommandOrControl+Shift+X`），并补充离线回归用例（#791）。
- 桌面端在 Agent 发起用户确认且主窗口处于后台时弹出系统桌面通知，支持点击唤起主窗口并在确认结束或窗口获焦后自动关闭过期通知。
- 小原 Work 员工安装器默认启用 DSH 原生插件市场，并按安装器判定的开发测试网或办公网，从通用配置 `common.pluginMarket.dev.indexes`、`common.pluginMarket.office.indexes` 预置对应的内网索引源；换网络时更新或清除企业预置值，用户保存或清空索引源后保留用户选择。
- 桌面端首次初始化与启动等待页内置「小原星跃」轻量等待小游戏与优雅工作台交接：打开立即可玩（移除 8 秒等待门槛，关闭系统动画后仍显示，点击画面或按空格即可开玩），默认静音、浅深主题适配、低帧率自动降级与熔断开关（#1088）。
- 桌面端携带内置运行时时注入全局 Python 环境提示指引，引导在无用户 Python、命中系统占位桩或缺少常用库时调用 `load_workspace_dependencies` 使用内置解释器（#1142）。
- 新增内网浏览器自动化技能 `enterprise-browser-automation`：Windows、macOS、Linux 按平台预设先检查企业 npm 源，再按需安装 `playwright-core` 并用系统 Edge/Chrome 做浏览器级自动化（#1149）。
- 新增 DSH 锁定版本升级技能与检查清单，覆盖相邻版本升级指南、版本单一真源、宿主接口、实验性 bundle 与锁定宿主验收（#1111）。
- 新增小原邮件（Zy-Mail）演进为 DSH 原生插件 `@heluo/forge-plugin-mail` 的 M0 + 四阶段完整重构规划设计（`CORP-DSH-DESIGN-040` 及 10 份子文档与脱敏交互走查原型，当前仅设计规划、未建包实现）（#1280）。
- 按原版技能拥有者授权边界（仅小原 Work 内置使用、不上架 Skills 市场），小原 Work 员工包预置 `ppt-report` 汇报技能插件：本仓库只保留通用插件壳，原版 `.skill` 归档（含其自带的脚本运行依赖与资源）由独立专用私有 GitHub 仓库的 Release Asset 承载；构建员工包时按发布配置的仓库坐标、资产指针与构建专用只读令牌，先确认资产不可公开访问，再下载原版归档、核对 SHA-256 与版本并逐字节注入插件归档，不追加、覆盖或改写任何原版文件，安装后可直接通过自然语言调用，不再依赖单独安装的用户级技能。原版升级只需向该私有仓库上传新的 Release Asset，并更新发布配置 `common.build.pptReportRepository`、`common.build.pptReportAssetId`、`common.build.pptReportSha256`、`common.build.pptReportVersion` 与 `common.build.secrets.pptReportReadToken`（#1306）。

### Changed

- dop 与 gh 改由各自 CLI 的 `auth status` / `auth login` 管理授权，未授权时自动执行各自登录并在失败时给出明确提示；登录小原 Work 后自动同步 dop 与 gh 授权，不再通过 IAM CLI 登录，工程设置页保留 IAM 工具安装状态卡（#1296）。
- 退役 `scripts/init-enterprise-plugin.mjs` 中旧版 `CLI_TOOLCHAIN` 的 profile 注入与全局 npm 更新逻辑：研发 CLI（`@cli-tools/dop`、`@cli-tools/gh`、`@cli-tools/iam`）统一由 `forgeEnterpriseBase.deps`（`<DSH_HOME>/runtime-deps/`）托管，`runInit` 与 `reconcileCliToolchain` 保留向后兼容导出并改为零网络、零写入的 `retired` 空操作（#1073）。
- 统一企业研发工具（IAM / DevOps / Gitee）仅基于 `runtime-deps` 判定安装就绪，移除 DevOps 与 Gitee 高级设置/手动选择位置及「工作方式与常见调整」，并使顶部自动更新、检查更新与重新检测同时联动 Teamflow 与 `runtime-deps`（#1267）。
- 运行期依赖手动「检查更新」改为先提示待更新或待安装工具，用户确认「立即更新」后再开始下载（#1304）。
- 优化「企业研发工具」设置页为精简直观的卡片布局，隐藏底层工程术语，同时在顶部新增统一的版本检查与自动更新功能（#1148）。
- 小原 AI 助手在开发测试网和办公网均随员工包安装，首次安装默认关闭，可在「插件」页开启；出包前需在发布配置中备齐两网的连接参数和 Pulsar 令牌。各桌面平台统一使用 `com.heluo.forge.enterprise` 申请绑定二维码，取码和查状态不再发送 `channel`（服务端需先登记包名映射，否则取码会返回 400）（#1167）。
- 小原AI助手向服务端上报工具调用时，`toolName` 直接显示中文操作名称，未收录的工具保留原名。对接方请用 `requestId` 和 `seqInToolCall` 配对开始与结束消息（#1167）。
- 技能管理回收站支持同名同位置同内容去重合并，展示技能版本、来源与本地已修改标记，并在同名技能在用时置灰恢复按钮并提示冲突。
- 技能管理「发现技能」、「技能仓库」及对话内 `skills_install` 安装默认选中项目级（优先匹配当前会话所在已登记工作区，无可用工作区时自动回退到全局技能）。
- 从侧栏打开技能管理时，「项目技能」优先选中当前对话所在的工作区。手动改选后，在面板内刷新或切换页签会保留选择，重开面板或切换对话后重新跟随当前对话（#1092）。
- 云文档设置界面对齐 DSH 原生设置卡风格与 `--dsw-*` 设计 Token，补齐加载骨架屏、侧栏图标与无障碍语义。
- 「使用统计」顶部显示输入、输出和缓存命中率。用量卡片与热力图统一用万、亿等单位简写大数，方便在窄窗口阅读（#1197）。
- 使用统计按北京时间分时汇总，同一活跃会话在所选周期内只计一次，补齐企业技能、插件使用和主进程非正常退出记录（#949）。
- 桌面异常退出记录区分工作台页面、状态页和运行时，补充内存不足、进程终止等原因及退出码，排除用户主动重载无响应页面产生的退出（#949）。
- 统一桌面端菜单命令模型与跨平台入口：抽离共享命令与状态派生模块，收敛托盘、macOS 原生菜单及无托盘帮助菜单的刷新与分发路径，将「设置…」改为显式版本化工作台契约，补齐 Windows/Linux 托盘设置与关于入口；系统托盘菜单改为三段式分组并精简宽度与文案，顶部仅保留应用名与版本号，去掉更新通知的非全局快捷键列并缩短子菜单标签（#1135, #1144）。
- 优化 Windows 升级安装与首启：检测到旧安装或更新标记时自动结束当前用户的运行实例（优先优雅关闭、失败再强制结束）；补齐进程树清理、并发探测、诊断日志去重及细分耗时回执（旧归档搬运与恢复、目录搬移、残留清扫、归档写出、写卸载器、提示等待、区域规划、小原、收尾与壳侧阶段计时，读取后即删除）；首启环境探测延后至窗口创建/工作区启动后并修正 UTF-8 输出和磁盘映射；多条交付密钥合并为一次内部 CLI 调用写入并逐条回报状态，保留 IAM 客户端密钥独立流程（#1063, #1129）。
- 桌面端随包 Apache Pulsar Node SDK 改为按运行时依赖图打包的单 JS 入口，裁剪无关 npm 依赖树，`resources/pulsar-sdk` 从约 800 个文件降到 7 个文件（12 个条目），保留原生库、证书、上游许可与第三方声明并继续校验目标架构与摘要（#1095）。
- 桌面内置运行时暂存裁剪 `site-packages` 预编译 `__pycache__` 字节码缓存并同步更新 `RECORD`，同时补齐 Windows Python 剩余小文件基线与治理边界记录。
- Windows 桌面安装包将 LibreOffice 引擎打包为单一 zstd 归档并在首次使用时按需解压至本地缓存，显著降低虚拟桌面安装与升级阶段的磁盘 I/O 与杀软扫描开销。
- 桌面端暂存企业资产时仅保留当前目标平台的企业 CLI 启动器二进制，同步更新暂存清单与 `SHA256SUMS`，缩小桌面安装包体积（#1100）。
- 桌面端为内置 DSH 宿主及子进程启用版本隔离的本机非漫游盘 V8 编译缓存（`NODE_COMPILE_CACHE`），加速 Windows 虚拟桌面慢盘环境下的日常启动，支持通过 `HELUO_DESKTOP_DISABLE_COMPILE_CACHE=1` 关闭（#1109）。
- 左下角身份卡副标题不再显示「工号 · 部门」组合（与明细区重复），明细区不再展示部门路径；`profileFields` 的 `departmentPath` 映射保留采集，仅展示层不消费（#1112）。
- 右键文件夹作为工作区打开后直接切入新对话并聚焦输入框，不再多余预填 `@./` 文件引用（#1140）。
- 企业底座关闭上游插件管理器的 npmmirror 公网回退源：企业 npm 源不可达时宿主不再转问公网，办公网里不多等一次注定超时的请求（#1202）。
- 按 2026-12-17 网关书面材料修订契约与设计：模型目录只要求 Authorization API Key、无容量/合规声明字段且查询失败可能返回 200 空列表；额度查询改记 UAG 管理控制面，不再假设 API Key 可调用 `/quota`（#1165）。
- 拆分桌面壳详细设计 `docs/design/services/desktop-shell.md` 为主索引与 6 份专题子文档（`CORP-DSH-DESIGN-025A`–`025F`），保留原 §4–§12 兼容跳转锚点并明确并行 PR 维护规则（#1115）。
- 日常 PR 的 changelog 碎片预检已接入本地 `pnpm check`；碎片策略失败会直接使 CI 分类作业失败，不再只在泛化汇总门禁报错（#1159）。
- 记录 Forge Policy 目标宿主实机验收的环境阻塞（#1174）：本机只有 DSH `0.3.0-rc.4`，目标 `rc.2` 不可得，完全权限档位下的确认卡验收尚未执行。

### Removed

- 移除发布配置键 `common.build.companionNpmRegistry` 与制包参数 `--companions-npm-registry`：统一构建不再向任何注册表取伴随包，文档仍带该键时暂存以 `CONFIG_UNKNOWN_KEY` 停止。精确版本声明的伴随包只来自交给构建的伴随包目录（`--companions-from`），未给时必需的伴随包构建失败、可选的伴随包不入包。迁移：出包前从 `HELUO_RELEASE_CONFIG` 删掉这个键（#1202）。
- 移除小原 Work 桌面端的 Coremail 深度融合集成及其专用制包、受管激活链，`dsh-coremail` 的发布与安装控制移交 Zy-Mail 上游（#565）。
- 制包只经 GitHub CI 的统一构建：`build-employee-package.mjs` 与 `env-contract.mjs` 的 `validate`、`stage` 只以 `--config-json` 读发布配置文档，本机专用的配置入口（`--config`、`--config-from-env`、`--build-config`）和随公版交付的独立制包器一并退役，带了这些选项即以 `BAD_ARGUMENT` 拒绝。发布配置声明同时移除只经本机文件给出的 `plugin.iam.secrets.clientSecretFile` 和只供独立制包器使用的 `plugin.gitee.*` 5 个键：IAM 客户端密钥只经 `plugin.iam.secrets.clientSecret` 给出，文档里再写这些键按未知的键拒绝。需要指向模拟服务的测试包时在本机走同一个入口：合成取值写成一份发布配置文档（仓库之外、权限 `0600`），先 `validate` 核对，再以 `--config-json <文件>` 交给构建（#901）。

### Fixed

- 修复研发 CLI 静默认证同步参数顺序错误导致 `iam CLI not found`、`dop auth status` 退出码 `0` 但未认证时跳过 `dop auth login` 的问题，并在宿主进程级按非劫持方式注入 `runtime-deps/bin`、`heluo-forge` CLI 及内置 Node.js/Python 运行时 `PATH` 与非 `DSH_*` 变量 `HELUO_PRIMARY_RUNTIME`（不修改系统全局 `PATH`）（#1321）。
- 桌面壳持久化企业 IAM 受信会话分区与元数据，重启后插件可继续在壳内复用单点登录会话，并在退出或切号时即时清理。
- 移除 `heluo-forge` CLI 静态文件哈希绑定校验并由 Host 自动静默完成 IAM CLI 认证同步与凭据失效单次重试。
- 首次完成启用向导后，空白对话自动使用已确认的首选企业模型，避免第一条消息因未选模型而失败。已手动选择的模型和推理强度保持不变（#584）。
- 小原 AI 助手收到 `/plan` 等不支持的命令时，会立即提示你直接描述任务，避免一直等待回复（#1167）。
- 修复云文档插件在对话框查询连接状态时缺少可点击登录按钮的问题，并将云文档授权按钮改到最终回答下方显示、思考过程只保留错误提示（宿主不支持轮次尾入口时自动回落过程区按钮）（#1266）。
- 云文档插件优化登录引导与列表链接：未登录或授权失效时错误卡片可直接点击「登录云文档」；分享链接按官方 `link_url` 字段识别，未开启分享的条目明确显示「未开启分享」，并精简用户说明页措辞。
- 修复小原 AI 助手无法通过云文档交付成品的问题。已上传的文件可直接在手机回复中打开，同名文件不会被自动覆盖（#728）。
- 桌面壳与 Host 启动时自动追加 `heluo-forge` CLI 目录到进程级 `PATH`，并向嵌入式 Host 及 `dop`/`gh` 子进程透传 `HELUO_FORGE_IAM_URL` 环回地址，避免子进程找不到 `heluo-forge` 或无法自动续期 IAM 令牌。
- 重构 DOP 工作台「待处理流程」为旧版流程、新版流程、需求平台、测试平台与 ITSM 5-Tab 汇聚，修正各平台总数与行字段解析，新增单 Tab 加载更多、标题搜索、流程类型筛选与校正行跳转（#1236）。
- 修复 DOP 工作台顶栏分队下拉框在用户分队超过 100 条时被截断导致默认分队丢失并误选首项的问题，改为全量轻量化投影并将默认与归属分队置顶，同时展示「默认」「归属」徽标、所属小组并支持长列表按分队名或小组名本地搜索（#1238）。
- 修复企业模型默认输出未计入 DSH 压缩预算的问题：将 `DEFAULT_MAX_TOKENS` 由 `64K` 调整为 `32K`（兼顾默认 `off ~ high` 深度推理空间），让归一化后的默认与网关声明 `maxTokens` 均进入 `configuredMaxTokens`，前后端统一校验生效 `(contextWindow, maxTokens)` 的压缩预算可解性；将上下文窗口系统强制上限接入企业统一配置 SSOT `plugin.iam.maxContextWindow`（缺省 `256K`，通过 `modelAccess.maxContextWindow` 下发前后端共用），旧配置恢复与网关缩容按最小损失顺序自动钳位至允许上限（`contextWindow → maxContextWindow`、`maxTokens → maxSolvableMaxTokens(W)`，目录暂缺时延迟单字段校验），同时补齐 `gatewayMaxTokens` 预设对比、上下文与输出双向预设禁用及提前压缩提示（#1244）。
- 修复企业模型因旧版上下文设置超限而无法保存其他模型的问题。提示会指明出错的模型，改回合法值后立即消失（#1035）。
- `release-bundle` 的必跑作业因 GitHub 托管 runner 未分配而被取消时，会在原运行中自动退避重跑该作业及依赖作业；只有确认从未运行的分配失败才自动重跑，真实构建或校验失败仍保持失败（#1246）。
- 移除凭据存储不得位于 Git 工作树内的限制，避免用户祖先目录存在 `.git` 时安装与启动失败。
- 修复升级已有桌面 profile 时因提前写入 `profile/.npmrc` 导致离线卸载/安装报 `ERR_PNPM_NO_OFFLINE_META`，以及桌面壳未就绪即退出时 `will-quit` 调用 `globalShortcut.unregisterAll` 抛出未捕获异常的问题。
- 修复运行期依赖受控导出目录 `<DSH_HOME>/runtime-deps/bin` 未注入桌面壳与 Host 进程 `PATH`、内置 `pnpm` 未放行受管包 `postinstall` 以及 Go 二进制包装壳在 Windows 下被跳过导出的问题。
- 员工制包默认写入工号映射 `workNo=employeeNumber`，IAM 支持恢复登录后按需补取用户画像，Windows 企业端小原扫码绑定在重启恢复登录后可正常获取绑定码（#1255）。
- 修复 Gitee 工具未检测到 `gh` 时高级设置「命令行入口」行误报「已自动找到 gh」的问题：仅在 `origin === 'default'` 且 `spawnable === true` 时显示已自动找到，否则显示「未找到 gh」（#1259）。
- 修复升级前准备桌面回滚归档遇 `EXTENSION_VERSION_MISMATCH` 时阻断向前升级的问题，并在诊断日志中补全 `UPDATE_ROLLBACK_PREPARE_FAILED` 等失败记录的原因说明（#1218）。
- 修复 Windows 任务栏偶发白标及 Linux (UOS/麒麟/GNOME) 显示默认齿轮图标问题，补齐 Windows `AppUserModelID`、安装后 Shell 图标缓存刷新、多尺寸 Linux 图标集、桌面文件 `Icon`/`StartupWMClass` 与窗口级图标配置。
- 桌面端在 DSH 版本升级或配置重置触发 profile 归档重建时，自动保留用户自装插件清单并在工作台启动后后台逐包恢复，同时收窄扩展清理边界以避免误删用户通过源安装的兼容扩展。
- 修复员工包安装器写入企业包源时的三项边界问题：识别 pip 配置的冒号写法与带注释小节头并避免在同一小节重复写入 `trusted-host`；禁止通过 `profile/.npmrc` 符号链接或同路径别名覆写用户 `~/.npmrc`；将用户级包源写入与 `profile/.npmrc` 回滚快照释放移至所有可失败安装步骤之后（#1241）。
- 修复 Windows 右键菜单在应用已运行时因 Chromium 重排 `second-instance` 参数导致文件/文件夹未能添加到对话的问题，并同步修复盘符根目录转义、工作区包含判定与冷启动投递超时窗口（#1130）。
- 修复桌面端覆盖重装、常规启动及跨页异步中止调用竞态导致「小原星跃」等待小游戏无法显示的问题；同步升级安装进度里程碑奖励、旧版本归档阶段提示、星盾零挫败容错、就绪传送门交接、异常自动切入工作台、键盘无障碍放行及高分屏矢量渲染（#1088, #1137）。
- 修复 macOS arm64 安装包在 `afterPack` 修改 Info.plist 与裁剪语言包后未补做 ad-hoc 重签导致原有封签失效的问题，并在内网下载页补充浏览器下载后的 Gatekeeper 首开解除隔离命令指引（#1118）。
- 修复桌面端升级重建或重置配置遇到共享命令行工具登记冲突（`IAM_CLI_TARGET_CONFLICT`）时持续阻塞、无法进入工作台的问题；冲突登记保持原样并给出明确引导，修复命令行工具时支持重新接管或取消（#1121）。

## [0.3.0] - 2026-12-17

本版为 0.3.0 正式版，整合全部 0.2.10 测试版能力：提供完整的四端带壳桌面安装包与中文化桌面菜单体验，支持首次启动企业认证与 256K 上下文模型配置、进程内企业会话复用、Git 与企业 Nacos 技能订阅、多网络小原 AI 助手、EGM 与云端专家委派，以及 DOP 工作台 UAM OIDC 自动换票、双网客户端数据采集和企业模型图文请求修复；同时优化 Windows 升级安装耗时与回滚恢复，修复打包版 CLI 绑定、离线强制更新、Linux 打包兼容、Nacos 服务地址校验、设置页员工姓名展示与旧版扩展归档缺失等问题，随包扩展与区域配置由仓库构建配置统一管理。

### Added

- Windows 安装器记录安装总耗时、旧卸载器与解压等分段耗时，并在首启日志输出 install.timing 一行便于排查安装慢的问题（#1069）。
- 员工包构建配置 deploy/build.json 支持 disabledExtensions：列出的桌面扩展照常随包并安装，但安装后不选中、不启用；仓库当前将 DOP 工作台与专家智能体设为随包禁用（#1054）。
- 在 DSH 对话中输入 @ 即可选择云端专家，确认委派后可在同一会话追问，并从回复下方下载专家交付的文件（#1047）。
- DOP 工作台新增 UAM OIDC 自动换票支持：使用企业账号令牌换取短期 DOP 会话并仅在进程内存按会话隔离缓存，解决企业内网登录后接口返回 403 的问题（#1056）。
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

- 将 `@mason-Wang` 与 `@wangdonghello` 加入全仓代码所有者，使其具备 `main` 的代码所有者审批资格（#1080）。
- 优化 Windows 升级安装耗时：旧版安装目录改为顶层目录级改名搬移并在安装完成后分离删除旧文件，进程检测先走进程内插件并在运行时才回退按用户过滤，固定等待改为有界短轮询；安装耗时回执补充进程检测耗时与目录级搬运标记，首启日志补充安装盘类型与杀软产品（#1063）。
- 客户端数据采集支持开发测试网和办公网共用 Elasticsearch 地址。可配置 HTTP 或 HTTPS。HTTP 会明文传输写入凭据和事件数据，推荐使用 HTTPS。未配置上报时，桌面插件仍可注册统计接口，事件不落盘、不补传（#949）。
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

- 修复设置页企业账号卡片、左下角账号提示与引导摘要显示工号而非员工姓名的问题；已采集姓名时优先显示姓名，账号标识仍保留主体工号（#1033）。
- 修复桌面端从旧版本覆盖升级后首启仍因旧随包扩展归档缺失报 ROLLBACK_UNAVAILABLE 的问题：在 heluo-desktop 维护并显式声明 --reinstall-without-rollback 时会告警清理失效扩展依赖并按当前已交付包向前重装，未声明时继续严格拒绝（#1082）。
- 修复桌面升级回滚缺少旧版随包扩展归档导致的 ENOENT 与恢复未确认：随包扩展安装时归档到持久目录，升级前准备覆盖全部受管 file: 依赖归档，回滚从本地归档恢复旧扩展，旧套件恢复失败时不再执行成员钉定（#1072）。
- 修复带研发 CLI 工具链依赖的旧 profile 升级时因隔离环境哑源导致 ERR_PNPM_NO_OFFLINE_META 失败的问题：受管离线包操作按 profile 是否存在 registry 依赖选择空配置哑源或只含默认与 scoped registry 行的最小配置，继续 offline=true；缺失离线元数据以独立错误码 PROFILE_OFFLINE_META_MISSING 报告并保留重置并重试入口（#1071）。
- 修复打包版小原 Work 启动时读取 app.asar 内置覆盖层失败导致终端 heluo-forge 报 IAM_CLI_BINDING_MISMATCH 的问题，并在覆盖层不可读时先撤回旧绑定（#1060）。
- 修复技能管理器 Nacos 服务地址校验：dev 与 office 的 serverUrl 必须包含并以 /nacos 上下文路径结尾，缺失时在制包阶段拒绝并提示，避免出包后才在运行期发现企业技能库不可用（#1065）。
- 修复 Windows 桌面安装包在生成 NSIS 安装器时因解压失败重试标签无法解析而构建中止的问题，Windows x64 安装包恢复产出（#1051）。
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

[Unreleased]: https://github.com/hrygo/heluo-forge/compare/v0.3.2-alpha-9.2...HEAD
[0.3.2-alpha-9.2]: https://github.com/hrygo/heluo-forge/compare/v0.3.2-alpha-9.1...v0.3.2-alpha-9.2
[0.3.2-alpha-9.1]: https://github.com/hrygo/heluo-forge/compare/v0.3.2-alpha-9...v0.3.2-alpha-9.1
[0.3.2-alpha-9]: https://github.com/hrygo/heluo-forge/compare/v0.3.2-alpha-8...v0.3.2-alpha-9
[0.3.2-alpha-8]: https://github.com/hrygo/heluo-forge/compare/v0.3.2-alpha-7...v0.3.2-alpha-8
[0.3.2-alpha-7]: https://github.com/hrygo/heluo-forge/compare/v0.3.2-alpha-6...v0.3.2-alpha-7
[0.3.2-alpha-6]: https://github.com/hrygo/heluo-forge/compare/v0.3.2-alpha-5...v0.3.2-alpha-6
[0.3.2-alpha-5]: https://github.com/hrygo/heluo-forge/compare/v0.3.2-alpha-4...v0.3.2-alpha-5
[0.3.2-alpha-4]: https://github.com/hrygo/heluo-forge/compare/v0.3.2-alpha-3...v0.3.2-alpha-4
[0.3.2-alpha-3]: https://github.com/hrygo/heluo-forge/compare/v0.3.2-alpha-2...v0.3.2-alpha-3
[0.3.2-alpha-2]: https://github.com/hrygo/heluo-forge/compare/v0.3.2-alpha-1...v0.3.2-alpha-2
[0.3.2-alpha-1]: https://github.com/hrygo/heluo-forge/compare/v0.3.1...v0.3.2-alpha-1
[0.3.1]: https://github.com/hrygo/heluo-forge/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/hrygo/heluo-forge/compare/v0.2.7...v0.3.0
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
