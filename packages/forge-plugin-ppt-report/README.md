# @heluo/forge-plugin-ppt-report

状态：可用

> 关联设计：[PPT 汇报随包技能插件详细设计](../../docs/design/plugins/forge-ppt-report.md) · 关联规范：[DSH 插件高阶规范](../../docs/engineering/dsh-plugin-conventions.md)

> 自 `24.1.1.r1` 起，本技能包由 Heluo 维护分支继续维护，不再跟随原上游版本；`24.1.1` 是原上游基线。

`@heluo/forge-plugin-ppt-report` 是小原 Work 的预置插件壳，以通用 provider id `ppt-report` 随员工包交付。原版 `.skill` 归档不在仓库源码中：员工包构建时按发布配置从专用私有 GitHub 仓库的 Release Asset 下载，先确认资产不可公开访问，再核对 SHA-256 与版本并注入插件归档；运行时通过 DSH `skills.registerProvider('ppt-report')` 提供注入的技能及其随归档附带的全部相对路径资源。

## 运行边界

- **仅限小原 Work 内置授权**：原版技能拥有者未授权将该技能上架 Skills 市场，仅授权在小原 Work 内预置使用；因此本插件只随员工包内置交付，不提供市场发布、独立技能安装或运行时按需下载。
- **只读包内快照**：运行时不联网、不执行 `pip install`、不读取 `~/.agents/skills` 或 `~/.dsh/skills`，也不向用户技能目录复制文件。
- **维护分支内容构建时注入**：仓库只保留通用插件壳。`.skill` 归档只存在于专用私有 GitHub 仓库的 Release Asset；注入时按原路径逐字节写入，不追加、覆盖或改写归档文件，不依赖某一版本的文件目录清单；维护修订（`24.1.1.r1` 起）只需替换资产与发布配置指针，不再跟随原上游版本。
- **运行依赖随维护分支归档**：`.skill` 归档自带其脚本所需的 Python 依赖（含第三方库）与资源；插件壳不注入依赖、不执行 `pip install`，也不改写归档内容。
- **双网通用且无运行时配置**：插件不读取企业配置；发布配置只在构建期提供专用私有仓库的坐标、Release Asset 指针与只读令牌（`common.build.pptReportRepository`、`common.build.pptReportAssetId`、`common.build.pptReportSha256`、`common.build.pptReportVersion` 与 `common.build.secrets.pptReportReadToken`），不进入源码、运行时配置或凭据库。
- **优先级与调用策略**：provider `rank` 为 `600`；项目技能（`100/200`）与用户个人技能（`400/500`）优先覆盖同名条目；技能允许自然语言自动触发与用户显式调用（`modelInvocable: true`、`userInvocable: true`）。
- **准入失败即拒绝（fail-closed）**：若 `upstream/`、`SKILL.md` 或 `VERSION` 缺失、根目录或 `SKILL.md` 是符号链接、frontmatter 缺少合法的 `name`/`description`，provider 抛出 `PptReportSnapshotError` 并拒绝注册。

## 目录结构

- `src/snapshot.mjs`：最小 frontmatter 解析、版本读取与单技能加载；不校验或改写上游目录布局。
- `src/provider.mjs`：`ppt-report` provider 构造、`resourceBase` 映射与 DSH 适配提示；技能名与版本取自注入快照。
- `src/index.mjs`：Cordis Host 装配入口（`inject: ['skills']`，同 Context 幂等注册与 `ctx.effect` 回收）。
- `docs/DETAIL.zh.md` / `docs/DETAIL.md`：面向终端用户的中英文插件详情页。
- 构建产物内另含 `upstream/`（注入的维护分支技能）与 `source.json`（精简的 Release Asset 溯源）；两者不在源码中。

## 验证与未验项

- 本地可运行 `node --test packages/forge-plugin-ppt-report/test/*.test.mjs` 与 `node --test tests/ppt-report-upstream.test.mjs`。隔离 DSH Host 测试须显式设置 `DSH_HOST_PROBE_REQUIRED=1`：`DSH_HOST_PROBE_REQUIRED=1 node --test tests/forge-ppt-report-host.test.mjs`（使用与 `.dsh-version` 一致的 DSH 可执行；未设置时声明性跳过）。
- 专用私有仓库中的真实 Release Asset 下载、真实 `v*` tag 构建、四端目标机安装/升级与停用恢复待发布环境验证，见[设计文档实现与验证记录](../../docs/design/plugins/forge-ppt-report.md#实现与验证记录)。
