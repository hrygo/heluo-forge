# 常驻上下文 FinOps 门禁设计（Resident Context FinOps Gate）

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-DESIGN-042 |
| 文档名称 | 常驻上下文 FinOps 门禁设计 |
| 版本 | V1.4.0 |
| 文档状态 | 评审稿（阶段 1–4 工程门禁与 9 包纯抽离已落地并固化 mode: "enforced"，待审核批准转生效） |
| 密级 | — |
| 编制 | hrygo |
| 负责 | hrygo |
| 审核 | 待定 |
| 批准 | 待定 |
| 适用范围 | 仓库内全部注册聊天工具的插件包、随员工制品分发的 `SKILL.md` frontmatter、CI 静态门禁与员工端制包链路 |
| 最后更新 | 2026-12-26 |
| 门禁 | G1–G6；窗口期（2026-12-26T00:00:00+08:00 至 2027-01-10T23:59:59+08:00）增量零膨胀，到期后绝对冻结零豁免，超标阻断 `check:static` 与 `build-employee-package.mjs` |

> 关联问题：[issue #1323](https://github.com/hrygo/heluo-forge/issues/1323)。

## The Problem

在 `hrygo/heluo-forge` 当前的插件架构中，DSH 宿主尚不支持工具按需延迟加载（`defer_loading`）。每轮对话启动时，所有已启用插件通过 `ctx.tools.register(...)` 注册的工具 schema，以及随制品分发的 `SKILL.md` frontmatter 元数据（`name` + `description`），都会无条件注入模型的常驻系统上下文前缀（Resident Context）。

这一机制在全仓库缺乏自动化计量与硬门禁的背景下，已经产生三类实际工程问题：

1. **隐性 Token 税与前缀膨胀失控**：以 Issue #1323 暴露的 `@heluo/forge-plugin-skills-manager` 为例，单个插件 6 个工具在主干（`39680649`）上即占用 10,653 字符，且 33 个参数中仅有 14 个唯一参数（参数唯一率 0.42，冗余率 0.58）。当前仓库内已有 9 个包注册聊天工具（`forge-plugin-devops-workbench`、`forge-plugin-gitee`、`forge-plugin-devops`、`forge-plugin-skills-manager`、`forge-plugin-market`、`forge-plugin-wps`、`forge-plugin-experts`、`forge-plugin-xiaoyuan`、`forge-core-policy`），注册形态高度异构，缺乏统一的常驻开销基线与增长阻断。
2. **前缀缓存失效与上下文挤出风险**：除了线性 token 长度，工具注册顺序不稳定或描述中混入动态字符串会导致 KV-Cache 前缀失效，带来 4x–10x 的成本放大（按主流模型缓存命中与未命中单价区间估算）；同时，膨胀的少数工具包会挤占模型有效注意力窗口，甚至挤压本就精简的 `SKILL.md` 触发元数据。
3. **单向压降引发的“盲删”退化风险**：如果只设立单一刚性长度红线而缺乏质量对冲，开发者容易通过删除反面边界约束（如 `Do NOT` / `不要`）、将强类型参数退化为自由 JSON 字符串或掏空 `SKILL.md` 触发描述来“过关”。一旦工具调用参数错误率上升，单次重试消耗的整轮上下文往往远超前缀省下的 token，反而推高单会话总成本。

当前仓库的 `check:static` 与 `build-employee-package.mjs` 发版流程尚未覆盖常驻上下文治理，无法在 PR 阶段拦住新增膨胀，也无法对存量插件形成可执行的限期收敛机制。

## Overview

本设计为 `hrygo/heluo-forge` 建立一套面向**常驻注入上下文**的纯离线工程化 FinOps 门禁与评审闭环，在**整改窗口期（`2026-12-26T00:00:00+08:00` 至 `2027-01-10T23:59:59+08:00`）**内完成全仓库存量压降，逾期转入**绝对冻结（零豁免，含 P0 热修）**常态化管控。

方案从三个维度解决上述问题：

- **统一采集与双段硬门禁**：全部 9 个注册聊天工具的包统一导出无副作用子路径 `./resident-context`（`apply(ctx)` 消费同一份 spec）。门禁拆分为两段：（1）**PR 静态源码段**由根目录零依赖脚本 `scripts/check-resident-context.mjs` 纯离线执行，直接 `import` 采集 9 个工具包并扫描仓库内静态 `packages/*/skills/*/SKILL.md` frontmatter（`skills.repoStatic` 子桶），接入 `check:static`；（2）**发版 Post-Fetch 制品段**在 `scripts/build-employee-package.mjs` 完成 `forge-plugin-egm` / `forge-plugin-ppt-report` 上游技能落盘（`skills.fetchedUpstream` 子桶）后，按 `deploy/build.json` 真实拓扑与分区执行全量双桶绝对预算校验。
- **纯离线防盲删质量对冲**：鉴于无法获取线上遥测数据，质量兜底全部收敛在 CI/PR 离线侧——将压降手段从“删字”转为“冷热分层”（常驻热层保留触发条件、反面边界与最小强类型契约，长示例、复杂排错指南与结构化参数错误提示下沉至冷层），在 `.agents/skills/review-forge-pr/SKILL.md` 中挂载 **6 项可证伪的 Pass/Fail 结构化审计条例（5 项 P1 阻塞 + 1 项 P2 建议）**，并配套 `>= 15 条` 离线高频工具调用黄金回归集。
- **限期收敛与渐进引导**：阶段 1 通过 `mode: "bootstrap"` 与 `pendingMigrationPackages` 同口径差值（Matched-Set Delta）解除循环自举死锁；窗口期内完成全量 9 包基线采集与存量压降；`2027-01-10T23:59:59+08:00` 到期后零豁免，常规发版与热修统一硬阻断，任一已启用制品 Profile 或待打包插件超标时 `build-employee-package.mjs` 整包构建失败。

### 为什么要迁移与迁移什么

#### 1. 为什么要迁移（解耦原理）

```mermaid
flowchart LR
    subgraph Before["迁移前：工具定义内联在 apply(ctx)"]
        B1["apply(ctx) 闭包内联注册\n强依赖宿主运行时，无法离线计量"]
        B2["门禁盲区与膨胀失控\nToken 隐性暴涨 · KV-Cache 失效"]
        B1 -->|"无模拟宿主 / AST 解析器"| B2
    end

    subgraph After["迁移后：抽离 ./resident-context 单一事实源"]
        A0["./resident-context\n无副作用纯 JSON 声明"]
        A1["FinOps 门禁脚本\n精准计量与防膨胀拦截"]
        A2["插件 apply(ctx)\n消费同源 spec 挂 handler · 哈希对账"]
        A0 -->|"CI 离线直采"| A1
        A0 -->|"运行时复用"| A2
    end
```

#### 2. 单个工具插件具体迁移什么（纯抽取 4 步闭环）

```mermaid
flowchart LR
    S1["1. 抽离 ./resident-context\n导出无副作用 describeResidentContext()"]
    S2["2. 暴露 package.json 导出\nexports[\"./resident-context\"]"]
    S3["3. 运行时复用 + 离线单测\napply(ctx) 同源注册 · 哈希与白名单校验"]
    S4["4. 移出过渡名单并刷新基线\npendingMigrationPackages 清零"]
    S1 --> S2 --> S3 --> S4
```

> 注：仓库当前共 9 个注册聊天工具的包纳入 `./resident-context` 迁移范围（含 `forge-plugin-wps`）；不注册聊天工具的包无需改动代码，仅含 `SKILL.md` 的包由门禁自动扫描 frontmatter。

## Goals

1. **全量常驻资产按真实拓扑纳管**：覆盖仓库内全部 9 个注册聊天工具的包、仓库静态 `packages/*/skills/*/SKILL.md`（`repoStatic`），以及 `build-employee-package.mjs` 构建期拉取的上游技能包（`forge-plugin-egm`、`forge-plugin-ppt-report`，`fetchedUpstream`）；仓库研发自用的 `.agents/skills/` 不随员工制品分发，不计入员工制品预算；`forge-plugin-desktop-actions` 经核查含 0 处 `ctx.tools.register(...)` 与 0 个 `SKILL.md`，显式归档为零常驻开销包。
2. **经济性与稳定性双指标受控**：以版本锁定的离线加权 token 估算（`weighted-v1`，码点级迭代）替代纯字符计数，同时校验确定性排序与动态字符串禁令以保护 KV-Cache 前缀命中率；CI 硬门禁直接锚定按 `deploy/build.json` 分区固化的制品双桶绝对上限（`tools` / `skills` 配比容差校验和为 `1.0`，默认 `0.85` / `0.15`，`skills` 桶内进一步拆分 `repoStatic` 与 `fetchedUpstream` 独立子上限）及每包固定绝对上限 `packageBudgets`（弹性公式 `B_base + k * tool_count` 仅作 Day 2 初始定额推导参考，不作为 CI 自动上浮公式）。
3. **精确归因与本地快速反馈**：CI 与本地命令输出精确到 `pkg -> file -> tool/skill -> field` 的 Top-N 占用及 `Baseline vs PR Delta`，联动检查 TS 包（`forge-plugin-skills-manager`）`scripts/build.mjs` 与 `lib/` 一致性及 Bundle tarball 一致性。
4. **纯离线防盲删评审闭环**：在 `.agents/skills/review-forge-pr/SKILL.md` 中新增路由条目，挂载 **6 项可证伪的 Pass/Fail 结构化审计条例（5 项 P1 阻塞 + 1 项 P2 建议）**；配套 `>= 15 条` CI 离线高频工具调用黄金回归集（覆盖全部 9 包与 `>= 3` 组易混淆工具对），不依赖任何线上遥测数据。
5. **限期清零与绝对零豁免门禁**：`2026-12-26T00:00:00+08:00` 起启动存量整改，`2027-01-10T23:59:59+08:00` 截止；到期后常规发版与热修统一硬阻断、无任何豁免清单或例外通道，超标时 `build-employee-package.mjs` 整包构建失败（退出码 `1`）。

## Non-Goals

1. **不治理运行期上下文**：`tool_result` 返回体大小、长对话历史截断、按需加载的 `SKILL.md` 正文及其同目录侧载文件（如 `references/*.md`）不在本次门禁的硬拦截范围内（冷层正文仅提供非阻塞软告警提示）。
2. **不改造 DSH 宿主运行时**：不在本次整改窗口内实现宿主侧 `defer_loading` 或动态工具路由（仅在 IR 中预留 `loadingTier` 字段，且在宿主正式支持前一律按 100% resident 计费）。
3. **不建设集中式模拟宿主（Fake Host）与外部 AST 解析器**：不维护独立的 DSH 模拟运行时，不在根目录零依赖脚本中引入第三方 JS/TS AST 解析器或外部 BPE Tokenizer。
4. **不依赖线上遥测与主观文案评审**：不接入线上调用成功率/重试率回传；Review Skill 不做开放式语言风格打分，仅做可证伪的结构化契约检查。

## Technical Plan

### 1. 四层解耦架构总览

门禁系统采用零外部依赖的 Node ESM（`>=24.22.3 <25`）脚本体系，拆分为四个职责隔离的层级，并在 PR 静态态与发版 Post-Fetch 态复用同一套 Meter 与 Policy 引擎：

```mermaid
flowchart LR
    subgraph Packages["常驻资产源（9 个工具包 + repoStatic / fetchedUpstream SKILL.md）"]
        RC["./resident-context 纯导出\ndescribeResidentContext()"]
        APPLY["apply(ctx)\n消费同一份 spec + 挂 handler"]
        SKILL["repoStatic: packages/*/skills/*/SKILL.md\nfetchedUpstream: egm / ppt-report Post-Fetch"]
        RC --> APPLY
    end

    subgraph Gate["根目录门禁脚本 scripts/check-resident-context.mjs"]
        COL["1. Collector\n直接 import(./resident-context)\n+ 扫描制品 SKILL.md"]
        IR["2. Normalized IR（内存/构建期临时产物）\nresident-context.manifest.json（不入库）\n(loadingTier / schemaHash / manifestHash)"]
        MTR["3. Offline Meter\nweighted-v1(码点级) + 参数唯一率\n+ KV-Cache 稳定性检查"]
        POL["4. Policy Engine\nconfig/resident-context-budget.json\nconfig/resident-context.baseline.json（入库）"]
        COL --> IR --> MTR --> POL
    end

    subgraph Hooks["工程门禁与离线防盲删闭环"]
        STATIC["check:static & 本地 CLI\nTop-N 归因 + Matched-Set Delta"]
        PKG["build-employee-package.mjs\nPost-Fetch 按 deploy/build.json 校验\n超标整包构建失败(exit 1)"]
        TEST["CI 离线单测\nruntimeSchemaHash === manifestSchemaHash\n+ >=15 条黄金回归集"]
        REV[".agents/skills/review-forge-pr\n6 项条例（5 P1 + 1 P2）"]
    end

    RC --> COL
    SKILL --> COL
    POL --> STATIC
    POL --> PKG
    IR --> TEST
    APPLY --> TEST
    POL --> REV
```

### 2. Collector 与单包纯导出契约（`./resident-context`）

- **导出方（9 个插件包）**：`forge-plugin-devops-workbench`、`forge-plugin-gitee`、`forge-plugin-devops`、`forge-plugin-skills-manager`、`forge-plugin-market`、`forge-plugin-wps`、`forge-plugin-experts`、`forge-plugin-xiaoyuan`、`forge-core-policy`。
- **导出契约**：每个包在 `package.json` 的 `"exports"` 中暴露 `"./resident-context"`（ESM 指向 `./src/resident-context.mjs`，TS 包 `forge-plugin-skills-manager` 指向 `./lib/resident-context.js`；其 `scripts/build.mjs` 已通过 `readdir(source)` 自动编译宿主侧 `src/*.ts`，无需改动构建脚本，直接执行重生成 `lib/` 即可），导出无副作用纯函数：
  ```js
  // 返回值纯 JSON 可序列化，禁止依赖 ctx / env / 文件系统 / 网络 / Date / Math.random
  export function describeResidentContext() {
    return {
      schemaVersion: 1,
      packageName: '@heluo/forge-plugin-xxx',
      tools: [
        {
          name: 'tool_name',
          loadingTier: 'resident',       // 'resident' | 'deferred' | 'conditional'
          registrationMode: 'static',    // 'static' | 'conditional'
          sourceFile: 'src/tools.mjs',   // 仅用于归因定位，不参与任何哈希
          description: '...',
          parameters: { type: 'object', properties: { ... }, required: [...] }
        }
      ]
    };
  }
  ```
- **`loadingTier × registrationMode` 合法组合矩阵与保守计费不变量**：
  | `loadingTier` | `registrationMode` | 是否合法 | 当前计费系数（宿主支持 `defer_loading` 前） |
  |---|---|---|---|
  | `resident` | `static` | 合法 | **100% resident** |
  | `conditional` | `conditional` | 合法（如 `forge-plugin-experts`） | **100% resident**（按最坏情况全量常驻集合 worst-case union 计费） |
  | `deferred` | `static` / `conditional` | 预留合法 | **100% resident**（禁止借标签提前降载） |
  | `resident` | `conditional` | 非法（校验报错退出码 `1`） | — |

  **硬不变量**：在 DSH 宿主正式启用 `defer_loading` 并经集成测试验证前，门禁对所有合法组合一律按 **100% resident** 计入预算；`registrationMode: 'conditional'` 插件在 `describeResidentContext()` 中声明最坏情况全量常驻工具集合（worst-case union），其单测在启用该条件分支的极简桩环境下断言实际注册工具名集合 ⊆ manifest 且每个已注册工具的 `runtimeSchemaHash === manifestSchemaHash`。
- **单一事实源（Single Source of Truth）**：包内 `apply(ctx)` 或 `build*Tools()` 必须直接 `import { describeResidentContext }`，消费同一份工具声明对象并挂载本地 `handler` 后调用 `ctx.tools.register(...)`，禁止手写两份重复 schema。
- **防绕过机制（主防线 + 辅助 Lint）**：
  1. **主防线（CI 离线运行期 Schema 哈希与白名单对账）**：由于 DSH 运行时 `ctx.tools.register(def)` 仅接收 `{ name, description, parameters }`（不含 `loadingTier` / `registrationMode`），各包在 `node --test` 单测中使用极简桩对象拦截所有 `ctx.tools.register(def)` 调用，执行两项硬断言：（a）**白名单守卫**：禁止注册未在 `describeResidentContext()` 中声明的工具名；（b）**Schema 哈希对账**：对实际注册列表按工具名排序后计算 `runtimeSchemaHash`（载荷 `{ name, description, parameters }`），断言 `runtimeSchemaHash === manifestSchemaHash`。
  2. **辅助 Lint（零依赖静态覆盖扫描）**：`scripts/check-resident-context.mjs` 递归扫描仓库 `packages/*/src`（TS 包仅扫 `src/` 避免与 `lib/` 重复计数，由 `packages/forge-plugin-skills-manager/scripts/check-generated.mjs` 保证 `src/` 与 `lib/` SHA-256 一致），匹配 `/\b(?:ctx\.tools|tools(?:Svc|Service)?)\.register\(/`（同时覆盖 `ctx.tools.register(...)` 与 `forge-plugin-devops-workbench/src/index.mjs` 所用的 `toolsSvc.register(...)` 等别名）但未声明 `./resident-context` 导出的包并直接报错（不引入外部 AST 解析器，定位为防止新包漏接入的低成本守卫）。
- **TS 编译产物防过期**：`forge-plugin-skills-manager` 的 `./resident-context` 指向 `lib/resident-context.js`；因 `packages/forge-plugin-skills-manager/scripts/build.mjs` 已通过 `readdir(source)` 自动编译宿主侧 `src/*.ts`（排除前端/类型/zip 黑名单），新增 `src/resident-context.ts` 后无需修改 `build.mjs`，仅需运行 `node packages/forge-plugin-skills-manager/scripts/build.mjs` 重生成 `lib/` 并通过 `packages/forge-plugin-skills-manager/scripts/check-generated.mjs` SHA-256 校验；`check:static` 严格排在 `check:skills-manager` 之后执行 `check-resident-context.mjs`。
- **`SKILL.md` 双段采集与 Fail-Closed 契约**：
  - 复用 `scripts/check-skills.mjs` 新增导出的 `parseFrontmatter`、`PERSONAL_PATH` 与 `discoverPackageSkills(root)`（排除 `.agents/skills/`）；遇到缺失 frontmatter、空 `name`/`description` 或非法 YAML 直接 fail-closed 报错（退出码 `1`）。
  - **PR 静态源码段**（`pnpm run check:context`，纯离线）：采集仓库内静态 `packages/*/skills/*/SKILL.md`（归入 `skills.repoStatic` 子桶，排除 `.agents/skills/` 研发自用目录及 `references/*.md` 按需冷层侧载文件）。
  - **发版 Post-Fetch 制品段**（`scripts/build-employee-package.mjs`）：在 `desktopExtensions` 构建循环完成 `fetch-egm-upstream.mjs`（落盘至 `join(staging, 'egm-upstream')`，布局为 `skills/<name>/SKILL.md`）与 `fetch-ppt-report-upstream.mjs`（落盘至 `join(staging, 'ppt-report-upstream')`，布局为快照根目录单文件 `SKILL.md`）后，按显式布局契约 `fetchedSkillDirs: Array<{ bundle, dir, layout: 'skills-subdir' | 'root-skill' }>` 采集并断言每个已启用上游 bundle 至少命中 `>= 1` 份 `SKILL.md`（命中为 `0` 或拉取失败均直接 fail-closed 中止构建，避免因目录形态差异漏采 `ppt-report`），归入 `skills.fetchedUpstream` 子桶执行最终预算断言。

### 3. Normalized IR 与离线 Meter 引擎

- **规范化中间表示（IR）与入库基线分离**：
  - `resident-context.manifest.json` 仅为 Collector 产出的**内存对象/构建期临时 IR（不入库）**，包含 `toolPackages` 与 `skillBundles` 两类规范化集合（不混用同一 map）。
  - 唯一入库的快照文件为 `config/resident-context.baseline.json`（格式见 §4）。
- **零依赖规范化 `stableStringify` 与双层哈希契约**：
  - `stableStringify(value)` 严格规则：
    1. 对象键按 UTF-16 code unit 字典序排序（`a < b ? -1 : a > b ? 1 : 0`，严禁使用受系统 locale 影响的 `localeCompare`）；
    2. 丢弃对象中值为 `undefined` 的属性；
    3. 数组保持原序，遇到 `undefined` 元素直接抛出错误（退出码 `2`）；
    4. 遇到 `NaN`、`Infinity`、`-Infinity` 直接抛出错误（严禁静默转为 `null`）；`-0` 归一化为 `0`。
  - **两类哈希分工明确**（均显式排除 `sourceFile`）：
    - **`schemaHash`**：工具载荷为 `{ name, description, parameters }`，技能载荷为 `{ name, description }`，取 `sha256(stableStringify(payload))` 十六进制摘要。用于运行期单测 `runtimeSchemaHash === manifestSchemaHash` 对账。
    - **`manifestHash`**：单包工具清单载荷为按 `name` 排序的 `[{ name, loadingTier, registrationMode, description, parameters }]`，技能包载荷为按 `name` 排序的 `[{ name, description }]`，取 `sha256(stableStringify(payload))`。用于基线追踪与 KV-Cache 漂移检测。
- **版本锁定离线加权 Token 估算器（`estimatorVersion: 'weighted-v1'`）**：
  - 作用对象为经 `stableStringify` 序列化后的单条工具 JSON（`{ name, description, parameters }`）或单条技能 JSON（`{ name, description }`）。
  - **码点级字符分类**：强制使用 Unicode 码点迭代（`for (const ch of serialized)` + `ch.codePointAt(0)`，严禁使用会拆分 UTF-16 代理对的 `charCodeAt`）：码点 `<= 0x7F`（ASCII，含 JSON 键名、标点与转义符）计入 `asciiChars`；码点 `> 0x7F`（含 CJK 汉字、全角标点、Emoji 及扩展字符）统一计入 `nonAsciiChars`。
  - **单条目取整求和**：在**单条工具 / 单条技能**粒度执行一次 `Math.ceil`：
    `itemTokens = Math.ceil(asciiChars / 3.5 + nonAsciiChars * 1.2)`
    包级与制品 Profile 级 token 总量为各条目 `itemTokens` 直接整数求和。
- **KV-Cache 前缀稳定性校验（硬失败项）**：
  - **确定性排序**：包内工具列表、参数 `properties` 键序及制品扩展列表必须按 canonical 名称确定性排序；同时约定宿主组装层按 canonical 插件名 + 工具名顺序注册。
  - **动态字符串禁令**：在最终 `stableStringify` 输出字符串上拦截 ISO 时间戳、UUID、`PERSONAL_PATH`（复用 `check-skills.mjs` 规则）与未展开模板占位符 `${...}`；单进程连续两次调用 `describeResidentContext()` 断言 `manifestHash` 100% 一致；在 `tests/resident-context-gate.test.mjs` 中保留 1 个切换 `TZ=UTC` 与不同 `cwd` 的轻量子进程一致性 smoke check。
- **参数唯一率指标（非阻塞优化提示，含零分母保护）**：
  - 对每个工具包，聚合该包全部工具的顶层参数名，排除高频通用参数白名单（`id`、`query`、`limit`、`offset`、`format`、`cursor`）后统计 `totalParamCount` 与 `uniqueParamNames`：
    - 若 `totalParamCount === 0`，直接返回 `1.0` 并在报告标注 `N/A (no non-allowlisted params)`，严禁产生 `NaN`；
    - 否则计算 `paramUniquenessRatio = uniqueParamNames / totalParamCount`（断言 `Number.isFinite`），低于 `0.6` 时输出非阻塞优化提示。

### 4. Policy 引擎、真实拓扑 Profile 与 15 天绝对冻结机制

- **按 `deploy/build.json` 真实拓扑划分的制品 Profile 与分区计费矩阵**：
  | 仓库包 / 制品扩展 | `deploy/build.json` 真实归属 | 分区 (`networkZones`) | 计入哪类预算 |
  |---|---|---|---|
  | `forge-plugin-gitee`、`forge-plugin-devops` | 嵌套于 `forge-engineering-bundle`（在 `desktopExtensions`） | `common`（全员） | 计入 `office`/`dev` Profile `tools` 桶 + 各自 `packageBudgets` |
  | `forge-engineering-bundle/skills/*` | 嵌套于 `forge-engineering-bundle`（在 `desktopExtensions`） | `common`（全员） | 计入 `office`/`dev` Profile `skills.repoStatic` 子桶 |
  | `forge-core-policy` | 嵌套于 `forge-enterprise-bundle`（底座必装） | `common`（全员） | 计入 `office`/`dev` Profile `tools` 桶 + `packageBudgets` |
  | `forge-plugin-skills-manager` | 独立扩展（在 `desktopExtensions`） | `common`（全员） | 计入 `office`/`dev` Profile `tools` 桶 + `packageBudgets` |
  | `forge-plugin-xiaoyuan` | 独立扩展（在 `desktopExtensions`） | `office` | 计入 `office` Profile `tools` 桶 + `packageBudgets` |
  | `forge-plugin-egm`、`forge-plugin-ppt-report` | 独立扩展（在 `desktopExtensions`，构建期 Post-Fetch 拉取 `SKILL.md`） | `common`（全员） | Post-Fetch 阶段计入 `office`/`dev` Profile `skills.fetchedUpstream` 子桶 |
  | `forge-plugin-devops-workbench`（含 `skills/req-clarify/SKILL.md`）、`forge-plugin-experts` | 在 `disabledExtensions`（默认禁用；`experts` 标为 `dev` 区） | `common` / `dev` | 工具独立强制执行 `packageBudgets` 与基线棘轮，`req-clarify/SKILL.md` 纳入 `skillBundles` 执行 `maxSingleSkillTokens` 与基线棘轮但暂不计入 `office`/`dev` 的 `repoStaticSkillsMaxTokens`；Profile 校验实时读取 `deploy/build.json`，一旦取消禁用则工具与技能均自动计入对应分区 Profile |
  | `forge-plugin-market` | 不在 `desktopExtensions`（独立插件） | — | 强制执行 `packageBudgets`、KV-Cache 与基线棘轮；若未来加入 `desktopExtensions` 则自动计入 Profile |
  | `forge-plugin-desktop-actions` | 独立扩展（在 `desktopExtensions`） | `common` | 已核查含 0 处 `ctx.tools.register(...)` 与 0 个 `SKILL.md`（零常驻开销） |

- **配置文件精确 Schema（`config/resident-context-budget.json`）**：
  ```json
  {
    "schemaVersion": 1,
    "mode": "bootstrap",
    "estimatorVersion": "weighted-v1",
    "deadline": "2027-01-10T23:59:59+08:00",
    "pendingMigrationPackages": [
      "forge-plugin-skills-manager",
      "forge-plugin-gitee",
      "forge-plugin-devops",
      "forge-plugin-devops-workbench",
      "forge-plugin-market",
      "forge-plugin-experts",
      "forge-plugin-xiaoyuan",
      "forge-plugin-wps",
      "forge-core-policy"
    ],
    "bucketRatios": {
      "tools": 0.85,
      "skills": 0.15
    },
    "profiles": {
      "office": { "maxTokens": null, "repoStaticSkillsMaxTokens": null, "fetchedUpstreamSkillsMaxTokens": null },
      "dev": { "maxTokens": null, "repoStaticSkillsMaxTokens": null, "fetchedUpstreamSkillsMaxTokens": null }
    },
    "packageBudgets": {
      "forge-plugin-skills-manager": null,
      "forge-plugin-gitee": null,
      "forge-plugin-devops": null,
      "forge-plugin-devops-workbench": null,
      "forge-plugin-market": null,
      "forge-plugin-experts": null,
      "forge-plugin-xiaoyuan": null,
      "forge-plugin-wps": null,
      "forge-core-policy": null
    },
    "maxSingleToolTokens": null,
    "maxSingleSkillTokens": null,
    "coldSkillBodySoftWarnTokens": 4000,
    "paramUniquenessWarnThreshold": 0.6
  }
  ```
  - **状态机与配置硬约束**：
    1. `bucketRatios` 必须同时满足 `0 < tools < 1 && 0 < skills < 1` 且 `Math.abs(tools + skills - 1.0) <= 1e-9`（否则退出码 `2`）；分桶整数上限取整规则固化为：`toolsCap = Math.floor(maxTokens * bucketRatios.tools)`，`skillsCap = maxTokens - toolsCap`（保证两者之和严格等于 `maxTokens`）；且 `repoStaticSkillsMaxTokens + fetchedUpstreamSkillsMaxTokens <= skillsCap`（否则退出码 `2`）。
    2. **预算固化与迁移列表解耦（消除 Phase 2–3 状态机死锁）**：
       - **预算正整数硬约束（严禁用 `0` 占位）**：未固化预算字段仅在 `mode: "bootstrap"` 且 `now <= deadline` 时允许为 `null`；一旦切换为 `mode: "enforced"`（Day 2 PR-1b 切换）或超过截止时刻 `now > deadline`（即 `2027-01-11T00:00:00+08:00` 起），任何 `null` / `<= 0` 预算值一律按配置非法返回**退出码 `2`**。
       - **`pendingMigrationPackages` 窗口期单调收缩约束**：窗口期内（`now <= deadline`，含 `2027-01-10T23:59:59+08:00` 当秒及 `mode: "enforced"` 的 Phase 2–3）允许 `pendingMigrationPackages` 非空，但必须严格满足单调收缩不变量 `currPending ⊆ prevPending`（禁止向列表新增或回填包，违背返回**退出码 `1`**）；超过截止时刻 `now > deadline`（或 Phase 4 最终清零验收）时，非空 `pendingMigrationPackages` 一律按配置非法返回**退出码 `2`**。
    3. `packageBudgets` 为 CI 硬门禁唯一单包绝对上限真源（Day 2 推导初始定额时可参考 `B_base + k * tool_count`，但 CI 仅校验 `packageBudgets` 中的正整数绝对值，禁止随 `tool_count` 自动上浮）。
- **入库基线文件精确 Schema（`config/resident-context.baseline.json`，工具包与技能包结构分离）**：
  ```json
  {
    "schemaVersion": 1,
    "estimatorVersion": "weighted-v1",
    "generatedAt": "2026-12-27T00:00:00+08:00",
    "toolPackages": {
      "forge-plugin-skills-manager": {
        "totalTokens": 0,
        "manifestHash": "<sha256>",
        "items": [
          { "id": "...", "tokens": 0, "schemaHash": "<sha256>" }
        ]
      }
    },
    "skillBundles": {
      "forge-engineering-bundle": {
        "sourceType": "repoStatic",
        "totalTokens": 0,
        "manifestHash": "<sha256>",
        "items": [
          { "id": "issue-delivery", "tokens": 0, "schemaHash": "<sha256>" }
        ]
      }
    },
    "profiles": {
      "office": { "toolsTokens": 0, "repoStaticSkillsTokens": 0, "staticTotalTokens": 0 },
      "dev": { "toolsTokens": 0, "repoStaticSkillsTokens": 0, "staticTotalTokens": 0 }
    }
  }
  ```
  - 注：`generatedAt` 仅为审计元信息，不参与任何哈希、KV-Cache 或基线等值校验；PR 静态段（`check:context`）100% 离线复现 `profiles.*.staticTotalTokens` 与 `repoStaticSkillsTokens`，Post-Fetch 段（`build-employee-package.mjs`）叠加 `fetchedUpstream` 后校验 `repoStatic + fetchedUpstream <= skillsCap` 与 `staticTotal + fetchedUpstream <= maxTokens`。
- **窗口期状态机、Matched-Set Delta 与到期绝对冻结行为**：
  | 阶段 / 状态 | `mode` & `now` | `pendingMigrationPackages` | 增量棘轮（`merge-base`） | 绝对上限（`packageBudgets` / `profiles`） |
  |---|---|---|---|---|
  | Phase 1a 骨架落地（Day 1） | `bootstrap`，`now <= deadline` | 列出全部 9 个待迁入包 | 仅 PR-1a 首次落盘 `baseline.json`（含 `skillBundles`）时允许 `--allow-initial-baseline` | 仅校验已填入的非 `null` 上限 |
  | Phase 1b 全量摸底固化（Day 2） | 切换 `enforced`，`now <= deadline` | 仍列出 9 个待迁入包（按单调收缩规则逐步移除） | 本地一次性只读摸底全量 9 包后，将所有正整数预算写入 `budget.json` 并切换 `enforced`（**禁止**使用 `--allow-initial-baseline`） | 全部预算字段必须为正整数（`null`/`<= 0` exit `2`） |
  | Phase 2–3 迁移压降（Day 3–13） | `enforced`，`now <= deadline` | 逐包单调收缩（`currPending ⊆ prevPending`） | **按 Profile 隔离的 Matched-Set Delta**：对每个既有活跃包与技能包（`prevActive ∩ currActive`）严格要求 `newTokens <= prevTokens`；本 PR 新迁入包满足 `addedPackages === removedFromPending`；对每个分区 Profile `P ∈ {office, dev}` 独立要求 `delta(P.staticTotalTokens) <= sum(observedTokens(pkg) for pkg ∈ addedPackages ∩ enabledPackages(P))`（迁入禁用/独立或仅属 `office` 的包对 `dev` Profile 贡献 `0` 允许增量，且允许同 PR 同步压缩既有活跃包） | 存量高于上限时打印剩余天数与字段级缺口（增量仍硬阻断） |
  | Phase 4 收口（Day 14–15） | `enforced`，`now <= deadline` | 必须为空 `[]` | 全量 9 包 + `skillBundles` 严格单调不增 | 全量 9 包与双分区 Profile 必须达标 |
  | 到期后绝对冻结（`2027-01-11T00:00:00+08:00` 起） | `enforced`，`now > deadline` | 必须为空 `[]`（非空 exit `2`） | 全量严格单调不增（或经 CODEOWNERS 同步在同 Profile 内调低腾出方 `packageBudgets` 实现净零和） | **全量硬阻断（exit `1`），零豁免、无 P0 热修例外通道** |

  - **时间基准与浅克隆防绕过**：CI 默认使用 Runner UTC 时钟与闭区间截止时刻 `deadline`（`2027-01-10T23:59:59+08:00`）比对（`now <= deadline` 为窗口期内，`now > deadline` 进入绝对冻结）；`--now <ISO-8601>` 仅限单测与历史 tag 重建 CI 注入（必须含明确时区偏移，否则 exit `2`）；CI 必须确保 `merge-base` 可达（`fetch-depth: 0` 或显式拉取 base sha），除显式 `--allow-initial-baseline`（仅限 PR-1a `bootstrap` 模式）外 `--base-ref` 不可解析一律 **fail-closed（exit `2`）**；仓库当前尚未配置 `CODEOWNERS`，由 PR-1a 新建 `.github/CODEOWNERS` 将 `config/resident-context-*.json` 纳入审批保护。
  - **制包入口同步硬阻断精确签名与调用点**：由于 `scripts/build-employee-package.mjs` 的 `export function buildEmployeePackage(input)` 为**严格同步函数**（而 `check-resident-context.mjs` 内部使用异步 `import()`），严禁在其中直接调用 `async` 门禁函数（否则将产生未 await 的 Promise 导致静默绕过）。应在 `for (const { role, package: packageName, networkZones, disabled } of desktopExtensions ?? [])` 循环完成（此时 `join(staging, 'egm-upstream')` 与 `join(staging, 'ppt-report-upstream')` 已落盘）之后、`assertNoSecretValues` 之前，通过与 `defaultPptReportUpstream` 同构的同步子进程包装器调用：
    `(input.residentContextGateImpl ?? assertResidentContextBudgetSync)({ root, desktopExtensions, fetchedSkillDirs, now })`
    默认实现经 `execFileSync(process.execPath, [CHECK_RESIDENT_CONTEXT_SCRIPT, '--post-fetch', '--json'], { input: JSON.stringify(...) })` 同步执行（支持测试注入 `residentContextGateImpl`）；任一已启用 Profile（含 `fetchedUpstream`）或待打包插件超标时，立即抛出 `EmployeePackageError('RESIDENT_CONTEXT_EXCEEDED', ...)`，由 `build-employee-package.mjs` 顶层捕获并以**退出码 `1`**中止整包构建（**严禁静默剔除超标核心插件**）。

### 5. 防“一味删除”的离线质量对冲闭环

由于无法获取线上运行数据，所有质量防线均部署在本地与 CI 离线阶段：

1. **冷热分层写法规范（`docs/engineering/resident-context-finops-conventions.md`，编号 `CORP-DSH-ENG-006`）**：
   - **常驻热层**（进入 `ctx.tools.register(...)` / `SKILL.md` frontmatter）：仅保留“何时调用（动作+对象）”、“何时不要调用（反面边界）”与最小强类型参数契约。
   - **按需冷层**（不计入常驻预算）：长示例、多步骤工作流与排错指南下沉至 `SKILL.md` 正文（设置 `coldSkillBodySoftWarnTokens: 4000` 非阻塞软告警）；推荐在工具参数校验失败时于结构化错误载荷中返回精确字段约束（JIT Schema Hints），对冲热层精简带来的重试风险。
2. **Review Skill 6 项可证伪审计条例（5 项 P1 阻塞 + 1 项 P2 建议）**：
   - 在 `.agents/skills/review-forge-pr/SKILL.md` 的 `## 按改动面路由` 表中新增一行：
     - 改动面：`ctx.tools.register(...)`、`resident-context.*`、`packages/*/skills/*/SKILL.md` frontmatter、`config/resident-context-budget.json`
     - 必查真源：`docs/engineering/resident-context-finops-conventions.md`
   - 审查必须逐项核对以下 **6 项 Pass/Fail 确定性哨兵**：
     1. **禁 Schema 退化（P1 阻塞 · Review Skill 核验）**：禁止新增 `payload: string` / `args: object` / 无属性自由对象来吞并原有强类型参数；
     2. **保反面边界（P1 阻塞 · Review Skill 核验）**：删除既有 `Do NOT` / `不要` / `仅在` 等防误调约束时，必须有等价替代约束，否则拦截；
     3. **保技能触发完整性（P1 阻塞 · Review Skill 核验）**：`SKILL.md` frontmatter 的 `description` 必须同时包含清晰动作与作用对象，禁止掏空挪入正文；
     4. **禁动态逃逸（P1 阻塞 · 自动单测拦截）**：`runtimeSchemaHash === manifestSchemaHash` 与未声明工具名白名单单测必须存在且通过；
     5. **禁跨字段复读（P2 建议 · Review Skill 核验）**：工具 `description` 与参数 `description` 不得整段复制粘贴；
     6. **附精确增量归因（P1 阻塞 · 自动脚本输出校验）**：PR 检查输出必须附带 `pkg -> file -> tool/skill -> field` 的 `Baseline vs PR Delta` 摘要。
3. **离线高频工具调用黄金回归集（`tests/resident-context-golden.test.mjs`）**：
   - 维护 **`>= 15 条`** 脱敏高频用户意图与预期工具/参数契约断言，**必须覆盖全部 9 个工具包及至少 3 组易混淆工具对的反面边界校验**，随 `node --run test:unit` 运行。

### 6. 向后兼容边界（整改窗口策略）

- **整改窗口默认保持既有工具名不变**：本次 15 天压降主线为“导出 `./resident-context` + 冷热分层精简冗余描述与共享参数契约 + 哈希对账”，**不将破坏性工具合并/改名及“非驻留别名分发层”纳入本次关键路径**（因为 DSH 宿主是否允许派发未注册工具名尚未经运行时实测验证）。
- **未来若独立立项执行工具合并/改名（Expand-Migrate-Contract 前置条件）**：
  1. 必须先通过 DSH 宿主运行时实测确认未注册别名派发可行；
  2. 同步更新 `forge-core-policy` 与各包 `cordis.patch.yml` 的工具白名单（过渡期双写并设定明确 Contract 退场日期）；
  3. 同步更新 UI 渲染层（如 `forge-plugin-skills-manager` 的 `query-tool-rows.ts`）支持新旧工具名双解码，并修正对应 `SKILL.md` 正文引用。

### 7. 本地开发者体验与 CLI 规范

在根 `package.json` 新增 `check:context` 脚本（`node scripts/check-resident-context.mjs`）：

| 参数 | 说明与适用边界 |
|---|---|
| （无参数） | 全量检查全部 9 包与仓库静态 `SKILL.md`，按 `deploy/build.json` 校验所有启用 Profile 静态上限与单包上限，输出 Top-N 归因与 Matched-Set Delta。CI `check:static` 必须使用此全量模式。 |
| `--pkg <package-dir>` | 仅用于本地开发单包快速反馈（如 `--pkg forge-plugin-skills-manager`），跳过全局 Profile 双桶汇总；**当环境变量 `CI=true` 时传入 `--pkg` 直接报错（退出码 `2`）**。 |
| `--profile <office\|dev>` | 仅输出指定分区的 Profile 汇总。 |
| `--json` | 输出机器可读 JSON 报告（PR 静态段显式标注 `scope: "static"`，Post-Fetch 段标注 `scope: "post-fetch"`）。 |
| `--base-ref <git-ref>` | 指定基线对比 git ref（CI 默认 `origin/main` 或 `merge-base`），不可解析时 fail-closed（退出码 `2`）。 |
| `--allow-initial-baseline` | 仅允许 PR-1a（Day 1）首次建基线在 `origin/main` 尚无 `baseline.json` 时放行（须与 `mode: "bootstrap"` 配合，否则退出码 `2`；Day 2 PR-1b 切换 `enforced` 时禁止使用）。 |
| `--update-baseline` | 刷新本地 `config/resident-context.baseline.json`（CI 强制单调不增 + Matched-Set Delta + CODEOWNERS 校验）。 |
| `--post-fetch` | 发版 Post-Fetch 制品段模式，从 stdin 读取 `{ root, desktopExtensions, fetchedSkillDirs, now }` JSON 载荷（其中 `fetchedSkillDirs` 每项显式声明 `{ bundle, dir, layout: 'skills-subdir' \| 'root-skill' }` 并断言每项命中 `>= 1` 份 `SKILL.md`），叠加 `fetchedUpstream` 上游技能校验（供 `build-employee-package.mjs` 经 `execFileSync` 同步调用）。 |
| `--now <ISO-8601>` | 注入含时区偏移的确定性时间基准，仅限单测与历史 tag 重建 CI 使用（无时区偏移则退出码 `2`）。 |

- **退出码规范**：`0` = 全部门禁通过；`1` = 策略违规（预算超标 `RESIDENT_CONTEXT_EXCEEDED`、基线倒退、向 `pendingMigrationPackages` 新增/回填包、KV-Cache 违规、畸形 frontmatter、`resident + conditional` 非法组合或未声明导出包）；`2` = 配置/环境错误（`bucketRatios` 不满足 `0 < tools, skills < 1` 或和不为 `1.0`、`CI=true` 传 `--pkg`、`enforced`/到期后存在 `null`/`<= 0` 预算、到期后 `now > deadline` 存在非空 `pendingMigrationPackages`、`--base-ref` 不可解析、非法 `--now` 或 `stableStringify` 遇到 `NaN`/`Infinity`）。

## Alternatives Considered

### 1. 集中式 Fake Host 模拟运行全量插件 `apply(ctx)`

- **方案机制**：在根 `scripts/` 下维护一套轻量模拟 DSH 宿主，模拟 `forgeEnterpriseBase`、`policy`、`sessions`、`nacos` 等上下文对象，逐一拉起全部插件的 `apply(ctx)` 以拦截 `ctx.tools.register(...)`。
- **作者否决**：维护一套独立模拟宿主会在 1–2 年内演变为第二套脆弱运行时，任何上游插件新增宿主依赖都会打断门禁脚本；改为各包导出无副作用 `./resident-context` + CI 离线局部 `runtimeSchemaHash === manifestSchemaHash` 对账，在零全局 mock 债的前提下达到同等采集精度。

### 2. 以纯 AST / 正则静态扫描替代 `./resident-context` 导出

- **方案机制**：不改动各插件包代码，仅在根目录脚本中引入第三方 JS/TS AST 解析器或正则扫描源码中的 `ctx.tools.register(...)` 调用参数。
- **作者否决**：仓库 9 个包存在 TS 编译产物、辅助函数拼装、对象展开与条件分支，纯静态扫描极易漏报/误报且易被动态拼接绕过；同时 Node 24 无内置完整 JS/TS AST 解析器，引入第三方 parser 违反根目录零外部依赖约束。正文仅保留字面量扫描作为低成本辅助 lint，主防线交由运行期 `runtimeSchemaHash === manifestSchemaHash` 与白名单守卫承担。

### 3. 双轨采集过渡（5 个构造包导出 `./resident-context`，3 个内联包由单测产出 Manifest）

- **方案机制**：仅要求已有 `build*Tools` 的 5 个包导出 `./resident-context`，对 `forge-plugin-experts`、`forge-plugin-xiaoyuan`、`forge-core-policy` 3 个内联注册包改由其单测吐出临时文件给门禁读取。
- **作者否决**：3 个内联包总计仅 4 个工具，抽离为 `./resident-context` 改造成本可控；双轨模式会导致仓库存在两套采集口径并重新引入 mock 债，因此统一在整改窗口内全部 9 包落地 `./resident-context` 纯导出。

### 4. 全局单一字符数上限或引入外部离线 BPE Tokenizer

- **方案机制**：要么仅按纯字符数设全局共享红线，要么在根目录引入第三方 `tiktoken` / BPE tokenizer 精确分词。
- **作者否决**：纯字符数无法区分 ASCII/JSON（约 3.5 chars/token）与非 ASCII/CJK（约 1.2 tokens/char）的显著差异，且单一共享池会导致大工具包挤占 `SKILL.md` 触发描述；引入外部 BPE tokenizer 则违反根目录零外部依赖 ESM 约束。因此采用版本锁定的零依赖码点级加权估算器 `weighted-v1` + 制品级双桶隔离 + 每包固定绝对上限。

### 5. 相对基线压降比例或动态公式自动放行

- **方案机制**：要求存量包按统一百分比削减，或在 CI 中以线性/亚线性公式（如 `B_base + k * tool_count`）随工具数自动放宽单包预算。
- **作者否决**：按统一比例一刀切会惩罚本已精简的单工具包；以工具数为自变量的动态公式在 CI 中会诱导通过拆分工具来“刷预算”。因此 CI 硬门禁直接锚定每包与 Profile 的固定绝对 token 上限，弹性公式仅作 Day 2 初始定额推导参考。

### 6. 到期后保留豁免清单、72h TTL 租约或 P0 热修棘轮通道

- **方案机制**：2027-01-10 到期后允许受保护 `hotfix/*` 分支或短期 TTL 租约在超标情况下临时绕过存量红线发版。
- **作者否决**：任何豁免清单、租约状态机或例外分支都会削弱清零约束并增加离线门禁状态复杂度；明确采用到期后绝对冻结策略，常规发版与热修统一硬阻断，新增常驻内容须在同一 PR 内同 Profile 压缩腾挪。

### 7. 依赖线上遥测回传与主观文案 AI 评审把关描述质量

- **方案机制**：将 `manifestHash` 绑定至线上模型调用遥测以监测重试率，同时在 Review Skill 中引入开放式 AI 文案质量评分。
- **作者否决**：当前环境无法拿到线上数据，线上遥测不可落地；开放式文案评审会制造持续的“评审税”与标准漂移。质量兜底全部收敛至纯离线侧（冷热分层规范 + JIT Schema Hints 推荐 + Review Skill 6 项可证伪审计条例 + `>= 15 条` 离线黄金回归集）。

## Detailed Implementation

以下为唯一完整实现清单，按整改窗口依赖顺序排列（不含实现代码；尚未新建的文件路径保留反引号以避免触发 `check-docs.mjs` 死链校验）。

### 阶段 1（Phase 1，Day 1–2）：门禁骨架、配置、CI 核验与评审规范

1. **新增 `scripts/lib/resident-context-meter.mjs`**
   - **变更内容**：实现零依赖 `stableStringify`（UTF-16 键序、拒绝 `NaN`/`Infinity` 及数组 `undefined`）、双层 SHA-256 哈希（`schemaHash` 与 `manifestHash`，均排除 `sourceFile`）、`weighted-v1` 码点级加权 token 估算器（`Math.ceil(asciiChars / 3.5 + nonAsciiChars * 1.2)`）、带通用参数白名单与零分母保护的 `paramUniquenessRatio` 计算、以及 KV-Cache 前缀稳定性静态检查。
   - **变更原因**：将计量与稳定性逻辑独立为零依赖纯函数库，便于单测覆盖及版本锁定。
2. **新增 `scripts/lib/resident-context-policy.mjs`**
   - **变更内容**：读取 `config/resident-context-budget.json` 与 `origin/main`（`--base-ref`）的 `config/resident-context.baseline.json`，执行 `mode` 状态机校验、`bucketRatios` 容差与 `Math.floor` 闭环取整、`repoStatic` / `fetchedUpstream` 技能子桶校验、Matched-Set Delta 棘轮、`pendingMigrationPackages` 过渡白名单、`deadline`（RFC 3339）与 `--now` 判定，以及 `pkg -> file -> tool/skill -> field` Top-N 归因报告。
   - **变更原因**：使 `check:static` 与 `build-employee-package.mjs` 复用同一套硬门禁判据。
3. **修改 `scripts/check-skills.mjs`**
   - **变更内容**：将既有的 `parseFrontmatter` 与 `PERSONAL_PATH` 改为命名导出（遇缺失/非法 YAML 或空 `name`/`description` 直接 fail-closed 报错，退出码 `1`），并新增导出 `discoverPackageSkills(root)` 仅扫描 `packages/*/skills/*/SKILL.md`（排除 `.agents/skills/` 与 `references/*.md`），不改变原有 `discoverSkills()` 与 `checkSkills()` 行为。
   - **变更原因**：复用单一 YAML frontmatter 解析器与个人路径正则，严格隔离员工制品技能与研发自用技能。
4. **新增 `scripts/check-resident-context.mjs`**
   - **变更内容**：根目录零依赖 CLI 入口，执行 `packages/*/src` 辅助 lint 扫描、动态 `import()` 已迁入包的 `describeResidentContext()`、汇总仓库静态 `SKILL.md`；支持 `--pkg`（`CI=true` 时退出码 `2`）、`--profile`、`--json`、`--base-ref`、`--allow-initial-baseline`、`--update-baseline`、`--post-fetch`、`--now` 与退出码 `0`/`1`/`2`；同时导出同步包装器 `assertResidentContextBudgetSync({ root, desktopExtensions, fetchedSkillDirs, now })`（内部经 `execFileSync` 调用 `--post-fetch`）。
   - **变更原因**：作为统一采集器、CI 入口及同步制包脚本的无 Promise 泄露调用入口。
5. **新增 `config/resident-context-budget.json` 与 `.github/CODEOWNERS`（拆分为 PR-1a / PR-1b）**
   - **变更内容**：**PR-1a（Day 1）**以 `mode: "bootstrap"`（未固化预算为 `null`）并配合 `--allow-initial-baseline` 落地骨架，同时新建 `.github/CODEOWNERS`（经核查仓库当前尚无该文件）将 `config/resident-context-*.json` 纳入审批保护；**PR-1b（Day 2）**在本地一次性只读摸底全量 9 个工具包与技能基线后，填入全部正整数绝对上限（含 `repoStatic`/`fetchedUpstream` 技能子上限）并切换 `mode: "enforced"`（禁止使用 `--allow-initial-baseline`）。
   - **变更原因**：消除 `bootstrap` 标志与 `enforced` 模式冲突，确保预算配置受 CODEOWNERS 保护且杜绝 `0` 占位符绕过。
6. **新增 `config/resident-context.baseline.json`**
   - **变更内容**：按 §4 Schema（`toolPackages` 与 `skillBundles` 分离）在 PR-1a 落盘初始基线（含 `skillBundles` 静态技能快照与空 `toolPackages`），后续随 Phase 2–3 各包迁入逐步填充 `toolPackages`。
   - **变更原因**：支撑窗口期内基于 `merge-base` 的按 Profile 隔离 Matched-Set Delta 增量零膨胀棘轮校验。
7. **修改 `package.json`（并核验 `scripts/ci-classify-changes.mjs` fail-closed 路由）**
   - **变更内容**：在 `package.json` 新增 `"check:context": "node scripts/check-resident-context.mjs"`，并将 `node scripts/check-resident-context.mjs` 串入 `check:static`（严格排在 `check:skills-manager` 与 `scripts/check-skills.mjs` 之后）；确认 `config/resident-context-*.json` 保持在 `scripts/ci-classify-changes.mjs` 的 `DSH_L1_SAFE_INPUTS` 与 `isIsolatedNonPlatformPath` **之外**（使其天然 fail-closed 触发 `test_suite: 'full'` 与 `dsh_mode: 'rehearsal'`，切勿误加入 L1 白名单）。
   - **变更原因**：确保静态检查顺序正确，且修改预算或基线配置时 CI 强制走全量校验。
8. **修改 `scripts/build-employee-package.mjs`**
   - **变更内容**：保持 `buildEmployeePackage(input)` 严格同步签名，紧接 `for (const { role, package: packageName, networkZones, disabled } of desktopExtensions ?? [])` 循环完成（上游 `egm-upstream` 与 `ppt-report-upstream` 已落盘至 `staging`）之后、`assertNoSecretValues` 之前，调用 `(input.residentContextGateImpl ?? assertResidentContextBudgetSync)({ root, desktopExtensions, fetchedSkillDirs, now })`；超标抛出 `EmployeePackageError('RESIDENT_CONTEXT_EXCEEDED', ...)` 并由顶层捕获以退出码 `1` 退出。
   - **变更原因**：严格对齐 `build-employee-package.mjs` 同步控制流与 `*Impl` 测试注入约定，落实 Post-Fetch 制品段硬门禁。
9. **新增 `docs/engineering/resident-context-finops-conventions.md`**
   - **变更内容**：编写受控工程规范（含标准 `## 文档信息` 表头，分配唯一编号 `CORP-DSH-ENG-006`；按 `docs/DOCUMENT-REGISTER.md` §2 维护规则，有正文文档不在台账新增登记行），定义冷热分层写法、JIT Schema Hints 错误提示推荐、`./resident-context` 契约规范与 6 项可证伪 Pass/Fail PR 审计条例（5 P1 + 1 P2）。
   - **变更原因**：为 `.agents/skills/review-forge-pr/SKILL.md` 与开发者提供唯一可引用的条款真源并通过 `check-docs.mjs`。
10. **修改 `.agents/skills/review-forge-pr/SKILL.md`**
    - **变更内容**：在 `## 按改动面路由` 表新增路由行，将改动面 `ctx.tools.register(...)`、`resident-context.*`、`packages/*/skills/*/SKILL.md`、`config/resident-context-budget.json` 指向 `../../../docs/engineering/resident-context-finops-conventions.md`。
    - **变更原因**：确保所有触碰常驻上下文的 PR 强制触发 6 项防盲删审计条例。
11. **修改 `docs/README.md`、`docs/design/README.md` 并刷新 `scripts/ci/docs-lane-manifest.json`**
    - **变更内容**：在 `docs/README.md` 工程规范目录登记 `docs/engineering/resident-context-finops-conventions.md`；在 `docs/design/README.md` 同步本设计文档编号 `CORP-DSH-DESIGN-042` 与版本 `V1.4.0`；执行 `node scripts/ci/check-docs-lane-guard.mjs --print-manifest > scripts/ci/docs-lane-manifest.json` 刷新文档车道清单。
    - **变更原因**：满足 `scripts/check-docs.mjs` 与 `scripts/ci/check-docs-lane-guard.mjs` 完整性校验。
- **阶段 1 验收命令**：`pnpm check:docs && node scripts/ci/check-docs-lane-guard.mjs && pnpm run check:context`（预期退出码 `0`）。

### 阶段 2（Phase 2，Day 3–6）：`forge-plugin-skills-manager` 标杆改造

12. **修改 `packages/forge-plugin-skills-manager/package.json`**
    - **变更内容**：在 `exports` 中新增 `"./resident-context": "./lib/resident-context.js"`。
    - **变更原因**：向根目录门禁脚本暴露编译后的无副作用纯声明入口。
13. **新增 `packages/forge-plugin-skills-manager/src/resident-context.ts` 并运行 `scripts/build.mjs` 重生成 `lib/`**
    - **变更内容**：集中定义该包全部聊天工具的纯 JSON schema 声明并导出 `describeResidentContext()`；按冷热分层原则压降冗余描述与重复参数（保持既有工具名不变，目标参数唯一率 `>= 0.60` 且压降后不超 `packageBudgets['forge-plugin-skills-manager']`）；运行 `node packages/forge-plugin-skills-manager/scripts/build.mjs` 自动编译生成 `lib/resident-context.js`（无需修改 `build.mjs`）。
    - **变更原因**：建立首个 TS 包单一事实源，并确保 `packages/forge-plugin-skills-manager/scripts/check-generated.mjs` 文件清单与 SHA-256 严格一致。
14. **修改 `packages/forge-plugin-skills-manager/src/query-tools.ts` 与 `packages/forge-plugin-skills-manager/src/action-tools.ts`（同步重生成 `lib/`）**
    - **变更内容**：改为从 `./resident-context` 导入工具声明对象并挂载本地 handler 注册，消除重复手写 schema；在参数校验失败路径补充精确 JIT Schema Hints 错误提示。
    - **变更原因**：彻底消除声明与运行时注册漂移风险。
15. **修改 `packages/forge-plugin-skills-manager/spec/query-tools.case.mjs` 与 `packages/forge-plugin-skills-manager/compat/query-tools-native.case.mjs`**
    - **变更内容**：更新精简后的契约断言，增加运行期 `runtimeSchemaHash === manifestSchemaHash` 与未声明工具名白名单校验用例；将 `forge-plugin-skills-manager` 从 `config/resident-context-budget.json` 的 `pendingMigrationPackages` 中移除并更新 `baseline.json`。
    - **变更原因**：锁定标杆包防绕过闭环（本次不改名工具，无需改动 `query-tool-rows.ts` 双解码）。
- **阶段 2 验收命令**：`pnpm run check:skills-manager && pnpm run check:context -- --pkg forge-plugin-skills-manager && pnpm run check:context`（预期退出码 `0`）。

### 阶段 3（Phase 3，Day 7–13）：其余 7 个工具包与仓库静态 `SKILL.md` 全量纳管与压降

16. **`forge-plugin-gitee`（隶属 `forge-engineering-bundle`）**
    - **涉及文件**：修改 `packages/forge-plugin-gitee/package.json`、`src/index.mjs`、`src/gitee-actions.mjs`、`test/host-contract.test.mjs`，新增 `src/resident-context.mjs`。
    - **变更内容**：抽离全部 Gitee 工具纯 spec 至 `src/resident-context.mjs` 并暴露 `./resident-context`；`index.mjs` 消费同一份 spec 并压降冗余文案；在 `test/host-contract.test.mjs` 增加 `runtimeSchemaHash === manifestSchemaHash` 与白名单断言；从 `pendingMigrationPackages` 移除。
17. **`forge-plugin-devops`（隶属 `forge-engineering-bundle`）**
    - **涉及文件**：修改 `packages/forge-plugin-devops/package.json`、`src/index.mjs`、`test/patch-mount.test.mjs`，新增 `src/resident-context.mjs`。
    - **变更内容**：抽离全部 DevOps 工具纯 spec 至 `src/resident-context.mjs` 并暴露 `./resident-context`；`buildDevopsTools` 消费同一份 spec 并压降；在 `test/patch-mount.test.mjs` 增加离线 Schema 哈希与白名单对账；从 `pendingMigrationPackages` 移除。
18. **`forge-plugin-devops-workbench`（`disabledExtensions` 独立纳管）**
    - **涉及文件**：修改 `packages/forge-plugin-devops-workbench/package.json`、`src/index.mjs`（`toolsSvc.register(def)` 注册入口）、`src/tools.mjs`、`src/domains/requirement/tools.mjs`、`skills/req-clarify/SKILL.md`，新增 `src/resident-context.mjs` 及注册哈希对账单测。
    - **变更内容**：汇总抽离 `src/tools.mjs` 与 `src/domains/requirement/tools.mjs` 中的工作台工具纯 spec 至 `src/resident-context.mjs` 并暴露 `./resident-context`；压降工具 schema 与 `skills/req-clarify/SKILL.md` frontmatter；补齐离线 Schema 哈希与白名单单测；从 `pendingMigrationPackages` 移除。
19. **`forge-plugin-market`（非默认桌面扩展，独立单包纳管）**
    - **涉及文件**：修改 `packages/forge-plugin-market/package.json`、`src/index.mjs`，新增 `src/resident-context.mjs` 及注册哈希对账单测。
    - **变更内容**：抽离 `buildMarketTools` 纯 spec 至 `src/resident-context.mjs` 并暴露 `./resident-context`；补齐离线 Schema 哈希与白名单单测；从 `pendingMigrationPackages` 移除。
20. **`forge-plugin-experts`（`disabledExtensions` / `dev` 分区，条件注册）**
    - **涉及文件**：修改 `packages/forge-plugin-experts/package.json`、`src/native-host.mjs`，新增 `src/resident-context.mjs` 及注册哈希对账单测。
    - **变更内容**：将 `native-host.mjs` 中 2 处内联 `ctx.tools.register(...)` 抽离至 `src/resident-context.mjs`（标注 `loadingTier: 'conditional'`、`registrationMode: 'conditional'`，按最坏情况全量常驻集合声明）；单测校验启用分支下的子集与 `runtimeSchemaHash === manifestSchemaHash`；从 `pendingMigrationPackages` 移除。
21. **`forge-plugin-xiaoyuan`（`office` 分区）**
    - **涉及文件**：修改 `packages/forge-plugin-xiaoyuan/package.json`、`src/file-delivery.mjs`，新增 `src/resident-context.mjs` 及注册哈希对账单测。
    - **变更内容**：将 `file-delivery.mjs` 中 `deliver_file` 内联声明抽离至 `src/resident-context.mjs` 并暴露 `./resident-context`；补齐离线 Schema 哈希与白名单单测；从 `pendingMigrationPackages` 移除。
22. **`forge-core-policy`（隶属 `forge-enterprise-bundle`）**
    - **涉及文件**：修改 `packages/forge-core-policy/package.json`、`src/iam-consumer-tools.mjs`、`test/iam-consumer-tools.test.mjs`，新增 `src/resident-context.mjs`。
    - **变更内容**：抽离 `iam-consumer-tools.mjs` 内联工具声明至 `src/resident-context.mjs` 并暴露 `./resident-context`；在 `test/iam-consumer-tools.test.mjs` 增加离线 Schema 哈希与白名单对账；从 `pendingMigrationPackages` 移除。
23. **仓库静态 `SKILL.md` 核查与 Bundle Tarball 同步**
    - **涉及文件**：`packages/forge-engineering-bundle/skills/issue-delivery/SKILL.md`、`packages/forge-engineering-bundle/skills/browser-automation/SKILL.md`，以及受影响的 `forge-engineering-bundle` / `forge-enterprise-bundle` 打包校验。
    - **变更内容**：核查并按需压降上述 frontmatter 至 `maxSingleSkillTokens` 以下（保留清晰动作+对象触发词与反面边界）；重跑 `scripts/check-bundle-tarballs.mjs` 确保 Bundle 产物与源码一致。
- **阶段 3 验收命令**：`pnpm run check:static && node scripts/check-bundle-tarballs.mjs`（预期退出码 `0`）。

### 阶段 4（Phase 4，Day 14–15）：离线回归集、发版干跑与 2027-01-10 硬切换

24. **新增 `tests/resident-context-gate.test.mjs`**
    - **变更内容**：完整覆盖下方强制正负向测试矩阵 `AC-POS-01..05` 与 `AC-NEG-01..12`（含码点级 `weighted-v1`、`stableStringify` 边界、`./resident-context` 纯净性、1 个 `TZ=UTC` + 异目录 `cwd` 子进程 smoke check、动态字符串拦截、畸形 frontmatter、Matched-Set Delta、浅克隆 fail-closed、`CI=true` 禁 `--pkg`、以及 `2027-01-10T23:59:59+08:00` 到期后绝对冻结全分支）。
    - **变更原因**：确保门禁脚本自身逻辑在无外部依赖条件下完全可复跑验证。
25. **新增 `tests/resident-context-golden.test.mjs`**
    - **变更内容**：维护 `>= 15 条` 覆盖全部 9 个工具包高频意图的离线黄金契约断言，包含至少 3 组易混淆工具对的反面边界、必填参数类型与枚举值校验。
    - **变更原因**：在无法获取线上数据的约束下，提供可自动复跑的离线语义退化防线。
26. **修改 `tests/build-employee-package.test.mjs` 与 `tests/skills-standard.test.mjs`**
    - **变更内容**：在 `build-employee-package.test.mjs` 增加 Post-Fetch 阶段超标（含上游 `egm`/`ppt-report` 技能超标）触发 `RESIDENT_CONTEXT_EXCEEDED` 并返回退出码 `1` 的负例测试；在 `skills-standard.test.mjs` 增加 `check-skills.mjs` 导出辅助函数及 `.agents/skills/review-forge-pr/SKILL.md` 新增路由链接有效性的回归校验；确认 `config/resident-context-budget.json` 中 `pendingMigrationPackages` 为空数组 `[]`。
    - **变更原因**：锁定发版阻断、上游技能闭环与 Review Skill 路由链接不退化。
- **阶段 4 验收命令**：`node --run test:unit && pnpm run check:static && pnpm check:docs`（预期退出码 `0`）。

## 验收标准（Acceptance Criteria）

### 1. 全局硬性不变式（G1–G6）

所有阶段与发版候选均必须同时满足以下 6 条可证伪不变式，任一违背即触发 CI / 发版硬阻断：

| 门禁 | 名称 | 可证伪判据 | 离线验证方式 | 失败动作 |
|---|---|---|---|---|
| **G1** | 零外部依赖 | `package.json` 与 `pnpm-lock.yaml` 零新增第三方依赖；`scripts/check-resident-context.mjs` 与 `scripts/lib/resident-context-*.mjs` 仅引用 Node 内置模块与仓库内模块 | 检查依赖 diff 并静态扫描上述脚本 `import` 语句 | 退出码非 `0`，硬阻断合并 |
| **G2** | 纯离线零遥测 | `pnpm run check:context` 与全量单测在完全断网环境下可独立跑通，零 HTTP/DNS/Socket 出站、零线上遥测依赖，端到端耗时 `<= 5s` | 断网环境下运行 `pnpm run check:context && node --test tests/resident-context-*.test.mjs` | 退出码非 `0`，硬阻断合并 |
| **G3** | 窗口与时区严格绑定 | 整改窗口锁定为闭区间 `[2026-12-26T00:00:00+08:00, 2027-01-10T23:59:59+08:00]`（`now <= deadline` 为窗口期内，`now > deadline` 即 `2027-01-11T00:00:00+08:00` 起为绝对冻结）；`--now` 缺时区偏移直接报错 | 固定时钟边界测试（`deadline` 当秒、`deadline + 1s` 与无时区输入） | 越界或非法时区退出码 `1` / `2` |
| **G4** | 绝对冻结零豁免 | 到期后不存在任何豁免清单、TTL 租约、P0 热修例外通道或 `--skip`/`--waive`/`--force` 绕过参数；`CI=true` 禁止 `--pkg` | 扫描 CLI 参数定义与配置 schema，并注入绕过参数执行负向测试 | 退出码 `1` / `2`，硬阻断合并与制包 |
| **G5** | KV-Cache 确定性与防绕过 | 连续两次运行及 `TZ=UTC` + 切换 `cwd` 子进程冒烟测试输出 `manifestHash` 100% 字节一致；全部 9 包单测验证 `runtimeSchemaHash === manifestSchemaHash` 与白名单守卫 | 运行 `tests/resident-context-gate.test.mjs` 与各包单测 | 任意漂移或未声明工具即失败 |
| **G6** | 默认失败关闭（Fail-Closed） | 缺失/损坏配置或基线、`bucketRatios` 不满足 `0 < tools, skills < 1` 或和不为 `1.0`、`enforced`/到期后存在 `null`/`<= 0` 预算、到期后（`now > deadline`）存在非空 `pendingMigrationPackages`、`--base-ref` 不可解析、畸形 frontmatter 一律非 `0` 退出 | 执行强制负向测试矩阵 `AC-NEG-01..12` | 任何静默跳过或 `exit 0` 均判阻断缺陷 |

### 2. 分阶段退出门禁表（Phase 1–4 Exit Gates）

| 阶段 | 量化退出判据（全部满足方可进入下一阶段） | 必跑验收命令 | 预期退出码 |
|---|---|---|---|
| **阶段 1（Day 1–2）** | 1. PR-1a 完成骨架脚本、初始 `baseline.json`（含 `skillBundles`）、`CORP-DSH-ENG-006` 规范与新建 `.github/CODEOWNERS` 落盘，并刷新 `scripts/ci/docs-lane-manifest.json`；<br>2. PR-1b（Day 2）完成全量 9 包本地只读摸底并切换 `mode: "enforced"`（禁止 `--allow-initial-baseline`），9 包 `packageBudgets`、双分区 `profiles`（含 `repoStatic`/`fetchedUpstream` 子上限）、`maxSingleToolTokens`、`maxSingleSkillTokens` 全部固化为正整数；<br>3. `config/resident-context-*.json` 受 `.github/CODEOWNERS` 保护且未加入 `DSH_L1_SAFE_INPUTS`；<br>4. `check-docs.mjs` 与 `check-docs-lane-guard.mjs` 零报错。 | `pnpm check:docs && node scripts/ci/check-docs-lane-guard.mjs && pnpm run check:context` | `0` |
| **阶段 2（Day 3–6）** | 1. `forge-plugin-skills-manager` 导出 `./resident-context` 并运行 `scripts/build.mjs` 重生成 `lib/`（无需改动 `build.mjs`）；<br>2. `packages/forge-plugin-skills-manager/scripts/check-generated.mjs` SHA-256 校验与 `tsc --noEmit` 通过；<br>3. `skills-manager` 满足 `totalTokens <= packageBudgets['forge-plugin-skills-manager']` 且 `paramUniquenessRatio >= 0.60`（消除 Issue #1323 的 `0.42` 冗余告警）；<br>4. `runtimeSchemaHash === manifestSchemaHash` 与白名单单测通过；<br>5. 已从 `pendingMigrationPackages` 移除。 | `pnpm run check:skills-manager && pnpm run check:context -- --pkg forge-plugin-skills-manager && pnpm run check:context` | `0` |
| **阶段 3（Day 7–13）** | 1. 其余 7 个工具包全部导出 `./resident-context` 并通过各自 `runtimeSchemaHash === manifestSchemaHash` 与白名单单测；<br>2. 仓库静态 `SKILL.md` 全部满足 `maxSingleSkillTokens` 与 `repoStaticSkillsMaxTokens`；<br>3. `pendingMigrationPackages` 清零（`length === 0`）；<br>4. `check-bundle-tarballs.mjs` 通过。 | `pnpm run check:static && node scripts/check-bundle-tarballs.mjs` | `0` |
| **阶段 4（Day 14–15）** | 1. 强制测试矩阵 `AC-POS-01..05` 与 `AC-NEG-01..12` 100% 通过；<br>2. `tests/resident-context-golden.test.mjs` `>= 15 条`（覆盖全部 9 包 + `>= 3` 组易混淆工具对）100% 通过；<br>3. `build-employee-package.test.mjs` 验证同步 Post-Fetch 阶段（含 `egm`/`ppt-report`）超标必抛 `RESIDENT_CONTEXT_EXCEEDED` 且退出码 `1`；<br>4. 全量 9 包及 `office`/`dev` 双分区 Profile 全部达标，零 P0/P1 未决项。 | `node --run test:unit && pnpm run check:static && pnpm check:docs` | `0` |

### 3. 强制正负向测试矩阵（Mandatory Test Matrix）

全部 17 条用例必须为纯离线自动化测试，在断网环境下可一键复现：

| 用例 ID | 类型 | 关联门禁 | 输入 / 前置条件 | 预期行为 | 退出码 |
|---|---|---|---|---|---|
| **AC-POS-01** | 正向 | G1, G2 | 断网环境 + `mode: "enforced"` + 全量 9 包与 `repoStatic` 均 `<=` 上限且 `delta <= 0` | 输出 Top-N 归因与 `scope: "static"` JSON 报告，零出站请求，耗时 `<= 5s` | `0` |
| **AC-POS-02** | 正向 | G3 | 注入 `--now 2027-01-10T23:59:59+08:00`（`now <= deadline`）与 `--now 2027-01-11T00:00:00+08:00`（`now > deadline`）且全量达标 | 正确区分窗口期末尾（含当秒）与绝对冻结期，达标输入均通过 | `0` |
| **AC-POS-03** | 正向 | G5 | 同一提交连续执行 2 次 + 子进程 `TZ=UTC` 切换非仓根 `cwd` 执行 1 次 | `manifestHash` 与 `schemaHash` 100% 字节一致 | `0` |
| **AC-POS-04** | 正向 | Phase 2–3 | 迁移 PR 将包 `pkg` 移出 `pendingMigrationPackages`（`currPending ⊆ prevPending`），既有活跃包 `delta <= 0` 且各分区 Profile `P` 满足 `delta(P.staticTotalTokens) <= sum(observedTokens(x) for x ∈ added ∩ enabledPackages(P))`（含同 PR 压缩既有包及迁入非 `dev` 包时 `dev` 允许增量为 `0`） | 按 Profile 隔离的 Matched-Set Delta 校验通过，允许渐进迁入 | `0` |
| **AC-POS-05** | 正向 | §3 边界 | 工具全部参数命中通用白名单（`totalParamCount === 0`）或含 Emoji/CJK 扩展 B 码点 | `paramUniquenessRatio` 返回 `1.0`（标 `N/A`）不产 `NaN`；码点迭代不双倍计费 | `0` |
| **AC-NEG-01** | 负向 | G4, Phase 2 | 单包 / 单工具 / 单技能 / Profile 总量超出绝对上限 **`+1 token`**（`now > deadline`） | 阻断并精确打印 `pkg -> file -> tool/skill -> field` 超限差值 | `1` |
| **AC-NEG-02** | 负向 | G4, §4 | PR 将既有包增加 `+1 token` 并同步篡改本分支 `baseline.json`，或窗口期内向 `pendingMigrationPackages` 新增/回填包 | CI 基于 `--base-ref origin/main` 拦截基线倒退或破坏单调收缩 | `1` |
| **AC-NEG-03** | 负向 | Phase 2–3 | 迁移包 `pkg` 的 PR 夹带既有包 `Q` 增加 `+1 token`（或迁入 `office` 专属包时夹带 `dev` Profile 膨胀） | 按 Profile 隔离的 Matched-Set Delta 识别膨胀并阻断 | `1` |
| **AC-NEG-04** | 负向 | G5 | 修改某包运行期 `ctx.tools.register` 的 `description` 1 个字符，或偷偷多注册 1 个未声明工具 | 对应包单测 `runtimeSchemaHash === manifestSchemaHash` 或白名单守卫失败 | `1` |
| **AC-NEG-05** | 负向 | G5 | 工具描述注入 ISO 时间戳、UUID、个人路径或未展开 `${...}` 占位符 | KV-Cache 静态检查拦截 | `1` |
| **AC-NEG-06** | 负向 | §2 | 工具声明非法组合 `loadingTier: 'resident'` + `registrationMode: 'conditional'` | 契约校验直接拒绝 | `1` |
| **AC-NEG-07** | 负向 | G6, §2 | `SKILL.md` 缺失 frontmatter、空 `description` 或非法 YAML | `parseFrontmatter` fail-closed 报错 | `1` |
| **AC-NEG-08** | 负向 | Post-Fetch | `build-employee-package.mjs` 在同步 Post-Fetch 拉取 `egm`/`ppt-report` 后触发 `fetchedUpstream` 或 Profile 超标 | 同步抛出 `EmployeePackageError('RESIDENT_CONTEXT_EXCEEDED')`，整包构建中止且不静默剔除插件 | `1` |
| **AC-NEG-09** | 负向 | G4, G6 | 传入未知绕过参数（`--waive`/`--skip`/`--force`）或在 `CI=true` 下传入 `--pkg` | 直接拒绝执行 | `2` |
| **AC-NEG-10** | 负向 | G6, §4 | `bucketRatios` 不满足 `0 < tools, skills < 1` 或和不为 `1.0`，或 `enforced`/到期后存在 `null`/`<= 0` 预算，或到期后（`now > deadline`）存在非空 `pendingMigrationPackages` | 配置校验直接拒绝 | `2` |
| **AC-NEG-11** | 负向 | G6, §3 | `--base-ref` 在浅克隆下不可解析（无 `--allow-initial-baseline`），或 `--now` 缺时区偏移，或 spec 含 `NaN`/`Infinity` | 全部 fail-closed 报错 | `2` |
| **AC-NEG-12** | 负向 | G1, G2 | 门禁脚本引入未声明第三方依赖或单测桩捕获任意出站网络调用 | 依赖检查 / 离线断网测试直接失败 | 非 `0` |

### 4. 回滚与 Go/No-Go 签核判据

- **回滚触发条件**：（1）门禁脚本在断网 CI 环境出现非预期崩溃；（2）合规基线因计量器/解析器缺陷出现误杀（**严禁**通过临时豁免掩盖，必须回滚修复后重跑全量门禁）；（3）相同输入出现非确定性哈希漂移（违背 G5）。
- **回滚方式**：按阶段反序 `git revert` 对应 PR（阶段 4 → 阶段 3 → 阶段 2 → 阶段 1），回滚后立即验证 `pnpm run check:static && pnpm check:docs` 通过。
- **Go / No-Go 签核**：
  - **Go**：G1–G6 全部通过、阶段 1–4 退出门禁证据齐备、`AC-POS-01..05` 与 `AC-NEG-01..12` 100% 通过、依赖 diff 为空新增、`pendingMigrationPackages` 为空 `[]`、无待决 P0/P1 阻断项。
  - **No-Go**：存在任一未闭环阻断项、任一负向用例缺失、引入在线遥测或外部依赖、或存在任何冻结期豁免通道。
