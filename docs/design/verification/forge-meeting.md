# 小原会议实现与验证记录

设计规格见[小原会议插件详细设计](../plugins/forge-meeting.md)（`CORP-DSH-DESIGN-041`），关联 [issue #1327](https://github.com/hrygo/heluo-forge/issues/1327)。本页记录已执行的本地离线验证证据与尚未在目标环境验证的项。会议服务端与信令协议不在本仓库范围内，联调结论只以真实服务上的实测为准。

## 固定代码基线

离线验证日期 2026-12-25，工作区基线 `origin/main`（`b100debb`）加本次变更；目标 DSH 基线为仓库 `.dsh-version` 锁定的 `0.3.0-rc.2`，桌面壳为仓库锁定的 Electron `44.11.5`。

## Electron 屏幕采集探针（实现前取证）

目的：在写桌面壳代码之前，确定 `getDisplayMedia` 在锁定版 Electron 上触发哪个权限字符串、权限检查处理器是否参与、系统选择器是否接管。方式：用仓库安装的 Electron `44.11.5`（Chromium `152.0.7977.169`，macOS `24.6.0`，本机已授予屏幕录制）起临时隐藏窗口，加载本地页面并分别注册权限处理器与采集请求处理器，记录每次请求的字段与 `getDisplayMedia` 的结果。探针脚本为仓库外的临时文件，未入库；入库的复跑入口见下文「桌面壳屏幕采集」。

| 场景 | 观测到的事实 |
|---|---|
| `getDisplayMedia({ video, audio: false })` | 权限请求处理收到 `permission: 'media'`，`details.mediaTypes: []`、`isMainFrame: true`、`requestingUrl` 与 `securityOrigin` 等于页面地址 |
| `getUserMedia({ video: true })` / `{ audio: true, video: true }`（以 `use-fake-device-for-media-stream` 启动） | 同样是 `permission: 'media'`，但 `details.mediaTypes` 为 `['video']` / `['audio', 'video']`——空数组是屏幕采集独有的标记 |
| 未注册采集请求处理器 | 权限请求被拒时 `NotAllowedError: Permission denied`；权限请求放行时 `NotSupportedError: Not supported` |
| 采集请求处理器回调 `callback(null)` | `AbortError: Invalid capture constraints` |
| 处理器收到的请求字段 | `frame` 非空且可判主框架；`securityOrigin`；`videoRequested: true`、`audioRequested: false`（请求音频时仅 `audioRequested` 变为 `true`，`mediaTypes` 仍为空） |
| 无用户手势调用（等待 9 秒让瞬时激活过期后调用） | 处理器收到 `userGesture: false`，Chromium 不自行拒绝——手势必须由壳判定 |
| 同源子框架调用 | 权限请求 `isMainFrame: false`、`requestingUrl` 为子框架地址；处理器 `frame` 非主框架 |
| 权限检查处理器 | 收到 `permission: 'media'`，`details` 只有 `embeddingOrigin`、`isMainFrame`、`requestingUrl`，**没有** `mediaTypes`，无法区分屏幕采集与摄像头；检查返回 `false` 不影响 `getDisplayMedia` |
| macOS 15 上注册 `useSystemPicker: true` | 采集请求处理器不被调用，`getDisplayMedia` 的 Promise 持续待决（系统选择器接管）；权限请求处理器仍先收到 `media` + 空 `mediaTypes` |

结论（决定壳的实现）：放行只发生在权限**请求**处理器，条件是 `permission === 'media'` 且 `mediaTypes` 为空数组并来自可信主框架；权限**检查**处理器保持一律拒绝（摄像头与麦克风经它无法区分）；用户手势、来源与并发由壳的采集请求处理器自行判定；macOS 15 及以上用系统选择器，其余平台用壳自绘选择器。

## 已执行离线证据

实现与用例落地后在本节登记，按验证面列出复跑命令、结果与说明。

## 未验项（目标环境）

| 验收项 | 当前状态 | 解除判据 |
|---|---|---|
| 已部署会议服务上发起、加入、观看与两端互看共享 | 未验证 | 在真实服务地址上完成一次发起方与加入方的共享互看，记录服务版本与网络 |
| 房间满员、断线重连后重新入会、多人观看 | 未验证 | 在真实服务上复现并核对界面状态 |
| 员工包登录后在「小原会议」完成一次会议 | 未验证 | 员工包或桌面测试包内实测，记录包版本 |
| macOS 15 及以上系统选择器在成品安装包内的采集 | 未验证 | 安装包实测：选择器出现、选定后共享、取消后按钮复原 |
| macOS 15 以下的系统授权弹窗与壳自绘选择器 | 未验证 | 目标机实测授权引导与选择器 |
| Windows x64 与银河麒麟的壳自绘选择器与采集（含 Wayland） | 未验证 | 目标机实测选择器出现、来源列表非空、选定后共享 |
| 未登录、服务地址未配置、服务不可达、满员、他人共享中、采集取消各提示 | 未验证（离线用例覆盖状态与文案） | 目标环境逐项复现并核对提示与可操作性 |
