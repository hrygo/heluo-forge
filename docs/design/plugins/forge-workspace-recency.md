# 最近会话工作区前置插件详细设计

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-DESIGN-037 |
| 文档名称 | 最近会话工作区前置插件详细设计 |
| 版本 | V0.2 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 负责 | 平台组（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-18 |
| 门禁 | 设计：逐模块设计索引登记；上线：真实 DSH 宿主装载、启动同步、侧边栏与工作区选择器即时重排及停用清理实测；安装：安装后核验 `heluo-workspace-recency-gate` / `heluo-workspace-recency` |
| 模块状态 | 可用（离线用例与静态核验通过；真实宿主尚未实测） |

> 编制依据：上游 DSH 工作副本（`0.3.0-rc.4`）的 `packages/workspace/workspace/src/index.ts`、`packages/api/workspace-controller/src/feed.ts`、`packages/api/session-controller/src/index.ts`、`packages/api/session-controller/src/list.ts`、`packages/api/session-controller/src/types.ts`、`packages/core/session/src/types.ts`、`packages/client/ui-workspace/src/client/tree.ts` 与 `WorkspacePicker.tsx` 源码静态读取（2026-12-18），以确认 `workspaceRegistry.list` / `insertBefore` / `archivedSessionIds`、`sessionController.list`、`SessionSummary` / `Session.header` 的 `origin` 字段、`session/event` 与工作区顺序帧的语义；仓库 `.dsh-version` 锁定 `0.3.0-rc.2`，本机没有该版本宿主可执行，真实宿主装载与渲染未实测。Forge 现有插件对 `workspaceRegistry` 与 `session/event` 的使用先例见 `packages/forge-plugin-xiaoyuan/src/dsh-runtime.mjs` 与 `packages/forge-plugin-experts/src/native-host.mjs`。
>
> 关联文档：[总体架构](../../architecture/platform-architecture.md)、[需求基线](../../requirements/requirements-baseline.md)、[逐模块设计索引](../README.md)、[DSH 插件高阶规范](../../engineering/dsh-plugin-conventions.md)。

## 1. 结论

员工在工作区之间切换时，侧边栏的工作区列表按 Host 持久化顺序展示，新工作区前置、其余位置由手动拖动决定，最近有会话活动的工作区不会自动靠前。本设计新增随员工包交付的 DSH Host 插件 `@heluo/forge-plugin-workspace-recency`，在不修改 DSH 本体、不替换宿主侧边栏界面的前提下，通过宿主公开的 `workspaceRegistry.insertBefore` 把最近活跃会话所属的工作区移动到工作区顺序首位。

插件由两条路径触发：用户会话消息事件到达时立即前移该会话所属工作区；插件激活时在写队列之外异步读取一次会话摘要，把最近活跃会话所属工作区前移。插件只写工作区顺序，不改变工作区内会话排序、归档、置顶或会话内容。停用插件后不再自动调整，保留当时的当前顺序。

## 2. 目标与非目标

### 2.1 目标

| 目标 | 可观察结果 |
|---|---|
| 默认按最近会话活跃前置工作区 | 在某个工作区的会话中发送用户消息后，该工作区移动到工作区列表首位；刷新或重开应用后顺序保持 |
| 激活时同步历史活跃 | 插件激活或应用启动后，最近有非空白、未归档、可见会话的工作区位于列表首位，只产生一次必要写入；扫描不阻塞消息重排 |
| 不破坏宿主既有状态 | 工作区记录、会话归属、会话排序、归档与置顶设置均不改变；仅 `workspaceIds` 顺序变化 |
| 宿主界面即时反映 | `insertBefore` 写入经工作区存储域变更触发 `workspace-controller` 顺序帧，已打开的侧边栏与工作区选择器即时重排 |
| 可停用与失败可见 | 插件在「设置 → 插件」停用后监听移除；宿主能力缺失时激活失败并给出原因；单次重排或启动同步失败记录脱敏告警而不阻塞宿主 |

### 2.2 非目标

