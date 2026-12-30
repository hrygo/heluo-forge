# IAM 身份、令牌与业务凭据接入指南

用户在 DSH 登录企业 IAM 后，IAM 负责保存、刷新和清理会话；下游功能按需读取当前登录人和访问令牌，不自行管理 IAM grant 或刷新令牌。

本指南包含按运行环境选择的接入方式、业务凭据存取、本地 UAT 与错误处理。[§1 最短路径](#1-最短路径)适用于命令行调用。

| 项目 | 说明 |
|---|---|
| 适用读者 | 开发 DSH Host 插件、同源页面或需要用户身份的 DevOps、Gitee 等命令行工具的开发者 |
| 可读取的信息 | 发行者、用户标识、登录状态、访问令牌与过期时间 |
| IAM 的职责 | 登录、会话保存、令牌刷新和退出 |
| 最后更新 | 2026-12-24 |

先按代码的运行位置选择入口；身份接口返回的快照不含访问令牌。

| 运行位置 | 身份 | 访问令牌 |
|---|---|---|
| DSH Host 插件 | `ctx.iam.getSession()` | `ctx.iam.getAccessToken()` |
| 已认证的 DSH 同源页面 | `GET /api/forge-iam/session` | `POST /api/forge-iam/token` |
| 独立命令行或子进程 | `heluo-forge auth whoami --json` | `heluo-forge auth token` |
| 需要桌面 Host 协助刷新的本机进程 | 同上；`whoami` 始终读取本地记录 | 将 `HELUO_FORGE_IAM_URL` 指向运行中的桌面 Host，再调用 `heluo-forge auth token` |

本指南针对用户在 DSH 内交互的身份。无人值守的应用 Agent 使用按应用和环境管理的凭据，不能将当前用户的 IAM 访问令牌当作应用凭据；设计边界见[网关凭据双模式支持设计](../../../docs/design/credential-modes.md)。

---

## 1. 最短路径

可启动子进程的工具可通过 CLI 读取：

```bash
heluo-forge auth whoami --json   # 登录身份和状态
heluo-forge auth token           # 访问令牌（stdout 只有令牌一行）
```

小原 Work 桌面版在首次初始化时登记命令行目标。先启动桌面应用，使 Host 确认凭据绑定，再从新终端调用。命令未找到时可使用安装器给出的绝对路径，或从桌面托盘选择「修复命令行工具」。包装配和平台验收状态见[分发方案](../../../docs/plans/2026-12-04-iam-cli-distribution.md)。

`auth` 只读取桌面应用的会话，没有会话选项：本机 Web 版已退役，带 `--session` 的调用在打开凭据库前按用法错误返回 64，继承的 `HELUO_IAM_DESKTOP` 不参与选择。使用桥接时，`HELUO_FORGE_IAM_URL` 须指向桌面应用的本机 Host。

已安装插件、但命令行目标尚未登记时，可由 Node 24 执行 profile 中的 IAM 脚本，读取同一桌面会话。桌面场景使用桌面应用所附 Node 或满足版本要求的独立 Node。

```sh
profiles="${DSH_HOME:-$HOME/.dsh}/profiles"
iam_cli="node_modules/@heluo/forge-enterprise-bundle/node_modules/@heluo/forge-core-iam/bin/heluo-forge.mjs"
node "$profiles/heluo-desktop/$iam_cli" auth whoami --json
```

`whoami --json` 的身份快照示例：

```json
{
  "status": "ready",
  "signedIn": true,
  "principal": { "issuer": "https://iam.corp.example/oidc", "subject": "000001" },
  "accessExpiresAt": "2030-01-01T09:30:26.000Z",
  "scope": "openid profile offline_access"
}
```

`auth token` 输出（成功时只有这一行）：

```text
sample-access-token
```

独立 Node.js 进程可通过子进程读取令牌：

```js
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** 读取当前用户的访问令牌；未登录时返回 null。 */
export async function currentToken() {
  try {
    const { stdout } = await run('heluo-forge', ['auth', 'token']);
    return stdout.trim();
  } catch (error) {
    if (error.code === 2) return null;
    if (error.code === 3) throw new Error('访问令牌不可用，请检查 DSH 会话');
    if (error.code === 4) throw new Error('无法读取本机凭据或连接 Host');
    throw new Error('无法执行身份读取命令，请检查安装与参数');
  }
}
```

---

## 2. 身份与令牌字段

身份快照包含以下字段：

| 字段 | 说明 | 例 |
|---|---|---|
| `status` | 当前会话状态 | `ready` |
| `signedIn` | 快照是否包含已登录会话 | `true` |
| `principal.subject` | IAM 返回的主体标识；是否为工号以企业契约为准 | `000001` |
| `principal.issuer` | 签发身份的 IAM | `https://iam.corp.example/oidc` |
| `accessExpiresAt` | 访问令牌到期时间，ISO 8601 格式 | `2030-01-01T09:30:26.000Z` |
| `scope` | 会话 scope | `openid profile offline_access` |

未登录时 `principal` 可能不存在，`accessExpiresAt` 和 `scope` 可为 `null`。`signedIn` 是本地身份快照，不证明令牌仍可使用或目标服务已授权。

**令牌**是不透明字符串，按被调用接口要求传递；不要假设它是 JWT 或依赖其内部格式。服务端是否接受该令牌取决于实际授权与接口契约。

访问令牌的有效期以 `accessExpiresAt` 和服务端策略为准，不应写死时长。

**身份接口不返回**姓名、部门、邮箱、角色或群组。界面如需显示姓名，应从获授权的数据源查询；也可显示 `subject`，不应假定它一定是工号。

---

## 3. 按运行环境选择入口

### 3.1 独立进程：`heluo-forge`

身份读取和令牌取用命令如下：

| 命令 | 用途 | 成功输出 |
|---|---|---|
| `heluo-forge auth whoami [--json]` | 查桌面应用当前账号的身份与登录态 | 身份 JSON 或 `000001 (https://iam.corp.example/oidc)` |
| `heluo-forge auth token [--json]` | 取桌面应用当前账号的令牌 | 仅令牌一行 |

退出码：

| 退出码 | 含义 | 调用方处理 |
|---|---|---|
| 0 | 成功 | 继续 |
| 2 | `auth token` 未登录 | 提示用户在 DSH 中登录 |
| 3 | `auth token` 的令牌已过期、临近过期或需要重新登录 | 检查 Host 会话与错误码；必要时重新登录 |
| 4 | 凭据存储缺失、损坏、不可访问，Host 拒绝或会话回读核验失败 | 检查存储、Host 与错误码 |
| 64 | 参数错误 | 修正调用参数 |

`whoami` 能读取存储时返回 0，未登录、已过期或记录状态为错误也是 0；判断登录态请同时查看 JSON 里的 `status` 和 `signedIn`。存储缺失、数据库或密钥文件损坏或无法访问时返回 4，stdout 为空，错误在 stderr。`whoami` 始终读取本地记录，不因设置 Host 地址而改走 Host。

用户级命令采用桌面 Host 的凭据目录与命名空间，并核对数据目录和密钥目录是否仍指向回执确认的物理目录。调用方已有的 `HELUO_FORGE_STORE_DIRECTORY`、`HELUO_FORGE_KEYCHAIN_SERVICE` 或 `HELUO_FORGE_KEYCHAIN_ACCOUNT_PREFIX` 若与回执冲突，命令退出 4。更新产品后，以及目录被移动、重建或重新指向时，启动对应 Host 重新确认。直接运行 profile 内脚本的调用方负责传入与 Host 一致的值。Linux 默认使用当前 XDG 目录。

`IAM_CLI_TARGET_UNAVAILABLE` 表示桌面应用的命令行登记或运行时不可用，`IAM_CLI_LAUNCHER_OUTDATED` 表示启动器版本过旧（登记 schema 高于当前启动器支持上限），`IAM_CLI_TARGET_OUTDATED` 表示桌面应用的命令行登记格式过旧，`IAM_CLI_PROTOCOL_MISMATCH` 表示启动器与当前桌面应用内置入口的协议不匹配（三者均应通过小原 Work 托盘菜单「修复命令行工具」处理，而非排查 `DSH_HOME`），`IAM_CLI_TARGET_INCOMPATIBLE` 表示安装目录/`DSH_HOME` 与命令行登记不一致，`IAM_CLI_BINDING_MISMATCH` 表示 Host 回执缺失、变化或不匹配。上述错误均退出 4。命令只读取凭据库，不写产品数据；执行环境禁止写登记目录（例如 Agent 沙箱只放行工作区内写入）时，启动器不创建登记锁，改按同一组登记、绑定与物理目录证据复核后返回，证据在调用期间变化时仍退出 4。首次挂载、配置变更或更新同一 profile 的企业底座与研发组合后，启动桌面应用以确认绑定。并存时，生效的取票门禁须与当前企业底座随包版本一致。`--json` 时错误以 `error.code` 和 `error.message` 写入 stderr。

`auth token` 失败时 stdout 为空、错误输出到 stderr；调用方应检查退出码。

未设置 `HELUO_FORGE_IAM_URL` 时，`auth token` 只读本地记录，不请求 Host 或 IAM，不写存储或刷新令牌；剩余有效期不超过 30 秒时拒绝返回，刷新或退出 pending 时也不返回旧令牌。离线 CLI 没有 Host 配置，不能核验当前 issuer、clientId 或 resource 是否与 Host 匹配；本地返回令牌不证明服务端授权。

离线命令在同一 SQLite 只读事务中读取机密客户端的 V2 会话，并核对预置记录的绑定与修订版本。预置记录缺失、不匹配或轮换后，旧会话须重新登录。此时纯文本 `whoami` 提示核对本机预置并重新登录，`whoami --json` 的 `status` 为 `error`。V1 公开客户端会话不读取客户端密钥。

设置 `HELUO_FORGE_IAM_URL` 后，`auth token` 通过本机 Host 桥获取令牌。Host 校验配置上下文并可按需刷新。CLI 回读时使用同一 SQLite 事务核对 V2 会话和密钥绑定，只接受属于同一会话且与当前记录一致的令牌。发生刷新时还须匹配该操作。缺少 `sessionInstanceId`、退出进行中、结果未确认或回读不匹配的会话不返回令牌。

```sh
# 将端口替换为运行中的桌面 Host 地址
HELUO_FORGE_IAM_URL=http://127.0.0.1:48388 heluo-forge auth token
```

配置 Host 地址后无法连接 Host 时返回错误，不自动改用离线读取。CLI 会自行读取桥接能力值，调用方无需将能力值放入命令参数。

### 3.2 DSH 同源页面：HTTP

经过 DSH 认证的同源页面可使用 HTTP：

| 目标 | 接口 | 成功返回 |
|---|---|---|
| 身份 | `GET /api/forge-iam/session` | 不含令牌的 Host 身份与时效快照 |
| 令牌 | `POST /api/forge-iam/token`，带 `x-forge-iam-request: 1` 和 `content-type: application/json` | `{"token":"…","expiresAt":"…"}` |

在已经通过 DSH Connection 认证的同源页面调用：

```js
async function readIamSession() {
  const response = await fetch('/api/forge-iam/session');
  const body = await response.json();
  if (!response.ok) throw new Error(body?.error?.code ?? 'IAM_SESSION_FAILED');
  return body;
}

async function readIamToken() {
  const response = await fetch('/api/forge-iam/token', {
    method: 'POST',
    headers: { 'x-forge-iam-request': '1', 'content-type': 'application/json' },
    body: '{}',
  });
  const body = await response.json();
  if (!response.ok) throw new Error(body?.error?.code ?? 'IAM_TOKEN_FAILED');
  return body; // { token, expiresAt }
}
```

两点说明：

- 这两个接口使用 DSH 的 Connection 鉴权；没有相应凭据的普通终端无法通过。`session` 返回 Host 的本地会话视图，不主动同步存储或刷新，可能与 CLI 的即时记录读取暂时不同。
- 同机非浏览器进程可使用 loopback 接口 `POST /api/forge-iam/bridge/token`，以 `authorization: Bearer <能力值>` 通过门禁。能力值只有桌面桥接记录 `heluo-iam/desktop-bridge-capability` 一份，Host 仅在匹配后解析令牌并按需刷新；非桌面能力值在解析令牌前拒绝。同账户进程可以读取本地密钥，此门禁用于区分登录形态。

### 3.3 DSH Host 插件：宿主服务

Host 插件声明 `iam` 依赖，在业务请求处理时调用宿主服务，不要自己读文件：

```js
export const inject = ['iam'];

export async function readCaller(ctx) {
  const session = ctx.iam.getSession();           // 身份，永远不含令牌
  const token = await ctx.iam.getAccessToken();   // 令牌，按需刷新
  return { session, token };
}
```

`getSession()` 是当前 Host 快照，两次调用不构成身份与令牌的原子绑定。需要严格绑定调用身份时，按业务自身的授权与上下文要求校验。

插件自己的授权页需要企业统一登录、且运行在桌面壳内时，不去取身份平台的 Cookie（插件也取不到）：调用 `ctx.iam.openTrusted({ pluginId, url, reason })`，由壳在保留的登录会话中打开该页面。它只答复窗口是否已打开与页面 origin，不返回任何凭据；不在桌面壳内或员工包未开启会话保留时以 `IAM_TRUSTED_OPEN_UNAVAILABLE` 拒绝，员工包未为该插件登记时以 `IAM_TRUSTED_OPEN_PLUGIN_UNKNOWN` 拒绝，调用方回到自己的既有登录路径。登记方式与错误码见仓库设计文档 `docs/design/plugins/forge-iam.md` §5.8。

### 3.4 保存业务插件自己的凭据

业务插件需要保存独立的 API Key 或服务令牌时，可使用宿主 `credentials` 服务的单引用接口。引用名在共享命名空间中须与其他插件区分，格式为字母或下划线开头的字母、数字和下划线；值须为非空字符串。

```js
export const inject = ['credentials'];

export async function savePluginCredential(ctx, value) {
  await ctx.credentials.set('MY_PLUGIN_API_TOKEN', value);
}

export async function readPluginCredential(ctx) {
  return (await ctx.credentials.resolve('MY_PLUGIN_API_TOKEN'))?.value;
}

export async function clearPluginCredential(ctx) {
  await ctx.credentials.unset('MY_PLUGIN_API_TOKEN');
}
```

凭据值由业务界面或其他受控输入提供，不写入日志或配置文件；未配置时读取返回 `undefined`。随员工包交付的令牌由安装器经 CLI 的内部入口写入，没有供管理员预置通用引用的命令，见[§9](#9-管理员预置与轮换-iam-客户端密钥)。单引用写入不等于多个记录的联合提交。IAM 的 access/refresh token 与授权记录 `heluo-iam/desktop-session` 由 IAM 管理，不通过该示例自行写入；网关个人 Key 使用 `ctx.iam.saveGatewayCredential()` 或企业账号页面，见 [IAM 开发者指南](<developer-guide.md>)。

### 3.5 存储与备份边界

业务代码通过上述接口访问身份和凭据，不直接操作存储文件。使用内置凭据组合且目录、命名空间一致时，CLI 与插件读取同一 SQLite 值级加密存储；隔离测试可将 CLI 的 `HELUO_FORGE_STORE_DIRECTORY` 与插件的 `storeDirectory` 指向同一仓库外目录。

以该目录为 `D`，新存储的数据库在 `D/credentials.sqlite`，密钥在同级 `D.keys/keyring.json`，不需要单独配置密钥目录。发现旧位置 `D/keyring.json`、已有数据库缺失密钥或密钥绑定时拒绝使用，保留原物且不自动迁移、绑定或重建。旧 `credentials.json` 和 `credentials.key` 保留且不读取、不迁移，不阻止 SQLite 存储使用；旧版用户需重新登录或录入凭据，已有完整的 SQLite 凭据继续使用。密钥文件本身未加密，同账户进程可以读取；分目录不提供按应用隔离。停用相关进程后的配对备份、恢复和权限边界见[凭据包说明](../../forge-core-credentials-keychain/README.md)。

### 3.6 读取企业配置

发布时给出的企业非密钥配置不在插件的行配置里，也不在环境变量里。安装器把统一配置文件复制到 profile 根目录，企业底座读它，并把每个命名空间公布在 `forgeEnterpriseBase` 上。插件从底座对象读自己那一段，下面的代码是示意：

```js
export const inject = ['profileContext', 'forgeEnterpriseBase'];

export function apply(ctx, config = {}) {
  // 宿主交来的 config 已填好 schema 的默认值，不能当覆盖层；
  // 覆盖层是补丁层写下的原始行配置。
  const row = ctx.fiber?.rawConfig ?? config;
  const merged = mergeConfig(ctx.forgeEnterpriseBase.myPlugin ?? {}, row);
  const settings = validateConfig(merged);   // 插件自己的校验器
  // 底座对象上没有 myPlugin 这一段，就是没有企业配置：按未配置状态处理，
  // 不回落到别的来源。
}
```

- 不读 `.heluo-enterprise-config.json`，不从 `process.env` 读发布配置键，也不导入声明 `services/forge-desktop/enterprise-config.mjs`。后两点由 `check:repo` 扫描。
- 覆盖层用 `ctx.fiber.rawConfig`，不用 `apply` 的入参。宿主先用插件的 schema 校验行，再把填好了默认值的归一化结果交给 `apply`；拿它合并，文件里的取值会被逐个换成默认值。没有 fiber 的直接嵌入以入参为行配置。
- 合并规则是对象逐层合并、数组与标量整体覆盖，行里写出的字段优先。参照实现在 `packages/forge-core-iam/src/enterprise-config-file.mjs` 的 `mergeConfig`。
- 密钥不在底座对象上，按引用从 `credentials` 读（§3.4），引用名是 `<命名空间>_<字段>`。
- IAM 是例外：它是运行期唯一读这份文件的插件，读取与解析由本包的 `@heluo/forge-core-iam/enterprise-config` 导出，企业底座从它导入。IAM 的行用 `configFrom: "unified-file"` 指明以文件为载体，见 [IAM 接入详细设计 §5.1](../../../docs/design/plugins/forge-iam.md#51-配置项规范)。
- 测试里拼一份底座对象即可，不必经过出包：各命名空间就是插件过去在补丁行里收到的那个对象，字段名与形态不变。

结构与读取次序的正文见[企业配置声明与读取机制 §7.2](../../../docs/architecture/enterprise-config.md#72-底座对象与读取次序)。

---

## 4. 令牌生命周期与安全边界

访问令牌的有效期以 `accessExpiresAt` 和服务端实际策略为准。刷新或退出后，旧令牌何时在服务端失效须由企业 IAM 与资源服务核验；本地拒绝返回旧令牌不等于远端撤销已完成。

- 每次请求前读取当前令牌，不把它长期缓存在磁盘、配置文件或进程全局变量中。
- 收到 401 时按实际接口语义核对登录态；403 通常需要核对资源权限，不能一律当作会话已更新。只有业务操作允许安全重试时，才在确认原因后重新取令牌并重试。
- 不要读取或使用 refresh token，也不要自行刷新；并发刷新可能使会话失效，刷新由 Host 管理。

---

## 5. 错误处理

| 现象 | 可能原因 | 建议提示 |
|---|---|---|
| 退出码 2 / `IAM_NOT_SIGNED_IN` | 用户未登录 | 请先在 DSH 中完成登录 |
| 退出码 3 / `IAM_REAUTH_REQUIRED` | 令牌过期、临近过期或当前刷新结果不可用 | 检查 DSH 会话；需要时重新登录 |
| 退出码 4 / `IAM_CREDENTIALS_UNAVAILABLE` | 凭据不可读取或会话回读核验失败 | 无法确认本机登录信息，请检查环境 |
| 业务接口返回 401 | 认证未通过，具体原因以业务接口为准 | 检查登录和接口配置；仍失败则联系管理员 |
| 业务接口返回 403 | 通常为权限或策略拒绝，具体以业务接口为准 | 核对资源权限或联系管理员 |

未登录与资源权限不足分别提示；不要将目标接口的 403 一律解释为需要登录。

---

## 6. 五个常见误区

1. 将访问令牌长期写入配置文件，导致令牌过期或敏感值泄露。
2. 自行使用 refresh token 续期，与 Host 竞争并可能使会话失效。
3. 只根据 `whoami` 退出码判断登录态；读取成功时未登录和过期也可能返回 0。
4. 将令牌写入日志、命令行参数或崩溃报告，使其暴露给日志收集器或同机进程。
5. 假设身份接口返回姓名，或将所有 `subject` 都当作工号。

---

## 7. 联调与自测

桌面壳是唯一登录形态，模拟登录在小原 Work 的认证窗口内完成。按[本地模拟验收指南](<local-mock-testing.md>)选择入口：已构建的模拟桌面包用 `bash scripts/probe/run-desktop-iam-uat.sh <模拟测试包.dmg>`（Apple Silicon Mac），已安装的桌面包用 `node scripts/probe/run-installed-mock-iam.mjs`。两个入口都打印或沿用各自的隔离与凭据目录；登录后如何在另一个终端读取身份和令牌，见[读取隔离会话](<local-mock-testing.md#读取隔离会话>)。

自动化使用隔离目录与合成会话，不直接构造或解析真实存储文件。`packages/forge-core-iam/test/cli-reader.test.mjs` 覆盖命令的身份、过期、不可用和桥接行为；`packages/forge-core-credentials-keychain/test/sqlite-composition.test.mjs` 覆盖独立 CLI 进程从 SQLite 读取合成会话。

## 8. 已知限制

- 模拟测试不能证明目标 DSH/Electron 宿主、企业 IAM 或网关的实际接入；各平台已验证范围见[设计索引](../../../docs/design/README.md#22-实现与验证入口)。
- 身份字段中的 `subject` 是身份提供方返回的标识；姓名等资料应从获授权的来源取得。
- 退出或刷新结果未确认时拒绝返回旧令牌，需要重新登录或按实际错误处理。

## 9. 管理员预置与轮换 IAM 客户端密钥

要求客户端认证的企业部署使用 `authMode: confidential`、显式 `clientAuthMethod` 及非秘密 `clientSecretRef`。方法为 `client_secret_basic` 或 `client_secret_post`，须与目标 IAM 客户端的 `token_endpoint_auth_method` 一致。授权码换票与刷新使用同一方法，授权码始终使用 PKCE S256。`clientSecretRef` 匹配 `^[a-z][a-z0-9-]*$`。公开客户端默认 `public` / `none`，仅适用于允许无客户端认证换票和刷新的部署。

管理员在目标 Host 使用的本机用户、凭据目录及命名空间预置密钥。[附录 A](#附录-a存储目录与命名空间)列出目录、service 与账号前缀的环境变量。`--issuer` 使用 Host 实际校验的 issuer（Discovery 模式采用文档声明的 `issuer`，不是 Discovery URL）；`--client-id`、`--method` 与 `--ref` 与部署配置精确对应。

```sh
heluo-forge client-secret set --issuer https://iam.corp.example \
  --client-id forge-console --method client_secret_post --ref enterprise-oidc
```

使用桌面应用安装的 profile 时，从 `heluo-desktop` profile 目录运行随包 Node 入口。桌面应用写入 `$DSH_HOME/profiles/heluo-desktop`，未设置 `DSH_HOME` 时从当前用户的 `.dsh` 目录定位。

```sh
node node_modules/@heluo/forge-enterprise-bundle/node_modules/@heluo/forge-core-iam/bin/heluo-forge.mjs client-secret set --issuer https://iam.corp.example --client-id forge-console --method client_secret_post --ref enterprise-oidc
```

由获准的密钥分发工具通过管道或重定向将原始 UTF-8 字节送入上述命令的标准输入。禁止在终端交互输入或回显密钥。末尾换行只有在属于密钥原文时才保留。原值不得进入命令参数、环境变量、配置补丁、制品或日志。管理员命令通过专用端口写入值级加密的 SQLite `iam-client-secret/<ref>` 记录，绑定 issuer、client ID 和方法。Host 通过独立受信端口读取，通用凭据接口拒绝访问该记录域。桌面同版覆盖的内部清理检查根据已消费交付的绑定摘要和引用，只读确认当前 Host 使用的默认凭据库中记录仍可解密且绑定一致。自定义凭据库保留交付文件供管理员核对。检查仅返回确认结果，密钥和用户会话不离开各自的读取入口。

在 IAM 管理端轮换后，使用 `client-secret set` 更新绑定一致的记录。若首次预置填错绑定，使用 `client-secret replace` 更正同一引用。目标参数取自私版配置，`--old-issuer`、`--old-client-id`、`--old-method` 填入上次预置的值，密钥仍经标准输入提供。记录缺失或旧绑定不符时，命令中止更新并报告 `IAM_CLIENT_SECRET_BINDING_MISMATCH`。

```sh
heluo-forge client-secret replace --issuer https://iam.corp.example \
  --client-id forge-console --method client_secret_post --ref enterprise-oidc \
  --old-issuer https://iam.corp.example/.well-known/openid-configuration \
  --old-client-id forge-console --old-method client_secret_post
```

每次写入产生新的修订版本。公开与机密模式分别使用 V1 和 V2 会话。切换模式、修改方法或引用、轮换密钥后，均须重新登录。若 Host 正在运行，在「设置 → 企业账号」点击「刷新」，等待 Host 重新核验会话，再点击「登录企业账号」。首次部署与每次轮换均须在目标 IAM 核对实际生效时间，以新会话验证计划续期提交成功（`refresh-committed`）并继续处于 `ready`。

### 员工包交付的其余密钥

除 IAM 客户端密钥外，员工包还交付其他扩展的密钥，目前是小原的两个 Pulsar 令牌。这类密钥只随员工包交付：出包时写进包内的密钥清单，每个密钥一个加密文件；安装器核对清单后，经已安装插件 CLI 的内部入口把每一条写入所选端内置凭据组合的一个引用，再删除文件。没有供管理员预置这类引用的命令：原先的 `credential set` 已收掉，按未知命令拒绝（退出码 64，不写任何东西）；「安装包只列出引用、不内嵌密钥、由管理员在安装前写入」的形态不再提供。

内部入口 `--deliver-secret`（单条）与 `--deliver-secrets`（一次交付多条时由安装器调用）只供安装器使用：不在 CLI 的用法里列出，不作为给人使用的命令维护，也不承诺跨版本稳定。安装器与它调用的 CLI 同在一个员工包里，随同一个版本交付。单条的取值按原始 UTF-8 字节从标准输入读到底；多条经标准输入的 JSON 清单以 base64 携带各条取值，由同一个进程逐条写入并向标准输出回报各条引用与状态，均不进命令参数、环境变量、配置、制品或日志。2026-12-18 项目负责人改判多条合并写入：仅多条场景发生，单条与 macOS/Linux 无批量开销；IAM 客户端密钥仍走独立的 `client-secret set`，不进入此入口，维护锁与记录域语义不变；任一条失败即停止，整批保留尚未删除的密文文件，重跑时已写入条目按 `--if-unchanged` 不再重写。

| 规则 | 内容 |
|---|---|
| 输入 | 只从标准输入读，按原始字节读到底，须非空。标准输入是终端时拒绝 |
| 引用名 | 字母、数字与下划线，不以数字开头，与 §3.4 的引用名规则相同。员工包为交付的密钥生成的引用名是 `<命名空间>_<字段>`，如 `xiaoyuan_dev_pulsar_token` |
| 存储位置 | 凭据库目录与命名空间的解析和 `client-secret set` 相同，见[附录 A](#附录-a存储目录与命名空间)。它写的是通用凭据，碰不到 IAM 客户端密钥的记录域 |
| `--if-unchanged` | 取值与已存的一致时不重写。安装器带这一项调用，从同一份包重装不产生写入 |
| 身份与锁 | 不使用员工身份，不经受管写入接口，不取安装维护锁，不改动 IAM 的绑定登记。插件运行时仍经 `ctx.credentials` 按 [§3.4](#34-保存业务插件自己的凭据)读取 |
| 退出码 | `0` 成功；`64` 用法错误，包括缺 `--ref`、多余或重复的选项、引用名不合规与标准输入是终端；`4` 写入失败，包括标准输入为空与凭据库不可用 |
| 输出 | 只有一行说明与引用名，不回显取值 |

## 附录 A：存储目录与命名空间

| 变量 | 默认 | 作用 |
|---|---|---|
| `HELUO_FORGE_STORE_DIRECTORY` | 平台用户目录 | 指向与 Host 相同的存储目录；密钥目录由此确定，旧同目录 keyring 不兼容 |
| `HELUO_FORGE_IAM_URL` | 未设置 | 使用 `127.0.0.1` 或 `[::1]` 的 HTTP(S) 地址连接 Host 桥；不跟随重定向 |
| `HELUO_FORGE_KEYCHAIN_SERVICE` | `heluo-forge` | 凭据命名空间的 service |
| `HELUO_FORGE_KEYCHAIN_ACCOUNT_PREFIX` | `iam` | 凭据命名空间的账号前缀 |

## 附录 B：错误码对照

| 码 | 出现位置 | 含义 |
|---|---|---|
| `IAM_NOT_SIGNED_IN` | 退出码 2 / HTTP 401 | 没有会话 |
| `IAM_REAUTH_REQUIRED` | 退出码 3 / HTTP 401 | 令牌过期、临近过期或刷新结果不可用，按会话状态处理 |
| `IAM_INVALID_GRANT` | 退出码 3 / HTTP 401 | 会话记录无效或退出结果未确认，需重新登录 |
| `IAM_CREDENTIALS_UNAVAILABLE` | 退出码 4 / HTTP 503 | 凭据后端不可用或 CLI 会话回读核验失败 |
| `CRED_STORE_PATH_CONFLICT` | 退出码 4 | 凭据后端发现目录重叠或用途冲突；存储路径位于 Git 工作区内也会被拒绝，并可能映射为 `IAM_CREDENTIALS_UNAVAILABLE` |
| `IAM_BRIDGE_UNAUTHORIZED` | HTTP 401 | 桥能力值不对 |
| `IAM_BRIDGE_FORBIDDEN` | HTTP 403 | 非本机来源 |
| `IAM_REQUEST_HEADER_REQUIRED` | HTTP 403 | 缺 `x-forge-iam-request: 1` |
| `IAM_HOST_UNREACHABLE` | 退出码 4 | 配置的 DSH 地址连不上 |
| `IAM_CLIENT_SECRET_BINDING_MISMATCH` | 退出码 4（密钥预置） | 引用已绑定其他 issuer、客户端或认证方法 |
| `IAM_CLIENT_SECRET_PROVISION_FAILED` | 退出码 4（密钥预置） | 密钥输入、登记参数或本机凭据写入失败 |
| `IAM_CREDENTIAL_PROVISION_FAILED` | 退出码 4（安装器写入交付密钥） | 标准输入为空或本机凭据库写入失败 |
| `IAM_CLI_LAUNCHER_OUTDATED` | 退出码 4（启动器） | 命令行启动器版本过旧，不支持当前桌面应用的登记 schema，需在托盘「修复命令行工具」 |
| `IAM_CLI_TARGET_OUTDATED` | 退出码 4（启动器） | 桌面应用的命令行登记格式过旧，需升级应用或在托盘「修复命令行工具」 |
| `IAM_CLI_PROTOCOL_MISMATCH` | 退出码 4（启动器） | 启动器与桌面应用内置 IAM CLI 入口协议不匹配，需在托盘「修复命令行工具」 |
| `IAM_CLI_TARGET_INCOMPATIBLE` | 退出码 4（启动器） | 安装目录或 `DSH_HOME` 与命令行登记不一致 |

---

**入口**：[issue #260](https://github.com/hrygo/heluo-forge/issues/260) 汇总身份、凭据和本地 IAM UAT 的开发者入口。
