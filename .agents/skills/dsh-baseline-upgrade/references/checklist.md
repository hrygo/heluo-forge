# DSH 锁定版本升级检查清单

配合 [SKILL.md](../SKILL.md) 使用。每一项都要给出结论（`通过`、`已适配` 或 `N/A（理由）`），不能只勾选；结论写入升级 PR 或验证记录。

## 0. 上游事实与影响底账

- [ ] 记录旧/新版本、上游 tag/commit、包 sha512/sha256/bytes、目标包的 Node 下限与是否为预发布版本。
- [ ] 加载 `dsh-doc` 技能，按其 `upgrading` 参考从旧版本到目标版本**逐相邻版本**读 `upgrade-guide/v<旧版>/` 中命中本仓接口的指南；记录读了哪些、跳过了哪些和原因。指南的八类面（commands、profile / `cordis.yml` keys、plugin Config、package exports、services、events、Client slots、persisted data）逐类过一遍。
- [ ] 读目标版本 `@deepseek-ai/dsh`、`@deepseek-ai/cordis` 及所用子包的源码/类型，对照本仓实际使用的导出、服务、事件、Config、slots。默认值、公式和返回形状不一定会写在 release note（0.3.0-rc.1 的 `ctx.tools.execute` 形状、rc.2 的图片预算字段都是例子）。
- [ ] 相邻 prerelease 逐版核对，不假设 `rc.1 → rc.2` 兼容。
- [ ] 用 `rg -n '@deepseek-ai/' packages services scripts tests` 之类命令盘点全部 DSH 包 import 与依赖，对照 `package.json` / patch。
- [ ] 产出影响表：**面 → 本仓使用点 → 上游变化 → 处理 → 验证**；没命中的面也写检索方式。

## 1. 版本单一真源、工具链与依赖

