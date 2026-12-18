# 内置运行时（桌面壳）实现与验证记录

记录对象是桌面壳随包携带的上游内置运行时：载荷的暂存、企业底座补丁层里让它对 `web` profile 生效的两行、壳交出其位置的方式，以及打包与流水线上的接线。设计见 [CORP-DSH-DESIGN-025](../services/desktop-shell.md)，实施计划见 [CORP-DSH-PLAN-026 §4.3](../../plans/2026-11-19-desktop-bundle-packaging.md)。

**实现边界**：

- 载荷由 `scripts/stage-primary-runtime.mjs` 组装，输入是 `services/forge-desktop/primary-runtime-lock.json` 里逐字节钉住的上游锁：Node.js、CPython、13 个 wheel 与 `runtime-lock.json` 已锁定的同一个 pnpm 制品，每个归档按 SHA-256 核对，布局取自暂存好的 dsh 闭包里上游自己导出的函数。`--verify-lock` 把钉住的锁与上游为当前 dsh 版本发布的文件比对。zip 读取（`scripts/lib/zip-archive.mjs`）不依赖外部解压工具，逐成员校验 CRC-32。Windows、macOS 与 Linux（x64/arm64）目标均把解释器带着而载荷用不到的目录与文件留在外面：Windows 裁剪 `tcl`、`include`、`libs`、`Lib/idlelib`、`Lib/lib2to3`、`Lib/turtledemo`、`Lib/tkinter` 与 `DLLs/` 里的 12 个测试扩展及 Tcl/Tk 文件；macOS 与 Linux 裁剪 `include`、`lib/tcl9`、`lib/tcl9.0`、`lib/tk9.0`、`lib/itcl4.3.8`、`lib/thread3.0.6`、`lib/python3.12/{idlelib,lib2to3,turtledemo,tkinter}` 以及目标平台对应的 `libtcl9.0.*`、`libtcl9tk9.0.*` 和 `_tkinter` 扩展（保留 `libpython3.12.*`、`libpython3.so`、Linux `share/terminfo` 与 `config-3.12-*`）；清单里的每个路径都须与所列类型一致才删，缺一个或类型不符即拒绝暂存、一个都不删。`site-packages` 下的开发用件（`.h/.hpp/.pyi/.lib/.pxd/.pxi/.pyx`）与预编译字节码缓存（`__pycache__`）在全平台裁剪并同步 wheel `RECORD`。`--stdlib-archive` 让载荷自己的解释器把标准库的纯 Python 打成一个归档（`scripts/lib/primary-runtime-stdlib-archive.py`），对符号链接路径规范化后与载荷目录比对，只在构建机自己的目标上执行，`release-bundle` 的原生桌面任务（`build-desktop-macos-arm64`、`build-desktop-windows-x64`、`build-desktop-linux-x64-deb`）传入，交叉构建的 `build-desktop-linux-arm64-deb` 保持散装标准库。许可与声明文件不随包（`scripts/lib/licence-documents.mjs` 按文件名判定，只认文档）：两个暂存器在暂存阶段删除 dsh 闭包与载荷里的许可文档，wheel 的 RECORD 同步。
- 两行覆盖位于 `packages/forge-enterprise-bundle/cordis.patch.yml`：按 id 命中上游的 `workspace-dependencies` 与 `skill-office`，带 `name` 守卫，只在 `DSH_PRIMARY_RUNTIME` 有值时生效；`root` 按平台取值，Windows 不设（原地使用载荷），macOS 与 Linux 为 Harness home 下的 `dsh-runtimes/dsh-primary-runtime`（首次调用时复制）。
- 壳只交出位置：`layout.mjs` 的两个常量、`src/primary-runtime.mjs` 的校验、`shell-env.mjs` 对继承环境里同名变量的剥离、`main.mjs` 合并环境后的一处写入。载荷缺失、清单不可读或不是为本机构建时拒绝启动。
- 打包与流水线：内置运行时所在的目录随包（许可文档除外）；`release-bundle` 的四个桌面任务先核对台账与上游一致，再在 dsh 闭包之后、打包之前暂存载荷；`afterPack` 在核对归档之后拒绝暂存树里的许可残留，并清掉 Electron 自己的两份许可文件。dsh 闭包的暂存另从留下的 Office 引擎里去掉 `sources/` 与 Windows 布局下 `program/share` 的界面数据，并写出 `THIRD-PARTY-SOURCES.txt`。
- 运行层核对由 `scripts/probe/run-primary-runtime-probe.mjs` 承担，见 [探针说明](../../../scripts/probe/README.md)：`--resources` 对暂存目录核对，`--app` 对打出来的应用包核对。
- 不在范围内：Windows 与 Linux 上的构建与运行；安装包签名与公证；首启安装器的界面流程；包操作改用载荷里的 Node.js 与 pnpm。

