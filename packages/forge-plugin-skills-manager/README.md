# 技能管理

状态：可用（本地实现；验证边界见[设计索引](../../docs/design/README.md#22-实现与验证入口)）。

`@heluo/forge-plugin-skills-manager` 为 DSH 提供全局与项目技能、其他本机 Agent 技能、本地创建和导入、启停分类、回收站、Nacos 企业公共技能库（「发现技能」）、Git 技能仓库订阅与拉取（「技能仓库」），以及对话内的技能查询与带确认卡片的受控操作工具。界面支持中文、英文。

在「发现技能」按名称搜索企业技能，打开详情阅读 Markdown 说明与资源清单，选择全局或已登记项目后下载。仅展示已启用且 latest 版本在线的技能；详情和下载重新核验所选版本，资源损坏或下线时拒绝安装。在「技能仓库」中可添加支持 HTTP/HTTPS 合法域名的公开 Git 仓库地址（如 GitHub、Gitee 或企业自建 Git，支持 `owner/repo`、HTTP/HTTPS 仓库 URL 以及 `/tree/分支/子目录`、`/blob/分支/.../SKILL.md` 链接），通过本机 `git` 命令行按需稀疏拉取并扫描其中的技能；支持安全详情预览、安装到全局或已登记项目（界面默认安装后自动启用，可取消勾选保持停用）、增量更新差异审查、本地修改自动备份替换、上一版回退及单副本卸载至回收站。成功提示可直接前往对应技能页查看和启用；本地修改不会上传到企业库或远程 Git 仓库。

列表会复用 60 秒内已核对的在线状态，点「刷新」则重新向企业库核对。打开详情只读取说明和资源清单，不下载安装包，也不计入下载次数；点「下载到本地」才下载一次。

再次进入或刷新发现页时，卡片显示当前版本已下载或可更新的全局/项目范围，详情按所选位置提示并避免重复下载。同源企业技能在 Nacos 发布新版本后，支持点击「查看变更并升级」预览零依赖 `SKILL.md` 行级 Diff 与资源文件变更，本地已修改副本须勾选确认覆盖后才可执行受控升级（备份替换、失败自动回滚原版本；已启用副本默认勾选保持启用，取消勾选则升级后转为停用；已停用副本保持停用）；新技能下载/安装提供默认勾选的自动启用选项，取消勾选则保持停用；旧版缺少版本追踪字段的记录会降级提示版本未知且不盲目覆盖。移入回收站或移除后重新核验，恢复后重新显示；回收站对同名同位置且内容指纹一致的重复卸载自动合并更新删除时间，条目展示版本/来源与「本地已修改」标记，且同名副本仍在用时置灰恢复按钮并提示先卸载或移入回收站后再恢复。状态来自宿主安装记录及本地资源，不依赖浏览器历史；待确认或暂不可核验时不显示成功。不同来源及非同源同名技能仍不自动覆盖。

本包独立打包，须在同一 DSH profile 安装并选择精确匹配的[企业底座](../forge-enterprise-bundle/README.md)。底座未挂载时不出现技能管理及查询工具；Nacos 使用自己的只读账号，不要求员工先登录 IAM。目标宿主、配置字段和部署边界见[设计](../../docs/design/plugins/forge-skills-manager.md)与[Nacos 契约](../../docs/contracts/nacos-skills.md)。

上传和企业库下载的资源文件名采用 Windows、macOS、Linux 共同可用的规则：拒绝保留字符、设备名、末尾点或空格，并拒绝大小写或 Unicode 规范化后重复的路径。macOS 标准 `/tmp`、`/var`、`/etc` 系统目录别名可用，普通祖先链接及技能内部链接仍受拒绝。上传与企业 ZIP 下载不还原 POSIX 执行位；脚本请通过 `bash`、`python3` 等已安装解释器调用。源码级兼容检查不代表 macOS 实机验证。

## 目录结构

| 路径 | 职责 |
|---|---|
| `src/` | TypeScript 源码（Host 入口 `index.ts`、Web UI `client.ts`、Nacos 客户端 `nacos.ts`、查询工具 `query-tools.ts`、安装与事务管理等） |
| `lib/` | 随仓库提交的编译与内联产物（`index.js`、`client.js` 等；修改 `src/` 后须运行 `build` 同步） |
| `scripts/` | 构建（`build.mjs`）、生成物一致性检查（`check-generated.mjs`）、SDK 基线校验（`check-sdk.mjs`）与宿主验证脚本（`verify-host.mjs`） |
| `compat/` / `spec/` / `test/` | 原生宿主兼容用例、规范级场景用例与包内单元测试 |
| `cordis.patch.yml` / `docs/packaging.md` | 随包补丁层与预配置制包安装说明 |
| `docs/DETAIL.zh.md` / `docs/DETAIL.md` | 插件管理中展示的简短介绍（中、英），由 `locale/*.json` 的 `meta.detail` 指向；本 README 是开发手册，不在插件管理中展示 |

## 功能与来源权限

| 来源 | 管理边界 |
|---|---|
| 全局 DSH、全局公共 Agent | 可创建、导入、启停、分类及移入回收站，写入前仍须通过根目录和权限校验 |
| 已登记项目的 DSH 技能 | 在有效工作区内管理；不接受页面指定的任意项目目录。「项目技能」页签默认选中当前会话所在的工作区，手动改选仅在本次面板和当前会话内有效，重开面板时重新跟随当前会话 |
| Codex、Claude Code 等其他 Agent | 发现和读取源文件；本插件策略启停不修改对方源文件，也不控制对方 Agent 的调用 |
| 自定义来源 | 仅受支持且通过配置、安全校验的可写根允许修改，不能将任意只读来源变成可写 |
| Nacos 企业公共库 | 只读发现、详情与完整资源下载；目标仅全局 DSH 或已登记项目，界面下载后默认自动启用（可取消勾选保持停用） |
| 技能仓库（HTTP/HTTPS 域名 Git） | 订阅与按需稀疏拉取、安全详情预览、安装到全局 DSH 或已登记项目（界面默认安装后自动启用，可取消勾选）、更新差异审查、备份回退与单副本卸载至回收站；校验合法域名格式，依赖本机 `git` CLI，不包含私有凭据托管或公网目录 |

源目录不存在、来源被禁用或环境变量指向另一个用户目录时，不会显示预期技能。检查「来源」设置和启动 DSH 时的环境；仅设置 `DSH_HOME` 不会改变 Codex、Claude 等默认从用户主目录发现的位置。

## 对话内技能查询与确认操作

插件向宿主注册两组隔离的 Agent 工具：只读查询工具（`skills_search`、`skills_detail`）与受控写操作工具（`skills_install`、`skills_toggle`、`skills_uninstall`、`skills_update`）。用户在 DSH 对话里用自然语言提问或发出安装、启停、更新、卸载指令时，由模型调用相应工具：

| 工具 | 作用与安全边界 |
|---|---|
| `skills_search` | 只读：按关键词检索本机各来源、Nacos 企业公共库与已订阅 Git 技能仓库的本地扫描缓存（不隐式联网） |
| `skills_detail` | 只读：读取本地来源、企业公共库或已订阅 Git 仓库技能的简介、正文、资源清单与可调用性 |
| `skills_install` | 受控写：从企业公共库或已订阅 Git 仓库下载安装到全局 DSH 或已登记项目；强制弹出三选一确认卡片（「安装并启用」/「仅安装（保持停用）」/「取消」） |
| `skills_toggle` | 受控写：启用或停用本地可管理技能；强制弹出确认卡片 |
| `skills_uninstall` | 受控写：卸载可写来源技能至回收站（可恢复，不永久删除）；拒绝只读外部 Agent 源文件，强制弹出确认卡片 |
| `skills_update` | 受控写：对已追踪的企业公共库技能（确认卡片明示当前/目标版本，提供独立「查看版本差异」按钮在对话内展开/收起 `SKILL.md` Diff 比对，选项区默认推荐「升级并保持启用（推荐）」并保留「升级并安全停用」）或 Git 仓库技能副本生成差异预览，强制确认后执行备份替换升级（失败自动回滚）、更新或 Git 回退上一版 |

所有写操作工具强制经由宿主原生 `userQuestions` 确认卡片取得用户明确单选批准后才会落盘；用户取消、超时（120 秒）、确认通道不可用或子代理无主会话可代问时一律拒绝执行且零落盘。对话内不注册永久删除或任意技能文件创建工具，不放宽 `forge-policy` 的宿主目录保护。

关键词对名称、简介、分类和备注做不分大小写的匹配，空格分隔的多个词须全部命中，不做语义检索。空关键词列出全部，由模型按简介判断。企业库由服务端按名称搜索，每页 20 条。项目技能按发起调用的会话工作目录解析。插件依赖宿主的 `tools` 服务，缺少时整包不激活。

工具描述、参数说明和每次成功查询随结果返回的指引，提到界面位置时一律使用界面实际显示的名称：页面「技能管理」(Skills Manager)，页签「全局技能」「项目技能」「发现技能」「技能仓库」「回收站」。名称集中定义在 `src/ui-labels.ts`，与界面词条逐字一致；模型按对话语言原样转述这些名称，不自行翻译或改写页签名。界面上的下载与安装提示同样只使用这些页签名。

这一轮查到或操作过技能、或部分来源查询失败时，回答下方会出现一张「技能管理」入口卡片；未命中或未调用的一轮不显示。查到或操作过的技能各是一枚可点的胶囊（名称加来源），最多列五个并标出其余数量；右上角的「打开技能管理」只打开面板，不带任何查询条件。点某个技能时：

- 企业库技能：跳到「发现技能」页签，并自动按该名称搜索一次。
- 技能仓库技能：跳到「技能仓库」页签。
- 已卸载技能：跳到「回收站」页签。
- 本地技能：跳到全局或项目列表，列表保持完整、不做筛选；页面展开它所在的来源和分类，滚动到该技能并高亮一下。

思考过程里的工具行显示查询或操作结果摘要，不放按钮。入口位置设为「仅设置」时没有可打开的面板，卡片只显示文字指引。

默认回归覆盖查询匹配、确认卡片三选一/二选一与 fail-closed 拒写、工作区登记校验、项目页签的默认工作区选择与跟随、本地修改备份回退、回收恢复以及对话行渲染和页面定位；实际模型对话中的触发、宿主确认卡片真实交互与浏览器显示效果需在目标环境人工验收。

## 版本与后续验收

当前插件制品版本为 `0.1.0`，处于预览阶段；版本号未带预发布后缀不表示生产准入。`package.json` 中的 `engines.dsh`（当前声明 `>=0.2.2-rc.5`）是声明下限，SDK 与严格兼容验收的精确版本以仓库 `.dsh-version` 为准，不表示范围内每个宿主均已验证。设计文档版本独立于插件制品版本，不表示生产准入。

同版本重打包须记录源提交及是否含未提交修改，并用制品 SHA-256、`bundle-manifest.json` 和 `SHA256SUMS` 区分；只比较文件名或 `0.1.0` 不足以确认内容。最新测试、安装和宿主版本证据统一见[设计索引 §2.2](../../docs/design/README.md#22-实现与验证入口)。

后续按[设计 §6](../../docs/design/plugins/forge-skills-manager.md#6-实施与验收)收口预览回归、精确宿主基线兼容、企业只读权限与目标平台验收。Nacos 配置随员工包的发布配置 `plugin.skills-manager` 交付；个人 IAM 换票未实现；当前未承诺正式版发布日期或新增产品范围。

## 配置

### Nacos 配置

企业交付在发布配置文档的 `plugin.skills-manager`（`dev` 与 `office` 双网）配置 Nacos 服务根、命名空间及专用只读账号密码，服务根路径须以 `/nacos` 结尾（如 `http://nacos.corp.example:8848/nacos`）：非密钥字段写进员工包统一配置文件 `config.skillsManager` 并由底座公布，账号密码随 `secrets/` 清单加密交付并按引用 `skills_manager_<zone>_username`、`skills_manager_<zone>_password` 写入凭据库；插件运行期依据底座公布的 `network.zone` 选用对应网络并在请求时解析凭据（`zone === null` 时 Nacos 视为未配置）。当 `deploy/build.json` 列出 `forge-plugin-skills-manager` 且适用网络键全部留空时，发现页显示未配置，本地技能管理仍可用。源码中性包供开发使用，Nacos 接受 HTTP 和 HTTPS。

配置字段及错误语义见[Nacos 契约 §1](../../docs/contracts/nacos-skills.md#1-连接)，制包安装步骤见[安装说明](docs/packaging.md)。

### 开发 profile 配置

中性开发包联调时，在隔离 profile 的现有 `cordis.patch.yml` 合并以下内容，并通过启动进程环境提供凭据，不提交仓库：

```yaml
- id: heluo-skills-manager
  config:
    nacos:
      serverUrl: http://nacos.corp.example/nacos
      namespaceId: public
      usernameEnv: FORGE_NACOS_USERNAME
      passwordEnv: FORGE_NACOS_PASSWORD
    git:
      enabled: true
      timeoutMs: 120000
      probeTimeoutMs: 30000
      maxRepositoryBytes: 268435456
      maxTransientBytes: 536870912
```

`config.git` 为可选项，不维护主机白名单，允许任意合法 DNS 域名的 HTTP/HTTPS 仓库地址（拒绝 IP、`localhost`、本地路径、SSH 及嵌入凭据），默认仓库体积上限 256 MiB、临时下载配额 512 MiB、拉取超时 120 秒、探测超时 30 秒。内网隔离环境可将 `git.enabled` 设为 `false` 关闭 Git 仓库拉取；配置非法时插件按 fail closed 原则拒绝仓库操作，不影响本地技能与企业 Nacos 技能管理。

修改上述字段后重启同一 profile 的 DSH，无需重新制包。Nacos 使用专用只读账号，不使用个人 IAM 权限。旧明文开发字段仍可用于开发覆盖，但会进入配置诊断，勿用于员工交付。已退役的 `credentialsRef: bundled` 不再支持，传入会返回 `error.nacos.config`；凭据缺失或无效时拒绝远端访问，不回落环境变量。

### profile 配置生效

DSH「打开配置文件」显示 profile 补丁；插件不提供 Nacos 配置表单，不向浏览器返回账号密码。更新连接配置后重启对应 DSH profile。

缺少凭据时拒绝企业库访问且不复用缓存令牌，本地管理仍可用；Nacos 服务端必须限制账号只读。真实权限及目标平台验收分别记录。

本地操作响应丢失时显示待确认，通过「核对操作结果」读取 Host 回执，确认前不重复提交。插件卸载停止排队任务与远端读取，保留技能和管理数据。插件以 `heluo-skills-manager` 行挂载，每个 profile 只挂载一次。

## 构建与打包

从仓库根执行，Node 使用 `.node-version`，pnpm 使用根 `package.json` 的 `packageManager`。本包保留 TypeScript/esbuild 构建，`lib/` 是提交的生成物；修改 `src/` 后必须重建并核对差异：

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm --filter @heluo/forge-plugin-skills-manager build
pnpm --filter @heluo/forge-plugin-skills-manager verify
pnpm check:docs
pnpm check:version
```

`build` 只生成 `lib/`，不生成安装包。yauzl、react-markdown 与 remark-gfm 在构建期内联，浏览器只交付一个 `client.js` bundle，React 由宿主提供；终端不安装开发依赖、不再次编译 TypeScript 或这些库。

中性开发制品使用本包作为入口；企业交付通过统一构建随员工包分发：

```sh
node scripts/build-enterprise-bundle.mjs --entry @heluo/forge-plugin-skills-manager <new-output-dir>
node scripts/verify-enterprise-bundle.mjs <tarball.tgz> --manifest <new-output-dir>/bundle-manifest.json --json
```

输出目录位于仓库外，包含中性 TGZ、manifest 和 SHA-256。安装与配置接入见[打包说明](docs/packaging.md)；完全隔离的持续试用见[本地人工调试](#本地人工调试)。

完整工程检查使用 `pnpm check`，职责见[贡献指南](../../CONTRIBUTING.md#7-检查命令)，结果及环境限制见[模块验证记录](../../docs/design/verification/forge-skills-manager.md)。

## 自动化验证

默认回归保留 Cordis 装卸和 SkillRegistry 候选选择测试。原生文件系统 provider、scope 合并与实际技能调用，以及对话查询工具在宿主真实工具注册服务中的装配，使用指定已安装宿主独立验证，不随默认测试安装完整调用链：

```sh
pnpm --filter @heluo/forge-plugin-skills-manager test:compat <installed-dsh-dir>
```

参数是已安装 `@deepseek-ai/dsh` 的包目录，须包含该包的 `package.json`；入口核对宿主及所需 DSH SDK 与根 `.dsh-version` 精确一致。未指定路径、依赖缺失或版本不符直接失败，不自动安装、不回落开发依赖、不跳过用例。发布、升级宿主基线以及修改技能发现、优先级或启停逻辑时必须运行，并单独记录兼容结果。该命令仅在临时目录验证原生技能调用，不启动用户 profile。

隔离宿主验收使用已安装 DSH 的 CLI 入口和本轮制品：

```sh
node packages/forge-plugin-skills-manager/scripts/verify-host.mjs <dsh-or-cli.js> <skills-manager.tgz> <matching-neutral-base.tgz>
```

该命令把两个匹配制品离线装入全新临时 profile，启动仅绑定环回地址的真实 web 宿主，核对认证路由、并发管理、下载中断回执、重启恢复、同进程禁用/重载及卸载保留数据。Nacos 为合成 HTTP 服务，不读取用户默认配置；证据写入命令返回的临时目录。浏览器交互、企业权限及目标平台另行验收。命令结束后停止测试宿主和合成 Nacos，不是持续运行的人工调试服务器。

## 本地人工调试

以下流程使用已安装的 DSH CLI、已核验的 `.tgz` 和新测试 profile。先确认 `node`、`npm`、`dsh` 可在当前终端调用并记录 `dsh --version`；CLI 版本与 `.dsh-version` 不一致时，仅记录实际版本的本机试用，不能据此宣称严格兼容通过。未配置 Nacos 时也可验证本地技能管理；

### 1. 准备隔离目录

在新终端中选用一段脚本；环境变量只对该终端及其子进程生效。脚本隔离文件来源，清除继承的 Agent 路径覆盖，不修改 PowerShell 的只读 `$HOME` 变量。它不提供同账户进程隔离，也不自动清除其他插件继承的企业认证环境。

PowerShell：

```powershell
$debugRoot = Join-Path ([IO.Path]::GetTempPath()) ('forge-skills-debug-' + [guid]::NewGuid())
Get-ChildItem Env:DSH_*_HOME | ForEach-Object { Remove-Item -LiteralPath ('Env:' + $_.Name) }
$env:HOME = Join-Path $debugRoot 'user'
$env:USERPROFILE = $env:HOME
$env:APPDATA = Join-Path $env:HOME 'AppData/Roaming'
$env:LOCALAPPDATA = Join-Path $env:HOME 'AppData/Local'
$env:DSH_HOME = Join-Path $debugRoot 'dsh'
$env:DSH_AGENTS_HOME = Join-Path $debugRoot 'agents'
New-Item -ItemType Directory -Force -Path $env:HOME, $env:APPDATA, $env:LOCALAPPDATA, (Join-Path $debugRoot 'workspace') | Out-Null
Set-Location (Join-Path $debugRoot 'workspace')
```

macOS/Linux（Bash；步骤供目标平台验收使用，本轮未实机验证）：

```bash
debug_root="$(mktemp -d "${TMPDIR:-/tmp}/forge-skills-debug.XXXXXX")"
for agent_variable in ${!DSH_@}; do
  case "$agent_variable" in DSH_*_HOME) unset "$agent_variable" ;; esac
done
export HOME="$debug_root/user" USERPROFILE="$debug_root/user"
export APPDATA="$HOME/AppData/Roaming" LOCALAPPDATA="$HOME/AppData/Local"
export DSH_HOME="$debug_root/dsh" DSH_AGENTS_HOME="$debug_root/agents"
mkdir -p "$HOME" "$APPDATA" "$LOCALAPPDATA" "$debug_root/workspace"
cd "$debug_root/workspace"
```

默认只在隔离用户目录内放置合成技能，例如 `.codex/skills/demo-skill/SKILL.md`、`.claude/skills/demo-skill/SKILL.md`。文件须有合法的 `name`、`description` frontmatter 和正文。测试项目技能前，在宿主登记该测试 workspace。若要检查真实本机 Agent 技能，可有意保留真实用户主目录和相应 Agent 环境覆盖、只隔离 `DSH_HOME`；这会读取真实技能，公共 Agent 可写来源也可能落到真实目录，不能再视为隔离数据验收。

合成 `SKILL.md` 的最小内容：

```markdown
---
name: demo-skill
description: 本地隔离来源识别测试
---
仅用于检查技能来源识别，不访问外部系统。
```

### 2. 安装并登记一个 bundle

在上述终端初始化全新 web profile，再安装版本配对的两个制品（须用已核验的本地文件）：

```sh
dsh --profile skills-debug --from-default-profile web --dump-config
dsh plugin --profile skills-debug add <absolute-base.tgz> <absolute-skills-manager.tgz> --offline --ignore-scripts
```

保留 profile 的其他配置，核对 `dsh.profile.bundles` 中 `@heluo/forge-enterprise-bundle`、`@heluo/forge-plugin-skills-manager` 各选一次。安装依赖、选择 bundle 和实际挂载分别验证。

### 3. 配置与启动

预配置交付包已在制包时写入 Nacos 地址、命名空间和专用只读凭据，安装后直接使用包内配置，不在 profile 中新增 Nacos 覆盖项。已有 profile 若存在旧覆盖项，先备份并移除过时的 `heluo-skills-manager.config.nacos`，避免遮盖包内值；保留其他插件配置。

中性开发包不含部署值；需要连接 Nacos 时，在该 profile 的 `cordis.patch.yml` 合并本文「开发 profile 配置」中的 `heluo-skills-manager` 行。只有本机 Nacos 演示才将 `serverUrl` 改为 `http://127.0.0.1:8848/nacos`。未配置 Nacos 时，本地管理仍可使用，发现页显示未配置。

已有 profile 不可整份覆盖；最终有效装配中 `heluo-skills-manager` 只挂载一次。保留同一 Host 的底座组件与 IAM 配置。预配置包的连接更新通过新版本重新制包、安装并重启；中性开发包的临时覆盖修改后重启对应 profile。

从测试 workspace 运行：

```sh
dsh --profile skills-debug --dump-config
dsh --profile skills-debug --host 127.0.0.1 --port 0 --no-open
```

先核对 dump 中本插件恰好挂载一次，再使用终端返回的本机地址及启动认证信息进入浏览器。端口自动分配，不固定抄用历史地址；带认证令牌的链接、Cookie 和配置秘密不复制到文档或问题报告。关闭测试宿主使用所在终端的 Ctrl+C。

### 4. 验收与修改后更新

| 场景 | 预期 |
|---|---|
| 来源识别 | 合成 Codex/Claude 技能可见且源文件只读；缺失来源明确检查目录和来源开关 |
| 本地管理 | 全局及已登记项目创建/导入、显式启停、分类、回收及恢复正常，重启后状态保留 |
| 企业库下载 | 完整资源下载后界面默认自动启用（取消勾选则保持停用，可显式启用）；再次进入或刷新发现页显示对应全局/项目的已下载状态 |
| 技能仓库拉取 | 在「技能仓库」添加公开 GitHub / Gitee 仓库后扫描并查看安全详情；安装到全局或已登记项目，界面默认安装后自动启用（可取消勾选）；远端更新后可通过「审查更新」查看文件差异并完成备份替换或回退，单副本卸载进入回收站且恢复后保留来源 |
| 冲突和待确认 | 不覆盖已有同名技能；响应不确定时只核对结果，不重复下载，不显示虚假成功 |
| 数据保留 | 移除插件挂载后技能与管理数据仍在；卸载步骤可使用自动化隔离验收，勿拿真实技能试删 |
| 对话内查询与操作 | 问「有哪些技能」「有没有做某事的技能」时，模型调用 `skills_search`/`skills_detail`（含本地、企业库与已订阅 Git 仓库）；发出「安装/启用/停用/更新/卸载某技能」指令时，模型调用对应受控写工具并弹出宿主确认卡片，用户明确选择批准后方可执行（安装支持三选一启停，卸载仅进回收站，拒绝/超时零落盘） |

插件没有仓库源码热更新或独立开发服务器。修改后按「构建与打包」重新生成 `lib/`，打到新输出目录并核验摘要；停止这个测试 DSH，在同一测试 profile 安装新的 `.tgz`，保留 bundle 登记及配置，再启动并刷新浏览器。仅重编译仓库不会更新已安装的 `node_modules`；同为 `0.1.0` 时也要核对实际安装文件或制品摘要，避免误测旧包。

只发布清单声明的生成物和资源。yauzl、react-markdown 与 remark-gfm 在构建期内联，React 复用宿主。构建仅生成运行代码；生成物检查先通过包内 `scripts/check-sdk.mjs` 核对本包开发 SDK 与根 `.dsh-version` 一致，再比对生成物与源码。终端不安装开发依赖、不编译。合成离线用例不连接企业 Nacos，也不代替真实宿主、企业联调或国产平台验证。用户页面写入与对话内受控写工具共用同一串行写入队列与状态机；对话内仅注册上述经过强确认卡片的受控操作工具，不注册 `create_skill`、永久删除或任意路径写工具，不放宽企业策略的宿主目录保护。同账户进程和同权 Host 插件仍能绕过进程内检查，本包不提供进程隔离。
