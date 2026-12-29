# AIHUB 插件与 Skill 上架自动化门禁 CLI 详细设计

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-DESIGN-044 |
| 文档名称 | AIHUB 插件与 Skill 上架自动化门禁 CLI 详细设计 |
| 版本 | V0.7.0 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | DSH 平台组（代拟） |
| 负责 | 平台组（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-30 |
| 门禁 | G1 索引与上架门禁契约；脱仓离线运行验收；正负向测试矩阵 |
| 模块状态 | 规划（尚未落地代码实现；待评审确认后建分支实施） |

> 编制依据：2026-12-30 对 `origin/main` 最新基线（`75007ddf`，锁定 DSH `0.3.0-rc.2`、Node `24.22.3`、`pnpm@11.28.5`、`@heluo/forge-enterprise-bundle@0.1.0`、`@heluo/forge-ui@0.1.0`、`esbuild@0.25.0`）、既有校验模块源码、上游 `deepseek-ai/deepseek-harness` `dsh-v0.3.0-rc.2` 与 `dsh-v0.4.0-rc.1` 标签下 `@deepseek-ai/dsh-plugin-market-index` 源码只读核对、[DSH 插件高阶规范（V1.1.0）](../../engineering/dsh-plugin-conventions.md)、[DSH 0.4.0-rc.2 基线升级实施方案（PLAN-052）](../../plans/2026-12-27-dsh-0.4.0-rc.2-upgrade-implementation-plan.md) 及 issue `#1381` 离线探针结论编制；对齐 [需求与场景基线](../../requirements/requirements-baseline.md)（S6、N10）、[平台化拓展指导纲领](../../architecture/platform-extensibility-charter.md)（R2/R4/R7/R8/R12）与 [平台化拓展执行实施方案](../../plans/2026-12-18-platform-extensibility-execution-plan.md)（A 轨）。本文为待实现设计草案，尚未完成代码实现、脱仓实测或 AIHUB 真实流水线联调。
>
> 关联文档：[总体架构](../../architecture/platform-architecture.md)、[需求与场景基线](../../requirements/requirements-baseline.md)、[平台化拓展指导纲领](../../architecture/platform-extensibility-charter.md)、[平台化拓展执行实施方案](../../plans/2026-12-18-platform-extensibility-execution-plan.md)、[企业 Artifactory 与原生索引决策](../../architecture/plugin-registry-source-decision.md)、[逐模块设计索引](../README.md)、[插件索引契约（DESIGN-012）](market-index.md)、[轻量市场设计（DESIGN-007）](../plugins/forge-market.md)、[企业底座设计（DESIGN-004）](../plugins/forge-enterprise.md)、[技能管理器设计](../plugins/forge-skills-manager.md)、[常驻上下文 FinOps 门禁设计（DESIGN-042）](../resident-context-finops-gate.md)、[插件统一 UI 框架与公共组件规范（DESIGN-043）](../plugin-ui-framework.md)、[Nacos 技能契约](../../contracts/nacos-skills.md)。

## 1. 结论

本模块为 AI 开发者平台（AIHUB）插件与 Skill 上架流水线提供**纯离线、零外部运行时依赖、可脱离 `heluo-forge` 仓库直接运行**的确定性自动化门禁 CLI（`aihub-gate`），覆盖 `format-1` 索引强校验（`index`）、企业插件包 ADR-34 与安全闭包校验（`plugin`）及 Skill 包归档与内容安全扫描（`skill`）三类门禁。源码层复用本仓既有单一真源模块并抽离纯内存校验内核，构建层通过 `scripts/build-aihub-gate.mjs` 使用仓库既有的 `esbuild` 在系统临时目录与 `.gitignore` 忽略产物目录（如 `dist/aihub-gate/` / `output/aihub-gate/`）动态合成清单、经 `rewriteArchiveModes` 规范可执行权限位并输出**零依赖单文件 `.mjs`（附 SHA-256 摘要）**与**零依赖标准 npm CLI `.tgz`** 两种独立产物，统一面向 Node.js `>=20.11.0` 原生运行，**绝不在仓库 `services/market-index/` 下新增入库的 `package.json`**（遵循 `issue #12` 与 `AGENTS.md §3.2`）。实施阶段同步补齐 `services/market-index/index-format.mjs` 尚未落地的 `parseSemver` 修复与 `strictEnterprise` 强校验能力、同步更新 `DESIGN-012`，并将受控文档 `docs/contracts/aihub-gate.md` 确立为外部 CLI/JSON/错误码唯一真源；内网白名单地址与制品库推送路径均作为外部环境配置在流水线注入，不写入本仓库。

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
| `scripts/lib/patch-layer-blocks.mjs` | 内部模块 | 基于缩进块模型提取 `cordis.patch.yml` 全部顶层条目块 `id` 与 `name`（不受 `disabled` 写法限制） | 构建期与 `gate-plugin.mjs` 均采用 `parsePatchBlocks(text)` 提取全部顶层块 `id`/`name`，再对 `- insert:` 及 `cordis:group` 的 `config:` 子块递归解析，彻底修复 `parsePatchLayer` 遗漏 `!!js` / `config:` / `inject:` 顶层受控条目的缺陷 |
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

> **外部契约唯一真源说明**：本节与 §6 为草案期完整技术规格；实施 PR 落地时，将按受控文档规范新建 `docs/contracts/aihub-gate.md`（独立 `CORP-DSH-CONTRACT-*` 编号，受 `scripts/lib/doc-rules.mjs` `CONTROLLED` 规则校验）作为面向 AIHUB 团队的 CLI/JSON/错误码**唯一真源**，并在同一实施 PR 中将本设计正文的外部接口与错误码明细收敛为指向该契约的引用，避免双份维护漂移。

### 5.1 CLI 命令与参数规范

```sh
# 查看版本与内嵌默认底座基线
aihub-gate --version
aihub-gate --help

# 1. 校验 AIHUB 产出的 format-1 插件市场索引
aihub-gate index <index.json> \
  --registry-allowlist <url1,url2> \
  [--base <https://aihub.corp.example/plugin-index.json>] \
  [--icon-host-allowlist <host1,host2>] \
  [--homepage-host-allowlist <host1,host2>] \
  [--allow-repository] \
  [--json]

# 2. 校验待上架的企业 Forge / 部门插件包（目录或 .tgz）
aihub-gate plugin <pkg-dir-or-tgz> \
  [--enterprise-version <0.1.0>] \
  [--enterprise-pkg <path-to-package.json-or-tgz>] \
  [--require-enterprise-peer] \
  [--allow-prerelease] \
  [--json]

# 3. 校验待上架的 Skill（目录或 .zip）
aihub-gate skill <skill-dir-or-zip> \
  [--expected-name <skill-name>] \
  [--url-allowlist <host-or-prefix-list>] \
  [--strict-urls] \
  [--security-rules <rules.json>] \
  [--max-body-tokens <4000>] \
  [--max-body-lines <500>] \
  [--json]
```

