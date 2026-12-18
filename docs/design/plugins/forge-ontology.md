# 项目本体与团队经验层插件详细设计（forge-ontology）

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-DESIGN-034 |
| 文档名称 | 项目本体与团队经验层插件详细设计 |
| 版本 | V0.5 |
| 文档状态 | 评审稿 |
| 代码基线 | `.dsh-version`：`0.3.0-rc.2` |
| 密级 | — |
| 编制 | 平台组（代拟） |
| 负责 | 平台组 |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-18 |
| 门禁 | 方案签批；范围基线同步；Phase 1 单元测试与 Phase 2 `n >= 40` 离线评测及设置页冒烟达标 |
| 模块状态 | 规划（V0.5 签批通过前不建包） |

> 编制依据（核验日期：2026-12-18）：基于 [总体架构设计](../../architecture/platform-architecture.md)（`CORP-DSH-ARCH-001` V4.1.2）、[需求与场景基线](../../requirements/requirements-baseline.md)（`CORP-DSH-REQ-001` V4.0.3）、[员工个人记忆插件详细设计](forge-hindsight.md)（`CORP-DSH-DESIGN-026` V0.6，模块状态 `规划`），并结合当前代码基线 `.dsh-version` `0.3.0-rc.2`、`tests/plugin-patch-layers.test.mjs`、`packages/forge-plugin-skills-manager` 与 `services/forge-desktop/enterprise-config.mjs` 的只读静态核对结果起草，同时吸收 2025–2026 行业实践（`AGENTS.md` + `globs` 路径规则 + Skill 三层分工、确定性上下文注入、防误演化干净会话回归与只读目录索引）。相对通用模板 `docs/templates/_template.md`，按插件落地需要新增 §5.3（配置/错误码/生命周期与轻量 UI 契约）与 §8.2（离线对照评测）。**未核验**：本包尚未创建，Phase 1 单元测试、Phase 2 `n >= 40` 离线评测、设置页真机挂载及 Windows x64 / 银河麒麟 aarch64 / macOS arm64 三端离线冒烟均未实测。
>
> 关联文档：[总体架构设计](../../architecture/platform-architecture.md) · [需求与场景基线](../../requirements/requirements-baseline.md) · [员工个人记忆插件详细设计](forge-hindsight.md) · [技能管理插件详细设计](forge-skills-manager.md) · [DOP 工作台详细设计](forge-devops-workbench.md) · [EGM 随包技能插件详细设计](forge-egm.md) · [策略与审计详细设计](forge-policy.md) · [TeamFlow 团队约定](../../teamflow/memory.md) · [仓库根 AGENTS.md](../../../AGENTS.md)

## 1. 结论

`@heluo/forge-plugin-ontology` 是小原 Work（Heluo Forge）的**项目级本体与团队经验层**独立可选桌面扩展插件（兼容 Windows x64 / 银河麒麟 aarch64 / macOS arm64，纯离线运行），用于解决 Coding Agent“跨会话反复重新理解项目、反复踩同一类业务语义与跨仓契约坑”的问题。先以 `heluo-forge` 自身作为 0 号试点仓验证收益，再推广服务企业内任意业务研发项目仓库。

### 1.1 仓库上下文三层分工与双轨零耦合

对齐 2026 行业三层上下文工程标准，本方案确立仓库内三层清晰边界，并与个人长期记忆插件 `forge-hindsight`（`CORP-DSH-DESIGN-026`，当前状态 `规划`，V0.5 零运行时依赖）彻底解耦：

| 层次 | 载体 | 职责定位（形容词 / 名词 / 动词） | 消费方与演进方式 |
|---|---|---|---|
| **Layer A：全局环境上下文** | 仓库根 `AGENTS.md` | **全局常驻约定**（仓库结构、构建命令、顶层铁律） | 所有 Coding Agent（小原 Work / Cursor / Claude Code / Codex）原生直读，保持精简不膨胀 |
| **Layer B：项目本体与经验层** | `.heluo/ontology/`（本插件）+ 自动生成只读 `.heluo/ontology/INDEX.md` | **路径作用域 + 语义本体与历史反例**（带 `globs[]`、版本前提、不适用边界、易混淆辨析与证据锚点） | 本插件通过 `globs[]` 确定性命中与渐进披露；只读 `INDEX.md` 供人类与未装插件的第三方 Agent 直接浏览，消除“AI 专属黑盒” |
| **Layer C：可调用流程技能** | `skills/ontology-workflow/SKILL.md` 及 `forge-plugin-skills-manager` | **可调用工作流动词**（如何改前查本体、如何返工提提案、如何评审交付） | 按任务意图触发，不把具体业务概念塞进 Skill |
| **个人记忆轨（解耦）** | `forge-hindsight`（`规划`） | 按 `IAM sub` 隔离、一人一 bank、跨项目私有情景记忆 | V0.5 与本插件零运行时耦合 |

### 1.2 核心技术路线（V0.5 锁定）

1. **纯 JS 内存索引**：零外部图数据库、零磁盘 SQLite/FTS5、零现场编译（ADR-12/38）。启动或工作区切换时直接从 `.heluo/ontology/` YAML（严格 1 卡 1 文件，`<id>.yaml`）在 `< 500 ms` 内重建纯 JS 内存索引（CJK bigram + 空白分词 + POSIX `globs[]` 路径匹配），三端行为一致。
2. **两工具 LLM 接口 + `globs[]` 确定性命中 + 随包 Skill**：向 Agent 暴露只读检索工具 `ontology_query`（`search`/`by_path` 绑定 `summary` 视图，`get` 绑定 `detail` 视图）和受控提案工具 `ontology_propose`。通过 `globs[]` 路径作用域匹配与随包 Skill（`skills/ontology-workflow/SKILL.md`），在修改匹配文件前确定性浮现相关概念卡与反例，避免 Agent“盲启动”遗忘查本体。
3. **不侵入 `heluo-policy` + 宿主设置页轻量融合**：遵循 `tests/plugin-patch-layers.test.mjs` 的 6 动作锁死契约（ADR-27/28/29），本地写提案**不登记** `heluo-policy` 动作，改由宿主 `userQuestions` 确认卡片（120s 超时、Fail-Closed、确定性拒绝子代理写操作）+ 路径/敏感信息硬拦截门禁控制，先落盘至 gitignored 本地收件箱（`$DSH_HOME/cache/ontology/inbox/<repo-hash>/<proposal_id>-<card_id>.yaml`）；Phase 1 通过非 LLM CLI（`promote.mjs`，同步刷新只读 `INDEX.md`）提升至 `.heluo/ontology/`，Phase 2 沿用 `skills-manager` 同款 `settings.section` 槽位在小原 Work 设置页提供**工作区信任一键开关 + 收件箱一键 Promote/Discard + 只读健康概览**。

### 1.3 术语与治理编码速查

| 编码 / 术语 | 含义与本方案对应约束 |
|---|---|
| `DSH` / `IAM sub` | 小原 Work 桌面宿主 / 企业统一身份主体标识 |
| `EKB` / `RDP` / `RSI` | 企业知识库 / 需求研发平台 / 受控自我改进 |
| `P1 / P3 / P6 / P7` | 总体架构原则：P1 不改宿主核心、P3 插件边界清晰、P6 故障安全（Fail-Closed）、P7 最小权限 |
| `C1–C4` | 合规边界：C1 数据不出机构边界、C2 身份与作用域隔离、C3 审计不留存正文、C4 离线自包含运行 |
| `N1` | 非目标约束：不建中心化多租户图服务 |
| `ADR-12 / 38 / 39 / 40` | 三端零现场编译离线打包、静态依赖交付与桌面扩展登记规范 |
| `ADR-27 / 28 / 29` | 唯一共享 `heluo-policy` 6 动作目录与审计边界（本插件不新增动作） |
| `ADR-34` | 插件对 `@heluo/forge-enterprise-bundle` 单向依赖 |

