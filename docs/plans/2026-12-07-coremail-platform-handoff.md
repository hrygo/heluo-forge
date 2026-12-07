# Coremail 全平台制包与接手交接

## 文档信息

| 项 | 内容 |
| --- | --- |
| 文档编号 | CORP-DSH-PLAN-041 |
| 文档名称 | Coremail 全平台制包与接手交接 |
| 版本 | V0.1.0 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 负责 | Heluo Forge 交付维护者（拟接手角色） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-07 |
| 门禁 | 接收人可凭自身权限回读首包并复跑制包。每个目标以已验签运行时、成品实测及再分发记录为放行依据 |

> 编制依据为 2026-12-07 回读的 GitHub Release、Actions、Forge 工单和受控交接回执。
>
> 关联文档按用途引用。范围以[需求基线 §2](../requirements/requirements-baseline.md#2-范围边界唯一真源)为准，行为和验收细节见[试装提交的模块设计](https://github.com/hrygo/heluo-forge/blob/a7561a37a3675056c542f010f7ef0cf99a4c5eb4/docs/design/coremail-bundled-activation.md)与[实施计划](https://github.com/hrygo/heluo-forge/blob/a7561a37a3675056c542f010f7ef0cf99a4c5eb4/docs/plans/2026-12-01-coremail-bundled-activation.md)。桌面包装、首启和更新使用[桌面成套打包计划](2026-11-19-desktop-bundle-packaging.md)及[交付 SOP](../../.agents/skills/heluo-forge-release-bundle/SKILL.md)。

## 1. 接手起点

- **已经交付**。试装草稿 `v0.1.38-test.2`（Release ID `470763729`）包含 Linux ARM64 员工 ZIP 和 FFmpeg 源码附件。员工 ZIP 绑定 Forge `a7561a37a3675056c542f010f7ef0cf99a4c5eb4`、Coremail `v1.24.4`（上游 Release ID `470730466`）及 `development` 通道。2026-12-07 回读时该上游版本仍为最新正式版。常规新批次重新选版。
- **已经实测**。同一个 Linux ARM64 员工 ZIP 由隔离环境的普通用户安装。可达时匿名探测通过，断网时保持预装停用，两边的 Forge 工作台均可用。使用合成邮箱完成首次连接，`web` 和 `heluo-desktop` 两个 DSH profile 经成品内的 `dsh-mail` 共享同一库和服务进程。首端撤回后旧访问返回 `403`，另一端继续可用。最后一端撤回后核对退出回执、实际进程消失和安装保留。此项覆盖 DSH profile，独立 Electron 桌面安装包与真实邮箱仍需实测。受控联合验收见 Coremail #84 评论 `7448277465`。
- **桌面作业与整次运行**。私有 Actions 运行 `47585335650` 的 `employee` 成功，`desktop` 因 GitHub Actions 账单限制在分配 runner 前失败，整次运行的结论为失败。草稿只有上述两件附件。受控验收目录可以靠 Release、运行 ID 和回执重新定位，接手无需原试装机的数据目录。
- **代码待合入主线**。[Forge #565](https://github.com/hrygo/heluo-forge/issues/565)是功能跟踪入口。[PR #568](https://github.com/hrygo/heluo-forge/pull/568)仍打开，head 为 `859498b266e0f639cb2464f7a31a5ed1f7efeaca`，五项必需检查通过的是该 head。[首装修复 `a7561a37`](https://github.com/hrygo/heluo-forge/commit/a7561a37a3675056c542f010f7ef0cf99a4c5eb4)是其后独立提交，解决同一企业包被重复装载导致的首装和路由冲突。接手时把该修复纳入获准候选，再对齐当时的主线并复验。旧分支的 `CORP-DSH-PLAN-037` 已与主线 IAM 呈现方案重号，重放时为旧 Coremail 计划重新分配未占用编号并检查引用。

## 2. FFmpeg 随包的原因和处理方式

员工包要让 Coremail 在安装现场无需下载浏览器即可准备好运行环境。Coremail 的离线浏览器由 Playwright 管理，其中包含 Chromium、Chromium Headless Shell 和该平台随附的 FFmpeg。Playwright 使用 FFmpeg 做视频编码。**额外的 ZIP 是已随员工包分发的 FFmpeg 二进制所对应的源码**。源码作为附件提供。草稿说明按平台列出员工安装包，另列第三方源码。员工安装说明写明该平台的安装入口。 [Playwright 运行时注册表](https://github.com/microsoft/playwright/blob/main/packages/playwright-core/src/server/registry/index.ts) · [FFmpeg 源码分发说明](https://ffmpeg.org/legal.html)

后续把这项工作并入 Coremail 的逐目标再分发记录。签发方交二进制、对应源码或获准的取得方式、适用许可与声明、编译配置及补丁的对应关系，交付人员按成品实际包含的内容复核。不同目标可以共用同一份源码资产，但须逐项核对源码、补丁和构建记录能覆盖各自实际分发的二进制。当前草稿的源码附件对应 `linux-arm64` 的 Playwright FFmpeg 构建。任何调整随包组件的决定由 Coremail 上游形成正式的目标运行时与新签名，然后从冷机复验离线浏览器、首次连接及更新兼容性。

正式分发还要核对 Chromium、Electron、Node、DSH 等实际随包依赖。FFmpeg 源码附件覆盖本批该组件的源码取件，整体许可文本、版权声明、源码提供方式和分发结论由现有桌面发布计划列明并留证。 [桌面打包计划](2026-11-19-desktop-bundle-packaging.md)

## 3. 全平台矩阵

每个平台先完成同目标员工 ZIP，随后才做使用该 ZIP 的桌面安装包。桌面与 Web 的验收分别记录，受测原生终端以企业实际支持的系统和硬件为准。

| 私有工作流 `target` | 交付给员工 | 当前进度与下一项 |
| --- | --- | --- |
| `macos-arm64` | Apple Silicon 员工 ZIP、DMG | 私有工作流已有入口。分支曾以隔离试装签名在本机构建员工 ZIP，本批仍需交付级签名运行时及实际员工 ZIP、DMG。用 Apple Silicon 普通用户核对离线准备、Gatekeeper 首开、正常本机授权、再启动和整套启停。按既有项目范围处理未签名安装策略。 |
| `windows-x64` | 员工 ZIP、NSIS EXE 与对应 blockmap、桌面目录 ZIP | 现有通用 Forge 工作流有实物构建证据，本批需完整 Coremail Windows x64 运行时及同源成品。原生验证目标 Windows 版本、锁定的 Playwright/DSH、路径与启动器、SmartScreen、首次连接及覆盖换版。若需面向 Windows 10，按锁定依赖与目标机证据确认。 |
| `linux-x64` | 员工 ZIP、`amd64` DEB | 已有历史通用 Forge DEB 实装证据。本批需 Linux x64 签名运行时、浏览器原生依赖和目标机验收。若企业部署包括银河麒麟 x86_64，在实际版本和终端策略下单独验收。 |
| `linux-arm64` | 员工 ZIP、`arm64` DEB | 本批员工 ZIP 试装已通过。用独立 UAT 主机复验，补齐同一员工 ZIP 派生的 DEB、银河麒麟 aarch64 实机与企业联调。Ubuntu 或 Debian 证据按实际发行版归档。 |
| `windows-arm64-employee-web` | 原生 ARM64 员工 ZIP，经 DSH Web 启动 | 现有工作流显式跳过该目标的 Desktop。上游 Windows 启动器事项 #119 和草稿 PR #130 截至核验时仍开启。先在正式 Release 中核对修复和目标运行时，再在 Windows ARM64 核对原生 Node、浏览器、DSH、包装器和首次连接。 |

桌面范围沿用现有四个构建目标。Windows ARM64 Desktop、macOS Intel 或新增系统版本由负责人确认是否纳入后，再补对应宿主、运行时和制品验收。Playwright 的常规支持列表用于识别验证风险，具体依赖以锁定版本和企业目标机实测为准。企业 Windows 与银河麒麟是既有推广准入项。 [桌面矩阵](2026-11-19-desktop-bundle-packaging.md) · [Playwright 系统要求](https://playwright.dev/docs/intro#system-requirements)

## 4. 交接与执行顺序

| 顺序 | 接手角色 | 要做的事 | 交给下一位的结果 |
| --- | --- | --- | --- |
| 1. 接收权限和基线 | 原交付维护者、接手发布维护者 | 在受控渠道交接私有制包仓、`forge-delivery`、取件位置、发布权限、签发联系人和目标设备。接手人用自己的获准身份回读首包草稿、Actions 作业和 #84 回执。验证新凭据后按组织约定轮换原凭据。 | 接手人可独立读原件及回执，有可用的隔离 runner 和草稿写入角色。配置实值留在受控入口。 |
| 2. 准备统一 Forge 候选 | Forge 集成维护者 | 对齐最新主线，保留首装修复，处理计划编号冲突和仍适用于新差异的评审内容。用同一新 SHA 核对 `pnpm check`、提交验签和托管必需检查，核对将被触发的外部评审规则，按现有规则提交并登记需获准的远端操作。 | 唯一候选提交、对应检查结果、已批准的本批目标和 Forge SHA。 |
| 3. 选版、签发和独立验签 | Coremail 上游、企业交付配置维护者、Forge 发布维护者 | 新批在受控仓取最新正式 Release，按固定 Release ID 和标签提交复验原件。Coremail 按目标交完整运行时、同版 `dsh-mail`、受管接口、浏览器、原生验收和再分发记录。企业交付签发 profile 与收件人策略。Forge 依据独立公钥与可信元数据验签并锁批。 | 共同 Forge 提交、批次及上游发布身份，各目标证据和待构建目标清单。正式批新增需核准的锁摘要。 |
| 4. 员工包及桌面制包 | Forge 发布维护者 | 私有工作流逐目标产出员工 ZIP。桌面作业取得同次运行、同目标、同一资产 ID 的 ZIP，按回执复验后生成桌面成品。补齐对应的再分发附件。 | 逐平台成品、构建运行 ID 和次数、资产 ID、大小、SHA-256、来源与安装证据。 |
| 5. 实机及企业联调 | 终端验收人员、企业 IAM 与 Coremail 配合人员 | 按 §6 在原生目标机实测已经构建的字节。独立记录隔离合成场景、真实企业网络及获准员工账号。故障按 §7 归属处置。 | 每个目标一份签收结果。仍缺设备、权限或上游材料的目标记受阻。 |
| 6. 草稿交付和后续发布 | Forge 发布维护者、项目负责人 | 按固定 Release ID 复核草稿状态，逐目标核对员工 ZIP、桌面成品和附件的来源、摘要及访问范围。记录试装对象和回退件。正式发布、下载站与更新通道启用按对应授权和准入结果执行。 | 接收人能取件、安装、定位故障和回退。结果回到 Forge #565、Coremail #84 和目标机验证记录。 |

第 1 步完成后，可以并行推进第 2 步的 Forge 候选和第 3 步的上游材料摸底。只有两边对同一批次签收后才进入第 4 步。建议用 **macOS ARM64 员工 ZIP → 同源 DMG** 验证首个新增目标，再扩展 Windows x64 与 Linux 双架构桌面成品。Windows x64 和银河麒麟的设备、网络及上游材料可同时准备。Windows ARM64 Web 按自己的原生支持和上游修复进度签收。

## 5. 制包人员操作卡

### 5.1 接收输入

在私有制包仓打开 `Settings → Environments → forge-delivery`，复核环境规则与实际授权。试装使用管理方控制的独立 Linux VM 或 runner，员工作业要求 `self-hosted`、`Linux`、`forge-release` 标签。隔离 VM 避免共享宿主用户目录和凭据库。上游签发端保管私钥，制包与终端通过各自的受控信任渠道取得并核验公钥。

| 输入 | 位置及用途 |
| --- | --- |
| `HELUO_COREMAIL_REPOSITORY_URL`、`HELUO_COREMAIL_PROBE_URL` | `forge-delivery` 的 Actions Variables。工具在进程内按键取值，分别比对受信仓库 ID 和已签企业 profile。 |
| `HELUO_COREMAIL_APPROVED_FORGE_COMMIT`、`HELUO_PUBLIC_LICENSE` | 同一 Environment 的 Variables。前者批准本批 `private-test` 检出，后者供现有制包器生成员工包许可材料。 |
| `HELUO_COREMAIL_ACTIONS_READ_TOKEN` | Environment Secret。交付仓环境采用 `Environments: read`。读取上游 Release 原件的凭据独立提供给相应步骤；当前制包将 `GH_TOKEN` 传给选择与取件工具，接手时验证实际权限。草稿写入由获准发布身份完成。 |
| `HELUO_COREMAIL_BUILD_INPUT`、`HELUO_EMPLOYEE_CONFIG_FILE` | Environment Secrets 提供 runner 受控文件的路径。前者配置 `repositoryId`、`targets`、批次存储、独立验签器、信任目录、各目标闭包和已签 profile/策略。后者是员工制包配置。实际值、路径、签发材料及账号留在受控入口。 |

从获准制品库接收 `candidate.json`、`stage.json`、`release-lock.json`、原件、各目标签发材料、签验回执和试装证据。迁移 runner 时保留原件与回执的相对布局，重新绑定本机受控配置与权限，再按锁复验。

每个目标的闭包至少交同一正式版本的应用、CLI、WebUI、服务运行时与依赖、受管入口或同版伴随件、同版 `dsh-mail`、浏览器缓存、带目标的原生回执和许可记录。先独立核对上游发布索引、闭包签名、企业签名及其信任锚，再核对 Forge 制品锁。若目标集合扩充导致锁内容变化，按新批次立锁并重新核准。更换浏览器或同版文件也按实际字节变更处理。

### 5.2 触发和取件

现行试装入口是私有仓的 `forge-employee-package.yml`。先核对其工作流版本与由本批 Forge 提交提供的[模板](https://github.com/hrygo/heluo-forge/blob/a7561a37a3675056c542f010f7ef0cf99a4c5eb4/deploy/clients/coremail-employee.workflow.yml)有何差异。环境、源码及目标签收后，由获准人员从 Actions 界面或以下入口触发一条目标作业。尖括号内容由受控输入提供。

```sh
gh workflow run forge-employee-package.yml --repo "$DELIVERY_REPO" --ref "$DELIVERY_WORKFLOW_REF" \
  -f forge_tag="$FORGE_TAG" -f forge_commit="$FORGE_SOURCE_COMMIT" \
  -f private_build="$PRIVATE_BUILD" -f mode=private-test -f target="$TARGET"
```

- 试装使用 `private-test`、`development` 索引信任和获准的试装标签。正式批使用 `private`、`production` 索引信任，发布标签解析到批准的 Forge 提交。正式首次运行先生成锁回执，正式制包在同一批次传入已批准的 `approved_lock_sha256`。变更输入时记录新批准和批次，原锁与原件保留供复核。
- 新批首选 Latest。已锁的一批按固定 Release ID、标签提交、Asset ID 和实物摘要重跑，各目标共享同一上游 Release 和已核准的目标集合。各目标单独产出，文件名包含目标。按实际构建记录绑定 Forge SHA、批次和目标，避免不同来源的安装包混进同一批。
- `employee` 核对员工 ZIP 的输出摘要和清单。`desktop` 按同次 Artifact ID 取件，复用统一暂存及安装器入口。已用版本的 macOS、Windows 桌面作业分别选 `macos-15`、`windows-2025`，Linux 桌面作业选 `ubuntu-24.04`。编译和原生实测分别留证，尤其是 Linux ARM64。对 Linux DEB 核对 `clientSecretEmbedded: false` 与成品内容，保密客户端用管理员预置进入普通用户首启。 [桌面交付 SOP](../../.agents/skills/heluo-forge-release-bundle/SKILL.md)
- 公开 Forge 仓的 tag 构建保留公开演练用途。私有成品从私有工作流读取，草稿机制的访问范围由本批授权控制。全平台草稿汇总使用逐目标来源回执，按同一版号及固定 Release ID 再次读回全部附件。对目标员工 ZIP 同源派生的桌面资产应用现有回执判据。公开单员工 ZIP 的终检结果只能证明其受测输入，私有矩阵须核对全部获准目标。

### 5.3 验收归档

每个自然人接手验证时只需取得受控记录编号和受准访问。记录至少包含 `Forge commit`、构建工作流与运行次数、批次、目标、上游 Release ID 和标签提交、锁与闭包摘要、企业配置摘要、资产 ID/大小/SHA-256、实际系统与用户角色、验收结论和回退件。以固定资产回读确认字节，从草稿下载的原件用于实际安装。接手时可用同一固定 ID 回读草稿，结果仍按受控证据处理。公开工单仅记录目标、版本、状态及受控证据编号。

```sh
gh api "repos/$FORGE_REPO/releases/$FORGE_DRAFT_ID" \
  --jq '{id,tag_name,target_commitish,draft,published_at,assets:[.assets[]|{id,name,size,state,digest}]}'
```

## 6. 逐目标的成品验收

| 场景 | 员工从正常入口执行 | 通过条件 |
| --- | --- | --- |
| 冷机离线安装与首启 | 在独立测试用户和正确架构上，按员工 ZIP 的安装说明或原生 DMG、NSIS、DEB 启动。 | Forge 工作区可打开。Coremail 载荷准备和核心首启分别留证。无目标网络时软件保持安装、服务与插件保持停用。浏览器可离线准备。 |
| 正常可达及首次连接 | 接通目标网络，观察后台匿名探测。首用通过本机连接页完成授权，随后在 Forge 使用邮件能力。 | 已批准的登录页可匿名正常打开。Coremail 按签名配置判断，服务与同版 `dsh-mail` 随会话可用。未授权阶段由产品引导连接。邮件身份与需要的 Forge IAM 会话分别核验。 |
| 断网、超时及恢复 | 已连接后切断目标网络，再恢复。另用受控条件复验代理门户、证书失败或未获准的重定向。 | 无有效证明时保持停用或依契约撤回旧入口，Forge 正常可用。恢复后在有效的当前会话重新校验并按授权挂载。记录实际等待时长和结果。 |
| 双 profile 共享与撤回 | 同一 OS 账户打开 `web` 与 `heluo-desktop`，通过各自在当前会话的插件读同一合成邮件，再依次关闭连接。 | 共享同一受管库和服务，旧引用被拒绝，另一端保持可用。最后一个由 Forge 持有的按需连接退出后，核对请求回执、进程退出及数据保留。验证已有独立服务的归属与状态。 |
| 换版、回退与卸载 | 在另一套隔离数据上从获准的旧版本升版，复核普通员工启动、权限和历史数据，再复演回退及卸载。 | 变更前有可核验原制品和回滚归档，受管数据未被覆盖或误删。同一账户的独立 Coremail 数据和服务保持原有归属。 |
| 企业实测和平台政策 | 在目标系统验证 IAM、浏览器依赖、软件源、终端提示及管理员预置。获准时才使用正式测试账号验证邮件查询。 | 真实企业网络、账号和浏览器互操作分别留证。离线签验、合成邮箱和模拟 IAM 的结果保留各自边界。 |

试装和正式使用同一个已批准的匿名探测判据，探测只检查连通与目标特征。邮件授权、登录和查询使用正常产品流程。每份交接回执记录实际成品 SHA-256、目标、操作、观察、耗时、可公开的稳定错误码及回退责任方。Linux 国内发行版还应覆盖包管理、原生浏览器系统依赖、应用沙箱和目标终端策略。Windows 便携形态和 NSIS 各走实际入口。macOS 检查系统首开策略和工作区进入；安装镜像打开本身只证明镜像可读。 [成品与桌面联调](../../.agents/skills/verify-app-regressions/references/installed-app-testing.md) · [本地模拟 IAM](../../packages/forge-core-iam/docs/local-mock-testing.md) · [目标终端总验收 #123](https://github.com/hrygo/heluo-forge/issues/123)

## 7. 卡住时的归属与恢复

| 现象 | 接手人当场处理 | 复工和回退条件 |
| --- | --- | --- |
| Latest、签名、许可证、目标闭包或原生回执不齐 | 发布维护者冻结该目标并请 Coremail 上游在 #84 补明确材料。记录具体目标、Release 和缺件。 | 用同一锁复验仍符合的材料。版本、闭包、签名输入或批准范围变化时按新批记录再制包。 |
| 账单、runner 或目标机权限导致作业未起 | 发布维护者按作业注解处理计费，或经批准接入相应平台的隔离 runner。目标设备提供方补实机。 | 原员工 ZIP、回执及获准工作流输入都可回读时，复用同次运行记录补跑。来源过期、需改工作流或需更换字节时，走批准后的新构建。 |
| 企业探测或 IAM 不可达 | 企业配置维护者只记录稳定错误和场景，核对受控值、CA、网络、代理及 Discovery。接手用户可继续使用 Forge 核心功能。 | 目标网络和真实入口复验通过。签名策略改变时核对新版签发与批次。 |
| 安装后底座或邮件重复加载、旧权限仍有效 | Forge 集成维护者记录成品和实际宿主行为，按来源先区分主线修复与已发试装提交。停止该目标推广。 | 用新制品复验原故障，确认旧包或关闭邮件能力可恢复核心工作区。 |
| 升级或数据恢复失败 | 终端管理员保留日志、旧安装与持久化数据，按原安装方式恢复获准旧制品。迁移和数据格式由 Coremail 上游配合确认。 | 核对工作区、已有数据与独立服务状态，再解除维护状态。共享服务仅结束本次持有的连接。 |
| 草稿状态或资产变化 | 发布维护者停止取件与对外扩量，按固定 Release ID 与运行回执查清实际字节及变更。 | 经授权补件并重新回读，确认访问范围、资产身份与来源一致后恢复。 |

## 8. 接手关闭条件与待确认项

**接手完成**以接手团队在自己的受控环境独立执行一次目标构建、取件、正常入口验收及回退演练为准。**全平台交付完成**以获准矩阵逐目标达到制品验签、实机试装、企业联调、再分发与草稿回读门禁为准。试装草稿及正式发布的授权和受众各自登记。属于本次演练的临时设备、目录与测试账号按所属工具收尾，固定证据和受信回退材料按组织留存约定保存。

| 待确认问题 | 回答方 | 最晚节点 |
| --- | --- | --- |
| 接手发布维护者、备份联系人、目标真机和可用构建配额分别由谁提供 | 项目负责人和接手交付团队 | 第 1 步签收 |
| macOS ARM64、两种 Windows、Linux x64 下一批签名闭包和原生证据分别何时可取，Windows 启动器修复进入哪个正式版本 | Coremail 上游 | 第 3 步制品锁批准 |
| 所有实际随包二进制的许可、声明、源码取得方式及终端策略 | 发布维护者与材料提供方 | 该目标放入受控草稿前确认适用试装范围，正式分发前留齐正式结论 |
| Windows 具体系统版本、银河麒麟两架构试点设备及获准的真实 IAM/邮箱测试账号 | 企业终端及联调提供方 | 第 5 步企业实测 |
| Windows ARM64 Desktop、macOS Intel 或额外系统版本是否另立范围 | 项目负责人 | 宣布该目标支持或进入制包前 |
