# 凭据存储提供器

状态：可用（开发实现，非生产就绪）。`@heluo/forge-core-credentials-keychain` 为 DSH `ctx.credentials` 提供本机 SQLite 值级加密存储，并向 IAM 注入独立的联合原子存储服务。Node 24 本机离线测试不能代替 Windows、麒麟、Electron 宿主及企业环境实机取证，验证边界见[凭据存储实测边界](../../docs/design/verification/forge-credentials-keychain.md)。

## 目录结构与核心导出

| 路径 | 职责 |
|---|---|
| `src/index.mjs` | Host 入口与公开导出（`apply`、`validateConfig`、`defaultStoreDirectory`、`createCredentialStore`、`createJointStore`、`openCredentialReader`、`setCredential`、`setIamClientSecret`、`setManagedIamClientSecret`、`createMemoryBackend`） |
| `src/sqlite-backend.mjs` / `src/provider.mjs` / `src/credential-store.mjs` | SQLite 存储后端、数据库级异步逻辑锁、崩溃恢复标记与 `ctx.credentials` 适配 |
| `src/cipher.mjs` / `src/keyring.mjs` / `src/key-auth.mjs` / `src/key-paths.mjs` | AES-256-GCM 值级加密（绑定种类、键名、属主与 `kid`）、`D.keys/keyring.json` 管理与密钥绑定校验 |
| `src/joint-store.mjs` / `src/iam-client-secret.mjs` / `src/backend-registry.mjs` | 面向 IAM 的原子存储信任绑定（`iam-atomic-store`）、网关联合存储与机密客户端密钥保留域（`iam-client-secret-source`） |
| `src/cli-binding.mjs` / `src/cli-store-binding.mjs` / `src/default-store-directory.mjs` | 受管 Host 的用户级 CLI 回执（`schema: 2`）、`credentials-store-location` 发布与跨平台默认存储目录解析 |

## 存储与安全边界

- **值级加密与明文元数据**：每个 `ref` 与 `record` 的值以随机 IV 经 AES-256-GCM 单独加密后写入 `credentials.sqlite`，AAD 绑定种类、完整键名、属主与 `kid`；存储键、类型、属主、密钥版本、修订号与更新时间明文存储。`payload` 中的字符串 `subject` / `ownerSubject` 会作为属主字段保存，**不得存放令牌等秘密**。篡改返回 `CRED_DECRYPT_FAILED`，缺密钥返回 `CRED_KEY_UNAVAILABLE`。
- **目录布局与权限**：选定存储目录为 `D` 时，数据库位于 `D/credentials.sqlite`，密钥位于同级 `D.keys/keyring.json`。发现旧布局 `D/keyring.json`、两处 keyring 共存或缺密钥绑定的旧库时一律拒绝使用并保留原物。POSIX 下目录须为 `0700`、文件须为 `0600` 且属当前用户；代码不检扩展 ACL，Windows NTFS ACL 隔离尚未实机验证。keyring 中的 Base64 为编码而非二次加密，同账户进程仍可读取、改写或回滚文件。
- **并发锁与原子提交**：仅支持同机、同 PID namespace 的本地文件系统。写操作共用数据库级短事务逻辑锁，异步回调不占用 SQLite 写事务，凭据提交与释放锁在同一事务内完成。释放受阻时发布私有完成标记供后续安全回收（失败报 `CRED_LOCK_RECOVERY_FAILED` 并关闭）。`meta.active` 是活动密钥真源，切换前先落盘 keyring 并同步目录（Windows 目录持久性待实证）。
- **初始化与旧存储共存**：首次建库由初始化标记协调并发，中断且完整性不明时保留文件并拒绝写入。旧 `credentials.json` / `credentials.key` 与新库共存且绝不自动读取、迁移或删除，旧版用户须重新登录或录入；已有完整 SQLite 库升级后继续沿用。

## 密钥生命周期与备份

- **密钥生成与轮换**：首次写入新库时随机生成 `k1`，重启复用且不按时间自动轮换。存储层提供显式 `rotate(kid)`（先落盘新密钥再切换数据库活动 `kid`，保留旧密钥以读取旧值；旧值在下次写入时按新密钥重封）。当前无用户命令、定时轮换、批量重封或安全删除旧密钥功能，**切勿手工删除旧密钥**。
- **备份与恢复**：
  1. 备份前关闭所有使用该存储的 Host、CLI 与相关进程；
  2. 将整个 `D` 与同级 `D.keys` 成对备份到受保护位置（备份含未加密密钥，须按密钥等级保护）；
  3. 恢复至新位置前确认目标 `D` 与 `D.keys` 均不存在，不得覆盖已有存储，恢复后核对权限；令牌仍受服务端过期与撤销状态约束。