| 参数 | 适用子命令 | 类型 | 默认值 / 必填 | 说明 |
|---|---|---|---|---|
| `--json` | 全部 | boolean | 选填，默认 `false` | 向 `stdout` 输出唯一 JSON 报告，抑制人类可读汇总；参数与运行异常写入 `stderr` |
| `--registry-allowlist <list>` | `index` | 逗号分隔 URL 前缀 | **必填** | 允许的 `source.registry` 企业 Artifactory 前缀白名单（同时支持 `http://` 与 `https://`）；可重复传参或逗号分隔。**缺失、为空或含非法 URL 前缀固定写 `stderr` 并以退出码 `2` 中止** |
| `--base <url>` | `index` | 绝对 `http://` 或 `https://` URL | 选填，无默认 | 索引托管基地址；用于解析相对 `icon` 路径与校验同源 `http://` 图标。省略时绝不回退为宿主机 `file://` URL |
| `--icon-host-allowlist <list>` | `index` | 逗号分隔主机名 | 选填，无默认 | 允许的外部 `icon`（非 `data:`）主机名白名单（精确小写主机名匹配）；参数语法非法退出码 `2`，未传该参数但索引含外链 `icon` 时固定产出 `INDEX_ICON_HOST_NOT_ALLOWED` 并以退出码 `1` 阻断 |
| `--homepage-host-allowlist <list>` | `index` | 逗号分隔主机名 | 选填，无默认 | 允许的 `plugins[].homepage` 主机名白名单（同时支持 `http://` 与 `https://`，精确小写主机名匹配）；参数语法非法退出码 `2`，提供时强制校验主机名命中，未命中产出 `INDEX_HOMEPAGE_HOST_NOT_ALLOWED`（退出码 `1`） |
| `--allow-repository` | `index` | boolean | 选填，默认 `false` | 放行 `plugins[].repository`（支持 `http://` 与 `https://`）；默认关闭以遵循 `#1381` 约束，避免不可达 Git 仓导致「发现」页报错 |
| `--enterprise-version <ver>` | `plugin` | exact SemVer | 选填，默认构建期注入值（`0.1.0`） | 覆盖期望匹配的 `@heluo/forge-enterprise-bundle` 精确版本；优先级高于默认基线 |
| `--enterprise-pkg <path>` | `plugin` | 文件路径 | 选填 | 读取指定企业底座 `package.json` 或 `.tgz` 提取期望版本与 `engines.dsh`；与 `--enterprise-version` 同时提供时以 `--enterprise-version` 覆盖版本 |
| `--require-enterprise-peer` | `plugin` | boolean | 选填，默认 `false` | 强制非 `@heluo/` 部门插件也必须声明精确企业底座 peer 与 `cordis:group` 组门（`@heluo/forge-*` 独立插件恒为强制） |
| `--allow-prerelease` | `plugin` | boolean | 选填，默认 `false` | 仅用于灰度/内测通道，放行插件自身版本及期望底座版本带 prerelease 后缀（生产默认阻断） |
| `--expected-name <name>` | `skill` | lowercase kebab-case | 选填 | 显式指定期望的 Skill `name`（覆盖 CI 临时目录名，或在根直放 `.zip` 形态下启用与外部预期名的一致性校验） |
| `--url-allowlist <list>` | `skill` | 逗号分隔主机名或 URL 前缀 | 选填，内置 `*.example` | 普通下载命令允许访问的企业内网/镜像地址白名单（同时支持 `http://` 与 `https://`；填裸主机名时同时放行该主机的 `http` 与 `https`） |
| `--strict-urls` | `skill` | boolean | 选填，默认 `false` | 将非白名单公网普通下载命令由 `warning` 提升为 `error` 阻断 |
| `--security-rules <path>` | `skill` | JSON 文件路径 | 选填 | 叠加外部受控安全扫描规则（`{ version: 1, rules: [...] }`，支持受控 `exclude`；读取或正则语法失败直接退出码 `2`） |
| `--max-body-tokens <n>` | `skill` | 正整数 | 选填，默认 `4000` | `SKILL.md` 正文软预算阈值（对齐 `config/resident-context-budget.json` 的 `coldSkillBodySoftWarnTokens`） |
| `--max-body-lines <n>` | `skill` | 正整数 | 选填，默认 `500` | `SKILL.md` 正文行数软预算阈值（对齐 `PLAN-048` §3.3） |

### 5.2 退出码契约

| 退出码 | 语义 | 触发条件 |
|---|---|---|
| `0` | 门禁通过 | `summary.errors === 0`（允许存在 `warning`） |
| `1` | 门禁阻断 | `summary.errors >= 1`（存在至少 1 条 `severity: "error"` 阻断项，涵盖全部待检制品不合规情形） |
| `2` | 调用或运行异常 | 未知子命令/参数、缺少必填参数（含 `index` 缺失/空 `--registry-allowlist`）、参数值语法非法（如非正整数、非法白名单 URL/主机名）、目标路径不存在或不可读、`--enterprise-pkg` / `--security-rules` 读取或语法/正则解析失败 |

> 边界区分：目标文件本身的格式或内容错误（如 `index.json` 超 2 MiB / 含 BOM / 非法 UTF-8 / 非法 JSON、`.tgz`/`.zip` 损坏或超体积上限、`package.json` 非法 JSON、外链 `icon` 未命中白名单）一律属于**待检制品不合格**，输出结构化 `findings` 并返回退出码 `1`，绝不与退出码 `2` 混淆。

### 5.3 确定性 JSON 输出契约（`schemaVersion: 1`）

```json
{
  "schemaVersion": 1,
  "toolVersion": "0.1.0",
  "gate": "plugin",
  "target": "./heluo-forge-plugin-example-0.1.0.tgz",
  "passed": false,
  "baseline": {
    "enterprisePackage": "@heluo/forge-enterprise-bundle",
    "enterpriseVersion": "0.1.0",
    "dshEngine": ">=0.3.0-rc.2"
  },
  "summary": {
    "errors": 1,
    "warnings": 1
  },
  "findings": [
    {
      "code": "ADR34_PEER_MISMATCH",
      "severity": "error",
      "file": "package.json",
      "message": "peerDependencies[\"@heluo/forge-enterprise-bundle\"] must equal 0.1.0 (got \"0.0.9\")"
    },
    {
      "code": "PLUGIN_MISSING_ICON",
      "severity": "warning",
      "file": "package.json",
      "message": "package.json does not declare an icon field"
    }
  ]
}
```

确定性约束：

1. `findings` 按固定复合键升序稳定排序，全部字符串比较使用纯 UTF-16 码元序（`a < b ? -1 : a > b ? 1 : 0`，**严禁使用受宿主区域设置影响的 `localeCompare`**）：
   - `severity`（`error` 在前，`warning` 在后）；
   - `file`（POSIX 相对路径，UTF-16 码元序）；
   - `line`（严格数值升序 `(a.line ?? -1) - (b.line ?? -1)`，无行号排在有行号之前）；
   - `code`（UTF-16 码元序）；
   - `message`（UTF-16 码元序）。
2. `file` 统一使用相对目标根的 POSIX 路径（`/` 分隔），**严禁**输出运行机绝对路径。
3. 凭据/敏感扫描命中项的 `message` 只包含规则 ID、文件名与行号（可选脱敏上下文类别），**严禁回显命中的原始密钥或路径值**。
4. `baseline` 采用具名可选字段对象（`{ enterprisePackage?: string; enterpriseVersion?: string; dshEngine?: string; securityRulesCount?: number }`），仅在对应字段有值时输出，不输出 `undefined` 或空对象。

### 5.4 纯函数内核导出面（供 CLI 与后续 `#1191` 构建期打包复用）

```ts title="核心类型与函数导出（services/market-index/lib/）"
export type GateKind = 'index' | 'plugin' | 'skill';
export type Severity = 'error' | 'warning';

export interface GateFinding {
  code: string;
  severity: Severity;
  file: string;
  line?: number;
  message: string;
}

export interface GateBaseline {
  enterprisePackage?: string;
  enterpriseVersion?: string;
  dshEngine?: string;
  securityRulesCount?: number;
}

export interface GateReport {
  schemaVersion: 1;
  toolVersion: string;
  gate: GateKind;
  target: string;
  passed: boolean;
  baseline?: GateBaseline;
  summary: { errors: number; warnings: number };
  findings: GateFinding[];
}

export interface VirtualFileEntry {
  path: string;        // POSIX relative path
  bytes: Uint8Array;
  mode?: number;       // optional unix permission bits
}

/** 字节级主入口：统一校验 <=2 MiB、无 UTF-8 BOM、fatal UTF-8 解码与 format-1 规则 */
export function auditIndexBytes(bytes: Uint8Array, options: IndexGateOptions): GateFinding[];
export function auditPluginEntries(entries: VirtualFileEntry[], options: PluginGateOptions): GateFinding[];
export function auditSkillEntries(entries: VirtualFileEntry[], options: SkillGateOptions): GateFinding[];
```

## 6. 三大子命令校验矩阵与错误码字典

### 6.1 前置补齐：`index-format.mjs` 强校验强化（承接 `#797` 并对齐上游 DSH `0.3.0-rc.2`）

2026-12-30 只读核对上游 `deepseek-ai/deepseek-harness` 标签 `dsh-v0.3.0-rc.2` 与 `dsh-v0.4.0-rc.1` 的 `packages/util/plugin-market-index/src/index.ts`，确认锁定宿主的真实原生解析规则为：
- `source.registry`：接受 `https:` 与 `http:`，拒绝凭据、`?` 与 `#`；
- `homepage`：接受 `https:` 与 `http:`（保留 query/fragment）；
- `icon`：接受 `data:image/(svg+xml|png|jpeg|webp);base64,...`（解码后 `<= 32 KiB`）、`https:`，以及**与索引地址 `indexUrl` 严格同源（`resolved.origin === indexUrl.origin`，即协议、主机与端口完全一致）的 `http:`**；任何跨源 `http:` 图标（或索引本身为 `https:` 时的 `http:` 图标）会被 DSH 原生解析器直接拒绝（`must resolve to https or the index origin`）。

据此在 `services/market-index/index-format.mjs` 完成以下向后兼容演进：

