# Forge 企业插件独立交付与 App 集成指南

适用于已有 DSH 宿主、独立发布自有 App 的开发团队。Forge 提供企业插件 TGZ 和接入参数。接入团队负责把 TGZ 随自己的 App 出包，在目标终端安装插件、预置凭据，并验收 App 内的企业登录。

## 交付路径

原始 TGZ 随团队安装包分发。IAM 客户端密钥通过现有凭据渠道直接交给部署流程，写入 App 所用 DSH Host 的凭据库。

```mermaid
flowchart TB
    Forge["Forge 提供 TGZ 和 SHA-256"] --> Build["团队构建任务校验并复制 TGZ"]
    Source["团队 App 工程"] --> Build
    Build --> Package["团队安装包含原始 TGZ"]
    Package --> Setup["团队安装或首启流程"]
    Channel["现有凭据渠道"] -->|客户端密钥| Setup
    Setup -->|安装 TGZ| Profile["App 使用的 DSH profile"]
    Setup -->|预置密钥| Store["目标用户的 Host 凭据库"]
```

## 1. 领用制品与凭据

Forge 发布支持通过现有企业内部渠道，将同版企业插件 TGZ 和 `heluo-forge-enterprise-plugin-guide.md` 作为两个附件一并人工发送给接入团队。

通过现有企业内部渠道联系 Forge 发布支持，提供团队、对接人、目标平台、App 使用的 DSH 版本和 IAM 环境。领取与环境匹配的、**不含 IAM 客户端密钥**的企业插件 TGZ，以及制品版本、SHA-256、适配的 DSH 版本和四项预置参数（`issuer`、`clientId`、`clientAuthMethod`、`clientSecretRef`）。部署人员通过现有凭据渠道单独领取客户端密钥，并确认团队的部署工具能在目标用户环境完成预置。

## 2. 把 TGZ 随团队 App 出包

以已有 Electron 项目和 `electron-builder` 26 为例。团队的构建任务核对 TGZ 的 SHA-256 和 DSH 兼容版本，将当次唯一一份企业 TGZ 放入项目的 `vendor/forge/`，保留原文件名。把下面的条目合并到现有 `package.json` 的 `build.extraResources` 数组。

```json
{ "from": "vendor/forge", "to": "forge", "filter": ["*.tgz"] }
```

先执行团队现有的 App 构建任务，再按目标平台产出安装包。以下是 Windows NSIS 和 macOS DMG 的示例命令。

```sh
# Windows
pnpm exec electron-builder --win nsis --publish never
# macOS
pnpm exec electron-builder --mac dmg --publish never
```

安装后的 App 可从 `join(process.resourcesPath, 'forge', 文件名)` 读取原始 TGZ。团队沿用自己的 App 标识、版本、签名和分发流程。其他打包器使用等效的资源复制配置。 [electron-builder 26 文件资源配置](https://www.electron.build/v26/docs/contents/#extraresources) · [Electron 资源目录](https://www.electronjs.org/docs/latest/api/process#processresourcespath-readonly)

## 3. 安装企业插件

团队在安装或首启时，以 App 的运行用户把 TGZ 按原文件名复制到稳定的 App 数据目录，例如 `join(app.getPath('userData'), 'forge', 文件名)`，并用该文件路径调用下面的命令。使用 App 实际调用的 DSH 入口、同一套 Node/pnpm 和 `DSH_HOME`。将 `team-app` 换成 App 实际加载的 profile。仅在新建自定义 profile 时，先执行 `dsh --profile team-app --from-default-profile web --dump-config`，该命令会重置同名 profile。

```sh
dsh plugin --profile team-app add "<App 数据目录中 TGZ 的绝对路径>"
dsh --profile team-app --dump-config
```

两条命令均须成功，且配置输出应包含 `@heluo/forge-enterprise-bundle`。核验成功后，记录已装制品版本和 SHA-256，后续启动复用同一制品的安装。升级时先执行 `dsh plugin --profile team-app remove @heluo/forge-enterprise-bundle`，卸载成功后再用新版本的 TGZ 执行 `add`。卸载失败时停止升级。

## 4. 预置 IAM 客户端凭据

继续以同一用户进入目标 profile 目录（如 `$DSH_HOME/profiles/team-app`，默认根目录为 `~/.dsh`）。预置命令与 DSH Host 使用同一凭据目录和命名空间。同机独立保存会话时，为团队 App 配置专用凭据目录，将 Host 的 `storeDirectory` 与预置命令的 `HELUO_FORGE_STORE_DIRECTORY` 设为同一路径。Host 自定义凭据服务名或账号前缀时，预置命令还须分别使用匹配的 `HELUO_FORGE_KEYCHAIN_SERVICE` 和 `HELUO_FORGE_KEYCHAIN_ACCOUNT_PREFIX`。

由团队部署工具将密钥原始字节传给下列命令的标准输入。四个参数均取领用值，使用 Discovery 时 `--issuer` 取 Discovery 文档的 `issuer` 字段。客户端认证方法须与 IAM 登记一致，支持 `client_secret_basic` 和 `client_secret_post`。

```sh
node node_modules/@heluo/forge-enterprise-bundle/node_modules/@heluo/forge-core-iam/bin/heluo-forge.mjs client-secret set --issuer https://iam.corp.example --client-id forge-console --method client_secret_post --ref enterprise-oidc
```

退出码为 `0` 且提示「已预置 IAM 客户端密钥」表示凭据写入成功。配置核验和预置均成功后，进入 App 的登录流程。IAM 轮换密钥后，用同一绑定和新密钥重跑 `client-secret set`，随后重新登录并验证续期。

## 5. 集成企业登录并验收

内嵌 DSH 工作区的 App 可复用「设置 → 企业账号」。企业插件的品牌、账号和模型配置在该工作区生效。

自研界面通过 DSH Connection 认证后调用 Host 的同源接口。向 `POST /api/forge-iam/sign-in` 发送 JSON `{}`，请求头包含 `Content-Type: application/json` 和 `x-forge-iam-request: 1`。响应包含 `authorizationUrl` 时，用系统浏览器打开该地址。已登录时，Host 可直接返回会话状态。App 从 `GET /api/forge-iam/view` 读取 `signedIn`、`state` 和 `principal`，以 Host 返回的状态更新界面。下图展示需要浏览器认证的首次登录。

```mermaid
sequenceDiagram
    participant A as 团队 App
    participant H as 本机 DSH Host
    participant B as 系统浏览器
    participant I as 企业 IAM

    A->>H: POST /api/forge-iam/sign-in
    H-->>A: 返回授权地址
    A->>B: 打开授权页
    B->>I: 企业账号认证
    I-->>B: 重定向到本机回调地址
    B->>H: 访问回调地址并带回授权码
    H->>I: 使用 PKCE 和预置凭据换票
    I-->>H: 返回令牌
    A->>H: GET /api/forge-iam/view
    H-->>A: 返回登录状态和账号
```

开发团队使用实际出包的安装包，在未装插件、未预置凭据的试点用户环境完成以下验收。

- **安装与预置。** 团队的部署流程完成凭据预置，App 使用的 DSH Host 已加载 `@heluo/forge-enterprise-bundle`。
- **首次登录。** 从团队 App 内发起企业登录，完成浏览器认证后返回 App。Host 返回 `signedIn=true`，App 显示预期账号。
- **自动续期。** 首轮计划续期后，Host 的 `$DSH_HOME/logs/forge-iam-session-renewal.jsonl` 出现本次会话的 `refresh-committed`，会话保持 `ready`。
- **企业模型（如交付）。** 使用试点账号的个人网关 Key 验证一次模型调用。
