# 小原邮件实现与验证记录

设计规格见[小原邮件（Zy-Mail）DSH 原生集成与重构规划方案](../xiaoyuan-mail-native-integration.md)（`CORP-DSH-DESIGN-040`），跟踪 Epic [#1311](https://github.com/hrygo/heluo-forge/issues/1311) 及子任务 [#1312](https://github.com/hrygo/heluo-forge/issues/1312)、[#1320](https://github.com/hrygo/heluo-forge/issues/1320)、[#1409](https://github.com/hrygo/heluo-forge/issues/1409)。后续独立增量[#1408](https://github.com/hrygo/heluo-forge/issues/1408)（本机附件存储库与静默流式落盘）与[#1407](https://github.com/hrygo/heluo-forge/issues/1407)（Office/CSV/Markdown 只读预览与多附件 ZIP 打包）不在本页基线结论内合并宣称。

本页严格区分离线单测、本地模拟预览与真实企业环境实机验收；未在真实企业 IAM、真实 Coremail XT5 及真实桌面宿主完成取证前，不宣称已联调或生产就绪。

## 固定代码基线

离线验证日期：2026-12-30；代码基线：`origin/main`（`8d502eb65c62ab664584a54dc855b5b218126f27`）；目标 DSH 基线：仓库 `.dsh-version` 锁定的 `0.3.0-rc.2`；验证 Node：`v24.22.3`。

## 已执行离线证据

| 验证面 | 复跑命令 | 实际结果 | 说明 |
| --- | --- | --- | --- |
| 邮件插件全量单测 | `pnpm --filter @heluo/forge-plugin-mail test` | `174/174` 通过（`0` 失败，`0` 跳过，`2.79s`） | 覆盖 Stage 1 收发闭环、SQLite v7（28 张 `STRICT` 表）、富文本撰写与草稿附件暂存、安全预览/下载与外部图片防 SSRF/DNS rebinding、发后撤回、自定义模板、NFKC 与内联结构化检索、今日驾驶舱与外发承诺、确定性优先级规则、多批持久化晨报与读信研判卡、`040E` 安全实体货架与可选 peer 适配、7 个只读原生工具与 `mail-auth-required` 引导、旧 `dsh-mail` 冲突阻断与动态交互回归 |
| 桌面壳 Coremail 契约与隔离登录单测 | `node --test services/forge-desktop/test/coremail-*.test.mjs` | `35/35` 通过（`0` 失败，`0` 跳过，`1.08s`） | 覆盖 `coremail-channel`、`coremail-controller`、`coremail-http-proxy`（`kind: 'binary'` 25 MB 过渡桥与 `kind: 'upload'` 代理）、`coremail-login` 隔离分区预填锁定与静默续期熔断 |
| 常驻上下文 FinOps 门禁 | `pnpm run check:context` | 通过（`office=8533 dev=8533`，`Baseline vs PR Delta: office=0 dev=0`） | `@heluo/forge-plugin-mail` 的 7 个只读工具与 `xiaoyuan-mail` Skill `SKILL.md` frontmatter 合计 `812 / 1000` tokens，零参数唯一性告警 |
| 前端生成物一致性与类型检查 | `pnpm --filter @heluo/forge-plugin-mail run check` | 通过 | `4 generated files match source`，TypeScript 零错误 |
| 全仓静态门禁与全量单测 | `CHANGELOG_PR_LABELS=no-changelog DSH_INSTALL_REHEARSAL=0 pnpm check` | `9402/9459` 通过（`0` 失败，`57` 跳过，`64.25s`） | 含 `check:docs`（`358` 文件、`175` 受控文档）、`check:repo`、`check:skills`、`check:version`、`docs-lane guard`、本地 PR 策略预检与 `test:unit`（本机宿主 `/usr/local/bin/dsh` 版本高于 `.dsh-version`，故按 `DSH_INSTALL_REHEARSAL=0` 隔离执行） |

## 本地模拟与双主题预览证据（非企业实机）

- 本地 mock-host Playwright 双主题预览已覆盖 `1280×800`、`1440×900` 与 `480px` 视口下的核心邮箱视图、富文本写信面板、浮层锚定与筛选面板，以及亮暗双模式 token 对比。
- 本机模拟 IAM（`run-installed-mock-iam.mjs`）仅用于核验桌面测试包与模拟网关交互链路，未携带真实企业 `plugin.mail.webmailUrl` / `plugin.mail.emailDomain`。
- **证据边界**：上述本地模拟预览与模拟 IAM 记录**不替代**真实企业 IAM、真实 Coremail XT5 或真实桌面宿主实机验收。

## 本机锁定运行时探针证据（2026-12-30 实测）

以下结果均在隔离临时 `DSH_HOME` / 内存 SQLite / 只读 `app.asar` 扫描中实测采集，不触碰日常 profile，也不替代真实企业 IAM 或 Coremail XT5 联调：

| 探针项 | 目标运行时 | 关键实测结果 | 对应结论 |
| --- | --- | --- | --- |
| `040D-Q1`：`node:sqlite` `ENABLE_FTS5` + `trigram`（`5,000` 封中英混合合成邮件） | 随包 Node `v24.22.3` | 含 `ENABLE_FTS5`；建索引 `26.38 ms`；4 字中文短语查询 `20 hits / 0.13 ms`；ASCII 单号查询 `1 hit / 0.17 ms` | 本机运行态可用且亚毫秒响应；企业真实大邮箱实测待验 |
| `040D-Q1`：`node:sqlite` `ENABLE_FTS5` + `trigram`（`5,000` 封中英混合合成邮件） | 随包 Electron `44.11.5`（Node `v24.22.3`） | 含 `ENABLE_FTS5`；建索引 `24.8 ms`；4 字中文短语查询 `20 hits / 0.11 ms`；ASCII 单号查询 `1 hit / 0.17 ms` | 桌面主进程与 Node 运行态一致可用 |
| `040J-Q1`（M0-B）：`ctx.schedule` + `sessionController` 活探针（`--profile web`） | 锁定 DSH `0.3.0-rc.2`（随包嵌入 CLI） | `6/6` 方法（`create`/`list`/`view`/`edit`/`run`/`history`）与 `sessionController`/`llm`/`tools`/`skills`/`webServer` 全部就绪；`weekly`（周一至周五 `Asia/Shanghai`）→ `view` → `edit`（`expectedUpdatedAt` 暂停改 `daily`）→ `delete` → `schedule_not_found` 全通；`target: { kind: 'new_once' }` 成功预留会话；`sdk` profile 无 `sessionController` 预期拒绝建新会话 | 定时调度公开契约已闭合；经 `ctx.schedule` 投递专属会话触发只读 `forge_mail_briefing` 可天然复用企业 IAM 与受管模型策略，无需旁路后台 `ctx.llm` |
| `040J-Q1`（M0-B）：`ctx.schedule` + `sessionController` 活探针（`--profile web`） | DSH `0.4.0-rc.2` | `6/6` 方法、`weekly → paused daily → deleted → schedule_not_found` 与 `new_once` 预留会话均通过 | 与 `0.3.0-rc.2` 契约一致 |
| `040J-Q1`：公开 OS 桌面通知服务探测 | DSH `0.3.0-rc.2` / `0.4.0-rc.2` | 两版 `app.asar` 均未提供公开 `new Notification` / `showNotification` 插件服务 | 无公开 OS 桌面通知服务，定时/主动推送省略原生桌面通知，不依赖私有 API |
| `040B-Q1`：外层 CSP 响应头静态核验 | `services/forge-desktop/src/shell/window-controller.mjs` 与两版 `dsh-web-server` | 桌面壳启用 `sandbox: true, webSecurity: true`；两版 `dsh-web-server` 均未注入阻断 `sandbox=""` `srcdoc` iframe 的外层 CSP 响应头 | 本地侧无阻断，真实桌面宿主呈现仍待目视验收 |
| `#1385`：17 项客户端槽位/关键 API 兼容扫描 | DSH `0.3.0-rc.2` → `0.4.0-rc.2` `app.asar` | `17/17` 全部命中（`missingSlots: []`），覆盖 `sidebar.panellist`、`sidebar.panellist.trailing`、`settings.section`、`settings.section.icon`、`conversation.input.left`、`conversation.composer.dock`、`shell.overlay`、`sidebar.right.pane.tab`、`sidebar.right.pane.tab.title`、`sidebarRightTabs`、`tool.call.toolview`、`presentationMeta`、`conversation.chat.turnTail`、`uiConversation`、`requestDraftInitialization`、`captureInsertion`、`selectPanel` | 槽位面跨版本兼容，待 `#1385` 整体升级后做全宿主回归 |

## 未验项（真实企业环境与桌面宿主实机）

| 验收项 | 关联编号 | 当前状态 | 解除判据 |
| --- | --- | --- | --- |
| 企业配置共享与 IAM UserInfo 字段映射核验 | `#1312`（`040K-Q1/Q3`） | 未联调 | 使用携带真实 `HELUO_RELEASE_CONFIG` 的企业包核验 `dev`/`office` 邮件配置及生产 IAM `email`/`workNo` 映射 |
| 真实 Coremail 隔离登录窗、2FA、30 天设备信任 Cookie 与错绑拒收 | `#1312`/`#1320`（`V1-M0-01`、`V1-M2-01`、`040K-Q2`） | 未联调 | 真实企业账号完成首登与 2FA、验证 `verifyMailboxOwner` 归属核对、`900s` 保活与隐藏静默续期、IAM 登出即时清内存 |
| 真实 Coremail 能力清单与共享 DLP 默认规则确认 | `#1312`/`#1320`（`040H-Q2`、`040B-Q1`、`040F-Q2`） | 未联调 | 实测 `folderRole` 垃圾隔离、Sent 关联查询、OAB 只读能力、Electron `srcdoc` CSP 与默认 DLP 规则集 |
| 真实 Coremail `upload.jsp?func=directData` 上传限制与转发复核 | `#1409` | 未联调 | 重建含 `kind: 'upload'` 的企业 `.app` 实测单文件/总体积与并发上传上限，核验改附件使旧确认单失效 |
| 目标桌面端 `FTS5` `trigram` 运行态与企业真实大邮箱检索耗时 | `040D-Q1` | 本机探针已闭合；企业实测待验 | 随包 Node `v24.22.3` 与 Electron `44.11.5` 的 `ENABLE_FTS5` + `trigram` 5,000 封合成基准已通过（亚毫秒查询）；真实企业大邮箱数据量级耗时仍待实机确认 |
| 本机附件缓存配额、内容 DLP 覆盖与病毒扫描接入要求 | `040D-Q2` | 待确认 | 安全合规组与平台组确认配额与扫描边界（联动 `#1408`） |
| 真实桌面宿主亮暗双主题、`tool.call.toolview` 7 类卡片、`turnTail` 引导卡与交接接缝目视核验 | `040E-Q1`、`040G-Q1` | 未测 | 在真实桌面宿主内完整重启后目视验收 9 类宿主槽位、浮层定位、S2 右侧停靠栏、`composer.dock` 与红绿灯避让 |
| 企业环境 `devopsWorkbench` / `giteeAdapter` 授权范围与限流 | `040E-Q2` | 未联调 | 联调确认最小授权与限流配额后，再评估开放 DOP 附件受控带入草稿 |
| M0-B 宿主能力探针（定时调度、会话投递、桌面通知、后台 `ctx.llm`） | `040J-Q1/Q2`（联动 `#1385`） | `040J-Q1` 本机探针已闭合；`040J-Q2` 与定时实现待跟进 | 双版本 `ctx.schedule` 契约与 OS 桌面通知缺失结论已实测闭合；`GET/PUT /briefings/schedule`、`mail_daily_schedule` 与定时面板实现待 `#1408` 合入后增量落地 |
| 默认启用切换门禁（移出 `deploy/build.json` `disabledExtensions`） | `CORP-DSH-PLAN-051` A5 | 未启动 | 全部内置默认启用红线（`CORP-DSH-ARCH-011 §3` 开箱即用 + UI 零困扰）及上述实机验收闭环后，另开独立 PR 切换 |