1. **修复 `parseSemver` 截断 bug**：改用首个 `-` 分割核心版本与预发布段（`const dash = withoutBuild.indexOf('-')`），正确比较含多连字符的 prerelease（如 `0.2.0-rc.1-hotfix`）。
2. **新增 `strictEnterprise` 选项**：
   - 选项签名：`{ strictEnterprise: true, allowedRegistries: string[], allowedIconHosts?: string[], allowedHomepageHosts?: string[], allowRepository?: boolean }`（非严格默认模式保持既有 `parseMarketIndex` 宽松行为与 13 项原单测零回归）；
   - 拒绝 `versions[]` 中的任何 prerelease 版本；
   - 断言输入 `versions[]` 原始顺序已严格按 SemVer 降序排列（不再静默 `.sort()` 掩盖排序错误）；
   - 强制要求每个版本显式声明 `source.registry`（防止省略时宿主读详情回退访问公共 npm 文件 CDN），接受 `http:` / `https:` 且禁止嵌入凭据/query/fragment，并按标准化 `URL` 的 `origin` + 规范化路径前缀（强制尾部 `/` 边界，防止仿冒子域绕过前缀匹配）精确命中 `allowedRegistries`；
   - 默认禁止 `plugins[].repository`（`allowRepository !== true` 时阻断，防止「发现」页发起不可达 Git 请求并报“无法连接到详细介绍的来源”）；
   - 强制要求每个插件条目提供非空 `plugins[].description`（字符串或本地化对象中每个语言值均校验 `.trim().length > 0`，对象形式须含 `en`），确保省略 `repository` 后列表与详情页简介完整；
   - **对齐 DSH `0.3.0-rc.2` / `0.4.0-rc.1` 真实协议的 `icon` 校验**：
     - `data:` 内联图标按原生 MIME 与 `<= 32 KiB` 解码字节上限校验，无需主机白名单；
     - `https:` 外部图标禁止嵌入凭据，且 `url.hostname.toLowerCase()` 必须精确命中 `allowedIconHosts`；
     - `http:` 外部图标（含经 `--base` 解析后的相对路径）禁止嵌入凭据，且**必须同时满足**：① 调用方提供了 `--base` 且 `resolved.origin === new URL(base).origin`（与索引托管源严格同源，确保锁定 DSH 宿主接受）；② `resolved.hostname.toLowerCase()` 精确命中 `allowedIconHosts`。跨源 `http:` 图标、索引为 `https:` 时的 `http:` 图标，或省略 `--base` 时的相对 / `http:` 图标，均直接阻断（`INDEX_ICON_INVALID`）；
   - `plugins[].homepage` 接受 `http:` 或 `https:`（拒绝 `javascript:`/`file:`/`data:` 等非 HTTP(S) 协议及嵌入凭据），当提供 `allowedHomepageHosts` 时强制要求 `url.hostname.toLowerCase()` 精确命中该白名单；
   - **未知字段告警**：因 DSH 原生解析器会静默丢弃 `format-1` 之外的未定义成员（见 `DESIGN-012` 附录 B），`strictEnterprise` 模式对顶层、`plugins[]`、`versions[]` 中未定义的扩展键产出 `warning`（`INDEX_UNKNOWN_FIELD`），帮助 AIHUB 及早发现字段拼写错误或误写的企业策略字段，而不阻断向后兼容扩展。
3. **新增全量诊断收集 API `inspectMarketIndex(value, indexUrl, options)`**：与抛首个异常的 `parseMarketIndex` 并行存在，收集全部 `error` 与 `warning` 供 `gate-index.mjs`（`auditIndexBytes`）一次性返回；同步为 `services/market-index/validate-index.mjs` 增加 `--strict-enterprise`、`--registry-allowlist`、`--icon-host-allowlist`、`--homepage-host-allowlist`、`--allow-repository` 透传选项。`aihub-gate index` 省略 `--base` 时绝不沿用 `validate-index.mjs` 的 `pathToFileURL(source)` 回退，直接传 `base: undefined`。

### 6.2 `index` 子命令校验矩阵

| 类别 | 错误码 | 级别 | 触发条件 |
|---|---|---|---|
| 编码与体积 | `INDEX_TOO_LARGE` | `error` | 原始索引字节数超过 `2 MiB`（对齐 DESIGN-012 §8，在 `auditIndexBytes` 字节入口校验） |
| 编码与体积 | `INDEX_BOM_FORBIDDEN` | `error` | 原始字节流包含 UTF-8 BOM（`0xEF 0xBB 0xBF`） |
| 编码与体积 | `INDEX_INVALID_JSON` | `error` | `TextDecoder('utf-8', { fatal: true })` 解码失败或无法解析为 JSON |
| 结构与标识 | `INDEX_SCHEMA_INVALID` | `error` | `format !== 1`、缺 `title`/`title.en`、`plugins` 非数组、非法 npm 包名、非法时间戳、引用未声明 `metadata` ID、重复 `label` 等 |
| 版本与排序 | `INDEX_DUPLICATE_PLUGIN` | `error` | 同一索引内存在重复 `plugins[].name` |
| 版本与排序 | `INDEX_DUPLICATE_VERSION` | `error` | 同一插件内存在重复 `versions[].version` |
| 版本与排序 | `INDEX_INVALID_SEMVER` | `error` | `version` 非精确 SemVer 或 `engines.dsh` 非合法范围 |
| 版本与排序 | `INDEX_PRERELEASE_FORBIDDEN` | `error` | 严格企业模式下存在含 `-prerelease` 的版本 |
| 版本与排序 | `INDEX_VERSIONS_NOT_DESCENDING` | `error` | 原始 `versions[]` 未按 SemVer 严格降序排列 |
| 来源与白名单 | `INDEX_SOURCE_NOT_NPM` | `error` | `source.type !== "npm"` |
| 来源与白名单 | `INDEX_REGISTRY_MISSING` | `error` | 严格企业模式下省略 `source.registry`（缺省会导致宿主读详情回退公共 npm 文件 CDN） |
| 来源与白名单 | `INDEX_REGISTRY_NOT_ALLOWED` | `error` | `source.registry` 非 `http:`/`https:`、含凭据/query/fragment 或未命中 `--registry-allowlist` |
| 详情与主页 | `INDEX_REPOSITORY_FORBIDDEN` | `error` | 严格企业模式下携带 `plugins[].repository` 且未开启 `--allow-repository`（防「发现」页不可达 Git 请求报错） |
| 详情与主页 | `INDEX_MISSING_PLUGIN_DESCRIPTION` | `error` | 严格企业模式下插件条目缺少非空 `plugins[].description`（`.trim()` 为空或语言对象缺 `en`/含空白值） |
| 详情与主页 | `INDEX_HOMEPAGE_HOST_NOT_ALLOWED` | `error` | `plugins[].homepage` 非 `http:`/`https:`、含嵌入凭据，或在指定 `--homepage-host-allowlist` 时主机名未命中白名单 |
| 图标安全 | `INDEX_ICON_INVALID` | `error` | 非法 URL、省略 `--base` 时出现相对或 `http:` 图标、跨源 `http:` 图标（`resolved.origin !== base.origin`）、非 `http:`/`https:`/`data:`、含嵌入凭据、非法 base64 `data:` MIME 或解码后超过 `32 KiB` |
| 图标安全 | `INDEX_ICON_HOST_NOT_ALLOWED` | `error` | 外链 `icon`（合法 `https:` 或同源 `http:`）主机名未命中 `--icon-host-allowlist`，或未传 `--icon-host-allowlist` |
| 展示与兼容 | `INDEX_UNKNOWN_FIELD` | `warning` | 存在 `format-1` 未定义成员（DSH 原生解析器将静默丢弃） |
| 展示与兼容 | `INDEX_MISSING_DESCRIPTION` | `warning` | 索引顶层缺少 `$.description` |
| 展示与兼容 | `INDEX_MISSING_HOMEPAGE` | `warning` | 插件条目缺少 `homepage`（「发现」页将缺少「来源 → 主页」完整说明链接） |
| 展示与兼容 | `INDEX_MISSING_ICON` | `warning` | 插件条目缺少 `icon` |

### 6.3 `plugin` 子命令校验矩阵

支持目录输入与 `.tgz` 输入（`.tgz` 经 `readBundleEntries` 解包校验，自动拒绝软硬链、路径穿越、`package/` 前缀缺失、重复条目及超预算归档；目录模式使用 `lstatSync` 遍历并拒绝符号链接，跳过根目录 `.git` 后按实际文件读取）。

#### 角色、依赖闭包与 ADR-34 判定边界

1. **禁止独立上架至 AIHUB 市场的角色（`PLUGIN_ROLE_FORBIDDEN`）**：
   - `role === 'base'`（`@heluo/forge-enterprise-bundle`：随员工包与桌面安装包统一交付，不经 AIHUB 插件市场单独上架）；
   - `role === 'internal'`（`@heluo/forge-core-*` 4 个底座内部件）；
   - `role === 'historical'`（`@heluo/forge-plugin-market` 历史退役包）；
   - 纯构建期静态 SDK 或无 `dsh` 插件清单声明的 `@heluo/forge-*` 工具库（如 `@heluo/forge-ui`）。
