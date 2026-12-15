# Forge EGM 随包技能插件详细设计

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-DESIGN-033 |
| 文档名称 | Forge EGM 随包技能插件详细设计 |
| 版本 | V0.1 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | DSH 平台组（代拟） |
| 负责 | 平台组（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-15 |
| 门禁 | 准入：设计索引登记及五条完成判据；出包：上游结构/许可/断链校验通过；上线：四端实机安装升级验收 |
| 模块状态 | 可用（包内单测、上游取源与员工包/暂存离线单测、真实上游拉取冒烟与本机 DSH `0.3.0-rc.2` 隔离 Host 实测已通过；真实 tag 构建与四端目标机实机待验） |

> 编制依据：2026-12-15 核验仓库锁定 DSH `0.3.0-rc.2`（`.dsh-version`）真实发布源码中 `@deepseek-ai/dsh-skill/lib/index.js`、`@deepseek-ai/dsh-skill-filesystem/lib/index.js` 与 `@deepseek-ai/dsh-tool-skill/lib/index.js` 的 `skills.registerProvider`、候选优先级、调用策略与 `<skill_content>` 渲染契约，并结合 GitHub `google/elephant-goldfish-model` 上游仓库（2026-12-15 核验 `main` 与 `v0.2.0` 结构）完成本设计。真实 tag 构建与四端目标机实机安装/升级在本设计阶段尚未执行。
>
> 关联文档：[总体架构](../../architecture/platform-architecture.md)、[需求基线](../../requirements/requirements-baseline.md)、[逐模块设计索引](../README.md)、[DSH 插件高阶规范](../../engineering/dsh-plugin-conventions.md)、[桌面扩展统一通道实施方案](../../plans/2026-12-13-desktop-extensions-single-lane.md)、[Issue #992](https://github.com/hrygo/heluo-forge/issues/992)。

## 1. 结论

`@heluo/forge-plugin-egm` 通过现有桌面扩展单一通道随小原 Work 员工包交付完整 EGM（Elephant-Goldfish Model）工作流：在构建期解析上游 `google/elephant-goldfish-model` 最新 `main` commit 并下载不可变归档，经结构、frontmatter、相对链接与 Apache-2.0 许可准入校验后将快照写入扩展包 `upstream/` 目录；运行时通过 DSH `skills.registerProvider('egm')` 注册 9 个技能入口与各自独立 `resourceBase`，并在正文前附加 DSH 适配提示。方案不修改 DSH 本体，不向仓库提交上游源码副本，不写 `~/.dsh/skills`，停用扩展后 9 个技能即从目录消失。

## 2. 目标与非目标

- **目标**：
  - 全桌面目标（`mac-arm64`、`win-x64`、`linux-x64`、`linux-arm64`）新装首启与跨版本升级用户无需命令行、Git 克隆或手工安装 skill，开箱获得完整 EGM 9 技能（`/egm` 路由器与 8 个专项）及 `agents/`、`resources/`、`docs/` 配套资源。
  - 构建时解析上游 `main` 最新 commit、按 commit SHA 下载归档、记录溯源元数据至清单与构建回执；同一 tag 重跑复用首次记录的 commit，产出可复现字节。
  - 严格保留用户与项目同名技能覆盖优先权（`rank: 600`），停用或移除扩展后目录归零且用户个人目录无残留。
- **非目标**：
  - 不通过 Nacos 企业技能库或 `@heluo/forge-plugin-skills-manager` 逐项下载安装 EGM。
  - 不把 `SKILL.md` 复制到用户 `~/.dsh/skills` 或 `~/.agents/skills`。
  - 不在用户运行期联网拉取上游或读取 `~/.dsh/egm`。
  - 不修改或 fork DSH 本体；仅消费 `0.3.0-rc.2` 已核验的 `skills.registerProvider` 接口。

## 3. 需求与依赖

| 需求 / 验收 | 关系 | 说明 |
|---|---|---|
| [Issue #992](https://github.com/hrygo/heluo-forge/issues/992) | 直接来源 | 小原 Work 随包交付完整 EGM（9 技能、全新上下文评审、问答门禁适配、桌面扩展单通道） |
| 桌面扩展单一通道 | 交付通道 | 遵循[桌面扩展统一通道实施方案](../../plans/2026-12-13-desktop-extensions-single-lane.md)，经 `DESKTOP_EXTENSIONS` 登记与 `common.build.desktopExtensions` 启用 |

| 依赖 | 类型 | 版本约束 | 缺失时的行为 |
|---|---|---|---|
| `@heluo/forge-enterprise-bundle` | peerDependencies | 源码 `workspace:*`，出包钉为精确底座版本 | `cordis:group` 门控拦截，不加载 `heluo-egm-skills` 行 |
| 宿主 `skills` 服务 | DSH Context 注入 | `0.3.0-rc.2`（`>=0.3.0-rc.2`） | `inject: ['skills']` 不满足时不激活；`apply` 内防御性返回 `undefined` |
| 包内 `upstream/` 快照 | 构建期打包资产 | `heluo-egm-upstream/1` | fail-closed：抛出 `EgmSnapshotError` 拒绝注册，不降级或回落网络 |

## 4. 扩展形态与边界

| 项 | 内容 |
|---|---|
| 形态 | DSH Host bundle（Skill Provider 扩展） |
| 运行位置 | 本机 DSH Host 进程 |
| 目标 DSH 与 SDK | 随仓库根 [.dsh-version](../../../.dsh-version)（无浏览器端 `client.js`；接口于 2026-12-15 在隔离 Host 实测核验） |
| 使用的 seam 或服务 | `ctx.skills.registerProvider`、`ctx.effect`、`forgeEnterpriseBase` 能力门控 |
| 不修改的核心 | 不改 DSH 本体、不改 `@heluo/forge-enterprise-bundle`、`@heluo/forge-plugin-skills-manager` 与桌面安装器核心 |

### 4.1 DSH `0.3.0-rc.2` 真实接口核验结果（2026-12-15 实测）

通过读取本机锁定版本 `/usr/local/bin/dsh`（`0.3.0-rc.2`）内嵌包确认：

1. `@deepseek-ai/dsh-skill/lib/index.js`：
   - `BUNDLED_SKILL_RANK = 600`；同一层内按 `rank` 升序、再按 `providerOrder` 升序、`localOrder` 升序去重。
   - `@deepseek-ai/dsh-skill-filesystem/lib/index.js` 定义层级优先级：`project-dsh = 100`、`project-agents = 200`、`custom = 300`、`user-dsh = 400`、`user-agents = 500`、`bundled = 600`。因此 provider 返回 `rank: 600` 时，用户（`400/500`）与项目（`100/200`）同名技能天然覆盖随包 EGM。
   - `validateCandidate` 校验候选字段：`name`（`/^[a-z0-9]+(?:-[a-z0-9]+)*$/`）、非空 `description`、`invocation: { modelInvocable: boolean, userInvocable: boolean }`、`source`、有限数值 `rank`、`provider`（须与 `provider.name` 一致）、可选 `path`、`resourceBase`、`locator`。
   - `renderResourceHint` 将 `resourceBase: { kind: 'directory', path }` 渲染为 `Base directory for this skill: <path>`，指示模型据此解析相对路径。
2. `@deepseek-ai/dsh-tool-skill/lib/index.js`：
   - 对话目录 `<available_skills>` 与模型 `skill` 工具均通过 `isModelInvocable(skill)` 过滤与拦截；当 `modelInvocable: false` 时，模型调用 `skill` 工具会抛出 `SkillError(..., 'SKILL_NOT_MODEL_INVOCABLE')`。
   - 用户显式 `/name` 手势通过 `isUserInvocable(skill)` 校验并直接注入 `<skill_content>`。

## 5. 接口、配置与构建期取源契约

### 5.1 桌面扩展登记与企业配置边界

- 在 `services/forge-desktop/enterprise-config.mjs` 的 `DESKTOP_EXTENSIONS` 登记：`{ role: 'egm', package: '@heluo/forge-plugin-egm', zoneKey: false }`。
- EGM 双网通用（`zoneKey: false`），不新增任何 `common` 或 `plugin` 配置键、环境变量或密钥，不访问企业内网服务。
- 管理员侧在 `HELUO_RELEASE_CONFIG` 的 `common.build.desktopExtensions` 列表中加入 `egm` 即可随所有桌面目标出包；`stage-desktop-payload.mjs` 对 4 个桌面目标均原样保留 `egm-plugin/`。

### 5.2 构建期上游取源与准入契约

```mermaid
flowchart TD
  Start["员工包构建包含 role=egm"] --> Pin{"同 tag 重跑且 private_build 未升?"}
  Pin -->|"是（读取既有草稿 release manifest）"| UsePin["复用首次记录 commit SHA"]
  Pin -->|"否（新 tag 或 private_build 递增）"| Resolve["请求 GitHub commits/main 取 commit SHA"]
  UsePin --> Download["按不可变 commit SHA 下载 codeload tar.gz"]
  Resolve --> Download
  Download --> Extract["白名单解压：LICENSE / plugin.json / agents / resources / docs / skills"]
  Extract --> Gate{"准入校验通过?"}
  Gate -->|"否"| Abort["阻断构建（不回落旧快照）"]
  Gate -->|"是"| Stamp["写入 upstream/source.json 并合成 TGZ"]
  Stamp --> Verify["verifyBundle 校验 + 写入 employee-manifest.json"]
```

- **解析与下载**：构建 `egm` 扩展时请求 `https://api.github.com/repos/google/elephant-goldfish-model/commits/main` 取 40 位 hex `sha`，再从 `https://codeload.github.com/google/elephant-goldfish-model/tar.gz/<commit>` 下载归档；严禁直接下载可移动分支名归档，严禁在生产代码或配置中写死特定 commit。
- **准入校验（任一项失败即阻断构建，不回落旧快照）**：
  1. 快照内 `LICENSE` 与 `plugin.json` 存在；`plugin.json` 含非空 `version` 且 `license === 'Apache-2.0'`；`LICENSE` 为 Apache License 2.0。
  2. `agents/`、`resources/`、`docs/`、`skills/` 均存在且非空，无符号链接或路径穿越。
  3. `skills/` 下顶层技能目录数严格为 9，且必须包含 `skills/egm/SKILL.md`。
  4. 每个 `SKILL.md` 的 YAML frontmatter 可解析（支持单行键值对及 `>` / `>-` / `|` / `|-` 多行折叠标量，匹配上游 `egm-review` 等文件写法），`name` 匹配目录名且 `description` 非空，若声明 `license` 须为 `Apache-2.0`。
  5. 剥离代码块与反引号代码片段后，每个 `SKILL.md` 中所有本地相对 Markdown 链接目标在快照内真实存在（忽略外链 URL、纯 `#fragment` 与 `${...}` 宿主变量占位路径）。
- **目录命名避开 `vendor/`**：快照置于包根 `upstream/` 而非 `vendor/`，避免触发 `verify-enterprise-bundle.mjs` 对原生二进制目录的 `vendor/CHECKSUMS.json` 校验。
- **溯源清单 `upstream/source.json`（`heluo-egm-upstream/1`）**：记录 `repository`、`ref`（`main`）、`commit`、`version`、`archiveSha256`、`license` 与 `skills` 列表，并同步写入 `employee-manifest.json` 对应扩展行及 `heluo-forge-release-manifest.json`。
- **同 tag 字节可复现**：同 tag 重跑且 `private_build` 未递增时，从草稿 Release 的 `heluo-forge-release-manifest.json` 读取首次记录的 `commit`；配合 `writeBundleTarball` 固定 `mtime` 与路径排序，确保同一 commit 产出逐字节一致的扩展 TGZ。需要同步上游新 commit 时递增 `private_build`（`-corp.N`）重新出包。

### 5.3 包内模块与调用策略

- **唯一有意调用策略偏离**：上游 9 个 `SKILL.md` 均声明 `disable-model-invocation: true`。为支持用户在不记忆技能名的情况下通过自然语言路由进入 EGM，本扩展对官方路由器 `/egm` 设置 `invocation: { userInvocable: true, modelInvocable: true }`；其余 8 个专项技能（`egm-brainstorm`、`egm-draft`、`egm-review`、`egm-resolve`、`egm-review-loop`、`egm-lite`、`egm-bootstrap`、`egm-drift-report`）保持 `{ userInvocable: true, modelInvocable: false }`，保留“由用户显式点名 `/egm-*` 调用”的上游约束。
- **`resourceBase` 与 DSH 适配提示**：每个候选的 `resourceBase` 指向各自 `upstream/skills/<name>` 目录，使正文的 `../../resources/...`、`../../agents/...`、`../../docs/...` 准确解析至包内快照；`get()` 不改写上游正文，仅在原文前附加 DSH 适配提示并给出包内 `docs/dsh-adapter.md` 路径（约定忽略 Codex/Claude 分支、评审使用全新上下文 `subagent` 而非 `subagent_fork`、问答门禁使用 `ask_user_question` 且一问一回合作为唯一工具调用、行统计使用 `awk 'END{print NR}'`）。
- **包导出**：`.`（`src/index.mjs`）、`./snapshot`（`src/snapshot.mjs`）、`./provider`（`src/provider.mjs`）、`./locale/*.json`、`./icon`、`./package.json`。

## 6. 权限、凭据与数据

| 项 | 处理方式 | 生命周期 | 失败时 |
|---|---|---|---|
| 凭据 | 不使用、不声明、不读取任何凭据或密钥 | — | — |
| 用户数据 | 运行时只读包内 `upstream/` 快照，不写 `~/.dsh/skills`、不读 `~/.dsh/egm` | 随扩展启用注册、随停用/卸载经 `ctx.effect` 回收 | 快照校验失败抛 `EgmSnapshotError` |
| 日志 | 构建期打印 `repository`、`ref`、`commit`、`version`、`archiveSha256`；无敏感信息 | 单次构建输出 | 不写任何未脱敏或未知环境路径 |

## 7. 流程与失败模式

1. **装配与停用**：`apply(ctx)` 校验 `ctx.skills.registerProvider` 可用后以 `WeakMap` 按 `ctx` 幂等加载 `upstream/` 快照并注册 `egm` provider，返回挂载于 `ctx.effect` 的卸载函数；停用或卸载扩展时自动注销 provider，9 个技能全部从技能目录消失。
2. **失败模式（fail-closed）**：

| 场景 | 行为 | 用户 / 操作者可见结果 | 是否可重试 |
|---|---|---|---|
| 上游 API / 下载失败 | 抛出 `EGM_UPSTREAM_RESOLVE_FAILED` / `EGM_UPSTREAM_DOWNLOAD_FAILED` | 构建立即中止，不生成半成品 | 网络恢复后重跑 |
| 上游结构、frontmatter、断链或非 Apache-2.0 | 抛出 `EGM_UPSTREAM_VALIDATION_FAILED` | 构建立即中止，不回落旧快照 | 修复上游或准入契约后重跑 |
| 运行时包内快照缺失或损坏 | 抛出 `EgmSnapshotError`（`EGM_SNAPSHOT_MISSING` 等） | 拒绝注册 `egm` provider，技能目录不出现残缺条目 | 升级或重装员工包 |
| 模型直接调用 8 个专项技能之一 | DSH `skill` 工具校验 `modelInvocable: false` | 拒绝并返回 `SKILL_NOT_MODEL_INVOCABLE` | 用户改为 `/egm-<name>` 或 `/egm` 路由 |

## 8. 兼容与可追溯性

- `engines.dsh` 对齐 `.dsh-version`（`>=0.3.0-rc.2`）。
- 保留上游 Apache-2.0 `LICENSE` 与完整版权归属，不在界面文案、详情页或文档中暗示 Google 官方背书。
- 包内提供面向终端用户的中英文详情页（`docs/DETAIL.zh.md`、`docs/DETAIL.md`）及 `locale/zh.json`、`locale/en.json`，遵循 P10 三段式要求，不照搬上游 ChatGPT/Codex 安装指引。

## 9. 测试矩阵

| 层级 | 覆盖范围 | 命令 |
|---|---|---|
| 包内单测 | 快照准入、多行 frontmatter、断链/穿越拦截、provider 策略、适配提示、结构与 P10 守卫 | `node --test packages/forge-plugin-egm/test/*.test.mjs` |
| 取源与出包单测 | 上游解析/下载/校验、同 tag 复现与 `-corp.N` 刷新、员工包构建与四目标暂存 | `node --test tests/egm-upstream.test.mjs tests/build-employee-package.test.mjs tests/stage-desktop-payload.test.mjs` |
| 锁定 DSH 隔离 Host | 干净首启 9 入口、调用策略拒绝、相对资源读取、用户同名覆盖、停用/重启用、升级、无快照 fail-closed | `DSH_HOST_PROBE_REQUIRED=1 node --test tests/forge-egm-host.test.mjs` |
| 全仓门禁 | 文档、仓库边界、依赖闭包、敏感扫描、全部单测 | `pnpm check` |

## 10. 未决事项

| 问题 | 需要谁回答 | 影响 |
|---|---|---|
| 管理员在 `HELUO_RELEASE_CONFIG` 的 `common.build.desktopExtensions` 中正式写入 `egm` | 发布管理员 | 决定下次 `v*` tag 构建产物是否包含 `@heluo/forge-plugin-egm` |
| 上游发布包含 `/egm` 路由器的正式 release 后是否切换 `ref` 到 `releases/latest` | 项目负责人 | 后续构建期取源口径切换（解析与校验逻辑不变） |

## 实现与验证记录

- **本机核验与实测记录（2026-12-15）**：
  - `node --test packages/forge-plugin-egm/test/*.test.mjs tests/plugin-display-metadata.test.mjs`：39/39 通过（覆盖 YAML frontmatter 多行标量、相对链接核验、9 技能 `rank=600` 与路由策略、DSH 适配提示拼接、P10 详情页与 P9 结构守卫）。
  - `node --test tests/egm-upstream.test.mjs`：6/6 通过（覆盖 `commits/main` 解析、不可变 commit 下载、准入校验失败阻断、同 tag 复用首次 commit 与递增 `privateBuild` 重解析）。
  - `node --test tests/env-contract.test.mjs tests/build-employee-package.test.mjs tests/stage-desktop-payload.test.mjs tests/release-manifest.test.mjs`：105/105 通过（覆盖桌面扩展登记、Schema 一致性、员工包 `egm` 产出与同 commit 字节一致、四目标暂存保留 `egm-plugin/`）。
  - **真实上游在线冒烟**：`node scripts/fetch-egm-upstream.mjs` 对 `https://github.com/google/elephant-goldfish-model` 执行真实拉取与准入校验通过（实测 `main` commit `2718d152bacfe5ca7ae0f271b5585017f7709d09`，`plugin.json` 版本 `0.2.0`，归档 SHA-256 `c278714f53b7a7cb071d12cb855191c4416d4745ecbbb7e059e3a0f96171796d`，9 个顶层技能全部通过 frontmatter 与相对链接校验）。
  - **锁定 DSH `0.3.0-rc.2` 隔离 Host 实测**：`DSH_HOST_PROBE_REQUIRED=1 node --test tests/forge-egm-host.test.mjs` 4/4 通过（验证 `runInit` 干净首启挂载 9 个 `/egm*` 入口、仅 `/egm` 允许模型调用、8 专项技能拒绝模型调用并返回 `SKILL_NOT_MODEL_INVOCABLE`、`resourceBase` 相对资源可读、停用/重启用与 `DSH_HOME/skills` 零残留、`DSH_HOME/skills/egm/SKILL.md` 同名覆盖优先、无 EGM 旧版 profile 就地升级，以及无快照包 fail-closed）。
- **未验证环境**：
  - 管理员在 GitHub `release-bundle` 环境 `HELUO_RELEASE_CONFIG` 的 `common.build.desktopExtensions` 加入 `egm` 后触发的真实 `v*` tag `release-bundle` 构建与回执核对。
  - `mac-arm64`、`win-x64`、`linux-x64`、`linux-arm64` 四端桌面安装包的真实首启安装与跨版本升级验收。