**验证结果与限制**：2026-11-26，分支 `feat/desktop-primary-runtime`（基于 `a931ff1`），macOS arm64，Node 24.21.0，DSH 0.2.2-rc.5。

| 验证 | 结果 |
|---|---|
| 本机真实构建（`mac-arm64`） | 通过，31 秒。载荷 4396 项、294.5 MiB，其中 Node.js 128 MiB、CPython 与库 175 MiB、pnpm 23 MiB；裁掉 3 个外平台原生包与 14 个上游测试目录；检查全部通过，检查前后暂存载荷的字节数不变 |
| `--dir` 打包 | 通过，15 秒（未签名）。包内载荷与暂存载荷的 4393 个普通文件路径与摘要逐一相同，两个解释器别名保持相对链接；差别只有 electron-builder 默认规则丢弃了 pnpm 副本里一个空的 `.gitkeep` |
| 打包产物端到端 | 探针 `--app` 模式 28/28。以打出来的 `.app` 为准：它自己的 Electron 44.7.0（Node 模式）、`app.asar` 里的壳入口、包内 pnpm、包内 dsh 闭包与载荷；企业底座包由本分支构建并经壳入口安装。工具经企业底座的补丁层注册，对 standard preset 的 agent 可见，包内载荷被安装到 Harness home，Office 技能指向内置依赖，agent 的 shell 用内置 Python 跑通 numpy、pandas 与三个 Office 库 |
| 运行层探针 | 对暂存目录：`--patch` 覆盖层配 Electron 44.7.0 运行器 23/23；企业底座包配 Node 24.21.0 运行器 27/27 |
| 离线用例 | 载荷暂存 25、zip 读取 9、企业包 20、壳 92 全部通过；流水线契约用例覆盖验锁、暂存参数与先后次序 |

**未验**：

- Windows 与 Linux（含麒麟）的载荷没有构建，也没有运行；`win-x64` 只会由 CI 的原生运行器暂存并检查。
- 没有走首启安装器的界面流程；端到端里的企业底座包是手工经壳入口安装的。
- 安装包压缩后的体积增量没有测量；已知载荷解包后为 294.5 MiB。
- macOS 上的签名与公证：载荷里的 Mach-O 文件（`node`、`python3.12`、各 `.so`）在签名构建下如何处理未验证。

**补充记录：Windows 载荷的目录裁剪**：2026-11-28，分支 `feat/desktop-primary-runtime-prune`（基于 `138849b`），取证于 macOS arm64——Windows 载荷无法在本机构建与运行。Windows 目标不带解释器的七个目录：`tcl`、`include`、`libs`、`Lib/idlelib`、`Lib/lib2to3`、`Lib/turtledemo`、`Lib/tkinter`。

