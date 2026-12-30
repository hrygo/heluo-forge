# 子方案 5：同机共存并发锁、更新回退卸载与跨网切换闭环

## 文档信息

| 项 | 内容 |
| --- | --- |
| 文档编号 | CORP-DSH-DESIGN-032E |
| 文档名称 | 子方案 5：同机共存并发锁、更新回退卸载与跨网切换闭环 |
| 版本 | V1.1.0 |
| 文档状态 | 已废止 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-30 |
| 门禁 | 已废止归档（双态外挂与 iframe 融合路线已于 PR #1201 撤销）；现行唯一架构真源见 [小原邮件原生集成主设计](../xiaoyuan-mail-native-integration.md)（CORP-DSH-DESIGN-040）与 [整合吸收统筹规划](../../plans/2026-12-27-dsh-mail-absorption-master-plan.md)（CORP-DSH-PLAN-051） |

> [!NOTE]
> **已废止归档**：双态外挂与 iframe 融合方案已于 PR `#1201` 撤销，本文仅保留历史参考与原始编号，不构成现行实施依据。现行小原邮件唯一架构真源为[小原邮件（Zy-Mail）DSH 原生集成与重构规划方案](../xiaoyuan-mail-native-integration.md)（`CORP-DSH-DESIGN-040`）及[整合吸收统筹规划](../../plans/2026-12-27-dsh-mail-absorption-master-plan.md)（`CORP-DSH-PLAN-051`）。

> 所属主设计：[Coremail「一壳两用」与双形态端到端闭环架构总方案](../coremail-dual-mode-architecture.md)（CORP-DSH-DESIGN-032 V1.0.0） · 对应阶段：Phase 2 / Phase 3 · 核心改造范围：`services/forge-desktop/src/updater.mjs`、`services/forge-desktop/src/shell/update-controller.mjs`、`services/forge-desktop/drivers/`、跨进程排他锁与本地控制通道模块。

---

## 1. 闭环 5：同机共存与跨进程并发锁回路

针对同时安装「小原 Work」与「公网独立邮件 APP」（或同时运行传统 CLI）的混合办公电脑，必须保证**零 SQLite 数据库损坏、零认证分区冲突、零无声卡死、Windows/macOS/Linux 跨平台优雅接管**：

### 1.1 状态与认证分区物理隔离
- 两款桌面应用拥有独立 `appId`、`heluoUpgradeGuid`、独立桌面壳运行状态目录（第二层目录）及独立托盘图标；
- Coremail 持久化认证分区（`Partitions/coremail-auth-<accountHash>`）位于各自桌面壳的运行状态目录内，物理隔离、天然零锁冲突。

### 1.2 双文件操作系统排他锁与鉴权本地控制通道协议

为彻底消除静态 JSON 的 TOCTOU 竞态、Windows 强制文件锁阻断对端读元数据（`ERROR_LOCK_VIOLATION`）、POSIX 原子 `rename` 脱离锁 inode、PID 复用误判以及「接管时误杀小原 Work DSH 宿主」问题，在第三层目录根级采用**双文件排他锁 + 本地 Control Socket** 协议：

1. **专用空锁文件（`instance.lock`，永不 unlink / rename）**：由持有者 Electron 主进程自 `reconcileConcurrency` 起持续以 OS 排他锁（macOS/Linux `flock(LOCK_EX | LOCK_NB)` / Windows `LockFileEx(LOCKFILE_EXCLUSIVE_LOCK | LOCKFILE_FAIL_IMMEDIATELY)`）打开持有，直至主动释放或进程退出（OS 内核自动回收）。
2. **独立元数据文件（`instance-lock.json`，权限 `0600`）**：仅在持有 `instance.lock` 期间以 `tmp + rename` 原子写入，对端进程在 Windows 与 POSIX 上均可无锁冲突读取，并扩展记录后端子进程指纹以精准支撑 `orphan-reclaim`：

```json
{
  "schema_version": 2,
  "holder": "xiaoyuan-work | coremail-standalone | cli",
  "pid": 12345,
  "processStartTime": "2026-12-12T04:00:00.123Z",
  "runtimePid": 12399,
  "runtimeStartTime": "2026-12-12T04:00:01.050Z",
  "port": 30812,
  "version": "1.0.0",
  "controlSocketPath": "<stateDir>/run/coremail-control.sock",
  "controlToken": "<256-bit-random-token>"
}
```

