# 研发三插件常驻上下文开发规范与治理方案

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-ENG-007 |
| 文档名称 | 研发三插件常驻上下文开发规范与治理方案 |
| 版本 | V1.0.0 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 负责 | 研发域插件维护组（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 适用范围 | `@heluo/forge-plugin-gitee`、`@heluo/forge-plugin-devops`、`@heluo/forge-plugin-devops-workbench` 的全部模型工具、随包 `SKILL.md` 及对应评审门禁 |
| 最后更新 | 2026-12-30 |
| 编制依据 | [常驻上下文 FinOps 规范](resident-context-finops-conventions.md)（CORP-DSH-ENG-006）、[常驻上下文 FinOps 门禁设计](../design/resident-context-finops-gate.md)（CORP-DSH-DESIGN-042）、[DSH 插件高阶规范](dsh-plugin-conventions.md)（CORP-DSH-ENG-003） |
| 关联文档 | [DOP 工作台多人并行开发规约](../design/plugins/forge-devops-workbench-dev-guide.md)、[DevOps 接入详细设计](../design/plugins/forge-devops.md)、[Gitee 接入详细设计](../design/plugins/forge-gitee.md) |
| 门禁 | 配套 `node scripts/check-resident-context.mjs`、`tests/resident-context-golden.test.mjs` 与 `.agents/skills/review-forge-pr/SKILL.md` 6 项反劣化哨兵执行；`2027-01-11 00:00:00+08:00` 起进入零豁免绝对冻结 |

## 1. 适用范围与预算配额红线

本规范面向参与 `@heluo/forge-plugin-gitee`、`@heluo/forge-plugin-devops` 与 `@heluo/forge-plugin-devops-workbench`（下称“研发三插件”）日常开发与代码评审的全部工程师。三插件是全仓工具常驻 Token 占用最高的业务集群；任意新增工具、参数或描述膨胀都会直接消耗默认 Profile 的共享工具桶（`11,050` tokens 上限），并放大多轮对话成本与首字延迟。

### 1.1 三插件常驻预算配额与治理目标（`weighted-v1`）

| 插件包 | 工具数 | 2026-12-26 基线 | 治理目标区间 | 当前落定上限 / 状态 | 关键结构风险 |
|---|---:|---:|---:|---|---|
| `@heluo/forge-plugin-gitee` | 11 | 4,485 | 3,000–3,500 | **2,929**（已落地，-1,556 / -34.7%） | 11 工具共享 `target`/`changeId`/`confirm`/`body`，须防跨工具复读与大列表回灌 |
| `@heluo/forge-plugin-devops` | 4 | 1,698 | 1,100–1,300 | **1,116**（已落地，-582 / -34.3%） | `forge_devops_artifact_write` 曾独吞 49.8%，须坚持机检规则走 JIT `hint` 下沉 |
| `@heluo/forge-plugin-devops-workbench` | 14 + 2 技能 | 7,056（工具）<br>273（静态技能） | 4,000–4,800（工具）<br>压缩静态技能热层 | **3,426（已落地，-3,630 / -51.4%）**<br>**静态技能 121（-152 / -55.7%）** | 曾由 Top 3 占 62.0% 且 `req-clarify` 冷正文超 4,000；现下线 3 老单步工具（后端无损）并移除 `req-clarify`，单工具峰值降至 780、冷正文 0 告警 |

> 估算公式锁定为 `weighted-v1`：`itemTokens = Math.ceil(asciiChars / 3.5 + nonAsciiChars * 1.2)`。非 ASCII 字符（含中文与全角标点）单字权重约为 ASCII 字符的 4.2 倍，因此描述文案应追求**零废话、零复读、零内部实现路径泄漏**，而非堆砌冗长说明。

## 2. 研发三插件常驻上下文开发铁律（10 条必遵规范）

后续在三插件中新增或修改任何工具、参数与 `SKILL.md` 时，必须逐条满足以下规范；违例项在 CI 静态门禁或 PR 评审阶段直接阻断。

### 2.1 单一事实源与 KV-Cache 前缀确定性（D1）

- **唯一声明源**：所有工具必须经 `./resident-context`（`describeResidentContext()`）无副作用导出，运行时 `apply(ctx)` 消费同一份声明对象；新增工具必须在包内单测通过 `runtimeSchemaHash === manifestSchemaHash` 与白名单守卫。
- **确定性前缀**：工具注册顺序固定（如 `GITEE_TOOLS`、`DEVOPS_TOOLS`、`WORKBENCH_TOOLS`），参数键序固定；**严禁**在 `description` 或参数描述中动态拼入时间戳、分支名、本机路径、随机 ID、会话变量或当前用户名，保障多轮对话命中 Prompt Caching。