2. **构建期静态 UI SDK 运行态零残留（对齐 `CORP-DSH-ENG-003` V1.1.0 & `DESIGN-043`）**：
   - `@heluo/forge-ui` 仅允许作为源码期 `devDependencies` 并静态打包进单文件 `lib/client.js`，严禁出现在运行时 `dependencies`、`peerDependencies`、`optionalDependencies`、`bundledDependencies`、`bundleDependencies` 或归档内 `node_modules/@heluo/forge-ui/` 中。
3. **`@heluo/forge-*` 独立插件（`consumer`）与研发套件（`ENGINEERING_SUITE`）**：
   - **强制**校验 `peerDependencies["@heluo/forge-enterprise-bundle"] === expectedEnterpriseVersion`（未开 `--allow-prerelease` 时拒绝 prerelease）、`peerDependenciesMeta["@heluo/forge-enterprise-bundle"]?.optional !== true`，并强制校验 `cordis.patch.yml` 通过 `enterpriseGroupErrors`（包含 `cordis:group` 与 `forgeEnterpriseBase@<expectedEnterpriseVersion>` 组门）；
   - **禁止附加补丁层**：`@heluo/forge-*` `consumer` 包严禁携带附加 `cordis.patch.*.yml` / `cordis.patch.*.yaml` 文件（对齐 `forge-dependency-rules.mjs:92-95`）；
   - **嵌套 `@heluo/forge-*` 成员边界**：同时检查 `dependencies`、`bundledDependencies` 与 npm 同义字段 `bundleDependencies` 以及 `node_modules/`——仅 `@heluo/forge-engineering-bundle`（`ENGINEERING_SUITE`）允许携带并内嵌其声明的两个套件成员（`@heluo/forge-plugin-devops`、`@heluo/forge-plugin-gitee`，且 `enterpriseGroupErrors` 核验补丁挂载完整性），其他任何 `consumer` 包严禁依赖或捆绑底座、4 个内部件或其他 `@heluo/forge-*` 下游包。
4. **非 `@heluo/` 部门插件（如 `@corp-dev/*`）显式适配（弥补 `forgePackageRole === undefined`）**：
   - 无条件执行全部通用硬红线：禁捆绑 `ENTERPRISE_BASE` 或 4 个 `INTERNAL_MEMBERS`（涵盖 `dependencies`/`optionalDependencies`/`devDependencies`/`bundledDependencies`/`bundleDependencies`/`node_modules/`）、清单必填项、`engines.dsh`、禁未解析协议依赖、禁安装脚本、产物完整性条款及补丁安全规则；
   - 若显式声明了 `peerDependencies["@heluo/forge-enterprise-bundle"]`，或调用方传入 `--require-enterprise-peer`：执行与 `consumer` 完全一致的精确底座版本校验（拒绝 prerelease 除非 `--allow-prerelease`）、非 optional 校验与 `enterpriseGroupErrors` 组门校验；
   - 调用 `peerDependencyErrors` 校验其余 peer 时，先对 `pkg` 做浅拷贝并剔除已独立核验通过的 `ENTERPRISE_BASE` 键，防止因 `forgePackageRole(pkg) === undefined` 导致 `@corp-dev/*` 合法声明底座 peer 被误报 `has unclosed peerDependencies`。
5. **第三方运行时 `dependencies`、`peerDependencies` 与 `optionalDependencies` 准入策略**：
   - `peerDependencies`（剔除已验证的 `ENTERPRISE_BASE` 后）仅允许 `HOST_PEERS`（`react`），且必须声明 `peerDependenciesMeta.react.optional === true` 与合法 SemVer 范围；禁止任何未闭合的其他 `peerDependencies` 及任何非空 `optionalDependencies`；
   - `dependencies` 严禁出现 `workspace:`、`file:`、`link:`、`git+`、`http:`、`https:` 等不可审计协议；对 `@heluo/forge-*` 包与 `auditTarball` 保持一致（所有运行时 `dependencies` 必须为精确 SemVer 且列在 `bundledDependencies`/`bundleDependencies` 中并随包打入 `node_modules/<dep>/package.json`，禁捆绑外部或内核包）；对非 `@heluo/` 部门插件，若声明经企业 Artifactory 解析的第三方运行时 `dependencies`，要求为合法 SemVer 范围且同时检查 `bundledDependencies`/`bundleDependencies` 声明与 `node_modules/` 一致性（严禁捆绑 `@deepseek-ai/*` 内核包）。
6. **`auditTarball` 产物完整性与 `CORP-DSH-ENG-003` P10 详情页核验边界**：
   - 完整对齐 `scripts/lib/bundle-rules.mjs:361-433`（`auditTarball`）：递归校验 `main`、全部 `bin` 目标（`.tgz` 模式下同时校验文件权限位 `(mode & 0o100) !== 0`）与全部 `exports` 目标（支持字符串、通配目录及嵌套条件导出对象 `{ types, import, default, ... }`，含对象形式的 `exports["./client"]`；禁止越出包根的相对路径）均真实存在于归档/目录内；
   - `locale` 成对校验：存在 `locale/en.json` 或 `locale/zh.json` 任一文件时，要求两者成对存在且为合法 JSON；
   - 禁带文件校验：`.tgz` 归档内严禁夹带 `test/`、`tests/`、`coverage/`、`*.test.*`、`pnpm-lock.yaml` 或 `node_modules/@deepseek-ai/`；
   - **`P10` 独立用户详情页（`meta.detail`）自动化适用边界**：当插件携带 `locale/zh.json` 或 `locale/en.json` 时，门禁执行与 `tests/plugin-display-metadata.test.mjs` 对齐的确定性检查——核验 `meta.title`、`meta.detail` 非空、`meta.detail` 指向的文件已打入包内、**不指向 `README.md`**、首行严格匹配 `# ${meta.title}` 且不含越出包目录的相对链接（`..`）；对 `@heluo/forge-*` 包违规报 `error`，对第三方 `@corp-dev/*` 插件报 `warning`（文案可读性与三段式篇幅等主观质量项仍由人工 PR 评审把关，不在静态 CLI 中做启发式误杀）。
7. **源码态 vs 发布 `.tgz` 诊断语义**：
   - 对本仓源码目录运行 `plugin` 门禁时，因源码树 `peerDependencies["@heluo/forge-enterprise-bundle"]` 为 `"workspace:*"`，门禁精准产出 `PLUGIN_UNRESOLVED_DEPENDENCY` 与 `ADR34_PEER_MISMATCH`（如实阻止将未打包源码直接发布至 Artifactory）；同时 `devDependencies`（如 `packages/forge-plugin-mail` 的 `"@heluo/forge-ui": "workspace:*"`）不触发运行时依赖误报；
   - 对 `scripts/build-enterprise-bundle.mjs` 产出的发布 `.tgz` 运行 `plugin` 门禁应 0 error 通过。

#### 补丁安全受保护集合与窄 YAML 子集白名单

任何上架插件的 `cordis.patch.yml`（及非 `consumer` 的附加补丁文件）必须同时通过**窄 YAML 子集语法校验**与**受保护 `id` + 受保护包 `name` 递归防护**：

1. **窄 YAML 子集白名单（零外部 YAML 依赖防解析差异绕过）**：
   - 顶层必须为块序列（缩进 `0` 的 `- ` 行），拒绝顶层流式 `[`/`{` 或顶层映射；
   - 拒绝**任意** YAML 标签（`!` / `!!`，不限于 `!!js`），拒绝锚点/别名/合并键（`&anchor`、`*alias`、`<<:`）；
   - 拒绝在行条目或数组结构位使用流式语法（如 `- { id: ... }`、`- [ ... ]`、`- insert: [ ... ]` 或嵌套 `config:` 中的流式数组条目），仅放行合法属性标量位的既有窄写法（`inject: { forgeEnterpriseBase: true, 'forgeEnterpriseBase@<ver>': true }`、`inject: [...]` 与空对象 `config: {}`）。
2. **受保护 `id` 集合（构建期自动同步，修复 `parsePatchLayer` 遗漏）**：
   - **官方禁用 7 行（`OFFICIAL_ROWS`）**：`deepseek-account`、`ui-settings-account`、`llm-deepseek-account`、`llm-deepseek`、`llm-pi-ai`、`ui-settings-models`、`credentials`；
   - **底座 `cordis.patch.yml` 全部顶层块 `id` 与 `- insert:` 子行 `id`（由 `parsePatchBlocks` + 递归 `- insert:` 全量提取，不限 `disabled` 写法）**：当前完整覆盖 `ui-brand-official`、`ui-account-notifications`、`ui-cua`（`!!js`）、`app-cast`、`workspace-dependencies`（`!!js`）、`skill-office`（仅 `config:`）、`plugin-manager`（仅 `config:`）、`compaction-basic`（仅 `inject:`）、`heluo-credentials-keychain`、`heluo-policy`、`heluo-iam`、`heluo-brand`、`heluo-compaction-defaults`、`heluo-enterprise-base`、`heluo-enterprise-management`；后续随 [CORP-DSH-PLAN-052](../../plans/2026-12-27-dsh-0.4.0-rc.2-upgrade-implementation-plan.md) 升级至 DSH `0.4.0-rc.2` 后新增的 `auxiliary-model*` 及 CUA 受控条目在重跑 `build:aihub-gate` 时自动纳入；
   - **宿主与历史安全保留条目**：`forge-iam`、`forge-policy`、`dsh-credentials`、`dsh-sandbox-policy`、`dsh-permission-presets`、`cua-macos`、`cua-windows`。
