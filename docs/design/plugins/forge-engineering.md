# 企业研发工具套件详细设计

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-DESIGN-019 |
| 文档名称 | 企业研发工具套件详细设计 |
| 版本 | V1.10.0 |
| 文档状态 | 评审稿 |
| 密级 | — |
| 编制 | DSH 平台组（代拟） |
| 负责 | 平台组 |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-22 |
| 门禁 | G2：包体与锁定版隔离 Host 装配已验证，伴随包（Teamflow）范围首次安装离线登记与宿主后台异步安装、Headless 无浏览器 UI 补丁托管块（含 `HELUO_TEAMFLOW_UI=1` 排障逃生开关）、`issue-delivery` 显式 `teamId: 'dev'` 对话态工具闭环、设置页状态与受控重启离线验证通过，内网浏览器自动化 Skill 的注册契约与资源文本离线验证通过，企业包源随网络区域写入终端离线验证通过；兼容 `0.3.x` 的 Teamflow 目标宿主实测、真实企业 CLI、系统凭据、三平台真实企业 npm 源与 Python 包索引、系统浏览器以及双端 GUI 待联调 |
| 模块状态 | 可用（研发设置、Issue 交付 Skill、内网浏览器自动化 Skill 的注册与装配、DevOps 与 Gitee、伴随包 Teamflow 首次安装离线登记、后台异步安装/更新/Headless 无 UI 托管与设置页状态/重试/重启；须在同一 profile 先选择精确匹配的企业底座；验证见 §7；浏览器自动化在 Windows 10、macOS、Linux 目标环境的真实 npm 源与浏览器实测未验） |

