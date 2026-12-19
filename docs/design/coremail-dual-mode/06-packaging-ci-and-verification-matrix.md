# 子方案 6：双制包流水线、门禁校验与三网全量验收矩阵

## 文档信息

| 项 | 内容 |
| --- | --- |
| 文档编号 | CORP-DSH-DESIGN-032F |
| 文档名称 | 子方案 6：双制包流水线、门禁校验与三网全量验收矩阵 |
| 版本 | V1.0.0 |
| 文档状态 | 评审稿 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-14 |
| 门禁 | 按 [CORP-DSH-PLAN-049](../../plans/2026-12-14-coremail-standalone-decoupling-change-plan.md)（V1.1.1）收敛为单态融合门禁：小原 Work 构建期零 Playwright Chromium 门禁（`scanFusionBundle`）、融合态离线回归（`T-04..T-08`、`T-13..T-20` 融合项）及内网/办公网实机取证全绿前不开放生产分发 |

> **2026-12-14 范围收敛说明**：公网独立邮件 APP 制包清单（`electron-builder.coremail.yml`）、零 DSH 载荷扫描（`scanStandaloneBundle`）、独立态用例（`T-01..T-03`、`T-09..T-12` 及 `T-16` 独立态子项）及干净公网机实机验收已按 `CORP-DSH-PLAN-049` V1.1.1 取消；当前打包门禁 `services/forge-desktop/scripts/check-packaging-gates.mjs` 仅放行 `fusion` 模式（`scanFusionBundle` 零 Playwright 扫描），验证基线见 [Coremail 融合态解耦与范围收敛验证记录](../verification/coremail-dual-mode.md)。
>
> 所属主设计：[Coremail「一壳两用」与双形态端到端闭环架构总方案](../coremail-dual-mode-architecture.md)（CORP-DSH-DESIGN-032 V1.0.0） · 对应阶段：Phase 2 / Phase 3 · 关联议题：`hrygo/heluo-forge#928`、上游 Coremail 套件 `#146`。

---

## 1. 双 `electron-builder` 制包清单与构建期硬门禁

基于同一 `services/forge-desktop/` 仓库与同一套 `desktop-shell-core` 代码，通过两份独立的构建清单产出两款桌面安装包，全部覆盖 `macos-arm64`、`windows-x64`、`linux-x64`、`linux-arm64` 四端：

| 构建维度 | 产物一：小原 Work（融合态） | 产物二：公网独立邮件 APP（独立态） |
| --- | --- | --- |
| **驱动入口** | `DshWorkspaceDriver` | `CoremailStandaloneDriver` |
| **随包载荷** | Electron 44.7.0 + `desktop-shell-core` + `@heluo/iam-core` + Node 24 LTS + 嵌入式 DSH 运行时 + Coremail 离线运行时（含 `webui/dist`） | Electron 44.7.0 + `desktop-shell-core` + `@heluo/iam-core` + Node 24 LTS + Coremail 离线运行时（含 `webui/dist`） |
| **严禁包含项（构建门禁）** | **严禁包含 Playwright Chromium 浏览器二进制目录** | **严禁包含任何 DSH / Cordis 文件**，且**严禁包含 Playwright Chromium 浏览器二进制目录** |
| **安装包体积目标** | 相比旧方案减重 ~150 MB（解压少 ~500 MB） | **~160–190 MB**（单平台全量安装器） |
| **签名、公证与更新源** | 复用既有企业证书与内网/办公网更新源 | 复用同一企业证书，发布至独立公网更新源与独立 Ed25519 公钥清单 |

