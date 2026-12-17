# @heluo/forge-plugin-experts

状态：可用（管理包 Stage 3A-1/3A-2 本地单测与独立制品构建已通过；目标 DSH 实机与真实 Delegra 联调待验收，见[实现与验证记录](../../docs/design/verification/forge-experts.md)）。

> 河洛（Heluo Forge）面向 DeepSeek Harness 的专家智能体扩展：独立打包，须与精确匹配的[企业底座](../forge-enterprise-bundle/README.md)安装并选择在同一 profile，底座未就绪时不挂载，且所有业务开关默认关闭（fail-closed）。

## 定位与当前范围

| 项 | 内容 |
|---|---|
| 包名 / 形态 | `@heluo/forge-plugin-experts` · DSH Host + Web Client 插件（兼容 DSH 见 `package.json` 的 `engines.dsh`） |
| 当前阶段（Stage 3A-1/3A-2） | 提供「设置 → 专家智能体」浏览目录、「我的专家」视图、个人手动启停（默认未启用）、同源 SSE 失效通知，以及隔离配置下的只读 `@` 候选投影（`GET /api/forge-experts/mentions`） |
| 默认关闭（Fail-Closed） | `cordis.patch.yml` 显式声明 `managementEnabled: false` 与 `dispatchEnabled: false`；`isolatedMentionsPreviewEnabled` 在 `src/index.mjs` 中默认亦为 `false`。生产 `@` 点选与真实委派须待 [#244](https://github.com/hrygo/heluo-forge/issues/244)、[#245](https://github.com/hrygo/heluo-forge/issues/245)、[#247](https://github.com/hrygo/heluo-forge/issues/247) 准入通过后开放 |
| 架构约束 | 遵循 [DSH 插件高阶规范（P1–P9）](../../docs/engineering/dsh-plugin-conventions.md)：浏览器侧单 bundle `client.js`、Host `src/index.mjs` 仅做装配、业务轴零互导、`storageDomain` 为唯一偏好真源 |

## 目录结构与核心入口

| 路径 | 职责 |
|---|---|
| `src/index.mjs` | Host 入口与配置默认值（含 `isolatedMentionsPreviewEnabled: false`）、服务装配 |
| `src/routes.mjs` | 同源 HTTP 路由（含 `GET /api/forge-experts/mentions` 与 SSE 失效推送）及连接鉴权 |
| `src/catalog.mjs` / `src/delegra-client.mjs` / `src/scope.mjs` | Delegra 专家目录客户端、员工作用域过滤与元数据缓存 |
| `src/preferences.mjs` / `src/selection.mjs` / `src/mentions.mjs` | 基于 `storageDomain` 的个人启停偏好、已选集合与 `@` 候选投影 |
| `src/dispatch.mjs` / `src/prestep.mjs` / `src/tool.mjs` | 外发任务委派、前置策略校验与工具封装 |
| `src/native-host.mjs` / `src/policy-adapter.mjs` | DSH 原生轮次与工具适配，以及包裹实际外发的共享 Policy 执行门禁 |
| `src/digest.mjs` / `src/errors.mjs` | 摘要计算与脱敏错误码定义 |
| `client.js` / `cordis.patch.yml` | 浏览器设置页与 `@` 候选单 bundle，以及挂载在底座装配门下的随包补丁层 |

## 专家外发升级要求

- DSH `0.2.2-rc.5` 原生路径使用共享 `policy.executeAction`，对已登记的 `expert.dispatch` 和 `expert.followup` 执行身份复核、内容扫描、逐次人工确认和审计；实际出站操作必须在门禁回调内执行。通用 `policy.decide` 不能替代外发授权。
- 缺少外发策略时，新建任务和追问返回 `403 EXPERT_POLICY_DENIED`，目录与既有任务仍按各自鉴权条件访问。
- 准入验收须在目标宿主中使用真实策略实现，验证授权后仅创建一次任务、卸载策略后拒绝新的外发（由 [#244](https://github.com/hrygo/heluo-forge/issues/244) 跟踪）。
- **当前基线的派发接缝状态**：DSH `0.2.1-rc.3`、`0.2.2-rc.5`、`0.3.0-rc.1`、`0.3.0-rc.2` 的发布源码都没有 `agentHooks` / `registerPreStep`，也没有 `inputTriggers` 的 `prepareSubmit` / `onDraftRecovery`，因此本包依赖的守卫接缝在这些版本上均不成立。`dispatchEnabled: true` 的装配会按 fail-closed 停用新派发并告警，目录、设置与既有任务仍可访问；这不是本次基线升级引入的回归。宿主现只提供 `agent/pre-step` 与 `tools/pre-execute` 事件，事件模型适配完成前不得宣称新派发可用。

V1.1 默认使用会话选择器。仅在旧版 DSH 隔离环境需要验证原生 `CommandClaim` 时，客户端传入 `legacyNativeClaims: true`，不同时开启客户端 `dispatchEnabled` 或 `isolatedMentionsPreview`。服务端必须允许隔离预览才会返回候选，实际委派还要求服务端开启委派。旧版路径会把一次性选择标记写入消息，尚未完成历史展示与复制验证。

原生适配器在提交时核验当前 IAM 身份、活动根会话和任务正文，允许符合条件的旧会话。普通专家名称文本不授予调用权限。附件与未映射的项目范围拒绝发送。桌面端和真实 Delegra 执行闭环仍待验收。

## 本地测试与独立制品构建

```sh
pnpm --filter @heluo/forge-plugin-experts test
node scripts/build-enterprise-bundle.mjs --entry @heluo/forge-plugin-experts "$(mktemp -d)"
```

## 关联文档与未验证范围

- **关联文档**：[专家智能体管理插件详细设计](../../docs/design/plugins/forge-experts.md) · [Delegra 员工访问契约](../../docs/contracts/delegra-expert-access.md) · [专家智能体 PRD](../../docs/requirements/delegra-experts-prd.md)
- **未验证范围**：
  - 目标企业环境中的真实 Delegra 员工目录、逐专家授权与撤权收敛（[#244](https://github.com/hrygo/heluo-forge/issues/244)）；
  - 目标 DSH 发行物（Windows / macOS / 银河麒麟 Web）上的真实安装、重启与原生 UI 实机验收（[#246](https://github.com/hrygo/heluo-forge/issues/246)）。
