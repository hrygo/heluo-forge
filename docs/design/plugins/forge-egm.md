# Forge EGM 随包技能插件详细设计

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-DESIGN-033 |
| 文档名称 | Forge EGM 随包技能插件详细设计 |
| 版本 | V0.3 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | DSH 平台组（代拟） |
| 负责 | 平台组（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-15 |
| 门禁 | 设计：逐模块设计索引登记；出包：锁定摘要、归档摘要、Apache-2.0 与结构与断链校验通过；上线：四端真实员工包安装升级验收 |
| 模块状态 | 实现与离线验证进行中；真实 `v*` tag 构建与四端实机尚未验收 |

> 本文依据仓库锁定的 DSH `.dsh-version` 对应的发行包接口契约、上游 `google/elephant-goldfish-model` 锁定的只读快照 [egm-upstream.lock.json](../../contracts/egm-upstream.lock.json)，以及 issue #992 的验收范围。接口结论以锁定源码的静态读取为准；隔离 Host 探针是单独列明的本机证据；不声称四端实机或生产已验证。
>
> 关联文档：[总体架构](../../architecture/platform-architecture.md)、[需求基线](../../requirements/requirements-baseline.md)、[逐模块设计索引](../README.md)、[DSH 插件高阶规范](../../engineering/dsh-plugin-conventions.md)、[桌面扩展统一通道实施方案](../../plans/2026-12-13-desktop-extensions-single-lane.md)、[Issue #992](https://github.com/hrygo/heluo-forge/issues/992)。

## 1. 问题、依据与结论

小原 Work 已经通过桌面扩展单一通道交付 Forge 扩展。用户希望直接使用 EGM（Elephant-Goldfish Model）的完整方法：`/egm` 路由器与 8 个专项技能的正文、agents、resources 和 harness 文档。如果要求每位用户自行克隆上游、逐台安装 skill，就无法保证版本一致、升级可控和停用可回收。

本设计随小原 Work 员工包交付一个 Skill Provider 扩展 `@heluo/forge-plugin-egm`。构建期按仓库审查通过的 lock 下载不可变 commit 归档，校验摘要并裁剪为专属快照；运行时通过 DSH `skills.registerProvider('egm')` 注册 9 个技能和各自的 `resourceBase`，不修改 DSH 本体，不向仓库提交上游源码，也不写 `~/.dsh/skills`。设计还明确：路由器 `egm` 是唯一允许模型自动加载的入口，用户可以用自然语言触发 EGM；小原 Work 中用户只发 `/egm` 或自然语言请求 EGM，没有指定流程时默认使用 `egm-lite`，不因任务看起来较重而擅自升级流程；8 个专项维持上游“仅用户显式调用”约束。

## 2. 目标用户、场景与验收指标

### 2.1 目标用户与场景

- 小原 Work 新装或跨版本升级的桌面用户：不执行命令行、不克隆仓库、不手工安装 skill，就能在会话中使用 EGM。
- 已明确点名某个 `/egm-*` 的专家用户：直接进入对应专项流程并覆盖同名用户/项目 skill。
- 只需轻量设计与检查的用户：输入 `/egm` 且未指定流程时默认进入 `egm-lite`，而不是隐含走高成本多阶段评审。
- 管理员：通过 lock 的审查 diff、构建回执和安装记录追溯一份员工包具体包含哪个上游 commit 与归档摘要。

### 2.2 验收指标（完成判据）

1. **可用 9 技能**：构建产物的 `upstream/skills` 恰有 9 个顶层技能且包含 `egm` 路由器；运行时目录是这 9 个技能，`/egm` 和 `/egm-*` 均可用户调用，三个相对资源类路径（`../../resources`、`../../agents`、`../../docs`）按各自 `resourceBase` 可读。
2. **取源可复现且可追溯**：只有仓库 lock 中 40 位 hex commit、版本与归档 SHA-256 一致时才能出包；同一 lock 与同一构建输入产生相同快照字节。清单记录 repository/ref/commit/version/archiveSha256/license/skills，并逐项被发布草稿核对。
3. **不可用就失败**：缺 lock、无效 lock、下载失败、摘要不一致、tar 条目越界或重复、9 技能/结构与 frontmatter 不符合、本地相对链接断链、非 Apache-2.0，均在构建或加载阶段 fail-closed；不会回落网络或旧快照。
4. **交付与回滚一致**：首次随底座升级携带 egm 时，安装后核验使用更新后的扩展集合；核验或后续步骤失败必须清掉新增 egm 并恢复原选择与证据。同版重出且交付清单已移除 egm 时，它从 bundles 与 dependencies 退役。
5. **CI 与文档一致**：EGM 包、其 host 探针输入变更会触发受保护的 Host probe；文档、类型与结构检查不含过时的 live-main/pin 说法或错误字段名。

### 2.3 非目标

- 不通过 Nacos 企业技能库或 `@heluo/forge-plugin-skills-manager` 逐项下载安装 EGM。
- 不在用户运行期联网拉取上游、不读取 `~/.dsh/egm`、不复制到用户 `~/.dsh/skills` 或 `~/.agents/skills`。
- 不修改或 fork DSH 本体，不更改企业底座或技能管理器本体。
- 不把上游内容当作经过安全审计的受信代码；边界见 §6。

## 3. 现状缺口与候选方案

| 缺口 | 候选 | 取舍 |
|---|---|---|
| 建一次还是各机器各装 | 用户手工克隆 / npm 安装上游 | 不选。版本漂移、无法保证升级与停用，且要求命令行。 |
| 构建期追 `main` 最新 commit | GitHub commits API 解析移动 `main`，或 tag 现解析 | 不选。同输入可能不同字节，重跑与审计不稳定，且有 API 限流和 TOCTOU；上游 tag 也不保证复用的摘要。 |
| 固定上游内容 | 把上游源码副本加进仓库 / git submodule | 不选。许可证验证、升级与发布体积责任并入仓库；当前只需有摘要的快照。 |
| 固定上游内容 | **仓库内 lock 固定 commit + 版本 + 归档 SHA-256，构建期从 codeload 按 commit 下载后白名单裁剪并校验** | 选择。审查 lock 的 diff 就是审查一次上游版本变更；无需生产代码写死 commit 或请求移动分支，重跑可复现。 |
| 技能如何装配 | 写入用户 skill 目录 | 不选。用户目录残留、覆盖个人技能与升级清理困难。 |
| 技能如何装配 | **`ctx.skills.registerProvider('egm')` 只读包内快照，rank 600** | 选择。同名的项目与用户 skill 优先覆盖；扩展停用即撤销 provider。 |
| 上游其余 harness 指令 | 原样照抄 Codex/Claude 分支 | 不选。部分工具名、相对路径和提问形状不符合 DSH。 |
| 上游其余 harness 指令 | **正文 verbatim + DSH 适配提示 + router-only 默认流程提示** | 选择。不维护上游正文 fork，只给明确的 DSH 映射与默认值。 |
| `/egm` 默认流程 | 根据任务大小自动选 `review` 等较复杂流程 | 不选。不可预测且会把简单诉求升级成高成本流程。 |
| `/egm` 默认流程 | **仅在用户未指定且无活动流程/显式 action 时默认 `egm-lite`** | 选择。显式名称、活动流程与 action argument 优先；任务外观不是升级依据。 |
| `/egm` 模型自动加载 | **仅路由器 `modelInvocable: true`，8 个专项保持 `false`** | 选择。自然语言可以经模型工具加载路由器；专项保持上游 `disable-model-invocation: true`，不被模型猜测自动调用。 |

## 4. 架构、接口与扩展边界

| 项 | 内容 |
|---|---|
| 形态 | DSH Host bundle（Skill Provider 扩展） |
| 运行位置 | 本机 DSH Host 进程 |
| 目标 DSH 与 SDK | 仓库根 [.dsh-version](../../../.dsh-version) 锁定的发行版本及同版本声明的 `skills` 服务接口 |
| 使用的 seam 或服务 | `ctx.skills.registerProvider`、`ctx.effect`、`forgeEnterpriseBase` 能力门控 |
| 不修改的核心 | DSH 本体、`@heluo/forge-enterprise-bundle`、`@heluo/forge-plugin-skills-manager`、桌面安装器装配边界均不复制或 patch |

### 4.1 DSH `0.3.0-rc.2` 接口核验（源码静态读取）

从锁定版本的 DSH 发行包读取 `@deepseek-ai/dsh-skill/lib/index.js`、`@deepseek-ai/dsh-skill-filesystem/lib/index.js` 与 `@deepseek-ai/dsh-tool-skill/lib/index.js`：

- `BUNDLED_SKILL_RANK = 600`。文件系统层按 `project-dsh=100`、`project-agents=200`、`custom=300`、`user-dsh=400`、`user-agents=500`、`bundled=600` 排序并去重；provider 返回 `rank: 600` 时项目与用户的同名技能天然优先。
- `validateCandidate` 校验 `name`（kebab-case）、非空 `description`、`invocation: { modelInvocable: boolean, userInvocable: boolean }`、`source`、有限数值 `rank`、与 provider 一致的 `provider`、可选 `path`、`resourceBase`、`locator`。
- `renderResourceHint` 将 `resourceBase: { kind: 'directory', path }` 渲染为 `Base directory for this skill: <path>`；上游相对路径据此解析。
- `<available_skills>` 目录与模型 `skill` 工具都通过 `isModelInvocable` 过滤与拦截；`modelInvocable: false` 时模型调用返回 `SkillError` 码 `SKILL_NOT_MODEL_INVOCABLE`。用户显式 `/name` 由 `isUserInvocable` 校验并直接注入 `<skill_content>`。

### 4.2 包内模块与调用策略

- `src/snapshot.mjs`：fail-closed 校验并加载快照；解析单行与 `>`/`|-` 等 frontmatter 标量，验证 9 个顶层技能、必含路由器、许可、无符号链接、9 个技能正文中的相对 Markdown 链接，以及 source 与 plugin/skill 的交叉一致。
- `src/provider.mjs`：注册 provider `egm`，为每个技能生成候选；`get()` 在正文前插入 DSH 适配提示并保留上游正文原文。仅在 `egm` 路由器候选上另插 `XiaoYuan Work default route` 提示。
- **调用策略**：路由器 `egm` 为 `{ userInvocable: true, modelInvocable: true }`，允许模型在自然语言请求时通过 `skill` 工具加载；8 个专项为 `{ userInvocable: true, modelInvocable: false }`，维持上游 `disable-model-invocation: true`，只接受用户显式 `/egm-*`。模型自动调用只有路由器一个入口，其他 8 个模型工具调用仍由 DSH 拒绝 `SKILL_NOT_MODEL_INVOCABLE`。
- **router-only 默认提示**：当用户以自然语言请求 EGM 或输入 `/egm` 且未点名专项流程、没有显式 action argument、没有活动工作流时，读本 skill 基目录下的 `../egm-lite/SKILL.md` 并按 `egm-lite` 进行；显式名称、活动流程的下一触发和 action argument 优先，任务大小本身不是升级依据。该提示只插入路由器内容，不修改上游正文。
- **DSH 适配提示**：指出忽略 Codex/Claude 前置分支；按该技能的 `Base directory` 解析相对资源；Goldfish 评审用全新上下文 `subagent`（不能用共享上下文的 `subagent_fork`）；单选用 `ask_user_question` 的字段是 `multi_select: false`，每轮只问一个问题且该调用是该轮唯一工具调用。提示并与 `docs/dsh-adapter.md` 保持同源审查。
- 包导出：`.` → `src/index.mjs`，`./snapshot`，`./provider`，`./locale/*.json`，`./icon`，`./package.json`。`cordis.patch.yml` 以 `heluo-egm-gate` 的 `cordis:group` 与 `heluo-egm-skills` 子行引用该包，并依赖 `forgeEnterpriseBase` 与底座版本。

## 5. 构建期取源、运行时流程与数据

### 5.1 桌面扩展登记

- `services/forge-desktop/enterprise-config.mjs` 的 `DESKTOP_EXTENSIONS` 登记 `{ role: 'egm', package: '@heluo/forge-plugin-egm', zoneKey: false }`；双网通用，不新增配置键、密钥或内网调用。
- 管理员在 `HELUO_RELEASE_CONFIG` 的 `common.build.desktopExtensions` 加入 `egm` 后，员工包对该角色构建一次并随四个桌面目标交付。构建脚本与安装器只共用现有员工包/桌面通道。

### 5.2 仓库 lock 与下载准入

- 唯一取源头是 [egm-upstream.lock.json](../../contracts/egm-upstream.lock.json)（schema `heluo-egm-upstream-lock/1`）：固定 `repository=google/elephant-goldfish-model`、`ref=main`、40 位 hex `commit`、`version` 与 64 位 hex `archiveSha256`，许可为 `Apache-2.0`。解析拒绝缺字段、未知字段、空白版本或格式不对的值。lock 的修改必须与上游审计一起评审。
- 构建先读 lock，再向 `https://codeload.github.com/google/elephant-goldfish-model/tar.gz/<commit>` 下载；不接受分支名或外部传入的“解析结果”。请求有 30 秒超时，最多 3 次尝试（429/5xx 或网络错误才指数退避重试），每次返回字节都计算 SHA-256 并与 lock 的 `archiveSha256` 比较；版本必须与 lock 的 `version` 一致。`GH_TOKEN` 仅作现有工作流凭据传递，不产生新配置键。
- 解压只接受白名单路径：`LICENSE`、`plugin.json`、`skills/`、`agents/`、`resources/`，`docs/` 只留 `docs/claude.md`、`docs/codex.md`、`docs/harnesses.md`。排除测试目录、`*.test.*`、`TEST.md`、`test_scenarios.yaml`、`resources/README.md` 与隐藏/依赖目录。目录越界、绝对路径、反斜杠、重复路径、符号/硬链接和非普通文件都拒绝。
- tar 解析使用一个受检实现：处理 PAX 扩展头时若其 `size` 与 header 的 size 不同，直接按归档无效拒绝，绝不把 PAX 声称的过短长度当成正文截断依据；同时校验 body 与 padding 不越过 tar 末尾。压缩大小 ≤32 MiB、解压后 ≤128 MiB、单文件 ≤32 MiB，超过即拒绝。
- 解压到临时目录后先无 source 地校验一次，生成 `upstream/source.json`（`heluo-egm-upstream/1`，含 `repository/ref/commit/version/archiveSha256/license/skills`），再带 source 校验一次后才原子 rename 到目标并写入员工包 TGZ。任何失败都中止，不 strip 旧快照。
- 运行时校验 source：`repository`、`ref`（必须是 `main`）、`commit` 格式、`version`、`archiveSha256`、`license` 合法；`version` 必须等于 `plugin.json` 的 version，`skills` 必须无重名且与实际加载的 9 个技能名集合完全相同。

```mermaid
flowchart TD
  Lock["仓库 lock：commit / version / archiveSha256"] --> Download["按 commit 下载 codeload tar.gz（超时 + 有限重试）"]
  Download --> Digest{"SHA-256 与 lock 一致?"}
  Digest -->|否| Abort["阻断：EGM_UPSTREAM_*_FAILED"]
  Digest -->|是| Extract["白名单解压：目录边界、条目类型、PAX 大小、限额"]
  Extract --> Validate["9 技能 / frontmatter / 许可 / 本地链接 / source 交叉校验"]
  Validate -->|失败| Abort
  Validate -->|通过| Stamp["upstream/source.json + 原子写入"]
  Stamp --> Package["员工包 TGZ + employee-manifest 的 upstream 行"]
```

### 5.3 运行时装配与流程

1. `apply(ctx)` 在确有 `ctx.skills.registerProvider` 时调用并检查；同一 `ctx` 用 `WeakMap` 幂等注册 provider。注册的清理函数返回给 `ctx.effect`，扩展停用/卸载时 9 个技能全部从目录消失。
2. 用户自然语言请求 EGM，或显式 `/egm`：模型通过 `skill` 工具自动加载路由器，或由用户斜杠入口直接加载；`get()` 收到 `egm` 候选，正文前依次是 DSH 运行时适配提示、通用注释和 `XiaoYuan Work default route` 提示；模型据此在未指定时读 `egm-lite` SKILL.md 并遵循。用户显式给出 `/egm-review`、action argument 或已有活动工作流时按该流程继续。
3. 用户显式 `/egm-lite` 等专项：直接加载对应技能，其 content 不含 router-only 默认提示；这些专项的 `modelInvocable` 为 `false`，不接受模型自动加载。
4. 上游 9 个技能的普通相对链接使用各自 `resourceBase`；DSH 不支持的 Codex/Claude 前提被忽略，Goldfish 评审在真正的新上下文 `subagent` 中发起，不能退回 `subagent_fork`。

### 5.4 数据、凭据与可观测性

- 运行时只读包内 `upstream/`，不写 `~/.dsh/skills` 或 `~/.dsh/egm`，不声明、不读取凭据。构建期仅使用仓库工作流既有 GitHub 读凭据下载公开归档，不新增配置键或秘密文件。
- 构建日志/回执记录 repository、ref、commit、version、archiveSha256 与 skillCount；`employee-manifest.json` 的 EGM 行带相同 upstream 溯源；运行时错误用 `EgmSnapshotError` 的 `code`（如 `SNAPSHOT_MISSING`、`SNAPSHOT_INVALID`、`SOURCE_INVALID`、`BROKEN_LINK`）定位。
- 无遥测、无上传、无用户数据采集。

## 6. 信任边界、风险与缓解

**受信输入**：lock 指向的 commit/摘要和 Codeload 返回的归档字节。lock 是仓库审查过的源码变更，哈希确认证明字节就是该 commit 的发布归档，不代表内容已经过安全审阅。

**随包文本是被模型读取的指令来源**：上游 `SKILL.md`、agents、resources 与 docs 是来自第三方开源仓库的受信编辑来源；结构校验（路径白名单、链接存在、大小、frontmatter）不是内容安全审计，也不能阻止文本中的提示或工具建议。扩展交付时等同引入一个会提供模型指令的受信第三方依赖；需要像代码依赖一样审查 lock 更新及其上游差异。DSH 对工具调用的现有权限边界不因 EGM 被绕过。

**风险与缓解**：

| 风险 | 缓解 | 残余 |
|---|---|---|
| 取到移动分支或中间人替换归档 | lock 固定 commit、SHA-256 比对；只从 codeload 按 commit 下载；拒绝版本漂移 | 信任 GitHub/codeload 与构建环境；lock 审查不周仍可能引入上游内容 |
| 上游夹具/设计记录进入技能指令面 | 白名单缩小到运行时所需目录，排除 tests、TEST.md、test_scenarios.yaml、resources/README.md、大多数 docs | agents/resources 内部尚未逐篇语义审计 |
| 恶意 tar 的大小/链接/路径导致截断或越界 | PAX size=header size 强校验；body 与 padding 边界；白名单相对路径；拒链接与重复路径；尺寸限额 | 大 archive gunzip 的内存占用按 128 MiB 上限封闭；不是 fuzz 证明 |
| 上游变更让好用的默认流程变重 | router-only 默认提示明确 `egm-lite` 优先且只改提示；规则测试覆盖路由题 | 模型仍可能不遵守提示；可用用户显式流程纠正 |
| 首次携带 EGM 的升级或配置移除留下半态 | `installFoundation` 把 extensionWrites 纳入事务；失败 remove 新增 EGM 并恢复原清单/证据；安装后核验包含 EGM gate；同版重出由完整交付清单退役 | 真实目标机仍需验收 |
| 自动模型调用绕过用户意图 | 只开放路由器自动加载，8 个专项仍为 `modelInvocable:false`，且未指定流程时默认轻量 `egm-lite` | 模型仍可能对一般任务误加载路由器；用户可用显式流程纠正 |

## 7. 失败模式与可重试性

| 场景 | 行为/错误码 | 可见结果 | 可重试 |
|---|---|---|---|
| lock 缺失、字段缺失/多余或格式坏 | `EGM_UPSTREAM_LOCK_INVALID`（构建包装为 `EGM_UPSTREAM_FAILED`） | 不下载、不出包，指出 lock 字段 | 修正 lock 后重跑 |
| 归档下载失败 | `EGM_UPSTREAM_DOWNLOAD_FAILED` | 3 次有限重试后构建立即中止 | 网络/上游恢复后重跑 |
| 归档摘要不符、PAX 大小非法、路径穿越、重复条目 | `EGM_UPSTREAM_ARCHIVE_INVALID` | 不出半成品，不回落旧快照 | 修正 lock 或上游后重跑；不能靠重试绕过 |
| 版本不符、技能数/ router/ frontmatter/许可/本地链接/source 交叉校验失败 | `EGM_UPSTREAM_VALIDATION_FAILED` | 构建立即失败 | 修正输入或上游后重跑 |
| 运行时包内快照缺/损坏或 source 不一致 | `EgmSnapshotError`，`SNAPSHOT_MISSING`、`SOURCE_INVALID` 等 | `apply` 拒绝注册 `egm` provider；目录不出现残缺条目 | 升级/重装正确员工包 |
| 模型直接 `skill` 调用 EGM 技能 | DSH `SkillError: SKILL_NOT_MODEL_INVOCABLE` | 拒绝，技能不出现在自动可用目录 | 用户改 `/egm` 或 `/egm-*` |
| 安装后 EGM 门禁不在有效配置 | `VERIFY_FAILED` | 触发升级回滚，清掉新增 EGM；不发布回执 | 修正有效配置/交付后 `--maintenance` 重跑 |
| 同版重出从清单移除 egm | 退役其 bundles 与 dependency 条目 | 下次有效配置不要求 EGM gate | 不适用（状态推进） |

## 8. 打包、升级、回滚与兼容

- `engines.dsh` 对齐 `.dsh-version` 的 `>=0.3.0-rc.2`；员工包桌面前置安装器为同一批构建。保留上游 Apache-2.0 LICENSE 与版权，在用户详情页不暗示 Google 官方背书；中英文详情页和 locale 遵循 P10 三段式。
- 扩展以 `extensionWrites` 进入 `installFoundation` 同一个受管组合 add。升级失败抛出前：对原先不存在的 EGM 用 `plugin remove` 删除，核对目录不存在、原选择/依赖与旧回执恢复、读回的有效配置与入口一致；整个失败标 `rollback.status = restored` 或 `unconfirmed`，不能把无法确认写成成功。
- **首次携带 EGM 的升级**：`standalone` 在扩展装入后加入本次交付的扩展包名，所以安装后 `verify` 既检查旧底座门禁也会用 EGM 的 `heluo-egm-gate/heluo-egm-skills` 检查实际 dump；**仅新增扩展、底座同版无需写入**也走 `installFoundation`，不是绕过回滚的 fast path。
- **配置移除退役**：桌面端发起安装时传完整 `extensions` 数组并 `retireUnmatchedExtensions:true`；所选旧 standalone 未出现在本次 incoming 中即从 `dsh.profile.bundles` 与 dependencies 删条目（不再用旧 peer 恰好还匹配来保留），所以同一 tag / 同版本 `private_build` 重出签少 EGM 也能正确退役。未启用此选项的普通安装仍仅对版本不匹配的旧扩展报 `EXTENSION_VERSION_MISMATCH`，不自动停用。
- **报告与输入**：`privateBuild` 不写入 release manifest 或 summary，版本仍由 tag 导出；工作流不含 `egm-pin` 或上游 commit 输入，取源以仓库 lock 为唯一真相。
- **构建期依赖**：`node scripts/fetch-egm-upstream.mjs --output <dir> --json` 是唯一取源 CLI（默认读 lock）；`scripts/build-employee-package.mjs` 的 egm 角色自动使用它。失败不生成包，既有员工包的其他角色不受影响。

## 9. 验证矩阵与可复跑证据

| 层级 | 覆盖范围 | 入口 |
|---|---|---|
| 包内单测 | 快照准入、多行 frontmatter、断链/穿越、source 交叉校验、provider 策略、router-only 默认提示、`multi_select` 文案、结构与 P10 守卫 | `node --test packages/forge-plugin-egm/test/*.test.mjs` |
| lock 与取源单测 | lock 正反例、commit 校验、下载超时/有限重试、归档 digest/version、白名单、PAX 溢出与截断、CLI 参数 | `node --test tests/egm-upstream.test.mjs` |
| 员工包与升级 | 桌面登记、EGM 产出、四目标保留、首次携带 egm 的升级核验失败回滚、同版重出退役、扩展-only 路径、发布清单 upstream 对照 | `node --test tests/build-employee-package.test.mjs tests/init-enterprise-plugin.test.mjs tests/release-manifest.test.mjs tests/verify-draft-release.test.mjs` |
| Host probe 路由 | check.yml 把 `tests/forge-egm-host.test.mjs` 纳入 `run_dsh_host_probe`；classifier 把 EGM 包及 fixture 列为 host inputs | `node --test tests/ci-classify-changes.test.mjs tests/ci-workflow-conditions.test.mjs` |
| 锁定 DSH 隔离 Host | 干净首启 9 入口、显式调用策略、相对资源、用户同名覆盖、停用/重启用零残留、旧 profile 升级、无快照 fail-closed | `DSH_HOST_PROBE_REQUIRED=1 node --test tests/forge-egm-host.test.mjs` |
| 全仓门禁 | 文档、仓库边界、依赖闭包、敏感扫描、全部单测 | `pnpm check` |

实机与真实发布未验：管理员在 release-bundle 环境 `HELUO_RELEASE_CONFIG` 的 `common.build.desktopExtensions` 启用 egm 后的真实 `v*` tag 构建/回执；`mac-arm64`、`win-x64`、`linux-x64`、`linux-arm64` 四端真机首启与跨版本升级验收。

## 10. 未决事项与最迟处理门禁

| 问题 | 需要谁 | 影响 | 最迟处理（门禁） |
|---|---|---|---|
| 在 `HELUO_RELEASE_CONFIG` 的 `common.build.desktopExtensions` 正式启用 egm | 发布管理员 | 下一次 `v*` tag 产物是否含 EGM 包 | 下一次发布 tag 构建前 |
| 四端真实员工包首启/跨版本升级/停用 — 尤其升级失败回滚与同版退役 | 发布验收负责人 | 能否宣称已上线可用 | 正式上线验收前；离线通过不等于实机通过 |
| 是否把 8 个专项也开启 `modelInvocable` | 项目负责人 | 自动误触发的边界与成本 | 提出扩大自动入口前评审；当前仅路由器 `true` |
| 上游升级后重新确认快照白名单、链接、许可和 lock 摘要 | 维护者（lock 代码负责人） | 下次上游更新 | 每次修改 egm lock 的 PR 合入前 |

## 实现与验证记录

离线证据以命令退出状态与测试计数为准，覆盖范围见 [逐模块设计索引 §2.2](../README.md#22-实现与验证入口)：

- 锁定 DSH 的隔离 Host 探针：`tests/forge-egm-host.test.mjs` 4/4 通过，覆盖路由器模型自动调用、8 个专项模型调用被拒绝、自然语言默认提示、资源读取、用户同名覆盖、停用/重启用及同版就地升级。
- 安装器全量在本机仍有 1 个与本设计无关的既有 CLI 租约清理失败（`首启取 CLI 租约时回收进程号已被复用的残留锁`，实际 `.lock` 文件仍存在），须由 CI/目标环境复核，不能写成全量通过。
- lock 锁定 commit `2718d152...d09`、version 0.2.0、归档摘要 `c278714f...71796d`（2026-12-15 真实 codeload 下载校验记录）；四端实机安装与升级尚未验收。
