# 子方案 8：「交给 Agent」融合态升级与 DSH 聊天框直连联动规范

## 文档信息

| 项 | 内容 |
| --- | --- |
| 文档编号 | CORP-DSH-DESIGN-032H |
| 文档名称 | 子方案 8：「交给 Agent」融合态升级与 DSH 聊天框直连联动规范 |
| 版本 | V1.1.0 |
| 文档状态 | 已废止 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-30 |
| 门禁 | 已废止归档（双态外挂与 iframe 融合路线已于 PR #1201 撤销）；现行唯一架构真源见 [小原邮件原生集成主设计](../xiaoyuan-mail-native-integration.md)（CORP-DSH-DESIGN-040）与 [整合吸收统筹规划](../../plans/2026-12-27-dsh-mail-absorption-master-plan.md)（CORP-DSH-PLAN-051） |

> [!NOTE]
> **已废止归档**：双态外挂与 iframe 融合方案已于 PR `#1201` 撤销，本文仅保留历史参考与原始编号，不构成现行实施依据。现行小原邮件唯一架构真源为[小原邮件（Zy-Mail）DSH 原生集成与重构规划方案](../xiaoyuan-mail-native-integration.md)（`CORP-DSH-DESIGN-040`）及[整合吸收统筹规划](../../plans/2026-12-27-dsh-mail-absorption-master-plan.md)（`CORP-DSH-PLAN-051`）。

> 所属主设计：[Coremail「一壳两用」与双形态端到端闭环架构总方案](../coremail-dual-mode-architecture.md)（CORP-DSH-DESIGN-032 V1.0.0） · 对应阶段：Phase 1（融合态闭环增量） · 关联子方案：[子方案 4：小原 Work 内置融合、前端双态适配与安全隔离闭环](04-workspace-fusion-and-web-security.md)（CORP-DSH-DESIGN-032D）、[子方案 6：双制包流水线、门禁校验与三网全量验收矩阵](06-packaging-ci-and-verification-matrix.md)（CORP-DSH-DESIGN-032F）、[子方案 7：前端双态响应式布局、防双侧栏挤压与容器查询适配规范](07-responsive-layout-and-embed-adaptation.md)（CORP-DSH-DESIGN-032G） · 关联议题：`hrygo/heluo-forge#928`、上游 Coremail 套件 `#146`。

---

## 1. 背景、定位与升级边界

### 1.1 现状痛点与升级价值
当前上游 Coremail WebUI 已在邮件详情、附件、会话线程及每日日程引导等入口提供「交给 Agent」能力（共计 `AgentPromptAction` 5 处 + `DailyScheduleGuide` `PromptCopy` 6 处，其中 5 处为面向 Agent 的对话指令），但现有实现仅支持 `navigator.clipboard.writeText(prompt)` 复制提示词，要求用户手动切回对话窗口再粘贴发送。在独立浏览器或公网独立 APP（`?embed=desktop`）下，剪贴板复制是唯一合理路径；但在小原 Work 融合态（`?embed=dsh`）下，邮件工作台与 DSH 对话框同属一个桌面工作区，手动复制粘贴人为割裂了「读邮件 → 唤起 Agent 研判/拟稿」的高频闭环。

本子方案在**保持传统 Web 与独立 APP 态零回归**的前提下，为 `?embed=dsh` 融合态提供跨帧聊天框直连桥接：用户点击「交给 Agent」后，由宿主 `coremail-host` 自动切回对话视图、将结构化提示词安全填入 DSH 聊天输入框并聚焦，用户审阅或补充上下文后手动发送。

### 1.2 覆写范围与三形态行为矩阵

| 触发入口（上游 WebUI 真实调用点） | 提示词构造来源 | 融合态（`?embed=dsh` 且宿主能力就绪） | 独立 APP 态（`?embed=desktop`）与传统 Web 态 |
| --- | --- | --- | --- |
| `MailDetail.tsx` 单封邮件顶栏（非垃圾邮件） | `buildEmailAgentPrompt` | 经 `heluo-dsh-mail/v1` 直填 DSH 对话草稿并切回聊天框 | 保持 `navigator.clipboard.writeText` 复制（`✓ 已复制`） |
| `MailDetail.tsx` 全部附件汇总按钮（附件数 > 1） | `buildAllAttachmentsAgentPrompt` | 同上（直填 DSH 对话草稿并切回聊天框） | 保持剪贴板复制 |
| `MailDetail.tsx` 单个附件行按钮 | `buildAttachmentAgentPrompt` | 同上（直填 DSH 对话草稿并切回聊天框） | 保持剪贴板复制 |
| `MailDetail.tsx` 线程页签顶部按钮 | `buildThreadAgentPrompt` | 同上（直填 DSH 对话草稿并切回聊天框） | 保持剪贴板复制 |
| `ThreadDetail.tsx` 独立会话视图顶栏 | `buildThreadAgentPrompt` | 同上（直填 DSH 对话草稿并切回聊天框） | 保持剪贴板复制 |
| `DailyScheduleGuide.tsx` 4 项日程 `Instruction` + 手动引导 `manualVerifyPrompt` | `setup` / `change` / `pause` / `verify` / `manualVerifyPrompt` | 直填 DSH 对话草稿；仅交接成功时调用 `onTransferred?.()` | 保持剪贴板复制并调用 `onTransferred?.()` |
| `DailyScheduleGuide.tsx` 手动引导 `RECURRING_TASK`（无 `onTransferred`） | `RECURRING_TASK`（任务正文模板） | **显式保持剪贴板复制**（传 `disableDirectHandoff`），不切屏 | 保持剪贴板复制（`"已复制每次任务正文"`） |