| 验证 | 结果 |
|---|---|
| 锁定的 Windows CPython 归档过裁剪函数 | 删 1,714 个文件、10.4 MiB：`tcl` 1,265、`include` 214、`libs` 34、`idlelib` 90、`lib2to3` 75、`turtledemo` 22、`tkinter` 14；解释器、标准库、`ensurepip`、pip 与 `DLLs` 保留 |
| 离线用例 | 载荷暂存 28 全部通过；`win-x64` 夹具按真实归档补全七个目录。五种变异（不接线、去掉删除前的核对、对所有目标裁剪、清单去掉 `tcl`、删除前的核对只看路径是否存在）各有用例失败。最后一种于 2026-11-30 补上（基于 `6b170eb`）：核对只看路径是否存在时，最后一个路径是普通文件，前六个目录被删后才由统计抛出 `ENOTDIR`；改为逐个核对是目录（文件与链接都不算）之后，同样的输入以 `ARCHIVE_LAYOUT_INVALID` 拒绝，七个目录原样保留 |
| 运行期代理 | macOS 载荷的副本删去对应目录（`tkinter`、`idlelib`、`lib2to3`、`turtledemo`、`include` 与 Tcl/Tk，共 619 个文件）后，载荷自己的 Python 跑同一份冒烟脚本通过，对照组也通过 |
| 未验 | Windows 上的真实暂存、安装与 Office 文档转换。CI 的 Windows 任务运行载荷冒烟，冒烟新增一项核对被裁的目录确已不在；`primary-runtime` 的文件数按 CI v0.1.21 的基线应由 6,126 降到约 4,412，以本分支的 CI 产物为准 |

**随包第三方组件与许可**：下表的 Python 发行包许可取自上游为同一 dsh 版本生成的第三方声明，并逐项核对了载荷内各 wheel 的元数据。许可文本一栏记的是各制品原本携带的情况；自 2026-12-01 起安装包不附带任何许可与声明文件（见本节末）。

| 组件 | 版本 | 许可 | 制品携带的许可文本 |
|---|---|---|---|
| Node.js | 24.21.0 | MIT，另有随包第三方组件声明 | 有（`LICENSE`） |
| pnpm | 11.28.5 | MIT | 有 |
| CPython（python-build-standalone 构建） | 3.12.14 | PSF-2.0 | **没有**：上游的独立发行归档不附带许可文本，载荷里也找不到 PSF 许可协议 |
| numpy | 2.3.5 | BSD-3-Clause | 有 |
| pandas | 3.0.1 | BSD-3-Clause | 有 |
| lxml | 6.1.3 | BSD-3-Clause | 有 |
| Pillow | 12.3.0 | MIT-CMU | 有 |
| python-docx | 1.2.0 | MIT | 有 |
| python-pptx | 1.0.2 | MIT | 有 |
| openpyxl | 3.1.5 | MIT | 没有（wheel 只有许可表达式） |
| XlsxWriter | 3.2.9 | BSD-2-Clause | 有 |
| et-xmlfile | 2.0.0 | MIT | 没有（wheel 另带一份 PSF 文本，自身许可只在元数据里） |
| six | 1.17.0 | MIT | 有 |
| python-dateutil | 2.9.0.post0 | Apache-2.0 OR BSD-3-Clause | 有 |
| typing_extensions | 4.16.0 | PSF-2.0 | 有 |
| tzdata | 2025.2 | Apache-2.0 | 有 |
| pip（随解释器） | 26.2.1 | MIT | 有 |

许可文本的去留由项目负责人于 2026-12-01 裁决：安装包不附带任何许可与声明文件，适用范围为 dsh 闭包与内置运行时里的全部组件（品牌与员工包按清单原样交付，不在此列）。裁决时已知其代价：上表各许可都要求 copies 附带许可文本与版权声明，包内没有它们，这一要求即未满足；第三方再分发许可的书面结论仍未出，对外分发的前提不变。Office 转换引擎（LibreOffice Kit 各平台包）为 MPL-2.0，上游的第三方声明写明它不在宽松许可白名单内，接收方须能获得对应源码：引擎的 `sources/` 目录不再随包，`resources/THIRD-PARTY-SOURCES.txt` 写明源码所在的 npm 包、版本与目录。

**补充记录：安装包减项（许可与声明文件、Office 引擎、Windows 标准库归档、Windows 原地使用）**：2026-12-01，分支 `perf/desktop-payload-slim`（基于 `3a25d631`），取证于 macOS arm64，Node 24.21.0，宿主 Python 3.9.6；Windows 载荷未能在本机构建或运行。

