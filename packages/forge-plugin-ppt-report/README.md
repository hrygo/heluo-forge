# @heluo/forge-plugin-ppt-report

状态：可用

> 关联设计：[PPT 汇报随包技能插件详细设计](../../docs/design/plugins/forge-ppt-report.md) · 关联规范：[DSH 插件高阶规范](../../docs/engineering/dsh-plugin-conventions.md)

`@heluo/forge-plugin-ppt-report` 是小原 Work 的预置插件壳，以通用 provider id `ppt-report` 随员工包交付。原版 `.skill` 归档不在仓库源码中：员工包构建时按发布配置从专用私有 GitHub 仓库的 Release Asset 下载，先确认资产不可公开访问，再核对 SHA-256 与版本并注入插件归档；运行时通过 DSH `skills.registerProvider('ppt-report')` 提供注入的技能及其 `references/`、`scripts/`、`assets/`、`tests/fixtures/` 资源。

## 运行边界

- **仅限小原 Work 内置授权**：原版技能拥有者未授权将该技能上架 Skills 市场，仅授权在小原 Work 内预置使用；因此本插件只随员工包内置交付，不提供市场发布、独立技能安装或运行时按需下载。
- **只读包内快照**：运行时不联网、不执行 `pip install`、不读取 `~/.agents/skills` 或 `~/.dsh/skills`，也不向用户技能目录复制文件。
- **原版内容构建时注入**：仓库只保留通用插件壳与 `third_party/fontTools/` 构建输入。`.skill` 归档只存在于专用私有 GitHub 仓库的 Release Asset；注入时归档内每个文件逐字节保留，原版技能的名称、正文、路径与品牌内容均不混淆、不脱敏、不改写。
- **只做增量构建适配**：为让桌面内置 Python 离线渲染，额外注入 fontTools 4.66.1 最小 MIT 子集到 `scripts/fontTools/`，不改动归档内任何已有文件；该注入记入产物 `source.json` 的 `adaptations`。`tests/fixtures/` 作为原版运行时数据原位保留，员工包校验器仅对 `@heluo/forge-plugin-ppt-report` 的 `upstream/tests/fixtures/` 放行，其他测试目录仍拒绝。
- **双网通用且无运行时配置**：插件不读取企业配置；发布配置只在构建期提供专用私有仓库的坐标、Release Asset 指针与只读令牌（`common.build.pptReportRepository`、`common.build.pptReportAssetId`、`common.build.pptReportSha256`、`common.build.pptReportVersion` 与 `common.build.secrets.pptReportReadToken`），不进入源码、运行时配置或凭据库。
- **优先级与调用策略**：provider `rank` 为 `600`；项目技能（`100/200`）与用户个人技能（`400/500`）优先覆盖同名条目；技能允许自然语言自动触发与用户显式调用（`modelInvocable: true`、`userInvocable: true`）。
- **准入失败即拒绝（fail-closed）**：若构建产物缺少注入后的快照、结构不完整、符号链接或缓存/测试目录、链接失效、fontTools 漂移或 `source.json` 摘要不符，provider 抛出 `PptReportSnapshotError` 并拒绝注册。

## 目录结构

- `src/snapshot.mjs`：frontmatter 解析、相对链接核验、注入快照与 `source.json` 溯源校验。
- `src/provider.mjs`：`ppt-report` provider 构造、`resourceBase` 映射与 DSH 适配提示；技能名与版本取自注入快照。
- `src/index.mjs`：Cordis Host 装配入口（`inject: ['skills']`，同 Context 幂等注册与 `ctx.effect` 回收）。
- `docs/dsh-adapter.md`：随包分发的 DSH 适配手册。
- `docs/DETAIL.zh.md` / `docs/DETAIL.md`：面向终端用户的中英文插件详情页。
- `third_party/fontTools/`：构建期注入用的最小 MIT 运行子集，不作为本包发布文件。
- 构建产物内另含 `upstream/`（注入的原版技能）与 `source.json`（Release Asset 与快照溯源）；两者不在源码中。

## 验证与未验项

- 本地可运行 `node --test packages/forge-plugin-ppt-report/test/*.test.mjs` 与 `node --test tests/ppt-report-upstream.test.mjs`。
- 专用私有仓库中的真实 Release Asset 下载、真实 `v*` tag 构建、四端目标机安装/升级与停用恢复待发布环境验证，见[设计文档实现与验证记录](../../docs/design/plugins/forge-ppt-report.md#实现与验证记录)。