- 不修改 DSH 本体、不新增 fork、不替换 `sidebar.workspaces` 槽位或 `WorkspaceBrowser` 界面。
- 不扩展 `workspace-controller` 接口、不新增工作区字段、不改存储域版本或数据迁移。
- 不提供独立的工作区排序模式开关或设置界面；停用或启用本插件即切换是否自动调整。
- 不调整工作区内部会话排序、树形工作区分组，也不为工作区选择器维护独立顺序。
- 不处理工作区置顶、收藏或跨账号同步。

## 3. 需求与依赖

| 需求/验收 | 关系 | 说明 |
|---|---|---|
| [需求基线](../../requirements/requirements-baseline.md) §2.1 S1、S2、S9 | 约束 | 面向三端桌面应用员工的侧边栏使用体验增强；不新增业务范围，范围仍以需求基线 §2 为唯一真源 |
| [需求基线](../../requirements/requirements-baseline.md) §2.1 S6、REQ-17 | 支撑 | 作为桌面扩展登记并随员工包交付，由企业底座能力门控，员工可在「设置 → 插件」独立启停 |
| [需求基线](../../requirements/requirements-baseline.md) §2.2 N7 | 约束 | 不修改 DSH 核心，只调用宿主公开服务与事件 |
| 本设计 §2.1 目标与 §8 失败模式 | 验收 | 离线验证范围见 §10 与「实现与验证记录」；真实宿主待验项见 §12 |

| 依赖 | 类型 | 版本约束 | 缺失时的行为 |
|---|---|---|---|
| `@heluo/forge-enterprise-bundle` | 包（必需 peer） | `workspace:*`，出包钉精确底座版本 | 补丁行由底座能力组门控，不加载插件 |
| `ctx.workspaceRegistry`（`list`、`insertBefore`、`archivedSessionIds`） | 宿主 Cordis 服务 | 仓库根 [.dsh-version](../../../.dsh-version) 锁定版本；接口语义按编制依据静态核验 | 整个服务缺失时 Cordis `inject` 使插件停在 PENDING，不调用 `apply`；服务存在但方法缺失、`archivedSessionIds` 缺失/非数组或读取抛错时抛出 `WORKSPACE_RECENCY_HOST_CAPABILITY_UNAVAILABLE` |
| `ctx.sessionController.list` | 宿主 Cordis 服务 | 同上 | 整个服务缺失时 Cordis `inject` 停在 PENDING；服务存在但 `list` 缺失时激活抛出 `WORKSPACE_RECENCY_HOST_CAPABILITY_UNAVAILABLE`；运行期启动同步失败仅记录告警 |
| `session/event` 事件 | 宿主 Cordis 事件 | 同上 | 宿主缺少 `ctx.on` 时激活抛出 `WORKSPACE_RECENCY_HOST_CAPABILITY_UNAVAILABLE` |
| Cordis `inject`（`workspaceRegistry`、`sessionController`） | 宿主注入机制 | Cordis 4.x 声明式注入 | 注入服务整体缺失时插件保持 PENDING，不进入自定义错误路径；该行为由插件声明本身决定，无法在 `apply` 内捕获 |

本插件不声明发布配置键、不读取企业配置或凭据。

## 4. 扩展形态与边界

| 项 | 内容 |
|---|---|
| 形态 | Host 插件（无浏览器半） |
| 运行位置 | 本机 DSH Host 进程 |
| 目标 DSH 与 SDK | 仓库根 [.dsh-version](../../../.dsh-version) 锁定的发行版本；接口语义按编制依据中 2026-12-18 的源码静态核验，`engines.dsh` 下限见包清单 |
| 使用的 seam 或服务 | `workspaceRegistry.list`、`workspaceRegistry.insertBefore`、`workspaceRegistry.archivedSessionIds`、`sessionController.list`、`session/event`、`ctx.effect` |
| 不修改的核心 | DSH 本体、工作区存储域与协议、`@heluo/forge-enterprise-bundle` |

工作区顺序的权威真源仍是宿主 `workspaceRegistry` 的持久化状态（需求与会话状态的单一真源不变）；插件只通过公开写方法提交一次合法的前移操作，不直接读写存储域，也不在客户端缓存排序结果。

## 5. 接口与配置

