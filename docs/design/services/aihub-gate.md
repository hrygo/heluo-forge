# AIHUB 插件与 Skill 上架自动化门禁 CLI 详细设计

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-DESIGN-044 |
| 文档名称 | AIHUB 插件与 Skill 上架自动化门禁 CLI 详细设计 |
| 版本 | V0.9.2 |
| 文档状态 | 评审稿 |
| 密级 | — |
| 编制 | DSH 平台组（代拟） |
| 负责 | 平台组（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-31 |
| 门禁 | G1 索引与上架门禁契约；脱仓离线运行验收；正负向测试矩阵（Node 20.11.0 与 20.20.2 已在 macOS arm64 本机实测，Linux x64 与 Windows 待验） |
| 模块状态 | 仓内实现与脱仓离线验收已完成（AIHUB 企业制品库与真实流水线联调待验） |

> 编制依据：2026-12-30 以 `origin/main` 基线 `948ee8e6` 为准（锁定 DSH `0.3.0-rc.2`、Node `24.22.3`、`pnpm@11.28.5`、`@heluo/forge-enterprise-bundle@0.1.0`、`@heluo/forge-ui@0.1.0`、`esbuild@0.25.0`）、既有校验模块源码、上游 `deepseek-ai/deepseek-harness` `dsh-v0.3.0-rc.2` 与 `dsh-v0.4.0-rc.1` 标签下 `@deepseek-ai/dsh-plugin-market-index` 源码只读核对、[DSH 插件高阶规范（V1.1.0）](../../engineering/dsh-plugin-conventions.md)、[DSH 0.4.0-rc.2 基线升级实施方案（PLAN-052）](../../plans/2026-12-27-dsh-0.4.0-rc.2-upgrade-implementation-plan.md) 及 issue `#1381` 离线探针结论编制；对齐 [需求与场景基线](../../requirements/requirements-baseline.md)（S6、N10）、[平台化拓展指导纲领](../../architecture/platform-extensibility-charter.md)（R2/R4/R7/R8/R12）与 [平台化拓展执行实施方案](../../plans/2026-12-18-platform-extensibility-execution-plan.md)（A 轨）。本文已完成仓内实现、离线单测与脱仓隔离验收，AIHUB 企业制品库推送与真实流水线联调仍待验。
>
> 关联文档：[AIHUB 门禁 CLI 契约（CONTRACT-022）](../../contracts/aihub-gate.md)、[总体架构](../../architecture/platform-architecture.md)、[需求与场景基线](../../requirements/requirements-baseline.md)、[平台化拓展指导纲领](../../architecture/platform-extensibility-charter.md)、[平台化拓展执行实施方案](../../plans/2026-12-18-platform-extensibility-execution-plan.md)、[企业 Artifactory 与原生索引决策](../../architecture/plugin-registry-source-decision.md)、[逐模块设计索引](../README.md)、[插件索引契约（DESIGN-012）](market-index.md)、[轻量市场设计（DESIGN-007）](../plugins/forge-market.md)、[企业底座设计（DESIGN-004）](../plugins/forge-enterprise.md)、[技能管理器设计](../plugins/forge-skills-manager.md)、[常驻上下文 FinOps 门禁设计（DESIGN-042）](../resident-context-finops-gate.md)、[插件统一 UI 框架与公共组件规范（DESIGN-043）](../plugin-ui-framework.md)、[Nacos 技能契约](../../contracts/nacos-skills.md)。

## 1. 结论

本模块为 AI 开发者平台（AIHUB）插件与 Skill 上架流水线提供**纯离线、零外部运行时依赖、可脱离 `heluo-forge` 仓库直接运行**的确定性自动化门禁 CLI（`aihub-gate`），覆盖 `format-1` 索引强校验（`index`）、企业插件包 ADR-34 与安全闭包校验（`plugin`）及 Skill 包归档与内容安全扫描（`skill`）三类门禁。源码层复用本仓既有单一真源模块并抽离纯内存校验内核，构建层通过 `scripts/build-aihub-gate.mjs` 使用仓库既有的 `esbuild` 在系统临时目录与 `.gitignore` 忽略产物目录（如 `dist/aihub-gate/` / `output/aihub-gate/`）动态合成清单、经 `rewriteArchiveModes` 规范可执行权限位并输出**零依赖单文件 `.mjs`（附 SHA-256 摘要）**与**零依赖标准 npm CLI `.tgz`** 两种独立产物，统一面向 Node.js `>=20.11.0` 原生运行，**绝不在仓库 `services/market-index/` 下新增入库的 `package.json`**（遵循 `issue #12` 与 `AGENTS.md §3.2`）。同时补齐 `services/market-index/index-format.mjs` 的 `parseSemver` 修复与 `strictEnterprise` 强校验能力、同步 `DESIGN-012`，并以受控文档 `docs/contracts/aihub-gate.md` 作为外部 CLI/JSON/错误码唯一真源；内网白名单地址与制品库推送路径均作为外部环境配置在流水线注入，不写入本仓库。

## 2. 目标与非目标

### 目标

- 补齐 `services/market-index/index-format.mjs` 的 `parseSemver` 多连字符预发布解析缺陷，并新增企业强校验模式（`strictEnterprise`）与全量诊断收集，同时保持既有 `parseMarketIndex` 宽松行为与离线测试兼容。
- 提供统一 CLI 入口 `services/market-index/aihub-gate.mjs`，支持 `index`、`plugin`、`skill` 三个子命令、确定性 `--json` 报告（`schemaVersion: 1`）与无歧义退出码（`0` / `1` / `2`）。
- 抽离纯内存、无仓库路径耦合且不导入 `node:child_process` 的校验内核（`services/market-index/lib/`），保证仓内门禁、独立交付 CLI 与后续终端本地投稿前体检（issue `#1191`，在构建期静态内联打包）共用同一套规则真源。
- 提供独立产物构建器 `scripts/build-aihub-gate.mjs`，在构建期于系统临时目录动态合成发布用 `package.json` 并打包输出至忽略产物目录（默认 `dist/aihub-gate/` 或 `--output <dir>`，**严禁在仓库 `services/market-index/` 下新增入库的 `package.json`**，严守 `issue #12` 与 `check:repo` 边界），一次构建产出**单文件零依赖 CLI（`aihub-gate.mjs` + `SHA256SUMS.txt`）**与**标准 npm CLI 包（`heluo-aihub-gate-<version>.tgz`）**，并注入默认底座版本与受保护条目/包名快照，使 AIHUB 无需拉取 `heluo-forge` 仓库即可直接嵌入 CI 流水线。
- 支持通过 `--security-rules <rules.json>` 加载外部受控安全规则（遵循 `version: 1, rules: [...]` schema，纯 JSON 解析、零内联自豁免），兼顾开箱底线防护与企业安全规则独立演进。

### 非目标

- **不建设** AIHUB 审批后台、Web UI、HTTP 校验服务、索引生成器、包体托管或写前授权/租约控制面（严守 N10 与 ADR-11/12/13）。
- **不交付**容器镜像或 Dockerfile 方案（独立交付收敛为单文件 `.mjs` 与 npm `.tgz` 两种纯 Node 产物）。
- **不以** Go 或 Node SEA 重写独立二进制（避免脱离 JS 规则真源造成规则漂移或引入 glibc 跨发行版兼容风险）。
- **不修改** DSH 内核、原生插件市场或客户端安装链路（严守 P1）；**不替** AIHUB 执行实时网络连通性探测、Artifactory 凭据校验或企业级全量 SCA 漏洞扫描。
- **不在本阶段**提前实现 [CORP-DSH-PLAN-048](../../plans/2026-12-18-platform-extensibility-execution-plan.md) 后续阶段的 L0 工具目录（`tool-catalog.yaml`）或 L2 MCP 服务（`mcp-service.yaml`）子命令，仅在 CLI 路由与输出 Schema 上保留平滑扩展位。

