# Forge 企业底座与 IAM 内置实施方案

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-PLAN-035 |
| 文档名称 | Forge 企业底座与 IAM 内置实施方案 |
| 版本 | V0.2.0 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 负责 | 项目负责人（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 确认人 | 项目负责人 |
| 确认日期 | 2026-12-04 |
| 确认事项 | 企业包是其他 Forge 插件包的无条件单向依赖；先形成 Markdown 方案，再执行 |
| 适用范围 | HeLuoForge 插件制品、企业 profile、员工安装器和小原办公壳；不修改官方 DSH |
| 最后更新 | 2026-12-04 |
| 门禁 | 依赖、挂载、升级保护和回滚分别取证；真实企业登录与目标终端验收不以模拟结果替代 |

> **实施步骤：** 按任务写失败用例、实现、复测并提交。完成后做独立整体验审。每个 `[ ]` 都对应可核对的交付。

**目标：** 在同一 profile 内先装配一份企业底座，再按需装配其他 Forge 插件。IAM 随企业版预置，不要求用户独立安装，不取得官方 DSH 内置身份。

**技术：** Node.js 24、pnpm 11、现有 npm tarball、Cordis Host 服务与补丁层、现有员工包初始化和桌面壳。使用 `node:test`、真实锁定 DSH 的隔离 profile 探针及 `pnpm check`。