> **显式排除项**：`SoftwareUpdateModal.tsx` 中的旧版 Web 升级迁移提示已在 `?embed=dsh` 与 `?embed=desktop` 下隐藏（见 [子方案 4 §3](04-workspace-fusion-and-web-security.md#3-唯一-webuidist-前端双态适配与-heluo-dsh-mailv1-桥接协议)），不纳入本次直连改造；垃圾邮件（`isSpam === true`）继续遵循既有守卫，禁止展示或触发任何「交给 Agent」入口；`RECURRING_TASK` 为手动粘贴到定时任务表单的正文模板，并非发给 Agent 的对话指令，故显式排除直连。

### 1.3 不可妥协的安全与体验红线
1. **严格「只填草稿，绝不自动发送」**：沿用 DSH 生态既有安全基线（与 `forge-plugin-devops`、`forge-plugin-devops-workbench`、`forge-plugin-experts` 保持完全一致），`coremail-host` 仅写入输入框草稿并聚焦，**严禁调用 `conversation.send()`、`.submit()`、`requestSubmit()` 或派发合成 `Enter` 键盘事件**，确保用户对每一条发往 Agent 的指令拥有最终审阅与发送控制权，由 CI 静态门禁与单测运行时 Spy 双层强制校验；
2. **已有及未知草稿防覆盖保护**：若目标 DSH 对话框已有未发送草稿，严禁静默覆盖，必须弹出明确确认（替换 / 追加 / 取消）；若宿主接口无法读取当前草稿（`canReadDraft === false`），则 `canAppendDraft = false` 且**严禁跳过确认直接覆盖**，必须弹出风险确认框（确认覆盖 / 复制到剪贴板 / 取消，禁用追加）；
3. **无损降级**：若宿主版本尚未支持直连能力、无可用对话输入框、载荷超长（`PAYLOAD_TOO_LARGE`）或握手超时，必须无缝回退至剪贴板复制（剪贴板亦受限时弹出只读 `<textarea>` 手动复制盒），绝不丢弃提示词或静默失败；
4. **IAM 撤权即熔断与全量清理**：当企业 IAM 授权撤销或受管租约失效（`isActive() === false`）时，宿主立即拒绝任何在途或新发起的交接请求，取消等待计时器、解除 `sidebarRightRef.mounted` 订阅、关闭确认弹窗、销毁展示中的 Toast、清空 `lastMailContext` / `pendingReturnContext` 并释放单在途锁，绝不向对话框写入数据或残留已撤权用户的邮件标题。

### 1.4 备选方案考量与权衡

| 决策维度 | 选定方案 | 备选方案（已评估并拒绝） | 拒绝理由与权衡 |
| --- | --- | --- | --- |
| **跨帧通信通道** | 复用既有同源 `heluo-dsh-mail/v1` `postMessage` | ① `BroadcastChannel`；② URL Deep-Link 重载；③ 经本地后端 HTTP 中转 | ① `BroadcastChannel` 缺乏 `event.source` 帧级来源校验，无法隔离同源下的其他子帧或页签；② URL 重载会破坏邮件阅读态与 SSE 连接；③ 后端中转凭空增加服务端状态与跨进程延迟。复用 `heluo-dsh-mail/v1` 零新增传输层且天然绑定 `iframeRef.current.contentWindow`。 |
| **执行边界** | 只填对话草稿并聚焦，由用户手动发送 | 经 MCP/Tool 直接调用 Agent 并自动发送 | 外部邮件正文属于不可信输入（存在间接 Prompt Injection 风险），自动发送将绕过人工审阅并违背 DSH 全部现有插件（`devops` / `devops-workbench` / `experts`）的草稿写入基线。 |
| **专家绑定会话策略** | 写入当前活跃会话草稿（含 `LOCKED_BOUND`），提示用户确认目标会话 | 强制新建本地主助手会话再写入 | 用户可能正主动与合规/法务/研发等专业专家对话并希望直接移交该封邮件；强行新建会话会割裂上下文并产生大量垃圾空会话。 |
| **冲突弹窗宿主归属** | 统一托管于宿主 `shell.overlay` 槽位 | 在邮件 `iframe` 内部弹窗 | 切屏后 `main` 面板可能被卸载，子帧内弹窗无法在阶段 C（挂载后复核）展示，且宿主 `shell.overlay` 可与「返回邮件」Toast 共享同一生命周期与主题体系。 |

---

## 2. 跨帧桥接协议扩展（`heluo-dsh-mail/v1`）

在 [子方案 4 §3](04-workspace-fusion-and-web-security.md#3-唯一-webuidist-前端双态适配与-heluo-dsh-mailv1-桥接协议) 既有 `heluo-dsh-mail/v1` 同源 `postMessage` 协议基础上，采用**向后兼容的可选字段与新增消息类型**扩展，旧版宿主与旧版 WebUI 双向互不破坏。所有宿主向子帧回推的 `postMessage` **必须显式指定 `targetOrigin = window.location.origin`**，严禁使用 `"*"`。

### 2.1 能力协商（`sync` 扩展）
宿主 `scripts/lib/coremail-host/mail-panel-bridge.mjs` 响应子帧 `ready` 握手或增量同步时，在 `sync` 载荷中追加可选 `capabilities` 对象：

```ts
// Host -> Iframe
interface SyncMessage {
  protocol: "heluo-dsh-mail/v1";
  type: "sync";
  theme: "light" | "dark";
  locale: string;
  topClearancePx: number;
  hostSidebarCollapsed?: boolean; // 子方案 7
  capabilities?: {
    agentHandoff?: boolean; // 为 true 时表示宿主已启用聊天框直连能力
  };
}
```

- **缺省语义**：若旧版宿主未发送 `capabilities.agentHandoff` 或其值为 `false`，WebUI 自动退回原有剪贴板复制逻辑，按钮文案与交互与独立态保持一致。

### 2.2 交接请求、即时受理回执与最终结果契约
为消除「用户阅读草稿冲突弹窗耗时超过前端超时阈值」的竞态，协议采用**两阶段回执**（即时 `Ack` + 最终 `Result`）：

```ts
// Iframe -> Host
interface HandoffToAgentMessage {
  protocol: "heluo-dsh-mail/v1";
  type: "handoffToAgent";
  requestId: string; // 子帧生成的单次唯一 ID（如 crypto.randomUUID()），用于幂等去重与回执关联
  sourceKind: "email" | "thread" | "attachment" | "all_attachments" | "daily_schedule";
  prompt: string; // 待写入对话框的结构化提示词（trim 后非空，UTF-16 长度 <= 16384 字符）
  meta?: {
    title?: string;      // 用于宿主冲突确认弹窗或 Toast 展示（经清洗并截断至 <= 120 字符）
    emailId?: number;    // 可选，用于「返回邮件」复用 navigate 深链回跳
    threadId?: string;
    attachmentId?: number;
  };
}

// Host -> Iframe（宿主通过 §2.3 全部校验后立即同步回推，用于取消前端握手超时）
interface HandoffToAgentAckMessage {
  protocol: "heluo-dsh-mail/v1";
  type: "handoffToAgentAck";
  requestId: string;
  status: "accepted" | "awaiting_confirmation";
}

// Host -> Iframe（交接最终落地、取消或拒绝时回推）
interface HandoffToAgentResultMessage {
  protocol: "heluo-dsh-mail/v1";
  type: "handoffToAgentResult";
  requestId: string;
  ok: boolean;
  delivery: "draft" | "clipboard_fallback" | "cancelled" | "rejected";
  mode?: "replace" | "append";
  reason?:
    | "INVALID_PAYLOAD"
    | "PAYLOAD_TOO_LARGE"
    | "GRANT_REVOKED"
    | "COMPOSER_UNAVAILABLE"
    | "USER_CANCELLED"
    | "DUPLICATE_IN_FLIGHT";
}
```

### 2.3 跨帧安全校验矩阵
宿主 `coremail-host` 监听 `window.addEventListener("message", ...)` 处理交接消息时，必须按以下 7 步严格顺序执行；前置 3 项不匹配直接静默忽略（避免干扰同源 `ready` / `navigate` / `requestRepairLogin` 等其他消息）：

| 顺序 | 校验项 | 校验规则 | 失败处理 |
| --- | --- | --- | --- |
| **1** | **Origin 校验** | `event.origin === window.location.origin` | 静默丢弃（不回复） |
| **2** | **帧来源校验** | `event.source === iframeRef.current?.contentWindow`（阻断邮件正文 `<iframe sandbox>` 伪造消息） | 静默丢弃（不回复） |
| **3** | **协议与类型分发过滤** | `data?.protocol === "heluo-dsh-mail/v1"` 且 `data?.type === "handoffToAgent"` | 静默忽略（交由其他处理器或丢弃，绝不误返 `GRANT_REVOKED`） |
| **4** | **租约守卫** | `isActive() === true` | 回推 `delivery: "rejected", reason: "GRANT_REVOKED"` |
| **5** | **Schema 与白名单** | `requestId` 为非空字符串（≤ 64 字符）；`sourceKind` 命中 5 项枚举白名单；`typeof prompt === "string" && prompt.trim().length > 0`；`meta` 若非纯对象则静默忽略而不拒绝主请求 | 回推 `delivery: "rejected", reason: "INVALID_PAYLOAD"`（回执 `requestId` 取 `typeof data?.requestId === "string" ? data.requestId.slice(0, 64) : ""`，严禁原样反射非字符串载荷） |
| **6** | **长度与文本清洗守卫** | `prompt.length <= 16384`（16 KiB 字符上限，与 `forge-plugin-devops-workbench` 一致）；对 `meta.title` 剥离双向控制字符（`/[\u202A-\u202E\u2066-\u2069]/gu`）并按 `.slice(0, 120)` 截断；弹窗预览文本同步剥离 Bidi 控制字符 | `prompt` 超限时回推 `delivery: "rejected", reason: "PAYLOAD_TOO_LARGE"` |
| **7** | **全局单在途防重入** | 任意时刻仅允许 1 个在途交接任务；若当前已有任务处于阶段 A/B/C（无论新请求 `requestId` 相同或不同），一律拒绝 | 回推 `delivery: "rejected", reason: "DUPLICATE_IN_FLIGHT"` |

- **在途锁释放契约**：单在途锁必须在阶段完成写入、用户取消、兜底完成或 `GRANT_REVOKED` 熔断的 `finally` 路径中无条件释放，防止异常分支造成永久死锁。
- **纯文本防 XSS 约束**：`shell.overlay` 中的确认弹窗、回跳 Toast 与手动复制盒展示 `meta.title` 及 `prompt` 时，必须全部采用 React 文本节点或 `textContent` 纯文本渲染，严禁 `innerHTML` / `dangerouslySetInnerHTML`。

---

## 3. DSH 宿主侧聊天框联动与状态机（`coremail-host`）

### 3.1 生命周期隔离原则与标准服务注入
在 DSH 中，`coremail-host`（面板常量 `COREMAIL_PANEL_ID = "coremail-host"`）以全屏 `main` 面板承载邮件 `<iframe>`；当调用 `layout.selectPanel(null)` 切回对话视图时，宿主可能卸载 `main` 面板组件。因此：
- **控制器上移**：交接状态机 `AgentHandoffController` 必须常驻在 `coremail-host` 插件顶层 `apply(ctx)` 作用域内（通过 `ctx.effect(() => () => controller.dispose())` 绑定插件销毁清理），**严禁**将重试定时器或确认状态绑定在 `main` 面板局部组件内；
- **弹窗托管于 `shell.overlay`**：草稿冲突确认弹窗、手动复制盒与非阻塞回跳 Toast 统一注册在 `shell.overlay` 槽位（与 `forge-plugin-experts` 一致），保证切回对话后弹窗与提示条不被销毁；
- **完整 DSH 标准服务注入（对齐 `forge-plugin-devops-workbench/client.js`）**：
  - `ctx.inject(['layout'], ...)`：获取 `layout.selectPanel` / `layout.panelInfo`；
  - `ctx.inject(['sidebarRight'], ...)`：获取 `sidebarRightRef`，用于读取当前活跃会话 ID（`sidebarRightRef?.mounted?.getSnapshot?.() ?? null`）及订阅切屏后的挂载事件（`sidebarRightRef?.mounted?.subscribe?.(attempt)`）；
  - `ctx.inject(['conversation', 'sessions'], ...)`：获取 `conversation.input` 与 `sessions`。
  - **显式零跨插件耦合**：`packages/dsh-mail/client.js` 为独立插件，其模块私有 `store.inputActions` 不跨插件共享；`coremail-host` 不依赖 `dsh-mail` 的私有变量。

### 3.2 输入框解析优先级与能力探测（两级收口）
宿主解析当前目标会话输入框 `face` 时，严格按以下两级顺序执行：

1. **一级（推荐，`conversation.input` 完整草稿接口）**：
   - 获取活跃会话 ID：`const activeSessionId = sidebarRightRef?.mounted?.getSnapshot?.() ?? null;`；
   - 若 `typeof conversation.input?.for === 'function'` 且 `activeSessionId` 非空：调用 `const binding = sessions.binding?.(activeSessionId)`，若 `binding?.ctx` 有效则调用 `conversation.input.for(binding.ctx)` 获取 `face`；
   - 若上述路径返回空（如无 `activeSessionId` 或旧宿主未暴露 `.for`），回退检查 `typeof conversation.input?.setDraft === 'function'`，若成立则直接使用 `conversation.input`；
   - **只读探测现有草稿**：依次尝试 `face.state?.getSnapshot?.()?.draft`、`face.getDraft?.()`、`face.getValue?.()`、`face.draft`、`face.value`。仅当至少一项返回 `typeof v === "string"` 时，标记 `canReadDraft = true` 并记录 `existing = v`；否则标记 `canReadDraft = false`、`canAppendDraft = false`（严禁在未知原草稿时静默覆盖）。
2. **二级（兜底，剪贴板 + `shell.overlay` 手动复制盒）**：
   - 若一级写入通道在异步等待窗口内仍不可用（或写入抛错），执行 `navigator.clipboard.writeText(prompt)` 并提示「对话输入框暂不可用，已复制到剪贴板」；
   - 若浏览器剪贴板 API 亦受限/抛错，则在 `shell.overlay` 展示只读 `<textarea>`（聚焦并全选）供用户 `⌘C`/`Ctrl+C` 手动复制，确保提示词零丢失。

### 3.3 端到端状态机与异步挂载时序

```text
收到合法 handoffToAgent(requestId, prompt, meta)（已通过 §2.3 全部 7 项校验并获取单在途锁）
  │
  ├─▶ [阶段 A：切屏前预检与即时 Ack]
  │     • 若可同步解析到可写 face（typeof face.setDraft === 'function'）：
  │       ├─ 情况 A1（canReadDraft === true 且 existing.trim().length > 0）：
  │       │    • 立即回推 handoffToAgentAck({ requestId, status: "awaiting_confirmation" })
  │       │    • 在 shell.overlay 弹出「草稿冲突确认框」（停留在邮件页，不提前切屏）：
  │       │      选项：「替换」/「追加」/「取消」
  │       │      ├─ 选「取消」──▶ 关闭弹窗，释放锁，回执 { ok: false, delivery: "cancelled", reason: "USER_CANCELLED" }
  │       │      └─ 选「替换」/「追加」──▶ 记入 chosenMode，进入阶段 B
  │       ├─ 情况 A2（canReadDraft === false）：
  │       │    • 立即回推 handoffToAgentAck({ requestId, status: "awaiting_confirmation" })
  │       │    • 在 shell.overlay 弹出「未知草稿风险确认框」（提示「无法检测当前草稿内容，继续将覆盖现有输入」，禁用「追加」）：
  │       │      选项：「确认覆盖」/「复制到剪贴板」/「取消」
  │       │      ├─ 选「取消」──▶ 关闭弹窗，释放锁，回执 { ok: false, delivery: "cancelled", reason: "USER_CANCELLED" }
  │       │      ├─ 选「复制到剪贴板」──▶ 执行二级兜底，释放锁，回执 { ok: true, delivery: "clipboard_fallback" }
  │       │      └─ 选「确认覆盖」──▶ 记入 chosenMode = "replace"，进入阶段 B
  │       └─ 情况 A3（canReadDraft === true 且 existing.trim().length === 0）：
  │            • 立即回推 handoffToAgentAck({ requestId, status: "accepted" })，进入阶段 B
  │     • 若全屏态下会话视图尚未挂载（face 暂为 null）：
  │       └─▶ 立即回推 handoffToAgentAck({ requestId, status: "accepted" })，进入阶段 B
  │
  ├─▶ [阶段 B：切回对话与异步等待挂载]
  │     • 记录来源上下文 lastMailContext = { emailId: meta?.emailId, threadId: meta?.threadId }
  │     • 调用 layout.selectPanel(null) 切回对话视图
  │     • 启动挂载监听：订阅 sidebarRightRef?.mounted?.subscribe?.(attempt) + 下一帧 rAF
  │       + 相对切屏时刻 t=0 的绝对调度时间点 [30ms, 80ms, 160ms, 300ms, 500ms] + 800ms 硬超时上限
  │     • 首次切屏下一帧后若仍无 activeSessionId 且 face 不可用（如停留在新建引导页）：
  │       └─▶ 经单次幂等守卫（sessionCreateAttempted = true，每次交接最多调用 1 次）
  │           执行 try { await Promise.resolve(sessions.create?.()); } catch {}，并在后续轮次重新解析 face
  │     • 等待期间若 IAM 撤权（isActive() === false）：
  │       └─▶ 立即中止、清理定时器与订阅、清空上下文、释放锁，回执 GRANT_REVOKED
  │     • 若 800ms 硬上限到期仍未解析到可用 face：
  │       └─▶ 进入二级兜底（剪贴板 / 手动复制盒），释放锁，回执 { ok: true, delivery: "clipboard_fallback", reason: "COMPOSER_UNAVAILABLE" }
  │
  ├─▶ [阶段 C：挂载后冲突复核与安全写入]
  │     • 若阶段 A 尚未确认（chosenMode 未定）：
  │       ├─ canReadDraft === true 且 existing.trim().length > 0：
  │       │    └─▶ 在 shell.overlay 弹出「草稿冲突确认框」（替换 / 追加 / 取消）
  │       ├─ canReadDraft === false：
  │       │    └─▶ 在 shell.overlay 弹出「未知草稿风险确认框」（确认覆盖 / 复制到剪贴板 / 取消；禁用追加）
  │       └─ 上述任一弹窗选「取消」时：关闭弹窗、释放锁，展示带「返回邮件」按钮的轻量提示，回执 USER_CANCELLED
  │     • 计算 nextText：
  │       • replace：nextText = prompt
  │       • append（仅 canReadDraft === true 允许）：nextText = `${existing.replace(/\s+$/u, "")}\n\n${prompt}`
  │     • 执行写入：face.setDraft(nextText) → face.persistDraft?.() → face.focus?.()
  │     • 严格禁止调用 face.submit() / requestSubmit() / conversation.send() / 合成 Enter 事件
  │
  └─▶ [阶段 D：闭环反馈、「返回邮件」深链恢复与锁释放]
        • 触发宿主非阻塞提示（face.notify?.('info', ...) 或 shell.overlay 3.5s 自动消失 Toast）：
          「已将邮件分析指令填入草稿箱，请确认目标会话并审阅后手动发送」+ 「返回邮件」按钮
        • 点击「返回邮件」时：
          1. 调用 layout.selectPanel(COREMAIL_PANEL_ID)；
          2. 仅当 lastMailContext?.emailId != null 时，复用子方案 4 既有 navigate 协议（{ protocol: "heluo-dsh-mail/v1", type: "navigate", view: "mail", mailId: lastMailContext.emailId }）：
             若子帧仍存活则立即同源投递；若 main 面板曾被卸载，则暂存一次性 pendingReturnContext，待子帧重挂载发送 ready 握手后立即投递一次并清空（若来自 DailyScheduleGuide 等无 emailId 入口，仅执行步骤 1 切回面板，不派发冗余 navigate）。
        • 若子帧仍存活（iframeRef.current?.contentWindow 有效），同源回推 handoffToAgentResult({ ok: true, delivery: "draft", mode })
        • finally：无条件释放单在途锁与临时定时器/订阅
```

### 3.4 与「专家智能体」绑定会话的兼容边界
若当前活跃 DSH 会话已处于云端专家锁定态（`LOCKED_BOUND`）或用户正在该会话与特定领域专家对话：
- 本子方案**不强行切换或创建新会话**，仅按上述流程写入当前会话草稿箱并聚焦，由用户在发送前自行确认是否直接发送给当前会话或手动新建本地主助手会话（因用户可能正是希望将某封邮件交给当前已绑定的专业专家处理）；
- 宿主提示文案统一注明「请确认目标会话并审阅后手动发送」，不越权修改会话绑定状态。

---

## 4. 前端双态适配与组件演进（上游 Coremail WebUI）

### 4.1 统一交接抽象模块（`webui/src/agent-handoff.ts` [Create] 与 `webui/src/embed-mode.ts` [Modify]）
在 WebUI 侧收口所有「交给 Agent」调用，使 `AgentPromptAction.tsx` 与 `DailyScheduleGuide.tsx` 复用同一套环境判定、响应式订阅与两阶段握手降级逻辑：

```ts
// webui/src/embed-mode.ts [Modify]（对齐子方案 7，扩展解析 sync.capabilities.agentHandoff）
export function isDshChatBridgeReady(): boolean;
export function subscribeDshChatBridgeReady(listener: () => void): () => void;

// webui/src/agent-handoff.ts [Create]
export type AgentHandoffSourceKind =
  | "email"
  | "thread"
  | "attachment"
  | "all_attachments"
  | "daily_schedule";

export interface AgentHandoffMeta {
  title?: string;
  emailId?: number;
  threadId?: string;
  attachmentId?: number;
}

export interface AgentHandoffResult {
  ok: boolean;
  delivery: "draft" | "clipboard" | "cancelled" | "rejected";
  reason?: string;
}

export function handoffAgentPrompt(req: {
  sourceKind: AgentHandoffSourceKind;
  prompt: string;
  meta?: AgentHandoffMeta;
}): Promise<AgentHandoffResult>;
```

- **响应式能力感知**：`webui/src/embed-mode.ts` 监听已通过 `event.origin === window.location.origin && event.source === window.parent` 校验的 `sync` 消息，仅当 `embedMode === "dsh" && window.parent !== window && data.capabilities?.agentHandoff === true` 时将能力标志置为 `true` 并通知订阅者；React 组件通过 `useSyncExternalStore(subscribeDshChatBridgeReady, isDshChatBridgeReady)` 实时响应能力就绪，避免首屏挂载早于 `sync` 到达导致的文案滞后。
- **两阶段握手与降级路由（彻底废弃 `document.visibilityState` 猜测）**：
  1. 若 `isDshChatBridgeReady() === false`（独立 APP `?embed=desktop`、传统 Web、或旧版宿主）：直接执行 `navigator.clipboard.writeText(prompt)`，成功返回 `{ ok: true, delivery: "clipboard" }`；
  2. 若 `isDshChatBridgeReady() === true`：生成 `requestId`，向 `window.parent.postMessage({ protocol: "heluo-dsh-mail/v1", type: "handoffToAgent", ... }, window.location.origin)` 投递请求，同时挂起 `800ms` **仅用于等待 `handoffToAgentAck` 的握手超时定时器**与一次性 `window` `pagehide` 监听：
     - **收到匹配 `handoffToAgentAck` 或触发 `pagehide`**：立即清除 `800ms` 握手定时器，不再触发剪贴板降级（用户可在冲突弹窗中从容决策，绝不误覆写剪贴板）；
     - **收到匹配 `handoffToAgentResult`**：
       - `delivery === "draft"` → 返回 `{ ok: true, delivery: "draft" }`；
       - `delivery === "clipboard_fallback"` → 返回 `{ ok: true, delivery: "clipboard", reason }`；
       - `delivery === "cancelled"` → 返回 `{ ok: false, delivery: "cancelled", reason: "USER_CANCELLED" }`；
       - `delivery === "rejected"` 且 `reason` 为 `"PAYLOAD_TOO_LARGE"` 或 `"COMPOSER_UNAVAILABLE"` → 自动尝试一次本地 `navigator.clipboard.writeText(prompt)` 兜底，成功返回 `{ ok: true, delivery: "clipboard", reason }`（`PAYLOAD_TOO_LARGE` 提示 `"内容较长，已复制到剪贴板，请手动粘贴"`）；其余拒绝原因（如 `GRANT_REVOKED`、`DUPLICATE_IN_FLIGHT`）返回 `{ ok: false, delivery: "rejected", reason }` 且不覆写剪贴板；
     - **`800ms` 内既未收到 `Ack` 也未收到 `Result` 且未触发 `pagehide`**：判定宿主桥接失活，降级执行 `navigator.clipboard.writeText(prompt)`，成功返回 `{ ok: true, delivery: "clipboard", reason: "ACK_TIMEOUT" }`。

### 4.2 组件微调与既有单测零破坏
1. **`AgentPromptAction.tsx`（[Modify]）**：
   - 扩展可选 props：`sourceKind?: AgentHandoffSourceKind`、`meta?: AgentHandoffMeta`（默认兼容旧调用方，零破坏）；
   - 通过 `useSyncExternalStore(subscribeDshChatBridgeReady, isDshChatBridgeReady)` 获取 `bridgeReady`；
   - **文案、属性与 Tooltip 同步（严格对齐真实源码）**：
     - 默认按钮文案保持 `label = "交给 Agent"`（视觉与布局零变动）；
     - `title` 属性：真实 `<button>` 当前无 `title` 属性；仅在 `bridgeReady === true` 时新增 `title="填入对话草稿，审阅后发送"`，在独立 APP / Web 态下保持 `title={undefined}`（不改动既有 DOM 属性，确保现有单测零回归）；
     - 成功反馈态、属性与 `aria-live="polite"` Tooltip：
       - 直连成功（`delivery === "draft"`）：按钮文本显示 `✓ 已填入对话`，`data-copy-success="✓ 已填入对话"`，Tooltip 显示 `"已填入对话草稿，请审阅后发送"`（2200ms 后复位）；
       - 剪贴板成功或降级成功（`delivery === "clipboard"`）：按钮文本保持 `✓ 已复制`，`data-copy-success="✓ 已复制"`，Tooltip 显示 `"内容较长，已复制到剪贴板，请手动粘贴"`（仅 `reason === "PAYLOAD_TOO_LARGE"`）或既有的 `"已复制，可直接粘贴给 Agent"`；
       - 用户取消（`delivery === "cancelled"`）：静默复位，不显示错误 Tooltip；
   - **真实 CSS Token 复用与门禁兼容**：成功态按钮沿用组件真实存在的 `background: var(--status-success-fg)` 与 `border: var(--action-agent-copied-border)`，Tooltip 沿用既有 `--status-success-border`、`--status-success-bg`、`--status-success-fg`、`--shadow-status-tooltip`（严禁引入未在 `global-tokens.test.ts` 注册的新 Token 或硬编码色值）；
   - **代际竞态守卫**：沿用组件既有的 `copyGeneration` ref，在 `resetKey` / `prompt` 变更或组件卸载时递增代际号并清理计时器，忽略所有过期的异步 `handoffAgentPrompt` 回执，防止切换邮件后旧回执错误点亮新邮件按钮。

2. **5 处 `AgentPromptAction` 调用点精确透传映射表**：

| 文件与调用点 | `sourceKind` | `meta` 精确取值 |
| --- | --- | --- |
| `MailDetail.tsx` 单封邮件顶栏（`!isSpam`） | `"email"` | `{ title: email.subject \|\| "", emailId: email.id, threadId: email.thread_id \|\| undefined }` |
| `MailDetail.tsx` 全部附件汇总（`attachments.length > 1`） | `"all_attachments"` | `{ title: email.subject ? `${email.subject}（${attachments.length} 个附件）` : `${attachments.length} 个附件`, emailId: email.id }` |
| `MailDetail.tsx` 单个附件行 | `"attachment"` | `{ title: att.filename, emailId: email.id, attachmentId: att.id }` |
| `MailDetail.tsx` 线程页签顶部 | `"thread"` | `{ title: email.subject \|\| "", emailId: email.id, threadId: threadData?.thread_id \|\| undefined }` |
| `ThreadDetail.tsx` 独立会话视图顶栏 | `"thread"` | `{ title: data.summary.subject \|\| "", emailId: anchorEmailId, threadId: data.thread_id \|\| undefined }` |

3. **`DailyScheduleGuide.tsx`（[Modify]）**：
   - 为内部 `PromptCopy` 增加可选 prop `disableDirectHandoff?: boolean`；
   - **6 处 `PromptCopy` 明确分流**：4 项 `Instruction`（`setup` / `change` / `pause` / `verify`）与手动设置区的 `manualVerifyPrompt` 接入 `handoffAgentPrompt({ sourceKind: "daily_schedule", prompt, meta: { title: copyLabel } })`；手动设置区的 `RECURRING_TASK`（无 `onTransferred`）传入 `disableDirectHandoff`，显式保持剪贴板复制与原 `"已复制每次任务正文"` 提示；
   - **回调触发守卫**：仅当 `result.ok === true && (result.delivery === "draft" || result.delivery === "clipboard")` 时调用 `onTransferred?.()`；当 `result.delivery === "cancelled"` 或失败时不触发 `onTransferred`；
   - **直连文案与 `checkStatus()` 协同**：直连成功时反馈文案更新为 `"已填入对话草稿，请前往对话框核对并发送。"`；切屏返回邮件触发既有 `window` `focus` / `visibilitychange` 的 `checkStatus()` 自动刷新时，保留 `2500ms` 内的成功反馈态展示，避免状态刷新瞬间冲掉提示。

---

## 5. 变更清单、分期归属、验收矩阵与风险边界

### 5.1 跨仓精确文件变更清单

| 仓库 | 精确文件路径 | 操作 | 核心职责 |
| --- | --- | --- | --- |
| `HeLuoForge` | `scripts/lib/coremail-host/client.js` | Modify | 注册常驻 `AgentHandoffController`、注入 `layout`/`sidebarRight`/`conversation`/`sessions`、实现 7 步安全校验、`handoffToAgentAck` 即时回执、切屏异步挂载重试、未知草稿与非空草稿 `shell.overlay` 确认弹窗、手动复制盒及「返回邮件」`navigate` 恢复 |
| `HeLuoForge` | `scripts/lib/coremail-host/mail-panel-bridge.mjs` | Modify | 扩展 `sync` 载荷下发 `capabilities: { agentHandoff: true }`，支持 `pendingReturnContext` 在 `ready` 后一次性派发 `navigate` |
| `HeLuoForge` | `scripts/lib/coremail-host/test/agent-handoff.test.mjs` | Create | 覆盖 7 步安全校验、静态源码防自动发送门禁（剥离注释断言零 `.submit(`/`requestSubmit(`/`conversation.send(`/合成 `Enter`）+ 运行时 Spy 断言、非空与未知草稿确认、异步挂载重试、`sessions.create` 单次锁、IAM 撤权全量清理与只读复制盒降级 |
| 上游 Coremail 套件 | `webui/src/embed-mode.ts` | Modify | 解析同源 `sync.capabilities.agentHandoff`，导出 `isDshChatBridgeReady` 与 `subscribeDshChatBridgeReady` |
| 上游 Coremail 套件 | `webui/src/agent-handoff.ts` | Create | 导出 `handoffAgentPrompt`，实现两阶段 `Ack` 握手超时（800ms）、`pagehide` 清理、`PAYLOAD_TOO_LARGE`/`COMPOSER_UNAVAILABLE` 自动剪贴板降级 |
| 上游 Coremail 套件 | `webui/src/components/AgentPromptAction.tsx` | Modify | 接入 `useSyncExternalStore` + `handoffAgentPrompt`，复用真实 `--status-success-fg`/`--action-agent-copied-border` Token，同步 `data-copy-success`/`aria-live` Tooltip 与 `copyGeneration` 竞态守卫 |
| 上游 Coremail 套件 | `webui/src/components/MailDetail.tsx`、`ThreadDetail.tsx`、`DailyScheduleGuide.tsx` | Modify | 按 §4.2 映射表透传 `sourceKind` 与 `meta`；`DailyScheduleGuide` 区分 `manualVerifyPrompt` 直连与 `RECURRING_TASK` 剪贴板保持 |
| 上游 Coremail 套件 | `webui/src/components/AgentPromptAction.test.tsx` | Modify | 补充 `?embed=dsh` 直连成功、`Ack` 等待弹窗不超时、用户取消、`PAYLOAD_TOO_LARGE` 降级、`resetKey` 切换竞态与跨源消息忽略单测 |

### 5.2 分期归属
- **Phase 1（融合态闭环）**：与 [子方案 4](04-workspace-fusion-and-web-security.md) 及 [子方案 7](07-responsive-layout-and-embed-adaptation.md) 的 `coremail-host`、`embed-mode.ts` 与 `heluo-dsh-mail/v1` 协议改造同步交付；无需等待 Phase 2 公网独立 APP 制包。

### 5.3 自动化单测与验收矩阵（同步登记至子方案 6 CORP-DSH-DESIGN-032F）
- **可执行验证命令**：
  - `HeLuoForge` 宿主单测与静态门禁：`node --test scripts/lib/coremail-host/test/agent-handoff.test.mjs`
  - 上游 Coremail 套件前端单测与 Token 门禁：`pnpm --dir webui test -- --run src/global-tokens.test.ts src/components/AgentPromptAction.test.tsx src/components/MailDetailAgentPrompts.test.tsx src/components/MailDetail.test.tsx src/components/ThreadDetail.test.tsx`

| 编号 | 对应闭环 | 验证场景 | 预期可判定结果 |
| --- | --- | --- | --- |
| **T-17** | 闭环 4（Agent 直连主路径与防自动发送双层门禁） | `?embed=dsh` 且宿主能力就绪，点击 `MailDetail` / `ThreadDetail` / `DailyScheduleGuide`（含 `manualVerifyPrompt`，不含 `RECURRING_TASK`）任一直连按钮；并对 `scripts/lib/coremail-host/` 生产源码执行静态扫描与运行时 Spy 断言 | 宿主立即回推 `handoffToAgentAck`、切回对话（`layout.selectPanel(null)`）、写入草稿并聚焦，弹出带「返回邮件」的非阻塞提示（点击后经 `navigate` 恢复原邮件）；静态扫描零 `.submit(`/`requestSubmit(`/`conversation.send(`/合成 `Enter`，运行时 Spy 断言调用次数恒为 `0` |
| **T-18** | 闭环 4（非空与未知草稿保护、切屏异步挂载与单次会话创建） | 目标对话框已有非空草稿（验证替换 / 追加 / 取消）；目标对话框 `canReadDraft === false`（验证弹出风险确认框、禁用追加、三选项行为）；模拟全屏切屏后 `sidebarRight` 延迟 200ms 才挂载；模拟无活跃会话时调用 `sessions.create?.()` | 非空草稿替换/追加/取消均按预期执行；`canReadDraft === false` 绝不静默覆盖；延迟 200ms 在 800ms 硬上限内经 `mounted.subscribe` + 重试成功；`sessions.create?.()` 每次交接最多调用 1 次 |
| **T-19** | 闭环 4（跨帧安全、文本清洗与撤权全量清理） | 注入跨源 `postMessage`、邮件正文 `<iframe sandbox>` 伪造消息、非 `handoffToAgent` 同源消息、空/空白 `prompt`、超 16 KiB 载荷、超 120 字符且含 Bidi 控制字符的 `meta.title`、并发不同 `requestId`、及在途 IAM 撤权（`isActive() === false`） | 跨源/子帧伪造/非交接消息均静默忽略（不误返 `GRANT_REVOKED`）；空白 `prompt` 返 `INVALID_PAYLOAD`；超长返 `PAYLOAD_TOO_LARGE` 且 WebUI 自动降级剪贴板；`meta.title` 剥离 Bidi 并截断至 ≤ 120 字符；并发请求返 `DUPLICATE_IN_FLIGHT` 且 `finally` 正常释放锁；撤权后中止重试、关闭弹窗与 Toast、清空上下文并返 `GRANT_REVOKED`，输入框零写入 |
| **T-20** | 闭环 4（三态兼容、两阶段握手不误覆写与只读复制盒兜底） | `?embed=desktop` 独立 APP、传统 Web、旧版未声明 `capabilities.agentHandoff` 的宿主；融合态阶段 A 弹窗停留 > 2000ms（已收 `Ack`）；融合态宿主失活 800ms 未回 `Ack`；宿主一级通道不可用且 `navigator.clipboard.writeText` 抛错 | 独立 APP / Web / 旧宿主无缝沿用剪贴板复制（`✓ 已复制`，无多余 `title` 属性）且既有 5 套单测与 `global-tokens.test.ts` 全绿；已收 `Ack` 时弹窗停留超 2s 绝不触发剪贴板覆写；800ms 无 `Ack` 自动降级剪贴板；剪贴板抛错时 `shell.overlay` 弹出聚焦只读 `<textarea>` 兜底 |

### 5.4 风险、约束与已知限制
1. **超 16 KiB 长邮件/长线程提示词**：受限于 DSH 跨帧载荷 16 KiB 上限，极长邮件汇总将由宿主返回 `PAYLOAD_TOO_LARGE`，前端自动无缝降级为本地剪贴板复制并提示「内容较长，已复制到剪贴板，请手动粘贴」，不丢失任何正文。
2. **全屏切屏导致 `main` 面板卸载**：卸载后子帧可能收不到最终 `handoffToAgentResult`；通过 `handoffToAgentAck` + `pagehide` 避免误写剪贴板，并由宿主 `shell.overlay` 托底完成反馈 Toast 与点击「返回邮件」后的 `ready` → `navigate` 恢复。
3. **旧版宿主无法读取草稿（`canReadDraft === false`）**：为守住防静默覆盖红线，降级为风险确认弹窗且禁用「追加」，会增加一次点击，属安全优先的预期权衡。
4. **外部邮件不可信内容安全**：所有源自邮件主题/附件名的展示字段均在宿主侧剥离 Bidi 欺骗字符、截断至 120 字符并强制纯文本渲染，配合「只填草稿绝不自动发送」双层防线阻断间接 Prompt Injection 与 UI 欺骗。