- **防错配与遗留文件**：数据库保存密钥绑定校验，错配密钥即拒绝写入；旧版遗留的 `.keyring.json.*.tmp` 可能含密钥，应按敏感文件保护且不自动删除。目标机备份恢复与平台权限仍待实测。

## 装配与读取

- **组合顺序与隔离门禁**：企业组合须先挂载本包并禁用官方 `dsh-credentials-local`，再挂载 `@heluo/forge-core-iam`。组合根将内置 SQLite 后端绑定到当前 provider 并注册独立 `iam-client-secret-source`（只读 `iam-client-secret/<ref>` 保留域，通用读写与枚举不可访问；管理员预置与轮换见[凭据访问说明](../forge-core-iam/docs/credential-access.md#9-管理员预置与轮换-iam-客户端密钥)）。事件监听失败日志不记录键名或秘密。
- **目录解析与环境变量**：`storeDirectory` 省略时采用平台用户目录：
  - macOS：`~/Library/Application Support/HeluoForge`
  - Windows：`%LOCALAPPDATA%/HeluoForge`（`LOCALAPPDATA` 缺失或非绝对路径时退至用户目录 `AppData/Local/HeluoForge`）
  - Linux：`$XDG_DATA_HOME/HeluoForge`（无效时 `~/.local/share/HeluoForge`，不自动迁移旧默认目录）
- **CLI 与只读接口**：CLI 与 Host 必须共用同一目录与命名空间；CLI 支持 `HELUO_FORGE_STORE_DIRECTORY`。`openCredentialReader` 提供只读记录/引用读取；`setCredential` 写入一个通用引用，供员工安装器经插件 CLI 的内部入口写入员工包交付的密钥，见[员工包交付的其余密钥](../forge-core-iam/docs/credential-access.md#员工包交付的其余密钥)；没有供管理员预置通用引用的命令。Host 桥接鉴权规则见[凭据访问说明](../forge-core-iam/docs/credential-access.md)。
- **测试内存后端**：注入内存后端须显式 `allowEphemeral: true`，不获得 IAM 可信声明，也不作为生产后备；无明文文件或系统钥匙串回退。

### 用户级 CLI 回执

- **绑定切换**：受管桌面 Host 启动时切换 `heluo-desktop` profile 的 CLI 绑定代号；更新失败且非目录缺失/占用时，须确认本端 profile 登记已撤销后方可继续挂载，否则拒绝挂载并要求修复命令行登记。CLI 会话绑定只认 `heluo-desktop` profile 的桌面会话，`web` profile 的命令行绑定分支已移除。
- **准入与策略摘要**：CLI 仅接受锁定 DSH 安装依赖及对应 profile 的企业底座/研发组合。Host 在底座与 IAM 服务就绪时发布 `schema: 2` 回执（不要求用户已登录），记录规范化的数据与密钥目录路径、文件系统标识及生效策略摘要，并通过 `credentials-store-location`（`pinned: true`）向策略层固定保护路径。
- **安全边界**：移动、重建或重指存储目录后须重启对应 Host 重建回执；该门禁不提供同账户进程隔离，也不验证 DSH 安装本体的供应链完整性。

## macOS 与开发试点边界

- **macOS 边界**：默认存储位于用户 `Application Support` 目录，未签名宿主不依赖系统钥匙串应用签名 ACL；文件权限仅隔离其他 OS 账户，不隔离同账户进程。
- **开发/试点覆盖层（非生产）**：隔离测试可通过 `storeDirectory` 指向临时目录配合合成凭据；严禁在仓库、日志、命令参数或报告中保存真实 Key 与令牌，测试配置不构成生产准入证据。

## 验证

```sh
pnpm --filter @heluo/forge-core-credentials-keychain test
pnpm check
```

单元与集成用例覆盖信封认证、密钥轮换、双键条件提交、异步锁、崩溃拒绝与恢复及 SQLite 明文扫描。Node、操作系统、Electron 与企业链路需分别实测，最新状态见[设计索引 §2.2](../../docs/design/README.md#22-实现与验证入口)。
