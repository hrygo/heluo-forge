---
name: mock-iam-testing
description: 在 macOS 上用本机模拟 IAM 与模型网关验收 Heluo Forge 桌面测试包或已安装 profile 的登录、MFA、令牌续期、受管模型对话和退出。适用于用 run-installed-mock-iam.mjs 一条命令拉起已安装 App 的模拟服务、编写 mock-iam-gateway.mjs 调用、排障 IAM_DISCOVERY_FAILED / IAM_UNCONFIGURED / IAM_CLIENT_AUTH_CONTEXT_INVALID / AUTHORIZATION_INSECURE_HTTP、预置合成客户端密钥、用 MOCK_GATEWAY_URL 指向用户网关以及记录脱敏证据；不用于源码 Host UAT、真实企业 IAM 联调、制包发版或已投放实例的运行恢复。
---

# macOS 本地模拟 IAM 验收

## 范围与边界

本技能覆盖 **macOS 已安装桌面测试包** 的本地模拟 IAM 验收。首选 [run-installed-mock-iam.mjs](../../../scripts/probe/run-installed-mock-iam.mjs)：读取当前 `heluo-desktop` profile 的生效配置，一条命令启动模拟 IAM、所需网关与 App，并处理环境与清理。完整参数和证据边界以 [IAM 本地模拟验收指南](../../../packages/forge-core-iam/docs/local-mock-testing.md) 为准。源码 Host 的 `run-iam-local-uat.sh` UAT 与 `run-iam-managed-models-probe.mjs` 等自动探针不在本技能主流程内，按指南与脚本自身输出执行。

- 模拟 IAM 使用明文 HTTP 与合成身份，只证明本机模拟链路。真实企业 IAM、真实上游网关仍须在目标网络用获准测试账号单独取证，不要把 mock 通过写成企业联调通过。
- 合成 client secret、网关 Key、访问/刷新令牌、一次性授权码不得写进命令行参数、配置补丁、日志摘录或对话。密钥值经环境变量或标准输入提供；只有脚本内置的 `mock-user` / `mock-password` / `123456` 是固定测试值。
- 启动器只读有效配置并启动本轮子进程，不改 profile、凭据或业务数据。不要停掉不是你启动的 mock，不改正在被别人使用的 profile。用本机已安装应用做真机验收时，先退出 App，并备份将改的 profile 配置、客户端凭据库和 userData。

## 主流程（macOS 已安装桌面测试包）

