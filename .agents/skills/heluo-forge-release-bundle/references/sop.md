# 打包人员问答与企业 DSH 交付 SOP

## 1. 开始前

- 公版 `.tgz` 已下载；SHA-256 来自发布页或另一条可信渠道，不采用制品同目录的 `SHA256SUMS`。
- 使用与公版配套的制作工具链；工具检查其 IAM 校验模块与公版内的运行时一致，只允许 LF / CRLF 换行差异。
- 打包人员能提供：企业 IAM Discovery URL（优先），或显式 issuer 与授权/token/JWKS 端点、client_id、访问令牌撤销端点、网关 baseURL 和 provider、回调地址（端口默认随机）、Gitee host（可选）、交付版本号。
- 输出目录在仓库之外，且不存在或为空；磁盘空间足够。
- 企业目标部署显式使用机密客户端与 PKCE S256。打包人员须知道 IAM 登记的 token 认证方法及非秘密引用，公开源码仓工作流从现有受控 Secrets 读取员工 ZIP 安装器附件所需的密钥。两段式制作可通过终端管理员预置，或显式选择员工 ZIP 密钥附件。企业受控制包及含密钥 TGZ 见 §10。

## 2. 问答（逐项确认）

1. 公版制品路径与 SHA-256：核对文件名、大小与摘要；摘要不一致立即停止。
2. IAM issuer：只在不用 Discovery、改用显式端点时必填；`https://` 绝对地址，不带 query/fragment，企业内网只有 http 时先说明明文风险并取得明确确认后才允许 `HELUO_IAM_ALLOW_INSECURE_HTTP=true`。配置 Discovery URL 时不要提供 issuer：issuer 以文档声明为准，制作器拒绝两者并存。
3. Discovery URL：优先由管理员提供，不自行推定实际地址。maker 请求后检查文档声明了合法 `issuer`，并检查 `authorization_endpoint`/`token_endpoint`/`jwks_uri`；未显式指定时也校验发现的撤销、登出和用户信息端点格式。Discovery 模式不把文档 issuer 与另一份配置比对，也不再要求单独的 issuer。回显只给 `checked` 与匹配到的字段名，不含端点原值。无 Discovery 时显式提供 issuer 与三个端点并记录未执行发现核验；打包机确实无法访问已配置的 Discovery 时可用 `--skip-discovery-check`，并记录未验证项。
4. client_id、认证模式、方法与引用：企业 IAM 登记的客户端 ID，目标部署配置 `HELUO_IAM_AUTH_MODE=confidential`、`HELUO_IAM_CLIENT_AUTH_METHOD=client_secret_basic` 或 `client_secret_post`（须与登记的 `token_endpoint_auth_method` 一致）、`HELUO_IAM_CLIENT_SECRET_REF=<ref>`（匹配 `^[a-z][a-z0-9-]*$`）。只有明确允许无客户端认证换票和刷新的部署才使用兼容默认 `public` / `none`，同时省略引用。
5. 网关 baseURL 和 provider：地址用于 `managedModels.baseURL`，按网关实际路径填写；provider 使用准确的模型路由标识。http 同上需显式确认。
6. 回调端口与地址：端口默认 `0`（系统分配），地址默认 `127.0.0.1`（不接受 `localhost` 或 `[::1]`）。企业 IAM 按 `http://127.0.0.1:` 前缀登记回环回调，端口可随机，不需要为每个包约定固定值；只有 IAM 明确要求精确匹配固定 URI 时，才填 1024–65535，并保证与登记值逐字节一致。固定端口被占用会直接拒绝登录（`IAM_CALLBACK_PORT_UNAVAILABLE`），不回落随机端口。
7. Gitee host：只填主机名（可带端口，如 `gitee.corp.example`），不带 `https://`、路径或用户名密码；带协议会被插件拒绝加载，maker 也会在制作前拒绝。没有企业 Gitee 就跳过，不写空键。
8. 版本号：私版为公版版本加 `-corp.N`（例如 `0.1.0-corp.1`，重建已发布版本时提高 N）；同名同版本不允许不同字节。
9. 输出目录：仓库外、不存在或为空。
10. 凭据存储：插件使用 SQLite 值级加密存储和文件 keyring，`.env` 不需要相关配置；Windows、Linux/麒麟与 macOS 的目标宿主兼容性和权限仍须实测。
11. IAM 撤销：显式提供访问令牌 D1 撤销端点 `HELUO_IAM_REVOCATION_ENDPOINT`，地址不含查询参数，并核对 GET 回执。标准私版使用默认 `access_token_query`，退出和符合清理条件的失败回调均通过 GET 撤销访问令牌。D1 回执只证明该访问令牌的撤销结果，刷新令牌的撤销仍待核验。制作器的 Discovery 预检只校验地址，运行时仅在存在显式或发现的撤销端点时发出远端请求。
12. IAM 刷新：插件用同一 token 端点及登记认证方法完成授权码换票与刷新。核对企业端点是否接受所选方法和两种 grant；若刷新使用独立端点，须另行适配和联调。