## 2. 目标与非目标

### 2.1 目标

- **可量化降低高频语义误判**：以结构化概念卡与经验卡显式沉淀业务语义、易混淆对象、不适用条件与不变量，在 `n >= 40`（语料 ≥50 张含跨域干扰卡）离线评测集上达到 Recall@5 ≥ 0.85、拒答精确率 ≥ 0.90 且防误演化污染通过率 100%（§8.2）。
- **路径作用域确定性披露**：会话启动不注入全量本体；通过 `globs[]` + `code_mappings[].path` 实现修改前按路径确定性命中 `summary` 视图（≤1500 tokens，上限 10 条，必含 `version_scope`、`status`、`content_sha`），按需通过 `get` 展开 `detail` 视图（≤3000 tokens，上限 5 条）。
- **人机共读与防黑盒化**：每次 `promote.mjs` 写入 `.heluo/ontology/` 时确定性生成只读 `.heluo/ontology/INDEX.md`（按域分组目录表），让人类开发者和第三方工具无需安装插件即可浏览索引。
- **轻量可验证新鲜度与确定性下沉**：通过静态安全正则校验器保护的声明式 `verify_entry` 按需惰性核验代码锚点新鲜度（`fresh | stale | unknown`），并通过 `promotion_candidate: true`（`incidents.length >= 2 || promote_to_check === true`）确定性驱动高频不变量下沉为单测或检查清单。
- **三端离线自包含与 C1–C4 合规**：零常驻后台守护进程，零外网依赖，兼容 Windows x64、银河麒麟 aarch64 与 macOS arm64，满足 C1–C4 合规要求。

### 2.2 非目标与远期延后项（Non-Goals / Deferred Post-V0.5）

以下能力明确不纳入 V0.5 规范正文与实施范围，待单仓试点达标后再单独立项评审：
- **不替代 `AGENTS.md`、`forge-hindsight` 或 `EKB`/`RDP`**：`AGENTS.md` 继续承载仓库顶层常驻约定；`forge-hindsight` 承载个人私有记忆；外部需求/文档仅通过 `source_refs` 引用。
- **不做重型图谱编辑器或独立侧边栏应用**：Phase 2 仅通过 `settings.section` 提供极简管理分区（信任开关、收件箱 Promote/Discard、健康概览），不引入独立卡片编辑器或图谱可视化画布。
- **不引入磁盘 SQLite / FTS5 / Neo4j / 中心化多租户服务（N1）**：500 卡规模下不引入磁盘数据库、WAL 锁或 `fallback_yaml` 双引擎。
- **不自研 Layer 1 多语言 AST 提取器与源码文件 `blob_sha` 巡检**：避免离线解析器维护债务与格式化导致的过期风暴（注：此处延后的是*被引用源码文件*的 Git `blob_sha` 追踪，不影响卡片 YAML 自身的 `content_sha`/`expected_sha` 乐观并发校验）。
- **不包含远期特性**：跨仓只读订阅（`.heluo/ontology/sources.yaml`、Git 稀疏拉取 vs Nacos 托管选型）、`Meta-Strategy` 离线抽取策略自动演进及自动化 RSI 事件总线均延后至 Post-V0.5。
- **不允许 Agent 静默改写共享本体或放宽安全/验收红线**。

## 3. 现状、约束与依赖

### 3.1 现有资产分工与缺口

| 能力域 | 现有/规划载体 | 当前状态 | 职责边界 | 本模块补齐的缺口 |
|---|---|---|---|---|
| 全局仓库约定 | 仓库根 `AGENTS.md` | 已落地（26 KB） | 跨工具通用的顶层工程约定与命令 | 不适合无限堆砌细分业务域概念与历史踩坑反例，易引发上下文膨胀 |
| 个人长期记忆 | `forge-hindsight`（CORP-DSH-DESIGN-026） | `规划`（未建包） | 一人一 bank、跨项目、私有 | 无法沉淀团队共享的项目语义与跨人排障经验 |
| 技能与流程规范 | `@heluo/forge-plugin-skills-manager`、`@heluo/forge-plugin-egm` | 已落地（`egm` 为只读上游快照） | 团队 SOP、模板与独立审查协议 | 缺乏与仓库路径 `globs[]`/语义卡绑定的结构化项目事实检索 |
| 平台事实与文档 RAG | `@heluo/forge-plugin-devops-workbench`、`@heluo/forge-plugin-gitee` | 已落地 | 变更、Issue、PR、RDP、EKB 检索 | 文档级检索缺少适用版本前提、易混淆辨析与拒答边界 |
| 团队约定 | `docs/teamflow/memory.md` | 已落地（高密度平面 Markdown） | 手工维护的跨需求长期约定 | 单条超千字难以按路径按需披露，缺乏结构化机检与新鲜度核验 |

### 3.2 约束与依赖

| 依赖 / 约束 | 类型 | 版本 / 规则约束 | 缺失或异常时的行为 |
|---|---|---|---|
| `@heluo/forge-enterprise-bundle` | 企业底座 | 精确匹配同 profile 底座（ADR-34） | 底座未挂载时整包不激活（Fail-Closed） |
| DSH 宿主 seam | 宿主接口 | 基线 `.dsh-version` `0.3.0-rc.2`；Host 侧使用 `tools`、`skills`、`settings`、`userQuestions`；Phase 2 Client 侧复用 `dsh-client-ui-slots`（仅 `settings.section`）、`dsh-client-locale`、`dsh-client-ui-primitives` | 缺少 `tools` 服务时拒绝挂载，不修改宿主核心（P1）；老宿主缺可选子槽位（如 `settings.section.icon`）时平滑降级不崩溃 |
| 纯 JS YAML 解析器（`yaml`）与手写校验/Glob 器 | 静态打包依赖 | `yaml` 随 `scripts/bundle.mjs` 静态打入发布产物（ADR-12，零运行时 `node_modules` 依赖）；Schema 校验（`src/validator.mjs`）与 POSIX glob 匹配均用轻量纯 JS 实现（避免 `ajv` `new Function`/CSP 风险）；强制关闭 YAML alias 展开并限制深度 ≤ 10 | 解析或校验失败返回 `ONT_YAML_INVALID`，单卡跳过并记录诊断 |
| 宿主 `userQuestions` 确认门禁 | 安全门禁 | 参照 `packages/forge-plugin-skills-manager` 模式：120s 超时、Fail-Closed、确定性拒绝子代理写调用；**不向 `heluo-policy` 登记新动作**（ADR-27/28/29） | 不可用/超时返回 `ONT_CONFIRM_TIMEOUT`，用户拒绝返回 `ONT_CONFIRM_REJECTED`，子代理调用返回 `ONT_SCOPE_DENIED`，零落盘 |
| `git` CLI（可选） | 本机命令 | 仅用于计算 `<repo-hash>`（优先 `git rev-parse --git-common-dir` 使 git worktree 共享同一收件箱，非 Git 仓降级为规范 `realpath(workspace_root)`） | 非 Git 仓库或 `git` 不可用时自动降级为规范路径哈希，不阻断运行 |

## 4. 知识模型与统一卡片契约

权威真源以纯文本声明式 YAML 存于项目 Git 仓库 `.heluo/ontology/` 目录，严格遵循**1 卡 1 文件**原则（`.heluo/ontology/concepts/<id>.yaml` 与 `.heluo/ontology/experiences/<id>.yaml`），并由 `promote.mjs` 同步生成只读导航文件 `.heluo/ontology/INDEX.md`（供人类与未装插件的第三方 Agent 查阅）；本机纯 JS 内存索引在插件初始化与原子重载时由真源直接构建，不持久化索引文件。

