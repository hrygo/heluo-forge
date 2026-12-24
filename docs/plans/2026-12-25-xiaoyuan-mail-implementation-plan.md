# 小原邮件（Zy-Mail）DSH 原生集成实施方案

## 文档信息

| 项 | 内容 |
| --- | --- |
| 文档编号 | CORP-DSH-PLAN-050 |
| 文档名称 | 小原邮件（Zy-Mail）DSH 原生集成实施方案 |
| 版本 | V1.0.0 |
| 文档状态 | 正式发布 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 负责 | 邮件插件实施组；宿主认证桥由小原 Work 宿主安全组负责 |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-25 |
| 目标运行时 | 小原 Work（DSH 版本锚定仓库根目录 `.dsh-version`） |
| 门禁 | 当前无 `@heluo/forge-plugin-mail` 实现包与 M0 宿主认证桥。本方案为建包与并行实施执行基线，不构成实现或验收通过证据。 |
| 编制依据 | `CORP-DSH-DESIGN-040`、`CORP-DSH-DESIGN-040H`（模块 8 唯一实施合同）、`CORP-DSH-DESIGN-040J`（模块 10 独立增强） |
| 关联文档 | [主设计方案](../design/xiaoyuan-mail-native-integration.md)、[模块 8](../design/xiaoyuan-mail-native-integration/08-v1-implementation-contract.md)、[模块 10](../design/xiaoyuan-mail-native-integration/10-native-daily-briefing.md) |

> **基线依据**：本文承接正式发布的[主设计方案（`040`）](../design/xiaoyuan-mail-native-integration.md)、V1.0 唯一实施合同[模块 8（`040H`）](../design/xiaoyuan-mail-native-integration/08-v1-implementation-contract.md)及独立原生增强[模块 10（`040J`）](../design/xiaoyuan-mail-native-integration/10-native-daily-briefing.md)。若与实施合同存在条文差异，V1.0 范围内一律以模块 8 为准。

## 1. 实施策略与里程碑边界

实施采用**契约先行、离线闭环与实网解耦、文件级分域并行**策略，沿统一里程碑 `M0 → M1 → M2`（外加独立增强 `M10`）推进：

1. **M0（外部前置，宿主安全组）**：交付版本化 `HostCoremailSessionPort` 与受控账号只读/发信/分类/关联查询验收证据。M0 与 M1 **并行启动**，不阻塞 M1 离线核心开发。
2. **M1（本仓核心，离线闭环）**：基于 `FakeTransport` 完整建成 `@heluo/forge-plugin-mail`、16 张核心 SQLite 表、`SendGate`、14 级收件人排序、Host HTTP `/mail/v1` 路由、原生 WebUI 及全量单元/集成测试。
3. **M2（实网联调与打包准入）**：仅在 **M0 通过且 M1 全绿**后启动，接入 `host-coremail.mjs` 实网适配器，完成受控账号验证后方可修改 `deploy/build.json` 随包启用。
4. **M10（独立原生增强，可并行排期）**：在 M1 完成 `store/sqlite.mjs` 与 `routes.mjs` 骨架后即可并行开发模块 10（3 张 `STRICT` 表、确定性预处理、统一视图模型、DSH 定时任务与晨报 UI），独立验收，不影响 V1.0 最小闭环准出。

**明确不进入当前实施范围**：模块 4/5/7/9（非 V1 规划存档）、`packages/forge-core-policy/**` 修改、`services/forge-desktop/enterprise-config.mjs` 修改、任何 `ctx.tools` / `ctx.skills` 登记及旧 Zy-Mail CLI 迁留。

## 2. 依赖关系与并行泳道图

