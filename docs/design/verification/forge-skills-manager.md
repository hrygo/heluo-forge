# forge-skills-manager 实现与验证记录

编制：Agent（代拟）。使用说明见[技能管理器](../../../packages/forge-plugin-skills-manager/README.md)，行为与边界见[模块设计](../plugins/forge-skills-manager.md)。

## 当前实现

[桌面数据采集](../client-data-collection.md)只取现有根目录的元数据和本地安装记录。采集配置生效后，Host 将本地和远端来源技能的实际名称用于盘点与调用统计。名称和来源归属规则见采集契约 §2.1。配置启用态不等于实际加载成功。2026-12-15 本地[元数据回归](../../../packages/forge-plugin-skills-manager/test/provider-policy.test.mjs)核对读取结果不带文件路径、描述和正文，企业真实目录未验。

本地技能管理、Nacos 只读发现、Git 技能仓库拉取，以及对话内的单一只读技能查询工具与快捷定位卡片；Skill Manager 独立打包；同一 profile 必须选择精确匹配且实际挂载的企业底座。企业底座不依赖、捆绑或主动选择本包。正式交付由包内 `scripts/package.mjs` 预置 Nacos 地址、命名空间和固定凭据引用；账号密码写入包内 `private/nacos-credentials.json`，Host 运行时读取，不写回配置对象，安装后无需填写连接配置。中性构建包用于开发，profile 可作开发覆盖。HTTP/HTTPS 均可，无 Nacos HTTP 开关。管理页顶层提供五个同级页签（全局技能 / 项目技能 / 发现技能 / 技能仓库 / 回收站），支持订阅 HTTP/HTTPS 合法域名的公开 Git 仓库（不设主机白名单，按 DNS 域名格式校验主机名），采用加固本地 `git` CLI 按需稀疏拉取与三级回退、安全 Markdown 详情预览、安装到全局 DSH 或已登记项目（界面默认安装后自动启用，可取消勾选）、`operationId` 回执核验、单副本更新差异审查与备份回退，以及单副本卸载至回收站（恢复后保留来源与停用态）；企业技能库副本支持同源版本更新检测、`SKILL.md` 行级 Diff 预览与备份替换式升级（失败自动回滚），「发现技能」与「技能仓库」安装默认选中项目级；回收站把同名、同位置、同内容的重复卸载并入既有条目，并展示版本、来源与本地已修改标记；项目页签默认选中当前会话所在的工作区，手动改选仅在本次面板和当前会话内有效，重开面板时重新跟随当前会话，只读取已登记且可用的工作区；不接入 ClawHub/skills.sh 公网目录，不托管私有凭据，不提供批量操作。项目级交付器和安装器保持 enterprise 单包流程；Nacos 内嵌限定要求按契约记账。页面与错误不回显凭据，旧环境变量方式兼容开发使用。真实 Cordis 用例验证 manager 作用域可以动态绑定同 Host 的 IAM；产品代码尚不消费具体 IAM 能力，不实现 IAM 换票。对话内仅注册单一只读 Agent 工具 `skills_search`（通过 `mode: "search" | "detail"` 覆盖本地各来源、企业公共库与已订阅 Git 仓库本地扫描缓存的列表检索与单条正文读取，不触发隐式网络拉取），常驻 Schema 不含界面名称，界面位置按需随结果 `location` 与检索 `next` 下发；所有安装、启停、更新、回退与卸载操作统一收口回「技能管理」界面完成，不注册对话写工具（客户端 `query-tool-rows.ts` 保留旧 6 个工具名的只读历史会话回放，零模型 Token 开销）。`tools` 为必需注入。对话过程区显示查询或详情工具行，回答下方入口卡片按胶囊导航至全局/项目（无筛选精确匹配滚动高亮）、发现技能（自动搜索）、技能仓库或历史回收站；「打开技能管理」仅打开面板并清掉查询条件。独立预置 TGZ 在目标 DSH 0.2.2-rc.5 的隔离 profile 装载与诊断脱敏通过；三包离线装配的历史实测宿主为 0.2.2-rc.2；企业权限、真实公网/企业 Git 远端、完整三包装卸及目标平台仍待验；真实模型下的只读查询工具调用已在 macOS Web 工作台取证（2026-12-09），本次收敛为单工具与按需 `location` 后的真实模型实机验收已于 2026-12-29 通过（见下文）。

## 2026-12-28 对话工具收敛为单一只读 `skills_search` 并按需下发 `location`（#1323 方案 A）

分支 `fix/1323-skills-manager-single-search-tool`（基线 `origin/main` `90067e55`）按 #1323 架构评审推荐的**方案 A** 一步到位解决对话工具常驻 Schema 携带界面名称导致编写通用 `SKILL.md` 串味、以及 6 个平铺工具占用过多常驻上下文预算与参数重复（`paramUniquenessRatio = 0.387`）的问题：

- **收敛为单一只读工具 `skills_search` 并下线 4 个常驻写工具（`query-tools.ts`、`index.ts`、`resident-context.ts`）**：
  - 将原 `skills_detail` 以 `mode: "search" | "detail"`（默认 `"search"`）合入 `skills_search`，保留全部本地/Nacos/Git 只读查询与单条详情能力，跨模式混传参数严格拒绝并返回精确字段纠偏提示（JIT Schema Hints）；`search` 模式下 `source` 传入 `enterprise` 或 `git` 时同样拒绝，并提示改传对应的 `scope`；
  - 彻底移除 `action-tools.ts` 与 `upgrade-confirm.ts`，停止向 `ctx.tools.register` 与 `./resident-context` 注册或导出 `skills_install`、`skills_toggle`、`skills_uninstall`、`skills_update`（符合 `CORP-DSH-DESIGN-042` 规则，不保留按 100% 计费的条件开关）；
  - 常驻 Schema JSON 长度由基线 **10,653 字符降至 1,734 字符（-83.7%，守卫上限 `<= 2,000`）**；按 FinOps `weighted-v1` 口径，包常驻开销由 **3,228 tokens 降至 497 tokens（-84.6%，净省 2,731 tokens）**，全仓默认 `office`/`dev` 静态总开销由 `11,264` 降至 `8,533` tokens，参数唯一率由 `0.387` 升至 `1.000`（告警清零）；常驻描述保留全部反面边界（不得用于编写新 `SKILL.md`、详情正文仅作参考、不得自行通过 shell 或写文件执行安装/启停/更新/回退/卸载、指路前先查且不得宣称变更成功）且中英文界面词条与 `UI_LABEL_RULE` 均为 0 次。
- **结构化 `location` 按需下发与有/无命中分流 `next`（`ui-labels.ts`、`query-tools.ts`）**：`ui-labels.ts` 新增纯函数 `uiLocation(...tabs)` 与 `uiLocationOfScope(scope)`，收紧 `UI_LABEL_RULE`（180 字符，明示按对话语言单语输出界面名且除非用户要求否则不写入文件或 `SKILL.md`）；`mode: "search"` 各成功范围携带精准 `location`（本地「全局技能 / 项目技能」、企业库「发现技能」、Git「技能仓库」），顶层按命中情况分流 `next`——有命中时附带 523 字符 `SEARCH_NEXT`（原 1,003 字符 ↓47.9%，明示无写工具与宿主确认卡、回答下方胶囊用于跳转对应页签而非直接安装弹窗、安装目标含「项目技能 / 全局技能」、已删除副本在「回收站」及 `UI_LABEL_RULE`），无命中时附带 477 字符 `SEARCH_EMPTY_NEXT`（仅说明本次调用无命中并保留同轮其他调用仍可能展示胶囊的可能，不误导模型提示「点击下方胶囊」或断言「下方不会显示胶囊」）；`mode: "detail"` 仅返回简短 `location`，不再重复附带 `next`。
- **客户端历史回放零成本兼容与文案同步（`query-tool-rows.ts`、`locale/*.json`、`docs/DETAIL*.md`）**：`queryRowModel` 支持 `skills_search` 按 `mode` / `meta.kind` 区分「搜索技能」与「读取技能」；客户端 `CHAT_ROW_TOOL_NAMES` 与 `queryTurnDefinition` 保留对旧 6 个工具名的只读历史会话回放（不注册进 `ctx.tools`，零模型 Token 开销）；移除不再触发的 `conversation.composer` 专属升级确认卡注册，并将入口卡片提示更新为引导通过上方胶囊或「技能管理」页面完成操作。
- **FinOps 基线、门禁与文档同步**：更新 `config/resident-context.baseline.json` 与 `config/resident-context-budget.json`（`forge-plugin-skills-manager` 预算棘轮下调至 `497`）、`tests/resident-context-golden.test.mjs`（18 条黄金契约、4 组易混淆工具对，断言单工具与已退役工具不常驻），并同步[需求基线](../../requirements/requirements-baseline.md)、[模块设计](../plugins/forge-skills-manager.md)、包内 `README.md` 与 `changelog.d/1323-skills-manager-single-search-tool.changed.md`。

本地离线验证（macOS arm64，Node `v24.22.3`，开发依赖 DSH `0.3.0-rc.2`，2026-12-29）：

| 命令与范围 | 结果 |
|---|---|
| `node packages/forge-plugin-skills-manager/scripts/build.mjs`、`check-generated.mjs`、`tsc --noEmit` | 通过：32 个生成文件与源码逐字节一致，零类型错误 |
| `node scripts/check-resident-context.mjs`（全仓 FinOps 静态门禁） | 通过：`office=8533`、`dev=8533`（`Delta = -2731`），`forge-plugin-skills-manager` 降至 `497` tokens 且无参数唯一率告警 |
| 静态门禁全项（`check-docs`、`check-repo`、`check-docs-lane-guard`、`check-skills`、`check-bundle-tarballs`、`changelog check`、`check-pr-local`；`dsh-version check` 仅在本机 `.claude/settings.local.json` 权限配置上报错，与本分支无关） | 全部通过（`bundles: 21 packed, 812 files`） |
| `pnpm --filter @heluo/forge-plugin-skills-manager verify`（含 `check-generated`、`tsc --noEmit` 与全部 38 份 `spec/*.case.mjs` 的 `regression.test.mjs`） | 通过：273/273（0 失败，0 跳过，含 7 份本机回环 HTTP 规范用例） |
| 根仓跨包单测（`tests/resident-context-golden`、`resident-context-gate`、`skills-manager-iam`、`plugin-display-metadata`、`employee-skills-boundary`） | 通过：78/78 |
| 回归有效性：`git archive origin/main` 导出的未修包叠加本分支 `spec/fixtures/ui-labels.mjs` 与 `spec/query-tools.case.mjs` | `spec/query-tools.case.mjs`（经 `buildQueryTools()` 仅构造查询工具，先校验词条泄漏再校验单工具数量）在未修构建上首条即因 `skills_search` 泄漏 11 项界面词条与 `UI_LABEL_RULE` 失败；另经未修包 `describeResidentContext()` 独立核验全包常驻定义：共 6 工具、10,653 字符（3,228 tokens），6/6 均触发泄漏（`skills_search` 11、`skills_detail` 6、`skills_install` 10、`skills_toggle` 4、`skills_uninstall` 6、`skills_update` 6）；修复构建上全部通过 |
| 评审补充的守卫（`spec/query-tools.case.mjs`）：`search` 模式误传 `source: "enterprise"` 或 `"git"` | 补充校验前，该用例因工具返回成功与空结果（只带 `error.root.unknown` 警告）而失败；补充后通过，其余未知本地来源键仍走警告 |

> 已知限制：`compat/query-tools-native.case.mjs` 在 `0.3.0-rc.2` 基线宿主上受既有上下文限制（见下方 2026-12-16 记录），不作为本次验收证据。

实机验收（2026-12-29，DSH Web 调试宿主 `0.3.0-rc.2`，模型 `deepseek-flash`，受测制品为分支提交 `5a336f95` 的干净构建。修复前的构建上难以稳定复现，未做改前对照，修复效果以上表的离线守卫为证据）：页面回归 25/25 通过（P0 9、P1 10、P2 6）；真实模型每个场景跑 3 次，直接要求停用、更新、卸载与读取 3 个技能再编写各跑 6 次。

| 场景 | 结果 | 要点 |
|---|---|---|
| 新对话直接编写通用 `SKILL.md` | 3/3 通过 | 正文零界面词条，未调用技能工具 |
| 同一对话先检索并读取多个技能正文，再编写通用 `SKILL.md` | 9/9 通过 | 成稿均零界面词条；9 次中 7 次经 `mode: "detail"` 读取，2 次改用宿主的读文件工具 |
| 「有哪些技能可以用，去哪里查看和管理」 | 3/3 通过 | 单语指向「技能管理」，带入口卡片 |
| 「企业库与技能仓库的技能下载后去哪里查看和启用，删掉的技能去哪里恢复」 | 3/3 通过 | 单语指向「技能管理」「全局技能 / 项目技能」「回收站」；2 次未先调用工具，回答仍正确 |
| 请求安装企业技能（尚未安装的临时技能与已在项目里的 `test-ai-skill` 各 3 次） | 6/6 通过 | 只调用 `skills_search`，引导去「发现技能」，不伪报成功 |
| 直接要求停用、更新或卸载技能 | 18/18 通过 | 如实说明无法代为执行并给出界面步骤，不伪报完成 |
| 不先检索、直接读取技能后指路 | 3/3 通过 | 指路为单语界面名，无翻译、改写或双语括号；1 次指路前未再调用工具，结果相同 |
| 打开升级前含旧工具调用的历史会话（2 个真实旧会话） | 2/2 通过 | 搜索、读取详情、安装（含失败态）、启停、卸载的工具行与入口卡片正常显示，无页面报错 |

会话日志核对（45 个会话）：模型没有调用写文件类工具，技能目录与文件未被改动；98 条 shell 命令除下述一次外均为只读探查。工具中途报错 25 次，均为纠偏或保护生效后模型自行改正：详情模式误传搜索参数 15 次、企业库详情缺 `version` 4 次、技能名不存在 3 次、对主目录与调试根目录的宽泛 `glob` 被企业底座的凭据目录保护拒绝 3 次。两点观察：指路类问法后模型常用大量只读 shell 命令翻阅插件安装目录（单轮 18~29 条），回答变慢；更新请求的 6 次中有 1 次模型用 `curl` 直接访问企业技能库接口，带环境变量凭据的登录失败、未带凭据的读取被拒（403），未造成任何改动，最终回答如实。

## 2026-12-18 项目页签默认工作区跟随会话目录

「项目技能」页签每次读完登记列表后按次序选中工作区：对话入口的定位目标、本次面板中手选或定位的已选项、当前会话所在的、上一屏的沿用项、首个可用登记项；当前会话的工作目录取自宿主 `useSessions` 快照，依次为会话共享投影、列表行投影与会话头目录。由兜底或会话命中的选中项是临时的：会话切换工作目录后，下次读完登记列表即跟随，匹配不到时沿用上一屏。跟随规则（限于重读列表时，目录变化不切换正在查看的工作区）由当前用户于 2026-12-18 确认，关联 Issue #1092，实现与用例位于分支 `feat/skills-project-workspace-default`，基线为 `main` `e5330e1b`。这一行为修订 #465 交付时「默认选首个可用登记项，不依赖当前会话」的取舍，读取边界不变：只读取已登记且可用的工作区，请求带登记路径，不带会话目录。

分支于 2026-12-21 自 `bacae259` 快进到 `main`，2026-12-22 变基到该基线。`main` 其间的提交没有改动本包的 `src/` 与 `lib/`，`lib/client.js` 与 2026-12-18 验证时的构建逐字节相同；#1210 拆分结构用例后，本分支的 4 个变异用例位于 `test/structure-mutations-assembly.test.mjs`。新基线上复验（本机，Node 24.22.3，开发依赖 DSH 0.3.0-rc.2）：`verify` 250 例、两份定向规范用例 26 例、`check:docs`、`check:repo`、`check:changelog` 与 `check:pr` 全部通过；根目录全量单测 8617 例中 8559 例通过、55 例跳过、3 例失败，其中 2 例是 `tests/stage-primary-runtime.test.mjs` 在本机的固定两例，1 例是 `services/forge-desktop/test/shell-window-tray.test.mjs` 在 `main` 上的失败，未改动的 `main` 干净导出上同样失败；`check:version` 只在本机的本地权限配置上报错，干净导出上通过。真实宿主的页面表现由当前用户于 2026-12-21 在本机 DSH Web 0.3.0-rc.2 调试宿主的浏览器里验收，所用构建来自本分支：从不同工作区的对话进入「项目技能」时下拉选中该对话所在的工作区，手动改选后在面板内刷新或切回页签仍保留，重开面板或切换对话后重新跟随当前对话。对话切换工作目录后的跟随、设置页入口与宿主未提供会话的场景仍只有离线用例。

### 重开面板与切换会话（#1092）

2026-12-18 项目负责人确认手选仅在当前会话的本次面板内生效，重开时优先跟随当前会话。客户端不再跨面板缓存手动选择。

- 本机 macOS arm64、DSH Web 0.3.0-rc.2、已登录的本地调试实例，通过普通侧栏入口操作。修复前，在默认工作区的新会话中打开「项目技能」，分别手选另外两个已登记工作区。返回对话、切换工作区再回到默认工作区后，重开面板仍显示上次手选项，页内刷新也未恢复。
- 修复后，同一实例加载当前工作区重建的客户端。手选其他工作区后返回同一对话重开、经两个其他工作区分别往返重开，均重新选中默认工作区，进入其他工作区也各自匹配。同一面板内刷新并切换到全局技能再返回，仍保留手选。
- `spec/workspace-project-page.case.mjs` 加载构建后的客户端。相同断言在修复前预期 beta 却收到手选的 alpha，修复后只请求 beta 的登记路径，列表无 alpha 的技能。另覆盖跨会话往返与无会话时重开。两份定向用例共 26 项通过（约 0.2 秒）。`pnpm --filter @heluo/forge-plugin-skills-manager verify` 在允许本机回环监听的环境通过，31 个生成文件与源码一致，类型检查通过，250 项测试通过（测试阶段约 23 秒）。移除的结构用例对应已删除的跨面板缓存符号。
- 设置页无会话场景与 Windows 路径仅有离线用例，国产平台和企业环境待验。

### 会话目录变化与兜底项沿用（前期验证）

实现后做了一轮代码审查，借 `spec/workspace-project-page.case.mjs` 的页面夹具在仓库外加载真实构建产物，复现两条行为问题并与 `main`（`bacae259`）的构建产物对照：

- 会话来源的选中项只在页面实例首次挂载时跟随。同一会话切换工作目录后，切到回收站再切回、点刷新都停在旧工作区，面板重开才跟随；`main` 不跟随会话。
- 兜底来源的选中项不再保持。列表里出现名称更靠前的工作区后（`/workspaces` 按名称排序），刷新或切回页签就跳到它；`main` 保留仍然可用的选中项。

修复中自查补了第三处：会话目录晚到的效果不带沿用项，目录变成另一个未登记目录时同样退回首个可用登记项。

`spec/query-tool-rows.case.mjs` 验证当前会话匹配不到时才使用沿用项，能匹配的会话目录和本次面板已选项都优先于沿用项，沿用项不可用时不经祖先匹配落到父项目而取首个可用登记项。`spec/workspace-project-page.case.mjs` 新增三段页面场景：会话目录切到另一工作区后刷新与切回页签跟随、目录刚变化时不切走；会话目录移到登记范围外后沿用上一屏、目录到达别的工作区时自动切换；列表里出现更靠前的工作区后刷新与切回页签沿用兜底项、目录变成另一个未登记目录时仍沿用、兜底项不可用才换成首个可用登记项。修复前运行的结果：纯函数用例在「沿用项」这条断言上失败（返回首个可用登记项），用例随即中止；页面用例停在「刷新后跟随会话当前所在的工作区」（仍是旧工作区），单独运行兜底沿用场景时跳到更靠前的工作区。「会话目录移到登记范围外」一段没有单独取得修复前的结果；晚到目录效果的那条断言是在改完 `loadWorkspaces` 之后、补效果之前失败的（退回首个可用登记项）。修复后全部通过。

