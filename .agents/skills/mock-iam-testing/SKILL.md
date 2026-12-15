---
name: mock-iam-testing
description: 在 macOS 上用本机模拟 IAM 与模型网关验收 Heluo Forge 桌面测试包或已安装 profile 的登录、MFA、令牌续期、受管模型对话和退出。适用于运行或编写 mock-iam-gateway.mjs、排障 IAM_DISCOVERY_FAILED / IAM_UNCONFIGURED / IAM_CLIENT_AUTH_CONTEXT_INVALID、预置合成客户端密钥、用 MOCK_GATEWAY_URL 指向用户网关以及记录脱敏证据；不用于源码 Host UAT、真实企业 IAM 联调、制包发版或已投放实例的运行恢复。
---

# macOS 本地模拟 IAM 验收

## 范围与边界

本技能覆盖 **macOS 已安装桌面测试包** 的本地模拟 IAM 验收：人工启动 [mock-iam-gateway.mjs](../../../scripts/probe/mock-iam-gateway.mjs)，再让已安装 profile 指向它。完整参数和证据边界以 [IAM 本地模拟验收指南](../../../packages/forge-core-iam/docs/local-mock-testing.md) 为准。源码 Host 的 `run-iam-local-uat.sh` UAT 与 `run-iam-managed-models-probe.mjs` 等自动探针不在本技能主流程内，按指南与脚本自身输出执行。

- 模拟 IAM 使用明文 HTTP 与合成身份，只证明本机模拟链路。真实企业 IAM、真实上游网关仍须在目标网络用获准测试账号单独取证，不要把 mock 通过写成企业联调通过。
- 合成 client secret、网关 Key、访问/刷新令牌、一次性授权码不得写进命令行参数、配置补丁、日志摘录或对话。写入密钥只走标准输入或应用账号页；只有脚本内置的 `mock-user` / `mock-password` / `123456` 是固定测试值。
- 不要停掉不是你启动的 mock，不改正在被别人使用的 profile。用本机已安装应用做真机验收时，先退出 App，并备份将改的 profile 配置、客户端凭据库和 userData。

## 主流程（macOS 已安装桌面测试包）

