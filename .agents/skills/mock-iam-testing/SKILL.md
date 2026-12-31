---
name: mock-iam-testing
description: 在 macOS 上用本机模拟 IAM 与模型网关验收 Heluo Forge 桌面测试包或已安装 profile 的登录、MFA、令牌续期、受管模型对话和退出。适用于用 run-installed-mock-iam.mjs 一条命令拉起已安装 App 的模拟服务、编写 mock-iam-gateway.mjs 调用、排障 IAM_DISCOVERY_FAILED / IAM_UNCONFIGURED / IAM_CLIENT_AUTH_CONTEXT_INVALID / AUTHORIZATION_INSECURE_HTTP、预置合成客户端密钥、用 MOCK_GATEWAY_URL 指向用户网关以及记录脱敏证据；不用于源码 Host UAT、真实企业 IAM 联调、制包发版或已投放实例的运行恢复。
---

# macOS 本地模拟 IAM 验收

覆盖 **macOS 已安装桌面测试包** 的本机模拟 IAM 验收；首选 [run-installed-mock-iam.mjs](../../../scripts/probe/run-installed-mock-iam.mjs)（参数见 `--help` / `--check`）。完整参数与源码 Host 自动探针见 [IAM 本地模拟验收指南](../../../packages/forge-core-iam/docs/local-mock-testing.md)。

- 仅证明明文 HTTP 与合成身份的本机链路；真实企业 IAM 与上游网关仍须目标网络单独取证。
- 合成 client secret、网关 Key、令牌、授权码严禁进入 argv、补丁、日志或对话（内置 `mock-user` / `mock-password` / `123456` 除外）。
- 不要停掉非本轮启动的 mock 或改他人使用的 profile；修改前先退出 App 并备份 profile、凭据库与 userData。

## 主流程

