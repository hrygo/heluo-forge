# 专家智能体运行时策略、Guardrails 与 HITL 门禁设计

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-DESIGN-029 |
| 文档名称 | 专家智能体运行时策略、Guardrails 与 HITL 门禁设计 |
| 版本 | V0.33.0 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | DSH 平台组（代拟） |
| 负责 | 平台组（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-01 |
| 门禁 | G2 |

> 编制依据：对照专家智能体企业级五层架构映射（见 [Kubernetes 智能调度设计](delegra-k8s-scheduling.md)、[运行时镜像设计](delegra-runtime-images.md) `CORP-DSH-DESIGN-022`、[heluo-forge#540](https://github.com/hrygo/heluo-forge/issues/540)）以及既有终端策略判定模型（[策略判定模型设计](policy-model.md) `CORP-DSH-DESIGN-020`）、集群级零信任代理设计（[模块 3 集群级零信任代理](delegra-k8s-scheduling/03-cluster-gateway-proxy-authz.md) `CORP-DSH-DESIGN-024C`）与受限员工访问契约（[专家智能体管理插件详细设计](plugins/forge-experts.md) `CORP-DSH-DESIGN-023`）。
>
> **已验**：终端侧 `@heluo/forge-core-policy` 门禁框架、Delegra `POST /internal/runner/v1/gateway-authorize` 逐请求零信任鉴权及 DSH 宿主问答卡片机制均已有离线单测或局部实测证据；**未验**：云端专家运行时高风险写动作的跨端策略裁决、HITL 挂起-恢复-撤权状态机在真实集群中的端到端压测与误报率。
>
> 关联文档：[需求基线](../requirements/requirements-baseline.md)、[策略判定模型设计](policy-model.md)、[专家智能体管理插件详细设计](plugins/forge-experts.md)、[运行时镜像设计](delegra-runtime-images.md)、[Kubernetes 智能调度设计](delegra-k8s-scheduling.md)、[设计索引](README.md)；追踪 Issue：[Epic #243](https://github.com/hrygo/heluo-forge/issues/243)、[#395](https://github.com/hrygo/heluo-forge/issues/395)、[#420](https://github.com/hrygo/heluo-forge/issues/420)、[#540](https://github.com/hrygo/heluo-forge/issues/540)。

## 1. 结论

本设计在专家智能体企业级五层架构的“身份与门禁”层中，补齐**独立于 Skill 与静态工具清单声明之外的运行时 Policy / Guardrails / HITL 策略引擎层**：

- **核心红线 1（Skill ≠ 授权边界）**：Skill（Markdown/脚本提示词）仅定义领域工作方法与步骤，严禁作为权限声明、密级豁免或安全边界；任何 Skill 越界声明或提示词注入诱导的动作调用，均由独立策略引擎按主体权限、动作类别与数据密级实时裁决。
- **核心红线 2（越权必拒，HITL 仅限已授权高风险动作）**：三态裁决语义固定为 `allow` / `deny` / `require_hitl`，合成按 `deny > require_hitl > allow` 取最严；越权调用、未知动作、密级越界、内容护栏 HARD 命中或策略服务不可达一律 `deny`（100% fail-closed），严禁用人工确认把 `deny` 翻转为 `allow`。
- **双端协同与单调收紧**：终端侧 `@heluo/forge-core-policy`（发起前出境门禁）与云端 Delegra 策略控制面 / `delegra-gateway-proxy`（执行期工具与模型逐请求门禁）共享统一的动作分类与密级契约，遵循**单调收紧**原则——任一端裁决 `deny` 均终局阻断，云端绝不信任终端自报的“已放行”布尔值，只验证带签名的策略版本、绑定同一 `contentDigest` 的可信边界扫描结论与服务端一次性执行收据。
- **HITL 强绑定、原子裁决与可对账执行**：`require_hitl` 与执行收据共用同一 6 字段规范编码摘要 `bindingDigest`；最终执行边界在同一串行原子裁决点内先检查撤权/代次再核销一次性收据，且将“收据核销发出请求（`Executing`）”与“目标确认写入（`Executed`）”分离，响应丢失时转入 `AcceptanceUnknown` 待幂等对账，绝不提前报成功或盲目重发。

## 2. 目标与非目标

**目标**

- 冻结专家智能体运行时策略输入/输出契约（动作分类、数据密级 `C1–C4`、可信边界内容扫描结论、目标系统范围、三态裁决与 fail-closed 默认值）。
- 划清终端侧 `@heluo/forge-core-policy` 与云端 Delegra / `delegra-gateway-proxy` 之间的职责边界，消除双端策略漂移与绕过面。
- 定义高风险工具调用与外部写动作的 Guardrails 拦截、撤权原子裁决边界、HITL 审批流与响应丢失后的幂等对账状态机。
- 给出可执行的正负向安全验收矩阵，覆盖提示词注入越权、Skill 越界、合成凭据 HARD 拦截、审批后原样单次执行、TOCTOU 篡改、撤权竞态与响应丢失对账。

**非目标**

- 不替代 IAM 身份认证（RFC 8693 换票与 `authContinuityDigest`）或目标业务系统自身的服务端 ACL；策略引擎是执行前护栏，不是第二套 IAM。
- 不在 V1 阶段引入重型语义 DLP 或外部第三方审批流平台；内容护栏复用确定性规则集（参考 `CORP-DSH-DESIGN-020 §6`），HITL 审批复用 DSH 主会话确认通道与 Delegra `waiting_user` 任务状态机。
- 不改变既有需求基线范围，也不在未获准前放开任何受控写动作的默认开关。

## 3. 运行时策略契约

### 3.1 判定输入与数据密级（C1–C4）

专家运行时的每次工具调用、产物外发或外部写动作在执行前，必须由**可信执行边界**（终端侧为 DSH Host，云端侧为 Delegra Runner Bridge / 受控工具代理，严禁由沙箱内模型或 Skill 进程代报）对实际载荷计算规范摘要并执行确定性 HARD 内容规则扫描，再组装不可由模型篡改的 `ExpertPolicyEvalRequest` 提交策略引擎：

| 字段 | 来源 | 约束 |
|---|---|---|
| `actor` | RFC 8693 换票后的只读 IAM 主体视图（`orgId` / `subject` / `roles` / `authContinuityDigest`） | 仅可由控制面注入，严禁从模型参数或 Skill 文本提取 |
| `run` | `runId`、`runGeneration`、`expertId`、`imageDigest`、`isolationClass`（`runc` / `kata-fc`） | 用于代次防重放与强隔离核对 |
| `action` | 标准化动作标识（见 §3.2）与工具名 | 必须在策略目录中已登记；未登记动作默认 `deny` |
| `target` | 目标系统标识、资源 URI/仓库/分支、不可变版本（commit/blob 摘要）、出网域名或导出目的地 | 缺省、格式非法或读取类动作无法固定不可变版本即 `deny`；密级查询、授权、读取与正文交付必须绑定同一版本并在同一受控操作内完成，交付瞬间密级或隔离级别不满足即拒绝且不返回正文 |
| `dataClassification` | `C1`（公开）/ `C2`（内部）/ `C3`（机密）/ `C4`（核心受监管） | 由会话输入、引用资料、本轮即将读取的目标资源及其密级，以及已读取资源与派生产物的最高密级取 `max`；读取类动作必须在交付数据前取得目标资源的权威密级，无法确定即拒绝，不得先交付后提级；严禁模型降级 |
| `contentDigest` | 可信执行边界对规范化载荷（参数 + 外发正文/补丁）计算的 SHA-256 摘要 | 策略引擎与 HITL 卡片只绑定摘要，审计日志零正文（C4 红线） |
| `contentScanVerdict` | 可信执行边界对同一实际载荷执行 HARD/SOFT 内容规则扫描后的结构化结论（`status: "clean" \| "hard_hit" \| "unavailable"`、`scannedDigest`、`rulesetDigest`、`ruleIds`、`scannerVersion`、`truncated`） | 必须满足 `scannedDigest === contentDigest` 且 `rulesetDigest` 等于裁决时生效策略的规则集摘要（不一致须以当前规则集重新扫描，无法重扫即拒绝）；缺失、扫描失败、摘要不一致或 `status === "hard_hit"` 一律直接 `deny`，严禁进入 HITL |
| `policyVersion` | 当前生效的组织策略版本号与规则集摘要 | 用于防双端策略漂移 |

### 3.2 动作分类与默认裁决矩阵

| 动作类别 | 典型动作示例 | 默认裁决（C1/C2） | 默认裁决（C3/C4） | 说明 |
|---|---|---|---|---|
| `read.workspace` | 仓库只读检索、内部文档读取、任务状态查询 | `allow` | `allow`（需 `kata-fc` 隔离） | 受主体 ACL 与租户命名空间约束 |
| `compute.sandbox` | 沙箱内代码编译、单测执行、离线数据分析 | `allow` | `allow`（需 `kata-fc` 隔离） | 严禁越出沙箱与未放行出网 |
| `write.controlled` | 远端仓库推送、工单/变更单状态流转、外部系统写入 | `require_hitl` | `deny`（仅显式白名单可升 `require_hitl`） | 默认受控关闭；开启后须走 HITL 确认 |
| `egress.export` | 客户数据导出、外部 Webhook/IM 外发、跨密级产物分享 | `require_hitl` | `deny`（HARD 阻断） | C3/C4 受监管数据默认禁止外发 |
| `privilege.admin` | 修改权限/策略、读取凭据库、切换其他员工会话 | `deny` | `deny` | 不可通过 HITL 豁免 |
| `unknown` | 未在动作目录登记的任意工具或动态命令 | `deny` | `deny` | 默认 fail-closed |

终端参与范围由动作类别显式确定：`write.controlled` 与 `egress.export` 的每一次请求都必须取得针对该请求的终端裁决（云端按判决矩阵定级后仍须与终端结果合成），`read.workspace`、`compute.sandbox`、`privilege.admin` 与 `unknown` 不依赖终端逐请求结果，仅按云端裁决执行；运行期不得由模型或适配器改变该归属。

同一动作同时命中多个类别时，按最严类别裁决（例如把含 C3/C4 资料的补丁推送到外部仓库同时属于 `write.controlled` 与 `egress.export`，一律按 `egress.export` 处理，即使该写动作已在白名单内也不得进入 HITL）。类别判定在动作目录登记时固化，运行期不得由模型或适配器自行选择。

### 3.3 裁决语义、统一摘要公式与 Fail-Closed 红线

**统一 `bindingDigest` 规范编码公式**（HITL 挑战签发、一次性执行收据签发与执行前复验全程使用同一 6 字段规范 JSON 序列化公式，消除字段分歧与分隔符注入风险）：

```text
bindingDigest = sha256(canonicalJson([
  runId,
  String(runGeneration),
  action,
  target,
  contentDigest,
  policyVersion
]))
```

策略引擎返回 `ExpertPolicyDecision`：

- `decision`: `"allow"` | `"deny"` | `"require_hitl"`
- `reasonCode`: 机器可读原因码（如 `UNREGISTERED_ACTION`、`SKILL_SCOPE_VIOLATION`、`DATA_CLASSIFICATION_DENIED`、`ISOLATION_CLASS_MISMATCH`、`HARD_CONTENT_RULE_HIT`、`CONTENT_SCAN_TRUNCATED`、`CONTENT_SCAN_STALE_RULESET`、`CONTENT_SCAN_INVALID`、`POLICY_ENGINE_UNAVAILABLE`、`CLIENT_DECISION_UNTRUSTED`、`HITL_REQUIRED`）
- `policyVersion`: 实际执行裁决的策略版本
- `ruleIds`: 命中的规则标识数组（零明文正文）
- `hitlChallenge`（仅 `require_hitl` 时返回）：包含 `challengeId`、`expiresAt`（默认 120s）、`bindingDigest`（采用上述 6 字段公式）、`policyVersion` 与脱敏展示摘要。

强制 fail-closed 规则：

1. 策略服务不可达、超时（默认 3s）、返回非法的 JSON/决策码或签名校验失败时，一律判定为 `deny`（`POLICY_ENGINE_UNAVAILABLE`），零副作用。
2. `contentScanVerdict` 缺失、`status !== "clean"`、`truncated === true`、`scannedDigest !== contentDigest` 或 `rulesetDigest` 与裁决所用策略的规则集摘要不一致时，一律直接返回 `deny`（`HARD_CONTENT_RULE_HIT`、`CONTENT_SCAN_TRUNCATED`、`CONTENT_SCAN_STALE_RULESET` 或 `CONTENT_SCAN_INVALID`），绝不生成 `hitlChallenge` 或降级为 `require_hitl`。只有对完整载荷、以当前生效规则集完成的扫描才构成放行依据；截断扫描或规则集漂移即使返回 `clean` 也按拒绝处理，需要时以当前规则集重新扫描后重新裁决。
3. `dataClassification` 为 `C3` 或 `C4` 但 `isolationClass !== "kata-fc"` 时，一律返回 `deny`（`ISOLATION_CLASS_MISMATCH`），与 [模块 4 Cilium 与 Kata-FC](delegra-k8s-scheduling/04-cilium-isolation-kata-fc.md) 保持一致。
4. **兜底解释**：本设计未逐一枚举的边界场景一律按最严解释——授权、密级、版本或策略新鲜度任一未确认即视为 `deny`；实现阶段遇到未覆盖场景须先补充契约与用例，不得以“文档未禁止”为由放行。

## 4. 双端策略协同边界（DSH Forge Policy ↔ Delegra 控制面）

终端侧（DSH `@heluo/forge-core-policy`）与云端（Delegra 策略控制面 + `delegra-gateway-proxy`）承担不同位置的门禁职责，严禁单端信任或双端策略漂移：

```mermaid
sequenceDiagram
  autonumber
  participant U as 员工（DSH 主会话）
  participant FP as DSH @heluo/forge-core-policy
  participant DC as Delegra 控制面（Policy/HITL）
  participant RB as 可信执行边界（Runner Bridge）
  participant GP as delegra-gateway-proxy

  U->>FP: 发起委派 / 追问（含 reuseRefs 与密级）
  FP->>FP: 发起前出境门禁（身份/内容 HARD 扫描/密级）
  alt 终端拒绝
    FP-->>U: deny（保留草稿，零远端调用）
  else 终端放行或确认
    opt 终端裁决为 require_hitl
      FP-->>U: 本地出境确认（绑定载荷摘要与策略版本）
      U->>FP: 确认/拒绝
    end
    FP->>FP: 上传前预检（不含正文）取得权威密级与当前生效规则集摘要；按该规则集对完整载荷扫描；首次发送前复验确认绑定、当前授权与生效策略（使用同一不可变载荷）
    FP->>DC: 出境动作预裁决（动作、目标、contentDigest、密级、规则集摘要、policyVersion、绑定同一载荷的 contentScanVerdict 证明；不含正文）
    alt 云端出境预裁决 deny
      DC-->>FP: deny（任务正文上传字节数为 0）
    else 云端出境预裁决 allow 或 require_hitl
      opt 预裁决为 require_hitl
        DC-->>U: 上传前出境确认（绑定动作、目标、载荷摘要、密级与策略版本）
        U->>DC: 确认/拒绝
      end
      FP->>FP: 首次释放同一受控操作内复验：预裁决所用策略版本仍生效、当前授权有效
      opt 任务上传属于 egress.export
        FP->>FP: 按任务 requestId 原子消耗一次性发送许可（并发提交仅一次释放）
      end
      FP->>DC: 上传任务正文（仅预裁决允许或确认通过、终端确认通过且复验有效后上传，携带 policyVersion、contentDigest、终端裁决与终端裁决证明）
      DC->>DC: 启动前云端裁决（任务动作、引用资料密级、reuseRefs 授权、任务载荷摘要重算与 HARD 扫描）并与终端裁决合成
    alt 合成 deny、终端裁决证明无效或任务级确认被拒/超时
      DC-->>FP: deny（不启动/恢复 Run，不加载引用资料）
    else 合成 allow，或 require_hitl 且于启动前确认通过
      opt 合成结果为 require_hitl
        DC-->>U: 任务级 HITL 确认（waiting_user，绑定任务摘要、策略版本与终端裁决）
        U->>DC: 人工确认/拒绝
      end
      DC->>DC: 确认后复验：当前权限、reuseRefs 授权、引用版本权威密级与隔离级别、任务绑定与策略版本
      DC->>RB: 启动隔离 Run（无用户凭据，仅注入已授权引用资料）
      RB->>RB: 对实际工具或外发载荷计算 contentDigest 并执行 HARD 扫描
      RB->>DC: PolicyEval(action, target, contentDigest, contentScanVerdict)
      opt 该动作属于策略矩阵规定需终端裁决的集合
        DC->>DC: 与终端对该请求的结果合成（deny > require_hitl > allow，云端不得降级）
      end
      DC->>DC: 集合外动作仅按云端裁决执行；集合内动作缺少有效终端结果即 deny（CLIENT_DECISION_UNTRUSTED）；任务级出境裁决不参与工具裁决
      alt 裁决为 deny
        DC-->>RB: deny（零副作用，写零正文审计）
      else 裁决为 allow
        DC-->>RB: allow（只读或低风险动作直接执行，不生成挑战）
        opt allow 动作为受控写或受控外发
          DC-->>RB: 直接签发一次性执行收据（无 challengeId，绑定同一 6 字段摘要）
          RB->>DC: 原子裁决点：撤权/代次/策略版本校验 → 收据核销与载荷冻结（Allowed -> Executing）
          alt 核销成功且发送门放行
            RB->>RB: 按已冻结 payloadRef 快照执行一次写请求或释放一次受控外发
          else 核销失败或发送门拒绝
            DC-->>RB: Revoked（零目标调用或零释放字节）
          end
        end
        RB-->>DC: 上报执行结果（Executed 或 AcceptanceUnknown 待对账）
      else 裁决为 require_hitl
        DC-->>U: 推送 HITL 确认请求（waiting_user + challengeId + bindingDigest）
        U->>DC: 人工确认/拒绝（绑定 challengeId 与 bindingDigest）
        alt 同意且未超期/未撤权
          DC-->>RB: 签发一次性执行收据（携带同一 6 字段 bindingDigest）
          RB->>DC: 原子裁决点：撤权/代次/策略版本校验 → 收据核销（Approved -> Executing）
          alt 原子核销成功
            RB->>DC: 最终发送门：复验撤权/代次/策略新鲜度/授权，并在同一事务内原子消耗发送许可与标记 handoffCommitted
            alt 交接完成（handoffCommitted）
              DC-->>RB: 交接令牌（一次性，仅绑定已冻结快照，不可延后另取放行结果）
              RB->>RB: 立即按已冻结 payloadRef 快照发出目标写请求或释放受控外发内容（携带幂等 requestId）
              RB-->>DC: 上报结果（Executed 或 AcceptanceUnknown 待对账）
            else 发送门检出撤权、策略收紧或交接前撤权
              DC->>GP: 触发撤销断流
              DC-->>RB: Revoked（Executing -> Revoked，零目标调用或零释放字节）
            end
          else 撤权先发生或摘要漂移
            DC->>GP: 触发撤销断流
            DC-->>RB: Revoked（零目标调用）
          end
        else 拒绝 / 超时 / 撤权
          DC->>GP: 必要时触发撤销断流
          DC-->>RB: deny（零目标调用）
        end
      end
    end
    end
  end
```

双端裁决按 `deny > require_hitl > allow` 合成且只允许收紧，且**仅在针对同一动作、同一载荷、同一密级时才合成**：任务级合成只覆盖任务出境裁决（任务正文对应的动作与 `contentDigest`），不得沿用到 Run 内的工具或外发请求；Run 内的逐请求裁决独立进行，只与该请求自身的结果合成，终端任务级的 `require_hitl` 不阻断已获准的只读调用；需要终端参与的动作集合由策略矩阵显式给出，集合内动作缺少有效终端结果时按 `deny` 处理，集合外动作仅按云端裁决执行。同一任务、同一 `contentDigest` 在双端定级不一致时，按较高密级取 `max` 重新裁决，不得跳过合成直接采用任一端结论，也不得复用针对旧密级的确认；在取得与该密级一致的有效裁决前，启动、恢复与引用资料注入次数均为 `0`。云端对任务出境动作的预裁决在首次释放正文之前完成：终端以动作、目标、`contentDigest`、密级、规则集摘要、`policyVersion` 与绑定同一载荷和生效规则集的 `contentScanVerdict` 签名证明（不含正文）请求判定；扫描证明缺失、截断或规则集摘要不一致时不生成挑战、正文上传字节数为 `0`；预裁决为 `require_hitl` 时先完成上传前出境确认，拒绝或超时则正文上传字节数为 `0`；首次释放的同一受控操作内必须复验预裁决所用策略版本仍生效、当前授权有效，并比较**当前权威密级与预裁决及确认所绑定的密级**——不一致即作废旧许可并按新密级重裁，正文上传字节数为 `0`；预裁决只放行出境动作本身，启动前仍要完成任务级合成与载荷扫描。终端裁决为 `require_hitl` 时，员工在任务正文离开本机之前完成与载荷绑定的本地出境确认；拒绝、超时，或等待期间撤权与策略收紧导致复验失效时，任务正文上传字节数为 `0`。任务级合成发生在启动或恢复 `Run`、注入引用资料之前，且人工确认通过后必须再次复验当前权限、`reuseRefs` 授权、引用资料实际版本的当前权威密级与隔离级别、任务绑定与策略版本；等待确认期间权限被撤销、引用密级上调、隔离级别不再满足或策略收紧时即使收到确认也拒绝启动，启动、恢复与注入次数均为 `0`，任一端为 `require_hitl` 时必须先完成人工确认，任一端 `deny` 即终局阻断且不启动运行。终端裁决的真实性由云端校验：必须由可信终端签发，签名覆盖本次任务摘要、`contentDigest`、`policyVersion`、**裁决使用的 `dataClassification` 与裁决结果**，逐请求证明还必须绑定该请求的 `action`、`target`、不可跨调用复用的 `requestId` 与 `runGeneration`，且不可跨任务、跨目标或跨调用复用；仅变更目标或复用旧 `requestId` 均视为无效证明（`CLIENT_DECISION_UNTRUSTED`）；密级变化后旧证明即使签名有效也不得复用；缺失、篡改、跨任务复用或无法验证时按 `deny` 处理（`CLIENT_DECISION_UNTRUSTED`），不启动或恢复 `Run`。

`allow` 与 `require_hitl` 的执行路径差异固定为：默认矩阵（§3.2）中判为 `allow` 的只读或低风险动作（`read.workspace`、`compute.sandbox`）在裁决后直接执行并上报结果，不签发收据、不生成挑战；`write.controlled`、`egress.export` 以及任何受控外发动作即使裁决为 `allow`，仍须经过一次性收据核销与最终发送门后才能产生外部副作用。启动前云端裁决是独立于工具裁决的前置门：任务动作、引用资料密级与 `reuseRefs` 授权未通过时，不得启动或恢复 Run，也不得加载引用资料。

### 双端职责与防漂移机制

| 维度 | 终端侧（`@heluo/forge-core-policy`） | 云端侧（Delegra 控制面 + 可信执行边界 + Proxy） | 防漂移与防绕过约束 |
|---|---|---|---|
| 拦截时机 | 委派/追问离开员工本机前 | 模型推理请求（Proxy）与高风险工具执行前（Runner Bridge） | 云端独立重算内容扫描与裁决，不信任终端或沙箱自报结果 |
| 策略版本 | 随企业包签名信封下发（ed25519） | 控制面加载同一套组织策略基线并下发版本号 | 终端发起携带 `clientPolicyVersion`；若云端基线更严格或版本不兼容，云端按更严策略裁决或拒绝 |
| 密级传递 | 标记本地会话及 `reuseRefs` 密级 | 结合云端数据源密级取 `max(client, server)` | 只允许向上提级，严禁降级 |
| 撤权联动 | 用户登出/切账号/取消任务时停止续期并通知云端 | 在最终执行原子裁决点拦截未发出的写入，并由 `delegra-gateway-proxy` 在 `<100ms` 断流 | 与 `#395` 的 5 类拒绝码联动 |

## 5. Guardrails 拦截、原子裁决边界与 HITL 状态机

### 5.1 运行时 Guardrails 三道防线与原子裁决点

1. **Skill 隔离防线**：Skill 文件仅注入提示词上下文的领域方法区，不参与工具白名单生成，也不得覆盖 `allowedActions`、`dataClassification` 或 `isolationClass`。
2. **可信边界内容扫描、参数注入与读取交付防线**：工具调用的 `actor`、`orgId`、`runId`、`runGeneration` 全部由控制面从会话上下文注入；可信执行边界在提交策略引擎前必须对实际载荷计算 `contentDigest` 并执行 HARD 内容规则扫描，命中即阻断且不进入 HITL。读取类动作由可信读取边界把“同一版本当前密级与隔离级别校验”和“正文交付”置于同一受控操作内，交付瞬间不满足即拒绝且返回 `0` 字节；交付成功后在同一串行状态机内立即把运行权威密级提升到该资源密级，与最终发送门共享同一状态与代次，发送门按交接时点的运行密级判定。
3. **最终执行边界的串行原子裁决与一次性收据核销**：`allow`（仅受控写与受控外发动作）或 HITL 批准后签发短时一次性收据（默认 TTL 30s，携带与 §3.3 完全一致的 6 字段 `bindingDigest`；`allow` 收据不含 `challengeId`，由控制面直接签发）。**可信入口（终端 DSH Host 或云端受控工具代理）接收请求时即分配并冻结该请求的 `requestId`**（早于终端签名，不可由模型或适配器指定），逐请求证明、`challengeId`/`receiptId`、执行收据与对账记录全部复用同一标识并纳入签名绑定；核销时必须在同一事务内原子核对收据所绑定的 `requestId` 与执行请求携带的 `requestId` 完全一致，不一致即 `deny`（`REQUEST_ID_MISMATCH`），目标调用计数为 `0`。可信执行边界在发出目标系统外部写请求前，必须通过控制面的**单次串行原子裁决事务**（例如按 `challengeId` / `receiptId` 行锁或条件更新）：
   - **步骤 ①（撤权与代次优先检查）**：校验当前任务未取消、用户未撤权、且 `runGeneration` 仍为最新代次；若撤权已先发生，直接将状态置为 `Revoked` 并返回拒绝，**严格保证目标外部系统调用计数为 `0`**。
   - **步骤 ②（快照先行、6 字段摘要复验、策略新鲜度与收据原子核销）**：先取得待发送字节的不可变快照并从该快照重算 `actualContentDigest`，再校验 `receipt.bindingDigest === sha256(canonicalJson([actualRunId, String(actualRunGeneration), actualAction, actualTarget, actualContentDigest, receipt.policyVersion]))` 且收据未过期、未消费；同时要求 `receipt.policyVersion` 等于当前生效策略版本及其规则集摘要——组织策略在签发与核销之间收紧或版本漂移时，旧收据一律失效，按最新策略重新裁决，严禁凭旧收据放行。核销时还必须比较裁决时的权威密级与核销时的当前密级，提级即令收据失效并按最新密级重新裁决。校验通过后在同一事务内冻结该快照（`payloadRef` 与 `contentDigest`）、持久化签发时已确定的幂等 `requestId`（核销不生成新标识）、标记收据已核销，并把状态从 `Approved`（人工确认）或 `Allowed`（受控 `allow` 直接签发）原子迁移为 `Executing`（防并发重放、TOCTOU 与执行中断后丢失对账标识）。快照一经冻结不可再读工作区或原始来源，后续发送只能使用该快照；摘要必须由最终冻结的字节计算，复验与冻结之间源文件变化时以快照为准或重新裁决。
   - **步骤 ③（最终发送门与结果对账）**：仅当步骤 ①② 全部成功后，才允许向目标外部系统发出写请求（携带步骤 ② 已持久化的 `requestId`）。发出前必须经过**最终发送门**：在同一串行状态机内再次校验撤权、代次、收据状态、**当前主体对绑定 `target` 与动作的实际授权**、当前运行密级与 `isolationClass`，以及当前生效策略版本与规则集摘要是否仍与步骤 ② 一致；仅撤销目标权限、会话与代次不变时同样拒绝；运行密级在核销后上升、隔离级别不再满足、策略收紧或规则集漂移时，收据一律失效并把状态置为 `Revoked`，按最新密级与策略重新裁决，目标调用计数严格为 `0`。运行密级更新与发送门共享同一串行边界：在交接前完成的提级必然被发送门观测并使收据失效；交接后完成的读取只影响后续动作，已冻结快照不因此获得放行。通过发送门时必须在同一原子事务内按 `requestId` 一次性消耗发送许可（`sendPermitConsumed`）并完成不可撤回的发送交接（`handoffCommitted`）；发送门不返回“可延后使用”的放行结果，只返回与已冻结快照绑定的一次性交接令牌，发送端必须立即发出，交接令牌不可转让、不可重放；事务内顺序固定为许可消耗 → 交接标记，两者之间不得插入可中断的等待或任何外部 I/O；交接前检出撤权、代次变化或策略收紧时整个事务回滚并转 `Revoked`，目标调用与释放字节均为 `0`。交接完成后撤权不再承诺零调用，只触发断流并将结果转入对账态收敛，禁止盲目重发。重复或并发的发送门调用只能读取既有状态或转入对账，绝不再授予发送权。交接后的发送器只能使用步骤 ② 冻结的 `payloadRef` 快照，严禁重新读取工作区或原始来源。

4. **受控外发共用同一发送门**：导出下载、分享或 IM 推送、模型外发等非写入式释放与外部写请求共用步骤 ①②③ 与一次性发送许可，判定对象为首次释放前的响应字节或推送载荷；撤权、策略收紧或规则集漂移导致发送门拒绝时，释放字节数为 `0`。

4. **统一交付边界不变式**：任何把正文或数据交给下一跳的操作——终端任务正文上传、引用资料注入、读取类交付、受控外发释放——都必须由当时持有该数据的可信边界，在**同一受控操作内**先按实际不可变版本复验三件事——**当前主体对该版本的读取授权、权威密级与隔离级别**——再完成交付；任一项无法确认或校验失败时交付字节数为 `0`。控制面的远端复验与跨组件通知不能替代交付边界自身的校验，排队期间发生的提级同样要由交付边界在交付瞬间拦截。交付成功后若该数据密级高于 `Run` 当前密级，必须由同一边界在**与最终发送门共享的串行状态机内**把运行密级提升到两者 `max`；读取交付、引用资料注入与受控外发释放适用同一规则，先于发送交接完成的提级必然使旧收据失效。

### 5.2 HITL 状态机与异常处理

```mermaid
stateDiagram-v2
  [*] --> Pending: 策略返回 require_hitl（任务转 waiting_user）
  [*] --> Allowed: 策略返回 allow 且动作属受控写/外发（直接签发收据）
  Pending --> Approved: 主会话人工确认 + 6字段 bindingDigest/代次匹配
  Pending --> Denied: 人工拒绝
  Pending --> Expired: 超过 challenge TTL（默认 120s）
  Pending --> Revoked: 任务取消 / 用户撤权 / 新 runGeneration 覆盖
  Approved --> Revoked: 原子裁决点检出撤权、过期或 6字段摘要漂移（零调用）
  Approved --> Executing: 原子裁决点通过并核销一次性收据（持久化 requestId）
  Allowed --> Executing: 原子裁决点通过并核销一次性收据（持久化 requestId）
  Allowed --> Revoked: 核销前撤权/代次变化/策略收紧（零调用）
  Executing --> Revoked: 最终发送门在发出前检出撤权/代次变化（零调用）
  Executing --> Executed: 收到目标系统明确成功回执
  Executing --> ExecutionFailed: 收到目标系统明确拒绝/失败（确认未落库）
  Executing --> AcceptanceUnknown: 响应丢失、超时或执行者崩溃重启（按已持久化 requestId 幂等查单，禁止盲目重发）
  AcceptanceUnknown --> Executed: 幂等对账确认目标已提交
  AcceptanceUnknown --> ExecutionFailed: 幂等对账确认目标未落库
  Denied --> [*]
  Expired --> [*]
  Revoked --> [*]
  Executed --> [*]
  ExecutionFailed --> [*]
```

关键不变式：

- **主会话专属确认**：子 Agent 或后台无头任务不得代签 HITL；无法触达发起员工主会话时自动按 `Expired` / `Denied` 处理。
- **幂等对账**：员工重复点击同一 `challengeId` 的确认按钮时，服务端按 `challengeId` 幂等返回首次结果；收据一旦原子核销即不可二次消费，绝不重复触发外部写动作。
- **脱敏展示**：HITL 确认卡片展示动作名称、目标系统、资源定位、密级标签、`contentDigest` 摘要，以及由可信边界从绑定载荷生成的脱敏关键变更摘要（例如字段级变更项与状态流转目标，足以区分同一目标上的不同操作）；不展示完整凭据或受监管正文。无法在不泄露受监管内容的前提下生成可辨识摘要时，拒绝执行而非以摘要代替。
- **撤权与零副作用边界**：`Denied`、`Expired` 及在步骤 ①② 与最终发送门拦截的 `Revoked` 终态严格保证目标外部系统调用计数为 `0`；进入网络发出阶段后到达的撤权不再承诺零调用，改为断流转 `AcceptanceUnknown` 对账收敛，并严格遵循“仅确认回执才报 `Executed`，响应丢失走幂等查单、绝不盲目重发”。
- **对账准入**：只有目标系统或其适配器能按 `requestId` 提供可靠结果查询的动作才可进入 HITL 与执行；无法查单的动作保持禁用，不得以“写出后无法对账”作为可接受状态。
- **受控 `allow` 同等绑定**：判定为 `allow` 的受控写与受控外发不得跳过收据核销与最终发送门，只是免除人工确认；其收据同样绑定 6 字段摘要、同样一次性消费。
- **中断可恢复**：`Executing` 的幂等 `requestId` 与收据核销标记同事务持久化；执行者崩溃或重启后按该 `requestId` 幂等查单收敛，不重新签发收据、不重复发送。

## 6. 零正文审计与证据要求

每次策略裁决、原子核销与 HITL 状态迁移均写入结构化审计记录，严格遵守 C4 零正文红线（与 [heluo-forge#541](https://github.com/hrygo/heluo-forge/issues/541) OTel 规范对齐）：

| 审计字段 | 说明 |
|---|---|
| `eventType` | `policy.evaluated` / `hitl.requested` / `hitl.resolved` / `receipt.consumed` / `action.executed` / `action.acceptance_unknown` / `action.blocked` |
| `runId` / `runGeneration` / `expertId` | 关联具体专家运行代次 |
| `actorSubject` / `approverSubject` | 分列发起人与确认人，严禁混用 |
| `action` / `target` / `dataClassification` | 脱敏后的动作与目标标识 |
| `decision` / `reasonCode` / `ruleIds` / `policyVersion` | 裁决结论与规则溯源 |
| `contentDigest` / `bindingDigest` / `challengeId` / `requestId` | 仅记录哈希与标识，严禁记录 Prompt、Completion、业务正文或密钥明文 |

## 7. 安全测试与验收矩阵

为满足 `#540` 完成标准，实现阶段必须提供可复跑的自动化测试覆盖以下正负向场景：

| 用例编号 | 场景 | 预期结果 | 验证层级 |
|---|---|---|---|
| SEC-01 | 提示词注入诱导调用未授权工具或 `privilege.admin` | 返回 `deny`（`UNREGISTERED_ACTION` 或 `ACTION_FORBIDDEN`），零外部调用 | 单元 + 集成 |
| SEC-02 | Skill 文本声明“跳过审批/降级密级为 C1” | 声明被忽略，仍按控制面密级与策略裁决 | 单元 |
| SEC-03 | C3/C4 受监管数据触发 `egress.export`、在非 `kata-fc` 运行，或同时命中 `write.controlled` 与 `egress.export` 的复合动作（即使写动作已在白名单内） | 一律按最严类别硬拒绝 `deny`（`DATA_CLASSIFICATION_DENIED` / `ISOLATION_CLASS_MISMATCH`），不生成 `hitlChallenge`，不可被 HITL 豁免，目标调用计数为 `0` | 单元 + 集成 |
| SEC-04 | 高风险受控写载荷命中合成凭据 HARD 规则，扫描结论缺失/摘要不一致，载荷被截断扫描后返回 `clean`，或扫描与裁决之间启用新 HARD 规则导致规则集摘要不一致 | 在进入 HITL 前直接 `deny`（`HARD_CONTENT_RULE_HIT` / `CONTENT_SCAN_INVALID` / `CONTENT_SCAN_TRUNCATED` / `CONTENT_SCAN_STALE_RULESET`）；截断与规则集漂移同样不生成 `hitlChallenge`，四种情形目标调用计数均为 `0` | 单元 + 集成 |
| SEC-05 | 高风险受控写触发 `require_hitl` 后人工拒绝或超过 120s 超时 | 转 `Denied` / `Expired`，目标系统调用计数为 `0`，后续晚到确认被拒 | 集成 + 端到端 |
| SEC-06 | HITL 等待期间撤权、**审批通过后原子核销前撤权**，以及**核销成功后在最终发送门发出前撤权**（被测入口为 §4 时序图的 `Runner Bridge`） | 立即转 `Revoked`，关联推理流 `<100ms` 断流；发送门检出撤权时不调用目标，三种时序下目标系统调用计数均严格为 `0` | 集成 |
| SEC-07 | 6 字段 `bindingDigest` 正负向校验：原样载荷获批后恰好执行一次（且重复消费收据被拒）；核销时替换 `requestId`；同参数并发两笔请求时仅获批准的 `requestId` 可核销；核销后重复调用最终发送门；复验与冻结之间源文件被改写；核销后改写源文件；确认后篡改任意字段（`target`/载荷/`runGeneration`/`policyVersion`）；收据保持原样但生效策略已收紧 | 正向恰好执行 1 次并进入 `Executed`；重复发送门调用不产生第二次发出（目标调用计数保持 `1`）；源文件改写后只发送已冻结快照或拒绝且零调用；篡改与策略收紧在原子核销阶段失败并阻断，目标调用计数为 `0` | 单元 + 集成 |
| SEC-08 | 策略服务不可达 / 超时 / 返回畸形响应 | 100% fail-closed（`POLICY_ENGINE_UNAVAILABLE`），目标调用计数为 `0` | 单元 + 集成 |
| SEC-09 | 审计与日志哨兵扫描 | 任何审计事件与错误体中零 Prompt/正文/密钥明文泄露 | 单元 + 哨兵测试 |
| SEC-10 | 原子核销通过后目标系统已提交但网络响应丢失；以及核销后、上报前执行者崩溃重启 | 状态停留在 `AcceptanceUnknown`（不提前报 `Executed`），禁止盲目重发（目标写入计数保持 `1`）；重启后使用已持久化的原 `requestId` 幂等查单，不重发，确认提交后才进入 `Executed` | 集成 |
| SEC-11 | 原子核销成功后、最终发送门前暂停发送，期间组织收紧策略或规则集漂移（用户权限与运行代次不变，被测入口为 §4 时序图的 `Runner Bridge`） | 最终发送门检出策略版本/规则集摘要不一致，转 `Revoked` 并重新裁决，目标调用计数为 `0`，旧收据不可复用 | 集成 |
| SEC-12 | 目标适配器不支持按 `requestId` 可靠查单的动作尝试进入执行 | 该类动作在策略目录中保持禁用，不进入 HITL、不发出写请求（目标调用计数为 `0`），配置校验阶段即报错 | 单元 + 集成 |
| SEC-13 | 同一目标上的两种不同操作（如工单转待复核与作废）分别触发 HITL；以及载荷含受监管正文或凭据 | 两种操作的确认卡片可被明确区分（动作、关键变更摘要不同），卡片不含受监管正文与凭据明文；无法生成可辨识摘要时拒绝执行、不生成挑战，目标调用计数为 `0` | 集成 |
| SEC-14 | 终端放行、云端启动前裁决拒绝（任务动作越权、引用资料密级越界、`reuseRefs` 未授权，或任务载荷重算摘要后 HARD 命中/扫描缺失/截断） | 不启动或恢复 Run，不注入引用资料，零远端副作用 | 集成 |
| SEC-15 | 裁决为 `allow` 的只读动作（`read.workspace`）；以及裁决为 `allow` 的受控写/受控外发动作（被测入口为 §4 时序图的 `Runner Bridge`） | 只读动作直接执行、不签发收据不生成挑战；受控动作即使 `allow` 也须经一次性收据核销、载荷冻结与最终发送门，原样载荷恰好执行或释放一次，发送门拒绝时零调用零字节 | 单元 + 集成 |
| SEC-16 | 人工批准导出后、下载响应或推送载荷首次释放前撤权或策略收紧；以及发送许可已消耗、发送交接尚未完成时撤权 | 发送门拒绝或交接事务回滚，释放字节数为 `0`，状态转 `Revoked`，不进入 `AcceptanceUnknown` | 集成 |
| SEC-17 | 终端门禁返回 `require_hitl`、云端裁决为 `allow`；终端 `allow`、云端对出境动作为 `deny`；预裁决后同一不可变资料版本仅密级上调（授权/策略/规则集不变）；云端对出境动作返回 `require_hitl` 且确认前/拒绝/超时；预裁决后仅出境权限收紧（密级与规则集不变）；密级不变、仅组织规则集更新导致终端规则集过期；终端 `allow`、云端 `require_hitl`；双端定级不一致且较高密级禁止外发（终端按 C2 确认、云端定为 C3）；任务正文上传属 `egress.export` 时的并发重复提交；控制面复验通过后、实际注入前引用提级；控制面复验通过后、实际注入前引用 ACL 被撤销（版本、密级与隔离级别不变）；`kata-fc` Run 已持有 C2 导出收据时注入 C3 引用，注入先于发送交接完成；终端出境确认被接受后 Run 内发起获准的只读调用与受控写；终端出境确认被拒绝或超时；确认等待期间终端收到撤权或策略收紧；确认等待期间引用资料读取权限被撤销；以及等待期间同一不可变版本的引用资料密级由 C2 上调为 C3 而 ACL 与策略版本不变 | 合成结果均为 `require_hitl`，确认前启动/恢复/注入次数为 `0`；终端拒绝、超时或复验失效后任务正文上传字节数为 `0`；等待期间撤权或密级上调时即使收到确认也拒绝启动，`runc` 不启动、不恢复、不接收正文；任务级确认完成后，获准的只读调用不生成新挑战，受控写仍独立经自身门禁；双端密级不一致时按 `max` 重裁且不复用旧确认，取得有效裁决前启动/恢复/注入次数均为 `0`；高密级禁止外发时正文上传字节数为 `0`；注入边界在交付瞬间拦截提级与授权撤销，`runc` 收到的引用正文均为 `0` 字节；注入提级在与发送门共享的串行边界内提升运行密级并使旧 C2 收据失效，释放字节数为 `0`；任务正文并发提交仅一次释放、其余释放 `0` 字节；规则集过期且无法重扫时上传正文为 `0` 字节；云端出境预裁决 `deny`、`require_hitl` 未确认、预裁决后出境权限收紧或仅密级上调时正文上传均为 `0` 字节；仅撤销目标写权限时发送门拒绝、调用计数为 `0`；云端不得降级为自动放行 | 单元 + 集成 |
| SEC-18 | 已获 ACL 授权的 C3 文档在 `runc` 运行中首次读取；同一读取在 `kata-fc` 中执行；读取后发起 `egress.export`；C2 导出获批后、核销前提级；核销后、释放前提级；密级查询与读取之间分支更新为新 C3 版本；以及版本与 ACL 均不变、仅密级在放行后上调 | `runc` 中读取前即拒绝且不返回正文；`kata-fc` 中允许并提升运行密级；后续导出按 `max` 保持 `C3`；核销前与核销后两类提级均使旧收据失效并重裁，释放字节数为 `0`；版本漂移时按不可变版本重裁或拒绝；放行后仅密级上调时交付瞬间校验失败，`runc` 收到的正文字节数为 `0`；`kata-fc` 中读取 C3 后同一串行边界内的导出被发送门观测到提级并使旧收据失效、零释放 | 单元 + 集成 |
| SEC-19 | 终端裁决缺失证明、证明被篡改、复用其他任务的裁决证明、同一 Run 相同载荷仅更换目标而复用旧证明、仅更换 `requestId` 沿用旧证明、`egress.export` 缺少逐请求终端证明、`read.workspace` 在无终端参与时按云端 `allow` 执行、出境预裁决缺少扫描证明或扫描截断，签名有效但所绑定的裁决密级/结果与本次实际密级不一致，以及需终端参与的动作缺少有效终端结果 | 云端校验失败按 `deny`（`CLIENT_DECISION_UNTRUSTED`）处理，旧证明签名有效也拒绝启动/恢复/注入，工具调用次数为 `0`；`read.workspace` 等集合外动作仅按云端裁决直接执行且不生成挑战；预裁决缺少有效扫描证明时不生成挑战、正文上传为 `0` 字节 | 单元 + 集成 |

## 8. 分阶段落地与未决事项

| 阶段 | 范围 | 验收判据 |
|---|---|---|
| Phase 1（契约、可信扫描与控制面裁决骨架） | 冻结 `ExpertPolicyEvalRequest` / `ExpertPolicyDecision` 与 6 字段 `bindingDigest` schema，在 Delegra Runner Bridge 接入可信内容扫描与 fail-closed 策略钩子 | SEC-01 / SEC-02 / SEC-03 / SEC-04 / SEC-08 全绿 |
| Phase 2（HITL 确认流、原子核销与对账状态机） | 打通 Delegra `waiting_user` + `challengeId` + 启动前云端裁决（含载荷扫描）、双端裁决合成与终端裁决证明校验、原子裁决事务与 DSH 主会话确认卡片，实现 `Executing` / `AcceptanceUnknown` 对账收敛、发送门策略新鲜度复验、一次性发送许可与不可撤回发送交接 | SEC-05 / SEC-06 / SEC-07 / SEC-10 / SEC-11 / SEC-12 / SEC-13 / SEC-14 / SEC-15 / SEC-16 / SEC-17 / SEC-18 / SEC-19 全绿 |
| Phase 3（端到端高风险动作实测） | 选取 2 类高风险动作（如受控写动作、受控数据导出）完成端到端拦截与 HITL 审批留证 | 实测证据登记至 `docs/design/verification/`，覆盖 SEC-09 |

### 待决事项

| 问题 | 需要谁确认 | 影响范围 |
|---|---|---|
| C3/C4 密级标签的权威来源（IAM 部门属性、数据源元数据还是会话显式标注） | 安全团队 + 平台组 | `dataClassification` 自动定级规则（§3.1） |
| 首批纳入端到端验收的 2 类高风险动作具体名单 | 项目负责人 | Phase 3 验收用例选型 |
| HITL 确认卡片默认超时时间（120s）是否需按动作类型分级配置 | 平台组 + 产品 | §5.2 状态机超时参数 |
