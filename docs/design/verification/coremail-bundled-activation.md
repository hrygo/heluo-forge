# Coremail 集成验证记录

> 模块实测记录（代拟）。各项结果适用于条目所列的日期、版本和环境。正式制品签发、企业环境联调与目标终端验收按 [S0–S3 门禁](../../plans/2026-12-01-coremail-bundled-activation.md#1-开工交接与放行)取证。

技术判据见[详细设计](../coremail-bundled-activation.md)。

## 公开仓发布隔离

公开源码仓的 tag 工作流固定 `rehearsal`。员工 ZIP 只构建一次，来源回执绑定草稿、资产和 ZIP SHA-256。独立插件及桌面作业读取同一 ZIP，最终核验由 `scripts/verify-draft-release.mjs` 检查来源与资产快照。私有员工包工作流与公开源码仓的 tag 工作流分立。 [当前打包链](../../plans/2026-11-19-desktop-bundle-packaging.md#40-统一构建与发布流水线贯穿-p1p4)

2026-12-03 本地复验仓库检查。在公开发布工作流内改用私有模式、重复定义模式或引用受控探测变量均被拒绝。旧检查未能拒绝私有模式变异。定向测试 23 项通过，仓库检查通过。实际私有地址注入与目标 runner 的 tag 草稿构建分别取证。

### 制包实物演练

2026-12-01 在 macOS arm64 隔离检出 `d8b8d560`，以本地测试 tag 和合成企业配置运行 `build-employee-package.mjs --with-engineering`。实际员工 ZIP 通过 `seal-public-release.mjs`。上传器向内存中的草稿 API 送出的字节与回执一致，同尺寸篡改触发 `PUBLIC_RECEIPT_MISMATCH`，API 请求数为 0。独立插件入口拒绝同尺寸替换的下载，随后从回执匹配的 ZIP 提取两个实际 tgz 并通过封存校验。

2026-12-02 使用 Node `24.21.0` 在断网容器内回放 `68d744f9` 同次合成批次。当时的封存器拒绝员工 ZIP 和两份 Linux DEB，三件的品牌清单均早于当前契约。用原提交的封存器核对三件后，沿用 `dddc56fd` 的提取、插件封存、上传及最终核验入口，员工 ZIP 内的两个插件与独立资产逐字节一致。六路挂载回执对应八件资产，其中员工 ZIP、两件插件和两份 Linux DEB 为实物，macOS 与 Windows 三件为占位。最终核验发出三次 GET，外部请求为零。两轮分别约 23.7 和 27.4 秒。该回放记录对应所述历史提交及其回执格式。

首轮暂存锁定 DSH 闭包时，npm 对精确依赖 `@deepseek-ai/dsh-llm-pi-ai@0.2.2-rc.5` 返回 `ETARGET`，随后注册表查询返回 `E404`。以隔离 npm 缓存重新查询同一官方注册表后取得精确版本和 `dist.integrity`。官方下载 tarball 的 SHA-512 与该完整性值一致，重跑沿用原锁。

2026-12-01 使用 `e17d702a`、本地测试 tag 和合成企业配置完成下列实际安装容器演练。制品均由 Forge 制包入口生成，最终文件通过 `seal-public-release.mjs`。

| 目标 | 实物回读 |
| --- | --- |
| macOS arm64 DMG | `hdiutil` 只读挂载并回读员工闭包和 ASAR，文件 SHA-256 与封存回执一致。 |
| Linux x64 DEB | Debian x64 容器构建，`dpkg-deb` 回读 `amd64` 并解包核验员工闭包和 ASAR。 |
| Linux arm64 DEB | 同一 Debian x64 容器交叉制包，`dpkg-deb` 回读 `arm64` 并解包核验员工闭包和 ASAR。 |

历史 Windows 演练复用了对应源码的员工包、锁定运行时、安装器、目录 ZIP 和封存入口。`repository checks` 在分支上手动启用 `windows_release_rehearsal` 时，以合成配置和 runner 本地测试 tag 执行。作业以 `contents: read` 运行，制品及封存回执只存于 runner 临时目录。目录 ZIP 在回执摘要复验后供内置宿主样机解包。

```sh
gh workflow run check.yml --ref "$BRANCH" -f windows_release_rehearsal=true
```

2026-12-01 在 `windows-2025` 对 `496cda0b` 完成原生演练。实际 Windows x64 NSIS 和目录 ZIP 均通过 7-Zip 封存回读，校验内嵌员工闭包及 ASAR。生成及封存步骤耗时约 6 分 14 秒。作业回读令牌权限为 `contents: read`，运行的 Actions Artifact 计数为 0。普通 PR 的同名作业处于跳过状态。 [Windows 实包作业](https://github.com/hrygo/heluo-forge/actions/runs/46596877949/job/142468080143)

### 草稿回读与实际令牌

2026-12-02 在 Node `24.21.0` 下执行正式草稿核验 CLI。以内存合成的六路作业回执绑定同一历史八件草稿，API 适配器只允许 GET 并使用已授权维护会话读取 GitHub。正常路径用三次 GET 核对 tag、草稿和完整资产列表。保留 Windows 附件的 ID 与字节数，仅改回执摘要，三次 GET 后结果为 `ASSET_MISMATCH`。改回执的运行 ID 时，`PUBLIC_DRAFT_RECEIPT_INVALID` 在联网前拒绝。用时约 3.8 秒。

同日，分支演练以实际 Actions 作业令牌回读同一历史草稿。作业日志显示 `Contents: read`，按 ID 回读链返回 HTTP 403。正式核验作业沿用草稿访问所需的发布令牌权限。核验入口只发 GET。 [Actions 令牌演练](https://github.com/hrygo/heluo-forge/actions/runs/46790491835/job/143151401324) · [GitHub 草稿可见性](https://docs.github.com/en/rest/releases/releases#list-releases)

历史 tag 批次的六个上传作业均记录 `Contents: write`，八件草稿资产均在该次运行窗口上传，回读时仍处于草稿状态。该批次早于主线的同源制包和草稿终检。 [历史 tag 运行](https://github.com/hrygo/heluo-forge/actions/runs/46659947090)

正式目标 runner 需核对当前来源回执、上传结果和草稿终检。

```sh
npm view "@deepseek-ai/dsh-llm-pi-ai@$(cat .dsh-version)" version dist.integrity \
  --registry=https://registry.npmjs.org/ --cache "$CACHE_DIR" --prefer-online
```

## S0 交接候选选版

受控备料使用企业交付提供的独立仓库 ID 校验 `HELUO_COREMAIL_REPOSITORY_URL` 指向的 GitHub 仓库。GitHub 读取凭据由受控作业通过 `GH_TOKEN` 注入。入口核验正式 Release，并按 Release ID 复验名称、资产 ID、大小及 GitHub 已提供的 SHA-256。命令输出是选版结果和资产数。

```sh
node scripts/lib/coremail-release.mjs --repository-id "$TRUSTED_COREMAIL_REPOSITORY_ID"
node --test tests/coremail-release.test.mjs
```

2026-12-01 用已认证 GitHub 只读会话驱动选版入口，Latest 与按 ID 回读的同一候选通过身份校验，共 8 项资产元数据。

### F1 批次选版回执

每个批次使用检出目录外的受控回执路径。首次运行查 Latest 并按 ID 复验，以单次原子写入记录回执。记录中含 Forge tag、私版构建号、源提交、仓库 ID、Release ID、解析时间和选版元数据 SHA-256。重跑从同一路径读取回执并按固定 ID 复验。GitHub 地址、读凭据、原始资产名称留在受控来源。

```sh
node scripts/lib/coremail-release.mjs --repository-id "$TRUSTED_COREMAIL_REPOSITORY_ID" \
  --record-selection "$COREMAIL_SELECTION_FILE" \
  --tag "$FORGE_TAG" --corp "$FORGE_PRIVATE_BUILD" --source-commit "$FORGE_SOURCE_COMMIT"
node scripts/lib/coremail-release.mjs --repository-id "$TRUSTED_COREMAIL_REPOSITORY_ID" \
  --resume-selection "$COREMAIL_SELECTION_FILE" \
  --tag "$FORGE_TAG" --corp "$FORGE_PRIVATE_BUILD" --source-commit "$FORGE_SOURCE_COMMIT"
```

2026-12-01 用同一个临时回执在两个独立进程复验真实 Release 元数据。首次解析 Latest 并按 ID 回读确认，共 8 项。重跑只读取固定 ID，回执字节保持一致。合成回归覆盖 Latest 前移、元数据变化、不同批次、无效回执与并发写入。将首写改为可覆盖的重命名、将重跑改查 Latest、跳过元数据摘要比较的三个独立变异均触发对应失败。

2026-12-03 09:32（北京时间），用已认证的 GitHub 只读会话运行 Forge 选版器。Latest 选中 `v1.23.1`，按固定 Release ID 回读所得候选一致。此前独立下载的八件原件，其长度及 SHA-256 均与本次 GitHub 元数据匹配。目标闭包签验仍按 S1 验收。

### F1 原件暂存

受控备料在选版复验时指定新的暂存回执路径。路径及回执所引用的相对目录留在同一个检出目录外的受控文件系统。每份原件以 Asset ID 写到私有暂存目录，单件传输上限为 15 分钟。完整传输后核对字节数和 GitHub 提供的摘要，再按同一 Release ID 回读当前元数据。所有资产与回读均通过后一次发布回执，并发写入只保留一个完整结果。传输或校验失败清理本次暂存，原选版回执可用于重跑。

```sh
node scripts/lib/coremail-release.mjs --repository-id "$TRUSTED_COREMAIL_REPOSITORY_ID" \
  --resume-selection "$COREMAIL_SELECTION_FILE" --stage-assets "$COREMAIL_STAGE_RECEIPT" \
  --tag "$FORGE_TAG" --corp "$FORGE_PRIVATE_BUILD" --source-commit "$FORGE_SOURCE_COMMIT"
node --test tests/coremail-release.test.mjs
```

2026-12-01 的 CLI 合成验收覆盖 GitHub API 直接供给字节和一次凭据隔离的 302 跳转。回读暂存文件与实测 SHA-256 一致，声明摘要缺失的资产保留实测摘要及空声明值。拒绝外部或带凭据的跳转、二次跳转、同尺寸错摘要、截断、超量和流中断。最后复验时发生换件仍会清理已暂存文件。并发测试验证两个进程都能完成传输且只有一个回执和完整数据集落地。本机 HTTP 流另外验证原生 fetch 读取两个样件、跳转无读取凭据及后续跳转拒绝。

### F1 恢复与复验

受控 CLI 的 `--batch-store` 使用检出目录外的既有物理绝对目录。它按 `tag + privateBuild + sourceCommit` 分配 `<tag>/corp.<privateBuild>/<sourceCommit>/`，其中保存选版回执 `candidate.json`、暂存回执 `stage.json` 和原件目录。新批次查询 Latest，以 Release ID 回读后写入选版回执。暂存成功返回 `staged: true`。同批恢复复用已有选版，暂存已完成时只读取固定 Release 元数据并复验原件的清单、文件类型、字节数和 SHA-256，通过时返回 `verified: true`。恢复需保留暂存回执与原件目录的相对位置。签名、信任锚和批准由下一步签验确认。

```sh
node scripts/lib/coremail-release.mjs --repository-id "$TRUSTED_COREMAIL_REPOSITORY_ID" \
  --batch-store "$CONTROLLED_COREMAIL_STORE" \
  --tag "$FORGE_TAG" --corp "$FORGE_PRIVATE_BUILD" --source-commit "$FORGE_SOURCE_COMMIT"
```

2026-12-01 将合成原件与回执移至新批次目录，并在独立进程复验。Latest 前移后，GitHub 请求仍仅包含仓库与原 Release ID 的元数据读取。复验前后的两个回执和全部原件字节一致。无效批次与元数据摘要在联网前被拒绝。更换 Release 元数据、缺件、未列原件、越界、目录或文件符号链接、截断及同尺寸替换均被拒绝。测试中的缺声明摘要原件同样按暂存回执中的实测摘要复验。

2026-12-02 用六个合成 CLI 用例核对批次分配、Latest 前移、传输失败重试、并发选版、损坏状态、路径和参数拒绝。两个并发选版进程得到不同候选时，首个写入回执的进程继续暂存，另一方收到冲突结果。重跑读取已落定的 Release ID。阶段中断后，未登记的暂存目录不参与回读。选版回执缺失且仍有暂存结果时在联网前拒绝。CLI 在分配目录和请求上游前拒绝重复参数。发布输入与制包边界相关的四个测试文件共 101 项通过。Linux x64 断网容器以只读源码通过首轮 25 项选版与暂存测试，新增的重复参数回归单独通过。

S1 继续核验私有 Actions 环境内的回执和原件保存及恢复、实际 Release 资产传输、上游签名与成品字节校验，以及正式制品锁的签发和消费。

### F1 签验输入回读

受控签验入口 `verifyCoremailStagedBatch` 消费同一批次的选版与暂存回执。它按固定 Release ID 回查元数据，把实测摘要与上游选定的原名及 Asset ID 配对。签验器按 ID 读取，暂存文件重新打开并核验实际交付给签验器的字节数和 SHA-256。签验器完整消费后才返回它的结果。CLI 在同一验证路径上仍只返回状态及数量。

2026-12-02 合成回归复验已移入受控暂存的两份原件，其中一份缺上游声明摘要。Latest 前移不改变回读的 Release。两份原件均以原名、ID 和摘要配对。读流提前结束、未选资产和复验后同尺寸换件被拒，签验器自身拒绝按原错误返回。移除暂存回执时拒绝进入签验。实际签名及信任锚由 S0 交接，S1 验证并签发制品锁。

隔离副本分别移除读流完整性判据和实测摘要判据，对应用例均因未拒绝而失败。锁定 Node `24.21.0` 的选版与暂存套件在 Linux arm64 和 Linux x64 跨架构容器各通过 27 项，耗时约 11 秒和 86 秒。容器断网，源码与运行时只读挂载，以普通用户执行。四个选版、交付及制包边界测试文件在 macOS 通过 103 项，跳过 1 项。

2026-12-02，`withSigningMaterials` 在检出目录外创建一次性材料目录，回调只在整批原件按原名写入且字节复验完成后执行。macOS arm64 定向套件 31 项通过，耗时约 4.9 秒。回归覆盖正常返回、签验拒绝、第二件复验后同尺寸换件、拒绝检出目录、设备保留名、尾点及大小写重名。第二件失败时未调用签验器，目录已清理。隔离禁网环境复跑闭包样机，两目标各完成六件原件签验。

### 同版闭包签验联验

在断网环境使用锁定 Node 和受控检出的 Coremail 合成闭包夹具。`COREMAIL_CANDIDATE` 指向已安装该夹具依赖的本地候选根目录的绝对路径。

```sh
node scripts/probe/run-coremail-closure-s0.mjs --candidate "$COREMAIL_CANDIDATE"
```

样机调用 Forge 备料 CLI 选版和暂存。恢复阶段按原 Release ID 查回，核对候选仓、Release、标签、Asset ID、原名、字节数及 SHA-256。Forge 按锁定原名准备一次性目录，所有消费流复验完成后由 Coremail 签验器处理。签名绑定该 Release 的锁摘要、源码修订、目标及全套运行闭包。候选索引使用独立临时信任锚，目标闭包由另一组临时 Ed25519 密钥签发并验签。输出只包含合成标记、目标、原件数量、受管入口来源和判据。暂存目录在样机退出后清理。

2026-12-02，macOS arm64 上的合成联验覆盖 Linux arm64 目标的同版伴随件和 macOS arm64 目标的内置受管入口。两个目标各完整消费六件合成原件，均验证 Coremail 运行闭包与同版 `dsh-mail`。Forge 在请求前拒绝错误的构建批次，签验器拒绝生产模式中的合成闭包、错误公钥、不同 Release 锁及签名后改写的同尺寸 Node 文件。macOS arm64、断网 Linux arm64 和 Linux x64 跨架构容器均通过。两个 Linux 容器以普通用户执行并只读挂载 Forge 与候选。正式签名材料、设备证据和企业信任按 S0 交接与 S1 验收。

### 受控制品锁与离线复验

Forge 仅在受信验签器确认本批全部目标，并且整批原件最终复验通过后写入 `release-lock.json`。并发写入只能有一个成功。已有锁按实际字节的批准摘要读回。重建从锁、选版回执与暂存回执恢复原件，离线复验同一签名闭包，经绑定的 Asset ID 读取实物。合成锁的证据类别保持独立，生产信任要求生产发布索引和闭包签发密钥匹配各自独立配置。

锁定 Node `24.21.0` 的 macOS arm64 样机沿用上述复跑入口。Linux arm64 目标的同版伴随件和 macOS arm64 目标的内置受管入口各写入一份合成锁，锁定原件各六件。两案的重建摘要均与原锁一致，GitHub 请求均为零，八项拒绝判据通过。定向回归覆盖无上游声明摘要的资产、多个目标、签验拒绝、暂存原件在验签中改变、锁格式被改写及并发写入。写锁与离线重建均在验签结束后拒绝原件变化，重建同时拒绝验签期间锁字节被改写。生产签名、跨 runner 持久存储和制包入口的批准摘要接入按 S1 取证。

2026-12-02 在 macOS arm64 使用受控备料入口从上游 Latest 实际下载并校验八件原件。用开发公钥验签并回读平台归档，确认包含完整离线运行时和同版 `dsh-mail`。用上游现有工具从同版候选提交生成 macOS arm64 未签名伴随件。隔离测试制包可使用该 `development` 索引；当前目标仍缺签名闭包及配套 Node、Chromium、原生依赖和交付回执。员工 ZIP 冷装与自动启用待实际制品验证。

2026-12-03 在基于最新主线的 Forge `785fbcb0` 用 Node `24.21.0` 两次运行 `node scripts/lib/coremail-release.mjs --batch-store <store> --repository-id <id> --tag <tag> --corp <build> --source-commit <commit>`。首轮从 Latest 暂存 `v1.23.1`，次轮按固定 Release 回读。同一批的 8 件实物均与上游新交接清单的资产 ID、大小和 SHA-256 一致，耗时 14.3 秒。签发目标闭包后，才能由受控制包入口写入 Forge 制品锁。

Node `24.21.0` 使用私有 runner 的输入加载器装入本机候选的真实验签模块，分别确认 `private-test` 的 `development` 信任、合成闭包在复制补件前被拒，以及正式模式拒绝开发索引配置。`--record-lock` 在 `rehearsal` 下于访问上游前拒绝执行。签名目标闭包写锁和使用真实签名 profile 的员工制包待联验。

上游将受管入口内置时，目标材料声明允许 `managed: null`。使用上游实际签验代码和隔离测试密钥，复现制包原件复制阶段因空伴随件中止。修复后，内置入口和同版伴随件分别复制并验签 12 和 13 件材料，各文件按声明摘要回读。该结果使用合成闭包。实际 `development` 制品需独立签发目标闭包与测试 profile。

用隔离 HTTP 响应启动实际选版和员工制包 CLI。选版先读交付环境的仓库变量，再用独立令牌查上游 Latest 和固定 Release ID。制包只读探测变量，并进入 profile 验证。变量接口返回 HTTP 403 或试图在 Actions 步骤直接传入地址时，选版在请求上游前失败。两个入口的标准输出、错误输出和失败回执均无变量值或令牌。远端私有环境与实际 Actions 日志待验。

私有员工 ZIP 工作流模板通过 YAML 解析和 Bash 语法检查。作业限定私有仓，运行步骤引用固定提交的 Actions。最后一步仅上传经过解包校验的原始员工 ZIP。私仓发布标签、签名闭包和实际工作流运行待核验。

正式批次批准后的运行直接将批准摘要传给员工制包器。首次运行只选版写锁，批准后的运行跳过上游 Release，`private-test` 同一次运行用写锁步骤的摘要制包。模板条件回归在原版本确认已批准运行仍触发上游步骤，修复后三种运行均通过。锁复验用例同时拒绝错误摘要和有改动的原件，并确认复验期间没有上游请求。

2026-12-03，用 Node `24.21.0` 运行 `node --test tests/build-employee-package.test.mjs tests/coremail-release.test.mjs`，通过 78 项。实际制包 CLI 因模式 `privtae` 在 ZIP 生成前退出，普通制包生成构建号正确的 ZIP。`private-test` 的选版 CLI 在 GitHub 不可用时复验已有锁，返回原摘要，锁文件字节一致。两项用例在修复前分别观察到误制包成功和访问上游配置失败。

同日运行私有模板的实际 Bash 检出校验。试装源提交与交付 Environment 配置一致时可创建本地试装标签。缺少批准和提交不符均在执行制包前退出。缺少批准的提交在原模板被放行。GitHub 私有 runner 上的变量读取与制包待 S1 实测。

私版确认分别核对锁摘要、目标、企业 profile 和策略摘要。变更任一字段后使用旧确认值均被拒，未生成制品。使用相符确认制作的私版 TGZ 与外部回执登记相同的四项值。该次核对覆盖交付确认，实际企业签名材料待验。

## DSH S0 样机

2026-12-01 在 macOS arm64 上使用从仓库 `.dsh-version` 和 `.node-version` 读取的锁定版本复跑。宿主为官方 DSH `0.2.2-rc.5`，Node 为 `24.21.0`。样机使用两个临时 DSH home，分别初始化 `web` 和基于 web 模板的 `heluo-desktop`。每个 profile 以同一真实 DSH 进程和同一 `workspace-write` Agent 完成整组验证。样机使用合成资源和持有权。

```sh
node scripts/probe/run-coremail-s0.mjs "$(command -v dsh)"
# Python 3 已安装 Playwright，CHROMIUM 为本机 Chromium 可执行文件路径。
node scripts/probe/run-coremail-s0.mjs "$(command -v dsh)" --chromium "$CHROMIUM"
```

官方 CLI 的 Host 和浏览器模式均通过。浏览器模式使用 Chromium `158.0.8127.88` 和 Playwright `1.64.0`。两个 profile 分别在同一页面收到本地 SSE，并观察到组件 effect 安装和清理各两次。部分挂载失败时没有 Client effect 产生。

| 相位 | Host 资源 | 工具可见及持有者派发 | Client boot graph | Chromium effect |
| --- | --- | --- | --- | --- |
| 休眠 | 404 | 关闭 | 缺席 | 缺席 |
| 启用 | 200 | 可见且派发成功 | 已发布 | 已安装 |
| 撤回 | 404 | 关闭 | 已撤回 | 已清理 |
| 重新启用 | 新请求 200，旧请求 403 | 当前工具可用，旧句柄被拒 | 已发布 | 再次安装 |
| 再次撤回 | 404 | 关闭 | 已撤回 | 再次清理 |
| 部分挂载失败并补偿 | 404 | 关闭 | 已撤回 | 缺席 |

- `ctx.loader.create` 使用内存 root 条目，`ctx.loader.remove` 回收条目。样机校验 `package.json`、`cordis.yml`、`cordis.patch.yml` 前后 SHA-256 一致。
- 同一受限 Agent 保留首次启用时从 DSH 工具注册表取得的句柄和对同一路径的请求。撤回时该句柄被拒，请求收到 404。重新启用后仍拒绝该句柄，旧请求收到 403，当前授予的工具和请求均可用。样机用合成授予验证代次隔离。
- 原生禁用哨兵从 `pluginManager.listPlugins()` 回读为禁用，且未执行。另一 Agent 的工具派发被拒，三次合成持有权均收到释放记录。
- 在隔离副本删去 Loader 回收操作后，真实宿主返回 403，样机因撤回判据要求 404 而失败。
- 在隔离副本删去资源的代次匹配后，旧请求在重新启用后收到 200，样机因预期 403 而失败。改用当前授予执行已捕获的工具句柄时，样机因旧句柄成功而失败。
- 在隔离副本将 Client effect 的清理函数改为空操作，浏览器样机在 `withdrawn-effect` 退出失败。仅省略第二次清理时，样机在 `withdrawn-again-effect` 退出失败。
- 在实际 macOS arm64 DMG 的只读挂载中，通过包内 Electron 的 Node 模式调用 `app.asar/src/embedded-cli.mjs`。包内 DSH 和两处 Node 均与锁定版本一致，`web` 和 `heluo-desktop` 的 Chromium 模式均通过上表判据。首次查询包内 DSH 版本实测约 10.4 秒，样机将该查询的上限设为 30 秒。
- 实际安装后的 Forge Desktop 壳、真实 Coremail 接口及跨设备行为分别验收。

### 同 Host 会话隔离

2026-12-02 在 macOS arm64 的锁定 DSH `0.2.2-rc.5` 和 Node `24.21.0` 上，`web` 与 `heluo-desktop` 各自在同一 Host 创建两个不同会话的 `workspace-write` Agent，按 DSH 的实际会话 ID 和角色回读确认。各相位经 DSH 工具执行入口派发，非属主和无 Agent 均收到明确的错误结果。运行中的属主工具成功，ShellEnv 只为该属主返回合成标记。撤回后标记消失，重新启用后只对当前属主恢复。资源挂载失败时未发布该标记。保留的工具句柄也拒绝其他 Agent、缺少执行上下文的调用以及已撤回的授予。

顺序样机、双 profile 并行撤回、挂载失败、迟到成功和正常 Host 退出均通过。并行 Chromium `159.0.8154.6` 样机在浏览器原生沙箱和回环同源路由下通过同页 SSE、首次和再次装卸的判据。叠加 macOS 进程级网络沙箱时，该浏览器样机在启动阶段未完成。基线在首次启用时因缺少属主 ShellEnv 标记而失败。隔离副本分别解除工具和 ShellEnv 的属主判定，两次均在首次启用的非属主断言处失败。ShellEnv 标记只验证 DSH 提供范围。产品候选的 CLI、Skill 和浏览器会话授权由 S0 联合签收。

### 双 profile 并行撤回

`--shared` 在同一临时 DSH home 中启动 `web` 和 `heluo-desktop` 的两个锁定 DSH 进程。两端分别持有一份合成授予。样机以真实子进程 PID 核对两端所用的回环合成服务。阶段闸门等到两端的工具和资源完成装载后才开始撤回。

| 阶段 | 实测 |
| --- | --- |
| 两端均启用 | 两端的 DSH 资源和受限 Agent 工具均可用，合成服务对两份持有权均返回 200，所读 PID 与实际子进程一致。 |
| 撤回 `web` | `web` 捕获的旧工具句柄被拒，旧 DSH 资源请求返回 404，旧授予直接请求合成服务返回 403。`heluo-desktop` 仍用同一进程访问服务，工具、资源和 Client 图可用，原 Chromium 页面保有该组件的 effect。 |
| 撤回 `heluo-desktop` | Desktop 旧工具、资源和 Client effect 均撤回。共享进程退出码为 0，随后连接失败。两个 DSH 进程继续各自验证重新授予与失败补偿，profile 的配置文件摘要保持一致。 |

```sh
node scripts/probe/run-coremail-s0.mjs "$(command -v dsh)" --shared
node scripts/probe/run-coremail-s0.mjs "$(command -v dsh)" --shared --chromium "$CHROMIUM"
```

2026-12-01 在 macOS arm64 上，官方 CLI 的 Host 模式耗时约 5.6 秒，Chromium 模式约 6.1 秒。实际 DMG 只读挂载后，内置宿主的并行 Chromium 模式约 25.5 秒。隔离变异覆盖提前停服、已撤授予仍可访问、最后释放后进程仍存活，以及跳过存续端校验，四项均触发预期失败。真实组件的共享持有权和崩溃回收按 S2 验收。

### 锁定 DSH 的启用门禁

在隔离的锁定 DSH 宿主中运行以下命令。样机为两个 profile 各创建属主和另一位 `workspace-write` Agent，并保持 DSH 原生禁用哨兵未执行和 profile 配置摘要一致。

```sh
node scripts/probe/run-coremail-s0.mjs "$(command -v dsh)" --activation-guards
```

2026-12-02，macOS arm64、官方 DSH `0.2.2-rc.5` 与 Node `24.21.0` 的隔离禁网运行通过，耗时约 9 秒。两个 profile 各核对十个场景的探测、取得持有权、挂载和释放调用次数。无准备回执或起始禁用时无调用。不可达、旧证明及探测期间禁用时跳过取得持有权和挂载。取得本次持有权期间禁用或发现健康不符时释放本次持有权，归属冲突时保留对方。九个负向场景均无实际 Host 路由、Agent 工具、ShellEnv 标记和 Client 图条目。有效证明走同一入口后，路由凭授予可读，属主工具与 ShellEnv 可用，其他 Agent 和无 Agent 的调用被拒绝，Client 图出现组件。撤回后路由返回 404，工具、ShellEnv 和 Client 图消失。

隔离副本分别移除证明到期校验、代次校验和取得持有权后的复查，另有一份副本向补偿接口传递不同的持有权。四个副本分别在过期证明、旧代证明、启动期间禁用和持有权身份断言失败。默认与共享迟到成功样机同时复跑通过。环境、时钟和受管调用在启用门禁模式为合成输入。实际 DSH 的入口回读与生产签名、企业探测、浏览器内 Client 及跨平台验收各有独立门禁。

锁定 DSH 样机通过企业包内的 `managed-activation.mjs` 执行本地单次启用编排。macOS arm64 的两个原生 profile 各核对 15 个场景，约 6 秒完成。新增场景覆盖安装换代、其他会话的证明、启动期间取消、同会话另一请求的回执及提交挂载时证明到期。实际工具、HTTP 与 ShellEnv 在准备挂载时关闭。提交后撤回原授予，已在途的 HTTP 响应返回 403，工具结果被拒绝。状态恢复后旧引用仍关闭。卸载后资源返回 404，补偿只释放本轮已确认的回执。共享迟到成功、部分挂载失败和正常宿主退出样机随后独立通过。

Node `24.21.0` 的 34 项定向用例通过。隔离变异移除提交门禁、证明到期、作用域匹配、请求键匹配及卸载前撤回时，各自触发失败。原生 DSH 的另一份隔离副本省略 HTTP 完成后的复查，触发迟到响应失败。标准企业补丁未装配该模块，实际签验、会话串行化、证明续期、健康复核和受管回执查证待私版接缝。

共享 Chromium 复验在 macOS 叠加两层 sandbox 时于打开页面阶段崩溃。隔离副本仅使用外层回环网络 sandbox，Chromium `156.0.8078.4` 的两个 profile 均观察到同页事件流、撤回和共享进程退出。此项记录为回环受控浏览器样机。

2026-12-02，回环受限的 macOS arm64 官方 DSH 再次运行 `--activation-guards`，耗时 7.24 秒。两个 profile 各通过 16 个场景，新增时钟回拨期间的入口提交拒绝和本次持有权释放。35 项 Node 单测通过，其中时钟回拨后再次提交、以及释放失败需要查证原持有权的两项断言在修复前失败。已撤回的旧入口在时钟恢复后仍关闭。释放失败会保留待查证错误和原异常，由正式组合层消费。

### 双 profile 的正常 Host 退出

2026-12-11，macOS arm64 与 Node `24.21.0` 上通过 `node --test tests/coremail-renewal.test.mjs packages/forge-enterprise-bundle/test/coremail-component.test.mjs` 复验合成续期。邮箱会话失效时，在线工作区仍显示修复登录提示。宿主在释放未获续期的请求时退出，续期请求和原持有权各释放一次。若原持有权释放未获确认，退出日志记录一次 `MANAGED_ACTIVATION_RELEASE_UNCONFIRMED`，成功释放时保持静默。定向用例同时核对释放命令的 12.5 秒进程预算和强制结束方式。修复前分别复现了重复释放续期请求和关闭时释放异常无日志。真实 Coremail 进程与目标系统的退出行为按 S2、S3 取证。

同日，Host 入口合成回归核对 V2 释放未确认后的同键查证。源会话的活动安装、`owner` 和 `activation_request_id` 在释放、查询与补偿重试中一致。已撤销、仍在停止和请求未知的响应分别验证继续激活、保持关闭和可退出行为。旧租约未确认时，替换会话与重新登录入口均不出现。V1 样例沿用原释放回执。桌面窗口取消场景验证原连接请求结算后恢复连接入口，迟到的旧窗口取消无法结束新请求。

同日，合成续期在补偿命令开始前回读旧挂载。修复前授予仍有效且 Client 描述接口返回 200，修复后授予已撤销、挂载取消信号已发出、接口返回 204。健康续期保留原挂载。桌面合成场景验证了当前 Host 发布地址才能开窗、切换或过期撤回窗口、旧地址不能取消当前请求以及完成信号仅结束窗口。Electron `44.7.0` 与锁定 DSH `0.2.2-rc.5` 的隔离探针验证主进程 Session 复用工作区 Cookie 的请求由宿主识别为浏览器连接，匿名请求返回 401。该探针使用合成接口和临时 profile，真实邮箱与目标设备按 S2、S3 取证。

同日的 Client 回归注入同步卸载异常、异步卸载异常及清理未确认三种状态。旧会话入口在切换时关闭，退回旧会话也保持关闭。确认原模块注销且 Cordis 卸载流程结算后，轮询恢复装载新模块。Cordis `4.1.0` 隔离探针验证注册会在卸载效果结算之前移除，重复调用 `dispose()` 会直接返回。效果回调自身的异常由 Cordis 记录。

`--shared --host-exit` 在两份合成持有权都验证可用后依次向两个 POSIX DSH Host 发送 SIGTERM，要求两个宿主均以退出码 0 结束。组件销毁回调撤销本地授予并归还合成持有权。首个 Host 退出后旧授权访问返回 403。另一个 profile 的受限 Agent 工具、Host 资源和 Client 图仍可用，共享服务 PID 一致。最后一个 Host 退出后共享进程结束，后续连接失败。隔离副本去掉销毁回调时，首端退出后的旧授权返回 200，触发回归失败。

```sh
node scripts/probe/run-coremail-s0.mjs "$(command -v dsh)" --shared --host-exit
node scripts/probe/run-coremail-s0.mjs "$APP_EXECUTABLE" --desktop --shared --host-exit
```

2026-12-02 用锁定 DSH 和 Node 在 macOS 官方 CLI 上通过，耗时约 3.3 秒。按封存回执核对 macOS arm64 DMG 后只读挂载，内嵌 CLI 路径通过，耗时约 27.8 秒。封存的 Linux x64 DEB 核配摘要和架构后，在断网、只读挂载、普通用户的 Debian amd64 跨架构容器内用内嵌 CLI 通过验证，含解包约 18.1 秒。既有顺序、共享 Host 和共享 Chromium 模式同时通过。GUI 退出、Windows、异常终止、银河麒麟实际设备和真实 Coremail 持有权分别验收。

### 共享服务健康后挂载失败

`--shared --attachment-failure` 等待两张合成票均可访问同一共享子进程。Desktop 已挂载并读回工具、Host 资源和 Client 图后，Web 在注册资源后注入失败。Web 的旧资源返回 404、工具派发被拒，Client 图无该组件。补偿释放 Web 持有权后旧票返回 403。Desktop 继续使用原进程，最后一张票释放时观察到进程退出及随后的连接失败。

```sh
node scripts/probe/run-coremail-s0.mjs "$(command -v dsh)" --shared --attachment-failure
node scripts/probe/run-coremail-s0.mjs "$APP_EXECUTABLE" --desktop --shared --attachment-failure
```

2026-12-02 在 macOS 官方 DSH `0.2.2-rc.5` 与 Node `24.21.0` 上完成该路径，耗时约 6.3 秒。封存 Linux arm64 DEB 的摘要与回执一致，使用原内嵌 DSH 及包内 Node 在断网、只读、非特权容器通过同一路径，探针耗时约 5.6 秒。

隔离副本移除 Web 的释放动作后，旧票返回 200，样机失败。既有顺序、并行撤回及正常 Host 退出通过。Windows 原生只读制品演练已接入该路径，按目标取证。

### 旧授予的迟到成功

`--shared --late-activation` 使用同一个真实回环子进程。子进程登记 Web 旧票后暂缓返回 HTTP 204。Web 先撤回旧授予，再用独立票据挂载替代授予并回读资源、工具与 Client 图。驱动确认替代授予已挂载后才放行旧回执。Web 收到 204 后释放旧票，旧票和旧路由均返回 403。替代票和 Desktop 票仍返回 200，响应中的进程标识与原进程一致。释放替代票后 Desktop 继续可用，最后一票释放后进程退出且连接失败。

```sh
node scripts/probe/run-coremail-s0.mjs "$(command -v dsh)" --shared --late-activation
node scripts/probe/run-coremail-s0.mjs "$APP_EXECUTABLE" --desktop --shared --late-activation
```

2026-12-02，macOS 官方 DSH `0.2.2-rc.5` 与 Node `24.21.0` 通过该路径，耗时约 10.8 秒。封存 Linux arm64 DEB 的原内嵌 DSH 与包内 Node 在断网、只读、普通用户容器通过，探针耗时约 5.6 秒。Windows 原生只读制品演练包含该路径，执行结果待取证。真实组件的异步回执与代次匹配按 S2 验收。

隔离副本将旧票释放替换为释放新票，样机发现旧票仍返回 200，并在应返回 403 的断言处失败。既有共享挂载失败与正常 Host 退出模式同时通过。`--late-activation` 要求 `--shared`，与其他故障模式、Host 退出和 Chromium 驱动互斥。

### 双 profile 受管接口联合样机

2026-12-02，macOS arm64 的 Node `24.21.0` 和官方 DSH `0.2.2-rc.5` 与 Coremail 本地候选的 `coremail-managed-v1` 夹具联验。上游夹具使用临时签名材料和回环 TLS，在隔离 DSH home 内离线准备。临时 Forge 样机副本从同一 home 启动 `web` 与 `heluo-desktop`。回环桥把 DSH 实际创建 Agent 时使用的会话 ID 交给受管候选，通过标准输入 JSON 调用 `probe`、`activate` 和 `deactivate`。资源访问使用候选发出的授权，由候选进程实际判定。候选资源响应通过校验后，桥返回样例值。DSH 样机回读 Host 资源、工具派发与 Client 图。两端读取同一候选进程的 PID。

普通撤回与健康后挂载失败补偿分别通过，含上游夹具的完整复跑约 21 秒及 33 秒。旧授予由候选进程返回 403，另一端仍使用原进程。最后一份释放后，回执对应的 PID 已退出，回环监听拒绝新连接。隔离变异跳过 Web 的释放，本地入口已经撤回的 Web 授予仍取到资源，联合样机按预期失败。试验沙箱只放行回环网络，并验证非回环连接被拒绝。

本次读取的是上游本地候选 CLI，准备和 worker 使用合成夹具，生产协议、签名伴随件、实际产品执行和受管插件入口仍按 S0 联合签收及 S1、S2 验收。

Forge 样机通过 `--managed-fixture` 启动受控检出的独立夹具。夹具用本次临时目录发布合成握手，递交 CLI 入口、离线准备输入和共享 DSH home。Forge 校验候选协议、目录类型和归属，按允许列表给 CLI 传递环境变量。两份激活回执的实例 ID、PID 和监听端口必须一致。旧授予的 403 来自候选进程。最后一份释放后核对真实 PID 与监听，关闭回环转发，并等待两个 DSH profile 完成配置回读。此后关闭夹具 stdin，核对夹具退出并清理共享目录。用 `--shared --late-activation` 复跑 Forge 的合成迟到回执模式。

在已限制出网的环境内指定本机夹具路径。Mac 使用回环沙箱，Linux 容器可用 `--network none`。

```sh
node scripts/probe/run-coremail-s0.mjs "$DSH_BIN" --shared --managed-fixture "$COREMAIL_FIXTURE"
node scripts/probe/run-coremail-s0.mjs "$DSH_BIN" --shared --managed-fixture "$COREMAIL_FIXTURE" --host-exit
node scripts/probe/run-coremail-s0.mjs "$APP_EXECUTABLE" --desktop --shared --managed-fixture "$COREMAIL_FIXTURE" --attachment-failure
```

2026-12-02，macOS arm64 的锁定 DSH 依次通过常规撤回、挂载失败和正常 Host 退出，探针耗时约 5.8、5.8、7.4 秒。断网 Linux 容器用封存 DEB 的内嵌宿主通过同三项。arm64 探针各约 4.1 秒，arm64 主机上的 x64 跨架构容器探针约 17.4、17.4、15.5 秒。x64 DEB 的 SHA-256 为 `222a6043c66278470ffb50327097f47195edee64c6a93e997d783d79874a1cff`，与封存回执一致。源码和原件只读，运行写入限于临时目录，使用普通用户。握手回归拒绝正式模式标记和指向本次目录之外的 DSH home，观察到 CLI 未执行。准备失败、实例回执不一致和父进程 IPC 断开均触发夹具退出，测试观察到 stdin 的 EOF。六项定向回归在 macOS arm64 和断网 Linux arm64 均通过。隔离副本分别移除两处握手检查，对应用例因 CLI 被调用而失败。只比较 PID 的隔离副本错误接受同 PID 的不同实例，对应用例失败。

受管夹具的签发与释放按一个队列处理。资源读取只等待同一授予的写操作，即使另一端的激活仍在执行，已授予的一端仍可读取资源。同一授予正在释放时，旧资源请求等待回执后由候选进程返回 403。可控夹具分别阻塞对端激活和本端释放。旧全局队列令前者超时，移除本端等待的隔离副本令后者提前得到 200。

修复后使用锁定 DSH 复跑，macOS arm64 常规撤回、挂载失败和 Host 退出探针用时约 6.3、6.3、6.8 秒。封存 Linux x64 DEB 对应约 13.4、15.9、15.4 秒，封存 Linux arm64 DEB 的常规撤回约 3.9 秒。

2026-12-02 在 Windows 11 ARM64 来宾机断开虚拟网卡，确认默认路由无连通接口。以 Windows x64 目录 ZIP 原件的 SHA-256 `5f6fce16d5081529fd23bb79ffb2e03ec1c2e22c223497301cbc9f62bfb7b436` 复验字节。原件内的 x64 Node `24.21.0` 以仿真执行，SQLite 实测 `3.53.4`，Electron 的 Node 模式启动内置 DSH `0.2.2-rc.5`。同一独立夹具通过常规撤回和挂载失败，耗时约 27.7、31.8 秒。两端回读同一实例，失败端单独释放，末端释放后进程停止。用同一包内 Node 运行定向回归，7 项通过，用时约 5.8 秒。早期试验曾出现夹具未就绪和授权更新 HTTP 500，Windows 冷启动及并发负载下的稳定性仍待核验。Windows 原生 x64、GUI 正常退出和真实制品仍按目标验收。

### 双 profile 产品候选联合验证

2026-12-02 在隔离的 macOS arm64 环境中，官方 DSH `0.2.2-rc.5` 启动 `web` 和 `heluo-desktop` 两个 daemon。候选使用测试签名闭包，经受管准备与激活运行实际 Coremail worker，同版 `dsh-mail` 由 DSH Loader 加载。Node `24.21.0`、SQLite `3.53.4`，网络限于回环，真实邮箱访问为零。

两端的属主 Agent 均可读取状态。两次激活回读同一实例 ID 与 PID。先撤回 `web` 时旧 CLI 访问被拒绝，`heluo-desktop` 继续通过工具和 CLI 使用原进程。最后一端释放后 PID 已退出，两个 profile 的配置摘要与测试前一致。

同一隔离环境也覆盖两端先后被 `SIGKILL`。两端按候选回执使用 12 秒和 22 秒的错峰租期。Web 退出后，其原 ShellEnv CLI 立即因本机 IPC 关闭而失效。worker 在租期内仍认可有效授予，租期到期后旧授予的状态请求返回 403，持有数从二减为一。Desktop 的工具、Host 资源和 ShellEnv CLI 继续使用相同实例，Client 描述符仍可读取。终止 Desktop 后，观察到末次租期到期 109 毫秒后原进程退出，原监听拒绝连接。两端均未执行正常撤回，测试驱动在核对退出后才清理。两套 profile 配置摘要保持一致，真实邮箱请求为零。该单次耗时仅作为本次观测值。

该轮实际组件回读了受管 Client 描述符。同 Host 会话隔离和浏览器撤回由下节的当前候选复跑提供证据。

实际候选受管 CLI 在同一类隔离环境使用测试签名闭包与测试签名的探测 profile。回环 TLS 连接中断与登录门户分别返回 `MANAGED_PROBE_UNREACHABLE` 和 `MANAGED_PROBE_RESPONSE`，均无证明。恢复正常响应后，匿名探测取得新证明。准备后以及三次探测后均读回 `stopped`、零持有权、无实例和无数据目录。邮箱请求为零。准备和探测验证调用激活零次。企业端点与正式签名仍按对应门禁验收。

### 原生 DSH 会话隔离与浏览器撤回

2026-12-02 在 macOS arm64 以回环网络、官方 DSH `0.2.2-rc.5`、Node `24.21.0` 和 Chromium `159.0.8154.6` 复跑本地产品候选，使用测试签名闭包和合成探测 profile。测试驱动将实际激活回执中的入口、授予、运行时与 Client 摘要传给候选仓的原生 DSH 夹具，耗时约 10 秒。两个 Host 共享同一实际实例和 PID。

- `web` 和 `heluo-desktop` 各有两个不同会话的 `workspace-write` Agent。属主可调用状态工具及 Skill 指向的受管 CLI，两者读回同一实例。另一 Agent 及无 Agent 调用取不到工具，也无法借用已持有的工具引用。另一 Agent 读不到 Skill，三种上下文均未收到受管 ShellEnv 路径。
- 真实 DSH Client 资源对无连接身份返回 401，对本 profile 的有效请求返回 200，跨 profile 返回 403。Chromium 在两端加载 Client 后均读回 `login_required`。撤回 Web 后，旧工具与 CLI 拒绝执行，已加载的旧 Client 返回 403，Desktop 继续使用同一实例并返回 200。Web 换代后，新 Client 返回 200，旧 Client 和其他 profile 的挂载标识仍被拒绝。
- 卸载后两端不再提供受管工具或 Skill，留存的状态工具引用被拒绝。最后一份持有权释放后，原 PID 退出，控制接口回读 `stopped`。探测保持匿名，邮箱请求为零。

独立复跑覆盖上述正常流和撤回。候选自带全量用例在篡改运行时的负向场景先返回 `MANAGED_TIMEOUT`，预期为 `MANAGED_INSTALLED_RUNTIME_CHANGED`。两次独立运行也分别出现一次激活超时和一次启动撤回。冷启动稳定性、负向错误回执、正式签名闭包、其余目标平台与真实邮箱仍待验收。

2026-12-03 复用 Forge 私版 Host 入口与隔离的上游挂载替身。基线在挂载接口未收到取消信号的断言处失败。接入后，Web 证明到期取消尚未完成的挂载，Desktop 保持有效。Desktop 关闭时取消其独立挂载。Node `24.21.0` 的 Host 与授予编排定向用例共通过 37 项。签名制品与真实适配器的联合复验待取证。

### Linux 容器宿主复跑

2026-12-01 对 Forge `4dbbaf03` 复跑锁定 DSH `0.2.2-rc.5` 和 Node `24.21.0`。两种架构各自安装官方 DSH 依赖。arm64 Node 归档的 SHA-256 与官方清单一致。执行容器使用 `--network none`、普通用户和只读检出目录。x64 为容器跨架构用户态。

| 环境 | 顺序模式 | 双 profile 并行模式 | 两次运行合计 |
| --- | --- | --- | --- |
| Debian 12 x64 | 两个 profile 各通过六个相位 | `web` 通过六个相位，`heluo-desktop` 通过七个相位 | 30 秒 |
| Debian 13 arm64 | 两个 profile 各通过六个相位 | `web` 通过六个相位，`heluo-desktop` 通过七个相位 | 18 秒 |

两种架构均回读了 Host 资源、受限 Agent 工具和 Client boot graph。原生禁用哨兵未执行，profile 配置摘要一致。重新授予后旧工具被拒，旧请求返回 403。并行模式核对两端读到同一回环合成服务进程，撤回 `web` 后 `heluo-desktop` 继续可用，最后释放后进程退出且连接失败。

在各架构的独立目录准备锁定 Node 和 DSH 后，分别以顺序和并行模式启动断网容器。

```sh
docker run --rm --pull=never --network none --user 1000:1000 --platform "$LINUX_PLATFORM" \
  --mount "type=bind,source=$FORGE_CHECKOUT,target=/repo,readonly" \
  --mount "type=bind,source=$PROBE_RUNTIME,target=/probe,readonly" \
  --workdir /repo "$LINUX_NODE_IMAGE" sh -c '
    export PATH="/probe/node/bin:$PATH"
    node scripts/probe/run-coremail-s0.mjs /probe/node_modules/.bin/dsh "$@"
  ' probe --shared
```

`/probe/node_modules` 含从 npm 官方仓库安装的锁定 DSH。Node 由镜像或 `/probe/node/bin` 提供，样机对实际版本验收。省略 `--shared` 即运行顺序模式。

### Linux DEB 内置宿主复跑

2026-12-02 以合成企业配置制包和封存，从只读 DEB 回读回执及字节，再用 `dpkg-deb -x` 解包到临时目录。样机由随包 Node `24.21.0` 驱动，经安装包内的 Electron Node 入口启动 ASAR 内的 DSH `0.2.2-rc.5`。容器使用 Debian 12、断网模式和普通用户，Chromium `156.0.8078.114` 启用浏览器沙箱。

| 目标 | 实物来源与运行结果 |
| --- | --- |
| x64 | `68d744f9` 的合成 DEB 在跨架构容器用户态完成封存回读及内置 Host 样机。与制包并行的首轮 Chromium 超时，独立复跑通过。 |
| arm64 | `65f7351c` 的合成员工 ZIP 与 arm64 DEB 通过封存回读，包括已配置的合成桌面更新文件。内置 Koffi 和 PTY 实际运行成功。解包、回执核验及 Chromium 样机合计约 13.9 秒。 |

两种 DEB 的 `web` 各通过六个相位，`heluo-desktop` 各通过七个相位。Chromium 核对同一页面内的 effect 及事件流。两端连接同一合成服务进程，撤回一端后旧授予返回 403，另一端继续可用，最后释放后进程退出。银河麒麟目标设备上的桌面界面及企业网络另按 S3 验收。

旧 arm64 交叉样件可通过封存，启动时因只带 x64 原生绑定而失败。选中 arm64 依赖后，构建机的第三方安装脚本会尝试用 x64 进程加载 arm64 预编译库。暂存工具按目标传入 npm 的 `--os` 与 `--cpu`，按目标核对闭包锁，跨目标时跳过安装脚本。实包复跑验证了 DSH 原生绑定、Koffi 和 PTY。离线 tarball 回归通过正常暂存入口覆盖依赖选择、安装脚本和错闭包锁，并核对校验失败时上一份暂存状态。

```sh
node --test tests/stage-desktop-payload.test.mjs tests/public-release-seal.test.mjs
```

### Windows 目录 ZIP 内置宿主复跑

2026-12-02 在 `windows-2025` 对 `0164fc1e` 使用合成配置构建 Windows x64 NSIS 和目录 ZIP。两件均通过封存，并回读同次构建的合成桌面更新配置。作业按回执 SHA-256 校验 ZIP，解包到含空格的临时目录，以包内 Node `v24.21.0` 驱动 Electron Node 模式的嵌入式 CLI。样机核对 ASAR 内 DSH `0.2.2-rc.5`。Playwright `1.64.0` 使用配套的 Chromium headless shell `156.0.8078.4` 验证同一页面，页面请求限于样机回环地址。解包及样机步骤耗时约 23 秒。作业令牌为 `contents: read`，该运行的 Actions Artifact 计数为 0。 [Windows 实包样机](https://github.com/hrygo/heluo-forge/actions/runs/46786856378/job/143139087073)

Windows 预装 Chrome 在仅启动浏览器的独立预检中提前退出，未建立调试连接。演练使用由 Playwright 锁定的 Chromium，浏览器预检和实包样机均启用其沙箱。 [预检复现](https://github.com/hrygo/heluo-forge/actions/runs/46786559116/job/143137933671)

`web` 通过六个相位，`heluo-desktop` 通过七个相位。撤回 `web` 后，旧授予收到 403，另一个 profile 继续使用同一合成服务并保有 Client effect。最后释放时服务进程退出。两端随后验证了重新授予、旧引用拒绝和部分挂载失败补偿。NSIS 安装后启动桌面壳、真实组件和企业网络按 S3 验收。

```sh
"$BUNDLED_NODE" scripts/probe/run-coremail-s0.mjs "$DESKTOP_EXECUTABLE" \
  --desktop --shared --chromium "$CHROMIUM"
```

`BUNDLED_NODE`、`DESKTOP_EXECUTABLE` 指向封存 ZIP 解包后的包内程序，`CHROMIUM` 指向本机浏览器。Windows 的 `PATH` 提供已安装 Playwright 的 Python。

## F2 组件实物回读

Desktop 打包后的 `afterPack` 从打包输出根逐级核对资源目录，再比较暂存与成品中 `enterprise-assets/components/coremail/` 的清单、普通文件集合、长度和 SHA-256。两侧都没有组件时沿用原有打包流程。比较失败返回 `COREMAIL_PAYLOAD_MISMATCH`，在移除 Electron 许可文件前停止构建。组件目录保留随包许可说明。

2026-12-02 在 macOS arm64 上用锁定 Node `24.21.0` 跑两次隔离制包演练。实际员工构建入口装入测试 Ed25519 签名的闭包夹具，生成包含 13 件组件文件的 ZIP。重新解包后，Coremail 签验器复验闭包，顶层 `SHA256SUMS` 匹配全部 13 件。第二次演练用真实 Node 二进制替换夹具中的 Node 占位件，闭包合计 122,145,298 字节。

实际桌面暂存入口将同一员工目录装到测试 `.app` 骨架。通过 `afterPack` 后用本机 `hdiutil` 生成 DMG，再只读挂载回读同样 13 件文件。最初的合成闭包通过挂载后的再次签验。含真实 Node 二进制的 DMG 回读与已验签暂存文件逐字节一致，顶层摘要逐件匹配，公开封存入口因包含保留组件路径而拒绝该镜像。桌面骨架使用合成 DSH，正式 Electron 构建、安装、浏览器冷启及逐目标 S1 闭包仍待取证。

隔离回归覆盖静态资源篡改、缺件、多件、只有一侧装入组件、文件链接及成品资源根上层的目录链接。macOS 和 Windows 布局均在 macOS 测试，Windows 原生 junction 待目标验收。移除组件比较时，缺件、换件等用例失败。补充的两例上层目录链接在修复前也均因未拒绝而失败。

```sh
node --test tests/stage-desktop-payload.test.mjs tests/build-desktop-installer.test.mjs tests/build-desktop-zip.test.mjs tests/build-employee-package.test.mjs tests/public-release-seal.test.mjs
```

macOS 定向测试通过 105 项，跳过只在 Linux 运行的 DEB 封存用例，耗时约 46 秒。断网 Linux x64 容器复跑 `afterPack` 组件比较，通过 19 项，耗时约 2 秒。

### 私有作业的同包交接

2026-12-03 在 macOS arm64 使用 Coremail `v1.23.1` 的 `development` 原件与隔离试装闭包执行私有模板的 ZIP 校验和解包命令。原件校验通过。同尺寸替换在解包前被拒绝，未创建解包目录和后续步骤的环境文件。

实际桌面暂存、运行时暂存和 Electron 安装包构建入口接续运行，分别耗时约 18、30 和 50 秒。DMG 实测为 632,667,592 字节。只读挂载后，员工清单和 `SHA256SUMS` 与交接的 ZIP 逐字节一致，包内全部 47 项摘要通过，组件清单回读为 `development`、`macos-arm64`、`1.23.1`。`actionlint` 和六段 Bash 语法校验通过。GitHub 私有作业的上传和下载、Windows 与 Linux 原生构建及正式签名包仍待实测。

2026-12-03 回读公开 CI `46925751183`，确认 runner 的脱敏规则丢弃了跨作业的 ZIP 摘要。私有模板在同一作业内比对制包摘要与 `upload-artifact` 返回的原件摘要。原生 Desktop 依 Artifact ID 取原件，要求 `download-artifact` 在摘要不符时中止。定向回归接受一致摘要，拒绝错摘要和空摘要。 [历史 CI](https://github.com/hrygo/heluo-forge/actions/runs/46925751183) · [下载动作摘要校验](https://github.com/actions/download-artifact/blob/9000827ccba6bdab643e8b6fd33ac0654aef8333/action.yml)

从未打标签的 Forge `8f5cb67e` 隔离检出，试装入口创建本地 `v0.0.988-test.1` 标签。复用实际员工制包器和 `v1.23.1` 本机试装闭包生成 ZIP。第二份同提交检出执行桌面解包，员工清单的标签及源提交匹配、全部 47 项摘要一致。回归覆盖正式渠道对本地试装标签的拒绝和试装标签指向其他提交。macOS Bash 3.2 实测旧写法在标签核验失败后仍执行后续语句，显式退出后按预期拒绝。`actionlint` 1.7.12 通过，私有作业实际上传下载仍待验。

2026-12-11 在 macOS Bash 用合成 ZIP 和模拟 GitHub 响应执行 [交接取件与草稿汇聚命令](../../plans/2026-12-07-coremail-platform-handoff.md#63-产物取件draft-汇聚校验与回读)。原始 ZIP 字节和摘要一致，归档内的 ZIP 未进入上传暂存。第二页草稿和新建草稿均把同一数字 ID 传给上传器及回读接口。分页失败、目标已发布、标签或源提交不符时中止。DEB 架构不符、包内清单匹配敏感文件名、`dpkg-deb` 失败但下游仍输出合法 JSON 的三项负向用例均中止。草稿上传器本地测试 41 项通过。私有制品的实际取件、草稿上传和回读待交付环境取证。

同日在 Bash 合成运行私有工作流的 Windows 发布步骤，原路径因安装器不支持 `win-dir` 退出。当前路径从同次 NSIS 应用目录收集目录 ZIP、EXE 和 `.blockmap`，ZIP 内应用与组件样例字节一致。Linux `x64`、`arm64` 在 `clientSecretEmbedded: true` 时均中止于上传员工 ZIP 之前，`false` 时进入上传准备。Windows 内嵌配置通过回执检查。私有 runner 和原生 Windows、Linux 成品按 S1–S3 取证。

### 员工与桌面构建号

公开演练工作流将手动派发的构建号或 tag 触发默认值 `1` 写入同一 `PRIVATE_BUILD`。员工草稿防降号检查、员工 ZIP 和 macOS arm64、Windows x64、Linux x64、Linux arm64 的内置员工包都使用该值。外层员工和桌面版本取 tag 的 SemVer，企业插件版本携带 `-corp.N`。独立插件以已封存员工 ZIP 的提取回执确定来源。

封签在配置 `PRIVATE_BUILD` 时，从员工 ZIP 与桌面资源中的实际员工清单和插件归档核对企业插件版本。正整数以外的期望构建号以及同 tag、同提交的错号归档均被拒绝，失败时无封存回执和作业输出。工程插件沿用 tag 版本。手动封签可省略预期构建号，封存回执不包含该额外检查参数。

员工 ZIP 与四路桌面封签使用和制包一致的更新源配置。已明示允许的内网 HTTP 更新源通过封签，缺少该开关时拒绝。封签回读并比较实际随包配置。

2026-12-02，实际 CLI 在临时 Git 仓的合成 tag 上生成员工 ZIP。传入 `--corp 7` 后，修复前的员工清单声明 `corp.1`，修复后清单和实际 tgz 内的 `package.json` 均为 `corp.7`，外层版本、tag 和来源提交与输入相符。五路工作流的原始 Bash 构建步骤用命令桩执行，构建号 `1` 和 `7` 的十次交接均匹配。结构回归覆盖各路遗漏或硬编码参数及 Windows shell 漂移。

独立封签回归用同 tag、同提交的 `corp.7` 员工 ZIP 与 Windows 目录 ZIP 样件，期望 `7` 通过，期望 `8` 拒绝。员工构建测试通过 16 项，桌面工作流与暂存测试通过 15 项，封签与上传测试通过 64 项并跳过 macOS 上的 Linux 专用 DEB 用例。正式 tag 工作流和受控 Coremail 制品锁的绑定仍按 F0、S1 验收。

macOS arm64 原生磁盘镜像演练将 `corp.7` 员工目录放进测试 `.app` 骨架，用 `hdiutil` 生成 DMG。封签 CLI 在 `PRIVATE_BUILD=7` 时生成回执和作业输出，两层 SHA-256 分别匹配实物和回执。对同一个 DMG 设置 `PRIVATE_BUILD=8` 时以构建号不符拒绝，两个输出文件均未创建。演练使用合成配置和测试应用骨架，覆盖实际 DMG 只读挂载和封签入口。

## F3 桌面核心首启

2026-12-01 在临时目录中通过 `startShell` 的 Electron 替身驱动实际桌面首次安装流程。员工包和用户配置路径都包含中文及空格，使用 `heluo-desktop`。合成故障包括组件文件被篡改、缺失，以及被替换为指向同摘要包外文件的符号链接。

| 判据 | 结果 |
| --- | --- |
| 冷机从同一员工包进入回环工作区 | 三种场景均可进入工作区，各执行一次核心安装且无错误弹窗。首次修复前，篡改及缺件两种场景均阻断工作区。 |
| 移除组件目录后重启 | 工作区仍可用，核心安装器执行零次，首启标记逐字节相同。 |
| 合法的桌面更新配置 | 冷启及重启仍解析已声明且通过摘要校验的 `desktop-update.json`。改写此文件后，已初始化工作区继续启动，更新解析器跳过该配置。 |
| 完整制品检查 | 三个故障样件均被拒绝，包含指向同摘要文件的符号链接。 |
| 桌面首启边界 | 摘要表的重复和非规范路径均被拒绝。组件目录外的同名前缀文件被篡改时也被拒绝。保留目录的大小写别名均适用相同的首启和主插件准入规则。企业主插件声明到组件目录时返回 `ASSETS_INVALID`，诊断标出保留目录冲突。 |

用同摘要的包外符号链接复跑实际 `init-enterprise-plugin.mjs` 的 dry-run。桌面核心初始化只将 `enterprise-plugin/` 交给安装器，计划仅包含该目录中的企业插件归档。完整制品校验拒绝组件链接。独立后台准备在读取组件前执行其自己的路径与文件类型校验，按 F3 验收。

```sh
node --test services/forge-desktop/test/first-run.test.mjs services/forge-desktop/test/shell.test.mjs
node --test tests/init-enterprise-plugin.test.mjs tests/bundle-install-rehearsal.test.mjs tests/desktop-shell-contract.test.mjs
```

在隔离副本恢复首启全量读取、扩大匹配前缀、移除主插件位置校验、让完整校验默认延后组件读取，各自触发对应回归失败。

2026-12-02 用同一 `startShell` 入口复现更新发现对员工包的全量校验。组件篡改、缺件和包外链接三例均导致已声明的更新配置未被解析。更新发现沿用核心首启对组件子树的延后校验后，六项定向用例通过。回归同时核对更新文件篡改、核心失效时的更新拒绝，以及重启复用首启标记。

锁定 DSH `0.2.2-rc.5` 的离线安装演练在 `sdk`、`web` 上通过安装、升级、卸载与回退，四项测试通过，耗时约 20.6 秒。

### 独立 Node 的 SQLite 验证

宿主样机在启动 DSH 前单独执行制品内的 Node。样机从包布局选择独立可执行文件，在内存库用 `node:sqlite` 建表、写入并回读，核对 Node 版本后报告实际 SQLite 版本。关闭 SQLite 的同版本 Node 在 DSH 启动前被拒绝。

2026-12-02 检查了以下实际安装容器。所有通过项均由 Node `24.21.0` 执行写入和读回，SQLite 为 `3.53.4`。

| 制品 | 装载及结果 |
| --- | --- |
| macOS arm64 DMG | 核对封存摘要后只读挂载，运行包内独立 Node。双 profile Chromium 样机曾在启动地址等待阶段超时，沿用相同的目录布局和参数复跑通过。完整样机复跑约 29 秒。 |
| Linux x64 DEB | 断网容器复验封存回执、解包并探测 SQLite。双 profile 内置宿主通过。 |
| Linux arm64 DEB | 断网容器复验封存回执、解包并探测 SQLite。双 profile 的完整 Chromium 样机通过。 |
| Windows x64 目录 ZIP | 原生 runner 验证封存的目录 ZIP，解包后探测 SQLite。双 profile Chromium 样机通过。 [Windows SQLite 实包作业](https://github.com/hrygo/heluo-forge/actions/runs/46790491835/job/143151401437) |

### 员工 Web 运行时预检

2026-12-02 通过实际 `buildEmployeePackage` 生成合成员工 ZIP，用中性构建夹具提供公版制品，并在隔离样件中加入合成组件清单标记。刷新全量摘要后解包，从包含中文和空格的路径启动实际安装器。运行记录回读了安装器路径、当前 Node 可执行文件和实际 SQLite 版本。DSH 命令由合成替身承接，核心安装经过创建 profile、安装插件和配置回读，并写入核心安装记录。

| 环境 | 运行时 | 6 项检查总耗时 |
| --- | --- | --- |
| macOS arm64，禁网沙箱 | Node 24.21.0 LTS，SQLite 3.53.4 | 1.32 秒 |
| Linux x64，断网只读容器 | Node 24.21.0 LTS，SQLite 3.53.4 | 12.43 秒 |
| Linux arm64，断网只读容器 | Node 24.22.2 LTS，SQLite 3.53.4 | 0.88 秒 |

三个环境的 Web 初装均通过预检。同一 Node 禁用 SQLite 后，核心安装成功并退出 `0`，组件报告 `SQLITE_UNAVAILABLE`。旧版安装器、当前安装器配无组件布局、普通 `uat` profile 继续走核心路径。`--dry-run --json` 无运行时字段、DSH 调用或 profile 写入。解包后的安装器与源码逐字节一致，运行后全量摘要仍一致。

在同一 macOS 沙箱上，实际 Node 26.12.1 自带 SQLite 3.54.1，核心安装成功并退出 `0`，组件报告 `NODE_24_LTS_REQUIRED`。

CLI 进程回归另外验证同版已安装 Web、`auto` 解析到 Web、包外链接、非普通清单、包外制品以及 dry-run。

2026-12-02，macOS arm64 的隔离员工脚本以当前 Node 24.21.0 对同版 Web 重跑流式核对 `SHA256SUMS` 已登记的组件文件。路径含中文和空格。组件同尺寸变化、摘要表缺失或重复、同摘要的包外路径、已登记文件或整根缺失均使组件检查失败，核心安装结果保持成功。禁用 SQLite 的同尺寸变化用例在原实现报告 `SQLITE_UNAVAILABLE`，在当前实现先报告 `COMPONENT_DIGEST_MISMATCH`。原样恢复后，组件和 SQLite 都通过。校验范围是已登记成员，组件闭包、签名和准备仍按 S1、S2 分别验收。

Windows x64 原生 CI 用系统 `tar.exe` 解包含成员工 ZIP，从含中文和空格的路径执行 `install-windows.cmd`。合成组件标记在解包后加入。两条已安装 Web 路径分别核对 SQLite 可用与禁用时的日志、隔离 DSH 回读和 profile 文件。原生子用例实际执行，2 项通过、0 项跳过，测试进程耗时 0.83 秒。Windows ARM64 员工 Web 按候选设备单独验收。 [Windows x64 员工 ZIP 启动器](https://github.com/hrygo/heluo-forge/actions/runs/46798849483/job/143179867163)

Windows x64 原生运行器随后执行新版员工 ZIP 启动器用例，通过完整组件且 SQLite 可用、完整组件但 SQLite 禁用、组件同尺寸变化且 SQLite 禁用三案。第三案报告组件摘要不符，三个场景均保留核心成功结果和同一 profile 的既有文件。 [Windows 原生复验](https://github.com/hrygo/heluo-forge/actions/runs/46817378903/job/143244459520#step:8:1)

2026-12-02，锁定 Node `24.21.0` 从含空格和中文的员工包目录执行复制的实际安装器 CLI，以合成宿主和 pnpm 复跑 `auto --install-host`。冷装成功回读 `web` 核心配置和安装记录，实际 SQLite 预检通过。模拟插件安装失败保留退出码 `1` 和 `INSTALL_FAILED`，只留下未安装扩展的 profile，未写成功记录也未返回 Coremail 结果。两项独立变异分别省略冷装预检和错误后执行预检，两条测试均按预期失败。

### 员工 Web 离线准备接缝

2026-12-02，锁定 Node `24.21.0` 从隔离目录导入复制的单文件安装器，使用合成宿主和显式注入的离线准备器。冷装和同版复用均将确认的核心制品身份交给准备器。合成准备失败保留核心成功退出码，后续复用可再次准备。JSON 和文本仅报告固定准备结果。完整性失败、SQLite 失败、核心安装失败、同版核心制品身份未确认以及普通或试运行路径均跳过准备。

受控包的 Web 与 Desktop 入口调用同一个随包离线准备器。通过员工安装器的启动函数运行随包准备器，缺独立信任锚时返回受限的失败状态，隔离 DSH home 保持为空。

2026-12-03，在 Node `24.21.0` 下使用制包器的准备文件装配入口与实际员工 CLI。原始安装器确认核心制品后执行已校验的临时副本，完成后副本清理。分别替换三个文件的等长内容，保留或同步更新 `SHA256SUMS`，六种情况均未启动准备子进程，核心状态仍为 `already-installed`。旧实现接受了准备文件与摘要表同步变化的夹具并报告 `staged`。定向用例通过，约 0.9 秒。

2026-12-03，实际员工 Web CLI 在核心冷装成功后执行原件准备启动器。分别替换启动器和两个本地依赖的任一文件后重跑，核心仍报告同版复用，准备入口在创建子进程前报告 `COMPONENT_PREPARATION_FAILED`。原入口运行了被更改的启动器。Desktop 复用同一个校验函数，原生签名安装待 S2 实测。

2026-12-02 在 macOS arm64 以实际 `development` 运行时、同版 `dsh-mail`、独立 Node 和 Chromium 构建并回读员工试装 ZIP，大小为 314,331,070 字节。使用上游试装签名和隔离信任，包内启动器在断网的新 profile 中用时 8.24 秒完成核心安装与 Coremail 离线准备。Node 24.21.0 与 SQLite 3.53.4 预检通过，已安装目录保留 v2 准备回执。移走介质后，锁定版 DSH 在 0.52 秒内建立回环监听，未认证请求返回 HTTP 401。试装签名仅适用于本机隔离验收，受控 `private-test` 和正式制品仍按签发门禁验收。

用实际制作的 macOS 员工安装脚本和锁定官方 DSH `0.2.2-rc.5`，在仅有官方 `desktop` profile 的隔离 home 内执行。旧包原入口返回 `DESKTOP_PROFILE_UNSUPPORTED`。带合成 Coremail 元数据的私版安装器创建 `web` 并登记企业插件，官方 `desktop` 的原有文件摘要保持一致。安装说明回读确认 `macos-arm64` 与启动入口，完整组件未参与该次安装。

### 私版 Host 装配

2026-12-02 用 Node `24.21.0` 构建并回读公版 tarball 及其私版派生包。私版有 Coremail 装载条目和模块，公版无受限成员。在隔离 DSH home 中，将私包中的模块通过原生补丁入口装入本机 DSH `0.2.2-rc.5`。无 Coremail 安装回执时，`web` 和 `heluo-desktop` 均正常建立回环监听，未认证请求进入 DSH 的 HTTP 401 鉴权分支，进程正常退出。

使用同一锁定 DSH 和 Chromium 从 Web 与 Desktop 各启动一次，两个页面均在 DSH 原生模块图加载私版 Client。浏览器经原生浏览器鉴权后查询无有效挂载的会话，读取和选择均返回 HTTP 204。缺少同源请求标记返回 HTTP 403。独立合成验证覆盖主会话切换、旧子模块注销、过期读取和迟到脚本清理。真实签名制品下的活动 `dsh-mail` 界面待验。

2026-12-03，在隔离 Chrome 中加载私版 Client，用回环 HTTP 延迟会话 A 的脚本后切至会话 B。原实现执行了两个脚本，当前实现只执行并挂载 B。`node --test tests/ui-contract.test.mjs` 的同一场景覆盖旧加载挂起时新会话启动与插件销毁。 [HTML 脚本执行规范](https://html.spec.whatwg.org/multipage/scripting.html#execute-the-script-element)

双 profile 回归使用实际 Forge Host 装配入口和合成受管协议响应。宿主启动时各有一份后台授予，接管后各留一份真实会话的授予。撤回 `web` 后 `heluo-desktop` 可继续持有，撤回最后一份后持有数归零。原实现接管后四份授予同时存在。本轮证据覆盖 Forge 授予生命周期，真实共享进程退出按 S2 取证。

移除 `COREMAIL_MANAGED_TRUST_DIR` 后，将信任目录按默认路径建立，重新从制成的私版 TGZ 装载 Host。官方 DSH `0.2.2-rc.5` 的 `web` 和 `heluo-desktop` 均能在 Chromium 打开工作区及发现受控入口。没有安装回执时两端的已认证接口均返回 HTTP 204。真实文件系统的定位检查还覆盖默认目录缺失、显式绝对目录和拒绝默认目录的外部链接。随包准备器没有可验的制品时只报告固定失败码。签名企业信任材料实际配发、已登录邮箱数据及完整组件激活仍待试装。

私版 Host 对隔离 Node 子进程实测超时处理。首次子进程输出不完整响应并挂起，Host 在约 7.5 秒终止。缩短重试间隔后，第二次探测健康并触发激活，Host 退出后释放该次持有权，无告警输出。该测试使用合成受管响应，未访问邮箱端点。

v2 适配按供应商实际协议分别核验签名候选和标准活动身份。复跑上游 `test/coremail-shared-first-run.test.js`，使用合成签名材料的首次连接与同数据根跨版本重连均通过，共两项。Forge 的首次连接入口另用合成响应核对显式操作、短期回环链接、会话切换和超期隐藏。两种 Forge profile 实际启动均正常。采用原生签名员工制品的首次连接、企业邮箱登录及端到端自动启用待验。

macOS arm64 员工试装实物暴露了 v2 构建标识长度校验错误。活动安装身份按契约使用 32 个十六进制字符的构建标识，以及各含 64 个十六进制字符的制品和入口摘要。签名回归在原实现返回 `COREMAIL_INSTALL_UNVERIFIED`，修复后通过，同时拒绝 64 字符的构建标识。隔离试装核验了已安装的 5,244 个运行时文件。断网运行已安装的受管入口，探测返回 `MANAGED_PROBE_UNREACHABLE`，无可达证明，安装仍为 `prepared`。正式 Host 信任路径拒绝试装签名。

移走安装介质后，试装运行复用随包完整服务，通过测试签名和回环 TLS 端点完成首次连接。探测只发匿名请求。确认合成账号后，受管入口启动健康服务，`dsh-mail` 读取到已认证的合成邮箱状态。用同一隔离账号启动实际 Forge Web，认证后的工作台返回 HTTP 200。端点可达时后台自动启动服务，当前会话的 `dsh-mail` Client 返回 HTTP 200，退出 Forge 后服务停止。端点不可达时同一工作台返回 HTTP 200，Coremail 保持安装，服务离线，当前会话的组件入口返回 HTTP 204。两次启动均在约 0.6 秒建立工作台监听。测试数据位于独立目录，沙箱限制网络为回环并禁止访问本机用户目录。正式签名制品及企业端点仍待目标验收。

制品锁纳入 `windows-arm64-employee-web` 后，受控 Batch 录锁及离线重验通过。裸 `windows-arm64` 目标在锁校验时被拒绝，真实设备安装待验。

### 新版开发渠道实物试装

2026-12-03 核对 GitHub Latest，正式 Release 为 Coremail `v1.23.1`。以同一 Release ID 复验八件原件的长度和 GitHub SHA-256，发布校验表的七项摘要一致。macOS arm64 和 Windows x64 原件使用独立的 `development` 公钥验签，均内置 `coremail-managed-v2`、完整离线运行时和同版 `dsh-mail`。

macOS arm64 在本机使用已核对的 Node 和同修订 Chromium，新归档绑定 `v1.23.1`。原版发布件保持原样，闭包与回环探测 profile 使用独立试装密钥。试装闭包标记为 `synthetic`，分发范围为 `local-test-only`。从员工 ZIP 解包后核对 47 项摘要，通过 macOS 安装入口在空白目录冷装，约 7.4 秒完成核心安装和 Coremail 离线准备。Node `24.21.0` 和 SQLite `3.53.4` 通过预检，已准备运行时的 5,252 个文件按签名材料复验。正常 Host 信任入口拒绝该试装闭包。

| macOS arm64 实测场景 | 结果 |
| --- | --- |
| 探测不可达 | Forge Web 工作台返回 HTTP 200，邮件 Client 入口返回 HTTP 204，Coremail 保留已准备状态。 |
| 可达且尚未连接 | 探测只发送匿名请求，返回可达证明。受管组件要求首次连接。使用回环连接页与合成会话完成授权。 |
| 可达且已有授权 | Forge Web 工作台返回 HTTP 200，后台自动启动健康服务，当前会话的 `dsh-mail` Client 返回 HTTP 200。退出 Forge 后共享服务停止。 |

两次 Forge Web 启动分别约 0.76 秒和 0.61 秒建立工作台监听。实际 DSH、安装和运行目录位于独立环境，运行进程限回环访问并禁止读取或写入本机用户目录。目标签名闭包和实际企业端点按 S1–S3 验收。

Windows x64 的官方 Node `24.21.0` ZIP 匹配发行校验表和 Forge 运行时锁。按 `v1.23.1` 内置 Playwright `1.60.0` 的修订封装 Chromium 与 Headless Shell `148.0.7778.96`（`1223`）和 FFmpeg（`1011`）。上游目标审计通过 603 项浏览器文件校验，静态回读确认 Node 与浏览器侧的 24 个 EXE 和 DLL 均为 x64。

Windows x64 目标审计仍需补齐原生依赖清单、再分发依据和目标验收回执。静态检查记录了 38 个未随浏览器与 Node 一起打入的 DLL 导入名称，其解析和运行结果由 Windows x64 实机验证。正式签名制品按 S1–S3 验收。

2026-12-03 以 Forge `0d0299e4` 为基础，在隔离检出中制作 Windows x64 员工试装 ZIP `0.1.27-test.4`，大小为 364,781,479 字节。包内含 `v1.23.1` 完整离线运行时、同版 `dsh-mail`、Windows 安装入口与离线浏览器。逐项复验 ZIP 内 47 份资产的 SHA-256，全部一致。试装采用 `development` 原件与独立的本地试装签名，闭包为 `synthetic`，分发范围为 `local-test-only`。Windows x64 实装、自动启用及签名升级按目标环境验收。

在 macOS 交叉制作同批 Windows x64 桌面便携 ZIP，大小为 722,045,477 字节。桌面包内员工清单和 47 份资产与员工 ZIP 一致，主程序 PE 架构为 x64。内置 DSH 与 Electron 归档通过制包回读，锁定版 Windows Node、Python 和 pnpm 已随包暂存。可执行文件和首次启动仍由 Windows x64 实机验收。

同批 NSIS 安装程序大小为 628,904,872 字节。从安装程序解出 x64 应用和员工资产，清单与员工 ZIP 一致，47 项 SHA-256 全部通过。差分更新分块表覆盖安装程序的全部字节。制品回读覆盖 Windows 安装程序、便携 ZIP 和员工 ZIP，冷装后的启动和邮件服务行为按实机门禁验收。

### Desktop 后台运行时预检

2026-12-02，Electron 替身经实际 `startShell` 路径完成 46 项回归。挂起预检时工作区已经显示。窗口重新唤起不重复启动预检。普通退出对话取消后预检继续。确认退出或应用更新发出取消信号，等待预检结束后才继续，迟到成功不写入诊断。旧包跳过预检，含组件的重启复用核心首启标记。包外链接被拒绝，诊断只含固定错误码或 Node 与 SQLite 版本。

实际 Node 子进程验证 SQLite 写入回读、禁用 SQLite、启动错误、超时、有界输出和取消回收。模块在子进程关闭后返回，预检成功仅说明运行时可用。签名包的后台准备、组件回执和真实激活按 S1–S3 验收。

Windows x64 原生 IAM 作业直接执行 Desktop 运行时预检测试。7 项通过、0 项跳过，耗时 0.65 秒。 [Windows Desktop 运行时预检](https://github.com/hrygo/heluo-forge/actions/runs/46800225676/job/143184658612#step:9:1)

两份封存 Linux DEB 经回执复验后，由当前模块直接使用包内独立 Node。运行路径来自 `primaryRuntimeNodeParts()`，Node 文件的 SHA-256 与对应 DEB 中的条目一致。Linux arm64 和 x64 在非特权、断网、只读容器内均得到 Node 24.21.0、SQLite 3.53.4，预检分别耗时 79 和 790 毫秒。x64 使用跨架构容器。

Linux arm64 工作区验证复用封存 DEB 的 Electron、包内 Node 与内嵌 DSH，在临时 ASAR 中装入 `a74bcf1e` 的 Desktop 源码。隔离 DSH profile 由内嵌 CLI 创建。合成首启标记复用该 profile，合成员工资产仅提供组件路径标记。Xvfb 上的真实 Electron 工作区启动后，后台诊断在 3.27 秒内记录 Node 24.21.0、SQLite 3.53.4 和通过结果。容器断网、只读并用非特权用户运行。真实签名组件、正式安装包冷机首装以及桌面设备上的退出或更新取消仍按目标验收。

### Desktop 离线完整性校验

Desktop 暂存实际入口拒绝员工清单已登记 Coremail、组件目录缺失的输入，原有输出仍保留。普通员工资产沿原暂存路径通过。真实签名员工包的制品内容回读仍按目标验收。

Desktop 在工作区呈现后读取员工包的 `SHA256SUMS`，检查所列 Coremail 文件的目录及类型，流式核对 SHA-256。摘要表与组件文件均从打开后复核为同一普通文件的描述符读取。已声明的目录被移除时记录组件失败，摘要表与文件系统均无组件的旧包跳过。通过完整性校验后才执行随包 Node 与 SQLite 预检。两个阶段分别记录固定诊断，首启标记沿用核心清单和 profile。

2026-12-02 的回归覆盖组件同尺寸变化、已声明文件或整根缺失、同字节包外链接、摘要表格式、摘要表打开后的文件身份失配、读取取消和组件修复后重启。合成文件系统回归要求身份失配时关闭描述符，跳过读取并返回 `COMPONENT_CHECKSUM_INVALID`。挂起组件校验时核心窗口可用。确认退出或更新等待当前任务结束，迟到结果无诊断。隔离副本分别移除摘要比较、把已声明根目录缺失归作组件缺席，对应用例均失败。完整性校验与运行时预检属于 S0 合成结果，签名校验和准备回执按 S1、S2 验收。

Linux arm64 复用封存 DEB 的 Electron、包内 Node 和内嵌 DSH，在临时 ASAR 中装入当前 Desktop 源码。断网 Xvfb 工作区验收依次启动原件完好的合成员工包、改动一个已列文件的包、恢复原始字节的包，三次均加载完整工作区并沿用同一核心首启标记。损坏时只记录 `COMPONENT_DIGEST_MISMATCH`，前后两次先记录完整性通过，再记录 Node `24.21.0` 和 SQLite `3.53.4`。启动至观察到结果分别约 5.2、4.3、5.2 秒，三案总计约 16.1 秒。容器以普通用户执行，资产变化限于临时副本。

员工 Web 和 Desktop 在打开文件后、读取前复核包根、各级父目录及目标文件身份。合成文件状态分别验证包根、父目录和目标文件发生变化。Desktop 三案均从修复前的通过变为拒绝，均未读入内容并关闭了句柄。员工 CLI 父目录身份变化用例修复前预检通过，修复后报告 `COMPONENT_LAYOUT_INVALID`，跳过准备且核心退出码为 `0`。这些检查覆盖已观测到的路径变化，正式制品仍须独立签验。

### Desktop 离线准备接缝

2026-12-03 用同一 `v1.23.1` 试装员工 ZIP 的内容制作 macOS arm64 DMG，沿用锁定的 DSH `0.2.2-rc.5`、Node `24.21.0` 和 Electron `44.7.0`。镜像为 632,659,207 字节。只读挂载并复制应用，卸载镜像后核对复制件的 47 项员工资产摘要，员工清单与 ZIP 内清单一致。空白用户数据目录启动应用后，约 1.65 秒得到工作台的 HTTP 401 鉴权响应，约 8.2 秒记录完整性、SQLite 预检通过及 `heluo-desktop` 的 `v1.23.1` 独立准备回执。试装应用使用外层 macOS 文件和回环网络沙箱，启动参数 `--no-sandbox` 用于避开 Chromium 沙箱叠加冲突。Desktop 的设备级邮箱连接和激活仍按 S3 验收。

2026-12-03，用 Forge `a69c8624`、锁定的 DSH `0.2.2-rc.5` 和 Electron `44.7.0` 制作 macOS arm64 试装 DMG。员工载荷采用 `development` 材料和测试签名。DMG 实测为 632,830,900 字节。只读挂载后复制应用，卸载镜像后核对复制件的 47 项员工资产摘要，全部一致。

从空的用户数据目录直接启动已复制的应用。约 3.5 秒观察到内嵌 DSH 的 HTTP 401 鉴权响应。工作区导航成功后，后台记录组件完整性通过、Node `24.21.0` 与 SQLite `3.53.4` 预检通过，并在约 12.7 秒时为 `heluo-desktop` 写出 `coremail-managed-v2` 准备回执。核心首启标记和准备回执独立。试装仅允许回环网络，禁止访问本机用户目录。正式签名、实际企业端点启用及其他平台仍按目标验收。

使用 Electron 替身从 `startShell` 运行完整首启链，组件摘要核验使用实际测试文件。Node／SQLite 回执与离线准备器由受控夹具提供。准备阶段接收与预检相同的 `AbortSignal`。慢准备期间工作区已呈现，二次唤起不重复执行。确认退出和应用更新均先取消并等待准备结算，晚到的准备状态不写入诊断。SQLite 不可用、预检回执格式异常以及自定义 profile 均不进入准备。

准备抛错时仅记录 `COMPONENT_PREPARATION_FAILED`。重启复用核心首启标记并重试准备。移走测试包中的组件载荷并保留已安装应用的核心资源后，核心仍可启动，现有标记和独立合成回执字节保持一致。三个独立变异分别替换取消信号、绕过运行时结果检查和记录取消后的诊断，对应用例均触发失败。Node `24.21.0` 的 Desktop／员工安装器定向回归共 195 项通过、零跳过，耗时约 18 秒。正式签名制品下的准备和启动结果按 S1–S2 取证。

Electron 替身用预检返回字段的故障注入复现后台任务未处理的异常。任务收口后只记录 `RUNTIME_PROBE_FAILED`，工作区保持可用，退出和更新仍等待清理结算。Desktop 离线套件 184 项通过，耗时 5.61 秒。该结果覆盖替身宿主，实际桌面设备的退出与更新仍按目标取证。

### 升级时的批次回执

2026-12-04，合成回归提交签名与安装身份均有效的回执。旧实现接收了闭包摘要与当前制品不符的回执。修复后，闭包、企业 profile 内容或收件人策略任一不匹配时均保持待准备，完全匹配后才接收。实际 Host 模块在 `web` 与 `heluo-desktop` 两端先读取待准备结果，均无激活动作。夹具给出匹配结果后，两个 Host 在下一轮进入正常激活流程。

隔离 macOS 开发试装的实际材料回读确认，安装后的签名闭包和收件人策略匹配该批摘要。安装器重新排版了企业 profile，规范 JSON 与随包原件一致。正式签名升级按目标制品验收。

2026-12-04，沿用实际离线准备入口复现安装器批准摘要与有效签名闭包不一致的情形。旧入口仍执行目标 Node 并返回 `staged`。修复后，入口在执行目标 Node、写入可执行文件和准备回执之前以 `COREMAIL_PREPARATION_FAILED` 结束。摘要匹配时，重新排版的闭包通过复验，两次准备成功。包内员工 CLI 回归确认原装安装器传递同批闭包和配置摘要，验证失败只影响邮件准备结果。

### Desktop 内置宿主的新版试装

2026-12-03 从同包交接的 macOS arm64 DMG 启动复制的应用。在空白目录中约 3.06 秒建立工作台监听，约 10.14 秒完成 Coremail `v1.23.1` 的后台离线准备。随后以包内 Electron 的 Node 模式启动实际内置 DSH `0.2.2-rc.5`，复用冷装生成的 `heluo-desktop` profile 和准备回执。

首次连接前端点不可达，工作台返回 HTTP 200，邮件入口返回 HTTP 204，准备状态保留。通过回环设置页为合成账号完成连接后，可达时内置 Host 自动启动健康服务，工作台和 `dsh-mail` Client 均返回 HTTP 200。退出 Host 后服务停止。随后使端点不可达并重启，仍可打开工作台，邮件入口返回 HTTP 204，已安装的服务保持停止。三次 Host 启动分别约 0.91、0.45 和 0.60 秒建立监听，探测均为匿名请求。

该轮采用 `development` 原件和本地试装签名。隔离 profile 临时适配试装信任和合成邮箱传输，结束后改动的两个 Host 模块与制品内归档逐字节一致。沙箱只允许回环网络且禁止读取或写入本机用户目录。企业网络、正式签名安装及其他目标设备仍按 S1–S3 验收。

### macOS 桌面会话邮件入口

2026-12-03，Forge `0.1.27-test.3` 的 macOS arm64 员工 ZIP 与桌面 DMG 内置 Coremail `v1.23.1` 完整离线服务和 `dsh-mail`。两件使用同批 `development` 物料与本地试装签名。只读挂载并复制应用后，47 项载荷摘要与员工 ZIP 清单一致。

隔离应用使用包内 DSH `0.2.2-rc.5`。探测不可达时工作台在约 3.54 秒建立监听，组件保持准备完成，业务数据目录未创建。合成账号完成连接后，工作台在约 0.75 秒建立监听，匿名探测触发健康服务。原生桌面会话入口由 HTTP 204 转为 200，浏览器实际加载同版 `dsh-mail` 脚本并显示「邮件」入口。网络限于回环，文件沙箱禁止访问本机用户目录。正式签名、企业网络和其他目标设备仍按对应门禁验收。

打包回归覆盖 DSH 包根入口与私版 Client 装配。取消回归在已打开文件的属性检查结束时触发会话取消，校验在构造文件流前退出。修复前的实际内置宿主在这一时序因未捕获的 `AbortError` 退出。

## Forge 0.1.28 基线试装

2026-12-03，以 `v0.1.28` 对应的主线提交 `9179af37` 和集成分支 `5ca21ed2` 制作 `0.1.28-test.1`。各平台使用同一隔离制包提交 `f9bd2fdf`，包内锁定当时最新正式 Release `v1.23.1`，包含完整 Coremail 服务与同版 `dsh-mail`。制品使用 `development` 原件与本地试装签名。

- macOS arm64 只读挂载 DMG 后回读应用版本及 47 项资产摘要。在隔离目录运行复制件，端点不可达时约 3.20 秒建立鉴权监听，组件保持已准备且未创建业务数据目录。回环端点恢复、合成账号完成连接后，重启约 0.71 秒建立监听，匿名探测触发健康服务。
- Windows x64 分别从 NSIS 安装器和便携 ZIP 解出实际载荷，确认应用为 x64、包内版本与来源提交一致，两件各通过 47 项资产摘要校验。安装和自动启用待 Windows x64 实机复验。
- Linux arm64 在断网的 Debian 12 普通用户容器中，使用锁定的 DSH `0.2.2-rc.5`，经员工包 `installer/install-linux.sh` 安装，约 9.79 秒完成并写入组件准备回执。移走安装介质后通过 `dsh web` 启动。端点不可达时约 1.77 秒建立鉴权监听，组件保持已准备且未创建业务数据目录。回环端点恢复、合成账号完成连接后，重启约 1.13 秒建立监听，匿名探测触发健康服务。

同一 macOS 桌面进程的回环复验覆盖探测超时、恢复和再次断开。探测超时后服务保持停用且 Forge 响应鉴权请求。恢复回环端点后约 59.29 秒自动启动健康服务。随后断开端点，约 61.22 秒停用服务。桌面进程与准备回执保持一致，业务数据目录保留。

### 0.1.28-test.2 草稿交接

2026-12-03，Forge 功能分支 `f74dc255` 已纳入版本 `v0.1.29` 所指主线 `9857bfb3`。以隔离提交 `3e6e255f` 重打 `0.1.28-test.2`，继续使用该批锁定的 Coremail `v1.23.1` 开发渠道物料。macOS arm64 DMG 与 Windows x64 NSIS、便携 ZIP 各通过 47 项载荷摘要回读。macOS arm64 与 Debian 12 arm64 隔离实装通过不可达保持停用、合成账号授权后可达自动启动。

Linux ARM64 桌面 DEB 从该草稿同一批员工 ZIP 生成。Linux x64 容器执行主线暂存与安装器入口，`dpkg-deb` 回读目标架构为 `arm64`，解包得到字节一致的员工清单和 47 项通过摘要校验的随包文件。断网的 Debian 12 ARM64 容器通过 `dpkg -i` 实装并启动桌面，Forge 工作台鉴权监听返回 HTTP 401，Coremail `1.23.1` 写入准备回执，受管状态为 `prepared`。

Windows 11 ARM64 来宾解包该草稿的便携 ZIP，使用系统 x64 仿真启动应用。来宾内计算的 ZIP SHA-256 与草稿附件一致。独立 DSH 和桌面数据目录首次启动后，Forge 工作台在回环地址返回 HTTP 401，Coremail `1.23.1` 写入 `coremail-managed-v2` 准备回执。按候选标识回读得到同一版本。来宾中已有活动安装缺少 v2 受管兼容材料，状态为 `update_required`，本轮完成启动、准备和只读状态核验。Windows 原生 x64、NSIS 安装、签名便携更新和组件启停继续按目标环境取证。

2026-12-03，沿用该便携包准备阶段留存的 x64 Node `24.21.0`，在 Windows 11 ARM64 x64 仿真中执行 `node --test tests/coremail-installation.test.mjs`。受管 Host 启动探测进程前后的对照用例确认，旧实现丢失父进程传入的 `LOCALAPPDATA`，修复后子进程收到原目录，一并通过会话撤回和闭包校验共 3 项。固定 Node 的 `pnpm check` 通过 6,866 项，跳过 4 项。

私有工作流把 Linux ARM64 DEB 调度到 Ubuntu x64，匹配打包器内置的 x64 FPM。定向用例在旧路由失败，修正后通过。固定 Node `24.21.0` 和 pnpm `11.28.5` 的 `pnpm check` 用时约 67.9 秒，6863 项通过、4 项跳过。私有托管作业仍待实际交付环境取证。

Heluo Forge Draft Release `467456583` 交接三份员工 ZIP、macOS DMG、Windows NSIS 和便携 ZIP、Linux ARM64 DEB、Windows 更新元数据、测试公钥与两份 SHA-256 校验文件。固定 ID 回读为草稿，11 件附件的状态和摘要与上传回执一致。匿名请求访问草稿及每个附件均返回 HTTP 404。

正式签名、真实企业端点与目标终端按 S1–S3 验收。

### 0.1.30-test.1 草稿交接

2026-12-03，基于 Forge `v0.1.30`、集成提交 `ba6faeba` 和隔离制包提交 `a907acee`，生成 Coremail `v1.23.1` 开发渠道试装包。三份员工 ZIP、macOS arm64 DMG、Windows x64 NSIS 与便携 ZIP、Linux arm64 DEB 各通过 47 项随包资产摘要回读。macOS arm64 从 DMG 复制到隔离目录，端点不可达时约 3.54 秒建立鉴权监听，组件保持已准备。回环端点可达且合成账号完成连接后，约 1.06 秒建立监听，后台探测触发服务启动。Debian 12 arm64 断网实装 DEB，工作台返回鉴权 HTTP 401，Coremail 回读状态为 `prepared`。

Heluo Forge Draft Release `467608552` 回读为草稿。10 件附件的字节数和 SHA-256 与上传前一致，匿名访问草稿及所有附件均返回 HTTP 404。Windows 原生安装、生产签名及真实企业联调按 S1–S3 验收。

### 0.1.30-test.2 macOS 草稿交接

2026-12-04，基于集成提交 `e9a6aa6f` 和隔离试装提交 `af9a194f`，复核 GitHub Latest `v1.23.1` 的八件原件，并以 `development` 试装闭包制作 macOS arm64 员工 ZIP 与 DMG。只读挂载后，员工清单和 49 项载荷摘要与同批 ZIP 一致。安装器和私版 Host 内的闭包与配置摘要均匹配随包组件清单。

从 DMG 复制的应用在独立用户目录启动，测试网络仅允许回环。端点不可达时，Forge 在约 3.89 秒建立 HTTP 401 鉴权监听，Coremail 保持 `prepared`，未创建邮箱业务数据目录。合成账号完成本机授权且回环端点可达时，Forge 在约 1.06 秒建立鉴权监听，匿名探测后 Coremail 自动启动并返回 `running`、`healthy`。本轮验证覆盖开发闭包和模拟邮箱，正式签名制品及企业网络按 S1–S3 验收。

Heluo Forge Draft Release `468083668` 回读为 `v0.1.30-test.2` 草稿。DMG、员工 ZIP、开发信任 ZIP 与摘要清单共四件，远端字节数及 SHA-256 与上传前一致。匿名访问草稿及四件附件均返回 HTTP 404。

### 制包复验与会话恢复

2026-12-03，受控重跑凭原批准摘要在断网环境复验已锁批次。缺失批准摘要、摘要不符或锁中的资产名含目录时拒绝。两个不同提交的干净检出不能混用制包源码和工具。macOS arm64 使用已签验的开发渠道原件复验准备阶段，本批配置和策略均匹配时生成准备回执。分别更换批准的配置摘要和策略摘要后，两次准备均拒绝且无回执。

浏览器首个选择请求超时后，下一轮重试成功。切换会话会停止旧选择重试并取消旧 Client 加载。Host 在挂载前重新校验签名安装树，包括与准备目录同路径的情况。固定 Node `24.21.0` 和 pnpm `11.28.5` 的全量检查用时约 71 秒，6867 项测试通过、4 项跳过。真实适配器撤权和 Windows 共享安装的入口形态按上游协作项联验。

Windows 11 ARM64 来宾机使用 x64 仿真和包内 Node `24.21.0`，运行 13 项员工 CLI 场景，覆盖 Web 冷装、同版复用、安装失败和载荷身份变化。使用可解析的 `.cmd` 启动器后，13 项通过。

### 签名开发候选撤权与 Windows 准备复验

2026-12-03，按签名和资产摘要独立核验 Coremail `v1.24.1` 的 `development` 草稿。原生 macOS DSH `0.2.2-rc.5` 双 profile 验证撤回一个会话后该会话两条旧路由返回 HTTP 404，另一个 profile 继续可用。草稿中同一份 Host 在上游回归中通过 4 项，旧正式版本在对应的 3 项新增撤权场景均失败。正式批次仍按最新正式 Release 取料。

在 Windows 11 ARM64 x64 仿真来宾中，实际员工 ZIP 的冷装复现了执行中的 `node.exe` 无法从暂存目录删除。复用同一 ZIP 的签名开发物料，在仅当前来宾账户可写的隔离目录运行修正后的准备入口，冷准备约 46.7 秒，同批复用约 28.5 秒，均回报 `staged`。冷准备结束后临时目录已清理。Windows 原生 x64 与普通 npm 已有安装的接管按上游协作项联验。

桌面后台回归使用合成员工包覆盖安装器摘要不符、缺少登记、组件路径大小写错误和 Node 版本字段超出约束。改动前安装器摘要不符仍通过、路径被归为摘要错误，运行时预检与诊断对版本字段的判定不同。修正后相关入口和工作区启动回归共 134 项通过。

### 正式版选版与撤权复验

2026-12-05，GitHub Latest 切换到正式 Release `v1.24.3`。Forge 选版器记录该 Release 的 8 项资产，按原发布 ID 重跑后，资产数和选版回执字节一致。发布索引及 Unix 安装归档的长度和 SHA-256 与 GitHub 元数据一致，索引渠道为 `development`。正式员工包仍需生产索引及各目标的签名闭包。

在 macOS arm64、Node `24.21.0` 和隔离用户目录上，从正式 Unix 安装归档解出离线运行时，复用上游现有用例验证内嵌的同版 `dsh-mail` 适配器。4 项通过，覆盖等待挂载时切换会话、证明到期、撤权后拒绝旧工具及在途 HTTP，以及另一 profile 继续可用。Forge 的 `tests/coremail-installation.test.mjs` 在同版 Node 上 5 项通过，确认 Host 传入取消信号和有效性判据。适配器用例使用回环服务和合成会话，正式员工包的原生宿主验收继续按 S2–S3 执行。

同日使用原生 macOS arm64 DSH `0.2.2-rc.5`、Node `24.21.0` 和 Chromium 复跑上游 `test/coremail-shared-first-run.test.js` 的首次安装用例，约 23 秒通过。隔离签名闭包驱动实际 Coremail Worker。离线准备保持服务未启动，合成账号完成本机连接后，Web 和 Desktop 读取同一实例。撤回 Web 后，旧工具被拒绝、HTTP 入口返回 404，Desktop 仍返回 200。Web 重挂载后，旧页面返回 403，新页面可用。两端释放后实例退出。网络只放行回环，测试未访问真实邮箱。

使用独立开发公钥回读正式 `v1.24.3` 的签名归档，将离线运行时内的受管模块、CLI 入口及邮件 Client 共 25 件与原生用例的输入逐字节对照，全部一致。原生用例使用本机隔离签名闭包，目标员工包的生产签发与安装验收仍按 S2–S3 执行。

### 首批目标签发原件审计

2026-12-05，通过上游 `coremail-forge-release.js lock`、`stage` 和 `audit` 核验正式 Latest `v1.24.3`。按同一 Release ID 暂存 8 件原件，使用既有试装交付的独立公钥验证 Unix 和 Windows 的 `development` 索引。两端审计读到完整离线运行时、`coremail-managed-v2` 和同版 `dsh-mail`。输入仅含上游 Release 原件，目标审计列出 Node、Chromium、原生依赖清单、分发授权证据与平台回执五类缺项。

另按 Forge 运行时锁回读两端官方 Node `24.21.0` 归档，来源摘要与官方校验表一致，原始许可证均可读。macOS arm64 从归档解出的 Node 在独立目录中运行 SQLite `3.53.4`，通过内存写入和读回。Windows `node.exe` 的 PE 机器类型为 x64，Windows 原生 SQLite 仍待目标回执。两端的归档与可执行文件摘要已交接上游。 [Forge 运行时锁](../../../services/forge-desktop/primary-runtime-lock.json)

现用 macOS arm64 Chromium 缓存的严格代码签名校验报告缺少签名资源。读取同版 Chrome for Testing `148.0.7778.96` 官方 macOS arm64 ZIP 的中央目录，主应用路径也缺少 `Contents/_CodeSignature/CodeResources`。目标签发需要满足严验的匹配 Chromium 归档及许可依据。

### Windows 重定向的 npm 启动器目录

2026-12-03，签验后的开发渠道运行时代码以合成 Windows 路径回读 npm 启动器位置。`APPDATA` 存在时使用重定向目录，缺失时使用用户默认的 Roaming 目录。随包安装器、离线准备器和工作区 Host 的三处现有用例分别核对子进程环境。修复前均复现 `APPDATA` 丢失，修复后两个相关套件共 90 项通过，覆盖核心安装、验证后执行、冷准备复用和会话撤回。Windows 11 ARM64 来宾使用 x64 Node `24.21.0` 执行同一源码的合成回归，9 项通过，用时约 14.6 秒。原生 Windows x64 接管已有安装及自动启用继续按联合验收取证。

桌面环境回归使用合成的登录 shell 和 GUI 环境核对准备入口的传参。原路径将额外变量一起传入，Windows 路径键保留原拼写。修正后只传准备所需的环境键，并将 `AppData`、`LocalAppData` 和 `Path` 映射到受管入口使用的键名。桌面策略、启动编排及内置运行时相关套件通过 97 项。

### Windows 已有 npm 安装的启动器验签

2026-12-03，Windows 11 ARM64 来宾使用 x64 Node `24.21.0` 和 npm `11.19.0`，从 Forge `0.1.30-test.1` 的 Coremail `v1.23.1` 开发渠道制品复制已验签的运行时。Forge `e63aee5b` 与上游标准安装校验均接受同一副本的 5,252 个签名文件。执行 `npm rebuild --offline --ignore-scripts --bin-links=true --no-audit --no-fund` 后，新增一个 `node_modules/.bin` 目录，内含无扩展名、`.cmd`、`.ps1` 普通文件各 8 个。Forge 返回 `COREMAIL_INSTALL_UNVERIFIED`，上游返回 `MANAGED_INSTALLED_RUNTIME_CHANGED`。仅将该目录移出试装副本，两套校验均恢复通过，复跑用时约 43 秒。原生 Windows x64 仍需用普通安装入口、原有启动器和同版签名闭包完成接管及启停验收。

2026-12-05，从正式 Release `v1.24.3` 的应用归档回读共享安装校验。该文件与 `v1.23.1` 的对应文件字节一致，依然只允许指向已签文件的 npm 符号链接。旧版 Forge 的共享树校验也拒绝上述普通 Windows 启动器。原生 Windows x64 的已有安装接管继续按上游协作项验收。

Forge Host 已接入上游候选的启动器验签模块。定向回归从现有安装树入口复现旧代码拒绝普通启动器，修复后相关套件共 6 项通过，覆盖标准安装省略两份策略默认文件、单份缺失拒绝、准备目录严格校验，以及启动器或验签模块被改写时拒绝。在 macOS 隔离目录模拟 Windows 分支，用 Node `24.21.0` 自带 npm 的 `cmd-shim 8.0.0` 生成三种真实启动器。候选模块通过全部三种，逐一改动时均拒绝，恢复原件后通过。原生 Windows x64 仍需使用含该模块的正式签名运行时验证完整接管和停用。

### 安装权限与私有制包诊断

2026-12-03 在 macOS arm64 的隔离目录移除合成员工包摘要表和组件文件的读权限。后台校验分别报告 `COMPONENT_READ_FAILED`，恢复权限后重新通过。回归在改动前分别观察到摘要表错误和诊断回退为布局错误。桌面首启、运行时预检和制包交接相关套件共 133 项通过，用时约 5.66 秒。运行时预检和诊断使用同一组固定原因。

私有制包步骤在回归中对无效批准摘要、缺少配置分别给出固定提示并退出。锁生成步骤用合成回执确认正式渠道在作业摘要提示批准后制包，试装渠道直接传递锁摘要。七段 Bash 通过语法校验。实际私有 Actions runner 和正式制品继续按 S1–S3 验收。

### Windows 冷装后的活动安装身份

2026-12-03，Windows 11 ARM64 来宾使用 x64 仿真从 Forge 0.1.30-test.1 员工 ZIP 准备 Coremail v1.23.1 development 物料。回环探测约 5.93 秒返回可达。首次连接使用上游允许的 120 秒请求预算，在第 61 秒返回 `MANAGED_INSTALL_CHANGED`。隔离目录中已有共享安装位置记录和活动版本指针，冷装依赖树未生成 `.bin` 目录。

同一隔离目录的只读对照通过访问权限和活动版本指针检查。记录中的用户目录与进程使用的目录仅路径大小写不同，位置读取返回 `MANAGED_INSTALLATION_CONFLICT`。按记录中的路径写法复跑后，安装状态为 `matched`。运行时签验确认版本目录、构建 ID 与制品摘要一致，活动应用路径和签验返回的应用路径大小写不同，系统返回相同的设备与文件 ID，复验仍返回 `MANAGED_INSTALL_CHANGED`。原生 Windows x64 冷装与普通 npm 已有安装接管仍待 S2–S3 取证。

Forge Host 的连接路由使用合成受管响应复现首连预算缺失。修正后手动连接请求发送 120 秒执行预算，进程上限为 122.5 秒。当轮后台探测使用 5 秒执行预算和 7.5 秒进程上限。等待期间连接状态为待完成，成功时可获取本机连接页，取消后触发本轮取消信号，并向受管进程发送释放请求。原生 Windows 实装按联合验收取证。

2026-12-03，Windows 11 ARM64 来宾的 x64 Node `24.21.0` 复现 Forge 准备回执缺失。宿主目录已存在且可访问，实际目录 `Profiles/Web` 与默认路径仅大小写不同。原版准备 CLI 启动受管准备后仍返回 `COREMAIL_PREPARATION_FAILED`。以 Windows 路径语义确认目录身份后，隔离签名夹具连续两次写入有效回执，目录联接指向其他位置时仍被拒绝，原回执保留。Windows 来宾与 macOS 的准备与 Host 套件各通过 5 项。

### Windows 后台探测执行时限

2026-12-03，Windows 11 ARM64 来宾使用 x64 Node `24.21.0` 与同一隔离的 Coremail `v1.23.1` 签名开发物料，交替探测可达的回环 HTTPS 接口。5 秒执行预算下，两轮分别在约 6.30 秒和 5.33 秒返回 `MANAGED_TIMEOUT`，接口收到零次请求。10 秒执行预算下，两轮分别在约 5.86 秒和 5.63 秒报告可达，每轮只发送一次匿名请求，准备状态保持，邮件业务接口请求数为零。

Windows 原实现未通过现有 Host 用例的探测时限断言。修正后 Windows 来宾与 macOS 各通过 5 项安装与 Host 用例。Windows 的探测执行预算为 10 秒，进程上限为 12.5 秒。macOS 和 Linux 的执行预算与进程上限分别为 5 秒和 7.5 秒。原生 Windows x64 安装验收按 S2–S3 取证。

2026-12-04，在 Windows 11 ARM64 来宾的单用户隔离目录中，使用 Forge `f71786f4` 的准备脚本和 `0.1.30-test.1` 的试装签名物料冷装。x64 Node `24.21.0` 在约 45.81 秒写入已有 `Profiles/Web` 目录的准备回执。按 Forge 的执行时限调用受管入口，约 5.52 秒完成匿名回环探测，邮件业务接口请求数为零。随后首连进程在约 96.36 秒返回 `MANAGED_INSTALL_CHANGED`，进程未被超时终止。测试使用合成配置和独立信任，首次连接、服务启用及原生 Windows x64 安装待联验。

从正式版 `v1.23.1` 和候选 `v1.24.1` 的应用制品分别回读共享安装定位、共享运行时安装和受管控制器，三处实现的 SHA-256 一致。候选版的 `dsh-mail` 挂载适配器有独立变更。接管与首次连接仍以修正后的正式签名制品验收。
