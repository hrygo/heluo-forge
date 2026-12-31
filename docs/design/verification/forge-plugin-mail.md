# 小原邮件实现与验证记录

设计规格见[小原邮件（Zy-Mail）DSH 原生集成与重构规划方案](../xiaoyuan-mail-native-integration.md)（`CORP-DSH-DESIGN-040`），跟踪 Epic [#1311](https://github.com/hrygo/heluo-forge/issues/1311) 及子任务 [#1312](https://github.com/hrygo/heluo-forge/issues/1312)、[#1320](https://github.com/hrygo/heluo-forge/issues/1320)、[#1409](https://github.com/hrygo/heluo-forge/issues/1409)、[#1430](https://github.com/hrygo/heluo-forge/issues/1430)，并涵盖已合入 `main` 的 [#1408](https://github.com/hrygo/heluo-forge/issues/1408)（本机受控附件存储库与流式文件动作）、[#1407](https://github.com/hrygo/heluo-forge/issues/1407)（Office/CSV/Markdown 只读预览与多附件 ZIP 打包）与 `#1429`（M0-B/FTS5/DSH 槽位兼容可复跑探针脚本）。

本页严格区分离线单测、本地模拟预览与真实企业环境实机验收；未在真实企业 IAM、真实 Coremail XT5 及真实桌面宿主完成取证前，不宣称已联调或生产就绪。

## 固定代码基线

离线验证日期：2026-12-31；代码基线：`origin/main`（`26c066ac9`）叠加小原邮件与共享 UI 二轮宿主契约及健壮性加固提交（SQLite `schema_version = 11`）；目标 DSH 基线：仓库 `.dsh-version` 锁定的 `0.3.0-rc.2`；验证 Node：`v24.22.3`。

## 已执行离线证据

| 验证面 | 复跑命令 | 实际结果 | 说明 |
| --- | --- | --- | --- |
| 共享 UI 基座单测 | `pnpm --filter @heluo/forge-ui test` | `25/25` 通过（`0` 失败，`0` 跳过，`0.15s`） | 覆盖 `EscapeStack` 单监听 `stopImmediatePropagation()`、`useModalFocus`/`useInlineConfirm` 栈路由、`isImeEvent` `nativeEvent` 兼容、`aria-labelledby` 稳定 ID 与收紧后的视口单位/双边框守卫 |
| 邮件插件全量单测 | `pnpm --filter @heluo/forge-plugin-mail test` | `259/259` 通过（`0` 失败，`0` 跳过，`5.23s`） | 覆盖 Stage 1–4、F1–F20 及二轮加固：`disconnect()` 序列号栅栏与 `reset('initial')` 清理、`mail.auth.disconnect` 审计、账号隔离 `fmail_draft_backup:<accountId>:<id>`、触发/命令缓存切换清空、`tool.call.toolview` `sessionId` 注入、CoT 推理块剔除与深层 `data.root`/`subCalls`/顶层 `turn` 归因、深色正文 `data-fmail-dark-ink`/`data-fmail-light-bg` 保色、`web:linux` 快捷键白名单省略、模板单遍回调占位符、嵌套 `<div>` 与 RFC 3676 签名解析、撤回并发锁与 `AUTH_ACCOUNT_MISMATCH` 透传、同步 `connectionSeq` 栅栏、HTML-only 引用回退、`priority-rules` `user_manual` 锁定、`briefing-schedule` `status='paused'` 投影与二步删除确认 |
| 桌面壳 Coremail 契约与探针单测 | `node --test services/forge-desktop/test/coremail-*.test.mjs tests/mail-attachment-contract.test.mjs tests/mail-m0b-probe.test.mjs` | `44/44` 通过（`0` 失败，`0` 跳过，`1.12s`） | 覆盖 `coremail-channel`、`coremail-controller`、`coremail-http-proxy`、`coremail-file-actions`、`coremail-login`、跨包高危扩展名漂移守卫与 M0-B 探针脚本 |
| 会议插件生成物与单测（`@heluo/forge-ui` 下游） | `pnpm run check:meeting && pnpm --filter @heluo/forge-plugin-meeting test` | `96/96` 通过（`0` 失败，`0` 跳过，`0.41s`） | `2 generated files match source`，TypeScript 零错误，验证 `@heluo/forge-ui` 加固零破坏 |
| 常驻上下文 FinOps 门禁 | `pnpm run check:context` | 通过（`office=6189 dev=6189`，`Baseline vs PR Delta: office=0 dev=0`） | `@heluo/forge-plugin-mail` 的 7 个只读工具与 `xiaoyuan-mail` Skill `SKILL.md` frontmatter 零增量漂移（`changed items: 0`） |
| 前端生成物一致性与类型检查 | `pnpm run check:mail` | 通过 | `4 generated files match source`，TypeScript 零错误 |
| 全仓门禁与全量单测 | `DSH_INSTALL_REHEARSAL=0 pnpm check` | `9723/9784` 通过（`0` 失败，`61` 跳过，`53.52s`） | 含 `docs: ok`（365 文件）、`repo: ok`（2979 跟踪文件）、`skills: ok`（18 文件）、`bundles: 22 packed, 890 files`、`changelog: ok`（碎片 `changelog.d/1311-mail-round2-host-and-craft-hardening.changed.md`）；本机宿主 `dsh` 版本高于 `.dsh-version`，故按 `DSH_INSTALL_REHEARSAL=0` 隔离执行 |

## 本地模拟与双主题预览证据（非企业实机）

- 本地预览台 `packages/forge-plugin-mail/dev/serve-preview.mjs` 活体冒烟已通过（`GET /` 与 `GET /preview-bundle.js` 均返回 `200`，含完整注入样式标签、`ds-theme-source="manual"`、精确 `DSH_LIGHT_PALETTE`/`DSH_DARK_PALETTE` 令牌及真实存在的 `m_101` 示例数据，无失效 `m_001` 引用），测试后已清理进程。
- 本地 mock-host Chromium 19 视图双主题与交互态视觉验证已覆盖亮暗双主题、`480px` 窄视口、全局检索、模板图库弹窗、今日延后菜单、设置页与附件灯箱：`consoleErrors = []`、`pageErrors = []`、`scrollOverflowX = false`、`modalW = 760`（修复弹窗基础选择器覆盖级联后）、`sigMarkerCount = 1`（修复 RFC 3676 `-- ` 签名往返后）、`lightboxW = 1040`、`overflowX = false`，且验证结束后无残留 Chromium 进程。
- 本机模拟 IAM（`run-installed-mock-iam.mjs`）仅用于核验桌面测试包与模拟网关交互链路，未携带真实企业 `plugin.mail.webmailUrl` / `plugin.mail.emailDomain`。
- **证据边界**：上述本地模拟预览与模拟 IAM 记录**不替代**真实企业 IAM、真实 Coremail XT5 或真实桌面宿主实机验收。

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

## 未验项（真实企业环境与桌面宿主实机）

| 验收项 | 关联编号 | 当前状态 | 解除判据 |
| --- | --- | --- | --- |
| 企业配置共享与 IAM UserInfo 字段映射核验 | `#1312`（`040K-Q1/Q3`） | 未联调 | 使用携带真实 `HELUO_RELEASE_CONFIG` 的企业包核验 `dev`/`office` 邮件配置及生产 IAM `email`/`workNo` 映射 |
| 真实 Coremail 隔离登录窗、2FA、30 天设备信任 Cookie 与错绑拒收 | `#1312`/`#1320`（`V1-M0-01`、`V1-M2-01`、`040K-Q2`） | 未联调 | 真实企业账号完成首登与 2FA、验证 `verifyMailboxOwner` 归属核对、`900s` 保活与隐藏静默续期、IAM 登出即时清内存 |
| 真实 Coremail 能力清单与共享 DLP 默认规则确认 | `#1312`/`#1320`（`040H-Q2`、`040B-Q1`、`040F-Q2`） | 未联调 | 实测 `folderRole` 垃圾隔离、Sent 关联查询、OAB 只读能力、Electron `srcdoc` CSP 与默认 DLP 规则集 |
| 真实 Coremail `upload.jsp?func=directData` 上传限制与转发复核 | `#1409` | 未联调 | 重建含 `kind: 'upload'` 的企业 `.app` 实测单文件/总体积与并发上传上限，核验改附件使旧确认单失效 |
| 本机流式下载、TRS 预检与原生文件动作实机验收 | `#1408` / `#1407` | 未测 | 重建含 `#1408` 与 `#1407` 的桌面安装包（`.app`/`.exe`），实测 `> 50 MB` 流式下载、TRS 跟跳、`open`/`reveal`/`save-as` 对话框及亮暗双模式附件 UI |
| 目标桌面端 `FTS5` `trigram` 运行态与企业真实大邮箱检索耗时 | `040D-Q1` | 本机参考探针完成（脚本已入库）；企业实测待验 | 在真实企业大邮箱数据量级实测查询耗时 |
| 本机附件缓存配额、内容 DLP 覆盖与病毒扫描接入要求 | `040D-Q2` | 待确认 | 安全合规组与平台组确认配额与扫描边界 |
| 真实桌面宿主亮暗双主题、`tool.call.toolview` 7 类卡片、`turnTail` 引导卡与交接接缝目视核验 | `040E-Q1`、`040G-Q1` | 未测 | 在真实桌面宿主内完整重启后目视验收 9 类宿主槽位、浮层定位、S2 右侧停靠栏、`composer.dock` 与红绿灯避让 |
| 企业环境 `devopsWorkbench` / `giteeAdapter` 授权范围与限流 | `040E-Q2` | 未联调 | 联调确认最小授权与限流配额后，再评估开放 DOP 附件受控带入草稿 |
| M0-B 宿主能力探针（定时调度、会话投递、桌面通知、后台 `ctx.llm`） | `040J-Q1/Q2`（联动 `#1385`） | 本机 `0.4.0-rc.2` 参考探针脚本已入库；锁定基线切换回归与 `040J-Q2` 待跟进 | 待 `CORP-DSH-PLAN-052` / `#1385` 切换 `.dsh-version` 至 `0.4.0-rc.2` 完成全宿主回归，并确认 `040J-Q2` 模型配额后再落地定时实现 |
| 默认启用切换门禁（移出 `deploy/build.json` `disabledExtensions`） | `CORP-DSH-PLAN-051` A5 | 未启动 | 全部内置默认启用红线（`CORP-DSH-ARCH-011 §3` 开箱即用 + UI 零困扰）及上述实机验收闭环后，另开独立 PR 切换 |