### 2.2 三层上下文归属判定与单工具预算红线（D2）

所有文档、示例与契约说明按以下**三层上下文归属判定表**分层放置，严禁将本该留在冷层或 `references/` 的内容塞入常驻上下文：

| 层级 | 载体 | 常驻预算计费 | 允许放置的内容 | 严禁放置的内容 |
|---|---|---:|---|---|
| **L1 常驻热层** | 工具 Schema（`./resident-context`）<br>`SKILL.md` frontmatter（`name` + `description`） | **100% 计入** | ① 极简触发意图（动作 + 对象）；<br>② 负向边界（`Never` / `Do NOT` / 禁越权）；<br>③ 最小强类型参数骨架（键名、`type`、`enum`、`required`） | 长流程教程、多行 JSON 示例、模板清单、字段枚举详述、内部 HTTP 路径、桌面 UI 按钮文案 |
| **L2 按需冷层** | `SKILL.md` 正文（body） | **0 常驻**<br>（> 4,000 软告警） | 核心工作流骨架、短路条件、证据边界与 `references/*.md` 索引指引 | 冗长字段字典、大段 JSON 样例、大表模板对照（避免触碰 4,000 告警） |
| **L3 侧载冷层 + JIT 兜底** | `skills/<name>/references/*.md`<br>工具失败响应的 `hint` 字段 | **0 常驻**<br>（不计入 4,000 告警） | 复杂嵌套参数完整规格与 JSON 样例（如 `artifact_write`、`docgen_sync`、`storygen_sync`）、多步骤操作手册、模板大纲清单、排错与自愈提示 | 不能借下沉 `references/` 删除 L1 的强类型字段或负向边界；独立裸调用工具必须同步配齐报错 JIT `hint` |

- **单工具红线**：新增或重构单个工具建议控制在 **≤ 350 tokens**；超过 **500 tokens** 时必须在 PR 说明中给出必要性论证及冷热分层方案；严禁新增接近或超过全局单工具红线的巨型全能工具。

### 2.3 禁 Schema 退化与黑盒吞并（D3 · P1 阻塞）

- 压降 Token 时**严禁**将原有强类型对象/枚举/数组字段压扁为 `payload: string`、`args: object` 或无属性自由对象（`additionalProperties: true` 例外仅限契约显式声明的联合结构，如 `delivery_gate.criteria`）。
- 必须保留所有核心必填键 `required`、`enum` 词表及 `additionalProperties: false`，并遵守宿主支持的 JSON Schema 子集（不写入 `minimum`/`maximum` 等未支持关键字，边界值在运行期强校验并写入简短文案）。

### 2.4 反面边界不可删减（D4 · P1 阻塞）

