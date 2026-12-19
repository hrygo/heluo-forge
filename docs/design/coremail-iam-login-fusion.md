# Coremail 与企业 IAM 登录融合体验设计

## 文档信息

| 项 | 内容 |
| --- | --- |
| 文档编号 | CORP-DSH-DESIGN-040 |
| 文档名称 | Coremail 与企业 IAM 登录融合体验设计 |
| 版本 | V0.2.3 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 负责 | Heluo Forge 集成维护者 |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-11 |
| 确认人 | 项目负责人（当前用户） |
| 确认日期 | 2026-12-09 |
| 确认事项 | 基于目标企业 Coremail XT5 真机核验结论（无 IAM SSO、同套企业目录口令、约 30 天服务端设备信任），明确不变项：上游 Coremail 套件的登录态持久化、本地会话维护与后台保活完全保持原有机制；小原 Work 桌面壳仅通过内嵌受控模态窗承载“首次连接登录”与“会话失效时的修复登录”，支持一步拉起、身份预填与完成后自动关闭恢复。 |
| 适用范围 | 小原 Work（企业桌面端与员工 Web 端）集成受管 Coremail 运行时的首登连接、会话失效修复与安全隔离设计。 |
| 门禁 | 关联 [Coremail 完整套件随包交付与自动激活设计](coremail-bundled-activation.md) 与 [实施计划](../plans/2026-12-01-coremail-bundled-activation.md)，分阶段 PR 验收通过后按目标交付。 |

