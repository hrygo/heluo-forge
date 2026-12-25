# 小原AI助手与 DSH 远程协作方案及接口契约

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-CHANNEL-001 |
| 文档名称 | 小原AI助手与 DSH 远程协作方案及接口契约 |
| 版本 | V0.40.0 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-25 |
| 门禁 | G1 机器人身份、消息接口、宿主接缝与分发核验，G2 企业环境实机联调 |
| 确认人 | 项目负责人（当前用户） |
| 工具名称确认 | 2026-12-25，工具起止报文用现有 `data.toolName` 传递中文名称，未收录的工具保留注册名。 |
| 命令回应确认 | 2026-12-25，插件收到不支持的斜杠命令时须明确回应，让服务端结束该请求的等待。 |
| 文件交付与桌面同步确认范围 | 2026-11-26，限小原AI助手创建的 DSH 会话。Host 为桌面提问生成序号，回复和追问卡片沿用原提问序号。文件交付以最终回复中的文件列表提供显示名和访问地址。 |
| 绑定请求确认 | 2026-12-23，桌面端取码时以应用 ID 填写 `packageName`，取码与轮询均不传 `channel`。 |
| 绑定地址确认 | 2026-12-09，开发网和办公网均可配置 HTTP 或 HTTPS。 |
| 确认日期 | 2026-11-26 |
| 确认事项 | **2026-11-16**　同一用户可扫码绑定多个独立 DSH 实例，并在确认页为机器人命名。用户在手机端 @ 机器人交办，普通 @ 答复自动关联当前确认或追问。DSH 通过插件接入 Pulsar，会话操作从简。接口使用北京时间、固定路径和 query/body 参数。方案按交互流程和接口细节分层维护。<br>**2026-11-17**　DSH 插件 Host 通过 HTTP 办理绑定并取得连接配置。每个实例串行执行，指令返回单次回执，断线后可恢复查看任务结果。Host 重启后的未决执行由人工核对。取消扫码与解绑分开处理，优先复用现有平台能力。<br>**2026-11-18**　小原AI助手设有内置 Agent，每个接入的 DSH 实例对应一个可 @ 的机器人。服务端向 Pulsar 投递，DSH 插件 Host 管理会话。同一聊天连续 @ 同一机器人交办时，两次输入在同一个 DSH 原生会话中依次执行。机器人通过专属输出 Topic 上报心跳，普通重连后可接收已投递、尚未处理的输入。<br>**2026-11-19**　任务执行期间上报开始处理、思考中和工具调用三个阶段，每次工具调用附实际工具名称。完整答复在任务结束时一次交付，由原机器人回复原聊天。追问或权限确认单独下发，是否仍可答复以 DSH 当前等待项为准。Pulsar 聊天报文的公共字段放在外层，类型专属字段放入 `data`。Host 回传原 `conversationId`，服务端可直接写入对应聊天。交办、答复和会话命令都使用 `input`，`data` 只带正文。对接契约涵盖小原AI助手服务端与 DSH 插件 Host 之间的通信。`/new` 结束旧会话，取消其中全部排队任务，再开启新会话。`/stop` 只停止当前任务，保留队列。工作区在 DSH 绑定页选择，绑定后可直接切换。Host 取码并轮询 `GET /binding/status`，用户在小程序 `POST /binding/confirm` 确认。请求 topic 在发码时钉进绑定行，`topic` 只由 `status` 在已绑定时下发。机器人停用走 `bot_route.enabled=0`。Host 经共享的 `aim-yai-bot-response` 回传结果与 `type=heartbeat` 心跳。服务端凭就绪心跳判定机器人在线（本期已实现 `input` / `card_action` 投递与 `result` 回包；心跳、阶段上报、回执、追问为预留类型，字段先行冻结）。用户输入与回复按 `conversationId` 共用聊天序号 `seq`。Host 回带原输入的 `messageId` 和 `seq`，独立机器人回复在服务端写入原聊天时取得新 `seq`。本条取代 11-16 的"确认页为机器人命名"、11-18 的"专属输出 Topic"：绑定响应返回机器人名称，回包统一走共享 `aim-yai-bot-response`。<br>**2026-11-20**　取消 `businessSessionId` 与 `historySummary`：业务方自行维护"我的会话 ↔ 业务会话"的映射，服务端不读、不写、不回显这两个字段。回包不再回显 `conversationId`——服务端按 `requestId` 反查入站记录本来就有。`heartbeat` 按外层 `userId` 与 `botId` 定位绑定。`status` 带 `requestId` 定位具体交办，另附 `data.topic` 做归属校验。`result` 的发布目的地明确为共享回包 topic `app.bot.response-topic`（订阅 `bot-gateway-response`），请求 topic 只用于接收。绑定账号 `userId` 与目标机器人 `botId` 放在报文外层。**2026-11-20（信封编号）**　取消 `correlationId`，把 `messageId` 更名为 `requestId`：一次请求只用一个编号，服务端生成、请求与回包共用，服务端只凭它把回包对回原请求并做幂等。请求外层新增强制回显的 `seq`（原输入的用户消息序号），除 `heartbeat` 外的全部回包都须原样带回，服务端据此核对归属并记为 `reply_to_seq`；回复自身的展示序号仍由服务端落库时分配。`data` 里不再需要回显任何编号，`REQUEST_ID_CONFLICT` 改按 `requestId` 判定。本条取代 11-19 中"Host 回传原 `conversationId`"的约定，并合并 11-19 里 `messageId` + `correlationId` 两个编号的用法。Host 在企业接入范围内调用 `POST /binding` 取码并查询状态，扫码确认沿用小程序用户登录态。`input` 与成功 `result` 使用相同的 `data.content` 文本结构。<br>**2026-11-20（插件交付）**　通道插件独立打包。启用小原AI助手的企业环境通过统一安装入口，把通道插件与企业账号和模型组件装配到同一 DSH Profile。研发工具套件按需安装。<br>**2026-11-23（流式回复）**　Host 经共享回包 Topic 发送 `delta`。外层字段与 `result` 一致，`data.seqInReply` 从 `0` 连续递增，`data.text` 为本帧新增文字。轮次结束发送完整 `result`。<br>**2026-11-24（心跳）**　Host 按附录 A.4 经共享回包 Topic 上报在线与工作区状态。心跳有效期从发出时刻起计 30 秒。<br>**2026-11-24（卡片提交）**　小程序发起确认或追问答复的提交时立即关闭卡片。DSH 接收有效答复后，Host 上报原卡片的关闭状态。任务结果随原交办回传。<br>**2026-11-24（手填工号）**　当前 DSH Profile 未装配企业账号组件时，允许手填工号发起绑定，由匹配的小原AI助手登录用户扫码确认。<br>**2026-11-25（卡片标识）**　Host 为每张卡片生成 `interactionId`。卡片打开、答复和关闭共用该标识，答复引用包含原交办的 `requestId` 和该标识。<br>**2026-11-25（解绑）**　设置页通过 `POST /binding/revoke` 解除当前绑定。<br>**2026-11-26（思考状态）**　思考起止使用 `reasoning_start` 与 `reasoning_end`，同一请求内按 `seqInReasoning` 连续编号。 |
| 适用范围 | issue #240 的产品取舍、接口设计与插件交付方式。技术审核、接口联调与生产准入分别验收 |

