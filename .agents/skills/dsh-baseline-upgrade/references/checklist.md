# DSH 锁定版本升级检查清单

配合 [SKILL.md](../SKILL.md) 使用。每项须写明结论（`通过`、`已适配` 或 `N/A（理由）`），写入升级 PR 或验证记录。

## 0. 上游事实与影响底账

- [ ] 记录旧/新版本、上游 tag/commit、摘要/大小、Node 下限及是否为预发布。
- [ ] 逐相邻版本（含相邻 prerelease）读外部上游 `upgrade-guide/v<旧版>/`（非本仓库内目录），覆盖八类面：commands、profile/`cordis.yml` keys、plugin Config、package exports、services、events、Client slots、persisted data；记清已读与跳过原因。
- [ ] 读目标 `@deepseek-ai/dsh`、`@deepseek-ai/cordis` 及所用子包源码与类型，核对默认值、公式与返回形状。
- [ ] `rg -n '@deepseek-ai/' packages services scripts tests` 盘点全部依赖与 import，产出影响表（面 → 使用点 → 上游变化 → 处理 → 验证）。

## 1. 版本单一真源、工具链与依赖

- [ ] `dsh-version.mjs report` 未分类命中已人工确认；`apply <version> --engines --write` 后 `check` 通过；`forge-plugin-market` 满足[开发约定](../../../../docs/engineering/development-conventions.md#71-dsh-版本的单一真源)下限公式。
- [ ] `.node-version`、根 `engines.node`、`services/forge-desktop/primary-runtime-lock.json`（与上游同 tag lock 逐字节一致，跑 `node scripts/stage-primary-runtime.mjs --verify-lock`）、`services/forge-desktop/runtime-lock.json`（`dsh-version.mjs apply` 仅改 `dsh.version`，须手工同步 `sha256`/`bytes`/`pnpm`）与 `DEFAULT_HOST_VERSION` 均已对齐目标版本。
- [ ] `pnpm-workspace.yaml` 的 `minimumReleaseAgeExclude`、`@deepseek-ai/*` 精确引脚与 `pnpm-lock.yaml` 已同步，无重复实例；`pnpm install --frozen-lockfile --ignore-scripts` 通过。
- [ ] Electron 版本仍在 DSH 原生加载器指纹白名单内，且内置 Node 满足 DSH 下限；`ELECTRON_PIN`（`services/forge-desktop/test/package-shape.test.mjs`）与测试同步。

## 2. 宿主装配与运行时接缝

- [ ] **Loader / `cordis.patch.yml`**：行 id、`disabled`、`insert`、`inject`、`--dump-config` 与就绪顺序（如 `heluo-compaction-defaults` → `forgeEnterpriseBase`）仍成立。
- [ ] **服务与 Context**：方法签名、返回形状、清理语义及 Cordis 严格注入作用域（如 `ctx.root`）。
- [ ] **事件**：`tools/pre-execute`、`tools/result`、`llm/stream` 等 payload、错误形状与异步拒绝行为。
- [ ] **工具**：`ctx.tools.execute` 返回形状、`tools.names()`、错误码、卸载清理与 pre-execute guard。
- [ ] **编辑与策略**：默认编辑模式（如 `apply_patch`）及 `packages/forge-core-policy/src/store-protection.mjs` 的 `PATH_TOOL_KEYS` 覆盖新工具。
- [ ] **Web / 连接准入**：`connection.admit` owner 身份、anonymous 路由声明与认证关系。
- [ ] **会话 / 子代理**：session header（`origin` / `parentSession` / `parentSource`）、`ctx.subagents.rootOf()`、provider + model 要求与 `restrict` 清理。
- [ ] **模型层**：`@deepseek-ai/dsh-llm` / `dsh-llm-pi-ai` 导出与 schema；自建 profile（如 `PiAiAdapter`）补齐 `requestImageBudgetCount`、`maxImageBytes` 等归一化字段。
- [ ] **客户端**：slots 与导出、`__ModuleLoader__` 格式、React 19、JS/CSS 隔离、构建产物与类型生成。
- [ ] **持久化**：storageDomain / storage-json schema、key、迁移与跨重启回读。
- [ ] **凭据**：keychain / SQLite 适配器、IAM 存储与 `dsh-credentials-local` 边界。
- [ ] **CLI 启动器**：profileContext / `overlayPaths` 与 fail-loud 绑定校验。
- [ ] **桌面壳**：Electron 主进程 API、`afterPack`、app.asar 解包规则、CUA helper 包名、原生预编译与内置 `dsh`。
- [ ] **技能**：skill provider、`ctx.skills` 摘要/正文分离、scope 与 skills-manager compat。
- [ ] **上游告警**：breaking / deprecated / removed 与默认值变更均已落地或记录接受理由。

## 3. 实验性 bundle（跟踪 [#1111](https://github.com/hrygo/heluo-forge/issues/1111)）

- [ ] `@deepseek-ai/dsh-experimental-plugin-market-bundle` 仍存在且定位未变。
- [ ] loader 行 `plugin-market`、`pluginMarket.listIndexes()` / `setIndexes(defaults)` 与 `settings` 命名空间 `plugin-market` / `user.indexes` 形状一致，用户保存或清空后默认值不覆盖。
- [ ] `config.pluginMarket.{dev,office}.indexes` → `pluginMarketDefaultsForZone()` → `applyPluginMarketDefaults()` 仍成立。
- [ ] 安装器写入 `dsh.profile.bundles`（不写 `dependencies`）并支持事务回滚。
- [ ] `tests/plugin-market-config.test.mjs`、`packages/forge-enterprise-bundle/test/plugin-market-defaults.test.mjs`、`tests/forge-enterprise-host.test.mjs` 通过，并已重扫 `rg -n 'experimental' packages services scripts tests`。

## 4. 锁定宿主与全量验证

- [ ] `pnpm check` 通过。
- [ ] 隔离 `DSH_HOME` 安装目标 DSH 并确认 `dsh --version`；跑 `node scripts/ci/run-dsh-probe-suite.mjs --mode=rehearsal --cache=off`（覆盖全部 14 个 L1 探针与 `web`/`sdk` 演练）；单独重跑时设 `DSH_BIN`、`DSH_HOST_TEST_BUNDLES_DIR`（`scripts/ci/prepare-host-test-bundles.mjs`）、`DSH_HOST_PROBE_REQUIRED=1` 或 `DSH_INSTALL_REHEARSAL=1` + `DSH_HOST_PROBE_PROFILE=web|sdk`。
- [ ] `pnpm --filter @heluo/forge-plugin-skills-manager test:compat <绝对路径>/node_modules/@deepseek-ai/dsh` 通过。
- [ ] 跑受影响的 `scripts/probe/*`（见 [probe README](../../../../scripts/probe/README.md)）及目标平台 CI/手工工作流；跳过项与失败已解释，新增回归先证旧版失败。
- [ ] `node scripts/sensitive-scan/verify.mjs --base origin/main --head HEAD` 与确切 head 的 `gh pr checks <PR号> --required` 通过。

## 5. 文档、记录与收口

- [ ] 更新[需求基线 AS-4](../../../../docs/requirements/requirements-baseline.md)、平台架构与受影响模块设计兼容声明及验证记录（写明版本、提交、耗时、未验项）。
- [ ] 按 [prepare-forge-pr](../../prepare-forge-pr/SKILL.md) 写 `changelog.d/` 碎片；升级 PR 用 `Part of #<issue>` 关联并逐项附本清单结果。
- [ ] 存在未解接口差异时保持旧 `.dsh-version` 不合并，并在 issue 记录阻塞。

## 6. 历史回归样本

- #1040（0.3.0-rc.2）：`PiAiAdapter` 手写 profile 缺 `requestImageBudgetCount` / `maxImageBytes`，图片请求报 `INVALID_ATTACHMENT_REF`。
- #978（0.3.0-rc.2）：CUA helper 包名变更导致 macOS `afterPack` 失败。
- #963（0.3.0-rc.1）：Node 下限、`ctx.tools.execute` 返回形状、ui-slots `SlotCore` 与 `connection.admit` 变更。

## 证据记录模板

```text
DSH: <old> → <new>
受测提交: <sha>
pnpm check: <pass/fail, counts, duration>
锁定宿主: <version>, <install path>
- host probe: <pass/fail, counts>
- web / sdk rehearsal: <pass/fail, counts>
- skills-manager compat: <pass/fail, counts>
- 专项探针: <name, pass/fail, counts>
未验证: <what, required environment>
```
