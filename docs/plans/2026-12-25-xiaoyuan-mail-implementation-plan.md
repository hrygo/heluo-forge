# 小原邮件（Zy-Mail）DSH 原生集成实施方案与演进路线

## 文档信息

| 项 | 内容 |
| --- | --- |
| 文档编号 | CORP-DSH-PLAN-050 |
| 文档名称 | 小原邮件（Zy-Mail）DSH 原生集成实施方案与演进路线 |
| 版本 | V1.0.0 |
| 文档状态 | 评审稿 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 负责 | 小原 Work 桌面壳组 / 邮件插件实施组 |
| 审核 | 待定 |
| 批准 | 待定 |
| 适用范围 | `@heluo/forge-plugin-mail` 的 M0 桌面壳融合登录桥、M1-P 策略端口、Stage 1（V1.0）实施与 Stage 2–4 增量演进路线 |
| 最后更新 | 2026-12-27 |
| 门禁 | 本地实现与离线/模拟验收已覆盖 M1-P（#1313）、M1（#1314–#1319）、M0 桌面壳登录桥与配置链（#1312）及 M2 方案 P2 代码与模拟契约（#1320）；`deploy/build.json` 已登记 `forge-plugin-mail` 并列入 `disabledExtensions` 默认禁用。真实企业 IAM（`040K-Q3`）与真实企业 Coremail（`040K-Q2`、`040H-Q2`）实机联调待验，Stage 2–4 须通过各自前置门禁后方可升评审稿并实施 |

