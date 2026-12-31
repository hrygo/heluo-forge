# 终端交付与配置参考 SOP

承接[统一构建验收与恢复](../SKILL.md#统一构建验收与恢复)之外的企业配置键约束、终端管理员密钥预置/轮换与旧命名包升级。安全与边界条款统一见 [SKILL.md](../SKILL.md#不可让步的边界)。

## 1. 企业配置键与取值约束

配置键唯一名称为发布配置文档路径（如 `plugin.iam.clientId`），由 `node scripts/env-contract.mjs report` / `template` / `validate <文件>` 维护。非显然部署约束：

1. **IAM Discovery 与显式端点互斥**：配置 Discovery URL 时勿填 `plugin.iam.issuer`（构建拒绝并存）；仅不用 Discovery 时同时填 `issuer`、`authorizationEndpoint`、`tokenEndpoint` 与 `jwksUri`。构建不在 runner 预检 Discovery。
2. **认证模式必填**：目标部署配 `plugin.iam.authMode=confidential`（机密客户端 V2）、`clientAuthMethod`（`client_secret_basic` / `client_secret_post`）与 `clientSecretRef`（`^[a-z][a-z0-9-]*$`）；仅兼容部署显式写 `public`（公共客户端 V1）/ `none` 且省略引用。机密模式下 `allowInsecureHttp=true` 同时写入 Host 策略 `allowInsecureClientAuthHttp: true`。
3. **回调端口与地址**：默认 `0`（系统分配），地址允许 `'auto'`、`'127.0.0.1'` 与 `'::1'`（默认 `127.0.0.1`；拒绝 `localhost` 与带方括号的 `[::1]`）。仅 IAM 要求精确匹配固定 URI 时才填 1024–65535；固定端口被占用直接报 `IAM_CALLBACK_PORT_UNAVAILABLE`，不回落随机端口。
4. **IAM 撤销与刷新**：`plugin.iam.revocationEndpoint` 不带查询参数（默认 `access_token_query` GET 撤销；D1 联调回执仅证访问令牌撤销，刷新令牌撤销待核验）。授权码换票与刷新复用同一 `tokenEndpoint` 与认证方法。
5. **IAM 6.0.3 兼容取值**：`plugin.iam.scopes` 显式设（通常 `openid profile`，`offline_access` 可选；缺省时插件含 `offline_access`，见 [IAM 6.0.3 反馈](../../../../docs/collaboration/iam-review-feedback.md)）。`plugin.iam.gatewayResource` 留空；`plugin.iam.profileFields` 仅在 IAM 书面确认 claim 后填 `键=claim`（支持 `workNo`、`name`、`email`、`oaAccount`、`department`、`departmentPath` 6 个键；**留空时构建默认自动注入 `workNo=employeeNumber`**）。
6. **Gitee host**：无发布配置键，写在目标 profile 的研发套件或独立 Gitee 行（仅主机名，可带端口）。
7. **运行时续期默认值**：`refreshSkewSeconds=60`、`httpTimeoutMs=10000`。后台续期以较早已知到期点为准，提前 10 分钟（上限为排程剩余时间一半）。

## 2. 终端管理员预置与轮换

员工首次登录前，管理员在目标 Host 的用户、凭据目录与命名空间下预置密钥（非默认目录经 `HELUO_FORGE_STORE_DIRECTORY`、`HELUO_FORGE_KEYCHAIN_SERVICE`、`HELUO_FORGE_KEYCHAIN_ACCOUNT_PREFIX` 对齐）：

```sh
heluo-forge client-secret set --issuer https://iam.corp.example \
  --client-id forge-console --method client_secret_post --ref enterprise-oidc
```

直接调用 profile 内脚本时，进入 `$DSH_HOME/profiles/heluo-desktop` 并用随包 Node 绝对路径（Linux DEB 默认 `"/opt/Heluo Forge Enterprise/resources/primary-runtime/dependencies/node/bin/node"`）：

```sh
node node_modules/@heluo/forge-enterprise-bundle/node_modules/@heluo/forge-core-iam/bin/heluo-forge.mjs client-secret set --issuer https://iam.corp.example --client-id forge-console --method client_secret_post --ref enterprise-oidc
```

密钥原始 UTF-8 字节仅通过管道/重定向传入 stdin（禁交互回显、参数或环境变量）。更正同一引用绑定用 `client-secret replace` 并显式带 `--old-issuer`、`--old-client-id`、`--old-method`。轮换或切换 public（V1）/ confidential（V2）模式后，在「设置 → 企业账号」先点「刷新」再重新登录。

## 3. 从旧命名包升级

旧交付 `@heluo/forge-enterprise` / `@heluo/forge-engineering` 与现包名 `@heluo/forge-enterprise-bundle` / `@heluo/forge-engineering-bundle` 不同，但 Cordis 行 ID 相同；**不能用 `--maintenance` 跨包名叠加安装**。完全退出目标 profile `<p>` 的 DSH 进程后：

1. 卸载旧包：`dsh plugin --profile <p> remove @heluo/forge-enterprise` 与 `dsh plugin --profile <p> remove @heluo/forge-engineering`（连同独立安装的旧插件）。
2. `dsh --profile <p> --dump-config` 确认旧行 ID 已消失；无法清理时按[安装、首启与更新](../../../../docs/architecture/public-enterprise-bundle.md#43-安装首启与更新)处理。
3. 启动新版完成首启与 `heluo-forge` 重登记，再按 §2 重做管理员密钥预置。

## 4. 失败处理

| 回显 | 处理 |
|---|---|
| `PUBLIC_UNSAFE` / `PUBLIC_INCOMPLETE` | 停止；排查源提交后用新版本 tag 重建 |
| `CONFIG_INVALID` / `CONFIG_UNKNOWN_KEY` | 按报错路径修正发布配置文档 |
| `CONFIG_PERMISSIONS` | 对 `--config-json` 文件执行 `chmod 600` 后重试 |
| `CONFIG_UNREADABLE` | 核对文件存在与可读，勿在报告中粘贴路径 |
| `IAM_VALIDATOR_MISMATCH` / `NACOS_RUNTIME_MISMATCH` | 公版与构建环境来自不同源提交，须从同一 tag 重建 |
| `OUTPUT_INSIDE_REPO` / `OUTPUT_EXISTS` | 换仓库外新目录，不覆盖已有文件 |
| `VERIFY_FAILED` / `ARCHIVE_FAILED` | 保留现场与脱敏错误定位重跑 |
| `IAM_CLIENT_AUTH_UNVERIFIED` | 核对 Host 凭据目录、命名空间与绑定，按 §2 补预置 |
| `IAM_CLIENT_AUTH_CHANGED` / `IAM_CLIENT_AUTH_CONTEXT_INVALID` | 核对配置与密钥版本，用新会话重新登录 |

## 5. 允许的输出与证据

- 脱敏报告仅含键名、profile 名、版本号、摘要前缀、结论与文件清单；禁含配置值、密钥、令牌、完整配置文件、本机绝对路径或未脱敏原始错误。
- 保留源提交、tag、构建号、包与 ZIP 摘要、安装回执及设置页确认结果；IAM 联调确认 `refresh-committed` 后会话仍为 `ready`。
