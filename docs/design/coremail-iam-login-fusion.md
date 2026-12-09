# Coremail 与企业 IAM 登录融合体验设计

## 文档信息

| 项 | 内容 |
| --- | --- |
| 文档编号 | CORP-DSH-DESIGN-033 |
| 文档名称 | Coremail 与企业 IAM 登录融合体验设计 |
| 版本 | V0.1.0 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 负责 | Heluo Forge 集成维护者 |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-09 |
| 确认人 | 项目负责人（当前用户） |
| 确认日期 | 2026-12-09 |
| 确认事项 | 基于目标企业 Coremail XT5 真机核验结论（无 IAM SSO、同套企业目录口令、约 30 天服务端设备信任）确定三层渐进融合方案：首登桌面内嵌一步绑定、30 天内支持“系统原生凭据库显式托管静默续期（含单次错密防 AD 锁号熔断）”与“严格零存密纯浏览器保活”双模式，并为后续 IAM 邮箱字段闭环与远期 SSO 预留演进接缝。 |
| 适用范围 | 小原 Work（企业桌面端与员工 Web 端）集成受管 Coremail 运行时的登录、会话保活、口令轮换恢复与安全隔离设计。 |
| 门禁 | 关联 [Coremail 完整套件随包交付与自动激活设计](coremail-bundled-activation.md) 与 [实施计划](../plans/2026-12-01-coremail-bundled-activation.md)，分阶段 PR 验收通过后按目标交付。 |