1. **固定事实**：记录目标制品版本与摘要、目标架构、DSH 版本、profile 路径、凭据根目录和实际 IAM / 网关地址。确认当前 `cordis.patch.yml` 与 `.heluo-enterprise-config.json` 是 target profile 的那一份。不要用本机 agent shell 的环境变量代替 profile 配置。
2. **选模式与地址**：读取统一配置的 `config.iam`，记下 `authMode`、`clientId`、`clientSecretRef`、`clientAuthMethod` 和原地址。默认 `public` 模拟模式不需要客户端密钥；真实包常是 `confidential`，须同时准备 `MOCK_CLIENT_ID` 与合成 `MOCK_IAM_CLIENT_SECRET`。要验证续期时设 `MOCK_IAM_ACCESS_TTL_SECONDS=90`，并保留 `MOCK_IAM_LOG=1` 取得逐请求证据。
3. **启动模拟服务**：在独立终端或持久终端中保持 `node scripts/probe/mock-iam-gateway.mjs` 运行。先查端口是否被占用；冲突时报错退出，不要杀占用者。确认输出中的 IAM 地址、网关地址或 user gateway 地址与预期一致。
4. **写运行期补丁**：备份后，在 profile 的 `cordis.patch.yml` 增加 `- id: heluo-iam` 条目，只改 `discoveryUrl` 与 `managedModels.baseURL`。统一企业配置包必须保留 `configFrom: unified-file`：DSH 对 `config` 整段替换、不深合并，丢掉它会让字段全失并以 `IAM_UNCONFIGURED` 失败。较早的内联配置包则从随包行复制完整 config 后改地址，不能加 `configFrom`。改完重启 App。
5. **机密模式预置密钥**：登录前，按指南[手动启动模拟服务](../../../packages/forge-core-iam/docs/local-mock-testing.md#手动启动模拟服务)的完整命令，用 `node` 直接运行已安装 profile 内的 `.../heluo-forge.mjs client-secret set …`，把与 `config.iam` 的 `clientId` / `clientSecretRef` / `clientAuthMethod` 匹配的合成值经标准输入写入。`--issuer` 取 Discovery 文档声明的 issuer（本指南测试包示例为 `http://127.0.0.1:15599`，端口以本次启动输出为准），不是带 `/.well-known/...` 的 `discoveryUrl`。不要改用已安装的 `heluo-forge` 启动器：它会为 `client-secret set` 自动注入 `--managed-client-secret` 与 `HELUO_FORGE_CLI_MANAGEMENT` 绑定证明，按 Host 绑定回执校验，缺失或不匹配时以 `IAM_CLI_BINDING_MISMATCH` 拒绝；不要改这个环境变量或伪造证明来绕过启动器的校验，本机 mock 预置只走上面的直接 Node 命令。同一 ref 的绑定不一致时按文档走 `client-secret replace`。
6. **遇首启阻塞**：安装器预置密钥时用包内交付清单的 Discovery 绑定，不读 profile 补丁。状态页以 `FIRST_RUN_FAILED（安装器 IAM_DISCOVERY_FAILED）` 等待企业网络、且安装器日志已为 `already-installed` 时，按[已安装测试包的首启与升级](../../../packages/forge-core-iam/docs/local-mock-testing.md#已安装测试包的首启与升级)在**已完成安装的 mock profile** 写 `first-run.json`（schema `heluo-first-run/2`、`manifestDigest` 为 employee-manifest.json 的 SHA-256、`profile`、`dshVersion`），然后重启 App。这是 mock 验收的绕行，不要留在要接真实企业 IAM 的安装上。
7. **启动 App**：在 macOS 已安装 App 的实际位置执行；下面是常见安装路径，安装到别处或版本改名时按实际路径替换：

   ```sh
   env -u ELECTRON_RUN_AS_NODE HELUO_DESKTOP_IAM_MOCK=1 \
     /Applications/heluo-forge-enterprise.app/Contents/MacOS/heluo-forge-enterprise
   ```

   `HELUO_DESKTOP_IAM_MOCK=1` 只让桌面壳接受回环 HTTP 的登录授权地址，不是 IAM 地址的开关。当前 shell 若带 `ELECTRON_RUN_AS_NODE=1`，Electron 会按 Node 模式立即退出，必须先 `env -u`。

   macOS 的「重启」是先从菜单或按 `⌘Q` 完全退出旧 App，再执行本命令。只关窗口会隐藏旧进程，从 Dock / Finder 重开也不会继承 `HELUO_DESKTOP_IAM_MOCK=1`；旧进程会继续缺开关。也要保持第 3 步的 mock 运行，停止后 15599 不再监听，重新登录前需先重启 mock。
8. **逐环验收**：在 App 内用 `mock-user`、`mock-password`、验证码 `123456` 完成登录。用 `auth whoami --json` 核对 `status=ready`、`signedIn=true` 和主体 `E1001`（UI 显示已登录、AI 服务已就绪）。从模型菜单选网关提供的企业模型，发一条不含敏感信息的测试消息；mock 日志应有 `gw POST /v1/chat/completions 200`。无 token 的 `/v1/models` 401 不证明可用。续期看 `logs/forge-iam-session-renewal.jsonl` 的同一 `renewalId` 的 `renewal-fired` 与 `refresh-committed`，确认时间跨过 90 秒有效期；别只凭 UI 状态下结论。
9. **收尾与结论**：停止本轮 mock（属主明确的终端 `Ctrl+C`），按[停止与清理](../../../packages/forge-core-iam/docs/local-mock-testing.md#停止与清理)恢复补丁 / 首启记录、删除 static hosts 条目与临时目录。证据只留版本、摘要、脱敏时间、状态与错误码。结论写「mock 通过（本机模拟）」，未做真实企业环境就保持待测。模拟 IAM 状态只在内存，重启后旧授权失败需要重新登录。

## 复用用户网关

`MOCK_GATEWAY_URL` 必须是绝对 `http`/`https` base URL，不带凭据、查询或片段；末尾 `/` 会被规范化。例如 `MOCK_GATEWAY_URL=https://gateway.example/v1 node scripts/probe/mock-iam-gateway.mjs --print-config`。设置后脚本不启动内置模拟网关、不监听 `MOCK_GATEWAY_PORT`，并拒绝同时设置 `MOCK_GATEWAY_HOSTNAME` / `MOCK_GATEWAY_PORT` / `MOCK_GATEWAY_PREFIX`。`--print-config` 的 `managedModels.baseURL` 直接使用该地址，默认不输出 `defaultModel`；需要默认偏好时显式设置 `MOCK_GATEWAY_MODELS`。

脚本不探测、代理或管理该网关的鉴权；模型目录、网关凭据和上游可用性由该网关负责。不要把真实 Key 拼进 URL；走 App 账号页或既定本机凭据入口，验证网关的 `/models` 与对话都需带正确鉴权。

## 先查这几个阻断

| 现象 | 先查 / 处理 |
|---|---|
| `FIRST_RUN_FAILED（安装器 IAM_DISCOVERY_FAILED）`，状态页停在等待企业网络 | 安装器使用包内 Discovery 绑定，不读 profile 补丁；确认 `already-installed` 后按首启 SOP 写 marker。不要误判为 mock 未启动。 |
| `IAM_UNCONFIGURED` | 运行期 `heluo-iam` 补丁丢 `configFrom: unified-file` 或因整段替换丢字段；用 `--dump-config` 核对有效行。 |
| UI 显示授权失效，日志 `IAM_CLIENT_AUTH_CONTEXT_INVALID` | public / confidential 切换后的旧授权上下文不匹配；在界面点「登录」重新登录。 |
| 点登录立即失败，日志 `target-validation` / `AUTHORIZATION_INSECURE_HTTP` | 当前 App 没有带 `HELUO_DESKTOP_IAM_MOCK=1` 启动，回环 HTTP 授权地址被壳拒绝。先按 `⌘Q` 完全退出旧进程，再从终端带开关重启；只关窗口或从 Dock / Finder 重开不够。 |
| `IAM_CLI_BINDING_MISMATCH` | 走了已安装的 `heluo-forge` 启动器入口，Host 绑定回执缺失或不匹配。本机 mock 预置按指南的完整命令直接 `node .../heluo-forge.mjs client-secret set`；不要给已安装的 `heluo-forge` 启动器改或伪造门禁环境变量、参数，真实企业环境按受管绑定排查。 |
| App 一启动就退出 | shell 导出 `ELECTRON_RUN_AS_NODE=1`；用 `env -u ELECTRON_RUN_AS_NODE` 重启并确认主进程在运行。 |
| 升级后旧补丁、`dsh-mail` 等本地定制消失 | 内嵌 DSH 版本变化会归档旧 profile 后重建；从 `<profile>.bak-*` 取需内容，在新 profile 上按新配置形态重做，不要整份复制旧 `package.json`。 |
| mock 重启后登录态失效或 refresh 被拒；或登录 / 续期请求连不上 15599 | 模拟令牌状态只在进程内，模拟 IAM 停止后端口也不再监听；先重启第 3 步的 mock，再从第 7 步重启 App 并重新登录，不要以此判断真实企业会话行为。 |

## 证据与相关工具

- 写入前先读 [指南](<../../../packages/forge-core-iam/docs/local-mock-testing.md>) 的对应小节；它与 [probe README](../../../scripts/probe/README.md) 会随工具一起维护。
- 改动脚本时至少跑 `node --test tests/probe-mock-iam-gateway.test.mjs`，覆盖内置网关、`MOCK_GATEWAY_URL`、交互登录和非法输入分支；改动本技能后运行 `node scripts/check-skills.mjs` 检查 frontmatter 与相对链接。
- 这是面向 macOS 已安装测试包的团队共享项目技能，路径相对仓库；只在仓库内使用，不随员工包发布。
