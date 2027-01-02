# 小原邮件实现与验证记录

设计规格见[小原邮件（Zy-Mail）DSH 原生集成与重构规划方案](../xiaoyuan-mail-native-integration.md)（`CORP-DSH-DESIGN-040`），体验优化与设计系统基线见[全栈体验优化设计与差距分析](../xiaoyuan-mail-dsh-ux-optimization.md)（`CORP-DSH-DESIGN-046`），程序与设计稿 100% 对齐实施与四级验收方案见[100% 一致性实施与四级门禁验收方案](../../plans/2027-01-02-xiaoyuan-mail-stitch-100pct-parity-plan.md)（`CORP-DSH-PLAN-055`），跟踪 Epic [#1311](https://github.com/hrygo/heluo-forge/issues/1311) 及子任务 [#1312](https://github.com/hrygo/heluo-forge/issues/1312)、[#1320](https://github.com/hrygo/heluo-forge/issues/1320)、[#1407](https://github.com/hrygo/heluo-forge/issues/1407)、[#1408](https://github.com/hrygo/heluo-forge/issues/1408)、[#1409](https://github.com/hrygo/heluo-forge/issues/1409)、[#1430](https://github.com/hrygo/heluo-forge/issues/1430)。

本页是小原邮件动态测试计数、代码基线、常驻上下文指标与 Go/No-Go 门禁的单一真源，严格区分① 离线单测与静态守卫、② 本机探针与隔离活宿主记录、③ 本地模拟双主题预览、④ 待真实企业环境与桌面安装包实机验收项。

## 固定代码基线

- **验证日期**：2027-01-02
- **分支与基线**：`feat/1311-mail-stitch-100pct-parity`（基线 `origin/alpha 9aa9e83cf` / `v0.4.0-alpha-3`，承接 PR `#1487`、`#1489`、`#1494`、`#1495` 及 `CORP-DSH-PLAN-055` Gate 1/Gate 2 双向对齐整改）
- **锁定宿主基线**：`.dsh-version = 0.4.0-rc.2`；Node `v24.22.3`（验证环境含 Node `v26.12.1` 单测兼容）
- **数据模型与设计令牌**：SQLite `schema_version = 14`（33 张常规 `STRICT` 表 + `mail_message_fts` 及其 5 张影子表 + 26 条索引）；`LIVE_DSW_TOKENS.size = 61`（`@heluo/forge-ui/src/tokens.mjs` 边框极性 `l1..l4` 已对齐实机 `0.4.0-rc.2` `app.asar`）；**2 个合并只读原生工具**（`forge_mail_query`、`forge_mail_read_context`，`paramUniquenessRatio = 1.0`）；默认工作区显示名「小原邮件工作区」（目录 slug 保留 `xiaoyuan-mail-ws`，默认 `<Documents>/xiaoyuan-work/xiaoyuan-mail-ws`）
- **启用状态区分**：`alpha` 分支 `deploy/build.json` 中 `forge-plugin-mail` 保持默认启用以支持内部验证；**正式 `vX.Y.Z` 发版仍受下方 Go/No-Go 门禁阻断**

## 已执行离线与隔离验证证据

| 验证面 | 复跑命令 | 实际结果 | 说明 |
| --- | --- | --- | --- |
| 邮件插件生成物与类型检查 | `node --run check:mail` | 通过 | `4 generated files match source`，TypeScript 零错误 |
| 邮件插件全量单测/集成/契约测试 | `node --test packages/forge-plugin-mail/test/{unit,integration,contract}/*.test.mjs` | `353/353` 通过（`0` 失败，`0` 跳过） | 含 Wave A/B/D、PR `#1494`/`#1495`、`CORP-DSH-PLAN-055` Gate 2 回归（`MailEmbeddedChatPane` React #310 钩子顺序与 3 列起始卡、`QuickOverlay` 锚定高度 `effectiveTier`、`Compose`/`EmbeddedChat` 双向互斥与 `workbench.css` 窄栏单列折行）、全量 WCAG AA `>= 4.5:1` 字色/整数字号阶梯/`strong,b,th <= 500`/TSX 零硬编码色值守卫，以及双主题毛玻璃折射边、微 2.5D 触感与渐进式分段滑块守卫 |
| 常驻上下文 FinOps 门禁与黄金回归 | `node scripts/check-resident-context.mjs && node --test tests/resident-context-gate.test.mjs tests/resident-context-golden.test.mjs` | `51/51` 通过；`office=6732 dev=6732` | 7 → 2 工具合并净省 **`236` tokens**（`6968 → 6732`；`forge_mail_query: 369` vs 原 6 工具 `605`；`xiaoyuan-mail` frontmatter `79` tokens；`forge-plugin-mail` 零 `paramUniquenessRatio` 警告） |
| 共享 UI 基座与注册表守卫 | `node scripts/lib/ui-registry.mjs && node --test packages/forge-ui/test/*.test.mjs tests/ui-registry.test.mjs` | `34/34` 通过；`14 packages ok` | 覆盖全部 8 个 `packages/forge-plugin-mail/src/ui/styles/*.css` 天花板审计、`0.4.0-rc.2` 边框极性 `l1..l4` 与 `@heluo/forge-ui` 双主题毛玻璃折射边/微 2.5D 令牌守卫 |
| 桌面壳 Coremail 契约与探针 | `node --test services/forge-desktop/test/coremail-*.test.mjs` | `38/38` 通过（Wave B 实测） | 覆盖 `HELUO_DOCUMENTS_DIR`、`TOOLBAR_HEIGHT`、登录清分区互斥、`upload.jsp` `25 MiB`、`stream-download` 与高危扩展名守卫 |
| 技能清单校验 | `node scripts/check-skills.mjs` | 通过（`19 files ok`） | 覆盖 `xiaoyuan-mail` `SKILL.md` 及 4 份冷层参考文档 |
| 企业员工包离线安装/升级/回滚演练 | `DSH_BIN=/usr/local/bin/dsh node scripts/probe/run-bundle-install-rehearsal.mjs` | `80/80 steps ok`（历史基线） | 隔离临时 `DSH_HOME` 与合成凭据，不含真实企业 IAM |
| 锁定 `0.4.0-rc.2` 基线运行时探针 | `node scripts/probe/run-mail-m0b-probe.mjs --fts5 --dsh /usr/local/bin/dsh --json` | `ok: true`（历史基线） | `FTS5` `trigram`（5,000 封合成邮件建索引 `30.3 ms`、中文 `0.13 ms`）、`ctx.schedule` `6/6`、ASAR 槽位 `27/27 + 1/1`、`notificationServicePresent: false` |
| macOS `dsh-office-kit@0.4.0-rc.2` 活探针 | 隔离调用 `officeKit.convert()` | `5/5` 通过（历史基线） | `.docx`/`.xlsx`/`.pptx`、`missingFonts`、损坏文档与预中止 `AbortError` |
| 隔离 DSH `0.4.0-rc.2` 活宿主全链路复验（2027-01-02） | 隔离 `DSH_HOME` + `/usr/local/bin/dsh --profile web --port 4398` + `FakeTransport` + 本地模拟 IAM / Policy DLP / OpenAI 工具流网关 | 通过（`0` 控制台错误，`0` 页面错误） | 基于 `origin/alpha 2947fb25a` 及本次两项修复实测：① `1280×800` 亮/暗双主题无双边框无溢出，`.fmail-list-col = 276px`、阅读区 `692/968 = 71.49%`（`>= 68%`）；② 默认折叠单行附件条（`aria-expanded="false"`）位于邮件头下、正文上，`下载失败` 芯片仅留 `重试`，`已就绪` `.docx` 通过 `officeKit` 渲染 PDF（含 `HeluoMissingProbeFont` 提示）；③ 宿主仅注册 2 枚邮件工具（`forge_mail_query`、`forge_mail_read_context`）与 `forge-mail.create-todo`；④ 点击 `小原` 原地展开 `420px` 伴读栏并创建「小原邮件工作区」，页内直接完成 2 工具调用并原地渲染自定义 `tool.call.toolview` 卡片（`今日聚焦邮件` `共研判 2 封邮件`，排除 DLP 阻断邮件；`lastLlmAudit.leakedDlpMarker = false`、`leakedSpamSubject = false`）及助手总结，点击 `全屏打开` 同步主对话与右侧伴读栏零错误 Toast；⑤ `POST /mail/v1/workspace/directory` 拒绝敏感 `db`/`DSH_HOME` 目录（`400`）、放行合法自定义目录并恢复 `~/Documents/xiaoyuan-work/xiaoyuan-mail-ws`（`200`）；⑥ `dsh-resource://mail/*` 4-URI 实测：`clean` `live` 纯文本、`spam` `NOT_FOUND` 零元数据泄漏、`dlp` `DLP_BLOCKED` 零正文泄漏、`summary` `live`，IAM 登出全置 `none`，切 `emp-b` 跨账号隔离返回 `NOT_FOUND` |
| 隔离 DSH `0.4.0-rc.2` 活宿主 Gate 1 + Gate 2 全量视觉对齐复验（2027-01-02） | 隔离 `DSH_HOME` + `/usr/local/bin/dsh --profile web --port 4498` + Chaos Fixture + `M1`–`M6` 自动化几何扫描与 Stitch `2902248921727723040` 并排对照 | 通过（Gate 1 `0` 违规；Gate 2 `23/23` 态 `0` 重叠/`0` 溢出/`0` 单字截断/`0` 控制台与页面错误） | 覆盖 `M1`–`M6` × 亮暗双主题（真实 `data-ds-dark-theme`）× 4 视口（`1440×900`、`1280×800`、`900×800`、`1280×500`）+ IAM/Teamflow 双横幅共存 + 宽表 `.xlsx` 极速/真实 `dsh-office-kit` PDF 预览；捕获并修复 `MailEmbeddedChatPane` React #310 崩溃、`QuickOverlay` 居中输入框压扁列表、`Compose`/`EmbeddedChat` 互斥溢出与 `workbench.css` 多栏压窄折字 4 项真实缺陷，并回写 Stitch `25` 份文件消除旧版徽章/限额/术语漂移 |
| 全仓门禁（Node `v24.22.3`） | `DSH_BIN=/usr/local/bin/dsh pnpm check` | 通过（Node `v24.22.3` 全量通过） | 涵盖 `check:static`（含 `check:mail`、`check:docs`、`check:repo`、`ui-registry`、`check:skills`、`check:context` `office=6732 dev=6732`、`bundles` `22 packed`、`version`、`check:changelog`）与全量 `test:unit`；另注：`v26.12.1` Homebrew 动态链接 Node 下仅 `tests/stage-primary-runtime.test.mjs` 2 例因 `@rpath/libnode.147.dylib` 失败，切回 `.node-version = 24.22.3` 后全量通过 |

## EGM 双向审查整改记录（Wave A–D）

围绕 8 角色双向审查报告提出的 11 P0 / 13 P1 / 10 P2 问题及项目负责人 5 项裁决，已完成以下关键修复与口径纠偏：

1. **Wave A（`baa51690e` — 安全边界、附件防崩溃、运行态与 FinOps 门禁）**：
   - 资源层 `dsh-resource://mail/*` 走 DLP 过滤宿主端点、工具检索强制 `includeBodyExcerpt: false` 与策略不可用 fail-closed、行动卡 `UI/DB` TOCTOU 复核；
   - 普通草稿附件单文件与总体积统一收口至 **`25 MiB`（`26,214,400` 字节）**（与 SQLite `CHECK` 及 Zy-Mail 一致；`> 25 MB` 须走企业 Coremail 超大附件 / 文件中转站）；
   - 本机优先存储保持 `DEFAULT_ACCOUNT_QUOTA_BYTES = 0`（不限总配额、默认不执行 LRU 淘汰），为后台 `low` 优先级自动缓存施加 `MAX_LOW_QUEUE_SIZE = 256` 与本机可用磁盘 `< 2 GB`（`fs.statfs`）暂停护栏及设置页真实 `diskLow` 警告；
   - 修复冷启动 `resolveIdentityProfile()` 异步 IAM 水合、IAM SSE 断网/休眠重连、`POST /workspace/directory` `realpath` 敏感目录拒绝表、附件落盘 `rename` 后与事务内复检、`POST /auth/disconnect` 先删定时晨报再清绑定（防外键孤儿任务）、`undoDelayMs === 0` 轮询终态、`mail_recall_request` SQLite `v14` `'submitting'` 中间态、桌面壳 `TOOLBAR_HEIGHT` 对齐与 `clearPartition` 互斥锁，并补齐 FinOps 门禁绕过防护。
2. **Wave B（`6cef78e48` — 设计系统、嵌入式伴读、跨平台与文案规范）**：
   - 依据实机 DSH `0.4.0-rc.2` `app.asar` 校正 `packages/forge-ui/src/tokens.mjs` 边框极性（light `0.04/0.10/0.12/0.16`，dark `0.06/0.12/0.16/0.20`），修复 6 处 CSS 缺陷与 1x DPI 对称块，将全部 8 个 `src/ui/styles/*.css` 纳入 `ui-registry.mjs`；
   - `.fmail-list-col` 回调为 `clamp(276px, 26cqi, 328px)`（`1280×800` 阅读区占比 `>= 68%`），默认折叠单行附件条移至邮件头正下方（`.fmail-reader-body` 上方），`isFailedUnready` 隐藏 `预览/打开/定位/另存为` 并排除出 `预览全部` 仅保留 `重试`；修复 4 项既记窄屏/顶栏重叠观察（`650px` 遮挡、`1440×900` 折行、`480px` Toast 重叠、`1280px` `<h1>` 重叠）、`ComposerCapsule` 双击/`⌘/Ctrl+点击` 与 `MailRightPane` 垃圾警示锁；
   - **历史声明纠偏**：修正此前文档对 `officeKit` `AbortError` 处理与非 TRS `500` 重试的过早声明——已为 `attachment-cache-routes.mjs` 补齐 `AbortError` 捕获、`office-kit-preview.mjs` 补单飞 + 并发上限 `2` + `45s` 超时 + `50 MB` PDF 上限、`zip-codec.mjs` 改异步 `buildZipArchiveAsync`，并修复 `host-coremail.mjs` 非 TRS `500` 退避重试；
   - 桌面壳注入 `HELUO_DOCUMENTS_DIR`、修复 Windows `explorer.exe` 退出码 `1` 与 Linux/麒麟环境变量保留、`cordis.patch.yml` 声明 `profileContext: true`；因实测 DSH `0.4.0-rc.2` `ShortcutRegistry` 将 `web:linux` 限制在固定 3 键白名单，主动不在 `native-shortcuts.ts` 注册 `'web:linux'`；
   - `小原邮件WS` 显示名统一为「小原邮件工作区」（保留兼容 ID 与 `xiaoyuan-mail-ws` slug），清理内部工程术语泄漏、`native-triggers.ts` `dispose()` 泄漏、`Reader.tsx` 正则改写 HTML、`MailChatCards.tsx` 工具名单一真源与 `dlp.mjs` 重复计长。
3. **Wave D（`e0777c248` — 工具 7→2 合并与共享 UI 原语收敛）**：
   - 将 `forge_mail_status`/`today`/`search`/`briefing`/`todos`/`knowledge` 合并为单一 `forge_mail_query(view=...)`（与 `forge_mail_read_context` 参数零重叠，`paramUniquenessRatio = 1.0`），净省 **`236` tokens**（`office=6732 dev=6732`）；新建定时晨报写入新提示词并兼容识别历史 `forge_mail_briefing` 任务；
   - 抽取 `src/ui/format-utils.ts`（`formatByteSize` 替换全部 8 处重复实现）与 `src/ui/use-undo-countdown.ts`（替换全部 5 处倒计时，含 `react-test-renderer` 生命周期与去重验证），并在 `Settings.tsx` 复用 `@heluo/forge-ui/patterns` `StatusPill`。
4. **Wave C（文档与 Stitch `2902248921727723040` 双向对齐）**：
   - 同步 `README.md`、`docs/design/README.md`、`040`、`046`、`01`–`11`、`PLAN-050`、`PLAN-051` 与本验证记录至终态事实（清除过时 `SQLite v13`/虚构表/旧工具名/流水账）；
   - 同步 Stitch `2902248921727723040` 在线文件与画布节点标题并复扫零漂移（详见本回合交付报告核验记录）。
5. **活宿主实机复验捕获与闭环（2027-01-02，`origin/alpha 2947fb25a`）**：
   - **缺陷 1（DLP 嵌套展开泄漏）**：`tools.mjs` 在 `forge_mail_query(view="today")` 里直接展开 `...snap`，导致未过滤的 `views.today.focusMessages`/`unreadFallback`、`dueTodos`、`views.*.todos` 与 `briefingSummary` 泄漏硬阻断标记并虚高研判计数；已移除 `today`/`briefing` 裸展开并对嵌套视图、待办、承诺、`briefingSummary`（重算过滤后 `counts`/`headline`/`signals`）、`connections`、`rules` 及 `templates` 全字段收口 `scanToolItemsEgress`，在活宿主复验 `lastLlmAudit.leakedDlpMarker = false` 且 `今日聚焦邮件` 卡片准确显示 `共研判 2 封邮件`。
   - **缺陷 2（页内伴读对话流空白）**：DSH `0.4.0-rc.2` 的 `dsh-client-ui-conversation` 与 `dsh-client-ui-chat` 以 `retainedFacets.conversation > 0` 门控实时消息投影，`client.ts:1916` 遗漏 `facets: { conversation: true }` 导致页内嵌入式伴读栏发送消息后消息流空白直至点击「全屏打开」；已补齐 `sessionsRef.retain(sessionId, { source: 'forgeMail', facets: { conversation: true } })` 并在活宿主复验页内直接渲染用户消息、2 枚自定义工具卡片与中文总结。

## 正式 `vX.Y.Z` 发版 Go/No-Go 检查表（当前未通过）

以下任一阻断项未取得可复核实机证据前，**严禁将 `@heluo/forge-plugin-mail` 作为正式 `vX.Y.Z` 默认启用功能发布**：

| 序号 | 验收维度 | 覆盖平台 / 环境 | 定量阈值与故障注入用例 | 解除判据 | 状态 | 签字 / 结论 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 企业配置下发与 IAM 邮箱映射（`#1312`、`040K-Q1/Q3`） | 携带真实 `HELUO_RELEASE_CONFIG` 的测试包 | `dev`/`office` 均正确读取 `plugin.mail.{webmailUrl,emailDomain}`；缺 `email` 或错域 fail-closed | 留存脱敏核验回执（零凭据） | 待联调 | 待定 |
| 2 | 真实 Coremail 登录、2FA、错绑拒收与保活（`#1320`、`040K-Q2`） | macOS + Windows 11 + 银河麒麟 V10 | 首登 2FA、30 天设备信任免二次认证、错绑账号清分区拒收、`900s` 保活与 IAM 登出即时清屏清缓存 | 三端各完成 1 次全旅程录屏/脱敏日志 | 待联调 | 待定 |
| 3 | 真实 Coremail 能力、DLP 规则与附件上传（`#1409`、`040F-Q2`） | 真实企业 Coremail XT5 | `folderRole` 垃圾隔离、普通附件 `25 MiB` 边界上传、`> 25 MB` 拒收并引导超大附件/文件中转站、改附件令旧确认失效、`upload.jsp` 过期透传 `SESSION_EXPIRED` | 实测日志与确认单失效截屏 | 待联调 | 待定 |
| 4 | 本机优先流式下载、低磁盘保护与原生文件动作（`#1408`/`#1407`） | macOS `.app` + Windows `.exe` + 银河麒麟 V10 | `.docx`/`.xlsx`/`.pptx`/TRS 附件下载成功；`> 50 MB` 流式落盘；模拟 `< 2 GB` 可用空间暂停后台 `low` 队列并显示 `diskLow`；`open`/`reveal`/`save-as` 成功且 `open` 高危扩展名强弹二次确认 | 三端重打包实机验收通过 | 待测 | 待定 |
| 5 | 大邮箱检索与同步性能基准（`040D-Q1`） | 真实/等效企业大邮箱 | `>= 10,000` 封邮件、`>= 20` 个文件夹；`FTS5` 中文与 ASCII 查询 **P95 `< 300 ms`**；增量同步 **P95 `< 5 s`**；主线程无明显冻结 | 实测耗时分布报告与无卡顿录屏 | 待测 | 待定 |
| 6 | 三端 `ctx.officeKit.convert()` 与取消中止（`Q5`） | Windows 11 + 银河麒麟 V10（macOS 历史 `5/5`） | `.doc`/`.xls`/`.ppt`/`.docx`/`.xlsx`/`.pptx` 高保真转 PDF、`missingFonts` 提示、并发 `> 2` 排队、客户端取消预览返回中止而非 `503` | Windows 与麒麟实机取证全绿 | 待测 | 待定 |
| 7 | 真实桌面宿主亮暗双主题、`tool.call.toolview` 与 `dsh-resource://mail/*` | 真实桌面宿主重启后（隔离 `dsh 0.4.0-rc.2 --profile web` 活宿主已于 2027-01-02 复验通过） | 全部槽位、2 枚工具卡、`turnTail` 引导卡、页内嵌入式伴读栏（`1280×800` 阅读区 `>= 68%`、`< 1440px` 互斥、`<= 920px` 抽屉）、`小原邮件工作区` 目录操作、跨插件资源订阅与登出清空 | 真实桌面安装包重启后亮暗双主题截图 + 零控制台/页面错误 | 待测 | 待定 |
| 8 | 定时晨报端到端回归（`040J-Q1`） | 真实桌面宿主 + 企业模型网关 | 新建任务写入 `forge_mail_query(view="briefing")`、历史 `forge_mail_briefing` 任务可识别、`POST /auth/disconnect` 先删任务零外键错误 | 实机触发并回读 `lastDelivery` | 待测 | 待定 |
| 9 | 企业 `devopsWorkbench`/`giteeAdapter` 授权与限流（`040E-Q2`） | 真实企业 DOP / Gitee | 最小授权与限流验证、跨账号零泄露、`partialErrors` 诚实展示 | 插件组联合签字确认 | 待联调 | 待定 |
| 10 | 旧版 `dsh-mail` 共存冲突实机收口（`D-05`） | 独立 DSH 宿主 + 小原 Work | 装有旧 `dsh-mail` 时安装器停用旧扩展、运行期手动重开触发冲突退让与指引 | 实测截图与零双胶囊确认 | 待测 | 待定 |
| 11 | `CORP-DSH-ARCH-011 §3` 开箱即用与 UI 零困扰终审 | 正式 `vX.Y.Z` 候选包 | 普通员工无需查教程/问人完成首登与收发信；无冗余 `0` 值卡、无工程术语、无未捕获错误条、无遮挡裁切 | 项目负责人书面 Go/No-Go 裁决 | 待核验 | 待定 |