- [ ] `node scripts/dsh-version.mjs report` 已查看；未分类命中逐条人工确认。
- [ ] `node scripts/dsh-version.mjs apply <version> --engines --write` 后 `node scripts/dsh-version.mjs check` 通过。
- [ ] `.dsh-version`、`docs/requirements/requirements-baseline.md` 的 AS-4 锁版本、`docs/architecture/platform-architecture.md` 的一期兼容目标一致；文档没有把目标 DSH 版本写死。
- [ ] 各包 `engines.dsh` 下限正确；`forge-plugin-market` 按[开发约定](../../../../docs/engineering/development-conventions.md#71-dsh-版本的单一真源)的特殊下限公式；没有误留高于基线的下限。
- [ ] `scripts/init-enterprise-plugin.mjs` 的 `DEFAULT_HOST_VERSION` 与 `services/forge-desktop/runtime-lock.json` 的版本已对齐。
- [ ] `.node-version`、根 `package.json` 的 `engines.node` 对齐目标 DSH 的 Node 下限；`services/forge-desktop/primary-runtime-lock.json` 的 `nodeVersion` 与上游同 tag 的 lock 一致。
- [ ] `pnpm-workspace.yaml` 的 `minimumReleaseAgeExclude` 已按新版本字面量登记所需 `@deepseek-ai/*` 包；`pnpm-lock.yaml` 已更新；冻结安装通过。
- [ ] `@deepseek-ai/dsh-*`、`@deepseek-ai/cordis` 的精确 devDependency / peer / 开发 SDK 版本以及 `dsh-client-ui-*` 等与目标版本一致，无重复实例。
- [ ] `services/forge-desktop/runtime-lock.json` 的 dsh `version` / `sha256` / `bytes` 来自目标 tarball；`primary-runtime-lock.json` 与上游同 tag 的 lock 逐字节一致（`upstream.sha256` 核对）。
- [ ] Electron 版本仍被 DSH 原生加载器的运行时指纹白名单接受（不是只看 prebuilds.json 的 Node 元数据）；其内置 Node 满足 DSH 的 Node 下限；钉值、lockfile、`ELECTRON_PIN` 与相关测试同步。
- [ ] 按 `pnpm install --frozen-lockfile --ignore-scripts` 安装后，`pnpm check` 的静态部分通过。

## 2. 宿主装配与运行时接缝

- [ ] **Loader / `cordis.patch.yml`**：行 id、`disabled` 行、`insert`、`inject` 声明、`--dump-config` 对照与就绪顺序（如 `heluo-compaction-defaults` 到 `forgeEnterpriseBase`）仍成立；官方行禁用的断言仍通过。
- [ ] **服务与 Context**：用到的服务名、方法签名、返回形状与清理语义；Cordis 4.2 的 `inject` 要求（如 `ctx.root`）与严格注入作用域仍满足。
- [ ] **事件**：`tools/pre-execute`、`tools/result`、`llm/stream` 等事件名、模式、payload 与错误形状；异步拒绝与观察者抛错的行为未变。
- [ ] **工具**：`ctx.tools.execute` 返回形状（0.3.0-rc.1 从 `{ results }` 改为 `{ isError, error, content }`）、`tools.names()`、错误码、卸载清理与 guard/pre-execute 语义。
- [ ] **编辑与策略**：默认编辑模式（0.3.0-rc.1 的 `apply_patch`）与 `store-protection.mjs` 的 `PATH_TOOL_KEYS` 覆盖新工具；补丁路径与未知动作没有被默认放行。
- [ ] **Web / 连接准入**：`connection.admit` 的 owner 身份与同一注入作用域、`authentication` 的关系；anonymous 路由声明；前缀/回调与旧 `requestRejection` 回退移除后的行为。
- [ ] **会话 / 子代理**：session header（`origin` / `parentSession` / `parentSource`）、`ctx.subagents.rootOf()`、子代理启动的 provider + model 要求、`restrict` 作用域与清理。
- [ ] **模型层**：`@deepseek-ai/dsh-llm` / `dsh-llm-pi-ai` 的导出与配置 schema；自建 profile（如 `PiAiAdapter`）是否补齐归一化字段（`requestImageBudgetCount`、`maxImageBytes` 与 20/20/4×3 的算式）；模型目录、默认模型初始化、`deepseekAuth`、空闲超时与图片请求预算。
- [ ] **客户端**：slots 与导出（0.3.0-rc.1 的 `SlotCore` 位置）、`__ModuleLoader__` 模块格式、React 19、JS/CSS 隔离、旧 DOM 选择器、客户端构建产物与类型生成。
- [ ] **持久化**：storageDomain / storage-json 的 schema、key、迁移与跨重启回读；会话状态迁至 `dsh-client-ui-session-status` 等变化；不只测内存态。
- [ ] **凭据**：keychain / SQLite 适配器、IAM 存储与 `dsh-credentials-local` 等宿主边界。
- [ ] **CLI 启动器**：CLI 入口、profileContext / `overlayPaths` 与宿主加载器解析行；绑定不确定时 fail-loud（0.3.0-rc.1 已改动）。
- [ ] **桌面壳**：Electron 主进程 API、`afterPack`、app.asar 解包规则与 CUA helper 包名（rc.2 曾因改名阻断）、原生模块预编译、app 内 CLI 与 `dsh` 启动。
- [ ] **技能**：skill provider、`ctx.skills` 摘要/正文分离、scope；升级基线后运行 skills-manager compat。
- [ ] **上游告警**：release note 的 breaking / deprecated / removed 条目与默认值变更逐条落地，或有意识地接受并记录。

## 3. 实验性 bundle（无稳定承诺）

当前强制条目（跟踪 [#1111](https://github.com/hrygo/heluo-forge/issues/1111)）：

- [ ] `@deepseek-ai/dsh-experimental-plugin-market-bundle` 在目标宿主中仍存在；官方定位仍为 experimental 时按不稳定接口处理。
- [ ] loader 行 id 仍为 `plugin-market`；`pluginMarket.listIndexes()` / `setIndexes(defaults)` 仍存在且参数、返回值一致。
- [ ] `settings` 可注入；`settings.describe()` 的 namespace `plugin-market` 与 `user.indexes` 形状一致；用户保存或显式清空索引源后默认值不覆盖。
- [ ] `config.pluginMarket.dev.indexes` / `.office.indexes` → `pluginMarketDefaultsForZone()` → `applyPluginMarketDefaults()` 仍成立；`network.zone` 仍为 `dev` / `office`；无区域或无默认时不写。
- [ ] 安装器把该 bundle 加入 `dsh.profile.bundles`（不写 `dependencies`），失败随安装事务回滚；卸载/回退恢复原选择。
- [ ] 对应测试通过：`tests/plugin-market-config.test.mjs`、`packages/forge-enterprise-bundle/test/plugin-market-defaults.test.mjs`、`tests/forge-enterprise-host.test.mjs`。
- [ ] 重新执行 `rg -n 'experimental' packages services scripts tests`，把新的实验性依赖同样列入。
- [ ] 有变化时在升级 PR 适配或阻止升级，并更新 #1111 的接口清单与结论。

## 4. 锁定宿主与全量验证

- [ ] `pnpm check` 通过；`check:static` 含 `check:docs`、`check:skills`、`check:repo`、`check:version`、`check:changelog`，随后 `test:unit` 全量通过。
- [ ] 按 CI 的锁定宿主步骤把 `.dsh-version` 的目标 DSH 安装到临时前缀并确认 `dsh --version` 等于目标；用隔离 `DSH_HOME`（不碰日常 profile）。
- [ ] `DSH_HOST_PROBE_REQUIRED=1` 下运行 `tests/host-probe.test.mjs`、`tests/forge-enterprise-host.test.mjs`、`tests/forge-egm-host.test.mjs`；缺宿主必须失败，不能静默跳过。
- [ ] `DSH_INSTALL_REHEARSAL=1` 配 `DSH_HOST_PROBE_PROFILE=web` 与 `sdk` 分别运行 `tests/bundle-install-rehearsal.test.mjs`，各通过。
- [ ] `pnpm --filter @heluo/forge-plugin-skills-manager test:compat <installed-dsh-dir>` 通过；安装目录与 `.dsh-version` 版本一致。
- [ ] 按改动面运行相关 `scripts/probe/*`（索引见 [probe README](../../../../scripts/probe/README.md)）：例如 `run-iam-managed-models-probe.mjs`、`run-host-probe.mjs`、`sse-heartbeat-probe.mjs`、`run-primary-runtime-probe.mjs`、`run-forge-experts-host-preflight.mjs`。
- [ ] 需要的平台与目标机（Windows x64、Linux x64/arm64、macOS arm64 等）已按 CI、手动工作流或实机复验；Linux x64 或 mock 不能代替目标平台。
- [ ] 跳过项与失败已解释；本次新增的回归用例在旧版本上确认会失败。
- [ ] `node scripts/sensitive-scan/verify.mjs --base origin/main --head HEAD` 通过；推送后 `gh pr checks <PR号> --required` 针对确切 head 通过。

## 5. 文档、记录与收口

- [ ] 需求基线 AS-4、平台架构与受影响模块设计中的兼容声明已更新，没有写死目标版本。
- [ ] 模块验证记录写明目标 DSH 版本、受测提交、命令与耗时、实际结果和未验项（未验要写需要什么环境）。
- [ ] 按 [changelog-entry](../../changelog-entry/SKILL.md) 新增 `changelog.d/` 碎片；不直接修改 `CHANGELOG.md`。
- [ ] 升级 PR 用 `Part of #<issue>` 关联，并按本清单逐项给出结果，不只是写“全量通过”。
- [ ] 若存在未解决的接口差异：保持旧 `.dsh-version`、不合并，在 issue 记录阻塞与所需裁决。

## 6. 上一轮升级留下的回归样本（非穷尽，清单随新回归更新）

- #1040（0.3.0-rc.2）：`PiAiAdapter` 手写 profile 缺 `requestImageBudgetCount` / `maxImageBytes`，图片请求在发送前以 `INVALID_ATTACHMENT_REF` 失败。提醒：绕过宿主 schema 的默认值要逐字段核对，并用真实宿主探针发一次图片。
- #978（0.3.0-rc.2）：CUA helper 包名变更导致 macOS `afterPack` 失败。提醒：桌面装配与解包规则按真实制品校验。
- #963（0.3.0-rc.1）：Node 下限、`ctx.tools.execute` 返回形状、ui-slots `SlotCore`、`connection.admit` 等。提醒：逐面核对，不能只看全量测试通过。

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