| 验证 | 结果 |
|---|---|
| 对 v0.1.23 Windows 包的只读清单 | zip 共 4,847 个文件、961.7 MiB。许可文档在 `app.asar` 内 625 个（一方包 368、第三方 257，1.32 MiB），归档之外 101 个（内置运行时 85、解包的 Office 引擎 14、Electron 自己的 2 个），其中 Electron 的两份占 19.5 MiB，其余 99 个共约 1.2 MiB。Office 引擎的 `sources/` 有 137 个文件，`program/share` 下只服务图形界面的九个目录（`numbertext` 保留）。标准库 `Lib/` 下有 695 个文件（522 个 `.py`、159 个 `.pyc`、14 个数据文件，15.6 MiB）。`DLLs/` 里有 12 个用不到的文件 |
| 判定规则对真实文件名 | 磁盘上 105 个名字带许可字样的文件里规则判中 101 个，归档内 633 个里判中 625 个；没有判中的只有代码与构建产物——pip 内置 `packaging/licenses/` 下的模块与缓存、名字带 notice 的 `tsx`/`css`/`js` 源文件，以及链接器的延迟导入库 `win-delay-load.LICENSE`。核对中补上一类目录：`THIRD_PARTY_NOTICES` 下不带扩展名的声明文件 |
| 标准库归档：同一解释器的对照实验 | 用本机暂存过的同一锁定版本解释器（mac-arm64 的 CPython 3.12.14）复制成四份：散装、归档加时间戳校验的字节码、归档加哈希校验的字节码、归档不带字节码。导入 84 个标准库模块：散装 55 ms，哈希校验 78 ms，时间戳校验在另一个时区 577 ms，不带字节码 558 ms；进程启动 8 ms 对 12 ms。归档在 UTC 下生成、在东八区下运行。两处做错时的表现：只把 `.py` 放进归档，`python -m venv` 失败（`ensurepip` 取不到包内的 wheel）；`.pyc` 放在 `__pycache__/` 下则从不被采用，每次导入都重新编译。22 项功能检查（traceback 源码行、`inspect.getsource`、`pdb`、`doctest`、`unittest`、多进程、`cProfile`、`pydoc`、建虚拟环境装 pip 等）与仓库的载荷冒烟在修正后的三份上全部通过 |
| 载荷冒烟在打包后的真实载荷上 | macOS arm64，CPython 3.12.14：把本机暂存过的 mac-arm64 载荷复制一份，经 `packStdlibArchive` 打包（685 个源文件、45 个数据文件、685 个字节码，10.2 MB），整份冒烟通过，8 秒——包括从归档建虚拟环境并装 pip、读写三种 Office 文档，以及归档检查在东八区与 UTC 下的结果。反向：把归档换成按时间戳校验的字节码后，冒烟在头部标志检查处拒绝；解释器自己对此的表现是 `import json, argparse` 就有 46 个模块的字节码被判失效并重新编译，哈希归档为 0。冒烟脚本第一版断言的 `-v` 输出标记写错了（归档里的导入只打印找到器是 zipimporter，没有 `loaded from Zip` 一句），由这次真实运行改正 |
| 离线用例 | 载荷暂存 34、dsh 暂存 13、安装器与归档及契约 36、企业包 20，全部通过。标准库打包由宿主的 Python 真实执行：两次打包字节一致，另一时区下导入零编译，时间戳校验的字节码每次导入重新编译；归档读回与打包器所报不符时不撤散装文件；解释器说不出归档位置、说在载荷之外或载荷里已有归档时不打包。对实现做了 29 处有效变异，各有用例失败（每轮先确认基线全绿）：许可规则五处（不认以所依许可命名的文件、去掉只认文档的限制、暂存不删、RECORD 不同步、许可文件算进包）、归档检查四处（接受时间戳校验的字节码、不比魔数、不按打包器所报核对、先撤文件后核对）、打包器八处（被校验的哈希、字节码里嵌入构建目录、字节码不放在模块旁、只打包模块不带数据文件、自带缓存进归档、归档记录打包时刻、`site-packages` 进归档、无模块的目录进归档）、暂存七处（清单里的文件缺失不拒、不删散装缓存、不删空目录、非本机目标不拒、载荷之外的归档照收、已有的归档被覆盖、记录不写归档）、Office 引擎三处（删前不核对、`sources/` 留下、转换依赖的目录也裁）、afterPack 不删 Electron 的许可文件、源码说明不写版本 |
| afterPack | Electron 自己的两份许可文件删除并计数；暂存树里留有许可文档时两个平台的构建都失败，且一个文件都不先动；品牌、员工包与名字像许可的代码不在此列 |
| Office 引擎 | Windows 布局的引擎去掉 `sources/` 与九个界面目录（`numbertext` 保留）后，转换依赖的目录与 `program/program` 原样保留；缺 `sources/`、缺清单里的任一目录，或 `program/share` 不是目录，都拒绝且一个都不删；macOS 布局的引擎只去 `sources/`；WASM 引擎与原生引擎不止一个时不动。说明文件写出引擎的包名、版本与 `sources/` 目录 |
| 企业补丁层 | `root` 的表达式在 win32 上不求 `dshHomePath`、取值为空，在 darwin 与 linux 上取 Harness home 下的目录；把它改回无条件安装或无条件原地使用的两种变体都被用例识别。探针按所在平台核对对应的一种 |
| 流水线契约 | Windows 桌面任务的载荷暂存带 `--stdlib-archive`，其余三个桌面任务不带；去掉它或给 macOS 任务加上都被识别 |

