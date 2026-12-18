---
name: dsh-baseline-upgrade
description: 升级或评审 Heluo Forge 仓库锁定的 DSH 版本（.dsh-version）时使用：从相邻版本升级指南和真实源码差异出发，核对版本单一真源、运行时台账、宿主接口、实验性 bundle、锁定宿主探针与全量验收，并给出可复用的检查清单。不用于安装后 profile 的插件兼容排障或普通缺陷修复。
---

# DSH 锁定版本升级

## 输入与边界

- 输入是目标 DSH 版本、当前 `.dsh-version` 与升级跟踪 Issue。输出是同一提交上可评审、可回退的升级改动与验证记录。
- 只在本仓做适配，不修改 DSH 本体、不创建 fork、不触碰用户的日常 profile。
- 在隔离 worktree 操作并保留未提交改动；先确认分支、基线与并发修改。
- `.dsh-version` 是唯一真源；除 `engines.dsh` 等规定位置外不得写死版本。规则见 [DSH 版本的单一真源](../../../docs/engineering/development-conventions.md#71-dsh-版本的单一真源)。
- 目标版本上没有实测的不能写成通过；旧版本、替身或缺少依赖导致的测试跳过都不算证据。

## 1. 建立上游差异底账

- 加载 `dsh-doc` 技能，按其 `upgrading` 参考从当前版本到目标版本**逐相邻版本**读 `upgrade-guide/v<旧版>/`；不要只读最新目录或 release note。逐条覆盖指南的八类面：commands、profile / `cordis.yml` keys、plugin Config、package exports、services、events、Client slots、persisted data。
- 读目标版本的源码与类型定义，对照本仓实际 import、patch 与服务调用。默认值、公式、返回形状这类语义变化经常不会写进 release note（例如 0.3.0-rc.1 的 `ctx.tools.execute` 返回形状，rc.2 的图片预算字段）。
- 相邻 prerelease 逐版核对，不假设 `rc.1 → rc.2` 兼容。
- 产出影响表：**面 / 本仓使用点 / 上游变化 / 处理 / 验证**；未命中也要写清检索方式。逐面清单见 [升级检查清单](references/checklist.md)。

## 2. 同步版本声明与运行时台账

- `node scripts/dsh-version.mjs report` 查看全部版本命中与未分类项。
- `node scripts/dsh-version.mjs apply <version> --engines --write` 后执行 `node scripts/dsh-version.mjs check`；再核对不会自动改的 `.node-version`、`engines.node`、`pnpm-workspace.yaml` 的 `minimumReleaseAgeExclude`、宿主子包精确引脚与 lockfile。
- 按目标版本刷新 `services/forge-desktop/runtime-lock.json`（version、sha256、bytes）、`services/forge-desktop/primary-runtime-lock.json`（上游同 tag 的 lock 全文与 sha256）与 Electron。确认 Electron 内置 Node 满足 DSH 下限，且 Electron 版本仍在原生加载器指纹白名单内。
- 运行 `pnpm install --frozen-lockfile --ignore-scripts`，重新核对 `check:version`；升级包清单、运行时台账与锁文件放在同一个提交。

## 3. 逐面核对宿主接缝

按 [升级检查清单](references/checklist.md) 覆盖：loader / patch 行、服务与 Context 注入、Config schema 与手写 profile、事件与工具、Web 路由与连接准入、会话与子代理、模型层、客户端 slots / 加载器、持久化、凭据、CLI 启动器、桌面壳与内置运行时、技能、实验性 bundle。

- 特别注意绕开宿主默认值的代码：自建 profile、手写 Config、直接 new 服务、模拟 host 的夹具。没走宿主 schema 归一化时，要对照目标版本源码逐字段补齐。
- 对每个被本仓改动或使用的宿主面，找到对应测试或探针；缺口补回归，并在旧版本上确认新用例确实因原问题失败。

## 4. 实验性 / 无稳定承诺依赖

- 在仓库实际目录搜索 `experimental` 并逐包看依赖名。当前是 `@deepseek-ai/dsh-experimental-plugin-market-bundle`（跟踪 #1111）：官方定位为实验性，后续可能改名、改 API 或移除。
- 升级时确认目标宿主里包仍存在；loader 行 `plugin-market`、`pluginMarket.listIndexes()` / `setIndexes()`、`settings` 的 `plugin-market` 命名空间、`Config.indexes` 仍存在且形状一致；安装器把 bundle 选入 `dsh.profile.bundles`、回滚与“用户索引源优先”仍成立。
- 实验性接口按破坏性变化处理：变化就在本次升级适配，未完成适配就阻止升级；不要因为它是官方包就放过差异。详细条目见清单的「实验性 bundle」节。

## 5. 用目标版本实际验收

- `pnpm check`（`check:static` 含 `check:docs`、`check:repo`、`check:skills`、`check:version` 等；`test:unit` 跑全部单测）。
- 按 [.github/workflows/check.yml](../../../.github/workflows/check.yml) 的锁定宿主步骤，把 `.dsh-version` 指定的宿主装到临时前缀并核对 `dsh --version`；设置 `DSH_HOST_PROBE_REQUIRED=1` 运行 `tests/host-probe.test.mjs`、`tests/forge-enterprise-host.test.mjs`、`tests/forge-egm-host.test.mjs`，并用 `DSH_INSTALL_REHEARSAL=1` 分别跑 web / sdk 的 `tests/bundle-install-rehearsal.test.mjs`。
- 升级基线必须运行 `pnpm --filter @heluo/forge-plugin-skills-manager test:compat <installed-dsh-dir>`；版本不符要直接失败，不能跳过。
- 对受影响的接口运行 [scripts/probe/README.md](../../../scripts/probe/README.md) 中对应探针，例如 `run-iam-managed-models-probe.mjs`、`run-host-probe.mjs`、`sse-heartbeat-probe.mjs`、`run-primary-runtime-probe.mjs`、`run-forge-experts-host-preflight.mjs`。
- 需要平台证据时按 CI 的必需检查、`ci:macos` 或手工工作流取证；Linux x64 的结果不能替代目标平台。
- 记录受测提交、DSH 版本、命令、耗时与实际结果，单独列出跳过的原因和未验证项。

## 6. 收口

- 同步需求基线 AS-4 锁版本、平台架构兼容目标、受影响模块的设计与验证记录、`changelog.d/` 碎片。
- 升级 PR 用 `Part of #<issue>` 关联，按 [升级检查清单](references/checklist.md) 逐项给出结果；触及实验性 bundle 时更新 #1111 的当前接口清单。
- 必要检查失败或关键面未验证时不合并；保持旧基线并记录阻塞与所需裁决。
- 推送前完成全量检查并运行 `node scripts/sensitive-scan/verify.mjs --base origin/main --head HEAD`；推送后按确切 head 核对 `gh pr checks <PR号> --required`。