> 2026-12-09 真机只读核验确认了目标企业邮箱系统的登录形态、Cookie 与本地存储特征及设备信任机制；原始核验记录与真实主机名保留在受控记录，本文仅保留脱敏后的架构约束。
>
> 关联文档：[Coremail 完整套件随包交付与自动激活设计](coremail-bundled-activation.md)（CORP-DSH-DESIGN-039）、[小原 Work 员工启用与首项任务旅程设计](employee-activation-journey.md)（CORP-DSH-DESIGN-030）、[IAM 机密客户端认证设计](iam-confidential-isolated.md)、[桌面壳设计](services/desktop-shell.md)、[Forge 工作项](https://github.com/hrygo/heluo-forge/issues/565)。

## 1. 背景、已核验约束与不变项

### 1.1 已核验现实约束

2026-12-09 在目标企业网络环境完成只读真机核验，并与项目负责人核对了账号口令口径，锁定以下约束：

| 核验维度 | 已确认事实（脱敏） | 对集成边界的含义 |
| --- | --- | --- |
| **Coremail 认证形态** | 目标部署为 Coremail XT5，登录页仅注册 `normalForm`（账密表单）与 CA 证书 / UKEY 入口；页面 DOM 与登录脚本均无 CAS、OIDC、扫码或第三方 SSO 跳转逻辑。 | **不存在“IAM 登录后同浏览器自动免密进 Coremail”的路径**；必须由 Coremail 自身登录流程完成认证。 |
| **Cookie 与域隔离** | 预登录仅请求邮箱本域；核心会话 Cookie（`Coremail` 为 `HttpOnly + Secure` 会话级，`Coremail.sid` 为 `Secure` 会话级）均为 host-only，不读取 IAM 会话 Cookie。 | 壳内登录窗口必须使用独立隔离 Session，不与工作区主窗口或 IAM 登录态混用。 |
| **设备信任与 2FA** | 支持“信任此设备”且由服务端设备记录承担（同源 `localStorage` 存有 `Coremail.auth.<邮箱>` 及 30 天有效期的 `uid / saveUsername` Cookie），实测重启浏览器后约 30 天内免 2FA。 | 持续复用上游 Coremail 套件原有的受管持久化浏览器 Profile，即可天然享受约 30 天免 2FA；无需另建会话层。 |
| **IAM UserInfo 字段** | 当前 IAM UserInfo 返回姓名拼音（`pinyin` / 旧 `name`）与工号（`work_no` / 旧 `employeeNumber`，`sub` 等于工号），**尚无 `email` 字段**；邮箱前缀为姓名拼音而非工号，`givenName` 对应需求项 `FB-IAM-06` 尚未闭环。 | 现阶段不能用工号推导邮箱；Forge 仅传递有界 `identity_hint`，待 `FB-IAM-06` 闭环后自动消费 IAM `email` 字段。 |

### 1.2 核心不变项与职责边界

为避免过度设计与破坏已稳定的邮箱运行时，本方案锁定以下**不变项**：

- **上游 Coremail 套件登录态保存与保活机制不变**：上游 Coremail 套件的登录状态继续完全由其自身的 WebUI 与本地运行时维护、保存至本地（`api-session.json` + 持久化受管浏览器 Profile）并由其自身服务保活。**不引入系统凭据库托管、不做后台无头静默重登、不改造上游 Coremail 套件登录后行为与保活逻辑。**
- **小原 Work 壳内职责严格收敛为两件事**：
  1. **首次连接登录（First-time Setup）**：当尚未完成连接授权时，用户点击一次「连接 Coremail」，壳内一步拉起隔离模态窗完成连接页授权与登录，完成后自动关闭模态窗并自动恢复挂载工作区邮件能力。
  2. **会话失效修复登录（Session Repair）**：当上游 Coremail 套件已完成初始授权但本地会话失效（`mailbox === 'login_required'`）时，壳内识别并提示「重新登录 Coremail」，同样一步拉起壳内隔离模态窗交由上游 Coremail 套件原有 WebUI 完成重新登录，完成后自动关闭模态窗并恢复工作区邮件能力；登录后状态与保活仍完全交回上游 Coremail 套件自身维护。
- **安全红线**：严禁跨登录页读取 IAM 口令，严禁将 `Coremail.auth.<邮箱>`、`Coremail.sid` 或 `Coremail` Cookie 暴露给工作区 Renderer、Agent 上下文或诊断日志。

## 2. 端到端体验与协同机制

### 2.1 一步拉起与桌面内嵌受控模态窗

此前点击「连接 Coremail」后，还需再次点击「打开连接页」并跳至系统默认外部浏览器，完成后用户还需手动切回工作区并刷新。优化后的闭环如下：

1. **一次点击自动打开**：`coremail-host` 客户端（`scripts/lib/coremail-host/client.js`）在用户点击「连接 Coremail」或「重新登录 Coremail」后置 `autoOpenPending = true`，一旦受管运行时返回连接页 URL，立即自动调用打开逻辑，仅保留「打开连接页」按钮作为手动兜底。
2. **桌面端内嵌受控模态窗**：`forge-desktop`（`services/forge-desktop/src/coremail-connect.mjs` 与 `navigation.mjs`）拦截发往受管本地连接页（`/coremail/connect`）的打开请求，复用既有 IAM 隔离窗口模型，在当前工作区主窗口之上拉起居中模态窗：
   - 主进程经受信工作区 Session 向 Host 核验当前会话签发的完整连接地址。地址须与本次有效连接请求一致，校验通过后才创建并加载窗口。连接地址的能力片段不进入工作区请求的地址栏、跳转链或诊断日志。
   - 使用独立临时 Electron partition（与工作区主窗口和 IAM 登录 partition 物理隔离）；
   - 仅受管本地连接页可作为主框架加载；窗口打开、外部跳转、下载、权限申请，以及指向本机其他服务的子资源与 WebSocket 请求均被拒绝；
   - 窗口打开后复核当前授权。会话切换、授权失效或工作区离开时关闭窗口。用户手动关闭或退出应用时按同一连接地址请求取消，Host 只结束仍与该地址匹配的连接请求并释放其持有权。用户手动关闭后，Host 结束原连接流程并重新检查该会话，仍需授权时提供新尝试。完成信号关闭窗口，由 Host 继续确认邮箱状态并恢复激活。
3. **非桌面 Web 端回退**：独立 Web 端保持既有新标签页打开 `/coremail/connect` 与后台轮询自动恢复行为，共享同一套协议。

### 2.2 首登与会话失效修复登录的统一闭环

- **首登路径（`MANAGED_CONSENT_REQUIRED`）**：Forge 在 `begin_setup` 时透传 IAM `identity_hint: { name?, email? }`（含旧版运行时自动回退）；上游 Coremail 套件连接页按 `email` → 历史 `uid` → `name` 提示预填身份；用户完成连接授权与登录后，`coremail-host` 后台轮询检测到 `state === 'running' && mailbox !== 'login_required'` 即自动恢复激活。
- **修复登录路径（`MANAGED_LOGIN_REQUIRED`）**：当 `coremail-host` 在初始 `acquire` 或租约续期 `refresh` 期间检测到 `mailbox === 'login_required'`，自动进入修复连接态（`repair: true`），向前端下发「重新登录 Coremail」提示。用户点击后进入同一套壳内模态窗，连接页识别 `connection_approved && login_required` 并展示「重新登录 Coremail」修复指引，交由上游 Coremail 套件自身 WebUI 完成登录。
- **完成后自动关闭模态窗**：上游 Coremail 套件连接页在检测到 `ready && connection_approved`（无论是首登审批完成还是修复登录完成）时，在同页设置 `location.hash = "#heluo-coremail-done"`；桌面模态窗监听 `did-navigate-in-page` 捕获该信号后立即自动关闭模态窗，工作区无需人工刷新即恢复就绪。

```mermaid
stateDiagram-v2
    [*] --> CheckRuntime: "工作区激活 Coremail"
    CheckRuntime --> Ready: "state = running 且 mailbox 就绪"
    CheckRuntime --> SetupNeeded: "MANAGED_CONSENT_REQUIRED (首次连接)"
    CheckRuntime --> RepairNeeded: "MANAGED_LOGIN_REQUIRED (会话失效)"
    SetupNeeded --> DesktopModal: "点击「连接 Coremail」一步拉起模态窗"
    RepairNeeded --> DesktopModal: "点击「重新登录 Coremail」一步拉起模态窗"
    DesktopModal --> CoremailWebUI: "在上游 Coremail 套件原有 WebUI 完成登录 / 授权"
    CoremailWebUI --> AutoClose: "ready && connection_approved → #heluo-coremail-done"
    AutoClose --> Ready: "模态窗自动关闭 + coremail-host 自动恢复挂载"
    Ready --> Ready: "登录后状态保存与保活完全由上游 Coremail 套件自身维护"
    Ready --> RepairNeeded: "后续续期检测到 mailbox = login_required"
```

### 2.3 身份预填与平台演进（不阻塞当前落地）

| 优先级 | 信息来源 | 预填行为 | 当前可用性 |
| --- | --- | --- | --- |
| P1 | IAM UserInfo `email` 字段 | 自动写入受管连接身份，免手输邮箱前缀。 | 底座已就绪，待平台侧 `FB-IAM-06` 放行字段。 |
| P2 | 上游 Coremail 套件受管 Profile 内已有 30 天 `uid` Cookie | 已登过的设备自动保留邮箱输入框，且约 30 天内免 2FA。 | 现网立即可用。 |
| P3 | IAM `name` / `pinyin` 提示 | 连接页预填姓名提示，用户确认邮箱后持久记住。 | 现网立即可用。 |

- 若后续 `FB-IAM-06` 在企业 IAM UserInfo 补齐 `email` 字段，IAM 投影 → `coremail-host` → 上游 Coremail 套件链路自动生效，无需再改代码。
- 若未来企业侧在 Coremail XT5 开通 CAS / OIDC SSO，可在上游 Coremail 套件侧独立接入，不影响桌面壳与 `coremail-host` 契约。

## 3. 分阶段 PR 交付矩阵

所有改动严格收敛在以下 3 个具备独立交付意义的 PR（零凭据库改造、零上游 Coremail 套件保活改造）：

| 阶段 / PR | 归属仓库与分支 | 核心内容 | 交付边界 |
| --- | --- | --- | --- |
| **PR 1** | `hrygo/heluo-forge` [PR #852](https://github.com/hrygo/heluo-forge/pull/852) (`feat/iam-profile-email`) | `forge-core-iam` UserInfo `profileFields` 投影与私版配置支持可选 `email` 字段。 | 通用 IAM 能力，独立交付 |
| **PR 2** | 上游 Coremail 套件仓库（`feat/coremail-identity-hint`） | 受管 `begin_setup` 支持有界 `identity_hint`；连接页区分首登与修复登录文案，并在 `ready && connection_approved` 时发出 `#heluo-coremail-done` 完成信号。 | 独立仓库能力，独立交付 |
| **PR 3** | `hrygo/heluo-forge` [PR #729](https://github.com/hrygo/heluo-forge/pull/729) (`codex/coremail-platform-handoff`) | 合并原 `#853`（`coremail-host` 透传 `identity_hint`、后台轮询恢复、`login_required` 修复态、一步自动打开）、`#855`（本设计文档）与 `#858`（`forge-desktop` 拦截 `/coremail/connect` 隔离模态窗与 `#heluo-coremail-done` 自动关闭）。 | 随 Coremail 主 PR 统一交付 |

## 4. 验收与测试矩阵

| 类别 | 验收场景 | 预期可判定结果 |
| --- | --- | --- |
| **首登一步拉起** | 新设备完成 IAM 登录后点击「连接 Coremail」 | 仅点击 1 次即自动弹出桌面内嵌隔离模态窗（不跳外部浏览器），带入 `identity_hint`；完成登录与授权后模态窗自动关闭，工作区自动挂载邮件工具。 |
| **会话失效修复登录** | 已授权设备因重启或超时导致 `mailbox === 'login_required'` | 工作区提示「重新登录 Coremail」，点击 1 次拉起壳内模态窗，连接页展示修复指引；用户在上游 Coremail 套件原有 WebUI 补登完成后，模态窗自动关闭、工作区自动恢复。 |
| **不变项回归** | 登录后观察上游 Coremail 套件本地会话与保活 | 登录后仍写入原有本地会话与持久化 Profile，保活完全由上游 Coremail 套件自身服务负责，无新增凭据库写入或额外重登逻辑。 |
| **单飞与退出清理** | 模态窗开启期间重复点击、手动关闭、切换会话、主窗口关闭或退出应用 | 同次请求复用窗口。失效或关闭时撤下窗口与关联连接，旧窗的迟到取消不影响新尝试。 |
| **安全与隔离检查** | 当前连接地址、过期地址及未获 Host 核验的地址分别尝试打开 | 只有当前有效地址能加载到独立 partition。诊断日志仅记录状态和值域固定的错误码，`check:repo`、`check:docs` 与 `sensitive:scan` 通过。 |