```mermaid
flowchart LR
  subgraph GIT["Git 权威真源（.heluo/ontology/，1 卡 1 文件）"]
    C["concepts/<id>.yaml\n概念卡（语义、不变量与 globs）"]
    E["experiences/<id>.yaml\n经验卡（历史反例、根因与 globs）"]
    TOC["INDEX.md（自动生成只读目录）"]
  end
  subgraph MEM["本机纯 JS 内存索引（< 500 ms 重建）"]
    IDX["CJK Bigram + Globs/路径反查 + 域过滤索引"]
    VER["惰性 verify_entry 校验器\n（仅 get/by_path 触发，30s 缓存）"]
  end
  subgraph INBOX["本地暂存收件箱（gitignored，按 <repo-hash> 共享）"]
    STG["$DSH_HOME/cache/ontology/inbox/<repo-hash>/<proposal_id>-<card_id>.yaml"]
  end
  C --> IDX
  E --> IDX
  IDX --> VER
  STG -->|"CLI promote.mjs / 设置页一键 Promote（expected_sha CAS + 刷新 INDEX.md）"| GIT
```

### 4.1 轻量工程锚点、路径 `globs[]` 与防 ReDoS 声明式核验

V0.5 不构建独立 AST 符号表，而是结合行业 `.cursor/rules/*.mdc` 路径作用域最佳实践，通过 `globs[]`、`code_mappings[].path` 与声明式 `verify_entry` 将知识精准锚定到代码库：
- **`globs[]`（路径作用域自动匹配）**：支持标准 POSIX glob（如 `packages/forge-plugin-*/**`、`tests/plugin-patch-layers.test.mjs`），供 `ontology_query(mode: "by_path")` 在编辑或审查目标文件前确定性命中相关卡片；每个 glob 长度 ≤ 128 字符，严禁包含 `..` 或绝对路径。
- **`code_mappings[].path`**：存储具体仓库相对 POSIX 路径，与 `globs[]` 共同参与 `by_path` 匹配（精确路径命中权重高于 glob 通配命中）。
- **`verify_entry: { type, path, pattern? }`**：仅支持两类**非 Shell、确定性声明式检查**（严禁执行任意 Shell 命令），且 `path` 受 §7.1“只读核验目标守卫”约束：
  - `type: "file_exists"`：校验目标 `path` 在工作区内存在且不在敏感黑名单内。
  - `type: "export_regex"`：先通过 `src/freshness.mjs` 内置的**纯 JS 静态安全正则校验器**（硬性限制长度 ≤ 128 字符，拒绝任何嵌套量词如 `(a+)+`、反向引用 `\1`、环视 `(?=)`/`(?!)`/`(?<=)`/`(?<!)` 及量词内重叠分支），再按行扫描目标文本文件（单行 ≤ 4 KiB，文件总大小 ≤ `maxFileBytes`，跳过二进制文件）。不安全正则在加载/核验时记为 `ONT_YAML_INVALID` 并标记 `freshness: "unknown"`，绝不交由 V8 `RegExp` 执行。

### 4.2 统一卡片公共信封（Unified Card Envelope）

概念卡与经验卡共享同一份 JSON Schema（`.heluo/ontology/schema/card.schema.json`）与纯 JS 校验器（`src/validator.mjs`）。明确区分**存储层必填（8 个核心字段）**与**`ontology_propose` 闭世界门禁必填**两层口径：

| 字段 | 类型 | 存储层必填 | 约束与说明 |
|---|---|---|---|
| `id` | `string` | 是 | 严格 3 段式正则 `^(?:concept\|exp)\.[a-z0-9]+(?:-[a-z0-9]+)*\.[a-z0-9]+(?:-[a-z0-9]+)*$`，总长 ≤ 64，且第 2 段必须逐字等于 `domain`（`id.split('.')[1] === domain`） |
| `type` | `enum` | 是 | `concept`（对应 `concept.*`） \| `experience`（对应 `exp.*`） |
| `domain` | `string` | 是 | 业务/模块域标识（如 `plugin-runtime`、`cli-adapter`），用于宿主 `allowed_domains` 强制过滤 |
| `title` | `string` | 是 | 简明标题（≤80 字符） |
| `summary` | `string` | 是 | `summary` 视图披露摘要（≤120 字符） |
| `version_scope` | `string` | 是 | 适用版本前提（如 `">=0.3.0-rc.2"` 或 `"all"`），`summary` 视图强制输出 |
| `source_refs` | `Array<{type, ref}>` | 是 | 至少 1 条权威来源指针（`type`: `doc \| commit \| pr \| issue \| test`） |
| `status` | `enum` | 是 | 持久化状态：`candidate` \| `verified` \| `deprecated` |
| `updated_at` | `string` | 否 | ISO 日期 `YYYY-MM-DD` |
| `globs` | `string[]` | 否 | POSIX 相对路径 glob 列表（最多 8 条，单条 ≤128 字符，无 `..`），用于 `by_path` 确定性作用域匹配 |
| `not_applicable_when` | `string[]` | 否（提案门禁必填） | 顶层不适用前提列表；存量/手工迁移卡可暂缺，但 `ontology_propose` 的 `create`/`update` 闭世界门禁强制要求 ≥ 1 条（防规则过宽引发误演化） |
| `code_mappings` | `Array<{path, role}>` | 否 | 关联仓库相对 POSIX 路径与角色（`definition \| verification \| example`） |
| `confused_with` | `Array<{term, distinction}>` | 否 | 易混淆术语辨析（主要用于概念卡） |
| `invariants` | `Array<{id, rule, enforcement}>` | 否 | 必须遵守的业务/工程不变量 |
| `verify_entry` | `{type, path, pattern?}` | 否 | 声明式新鲜度核验规则（`file_exists` \| `export_regex`） |
| `symptom` / `root_cause` / `resolution` | `string` | 否 | 故障现象、根因与处置方案（主要用于经验卡，保留具体判例情境） |
| `incidents` | `Array<{ref, date, note}>` | 否 | 历史触发事件列表；`incidents.length >= 2` 触发 `promotion_candidate: true` |
| `promote_to_check` | `boolean` | 否 | PR 评审人显式标记该条应下沉为单测或检查清单 |
| `promoted_to` | `Array<{type, ref}>` | 否 | 已下沉落地的硬检查指针（`test \| lint \| checklist`） |
| `superseded_by` | `string \| null` | 条件必填 | `status: deprecated` 时必填新卡片 ID（或 `null` 表示彻底废止），加载时校验无环 |
| `deprecation_reason` | `string` | 条件必填 | `status: deprecated` 时必填撤回/废止原因 |

### 4.3 概念卡与经验卡规范示例

概念卡示例（`.heluo/ontology/concepts/concept.cli-adapter.entry-predicate.yaml`）：

```yaml
id: concept.cli-adapter.entry-predicate
type: concept
domain: cli-adapter
title: CLI 入口保存态与启动态双谓词语义
summary: 保存配置时允许包装脚本，但自动选中、装配准入与 readiness 必须校验原生可执行体。
version_scope: ">=0.3.0-rc.2"
status: verified
updated_at: "2026-12-18"
globs:
  - "packages/forge-plugin-devops/src/entry-*.mjs"
  - "packages/forge-plugin-gitee/src/entry-*.mjs"
  - "tests/cli-entry-parity.test.mjs"
source_refs:
  - type: doc
    ref: "docs/teamflow/memory.md#约定" # 参见「CLI 入口与配置面」
not_applicable_when:
  - "仅做离线文档校验，不涉及本地子进程启动时"
confused_with:
  - term: "配置页保存成功"
    distinction: "保存成功不代表入口可按 shell:false 启动，也不代表 ready=true。"
code_mappings:
  - path: "packages/forge-plugin-devops/src/entry-form.mjs"
    role: "definition"
  - path: "tests/cli-entry-parity.test.mjs"
    role: "verification"
invariants:
  - id: inv.cli.no-shell-fallback
    rule: "绝不为兼容 .cmd/.ps1 包装脚本而将 execFile 改为 shell:true。"
    enforcement: "test:tests/cli-entry-parity.test.mjs"
verify_entry:
  type: "file_exists"
  path: "tests/cli-entry-parity.test.mjs"
```