**未验**：

- Windows 上 `python.exe` 同目录的 `python312.zip` 是否在 `sys.path` 首位（依据 CPython 3.12 的路径计算源码）、由它建的虚拟环境能否找到归档、冒烟里东八区与 UTC 下的导入检查。CI 的 Windows 任务在原生运行器上暂存并运行冒烟时才见分晓。
- Windows 上原地使用的真机表现：首次调用返回的路径、Harness home 下不再有副本、agent 正运行安装目录里的脚本时升级应用；此前版本复制到 `$DSH_HOME/dsh-runtimes/` 的旧副本不会被清理。
- Office 引擎去掉 `sources/` 与九个界面数据目录后的文档转换结果，没有逐项比对；Calc 的数字转文本数据 `numbertext` 保留。
- 许可与声明文件不随包之后，第三方再分发许可的书面结论。

**补充记录：macOS 与 Linux 运行时裁剪、全平台 `site-packages` 开发用件裁剪与原生构建 `--stdlib-archive`**：2026-12-15，分支 `perf/desktop-primary-runtime-p1`，取证于 macOS arm64（Node 24.21.0）。

| 验证 | 结果 |
|---|---|
| 锁定的 POSIX CPython 3.12.14 归档清单 | 通过下载流逐项核验 `mac-arm64`、`mac-x64`、`linux-x64`、`linux-arm64` 四份 `install_only_stripped.tar.gz`：上游实际携带 Tcl/Tk 9.0（`lib/tcl9`、`lib/tcl9.0`、`lib/tk9.0`、`lib/itcl4.3.8`、`lib/thread3.0.6` 与 `libtcl9.0.*`/`libtcl9tk9.0.*`）及按架构区分的 `_tkinter` 扩展，无 Tcl 8.6 与 `_test*.so`；`share/terminfo`（Linux 2,871 个文件）、`libpython3.12.*`、`libpython3.so` 与 `config-3.12-*` 保留 |
| 本机真实 `mac-arm64` Python 副本实测 | 对 `~/.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/python` 临时副本依次执行 `prunePythonRuntime(..., 'darwin', 'arm64')`、`pruneSitePackagesDevFiles(..., 'darwin')` 与 `packStdlibArchive`（打包耗时 1.64 s）并从空目录执行 `primary-runtime-smoke.py`：运行时裁剪移除 13 项 / 616 个文件 / 11,229,040 字节，开发用件裁剪移除 362 个文件 / 3,137,171 字节，`python312.zip` 体积 6,890,769 字节（1,029 项，移除 1,199 个散装与缓存文件）；总文件数由 4,485 降至 2,821（-37.1%）、字节由 174,996,774 降至 153,279,164；冒烟测试（含 `venv`、`pip check`、`sysconfig`、`zoneinfo`、`Asia/Shanghai` 与 `UTC` 时区导入、Office 文档读写与 `check_pruned()`）11.86 s 全部通过 |
| 符号链接临时目录适配回归 | 在 macOS 上 `os.tmpdir()` 返回 `/var/folders/...` 而 Python `sys.path` 解析为 `/private/var/folders/...`，修正 `packStdlibArchive` 以 `realpathSync` 规范化路径后再计算相对偏移，并补全符号链接父目录单测 |
| 离线与流水线契约用例 | `node --test tests/stage-primary-runtime.test.mjs` 34/34 全部通过：覆盖 `win32`/`darwin`/`linux-x64`/`linux-arm64` 正反向与符号链接拒绝用例、全平台 `site-packages` 开发用件裁剪与 `RECORD` 同步，以及 `build-desktop-macos-arm64`/`build-desktop-windows-x64`/`build-desktop-linux-x64-deb` 必传 `--stdlib-archive`、`build-desktop-linux-arm64-deb` 禁传的四向流水线变异证明 |

