# AI 网关请求头契约

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-GW-002 |
| 文档名称 | AI 网关请求头契约 |
| 版本 | V0.3.0 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | DSH 平台组（代拟） |
| 负责 | DSH 平台组（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-31 |
| 门禁 | G1 接入契约 |

> 编制依据：企业模型通道的现行实现、2026-11-30 网关书面答复、2026-12-17 网关书面材料（模型列表接口说明，产品 2.3.0，文档 2026-12-16）与本机 DSH 回环探针。
>
> 2026-12-17 材料固化了模型目录的鉴权、字段与失败语义，并确认额度查询属 UAG 管理控制面；推理链路的 `X-IAM-Token` 出境边界、错误与重试仍待确认。
>
> 关联文档：[AI 网关契约](gateway-contract.md)、[DSH 客户端标识设计](../design/client-identification.md)、[forge-iam 实现与验证记录](../design/verification/forge-iam.md)。

## 1. 适用范围

本契约定义企业模型通道的推理 `POST ${baseURL}/chat/completions` 和目录查询 `GET ${baseURL}/models` 的客户端请求头。两条链路使用同一网关 `baseURL`。目录查询的 2026-12-17 书面路径是 `/api/v1/models`；客户端按 `${baseURL}/models` 拼接，`baseURL` 的最终前缀约定待确认。推理使用 OpenAI Completions 协议，含普通推理和上下文压缩。鉴权和网关能力阶段见 [AI 网关契约 §4.1](gateway-contract.md#41-身份用途与凭据)。文件端点及其他 DSH 出站请求由 [issue #558](https://github.com/hrygo/heluo-forge/issues/558) 跟踪。

HTTP 头名大小写等价。下表使用约定写法，实际接收端可能将头名统一为小写。

## 2. 准入、凭据与审计头

| 请求头 | 推理 | 目录 | 取值和来源 |
|---|---|---|---|
| `Authorization` | 发送 | 发送 | `Bearer <企业个人访问凭证>`，取当前企业连接绑定的网关凭证 |
| `X-Heluo-Client` | 发送 | 发送 | 实际加载的 Heluo 制品的完整 SemVer，见 §2.1 |
| `User-Agent` | 发送 | 发送 | DSH 宿主默认值，形如 `deepseek-harness/<DSH版本> (+https://github.com/deepseek-ai/deepseek-harness)` |
| `X-IAM-Token` | 发送 | 省略 | 发出推理前解析的 IAM 访问令牌原值，参与网关双因子鉴权 |
| `X-Consumer-Type` | 发送 | 省略 | 默认 `personal`，供审计归类 |
| `x-deepseek-harness-user-id` | 有有效 IAM 主体时发送 | 省略 | 当前登录主体标识，仅用于审计归因，`member_id` 映射待 IAM 确认 |
| `x-deepseek-harness-session-id` | 有有效会话 ID 时发送 | 省略 | 宿主请求的 `sessionId`，供关联同一会话 |
| `x-session-id` | 有有效会话 ID 时发送 | 省略 | 宿主请求的 `sessionId`，与 `x-deepseek-harness-session-id` 取值及出现条件一致 |
| `x-deepseek-harness-compact` | 仅压缩时发送 | 省略 | `purpose === 'compaction'` 时发送 `1` |

> 2026-12-17 网关书面材料：`GET /api/v1/models` 只要求 `Authorization: Bearer <API Key>`，无其他身份头要求、无请求参数，不走路线 B 的 `X-IAM-Token` 双因子。Heluo 目前仍向目录请求发送 `X-Heluo-Client`、默认 `User-Agent` 等头，网关是否忽略这些额外头待联调确认；目录查询不发送 `X-IAM-Token`、`X-Consumer-Type` 与会话/压缩/用户归因头。

### 2.1 Heluo 发行版本

`X-Heluo-Client` 的值等于已加载的 `@heluo/forge-enterprise-bundle` 组合包根清单的 `version`。公版标签 `v1.2.3` 对应 `1.2.3`，私版制品 `1.2.3-corp.4` 发送 `1.2.3-corp.4`。版本通过 SemVer 校验后按制品清单原样发送，保留后缀。组合包内的 IAM 沿安装依赖链定位根清单。独立安装及工作区源码方式加载的 IAM 使用自身清单版本。

网关目标规则对 `X-Heluo-Client` 采用完整值匹配，对 UA 采用受管前缀匹配。网关按配置的规则和优先级判定准入。当 `X-Heluo-Client` 完整值匹配决定准入时，未登记的值应返回 `403 client_not_recognized`。规则优先级及实际放行和拒绝行为待企业联调。客户端声明用于准入与诊断，人员、凭证归属及模型授权由网关独立校验。

启用 `X-Heluo-Client` 完整值匹配的企业环境须在发布前将目标制品实际发送的完整 SemVer 登记到网关白名单，并覆盖升级期间并行运行及用于回退的制品实际发送的头值。仍需并行运行或用于回退的旧制品如果发送固定值 `heluo-forge-dsh/1`，白名单须保留该固定值。企业联调须按目标环境配置的优先级验证推理和目录请求，确认上述登记值可放行、未登记值在完整值匹配决定准入时被拒绝。证据齐备后方可向该环境发布。

### 2.2 配置与字段覆盖

- `forge-iam` 通过 `iamTokenHeader`、`consumerTypeHeader` 与 `consumerType` 设置推理 IAM 头名、消费者头名和消费者值。两个头名须互异，`Authorization`、固定版本头（`X-Heluo-Client`）、会话头（`x-deepseek-harness-session-id`、`x-session-id`）、压缩头（`x-deepseek-harness-compact`）、用户头（`x-deepseek-harness-user-id`）、`x-dsh-auth-token` 和 `x-api-key` 为保留名（大小写不敏感）。
- 企业通道清理宿主钩子预填的凭据和归属值，再按当前请求构造版本、身份和审计头。目录查询只采用当前网关凭证和版本头，省略企业身份与审计头。见 [issue #198](https://github.com/hrygo/heluo-forge/issues/198)。
- 用户标识接受字符串，会话标识接受字符串或安全整数。取值去除首尾空白，接受长度 1–4096 的可见 ASCII（含内部空格）。会话标识有效时同步写入 `x-deepseek-harness-session-id` 与 `x-session-id`；缺失或无效字段先清理宿主预填值再直接省略。
- 默认链路省略原生 DeepSeek 凭据头 `x-dsh-auth-token`、`x-api-key` 和匿名安装 ID。`anthropic-version`、`anthropic-beta` 随 Anthropic Messages 协议启用，当前两条端点均省略。

## 3. HTTP 与 SDK 请求头

以下字段在 macOS 本机 DSH、默认企业 provider 配置和 HTTP/1.1 回环环境中实测收到。HTTP 版本、网络代理、运行时及 SDK 版本可影响这些字段。

| 请求头 | 推理 | 目录 | 实测取值或来源 |
|---|---|---|---|
| `Accept` | 发送 | 发送 | `application/json`，推理由 SDK 设置，目录由 IAM 设置 |
| `Accept-Encoding` | 发送 | 发送 | 回环 HTTP 上为 `gzip, deflate` |
| `Accept-Language` | 发送 | 发送 | 默认 `*` |
| `Connection` | 发送 | 发送 | 回环 HTTP/1.1 上为 `keep-alive` |
| `Host` | 发送 | 发送 | 请求 URL 的主机，非默认端口随主机一并发送 |
| `Sec-Fetch-Mode` | 发送 | 发送 | `cors` |
| `Content-Type` | 发送 | 省略 | `application/json` |
| `Content-Length` | 发送 | 省略 | JSON 请求体的字节数 |
| `X-Stainless-Arch` | 发送 | 省略 | OpenAI SDK 报告的 CPU 架构 |
| `X-Stainless-Lang` | 发送 | 省略 | OpenAI SDK 的语言标识 |
| `X-Stainless-OS` | 发送 | 省略 | OpenAI SDK 检测的操作系统 |
| `X-Stainless-Package-Version` | 发送 | 省略 | 已加载的 OpenAI SDK 版本 |
| `X-Stainless-Retry-Count` | 发送 | 省略 | `0`，企业推理关闭 SDK 自动重试 |
| `X-Stainless-Runtime` | 发送 | 省略 | OpenAI SDK 检测的运行时 |
| `X-Stainless-Runtime-Version` | 发送 | 省略 | 运行时版本 |

流式推理的响应为 SSE，请求的 `Accept` 仍为 `application/json`。默认链路实测目录 9 个头，普通推理无会话 21 个、有会话 23 个，带会话的压缩请求 24 个。

宿主钩子或 SDK 配置可引入扩展字段。当前 OpenAI SDK 能按 `OPENAI_ORG_ID`、`OPENAI_PROJECT_ID` 添加 `OpenAI-Organization`、`OpenAI-Project`，也能读取 `OPENAI_CUSTOM_HEADERS`。这些 SDK 扩展仅适用于推理，默认实测清单中均未出现。

## 4. 网关处理与验证

- 2026-11-30 网关书面答复确认，未知头跳过校验，代理保留自定义请求头，UA 以网关收到的值为准。该答复未列请求头长度上限。自定义头的记录与转发以企业联调结果为准。
- 网关应剥离或覆盖客户端上传的用户标识。会话标识（`x-deepseek-harness-session-id`、`x-session-id`）的网关受理透传、日志脱敏策略及 90 天审计目标留存期，均待企业联调确认。
- 2026-12-17 模型目录书面结论：返回 OpenAI 兼容的 `{object:'list', data:[{id, object:'model', created, owned_by}]}`，**没有容量/上下文长度声明字段**；`created` 是列表生成时间，不是模型发布时间；只返回该 Key 有权限的模型。目录查询暂时失败时网关仍可能返回 **200 + 空列表**，客户端不能据此判定「无可用模型」，需按不确定态重试。错误形状为 `{"error":{"code","message"},"request_id"}`，码表见 [AI 网关契约 §4.3](gateway-contract.md#43-超额与错误映射)。
- **不存在供 API Key 调用的 `/quota`**：额度/用量查询是 UAG 管理控制面接口，使用管理员登录 token，不由桌面客户端或打包产物调用；客户端 V1 不接入额度查询。详见 [AI 网关契约 §4.2](gateway-contract.md#42-额度与计量)。
- **仍待确认**：推理链路的 `X-IAM-Token` 是否被消费/是否出境进日志、`invalid_iam_token`、限流/过载、`Retry-After` 与重试契约；真实企业网关的地址/路径拼接、SSE 冒号心跳与 User-Agent 实机核验也未完成。接口文档不替代端到端取证。
- 本机使用仓库 [`.dsh-version`](../../.dsh-version) 对应的已安装 DSH 和合成 IAM、网关运行 `node scripts/probe/run-iam-managed-models-probe.mjs`。探针在接收端记录四类请求的实际头名及允许输出的协议元数据。真实网关的版本匹配优先级、代理处理和审计行为须以企业环境联调验收。