### 1.1 构建期自动化门禁校验（CI 强制阻断）
1. **零 DSH 载荷检查（独立包）**：扫描独立包解压文件树（兼容 POSIX `/` 与 Windows `\` 分隔符）与 `package.json` 依赖树，命中正则 `/(^|[\\/])(dsh|cordis|@cordisjs|forge-dsh|forge-core-iam|forge-core-credentials-keychain)([\\/]|$|[.\-_])/i` 即直接阻断发布；并内置 CI 规则单测夹具，断言 `packages/dsh-mail/client.js`、`src/managed/dsh-host.js`、`dsh-workspace-driver.mjs` 被拦截，而 `@heluo/iam-core` 与 `coremail-standalone-driver` 放行；
2. **零 Playwright Chromium 检查（双包）**：扫描两款产物文件树，命中正则 `/(^|[\\/])(playwright-core|playwright|ms-playwright|chromium-\d+|chrome-headless-shell)([\\/]|$|[.\-_])/i` 即直接阻断发布；
3. **跨仓契约与命名校验**：校验 `product-manifest.json` 签名完整性、`public-profile.json` Schema 合法性、`pnpm check`、文档规范检查与敏感/禁用关键字扫描全绿。

---

## 2. 离线自动化测试与故障注入矩阵（覆盖 7 条闭环）

| 编号 | 对应闭环 | 故障注入 / 测试场景 | 预期可判定结果 |
| --- | --- | --- | --- |
| **T-01** | 闭环 1 | 独立态首选端口 `30812` 被外部占用；以及 `30812..30819` 全部被占用 | 单端口冲突时自动顺移 `30813` 并持久化；全池耗尽时返回 `PORT_POOL_EXHAUSTED` 并展示占用诊断与退避重试入口 |
| **T-02** | 闭环 1 | 未过 IAM 时对端已运行；以及过 IAM 后子进程启动超时/早退 | 未过 IAM 绝不触发共存接管或孤儿清理；过 IAM 后冷启动超时触发 `SIGTERM → 5s SIGKILL` 双阶段强收口，无僵尸进程 |
| **T-03** | 闭环 2 | IAM 断网 / 令牌撤销 / 切换不同员工账号或租户 / Linux 无 `libsecret` | 断网进入 `iam-probe` 分诊页且绝不放行历史邮件；撤权 1s 内销毁工作台/停服；换账号优雅停服（30s WAL 上限）并重拉后端切至独立 `accounts/<tenantEnv>-<accountHash>/` 与 `persist:coremail-auth-<accountHash>`；Linux 无密钥环时降级仅内存模式且改用非持久化分区 `coremail-auth-mem-<accountHash>`（绝不明文或 Cookie 落盘） |
| **T-04** | 闭环 3 | 交互首登窗中途关闭或按 Esc 取消；交互登录输入与 IAM 不一致的他人邮箱；以及存量扁平目录迁入（匹配 vs 邮箱不匹配） | 取消时子窗安全销毁并释放队列锁；Coremail 实测邮箱与 IAM `canonicalAccountEmail` 不一致时 `persistAndVerifySession()` 拒绝并返回 `403 AUTH_ACCOUNT_MISMATCH` 且清空认证分区；旧目录仅邮箱一致时原子迁入（带 `.migrated` 标记），不匹配时原位保留绝不串号 |
| **T-05** | 闭环 3 | 并发 5 个后台 API 同时触发会话过期静默续期 | 主进程 Single-Flight 合并为 1 次 `backgroundThrottling: false` 隐藏窗静默导航，经 UDS/Named Pipe 返回后端由后端唯一以 AES-256-GCM 写入 `api-session.<shellId>.json` |
| **T-06** | 闭环 3 | 30 天设备信任到期，隐藏窗检测到 2FA 短信页、证书弹窗或 JS `alert`/`confirm` | 主进程 CDP 弹窗拦截与事件拦截立即销毁隐藏窗并返回 `AUTH_INTERACTIVE_REQUIRED`（不挂死至 30s），点击验证拉起可见隔离窗并经 `POST /api/auth/session-import` 验活落盘 |
| **T-07** | 闭环 4 | 邮件内点击外链、3 类合法流式下载与 1 类非法下载、正文 `<iframe sandbox>` 写剪贴板与发起 `127.0.0.1:<port>` 子请求、无令牌跨源探测独立态与经 `dsh-host.js` 直调 `/api/auth/session-import` | 外链进系统浏览器；3 类流式下载放行、非法下载取消；正文沙箱拒绝剪贴板且不附加 `localApiToken`；无 `localApiToken` 或非法 `Host` 访问独立态立返 `403`；`dsh-host.js` 拒绝 `/api/auth/session-import`（`403`） |
| **T-08** | 闭环 4 | 系统休眠再唤醒且后端异常退出 | `power-monitor.mjs` 自动探活、重启后端并重建 SSE，工作台无假死 |
| **T-09** | 闭环 5 | 小原 Work 与独立邮件 APP 同机并发启动（活锁 + 死锁 + 大库 WAL > 5s + Windows 读元数据） | 双文件排他锁（`instance.lock` + `instance-lock.json`）消除 TOCTOU 与 Windows 读死锁；活锁验证 `focus` 与 `release-coremail`（小原 Work 仅停 Coremail 不杀 DSH）；WAL > 5s 展示进度（硬上限 30s） |
| **T-10** | 闭环 6 | 更新包 SHA-256 篡改 / 新版 `consecutiveBootFailures >= 2` 崩溃或报错弹窗退出 / 健康门禁态早退 / 双壳共享库跨版本迁移 | 篡改包丢弃；`consecutiveBootFailures >= 2` 触发看门狗回退（root 包写 `blockedVersion` 并输出降级指引）；跨版本启动先重置 `version` 与计数为 `1`；仅主窗就绪且 `/api/health` 200 或无错健康人工门禁态 `before-quit` 清零；Expand-Contract N/N+1 兼容可读，不兼容未来版本 Fail-Closed |
| **T-11** | 闭环 6 | 四端干净卸载（默认保留数据 vs 显式确认彻底清除） | 优雅停服并清理第一层安装目录、第二层状态/认证分区/自启项；默认完整保留第三层 `accounts/` 邮件数据，仅在用户显式勾选确认后清除 |
| **T-12** | 闭环 7 | 跨网切换（办公网 `office` 小原 Work ↔ 公网 `public` 独立 APP）与单端 `sid` 互踢 | 遵循 `CORP-DSH-ARCH-008` 绝不静默跨网回退；两壳凭相同 `tenantEnv`（`prod`）无缝读写同一 `accounts/prod-<accountHash>/` 本地库，单端 `sid` 失效时经新壳持久化分区自动静默续期恢复 |
| **T-13..T-16** | 闭环 4（双态响应式） | 前端双态防双侧栏挤压、分态侧栏偏好隔离与导航保活、窄屏容器查询自愈及 `heluo-dsh-mail/v1` / `window-chrome.mjs` 安全区注入（详设见 [子方案 7 §4.2](07-responsive-layout-and-embed-adaptation.md#42-自动化单测与布局验收矩阵同步登记至子方案-6-corp-dsh-design-032f)） | 四档典型窗口（`1440px` / `1280px` / `1024px` / `960px`）零溢出、`dsh` 默认图标轨、`desktop` 精简保留品牌区与安全区生效、越界/跨源消息安全兜底 |
| **T-17..T-20** | 闭环 4（Agent 聊天框直连） | `?embed=dsh` 融合态「交给 Agent」跨帧直填 DSH 草稿、零自动发送静态门禁、草稿冲突确认与切屏异步挂载、跨源/沙箱伪造与撤权熔断及三态无损降级（详设见 [子方案 8 §5.3](08-agent-handoff-and-chat-bridge.md#53-自动化单测与验收矩阵同步登记至子方案-6-corp-dsh-design-032f)） | 零 `.submit(`/`conversation.send(` 调用、已有草稿不静默覆盖、600ms 异步挂载重试成功、非法源与撤权拦截、独立态/Web/旧宿主无缝回退剪贴板 |

---

## 3. 三网实机验收与证据归档清单

在离线自动化测试全绿后，必须在三类真实终端环境完成端到端实机取证，证据归档至 `docs/design/verification/` 后方可开放全员分发：

| 验收环境 | 终端前提 | 必验端到端主链路 |
| --- | --- | --- |
| **内网（`dev`）实机** | 安装小原 Work 融合包（零 Playwright 闭包） | IAM 登录 → `coremail-host` 一级导航 → 壳内原生隔离窗首登/2FA → 收发信与三类流式附件下载 → 模拟会话过期触发隐藏窗免短信静默续期 → IAM 登出即时熔断 |
| **办公网（`office`）实机** | 安装小原 Work 融合包 + 同机安装公网独立邮件包 | 验证融合态全链路 + 同机双应用共存协调（`focus` / `release-coremail` 不杀 DSH）+ 休眠唤醒 SSE 自愈 |
| **干净公网电脑（`public`）实机** | **零 DSH、零 Node、零 Python、零 Playwright** 的干净 macOS / Windows / Linux 终端 | 双击安装公网独立邮件包（核验体积 ~160–190 MB 与零 DSH）→ `@heluo/iam-core` 公网 IAM 登录 → 原生隔离窗首登/2FA → 离线/在线收发信 → 自动更新回退与干净卸载（验证保留业务数据选项生效） |
