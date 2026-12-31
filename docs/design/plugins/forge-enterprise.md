# 企业账号与模型组合包详细设计

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-DESIGN-004 |
| 文档名称 | 企业账号与模型组合包详细设计 |
| 版本 | V1.21.0 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | DSH 平台组（代拟） |
| 负责 | 平台组（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-20 |
| 门禁 | G2 |
| 模块状态 | 可用（唯一企业底座；提供共享内件、版本化装配门和受管保护。已在锁定 DSH 隔离 Host 验证挂载和原生管理；真实企业系统与目标终端待验） |

> 编制依据：2026-10-20 依据 DSH 组合层公开语义核验——补丁层叠加在包入口列表之上；`insert` 追加行，带 `id` 的补丁覆盖既有行且 `config` 整体替换、不深合并；`group: true` 配 `name: cordis:group` 使 `config` 成为可再插入的嵌套列表；`cordis:include` 载入外部 YAML 或 JSON 入口列表；`disabled` 接受布尔、null 或按挂载时机求值的 `!!js` 表达式；`!!js` 仅在 `config` 内按插件上下文求值；`isolate` 按服务名划分实例域。2026-10-21 用户确认采用 O3「企业 IAM 独占登录」，官方登录在企业内网不可用；本包据此默认禁用官方账号、官方模型、官方 API Key 与官方账户 UI 行。**未核验**：`engines` 版本断言在挂载期的具体报错形态、`fiberPhase` 的取值集合、禁用官方行后 shell/onboarding 是否完整。
>
> 关联文档：[总体架构](../../architecture/platform-architecture.md)、[设计索引](../README.md)、[企业研发工具套件](forge-engineering.md)、[IAM 接入](forge-iam.md)、[策略与审计](forge-policy.md)、[双模式凭据](../credential-modes.md)、[设置菜单统一与 Token 收敛](../enterprise-menu-and-token-unification.md)。

## 1. 结论

`@heluo/forge-enterprise-bundle`（**企业账号与模型**）作为面向全体企业员工的通用底座组合包，只回答一个问题：企业登录、凭证安全存储与模型访问由哪些基础能力、在什么前提下一起出现。

它是唯一企业根安装单元，随制品携带 `@heluo/forge-core-credentials-keychain`、`@heluo/forge-core-policy`、`@heluo/forge-core-iam` 与 `@heluo/forge-core-brand`。四个内件保留源码构建单元、既有 Host 行、Client 模块及 CLI 出口，不作为独立可安装 bundle。IAM 内置于 Forge 企业发行：员工不单装 IAM，官方 DSH 不增加内置插件、不改核心或官方载荷。JSON/YAML 配置及凭据数据沿用原有归属。

企业底座不含或装配研发扩展；[企业研发工具套件](forge-engineering.md)等扩展按需部署，但必须直接依赖同一 profile 中版本匹配的底座。共享 `heluo-policy` 及审计配置只由底座声明，扩展不带同名替代行。

O3 的组成之一是**默认禁用官方账号、官方模型、官方 API Key、官方账户 UI、通用模型配置与自由模型设置六行**，以及官方明文凭据提供方一行，使企业 IAM 成为唯一登录，并让 `DEEPSEEK_API_KEY` 与自填网关都不构成旁路。官方登录在企业内网不可用，保留它只会制造一个坏掉的入口，并留下公网模型旁路。

组合补丁与官方行回灌检测器已实现。版本断言的报错形态、角色 preset 粒度、禁用官方行后 shell/onboarding 的完整性及目标 profile 的禁用结果仍须分别核验。

### 1.1 专用访问目标的组合约束

