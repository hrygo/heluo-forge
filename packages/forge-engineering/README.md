# @heluo/forge-engineering

`heluo-forge` 企业研发工具套件预装包（[详细设计](../../docs/design/plugins/forge-engineering.md)）。

| 项 | 值 |
|---|---|
| 包名 | `@heluo/forge-engineering` |
| 设计文档 | [CORP-DSH-DESIGN-019](../../docs/design/plugins/forge-engineering.md) |
| 兼容 DSH | 仓库 `.dsh-version` 所列版本（`engines.dsh`） |
| 定位 | Web 与桌面的可选研发组合包。启用前须在同一 profile 安装并启用底座 `@heluo/forge-enterprise` |
| 状态 | 状态：可用（条款包加载、适用性选择、预算约束、五类开关判定、UI 工作台容器与补丁层已有离线单元测试验证；DevOps（DOP）与 Gitee 成员各自携带离线测试与本地探针证据；企业生产服务端、真实 `dop`/`gh` 密钥链与双端宿主 GUI 联调仍待实机验证） |

## 组合与能力

- [cordis.patch.yml](cordis.patch.yml) 装配四个运行时条目，均依赖同一 profile 的底座服务 `forgeEnterpriseBase`、`iam` 和 `policy`。启用后，底座通过原生插件管理器保护套件及其成员。
  - `heluo-engineering-ui`（`@heluo/forge-engineering`）：由 [client.js](client.js) 提供 `设置 → 企业研发工具` 分区（`order: 30`）、导航图标及 `heluo.engineering.tab` 子槽位。
  - `heluo-issue-delivery-skill`（`@heluo/forge-engineering/issue-delivery-skill`）：注册可按需加载的 [skills/issue-delivery/SKILL.md](skills/issue-delivery/SKILL.md)（指令显式点名 `issue-delivery` 时模型可加载，交接执行前需用户确认）（资源与索引见 [skills/clauses.json](skills/clauses.json)）。
  - `forge-devops`（`@heluo/forge-devops`，`config: {}`）：提供 DevOps（DOP）工作流能力及内嵌在工具面板中的 `DEVOPS_API_KEY` 凭据条目。
  - `heluo-gitee`（`@heluo/forge-gitee`，`config: {}`）：提供 Gitee 代码托管与评审工作流能力及内嵌在工具面板中的 `GITEE_TOKEN` 凭据条目。

## 验证与已知限制

```sh
pnpm --filter @heluo/forge-engineering test
```

- 策略审计默认落 `sink: memory`（缓冲 1000 条），满足本地与离线试点核验；生产或合规审计改用 `sink: file`（按天 JSONL、保留 `keepDays` 天），组织信封要求持久审计时 `memory` 会被拒（`POLICY_AUDIT_NOT_DURABLE`）。服务另提供 `setAuditSink` 程序注入入口。
- 企业登录、AI 网关和通用模型管理由底座提供。真实企业 DevOps/Gitee 凭据注入与双端交互体验待企业环境联调。