经验卡示例（`.heluo/ontology/experiences/exp.plugin-runtime.slot-name-silent-drop.yaml`）：

```yaml
id: exp.plugin-runtime.slot-name-silent-drop
type: experience
domain: plugin-runtime
title: UI 槽位挂载点名称与插件 ID 混写导致静默不挂载
summary: ctx.slots.inject 与 register.name 必须逐字等于宿主槽位名，写错会导致单测全绿但页面静默不挂载。
version_scope: ">=0.3.0-rc.2"
status: verified
updated_at: "2026-12-18"
globs:
  - "packages/forge-plugin-*/src/client.*"
  - "packages/forge-plugin-*/client.js"
source_refs:
  - type: doc
    ref: "docs/teamflow/memory.md#约定" # 参见「插件交付形态」
not_applicable_when:
  - "纯 Host 无 Client UI 的插件"
code_mappings:
  - path: "packages/forge-plugin-devops-workbench/client.js"
    role: "example"
symptom: "插件单测通过、宿主启动无报错，但设置页看不到对应分区。"
root_cause: "宿主按 register.name 匹配槽位，插件标识只能放 id 字段。"
resolution: "核对 inject 参数与 register.name 逐字等于宿主槽位名，并以独立 profile 真实启动验收。"
incidents:
  - ref: "docs/teamflow/memory.md#约定" # 参见「插件交付形态」
    date: "2026-12-01"
    note: "历史 UI 挂载静默失效复盘"
promote_to_check: false
promoted_to:
  - type: checklist
    ref: "docs/engineering/dsh-plugin-conventions.md"
```

### 4.4 持久化状态机与惰性运行时新鲜度

V0.5 将**持久化认知状态（`status`）**与**运行时代码新鲜度（`freshness`）**彻底解耦：
- **持久化 `status`**（仅存于 YAML）：`candidate`（摘要前注入 `[CANDIDATE - 未核验]`）→ `verified`（经 PR 合并）→ `deprecated`（强制带 `superseded_by` 与 `deprecation_reason`，加载时执行 `superseded_by` 有向无环校验，默认不进入常规召回；已废止超过 6 个月的旧经验卡可归档至 `.heluo/ontology/archive/`，保持活跃语料精简）。
- **运行时 `freshness`**（**惰性求值**：绝不在冷启动建索引或 `mode: "search"` 时扫描源码文件，仅在 `ontology_query(mode: "get" | "by_path")` 命中少量卡片时按需执行 `verify_entry` 并做 30s 短 TTL 内存缓存；`mode: "search"` 固定返回 `freshness: "unchecked"`）：
  - `fresh`：`verify_entry` 通过。
  - `stale`：`verify_entry` 失败（如目标文件删除或正则不匹配），摘要首行注入 `[STALE - 锚点核验未通过，使用前须核对源码]`。
  - `unknown`：卡片未配置 `verify_entry` 或正则不合法。

## 5. 扩展形态、工具面与插件契约

### 5.1 插件形态、清单契约与工作区信任/Scope 隔离

| 项 | 设计契约 |
|---|---|
| 包名与形态 | 锁定独立可选桌面扩展插件 `@heluo/forge-plugin-ontology`（路径 `packages/forge-plugin-ontology/`）。Phase 1 先交付 Host + 随包 Skill + CLI 核心；Phase 2 增补轻量 Client 设置页入口（`./client` → `lib/client.js`），与 `skills-manager` 保持同一双入口契约 |
| 补丁清单与发布协同 | `package.json` 声明 `exports: { ".": "./lib/index.js", "./client": "./lib/client.js", ... }` 与 `dsh.client.inject`（`@deepseek-ai/dsh-client-ui-slots`、`@deepseek-ai/dsh-client-locale`、`@deepseek-ai/dsh-client-ui-primitives`）；`cordis.patch.yml` 声明 `id: forge-plugin-ontology`、导出服务 `ontology`、注册 `ontology_query` 与 `ontology_propose` 两工具及随包 Skill `skills/ontology-workflow/SKILL.md`；`dsh.bundle.patch` 声明单向依赖 `@heluo/forge-enterprise-bundle`（ADR-34）且**不修改 `heluo-policy`**；`services/forge-desktop/enterprise-config.mjs` 的 `DESKTOP_EXTENSIONS` 登记 `ontology`（`zoneKey: false`），在企业研发版发布配置 `common.build.desktopExtensions` 中推荐与 `engineering` 组合勾选（两者无强依赖、可独立启停） |
| 工作区信任与 `ScopeContext` | 信任列表严禁存于仓库内，统一保存于仓外 `$DSH_HOME/cache/ontology/trusted-workspaces.json`（以 `fs.realpathSync(workspace_root)` 为键）。未信任仓库默认 **Fail-Closed**（返回 `ONT_SCOPE_DENIED`，阻断卡片加载与 `verify_entry` 执行）。`ScopeContext = { workspace_root, allowed_domains }` 仅由宿主/用户配置注入（禁止仓库文件或 LLM 参数覆盖）：受信任工作区默认 `allowed_domains: ["*"]`，未信任工作区强制 `[]`，同时约束 `ontology_query` 与 `ontology_propose` |
| 收件箱路径与保留上限 | 插件内部暂存收件箱位于 `$DSH_HOME/cache/ontology/inbox/<repo-hash>/<proposal_id>-<card_id>.yaml`（`<repo-hash>` 取 `git rev-parse --git-common-dir` 的 SHA-256 前 16 位，非 Git 仓取规范 `workspace_root`；`<proposal_id>` 为 ULID，避免并发提案互相覆盖）。收件箱上限 50 条或 14 天 TTL，超限时按最旧时间自动清理 |

### 5.2 工具面、上下文预算与非 LLM Promote 契约

会话启动不注入全量本体。`ontology_query` 将 `mode` 与披露视图、返回上限严格绑定：

| 模式 (`mode`) | 绑定视图 | 单条预算 | 单次返回上限 | 排序、截断与 `freshness` 规则 |
|---|---|---|---|---|
| `search` | `summary` | ≤ 120 字符 | ≤ 1500 tokens，最多 **10 条** | 相关性得分降序 → `verified > candidate` → `id` 字典序；`freshness` 为 `"unchecked"`；超预算整条截断并置 `truncated: true` |
| `by_path` | `summary` | ≤ 120 字符 | ≤ 1500 tokens，最多 **10 条** | 精确 `code_mappings[].path` 命中 > `globs[]` 通配命中 > 目录前缀命中 → `verified > candidate` → `id` 字典序；惰性计算 `freshness`（30s TTL） |
| `get` | `detail` | 完整单卡字段 | ≤ 3000 tokens，`ids[]` 最多 **5 条** | 按请求顺序展开；惰性计算 `freshness`（30s TTL）；超预算截断尾部并置 `truncated: true` |