> 2026-12-09 真机只读核验确认了目标企业邮箱系统的登录形态、Cookie 与本地存储特征及设备信任机制；原始核验记录与真实主机名保留在受控记录，本文仅保留脱敏后的架构约束。
>
> 关联文档：[Coremail 完整套件随包交付与自动激活设计](coremail-bundled-activation.md)（CORP-DSH-DESIGN-032）、[小原 Work 员工启用与首项任务旅程设计](employee-activation-journey.md)（CORP-DSH-DESIGN-030）、[IAM 机密客户端认证设计](iam-confidential-isolated.md)、[桌面壳设计](services/desktop-shell.md)、[Forge 工作项](https://github.com/hrygo/heluo-forge/issues/565)。

## 1. 背景与已核验约束

完成企业 IAM 登录后，员工首次启用邮件能力需要连接企业 Coremail 服务。为在“零越权、不破坏现有合规边界”的前提下提供接近无感的日常体验，2026-12-09 在目标企业网络环境完成了只读真机核验，并与项目负责人核对了账号口令口径，锁定以下不可违背的现实约束：

| 核验维度 | 已确认事实（脱敏） | 对融合架构的硬约束 |
| --- | --- | --- |
| **Coremail 认证形态** | 目标部署为 Coremail XT5，登录页仅注册 `normalForm`（账密表单）与 CA 证书 / UKEY 入口；页面 DOM 与登录脚本均无 CAS、OIDC、扫码或第三方 SSO 跳转逻辑。 | **不存在“IAM 登录后同浏览器自动免密进 Coremail”的路径**；必须维护独立的 Coremail 会话建立流程。 |
| **Cookie 与域隔离** | 预登录仅请求邮箱本域；会话核心 Cookie（`Coremail` 为 `HttpOnly + Secure` 会话级，`Coremail.sid` 为 `Secure` 会话级）均为 host-only，不读取 IAM 会话 Cookie。 | 桌面端退出或会话超时后，Coremail 会话 Cookie 会失效；需依靠独立保活或静默重登维持连续体验。 |
| **设备信任与 2FA** | 支持“信任此设备”且由**服务端设备记录**承担，客户端通过登录表单的 `device / nonce / timestamp / signature` 签名自证；同源 `localStorage` 存在 `Coremail.auth.<邮箱>`（含 `nonce / secret / token / expires`）及 30 天有效期的 `uid / saveUsername` Cookie。实测重启浏览器后约 30 天内免 2FA。 | **持续复用同一个受管隔离浏览器 Profile 是免 2FA 的核心前提**；绝不可在常规重启时清空 Coremail 浏览器 Profile 目录。 |
| **账号与口令口径** | 业务已确认：**IAM 与 Coremail 共享同一套企业目录口令**，但员工登录 IAM 时可能采用非口令方式（如扫码、令牌等）。 | 不能假设每次 IAM 登录都会经过口令输入；且当企业目录口令定期轮换时，Coremail 侧可能出现口令失效，必须严格防止自动重试触发 AD 账号锁定。 |
| **IAM UserInfo 字段** | 当前 IAM UserInfo 返回姓名拼音（`pinyin` / 旧 `name`）与工号（`work_no` / 旧 `employeeNumber`，`sub` 等于工号），**尚无 `email` 字段**；邮箱前缀为姓名拼音而非工号，可对齐键 `givenName`（OA 账号）对应需求项 `FB-IAM-06` 尚未闭环。 | 现阶段不能直接用 `work_no` 推导邮箱；需支持可配置的阶梯预填策略，并在 `FB-IAM-06` 闭环后无缝消费 IAM `email` 字段。 |

## 2. 架构决策与安全红线

### 2.1 明确否定的方案

- **禁止跨登录页读取口令**：尽管 IAM 与 Coremail 共用企业目录口令，但通过向桌面端 IAM OIDC 登录视图注入脚本读取用户输入再复用于 Coremail，存在严重安全与审计合规风险，且在员工使用扫码、短信或证书登录 IAM 时完全失效。**本方案严禁任何形式的跨登录页口令读取。**
- **禁止将 Coremail 凭据暴露给普通工作区上下文**：`Coremail.auth.<邮箱>`、`Coremail.sid` 与 `Coremail` Cookie 均属高敏会话凭据，必须严格限制在受管 Coremail 运行时及其同源隔离浏览器 Profile 内，严禁透传至 DSH 前端页面、Agent 工具上下文或诊断日志。

### 2.2 推荐架构：三层渐进融合

在遵守上述红线的前提下，将员工体验拆解为三层协同设计，使员工**每 30 天仅需完成一次有感交互（首登一次账密 + 勾选信任此设备），其余日常启动与续期全自动无感**：

1. **第一层（首登一步绑定）**：将 Coremail 连接页收拢至桌面端内嵌受控模态窗，复用 IAM 姓名提示、企业默认邮箱域名后缀或本地历史 `uid` 实现阶梯预填，合并“连接授权确认”与“邮箱登录”，完成后由 Forge 后台自动恢复激活流程。
2. **第二层（30 天无感保活双模式）**：利用已核验的“30 天服务端设备信任”特性，提供两种可由企业策略配置的运行模式——**模式 A（推荐，用户显式勾选将口令托管至系统原生凭据库，30 天内免 2FA 后台静默续期，并内置单次错密即熔断防 AD 锁号机制）**与**模式 B（严格零存密纯浏览器模式，依赖持久化 Profile + 活跃保活，仅在会话过期后弹窗输密且免 2FA）**。
3. **第三层（平台侧平滑演进）**：短期推动 `FB-IAM-06` 补齐 IAM `email` / `givenName` 声明，自动消除邮箱前缀手输；长期若企业邮箱侧开通 Coremail XT5 CAS / OIDC SSO，桌面端可直接切换至受管 SSO 轨道，无需重构上层接入契约。

## 3. 第一层：首登一步绑定

### 3.1 桌面端内嵌受控连接模态窗

当前方案通过系统默认外部浏览器打开本机受管连接页（`/coremail/connect`），存在窗口割裂、来回切换及关闭时机不可控的问题。桌面端（`forge-desktop`）将复用既有 IAM 隔离登录窗口的进程模型，为 Coremail 激活提供内嵌受控模态窗：

- **独立隔离 Session**：使用独立 Electron partition（不与工作区主窗口或 IAM 登录 partition 共享 Cookie/Storage），仅允许访问 Coremail 本地受管回调地址与受控企业邮箱域名。
- **单飞与生命周期绑定**：与 `CORP-DSH-DESIGN-032` 的后台激活单飞锁对齐；主窗口关闭或应用退出时同步清理模态窗句柄，迟到回调丢弃。
- **员工 Web 端回退**：非桌面宿主（员工独立 Web 端）保持既有受管本地连接页与后台轮询自动恢复行为，两端共享同一套受管协议。

### 3.2 身份预填与阶梯降级策略

遵循“绝不盲猜拼接错误邮箱”的原则，Forge 仅向 Coremail 受管入口传递有界 `identity_hint`（已在 [PR #852](https://github.com/hrygo/heluo-forge/pull/852)、[PR #134](https://github.com/hrygo/Zy-Mail/pull/134) 与 [PR #853](https://github.com/hrygo/heluo-forge/pull/853) 落盘基础设施），并按以下优先级阶梯预填：

| 优先级 | 信息来源 | 预填行为 | 当前可用性 |
| --- | --- | --- | --- |
| P1 | IAM UserInfo `email` 字段 | 自动写入受管连接身份，跳过身份确认页，直接落到 Coremail 登录框并预填完整邮箱。 | 底座已就绪，待平台侧 `FB-IAM-06` 放行字段。 |
| P2 | IAM `givenName`（OA 账号）+ 受控企业配置 `defaultEmailDomain` | 仅当企业私版显式配置了映射开关与默认邮箱域名时，组合预填至连接表单，仍允许用户编辑确认。 | 待 `FB-IAM-06` 口径闭环后启用。 |
| P3 | 受管浏览器 Profile 中已存在的 30 天 `uid` Cookie | 历史已登过的设备自动保留邮箱输入框，无需重复输入。 | 现网立即可用。 |
| P4 | IAM `name` / `pinyin` 提示 + 受控默认邮箱域名后缀 | 连接表单预填显示名与域名后缀占位，用户仅需输入一次邮箱前缀即可；确认后持久记住，后续不再询问。 | 现网立即可用。 |

### 3.3 合并授权确认与自动恢复

- 当桌面模态窗由小原 Work 主动拉起时，将“同意由受管组件连接企业邮箱”与“登录 Coremail”合并在单次视图内呈现，减少一次额外页面跳转。
- Forge 宿主在发起 `begin_setup` 后启动后台低频轮询（见 [PR #853](https://github.com/hrygo/heluo-forge/pull/853)），一旦检测到受管服务进入已认证且健康状态，立即自动关闭模态窗、完成 `dsh-mail` 挂载并刷新工作区邮件入口，无需用户返回手工点击“重试”。

## 4. 第二层：30 天无感保活双模式

由于 `Coremail` 与 `Coremail.sid` 均为会话级 Cookie，而服务端设备信任有效期约为 30 天，决定日常体验的关键在于**会话 Cookie 失效后如何恢复**。本设计基于 Coremail 运行时既有的 `src/auth/mode.js`、`src/auth/credentials.js` 与 `src/auth/keepalive-runner.js` 能力，定义两种受控运行模式，由企业私版策略开关控制：

### 4.1 模式 A：系统原生凭据库显式托管 + 30 天免 2FA 静默续期（推荐默认）

1. **显式用户授权**：在首次登录 Coremail 模态窗中，明确提示用户勾选“信任此设备（30 天内免二次验证）”，并提供独立可选项“允许通过本机系统凭据库安全记住邮箱口令，以便 30 天内自动保持登录”。
2. **凭据零经手 Forge**：若用户同意，口令由 Coremail 受管运行时直接写入当前操作系统的原生安全凭据库（macOS Keychain、Windows Credential Manager、Linux Secret Service），通过 stdin 管道传递，不出现在命令行参数、不落明文文件、不回传 Forge 进程。
3. **静默无感续期**：
   - 正常工作期间，受管服务通过轻量健康探针维持会话活跃；
   - 当电脑重启、休眠唤醒或会话 Cookie 过期导致 `keepalive-runner` 收到明确的 `api-rejected` 信号时，受管运行时在后台无头模式下加载持久化 Playwright Profile（携带着 `Coremail.auth.<邮箱>` 设备签名）并从系统凭据库读取口令自动完成登录；
   - 因设备仍处于 30 天服务端信任窗口内，Coremail 服务端直接跳过 2FA，约 2–3 秒内完成无感续期，用户零感知。

### 4.2 强制防 AD 锁号熔断机制（模式 A 必备护栏）

因企业目录口令存在定期轮换策略（例如每 90 天改密），模式 A 必须内置严格的**单次错密即熔断**状态机，杜绝后台自动重登导致 AD 账号被锁：

- **精确区分错误类型**：
  - `network_or_transient`（断网、超时、5xx）：按退避间隔跳过本次刷新，不消耗失败计数，不触发弹窗。
  - `auth_credentials_rejected`（登录页返回账号或口令错误、口令已过期、账号异常等明确鉴权拒绝）：**第 1 次失败即刻熔断**，置状态为 `credentials_rejected_circuit_open`。
  - `second_factor_required`（30 天设备信任到期或服务端主动要求重新 2FA）：立即停止无头尝试，置状态为 `reauth_2fa_required`。
- **熔断后的强制动作**：
  1. **零重试**：严禁对同一组已拒绝凭据发起任何二次后台登录尝试；
  2. **即时清除过期凭据**：立即调用系统凭据库删除接口（`deletePassword`）清除失效条目，防止进程重启后再次误用旧口令；
  3. **单次温和引导**：向工作区推送一次性提示“企业邮箱口令已更新，请重新验证”，用户点击后弹出内嵌模态窗输入新口令（30 天设备信任期内仍免 2FA），验证成功后自动解除熔断并按用户偏好更新凭据库。

### 4.3 模式 B：严格零存密纯浏览器模式（高合规可选）

若企业安全基线明确禁止任何客户端在系统凭据库中保存邮箱口令，私版配置可将策略设为 `disabled_browser_only`：

- 强制锁定 Coremail 运行时为纯浏览器认证模式（`mailbox-auth.json` 中 `mode: "browser"`），连接界面不展示“记住口令”选项，运行时不调用系统凭据库写接口。
- 仍持久化受管浏览器 Profile（保留 30 天服务端设备信任）并启用活跃保活（应用运行期间持续维持会话 Cookie）。
- 仅当电脑重启或长时间离线导致会话 Cookie 过期时，通过内嵌模态窗请用户输一次口令（已预填邮箱且 30 天内免 2FA），提交后自动关闭并恢复。

### 4.4 双模式对比与企业策略开关

| 维度 | 模式 A（`opt_in_default`，推荐） | 模式 B（`disabled_browser_only`，高合规） |
| --- | --- | --- |
| 口令存储位置 | 仅用户显式勾选后写入系统原生凭据库；Forge 不可见 | 零存密，不写入任何本地凭据库 |
| 电脑重启后体验 | 30 天内后台全自动静默续期，零弹窗、免 2FA | 弹一次内嵌模态窗输口令（预填邮箱、免 2FA） |
| 企业改密处理 | 首次错密立即熔断并清除旧凭据，提示重输 1 次，零锁号风险 | 用户下次重登时直接输入新口令 |
| 30 天设备信任到期 | 自动转入内嵌模态窗完成一次 2FA 并续签 30 天信任 | 自动转入内嵌模态窗完成一次 2FA 并续签 30 天信任 |
| 适用场景 | 绝大多数追求丝滑体验的企业员工终端 | 明确禁止本地凭据库托管口令的强监管部门 |

## 5. 核心状态机与安全隔离边界

### 5.1 登录与保活状态流转

```mermaid
stateDiagram-v2
    [*] --> Unbound: "首次激活 Coremail"
    Unbound --> FirstBindModal: "打开桌面内嵌模态窗 (带 identity_hint)"
    FirstBindModal --> ActiveSession: "账密 + 2FA + 勾选信任此设备"
    ActiveSession --> ActiveSession: "活跃保活探针 (session 有效)"
    ActiveSession --> SilentRefresh: "重启或会话过期 (api-rejected, 模式 A)"
    ActiveSession --> ReauthPasswordModal: "重启或会话过期 (模式 B)"
    SilentRefresh --> ActiveSession: "设备信任有效 + 系统凭据库静默重登成功"
    SilentRefresh --> CircuitOpen: "错密或改密 (第 1 次即熔断 + 清除旧凭据)"
    SilentRefresh --> Reauth2FAModal: "30 天设备信任到期 (需 2FA)"
    CircuitOpen --> ReauthPasswordModal: "用户点击重新验证 (免 2FA)"
    ReauthPasswordModal --> ActiveSession: "输新密成功并解除熔断"
    Reauth2FAModal --> ActiveSession: "完成 2FA 并续签 30 天信任"
```

### 5.2 安全与同源隔离清单

1. **浏览器 Profile 隔离**：Coremail Playwright 持久化 Profile 位于受管组件独立数据目录，与系统默认浏览器、桌面主工作区及 IAM 登录窗口完全物理隔离；退出应用时保留 Profile（以维系 30 天设备信任），但仅限当前操作系统用户可读（POSIX `0700` / Windows 用户目录 ACL）。
2. **凭据面最小化**：`Coremail.auth.<邮箱>`、`Coremail.sid`、`Coremail` Cookie 及系统凭据库条目仅由 Coremail 受管进程读取；Forge 宿主仅消费结构化状态码（如 `ready`、`needs_setup`、`credentials_rejected_circuit_open`、`reauth_2fa_required`），不接触任何会话令牌或口令原文。
3. **诊断与日志脱敏**：结构化事件、错误报告及公共仓库测试夹具严禁包含真实邮箱域名、用户姓名、工号、口令或 `Coremail.sid` / `Coremail.auth` 载荷；仅记录阶段标识、受控错误码与时间戳。

## 6. 第三层：平台演进与分阶段 PR 交付矩阵

### 6.1 工程交付拆分

| 阶段 / PR | 归属仓库与分支 | 核心内容 | 当前状态 |
| --- | --- | --- | --- |
| **PR 1** | `hrygo/heluo-forge` [PR #852](https://github.com/hrygo/heluo-forge/pull/852) (`feat/iam-profile-email`) | `forge-core-iam` UserInfo `profileFields` 投影与私版配置支持可选 `email` 字段。 | Draft 已提交（待合入） |
| **PR 2** | `hrygo/Zy-Mail` [PR #134](https://github.com/hrygo/Zy-Mail/pull/134) (`feat/coremail-identity-hint`) | 受管 `begin_setup` 支持有界 `identity_hint: { name?, email? }` 自动装配与 `/coremail/connect` 预填。 | Draft 已提交（待合入） |
| **PR 3** | `hrygo/heluo-forge` [PR #853](https://github.com/hrygo/heluo-forge/pull/853) (`feat/coremail-auto-resume`) | Forge 透传 IAM `identity_hint`（含旧版运行时回退）及后台轮询审批自动恢复。 | Draft 已提交（校验已绿） |
| **PR 4** | `hrygo/Zy-Mail`（待开） | 实现模式 A / 模式 B 策略收敛、连接页显式授权托管系统凭据库、30 天免 2FA 无头静默续期，以及**单次错密即熔断 + 清除旧凭据**护栏，并向宿主暴露结构化熔断/需 2FA 状态码。 | 待实施 |
| **PR 5** | `hrygo/heluo-forge`（待开） | `forge-desktop` 接入 Coremail 内嵌受控模态窗、企业私版 `coremail.credentialVaultPolicy` / `defaultEmailDomain` 透传、熔断与 2FA 到期温和引导条，以及端到端状态同步。 | 待实施 |

### 6.2 平台侧协同演进（不阻塞当前落地）

- **短期（`FB-IAM-06` 闭环）**：推动企业 IAM 团队在 UserInfo 中补充 `email`（或正式明确 `givenName` 映射规则）。该字段一旦下发，PR 1–PR 3 链路自动生效，新员工首登连邮箱前缀也无需手工输入。
- **长期（企业开通 Coremail SSO）**：若未来企业邮箱侧通过 Coremail XT5 开通 CAS / OIDC 统一认证（登录页新增 SSO 类型），只需在受管运行时新增 `mode: "sso"` 适配轨道并在桌面端复用受控 IAM 票据交换，上层插件契约与桌面模态窗外壳保持不变。

## 7. 验收与测试矩阵

| 类别 | 验收场景 | 预期可判定结果 |
| --- | --- | --- |
| **首登一步绑定** | 新设备在桌面端完成 IAM 登录后首次触发邮件启用 | 弹出内嵌受控模态窗（不跳外部浏览器），自动带入姓名/默认域名提示；用户完成一次账密 + 2FA 并勾选信任设备后，模态窗自动关闭，工作区自动挂载 `dsh-mail` 就绪。 |
| **30 天内重启续期（模式 A）** | 用户已显式授权系统凭据库托管，重启电脑或清理会话 Cookie 后重开小原 Work | 后台无头静默续期成功，不弹 2FA、不弹登录窗；邮件工具直接可用。 |
| **企业改密防锁号（模式 A）** | 模拟企业目录口令已修改，后台静默续期收到鉴权拒绝 | **仅发起 1 次登录尝试即熔断**（抓包/日志核验零二次重试）；系统凭据库中旧口令立即被清除；工作区展示单次重验提示，用户输新密后免 2FA 恢复。 |
| **高合规零存密（模式 B）** | 私版策略配置为 `disabled_browser_only` | 连接页不展示记住口令选项，系统凭据库无写入记录；重启后弹出内嵌模态窗仅需输口令（预填邮箱且免 2FA）即可恢复。 |
| **30 天信任到期** | 模拟服务端设备信任过期或 `Coremail.auth` 失效 | 后台静默续期识别 2FA 挑战后立即停止重试，切换为 `reauth_2fa_required` 并引导用户通过模态窗完成一次 2FA，续签 30 天信任。 |
| **异常与退出清理** | 模态窗开启期间用户主动取消、关闭主窗口或触发应用更新 | 取消后台轮询与等待句柄，不遗留僵尸浏览器进程，不阻断核心工作区使用。 |
| **敏感信息与隔离检查** | 审计日志、Forge 诊断包与工作区 Renderer 上下文 | 零口令原文、零 `Coremail.sid` / `Coremail.auth` 泄漏；仓库 `sensitive:scan` 与 `check:docs` 全绿。 |