> 编制依据：[主设计方案（`CORP-DSH-DESIGN-040 V3.0.0`）](../design/xiaoyuan-mail-native-integration.md)、[模块 8 Stage 1 实施合同（`CORP-DSH-DESIGN-040H`）](../design/xiaoyuan-mail-native-integration/08-v1-implementation-contract.md)、[模块 11 桌面壳融合登录与会话保活（`CORP-DSH-DESIGN-040K`）](../design/xiaoyuan-mail-native-integration/11-desktop-auth-and-session-bridge.md)、[模块 9 统一 SQLite 数据架构（`CORP-DSH-DESIGN-040I`）](../design/xiaoyuan-mail-native-integration/09-sqlite-data-model.md)、[模块 10 原生每日晨报（`CORP-DSH-DESIGN-040J`）](../design/xiaoyuan-mail-native-integration/10-native-daily-briefing.md)、[平台化拓展指导纲领（`CORP-DSH-ARCH-011`）](../architecture/platform-extensibility-charter.md)、[DSH 插件高阶规范](../engineering/dsh-plugin-conventions.md)、[SQLite 存储扩展与使用规范（`CORP-DSH-ENG-004`）](../engineering/sqlite-storage-conventions.md)。
>
> 关联文档：[主设计方案](../design/xiaoyuan-mail-native-integration.md)、[模块 8 Stage 1 实施合同](../design/xiaoyuan-mail-native-integration/08-v1-implementation-contract.md)、[模块 11 桌面壳融合登录与会话保活](../design/xiaoyuan-mail-native-integration/11-desktop-auth-and-session-bridge.md)、[模块 9 统一 SQLite 数据架构](../design/xiaoyuan-mail-native-integration/09-sqlite-data-model.md)、[模块 10 原生每日晨报](../design/xiaoyuan-mail-native-integration/10-native-daily-briefing.md)、[`dsh-mail` 插件整合吸收与全局统筹规划方案（`CORP-DSH-PLAN-051`）](2026-12-27-dsh-mail-absorption-master-plan.md)、[Epic #1311](https://github.com/hrygo/heluo-forge/issues/1311)。
>
> 注：本计划文件为 Stage 1 历史立项计划（保留编制基线与阶段演进记录）。当前终态已演进至 **`.dsh-version = 0.4.0-rc.2`、SQLite `v14`（33 张常规 `STRICT` 表 + 26 条索引）、2 个合并只读原生工具（`forge_mail_query` + `forge_mail_read_context`）与冷热分层随包 `xiaoyuan-mail` Skill（`SKILL.md` + 4 份冷层参考文档）**，在 `alpha` 分支 `deploy/build.json` 默认启用（正式 `vX.Y.Z` 受 Go/No-Go 门禁约束）；最新权威规格见[主设计方案](../design/xiaoyuan-mail-native-integration.md)与[验证记录](../design/verification/forge-plugin-mail.md)。

## 1. 编制基线、交付边界与宪法准入

### 1.1 运行时与工程基线

- **仓库基线**：`main` 分支 `b100debb`（PR #1280 已合入 `CORP-DSH-DESIGN-040 V3.0.0` 全套 1+10 设计文档与交互原型）。
- **锁定宿主与底座**：`.dsh-version` 锁定 `0.3.0-rc.2`；企业底座 `@heluo/forge-enterprise-bundle` 当前版本 `0.1.0`。
- **上游参考基线**：Zy-Mail `v2.0.11`（仅复用确定性算法、协议报文与不变量设计，不迁入认证抓取、本地 Bayes、旧 CLI、Obsidian 或飞书通道）。
- **前端工程范式**：原生 DSH 插件运行态（零主面板 iframe，仅不可信邮件正文使用 `srcdoc` 沙箱）+ 多文件 React/TSX/CSS 开发态 + `esbuild`（`0.25.0`）单文件打包态 `lib/client.js`，工程结构参照 `@heluo/forge-plugin-skills-manager`。

### 1.2 宪法准入、随包交付与登录架构

- **随员工包交付、默认禁用按需启用**：Stage 1（V1.0）完成 M0/M1/M2 后登记入 `deploy/build.json` 随员工包交付，以便桌面壳与 Host 读取同一份受信任的 `plugin.mail.webmailUrl` 与 `plugin.mail.emailDomain`（统一存于 GitHub `release-bundle` 环境单一 Secret `HELUO_RELEASE_CONFIG`）；在满足正式默认启用红线（开箱即用与实机验收）前，同时列入 `build.disabledExtensions` 默认禁用、按需启用。该路线与纲领 R2/R4/L3「市场优先、默认不内置」的例外依据按 `040K-Q4` 登记，M2 前完成。
- **融合登录与方案 P2（[模块 11 `CORP-DSH-DESIGN-040K`](../design/xiaoyuan-mail-native-integration/11-desktop-auth-and-session-bridge.md)）**：`canonicalEmail` 取自 IAM UserInfo 的 `email` 映射（`plugin.iam.profileFields` 的 `email`，经 `ctx.iam.getIdentityProfile()` / `resolveIdentityProfile()` 读取）并校验 `@emailDomain`；`principal.subject` 仅作主体标识，不用于拼邮箱；桌面壳复用 `auth-frame.mjs` 隔离窗预填锁定 `#uid`、官方页输密码与首登 2FA、勾选 30 天设备信任；票据经私有内部 IPC `heluo-coremail-auth` 交接给 Host，由 Host 受控层经独立 `ctx.inject(['credentials'])` 加密持久化（零密码留存、严禁入业务 SQLite），并以低频只读 `ping`（默认 `900s`、三态分诊）维持会话活跃。
- **依赖边界**：`@heluo/forge-plugin-mail` 通过 `cordis:group`（`heluo-mail-gate`）门禁声明 `forgeEnterpriseBase: true` 与 `forgeEnterpriseBase@0.1.0: true`，仅经 `ctx.inject(['policy'], ...)` 消费底座公开内容扫描服务；**严禁导入 `@heluo/forge-core-policy` 子路径或声明该内件依赖**。
- **安装与启动主路径零额外阻塞**：插件 `apply` 仅做离线最小注册与本地恢复检查，不同步执行网络拉取、外部 CLI 探测或 OAB 同步。

### 1.3 Stage 1（V1.0）明确不包含

- 每日晨报、`ctx.llm` 模型调用与 `ContextEgressGate`（归属 Stage 2，[模块 10](../design/xiaoyuan-mail-native-integration/10-native-daily-briefing.md)）。
- 今日工作台、邮件待办、知识卡片、附件上传/下载/内嵌图片、FTS5 本地全文搜索、优先级规则与历史重算（归属 Stage 3，[模块 4](../design/xiaoyuan-mail-native-integration/04-knowledge-workbench-and-priority-rules.md)）。
- 发件人域名范围提示、DOP/Gitee 只读生态联动、主对话草稿交接与剪贴板兜底（归属 Stage 3，[模块 5](../design/xiaoyuan-mail-native-integration/05-native-ecosystem-linkages.md)）。
- 全部 `ctx.tools.register`（含 Agent `contacts_lookup` 工具）、随包 Agent Skill、发后撤回审批、邮件模板库与旧 CLI 剪裁门禁（归属 Stage 4，[模块 7](../design/xiaoyuan-mail-native-integration/07-native-tools-and-agent-skills.md)）。
- 富文本 HTML 写信、草稿硬删除、批量标记/归档、5 秒邮件标记补偿写。

## 2. 全周期四阶段演进路线图

全周期采用「**契约先行、离线安全核心与实网解耦、按门禁分阶段纯增量演进**」策略，统一演进同一套全表 `STRICT` 的 SQLite 业务库（`schema_version: 1 → 2 → 3 → 4`）：

```mermaid
flowchart LR
  subgraph G0["桌面壳与底座前置"]
    M0["M0: forge-desktop 融合登录桥与配置声明"]
    M1P["M1-P: ctx.policy 只读内容扫描端口"]
  end

  subgraph S1["Stage 1 (V1.0): 最小安全收发闭环"]
    M1["M1: 离线安全核心 (16 表 v1)"]
    M2["M2: 方案 P2 传输 + ping 保活 + 随包交付"]
  end

  subgraph S2["Stage 2 (V1.x): 原生每日晨报"]
    M0B["M0-B: 宿主能力探针"]
    ST2["Stage 2: 晨报与研判 (+3 表 v2)"]
  end

  subgraph S3["Stage 3 (V2.0): 工作台与生态联动"]
    G3["Stage 3 门禁: FTS5/附件/peer/主对话"]
    ST3["Stage 3: 今日/待办/知识/联动 (+9 表 v3)"]
  end

  subgraph S4["Stage 4 (V2.x): 原生工具与 Skill"]
    G4["Stage 4 五项立项门禁"]
    ST4["Stage 4: 2 个只读原生工具 + 冷热分层 Skill (已演进至 v14)"]
  end

  M1P --> M1
  M1 --> M2
  M0 --> M2
  M2 --> M0B
  M0B --> ST2
  M2 --> G3
  G3 --> ST3
  ST3 --> G4
  G4 --> ST4
```

| 阶段 | 里程碑 | 锚定设计文档 | Schema 版本 | 准入前置 | 核心交付与准出 |
| --- | --- | --- | --- | --- | --- |
| **本仓 M0** | **M0**（[#1312](https://github.com/hrygo/heluo-forge/issues/1312)） | `040F` / `040H` / **`040K`** | — | `040K-Q1`/`Q3` 与 `040H-Q2` 确认 | `services/forge-desktop` 壳内 `auth-frame` 隔离登录窗、`enterprise-config.mjs` `plugin.mail.*` 声明、`mail` 配置发布链、内部 IPC `heluo-coremail-auth`（`V1-M0-01`） |
| **本仓前置** | **M1-P**（[#1313](https://github.com/hrygo/heluo-forge/issues/1313)） | `040F` / `040H §7.1` | — | 策略组评审（`040H-Q4`） | `@heluo/forge-core-policy` 在 `ctx.policy` 暴露 `contentScanInfo` / `scanContent` / `redactExcerpt`（`V1-M1-07`） |
| **Stage 1（V1.0）** | **M1 → M2**（[#1314](https://github.com/hrygo/heluo-forge/issues/1314)–[#1320](https://github.com/hrygo/heluo-forge/issues/1320)） | `040` / `040A`–`040C` / `040F` / **`040H`** / **`040K`** | `v1`（16 表） | M1 仅需 M1-P（与 M0 并行）；M2 需 M0+M1 全绿 | M1 交付完整离线可测包（`V1-M1-01`–`07`）；M2 交付方案 P2 `session-store`/`keepalive`/`host-coremail`、受控实测与随员工包 `disabledExtensions` 交付验收（`V1-M2-01`） |
| **Stage 1.5（V1.0.x）** | **A1–A4 → A5** | **[`PLAN-051`](2026-12-27-dsh-mail-absorption-master-plan.md)** / `040A §2.1` / `040H §12` | `v1`（零变更） | A1–A4 与 Stage 2 并行无阻塞；A5 须满足 M2 实机验收通过且 `ABS-01`–`ABS-05` 全绿 | 落地 `init-enterprise-plugin.mjs` 双路径轻量冲突停用、Host `POST /mail/v1/quick-summary` 与 `/bootstrap` `legacyConflict`、`ComposerCapsule`/`QuickOverlay`，以及独立 PR（A5）将 `forge-plugin-mail` 移出 `deploy/build.json` `disabledExtensions` 默认启用 |
| **Stage 2（V1.x）** | **M0-B → Stage 2** | `040J` / `040I` | `v2`（+3 表） | Stage 1 稳定 + **M0-B 探针** + 文档升评审稿 | `briefing-prep`、`daily-view-model`、主对话与 WebUI 晨报抽屉/研判卡双消费面（`M10-01`–`06`） |
| **Stage 3（V2.0）** | **门禁 → Stage 3** | `040D` / `040E` / `040I` | `v3`（+9 表含 FTS5） | Stage 1 稳定 + FTS5/附件/`conversation.input`/peer 联审 + 升评审稿 | 今日工作台、待办、知识卡片、受控附件、FTS5/降级检索、确定性规则与历史重算、DOP/Gitee 只读联动（`M4-01`–`06`、`M5-01`–`05`） |
| **Stage 4（V2.x）** | **5 门禁 → Stage 4** | `040G` / `040I` | `v14`（现行） | Stage 1/3 稳定 + 安全/常驻上下文门禁 | 收口为 2 个只读原生工具（`forge_mail_query` + `forge_mail_read_context`）+ UI 独占写回 + 冷热分层 `xiaoyuan-mail` Skill（`SKILL.md` + 4 份参考文档） |

## 3. Stage 1（V1.0）并行泳道、关键路径与 WBS 工作包

### 3.1 并行泳道与关键路径

```mermaid
flowchart TD
  M0["泳道 0 (桌面壳): M0 #1312 登录窗 + 配置声明 + IPC"]
  P0["泳道 P (策略组): M1-P #1313 ctx.policy 内容扫描端口"]
  W0["W0 (#1314): 包骨架 / TSX+esbuild / check-generated"]
  W1["W1 (#1314): SQLite 16 表 STRICT 迁移与逆拓扑清理"]

  L1["泳道 A (#1315): digest / dlp / sanitizer / spam / audit"]
  L2["泳道 B (#1318): drafts / protected / send-gate / coordinator / reconciler / settings"]
  L3["泳道 C (#1316): oab-sync / contact-bindings / contacts-ranking"]
  L4["泳道 D (#1317): transport port / error-map / fake"]

  R1["W2 (#1317): index.mjs + routes.mjs (/mail/v1 29 端点)"]
  UI["W3 (#1319): 多文件 TSX/CSS 原生 UI + dev/preview.html"]
  T1["W4 (#1319): M1 全量单测 / 集成 / 静态守卫 / 文档门禁"]
  M2["W5 (#1320): session-store + keepalive + host-coremail + 随包验收"]

  W0 --> W1
  W0 --> L4
  W0 --> UI
  W1 --> L1
  W1 --> L2
  W1 --> L3
  P0 --> L1
  L1 --> L2
  L4 --> L2
  L1 --> R1
  L2 --> R1
  L3 --> R1
  L4 --> R1
  R1 --> UI
  R1 --> T1
  UI --> T1
  T1 --> M2
  M0 --> M2
```

- **本仓离线关键路径**：`W0 → W1 → 泳道 A（依赖 M1-P）→ 泳道 B → W2（routes.mjs）→ W3（联调）→ W4（M1 全绿）`。
- **上线交付关键路径**：由本仓 `M0`（#1312）与 `M1` 全绿共同汇合进入 `W5 / M2`（#1320）决定；M0 桌面壳登录窗可与 M1 并行，但 M0 的 `DESKTOP_EXTENSIONS` 登记依赖 M1 W0 的包骨架先落盘。

### 3.2 Stage 1 WBS 工作包明细

所有新建与修改文件严格限定在[模块 8 §4.2](../design/xiaoyuan-mail-native-integration/08-v1-implementation-contract.md) allowlist 内。

| 工作包 | 跟踪 Issue | 目标路径（仓库相对路径） | 前置 | 核心交付与 Zy-Mail `v2.0.11` 复用/剥离说明 | 独立验证命令 / 验收映射 |
| --- | --- | --- | --- | --- | --- |
| **M0** | [#1312](https://github.com/hrygo/heluo-forge/issues/1312) | `services/forge-desktop/enterprise-config.mjs`、`docs/contracts/release-config.schema.json`、`scripts/lib/release-config.mjs`、`scripts/build-employee-package.mjs`、`tests/env-contract.test.mjs`、`tests/build-employee-package.test.mjs`、`tests/build-employee-package/extensions-and-config.test.mjs`、`services/forge-desktop/src/{coremail-login,coremail-channel,main}.mjs`、`test/coremail-{login,channel}.test.mjs` | W0 包骨架；确认 `040K-Q1`/`Q3` | 声明并打通 `plugin.mail.{webmailUrl,emailDomain}`（`HELUO_RELEASE_CONFIG` → 统一配置 `config.mail` / `forgeEnterpriseBase.mail`）；复用 `auth-frame.mjs` 隔离登录窗（预填锁 `#uid = canonicalEmail`、IAM UserInfo `email` 映射、自动勾选 30 天信任设备、零密码经手、30s 隐藏静默窗）；实现私有 IPC `heluo-coremail-auth` 与 IAM 登出熔断；核验 Coremail 能力清单与 Electron `srcdoc` CSP（`040B-Q1`） | 桌面壳单测 + 配置发布链正反用例 + 受控账号验收 `M0-A1`–`A6`（`V1-M0-01`） |
| **M1-P** | [#1313](https://github.com/hrygo/heluo-forge/issues/1313) | `packages/forge-core-policy/src/content-scan.mjs`、`src/installer.mjs`、`test/content-scan-service.test.mjs`、`README.md` | 策略组评审（`040H-Q4`） | 在既有 `ctx.policy` 服务挂载只读 `contentScanInfo()` / `scanContent(payloads)` / `redactExcerpt(value)`，按 `040H §7.1` JCS+SHA-256 计算 `ruleSetVersion`；复用现有 `compileContentRules`/`scanPayloads`/`redactExcerpt` 与 `orgPolicy` 状态，不改既有 gate 判定 | `node --test packages/forge-core-policy/test/content-scan-service.test.mjs` 及全量 policy 单测（`V1-M1-07`） |
| **W0** | [#1314](https://github.com/hrygo/heluo-forge/issues/1314) | `packages/forge-plugin-mail/{package.json,cordis.patch.yml,tsconfig.json,icon.svg,README.md}`、`locale/{zh,en}.json`、`docs/{DETAIL.zh.md,DETAIL.md}`、`scripts/{build,check-generated}.mjs`、`src/client-jsx-runtime.ts`、`lib/{client.js,THIRD-PARTY-NOTICES.txt}` | 无 | 私有包骨架、`heluo-mail-gate` 组门（`forgeEnterpriseBase@0.1.0`）、零 `@heluo/forge-core-policy` 依赖、`files` 排除 `dev/`；复刻 `forge-plugin-skills-manager` 的确定性 `esbuild` 打包与 SHA-256 守卫；双语 P10 `DETAIL` 文档 | `pnpm --filter @heluo/forge-plugin-mail run build && pnpm --filter @heluo/forge-plugin-mail run check`、`node --test tests/plugin-display-metadata.test.mjs`（`V1-M1-01`） |
| **W1** | [#1314](https://github.com/hrygo/heluo-forge/issues/1314) | `packages/forge-plugin-mail/src/store/{sqlite,migrations}.mjs` | W0（核验 `040I-Q1`） | `node:sqlite` + WAL/`foreign_keys=ON`/`busy_timeout=5000`/`synchronous=NORMAL`；16 张 `STRICT` 表、8 个索引（含 `mail_one_effective_job_per_draft`）、复合 `(account_id, ...)` 外键、统一 `ON DELETE RESTRICT`、软解绑与 14 步逆拓扑清理（保留 `mail_audit_event`） | SQLite 迁移幂等、高版本拒启、外键隔离与清理单测（`M9-01`、`M9-02`） |
| **W1-A** | [#1315](https://github.com/hrygo/heluo-forge/issues/1315) | `src/domain/{digest,dlp,html-sanitizer,spam-authority,audit}.mjs` | M1-P、W0、W1（选型 `040H-Q3`） | RFC 8785 JCS `fmail-draft-digest-v1`；`ctx.inject(['policy'])` fail-closed DLP 适配；参考 Zy-Mail `html-sanitizer.js` 白名单策略并收紧（剥离全部 `<meta>` 后强注唯一 CSP `<meta>`、禁用 `<a>` `href`、拦远程图与 `url()`、零手写正则解析）；唯一 `SpamAuthority`（零 Bayes）；同事务闭集零正文审计 | 固定摘要向量、DLP 全枚举 fail-closed、XSS/CSP 沙箱、审计零正文单测（`V1-M1-02`、`V1-M1-03`、`V1-M1-07`） |
| **W1-C** | [#1316](https://github.com/hrygo/heluo-forge/issues/1316) | `src/domain/{oab-sync,contact-bindings,contacts-ranking}.mjs` | W0、W1 | 参考 Zy-Mail `contact-directory.js` 与 `contact-bindings.js` 算法；最小化 `mail_oab_contact`（不落盘 `mobile` 与 `raw_oab_json`）；仅扫 `spam_state = 'clean'` 与本地发件历史；`pinyin-pro` + `highlightRanges`；14 级决胜；全量判歧义后截断 `limit = 20`；60s 指纹缓存随 IAM 登出或失效立即清空；无 OAB 自动降级 | 14 级排序、半衰期、共现、零输入、歧义截断、最小化落盘与降级单测（`V1-M1-06`） |
| **W1-D / W2** | [#1317](https://github.com/hrygo/heluo-forge/issues/1317) | `src/transport/{port,error-map,fake}.mjs`、`src/{index,routes}.mjs` | W0（路由装配等 W1-A/B/C） | 冻结 Stage 1 六个窄端口与故障注入 `FakeTransport`（零真实网络）；`apply(ctx)` 注册 29 个 `/mail/v1` 端点、逐请求实时 IAM 校验、同源/CSRF 防护与 15 个稳定错误码 HTTP 映射（跨账号统一 404） | 15 错误码契约、29 端点入参校验与零凭据/原文泄漏测试（`V1-M1-05`） |
| **W1-B** | [#1318](https://github.com/hrygo/heluo-forge/issues/1318) | `src/domain/{drafts,protected-recipients,send-gate,send-coordinator,sent-reconciler,settings}.mjs` | W0、W1、W1-A、W1-D | 参考 Zy-Mail `approval-state-machine.js` 与 `mail-delivery-reconcile.js` 不变量；草稿 CAS 与作业锁定/解锁；无 TTL 受保护名单与 `reset`；`POST /confirmations/:id/confirm` 唯一建作业入口；8 状态机（`undoDelayMs` 取消竞态、`dispatch_before = cancelBefore + 60s`、投递前复核、`claim_token` 写回保护、启动恢复）；有界只读对账；`mail_settings` | 状态机、取消竞态、防休眠补发、崩溃恢复、对账强证据与审计测试（`V1-M1-03`、`V1-M1-04`） |
| **W3 / W4** | [#1319](https://github.com/hrygo/heluo-forge/issues/1319) | `src/client.ts`、`src/ui/{App,MailList,Reader,Compose,RecipientPicker,SendJobStatus,Settings}.tsx`、`src/ui/styles/*.css`、`dev/{preview.html,mock-host.ts}`、`test/{unit,integration,contract}/*.test.mjs` | W0、W1-D/W2（全绿等 M1-P/W1-A/B/C） | 真实公开槽位挂载（`settings.section` 固定 `order: 58`）；主面板内的「连接企业邮箱」引导、`authorizing` 等待、过期内联横幅、`unavailable` 指引与设置页「邮箱连接」卡片共享 `bootstrap.auth`，成功后自动进入收件箱；`.fmail-root` + `--dsw-*` + `cqi`（`1280×800` 阅读净宽 `756px` / `71.6%`、同屏 `≥ 5` 行）；`sandbox=""` `srcdoc` iframe；`RecipientPicker` 与纯文本写信；键盘/IME/焦点闭环与连接态焦点/读屏播报；零 Stage 2–4 假按钮；静态守卫与全量离线测试 | `check-generated`、`tsc --noEmit`、`unit`/`integration` 全套（含邮箱连接旅程契约/组件测试）、`content-scan-service`、`plugin-display-metadata`、`check-docs`、`check-repo`（`V1-M1-01`–`07`） |
| **W5（M2）** | [#1320](https://github.com/hrygo/heluo-forge/issues/1320) | `src/transport/{session-store,keepalive,host-coremail}.mjs`、`test/contract/host-coremail.test.mjs`、`deploy/build.json` | **M0（#1312）+ M1 全绿** | 实现方案 P2：独立 `ctx.inject(['credentials'])` 加密会话存储（零密码、零业务 SQLite）；低频只读 `ping`（默认 `900s`、三态分诊防弹窗风暴）；受控 Coremail 适配器（锁 Origin、禁 3xx、单飞刷新、投递永不自动重投）；受控账号端到端实测与随员工包 `disabledExtensions` 交付验收 | 受控企业账号实测记录与随包审批（`V1-M2-01`） |

### 3.3 M1 离线准出命令清单

在 `M1` 宣称通过前，须在干净工作区逐项执行并留存输出：

1. `pnpm --filter @heluo/forge-plugin-mail run build && pnpm --filter @heluo/forge-plugin-mail run check`
2. `node --test packages/forge-core-policy/test/content-scan-service.test.mjs`
3. `node --test packages/forge-plugin-mail/test/unit/*.test.mjs`
4. `node --test packages/forge-plugin-mail/test/integration/*.test.mjs`
5. `node --test tests/plugin-display-metadata.test.mjs`
6. `node scripts/check-docs.mjs . && node scripts/check-repo.mjs`
7. 静态守卫检查：CSS `.fmail-root` 作用域与零裸色值、`package.json`/源码/产物零 `@heluo/forge-core-policy` 引用、跨文件导入图与符号所有权、零 Stage 2–4 延期入口、零真实网络调用。

## 4. Stage 2–4 增量演进与立项门禁

Stage 2–4 当前均为草案状态，**未通过各自前置门禁并升为评审稿前，不得提前拆编码子 Issue 或在 Stage 1 UI 中渲染未启用入口**。

| 阶段 | 前置硬门禁 | 增量 Schema 与核心实现 | Zy-Mail 参考资产（仅算法，剥离外部通道） | 验收映射 |
| --- | --- | --- | --- | --- |
| **Stage 2（V1.x）原生每日晨报** | Stage 1 稳定运行 + **M0-B 宿主能力探针**（核验锁定 `.dsh-version` 下定时调度、主对话推送、宿主桌面通知、`ctx.llm` 后台调用）+ 模型配额归属确认（`040J-Q2`） | `v2` 迁移追加 3 张 `STRICT` 表：`mail_daily_report`、`mail_daily_report_email`、`mail_daily_schedule`；实现 `briefing-prep.mjs`、`daily-view-model.mjs`、`BriefingCoordinator`、`ContextEgressGate`、6 个 `/briefings*` 路由、`DailyBriefingDrawer.tsx` 与 `Reader.tsx` 内嵌研判卡 | `src/artifacts/briefing.js`、`src/artifacts/daily-view-model.js`（彻底剥离 Obsidian、飞书、`lark-cli`、`patrol`） | `M10-01`–`06` |
| **Stage 3（V2.0）工作台与生态联动** | Stage 1 稳定运行 + `node:sqlite` FTS5/`trigram` 实机核验（`040D-Q1`）+ 附件白名单/配额/DLP 评审（`040D-Q2`）+ 宿主 `conversation.input` 实机核验（`040E-Q1`）+ `devopsWorkbench`/`gitee.read` 只读契约联审（`040E-Q2`） | `v3` 迁移追加 9 表：`mail_sync_failure`、`mail_attachment`、`mail_draft_attachment`、`mail_triage`、`mail_message_fts`、`mail_todo`、`mail_knowledge_card`、`mail_priority_rule`、`mail_priority_history_receipt`；实现今日工作台、待办、知识草稿/确认门禁、不透明附件中心、`/` 本地检索、确定性规则与单事务历史重算、DOP/Gitee 只读联动、本地域名范围提示与 `16384` UTF-16 主对话受控交接 | `src/services/priority-rule-matcher.js`、`src/services/priority-rule-history.js`、`src/services/search-normalize.js` | `M4-01`–`06`、`M5-01`–`05`、`M9-03` |
| **Stage 4（V2.x）原生工具与 Skill** | Stage 1/3 稳定运行 + **5 项立项门禁**：① `forge-core-policy` 扩展 5 条 `mail.*` 写动作（`040G-Q1`）；② `contentGate` 单一化；③ `ContextEgressGate` 命中 `confirm` 的 Host UI 闭环协议（`040G-Q2`）；④ UI 独占授权物理隔离；⑤ 模板与联系人权威 | `v4` 迁移追加 2 表：`mail_recall_confirmation`、`mail_template`，并为 `mail_draft` 增量增加 `provenance` 列；挂载 10 个 `forge_mail_*` 工具（`contacts_lookup` 仅查 `mail_contact_binding` 不批量导出 OAB）+ 6 文件随包 Skill；落地旧 `zy-mail` CLI/Skill 残留强拒预检 | [模块 7 §2](../design/xiaoyuan-mail-native-integration/07-native-tools-and-agent-skills.md) 的 55 命令处置矩阵（仅 A 类归并，D 类彻底摒弃） | `M7-01`–`04`、`M9-04` |

## 5. 开工前待裁定项汇总

本节汇总引用各设计文档既有待确认项（沿用原编号，不另立编号序列），按截止门禁排序：

| 优先级 | 关联原编号 | 待裁定事项 | 责任方 | 截止门禁 |
| --- | --- | --- | --- | --- |
| **P0** | `040-Q4`、`040H-Q4` | M1-P `ctx.policy` 公开内容扫描端口（`contentScanInfo`/`scanContent`/`redactExcerpt`）设计与 PR 评审（#1313） | 策略与审计组 | **M1 DLP 开工前** |
| **P0** | `040H-Q3` | Host 侧白名单 HTML 净化库选型（`sanitize-html` 或 `DOMPurify` + `linkedom`，零手写正则解析且许可证合规） | DSH 平台组 | **M1 建包前** |
| **P0** | `040B-Q1`、`040A-Q1` | 宿主 Electron CSP 是否允许 `sandbox=""` `srcdoc` iframe；锁定 `0.3.0-rc.2` 下 `sidebar.panellist.trailing` 与 `shell.overlay` 声明形状 | 小原 Work 宿主安全组 / 平台组 | **M1 建包前** |
| **P1** | `040I-Q1`、`040C-Q1` | 目标运行态 Electron/Node 对 `node:sqlite` `DatabaseSync` 可用性确认；`undoDelayMs = 4500ms` 与 `dispatch_before = +60s` 体验阈值 | DSH 平台组 / 产品负责人 | **M1 建包 / 集成测试前** |
| **P0（上线）** | `040K-Q1`、`040K-Q3`、`040H-Q2` | 融合登录与保活架构已由[模块 11](../design/xiaoyuan-mail-native-integration/11-desktop-auth-and-session-bridge.md) 定稿；待确认 `dev`/`office` 是否共用 `plugin.mail.{webmailUrl,emailDomain}`、目标企业 IAM `email` 映射，以及目标企业 Coremail 能力清单（`folderRole`、Sent 关联查询、OAB 只读） | 邮件运维团队 / 项目负责人 | **M0 改 `enterprise-config.mjs` 前** |
| **P1（灰度）** | `040K-Q2`、`040K-Q4`、`040F-Q2` | 真实 Coremail 低频 `ping` 最大免过期时长与 30 天信任 Cookie 静默换 `sid` 行为；随包交付特例的例外依据与审批记录；企业签发组织内容策略默认启用规则集清单 | 邮件运维团队 / 项目负责人 / 策略合规组 | **M2 实测 / 灰度前** |
| **P2（后续）** | `040-Q2`、`040J-Q1`、`040J-Q2` | M0-B 宿主能力探针结论与后台 `ctx.llm` 配额归属 | 宿主平台组 / 模型治理组 | **Stage 2 升评审稿 / 建包前** |
| **P2（后续）** | `040-Q3`、`040D-Q1`、`040D-Q2`、`040E-Q1`、`040E-Q2` | `FTS5`/`trigram` 编译支持、附件配额与 DLP、宿主 `conversation.input` 接缝、`devopsWorkbench`/`gitee.read` 只读配额 | DSH 平台组 / 安全合规组 / 插件组 | **Stage 3 升评审稿 / 联调前** |
| **P2（后续）** | `040G-Q1`、`040G-Q2` | 5 条 `mail.*` 写动作登记与 `contentGate` 单一化；`ContextEgressGate` 确认返回宿主交互协议 | 策略与审计组 / 宿主平台组 | **Stage 4 升评审稿 / 建包前** |

## 6. 风险控制、安全红线与回退策略

1. **M0 进度与实网验收解耦**：M1 严格基于 `TransportPort` + `FakeTransport` 离线闭环交付，先行冻结安全状态机、DLP、SQLite、14 级排序与原生 UI 测试证据；`M0`（`services/forge-desktop` 登录桥）与 `M1` 并行开发，互不阻塞。
2. **策略内件耦合风险**：通过独立前置 PR `M1-P`（#1313）将共享 DLP 收口到 `ctx.policy` 公开端口，并在 `packages/forge-plugin-mail` 固化静态守卫，确保源码、产物与 `package.json` 零 `@heluo/forge-core-policy` 引用。
3. **跨阶段 Schema 演进返工风险**：Stage 1 基表已预留 `mail_folder.unread_count/sync_cursor`、`mail_message.ingest_seq/thread_id/is_read` 与统一 `ON DELETE RESTRICT` + 复合 `(account_id, ...)` 外键，确保 `v1 → v2 → v3 → v4` 纯增量前向迁移、不重建基表。
4. **实网投递不确定性与误发风险**：坚持 `SendGate` 单一确认、`POST /confirmations/:id/confirm` 唯一建作业入口、`dispatch_before` 防休眠补发、`claim_token` 写回保护与 `sent_unknown` 永不自动重投；M2 实网适配器异常时一键退回 `transport.available = false` 只读/禁发态，完整保留本地未发送草稿、已发送证据与未知对账记录。
5. **敏感数据与越权隔离风险**：严禁日志或审计写入正文、主题、邮箱地址、文件名、手机号或凭据；`mail_oab_contact` 不落盘 `mobile` 与 `raw_oab_json`；跨账号对象访问统一返回 `404 NOT_FOUND`；失权/登出立即清空 Client 内存与 Host 60s 排序缓存。

## 7. 跟踪 Issue 清单

| 编号 | 角色 / 阶段 | 标题 | 前置依赖 | 验收映射 |
| --- | --- | --- | --- | --- |
| [#1311](https://github.com/hrygo/heluo-forge/issues/1311) | Epic | 小原邮件（Zy-Mail）DSH 原生集成与四阶段重构实施（CORP-DSH-DESIGN-040） | — | 全量统筹 |
| [#1312](https://github.com/hrygo/heluo-forge/issues/1312) | M0（桌面壳） | 在 forge-desktop 实现 Coremail 隔离登录窗、企业配置声明与内部 IPC 会话桥 | `040K-Q1`/`Q3`、W0 包骨架 | `V1-M0-01` |
| [#1313](https://github.com/hrygo/heluo-forge/issues/1313) | M1-P（策略前置） | 在 ctx.policy 服务暴露只读内容扫描公开端口（heluo.policy.content-scan.v1） | 策略组评审 | `V1-M1-07` |
| [#1314](https://github.com/hrygo/heluo-forge/issues/1314) | M1-W0/W1 | 建立 @heluo/forge-plugin-mail 包骨架、TSX+esbuild 构建链与 16 表 STRICT SQLite 存储层 | 无 | `V1-M1-01`、`M9-01/02` |
| [#1315](https://github.com/hrygo/heluo-forge/issues/1315) | M1-A | 实现 draftDigest、共享 DLP 适配、HTML 净化沙箱、SpamAuthority 与零正文审计 | #1313、#1314 | `V1-M1-02/03/07` |
| [#1316](https://github.com/hrygo/heluo-forge/issues/1316) | M1-C | 实现最小化 OAB 同步、显式联系人绑定与 14 级确定性收件人排序引擎 | #1314 | `V1-M1-06` |
| [#1317](https://github.com/hrygo/heluo-forge/issues/1317) | M1-D/W2 | 实现 TransportPort/FakeTransport 与 /mail/v1 29 端点 Host 路由及 15 错误码契约 | #1314（装配等 #1315/#1316/#1318） | `V1-M1-05` |
| [#1318](https://github.com/hrygo/heluo-forge/issues/1318) | M1-B | 实现草稿锁定、受保护收件人、SendGate 单一确认、8 状态 SendCoordinator 与只读对账 | #1314、#1315、#1317 | `V1-M1-03/04` |
| [#1319](https://github.com/hrygo/heluo-forge/issues/1319) | M1-W3/W4 | 实现多文件 TSX/CSS 原生邮件面板、预览台与 M1 全量离线验收闭环 | #1314、#1317（全绿等 M1 全项） | `V1-M1-01`–`07` |
| [#1320](https://github.com/hrygo/heluo-forge/issues/1320) | M2（实网与随包） | 实现 host-coremail.mjs 受控会话传输与低频 ping 保活、受控验收及随包交付登记 | #1312 + #1313–#1319 全绿 | `V1-M2-01` |