插件无配置项，导出面如下：

```js
export const name = 'forge-workspace-recency';
export const inject = ['workspaceRegistry', 'sessionController'];
export function apply(ctx); // 通过 ctx.effect 挂载监听与启动同步，返回清理函数或由 effect 回收
```

补丁层 `cordis.patch.yml` 将一个组 `heluo-workspace-recency-gate` 插入当前 profile，组内行 `heluo-workspace-recency` 指向 `@heluo/forge-plugin-workspace-recency`，组门控声明 `forgeEnterpriseBase` 与 `forgeEnterpriseBase@0.1.0`。安装器 `scripts/init-enterprise-plugin.mjs` 的 `verifyFoundationDump` 对同一组 ID 与子行做安装后核验：选中扩展时要求门控组依赖当前底座版本且包只装配一次；未选中时拒绝残留门控行；`inactiveStandalone` 按旧版本门控或字面量停用放行。

启动同步超时使用 `src/recency.mjs` 内的固定常量 `STARTUP_SYNC_TIMEOUT_MS = 10_000`（10 秒），控制器的工厂函数允许测试注入更短的超时值，不属于宿主配置项。

## 6. 权限、凭据与数据

| 项 | 处理方式 | 生命周期 | 失败时 |
|---|---|---|---|
| 凭据 | 不读取、不保存 | — | — |
| 用户数据 | 仅读取工作区列表、归档会话集合、会话摘要中的 `sessionId`、`updatedAt`、`blank`、`origin`，以及事件会话的 `id` 与 `header.origin` | 进程内即时使用，不落盘、不缓存 | 读取失败或返回畸形结构时按空数据/无操作处理，不崩溃；调用本身抛出时记录告警 |
| 写入 | 仅调用 `workspaceRegistry.insertBefore(workspaceId, frontWorkspaceId)` | 一次任务一次写入；已在首位或工作区不足两个时不写 | `WorkspaceOrderInvalidError` 视为并发删除后的无害跳过；其他错误告警后继续处理后续事件 |
| 日志 | 仅输出固定前缀 `forge-workspace-recency:`、固定错误码、异常名与经脱敏限长的消息；消息去除盘符、UNC/绝对/相对路径片段、UUID 与不透明标识、换行和控制字符，截断到 160 字符，保留原始 `error.name` 以辨识未知异常 | 宿主日志 | 上报函数自身抛错被吞掉，不污染串行队列 |

日志不输出路径、会话内容、会话标识、令牌或宿主原始 `error.message`。`reportFailure` 接收脱敏后的 `{code, name, message}` 记录；入口与运行时模块均不直接读取宿主异常的 `message` 字段。

## 7. 流程

```mermaid
flowchart TD
  A[用户消息事件 session/event] --> B{type=user/message 且 source.kind=user?}
  B -->|否| Z[忽略]
  B -->|是| C{session.header.origin 为 subagent/side?}
  C -->|是| Z
  C -->|否| D[取消/放弃进行中的启动同步读取]
  D --> E{事件到达时已归档?}
  E -->|是| Z
  E -->|否| F[进入串行写队列]
  F --> G{任务执行时会话已归档?}
  G -->|是| Z
  G -->|否| H[读取当前顺序并定位归属工作区]
  H -->|无归属| Z
  H -->|已在首位或工作区不足两个| Z
  H -->|其他| I[insertBefore 移到首位]
  I --> J[宿主发布 order 帧，侧边栏与选择器同步重排]
```

启动同步流程：插件激活并完成准入后，先在写队列之外异步启动一次会话摘要读取。激活时工作区不足两个则不读取；否则在独立 `AbortController` 下调用 `sessionController.list({}, signal)`，并设置 10 秒超时。读取期间用户消息事件到达或插件停用会中止信号并放弃尚未完成的读取；超时、读取失败记录 `WORKSPACE_RECENCY_REORDER_FAILED` 告警（超时异常名为 `TimeoutError`），取消或停用不告警。读取完成后重新读取 `workspaceRegistry.list()` 当前顺序与 `archivedSessionIds`（不使用 `await` 前的快照），排除 `blank: true`、已归档以及 `origin` 为 `subagent` / `side` 的会话，按各工作区 `sessionIds` 内最大 `updatedAt` 选出最近活跃工作区；时间相同保留当前顺序靠前者。目标工作区不在首位时只向串行写队列入队一次 `moveToFront`；若期间已有用户消息到达，已入队的启动任务因启动取消标志而被跳过。工作区不足两个时不读取会话摘要。