- **只读工具**：必须显式声明只读边界与禁止动作（例如 `Never writes`、`Never merges, closes or approves`、`REPO_FACTS_EXTERNAL`）。
- **受控写与本地写工具**：必须显式保留默认拒绝/门禁语义、确认块要求（`confirm{object}` / `confirm{repo,object}`）、防重放语义（`unknown is never retried` / `READBACK_PENDING 不重放`）及禁止越权条款（如严禁传 `human` 代写人工结论、严禁自动合并/关单/推标签/强推/改写历史）。
- **防模型输出污染**：常驻描述中**严禁**写入内部 HTTP 路由路径（如 `/ekb/api/...`、`/rdp/vpgatway/...`）、内部源码文件名或桌面 UI 菜单/按钮词条，防止模型将其混入用户交付文档或 `SKILL.md`（关联 [issue #1323](https://github.com/hrygo/heluo-forge/issues/1323)）。

### 2.5 公共字段原子复用与消除跨字段复读（D5 · P2 告警）

- 同一插件跨工具复用的参数（如 `gitee` 的 `target`/`changeId`/`confirm`/`body`，`devops` 的 `CONFIRM_SCHEMA`，`workbench` 的 `docId`/`reqCode`/`sessionId`）必须抽取为统一短描述常量对象，禁止在各工具里重复书写长段中文说明。
- 顶层 `tool.description` **不得**复读参数 `enum` 值清单或字段级格式细节；反之，参数 `description` **不得**复读顶层职责说明。

### 2.6 用 JIT Schema Hints 替代静态说明书（D6）

- 对于嵌套结构较复杂的写入工具（如 `forge_devops_artifact_write`、`forge_workbench_docgen_sync`、`forge_workbench_storygen_sync`），常驻参数描述仅保留一级字段骨架与必填约束。
- 详细的字段枚举、嵌套键要求与示例必须下沉到参数校验失败或机检失败的结构化返回体中（例如在 `detail`、`problems` / `gaps` 之外附带紧凑 `hint` 字段），实现“正常调用 0 常驻成本，传错参数 1 轮自愈”。

### 2.7 列表与详情读工具的返回体投影规范（D7）

- 凡可能返回多条记录或大段富文本的只读工具，必须提供字段投影参数（如 `gitee` 的 `json`、`workbench` 的 `scope`/`chapterId`/`fields`）与明确条数上限（`limit`/`topK`）或摘要截断（`maxChars`、`compactGetSessionForAgent`）。
- 列表类工具在常驻描述中应简短引导模型按需传投影与 `limit` 控制返回体积；**不得**将完整未裁剪的后台权限表、HTML 原文或重复字段（如 `blocks` 与 `paragraphs` 双份）原样回灌对话上下文。

### 2.8 `SKILL.md` 热摘要与冷正文分层规范（D8）

- 随包交付的 `packages/*/skills/*/SKILL.md` frontmatter `description` 必须同时包含**明确动作 + 目标对象**，单条建议控制在 **≤ 150 tokens**（硬顶 `450`）。
- `SKILL.md` 正文超过 `3,500` tokens 时应主动拆分模板表、字段字典或长示例至同目录 `references/*.md` 按需读取，避免触碰 `coldSkillBodySoftWarnTokens: 4000` 软告警。
- 仓库 `office` / `dev` Profile 静态技能桶共享 `350` tokens 上限；新增或启用携带静态技能的插件前，必须先算清全量启用态静态技能总和。

### 2.9 绝对冻结后的净零挪用与基线纪律（D9）

- `2027-01-11 00:00:00+08:00` 起进入零豁免绝对冻结：单包 `packageBudgets` 与 Profile 桶只允许单调递减；确需新增工具或字段时，必须在同一 PR 内压缩同包或同 Profile 内其他工具腾出等量以上预算（跨包调额须经 CODEOWNERS 审批）。
- 修改工具 Schema 的 PR 必须同步刷新 `config/resident-context.baseline.json` 与 `config/resident-context-budget.json`（只允许收紧，不回退），并在 `tests/resident-context-golden.test.mjs` 补充对应契约与易混淆工具对回归用例。

### 2.10 多人并行开发防冲突规范（D10）

- `forge-plugin-devops-workbench` 处于多业务域并行演进期：在非 `workbench` 特性分支中严禁顺手修改 `packages/forge-plugin-devops-workbench/` 源码；同样，业务域特性分支不得修改其他插件的 `packageBudgets`。
- 业务域新增工具优先遵循[工作台多人并行开发规约](../design/plugins/forge-devops-workbench-dev-guide.md)的“默认只读 + 最小注册行”原则；每新增一个域工具，同步执行 `node scripts/check-resident-context.mjs --pkg forge-plugin-devops-workbench` 核验增量是否在域内自我消化。

## 3. 三插件针对性优化方案

### 3.1 `@heluo/forge-plugin-gitee`（已落地，4,485 → 2,929 tokens，-34.7%）

- **优化手段**：
  1. 抽取精简公共参数片段 `PARAMETERS`（`target`、`changeId`、`confirm`、`body`）与 `TARGET_PROPERTY`，消除 11 个工具间的长段重复定义；
  2. 压缩 3 个读工具（`repository_read`、`issue_read`、`pr_read`）顶层描述中的 `state`/`search`/`limit` 枚举复读，引导模型使用 `json` 本地字段投影与 `limit` 控制返回体，完整保留 `Gitee read envelope`、`1-100`、`CLI default` 及只读/禁合并/禁关单边界；
  3. 压缩 4 个受控写工具（`issue_write`、`pr_write`、`review_publish`、`review_record`）、1 个只读判定工具（`delivery_gate`）及 3 个本地/Git 工具（`delivery_snapshot`、`git_commit`、`git_push`）的冗余描述，保留 `criteria` 四项名与 `取值 pass|fail|unknown` 回归契约、禁止 `human` 入参及防重放边界；
  4. 保持既有 `GITEE_LIST_LIMIT = 100` 与 `json` 字段投影契约不变，不破坏 `enterprise-issue-delivery` 的全量防重查单逻辑。
- **落地结果**：11 个工具全部退出全仓 Top 10 重型榜单，单包总额降至 `2,929` tokens（低于 `3,000–3,500` 目标区间下限）。

### 3.2 `@heluo/forge-plugin-devops`（已落地，1,698 → 1,116 tokens，-34.3%）

- **优化手段**：
  1. 专项重构重型工具 `forge_devops_artifact_write`（846 → 512 tokens，-334）：保留 `data`（`findings`/`criteria`/`items`）与 `meta` 完整强类型结构，将 `clarify`/`plan` 逐字段校验说明书下沉至 `failureOf()` 的结构化 JIT `hint` 字段（配合既有的 `problems`/`gaps` 列表实现一轮自愈）；
  2. 精简 `forge_devops_query`（299 → 215）、`forge_devops_change_context`（164 → 123）、`forge_devops_change_update`（389 → 266）与 `CONFIRM_SCHEMA`，完整保留 `@me` 限制、`REPO_FACTS_EXTERNAL`、`confirm.object === target` 与 `unknown is never retried` 边界。
- **落地结果**：单包总额降至 `1,116` tokens（落入 `1,100–1,300` 目标区间下沿）。

### 3.3 `@heluo/forge-plugin-devops-workbench`（已落地，工具 7,056 → 3,426 tokens，-51.4%；静态技能 273 → 121 tokens，-55.7%）

- **优化手段（无损后端 + 冷热分层）**：
  1. **下线 3 个老单步模型工具并保留后端 100% 无损**：移除已由 4 步工作区替代的 `forge_workbench_doc_render`（1,865）、`forge_workbench_doc_deliver`（355）与 `forge_workbench_template_fetch`（312）常驻工具声明，后端 `service.renderDocument` / `service.deliverDocument` / `service.listTemplates`、`ooxml.mjs` 与全部 HTTP 路由原样保留无损；同步删除已废弃的 `skills/req-clarify/`（消除 `135` 静态热层及 `4,144 > 4,000` 冷正文软告警）。
  2. **重构剩余 14 工具并下沉 JIT `hint`**：抽取跨工具公共参数常量 `SHARED_PARAMS`，精炼 `forge_workbench_docgen_sync`（1,693 → 780）、`forge_workbench_storygen_sync`（597）、`forge_workbench_oa_req_propose`（817 → 446）与 `forge_workbench_kb_search`（506 → 316）等工具描述，彻底清除 `/ekb/api/...`、`/rdp/vpgatway/...` 与桌面按钮中文词条泄漏，保留全部强类型骨架、只读/非外部落库负向边界，并在 `docgen_sync` / `storygen_sync` 失败时返回按 `action` 分发的 JIT 纠错 `hint`。
  3. **压缩双技能热层并抽离 L3 协议参考**：将 `skills/dop-req-docgen/SKILL.md`（138 → 58 tokens）与 `skills/dop-story-split/SKILL.md`（63 tokens）frontmatter 合计压缩至 `121` tokens，完整同步协议下沉至各自 `references/sync-contract.md`（冷正文均 ≤ 3,500 tokens，0 软告警）。
  4. **静态技能桶启用前核对**：两技能热层已压缩至 `121` tokens（较原 `273` 净降 `152`）；未来正式在默认 Profile 解除工作台静态技能禁用时，与 `forge-engineering-bundle`（268）叠加为 `389` tokens，届时按 `CORP-DSH-ENG-006` 走同 Profile 内净零挪用或进一步压缩即可。
- **落地结果**：工作台工具常驻总额降至 `3,426` tokens（显著优于 `4,000–4,800` 目标区间），单工具峰值由 `1,865` 降至 `780`，全包静态技能热层 `121` tokens，参数唯一性比率 `0.83`（高于 `0.60` 阈值），0 违例 0 告警。

## 4. 开发者提交前自检清单

涉及研发三插件任何工具或技能改动时，提交 PR 前按顺序执行以下检查并在 PR 正文附带**四级 Delta 归因表**（`pkg → file → tool/skill → field`）：

```sh
# 1. 本地单包快速计量与告警检查（确认无新告警、单工具未膨胀）
node scripts/check-resident-context.mjs --pkg forge-plugin-gitee --json
node scripts/check-resident-context.mjs --pkg forge-plugin-devops --json
node scripts/check-resident-context.mjs --pkg forge-plugin-devops-workbench --json

# 2. 更新基线并在全量模式下验证 Profile 净增 <= 0
node scripts/check-resident-context.mjs --update-baseline
node scripts/check-resident-context.mjs

# 3. 跑通对应插件单测、黄金回归集与全仓静态/单元测试门禁
node --test tests/resident-context-golden.test.mjs
pnpm check
```

自审逐项核对（对应 `CORP-DSH-ENG-006` 6 项哨兵）：
- [ ] 未将强类型参数退化为 `payload: string` / `args: object`；
- [ ] 所有只读、受控写、防重放与禁越权反面边界完整保留；
- [ ] `SKILL.md` frontmatter 保留清晰动作与对象，冷正文未触发 `> 4000` 告警；
- [ ] `runtimeSchemaHash === manifestSchemaHash` 与白名单单测全绿；
- [ ] 工具 `description` 与参数 `description` 无跨字段整段复读，未暴露内部路由路径或 UI 按钮词条；
- [ ] PR 正文已附 `pkg → file → tool/skill → field` 归因表，并同步更新黄金回归用例。