答案保存在仓库根目录的专用 `.env`，确认被 Git 忽略且未跟踪，权限为 `600`；该文件可复用，已有文件不得自动覆盖或删除。不要在可提交的 `.env.example` 中填写企业配置。配置行见 [Skill 入口](../SKILL.md#问答协议)；内网 http 经明确确认后追加 `HELUO_IAM_ALLOW_INSECURE_HTTP=true`：

```sh
umask 077
config="<仓库根目录>/.env"
git -C "<仓库根目录>" check-ignore -q -- .env && chmod 600 "$config"
```

忽略检查失败时停止。独立工具链没有 Git 仓库时，将 `config` 指向不受版本管理的专用文件并设置权限为 `600`。脚本只将文件按 `KEY=VALUE` 数据解析，不执行 `source` 或变量展开。允许的企业配置会写入私版中声明行所在的那一层补丁（默认 `cordis.patch.yml`，研发叠加层为 `cordis.patch.engineering.yml`）；公版包必须随包发出 `package.json` 的 `dsh.bundle.patch` 所指默认层，缺层或缺行都会在打包前置检查里被拒绝；完整 `.env`、个人 Key 和令牌不进入交付包。共享 IAM 客户端密钥的制品入口见 §9 和 §10。配置值不要放入命令行参数、提交到仓库或写入报告。

插件的 `refreshSkewSeconds`、`httpTimeoutMs` 和 `logoutMode` 使用运行时默认值 `60`、`10000` 和 `local`。制作器仅接受白名单内的 `.env` 配置。后台续期以较早的已知令牌到期点为准，目标提前量为 10 分钟，上限为排程时剩余时间的一半。`refreshSkewSeconds` 用于前台预刷新和剩余时间短于 4 分钟的后台续期。

## 3. 预览与确认

1. 运行 `release-delivery --dry-run`，确认 `loginReady` 和 `gatewayConfigured` 均为 `true`；配置 Discovery 且未主动跳过检查时确认 `discovery.checked` 为 `true`。`revocationConfigured` 标识显式配置；Discovery 成功时 `discovery.revocationEndpoint` 为 `configured`、`discovered` 或 `missing`。只提供显式端点或主动跳过检查时 `discovery.checked` 为 `false`，须另行核验并记录。静态校验不验证网关连通或 D1 协议兼容。
2. Discovery 输出和错误不回显企业地址；预览及交付回执仍含本地路径，制作输出按企业敏感信息保护，对外报告先人工脱敏。把键名、版本、摘要前缀交给打包人员核对，并在配置文件或企业受控渠道确认地址。
3. 用回显的摘要前缀（至少 8 位）重跑并带 `--confirm`；换制品、配置或版本必须重新预览。
4. 保留专用配置供后续复用，是否处置由文件所有者决定。

## 4. 交付物结构

```
heluo-enterprise-release-<version>/
  enterprise-plugin/
    heluo-forge-enterprise-<version>.tgz
    private-release.json
    bundle-manifest.json
    SHA256SUMS
  installer/
    init-enterprise-plugin.mjs
    install-macos.command
    install-linux.sh
    install-windows.cmd
  INSTALL.md
  SHA256SUMS
```

公开源码仓的统一制包和选用 `--embed-client-secret` 的两段式员工 ZIP 在 `enterprise-plugin/` 内另附 `iam-client-secret.txt` 和绑定声明，TGZ 均无内嵌 IAM 密钥。企业受控制包可按 §10 显式生成含密钥的 TGZ，私版元数据用 `config.clientSecretBootstrap: true` 声明。

zip 与目录同名；zip 的 SHA-256 作为交付摘要。启动器把同一份 tgz 的自算摘要传给 `--sha256`，属自证（只能发现拷贝损坏）；需要独立口径时须由管理员另行核对摘要。

## 5. 员工安装

1. 员工机器只需有 Node.js LTS（自带 npm）。DSH 可以已安装，也可以完全没装。
2. macOS 双击 `installer/install-macos.command`；Windows 双击 `installer/install-windows.cmd`；麒麟/Linux 运行 `sh installer/install-linux.sh`。
3. 启动器会：检查 Node.js → 缺 dsh 时执行 `npm install -g @deepseek-ai/dsh@<锁定版本>` → 用 `dsh --profile web --dump-config` 创建 web profile（若已有 desktop/web 则复用）→ 校验插件摘要 → 只调用 `dsh plugin --profile <p> add <tgz>`。
4. 在终端运行 `dsh web`，打开它打印的本机地址，在「设置 → 插件」确认已加载（默认安装写入的是 web profile）；登录后录入个人网关 Key。不要用「打开 Desktop」代替这一步：Desktop 是另一个 profile，看不到本次安装。河洛 Forge 企业版桌面应用（`heluo-desktop` profile）同理，它由应用首启自行安装。

官方 Desktop 应用的 desktop profile 由 Electron 独占，命令行无法管理（锁定基线版实测：`profile "desktop" is managed exclusively by the Electron application`）。Desktop 用户须在应用完全退出后于应用内插件设置中安装同一份 tgz，并在应用内确认挂载；`--profile desktop --dump-config` 可能被拒绝，不能作为核验依据。显式指定 desktop 时启动器会先探测该核验是否可用，不支持就在写入前拒绝；仅检测到 Desktop profile 时也会报 `DESKTOP_PROFILE_UNSUPPORTED`。

已有 DSH 且具备插件管理权限的员工可只安装企业核准交付的私版 TGZ，在宿主中完成本人登录，再录入个人网关 Key。使用 §10 的含密钥 TGZ 时，IAM 核对固定 issuer 与有效 token 端点，仅为缺失记录导入密钥。草稿 Release 的独立 TGZ 依赖本机已预置的记录。

脚本回显 `mounted=unknown` 是预期行为，运行期挂载在宿主内确认。

### 5.1 终端管理员预置与轮换

需要为无随包密钥的私版预置密钥时，管理员在首次登录前用目标 Host 的本机用户、凭据目录及命名空间预置密钥。通过 `HELUO_FORGE_STORE_DIRECTORY`、`HELUO_FORGE_KEYCHAIN_SERVICE` 与 `HELUO_FORGE_KEYCHAIN_ACCOUNT_PREFIX` 对齐 Host 的非默认配置。`--issuer` 使用实际 issuer（Discovery 模式读取文档的 `issuer`）；`--client-id`、`--method`、`--ref` 与登记和私版配置一致。

```sh
heluo-forge client-secret set --issuer https://iam.corp.example \
  --client-id forge-console --method client_secret_post --ref enterprise-oidc
```

使用 profile 内的标准安装时，从安装企业插件的 profile 目录运行随包 Node 入口。安装器写入的 Web profile 路径为 `$DSH_HOME/profiles/web`，未设置 `DSH_HOME` 时从当前用户的 `.dsh` 目录定位。

```sh
node node_modules/@heluo/forge-enterprise/node_modules/@heluo/forge-iam/bin/heluo-forge.mjs client-secret set --issuer https://iam.corp.example --client-id forge-console --method client_secret_post --ref enterprise-oidc
```

由获准的密钥分发工具通过管道或重定向向命令的标准输入发送原始 UTF-8 字节。禁止交互输入、回显、将值放入参数或环境变量；只有密钥原文包含尾部换行时保留该换行。管理员命令通过专用端口保存值级加密的 `iam-client-secret/<ref>`，并绑定 issuer、client ID 和方法。

轮换使用 `client-secret set` 更新绑定一致的记录。更正同一引用的预置错误时，使用 `client-secret replace`，按私版填写目标参数，再用 `--old-issuer`、`--old-client-id`、`--old-method` 精确提供旧绑定，密钥仍由标准输入提供。公开与机密模式分别使用 V1 和 V2 会话。轮换或切换登录模式后，若 Host 正在运行，在「设置 → 企业账号」点击「刷新」核验会话，再点击「登录企业账号」。

## 6. 允许的输出与证据

- 脱敏报告可以出现配置键名、profile 名、版本号、摘要前缀、成功/失败结论、文件清单。
- 脱敏报告不得包含配置值、密钥、令牌、完整 `.env`、本机绝对路径或未脱敏的原始错误；原始制作输出仍可能包含路径，不能直接作为脱敏报告。
- 应保留：公版文件名/摘要/来源、配置的键名与权限检查、确认摘要前缀、私版与 zip 摘要、员工安装回显与设置页确认结果。
- 企业内实测记录：宿主版本与架构、Desktop/Web profile、是否离线、升级/回退、数据保留、员工步数。
- IAM 联调记录所登记方法、新登录和首轮正常计划续期。确认 `refresh-committed` 后会话仍为 `ready`；真实环境和目标双端安装均需实际取证。

## 7. 失败处理

| 回显 | 处理 |
|---|---|
| `CONFIRM_REQUIRED` / `CONFIRM_MISMATCH` | 重新预览，重新确认；不复用旧摘要 |
| `PUBLIC_MISSING` / `PUBLIC_DIGEST_MISMATCH` | 停止，重新获取公版与可信摘要 |
| `PUBLIC_UNSAFE` | 公版含敏感样本或非中性补丁，拒绝继续并报告类别 |
| `CONFIG_INVALID` / `CONFIG_UNKNOWN_KEY` | 按字段修正；未知键不写入 |
| `CONFIG_PERMISSIONS` | `chmod 600` 后重试 |
| `CONFIG_UNREADABLE` | 检查配置文件是否存在及可读，不在共享报告中复制文件路径 |
| `IAM_VALIDATOR_MISMATCH` | 换用与公版配套的工具链，重新核对来源与摘要 |
| `BUNDLE_SECRET_EMBED_UNSUPPORTED` | 两段式制作需单独启用 `--embed-client-secret` 才能生成 ZIP 附件。未采用附件时移除密钥输入键并重新预览 |
| `OUTPUT_INSIDE_REPO` / `OUTPUT_EXISTS` | 换仓库外的新目录；不删除或覆盖已有文件 |
| `VERIFY_FAILED` | 保留现场，报告错误行；不手工改清单或重新打包绕过 |

## 8. 边界

- 官方 DSH 宿主原样使用；不重签、不公证、不修改官方载荷。
- 回调端口默认 `0`（系统分配），这是生产形态；固定端口只是 IAM 要求精确登记时的兼容选项，不是交付前提。
- 取得带共享 IAM 密钥的私版 TGZ 或员工 ZIP 可提取密钥。草稿下载沿用仓库访问权限，仓库写权限与环境审批不足以证明接收人获企业密钥授权。含密钥 TGZ 仅限企业核准的内部渠道，禁止上传到公开源码仓草稿 Release。
- 真实 IAM 登录、PKCE、回调、个人 Key、运行期挂载、六平台与企业网络属于企业实测项，本地工具通过不代表企业联调完成。

## 9. GitHub Actions 私版制作方案

公开源码仓库的 `release-bundle` 工作流在 `v*` tag 上从源码统一制包，使用现有 `release-bundle` 环境的受控 Secrets。它生成员工 ZIP、桌面制品和与员工包内副本字节一致的私版 TGZ，挂到该 tag 的草稿 Release。员工 ZIP 保留安装器使用的独立密钥附件，独立 TGZ 及员工 ZIP 内的 TGZ 均无内嵌密钥。已发布的 Release 拒绝写入。以下两段式方案用于指定的私有发布仓库，方案状态为代拟。 [release-bundle 工作流](https://github.com/hrygo/heluo-forge/blob/main/.github/workflows/release-bundle.yml)

1. **准备本机配置。** 将企业发布输入维护在仓库外的专用 `.env`，以文件权限限制读取。非秘密配置使用本 SOP §2 的键名。发布工具按 `KEY=VALUE` 解析，并按明确的键清单同步到私有发布仓库的 Actions Secrets。若由 GitHub 管理真实 `client_secret`，独立使用仅向终端预置任务开放的凭据环境。
2. **在 GitHub 制作私版。** 从发布仓库的受控 ref 手动触发私版工作流，指定公版版本、可信 SHA-256 和企业版本。工作流使用与公版配套的工具链，把制包允许的配置键写入受限临时配置文件，复用 `release-delivery` 的预览、摘要校验及制作。私版配置包含企业端点、客户端认证方法和 `HELUO_IAM_CLIENT_SECRET_REF` 等运行参数。运行记录只保留校验状态、版本及公私版摘要。成品 zip 和校验和交付到获准的私有 Release 或企业制品库。
3. **在目标终端写入 SQLite。** 企业部署工具在首次登录前，以 DSH 的本机用户身份启动随包的 `client-secret set`，从获准的密钥分发入口把原始 UTF-8 字节送入命令的标准输入。命令通过现有凭据接口在 Host 使用的 SQLite 写入 `iam-client-secret/<ref>` 记录。当前 SQLite 密文与对应 `keyring` 配对，随包交付两者即可解密记录。终端使用本机 `keyring` 加密写入。
4. **由 DSH 读取并验证。** Host 通过 `clientSecretRef` 读取同一凭据库，并核对 issuer、客户端 ID 和认证方法。Windows 与麒麟使用实际交付物验证预置、新登录和首次计划续期，观察 `refresh-committed` 与会话 `ready`。已有凭据库通过同一个记录 API 更新，员工的会话及个人网关凭据由各自的运行时流程管理。

GitHub 草稿 Release 按来源仓库的权限提供下载。企业私版交付目标须按企业已授权的接收人限制访问。 [GitHub Release 说明](https://docs.github.com/en/repositories/releasing-projects-on-github/about-releases) · [Actions 制品下载说明](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/download-workflow-artifacts)

## 10. 企业受控制包与单包交付

1. 在企业受控制包环境中准备与交付版本匹配的干净检出、受限配置及企业批准的密钥输入。使用企业核准的接收人名单与内部下载渠道。输出目录须在仓库外并限制访问。
2. 为此 tag 选用尚未交付的 `corp` 构建号。从仓库根目录执行 `node scripts/build-employee-package.mjs --tag "$release_tag" --corp "$corp_build" --output "$restricted_output" --config "$protected_config" --embed-client-secret-in-plugin`。为构建提供许可证配置 `HELUO_PUBLIC_LICENSE` 或 `--license`。密钥原值通过受限配置提供。
3. Discovery 模式在受限配置文件中填写经独立渠道批准的 `HELUO_IAM_BOOTSTRAP_ISSUER` 和 `HELUO_IAM_BOOTSTRAP_TOKEN_ENDPOINT`。制包须连通 IAM，Discovery 文档的 `issuer` 和 `token_endpoint` 均须与批准原值逐字相同。显式端点模式按配置固定 issuer 与 token 端点。核对制品清单、摘要和 `config.clientSecretBootstrap: true`，含密钥 TGZ 仅流转到企业核准的内部渠道。
4. 在企业已验收的 macOS 或 Linux 终端，使用锁定版本的 DSH 和单包内的 `heluo-install.mjs`。将 TGZ 作为独立的 `0600` 文件放入当前用户独占的专用 `0700` 目录，核对企业独立提供的 SHA-256。令 `private_home` 指向该目录，`archive` 指向其中的 TGZ。从同一文件读取入口执行安装和启动。

   ```sh
   tar -xOf "$archive" package/heluo-install.mjs | node --input-type=module - install "$private_home" "$archive"
   tar -xOf "$archive" package/heluo-install.mjs | node --input-type=module - web "$private_home"
   ```

   安装入口在解包前检查目录和 TGZ 的归属、权限及目标路径，并拒绝多重硬链接。Web profile、包管理器存储、缓存和临时目录均在专用目录内，安装和启动沿用同一组路径。
5. 目标平台验收使用合成密钥实际安装，并让第二个低权限账户验证无法读取 TGZ、安装资源和缓存。DSH 解包可能把归档内的 `0600` 资源写成 `0644`，保护依赖受限目录。隔离未通过或尚未支持该入口的终端使用无内嵌密钥的 TGZ，按 [§5.1](#51-终端管理员预置与轮换)预置。安装后核验首次登录、首次计划续期与个人网关 Key。