2026-10-23 需求方已确认[需求基线 §4.6](../../requirements/requirements-baseline.md#46-模型访问身份与专用凭证要求)。组合包只挂载经过核验的个人认证路线（路线 B 已选定），不能因模型插件能解析 Key 就跳过人员、用途或生命周期要求。关键依赖不满足则停止相应企业调用，不自动切换到裸 Key 或应用 Agent 凭证。

IAM 接入与模型接入分别核验网关目标授权、路线 B 双凭据承载、轻量 DSH 标识及当前授权退出。本包不管理应用凭证、IP 或审批，相关操作在网关控制台。路线 B 已选定，模型接入由 IAM 受控运行时承载；上游契约仍未冻结，企业联调不由本地实现代替。

### 1.2 Issue 默认交付与兼容边界

用户于 2026-11-03 最终确认的[需求基线 §2.3](../../requirements/requirements-baseline.md#23-issue-交付模型与受控研发目标需求已确认)优先适用：用户负责本项目最终需求与产品取舍，Agent 提供第三方开发者意见、核验与实施；外部服务方是事实与权限来源，不是本项目审批链。实际企业权限、强制控制和必要证据仍须遵守。

Teamflow 唯一执行，Skill 只提供企业语义。充分 Issue 不另写规格，必要设计按需；内部 PRD／蓝图是运行材料，不成为新真源或要求用户重复填写。本地验证＋独立只读 AI 审查形成待用户验收的实际版本；不统一强制 CI 通过或 PR 先合并，必要 CI／分支保护仍须遵守。CI、用户验收、合入、Issue 关闭与业务结束分开，组合包不自动执行或代人工结论。

`forge-sdd` 已于 2026-11-03 全量退役：dependencies／bundledDependencies 与 `forge-sdd` bin 已移除，`src/sdd-cli.mjs` 与 `packages/forge-sdd` 已删除；已安装 profile 与已发布制品不动。SDD 不属于当前组合。[兼容与退役设计](forge-sdd.md)保留历史编号、路径与记录。

## 2. 目标与非目标

**目标**

- 一处声明企业版包含的全部能力，避免用户自行拼装。
- 企业版只保留企业 IAM 登录与企业模型路由；官方登录、官方模型、官方 API Key 与官方账户 UI 默认禁用。
- 安全依赖（身份、策略）缺失时整体拒绝挂载，而不是静默降级。
- 扩展按需停用；受管底座的原生管理入口仅保护底座所属行及底座负责关闭的官方 O3 行。底座依赖失效时，下游不继续挂载。
- 支持按角色下发差异化 preset，不复制多套安装包。

**非目标**

- 不实现身份、策略、网关接入等成员能力。
- 不接管配置分发与更新通道（见市场与分发）。
- 不替代组织级策略，只提供默认值。

目标企业私版为 IAM 插件下发非秘密的机密认证配置，包含显式认证模式、登记方法与密钥引用。管理员在目标终端通过独立运维入口预置客户端密钥，IAM Host 通过现有加密 SQLite 凭据组合提供的受信来源读取。实际企业注册、首次计划续期与目标平台装载须分别核验。 [官方宿主集成方案](../../architecture/public-enterprise-bundle.md#6-iam个人-key-与升级)

## 3. 需求与依赖

| 需求/验收 | 关系 | 说明 |
|---|---|---|
| REQ-01、REQ-02 / A1、A2、A14 | 支撑 | 企业 IAM 独占登录；目标企业部署采用预注册机密客户端，授权码换票与刷新使用同一登记方法；未登录时企业模型不可用 |
| REQ-17 / A12 | 支撑 | 安全依赖缺失时拒绝企业调用，不保留原权限 |
| REQ-14 / A9 | 支撑 | 企业 npm 与经授权的内部文件交付，不保留公网回落；AIHUB 市场路径按既有契约核验 |

| 依赖 | 类型 | 版本约束 | 缺失时的行为 |
|---|---|---|---|
| `@heluo/forge-core-iam` | 包 | 同批次版本 | 拒绝挂载，报明确错误 |
| `@heluo/forge-core-policy` | 包 | 同批次版本 | 拒绝挂载；**不提供只读降级**，策略缺失即企业入口关闭 |
| 网关接入设计 | 方案协同 | 同批次方案 | `forge-gateway` 当前为设计与配置入口，不作为运行时依赖或组合成员；模型适配由 IAM 受控运行时承载 |
| `dsh-credentials` | 上游包 | 随目标 DSH | 拒绝挂载 |
| `dsh-deepseek-account-platform`、`dsh-llm-deepseek-account`、`dsh-llm-deepseek-api-key`、`dsh-client-ui-settings-account` | 上游包 | 随目标 DSH | 作为默认禁用目标；目标缺失时警告并跳过，不能当作已禁用 |

## 4. 扩展形态与边界

| 项 | 内容 |
|---|---|
| 形态 | 配置 bundle：`cordis.patch.yml` + 若干 preset |
| 运行位置 | 本机 Host（与profile 组合层同处） |
| 目标 DSH 与 SDK | 见仓库根 `.dsh-version`（本轮组合语义核验见下文验证记录，2026-12-15） |
| 使用的 seam 或服务 | 补丁层、`cordis:group`、`cordis:include`、`disabled`、`isolate`、`inject`、`internal/config` |
| 不修改的核心 | 组合层实现、成员包的内部逻辑 |

取舍：用一个包加开关，而不是每角色一个包。理由是补丁层的 `disabled` 已能表达差异，多包会让"企业版到底包含什么"出现多个副本。

## 5. 接口与配置

| 配置项 | 类型 | 默认值 | 必填 | 说明 |
|---|---|---|---|---|
| `enterprise.profile` | `full` \| `pilot` | `full` | 否 | 历史目标配置；市场按原生配置控制，SDD 已退出默认 Issue 流程，不以虚构 Host 行开关表示退役 |
| `enterprise.disable` | string[] | `[]` | 否 | 能力标识列表，映射到 `disabled: true` |
| `enterprise.rolePreset` | string | 空 | 否 | 角色 preset 名，决定默认禁用集 |

策略是硬依赖：没有 `policyRequired` 一类开关，也不存在"关闭策略后仅允许只读"的档位。策略未挂载或不可用时，依赖它的动作入口保持关闭且无可调用残留。

原生插件页面与 `plugin_manager` 共用管理服务。**受管保护只作用于已核验的底座及其负责关闭的官方行**，不锁定已启用的研发套件或其他可选插件。配置保存、包管理、实际挂载与企业授权分别核验；锁定工具链、回执、保护诊断与维护边界见[§11](#11-打包升级与回退)。

```yaml title="通用底座组合成员（结构示意；实际补丁见 §5.1.2）"
insert:
  - id: heluo-enterprise-management
    name: '@heluo/forge-enterprise-bundle/managed-plugins'
  - id: heluo-enterprise-base
    name: '@heluo/forge-enterprise-bundle'
  - id: heluo-credentials-keychain
    name: '@heluo/forge-core-credentials-keychain'   # 已实现，§5.1.2 已挂
  - id: heluo-policy
    name: '@heluo/forge-core-policy'                 # 策略模块的稳定配置标识
  - id: heluo-iam
    name: '@heluo/forge-core-iam'                     # 已实现，§5.1.2 已挂
  - id: heluo-brand
    name: '@heluo/forge-core-brand'
  - id: heluo-compaction-defaults
    name: '@heluo/forge-enterprise-bundle/compaction-defaults'
```

研发扩展由可选的 `@heluo/forge-engineering-bundle` 装配。市场使用 DSH 原生索引源与 AIHUB 索引。

### 5.1 官方行默认禁用

O3 要求企业 IAM 是唯一登录，因此本包在补丁层默认关闭以下行；企业包用独立的 `insert:` 行挂载（§5.1.2），不复用被禁用的官方行 id，也不覆盖成员的 `config`。禁用范围是六个官方行——官方账号 `deepseek-account`、官方账户 UI `ui-settings-account`、官方模型两条路 `llm-deepseek-account` 与 `llm-deepseek`、通用模型配置 `llm-pi-ai`、自由模型设置 `ui-settings-models`——再加官方本地凭据提供方 `credentials`（0600 明文 YAML）。`credentials` 保留在组合里只加 `disabled: true`，出现在 dump 中属正常，禁用不等于删除。

```yaml title="默认禁用官方登录/模型（示意）"
- id: deepseek-account
  disabled: true
- id: llm-deepseek-account
  disabled: true
- id: llm-deepseek
  disabled: true
- id: ui-settings-account
  disabled: true
- id: llm-pi-ai
  disabled: true
- id: ui-settings-models
  disabled: true
```

- `id` 以目标 profile 实际行为准；desktop 与 web 可能不同，G0 各核验一次。
- 目标不存在时 Loader 会警告并跳过；跳过不等于已禁用。IAM 独占断言只检查 `deepseekAccount` 服务，其他官方行与执行旁路须由组合检查和目标环境验收分别核实。
- 禁用官方 UI 后，onboarding 与账号、模型设置入口由 IAM 包提供；宿主默认模型由用户选择，IAM 只读观察，不自动接管或保存默认选择。
- 升级 DSH 后重新应用补丁，并跑“官方行是否回灌”用例：检测器见 `packages/forge-enterprise-bundle/src/reflow.mjs`（判定依据是**实际生效配置**，不是“补丁文件还在不在”）。

配置字段以本设计为准；网关字段仍见[网关契约](../../contracts/gateway-contract.md)。

#### 5.1.1 禁用实验（本机实测 2026-10-24）

[cordis.patch.yml](../../../packages/forge-enterprise-bundle/cordis.patch.yml) 通过 `dsh.bundle.patch` 装配通用企业底座，停用七个官方账号、模型与明文凭据行。研发设置、Issue 交付 Skill、内网浏览器自动化 Skill、DevOps 和 Gitee 由独立研发套件装配。 [企业研发工具套件详细设计](forge-engineering.md)

| 步骤 | 命令 | 结果 |
|---|---|---|
| 组合树核对（web） | `dsh --profile web --dump-config` | 四行都在：`deepseek-account`、`llm-deepseek`（`dsh-llm-deepseek-api-key`）、`llm-deepseek-account`、`ui-settings-account`（`dsh-client-ui-settings-account`） |
| 组合树核对（sdk） | `dsh --profile sdk --dump-config` | 只有前三行；无 `ui-settings-account` |
| 应用禁用层 | `dsh --profile web --patch <补丁> --dump-config` | 与基线逐行 diff：四行各多出 `disabled: true`，并带 `patched by <补丁>` 标记 |
| 命中不到的行 | `dsh --profile sdk --patch <补丁> --dump-config` | `dsh: [<补丁>] patch: entry "ui-settings-account" not found`，跳过且**不算已禁用** |
| 自动化对照 | `node scripts/probe/run-host-probe.mjs` | 报告 `composition` 段逐行给出"已落地 / 警告已出现"；去掉补丁层（`DSH_HOST_PROBE_DISABLE_OFFICIAL=0`）时该段整体 FAIL 且退出码 1（负向对照） |
| 升级回灌 | `--dump-config` 文本喂给 `detectOfficialRowReflow()` | 未应用补丁时认出启用中的官方行（`deepseek-account, llm-deepseek-account, llm-deepseek`）→ 报回灌；应用后回灌 0 行、缺席 `ui-settings-account` 单独记录（跳过 ≠ 已禁用）。驱动段：`probe: 回灌检测 ok`。**真实 DSH 升级后的重新应用未验** |

#### 5.1.2 `insert:` 最小挂载（本机实测 2026-10-24）

通用底座的 `insert:` 段装配四个内件、压缩预算、底座服务行与受管保护行。唯一 `heluo-policy` 行由底座提供，不使用 `isolate`，默认登记六条受控写动作（不登记只读动作）；登记不等于授权，策略与必要审计仍按动作判定。研发等下游不再自己插入策略或复制目录。

**制品门**：扩展源码直接声明非可选 `@heluo/forge-enterprise-bundle: workspace:*` peer，制品用精确底座版本；底座不打入扩展，不通过 peer 自动选择进 DSH profile。

**装配门**：`heluo-enterprise-base` 注入 `profileContext`、`iam`、`policy`、`credentials`、`iam-atomic-store`。它确认同一 profile 根声明依赖、选择列表中仅一条底座登记、实际根包是当前正在执行的底座包、没有独立直装的底座内件，并由 `iam-atomic-store.verify(credentials) === true` 确认凭据能力，才提供 `forgeEnterpriseBase` 与 `forgeEnterpriseBase@<version>`。两者是同一个只读对象 `{ contractVersion: 1, packageName, version, profile, network }`：前四个字段是准入所需的身份，`network` 是安装期判定的网络区域；不含凭据、会话或管理保护状态。它是底座面向下游的唯一对象，以后新增给下游的内容都放在这里；`network` 的来源与取值见[安装期网络区域判定与消费机制](../../architecture/network-zone.md#54-底座对象-forgeenterprisebase-的-network-字段)。扩展组需同时注入两项；底座或必要服务退出时撤销投影，依赖组停止挂载。清单、dump 中的组与实际装入的子行、Client 路径和工具面分开核验。

**操作门**：员工是否登录不影响底座服务存在；登录与设置入口可先出现，受保护动作按现有 IAM、策略、凭据、必要审计与服务端授权判定。安装、配置、运行时存在以及业务许可互不替代；独占还需单独核对官方行实际处于禁用状态。

SDD 从未占插件行、不补空 `apply`，并已于 2026-11-03 全量退役（依赖、bundledDependencies 与 bin 移除，包删除）；历史市场包 `@heluo/forge-plugin-market` 按 AC5 不挂；网关不作为独立插件行；品牌令牌以 `heluo-brand` 行装配，默认身份与配置边界见[品牌设计](forge-brand.md)。

本机实测（DSH `0.2.1-rc.2`，临时 `DSH_HOME`，profile 由 `--from-default-profile web` 建出；2026-10-24 实测时四个包以本地目录放进该 profile 的 `node_modules/@heluo/`，含当时的 SDD 插件行——2026-10-26 起 SDD 已移出 `insert:`，下述四行记录为历史形态，现行分层口径以两个补丁文件、`bundle-patch.test.mjs` 与安装演练 `run-bundle-install-rehearsal.mjs` 为准）：

| 步骤 | 命令 | 结果 |
|---|---|---|
| 挂载行出现 | `dsh --profile compose --patch <补丁> --dump-config` | dump 末尾出现四行：`heluo-credentials-keychain` / `heluo-policy` / `heluo-iam` / `heluo-sdd`，`name` 与包清单一致 |
| 官方行仍禁用 | 同上 | 四行均为 `disabled: true`（`deepseek-account` 的 `disabled` 在其 `config` 之后） |
| 确定性 | 同上跑两次 `cmp` | 两次输出逐字节相同 |
| 警告 | 同上 stderr | web 模板下**无** `patch: entry ... not found`；headless 模板下会出现 `entry "ui-settings-account" not found`（该行只存在于 web/desktop 组合） |

**边界**：这是配置组合级历史证据，不能证明插件实例、服务或企业登录可用。`insert` 进入配置树由 `20261024T131000Z-linux-offline-bundle` 的 Linux aarch64 / Node 24 探针另行覆盖；现行两项服务、扩展装配及退出判据见 §10。企业凭据使用值级加密 SQLite 与文件 keyring，存储不可用时拒绝访问，不依赖 OS Keychain 后端。

#### 5.1.3 企业模型配置入口收敛（2026-11-04）

默认禁用范围在四个登录/模型/账户行之外，加入通用模型配置 `llm-pi-ai` 与自由模型设置 `ui-settings-models`，共六个官方行，另加 `credentials` 一行。`packages/forge-enterprise-bundle/src/reflow.mjs` 的 `OFFICIAL_ROWS` 与 `packages/forge-enterprise-bundle/test/bundle-patch.test.mjs` 同步断言这七行；缺席与禁用保持区分，不以隐藏导航代替执行门禁。DSH 0.4 新增的共享辅助模型设置与四类任务辅助模型设置入口均挂载在 `ui-settings-models` 下，随该行停用一并隐藏；同时补丁层将 `auxiliary-model`（`@deepseek-ai/dsh-auxiliary-model`）的 `candidates` 清空为 `[]`，并以 `name: '@deepseek-ai/dsh-auxiliary-model/slot'` 守卫停用 `auxiliary-model-session-title`、`auxiliary-model-timeline-report`、`auxiliary-model-translation`、`auxiliary-model-auto-review` 四条官方偏好行，改由 `@heluo/forge-core-iam` 统一接管任务偏好（不向用户开放配置；当前默认留空 `plugin.iam.auxiliaryModel` 时自动跟随用户选择的默认模型，后续支持企业通过 `plugin.iam.auxiliaryModel` 统一指定）。

用户在「设置 → 企业账号」（`forge-iam`，`order: -10`）配置网关地址与个人 Key，在独立「设置 → 企业模型」（`forge-models`，`order: 10`，由 `@heluo/forge-core-iam` 托管）经 `${baseURL}/models` 动态获取模型并管理手动声明条目，不开放原生自由模型设置入口。2026-12-17 网关书面材料给出的路径是 `/api/v1/models`，`baseURL` 最终前缀约定待确认；目录查询只要求 `Authorization: Bearer <API Key>`，不发送 `X-IAM-Token`。模型调用由 IAM 内受控适配器与全局模型流事件检查，细节见 [IAM 设计 §13](<forge-iam.md#13-企业模型设置与执行闭环代拟>)与 [菜单统一设计](../enterprise-menu-and-token-unification.md)。

本轮证据限于补丁内容与离线用例：扩至七行后的组合层完整性、升级回灌与双端 GUI 未复测，不能写成生产或企业联调结论。

#### 5.1.4 内置运行时的两行条件启用

通用底座对官方行的覆盖不只有停用一种。`workspace-dependencies`（`@deepseek-ai/dsh-tool-workspace-dependencies`，注册 `load_workspace_dependencies`）与 `skill-office` 两行是条件启用：上游自己只在名为 `desktop` 的 profile 且设置了 `DSH_PRIMARY_RUNTIME` 时打开它们，这里去掉 profile 名这一条限制，其余语义与上游一致。

| 行 | 覆盖内容 | 没有变量时 | 有变量时 |
|---|---|---|---|
| `workspace-dependencies` | `disabled` 取反于 `DSH_PRIMARY_RUNTIME`；`source` 为该变量的值；`root` 按平台取值——Windows 不设，macOS 与 Linux 为 Harness home 下的 `dsh-runtimes/dsh-primary-runtime` | 保持停用 | 读取该位置的载荷：Windows 原地使用、不复制，macOS 与 Linux 首次调用时安装到 `root` 下并复用 |
| `skill-office` | `pythonEnvironment` 按变量在 `workspace-dependencies` 与 `user` 之间选择 | 指向用户自己的 Python | 指向内置依赖 |

两行都带 `name` 守卫：上游更换实现包时，补丁按 Loader 语义警告并跳过，而不是命中一个恰好同 id 的别的行。变量由桌面壳设置（[CORP-DSH-DESIGN-025](../services/desktop-shell.md)）；不设这个变量的 `web` profile 行为与上游默认一致。sdk profile 里由 `@deepseek-ai/dsh-sdk-app` 插入的同名行同样被命中，差别只在 `root`：Windows 上它与 sdk profile 一样原地使用载荷，macOS 与 Linux 上则多了 Harness home 下的安装目录，载荷首次被调用时复制过去。`root` 的表达式读 `process.platform`，与 `process.env` 同出 Loader 挂载该行时的求值环境。Windows 不设是项目负责人的裁决：按用户安装的目录用户可写，原地使用省掉首次调用时把整个载荷再写一遍；`.app` 包与 deb 的安装目录不该被运行中的解释器写入，所以另两个平台保持复制。原地使用的代价与未验项见[桌面壳详细设计 §12](../services/desktop-shell.md#12-未决事项)。

这两行不在 `OFFICIAL_ROWS` 之内，也不参与回灌判定：启用与否取决于环境变量，而不是 `disabled: true` 有没有落地，`rowsFromDump` 读不出它们的状态。补丁层的形态由 `packages/forge-enterprise-bundle/test/bundle-patch.test.mjs` 逐行断言，并对每一种改动给出变异证明；运行层的核验由 `scripts/probe/run-primary-runtime-probe.mjs` 承担。

#### 5.1.5 上游官方品牌占位停用

通用底座以 `disabled: true` 覆写上游 web 组合里的 `ui-brand-official` 行（`@deepseek-ai/dsh-client-ui-brand-official`）。该插件给侧栏品牌标、品牌名与首页品牌位提供 DeepSeek Harness 的官方占位；停用后，应用内品牌由 `@heluo/forge-core-brand` 经正式插槽展示助手小原图标与「小原 Work」（占位规则见[品牌与外观详细设计 §5](forge-brand.md)）。

这一行与七个官方行的性质不同：它管的是应用内品牌，不是账号、模型或凭据旁路，因此不在 `OFFICIAL_ROWS` 之内，也不参与回灌判定。行带 `name` 守卫：上游更换实现包时，补丁按 Loader 语义警告并跳过，而不是命中一个恰好同 id 的别的行；此时 `@heluo/forge-core-brand` 的占位以更小的遮蔽优先级盖过官方占位，不与它同优先级冲突。补丁层的形态由 `packages/forge-enterprise-bundle/test/bundle-patch.test.mjs` 逐行断言，并对每一种改动给出变异证明。

本机实测（DSH `0.2.2-rc.5`，2026-12-01，隔离的 `DSH_HOME`）：`dsh --profile web --patch <补丁> --dump-config` 与安装企业包后的 dump 中，该行均带 `disabled: true`，且没有 `entry … not found` 警告；启动 Web 界面后侧栏与首页品牌位为河洛苍螭与「河洛」。`desktop` profile 与 Windows 端未复测。

#### 5.1.6 企业会话压缩预算

在 DSH 0.4 中，`heluo-compaction-defaults` 仅向 `@deepseek-ai/dsh-compaction-basic` 注入顶层默认摘要上限 `maxTokens: 12000`，其余顶层字段采用 DSH 0.4 默认策略（`headroomTokens: 32768`、`thresholdRatio: 0.9`、`retainTail: false`、`quoteRatio: 0.16`、`quoteTokens: 32768`），不注入顶层 `minSummaryTokens`。当配置携带 `modelPolicies` 且顶层与某条 policy 均未显式设置 `minSummaryTokens` 时，钩子按有效余量与有效摘要上限为该条 policy 推导 `minSummaryTokens = min(min(16384, effectiveMaxTokens), floor(3 * effectiveHeadroom / 4))`，保证低余量按模型策略满足 0.4 `3/4` 摘要房间约束而不改写任何显式字段。普通对话的模型容量与压缩预算镜像按 [IAM 接入详细设计](forge-iam.md) §13.1 解析。

Web 及由 Web 引导的桌面壳在 Agent 预设内挂载压缩器。预设注册器不声明启动屏障；独立 profile 的根压缩器依赖底座服务 `forgeEnterpriseBase` 启动。底座 `apply` 通过 `ctx.loader` 找到 `heluo-compaction-defaults` 行并等待其 `init` 与 `fiber` 完成后才提供该服务；若该行已停用或激活失败则直接发布，让引擎回落到宿主预算。`heluo-enterprise-base` 被停用或装配门未通过时 `forgeEnterpriseBase` 不公布，独立 profile 中等待该服务的根压缩器保持 pending、不启动，长会话不会自动压缩（企业装配不完整时保持 fail closed）；Web 与桌面预设内的压缩器不直接依赖该服务，仍由默认值钩子提供预算。这样不依赖 Loader 并发创建兄弟行的数组顺序，也不恢复已移除的 `loader await` 注入屏障。同一钩子行还一并挂载 `src/cua-defaults.mjs` 为 CUA 提供企业安全默认值（§5.1.10）。该行设为 `disabled: true` 或 `config: {}` 时，压缩器和 Agent 预设按 DSH 自带预算启动。

默认值插件在注册钩子前校验配置：`maxTokens` 须为正整数；字段不合法时，Loader 报告配置错误，压缩器仍按宿主默认预算（`32768 / 32768`）启动。

历史实测（DSH `0.2.2-rc.5`，2026-12-02，隔离的 `DSH_HOME`）：通过 `dsh plugin add` 安装企业包后，Web 模板引导的 `heluo-desktop` 内四种会话预设 `standard`、`ptc`、`minimal`、`cordis` 与 `sdk` 的根压缩器均使用企业预算。自定义预设的显式余量与按模型摘要上限保留。

本机实测（DSH `0.3.0-rc.2`，2026-12-15，隔离的 `DSH_HOME`）：安装演练从实际 profile 的 `--dump-config` 读取压缩装配，通过真实 Loader 与真实 preset 注册表挂载验证 SDK 根压缩器和 Web 的四种预设在预算插件启用、停用与误配时的预算，并在隔离 profile 中真实启动 Web 组合，断言启动公告行出现、没有未激活行，且登录视图带会话时返回 200、匿名请求返回 401。真实企业网关的摘要请求待联调。

#### 5.1.7 上游官方账户通知停用

通用底座以 `disabled: true` 覆写上游 web 组合里的 `ui-account-notifications` 行（`@deepseek-ai/dsh-client-ui-account-notifications`）。该客户端插件强依赖 `remote.account`（来自 `deepseek-account`）与 `accountUi`（来自 `ui-settings-account`）；在企业底座停用官方账号与账户设置 UI 后，若未一并停用该通知插件，客户端会一直处于 `waiting for activation` 状态并导致「内置插件」设置页同步失败。

这一行不是独立账号、模型或凭据旁路，因此不在 `OFFICIAL_ROWS` 之内，也不参与回灌判定。行带 `name` 守卫：上游更换实现包时，补丁按 Loader 语义警告并跳过。补丁层的形态由 `packages/forge-enterprise-bundle/test/bundle-patch.test.mjs` 逐行断言，并对每一种改动给出变异证明。

#### 5.1.8 安装期网络区域记录

`heluo-enterprise-base` 在装配时读取员工安装器写入 profile 根的 `.heluo-network-zone.json`，放进 `forgeEnterpriseBase` 的 `network` 字段（§5.1.2 装配门）。`forgeEnterpriseBase` 是底座面向下游的唯一对象，`network` 是区域结论的唯一出口。底座只读取和公布：不探测、不改写记录，也不因区域结论改变自身装配门；装配门不通过时不登记。记录格式、`network` 的字段、增加内容的规则，以及安装期的判定、裁剪与下游消费方式见[安装期网络区域判定与消费机制](../../architecture/network-zone.md)。

### 5.1.9 统一配置文件的命名空间

`heluo-enterprise-base` 在装配时读取员工安装器放在 profile 根的 `.heluo-enterprise-config.json`，把其中 `config` 段的每个命名空间各放进 `forgeEnterpriseBase` 的一个同名字段（§5.1.2 装配门）。`forgeEnterpriseBase.<命名空间>` 是扩展读取企业非密钥配置的唯一入口；`install` 段只给安装器，不公布。`contractVersion`、`packageName`、`version`、`profile`、`network` 是保留名，命名空间不得使用。

底座只做结构校验，不对照声明：文件是常规文件、不超过 256 KiB、`schema` 等于 `heluo-enterprise-config/1`；命名空间名匹配 `/^[a-z][A-Za-z0-9]*$/`，每个命名空间是对象。通过时原样公布并深冻结；不通过时不公布任何命名空间，在控制台输出一行不含取值的 `ENTERPRISE_CONFIG_INVALID`，身份字段与 `network` 照常公布。文件不存在时对象只有身份字段与 `network`，与增加这一项之前相同。

运行期只有 IAM 读取这份文件，底座从 `@heluo/forge-core-iam/enterprise-config` 导入读取与解析，不另行声明文件的结构：底座在 IAM 就绪后才装配。`iam` 命名空间与其他命名空间一样公布，供别的扩展读取；IAM 自己直接读文件，规则见 [IAM 接入 §5.1](forge-iam.md#51-配置项规范)。扩展读取命名空间时以原始行配置为覆盖层，宿主对行配置的替换语义见 §8。

文件的结构、读取次序与合并规则只见[企业配置声明与读取机制 §7.2](../../architecture/enterprise-config.md#72-底座对象与读取次序)。

### 5.1.10 自动电脑操作的平台准入与安全默认值

官方 Computer Use 只支持 macOS 14+ 与 Windows 11 x64，不支持 WSL。企业底座 `cordis.patch.yml` 对上游 `ui-cua` 行加 `name: '@deepseek-ai/dsh-cua'` 守卫、`inject: ['forgeEnterpriseBase']` 启动顺序依赖（不写行级 `config`），并把 `disabled` 设为平台准入：macOS 的 Darwin 主版本 < 23、Windows 非 x64 或 NT build < 22000、其他平台为真。为适配 DSH 0.4 上游默认开启 CUA 及系统输入请求变更，`src/cua-defaults.mjs` 在 `heluo-compaction-defaults` 同一 `internal/config` 钩子生命周期内：为未显式设置 `enabled` 的 `@deepseek-ai/dsh-cua` 补 `enabled: false`（默认关闭，用户仍可在支持平台手动开启），并为未显式设置 `blockSystemInput` 的 `@deepseek-ai/dsh-cua-macos` / `@deepseek-ai/dsh-cua-windows` 补 `blockSystemInput: true`（在原生 provider 层默认阻止系统键鼠输入，设置页呈只读，仅管理员显式配置 `false` 例外开启）。CUA 监听不设 `prepend`：Cordis 4.3 的内置 `internal/config` 监听先 `next()` 再执行 schema 校验，非前置监听先拿到原始配置、补默认值后再由 schema 生成 `enabled`；若前置会拿到已校验的 `enabled: true`（Volatile）而无法覆盖。支持矩阵、求值判据与未实机验收项见[桌面壳详细设计 §3.1](../services/desktop-shell.md#31-自动电脑操作平台准入)。

### 5.1.11 应用投屏实时预览降级

Forge 桌面工作台不接入官方 Desktop 的 GPU 共享纹理宿主链路：壳启动普通嵌入式 `dsh web`，没有 `dsh-desktop-host`、共享纹理接收端与纹理 preload，上游 `dsh-app-cast` 的预览在此必然失败。企业底座在 `cordis.patch.yml` 中以 `name: '@deepseek-ai/dsh-app-cast'` 守卫停用 `app-cast` 行。上游 README 说明该插件加载时向 `cuaPreviewPreference` 注册自己，Computer use 权限页才显示「显示实时预览」开关；该行停用后这个开关也不再出现。

该降级不动 `ui-cua` 的 `enabled`、`blockPreview` 与 `blockAnimations` 配置，也不停用可能被其他消费者复用的 `frame-forwarding` 或 `cua-animations` 行。核心 CUA 的权限、应用授权、观察、截图与输入不依赖 app-cast 预览链路。用例覆盖停用行形态、name 守卫与变异；尚未在 Forge 成品包上做「开关已移除」的界面复测，详见[桌面壳详细设计 §10](../services/desktop-shell.md#10-测试矩阵)。

### 5.1.12 插件管理器不设公网回退源

企业私服是唯一 npm 制品源，终端不开放公网备用源。上游插件管理器（`plugin-manager` 行，包 `@deepseek-ai/dsh-plugin-manager`）默认在前一个注册表不可达、超时或没有该包的副本时接着问 npmmirror；办公网里这次公网请求注定超时，只是多等一次。企业底座在 `cordis.patch.yml` 中以 `name` 守卫命中该行，把 `fallbackRegistries` 置为空数组：查询与安装只问 pnpm 自身配置指向的源，也就是员工包安装器按网络区域写进 profile 的 `.npmrc` 的企业源（[安装期网络区域判定与消费机制 §5.5](../../architecture/network-zone.md#55-包源规则与包管理器配置)）。上游这一行只带 `disabled`、不带 `config`，后一层补丁写下 `config` 即整段替换，其余字段取上游 schema 的默认值。上游更换实现包时补丁警告跳过，而不是命中一个恰好同 id 的别的行。

```yaml title="清空插件管理器的回退源（示意）"
- id: plugin-manager
  name: '@deepseek-ai/dsh-plugin-manager'
  config:
    fallbackRegistries: []
```

该补丁只改回退源，不改插件管理器的其余配置，也不写入源地址本身。用例覆盖行形态、`name` 守卫与变异；锁定的 DSH `0.3.0-rc.2` 上有效配置的 `plugin-manager` 行带空的 `fallbackRegistries`，企业源不可达时宿主不转问 npmmirror，待真实企业环境取证。

### 5.2 按需企业 Skill 与规范条款加载（已独立至 `@heluo/forge-engineering-bundle`）

> 归属说明：研发交付 Skill（`issue-delivery-skill.mjs`、`skills.mjs`、`skills/issue-delivery/`）及五类研发开关（`switches.mjs`）由独立研发预装包 [`@heluo/forge-engineering-bundle`（CORP-DSH-DESIGN-019）](forge-engineering.md) 承载；`@heluo/forge-enterprise-bundle` 底座包本身不包含任何研发代码、Skill 或开关导出。以下保留通用底座与研发包共用的宿主 Skill 契约及既有实测基线。

宿主技能服务（`ctx.skills`）探针结论（`skills-registry-discovery-and-load`，rc.2 实测通过）：直接 `register` 路径可用；`registerProvider` 懒加载路径已验证 list→get 真实往返——`list()` 只给无正文摘要（`summaryCarriesBody === false`）、`get(name)` 按需返回正文、加载零写入、`invocation` 权限字段原样传递（研发交付 Skill 的现行取值见下方「用户入口」规则）。

**FIX-09 交付状态（2026-10-26）**：`assembleEnterpriseSkills(ctx, …)` 是交付 Skill 的单一受管入口——有 provider 入口时走 `registerEnterpriseSkillsViaProvider`（与探针验证同形的 list/get 懒加载），无 provider 入口时回落到直接 `register`（正文如实嵌入，不虚构宿主能力）；一次 `dispose()` 注销全部；无宿主 skills 服务即拒绝。`skills.test.mjs` 11 例覆盖 provider 往返（发现无正文/按需取正文/未知名返回空/注销）、回落路径、发现面无正文、动作前约束可见、零写入、无合规结论、预算拒绝。`constraintsFor(action)` 给出动作前可见性的调用点，由能力入口在真实动作前调用展示。**待验（不宣称已交付）**：provider 形状在 rc.3 的重验（本轮仅 rc.2 探针 + 离线单测）；真实企业条款来源（企业提供）；安装路径的实际调用（宿主装配完成后记账）。

| 规则 | 要求 |
|---|---|
| 发现与描述 | 技能必须给出准确的 `name` / `description` / `whenToUse`；描述与正文一致，不用空泛标题占位 |
| 用户入口 | 企业技能默认 `modelInvocable: false`、`userInvocable: true`：只有用户显式触发才承接。研发交付 Skill（`enterprise-issue-delivery`）是显式例外：`modelInvocable: true` 让模型能看到「该走技能」的入口，但加载不等于授权，起 run 前仍须用户明确执行意图 |
| 加载不写 | 加载只读资源与正文，不产生写动作，也不在加载时创建 Issue、分支或提交 |
| 条款适用性 | 条款索引标明适用系统与版本区间；两个系统/规范版本合成任务时**只加载适用条款**，其余按原因归档（版本不符、已过期、系统不符） |
| 硬要求与建议 | `level: hard \| advice` 分开呈现；硬要求必须在该动作被执行前可见 |
| 冲突与过期 | 过期条款移出选择集并指向维护者；同一主题的活跃硬条款冲突时**同时呈现双方与各自责任人**，不允许模型自行废止其一 |
| 上下文预算 | 不重复全量注入；每次选择都要给出条款数、正文字节数与估算 token，并受预算上限约束，超限即拒绝整体注入而不是静默截断 |
| 加载记录 | 记录本次加载了哪些条款、来自哪个版本、跳过哪些及原因，供追溯 |
| 自证边界 | 加载器只报告条款与引用，不做“合规通过”结论；按真实适用要求提供验证证据，不由模型自报合规。[S01 (#27)](forge-sdd.md) 仅承接现存明确清单调用的兼容校验，不再无条件要求默认 Issue 补 manifest 或先跑 CI |
| 不做的事 | 不规定规划/编码/修复方法，不按阶段自动建 Issue |

#### 5.2.1 四行禁用后的组合层完整性（2026-10-24 实测）

企业包对配置是**整体替换**，因此"只关掉该关的"必须被断言，否则一次替换就可能顺手关掉无关行。`scripts/probe/official-rows-blanking-probe.mjs` 比较同一 profile 打补丁前后的 `--dump-config`：

| profile | 四个官方行 | 界面/设置/模型选择相关行 | 激活告警 |
|---|---|---|---|
| `web` | 四行均落 `disabled: true` | 基线中 58 行全部保留且未被禁用，无误伤 | 无 |
| `desktop` | **NOT RUN** | — | 本机不可 dump（由应用独占管理） |

补丁后新增的行是 `heluo-credentials-keychain`、`heluo-policy`、`heluo-iam`、`heluo-sdd`（企业包自身能力，不是误伤；2026-10-24 实测形态，2026-10-26 起 SDD 行已移除，现行见 §5.1.2）。

#### 5.2.2 交付 Skill 的宿主候选契约（r12/r13）

宿主 `SkillRegistry` 的判据是硬性契约：候选必须带**非空字符串** `source`、**有限数** `rank`、`provider` 等于注册名、非空 `description` 与两个布尔 `invocation`；`list()` 交出的候选会被原样喂给 `get()`。r12 只补了懒加载路径，候选缺 `source/rank/resourceBase`，宿主在 `register` 阶段就抛 `returned skill "…" with a non-string source`，按名取正文时又因 `get()` 只认字符串而返回 `undefined`。现行契约：

| 项 | 值 / 行为 |
|---|---|
| 候选字段 | `name: enterprise-issue-delivery`、`description`、`whenToUse`、`invocation { modelInvocable:true, userInvocable:true }`、`source: 'bundled'`、`rank: 600`（沿用宿主随包技能优先级；本仓库不 import 宿主包）、`provider: 'enterprise-clauses'`、`locator: { clause: 'issue-delivery' }` |
| 资源定位 | `resourceBase: { kind: 'directory', path: <包内>/skills/issue-delivery }`（精确到正文所在目录，`references/*.md` 才解析得对）与 `path: <包内>/skills/issue-delivery/SKILL.md`；`list()` 结果**不含** `content`，正文只在 `get()` 时读一次文件 |
| 取正文 | `get()` 同时接受 skill 名（`enterprise-issue-delivery`）、条款 id（`issue-delivery`）与宿主候选对象（`locator.clause` 优先、其次 `name`）；未命中返回 `undefined`，由宿主报「skill not found」，不伪造正文 |
| 幂等装配 | 模块级 `WeakMap<ctx, Map<prefix, teardown>>`：同一 `ctx` + 同一 `prefix` 重复 `apply` 直接返回已有 teardown、**不再** `registerProvider`（宿主对重名 provider 抛 `a skill provider named "…" is already registered`）；不同 prefix 允许并存；teardown 先删表再 dispose，重复 dispose 不抛 |
| 语义 | 只注册 Skill 资源，不注册业务工具、不启动 run、不写用户目录；每次 `get` 读一次文件，不缓存正文 |

证据（2026-11-05，DSH 0.2.1-rc.5 真实宿主）：r12 原检查器 `qa-r12-skill-host.mjs` 复跑 **ALL PASS**（可枚举、摘要无正文、`resourceBase` 指向包内 `skills/issue-delivery`、`get(candidate)` 与 `get(name)` 同正文、重名不再触发）；安装演练新增 `installed-skill-candidate-shape` / `installed-skill-get-by-candidate` / `install-loader-unload-clears-skill-providers`（隔离 `DSH_HOME`、离线 tarball）；单元用例 `issue-delivery-skill.test.mjs`（候选契约、重复 apply 幂等、卸载后重装）。**未验**：真实企业条款来源（由企业提供）、真实企业 profile 的整链装配；以上均为本地隔离环境结论，不写成企业联调。

边界：这是**组合层**事实（行是否保留、是否启用、有无激活告警），不是界面功能验证——"设置页/模型选择真的能用"仍需一次真实桌面运行，`desktop` profile 也未在两台机器上 dump 成功。

### 5.3 组合与包体闭包（E01 / #37）

组合补丁只声明行与配置，不写业务逻辑；包体要能在构建内闭合。五类开关**分别控制**，写默认禁用：

| 开关 | 控制 | 默认 |
|---|---|---|
| 只读 | 只读查询与审查入口 | 关（随策略挂载后按目录开放） |
| 普通研发写 | 分支/文件等常规写动作 | **禁用** |
| AI 发布 | 自动发布类动作 | **禁用** |
| 人工 review | 需人工确认的放行 | **禁用**（分类批准前不生效） |
| 观察 | 指标/投影类出口 | 关（可独立降级） |

主/子 Agent 与 scoped 工具的角色差异由补丁层的 `disabled` 与配置表达，不用多个包复制"企业版包含什么"；可见性不等于服务端授权。

**五类开关的声明与判定（现归属 `packages/forge-engineering-bundle/src/switches.mjs`）**：本模块只做声明与判定，不写业务逻辑、不注册任何东西。判定顺序固定：① `policy` 未就绪 → 五类全 `blocked`；② 企业身份（`iam`）未就绪 → 五类全 `blocked`；③ 必要审计未就绪 → 四类动作 `blocked`（**不降级为无审计**），`observe` 因无出口为 `off`；④ `human-review` 在 C3 分类未批准前一律 `blocked`；⑤ 能力行不存在 → `blocked`（不预建虚构入口）；⑥ 未被组织批准 → `off`；⑦ 角色 preset 只收窄（`observer`/`reviewer`/`developer`/`publisher`/`approver`），角色**不能**把未批准的能力打开。返回项带 `serverAuthorization: 'required'`，明确"入口可见 ≠ 服务端授权"。

**实测（两次独立来源）**：

| 证据 | 结果 |
|---|---|
| 离线用例 `packages/forge-engineering-bundle/test/switches.test.mjs`（8 项） | 空输入全 `blocked`；policy/iam/audit 缺失各自的全关与"无审计"否定；能力缺失 `blocked`；C3 未批准 review 关闭；**逐类开关关闭时其余四类状态不变**；角色只收窄且不能放大 |
| 宿主探针 `combination-switches-fail-closed-on-measured-host`（`dsh 0.2.1-rc.2`，profile `sdk`） | 把实测事实（policy 由同一次探针的 guard/pre 行为断言证明就绪；`ctx.get('iam')` 不存在；审计落点为 `memory` + `allowNonDurable` 的开发落点，按未就绪计）喂入判定 → **`on` 为空**，全部 `blocked`/`off`；另附合成输入验证"全就绪即全开"与"关一类不影响其他类"（合成部分不代表企业能力就绪） |
| 宿主探针 `行级独立性`（`--dump-config` 对照） | 补丁命中 3 行、自行新增 2 行；**被意外改动的既有行为 0**——行级禁用是独立机制，不牵连其他行 |

`ai-publish` 与 `human-review` 目前没有对应业务行（DevOps/Gitee 发布与人工 review 未落地），因此实测结论是 `blocked`；这不是缺陷，而是"不预建虚构入口"的应有状态。

**五类开关核验状态（2026-10-26，FIX-08 完成条件逐项记账；纯函数判定 ≠ 业务已被阻断）**：

| 开关 | 本轮实际可验证 | 未实现故 `blocked` | 外部准入待验 |
|---|---|---|---|
| 只读 `read` | 是：DevOps 只读面挂载校验目录绑定 + 每次读取走 `policy.executeAction` 同一 admission；策略/审计缺失或拒绝时零适配器调用（`policy-binding.test.mjs`，29 例）；调用方自带 `role` 不进入 admission 身份 | — | 真实企业只读源（CLI/适配器）未接入，当前仅离线 + 合成适配器 |
| 普通研发写 `research-write` | 当前可验证的是拒绝面：补丁层目录只有只读动作，写入类动作未落地（`write-register.test.mjs`）。目标模型改为按分类默认开放 + 内容闸，接入后按新断言复测 | 是：写能力行未落地 | 企业写准入（IAM 身份与服务端权限）待验 |
| AI 发布 `ai-publish` | 拒绝面可验证：无业务行 → 判定 `blocked`，无虚构入口 | 是：发布行未实现，默认关闭 | C3 分类、发布服务端授权待验 |
| 人工 review `human-review` | 部分：C3 未批准 → 判定 `blocked`；确认通道缺失时 `confirm` 动作拒绝（门禁负测） | 是：review 行未实现；确认者身份宿主不能可靠证明时自动人工确认写继续关闭 | 真实人工身份证明、C3 分类批准待验 |
| 观察 `observe` | 是：观察默认关闭，`audit` 未就绪时为 `off` 而非 `blocked`——指标故障不转研发停机 | — | 正式摄取/导出落点（#36）待验 |

跨包源码导入被包体闭包规则禁止，因此开关判定在能力入口的消费走各包已有的共享门禁（policy admission），不复制五套独立门禁：DevOps 侧的消费证据就是上表"只读"行的 29 例；其余四类在有真实业务行之前保持 `blocked`/`off`，不宣称已被阻断。

**包体闭包规则**（由 `scripts/lib/bundle-rules.mjs` 接入 `checkRepo`，2026-10-24 起生效）：

| 规则 | 目的 |
|---|---|
| 名称＝`@heluo/forge-*` 且与目录同名 | 一个包一个身份，避免副本 |
| `engines.dsh` 必须具体、不得为 `*` | AC1 的版本不兼容拒绝有声明依据 |
| 不得声明 install 期构建脚本（`prepare`/`install`/`postinstall`/`preinstall`） | AC4「不现场编译」 |
| 不得依赖 DSH 内核 `@deepseek-ai/dsh` | AC4「不补未批 runtime 依赖」、不 fork |
| `files` 非空、相对、存在 | AC4「tarball 含全部入口」 |
| `main`/`bin`/`exports` 目标存在（支持 `*` 通配只看目录） | 入口不悬空 |
| `@heluo/*` 依赖必须 `workspace:` 且能解析到本仓库包 | AC4「workspace 依赖构建内闭合」 |
| 不得跨包导入源码路径（`@heluo/forge-*/src/` 或 `../…/forge-*/src/`） | AGENTS.md §4 |
| 有 `cordis.patch.yml` 就必须列入 `files` 且声明 `dsh.bundle.patch` | AC4「patch 随包发行」 |
| `insert:` 的 `name` 必须是本仓库已有包 | AC4/AC5「不预建虚构入口」 |
| 除历史市场包自身外，任何补丁不得挂 `@heluo/forge-plugin-market` | AC5「不挂历史市场」 |
| 有 `locale/en.json` 就必须同时有 `zh.json` 且 `locale` 随包发行 | AC4「en/zh 说明」 |

**真实 tarball 核验**（`scripts/check-bundle-tarballs.mjs`，对每个有清单的包跑 `npm pack --dry-run --json`，只看实际打出来的文件与模式位）：声明的 `files` 条目必须真的进包；`package.json`/`README.md`/`main`/`exports`/`bin` 目标必须在包内；`bin` 目标必须带执行位；`locale/en.json` 与 `zh.json` 必须成对；`test/`、`coverage/`、`*.test.mjs`、`pnpm-lock.yaml` 不得混进包体。用 npm 而非 pnpm 是因为 CI 只装 Node：`.github/workflows/check.yml` 不安装 pnpm，而 pack 的文件选择与模式位正是 npm 的实现语义。

**本机实测（2026-10-24，本仓库工作副本）**：规则接入后立即发现三个真实缺陷——① `@heluo/forge-enterprise-bundle` 的补丁层既未列入 `files`、也未声明 `dsh.bundle.patch`，即**包体不会带上禁用四行的补丁**；② 同包 `files` 缺少 `cordis.patch.yml` 的发行声明；③ `@heluo/forge-sdd` 的 `bin` 目标 `src/cli.mjs` 在仓库与 tarball 中都是 `644`（安装后 shim 无法执行）。三项已修复：`files` 增加补丁、新增 `dsh.bundle.patch`、`chmod +x src/cli.mjs`（`git` 记录 `100755`，`npm pack` 实测模式位由 `644` 变 `755`）。证据：`node scripts/check-repo.mjs`（修复前 2 项 + 修复后 1 项 → `repo: ok`）、`node scripts/check-bundle-tarballs.mjs`（6 个包、64 个文件 → `bundles: ok`）。

**官方行回灌检测（#13 AC8，`src/reflow.mjs`，2026-10-24）**：判定输入是实际生效配置里的行状态（`rowsFromDump()` 解析 `dsh --dump-config`），输出 `reflowed`（仍启用 = 回灌）、`absent`（profile 里不存在，Loader 警告跳过，**跳过 ≠ 已禁用**）、`disabled`；状态无法解析时按回灌处理（宁可当启用）。`requireAll` 可选把缺席行也判失败。

| 证据 | 结果 |
|---|---|
| 离线用例 `packages/forge-enterprise-bundle/test/reflow.test.mjs`（9 项） | 官方行（四个登录/模型行 + 官方明文凭据 `credentials`）全禁用 → 通过；重新启用 → 逐行报回灌并单列缺席；只有 `credentials` 重新启用也报回灌（#125 回归）；状态未知按回灌；无关行不影响；非法输入报错而非默默通过；dump 解析只认行级（2 空格缩进）的 `disabled:` 字段与 `#` 注释边界；行 `config:` 内嵌套的 `disabled: true` **不算**该行被禁用（2026-10-24 独立审查发现此处会伪造 `ok:true`，已收紧并加回归用例）。清单只维护在 `OFFICIAL_ROWS`，宿主探针、安装演练与禁用层探针都从它取值，不再各留一份副本 |
| 宿主探针（`dsh 0.2.1-rc.2`，profile `sdk`） | 基线 dump（= 升级后未重新应用补丁的形态）：认出 3 行启用 → 报回灌；打补丁后：回灌 0 行、缺席 1 行。驱动段 `probe: 回灌检测 ok`，探针 28/28 通过、2 blocked |
| 宿主探针（`dsh 0.3.0-rc.1`，profile `web`，2026-12-14，macOS arm64） | 运行时模型面：基线运行（不加载企业组合包）可见官方模型提供方（`official-rows-runtime-model-surface-baseline` ok）；加载组合包后运行时官方提供方为 0（`official-rows-runtime-model-surface` ok），同轮 `--dump-config` 组合层、回灌检测与行级独立性均 ok。命令见下方 |
| 宿主探针（`dsh 0.3.0-rc.2`，profile `web`，2026-12-15，macOS arm64） | 与上一行相同的两项运行时模型面断言在 rc.2 上复跑通过（基线可见官方提供方、加载组合包后为 0）；同轮 `--dump-config` 组合层、回灌检测（应用后 0 行）与行级独立性（命中 9 行、意外改动 0）均 ok。命令同下方 |

**组合层序与整体替换实测（#37 AC1，2026-10-24，远程 MacBook，公有 DSH `0.2.1-rc.2`，profile `probe-custom`）**：同一行 id 在四层写不同值时，优先级从低到高是**组合包 patch → profile 级 `cordis.patch.yml` → home 级 `$DSH_HOME/cordis.patch.yml` → 启动参数 `--patch`（多个按参数顺序）**，后层覆盖前层，dump 用 `patched by …` 注释保留来源链且无覆盖警告。`config` 是**整个对象替换、不是按字段深合并**：profile 层一旦写 `config`，组合包里该行的其余字段在最终配置中不再存在。`--dump-default-config` 与 `--patch` 互斥（`error: --dump-default-config prints the bundle layers and takes no --patch`）。

`dsh --profile <name> --from-default-profile <模板> --dump-config` 的**整体替换**语义（无需启动应用）：模板的四个文件逐字节恢复、profile 的 `cordis.patch.yml` 重建为模板空补丁、自定义普通文件与子目录被删除；若 profile 里已装插件，整体替换会一并删除 `node_modules/`、`pnpm-lock.yaml` 与 `.plugin-manager/`，只剩模板文件。**恢复边界是 profile**：home 级覆盖不会被这条命令删除，仍继续生效。

模板里确实存在角色/权限配置（`agent-preset-registry.config.default`、`preset-standard/ptc/minimal/cordis` 及其 persona、`permission.config.presets` 三档）：profile 内对它们的修改会被整体替换重置；普通依赖安装不改动它们（安装器给"plain dependency, not a profile layer"警告），声明 `dsh.bundle.patch` 的角色/权限补丁包会改动它们，卸载后整份 dump 回到模板。这是 agent/persona/permission preset 层面的实证，**不等于**企业 IAM 角色/RBAC。

**未验**：角色 preset 粒度（§12）、`desktop` profile 行 id（CLI 被 Electron 独占，已实测 `profile "desktop" is managed exclusively by the Electron application`）。真实 DSH 升级动作与 `dsh plugin` 的 profile 级安装/卸载路径已由真机安装实测覆盖，见 §11。

#### 5.3.1 Linux aarch64 上的整套检查（2026-10-24 实测）

在 Ubuntu 24.04 / Linux aarch64 / Node `v24.21.0`（离线包，非发行版 Node）上，对仓库 `main` 的一次副本跑整套检查：`docs: ok`、`repo: ok`、`bundles: 6 packed, 67 files` → `bundles: ok`、`node --test` **636 例：632 通过、0 失败、4 跳过**（跳过的是两个 macOS keychain 用例的各两次条件跳过），退出码 0。

**注意**：同一套检查若在 agent 的受限沙箱里跑，会因禁止 `listen` 与拦截子进程输出而失败（`listen EPERM`、CLI 输出为空），那是执行环境限制，不是仓库缺陷；复跑要在沙箱外用普通 SSH 会话。这条经验同样说明了"远端任务的退出码"必须与"任务是怎么跑的"一起读。

**未验**：`desktop` profile 本机不存在同名 profile，其行 id 未核验；企业网关下的模型可用性与 `DEEPSEEK_API_KEY` 旁路的实际行为仍需企业环境实测（本机探针只证明组合包让官方提供方在运行时不可见）。当前正在使用的 GUI profile 未用补丁重启（会打断会话）。**禁用实验失败即暂停 O3**，不 patch 内核。

web profile 的运行时模型面取证命令（`DSH_HOST_PROBE_DISABLE_OFFICIAL=0` 为基线对照，`=1` 加载企业组合包；两者都只核对模型面一项，其余检查依赖 `sdk` 的装配）：

```bash
env -u DSH_HOME DSH_HOST_PROBE_PROFILE=web DSH_HOST_PROBE_DISABLE_OFFICIAL=0 \
  DSH_HOST_PROBE_ONLY=official-rows-runtime-model-surface-baseline node scripts/probe/run-host-probe.mjs
env -u DSH_HOME DSH_HOST_PROBE_PROFILE=web DSH_HOST_PROBE_DISABLE_OFFICIAL=1 \
  DSH_HOST_PROBE_ONLY=official-rows-runtime-model-surface node scripts/probe/run-host-probe.mjs
```

## 6. 权限、凭据与数据

| 项 | 处理方式 | 生命周期 | 失败时 |
|---|---|---|---|
| 身份与令牌 | 由 IAM 包持有，本包不读写 | 随会话 | 拒绝挂载 |
| 策略配置 | 只读引入，不覆盖用户策略 | 随包版本 | 拒绝挂载 |
| 本包配置 | 用户级，不含敏感值 | 随profile | 回退默认值 |
| 组合日志 | 记录了哪些行、哪些被禁用 | 本机日志 | 不影响挂载 |

## 7. 流程

```mermaid
flowchart TD
  A[宿主合成当前 profile 的选择与补丁] --> B[挂载企业底座内件]
  B --> C{底座归属匹配且 IAM / 策略 / 凭据就绪}
  C -->|否| D[不发布底座装配服务]
  C -->|是| E[发布通用和版本化底座服务]
  E --> F{扩展已选择且两项注入匹配}
  F -->|是| G[挂载扩展的 Host / Client / Skill]
  F -->|否| H[不装入对应扩展]
  G --> I[每个受保护动作单独验证身份与权限]
  A --> J[单独检查官方行禁用与回灌]
```

**独占断言**：`@heluo/forge-core-iam` 启动及关键操作时检查 `ctx.get('deepseekAccount')`，发现该服务残留则拒绝受保护操作。它不证明其他官方行已禁用；组合层须核对实际生效配置，并在目标环境验证旁路是否关闭。

**运行时变化**：底座服务由 Cordis 生命周期回收。必要服务退出时，依赖组连同 Host、Client 和 Skill 子行撤出；仍留在配置树中的行不代表继续运行。单个底座内件可先于底座服务就绪，不能因此宣称整套已挂载。

**禁用与退出**：受管底座的普通管理入口不提供禁用。撤销可选扩展不影响底座；底座失效时扩展不以本机配置补救。

## 8. 失败模式

| 场景 | 行为 | 用户可见结果 | 是否可重试 |
|---|---|---|---|
| 身份包缺失 | 拒绝挂载 | 明确提示缺少身份能力 | 修后重试 |
| 策略包缺失 | 拒绝挂载（**不提供只读降级**，与 §5 及冲突收口 C2 同一口径） | 提示策略不可用 | 修后重试 |
| 可选独立扩展版本不匹配 | 有效配置证明该扩展的行都由不匹配当前版本的版本化装配门约束（或按字面量停用）时不阻断底座工作台启动；证明不足仍核验失败 | 扩展不装入工作台，底座仍可用；启动警告列出未启用的扩展 | 升级到匹配版本后重试 |
| 某能力行插错位置 | 启动失败 | 指出冲突行 id | 修正补丁 |
| 官方行缺失/禁用被跳过 | 记录独占冲突，不标记企业能力可用 | 提示企业组合不完整 | 修正 row id 后重试 |
| 禁用官方 UI 后 shell/onboarding 缺失 | 暂停 O3，提交组合层替代方案评审 | 指出缺失能力 | 评审后重试；不改内核 |
| 升级后官方行回灌 | 重新应用禁用并告警（`detectOfficialRowReflow()` 给出逐行结论） | 提示企业组合被恢复 | 重启/修正补丁 |
| 配置字段被整体替换 | 覆盖后行为异常 | 指出被替换的配置键 | 修正后重试 |
| 统一配置文件不成形 | 底座照常装配，不公布任何命名空间；控制台记 `ENTERPRISE_CONFIG_INVALID` | 扩展读不到自己的企业配置，按各自的未配置状态运行 | 修正文件或重新运行安装器后重启 |
| IAM 的行指明以文件为载体，而文件缺失或没有 `iam` 段 | IAM 拒绝加载，底座停在等待 `iam`，不公布 | 企业能力不可用；控制台的消息点名文件与处理办法 | 重新运行员工安装器后重启 |

「配置字段被整体替换」是本组合层最容易踩的坑：`config` 不深合并，覆盖时必须重述全部字段。在锁定的 DSH `0.2.2-rc.5` 上实测，profile 级补丁给 `heluo-iam` 行写 `config` 同样整段替换；这一行靠 `configFrom: "unified-file"` 指明以统一配置文件为载体，覆盖时漏写它，这一行就成为唯一的来源。

## 9. 可观测性

[桌面数据采集](../client-data-collection.md)随底座交付。已确定网络区域的受管桌面可在未配置 ES 时注册事件监听和统计接口。`forgeEnterpriseBase.reportMetric` 接受白名单使用计数，`registerSkillInventory` 注册技能元数据读取函数，`registerEgmSkills` 注册装配中的 EGM 随包技能名，`registerBundledSkills` 注册通用随包技能插件（如 `@heluo/forge-plugin-ppt-report`）的随包技能名并归属至对应插件。桌面壳与底座核对采集配置后才开始盘点、写入队列和发送，此前的事件不补报。显式停用采集时不注册上述接口，不影响底座准入。[使用统计](../client-data-collection.md#31-使用统计)在校验桌面配置后，按需复用上报凭据查询本人汇总。缺少读取权限不影响本机 Token 统计和上报。

| 事件 | 字段 | 去向 | 保留 |
|---|---|---|---|
| 挂载完成 | 档位、启用行、禁用行、版本 | 本机日志 | 30 天 |
| 拒绝挂载 | 缺失依赖、断言失败项 | 本机日志 | 30 天 |
| 配置覆盖 | 被覆盖的 id 与键 | 本机日志 | 30 天 |
| 不匹配扩展被停用 | 未启用的扩展名 | 启动链 `workspace.standalone-inactive` 警告与诊断日志 | 30 天 |

## 10. 测试矩阵

| 层级 | 覆盖 | 命令 |
|---|---|---|
| 单元 | 禁用集映射、顺序、版本断言 | `node --test` |
| 契约 | 补丁字段符合组合语义 | 契约用例 |
| 集成 | 缺身份/缺策略/版本不符三种拒绝 | 本地夹具 |
| 装配 | 缺底座、仅安装但未选中、版本不符或 IAM 不可用时，不导入下游行和 Client；正向核对唯一策略、去重和热重载撤销 | `DSH_BIN=<dsh> node --test tests/forge-enterprise-host.test.mjs` |
| 命名空间 | 底座公布文件里的每个命名空间并深冻结，不成形的文件一个也不公布；真实宿主上 IAM 按文件运行、文件缺失时拒绝加载、profile 级行整段替换 | `node --test packages/forge-enterprise-bundle/test/base.test.mjs`；`DSH_BIN=<dsh> node --test tests/forge-enterprise-host.test.mjs` |
| 压缩预算 | 根压缩器与 Agent 预设使用企业默认值，压缩器显式字段与模型覆盖优先 | `pnpm --filter @heluo/forge-enterprise-bundle test` |
| Skill 宿主契约（r12/r13） | 候选带齐 `source/rank/provider/resourceBase/locator` 且摘要无正文、`get(candidate)` 与 `get(name)` 同正文、重复 apply 返回同一 teardown、卸载后 provider 清空 | 真实宿主检查器 + `node --test packages/forge-engineering-bundle/test/issue-delivery-skill.test.mjs` |
| 制品清单 | 企业底座 tarball 含实际四个私有内件，不含研发 Skill、研发套件或单装插件；套件 tarball 含声明的研发成员与 `skills/issue-delivery/**`，闭包无未解析的 `workspace:/file:/link:` | `node scripts/check-bundle-tarballs.mjs` |
| 组合 | 禁用官方行后 shell/settings/onboarding/模型选择可用；官方入口不可见；`DEEPSEEK_API_KEY` 不构成旁路；升级回灌 | 组合夹具 |
| 端到端 | 双端各完成一次挂载、官方入口不可见与整体禁用 | 手工 + 脚本 |

## 11. 打包、升级与回退

底座与扩展分别打包。底座可单独运行，不安装任何下游；扩展须与同一 profile 的精确底座版本配对。独立制品闭包由[构建与验包规则](../../engineering/development-conventions.md#51-包体闭包检查)守住；目标部署按[受管安装](../../architecture/public-enterprise-bundle.md#43-安装首启与更新)选择一组兼容的制品。启动期核验对底座契约与安全必需配置保持 fail-closed；已选中的可选独立扩展与当前底座版本不匹配时不作为整个工作台启动失败条件，但只在有效配置证明该扩展的全部行都由不匹配当前版本的 `forgeEnterpriseBase@<版本>` 装配门约束、或已按字面量停用时放行；没有这份证明仍以 `VERIFY_FAILED` 拒绝。原生 `dsh plugin add` 的安装与选择不受限制；启动链对不匹配扩展写 `workspace.standalone-inactive` 警告和诊断日志。

**受管保护**：`heluo-enterprise-management` 核对 `.heluo-enterprise-install.json` 的制品身份及契约、宿主实际版本和底座补丁行归属。依据发行元数据精确匹配 DSH 与 pnpm，不以 `engines.dsh` 声明区间代替核验。原生管理器保护底座所属行及已停用的七条 O3 行，拒绝经面板重开这些官方入口；当前 Host 发起的 pnpm 更改由进程和目标 profile 范围内的 hook 防止替换底座或直装底座内件，保留既有 hook，不改官方载荷、安装锚点、profile 配置或全局包管理配置。`forgeManagedProtection` 与实际底座服务、企业登录及业务许可独立。锁定 pnpm 的替换防护不可用时保留已核验的原生行保护，且不报告完整生效。可选扩展仍能首次启用与停用；保护不覆盖同账户直接操作或管理员维护。

**升级与回退**：按同一制品组升级或恢复，准备上一版可核验的底座及匹配扩展、配置与安装记录。只恢复补丁不能恢复版本或运行态。若升级中断，先保全现有资料、停止打开未经核验的企业工作态，再用授权安装／修复入口恢复。核对根包、选择、挂载、保护和 O3 官方行禁用五项；无证据不报告成功，不声称包管理事务原子或无残留。

**安装语义实测（2026-10-24，DSH `0.2.1-rc.2`，darwin-arm64，node v26.11.1，profile `sdk`）**：`scripts/probe/run-bundle-install-rehearsal.mjs` 全程只在临时目录内做真实 tarball 的装/升/退/卸，10/10 步通过。

| 步骤 | 结果 |
|---|---|
| 前置 | `dsh --version` = `0.2.1-rc.2`；两个包都不声明任何 install 期生命周期脚本 |
| 打包安装 | `npm pack` → 装进临时项目；装到的版本与清单一致，`cordis.patch.yml` 随包在装好的位置可用 |
| 组合（用**装好的**补丁层） | 无补丁时四条官方行都不是 `disabled`；套上装好的补丁后 `deepseek-account`、`llm-deepseek-account`、`llm-deepseek` 三条为 `disabled: true`；`ui-settings-account` 在 `sdk` profile **不存在**，按 `--patch` 语义跳过（跳过 ≠ 已禁用，与 §5.1.1 一致） |
| 可执行入口（历史） | 2026-10-24 曾验证装好的 `.bin/forge-sdd` 能启动并以退出码 2 打印用法；2026-11-03 退役后该 bin 已移除，记录仅供追溯 |
| 升级 | 升到 `0.1.1` 后组合结论不变、用户文件未被改动 |
| 回退 | 退回 `0.1.0` 后组合结论不变、用户文件未被改动 |
| 卸载 | 两个包目录与 `.bin` 软链都被移除，用户文件未被改动 |
| 工作区保护 | 演练前后 `git status --porcelain` 完全一致（按快照对比，不要求仓库本来就干净） |

**无自动重放**：全程 `npm` 带 `--ignore-scripts`，两个包也没有可执行的安装期脚本；卸载后不保留任何自动重建动作。演练不接触任何真实 profile。

**真机安装 / 升级 / 回退实测（#37 AC1/AC6，2026-10-24，远程 MacBook `Darwin arm64` / macOS 26.5.1 / 16 GB，任务级隔离）**：委派远端 Codex（Codex CLI `0.164.0`）在任务目录内装 Node `24.21.0`（`SHASUMS256.txt` 校验）与**公有 npm 包** `@deepseek-ai/dsh@0.2.1-rc.2`，把六个真实 tarball 装进任务本地 `web` profile；全程 `DSH_HOME`/`HOME`/`XDG_*` 指向任务目录，本机复核未写 `~/.dsh`（远端 `~/.dsh` 仍不存在、无全局 dsh、共享 pnpm store mtime 未变）。

| 阶段 | 命令要点 | 实测结果 |
|---|---|---|
| 清装基线 | `dsh --profile web --dump-config` | 四条官方行都未禁用；无我们的行 |
| 安装 | `dsh plugin --profile web add ./artifacts/tarballs/<pkg>-0.1.0.tgz` ×6 | 首次 **exit 127**：`dsh plugin` 把参数**转发给 profile 目录里的 pnpm**，缺 pnpm 即失败；任务内装 `pnpm@11.28.5` 后六次均 exit 0 |
| 组合落地 | 安装后 dump + 重复 dump | 四条官方行 `disabled: true`，重复 dump **无回灌**；`@heluo/forge-plugin-market` 的补丁层插入 `forge-market` 行；**其余四包（policy/iam/sdd/credentials-keychain）只是普通依赖、不进配置树**（只有声明 `dsh.bundle.patch` 的包才注册补丁层）——**安装 ≠ 挂载** |
| 版本不兼容 | `add` 一个 `engines.dsh: >=99.0.0` 的对照包 | rc.2 与 rc.3 都 **exit 1** 拒绝；安装器随后恢复清单、锁文件与原六包内容 |
| 升级 | `npm install --prefix runtime/dsh @deepseek-ai/dsh@0.2.1-rc.3 --save-exact` → `dsh --version` = `0.2.1-rc.3` | 组合差异**只有上游新增一行** `entry-customization`；四条禁用自己的行 id 仍匹配、补丁继续生效、重复 dump 无回灌 |
| 回退 | 同前缀装回 `0.2.1-rc.2` | 六包与四条禁用状态都保留（版本回退不动 profile 组合） |
| 卸载 | `dsh plugin --profile web remove @heluo/forge-enterprise-bundle`，再 remove 其余五包（**按包名**） | 卸企业包后四条官方行**恢复默认**；再卸五包后 `forge-market` 行消失；最终 dump 与清装基线一致 |
| 卸载参数 | `remove <包名>` 不接受安装专用参数（`--offline --ignore-scripts` → pnpm `Unknown options`，exit 1），且**必须沿用安装时的 store**（否则 `ERR_PNPM_UNEXPECTED_STORE`，exit 1） | 第二个真机任务实测；这些失败不作为卸载成功证据 |
| 残留核查 | 前后快照逐文件对比 | 组合恢复（`package.json` 只少一个空 `dependencies: {}`，profile 的 `cordis.patch.yml` 逐字节一致）；**仍留下** `pnpm-lock.yaml`、`state.json`、`.plugin-manager/logs/*/pnpm.log` 及两处 pnpm 元数据哈希变化——**不能声称无残留回滚**，与"不宣称原子升级/自动回滚"一致 |

复跑入口：远端任务目录（任务 ID `20261024T023419Z-dsh-install-c8c2`）里的 `artifacts/command-index.md`、`artifacts/config-summary.md` 与编号证据（每条命令留 argv / 清洁环境 / 退出码 / 原始输出）。本轮**未验**：在真实模型环境下禁用四行后 shell/onboarding 是否完整（§12）、角色 preset 粒度、`desktop` profile。

## 12. 未决事项

| 问题 | 需要谁回答 | 影响 |
|---|---|---|
| 挂载期版本断言的报错形态 | 平台组（实测） | 第 8 节失败语义 |
| `fiberPhase` 的取值与用途 | 平台组（实测） | 观测字段 |
| 角色 preset 的粒度（按职能还是按部门） | 平台组、PMO | 第 5 节 `rolePreset` |
| 官方行 row id 在 desktop/web 的一致性 | 平台组（实测） | 第 5.1 节禁用补丁 |
| 禁用官方行后 shell/onboarding 是否完整 | 平台组（实测） | O3 是否可在不修改核心的前提下成立 |
| 若禁用破坏 shell，是否接受最小核心补丁 | 用户、平台组 | 与“不 fork”非目标冲突 |
| 默认禁用清单是否还有未识别的官方旁路 | 安全、平台组 | 第 5.1 节默认值 |
| 旧官方 grant 与旧默认模型的迁移/清理 | 平台组、安全 | 升级体验与残留身份 |
| 试点档是否禁用市场 | 平台组、IT | `profile` 语义 |

### 需用户确认的设计选项（增益不明确，暂不采用，保留待定）

| 选项 | 可能的增益 | 代价 | 当前处理 |
|---|---|---|---|
| 每个角色一个独立 bundle | 安装即正确 | 组合副本增多，版本对齐成本上升 | 不采用，单一包加 `rolePreset` |
| 把私有市场配置写进本包 | 少一次配置 | 市场策略与市场包耦合 | 不采用，留在市场包 |
| 内置成员包版本自检脚本 | 升级期早发现问题 | 与 `engines` 断言重复 | 不采用 |
| 提供图形化组合编辑器 | 降低维护门槛 | 组合层已声明式，收益不确定 | 不采用 |
| 把策略内容也放进本包 | 一处配置 | 与策略包职责重叠，审计边界模糊 | 不采用 |

以上五项都不影响主链路；若后续确认增益，再单独评估并更新本设计。

## 实现与验证记录

**实现边界**：企业底座拥有官方行覆盖、内置 IAM 等四个实现成员、压缩预算、`forgeEnterpriseBase` 及版本化服务（含安装期网络区域记录的公布）、受管管理保护；不含研发入口或业务扩展。桌面壳内置运行时的两行条件启用见[验证记录](../verification/desktop-primary-runtime.md)。

**验证结果与限制**：锁定 DSH `0.2.2-rc.5` 的本机隔离 Host 探针覆盖底座缺失、未选择、版本错配、依赖不可用、单实例与重载撤出、受管禁用／移除／替换拒绝、官方 O3 行保持停用及可选工程首次启停；旧回执不算保护证明，已有 pnpm hook 保留。以 [Host 回归](../../../tests/forge-enterprise-host.test.mjs) 为复跑入口。历史安装、升级、回滚与品牌渲染证据见 §5、§11，不作为本交付的 GUI 锁定、官方行全目标核验或真实企业登录、续期、撤销和研发接入证据。

**网络区域记录**（§5.1.8）：`packages/forge-enterprise-bundle/test/network.test.mjs` 覆盖记录缺失、有效与不可信三种读取结果，未判定以 `zone: null` 配合 `source: none/invalid` 表达，`entry` 跟随记录的区域；`test/base.test.mjs` 断言挂载时底座对象带四个身份字段和带 `entry` 的 `network`，装配门不通过时不登记（2026-12-10 本机实跑通过）。同一 Host 回归断言真实底座把三种结果放进 `forgeEnterpriseBase.network`，2026-12-11 在锁定 DSH `0.2.2-rc.5` 的隔离 Host 上复跑通过。安装器用例覆盖探测矩阵、用户兜底与阻断、记录沿用与重探，以及按员工包清单声明在安装期裁剪不适用区域的扩展（2026-12-09 本机实跑通过）。该证据只说明记录的读取、公布与裁剪逻辑，不代表真实办公网、开发测试网的探测或三平台安装已验证。

**统一配置文件的命名空间**（§5.1.9）：`test/base.test.mjs` 断言底座把文件里的每个命名空间各放进一个同名字段并深冻结、`install` 段不公布、不成形的文件一个命名空间也不公布并在控制台点名原因、文件不存在时对象与之前相同。同一 Host 回归在真实 Host 上核对：IAM 的行带 `configFrom: "unified-file"` 时，没有文件则 IAM 拒绝加载、底座不公布；有文件则 IAM 的回调路由在文件写的路径上，底座带出各命名空间；profile 级补丁重写标记后逐字段覆盖，漏写标记则整行回到行配置；IAM 的行不带标记时不读文件，底座照样公布命名空间（2026-12-11 在锁定 DSH `0.2.2-rc.5` 的隔离 Host 上实跑，37 条中 35 条通过，其余 2 条需要 Go，本机未装）。该证据不代表真实员工包、企业 IAM 或三平台安装已验证。

**插件管理器的回退源**（§5.1.12）：`test/bundle-patch.test.mjs` 断言补丁层在 `plugin-manager` 行上写出空的 `fallbackRegistries` 并带 `name` 守卫，删去该行、只留守卫、回填公网地址、换成别的包名或把行停用时用例失败（2026-12-20 本机实跑通过）。同日在 macOS 上用锁定的 DSH `0.3.0-rc.2` 做本机探针：把企业底座装进隔离 profile 后 `--dump-config`，`plugin-manager` 行是 `disabled: !!js "!ctx.get('profileContext')"` 加 `config: { fallbackRegistries: [] }`，整份有效配置里没有别的回退源。该证据不覆盖企业源不可达时的取包行为，真实企业源未验证。

## 准入核对要点

**设计与接入边界**：仅底座装配 IAM、凭据、策略、品牌与官方行覆盖，提供精确版本门。安装与选择、实际挂载、受管保护、企业授权分别核对。

准入核对按 profile 分别进行：企业桌面的 `heluo-desktop`、上游预设的 `web` 与上游独占的 `desktop`；未经目标终端核验不把一个 profile 的结果外推给另一个。