3. **受保护官方与底座包 `name` 集合（防自定义 `id` 绕过）**：
   - 禁止任何上架插件在顶层条目、`- insert:` 子行或 **`cordis:group` 递归子行（`config:` 下各层）**中挂载以下包名：
     - `packages/forge-enterprise-bundle/src/managed-plugins.mjs` 的 `exclusiveRows` 与 `ownedRows` 全部包名；
     - `packages/forge-enterprise-bundle/cordis.patch.yml` 全部顶层块与 `- insert:` 声明的 `name`；
     - 任意 `@deepseek-ai/*` 官方内核/上游包（防止以自定义 `id` 重启任意官方账号、模型、明文凭据或插件管理器包）；
     - `@heluo/forge-enterprise-bundle`（含子路径）、4 个 `@heluo/forge-core-*` 内部件与 `@heluo/forge-plugin-market`。

#### `plugin` 错误码表

| 类别 | 错误码 | 级别 | 触发条件 |
|---|---|---|---|
| 归档安全 | `PLUGIN_ARCHIVE_INVALID` | `error` | `.tgz` 损坏、超体积上限、含软硬链、路径穿越或目录含 symlink |
| 归档安全 | `PLUGIN_MANIFEST_MISSING` | `error` | 缺少根 `package.json` 或非法 JSON |
| 角色准入 | `PLUGIN_ROLE_FORBIDDEN` | `error` | 试图独立上架企业底座（`role === 'base'`）、底座内部件（`forge-core-*`）、历史包（`forge-plugin-market`）或纯构建期静态 SDK（如 `@heluo/forge-ui`、无 `dsh` 清单的内部工具库） |
| 清单字段 | `PLUGIN_MISSING_FIELD` | `error` | `package.json` 缺少非空 `name`、`version` 或 `description` |
| 清单字段 | `PLUGIN_INVALID_NAME` | `error` | `name` 不符合合法 npm 包名规则 |
| 清单字段 | `PLUGIN_INVALID_VERSION` | `error` | `version` 非精确稳定 SemVer（未开 `--allow-prerelease` 时拒绝 prerelease） |
| 清单字段 | `PLUGIN_MISSING_ENGINES_DSH` | `error` | 未声明 `engines.dsh` 或值为 `*` / `workspace:` / 非法 SemVer 范围 |
| 依赖安全 | `PLUGIN_UNRESOLVED_DEPENDENCY` | `error` | `dependencies`、`peerDependencies`、`optionalDependencies` 中存在 `workspace:`、`file:`、`link:`、`git+`、`http:`、`https:` 等不可审计协议，或 `@heluo/forge-*` 包存在未闭合运行时依赖 |
| 依赖安全 | `PLUGIN_UNCLOSED_PEER_OR_OPTIONAL` | `error` | 声明了 `ENTERPRISE_BASE` / `HOST_PEERS`（`react` 可选 SemVer 范围）之外的 `peerDependencies`，或声明了非空 `optionalDependencies` |
| 依赖安全 | `PLUGIN_FORBIDDEN_KERNEL_DEP` | `error` | 声明了对 `@deepseek-ai/dsh` 内核包的直接依赖，或在 `bundledDependencies`/`bundleDependencies` 中捆绑 `@deepseek-ai/*` |
| 依赖安全 | `PLUGIN_BUILD_SDK_RUNTIME_DEP` | `error` | 运行态依赖、`bundledDependencies`/`bundleDependencies` 或 `node_modules/` 中残留构建期静态 SDK（`@heluo/forge-ui`） |
| 依赖安全 | `PLUGIN_INSTALL_SCRIPT` | `error` | `scripts` 中声明了 `preinstall`、`install`、`postinstall` 或 `prepare` |
| 产物完整性 | `PLUGIN_ENTRY_MISSING` | `error` | `main`、`bin`、任意 `exports`（含条件导出对象与 `exports["./client"]`）指向的文件不存在或越出包根，或 `bundledDependencies`/`bundleDependencies` 声明的成员缺少 `node_modules/<dep>/package.json` |
| 产物完整性 | `PLUGIN_BIN_NOT_EXECUTABLE` | `error` | `.tgz` 中声明的 `bin` 目标缺少可执行权限位（`(mode & 0o100) === 0`） |
| 产物完整性 | `PLUGIN_LOCALE_INCOMPLETE` | `error` | 存在 `locale/en.json` 或 `locale/zh.json` 但缺失另一语言文件或 JSON 非法 |
| 产物完整性 | `PLUGIN_DETAIL_DOC_INVALID` | `error`（`@heluo/forge-*`）/ `warning`（第三方） | 含 `locale/` 的插件缺少有效 `meta.title`/`meta.detail`、`meta.detail` 指向 `README.md`、文件缺失、首行不匹配 `# ${meta.title}` 或含越出包根的相对链接（`CORP-DSH-ENG-003` P10） |
| 交付纯净度 | `PLUGIN_FORBIDDEN_FILE` | `error` | `.tgz` 归档内夹带 `test/`、`tests/`、`coverage/`、`*.test.*`、`pnpm-lock.yaml` 或 `node_modules/@deepseek-ai/` |
| ADR-34 | `ADR34_PEER_MISSING` | `error` | 应声明底座依赖的包缺少 `peerDependencies["@heluo/forge-enterprise-bundle"]` |
| ADR-34 | `ADR34_PEER_MISMATCH` | `error` | `peerDependencies["@heluo/forge-enterprise-bundle"]` 非精确版本、含未授权 prerelease、与期望底座版本不匹配，或标为 `optional: true` |
| ADR-34 | `ADR34_BASE_OR_INTERNAL_BUNDLED` | `error` | 在 `dependencies`/`optionalDependencies`/`devDependencies`/`bundledDependencies`/`bundleDependencies`/`node_modules/` 中嵌套了底座、4 个内部件或未获套件授权的 `@heluo/forge-*` 成员 |
| ADR-34 | `ADR34_GATE_INVALID` | `error` | 缺失声明的 `cordis.patch.yml` 或未通过 `enterpriseGroupErrors`（缺少 `cordis:group` / `forgeEnterpriseBase@<ver>` 或套件成员声明不全） |
| 补丁安全 | `PATCH_NOT_ARRAY` | `error` | `cordis.patch.yml` 顶层非块序列 YAML 数组 |
| 补丁安全 | `PATCH_YAML_SYNTAX_FORBIDDEN` | `error` | 补丁包含任意 `!`/`!!` 标签（含 `!!js`）、锚点/别名/合并键（`&`/`*`/`<<:`）或结构位流式语法（`- { ... }`、`- [ ... ]`、`- insert: [ ... ]`） |
| 补丁安全 | `PATCH_EXTRA_LAYER_FORBIDDEN` | `error` | `@heluo/forge-*` `consumer` 包夹带附加补丁层 `cordis.patch.*.yml` / `cordis.patch.*.yaml` |
| 补丁安全 | `PATCH_INCLUDE_FORBIDDEN` | `error` | 补丁包含 `cordis:include` 包外引入 |
| 补丁安全 | `PATCH_UNSAFE_PATH` | `error` | 补丁含 `../` 越界路径、绝对路径或 Windows 盘符路径 |
| 补丁安全 | `PATCH_PROTECTED_ROW_OVERRIDE` | `error` | 补丁顶层、`- insert:` 或 `cordis:group` 递归子行试图改写、禁用或挂载受保护条目 `id` 或受保护官方/底座包 `name`（含任意 `@deepseek-ai/*`） |
| 补丁安全 | `PATCH_DISABLES_ROW` | `error` | 非企业底座的业务插件在补丁中声明顶层 `disabled: true` 试图关闭其他组件 |
| 展示完整度 | `PLUGIN_MISSING_ICON` | `warning` | 未声明 `icon` 字段或声明的本地图标文件不存在 |
| 展示完整度 | `PLUGIN_MISSING_README` | `warning` | 缺少根目录 `README.md` |

### 6.4 `skill` 子命令校验矩阵

支持目录输入与 `.zip` 输入：

