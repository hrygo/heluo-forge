# 小原会议插件（@heluo/forge-plugin-meeting）详细设计

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-DESIGN-045 |
| 文档名称 | 小原会议插件（@heluo/forge-plugin-meeting）详细设计 |
| 版本 | V0.4.0 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | DSH 平台组（代拟） |
| 负责 | 平台组（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-30 |
| 门禁 | 设计：索引登记与评审；实机：已部署会议服务联调与三端桌面壳屏幕采集；发布：`plugin.meeting.serverUrl` 取值与内网手动开启（见 §11、§12） |
| 模块状态 | 可用（Host 与 Client 已实现，包内离线用例 102 项通过，引擎已对同源码会议服务在本机实测；已部署会议服务联调与三端桌面壳采集待验，见[小原会议实现与验证记录](../verification/forge-meeting.md)） |

> 编制依据：目标宿主 DSH 以仓库根 `.dsh-version` 锁定的 `0.3.0-rc.2` 为准。2026-12-25 在同版本安装产物中核验了客户端注册面（`slots` 的 `main` 键控全幅面板、`sidebar.panellist` 列表项、`layout.selectPanel` 与 `panelInfo`；`conversation.input.left` 与 `shell.overlay` 以邮件插件在同一版本的使用为准，本插件未在已安装的 Profile 里实测）与页面内容安全策略（宿主前端与桌面壳均未设置，渲染端可直连内网会议服务）；Host 侧 `webServer.register`、`connection.admit` 与 `forgeEnterpriseBase` 的用法取自同版本已在用的下游插件（[小原AI助手通道](forge-xiaoyuan.md)、[云文档接入](forge-docs.md)）。会议服务协议取自已部署服务端的源码与现有网页端（Socket.IO 信令与 mediasoup SFU），未在真实服务上验证的部分登记于 §12。
>
> 关联文档：[需求基线](../../requirements/requirements-baseline.md)（S11）、[逐模块设计索引](../README.md)、[平台化拓展指导纲领](../../architecture/platform-extensibility-charter.md)、[DSH 插件高阶规范](../../engineering/dsh-plugin-conventions.md)、[桌面壳设计](../services/desktop-shell.md)（[壳内认证与数据](../services/desktop-shell/02-iam-security-and-data.md)）。跟踪 [issue #1327](https://github.com/hrygo/heluo-forge/issues/1327)。

## 1. 结论

`@heluo/forge-plugin-meeting`（界面名「小原会议」）把企业内网已部署的屏幕共享会议服务的客户端做进小原 Work：员工在左侧栏打开「小原会议」，发起会议或按会议号、邀请链接加入，查看参会人员，观看他人共享的屏幕，并在应用内共享自己的屏幕或窗口，全程不离开桌面应用。对话输入区另有「共享屏幕」入口：一次点击发起会议并开始共享，输入区上方的小条给出会议号、复制邀请、停止共享、离开与展开面板。会议服务端与信令协议不变，本设计只覆盖客户端。

**命名对应**：文档名「小原会议插件」；包名与目录 `@heluo/forge-plugin-meeting` / `packages/forge-plugin-meeting`；Host 索引入口 `src/index.mjs` 导出 `name: 'forge-meeting'`；补丁子行 `id: heluo-meeting`、装配门 `id: heluo-meeting-gate`；扩展登记角色 `meeting`，企业配置命名空间 `meeting`；Client 样式类前缀 `.fmeet-`。

**形态判定**：按纲领的 L0–L3 阶梯，会议是带音视频渲染、常驻连接与多控件并发状态的独立复合交互工作台，L0 配置、L1 工具与 L2 卡片都承载不了持续的视频画面与采集交互，因此采用 L3 独立插件。插件不进内置默认集，经插件市场安装或由员工包交付（项目负责人于 2026-12-25 确认）。

**共享自己的屏幕依赖桌面壳**：壳此前拒绝一切媒体权限且未注册屏幕采集请求处理器。放行口径、选择器与用途声明见桌面壳设计[壳内认证与数据 §渲染进程权限](../services/desktop-shell/02-iam-security-and-data.md)；本插件只调用 `navigator.mediaDevices.getDisplayMedia({ video, audio: false })`，不申请摄像头与麦克风。

**边界如实说明**：会议服务端当前不校验身份，入会用户名由客户端自报。插件的 IAM 门禁只保证入会入口在已确认的员工会话下工作、显示名取自企业账号，不构成服务端鉴权，也不能阻止他人用其他客户端冒名入会。

## 2. 目标与非目标

**目标**

- 发起会议：生成 `XXX-XXX-XXX` 会议号，可选填会议主题，发起人自动入会。
- 加入会议：输入会议号或粘贴邀请链接加入。
- 会中：显示会议主题、会议号与参会人员列表；观看房间内当前的共享画面；复制邀请链接；离开会议。
- 共享自己的屏幕或窗口：由用户在桌面壳的选择器中选定来源；可随时停止；用户在系统的「停止共享」按钮上停止时同步收尾。
- 每种失败都有可判定的状态与可操作的提示：未登录企业账号、服务地址未配置、服务不可达、房间满员、他人正在共享、采集被取消或被系统拒绝、连接中断。
- 身份失效即离会：账号退出、切换或会话到期时自动离开会议并说明原因。

**非目标**

- 不做摄像头、麦克风、主持人控制、聊天、录制、虚拟背景与布局自定义；不传输音频。
- 不改会议服务端、不改信令协议、不代理媒体数据；媒体流经 SFU 直连，不经 DSH Host 转发。
- 不提供手填用户名或匿名入会；不提供任何跳转浏览器共享的入口，邀请链接只用于复制给他人。
- 不做刷新后自动回到会议、不做历史会议列表、不落盘任何会议状态。
- 不把会议服务地址写死在包内，不从环境变量读取配置。

## 3. 需求与依赖

| 需求/验收 | 关系 | 说明 |
|---|---|---|
| 需求基线 S11 小原会议 | 支撑 | 发起、加入、观看、共享、离开五项闭环；IAM 门禁与失败提示是验收的一部分 |
| 插件隔离（REQ-17） | 支撑 | 配置缺失、IAM 缺失、企业底座缺失均降级为可操作提示或入口不出现，不影响其他插件 |
| 内置默认启用红线 | 约束 | 插件默认关闭、不列入内置默认集；服务地址未配置时入口给出明确提示而不是报错堆栈 |
| 宿主访问准入 | 依赖 | `/api/forge-meeting/*` 经 `connection.admit` 只允许本机所有者访问；准入服务缺失或异常一律 503 |

| 依赖 | 类型 | 版本约束 | 缺失时的行为 |
|---|---|---|---|
| 企业底座 `@heluo/forge-enterprise-bundle` | peer / 装配门 | 源码 `workspace:*`；产物精确到 `0.1.0`，补丁门 `forgeEnterpriseBase@0.1.0` | 同一 Profile 缺底座或版本不匹配时 `cordis:group` 门不装配插件行，入口不出现 |
| 企业底座公布的 `meeting` 命名空间 | 配置 | `plugin.meeting.serverUrl`，见 §5.1 | 未配置时面板显示「服务地址未配置」并提示联系管理员；不回落到别的来源 |
| DSH 宿主 `iam`（底座内件 `forge-iam`） | 宿主服务 | `engines.dsh` 跟随仓库根 `.dsh-version` | IAM 缺失、停用或未就绪时一律拒绝入会与共享（`MEETING_IAM_REQUIRED`），不以缓存、本机登录态或其他凭据替代 |
| DSH 宿主 `webServer`、`connection`（+ `connection:authentication`） | 宿主服务 | 同上 | `webServer` 缺失时本机端点不挂载，面板停在「本机宿主暂不可用」；`connection` 缺失或异常时端点返回 503 |
| DSH 宿主 `slots`、`locale`、`layout` | 宿主服务（Client） | 同上 | 面板、左侧栏入口与对话入口不渲染；Host 半不受影响 |
| 桌面壳屏幕采集放行 | 宿主能力（可选） | Electron `44.11.5`（仓库锁定版） | Client 只在页面运行于 Electron（`navigator.userAgent` 含 `Electron/`）且存在 `getDisplayMedia` 时提供共享；否则点击后说明「当前环境不支持在应用内共享屏幕」，不提供浏览器替代入口。是否放行与用哪个来源由壳决定：macOS 15 及以上走系统选择器，其余平台走壳自绘选择器 |
| 会议服务（mediasoup SFU + Socket.IO） | 外部系统 | 服务端 `socket.io 4.x`、`mediasoup 3.x`；客户端固定 `socket.io-client 4.8.1` 与 `mediasoup-client 3.18.3`（与现有网页端锁定版本一致） | 不可达或超时返回 `MEETING_SERVER_UNREACHABLE`，可重试 |

## 4. 扩展形态与边界

| 项 | 内容 |
|---|---|
| 形态 | 下游单安装单元：Host 插件（`src/index.mjs`，导出 `name: 'forge-meeting'`）+ Client 插件（`lib/client.js`），由 `cordis.patch.yml` 以 `cordis:group` 版本化企业底座装配门包住插件子行（`id: heluo-meeting`）；角色为 consumer，可经插件市场安装或随员工包交付 |
| 运行位置 | Host 在本机 DSH Host 进程，只提供本机端点；Client 在渲染端，直接连接会议服务（WebSocket 信令与 SFU 媒体）。Host 不接触媒体与信令 |
| 目标 DSH 与 SDK | 目标版本见仓库根 `.dsh-version`（本插件 `engines.dsh` 跟随该基线）；Client 以 TypeScript 编写，界面写在仓库的界面框架 `@heluo/forge-ui` 上（[CORP-DSH-DESIGN-043](../plugin-ui-framework.md)），经 `esbuild` 打成单个 `lib/client.js`：框架在构建期内联，React 取自宿主（`require('react')`），不自带 React 副本 |
| 使用的 seam 或服务 | Host：`webServer`（本机端点，`auth: 'anonymous'` + 自行经 `connection.admit` 校验）、`connection` + `connection:authentication`（访问准入）、`forgeEnterpriseBase`（`meeting` 命名空间）、`iam`（`getSession()` 与 `getView()`）。Client：`slots`（`main` 面板、`sidebar.panellist`、`conversation.input.left` 与 `shell.overlay`）、`locale`、`layout` |
| 配置与密钥来源 | 非密钥配置：发布配置文档 `plugin.meeting.serverUrl` → `enterprise-config.mjs` 声明 → `build-employee-package.mjs` 校验 → 员工包 `enterprise-config.json` → 底座 `forgeEnterpriseBase.meeting`。本插件不需要密钥 |
| 不修改的核心 | 不改 DSH 宿主、企业底座、其他插件；不注册 Agent 工具、命令或设置页；不提供后台常驻进程 |
| 装配方式 | `cordis.patch.yml` 只插入一个 `cordis:group` 门：`group: true`、`inject: { forgeEnterpriseBase: true, 'forgeEnterpriseBase@0.1.0': true }`，其 `config:` 下挂插件子行，子行显式写中性 `config: {}`。代码侧 `inject` 只声明硬依赖 `webServer`、`connection`、`connection:authentication` 与 `forgeEnterpriseBase`；`apply()` 不返回业务对象，清理经 `ctx.effect` 注册 |

**构建步骤的取舍**：仓库约定 Client 为单个注册 bundle；本插件需要打包 `mediasoup-client` 与 `socket.io-client` 两个运行依赖，无法以手写单文件维护，因此沿用技能管理器的做法——`src/client/` 下的 TypeScript 源码经包内 `scripts/build.mjs` 生成 `lib/client.js`（约 440 KB）与 `lib/THIRD-PARTY-NOTICES.txt`（所带第三方包的许可清单），`scripts/check-generated.mjs` 核对源码与产物一致，根 `check:static` 以 `check:meeting` 执行该核对与类型检查。构建只去掉空白与注释，不改写语句与函数名：第三方库的注释里带有形似内网地址的示例，而产物要过提交前的敏感扫描；保留函数名则让用户机器上的报错堆栈仍能指到出错的函数。打包与核对调用 `@heluo/forge-ui/build` 的预设（`buildPluginClientBundle`、`checkGeneratedArtifacts`），对外部模块的处理与产物规范由它定；本插件只追加「去空白与注释」一项。第三方声明由包内 `scripts/build-notices.mjs` 收集，不用预设自带的那一份：`socket.io-client` 的 `build/esm` 目录里带着一份版本号较旧的自述文件，框架的收集器停在这份文件上，会去找一份不存在的许可；两份收集器读取与脱敏的规则相同。构建产物随源码入库，出包不执行插件脚本。两个运行依赖与界面框架只声明在 `devDependencies`，只进 Client bundle。

**对外导出面**（`package.json` `exports`）：`.`（Host 入口）、`./client`、`./config`、`./errors`、`./locale/*.json`、`./icon`。不导出会议引擎或内部状态。

## 5. 接口与配置

### 5.1 配置项

| 配置项 | 类型 | 默认值 | 必填 | 说明 |
|---|---|---|---|---|
| `serverUrl` | string | — | 员工包列出本插件时必填 | 会议服务根地址，`http://` 或 `https://`，可带端口，不带路径、查询串、片段与凭据；如 `http://meeting.corp.example:3000`。由发布配置文档 `plugin.meeting.serverUrl` 提供；开发调试可写在插件自己那一行 |

行配置与企业命名空间按键合并，行优先（`mergeConfig(forgeEnterpriseBase.meeting, ctx.fiber.rawConfig ?? hostConfig)`）。`serverUrl` 缺失、类型不符或不满足上述形态时 `validateConfig` 报 `CONFIG_INVALID`；未配置时插件仍装配、面板可打开，只是不可发起或加入会议。

### 5.2 本机 HTTP 端点

Host 通过 `webServer.register({ kind: 'prefix', path: '/api/forge-meeting', auth: 'anonymous' })` 注册（声明 `anonymous` 是因为处理器自行校验，避免宿主在处理器之前拦成 401），只服务 Client 半。Client 按页面所在的 base 解析端点，与宿主前端和技能管理器同一约定：DSH 被反向代理挂在路径前缀下时，根绝对路径会丢掉前缀；不在页面里或 base 不是地址时路径原样使用。

| 方法与路径 | 用途 | 返回要点 |
|---|---|---|
| `GET /api/forge-meeting/session` | 入会、共享前与会中复核取得当前员工显示名与服务地址 | `{ displayName, serverUrl }`；只含白名单字段，不含令牌、工号与部门 |

**访问准入**：每个请求要求意图头 `x-forge-meeting-request: 1`，再经 `connectionRejection(request, () => connection)`（`@heluo/forge-enterprise-bundle/connection-admission`）：只有 `connection.admit` 判定为本机所有者才放行，401 / 403 / 503 分别映射 `MEETING_AUTH_REQUIRED` / `MEETING_FORBIDDEN` / `MEETING_HOST_UNAVAILABLE`，`connection` 缺失或异常一律 503。前缀下的未知路径返回 404，其他方法返回 405。

**身份门禁**：`GET /session` 读取 `iam.getSession()`（`status === 'ready'`、`signedIn === true` 且 `principal.issuer`、`principal.subject` 非空）与 `iam.getView()`（`state === 'ready'`、`signedIn === true`）；任一不满足、读取抛错或 `iam` 不可用都返回 `MEETING_IAM_REQUIRED`，不做任何回退。显示名取 `view.identity.name`，首尾空白去掉、最长 64 个字符；为空且 `iam.resolveIdentityProfile()` 可用时等它补取一次并复核会话未变，仍为空则取 `principal.subject`。`serverUrl` 未配置返回 `MEETING_CONFIG_INCOMPLETE`。

### 5.3 会议服务协议用法

协议保持已部署服务端原样，不做扩展：

| 环节 | 客户端发出 | 服务端返回 | 要点 |
|---|---|---|---|
| 连接 | Socket.IO，仅 `websocket` 传输 | `connect` | 透传 `socket.id` 作为入会 `userId`（见下） |
| 入会 | `join-room(roomId, userId, username, meetingTitle)` | `room-users([{ id, username }])`、`room-info({ meetingTitle, roomId })`；房间满员时只向请求方发 `room-full(roomId)` | `username` 为企业账号显示名；会议主题只在房间首次创建时生效 |
| 会中通知 | — | `user-connected(user)`、`user-disconnected(userId)`、`screen-share-started(userId)`、`screen-share-stopped(userId)` | 维护参会人员与当前共享者 |
| 设备与传输 | `get-router-rtp-capabilities(roomId)`、`create-webrtc-transport(roomId, direction)`、`connect-transport({ transportId, dtlsParameters })` | `router-rtp-capabilities`、`webrtc-transport-created`、`transport-connected` | 入会后建立接收传输；首次共享时再建立发送传输 |
| 观看 | `consume({ transportId, producerId, rtpCapabilities })`、`resume-consumer({ consumerId })` | `consume-accepted`、`consumer-resumed`；他人开始共享时收到 `new-producer({ producerId, peerId, kind })`，结束时收到 `producer-closed({ producerId })` | 每个 producer 一个 consumer，画面按 `peerId` 归到参会人 |
| 共享 | `produce({ transportId, kind, rtpParameters })`，成功后 `screen-share-started(roomId, userId)` | `produce-accepted` | 单路视频，`maxBitrate` 1.5 Mbps，不带音频 |
| 停止共享 | `close-producer({ producerId })`、`stop-screen-share(roomId)` | 向房间广播 `producer-closed` 与 `screen-share-stopped` | 两条都发：前者让观看者收掉画面，后者清共享者 |
| 离会 | `leave-room(roomId, userId)` | 向房间广播 `user-disconnected` | — |

**`userId` 恒等于 `socket.id`**：服务端以客户端自报的 `userId` 作房间成员键，又在停止共享、断开清理等处与 `socket.id` 比较；现有网页端两者相同，服务端才表现一致。插件沿用该约定，断线重连后 `socket.id` 变化，必须重新入会（见 §7.4）。

**请求串行与超时**：服务端应答不带请求标识（`transport-connected`、`produce-accepted` 无法区分是哪一次请求），因此信令请求逐个排队、同一时刻只有一个在途。建连与 `join-room` 各自在 15 秒内未完成按 `MEETING_JOIN_TIMEOUT`，其余请求 8 秒未应答按 `MEETING_SIGNAL_TIMEOUT` 并触发离会；服务端回 `error` 事件按 `MEETING_SERVER_ERROR`。

### 5.4 界面注册点

| 槽位 | 内容 | 边界 |
|---|---|---|
| `sidebar.panellist` | 「小原会议」入口，打开全幅面板 | 只登记一项；设置页不另加入口 |
| `conversation.input.left` | 会中状态胶囊（order 26，排在邮件胶囊之后）。**仅在会议中显示**，严格收敛为两个中性微点状态：`● 参会中`（绿点）与 `● 共享中`（红点）；点击展开或收起上方浮层。未入会或未登录时不渲染，登录与配置引导统一收口在「小原会议」面板内 | 宿主没有这个槽位时不登记，其余入口不受影响 |
| `shell.overlay` | 会中快捷浮层（order 85），仅在会议中且胶囊展开时渲染，按胶囊 `getBoundingClientRect()` 动态锚定在胶囊正上方 `12px` 处：状态圆点、可点击复制会议号、结构化「复制邀请」、收起、会议主题、主动作（`共享屏幕` / `停止共享`）与安静的「离开」；不提供多余的「展开面板」入口 | 非阻塞：外层不拦点击，只有卡片本身可点；收起后不占位；Esc 收起（带 IME 保护），且只在展开时监听 |
| `main`（键控全幅面板） | 立在界面框架的页面外壳（`PluginPageShell`）上：顶栏 `44px`，其下是横幅位，整体采用与小原邮件 / 企业账号一致的 95% 中性黑白灰 + `6px` 状态圆点视觉语言。大厅：顶栏右侧无框显示 `● {姓名}`；检查登录态居中显示「正在确认登录状态…」；受阻时居中显示单色描边图标与 `WorkspaceState`（含「打开设置」/「重新检查」）；就绪态为单列居中流——唯一主按钮「发起会议」（默认生成「`{姓名}预定的会议`」，绝不为空）+ 默认折叠的「+ 自定义主题」+ 单行「粘贴会议号或邀请信息 \| 加入」（支持多行邀请文本解析，格式合法才启用）。会中：顶栏右侧是中性一体化胶囊（会议号点击复制 / `复制邀请` 复制含主题、会议号与链接的结构化文本）与默认收起的「参会 N」开关；空舞台居中并置会议主题、会议号、`复制邀请` 与唯一主按钮「共享屏幕」（媒体准备中显示「准备中…」）；共享画面时顶部居中悬浮无边框微浮徽章（不挡底部内容）；右侧为按需展开的 `240px` 可折叠滚动参会人侧栏（10 人及以上显示搜索，无主持人徽章）；底栏右侧仅保留必要操作（「停止共享」中性描边暗红字与「离开会议」） | 样式只用框架的 `--fui-*` 语义令牌与 `.fmeet-*` 类名；每页至多一个主动作；不用 `alert` / `confirm`；离开与停止共享是直接动作，不弹二次确认 |

**界面框架的接入**：Client 以 `devDependencies` 引入 `@heluo/forge-ui`，面板用 `PluginPageShell`、`WorkspaceState`、`CountText`，小条用 `resolveQuickOverlayLayout`（输入区上方浮层的三档高度预算），每个槽位入口包一层 `PluginErrorBoundary`，样式经 `injectPluginStyles` 以 `data-plugin-css` 注入并在卸载时移除。按钮、输入框、胶囊与参会人列表用本包的 `.fmeet-*` 类名写在框架令牌上，与邮件插件的做法相同：框架的基础控件门面在宿主之外没有外观，无法在离线用例里核对。对话输入区的胶囊与小条渲染在页面外壳之外，根元素自带 `.fui-scope`，令牌才有着落。包内 `test/design-tokens.test.mjs` 跑框架的 8 项界面守卫；插件登记在 `scripts/lib/ui-registry.mjs`（`sidebar.panellist` 的 `id` 为 `meeting`、`order` 为 3，类名前缀 `fmeet-`）。界面用例跑在构建产物 `lib/client.js` 上，测的就是随包发布的代码。

会议引擎是 Client 模块级单例：用户切回对话或别的面板时连接、观看与共享保持，返回面板时恢复画面。胶囊、小条与面板读的是同一个引擎；小条是否展开由胶囊与小条共用的一个状态给出。

## 6. 权限、凭据与数据

| 项 | 处理方式 | 生命周期 | 失败时 |
|---|---|---|---|
| 员工身份 | 每次发起、加入、共享前经 `GET /session` 取当前员工会话；会中每 30 秒复核一次 | 会话期间 | 复核失败（账号退出、切换、到期或宿主不可达）即自动离会并显示原因 |
| 显示名 | 取自 `iam.getView().identity.name`，随入会报文发给会议服务端，对同会人员可见；不进日志 | 会话期间 | 缺失时取 `principal.subject` |
| 令牌与密钥 | 插件不读取、不保存、不传输任何令牌；IAM 令牌不进入渲染端与本机端点响应 | — | — |
| 会议数据 | 参会人员、会议主题、共享画面只在内存中；不写 localStorage、sessionStorage、文件或 SQLite | 面板关闭、离会或应用退出即清除 | — |
| 屏幕来源 | 由桌面壳的选择器交付，只含视频轨；音频、摄像头与麦克风从不申请；用户在系统「停止共享」上操作时轨道结束，插件随即收尾 | 一次共享期间 | 采集被取消或拒绝时按 §8 处理，不留半开状态 |
| 日志 | Host 只记事件名与原因码（见 §9），不记显示名、工号、会议号、服务地址与媒体信息 | 宿主日志策略 | 日志不可用不影响功能 |

## 7. 流程

### 7.1 发起与加入

```mermaid
flowchart TD
  A[点击发起会议或加入会议] --> B[GET /session 复核员工会话]
  B -->|未登录 / 未配置 / 宿主不可用| R[显示原因，停在当前视图]
  B -->|通过| C[连接会议服务]
  C -->|连接失败或超时| U[MEETING_SERVER_UNREACHABLE，可重试]
  C --> D[emit join-room]
  D -->|room-full| F[MEETING_ROOM_FULL]
  D -->|room-users + room-info| E[进入会中视图，建立接收传输]
  E --> G[有共享者则消费当前画面]
```

发起会议时会议号由客户端生成（`A-Z0-9` 三段共九位，`crypto.getRandomValues`），未填主题时自动使用「`{姓名}预定的会议`」发给服务端（不留空标题）；加入时输入框同时接受会议号、邀请链接（取 `roomId` 查询参数）以及包含二者的多行邀请文本，格式合法才启用加入按钮。入会等待 `room-users` 与 `room-info`，超时按 `MEETING_JOIN_TIMEOUT` 回到大厅。

### 7.2 观看他人共享

收到 `new-producer` 或入会时服务端补发的 producer 列表后，为每个 `producerId` 创建 consumer；`consumer-resumed` 后画面进入共享区。同一 `peerId` 只保留一路画面。`producer-closed`、`user-disconnected` 或共享者停止时移除对应画面并释放 consumer。

**媒体通道**：入会后建立 mediasoup 设备与接收传输，首次共享时再建发送传输；建立失败时 `media` 为假，共享区显示「当前环境无法收发共享画面」，共享按钮点击后说明同一原因，离开后重新加入可恢复。插件不单独监听 WebRTC 传输的连接状态：传输层中断而信令连接未断时画面停住且没有提示，需要离开后重新加入；信令连接断开时按 §7.4 重建全部传输。

### 7.3 共享自己的屏幕

```mermaid
flowchart TD
  A[点击共享屏幕] --> B{他人正在共享?}
  B -->|是| X1[MEETING_SHARE_BUSY]
  B -->|否| C[GET /session 复核员工会话]
  C -->|未通过| X2[显示原因并离会]
  C -->|通过| E[getDisplayMedia video, audio:false]
  E -->|NotAllowedError 或 AbortError| X3[静默取消，按钮复原]
  E -->|其他失败| X4[MEETING_MEDIA_FAILED]
  E -->|取得视频轨| D[建立发送传输]
  D --> F[produce 单路视频]
  F --> G[通知服务端 screen-share-started]
  G --> H[本地显示共享预览，按钮变为停止共享]
  H -->|用户点停止 或 系统停止共享| I[close-producer 与 stop-screen-share]
  I --> J[停止轨道，按钮复原]
```

「他人正在共享」以会中维护的当前共享者判断；服务端另有基于 `socket.id` 的共享者字段，两者在 `userId === socket.id` 约定下一致。采集紧跟员工复核发出、早于发送传输的建立，让它在点击手势的有效期内到达桌面壳——壳只放行带用户手势的请求。是否放行、用哪个来源由桌面壳决定，插件不读取来源列表、不接触缩略图。点击时若媒体通道未建立，说明「当前环境无法收发共享画面」而不打开选择器。

### 7.4 断线、身份失效与离开

- **信令断开**：Socket.IO 自动重连（间隔 1–5 秒，最多 20 次）。断开期间面板显示「连接中断，正在重连」，观看画面清空、媒体通道关闭；正在共享时共享立即结束并提示重新共享，因为服务端已随旧连接关闭该成员的 SFU 资源。重连成功后以新的 `socket.id` 重新入会、重建媒体通道，并等入会时服务端补发的 producer 重新观看。重连次数用尽时以 `MEETING_SERVER_UNREACHABLE` 离会。离会或应用退出时不再重连。
- **身份失效**：会中每 30 秒复核一次 `GET /session`；连续两次失败（或首次即返回未登录、无权）即自动离会并显示原因。复核在重连期间暂停，重新入会后恢复。
- **离开**：停止共享（如有）、关闭全部 consumer 与 transport、发 `leave-room`、断开连接、清空内存状态并回到大厅。
- **并发与重复提交**：发起、加入、共享、离开各为单飞——同一动作进行中再次点击不产生第二个请求；共享进行中点离开按「先停止共享再离会」处理。

## 8. 失败模式

| 场景 | 行为 | 用户可见结果 | 是否可重试 |
|---|---|---|---|
| 未登录企业账号、IAM 缺失或未就绪（`MEETING_IAM_REQUIRED`） | 拒绝发起、加入与共享；会中则自动离会 | 「请先在『设置 → 企业账号』登录」，并提供打开设置的按钮 | 登录后重试 |
| 服务地址未配置（`MEETING_CONFIG_INCOMPLETE`） | 大厅可打开，发起与加入按钮说明原因 | 「会议服务地址未配置，请联系管理员」 | 配置后重试 |
| 本机宿主不可达或准入服务异常（`MEETING_HOST_UNAVAILABLE`） | 端点 503 | 「本机服务暂不可用，请稍后重试」 | 可重试 |
| 非本机所有者或缺意图头（`MEETING_AUTH_REQUIRED` / `MEETING_FORBIDDEN`） | 端点 401 / 403，不返回显示名与地址 | 无界面入口；仅日志记录 | — |
| 会议服务不可达或连接超时（`MEETING_SERVER_UNREACHABLE`） | 不进入会中视图 | 「连接会议服务失败，请检查网络后重试」 | 可重试 |
| 房间满员（`MEETING_ROOM_FULL`） | 回到大厅 | 「会议已满员（最多 100 人）」 | 否 |
| 入会或信令超时（`MEETING_JOIN_TIMEOUT` / `MEETING_SIGNAL_TIMEOUT`） | 断开并回到大厅 | 「加入会议超时，请重试」/「会议服务长时间没有响应，已离开会议，请重新加入」 | 可重试 |
| 会议服务回 `error` 事件（`MEETING_SERVER_ERROR`） | 该次操作不成立，回到操作前 | 「会议服务没有接受这次操作，请重试。」 | 可重试 |
| 会议号或邀请链接格式不正确（`MEETING_BAD_INPUT`） | 就地校验，不发请求 | 输入框下方提示「请输入正确的会议号（如 ABC-123-DEF）或邀请链接」 | 修正后提交 |
| 媒体通道未能建立（`MEETING_MEDIA_UNAVAILABLE`） | 仍留在会中，可离开、复制邀请链接 | 共享区显示「当前环境无法收发共享画面」 | 离开后重新加入 |
| 他人正在共享（`MEETING_SHARE_BUSY`） | 不发起采集 | 「{姓名} 正在共享，请等对方停止后再共享」 | 对方停止后可共享 |
| 当前环境不支持采集（`MEETING_SHARE_UNSUPPORTED`） | 按钮点击后说明原因 | 「当前环境不支持在应用内共享屏幕」；不提供浏览器入口 | 换到桌面应用后可用 |
| 用户在选择器取消（`NotAllowedError` / `AbortError`，非 macOS） | 静默收尾，不报错 | 按钮复原，轻提示「已取消共享。」 | 直接再点 |
| macOS 上采集被拒或取消（`MEETING_SHARE_CANCELLED_MAC`） | 同上 | 「已取消共享。如果没有出现选择窗口，请在「系统设置 → 隐私与安全性 → 屏幕录制」中允许小原 Work。」 | 授权后重试 |
| 采集、生产或消费画面失败（`MEETING_MEDIA_FAILED`） | 释放轨道与 producer，回到未共享 | 「共享画面没有成功，请重试。」 | 可重试 |
| 连接中断 | 自动重连并重新入会；共享结束 | 「连接中断，正在重连…」→「已重新连接。」；重连次数用尽时以「连接会议服务失败」离会 | 自动；离会后可手动重进 |
| 底座缺失或版本不匹配 | 装配门不装配，入口不出现 | 无 | 装好匹配底座后出现 |

## 9. 可观测性

| 事件 | 字段 | 去向 | 保留 |
|---|---|---|---|
| `meeting.session.served` | 无（只有事件名） | 宿主日志 | 按宿主日志策略 |
| `meeting.session.refused` | `code`（`MEETING_IAM_REQUIRED` / `MEETING_CONFIG_INCOMPLETE` / 准入类代码）；仅 `MEETING_INTERNAL_ERROR` 另带 `error`（原因） | 宿主日志 | 同上 |

日志不含显示名、工号、会议号、服务地址与媒体信息；渲染端不向控制台打印信令与媒体细节。

## 10. 测试矩阵

以下命令在 `packages/forge-plugin-meeting/` 下执行（带 `tests/` 前缀的在仓库根）：

| 层级 | 覆盖 | 命令 |
|---|---|---|
| 单元 | 配置校验（`serverUrl` 形态、未知键、合并优先级）；会议号生成与邀请链接解析 | `node --test test/config.test.mjs test/protocol.test.mjs` |
| 装配、准入与身份 | `apply()` 不返回业务对象、路由挂载与卸载、意图头、所有者 / 401 / 403 / 404 / 405 / 503、IAM 未登录与读取抛错时拒绝、显示名补取与会话变更、未配置时返回 `MEETING_CONFIG_INCOMPLETE`、日志不含员工字段 | `node --test test/host.test.mjs` |
| 信令与 SFU | 请求串行与超时、`room-full`、入会应答与服务端 `error`、`new-producer` 去重与 `producer-closed`、连接通知、消费与恢复、生产与停止、打开失败不留半开的传输 | `node --test test/signaling.test.mjs test/sfu.test.mjs` |
| 会议引擎 | 状态机（大厅、连接中、会中、重连中、离会）、单飞与重复提交、入会时已有共享者、共享忙碌、采集取消静默、仅 Electron 提供共享、断线重连后重新入会并重建媒体、身份复核失败自动离会 | `node --test test/engine.test.mjs` |
| 客户端 | 在构建产物上：左侧栏入口、对话输入区入口与小条的注册和渲染、大厅 / 会中 / 未登录 / 未配置渲染、输入法回车不提交、胶囊与小条的状态和点击行为、文案键齐全 | `node --test test/client.test.mjs` |
| 界面守卫 | 框架的 8 项：只引用在用的宿主令牌、零裸色值、双主题 WCAG 对比度、几何与投影、样式注入的释放、悬停与减少动效、原生对话框与输入法、界面文案无内部术语；每项带一次变异证明 | `node --test test/design-tokens.test.mjs` |
| 包形状 | 清单、补丁层、双语文案与详情页、图标、Client bundle 只依赖 `react` 且不含 `alert` / `innerHTML` / `window.open`、声明文件齐全、变更后用例确实失败 | `node --test test/package-shape.test.mjs` |
| 生成产物与类型 | `lib/client.js` 与第三方声明同源码一致，TypeScript 无类型错误 | 仓库根 `node --run check:meeting`（`check:static` 的一部分） |
| 真实会议服务 | 发起、按邀请链接加入、两个方向的共享与观看（真实编解码与 ICE）、共享互斥、停止、系统结束共享、离开与页面消失后的清理、非法会议号 | `services/forge-desktop/node_modules/.bin/electron packages/forge-plugin-meeting/scripts/probe-meeting-service.mjs <服务地址>` |
| 员工包/发布配置契约（`tests/`） | `plugin.meeting.serverUrl` 声明、列出插件时必填、schema 同步、图标逐字节一致、显示信息与详情页 | `node --test tests/build-employee-package.test.mjs tests/env-contract.test.mjs tests/brand-assets-closure.test.mjs tests/plugin-display-metadata.test.mjs` |
| 桌面壳（仓库根） | 屏幕采集放行规则与选择器，见[壳内认证与数据](../services/desktop-shell/02-iam-security-and-data.md)与[测试矩阵](../services/desktop-shell/06-testing-and-open-issues.md) | `node --test services/forge-desktop/test` |
| 实机 | 已部署会议服务上两端互看共享；三端桌面壳的选择器与系统授权 | 目标环境人工取证，见验证记录 |

## 11. 打包、升级与回退

- 包名 `@heluo/forge-plugin-meeting`、目录 `packages/forge-plugin-meeting`，角色为下游 consumer，`private: true`；`peerDependencies` 声明 `@heluo/forge-enterprise-bundle: workspace:*`（产物写成精确版本）与可选 `react`；运行依赖 `mediasoup-client` 与 `socket.io-client` 只进 Client bundle，不作为包的运行依赖交付。`files` 只含 `src`、`lib`、`cordis.patch.yml`、`locale`、`docs/DETAIL*.md`、`README.md`、`icon.svg`。
- 图标 `icon.svg` 与品牌资产 `docs/assets/branding/cyber-long/components/forge-meeting-symbol-on-light.svg` 逐字节一致，由 `tests/brand-assets-closure.test.mjs` 校验。
- `mediasoup-client` 直接依赖 `supports-color@10`，仓库其他依赖用的是 `@7`。pnpm 据此把打包工具链中 36 条依赖 `debug` 等包的快照从 `supports-color@7` 改记到 `@10` 下——这些包的版本没有变化，桌面打包脚本在 Node 24 下加载正常；`pnpm install --frozen-lockfile` 通过。
- `cordis.patch.yml` 在源码树恒为中性（子行 `config: {}`）。统一构建只复制 `package.json` 的 `files` 并以 `npm pack --ignore-scripts` 打包，插件 `scripts` 不在出包时执行。
- 扩展登记表（`services/forge-desktop/enterprise-config.mjs` 的 `DESKTOP_EXTENSIONS`）登记 `{ role: 'meeting', package: '@heluo/forge-plugin-meeting', zoneKey: true }`，并声明 `meeting` 命名空间的单键 `serverUrl`。`deploy/build.json` 把它列入 `build.desktopExtensions` 与 `build.disabledExtensions`（项目负责人 2026-12-29 决定），并在 `build.extensionZones` 限定为 `"dev"`（项目负责人 2026-12-30 决定）：仅在开发测试网随员工包安装，安装器装入归档依赖但不写入 `dsh.profile.bundles`，安装后默认禁用，由项目负责人在内网手动开启。出包前 `plugin.meeting.serverUrl` 必须已有取值——默认禁用不免除必填，文档缺它时统一构建在第一次构建之前以 `CONFIG_INVALID` 停止。
- 升级：替换安装包并重启 DSH；本插件无持久化数据，无迁移。
- 回退：停用或卸载插件；进行中的会议随插件卸载而断开。

## 12. 未决事项

| 问题 | 需要谁回答 | 影响 |
|---|---|---|
| 已部署会议服务的地址与网络可达范围（开发测试网 / 办公网） | 项目负责人 / 会议服务运维 | 决定 `plugin.meeting.serverUrl` 的取值与是否限定网络；未定前只能在开发 profile 联调 |
| 真实会议服务联调：两端互看共享、多人观看、房间满员、断线重连后的重新入会 | 目标环境验证人 | 离线用例以模拟信令与替身设备覆盖；实际 SFU 行为（编解码协商、ICE、码率）待实测 |
| 传输层中断而信令未断（如服务端媒体端口不通）时的表现，以及是否需要插件自行重建传输 | 目标环境验证人 | 当前不单独监听传输状态，画面停住时需离开后重新加入；是否加自愈取决于真实服务上的复现结果 |
| 会议服务端不校验身份 | 会议服务负责人 | 插件侧 IAM 门禁不构成服务端鉴权；如需服务端鉴权属服务端范围变更，不在本设计内 |
| Windows 与银河麒麟的桌面壳选择器与采集表现（含 Wayland 下能否取得来源）、macOS 15 以下的系统授权弹窗 | 目标终端验证人 | 影响这些平台上的共享可用性；观看与加入不受影响 |
