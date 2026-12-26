---
name: heluo-forge-release-bundle
description: 通过 GitHub Actions 的 release-bundle 工作流制作或核对 Heluo Forge 企业员工包、桌面安装包和站点草稿资产。用于已批准的 tag 构建、草稿资产核对与失败运行恢复。
---
# 企业 DSH 交付包制作

## 何时使用

正式员工包及配套制品由 GitHub Actions 的 `release-bundle` 工作流统一生成。推送已批准的 `v*` tag 触发构建。重建时在已核对的 tag 上手动运行同一工作流。按[统一构建验收与恢复](#统一构建验收与恢复)核对构建与草稿。

统一构建由 `validate-release-note` 从 tag 提交提取 `CHANGELOG.md` 对应版本的正文和 SHA-256，再由 `build-employee-bundle` 作业组装员工 ZIP。插件、四个桌面作业及草稿终检使用同次运行的来源回执，回执保留 7 天。终端的插件资产只取员工包中的企业底座 `@heluo/forge-enterprise-bundle`，IAM 随底座交付；桌面扩展不单独发布。随包的桌面扩展由同一个 `build-employee-bundle` 作业各构建一次，随员工包交付，哪些随包由被构建的 tag 里仓库构建配置文件 `deploy/build.json` 的 `build.desktopExtensions` 决定，随代码评审；列表写插件在 `packages/` 下的目录名，写完整包名也认，可以限定网络的插件另有 `build.extensionZones.<插件目录名>`。研发套件当前以范围声明 `dsh-plugin-teamflow@^0.3.5`：伴随包不随员工包携带，构建也不向任何注册表取包；研发套件首次受管安装时仅离线登记待安装状态（不联网、不阻断主包），由宿主启动后通过 `PluginManager` 在后台异步解析兼容版本并完成一次受管安装，向企业 npm 源取包，详见[研发套件设计 §2.2](../../../docs/design/plugins/forge-engineering.md#22-伴随包teamflow)。仍采用精确版本声明的伴随包只有一个来源：构建被交给一个伴随包 tgz 目录时随 `engineering-plugin/companions/` 入包；没交时声明 `required` 伴随包的套件构建失败，只声明可选伴随包的套件产物不含伴随包。终端取包的企业源是发布配置里的 `common.packageSources.*`（开发测试网与办公网各一个 npm 源和一个 Python 包索引），四个键必填并要求给出 `common.networkZones`：它们与其余取值同在 `release-bundle` 环境的 Secret `HELUO_RELEASE_CONFIG` 这份文档里，按 [CI 环境变量与私有配置规范](../../../docs/engineering/env-and-private-config-conventions.md)不另存 Secret；出包时随统一配置文件入包，由员工包安装器判定网络区域后写入 `profile/.npmrc`、用户级 `~/.npmrc` 与 pip 配置（见[网络区域](../../../docs/architecture/network-zone.md)）。发布配置的全部取值都在这一个 Secret 里：`build-employee-bundle` 作业先用 `node scripts/env-contract.mjs stage` 把文档校验后写成 `0600` 文件，构建只读这个文件，工作流不逐键映射，也不读仓库变量。工作流只维护草稿 Release，正文逐字等于对应 CHANGELOG 版本正文；构建来源写入 `heluo-forge-release-manifest.json`，不进入正文。工作流没有正式发布步骤。应用内更新和当前实测版本详见[交付计划](../../../docs/plans/2026-11-19-desktop-bundle-packaging.md#40-统一构建与发布流水线贯穿-p1p4)。

同一 tag 重建时，工作流按资产名撤下上一轮的站点 ZIP 和回执。员工包与四个桌面作业成功后，`build-download-site` 将四端安装包、Windows 块映射和下载页组装为站点 ZIP，与回执一起挂回草稿。配置通道时还生成 Windows 的 `latest.yml`。状态 `download-site-eligible` 可进入内网部署核验。状态 `restricted-draft-only` 含随包交付的密钥（IAM 客户端密钥，或密钥清单里的其余密钥），站点包和同批资产按受限草稿交付。四份桌面回执的 `clientSecretEmbedded` 与 `secretEmbedded` 均取自实际进安装包的暂存员工包清单（macOS 与 Linux 的副本可能已摘掉小原插件）；Linux DEB 的回执写出前另按成品核对密钥清单与密文文件。 [内网下载站布局和部署](../../../deploy/clients/README.md#内网下载站)

## 统一构建验收与恢复

### 推送 tag 前核对

1. 确认仓库、发版授权与版本号。刷新远端 `main`，记录此次发版的完整提交 SHA。核对该提交的合并证据和 `repository checks` 在 `main` 上的成功运行，保留对应链接。签名校验针对引入变更的 PR 提交范围，远端 `main` 与发版目标相同时使用该提交的合并证据。
2. 推送或重建前，从仓库的 GitHub 环境设置核对 `release-bundle` 只允许 `v*` tag，以及实际配置的部署审批。按本次发版授权判断规则是否满足要求。手动运行须选择已核对的 tag。
3. 核对发布配置文档。环境里须有 Secret `HELUO_RELEASE_CONFIG`，只核对名字，不读取值。文档本身读不回，由管理员在仓库外的副本上运行 `node scripts/env-contract.mjs validate <文件>`，须输出 `none refused`。副本须包含本次发版要用的路径：`common.build.publicLicense` 必填。文档里不得再有 `common.build.desktopExtensions` 与 `common.build.extensionZones`：哪些桌面扩展随包由 tag 里 `deploy/build.json` 的 `build` 段决定，改它是一次代码改动，不动 Secret；文档里留着这两个键会被拒绝并指向该文件。
4. **核对正式标签红线（正式 `vX.Y.Z` tag 必检）**：逐项核对随包内置默认启用的全部功能（含内核、企业底座内置能力及 `deploy/build.json` 的 `build.desktopExtensions`），确认满足[平台化拓展指导纲领 §3 第 3 条](../../../docs/architecture/platform-extensibility-charter.md#3-核心边界原则存量平稳增量严控与插件市场优先)的**开箱即用与 UI 零困扰**红线；不达标项严禁默认启用或正式发布，发现即停止打正式 tag。
5. 确认远端 tag 是否已存在。新 tag 指向已核对的提交，按批准的版本号打附注 tag 并推送完整 refspec。已有 tag 则核对实际提交，按批准的重建流程执行。附注 tag 取远端 `^{}` 行中的提交 SHA。

```sh
git fetch origin refs/heads/main:refs/remotes/origin/main
commit="$(git rev-parse 'refs/remotes/origin/main^{commit}')"
gh run list --repo "$repo" --workflow check.yml --event push --branch main --commit "$commit" \
  --json databaseId,headSha,status,conclusion,url
gh secret list --repo "$repo" --env release-bundle --json name --jq '.[].name'
gh api "repos/$repo/environments/release-bundle" \
  --jq '{deployment_branch_policy, protection_rules: [.protection_rules[].type]}'
gh api "repos/$repo/environments/release-bundle/deployment-branch-policies" \
  --jq '.branch_policies[] | {name, type}'
git ls-remote origin "refs/tags/$tag" "refs/tags/$tag^{}"
# 仅在核对通过且获准创建新 tag 时执行
git tag -a "$tag" "$commit" -m "$tag"
git push origin "refs/tags/${tag}:refs/tags/${tag}"
git ls-remote --exit-code origin "refs/tags/$tag" "refs/tags/$tag^{}"
```

### 核对工作流

`build-employee-bundle`、插件、四个桌面、站点与终检作业都进入 `release-bundle` 环境。配置人工审批时，按运行明细核对等待部署批准的作业。

记录 `repository checks` 与 `release-bundle` 的运行 ID、次数和结论。用实际 tag 与完整提交 SHA 定位 `check.yml` 的 `push` 运行。同一 tag 手动完成全量重验时，核对对应 `workflow_dispatch` 运行。两条运行的 `headBranch` 均须为该 tag，`headSha` 均须等于远端 tag 解析后的提交，`status` 为 `completed` 且 `conclusion` 为 `success`。统一构建的 `event` 为 `push` 或该 tag 上获准的 `workflow_dispatch`。全量检查成功后，按批准记录和运行明细核对 `build-employee-bundle`、`attach-standalone-plugin-assets`、四个桌面作业、`build-download-site` 及 `verify-draft-assets`。草稿取件和内网部署按各自的交付准入执行。CI 必需检查见[工程开发与发布约定](../../../docs/engineering/development-conventions.md#6-检查与-ci)。

```sh
# 同一 tag 手动全量重验时，列表查询的 --event 使用 workflow_dispatch
gh run list --repo "$repo" --workflow check.yml --branch "$tag" --commit "$commit" \
  --event push --json databaseId,headBranch,headSha,event,status,conclusion
gh run view "$checks_run_id" --repo "$repo" --json workflowName,headBranch,headSha,event,attempt,status,conclusion,jobs
gh run view "$run_id" --repo "$repo" --json workflowName,headBranch,headSha,event,attempt,status,conclusion,jobs
```

桌面作业先下载 `employee-source-receipt` 并核验草稿与员工 ZIP，再安装构建依赖、获取锁定的运行时。若回执下载失败或出现身份、SHA-256 不匹配，停在取件步骤，按下文恢复。不要把摘要改写为从待验 ZIP 即时算出的值，也不要改用跨作业输出传递 ZIP 摘要。构建摘要或其子串可能与 GitHub Actions 的脱敏规则重合，导致输出被丢弃。

### 核对草稿与资产

草稿终检以本次 `employee-source-receipt` 的 Release ID、员工 ZIP 资产 ID 和构建 SHA-256 为准，核对 Release 绑定本次 tag、仍为草稿且 `published_at` 为空。终检从同一 tag 的 `CHANGELOG.md` 重新提取对应版本正文，要求 Release 正文规范化后的 SHA-256 完全一致；任何额外标题、构建溯源、资产表或人工文字都判为 `RELEASE_NOTES_MISMATCH`。`heluo-forge-release-manifest.json` 必须把 tag、提交、CHANGELOG 正文摘要、员工 ZIP 和插件包摘要绑定在一起，并核对员工包清单的 `source.commit`。插件 tgz 的名称和 SHA-256 取自员工包清单。桌面资产应包含 arm64 DMG、Windows x64 NSIS EXE、其 blockmap、Linux amd64 DEB 和 Linux arm64 DEB。四件安装包各配一份 `<资产文件名>.receipt.json`，按回执核对资产名、大小、SHA-256 及密钥状态（`clientSecretEmbedded` 与 `secretEmbedded`）。Windows EXE 回执另记录并绑定同一安装包的 blockmap 文件名、大小与 SHA-256。桌面回执和站点回执的 `employeeSource` 都须与本次员工包来源回执一致。站点 ZIP 与回执均须在同一草稿并经核对，含随包交付密钥的草稿也适用。终检在报告成功前按固定 Release ID 再读一次，确认草稿身份、正文摘要及每件必需资产的 ID、上传状态、大小与 SHA-256 均与已核验快照一致。遇缺件、来源不符、正文变化、校验失败或核验期间资产变化时停止取件和交付，按运行明细定位并补齐。

终检按通道或 `v<版本>/` 路径核对站点回执 `files` 中的四件安装包及 Windows 块映射，要求大小和 SHA-256 与草稿的桌面资产一致。具备取件权限后，在受控临时目录解压已核验的站点 ZIP，执行 `sha256sum -c SHA256SUMS`。用仅限验收人员访问的本地静态服务按 `/heluo-forge/` 挂载解压目录，打开下载页并逐件核对下载结果和站点回执。 [下载核对步骤](../../../deploy/clients/README.md#部署与回退步骤目标内网待验)

草稿在终检之后可能被修改。从同一运行下载元数据回执，按经过核验的 tag 提交检出代码，在有草稿读取权限的终端复跑检查。`commit` 为远端 tag 解析得到且与运行 `headSha` 一致的完整提交 SHA，确认 `build-download-site` 的实际结论为 `success` 后复跑终检。令牌只经 `GH_TOKEN` 提供给验证器。

```sh
gh run download "$run_id" --repo "$repo" --name employee-source-receipt --dir "$evidence_dir"
GH_TOKEN="$(gh auth token)" node scripts/verify-draft-release.mjs \
  --tag "$tag" --commit "$commit" --repo "$repo" \
  --source-receipt "$evidence_dir/employee-source-receipt.json" \
  --site-result success
```

草稿正文必须保持为 tag 中对应 CHANGELOG 章节的原文，不得人工追加构建信息或改写说明。确需更新说明时，只能修改 CHANGELOG、重新执行严格提取，并重跑统一构建和终检。人工修改草稿标题或任何字段前，先按固定 Release ID 保存资产快照，并核对 `id`、`tag_name`、`draft: true` 和 `published_at: null`。`tag` 与 `release_id` 分别取自本次运行与回执，`repo` 为本次仓库。获准执行修改时，请求显式携带 `tag_name` 与 `draft: true`，不得改为正式 Release。改完马上以同一 Release ID 回读，与修改前快照比较，并重新解析远端 tag 提交。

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

1. 在 Apple Silicon 测试机核对 DMG 的来源、文件名、完整 SHA-256、大小与系统版本。统一构建制品按相应回执核对 tag、提交、构建号、Release ID 和资产 ID，使用 `shasum -a 256 "$dmg"` 核对摘要。其他获准制品记录实际构建来源。使用员工安装入口挂载 DMG、将应用拖到「应用程序」，弹出磁盘映像，再从「应用程序」或 Dock 启动。
2. 单独记录 Gatekeeper 首开的提示、是否经该终端获准放行及操作结果。被终端策略拦截时记为 `BLOCKED` 并停止，保持系统全局安全设置。放行后继续验证首启。
3. 在全新测试用户或隔离的测试数据目录观察首启初始化，直至打开工作区并能浏览工作区目录。按目标环境核对企业插件实际挂载；真实 IAM 登录另行留证。只打开首启页时仅记录安装和启动已通过。若显示「安装完成，等待企业网络」，记录 `BLOCKED` 和脱敏诊断，确认测试机已连接企业网络后，在应用内重试企业配置。若显示 `FIRST_RUN_FAILED`，按安装器的原因与处理办法定位，例如证书、Discovery 地址和回退结论，保留现场和脱敏证据。用既有用户数据、预写首启标记、模拟 IAM 或 `--dir` 构建跑出的结果按各自范围记录。验收结果记录到本次任务，版本实测状态见 [CORP-DSH-PLAN-026 §4.0](../../../docs/plans/2026-11-19-desktop-bundle-packaging.md#40-统一构建与发布流水线贯穿-p1p4)。

### 核对覆盖换版与旧版清理

1. 记录旧版、目标版和验收 profile。完全退出旧 App 及其 Host，停止本次验收所属的保活任务，确认工作台端口已释放。需要重启 mock 时，确认占用对应端口的进程属于本次验收后再停止。复用网关时核对正在监听的服务与本次验收配置。
2. 覆盖前对照旧 profile 的安装回执与 `file:` 依赖，确认底座及已装研发套件有可核验的回滚归档。旧归档在 App 内时，按[安装、首启与更新](../../../docs/architecture/public-enterprise-bundle.md#43-安装首启与更新)确认原路径会保留，或在新版安装器支持 `--prepare-desktop-rollback` 时先准备归档并确认返回 `desktop-rollback-prepared`。覆盖仍会移除唯一可用的归档时停止。保留旧安装物、回执和 profile。
3. 用已核验的新制品替换。按下一节准备验收环境，由目标员工启动新版并完成初始化，在首次 IAM 登录前完成所需的凭据预置。核对工作台、已有账号、设置及用户数据，完成该轮 IAM 与模型验收后再清理可弃用的旧 App 和本次暂存。
4. 出现 `ROLLBACK_UNAVAILABLE` 时保留现场，由管理员恢复受信旧 App 或可核验的旧归档后重试。安装失败且报告回退已核验时，按原安装方式恢复旧 App，复核工作台和用户数据。回退未确认时保持目标 Host 停止并保留回执、日志和维护锁。

### 核对 IAM 登录与 AI 服务

1. 取件前核对随包 IAM 与网关配置。使用 mock 时，按[目标机验证](../../../packages/forge-core-iam/docs/local-mock-testing.md#目标机验证已打包交付包)准备 Discovery、JWKS 和回调，使用合成身份与测试凭证。企业验收使用获授权的企业账号与目标网关。由普通员工账号在默认安装目录启动应用并完成初始化。
   - Linux DEB 取件时用 `dpkg-deb --contents "$deb"` 核对成品：员工包带密钥清单时，`secrets/` 下恰有清单与它列出的密钥文件，没有清单未列的文件；旧包则是加密的 `iam-client-secret.txt` 与 `client-secret.json` 成对出现，或两者都不在。回执的 `clientSecretEmbedded` 与 `secretEmbedded` 与员工 ZIP 一致。DEB 里的密文归系统包管理，首启入库后留在原处。用默认安装目录与普通账号完成首启，记录密钥文件的属主与权限。其他平台获准内嵌密钥的制品须核对入库与源文件删除。 [Linux DEB 静态 hosts 验收](../../../packages/forge-core-iam/docs/local-mock-testing.md#linux-deb-静态-hosts-验收)
   - 机密客户端未随包携带密钥时，由管理员在首次 IAM 登录前按目标用户和 Host 的实际凭据目录执行预置。从实际 `heluo-desktop` profile 根目录使用随包 Node 的绝对路径运行预置命令，经标准输入提供密钥并核对命令成功。 [终端预置命令](references/sop.md#2-终端管理员预置与轮换)
2. 从普通员工入口完成授权回调，在工作台核对当前账号已登录。个人访问凭证在应用安全输入框录入。保存后核对目标网关返回的模型目录、选择受准入的模型，发送一条测试消息并确认收到有效回复。
3. 分别记录工作台、IAM 登录、模型目录和首条回复的结果，附 tag、构建号、平台、测试环境和脱敏错误码。未带凭证的 `/v1/models` 返回 401 记为网关可达，目录和对话另以应用实际结果判定。隔离 mock 与真实企业结果分别留证。
4. **正式标签开箱即用与 UI 零困扰终验**：按[平台化拓展指导纲领 §3 第 3 条](../../../docs/architecture/platform-extensibility-charter.md#3-核心边界原则存量平稳增量严控与插件市场优先)逐项点检正式 `vX.Y.Z` 制品的全部内置默认启用功能及工作台/设置页 UI；任一项不通过即阻断正式发布。

### 恢复失败运行

- `repository checks` 失败时先定位具体作业与原因。可恢复的运行故障使用同一运行 ID 重跑失败作业，核对重跑仍绑定原 tag 提交并记录首次失败、重跑次数和最终结论。需要修改源码时按下文发修正版本。
- 托管 runner 未获取：`release-runner-recovery` 在默认分支上只处理同仓、来源名以 `v` 开头且事件为 `push` 或 `workflow_dispatch` 的运行，核对本次运行的唯一 `cancelled` 作业（`runner_id == 0`、`steps` 为空且带 GitHub 的 runner 未获取 annotation），并确认其它失败仅是 `verify-draft-assets` 的完整性门禁。`run_attempt` 为 1 或 2 时分别等待 5/15 分钟后，用单作业重跑 API 在同一 run ID 内重跑该作业及依赖作业；重跑前复核 attempt 未变。最多自动追加到第 3 次尝试，超限、真实失败、人工取消或多作业异常均不自动重跑，按前一条人工定位。
- `build-employee-bundle` 停在 `Stage the release configuration` 时，是发布配置文档被拒绝或没有保存。`CONFIG_UNREADABLE` 表示环境里没有 Secret `HELUO_RELEASE_CONFIG`；其余错误码点出被拒绝的路径，日志里没有取值。管理员在仓库外的文档副本上改正，用 `node scripts/env-contract.mjs validate <文件>` 核对后重新保存 Secret，再重跑失败的作业。报错指向 `deploy/build.json` 时，要改的是仓库里的文件，不是 Secret：修好后再打 tag。这一步之前没有任何制品产出，草稿不受影响。`build-employee-bundle` 成功后，核对其步骤摘要 `Release configuration` 列出的路径与文档一致。
- `build-employee-bundle` 在 Post-Fetch 阶段报 `RESIDENT_CONTEXT_EXCEEDED`（退出码 `1`）时，说明随包工具、仓库静态技能或拉取的上游技能（`forge-plugin-egm` / `forge-plugin-ppt-report`）超出 `config/resident-context-budget.json` 预算或触发 KV-Cache/frontmatter 违规；严禁跳过门禁或静默剔除核心插件，须按[常驻上下文 FinOps 门禁设计](../../../docs/design/resident-context-finops-gate.md)（`CORP-DSH-DESIGN-042`）在源码或上游技能侧压降修复后，按修正版本 tag 重新构建。
- `build-employee-bundle` 已成功、同运行回执仍在 7 天保留期内且草稿仍匹配时，优先按运行 ID 重跑失败作业（`gh run rerun "$run_id" --repo "$repo" --failed`）。复用原员工 ZIP 字节、原 tag 提交、其检出声明的工具链和运行时锁，并再次完成草稿终检。部分作业补跑成功时仍按完整资产验收。获准手工补件时，只使用由原回执绑定的员工 ZIP 产生的制品和配套回执。核对草稿 ID、员工 ZIP 资产 ID 和 SHA-256 均一致，现存回执的 `employeeSource` 须指向同一份来源。Windows EXE 和 blockmap 成对核验，上传后按完整资产验收。
- 回执过期、源 ZIP 已更换或草稿状态变化时，先停止重跑并确认当前草稿及资产。只有原回执、原始字节与草稿身份能一并核验时，才能沿用同一员工包。需重新生成员工包且字节可能变化时，在同一 tag 上以更高的 `private_build` 触发完整工作流（`gh workflow run release-bundle.yml --repo "$repo" --ref "$tag" -f private_build="$next_build"`）。按 `release-bundle` 环境的实际保护规则等待或批准运行，并核对新的同运行回执。构建号只升不降。工作流或源码需修正时，为修正提交准备新的版本 tag，由负责人批准后触发。保留失败运行证据，不移动既有 tag。

配置小原AI助手时，`deploy/build.json` 的 `build.desktopExtensions` 列出 `forge-plugin-xiaoyuan`（插件在 `packages/` 下的目录名，随代码评审），并按 `node scripts/env-contract.mjs report` 的清单在 `plugin.xiaoyuan` 段写它的键：不写区域即两个网络都装，两个网络的取值都写，`dev` 与 `office` 各三个连接键，共 9 个键；只在一个网络运行时在 `deploy/build.json` 写 `build.extensionZones.forge-plugin-xiaoyuan`（`dev`、`office` 或两者），文档里区域内的每个网络三个连接键与令牌都要写，令牌在该网络的 `secrets` 里（`plugin.xiaoyuan.dev.secrets.pulsarToken`、`plugin.xiaoyuan.office.secrets.pulsarToken`），区域外的键不交付。安装器只在区域内的网络上装它。`office` 是小原的 OA 环境；整份文档的形状见入库的 JSON Schema `docs/contracts/release-config.schema.json`，在文档里写 `$schema` 指向它的一份副本，编辑器即补全键名并标出不合形状的写法；列出时这些键必须齐全，不写区域是 9 个，限定一个网络是 5 个；没有列出时这些键不交付，写了也不报错，步骤摘要按路径列出。员工包作业将连接信息写入统一配置文件的 `xiaoyuan` 段，将每个适用网络的令牌写入密钥清单。四个桌面作业均不读取配置取值。仅在同次员工包带小原插件时，按目标架构装配锁定的 Pulsar SDK。核对四份桌面回执的 `xiaoyuanConfigEmbedded` 与员工包一致。环境里原来两条 JSON 形态的 Secret 与仓库级的同名 Variable（`HELUO_XIAOYUAN_DEV_CONFIG`、`HELUO_XIAOYUAN_OA_CONFIG`）不再被读取。带小原令牌的员工包与四端桌面制品按带密钥的制品处理，保留在草稿 Release，终检核对四端制品的回执与站点状态。 [小原企业打包配置](../../../packages/forge-plugin-xiaoyuan/README.md#企业打包)

## 角色

- **打包/制版人员**核对版本、源提交与 `release-bundle` 环境的构建输入，把关正式标签的**开箱即用与 UI 零困扰红线**，按授权触发工作流并核对草稿。
- **终端管理员或获准的部署工具**在目标 Host 的凭据目录和命名空间预置、轮换 IAM 客户端密钥。
- **员工**：安装桌面应用，首次启动由应用完成企业插件安装，再登录。终端管理员负责登录前的密钥预置。
- Skill 只服务打包人员，不要求安装用户填写任何企业字段。

## 不可让步的边界

- **正式标签默认启用红线**：正式 `vX.Y.Z` 标签的内置默认启用功能须满足[平台化拓展指导纲领 §3 第 3 条](../../../docs/architecture/platform-extensibility-charter.md#3-核心边界原则存量平稳增量严控与插件市场优先)的开箱即用与 UI 零困扰标准，不达标者严禁默认启用或正式发布。
- 统一构建只从 `release-bundle` 环境的一个 Secret `HELUO_RELEASE_CONFIG` 取得配置输入，它是一份分 `common` 与 `plugin` 两部分的 JSON 文档；工作流不读仓库变量，也不逐键映射 Secret。授权的 IAM 与网关配置写进员工包的统一配置文件，交付对象可读。个人 Key、令牌、终端凭据库和 keyring 留在各自的受控环境。
- 日志和共享验收记录使用状态、字段名与脱敏后的受限错误码。配置通过工具声明的位置注入。
- 随包交付的密钥只有密文。统一构建把密钥写进员工包的 `secrets/` 清单，每个密钥一个加密文件（`0600`），IAM 客户端密钥的绑定并入清单；安装器核对清单后逐条写进本机凭据库，交付目录可写时删除源文件。Linux DEB 保留密文，系统包安装因此可以随包携带密钥。解密的密钥材料随安装器分发，取得包的人可以解出密钥：含密钥制品仅经获准且按收件人授权的渠道分发，不上无认证站点。轮换后如需继续随包分发，用新密钥重新制包。不随包交付的密钥由管理员按引用预置。 [Linux DEB 密钥边界](../../../docs/design/services/desktop-shell.md#6-权限凭据与数据)
- 下载站部署使用已核验为不随包交付任何密钥的制品。
- 官方 DSH 宿主原样使用：交付包不重签、不公证、不修改官方载荷，只安装企业插件。
- 企业地址默认只接受 HTTPS。确需内网 HTTP 时，先说明客户端密钥、令牌与个人 Key 的明文传输风险，取得打包人员明确确认后才写 `plugin.iam.allowInsecureHttp=true`。
- 桌面更新源默认也只接受 HTTPS，且与 IAM 的开关相互独立：内网 `http://` 更新源要先说明安装包明文传输且没有来源证明的风险（能改写更新站或同网段流量的人可向全员推送任意安装包），取得明确确认后才写 `common.desktop.allowInsecureHttp=true`（只有字面量 `true` 算开启）；不验签时 `common.desktop.publicKey` 留空。2026-12-02 负责人已裁决企业内网采用 `http://` 且不验签，适用范围仅为企业内网更新源。
- 运行期挂载只能在宿主「设置 → 插件」确认；工具输出 `mounted=unknown` 是正常的，不得写成挂载证据。

## 按需材料

- [终端交付与配置参考](references/sop.md#1-企业配置键与取值约束)：企业配置键的取值约束，以及终端管理员的密钥预置、轮换与旧命名包升级。员工包启动器自装与公版二次制作已退役，不提供本地回退流程。
