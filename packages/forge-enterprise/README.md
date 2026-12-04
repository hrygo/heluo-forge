# @heluo/forge-enterprise

`heluo-forge` 企业账号与模型通用底座组合包（[详细设计](../../docs/design/plugins/forge-enterprise.md)）。

| 项 | 值 |
|---|---|
| 包名 | `@heluo/forge-enterprise` |
| 详细设计 | [详细设计](../../docs/design/plugins/forge-enterprise.md)（[CORP-DSH-DESIGN-004](../../docs/design/plugins/forge-enterprise.md)） |
| 实现状态 | 状态：可用（组合骨架包含官方 7 行禁用、回灌检测、通用底座装配及压缩预算）；企业真实 IAM 端点与 OS 凭据集成待实机联调 |
| 运行时 | DSH 用 [cordis.patch.yml](cordis.patch.yml) 装配底座内件；[根模块](src/index.mjs) 发布底座服务并保留官方行回灌检测器 |

## 核心组成与补丁边界

- [cordis.patch.yml](cordis.patch.yml) 提供以下组合。
  1. 禁用 7 条官方旁路：`deepseek-account`、`ui-settings-account`、`llm-deepseek-account`、`llm-deepseek`、`llm-pi-ai`、`ui-settings-models`、`credentials`。
  2. 停用上游官方品牌占位 `ui-brand-official`（`@deepseek-ai/dsh-client-ui-brand-official`，带 `name` 守卫）：应用内品牌由 `@heluo/forge-brand` 经正式插槽提供，显示「小原办公」与助手小原图标。这一行不是账号、模型或凭据旁路，不参与回灌判定。
  3. 停用上游官方账户通知 `ui-account-notifications`（`@deepseek-ai/dsh-client-ui-account-notifications`，带 `name` 守卫）：该客户端插件强依赖已停用的官方账号与账户设置 UI，不停用会在客户端卡在 `waiting for activation` 并导致「内置插件」页同步失败。这一行不是独立旁路，不参与回灌判定。
  4. 按 id 覆盖内置运行时的两行 `workspace-dependencies` 与 `skill-office`：带 `name` 守卫，只在桌面壳设置 `DSH_PRIMARY_RUNTIME` 时生效；没有该变量时工具行保持停用、Office 技能指向用户自己的 Python，终端 CLI 不受影响。
  5. 插入 4 个通用底座成员：`heluo-credentials-keychain`（`@heluo/forge-credentials-keychain`）、`heluo-policy`（`@heluo/forge-policy`，携带 6 条受控写动作目录与内存审计；登记不等于放行）、`heluo-iam`（`@heluo/forge-iam`，提供「企业账号」`-10` 与「企业模型」`10` 设置入口）与 `heluo-brand`（`@heluo/forge-brand`，品牌 bundle，Host 侧提供令牌，Web 客户端负责侧栏、首页品牌位、页面标题、图标链接与 Web 清单。补丁行不带 config，包内默认显示名为「小原办公」）。
  6. 由 `heluo-compaction-defaults` 为 DSH 基础压缩器设置 `32,000` token 余量和 `12,000` token 摘要输出上限，覆盖根压缩器及会话 Agent 预设。显式压缩设置与按模型覆盖优先。
  7. `heluo-enterprise-base` 发布当前底座的两项装配服务；`heluo-enterprise-management` 依据核验回执启用底座专有的原生管理保护。
- [src/reflow.mjs](src/reflow.mjs) 提供官方行回灌检测器 `detectOfficialRowReflow()`，在 DSH 宿主升级后核对 `dsh --dump-config` 中官方 7 行是否仍维持 `disabled: true`。

## 验证

```sh
pnpm --filter @heluo/forge-enterprise test
```

## 边界

- 这是企业版唯一必装底座。IAM 随 Forge 企业版预置，不是官方 DSH 内置插件；无需另装 IAM、凭据、策略或品牌包。底座不包含研发域成员。独立 Forge 扩展须在同一 profile 选择精确匹配的底座，不能把底座或策略打包到扩展中。
- 已装包、已选择、服务实际挂载及业务授权是四件事。底座发布 `forgeEnterpriseBase` 与 `forgeEnterpriseBase@<version>` 后扩展才挂载；用户未登录时企业登录入口仍可见，不开放需要身份的业务。依赖缺失不回落明文凭据、仅 Key 或公网模型。
- 受管安装在锁定宿主与包管理器上启用底座专有保护。普通原生管理入口不能停用或卸载受管底座，也不能重新开启其负责关闭的官方旁路；锁定 pnpm 的替换防护通过时一并拒绝替换底座。可选扩展仍独立管理。使用配套员工安装器或桌面壳进行授权维护；这不是管理员或同账户进程的隔离。参见[安装与回退](../../docs/architecture/public-enterprise-bundle.md#43-安装首启与更新)。
- 内置运行时的载荷由桌面壳随包携带，本包只交出让它对 `web` profile 生效的两行配置；载荷的暂存、体积与随包许可见[验证记录](../../docs/design/verification/desktop-primary-runtime.md)。
- 生产与合规审计场景需把 `audit.sink` 从默认的 `memory` 改为 `file`（按天 JSONL、保留 `keepDays` 天）；组织信封要求持久审计时 `memory` 会被拒（`POLICY_AUDIT_NOT_DURABLE`）。服务另提供 `setAuditSink` 程序注入入口；真实企业网关、IAM 与 OS 凭据联动以企业环境实测为准。
