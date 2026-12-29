# 小原会议实现与验证记录

设计规格见[小原会议插件详细设计](../plugins/forge-meeting.md)（`CORP-DSH-DESIGN-044`），关联 [issue #1327](https://github.com/hrygo/heluo-forge/issues/1327)。本页记录已执行的本地离线验证证据与尚未在目标环境验证的项。会议服务端与信令协议不在本仓库范围内，联调结论只以真实服务上的实测为准。

## 固定代码基线

离线验证日期 2026-12-25，工作区基线 `origin/main`（`b100debb`）加本次变更。结果栏写明「12-29 复跑」的行，是分支重放到 `origin/main`（`81a208d9`）之后于 2026-12-29 重跑的结果；写明「12-30」的行与全量验收，是分支再次重放到 `origin/main`（`ad591202`）之后于 2026-12-30 重跑的结果；其余行没有在这两个基线上单独重跑（全量验收覆盖其用例）。例外是真实 Electron 屏幕采集探针：它在重放到上一个基线 `393f9290` 之后复跑三次，重放到 `81a208d9` 与 `ad591202` 之后没有再跑。目标 DSH 基线为仓库 `.dsh-version` 锁定的 `0.3.0-rc.2`，桌面壳为仓库锁定的 Electron `44.11.5`。

## Electron 屏幕采集探针（实现前取证）

目的：在写桌面壳代码之前，确定 `getDisplayMedia` 在锁定版 Electron 上触发哪个权限字符串、权限检查处理器是否参与、系统选择器是否接管。方式：用仓库安装的 Electron `44.11.5`（Chromium `152.0.7977.169`，macOS `24.6.0`，本机已授予屏幕录制）起临时隐藏窗口，加载本地页面并分别注册权限处理器与采集请求处理器，记录每次请求的字段与 `getDisplayMedia` 的结果。这一轮的探针脚本是仓库外的临时文件，未入库；入库的复跑入口是下文的 `scripts/probe/run-desktop-shell-display-capture-probe.mjs`。

| 场景 | 观测到的事实 |
|---|---|
| `getDisplayMedia({ video, audio: false })` | 权限请求处理收到 `permission: 'media'`，`details.mediaTypes: []`、`isMainFrame: true`、`requestingUrl` 与 `securityOrigin` 等于页面地址 |
| `getUserMedia({ video: true })` / `{ audio: true, video: true }`（以 `use-fake-device-for-media-stream` 启动） | 同样是 `permission: 'media'`，但 `details.mediaTypes` 为 `['video']` / `['audio', 'video']`——空数组是屏幕采集独有的标记。本机没有摄像头时不加该开关，Chromium 在请求权限之前就以 `NotFoundError` 结束，到不了壳的处理器 |
| 未注册采集请求处理器 | 权限请求被拒时 `NotAllowedError: Permission denied`；权限请求放行时 `NotSupportedError: Not supported` |
| 采集请求处理器回调 `callback(null)` | `AbortError: Invalid capture constraints` |
| 处理器收到的请求字段 | `frame` 非空且可判主框架；`securityOrigin` **带尾斜杠**（`http://127.0.0.1:57031/`），而壳记录的受信 origin 不带，比较前须按 URL 规范化；`videoRequested: true`、`audioRequested: false`（请求音频时仅 `audioRequested` 变为 `true`，`mediaTypes` 仍为空） |
| 无用户手势调用（等待 9 秒让瞬时激活过期后调用） | 处理器收到 `userGesture: false`，Chromium 不自行拒绝——手势必须由壳判定。瞬时激活在一次手势后保留数秒，紧随其后的调用仍带手势 |
| 同源子框架调用 | 权限请求 `isMainFrame: false`、`requestingUrl` 为子框架地址；处理器 `frame` 非主框架 |
| 权限检查处理器 | 收到 `permission: 'media'`，`details` 只有 `embeddingOrigin`、`isMainFrame`、`requestingUrl`，**没有** `mediaTypes`，无法区分屏幕采集与摄像头；检查返回 `false` 不影响 `getDisplayMedia` |
| macOS 15 上注册 `useSystemPicker: true` | 采集请求处理器不被调用，`getDisplayMedia` 的 Promise 持续待决（系统选择器接管）；权限请求处理器仍先收到 `media` + 空 `mediaTypes` |
| 同一页面连续两次 `getDisplayMedia` | 第二次被 Chromium 排在第一次之后，第一次结束前不到达壳的处理器 |

结论（决定壳的实现）：放行只发生在权限**请求**处理器，条件是 `permission === 'media'` 且 `mediaTypes` 为空数组并来自可信主框架；权限**检查**处理器保持一律拒绝（摄像头与麦克风经它无法区分）；用户手势、来源与并发由壳的采集请求处理器自行判定；macOS 15 及以上用系统选择器，其余平台用壳自绘选择器。

## 已执行离线证据

| 验证面 | 复跑命令 | 结果 | 说明 |
|---|---|---|---|
| 桌面壳屏幕采集（纯判定与装配） | `node --test services/forge-desktop/test/display-capture.test.mjs services/forge-desktop/test/shell-display-capture.test.mjs services/forge-desktop/test/display-picker-page.test.mjs services/forge-desktop/test/policy.test.mjs` | 39/39 通过 | 权限请求只放行已完成加载的工作台主框架的屏幕采集；七条回绝规则、选择器应答片段、加固窗口、选定只交付视频、取消与 Esc 与页面结束不交付、macOS 设置指引、系统选择器开关、随窗口收尾与注销、按需加载；页面只作文本渲染且内容策略严格 |
| 桌面壳包形状 | `node --test services/forge-desktop/test/package-shape.test.mjs` | 13/13 通过 | 选择器页面路径取自 `layout.mjs`、按需加载清单含 `display-picker.mjs` |
| 桌面壳全量 | 在 `services/forge-desktop/` 下 `node --test 'test/*.test.mjs'` | 793 项：792 通过、1 项因工作目录失败；12-29 复跑 854 项：853 通过、1 项因工作目录失败 | 失败项 `shell-updater.test.mjs` 的「forced update hides tray manual check…」以仓库根为工作目录复跑通过（该文件 38/38）；它读取相对仓库根的路径，与本次改动无关 |
| 变异验证 | 对每条新增规则做一次改动后重跑上列四份用例 | 40 项中 39 项有用例失败 | 存活的一项是「状态页可信判定」的等价变异：状态页上 `workspaceLoaded` 恒为 `false`，该子条件在现有状态机下不可达。页面用例在编写时还抓出选择器页面「打开系统设置」按钮显隐写反的一处缺陷，修复后通过 |
| 暂存与安装包 | `node --test tests/stage-desktop-payload.test.mjs tests/build-desktop-installer.test.mjs` | 50 + 39 通过 | 选择器页面随包、逐字节一致并记入暂存记录；macOS 构建配置带屏幕录制用途声明 |
| 桌面壳屏幕采集（真实 Electron） | `services/forge-desktop/node_modules/.bin/electron scripts/probe/run-desktop-shell-display-capture-probe.mjs` | 30/30 成立（macOS 15.6 arm64，Electron 44.11.5）；12-29 在上一个基线（`393f9290`）复跑三次均 30/30，重放到 `81a208d9` 之后没有再跑 | 真实 `shell.mjs` 加合成工作台：无手势被回绝（`NO_GESTURE`）、摄像头与子框架被拒、带手势的请求打开壳的选择器（模态、加固配置、只加载壳页面、列出 21 个来源）、Esc 取消不交付、选定后页面拿到 1 路视频与 0 路音频、日志只记 `asked` 与 `granted via=shell-picker` 且不含画面名称、退出流程照常。探针把系统版本设为 macOS 14 以走壳的选择器。探针被看门狗中止时不回收合成工作台的子进程：12-25 调试时留下的 9 个这样的进程还在时，12-29 的首次复跑在选择器放行之后卡住直到被中止，清理后恢复；因果没有单独复现，复跑前确认没有残留的探针进程 |
| 插件包全量 | 在 `packages/forge-plugin-meeting/` 下 `node --test 'test/*.test.mjs'` | 102/102 通过（Node 24.22.3；12-30 界面改写到界面框架上后复跑） | 配置 5、装配准入与身份 16、会议号与邀请链接 7、信令 10、SFU 7、会议引擎 21、客户端 22、界面守卫 5、包形状 9。会议服务以按已部署服务端源码写的替身模拟，mediasoup 设备与传输以替身代替 |
| 生成产物与类型 | 仓库根 `node --run check:meeting` | 通过 | `lib/client.js`（438,649 字节，只去空白与注释）与 `lib/THIRD-PARTY-NOTICES.txt`（14 个包）与源码一致；`tsc --noEmit` 无错误 |
| Client bundle 无头加载与边界 | 包内 `test/client.test.mjs`、`test/package-shape.test.mjs` | 通过 | bundle 只 `require('react')`；登记文案、样式、左侧栏入口、对话输入区入口、小条层与 `main` 面板，用宿主的 React 可渲染；不含 `alert`、`innerHTML`、`window.open` 与本机路径；`files` 之外的目录不随包，形状被改动时用例失败 |
| 对话输入区入口 | 包内 `node --test test/client.test.mjs` | 22/22 通过（12-29） | 胶囊按状态说出「共享屏幕」「正在发起…」「会议中」「共享中」，检查登录状态时不可点，登录或配置缺失时带警示点；一次点击先发起会议、到达后随即请求共享，发起失败不共享，已在会议或已共享时不重复；会议中点击只展开或收起小条。小条显示会议号与共享状态，每个按钮只做它说的事，没有面板服务时不出现「展开面板」；小条层关闭时不渲染。会议以替身引擎代替，没有在真实宿主里看过位置与外观 |
| 界面框架对齐 | 包内 `node --test test/design-tokens.test.mjs`；仓库根 `node --test packages/forge-ui/test/tokens.test.mjs tests/ui-registry.test.mjs` | 5 + 4 + 6 通过（12-30） | 样式只用框架令牌、零裸色值、双主题对比度、悬停限定设备、减少动效、输入法保护、界面文案无内部术语，每项带变异证明；插件登记在全局界面登记表。走查中查出界面框架的一处缺陷并修复：页面外壳自己带作用域标记，而框架样式表只用后代选择器，外壳的布局规则选不中它自己；`packages/forge-ui/test/tokens.test.mjs` 新增一条判据，修复前失败、修复后通过 |
| 仓库级契约 | `node --test tests/brand-assets-closure.test.mjs tests/plugin-display-metadata.test.mjs tests/forge-enterprise-dependencies.test.mjs` | 8 + 34 + 6 通过 | 图标与品牌资产逐字节一致；双语文案与详情页；下游插件的底座依赖契约与底座内件不被复制 |
| 仓库结构 | `node scripts/check-repo.mjs`、`node scripts/check-bundle-tarballs.mjs` | 通过（19 个包完成打包核对）；12-29 复跑通过（22 个包） | 根目录条目已登记；各包可打包 |
| 插件引擎对真实会议服务 | `services/forge-desktop/node_modules/.bin/electron packages/forge-plugin-meeting/scripts/probe-meeting-service.mjs <服务地址>` | 22/22 成立，连跑两次结果相同（macOS 15.6 arm64，Electron 44.11.5） | 服务是 `flyyang/meeting` 仓库 `backend/`（提交 `336ce0a`）在本机运行的一份：`mediasoup 3.19.14`、`socket.io 4.8.1`，通告本机局域网地址。插件自己的引擎由源码直接打包，在两个页面里各跑一份：发起会议并建立媒体通道；按邀请链接加入；参会人员与主题；A 共享后 B 的页面解码出 1280×720 画面（A 编码 17 帧，B 解码 17 帧，ICE 配对成功）；A 共享时 B 被拒绝并被告知是谁在共享；A 停止后 B 的画面消失；反向 B 共享、A 解码；采集轨道被系统结束后共享收尾并提示；B 离开后 A 的名单更新；B 的页面不经离开直接消失时服务端清理并通知 A；非法会议号就地提示。两样是替身：以动画画布代替屏幕采集，员工名由探针给出而非宿主证明。服务端通告回环地址时媒体连不上（页面一侧只有非回环候选），这是本机启动参数的问题，真实部署通告局域网地址 |
| 发布配置声明与出包 | `node scripts/env-contract.mjs report`、`node scripts/env-contract.mjs schema`、`node --test tests/env-contract.test.mjs tests/build-employee-package.test.mjs tests/build-employee-package/extensions-and-config.test.mjs tests/upload-draft-release.test.mjs` | 117/117 通过；12-29 复跑 114/114 通过（主干合入邮件插件的登记并退役非壳登录的配置键之后，这几份用例的数量有变化） | 登记表含 `meeting`（可限定网络）；`plugin.meeting.serverUrl` 进报告与 JSON Schema；列出插件而缺键按路径拒绝，地址带路径、查询或片段被插件校验器拒绝，限定网络后同一地址照常随包；未列出时该键不交付；仓库 `deploy/build.json` 列出它并列入默认禁用 |
| 随包范围与默认禁用 | 与上一行同批运行 `tests/build-employee-package/extensions-and-config.test.mjs`、`tests/env-contract.test.mjs` | 12-29 通过（计入上一行的 114/114） | 仓库 `deploy/build.json` 把 `forge-plugin-meeting` 写进 `build.desktopExtensions` 与 `build.disabledExtensions`：按仓库构建配置出包，员工包带会议插件、清单行带 `disabled: true`，统一配置文件带 `config.meeting.serverUrl`；文档缺该键时在第一次构建之前按路径拒绝，默认禁用不免除必填。默认禁用只让安装器装入归档依赖而不写入 `dsh.profile.bundles`；在内网手动开启尚未实测 |
| 提交前团队敏感扫描 | 团队提交钩子 | 插件提交首轮 17 处命中，处理后 0 命中并签名 | 命中都是规则落在普通文本上：bundle 里第三方库注释中的地址样示例、一个以 local 作顶级域的文案键被读作主机名（已改名）、测试夹具里的口令地址与路径字面量。处理在内容一侧——构建只去空白与注释、文案键改名、夹具按仓库惯例在运行时构造——不使用豁免标记 |
| 全量验收 | `pnpm check`（Node 24.22.3） | 通过；12-29 复跑通过（9524 项：9467 通过、57 跳过、0 失败）；12-30 重放后复跑通过（9580 项：9522 通过、58 跳过、0 失败） | 静态检查（含 `check:mail`、`check:meeting`）、changelog 预检（两个碎片）、全量单测 0 失败 |

用例在编写时抓出六处缺陷，均在本页证据产生之前修复：信令把数组当成事件对象、标识为空的事件也被派发；socket 已连接时没有记下「曾经连上」；进入已有人共享的房间时把共享者清空；入会超时被报成「已离开会议」；SFU 打开失败后留下半开的传输；共享可用性只判断 `getDisplayMedia` 是否存在，在浏览器里会打开系统自己的选择器。这些缺陷没有进入任何提交，因此没有保留「未修版本上失败」的对照记录；插件侧也没有像桌面壳那样逐条规则做变异验证，只有包形状用例自带一组变异证明。

## 未验项（目标环境）

| 验收项 | 当前状态 | 解除判据 |
|---|---|---|
| 锁定版 DSH 内的装配与本机端点 | 未验证（包内用例以替身宿主覆盖 `apply()`、`auth: 'anonymous'` 路由与 `connection.admit`） | 在已安装的 `0.3.0-rc.2` Profile 中由同一企业底座放行插件行；渲染端带意图头请求 `GET /api/forge-meeting/session` 得到 200 与显示名、服务地址 |
| 已部署会议服务上发起、加入、观看与两端互看共享 | 未验证（同源码服务在本机已通过，见上表；已部署服务的版本与网络条件未核对） | 对已部署地址运行上表的探针，再用真实屏幕完成一次发起方与加入方的共享互看，记录服务版本与网络 |
| 房间满员、断线重连后重新入会、多人观看 | 未验证（页面不经离开直接消失时服务端清理并通知对方，已在本机同源码服务上成立） | 在真实服务上复现并核对界面状态 |
| 传输层中断而信令未断时的表现 | 未验证（插件不监听传输状态，预期画面停住、需离开后重新加入） | 在真实服务上复现（例如拦住媒体端口），据结果决定是否加自愈 |
| 员工包登录后在「小原会议」完成一次会议 | 未验证 | 员工包或桌面测试包内实测，记录包版本 |
| 对话输入区入口在锁定版 DSH 内的呈现 | 未验证（无头渲染覆盖状态与行为；`conversation.input.left` 与 `shell.overlay` 的可用性以邮件插件在同一版本的使用为准） | 已安装的 Profile 里：胶囊出现在输入区左侧、排在邮件胶囊之后；点击后小条出现在输入区上方且不遮住输入；Esc 收起 |
| macOS 15 及以上系统选择器在成品安装包内的采集 | 未验证（系统选择器接管时壳的处理器不被调用，离线用例与探针覆盖不到） | 安装包实测：系统选择器出现、选定后共享、取消后按钮复原 |
| macOS 15 以下的系统授权弹窗与壳自绘选择器 | 未验证（本机探针只是把系统版本设为 macOS 14） | 目标机实测授权引导与选择器 |
| Windows x64 与银河麒麟的壳自绘选择器与采集（含 Wayland） | 未验证 | 目标机实测选择器出现、来源列表非空、选定后共享 |
| 未登录、服务地址未配置、服务不可达、满员、他人共享中、采集取消各提示 | 未验证（离线用例覆盖状态与文案） | 目标环境逐项复现并核对提示与可操作性 |