> 编制依据：依据 [总体架构](../../architecture/platform-architecture.md)、[企业组合包详细设计](forge-enterprise.md)、[企业设置菜单统一与 Token 收敛详细设计](../enterprise-menu-and-token-unification.md)、[DevOps 接入设计](forge-devops.md) 与 [Gitee 接入设计](forge-gitee.md) 编制；装配门基于 [ADR-34](../../architecture/platform-architecture.md#14-架构决策记录) 与锁定版隔离 Host 回归。真实企业 DevOps / Gitee CLI、OS 凭据库与双端 GUI 实机联调尚未完成。
>
> 关联文档：[文档清单](../../DOCUMENT-REGISTER.md)、[逐模块设计索引](../README.md)、[企业账号与模型组合包](forge-enterprise.md)、[设置菜单统一与 Token 收敛](../enterprise-menu-and-token-unification.md)、[DevOps 接入](forge-devops.md)、[Gitee 接入](forge-gitee.md)。

## 1. 结论

`@heluo/forge-engineering-bundle`（**企业研发工具套件 / Enterprise Engineering Suite**）是独立打包、按需选择的研发扩展。它用于小原 Work 桌面应用，要求同一 profile 中版本精确匹配、已选择且实际挂载的 [企业底座 `@heluo/forge-enterprise-bundle`](forge-enterprise.md)。具备插件管理权限的用户可在「设置 → 插件」按需启用套件。员工包可只交付底座；底座不依赖套件。

本包承担四项职责：

1. **统一研发设置入口（`heluo-engineering-ui`）**：在 DSH「设置」导航注册独立分区 `forge-engineering`（`order: 30`，中文「企业研发工具」），声明子槽位 `heluo.engineering.tab`，收纳 `DevOps`（`order: 10`）与 `Gitee`（`order: 20`）两个工具面板，并注册矢量分区图标。
2. **企业平台工具能力**：宿主在装配门内挂载制品随带的 `@heluo/forge-plugin-devops` 与 `@heluo/forge-plugin-gitee`，两者消费底座唯一的 `policy`。本机工具就绪、凭据配置与企业动作授权分别核对。
3. **按需 Issue 交付技能（`heluo-issue-delivery-skill`）**：导出 `./issue-delivery-skill`、`./skills`、`./switches` 与标准 Agent Skill 资源 `skills/issue-delivery/`，以 `enterprise-issue-delivery` 向 DSH 注册可按需加载的 Issue 交付工作流与条款装配能力；指令显式点名 `issue-delivery` 时模型可加载该入口，交接执行前仍需用户确认。正式流程沿用宿主随包技能的 `rank: 600`；技能管理器在自己的创建、导入及 provider 路径拒绝 `enterprise-*` 个人候选，既有文件保留。管理器不改变原生 provider 的同名候选选择规则，也不提供同权插件隔离。
4. **内网浏览器自动化技能（`heluo-browser-automation-skill`）**：导出 `./browser-automation-skill` 与 `skills/browser-automation/`，以 `enterprise-browser-automation` 向 DSH 注册可按需加载的 L1 技能。它只给步骤，不注册浏览器工具、不安装依赖、不新增配置键，也不改变 `ui-cua` 的平台准入。

套件还通过 `./teamflow` 导出向宿主提供 Teamflow 的后台自动安装、设置页服务与状态接口：研发套件首次受管安装时由安装器离线登记待安装状态（不联网、不阻断主包），宿主启动后按 `heluo.companions` 范围声明在后台异步完成一次受管安装；用户在「企业研发工具」内查看状态、显式安装/重试，并在需要时一键重启。实现契约见 §2.2、§3.1 与 §4.1。

**责任边界**：套件不禁用 DSH 官方账号、模型或凭据行，不向「设置 → 企业账号」注入研发条目；在同一 profile 的底座就绪后挂载，业务权限仍由各动作判定。

## 2. 定位、组合关系与共存机制

| 维度 | `@heluo/forge-enterprise-bundle`（企业账号与模型） | `@heluo/forge-engineering-bundle`（企业研发工具套件） |
|---|---|---|
| 适用对象 | 所有企业终端用户（个人助理底座） | 需要 DevOps / Gitee / Issue 交付的研发人员 |
| 包含组件 | 凭据、策略、IAM、品牌四个内件 | 研发容器、Issue 交付 Skill、DevOps、Gitee；不含底座及策略副本 |
| 官方行处理 | 禁用 7 个官方账号、模型与明文凭据行 | 不修改官方行（保持中性） |
| 设置侧栏条目 | `企业账号`（`order: -10`）、`企业模型`（`order: 10`） | `企业研发工具`（`order: 30`，内含 `DevOps` 与 `Gitee` 标签页） |
| 安装方式 | 必装，选择后可独立运行 | 独立打包、按需选择；必须与同一 profile 的底座精确配对 |

### 2.1 profile 底座前置校验

`heluo-policy`、共享写动作目录和审计只由底座装配；套件与单装 DevOps/Gitee 只消费 `policy`，不携带策略包或备用配置。登记不等于放行；策略、身份和必要审计仍按动作核验，生产持久审计另行取证。

套件和单装保留相同的 `heluo-devops-gate`、`heluo-gitee-gate` 与子行 ID。套件的成员行按包名（`@heluo/forge-plugin-devops`、`@heluo/forge-plugin-gitee`）声明，宿主因此仍以包身份登记、展示并解析客户端入口；安装器在装入套件后把这两个包名写成指向套件自带 `node_modules` 副本的 `link:` 依赖，登记在 profile 的 `optionalDependencies`；宿主插件清单只把 `dependencies` 视为已安装插件，链接因此只固定解析，不会在「已安装插件」里重复成两张独立卡片。底座就绪前核对两条成员名的实际解析路径与版本：只要有一条落到 profile 根目录的同名直装包、副本缺失或版本偏离套件版本，整组不装入（fail closed）。因此 profile 根目录中未选择的同名包不能遮蔽套件成员；手工 `dsh plugin add` 装入套件不会建立这些链接，覆盖链接后也不会恢复，两种情形都以重跑安装器收口。受管安装禁止同时选中套件和其单装成员；不把行 ID 收敛视为并行装配的兼容保证。需要单独管理两者时，先取消选择套件，再选择匹配底座的单装扩展。

### 2.2 伴随包（Teamflow）

研发套件可以要求另一个插件进入同一 profile。当前唯一的伴随包是 Teamflow（`dsh-plugin-teamflow`）：套件的研发动作要调 Teamflow 工具，但 DSH bundle 的补丁只能挂载自己包内的行，且同一扩展不能被两个 Loader 源同时挂载，因此 Teamflow 作为独立 bundle 装在 profile 里，由套件声明。交付分为两种路径：

- **精确版本声明（既有事务路径）**：由制包机取得伴随 tgz 并随研发套件交付，在套件安装的同一事务中写入、核验与回滚。
- **语义化版本范围声明（首次安装离线登记 + 宿主后台异步路径）**：当前套件声明 `"version": "^0.3.5"`。范围只是兼容要求，不随研发套件打包；研发套件首次通过受管安装器装入后，安装器仅在本地离线写入待安装状态（零联网、不调用包管理器）；宿主启动加载套件时消费该状态，通过宿主 `PluginManager` 在后台异步解析范围内与当前 DSH 兼容的最高版本并完成一次受管安装。该路径不依赖构建时的伴随包来源，也不是每次启动都重复联网的任务。

**声明面**。`packages/forge-engineering/package.json` 用 `heluo.companions` 声明交付要求：

```json
"heluo": { "companions": [{ "name": "dsh-plugin-teamflow", "version": "^0.3.5" }] }
```

| 字段 | 取值 | 语义 |
|---|---|---|
| `name` | npm 包名 | 只能是非 `@heluo/` 包；底座、套件与其它 workspace 包走 `bundledDependencies`，不能声明为伴随包 |
| `version` | 精确已发布版本或语义化范围 | 精确版本要求交付目录的 tgz 与此完全一致；范围（如 `^0.3.5`）由首次安装自动路径解析，不打包伴随 tgz；两者都不接受 `latest` 等飘逸 tag |
| `required` | 布尔，可省略（默认 `false`） | 精确版本中表示「已安装版本与交付版本冲突时是否阻断本次安装」，不表示可以少交付。范围路径的查询或安装失败只写状态与告警，不阻断主包，`required` 不改变该边界 |

只允许上述三个键，未知字段、重复包名、非法包名或版本都按声明错误失败。声明校验在 `scripts/lib/companion-manifest.mjs` 的 `readCompanionDeclarations(manifest, where)`，是纯函数、不碰文件系统；安装器是单文件自包含脚本，内置同源校验（`scripts/init-enterprise-plugin.mjs` 的 `companionDeclarationsOf`），两处必须同步修改；服务端与安装器的范围/兼容性计算也使用同一语义版本规则。

**交付目录结构**。仓库构建配置文件 `deploy/build.json` 的 `build.desktopExtensions` 列出 `forge-engineering-bundle`（插件在 `packages/` 下的目录名）时，员工包作业构建研发套件。精确版本声明在套件目录除 `bundle-manifest.json` 与套件 tgz 外携带伴随清单与扁平命名的伴随 tgz；范围声明被交付打包过滤，不生成 `companions.json` 或伴随目录。套件只随员工包交付，不作为独立的插件资产发布：

```
engineering-plugin/
  bundle-manifest.json
  heluo-forge-engineering-<version>.tgz
  companions.json
  companions/dsh-plugin-teamflow-0.3.5.tgz
```

伴随 tgz 文件名固定为 `<basename>-<version>.tgz`（作用域包取 `basename`，如 `@a/b@1.0.0` → `b-1.0.0.tgz`）。`companions.json` 是 `formatVersion: 1` 的清单，每个伴随包记录 `name`、`version`、`required` 与 `tarball: { name, sha256, bytes }`，键序固定并以换行结尾；未知 `formatVersion` 在读取侧 fail-closed。

精确版本的来源只有一个，只在扩展列表列出 `forge-engineering-bundle`（插件在 `packages/` 下的目录名）时有效；范围声明不需要来源：

- `--companions-from <dir>`：目录里已有 `<basename>-<version>.tgz`。

精确版本不给来源时，套件声明了 `required: true` 的伴随包即失败 `COMPANION_SOURCE_MISSING`；只声明可选伴随包则跳过并在结果里标记 `companionsSkipped`，输出一行「未提供伴随包来源，产物不含伴随包」。构建不向任何注册表取伴随包：统一构建在 GitHub 托管 runner 上运行，够不着内网源，终端从哪个源取包也在安装时决定，不在构建时。经命令行给出伴随包目录（`--companions-from`）、而配置里没有列出研发套件时，构建以 `BAD_ARGUMENT` 拒绝，不产出「有 `companions.json`、没有套件」的资产。打包后按 tgz 内 `package/package.json` 复核 `name`/`version` 与声明一致，否则 `COMPANION_MISMATCH`。仓库与精确版本产物目录都不出现 Teamflow 的二进制或源码：只有交给构建的 tgz 进入交付包。`companions.json` 与伴随 tgz 都进 `SHA256SUMS`，失败清理与 `--allow-dirty`、私有构建号等既有路径一致；构建结果 JSON 的 `companions` 数组为 `[{ name, version, required, sha256, bytes }]`，空数组表示未打包。
**范围声明的首次安装与状态**。`runInit` 仅在本次写入事务首次安装研发套件（`engineeringPlan.needsWrite && engineeringPlan.installed === null`）且底座与核心包安装成功后处理范围伴随包；不写入的复跑、dry-run、已有研发套件的升级、核心安装失败均不触发。安装器在本地离线执行，不发起网络请求也不调用包管理器：若 `dsh-plugin-teamflow` 已安装、已列于 `dependencies` 或存在 `node_modules/dsh-plugin-teamflow` 目录，直接记录 `skipped` 并跳过，不覆盖、不降级、不改用户选择；否则原子写入 `status: 'pending'` 到 `<profile>/.heluo-engineering-auto-companions.json`。该路径读取套件清单 `heluo.companions` 中 `dsh-plugin-teamflow` 的任意合法范围声明，不硬编码版本字面量。

宿主启动并装配 `./teamflow` 后，在 `pluginManager` 与 `profileContext` 就绪时延迟约 4 秒（`TEAMFLOW_AUTO_INSTALL_DELAY_MS`，`unref()`）异步调度一次 `maybeAutoInstall()`，避免与首启渲染、IAM 握手及其他插件初始化争抢资源：

1. 仅当状态文件为 `status: 'pending'` 时触发；若此时检测到 Teamflow 已安装、已停用、版本不兼容或已存在 `node_modules/dsh-plugin-teamflow` 目录，立即写入 `status: 'skipped'` 消费 `pending` 并返回，后续启动不再重复触发。
2. 否则复用同一受管 `install()` 流程：经宿主 `pluginManager.inspect` 按声明范围解析兼容 bundle（遇 `incompatible-version` 时按 `<version` 逐版下降，遇超出范围、非递减版本或网络故障立即按对应错误码失败），并经 `pluginManager.installBundle`（`saveExact: true`、`expected: { name, version }`）完成安装与核验，向企业 npm 源取包：宿主的包管理器读 profile 的 `.npmrc`，那里是员工包安装器按网络区域写入的当前网络的企业源；私源匿名只读，不带令牌，插件管理器也不回落公网源（[安装期网络区域判定与消费机制 §5.5](../../architecture/network-zone.md#55-包源规则与包管理器配置)）。
3. 任一步失败只记录 `status: 'failed'` 与脱敏错误码，不回滚已成功的底座/研发套件，也不阻塞宿主启动；用户可在「设置 → 企业研发工具」或全局告警横幅中查看原因并显式重试。

状态写入 `<profile>/.heluo-engineering-auto-companions.json`（原子替换，无凭据）：`{ schema: 1, package, range, source: 'npm', status: 'pending' | 'skipped' | 'installed' | 'failed', resolvedVersion?, installedVersion?, registry?, resolvedAt?, restartRequired?, reason?, error: { code, detail?, retryable } | null, retryable?, updatedAt }`。失败码包括 `profile-unavailable`、`manager-unavailable`、`existing-installation`、`registry-unavailable`、`no-matching-version`、`no-compatible-version`、`invalid-spec`、`invalid-package`、`already-installed`、`package-mismatch`、`unsupported-platform`、`package-integrity`、`install-failed`、`install-cancelled`、`verification-failed` 与 `state-write-failed`；`registry` 仅在源返回可解析的 HTTP(S) 地址时去除凭据后记录，否则只记录 `source: 'npm'`。

**设置页服务与交互**。`@heluo/forge-engineering-bundle` 的 `./teamflow` 导出向 DSH webserver 注册同源、需宿主认证的 `/api/forge-engineering/teamflow`：`GET` 返回当前状态，`POST` 执行安装或重试，其它方法 405；进行中的安装互斥（包含后台自动安装），重复 POST 返回 409。服务通过宿主 `pluginManager` 的 `listBundles`/`inspect`/`installBundle` 读取与安装，不自行写 profile 清单：

- 状态为 `not-installed`、`installing`、`installed`（附版本）、`failed`（附原因与可重试标记）、`disabled`（已安装但用户停用）、`incompatible`（已安装版本超出范围）或 `unknown`（宿主服务暂不可用）。已安装且被停用或版本不兼容时不自动覆盖，设置页说明原因。
- 设置页在「企业研发工具」内呈现 Teamflow 卡片与实际版本/操作，并与 `shell.overlay` 全局横幅共享状态：后台自动安装进行中静默不弹窗；未安装与失败可点击安装/重试，安装中禁用按钮；失败按 `registry-unavailable`/无兼容版本/校验失败等显示可操作原因，不显示复制命令或手写 `dsh plugin add` 指南。
- `installBundle` 返回 `application: 'applied'` 且本次未改写 profile 补丁层时页面刷新状态即可生效（`restartRequired: false`）；返回 `restart-required` 或本次新写入 Headless 托管块时记录 `restartRequired: true` 并由卡片与全局横幅提供一键重启。桌面工作区由主进程向工作区页面注入 `window.heluoDesktop.restartWorkspace()` 受控桥，页面只切到当前工作区页内锚点 `#heluo-restart-host`；主进程仅接受来自已信任工作区 URL 的主框架页内导航，随后终止并重启本地工作区宿主进程。桥不启用 Node 集成、不加载 preload、不暴露任意 IPC；普通浏览器没有桌面桥时仅保留宿主提示，不宣称重启完成。

**Headless 无浏览器 UI 模式与排障逃生开关**。为满足「UI 零困扰」红线（避免第三方「团队工作台」侧栏、顶栏与右栏面板侵入主界面），同时完整保留 Host 侧全部 12 个 `teamflow_*` 模型工具、`/brainstorm`、流水线编排与会话完成汇报，套件的 `src/teamflow-headless.mjs` 通过 profile 级 `cordis.patch.yml` 的受控标记块默认以 Headless 模式挂载 Teamflow：

```yaml
# heluo-teamflow-headless:begin
- id: teamflow-host
  name: dsh-plugin-teamflow
  disabled: !!js "String(process.env.HELUO_TEAMFLOW_UI ?? '').trim() !== '1' && (ctx?.get?.('profileContext')?.startedBundles ?? []).includes('@heluo/forge-engineering-bundle')"
- insert:
    - id: heluo-teamflow-headless
      name: dsh-plugin-teamflow/host
      disabled: !!js "String(process.env.HELUO_TEAMFLOW_UI ?? '').trim() === '1' || !(ctx?.get?.('profileContext')?.startedBundles ?? []).includes('dsh-plugin-teamflow') || !(ctx?.get?.('profileContext')?.startedBundles ?? []).includes('@heluo/forge-engineering-bundle')"
# heluo-teamflow-headless:end
```

- **机制边界**：DSH `dsh-client-modules` 仅对裸包名扫描 `dsh.client`，子路径 `dsh-plugin-teamflow/host` 完整加载后端服务并彻底跳过 `lib/client.js`；补丁改写仅按标记区间原子编辑，逐字保留用户注释、空行、顶部 `---` 文档分隔符与既有条目，遇到非顶层序列 YAML、多文档 YAML 或未闭合标记时 fail-safe 拒绝改写，删空托管块后自动回填 `[]` 以满足 DSH `parsePatchList` 的顶层数组校验。
- **冷启动自守卫与生命周期（P12）**：受管安装/升级成功以及宿主启动延迟对账确认 `dsh-plugin-teamflow` 已安装且启用时幂等写入托管块（不阻塞安装与首启同步主路径）。两条条目均内置 DSH 原生 `!!js` 动态 `disabled` 守卫：当用户停用或卸载 `dsh-plugin-teamflow` 时，`heluo-teamflow-headless` 在**首次冷启动即求值为停用**（不复活已停用插件、不因目录缺失触发 `ModuleNotFoundError`）；当 `@heluo/forge-engineering-bundle` 被停用或摘选而用户保留原生 Teamflow 时，`teamflow-host` 同步恢复为未禁用，避免两行同时失效。启动后的异步对账继续负责清理残留块（状态为 `unknown` 时保持现状不误删）。既有 `scripts/uninstall-devops.mjs` 仅服务于旧单插件 `@heluo/forge-plugin-devops`，不承担研发套件或 Teamflow 的卸载职责。
- **内部排障逃生开关**：显式设置环境变量 `HELUO_TEAMFLOW_UI=1` 启动时，因两条 `!!js` 表达式在冷启动即刻求值，**首次冷启动即直接恢复完整 Teamflow 浏览器 UI**（无需二次重启），后台对账同步跳过写入并清理既有托管块；「企业研发工具」设置页不暴露该开关，保持终端零噪音。

**回执、清理与旧路径**。范围自动安装失败回执可由下一次显式重试覆盖；成功后被用户卸载时，状态仍以宿主实际安装列表为准。既有精确版本路径保留在安装器与构建脚本中：其 tgz 暂存、`companions.json` 校验、同一次 `dsh plugin add`、`.heluo-companion-<sanitize>.json` 回执、版本冲突与回滚规则不变，但当前范围声明不会进入这些分支。精确版本仍须核对交付 tgz 的字节数、sha256、归档内 `package/package.json` 的 `name`/`version` 与声明一致；全部声明可选时缺少 `companions.json` 只警告并跳过，`required: true` 缺席失败 `COMPANION_MANIFEST_MISSING`。精确版本的回执、升级、卸载与 `--maintenance` 策略沿用原交付契约，失败码包括 `COMPANION_DECLARATION_INVALID`、`COMPANION_SOURCE_MISSING`、`COMPANION_MISMATCH`、`COMPANION_MANIFEST_MISSING`、`COMPANION_MANIFEST_INVALID`、`COMPANION_TARBALL_MISSING`、`COMPANION_TARBALL_MISMATCH`、`COMPANION_NOT_BUNDLE`、`COMPANION_VERSION_CONFLICT` 与 `COMPANION_RECEIPT_UNDELIVERED`。

离线与隔离宿主验证覆盖 `tests/companion-manifest.test.mjs`、`tests/build-employee-package.test.mjs`、`tests/init-enterprise-plugin.test.mjs`、`tests/forge-enterprise-host-teamflow-headless.test.mjs`、`packages/forge-engineering-bundle/test/*.test.mjs` 与 `services/forge-desktop/test/shell-workspace.test.mjs`；从企业 npm 源取伴随包（源地址随包交付、由安装器按网络区域写入终端）、兼容 `0.3.x` 的真实第三方 Teamflow 目标宿主装配、双端实机安装与真实重启交互待验。

## 3. 清单、导出与补丁架构

### 3.1 包清单与导出边界

`@heluo/forge-engineering-bundle` 声明为私有插件包（`private: true`、`type: module`），主要分发入口与元数据如下：

| 字段 / 出口 | 值 | 用途 |
|---|---|---|
| `name` | `@heluo/forge-engineering-bundle` | DSH 组合包与 npm workspace 包名 |
| `main` | `./src/index.mjs` | 组合与 Skill / Switch 纯逻辑聚合入口 |
| `dsh.bundle.patch` | `./cordis.patch.yml` | 组合层 `insert:` 定义 |
| `engines.dsh` | 见包清单 | 宿主兼容声明；受管保护另核验实际 DSH 和 pnpm 的锁定版本 |
| `dsh.client` | `{ platform: 'web', immediately: true, inject: ['slots', 'locale'] }` | Web 设置页容器注册入口（`exports['./client'] = './client.js'`） |
| `exports['./teamflow']` | `./src/teamflow.mjs` | Teamflow 伴随包后台一次自动安装、状态查询、设置页安装/重试与宿主路由 |
| `exports['./issue-delivery-skill']` | `./src/issue-delivery-skill.mjs` | DSH Host Skill Provider 插件入口 |
| `exports['./browser-automation-skill']` | `./src/browser-automation-skill.mjs` | 内网浏览器自动化 DSH Host Skill Provider 插件入口 |
| `exports['./skills']` | `./src/skills.mjs` | 条款包加载、预算校验与 Skill 装配工具 |
| `exports['./switches']` | `./src/switches.mjs` | 企业研发五类开关状态与角色预设纯计算 |
| `exports['./locale/*.json']` | `./locale/*.json` | 插件市场及详情页中英双语元数据 |
| `exports['./icon']` | `./icon.svg` | 套件 SVG 图标（逐字节复用官方 `forge-cli-app-icon.svg`） |
| `dependencies` / `bundledDependencies` | `@heluo/forge-plugin-devops`、`@heluo/forge-plugin-gitee` | 源码 `workspace:*`；发布制品携带两个成员，不携带底座或策略内件 |
| 非可选 `peerDependencies` | `@heluo/forge-enterprise-bundle` | 源码 `workspace:*`，发布固定为同一 profile 的精确底座版本；所随带的成员同样钉住该版本 |

### 3.2 `cordis.patch.yml` 插入行

| `cordis:group` | 受门禁保护的子行 |
|---|---|
| `heluo-engineering-gate` | `heluo-engineering-ui`、`heluo-issue-delivery-skill`、`heluo-browser-automation-skill` |
| `heluo-devops-gate` | `forge-devops` |
| `heluo-gitee-gate` | `heluo-gitee` |

每组同时要求 `forgeEnterpriseBase` 和 `forgeEnterpriseBase@<version>`；条件不满足时不装入子行。发布构建同步写入组门和清单 peer。公开中性套件匹配公开底座；员工包内套件保持中性配置，但匹配该交付的私版底座精确版本。无需手工叠加补丁。

## 4. 客户端设置界面与独立凭证归位

### 4.1 研发工具设置容器（`client.js`）

`packages/forge-engineering-bundle/client.js` 以单一浏览器 IIFE 模块（`id: '@heluo/forge-engineering-bundle'`，`__ModuleLoader__.load`）向宿主注册：

1. `settings.section`：
   - `id: 'forge-engineering'`、`order: 30`、`label: () => t('section.label')`（导航「企业研发工具」 / `Enterprise Engineering`）；
   - `children: { 'heluo.engineering.tab': { kind: 'list', scope: 'root' } }`。
2. `settings.section.icon`：匹配 `id: 'forge-engineering'` 的 SVG 终端锐角标识。
3. 页首说明：只有标题与一句「调整本机研发平台与代码托管工具的执行路径、超时时间与访问凭据」，不设步进引导条，也不复述各工具的就绪状态；未安装任何研发子插件或子槽位为空时，容器内呈现明确占位引导而非静默空白。
4. Teamflow 卡片与全局横幅：卡片通过 `./teamflow` 注册的同源接口读取实际安装状态，提供安装、重试及在宿主要求时的重启操作；`shell.overlay` 全局横幅与其共享状态，在后台自动安装进行中保持静默，仅在失败或需要重启时提示；不展示复制安装命令的指引，不在页面自行推断安装成功。

### 4.2 工具面板与访问凭证

DevOps（`DEVOPS_API_KEY`）与 Gitee（`GITEE_TOKEN`）不再向「企业账号」注槽，而是将各自凭据条目组件（`DevopsCredentialItem`、`GiteeCredentialItem`）直接渲染在对应的 `DevopsSection` 与 `GiteeSection` 底部区域：

- 两个面板都经底座 IAM 的 `/api/forge-iam/ext-credentials` 管理相应账号的加密托管凭据，保留清除恢复、归属校验和 Gitee 明文风险告警，不重设企业账号页。
- 只有套件容器可选：底座加单装工具时，面板使用自己的独立设置分区。托管路由的可达性、本机 CLI 配置与业务授权分别判断；不以面板可见、旧 CLI 登录或已有 Key 替代当前人员／动作要求。

## 5. 按需研发 Skill 与条款开关

- **Skill 资源与分发**：`skills/issue-delivery/` 包含主正文 `SKILL.md` 与按需参考手册 `references/handoff.md`、`references/evidence.md`；由 `src/issue-delivery-skill.mjs` 注册为 provider `enterprise-clauses` / skill `enterprise-issue-delivery`。企业内仅经 `issue-delivery` 对接 Teamflow，不新增绕过该流程的通用 Teamflow 触发 Skill。
- **调用边界与 Headless 交接契约**：`invocation.modelInvocable = true`、`invocation.userInvocable = true`，模型可在指令显式点名本技能时按需加载，交接执行前仍需用户确认；`list()` 只暴露轻量摘要与定位信息，`get()` 按需读取正文与目录引用。在 Headless 无浏览器 UI 模式下，由于输入框旁选团队按钮已关闭，正文与 `references/handoff.md` 明确要求调用 `teamflow_start` 时显式传入 `teamId: 'dev'`（用户明确指定目标仓库 `teams.json` 其他合法团队 ID 时透传），遇 `no-team` 不引导用户点击不存在的 UI 按钮，并经原生 `teamflow_triage` / `teamflow_start` / `teamflow_status` / `teamflow_backlog` / `teamflow_resume` / `teamflow_cancel` / `teamflow_merge` 在对话内闭环。宿主的技能目录只决定可见性、不拦任何工具：`teamflow_start` 的授权仍由用户与 `heluo-policy` 决定，隐藏说明书既拦不住起 run，又让模型看不到「该走技能、不手动执行」的提示。
- **开关与条款模型**：`src/skills.mjs` 负责规范条款加载与冲突显式暴露；`src/switches.mjs` 以 fail-closed 方式计算 `read` / `research-write` / `ai-publish` / `human-review` / `observe` 五类开关及角色收窄矩阵（角色 preset 仅收紧权限，绝不放大已批准范围）。
- **内网浏览器自动化 Skill**：`skills/browser-automation/SKILL.md` 与 `references/windows.md`、`references/macos.md`、`references/linux.md` 由 `src/browser-automation-skill.mjs` 注册为 provider `enterprise-browser-automation` / skill `enterprise-browser-automation`（`bundled`、`rank: 600`，模型与用户均可触发）。正文先定位 `DSH_PRIMARY_RUNTIME` 提供的 Node 与 pnpm，按当前操作系统只读对应平台预设；检查 `pnpm config get registry`（为空或公网默认源时停下并引导用户设置企业源，不索要令牌），只读探测后用精确版本从企业源安装 `playwright-core`（`--ignore-scripts`，不安装完整 `playwright`、不下载浏览器），再以系统 Edge/Chrome（Linux 可为 Chromium）冒烟并留证。需要登录态时用专用 `launchPersistentContext`，不复用用户日常浏览器 profile 或 Cookie。该技能只走 `playwright-core` + 系统浏览器一条链，Puppeteer 与 Chrome DevTools 不在范围内。**边界**：离线只验证注册契约与文本；真实内网 npm 源、Windows 10 / macOS / Linux 目标环境、EDR/AppLocker 与页面自动化仍待实测。

## 6. 图标、双语简介与插件市场呈现

为确保插件在 DSH「插件管理 / 市场详情页」呈现准确、简洁且具辨识度的信息，本套件随包携带以下静态资产：

- `icon.svg`：逐字节复制自 [赛博苍螭 cli App Icon](<../../assets/branding/cyber-long/components/forge-cli-app-icon.svg>)，与 `@heluo/forge-enterprise-bundle` 主标形成视觉区分；
- `locale/zh.json` 与 `locale/en.json`：定义 `meta.title`、`meta.description` 与 `meta.detail`（指向 `./docs/DETAIL.zh.md` 与 `./docs/DETAIL.md`）；
- `docs/DETAIL.zh.md` 与 `docs/DETAIL.md`：面向终端研发人员，介绍 DevOps、Gitee、Issue 交付 Skill 与内网浏览器自动化 Skill，以及同一 profile 的企业底座前置条件与启用步骤。

## 7. 验证基线与未覆盖事项

- **包结构与闭环门禁**：由 `pnpm check:repo`、`pnpm check:tarballs`、`node scripts/check-skills.mjs`、`tests/plugin-patch-layers.test.mjs`、`tests/ui-contract.test.mjs` 及 `packages/forge-engineering-bundle/test/*.test.mjs` 执行离线覆盖；伴随包的范围声明、首次安装解析与失败状态由 `tests/companion-manifest.test.mjs`、`tests/build-employee-package.test.mjs`、`tests/init-enterprise-plugin.test.mjs` 覆盖，Headless 补丁块管理、`HELUO_TEAMFLOW_UI=1` 逃生开关、设置页状态机/路由/交互与 `issue-delivery` 显式 `teamId: 'dev'` 契约由套件测试覆盖，桌面重启桥由 `services/forge-desktop/test/shell-workspace.test.mjs` 覆盖，均离线运行；
- **隔离 Host 装配验证**：锁定 DSH 的[Host 回归](../../../tests/forge-enterprise-host.test.mjs)核对无匹配底座时无下游行或 Client、就绪时单策略且套件与单装不重复挂载、必要服务撤出后卸载；配置 dump 不单独算挂载。
- **未联调外部项**：兼容 `0.3.x` 的 Teamflow 目标宿主 Headless 实测、真实企业 DevOps CLI、Gitee 内网 `gh` CLI、企业 OS 凭据库联动及双端桌面 GUI 交互流程仍待外部环境实机联调。
- **内网浏览器自动化 Skill**：`packages/forge-engineering-bundle/test/browser-automation-skill.test.mjs` 覆盖 provider 注册、摘要无正文、`get()` 按 candidate 与 name 取正文、幂等卸载、无 skills 服务安静跳过与直接注册回退、资源文本必需项与三平台预设；`node scripts/check-skills.mjs` 校验 frontmatter 与内部链接。**未验**：Windows 10、macOS、Linux 目标环境的 npm registry 可达与认证、Edge/Chrome/Chromium 存在与版本兼容、平台 shell 与安全策略（`pwsh` 与 EDR/AppLocker、macOS Gatekeeper、Linux 系统库/显示/沙箱）、真实页面与登录态自动化。

## 实现与验证记录

**实现边界**：`forge-engineering` 研发容器、`heluo.engineering.tab`、按需 `issue-delivery` Skill（含 Headless 显式 `teamId: 'dev'` 与对话态工具闭环）与内网浏览器自动化 Skill、DevOps、Gitee 与五类开关；底座拥有共享策略，套件不复制身份或策略。伴随包（Teamflow）由 `heluo.companions` 声明：当前范围版本在研发套件首次受管安装时离线登记 `pending`，由宿主启动后后台异步完成一次受管安装并经 `src/teamflow-headless.mjs` 维护 `<profile>/cordis.patch.yml` 的 Headless 无浏览器 UI 托管块（支持 `HELUO_TEAMFLOW_UI=1` 排障恢复完整 UI），由设置页与全局横幅提供状态、重试与重启；精确版本仍沿用交付 tgz 与同事务安装。

**验证结果与限制**：以 §7 的离线守卫及原生 Host 探针为根据；不能据此判断目标端 GUI 或研发服务端可用。

## 准入核对要点

**设计与接入边界**：套件只依赖同一 profile 已选择且实际挂载的匹配底座；受管安装只选择套件或对应单装之一，不禁用官方行。

**CLI 工具链**：套件运行所需的 `@cli-tools/iam`、`@cli-tools/dop`、`@cli-tools/gh` 由员工包安装器在安装/更新套件时准备，坚持单版本、单路径：先看显式环境变量与 PATH，只有归属可确认（包内真实路径、包装脚本引用或 `--version` 企业标记）且版本不低于已取证下限的入口才复用；识别为 npm 全局安装且落后时原地更新，非 npm 全局的旧版只告警。身份未确认的同名外部工具（如 GitHub CLI `gh`）不按就绪复用，也不在 profile 另装副本；入口不可启动同样告警并请用户修复。只有缺失的工具才以 `dsh plugin add --allow-build` 装入目标 profile（每次取 registry 最新版）；PATH 后来出现时移除安装器装过的 profile 副本，移除失败记 `degraded`。保留同版原生安装（`preserved-native`）或已卸载状态时不接管工具链。不写入套件 `dependencies`/`bundledDependencies`，不进入 `dsh.profile.bundles`。运行期按「显式配置 > PATH > profile `node_modules/.bin`」定位入口；工具链缺失、身份未确认或安装失败只降级为工具不可用，不阻断套件安装。受管离线包操作隔离用户 `.npmrc` 与冲突环境变量：profile 没有 registry 依赖时使用空配置与哑源；已有工具链等 registry 依赖时，临时配置只保留默认与 scoped registry 行（不写令牌、代理等），并继续以 `offline=true` 禁止联网；缓存缺失或源不匹配时以 `PROFILE_OFFLINE_META_MISSING` 报告缺失依赖与源。契约见[研发套件 CLI 工具链契约](../../contracts/engineering-cli-toolchain.md)。

**准入关注点**：双端、真实 DevOps/Gitee CLI 与企业 OSS 凭据库、`ai-publish`/`human-review` 业务行、角色 preset 粒度。

**浏览器自动化准入关注点**：Windows 10/11 x64、macOS、Linux 目标环境，企业 npm 源可达与认证，系统 Edge/Chrome（Linux 可为 Chromium）可启动，平台 shell 与进程权限；真实内网实测前只把注册契约与引导文本视为已交付，不把浏览器自动化写成已可用能力。