1. **固定事实**：记录目标制品版本与摘要、目标架构、DSH 版本、profile 路径、凭据根目录和实际 IAM / 网关地址。确认当前 `cordis.patch.yml` 与 `.heluo-enterprise-config.json` 是 target profile 的那一份。不要用本机 agent shell 的环境变量代替 profile 配置。
2. **写运行期补丁并核对生效值**：备份后，在 `<DSH_HOME>/profiles/heluo-desktop/cordis.patch.yml` 增加 `- id: heluo-iam` 条目，只改 `discoveryUrl` 与 `managedModels.baseURL`。统一企业配置包必须保留 `configFrom: unified-file`：DSH 对 `config` 整段替换、不深合并，丢掉它会让字段全失并以 `IAM_UNCONFIGURED` 失败。较早的内联配置包则从随包行复制完整 config 后改地址，不能加 `configFrom`。用 `dsh --profile heluo-desktop --dump-config` 确认有效 `heluo-iam` 行的 `discoveryUrl` 指向回环模拟 IAM，并记住 `config.iam` 的 `authMode`、`clientId`、`clientSecretRef`、`clientAuthMethod`。
3. **遇首启阻塞**：安装器预置密钥时用包内交付清单的 Discovery 绑定，不读 profile 补丁。状态页以 `FIRST_RUN_FAILED（安装器 IAM_DISCOVERY_FAILED）` 等待企业网络、且安装器日志已为 `already-installed` 时，按[已安装测试包的首启与升级](../../../packages/forge-core-iam/docs/local-mock-testing.md#已安装测试包的首启与升级)在**已完成安装的 mock profile** 写 `first-run.json`（schema `heluo-first-run/2`、`manifestDigest` 为 employee-manifest.json 的 SHA-256、`profile`、`dshVersion`）。这是 mock 验收的绕行，不要留在要接真实企业 IAM 的安装上。
4. **机密模式预置密钥**：登录前按指南[手动启动模拟服务](../../../packages/forge-core-iam/docs/local-mock-testing.md#手动启动模拟服务)的完整命令，用 `node` 直接运行已安装 profile 内的 `.../heluo-forge.mjs client-secret set …`，把与 `config.iam` 匹配的合成值经标准输入写入。`--issuer` 取 Discovery 文档声明的 issuer（示例 `http://127.0.0.1:15599`，端口以本次生效配置为准），不是带 `/.well-known/...` 的 `discoveryUrl`。不要改用已安装的 `heluo-forge` 启动器：它会注入 `--managed-client-secret` 与 `HELUO_FORGE_CLI_MANAGEMENT` 绑定证明，缺失或不匹配时以 `IAM_CLI_BINDING_MISMATCH` 拒绝；不要改这个环境变量或伪造证明，也不要手工传 `--managed-client-secret`。同一 ref 的绑定不一致时按文档走 `client-secret replace`。`public` 模式跳过此步。
5. **一条命令启动**：在仓库根目录执行。启动器从 `dsh --profile heluo-desktop --dump-config` 与统一配置取生效地址、客户端模式与 `clientId`，自动设置端口、交互模式、逐请求日志和默认 90 秒 access TTL，并等待 Discovery 与 JWKS 就绪后启动 App。

   ```sh
   node scripts/probe/run-installed-mock-iam.mjs
   # 指定模拟工号
   node scripts/probe/run-installed-mock-iam.mjs --subject 001533
   ```

   `confidential` 模式默认从本机凭据库读取与回环 mock IAM 绑定且与生效配置匹配的预置合成密钥；需要临时覆盖时再以无回显方式设置 `MOCK_IAM_CLIENT_SECRET`，环境变量优先，且只传给 mock 子进程。模拟工号默认 `E1001`，可用 `--subject <工号>` 或 `MOCK_SUBJECT` 指定，`--subject` 优先。默认使用安装路径 `/Applications/heluo-forge-enterprise.app`；安装到别处用 `--app <路径>`。`--ttl-seconds <秒>` 改有效期；`--check` 只校验并打印计划，不启动或发信号。脚本按有效 `managedModels.baseURL` 自动分流：本机 `127.0.0.1` 端口已监听时作为用户网关复用；端口空闲时用内置模拟网关监听该地址与路径前缀；远端地址只通过 `MOCK_GATEWAY_URL` 交给模拟 IAM，不探测或管理其凭据。

   需要隔离 DSH_HOME 时加 `--isolated-home`（默认 `~/.dsh-heluo-mock`），源 profile 更新后用 `--refresh-profile` 重新同步。它只隔离 DSH_HOME；桌面 userData、凭据库与 CLI 登记仍共用默认目录。同步隔离 profile 时启动器保留相对符号链接、改写 profile 内的源路径引用，并移除隔离副本的 CLI 归属登记，避免基础校验失败与 `IAM_CLI_TARGET_CONFLICT`。

   已有运行中的 App 或 Discovery 端口被占用时，启动器会拒绝并报 PID / 端口，先按 `⌘Q` 完全退出旧的 App、在原终端停止旧 mock；也可显式传 `--quit-old-app` 让脚本向旧 App 发 `SIGTERM` 并等待退出。它不会杀不属于本轮的进程。模拟 IAM 与 App 同在本终端运行，App 退出即自动停止 mock；`Ctrl+C` 停止两者。**只关闭窗口只会隐藏 App**，不退出进程、不停止 mock，收尾仍用 `⌘Q` 或 `Ctrl+C`。
6. **逐环验收**：在 App 内用 `mock-user`、`mock-password`、验证码 `123456` 完成登录。用 `auth whoami --json` 核对 `status=ready`、`signedIn=true` 和主体与本次模拟工号一致（默认 `E1001`，例如 `--subject 001533` 时为 `001533`；UI 显示已登录、AI 服务已就绪）。从模型菜单选网关提供的企业模型，发一条不含敏感信息的测试消息；mock 日志应有 `gw POST /v1/chat/completions 200`。无 token 的 `/v1/models` 401 不证明可用。续期看 `logs/forge-iam-session-renewal.jsonl` 的同一 `renewalId` 的 `renewal-fired` 与 `refresh-committed`，确认时间跨过 90 秒有效期；别只凭 UI 状态下结论。
7. **收尾与结论**：按 `⌘Q` 退出 App 或在启动终端按 `Ctrl+C`（启动器会停止本轮 mock）；在需要时执行 `unset MOCK_IAM_CLIENT_SECRET`。再按[停止与清理](../../../packages/forge-core-iam/docs/local-mock-testing.md#停止与清理)恢复补丁 / 首启记录、删除 static hosts 条目与临时目录。证据只留版本、摘要、脱敏时间、状态与错误码。结论写「mock 通过（本机模拟）」，未做真实企业环境就保持待测。模拟 IAM 状态只在内存，重启后旧授权失败需要重新登录。

## 手动启动与复用用户网关

脚本不可用、需要分步排障或替换启动参数时，按指南[手动启动模拟服务](../../../packages/forge-core-iam/docs/local-mock-testing.md#手动启动模拟服务)启动 [mock-iam-gateway.mjs](../../../scripts/probe/mock-iam-gateway.mjs) 与 App。手动启动时自行保证：Discovery 和网关端口与生效配置一致；`MOCK_GATEWAY_URL` 只接已存在的用户网关；它和 `MOCK_GATEWAY_HOSTNAME` / `MOCK_GATEWAY_PORT` / `MOCK_GATEWAY_PREFIX` 互斥；App 设置 `HELUO_DESKTOP_IAM_MOCK=1` 并用 `env -u ELECTRON_RUN_AS_NODE`；App 和 mock 都在本轮终端环境内运行。

`HELUO_DESKTOP_IAM_MOCK=1` 只让桌面壳接受回环 HTTP 的登录授权地址，不是 IAM 地址开关。`MOCK_GATEWAY_URL` 必须是绝对 `http`/`https` base URL，不带凭据、查询或片段；只接用户网关，不探测鉴权或代理请求。不要把真实 Key 拼进 URL；在 App 账号页或既定本机凭据入口配置。

## 先查这几个阻断

| 现象 | 先查 / 处理 |
|---|---|
| `FIRST_RUN_FAILED（安装器 IAM_DISCOVERY_FAILED）`，状态页停在等待企业网络 | 安装器使用包内 Discovery 绑定，不读 profile 补丁；确认 `already-installed` 后按首启 SOP 写 marker。不要误判为 mock 未启动。 |
| `IAM_UNCONFIGURED` | 运行期 `heluo-iam` 补丁丢 `configFrom: unified-file` 或整段替换丢字段；用 `dsh --profile heluo-desktop --dump-config` 核对有效行。 |
| UI 显示授权失效，日志 `IAM_CLIENT_AUTH_CONTEXT_INVALID` | public / confidential 切换后的旧授权上下文不匹配；在界面点「登录」重新登录。 |
| 点登录立即失败，日志 `target-validation` / `AUTHORIZATION_INSECURE_HTTP` | 当前 App 没有带 `HELUO_DESKTOP_IAM_MOCK=1` 启动，回环 HTTP 授权地址被壳拒绝。用启动器重启，或按 `⌘Q` 完全退出旧进程后从终端带开关手动启动；只关窗口或从 Dock / Finder 重开不够。 |
| 启动器报旧 App 未退出，或 Discovery 端口已有服务监听 | 旧 App 先 `⌘Q`（或显式 `--quit-old-app`）；原终端停上一轮 mock 再重跑。不要杀不属于本轮或他人的进程。 |
| `dsh --dump-config` 失败 / 无法运行 dsh | 确认 `dsh` 在 `PATH`，或用 `DSH_BIN` 指向可执行文件；脚本依赖该命令读取生效的 `heluo-iam` 行。 |
| `IAM_CLI_BINDING_MISMATCH` | 走了已安装的 `heluo-forge` 启动器入口；本机 mock 预置按指南的完整命令直接 `node .../heluo-forge.mjs client-secret set`，不要给已安装的 `heluo-forge` 启动器改或伪造门禁环境变量、参数。 |
| App 一启动就退出 | shell 导出 `ELECTRON_RUN_AS_NODE=1`；用 `env -u ELECTRON_RUN_AS_NODE` 重启或使用启动器；确认主进程在运行。 |
| 升级后旧补丁、`dsh-mail` 等本地定制消失 | 内嵌 DSH 版本变化会归档旧 profile 后重建；从 `<profile>.bak-*` 取需内容，在新 profile 上按新配置形态重做，不要整份复制旧 `package.json`。 |
| mock 重启后登录态失效或 refresh 被拒；或登录 / 续期请求连不上 15599 | 模拟令牌状态只在进程内，模拟 IAM 停止后端口也不再监听；用启动器重启本轮 mock 与 App 后重新登录，不要以此判断真实企业会话行为。 |

## 证据与相关工具

- 写入前先读 [指南](<../../../packages/forge-core-iam/docs/local-mock-testing.md>) 的对应小节；它与 [probe README](../../../scripts/probe/README.md) 会随工具一起维护。
- 改动启动器或 mock 脚本时至少跑 `node --test tests/probe-installed-mock-iam.test.mjs tests/probe-mock-iam-gateway.test.mjs`；改动本技能后运行 `node scripts/check-skills.mjs` 检查 frontmatter 与相对链接。
- 这是面向 macOS 已安装测试包的团队共享项目技能，路径相对仓库；只在仓库内使用，不随员工包发布。
