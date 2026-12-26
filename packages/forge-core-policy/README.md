# @heluo/forge-core-policy

状态：可用（P0 受控写最小门禁 + P1 身份永远开、人工确认卡片与决策复用 + P2 内容闸 + P3 流程闸四条纯参数规则、三个语义开关、凭据存档访问守卫与只读命令 `/policy-audit`；未接企业环境，未做双端实机）。

> 只对目录中登记的受控写动作及凭据存档访问边界负责：登记写动作须完成 IAM 身份校验、前置审计、执行前复验与执行后结清；未登记的只读动作默认出闸放行；规则开关代码默认关闭，置真即接入判定流水线。

## 核心能力与概览

| 项 | 内容 |
|---|---|
| 包名 / 形态 | `@heluo/forge-core-policy` · Host 插件（提供 `policy` 服务，不附带独立 Client） |
| 职责 | 受控写动作的身份校验与前置审计、一次性收据与执行前复验、确认卡片与决策复用、内容闸、流程闸、凭据存档访问拦截（`store-protection`）、组织信封上限、受保护路径查询、语义开关与 `/policy-audit` 命令 |
| 不负责 | 不替代服务端鉴权；不拦截未登记的只读工具；不对读动作做统计或审计（`denyUnknownAction` 只拦未登记写）；不维护独立 hook 引擎 |
| 衔接点 | `tools/pre-execute`、`tools.guard`、`tools/result`、宿主 `userQuestions`、`ctx.commands`、`credentials-store-location`、`policy` 服务 |
| 详细设计依据 | [策略与审计详细设计](../../docs/design/plugins/forge-policy.md)（CORP-DSH-DESIGN-003） · [策略判定模型](../../docs/design/policy-model.md) · [分阶段实施计划 §5](../../docs/plans/2026-11-19-policy-minimal-gates.md#5-分阶段实施) · [实测边界](../../docs/design/verification/forge-policy.md) |

## 目录结构与核心入口

| 路径 | 职责 |
|---|---|
| `src/index.mjs` / `src/installer.mjs` | Host 插件入口与宿主钩子/服务装配（拒绝重复挂载；缺少 `tools.guard` 或无效目录时 fail-closed） |
| `src/catalog.mjs` / `src/classify.mjs` / `src/config.mjs` | 写动作目录编译（仅接受 `action`/`target`/`category`，拒绝未知键与旧键）、动作分类表与配置校验 |
| `src/pipeline.mjs` / `src/gate.mjs` | 判定流水线装配与一次性收据/执行前 `recheck` 屏障 |
| `src/confirm.mjs` / `src/reuse.mjs` / `./delegation` 导出 | 宿主 `userQuestions` 确认卡片（默认超时 `120000` ms）、主会话代问与进程内 LRU（≤32 条）允许决策复用 |
| `src/content-rules.mjs` / `src/content-scan.mjs` / `src/process-rules.mjs` | P2 内容闸（9 条内置规则、256 KiB 跨字段预算）、`ctx.policy` 只读内容扫描公开端口（`heluo.policy.content-scan.v1`）与 P3 流程闸（保护分支、强制推送、验收小节、评审来源） |
| `src/store-protection.mjs` | IAM 凭据存档与取票命令拦截守卫（消费 `credentials-store-location`，发生在目录解析之前） |
| `src/paths.mjs` / `src/path-sources.mjs` | 受保护路径归一化与包含判定（默认 9 类敏感文件名 + 追加根） |
| `src/audit.mjs` / `src/audit-query.mjs` / `src/audit-command.mjs` | `memory`（默认缓冲 1000 条）与 `file`（按天 JSONL、保留 `keepDays` 天）审计落点及 `/policy-audit [N]` 只读命令 |
| `src/org-policy.mjs` / `src/observe.mjs` | `heluo.policy.org.v1` Ed25519 组织策略信封验签（只能收紧不能放宽）与默认关闭的有界过程观察 |
| `src/iam-consumer*.mjs` / `src/isolated-testing.mjs` | 私有 IAM 隔离许可算法及本地 SDK-shaped 显式测试入口（普通 `apply` 不启用） |

## 当前实现机制

| 机制 | 行为与约束 |
|---|---|
| 判定流水线 | `resolve → identity → audit → receipt` 常开；开启的开关按 `denyUnknownAction → denyHumanRecord → protectPaths → process → content → confirm` 顺序在审计前插入；关闭的开关不进流水线、不多写审计 |
| 身份与子代理 | 登记动作须从宿主 IAM 视图解析 `actor`（缺失即拒并引导至「设置 → 账号」）；子代理继承父会话身份，需要确认时由存活主会话根代问，找不到唯一存活根报 `POLICY_CONFIRM_DELEGATED` |
| 内容闸（`contentGate`） | 按动作声明字段扫描正文，跨字段共享 256 KiB 预算；私钥与云长期密钥为 HARD 不可确认直接拒，连接串/常见令牌可确认，`.env`/内网地址/绝对路径/超长 base64 仅记录；正文不可读放行并记 `content:unreadable`（不复用）；扫描异常报 `POLICY_CONTENT_SCAN_FAILED`；命中值与正文均不入审计/卡片，仅留首尾 4 字符脱敏摘录 |
| 确认卡片与超时 | 一次 `ask` 每题固定标签「允许本次写入 / 取消本次写入」，动作确认与内容风险同时成立时分两题提交；无 `userQuestions` 服务时 fail-closed 报 `POLICY_CONFIRM_UNAVAILABLE`；超时（`confirmation.timeoutMs`）报 `POLICY_CONFIRM_TIMEOUT` 并 abort 挂起询问 |
| 错误码体系 | `POLICY_CONTENT_HARD`、`POLICY_CONTENT_SCAN_FAILED`、`POLICY_CONFIRM_DENIED`、`POLICY_CONFIRM_TIMEOUT`、`POLICY_CONFIRM_UNAVAILABLE`、`POLICY_CONFIRM_INVALID_ANSWER`、`POLICY_CONFIRM_DELEGATED`、`POLICY_CONFIRM_ERROR`；码落在结构化结果与审计中，用户文案不拼码 |
| 审计与最小化 | 放行前 `audit.begin`、执行后 `audit.settle`；写入失败中止本次调用，绝不静默回落 `memory`；存在未结清缺口时阻断下一次受控写（由 `auditGaps()`/`acknowledgeAuditGaps()` 处理）；禁用字段（`arguments`/`content`/`stdout`/`stderr`）直接报错，路径仅留尾 4 段 |
| 凭据存档保护 | `src/store-protection.mjs` 消费 `credentials-store-location` 发布的实际数据/密钥目录，在目录解析前拦截 `read`/`glob`/`grep`/`bash` 等工具对存档目录的直接读取/改写及 `auth token` 取票命令；仅覆盖调用期可见参数，不覆盖运行期脚本拼装路径 |
| 受保护路径 | `protectPaths` 开启后在会话工作区内拦截 9 类敏感文件（`.env`、`.env.*`、`*.pem`、`*.key`、`id_rsa*`、`.npmrc`、`.netrc`、`credentials*`、`*.p12`）及追加根；暴露 `protectedPaths()`、`checkPath()`、`judgePath()`；工作区不可得或符号链接循环时 fail-closed |
| 命令面与审计查询 | `policy.registerCommand` 为经本包登记的命令复用同一判定与审计屏障；宿主提供 `ctx.commands` 时注册只读 `/policy-audit [N]`（默认 20、上限 200），按新到旧展示 8 列摘要，不写审计、不改状态 |
| 生命周期 | 卸载撤销 guard、监听器与服务；等待期间卸载/取消仍拒绝旧调用；已获准但结果未明留 `unknown` 缺口，不伪造完成、不重放；**不提供 fail-open、通用 `run(command)` 或正则黑名单式保证** |

## 规则开关与交付边界

- **语义开关**：`denyUnknownAction`、`denyHumanRecord`、`protectPaths` 默认关闭、可独立开启、只收紧权限、依赖不可用时 fail-closed。`gitee.review.record`（`forge_gitee_review_record`）在 `denyHumanRecord` 开启后拒绝；命令面人工记录恒由 `POLICY_COMMAND_ACTION_RESERVED` 拒绝。
- **动作确认与流程闸**：`confirmPush` 仅对 `gitee.git.push`、`confirmDopWrite` 仅对 `change.clarification.write` 弹确认卡；`enforceProcessRules` 开启后先过硬规则（直接拒绝）与软规则（并入确认卡）。依赖 DOP 变更状态与计划状态的两条规则（`change-in-progress`、`plan-confirmed`）在事实源注入前不参与判定；其余配置面见[分阶段实施计划 §5](../../docs/plans/2026-11-19-policy-minimal-gates.md#5-分阶段实施)。
- **专家外发**：共享目录登记 `expert.dispatch`（目标 `expert`）与 `expert.followup`（目标 `expert-task`）。两者始终校验当前 IAM 会话、扫描任务正文及只读引用，并使用原生会话确认通道每次确认；七条研发规则全部关闭也不关闭这些门禁。未登记、硬内容命中、扫描不完整、取消或卸载时拒绝，正文及引用值不进入审计。真实传输必须位于 `policy.executeAction` 的执行回调内；不提供 `decideEgress` 或独立确认票据服务。当前证据覆盖本地回归，真实企业环境待验。
- **IAM 隔离许可实验入口**：[私有算法](src/iam-consumer.mjs)、[合成工具/命令入口](src/iam-consumer-tools.mjs)、[合成模型入口](src/iam-consumer-models.mjs)与[显式测试入口](src/isolated-testing.mjs)为本地 SDK-shaped 局部验证实现，普通 `apply` 不启用、不改默认模型、不接真实提供方；具体验证证据见[实测边界](../../docs/design/verification/forge-policy.md)。

## 验证

```sh
pnpm --filter @heluo/forge-core-policy test
```

## 边界

- 门禁只约束**经工具调用的正常路径**：同权进程内代码（同进程 JS、直接调服务方法）可绕开本包，安全声明不覆盖此类绕过。
- 未登记的工具与只读动作默认不在受控写作用域，不查身份也不写审计；开启 `denyUnknownAction` 后仅额外拦截未登记写动作。
- `memory` 与 `file` 审计均为本地记录，企业审计留存落点获准前不得直接当作合规证据。
- 客户端策略不能替代服务端鉴权；本机管理员可修改配置，服务端须独立校验权限。
- 宿主没有全局命令拦截接缝，本包仅能约束**经 `policy.registerCommand` 登记**的命令。
