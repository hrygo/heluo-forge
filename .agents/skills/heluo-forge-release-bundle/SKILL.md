---
name: heluo-forge-release-bundle
description: 供打包人员规划和制作企业 DSH 私版与员工包。公开仓 release-bundle 统一构建由 v* tag 产出员工包、四端桌面包与站点包并挂草稿 Release（经 release-bundle 环境审批，配置取自该环境的 Secrets）；回退路径的两段式流程使用本机未跟踪的 .env、现有制包脚本及终端 SQLite 凭据预置。
---
# 企业 DSH 交付包制作

## 何时使用

打包人员要求在 GitHub 制作企业 DSH 私版时，读取 [GitHub Actions 私版制作方案](references/sop.md#9-github-actions-私版制作方案)。方案接通后，从指定的私有发布仓库触发制包，使用已核验的公版插件制品和配套工具链。

现有 `release-delivery` 脚本负责预览、配置注入、校验和组装员工 zip。下文的本机步骤用于两段式私版制作（已核验的公版制品加本机 `.env`）及排查，是统一构建的回退路径。

推送 `v*` tag 或在该 tag 上手动触发公开源码仓库的 `release-bundle` 工作流后，经 `release-bundle` 环境审批，`employee` 作业从源码构建企业插件、注入配置并组装一次员工包。员工 ZIP 附到草稿 Release 后，`employee` 作业上传同运行的校验回执，内容限于 ZIP 构建摘要、草稿 Release ID 和资产 ID，保留 7 天。插件作业和四个桌面作业按回执精确读取草稿，验证员工 ZIP 的资产 ID 与 SHA-256 后展开。桌面作业据此构建 macOS arm64 DMG、Windows x64 安装包及解压即用的 ZIP、Linux amd64 / arm64 DEB。插件与桌面作业在挂载产物前复核源 Release ID 和员工包资产 ID。产物不入库、不公开，工作流不发布 Release。企业底座插件 tgz 另作为独立资产单独挂出（资产名即包内 tgz 文件名，字节取自员工包本身，摘要与草稿说明列出的一致），终端只装插件时不必下载并解包整个员工包；员工包含研发扩展时其中性 tgz 一并挂出。独立发布的单元边界是企业底座 `@heluo/forge-enterprise`：`@heluo/forge-iam` 没有自己的补丁层，单独挂载会绕开企业底座停用的七行官方入口与值级加密凭据。打包人员的准备是把配置清单逐键存为该环境的 Environment Secrets（键名与注入位置见 [CORP-DSH-PLAN-026](../../../docs/plans/2026-11-19-desktop-bundle-packaging.md) §4.0），并设置仓库变量 `HELUO_PUBLIC_LICENSE` 与 `HELUO_WITH_ENGINEERING`。应用内更新由同一环境的四个 `HELUO_DESKTOP_UPDATE_*` Secret 配置（更新源地址、通道、验签公钥、内网 HTTP 开关），地址留空即不启用；这些键只属于统一构建，本机 `.env` 回退路径不读取它们。该工作流已从 `v0.1.1` 起完成远端草稿创建、Secrets 注入与桌面端产物上传验证，员工包回执交接已由 `v0.1.34` 的四端构建和草稿终检验证；独立插件资产作业已由 `v0.1.23` 远端实测（企业与研发两个 tgz 均挂出，摘要与员工包内副本一致），Windows 与目标终端实际安装、登录与并发验收仍待实机取证。

同一 tag 重建时，工作流仅按精确资产名从该 tag 草稿撤下上一轮的 `heluo-forge-site-<tag>.zip` 和 `heluo-forge-site-<tag>.receipt.json`。员工包、插件与四端桌面作业成功后，`site` 生成站点 ZIP 和回执并挂回同一草稿。`download-site-eligible` 表示员工包确认无内嵌客户端密钥，属于可核验的内网部署输入。`restricted-draft-only` 表示员工包内嵌客户端密钥，工作流为受限草稿显式允许生成站点包，站点包与同批资产仅经已批准的受限渠道交付。密钥状态缺失或员工清单与桌面回执不一致时构建失败。站点作业无需配置 Secret，站点生成器默认拒绝含内嵌客户端密钥的制品。获准部署时，站点 ZIP 解压到站点根目录即就绪，更新清单只在配置了更新源时生成。布局、部署步骤与 nginx 示例见[双端客户端分发](../../../deploy/clients/README.md#内网下载站)。

## 统一构建验收与恢复

### 推送 tag 前核对

1. 确认仓库、发版授权与版本号。刷新远端 `main`，记录此次发版的完整提交 SHA。核对该提交的合并证据和 `repository checks` 在 `main` 上的成功运行，保留对应链接。签名校验针对引入变更的 PR 提交范围，远端 `main` 与发版目标相同时使用该提交的合并证据。
2. 确认远端 tag 是否已存在。新 tag 指向已核对的提交，按批准的版本号打附注 tag 并推送完整 refspec。已有 tag 则核对实际提交，按批准的重建流程执行。附注 tag 取远端 `^{}` 行中的提交 SHA。

```sh
git fetch origin refs/heads/main:refs/remotes/origin/main
commit="$(git rev-parse 'refs/remotes/origin/main^{commit}')"
gh run list --repo "$repo" --workflow check.yml --event push --branch main --commit "$commit" \
  --json databaseId,headSha,status,conclusion,url
git ls-remote origin "refs/tags/$tag" "refs/tags/$tag^{}"
# 仅在核对通过且获准创建新 tag 时执行
git tag -a "$tag" "$commit" -m "$tag"
git push origin "refs/tags/${tag}:refs/tags/${tag}"
git ls-remote --exit-code origin "refs/tags/$tag" "refs/tags/$tag^{}"
```

### 核对工作流

记录 `repository checks` 与 `release-bundle` 的运行 ID、次数和结论。用实际 tag 与完整提交 SHA 定位 `check.yml` 的 `push` 运行。两条运行的 `headBranch` 均须为该 tag，`headSha` 均须等于远端 tag 解析后的提交，`status` 为 `completed` 且 `conclusion` 为 `success`。全量检查的 `event` 为 `push`，统一构建的 `event` 为 `push` 或该 tag 上获准的 `workflow_dispatch`。全量检查成功后，按批准记录和运行明细核对 `employee`、`plugin`、四个桌面作业、`site` 及 `verify-draft`。草稿取件和内网部署按各自的交付准入执行。CI 必需检查见[工程开发与发布约定](../../../docs/engineering/development-conventions.md#6-检查与-ci)。

```sh
gh run list --repo "$repo" --workflow check.yml --branch "$tag" --commit "$commit" \
  --event push --json databaseId,headBranch,headSha,event,status,conclusion
gh run view "$checks_run_id" --repo "$repo" --json workflowName,headBranch,headSha,event,attempt,status,conclusion,jobs
gh run view "$run_id" --repo "$repo" --json workflowName,headBranch,headSha,event,attempt,status,conclusion,jobs
```

桌面作业先下载 `employee-source-receipt` 并核验草稿与员工 ZIP，再安装构建依赖、获取锁定的运行时。若回执下载失败或出现身份、SHA-256 不匹配，停在取件步骤，按下文恢复。不要把摘要改写为从待验 ZIP 即时算出的值，也不要改用跨作业输出传递 ZIP 摘要。构建摘要或其子串可能与 GitHub Actions 的脱敏规则重合，导致输出被丢弃。

### 核对草稿与资产

草稿终检以本次 `employee-source-receipt` 的 Release ID、员工 ZIP 资产 ID 和构建 SHA-256 为准，核对 Release 绑定本次 tag 且仍为草稿，并核对员工包清单的 `source.commit`。插件 tgz 的名称和 SHA-256 取自员工包清单。桌面资产应包含 arm64 DMG、Windows x64 NSIS EXE、其 blockmap、Windows x64 ZIP、Linux amd64 DEB 和 Linux arm64 DEB。五件安装包和便携包各配一份 `<资产文件名>.receipt.json`，按回执核对资产名、大小、SHA-256 及客户端密钥状态。Windows EXE 回执另记录并绑定同一安装包的 blockmap 文件名、大小与 SHA-256。桌面回执和站点回执的 `employeeSource` 都须与本次员工包来源回执一致。站点 ZIP 与回执均须在同一草稿并经核对，含内嵌客户端密钥的草稿也适用。终检在报告成功前按固定 Release ID 再读一次，确认草稿身份及每件必需资产的 ID、上传状态、大小与 SHA-256 均与已核验快照一致。遇缺件、来源不符、校验失败或核验期间资产变化时停止取件和交付，按运行明细定位并补齐。

草稿在终检之后可能被修改。从同一运行下载元数据回执，按经过核验的 tag 提交检出代码，在有草稿读取权限的终端复跑检查。`commit` 为远端 tag 解析得到且与运行 `headSha` 一致的完整提交 SHA，确认 `site` 的实际结论为 `success` 后复跑终检。令牌只经 `GH_TOKEN` 提供给验证器。

```sh
gh run download "$run_id" --repo "$repo" --name employee-source-receipt --dir "$evidence_dir"
GH_TOKEN="$(gh auth token)" node scripts/verify-draft-release.mjs \
  --tag "$tag" --commit "$commit" --repo "$repo" \
  --source-receipt "$evidence_dir/employee-source-receipt.json" \
  --site-result success
```

人工修改草稿标题或说明前，先按固定 Release ID 保存资产快照，并核对 `id`、`tag_name`、`draft: true` 和 `published_at: null`。`tag` 与 `release_id` 分别取自本次运行与回执，`repo` 为本次仓库。获准执行修改时，请求显式携带 `tag_name` 与 `draft: true`，保留原说明中的源提交与制品摘要。仅改文本的请求曾使草稿丢失 tag 关联。改完马上以同一 Release ID 回读，与修改前快照比较，并重新解析远端 tag 提交。

```sh
git ls-remote --exit-code "https://github.com/$repo.git" "refs/tags/$tag" "refs/tags/$tag^{}"
gh api "repos/$repo/releases/$release_id" \
  --jq '{id,tag_name,draft,published_at,assets:([.assets[]|{id,name,size,state,digest}]|sort_by(.id))}'
gh api --method PATCH "repos/$repo/releases/$release_id" \
  --raw-field tag_name="$tag" --field draft=true --raw-field name="$title" \
  --field body=@"$notes" --jq '{id,tag_name,draft,published_at}'
gh api "repos/$repo/releases/$release_id" \
  --jq '{id,tag_name,draft,published_at,assets:([.assets[]|{id,name,size,state,digest}]|sort_by(.id))}'
git ls-remote --exit-code "https://github.com/$repo.git" "refs/tags/$tag" "refs/tags/$tag^{}"
```

前两条读命令的结果符合上述条件才执行修改。附注 tag 取 `^{}` 结果作为提交 SHA，轻量 tag 取唯一一行的 SHA。列表暂时缺少该草稿时仍以固定 ID 回读为准。回读须保持 Release ID、tag、草稿状态、提交和资产身份、大小及可用摘要一致。任何不符或写请求结果不明时，停止交付和后续写入，以直接回读结果定位当前状态。

### 核对 macOS 安装与首启

1. 在 Apple Silicon 测试机上，经获准渠道从该草稿取实际 DMG 和对应回执。记录 tag、提交、构建号、Release ID、DMG 资产 ID、文件名、SHA-256、测试机 macOS 版本和来源。以 `shasum -a 256 "$dmg"` 核对回执中的 `sha256`，核对文件名与大小后，按员工安装路径挂载 DMG、将应用拖到「应用程序」，弹出磁盘映像，再从「应用程序」或 Dock 启动安装后的应用。
2. 单独记录 Gatekeeper 首开的提示、是否经该终端获准放行及操作结果。被终端策略拦截时记为 `BLOCKED` 并停止，保持系统全局安全设置。放行后继续验证首启。
3. 在全新测试用户或隔离的测试数据目录观察首启初始化，直至打开工作区并能浏览工作区目录。按目标环境核对企业插件实际挂载；真实 IAM 登录另行留证。只打开首启页时仅记录安装和启动已通过。若显示「安装完成，等待企业网络」，记录 `BLOCKED` 和脱敏诊断，确认测试机已连接企业网络后，在应用内重试企业配置。若显示 `FIRST_RUN_FAILED`，按安装器的原因与处理办法定位，例如证书、Discovery 地址和回退结论，保留现场和脱敏证据。用既有用户数据、预写首启标记、模拟 IAM 或 `--dir` 构建跑出的结果按各自范围记录。验收证据归 [#123](https://github.com/hrygo/heluo-forge/issues/123)，版本实测状态见 [CORP-DSH-PLAN-026 §4.0](../../../docs/plans/2026-11-19-desktop-bundle-packaging.md#40-统一构建与发布流水线贯穿-p1p4)。

### 核对覆盖换版与旧版清理

1. 记录旧版、目标版和验收 profile。完全退出旧 App 及其 Host，停止本次验收所属的保活任务，确认工作台端口已释放。需要重启 mock 时，确认占用对应端口的进程属于本次验收后再停止。复用网关时核对正在监听的服务与本次验收配置。
2. 覆盖前对照旧 profile 的安装回执与 `file:` 依赖，确认底座及已装研发套件有可核验的回滚归档。旧归档在 App 内时，按[安装、首启与更新](../../../docs/architecture/public-enterprise-bundle.md#43-安装首启与更新)确认原路径会保留，或在新版安装器支持 `--prepare-desktop-rollback` 时先准备归档并确认返回 `desktop-rollback-prepared`。覆盖仍会移除唯一可用的归档时停止。保留旧安装物、回执和 profile。
3. 用已核验的新制品替换。按下一节准备验收环境，由目标员工启动新版并完成初始化，在首次 IAM 登录前完成所需的凭据预置。核对工作台、已有账号、设置及用户数据，完成该轮 IAM 与模型验收后再清理可弃用的旧 App 和本次暂存。
4. 出现 `ROLLBACK_UNAVAILABLE` 时保留现场，由管理员恢复受信旧 App 或可核验的旧归档后重试。安装失败且报告回退已核验时，按原安装方式恢复旧 App，复核工作台和用户数据。回退未确认时保持目标 Host 停止并保留回执、日志和维护锁。

### 核对 IAM 登录与 AI 服务

1. 取件前确定是真实企业配置还是隔离 mock，核对随包 IAM 与网关地址。系统只读安装选用未内嵌 IAM 客户端密钥的制品。由目标员工操作系统用户启动应用并完成初始化。首次 IAM 登录前，管理员以该操作系统用户和应用实际采用的凭据目录进入 `$DSH_HOME/profiles/heluo-desktop`（未设置 `DSH_HOME` 时使用该用户的 `.dsh`），用桌面制品随包的 Node 运行 `node_modules/@heluo/forge-enterprise/node_modules/@heluo/forge-iam/bin/heluo-forge.mjs client-secret set`。按凭据指南传入实际绑定参数，经标准输入提供密钥，并核对命令退出成功。[管理员预置与轮换](../../../packages/forge-iam/docs/credential-access.md#9-管理员预置与轮换-iam-客户端密钥)。使用 mock 时，在启动新版前按[目标机验证](../../../packages/forge-iam/docs/local-mock-testing.md#目标机验证已打包交付包)启动所需服务并核验 Discovery、JWKS 和回调准备，使用合成身份和测试凭证。企业端使用获授权的企业账号与目标网关。
2. 从普通员工入口完成授权回调，在工作台核对当前账号已登录。个人访问凭证在应用安全输入框录入。保存后核对目标网关返回的模型目录、选择受准入的模型，发送一条测试消息并确认收到有效回复。
3. 分别记录工作台、IAM 登录、模型目录和首条回复的结果，附 tag、构建号、平台、测试环境和脱敏错误码。未带凭证的 `/v1/models` 返回 401 记为网关可达，目录和对话另以应用实际结果判定。隔离 mock 与真实企业结果分别留证。

### 恢复失败运行

- `repository checks` 失败时先定位具体作业与原因。可恢复的运行故障使用同一运行 ID 重跑失败作业，核对重跑仍绑定原 tag 提交并记录首次失败、重跑次数和最终结论。需要修改源码时按下文发修正版本。
- `employee` 已成功、同运行回执仍在 7 天保留期内且草稿仍匹配时，优先按运行 ID 重跑失败作业（`gh run rerun "$run_id" --repo "$repo" --failed`）。复用原员工 ZIP 字节、原 tag 提交、其检出声明的工具链和运行时锁，并再次完成草稿终检。部分作业补跑成功时仍按完整资产验收。获准手工补件时，只使用由原回执绑定的员工 ZIP 产生的制品和配套回执。核对草稿 ID、员工 ZIP 资产 ID 和 SHA-256 均一致，现存回执的 `employeeSource` 须指向同一份来源。Windows EXE 和 blockmap 成对核验，上传后按完整资产验收。
- 回执过期、源 ZIP 已更换或草稿状态变化时，先停止重跑并确认当前草稿及资产。只有原回执、原始字节与草稿身份能一并核验时，才能沿用同一员工包。需重新生成员工包且字节可能变化时，在同一 tag 上以更高的 `private_build` 触发完整工作流（`gh workflow run release-bundle.yml --repo "$repo" --ref "$tag" -f private_build="$next_build"`），经环境审批重新生成同运行回执。构建号只升不降。工作流或源码需修正时，为修正提交准备新的版本 tag，由负责人批准后触发。保留失败运行证据，不移动既有 tag。

## 角色

- **打包人员**负责配置、版本和公版摘要，按目标仓库的输入契约同步 Actions Secrets 并触发发布。
- **终端管理员或获准的部署工具**在目标 Host 的凭据目录和命名空间预置、轮换 IAM 客户端密钥。
- **员工**：收到最终 zip，按 `INSTALL.md` 安装并登录。终端管理员负责登录前的密钥预置。
- Skill 只服务打包人员，不要求安装用户填写任何企业字段。

## 不可让步的边界

- 本机制包使用受 Git 忽略的专用 `.env` 文件（`umask 077`，权限 600）；可供后续打包复用，不提交、不自动删除或覆盖。独立工具链的配置保存在不受版本管理的位置。GitHub Actions 方案的本机源文件与临时制包配置见 SOP §9。
- IAM 和网关地址等允许的配置会写入私版插件的 `cordis.patch.yml`，交付对象可见；完整 `.env`、密钥和令牌不进入交付物。配置值不作为命令行参数。
- Discovery 预检结果与错误只显示状态、字段名和受限错误码，不回显 issuer、端点或网络异常原文。预览与交付回执仍包含本地路径；分享报告前人工脱敏。
- 公版摘要必须来自发布页或另一条可信渠道，不信任制品旁边的 `SHA256SUMS`。
- 制作器核对工具链与公版中的 IAM 配置校验模块；不一致时使用该公版配套的工具链，不能跳过检查。
- 禁止全局文本替换；只允许工具声明的配置注入位置。
- 令牌不属于本交付；`client_secret` 默认也不属于。未显式要求内嵌时，原始 `HELUO_IAM_CLIENT_SECRET` 和 `HELUO_IAM_CLIENT_SECRET_FILE` 键会报 `BUNDLE_SECRET_EMBED_UNSUPPORTED`，未知键会被拒绝。仅 `release-delivery --embed-client-secret` 与统一构建会把客户端密钥写进交付目录（`iam-client-secret.txt`，权限 0600），安装后写入目标机凭据库并删除该文件；能取得该交付包的人都能读到密钥，轮换密钥需重新制作并分发。手工交付仅将已确认无内嵌客户端密钥的制品部署到企业内网下载站。含内嵌密钥的草稿制品留在受限草稿 Release，经已批准的受限渠道交付。本机制作的含密钥制品同样只能走已批准的受限渠道。
- 输出目录必须在仓库外；缺字段、摘要不符、目录已存在或用户取消时安全失败，不覆盖、不留半成品。
- 官方 DSH 宿主原样使用：交付包不重签、不公证、不修改官方载荷，只安装企业插件。
- 企业地址默认只接受 HTTPS。确需内网 HTTP 时，先说明客户端密钥、令牌与个人 Key 的明文传输风险，取得打包人员明确确认后才写 `HELUO_IAM_ALLOW_INSECURE_HTTP=true`。
- 桌面更新源默认也只接受 HTTPS，且与 IAM 的开关相互独立：内网 `http://` 更新源要先说明安装包明文传输且没有来源证明的风险（能改写更新站或同网段流量的人可向全员推送任意安装包），取得明确确认后才写 `HELUO_DESKTOP_UPDATE_ALLOW_INSECURE_HTTP=true`（只有字面量 `true` 算开启）；不验签时 `HELUO_DESKTOP_UPDATE_PUBLIC_KEY` 留空。2026-12-02 负责人已裁决企业内网采用 `http://` 且不验签，适用范围仅为企业内网更新源。
- 运行期挂载只能在宿主「设置 → 插件」确认；工具输出 `mounted=unknown` 是正常的，不得写成挂载证据。

## 问答协议

逐个问题询问打包人员，每问给出默认值与校验规则；不要一次倾倒全部问题。

| 槽位 | 必填 | 默认 | 校验 |
|---|---|---|---|
| 公版 `.tgz` 路径 | 是 | — | 存在、文件名含版本 |
| 公版 SHA-256 | 是 | — | 64 位 hex，与本地文件一致；来源可信 |
| IAM issuer | 仅显式端点模式必填 | — | `https://` 绝对地址；无 query/fragment；内网 http 需显式安全确认。使用 Discovery URL 时不要提供本项：issuer 由 Discovery 文档提供，制作器拒绝两者并存，固定 issuer 与文档不一致会导致登录无法跳转 |
| IAM client_id | 是 | — | 非空，不含空白 |
| IAM 认证模式 | 企业目标部署必填 | `confidential` | `public` / `none` 仅适用于允许无认证换票和刷新的兼容部署；所有模式使用 PKCE S256 |
| IAM 客户端认证方法 | confidential 必填 | — | `client_secret_basic` 或 `client_secret_post`，与 IAM 登记的 `token_endpoint_auth_method` 精确一致 |
| IAM 客户端密钥引用 | confidential 必填 | — | 非秘密标识，匹配 `^[a-z][a-z0-9-]*$`；必须与终端预置引用一致 |
| IAM scopes | 否 | `openid profile offline_access` | 空格或逗号分隔；必须包含 `openid`，插件缺它会拒绝加载 |
| 网关 baseURL | 是 | — | `https://` 绝对地址，通常以 `/v1` 结尾；内网 http 需显式安全确认 |
| IAM Discovery URL | 与 issuer 二选一（优先） | — | 优先提供；提供后 issuer 由文档声明，运行时以 ID Token 的 `iss` 与之精确比对。maker 请求并检查文档 issuer 及授权、token、JWKS 端点；未显式指定时也校验发现的撤销、登出和用户信息端点格式。此时不要另配 `HELUO_IAM_ISSUER`。不用 Discovery 时须显式提供 issuer 和三个端点，并记录未执行 Discovery 核验 |
| IAM 访问令牌撤销端点 | 默认退出需要 | 空 | 显式提供 D1 的完整端点地址，不带查询参数；核验其 GET 回执。Discovery 检查不会保证此端点存在或兼容 D1 |
| 网关 provider | 配置网关时必填 | — | 企业网关的准确模型路由标识；不确定时确认，不编造 |
| 内网 HTTP opt-in | 否 | 空 | 仅当打包人员确认接受明文传输风险时写 `true` |
| 凭据存储 | 否 | 空 | 内置 SQLite 值级加密存储与文件 keyring；不需在 `.env` 中配置。目标平台权限、宿主兼容性与企业环境仍待实测 |
| 回调端口 | 否 | `0` | `0`（系统分配）或 1024–65535 整数；固定端口只在 IAM 要求精确登记时使用 |
| 回调地址 | 否 | `127.0.0.1` | `127.0.0.1` 或 `::1`，不接受 `localhost` 或 `[::1]`；须与 IAM 登记的回调前缀一致 |
| 版本号 | 是 | 公版版本 + `-corp.N`（默认 1） | 与公版不同，符合 semver；重建已发布版本时提高 N |
| 输出目录 | 是 | — | 仓库外、不存在或为空 |

企业 IAM 按回调前缀登记（`http://127.0.0.1:` 或 `http://127.0.0.1/`，2026-11-06 答复：端口可随机），因此端口默认填 `0`：端口在登录发起时由系统分配，插件只为本次登录临时监听，不需要预登记，也不会因端口被其他进程占用而登录失败。只有 IAM 明确要求逐字节匹配固定回调 URI 时，才填 1024–65535，并保证与登记值完全一致；固定端口被占用时插件以 `IAM_CALLBACK_PORT_UNAVAILABLE` 拒绝登录，不回落到随机端口。选 `0` 时不要额外写 `redirectUri`，端口在运行时才确定。

在仓库根目录准备专用 `.env`，确认 Git 忽略该文件且未跟踪；已有文件按实际需要维护，不用模板覆盖，也不要在可提交的 `.env.example` 中填写企业配置：

```dotenv
HELUO_IAM_AUTH_MODE=confidential
HELUO_IAM_CLIENT_AUTH_METHOD=<registered token_endpoint_auth_method>
HELUO_IAM_CLIENT_SECRET_REF=<nonsecret ref>
HELUO_IAM_DISCOVERY_URL=<discovery url>
# HELUO_IAM_ISSUER=<issuer>  # 仅显式端点模式；不要与 Discovery URL 同时启用
HELUO_IAM_CLIENT_ID=<client_id>
HELUO_IAM_SCOPES=openid profile
HELUO_IAM_REVOCATION_ENDPOINT=<D1 revocation endpoint>
HELUO_IAM_CALLBACK_PORT=<0 或固定端口>
HELUO_IAM_CALLBACK_ADDRESS=<address>
HELUO_IAM_MANAGED_MODELS_BASE_URL=<gateway baseURL>
HELUO_IAM_DEFAULT_PROVIDER=<provider id>
# HELUO_IAM_PROFILE_FIELDS=name=<claim>,workNo=<claim>  # 仅字段口径确认后填写
HELUO_IAM_ALLOW_INSECURE_HTTP=<true 仅内网 http 且已确认>
```

`HELUO_IAM_SCOPES` 显式写 `openid profile`：私版未设置该键时不写 scopes，插件默认值含 `offline_access`，而 6.0.3 换票直接返回刷新令牌、不要求该范围，多带只会扩大授权面。不要填写 `HELUO_IAM_GATEWAY_RESOURCE`：6.0.3 不支持 `resource` 参数，留空即不写该键。`HELUO_IAM_PROFILE_FIELDS` 只在 IAM 书面确认字段名后填写，未确认时删除该行，账户面板不显示姓名而登录不受影响。写成 `键=claim` 逗号分隔对，键只能是 `workNo`/`name`，claim 名只接受 token；键重复、缺 `=` 或 claim 非法时制包直接报 `CONFIG_INVALID`，不会静默丢弃映射。

`HELUO_IAM_DEFAULT_PROVIDER` 使用企业网关的模型路由标识；不确定时向打包人员确认，不要编造。`HELUO_GITEE_HOST` 仅支持有 Gitee 行的历史组合包。当前底座制包不填写；将实际主机名配置在目标 profile 的研发套件或单独 Gitee 行。使用 Discovery URL 时 issuer 由文档提供，私版不写入 `issuer`；未配置 Discovery 时，须同时提供 `HELUO_IAM_ISSUER`、`HELUO_IAM_AUTHORIZATION_ENDPOINT`、`HELUO_IAM_TOKEN_ENDPOINT` 和 `HELUO_IAM_JWKS_URI`。授权码换票和刷新使用同一个 `tokenEndpoint` 及登记的同一种认证方法；实际端点和方法须联调确认。仅兼容部署可用 `HELUO_IAM_AUTH_MODE=public`（或省略），方法省略或填 `none`，省略 `HELUO_IAM_CLIENT_SECRET_REF`。机密模式下，显式 `HELUO_IAM_ALLOW_INSECURE_HTTP=true` 同时写入 Host 策略 `allowInsecureClientAuthHttp: true`。

提供现有文件路径给 `config`，并在 macOS 制包机上检查忽略规则、设置文件权限；检查失败时停止：

```sh
config="<仓库根目录>/.env"
git -C "<仓库根目录>" check-ignore -q -- .env && chmod 600 "$config"
```

独立工具链没有 Git 仓库时，`config` 指向不受版本管理的专用文件，并单独设置权限为 `600`。

制作脚本按数据解析 `KEY=VALUE`，不执行 `source`、变量展开或命令替换。传给 `--config` 的文件只接收白名单内的企业配置和非秘密引用。

## 生成与交付

1. 先预览（不写盘），把脱敏后的键名、版本、摘要前缀给打包人员核对。确认 `loginReady: true` 和 `gatewayConfigured: true`；配置 Discovery 且未主动跳过检查时还须确认 `discovery.checked: true`。`revocationConfigured` 标识是否显式配置撤销端点；Discovery 成功时 `discovery.revocationEndpoint` 标识 `configured`、`discovered` 或 `missing`。只提供显式端点或主动跳过检查时 `discovery.checked` 为 `false`，须另行核验端点并记录限制。预检复用 IAM 运行时配置校验，但不证明网关可用、撤销协议兼容或企业登录成功：

```sh
node scripts/release-delivery.mjs --public <tgz> --public-sha256 <hex> \
  --config "$config" --version <x.y.z> --output <dir> --dry-run
```

2. 打包人员确认后，用回显的摘要前缀重跑（至少 8 位）：

```sh
node scripts/release-delivery.mjs --public <tgz> --public-sha256 <hex> \
  --config "$config" --version <x.y.z> --output <dir> --confirm <digest 前 8+ 位>
```

3. 工具自动完成：制作私版、重算清单与摘要、独立核验、生成员工目录与 zip、写 `SHA256SUMS`。
4. 保留或由文件所有者按需处置 `.env`；不得自动覆盖、删除既有文件。
5. 向打包人员报告 zip 路径与 SHA-256、私版版本与摘要、员工安装方式和终端密钥预置要求。记录待核验的 IAM 登记方法、真实登录与计划续期（`refresh-committed` 后保持 `ready`）、D1 撤销、个人 Key、运行期挂载、企业网络与实际平台安装。静态预览无法核验目标机密钥记录。

## 员工侧

交付 zip 根目录含：

- `enterprise-plugin/` — 私版 `.tgz`、`private-release.json`、`bundle-manifest.json`；
- `installer/` — `init-enterprise-plugin.mjs` 与 macOS/Windows/Linux 启动器；
- `INSTALL.md` — 安装前、安装、安装后、回滚；
- `SHA256SUMS` — 整包校验和。

终端员工使用 Node.js LTS 与制品锁定的 pnpm；安装器通过目标 DSH 核对实际选用版本，不自动补装非锁定 pnpm。缺官方 DSH 时启动器安装锁定版本。安装、查验及后续 `dsh web` 都使用同一 profile 和锁定工具链。小原办公桌面应用自带运行时，首启使用独立 `heluo-desktop`，配置不与 web 共用。官方 Desktop 的 `desktop` 由原生应用独占，不是受管员工安装入口。受管替换须停止目标 Host，保留旧制品与回执，用匹配的底座与可选套件加 `--maintenance` 安装。终端管理员按 [SOP §5.1](references/sop.md#51-终端管理员预置与轮换)预置密钥后，员工进行新登录并录入个人网关 Key。

## 失败处理

| 回显 | 处理 |
|---|---|
| `CONFIRM_REQUIRED` / `CONFIRM_MISMATCH` | 重新预览并让打包人员确认；不要复用旧摘要 |
| `PUBLIC_DIGEST_MISMATCH` | 停止。重新取得公版与可信摘要，不猜测文件 |
| `PUBLIC_UNSAFE` | 公版含敏感样本或非中性补丁，拒绝继续，报告命中的类别 |
| `PUBLIC_INCOMPLETE` | 公版自身没通过制品闭包校验（例如缺平台原生 addon、夹带测试文件、`workspace:` 依赖未闭合）。重新取得正确的公版制品；不要重算摘要把缺件包当成新公版 |
| `CONFIG_*` | 按字段回显修正；未知键不写入。出现 `IAM login is incomplete` 时补 Discovery URL（或 issuer + 三个端点）；出现 `HELUO_IAM_ISSUER must not be set together with HELUO_IAM_DISCOVERY_URL` 时删除 issuer 行，只保留 Discovery URL |
| `IAM_VALIDATOR_MISMATCH` | 公版与制作工具链中的 IAM 校验模块不一致或缺失；使用配套版本并重新核对来源与摘要 |
| `DISCOVERY_*` | 打包机到 IAM 的网络不可达，或 Discovery 文档不合规：文档必须声明合法 `issuer`，`authorization_endpoint`/`token_endpoint`/`jwks_uri` 必须存在，显式配置过的端点必须与文档一致。Discovery 模式不以单独的 issuer 配置做比对，文档声明的 issuer 即运行期来源。先修网络或配置；确实只能离线制作时才用 `--skip-discovery-check`，并在报告里列为未验证项 |
| 安装后向导显示"凭据存储不可用" | 检查目标平台的 SQLite、目录权限、磁盘空间与配套 keyring；目标平台行为须实测，不以平台名称推定后端不可用 |
| `BUNDLE_SECRET_EMBED_UNSUPPORTED` | 私版只允许非秘密引用；从专用配置移除密钥输入键并重新预览，密钥由终端管理员独立预置 |
| `IAM_CLIENT_AUTH_UNVERIFIED` | 核对目标 Host 的存储目录、命名空间和预置绑定，缺失时按 SOP 预置 |
| `IAM_CLIENT_AUTH_CHANGED` / `IAM_CLIENT_AUTH_CONTEXT_INVALID` | 核对配置及密钥版本，再用新会话登录 |
| `OUTPUT_*` | 换仓库外的新目录；不要删除已有文件 |
| `VERIFY_FAILED` / `ARTIFACT_VERIFY_FAILED` | 制作或清单不一致（`ARTIFACT_VERIFY_FAILED` 是直接调用 maker 时对**已写出**制品的独立核验失败），保留现场并报告错误行，不手工改清单 |

## 按需材料

- [references/sop.md](references/sop.md) — 打包人员问答清单、确认与证据、员工安装步骤、失败恢复。