```mermaid
flowchart LR
  subgraph L0["泳道 A：外部前置（宿主安全组）"]
    M0["M0-01 HostCoremailSessionPort<br/>契约冻结与受控实测"]
  end

  subgraph L1["泳道 B：M1 底座（Day 1–2）"]
    T01["W0-01 包骨架 / locale / icon<br/>cordis.patch.yml"]
    T02["W1-01 SQLite 迁移与事务层<br/>16 张 V1 核心表 + 索引"]
  end

  subgraph L2["泳道 C：M1 并行领域层（文件零冲突）"]
    C1["C1 安全与内容<br/>digest / dlp / sanitizer<br/>spam-authority / audit"]
    C2["C2 草稿与发送状态机<br/>drafts / signature / protected<br/>send-gate / coordinator / reconciler"]
    C3["C3 通讯录与 14 级排序<br/>oab-sync / bindings<br/>ranking / participant-names"]
    C4["C4 传输端口与替身<br/>port / error-map / fake"]
  end

  subgraph L3["泳道 D：M1 接入、WebUI 与离线验证"]
    D1["D1 routes.mjs + index.mjs<br/>/mail/v1 + IAM / CSRF"]
    D2["D2 原生 WebUI (.fmail-*)<br/>列表/阅读/写信/选择器/设置"]
    T1["T1-01 离线单测 / 集成 / 契约测试"]
  end

  subgraph L4["泳道 E：独立增强（模块 10）"]
    E1["M10-A 3 张 STRICT 表<br/>briefing-prep + view-model"]
    E2["M10-B BriefingCoordinator<br/>路由 + 晨报抽屉/读信卡"]
  end

  subgraph L5["泳道 F：M2 实网与发布"]
    F1["M2-01 host-coremail.mjs"]
    F2["M2-02 受控实测与打包准入"]
  end

  T01 --> T02
  T01 --> C4
  T02 --> C1
  T02 --> C2
  T02 --> C3
  C1 --> C2
  C1 --> C3
  C4 --> C2
  C3 --> D1
  C2 --> D1
  C4 --> D1
  C1 --> D1
  T01 --> D2
  D1 --> D2
  C1 --> T1
  C2 --> T1
  C3 --> T1
  C4 --> T1
  D1 --> T1
  D2 --> T1
  T02 --> E1
  E1 --> E2
  D1 --> E2
  M0 --> F1
  D1 --> F1
  C4 --> F1
  F1 --> F2
  T1 --> F2
```

### 关键路径（Critical Path）

`W0-01` → `W1-01` → `C1（digest/dlp/audit）` → `C2（send-gate/send-coordinator）` → `D1（routes.mjs）` → `D2（集成联调）` → `M1 全量绿灯`；外部上线关键路径受 `M0-01` 决定。

## 3. 工作包任务拆解（WBS）

所有新建文件严格限定在 `docs/design/xiaoyuan-mail-native-integration/08-v1-implementation-contract.md` §4.1 规定的 allowlist 内。

### 3.1 外部前置与 M1 底座

| 任务 ID | 负责角色 | 目标文件 | 前置 | 交付内容与关键约束 | 验收映射 |
| --- | --- | --- | --- | --- | --- |
| `M0-01` | 宿主安全组 | 宿主仓（外部） | 无 | 发布版本化 `HostCoremailSessionPort`：会话隔离、换号/注销/过期、取消/超时/未知分类、文件夹角色与可选 OAB/Sent 关联查询能力 | `V1-M0-01` |
| `W0-01` | 后端 TL | `package.json`、`cordis.patch.yml`、`client.js`、`locale/{zh,en}.json`、`icon.svg`、`README.md`、`docs/DETAIL.zh.md`（注：`docs/design/README.md` 已完成登记） | 无 | 建立私有包 `@heluo/forge-plugin-mail`；锚定 `.dsh-version`；声明 `test` 脚本；同步冻结 `/mail/v1` Mock JSON 样例夹具以解锁前端并行；无 `tools`/`skills`/`llm` 子插件 | `V1-M1-01` |
| `W1-01` | 存储工程师 | `src/store/sqlite.mjs`、`src/store/migrations.mjs` | `W0-01` | 实现 WAL、`foreign_keys=ON`、`busy_timeout`、16 张 V1 核心表、复合外键（`mail_draft_revision` 等）、`draft_digest` 71 位小写 hex `CHECK`、4 个核心索引及幂等迁移 | `V1-M1-03`、`V1-M1-04` |

### 3.2 M1 并行领域层（4 条独立泳道，可同时开发）