- **ZIP 安全预算**：归档压缩体积上限 **`10 MiB`**（对齐 Nacos 客户端下载硬限 `10 << 20`）、解压总大小上限 **`32 MiB`**、单文件上限 **`10 MiB`**、`SKILL.md` 单文档上限 **`256 KiB`**、最大条目数 **`1000`**、单路径最长 **`512` 字符**、最大目录深度 **`64`**；由 `scripts/lib/zip-archive.mjs` 原生阻断 Unix symlink/非常规文件、加密条目、ZIP64、路径穿越（`..`、绝对路径、`\`、`\0`）、重复条目与 CRC-32 篡改；并校验可移植文件名段（拒绝 Windows 保留设备名、控制字符、大小写碰撞重复路径）。
- **目录模式**：递归 `lstatSync` 遍历，遇到任意符号链接即报 `ZIP_SYMLINK_FORBIDDEN`（统一安全码），并执行同等文件数、深度与总体积预算。
- **根目录布局与 `name` 一致性规则**：兼容 Nacos 导出的两种合法形态——
  - **形态 ①（根直放 `.zip`：`SKILL.md` 直接位于归档根）**：校验 `frontmatter.name` 为非空、`<= 64` 个 UTF-16 码元（`String.prototype.length`，与 `scripts/check-skills.mjs:424` 一致）的 lowercase kebab-case（`/^[a-z0-9]+(-[a-z0-9]+)*$/u`），**绝不与外部 `.zip` 文件名比对**（避免带版本号或 CI 随机临时文件名误杀）；仅当调用方显式传入 `--expected-name` 时校验 `name === expectedName`。
  - **形态 ②（单顶层目录 `.zip`：`<dir>/SKILL.md`）**：要求仅存在唯一顶层目录，且 `frontmatter.name === <dir>`（若同时传入 `--expected-name`，亦须一致）；后续 `file` 路径与 `rule.paths` 均基于剥离顶层目录后的相对 Skill 根路径计算。
  - **目录输入**：要求 `frontmatter.name === basename(dir)`；当调用方在 CI 临时目录传入 `--expected-name <name>` 时以 `expectedName` 替代 `basename(dir)` 比对。
  - `frontmatter.description` 要求非空（`.trim().length > 0`）、非块标量（对齐 `check-skills.mjs:439`）且 `description.length <= 1024`（UTF-16 码元计量，与 `scripts/check-skills.mjs:437` 一致）。
- **文本扫描范围与防 NUL / UTF-16 绕过红线**：
  - **已知文本/脚本/代码文件**（扩展名命中 `.md`/`.sh`/`.bash`/`.zsh`/`.py`/`.js`/`.ts`/`.mjs`/`.cjs`/`.jsx`/`.tsx`/`.json`/`.yaml`/`.yml`/`.txt`/`.ps1`/`.psm1`/`.bat`/`.cmd`/`.toml`/`.ini`/`.env`/`.xml`/`.svg`/`.html`/`.css`/`.sql`，或任何前 2 字节为 `#!` shebang 的无扩展名脚本）**严禁因含 NUL 字节跳过扫描**：
    - 检测到 UTF-16LE（`0xFF 0xFE`）或 UTF-16BE（`0xFE 0xFF`）BOM 时，直接报 `SKILL_TEXT_ENCODING_INVALID`（`error`，要求可移植 Skill 使用无 NUL 的 UTF-8），同时仍在内存中解码为 UTF-16 补扫全部安全规则以暴露隐藏载荷；
    - 检测到非法 UTF-8 字节流或裸 NUL 字节（`0x00`）时，直接报 `SKILL_TEXT_ENCODING_INVALID`（`error`），杜绝单字节注入绕过扫描。
  - **非文本二进制资源**（如 `.png`/`.jpg`/`.jpeg`/`.webp`/`.gif`/`.ico`/`.woff2`/`.ttf`/`.pdf` 或其他非文本扩展名且无 `#!` shebang 的文件）：仅当不含文本扩展名与 `#!` 且前 8 KiB 含 NUL 字节时跳过文本正则扫描，仍计入归档体积、文件数、路径与 symlink 校验。

#### 危险模式与软警告判定口径

1. **高危凭据扫描（`error`）**：
   - 复用 `SECRETS`（私钥块、GitHub Token、`sk-*` API Key、AWS Access Key、URL 内嵌账密）；
   - 新增规则：明文 `Authorization` Bearer 令牌（排除常见占位符变量）、企业常见通用 `api_key` / `secret_key` / `password` 字段硬编码字面量（长度 ≥ 16 且非占位变量）。
2. **本机路径与个人信息泄露（`error`）**：
   - 复用 `PERSONAL_PATH`（macOS/Linux/Windows 本机用户家目录绝对路径与个人 Agent 配置目录环境变量路径，权威正则见 `scripts/check-skills.mjs`）与 `HOST_PATH`（权威正则见 `scripts/lib/sensitive-patterns.mjs`）。
3. **高危外链下载执行模式（`error`，抗续行符绕过）**：
   - 扫描前先统一将 `\r\n` 规范为 `\n`，并折叠 Shell 反斜杠续行（`\\\n`）与 PowerShell 反引号续行（`` `\n ``）为逻辑行（同时保留起始原始行号映射）；
   - 拦截管道与命令替换直接执行模式：`curl ... | sh/bash/zsh/dash/python/node`、`wget ... | sh/bash/...`、`sh/bash -c "$(curl/wget ...)"`、`bash <(curl/wget ...)`、`powershell` 的 `iwr`/`Invoke-WebRequest`/`Invoke-RestMethod` 管道 `iex`/`Invoke-Expression`、`powershell -enc/-EncodedCommand`。
4. **Markdown 链接防编码越界（`SKILL_BROKEN_LINK`）**：
   - 明确复用 `scripts/check-skills.mjs:303-327`（`fileLink`）语义：提取链接后先剥离 `#fragment` 与 `?query`，执行 `decodeURIComponent` 解码，再校验是否含 `..` 越出 Skill 根、绝对路径、`file:`、Windows 盘符或 `~/`，随后基于内存虚拟文件表与 `collectHeadingSlugsFromText(text)` 校验目标文件与 `#anchor` 存在性（阻断 `..%2f`、`%2e%2e/` 等编码越界绕过）。
5. **普通非白名单公网下载命令（默认 `warning`，`--strict-urls` 升 `error`）**：
   - 在折叠续行后的逻辑行上检测 `curl`/`wget`/`Invoke-WebRequest` 后携带显式 `http://` 或 `https://` URL，若主机名未命中 `--url-allowlist` 且不属于标准占位域（`*.example`、`example.*`）与本机回环地址，输出 `SEC_UNTRUSTED_DOWNLOAD_URL`。
6. **外部受控安全规则（`--security-rules`，零内联自豁免 + 防 `/g` 漂移与 ReDoS）**：
   - 由独立的纯内存模块 `services/market-index/lib/security-rules.mjs` 解析 `{ "version": 1, "rules": [{ "id", "severity", "pattern", "flags", "paths", "exclude", "description" }] }`（**不导入 `scripts/sensitive-scan/lib.mjs`**）；
   - `severity: "high" | "critical" | "error"` 映射为 `error`，`medium` / `low` / `warning` 映射为 `warning`；
   - **严格禁止自豁免（`CORP-DSH-ENG-003` P4）**：待检 Skill 归档内任何文件中的 `security-scan: allow` 等内联注释均**不生效**（内置规则与 `--security-rules` 均严禁采信不可信归档内的豁免声明）；确需豁免时仅允许 AIHUB 流水线调用方在外部受控 `--security-rules` 中通过规则级 `exclude` 配置注入；
   - **匹配健壮性**：启动时一次性编译并校验全部自定义正则（单条 `pattern` 长度上限 `1024` 字符，非法正则或非法标志直接以退出码 `2` fail-closed 中止）；每次对文件/行执行匹配前强制重置 `regex.lastIndex = 0`（防止 `/g` 或 `/y` 标志造成状态泄漏漏报）；`rule.paths` 与 `rule.exclude` 严格按相对 Skill 根的 POSIX 路径匹配；单文本文件扫描字节上限设为 `1 MiB`（对齐 `DEFAULT_MAX_FILE_BYTES`），超出上限的文本文件拒绝静默跳过，输出 `SKILL_TEXT_FILE_TOO_LARGE`（`error`）防 ReDoS 与大文本盲区。
7. **软警告确定性判据（`warning`）**：
   - `SKILL_BODY_OVER_BUDGET`：`estimateWeightedV1Tokens(body) > maxBodyTokens`（默认 `4000`）或正文非空行数 `> maxBodyLines`（默认 `500`）或 `SKILL.md` 字节数 `> 32 KiB`，提示拆分至 `references/`；
   - `SKILL_MISSING_EXAMPLES`：综合检查 `SKILL.md` 及同包 `references/*.md`——若既无包含“示例 / Example / Usage / 用法 / 场景”字样的二级/三级标题，也无任何 fenced 代码块，且 frontmatter 未提供 `positive_examples`、正文亦无显式场景→工具调用映射列表，则报 `warning`（避免对按 FinOps 原则将详述拆分至冷层 `references/` 的精简 Skill 如 `xiaoyuan-mail` 产生误报）。