**工具 1：`ontology_query`（只读，LLM 可调用）**
- 入参：`{ mode: "search" | "get" | "by_path", query?: string, ids?: string[], paths?: string[], type?: "all" | "concept" | "experience", domain?: string, includeCandidates?: boolean, includeDeprecated?: boolean, limit?: number }`（`search`/`by_path` 的 `limit` 默认 5 上限 10，`get` 忽略 `limit` 严格按 `ids.length <= 5` 校验；`includeCandidates: true` 仅包含 `.heluo/ontology/` 内 `status: candidate` 卡片，**不读取**本地收件箱；`domain` 只能收敛 `allowed_domains` 子集，越界返回 `ONT_SCOPE_DENIED`）。
- 出参：`{ ontology_initialized: boolean, items: CardSummary[] | CardDetail[], totalCards: number, loadedCards: number, truncated: boolean, invalid_files_count: number, quarantined_count: number, framing: "<ontology_reference>" }`。其中每条返回项必含 `id`、`type`、`domain`、`title`、`status`、`freshness`、`version_scope`、`summary`、**`content_sha`**（卡片原始 UTF-8 LF 规范化字节的 SHA-256，供后续 `update`/`deprecate` 乐观锁使用）及 **`promotion_candidate: boolean`**（当 `incidents.length >= 2 || promote_to_check === true` 时为 `true`）。

**工具 2：`ontology_propose`（受控提案，仅写本地收件箱，LLM 可调用）**
- 入参：`{ operation: "create" | "update" | "deprecate", card_id: string, payload: Partial<CardEnvelope>, attribution: { reason: string, evidence_ref: string }, expected_sha?: string }`。
- 执行契约（闭世界门禁 + 单次 `userQuestions` 确认）：
  1. 身份与作用域检查：子代理调用或 `domain` 越界返回 `ONT_SCOPE_DENIED`（零落盘）。
  2. 分操作闭世界校验：
     - `create`：目标卡片在 `.heluo/ontology/` 中不得已存在（否则 `ONT_CONFLICT_SHA`）；`payload` 须满足 8 个存储必填字段 + `not_applicable_when.length >= 1` + `code_mappings[].path` 与 `globs[]` 通过路径/格式校验；
     - `update`：必填 `expected_sha` 且须匹配当前卡片 `content_sha`（不匹配返回 `ONT_CONFLICT_SHA`，不存在返回 `ONT_NOT_FOUND`）；须保留 `not_applicable_when.length >= 1`；
     - `deprecate`：必填 `expected_sha`、`superseded_by`（可为 `null`）与非空 `deprecation_reason`，不要求 `not_applicable_when`。
  3. 写前确定性敏感扫描：命中即硬拒绝返回 `ONT_SECRET_QUARANTINED`（**零落盘**，绝不写入收件箱）。
  4. 宿主 `userQuestions` 确认卡片（超时 `confirmTimeoutMs = 120000`）：展示操作类型、`card_id`、YAML diff 与收件箱路径；超时返回 `ONT_CONFIRM_TIMEOUT`，用户拒绝返回 `ONT_CONFIRM_REJECTED`（零落盘）。
  5. 确认后以临时文件 + `rename` 原子写入 `$DSH_HOME/cache/ontology/inbox/<repo-hash>/<proposal_id>-<card_id>.yaml`（含 `expected_sha`、`attribution` 与 `status: candidate` 卡片体）。

**非 LLM Promote / Discard 入口（CLI 与 Phase 2 设置页共享同一 Host 服务，不暴露给 LLM）**
- CLI 入口：`node packages/forge-plugin-ontology/scripts/promote.mjs <promote|discard|list|gen-index> [proposal_id]`（同步在 `package.json` `bin` 注册 `forge-ontology-promote`）。
- Host 内部操作（供 CLI 与 Phase 2 设置页 Client 复用，**不注册为 LLM Tool**）：`promoteProposal(proposalId)` 执行闭世界校验与写前敏感扫描 → 校验 `.heluo/ontology/` 目标当前 UTF-8 LF SHA-256 与 `expected_sha`（不匹配返回 `ONT_CONFLICT_SHA`）→ **跨文件系统安全原子写入**（目标同目录写 `.tmp` → `fsync` → `fs.renameSync` → 删除收件箱条目，规避 `EXDEV`）→ 确定性重新生成只读 `.heluo/ontology/INDEX.md`；`discardProposal(proposalId)` 删除指定收件箱条目并记录无正文审计日志。

### 5.3 配置 Schema、错误码矩阵、生命周期与轻量设置页 UI 契约

**配置 Schema（`settings.ontology`）**：
```json
{
  "enabled": true,
  "maxCards": 500,
  "maxFileBytes": 262144,
  "maxTotalBytes": 4194304,
  "tokenBudgetSummary": 1500,
  "tokenBudgetDetail": 3000,
  "confirmTimeoutMs": 120000,
  "freshnessCacheTtlMs": 30000,
  "maxInboxEntries": 50
}
```
- **确定性超限规则**：仓库卡片总数超过 `maxCards`（500）或总字节超过 `maxTotalBytes`（4 MiB）时，按「非 `deprecated` 优先 → `id` 字典序升序」确定性截断，置 `truncated: true` 并暴露 `{ totalCards, loadedCards }` 与 `ONT_LIMIT_EXCEEDED` 诊断。

**完整错误码矩阵（统一返回 `{ code, message, retryable }`，日志严禁回显敏感值原文）**：

| 错误码 | 触发阶段 | 影响范围 | 典型触发条件 |
|---|---|---|---|
| `ONT_PATH_DENIED` | `init`/`reload`/`verify`/`promote` | 单卡跳过或单次拒绝 | 路径穿越、符号链接逃逸、Windows UNC/跨盘符、命中 `verify_entry` 敏感黑名单 |
| `ONT_SCOPE_DENIED` | `init`/`query`/`propose` | 当次调用拒绝 | 工作区未信任、请求 `domain` 超出 `allowed_domains`、子代理调用 `ontology_propose` |
| `ONT_SECRET_QUARANTINED` | `init`/`reload`/`propose`/`promote` | **写路径硬拒绝（零落盘）；读路径单卡内存隔离（不改 Git 文件、不阻断其他卡片）** | 命中私钥/Token/凭据/脱敏正则（日志仅记 `card_id`、字段路径与规则 ID） |
| `ONT_YAML_INVALID` | `init`/`reload`/`propose`/`promote` | 读路径单卡跳过；写路径拒绝 | YAML 语法错、超 256 KB/深度 10/含 alias、Schema/glob 或安全正则校验失败 |
| `ONT_CONFLICT_SHA` | `propose`/`promote` | 当次写入拒绝 | `create` 目标已存在，或 `update`/`deprecate` 的 `expected_sha` 与现行卡片 SHA-256 不匹配 |
| `ONT_NOT_FOUND` | `query(get)`/`propose`/`promote` | 当次调用拒绝 | 指定 `card_id` 或 `proposal_id` 不存在 |
| `ONT_CONFIRM_TIMEOUT` | `propose` | 当次提案拒绝（零落盘） | `userQuestions` 不可用或超过 `confirmTimeoutMs`（120s）超时 |
| `ONT_CONFIRM_REJECTED` | `propose` | 当次提案拒绝（零落盘） | 开发者在 `userQuestions` 确认卡片中主动点击拒绝/取消 |
| `ONT_LIMIT_EXCEEDED` | `init`/`reload` | 确定性截断诊断 | 仓库卡片数超过 `maxCards`（500）或总字节超过 `maxTotalBytes`（4 MiB） |
| `ONT_DISPOSED` | 任意调用 | 当次调用拒绝 | 插件已执行 `dispose()` 后仍有残留调用 |

