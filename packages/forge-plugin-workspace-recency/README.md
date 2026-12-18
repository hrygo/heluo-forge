# @heluo/forge-plugin-workspace-recency

状态：可用

> 关联设计：[最近会话工作区前置插件详细设计](../../docs/design/plugins/forge-workspace-recency.md) · 关联规范：[DSH 插件高阶规范](../../docs/engineering/dsh-plugin-conventions.md)

`@heluo/forge-plugin-workspace-recency` 是随员工包交付的 DSH Host 插件。它监听宿主的用户消息事件，并在插件激活时异步读取会话摘要，通过宿主公开的 `workspaceRegistry.insertBefore` 把最近活跃会话所属的工作区移动到工作区持久化顺序的最前面。插件不修改 DSH 本体，不包含浏览器半，不新增、修改或删除工作区、会话与消息数据。

## 运行边界

- 只调整工作区列表顺序：调用 `ctx.workspaceRegistry.insertBefore(workspaceId, frontWorkspaceId)`；不写入工作区标题、会话归属、归档或置顶状态。
- 用户消息驱动：只处理 `session/event` 中 `user/message` 且 `data.source.kind === 'user'` 的事件；忽略 `subagent` 与 `side` 隐藏会话、已归档会话、不属于任何工作区的会话与已位于首位的工作区。重排任务真正执行时会再次检查会话是否已归档。
- 启动同步：插件激活时异步经 `sessionController.list` 读取会话摘要，带 10 秒可中止超时；读取不占用串行写队列，用户消息到达时取消并放弃尚未完成的启动结果。读取完成后重新读取当前工作区顺序，只把最近活跃会话所属的工作区入队一次前移；忽略 `blank`、已归档以及 `origin` 为 `subagent` / `side` 的会话，`rewind` 与其他会话照常计入。启动同步只执行一次，失败仅记录告警且不影响后续消息驱动。
- 串行与回收：重排写入在插件内按到达顺序串行执行；插件停用或卸载时移除事件监听、中止启动同步并丢弃未执行任务。
- 能力准入：`workspaceRegistry.list`、`workspaceRegistry.insertBefore`、数组类型的 `workspaceRegistry.archivedSessionIds`、`sessionController.list` 与事件监听能力缺失时激活失败并抛出 `WORKSPACE_RECENCY_HOST_CAPABILITY_UNAVAILABLE`。整个 Cordis 服务缺失时由宿主 `inject` 使插件保持待定（PENDING），不会进入自定义错误分支。
- 失败可见：单次重排或启动同步失败只记录固定错误码、异常名与经脱敏限长的消息（去除路径、不透明标识与换行），不阻塞宿主与其他会话操作。
- 手动排序：工作区拖动直接改写宿主持久化顺序；下一次符合条件的用户消息或插件重新启用/应用重启时会按最近会话再次前移。停用本插件后不再自动调整，保留当前顺序，不会恢复此前的历史顺序。

## 目录结构

- `src/index.mjs`：Cordis Host 装配入口与能力准入。
- `src/recency.mjs`：监听、启动同步（异步读与超时取消）、串行写队列与销毁逻辑。
- `src/plan.mjs`：用户消息事件判定、隐藏会话判定、会话归属与最近活跃工作区计算的纯函数。
- `src/errors.mjs`：插件错误类、固定错误码与失败日志脱敏。
- `docs/DETAIL.zh.md` / `docs/DETAIL.md`：面向终端用户的插件详情页。
- `cordis.patch.yml`：由企业底座约束装配的补丁行。

## 验证与未验项

- `状态：可用` 仅表示当前已通过包内离线用例（`node --test packages/forge-plugin-workspace-recency/test/*.test.mjs`）与仓库静态核验，不代表已在真实宿主或目标终端验收。
- 仓库 `.dsh-version` 锁定的 DSH 宿主上的真实装载、启动同步超时/取消、侧边栏 `order` 帧即时重排与停用清理尚未实测；接口核验依据上游工作副本源码静态读取，见设计文档与实现与验证记录。
