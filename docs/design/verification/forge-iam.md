# forge-iam 实现与验证记录

本页区分仓库离线用例、本机探针、历史实机记录和待企业联调事项。设计约束见[IAM 接入详细设计](../plugins/forge-iam.md)，模块准入见[设计索引](../README.md#22-实现与验证入口)。

**图片请求回归**（2026-12-16，macOS arm64，Node 24.22.3，DSH 0.3.0-rc.2，[#1039](https://github.com/hrygo/heluo-forge/issues/1039)）。[企业模型探针](../../../scripts/probe/run-iam-managed-models-probe.mjs)使用实际附件存储、模型适配器、合成 PNG、模拟 IAM 和回环网关。修复前图片字节上限为 `NaN`，附件服务报 `INVALID_ATTACHMENT_REF`，网关未收到图片请求。只改错误分类时，图片占位文本会触发探针失败。

补齐预算后，直接发图、带图历史追问和模拟 `read_image` 返回图片各发出一次含图片数据的请求，纯文字请求不带图。[宿主测试](../../../tests/forge-enterprise-host.test.mjs)在锁定版 DSH 环境运行该探针。适配器返回的单图上限与编码目标均为 786432 字节（768 KiB）。在隔离进程中将配置上限降到 1 KiB 后，探针因实际值 1024 与期望值 786432 不符而失败。

**图片降级与诊断**（2026-12-16，同一环境）。[运行时回归](../../../packages/forge-core-iam/test/managed-models.test.mjs)在启用模型调用统计时覆盖抛异常和返回失败分片两条路径。修复前，无效引用触发 `ReferenceError`，`IMAGE_REQUEST_TOO_LARGE` 与 `INVALID_IMAGE` 被报为网关调用失败。修复后三类错误均只用占位文本重试一次，诊断文件保留登记的内部码和 `local`，未写入原始错误消息或附件标识。锁定版宿主探针用无效引用触发实际附件服务拒绝，回环网关只收到一次不含图片的请求，模型调用统计记录成功和首个错误类别 `content`。

本地测试包的 Electron 与内嵌 DSH 模块已有三类有效图片到达回环网关的记录。新增降级场景尚未在员工包上复测。Windows x64 已安装客户端与企业网关的实际识图能力待验证。

**模型事件投影**（2026-12-15，macOS arm64，Node 24.22.3，锁定版 DSH 0.3.0-rc.2）。[本机断流探针](../../../scripts/probe/run-iam-stream-interruption-probe.mjs)使用回环 SSE。空流及部分输出的替换尝试各只有一条成功事件，重试数为一。真实 AgentLoop 的三次请求产生两次逻辑模型调用、一个完成轮次、一次工具执行和一条最终回复。未连接企业 IAM 或网关，说明见[桌面数据采集](../client-data-collection.md)。

**实现边界**：Host + Client 开发骨架；内置 SQLite 组合绑定单记录信任与网关联合 adapter，刷新和退出以 pending 状态及条件提交处理；旧网关 V1 不被采用，凭据保留且不覆盖，异常记录不自动修复。

**验证结果与限制**：本机合成测试不证明目标平台耐久提交、企业 IAM/UAG、真实授权或工具入口；未知 provider 不获写入信任，退出及远端撤销未知不报告成功。墓碑不等于物理删除；Client 走 interim route。

**Windows 取证环境**：本页标注 Windows 11 ARM64 的目标机记录（2026-12-05、2026-12-08）保留为当时版本的历史证据。Windows ARM64 自 2026-12-09 起不受支持（[需求基线](../../requirements/requirements-baseline.md) N12），此后的 Windows 取证在 x64 环境进行。

**网关迁移后的个人访问凭证**（2026-12-11，macOS arm64，Node 24.21.0，[issue #910](https://github.com/hrygo/heluo-forge/issues/910)）。隔离回归以 `f0bc8545` 为修复前基线：同一份已保存凭证先由预置地址 A 的实例写入，再由预置地址 B 的实例读取，取连接被 `IAM_GATEWAY_CREDENTIAL_REBIND_REQUIRED`（原因 `address-changed`）拒绝，摘要为 `rebind-required`，首选模型也无法保存。按项目负责人确认的口径（迁移后的新网关接受旧网关签发的个人凭证），绑定不再比较网关地址。修复后，同一凭证发往配置的地址 B，记录里的地址与凭证原值未被改写，A→B→A 全程使用同一凭证；迁移前选定的首选模型在迁移后仍然生效，首选模型也能继续保存；可信 issuer 同时变化时仍以 `issuer-changed` 拒绝，版本 2 记录仍要求一次重录。变异验证：判定恒为已绑定时 4 条身份与旧记录保护用例失败；`verifyGateway` 退回比较记录地址、发送目标退回只取记录地址时，迁移用例分别失败。界面回归确认重录状态显示原因与网关控制台入口（未配置链接时不显示入口），向导的凭证步骤同样给出说明，横幅与对话失败提示不再把网关地址列为原因；撤去对应分支时各用例失败。`pnpm check` 7676 条中 7636 通过、40 跳过、0 失败。未验证：真实企业网关迁移中新网关接受旧凭证，目标终端升级后的桌面实机表现。 [绑定回归](../../../packages/forge-core-iam/test/gateway-binding.test.mjs) · [设置页回归](../../../packages/forge-core-iam/test/client-managed-models.test.mjs) · [向导回归](../../../packages/forge-core-iam/test/client-onboarding-behavior.test.mjs) · [设计](../plugins/forge-iam.md#621-个人访问凭证与身份绑定)

**登记锁的持有者判定与首启降级**（2026-12-10，macOS arm64，Node 24.21.0）。Windows 试点机上 0.2.6 的首启在写入插件前以 `IAM_CLI_REGISTRATION_BUSY` 停止：诊断输出显示会话锁的属主进程号已属于一个系统服务，锁是此前被中断的首启留下的。隔离回归在未修版本上复现两点：只按进程号判活时该锁不回收；没有 CLI 登记的形态也因取不到锁而首启退出 1。修复后，取锁同时核对进程号与进程启动时间，启动晚于锁的进程不被当作持有者，锁被回收且该进程不受影响；真实持有者、启动时间无法读取或读数晚于当前时间，以及启动时间只比锁晚不足两秒时，锁保持原样。桌面端尚无 CLI 登记时，取不到锁不中止首启，登记结论由安装后的补做给出；有登记时仍在写入插件前停止。取不到锁时，安装器回显与桌面壳的首启日志记下锁名、属主进程号及两者的时间，不含路径。启动时间查询在 macOS 用系统 `ps` 实测。Windows 先问系统进程表，被拒绝时再查 CIM，读数以 .NET 计数换算，回归用例用固定计数钉住 1970、2000 与 2026-12-10 三个时刻。同一组用例已在 GitHub 托管运行器 `windows-2025` 与 `ubuntu-24.04-arm`（`ps`）上通过，见 [PR #890](https://github.com/hrygo/heluo-forge/pull/890)。两处运行器都在 UTC 时区，非 UTC 时区下 Windows 的读数未测；Windows 与 Linux 实机上进程号被系统服务复用的场景未测。 [登记锁回归](../../../tests/iam-cli-registration.test.mjs) · [首启回归](../../../tests/init-enterprise-plugin.test.mjs) · [桌面壳回归](../../../services/forge-desktop/test/shell-first-run.test.mjs) · [方案约束](../../plans/2026-12-04-iam-cli-distribution.md)

**命令登记的环境变化与同版本修复**（2026-12-05）。隔离回归确认同版本修复会替换旧启动器。Windows 11 ARM64 虚拟机用 Node 24.21.0 和仿真 x64 启动器核验用户登记。旧版在进程变量过期时漏报新终端的同名命令，并在卸载读取入口遇到短暂占用时失败。修复后正确提示用完整命令，读取和删除时遇到短暂占用都能重试。Debian 12 ARM64 容器运行以 `CGO_ENABLED=0` 构建的启动器，移除进程的 `HOME`，并通过 `libnss-extrausers` 提供测试账号。新版找到该账号的登记并拒绝故意损坏的登记文件，旧版找不到目标。成品安装与卸载仍按方案验收。 [登记回归](../../../tests/iam-cli-registration.test.mjs) · [启动器回归](../../../services/forge-cli-launcher/main_test.go) · [产品验收](../../plans/2026-12-04-iam-cli-distribution.md#7-产品验收)

**Windows 静默卸载的清理助手**（2026-12-05，Windows 11 ARM64 虚拟机，Node 24.21.0，NSIS 3.04）。用实际卸载宏编译合成卸载程序并以 `/S` 运行。助手无法启动或退出非零时，卸载进程以 2 退出并保留测试安装文件。助手退出 0 时进入后续步骤。Windows PowerShell 5.1 实测含空格、中文、英文单引号和弯单引号路径的 `--version` 检查命令。图形卸载与成品安装包按[产品验收](../../plans/2026-12-04-iam-cli-distribution.md#7-产品验收)执行。[卸载宏回归](../../../tests/build-desktop-installer.test.mjs)

**桌面启动缺少 `SHELL` 时的命令登记**（2026-12-05，macOS arm64、Node 24.21.0）。将 v0.1.36 模拟安装中的随包安装器、启动器和已安装插件制品复制到隔离目录，通过桌面壳的 `repairProfileCli` 核对。旧助手返回 `path-manual`，新开的 zsh 找不到命令。更新随包助手及摘要后，修复返回 `registered`，新开的 zsh 按名称执行 `heluo-forge --version`，返回 `heluo-forge cli/1`。重复修复保留原登记和单份 PATH 片段。缺少 Host 回执时，显式桌面身份查询退出 4，stdout 为空。员工安装器撤销该端后，新 zsh 再次找不到命令。本次核验使用既有安装的隔离副本，成品首装和目标端验收按方案执行。 [注册用例](../../../tests/iam-cli-registration.test.mjs) · [方案验收](../../plans/2026-12-04-iam-cli-distribution.md#7-产品验收)

**登录 PATH 已覆盖时的登记结论与修复实测**（2026-12-08，macOS arm64，Node.js 24.21.0、Go 1.27.4）。本机存在 `~/.zshenv` 时安装器不改写启动文件，桌面修复对已能按名称解析的安装返回 `path-manual`，而新开的 zsh 登录环境按名称解析到 `~/.local/bin/heluo-forge`，版本为 `heluo-forge cli/1`。本次改动后，随包安装器接收桌面壳已核验的登录 PATH：目标目录在其分段中报 `registered`，缺失或指向别的目录仍报 `path-manual`，并继续不改写启动文件；未声明该能力的旧安装器不收到该字段。登记回归与桌面壳回归覆盖上述结论，撤去改动时新增用例失败。同日在本机移走共享命令后执行桌面修复（同一 `repairCli` 入口），启动器按原摘要恢复（sha256 `345dacbbe3c4…`），`heluo-forge auth whoami --json` 退出 0 并返回原登录主体。本机已安装应用同步了安装器脚本、启动器二进制与清单摘要（原文件备份、首启标记与新的清单摘要对齐，应用归档未改动），随后在普通环境与只读文件系统两种条件下复测：`heluo-forge auth whoami --json` 均返回 `ready`、退出 0；修复按壳层传入的登录环境与已验证标记返回 `registered`，把已验证标记改为否时仍返回 `path-manual`。同一修复重新发布缺失的共享命令后，命令摘要与包内二进制一致并再次以 `registered` 结算；本次替换未改动 `app.asar`，壳层与安装器的登录取证字段随正式制包一并交付。 [登记回归](../../../tests/iam-cli-registration.test.mjs) · [桌面壳回归](../../../services/forge-desktop/test/shell-first-run.test.mjs) · [方案验收](../../plans/2026-12-04-iam-cli-distribution.md#7-产品验收)

**只读执行环境中的身份自查**（2026-12-08，macOS arm64，Go 1.27.4、Node.js 24.21.0）。默认 `workspace-write` 会话中，Agent 执行的 `heluo-forge auth whoami --json` 退出 4、stdout 为空，stderr 为 `IAM_CLI_TARGET_UNAVAILABLE`；同一命令在 `danger-full-access` 会话退出 0，返回 `status: ready`、`signedIn: true` 与原登录主体。探针确认拒绝来自登记目录写入：在该会话中于 `$HOME` 建目录返回 `Operation not permitted`，启动器停在登记锁上并丢弃已缓冲的子进程结果。本次改动后，登记锁因权限被拒时不创建锁，改为按同一组登记、绑定代号与物理目录证据复核：证据未变即以原子进程输出与退出码返回，证据在调用期间变化仍退出 4 且不保留子进程 stderr。启动器回归覆盖两种情形，撤去改动时前者的用例失败。生效需随下次制包重建启动器与员工包。 [启动器回归](../../../services/forge-cli-launcher/main_test.go) · [方案验收](../../plans/2026-12-04-iam-cli-distribution.md#7-产品验收)

**跨平台命令发现与撤销**（2026-12-05，Node 24.21.0、Go 1.27.4）。macOS arm64 和 Debian 12 Linux ARM64/x64 容器运行 bash、zsh 及原生启动器回归。旧启动片段在空 PATH 时优先执行了当前目录的同名程序。修复后解析到产品入口，能升级或撤销旧片段。在两个 Linux 架构的隔离账号中，以缺少 `SHELL` 和 `HOME` 的环境登记实际 Go 启动器。旧启动器找不到登记，新启动器找到对应的桌面 profile 并按缺少 Host 回执拒绝身份查询。新 bash 按名称查到版本，重复修复保留登记，撤销最后一端后命令消失。Windows 11 ARM64 虚拟机用原生 ARM64 和仿真的 x64 Node 运行登记用例，注册表重定向至隔离测试键。x64 启动器通过按名称直调、旧环境下同名冲突检测、重复修复和撤销。旧代码在 ARM64 Node 下拒绝包内 x64 启动器，并在继承旧 PATH 时误报已登记。另复现了短暂文件占用中断 Windows 卸载，修复后重试通过。Windows 原生 x64 机器、NSIS 图形卸载和本次变更的成品首装仍按方案验收。[登记回归](../../../tests/iam-cli-registration.test.mjs) · [启动器回归](../../../services/forge-cli-launcher/main_test.go) · Windows ARM64 检查工作流已删除（该平台自 2026-12-09 起不受支持）

**用户级 CLI 分发**（2026-12-04，方案 V1.3 的选择规则，macOS arm64 隔离环境）。用 Node 24.21.0、DSH 0.2.2-rc.5、Go 1.27.4 制作并解包合成员工 ZIP。Web 使用包内安装脚本，桌面 profile 使用桌面安装入口，两个真实 DSH Host 均生成凭据绑定回执。Host 正常退出后，新开的 zsh 登录环境按名称解析 `heluo-forge`，默认 Web、显式桌面和覆盖桌面环境的显式 Web 均读回预期的登录状态、issuer 和 subject。初次挂载前及离线修改 Web 配置后，Web 查询退出 4 且 stdout 为空，后者不影响桌面查询。Node 直接调用桌面取票，返回预期的合成字节。删除共享命令后可恢复，撤销一端保留另一端，撤销最后一端移除产品入口。

四端启动器完成交叉构建。提交 `e6591f4a` 的 Windows x64 托管 runner 用 Node `execFile()` 从含空格的 PATH 目录直接调用原生启动器，并核验当前用户 Path 的登记、修复与撤销。Linux x64、ARM64 托管 runner 的启动器测试通过。图形安装包、Windows NSIS 实机卸载、Linux 目标机安装和企业 IAM 仍按平台验收。[托管检查](https://github.com/hrygo/heluo-forge/actions/runs/47260596445) · [方案与平台验收表](../../plans/2026-12-04-iam-cli-distribution.md#7-产品验收)

**CLI 绑定与分发回归**（2026-12-04，`ea6aeee2`，macOS arm64 隔离验证）。DSH 0.2.2-rc.5 启动 Web 和 `heluo-desktop` 专用 profile。Host 正常退出后，启动器读取所选端的预期合成主体。绑定代号切换时保留旧回执，查询退出 4 且 stdout 为空。profile 的组合顺序为旧研发在前、新底座在后时，真实 Host 解析到旧策略，启动器拒绝读取并保持 stdout 为空。策略门禁用例使用 DSH 的 `pwsh` 工具名和命令字段，验证取票被拒、身份自查可执行。发布用例覆盖 SHA 一致但架构错误的资产。安装回归覆盖新版不能启动时保留共享命令、存活安装恢复入口、撤销失败时保留已装插件和新 bash、zsh 进程按名称解析命令。该提交的五项必需检查通过，Windows 作业验证了 `execFile()` 按名称调用和当前用户 Path 的登记、修复与清理。[绑定回归](../../../packages/forge-core-credentials-keychain/test/cli-binding.test.mjs) · [策略回归](../../../packages/forge-core-policy/test/gate-store.test.mjs) · [安装回归](../../../tests/iam-cli-registration.test.mjs) · [产物回归](../../../tests/stage-desktop-payload.test.mjs) · [PR 检查](https://github.com/hrygo/heluo-forge/pull/659/checks)

**CLI 参数兼容与 Host 挂载故障**（2026-12-04，`ea6aeee2`，Node.js 24.21.0，macOS arm64）。从工作区直接执行 IAM CLI 脚本并在 `auth whoami --json` 后附加 `--verbose`，实测退出 64。旧入口对这类额外参数未做校验。原提交使用合成 Web profile、有效 CLI 登记和内存后端复现了绑定路径被目录占用时 Host 挂载中断。后续隔离回归区分旧代号明确不可用、撤销本地登记成功和无法确认撤销：前两类保留 Host 凭据服务，最后一类中止该插件挂载。目标机的真实权限、文件占用、Host 登录及恢复结果待验。[IAM CLI 解析](../../../packages/forge-core-iam/bin/heluo-forge.mjs) · [凭据插件挂载](../../../packages/forge-core-credentials-keychain/src/index.mjs)

**原生启动器与安装回归**（2026-12-04，macOS arm64，Go 1.27.4、Node.js 24.21.0）。启动器隔离用例验证：普通调用优先选择通过校验的桌面，桌面登记缺失、回执过期或 IAM 入口变更时才选 Web。显式选端或继承桌面环境固定目标；未登录或在途证据变化时不换端。登记锁竞争或在途证据变化时丢弃已缓冲输出；缺少策略装配指纹的目标不能被选中。合成员工 ZIP 和受管安装用例覆盖升级前撤销、统一包安装核验后发布、回退不复用已撤销代号及随包指南选端。zsh 启动目录不明或存在 `.zlogin` 时，安装器返回需手动配置，不改写启动文件。隔离的真实 zsh 登录终端覆盖了 `.zlogin` 在启动末尾重设 PATH 的情形。相同物理 profile 的别名可修复、撤销登记；登记未变化的桌面修复不占用结果提交的登记锁。Windows 上另有隔离 Path 中断与卸载归属回归，成品卸载仍待实机验证。Windows 绝对入口用合成同拓扑路径核验身份可查、直接取票和存档仍被拒，非 Windows 实机证据。[启动器回归](../../../services/forge-cli-launcher/main_test.go) · [登记回归](../../../tests/iam-cli-registration.test.mjs)

**实际 Host 回执**（2026-12-04，macOS arm64，锁定 DSH 0.2.2-rc.5）。以隔离 profile 启动随包构建的企业底座：Web 和带受管就绪覆盖层的桌面在企业 IAM 已就绪、员工未登录时均发布绑定回执，回执包含策略装配源码摘要；Web 停用 IAM 时，即使凭据与策略仍挂载也不发布回执。额外启动覆盖层不发布回执。绑定路径被同名目录阻挡时不发布回执，但凭据服务仍挂载。未使用企业凭据或图形安装包。 [实测用例](../../../tests/forge-enterprise-host.test.mjs)

**目录绑定与修复回归**（2026-12-04，macOS arm64，Go 1.27.4、Node.js 24.21.0）。启动器在父目录别名重指向、数据或密钥目录重建、回执格式过旧时拒绝读取。真实 IAM CLI 等待 stdin 时切换绑定或占用安装维护锁，退出 4 且未创建 SQLite 存储；绑定有效时预置的合成密钥可由凭据服务读回。安装器正常修复清理已退出进程留下的登记锁，并保留在用的锁。启动器替换前后中断可恢复或按归属撤销。桌面首启归档和相对 `DSH_HOME` 下的启动修复通过壳层用例。Windows x64 与 Linux arm64 启动器通过测试二进制交叉编译，平台运行结果按托管检查记录。 [启动器回归](../../../services/forge-cli-launcher/main_test.go) · [密钥管理回归](../../../packages/forge-core-iam/test/cli-reader.test.mjs) · [安装回归](../../../tests/iam-cli-registration.test.mjs) · [桌面回归](../../../services/forge-desktop/test/shell-profile-reset.test.mjs) · [PR 检查](https://github.com/hrygo/heluo-forge/pull/659/checks)

**管理写入、挂载与 PATH 恢复**（2026-12-04，macOS arm64，Node.js 24.21.0，合成凭据）。在 `00cde45b` 上复现了四种行为：等待 stdin 期间的旧写入接口在撤销后仍可被调用，真实 DSH Host 的位置服务跟随重指向的别名，无既有绑定时建锁失败会中止凭据挂载，POSIX 归属记录写入失败后卸载遗留启动片段。对应回归已通过。混装或撤销时 CLI 退出 4，stdout 为空且无写入，有效绑定仍可预置并由 Host 读回；旧 CLI 交给新凭据包的绑定证明也继续被核对。真实 DSH 0.2.2-rc.5 核对了位置服务发布的实际目录，离线用例核对了策略重新装载时的实际保护范围。故障注入用例在无旧代号时保留凭据服务，有旧代号且无法确认停用时拒绝挂载。第二个启动文件归属无法保存时保持原文，最后撤销能还原第一个启动文件。 [管理用例](../../../packages/forge-core-iam/test/cli-reader.test.mjs) · [绑定用例](../../../packages/forge-core-credentials-keychain/test/cli-binding.test.mjs) · [真实 Host 用例](../../../tests/forge-enterprise-host.test.mjs) · [策略装配用例](../../../packages/forge-core-policy/test/installer-store.test.mjs) · [登记用例](../../../tests/iam-cli-registration.test.mjs)

**受管目录、维护与撤销**（2026-12-04，macOS arm64 隔离验证）。DSH 0.2.2-rc.5 在自定义目录且未设置 CLI 环境变量时发布有效回执，守卫在别名重指向后仍覆盖实际数据与密钥目录。等待 stdin 时删除安装回执或改动 IAM 入口，CLI 退出 4 且未写库。维护锁占用期间，桌面升级和托盘重置均保留旧 profile 与首启记录。模拟最后一端清理失败后，同一运行时入口可重试并还原 PATH。Windows 使用托管作业中的隔离 Path 适配器复测，图形卸载留在目标机验收范围。 [真实 Host](../../../tests/forge-enterprise-host.test.mjs) · [CLI 管理](../../../packages/forge-core-iam/test/cli-reader.test.mjs) · [桌面归档](../../../services/forge-desktop/test/shell-profile-reset.test.mjs) · [卸载重试](../../../tests/iam-cli-registration.test.mjs)

**冷绑定故障和卸载终止**（2026-12-05，macOS arm64 隔离验证）。DSH 0.2.2-rc.5 的 Web Host 在绑定代号路径被同名目录阻挡时仍提供凭据服务，且自定义目录别名改指后仍保护实际数据目录与密钥目录。离线用例确认无既有代号且无其他持锁进程时，建锁失败保留惰性初始化。策略装配用例确认随包的直读 CLI 可能使用其他目录时仍保留实际目录的保护，并检查工具路径及命令参数中的存档指纹。Windows 安装器结构用例核对了已锁定的 electron-builder 模板和实际引用的 NSIS 回调，确认助手文件缺失会进入失败分支，助手无法启动或返回非零时，工作进程在删除文件前退出。图形与静默卸载过程仍待 Windows 目标机验收。 [真实 Host](../../../tests/forge-enterprise-host.test.mjs) · [冷启动故障用例](../../../packages/forge-core-credentials-keychain/test/cli-binding.test.mjs) · [策略装配测试](../../../packages/forge-core-policy/test/installer-store.test.mjs) · [安装器回调测试](../../../tests/build-desktop-installer.test.mjs)

**写事务等待与目录别名回归**（2026-12-05，macOS arm64，Node.js 24.21.0）。在 `67c1b251` 上复现了 SQLite 等待写锁期间配置变化后仍写入、Host 运行期间直读目录别名改指导致漏判，以及安装目录别名改指后修复接管旧登记。修复后，实际写事务在证据失效时拒绝提交，原记录保留，恢复配置后可重试。存档守卫覆盖环境变量和默认目录两条别名路径的改指与恢复。安装登记持有原物理路径，改指后仍可从原安装撤销。旧格式的两个登记副本一致时可迁移，发布中断后可重试。 [写事务](../../../packages/forge-core-credentials-keychain/test/cli-binding.test.mjs) · [策略装配](../../../packages/forge-core-policy/test/installer-store.test.mjs) · [登记迁移](../../../tests/iam-cli-registration.test.mjs)

**登记迁移中断与大小写别名**（2026-12-05，macOS arm64，Node.js 24.21.0、Go 1.27.4）。在 `bd7d863a` 上复现了旧登记迁移中断后改指别名导致原 profile 再操作失败，以及大小写不敏感卷的同根别名被拒绝。持久化物理归属后，即使旧别名已改指，原 profile 仍可恢复登记、在更新前撤下登记或卸载，新目标无法接管旧登记。同一物理根的大小写别名通过原生 CLI 选端、Host 发布回执、登记修复和撤销用例。 [登记恢复](../../../tests/iam-cli-registration.test.mjs) · [原生选端](../../../services/forge-cli-launcher/main_test.go) · [Host 回执](../../../packages/forge-core-credentials-keychain/test/cli-binding.test.mjs)

**撤销中断与同一 profile 重启**（2026-12-05，macOS arm64 隔离验证）。在 `8fe9e4d1` 上复现了另一端仍安装、本地登记删除失败后丢失全局归属，以及 `profiles` 仅改大小写后 Host 保留旧绑定。现有用例确认本地删除失败时原全局归属可用于重试，另一端和共享入口继续可用。大小写不敏感卷上的同一 profile 在 Host 重启时撤下旧回执，再发布指向新存储的回执。将实际子目录改为指向其他位置的链接时，安装和 Host 均拒绝采用。 [撤销重试](../../../tests/iam-cli-registration.test.mjs) · [旧回执撤下](../../../packages/forge-core-credentials-keychain/test/cli-binding.test.mjs)

**撤销中断后的根目录大小写变化**（2026-12-05，macOS arm64 隔离验证）。在 `692b88ac` 上确认撤销中断后根目录仅改大小写会阻断原安装恢复。修复后的用例确认原物理根可继续撤销，新根无法凭改指的旧别名或替换原路径的链接接管登记。 [归属恢复](../../../tests/iam-cli-registration.test.mjs)

**安装根目录身份**（2026-12-05，macOS arm64，Node.js 24.21.0、Go 1.27.4）。在 `7667323b` 上复现了同名替换根目录接管撤销中断后的登记、复制旧登记后经由改指的别名接管，以及启动器接受同名替换根目录。采用目录标识后，安装、修复和撤销拒绝不同根目录，原目录改大小写后仍可完成撤销。原生启动器和 Host 回执用例分别拒绝替换根目录。旧格式双副本一致且原路径可用时可迁移，升级共享启动器后仍可调用保留旧登记的另一端。 [安装与恢复](../../../tests/iam-cli-registration.test.mjs) · [启动器](../../../services/forge-cli-launcher/main_test.go) · [Host 回执](../../../packages/forge-core-credentials-keychain/test/cli-binding.test.mjs)

**并发首次激活**（2026-12-05，macOS arm64 隔离验证）。在 `6ba0326a` 上，其他进程占用绑定锁且代号文件尚未出现时，凭据服务继续挂载。当前定向用例确认该次挂载中止，登记和原锁保留。DSH 0.2.2-rc.5 对同样的占锁状态返回启动失败，锁释放后可重新启动并发布回执。 [冷启动回归](../../../packages/forge-core-credentials-keychain/test/cli-binding.test.mjs) · [真实 Host](../../../tests/forge-enterprise-host.test.mjs)

**登记读取故障与旧包卸载**（2026-12-05，macOS arm64 隔离验证）。`4949e12a` 在登记首次读取失败时仍会保留已激活的旧回执并挂载凭据服务，Windows 安装配置也依赖员工包内的卸载入口。当前回归确认旧绑定无法证明停用时拒绝挂载，无代号且无持锁写入时仍可降级。按 Windows 构建配置复制助手后，以隔离 Node 进程验证没有员工资产、使用旧员工安装脚本、运行时归属匹配与归属不匹配时的清理结果。便携 ZIP 更新仍识别应用的资源目录并保存归档布局以便回退。Windows 图形与静默卸载待目标机验收。 [读取故障](../../../packages/forge-core-credentials-keychain/test/cli-binding.test.mjs) · [安装器配置与清理助手](../../../tests/build-desktop-installer.test.mjs) · [便携更新](../../../services/forge-desktop/test/updater.test.mjs)

**旧格式安装的降级恢复**（2026-12-05，macOS arm64，Node.js 24.21.0）。在 `ddbd5907` 上，旧格式绑定代号写入失败后，安装修复和 `--unregister-cli` 都因登记副本缺失而拒绝继续。隔离回归确认代号撤销后两份安装登记仍一致，修复可迁移两份登记，卸载可清理本端入口。代号也无法撤销时，Host 拒绝挂载并保留旧登记。 [登记恢复](../../../tests/iam-cli-registration.test.mjs) · [Host 降级](../../../packages/forge-core-credentials-keychain/test/cli-binding.test.mjs)

**扩展组合包与 `$DSH_HOME` 运行态写入下的 CLI 绑定**（2026-12-07，macOS arm64，DSH 0.2.2-rc.5、Go 1.27.4，[issue #737](https://github.com/hrygo/heluo-forge/issues/737)）。在隔离的真实 DSH Host 中覆盖启用 `@heluo/forge-engineering-bundle` 和 `@heluo/forge-plugin-experts` 的 `heluo-desktop`。全局补丁缺席时，遥测写入 `.anonymous-user-id`，根 Include 为省略 ID 的插件行分配标识，Host 仍发布有效回执。原生启动器分别通过显式 `--session desktop` 和继承 `HELUO_IAM_DESKTOP=1` 执行 `auth whoami --json`，读回已写入隔离凭据库的合成桌面主体。回归用例确认全局补丁缺席且实际挂载配置与当前来源不一致时拒绝发布回执，确认可编辑补丁中的 Cordis 表达式节点被拒绝，说明性文字可正常使用。Windows x64 凭据套件覆盖这三条回归。Windows 10 x64 成品桌面登录和真实企业 IAM 仍待目标环境验收。 [绑定回归](../../../packages/forge-core-credentials-keychain/test/cli-binding.test.mjs) · [真实 Host 用例](../../../tests/forge-enterprise-host.test.mjs) · [Windows 套件](../../../scripts/run-ci-platform.mjs)

**企业模型保存票据**（2026-12-02，本机隔离验证）。Node 24.21.0 的环回 HTTP 路由、合成 IAM 与真实 SQLite 联合存储完成了领票、设置首选模型和结果核对。两个 Host 共用隔离的 SQLite 数据库。一个 Host 修改启用集、参数和手动模型后，另一个从旧视图设置首选，重新读库时保留了前者的修改。关闭原写入方后，用新存储实例仍可读回该首选项。本机 Chrome 158 使用合成 Host 验证了请求未送达、回执丢失和明确保存失败。另在保存回执丢失后撤下已选模型，核对完成后可直接选择替代模型；重载仍保留完成标记。

**首次启用恢复**（2026-12-02，离线验证）。[向导行为](../../../packages/forge-core-iam/test/client-onboarding-behavior.test.mjs)覆盖选模型时退出后重登、凭证从待确认到丢失或已配置，以及保存途中换账号并收到旧请求回执。[浏览器登录窗口](../../../packages/forge-core-iam/test/client-login-window.test.mjs)覆盖剪贴板失败后的手动复制、授权过期时清除链接和忽略迟到的旧授权回执。目标终端与企业 IAM、网关的验收按 [PLAN-033](../../plans/2026-12-01-app-launch-journey-and-ux-upgrade.md) 执行。

**桌面壳内认证**（2026-12-04，本机合成环境）。离线用例覆盖账号设置、提醒条、首启向导、管理路由的桌面标头与授权存储隔离，CLI 通过隔离的实际 SQLite 存储分别读回桌面和 Web 身份。Electron 44.7.0 隔离探针核验同源 MFA、认证 Cookie 与工作台隔离、回调成功后关窗、错误回调状态和新窗口请求的拦截及界面取消。

[PR #652](https://github.com/hrygo/heluo-forge/pull/652) 源码复验使用 Electron 44.7.0、本机模拟 IAM 和隔离 Host 路由。错误密码和错误验证码分别返回 HTTP 401，用户在原窗口更正后，本次回调返回 HTTP 200，Host 会话为 `ready`。探针记录一次发起登录和零次取消请求。独立模拟业务会话以同一合成身份登录并退出后，桌面 Host 记录 `renewal-fired` 和 `refresh-committed`，会话保持 `ready` 且访问令牌截止时间延长。模拟令牌时间校验错误时，HTTP 401 回调页保留校时指引，用户可以在壳内关闭。[桌面装配用例](../../../services/forge-desktop/test/shell-iam.test.mjs)覆盖 Host 授权期限、截止边界的回调结果、失败提示和安装停机入口。[CLI 桥接用例](../../../packages/forge-core-iam/test/bridge-real-provider.test.mjs)覆盖同库双端取票和两个方向的形态错配，错配端令牌解析调用为零。

macOS arm64 安装包 `0.1.0-iam.uat.2`（源码 `5aa8280b1215b3a70ff01f5856b4eea97844c62c`，DMG SHA-256 `c9f66d37478fe28cdbc37e04683f31e3f5f2b7e8d3b32c1697e57ac232b27f8a`）从挂载镜像复制后首启。向导在壳内完成取消、重登、MFA 和回调，独立 Chrome 测试配置的业务标签页前后相同。相同合成身份的业务浏览器退出并回到登录页后约 44 秒，同一 Host 和 `renewalId` 记录 `renewal-fired` 与 `refresh-committed`，随后工作台新请求获模拟网关 HTTP 200 和回复。包内 Node 启动的 IAM CLI 读回同一隔离凭据库的桌面身份。企业页面与 MFA 兼容性、普通业务系统 IAM 单点退出的影响范围和真实续期待 [联调交接 issue #651](https://github.com/hrygo/heluo-forge/issues/651) 取证。

**壳内认证呈现（P1）**（2026-12-06，macOS arm64，Node.js 24.21.0、Electron 44.7.0）。[PR #696](https://github.com/hrygo/heluo-forge/pull/696) 的装配回归以 `c729e9d9` 为修复前基线。相同的用户入口用例观察到工作台聚焦被登录窗抢回、认证工具栏省略协议、键盘事件无法通过壳取消、正常工作区最小窗宽为 1024 DIP、工作台启动对同一归档读取两次。当前用例验证了工作台与重复登录入口各自聚焦、完整 `origin`、两处 Escape 取消、880 DIP 最小窗宽、920 DIP 宽度重开读回，以及每次启动的一次员工包校验。尺寸保存还覆盖窗口显示但没有原生 `show` 事件的场景。 [装配用例](../../../services/forge-desktop/test/shell-iam.test.mjs) · [尺寸用例](../../../services/forge-desktop/test/iam-window-size.test.mjs)

**Electron 合成工作台。** 真实窗口与渲染进程连接隔离的回环模拟 Host 和 IAM。从工作台登录链接发起时，HTTP 站点显示完整源和「未加密」，回环 HTTP 401 页显示「本机回调」。驱动主窗口聚焦事件时，基线多发一次认证窗口聚焦请求，修复后为零。认证视图和工具栏各自收到模拟的 Escape 事件后关闭，工具栏按钮也能关闭，每次尝试各发一次 Host 取消。窗口调到 920 DIP 后关窗重开，宽度读回 920 DIP。系统级焦点切换和物理按键仍待目标图形会话复验。

## 认证视口与缩放（P0）

2026-12-06 使用 Electron 44.7.0、Chromium 152.0.7977.130，从桌面工作台登录入口加载合成回环 Host 和 IAM。修复前基线为 `cb2991d3`。认证页在 1024 CSS px 设置桌面断点，逐帧记录 `innerWidth`、`scrollWidth`、设备像素比（DPR）、断点和表单控件可达性。测试覆盖 macOS 27.0.1 arm64 前台（工作区 1447×949 DIP，屏幕倍率 2）和隔离的 Linux arm64 X11/Openbox（1800×1080 DIP，屏幕倍率 1）。

`getZoomFactor()` 读取主进程登记的倍率。Chromium 另行同步视图几何和倍率，渲染进程可能还在用先前的值。历史探针在后台记录了 920 DIP、倍率读值 0.8984375、`innerWidth=920`。原版前台探针复跑时静置后得到 1024 CSS px。主动隐藏 macOS 认证窗再调回 920 DIP 时，主进程仍读到 0.8984375，页面曾读到 1001 CSS px，重新显示后恢复到 1024。X11 快速缩窄复现了一个瞬时状态，`innerWidth=920`、`scrollWidth=1024`、DPR 为 1，页面在该帧仍按 100% 缩放。原版先更新边界，后设缩小倍率，两个值可以分帧生效。现按倍率变化方向选更新顺序。 [Electron 缩放读值](https://github.com/electron/electron/blob/v44.7.0/shell/browser/web_contents_zoom_controller.cc#L102-L140) · [Chromium 视图同步](https://chromium.googlesource.com/chromium/src/+/refs/tags/152.0.7977.130/content/browser/renderer_host/render_widget_host_impl.cc#1270)

| 操作 | 实测结果 |
|---|---|
| 首次可见的授权页 | 在隔离配置保存 920 DIP 宽度，从工作台发起登录。首帧 `innerWidth=scrollWidth=1024` CSS px，倍率 0.8984375，表单可达，工具栏保持 100%。macOS DPR 为 1.796875 |
| macOS 连续调宽 | 对真实窗口每约 8 ms 调整 5 DIP，920→1100→920。原版三轮分别有 21/94、20/95、21/93 帧触发紧凑布局或横向溢出，最窄 1018 CSS px。修复后三轮 95、94、97 帧均达到桌面断点，无横向溢出 |
| X11 窗口管理器拖动 | 用自动化指针拖动真实窗口 920→1180→920 DIP。连续拖动三轮，旧版缩窄时最多 11/48 帧进入紧凑布局或横向溢出，修复后三轮 48、49、49 帧均无异常。快速拉回 920 DIP 的对照为原版 1/37 帧宽 920 CSS px，修复后 38 帧均达到桌面断点 |
| 同源 MFA 和回环 HTTP 401 | 在 920 DIP 下点击测试页链接完成两次主框架导航。两页首个可见帧和稳定布局均为 1024 CSS px，无横向溢出，控件可达。回环页保留「本机回调」工具栏状态 |

离线复跑命令为 `node --test --test-name-pattern='IAM resize keeps the desktop breakpoint' services/forge-desktop/test/shell-iam.test.mjs`。用例记录每次视图边界或倍率修改后的有效宽度，基线首次缩到 1020 DIP 即失败，修复版覆盖 880–1180 DIP 的缩窄和放宽。 [装配回归](../../../services/forge-desktop/test/shell-iam.test.mjs)

P0 定参仍需用获准 IAM 样本核对表单、MFA 和二维码的可用宽度。整包首启、关闭与回调、目标平台及企业 IAM 取证按计划门禁执行。 [样本 issue #705](https://github.com/hrygo/heluo-forge/issues/705) · [PLAN-037](../../plans/2026-12-05-desktop-iam-presentation.md#42-实施与验证出口)

## 多端与网关证据

[issue #303](https://github.com/hrygo/heluo-forge/issues/303) 汇总插件已在 Windows、麒麟、UOS 与 macOS 多机真测；权限、重启、用户隔离和恢复等专项及其版本与证据仍待逐项整理，不能由多机汇总推定专项通过。网关地址、SSE 与错误处理的后续验证由 [issue #304](https://github.com/hrygo/heluo-forge/issues/304) 跟踪。

[issue #509](https://github.com/hrygo/heluo-forge/issues/509) 的 Windows 私版制品身份、首次计划续期、挂起恢复及企业 IAM/网关联调仍待实机取证。验收步骤和判据见 [PLAN-028](../../plans/2026-11-27-iam-session-freshness.md#5-windows-与真实-iam-取证)。

## IAM 离线验收清单

账户操作见[用户指南](<../../../packages/forge-core-iam/docs/user-guide.md>)，代码接口和验证方法见[开发指南](<../../../packages/forge-core-iam/docs/developer-guide.md>)。下表区分可重复验证的当前行为、尚未闭合的本地缺口与外部证据，不用 mock 结果代替生产准入。

2026-11-23 外部评审的逐项核查结论见 [IAM 外部评审核查记录](<../../engineering/reviews/2026-11-23-iam-external-design-review.md>)，待闭合项的批次与验收判据见 [PLAN-025](<../../plans/2026-11-23-iam-fast-launch-and-iteration.md>)。能力基线按 [ADR-32](<../../architecture/platform-architecture.md#14-架构决策记录>) 固定为 IAM 6.0.3 版本反馈。评审提及但与 6.0.3 反馈或当前实现不符的三项（机密来源缺失、官方行未补全、回调须逐字精确匹配）以 6.0.3 反馈与本页为准。

| 能力 | 验收入口 | 当前边界或待闭合项 |
|---|---|---|
| 配置与 OIDC 登录 | `config`、`login`、`oidc`、`security-matrix` 及 [错误字段脱敏](<../../../packages/forge-core-iam/test/oidc-error-redaction.test.mjs>) | `apply` 默认使用 public，所有模式强制 S256。机密 Basic/Post 通过内置 SQLite 的专用来源接入。IAM 6.0.3 反馈只确认 PKCE 能力具备、允许 `plain`、未强制 S256；本实现固定 S256、无配置关闭项、不提供 `plain` 分支，S256 是否被目标部署接受未测。HTTP error 只保留精确标准码，合法 `invalid_grant` 及成功业务数据保持 IAM 2026-11-23 答复确认 S256 可正常发码、省略参数按 `plain`，故参数必须显式携带；我方真实往返仍待做。 |
| 回环回调监听 | [callback-port](<../../../packages/forge-core-iam/test/callback-port.test.mjs>) | 插件自建回环监听，端口由系统分配（也可固定），只在登录尝试期间存在；`redirect_uri` 逐字节相等，Host 与路径精确，端口占用记 `IAM_CALLBACK_PORT_UNAVAILABLE` 并拒登录。mock 下完成授权→回调→换票；IPv6 回环在 Ubuntu/Windows CI 均实测可绑定，IAM 是否接受 `[::1]` 未验 2026-11-23 答复指出 OIDC 授权流程不校验 `redirect_uri`，服务端登记不产生拒绝，回调合法性由本页所列客户端校验承担（ADR-33）。 |
| 机密认证基础与隔离服务 | [配置](<../../../packages/forge-core-iam/test/client-auth-config.test.mjs>)、[来源](<../../../packages/forge-core-iam/test/client-auth-source.test.mjs>)、[HTTP](<../../../packages/forge-core-iam/test/client-auth-transport.test.mjs>)及[格式/跨模式](<../../../packages/forge-core-iam/test/client-auth-record.test.mjs>)、[实际服务](<../../../packages/forge-core-iam/test/client-auth-service.test.mjs>)、[生命周期](<../../../packages/forge-core-iam/test/client-auth-lifecycle.test.mjs>)、[刷新](<../../../packages/forge-core-iam/test/client-auth-refresh.test.mjs>) | 受信来源驱动 Basic/Post 换票、刷新、撤销与 V2 恢复。V1/V2 与 `authContext` 分别绑定各自模式，来源或代际变化时拒绝旧操作，结果未知时保留状态。HTTPS Discovery 返回 HTTP 端点且部署未允许时，换票、刷新和回调清理均零凭据请求，刷新无 pending 写入。目标企业端点待联调 |
| 管理 API 认证 | `routes` 测试 | 仅 Connection 同步返回 undefined 时放行；异常结果拒绝且 service 零调用 |
| 会话同步与 provider 归属 | `provider-replacement-read`、`sync-provider-replacement` 测试 | 同步前后复查 provider，以本地采纳版本和身份快照保护结果；旧读取/错误不覆盖新会话或新确认的空状态，替换仅清本次仍持有的旧身份。`getView/getPrincipal` 只读缓存，不提供即时撤权检查 |
| 首次向导续接与企业模型首选项 | [向导行为](../../../packages/forge-core-iam/test/client-onboarding-behavior.test.mjs)、[模型路由](../../../packages/forge-core-iam/test/routes.test.mjs)、[模型运行时](../../../packages/forge-core-iam/test/managed-models.test.mjs) | 目录不可用、模型停用或持久化失败时可继续配置。2026-12-02 本机 Chrome 使用真实 React 和合成 Host 视图，验证直接进入第三步、明确保存失败后重选，以及写入回执丢失后核对到已保存的首选项并完成；已落盘的请求全过程只提交一次。首个请求未送达时，核对会关闭旧票据，重新选择只产生一次实际保存。完成后重载不再弹出向导。真实 IAM、网关对话与目标终端留待 PLAN-033 验收。 |
| 刷新与重启恢复 | `dual-process-refresh`、`refresh-complete-validation`、`service-singleflight-regression` 测试 | pending/complete 协议依赖受信原子后端；内置 SQLite 组合已接入，本机离线验证不代表目标平台与企业联调通过 |
| 后台续期与模型授权 | [排程与换票](../../../packages/forge-core-iam/test/automatic-renewal.test.mjs)、[SQLite 读锁恢复](../../../packages/forge-core-iam/test/session-read-lock-recovery.test.mjs)、[模型派发](../../../packages/forge-core-iam/test/model-transport-sqlite.test.mjs) | 验证排程取较早的令牌到期点及短寿命上限。真实 SQLite 与环回 HTTP 覆盖单、双 Host 的流续接、新请求单次发送、五秒截止、退出和网关撤权。合成故障验证后台读锁超时与刷新响应丢失仍保留 `ready`。两个 Host 竞争同一次明确拒绝的续期时仅发送一笔请求，均沿用原访问期限。IAM 与网关响应使用合成数据 |
| 会话到期与派发前续期 | [Host 期限与订阅](../../../packages/forge-core-iam/test/session-renewal-view.test.mjs)、[HTTP 和 SSE](../../../packages/forge-core-iam/test/routes.test.mjs)、[共享页面核验](../../../packages/forge-core-iam/test/client-shared-session-stream.test.mjs)、[调用回归](../../../packages/forge-core-iam/test/iam-call-recovery.test.mjs) | 受控 Host 和浏览器时钟覆盖取样与排程间的刷新截止、墙钟校准、迟到快照、限次核验、共享读取失败或在途时的旧目录响应及纯轮询。三条浏览器路由传递两种 Host 取样时间。旧目录以及取样下界早于订阅者截止的旧帧保留在途核验，含没有取样字段的旧帧。迟到的同期限回执保留计数，截止后的新取样可确认有效状态。调用回归运行本地 IAM 服务和原生适配器装配，使用模拟 IdP 和合成网关传输，覆盖直接与经 Host guard 的最后取票、确认未发送后在 SDK 错误回调及退避期间的到期。可续期时单次换票并用新令牌发送一笔 POST。最后取票前退出或替换登录时零换票、零派发。刷新耗尽、超时、取消或换 Key 时零新派发。POST 等待首个响应时到期会中止，保持单次派发和零换票。已有 HTTP 拒绝的调用保留原派发记录 |
| 推理连接恢复 | [model-transport](<../../../packages/forge-core-iam/test/model-transport.test.mjs>)、[gateway-failure](<../../../packages/forge-core-iam/test/gateway-failure.test.mjs>) | 环回 HTTP 与合成连接错误验证临时 DNS、连接超时和多地址建连失败恢复后只收到一次 POST。覆盖单次预算、取消、退出、错误分类与诊断脱敏、普通 429/503、发送状态不明及独立流调用的断流退出。真实网关未受理语义与计费待联调 |
| 推理流中断 | [线端观测](../../../packages/forge-core-iam/test/model-wire.test.mjs)、[真实 DSH 适配器探针](../../../scripts/probe/run-iam-stream-interruption-probe.mjs) | 2026-12-03，macOS 本机 DSH `0.2.2-rc.5` 经 `node scripts/probe/run-iam-stream-interruption-probe.mjs` 连接合成环回 SSE。首增量可在流关闭前交付，收到 `[DONE]` 后正常结束。直接流覆盖首增量前断流、缺少完成证据的部分回答后 EOF、收到结束原因后连接异常及注释心跳期间的内容超时。诊断区分线端活动与内容活动，记录派发至失败耗时、白名单传输错误码、步骤尝试序号及可用的网关关联 ID。真实 AgentLoop 探针覆盖成功工具步骤后断流、丢弃失败尝试、同一步骤重试并仅提交替换回答，已成功工具只执行一次。显式 `finish_reason` 后遇正常 EOF，缺少独立 `[DONE]` 或末尾仅有单换行的流各只发送一笔 POST 并提交回答。显式 `content_filter` 有无结束标记均只发送一笔 POST，且提示内容安全拦截。探针使用缩短的计时，覆盖长时间持续输出后断流、首次看门狗超时后的恢复，以及恢复窗口耗尽时按末次尝试输出分类。受管路由默认空闲上限为 630 秒，恢复窗口从首次可重试断流起独立计时。实际私版的目标继续执行、终端呈现、企业网关的超时边界、执行与计费待 [issue #618](https://github.com/hrygo/heluo-forge/issues/618) 联调 |
| 条件退出及远端撤销结果 | `signout-pending`、`signout-replacement`、`routes` 及 [RP 行为保护](<../../../packages/forge-core-iam/test/rp-logout-issuer-context.test.mjs>) | 清理未知不等于退出成功；墓碑不是物理删除，成功撤销响应不证明后代授权已终结。合法 RP 配置要求显式退出地址且优先于 discovery；迟到 metadata 不替换该地址，六项内存回归保护现有行为，不是漏洞修复 |
| 账户恢复、取消及退出交错 | `client-signout-behavior` 测试 | 真实 Client 源码的模拟渲染与受控交付；不证明跨入口/跨进程排序 |
| 网关凭据读写与归属 | [未受信拒绝](<../../../packages/forge-core-iam/test/gateway-atomic-policy.test.mjs>)、[联合条件提交](<../../../packages/forge-core-iam/test/gateway-atomic-transactions.test.mjs>)、[服务集成](<../../../packages/forge-core-iam/test/gateway-atomic-service.test.mjs>)、[SQLite 存储](<../../../packages/forge-core-credentials-keychain/test/sqlite-store.test.mjs>)及 `gateway-provider-context`、`store`、`service` | 内置 SQLite adapter 提供双键条件提交；门禁不满足时保存/清除拒绝，旧网关 V1 不被采用，凭据保留且不覆盖；orphan 和不一致 pair 保留且不自动迁移。离线测试覆盖快照 CAS、guard、墓碑和失败回滚；不证明跨进程 grant 授权、目标机耐久提交或真实调用 |
| discovery-only 的旧会话绑定 | [issuer-context-policy](<../../../packages/forge-core-iam/test/issuer-context-policy.test.mjs>)、[discovery-issuer-outbound](<../../../packages/forge-core-iam/test/discovery-issuer-outbound.test.mjs>)、[service-races](<../../../packages/forge-core-iam/test/service-races.test.mjs>) | discovery-only 冷启动在读取旧会话前解析一次 Discovery 文档并以文档 issuer 绑定；拉取失败、无匹配 issuer 或文档 issuer 与记录不符时拒绝采用旧身份、AT 及主体并保留记录。显式 pin 模式不启动网络探测。带 `sessionInstanceId` 且与解析或显式 pin 匹配的公共 V1 可读；缺少该标识的会话拒绝采用；直接 `resolveToken` 不补齐 issuer，异步操作与共享刷新固定 issuer，错误出口不发送旧 RT |
| 用户自助信息 | [client-clipboard-behavior](<../../../packages/forge-core-iam/test/client-clipboard-behavior.test.mjs>)、Client 与随包指南测试 | 账户页可主动复制已取得的登录链接和最小白名单诊断；不额外联网、不导出身份或凭据。异步结果受页面代际/链接身份/生命周期保护；不代替真实浏览器权限或原生剪贴板验收 |
| 模型只读编排与隔离适配 | [实际 Host 编排](<../../../packages/forge-core-iam/test/model-selection-host.test.mjs>)、[企业模型默认选择](<../../../packages/forge-core-iam/test/host-default-model.test.mjs>)、`model-gate`、`model-selection` 及 [outcome 回归](<../../../packages/forge-core-iam/test/model-selection-outcome.test.mjs>) | 实际 apply/服务和企业模型运行时使用模拟 SDK 验证严格只读、保存 getter 零访问、目录刷新及启用集变更后原选择不变、单飞与解绑、异步旧结果失效及模型错误不清 OIDC grant。只复用纯判定，不应用切换；记录式 sink 写入保持独立，异常用 written:null 标示未知。SDK无明确空态/条件保存；另有隔离执行组合证据见下表，真实人员/用途授权仍未接线 |
| 企业模型运行时与动态目录 | [managed-models](<../../../packages/forge-core-iam/test/managed-models.test.mjs>)、[manual-models](<../../../packages/forge-core-iam/test/manual-models-backend.test.mjs>)、[扩展凭据](<../../../packages/forge-core-iam/test/service-ext-tokens.test.mjs>)、[组合探针](<../../../scripts/probe/run-iam-managed-models-probe.mjs>) | 设置页拆分为「企业账号」（`forge-iam` `-10`，含网关配置，无研发凭据槽位）、「企业模型」（`forge-models` `10`，含 `${baseURL}/models` 动态目录与手动模型增删；目录被拒或不可达时仍从本机记录还原手动声明与启用集，写入前必须先成功读取记录，见 [manual-models](<../../../packages/forge-core-iam/test/manual-models-backend.test.mjs>)）及 3 步通用引导；[重新登录回归](<../../../packages/forge-core-iam/test/managed-models.test.mjs>)覆盖目录在途、返回错误或响应非法时，已启用的手动模型及同一网关的缓存模型可继续发起推理，目录错误独立呈现，恢复零配置写入，实际推理鉴权及账号切换门禁继续生效；扩展凭据 Broker 支持领域无关存储与子进程注入，研发凭据卡片位于各工具面板；双定位 UI 契约由 [tests/ui-contract.test.mjs](<../../../tests/ui-contract.test.mjs>) 守卫。调用失败自愈把内部 `IAM_*`／`CRED_*` 码映射为已登记用户码，绑定变化时在首个输出分片前可重建并重试一次；真实请求是否已发送尚待核验；[调用自愈用例](<../../../packages/forge-core-iam/test/iam-call-recovery.test.mjs>)覆盖同地址换 Key、地址变化、主体变化、流中授权边界与捕获异常前取消不重试；重建等待期间取消仍待修复和验证。上述探针只用模拟 IAM／UAG 与合成内存存储，不证明生产认证、企业网关、工具侧系统凭据库或双端 GUI 专项通过；多机真测与待补证据见[多端与网关证据](#多端与网关证据) |
| 包说明与制品 | `package-shape`、仓库包体检查 | 用户/开发指南随包，检查本地链接、锚点与表格；不代替 GUI 或生产操作验收 |
| 官方行禁用与独占断言 | [bundle-patch](<../../../packages/forge-enterprise-bundle/test/bundle-patch.test.mjs>)、[reflow](<../../../packages/forge-enterprise-bundle/test/reflow.test.mjs>) | 补丁停用 7 行，装配期按 `OFFICIAL_ROWS` 断言缺席行并把跳过与禁用分开记录。运行期独占断言只检查 `deepseekAccount` 服务，其余官方行残留只有装配期可见；`DEEPSEEK_API_KEY` 等环境旁路无运行期检测。以上为待闭合项，不是已交付能力 |
| 官方旁路环境变量检测 | [exclusive-env-bypass.test.mjs](<../../../packages/forge-core-iam/test/exclusive-env-bypass.test.mjs>) | `detectEnvBypass` 只返回变量名，空白与非字符串不计；`formatEnvBypassWarning` 文案不含变量值；`apply` 在 `requireExclusive` 未关闭时告警一次，`requireExclusive: false` 不告警。服务查找抛错时不产生残留告警，另记一条 `debug` 指明读取失败的服务名，缺失告警不与无残留等价。阻断未实现，默认只告警 |
| 网关身份头配置化 | [gateway-identity-config.test.mjs](<../../../packages/forge-core-iam/test/gateway-identity-config.test.mjs>) | 默认头名与 consumer 类型不变；配置后只发自定义头，默认头不再出现 |
| Heluo 发行版本及网关请求头 | [client-headers](../../../packages/forge-core-iam/test/client-headers.test.mjs)、[managed-models](../../../packages/forge-core-iam/test/managed-models.test.mjs)、[组合探针](../../../scripts/probe/run-iam-managed-models-probe.mjs) | Node 24 离线用例覆盖私版根清单、嵌套安装和独立安装的外层清单异常。企业清单损坏在构造请求头时报告，修复清单后可重新读取。macOS 实装 DSH 向合成网关发送目录、普通推理（有会话及无会话）和压缩请求，完整头名及条件见 [AI 网关请求头契约](../../contracts/gateway-request-headers.md)。企业网关白名单匹配待联调 |
| 独占断言服务列表 | 同上 | `exclusiveServices` 命中任一残留服务即 `exclusive-violation`，`officialServicePresent` 给出具体服务名；空列表回落默认服务，回落值与 `config.mjs` 的 schema 默认值由用例断言相等 |
| UserInfo 映射入口 | 同上 + [private-bundle.test.mjs](<../../../tests/private-bundle.test.mjs>)、[员工包配置](../../../tests/build-employee-package.test.mjs) | 插件和制包脚本按 [IAM 配置](../plugins/forge-iam.md)的字段白名单解析映射。发布配置文档的 `plugin.iam.profileFields` 支持姓名、工号、部门和组织路径，非法键、重复键或非法声明名导致 `CONFIG_INVALID` |
| 身份画像字段映射 | [userinfo](<../../../packages/forge-core-iam/test/userinfo.test.mjs>) | 端点读取、严格投影与失败只丢弃画像的行为已覆盖；字段名映射仅由 Host 选项注入，私版配置无对应键，未配置时不请求 UserInfo。claim 名待 IAM 书面答复 |

### 按策略关闭项与剩余可模拟项

下表区分已按策略关闭的真实自动保存与尚未闭合的本地功能，后者不应笼统归为“仅缺真实环境”。前置决定未定时保留现状，不虚构生产协议或用 fixture 自动批准。

| 事项 | 可在隔离环境验证的部分 | 决定与剩余边界 |
|---|---|---|
| 宿主默认模型选择 | 实际 Host 与受管模型运行时均只读观察；离线用例覆盖目录刷新、启用集变化与并发选择，见[实施计划](<../../plans/2026-11-02-iam-default-model-readonly.md>) | 用户在宿主中选择模型，插件不自动保存；当前选择不可用时，由用户选择其他已启用模型。 |
| 机密客户端与 secret 生命周期 | [部署组合回归](../../../packages/forge-core-iam/test/client-auth-deployment.test.mjs)、[续期诊断回归](../../../packages/forge-core-iam/test/session-renewal-log.test.mjs)、[私版制作回归](../../../tests/private-bundle.test.mjs) | 实际 Host apply、内置加密 SQLite、管理员 CLI 和本地 IAM 模拟覆盖 Basic/Post 换票和 `refresh-committed`。后台收到空响应或非标准 `401` 时保持 `ready`，模型派发可使用原访问令牌至原到期时间，原刷新令牌禁止重放。超时和 `invalid_grant` 保留原凭据与 `pending`，暂停令牌消费。同一旧绑定的并发纠错仅一笔提交，纠正后可登录。轮换后拒绝旧授权，刷新会话后可重新登录。私版仅写非秘密配置。目标环境的客户端类型、两种 grant 权限、认证方法和实际计划续期仍待 G1 核验。 [issue #408 的 IAM 核对结论](https://github.com/hrygo/heluo-forge/issues/408#issuecomment-7034227656) |
| 模型与工具执行入口 | SDK 形状接缝的本地必要条件拒绝、下游零调用与失效交错；[DESIGN-017](<../iam-consumer-isolated.md>)与[IAM-003](<../../contracts/iam-consumer-isolated.md>)为已批准的私有source/mock设计 | 用户已批准完整“假账号、假模型、假工具、不动真实环境” source/mock 设计。实际工厂会话见证A已实现并通过57新例/760项必要合并，peer与代表性变异已关闭；按[PLAN-007](<../../plans/2026-11-02-iam-consumer-isolated.md>)已验收B局部许可算法（62新例/210项policy回归及独立变异），C合成工具/命令已验收（31新例/241回归及独立变异），D合成模型已验收（29新例/270项policy回归，含最终错误桥修复与独立复核）；E根16项实际IAM联合已验收（含不同issuer/person整体替换），分段/联合独立审阅已关闭；Root最终完整检查1889总项、1887通过、0失败/取消、2平台跳过、exit0。首次discovery ready不补见证票，不开放真实调用。不能随 IAM 卸载撤闸，也不能以缓存 ready 代替人员/用途授权；真实 provider/action 与授权契约独立待核。 |

Remote/watch 和 tokenFor 的目标接口、凭据探测及企业授权路线仍按模块准入单独处理。网关路线 B 与既有 P0 原生 Key 路线的能力差距按[网关契约 §4.1.2](../../contracts/gateway-contract.md#412-阶段能力矩阵)的阶段判据收口，不由本清单替责任方裁决生产授权。

2026-11-20 在 macOS 使用 DSH `0.2.2-rc.5` 自带的 Cordis 运行时、临时加密存储和本机模拟 IAM，以 `client_secret_post` 完成一次换票和一次正常排程刷新，收到 `refresh-committed` 后会话保持 `ready`。Node `24.21.0` 下的 [安装回归](../../../tests/bundle-install-rehearsal.test.mjs)从已安装制品直接调用管理员 CLI，验证合成密钥可写入隔离存储。

2026-12-08 在 Windows 11 ARM64 目标机用 [模拟 IAM 与模型网关](../../../scripts/probe/mock-iam-gateway.mjs) 配合已打包交付包完成一轮目标机验收：交付包内 `cordis.patch.yml` 的显式 `discoveryUrl` 优先于运行期环境变量，运行期改指向须在目标 profile 的 `cordis.patch.yml` 覆盖 `heluo-iam`（字段与包内条目一致，仅改 `discoveryUrl` 与 `managedModels.baseURL`）；覆盖后登录经模拟 IdP 完成，桌面会话 `state=ready`，`heluo-forge --session desktop auth whoami --json` 返回 `status=ready` 与模拟主体。同一轮实测了脚本的三项取证能力：`--print-config` 按端口与认证模式输出配置块、带前缀的 `/esc-sso/oidc/.well-known/openid-configuration` 返回同一 Discovery、`MOCK_IAM_LOG=1` 输出逐请求日志。另确认两条边界：切换认证模式后旧授权记录触发 `IAM_CLIENT_AUTH_CONTEXT_INVALID`，需重新登录；登录前 `client-secret set` 被绑定门禁以 `IAM_CLI_BINDING_MISMATCH` 拒绝，机密模式密钥须随包预置。模拟验收不替代真实企业 IAM 与网关的联调证据。

同一轮在 Windows 11 ARM64 上用 `MOCK_GATEWAY_HOSTNAME=gw.forge.test`、`MOCK_GATEWAY_PREFIX=/gateway/v1`、`MOCK_GATEWAY_MODELS=mock-chat-1,mock-chat-pro` 复跑模拟网关：模型目录返回两项、原 `/v1` 路径 404、第二条模型完成一次非流式对话，启动横幅与请求日志均使用 `/gateway/v1`；`--print-config` 输出的网关基址与默认模型随配置变化，非法网关前缀在启动前以退出码 1 拒绝。

2026-11-02 的剩余边界盘点将“能够模拟”与“协议已经决定”分开：

| 事项 | 当前证据与下一最小动作 |
|---|---|
| Client Remote/watch | Host watch 与 HTTP SSE 已接线；同一页面共享连接，SSE 不可用时回落共享轮询。[私有只读订阅接缝](<../../contracts/iam-view-observer-isolated.md>)已按 source/mock 实现：共享单飞读、独立管理面校验、代际取消；Client Remote 未接线，真实上下文/资源策略与生产准入未开放 |
| tokenFor(resource) | 当前只有resolveToken；资源/audience信任与实际消费者未定。不把旧AT加标签当资源换票，也不以fixture新增提供方能力 |
| 网关凭据probe | 当前只保存/读取，无探测。无副作用端点、owner/用途依据与错误分类须由网关协议确认，不把configured或假成功当有效授权 |

这些待定接口不混入已批准的PLAN-007，也不因本批完成就自动删除或宣称全目标关闭；后续隔离设计与批准须另行收口。正式secret投递、OS保护、实时人员用途与五分钟撤权依赖提供方证据；本地模拟不替其背书。

后续按[PLAN-008收尾计划](<../../plans/2026-11-03-iam-mock-closeout.md>)推进。[只读订阅私有接缝](<../plugins/forge-iam.md#523-最小只读订阅接缝sourcemock-已实现>)已按批准范围实现并验收：白名单投影、Host 单飞同步、独立管理校验与代际取消。真实注册、真实 Host 上下文与资源策略仍待准入；旧 SDK 入口文字证据不能替代生命周期兼容。probe 缺正式契约保持未启用；模拟验收不写成真实接通。


执行入口的只读核验（2026-11-02）还确认以下限度，不是已接 IAM 门禁的声明：

- SDK 的 tools.guard 是同步、单调拒绝，llm/stream 则是可短路的 waterfall；后者不能被写成任意监听顺序下的硬闸。注册均有所属上下文，卸载会移除。
- [policy 当前注册](<../../../packages/forge-core-policy/src/index.mjs>)只覆盖登记范围，卸载撤销 guard 和服务，没有读取 IAM；[DevOps 硬依赖](<../../../packages/forge-plugin-devops/src/index.mjs>)确实声明 policy，但不因此获得实时 IAM 身份或用途授权。[模型纯判定](<../../../packages/forge-core-iam/src/model-gate.mjs>)也不是执行拦截。
- 受保护对象、独立于 IAM 的门禁所有者及可信授权来源仍是下一阶段的关键边界。缺来源拒绝、失效交错、下游零调用和解绑可由 mock 验证；真实人员/用途授权与五分钟撤权不能由 fixture 承诺。

## 准入核对要点

**设计与接入边界**：O3 独占；Host+Client 骨架、OIDC mock 流程、网关凭据录入/清除/状态、模型门禁与默认模型判定、默认模型隔离写入适配、调用失败自愈、内部码到用户码映射及安全本地诊断（离线测试覆盖，未实机）；禁用插件/独占冲突 fail closed 本地验证；新对话默认模型由用户选择，插件只读观察，不自动写入；[受控模型运行时](../../../packages/forge-core-iam/src/managed-models.mjs)（企业账号页地址与 Key、`${baseURL}/models` 动态目录与手动模型边界、七行禁用与回灌检查）本地实现，见 [IAM 离线验收清单](#iam-离线验收清单)；Host watch 与 HTTP SSE 已接线，Client Remote 未接线。

**准入关注点**包括目标环境的客户端登记、密钥预置与续期、目标平台存储、官方行运行时模型面、企业联调及 UAG 凭据探测。
