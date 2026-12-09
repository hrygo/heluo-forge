# IAM 结合核验历史记录（2026-11 归档快照）

> **历史快照提示**：本文件记录 2026-11-05 / 2026-11-09 针对当时主线（`a1d7263` / `6b092b0`）与 `DSH 0.2.1-rc.5` 的结合核验结论。下文引用的源码行为与门禁状态属于当时历史基线，后续已由 SQLite `iam-atomic-store` 生产装配取代；当前实现与验证边界以 [`packages/forge-core-iam/README.md`](../../../packages/forge-core-iam/README.md) 及 [IAM 验证记录](../../../docs/design/verification/forge-iam.md) 为准。

## 验证结果

- 采用仓库正式指南 `packages/forge-core-iam/docs/local-mock-testing.md` 与 `scripts/probe/run-iam-local-uat.sh`，从 HEAD 打包临时副本，使用独立 DSH_HOME/profile；未修改日常 profile。测试采用本机端口 48488/48489，避开默认端口。
- 当前 CLI 宿主为 DSH 0.2.1-rc.5，低于指南实测的 0.2.2-rc.1；未升级全局宿主。
- 真实浏览器走查：开始、模拟登录、进入凭证步骤、稍后配置、完成、打开企业账号设置、退出。没有输入真实 Key，没有调用真实网关或收费模型。
- `/api/forge-iam/view` 返回 200；模拟登录成功；退出后 `signedIn=false`、`state=signed-out`、模型目录为空。之前旧版遇到的 `IAM_CONNECTION_UNAVAILABLE` 未再出现。
- 最新 `run-iam-managed-models-probe.mjs` 独立执行成功，使用安装的 Cordis/LLM/PiAiAdapter、Mock IAM/网关和内存凭证；登录、目录、对话、刷新、退出通过，退出后调用次数为 0。它不是 GUI 或真实企业验收。
- 最新 `pnpm check`：2726 个测试，2723 通过、2 失败、1 跳过。文档、仓库、打包和版本检查通过。两项失败均为 `tests/host-probe.test.mjs` 的宿主组合探针，在当前 CLI 上报 `Cannot read properties of undefined (reading '0')`，不能声称全库通过。未为消除失败降低测试要求。
- 此前版本检查将 Demo 的 engines.dsh 清单声明误判为运行代码固定版本：新增正反向用例（先失败），仅扩展清单识别到 demos 一级包；依赖固定版本与运行代码仍拒绝。修正未提交。

## 结合方向

1. **唯一身份入口归 IAM**：复用企业账号启动器、登录/退出、onboarding、个人网关凭证和模型设置。正式产品不复制 Demo 的三个独立模拟登录、不创建另一套身份/凭证记录。
2. **企业研发页负责准备状态**：公共参数来源/版本、本机 CLI 差异、DevOps/Gitee 检查结果和下一步提示。身份状态来自 IAM 非敏感视图；登录操作引导至已有账号页。
3. **认证与工具授权分开**：IAM 登录不等于 DevOps/Gitee CLI 已绑定或具备写权限。目前 Gitee runner 使用 CLI/环境凭据路径，并非已经统一消费 IAM；不能将 IAM access token 自动塞给两个 CLI。
4. **公共配置仍需正式闭环**：预置参数与个人覆盖分层、校验/保存/应用/检查分别呈现；复用插件真实配置读写，保留未知配置。Demo 的维护视角不是真实管理权限，不能直接上线。
5. **Mock 注入只用于临时副本**：默认生产装配的原子存储/安全准入门禁不因本次演示解除。真实 IAM、Keychain、企业 CLI 与双端验证仍未执行。

## 补注：禁用插件与网关访问（2026-11-09）

把通用插件行标成 `disabled: true` 容易被误读成“网关访问被关闭”。下列语义以当前装配与宿主行为为准。

1. **`llm-pi-ai` 的 `disabled: true` 只关闭实例与提供方路由**：它不卸载 `@deepseek-ai/dsh-llm-pi-ai` 包，也不阻断网络。IAM 受管模型仍由宿主通过 `packages/forge-core-iam/src/managed-models.mjs` 动态加载该包的 `PiAiAdapter`，包缺失时受管模型不可用。`ui-settings-models` 关闭的是通用模型配置入口，不是模型运行时。
2. **OpenAI 兼容网关经 IAM 受管网关路径接入**：本地 CLIProxyAPI 等兼容网关可在 IAM 侧登记，但原通用模型配置入口不再可用；仍需 IAM 登录、可信凭据存储、网关凭证与模型启用四项条件同时成立。
3. **本验证补丁不是开箱可对话证据**：`iam-review.patch.yml` 的 IAM 行 `config: {}` 为空，凭据来自隔离内存 provider，不能证明默认组合可登录、可对话或可联通生产。历史基线（2026-11-09）中 `packages/forge-core-iam/src/index.mjs` 尚未接入 `iam-atomic-store`，默认写入会因原子存储未验证被拒绝（`IAM_ATOMIC_STORE_UNVERIFIED` / `IAM_GATEWAY_ATOMIC_UNVERIFIED`）；现行版本已通过 `@heluo/forge-core-credentials-keychain` 接入受信原子存储绑定。
4. **模拟探针只证明装配可跑**：`scripts/probe/run-iam-managed-models-probe.mjs` 在未挂通用插件行的宿主上通过模型目录与一轮对话，用的是已安装包的 `PiAiAdapter` 与 Mock IAM/网关；它不等于完整 profile，也不等于真实 CLIProxyAPI 或企业网关联调通过。
5. **令牌流向核对**：推理请求会向所配置网关发送 `X-IAM-Token`（与 `X-Consumer-Type: personal` 一起由 `packages/forge-core-iam/src/managed-models.mjs` 注入）；本地联调仍使用 Mock IAM，真实企业网关的令牌校验与失败分支待联调。

## 资产取舍

后续统一使用协作者维护的 UAT 脚本。此目录的 `iam-review.patch.yml` 和 `scripts/probe/iam-review-memory-credentials.mjs` 是排查旧版本问题的临时装配，仅用来复现未配置/安全拒绝；不作为推荐部署或生产组合，不需要安装到日常 profile。原 Demo 保持独立的虚构数据交互演示，本轮没有将其改为生产认证 UI。
