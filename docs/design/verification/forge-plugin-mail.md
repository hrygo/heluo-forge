# 小原邮件实现与验证记录

设计规格见[小原邮件（Zy-Mail）DSH 原生集成与重构规划方案](../xiaoyuan-mail-native-integration.md)（`CORP-DSH-DESIGN-040`），跟踪 Epic [#1311](https://github.com/hrygo/heluo-forge/issues/1311) 及子任务 [#1312](https://github.com/hrygo/heluo-forge/issues/1312)、[#1320](https://github.com/hrygo/heluo-forge/issues/1320)、[#1409](https://github.com/hrygo/heluo-forge/issues/1409)、[#1430](https://github.com/hrygo/heluo-forge/issues/1430)，并涵盖已合入 `main` 的 [#1408](https://github.com/hrygo/heluo-forge/issues/1408)（本机受控附件存储库与流式文件动作）、[#1407](https://github.com/hrygo/heluo-forge/issues/1407)（Office/CSV/Markdown 只读预览与多附件 ZIP 打包）与 `#1429`（M0-B/FTS5/DSH 槽位兼容可复跑探针脚本）。

本页严格区分离线单测、本地模拟预览与真实企业环境实机验收；未在真实企业 IAM、真实 Coremail XT5 及真实桌面宿主完成取证前，不宣称已联调或生产就绪。

## 固定代码基线

离线验证日期：2027-01-01；代码基线：`origin/alpha`（`5c67f1ec8`，含已合入 PR `#1484`、`#1485`）及当前分支 `feat/1311-mail-resources-and-decisions`（`040D-Q2` 默认不限附件总缓存配额、`Q6` `dsh-resource://mail/*` 跨插件只读客户端资源协议、`040G-Q2/Q7` 企业预设守卫与已拍板裁决入档；SQLite `schema_version = 13`，共 33 张 `STRICT` 表 + 26 条索引）；仓库锁定 DSH 基线：`.dsh-version` `0.4.0-rc.2`；验证 Node：`v24.22.3`。

## 已执行离线证据

| 验证面 | 复跑命令 | 实际结果 | 说明 |
| --- | --- | --- | --- |
| 共享 UI 基座单测 | `pnpm --filter @heluo/forge-ui test` | `25/25` 通过（`0` 失败，`0` 跳过，`0.16s`） | 覆盖 `EscapeStack`、`useModalFocus`/`useInlineConfirm` 栈路由、`isImeEvent`、`aria-labelledby` 稳定 ID 与视口单位/双边框/对比度守卫 |
| 邮件插件全量单测 | `pnpm --filter @heluo/forge-plugin-mail test` | `319/319` 通过（`0` 失败，`0` 跳过，`5.73s`） | 含 F1–F8、附件默认折叠/失败芯片收敛/OOXML 下载修复、`040D-Q2` 不限总缓存配额、`Q6` `dsh-resource://mail/*` 资源协议（`mail-resources.test.mjs`）、`officeKit` 取消/错误码修复、`全屏` 右栏异步挂载竞态修复、`localReadOnly` 零 `409` 振荡修复、`MailEmbeddedChatPane` 窄屏抽屉+`bridge` 单测、F24–F25、F28–F30 及 Stitch 30 屏对齐回归 |
| 企业底座预设守卫单测 | `pnpm --filter @heluo/forge-enterprise-bundle test` | `105/105` 通过（`0` 失败，`0` 跳过，`0.35s`） | 含 `040G-Q2/Q7` 守卫（禁止在企业基础补丁停用 `action-cards`、`client-ui-action-cards`、`user-questions`、`ui-user-questions`、`tool-ask-user` 与 `resources`） |
| 桌面壳 Coremail 契约与探针单测 | `node --test services/forge-desktop/test/coremail-*.test.mjs tests/mail-attachment-contract.test.mjs tests/mail-m0b-probe.test.mjs` | `44/44` 通过（`0` 失败，`0` 跳过，`1.13s`） | 历史基线结果（PR #1478，覆盖 `coremail-channel`、`coremail-controller`、`coremail-http-proxy`、`coremail-file-actions`、`coremail-login`、高危扩展名守卫与 M0-B 探针脚本） |
| 变更日志与 UI 注册表门禁单测 | `node --test tests/changelog.test.mjs tests/pr-ready.test.mjs tests/ui-registry.test.mjs` | `34/34` 通过（`0` 失败，`0` 跳过，`1.56s`） | 覆盖 `resolveDefaultPrBase` 对 `origin/alpha` 派生分支的正反例、`check-pr --worktree` 预检及 `UI_REGISTRY` 全包守卫 |
| 会议插件生成物与单测（`@heluo/forge-ui` 下游） | `pnpm run check:meeting && pnpm --filter @heluo/forge-plugin-meeting test` | `96/96` 通过（`0` 失败，`0` 跳过，`0.43s`） | 历史基线结果（PR #1478，验证 `@heluo/forge-ui` 调整零破坏） |
| 跨年硬编码单测修复 | `node --test packages/forge-plugin-experts/test/routes.test.mjs services/forge-desktop/test/shell-first-run.test.mjs` | `66/66` 通过（`0` 失败，`0` 跳过，`0.56s`） | 历史基线结果（PR #1478，消除 `2027-01-01` 跨年导致的 3 例既有硬编码时间戳过期失败） |
| 常驻上下文 FinOps 门禁 | `pnpm run check:context` | 通过（`office=6189 dev=6189`，`Baseline vs PR Delta: office=0 dev=0`） | `@heluo/forge-plugin-mail` 的 7 个只读工具与 `xiaoyuan-mail` Skill `SKILL.md` frontmatter 零增量漂移（`changed items: 0`） |
| 前端生成物一致性与类型检查 | `pnpm --filter @heluo/forge-plugin-mail check` | 通过 | `4 generated files match source`，TypeScript 零错误 |
| 全仓门禁与全量单测 | `DSH_INSTALL_REHEARSAL=0 pnpm check` | `9881/9897` 通过（`0` 失败，`16` 跳过，`1m59s`） | 含 `check:static`（含 `check:mail`、`check:docs`、`check:repo` 品牌词与路径守卫、`ui-registry`、`check:context`、`check:changelog` 与 `check-pr-local` 识别 `origin/alpha` 基线及本分支 `changelog.d/` 碎片）与全量 `test:unit`（`104.41s`）；本机按 `DSH_INSTALL_REHEARSAL=0` 隔离执行 |

## 本地模拟与双主题预览证据（非企业实机）

- 本地预览台 `packages/forge-plugin-mail/dev/serve-preview.mjs`（使用 `previewAddr` 合成占位地址以符合敏感扫描规则）覆盖亮暗双主题、`1216px` / `1056px` / `480px` 三档宽度下的对话宿主（含四态 `MailSendLifecycleCard` 与 `QuickOverlay`）、收发箱、阅读器、并排写信抽屉、晨报与规划、今日聚焦、邮件待办、全局检索、知识与规则/模板及设置页。
- 第二轮硬刷新双主题浏览器复核结果：`consoleErrors = []`、`pageErrors = []`，6/6 项缺陷复核通过（`GlobalSearchModal` 零崩溃打开与 `含附件` 筛选/预览栏、`480px` 邮件待办与今日聚焦换行铺宽、`1056px`/`1216px` 并排写信抽屉右侧 `收起` 按钮无裁切、阅读器发件人地址胶囊（`<发件人占位地址>`）与 `查看 DOP`/`查看 Gitee` 芯片无裁切、`1056px`/`1216px` 知识卡片原信溯源落于右侧第 4 列、浅色待办圆勾选框对比度/列表隐藏复选框 `pointer-events`/顶部 Toast 避让），复核后已终止预览进程且 `4179` 端口无残留监听。
- 轻微观察项：Toast 激活期间在 480px 预览台折行开发栏下会与第二行重叠，且短时覆盖抽屉副标签行，不遮挡 `晨报与规划` 标题与正文操作。
- 本机模拟 IAM（`run-installed-mock-iam.mjs`）仅用于核验桌面测试包与模拟网关交互链路，未携带真实企业 `plugin.mail.webmailUrl` / `plugin.mail.emailDomain`。
- **证据边界**：上述本地模拟预览与模拟 IAM 记录**不替代**真实企业 IAM、真实 Coremail XT5 或真实桌面宿主实机验收。

## 附件默认折叠与 Coremail 下载根因修复（2027-01-01）

- **根因 1（主因，直接导致 `.docx`/`.xlsx`/`.pptx` 必然下载失败）**：`packages/forge-plugin-mail/src/transport/host-coremail.mjs` 原先用 `status === 202 || ctLower.includes('xml')` 一刀切拦截响应头，而所有 OOXML Office 文档 MIME（如 `application/vnd.openxmlformats-officedocument.wordprocessingml.document`）与 `image/svg+xml`、合法 `.xml` 附件均含 `xml` 子串，导致下载完成或收到头后即删临时 `.part` 并报 `下载失败`。现已改为精确匹配 `text/xml` / `application/xml` 且非附件 `Content-Disposition` 且命中 Coremail XML 错误信封才拦截，同时补齐 RFC 5987 `filename*=` 识别与 JSON 错误码收窄（仅拦截 `FA_`/`S_` 前缀或已知会话/未找到码，避免误杀业务 `.json` 附件）。
- **根因 2（可靠性）**：为 `mbox-data` 可重试瞬时故障（`429`/`5xx`/`HTTP_NETWORK_ERROR`/`HTTP_TIMEOUT`）补齐同会话 `mbox:getMessageData` 回退与有界退避重试（默认 `[400, 1000] ms`，可经 `AbortSignal` 即时中断），不重试会话失效、未找到或超限错误。
- **根因 3（文件名与重试状态机）**：`packages/forge-plugin-mail/src/domain/attachment-store.mjs` 将 `sanitizeCacheFileName` 由 UTF-16 120 字符改为按 Unicode 码点限 **UTF-8 180 字节**（保留扩展名并剥离尾部点/空格），规避长中文附件触发 `ENAMETOOLONG`；`prepareAttachment({ wait: false })` 在入队前同步将 `pending`/`failed` 置为 `downloading` 并清空 `error_code`（消除点「重试」仍返回旧 `failed` 导致界面卡死）；`recoverOnStartup()` 自动将瞬时 `TRANSPORT_UNAVAILABLE`（及空错误码）的 `failed` 行复位为 `pending`（保留 `NOT_FOUND` 与 `INVALID_INPUT`）。
- **默认折叠交互**：`Reader.tsx` 与 `MailRightPane.tsx` 附件栏默认收起（`aria-expanded="false"`），折叠态单行展示图标、数量、总体积、聚合状态徽标（`已锁定`/`下载中 N`/`N 个失败`/`N 个云端已删除`/`已就绪`）及 `展开`/`收起` 提示，并保留 `预览全部`/`打包下载`；切换邮件自动收起；新增 `:hover` 规则均包裹于 `@media (hover: hover)` 并复用现有设计 token。
- **验证证据**：本地预览台 `http://127.0.0.1:4179/` 亮/暗双主题、`480px` 窄屏、展开/收起及切信自动收起全部通过（`0` 控制台错误、`0` 页面错误）；真实企业 Coremail XT5 下载 `.docx`/`.xlsx`/`.pptx` 及桌面壳 `.app` 原生文件动作仍需在重打安装包后实机复验。

## F1–F8 原生融合整改与 DSH `0.4.0-rc.2` 隔离实机验收（2027-01-01）

依据《小原邮件 DSH 原生融合最终方案与原生拓展点清单》（`docs/engineering/reviews/2027-01-01-xiaoyuan-mail-final-plan.md`，本地评审稿）§2 与 §5 验收矩阵，在临时隔离 `DSH_HOME`（模拟 `iam`/`policy` 与 `FakeTransport`，已停服并销毁沙箱且 `4399` 端口无残留监听）及真实 `app.asar` 内 `dsh-tools@0.4.0-rc.2` 上完成定向验证；**上述结果不替代真实企业 IAM、真实 Coremail XT5 或真实桌面壳 `.app` 实机验收**：

| 编号 / 场景 | 整改摘要 | 离线 / 真实 `0.4.0-rc.2` 隔离实测结果 | 备注与边界 |
| --- | --- | --- | --- |
| F1（P1）：IAM 联动清理 | Host 改用 `iam.watch(signal)`（移除不存在的 `iam/signed-out`、`iam/session-changed`）；Client 订阅 `EventSource('/api/forge-iam/events')` 并配 4 级有界退避重连及在途请求中止 | **通过**：`dsh --profile web` 中 `emp-a` 初始 `GET /mail/v1/bootstrap` `200 connected`（未读 `1`）；外部触发 `sign-out` 后 Host 即时复位并返回 `401 IAM_DENIED`，打开的「小原邮件」页面免刷新/免点击即时清屏并显示禁用登录引导与红色告警；切至 `emp-b` 后返回 `200 needs-login`（`unreadCount: null`），页面自动恢复为 `emp-b` 占位地址匹配卡片，零 `emp-a` 数据残留 | `Q1`（`/api/forge-iam/events` 长期跨插件契约）待 IAM 团队确认；真实企业 IAM 联调仍待验 |
| F2（P2）：设置入口与右栏 API | 改用 `ctx.inject(['settingsNavigation'])` + `open({ section })`；右栏改用 `openTab`、`openTabIn`、`isExpanded`、`toggleExpanded`、`active`、`hide` 与聚焦镜像对齐 | **部分通过（核心路径实测通过）**：真实 `0.4.0-rc.2` 浏览器实测点击「小原邮件」头部齿轮 `设置` 直接打开 DSH 设置弹窗并定位到 `小原邮件设置` 分区；在会话内点击 `打开小原邮件伴读栏`（`openTab`）展开右栏并切到 `小原邮件` 页签，`1440×900` 下再次点击 `收起伴读`（`toggleExpanded()`）可一键收起并复展，从 `开始` 页签切回亦正常；无 `toggleTab`/`closeTab` 调用 | 无头 webview 下 `POST /api/directoryPicker/pick` 返回状态 `0`，无法新建第二个会话，故跨会话 `openTabIn` 仅完成单测与源码契约核验；另记录轻微 UI 观察：`650px` 窄屏右栏全屏遮挡顶部 `收起伴读`、`1440×900` 三栏窄右栏内标题竖折且 `按会话隔离草稿` 略裁切；`Q2` 待平台确认 |
| F3（P2）：工具执行契约 | 7 个工具接入 `tool-schema-validator.mjs`（前置 `INVALID_ARGS` 校验）、贯穿 `exec.signal` 至 `hydrateMessageBodyIfNeeded`/`transport.readMessage`/`rawCoremailRequest`、6 个纯查询工具按入参校验声明并行安全（`forge_mail_read_context` 保持排他）、具体 `oneOf` 输出 schema | **通过**：经随包 Electron（`v24.22.3`）真实导入 `app.asar` 内 `cordis` 与 `dsh-tools@0.4.0-rc.2` `ToolsService` 实测：`7/7` 通过 `assertObjectJsonSchema`/`assertSupportedJsonSchema`/`register`；非法入参在 `gateAccess` 前抛 `INVALID_ARGS` 且与宿主 `validateJsonSchemaValue` 一致；`6` 工具 `parallel`、`forge_mail_read_context` `exclusive`；`exec.signal` 中止 `transport.readMessage` 并重抛 `AbortError`；**探针捕获并就地修复真实缺陷**——`src/domain/search.mjs` 中 `appliedFilters.unreadOnly` 与 `hasAttachment` 由 `undefined` 收敛为 `null`（满足 `0.4.0-rc.2` lossless-JSON 要求，已补回归测试）；`7/7` `ok:true` 与 `7/7` `ok:false (IAM_DENIED)` 输出校验 `0` 违例 | 未打入第二份 `dsh-tools` 副本；不依赖 `timeoutMs` 自动生效；`Q3` 待打包团队裁决 |
| F4（P2）：Schedule 真实语义与任务 ID 持久化 | 新增 SQLite v12 `STRICT` 表 `mail_daily_schedule` 持久化 `schedule_id`；`list()` 分页枚举（limit `100`、最多 `20` 页）；旧任务迁移严格同时匹配账号后缀标题与完整只读提示词；读取真实 `lastDelivery`/`history.records`/`executionActive` 并移除 `lastRunAt`/`lastRunStatus` | **通过**：真实 `dsh 0.4.0-rc.2 --profile web` 中先创建同名用户任务 `小原邮件每日晨报`，再经 `PUT /mail/v1/briefing/schedule`（带 `x-heluo-mail: 1`）创建并落库 `schedule_id`；无 `x-heluo-mail: 1` 的写请求被 `403 IAM_DENIED` 拒绝；`POST /run` 后 `GET` 返回真实 `lastDelivery`（含 `scheduledAt`/`deliveredAt`/`messageId`/`targetSessionId`）与 `executionActive: true`；`DELETE` 后 `mail_daily_schedule` 清空且同名用户任务完好保留 | `040J-Q2` 模型配额确认及 `.dsh-version` 切至 `0.4.0-rc.2` 的全宿主回归仍待跟进 |
| F5（P2）：`zymail` 动态冲突 | `ctx.inject(['zymail'])` 动态驱动统一 `syncToolsAndSkillRegistrations()`，冲突出现即时注销 7 工具与 Skill、消失后幂等恢复 | **通过**：真实 `dsh 0.4.0-rc.2 --profile web` 动态挂载/卸载 `zymail` 服务时，活跃 `forge_mail_*` 工具数按 `7 → 0 → 7` 精确切换且无重复注册；`web` profile 检测到 `dsh-hmr` 已加载（默认 `root: []`），未启用 HMR 的 profile 仍需重启以使磁盘插件增删生效 | Skill 计数受探针侧 `provider.id` 字段读取方式限制未计入数字，单测已断言 Skill `1 → 0 → 1` 与重注册次数 `2` |
| F6 / F8（P3）：单一工具名与无用声明清理 | 新增 `src/shared/tool-names.json` 供 Host/Client 共享；移除 `dsh.client.inject` 与 `scripts/build.mjs` 中的 `@deepseek-ai/dsh-client-ui-primitives` 声明及对应类型桩 | **通过**：构建生成物一致，`client-shape` 与 `dsh-native-f1-f8` 单测验证无死引用（`iam/signed-out`、`iam/session-changed`、`toggleTab`、`closeTab`、`openSection` 在 `src/` 零命中） | 未重命名既有 7 个工具，常驻上下文增量保持 `office=0 dev=0` |
| F7（P3）：中文单语界面 | **产品范围决定（`Q10`），非代码缺陷**：小原邮件界面维持中文单语，不视为本轮缺陷 | 记录留档 | 若后续要求多语言，另立完整本地化需求覆盖全部文案、字典、类型与布局回归 |

## 本机锁定运行时探针参考（2026-12-30，可复跑脚本已随 `#1429` 入库）

以下结果均在隔离临时 `DSH_HOME` / 内存 SQLite / 只读 `app.asar` 扫描中采集；**配套可复跑探针脚本 `scripts/probe/run-mail-m0b-probe.mjs` 已随 `#1429` 合入 `main`，本机参考版 `0.4.0-rc.2` 已与 `CORP-DSH-PLAN-052` V1.2.0 / `#1385` 批准目标一致，但在仓库 `.dsh-version` 切换至 `0.4.0-rc.2` 并完成全宿主回归前，本节仅作本机参考记录，不构成已闭合门禁证据**，也不替代真实企业 IAM 或 Coremail XT5 联调：

| 探针项 | 目标运行时 | 复跑入口 | 关键实测结果与性质标注 | 对应结论 |
| --- | --- | --- | --- | --- |
| `040D-Q1`：`node:sqlite` `ENABLE_FTS5` + `trigram`（`5,000` 封合成邮件） | 随包 Node `v24.22.3` | `node scripts/probe/run-mail-m0b-probe.mjs --fts5 --json` | 含 `ENABLE_FTS5`；建索引 `26.38 ms`；4 字中文短语查询 `20 hits / 0.13 ms`；ASCII 单号查询 `1 hit / 0.17 ms` | 本机参考通过；企业真实大邮箱实测待验 |
| `040D-Q1`：`node:sqlite` `ENABLE_FTS5` + `trigram`（`5,000` 封合成邮件） | 随包 Electron `44.11.5`（Node `v24.22.3`） | 同上（经随包 Electron `ELECTRON_RUN_AS_NODE=1` 运行） | 含 `ENABLE_FTS5`；建索引 `24.8 ms`；4 字中文短语查询 `20 hits / 0.11 ms`；ASCII 单号查询 `1 hit / 0.17 ms` | 桌面主进程与 Node 运行态本机参考一致 |
| `040J-Q1`（M0-B）：`ctx.schedule` + `sessionController` 活探针（`--profile web`） | 锁定基线 DSH `0.3.0-rc.2`（随包嵌入 CLI） | `node scripts/probe/run-mail-m0b-probe.mjs --app <app> --json` | `6/6` 方法（`create`/`list`/`view`/`edit`/`run`/`history`）与 `sessionController`/`llm`/`tools`/`skills`/`webServer` 就绪；`weekly`（周一至周五 `Asia/Shanghai`）→ `view` → `edit`（`expectedUpdatedAt` 暂停改 `daily`）→ `delete` → `schedule_not_found` 全通；`target: { kind: 'new_once' }` 预留会话成功；`sdk` profile 无 `sessionController` 预期拒绝建新会话 | **设计推断（非实测）**：经 `ctx.schedule` 投递专属会话调用 `forge_mail_briefing` 可复用企业 IAM 与受管模型策略，但会话内调用仍消耗企业受管模型配额（纳入 `040J-Q2`） |
| `040J-Q1`（M0-B）：`ctx.schedule` + `sessionController` 活探针（`--profile web`） | 本机参考版 DSH `0.4.0-rc.2`（对齐 `PLAN-052` V1.2.0 批准目标；`.dsh-version` 尚未切换） | `node scripts/probe/run-mail-m0b-probe.mjs --dsh <dsh> --json` | `6/6` 方法、`weekly → paused daily → deleted → schedule_not_found` 与 `new_once` 预留会话均通过 | 本机隔离探针与批准目标版本一致；待 `#1385` 切换锁定基线至 `0.4.0-rc.2` 后纳入全宿主回归 |
| `040J-Q1`：公开 OS 桌面通知服务探测 | DSH `0.3.0-rc.2` / 参考版 `0.4.0-rc.2` | `inspectAsarMailCompatibility` | 两版 `app.asar` 均未提供公开 `new Notification` / `showNotification` 插件服务 | 省略原生 OS 桌面通知，不依赖私有 API |
| `040B-Q1`：外层 CSP 响应头静态核验 | `services/forge-desktop/src/shell/window-controller.mjs` 与两版 `dsh-web-server` | `inspectAsarMailCompatibility` | 桌面壳启用 `sandbox: true, webSecurity: true`；两版 `dsh-web-server` 均未注入阻断 `sandbox=""` `srcdoc` iframe 的外层 CSP 响应头 | 本地侧参考无阻断；真实桌面宿主呈现仍待目视验收 |
| `#1385`：17 项客户端槽位/关键 API 兼容扫描 | DSH `0.3.0-rc.2` → 参考版 `0.4.0-rc.2` `app.asar` | `inspectAsarMailCompatibility` | `17/17` 全部命中（`missingSlots: []`），覆盖 `sidebar.panellist`、`sidebar.panellist.trailing`、`settings.section`、`settings.section.icon`、`conversation.input.left`、`conversation.composer.dock`、`shell.overlay`、`sidebar.right.pane.tab`、`sidebar.right.pane.tab.title`、`sidebarRightTabs`、`tool.call.toolview`、`presentationMeta`、`conversation.chat.turnTail`、`uiConversation`、`requestDraftInitialization`、`captureInsertion`、`selectPanel` | 本机扫描与批准目标版本一致；待 `CORP-DSH-PLAN-052` / `#1385` 切换锁定基线至 `0.4.0-rc.2` 后完成全宿主回归 |

## F28–F30 默认工作区「小原邮件WS」与页内原生嵌入式小原伴读栏（2027-01-01，离线验证）

基于 `origin/alpha`（`.dsh-version = 0.4.0-rc.2`）实现，**真实桌面宿主 `conversation.content`（`variant: 'embedded'`）视觉与交互及真实企业 IAM/Coremail 实机联调仍待验**：

- **默认工作区「小原邮件WS」**：默认目录 `<Documents>/xiaoyuan-work/xiaoyuan-mail-ws`（符合仓库品牌词规范）；`apply()` 与 `GET /mail/v1/workspace` 遵循 P12 零写入/零建目录；`POST /mail/v1/workspace/ensure` 单飞惰性创建；侧栏用户改名实时保留；删除后状态持久化为 `deleted_by_user` 且不自动重建，仅经 `POST /mail/v1/workspace/recreate` 显式恢复；目录更新走 `workspaceRegistry.environments.setResources`；`open-directory` 忽略客户端路径；`PUT /mail/v1/briefing/schedule` 通过 `target.create.workspaceId` 绑定该工作区。
- **页内原生嵌入式小原伴读对话栏**：`main` 声明会话级子槽位 `forge.mail.embedded.conversation` 并调用 `renderFactorySlot('conversation.content', { variant: 'embedded', ... })`；`embeddedChatBridge.retainSession()` 原样透传含 `.binding` 的原始 `SessionReference` 并以 `WeakSet` 保证幂等单次 `release()`；`MailMain` 卸载无条件复位 `embeddedHostProvidersReady = false`；IAM 登出即时释放引用并清空状态；`conversation.hero.workspace.mark` 严格限定于 `小原邮件WS` 绑定会话；`embeddedChatEnabled: false` 时回退 `uiWorkspace.openWorkspace(wsId)`；`openTabIn` 仅信任宿主权威 `TabId | undefined` 返回值。
- **SQLite `v13` 迁移与设置页**：新增 `STRICT` 表 `mail_workspace_binding` 与 `mail_message_session`（及索引 `idx_mail_message_session_acct_updated`、`idx_mail_message_session_acct_sid`）并追加 `mail_settings.embedded_chat_enabled`，共 33 张 `STRICT` 表与 26 条索引，已纳入 `ACCOUNT_PURGE_ORDER`；`Settings.tsx` 新增「小原邮件默认工作区」卡片；`layout.css` 通过双主题、禁视口单位、无双边框、`corner-shape: round` 及 `@media (hover: hover)` 守卫。

## 回复抽屉、引用链接交接与速览浮层反馈整改（2027-01-01，离线与预览验证）

- **阅读器与回复抽屉**：中英文叠加主题前缀统一去重为单一 `Re: ` / `Fwd: `；阅读器操作栏 `.fmail-reader-actions` 保持单行不折行（`flex-wrap: nowrap`），`@container fmail-detail (max-width: 640px)` 下次要操作收敛至 `··· 更多`；`暗纸`/`白纸` 改为 `深色纸面`/`浅色纸面` 并常驻于 `··· 更多` 菜单；回复/转发抽屉隐藏标签与模板快捷条及空附件提示行，合并 `发件人` 与 `添加抄送/密送` 为单行，富文本编辑区 `min-height: 200px`（`1280×860` 并排预览实测 `348px`）；引用块输出规范化 `<blockquote class="ReferenceQuote"><p><strong>原始邮件</strong></p>...` 且支持往返还原纯文本；字数与阅读时长统计剥离引用与尾随签名。
- **引用链接交接与北京时间**：`evaluateContextEgress` 将 `receivedAt` 格式化为北京时间 `YYYY-MM-DD HH:mm`；`POST /messages/:id/handoff-draft` 保留 fail-closed DLP 预检与 15 分钟单账号 `connectionSeq` 作用域确认授权（`createHandoffConfirmGrants`），返回 `@[wireTitle](forge-mail:msg:id) shortPrompt`、`shortPrompt` 与 `reference`；`client.ts` 经 `SessionInputShell.addReferences([reference])` 插入原生 `ReferenceChipNode` 与简短提示词草稿，严禁自动提交。
- **速览浮层 `QuickOverlay`**：宽度扩至 `min(520px, calc(100% - 24px))`，单行头栏仅保留标题、同步状态与固定/刷新/收起按钮（零裁切），实时指标移至下方独立 `.fmail-quick-metrics-bar`（全部 5 项指标完整展示），Spotlight 搜索置于单行分段筛选栏上方，列表行统一 `min-height: 36px`、`紧急`/`重要`/`已回复` 徽章强制单行不竖折、右侧时间戳与 `[小原][拟稿]` 严格对齐，快捷区重排为平衡 `1 + 2×2` Bento 网格（首卡文案改为「汇总高优来信及待办要点」，第 5 卡文案改为「附带选中邮件引用安全拟稿」无省略号），底部保持等宽 5 列 Dock。
- **AI 星芒 + `小原` 与方案 C Tips 统一**：全站 DSH 原生小原对话入口统一为线性 `IconSparkles` + `小原`（消除 `交给小原`/`研判` 按钮与宽窄双套文案），悬停提示统一为 macOS 极短动词式：顶栏 `展开小原对话` / `收起小原对话`、邮件/阅读器/速览/检索/今日聚焦/溯源原信 `问小原 · 总结或拟稿`、晨报 `问小原 · 解读晨报`、待办 `问小原 · 协助推进`、知识卡片 `问小原 · 延伸问答`；原生右键菜单父项 `小原`、默认子项 `在新对话中问小原`。Stitch `DSH融合小原 Mail 优化方案`（`DESIGN.md`、2 份规划文档、16 屏 HTML 及 9 个画布节点标题）已同步更新并复扫确认 `0` 残留。
- **本地预览双主题复核证据**（`http://127.0.0.1:4179/`，`1280×860`，亮暗双主题）：首轮复核发现 `QuickOverlay` 头栏指标裁切、徽章竖折与 `dev/mock-host.ts` 缺少回复水合，已就地修复并重启复验。二轮复核全项通过：`0` 控制台错误、`0` 页面错误；`m_101`/`m_105` 回复收件人、单一 `Re: ` 主题、`blockquote.ReferenceQuote` 与输入 `test` 后 `1 字 · 约 1 分钟`（排除引用）均符合预期；`QuickOverlay` 头栏 `520×42.5px` 零裁切、指标栏 `520×26.5px` 完整显示 5 项徽章、全部徽章 `18px` 单行、行高 `36–36.5px`、时间戳右缘恒为 `832.7px`、AI/拟稿按钮左缘恒为 `842.7px`/`891.7px`、`1 + 2×2` 网格与 5 列 `94.4px` Dock 对齐无误；复核后已终止预览进程并确认 `4179` 端口无残留监听。
- **证据边界**：本节仍属离线单测与本地模拟预览证据，真实桌面宿主与企业 IAM/Coremail 实机验收待执行。

## F24 对话待办行动卡与 F25 `officeKit` 高保真附件预览（2027-01-01，离线与预览验证）

- **F24（`forge-mail.create-todo` 行动卡与冷层 `ask_user_question` 指引）**：新增 `src/domain/action-cards.mjs`（零依赖严格字段校验、实时 IAM fail-closed、垃圾/缺失邮件记录 `failed`、幂等创建、跨账号/缺 `accountHash` 安全拦截的 `reconcile`、`statusFields: ['todoId', 'todoStatus']` 白名单）、`src/ui/MailActionCardBody.tsx`（未执行/失败/已记入/已对账/已忽略态、`查看待办` 跳转及非法详情回退 `fallback`），并在 `src/index.mjs`（随 `zymail` 冲突动态注销/恢复）与 `src/client.ts`（`mountSlots()` 后补调 `syncActionCardRegistration()` 防竞态）完成独立可选注入。新增冷层文档 `skills/xiaoyuan-mail/references/clarification-and-action-cards.md` 并在 `SKILL.md` 第 4 节追加单条索引（frontmatter 字节不变，`check:context` 增量 `office=0 dev=0`）。
- **F25（Host `ctx.officeKit.convert()` 高保真与旧版 `.doc`/`.xls`/`.ppt` 预览）**：扩展 `src/domain/attachment-preview.mjs` 与 `.d.mts`（`25 MB` 上限、SVG/HTML 持续拦截），新增 `src/domain/office-kit-preview.mjs`（启动零探测零转换、内存 `source.read` 不落工作区、`%PDF` 魔数校验、`missingFonts` 清洗及错误码映射）；`src/routes/attachment-cache-routes.mjs` 支持 `?mode=high-fidelity` 与旧版格式直走引擎、监听 `res.once('close')` 在 `!res.writableEnded` 时中止转换并抑制响应写入、回写 `X-Fmail-Preview-Engine: office-kit` 与 `X-Fmail-Missing-Fonts`，并在快速 OOXML 预览响应中附带 `highFidelityAvailable`；`src/routes.mjs` 维持 `292` 行（`< 300`）。`AttachmentLightbox.tsx` 支持「极速结构预览 / 高保真版式」分段切换、「高保真只读预览 · 宏已禁用」徽标、琥珀色缺字提醒条、OOXML 引擎不可用自动回退与旧版格式诚实引导，并在 `list-reader.css` 为 `[data-kind="pdf"]` 补齐 `flex-direction: column; align-items: stretch` 确保状态栏纵向堆叠于 PDF `<iframe>` 上方。
- **本地预览双主题复核证据**（`http://127.0.0.1:4179/`，`1280×860`，亮暗双主题，`0` 控制台错误、`0` 页面错误）：`对话宿主` 视图中 F24 两张行动卡（未执行与 `#todo_demo5678` 已对账回执）及 F22 四态卡片无裁切无双边框无横向溢出；`小原邮件` 视图核验 `m_101` 阅读器 AI 星芒 + `小原` 按钮 `title="问小原 · 总结或拟稿"`，展开附件打开 `预算测算说明.doc` 灯箱确认 `Word 文档（旧版） · 82 KB`、绿条 `高保真只读预览 · 宏已禁用`、琥珀条 `本机缺少字体（方正仿宋），已自动代渲染 · 原文件未修改` 与 PDF `<iframe>` 严格纵向堆叠，切换 `架构评审要点.docx` 确认模式切换与高保真视图正常；复核后已停服并确认 `4179` 端口无残留监听。
- **已知预览观察项与证据边界**：本地模拟预览使用的合成最小 PDF 未含 `xref` 表，测试 webview 内 `<iframe>` 区域显示为深色实心矩形（真实渲染依赖 DSH 桌面 Electron Chromium 与 LibreOfficeKit 产出的完整 PDF）；另观察到预览台 `1280px` 下 `小原邮件` `<h1>` 右缘与 `收发箱` 胶囊略重叠（既有预览壳布局现象，未在本轮变更）。`040G-Q2` 问答卡零授权书面裁决及 macOS / Windows / 银河麒麟真实 `officeKit` 三端探针仍待完成。
- **Stitch 状态同步**：项目 `2902248921727723040` 的 `docs/dsh-mail-full-optimization-plan.md` 与 `F22`–`F27` 6 枚画布节点标题已同步更新，离线代码状态标为 `[已实现]` 并保留真实桌面、企业 M2、`040G-Q2` 与三端探针待验声明。

## F1–F30 Stitch 30 屏全量对齐整改（2027-01-01，离线与预览验证）

基于 `origin/alpha`（`a52dc02cd`）逐屏对照 Stitch 项目 `2902248921727723040` 完成三批整改（未新增 npm 依赖，`src/routes.mjs` 维持 `292` 行，`< 300`）：

- **P0 阻断修复（Wave A）**：`QuickOverlay` 紧凑视口高度与列表保底（`>= 180px`）、快捷芯片单行宽度修复（`.fmail-quick-bento-card.fmail-quick-bento-chip` 恢复 `width: auto; flex: 0 0 auto`）；`send-coordinator.mjs` 的 `getSendJob` 回填权威 `sentMessageId`；`MailSendLifecycleCard` 接入有界退避轮询、两步权威撤回（`POST /messages/:sentMessageId/recall-requests` → `POST /recall-requests/:id/confirm`）、缺 `sentMessageId` 时回退已发送目录按钮及四态完整性（`cc`/`sentAt`/诚实提示/断连保护/`openInRightPane` 持久化）。
- **Host / Domain / Client 与 UI 对齐（Wave B）**：`tools.mjs` 补齐 `viewCounts.today`、`promotedRisks` 与 7 工具 `timeoutMs`；`today.mjs` 补齐 `completedTodayCount`；`local-readonly.mjs` 暴露 `GET /workspace`；`action-cards.mjs` 与 `index.mjs` 对断连写请求拒收 `access-denied`；`briefing-schedule.mjs` 保留 `lastDelivery`。`client.ts` 完成 `IconBookRules`/`IconCheckCircle`、`openTabIn` 提示、`toggleRightPane` 去重、`notifySafeListsChanged`、`environments.getSnapshot()` 规整、无强切视图的 `globalSearch`、`MailRefIconEntry` 类型图标及 `turnTail` `inject: (sessionId) => ({ sessionId })` 与 `latestTurnSeqBySession` 去重。UI 与 CSS 完成 `Compose` 并排位置与 `--fmail-compose-width`、`ComposeRichEditor` 格式高亮、`App.tsx`/`Settings.tsx`/`BriefingDrawer.tsx`/`TodayWorkbench.tsx`/`TodosPanel.tsx`/`GlobalSearchModal.tsx`/`MailRightPane.tsx`/`MailInputDock.tsx`/`MailActionCardBody.tsx`/`AttachmentLightbox.tsx` 对齐，保留用户已确认的附件默认折叠、零预建草稿（`MailAssistantActions.tsx` 仅同步读 `linked?.fromEmail`）与 `<= 720px` 隐藏 `.fmail-topbar-spacer` 规则；`MailEmbeddedChatPane.tsx` 对齐 `.fmail-root <= 920px` `ResizeObserver` 抽屉、`role="dialog"`/`aria-modal="true"`、`z-index: 500` 与 `全屏`/`收起` 按钮。
- **P2 细节收口（Wave C）**：完成 `FolderPicker`、`Reader`、`ConnectCard`、`GlobalToast`、`MailChatCards`（含 `data-testid="fmail-dlp-confirm-card"` 直包、`风险提权` 与过期高亮）、`PriorityRulesPanel`、`SendJobStatus`、`native-triggers`/`native-commands`、`BriefingScheduleCard`、`MailList`、`MailUserTextReference` 与 `ComposerCapsule` 细节对齐，并新增 `test/unit/stitch-100pct-parity.test.mjs`（`5` 条回归用例）。
- **离线验证与边界**：`@heluo/forge-plugin-mail` 构建、类型检查及全量单测 `310/310` 通过（`0` 失败、`0` 跳过），后续 4 项预览样式修复后复跑 `build && check && node --test design-tokens.test.mjs capsule-overlay.test.mjs stitch-100pct-parity.test.mjs`（`16/16` 通过）；`pnpm run check:context` 增量 `office=0 dev=0 (changed items: 0)`。
- **本地模拟预览双轮复核**（`http://127.0.0.1:4179/`，`0` 控制台错误、`0` 页面错误）：Round 1 通过 `小原邮件`/`收发箱` `15.0px` 间距、筛选弹层 5 项零溢出、`Compose` 顶边贴齐与 `/` 菜单无裁切、`.fmail-quick-list` `180.99px`、`Esc 逐级退栈`，并暴露 4 项缺陷（紧凑快捷芯片拉宽至 `496px`、`820×860` 顶栏重叠 `25.7px`、预览缺 mock handler 导致抽屉未挂载、`MailRightPane` `× 收起` 贴边）。修复重启并补齐 `dev/serve-preview.mjs` 抽屉 mock 状态后，Round 2 全部复核通过：`1280×600` 5 枚快捷芯片单行 `146.4–152.0px`、`.fmail-quick-list` `180.99px`；`820×860` 顶栏两行间距 `11.0px` 零重叠；`820×860` 抽屉挂载 `role="dialog"`、`aria-modal="true"`、`收起` 按钮及 `z-index: 500 < 1000`（注：独立预览态 `bridge` 为 `null`，不渲染依赖宿主的 `全屏` 按钮，仅展示降级文案）；`1280×860` `MailRightPane` `× 收起` 右内边距 `12.0px` 无裁切。复核后已停止预览进程并确认 `4179` 端口无残留监听。
- **证据边界**：本节仍属离线单测与本地模拟预览证据，不替代真实桌面宿主、真实企业 IAM、真实 Coremail XT5 或三端 `officeKit` 实机联调。

## 已拍板裁决与 `Q6` 资源协议 / 不限配额增量（2027-01-01，离线验证）

基于 `origin/alpha`（`5c67f1ec8`）及项目负责人 2027-01-01 确认结论完成代码、守卫与设计文档终态回写（未新增 npm 依赖，`src/routes.mjs` 维持 `292` 行，`< 300`）：

- **已拍板裁决**：`040D-Q2`（本机附件总缓存默认不限配额 `quotaBytes = 0`，保留单文件 `2 GB` 上限，不另接插件内独立杀毒或二次内容 DLP）、`040G-Q2/Q7`（企业预设保留 `actionCards` 与 `tool-ask-user` 且问答卡严格零授权边界）、`040J-Q2`（定时晨报共用员工既有受管模型配额，不单独划定额度）、`Q1`（`/api/forge-iam/events` 作为仓库内跨插件稳定契约维持）、`Q3`（维持插件内等价参数校验器及内部请求超时/取消，不引入宿主 `defineTool` 运行时 `peerDependencies`，不依赖宿主 `timeoutMs` 超时包装）、`Q8`（不引入 `Typert/Remote` 流式通道）与 `Q9`（OS 桌面通知本期不立项）。
- **本机附件总缓存默认不限配额**：`src/domain/attachment-store.mjs` 将 `DEFAULT_ACCOUNT_QUOTA_BYTES` 调整为 `0`（显式传入正数仍启用 LRU 淘汰），保留 `MAX_SINGLE_ATTACHMENT_CACHE_BYTES = 2 GB`；`Settings.tsx`「本地附件空间」卡片在 `quotaBytes <= 0` 时展示 `不限配额`（`data-unlimited="true"`）并保留手动清理按钮；`dev/mock-host.ts` 同步默认 `quotaBytes: 0`。
- **`Q6` `dsh-resource://mail/*` 跨插件只读客户端资源协议**：新增 `src/ui/mail-resources.ts` 并经可选 `ctx.inject(['resources'], ...)` 注册（不写入 `package.json` `dsh.client.inject`），支持 `message`/`thread`/`attachments`/`summary` 四类零 PII URI、纯文本正文与非 `clean` 邮件摘要/正文清空、零 HTML/磁盘路径/附件字节、`AbortSignal` 取消释放及快照去重；IAM 登出、账号切换、`MAIL_NOT_BOUND` 硬不可用与卸载时主动注销 provider 触发宿主 `detach()`，清空消费方快照至 `{ status: 'none', value: undefined }`。
- **测试补强与验证**：新增 `test/unit/mail-resources.test.mjs`、`040D-Q2` 单测、`Settings` 不限配额渲染断言、`forge-enterprise-bundle` `040G-Q2/Q7` 预设守卫及 `MailEmbeddedChatPane` 窄屏抽屉（`820px <= 920px`）带 mock `bridge` 单测（断言 `data-narrow="true"`、`role="dialog"`、`aria-modal="true"`、`全屏` 与 `收起`）；详见下节 macOS `officeKit` 与隔离 `0.4.0-rc.2` 活宿主验证及缺陷修复。

## macOS `dsh-office-kit@0.4.0-rc.2` 活探针与 DSH `0.4.0-rc.2` 隔离活宿主验证（2027-01-01）

在临时隔离 `DSH_HOME`（模拟 `iam`/`policy` 与 `FakeTransport`，非真实企业 IAM / Coremail XT5 / 桌面 `.app`；验收结束后已终止服务、确认 `4398` 端口无残留监听并销毁临时沙箱目录）与本机真实 `dsh-office-kit@0.4.0-rc.2` 上执行活体复核，共捕获并就地修复 **4 项真实缺陷**：

1. **真实 macOS `darwin/arm64` `dsh-office-kit@0.4.0-rc.2` 活探针（`5/5` 通过）**：
   - 捕获并修复 `src/domain/office-kit-preview.mjs`：真实 `dsh-office-kit` 在取消中止时会直接以调用方 `signal.reason` reject（未必为 `AbortError`），且缺 `output-too-large` 与 `invalid-output` 错误映射；现复用 `createAbortError` 前置校验并归一中止错误，映射 `output-too-large` → `too-large-for-preview`、`invalid-output` → `corrupt-document`（新增 4 例单测，`f24-f25-action-cards-officekit.test.mjs`）。
   - 实测结果：`.docx`（`1052 B` → `%PDF` `28385 B`，`1356.3 ms`，准确检出 `missingFonts: ["HeluoMissingProbeFont"]`）、`.xlsx`（`1579 B` → `%PDF` `20813 B`，`795.8 ms`）、`.pptx`（`4275 B` → `%PDF` `21476 B`，`762.1 ms`）、损坏文档（`INVALID_INPUT` / `corrupt-document`）与预中止请求（`AbortError` / `ABORT_ERR`）全通。
2. **`全屏` → `openRightPane` 异步挂载竞态修复（已活验）**：
   - 现象：窄屏嵌入式小原对话点击 `全屏` 切至 `小原邮件WS` 主对话时，因 `uiWorkspace.openSession(sid)` 异步切换、`openTabIn(sid, 'forge-mail')` 在会话未挂载前同步返回 `undefined`，误弹 `"目标对话暂不可用..."` 提示且右侧伴读栏保持收起。
   - 修复：在 `src/client.ts` 新增 `scheduleOpenRightPane` 钩子（保留 `openRightPane` 同步返回值契约），订阅 `sidebarRight.mounted` 并配 `[40, 120, 260, 500, 900] ms` 有界重试，在成功/断连/卸载/`teardown` 时即时取消；补回归用例（`client-shape.test.mjs`）。
   - 隔离活验（`http://127.0.0.1:4398`）：点击 `全屏` 后切入 `小原邮件WS`，零错误提示，右侧 `小原邮件` 伴读栏自动展开并显示目标邮件。
3. **`localReadOnly` 本机只读态 `/send-jobs` `409` 无限振荡修复（P0，已活验）**：
   - 现象：`emp-a` 在未连接但有本地缓存的 `localReadOnly: true` 态打开工作台时，页面每 `250–500 ms` 在 `ConnectCard` 与工作台间闪烁，`登录企业邮箱` 无法点击且反复销毁 `Q6` 订阅。根因为 `src/ui/App.tsx` 的 `refreshActiveJobs`/`loadMailbox` 在 `!isConnected` 时仍请求 `/send-jobs?activeOnly=1&limit=5`，命中 `local-readonly.mjs` 返回 `409 MAIL_NOT_BOUND(reason=initial)`，进而触发 `src/client.ts` 清退 `localReadOnly: false` 并调用 `refreshBootstrap()` 形成闭环。
   - 修复：`App.tsx` 的 `refreshActiveJobs`、`loadMailbox`、`refreshDrafts` 统一按 `isConnected` 门控；`client.ts` 在 `!bound && localReadOnly === true` 且收到 `MAIL_NOT_BOUND(reason=initial)` 时保持本机只读态、不销毁资源、不循环刷新 `/bootstrap`（硬不可用 `account-mismatch` 与已连接态仍照常清退）；补 2 项回归用例（`client-shape.test.mjs` 与 `ui-regressions.test.mjs`）。
   - 隔离活验：连续 6 次采样（`2.4s`）零重挂载振荡、零 `/send-jobs` `409` 请求，`登录企业邮箱` 按钮位置稳定且一次点击成功连接；打开 `2027 季度预算评审与方案确认` 确认附件栏默认折叠（`aria-expanded="false"`）。
4. **失败附件芯片多余按钮收敛（`Reader.tsx`）**：
   - 针对未就绪且非云端已删除的 `failed` 附件（`isFailedUnready`），在 `Reader.tsx` 隐藏 `预览`/`打开`/`定位`/`另存为` 并排除出 `firstPreviewableAtt`，仅保留 `下载失败`（含 `SESSION_EXPIRED`/`INVALID_INPUT` 区分提示）与 `重试`；补 `netfail.xlsx` 断言（`ui-regressions.test.mjs`）。（注：附件默认折叠、UTF-8 字节截断与 `mbox-data` → `getMessageData` 回退已于 `#1478` 合入。）
5. **完整 `Q6` `dsh-resource://mail/*` 隔离活宿主验证（通过，`0` 控制台/页面/网络错误）**：
   - `dsh-resource://mail/message/<cleanId>`：`status: "live"`，纯文本 `bodyText` 零原始 HTML 标签。
   - `dsh-resource://mail/message/<spamId>`（独立 UUID）：`status: "live"`、`spamState: "spam"`、`snippet: ""`、`bodyText: ""`（零正文/摘要泄露）。
   - `dsh-resource://mail/summary`：`status: "live"`（零 PII）；`模拟IAM登出` 后 3 条 URI 全部复位为 `status: "none"` 且无 `value`，界面清屏至登录门禁；切换 `emp-b` 后旧账号 `cleanId` 返回 `NOT_FOUND`（跨账号隔离），`summary` 切换为 `emp-b`（零 `emp-a` 残留），阅读邮件时 `unreadCount` 实时由 `1` 变为 `0`。

## 未验项（真实企业环境与桌面宿主实机）

| 验收项 | 关联编号 | 当前状态 | 解除判据 |
| --- | --- | --- | --- |
| 企业配置共享与 IAM UserInfo 字段映射核验 | `#1312`（`040K-Q1/Q3`） | 未联调 | 使用携带真实 `HELUO_RELEASE_CONFIG` 的企业包核验 `dev`/`office` 邮件配置及生产 IAM `email`/`workNo` 映射 |
| 真实 Coremail 隔离登录窗、2FA、30 天设备信任 Cookie 与错绑拒收 | `#1312`/`#1320`（`V1-M0-01`、`V1-M2-01`、`040K-Q2`） | 未联调 | 真实企业账号完成首登与 2FA、验证 `verifyMailboxOwner` 归属核对、`900s` 保活与隐藏静默续期、IAM 登出即时清内存 |
| 真实 Coremail 能力清单与共享 DLP 默认规则确认 | `#1312`/`#1320`（`040H-Q2`、`040B-Q1`、`040F-Q2`） | 未联调 | 实测 `folderRole` 垃圾隔离、Sent 关联查询、OAB 只读能力、Electron `srcdoc` CSP 与默认 DLP 规则集 |
| 真实 Coremail `upload.jsp?func=directData` 上传限制与转发复核 | `#1409` | 未联调 | 重建含 `kind: 'upload'` 的企业 `.app` 实测单文件/总体积与并发上传上限，核验改附件使旧确认单失效 |
| 本机流式下载、TRS 预检与原生文件动作实机验收 | `#1408` / `#1407` | 未测 | 重建含 `#1408` 与 `#1407` 的桌面安装包（`.app`/`.exe`），实测 `> 50 MB` 流式下载、TRS 跟跳、`open`/`reveal`/`save-as` 对话框及亮暗双模式附件 UI |
| 目标桌面端 `FTS5` `trigram` 运行态与企业真实大邮箱检索耗时 | `040D-Q1` | 本机参考探针完成（脚本已入库）；企业实测待验 | 在真实企业大邮箱数据量级实测查询耗时 |
| 真实桌面宿主亮暗双主题、`tool.call.toolview` 7 类卡片、`turnTail` 引导卡、交接接缝与 `dsh-resource://mail/*` 跨插件实机消费核验 | `040E-Q1`、`040G-Q1`、`Q6` | 未测 | 在真实桌面宿主内完整重启后目视验收 9 类宿主槽位、页内 `conversation.content`（`variant: 'embedded'`）伴读对话栏（含拖拽宽度、`<=920px` 抽屉、续聊、删除恢复卡片与 `小原邮件WS` 目录操作）、浮层定位、S2 右侧停靠栏、`composer.dock`、红绿灯避让与跨插件 `useResource<'mail'>` 实时订阅及登出清空 |
| 企业环境 `devopsWorkbench` / `giteeAdapter` 授权范围与限流 | `040E-Q2` | 未联调 | 联调确认最小授权与限流配额后，再评估开放 DOP 附件受控带入草稿 |
| 三端 `ctx.officeKit.convert()` 实机探针 | `Q5`（F25） | macOS `darwin/arm64` `dsh-office-kit@0.4.0-rc.2` 活探针 `5/5` 已通过；Windows / 银河麒麟未测 | 在 Windows / 银河麒麟真实桌面端补齐 `.doc`/`.xls`/`.ppt` 与 OOXML 高保真转 PDF 渲染、`missingFonts` 与取消中止实机取证 |
| M0-B 定时晨报宿主全回归 | `040J-Q1`（联动 `#1385`） | F4 真实 `0.4.0-rc.2` `ctx.schedule` 适配与隔离活验已完成（`040J-Q2` 已确认共用既有配额） | 在 `alpha` / 最终发版桌面宿主完成定时晨报端到端回归 |
| 默认启用切换门禁（移出 `deploy/build.json` `disabledExtensions`） | `CORP-DSH-PLAN-051` A5 | 未启动 | 全部内置默认启用红线（`CORP-DSH-ARCH-011 §3` 开箱即用 + UI 零困扰）及上述实机验收闭环后，另开独立 PR 切换 |
