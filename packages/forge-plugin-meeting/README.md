# 小原会议（@heluo/forge-plugin-meeting）

状态：可用（离线用例通过；已部署会议服务上的联调与三端桌面壳采集待实机验证，见[实现与验证记录](../../docs/design/verification/forge-meeting.md)）。

把企业内网会议服务的客户端做进小原 Work：在左侧栏打开「小原会议」，发起会议或按会议号、邀请链接加入，查看参会人员，观看他人共享的屏幕，并在应用内共享自己的屏幕或窗口；对话输入区的「共享屏幕」可一次点击发起会议并开始共享，输入区上方的小条提供复制邀请、停止共享、离开与展开面板。会议服务端与信令协议不变，本插件只覆盖客户端。设计见[小原会议插件详细设计](../../docs/design/plugins/forge-meeting.md)。

## 使用

- **发起**：可填会议主题。会议号形如 `ABC-123-DEF`，发起人自动入会。
- **加入**：输入会议号，或粘贴邀请链接。链接只用来取会议号，会议总在配置的服务上。
- **会中**：显示主题、会议号与参会人员。「复制邀请链接」把 `http://<服务地址>/?roomId=<会议号>` 放入剪贴板；剪贴板不可用时显示链接供手动复制。
- **共享屏幕**：由桌面壳的选择器让用户选定一块屏幕或一个窗口，只传画面，不传声音。「停止共享」与系统的「停止共享」都会收尾。
- **离开**：直接离开，不弹二次确认。切回对话或其他面板不中断会议，返回时恢复画面。

## 身份与边界

- 每次发起、加入、共享前，Client 经本机端点 `GET /api/forge-meeting/session` 读取当前员工的显示名与服务地址。会中每 30 秒复核一次：账号退出、切换或无权即离会；本机宿主连续两次不可达也离会。
- 显示名取企业账号的姓名，缺失时取账号标识。不落盘任何会议状态。
- 会议服务端当前不校验身份，显示名由客户端自报。插件的门禁只保证入口在已确认的员工会话下工作，不构成服务端鉴权。
- 共享只在桌面壳内提供，即页面运行于 Electron 时。在普通浏览器打开 DSH 时，按钮说明「当前环境不支持在应用内共享屏幕」，不提供浏览器入口。
- 不做摄像头、麦克风、聊天、录制与主持人控制。

## 配置

| 配置 | 说明 |
|---|---|
| `serverUrl` | 会议服务根地址：`http://` 或 `https://`，可带端口，不带路径、查询串、片段与凭据，如 `http://meeting.corp.example:3000`。员工包由底座公布的 `meeting` 命名空间提供，即发布配置的 `plugin.meeting.serverUrl`；开发 Profile 写在 `heluo-meeting` 行里。未配置时面板提示联系管理员；形态不符时插件不装配 |

```yaml
- id: heluo-meeting
  config:
    serverUrl: http://meeting.corp.example:3000
```

本插件不需要密钥。它列入 `deploy/build.json` 并默认禁用：随员工包交付、安装依赖但不启用，由管理员在内网手动开启；出包前必须给出 `plugin.meeting.serverUrl`。

## 开发

- `src/*.mjs` 是 Host 半，`src/client/*.ts` 是 Client 半。Client 写在仓库的界面框架 `@heluo/forge-ui` 上，经 `scripts/build.mjs`（调用框架的打包预设）打成 `lib/client.js`，内含界面框架、`mediasoup-client 3.18.3` 与 `socket.io-client 4.8.1`，许可见 `lib/THIRD-PARTY-NOTICES.txt`；产物随源码入库。构建只去掉空白与注释，不改写语句与函数名。
- 改 Client 源码后运行 `pnpm build`。仓库根的 `pnpm check:static` 以 `check:meeting` 核对产物与源码一致并做类型检查。
- 界面：面板立在 `PluginPageShell` 上，样式只用框架的 `--fui-*` 语义令牌与本包的 `.fmeet-*` 类名；对话输入区的胶囊与小条渲染在外壳之外，根元素自带 `.fui-scope`。
- `pnpm test` 运行包内用例，`pnpm typecheck` 做类型检查。界面用例跑在 `lib/client.js` 上，改 Client 源码后先 `pnpm build`；`test/design-tokens.test.mjs` 跑框架的 8 项界面守卫。
- 对真实会议服务复跑引擎：在仓库根运行 `services/forge-desktop/node_modules/.bin/electron packages/forge-plugin-meeting/scripts/probe-meeting-service.mjs <服务地址>`。它用锁定的 Electron 起两个页面，各跑插件自己的引擎，完成发起、加入、两个方向的共享与观看、停止、离开，退出码 0 表示全部成立；需要服务端通告的媒体地址是页面能连到的地址。

## 已知限制

- 内置的 `debug` 库在加载时读取 `localStorage` 的 `debug` 键，决定是否输出调试日志。插件不写任何存储。
- 断线后由 Socket.IO 自动重连，最多 20 次。重连成功后以新的 socket id 重新入会并重建媒体通道；重连期间共享结束，需要重新共享。
- 插件不单独监听 WebRTC 传输的状态。媒体不通而信令可通时（例如服务端的媒体端口被拦），画面停住且没有提示，需要离开后重新加入。
- macOS 15 及以上由系统选择器让用户选来源，其余平台由桌面壳自绘的选择器完成；两者都不离开应用。
- 会议服务的信令应答不带请求标识，信令请求逐个串行。
