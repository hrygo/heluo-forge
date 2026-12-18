# @heluo/forge-plugin-wps

状态：可用（0.4.7；源码树离线用例 207 项全绿，随仓库分发时不含历史 `cs/` 与内部探针脚本，`node --test` 200 项通过；签名算法与 `openssl` 交叉验证；真实云文档实例的接口返回、`items[]` 包裹层、`Kso-Date` 容差、登出后 token 是否失效四项**未验**，见 [未验](#未验not-run)）

| 项 | 内容 |
|---|---|
| 形态 | 独立单安装单元（下游扩展）：`cordis.patch.yml`（`cordis:group` 版本化企业底座装配门 + 插件行）+ Node ESM 源码 + `client.js`（Host + Client 双半），往宿主注入 6 个工具：只读的 `whoami` / `list` / `search` / `meta` / `download`，加上传的 `upload` |
| 职责 | 对接私有化 WPS 365（KSO）云文档：列目录、搜文档、取详情、下载正文、上传文件（同名冲突由用户拍板）；企业 IAM 单点登录；token 存本机 `ctx.credentials` |
| 不负责 | 不做内容级编辑（上传是整份文件，不改文档里的字）、不创建或变更分享权限（只读取平台已有分享链接）、不做分块上传（v2）、不做企业 IM 发送、不代理云文档请求；**密钥不进配置**——APPKEY 存本机凭据库（`--ref docs_appKey`），每次用到时现取，不落 profile、不进日志 |
| 衔接点 | `tools`（工具注册）、`credentials`（token 与 APPKEY）、`slots` + `locale`（界面）；唯一业务出口 `src/kso-client.mjs`，签名出口 `src/signer.mjs`（本地 HMAC），换票出口 `src/oauth.mjs` |
| 依赖的服务 | **无第三方服务**。只要 KSO 站点可达 + 本机凭据库可用：换票直连 `POST {ksoBaseUrl}{apiPrefix}/oauth2/token`，签名在本进程算。0.4 起已移除 CS 中转，不再需要 `csBaseUrl` |
| 详细设计 | `CORP-DSH-DESIGN-037`（随设计 PR 合入 `docs/design/plugins/forge-docs.md`；入口见[逐模块设计索引](../../docs/design/README.md)） |

本版起多了一个写动作（上传），但**仍然没有「静默覆盖」这条路**：同名文件一律先停、先摆证据、由用户选覆盖还是保留副本，单次调用绕不过最危险的一档。写动作的动作分类 `docs.file.upload` 尚未在 `forge-policy` 登记，是发布前的硬前置（见设计 §12）。

**签名常开**——不做「后台关掉签名就少一跳」的降级档，因为那会让 `access_token` 成为唯一凭证。

## 安装

前置：Node >= 18（运行时用 `AbortSignal.timeout`），DSH `>= 0.3.0-rc.2`（跟随仓库根 `.dsh-version` 基线）。

```sh
# profile 名以实际运行为准：桌面客户端是 heluo-desktop，Web 模式是 web
# （不确定就看 ~/.dsh/profiles/ 或 %USERPROFILE%\.dsh\profiles\ 下哪个目录在）
# 从 tarball 装：会被解包复制进 profile，装完 tgz 可以删
dsh plugin --profile heluo-desktop add -w file:/opt/heluo/heluo-forge-plugin-wps-0.4.7.tgz
# 若此前装过旧包 @heluo/forge-docs 或 heluo-plugin-wps，先卸载再装（包名改为 @heluo/forge-plugin-wps，
# 旧条目会冲突，且残留的 @heluo/forge-docs 会让企业底座初始化报 EXTENSION_VERSION_MISMATCH）：
#   dsh plugin --profile heluo-desktop remove @heluo/forge-docs
#   dsh plugin --profile heluo-desktop remove heluo-plugin-wps

# 复核条目是否进了组合树（应看到网关 id: heluo-wps-gate 与插件行 id: heluo-wps）
dsh --profile heluo-desktop --dump-config | grep -A8 "id: heluo-wps-gate"
```

`@heluo/forge-plugin-wps` 是**下游插件**（`@heluo/forge-*`）：补丁层以 `cordis:group` 版本化门（`forgeEnterpriseBase@0.1.0`）约束，只有目标 profile 中同版本且已就绪的企业底座才会装载插件行；它仍可通过上面的 `dsh plugin add` 或插件页单独安装，前提是 profile 已装匹配版本的企业底座。

`-w` 不能省：profile 自己是 pnpm workspace root，pnpm 8 起直接 add 会被拒（`ERR_PNPM_ADDING_TO_ROOT`）。装完 `dsh.profile.bundles` 会自动多出 `@heluo/forge-plugin-wps`（包内有 `dsh.bundle.patch`，宿主按 bundle 处理）。

**`ksoBaseUrl` 与 `appId` 在打包时注入**（写进产物副本 `cordis.patch.yml` 子条目的 `config:`，源码树保持中性），所以装完即用、用户不需要改任何配置文件，换站点也不用重打包——见下面「预置配置」。个别机器要换值时，在 profile 的 `cordis.patch.yml` 里按 `id: heluo-wps` 覆盖，片段见 [config/cordis.example.yml](config/cordis.example.yml)。装完还要写一次 APPKEY：`heluo-forge credential set --ref docs_appKey`。

**`file:` 指向目录时是符号链接，不是拷贝**——`add -w file:/opt/heluo/forge-plugin-wps` 会让插件依赖那个源码目录长期存在，挪走即失效。要真拷贝就装 tgz（如上），或在 profile 的 `package.json` 里给该依赖加 `dependenciesMeta.*.injected: true` 后重跑 `pnpm install -w`。

无 pnpm 的机器（员工 PC 常见）走手工解包：把 tgz 用 `--strip-components=1` 解到 `<DSH_HOME>/profiles/<profile>/node_modules/@heluo/forge-plugin-wps`，`bundles` 数组加一行 `@heluo/forge-plugin-wps`，再补 `cordis.patch.yml`。三条路径都在内网指引里逐步验过。

页面安装等价：DSH 侧栏「插件」→「添加插件」，粘贴运行 DSH Host 的那台机器上的 **tgz 绝对路径**（不要再加 `file:`），装完重启并按提示启用；`ksoBaseUrl` 与 `appId` 已随包预置，只有正式包需要再执行一次 `heluo-forge credential set --ref docs_appKey`。

## 使用流程（面向使用者）

1. 打开 **设置 → 云文档**，确认站点已预置；若提示缺少应用密钥，按管理员指引写入本机凭据库。
2. 点击 **登录云文档**，在企业统一认证页面确认授权；回到设置页显示「已连接」即可。
3. 在对话里让助手搜索、查看、下载或上传云文档即可；助手每次返回文档列表都会带上各文档的分享链接。

插件列表里展示的「说明页」来自 `locale/*.json` 的 `meta.detail` → `docs/DETAIL.zh.md` / `docs/DETAIL.md`（P10 要求，不指向 `README.md`）；改界面能力或使用步骤时两处要一起更新。

## 配置

| 键 | 默认 | 说明 |
|---|---|---|
| `ksoBaseUrl` | — | **必填**。云文档站点地址，如 `http://kso.example.com`，**不带** `/openapi` 或 `/v7` |
| `appId` | — | **必填**。开发者后台的 APPID（即 OAuth 的 `client_id`） |
| `testAppKey` | — | **仅内网测试构建**。打包时用 `--test-app-key` 写入，凭据库没有值时作为回退；正式包不得含此键 |
| `apiPrefix` | `/openapi` | 业务接口与授权/换票端点的路径前缀。官方口径是「配置域名 + `/openapi` + `/v7/...`」，且该前缀**不参与签名**；公有云（域名本身是 `openapi.wps.cn`）应显式写 `''` |
| `redirectUri` | `http://127.0.0.1:17890/callback` | 必须与后台登记值逐字符一致 |
| `loopbackPort` | `17890` | 登录回环端口；被占时**不切备用端口**（后台只登记了一个） |
| `scopes` | 六项 scope | 含 `kso.drive.readwrite`（官方「获取盘列表」要求它，缺了账号显示不出来）和 `kso.file.readwrite`（上传 `request_upload` / `commit_upload` 要求它）。与后台勾选的能力一致；**必须在后台勾选并审批通过**，否则授权页直接报 `invalid scope`。请求时按英文逗号拼接，授权链接保留原始逗号（避免网关按 `%2C` 误判）。可打包时用 `--scopes` 预置为后台已批准的子集 |
| `credentialRefs.appKey` | `docs_appKey` | APPKEY 在凭据库里的引用名。只有"这个部署存在别的名字下"时才需要改 |
| `signCacheTtlSeconds` | `0` | 签名头复用窗口。`Kso-Date` 容差未验前保持 0；TTL>0 时轮换密钥后最长 ttl 秒内仍用旧值签 |
| `httpTimeoutMs` | `15000` | 单次请求超时，超时不重试 |
| `uploadMaxBytes` | `104857600`（100MB） | 单次上传的大小上限（字节）；超限直接拒绝，不做分块上传 |
| `identityStrict` | `true` | 身份硬校验：要求云文档返回的 `ex_user_id`（工号）等于 IAM 的 `principal.subject`。**只有该环境的 subject 不是工号时才关**——关掉后退到「发起授权的人」这层标签比对，界面标「未核验」，串号检测能力随之丢失 |

**已移除的键**：`csBaseUrl`、`appKey`、`credentialRefs.csToken`。配置里出现它们会**明确报错**（`csBaseUrl 已移除（0.4 起不再需要 CS）` / `appKey 不允许写在配置里…请执行 heluo-forge credential set --ref docs_appKey`），不会静默忽略——静默忽略会让升级后的部署带着一个"看起来还在用"的旧键继续跑。

缺必填键**不抛装配异常**（那会让整条 entry 失活、插件与 6 个工具一起消失），而是工具照常注册、调用时返回 `DOCS_CONFIG_INCOMPLETE` 并列出缺失键名。

**凭据归属校验**：授权页走企业统一认证，KSO 服务端知道这张票属于谁，但客户端只拿得到工号。所以在**登录回调**（写入前）与**取 token**（使用前）各比对一次，工号与当前登录用户的 IAM 主体不一致就拒绝——挡的是「共享机器上浏览器 SSO 还是上一个人的会话」这类无感串号。设置页的「身份」一行会显示核验到哪一档（已核验 / 未核验 / 未接入统一身份 / 账号不一致）。

### 密钥从哪来：凭据库，按引用现取

APPKEY 与 `client_secret` 是同一个值（后台一对 AK/SK）。它**不在配置里**，也不在包里：

```sh
heluo-forge credential set --ref docs_appKey     # 写入本机凭据库（引用名可被 credentialRefs.appKey 改）
```

插件侧只有一个 getter：`readSecret({ refName: config.credentialRefs.appKey })`。签名与换票**每次都现取**，不在装配时读入后沿用——密钥轮换后下一个请求立即生效，不必重启 DSH。这条也是 `test/signer.test.mjs` 里「轮换后下一次签名用新密钥」那条用例钉的东西。

为什么不许写进配置：配置会进 profile、进 `--dump-config`、进补丁层明文件，三处都是明文落盘。`config.mjs` 现在显式拒绝 `appKey` 键，就是为了不留这条路。

### 内网测试构建：临时把 APPKEY 内置进包

只用于测试机快速验证（省去写凭据库那一步）：打包时加 `--test-app-key <APPKEY>`，密钥会写进**产物副本**补丁层的 `testAppKey`，产物版本自动带 `-test` 后缀，便于和正式包区分。

```sh
node scripts/configure.mjs --pack --out delivery/v0.4.7-test \
  --kso http://kso.example.com --app-id AKPLACEHOLDER \
  --test-app-key '<APPKEY>'

# 若后台只批准了部分 scope（授权页报 invalid scope），按实际批准值补 --scopes：
#   --scopes kso.drive.readwrite,kso.file.read
```

运行时优先读凭据库，凭据库为空才回退 `testAppKey`；`/healthz` 仍只回 `keyPresent` 布尔，不回值。**这个包内含明文密钥，严禁对外分发或作为正式交付**；验证通过后去掉 `--test-app-key` 重新打包（正式版 0.4.7），并在测试机写入凭据库：

```sh
heluo-forge credential set --ref docs_appKey    # 新版 CLI；旧版没有该子命令时按凭据存储说明直接写入凭据文件
```

### 换票为什么不经过中间服务

`POST {ksoBaseUrl}{apiPrefix}/oauth2/token` 只认表单里的 `client_id` + `client_secret`，**不认 KSO-1 签名头**：

| 场景 | 走法 | 说明 |
|---|---|---|
| 非 HTTPS 站点 | `client_secret` 用 `SEC <sha256(client_id:secret:utc)>;<utc>` | 官方口径。哈希 10 秒有效，每次现算，不能缓存 |
| HTTPS 站点 | 明文 `client_secret` | 由站点协议自动判定，不需要开关 |

同一跳还负责刷新（`grant_type=refresh_token`）。**不再需要 `userKey`**：CS 当年用它做跨终端租约，直连之后那一层没有了——代价是同账号在两台终端同时刷新时，若服务端轮换 refresh_token，后刷的会让先刷的失效。同机多窗口仍由 `modifyRecord` 串行化。

四类失败分开报，因为下一步动作不同：

| 上游 | 归一为 | 用户该做什么 |
|---|---|---|
| `invalid_client` / 401 | `DOCS_KEY_MISMATCH` | 核对 APPKEY 与 `appId` 是否同一应用，重写凭据 |
| `invalid_grant` | `DOCS_NEED_REAUTH` | code 用过了或过期、refresh 被吊销 → 重新授权 |
| 404 | `DOCS_TOKEN_ENDPOINT_NOT_FOUND` | `apiPrefix` 与该实例不一致 |
| 200 但缺 `refresh_token` | `DOCS_OAUTH_BAD_RESPONSE` | 不能当成功：存下来就是一条续不了期的记录 |

`/status` 只回 `signMode: 'local'` 与站点、appId；`/healthz` 改成**只查本地**的就绪探针（`keyPresent` 布尔，不发网络请求、不回密钥值）——界面要回答的是"现在能不能签"，不是"隔壁服务活着吗"。

## 预置配置（一个包对应一个环境）

`ksoBaseUrl` 与 `appId` 随包分发，落在**产物副本**的 `cordis.patch.yml` 的 `config:` 里——宿主按 bundle 装配时就带着它，用户装完不需要动配置文件。这两项是装配必需的：CS 下线后没有下发方，缺任何一个插件都不可用。

**源码树里的那份补丁层永远是中性的**（`config: {}`）：值只在打包时渲染进暂存目录的副本，`npm pack` 打的是副本。内网地址因此不进仓库，`git status` 也不会常驻一条"上个环境的值"，换环境直接重打一次即可。这与 heluo 仓库 `build-employee-package.mjs --config-from-env` 是同一套语义。

```sh
# 打一份"装完即用"的包（源码树不动）
node scripts/configure.mjs --pack --out delivery --kso http://kso.example.com --app-id AK01

# 值从环境变量来（CI / 内网构建机；FORGE_DOCS_SCOPES 可选，逗号分隔）
FORGE_DOCS_KSO_BASE_URL=http://kso.example.com FORGE_DOCS_APP_ID=AK01 \
  node scripts/configure.mjs --pack --out delivery --from-env

node scripts/configure.mjs --stage <dir> --kso <url> --app-id <id>  # 只落暂存目录，自己检查完再打包
node scripts/configure.mjs --print --kso <url>                      # 只看渲染出来的补丁层
node scripts/configure.mjs --check                                  # 源码树是否中性（不是就 exit 1）
node scripts/configure.mjs --reset                                  # 把源码树清回 config: {}
```

`--from-env` 只认三个变量，**前缀对但名字不在表里会报错**（拼错一个字符就会产出"看着配好了、其实走默认"的包，在终端上表现为连错环境）：

| 变量 | 配置键 |
|---|---|
| `FORGE_DOCS_KSO_BASE_URL` | `ksoBaseUrl` |
| `FORGE_DOCS_APP_ID` | `appId` |
| `FORGE_DOCS_SCOPES` | `scopes`（可选，英文逗号分隔） |

`--cs` 已被移除：老脚本再传它会**直接报错**，而不是静默忽略——静默忽略会产出一个缺 `ksoBaseUrl`/`appId` 的包，症状是"装上了、调不通"。

三条边界：

- **正式预置只允许写 `ksoBaseUrl` / `appId` / 可选的 `scopes` 这些公开值**。**不能把 `appKey` 写进补丁层**——补丁层是明文 YAML，会随包落到每台终端；密钥只走凭据库。唯一的例外是上文「内网测试构建」的 `--test-app-key`（产物带 `-test` 后缀，仅内部验证用）。
- 值会先过插件自己的 `resolveConfig`，**能生成就等于宿主能接受**——`ksoBaseUrl` 带 `/openapi`、`redirectUri` 端口与 `loopbackPort` 不一致这类错误在这里就被挡住，不会等到装配时才表现为"工具全 404"。
- `config: {}` 是"未预置"的明确状态，不是故障：工具照常注册，调用时报缺哪个键。源码树恒为这个状态，所以直接 `npm pack` 源码目录得到的是一个中性包，不会误连到某个环境。

profile 的补丁层在包内层之后应用，可覆盖；**覆盖时整块把两项都写全**，只覆盖一项会让另一项沿用包里的值。

## 界面

三处挂载，全部只用宿主槽位，不碰核心：

| 位置 | 槽位 | 内容 |
|---|---|---|
| 设置 → 云文档 | `settings.section` | 站点、账号、状态、有效期；登录 / 重新授权 / 彻底断开 |
| 工具结果卡片 | `tool.call.toolview` | `list` / `search` 列表卡（每条文档显示分享链接）、`meta` 详情卡、`download` 落盘卡、`upload` 结果卡（文档名 + 分享链接）与**冲突卡**（云端版本/最后修改/版本数 + 两个「复制这句话」按钮） |

输入框右侧快捷菜单与右侧预览页签均已按需求移除；插件只保留工具结果卡片与「设置 → 云文档」页。

`link_url` 是官方「获取子文件列表」的真实字段名（下划线风格）。漏掉它时列表卡片永远没有可点开的链接，而响应体里明明有——`normalizeItem` 现在按 `url → link_url → linkUrl → webUrl → shareUrl` 取第一个非空值。

## 测试

```sh
node --test          # 207 项：签名（本地唯一路径 / 缺密钥即失败 / 轮换后现取）、换票（SEC 形式 / form-encoded 响应 / 五类错误映射）、错误码归一、items 解包、link_url 解包、单飞刷新、装配冒烟、端到端验签、预置配置（源码树中性/副本注入/env 白名单/产物无构建物）、实名链路（登录带 token/老记录自愈/补不齐不报错/whoami 认六种响应形状）、安装脚本静态体检、授权链接逐参数、路径前缀与签名串分离、盘列表回退、whoami 降级、客户端卡片与设置页装配、授权页浏览器落点、上传冲突（五档判定/令牌篡改与过期/跨作用域/决策期间远端变化/危险档不可单次绕过/副本命名）与上传返回链接/权限文案
```

端到端用例起假 KSO：换票真发一次（HTTP 下 `client_secret` 必须是 SEC 形式，假 KSO 复算哈希），业务请求用同一个 APPKEY 重算待签串、与发出去的签名头逐字节比对——签名链路的对错不靠「跑通了」判断。另有一条链路证明签名**完全没走网络**（只有本地 getter，没有第二个端点）。

`oauth.mjs` 的单测用本地假端点钉线格式：`/openapi/oauth2/token`、form-encoded、SEC 哈希可复算、`invalid_client` / `invalid_grant` / 404 / 缺字段四类分支，以及"缺密钥时一次网络都不发"。`test/guards.test.mjs` 守着出口唯一：除 `kso-client.mjs` 与 `oauth.mjs` 外，`src/` 里不出现 `fetch(`。

`cs/` 目录（历史交付物）仍可单独测，但**不在插件的测试路径上**：

```sh
cd cs && go test ./...      # 56 项：Kso-Date、签名基准向量、SEC、契约、上游错误归一、配置默认值
cd cs && ./build.sh         # 交叉编译 linux/amd64 与 linux/arm64 静态二进制
```

## 未验（NOT RUN）

- 真实私有化实例的接口返回形状与 `items[]` 包裹层数（`extractItems` 目前兼容 5 种形状，实测后应删掉多余分支）
- 该实例是否提供 `/v7` 用户接口：不提供时 `whoami` 会退化为「个人盘归属人」，结果里 `identitySource` 为 `drives`（其余工具不受影响）
- 授权与换票路径均按官方对接文档核对：授权 `GET /openapi/oauth2/auth`、换票 `POST /openapi/oauth2/token`（若私有化网关另有前缀，以实机为准）；scope 用英文逗号拼接，已由 `test/login-url.test.mjs` 逐参数钉住
- 盘列表接口的权限：官方「获取已授权的盘列表」对**用户授权**也要求 `kso.drive.readwrite`。默认 scope 已包含它；若后台未勾选，授权页会报 scope 无效，勾选后需重新登录（旧 token 不带新 scope）。
- `Kso-Date` 是否有服务端时钟容差（决定签名缓存能否从 0 提到 60s）
- 网页端登出后已发出的 token 是否立即失效（探针 `scripts/probe-logout.mjs`，需 APP_KEY）
- `403000001` 的细分原因（能力未开通 / scope 不足 / 应用未加白名单）
- 设置页与三张卡片的实机渲染
