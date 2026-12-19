# DSH 插件高阶规范

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-ENG-003 |
| 文档名称 | DSH 插件高阶规范 |
| 版本 | V1.0.0 |
| 文档状态 | 生效 |
| 密级 | — |
| 编制 | DSH 平台组（代拟） |
| 负责 | 平台组（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-19 |
| 门禁 | 每个新插件准入时对照复核；插件读取企业配置或改动配置来源时对照 P11；扩展要随员工包交付时对照 P1 的登记要求 |
| 确认人 | 项目负责人（当前用户） |
| 确认日期 | 2026-12-19 |
| 确认事项 | 将 DSH 插件高阶规范转为正式生效基线；文中待验证项继续按后续插件接入实测核验 |
| 适用范围 | 本仓库全部 `@heluo/forge-*` DSH 插件 |

> 编制依据：2026-11-06 核对 `packages/forge-core-iam` 的 `client.js`、`src/service.mjs` 与各轴模块、`model-gate.mjs`、`managed-models.mjs`、`README.md`、设计文档 §7.6/§13.1，以及 `test/client-structure.test.mjs`、`test/service-state-structure.test.mjs` 的守卫实现。规则由单一参照实现提炼，未在第二个插件上验证；未实机运行，也未执行远端 CI。2026-12-09 依据 [CI 环境变量与私有配置规范](env-and-private-config-conventions.md)增补复核清单第 11 项，2026-12-10 随[企业配置声明与读取机制](../architecture/enterprise-config.md)把该项的声明位置改为统一声明，2026-12-11 增补 P11 与复核清单第 12 项：依据 IAM 与企业底座在锁定 DSH `0.2.2-rc.5` 的隔离 Host 上的实测，以及 cordis `4.1.0` 与 `dsh-app-boot` 的源码。P11 的宿主行为已实测，按它读取命名空间的第二个插件尚未接入。2026-12-13 依据统一声明里的扩展登记表与统一构建脚本，在 P1 增补随包扩展的登记要求。
>
> 关联文档：[工程开发与发布约定](<development-conventions.md>)、[IAM 接入详细设计](<../design/plugins/forge-iam.md>)、[文档总览](../README.md)、[项目协作规范](../../AGENTS.md)、[CI 环境变量与私有配置规范](env-and-private-config-conventions.md)。

## 1. 定位与效力

本文规定 `@heluo/forge-*` 插件在 DSH 宿主上的跨包硬性要求。规则的参照实现是 [forge-iam](../../packages/forge-core-iam/README.md)：其结构整改、状态机与安全边界的实践被提炼为可跨包复用的判据。

- 适用范围：本仓库全部 DSH 插件，包括后续新增的包。
- 与包内文档的关系：包自己的设计文档决定字段、错误码与状态编号；本文只决定"哪些性质必须成立、如何证明"。
- 冲突处理：与包实现冲突时，以本文为准并报告差异；不因某个包历来如此而豁免。
- 证据边界：本文规则来自单一参照实现的实践，尚未在第二个插件上完整验证；第 5 节列出待验证项。

## 2. 规则总览

| 编号 | 要求 | 判据（可失败） |
|---|---|---|
| P1 | 装载形态先定，再谈结构 | 浏览器侧仍是单 bundle；边界锚点存在且由符号归属守卫覆盖 |
| P2 | Host 按轴分模块，装配点只装配 | 装配点不出现状态变量与状态机调用；轴之间无互相 import |
| P3 | 准入先于能力，默认拒绝 | 未就绪路径有拒绝用例；拒绝时不提供替代目标 |
| P4 | 自证不是证据，同权不是边界 | 安全声明写明注入方、注入物与防护边界 |
| P5 | 错误码是契约，异常不得被吞 | 错误体只有一个读取口；catch 能说明捕获类型 |
| P6 | 状态机显式，并发必须串行 | 迁移有文档与用例；重复提交被串行化或丢弃 |
| P7 | 单一真源 | 客户端缓存不得反向回写宿主配置 |
| P8 | 安全边界不因"可禁用"而放宽 | 开关关闭时门禁仍生效；敏感值不进日志与视图 |
| P9 | 每条要求都要有一条会失败的判据 | 守卫经变异验证会失败；判据不依赖行号 |
| P10 | 插件详情页简洁且面向用户 | 随包独立提供中英文详情页，首行匹配本地化标题，不含内部实现、开发命令或越界链接 |
| P11 | 企业配置经底座命名空间读取，覆盖层是原始行配置 | 用例按宿主的做法挂载插件，断言 schema 的默认值盖不掉文件里的取值；真实宿主上断言生效的取值 |