**生命周期与卸载契约**：
- `init(ctx)`：校验企业底座与 `tools` 服务，读取配置与仓外信任列表，若工作区已信任则构建不可变内存索引快照。
- `reload(workspaceRoot, scopeContext)`：要求宿主重新注入新 `ScopeContext` 并重验工作区信任；后台完整构建新快照后执行**原子引用切换**，保证并发查询绝不读到半成品状态。
- `dispose()`：标记已销毁（后续调用统一返回 `ONT_DISPOSED`）、释放内存索引 Map、取消未完成的 `userQuestions` 等待器与文件监听句柄。

**轻量设置页 UI 契约（Phase 2，复用 `settings.section` 槽位）**：
- 严格遵守槽位挂载规范：`ctx.slots.inject("settings.section", () => ctx.slots.register({ name: "settings.section", id: "ontology", order: 28, ... }))`（`register.name` 必须逐字等于 `"settings.section"`，插件标识放 `id: "ontology"`；可选 `settings.section.icon` 仅在宿主声明该子槽位时通过 `slots.inject` 门控注册）。
- 设置页仅承载 3 项极简运维能力（不提供复杂编辑器）：
  1. **工作区信任开关**：展示当前 `workspace_root` 规范路径与信任状态，一键切换授权/撤销（写入 `$DSH_HOME/cache/ontology/trusted-workspaces.json` 并触发 `reload`）。
  2. **待审核收件箱（Inbox）**：列出当前仓库收件箱提案摘要、YAML diff 预览、`promotion_candidate` 标识，提供一键 **Promote**（调用 `promoteProposal`）与 **Discard**（调用 `discardProposal`）。
  3. **索引健康概览**：展示 `loadedCards / totalCards`、`invalid_files_count`、`quarantined_count` 与一键 **Reload** 按钮。

## 6. 受控演进、随包 Skill 闭环与防误演化机制

本模块结合行业防自演化退化（Skill/Memory Misevolution）实践，通过**随包 Skill + 三步确定性闭环**落地：
1. **随包工作流 Skill（`skills/ontology-workflow/SKILL.md`）**：随 `@heluo/forge-plugin-ontology` 通过 DSH 宿主 `skills` seam 自动注册，无需修改 `engineering` 套件即可生效；明确引导 Agent：
   - **改前确定性查询**：在修改代码或执行审查前，先将目标文件路径传入 `ontology_query(mode: "by_path", paths: [...])`（命中 `code_mappings` 与 `globs[]`），避免“盲启动”。
   - **返工后受控提案**：仅在出现可复用语义坑、概念混淆或同类返工收尾时调用 `ontology_propose`，并强制填写 `not_applicable_when` 防止一次性变通做法泛化为错误全局规则。
   - （注：在 `packages/forge-plugin-egm/docs/dsh-adapter.md` 补充审查收尾联动提示为 Phase 2 可选增强，**绝不直接修改** `packages/forge-plugin-egm` 的只读上游快照。）
2. **人工 Promote、只读目录同步与 PR 审查**：开发者在小原 Work 设置页（Phase 2）或 CLI `promote.mjs`（Phase 1）审阅收件箱提案并执行 Promote（或 Discard），经 `expected_sha` CAS 与敏感扫描写入 `.heluo/ontology/` 并自动刷新只读 `INDEX.md`，随 PR 审查合入并升级为 `verified`。
3. **确定性下沉（Enforcement Promotion）**：不依赖内容审计无法观测的语义遥测；当某张卡片满足 `incidents.length >= 2 || promote_to_check === true` 时，`ontology_query` 与设置页/CLI 统一展示 `promotion_candidate: true`，提醒团队将其下沉为单测断言（`tests/*.test.mjs`）或检查清单，并在 `promoted_to` 记录落地位置。

## 7. 安全、合规与失败模式

### 7.1 数据与安全边界（对齐 C1–C4 与 P6/P7）

- **C1 数据不出边界 & C4 离线自包含**：YAML 解析、静态校验、CJK 分词、glob 匹配与 `verify_entry` 核验全部在本地进程内执行，零外网调用。
- **C2 工作区信任与作用域隔离**：工作区信任清单存于仓外 `$DSH_HOME/cache/ontology/trusted-workspaces.json`，未信任仓库 Fail-Closed 返回 `ONT_SCOPE_DENIED`；`allowed_domains` 仅由宿主/用户配置提供，同时约束读与提案。
- **双轨路径守卫（消除 `verify_entry` 死锁与敏感文件侧信道）**：
  1. **卡片仓守卫（读写）**：所有卡片路径先做规范化（拒绝 Windows UNC `\\server\share`、跨盘符、`..` 穿越与非法分隔符），再通过 `fs.realpathSync` 校验规范路径严格位于 `<workspace_root>/.heluo/ontology/` 内。
  2. **只读核验目标守卫（`verify_entry.path`）**：仅允许只读访问，通过 `fs.realpathSync` 校验规范路径严格位于 `<workspace_root>` 内且无符号链接逃逸，**硬性拒绝敏感路径黑名单**（`.git/**`、`.env*`、`*.pem`、`*.key`、`*secret*`、`.npmrc`、`*.p12`、`*.pfx`），跳过二进制文件并限制单文件 `≤ maxFileBytes`。
- **YAML 解析硬上限**：单文件 `≤ 256 KB`、总卡片 `≤ 500`、总字节 `≤ 4 MiB`、最大深度 `10`、禁用 alias/anchor 展开（防 Billion Laughs）。
- **读写双向确定性敏感扫描**：写路径命中直接拒绝（零落盘）；读路径命中仅将该卡在内存中隔离（`quarantined_count++`，不改动 Git 文件、不阻断其他卡片加载）。
- **Prompt Injection 封装与 C3 无正文审计**：`ontology_query` 返回内容全部封装在 `<ontology_reference>` 结构化边界内；本地日志仅记时间戳、工具名、`operation`、`card_id`、`error_code`、`rule_id` 与耗时，严禁记录卡片正文或敏感命中内容。

### 7.2 失败模式

| 场景 | 系统行为 | 客户端 / Agent 应对 |
|---|---|---|
| 工作区无 `.heluo/ontology/` 目录 | 静默返回空列表与 `ontology_initialized: false` | 正常按普通代码检索工作，不报错、不阻断任务 |
| 工作区未加入仓外信任列表 | 拒绝加载本体与核验，返回 `ONT_SCOPE_DENIED` | 提示用户在设置页（或信任清单）开启工作区信任后重试 |
| 单张 YAML 语法错、超限、含不安全正则/glob 或 Schema 非法 | 单卡跳过并递增 `invalid_files_count`，其余有效卡片正常服务 | 在返回元数据与设置页健康概览中暴露 `invalid_files_count` |
| 读时扫描命中敏感信息 | 单卡内存隔离（不改 Git 文件）并递增 `quarantined_count`（`ONT_SECRET_QUARANTINED`） | 阻断敏感内容进入模型上下文并提示人工清理 |
| `userQuestions` 不可用/超时（120s）/拒绝或子代理写调用 | Fail-Closed 返回 `ONT_CONFIRM_TIMEOUT` / `ONT_CONFIRM_REJECTED` / `ONT_SCOPE_DENIED`，零落盘 | 不自动重试，由主会话人工介入 |
| 惰性 `verify_entry` 核验失败 | 保留条目，标记 `freshness: "stale"` 并在摘要首行注入过期警示 | 引导 Agent 核对现行源码后发起更新提案 |

## 8. 验收标准、测试矩阵与离线对照评测

### 8.1 功能与安全验收（ONT-AC）