## 3. 需求、宪法准入与依赖

### 3.1 需求与架构追溯

| 需求 / 决策 / 跟踪单 | 关系 | 说明 |
|---|---|---|
| S6 / N10（[需求基线 §2](../../requirements/requirements-baseline.md#2-范围边界唯一真源)） | 支撑与边界 | AIHUB 维护并托管 `format-1` 索引，本项目不承建审批后台，仅提供契约与离线只读校验门禁 |
| ADR-11 / ADR-12 / ADR-13 | 遵循 | 企业 JFrog Artifactory 为唯一 npm 源；安装由原生插件市场完成；不建后端市场库 |
| ADR-34（[总体架构 §14](../../architecture/platform-architecture.md#14-架构决策记录)） | 强制校验 | `@heluo/forge-*` 独立扩展无条件单向依赖精确版本 `@heluo/forge-enterprise-bundle` 及 `cordis:group` 底座装配门 |
| R2 / R4 / R7 / R8 / R12（[纲领 §4](../../architecture/platform-extensibility-charter.md#4-十二条架构铁律小原-work-平台宪法)） | 落实 | 增量市场优先与发版解耦；凭据零暴露；禁绕过认证与安全策略；为吊销与熔断建立上游准入防线 |
| PLAN-048 A 轨（[执行方案 §1.2](../../plans/2026-12-18-platform-extensibility-execution-plan.md#12-机制落地的ab-双轨现实矩阵诚实对齐底座现状)） | 落地 | 零主壳改造即可闭环的“企业插件市场双网静态索引与门禁 CLI” |
| Epic `#796` / `#797` / `#799` / `#1191` / `#1381` | 承接与协同 | 落地 `#799`，同步补齐 `#797` 遗留的 `index-format.mjs` 强校验；纳入 `#1381` 确立的「发现」页详情来源约束（禁 `repository`、必填插件 `description`、校验 `homepage` 与 `source.registry`）；`skill` 纯函数内核预留给 `#1191` 在构建期静态内联打包复用 |

### 3.2 仓内单一真源复用与适配清单

所有校验逻辑优先复用仓库既有权威模块，严禁复制第二份规则定义；对存在调用边界差异的仓内函数显式注明适配方式：

| 仓内模块 | 类型 | 复用职责 | 适配 / 边界说明 |
|---|---|---|---|
| `services/market-index/index-format.mjs` | 内部模块 | `format-1` 索引基础结构解析与校验 | 本设计补齐 `parseSemver` 修复、全量诊断收集 `inspectMarketIndex` 与 `strictEnterprise` 模式 |
| `scripts/lib/bundle-archive.mjs` | 内部模块 | 零依赖 gzip + ustar/pax `.tgz` 读取、路径穿越与软硬链拦截、体积预算 | 直接复用 `readBundleEntries`；兼容 Node `>=20.11.0` |
| `scripts/lib/bundle-write.mjs` | 构建期模块 | 跨平台确定性 tar.gz 重写与可执行权限位固化 | 仅由 `scripts/build-aihub-gate.mjs` 在构建期调用 `rewriteArchiveModes`，确保 Windows/NTFS 打包的 `.tgz` 中 `package/aihub-gate.mjs` 保持 `0o755`（对齐 `scripts/build-enterprise-bundle.mjs:159`） |
| `scripts/lib/zip-archive.mjs` | 内部模块 | 零依赖 ZIP 读取、Unix `S_IFLNK` 软链与非常规文件拦截、加密/ZIP64 拦截、CRC-32 与解压炸弹预算 | 直接复用 `readZipEntries`（纯 JS CRC-32，天然兼容 Node `>=20.11.0`）；门禁层叠加 10 MiB 归档上限、1000 文件上限与可移植文件名段校验 |
| `scripts/lib/forge-dependency-rules.mjs` | 内部模块 | `@heluo/forge-*` 角色常量与判定（`ENTERPRISE_BASE`、`INTERNAL_MEMBERS`、`ENGINEERING_SUITE`、`forgePackageRole`、`exactEnterpriseVersion`） | **适配边界**：`forgePackageRole(pkg)` 对非 `@heluo/forge-*` 部门插件（如 `@corp-dev/*`）恒返回 `undefined`、`forgeDependencyErrors` 在 `role === undefined` 时直接返回 `[]`，且 `exactEnterpriseVersion` 允许 prerelease 且不校验等于 `expectedEnterpriseVersion`。`gate-plugin.mjs` 在复用常量的基础上，对全部插件统一显式执行底座精确版本、非 optional、禁捆绑底座/4 个内部件与 prerelease 拦截 |
| `scripts/lib/forge-gate-rules.mjs` | 内部模块 | `cordis.patch.yml` 的 `cordis:group` 与 `forgeEnterpriseBase@<ver>` 精确组门校验 | 直接复用 `enterpriseGroupErrors`（底层已基于 `parsePatchBlocks` 实现） |
| `scripts/lib/patch-layer-blocks.mjs` | 内部模块 | 基于缩进块模型提取 `cordis.patch.yml` 全部顶层条目块 `id` 与 `name`（不受 `disabled` 写法限制） | 构建期与 `gate-plugin.mjs` 均采用 `parsePatchBlocks(text)` 提取全部顶层块 `id`/`name`，再对 `- insert:` 及 `cordis:group` 的 `config:` 子块递归解析，彻底修复 `parsePatchLayer` 遗漏 `!!js` / `config:` / `inject:` 顶层受控条目的缺陷。**适配边界**：该模型是为本仓补丁层写的窄读取器，不是通用的 YAML 解析器；在 `gate-plugin.mjs` 中只对已通过 `patch-grammar.mjs` 规范语法校验的文本读取行身份 |
| `scripts/lib/bundle-rules.mjs` | 内部模块 | 宿主 peer 白名单（`HOST_PEERS`）、`peerDependencyErrors` 与 `auditTarball` 产物完整性条款 | **适配边界**：① `peerDependencyErrors` 仅在 `forgePackageRole(pkg) === 'consumer'` 时豁免 `ENTERPRISE_BASE`，调用前由 `gate-plugin.mjs` 先独立校验并剔除已验证的 `ENTERPRISE_BASE` 键，避免误杀声明底座 peer 的 `@corp-dev/*` 插件；② **不再使用 `parsePatchLayer` 提取底座顶层受保护条目**；③ `gate-plugin.mjs` 全面对齐 `auditTarball` 的入口、`bin` 权限位、`locale` 成对与禁带文件条款 |
| `packages/forge-enterprise-bundle/src/reflow.mjs` | 内部模块 | 7 条官方禁用行真源清单（`OFFICIAL_ROWS`） | 直接复用 `OFFICIAL_ROWS` |
| `packages/forge-enterprise-bundle/src/managed-plugins.mjs` | 内部模块（构建期元数据来源） | 7 条官方禁用行对应的精确上游包名（`exclusiveRows`）与底座自有包名（`ownedRows`） | 构建期提取受保护官方与底座包名真源，防止插件使用自定义 `id` 挂载受禁 `@deepseek-ai/*` 或底座核心包绕过 `id` 拦截 |
| `packages/forge-enterprise-bundle/cordis.patch.yml` | 内部配置真源 | 企业底座声明的全部顶层控制块与 `- insert:` 子行 `id` 与 `name` | 构建期通过 `parsePatchBlocks` + 递归 `- insert:` 全量提取 `id` 与 `name` 并与 `OFFICIAL_ROWS` / `exclusiveRows` 合并，确保含 `ui-cua`、`workspace-dependencies`、`skill-office`、`plugin-manager`、`compaction-basic` 及后续 DSH `0.4.0-rc.2` 新增受控条目无遗漏纳入防护 |
| `scripts/lib/sensitive-patterns.mjs` | 内部模块 | 仓库冻结的敏感凭据与主机路径正则（`SECRETS`、`HOST_PATH`） | 直接复用，与 `check:repo` 保持零漂移 |
| `scripts/check-skills.mjs` | 内部模块 | `SKILL.md` Frontmatter 解析（`parseFrontmatter`）、`PERSONAL_PATH` 正则、链接目标解析语义 | 复用 `parseFrontmatter(..., { allowBlockScalars: true })`、`PERSONAL_PATH` 与 `fileLink` 的 `#`/`?` 剥离 + `decodeURIComponent` 越界判定逻辑 |
| `scripts/lib/doc-rules.mjs` | 内部模块 | Markdown 标题 slug 生成（`slugify`、`unfenced`、`collectHeadingSlugsFromText`） | 既有 `collectHeadingSlugs(file)` 直接调用 `readFileSync`；实施阶段同步从 `doc-rules.mjs` 抽离纯内存导出 `collectHeadingSlugsFromText(text)`（原函数改为薄封装），保证 `gate-skill.mjs` 零磁盘 IO |
| `scripts/lib/resident-context-meter.mjs` | 内部模块 | 码点级加权 token 估算（`estimateWeightedV1Tokens`） | 复用统一估算口径，对齐 `config/resident-context-budget.json` 阈值 |

> 说明：
> 1. `services/market-index/lib/security-rules.mjs` 仅兼容 `scripts/sensitive-scan/lib.mjs` 定义的外部 JSON 规则文件格式（`{ version: 1, rules: [...] }`），**严禁导入含 `node:child_process` 的 `scripts/sensitive-scan/lib.mjs`**，确保纯内存内核与后续 `#1191` 打包完全零子进程依赖。
> 2. 历史参考模块 `packages/forge-plugin-market/src/validate.mjs` 仍含已退役的 Gitee tag 与 README 章节规则，不作为主依赖，仅吸收其补丁安全防护项。`packages/forge-plugin-skills-manager/lib/zip.js` 未校验 ZIP Unix 软链位且依赖 `yauzl`，改用零依赖 `scripts/lib/zip-archive.mjs`。本仓源码级 UI 登记表 `scripts/lib/ui-registry.mjs` 与 `@heluo/forge-ui/testing` 不耦合进面向跨团队的 `aihub-gate` 上架门禁。

## 4. 扩展形态与边界

### 4.1 模块形态与运行约束

| 项 | 内容 |
|---|---|
| 形态 | 独立离线命令行工具（非 DSH 插件、非 HTTP 服务） |
| 运行位置 | AIHUB CI/CD Runner（脱离 `heluo-forge` 仓库运行）；本仓 CI 与开发者本机 |
| 目标运行时 | Node.js `>=20.11.0`（AIHUB CI Runner 已确认 Node 主版本大于 20；开发与本仓测试使用锁定 `24.22.3`；独立产物经 `esbuild` `target: 'node20'` 打包，仅使用 Node `20.11+` 全系稳定的原生 `node:*` API） |
| 关联目标 DSH 与底座基线 | 当前锁定 DSH `0.3.0-rc.2`、`@heluo/forge-enterprise-bundle@0.1.0`（`contractVersion: 1`），通过构建期注入默认基线并支持 CLI 参数动态覆盖 |
| 外部运行时依赖 | 0（单文件 `.mjs` 与 npm `.tgz` 的 `dependencies` 均为空） |
| 不修改的核心 | 不修改 DSH 内核、桌面壳、原生插件市场及企业底座运行逻辑 |

### 4.2 总体分层架构

```mermaid
flowchart LR
  subgraph Repo["heluo-forge 仓内单一真源"]
    S1["index-format.mjs<br/>format-1 + strictEnterprise"]
    S2["scripts/lib/*<br/>archive / patch-layer-blocks / ADR-34 / doc-rules / secrets / tokens"]
    S3["reflow.mjs + managed-plugins.mjs + check-skills.mjs<br/>OFFICIAL_ROWS / 受保护包名 / frontmatter / PERSONAL_PATH"]
  end

  subgraph Core["纯内存规则内核 (services/market-index/lib/)"]
    C1["gate-index.mjs<br/>(bytes 入口)"]
    C2["gate-plugin.mjs"]
    C3["gate-skill.mjs<br/>(零 FS / 零 child_process)"]
    C4["gate-report.mjs + security-rules.mjs"]
  end

  subgraph Entry["双运行入口"]
    E1["仓内直跑<br/>services/market-index/aihub-gate.mjs"]
    E2["独立构建器<br/>scripts/build-aihub-gate.mjs (esbuild + rewriteArchiveModes)"]
  end

  subgraph Dist["AIHUB 脱仓独立产物（零外部依赖，Node >=20.11.0）"]
    D1["单文件 CLI<br/>aihub-gate.mjs + SHA256SUMS.txt"]
    D2["标准 npm CLI 包<br/>heluo-aihub-gate-x.y.z.tgz"]
  end

  subgraph Future["后续复用方（构建期静态打包）"]
    F1["issue #1191<br/>forge-plugin-skills-manager 构建期 esbuild 内联打包"]
  end

  S1 --> C1
  S2 --> C2
  S2 --> C3
  S3 --> C2
  S3 --> C3
  C1 & C2 & C3 --> C4
  C4 --> E1
  E1 --> E2
  E2 --> D1
  E2 --> D2
  C3 -. "构建期 esbuild bundle:true 内联进 lib/（禁运行期跨包相对导入）" .-> F1
```

> **`#1191` 封包闭包边界**：由于 `services/market-index/` 不设入库 `package.json`，且 `packages/forge-plugin-skills-manager/scripts/build.mjs` 对普通 Host 文件采用 `bundle: false` 逐文件转译，**严禁**插件 Host 代码在运行期通过相对路径直接导入 `../../../services/market-index/lib/gate-skill.mjs`（否则发布 `.tgz` 中的 `lib/*.js` 将残留越出包根的悬空路径，运行期报 `ERR_MODULE_NOT_FOUND`）。`#1191` 接入时必须效仿 `packages/forge-plugin-skills-manager/scripts/build.mjs:25-26` 的 `zip.ts` 打包模式，在构建期用 `esbuild`（`bundle: true`）将 `services/market-index/lib/gate-skill.mjs` 静态内联打包进 `packages/forge-plugin-skills-manager/lib/` 并纳入 `check-generated.mjs` 守卫；本门禁全部 `services/market-index/lib/*` 模块严禁在顶层引入 `node:child_process`。

### 4.3 仓库门禁边界（`issue #12` / `check:repo` / `check:tarballs` 零冲突）

- 严格遵守 `issue #12`、`AGENTS.md §3.2` 与 `CONTRIBUTING.md §6` 约束：`services/market-index/` 仅保留只读校验器，**绝不在仓库 `services/market-index/` 下新增入库的 `package.json`**，避免与 `scripts/lib/repo-rules.mjs`（要求 `services/*/package.json` 必须声明 `private: true` 与 `engines.dsh` 并同步改写服务 README 状态）及 `scripts/check-bundle-tarballs.mjs` 产生冲突。
- 仓库根 `package.json` 暴露开发与构建脚本：
  - `"gate:aihub": "node services/market-index/aihub-gate.mjs"`
  - `"build:aihub-gate": "node scripts/build-aihub-gate.mjs"`
- 待发布至企业 Artifactory 的 npm CLI 清单（`name: "@heluo/aihub-gate"`、`bin`、`files`、`engines.node: ">=20.11.0"`、`dependencies: {}`）仅由 `scripts/build-aihub-gate.mjs` 在构建期于系统临时目录（`os.tmpdir()`）动态合成并完成打包，最终产物写入 `.gitignore` 忽略的输出目录（如 `dist/aihub-gate/`、`output/aihub-gate/` 或 `--output` 指定的仓外路径），构建结束即清理临时暂存目录，绝不入库源码树。

## 5. 接口与配置

面向 AIHUB 流水线调用方的外部 CLI 命令、参数、退出码（`0` / `1` / `2`）、确定性 JSON 报告（`schemaVersion: 1`）与纯内存内核导出面以受控契约文档 [AIHUB 插件与 Skill 上架门禁 CLI 契约（CORP-DSH-CONTRACT-022）](../../contracts/aihub-gate.md) 为**唯一真源**；本设计不重复维护字段级与错误码明细。

## 6. 校验原则与内部架构要点

全部 `index`、`plugin`、`skill` 错误码字典与 `--security-rules` Schema 见 [CORP-DSH-CONTRACT-022 §5–§6](../../contracts/aihub-gate.md#5-错误码字典)。仓内实现遵循以下关键架构与安全不变量：

- **`index-format.mjs` 向后兼容演进**：修复 `parseSemver` 首连字符分割缺陷，并新增全量诊断 API `inspectMarketIndex` 与 `strictEnterprise` 模式；宽松默认行为不变。`icon` 规则对齐上游 `dsh-v0.3.0-rc.2` / `dsh-v0.4.0-rc.1`：放行 `data:`（`<= 32 KiB`）、`https:` 及与 `--base` 严格同源的 `http:`，拒绝跨源 `http:` 与缺 `--base` 的相对 / `http:` 图标。`validate-index.mjs` 透传严格模式与白名单参数。
- **插件角色、依赖与 ADR-34 闭包**：复用 `scripts/lib/peer-rules.mjs`（自 `bundle-rules.mjs` 抽离的纯规则模块，零 `node:child_process`）、`forge-dependency-rules.mjs` 与 `enterpriseGroupErrors`；对非 `@heluo/` 部门插件独立校验并剔除已核验的底座 peer 后再调用 `peerDependencyErrors`，防止误杀；内核不内置期望底座版本，未注入基线时报 `ADR34_PEER_MISMATCH`；底座 peer 的 `optional` 与仓内规则同判（`false` 以外均视为可选）。
- **补丁层按运行时语义校验**：`dsh.bundle.patch` 在 DSH 中的类型是「一个路径或按序应用的路径数组」，运行时加载其中每一个文件，非 `insert` 顶层条目用于覆盖已有行；门禁逐个校验声明的文件，需要装配门的插件只能声明 `./cordis.patch.yml` 一层。运行时用完整 YAML 解析器读补丁，而门禁按行读取行身份，两者对同一文本的理解一旦不同，受保护的行就会漏判；因此 `services/market-index/lib/patch-grammar.mjs` 只放行一种能被精确读取的规范写法（见 [CONTRACT-022 §2](../../contracts/aihub-gate.md#2-cli-命令与参数)），其余一律按 `PATCH_YAML_SYNTAX_FORBIDDEN` 拒绝。受保护 id 与包名、`insert:` 的位置、`disabled` 的真值、挂载行的 `name` 都在通过规范语法校验的文本上判定：`name` 只能是裸包名或 `cordis:group`，因为运行时把它原样交给 `import()`。本仓 14 份下游补丁均在规范写法内。
- **Skill 归档、编码与规则安全**：复用 `zip-archive.mjs`、`parseFrontmatter(..., { allowBlockScalars: true })`（额外在原始 frontmatter 行上拦截 `description` 块标量）、`fileLink`、`collectHeadingSlugsFromText`、`estimateWeightedV1Tokens` 与冻结的 `SECRETS` / `HOST_PATH` / `PERSONAL_PATH`；已知文本/脚本扩展名与 `#!` 脚本严禁因 NUL/UTF-16 跳过扫描。「远程下载直接执行」不靠单条正则：先把 Shell/PowerShell 续行折叠成逻辑行，再按 shell 词法切分出命令、管道、重定向与替换，沿管道追踪下载内容是否进入解释器，覆盖引号或转义拼写的解释器、花括号与子 shell、`sudo`/`xargs` 等包装命令、`while`/`case` 复合命令，以及解释器参数里的命令替换；只做版本查询、语法检查与 JSON 格式化的调用不报。硬编码密钥规则对带引号与不带引号的赋值同样生效，值是变量引用、设置对象路径、占位符，或不含字母数字混合的字面量时不报。下载地址核对识别 `curl`/`wget`/`Invoke-WebRequest`、`urlopen`、`DownloadString`、`certutil -urlcache` 等方式，`--strict-urls` 下变量拼出的地址同样报错。纯内存 `security-rules.mjs` 零 `node:child_process`、忽略待检归档内任何内联豁免标记、强制重置 `lastIndex` 并限制单文本文件 `1 MiB`。所有 finding 的 message 经 `redactSensitivePaths` 统一脱敏，个人路径与主机路径不会进入流水线日志。

## 7. 权限、凭据与数据

| 项 | 处理方式 | 生命周期 | 失败时 |
|---|---|---|---|
| 凭据 | 工具自身不持有、不读取任何环境变量凭据或钥匙串；扫描结果严禁打印命中的密钥明文 | 无持久化 | 命中即产出脱敏 `SEC_CREDENTIAL_LEAK` 并以退出码 `1` 阻断 |
| 用户与待检数据 | 只读读取本地路径/归档字节，在内存中完成解包与扫描，**不向磁盘解压未知压缩包**（从根源规避 Zip Slip 落盘风险） | 单次进程内存，退出即释放 | 解压超限或格式损坏立即中止并返回 `1` |
| 日志与报告 | `--json` 仅向 `stdout` 输出脱敏结构化 JSON；CLI 参数/IO 故障写 `stderr`；不写本地日志文件 | 由调用方 CI 采集归档 | 输出完整诊断后再退出 |
| 网络权限 | 零网络请求（全程完全离线，无需外网或内网访问） | 无网络会话 | — |

## 8. 流程与失败模式

### 8.1 执行主流程

```mermaid
flowchart TD
  A["CLI 启动解析参数"] --> B{"参数与必填白名单是否合法"}
  B -->|否| E2["stderr 输出错误并退出码 2"]
  B -->|是| C["解析目标类型与基线配置<br/>（内嵌默认基线 + 参数覆盖）"]
  C --> D["内存安全加载与预算守卫<br/>（原始 bytes / 目录 lstat / .tgz / .zip）"]
  D --> E{"加载是否触发归档安全阻断"}
  E -->|是| R1["记录归档 error Finding"]
  E -->|否| F["执行对应纯函数内核<br/>auditIndexBytes / auditPluginEntries / auditSkillEntries"]
  F --> R2["汇总全部 error 与 warning Findings"]
  R1 --> G["按确定性顺序排序并统计 summary"]
  R2 --> G
  G --> H["按 --json 或可读格式输出报告"]
  H --> I{"summary.errors > 0"}
  I -->|是| E1["退出码 1（阻断上架）"]
  I -->|否| E0["退出码 0（允许通过）"]
```

- **全量收集**：单次运行尽可能收集全部违规项而非遇首错即停，减少开发者在 AIHUB 流水线中反复“修一条再重跑”的次数。
- **并发与无状态**：进程完全无状态、只读、不写临时文件，支持 AIHUB CI 多任务并行执行且 100% 幂等可重试。
- **退出行为**：执行完毕显式设置 `process.exitCode` 并自然排空 `stdout`/`stderr`，避免截断长 JSON 输出。

### 8.2 失败模式

| 场景 | 行为 | 调用方可见结果 | 是否可重试 |
|---|---|---|---|
| 目标 `.tgz` / `.zip` 损坏或为解压炸弹 | `readBundleEntries` / `readZipEntries` 在内存预算边界中止，不写盘 | JSON 报告含 `PLUGIN_ARCHIVE_INVALID` / `ZIP_LIMIT_EXCEEDED`，退出码 `1` | 否（需修复制品） |
| 未知子命令、缺少目标路径或非法数值/URL 参数 | 参数校验阶段中止 | `stderr` 打印用法与具体错误，退出码 `2` | 是（修正命令参数） |
| `index` 未传或传入空 `--registry-allowlist` | 必填参数校验阶段中止（fail-closed） | `stderr` 提示缺少 `--registry-allowlist`，固定退出码 `2` | 是（补齐白名单参数） |
| `index` 含外链 `icon` 但未传 `--icon-host-allowlist` | 进入制品校验阶段并标记未授权主机 | JSON 报告含 `INDEX_ICON_HOST_NOT_ALLOWED`，固定退出码 `1` | 是（补齐主机白名单或改用 `data:` 内联图标） |
| `--enterprise-pkg` 或 `--security-rules` 文件不存在/非法正则 | 启动配置校验阶段中止，**拒绝降级跳过扫描（fail-closed）** | `stderr` 输出具体配置错误，退出码 `2` | 是（修正配置文件） |
| 插件补丁层出现规范写法之外的 YAML（引号键、行尾注释、带转义的双引号标量等） | 不猜测其含义：逐行拒绝，受保护行、`insert` 位置、`disabled` 与挂载 `name` 只在规范文本上判定 | JSON 报告含 `PATCH_YAML_SYNTAX_FORBIDDEN` 及具体行与原因，退出码 `1` | 是（改为规范写法） |
| 需要装配门的插件未声明 `dsh.bundle.patch`，或用数组多声明了一层补丁 | 运行时会加载声明的每一层，门禁据此拒绝整份声明 | JSON 报告含 `ADR34_GATE_INVALID`，退出码 `1` | 是（只声明 `./cordis.patch.yml`） |
| Skill 内含非文本二进制资源（如 PNG/JPG/WOFF2） | 非已知文本扩展名且无 `#!` 时按前 8 KiB NUL 检测跳过文本正则扫描，仍计入体积/文件数/路径校验 | 不产生二进制误报 | — |
| Skill 内文本/脚本文件含裸 NUL 或 UTF-16 BOM | 拒绝跳过扫描，报 `SKILL_TEXT_ENCODING_INVALID`（UTF-16 同步解码扫安全载荷） | JSON 报告含 `SKILL_TEXT_ENCODING_INVALID`（及潜在 `SEC_*`），退出码 `1` | 否（须转为无 NUL UTF-8） |

## 9. 可观测性

| 载体 | 字段 | 去向 | 保留 |
|---|---|---|---|
| `--json` 标准输出报告 | `schemaVersion`、`toolVersion`、`gate`、`target`、`passed`、`baseline`、`summary`、`findings[]` | AIHUB 上架流水线日志与审批单审计附件 | 由 AIHUB 流水线按企业合规周期保留 |
| 独立构建校验摘要 | `SHA256SUMS.txt` + 构建清单（含 `toolVersion`、内嵌底座版本、源 Git SHA） | 企业制品库（Artifactory 通用仓 / npm 仓） | 随版本永久归档 |

## 10. 打包、分发、升级与回退

### 10.1 独立产物构建（`scripts/build-aihub-gate.mjs`）

构建流程（使用仓库根 `esbuild@0.25.0`，全程离线）：

1. 读取构建期权威元数据：
   - `@heluo/forge-enterprise-bundle` 的 `version` 与 `engines.dsh`（来自 `packages/forge-enterprise-bundle/package.json`）；
   - 通过 `parsePatchBlocks(text)` + 递归 `- insert:` 从 `packages/forge-enterprise-bundle/cordis.patch.yml` 提取全部顶层块与插入行的 `id` 与 `name`，并与 `OFFICIAL_ROWS`（`reflow.mjs`）及 `exclusiveRows`/`ownedRows`（`managed-plugins.mjs`）合并注入为默认受保护 `id` 与受保护包 `name` 集合（后续随 DSH `0.4.0-rc.2` 升级落地后重跑构建自动同步）；
   - `.dsh-version` 锁定版本；
   - CLI 版本号（默认取 `--version <ver>` 或 `0.1.0`）。
2. 调用 `esbuild` 将 `services/market-index/aihub-gate.mjs` 打包为单一 ESM 文件：
   - `bundle: true`、`format: 'esm'`、`platform: 'node'`、`target: 'node20'`；
   - 仅保留 `node:*` 原生模块为 external，**禁止任何第三方外部依赖与 `node:child_process` 残留**；
   - 通过 `define` 注入默认基线与受保护快照常量，添加 `#!/usr/bin/env node` shebang 并设文件权限 `0o755`。
3. 组装标准 npm CLI 包 `heluo-aihub-gate-<version>.tgz`（临时目录隔离 + 跨平台可执行权限固化，不污染仓库源码树）：
   - 在系统临时目录（`mkdtempSync(join(tmpdir(), 'heluo-aihub-gate-'))`）写入打包后的 `aihub-gate.mjs`、`README.md` 与动态合成的 `package.json`（`name: "@heluo/aihub-gate"`、`version`、`type: "module"`、`engines: { "node": ">=20.11.0" }`、`bin: { "aihub-gate": "./aihub-gate.mjs" }`、`files: ["aihub-gate.mjs", "README.md"]`、`dependencies: {}`）；**严禁向仓库 `services/market-index/` 写入 `package.json`**（遵循 `issue #12` 与 `check:repo` 约束）；
   - 在临时目录执行 `npm pack --ignore-scripts --offline`，随后复用 `scripts/lib/bundle-write.mjs` 的 `rewriteArchiveModes(packedTarball, new Map([['aihub-gate.mjs', 0o755]]))` 重写为跨平台确定性 `.tgz`（修复 Windows/NTFS 打包丢失 `0o755` 可执行位的问题，对齐 `scripts/build-enterprise-bundle.mjs:159`）并移入输出目录（默认 `dist/aihub-gate/` 或 `--output <dir>`，均在 `.gitignore` 忽略范围内），随后在 `finally` 中彻底清理临时目录。
4. 生成 `SHA256SUMS.txt`（覆盖 `aihub-gate.mjs` 与 `heluo-aihub-gate-<version>.tgz`）与 `build-manifest.json`。清单的 `sourceCommit` 记 HEAD，`sourceDirty` 记构建时工作树是否含未提交改动：单文件与包体取自工作树，脏树构建的产物并不对应所记提交；Git 无法应答时按脏树计。

### 10.2 Node `>=20.11.0` 跨版本兼容红线

全仓独立产物统一以 **Node.js `>=20.11.0`** 为运行下限（`engines.node: ">=20.11.0"`），打包进入独立产物的全部代码必须遵守：

- 严禁调用 Node 22+ 新增 API（如 `node:zlib` 的 `crc32`、`Promise.withResolvers` 在 Node 20 中的差异、`node:sqlite`）。
- 仅使用 Node `20.11.0+` 全系稳定的 `node:fs`、`node:path`、`node:crypto`、`node:zlib`（`gunzipSync`/`inflateRawSync`）、`node:url`、`TextDecoder`。

Node 20 版本线实测（2026-12-31，macOS arm64，官方二进制，SHA-256 与官方清单核对一致）：以仓库钉死的 `24.22.3` 构建产物后，分别用运行下界 `20.11.0` 与 20 线最后一个版本 `20.20.2` 跑完 `services/market-index/test/*.test.mjs` 55 项（含脱仓构建、仓外空目录运行与该 Node 自带的 npm `10.2.4`、`10.8.2` 离线安装 `.tgz`），并按 §10.3 两种接入方式直跑 24 项检查（`index`、`plugin`、`skill` 的 `0`/`1`/`2` 退出码、JSON 报告、bin 入口），两个版本全部通过；同一组检查在 `24.22.3` 上结果逐项相同，两次构建的产物逐字节一致。打包产物只引用 `node:crypto`、`node:fs`、`node:path`、`node:url`、`node:zlib`。20 线中间的 23 个版本、Linux x64 与 Windows 运行时未实测。

### 10.3 AIHUB 流水线两种接入方式

**方式一：零依赖单文件直跑（适合任意带 Node `>=20.11.0` 的内网 CI Runner）**

```sh
# 从企业制品库下载对应版本并严格核验目标文件的 SHA-256（不使用 --ignore-missing，防止静默跳过缺失行）
curl -fsSL https://artifactory.corp.example/generic/heluo-forge/aihub-gate/0.1.0/aihub-gate.mjs -o aihub-gate.mjs
curl -fsSL https://artifactory.corp.example/generic/heluo-forge/aihub-gate/0.1.0/SHA256SUMS.txt -o SHA256SUMS.txt
grep '  aihub-gate\.mjs$' SHA256SUMS.txt | sha256sum -c -

node aihub-gate.mjs index ./index.json \
  --base https://aihub.corp.example/plugin-index.json \
  --registry-allowlist https://artifactory.corp.example/artifactory/api/npm/ \
  --icon-host-allowlist aihub.corp.example,artifactory.corp.example \
  --homepage-host-allowlist aihub.corp.example --json
```

**方式二：企业 Artifactory npm CLI 锁版本运行（推荐，版本管理与回滚最清晰）**

```sh
# 预置指向企业 Artifactory 的 .npmrc 后直接按精确版本调用
npx --yes @heluo/aihub-gate@0.1.0 plugin ./candidate.tgz --enterprise-version 0.1.0 --json
npx --yes @heluo/aihub-gate@0.1.0 skill ./candidate-skill.zip --json
```

### 10.4 升级与回退

- **底座升版免强耦合升级**：企业底座升级（如 `0.1.0` → `0.2.0`）时，AIHUB 可立即在流水线中调整 `--enterprise-version 0.2.0` 生效，无需等待门禁 CLI 发版。
- **门禁 CLI 升级与回退**：CLI 遵循 SemVer 独立版本发布；规则升级出现误报时，AIHUB 流水线只需将版本号或单文件 URL 回退至上一精确版本（如 `@heluo/aihub-gate@0.1.0`），回退时间 < 1 分钟。
- **外部实机联调待验项**：AIHUB 企业 Artifactory 通用仓与 npm 仓的实际推送与拉取、真实企业 `format-1` 生产索引校验与双网端到端渲染，须在实施后与 AIHUB 联调阶段补齐实测证据。

## 11. 测试矩阵与验收标准

### 11.1 分层测试矩阵

| 层级 | 覆盖范围 | 执行命令 |
|---|---|---|
| 单元：`index-format` 与 `gate-index` | `parseSemver` 多连字符比较；`auditIndexBytes` 拒超 `2 MiB`、拒 UTF-8 BOM、拒非法 UTF-8 字节流；`strictEnterprise` 拒 prerelease、拒未降序、拒缺 `source.registry` 或非白名单 registry（含前缀域名仿冒，验证 `http://` 与 `https://` 白名单）；默认拒 `plugins[].repository`（及 `--allow-repository` 放行）；拒缺/空白 `plugins[].description`；验证 `homepage` 同时放行 `http://`/`https://` 白名单；验证 `icon` 放行 `data:`、`https://` 白名单及与 `--base` 严格同源的 `http://` 白名单，**拒绝跨源 `http://`、`https:` 基址下的 `http://` 以及省略 `--base` 时的相对/`http://` 图标**；验证未知字段出 `INDEX_UNKNOWN_FIELD` warning；缺 `--registry-allowlist` 固定退出码 `2`，外链 `icon` 缺 `--icon-host-allowlist` 固定产出 Finding 返回 `1`；既有宽松模式 13 项回归全通过 | `node --test services/market-index/test/index-format.test.mjs services/market-index/test/validate-index.test.mjs services/market-index/test/aihub-gate-index.test.mjs` |
| 单元：`plugin` 门禁 | 合法打包 `.tgz` 通过；补丁保护回归：运行时合法但行身份读不准的写法（引号标量后带注释、`-` 后多空格、引号键、`- insert:` 后带注释、双引号转义、冒号前空白、多行普通标量、重复键、`insert` 非顶层唯一键）全部阻断，常规补丁写法（任意缩进的整行注释、块标量、流式集合、对象与标量列表、CRLF、值尾空格）零误报；`dsh.bundle.patch` 数组形式逐层校验，需要装配门的插件只能声明规范层；`role === 'base'`、内部件、历史包与 `@heluo/forge-ui` 纯构建 SDK 阻断；`@heluo/forge-engineering-bundle` 套件成员规则正反例；ADR-34 peer 缺失/版本不匹配/prerelease/optional 阻断；同时核验 `bundledDependencies` 与 `bundleDependencies`；非 `@heluo/` 部门插件（`@corp-dev/*`）声明底座 peer 或开启 `--require-enterprise-peer` 时不被 `peerDependencyErrors` 误杀，且捆绑底座/4 内部件必被拦截；`workspace:`/`file:`/`link:` 与未闭合 peer/optional 阻断；安装脚本阻断；`parsePatchBlocks` 覆盖 `ui-cua`/`workspace-dependencies`/`skill-office`/`plugin-manager`/`compaction-basic` 全部 5 条受控行 + `OFFICIAL_ROWS` 7 行；拦截“自定义 `id` + 官方/底座受禁包 `name`”与 `cordis:group` 递归子行绕过；拒流式行 `{}`/`[]`、锚点别名 `&`/`*`/`<<:`、任意 `!`/`!!` 标签及 `consumer` 附加 `cordis.patch.*.yml`；对齐 `auditTarball` 校验 `main`/`bin`（含 `.tgz` `0o100` 可执行位）/条件对象 `exports`/`locale` 成对/禁带 `coverage/` 与 `pnpm-lock.yaml` 与 `node_modules/@deepseek-ai/`；验证 P10 `meta.detail` 检查 | `node --test services/market-index/test/aihub-gate-plugin.test.mjs` |
| 单元：`skill` 门禁 | 合法目录与 `.zip`（根直放形态 ① 与单顶层目录形态 ②）通过；验证根直放 `.zip` 不与外部 `.zip` 文件名比对（如 `foo-0.1.0.zip` 正常通过）及 `--expected-name` 生效；ZIP 路径穿越、Unix symlink、目录 symlink、加密 ZIP、超 10 MiB、超文件上限阻断；验证文本/脚本含裸 NUL 或 UTF-16 BOM 报 `SKILL_TEXT_ENCODING_INVALID` 且不跳过安全扫描；验证 `curl ... \\\n \| sh` 与 PowerShell 反引号续行被 `SEC_DANGEROUS_PIPE_EXEC` 阻断；下载直接执行的等价写法（`eval "$(curl …)"`、`\| 'sh'`、`\|s\h`、`\| { bash; }`、`\| sudo … bash`、`\| xargs … sh`、多级管道、复合命令、解释器参数里的替换、`awk` 的 `system()`、Python 进程内下载并执行）全部阻断且每条逻辑行只报一次，不含执行语义的常规管道与只做解析的调用零误报；不带引号的硬编码密钥阻断而变量引用与占位符不报；下载地址核对覆盖更多下载方式，`--strict-urls` 下变量地址报错；验证 `..%2f` URL 编码越界被 `SKILL_BROKEN_LINK` 阻断；验证归档内联 `security-scan: allow` **无效**（不豁免）；验证 `--security-rules` `/g` 正则多次连续命中不漏报、`rule.paths` 相对 Skill 根匹配、`exclude` 仅从外部生效及超 `1 MiB` 文本文件报 `SKILL_TEXT_FILE_TOO_LARGE`；公网下载默认 warning 与 `--strict-urls` 升 error；超 token/行数预算与缺示例 warning | `node --test services/market-index/test/aihub-gate-skill.test.mjs` |
| 契约与 CLI | `--json` Schema 字段完整（含具名可选 `baseline`）、findings 按 UTF-16 码元序与数值 `line` 确定性排序、退出码 `0`/`1`/`2` 精确分流 | `node --test services/market-index/test/aihub-gate-cli.test.mjs` |
| 脱仓隔离集成测试 | 运行 `scripts/build-aihub-gate.mjs` 生成单文件 `aihub-gate.mjs` 与 `.tgz` → 断言 `.tgz` 内 `package/aihub-gate.mjs` 权限为 `0o755` 且产物不含 `node:child_process` → 用 `grep '  aihub-gate\.mjs$' SHA256SUMS.txt \| sha256sum -c -` 校验摘要 → **将产物复制到 OS 临时空目录（`cwd` 不在 `heluo-forge` 仓库内）** 分别执行 `index`/`plugin`/`skill` 正反用例 | `node --test services/market-index/test/aihub-gate-standalone.test.mjs` |
| 本仓全量制品自测 | 对本仓库全部可独立交付的 `@heluo/forge-*` 插件（含 `forge-plugin-mail`、`forge-plugin-skills-manager` 等）打包 `.tgz` 实跑 `plugin`（预期全部 0 error 通过），对源码目录实跑（预期精准诊断 `workspace:*` 且不误报 `devDependencies["@heluo/forge-ui"]`），对 `@heluo/forge-enterprise-bundle`/`@heluo/forge-ui`/`forge-core-*`/`forge-plugin-market` 实跑（预期 `PLUGIN_ROLE_FORBIDDEN` 阻断），对全部随包 `packages/*/skills/*` 实跑 `skill`（预期 0 finding）。结果：14 个可独立交付插件的 `.tgz` 均为 0 finding，7 个禁上架包均被 `PLUGIN_ROLE_FORBIDDEN` 阻断，随包 Skill 均为 0 finding。仓库自用的 `.agents/skills/*` 不随包分发，13 个目录全部被 `SKILL_BROKEN_LINK` 阻断（链接指向仓库级文档，越出技能根），属准确诊断，不作为上架对象 | `services/market-index/test/aihub-gate-standalone.test.mjs` |
| 全仓门禁回归 | 提交前全量静态门禁 + 文档门禁 + 全部单元测试 | `pnpm check` |

### 11.2 实施完成判据（Definition of Done）

1. `services/market-index/index-format.mjs` 修复 `parseSemver` 并实现 `strictEnterprise` 与 `inspectMarketIndex`；`scripts/lib/doc-rules.mjs` 抽离纯内存 `collectHeadingSlugsFromText`；既有单测零回归。
2. `services/market-index/aihub-gate.mjs` 及纯函数内核实现 `index` / `plugin` / `skill` 三子命令、`--json` 契约与 `0`/`1`/`2` 退出码。
3. `scripts/build-aihub-gate.mjs` 成功构建单文件 `aihub-gate.mjs`、经 `rewriteArchiveModes` 规范 `0o755` 权限位的 `heluo-aihub-gate-<ver>.tgz` 与 `SHA256SUMS.txt`，并在脱离本仓库的独立临时目录完成自动化冒烟验收。
4. 全量正反例单测、本仓插件与 Skill 自测及 `pnpm check` 全部通过。
5. 同步完成受控外部契约 `docs/contracts/aihub-gate.md`（符合 `CONTROLLED` 规则，由 `check:docs` 自动编目）、同步更新 [DESIGN-012](market-index.md) 与 [services/market-index/README.md](../../../services/market-index/README.md)，并将本设计正文外部接口/错误码明细收敛为引用 `docs/contracts/aihub-gate.md`。

## 12. 变更文件清单与收口边界

### 12.1 新增 / 修改文件清单

| 文件路径 | 动作 | 职责 |
|---|---|---|
| `services/market-index/index-format.mjs` | 修改 | 修复 `parseSemver`；新增 `strictEnterprise`（含 DSH `0.3.0-rc.2` 对齐的同源 `http:` icon 与未知字段 warning）及 `inspectMarketIndex` |
| `services/market-index/validate-index.mjs` | 修改 | 透传 `--strict-enterprise` 及白名单参数；白名单参数不带 `--strict-enterprise` 时按参数错误退出（退出码 `2`），不静默忽略 |
| `scripts/lib/doc-rules.mjs` | 修改 | 抽离纯内存导出 `collectHeadingSlugsFromText(text)`，保持 `collectHeadingSlugs(file)` 兼容 |
| `services/market-index/lib/gate-report.mjs` | 新增 | 统一 `GateReport` 构造、纯 UTF-16 码元序与数值 `line` 确定性排序及人类可读/JSON 渲染；`redactSensitivePaths` 对每条 message 统一脱敏 |
| `services/market-index/lib/gate-index.mjs` | 新增 | `index` 字节级纯函数校验核（`auditIndexBytes`：2 MiB、无 BOM、fatal UTF-8、无 `pathToFileURL` 回退） |
| `services/market-index/lib/patch-grammar.mjs` | 新增 | 补丁层规范语法的纯内存校验器 `auditPatchGrammar`：放行一种能被精确读取的 YAML 写法，其余逐行报出原因 |
| `services/market-index/lib/gate-plugin.mjs` | 新增 | `plugin` 纯函数校验核（角色与套件、`@corp-dev/*` 适配、ADR-34、`bundleDependencies`、`auditTarball` 对齐、P10、`dsh.bundle.patch` 字符串/数组逐层校验、规范语法之上的受保护 id/name、`insert` 位置、`disabled` 真值与挂载 `name` 白名单） |
| `services/market-index/lib/gate-skill.mjs` | 新增 | `skill` 纯函数校验核（ZIP/目录安全、三种布局 `name` 规则、防 NUL/UTF-16 绕过、续行折叠、`decodeURIComponent` 链接校验、预算/示例） |
| `services/market-index/lib/security-rules.mjs` | 新增 | 独立纯内存安全规则引擎（复用 `SECRETS`/`PERSONAL_PATH`/`HOST_PATH`，按 shell 词法判定远程下载直接执行，带引号与不带引号的硬编码密钥，下载地址核对；外部受控 `--security-rules` 加载，不导入 `scripts/sensitive-scan/lib.mjs`，零内联自豁免，强制重置 `lastIndex` 与单文件 1 MiB 扫描上限） |
| `services/market-index/aihub-gate.mjs` | 新增 | 仓内 CLI 入口（同时作为 `esbuild` 独立打包入口） |
| `scripts/build-aihub-gate.mjs` | 新增 | 零依赖单文件 `.mjs` + 经 `os.tmpdir()` 与 `rewriteArchiveModes` 构建的 npm `.tgz` + `SHA256SUMS.txt` 与 `build-manifest.json`（含 `sourceDirty`）构建器 |
| `package.json` | 修改 | 新增 `gate:aihub` 与 `build:aihub-gate` 快捷脚本 |
| `services/market-index/test/*.test.mjs` | 新增 / 修改 | 全量正反例单测与脱仓隔离执行测试 |
| `services/market-index/README.md` | 修改 | 补充 `aihub-gate` 与独立构建使用说明 |
| `docs/design/services/market-index.md` | 修改 | 同步更新企业 `format-1` 严格契约补充条款与附录 B 对 DSH `0.3.0-rc.2` 原生 `http:` 同源图标 / `http:` 主页核验事实 |
| `docs/design/services/aihub-gate.md` | 修改 | 本详细设计文档（`CORP-DSH-DESIGN-044`）；外部接口与错误码明细以 `docs/contracts/aihub-gate.md` 为唯一真源 |
| `docs/design/README.md` | 修改 | §3 独立服务表登记 `aihub-gate` 设计入口 |
| `docs/contracts/aihub-gate.md` | 新增（已完成） | 受控文档（`CORP-DSH-CONTRACT-022`，由 `check:docs` 自动编目，不在 `docs/DOCUMENT-REGISTER.md` 手工新增行），作为 AIHUB CLI/JSON/错误码唯一真源 |
| `scripts/lib/peer-rules.mjs` | 新增 | 从 `scripts/lib/bundle-rules.mjs` 抽离 `HOST_PEERS` 与 `peerDependencyErrors`（零 `node:child_process`），供 `bundle-rules.mjs` 复导出与 `gate-plugin.mjs` 直接复用 |
| `scripts/lib/bundle-rules.mjs` | 修改 | 复导出 `./peer-rules.mjs` 的 `HOST_PEERS` 与 `peerDependencyErrors`，保持既有行为不变 |
| `scripts/lib/skill-format.mjs` | 新增 | 从 `scripts/check-skills.mjs` 抽离无副作用的 `PERSONAL_PATH`、`parseFrontmatter`、`isLocalOnlyLink`、`fileLink`（零 `node:fs`、零 `process.argv`），防止独立打包带入 CLI `main()` |
| `scripts/lib/resident-context-meter.mjs` | 修改 | 改为从 `./skill-format.mjs` 引入 `PERSONAL_PATH`，切断对 `scripts/check-skills.mjs` 的依赖 |
| `scripts/check-skills.mjs` | 修改 | 改为从 `./lib/skill-format.mjs` 引入并复导出 `PERSONAL_PATH`、`parseFrontmatter`、`fileLink` |
| `packages/forge-enterprise-bundle/src/managed-plugins.mjs` | 修改 | 导出 `ownedRows` 与 `exclusiveRows` 供构建期与源码运行期提取受保护包名 |
| `services/market-index/lib/repo-defaults.mjs` | 新增 | 仓内直跑时的默认基线与受保护清单加载器（构建独立产物时由 `esbuild` 虚拟模块替换为静态 JSON） |
| `changelog.d/799-aihub-gate-cli.added.md` | 新增（已完成） | 实施 PR 变更碎片 |

### 12.2 设计收口与外部验证边界

设计前提、协议依据与交付形态已收口：

- **双形态必交付**：单文件 `aihub-gate.mjs`（附 `SHA256SUMS.txt`）与企业 Artifactory npm 包 `@heluo/aihub-gate` 两者均须同步产出（不建容器镜像）。
- **运行环境基线**：AIHUB CI Runner 的 Node.js 主版本大于 20，统一采用 `target: 'node20'` 与 `engines.node: ">=20.11.0"`；`20.11.0` 与 `20.20.2` 已在 macOS arm64 实测（见 §10.2），Linux x64 与 Windows 运行时待实测。
- **锁定宿主 `http://` 协议规则已核实**：已对照上游 `dsh-v0.3.0-rc.2`（及 `dsh-v0.4.0-rc.1`）源码核实：`source.registry` 与 `homepage` 原生支持 `http:` 与 `https:`；`icon` 原生接受 `data:`、`https:` 及与 `--base` 严格同源的 `http:`，拒绝跨源 `http:`，门禁已按此精确对齐。
- **与 `#1191` 节奏解耦与构建期打包边界**：`#1191` 计划两周后推进，接入 `services/market-index/lib/gate-skill.mjs` 时须在 `packages/forge-plugin-skills-manager/scripts/build.mjs` 中参照 `zip.ts` 以 `esbuild`（`bundle: true`）构建期静态内联打包进 `lib/`（禁运行期跨包相对导入），现有 `forge-plugin-skills-manager` 本地校验代码当前无需调整。

外部运行配置与待实测边界（均不阻塞本仓编码、独立构建与离线脱仓验收）：

- **流水线运行参数**：各网络域（开发测试网 / 办公网）的 `source.registry`、`icon`、`homepage` 与 Skill 下载域名白名单，以及企业 Artifactory 通用仓与 npm 仓的推送路径/权限，由 AIHUB 在接入流水线时按环境配置注入。
- **企业环境端到端实测**：AIHUB 企业 Artifactory 双仓推送拉取、真实生产 `format-1` 索引校验与双网终端渲染，须在实施交付后与 AIHUB 联调补齐实测证据。