隐藏会话口径：上游 `SessionSummary` 暴露 `origin?: 'subagent' | 'side' | 'rewind'`（`packages/api/session-controller/src/types.ts`，`list.ts` 从 header 复制），`Session.header.origin` 同步暴露同一分类（`packages/core/session/src/types.ts`）；上游侧边栏 `ui-workspace/src/client/tree.ts` 的 `sessionVisible` 隐藏 `subagent` 与 `side`，并把 `rewind` 按普通会话展示。插件因此在启动摘要（`summary.origin`）与消息事件（`session.header.origin`）两条路径都忽略 `subagent` / `side`，`rewind` 与未标注来源的会话照常计入。不臆造上游未暴露的字段。

并发与退出：所有重排写入在插件内按到达顺序串行执行，每个任务执行时重新读取当前顺序与归档集，因此连续消息最终停留在最后收到消息的工作区；启动摘要读取不进入该写队列，挂起或慢响应不会阻塞用户消息重排，用户消息到达也会取消并放弃旧启动结果，避免旧快照覆盖新顺序。`insertBefore` 在宿主内部亦为串行写。插件停用或卸载时移除 `session/event` 监听、中止未完成的会话摘要读取并丢弃尚未执行的任务。若工作区在列表读取与写入之间被删除，宿主抛出 `WorkspaceOrderInvalidError`，插件将其视为无害并发并跳过。

多窗口与界面同步：工作区顺序的唯一真源是 Host 的 `workspaceRegistry` 持久化状态。上游 `workspace-controller` 的 `WorkspaceFeed` 监听工作区存储域变更，向所有已连接 follower 发布 `baseline` 与 `order` 帧；各窗口的侧边栏与工作区选择器（`WorkspacePicker` 通过 `useWorkspaces` 订阅同一 `WorkspaceSnapshot`）共用该 Host 顺序并随顺序帧同步变化。插件不维护按窗口区分的状态或客户端缓存。

手动拖动与停用：宿主没有区分“默认排序”与“用户手动排序”的独立模式，工作区拖动直接改写持久化顺序。本插件遵循“默认前置”语义，下一次符合条件的用户消息、插件重新启用或应用重新启动（激活同步）时会再次按最近会话前移。停用插件后不再自动调整，保留停用时的当前顺序，不会恢复此前的历史顺序；重新启用后启动同步会再次执行。

## 8. 失败模式

| 场景 | 行为 | 用户可见结果 | 是否可重试 |
|---|---|---|---|
| 整个 `workspaceRegistry` 或 `sessionController` 服务缺失 | Cordis `inject` 使插件停在 PENDING，不调用 `apply`，不抛出自定义错误 | 插件未激活，等待宿主服务可用 | 服务可用后由宿主重新装配 |
| 服务存在但 `list` / `insertBefore` / `sessionController.list` / `ctx.on` 缺失，或 `archivedSessionIds` 缺失、非数组、读取抛错 | `apply` 抛 `WORKSPACE_RECENCY_HOST_CAPABILITY_UNAVAILABLE`，不挂载监听 | 插件详情或宿主日志显示激活失败原因 | 升级宿主或修复部署后重新启用 |
| 启动同步读取会话摘要超时 | 中止读取，记录 `WORKSPACE_RECENCY_REORDER_FAILED` 告警（异常名 `TimeoutError`），继续挂载消息监听 | 工作区顺序保持不变，后续发消息仍可前置 | 下次激活重试 |
| 启动同步读取会话摘要失败或调用同步抛错 | 记录脱敏告警，继续挂载消息监听 | 工作区顺序保持不变，后续发消息仍可前置 | 下次激活重试 |
| 启动同步进行中收到用户消息或插件停用 | 中止并放弃启动结果，不告警；用户消息立即按串行队列重排 | 最终顺序反映最新用户消息 | — |
| `list()` / `sessionController.list` 返回畸形结构 | 按空工作区列表或空摘要列表处理，不崩溃、不写入；调用抛出时记录告警 | 无异常提示，后续消息仍可处理 | — |
| 单次 `insertBefore` 写入失败 | 记录脱敏告警，队列继续处理后续事件 | 当次未前置 | 下次用户消息重试 |
| 事件到达后、任务执行前会话被归档 | 任务执行时再次检查归档集并跳过 | 无变化 | — |
| 日志上报函数自身抛错 | 吞掉异常，串行队列继续运行 | 当次告警缺失 | 不适用 |
| 工作区或锚点在写入前被删除 | 捕获 `WorkspaceOrderInvalidError` 并跳过，不告警 | 无异常提示 | 无需重试 |
| 工作区仅一个、会话无归属、会话已归档、隐藏 `side`/`subagent` 会话、事件非用户消息 | 忽略，不产生写入 | 无变化 | — |
| 插件停用 | 移除监听、中止启动同步、丢弃待执行任务 | 不再自动调整，保留停用时的持久化顺序 | 重新启用后启动同步重新执行 |