3. **本地控制通道线协议（HTTP/1.1 over UDS `0600` / Windows Named Pipe）与超时契约**：与 `032C` 端点一保持对称，仅暴露两条路由（连接超时 `2s`，`release-coremail` 响应超时 `35s`；请求头 `x-coremail-control-token: <256-bit token>` 经 `crypto.timingSafeEqual` 校验；成功返 `200 { "ok": true }`；错误码 `401 UNAUTHORIZED`、`409 RELEASE_IN_PROGRESS`、`504 RELEASE_TIMEOUT`）：
   - `POST /control/focus`：唤起已运行桌面应用主窗口并置顶；
   - `POST /control/release-coremail`：命令持有者优雅释放 Coremail 业务数据目录（两级超时：`5s` 展示 WAL 进度，优雅停服 `SIGKILL` 硬上限 `30s`）——
     - **当持有者为小原 Work**：仅中止在途 Coremail 认证、优雅停服内嵌 Coremail 子进程、执行 SQLite `PRAGMA wal_checkpoint(TRUNCATE)`、关闭 DB 句柄并释放 `instance.lock`，**保持小原 Work 与 DSH 主体继续正常运行，不退出 DSH 宿主**；
     - **当持有者为公网独立 APP**：执行相同停服与 WAL checkpoint 流程后释放 `instance.lock` 并干净退出。
4. **冲突判定与协调回路（在 IAM 门禁通过后由 `Driver.reconcileConcurrency()` 执行）**：
   - **无锁或死锁/残留锁**：若 `instance.lock` 抢占成功，即表明无活体持有者，直接清理陈旧 `instance-lock.json` 并接管（再由 `orphan-reclaim` 按 `runtimePid`/`runtimeStartTime` 清理残余真孤儿）。
   - **活锁（`instance.lock` 已被占用）**：读取 `instance-lock.json` 获取对端信息并展示共存协调页，提供三个无歧义分支：
     - **「切换到已运行的工作台」**：调用 `focus` 唤起对端主窗，当前进程干净退出；
     - **「安全接管到当前应用」**：调用 `release-coremail` 等待对端完成 WAL checkpoint 并释放 `instance.lock`；若大库 WAL checkpoint 超过 `5s`，界面展示实时进度与「继续等待 / 放弃接管」（硬上限 `30s` 绝不 `5s` 盲目硬杀）；若对端 `pid` 存活但 Control Socket 超时无响应，弹出明确故障提示引导用户手动关闭对端或放弃接管；
     - **「取消退出」**：不改动任何现场，干净退出。

---

## 2. 闭环 6：自动更新、数据迁移、失败回退与干净卸载回路

### 2.1 签名更新、双壳共享库兼容与分平台看门狗回退闭环

```mermaid
flowchart TD
    U1["后台/手动触发更新检查<br/>(复用 updater.mjs + Ed25519 验签)"] --> U2{"有新版本且未命中 blockedVersion?"}
    U2 -- "无/网络异常/已阻断版本" --> U2E["静默记录脱敏日志(手动检查则展示可读提示)"]
    U2 -- "有新版本" --> U3["下载更新包并校验 SHA-256<br/>(无 Playwright 闭包, 包体精简约 150 MB)"]
    U3 -- "校验失败" --> U3E["丢弃损坏包，保留当前版本并提示稍后重试"]
    U3 -- "校验通过" --> U4["用户确认重启更新 → 执行 Driver.onUpdatePrepare()<br/>中止在途认证 + 停 Coremail 后端 + SQLite WAL checkpoint + 写入分平台旧版快照"]
    U4 --> U5["启动安装器原子替换应用程序只读安装目录"]
    U5 -- "安装失败或新版本连续 2 次启动崩溃" --> U5E["看门狗自动回退旧版快照(或 root 包提示降级) + 记录 blockedVersion 防升级死循环"]
    U5 -- "替换成功" --> U6["新版本首启执行只读数据库迁移预检(Expand-Contract)"]
    U6 -- "迁移预检与执行成功" --> U7["清零 boot-watchdog.json，清理过期临时包，进入工作台"]
    U6 -- "旧版壳遭遇不兼容未来 Schema(Fail-Closed)" --> U8["拒绝写库，保留完整备份<br/>展示明确「请升级小原 Work / 独立客户端」指引(绝不损坏历史邮件)"]
```

#### 双壳共享 SQLite 演进约束（Expand-Contract）
- 为避免「公网独立版先升级执行新 Schema 迁移，导致尚未升级的小原 Work 锁死内网邮箱」，所有 SQLite Schema 变更必须严格遵守 **Expand-Contract 向后兼容原则**：
  1. **Expand（N → N+1）**：仅允许新增表、新增可空/带默认值列与新增索引，确保旧版 N 在只读与常规写路径下仍可兼容读取；
  2. **破坏性 Contract 变更**：必须在小原 Work 与公网独立 APP 同步发版后间隔至少一个稳定周期执行；若旧版壳检测到无法兼容的更高主版本号，必须 Fail-Closed 拒绝写库并弹出清晰指引（「当前本地邮件库已被更高版本客户端升级，请先升级当前应用」），绝不静默锁死或损坏库文件。

