# Coremail 随包交付与自动激活实施计划

## 文档信息

| 项 | 内容 |
| --- | --- |
| 文档编号 | CORP-DSH-PLAN-034 |
| 文档名称 | Coremail 随包交付与自动激活实施计划 |
| 版本 | V0.3.63 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 负责 | Heluo Forge 集成维护者 |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-03 |
| 门禁 | S0 接缝与发布隔离、S1 私版闭包、S2 合成与真组件集成、S3 目标设备与企业试点 |

> 编制依据包括详细设计所列 2026-12-01 上游制品取证及 Forge `af852cdd` 的发布、打包、首启与 profile 入口。运行时、信任链及企业邮箱待验。
>
> 关联文档：[Coremail 完整套件随包交付与自动激活设计](../design/coremail-bundled-activation.md)、[桌面成套打包计划](2026-11-19-desktop-bundle-packaging.md)、[Forge 工作项](https://github.com/hrygo/heluo-forge/issues/565)。

## 1. 开工、交接与放行

Forge 提供锁定 DSH 的可复跑样机、目标矩阵和受控构建入口。每个新企业交付批次在备料时解析上游最新正式 Release 并锁定候选，员工和 Desktop 各目标复用该锁。Coremail 提供受管契约与所选 Release 原件的可用证据，必要时提供同版签名伴随件。企业交付提供信任配置、探测 profile 与设备。现有制品和宿主行为的确认证据按设计第 1 节读取。

| 门禁 | 负责人、前置及可关闭判据 |
| --- | --- |
| S0 接缝与隔离 | Forge 先完成 F0 的公开负向验证并交锁定 DSH `0.2.2-rc.5` 样机。受控备料执行 F1 的选版步骤。Coremail 提供所选正式版原件接缝或同版伴随件及签名范围。双方回读受限角色下同会话装配、撤回和失败补偿的证据，冻结受管接口和信任锚。目标端点路径与响应判据由企业交付确认。S0 可用合成网络完成接缝测试。 |
| S1 私版闭包 | F0 通过后才能导入真实资产。S0 冻结后按所选版本和目标完成 F1 制品锁校验与 F2。上游签名、企业批准凭证、离线依赖、浏览器与再分发条件有证据，真实物理包通过最终回读。 |
| S2 集成 | F3–F4 合成夹具可并行准备。S0 冻结并有 S1 目标资产后，用锁定真实组件重跑状态机、权限撤回、故障补偿与升级恢复用例。 |
| S3 设备与试点 | 该目标的 S0、S1、S2 均已通过。目标设备验证冷机安装、企业网络、用户授权、停用和恢复，形成独立结果。正式放行要求该目标的 S0–S3 全部通过。 |

S0 不以关闭双方整单为前提。真实邮箱、原生设备与生产放行由 S3 记录。上游受管契约及候选交接记录明确命令、输入输出 Schema、版本和授权字段、错误映射、截止与取消、签名信任链、平台支持及锁定 DSH 装配判据。S0 签收时补齐本文和设计 §4 的复跑入口。所选版缺少闭包或同会话启停条件时暂停对应目标的放行。采用新的 Release 或替换锁定资产，按新批次重新核验受影响的门禁。

公开 Forge Issue 回填目标、版本、阶段、结果和受控证据编号。上游私有工单引用 Forge 工作项并提供实际交付位置。真实端点、签名材料、制品下载地址和摘要、原始日志及回执留在受控记录。

Forge 已回读实际员工 ZIP、独立插件包、macOS arm64 DMG、Windows x64 NSIS 与目录 ZIP，以及 Linux x64／arm64 DEB。官方 CLI、macOS arm64 DMG、Windows x64 目录 ZIP 和 Linux x64／arm64 DEB 的锁定 DSH 样机均通过，覆盖同页启停、旧引用拒绝、失败补偿及同一 DSH home 中两端共享后逐端撤回。S0 联合签收依赖上游受管接口、签名和平台闭包回执。 [集成验证记录](../design/verification/coremail-bundled-activation.md)

## 2. 文件与接口所有权

| 任务 | 新增文件 | 修改文件和负责的接口 |
| --- | --- | --- |
| F0 发布边界 | `scripts/seal-public-release.mjs`、`scripts/verify-public-draft-release.mjs`、`scripts/lib/public-release-receipt.mjs`、`tests/public-release-seal.test.mjs` | `.github/workflows/release-bundle.yml`、`.github/workflows/check.yml`、`scripts/lib/repo-rules.mjs`、`scripts/upload-draft-release.mjs`、`scripts/extract-plugin-assets.mjs` 及对应测试。公开作业封存实物，上传器核验回执与字节，最终作业只读核对整份草稿。独立插件绑定员工作业产物。Windows 实物演练通过手动只读作业复用正式制包和封存入口，并从回执匹配的目录 ZIP 启动内置宿主样机。 |
| S0 宿主样机 | `scripts/probe/run-coremail-s0.mjs`、`scripts/probe/fixtures/coremail-s0/`、`docs/design/verification/coremail-bundled-activation.md` | 使用锁定 DSH 和两个测试 profile 回读受限 Agent 工具、Host 资源、Client 图及 Chromium effect。并行模式验证撤回一端后另一端继续使用共享合成服务，最后释放时观察该进程退出。 |
| F1 选版、输入锁和私版封包 | `scripts/lib/coremail-release.mjs`、`tests/coremail-release.test.mjs` | `scripts/lib/private-bundle.mjs`、`scripts/release-delivery.mjs`、`scripts/build-employee-package.mjs`、`tests/release-delivery.test.mjs`、`tests/build-employee-package.test.mjs`。受控备料生成平台锁和原件输入，制作器校验后产出组件清单、平台子集与交付回执。 |
| F2 桌面实物回读 | — | `scripts/stage-desktop-payload.mjs`、`scripts/lib/desktop-after-pack.mjs`、`scripts/build-desktop-installer.mjs`、`tests/stage-desktop-payload.test.mjs`、`tests/build-desktop-installer.test.mjs`、`tests/build-desktop-zip.test.mjs`。用同一员工和桌面构建标识，核对 ASAR 外的唯一组件根。 |
| F3 本机准备 | `services/forge-desktop/src/coremail-runtime.mjs`、`services/forge-desktop/test/coremail-runtime.test.mjs` | `scripts/release-delivery.mjs`、`scripts/init-enterprise-plugin.mjs`、`services/forge-desktop/src/{diagnostic,first-run,main,shell}.mjs` 及对应测试。组装核心启动与独立邮件回执，向选定 profile 提供受管描述符。 |
| F4 Host 启停及状态 | `scripts/lib/coremail-host/`、`packages/forge-enterprise/src/managed-activation.mjs` | `scripts/lib/private-bundle.mjs` 在受控员工包加入 Host 模块及私版补丁。实际浏览器 Client 按当前会话及授予接线。 |
| F5 验收与运维 | `docs/design/verification/coremail-bundled-activation.md` | `docs/requirements/requirements-baseline.md`、`docs/architecture/public-enterprise-bundle.md`、`docs/design/services/desktop-shell.md` 和 `scripts/release-delivery.mjs` 的随包说明。仅在取得相应事实后同步范围、使用入口、可复跑结果与回退。 |

## 3. 可复跑的实现任务

### F0 公共和受控渠道先隔离

- [x] 用合成归档证明缺回执、混装、摘要变更、错渠道或错目标时上传器发送零 API 请求。正例上传回读过的字节，包含外层闭包、嵌套插件和 ASAR 的负例可复跑。
- [x] 公开 tag 工作流固定演练模式，每个作业从独立的 runner output 取得受信回执摘要。公开可上传候选只带核验过的原有内容，上传器匹配回执及其实际名称、格式、目标和摘要，检查器拒绝添加 Actions Artifact 上传步骤。
- [x] 员工和桌面候选共用制包器定义的品牌交付清单。可选桌面更新文件须在员工清单中声明，并与该次构建配置逐字节一致。夹具覆盖配置缺失、声明缺失和内容替换。
- [x] 公开仓工作流引用 `HELUO_COREMAIL_REPOSITORY_URL` 或 `HELUO_COREMAIL_PROBE_URL` 时仓库检查失败，验证点号和括号两种变量访问方式。
- [x] `node --test tests/upload-draft-release.test.mjs tests/check-repo.test.mjs` 和 `pnpm check:repo` 通过。受信回执及闭包回归观察到修复前失败、修复后通过。
- [x] 在隔离构建中回读实际员工 ZIP 和由其提取的两个插件 tgz。同尺寸替换在员工上传前及独立插件提取前被拒绝。草稿 API 使用内存夹具。
- [x] 草稿回读在清理旧插件前和作业结束前核对资产身份、大小和 SHA-256。内存夹具验证同尺寸摘要不符及缺失摘要均触发 `ASSET_MISMATCH`。
- [x] 站点作业组包前核对六路来源回执，下载后比对字节摘要。站点包和回执经过独立封存并上传至同一草稿。最终作业核对七路成功回执。离线夹具覆盖 15 件及含可选研发扩展的 16 件批次，拒绝缺件、残留、被替换的附件、跨运行回执和已发布 Release。仓库检查约束作业依赖、回执映射和必执行的核验命令。
- [x] 独立插件的封存器核对提取回执摘要及完整插件集合，上传器从封存回执读取来源，最终核验比对本次员工 ZIP 的草稿与资产身份。回归覆盖同名插件替换、来源摘要缺失和等字节重新上传员工 ZIP 后复用旧插件回执。
- [x] 以同一锁定 DSH 完成 macOS arm64 DMG 和 Linux x64／arm64 DEB 的实际封存回读。macOS DMG 和两种 Linux DEB 的内置 DSH 通过双 profile Chromium 样机。arm64 实包核对目标原生绑定和 PTY。
- [x] 在 `windows-2025` 以合成配置完成实际 Windows x64 NSIS 和目录 ZIP 封存回读，核验同次构建的桌面更新配置。从已封存的目录 ZIP 启动内置 DSH，通过双 profile Chromium 样机。手动演练作业只读，运行的 Actions Artifact 计数为 0。
- [x] 正式草稿核验 CLI 通过维护会话回读历史八件草稿。保留资产 ID 和大小的摘要篡改被拒，跨运行回执在联网前被拒。分支作业用 `contents: read` 令牌回读同一草稿得到 HTTP 403，正式核验入口按 GitHub 草稿访问所需权限配置，API 请求限于 GET。
- [x] 离线回放同一合成批次的真实员工 ZIP、两个独立插件和两份 Linux DEB。原版封存回执通过当前后续入口，八件草稿核验只使用三次 GET。macOS 与 Windows 三件使用占位。 [实物回放](../design/verification/coremail-bundled-activation.md#制包实物演练)
- [ ] 补齐正式目标 runner 的 tag 草稿发布取证，通过后按 S1 导入真实组件。

### F1 私版选版、制品锁与确认摘要

- [x] 私有备料和员工制包 CLI 分别从 GitHub environment 按名读取仓库和探测地址。原值只进入对应 CLI 内存。
- [ ] 在指定的私有制品环境设置 `HELUO_COREMAIL_REPOSITORY_URL` 和 `HELUO_COREMAIL_PROBE_URL`，配置对应的只读访问和批次存储。远端验收覆盖缺值、无效 URL、仓库身份不匹配及工作流日志无真实地址。
- [x] S0 只读选版校验配置的仓库地址与受信仓库 ID，通过 `/releases/latest` 记录正式 Release 的 ID、标签、时间及资产元数据。复验已有候选时按 ID 查询。实测回读 8 项资产，夹具覆盖无可用正式版、读取失败、草稿、预发布、同标签换件和新旧批次选版。
- [x] 备料入口在仓库检出目录外原子写入选版回执，绑定 Forge 构建标识和候选元数据摘要。跨进程重跑按 ID 复验，拒绝其他批次、回执覆盖和候选变化。
- [x] 同批备料入口按 Asset ID 流式写入原件，校验实际字节数和已声明摘要，完成后按 Release ID 复验，再原子发布受控暂存回执。合成响应覆盖授权跳转、同尺寸替换、截断、中断、超量、最终元数据变化和并发暂存。
- [x] 从隔离批次目录恢复两份回执和原件后，通过 `--verify-staged-assets` 在独立进程按固定 Release ID 和实物摘要复验。合成测试覆盖 Latest 前移、批次或元数据不符、缺件、多件、越界、链接及同尺寸替换。
- [x] 受控备料 CLI 从已配置的检出目录外批次根按 `tag + privateBuild + sourceCommit` 分配回执。合成验收覆盖新批次选版、阶段中断恢复、同批复验和冲突拒绝。
- [x] 受控签验入口将固定 Release 的资产原名、ID 与已复验的原件摘要配对。签验器按 ID 完整读取，并按实际消费的字节复验。合成验收拒绝复验后的同尺寸换件和提前结束，CLI 维持脱敏回显。 [签验输入回读](../design/verification/coremail-bundled-activation.md#f1-签验输入回读)
- [x] 受控签验入口提供一次性原件目录。整批原名与实物复验通过后才调用目录型签验器。回归覆盖晚期第二件换件、名字冲突、目录归属和正常或失败退出清理。合成闭包样机复用同一入口。 [目录交接验证](../design/verification/coremail-bundled-activation.md#f1-签验输入回读)
- [x] Forge 暂存并按固定 Release 复验合成原件，再以锁定原名交给 Coremail 的独立签验入口。合成闭包覆盖内置受管入口、同版伴随件和同版 `dsh-mail`，拒绝合成闭包进入生产验签及错公钥、错批次和同尺寸篡改。 [同版闭包签验联验](../design/verification/coremail-bundled-activation.md#同版闭包签验联验)
- [x] Forge 以构建批次、完整实测原件及按目标验签结果写入唯一的 `release-lock.json`。签验后复核暂存，重建按批准的锁字节摘要离线复验原件与签名闭包。合成联验覆盖同版伴随件、内置受管入口及生产入口的合成拒绝。 [受控制品锁与离线复验](../design/verification/coremail-bundled-activation.md#受控制品锁与离线复验)
- [x] 原生录锁用已固定 Release 的标签引用解析源码提交，拒绝外部传入的不同修订。离线复验仍读取批准的修订和锁摘要。
- [x] 现有备料命令提供 `--record-lock`，受控员工制包从 `HELUO_COREMAIL_BUILD_INPUT` 读取签验配置，私版确认绑定锁摘要、目标、企业 profile 和策略原件摘要。 [受控配置](../design/coremail-bundled-activation.md#4-受控配置探测与受管接口)
- [x] 受控试装使用 `private-test` 与 `development` 索引，生产使用 `private` 与 `production` 索引。受控备料已下载及验证正式发布原件。本机使用独立试装签名制成 macOS arm64 员工 ZIP。受控试装制包仍待可交付的同版目标闭包、测试 profile 和策略签发。
- [x] 私有员工 ZIP 工作流模板从批准的 Forge 标签和提交运行现有备料、签验、制包和解包回读入口，按目标生成单独的员工 ZIP。 [部署资产](../../deploy/README.md#coremail-员工包私有构建)
- [ ] 在指定私有 Actions 环境分别运行 `private` 和 `private-test`，以已批准制品锁、目标闭包和签名企业 profile 制作及回读员工 ZIP 与 Desktop 实物。
- [ ] 在私有制品环境配置持久批次根，验证跨 runner 恢复、原件传输以及成功转入签名制品锁的条件。
- [ ] 在私有制品环境接入正式上游标签提交、生产索引信任和批准的目标签名闭包。核对实际签名材料，写出第一份正式制品锁。独立重建按批准的锁与相同原件复验，新批次重新选版。
- [ ] 按 S0 确认的端点契约校验探测的 HTTPS origin 和匿名路径，将地址写入签名私版 profile，再将其摘要绑定本批回执。变更地址后重新生成 profile 和回执，并验证终端只从校验通过的 profile 读取。
- [ ] 增加坏签名、缺完整 app／WebUI／同版插件、错浏览器、同版异摘要、目录或链接越界、归档超限的回归。所选版目标闭包或受管接口未通过时暂停对应放行。合成模式独立运行。
- [ ] `verifyCoremailComponent(input)` 消费受控文件锁，返回规范化组件清单、平台匹配文件和签名结果。`planDigest` 绑定制品锁、企业策略摘要及构建标识，批准后重复核对。终端使用现有企业信任起点核验批准凭证。制包重试、离线安装和 Host 启动只消费所锁定输入，公版与单独插件包路径仅消费原有输入。
- [ ] 执行 `node --test tests/coremail-release.test.mjs tests/release-delivery.test.mjs tests/build-employee-package.test.mjs tests/private-bundle-boundary.test.mjs`。回读生成的员工 ZIP，断言失败不产生成功输出。独立提交。

### F2 物理包闭包与逐目标验收

- [x] 员工 CLI 将 `--corp` 写入企业插件版本。公共演练工作流用同一个 `PRIVATE_BUILD` 执行草稿防降号检查、员工 ZIP 和四个 Desktop 目标的员工资产制作。封签在读取各容器的员工清单和实际插件时核对预期构建号；同 tag、提交的错号制品被拒。 [构建号回读](../design/verification/coremail-bundled-activation.md#员工与桌面构建号)
- [x] Desktop `afterPack` 对照暂存与打包资源中的 Coremail 文件集合、长度和 SHA-256。两侧都没有组件时继续构建。有组件时要求清单和普通文件，拒绝缺件、额外文件、同尺寸换件和越过包边界的链接。测试签名闭包随员工 ZIP 和 macOS arm64 试验 DMG 通过只读回读，公开封存入口拒绝该 DMG。 [组件实物回读](../design/verification/coremail-bundled-activation.md#f2-组件实物回读)
- [x] Desktop 暂存阶段核对已声明的组件、目标及暂存包的实际摘要。已登记但组件根丢失的员工包无法生成桌面资产。
- [ ] 在 `resources/enterprise-assets/components/coremail/` 下暂存当前目标的一份有效载荷，以签核的员工子清单和 `SHA256SUMS` 描述。将私有作业生成的目标员工 ZIP 交给对应的原生 Desktop 作业，沿用桌面暂存及安装包构建入口。员工 ZIP 和 Desktop 安装包使用同一 `tag + privateBuild + sourceCommit` 和 Coremail 制品锁。已发布字节变化按既有规则提高构建号或版本。
- [ ] 为最终打包加回读和拒绝测试。对每个容器缺件、错架构、多份、改字节或缺许可逐项失败，记录浏览器冷启、必要系统库、压缩与安装后体积。保留回读失败的受控作业证据。
- [ ] 运行 `node --test tests/stage-desktop-payload.test.mjs tests/build-desktop-installer.test.mjs tests/build-desktop-zip.test.mjs`。当次制品用下表回读，独立提交。

| 制品 | 用于复跑的入口 |
| --- | --- |
| 员工 ZIP | `unzip -t <zip>` 后解至隔离目录，核对 `components/coremail/manifest.json`、全部声明目标和 `SHA256SUMS`。 |
| macOS arm64 DMG | `hdiutil attach -readonly -nobrowse <dmg>` 后读取 `.app/Contents/Resources/enterprise-assets`，结束后卸载镜像。 |
| Windows x64 NSIS／目录 ZIP | 在隔离 Windows 用户下执行安装器 `/S`，检查实际安装目录。目录 ZIP 解压后检查。两者都在 `resources/enterprise-assets` 回读。 |
| Linux x64／arm64 DEB | `dpkg-deb -f <deb> Architecture`，`dpkg-deb -x <deb> <temp-dir>`，核对对应 `resources/enterprise-assets`。银河麒麟另做对应设备 GUI／Web 实测。 |

Windows ARM64 员工 Web 作为既有候选单独取证。浏览器、Node 或宿主没有目标证据时保留该目标的待验状态。

### F3 在线无关的准备与核心首启

- [x] 桌面冷启动完整解析顶层摘要清单。只延后读取 `components/coremail/` 下的文件，保持对核心资产的校验。合成夹具覆盖含空格和中文的路径、组件文件被篡改、缺失或替换为同摘要的包外链接、移除组件后的重启，以及异常的核心或摘要清单。完整制品校验拒绝这三类组件故障。 桌面更新发现沿用核心校验边界。组件故障时仍可解析已声明且通过摘要校验的更新配置，更新文件被改写时跳过该配置。
- [x] 宿主样机通过 macOS arm64 DMG、Windows x64 目录 ZIP 和 Linux x64／arm64 DEB 中的独立 Node 执行 `node:sqlite` 写入与回读。样机拒绝同版本但禁用了 SQLite 的运行时。
- [x] 随包 `init-enterprise-plugin.mjs` 对核心安装成功的 `web` 检查实际 Node 24 LTS 与内存 SQLite。合成员工 ZIP 的真实启动器通过 macOS arm64 和断网 Linux x64／arm64 演练。旧包、普通 profile 和 dry-run 保持核心路径，组件预检失败保留核心退出码。 [员工 Web 验证记录](../design/verification/coremail-bundled-activation.md#员工-web-运行时预检)
- [x] 员工 Web 在核心安装成功或同版本复用后，先流式核对 `SHA256SUMS` 已登记的组件文件，再执行 Node 与 SQLite 预检。回归覆盖含空格和中文路径、同尺寸改动、摘要表缺失和重复、同字节包外链接、已登记文件与整根缺失、恢复后重跑。核心安装结果和旧包、自定义 profile、dry-run 路径保持可用。 [员工 Web 完整性验证](../design/verification/coremail-bundled-activation.md#员工-web-运行时预检)
- [x] 原生 Windows x64 runner 解包含成员工 ZIP 后执行 `install-windows.cmd`，分别核验 SQLite 可用和禁用时的同版 Web 安装路径。 [Windows 员工 ZIP 验证记录](../design/verification/coremail-bundled-activation.md#员工-web-运行时预检)
- [x] 包内员工 CLI 在目标 profile 尚未创建时执行合成冷装。核心安装成功才出现 Coremail 预检结果，核心安装失败保留原退出码与结构化错误。 [员工 Web 验证记录](../design/verification/coremail-bundled-activation.md#员工-web-运行时预检)
- [x] Desktop 工作区呈现后对当前组件布局与随包独立 Node 做后台预检。窗口反复唤起仍单飞，确认退出和应用更新取消当前任务，迟到结果不写入诊断。Electron 替身验证生命周期，Linux arm64 实包资源与临时重封装的当前 Desktop 源码验证工作区触发。 [Desktop 预检验证记录](../design/verification/coremail-bundled-activation.md#desktop-后台运行时预检)
- [x] Desktop 工作区呈现后流式校验组件摘要。缺件、字节变化、链接或摘要清单打开后的文件身份失配均跳过运行时预检，只记录组件诊断。组件修复后重启复用核心首启标记。退出和更新取消完整性校验或运行时预检，并等待当前阶段结束。 [Desktop 离线完整性校验](../design/verification/coremail-bundled-activation.md#desktop-离线完整性校验)
- [x] Desktop 壳在工作区可见、组件校验与 Node／SQLite 预检通过后，为 `heluo-desktop` 执行可注入的准备阶段。合成夹具覆盖含空格和中文的路径、准备挂起、退出及更新取消、失败后重启、移走组件载荷后的核心启动和合成回执保留。 [Desktop 离线准备接缝](../design/verification/coremail-bundled-activation.md#desktop-离线准备接缝)
- [x] 员工 Web 的同包核心制品、完整性和运行时预检完成后调用离线准备。冷装、同版复用、失败后重跑及独立脱敏结果覆盖适配器边界。Desktop 在适配器结果处理失败后结束后台任务，退出流程继续。 [员工 Web 离线准备接缝](../design/verification/coremail-bundled-activation.md#员工-web-离线准备接缝)
- [x] 随包准备器和私版 Host 共用终端信任目录规则。默认读取 DSH 数据目录的 `trust/coremail/`，运维可指定绝对目录。实际已签材料的企业配发与冷装仍按目标验收。
- [x] 含 Coremail 的员工包启动器默认选择 `web`。隔离 macOS 使用实物启动器从仅有官方 `desktop` 的 DSH home 创建并登记 `web`。完整 `development` 本机试装包已在断网的新 profile 中冷装、写入 v2 准备回执，并在移除介质后启动锁定版 DSH。 [员工 Web 试装记录](../design/verification/coremail-bundled-activation.md#员工-web-离线准备接缝)
- [x] macOS arm64 完整 `development` 试装 DMG 在卸载镜像后冷启，工作区成功加载，桌面后台核对完整性与随包运行时，并在隔离 `heluo-desktop` 中写出 v2 准备回执。 [Desktop 试装记录](../design/verification/coremail-bundled-activation.md#desktop-离线准备接缝)
- [ ] 受控员工包从正式 Web 和 Desktop 入口复用签验后执行的离线准备器。实际冷装核对签名闭包、目标 Node、移除安装介质后的回执与启动入口。
- [x] 员工 Web 和 Desktop 在摘要表或组件文件打开后、读取前复核包根、父目录和目标文件身份。故障注入覆盖路径身份变化后停止读取、关闭句柄、跳过准备并保留核心结果。 [Desktop 离线完整性校验](../design/verification/coremail-bundled-activation.md#desktop-离线完整性校验)
- [ ] 随正式签名的员工 Web 与 Desktop 制品复跑冷机、断网准备、校验失败和重启重试。员工 Web 移除安装介质后从已安装 profile 启动并读取独立回执。保留旧包、普通 profile 和 `--dry-run` 的核心行为。
- [ ] 员工 Web 与 Desktop 在运行时预检通过后独立准备已验签的组件。Desktop 将准备接入工作区就绪后的后台任务和退出／升级取消链。后台先核验路径归属、无符号链接和普通文件类型，再读取组件内容。首启标记与邮件回执独立，Host 只读消费经校验且版本匹配的回执。
- [ ] 执行 `node --test tests/init-enterprise-plugin.test.mjs tests/bundle-install-rehearsal.test.mjs services/forge-desktop/test/first-run.test.mjs services/forge-desktop/test/shell.test.mjs`，并按目标验收正常入口使用实际签名回执、离线重启及移除安装介质后的行为。独立提交。

### F4 会话装配、补偿与升级

- [x] 在同一隔离 DSH home 内并行运行 `web` 和 `heluo-desktop`。两端同时持有一个合成服务进程，撤回一端时核对旧访问拒绝和另一端可用，最后一端释放时核对进程退出。macOS 官方 CLI、DMG 内置宿主和 Windows x64 目录 ZIP 内置宿主覆盖同页 Chromium。Linux x64 和 arm64 的断网容器通过顺序及并行宿主样机，对应 DEB 的内置 DSH 均完成断网 Chromium 复跑。
- [x] macOS 官方 CLI、封存 DMG 和封存 Linux x64 DEB 的内嵌 DSH 通过双 profile 正常 Host 退出样机。首端退出由组件销毁回调收回其合成持有权，另一端仍用同一服务进程。最后一端退出后该进程停止。桌面 GUI 退出与 Windows 信号行为仍按目标验收。
- [x] 合成样机确认两张票均可访问同一健康子进程，先挂载 Desktop 入口，再令 Web 挂载失败。锁定 DSH 回读失败端的 Host 资源、工具和 Client 图均已清除，失败端旧票返回 403，Desktop 入口在同一进程继续可用。最后一份持有权释放后共享进程退出。 [挂载失败实测](../design/verification/coremail-bundled-activation.md#共享服务健康后挂载失败)
- [x] 锁定 DSH 样机在 Web 撤回旧授予并挂载替代授予后收到旧请求的成功回执。补偿只释放旧票，替代授予和 Desktop 继续使用同一进程，最后一票释放后进程退出。macOS 官方 CLI 与封存 Linux arm64 DEB 的内嵌 CLI 已通过。 [迟到成功实测](../design/verification/coremail-bundled-activation.md#旧授予的迟到成功)
- [x] Forge 样机通过 `--managed-fixture` 读取 Coremail 独立候选夹具。锁定 DSH 的两端在同一隔离 home 内以各自的 Agent 会话授予访问同一候选进程。旧授予由进程拒绝，最后一次释放后验证退出，待两端完成回读再清理目录。macOS 官方 CLI 的常规撤回、挂载失败和正常 Host 退出通过。封存 Linux arm64 和 x64 DEB 的内嵌 DSH 在断网容器通过同三项，x64 为跨架构用户态。封存 Windows x64 目录 ZIP 在断网 ARM64 来宾机以 x64 仿真通过常规撤回与挂载失败，原生 x64 冷机稳定性和 GUI 退出待验。 [受管接口联合样机](../design/verification/coremail-bundled-activation.md#双-profile-受管接口联合样机)
- [x] macOS arm64 的锁定 DSH 以测试签名闭包加载 Coremail 产品候选和同版 `dsh-mail`。两 profile 共享实际 worker，逐端撤回与最后一端退出通过。 [产品候选联验](../design/verification/coremail-bundled-activation.md#双-profile-产品候选联合验证)
- [x] macOS arm64 的同一产品候选通过双 Host 强制终止。先终止 Web 后，原 CLI 立即失效，worker 在其租期到期后拒绝旧授权。Desktop 使用同一实例继续运行。终止最后一端后，worker 在末次租期到期后自行关闭进程和监听。测试签名、浏览器实际装配和其余平台的验收范围见验证记录。 [产品候选崩溃回收](../design/verification/coremail-bundled-activation.md#双-profile-产品候选联合验证)
- [x] Forge 合成样机在锁定 DSH 的每个 Host 启动两个不同会话的 `workspace-write` Agent。启用和重新启用时只有属主能派发受管工具与取得 ShellEnv 合成标记。另一 Agent 和无 Agent 的调用在每个相位均被拒绝。 [同 Host 会话隔离复跑](../design/verification/coremail-bundled-activation.md#同-host-会话隔离)
- [x] 在 macOS arm64 的锁定原生 DSH 上复跑测试签名的实际候选。同 Host 的其他 Agent、无 Agent、旧授予与跨 profile 调用被拒绝。两端通过属主工具、受管 CLI 和 Skill 访问同一实例。Chromium 验证逐端撤回、重新授予和旧 Client 拒绝，最后一份持有权释放后进程停止。 [原生候选复跑](../design/verification/coremail-bundled-activation.md#原生-dsh-会话隔离与浏览器撤回)
- [ ] 用正式签名闭包按目标复跑同 Host 会话、代次与浏览器 Client 门禁。核对冷启动稳定性及篡改时的错误回执。S0 待联合签收。
- [x] 锁定 DSH 的两个隔离 profile 通过合成启用门禁。无准备回执、禁用、探测不可达、证明到期或换代、探测或取得持有权期间禁用、归属冲突和服务不健康时，当前会话均无受管入口。有效证明经同一入口实际挂载并撤回。四个独立变异核对证明到期、代次、挂载前复查和本次持有权释放。 [启用门禁证据](../design/verification/coremail-bundled-activation.md#锁定-dsh-的启用门禁)
- [x] 锁定 DSH 样机复用 Forge 单次激活编排。两个 profile 各验证 15 个启用场景，覆盖安装和会话绑定、同会话异请求回执、挂载阶段到期，以及撤回时仍在途的 HTTP 和工具结果。单测确认先撤回、再卸载、最后释放本轮持有权。 [锁定 DSH 的启用门禁](../design/verification/coremail-bundled-activation.md#锁定-dsh-的启用门禁)
- [x] 锁定 DSH 的两个 profile 各通过 16 个启用场景，包括挂载阶段时钟回拨。编排区分入口已关闭与释放尚未确认，交由组合层按本次请求键查证。 [锁定 DSH 的启用门禁](../design/verification/coremail-bundled-activation.md#锁定-dsh-的启用门禁)
- [ ] 在正式适配器中验收多会话单飞、来源签验、健康复核、证明续期及未知持有权查证。将健康后挂载失败和迟到成功接入正式会话编排，复验逐端撤回后旧 CLI、工具、HTTP 资源和进程状态。
- [x] 私版组合层注入实际 Host 模块，回读公私两版产物。在本机官方 DSH 上启动 `web` 和 `heluo-desktop`，暂未准备 Coremail 时两者均可用。 [私版 Host 装配验证](../design/verification/coremail-bundled-activation.md#私版-host-装配)
- [x] 在私版加入按当前会话授权的浏览器入口。Host 启动后独立后台探测，Agent 会话切换撤回旧入口。用锁定 DSH 和 Chromium 验证 Web 与 Desktop 均加载私版模块，当前会话无有效挂载时保持关闭。 [私版 Host 装配验证](../design/verification/coremail-bundled-activation.md#私版-host-装配)
- [x] 接入 v2 首次连接入口。按签名材料分别核验候选和活动安装身份。只有已验证可达的当前会话可发起连接，授权完成后由活动安装重新探测和启动。
- [x] macOS arm64 本机试装以合成账号在实际 Forge Web 验收探测与启用。可达时已连接账号自动启动完整服务并挂载 `dsh-mail`，不可达时保留安装且服务离线，工作台在两种情况下均可用。 [私版 Host 装配验证](../design/verification/coremail-bundled-activation.md#私版-host-装配)
- [ ] 使用原生签名材料和真实受管接口验收可达后整套启用、不可达时保持安装，以及首次连接、会话切换和撤回。
- [ ] 演练升级前准备、移除旧授予、备份、迁移、提交指针、重新校验。旧描述符与新数据代次不合或新描述符提交失败时保持组件关闭。覆盖 Windows 卸装重装保留数据、企业插件安装中断后的旧制品恢复、迁移后新写入只能继续修复的情形。
- [ ] 执行 `node --test packages/forge-enterprise/test/coremail-component.test.mjs tests/desktop-shell-contract.test.mjs` 和 `pnpm check`。锁定 DSH 的两个受管 profiles 分别联验实质入口。独立提交。

### F5 私版试点与状态回写

首个受控批次优先复用 macOS arm64 的实物试装路径。同批员工 ZIP 和 DMG 在干净的隔离 profile 中分别验证首装、首次连接、已授权后的可达自动启用和不可达保持未启用。Windows x64 和其余目标按各自的原生包与设备取证。

- [ ] 员工 Web 和 Desktop 按目标分别验收。禁止公网时做冷机准备，分别取企业邮箱不可达、真实可达、切换、授权和故障恢复的证据。只有达到发信授权门禁的独立夹具才执行投递验证。
- [ ] 收据包含门禁编号、目标、构建、锁定产品和宿主版本、命令、预期及实际结果、限制。公开验证记录和 Forge Issue 仅引用脱敏编号。受控制品域保存实际资产摘要、浏览器和测试详情。
- [ ] 回读内部交付件，证明暂停策略和恢复步骤生效，登记本目标 S0–S3。同步已确认的范围与实测记录。每批验证单独提交。发布走既有授权通道。

## 4. 待验事实

| 待验事实 | 归属 | 截止门禁 |
| --- | --- | --- |
| 所选最新正式版的受管接缝或同版签名伴随件，签名／再分发范围与支持平台 | Coremail 与 Forge 交付维护者 | S0／S1 |
| 私有 Actions 环境、上游仓库身份、企业端点判据、受管 CA 与代理 | Coremail 与企业交付 | S0 契约，S1 配置，S3 实测 |
| 正式目标 runner 的 tag 草稿发布 | Forge 交付维护者 | F0 |
| DSH 同会话启停、限制角色、副作用撤回 | Forge 集成维护者 | S0 样机已验证，S2 真实组件集成 |
| 迁移、数据完整性和跨代次恢复 | Coremail 与 Forge 集成维护者 | S2 |
| 物理包、原生浏览器与 Windows ARM64 Web 候选 | Forge 与目标设备提供方 | S3 |
