# @heluo/forge-enterprise

`heluo-forge` 企业账号与模型通用底座组合包（[详细设计](../../docs/design/plugins/forge-enterprise.md)）。

| 项 | 值 |
|---|---|
| 包名 | `@heluo/forge-enterprise` |
| 详细设计 | [详细设计](../../docs/design/plugins/forge-enterprise.md)（[CORP-DSH-DESIGN-004](../../docs/design/plugins/forge-enterprise.md)） |
| 实现状态 | 状态：可用（组合骨架包含官方 7 行禁用、回灌检测、通用底座装配及压缩预算）；企业真实 IAM 端点与 OS 凭据集成待实机联调 |
| 运行时 | DSH 宿主装载 [cordis.patch.yml](cordis.patch.yml)；包根模块仅导出官方行回灌检测器，不包含客户端 UI 容器 |

## 核心组成与补丁边界

- [cordis.patch.yml](cordis.patch.yml) 提供以下组合。
  1. 禁用 7 条官方旁路：`deepseek-account`、`ui-settings-account`、`llm-deepseek-account`、`llm-deepseek`、`llm-pi-ai`、`ui-settings-models`、`credentials`。
  2. 停用上游官方品牌占位 `ui-brand-official`（`@deepseek-ai/dsh-client-ui-brand-official`，带 `name` 守卫）：应用内品牌由 `@heluo/forge-brand` 经正式插槽提供，显示「小原办公」与助手小原图标。这一行不是账号、模型或凭据旁路，不参与回灌判定。
  3. 按 id 覆盖内置运行时的两行 `workspace-dependencies` 与 `skill-office`：带 `name` 守卫，只在桌面壳设置 `DSH_PRIMARY_RUNTIME` 时生效；没有该变量时工具行保持停用、Office 技能指向用户自己的 Python，终端 CLI 不受影响。
  4. 插入 4 个通用底座成员：`heluo-credentials-keychain`（`@heluo/forge-credentials-keychain`）、`heluo-policy`（`@heluo/forge-policy`，携带 12 条并集动作目录（6 读 + 6 写）与内存审计；登记不等于放行）、`heluo-iam`（`@heluo/forge-iam`，提供「企业账号」`-10` 与「企业模型」`10` 设置入口）与 `heluo-brand`（`@heluo/forge-brand`，品牌 bundle，Host 侧提供令牌，Web 客户端负责侧栏、首页品牌位、页面标题、图标链接与 Web 清单。补丁行不带 config，包内默认显示名为「小原办公」）。
  5. 由 `heluo-compaction-defaults` 为 DSH 基础压缩器设置 `32,000` token 余量和 `12,000` token 摘要输出上限，覆盖根压缩器及会话 Agent 预设。显式压缩设置与按模型覆盖优先。
  6. 在原生插件管理器开放前登记企业组合包成员。用户可在应用内管理获准的个人插件，企业组合包及其成员由终端运维管理。 [保护边界](../../docs/design/plugins/forge-enterprise.md#5-接口与配置)
- [src/reflow.mjs](src/reflow.mjs) 提供官方行回灌检测器 `detectOfficialRowReflow()`，在 DSH 宿主升级后核对 `dsh --dump-config` 中官方 7 行是否仍维持 `disabled: true`。

## 验证

```sh
pnpm --filter @heluo/forge-enterprise test
```

## 边界

- 本包面向全体企业员工，只包含账号登录、AI 网关、模型目录管理、加密凭据存储、通用策略底座与品牌令牌；不包含研发域成员，可单独预装，也可与独立的 `@heluo/forge-engineering` 并存安装（共存时同名 `heluo-policy` 由 Cordis Loader 合并为单实例）。
- 每个插入行可按环境配置单独覆盖；策略、认证或加密存储不可用时按 fail-closed 语义拒绝，不以「可禁用」为由回退明文凭据或放行未授权访问。
- 内置运行时的载荷由桌面壳随包携带，本包只交出让它对 `web` profile 生效的两行配置；载荷的暂存、体积与随包许可见[验证记录](../../docs/design/verification/desktop-primary-runtime.md)。
- 生产与合规审计场景需把 `audit.sink` 从默认的 `memory` 改为 `file`（按天 JSONL、保留 `keepDays` 天）；组织信封要求持久审计时 `memory` 会被拒（`POLICY_AUDIT_NOT_DURABLE`）。服务另提供 `setAuditSink` 程序注入入口；真实企业网关、IAM 与 OS 凭据联动以企业环境实测为准。
