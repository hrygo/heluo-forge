# Delegra Kubernetes 智能调度实现与验证记录

设计规格与验收判据见 [Delegra Kubernetes 智能调度总体设计](../delegra-k8s-scheduling.md) 及其 5 份子文档：[镜像路由与 ARM64](../delegra-k8s-scheduling/01-profile-routing-arm64.md)、[暖池与 SandboxClaim](../delegra-k8s-scheduling/02-warm-pool-sandbox-claim.md)、[集群零信任代理与逐请求鉴权](../delegra-k8s-scheduling/03-cluster-gateway-proxy-authz.md)、[Cilium 隔离与 Kata-FC](../delegra-k8s-scheduling/04-cilium-isolation-kata-fc.md)、[SSA 协调与容量反压](../delegra-k8s-scheduling/05-ssa-quota-backpressure.md)。本页汇总已落地的代码静态与单元测试证据、2026-11-29 本机 Docker Desktop Kubernetes 阶段性实测证据、2026-11-30 生产 Kustomize 编排与门禁 G-1/G-3 闭环记录、2026-12-29 内网 ARM64 集群原生 Runner 与镜像调度实测结论，以及仍依赖目标预发/生产集群的 `BLOCKED` 项；在目标集群剩余项实测闭环前，本页不替代生产准入（追踪见 [heluo-forge#420](https://github.com/hrygo/heluo-forge/issues/420) 与 [heluo-forge#1175（原 #394）](https://github.com/hrygo/heluo-forge/issues/1175)）。

## 固定代码基线

核验日期为 2026-11-30。

- **Delegra 控制面与 K8s 沙箱插件**：`hrygo/Delegra:deploy` 基线 `bf5448880becae2947b124725eaa20d5f86a86fb`（已合入 `#77`–`#87`、Stage B3 `#104`–`#109` 及生产部署编排与门禁修复 `#110`–`#113`），各补丁登记于 `.delegra/patches.json`。
- **Heluo Forge 设计、契约与插件侧**：`hrygo/heluo-forge:main` 已合入 `#422`（`CORP-DSH-DESIGN-024` V2.0.0 总体与 5 份子设计）、`#423`（宿主预检探针）、`#424`（`CORP-DSH-EXPERT-001` 受限员工访问契约）、`#425`（`@heluo/forge-plugin-experts` 独立管理包）及 Stage C4-C `#484`。

## 已落地静态与单元测试证据

| 模块与设计子文档 | Delegra 落地范围与登记补丁 | 已验证的离线与单测证据 | 当前状态 |
| --- | --- | --- | --- |
| 镜像 Digest 校验、5 档 Profile 与 ARM64 预热（`01-profile-routing-arm64.md`） | `delegra-k8s-digest-profile-sizing`（`f359a677`）、`delegra-k8s-routing-evidence`（`cf6f9558`）、`delegra-k8s-warm-pool-priority-class`（`8cfb531c`，`Delegra#110`）；`PriorityClass` 与 `arm64-image-prepuller-daemonset.yaml` 清单 | 不可变 `@sha256` 校验、`host:port` 镜像仓改写、5 档专家规格映射 17 个 ARM64 镜像、Pod 运行期 digest 取证及 `agentId` 标签清理均由 `plugin-sandbox-kubernetes` 单测覆盖 | 静态与单测 PASS |
| 租户 SSA 协调与 Standard/Cilium 零停机切换（`04`/`05`） | `delegra-k8s-ssa-cilium`（`95dad97c` 等 4 笔提交，关单 `Delegra#74`） | `KubernetesObjectApi` SSA 协调、每集群 5 分钟指纹缓存、`(cluster, namespace)` 串行锁、跨公司命名空间归属校验、apply-before-delete 策略切换与标准模式 403 容错均由单测覆盖 | 静态与单测 PASS |
| 控制面逐请求零信任鉴权与集群代理（`03-cluster-gateway-proxy-authz.md`） | `delegra-k8s-gateway-authz`（`d58005e9`）、`delegra-k8s-cluster-proxy`（`fd1b6c57`、`aa1fc85e`，关单 `Delegra#73`）、`delegra-k8s-production-wiring`（`0d993345`、`d9308139`，`Delegra#85`）、`delegra-k8s-gateway-revocation-dns-fanout`（`c13ef510`，`Delegra#112`） | `server/src/app.ts` 在 `actorMiddleware` 前挂载 `expertGatewayAuthzRoutes`（缺 `DELEGRA_GATEWAY_INTERNAL_TOKEN` 时 `503` fail-closed）；5 类拒绝码、`POST /v1/responses` 白名单、16 MiB 请求体上限、零凭证 Secret 拆分与 stdin tmpfs 令牌投递，以及逐次 DNS A/AAAA 多副本撤销扇出（`expert-gateway-revocation-bridge.test.ts` 6/6 PASS）均由单测覆盖 | 静态与单测 PASS |
| `v1beta1` `SandboxClaim` / `SandboxWarmPool` 单向生命周期（`02-warm-pool-sandbox-claim.md`） | `delegra-k8s-v1beta1-warmpool`（`1858d1ba`、`7f988359`，关单 `Delegra#75`）与 `delegra-k8s-production-wiring`（`Delegra#85`） | `extensions.agents.x-k8s.io/v1beta1` 构建与编排、`spec.warmPoolRef`/`lifecycle.shutdownTime`/`DeleteForeground`、条件级 `observedGeneration`、显式 `agent` 容器 `restartCount === 0` 校验、严禁回池守卫、幂等 404 容错销毁与 KEDA 潮汐清单均由单测覆盖 | 静态与单测 PASS |
| 派发前 `ResourceQuota` 反压与 C3/C4 `kata-fc` 强隔离（`04`/`05`） | `delegra-k8s-backpressure-kata`（`099afadd` 等 3 笔提交，关单 `Delegra#76`）、`delegra-k8s-production-wiring`（`Delegra#85`）、`delegra-k8s-plugin-default-alignment`（`f9571025`，`Delegra#113`） | 租户配额水位准入、`CapacityAdmissionDeferredError` 排队重试分类、老化优先级队列、C3/C4 无 `kata-fc` 时 `KataIsolationRequiredError` fail-closed 阻断与 Karpenter v1 双池清单均由单测覆盖；`expertZeroTrust.gatewayProxyPort`（`8443`）与 `readTenantQuotaWatermark` 默认 `quotaName`（`paperclip-quota`）已与清单对齐（`capacity-admission.test.ts` 9/9 PASS） | 静态与单测 PASS |
| 生产主链路接线、Kustomize 编排与真集群巡检脚本 | `delegra-k8s-production-wiring`（`Delegra#85`）、`delegra-k8s-e2e-acceptance`（`a782e7b0`，`Delegra#87`）、`delegra-k8s-prod-kustomize-deployment`（`fb782488`/`6dc8c769`，`Delegra#111`） | `plugin-production-wiring.test.ts` 验证全链路接线；已合入 `deploy/k8s/`（Base + `staging`/`prod` Overlays，含最小权限 `ClusterRole` + `ValidatingAdmissionPolicy`、`paperclip-server` Ingress/PreSync 迁移 Job、Karpenter v1 双 ARM64 `EC2NodeClass`、`delegra-gateway-proxy-headless`）与 `doc/DELEGRA-K8S-PRODUCTION-DEPLOYMENT.md` | 静态与单测 PASS |

## 2026-11-29 Docker Desktop Kubernetes 阶段性实测证据

- **验收日期 / Git SHA**：2026-11-29 / `hrygo/Delegra:deploy` `6cc57240d626d1c0a062f5b6d3c0f3e2780a6f1b`
- **集群环境**：Docker Desktop Kubernetes `v1.36.4`（单节点 `desktop-control-plane`）/ `kubernetes-sigs/agent-sandbox`（`sandbox-with-extensions.yaml`，4 个 `v1beta1` CRD 与 `agent-sandbox-controller` 就绪）/ Cilium：否 / Kata-FC：否
- **执行命令**：`scripts/verify-k8s-scheduling-e2e.sh --context docker-desktop --namespace paperclip-smoke --control-plane-url http://127.0.0.1:3101 --proxy-url http://127.0.0.1:8080 --warm-pool-name expert-light-pool --run-claim-smoke`
- **自动化脚本结果**：`PASS=17 WARN=3 FAIL=0`
  - **集群与 CRD**：4 个 `v1beta1` CRD（`sandboxes.agents.x-k8s.io`、`sandboxclaims.extensions.agents.x-k8s.io`、`sandboxtemplates.extensions.agents.x-k8s.io`、`sandboxwarmpools.extensions.agents.x-k8s.io`）与 3 个 `PriorityClass`（`paperclip-expert-interactive`、`paperclip-expert-batch`、`paperclip-warm-pool`）全部通过。
  - **租户基线**：`paperclip-smoke` 强制 `pod-security.kubernetes.io/enforce=restricted` 并挂载 `ResourceQuota/paperclip-quota`。
  - **控制面与 `delegra-gateway-proxy`**：控制面未鉴权 `POST /internal/runner/v1/gateway-authorize` 返回 `401`（fail-closed）、认证 `GET /internal/runner/v1/gateway-reconcile` 返回 `200`；Proxy `/healthz` 返回 `200`、非白名单 `/v1/models` 返回 `404`、无 Bearer `POST /v1/responses` 返回 `401`。
  - **`v1beta1` 暖池认领与单向销毁**：`SandboxWarmPool/expert-light-pool`（1/1 Ready）产出的 `Sandbox/expert-light-pool-g2ngw` 被 `SandboxClaim/pc-e2e-smoke-1795932428` 成功认领并就绪，随后按 `DeleteForeground` 单向销毁干净删除。
  - **实测发现并修复的清单缺口**：`priority-classes.yaml` 原漏定义 `paperclip-warm-pool`，已在 Delegra 补齐（`delegra-k8s-warm-pool-priority-class`，`Delegra#110`）。
  - **3 个预期内 `WARN`**：Cilium CRD 未安装、`kata-fc` RuntimeClass 未安装（C3/C4 按设计 fail-closed）、`paperclip-smoke` 当前无活跃 `agent-session` Secret。

## 原生 ARM64 Runner 与镜像调度验证记录（#1175，原 #394）

本项验收由项目负责人于 2026-12-29 在内网 ARM64 集群实测确认。集群环境为 Kubernetes 1.28 ARM64，Delegra 为容器化部署版本 w11/w12；具体回执、实际镜像引用与演练记录另行留存，不在本页展开。验收结论为 `PASS`：

- **固定摘要双镜像真实调度（PASS）**：在目标 ARM64 集群使用两个固定 `@sha256` 摘要镜像经正常调度入口完成真实调度；运行回执包含实际镜像身份，以及 Runner、Codex 的来源、版本与摘要，可核对实际运行组件与发布制品一致。
- **会话与工具能力（PASS）**：合成 `/responses` 会话覆盖工具事件、Shell 调用与文件操作。
- **失败反例（PASS）**：覆盖镜像拉取失败、错误平台与摘要错配等失败场景。
- **运维演练（PASS）**：完成升级、回退与紧急撤出演练。

以上结论覆盖 [heluo-forge#394](https://github.com/hrygo/heluo-forge/issues/394) 的原验收要求，由 [heluo-forge#1175](https://github.com/hrygo/heluo-forge/issues/1175) 承接并据此关闭。本项结论不改变暖池跨命名空间、网关撤销、Cilium/Kata 隔离、配额弹性与 EKS 门禁等其他验收项的状态。

## 目标预发/生产集群剩余阻断项（BLOCKED）

以下验收项依赖真实多节点/专用预发或生产集群能力，Docker Desktop 无法覆盖；原生 ARM64 Runner 与镜像调度已在 2026-12-29 内网 ARM64 集群实测通过（见上节），其余项继续如实标记为 `BLOCKED` / `PARTIAL`，待目标集群就绪后按 `E2E-CLUSTER-ACCEPTANCE.md` 模块 A–D 与 `doc/DELEGRA-K8S-PRODUCTION-DEPLOYMENT.md` 第 7 节补测：

| 验收项 | 依赖环境组件 | 当前状态 | 解除阻断判据 |
| --- | --- | --- | --- |
| `v1beta1` `SandboxClaim` / `SandboxWarmPool` 生产镜像认领、跨命名空间 `warmPoolRef`（门禁 G-2）与延迟基准 | 目标 ARM64 集群 + 真实专家镜像 digest + `agent-sandbox >= v1.0.12` | `PARTIAL`（Docker Desktop 同命名空间单向认领+销毁 PASS；待测跨命名空间 `warmPoolRef` 与 P50/P95 基准） | 在目标 ARM64 集群中使 `SandboxClaim` 与目标 `SandboxWarmPool` 位于**不同命名空间**，实测验证实际认领的 `Sandbox` 来自指定暖池（仅有字段说明或同命名空间通过时保持阻断），并记录真实专家镜像认领 P50/P95 延迟与零回池 |
| `CiliumNetworkPolicy` 精确 FQDN 放行与 Standard/Cilium 零停机切换 | Cilium CNI（含 `CiliumNetworkPolicy` CRD） | `BLOCKED` | 实测 `standard` ↔ `cilium` 切换期间在途 Pod 零断连，且未放行外网域名与集群内其他租户被阻断 |
| `delegra-gateway-proxy` 5 类拒绝码、逐副本撤销断流与零凭证 Secret 审计 | 集群内 `delegra-gateway-proxy` Deployment（HPA 多副本）+ 活跃租户任务 Pod | `PARTIAL`（控制面鉴权/reconcile、Proxy 探针/白名单/无 Bearer 拒绝及 DNS 多副本扇出单测 PASS；单测不替代生产准入） | 实测 5 类拒绝码零上游穿透；撤销前在**每个就绪副本**上建立并确认同一租约的 SSE 流，单次撤销后**逐副本断言**均在 `< 100ms` 内断流；活跃 `agent-session` Secret 零模型 Key 落地且容器内 `/run/delegra-auth/lease-token` 权限为 `0600` |
| `ResourceQuota` 满额派发前反压与 Karpenter/KEDA 弹性扩缩容 | 真实租户 `ResourceQuota` + Karpenter v1 / KEDA 控制器 | `BLOCKED` | 配额填满后新任务进入 `queued` 且集群不产生新 Pending Pod；潮汐负载触发暖池与 ARM64 节点池扩缩容 |
| C3/C4 `kata-fc` 微虚拟机强隔离调度 | 已安装 Kata Containers（`kata-fc` RuntimeClass）的专用节点池 | `BLOCKED` | 无 `kata-fc` 时拒绝启动且不降级至 `runc`；具备 `kata-fc` 时 Pod 调度至隔离节点并验证微虚拟机运行时 |

## 解除阻断与关单条件

原生 ARM64 Runner 与镜像调度（[heluo-forge#1175](https://github.com/hrygo/heluo-forge/issues/1175)，原 [#394](https://github.com/hrygo/heluo-forge/issues/394)）已按上节实测闭环；在具备其余组件的预发/生产集群中补齐剩余 `BLOCKED` / `PARTIAL` 项并将实测日期、Git SHA、脚本输出与延迟/断流指标回填至本页后，方可解除 [heluo-forge#420](https://github.com/hrygo/heluo-forge/issues/420) 的 `status: blocked` 标签并推进关单。