#### 分平台原子替换、看门狗状态契约与特权包边界
- **看门狗状态文件（`<USER_DATA_DIR>/boot-watchdog.json`）**：`{ "version": string, "consecutiveBootFailures": number, "blockedVersion": string | null, "lastBootStartedAt": string }`。
- **计数、阈值与清零规则**：每次启动先核对 `file.version`：若 `file.version !== currentVersion`，则将 `version` 更新为 `currentVersion` 并将 `consecutiveBootFailures` 重置为 `1`（再检查 `blockedVersion`）；否则递增 `consecutiveBootFailures`。当 **`consecutiveBootFailures >= 2`** 时触发自动回退（或 root 托管包降级指引）并将该版本写入 `blockedVersion`。**严禁在 `before-quit` 时无条件清零**（防止新版本因 SQLite ABI 异常弹出报错框后 `app.quit()` 或启动白屏被用户手动关闭而误清失败计数）。仅当满足以下任一条件时清零：**（a）主窗口就绪且本地后端 `/api/health` 返回 `200`**；或 **（b）`before-quit` 发生时启动状态机明确停泊于健康预启动人工门禁态（`AWAITING_IAM_LOGIN` 或 `AWAITING_CONCURRENCY_RELEASE`）且无任何启动错误记录**。其余在 `preflight`/`spawnRuntime`/渲染报错后或未完成启动时的退出均保留递增后的失败计数。
- **用户可写安装 vs Root 特权安装边界**：

| 安装类型 | 旧版快照与原子替换策略 | 连续 2 次启动崩溃处置 |
| --- | --- | --- |
| **用户可写安装**（用户可写 macOS `.app`、per-user Windows NSIS、Linux `AppImage`） | 更新前备份至 `<stateDir>/rollback/prev.app`、`prev/` 或 `prev.AppImage` 软链，原子替换后重启 | 连续 2 次未达健康就绪即崩溃时，由启动看门狗自动换回旧版快照并将该版本写入 `blockedVersion` 防升级死循环 |
| **Root / 管理员托管安装**（Linux `.deb`/`.rpm`、管理员权限 macOS `/Applications`） | 交由系统包管理器或提权安装器事务维护，非特权进程严禁尝试应用内二进制覆盖（防 `EACCES`） | 写入 `blockedVersion` 抑制再次自动拉取该版本，并展示清晰的包管理器降级命令与诊断指引 |

### 2.2 干净卸载闭环

通过操作系统标准卸载入口（macOS 移除应用 + 辅助清理脚本 / Windows 卸载程序 / Linux 包管理器卸载）执行：
1. 优雅停止后台 Coremail 子进程、中止在途认证任务并退出托盘；
2. 清理本壳对应的孤儿进程、本地控制套接字与开机自启注册项；
3. 移除**第一层（应用程序只读安装目录）**与**第二层（该桌面壳的运行状态与日志目录，含其托管的认证分区与回退快照）**；
4. 对**第三层（用户主目录下的 Coremail 本地业务数据目录）**，在卸载向导中**显式询问用户「保留本地邮件数据（默认勾选）」或「彻底清除」**，绝不静默删除用户历史邮件与附件归档。

---

## 3. 闭环 7：跨网切换回路

面向内网 `dev`、办公网 `office` 与公网 `public` 的移动办公场景，严格遵循 `CORP-DSH-ARCH-008`（不跨网静默回退原则），确保跨网切换无堵点：

| 切换场景 | 行为闭环与数据衔接 |
| --- | --- |
| **公司办公网（`office`）→ 回家公网（`public`）** | 小原 Work 探测到企业内网不可达后，展示清晰的区域网络诊断，**不静默切往公网**；员工打开公网独立邮件 APP，通过公网 IAM 认证后因两壳共享同一 `tenantEnv`（`prod`）与 `canonicalAccountEmail`，**精准命中同一 `accounts/prod-<accountHash>/` SQLite 邮件库与附件缓存**，实现无缝历史库衔接（各自写入独立的 `api-session.<shellId>.json` 互不冲突） |
| **公网 → 回到公司内网/办公网** | 若公网独立邮件 APP 仍在后台运行，员工打开小原 Work 时触发闭环 5 共存协调，点击「安全接管」即经本地控制通道完成优雅停服与 WAL checkpoint，无缝切回小原 Work 内置融合态 |
| **双壳设备信任延续与单端 `sid` 自动恢复** | 两款桌面壳各自维护独立的 `persist:coremail-auth-<accountHash>` 分区，互不干扰；若企业 Coremail 服务端存在单端 `sid` 互踢策略，切换至另一桌面壳后，新接管壳自动通过自身持久化分区执行一次隐藏窗静默续期，在 30 天设备信任期内无感自动恢复 |