**编制依据：** 2026-12-04 核对主线 `a44b9b34`、[PR #647](https://github.com/hrygo/heluo-forge/pull/647) 的 `dcef2d0d` 与[锁机制评审更正](https://github.com/hrygo/heluo-forge/pull/647#issuecomment-7398367644)。保留 [PR #646](https://github.com/hrygo/heluo-forge/pull/646) 交付和 [PR #652](https://github.com/hrygo/heluo-forge/pull/652) 壳内登录。DSH 本机与交付锁定版为 `0.2.2-rc.5`；上游[清单字段](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/util/package-manifest/src/types.ts#L70-L84)、[profile 层序](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/boot/app-boot/src/profile-context.ts#L57-L85)与[整包保护判定](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/boot/plugin-manager/src/index.ts#L1270-L1309)已查源码。旧 PR 的宿主探针及告警回归仅是基线证据，不算本分支通过。

**关联文档：** [总体架构](../architecture/platform-architecture.md)、[底座设计](../design/plugins/forge-enterprise.md)、[研发套件设计](../design/plugins/forge-engineering.md)、[交付规范](../architecture/public-enterprise-bundle.md)。

## 1. 技术方案与范围

| 对象 | 约束 |
|---|---|
| 底座 `forge-enterprise` | 唯一企业根安装单元。独占官方入口替换、IAM、凭据、共享政策、品牌和压缩默认值；不能依赖、拷贝、安装或开启任何下游。 |
| 底座内件 | `forge-iam`、`forge-credentials-keychain`、`forge-policy`、`forge-brand` 在制品内，不作为独立 `dsh.bundle` 或发布入口。保留内部构建单元、现有 Client 模块标识、Host 行 ID、CLI 和存储路径；不为这四个内件补循环 peer。内部清单是底座实现闭包，不是企业扩展的装配依赖关系。 |
| 必选下游 | `forge-engineering`、`forge-devops`、`forge-gitee`、`forge-devops-workbench`、`forge-skills-manager`、`forge-experts` 均声明非可选的底座 peer，且挂载依赖底座 Host 服务。可选的是业务包是否安装或启用，不是它对底座的依赖。新增 Forge bundle 未分类即拒绝验包。 |
| 研发套件 | 兼容 `--engineering`，继续随带 DOP、Gitee 与研发布局、Skill。套件与单装版不复制策略；受管安装拒绝同时选中套件和它的单装成员，非受管混选不承诺装配顺序或并行支持。 |
| 市场历史包 | `forge-market` 不进企业制品与索引。仍保留原历史夹具；再次纳入交付须先满足下游门禁。 |

```mermaid
flowchart LR
  A[企业初始化或桌面首启] --> B[校验并选择 forge-enterprise]
  B --> C[底座发布 forgeEnterpriseBase]
  D[独立 Forge 扩展] -->|非可选 peer + 同 profile 服务注入| C
  D -->|每次业务动作| E[IAM 会话、共享策略、服务端权限]
```

### 1.1 三层门禁

1. **制品依赖。** 源清单使用 `peerDependencies["@heluo/forge-enterprise-bundle"] = "workspace:*"`，发布打包改成底座的明确发布版本。底座在消费 profile 根提供；不进下游 `dependencies`、`optionalDependencies`、`bundledDependencies` 或嵌套 tarball。不得将 `optional: true` 加到这个 peer。DSH 原生安装不以 npm peer 自动选择 bundle。装包成功不足以证明运行可用。
2. **装配依赖。** 目标 profile 有且仅有一份须匹配的底座，必要 Host 服务完成装配且同 profile 有底座包和选择记录时，底座发布 `forgeEnterpriseBase`。值只描述 `{ contractVersion: 1, packageName, version, profile }`，不放会话、密钥或 `protection` 的授权推断。生命周期随持有者和必要服务撤销。下游补丁在 `cordis:group` 依赖门内放置原有 Host、Client、Skill 行；用实际 Host 探针检查等待状态、行不提前公开、热卸载和正向首次启用。底座存在和 O3 行的有效禁用需要分别验证。
3. **业务授权。** 各工具保留自身 IAM、policy、目标凭据与必要审计，新增门禁只收紧。DOP `change list @me` 的会话在解析凭据前、实际启动前和接收结果时仍匹配。不能把这个本地核验写成 DOP 与 IAM 标识已联调，更不能切回公网或 Key-only。未登录仍可见企业登录入口，不用 IAM 接管 DSH 壳的启动准入。

### 1.2 受管安装与兼容范围

- `heluo-desktop` 通过现有首启和嵌入 CLI 入口安装底座；员工 Web 对指定 profile 执行同一安装契约。原生 Desktop 的 `desktop` 不等同于 Forge profile。继续遵守[官方宿主边界](../architecture/public-enterprise-bundle.md#42-官方宿主与企业插件的低成本集成)：不改官方载荷、签名、安装锚点或全局补丁，不承诺原生 Desktop CLI 支持本机未验证的操作。
- **受管底座**的普通员工入口不提供停用、卸载与替换。应用保护由 `forge-enterprise` 专有 Host 行登记，仅对有受管安装记录的目标 profile 应用；名单只含底座明确的插入行及其负责禁用的七条官方 O3 行，不从下游推导。`forgeManagedProtection` 单独报告生效、不可用与未核验原因，失败不关闭整个管理器，不把未保护标为受管正常。版本以实际 DSH 和 pnpm 与制品记录的双锁定版本比对，不从 `engines.dsh` 下限推断。替换保护不可用时，不撤销已核验的原生行保护，也不报告完整保护。锁不构成抵御同权进程的安全边界。长期只在上游提供受管注册接口后替换该适配，不向上游提交或修改。
- 原生停用与卸载由锁定版管理器已验证的 `management-required` 行为约束；换包是另一条路径。在受管安装器设置受控替换检查，只保护底座，兼容现有 pnpm hook 链和管理员停宿主后的维护入口。按实际状态验证重启和重载；不以写入 hook 或 Set 成功替代拒绝实测。
- 迁移保留旧 profile 的用户补丁、会话、凭据数据库和原应用数据。已有企业＋套件按同一交付组合升级；只有企业时不新增套件。缺底座、旧套件、DOP/Gitee 旧 `name` 守卫覆盖、同版本不同内容和重复选中走可诊断拒绝或受管维护，不悄悄改用户文件。正式升级需有可验证的旧组合恢复材料；变更失败恢复经过校验的旧组合，否则保留可恢复现场、拒绝发布受管就绪状态。正常业务关闭开关不回写 O3 入门配置。

## 2. 实施任务

全局约束：[需求基线](../requirements/requirements-baseline.md#2-范围边界唯一真源)、[DSH 插件高阶规范](../engineering/dsh-plugin-conventions.md)、[工程约定](../engineering/development-conventions.md)。避免跨包源码 import；发布物不携带 `workspace:`；测试不读取真实企业配置，不触碰当前品牌工作树。工作区代码采用主线基点隔离；当前 PR 不是直接合并或重写的目标。

### Task 1: 建立只向底座的制品依赖合同

**文件：** `scripts/lib/bundle-rules.mjs`、`scripts/build-enterprise-bundle.mjs`、`scripts/verify-enterprise-bundle.mjs`、六个下游清单、`pnpm-lock.yaml`、`tests/forge-enterprise-dependencies.test.mjs`；更新现有包装测试的真实目标断言。

**接口：** 唯一名称与分类定义供仓库和归档验包复用。源码 peer 精确为 `workspace:*`；运行制品 peer 是同批底座版本，例如 `0.1.0`。制品不把底座当 `bundledDependencies`。企业根 `forgeEnterprise` 发布元数据含 `contractVersion: 1` 、`verifiedDsh` 与 `verifiedPnpm`，分别从锁定版本文件和根工程包管理器声明提取；旧包无此字段不算已核验锁版本。`buildBundle()` 保持返回结构和目前的中性工程资产入口。

- [x] RED：加入真实仓库/打包断言，发现缺少 peer、重复带底座、内件可独立构建、底座反向引入扩展、未分类发布层、可选 peer。核对 `node --test tests/forge-enterprise-dependencies.test.mjs` 在主线失败。
- [x] GREEN：补非可选 peer、一处分类、源码和真实 tarball 校验，打包时写入明确版本。撤销工程/DOP/Gitee 的 `forge-policy` 依赖和回退行随 Task 2 一起验收，不能把 base 带进闭包。冻结安装、`pnpm check:repo` 和真实包体测试通过后提交。

### Task 2: 统一 Host 底座门禁及 DOP 身份约束

**文件：** `packages/forge-enterprise-bundle/src/index.mjs`、`packages/forge-enterprise-bundle/src/base.mjs`、底座与六个下游补丁、DOP 现有调用链与测试、`tests/plugin-patch-layers.test.mjs`、[原生 Host 探针](../../tests/forge-enterprise-host.test.mjs)、各包装配测试。

**接口：** `forgeEnterpriseBase` 是 Host Cordis 生命周期服务，挂载依赖 `profileContext`、`iam`、`policy` 和企业凭据提供方；值仅含上文 4 项。复用 `heluo-iam`、`heluo-policy` 和既有子行 ID。`requireEmployeeSession`/`assertEmployeeSession` 或实际等价接口收敛在 DOP 的 `employee-session.mjs`，不向 Agent 暴露身份凭据。

- [x] RED：断言六个下游无底座不产生能力行；只安装未选择、错 profile、核心成员停用、重复套件选择不算就绪。写 DOP 当前 IAM 用户改变后不执行、不交付旧响应，以及正版会话正常请求的测试。
- [x] GREEN：发布和撤销底座服务；全量下游改吃同一个门禁；移除 DOP/Gitee/工程套件里的共享政策复制，保留设置、Skill、配置行和独立能力开关。可选插件未安装不影响底座。带单个业务包或套件的真正 DSH 启动应观察到 `policy` 唯一且授权状态区分清楚。执行 `node --test tests/plugin-patch-layers.test.mjs packages/forge-enterprise-bundle/test/*.test.mjs packages/forge-plugin-devops/test/{flow,read,tools}.test.mjs` 与锁定宿主探针。

### Task 3: 交付、锁定版管理保护和回退

**文件：** `packages/forge-enterprise-bundle/src/managed-plugins.mjs`（及必要的包管理适配）、企业补丁、`scripts/init-enterprise-plugin.mjs`、员工/桌面首启和相关夹具、`tests/init-enterprise-plugin.test.mjs`、Host 探针。**不**把注册和探测放进通用 `forge-policy`。

**接口：** 从现有安装证据识别受管 profile，`forgeManagedProtection` 单独报告 `active | unavailable | unverified`。底座版本/选中检查与已安装文件摘要分开输出；`--engineering`、版本对齐和证据原样兼容。授权维护在停宿主且目标验证后执行，失败仍给精确的已回退或未确认结论。

- [x] RED：先测试未核验运行版、登记无法完成、个人 profile、可选首次启用、底座行停用/整包停用/卸载/替换、既有 pnpm hook 与升级失败恢复；不改政策告警原有断言。避免通过 `plugin-manager` 的覆写行或测试 mock 误判生效。
- [x] GREEN：安装器验证实际有效底座和 O3 行，失败不写成功凭证。只对独立受管生命周期注册基础名单，恢复不依赖强行关掉所有插件管理。按主线 installer 流程处理升级与回退，验证受管升级与企业包单装路径都存在。跑 installer、桌面首启、政策和真实 DSH 探针。

### Task 4: 终态文档、组合验证和独立审查

**文件：** [总体架构](../architecture/platform-architecture.md)、[底座设计](../design/plugins/forge-enterprise.md)、[研发套件设计](../design/plugins/forge-engineering.md)、相关包说明和[研发工具契约](../contracts/engineering-tools.md)。同步受影响的旧「裸宿主单装」文案；不复制范围或发版状态。

- [x] 在架构 ADR 写入单向依赖、安装与授权边界。模块正文改为终态，保留历史验证边界。补充安装、修复与回退判据。
- [x] 完成 `pnpm install --frozen-lockfile --ignore-scripts --prefer-offline`、`DSH_BIN="$(command -v dsh)" pnpm check` 与 `git diff --check`。启用锁定宿主用例，模拟环境不代替真实 IAM 与研发账户联调。
- [x] 完成对分支和安装回退路径的独立审查，修复重要发现后复跑影响测试。初版在隔离任务分支形成，未修改当时的 PR #647；后续整合见 §6。推送前验证提交 Attestation。

## 3. 审查与验收重点

| 输入或故障 | 必须观察的结果 |
|---|---|
| 下游先装、私有制品缺失、版本不匹配 | 不导入下游行，不注册工具或 Client；管理员可以安装/修复正确底座。单独安装历史 Market 不视为受支持。 |
| 配置重载、底座服务撤下或重复套件来源 | 不保留陈旧授权结果，不重复策略、工具、设置页；个人插件管理不随之失效。 |
| 正常退出登录、IAM 上游故障、DOP 调用中换人 | 登录入口仍然存在；受保护业务动作拒绝，无匿名、公网或仅 Key 回落；不把收到的结果交给新会话。 |
| 底座损坏/用户保护未验证；工程套件装入但暂未选 | 保护异常可诊断；工程可首次启用且可关闭；直接桌面/员工受支持路径不打开无底座企业工作态。 |
| 升级失败或存量组件来源不明 | 无错误成功标志、保留用户资料、可恢复旧组合；未完成外部核验有清楚的证据边界。 |

真实企业 IAM 登录、续期、撤销和真实 DOP/Gitee 身份映射，由对应目标环境验收；目标端权限、系统级不可改和真实装机不能由本机证据替代。


## 4. 实施中收敛的验证口径

- 研发套件和独立层共用组与子行 ID；套件成员的 Host 和 Client 由套件补丁解析自己的包内文件。独立审查在锁定版宿主复现「版本不同的同名直装包即使未选中也遮蔽套件成员」，回归对照实际 DOP 版本和两个 Client 的安装来源。受管交付仍拒绝同时选中套件与其独立成员，不依赖装配顺序。
- 员工包可选研发套件保持中性配置，但版本和底座 peer 随同一私版底座；Skill Manager 私版可以单独计版本，通过 `--enterprise-version` 固定目标底座。纯中性的独立扩展可用打包入口的 `--version` 与底座配对。
- 受管原生管理保护覆盖底座行和有效配置中已停用的 O3 行；阻止安装底座内件作为独立扩展，不限制普通可选扩展。保护与安装取证不替代实际挂载、企业身份或业务授权。
- 已有隔离证据：底座缺失／未选／错版／IAM 撤下、重复组合、错误成员来源及受管原生操作；实际 `sdk` / `web` 制品安装、升级、回退各自核对用户数据与组装；技能管理器单独测 IAM 撤下后的路由消失，不把合成 Nacos 当作企业联调。

- 裁决：桌面受管启动须验证真实底座，而不只验证回执后等待 DSH URL。采用壳随包的 `--patch` 硬依赖官方监听与 URL 行，不改官方宿主，不加 HTTP/IPC 接口；真实锁定宿主复现没有补丁时停用 IAM 仍发布 URL，加补丁后明确拒绝，未登录但已挂载则正常出现 URL。普通 Web 仍是官方壳，不以此方案拦截整个 Web；未就绪时不装配 Forge 下游。这与首启安装核验、持续运行授权是不同层。

- 独立复核推动了真实归档缺失成员校验、目标宿主实际 pnpm 验证、历史 `name` 守卫拒绝与恢复、IAM 退出/处置立即撤销身份。DOP 新请求或未交付结果随会话失效；已交付到浏览器或已插入草稿的文本不作为可撤回对象。未登录的新请求在界面给出企业账号入口提示。
- 2026-12-04 锁定宿主隔离验收：真实 v1 首装、同组合复用、两类失败回退（历史作用域守卫和写后核验故障），均保留原覆盖和安装证据；升级后已停用套件不被打开。验证只使用非生产归档、合成状态和隔离数据目录。受管替换依赖原归档，未宣称崩溃原子回退或凭据事务回滚。

## 5. 本地交付验收（2026-12-04）

| 证据 | 结果与边界 |
|---|---|
| `pnpm install --frozen-lockfile --ignore-scripts --prefer-offline` | 14 个工作区项目的冻结依赖核对通过，约 0.35 秒。 |
| `DSH_BIN="$(command -v dsh)" pnpm check` | 本机 Node `24.21.0`、pnpm `11.28.5`、DSH `0.2.2-rc.5`。静态检查通过；6,853 条中 6,851 通过，0 失败，2 条 Windows 专用用例跳过；约 85 秒。 |
| [真实 Host 回归](../../tests/forge-enterprise-host.test.mjs) 与 [SDK / Web 装配演练](../../tests/bundle-install-rehearsal.test.mjs) | 分别 13/13、4/4（后者 2 条真实 profile 演练和 2 条探针判据）。在隔离目录运行真实归档与锁定 CLI；核对门禁、O3 原生操作拒绝、可选启停、桌面 URL 许可、安装与旧版本回退。 |
| 独立复核与反向验证 | 未修改时可复现下游错误挂载或错误来源、无底座仍产生桌面 URL、缺包验签假通过、未确认 pnpm 被接受及退出中身份仍可读。修复后定向回归与全库检查通过。 |
| 待目标环境验收 | 企业 IAM/MFA 登录、续期和撤销、DOP/Gitee 凭据对应真实平台账号与权限，以及 macOS/Windows/Linux（含麒麟）员工安装包首启、升级与回退。不假定签名应用包目录可追加旧归档，部署维护需保留原签名包与可核验的外部交付材料。 |

## 6. PR #647 整合（2026-12-04）

项目负责人要求先拉取原 PR、解决冲突再提交。以远端 `cf1b83df` 为整合基点，保留原 PR 已验签的五笔提交，在其上整合隔离候选 `fbf465c3`。重复实现采用本方案的单底座契约：保护由底座登记、可选套件仍能启停、IAM 保留当前会话校验。原 PR 独有的 Linux x64 锁定宿主门禁、市场安装引导、已保存策略审计覆盖等按现有契约保留；安装与发布不引入对官方宿主源码、保护规则或生产环境的变更。

## 7. 合并后的安装与桌面修复

**基线：** [PR #647 的合并树](https://github.com/hrygo/heluo-forge/commit/a13fe70a119cf47b8e84436281e769ad34bd5494)。范围为审查确认的六项缺陷和归档覆盖缺口；不改变企业底座的独占/单向依赖、锁定宿主及 pnpm、旧归档回退判据、原生插件管理保护或现有 IAM 会话门禁。

| 任务与文件 | 预期行为 | 反向与正向取证 |
|---|---|---|
| 安装事务：[员工安装器](../../scripts/init-enterprise-plugin.mjs) | 同版无写入复用按新交付摘要、安装回执与当前树判定，不要求原解压地址仍存在；修改包的维护仍核验原归档。Discovery 或只读预检失败可重试；已发起凭据写入且状态不明仍保留锁。 | [安装器用例](../../tests/init-enterprise-plugin.test.mjs)覆盖同制品异路径、旧归档缺失、写前 DNS 失败可重试、写入中断留锁；在基线确认新期望失败。 |
| 套件生命周期：[员工安装器](../../scripts/init-enterprise-plugin.mjs)、[桌面首启](../../services/forge-desktop/src/first-run.mjs) | 底座启动证据不依赖原生安装的可选套件回执，但仍核验已选套件的精确 peer、组门与真实包内成员。无依赖、选择、目录的旧套件回执只作历史证据；桌面自动附带套件时保留已卸载状态，显式管理员安装可用新回执替换历史证据，失败恢复原回执。 | [锁定 Host 回归](../../tests/forge-enterprise-host.test.mjs)经原生 `plugin add/remove` 验证桌面复检和旧回执遗留；保留错版、重复装配和真实缺失的拒绝断言。 |
| 复检和停止：[桌面首启](../../services/forge-desktop/src/first-run.mjs)、[运行时](../../services/forge-desktop/src/runtime.mjs)、[进程执行器](../../services/forge-desktop/src/process.mjs) | 用新版壳随 ASAR 打包的同源核验器；历史交付走有效配置/O3 检查，不需旧安装器导出新接口。首启记录后续可启动仍与实际挂载分开。停止时取消预检、禁止下一步执行并等待已开始的子进程退出。 | [首启用例](../../services/forge-desktop/test/first-run.test.mjs)和[运行时用例](../../services/forge-desktop/test/runtime.test.mjs)覆盖旧安装器、历史门禁拒绝、排队取消及在途退出。 |
| Windows 更新：[更新器](../../services/forge-desktop/src/updater.mjs)、[窗口装配](../../services/forge-desktop/src/shell.mjs) | 员工交付保留检查、下载和查看安装包。不在无法证明跨版本保留回退材料、且安装助手不具备工作台就绪证明时启动 NSIS 或 ZIP 原位替换；转管理员维护，强制更新也不越过此限制。配套变更不提供无人值守升级。 | [更新器用例](../../services/forge-desktop/test/updater.test.mjs)验证两类 Windows 安装包路径均不停止工作台、不产生安装交接；macOS/Linux 既有行为不变。 |
| 制品：[桌面构建](../../scripts/build-desktop-installer.mjs)、[归档核验](../../scripts/lib/desktop-archive.mjs) | 实际 ASAR 必须包含与源码一致的工作台门禁补丁和核验器；旧员工包仍可使用其自身初始安装脚本。归档比对和真实 Electron 内嵌 CLI 冒烟分别取证。 | [归档用例](../../tests/desktop-archive.test.mjs)覆盖缺件、重定向与字节不一致；按可用载荷运行打包入口，不将夹具称为已签名实机验收。 |

集成复核把两条相邻路径纳入验收：交付摘要变化触发重跑且随包提供匹配套件时，若不需写包，原生已装套件可保留但不得获得受管回执；一旦写包，连同不在写入计划的旧包一起核对原归档和回退证据，不能只核对实际重装的成员。

本机验证使用 Node `24.21.0`、pnpm `11.28.5`、DSH `0.2.2-rc.5`。隔离 macOS arm64 `--dir` 构建的实际 `app.asar` 由 afterPack 核对两条门禁资源，并用内嵌 Electron 的 Node 模式导入核验器、读取补丁；真实 Host 的合成包用例另验证原生套件生命周期。该构建不含员工私包、未使用正式签名，不代表正式安装包或企业认证已验。

**完成判据：** 每项有基线失败及修复后通过证据；运行项目全量 `pnpm check`、锁定 Host/SDK 交付探针、`git diff --check` 和敏感扫描验签。保留 Windows 实际安装回退、目标签名包及真实企业访问的明确待验证边界。同仓修复 PR 须通过正式保护与审查；不改保护、不触发发版。