| 任务 ID | 泳道 / 角色 | 目标文件 | 前置 | 交付内容与关键约束 | 验收映射 |
| --- | --- | --- | --- | --- | --- |
| `C1-01` | 安全组 | `src/domain/digest.mjs`、`src/domain/dlp.mjs`、`src/domain/audit.mjs`、`src/domain/settings.mjs` | `W1-01` | RFC 8785 JCS + SHA-256 `draftDigest` 固定向量；复用 `@heluo/forge-core-policy`（`262144` 字节 fail-closed，不修改策略包）；闭集零正文审计（失败即拒写） | `V1-M1-03`、`V1-M1-05` |
| `C1-02` | 安全组 | `src/domain/html-sanitizer.mjs`、`src/domain/spam-authority.mjs` | `W1-01` | 白名单 HTML 净化（禁脚本/表单/外部资源/可点击链接，失败回退纯文本）+ 不可见 Unicode/Bidi 净化；唯一写 `spam_state`（`unknown` 隔离不进候选） | `V1-M1-02`、`V1-M1-06` |
| `C2-01` | 后端核心 A | `src/domain/drafts.mjs`、`src/domain/mail-signature.mjs`、`src/domain/protected-recipients.mjs` | `W1-01`、`C1-01` | 草稿修订 CAS 与软取消；`mail-signature` 上限 `8192` 字节且仅在 `POST /drafts` 快照附加；受保护策略默认 `ready` 空名单、`expected_version` 与损坏 `reset` | `V1-M1-03`、`V1-M1-07` |
| `C2-02` | 后端核心 A | `src/domain/send-gate.mjs`、`src/domain/send-coordinator.mjs`、`src/domain/sent-reconciler.mjs` | `C2-01`、`C4-01` | 单一确认单次消费；`pending_undo`/`ready`/`sending` 原子竞争与崩溃收敛（`expired_unsent` / `sent_unknown`）；`reconcile` 与 `resolve` 强制 `BEGIN IMMEDIATE` + `WHERE state='sent_unknown'`；明确 `dismiss` 目标态与重复发送错误码；可选加 `CHECK((manual_resolution IS NULL) = (resolved_at IS NULL))` | `V1-M1-03`、`V1-M1-04` |
| `C3-01` | 后端核心 B | `src/domain/oab-sync.mjs`、`src/domain/contact-bindings.mjs` | `W1-01`、`C1-01` | `oab:listEx` 分页拉取（`500` 条/页、重试 `3` 次、退避 `500ms` 起、节流 `200ms`）内存暂存 + 单飞锁 + 短 `BEGIN IMMEDIATE` 原子替换（设定内存缓冲上限）；`normalizeBindingName` 共用于 `PUT`/`DELETE` | `V1-M1-06` |
| `C3-02` | 后端核心 B | `src/domain/contacts-ranking.mjs`、`src/domain/participant-names.mjs` | `C3-01`、`C1-02` | 14 级确定性排序、`pinyin-pro` 匹配、5 级组织亲近度、`(account_id, dataEpoch)` 读前捕获缓存；读路径裸地址反查（`OAB → 绑定 → clean 来信历史`，单批 `≤200`，不回写库） | `V1-M1-06`、`V1-M1-07` |
| `C4-01` | 集成工程师 | `src/transport/port.mjs`、`src/transport/error-map.mjs`、`src/transport/fake.mjs` | `W0-01` | 定义传输端口接口（含可选 OAB 与 Sent 关联查询能力位）、稳定错误分类与支持故障注入/延迟/崩溃模拟的确定性 `FakeTransport` | `V1-M1-04`、`V1-M1-05` |

### 3.3 M1 接入层、原生 WebUI 与测试