## 9. 可观测性

不新增遥测事件与网络请求。成功路径不输出日志。失败经 Host 日志或 `console.warn` 输出固定前缀 `forge-workspace-recency:`、固定错误码、异常名与脱敏后的消息；消息最长 160 字符，去除换行、控制字符、路径片段与不透明标识，未知异常保留 `error.name`。`reportFailure` 自身异常不影响队列。

## 10. 测试矩阵

| 层级 | 覆盖 | 命令 |
|---|---|---|
| 单元 | 纯函数：用户消息判定、隐藏会话来源判定、归属工作区、最近活跃工作区选择与平局、空白/归档/隐藏/畸形摘要排除、`rewind` 计入、畸形工作区行 | `node --test packages/forge-plugin-workspace-recency/test/plan.test.mjs` |
| 单元 | 失败脱敏：路径/换行/UUID/不透明标识移除、长度上限、未知异常名保留、固定错误码 | `node --test packages/forge-plugin-workspace-recency/test/errors.test.mjs` |
| 单元 | 控制器与装配：准入失败（含 `archivedSessionIds` 缺失/畸形/抛错）、启动同步前移与跳过、启动读取不阻塞用户消息、扫描挂起/超时/取消与迟到结果丢弃、await 后重新读取当前顺序、执行期归档复查、隐藏会话与会话事件过滤、非用户/归档/无归属忽略、畸形返回结构不崩溃、连续消息串行、竞争删除跳过、写入失败脱敏告警与队列继续、上报函数抛错不阻断、启动同步失败降级、销毁清理与中止 | `node --test packages/forge-plugin-workspace-recency/test/controller.test.mjs` |
| 包形态 | 清单字段、文件清单、补丁层门控、README 状态与验证边界、i18n 对称、P10 详情页与停用语义、模块边界、日志边界与变异证明 | `node --test packages/forge-plugin-workspace-recency/test/package-shape.test.mjs` |
| 仓库契约 | 扩展登记表、构建配置、发布配置 Schema、包依赖边界、品牌图标闭包、显示元数据、安装器门禁核验与草稿清理 | `node --test tests/env-contract.test.mjs tests/build-employee-package.test.mjs tests/forge-enterprise-dependencies.test.mjs tests/brand-assets-closure.test.mjs tests/plugin-display-metadata.test.mjs tests/init-enterprise-plugin.test.mjs tests/upload-draft-release.test.mjs` |
| 包内全量 | 上述包内全部用例 | `node --test packages/forge-plugin-workspace-recency/test/*.test.mjs` |

## 11. 打包、升级与回退