#### `skill` 错误码表

| 类别 | 错误码 | 级别 | 触发条件 |
|---|---|---|---|
| 归档安全 | `ZIP_INVALID_ARCHIVE` | `error` | ZIP 损坏、CRC-32 不一致、加密、ZIP64 或压缩方式不受支持 |
| 归档安全 | `ZIP_PATH_TRAVERSAL` | `error` | 含 `..`、绝对路径、反斜杠、`\0`、不可移植文件名段或大小写冲突重复路径 |
| 归档安全 | `ZIP_SYMLINK_FORBIDDEN` | `error` | ZIP 含 Unix symlink/特殊文件，或目录包含符号链接 |
| 归档安全 | `ZIP_LIMIT_EXCEEDED` | `error` | 归档超 `10 MiB`、解压总大小超 `32 MiB`、单文件超 `10 MiB`、文件数超 `1000` 或深度超 `64` |
| 编码安全 | `SKILL_TEXT_ENCODING_INVALID` | `error` | 已知文本/脚本扩展名文件或 `#!` 脚本含 UTF-16 BOM、非法 UTF-8 字节流或裸 NUL 字节（防止 NUL/UTF-16 绕过文本扫描） |
| 编码安全 | `SKILL_TEXT_FILE_TOO_LARGE` | `error` | 单个待扫描文本文件超过 `1 MiB` 扫描上限（防止大文本盲区与 ReDoS） |
| Skill 契约 | `SKILL_MD_MISSING` | `error` | 根目录与唯一顶层目录下均未找到 `SKILL.md`，或 `SKILL.md` 超 `256 KiB` |
| Skill 契约 | `SKILL_FRONTMATTER_INVALID` | `error` | 缺少或未闭合 YAML frontmatter、语法非法 |
| Skill 契约 | `SKILL_NAME_INVALID` | `error` | 缺 `name`、非 lowercase kebab-case、超 64 UTF-16 码元；或单顶层目录 `.zip`/目录模式下与目录名（或 `--expected-name`）不一致（根直放 `.zip` 不比对外部 `.zip` 文件名） |
| Skill 契约 | `SKILL_DESCRIPTION_INVALID` | `error` | 缺 `description`、`.trim()` 为空、使用块标量或超 1024 UTF-16 码元 |
| Skill 契约 | `SKILL_H1_COUNT_INVALID` | `error` | 正文（排除代码围栏）H1 标题数量不等于 1 |
| Skill 契约 | `SKILL_BROKEN_LINK` | `error` | 经 `decodeURIComponent` 与 `?`/`#` 剥离后相对链接越出 Skill 根、指向不存在文件或 `#anchor` 不匹配目标标题 |
| 敏感与安全 | `SEC_PERSONAL_PATH` | `error` | 命中 `PERSONAL_PATH` 或 `HOST_PATH` 本机绝对路径/个人环境路径 |
| 敏感与安全 | `SEC_CREDENTIAL_LEAK` | `error` | 命中 `SECRETS`、明文 Bearer Token 或高危硬编码密钥 |
| 敏感与安全 | `SEC_DANGEROUS_PIPE_EXEC` | `error` | 折叠 Shell/PowerShell 续行符后命中 `curl\|sh`、`wget\|bash`、`iwr\|iex` 等远程下载直接执行模式 |
| 敏感与安全 | `SEC_CUSTOM_RULE_MATCH` | `error` / `warning` | 命中 `--security-rules` 外部受控安全规则（忽略归档内任何内联豁免注释） |
| 敏感与安全 | `SEC_UNTRUSTED_DOWNLOAD_URL` | `warning`（`--strict-urls` 为 `error`） | 文本含指向非白名单公网域名的下载命令 |
| 质量建议 | `SKILL_BODY_OVER_BUDGET` | `warning` | 正文超过 token（`4000`）、行数（`500`）或字节（`32 KiB`）推荐预算 |
| 质量建议 | `SKILL_MISSING_EXAMPLES` | `warning` | 缺少使用示例章节、代码块或 `positive_examples` |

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
4. 生成 `SHA256SUMS.txt`（覆盖 `aihub-gate.mjs` 与 `heluo-aihub-gate-<version>.tgz`）。

### 10.2 Node `>=20.11.0` 跨版本兼容红线

全仓独立产物统一以 **Node.js `>=20.11.0`** 为运行下限（`engines.node: ">=20.11.0"`），打包进入独立产物的全部代码必须遵守：

- 严禁调用 Node 22+ 新增 API（如 `node:zlib` 的 `crc32`、`Promise.withResolvers` 在 Node 20 中的差异、`node:sqlite`）。
- 仅使用 Node `20.11.0+` 全系稳定的 `node:fs`、`node:path`、`node:crypto`、`node:zlib`（`gunzipSync`/`inflateRawSync`）、`node:url`、`TextDecoder`。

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
| 单元：`plugin` 门禁 | 合法打包 `.tgz` 通过；`role === 'base'`、内部件、历史包与 `@heluo/forge-ui` 纯构建 SDK 阻断；`@heluo/forge-engineering-bundle` 套件成员规则正反例；ADR-34 peer 缺失/版本不匹配/prerelease/optional 阻断；同时核验 `bundledDependencies` 与 `bundleDependencies`；非 `@heluo/` 部门插件（`@corp-dev/*`）声明底座 peer 或开启 `--require-enterprise-peer` 时不被 `peerDependencyErrors` 误杀，且捆绑底座/4 内部件必被拦截；`workspace:`/`file:`/`link:` 与未闭合 peer/optional 阻断；安装脚本阻断；`parsePatchBlocks` 覆盖 `ui-cua`/`workspace-dependencies`/`skill-office`/`plugin-manager`/`compaction-basic` 全部 5 条受控行 + `OFFICIAL_ROWS` 7 行；拦截“自定义 `id` + 官方/底座受禁包 `name`”与 `cordis:group` 递归子行绕过；拒流式行 `{}`/`[]`、锚点别名 `&`/`*`/`<<:`、任意 `!`/`!!` 标签及 `consumer` 附加 `cordis.patch.*.yml`；对齐 `auditTarball` 校验 `main`/`bin`（含 `.tgz` `0o100` 可执行位）/条件对象 `exports`/`locale` 成对/禁带 `coverage/` 与 `pnpm-lock.yaml` 与 `node_modules/@deepseek-ai/`；验证 P10 `meta.detail` 检查 | `node --test services/market-index/test/aihub-gate-plugin.test.mjs` |
| 单元：`skill` 门禁 | 合法目录与 `.zip`（根直放形态 ① 与单顶层目录形态 ②）通过；验证根直放 `.zip` 不与外部 `.zip` 文件名比对（如 `foo-0.1.0.zip` 正常通过）及 `--expected-name` 生效；ZIP 路径穿越、Unix symlink、目录 symlink、加密 ZIP、超 10 MiB、超文件上限阻断；验证文本/脚本含裸 NUL 或 UTF-16 BOM 报 `SKILL_TEXT_ENCODING_INVALID` 且不跳过安全扫描；验证 `curl ... \\\n \| sh` 与 PowerShell 反引号续行被 `SEC_DANGEROUS_PIPE_EXEC` 阻断；验证 `..%2f` URL 编码越界被 `SKILL_BROKEN_LINK` 阻断；验证归档内联 `security-scan: allow` **无效**（不豁免）；验证 `--security-rules` `/g` 正则多次连续命中不漏报、`rule.paths` 相对 Skill 根匹配、`exclude` 仅从外部生效及超 `1 MiB` 文本文件报 `SKILL_TEXT_FILE_TOO_LARGE`；公网下载默认 warning 与 `--strict-urls` 升 error；超 token/行数预算与缺示例 warning | `node --test services/market-index/test/aihub-gate-skill.test.mjs` |
| 契约与 CLI | `--json` Schema 字段完整（含具名可选 `baseline`）、findings 按 UTF-16 码元序与数值 `line` 确定性排序、退出码 `0`/`1`/`2` 精确分流 | `node --test services/market-index/test/aihub-gate-cli.test.mjs` |
| 脱仓隔离集成测试 | 运行 `scripts/build-aihub-gate.mjs` 生成单文件 `aihub-gate.mjs` 与 `.tgz` → 断言 `.tgz` 内 `package/aihub-gate.mjs` 权限为 `0o755` 且产物不含 `node:child_process` → 用 `grep '  aihub-gate\.mjs$' SHA256SUMS.txt \| sha256sum -c -` 校验摘要 → **将产物复制到 OS 临时空目录（`cwd` 不在 `heluo-forge` 仓库内）** 分别执行 `index`/`plugin`/`skill` 正反用例 | `node --test services/market-index/test/aihub-gate-standalone.test.mjs` |
| 本仓全量制品自测 | 对本仓库全部可独立交付的 `@heluo/forge-*` 插件（含 `forge-plugin-mail`、`forge-plugin-skills-manager` 等）打包 `.tgz` 实跑 `plugin`（预期全部 0 error 通过），对源码目录实跑（预期精准诊断 `workspace:*` 且不误报 `devDependencies["@heluo/forge-ui"]`），对 `@heluo/forge-enterprise-bundle`/`@heluo/forge-ui`/`forge-core-*`/`forge-plugin-market` 实跑（预期 `PLUGIN_ROLE_FORBIDDEN` 阻断），对全部随包 `packages/*/skills/*` 与 `.agents/skills/*` 实跑 `skill` 并记录准确诊断报告 | 自测脚本 / 验收记录 |
| 全仓门禁回归 | 提交前全量静态门禁 + 文档门禁 + 全部单元测试 | `pnpm check` |

