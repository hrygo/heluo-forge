# CI 优化基线与 Phase 0–5 验收方案

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-PLAN-049 |
| 文档名称 | CI 优化基线与 Phase 0–5 验收方案 |
| 版本 | V1.0.0 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | 平台组（代拟） |
| 负责 | 平台组（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 适用范围 | GitHub issue #1204 的 Phase 0 基线、Phase 1–4 实现验收与 Phase 5 关闭证据 |
| 最后更新 | 2026-12-20 |
| 门禁 | 按 G1–G6、性能阈值与托管负向矩阵逐项验收；无对照或未达阈值不得宣称完成 |

> 编制依据：[issue #1204](https://github.com/hrygo/heluo-forge/issues/1204)、[CI 合并与发版链路分阶段耗时优化设计](../design/ci-pipeline-staged-optimization.md)（CORP-DSH-DESIGN-038）、[CI 务实优化计划](2026-12-03-ci-pragmatic-optimization.md)及 2026-12-20 对 `main` `dd849034ee80` 的 GitHub Actions API 与运行日志核验。
>
> 关联文档：[CI 分阶段优化设计](../design/ci-pipeline-staged-optimization.md)、[开发约定](../engineering/development-conventions.md)、[贡献指南](../../CONTRIBUTING.md)。

## 1. 结论

Phase 0 只冻结当前事实与验收口径，不宣称任何优化完成。`main` `dd849034ee80` 已落地区间性的文档白名单、DSH 双布尔路由、独立夜间巡检、自建两片调度与部分发版缓存，但以下阻塞项仍存在：

1. PR `base` 改变后没有自动重验，旧绿灯仍绑定旧 diff；标签增删会触发 PR 工作流并可能取消在途验证。
2. DSH 路由依赖 denylist 和两个独立布尔值，未知路径或异常输出可落到 `none`/L1；夜间手动触发可指向任意 ref。
3. 文档快路径没有消费者清单守卫，未覆盖 #1050 的 `CHANGELOG.md` + `changelog.d/*.md` 组合。
4. 自建分片发现器由同一发现函数自证，且最近三次 `main` 分片差值中位数为 42s，超过 20s 目标。
5. PR/发版缓存键不完整、命中后无完整性校验，PR 也可写共享运行态；尚无同一受控 commit 的冷/热 tag 对照。

本文件中的现网样本均为**观察基线**。只有满足“同分支类型、同 `dsh_mode`、同 workflow 版本”的样本才可用于性能承诺；发版冷/热对照必须在 Phase 4 用同一受控 commit 完成。

## 2. main 四阶段实现矩阵

基线提交为 `dd849034ee802c0a96e3534daa3baa4511c872cc`，核验日期 2026-12-20。

| Phase | 已有实现 | 未解决缺口 | 结论 |
|---|---|---|---|
| Phase 0 基线 | 本文、设计 as-built 与设计索引状态对齐 | 受控冷/热 tag 样本待 Phase 4 实施后执行 | 本 PR 完成静态基线 |
| Phase 1 PR 事件与门禁 | `check.yml` 已移除 `edited`；`sensitive-attestation.yml` 仍监听 `edited` | base 改投不重验；`labeled`/`unlabeled` 任意触发并取消；`ci:full-dsh` 标签读取；旧绿灯阻断未托管验证 | 未完成 |
| Phase 2 DSH 与夜间 | `check.yml` 已有 L1/L2 雏形与缓存；夜间独立且无缓存 | 双布尔；denylist 默认跳过；L2 自身输入缺口；`dsh_mode` 枚举与 allowlist；共享 runner；夜间 ref 限制与合并 | 部分实现 |
| Phase 3 文档与分片 | 文档前缀白名单、自建两片脚本与测试 | 消费者守卫；#1050 组合；Node 原生分片；拆分最慢测试文件；独立全量 TAP 对照 | 部分实现 |
| Phase 4 缓存与发版 | DSH 与部分 `release-*` 缓存 | 完整 key；PR 只恢复不保存；store/runtime/Pulsar 校验与重建；共享 runtime artifact；受控 tag 对照 | 部分实现 |
| Phase 5 收尾 | 本设计已有完整验收矩阵 | 各阶段合入后的实际证据、规则同步、回滚与 #1204 关闭审计 | 未开始 |

## 3. 性能基线

### 3.1 样本方法与限制

- 通过 GitHub Actions REST API 读取完成的 `check.yml`、`release-bundle.yml` 运行、job 与 step 时间；墙钟按 `updatedAt - createdAt`，job 按 `completedAt - startedAt`。
- PR 样本取 `main` 优化实施前后的各 30 个成功运行，仅用于描述现状。两段时间的 workflow 版本、PR 内容与缓存状态并不完全一致，**不是受控 A/B**，不能据此宣称提速或回归。
- 文档样本取 22 个文档/发版相关成功 PR 运行，通过运行日志里的分类摘要确认路由与实际执行。
- 分片取最近 3 个成功 `main` 运行；单文件耗时在 Node `24.22.3`、工作区依赖安装后、`--test-concurrency=4` 下测量，作为拆热点文件的定位依据，最终仍以托管 3 次运行验收。
- 发版 8+8 样本的 job 名称与前序结构已变化，只记录观察值；Phase 4 必须用同一受控 commit 的 5 次冷缓存与 5 次热重跑替代。

### 3.2 check.yml 现网观察样本

| 样本组 | 数量 | 墙钟 P50 | 墙钟 P95 | 说明 |
|---|---:|---:|---:|---|
| 优化前历史 PR（2026-12-15） | 30 | 319s | 435s | 全部 full；不同 workflow 版本 |
| 当前 PR（2026-12-18 至 2026-12-20） | 30 | 314s | 491s | 全部 `test_suite=full`；无 docs 快路径样本 |

当前 30 个运行的主要 job 执行中位数：

| Job | 中位数 | P95 |
|---|---:|---:|
| classify/route | 11s | 18s |
| Ubuntu shard 1/2 | 179s | 224s |
| Ubuntu shard 2/2（含静态与 Python 适配） | 117s | 137s |
| Linux x64（含 DSH 探针） | 300s | 473s |
| Linux ARM64 | 27s | 32s |
| Windows x64 IAM/CLI/Git | 96s | 115s |
| 必需汇总 | 3s | 5s |

当前 30 个运行的路由原因与 DSH 分组：

| 维度 | 结果 |
|---|---|
| `test_suite` | 30/30 为 `full`，0 个进入 `docs` |
| 分类原因 | `platform-relevant changes` 16；`checkout is not the PR head or its merge` 5；`isolated non-platform changes` 5；`documentation-only changes` 但回退 full 4 |
| L2（探针 + web/sdk） | 13 个，墙钟 P50 383s、P95 591s；探针 step P50 339s、P95 444s |
| L1（仅探针） | 3 个，墙钟 P50 363s、P95 379s；探针 step P50 314s、P95 315s |
| none（平台 job 跳过） | 14 个，墙钟 P50 201s、P95 250s |

`checkout is not the PR head or its merge` 是真实门禁确定性问题：一个代表样本为 [#50589148340](https://github.com/hrygo/heluo-forge/actions/runs/50589148340)，属于业务页面 PR，却被该原因强制 full 并实际运行 L2。Phase 1 必须改为精确 checkout `github.sha` 或使用精确 `(head, base)` 引用，不能让 merge ref 漂移改变路由。

样本链接：

- 历史 30 个：[49676655933](https://github.com/hrygo/heluo-forge/actions/runs/49676655933) · [49675827315](https://github.com/hrygo/heluo-forge/actions/runs/49675827315) · [49673808013](https://github.com/hrygo/heluo-forge/actions/runs/49673808013) · [49673333972](https://github.com/hrygo/heluo-forge/actions/runs/49673333972) · [49662081179](https://github.com/hrygo/heluo-forge/actions/runs/49662081179) · [49603601432](https://github.com/hrygo/heluo-forge/actions/runs/49603601432) · [49599915994](https://github.com/hrygo/heluo-forge/actions/runs/49599915994) · [49594727134](https://github.com/hrygo/heluo-forge/actions/runs/49594727134) · [49592185387](https://github.com/hrygo/heluo-forge/actions/runs/49592185387) · [49591547377](https://github.com/hrygo/heluo-forge/actions/runs/49591547377) · [49584850072](https://github.com/hrygo/heluo-forge/actions/runs/49584850072) · [49584840782](https://github.com/hrygo/heluo-forge/actions/runs/49584840782) · [49584769716](https://github.com/hrygo/heluo-forge/actions/runs/49584769716) · [49584479488](https://github.com/hrygo/heluo-forge/actions/runs/49584479488) · [49583660896](https://github.com/hrygo/heluo-forge/actions/runs/49583660896) · [49580921667](https://github.com/hrygo/heluo-forge/actions/runs/49580921667) · [49577940378](https://github.com/hrygo/heluo-forge/actions/runs/49577940378) · [49575964054](https://github.com/hrygo/heluo-forge/actions/runs/49575964054) · [49569782689](https://github.com/hrygo/heluo-forge/actions/runs/49569782689) · [49569768249](https://github.com/hrygo/heluo-forge/actions/runs/49569768249) · [49569755709](https://github.com/hrygo/heluo-forge/actions/runs/49569755709) · [49566312628](https://github.com/hrygo/heluo-forge/actions/runs/49566312628) · [49557925159](https://github.com/hrygo/heluo-forge/actions/runs/49557925159) · [49555450763](https://github.com/hrygo/heluo-forge/actions/runs/49555450763) · [49554805471](https://github.com/hrygo/heluo-forge/actions/runs/49554805471) · [49551859649](https://github.com/hrygo/heluo-forge/actions/runs/49551859649) · [49550972428](https://github.com/hrygo/heluo-forge/actions/runs/49550972428) · [49550754916](https://github.com/hrygo/heluo-forge/actions/runs/49550754916) · [49550667179](https://github.com/hrygo/heluo-forge/actions/runs/49550667179) · [49547514098](https://github.com/hrygo/heluo-forge/actions/runs/49547514098)
- 当前 30 个：[50589148340](https://github.com/hrygo/heluo-forge/actions/runs/50589148340) · [50576553618](https://github.com/hrygo/heluo-forge/actions/runs/50576553618) · [50498462439](https://github.com/hrygo/heluo-forge/actions/runs/50498462439) · [50487934924](https://github.com/hrygo/heluo-forge/actions/runs/50487934924) · [50486090214](https://github.com/hrygo/heluo-forge/actions/runs/50486090214) · [50481503518](https://github.com/hrygo/heluo-forge/actions/runs/50481503518) · [50473780328](https://github.com/hrygo/heluo-forge/actions/runs/50473780328) · [50466135309](https://github.com/hrygo/heluo-forge/actions/runs/50466135309) · [50464966461](https://github.com/hrygo/heluo-forge/actions/runs/50464966461) · [50464443431](https://github.com/hrygo/heluo-forge/actions/runs/50464443431) · [50458153845](https://github.com/hrygo/heluo-forge/actions/runs/50458153845) · [50454053947](https://github.com/hrygo/heluo-forge/actions/runs/50454053947) · [50450861718](https://github.com/hrygo/heluo-forge/actions/runs/50450861718) · [50448648279](https://github.com/hrygo/heluo-forge/actions/runs/50448648279) · [50446993311](https://github.com/hrygo/heluo-forge/actions/runs/50446993311) · [50440375482](https://github.com/hrygo/heluo-forge/actions/runs/50440375482) · [50439965297](https://github.com/hrygo/heluo-forge/actions/runs/50439965297) · [50439613227](https://github.com/hrygo/heluo-forge/actions/runs/50439613227) · [50366358595](https://github.com/hrygo/heluo-forge/actions/runs/50366358595) · [50306844382](https://github.com/hrygo/heluo-forge/actions/runs/50306844382) · [50303133535](https://github.com/hrygo/heluo-forge/actions/runs/50303133535) · [50300681669](https://github.com/hrygo/heluo-forge/actions/runs/50300681669) · [50299424342](https://github.com/hrygo/heluo-forge/actions/runs/50299424342) · [50297115852](https://github.com/hrygo/heluo-forge/actions/runs/50297115852) · [50291746287](https://github.com/hrygo/heluo-forge/actions/runs/50291746287) · [50290859565](https://github.com/hrygo/heluo-forge/actions/runs/50290859565) · [50289108969](https://github.com/hrygo/heluo-forge/actions/runs/50289108969) · [50288742717](https://github.com/hrygo/heluo-forge/actions/runs/50288742717) · [50286778339](https://github.com/hrygo/heluo-forge/actions/runs/50286778339) · [50286249341](https://github.com/hrygo/heluo-forge/actions/runs/50286249341)

### 3.3 文档相关运行

22 个成功运行的墙钟 P50 为 203.5s、P95 为 335s，范围 177–431s；22/22 实际均运行 `full`。其中 5 个分类原因为 `documentation-only changes` 仍回退 full，说明文档白名单尚未覆盖纯文档或组合变更的安全边界。

样本链接：[50481503518](https://github.com/hrygo/heluo-forge/actions/runs/50481503518) · [50464966461](https://github.com/hrygo/heluo-forge/actions/runs/50464966461) · [50464443431](https://github.com/hrygo/heluo-forge/actions/runs/50464443431) · [50458153845](https://github.com/hrygo/heluo-forge/actions/runs/50458153845) · [50448648279](https://github.com/hrygo/heluo-forge/actions/runs/50448648279) · [50440375482](https://github.com/hrygo/heluo-forge/actions/runs/50440375482) · [50439613227](https://github.com/hrygo/heluo-forge/actions/runs/50439613227) · [50366358595](https://github.com/hrygo/heluo-forge/actions/runs/50366358595) · [50291746287](https://github.com/hrygo/heluo-forge/actions/runs/50291746287) · [50265570385](https://github.com/hrygo/heluo-forge/actions/runs/50265570385) · [50265541299](https://github.com/hrygo/heluo-forge/actions/runs/50265541299) · [50253835629](https://github.com/hrygo/heluo-forge/actions/runs/50253835629) · [50236026623](https://github.com/hrygo/heluo-forge/actions/runs/50236026623) · [50233450403](https://github.com/hrygo/heluo-forge/actions/runs/50233450403) · [50202827429](https://github.com/hrygo/heluo-forge/actions/runs/50202827429) · [50200066083](https://github.com/hrygo/heluo-forge/actions/runs/50200066083) · [50198442813](https://github.com/hrygo/heluo-forge/actions/runs/50198442813) · [50040522963](https://github.com/hrygo/heluo-forge/actions/runs/50040522963) · [50021340162](https://github.com/hrygo/heluo-forge/actions/runs/50021340162) · [50000354490](https://github.com/hrygo/heluo-forge/actions/runs/50000354490) · [49971204415](https://github.com/hrygo/heluo-forge/actions/runs/49971204415) · [49969184520](https://github.com/hrygo/heluo-forge/actions/runs/49969184520)

### 3.4 Ubuntu 分片与单文件热点

最近三次成功 `main` 运行（均同时运行完整测试与静态检查）：

| Run | shard 1 job | shard 2 job | 差值 |
|---|---:|---:|---:|
| [#50500256805](https://github.com/hrygo/heluo-forge/actions/runs/50500256805) | 151s | 109s | 42s |
| [#50466668464](https://github.com/hrygo/heluo-forge/actions/runs/50466668464) | 174s | 166s | 8s |
| [#50465322645](https://github.com/hrygo/heluo-forge/actions/runs/50465322645) | 205s | 109s | 96s |

两片中位数：174s / 109s；差值中位数 42s，目标为 ≤20s。

当前最慢单文件（本地 Node `24.22.3`，`--test-concurrency=4`，已安装工作区依赖，单次定位测量，非托管 P95）：

| 测试文件 | 文件墙钟 | 处理 |
|---|---:|---|
| `tests/pr-agent-review.test.mjs` | 76.0s | Phase 3 按洛神评审主题拆分 |
| `tests/build-employee-package.test.mjs` | 41.8s | 评估是否可拆分为独立场景 |
| `tests/bundle-install-rehearsal.test.mjs` | 35.9s | 保留真实安装演练，不并入分片均衡承诺 |
| `tests/ci-classify-changes.test.mjs` | 28.2s | 随分类器改造拆分用例/夹具 |
| `packages/forge-plugin-devops/test/readiness-section.test.mjs` | 23.1s | 按主题拆分或收敛重复夹具 |
| `packages/forge-core-iam/test/dual-process-refresh.test.mjs` | 23.0s | 保留跨进程边界，仅拆热点 |
| `packages/forge-core-iam/test/dual-process-refresh-uncertain.test.mjs` | 20.7s | 保留真实进程同步，评估独立文件 |
| `tests/sensitive-scan-full-distribution.test.mjs` | 19.8s | 保留完整包与真实 hook 行为 |

### 3.5 发版观察样本

| 样本组 | 数量 | 墙钟 P50 | 墙钟 P95 | 关键 job 中位数 |
|---|---:|---:|---:|---|
| 优化前历史发版（2026-12-09 至 2026-12-15） | 8 | 586.5s | 967s | macOS 287s；Windows 455s；linux-x64 373s；linux-arm64 368.5s；site 43.5s |
| 当前发版（2026-12-16 至 2026-12-18） | 8 | 780s | 1098s | preflight 16s；employee 57.5s；macOS 340.5s；Windows 445s；linux-x64 541.5s；linux-arm64 514s；site 115.5s；verify 15.5s |

两组 job 结构与输入不同，不能据此断言缓存造成回归或收益。当前 8 个成功运行链接：[50292576227](https://github.com/hrygo/heluo-forge/actions/runs/50292576227) · [50266491989](https://github.com/hrygo/heluo-forge/actions/runs/50266491989) · [50200713841](https://github.com/hrygo/heluo-forge/actions/runs/50200713841) · [50042263616](https://github.com/hrygo/heluo-forge/actions/runs/50042263616) · [50022667256](https://github.com/hrygo/heluo-forge/actions/runs/50022667256) · [50001340397](https://github.com/hrygo/heluo-forge/actions/runs/50001340397) · [49972037170](https://github.com/hrygo/heluo-forge/actions/runs/49972037170) · [49782989070](https://github.com/hrygo/heluo-forge/actions/runs/49782989070)。历史 8 个：[49549012977](https://github.com/hrygo/heluo-forge/actions/runs/49549012977) · [48726338216](https://github.com/hrygo/heluo-forge/actions/runs/48726338216) · [48699216238](https://github.com/hrygo/heluo-forge/actions/runs/48699216238) · [48668249524](https://github.com/hrygo/heluo-forge/actions/runs/48668249524) · [48518577401](https://github.com/hrygo/heluo-forge/actions/runs/48518577401) · [48478974941](https://github.com/hrygo/heluo-forge/actions/runs/48478974941) · [48293533210](https://github.com/hrygo/heluo-forge/actions/runs/48293533210) · [48262726204](https://github.com/hrygo/heluo-forge/actions/runs/48262726204)。

**受控 tag 缺口**：Phase 4 前不得用以上观察值宣称缓存收益。实现完成后，须在同一受控 commit 上执行 5 次冷缓存测试 tag 与 5 次同 tag 热重跑，记录关键 job/step、总墙钟、缓存命中、校验结果和回读失败率，目标为冷中位数下降 ≥10%、热重跑下降 ≥20%。

## 4. Phase 0–5 验收门禁

| 目标 | 必须证据 | 通过判据 |
|---|---|---|
| G1 门禁不后退 | 隔离 PR 的编辑标题、失败状态、base 改投、标签增删负例 | 无取消/`skipped` 覆盖；base 变化触发精确重验；旧绿灯在重验完成前不能放行 |
| G2 DSH fail-closed | 分类器真值表测试 + 工作流表达式测试 + 分类异常/缺失输出负例 | 仅安全 allowlist 为 `contract`；未知、异常、缺失、非 PR、手动强制均 `rehearsal` |
| G3 夜间单一所有者 | workflow 静态测试 + 托管手动非 main 负例 + main 冷装 run | 仅一个 schedule 所有者；非 main 失败；无缓存；完整 L1/L2 |
| G4 Node 原生分片 | 改动前全量文件/TAP 计数 + 两个 shard 计数 + 3 次 main 运行 | 并集=全量、交集=空；差值中位数 ≤20s；测试失败可传播 |
| G5 缓存完整性 | 缓存命中/损坏/缺文件/错误平台/旧脚本负例 + 摘要 | PR 只恢复不保存；键完整；命中前后校验；损坏重建；无凭据/可变运行态 |
| G6 性能与发版 | 同口径 30 PR、至少 10 文档运行、3 main、5 冷/5 热 tag | L1 PR P95 ≤180s；docs ≤60s；分片差 ≤20s；冷降 ≥10%、热降 ≥20% |

分阶段文件边界与必测矩阵以 [issue #1204](https://github.com/hrygo/heluo-forge/issues/1204) 为准；本计划只固定基线、证据格式和关闭条件。

## 5. 复跑与证据留存

- 运行元数据：`gh api repos/hrygo/heluo-forge/actions/runs/<id>`；job 明细：`gh run view <id> --json jobs,createdAt,updatedAt`。
- 分类原因从 `classify changes` 日志读取；墙钟与 job 执行时间由元数据计算，不手工抄单条日志。
- 单文件定位测量：使用 Node 24 的 `--test-reporter` 汇总 `test:complete` 事件，记录文件级 `duration_ms`；最终验收仍用托管运行。
- 每个 Phase 的 PR 正文必须附前后样本、`dsh_mode`、缓存命中/重建摘要和未达标的明确结论；样本不足或未达到阈值时保持未完成。