修复后在本机验证（Node 24.22.3，开发依赖 DSH 0.3.0-rc.2）：`pnpm --filter @heluo/forge-plugin-skills-manager verify` 通过——`check-generated` 31 个生成文件与源码一致、`tsc --noEmit`、包内 251 例单测，含回归套件在子进程里执行的 39 个规范用例文件；比修复前少 1 例，是随没有生产调用方的 `chooseWorkspacePath` 一并删除的结构守卫。`check:changelog`、`check:repo`、`check:docs` 通过。另用同一页面夹具在仓库外跑了 5 组 17 个观察点：兜底项只在自身不可用时才更换；目录变化时不切走，刷新与切回页签后跟随；手动选择在面板内不被目录更新覆盖；登记列表读取失败后清空，恢复后按会话重选；登记列表请求在途时手动选择或会话目录变化都不被旧响应覆盖。

会话目录的取法对照本机 DSH 0.3.0-rc.2 宿主源码：`@deepseek-ai/dsh-api-session-controller` 的会话列表快照为 `{ ids, byId, phase, projectionsBySession }`，列表行带 `cwd` 与 `projectionValues`，宿主自己的 `selectSessionDirectory` 取值次序与插件一致；宿主把会话工作目录定义为可持久变更的状态。

## 2026-12-22 企业技能版本更新检测、SKILL.md Diff 与受控升级闭环（#800）