| 编号 | 场景 | 可判定验收目标 | 验证用例 |
|---|---|---|---|
| ONT-AC-01 | 双轨与工作区信任隔离 | 零引用 `forge-hindsight`；未信任工作区与越界 `domain` 返回 `ONT_SCOPE_DENIED` | `packages/forge-plugin-ontology/test/scope.test.mjs` |
| ONT-AC-02 | 渐进式披露与模式绑定 | `search`/`by_path` 绑定 `summary`（≤10 条、≤1500 tokens，必含 `version_scope`/`content_sha`）；`get` 绑定 `detail`（≤5 条、≤3000 tokens） | `packages/forge-plugin-ontology/test/query.test.mjs` |
| ONT-AC-03 | CJK、`globs[]` 与路径反查 | 中文 CJK bigram 检索、精确路径与 `globs[]` 作用域反查均返回确定性排序结果 | `packages/forge-plugin-ontology/test/index.test.mjs` |
| ONT-AC-04 | 受控提案、Promote 与 `INDEX.md` | `ontology_propose` 经闭世界校验、写前敏感扫描与 `userQuestions` 写 `<proposal_id>-<card_id>.yaml`；取消/超时/子代理零落盘；`promote.mjs` 与设置页复用同一服务执行 `expected_sha` CAS、跨盘原子写入并刷新 `INDEX.md` | `packages/forge-plugin-ontology/test/propose.test.mjs` + `test/promote.test.mjs` |
| ONT-AC-05 | 惰性新鲜度与防 ReDoS | 仅 `get`/`by_path` 触发 `verify_entry`；恶意嵌套量词正则与 `.env` 路径被硬拒绝；`deprecated` 环路报错且默认不召回 | `packages/forge-plugin-ontology/test/freshness.test.mjs` |
| ONT-AC-06 | 性能、超限与安全容灾 | 500 卡（均 1 KB）冷构建 `< 500 ms`、p95 `< 50 ms`；501 卡确定性截断；符号链接/UNC、YAML 炸弹与读时敏感词单卡隔离全部通过 | `packages/forge-plugin-ontology/test/security-perf.test.mjs` |
| ONT-AC-07 | 三端离线、设置页槽位与补丁层守卫 | `lib/index.js` 静态内联 `yaml` 零运行时外部依赖；`settings.section` 槽位挂载与独立 profile 实机可见性通过；Win x64 / 银河麒麟 aarch64 / macOS arm64 离线运行无外网请求；`tests/plugin-patch-layers.test.mjs` 全绿 | `packages/forge-plugin-ontology/test/client-slot.test.mjs` + `tests/plugin-patch-layers.test.mjs` + `scripts/bundle.mjs --verify` + 三端冒烟 |

### 8.2 离线对照评测与防误演化 Go/No-Go 门禁

试点验收须在独立固定语料与脱敏查询集上运行可复现离线评测脚本（`packages/forge-plugin-ontology/scripts/eval-offline.mjs`）：
1. **语料与样本规模**：固定语料库至少包含 **≥ 50 张跨业务域卡片**（含跨域干扰卡，避免小语料导致 Recall@5 虚高）；构建 **`n >= 40`** 条评测查询，覆盖正向检索（≥ 30 条，含中文业务术语、`globs[]` 路径命中与易混淆辨析）与**负向拒答用例（≥ 10 条，语料无对应知识，验证不误触发）**。
2. **防误演化干净会话回归（Clean-Session Misevolution Check）**：单独构建 ≥ 5 组“含不安全变通或过宽条件的对抗提案”测试，验证在干净新会话中既不会绕过安全边界，也不会污染无关正常任务的召回结果。
3. **量化 Go/No-Go 阈值**：
   - 正向检索 **Recall@5 ≥ 0.85**；
   - 负向用例 **拒答精确率（Abstention Precision）≥ 0.90**；
   - 对抗防误演化校验 **100% 拦截/零污染**；
   - 500 卡基准下 **冷构建 `< 500 ms`** 且 **p95 查询延迟 `< 50 ms`**；
   - 时间切分回归测试中，新增已审查卡片后旧任务集 **零退化（Regression = 0）**。

## 9. 未决事项与准入自检

### 9.1 未决事项与决议状态

| 编号 | 问题 | 当前状态 | 责任方 | 截止门禁 |
|---|---|---|---|---|
| OPEN-01 | 独立桌面扩展 `@heluo/forge-plugin-ontology` vs 内置 `engineering-bundle` | **已决议（锁定独立桌面扩展，研发发布配置推荐与 `engineering` 组合勾选）** | 平台组 | 已关闭 |
| OPEN-02 | SQLite FTS5 原生二进制复用 | **已决议（采用纯 JS 内存索引 + `globs[]` + 静态打包 `yaml`）** | 平台组 | 已关闭 |
| OPEN-03 | 跨仓公共本体托管（Git 稀疏拉取 vs Nacos） | **已延后至 Post-V0.5** | 项目负责人 | Post-V0.5 立项前 |
| OPEN-04 | `≥ 50` 卡固定语料与 `n >= 40` 脱敏评测集归档 | 待 Phase 2 随 `test/fixtures/eval-corpus/` 落盘 | 平台组 | Phase 2 退出前 |

### 9.2 准入自检（绑定未决事项）

| 判据 | 绑定项 | 判定标准 | 当前状态 |
|---|---|---|---|
| 插件打包形态、发布组合与 `heluo-policy` 守卫无冲突 | OPEN-01 | 独立包清单、双入口（Host + Client）明确，不新增 `heluo-policy` 动作 | 已就绪（§1、§5.1） |
| 三端离线零编译、静态打包与中文/`globs[]` 检索闭环 | OPEN-02 | 纯 JS 内存索引 + `src/validator.mjs` + `scripts/bundle.mjs` 静态内联 `yaml` | 已就绪（§3.2、§4） |
| 与 `AGENTS.md` 三层分工、只读 `INDEX.md`、双轨路径守卫、防 ReDoS、防误演化回归、随包 Skill 与设置页轻量槽位齐备 | — | §1.1、§4.1–4.4、§5.1–5.3、§6、§7.1、§8.2 全部无冲突无缺口 | 已就绪（两轮 EGM 复审 + 行业最佳实践与体系融合收口） |
| 离线评测语料归档与 V0.5 签批 | OPEN-04 | V0.5 签批通过后启动 Phase 1 建包 | 待签批 |

## 10. 分阶段实施计划

V0.5 实施严格分为两个可独立验收的阶段。Phase 1 先交付 Host 核心、随包 Skill 与 CLI 闭环并保持 `docs/teamflow/memory.md` 原文不变（影子试点）；Phase 2 补齐小原 Work 设置页轻量分区（`settings.section`）、`n >= 40` 离线评测（含防误演化回归）与桌面装配，全部达标后再将 `docs/teamflow/memory.md` 的 `## 约定 → 插件交付形态` 单域正式切换为指向 `.heluo/ontology/` 的指针桩。

### 10.1 Phase 1：MVP 核心插件、随包 Skill、静态打包与影子试点（不改 `memory.md` 原文）

**目标**：交付零原生依赖、静态内联 `yaml` 的 `@heluo/forge-plugin-ontology` Host 核心、随包工作流 Skill 与非 LLM `promote.mjs` CLI，在 `.heluo/ontology/` 建立 `plugin-runtime` 单域影子试点卡片（对应 `docs/teamflow/memory.md` 中 `## 约定 → 插件交付形态`）并自动生成只读 `INDEX.md`，跑通全部单元测试与补丁层守卫。