| 任务 ID | 泳道 / 角色 | 目标文件 | 前置 | 交付内容与关键约束 | 验收映射 |
| --- | --- | --- | --- | --- | --- |
| `D1-01` | 后端 TL | `src/routes.mjs`、`src/index.mjs` | `C1-*`、`C2-02`、`C3-02`、`C4-01` | 注册 `/mail/v1` 全部契约路由（含同源沙箱 `/messages/:id/view`）；逐请求校验 IAM/账号作用域/CSRF；无未登记路由 | `V1-M1-01`、`V1-M1-05` |
| `D2-01` | 前端 A | `src/ui/App.jsx`、`src/ui/MailList.jsx`、`src/ui/Reader.jsx`、`src/ui/styles.css` | `W0-01` | `.fmail-root` 隔离、`--dsw-*` Token 映射、`cqi` 容器查询、`1280×800` 同屏 ≥5 行与阅读区 ≥68%、无 `allow-same-origin` 沙箱、IME 与 `Esc` 顺序；`Reader.jsx` 预留可选 `briefingInsight` 插槽供模块 10 无冲突挂载；先基于契约 Mock 联调 | `V1-M1-01`、`V1-M1-02` |
| `D2-02` | 前端 B | `src/ui/Compose.jsx`、`src/ui/RecipientPicker.jsx`、`src/ui/SendJobStatus.jsx`、`src/ui/Settings.jsx` | `W0-01` | 纯文本写信（`1000ms` 串行自动保存、`⌘Enter` 仅保存）、14 级候选与重名消歧、单一合并确认面板、延迟取消倒计时与人工核销交互、受保护名单与签名设置（`order: 58`） | `V1-M1-03`、`V1-M1-04`、`V1-M1-06`、`V1-M1-07` |
| `T1-01` | QA / 全员 | `test/unit/*.test.mjs`、`test/integration/*.test.mjs`、`test/contract/transport.test.mjs` | `C*`、`D1-01`、`D2-*` | 覆盖 13 组单测 + 4 组集成测试 + M1 传输契约夹具（`0`/`4500`/`10000ms` 窗口、取消竞态、重启不补发、崩溃投影 `sent_unknown`、跨账号拒绝、无网络依赖；`host-auth.test.mjs` 归属 `M2-01`） | `V1-M1-01`–`07` |

### 3.4 独立增强模块（模块 10，可与前端收尾并行）

| 任务 ID | 负责角色 | 目标范围 | 前置 | 交付内容与关键约束 | 验收映射 |
| --- | --- | --- | --- | --- | --- |
| `M10-01` | 后端核心 B | `src/store/migrations.mjs`（独立追加 3 张 `STRICT` 表）、`src/domain/briefing-prep.mjs`、`src/domain/daily-view-model.mjs` | `W1-01` | 复合外键 + `time_of_day` `GLOB` 校验；`raw_headers_whitelist_json` 键名统一小写；增量游标显式限定 `status = 'ready' AND mode = 'incremental'`；`run_id` 哈希带固定分隔符；`ON CONFLICT(run_id) DO UPDATE` 不覆盖 `batch_seq` / `report_date` | `M10-01`、`M10-02` |
| `M10-02` | 后端 + 前端 | `src/domain/briefing-coordinator.mjs`、`src/routes.mjs`（`/mail/v1/briefings*`）、`src/ui/DailyBriefingDrawer.jsx`、`src/ui/BriefingSchedulePanel.jsx`、`src/ui/BriefingInsightCard.jsx` | `M10-01`、`D1-01` | `GET /briefings/schedule` 先于 `:runId` 注册；Rule of Two（零工具权限）；全字段不可见字符净化与输出通道净化；TTL 单飞锁 `409 BRIEFING_IN_FLIGHT`；研判卡通过 `Reader.jsx` 预留插槽挂载，避免写冲突；DSH 定时与主对话推送集成 | `M10-03`–`06` |

### 3.5 M2 实网集成与发布

| 任务 ID | 负责角色 | 目标文件 | 前置 | 交付内容与关键约束 | 验收映射 |
| --- | --- | --- | --- | --- | --- |
| `M2-01` | 集成工程师 | `src/transport/host-coremail.mjs`、`test/contract/host-auth.test.mjs` | `M0-01`、`D1-01` | 实现 M0 批准接口的实网适配器；失败关闭、无自动重试；未获批准版本时保持 `transport.available = false` | `V1-M2-01` |
| `M2-02` | 发布负责 + QA | `deploy/build.json`、验收记录 | `M2-01`、`T1-01` | 受控企业账号完成同步/读取/发信/取消/未知对账实测；通过打包与默认启用审批后登记 `deploy/build.json` | `V1-M2-01` |

## 4. 团队组织与并行协作规范

### 4.1 推荐角色配置（5–6 人并行，最小 3 人串并行）