> 编制依据：[issue #240](https://github.com/hrygo/heluo-forge/issues/240)及已确认的产品交互要求。本文定义目标架构与接口契约，文档状态为草案；企业接口映射、宿主适配及实机联调按 [§5.1](#51-接入核验)核验。宿主版本以 [.dsh-version](../../.dsh-version) 为准，实现与验证状态以[设计索引 §2.2](../design/README.md#22-实现与验证入口)为准。

## 1. 方案概述

每个接入的 DSH 实例对应一个机器人。用户在 DSH 的绑定页选择承接新交办的工作区。员工在小原AI助手聊天中 @ 机器人发起交办，可同时发送正文和文件。原聊天展示执行阶段、工具名称和待答问题，并在任务结束后展示最终回复和交付文件。

小原AI助手沿用现有聊天功能。服务端负责识别提及、受理消息和投递原文。DSH 插件 `@heluo/forge-plugin-xiaoyuan` 通过 Pulsar 接收输入。Host 按聊天排队，同一聊天的任务依次执行，不同聊天可独立执行。普通对话由小原AI助手的内置 Agent 回复，桌面独立会话保留在本机。

本方案的关联文档包括[需求基线 §2](../requirements/requirements-baseline.md#2-范围边界唯一真源)和[总体架构](../architecture/platform-architecture.md)，分别约束业务范围与架构边界。功能实施前完成相应基线与插件详细设计同步，并按[插件规范](../engineering/dsh-plugin-conventions.md)、[凭据接入指南](../../packages/forge-core-iam/docs/credential-access.md)和[存储规范](../engineering/sqlite-storage-conventions.md)核验接入条件。

## 2. 总体架构

### 2.1 系统组成与职责

小原AI助手服务端将普通对话交给内置 Agent。用户 @ DSH 机器人时，服务端按 `botId` 找到对应实例，通过 Pulsar 投递任务。实例中的通道插件 `@heluo/forge-plugin-xiaoyuan` 由 Client 和 Host 组成。Client 提供绑定页，Host 接收任务、调用原生运行时，并经服务端以原机器人身份回复原聊天。

![小原AI助手内置 Agent 处理普通对话。@ DSH 机器人的任务经 Pulsar 到达一个实例的通道插件 Host，由原生运行时执行。插件 Client 提供扫码绑定和工作区选择入口](../assets/xiaoyuan-dsh-architecture.svg)

| 组件 | 职责 |
|---|---|
| 小原AI助手小程序 | 扫码确认绑定，在聊天中 @ 机器人发送正文和附件，在原交办显示执行阶段（本期预留），在原聊天展示追问（本期预留）及最终回复 |
| 小原AI助手服务端 | 校验发件人、聊天、机器人及附件使用权限，按结构化 @ 分流，维护机器人绑定与回复归属，统一分配会话内的消息序号 |
| 小原AI助手内置 Agent | 处理普通对话，生成回复并交回服务端 |
| Pulsar | 服务端按「业务方 × 用户」向该用户的请求 Topic 投递任务。插件 Host 经共享的 `aim-yai-bot-response` Topic 回传心跳、流式片段和最终结果 |
| DSH 通道插件 · Client | 提供机器人绑定页，展示绑定二维码、绑定状态和工作区选择框 |
| DSH 通道插件 · Host | 保存工作区选择，管理连接、队列及会话映射，将正文和已下载附件提交到原生会话，关联原生交互和执行轮次，回传最终答复（执行阶段上报本期预留） |
| DSH 原生运行时 | 模型与工具执行、工作区操作、原生权限确认、追问与取消 |

机器人的身份和聊天记录以服务端为准。任务是否执行、停止或完成，以 Host 保存的记录和原生运行时结果为准。

### 2.2 通信链路

| 链路 | 传输方式 | 承载内容 |
|---|---|---|
| Host → 小原AI助手服务端 | HTTP(S) | 发起绑定（`POST /binding`）、查询扫码结果与请求 Topic（`GET /binding/status`）、解除绑定（`POST /binding/revoke`） |
| 小原AI助手小程序 → 服务端 | HTTP | 使用用户登录态扫码确认（`/binding/confirm`），上传交办附件 |
| 小原AI助手服务端 → Host | Pulsar，按「业务方 × 用户」隔离的请求 Topic | 任务与指令（`input`）、卡片点击（`card_action`）。交办附件在 `input` 中携带文件名和下载直链 |
| Host → 小原AI助手文件服务 | HTTP(S) | 使用下载直链读取文件原始字节 |
| Host → 小原AI助手服务端 | Pulsar，共享的 `aim-yai-bot-response` Topic | 思考起止、工具调用起止、回复正文增量（`delta`）、最终结果（`result`）和心跳（`heartbeat`）。心跳消费与在线状态待服务端联调 |

用户在小原AI助手的原聊天中交办和查看结果。服务端与 Host 之间的 Pulsar 消息见[附录 A](#附录-a-消息协议)，绑定接口的入参出参见[附录 B](#附录-b-绑定接口)。

### 2.3 机器人、会话与任务

Host 为各 DSH 实例生成唯一 `botId` 并在本机保存。实例重启及切换工作区时沿用同一编号。绑定的 `userId` 标识小原AI助手的扫码账号，取值规则见 [§3.1](#31-扫码绑定与连接建立)。服务端按绑定记录识别机器人。一名员工可以绑定多个实例，用户在聊天中 @ 要交办的机器人。

Host 首次接收新交办时记下绑定页当前选中的工作区，在该工作区内按 `botId`、`conversationId` 查找原生会话。首次交办创建会话，后续复用 `sessionId`。切换工作区后，新接的交办使用新工作区，已排队、执行中或待答的交办仍使用接单时的工作区和会话。切回先前的工作区时，沿用该聊天在其中的会话。

同一机器人在一条聊天里一次开放一张等待用户操作的卡片。一张模型追问卡片可以包含多个问题。Host 首次接收输入时确定其用途并随 `requestId` 保存。答复和 `/stop` 关联本聊天的活动任务，即使绑定页已切换到其他工作区，也在原任务的会话中处理。重复投递沿用首次判定。

## 3. 交互流程

扫码后即可 @ 机器人。以下按绑定、交办、确认与追问、会话控制和断线恢复说明用户操作及两端职责。测试环境曾完成绑定与交办的往返验证，按包名映射小程序的链路待联调。Host 支持远程确认、追问答复及心跳上报，服务端消费和小程序交互待联调。阶段上报按附录 A 的类型表接入。

### 3.1 扫码绑定与连接建立

用户在 DSH 绑定页点击“连接手机”，再用小原AI助手扫码并确认。已登录企业账号时，Host 优先使用工号，工号不可用时使用 DSH 左下角显示的登录用户名。绑定页展示实际使用的值，服务端要求它与手机登录的 `userId` 一致。未装配企业账号组件时，用户先在绑定页填写工号。绑定页默认选择桌面当前项目。没有当前项目时，若只有一个工作区则自动选中，有多个时由用户选择。绑定页展示服务端返回的机器人名称，工作区由 Host 保存于本机。

Host 调用 `POST /binding`，提交 `userId`、`botId`、`packageName` 和配置的 `botName`。服务端按包名查找小程序，找到映射后才处理绑定。未绑定时，服务端返回一次性绑定码 `qrContent`，绑定页据此绘制二维码，并每 1～2 秒调用只读的 `GET /binding/status`。用户在小程序扫码后，服务端核对登录用户与取码请求的 `userId`。Host 收到 `bound=true` 后停止轮询，使用同一响应中的 `topic` 建立订阅。已绑定的企业登录实例和持有本地手填取码记录的实例可查询状态接口恢复订阅。首次手填需要取得绑定码并由本人确认。

```mermaid
sequenceDiagram
    participant C as DSH 绑定页
    participant H as DSH 插件 Host
    participant S as 小原AI助手服务端
    participant M as 小原AI助手小程序
    participant P as Pulsar
    C->>H: 点击“连接手机”
    H->>S: POST /binding，userId、botId、packageName、botName
    break 包名无映射
        S-->>H: HTTP 400，不写库、不发码
    end
    alt 未绑定
        S-->>H: bound=false，qrContent、expireAt
        H-->>C: 展示二维码
        loop 等待扫码，每 1～2 秒
            H->>S: GET /binding/status，userId、botId
            S-->>H: bound=false，topic=null
        end
        M->>S: POST /binding/confirm，用户登录态和 bindToken
        S->>S: 核对扫码用户，确认绑定
        S-->>M: bound=true
    else 已绑定
        S-->>H: bound=true，botId、botName
    end
    H->>S: GET /binding/status
    S-->>H: bound=true，返回请求 Topic
    H->>P: 建立请求订阅
    opt 输入订阅和工作区就绪
        H->>P: 向 aim-yai-bot-response 发送 heartbeat
        P-->>S: userId、botId、data.ready=true
    end
```

Host 在输入订阅和工作区就绪后上报首条就绪心跳。心跳消费接入后，服务端按有效心跳开放交办。已绑定时，用户可在设置页选择「解绑」。Host 停止订阅及心跳，调用解绑接口。服务端确认后，设置页显示「未绑定」，用户可重新扫码。接口入参出参见[附录 B](#附录-b-绑定接口)，重连、切换工作区与解绑见[§4.3](#43-绑定生命周期与访问控制)。

### 3.2 任务提交与结果回传

小程序为每条新发送的 @ 消息生成客户端发送键。服务端核验发件人、目标机器人及随消息提交的附件，在保存输入时分配会话内的 `seq`，并生成 `requestId`，按该用户的请求 Topic 投递 `input`。同一条消息的正文和附件共用这两个编号。Host 在最终结果中回带这两个编号，供服务端关联原交办。下图展示普通交办从提问到回包的成功链路，附件处理见 [§3.6](#36-桌面消息同步与文件投递)。

```mermaid
sequenceDiagram
    participant M as 小程序
    participant S as 小原AI助手服务端
    participant P as Pulsar
    participant H as DSH 插件 Host
    participant D as DSH 原生运行时
    M->>S: @ 机器人发起交办 T
    S->>S: 按客户端发送键去重，保存输入并分配会话 seq
    S-->>M: T 已受理
    S->>P: 按请求 Topic 投递 input（正文、可选附件、requestId 和 seq）
    P->>H: input，带 requestId 与 seq
    H->>H: 核对 botId，为新交办记下当前工作区
    opt 该聊天在此工作区首次交办
        H->>D: 在本次交办的工作区创建会话
        D-->>H: 返回原生 sessionId
        H->>H: 保存此工作区内的聊天与会话映射
    end
    H->>H: 固定 T 的工作区，在本聊天内按顺序排队
    opt 交办含附件
        H->>H: 在任务出队后从文件服务下载附件
    end
    H->>D: 提交正文和已接收附件，关联本次执行轮次
    opt 阶段上报（本期预留）
        H->>P: status，requestId=T + seq，data.topic，stage=started
        P->>S: 按 requestId 定位原请求，更新其状态标签
        H->>P: status，stage=thinking
        P->>S: 交付模型处理阶段
    end
    loop 模型与工具
        D-->>H: 思考块起止、思考增量或正文增量
        H->>P: 思考起止状态或正文 delta，回显本次输入的 requestId 与 seq
        P->>S: 按帧交付，更新当前交办的预览
        opt 调用工具
            D-->>H: 分派工具调用
            H->>P: tool_call_start，带工具名称与调用序号
            P->>S: 显示工具执行中
            D-->>H: 工具执行结束
            H->>P: tool_call_end，带同一工具名称与调用序号
            P->>S: 结束该工具的运行状态
        end
    end
    D-->>H: 本轮结束，给出结束原因及已生成的正文
    H->>H: 保存终态回包
    H->>P: 发布 result，回显原 requestId 和 seq
    P->>S: 交付最终结果
    S->>S: 按 requestId 去重，为新回复分配会话 seq
    S-->>M: 原聊天按 seq 展示最终回复
```

预留的 `status` 在任务出队与发起模型请求时更新原交办的阶段标签，以 `requestId` 定位请求，`data.topic` 校验归属。工具调用的开始与结束携带相同的显示名称和调用序号。 [附录 A.9](#a9-工具调用)

Host 以原任务的 `requestId` 关联回包，由原生消息的 `rpcId` 关联实际 `sessionId` 和执行轮次。处理期间，Host 上报思考开始、结束和回复正文增量，小程序在原交办下更新状态和正文预览。思考状态按[附录 A.8](#a8-思考过程)处理。

主 Agent 委派子任务时，派工工具的 `tool_call_end` 表示工具已返回。主 Agent 等待子任务结果，在原交办中汇总。手机端持续接收主 Agent 的正文和工具状态，子 Agent 的工作记录保存在 DSH。

匹配的 `turn/end` 到达后，Host 核对结束原因，保存并发送一条 `result`，外层回显原 `requestId` 与 `seq`。任务成功时交付主 Agent 的最终答复。主 Agent 达到模型输出上限时交付已生成的可见正文和中断原因。服务端按 `requestId` 找回入站记录，把最终回复写入原聊天并分配展示 `seq`。 [最终回复](#a3-result-交付最终回复) · [连续交办示例](#a6-一次交办的消息顺序)

### 3.3 确认与追问

DSH 在原生轮次里等待用户选择、补充信息或授权时，Host 向原聊天上报 `interaction`。卡片展示 DSH 提供的问题、选项及其含义。普通工具审批、Computer Use 应用授权、计划审阅和模型追问共用该流程，卡片内容与答复格式见[附录 A.10](#a10-确认与追问报文)。本节描述待联调的远程交互。

用户在卡片上发起提交时，小程序立即关闭该卡片，服务端通过 `card_action` 投递答复。当前卡片只有一道接受自由文本的模型追问时，用户可以直接 @ 机器人回答。服务端随 `input` 转发原文和卡片引用，并将该卡片标记为关闭。权限确认和计划决策在对应卡片提交。`/new` 和 `/stop` 按会话命令处理。

```mermaid
sequenceDiagram
    participant M as 小程序
    participant S as 小原AI助手服务端
    participant H as DSH 插件 Host
    participant D as DSH 原生运行时
    D-->>H: 交办 T 等待选择统计周期
    H-->>S: interaction open，携带 interactionId、问题和选项
    S-->>M: 在原聊天展示追问卡片
    M->>S: 在卡片选择“本周”并提交
    M->>M: 立即关闭卡片
    S->>S: 保存待投递的答复并标记卡片关闭
    S->>H: card_action，操作 R 用原交办 requestId 和 interactionId 引用卡片
    H->>D: 向正在等待的原生追问提交选择
    D-->>H: 当前等待项接受答复
    H-->>S: interaction closed，携带同一个 interactionId
    S-->>M: 按 interactionId 同步卡片关闭状态
    D-->>H: T 对应的轮次结束
    H-->>S: result，关联原交办 T
    S-->>M: 在原聊天显示 T 的最终回复
```

Host 将有效答复交给当前原生等待项。DSH 结束等待后，桌面端随原生事件关闭对应弹窗，Host 上报 `interaction(closed)`。用户仅在小程序本地收起卡片时，DSH 继续等待答复。桌面端和手机端并发提交时，以原生等待项首次接受的有效答复为准。任务停止或原生等待撤销时同样上报卡片关闭状态。当前聊天的下一项交办等原轮次结束后执行，其他聊天的交办按各自的队列推进。

### 3.4 会话控制与任务停止

用户直接输入命令，和发任务使用同一聊天入口。Host 在接收时处理 `/new`、`/stop` 和指向当前等待项的答复，普通任务按队列执行。

| 命令 | 行为 |
|---|---|
| `/new` | 结束本聊天在所选工作区的旧会话，取消其全部排队任务，再开启新会话 |
| `/stop` | Host 停止本机器人在当前聊天中正在执行或待答的任务，保留已排队任务 |
| `/status` | 返回机器人连接状态及本聊天的任务进展，包括已受理、最新执行阶段（工具调用附名称）、待答复或最终结果 |
| `/help` | 返回命令说明 |

服务端直接处理 `/help` 和 `/status`。Host 用 `result` 交付会话命令的处理结果，外层回显该命令自己的 `requestId` 和 `seq`。服务端按命令的 `requestId` 关联原聊天并交付回复。

Host 收到 `/plan` 等不支持的斜杠命令时，立即返回失败结果，提示用户直接描述任务。命令不进入任务队列，不改变当前会话或打断正在执行的任务。

Host 收到 `/new` 后停止从旧会话取任务，立即取消其中全部排队任务。每项取消均以该任务的 `requestId` 与 `seq` 回传 `result`（`data.status=FAILED`，`data.error.message` 说明取消原因）。如有正在执行或等待答复的任务，Host 停止接收对旧追问的答复，请求停止任务，并按实际终态回传结果。旧会话空闲后，Host 创建新会话，并在同一事务中保存新会话映射和命令的成功结果“已开启新会话”。首次使用时直接创建。已知无法切换时回传 `FAILED` 并说明原因，创建结果未定时按 §4.2 核对。

```mermaid
sequenceDiagram
    participant M as 小程序
    participant S as 小原AI助手服务端
    participant H as DSH 插件 Host
    participant D as DSH 原生运行时
    M->>S: @ 机器人发送 /stop（C）
    S-->>M: C 已受理
    S->>H: Pulsar input，原文 /stop
    H->>H: 只锁定本聊天正在执行或待答的 T
    H->>D: 请求取消目标 T
    D-->>H: 取消请求已接收
    D-->>H: 确认 T 实际停止
    H-->>S: Pulsar result，requestId=T + seq + data.status=FAILED（含取消说明）
    H-->>S: Pulsar result，requestId=C + seq + data.status=SUCCESS（已停止当前任务）
    S-->>M: 在原聊天显示任务结果及命令回复
    H->>H: 保留的队列继续按原顺序执行
```

Host 首次处理 `/stop` 时锁定该聊天的活动任务，保存停止请求和目标的对应关系。确认任务停止后，Host 同时保存该命令的成功结果“已停止当前任务”和原任务的取消结果。没有可停止的任务，或目标在取消生效前已经结束时，命令回传 `FAILED` 并说明原因。停止结果未定时保持待处理状态。当前任务确认结束后，同一聊天的排队任务按原顺序执行。重投同一命令复用原目标及已保存的结果。

### 3.5 断线恢复

手机离线或离开页面时，DSH 继续执行。页面重开、回到前台或收到变更通知时，沿上次已读位置补读原聊天，并刷新待结果的原交办。前端按 `seq` 升序合并已提交的消息，同一 `conversationId`、`seq` 只保留一条。若先收到较大序号的通知，先补齐此前可见的聊天记录，再展示后面的消息。原地更新按聊天串行刷新，以服务端当前记录为准。

```mermaid
sequenceDiagram
    participant M as 小程序
    participant S as 小原AI助手服务端
    participant H as DSH 插件 Host
    Note over M: 任务 T 已受理，手机离开原聊天
    H->>H: 本轮结束，保存 T 的最终结果
    H-->>S: result，requestId=T + 原 seq + data.content
    S->>S: 按 requestId 去重，为新回复分配会话 seq
    opt 同一结果重复投递
        H-->>S: 原 requestId、原 seq 和结果
        S->>S: 复用已保存的回复及其 seq
    end
    M->>S: 回到原聊天，读取聊天记录
    S-->>M: 按会话 seq 展示原聊天
```

Host 普通断线后补发已保存的最终结果，仍活动的任务补发最新阶段或待答问题。Host 重启后按 §4.2 丢弃未结算的历史交办并恢复接单。

### 3.6 桌面消息同步与文件投递

Host 以小原创建会话时保存的 `conversationId` 与 `sessionId` 映射识别同步范围。桌面在该会话提交用户文本时，Host 向共享回包 Topic 发送 `input`。同一 DSH 轮次的等待项与最终结果分别用 `interaction` 和 `result` 上报。由桌面创建的会话使用 DSH 本地流程。

**手机发送附件。** 小程序完成文件上传后，将已上传附件与正文作为同一条 @ 消息提交。小原服务端核对发件人有权使用这些附件，从上传记录取得 DSH Host 可访问的 HTTP(S) 下载直链，并随原交办写入 `input.data.files`。带时效的直链应覆盖该交办的 `deadlineAt`，包括 Host 排队等待的时间。 [输入报文](#a2-input-传递用户输入)

Host 在接单时固定工作区，在任务出队后从部署配置的文件服务流式下载。附件由 DSH 原生会话管理。全部附件接收成功后，Host 将它们和正文一并提交到对应会话。任一附件接收失败时，本次交办在提交原生任务前结束，使用原 `requestId` 和 `seq` 回传失败结果。 [最终回复报文](#a3-result-交付最终回复)

**DSH 交付成品。** 小原创建的会话内，模型可通过 `deliver_file` 上传本轮工作区成品，也可用 DSH 原生 `present` 声明成品，由 Host 在轮次成功后上传。本轮通过 `forge_docs_upload` 或旧工具 `save_to_cloud_docs` 成功上传的成品复用云端文件名和查看链接。Host 将成品的显示名和访问地址写入 `result.data.files`，小原服务端随回复提供该列表，小程序据此展示文件卡片。上传失败时，以 `FAILED` 返回用户可见的交付失败说明，工作区保留成品。 [最终回复报文](#a3-result-交付最终回复)

当前员工已登录企业账号并授权云文档插件时，Host 将自动交付的成品上传到个人云盘根目录。同名时停止并提示用户选择处理方式。上传工具只返回预检结果（`ready` 或 `conflict`）时，Host 等待用户确认，不代为写入。预检结果、拒绝结果和缺失有效链接的文件不生成卡片。文件卡片的 `url` 使用服务返回的查看地址，访问权限由云文档校验。文件服务不可用时，文件交付返回失败说明，纯文本交办照常执行。

## 4. 运行约束

### 4.1 串行执行与指令处理

多个服务端节点可以向 Pulsar 投递。发往同一机器人、同一聊天的输入从已保存的待投递记录按 `seq` 串行发布，前一条投递确认后再发下一条。**请求 Topic 按「业务方 × 用户」隔离**。Host 通过独占订阅按顺序接收，并以 `conversationId` 为单位排队。交办入队时固定工作区，执行时在该工作区定位原生会话。

同一聊天最多有一个活动任务。不同聊天可并行执行，等待确认或追问的任务占用本聊天的活动位置。Host 把答案交给本聊天的当前等待项，并在首次处理命令时固定其目标。任务执行或待答期间可处理本聊天的 `/new` 和 `/stop`。`/new` 切换期间，该聊天发往这个工作区的后续普通输入留待新会话就绪后按顺序处理。命令结果和任务终态分别关联各自请求，回传原聊天。停止或原生调用的结果未定时，暂停冲突操作。

### 4.2 最小持久记录与恢复

小原AI助手服务端是聊天序号的唯一分配方。所有节点复用聊天存储中按 `conversationId` 维护的同一条递增序列，用户消息、内置 Agent 消息和不同机器人的独立回复共用它。已有聊天承接历史记录的顺序和末尾序号。优先复用现有消息存储的原子追加能力。首次写入新消息时，在同一事务里完成业务查重、取下一个 `seq` 和写入消息，提交后再通知前端。并发且互无先后依赖的消息以提交顺序为准，`(conversationId, seq)` 在聊天记录中唯一。

服务端保存用户输入及其附件列表、待投递标记、原交办的进度和待答提示、回执及最终回复。输入重投沿用首次保存的正文、附件列表和原编号。Host 保存工作区、会话映射，以及各输入的 `requestId`、`seq` 和处理记录。附件列表参与输入指纹计算，同一请求重投复用原处理记录。原生调用前写入提交标记，补发使用已保存的原报文。

| 场景 | 处理要求 |
|---|---|
| 手机离线或离开聊天 | 任务继续。页面恢复后从原聊天读取最新阶段、待答问题或最终回复 |
| Host 普通断网 | 当前任务继续，重连后补发已保存的最终结果并上报最新心跳。服务端接入心跳消费后，按有效心跳控制新派发。活动任务的进度和待答问题按对应报文接入情况恢复 |
| Host 重启，已在 Host 入队且确定尚未提交运行时 | 回 `result`，`data.status=FAILED` 并说明未执行；用户需要时重新交办 |
| Host 重启，已提交任务没有确定结果 | 丢弃历史交办，保留请求去重记录并继续接单。相同请求的重复投递按已处理确认 |
| 指令或答复的原生提交结果不明 | 保留待核对状态和防重记录，重复请求复用该记录。指令及原交办的结果按各自约定回传 |
| 业务方会话映射 | 由业务方自己维护"小原AI助手会话 ↔ 业务会话"的对应关系（`conversationId` / `requestId` 均可作键），服务端不保存、不注入、不回显 |

重启后原样补发已落盘的确定结果。

Host 按回报产生顺序向 `aim-yai-bot-response` 发布。服务端多实例以同一个 `Shared` 订阅消费 `bot-gateway-response`，逐条 ACK；单条处理失败 negativeAck 重投，超过上限进 `bot-dlq`。

**同会话的顺序靠 `seq` 而不是 broker**：`aim-yai-bot-response` 是共享 topic，同会话的两条 `result` 可能被不同实例并行消费。每笔回复按 `requestId` 找回原入站记录，以回包带回的 `seq`（同时与入站记录核对）作为 `reply_to_seq` 落库；客户端按聊天记录自己的 `seq` 排序展示，因此即使落库顺序与发送顺序不同，最终看到的顺序仍然一致。

服务端核对 `requestId`（关联唯一键）及回包的 `botId`、`userId` 和输入 `seq`。用户输入按 `(conversationId, userId, clientMsgId)` 去重，重复提交返回原 `seq`。正文增量按 `(requestId, seqInReply)` 去重并按序拼接。思考事件按 `(requestId, seqInReasoning)` 去重并按序更新。工具起止事件按 `(requestId, seqInToolCall, type)` 去重。最终回复按 `requestId` 去重，终态写入和追加一条机器人回复在同一事务完成，重投复用已保存回复的 `seq`。进入终态后，迟到的流式帧和工具事件只确认消费。超过回包超时（附录 E）的回包丢弃并确认消费。

### 4.3 绑定生命周期与访问控制

Host 用 `userId` 和该用户下唯一的 `botId` 定位绑定。服务端按 `packageName` 查询 `bot_app_mapping`，把映射得到的小程序 `appId` 写入绑定记录。小程序按当前用户和该 `appId` 查询绑定状态。未绑定时，`POST /binding` 签发二维码。二维码中的令牌只能使用一次，默认有效期为 10 分钟。确认成功后令牌立即清空。令牌已用、过期或不存在时，确认接口返回 `410 BIND_TOKEN_EXPIRED`。Host 以 `/binding/status` 的 `bound` 字段判断绑定状态。

请求 topic 在发码时钉进 `bot_binding.request_topic`，之后永不重算。普通断线或 Host 重启后，Host 沿用原 `userId` 和 `botId` 调用 `GET /binding/status` 取回同一个 topic 并重新订阅——不需要重新扫码。

工作区选择仅在机器人绑定页更改，是 Host 的本机设置，服务端不感知。切换工作区不改变 `botId`、topic 和订阅。

用户从设置页确认解绑时，Host 以当前 `userId` 和本实例 `botId` 调用[解绑接口](#b7-post-bindingrevoke-解绑)。服务端清除绑定记录并尝试删除关联的请求 Topic。绑定记录不存在时视为解绑成功。成功后该用户的 `/binding/status` 返回 `bound=false` 和 `topic=null`。解绑请求失败或响应无法确认时，Host 通过状态接口核对绑定，再决定是否恢复订阅。历史消息保留原机器人署名。

机器人停用由 `bot_route.enabled` 控制。值为 `0` 时服务端停止派发，并提示「该机器人未接入」。两端继续校验用户和绑定身份，原生权限策略继续生效。

### 4.4 现有能力复用

机器人登记、结构化 @、以机器人身份回复、聊天历史和消息通知均复用小原AI助手的既有能力。服务端从聊天中的结构化提及识别目标机器人，正文中的名称和机器人自己的回复均不触发派发。

## 5. 实施与验收

先核验既有平台的可复用能力，再完成最小适配和联调。正文约束与附录契约共同作为验收依据，离线验证与企业实机证据分别记录。

### 5.1 接入核验

| 事项 | 负责核验 | 时间点 |
|---|---|---|
| 每实例独立机器人身份、机器人登记与停用、结构化 @ 的真实字段、聊天可见范围及按原机器人署名回复 | 小原AI助手接入方与实施者 | G1，确定消息路由前 |
| 真人发件人识别、登录态、跨节点会话序号分配与消息原子追加、原交办更新、按序补读聊天记录、机器人回复幂等写入及扫码入口 | 小原AI助手接入方与实施者 | G1，接口联调前 |
| 企业绑定接口的配置地址、IAM 受众、`401` 与 `403` 语义、两网的 `bot_app_mapping` 包名映射、未匹配时拒绝发码及 `userId` 与小程序登录用户的人员映射 | 小原AI助手提供方与实施者 | G1，开放绑定前 |
| 手机附件的上传记录、发件人使用权限、下载直链及其可用期，DSH Host 的文件服务可达性与原生附件接入 | 小原AI助手提供方与插件实施者 | G1 接口核验，G2 三端联调 |
| Pulsar 网络、TLS、按「业务方 × 用户」的请求 Topic 与共享 `aim-yai-bot-response` / `bot-dlq`、`Shared` 订阅与重投、生产者重发去重及保留窗口、积压保留和 SDK 打包闭包。核验请求 Topic 的生产权限仅授予服务端。停用某机器人后在旧连接和重连时验证派发确实停止 | Pulsar 提供方、打包与实施者 | G1 配置；G2 三端联调 |
| DSH 当前工作区识别与原生选择器、按选定工作区创建会话、请求与原生轮次关联、执行阶段与最终答复、原生追问与桌面核对 | 插件实施者 | G1 核验宿主接口，G2 实机验证 |
| 指令回执映射、心跳到期与状态展示、数据允许范围 | 项目负责人确认产品与技术取舍，实施者核验 | 技术契约评审；实施前冻结 |
| 聊天留存、时钟、断网及停止回执的实际行为 | 接入方提供既有规则，实施者验证 | G1 数据接入；G2 试点前 |

### 5.2 实施安排

`@heluo/forge-plugin-xiaoyuan` 作为独立 DSH 插件打包、配置和启停，设置入口为「设置 → 小原AI助手」。在启用小原AI助手的企业环境中，统一安装入口把通道插件与 `@heluo/forge-enterprise-bundle`（企业账号与模型）装配到同一个 DSH Profile。DSH 启动时按 Profile 加载插件和设置。研发工具套件 `@heluo/forge-engineering-bundle` 可按岗位需要独立安装，也可装配到同一 Profile。

| 部分 | 实施内容与准入 |
|---|---|
| 小原AI助手小程序 | 扫码确认绑定，向选定机器人发送正文和已上传的附件，按 `seq` 展示聊天，显示任务进度、思考和正文预览、工具名称、卡片、指令回执及最终回复。发起卡片提交时立即关闭该卡片 |
| 小原AI助手服务端 | 校验身份和可见性，向请求 Topic 投递 `input`、`card_action`。有附件的交办随 `input` 提供附件列表。按 `requestId` 定位原聊天，处理思考、工具起止和正文预览，幂等追加 `result` 并分配会话序号。确认与追问按附录 A.10 保存和合并卡片状态。绑定接口、心跳消费和阶段上报按各自契约联调 |
| DSH 插件 | 按[通道插件设计](../design/plugins/forge-xiaoyuan.md)接入输入分流、聊天队列、手机附件接收、原生会话、思考与正文流式回传、工具起止、确认与追问、最终回包和心跳上报 |
| 验证交付 | 先做离线协议与故障用例，再做企业环境及 macOS、Windows、麒麟实机联调，验证 Pulsar 原生依赖的安装与加载、独立安装及同一 Profile 内的组合装配 |

同机多个实例共享桌面时，互斥未验证前只开放一个实例的桌面控制。实现及实测状态按设计索引登记。

### 5.3 验收要求

| 验收编号 | 可判定的结果 |
|---|---|
| YX-01～03 | 同一聊天分别 @ 两个实例的机器人，只有被提及的实例收到任务，回复以对应机器人身份写回。普通对话由内置 Agent 回复。伪造、越权或同时涉及多个派发目标的 DSH 请求被拒绝。参数位置与北京时间符合约定 |
| YX-04～06、15、18、21 | 企业接入范围内，Host 通过 `POST /binding` 提交实例对应的 `userId`、`botId`、`packageName` 和 `botName`，包名无映射时返回 `400` 且不写库、不发码。映射有效时，通过 `GET /binding/status` 查询扫码结果。未绑定时 `POST /binding` 返回 `qrContent` + `expireAt`，未过期重复调用复用原码；过期后签发新码。本人确认前 `/binding/status` 返回 `bound=false`、`topic=null`，确认后返回 `bound=true` 与 `topic`。扫码者与申请用户不一致时 `confirm` 返回 `403`。令牌已用、过期或不存在时返回 `410 BIND_TOKEN_EXPIRED`，Host 以状态查询结果判断绑定是否完成。断线或重启后沿用原 `userId` 和 `botId` 调 `/binding/status` 取回同一 `topic`，无需重新扫码。绑定后以已保存的 Topic 为准，命名规则变更不影响现有绑定 |
| YX-34 | 绑定页有默认工作区时点击“连接手机”直接出码。绑定后从 A 切到 B，无需重新扫码，`botId` 和 Topic 保持一致。已排队的交办与待答问题继续在 A 处理，新交办在 B。切回 A 可接续原会话。Host 上报所选工作区，手机展示随心跳消费联调 |
| YX-37 | 已绑定的 DSH 拥有者在设置页确认解绑，Host 释放订阅并调用解绑接口。`unbound=false` 和 `topicRemoved=false` 均可完成解绑。接口失败后重新查询绑定状态。再次扫码可恢复订阅和接单 |
| YX-07～09、13～14、19～20 | 同一聊天在同一工作区连续交办时，两项任务各有自己的 `requestId`，在同一会话依次执行。第一项正在执行、第二项排队时，`/new` 立即取消第二项，待第一项实际结束再开新会话并回传命令结果。其他会话的任务照常处理。相同场景发送 `/stop` 只停止第一项，确认停止后回传命令结果，第二项照常开始。重投同一命令复用已保存的结果。重启取消尚未提交的交办。已提交但结果未定的历史交办保留去重记录并结束，Host 继续接收新交办 |
| YX-10、30 | 模型追问按原生选项展示，支持单选、多选、填写和多问题答复。单道自由文本题可直接 @ 回复。三类决策卡片保留各自的原生选项和作用范围。小程序发起提交即关闭卡片，服务端受理后刷新页面仍显示其关闭状态。DSH 接收有效答复后，Host 在原交办结束前上报 `interaction(closed)`，小程序按 `interactionId` 关闭对应卡片。验证重复投递、连续追问、旧卡片答复和两端并发，一项等待只接受一次有效答复，已关闭卡片遇迟到报文保持关闭。待答时其他聊天可完成交办，本聊天在原轮次结束后继续 |
| YX-11～12、16 | 任务出队和模型调用分别显示“开始处理”和“思考中”。两次实际调用同名工具各有一对起止报文，按调用序号配对。结束帧先到时保留已结束状态。节点切换或旧消息重投后，状态不回退、旧追问不重开，终态不被覆盖。工具参数和工具输出留在本机。阶段和工具调用在接入类型分流后验收 |
| YX-31 | 各类报文均含 `botId`，和 Topic 不符时拒绝处理。业务字段全部收在 `data` 内，外层只放公共字段；除 `heartbeat` 外的回包外层都带原请求的 `requestId` 与 `seq`，`seq` 与入站记录不符时丢弃。`heartbeat` 按外层 `userId` 和 `botId` 定位绑定。能够关联请求的回包须校验 `requestId` 与 `seq`。`status` 的 `data.topic` 与 `requestId` 对应的入站记录不符时丢弃。报文里不出现 `businessSessionId` / `historySummary`。多节点处理同聊天连续交办 A、B 和随后依次产生的两条回复，历史顺序为 A、B、A 的回复、B 的回复。前端反序收到通知、断线补读或结果重投后四条记录的序号和位置一致。`schemaVersion` 高于接收方版本时 `result` 进 DLQ、不猜测字段 |
| YX-35 | `delta` 在原生轮次完成前到达，`data.seqInReply` 从 `0` 连续递增，拼接内容只包含该次交办的可见文本增量。服务端多节点乱序消费或重投后，预览按帧序合并。`result` 写入原聊天的一条最终回复，缺片和迟到片段由终态收口 |
| YX-36 | 思考只产生 `reasoning_start` 和 `reasoning_end`，`data` 只包含状态序号 `seqInReasoning`。发送正文 `delta` 前，先结束仍在展示的思考段。同一请求内多段思考共用连续序号，回显原输入的 `requestId` 和 `seq`。服务端重复或乱序消费时按状态序号还原，终态关闭仍在展示的思考状态。对端消费与展示待联调 |
| YX-32 | Host 按有效绑定上报就绪心跳，重连和切换工作区后更新。服务端消费接入后，有效就绪心跳开放交办，未就绪或到期即暂停。过期、重复或乱序的心跳不能延长在线时间，`bot_route.enabled=0` 的机器人保持不派发。重连后首次送达的合法输入受理一次，重复投递返回原记录。心跳的 `userId` 与 `botId` 须对应有效绑定 |
| YX-33 | 在保存、发布、ACK 和原生调用前后中断，保留最小记录并按 §4.2 处置，不自动续跑或重复执行 |
| YX-38 | 正文附带多个文件、仅附件和纯文本交办均进入接单时选定的工作区和对应会话。附件重投只处理一次。链接失效或任一附件接收失败时，Host 在提交模型前以原 `requestId` 和 `seq` 回传 `INPUT_FILE_FAILED` |
| YX-17 | 企业网络、真实身份、目标平台包及端到端交办实际联调通过 |

文档检查和离线测试不等于企业联调或生产准入。验收证据分别记录本地实现、宿主探针、企业实机与目标平台结果。

## 附录 A. 消息协议

报文分两层：**外层**只放公共字段（版本、类型、归属、寻址、序号），**`data`** 只放该类型的业务字段。各类报文的接入状态见下表。

| 类型 | 方向 | 状态 | 用途 |
|---|---|---|---|
| `input` | 双向 | 小原下发文本已有实现，附件接收待实现，桌面上报待对端联调 | 请求 Topic 用于交办、附件、指令及自由文本答复，共享回包 Topic 用于同步关联会话的桌面提问 |
| `card_action` | 服务端 → Host | Host 支持，服务端投递与小程序提交待联调 | 用户在机器人卡片提交选择或填写的答案，见[附录 A.10](#a10-确认与追问报文) |
| `delta` | Host → 服务端 | Host 支持，对端消费与展示待联调 | 同一次回复新增的文本片段，见[附录 A.7](#a7-delta-流式文本片段) |
| `reasoning_start` | Host → 服务端 | Host 支持，对端消费与展示待联调 | 一段思考开始，见[附录 A.8](#a8-思考过程) |
| `reasoning_end` | Host → 服务端 | Host 支持，对端消费与展示待联调 | 当前思考段结束，见[附录 A.8](#a8-思考过程) |
| `tool_call_start` | Host → 服务端 | Host 支持，对端消费与展示待联调 | 工具开始执行及工具名称，见[附录 A.9](#a9-工具调用) |
| `tool_call_end` | Host → 服务端 | Host 支持，对端消费与展示待联调 | 已开始的工具调用结束，见[附录 A.9](#a9-工具调用) |
| `result` | Host → 服务端 | Host 已实现，文件列表保存与展示待联调 | 一次请求的最终回复，可带已交付文件列表（发布到共享 `aim-yai-bot-response`，见 A.3） |
| `heartbeat` | Host → 服务端 | Host 支持，对端消费与在线状态待联调 | 机器人在线与工作区心跳（外层带 `userId` 和 `botId`） |
| `status` | Host → 服务端 | 预留 | 执行阶段（开始处理、发起模型请求），带 `requestId`、`seq` 与 `data.topic` |
| `receipt` | Host → 服务端 | 待接入 | 新交办的拒绝原因 |
| `interaction` | Host → 服务端 | Host 支持，对端消费与展示待联调 | 展示或关闭模型追问、工具审批、应用授权、计划审阅卡片 |
| `error` | 双向 | 预留 | 协议级错误 |

完整往返见[附录 A.6](#a6-一次交办的消息顺序)。

> **本版删除的字段**：
> - `businessSessionId`（请求/响应）与 `historySummary` 不再出现在契约里。业务方自己维护"我的会话 ↔ 业务会话"的映射，服务端不读、不存、不回显。当前实现仍有 `BotResponseService` 里的 `upsertBusinessSession` 落库逻辑，接入前须一并去掉，否则会把业务方的会话 ID 写进 `bot_business_session` 表。
> - 请求外层 `userId` 标识交办人，`botId` 标识目标机器人。`data` 只承载输入内容和该类型的参数。

### A.1 报文格式

每条 Pulsar 报文都是一个 UTF-8 JSON 对象。下例只示意公共外层字段，`data` 留空；各类型 `data` 的完整取值见 A.2 起的分节示例。

Host 按消息类型读取协议定义的字段，忽略入站报文外层及嵌套对象中的额外字段。协议版本、必填字段及已定义字段的取值按各类型约定校验。

```json
{
  "schemaVersion": 1,
  "type": "input",
  "botId": "bot-jichu-dsh",
  "requestId": "550e8400-e29b-41d4-a716-446655440000",
  "conversationId": "chat-42",
  "seq": 101,
  "timestamp": 1763550000000,
  "userId": "000111",
  "data": {}
}
```

| 外层字段 | 类型 | 适用范围 | 用途 |
|---|---|---|---|
| `schemaVersion` | 整数 | 所有消息 | 契约版本，当前为 `1`。可选的输入附件字段沿用该版本。接收方遇到更高版本按协议错误处理 |
| `type` | 字符串 | 所有消息 | 接收方按上表分流。未知类型记录并确认消费 |
| `botId` | 非空字符串 | 所有消息 | 机器人 ID，须与该 topic 的归属一致；不一致直接丢弃 |
| `requestId` | UUID 字符串 | 请求及关联请求的回包 | 提问发起方生成。Host 为桌面上报的提问生成编号，其他请求编号取自服务端下发。相关回包原样带回该编号，并按其幂等。`error` 能定位请求时填写。`heartbeat` 按绑定归属关联 |
| `conversationId` | 非空字符串 | `input` / `card_action` | 小原AI助手的聊天编号。桌面上报使用 Host 保存的原聊天编号，`result` 和 `interaction` 按 `requestId` 关联原提问 |
| `seq` | 非负整数 | 请求与除 `heartbeat` 外的全部回包（`error` 同 `requestId`，定位不到请求时省略） | 触发本次请求的用户消息或卡片提交的序号（0～9007199254740991）。Host 为桌面提问生成已知最大提问序号加一，其他请求沿用服务端下发值。该轮回包回显原提问的序号 |
| `timestamp` | 整数 | 所有消息 | Unix 毫秒时间戳。`interaction` 的关闭和重投沿用该卡片的首次发布时间。`deadlineAt`、`expiresAt` 同为毫秒时间戳 |
| `userId` | 非空字符串 | 请求及回包，协议错误无法识别用户时省略 | 绑定账号标识。请求由服务端填入，关联回包沿用原值，心跳由 Host 填写当前绑定的值 |
| `data` | JSON 对象 | 所有消息 | 该类型的业务字段；没有业务字段时取 `{}` |

**Topic 拓扑**（与本文档早期草案的"每个机器人一对专属 Topic"不同，按当前实现）：

| 链路 | Topic | 说明 |
|---|---|---|
| 服务端 → Host | `{request-topic-prefix}{targetAgent}-{userId}`，按「业务方 × 用户」隔离 | 形如 `persistent://aim/prod/bot-request-meeting-10086`。业务方的桌面 Agent 是每用户一套，共用 topic 无法过滤（Pulsar 的 `Shared` / `Key_Shared` 只做负载均衡、不做内容过滤），因此一人一个 topic。绑定成功后由 `GET /binding/status` 的 `topic` 下发 |
| Host → 服务端 | 单一共享 `aim-yai-bot-response` | 订阅名 `bot-gateway-response`，`Shared` 多实例负载均衡，逐条 ACK，处理失败 negativeAck 重投，超过重投上限进 `bot-dlq`。思考事件、工具起止事件、`delta`、`result` 与 `heartbeat` 共用这条 Topic |

服务端以 `conversationId` 作为 Pulsar message key；topic 若分区，同会话请求落在同一分区。但顺序的最终依据仍是聊天存储里的 `seq`——投递侧按待投递记录的顺序发布，回包侧落库时记下 `reply_to_seq`，都不依赖 broker 的分区顺序。收件方核对 `botId` 与 topic 归属，不匹配即拒绝处理。原生 `sessionId` 仅在 Host 内部使用。可选字段不用时省略，只接受本文档定义的字段及类型。

### A.2 input 传递用户输入

**小原AI助手服务端 → Host。** 服务端将结构化 @ 解析为 `botId` 后，向该用户对该机器人的请求 Topic 转发正文和可选的附件。任务描述、自由文本答复、`/new` 和 `/stop` 均使用 `input`，`data.content.type` 固定为 `text`。普通交办可带 `data.files`。Pulsar message key 取 `conversationId`。重投沿用原 `requestId`、`seq` 和附件列表。

**Host → 小原AI助手服务端。** 已关联的原生会话接收桌面文本提问时，Host 用同一报文上报 `input` 到共享回包 Topic。`data.content.text` 为桌面原文，外层填写映射对应的 `conversationId`、当前绑定的 `userId` 和 `botId`、Host 生成的 `requestId` 与 `seq`。上报只用于将这条用户消息同步到原聊天。同一原生轮次的追问及最终回包沿用本次提问的两个编号。

> 关联请求的所有回包都原样带回 `requestId` 和 `seq`。服务端按 `requestId` 查找输入，核对 `seq`，保存最终结果时将它记为 `reply_to_seq`。

| `data` 字段 | 类型 | 要求 |
|---|---|---|
| `content.type` | 字符串 | 必填，固定为 `text` |
| `content.text` | 字符串 | 必填，原文照传。仅附件交办填写 `""`，其余输入须含至少一个非空白字符 |
| `files` | 数组 | 可选，仅用于小原AI助手服务端下发普通交办。按用户选择顺序排列，无附件时省略，空数组按无附件处理 |
| `files[].display` | 字符串 | 文件项必填，供 DSH 展示的非空文件名，保留原有扩展名。存储位置由 DSH 管理 |
| `files[].url` | 字符串 | 文件项必填，DSH Host 可访问的绝对 HTTP(S) 下载直链。HTTP `GET` 成功后返回文件原始字节 |
| `deadlineAt` | 整数 | 交办的回包截止时间（Unix 毫秒），取发出时刻加回包超时（附录 E） |
| `replyTo` | 对象 | 可选。服务端在绑定用户 @ 回复当前唯一的自由文本问题时填写卡片引用，格式见[附录 A.10](#a10-确认与追问报文) |

**纯文本交办**

```json
{
  "schemaVersion": 1,
  "type": "input",
  "botId": "bot-jichu-dsh",
  "requestId": "550e8400-e29b-41d4-a716-446655440000",
  "conversationId": "chat-42",
  "seq": 101,
  "timestamp": 1763550000000,
  "userId": "000111",
  "data": {
    "content": {
      "type": "text",
      "text": "请根据关联的 Gitee Issue 汇总项目进展。"
    },
    "deadlineAt": 1763551800000
  }
}
```

**带正文和附件的交办**

```json
{
  "schemaVersion": 1,
  "type": "input",
  "botId": "bot-demo-dsh",
  "requestId": "550e8400-e29b-41d4-a716-446655440001",
  "conversationId": "chat-42",
  "seq": 102,
  "timestamp": 1763550001000,
  "userId": "user-demo",
  "data": {
    "content": {
      "type": "text",
      "text": "请结合周报和截图，汇总本周项目进展。"
    },
    "files": [
      {
        "display": "周报.md",
        "url": "https://files.corp.example/files/demo-01/weekly.md"
      },
      {
        "display": "进度截图.png",
        "url": "https://files.corp.example/files/demo-02/progress.png"
      }
    ],
    "deadlineAt": 1763551801000
  }
}
```

> **请求归属**。Host 根据绑定状态返回的请求 Topic 建立订阅，核对外层 `userId` 和 `botId` 与本次绑定一致。

> **不再下发 `businessSessionId` / `historySummary`**：业务方自己维护"我的会话 ↔ 业务会话"的映射——它在收到首条 `input` 时按 `requestId`（或 `conversationId`）建映射即可，服务端不做注入也不回显。原设计里服务端替业务方转发会话 ID，等于把双方的会话模型耦合在一起；本版去掉后，会话归属的唯一权威在业务方。

Host 按下表顺序处理首次接收的输入。表中的 `receipt` 与 `status` 项待接入。

| 输入与当前会话状态 | Host 处理 | 回传 |
|---|---|---|
| 带 `data.replyTo` 的自由文本答复 | Host 按附录 A.10 核对卡片归属与原生等待项，转交有效答复 | DSH 接收答复后上报 `interaction(closed)`。原交办结束时交付其 `result` |
| 完整命令 `/new` 或 `/stop` | `/new` 结束旧会话并取消其全部排队任务，`/stop` 只停止当前聊天的活动任务。命令按纯文本提交 | 命令自己的 `result`，原任务另行回传各自的结果 |
| Host 收到的其他斜杠命令（含带参数的命令） | 直接结束该请求，不提交给模型 | 命令自己的 `result`，`data.status=FAILED`，`data.error.code=UNSUPPORTED_COMMAND`。已过期的输入优先返回过期说明 |
| 其余普通输入 | 在接收时选中的工作区，为本聊天查找或创建会话并排队。出队后接收附件，将正文和附件提交到同一轮。会话切换期间按 §4.1 处理 | 原输入的 `status` 和最终 `result`（都按原请求的 `requestId` 关联）。附件接收失败时直接回传 `result` |

Host 先按 `requestId` 查重。同号同内容复用原处理记录，同号异内容按 `REQUEST_ID_CONFLICT` 处理。未就绪时拒绝新交办的 `receipt`（`rejected`、`DSH_NOT_READY`）待接入。

小原服务端仅向已完成附件接收验证的 Host 下发 `files`。灰度顺序为升级 Host、核验文件链路、开放附件交办。旧版 Host 会忽略 `files`，带正文的输入可能被当成纯文本执行。

### A.3 result 交付最终回复

**Host → 小原AI助手服务端。** 交办和发给 Host 的斜杠命令各以一条最终结果结束。Host 在外层带回该请求的 `requestId` 和 `seq`。服务端按 `requestId` 关联与去重，按 `seq` 核对归属并记入 `reply_to_seq`。任务结束后一次回传完整内容，命令在状态确认后回传结果。服务端首次保存时为该条机器人回复分配新的会话 `seq`。

**发布到哪个 topic**：`result` 发布到**共享的回包 topic**，`data.topic` 那种按用户隔离的请求 topic 只用于**接收**，不能用来回包。名字按接入环境的 `app.bot.response-topic` 配置（u8：`persistent://aim/aim-ns/aim-yai-bot-response`；dev：`persistent://aim/dev/aim-yai-bot-response`），订阅名 `bot-gateway-response`。回包 topic 全局只有一条，服务端靠外层 `botId` 与 `requestId` 分辨归属，因此**报文里不需要、也不允许**自带 topic 字段（见 A.1 的 Topic 拓扑）。

| `data` 字段 | 类型 | 要求 |
|---|---|---|
| `status` | 字符串 | 必填，取 `SUCCESS` 或 `FAILED` |
| `content.type` | 字符串 | 有正文时必填，固定为 `text` |
| `content.text` | 字符串 | `SUCCESS` 时为完整正文。达到模型输出上限时，有可见正文则随 `FAILED` 提供已生成的部分 |
| `files` | 数组 | `status=SUCCESS` 且交付文件时填写。每个已上传文件占一项 |
| `files[].display` | 字符串 | 文件项必填，供小程序展示的文件名，保留扩展名 |
| `files[].url` | 字符串 | 文件项必填，查看端可直接访问的绝对地址，包含 `http://` 或 `https://` |
| `error.code` | 字符串 | 不支持的命令为 `UNSUPPORTED_COMMAND`。达到模型输出上限时为 `OUTPUT_TOKEN_LIMIT`。输入附件接收失败时为 `INPUT_FILE_FAILED`。其余失败可省略 |
| `error.message` | 字符串 | `status=FAILED` 时必填，填写可向用户展示的说明 |

成功结果的回复正文放在 `data.content`。Host 在发送前将内联 Markdown 中指向工作区相对路径、文件地址或本机回环地址的链接和图片引用转成显示文字，普通网页链接保留。文件访问入口由 `data.files` 提供。仅交付文件时，`content.text` 填写简短说明。服务端保存正文和文件列表，小程序以 `display` 显示文件名，点开后访问 `url`。附录 E 的正文长度限制作用于 `content.text`，文件列表中的地址按原值保存。重复交付沿用已保存的文件列表和地址。

```json
{
  "schemaVersion": 1,
  "type": "result",
  "botId": "bot-jichu-dsh",
  "requestId": "550e8400-e29b-41d4-a716-446655440000",
  "seq": 101,
  "timestamp": 1763550060000,
  "userId": "000111",
  "data": {
    "status": "SUCCESS",
    "content": {
      "type": "text",
      "text": "本周完成需求评审 3 项，消息联调仍待安排。"
    }
  }
}
```

交付一个 Markdown 文件的报文。

```json
{
  "schemaVersion": 1,
  "type": "result",
  "botId": "bot-jichu-dsh",
  "requestId": "550e8400-e29b-41d4-a716-446655440001",
  "seq": 102,
  "timestamp": 1763550070000,
  "userId": "000111",
  "data": {
    "status": "SUCCESS",
    "content": {
      "type": "text",
      "text": "文件已生成。"
    },
    "files": [
      {
        "display": "hello-world.md",
        "url": "http://files.corp.example:8787/files/example/hello-world.md"
      }
    ]
  }
}
```

失败时用 `data.error.message` 返回可向用户展示的说明，有适用错误码时放入 `data.error.code`。模型达到输出上限时，`error.code` 为 `OUTPUT_TOKEN_LIMIT`。Host 用该轮 DSH 已记录的可见正文填入 `content`，没有可见正文时省略 `content`。正文使用与成功回包相同的链接处理规则和长度上限。小原AI助手服务端按 `requestId` 保存部分正文及错误说明，小程序在同一条机器人回复中展示两者。

```json
{
  "schemaVersion": 1,
  "type": "result",
  "botId": "bot-jichu-dsh",
  "requestId": "550e8400-e29b-41d4-a716-446655440000",
  "seq": 101,
  "timestamp": 1763550060000,
  "userId": "000111",
  "data": {
    "status": "FAILED",
    "content": {"type": "text", "text": "已完成前两项检查。"},
    "error": {"code": "OUTPUT_TOKEN_LIMIT", "message": "已达到模型输出上限，回复未完成。"}
  }
}
```

Host 核对请求归属后，发现附件校验、下载或原生接收失败时，在提交模型前结束该交办。回包沿用原输入的 `requestId` 和 `seq`，`data` 填写 `status=FAILED` 和 `error`。

```json
{
  "schemaVersion": 1,
  "type": "result",
  "botId": "bot-demo-dsh",
  "requestId": "550e8400-e29b-41d4-a716-446655440001",
  "seq": 102,
  "timestamp": 1763550011000,
  "userId": "user-demo",
  "data": {
    "status": "FAILED",
    "error": {
      "code": "INPUT_FILE_FAILED",
      "message": "附件「周报.md」下载失败，请重新发送。"
    }
  }
}
```

已进入执行的任务按 `requestId`、`sessionId` 和原生轮次关联结果。排队时取消的任务可直接回传 `status=FAILED`、`error.message` 为取消说明（本期契约没有独立的 `cancelled` 终态）。Pulsar 重投沿用同一 `requestId`、同一 `seq` 和同一份结果，服务端复用首次入库时生成的回复序号；超时（附录 E）之后到达的 `result` 直接丢弃。

服务端对 `schemaVersion` 高于自身版本的 `result` 按协议错误处理，不猜测字段。

图中 `accepted` 表示服务端已受理交办。Host 拒绝接单时，以 `receipt` 回传 `rejected`。`running` 期间上报执行阶段，`waiting` 时发出待答问题。`queued` 和 `cancelling` 用于 Host 调度，结果不明按 §4.2 核对。`stopped` 是 Host 内部的取消终态，回传 `data.status=FAILED` 和取消说明。

```mermaid
stateDiagram-v2
    [*] --> accepted
    accepted --> failed: 命令不支持或请求已过期
    accepted --> queued: Host 持久接收
    accepted --> rejected: 首次接收被拒绝
    queued --> running: 轮到执行并提交原生任务
    queued --> failed: 提交前附件接收失败
    queued --> stopped: /new 取消旧会话的排队任务
    running --> waiting: 提出问题
    waiting --> running: 答复被原生接收
    running --> cancelling: 接收停止请求
    waiting --> cancelling: 接收停止请求
    cancelling --> stopped: 确认实际停止
    running --> completed: 本轮执行完成
    running --> failed: 确认执行失败
    rejected --> [*]: receipt state=rejected
    stopped --> [*]: result status=FAILED（含取消说明）
    completed --> [*]: result status=SUCCESS
    failed --> [*]: result status=FAILED
```

### A.4 heartbeat 上报机器人心跳

**Host → 小原AI助手服务端。** Host 向共享的 `aim-yai-bot-response` 发布心跳。服务端按外层 `type` 分流，心跳消费及在线状态待联调。

服务端用报文外层的 `userId` 与 `botId` 查找有效绑定，并按[附录 B.6](#b6-心跳与在线状态)更新在线状态。`data.ready` 与 `data.expiresAt` 必填。Host 在绑定、身份和 Pulsar 连接有效时上报，采用当前工作区的显示名称。连接建立或恢复、切换工作区、接单状态变化时立即上报，其余时间按周期续报。断开连接、退出登录或停用后，上次心跳自然到期。心跳周期与有效期见附录 E。

```json
{
  "schemaVersion": 1,
  "type": "heartbeat",
  "botId": "bot-jichu-dsh",
  "timestamp": 1763550120000,
  "userId": "000111",
  "data": {
    "ready": true,
    "expiresAt": 1763550150000,
    "workspaceName": "示例项目"
  }
}
```

| `data` 字段 | 类型 | 要求 |
|---|---|---|
| `ready` | 布尔 | 必填。`true` 表示可接单；`false` 表示暂停 |
| `expiresAt` | 整数 | 必填。Unix 毫秒（与全文一致，不用 ISO 8601 字符串）；取发出时刻加有效期 |
| `workspaceName` | 字符串 | 可选。展示用；省略时沿用服务端最近记录 |

心跳不带 `requestId` / `seq`——它不关联某次请求，也不需要回包，只更新在线状态。服务端丢弃已到期、重复或乱序的心跳，详见[附录 B.6](#b6-心跳与在线状态)。

### A.5 标识

独立 DSH 实例对应一个 `botId`。小程序每次新发送生成一个客户端发送键用于去重；服务端在保存输入时生成 `requestId`，重投沿用原值。Host 在任务所属工作区内用 `(botId, conversationId)` 定位原生会话；除心跳外的所有回包都用外层 `requestId` 关联具体请求。UUID 按 UUID 字符串校验，其他编号为非空字符串。

**`conversationId`、`requestId`、`seq` 是三个层级**：

- `conversationId` 是**一条聊天**的编号，一对一映射到 Pulsar message key。一条聊天对同一机器人可以发很多次，所以它只能定位到"哪条聊天"，定位不到"哪一次请求"。
- `requestId` 是**一次请求**的编号。服务端每次保存 `input` 或 `card_action` 时生成，用于请求去重及关联回包。交办的卡片和结果沿用原交办的编号。
- `seq` 是**触发本次请求的那条用户消息**在聊天中的位置。请求里由服务端填，Host 在回包里原样返回，服务端据此核对回包确属这条交办，并记为 `reply_to_seq`。

`heartbeat` 以外层的 `userId`、`botId` 关联绑定。`status` 用 `requestId` 定位原请求并回显 `seq`，`data.topic` 用于核对请求 Topic。

| 字段 | 类型 | 定义与生成规则 |
|---|---|---|
| requestId | UUID | 服务端为每次请求生成，Host 原样带回。作为请求关联、`result` 和 `receipt` 幂等键。流式片段和确认卡片在原请求内按各自字段合并 |
| seq | 非负整数 | 触发本次请求的用户消息或卡片提交的会话序号。请求里由服务端填，Host 随关联回包回带该序号 |
| conversationId | 字符串 | 小原AI助手现有聊天标识，用于会话映射及回复归属；只出现在**请求**外层，回包不重复 |
| userId | 字符串 | 绑定账号标识。请求填写交办人，关联回包沿用原值，心跳填写该 Host 所服务的绑定用户 |
| botId | 字符串 | 小原AI助手中可被 @ 的机器人标识，普通重连沿用。服务端解析聊天中的 @ 后，在所有 Pulsar 报文外层填写 `botId`；收件方核对它与 topic 归属一致 |
| bindToken | 字符串 | 服务端签发的一次性绑定令牌，确认成功后立即清空。二维码内容形如 `aimbot://bind?token=<bindToken>&botId=<botId>`，有效期见附录 E |

### A.6 一次交办的消息顺序

员工在项目聊天中 @ 办公助手，请它根据关联的 Gitee Issue 汇总项目进展。原交办以 `requestId` 关联它的最终结果，聊天编号为 `conversationId=chat-42`。

| 顺序 | 谁发给谁 | 报文和聊天中的变化 |
|---|---|---|
| 1. 交办 | 用户 → 小原AI助手 | 用户在原聊天 @ 办公助手。服务端首次保存这条输入时分配会话序号，例如 `seq=101` |
| 2. 派发 | 服务端 → Host | 派发 `input`，外层带服务端新生成的 `requestId` 与原输入序号 `seq=101`。Host 核对 `botId` 与订阅的 topic 归属一致，并核对外层 `userId`，并将交办排队 |
| 3. 交付 | Host → 服务端 | `result` 外层回带原请求的 `requestId` 与 `seq`，成功时 `data.content.text` 携带完整回复。服务端把正文保存为独立回复，为其分配本聊天的下一个序号 |

同一聊天连续提交 A、B 两项交办，随后机器人依次回复 A、B。下表中 A、B 代表两条输入各自的 `requestId`（回包只认它）。服务端按 `requestId` 找到入站记录，从而拿到该交办的 `conversationId` 与原 `seq`，落库时把原 `seq` 记为 `reply_to_seq`；聊天记录自己的 `seq` 决定该记录在前端的位置。

| 发生顺序 | Pulsar 报文 | 聊天记录及展示序号 |
|---|---|---|
| 用户交办 A | `input`，原输入 A，`seq=101` | A 的输入，101 |
| 用户交办 B | `input`，原输入 B，`seq=102` | B 的输入，102 |
| 机器人回复 A | `result`，`requestId=A`（`seq=101`） | A 的独立回复，103（`reply_to_seq=101`） |
| 机器人回复 B | `result`，`requestId=B`（`seq=102`） | B 的独立回复，104（`reply_to_seq=102`） |

A 的结果重投仍带 `requestId=A` 与同样的 `seq=101`，已保存的回复仍是 103。若手机先收到 104 的通知，上次已读到 102，则补读原聊天，按 103、104 显示两条回复。

工作区未切换时，若第一项仍在运行且没有提出问题，第二条 @ 进入同一会话排队。如果当前已在等待统计周期，“本周”就交给原任务。两种情况下，服务端均通过 `input` 投递原文。

### A.7 delta 流式文本片段

Host 将当前交办轮次的可见文本增量发送为 `delta`，使用与最终回复相同的本机链接处理规则。普通文字即时发送，跨片段的 Markdown 链接暂存至可识别后发送。消息发布到与 `result` 相同的 `aim-yai-bot-response` Topic，外层公共字段与 `result` 一致，`requestId` 和 `seq` 原样取自该次输入。

| `data` 字段 | 类型 | 要求 |
|---|---|---|
| `seqInReply` | 非负整数 | 本次回复的帧序号，从 `0` 开始，每帧严格加 `1`，连续且唯一 |
| `text` | 字符串 | 本帧处理后新增的文字，保留正文空白 |

```json
{
  "schemaVersion": 1,
  "type": "delta",
  "botId": "bot-jichu-dsh",
  "requestId": "6ba7b810-9dad-11d1-80b4-00c04fd430c8",
  "seq": 101,
  "timestamp": 1763550040000,
  "userId": "000111",
  "data": { "seqInReply": 3, "text": "正在汇总 12 个关联 Issue……" }
}
```

Host 按产生顺序发送片段，并校验当前登录身份和绑定。每帧由 Pulsar 确认后继续发送下一帧。达到输出上限时，Host 送完该次预览队列中已生成的片段，再交付带结束原因的 `result`。片段发布失败时结束预览，已记录的部分正文随终态交付。终态提交到本地待发队列后立即触发发送，断线期间的结果按重连补发规则交付。

服务端按 `type` 分流，核对归属后对片段去重并按帧序拼接。同一 `requestId` 的流式内容更新小程序中的同一个临时气泡。服务端保存最终回复时分配聊天 `seq`，小程序用终态正文替换临时内容，并在 `FAILED` 时展示错误说明。漏帧或断线后可用最新预览或最终回复恢复展示。

### A.8 思考过程

Host 向 `aim-yai-bot-response` 发布 `reasoning_start` 和 `reasoning_end`，同步当前交办的思考状态。两种报文使用 `result` 的 7 个公共外层字段，原样回显输入的 `requestId` 和 `seq`。

| `type` | `data` | 含义 |
|---|---|---|
| `reasoning_start` | `{"seqInReasoning":0}` | 打开当前思考段 |
| `reasoning_end` | `{"seqInReasoning":1}` | 关闭当前思考段 |

```json
{
  "schemaVersion": 1,
  "type": "reasoning_start",
  "botId": "bot-dsh-example",
  "requestId": "6ba7b810-9dad-11d1-80b4-00c04fd430c8",
  "seq": 101,
  "timestamp": 1763550040000,
  "userId": "000111",
  "data": { "seqInReasoning": 0 }
}
```

DSH 开始思考时，Host 打开一段思考展示。若发送正文 `delta` 时思考段仍打开，Host 先发送 `reasoning_end`，随后发送正文。原生思考块全部关闭或模型调用正常提交时，Host 也会结束仍打开的思考段。后续恢复思考时，Host 开启下一段。思考文字保留在 DSH。

`seqInReasoning` 为非负整数，同一请求的思考起止状态从 `0` 连续编号。同一交办的流式帧共用发送队列，逐帧等待 Pulsar 确认。

服务端按 `(requestId, seqInReasoning)` 去重并按连续序号转发。小程序收到 `reasoning_start` 时展示「思考中」，收到 `reasoning_end` 时结束本段思考。流式预览中断时由最终 `result` 关闭仍在展示的思考状态。正文和最终回复分别由 `delta` 与 `result` 交付。

### A.9 工具调用

Host 将同一次工具调用的开始与结束分别发布到 `aim-yai-bot-response`。两种报文使用 `result` 的 7 个公共外层字段，原样回显本次输入的 `requestId` 和 `seq`。

| `type` | 发送时机 |
|---|---|
| `tool_call_start` | DSH 通过权限检查并分派工具 |
| `tool_call_end` | 已开始的调用到达终态，包括完成、失败或取消 |

| `data` 字段 | 类型 | 要求 |
|---|---|---|
| `toolName` | 非空字符串 | 供聊天展示的中文操作名称。Host 按 DSH 工具注册名精确匹配，未匹配时原样发送注册名 |
| `seqInToolCall` | 非负整数 | 同一 `requestId` 下的工具分派序号，从 `0` 逐次加 `1`。同一次调用的开始帧和结束帧共用该序号 |

```json
{
  "schemaVersion": 1,
  "type": "tool_call_start",
  "botId": "bot-dsh-example",
  "requestId": "6ba7b810-9dad-11d1-80b4-00c04fd430c8",
  "seq": 101,
  "timestamp": 1763550050000,
  "userId": "000111",
  "data": { "toolName": "读取文件", "seqInToolCall": 0 }
}
```

配对的 `tool_call_end` 沿用上例的 `data`，`timestamp` 记录该次调用的结束时间。`toolName` 仅供显示，不同工具可以同名，例如 `grep` 和 `glob` 都显示为“搜索代码”。工具参数和执行输出保留在 DSH 原生会话。

服务端按 `(requestId, seqInToolCall)` 配对并按 `(requestId, seqInToolCall, type)` 去重。同名或并行执行的工具各用自己的调用序号。小程序在原交办下按调用序号展示工具，收到结束事件时关闭对应工具的运行状态。结束帧先到时保留已结束状态。最终 `result` 关闭仍在显示的工具运行状态。

### A.10 确认与追问报文

#### A.10.1 `interaction` 展示和关闭卡片

Host 将各聊天当前的原生等待项发布到共享回包 Topic。同一交办存在多个原生等待项时，按原生事件到达顺序逐张开放卡片。外层 `requestId` 和 `seq` 回显原交办，`timestamp` 记录卡片首次发布的时间。同一交办的卡片由 `interactionId` 区分。

| `data` 字段 | 类型 | 说明 |
|---|---|---|
| `state` | 字符串 | `open` 展示卡片，`closed` 关闭卡片 |
| `interactionId` | UUID 字符串 | Host 为每张卡片生成的唯一标识，打开、答复、关闭和重投均使用同一个值 |
| `kind` | 字符串 | `open` 时必填。`question` 为模型追问，`tool_approval` 为普通工具审批，`app_approval` 为 Computer Use 应用授权，`plan_review` 为计划审阅 |
| `questions` | 数组 | `open` 时必填，至少一项。模型追问可以有多个问题，其余类型各有一个 |

| `questions[]` 字段 | 类型 | 说明 |
|---|---|---|
| `id` | 非空字符串 | 当前卡片内唯一的问题键。沿用原生问题键，普通工具审批使用 `approval` |
| `question` | 非空字符串 | 显示的问题或待确认操作 |
| `detail` | 字符串 | 可选，显示必要的上下文。计划审阅填写计划正文 |
| `options` | 数组 | 选项列表，每项包含非空的提交值 `value`、展示名 `label`，可带说明 `description`。同一问题内 `value` 唯一。无选项的自由文本问题省略此字段 |
| `multiSelect` | 布尔 | 可选，默认 `false`。表示该模型追问可选多项 |
| `allowCustom` | 布尔 | 可选，默认 `false`。表示该模型追问可以填写自由文本 |

| 场景 | 卡片内容和原生处理 |
|---|---|
| 模型追问 | 按 DSH 提供的问题与选项展示，`value` 沿用原生选项值。Host 将每个问题的选择和填写内容交给原追问 |
| 普通工具审批 | 展示当前工具及请求原因。按 `allowed-once`、`rejected` 提交「允许一次」「拒绝」，对应 DSH 的一次性操作决定 |
| 应用授权 | 展示目标应用、原生选项和授权范围。已核对的 Web `0.2.1-rc.3` 使用本次任务授权，桌面 `0.2.2-rc.1` 本机构建使用本会话授权。DSH 提供持久授权选项时，卡片显示「始终允许」及其范围。Host 提交所选的原生值 |
| 计划审阅 | 展示计划正文和「同意执行」「要求修改」。「同意执行」交给原生计划审阅。「要求修改」关闭本次审阅，保留计划模式，用户可在原聊天补充修改意见 |

模型追问示例。

```json
{
  "schemaVersion": 1,
  "type": "interaction",
  "botId": "bot-dsh-example",
  "requestId": "6ba7b810-9dad-11d1-80b4-00c04fd430c8",
  "seq": 101,
  "timestamp": 1763550120000,
  "userId": "000111",
  "data": {
    "state": "open",
    "interactionId": "0f37496b-8798-438d-8081-2be7db67bd11",
    "kind": "question",
    "questions": [{
      "id": "period",
      "question": "按哪个时间段汇总项目进展？",
      "options": [{ "value": "本周", "label": "本周" }, { "value": "上周", "label": "上周" }],
      "allowCustom": true
    }]
  }
}
```

其他三种卡片沿用相同外层，`data` 分别如下。

```json
{
  "state": "open",
  "interactionId": "0f37496b-8798-438d-8081-2be7db67bd12",
  "kind": "tool_approval",
  "questions": [{
    "id": "approval",
    "question": "是否允许本次工具操作？",
    "detail": "读取工作区之外的一份项目说明需要确认。",
    "options": [
      { "value": "allowed-once", "label": "允许一次" },
      { "value": "rejected", "label": "拒绝" }
    ]
  }]
}
```

```json
{
  "state": "open",
  "interactionId": "0f37496b-8798-438d-8081-2be7db67bd13",
  "kind": "app_approval",
  "questions": [{
    "id": "cua-app-access",
    "question": "是否授权 DSH 操作示例日历应用？",
    "options": [
      { "value": "Allow for this session", "label": "本会话允许", "description": "授权当前 DSH 会话访问此应用" },
      { "value": "Deny", "label": "拒绝" },
      { "value": "Always allow", "label": "始终允许", "description": "在当前 DSH Profile 持久保存对该应用的授权" }
    ]
  }]
}
```

```json
{
  "state": "open",
  "interactionId": "0f37496b-8798-438d-8081-2be7db67bd14",
  "kind": "plan_review",
  "questions": [{
    "id": "plan-review",
    "question": "是否按这个计划执行？",
    "detail": "1. 收集关联 Issue。\n2. 汇总已完成事项和待办。",
    "options": [
      { "value": "Approve", "label": "同意执行" },
      { "value": "revise", "label": "要求修改" }
    ]
  }]
}
```

#### A.10.2 `card_action` 提交选择与填写内容

小程序发起提交即关闭该卡片，提交请求失败沿用普通发送失败提示。服务端核对登录用户、卡片归属和答复内容，在保存待投递请求时一并关闭卡片，再向该机器人的请求 Topic 投递。外层的 `requestId`、`seq` 和 `timestamp` 属于本次提交。`data.replyTo` 包含两个字段，`requestId` 取原 `interaction(open)` 的外层任务编号，`interactionId` 取原报文 `data` 中的卡片标识。重投沿用本次提交的外层编号和完整内容。

```json
{
  "schemaVersion": 1,
  "type": "card_action",
  "botId": "bot-dsh-example",
  "requestId": "550e8400-e29b-41d4-a716-446655440000",
  "conversationId": "chat-42",
  "seq": 103,
  "timestamp": 1763550130000,
  "userId": "000111",
  "data": {
    "replyTo": { "requestId": "6ba7b810-9dad-11d1-80b4-00c04fd430c8", "interactionId": "0f37496b-8798-438d-8081-2be7db67bd11" },
    "answers": [{ "id": "period", "selected": ["本周"] }]
  }
}
```

`answers` 为非空数组，与卡片问题一一对应。`id` 对应卡片的问题键，`selected` 传选项的 `value` 数组。单选最多一项，多选可传多个互异值。`allowCustom=true` 时可在 `custom` 填写非空文本，`custom: null` 按未填写处理。单选的自填答案用 `selected: []` 和 `custom`，多选可同时提交所选值与自填内容。明确跳过模型问题时提交 `selected: []`。权限确认及计划审阅须提交一个明确的卡片按钮值。计划审阅的 `revise` 对应关闭本次审阅以接收修改意见。

用户直接 @ 机器人回答当前唯一的自由文本问题时，普通 `input` 的 `data.content.text` 保留原文。服务端在首次保存输入时写入该卡片的 `data.replyTo` 并关闭卡片。引用结构与 `card_action` 相同。Host 将有效输入的原文交给该问题。

#### A.10.3 答复处理与卡片状态

Host 提交答复前核对登录身份、绑定、聊天归属和答复内容。`replyTo.requestId` 关联当前交办，`replyTo.interactionId` 必须匹配该交办当前打开的卡片。当前等待项只接受一次有效答复。同一提交的重投按外层 `requestId` 复用处理记录，失效或无效的提交由 Host 记录后结束处理。

DSH 接收手机端或桌面端的有效答复后，Host 立即上报 `interaction(closed)`。任务停止或原生等待撤销时使用同一报文。关闭报文沿用原卡片的外层字段，包括 `requestId`、`seq` 和首次 `timestamp`，`data` 包含 `state: "closed"` 和原卡片的 `interactionId`。服务端按 `interactionId` 合并卡片状态，并将该字段传给小程序。小程序只关闭该 ID 对应的卡片。若 `closed` 先于 `open` 到达，服务端保留该 ID 的已关闭状态。原交办 `result` 关闭其仍打开的卡片。

关闭上述模型追问卡片的报文。

```json
{
  "schemaVersion": 1,
  "type": "interaction",
  "botId": "bot-dsh-example",
  "requestId": "6ba7b810-9dad-11d1-80b4-00c04fd430c8",
  "seq": 101,
  "timestamp": 1763550120000,
  "userId": "000111",
  "data": { "state": "closed", "interactionId": "0f37496b-8798-438d-8081-2be7db67bd11" }
}
```

同一交办只向用户提供最新卡片操作。普通重连时，Host 可重报仍在等待的卡片，沿用该卡片首次发布的报文。Host 重启或答复结果不明时按 §4.2 核对。

## 附录 B. 绑定接口

Host 发起绑定并查询扫码结果，手机端负责确认绑定。

| 方法 | 路径 | 调用方 | 访问要求 | 用途 |
|---|---|---|---|---|
| `POST` | `/api/chat/bot/binding` | Host | 企业模式使用 IAM Access Token | 发起绑定，未绑定时返回二维码内容 |
| `GET` | `/api/chat/bot/binding/status` | Host | 企业模式使用 IAM Access Token | **只读**轮询扫码结果；已绑定时给出 `topic` |
| `POST` | `/api/chat/bot/binding/confirm` | 小程序 | 用户登录 token | 扫码确认绑定 |
| `POST` | `/api/chat/bot/binding/revoke` | Host | 企业模式使用 IAM Access Token | 解除绑定并尝试清理请求 Topic |

GET 的业务参数放在 query，POST 的业务参数放在 JSON body。小程序在请求头传递用户登录凭据。JSON 使用 UTF-8。

`input` 由 `POST /api/chat/bot/messages` 触发，`card_action` 由 `POST /api/chat/bot/card-actions` 触发。两者使用小程序登录态，服务端以 HTTP 状态码返回提交状态。卡片提交受理后返回 `202`。交办的最终 `result` 写入原聊天。

**响应格式**：成功时直接返回业务对象；失败时由全局异常处理返回
`{"status":<HTTP状态码>,"error":"<短语>","message":"<说明>"}`，HTTP 状态码与 `status` 一致。因此客户端**按 HTTP 状态码判断**，`message` 仅用于展示与排障。

### B.1 配置与身份

Host 按所选环境的 HTTP 或 HTTPS 地址调用绑定、状态查询和解绑接口。`userId` 取绑定页按 §3.1 确定的账号标识，`botId` 取 Host 为当前实例保存的编号。取码时 Host 在 JSON body 中另带桌面应用 ID（字段名 `packageName`）、机器人名称和可选描述。状态查询的 query 只带 `userId` 和 `botId`。解绑的 JSON body 只包含两个标识。请求头可传 `X-Bot-Agent`，作为日志和审计中的业务方标识。

企业模式下，Host 在每次请求前调用 `ctx.iam.getAccessToken()`，通过 `Authorization: Bearer <iam-access-token>` 请求头发送访问令牌。服务端验证令牌的签发方、受众和有效期，再核对人员映射与请求的 `userId`，并检查 `botId` 对应的绑定归属。缺少或无效的令牌返回 `401`，归属不符返回 `403`。Pulsar 报文、二维码和日志均按业务字段生成。服务端鉴权与 IAM 受众配置按[§5.1](#51-接入核验)联调。

小程序调用 `/api/chat/bot/binding/confirm` 时使用当前小程序登录态，服务端核对登录用户与绑定码对应的 `userId`。未装配企业账号组件的独立联调 Profile 使用手填工号流程，适用范围由部署方限制。

Host 按环境配置连接 Pulsar，并沿用已配置的永久通道凭据重连。Pulsar 连接参数和共享回包 Topic 的提供方式在接入时核验。

`bot_route.enabled` 为 `0` 时，服务端对该机器人的 @ 提示“该机器人未接入”。

### B.2 POST /binding 绑定

用户选择「连接手机」后，Host 在需要新二维码时发起绑定。已绑定时服务端返回绑定信息，未绑定时返回二维码内容。

| 入参（JSON body） | 必填 | 说明 |
|---|---|---|
| `userId` | 是 | 业务方用户标识（工号），须与扫码者的 `userId` 一致。Host 取值见 §3.1 |
| `botId` | 是 | 实例机器人 ID，在同一用户下唯一，也是请求 Topic 的路径段 |
| `botName` | 否 | 用于 @ 候选和通知标题。省略或传空串时服务端使用「小原工作办公助手」。桌面端发送配置的昵称 |
| `description` | 否 | 机器人简介，用作副标题 |
| `packageName` | 是 | 业务方小程序包名。桌面各平台统一传 `com.heluo.forge.enterprise`，服务端据此映射小程序 `appId` |

```text
POST /api/chat/bot/binding HTTP/1.1
Host: im.corp.example
Content-Type: application/json
Authorization: Bearer <iam-access-token>
X-Bot-Agent: meeting-room

{
  "userId": "u-10086",
  "botId": "bot-jichu-dsh",
  "packageName": "com.heluo.forge.enterprise",
  "botName": "会议室助手"
}
```

**已绑定**（`bound=true`）时不返回 `qrContent`——避免业务方复用旧码：

```json
{
  "bound": true,
  "botId": "bot-jichu-dsh",
  "botName": "会议室助手"
}
```

**未绑定**（`bound=false`）时返回二维码内容与过期时间：

```json
{
  "bound": false,
  "botId": "bot-jichu-dsh",
  "botName": "会议室助手",
  "qrContent": "aimbot://bind?token=b-6f1c...&botId=bot-jichu-dsh",
  "expireAt": 1763550600000
}
```

| 出参 | 类型 | 说明 |
|---|---|---|
| `bound` | 布尔 | 是否已绑定（只认 `status=1`；有码未扫算未绑定） |
| `botId` | 字符串 | 机器人 ID |
| `botName` | 字符串 | 机器人昵称，可直接展示 |
| `qrContent` | 字符串 | 二维码内容，仅未绑定时出现。Host 按原文绘制，不自行拼接参数 |
| `expireAt` | 整数 | 二维码过期时间（Unix 毫秒）；仅未绑定时出现 |

**副作用**（这是它和 `/binding/status` 的关键区别）：

- 未绑定时**发码并落库**。同一用户对该机器人已有未过期令牌时**复用原码**（幂等），不换新码；令牌已过期才签发新码。
- 发码时**把该用户的请求 topic 钉进这一行**（`request_topic`），之后永不重算——业务方按它订阅，改名等于把用户消息丢进黑洞。
- 若要确保 topic 在 broker 上存在（`app.bot.topic-provision-on-bind=true`），会在返回前创建它。创建失败返回 `503 TOPIC_UNAVAILABLE`，**不返回一个看起来能用的 topic**。

**错误**：

| HTTP | 场景 |
|---|---|
| `400` | 缺少 `userId`、`botId` 或 `packageName`，或 `bot_app_mapping` 中没有包名映射。无映射时不写库、不发码 |
| `404` | 机器人路由不存在，或新配置的机器人尚未进入路由快照 |
| `503` | `TOPIC_UNAVAILABLE`——请求 topic 前缀未配，或 broker 建不出 topic |

> **注意**：即使绑定行已存在，`/binding` 仍会 `ensureTopicReady`。broker 管理端口抖动时，已绑定的用户也可能收到 `503`。轮询场景请用 `/binding/status`。

### B.3 GET /binding/status 轮询绑定结果

扫完码后用来收起二维码。**只读**：不发码、不建 topic、不写库，可以一两秒轮询一次
（反复调 `/binding` 会有副作用：旧码过期就换新码，用户手里正在扫的那张随之失效）。

Query 仅传 `userId`、`botId`，两项必填。请求头 `X-Bot-Agent` 选填。

```text
GET /api/chat/bot/binding/status?userId=u-10086&botId=bot-jichu-dsh HTTP/1.1
Host: im.corp.example
Authorization: Bearer <iam-access-token>
```

**已绑定**——`topic` 有值，业务方据此建立订阅（或重启后重新订阅）：

```json
{
  "bound": true,
  "botId": "bot-jichu-dsh",
  "botName": "会议室助手",
  "topic": "persistent://aim/dev/bot-request-meeting-u-10086"
}
```

**未绑定**——`topic` 为 `null`：

```json
{
  "bound": false,
  "botId": "bot-jichu-dsh",
  "botName": "会议室助手",
  "topic": null
}
```

| 出参 | 类型 | 说明 |
|---|---|---|
| `bound` | 布尔 | 是否已绑定 |
| `botId` / `botName` | 字符串 | 机器人标识与昵称 |
| `topic` | 字符串或 `null` | 该用户对该机器人的请求 topic。**仅在已绑定时有值**：没绑就还没有值得订阅的东西——拿到一个名字去订阅，收到的是别人之后才发的消息，会把"还没绑"误当成"绑了但没消息" |

**`topic` 的取值口径**：已绑定时直接取这次查出来的绑定行的 `request_topic`（绑定那天钉下的名字），不额外查库、不碰 broker。存量行（升级前绑定、`request_topic` 为 `NULL`）退回按命名规则现拼
`{request-topic-prefix}{targetAgent}-{userId}`，与投递侧同口径。

> **`topic` 非空不代表 broker 上一定存在**：本接口刻意不 provisioning。存量行没钉过 topic，这里按规则现拼，能否发送仍以 `@` 的结果为准。

缺少 `userId` 或 `botId` 时返回 `400`。对于尚未创建绑定的合法实例编号，返回 `200`、`bound=false` 和 `topic=null`。本接口只读，`503 TOPIC_UNAVAILABLE` 适用于取码和扫码确认。

### B.4 POST /binding/confirm 扫码确认

小程序扫到二维码后调用。**用户身份取当前登录态**，绝不取二维码里的 `userId`——否则把别人的绑定码扫给自己就能绑上别人的账号。

| 入参（body） | 必填 | 说明 |
|---|---|---|
| `bindToken` | 是 | 二维码里的一次性令牌 |

请求头需带小程序现有的用户登录 token（与其他 chat 接口一致），本接口不在白名单。

```text
POST /api/chat/bot/binding/confirm HTTP/1.1
Host: im.corp.example
Content-Type: application/json

{"bindToken": "b-6f1c..."}
```

```json
{
  "bound": true,
  "botId": "bot-jichu-dsh",
  "botName": "会议室助手"
}
```

**处理规则**：

- 绑定令牌仅可使用一次。已用、过期或不存在的令牌返回 `410 BIND_TOKEN_EXPIRED`，绑定状态以 Host 查询 `/binding/status` 的结果为准。
- 令牌归属必须与当前用户一致，否则 `403`。
- 确认是"topic 真正生效"的时刻：同样确保 broker 上有它，并把 topic 钉在这一行；存量行在这里补写 `request_topic`。
- 并发确认时只有一个请求能用掉令牌；另一个按"已绑定则幂等成功"处理。

**错误**：

| HTTP | message | 场景 |
|---|---|---|
| `400` | 缺少 bindToken | body 未带令牌 |
| `401` | 请先登录后再扫码 | 无有效用户登录态 |
| `403` | 该绑定码不属于当前用户 | 令牌属于别人 |
| `410` | `BIND_TOKEN_EXPIRED` | 令牌不存在、已用或已过期 |
| `503` | `TOPIC_UNAVAILABLE` | 确认时 topic 建不出来 |

### B.5 相关：GET /bot/routes 机器人候选列表

路径为 `/api/chat/bot/routes`。小程序 `@` 前拉取"当前用户已绑定且已接入"的机器人（走用户登录态，不在白名单）。未绑定的机器人不出现在列表里——否则用户选了只会撞上"请先扫码绑定"的提示。

```json
[
  {"botId": "bot-jichu-dsh", "botName": "会议室助手", "description": "会议室查询与预订", "enabled": true}
]
```

| 出参 | 说明 |
|---|---|
| `botId` / `botName` / `description` | 供选取器展示；`botId` 就是 `@` 时提交的 `mentions[].id`（提交接口用，投递信封里已不再重复） |
| `enabled` | 恒为 `true`（列表已按 `enabled=1` 过滤）。**不含 `targetAgent`**：它决定 topic，是服务端与业务方之间的投递细节 |

无绑定时返回空数组（`[]`），不返回 404。无有效登录态时 `401`（拿不到 `userId` 就无从判断"我的绑定"，如实报错而不是回一个空列表）。

### B.6 心跳与在线状态

服务端依据绑定记录和机器人心跳（`type=heartbeat`，见[附录 A.4](#a4-heartbeat-上报机器人心跳)）判定在线状态。服务端按心跳外层的 `userId` 与 `botId` 核对有效绑定。收到首条就绪心跳后，才向该用户在该机器人上的交办开放派发。显示的工作区名称随有效心跳更新。

> Host 支持上报 `heartbeat`。服务端消费及在线状态待联调，当前以已绑定且 `bot_route.enabled=1` 作为派发条件，投递超时后记录 `BotHints.UNAVAILABLE`。下表为服务端接入心跳后的状态判据。

| 状态 | 判定条件 |
|---|---|
| connecting | 绑定已确认，正在等待首次有效心跳 |
| ready | 最近有效心跳为 `data.ready=true` 且尚未到期 |
| offline | 最近有效心跳为 `data.ready=false` 或心跳已到期 |
| disabled | 该 `botId` 在 `bot_route` 被置为 `enabled=0`，或绑定行已清除；服务端停止派发并忽略该挂起用户的后续心跳 |

Host 核验身份和绑定、建立输入订阅，并确认所选工作区可用后，上报就绪心跳（外层填写绑定的 `userId` 和 `botId`）。切换工作区或重连后，上报本地已保存的最新选择。无法接单时用 `data.ready=false`。心跳落到 `(userId, botId)`，因此在线状态是"某用户与某机器人"这一对，而不是机器人整体。

`data.expiresAt` 取发出时刻加有效期。服务端丢弃已到期的心跳，按到期时间接受较新的状态。收到有效且更新的 `workspaceName` 时替换展示值，省略时沿用最近记录。同一到期时刻以未就绪为准，重复或迟到的旧心跳不能延长在线时间或覆盖新的工作区名称。

### B.7 POST /binding/revoke 解绑

Host 以 `Content-Type: application/json` 提交当前绑定的账号标识和本实例的机器人编号。`userId`、`botId` 均为必填非空白字符串。企业模式按 §B.1 在请求头传递 IAM Access Token。

```http
POST /api/chat/bot/binding/revoke HTTP/1.1
Host: im.corp.example
Content-Type: application/json
Authorization: Bearer <iam-access-token>

{"userId":"u-10086","botId":"bot-jichu-dsh"}
```

```json
{
  "unbound": true,
  "botId": "bot-jichu-dsh",
  "topic": "persistent://aim/dev/bot-request-bot-jichu-dsh-u-10086",
  "topicRemoved": true
}
```

| 字段 | 类型 | 说明 |
|---|---|---|
| `unbound` | 布尔 | `true` 表示删除了绑定，`false` 表示原本无绑定，二者均为成功响应 |
| `botId` | 字符串 | 回显请求中的机器人编号 |
| `topic` | 字符串或 `null` | 被清理的请求 Topic，无对应绑定时为 `null` |
| `topicRemoved` | 布尔 | `true` 表示已确认删除 Topic，`false` 表示未删除或清理失败。解绑以绑定记录的处理结果为准 |

服务端对缺失或空白标识返回参数错误。Host 以成功的 HTTP 响应、布尔类型的 `unbound` 与匹配的 `botId` 确认操作完成。

## 附录 E. 运行参数

以下为当前实现（`app.bot.*`）的默认值，按环境配置覆盖；平台或原生运行时更严格时从其规定。参数调整不改变鉴权、防重、目标关联及实际执行结果判定。

| 参数 | 配置键 | 默认值 | 说明 |
|---|---|---|---|
| 二维码有效期 | `app.bot.bind-token-ttl-minutes` | 10 分钟 | 超时后 `confirm` 返回 `410 BIND_TOKEN_EXPIRED` |
| Host 轮询扫码结果间隔 | —— | 1～2 秒 | 仅客户端约定，服务端不感知；用 `/binding/status` 而非 `/binding` |
| 回包超时 | `app.bot.reply-timeout-seconds` | 1800 秒（30 分钟） | 超时落"处理超时"提示并置 `TIMEOUT`，此后再到的 `result` 丢弃；同时是请求信封里 `deadlineAt` 的计算依据 |
| 投递发送超时 | `app.bot.send-timeout-ms` | 1000 毫秒 | 投递失败即落"服务暂时不可用"提示 |
| 心跳上报间隔／有效期 | —— | 约 10 秒／30 秒 | Host 在连接建立或恢复、切换工作区和接单状态变化时立即上报。`data.expiresAt` 取发出时刻加有效期，服务端按到期时间接受较新状态 |
| 绑定后建 topic | `app.bot.topic-provision-on-bind` | `true` | 为 `true` 时绑定返回前确保 broker 上有该 topic |
| 回包 topic | `app.bot.response-topic` | 按环境配置（u8：`persistent://aim/aim-ns/aim-yai-bot-response`；dev：`persistent://aim/dev/aim-yai-bot-response`） | Host 发布 `result` 的目的地；服务端以 `bot-gateway-response` 订阅名消费。请求 Topic 用于接收（A.3） |
| 回包订阅并发 | `app.bot.response-concurrency` | 8 | `aim-yai-bot-response` 的 `Shared` 订阅并发度 |
| 回包重投上限 | 代码固定（`BotPulsarConfig`） | 3 次 | 超过后进 `app.bot.dlq-topic`；未配该 topic 时 Pulsar 用默认 `{topic}-{subscription}-DLQ` |
| 单条回复正文上限 | `app.bot.max-content-bytes` | 65536（64 KiB） | 超限时按 UTF-8 字节截断 `data.content.text`，并追加“（内容过长已截断）” |
| 路由快照刷新 | `app.bot.route-refresh-ms` | 60000 毫秒 | `bot_route` 的本地快照周期；新加的机器人行最多滞后一个周期才出现在 `/bot/routes` 与绑定查询里 |