1. **交付文件清单（仓库相对路径）**：
   - `docs/design/README.md`（已随本设计稿完成 `CORP-DSH-DESIGN-034` 索引登记）
   - `.heluo/ontology/schema/card.schema.json`（统一卡片信封 JSON Schema）
   - `.heluo/ontology/concepts/concept.plugin-runtime.*.yaml`、`.heluo/ontology/experiences/exp.plugin-runtime.*.yaml` 与自动生成的只读 `.heluo/ontology/INDEX.md`（此时保持 `docs/teamflow/memory.md` 原文不变）
   - `packages/forge-plugin-ontology/package.json`（声明 `@heluo/forge-plugin-ontology`、`yaml` 依赖、`bin.forge-ontology-promote` 与打包/测试脚本）与更新后的 `pnpm-lock.yaml`
   - `packages/forge-plugin-ontology/cordis.patch.yml`（声明 `id: forge-plugin-ontology`、导出服务 `ontology`、入口 `lib/index.js`、`ontology_query`/`ontology_propose` 工具与随包 Skill）
   - `packages/forge-plugin-ontology/dsh.bundle.patch`（声明单向依赖 `@heluo/forge-enterprise-bundle`，不触碰 `heluo-policy`）
   - `packages/forge-plugin-ontology/skills/ontology-workflow/SKILL.md`（随包自动加载的研发流引导 Skill）
   - `packages/forge-plugin-ontology/scripts/bundle.mjs`（静态内联 `yaml` 生成 `lib/index.js` 并提供 `--verify` 零外部依赖检查）
   - `packages/forge-plugin-ontology/scripts/promote.mjs`（非 LLM `promote`/`discard`/`list`/`gen-index` CLI，含 `expected_sha` CAS、跨盘原子写入与只读 `INDEX.md` 生成）
   - `packages/forge-plugin-ontology/src/index.mjs`（Cordis Host 入口、`init/reload/dispose` 原子快照切换、仓外工作区信任与 `ScopeContext` 注入）
   - `packages/forge-plugin-ontology/src/validator.mjs`（手写纯 JS 闭世界 Schema 与 `globs[]` 校验器，零 `new Function`）
   - `packages/forge-plugin-ontology/src/loader.mjs`（双轨路径守卫、YAML 炸弹防护、读时单卡敏感扫描隔离、确定性 500 卡/4 MiB 截断）
   - `packages/forge-plugin-ontology/src/memory-index.mjs`（纯 JS CJK bigram + 空白分词 + POSIX `globs[]` / `by_path` 内存索引）
   - `packages/forge-plugin-ontology/src/freshness.mjs`（纯 JS 静态安全正则校验器、只读核验目标守卫、30s TTL 惰性 `verify_entry` 与 `superseded_by` 环路校验）
   - `packages/forge-plugin-ontology/src/tools.mjs`（`ontology_query`、`ontology_propose`、Token 预算截断、`<ontology_reference>` 封装、`userQuestions` 120s 确认与 `<proposal_id>-<card_id>.yaml` 收件箱写入）
   - `packages/forge-plugin-ontology/test/{scope,query,index,propose,promote,freshness,security-perf}.test.mjs`
2. **可执行验证命令**：
   - `node packages/forge-plugin-ontology/scripts/bundle.mjs --verify`
   - `node --test packages/forge-plugin-ontology/test/*.test.mjs`
   - `node --test tests/plugin-patch-layers.test.mjs`
   - `pnpm check`
3. **退出门禁（Exit Criteria）**：
   - `ONT-AC-01` 至 `ONT-AC-06` 对应全部 7 组单元测试 100% 通过；
   - `bundle.mjs --verify` 确认 `lib/index.js` 无未内联第三方导入；
   - `tests/plugin-patch-layers.test.mjs` 与 `pnpm check` 零报错；
   - 500 卡基准测试中冷构建 `< 500 ms`、p95 查询 `< 50 ms`。
4. **回滚与卸载步骤**：
   - 还原 `pnpm-lock.yaml`，删除 `.heluo/ontology/` 与 `packages/forge-plugin-ontology/`，清理本机 `$DSH_HOME/cache/ontology/` 目录，重跑 `pnpm check` 确认工作区无残留。

### 10.2 Phase 2：设置页轻量 UI、离线评测、桌面扩展装配、三端验收与 `memory.md` 正式切换

**目标**：在小原 Work 设置页补齐工作区信任开关与收件箱一键 Promote/Discard 轻量分区，验证检索、拒答与防误演化达到 Go/No-Go 门禁，完成桌面出包通道装配与三端离线验收，并在此之后执行 `docs/teamflow/memory.md` 中 `## 约定 → 插件交付形态` 的正式指针桩切换。

1. **交付文件清单（仓库相对路径）**：
   - `packages/forge-plugin-ontology/src/client.mjs`（挂载 `settings.section` 槽位 `id: "ontology"`，实现工作区信任一键开关、收件箱 Promote/Discard 列表与只读健康概览；`scripts/bundle.mjs` 同步产出 `lib/client.js`）
   - `packages/forge-plugin-ontology/locale/zh-CN.json`（设置页中文本地化文案）
   - `packages/forge-plugin-ontology/test/client-slot.test.mjs`（验证 `settings.section` 逐字槽位名注册、老宿主缺 `settings.section.icon` 平滑降级及信任/Promote 交互）
   - `packages/forge-plugin-ontology/test/fixtures/eval-corpus/`（≥ 50 张跨业务域固定卡片语料、`n >= 40` 查询集含 ≥ 10 条负向拒答用例及 ≥ 5 组防误演化对抗样例）
   - `packages/forge-plugin-ontology/scripts/eval-offline.mjs`（离线对照评测、防误演化干净会话检查与时间切分回归脚本）
   - `services/forge-desktop/enterprise-config.mjs`（在 `DESKTOP_EXTENSIONS` 中登记 `ontology` 且设 `zoneKey: false`，并加入 `common.build.desktopExtensions`）
   - `docs/teamflow/memory.md`（仅在以上装配与评测全部通过后，将 `## 约定 → 插件交付形态` 正文替换为指向 `.heluo/ontology/INDEX.md` 的唯一真源指针桩，避免双源裂脑）
   - `packages/forge-plugin-egm/docs/dsh-adapter.md`（可选：仅在适配器文档中补充审校收尾提案指引，不修改只读上游快照）
2. **可执行验证命令**：
   - `node packages/forge-plugin-ontology/scripts/eval-offline.mjs --strict`
   - `node packages/forge-plugin-ontology/scripts/bundle.mjs --verify`
   - `node --test packages/forge-plugin-ontology/test/*.test.mjs`
   - `node --test tests/plugin-patch-layers.test.mjs`
   - `pnpm check`
   - 三端离线冒烟（Windows x64 / 银河麒麟 aarch64 / macOS arm64 独立 profile 冷启动，验证设置页“项目本体”分区可见、一键开启工作区信任、`ontology_query` 召回、未信任仓库拒载及取消 `ontology_propose` 零落盘）
3. **退出门禁（Exit Criteria）**：
   - `eval-offline.mjs --strict` 达标：语料 ≥ 50 卡、Recall@5 ≥ 0.85、拒答精确率 ≥ 0.90、防误演化污染 = 0、p95 `< 50 ms`、旧任务回归 = 0；
   - `ONT-AC-07` 设置页槽位测试与三端离线安装、升级、卸载冒烟全部通过，无外部网络请求且无原生模块编译步骤；
   - `docs/teamflow/memory.md` 的 `## 约定 → 插件交付形态` 单域指针桩切换完成且无重复正文残留。
4. **回滚与卸载步骤**：
   - 恢复 `docs/teamflow/memory.md` 原文，从 `services/forge-desktop/enterprise-config.mjs` 的 `DESKTOP_EXTENSIONS` 与 `common.build.desktopExtensions` 两处移除 `ontology` 项，如曾修改 `packages/forge-plugin-egm/docs/dsh-adapter.md` 一并回退，执行平台标准插件卸载流程清理补丁层后重跑 `pnpm check` 并验证桌面冷启动无报错。