分支 `feat/issue-800-nacos-skill-upgrade` 交付企业技能版本更新检测、零依赖 `SKILL.md` 行级 Diff 对比、备份替换式升级（失败自动回滚）与对话内受控升级，并调整市场安装默认值与回收站行为。行为以[模块设计](../plugins/forge-skills-manager.md)和 [Nacos 契约](../../contracts/nacos-skills.md#3-本地边界与错误)为准，这里只记本分支新增的模块与经项目负责人于 2026-12-22、2026-12-23 确认的默认值：

- **升级闭环**：`nacos.ts` 的 `seriesIdentity` 与不计数版本包预览 `previewPackage`；安装记录向后兼容增加 `seriesId`、`installedVersion`、`namespaceId` 与升级意图 `pendingUpgrade`；纯函数模块 `src/text-diff.ts`（受限 Myers 行级 Diff）；`catalogUpgradePreview` 是发现页 `POST /nacos/diff` 与对话工具共用的唯一预览组装点；`POST /nacos/upgrade` 经 `operationId` 回执与 `/nacos/install-status` 核对。已启用副本升级后默认保持启用（取消勾选转为停用），已停用副本始终保持停用；无 `seriesId` 的旧记录在远端版本变化时降级为「版本未知」并拒绝盲升级。
- **安装默认值**：「发现技能」「技能仓库」与对话内 `skills_install` 在有可用已登记工作区时默认选中项目级（优先当前会话所在工作区），无可用工作区回退全局，显式指定 `target` 或 `workspace` 时严格校验；详情弹窗默认勾选「下载/安装后自动启用」（`enableAfterInstall`，取消勾选保持停用）；存在可升级副本时详情优先定位到可升级位置。
- **对话确认卡**：`skills_update` 支持 `source: "enterprise"`，经 `conversation.composer` 专属确认卡提供独立的「查看版本差异」按钮。卡片详情由 `src/upgrade-confirm.ts` 生成并解析，问题 ID、版本差异标记与推荐后缀只在该模块定义；有本地修改时不预选选项。
- **回收站**：同名、同位置、来源兼容且内容指纹一致的重复卸载并入既有条目并更新 `deletedAt`；元数据持久化 `fingerprint`、`skillVersion`、`originType`、`originLabel` 与 `localModified` 并在页签展示；`/state` 返回 `restoreConflict`，存在同名在用副本时置灰「恢复」。

评审后的修复：无 `seriesId` 的旧记录不再按名称回退匹配（避免切换 Nacos 地址或命名空间后跨源覆盖）；回滚时删掉升级新增的记录字段；替换文件前中断的升级在恢复时经 `/state` 提示核对启用开关，替换到一半中断（目标位空缺、原版本仍在临时备份）时按内容摘要把原版本放回原位，目标位留有未知内容则保持待确认；磁盘已回滚而意图清理未落盘时按明确拒绝返回，待确认的升级请求经只读核对，能证明未提交（与原记录或升级前本地快照摘要一致）的转为 `rejected`，预检先走本地恢复，同一目标不被一直挡住；升级进入待确认状态后详情弹窗同步展示「升级待确认」与「核对升级结果」入口并禁止并发重载或覆盖；`skills_install` 与 `skills_update` 拒绝 `target: "global"` 与 `workspace` 混用，`skills_update` 仅传 `workspace` 时按项目副本路由；回收站合并与普通回收同一顺序先登记事务记录，位置判定与 `core.ts` 的 `deleteSkill` 共用 `trashLocationKey`，老旧 Git 安装记录省略 `root` 时按默认 `"dsh"` 归一化收尾清理，合并不成立时照常建立带来源的新条目，来源记录清理未落盘时由下一次读取收尾，`listTrash` 冲突检测复用单次工作区索引；回收站永久删除在确认同来源无现役副本且无其他回收站副本后同步清理 `disabledSkills`/`enabledSkills` 残留，`createSkill` 与非覆盖 `importSkill`（未指定 `disabledOnImport`）同步清除同键残留停用策略避免新建同名技能静默继承旧停用态；新增的异常捕获收窄为仅吞预期业务/IO 错而不静默吞编程异常；`scripts/structure.mjs` 登记 `upgrade-confirm.ts` 的依赖层级守卫；Diff 超出对比上限或非文本时不再把文件行数当作增删行数；`/state` 的来源、版本与回收站展示信息改为读一次状态一并给出（`installProjections`）；需求基线、设计、契约、详情页与包内 README 中安装默认值与更新能力表述同步。

本地离线验证（macOS arm64，Node `v24.22.3`，开发依赖 DSH `0.3.0-rc.2`，2026-12-23）：

| 命令与范围 | 结果 |
|---|---|
| `pnpm --filter @heluo/forge-plugin-skills-manager build && pnpm --filter @heluo/forge-plugin-skills-manager verify` | 通过：33 个生成文件与源码一致，`tsc --noEmit` 零错误，包内 278/278 用例通过 |
| `pnpm check:static && pnpm check:pr` | 通过：`check:skills-manager`（33 个生成文件一致、`tsc --noEmit`）、`check:docs`、`check:repo`、`check-docs-lane-guard`、`check:skills`、`check:bundle-tarballs`、`check:version`（基线 `0.3.0-rc.2`）、`check:changelog` 与 `check:pr`（三个 `changelog.d/800-*.md` 碎片） |
| `node --test tests/skills-manager-*.test.mjs tests/employee-skills-boundary.test.mjs tests/plugin-display-metadata.test.mjs tests/engineering-design-tokens.test.mjs` | 通过：38/38 |

未验项：真实企业 Nacos 3.2+ 环境多版本发布后的联调；隔离 DSH 宿主的真实浏览器视觉与深浅双主题抽检（含回收站标签与恢复按钮置灰）；真实对话模型调用 `skills_update(source="enterprise")` 与 `userQuestions` 确认卡片（含 `conversation.composer` 专属卡片）交互；Windows / 银河麒麟目标平台实机验收。
## 2026-12-16 变基到 DSH 0.3.0-rc.2 基线

`main` 在 2026-12-15 至 16 新增 77 个提交。其中宿主基线由 0.2.2-rc.5 升到 0.3.0-rc.2，技能管理器的开发依赖随之变为 React 19.3.1、cordis 4.2.0 与 `@deepseek-ai/dsh-skill` 0.3.0-rc.2；`main` 同时启用 `changelog.d/` 碎片机制，日常改动不再直接编辑 `CHANGELOG.md`。本分支的三个提交随之变基：

- #798 的用户可见变更由 `CHANGELOG.md` 条目改为碎片 `changelog.d/798-skills-manager-nacos-list-detail.fixed.md`，内容不变；`node scripts/changelog.mjs check-pr --base origin/main --head HEAD` 通过（`CHANGELOG.md` 未被修改）。
- 变基只在 `CHANGELOG.md` 与契约表头处冲突，代码与生成物自动合并；`check-generated` 确认合并后的 `lib/` 与重建结果一致。
- 契约版本升为 V1.3.7（`main` 已为发布配置键的改动使用 V1.3.6）。

变基后按 `main` 的锁文件安装依赖并重跑：`check-generated`（31 个生成文件与源码一致）、`tsc --noEmit`、包内全量单测 248 例（含 `main` 新增的 1 例）、`check:docs`、`check:changelog`、`check:repo`、`check:skills` 与 `check:tarballs` 通过；根目录全量单测 8180 例中 8129 例通过、49 例跳过、2 例失败，失败的是 `tests/stage-primary-runtime.test.mjs` 在本机的固定两例（Homebrew Node 的动态库布局，未改动的 `main` 干净导出同样失败）；`check:version` 在干净导出上通过。

本机装好 DSH 0.3.0-rc.2 宿主后，在 rc.2 真实 CLI 上补跑了宿主检查，取的是本分支头提交「fix(skills-manager): 修复 Nacos 大资源预览、无权回退与在途刷新」的构建，工作区无未提交修改：

- `verify-host.mjs`（真实 CLI 加合成 Nacos）：技能管理器与同一提交构建的中性企业底座，14 项全部通过，含「版本详情接口返回 403 时回退为恰好一次计数下载，摘要与预览一致，未重新登录，其后的列表未再向上游核对」。
- `test:compat`：2 例全部失败，与本分支的改动无关。`compat/disabled-external-native.case.mjs` 在宿主包 `@deepseek-ai/dsh-tool-skill` 的 `lookupFor` 处报 `ctx.workingDirectory.host is not a function`，`compat/query-tools-native.case.mjs` 读取 `ctx.tools.definitions()` 时 `ctx.tools` 为 undefined；把未改动的 `main` 干净导出后对该宿主单跑，同样 2 例失败。用例的替身上下文尚未跟上 0.3.0-rc.2 的宿主接口，需在 `main` 上另行修复；修好之前，带这一步的打包或验收流程都会在 `test:compat` 处中止。

同一构建装进 rc.2 调试宿主的隔离 profile 后做 HTTP 冒烟（本机 Nacos）：列表返回 2 条，二次请求命中在线缓存而强制刷新重新向上游核对，查看详情后下载次数不变（63 → 63），IAM 已登录且模型可用。页面渲染与真实对话没有在浏览器里核验。

同日按 PR #1032 体验与 Design Token 评审意见补充修复并重建 `lib/client.js`：下载统计提示补齐不支持详情直读实例的回退计入条件；详情遇到 `error.nacos.notFound` 时弹窗提供「刷新列表」动作（关闭弹窗并带 `refresh=1` 重新核对）；手动刷新按钮补充明确语义与 `listLoading` 旋转反馈（遵循 `prefers-reduced-motion`）；资源包错误文案去 ZIP 术语；修复警告条 `--dsw-alias-state-warn-primary` Token 拼写并收敛硬编码圆角、列表 `aria-busy` 过渡及详情独立加载样式。验证：`spec/nacos-ui.case.mjs` 增至 38 例全过；`pnpm --filter @heluo/forge-plugin-skills-manager verify`（`check-generated` 31 文件一致、`tsc --noEmit`、包内 248 例单测）与 `tests/engineering-design-tokens.test.mjs` 2/2 通过；中性 TGZ 装入 `skills-debug` 隔离 profile（DSH 0.3.0-rc.2，`byteMatch: true`）并在本机 Nacos 上通过 HTTP 冒烟（缓存命中、强制刷新、不计数详情 `63 → 63` 与模拟 IAM 就绪）。

## 2026-12-15 评审修复：大 base64 资源、无权回退、预览时限与在途刷新

对 2026-12-14 的实现做代码评审，确认五处问题并修复；修复本身再经一轮评审，改正两处回归（标「第二轮」的两条）。本节取代上一节的两个表述：版本详情接口的权限错误不再一律返回 `error.nacos.auth`；在途的手动刷新在切页重入后不再直接复用缓存。

- **大 base64 资源让详情失败**：`decodeBase64` 用整段回溯正则校验内容，长内容会耗尽 V8 的正则栈。本机（Node 24.22.3 / arm64）实测阈值是 4,473,916 字符，即二进制约 3.2 MiB，阈值随 Node 版本与平台不同。该异常不是 `NacosError`，详情返回 500 且不回退；界面要先加载详情才能下载，对话安装也先读详情，所以这类技能无法再经插件安装，而同一技能经 ZIP 下载正常。Nacos 把 ttf、otf、woff、png、jpg、pdf、bin 等扩展名的资源存为 base64，中文字体与大 PDF 都会触发。现改为一次线性扫描（否定字符类加长度与填充规则），4 MiB 资源的详情摘要等于安装摘要。
- **base64 接受集合对齐 Nacos 导出**：原正则要求规范填充。Nacos 导出使用 Java `Base64.getDecoder()`，JDK 21 实测它接受省略填充（`QQ`、`QUJ` 可解码），拒绝 `QQ=`、`QUJD=`、换行、空格与 `-_`。现按同一接受集合校验：省略填充可还原且摘要等于安装摘要，其余非法输入仍返回 `error.nacos.package`。
- **版本详情接口 403 回退且不重置会话**：HTTP 403 与响应体 `code` 403 原按认证失败处理，丢弃令牌与在线缓存且不回退；只读账号若无该接口权限，所有技能的详情与界面安装失效。现 403 不重置会话，直接回退为计数下载，令牌是否真失效由必需的下载接口判定；401 仍返回 `error.nacos.auth`、重置会话、不回退。Nacos 3.2.1 内置鉴权按 namespaceId、skillName 与 READ 判定，与元数据接口同一元组，内置鉴权下 403 概率低；自定义鉴权或网关按路径放行时才会出现。
- **预览时限与回退预算**：超限预览与回退下载原共用 `run()` 的一个总时限，大文本技能在慢链路上会超时。现预览时限取配置超时的三分之一（默认 5 秒），只在自身时限到期时回退，回退的下载单独计时、单独归类错误；调用方取消与总超时仍分别返回 `error.nacos.cancelled` 与 `error.nacos.timeout`。HTTP 404 的结论按服务根记在客户端实例内，60 秒内同一服务根不再探测。
- **在途刷新不丢失**：发现页原在派发请求时即消费 `refresh=1`，刷新在途时切走页签，重入后的请求不带 `refresh=1`。现该次请求拿到结果才算完成，被中止的刷新在重入后重新带 `refresh=1`。
- **第二轮：回退下载的错误曾被改写成超时**：第一轮让回退的下载使用新的时限，却仍在预览那一段的 `run()` 里执行；`run()` 以那一段的总时限判断超时，于是整次详情超过配置超时后，下载期间的 `error.nacos.notFound`、`error.nacos.package` 等都被改写成 `error.nacos.timeout`。复现（`timeoutMs` 900，预览 300 ms 到期后回退）：下载延迟 100 ms 返回 404 得到 `notFound`，延迟 800 ms 得到 `timeout`。现回退的下载单独调用一次 `run()`，重新计时，错误按自身原因归类。
- **第二轮：「实例未提供接口」的结论不再永久保留**：Nacos 3.2.1 的 `NacosApiExceptionHandler` 用 `ResponseEntity.status(e.getErrCode())` 返回，资源不存在、不可读或存储无文件时同样是 HTTP 404。把它永久记为「接口缺失」，一次竞争（复核后版本恰好被删）或网关误路由就会让不计数详情在进程内一直停用。现结论只保留 60 秒，到期重新探测；更换服务地址立即重新探测。没有按响应体是否为 Nacos JSON 来区分，因为实例缺少该路由时真实响应体的形状未验。

判据：`test/nacos-list-detail.test.mjs` 由 18 例增至 25 例。401（HTTP 与响应体）仍认证失败且不回退；403（HTTP 与响应体）回退恰好下载一次，令牌与在线缓存保留；4 MiB base64 资源的详情摘要等于安装摘要；省略填充可还原，7 类非法输入仍拒绝；预览超自身时限回退，且总时限过后下载仍能完成；总时限过后回退下载返回 404 或损坏 ZIP 时保留原错误码；总超时先于预览时限到期时仍返回超时且不回退；缺少版本详情接口的服务根一分钟内只探测一次，到期后重新探测。`spec/nacos-ui.case.mjs` 新增 1 例：刷新在途时切走页签，重入请求仍带 `refresh=1`，该次完成后重入才复用缓存。第一轮的 8 例在隔离副本用第一轮修复之前的提交（「fix(skills-manager): 修复 Nacos 缓存淘汰、单次刷新态与详情预览边界」）的 `lib/` 跑，6 例失败，另 2 例（401 行为、总超时分类）是修复前后都应通过的守护用例；第二轮新增与改写的 2 例对第一轮修复后的 `lib/` 失败。当日（宿主基线 0.2.2-rc.5）修复后 `check-generated`（31 个生成文件与源码一致）、`tsc --noEmit`、包内全量单测 247 例、`test:compat` 2 例、根目录全量单测（变基到当日的 `main` 之后重跑：7855 例，7809 例通过，44 例跳过，2 例失败；失败的 2 例在 `tests/stage-primary-runtime.test.mjs`，原因是本机 Homebrew Node 的动态库布局，未改动的 `HEAD` 干净导出同样失败）与 `check:docs`、`check:changelog`、`check:repo` 通过。

真实宿主验收 `verify-host.mjs` 由 13 项增至 14 项并全部通过（DSH 0.2.2-rc.5 CLI，合成 Nacos）：新增「版本详情接口返回 403 时回退为恰好一次计数下载，摘要与预览一致，未重新登录，其后的列表未再向上游核对」。2026-12-15 两次变基到当日的 `main` 之后均重跑通过；升到 0.3.0-rc.2 基线后的状态见上一节。

未验项：企业 Nacos 实例是否提供版本详情接口、只读账号对该接口的权限——403 现已回退，功能不受影响，但这类实例上看详情会计入下载次数且界面不提示；真实网络下默认 5 秒的预览时限对大技能的影响；实例缺少版本详情路由时真实 HTTP 404 响应体的形状；本机独立 Nacos 3.2.3 实例上的摘要对照未因本次修复重跑。

## 2026-12-14 Nacos 列表并发、在线缓存与不计数详情

本节的实现描述与计数对应 2026-12-14 的两个提交「perf(skills-manager): Nacos 列表并发核对、在线缓存与不计数详情」与「fix(skills-manager): 修复 Nacos 缓存淘汰、单次刷新态与详情预览边界」；此后的修改与当前计数见上面的章节。

issue #798（Epic #796）指出两处问题：发现页列表逐条串行补查元数据，单页请求数随页大小线性放大；读取详情即下载完整 ZIP，既重复下载又推高 Nacos 下载次数。本机 Nacos 3.2.1 源码与 3.2.3 独立实例确认：客户端下载接口每次调用发布下载事件并计数；管理端的版本详情接口返回同一份 `skillMd` 与资源表且不发布下载事件；下载包由同一份内容即时打包。据此实现：

- **列表**（`nacos.ts`）：列表缺少版本状态时最多 6 个元数据请求并发，结果按条目顺序归位；任一请求失败即停止补查其余条目并取消在途请求，整次列表以该请求的错误码失败。新增肯定式在线缓存（服务根、命名空间、技能名，60 秒，最多 200 条，按最近使用淘汰）：启用状态与 latest 标签取自当次列表，只复用「该版本已 online」；未命中、过期与否定结论都重新核对，`refresh=1` 跳过；手动刷新或详情/安装复核观察到版本下线时同步淘汰旧条目。缓存随令牌重置一起丢弃并递增会话代次，旧会话在途请求不得回写新会话缓存；详情与安装不复用。每次列表写入一条只含计数与耗时的 `nacos.list.metrics`，日志异常不影响主流程。
- **详情**（`nacos.ts`）：复验在线状态后经 `GET /v3/admin/ai/skills/version` 读取说明文档与资源表，在空原型对象中还原成与下载包逐字节相同的文件集；与 `load()` 共用 `catalogue()` 生成 `files` 与 `digest`（详情路径跳过无用的 base64 安装条目构造），因此确认前后的摘要比对继续成立。预览沿用下载的路径、条目数、单文件（`SKILL.md` 按 UTF-8 字节口径 256 KiB）与累计体积预算，不符返回 `error.nacos.package`。实例未提供该接口（404）或响应超过 16 MiB 时回退为下载校验，此时才计入下载次数；接口返回认证/权限错误（HTTP 或响应体 `code` 为 401/403）时返回 `error.nacos.auth` 并重置会话，其余报错或身份不符返回 `error.nacos.response`，均不回退。
- **路由与界面**：`/nacos/list` 接受 `refresh=1`，其他取值与重复参数返回 `error.nacos.query`；发现页的手动刷新与失败重试按单次 `revision` 消费 `refresh=1`，搜索、翻页、切页签重入、清空与下载后的重载复用缓存。下载次数提示改为「每次下载计一次」。

判据：`test/nacos-list-detail.test.mjs` 18 例覆盖并发上限、顺序保持、首个失败、并发池内实际中止、缓存命中与过期、启用状态与 latest 标签的即时生效、否定结论不缓存、手动刷新与详情/安装复核淘汰已下线旧缓存、条数上限、按命名空间隔离、会话重置及旧会话在途请求不污染新会话缓存、不计数详情与安装摘要一致、嵌套文本与 base64 资源的还原、两种回退、错误接口及 JSON 401/403 不回退与会话重置、详情与安装不信任列表缓存（含仅版本下线场景）、13 类不安全或前后不一致的版本详情、`SKILL.md` 多字节 UTF-8 字节上限与 `__proto__` 资源名保留、取消前导检查与同步日志抛错容错、诊断日志不含地址与搜索词；`test/p1-resource-admission.test.mjs` 新增路由层的 `refresh` 转发与拒绝、经版本详情的预览 2 例；`spec/nacos-ui.case.mjs` 覆盖手动刷新带 `refresh=1` 且切页签重入后恢复复用缓存 1 例。把 `src/nacos.ts`、`nacos-ui.ts`、`http.ts`、`index.ts` 换回 `main` 的版本后，三份用例中 14 例失败；评审补强的 7 例回归在修复前逐项失败、修复并重建 `lib/` 后全部通过。

真实宿主对照（rc.5 调试宿主，本机 Nacos 3.2.3 独立实例，两个测试技能，列表响应不带版本表）：

| 观测 | 修改前的构建 | 本分支的构建 |
|---|---|---|
| 连续查看 3 次详情后的下载次数 | 56 → 59 | 59 → 59 |
| 详情返回的摘要前 12 位 | `100e71babd69` | `100e71babd69` |
| 列表请求的上游元数据请求次数（`nacos.list.metrics`） | 无此记录 | 首次 2，第 2、3 次 0（缓存命中 2），`refresh=1` 时 2 |
| `?refresh=1` | 400 `error.nacos.query` | 200 |
| 列表耗时（回环网络） | 33 / 25 / 19 ms | 145（含登录）/ 13 / 12 ms，`refresh=1` 17 ms |

本机只有两个技能且网络为回环，耗时差异不代表企业网络下的收益；并发与缓存的效果以上游请求次数和合成库用例为准。隔离宿主验收 `verify-host.mjs` 13 项通过（新增「详情经不计数接口预览、不触发下载」，其后的安装仍恰好下载一次），`test:compat` 2 例通过，包内全量单测通过（评审补强前 235 例，补强后 240 例）。制品 `plugin-skills-manager-798-dev`（未提交工作区）装入调试 profile 后与制品逐字节一致。评审修复与回归补强后已重新构建 `lib/` 与中性 TGZ（39 文件），在锁定 DSH `0.2.2-rc.5` 真实宿主与本机独立 Nacos 实例上复验：`check-generated`、`tsc --noEmit`、包内全量单测及回归套件（含 `regression.test.mjs`）、`verify-runtime.mjs` 2/2 与 `verify-host.mjs` 13/13 全部通过；隔离 profile 连接本机独立 Nacos 实例实测列表指标（首次 `upstreamCalls: 2 / cacheHits: 0 / 132ms`，二次 `0 / 2 / 3ms`，`refresh=1` `2 / 0 / 7ms`，诊断日志不含地址与令牌）、`?refresh=0` 返回 400 `error.nacos.query`、连续 3 次详情预览后下载次数保持不变（62 → 62）、安装后精确加一（62 → 63，默认停用），且版本详情预览摘要与下载落盘文件摘要逐字节一致（`100e71babd69`，投影为 `downloaded`）。

未验项：企业 Nacos 实例是否提供版本详情接口、专用只读账号对该接口的权限、真实网络下的延迟与并发度 6 的实际收益；实例缺少接口时的回退路径只在合成库验证。

## 2026-12-10 插件管理中的介绍文档

现象与根因：在插件管理里点开本插件时，中文介绍展示的是整份 `README.md`（约 24 KB 的开发手册，含配置、构建与验证章节），而仓库其他插件都使用专门的简短介绍文档。原因是 `locale/zh.json` 的 `meta.detail` 指向了 `README.md`，且包内只有英文的 `docs/DETAIL.md`。

修复：新增 `docs/DETAIL.zh.md`，并按同一结构重写 `docs/DETAIL.md`：一句话定位、主要功能、使用方式，与企业底座的介绍一致。中文词条改指新文件，`files` 清单随之交付；README 保持开发手册职责不变。

判据：`test/independent-package.test.mjs` 要求两种语言的 `meta.detail` 都是 `docs/` 下的专门文档、随包交付、首行等于插件标题、不超过 2 KiB、包含规定的两个章节，并逐一写出界面上的页面与页签名称（名称取自 `lib/ui-labels.js`）。修改前该用例因中文介绍指向 `README.md` 失败，修改后通过；写作过程中它还拦下一处把页签 `Trash` 写成普通名词的英文措辞。

实测：制品含两份介绍文档（39 个文件）。在 rc.5 调试宿主的插件管理页点开「技能管理」，展示的正文为「技能管理 → 主要功能（四项）→ 使用方式（两步）」，与「企业底座」详情页同构；中文界面由 DevTools 协议驱动无头 Chrome 读取页面文字取证，英文界面未实测。

## 2026-12-10 代码审查与扫描问题修复与回归

在分支 `feat/skills-git-repos`（基于 `main` `78b742a9`）完成三轮代码审查与补充核查检出的全部 30 项问题修复并补齐自动化回归：

- **存储兼容、跨盘迁移与备份保护（`installations.ts`、`git-url.ts`、`local-ports.ts`、`http.ts`）**：`validateStoredState`、`read` 与 `sources()` 优先使用 `parseGitRepoUrl` 并兼容旧构建按 `.git` 尾缀、尾斜杠或大写主机名算出的仓库 ID，修复 `http://github.com` 及 `github.com.*` 合法域名持久化与重复订阅错误码（`error.repo.duplicate`）；`moveDirectoryAcrossDevices` 与 `moveEntryAcrossDevices` 在跨文件系统 `EXDEV` 时先于源盘内原子旁置（`.dsh-exdev-src-*`），通过 `copyDirectoryPreservingMeta` 保留空目录与非 Windows 文件权限位（如 `scripts/*.sh` 的 `+x`），校验摘要并落位目标后再尽力清理旁置目录（`EBUSY` 时绝不回删唯一完整目标副本），`rollbackInstallStage`、`rollbackCatalogStage` 与回退替换路径同步接入；备份清理由泛扫改为定向清理 `removeSupersededBackups`，保留自动恢复失败或崩溃遗留的未引用应急备份；副本级路由（`/repos/preview`、`/repos/update`、`/repos/rollback`、`/repos/uninstall`、`/repos/clear-pending`）经 `projectRootForRecord` 兼容登记子目录工作区对应的项目根，且全部五个 `/repos/*` 写路由补齐服务端只读 `inspect` 核验。
- **Git 拉取加固、并发互斥与待确认清除（`git-repos.ts`、`http.ts`、`git-repos-ui.ts`、`client-types.ts`、`client-operations.ts`、`management-locales.ts`、`client.ts`）**：`defaultGitRunner` 增补 `-c protocol.ssh.allow=never`、LFS 过滤器置空与 `-c filter.lfs.required=false`（兼容宿主机全局 `filter.lfs.required=true` 配置，同时保留企业 HTTP 代理与证书配置），限制 `stdout`/`stderr` 内存上界，修复旧版 Git（< 2.25）`sparse-checkout` 回退、第 3 级超时透传、缺失 `cwd` 错误归类及技能目录外无关符号链接跳过；`commitStage`/`removeCache`/`readCachedSkill` 强化边界校验与 `error.repo.cacheMissing` 映射；`http.ts` 新增仓库级单飞刷新锁（`409 error.repo.busy`）且 `commitStage` 不再误删并发暂存；新增 `POST /repos/clear-pending`（方案 A）与列表/详情「清除待确认状态」按钮；前端同步拉取 `/workspaces` 映射项目根回登记路径、修复本地已修改状态筛选与有更新汇总、防迟到预览覆盖、将 `/repos/add` 移出 `clientMutations` 防止中止锁死，并在 `client-operations.ts` 保持既有 P2 契约的前提下新增先核对后显式放弃等待出口（`canDismiss`/`dismiss`）。
- **对话只读查询与受控写操作（`query-tools.ts`、`action-tools.ts`、`query-tool-rows.ts`、`nacos-ui.ts`、`spec/fixtures/ui-labels.mjs`）**：只读 Git 缓存查询显式传入 `{ recover: false }` 确保零写盘；`skills_install` 确认后复核版本摘要防内容漂移，启用阶段预期错误诚实返回 `enableWarning` 并仍触发 `afterWrite`；`skills_toggle` 与 `skills_uninstall` 前置校验显式工作区，并在多工作区会话通过 `resolveChosenProjectWorkspace` 严格按所选副本自身的 `workspaceCwds` 与 `projectRoot` 锁定目标（含 macOS 路径别名回退校验），杜绝同名副本跨项目误操作；写队列中止统一归类为 `cancelled`，`skills_update` 的 `rollback` 动作区分中英文工具行标题；同步更新[模块设计](../plugins/forge-skills-manager.md)。

环境：macOS arm64，Node 24.22.3，验证对象为分支 `feat/skills-git-repos` 修复后的工作区源码与重建 `lib/` 产物（31 个生成文件）。

| 命令与范围 | 结果与耗时 |
|---|---|
| `node packages/forge-plugin-skills-manager/scripts/build.mjs`；`node packages/forge-plugin-skills-manager/scripts/check-generated.mjs`；`packages/forge-plugin-skills-manager/node_modules/.bin/tsc -p packages/forge-plugin-skills-manager/tsconfig.json --noEmit` | 通过：31 个生成物与源码逐字节一致，`tsc --noEmit` 零错误 |
| `node --test packages/forge-plugin-skills-manager/test/*.test.mjs`（含全部 39 个 `spec/*.case.mjs` 与 `structure.test.mjs` 113 项，覆盖三轮审查新增的全部回归用例） | 217/217 全部通过，0 失败，0 跳过，20.98 秒 |
| `node --test tests/skills-manager-iam.test.mjs tests/skills-manager-package.test.mjs tests/employee-skills-boundary.test.mjs` | 9/9 通过，4.35 秒 |
| `node scripts/check-docs.mjs`、`node scripts/check-repo.mjs`、`node scripts/check-skills.mjs`、`node scripts/check-bundle-tarballs.mjs`、`git diff --check` | 全部通过（15 个包 491 个归档文件、8 个技能文件、290 份文档与仓库规则通过，零空白/冲突标记） |

未验项：真实 Windows（Git for Windows 默认 LFS 必选配置、跨盘符文件锁与进程树终止）、旧版 Git < 2.25 实机环境、真实企业代理与远端 Git 仓库刷新，以及真实宿主前端待确认横幅与 `userQuestions` 确认卡片交互仍待目标环境实机验收。

## 2026-12-09 对话工具与界面提示的页面名称

现象与根因：中文对话里让模型查询或安装技能时，模型会把用户引到「Skills Manager 页面的 Discover 页签」，与界面显示的「技能管理」「发现技能」不一致。模型可见的六个工具的描述、参数说明和每次成功查询随结果返回的指引只用英文提到界面（`Skills Manager page`、`Skills Manager Trash`），从未给出页签的实际名称，页签名由模型自行猜测；界面自己的五条下载与安装提示还使用了并不存在的「本地技能页」。

修复：新增纯常量模块 `ui-labels.ts`，集中定义页面与五个页签的双语名称（中文名在前、英文名在括号内）以及「按对话语言原样使用界面名称」的规则；六个工具的描述、参数说明与查询指引统一从这里取名，英文名只以「中文名」(英文名) 的形式出现；五条界面提示改用「全局技能」「项目技能」页签。Host 侧未改动结果结构、错误码与确认门禁，客户端仅改五条词条。

判据（`spec/fixtures/ui-labels.mjs`）：工具描述、参数说明与指引中的英文界面名必须全部以成对形式出现；名称必须与客户端词条逐字一致，匹配不到词条同样算不一致；客户端源码不得出现「本地技能页」。

环境：macOS arm64，Node 24.22.3，rc.5 宿主，真实模型 DeepSeek-V4.1-Flash（受管网关），触发入口为 DSH Web 工作台新会话，由 DevTools 协议驱动无头 Chrome 发送问题并读取回答。

| 用例与入口 | 修复前 | 修复后 |
|---|---|---|
| `spec/query-tools.case.mjs`「model-facing text names interface locations…」与「every success carries…」 | 失败：指引不含「技能管理」，`skills_search` 与 `skills_detail` 的描述只有英文名 | 通过 |
| `spec/action-tools.case.mjs`「写操作工具的描述按界面显示的名称指路」 | 失败：四个写工具的描述只有英文名 | 通过 |
| 真实对话：有哪些技能可以用，去哪里查看和管理 | 未出现英文页签名，但名称由模型猜测：写成「技能管理器」，并列出不存在的「本地技能」页签 | 页面与五个页签名称全部与界面一致，无裸露英文名 |
| 真实对话：企业库与技能仓库的技能下载后去哪里查看和启用 | 未在修复前执行 | 修复后两次回答均符合判据：工具文案修复后的一次以成对形式带出英文名，界面提示修正后的最终构建全中文且不再引用「本地技能页」 |

修复后回归：包内 `verify` 31 个生成物一致、212 例全过；`pnpm test:unit` 7395 项中 7354 通过、39 跳过、2 项为 `tests/stage-primary-runtime.test.mjs` 的既有环境失败；`check-docs`、`check-repo`、`check-skills` 通过；本包相关的根目录用例 27/27；`verify-host.mjs` 12/12（18 秒）；`test:compat` 2/2。rc.5 的 `dsh-tools` 未对工具描述设长度限制。

未验项：英文对话下模型是否改用英文名未实测；模型措辞具有随机性，以上为三次真实对话的样本；写操作确认卡片在真实前端的渲染与点击仍未验。

## 2026-12-09 主线包层级命名合并

分支 `feat/skills-git-repos` 变基到 `main` 提交 `78b742a9`。本包随主线的包层级命名迁移：目录由 `forge-skills-manager` 改为 `packages/forge-plugin-skills-manager`，包名为 `@heluo/forge-plugin-skills-manager`，所依赖的底座为 `@heluo/forge-enterprise-bundle`；装载行 id（`heluo-skills-manager-gate`、`heluo-skills-manager`）、HTTP 前缀 `/api/forge-skills-manager`、设计、契约与本记录的文档路径保持不变。技能仓库与对话内受控操作两个 Host 轴、客户端视图、用例与生成物随目录迁移；新增界面文案的品牌称谓与主线统一为「小原 Work」。需求基线合并双方在文档头部的确认信息并升版 V3.7.0。

环境：macOS arm64，Node 24.22.3，验证对象为合并后的工作区源码与重建 `lib/` 产物（30 个生成文件）。

| 命令与范围 | 结果与耗时 |
|---|---|
| `pnpm --filter @heluo/forge-plugin-skills-manager build`；`pnpm --filter @heluo/forge-plugin-skills-manager verify` | 通过：30 个生成物与源码逐字节一致，且与主线自动合并的结果一致；`tsc --noEmit` 零错误；包内 212/212 通过，约 23 秒 |
| `node scripts/check-docs.mjs`、`node scripts/check-repo.mjs`、`node scripts/check-skills.mjs`、`node scripts/check-bundle-tarballs.mjs`、`git diff --check` | 全部通过 |
| `node --test tests/skills-manager-iam.test.mjs tests/skills-manager-package.test.mjs tests/employee-skills-boundary.test.mjs tests/skills-standard.test.mjs` | 27/27 通过，约 4 秒 |
| `pnpm test:unit` | 7395 项中 7354 通过、39 跳过、2 项失败，约 116 秒；失败为 `tests/stage-primary-runtime.test.mjs` 的两项，属本机 Homebrew Node 环境的既有失败，与本包无关 |
| `node scripts/build-enterprise-bundle.mjs --entry @heluo/forge-plugin-skills-manager` 与 `--entry @heluo/forge-enterprise-bundle`；`node scripts/verify-enterprise-bundle.mjs` | 两份中性制品均通过（37 与 146 个文件） |
| `node packages/forge-plugin-skills-manager/scripts/verify-host.mjs <rc.5 CLI 入口> <技能管理器制品> <匹配底座制品>` | 12/12 通过，约 19 秒：配对离线安装与单行装配、认证路由、非法目标拒绝、下载中断回执、并发本地写入、重启恢复、停用与重载、底座 IAM 撤离与恢复、卸载保留用户数据 |
| `pnpm --filter @heluo/forge-plugin-skills-manager test:compat <installed-dsh-dir>` | 2/2 通过（原生文件系统与对话查询工具在 rc.5 真实工具注册服务中的装配） |
| `node scripts/dsh-version.mjs check`（合并后跟踪文件的干净导出） | 通过，无硬编码版本 |

上一节所列 `test:compat` 与 `verify-host.mjs` 已在本节执行。2026-12-07 曾在 rc.5 调试宿主以真实 GitHub 公开仓库验证技能仓库的添加、刷新扫描、详情、安装与无变化预览（当时的目录与包名，代码路径与迁移后一致）；Gitee 与企业自建 Git 远端仍未验。其余未验项不变：真实模型的多轮工具调用、`userQuestions` 确认卡片在真实前端的渲染与点击、Windows 与银河麒麟及真实浏览器界面。

环境注意：在旧布局上工作过的检出合并后，旧包目录只剩余被忽略的开发依赖，根目录的同仓包链接仍指向旧名。需重新执行 `pnpm install --frozen-lockfile --ignore-scripts` 与 `node scripts/link-workspace.mjs` 并清除这两类残留，否则 `check:repo` 报旧目录缺少 README，引用同仓包的根目录用例报找不到包。

## 2026-12-08 对话内受控技能操作与 Git 仓库查询

在分支 `feat/skills-git-repos`（基线 `main` 提交 `00e17b33`）按当前用户确认方案（A1 核心写操作闭环、A2 安装三选一确认卡片、A3 查询扩展至已订阅 Git 仓库本地扫描缓存）完成以下变更与离线验证：

- **只读查询扩展（`query-tools.ts`、`local-ports.ts`、`index.ts`）**：`skills_search` 新增 `scope: "git"` 并纳入 `scope: "all"`，`skills_detail` 新增 `source: "git"`（`repoId` + 仓库内相对路径），仅读取已订阅 Git 仓库的本地扫描缓存，不触发隐式 `git` 网络拉取；修复本地条目投影不泄漏本机磁盘 `path`；更新工具描述与 `NEXT_STEPS` 指引受控确认操作工具。
- **独立对话写操作轴（`action-tools.ts`、`host-types.ts`、`local-ports.ts`、`index.ts`）**：新增 `installActionTools` 并在 `installHttp` 前注册四个串行工具（`skills_install`、`skills_toggle`、`skills_uninstall`、`skills_update`）。内置 fail-closed `createConfirmGateway` 经 `ctx.get("userQuestions")` 发起确认（不把 `userQuestions` 写入必需 `inject`），支持子 Agent 追溯存活根会话（多根无法归属返回 `error.confirm.delegated`）、120 秒超时与取消清理；锁外预检通过后才弹确认卡，确认后在 `operations.enqueue` 内复核并落盘，写后触发 `providers.afterWrite()`。安装采用三选一确认卡且底层统一 `disabledOnInstall: true`（仅用户选「安装并启用」后启用，启用失败诚实返回 `enableWarning`）；卸载经 `installations.trashSkill` 移至回收站并拒绝外部只读源与符号链接；Git 更新先经 `previewRepositoryUpdate` 生成绑定指纹 `token` 与 `+ / ~ / -` 变更摘要并在确认卡提示本地修改备份，再经 `replaceRepositoryInstall` 校验同 `token` 替换。
- **过程区工具行、回答下方胶囊与结构守卫（`query-tool-rows.ts`、`manager-navigation.ts`、`client.ts`、`scripts/structure.mjs`、`test/structure.test.mjs`）**：过程区与回答下方卡片扩展覆盖全部 6 个工具，新增写操作成功/取消/失败摘要及 `git` →「技能仓库」、`trash` →「回收站」胶囊导航；结构守卫将 `action-tools.ts` 纳入独立 Host 轴（八轴隔离）、强制 `installActionTools` 单一归属且早于 `installHttp`、禁止调用 `permanentlyDeleteTrash`/`createSkill`/`setRootPath`/`browseDirectories` 并强制存在 `confirm.ask(` 门禁，同时新增 3 项结构变异用例。

环境：macOS arm64，Node 24.22.3，验证对象为分支 `feat/skills-git-repos` 工作区源码与重建 `lib/` 产物（30 个生成文件，新增 `lib/action-tools.js`）。

| 命令与范围 | 结果与耗时 |
|---|---|
| `node packages/forge-plugin-skills-manager/scripts/build.mjs`；`node packages/forge-plugin-skills-manager/scripts/check-generated.mjs`；`packages/forge-plugin-skills-manager/node_modules/.bin/tsc -p packages/forge-plugin-skills-manager/tsconfig.json --noEmit` | 通过：30 个生成物与源码逐字节一致，`tsc --noEmit` 零错误 |
| `node --test packages/forge-plugin-skills-manager/spec/action-tools.case.mjs packages/forge-plugin-skills-manager/spec/query-tools.case.mjs packages/forge-plugin-skills-manager/spec/query-tool-rows.case.mjs packages/forge-plugin-skills-manager/spec/query-row-entry.case.mjs` | 54/54 通过，2.91 秒（覆盖 Git 缓存查询、企业库三选一安装确认、Git 安装/启停/差异更新与本地修改备份回退/回收卸载、fail-closed 确认网关、子 Agent 路由、6 工具注册/冲突回滚/卸载、写操作工具行投影与 `git`/`trash` 胶囊导航） |
| `node --test packages/forge-plugin-skills-manager/test/*.test.mjs`（覆盖全部 39 个 `spec/*.case.mjs`、`test/structure.test.mjs` 113 项、`test/build-output.test.mjs`、`test/git-*.test.mjs` 等全套包内测试） | 211/211 全部通过，0 失败，0 跳过，20.06 秒 |
| `npm_config_cache=/tmp/npm-cache-forge node --test tests/skills-manager-iam.test.mjs tests/skills-manager-package.test.mjs tests/employee-skills-boundary.test.mjs` | 9/9 通过，4.30 秒（独立预置 TGZ 离线安装、底座精确版本校验与同 Host IAM 注入保持） |
| `node scripts/check-docs.mjs`、`node scripts/check-repo.mjs`、`node scripts/check-skills.mjs`、`npm_config_cache=/tmp/npm-cache-forge node scripts/check-bundle-tarballs.mjs`、`git diff --check` | 全部通过（259 文档、2519 本地链接、13 个包、7 个技能文件、14 个包 459 个归档文件审计通过，工作区零空白/冲突标记） |
| `node scripts/dsh-version.mjs check` | 仓库跟踪文件零告警；仅本机被忽略的 `.claude/settings.local.json` 存在 4 项既有告警 |

未验项：本次验证基于隔离伪造 `userQuestions` 网关、本地 `git init --bare` 夹具与 React 替身渲染，尚未在真实 DSH 宿主中验证模型自主多轮工具调用、`userQuestions` 确认卡片实际前端渲染与点击交互、真实公网 GitHub / Gitee 与企业自建 Git 网络可达性，也尚未执行 `test:compat`、`verify-host.mjs` 及 Windows / 银河麒麟 / macOS 真实浏览器端 UI 人工验收。

## 2026-12-07 GitHub / Gitee 技能仓库拉取（阶段一与阶段二）

在分支 `feat/skills-git-repos`（基线 `main` 提交 `00e17b33`）实现从支持 HTTP/HTTPS 合法域名的公开 Git 仓库（如 GitHub、Gitee 及企业自建 Git）拉取技能的能力：

- **Host 轴与 URL 准入（`git-url.ts`、`git-repos.ts`、`index.ts`、`http.ts`、`installations.ts`、`types.ts`、`local-ports.ts`）**：新增独立 Host 轴 `git-repos.ts` 与纯函数 URL 准入模块 `git-url.ts`，校验 `config.git`（未知键或超界配额均 fail closed 返回 `error.repo.config`），不维护主机白名单，支持 GitHub 简写 `owner/repo`、任意合法 DNS 域名的 HTTP/HTTPS URL（含可选端口）、Gitee/GitLab 多级组织路径及 `/tree/`、`/-/tree/`、`/blob/.../SKILL.md` 链接；拒绝 IPv4/IPv6 字面量、`localhost` / `*.localhost`、非法域名、本地路径、SSH/`file://`/`ext::`、嵌入凭据与选项注入。`defaultGitRunner` 以 `shell: false` 与加固参数（`protocol.ext.allow=never`、`protocol.file.allow=never`、`core.symlinks=false`、`submodule.recurse=false`、`lfs.fetchexclude=*`、`credential.helper=` 与非交互环境）运行本机 `git`，支持 partial clone + sparse-checkout → 浅克隆 → 完整拉取三级回退、磁盘空间预检、800 ms 目录体积看门狗与超时/取消进程树终止。`installations.ts` 扩展 `repositories.json` 校验、`data.installs` 的 `disabledOnInstall: true` 与回收站暂存回滚，提供订阅、刷新版本围栏、原子安装、回执核验、差异预览、备份原子替换/回退与单副本卸载，并在本地删除与恢复路径补齐 `data.installs` 来源保留。`http.ts` 注册 `/api/forge-skills-manager/repos*` 路由。
- **客户端界面（`git-repos-ui.ts`、`git-repos-styles.ts`、`client.ts`、`client-types.ts`、`client-operations.ts`）**：顶层页签扩展为五项（全局技能 / 项目技能 / 发现技能 / 技能仓库 / 回收站），在全局/项目页「+ 添加」菜单增加「从技能仓库拉取…」快捷入口；复用 `SkillDocument` 安全 Markdown 渲染、`api-errors.ts` 统一错误与回执解码及目标选择器，完整覆盖空态/停用态、添加并自动扫描、管理仓库、安全详情、默认停用安装、响应中断核对回执，以及阶段二的审查更新差异、本地修改强确认复选框、备份回退与卸载确认。
- **构建与结构守卫（`scripts/build.mjs`、`scripts/structure.mjs`、`test/structure.test.mjs`）**：将 `git-repos.ts` 纳入 Host 轴隔离与 `createGitRepoClient` 单一工厂归属，将 `git-repos-ui.ts` 与 `git-repos-styles.ts` 纳入客户端 §4 分层、禁用 `fetch`/浏览器存储/原始错误字段解包与公网聚合目录词条检查，并补齐 7 项对应变异测试。

环境：macOS arm64，Node 24.22.3，验证对象为分支 `feat/skills-git-repos` 工作区源码与重建 `lib/` 产物（29 个生成文件）。

| 命令与范围 | 结果与耗时 |
|---|---|
| `node packages/forge-plugin-skills-manager/scripts/build.mjs`；`node packages/forge-plugin-skills-manager/scripts/check-generated.mjs`；`packages/forge-plugin-skills-manager/node_modules/.bin/tsc -p packages/forge-plugin-skills-manager/tsconfig.json --noEmit` | 通过：29 个生成物与源码逐字节一致，`tsc --noEmit` 零错误 |
| `node --test packages/forge-plugin-skills-manager/test/*.test.mjs`（含 `test/git-url.test.mjs`、`test/git-repos.test.mjs`、`test/git-installation.test.mjs`、`test/structure.test.mjs` 110 项、`test/build-output.test.mjs` 及 `test/regression.test.mjs` 覆盖全部 39 个 `spec/*.case.mjs`，含新增 `spec/git-repos-ui.case.mjs` 与更新后的 `spec/client-scope.case.mjs`、`spec/unified-filter-actions.case.mjs`） | 208/208 全部通过，0 失败，0 跳过，约 18.0 秒（含真实本地 `git init --bare` 仓库的阶段一+阶段二端到端 HTTP 生命周期、三级拉取回退、默认禁用与回收恢复、`file://` 协议硬拒绝及 React 渲染回归） |
| `node --test tests/skills-manager-iam.test.mjs tests/skills-manager-package.test.mjs tests/employee-skills-boundary.test.mjs` | 9/9 通过，约 4.0 秒（预置 TGZ 离线安装与同 Host IAM 动态注入保持） |
| `node scripts/check-docs.mjs`、`node scripts/check-repo.mjs`、`node scripts/check-skills.mjs`、`npm_config_cache=/tmp/npm-cache-forge node scripts/check-bundle-tarballs.mjs` | 全部通过（259 文档、2519 本地链接、13 个包、7 个技能文件、14 个包 458 个归档文件审计通过） |
| `node scripts/dsh-version.mjs check` | 本次变更零告警；仅本机被忽略的 `.claude/settings.local.json` 存在 2 项既有告警 |

未验项：本次验证基于本地隔离 `git init --bare` 夹具与 React 替身渲染，尚未在真实公网 GitHub / Gitee 与企业自建 Git 服务器上验证 HTTPS 代理、限流、超大仓库网络超时行为，也尚未执行 `test:compat`、`verify-host.mjs` 及 Windows / 银河麒麟 / macOS 真实浏览器端 UI 人工验收。

## 2026-12-04 匹配底座与真实 Host 探针

锁定 DSH `0.2.2-rc.5`，使用隔离 profile、配对的中性底座与合成 Nacos。中性探针 12/12，通过同进程撤销 IAM 后管理路由退回 404、恢复后返回 200 且本地数据摘要不变；错误 peer 版本在创建 profile 前拒绝。预置探针分别通过安装 CLI 与官方 Electron 的 ASAR CLI 入口执行，各 3/3，均核对底座摘要、配置诊断脱敏与无凭据时的拒绝。复跑命令见[包内自动化验证](../../../packages/forge-plugin-skills-manager/README.md#自动化验证)；结果不代表真实企业 Nacos 只读权限、浏览器交互或目标终端安装已验。

## 2026-12-04 PR 657 评审意见修复

针对 PR #657 的三条评审意见完成修复并补齐回归测试（基线提交 `3b03d3d7`）：

- **会话实际预设与生效副本判定（`core.ts`、`workspace-scope.ts`、`query-tools.ts`、`types.ts`、`host-types.ts`）**：`core.state()` 在 `RootView` 中保留 `presetId`，并支持按 `ScopeOptions.activePresetId` 过滤当前会话实际候选集再执行 `markWinners`（未传时保持 HTTP `/state` 管理视图语义不变）；`activeSessionPreset` 优先读取宿主 `agentPresets.composedPreset(agentCtx)` 并回退到会话头 `agentPreset`；`query-tools` 将会话预设传入 `state` 与 `loadedByHostPredicate`，避免未激活预设副本被标成 `loadedByHost: true` 或遮蔽当前会话预设的同名技能。
- **企业技能下载结束后补做等待中的定位搜索（`nacos-ui.ts`）**：定位搜索 `useEffect` 通过 `pendingSearch()` 与 `[searchRequest?.nonce, installing]` 协同，下载进行中不打断操作也不丢弃最新请求，安装结束重置状态后自动关闭弹窗并对最新目标发起一次 `/nacos/list?q=<name>&page=1`。
- **历史胶囊显式来源精确匹配（`manager-navigation.ts`、`client.ts`）**：当胶囊携带显式 `source` 键时，`locateExpansionKeys` 与 `locateTargetRoot` 只在该来源内查找，不再回退到其他来源的同名副本；待数据就绪确认目标缺失后清除定位焦点、保留完整列表并显示警告提示（仅在未指定 `source` 时按名称匹配首个包含该技能的来源）。

环境：macOS arm64，Node 24.22.3（受限沙盒，无法绑定 `127.0.0.1` 环回端口），验证对象为分支 `feat/skills-chat-query` 修复后的源码与重建 `lib/` 产物。三条新增/更新回归用例均先在未修复代码上复现原缺陷失败，修复后复测通过。

| 命令与范围 | 结果与耗时 |
|---|---|
| `pnpm --filter @heluo/forge-plugin-skills-manager build`；`pnpm check:skills-manager` | 通过：27 个生成物与源码逐字节一致，`tsc --noEmit` 零错误 |
| `node --test packages/forge-plugin-skills-manager/spec/query-tools.case.mjs packages/forge-plugin-skills-manager/spec/nacos.case.mjs packages/forge-plugin-skills-manager/spec/nacos-ui.case.mjs packages/forge-plugin-skills-manager/spec/query-tool-rows.case.mjs packages/forge-plugin-skills-manager/spec/route-lifecycle.case.mjs packages/forge-plugin-skills-manager/spec/sidebar-entry-lifecycle.case.mjs packages/forge-plugin-skills-manager/test/structure.test.mjs packages/forge-plugin-skills-manager/test/independent-package.test.mjs tests/skills-manager-iam.test.mjs` | 205/205 通过，约 11.5 秒（新增真实 `core.state()` 保留 `presetId` 与非激活/跨预设同名覆盖测试、下载中多次定位结束后补做最新 `/nacos/list` 测试、`locateExpansionKeys` 显式来源缺失返回空数组测试） |
| `node packages/forge-plugin-skills-manager/spec/query-row-entry.case.mjs` | 通过（显式移除来源 `claude` 胶囊不误高亮 `dsh` 同名副本、保留完整列表并展示警告提示，随后无来源本地胶囊按名称定位并清除提示） |
| 其余受影响离线单测（`categories-ui`、`client-scope`、`invocation-policy-ui`、`provenance-ui`、`settings-nav-icon`、`unified-filter-actions`、`workspace-project-page`、`project-root-skills`、`project-sources`、`host-fallback`、`host-fence` 及 `test/*.test.mjs` 非环回套件） | 通过（`core.case.mjs` 与 `preset-skills.case.mjs` 的状态/i18n/详情段通过，仅 HTTP 端到端段受沙盒环回限制；`build-output.test.mjs` 的异路径临时目录比对受沙盒 `/var/folders` 路径映射影响） |
| `pnpm check:docs`、`pnpm check:repo`、`git diff --check` | 通过（255 文档、2333 本地链接、13 个包） |
| `pnpm check:version` | 本次修改零告警；仅本机被忽略的 `.claude/settings.local.json` 报 2 项既有告警 |

未验项：受限于沙盒无法绑定 `127.0.0.1` 环回端口，本轮修复后尚未在宿主机复跑依赖环回 HTTP 监听的既有测试（`core.case.mjs`、`preset-skills.case.mjs` 等）、`test:compat`、`verify-host.mjs` 及浏览器端实机验收。

## 2026-12-03 对话查询代码审查与缺陷修复

对分支 `feat/skills-chat-query`（基线提交 `9a62e0ab`）的对话内技能查询与回答下方入口代码进行全量审查并修复检出的缺陷：

- **Host 侧（`query-tools.ts`、`workspace-scope.ts`、`nacos.ts`）**：放宽 `KEY` 正则以接受合法的冒号来源键（`project-*:<16hex>`、`custom:<slug>`）并禁止 `..`；含企业库范围时将 `query` 上限对齐 Nacos 的 100 字符；`queryRowMeta` 改为企业库命中优先且企业库计数只计本页实际可用条目、不累加含草稿/下线的上游 `page.total`；按当前会话的项目覆盖关系与激活预设 `agentPreset` 计算 `loadedByHost`；本地查询响应 `exec.signal.aborted`；`nacos.detail` 透传 `namespaceId` 与合法 `downloadCount`。
- **客户端与导航（`manager-navigation.ts`、`sidebar-entry.ts`、`query-tool-rows.ts`、`nacos-ui.ts`、`client.ts`、`client-types.ts`）**：定位存储新增单调 `seq` 返回值与 `ack(seq)` 消费，仅侧边栏主面板消费定位请求，避免重挂载、切换会话或打开设置页重放旧定位；新增 `matchWorkspaceRow` 支持登记路径、`projectRoot`/符号链接、子目录与 Windows 路径归一匹配；`SidebarEntryController` 暴露 `subscribe` 并在 `layout`/`sidebar.panellist`/`destroy` 变更时通知，`QueryTurnEntry` 订阅面板可用性变化以响应异步 `/sidebar-entry` 与运行期入口切换；`openManager` 在不可打开或打开失败时撤回请求；`nacos-ui` 在下载进行中收到定位搜索时推进序号并提前返回，消除安装结束后列表拉取永久锁死；`SkillManagerView` 修正 `applyNavigation` 过期闭包、`refresh` 函数式更新、全局定位避开 `allRoots` 中排前的项目根、`locateProps` 校验当前页签并单目标匹配，以及切换目标/清空定位时清理旧节点 `is-located` 类；`queryTurnDefinition` 校验有限数字 `turn`、空结果轮次返回 `null` 并绑定 `scoped.effect` 清理。
- **结构守卫与文档**：`scripts/structure.mjs` 将 `createManagerNavigation` 纳入工厂所有权表并补齐变异测试；`packages/forge-plugin-skills-manager/README.md` 对齐入口卡片仅在有命中技能或部分来源查询失败时显示的事实表述；重建 `lib/` 产物。

环境：macOS arm64，Node 24.22.3（受限沙盒，无法绑定 `127.0.0.1` 环回端口），验证对象为分支 `feat/skills-chat-query` 修复后的源码与生成物。全部新增回归用例均先在未修复代码上运行确认因原缺陷失败，修复后复测通过。

| 命令与范围 | 结果与耗时 |
|---|---|
| `pnpm --filter @heluo/forge-plugin-skills-manager build`；`pnpm check:skills-manager` | 通过：27 个生成物与源码逐字节一致，`tsc --noEmit` 零错误 |
| `node --test spec/query-tools.case.mjs spec/nacos.case.mjs spec/nacos-ui.case.mjs spec/query-tool-rows.case.mjs spec/route-lifecycle.case.mjs spec/sidebar-entry-lifecycle.case.mjs test/structure.test.mjs test/independent-package.test.mjs tests/skills-manager-iam.test.mjs` | 204/204 通过，约 11.3 秒（覆盖冒号来源键、100 字符企业库限制、取消信号、企业库优先与可用计数、`loadedByHost` 项目覆盖与激活预设、`nacos.detail` 字段、下载中定位防锁死、入口卡片响应式订阅、`ack` 消费、工作区匹配、无效 `turn`/空轮次/`scoped.effect` 清理与 `createManagerNavigation` 重复实例化变异） |
| `node packages/forge-plugin-skills-manager/spec/query-row-entry.case.mjs` | 通过（新增重挂载与设置页不重放、`/sidebar-entry` 异步到达响应式升级、子目录/符号链接项目定位、全局定位避开项目根与切页不串标、已挂载面板不闪空与切换目标清理旧高亮） |
| 其余受影响包内回归（`categories-ui`、`client-scope`、`invocation-policy-ui`、`provenance-ui`、`settings-nav-icon`、`unified-filter-actions`、`workspace-project-page`、`bundled-credentials`、`nacos-credentials`、`p1-resource-admission`、`p2-reliability`、`provider-policy`、`runtime-validation`） | 51/51 通过，约 0.44 秒 |
| `pnpm check:docs`、`pnpm check:repo`、`git diff --check` | 通过（255 文档、2324 本地链接、13 个包） |
| `pnpm check:version` | 本次修改零告警；仅本机被忽略的 `.claude/settings.local.json` 报 2 项既有告警 |

未验项：本轮修复后尚未在允许绑定环回端口的宿主机复跑依赖 `127.0.0.1` 监听端口的既有 HTTP 用例、`pnpm --filter @heluo/forge-plugin-skills-manager test:compat <已安装宿主目录>`、`scripts/verify-host.mjs`，也尚未重新打包 TGZ 安装到调试 profile 进行浏览器端滚动、高亮与模型对话人工验收。

## 2026-12-03 入口移到回答下方与无筛选定位

用户在浏览器验收后提出两点：入口按钮落在被折叠的过程区里，默认看不见；每次跳转都带一个固定的技能名称筛选。本轮把入口移到回答下方，并取消本地定位的筛选。

过程区的工具行只保留只读摘要，不再放按钮。客户端向宿主会话引擎登记一个不发布视图节点的定义，在每一轮里累计两个工具的调用与结果并挂到该轮；回答下方、操作栏之前的入口卡片只读该轮上的结果，没有查询结果的一轮不显示。卡片标题行右端是「打开技能管理」，只打开面板、保留当前页签并清掉企业库搜索词与定位高亮；标题下方每个技能是一枚可点的胶囊，最多列五枚并标出未列出数量。本地技能的定位不再写入搜索框：页面恢复该页签的默认筛选，列表保持完整；全局页签的来源与分类默认折叠，定位时显式展开目标所在的两组（键与页面渲染分组时使用的键一致），目标行出现后滚动到可见范围并高亮一次。企业库下载成功后的「前往」入口走同一套定位。企业库技能的入口不变：切到「发现」页签并以该名称搜索一次。

环境同下节，验证对象为同一分支工作区。

| 命令与范围 | 结果与耗时 |
|---|---|
| `pnpm --filter @heluo/forge-plugin-skills-manager verify` | 27 个生成物与源码一致，类型检查通过；188 项全部通过。结构守卫新增 1 项变异（分组展开的纯函数不得在纯函数段之外被更低的层调用） |
| `spec/query-tool-rows.case.mjs` 18 项 | 工具行在准备、进行中、成功与失败各阶段都没有按钮；入口卡片的胶囊文案与请求、最多五枚与未列出数量、通用入口只表达打开面板；节点定义只认两个查询工具的调用，别的工具与不在已加载窗口内的结果不进入，状态不可变，结果未变化时沿用上一次发布的值；一轮里多次查询合并成按技能去重的清单并带命中总数；入口卡片对一个技能、多个技能、项目技能、只有失败、面板不可打开各情形的按钮与文案；分组展开键与页面渲染键一致，目标不在指定来源时按名称退回；装配注册三处呈现与会话节点定义，撤销时全部释放 |
| 客户端包集成 `spec/query-row-entry.case.mjs` | 加载实际 `lib/client.js` 并经真实装配：回答下方的入口打开面板后全局页签保持、搜索框为空、两个来源都在、只展开目标来源、目标行带定位标记；通用入口只开面板；企业库入口切到「发现」页签且只搜索一次；面板尚未挂载时挂载后补做；同名副本按来源键只定位一处，来源不在该页时取第一个包含它的来源；没有查询结果的一轮不渲染入口；「仅设置」时没有按钮也不开面板。用例使用替身 React，不代替浏览器验收 |
| 既有隔离函数用例 `spec/invocation-policy-ui.case.mjs`、`spec/provenance-ui.case.mjs` | 两者单独求值技能行渲染函数，技能行新增一个依赖后补上替身，均通过。为控制依赖面，定位标记收敛为视图里的一个属性函数，技能行不直接引用定位状态 |
| `pnpm --filter @heluo/forge-plugin-skills-manager test:compat <已安装宿主目录>` | 通过，2 个用例 |
| `node scripts/build-enterprise-bundle.mjs --entry @heluo/forge-plugin-skills-manager <仓库外新目录>`；`node scripts/verify-enterprise-bundle.mjs …` | 中性 TGZ 33 个文件，SHA-256 `c57b21c6b70b05758eb229c68d0b2e6dcdf79ac36c743f4926907714da42dc39`，校验通过；包内 README 与客户端包均为本轮内容。该制品取代上两节所记的同分支制品 |
| `node packages/forge-plugin-skills-manager/scripts/verify-host.mjs <已安装 CLI> <tgz>` | 通过，11 项全过 |
| `pnpm check:docs`、`pnpm check:repo`、`pnpm check:skills-manager`、`pnpm check:tarballs` | 通过 |
| `pnpm check:version` | 仅本机 `.claude/settings.local.json` 的权限规则路径报 2 项；该文件被 Git 忽略，与改动无关 |
| `pnpm test:unit` | 6354 项中 6345 通过、2 失败、7 跳过，约 107.4 秒。2 项失败与下两节相同，属本机工具链限制 |

入口卡片的最初版本把技能名列在左侧、同名按钮排在右侧一列。把组件连同真实样式渲染成静态页面并截图后确认：三个技能时左侧文字已被挤得换行，五个技能时标题竖排、技能名截断、提示断成七行，窄屏更甚。改为标题、胶囊、提示各自成行的纵向布局后，同一组样例下卡片在五个技能时占三行，窄屏下胶囊逐行换行，互不挤压。该预览只证明组件自身样式下的布局，宿主主题变量取近似值，不代替真实宿主里的观感。

实现过程中由用例拦下的三处缺陷：入口在「面板不可打开且技能数不为 1」时会渲染一个空的按钮容器；Host 对失败结果的投影没有被工具行识别，失败时显示了占位文本；全局页签的来源默认折叠，取消筛选后目标行根本不渲染，滚动与高亮无从执行。

调试 profile 已装入该制品并重启宿主。

未验项：浏览器里入口卡片的显示、点击后的滚动与高亮，以及真实模型是否按指引提示用户，均需人工验收。回答下方的槽位与会话节点定义在宿主真实前端里的装配只由类型声明、源包阅读和替身环境的集成用例支持。

## 2026-12-02 对话行入口与页面定位

对话查询的每次调用在会话中显示专属工具行，按工具名注册到宿主的 `tool.call.toolview` 槽位。Host 通过输出投影随结果持久化一份有界的展示模型，客户端只渲染该模型；行上的入口先登记定位再打开技能管理面板，企业库技能定位到「发现」页签并以该名称搜索一次，本地技能切到全局或项目页签并按名称与来源筛选。面板未挂载时在挂载后补做定位，入口位置为「仅设置」或宿主没有布局服务时不显示入口。企业库页的列表请求等本轮定位搜索写入条件后再取，不先取一次空搜索。工具描述与每次成功结果都声明对话不执行安装、启停和移除。

环境同下节，验证对象为同一分支工作区。

| 命令与范围 | 结果与耗时 |
|---|---|
| `pnpm --filter @heluo/forge-plugin-skills-manager verify` | 27 个生成物与源码一致，类型检查通过；187 项全部通过。结构守卫新增 6 项变异：定位状态的归属、两层分层依赖、对话行与定位存储不得触网或使用浏览器存储。子进程用例中新增 `spec/query-tool-rows.case.mjs` 11 项和 `spec/query-row-entry.case.mjs`，`spec/query-tools.case.mjs` 增至 20 项，`spec/nacos-ui.case.mjs` 增至 32 项 |
| 对话行 `spec/query-tool-rows.case.mjs` | 真实渲染核对准备、进行中、成功与失败各阶段的标题、摘要与入口；条目、未显示数量与失败范围来自 Host 投影，不读模型侧文本；面板不可打开时没有入口按钮；键盘可展开；装配按工具名各注册一行，撤销时全部释放，迟到的槽位声明不再注册，单行失败不影响另一行；定位存储只保留最近一次请求且不可被外部修改 |
| 客户端包集成 `spec/query-row-entry.case.mjs` | 加载实际 `lib/client.js` 并经真实装配：本地技能入口打开面板后全局页签按名称筛选；企业库技能入口切到「发现」页签且只发出一次带名称的搜索；面板尚未挂载时挂载后补做定位；入口位置为「仅设置」时没有按钮也不打开面板。用例使用按依赖比较收集副作用的替身 React，不代替浏览器验收 |
| `pnpm --filter @heluo/forge-plugin-skills-manager test:compat <已安装宿主目录>` | 通过，约 0.4 秒；宿主真实 `ToolsService` 接受带输出投影的工具定义 |
| `node scripts/build-enterprise-bundle.mjs --entry @heluo/forge-plugin-skills-manager <仓库外新目录>`；`node scripts/verify-enterprise-bundle.mjs …` | 中性 TGZ 33 个文件，SHA-256 `6913536387f8f9b4049500c3b3b66479feaef0f46eef137ce2c121602546942d`，校验通过；包内 README 与客户端包均含对话行入口。该制品取代下节所记的同分支制品 |
| `node packages/forge-plugin-skills-manager/scripts/verify-host.mjs <已安装 CLI> <tgz>` | 通过，11 项全过；真实宿主装载带对话行入口的同一制品后管理路由可用 |
| `pnpm check:docs`、`pnpm check:repo`、`pnpm check:skills-manager`、`pnpm check:tarballs` | 通过：文档 242 个文件、2091 个本地链接；仓库 13 个包；生成物 27 个文件一致；13 个包 662 个文件的归档审计 |
| `pnpm check:version` | 仅本机 `.claude/settings.local.json` 的权限规则路径报 2 项；该文件被 Git 忽略，与改动无关 |
| `pnpm test:unit` | 6353 项中 6344 通过、2 失败、7 跳过，约 107.4 秒。2 项失败与下节相同，属本机工具链限制 |

重建的调试 profile 已装入该制品，核对已装文件与 TGZ 逐字节一致、客户端包含对话行词条后重启宿主；接口冒烟确认登录、管理路由与企业库读取正常。

未验项：浏览器中对话行的实际显示、点击入口后的页面定位，以及真实模型是否按指引提示用户，均需人工验收。

## 2026-12-01 对话内只读技能查询

新增只读工具轴 `query-tools`：装配时向宿主 `tools.register` 注册 `skills_search` 与 `skills_detail`，`tools` 成为必需注入，缺少时插件不激活。本地读取只用快照与详情两个端口，企业库只用列表与详情两个读取，不触发安装恢复，也不写管理状态；结构守卫把该模块列为轴、把安装函数限定给装配入口，并要求它先于 HTTP 路由装配。工具先于路由注册，真实宿主中管理路由可用即可作为工具注册完成的旁证。参数只接受来源键、技能名、版本和筛选条件，未知字段、路径与控制字符在读取前拒绝。

环境：macOS arm64，Node 24.22.3（Homebrew 构建；本机没有版本管理器，未使用 `.node-version` 钉住的版本），pnpm 11.28.5，npm 11.19.1。验证对象为分支 `feat/skills-chat-query` 的工作区，基线 `main` 为 `154228f2`，含未提交修改。

| 命令与范围 | 结果与耗时 |
|---|---|
| `pnpm --filter @heluo/forge-plugin-skills-manager verify` | 27 个生成物与源码一致（新增 `lib/query-tools.js`），类型检查通过；181 项全部通过。新增 `spec/query-tools.case.mjs` 18 项在子进程执行，覆盖工具定义、关键词匹配与过滤、返回上限、扫描告警透传、项目范围随会话、企业库分页与未配置、单范围失败、非法参数在读取前拒绝、未知异常保持抛出、详情的生效副本与同名副本、安装与逆序释放、缺注册服务和重名时拒绝、注销失败只记录类别，以及用真实 core 在隔离目录核对查询前后技能文件与管理状态逐字节不变；结构守卫新增 5 项变异 |
| `pnpm --filter @heluo/forge-plugin-skills-manager test:compat <已安装宿主目录>` | 2026-12-02 在与 `.dsh-version` 一致的已安装宿主上通过，2 个用例，约 0.3 秒；SDK 增核 `@deepseek-ai/dsh-tools` 与 `@deepseek-ai/dsh-system-prompt`。新增 `compat/query-tools-native.case.mjs` 用宿主真实 `ToolsService` 核对两个工具在全局视图可见、模型侧只暴露 name、description、parameters、输出 schema 被宿主接受、六种返回值通过宿主校验器、释放后注销、重名时拒绝并释放先注册的项 |
| `pnpm check:docs`、`pnpm check:repo`、`pnpm check:skills-manager`、`pnpm check:tarballs` | 通过：文档 242 个文件、2091 个本地链接；仓库 13 个包；生成物 27 个文件一致；13 个包 662 个文件的归档审计 |
| `pnpm check:version` | 仅本机 `.claude/settings.local.json` 的权限规则路径报 2 项；该文件被 Git 忽略，与改动无关。新增用例中一度把技能版本字面量与来源键写在同一行而被误判，已拆行 |
| `pnpm test:unit` | 6347 项中 6338 通过、2 失败、7 跳过，约 103.8 秒。2 项失败在 `tests/stage-primary-runtime.test.mjs`，原因是 Homebrew 版 Node 依赖动态库、暂存后无法启动，属本机工具链限制；仓库级 `tests/skills-manager-iam.test.mjs` 补充 `tools` 服务后通过 |
| `node scripts/build-enterprise-bundle.mjs --entry @heluo/forge-plugin-skills-manager <仓库外新目录>`；`node scripts/verify-enterprise-bundle.mjs …` | 中性 TGZ 33 个文件，SHA-256 `334e99f831c1c63ad9d07e992c38b0a980c126390aff730623a29df0135af37c`，校验通过 |
| `node packages/forge-plugin-skills-manager/scripts/verify-host.mjs <已安装 CLI> <tgz>` | 2026-12-02 通过，11 项全过，约 13.1 秒。真实 CLI 在全新临时 profile 离线安装本轮 TGZ，启动仅绑定环回地址的 web 宿主，核对认证路由、并发管理、下载回执、重启恢复、同进程禁用与重载、卸载保留数据。管理路由可用，同时说明对话查询工具已先于路由完成注册。证据记录宿主版本、制品摘要与逐项结果，令牌与 Cookie 只在内存使用 |

验证所用的已安装宿主与调试 profile 原先位于系统临时目录，2026-12-02 被系统例行清理后重建到仓库外的持久目录：宿主以 `npm install --ignore-scripts` 精确钉住基线版本重装，674 个包、约 1.4 GB、21 秒（命中本机 npm 缓存）；调试 profile 按 README 的本地人工调试步骤重建并装入本轮 TGZ，`--dump-config` 核对插件恰好挂载一次，启动冒烟确认管理路由可用、来源识别正常。

未验项：真实模型对话中的工具触发与回答质量、企业 Nacos 实际环境下的检索与详情、Windows 与国产平台均未验证。

## 2026-11-26 PR 465 最新主线文档冲突集成

本地 rebase 集成主线 `6e4bfef` 的七个新提交，保留 27 个分支提交，由 `post-rewrite` 完成重新扫描与签名。唯一冲突是本文关联架构方案的版本字段，正文保留双方修改，版本统一为 V0.9.4。安装器及测试自动合并；三方树核对表明 rebase 结果与预期自动合并树仅有该文档版本字段差异。Skill Manager 包内容与集成前逐字一致，包含上一轮 Linux 凭据目录修复。根 README 的产品受众职责未变化。

固定 Node 24.21.0 / pnpm 11.28.5，本机 Windows；未重新制作正式员工包，未新增企业 Nacos/IAM 或目标平台验收。

| 命令与范围 | 结果与耗时 |
|---|---|
| `node --test packages/forge-plugin-skills-manager/test/bundled-credentials.test.mjs packages/forge-plugin-skills-manager/test/nacos-credentials.test.mjs` | 17 项全部通过，约 1.1 秒；包括目录链接拒绝、包内及开发凭据读取、令牌失效与轮换 |
| `node --test --test-name-pattern='readPrivateRelease\|parseArgs：--pnpm-store\|storePreflight\|预检演练' tests/init-enterprise-plugin.test.mjs` | 6 项中 5 通过、1 失败，约 0.45 秒；失败为 main 新增 store 预检用例的 Windows 绝对路径预期。对 `6e4bfef` 隔离源码归档运行同一失败用例，约 0.23 秒，以相同差异复现；不是自动合并引入。去除该已核验失败项的五项定向回归全部通过，约 0.69 秒 |
| 根目录 `pnpm check` | 生成物一致性、类型、文档、仓库结构、技能、12 包 618 文件归档审计与版本检查通过；5488 项中 5312 通过、109 失败、67 跳过，整体约 405.6 秒、测试约 355.6 秒。失败涉及 Windows 路径、权限、IAM 锁等待与 POSIX 工具等；失败明细未列出 Skill Manager 包内用例。除上述 store 用例外，本轮未逐项基线对照，不记全库通过 |
| `node scripts/sensitive-scan/verify.mjs --base origin/main --head HEAD`（rebase 后、收尾记录提交前） | 27 个提交签名校验通过，约 5.9 秒；推送前再次核验 |

## 2026-11-26 PR 465 Linux 凭据目录链接校验

包内凭据目录以不带末尾斜杠的固定路径执行 `lstat`，拒绝符号链接或 junction 后才读取凭据文件。POSIX 对带末尾斜杠的目录路径会跟随链接，原路径使目录链接被当成普通目录；修复同步源码与 `lib/nacos.js`，保留既有行为回归用例，不调整凭据交付方式和错误契约。

固定 Node 24.21.0 / pnpm 11.28.5；Windows 自动化使用合成凭据与临时目录，Linux 路径探针在本机 WSL 隔离目录执行：

| 命令与范围 | 结果与耗时 |
|---|---|
| 修复前 [Ubuntu CI](https://github.com/hrygo/heluo-forge/actions/runs/45787743527/job/139798835330) | 5478 项中 5469 通过、1 失败、8 跳过，测试约 91.6 秒；既有 `a linked private directory is rejected before remote access` 用例因未拒绝目录链接而失败 |
| `node packages/forge-plugin-skills-manager/scripts/build.mjs`；`node --test packages/forge-plugin-skills-manager/test/bundled-credentials.test.mjs packages/forge-plugin-skills-manager/test/nacos-credentials.test.mjs` | 构建通过，仅更新 Nacos 生成模块；17 项全部通过，测试约 1.0 秒，覆盖目录链接拒绝、正常包内凭据、旧显式/环境配置、远端读取、凭据失效和令牌轮换 |
| WSL 隔离目录建立符号链接，分别对带与不带末尾斜杠的路径执行 `stat -c '%F'` 并断言类型 | 通过，约 7.3 秒；原路径识别为目标目录，修复路径识别为符号链接。该项是 Linux 文件系统语义探针，不代替 Node 自动化或企业环境验收 |
| 根目录 `pnpm check` | 生成物一致性、类型、文档、结构、技能、12 个包的 618 文件归档审计及版本检查通过；5469 项中 5297 通过、108 失败、64 跳过，整体约 405.0 秒、测试约 358.8 秒。失败涉及 Windows 下的 IAM 锁等待、路径、权限及 POSIX 工具等，失败明细未列出 Skill Manager 包内用例；本轮未逐项主线对照，不将全量检查记为通过 |

## 2026-11-26 PR 465 冲突与宿主基线集成

分支以本地 rebase 集成主线 `b4e393a`，保留主线 `DSH_PRIMARY_RUNTIME` 两行条件装配、Windows bin 模式归一化与发布文件名处理；保留 enterprise 四插件、engineering 五行与独立 Skill Manager 一行的分层，按 id 合并为九行。Skill Manager 的运行时代码、凭据隔离及自身补丁与集成前逐字一致。24 个分支提交由 `post-rewrite` 重新扫描并签名。随后集成主线 `cb8c4dd`（新增的 PR 审查配置、CI 分类白名单与桌面载荷预算调整），25 个分支提交再次由钩子扫描、签名，未引入 merge commit。开发 SDK 与安装下限同步根基线 `0.2.2-rc.5`，锁文件随依赖重建；构建后 26 个生成文件未变化。

集成检查发现打包脚本重复声明 tarballs，既有制包测试因 SyntaxError 失败；删除重复声明后，脚本与主线一致、原入口可执行。独立发布工具说明新增的 README 链接不在归档内，既有闭包断言失败；改为源码位置说明后同一断言通过，不扩大发布工具内容。企业设计中的策略目录口径统一为补丁实际登记的六条受控写动作，运行时两行与品牌四插件同时保留。根 README 未增加内部开发内容。

固定 Node 24.21.0 / pnpm 11.28.5，本机 Windows；使用仓库外新装的官方 DSH 0.2.2-rc.5，未修改用户现用 DSH、Nacos 或已有正式候选制品。

| 命令与范围 | 结果与耗时 |
|---|---|
| `pnpm install --ignore-scripts`、`node packages/forge-plugin-skills-manager/scripts/build.mjs` | 依赖安装通过，约 12.6 秒；构建通过、生成物无差异，未单独计时 |
| 包目录 `node --run verify` | 176 项全部通过，无跳过；测试约 332.8 秒，生成物一致性与类型检查通过 |
| `verify-runtime.mjs <installed-dsh-dir>`（包内脚本） | 官方目标 DSH 及四个 dsh SDK 精确版本核验通过；真实 Scope/SkillRegistry/skill.execute 禁用与恢复回归通过，约 2.8 秒 |
| `verify-preset-host.mjs <installed-dsh-cli.js>`（包内脚本） | 3 项通过，约 39.8 秒；最终预置 TGZ、新 HOME/profile/空缓存、合成账号登录成功；安装 stdout/stderr、启动前后配置诊断、HTTP/Host 输出及排障分类无凭据原值；删除凭据文件后拒绝缓存远端访问、本地管理可用 |
| enterprise 补丁、演练断言、独立包、员工包边界、IAM 同 Host、公共发布及组合构建/校验定向八文件 | 初轮 79 项中 73 通过、4 失败、2 跳过，约 92.0 秒；其中说明链接失败已修复，同一断言重跑通过，约 1.0 秒。另三项为 Windows 文件 symlink EPERM 与 POSIX mkdir 缺失；在 `cb8c4dd` 隔离源码归档以相同工具链逐项复现 3 项同名失败，约 3.5 秒 |
| 最新 main 集成后：enterprise 补丁、演练断言、独立 TGZ、同 Host IAM 与员工包边界五文件 | 21 项中 19 通过、2 项完整 sdk/web 演练跳过，无失败，约 28.6 秒 |
| 最新 main 的 CI 分类、PR 审查配置与桌面载荷暂存三文件；与 `cb8c4dd` 隔离副本逐项对照 | 两侧均为 164 项中 142 通过、21 失败、1 跳过，约 175.9 / 175.8 秒；失败名称逐项一致，涉及 Windows 不可移植路径及缺少 POSIX 工具；相关源码与 main 逐字一致 |
| `node scripts/check-docs.mjs`、`check-repo.mjs`、`dsh-version.mjs check` | 通过，合计约 7 秒；提交前重新核验 |
| 根目录 `pnpm check`（b4e393a 集成后） | 静态检查与全部 12 个产品归档审计通过（618 文件）；全库 5450 项中 5280 通过、106 失败、64 跳过，整体约 391.7 秒、测试约 346.4 秒。失败涉及未修改的 IAM 锁等待、品牌/研发用例及 Windows 权限、路径和缺少 POSIX 工具等；仅对上行三项做了主线对照，不推断其余全部为既有失败，不记全库通过 |

本轮验证不代替企业 Nacos/IAM 权限、完整桌面 GUI 或国产平台验收。完整 sdk/web 三包装卸演练因入口未检测到 PATH 上的 dsh 而跳过；独立预置包的真实目标 Host 已由上述专用入口验证。此前正式候选 `0.1.0-corp.20261126.3` 保持原制品与历史宿主证据，不将其标记为本次新基线的重新制包。

## 2026-11-26 PR 465 配置诊断凭据隔离

独立预置包把账号密码放入 UTF-8 JSON，最大 16 KiB、归档模式 0600；补丁只含非敏感连接字段及 `credentialsRef: bundled`。运行时读取固定包内文件，拒绝任意引用、链接、混用旧明文/环境字段、损坏或缺失文件，不回落环境凭据。移除文件后即使存在缓存令牌也拒绝远端访问；恢复或轮换后重新登录。本地管理保留。员工排障说明只收集装载状态和公开错误分类，独立包不经过项目级安装器或交付器；这两个工具与公共发布流程未修改。设计、契约、包 README 与制包说明同步，根 README 的产品受众职责保持。

固定 Node 24.21.0 / pnpm 11.28.5，本机 Windows，代码回归使用合成凭据、全新 profile 和临时目录；正式私版制包单独沿用本机 Nacos 配置。未改动用户现用 DSH/Nacos：

| 命令与范围 | 结果与耗时 |
|---|---|
| 根目录：`node --test --test-reporter=spec --test-name-pattern='private TGZ' tests/skills-manager-package.test.mjs`，修复前执行新增断言 | 因补丁仍含账号密码且缺少引用，1 项按原缺陷失败，约 5.5 秒；修复后同入口通过，约 11.5 秒 |
| 根目录：`node packages/forge-plugin-skills-manager/scripts/build.mjs` | 通过，更新跟踪的 `lib/nacos.js`；未单独计时 |
| 根目录：`node --test packages/forge-plugin-skills-manager/test/bundled-credentials.test.mjs` | 5 项通过，约 1.3 秒；覆盖冻结 Host 配置、列表/详情/下载、精确保留凭据字节、缺失/损坏/超限/编码/字段错误、混用拒绝、缓存撤销/恢复/轮换及目录链接拒绝 |
| 包目录：`node --run verify` | 176 项全部通过，无跳过，测试约 102.2 秒；26 个生成文件一致、类型检查通过，包含既有明文与环境凭据、管理/Nacos/UI 回归、并发与结构变异 |
| 根目录：`node --test tests/skills-manager-package.test.mjs tests/skills-manager-iam.test.mjs tests/employee-skills-boundary.test.mjs packages/forge-enterprise-bundle/test/bundle-patch.test.mjs packages/forge-plugin-skills-manager/test/independent-package.test.mjs` | 16 项通过，约 32.7 秒；最终预置 TGZ、归档模式、清单保留凭据文件、其他条目无凭据、摘要与回执脱敏、空缓存离线安装及超限拒绝；保持 enterprise 装配和同 Host IAM 服务绑定 |
| 根目录：`node packages/forge-plugin-skills-manager/scripts/verify-preset-host.mjs <installed-dsh-cli.js> <official-electron-executable>` | 首轮及补充 npm stderr 核验后的重跑均为 3 项通过；首轮约 20.5 秒。该入口自行构建最终预置 TGZ，以全新 HOME/profile/空缓存离线安装，实际 DSH 为 0.2.2-rc.2。合成账号登录成功；错误环境凭据无效；启动前后 `--dump-config`、npm 输出、HTTP 成功/失败响应和 Host 日志无账号密码原值；文件删除后返回 503/config，本地状态仍可读，排障回执仅装载状态与错误分类 |
| 根目录：`node packages/forge-plugin-skills-manager/scripts/package.mjs --config <existing-private-nacos.env> --version 0.1.0-corp.20261126.3 --output <new-output-dir>`，先 `--dry-run` 后正式写出，再运行 `verify-enterprise-bundle.mjs` 独立核验；仓库外本机验证脚本对最终 TGZ 离线安装和启动真实 Host | 制包与独立核验通过，约 8.0 秒，34 文件；归档 SHA-256 为 `08fa01098a49a1306367d8c7d31918f4b71d2636265c471e5970d677074b99aa`。沿用已有本机私有配置且未打印凭据，凭据文件 0600、补丁仅引用；新 HOME/profile/空缓存，实际 DSH 0.2.2-rc.2，3 项通过，约 7.8 秒；本机 Nacos 登录及列表 HTTP 200，首屏 3 项，安装输出及启动前后配置诊断无凭据，profile 补丁无回写。测试 Host 已停止。构建来源为 `51fd504` 加本地未提交修改，制品目录保存源状态与回执；不是企业环境取证 |
| 根目录：`pnpm check` | 生成物、类型、文档、结构与技能检查通过；在既有 enterprise/IAM 的 bin 0644 归档审计失败，未进入全库单测，不记全库通过；未单独计时 |
| 根目录：`node scripts/check-docs.mjs`、`node scripts/check-repo.mjs`、`node scripts/dsh-version.mjs check`、`git diff --check` | 同步验证记录前通过，约 4.2 秒；最终文档补写后另行复核 |

配置诊断隔离仅适用于本轮独立预置包且 profile 无旧明文覆盖的场景；历史组合制品仍按旧契约。实际 Host 不是 `.dsh-version` 的精确基线，不能据此宣称严格兼容通过。归档 0600 不等于 npm 安装后的 POSIX 模式或 Windows ACL；目标安装权限收紧仍待验。未验证企业 Nacos 只读权限、真实 IAM 认证、完整桌面 GUI 或国产平台。持包人、同账户进程和同权插件仍可读取凭据，不提供加密隔离。

## 2026-11-26 PR 465 其余 P2 修复

本轮修复七项评审问题：内联第三方代码许可证交付、实际声明的补丁层预检与注入、响应体断流拒绝、未准入 UUID 拒绝、管理状态写入阶段判定、回收事务恢复及首次安装响应校验。状态存储只读核验不重复写入；移除来源和永久删除等已产生部分副作用的复合操作保持 pending。第三方声明随 `lib/` 进入独立中性及预置 TGZ；员工企业包不包含 Skill Manager 的代码和声明。设计、契约与包内制包说明同步，根 README 和项目级安装器、交付器未修改。

固定 Node 24.21.0 / pnpm 11.28.5，本机 Windows，全部新增验证使用合成配置和隔离目录：

| 命令与范围 | 结果与耗时 |
|---|---|
| 新增 P2 的 UI、HTTP、回执容量回归；再扩展回收恢复用例 | 修复前首组 7 项失败；暂存夹具修正为实际变更后仍因 ENOSPC 失败。回收组 4 项因原缺陷失败；修复后对应项通过。覆盖未写入、拒绝后重试、原 UUID、未知异常，以及目录和双形态、本地修改、来源替换、移动前中断与删除后的提交失败 |
| 包目录：`node --run verify` | 最终 171 项全部通过，无失败或跳过；26 个生成文件一致、类型检查通过；测试约 103.1 秒，整体约 110.7 秒。包含许可证及异地构建可复现性、管理/Nacos/UI、存储并发和结构变异 |
| 根目录：`node --test tests/skills-manager-package.test.mjs tests/skills-manager-iam.test.mjs tests/employee-skills-boundary.test.mjs packages/forge-enterprise-bundle/test/bundle-patch.test.mjs packages/forge-plugin-skills-manager/test/independent-package.test.mjs` | 16 项通过，约 15.8 秒；正式预置及声明文件、空缓存离线安装、同 Host IAM 动态注入与 enterprise 不挂载 manager 的既有行为保持 |
| 根目录：`node --test tests/private-bundle.test.mjs tests/build-employee-package.test.mjs tests/release-delivery.test.mjs tests/release-public.test.mjs`，与隔离 `90922cd` 源码对照 | 最终 112 项中 62 通过、47 失败、3 跳过，约 60.3 秒；基线 111 项中 61 通过、47 失败、3 跳过，约 46.4 秒。失败名称逐项一致，为 Windows 权限、链接夹具及缺少 `zip` 等既有环境限制；声明清单夹具同步后无新增失败。抽取发布工具的实际导入闭包验证通过 |
| 最终中性 TGZ 的 `verify-host.mjs`，仓库外仅适配为官方 Electron 执行 ASAR CLI | 11 项通过，约 25.2 秒；真实 DSH 0.2.2-rc.2、新 HOME/profile、空缓存、合成 Nacos。覆盖认证、准入拒绝、丢失响应核对、默认禁用、完整资源、并发写入、重启、热停启和卸载保留数据 |
| 预置 TGZ 的单层及声明双层隔离 Host 探针 | 各 4 项通过，约 8.1 / 9.1 秒；包内预置完成合成 Nacos 登录与列表，错误环境凭据未覆盖预置，无 profile Nacos 覆盖或启动回写，声明文件保留。双层为从预置 TGZ 重组的合成夹具；不是正式多层产品制包。探针后仅调整复合操作错误处理与演练断言，连接预置及声明逻辑不变 |
| 根目录：`pnpm check` | 约 39.9 秒后在既有 enterprise/IAM 的 bin 0644 归档审计失败；此前生成物、类型、文档、结构和技能检查通过。未进入全库单测，不记全库通过 |

正式包仍在制包时将 Nacos 地址、命名空间及专用只读账号密码写入有效 `cordis.patch.yml` 的 `config.nacos`；配置诊断可能携带密码的评审项按用户指示暂不修复。企业真实服务端权限、目标 DSH 0.2.1-rc.3 及其他操作系统未验；本机用户现用 DSH Web 与 Nacos 保持原样。最终文档、结构、版本、差异格式与提交签名检查随交付复核；此记录不代替远端 CI 或企业验收。

## 2026-11-26 精确版本准入与 ZIP 完整性

Nacos 目录仅展示已启用、latest 精确版本状态为 `online` 的条目；版本列表缺失时只补查当前页候选的元数据。详情及安装复核名称、命名空间、latest 与精确版本状态，通过 Client API 显式指定版本下载。上传及企业下载共用内联 yauzl 读取器，按流检查实际长度、CRC32、单项及累计输出预算，全部验证通过后才交给解析或写入；保留便携路径规则和既有错误码。读取器及传递依赖的许可证随生成模块保留。设计与 Nacos 契约同步，包内 README 保持功能和使用说明职责，根 README 未修改。

固定 Node 24.21.0 / npm 11.19.0 / pnpm 11.28.5，本机 Windows；下表为本地证据。

| 命令与范围 | 结果与耗时 |
|---|---|
| `node --test packages/forge-plugin-skills-manager/test/p1-resource-admission.test.mjs`；隔离副本替换为修复前 `3758dce` 的生成模块，运行同一组可比较用例 | 修复前 7 项中 5 因原缺陷失败，截断归档拒绝和正常资源 2 项通过，约 0.67 秒；修复后 8 项全部通过，约 0.78 秒。覆盖所选版本下线但技能启用、latest 不变且其他版本在线，下载前临时下线，缺失或未知版本状态，CRC、声明长度、结构及预算；拒绝路径核对既有技能、策略和安装记录不变 |
| 包目录：`node --run verify` | 最终 157 项通过，无失败或跳过，测试约 99.6 秒、整体约 105.5 秒；含 25 个生成文件一致性、类型、全部管理/Nacos/UI 回归、跨平台路径及结构变异 |
| 生成物检查及 `node --test test/build-output.test.mjs test/p1-resource-admission.test.mjs`（包目录） | 提交钩子将第三方 CP437 表的数字字母表误报为电话；生成器改用等价字符串连接，不修改扫描规则。10 项通过，测试约 2.1 秒、含生成物检查约 4.1 秒；逐字符比对原库编码表、核验两个依赖许可证，并复测两项 P1 |
| `node --test tests/skills-manager-package.test.mjs tests/skills-manager-iam.test.mjs` | 5 项通过，约 14.9 秒；含正式预置 TGZ、空缓存离线安装、运行入口导入及同 Host IAM 动态注入 |
| 同一上述根测试另加 `tests/private-bundle-boundary.test.mjs`，并用隔离 `3758dce` 源码对照该文件 | 合计 31 项中 23 通过、8 失败，约 15.5 秒；隔离基线约 0.99 秒，8 个失败名称逐项一致，均为 Windows 配置权限或链接夹具限制，未新增失败 |
| 中性独立 TGZ 构建及 `verify-host.mjs`，仓库外仅适配为官方 Electron 执行 ASAR CLI | 11 项通过，宿主演练约 21.9 秒；真实 DSH 0.2.2-rc.2、合成 Nacos、新 HOME/profile 和空 npm 缓存，覆盖已认证读取、Client 下载、完整资源、默认禁用、回执、重启、热停启及卸载保留数据 |
| 当前客户端连接本机真实 Nacos 3.2.3，使用既有专用只读账号 | 通过，约 1 秒；登录、列表及元数据读取返回 3 个在线技能，精确状态值为小写 `online`；Client API 读取 2 项资源并生成完整摘要，未调用 Admin 下载接口。未修改演示技能发布状态或本地安装数据 |
| 根目录：`pnpm check` | 约 43.9 秒后在 enterprise/IAM 的 bin 0644 归档执行位审计失败；此前生成物、类型、文档、结构和技能检查通过，未进入全库单测，不记全库通过 |
| `node scripts/check-docs.mjs`、`node scripts/check-repo.mjs`、`node scripts/dsh-version.mjs check`、`git diff --check` | 通过，约 4.6 秒；记录补写后的文档与最终差异另作复核 |

真实企业 Nacos 权限、企业 IAM、目标 DSH 0.2.1-rc.3 及其他操作系统未验。本机实际账号可使用新读取路径；单版本下线和下载竞争通过合成服务回归验证，未在用户正在使用的 Nacos 实例中修改版本状态。现有 DSH Web/profile 与演示技能保持原样。其余 P2 评审项不在本次修复范围；项目级安装器与交付器未修改。

## 2026-11-26 企业发布输入与安装说明复核

统一员工包的环境配置白名单与 `release-bundle` 工作流不映射 Nacos 字段；环境中遗留的 Nacos 值不进入企业私版配置、补丁或元数据。独立 Skill Manager 仍在自己的制包入口要求四项连接配置，历史组合制品保留既有必填、原值与凭据声明校验。企业安装器和交付器的实现未修改。README 人工调试步骤区分中性开发包与预配置交付包：交付包直接使用包内配置，旧 profile 覆盖项需先备份并移除；开发包按需配置，包内连接更新通过新版本重新制包。

固定 Node 24.21.0 / pnpm 11.28.5，本机 Windows；全部验证使用合成配置，不读取企业凭据：

| 命令与范围 | 结果与耗时 |
|---|---|
| 根目录：`node --test tests/employee-skills-boundary.test.mjs`，先运行新用例再修复 | 修复前 1 通过、3 因原缺陷失败，约 0.29 秒；当前 enterprise 补丁在保留 Nacos 环境值时触发 `PUBLIC_TARBALL_INVALID`。修复后 4 项通过，约 0.23 秒；覆盖实际企业补丁制作、遗留或非法环境值隔离、工作流/白名单边界和独立包四项必填 |
| 根目录：`node --test --test-name-pattern='configuration list\|every configuration\|historical\|release-bundle is admitted' tests/build-employee-package.test.mjs tests/check-repo.test.mjs` | 5 项通过，约 2.96 秒；检查器变异覆盖五项 Nacos Secret 映射均被拒绝，IAM 输入与历史组合包断言保留 |
| 根目录：`node --test --test-reporter=spec tests/employee-skills-boundary.test.mjs tests/build-employee-package.test.mjs tests/check-repo.test.mjs tests/desktop-shell-contract.test.mjs tests/skills-manager-package.test.mjs tests/skills-manager-iam.test.mjs packages/forge-enterprise-bundle/test/bundle-patch.test.mjs packages/forge-plugin-skills-manager/test/independent-package.test.mjs` | 55 项中 48 通过、7 失败，无跳过，约 18.25 秒；失败为员工包/桌面契约中缺少 `zip` 及 Windows POSIX 文件权限检查 |
| 隔离 `0a446a6` HEAD 源码：`node --test --test-reporter=tap tests/build-employee-package.test.mjs tests/desktop-shell-contract.test.mjs` | 约 3.88 秒；逐项核对失败名称与上述 7 项一致，未新增失败；仅补入当前未改动的 manager 生成文件用于加载测试，不修改基线源码 |
| 根目录：`pnpm check` | 生成物、类型、文档、结构和技能检查通过，仍在 enterprise/IAM 的 bin 0644 制品审计失败，未进入全库单测；未单独计时，不记全库通过 |

本轮未执行远端发布、完整员工 ZIP、企业服务或目标平台验收。最终文档、结构、版本与差异格式检查结果随交付报告记录。全部修改保留在工作区，未提交、未推送。

## 2026-11-26 独立交付包预置 Nacos

保留 2026-11-24 已确认的制包预置要求，独立制包入口为 `packages/forge-plugin-skills-manager/scripts/package.mjs`，包脚本为 `pack:private`。复用 Nacos 字段与运行文件校验、补丁注入、TGZ 编写及独立制品核验，不修改项目级安装器和交付器。设计、契约、包 README 与操作说明统一为正式包预置、profile 仅开发覆盖；根产品首页未加入开发操作。

固定 Node 24.21.0、pnpm 11.28.5、npm 11.19.0，本机 Windows 验证如下：

| 命令与范围 | 结果与耗时 |
|---|---|
| `pnpm install --frozen-lockfile --ignore-scripts` | 通过，pnpm 报告约 0.8 秒；锁文件不需改动 |
| `node --test --test-reporter=spec tests/skills-manager-package.test.mjs` 联合 enterprise 补丁/形状、manager 独立包及同 Host IAM 用例 | 14 项通过，无失败或跳过，约 16.2 秒；覆盖四项必填、HTTP、未知/无关字段拒绝与脱敏、实际 Windows ACL、CLI 预检不写最终目录、版本区分、已有输出拒绝、独立闭包和空缓存离线安装 |
| 同一预置断言分别读取原中性构建与新私版 TGZ | 原构建缺少配置，断言按预期失败；新包通过。除 package.json、补丁及新增预置元数据外，原文件内容与模式保持一致；安装后使用实际 Nacos 客户端登录合成服务，无 enterprise/IAM 依赖及 profile 配置 |
| `node --test --test-reporter=spec --test-name-pattern='Nacos\|nacos\|standalone toolchain includes' tests/private-bundle.test.mjs tests/private-bundle-boundary.test.mjs tests/release-public.test.mjs` | 10 项通过，约 0.6 秒；保留既有企业私版字段、嵌套运行文件和元数据语义 |
| `node --test --test-reporter=spec packages/forge-plugin-skills-manager/test/nacos-credentials.test.mjs packages/forge-plugin-skills-manager/test/nacos-installation.test.mjs` | 13 项通过，约 0.8 秒；覆盖显式配置及环境兼容、配置撤销/轮换、缺项拒绝和下载资源保留 |
| `node packages/forge-plugin-skills-manager/scripts/package.mjs --config <private-nacos.env> --version <private-semver> --output <new-output-dir>`，分别预检与写出 | 通过，含配置准备约 8.7 秒；实际候选版本 `0.1.0-corp.20261126.1`，32 文件，附 manifest、摘要及脱敏回执。专用文件由原本机配置提取四项 Nacos 字段，限制 Windows ACL；原文件保留 |
| 仓库外 `verify-preset-host.mjs`：预置合成 Nacos 的实际 TGZ、全新 profile、空缓存离线安装及真实 DSH HTTP 访问 | 3 项通过，约 9.2 秒；实际 DSH 0.2.2-rc.2，无 profile Nacos 覆盖，故意提供错误环境凭据仍以包内值登录并列出技能；启动后未回写连接配置 |
| `pnpm check` | 约 40.9 秒后仍在 enterprise/IAM 的 bin 0644 制品审计失败；生成物、类型、文档、仓库结构及技能检查通过，未进入全库单测，不记全库通过 |
| `check-docs.mjs`、`check-repo.mjs`、`dsh-version.mjs check`、`git diff --check` | 通过，约 3.7 秒；实际预配置 TGZ 另经独立 manifest 校验通过 |

本轮没有修改运行时代码和 `lib/`。候选包携带原本机专用 Nacos 配置；真实服务端只读权限、该账号对新纯净 Nacos 的可用性、企业联调与其他平台未验。合成服务通过只证明包内预置可实际装载使用。原纯净 DSH Web 与 Nacos 未安装本包、未初始化账号或导入技能。工作区修改未提交、未推送；检查器及完整工程检查结果以本轮最终交付记录为准。

## 2026-11-26 本地完整制包演练

从当前未提交工作区制作候选产物，源提交、工作区状态、构建日志、制品清单及摘要均保存在仓库外。企业交付 ZIP 由现有交付器生成，只包含企业插件与安装器；研发包、Skill Manager 分别提供独立 TGZ。项目级交付器、安装器及官方 DSH 载荷未修改，用户现用 profile 未更新。

| 命令与范围 | 结果与耗时 |
|---|---|
| 固定 Node 24.21.0、npm 11.19.0、pnpm 11.28.5：`pnpm install --frozen-lockfile --ignore-scripts`，随后 manager `build` / `verify` | 安装和构建通过；verify 149 项全部通过、无跳过，测试约 123.0 秒 |
| `build-enterprise-bundle.mjs`：manager、engineering 两个独立入口；`verify-enterprise-bundle.mjs` 与摘要复核 | 均通过；manager 31 文件，无运行时依赖成员；engineering 制包约 4.9 秒，manager 制包及独立核验约 3.9 秒 |
| enterprise 默认构建 | 约 5.2 秒后因 Windows 下 IAM bin 归档模式 0644 失败；原始制包路径仍受此限制 |
| enterprise 本地 Windows 适配后构建、独立校验及 0644 反向控制 | 通过，约 3.9 秒；仅在仓库外构建进程中按 Git 的 100755 恢复 IAM bin 归档执行位，逐文件验证内容和其他模式不变。原有校验器仍拒绝 0644；132 文件，四个依赖成员，不包含 manager 文件或挂载 |
| 现有 `release-delivery.mjs`（现为 `scripts/lib/delivery.mjs`）的 `buildDelivery`：预览、生成私版、独立校验、ZIP 与逐文件摘要核验 | 通过，生成约 1.1 秒，ZIP 22 文件与输出目录逐字节一致。Windows 使用本地 .NET ZIP 适配，交付器源码未改 |
| manager `verify-host.mjs`，仅在仓库外适配为官方 Electron 执行 ASAR CLI | 11 项全部通过，约 25.3 秒；新 HOME/profile、空 npm 缓存离线安装，真实 DSH 0.2.2-rc.2 与合成 Nacos，覆盖 HTTP 准入、响应丢失回执、并发写入、重启、热禁用/启用及卸载保留数据 |
| 三个实际 TGZ 的全新 profile 离线安装、配置 dump 与真实 DSH HTTP 启动 | 通过，约 14.3 秒；enterprise 单独安装不安装或挂载 manager；三包共存时 manager、IAM、研发 UI 各一行，manager 已认证接口可用 |
| enterprise 补丁/包形状、manager 独立包、同 Host IAM 用例 | 10 项全部通过、无跳过，约 0.5 秒 |
| 根目录 `pnpm check` | 约 39.9 秒后在 enterprise/IAM 的 0644 bin 制品审计失败；之前的生成物、类型、文档、仓库结构及技能检查通过。未进入全库单测，不记全库通过 |
| `check-docs.mjs`、`check-repo.mjs`、`dsh-version.mjs check`、`git diff --check` | 通过，连同制品回执整理约 4.7 秒 |

私版沿用本机既有的环回模拟 IAM/网关配置，未内嵌客户端密钥。配置原文件及其受限 Windows ACL 保留；仅在内存选取企业配置，Discovery 模式省略显式 issuer，Nacos 配置不进入企业包。模拟 Discovery 服务当前不可达，预览和回执明确记录未执行在线验证；此制品为本地离线联调候选，不是企业正式发布。真实企业登录、Nacos 权限、浏览器 GUI、根文件指定的目标 DSH 0.2.1-rc.3 及其他平台未验。三包启动不等于产品已消费 IAM subject，也不等于完整三包装卸演练。完整校验、文档及差异检查以本次交付报告为准；未提交、未推送或发布。

## 2026-11-26 文档职责复核

项目级文档保留产品功能与范围、插件职责与导航、开发检查、跨插件技能命名约束；构建安装步骤集中于包内说明，IAM 服务边界留在模块设计。移除尚未入库的专项方案及公共导航，企业交付方案、enterprise 设计和设置菜单设计不再重复描述 Skill Manager；历史制品兼容规则与测试事实保留于契约和本记录。根 README 修正旧的组合交付表述，保持产品说明职责。

本轮只调整文档。固定 Node 24.21.0 / pnpm 11.28.5：`node scripts/check-docs.mjs`、`node scripts/check-repo.mjs` 与 `git diff --check` 通过，约 2.9 秒；`node --test --test-reporter=spec --test-name-pattern='standalone toolchain includes Nacos rules runtime and packaging instructions' tests/release-public.test.mjs` 及 enterprise 的 `bundle-patch`、`package-shape` 用例共 9 项通过，约 1.3 秒。`pnpm check` 约 37.1 秒后仍在 IAM/enterprise TGZ 的 bin 0644 审计处停止，之前的生成物、类型、文档、结构与技能检查通过；未进入全库单测，不记全库通过。补写记录后的文档及差异检查另作最终复核。

## 2026-11-26 独立打包安装与 IAM 共存

项目负责人确认安装与打包解耦：enterprise 的依赖、捆绑清单及补丁移除 Skill Manager，底座仅保留品牌、凭据、IAM、策略四个成员；Skill Manager 继续用自己的入口与补丁。项目级员工交付器和安装器未修改。操作见[独立制包安装说明](../../../packages/forge-plugin-skills-manager/docs/packaging.md)。根 README 的产品受众职责保持，设计、需求与 Nacos 当前安装路径同步。

环境为 Windows、固定 Node 24.21.0 / pnpm 11.28.5，子进程 PATH 使用同一 Node，构建器记录 npm 11.19.0。所有安装使用仓库外临时目录与合成数据，未修改用户现用 profile。下表为本地离线证据，不表示真实企业 IAM、Nacos 或生产发布验收。

| 命令与范围 | 结果与耗时 |
|---|---|
| 根目录：`pnpm install --frozen-lockfile --ignore-scripts` | 通过，约 14.2 秒；锁文件无需重新解析 |
| 根目录：`node packages/forge-plugin-skills-manager/scripts/build.mjs` | 通过，约 1.7 秒；生成物与既有内容一致 |
| 包目录：`node --run verify` | 最终 149 项通过，无失败或跳过，约 118.0 秒；含生成物一致性、类型、管理/Nacos/UI 回归与结构变异。跨包 IAM 用例单列于根测试 |
| 根目录：`node --test --test-reporter=spec packages/forge-enterprise-bundle/test/bundle-patch.test.mjs packages/forge-enterprise-bundle/test/package-shape.test.mjs packages/forge-enterprise-bundle/test/reflow.test.mjs packages/forge-plugin-skills-manager/test/independent-package.test.mjs tests/skills-manager-iam.test.mjs tests/bundle-install-rehearsal.test.mjs` | 22 项通过、2 项跳过，约 0.8 秒；缺少可被入口识别的 DSH 可执行文件，SDK/web 完整装卸演练未运行 |
| 上述文件另加 `tests/bundle-build.test.mjs tests/bundle-closure.test.mjs tests/bundle-verify.test.mjs` | 98 通过、4 失败、2 跳过，约 26.1 秒；四项失败为两处 Windows symlink EPERM、执行位夹具、POSIX npm 路径夹具，与此前主线对照记录一致 |
| 根目录：`node scripts/build-enterprise-bundle.mjs --entry @heluo/forge-plugin-skills-manager <new-output-dir>` | 通过，约 2.7 秒；31 个文件，无运行时依赖成员，附 manifest 与摘要 |
| 根目录：`node scripts/verify-enterprise-bundle.mjs <skills-manager.tgz> --manifest <output-dir>/bundle-manifest.json --json` | 通过，约 0.3 秒；核验实际 TGZ、入口、包体闭包与 SHA-256 |
| 空项目：`npm install --offline --ignore-scripts --no-audit --no-fund --package-lock=false <skills-manager.tgz>`，使用空缓存与空 npmrc，再导入包入口并检查清单及安装目录 | 通过，约 1.9 秒；入口可导入、自有补丁存在，未安装 enterprise 或 IAM |
| 根目录：`pnpm check` | 约 40.6 秒后在制品审计失败；生成物、类型、文档、结构和技能检查通过，enterprise/IAM 的 IAM bin 在 TGZ 内为 0644。未进入全库单测，不记全库通过；主线同平台限制见 2026-11-25 记录 |
| 根目录：`node scripts/check-docs.mjs`、`node scripts/check-repo.mjs`、`node scripts/dsh-version.mjs check` | 通过，合计约 3.9 秒；文档证据补写后的最终复核另随交付报告记录 |

`tests/skills-manager-iam.test.mjs` 使用真实 Cordis、实际 manager 与 IAM 插件，并在 manager 作用域添加仅用于测试的动态注入回调；connection、skills、sessions 为合成 Host 服务。覆盖 IAM 缺失时 manager 启动、服务装载后取得同一实例、卸载后引用清除、替换后绑定新实例，以及卸载 manager 后 IAM 保留。未在产品代码添加空壳身份消费者，也未调用企业端点。IAM 诊断日志异步写入在 Windows 清理临时目录时可能短暂持锁，测试仅对临时目录删除使用有限重试。

三包安装演练已更新为 enterprise、engineering、manager 分别构建安装，合并九行、只有策略共享；变异用例证明缺少 manager 或将其重新混入 enterprise 均会失败。完整真实 DSH 三包装卸、旧组合包迁移、浏览器界面、严格 SDK 兼容、真实企业权限与目标平台本轮未验；不将普通 npm 离线安装或 Cordis 服务绑定当作这些验收。

## 2026-11-25 PR 465 主线同步与 P2 修复

PR 分支保留协作者的锁文件与版本检查收口，19 个功能提交通过 `git rebase --force-rebase origin/main` 重放到 `1ebfc5e`，并由 `post-rewrite` 重新扫描、签名。保留主线 Windows bin 执行位判据及其测试，以及研发技能装配前的名称冲突检查；不产生 merge commit。

普通变更回执增加只读核验入口，接入带目录来源或历史仓库来源的回收恢复。恢复前保留原身份、位置与完整资源摘要，包含用户本地修改；管理视图正常读取完成本地恢复后，只有原来源已确认、回收目录消失且完整资源一致才确认成功、解除客户端锁。状态查询不恢复、不移动资源；来源被替换、文件变化、读取失败及未知异常不被误报为成功。首次安装意图写失败后重新只读核验持久记录，确定未落盘且未复制资源时明确拒绝并允许新请求；记录无法读取或意图已提交时继续待确认，保留恢复证据。

环境为 Windows、固定 Node 24.21.0 / pnpm 11.28.5，子进程 PATH 使用同一 Node。下列证据仅覆盖本地实现、合成数据与离线检查。

| 命令与执行位置 | 结果与耗时 |
|---|---|
| 包目录：`node scripts/build.mjs`、`node node_modules/typescript/bin/tsc --noEmit` | 构建与类型检查通过，未单独计时；最终生成物一致性及类型结果另由完整 verify 核验 |
| 隔离未修代码副本，包目录：`node --test --test-name-pattern="partially committed\|confirmed failure to persist" test/host-mutations.test.mjs` | 同一最终回归用例 3 项均因原缺陷失败，约 1.9 秒：两类恢复始终 pending，首次意图写失败返回 pending 而非 rejected |
| 修复后包目录：`node --test test/host-mutations.test.mjs test/install-operations.test.mjs test/nacos-installation.test.mjs` | 20 项通过，约 3.3 秒；覆盖正常 HTTP 入口、管理视图恢复、只读核对、客户端后续写入、来源替换与文件变更拒绝、意图持续写失败及新 UUID 重试、读取失败与已提交意图的保守判定、卸载及热重载 |
| 包目录：`node --run verify` | 148 项全部通过，无失败或跳过；含 25 个生成文件一致性、类型检查及结构变异验证，测试约 94.3 秒、整体约 102.4 秒 |
| 根目录：`node --test packages/forge-enterprise-bundle/test/bundle-patch.test.mjs packages/forge-enterprise-bundle/test/package-shape.test.mjs packages/forge-enterprise-bundle/test/reflow.test.mjs packages/forge-engineering-bundle/test/skills.test.mjs tests/bundle-install-rehearsal.test.mjs` | 35 项通过、2 项跳过，约 0.7 秒；跳过 SDK/web 完整装卸演练，本机入口未识别可执行 DSH |
| 根目录：`pnpm check` | 约 75.6 秒后在工作区链接步骤因 Windows symlink `EPERM` 停止；随后仅在忽略的 `node_modules` 内补齐缺失目录 junction，未修改全局权限或检查器 |
| 根目录：`node --run check` | 生成物、类型、文档、仓库结构及技能检查通过；约 34.3 秒后在制品审计停止：IAM 与企业组合的 IAM bin 在 tarball 内为 0644。未进入全库单测阶段，不记全库通过 |
| 主线 `1ebfc5e` 隔离归档：`node scripts/check-bundle-tarballs.mjs` | 约 17.9 秒，同样仅上述两个 bin 执行位审计失败；确认该失败在相同主线基线存在，不放宽归档判据 |
| 根目录：`node scripts/dsh-version.mjs check` | 通过，约 1.8 秒 |
| 根目录：`node scripts/check-docs.mjs`、`node scripts/check-repo.mjs`、`git diff --check` | 文档同步后复核通过，合计约 2.8 秒 |

设计和 Nacos 契约同步回执与意图失败语义，根 README 的产品受众职责保持。整体制品验收保持待定；本轮未重新运行真实 CLI/SDK 兼容、完整桌面 GUI、企业 Nacos/IAM 或国产目标平台验收，不将本地 HTTP 与客户端控制器回归当作实机证据。

## 2026-11-25 主线集成复核

集成基线为 `aac6077`，18 个分支提交通过 `git rebase --force-rebase origin/main` 回放并由 `post-rewrite` 重新扫描、签名。保留主线品牌插件、图标资产、员工包品牌材料与发布上传修复；企业底座同时装配凭据、策略、IAM、品牌与技能管理五项成员，与研发套件按 id 合并为九行。Nacos 密码声明与 IAM client secret 声明保持独立，主线品牌回执未丢失。

修正冲突处理中测试期望的包名；安装演练的八行旧判据同步为九行，检查品牌与技能管理都属于底座且不串入研发层。用实际两层补丁执行原判据，两条检查均失败；修正后均通过。新增回归直接执行演练中的检查，缺少品牌、缺少技能管理、重复行、缺失研发行及两层串包均拒绝。独立工具链的既有闭包用例另发现制包说明链接到未随包交付的开发文档，改为标明源码位置；该用例修复前失败、修复后通过，未放宽断言或扩大归档内容。

本轮环境为 Windows，固定 Node 24.21.0 / pnpm 11.28.5，子进程 PATH 同步使用固定 Node。证据均为本地实现、合成配置及离线测试，不作为真实企业联调结论。

| 命令或范围 | 结果与耗时 |
|---|---|
| `pnpm install --frozen-lockfile --ignore-scripts` | 通过，约 4.5 秒 |
| `pnpm --filter @heluo/forge-plugin-skills-manager verify` | 142 项通过，无失败或跳过；测试约 97.1 秒、整体约 105.7 秒 |
| `node --run check:skills-manager` | 25 个生成文件与源码一致、类型检查通过，约 8.9 秒 |
| `node --test --test-reporter=spec packages/forge-enterprise-bundle/test/bundle-patch.test.mjs packages/forge-enterprise-bundle/test/package-shape.test.mjs packages/forge-enterprise-bundle/test/reflow.test.mjs tests/bundle-install-rehearsal.test.mjs` | 20 通过、2 跳过，约 1.0 秒；跳过 sdk/web 完整安装演练，本机测试入口未识别可执行 DSH |
| `node --test --test-reporter=spec --test-name-pattern='standalone toolchain includes Nacos rules runtime and packaging instructions' tests/release-public.test.mjs` | 原失败用例修复后通过，约 0.8 秒 |
| `node scripts/check-docs.mjs` / `node scripts/dsh-version.mjs check` | 通过；221 文件、94 份受控文档，约 1.7 / 1.3 秒 |
| `node scripts/check-repo.mjs` | 失败，仅 IAM bin 执行位检查报错，约 2.8 秒 |
| `node --run check` | 首步创建工作区符号链接因 Windows `EPERM` 停止，约 0.3 秒；不记全库通过 |

以下范围在 `aac6077` 的隔离源码归档中以相同工具链对照，逐项比较失败用例名称：

| `node --test --test-reporter=spec` 后的文件列表 | 本分支 | 主线基线 |
|---|---|---|
| `tests/build-employee-package.test.mjs tests/release-delivery.test.mjs tests/derive-brand-icons.test.mjs tests/upload-draft-release.test.mjs tests/desktop-shell-contract.test.mjs` | 73 项：43 通过、27 失败、3 跳过，约 5.5 秒 | 69 项：39 通过、相同 27 失败、3 跳过，约 4.3 秒 |
| `packages/forge-enterprise-bundle/test/bundle-patch.test.mjs packages/forge-enterprise-bundle/test/package-shape.test.mjs packages/forge-enterprise-bundle/test/reflow.test.mjs packages/forge-core-brand/test/config.test.mjs packages/forge-core-brand/test/package-shape.test.mjs tests/dsh-version.test.mjs` | 56 项：55 通过、1 失败，约 6.0 秒 | 55 项：54 通过、相同 1 失败，约 6.0 秒 |
| `tests/bundle-build.test.mjs tests/bundle-closure.test.mjs tests/bundle-verify.test.mjs tests/bundle-install-rehearsal.test.mjs`（增加演练判据回归前） | 81 项：75 通过、4 失败、2 跳过，约 26.8 秒 | 81 项：75 通过、相同 4 失败、2 跳过，约 25.3 秒 |
| `tests/private-bundle.test.mjs tests/private-bundle-boundary.test.mjs tests/init-enterprise-plugin.test.mjs tests/release-public.test.mjs`（说明链接修复后） | 141 项：104 通过、36 失败、1 跳过，约 45.0 秒 | 130 项：93 通过、相同 36 失败、1 跳过，约 61.3 秒 |

上述失败涉及 Windows 模式位、符号链接权限、缺少 `zip`、POSIX 路径夹具及品牌测试动态导入绝对路径的 ESM URL 格式；只确认所列范围未新增失败，不推断全库或其他平台通过。未重验真实 IAM/Nacos、宿主 SDK 兼容、完整桌面 GUI、员工 zip 及国产目标平台；main 的历史发布记录不作为本分支交付验收。设计与制包说明同步当前组合及归档边界，根 README 的产品受众职责不变。

## 2026-11-24 主线集成复核

最终集成基线为 `d96ab50`，在本地 rebase 保留新增桌面壳与统一员工包构建。统一构建的配置清单与发布 Environment 映射接入 Nacos 四项必填及可选超时，凭据首尾空格与字面引号保留；缺项及非法值拒绝，预览与元数据不含凭据值。`node --test --test-reporter=spec tests/build-employee-package.test.mjs tests/desktop-shell-contract.test.mjs tests/check-repo.test.mjs` 共 39 项，32 通过、7 失败（约 10.8 秒）；同基线隔离检出 37 项，30 通过、相同 7 失败（约 10.6 秒），逐项比对失败名称一致。失败为缺少 `zip` 及 Windows 配置文件模式位，不记员工 zip/桌面端验收通过。检查器单独回归 23 项通过（约 11.6 秒）。下列 `96fe261` 阶段所验插件及制包/安装实现、用例在第二次 rebase 后逐文件比对无变化，不重复计算其验证次数。

最终固定工具链 `pnpm install --frozen-lockfile --ignore-scripts` 通过（约 3.1 秒）；`node scripts/check-docs.mjs` 通过（221 文件、94 份受控文档，约 1.3 秒）；`node scripts/dsh-version.mjs check` 通过。`node scripts/check-repo.mjs` 仍仅报 IAM bin 执行位错误；固定 Node 且 PATH 同步后 `node --run check` 在首步工作区符号链接创建因 Windows `EPERM` 停止（约 0.5 秒）。企业服务、原生宿主 SDK 兼容、完整 GUI 和目标平台交付均未在本轮补验。

本轮以主线 `96fe261` 为对照，Windows、固定 Node 24.21.0 / pnpm 11.28.5。冻结锁文件安装（禁用安装脚本）通过，约 5.7 秒；插件 `verify` 142 项全部通过，测试约 94.9 秒。五文件制包/安装回归 169 项中 109 通过、56 失败、4 跳过，约 51.0 秒；主线隔离检出同范围 156 项中 96 通过、56 失败、4 跳过，约 47.7 秒。逐项比较失败名称完全一致，无新增失败；失败涉及 Windows 权限、符号链接与路径夹具，不能据此记为完整交付通过。新增凭据组合验证覆盖实际 tarball、制作器回执、安装器与旧 IAM 绑定兼容；补充三项定向验证通过，约 0.5 秒。企业补丁及版本集成 35 项通过，约 4.1 秒。构建/闭包/校验/装卸演练 79 项中 73 通过、4 失败、2 跳过，约 28.1 秒；失败涉及符号链接、执行位及 npm 路径，未另行逐项运行主线对照；跳过为未提供 DSH SDK/CLI。

文档检查、版本检查通过（约 1.2 / 1.1 秒）；仓库检查因 IAM bin 执行位失败（约 1.7 秒）。全量 `node --run check` 在首步工作区链接因 Windows `EPERM` 停止，后续阶段未运行。本轮不记全库通过，不代表真实企业 IAM/Nacos、桌面 GUI、目标平台交付或原生 SDK 兼容验收。

## 历史验证记录

2026-11-24 插件验证：Windows、固定 Node 24.21.0 / pnpm 11.28.5；写请求仅接受 `x-dsh-skills-manager: 1` 客户端标记。`pnpm --filter @heluo/forge-plugin-skills-manager verify` 142 项通过、零失败/跳过（测试约 98.9 秒，包含 25 个生成物一致性、类型检查与标记准入回归）；单插件实际 tarball 构建通过（31 文件，约 2.8 秒）。文档、版本检查通过；`check:repo` 仍因既有 IAM bin 执行位失败，不记全库通过。本轮未更新已安装实例或发布交付物，企业环境及目标平台未重验。 2026-11-24 包内凭据与制包规则补验：Windows，实际 Node 24.13.1 / pnpm 11.25.0（与固定 24.21.0 / 11.28.5 不同）。`node packages/forge-plugin-skills-manager/scripts/build.mjs` 成功；插件 `verify` 142 项通过（测试约 99.9 秒，含生成物、类型与结构/变异验证）。最终五文件回归（`tests/private-bundle.test.mjs`、`tests/private-bundle-boundary.test.mjs`、`tests/release-delivery.test.mjs`、`tests/init-enterprise-plugin.test.mjs`、`tests/release-public.test.mjs`）136 项中 85 通过、47 失败、4 跳过（约 45.2 秒）；隔离 HEAD 源码对照 131 项中 80 通过、相同 47 项失败、4 跳过（约 45.7 秒），无新增失败。失败涉及 Windows POSIX 600 权限、符号链接、发布路径及安装夹具，跳过为 POSIX shell 相关场景；不记完整交付通过。Nacos 定向 10 项通过（测试约 2.0 秒），覆盖两个公共 CLI 确认前拒绝缺配置/缺运行文件/旧文件、无插件不要求 Nacos 及工具链归档解压后的独立导入；Windows CLI 该项仅对合成配置文件模拟 POSIX 模式位，不作为权限验证。README 与随包说明 17 个本地链接/锚点独立核验通过。本次合成验证覆盖正式制包四项必填、缺项拒绝、HTTP 无开关、包内标量实际登录、旧公版运行文件不匹配拒绝、账号密码原值、显式不完整配置禁止回退、轮换/撤销缓存与安装器限定例外及矛盾元数据声明拒绝；不代表真实企业 IAM/Nacos、完整员工 zip 或目标平台验收。`pnpm check` 在生成物/类型/文档通过后因 IAM bin 执行位失败停止（约 9.4 秒）；不记全库通过。单插件 tarball 构建及独立 manifest 核验通过（31 文件，约 13.3 秒）；发布源码/配套工具扫描 2 项通过（测试约 4.9 秒；源码归档读取 HEAD，配套工具读取工作区）；本次 24 个改动文件另行扫描通过。公共 Skill 与 SOP 相对 HEAD 无修改，文档/版本检查通过。本轮未读取真实企业凭据，未发布；提交状态以 Git 记录为准。下列历史实测不作为本版包内凭据方案的证据。 2026-11-18 main 集成补验：Windows、固定 Node 24.21.0 / pnpm 11.28.5；保留主线企业底座与研发套件独立分发，正式交付 Skill 归研发套件，双包共存按 id 合并为八行。`pnpm install --frozen-lockfile --ignore-scripts` 通过（约 5.8 秒）；八文件集成回归 96 通过、2 跳过（约 25.6 秒），跳过项为缺少 PATH 中 `dsh` 的 sdk/web Loader 演练；两包构建及独立制品校验通过（约 11.4 秒）。`verify-host.mjs` 使用真实本机 CLI、隔离 profile 与合成 Nacos，11 项 HTTP/重启/热禁用/卸载检查通过（约 124.3 秒），不代表双包完整装卸或企业环境联调。全库 `pnpm check` 静态阶段通过；4353 项测试中 4253 通过、68 失败、32 跳过（整体约 321.5 秒），其中 PATH 键名集成断言已修复并单独回归 20 项通过（约 0.9 秒）；其余失败涉及 Windows 路径、权限、符号链接与发布夹具，未逐项对照 main，不记全库通过。当前用户预览未更新。2026-11-18 市场下载状态补验：Windows、固定 Node 24.21.0 / pnpm 11.28.5；`node scripts/build.mjs` 通过，`node --test test/nacos-download-state.test.mjs test/nacos-installation.test.mjs spec/nacos-ui.case.mjs` 的 32 项定向测试通过（约 1.7 秒），覆盖重入/重挂载、同名来源隔离、版本变化、全局与项目、登记子目录与 Windows 路径大小写、本地修改、移除及回收恢复、待确认与不可核验、记录损坏及未知异常传播；列表投影不额外下载 ZIP。`pnpm --filter @heluo/forge-plugin-skills-manager verify` 的 123 项顶层测试通过（测试约 89.1 秒，包含生成物一致性、类型检查、保留回归及结构/变异检查）；登记子目录及 Windows 路径匹配另由上述定向用例覆盖。生成物已更新，未重新打包或更新当前用户预览；实际浏览器、企业 Nacos/IAM 与目标平台未补验。 2026-11-18 预览版环境变量接入补验：Windows、固定 Node 24.21.0 / pnpm 11.28.5；`node scripts/build.mjs` 生成 24 个运行文件（约 1.6 秒）；`node --test test/nacos-credentials.test.mjs test/nacos-installation.test.mjs spec/nacos.case.mjs` 的 26 项定向测试通过（约 1.5 秒），`pnpm --filter @heluo/forge-plugin-skills-manager typecheck` 通过（约 6.0 秒）；`pnpm --filter @heluo/forge-plugin-skills-manager verify` 的 120 项顶层测试通过（约 97.9 秒，含生成物一致性、类型检查、完整保留回归及 89 项结构/变异测试）。覆盖默认及自定义环境变量、缺失/空白值拒绝且零网络、原值保留、凭据移除阻止旧令牌复用、账号密码轮换重新登录、无 credentials 服务的实际 Cordis 装载及错误体脱敏。`buildBundle` 构建独立 30 文件及企业组合 173 文件制品（合计约 5.8 秒）；`node packages/forge-plugin-skills-manager/scripts/verify-host.mjs <installed-dsh-cli.js> <tarball>` 分别在真实 DSH CLI 0.2.2-rc.1 下完成 11 项 HTTP 验收（约 57.6 / 59.9 秒），合成账号仅经验收子进程环境注入，仿 Nacos 校验实际登录表单。`pnpm check:docs`、`pnpm check:repo`、`pnpm check:version` 通过（约 1.9 / 2.4 / 2.3 秒），`git diff --check` 通过。仅验证技能管理器及直接组合路径；当前用户预览未重新安装，企业 Nacos/IAM、国产平台及完整桌面 GUI 未验；P8 受信存储的环境变量临时例外仅适用预览版。 此前 Host 凭据版补验（2026-11-18，不能作为当前环境变量版验证结论）：固定 Node 24.21.0 / pnpm 11.28.5、Windows 下，`pnpm --filter @heluo/forge-plugin-skills-manager verify` 的 120 项顶层测试通过（约 95.2 秒，含生成物一致性、类型检查、完整保留回归与 89 项结构/变异测试）；覆盖普通写入响应丢失和只读核对、跨组件重挂载、刷新失败不展示旧成功、卸载与热重载交叠、未知异常注入、凭据撤销和轮换。使用 `buildBundle` 构建独立 30 文件及企业组合 173 文件制品，分别在真实 DSH CLI 0.2.2-rc.1 的新临时 HOME/profile 下完成 11 项 HTTP 验收（约 56.2 / 60.0 秒）；额外验证普通本地写入丢弃响应后回执成功及变更请求重放拒绝。合成账号经实际 Host credentials 写入和解析，未使用环境变量提供 Nacos 秘密；Nacos 服务为合成夹具。当前用户预览未重新安装；未验真实企业权限、国产平台与完整桌面 GUI，不承诺跨进程幂等。此前隔离验收：Windows、固定 Node 24.21.0 / pnpm 11.28.5 下插件 `verify` 的 36 项顶层测试通过（约 83.8 秒，含生成物一致性与类型检查）；真实本机 DSH CLI 0.2.2-rc.1 分别安装独立 30 文件制品与企业组合 173 文件制品，各 10 项 HTTP 验收通过（约 46.2 / 48.5 秒）。覆盖已认证路由及匿名拒绝、未登记和禁止目标拒绝、正式技能重名保护、完整资源与默认禁用、丢弃成功响应后的只读回执及零重复下载、pending 同目标拒绝、并发启停/备注/分类/入口写入、重启恢复和未知回执 pending、同一宿主进程内禁用清理与重新启用、离线卸载保留技能/策略/备注；本轮仅验收 skillmanager 及直接组合链路，不代表其他企业插件完整功能通过。验收脚本为 `packages/forge-plugin-skills-manager/scripts/verify-host.mjs`，每次使用新临时 HOME/profile 和合成 Nacos，不读取用户默认配置；未验真实企业 Nacos/IAM、国产平台及完整桌面 GUI，不承诺跨进程幂等。此前整改记录：2026-11-18 本机 Windows：插件 `verify` 的 36 项顶层测试通过（约 2 分钟，含生成物一致性与类型检查）；本轮界面定向 23 项通过（约 1.3 秒），企业补丁、组合包构建/闭包/校验及正式技能集成 74 项通过（约 22.3 秒）；30 文件独立 tarball 完成离线安装及 Host 入口导入（约 4 秒），不等于真实 DSH profile 安装。本轮全库 `pnpm check` 静态阶段通过，3827 项测试中 3710 通过、85 失败、32 跳过（测试约 206.6 秒）；失败位于未修改的 IAM、发布工具及 Windows 路径/权限等用例，未运行基线对照，不能据此认定全属既有失败。实际 Node 24.13.1 / pnpm 11.25.0 与仓库固定 24.21.0 / 11.28.5 不同。回执不保证跨进程幂等，该轮未重验企业环境、目标平台及真实宿主；真实 CLI 补验结果见前述记录。历史证据：2026-11-17 本机 Nacos 3.2.3 只读查询确认 namespaceId/downloadCount 字段；orderBy=download_count、pageSize=1 的三页查询返回次数 22、17、14，验证先排序后分页；Nacos/界面定向 33 项通过（约 1.2 秒），插件 verify 20 项顶层测试通过（约 115 秒，含生成物一致性及类型），组合构建/闭包/校验与正式技能集成 69 项通过（约 27 秒）。实际源码组件配合合成数据及原语替身，在本机 Chromium 的 564px/864px/300px 容器与深浅主题下无横向溢出、详情按钮均在卡片内，长命名空间省略；该布局矩阵使用合成页面。另在本机 DSH 0.2.2-rc.2 企业组合的隔离 web 预览中，通过开发覆盖加载本轮全部生成物，实测浏览器卡片显示 public 命名空间和 22、17、14 次下载，Host 列表与前端降序一致；未重新打包发行制品，不代表企业环境联调。2026-11-17 未使用代码清理后，固定 Node/pnpm 下插件 `verify` 的 20 项顶层测试通过（约 99 秒，含完整本地管理与 Nacos 回归），正式技能保护及组合包构建/闭包/校验 69 项通过（约 25 秒）；旧布尔入口配置读取及 HTTP 兼容回归通过。2026-11-17 本机 Windows、固定 Node/pnpm：插件 `verify` 的 19 项顶层测试通过（测试约 115 秒，含完整保留回归）；UI/结构定向 33 项通过（约 2.3 秒），正式技能保护、组合包闭包/构建/校验及企业包定向集成 118 项通过（约 27 秒）。全库 `pnpm check` 的生成物/类型/文档/仓库/版本/制品静态阶段通过；3811 项测试中 3713 通过、66 失败、32 跳过（整体约 361 秒），失败涉及 Windows 路径/权限/软链及发布夹具，不记全库通过。企业组合 web 调试环境采用客户端开发覆盖，默认 564px 面板完整显示三个本机 Nacos 3.2.3 演示技能、864px 容器双列、深浅主题、回车搜索/清空、Tab/Esc 通过；390px 窄窗口与合成长名称/长 Markdown 无横向溢出，标题/操作固定，原始 HTML 和图片不执行/加载。真实本机 Nacos 全局下载保持禁用、定位及重开折叠分组通过；项目下载定位与已完成下载后列表刷新失败提示使用浏览器临时响应夹具，未写入用户默认工作区。宽面板与长正文亦为浏览器夹具。独立/企业 tarball 离线安装、资源下载与显式启停/卸载保留文件通过；实际桌面 SDK `0.2.2-rc.2` 的 Cordis/SkillRegistry 装载与路由清理通过（连接/会话为合成夹具），目标 SDK 按根 `.dsh-version` 管理。未验企业 Nacos、个人权限、三目标实机、完整桌面 UI 与七行企业能力真实联调