| 角色 | 认领泳道 / 任务 | 并行边界 |
| --- | --- | --- |
| **宿主安全组（外部）** | `M0-01` | 仅交付 `HostCoremailSessionPort` 契约与实测证据，不改插件仓 |
| **后端 TL / 架构** | `W0-01`、`D1-01`、PR 守门 | 维护 API 契约冻结、错误处理与合并节奏 |
| **存储与安全工程师** | `W1-01`、`C1-01`、`C1-02` | 独占 `src/store/*`、`digest/dlp/sanitizer/spam/audit` |
| **后端核心工程师 A** | `C2-01`、`C2-02` | 独占草稿、签名、受保护名单与 `SendGate`/调度/对账 |
| **后端核心工程师 B** | `C3-01`、`C3-02`、`M10-01` | 独占 OAB、绑定、14 级排序与晨报预处理/视图模型 |
| **前端工程师（1–2 人）** | `D2-01`、`D2-02`、`M10-02` 前端 | 独占 `src/ui/*`，与后端通过 `/mail/v1` Mock 并行推进 |
| **集成与 QA** | `C4-01`、`T1-01`、`M2-01`、`M2-02` | 维护 `FakeTransport`、故障注入集成测试与 M2 验收矩阵 |

### 4.2 降低冲突的协作约定

- **文件所有权隔离**：泳道 `C1`、`C2`、`C3`、`C4`、`D2` 各自独立目录或文件集合，禁止跨泳道直接改写对方领域模块；跨模块调用统一通过已冻结的函数签名。
- **Mock 先行解锁前端**：`W0-01` 合并当天即冻结 `/mail/v1` Mock JSON 样例夹具，前端泳道 `D2` 直接在 Mock 下完成全部交互、响应式与键盘测试，待 `C4-01`/`D1-01` 合并后切换至 `FakeTransport` 与后端路由执行端到端联调。
- **先合底座、小 PR 滚动集成**：严格按“先 `W0/W1` → 再并行 `C1–C4`（每项完成即带对应单测合并）→ 再 `D1` → 最后 `D2` 与 `T1` 全量集成”节奏合入，避免长周期大分支。

## 5. 关键冻结项与风险应对

| 风险 / 阻塞项 | 影响范围 | 应对与兜底策略 |
| --- | --- | --- |
| **M0 宿主认证桥延迟或能力不全** | 阻塞 M2 实网与默认启用 | M1 全量基于 `FakeTransport` 交付并验收；`transport.available = false` 时 UI 禁用同步与发信；缺少 Sent 关联查询时依赖 `POST /send-jobs/:id/resolve` 人工核销；缺少 OAB 时平滑退化为纯本地排序 |
| **跨泳道契约漂移** | `D1`/`D2` 返工 | 在 `W0-01` 阶段固化 `draftDigest` 测试向量、16 个稳定错误码与 `SendJob.state` 枚举；任何变更须同步更新模块 8 与契约单测 |
| **并发竞态与崩溃恢复缺陷** | 重复发信或脏状态 | 调度领取、`cancel`、`reconcile`、`resolve` 全部在 `BEGIN IMMEDIATE` 事务中配合 `WHERE state=...` 执行；`restart-crash.test.mjs` 强制注入进程死亡场景 |
| **CSS/命名冲突污染宿主** | `V1-M1-01` 失败 | CI 与 PR 评审核查 `.fmail-root` / `.fmail-*` / `--dsw-*` 约束与 `settings.section order = 58` 唯一性 |

## 6. 执行与验收命令清单

M1 建包完成后，以以下命令作为合并与准出门禁（当前尚未建包，全部待执行）：

```bash
# 单元与集成测试（零真实网络依赖）
node --test packages/forge-plugin-mail/test/unit/*.test.mjs
node --test packages/forge-plugin-mail/test/integration/*.test.mjs
node --test packages/forge-plugin-mail/test/contract/transport.test.mjs

# M2 真实适配器契约测试（仅 M0 批准且 M1 通过后执行）
node --test packages/forge-plugin-mail/test/contract/host-auth.test.mjs

# 文档与链接一致性校验
node scripts/check-docs.mjs .
```

### 准出核对表

- [ ] **M0**：`V1-M0-01` 宿主批准版本与受控账号证据归档。
- [ ] **M1**：`V1-M1-01` 至 `V1-M1-07` 全绿，无工具/Skill/`ctx.llm`/附件/模板残留，`mail_audit_event` 零正文验证通过。
- [ ] **M2**：`V1-M2-01` 实机验收通过并完成发布评审，方可将 `forge-plugin-mail` 写入 `deploy/build.json`。
- [ ] **M10（独立）**：`M10-01` 至 `M10-06` 全绿；确认宿主企业私有模型 `ctx.llm` 可用、零工具挂载（Rule of Two）及 `JSON Schema` 失败回退生效，且零 Obsidian/飞书/旧 CLI 依赖。