**未验**：

- `release-bundle` 在真实 `win-x64`、`mac-arm64` 与 `linux-x64` 原生 runner 上的全量打包及 `linux-arm64` 交叉暂存运行（须合入后经 tag 构建复核）。

**补充记录：Windows Python 运行时剩余小文件清点与安全治理（Issue #1098）**：2026-12-18，分支 `perf/1098-win-python-small-files`，取证于 macOS arm64（Node 26.3.0）；对 `services/forge-desktop/primary-runtime-lock.json` 锁定的 `win-x64` 全量 15 个归档（CPython `3.12.14+20260901` `x86_64-pc-windows-msvc-install_only_stripped.tar.gz` 与 14 个 wheel）按 SHA-256 核验后解包，复现完整暂存裁剪链与 `--stdlib-archive` 打包。

1. **既有规则覆盖与逐阶段文件数对照**：
   - 原始解包（Stage 0）：**7,348 个文件、172,960,597 字节（164.95 MiB）**。
   - 既有裁剪后（Stage 1，标准库打包前）：**3,517 个文件、134,118,772 字节（127.91 MiB）**——`prunePythonRuntime('win32', 'x64')` 裁去 7 个目录与 12 个 `DLLs/` 文件（-1,726 文件、-14.23 MiB）；`prunePythonTests` 裁去 `numpy`/`pandas` 共 14 个 `tests/` 目录（-1,610 文件、-18.70 MiB）；`pruneSitePackagesDevFiles('win32')` 裁去 `.h/.hpp/.pyi/.lib/.pxd/.pxi/.pyx`（-432 文件、-3.58 MiB）；`pruneLicenceDocuments` 裁去许可文档（-63 文件、-0.34 MiB）。
   - `--stdlib-archive` 后（Stage 2，本次修复前）：打包 517 个 `.py` 与 5 个数据文件、移除 681 个散装与缓存文件（-13.28 MiB）并生成 1 个 `python312.zip`，剩余 **2,837 个文件**（2,836 个散装文件，120,194,516 字节 / 114.63 MiB + 1 个 `python312.zip`）。
2. **修复前剩余 2,837 个文件的子树清点**：

