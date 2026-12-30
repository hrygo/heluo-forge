# 常驻上下文 FinOps 规范

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-ENG-006 |
| 文档名称 | 常驻上下文 FinOps 规范 |
| 版本 | V1.0.0 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | hrygo |
| 负责 | hrygo |
| 审核 | 待定 |
| 批准 | 待定 |
| 适用范围 | 仓库内全部注册聊天工具的插件包、随员工制品分发的 `SKILL.md` frontmatter 及相关门禁配置 |
| 最后更新 | 2026-12-26 |
| 编制依据 | [常驻上下文 FinOps 门禁设计](../design/resident-context-finops-gate.md)（CORP-DSH-DESIGN-042） |
| 关联文档 | [issue #1323](https://github.com/hrygo/heluo-forge/issues/1323)、[研发三插件常驻上下文开发规范与治理方案](engineering-plugins-token-conventions.md)（CORP-DSH-ENG-007） |
| 门禁 | 配套 `scripts/check-resident-context.mjs` 与 `.agents/skills/review-forge-pr/SKILL.md` 执行；设计依据见 [CORP-DSH-DESIGN-042](../design/resident-context-finops-gate.md) |

## 1. 冷热分层写法

1. **常驻热层**（进入 `ctx.tools.register(...)` / `toolsSvc.register(...)` 或 `SKILL.md` frontmatter）：仅保留触发条件（动作+对象）、反面边界（`Do NOT` / `不要` / `仅在`）与最小强类型参数契约。
2. **按需冷层**（不计入常驻预算）：长示例、多步骤工作流与排错指南下沉至 `SKILL.md` 正文（`coldSkillBodySoftWarnTokens: 4000` 为非阻塞软告警）；工具参数校验失败时推荐在结构化错误载荷中返回精确字段约束（JIT Schema Hints）。

## 2. `./resident-context` 单一事实源契约

- 凡注册聊天工具的包必须在 `package.json` 的 `exports` 中暴露 `"./resident-context"`，导出无副作用纯函数 `describeResidentContext()`（返回值纯 JSON 可序列化，禁止依赖 `ctx`、环境变量、文件系统、网络、`Date` 或 `Math.random`）。
- 运行时注册入口必须消费同一份声明对象，禁止手写两份重复 schema；每个包须具备离线单测验证 `runtimeSchemaHash === manifestSchemaHash` 与未声明工具名白名单守卫。
- 合法组合仅限 `resident:static`、`conditional:conditional`、`deferred:static`、`deferred:conditional`；宿主支持按需延迟加载前一律按 100% resident 计费。

## 3. PR 评审 6 项可证伪审计条例（Pass / Fail）

1. **禁 Schema 退化（P1 阻塞 · Review Skill 核验）**：禁止新增 `payload: string`、`args: object` 或无属性自由对象来吞并原有强类型参数。
2. **保反面边界（P1 阻塞 · Review Skill 核验）**：删除既有 `Do NOT` / `不要` / `仅在` 等防误调约束时，必须有等价替代约束，否则拦截。
3. **保技能触发完整性（P1 阻塞 · Review Skill 核验）**：`SKILL.md` frontmatter 的 `description` 必须同时包含清晰动作与作用对象，禁止掏空挪入正文。
4. **禁动态逃逸（P1 阻塞 · 自动单测拦截）**：`runtimeSchemaHash === manifestSchemaHash` 与未声明工具名白名单单测必须存在且通过。
5. **禁跨字段复读（P2 建议 · Review Skill 核验）**：工具 `description` 与参数 `description` 不得整段复制粘贴。
6. **附精确增量归因（P1 阻塞 · 自动脚本输出校验）**：PR 检查输出必须附带 `pkg -> file -> tool/skill -> field` 的 `Baseline vs PR Delta` 摘要。
