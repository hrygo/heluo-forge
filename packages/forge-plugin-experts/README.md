# @heluo/forge-plugin-experts

> 状态：可用（管理包 Stage 3A-1/3A-2 本地单测与独立制品构建已通过；目标 DSH 实机与真实 Delegra 联调待验收）

河洛（Heluo Forge）面向 DeepSeek Harness（DSH `>=0.2.2-rc.5`）的**专家智能体扩展**。它独立打包，须与精确匹配的[企业底座](../forge-enterprise-bundle/README.md)安装并选择在同一 profile；底座服务未就绪时不挂载。底座挂载不自动启用目录、候选或委派。

## 定位与当前范围

- **当前阶段（Stage 3A-1/3A-2）**：提供「设置 → 专家智能体」浏览目录、「可调用」视图、个人手动启停（默认未启用）、同源 SSE 失效通知，以及隔离配置下的只读 `@` 候选投影（`GET /api/forge-experts/mentions`）。
- **默认关闭（Fail-Closed）**：`cordis.patch.yml` 中 `managementEnabled`、`isolatedMentionsPreviewEnabled` 与 `dispatchEnabled` 默认均为 `false`。生产 `@` 点选与真实委派须待 [#244](https://github.com/hrygo/heluo-forge/issues/244)、[#245](https://github.com/hrygo/heluo-forge/issues/245)、[#247](https://github.com/hrygo/heluo-forge/issues/247) 准入通过后方可在后续批次开放。
- **架构约束**：遵循 [DSH 插件高阶规范（P1–P9）](../../docs/engineering/dsh-plugin-conventions.md)：浏览器侧单 bundle `client.js`、Host 入口 `src/index.mjs` 仅做装配、业务轴间零互导、`storageDomain` 为唯一偏好真源。

## 专家外发升级要求

启用 `dispatchEnabled` 前，宿主须挂载按外发动作、目标和任务内容裁决的 `forgePolicy.decideEgress`，或在程序化装配插件时传入等效的 `evaluatePolicy`。仅装配内置通用 `policy.decide` 的部署需要先接入显式外发策略。缺少该策略时，新建任务和追问返回 `403 EXPERT_POLICY_DENIED`，目录与既有任务按各自的鉴权条件访问。

准入验收使用目标宿主中的实际策略实现，验证授权后只创建一次任务、卸载策略后拒绝新的外发。企业环境的装配和实测由 [#244](https://github.com/hrygo/heluo-forge/issues/244) 跟踪。

## 关联文档

- [Forge 专家智能体管理插件详细设计](../../docs/design/plugins/forge-experts.md)
- [Delegra 专家智能体员工访问与受限受理契约](../../docs/contracts/delegra-expert-access.md)
- [Forge 专家智能体产品需求文档](../../docs/requirements/delegra-experts-prd.md)

## 本地测试与独立制品构建

```sh
pnpm --filter @heluo/forge-plugin-experts test
node scripts/build-enterprise-bundle.mjs --entry @heluo/forge-plugin-experts "$(mktemp -d)"
```

## 当前未验证范围

- 目标企业环境中的真实 Delegra 员工目录、逐专家授权与撤权收敛（#244）；
- 目标 DSH 发行物（Windows / macOS / 银河麒麟 Web）上的真实安装、重启与原生 UI 实机验收（#246）。