### 11.2 实施完成判据（Definition of Done）

1. `services/market-index/index-format.mjs` 修复 `parseSemver` 并实现 `strictEnterprise` 与 `inspectMarketIndex`；`scripts/lib/doc-rules.mjs` 抽离纯内存 `collectHeadingSlugsFromText`；既有单测零回归。
2. `services/market-index/aihub-gate.mjs` 及纯函数内核实现 `index` / `plugin` / `skill` 三子命令、`--json` 契约与 `0`/`1`/`2` 退出码。
3. `scripts/build-aihub-gate.mjs` 成功构建单文件 `aihub-gate.mjs`、经 `rewriteArchiveModes` 规范 `0o755` 权限位的 `heluo-aihub-gate-<ver>.tgz` 与 `SHA256SUMS.txt`，并在脱离本仓库的独立临时目录完成自动化冒烟验收。
4. 全量正反例单测、本仓插件与 Skill 自测及 `pnpm check` 全部通过。
5. 同步完成受控外部契约 `docs/contracts/aihub-gate.md`（符合 `CONTROLLED` 规则并在 `docs/DOCUMENT-REGISTER.md` 登记）、同步更新 [DESIGN-012](market-index.md) 与 [services/market-index/README.md](../../../services/market-index/README.md)，并将本设计正文外部接口/错误码明细收敛为引用 `docs/contracts/aihub-gate.md`。

## 12. 拟变更文件清单与收口边界

### 12.1 拟新增 / 修改文件清单

| 文件路径 | 动作 | 职责 |
|---|---|---|
| `services/market-index/index-format.mjs` | 修改 | 修复 `parseSemver`；新增 `strictEnterprise`（含 DSH `0.3.0-rc.2` 对齐的同源 `http:` icon 与未知字段 warning）及 `inspectMarketIndex` |
| `services/market-index/validate-index.mjs` | 修改 | 透传 `--strict-enterprise` 及白名单参数 |
| `scripts/lib/doc-rules.mjs` | 修改 | 抽离纯内存导出 `collectHeadingSlugsFromText(text)`，保持 `collectHeadingSlugs(file)` 兼容 |
| `services/market-index/lib/gate-report.mjs` | 新增 | 统一 `GateReport` 构造、纯 UTF-16 码元序与数值 `line` 确定性排序及人类可读/JSON 渲染 |
| `services/market-index/lib/gate-index.mjs` | 新增 | `index` 字节级纯函数校验核（`auditIndexBytes`：2 MiB、无 BOM、fatal UTF-8、无 `pathToFileURL` 回退） |
| `services/market-index/lib/gate-plugin.mjs` | 新增 | `plugin` 纯函数校验核（角色与套件、`@corp-dev/*` 适配、ADR-34、`bundleDependencies`、`auditTarball` 对齐、P10、`parsePatchBlocks` 递归受保护 id/name 防护与窄 YAML 子集） |
| `services/market-index/lib/gate-skill.mjs` | 新增 | `skill` 纯函数校验核（ZIP/目录安全、三种布局 `name` 规则、防 NUL/UTF-16 绕过、续行折叠、`decodeURIComponent` 链接校验、预算/示例） |
| `services/market-index/lib/security-rules.mjs` | 新增 | 独立纯内存安全规则引擎（复用 `SECRETS`/`PERSONAL_PATH`/`HOST_PATH` + 外部受控 `--security-rules` 加载，不导入 `scripts/sensitive-scan/lib.mjs`，零内联自豁免，强制重置 `lastIndex` 与单文件 1 MiB 扫描上限） |
| `services/market-index/aihub-gate.mjs` | 新增 | 仓内 CLI 入口（同时作为 `esbuild` 独立打包入口） |
| `scripts/build-aihub-gate.mjs` | 新增 | 零依赖单文件 `.mjs` + 经 `os.tmpdir()` 与 `rewriteArchiveModes` 构建的 npm `.tgz` + `SHA256SUMS.txt` 构建器 |
| `package.json` | 修改 | 新增 `gate:aihub` 与 `build:aihub-gate` 快捷脚本 |
| `services/market-index/test/*.test.mjs` | 新增 / 修改 | 全量正反例单测与脱仓隔离执行测试 |
| `services/market-index/README.md` | 修改 | 补充 `aihub-gate` 与独立构建使用说明 |
| `docs/design/services/market-index.md` | 修改 | 同步更新企业 `format-1` 严格契约补充条款与附录 B 对 DSH `0.3.0-rc.2` 原生 `http:` 同源图标 / `http:` 主页核验事实 |
| `docs/design/services/aihub-gate.md` | 新增 / 实施期收敛 | 本详细设计文档（`CORP-DSH-DESIGN-044`）；实施 PR 中将外部接口与错误码明细收敛为引用 `docs/contracts/aihub-gate.md` |
| `docs/design/README.md` | 修改 | §3 独立服务表登记 `aihub-gate` 设计入口 |
| `docs/contracts/aihub-gate.md` | 新增（实施 PR） | 受控文档（按 `scripts/lib/doc-rules.mjs` `CONTROLLED` 规则配唯一 `CORP-DSH-CONTRACT-*` 编号、10 项 `## 文档信息`、`编制依据`、`关联文档` 并登记至 `docs/DOCUMENT-REGISTER.md`），作为 AIHUB CLI/JSON/错误码唯一真源 |
| `docs/DOCUMENT-REGISTER.md` | 修改（实施 PR） | 登记 `docs/contracts/aihub-gate.md` 受控编号 |
| `changelog.d/<slug>.added.md` | 新增（实施 PR） | 实施 PR 变更碎片（供 `pnpm check` 门禁校验） |

### 12.2 设计收口与外部验证边界

设计前提、协议依据与交付形态已收口：

- **双形态必交付**：单文件 `aihub-gate.mjs`（附 `SHA256SUMS.txt`）与企业 Artifactory npm 包 `@heluo/aihub-gate` 两者均须同步产出（不建容器镜像）。
- **运行环境基线**：AIHUB CI Runner 的 Node.js 主版本大于 20，统一采用 `target: 'node20'` 与 `engines.node: ">=20.11.0"`。
- **锁定宿主 `http://` 协议规则已核实**：已对照上游 `dsh-v0.3.0-rc.2`（及 `dsh-v0.4.0-rc.1`）源码核实：`source.registry` 与 `homepage` 原生支持 `http:` 与 `https:`；`icon` 原生接受 `data:`、`https:` 及与 `--base` 严格同源的 `http:`，拒绝跨源 `http:`，门禁已按此精确对齐。
- **与 `#1191` 节奏解耦与构建期打包边界**：`#1191` 计划两周后推进，接入 `services/market-index/lib/gate-skill.mjs` 时须在 `packages/forge-plugin-skills-manager/scripts/build.mjs` 中参照 `zip.ts` 以 `esbuild`（`bundle: true`）构建期静态内联打包进 `lib/`（禁运行期跨包相对导入），现有 `forge-plugin-skills-manager` 本地校验代码当前无需调整。

外部运行配置与待实测边界（均不阻塞本仓编码、独立构建与离线脱仓验收）：

- **流水线运行参数**：各网络域（开发测试网 / 办公网）的 `source.registry`、`icon`、`homepage` 与 Skill 下载域名白名单，以及企业 Artifactory 通用仓与 npm 仓的推送路径/权限，由 AIHUB 在接入流水线时按环境配置注入。
- **企业环境端到端实测**：AIHUB 企业 Artifactory 双仓推送拉取、真实生产 `format-1` 索引校验与双网终端渲染，须在实施交付后与 AIHUB 联调补齐实测证据。