## 3. 逐条规范

### 3.1 P1 装载形态先定，再谈结构

要求：

- 浏览器侧一个包只加载一个 bundle。`client.js` 保持 `window.__ModuleLoader__.load({ id, factory })` 的单文件形态，**不得 `import src/*.mjs`**，也不进 Node 模块图。
- 单文件内部边界用固定锚点（`// §N`）表达，段与段之间单向依赖：纯函数与常量 ← IO 边界 ← 状态所有权 ← 视图与出口。
- **不得为"文件更短"引入打包步骤**：新增构建期产物就要有"生成物与源一致"的校验，否则等于用构建复杂度换取评审便利。
- 每个独立 Forge 扩展的 Host、Client 与 Skill 行放进声明 `forgeEnterpriseBase` 和 `forgeEnterpriseBase@<精确底座版本>` 的 `cordis:group`。npm peer、bundle 选择、运行时服务与每次动作授权不是同一判据；包已安装却未选择或服务不可用时，不导入下游行。套件和单装共用同一能力组 ID，不复制底座内件、共享策略行或绕过组门重新插入子行。
- 随员工包交付的扩展先登记再出包。除企业底座外，每个随包交付的扩展都在统一声明 `services/forge-desktop/enterprise-config.mjs` 的扩展登记表里占一个角色，记下实现它的包与能否限定网络；是否随包由发布配置文档 `common.build` 段的 `desktopExtensions` 决定。没有登记的包不进员工包，也不单独挂到草稿 Release；不为它另开开关、命令行参数或作业。新增角色的步骤见[桌面扩展统一通道实施方案 §6](../plans/2026-12-13-desktop-extensions-single-lane.md#6-新增一个扩展时改哪里)。
- **内置默认启用红线**：拟在正式 `vX.Y.Z` 标签默认启用的插件或功能，须满足[平台化拓展指导纲领 §3 第 3 条](../architecture/platform-extensibility-charter.md#3-核心边界原则存量平稳增量严控与插件市场优先)的**开箱即用与 UI 零困扰**唯一权威标准，否则严禁默认启用或正式发布。

反例：为拆分把 `client.js` 改成多文件并加 esbuild，随后每次改动都要先想"源还是产物"。

判据：`client.js` 仍是单文件；结构守卫按**符号归属**断言（状态字面量只出现在派生函数、`localStorage` 只出现在存储适配、错误码解包只出现在一个函数），而不是按行号区间。

参照：`packages/forge-core-iam/test/client-structure.test.mjs`。

### 3.2 P2 Host 按轴分模块，装配点只装配

要求：

- 一份状态只有一个可写所有者。会话、凭据、目录、选型、令牌、勘定、退出各自归属一个模块。
- 装配入口（如 `src/service.mjs`）只做装配、委托与出口，不持有状态、不直接推进状态机。
- 跨轴协作只经显式端口（getter、callback）注入；轴模块之间**不得互相 import**，唯一聚合点是装配入口。

反例：把"顺手能用"的 `transition()` 留在装配点，表面拆了模块，实际写者仍有两处。

判据：装配点出现状态变量、状态机调用或跨轴直接调用即失败。

参照：`packages/forge-core-iam/test/service-state-structure.test.mjs`。

### 3.3 P3 准入先于能力，默认拒绝

要求：

- 每个对外能力（登录、刷新、模型调用、工具执行、写配置）先判定准入；未就绪一律 fail closed。
- 拒绝时**不得给出可绕过的替代目标**，也不得静默放行到公共通道。
- 判定做成纯函数并单测；I/O 层只负责取值，不承担判定。
- 依赖缺失时拒绝，而不是降级继续。降级只能收紧权限，不能放松。

反例：模型门禁在"可用但不属于企业"时放行，等于用可用性换准入。

判据：每个拒绝分支有对应用例；门禁逻辑是纯函数且被直接单测。

参照：`packages/forge-core-iam/src/model-gate.mjs`。

### 3.4 P4 自证不是证据，同权不是边界

要求：

- provider 或宿主自报的能力标记（`durable`、`transaction`、`crossProcessLock`、自称可用）**不构成证据**。
- 只有组合方在受信代码中显式注入的**同步字面量 `true`** 才算信任声明；异常、Promise、其他值一律拒绝。
- 同一进程内同权 JS 可以绕过任何门禁；文档与 PR 不得据此宣称安全准入。
- 涉及安全声明时必须写清：谁注入、注入什么、能防什么、防不了什么。

反例：依据 provider 自报的 `crossProcessLock: true` 放行新登录。

判据：安全相关字段有注入来源校验；相关文档包含"防不了什么"的明确表述。

参照：`packages/forge-core-iam/README.md` 的原子存储运行时门禁一节。

### 3.5 P5 错误码是契约，异常不得被吞

要求：

- 对外失败一律映射到固定错误码；错误体只允许**一个读取口**，调用方不得自行解包。
- **禁止**把真实异常与业务失败映射到同一个通用码。把 `ReferenceError`、`TypeError` 渲染成"未登录"或"端点不可达"，会让缺陷伪装成环境问题。
- 新增 `catch` 必须能说出它捕获的是哪一类失败；未知异常保持可见。

反例：`tokenErrorMessage` 把未知异常映射成内部错误码，缺失的 import 因此以"登录态异常"的形式反复出现。

判据：错误码常量集中定义；错误解包只有一个函数；新增 catch 有注释或测试说明捕获范围。

参照：`packages/forge-core-iam/client.js` 的 `resultCode` / `resultNotice`。

### 3.6 P6 状态机显式，并发必须串行

要求：

- 有生命周期的对象（会话、凭据、目录、默认模型）必须能画出状态与迁移，并在设计文档中可对照。
- 并发写必须串行化：单飞、队列或排他断言。结果不确定时保持 pending 并 fail closed，**不重发请求、不返回旧值、不显示成功**。
- 界面动作与状态机一致：一次提交携带整份集合时，提示必须说明副作用，不得让用户以为只改了一处。

反例：两个快速点击各自发出一次写请求，后到的旧快照覆盖新结果。

判据：每个迁移至少一条用例；重复提交有"只写一次"的断言；不确定态有用例证明不显示成功。

参照：`docs/design/plugins/forge-iam.md` §7.6（SM1–SM4）。

### 3.7 P7 单一真源

要求：

- 宿主持久化是唯一准入真源；浏览器缓存与客户端草稿只是副本，**不得反向回写**。
- view 是快照，改动只能经服务方法；客户端不得直接改宿主状态。

反例：本地缓存过期后覆盖宿主已保存的选择。

判据：存在"缓存反向写"路径即失败；账号切换与配置重载后以宿主为准。

参照：`docs/design/plugins/forge-iam.md` §13.1 第 6 条。

### 3.8 P8 安全边界不因"可禁用"而放宽

要求：

- 凭据、密钥、令牌只经受信存储（钥匙串、宿主 `ctx.credentials`）；日志、视图与错误体不得出现原值。
- 任何可关闭的开关都不得同时关闭授权门禁；配置退化只能收紧。
- 新增字段先回答："会不会进日志、视图或错误体？"

反例：以"该能力可禁用"为由跳过授权检查。

判据：脱敏路径有测试；开关关闭时门禁用例仍通过。

参照：`AGENTS.md` §4 补丁层约束与本文件 P3。

### 3.9 P9 每条要求都要有一条会失败的判据

要求：

- 结构要求必须落成测试，并用变异（故意越界一次）证明它真的会失败。
- 既过不了的守卫要修正实现，不能放宽守卫。
- 判据按符号归属与可观察行为编写；**行数不是判据**——为凑行数拆出的模块没有职责，这是被否掉的方向。

反例：守卫用 `indexOf` 匹配到提前返回的分支，看起来通过，实际没验到目标逻辑。

判据：守卫测试存在且有变异验证记录；新增结构约束同时新增守卫。

参照：`packages/forge-core-iam/test/service-state-structure.test.mjs`、`client-structure.test.mjs`。

### 3.10 P10 插件详情页简洁且面向用户

要求：

- **独立随包文档**：插件清单在 `locale/zh.json` 与 `locale/en.json` 的 `meta` 中分别声明 `title`、`description` 与 `detail`，且 `meta.detail` 指向随包打入（列在 `package.json` 的 `files` 中）的独立用户向详情文档（推荐 `docs/DETAIL.zh.md` 与 `docs/DETAIL.md`）。**不得将 `meta.detail` 指向面向开发者的 `README.md`**。
- **受众聚焦终端用户**：详情页直接展示在宿主插件列表中，读者是安装和日常使用插件的终端用户，而非研发或审计人员。用通俗、直接的功能与操作语言说明「它能做什么」和「怎么开始用」。
- **简洁三段式结构**（参照企业底座 `@heluo/forge-enterprise-bundle` 的包介绍信息）：
  1. 首行一级标题严格匹配同语言 `meta.title`（`# <meta.title>`），紧接一句话概述核心定位与价值。
  2. `## 主要功能`（英文 `## Features`）：3 条左右紧凑要点，优先标注用户可见的界面入口（如 `设置 → 企业账号`）与直接收益。
  3. `## 使用方式`（英文 `## Usage`）：2–3 步编号引导，写清启用后的实际操作路径。
- **内容克制与边界隔离**：整体篇幅保持在一屏内可读完；**严禁**写入内部实现细节（如 Cordis 服务名、`ctx.provide` 标识、补丁行、色值或动效帧参数、内部架构/目录结构、构建打包与单测命令、历史实机验证流水账），**严禁**包含越出包目录的相对链接（如 `../../../docs/design/...`，随包分发后在用户宿主中必然失效）。开发指南、架构边界与验证记录留在包内 `README.md` 或 `docs/design/`。

反例：将 `meta.detail` 指向包含「目录结构 / 构建与打包 / 自动化验证 / 本地人工调试」的 `README.md`；或在 `DETAIL.zh.md` 中大段描述内部令牌实现、验收日期记录与指向仓库设计文档的失效相对路径。

判据：`tests/plugin-display-metadata.test.mjs` 校验每个含 `locale` 的插件包在 `zh`/`en` 下均随包提供 `meta.detail` 且首行严格匹配 `# ${meta.title}`；评审按本条复核 `meta.detail` 不指向 `README.md`、无越界相对链接且内容简洁面向用户。

参照：`packages/forge-enterprise-bundle/docs/DETAIL.zh.md`、`packages/forge-enterprise-bundle/docs/DETAIL.md`、`packages/forge-enterprise-bundle/locale/zh.json`、`packages/forge-enterprise-bundle/locale/en.json`、`tests/plugin-display-metadata.test.mjs`。

### 3.11 P11 企业配置经底座命名空间读取，覆盖层是原始行配置

要求：

- 插件的企业非密钥配置从 `forgeEnterpriseBase.<命名空间>` 读取。不读进程环境，不读统一配置文件，也不导入声明；文件在运行期只有 IAM 一个读取方，底座从它导出的子路径导入。
- 插件自己有配置 schema 时，覆盖层用补丁层写下的原始行配置 `ctx.fiber.rawConfig`，**不用 `apply` 的入参**。宿主先用插件的 schema 校验行，再把填好了默认值的归一化结果交给 `apply`；拿它当覆盖层，文件里的取值会被逐个换成默认值。没有 fiber 的直接嵌入以入参为行配置。
- 合并结果交给插件自己的校验器。底座只做结构校验，不对命名空间里的取值负责。
- 底座对象上没有自己那一段，表示没有企业配置，按未配置状态处理，不回落到别的来源。
- 「文件是必需的」必须可判定时，用插件自己的受校验配置字段表达（IAM 的 `configFrom`），不靠文件是否存在去猜。校验器带默认值的插件，文件缺失时会静默落到默认值。
- 激活失败的原因写进错误的 `message`，不含取值。宿主对未激活的条目只报告 `message`，启动期间不输出插件的 `ctx.logger` 记录；必须在启动时让人看到的内容走 `message` 或控制台。
- 后一层补丁给一个已有的行写 `config` 时整段替换。profile 级补丁覆盖这类行的字段时，须重述那个标记字段。
- 宿主先单独校验行，行必须自己成立。员工包交付的行只写开关时，由命名空间提供的必填字段不能让这一行通不过 schema：小原的行只写 `enabled: true`，它的 schema 接受缺 `botName` 的行，合并后的配置在装配时由同一个校验器判定。profile 级补丁覆盖这类行的字段时，须重述开关。
- 随员工包交付的密钥在用到它的那一刻经 `ctx.credentials` 按引用读取，不在启动时读入后沿用，也不在启动时写入凭据库。引用没有预置时以固定的原因码拒绝这次使用，不影响装配。

反例：`apply(ctx, config)` 里写 `merge(base.iam ?? {}, config)`。看起来是行配置优先，实际是 schema 的默认值优先：文件里写的 `redirectPath` 被换回默认的 `/iam/callback`。离线用例把原始行直接传给 `apply` 时发现不了，真实宿主上才会出现。

判据：`packages/forge-core-iam/test/enterprise-config.test.mjs` 按宿主的做法挂载插件（行经 schema 归一化后交给 `apply`，原始行挂在 fiber 上），断言文件的取值不被默认值盖掉；`tests/forge-enterprise-host.test.mjs` 在真实宿主上断言回调路由在文件写的路径上，并在文件缺失时断言拒绝加载与消息；`tests/enterprise-config-file.test.mjs` 断言运行期只有 IAM 一个读取方、底座从它的子路径导入。

参照：`packages/forge-core-iam/src/enterprise-config-file.mjs`、`packages/forge-core-iam/src/index.mjs` 的 `rowConfigOf`；规则正文见[企业配置声明与读取机制 §7.2](../architecture/enterprise-config.md#72-底座对象与读取次序)。

## 4. 复核清单

评审插件改动时按序核对，任一项为否即为不通过：

1. 浏览器侧仍是单 bundle，边界在既有锚点内。
2. 装配点没有新增状态或状态机调用。
3. 新能力的拒绝路径有测试，且没有替代放行通道。
4. 安全声明写清了注入方与防护边界。
5. 错误码固定、单一读取口，且没有把异常映射成业务码。
6. 状态迁移有文档与用例，重复提交只写一次。
7. 客户端没有反向回写宿主配置。
8. 可禁用开关没有放宽门禁。
9. 结构约束有会失败的守卫，未依赖行号。
10. 插件中英文详情页独立随包、结构简洁面向用户，无内部实现描述、开发命令或越界链接。
11. 接收发布配置键的插件在统一声明 `services/forge-desktop/enterprise-config.mjs` 的所属命名空间下登记键名与它在文档里的路径，命名空间写 `under: 'plugin'`，运行时没有从进程环境读取这些键，也不导入声明。
12. 读取企业配置的插件从 `forgeEnterpriseBase.<命名空间>` 取值，覆盖层用原始行配置而不是 `apply` 的入参；激活失败的原因在 `message` 里，不含取值。
13. 随员工包交付的扩展已在统一声明的扩展登记表里登记角色、包名与区域键；`common.build.desktopExtensions` 没有列出它时不随包，构建脚本与工作流没有为它另开的开关、参数或作业。
14. 拟在正式 `vX.Y.Z` 标签默认启用的功能满足[开箱即用与 UI 零困扰红线](../architecture/platform-extensibility-charter.md#3-核心边界原则存量平稳增量严控与插件市场优先)；不达标者未默认启用且 UI 无残缺入口、无效报错或冗余配置干扰。

## 5. 待验证

- 本规范 P1–P9 由单一参照实现（forge-iam）提炼；第二个插件接入时应逐条对照，并把不成立或需调整的条目回写本文。
- P1 的锚点制度尚未在含大量内联样式的插件外验证。
- P4 的注入模型依赖宿主提供可注入入口；未提供时需要写明替代判据。
- P10 以企业底座（`@heluo/forge-enterprise-bundle`）详情页为参照；存量插件详情页完成收口后，可将禁止指向 `README.md` 与禁止包外越界链接补入 `tests/plugin-display-metadata.test.mjs` 自动守卫。
- P11 的宿主行为由 IAM、企业底座与小原在锁定 DSH `0.2.2-rc.5` 的隔离 Host 上实测；小原是第一个按它读取命名空间的插件，接入时逐条对照过。之后的插件接入时同样对照。

## 6. 关联文档

- [工程开发与发布约定](<development-conventions.md>)：分支、提交、测试分层与发布边界。
- [工程仓库结构与长期迭代设计](<repository-structure-design.md>)：目录与模块边界。
- [IAM 接入详细设计](<../design/plugins/forge-iam.md>)：SM1–SM4 状态机与模型启用集合。
- [IAM 包入口说明](../../packages/forge-core-iam/README.md)：参照实现的当前边界与未验证项。
- [企业底座中文详情页](../../packages/forge-enterprise-bundle/docs/DETAIL.zh.md) / [英文详情页](../../packages/forge-enterprise-bundle/docs/DETAIL.md)：P10 面向用户详情页的参照样例。
- [插件展示元数据守卫](../../tests/plugin-display-metadata.test.mjs)：`locale` 标题与详情页随包校验。
- [CI 环境变量与私有配置规范](env-and-private-config-conventions.md)：发布配置键的声明、出包入口与守卫。
- [企业配置声明与读取机制](../architecture/enterprise-config.md)：统一配置文件的结构、底座对象上的命名空间与读取次序（P11）。
- [桌面扩展统一通道实施方案](../plans/2026-12-13-desktop-extensions-single-lane.md)：扩展登记表、随包的判定与新增一个扩展的步骤。