- 包名 `@heluo/forge-plugin-workspace-recency`，入口 `src/index.mjs`，单包无构建步骤，`files` 随包携带 `src`、`docs`、`locale`、`icon.svg`、`cordis.patch.yml` 与 `README.md`。
- 在 `services/forge-desktop/enterprise-config.mjs` 的 `DESKTOP_EXTENSIONS` 登记角色 `workspace-recency`，`zoneKey: false`（双网通用、无区域键、无配置键）；在 `deploy/build.json` 的 `build.desktopExtensions` 列出 `forge-plugin-workspace-recency`，安装后默认启用，可被员工在「设置 → 插件」停用。
- 升级随员工包版本替换包内容；无数据迁移。回退：从 `deploy/build.json` 的随包列表移除并重新出包，或员工本地停用插件；宿主原 `workspaceIds` 顺序继续有效。

## 12. 未决事项

| 问题 | 需要谁回答 | 影响 | 门禁 |
|---|---|---|---|
| 真实 DSH `.dsh-version` 锁定宿主上的装载、启动同步超时/取消、侧边栏 `order` 帧即时重排、工作区选择器同步及停用清理表现 | 平台组（目标机实测） | 决定能否宣称生产可用；当前仅有离线用例与上游源码静态核验 | 正式随包上线验收前 |
| 启动同步在会话量很大时的耗时与 10 秒超时阈值是否需调整，是否应等待应用就绪后再执行 | 平台组（目标机实测后评估） | 影响启动体验；当前实现为尽力而为、超时仅告警 | 目标机首次性能实测后、扩量前 |
| 手动拖动顺序会在下一次用户消息、插件重新启用或应用重启时被再次前置，是否符合员工预期 | 项目负责人 | 影响用户交互取舍；当前遵循默认前置语义，停用后不再调整 | 下一轮用户反馈评审或上线验收前 |

## 实现与验证记录

- 2026-12-18：实现 `packages/forge-plugin-workspace-recency/`，包括纯函数计划、失败脱敏、异步启动同步（脱离写队列、10 秒可中止超时、用户消息取消与迟到结果丢弃）、执行期归档复查、串行写队列与 Host 装配入口；同步扩展登记表、`deploy/build.json`、发布配置 JSON Schema（与声明一致）与仓库契约用例；为安装器补充 `heluo-workspace-recency-gate` 门禁核验及正反例。
- 离线用例：`node --test packages/forge-plugin-workspace-recency/test/*.test.mjs` 共 35 项全部通过（`plan` 8 项、`errors` 4 项、`controller` 19 项、`package-shape` 4 项），覆盖 §10 所列场景。
- 仓库检查：`node scripts/check-docs.mjs`、`node scripts/check-repo.mjs`、`node scripts/check-skills.mjs`、`node scripts/dsh-version.mjs check`、`node scripts/changelog.mjs check`、`node scripts/check-bundle-tarballs.mjs`、`node scripts/env-contract.mjs report` 与 `node scripts/env-contract.mjs schema` 均通过。
- 仓库契约用例：`tests/forge-enterprise-dependencies.test.mjs`、`tests/brand-assets-closure.test.mjs`、`tests/plugin-display-metadata.test.mjs` 共 44 项通过；`tests/upload-draft-release.test.mjs` 44 项通过、1 项跳过、0 项失败；安装器新增 3 项 workspace-recency 用例通过。本机 Windows 上存在与本次改动无关的既有环境失败：`tests/env-contract.test.mjs` 1 项与 `tests/build-employee-package.test.mjs` 19 项为 POSIX `mode 666`/权限位断言失败，`tests/init-enterprise-plugin.test.mjs` 11 项为 Windows 路径分隔符、权限位与 `.cmd` shim 解析等既有环境差异（该文件共 198 项通过、23 项跳过）。
- 未实测项：仓库 `.dsh-version` 锁定的 `0.3.0-rc.2` 真实宿主上的装载、启动同步超时/取消、侧边栏 `order` 帧即时重排、工作区选择器同步与停用清理尚未实测；接口依据上游 `0.3.0-rc.4` 工作副本源码静态读取，不声称目标宿主已验收。
- 变更碎片：当前所在分支为 `main`，尚无来源 Issue/PR 编号，`changelog.d/` 碎片待创建 PR、确定编号后按 `changelog-entry` 补齐；未修改 `CHANGELOG.md`。
