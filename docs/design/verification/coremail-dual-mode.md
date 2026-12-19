# Coremail 融合态解耦与范围收敛验证记录

> 模块实测记录（代拟）。各项结果适用于条目所列的日期、版本和环境。变更依据见 [Coremail 独立桌面端解耦与范围收敛变更方案](../../plans/2026-12-14-coremail-standalone-decoupling-change-plan.md)（`CORP-DSH-PLAN-049` V1.1.1），架构基线见 [Coremail 融合态架构总方案](../coremail-dual-mode-architecture.md)（`CORP-DSH-DESIGN-032`）。

## 阶段一：独立壳代码剥离与零残留扫描（2026-12-14）

在隔离干净分支 `codex/coremail-fusion-only`（基于 `origin/main@f5748c8b`）按 `CORP-DSH-PLAN-049` 锁定决策（D-1a 回收 `packages/iam-core/`、D-1b 拆平 `RuntimeDriver`/`DshWorkspaceDriver`、D-2 移除 `coexistence-lock.mjs` 及 `isHeldByLiveCoexistenceLock`、D-3 放弃 `035` 方案 C）完成 10 个融合态有效提交的线性重放（零冲突），并保留既有解耦前提交历史于只读归档标签 `archive/coremail-standalone-pre-decouple-2026-12-14`（指向 `de07681a`）。

| 检查项 | 执行命令 / 范围 | 实测结果 |
| --- | --- | --- |
| 非文档代码零残留扫描 | `git grep -E 'coremail-main\|coremail-standalone\|electron-builder\.coremail\|boot-watchdog\|standaloneChromeInjectionScript\|scanStandaloneBundle\|@heluo/iam-core\|RuntimeDriver\|DshWorkspaceDriver\|coexistence-lock\|isHeldByLiveCoexistenceLock' -- . ':!docs'` | `ZERO_MATCHES`（0 处命中） |
| 融合态零 Playwright 打包门禁 | `services/forge-desktop/src/packaging-gates.mjs` + `scripts/check-packaging-gates.mjs`（仅放行 `fusion` 模式，拒绝 `standalone` 返回退出码 `2`） | `node --test services/forge-desktop/test/packaging-gates.test.mjs` **2/2 通过** |
| 原生 `orphan-reclaim.mjs` 完整性 | 仅移除尾部 `isHeldByLiveCoexistenceLock`，保留原生孤儿回收与进程指纹核验主体 | 离线单测待阶段二全量复核 |

## 阶段二：离线静态与单元测试基线（2026-12-14）

以下结果记录在 `codex/coremail-fusion-only` 上完成的离线自动化验证基线（沙箱运行环境为 macOS arm64、Node `v26.12.1`；锁定 Node `24 LTS` 全绿复跑与 Ed25519 签发在宿主机执行）：

- **静态与文档规范门禁**：`node --run check:static`、`node scripts/check-docs.mjs`（含 `CORP-DSH-PLAN-049` 与 `CORP-DSH-DESIGN-032` 全量链接与元数据核验）。
- **融合态核心单测套件**：覆盖 `scripts/lib/coremail-host/test/*.test.mjs`（含 `AgentHandoffController` 与防自动发送门禁）、`packages/forge-core-iam/test/*.test.mjs`、`packages/forge-enterprise-bundle/test/coremail-component.test.mjs`、`services/forge-desktop/test/*.test.mjs`（含 `packaging-gates`、`auth-broker`、`coremail-login`、`shell-coremail`、`wave1-security-navigation` 等）及仓库级 `tests/` 套件。
- **环境边界说明**：沙箱 Node `v26.12.1` 下 `services/forge-desktop/test/coremail-runtime.test.mjs` 存在 2 项 Node `24 LTS` 主版本号断言差异（预期在宿主机锁定 Node `24 LTS` 环境下全绿通过）；真机三网 UAT（内网 `dev` 与办公网 `office`）仍按 `CORP-DSH-DESIGN-032F` 融合态条目在宿主机打包签发后归档。

## 后续待办（宿主机与阶段四）

1. 在宿主机 Node `24 LTS` 环境复跑全量 `pnpm check` 与 `services/forge-desktop/test/coremail-runtime.test.mjs` 并归档结果。
2. 在宿主机使用企业 Ed25519 签名密钥完成重签并推送 `codex/coremail-fusion-only` 与 `archive/coremail-standalone-pre-decouple-2026-12-14`，创建 PR 1 替换草案 PR `#942`。
3. PR 1 合入后，在独立分支对 PR `#953`（`CORP-DSH-DESIGN-035`）执行单态轻量化重构（`V0.2.0`），并同步收敛 `hrygo/heluo-forge#928`、`#935`、`#936`、`#949`–`#952` 与上游 Coremail 套件 `#149`。
