# @heluo/forge-enterprise-bundle

状态：可用（组合骨架包含官方 7 行禁用、回灌检测、通用底座装配、受管安装保护及压缩预算；企业真实 IAM 端点与 OS 凭据集成待实机联调，见[实现与验证记录](../../docs/design/plugins/forge-enterprise.md#实现与验证记录)）。

> 河洛（Heluo Forge）企业通用底座唯一必装组合包：统一收敛账号、模型、凭据、策略、品牌与压缩默认配置，不包含研发域扩展成员。

## 核心能力与概览

| 项 | 内容 |
|---|---|
| 包名 / 形态 | `@heluo/forge-enterprise-bundle` · 企业通用底座 umbrella bundle（`cordis.patch.yml` + Host 模块 `src/`） |
| 兼容 DSH | 见 `package.json` 的 `engines.dsh` |
| 核心职责 | 禁用官方 7 条账号/模型/凭据旁路、官方品牌/账户通知占位，按官方平台边界准入 Computer Use，并停用不可用的 CUA 应用投屏预览入口；装配凭据、策略、IAM、品牌与压缩预算内件；发布底座装配服务与官方行回灌检测；受管安装保护 |
| 详细设计 | [CORP-DSH-DESIGN-004](../../docs/design/plugins/forge-enterprise.md)（状态见[设计索引](../../docs/design/README.md#22-实现与验证入口)） |

## 目录结构

| 路径 | 职责 |
|---|---|
| `cordis.patch.yml` | DSH 底座补丁层：声明官方行禁用、运行时覆写与 7 条底座成员插入 |
| `src/index.mjs` / `src/base.mjs` | 根模块：发布底座装配服务 `forgeEnterpriseBase` 与 `forgeEnterpriseBase@<version>` |
| `src/network.mjs` | 读取 profile 内的安装期网络区域记录 `.heluo-network-zone.json`，由底座放进 `forgeEnterpriseBase` 的 `network` 字段公布，`entry` 为当前区域已校验的入口 |
| `src/namespaces.mjs` | 读取 profile 内的统一配置文件 `.heluo-enterprise-config.json`（读取入口来自 IAM 导出的子路径），把 `config` 段的每个命名空间放进 `forgeEnterpriseBase` 的同名字段公布，深冻结；`install` 段不公布 |
| `src/reflow.mjs` | 官方 7 行回灌检测器 `detectOfficialRowReflow()`，在宿主升级后核验 `dsh --dump-config` |
| `src/compaction-defaults.mjs` | 为 DSH 0.4 `@deepseek-ai/dsh-compaction-basic` 注入默认 `maxTokens: 12000`（保留 `32,768` 余量等 0.4 默认值，不为顶层注入 `minSummaryTokens`，并为未显式设置下限的 `modelPolicies` 按有效余量推导 `minSummaryTokens`），同时挂载 `cua-defaults.mjs` |
| `src/cua-defaults.mjs` | 为 `@deepseek-ai/dsh-cua` 默认补 `enabled: false`，并为 `@deepseek-ai/dsh-cua-macos` / `@deepseek-ai/dsh-cua-windows` 默认补 `blockSystemInput: true`（不覆盖显式配置） |
| `src/connection-admission.mjs` | 透传 `@heluo/forge-core-policy` 的同源管理准入辅助函数（同时声明 `connection` 与 `connection:authentication`） |
| `src/managed-plugins.mjs` / `src/managed-pnpm.mjs` / `src/managed-pnpmfile.mjs` | 受管安装保护：按核验回执限制普通原生管理入口停用/卸载/替换受管底座或重开官方旁路 |

## 核心组成与补丁边界

[cordis.patch.yml](cordis.patch.yml) 完成以下编排：

1. **禁用 7 条官方旁路（回灌检测 `OFFICIAL_ROWS`）**：`deepseek-account`、`ui-settings-account`、`llm-deepseek-account`、`llm-deepseek`、`llm-pi-ai`、`ui-settings-models`、`credentials`。
2. **停用四条上游 UI 兼容行（带 `name` 守卫，不参与回灌判定）**：
   - `ui-brand-official`（`@deepseek-ai/dsh-client-ui-brand-official`）：停用官方品牌占位，由 `@heluo/forge-core-brand` 经正式插槽呈现「小原 Work」。
   - `ui-account-notifications`（`@deepseek-ai/dsh-client-ui-account-notifications`）：强依赖已被禁用的官方账户行，停用以避免内置插件页长期卡在 `waiting for activation`。
   - `ui-cua`（`@deepseek-ai/dsh-cua`）：按官方支持边界（macOS 14+、Windows 11 x64）条件停用，并声明 `inject: ['forgeEnterpriseBase']`（不写行级 `config`）等待 CUA 默认钩子（默认关闭且原生 provider 阻止系统键鼠输入）生效。
   - `app-cast`（`@deepseek-ai/dsh-app-cast`）：Forge 桌面工作台没有官方 Desktop 的 GPU 共享纹理链路，停用该行使 Computer use 权限页不再出现「显示实时预览」开关；不改 `ui-cua` 配置，也不停用共享的 `frame-forwarding` 与 `cua-animations` 行。
   - **辅助模型接管（带 `name` 守卫）**：不向用户开放辅助模型配置；清空 `auxiliary-model`（`@deepseek-ai/dsh-auxiliary-model`）的 `candidates: []` 以阻止探测官方候选，并停用 `auxiliary-model-session-title`、`auxiliary-model-timeline-report`、`auxiliary-model-translation`、`auxiliary-model-auto-review` 四条官方偏好行（`ui-settings-models` 保持停用），由 `@heluo/forge-core-iam` 统一接管任务偏好（当前默认跟随用户选择的默认模型，后续支持企业通过 `plugin.iam.auxiliaryModel` 统一指定）。
3. **内置运行时覆写（带 `name` 守卫）**：覆写 `workspace-dependencies` 与 `skill-office`，仅在桌面壳设置 `DSH_PRIMARY_RUNTIME` 时生效（Windows 原地使用，macOS/Linux 复制至 `$DSH_HOME/dsh-runtimes/dsh-primary-runtime`）；未设该变量时不影响终端 CLI 与用户自有 Python。
4. **压缩与 CUA 默认钩子启动顺序**：`compaction-basic` 与 `ui-cua` 依赖底座服务 `forgeEnterpriseBase` 启动，保证 `heluo-compaction-defaults` 的 `internal/config` 钩子先装好；预设注册器不声明启动屏障。
5. **插入 4 个底座核心成员**：`heluo-credentials-keychain`（`@heluo/forge-core-credentials-keychain`）、`heluo-policy`（`@heluo/forge-core-policy`，预置 6 条受控写目录与内存审计）、`heluo-iam`（`@heluo/forge-core-iam`，提供「企业账号」`-10` 与「企业模型」`10` 设置入口）、`heluo-brand`（`@heluo/forge-core-brand`，补丁行无 `config`，公版中性默认「小原 Work」）。
6. **插入 3 个底座自持服务**：`heluo-compaction-defaults`、`heluo-enterprise-base` 与 `heluo-enterprise-management`。

## 验证

```sh
pnpm --filter @heluo/forge-enterprise-bundle test
```

## 边界

- 本包是企业版唯一必装底座，随包预置 IAM、凭据、策略与品牌内件，无需单独再装这些内件。独立 Forge 扩展须在同一 profile 选择精确匹配的底座，不得将底座或策略打入扩展包体。
- 「已装包、已选择、服务实际挂载、业务授权」相互独立：底座发布 `forgeEnterpriseBase` 及版本化服务后下游扩展才挂载；用户未登录时仅开放登录入口，依赖缺失绝不回落明文凭据、仅 Key 或公网模型。
- 底座面向下游只公布一个对象 `forgeEnterpriseBase`：四个身份字段，加 `network`（`{ zone, source, entries, entry }`，`zone` 仅在记录有效时为 `dev` 或 `office`，否则为 `null`；`entries` 是两个区域的 DOP 入口，`entry` 是当前区域已校验的入口），加 profile 里统一配置文件的每个命名空间（原样公布并深冻结；文件不成形时一个也不公布，没有文件时没有命名空间，见[企业配置声明与读取机制](../../docs/architecture/enterprise-config.md#72-底座对象与读取次序)）。以后新增给下游的内容都放在这个对象上。本包只读取和公布安装器写下的记录，不探测、不派生入口；判定规则、下游取用与安装期裁剪见[安装期网络区域判定与消费机制](../../docs/architecture/network-zone.md)。
- 受管安装保护仅针对锁定宿主与包管理器的常规管理入口（授权维护须使用配套员工安装器或桌面壳），不构成对管理员或同账户进程的隔离；详见[安装与回退](../../docs/architecture/public-enterprise-bundle.md#43-安装首启与更新)。
- 内置运行时载荷由桌面壳随包携带，本包只交付使其对 `web` profile 生效的两行覆写；载荷详情见[验证记录](../../docs/design/verification/desktop-primary-runtime.md)。
- 生产与合规审计须将 `audit.sink` 从默认 `memory` 改为 `file`（按天 JSONL、保留 `keepDays` 天）；组织信封要求持久审计时 `memory` 会被拒（`POLICY_AUDIT_NOT_DURABLE`）。真实企业网关、IAM 与 OS 凭据联动以企业环境实测为准。