| 子树 | 文件数 | 占比 | 体积 | 性质与治理结论 |
|---|---:|---:|---:|---|
| `Lib/site-packages/pip/`（`__pycache__/*.pyc`） | 404 | 14.2% | 4.79 MiB | **已安全裁剪**：Windows 独立 CPython 归档未像 POSIX 版那样剥离 `pip` 预编译字节码（52 个 `__pycache__` 目录）；`pruneSitePackagesBytecode` 删除后同步 `pip-26.2.1.dist-info/RECORD`（844 → 440 行，残留 `.pyc` 行归零） |
| `Lib/site-packages/pip/`（源码与数据） | 430 | 15.2% | 5.22 MiB | 结构下限 / 需架构评审：随解释器提供 `pip` 运行能力与 `pip check` 冒烟 |
| `Lib/site-packages/tzdata/` | 627 | 22.1% | 0.49 MiB | 结构下限：600 个无扩展名 IANA 时区数据文件 + 27 个 `.py`/`.zi`，Windows 下标准库 `zoneinfo` 与 `pandas` 依赖 |
| 其余 13 个 wheel 运行时文件（`pandas` 353、`numpy` 208、`openpyxl` 190、`docx` 119、`pptx` 110、`PIL` 106、`pypdf` 60、`lxml` 45、`xlsxwriter` 43、`dateutil` 19、`et_xmlfile` 3、`pandas.libs` 1、`numpy.libs` 2、顶层模块 3） | 1,262 | 44.5% | 81.12 MiB | 结构下限：核心运行时源码、原生 `.pyd`/`.dll` 及 `python-docx`/`python-pptx` 磁盘模板；不采用 #970 已否决的 `site-packages` zip 方案 |
| `Lib/site-packages/*.dist-info/`（15 个目录） | 64 | 2.3% | 0.36 MiB | 结构下限：PEP 376 元数据，支撑 `importlib.metadata` 与 `pip check` |
| `DLLs/`（21 个 `.pyd` + 4 个 `.dll`） | 25 | 0.9% | 13.31 MiB | 结构下限：运行期原生扩展与 `libcrypto`/`libssl`/`libffi`/`sqlite3` |
| `Lib/venv/` + `Lib/ensurepip/` + 根目录 7 项 + `Scripts/.empty` | 22 | 0.8% | 9.35 MiB（不含 `python312.zip`） | 结构下限：`venv`/`ensurepip`（含内置 `pip-25.0.1` wheel）、解释器二进制与 `python312.zip` |

3. **本次安全修复效果与边界**：
   - `scripts/stage-primary-runtime.mjs` 新增 `pruneSitePackagesBytecode(sitePackages)` 并接入 `stagePrimaryRuntime`，在全平台清除 `site-packages` 下非 `*.dist-info`/`*.egg-info` 的 `__pycache__` 目录并同步 `*.dist-info/RECORD`。
   - 真实 `win-x64` 解包目录实测：移除 **52 个目录、404 个文件、5,019,551 字节（4.79 MiB）**，`pip-26.2.1.dist-info/RECORD` 由 844 行同步至 440 行（另省 24,554 字节）；`dependencies/python` 总文件数由 **2,837 降至 2,433（-404 文件，-14.2%）**，散装文件总字节由 **120,194,516 降至 115,150,411（-5,044,105 字节 / -4.81 MiB）**。
   - 其余微小残余（`numpy/f2py` 25 文件，声明于 `entry_points.txt`；`numpy/testing` 6 文件与 `pandas/_testing` 7 文件，均属公共/内部测试辅助 API；`numpy/random/_examples` 5 文件、`numpy/_core/include` 2 个 `.c` 文件、`numpy/doc/ufuncs.py` 1 文件，合计约 46 个文件、收益 <1.6% 且紧耦合上游 wheel 内部布局）保持原样，不引入脆性白名单。
   - 剩余 2,433 个文件以运行期必需的 `.py`/`.pyd`/`.dll`、IANA 时区文件（`tzdata/` 627 个）与 `pip` 源码（430 个）为主体，构成当前架构（不打包 `site-packages`、保留 `pip`/`venv`/`ensurepip`）下的结构下限；若未来需进一步下探文件数，属于上游依赖选型或安装器架构层评审议题（例如评估是否随包提供 `pip`），而非安全裁剪范围。

**未验**：

- Windows 真机 / CI 原生 runner 上的全量 `win-x64` 暂存、`primary-runtime-smoke.py`（含 `pip check`、`venv`、Office 文档读写与 `python312.zip` 校验）及 NSIS 打包安装实测（待合入后经 Windows runner 复核）。
