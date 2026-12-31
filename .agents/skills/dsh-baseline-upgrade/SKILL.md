---
name: dsh-baseline-upgrade
description: 升级或评审 Heluo Forge 仓库锁定的 DSH 版本（.dsh-version）时使用：从相邻版本升级指南和真实源码差异出发，核对版本单一真源、运行时台账、宿主接口、实验性 bundle、锁定宿主探针与全量验收，并给出可复用的检查清单。不用于安装后 profile 的插件兼容排障或普通缺陷修复。
---

# DSH 锁定版本升级

逐面核对清单、实验性 bundle 条目、历史回归样本与证据模板见 [升级检查清单](references/checklist.md)。

## 边界

- 只在本仓隔离 worktree 适配，不修改 DSH 本体、不创建 fork、不碰日常 profile。
- `.dsh-version` 是唯一真源（[DSH 版本的单一真源](../../../docs/engineering/development-conventions.md#71-dsh-版本的单一真源)）。
- 未在目标版本实测的项不得写成通过；旧版本、替身或跳过均不算证据。

## 六阶段流程

1. **上游差异底账**：使用外部上游 DSH 文档（如 `dsh-doc` 技能或上游仓库的 `upgrade-guide/v<旧版>/`，**非本仓库内文件**）**逐相邻版本**（含相邻 prerelease）读八类面，并读目标版本源码与类型定义核对默认值、公式与返回形状，产出影响表（面 / 本仓使用点 / 上游变化 / 处理 / 验证）。
2. **同步版本与台账**：依次跑 `node scripts/dsh-version.mjs report`、`apply <version> --engines --write`、`check`；同步 `.node-version`、`engines.node`、`pnpm-workspace.yaml` 的 `minimumReleaseAgeExclude`、`services/forge-desktop/runtime-lock.json`（`apply` 仅更新 `dsh.version`，须手工同步 `sha256`/`bytes`/`pnpm`）、`services/forge-desktop/primary-runtime-lock.json`（用 `node scripts/stage-primary-runtime.mjs --verify-lock` 核验）、`ELECTRON_PIN`（`services/forge-desktop/test/package-shape.test.mjs`）与 `pnpm-lock.yaml`（同一提交内），跑 `pnpm install --frozen-lockfile --ignore-scripts` 复核。
3. **逐面核对宿主接缝**：按 [升级检查清单 §2](references/checklist.md) 过全部接缝；重点查绕开宿主 schema 归一化的自建 profile、手写 Config 与模拟夹具。缺口补回归并先证旧版失败。
4. **实验性依赖**：`rg -n 'experimental' packages services scripts tests` 逐包核查（当前为 `@deepseek-ai/dsh-experimental-plugin-market-bundle`，跟踪 #1111）；任何接口变化按破坏性变化处理，未完成适配阻止升级。
5. **目标版本实测**：
   - `pnpm check`；
   - 按 [.github/workflows/check.yml](../../../.github/workflows/check.yml) 在隔离前缀安装目标 DSH 并确认 `dsh --version`，优先跑官方探针编排入口 `node scripts/ci/run-dsh-probe-suite.mjs --mode=rehearsal --cache=off`（自动调 `prepare-host-test-bundles.mjs` 并覆盖全部 14 个 L1 宿主探针与 `web`/`sdk` 演练）；单独复跑时须配齐 `DSH_BIN`、`DSH_HOST_TEST_BUNDLES_DIR`、`DSH_HOST_PROBE_REQUIRED=1` 或 `DSH_INSTALL_REHEARSAL=1` + `DSH_HOST_PROBE_PROFILE=web|sdk`；
   - 必跑 `pnpm --filter @heluo/forge-plugin-skills-manager test:compat <绝对路径>/node_modules/@deepseek-ai/dsh`（`--filter` 会切换 `cwd`，禁止传前缀或相对路径，禁跳过）；
   - 按受影响面跑 [scripts/probe/README.md](../../../scripts/probe/README.md) 中对应探针及所需平台 CI/手工工作流。
6. **收口**：同步[需求基线 AS-4](../../../docs/requirements/requirements-baseline.md)、平台架构兼容目标、模块验证记录、`changelog.d/` 碎片与 #1111 接口清单；升级 PR 用 `Part of #<issue>` 关联并按清单逐项给结论。推送前验签 `node scripts/sensitive-scan/verify.mjs --base origin/main --head HEAD` 并核对 `gh pr checks <PR号> --required`。关键面失败或未验时不合并，保留旧基线。