1. **固定事实**：记录制品版本与摘要、架构、DSH 版本、profile 与凭据根目录及目标 `cordis.patch.yml` / `.heluo-enterprise-config.json`。
2. **写运行期补丁**：在 `<DSH_HOME>/profiles/heluo-desktop/cordis.patch.yml` 的 `config:` 下改 `- id: heluo-iam` 的 `discoveryUrl`（默认 `http://127.0.0.1:15599/.well-known/openid-configuration`，须保留尾段）与 `managedModels.baseURL`（默认 `http://127.0.0.1:15600/v1`）。**统一配置包必须保留 `configFrom: unified-file`**（DSH 对 `config` 整段替换不深合并，丢失即报 `IAM_UNCONFIGURED`）；旧内联包复制完整 `config` 且禁加 `configFrom`。用 `dsh --profile heluo-desktop --dump-config` 核对生效值并记下 `authMode`、`clientId`、`clientSecretRef`、`clientAuthMethod`。
3. **遇首启阻塞**：安装器只读包内 Discovery 绑定不读补丁；确认日志为 `already-installed` 且停在 `FIRST_RUN_FAILED（安装器 IAM_DISCOVERY_FAILED）` 时，按[已安装测试包的首启与升级](../../../packages/forge-core-iam/docs/local-mock-testing.md#已安装测试包的首启与升级)在 **Electron `<userData>/first-run.json`**（macOS 默认 `~/Library/Application Support/@heluo/forge-desktop/first-run.json`，**不是 mock profile 目录**）写入标记（含 `"schema": "heluo-first-run/2"`、`manifestDigest` 为 `<app>/Contents/Resources/enterprise-assets/employee-manifest.json` 的 SHA-256、`profile`、`dshVersion`）。因 `--isolated-home` 仍共用 `userData`，收尾必须清理此标记，切勿留在接真实企业 IAM 的安装上。
4. **机密模式预置密钥**（`public` 跳过）：用 `node` 直接运行 profile 内 `.../heluo-forge.mjs client-secret set …`（完整命令见[手动启动模拟服务](../../../packages/forge-core-iam/docs/local-mock-testing.md#手动启动模拟服务)），`--issuer` 取 Discovery 文档的 issuer（非 `discoveryUrl`），合成密钥经 stdin 传入。**不要用已安装的 `heluo-forge` 启动器**（会触发 `IAM_CLI_BINDING_MISMATCH`，勿伪造门禁变量或 `--managed-client-secret`）；同一 ref 改绑定走 `client-secret replace`。
5. **拉起模拟 IAM 与 App**：
   ```sh
   node scripts/probe/run-installed-mock-iam.mjs
   ```
   临时覆盖机密密钥设 `MOCK_IAM_CLIENT_SECRET`；需隔离 `DSH_HOME` 用 `--isolated-home`（仅隔离 `DSH_HOME`，userData/凭据库/CLI 登记仍共用）。**仅关闭窗口不会退出 App 或停 mock**，收尾须 `⌘Q` 或 `Ctrl+C`（或显式 `--quit-old-app`）。
6. **逐环验收**：以 `mock-user` / `mock-password` / `123456` 登录；用 `node .../heluo-forge.mjs auth whoami --json`（或已安装启动器 `heluo-forge auth whoami --json`，仅读本地快照）核对 `status=ready`、`signedIn=true` 及工号匹配；发测试消息确认 `gw POST /v1/chat/completions 200`（无 token `/v1/models` 401 不算可用）；续期查 `<DSH_HOME>/logs/forge-iam-session-renewal.jsonl` 同 `renewalId` 的 `renewal-fired` 与 `refresh-committed` 跨过 TTL。
7. **收尾清理**：`⌘Q` / `Ctrl+C` 停止本轮进程，按需 `unset MOCK_IAM_CLIENT_SECRET`，按[停止与清理](../../../packages/forge-core-iam/docs/local-mock-testing.md#停止与清理)恢复补丁/首启标记并删临时目录。结论标注「mock 通过（本机模拟）」。

## 手动启动要点

排障或自定义参数时按[手动启动模拟服务](../../../packages/forge-core-iam/docs/local-mock-testing.md#手动启动模拟服务)运行 [mock-iam-gateway.mjs](../../../scripts/probe/mock-iam-gateway.mjs)：`MOCK_GATEWAY_URL` 仅接已有用户网关且与 `MOCK_GATEWAY_HOSTNAME` / `PORT` / `PREFIX` 互斥（禁拼真实 Key）；App 须带 `HELUO_DESKTOP_IAM_MOCK=1`（仅放行回环 HTTP 授权地址）并用 `env -u ELECTRON_RUN_AS_NODE /Applications/heluo-forge-enterprise.app/Contents/MacOS/heluo-forge-enterprise` 启动。

## 常见阻断排查

| 现象 | 排查 / 处理 |
|---|---|
| `FIRST_RUN_FAILED（IAM_DISCOVERY_FAILED）` | 确认 `already-installed` 后按首启 SOP 写 `first-run.json` marker |
| `IAM_UNCONFIGURED` | 补丁漏 `configFrom: unified-file` 或整段替换丢字段，用 `--dump-config` 核对 |
| `IAM_CLIENT_AUTH_CONTEXT_INVALID` | public / confidential 切换后上下文不匹配，在界面重新登录 |
| `AUTHORIZATION_INSECURE_HTTP` | App 缺 `HELUO_DESKTOP_IAM_MOCK=1`；`⌘Q` 彻底退出后经启动器或带开关重启 |
| 旧 App 未退出 / 端口被占 | `⌘Q` 或 `--quit-old-app`；原终端停上一轮 mock（勿杀他人进程） |
| `dsh --dump-config` 失败 | 检查 `PATH` 或设 `DSH_BIN` |
| `IAM_CLI_BINDING_MISMATCH` | 改用 `node .../heluo-forge.mjs client-secret set`，勿走安装器包装脚本 |
| App 启动即退出 | `ELECTRON_RUN_AS_NODE=1` 污染；用 `env -u ELECTRON_RUN_AS_NODE` 启动 |
| 升级后定制消失 | 内嵌 DSH 升版会归档重建 profile；从 `<profile>.bak-*` 按新形态重做 |
| 重启 mock 后会话失效 | 模拟令牌仅存内存；重启后重新登录 |

改动启动器/mock 后跑 `node --test tests/probe-installed-mock-iam.test.mjs tests/probe-mock-iam-gateway.test.mjs`；索引见 [probe README](../../../scripts/probe/README.md)。
