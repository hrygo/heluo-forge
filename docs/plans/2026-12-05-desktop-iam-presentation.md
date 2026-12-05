# 小原办公壳内 IAM 登录呈现与窗口适配方案

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-PLAN-037 |
| 文档名称 | 小原办公壳内 IAM 登录呈现与窗口适配方案 |
| 版本 | V0.1.0 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 负责 | 项目负责人（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 确认人 | 项目负责人 |
| 确认日期 | 2026-12-05 |
| 确认事项 | 内嵌呈现为默认形态；壳统一外框与状态，凭据页归 IAM；窗口尺寸按显示器工作区计算 |
| 适用范围 | `services/forge-desktop` 的认证窗口与视口；`@heluo/forge-iam` 的呈现选择；相关设计与 ADR 的后续回写 |
| 最后更新 | 2026-12-05 |
| 门禁 | P0 用真实登录页快照定视口宽度；P1 的尺寸与缩放用例须能失败；企业实机验收不以模拟结果替代 |

> **实施顺序：** P0 定参 → P1 壳改造 → P2 文档与 ADR → P3 条件项 → P4 实机。每个阶段有独立出口，前一阶段未收口不进入下一阶段。

**目标：** 让企业 IAM 登录页在壳内以桌面浏览器等价布局呈现，窗口尺寸不再被父窗口锁死，并把登录呈现收敛为一层可替换的适配器。

**技术：** Electron 44.7.0、`WebContentsView`、`setZoomFactor`、`screen.getDisplayMatching`、`node:test`，不改 DSH 内核。

**编制依据：** 2026-12-05 核对 `origin/main` 提交 `38934576`；桌面壳 `services/forge-desktop/src/iam-login.mjs` 与 `services/forge-desktop/test/shell.test.mjs`；[Electron BrowserWindow](https://www.electronjs.org/docs/latest/api/browser-window)（macOS 下 modal 窗口呈现为 sheet）与 [Electron WebContents](https://www.electronjs.org/docs/latest/api/web-contents)（`setZoomFactor`、`enableDeviceEmulation`）；[RFC 8252 §8.12](https://www.rfc-editor.org/rfc/rfc8252.html#section-8.12)；[OWASP MASTG 认证与会话管理](https://github.com/OWASP/mastg/blob/master/Document/0x04e-Testing-Authentication-and-Session-Management.md)；[Google OAuth 原生应用](https://developers.google.com/identity/protocols/oauth2/native-app)（`disallowed_useragent`）。

## 1. 现状

认证窗口由主窗口拥有，尺寸取 `min(760, 主窗口宽) × min(700, 主窗口高)`，并设 `modal: true`（`iam-login.mjs:241-246`）。测试断言 `modal === true`（`shell.test.mjs:624`）。

由此产生三个问题：

1. **宽度被父窗口锁死。** macOS 的 modal 窗口是贴在父窗口上的 sheet，用户不能调整，宽度上限即父窗口宽。
2. **页面按桌面宽度设计。** 企业 IAM 登录页通常按 1200–1280 布局，760 下会触发响应式折叠或横向滚动。
3. **形态与协议耦合。** 窗口实现细节写在登录流程里，换形态要改主流程。

## 2. 四条不变量

任何阶段、任何形态都不得违反：

1. 授权码与换票只在 Host；壳不读 code、不存 token。
2. 认证页是外来页面：不注入脚本、不自绘表单、不代理改写、不读 `scrollHeight` 自动改窗口。
3. 步骤与校验由 IdP 决定；壳只决定窗口、进度、取消与终态。
4. 形态不可用时拒绝登录，不降级成无认证。

## 3. 方案

### 3.1 窗口：脱离 sheet，按显示器工作区定尺寸

`iam-login.mjs` 的窗口参数改为：

| 项 | 取值 |
|---|---|
| `parent` | 保留主窗口 |
| `modal` | `false` |
| `resizable` | `true` |
| 默认尺寸 | `min(1180, 工作区宽 - 80) × min(840, 工作区高 - 80)` |
| 最小尺寸 | `880 × 640` |
| 记忆 | 上次尺寸写入应用数据，下次复用作初值 |

工作区取 `electron.screen.getDisplayMatching(owner.getBounds()).workArea`。主窗口关闭或应用退出时取消在途尝试。

### 3.2 视口：固定 CSS 宽度，物理尺寸用缩放收回

认证视图维持独立 `WebContentsView`，工具栏仍是独立 `webContents`，不参与缩放。

```
VIEWPORT_W = 1280            // P0 实测后可改为 1200
factor     = clamp(availWidth / VIEWPORT_W, 0.7, 1)
contents.setZoomFactor(factor)
```

缩放须在创建后、`resize`、`did-finish-load`、`did-navigate` 各算一次。Chromium 的缩放按 origin 记录，MFA 步骤常换域名，跨 origin 后可能回落。

宽度够时不缩放：1180 宽的窗口配 1280 视口，factor 约 0.92；只有窄屏才退到 0.7 下限。

### 3.3 外框：补回信任锚

工具栏显示 `new URL(authorizationUrl).origin`，只留 origin，不含路径、查询串与 state；日志同样只记 origin（现有日志规则已按此过滤）。

### 3.4 呈现选择：部署级配置，不做按次切换

`@heluo/forge-iam` 按 `loginPresentation` 分叉，壳已能处理非 desktop 分支。部署级二选一：

| 形态 | 适用 | 说明 |
|---|---|---|
| `embedded`（默认） | 企业内网、封闭生态 | 壳内窗口，独立内存分区 |
| `browser` | 合规要求外部 UA | 系统浏览器 + 回环回调 |

不做按次切换：那需要 Host 新增 `presentation` 参数与「cancel 后重发」的原子语义，两条路径会抢同一个回环回调。列为 P3 条件项。

## 4. 参数与验收

| 场景 | 窗口 | 期望 |
|---|---|---|
| 1920×1080 | 1180×840 | zoom≈0.92，无横向滚动 |
| 1366×768 | 1180×688 | 页面内滚动，工具条常驻 |
| 主窗口 1024 宽 | 认证窗口仍 1180 | 非 sheet，可超出父窗口 |
| 重启 | 保留上次尺寸 | 不回到 760 |
| 日志与工具栏 | 只有 origin | 无路径、无查询串、无 state |

## 5. 测试

按仓库「判据必须会失败」的要求，把判定抽成纯函数并配变异：

| 目标 | 用例 |
|---|---|
| `authWindowBounds(workArea, saved)` | 小屏取工作区减边距；大屏封顶 1180×840；记忆值在合法区间内生效 |
| `authZoomFactor(width, viewport)` | 1180/1280 得 0.92；800/1280 触底 0.7；1280 及以上得 1 |
| `authIssuer(url)` | 只返回 origin；含路径、查询、片段时仍只留 origin |

装配层断言改为 `modal === false`、`resizable === true`、认证视图调用 `setZoomFactor`、工具栏文本不含查询串。测试替身补 `screen.getDisplayMatching`。

## 6. 阶段与出口

| 阶段 | 内容 | 出口 |
|---|---|---|
| P0 | 真实登录页快照在 1180、1280、1366 三个视口截图对比，定 `VIEWPORT_W` 与缩放下限 | 三张截图与结论入验证记录 |
| P1 | 窗口、缩放、issuer、尺寸记忆、生命周期 | 新增用例通过，`pnpm check` 绿 |
| P2 | 文档与 ADR 回写 | `pnpm check:docs` 绿 |
| P3 | 条件项：Host 按次 presentation | 仅在合规要求外部 UA 时启动 |
| P4 | 实机 | Windows、麒麟、扫码与推送类 MFA、企业 CA 证书链 |

## 7. 文档回写

| 文档 | 改动 |
|---|---|
| `docs/design/services/desktop-shell.md` | §壳内企业认证 增补窗口尺寸规则、视口与缩放、issuer 展示、非模态理由与能力边界 |
| `docs/design/plugins/forge-iam.md` | §4.5 增补 presentation 契约与部署级选择 |
| `docs/collaboration/iam-confirmation-letter.md` | CONF-IAM-02 口径改为「默认壳内呈现，可配置系统浏览器」 |
| `docs/architecture/platform-architecture.md` | 新增 ADR-35：桌面登录呈现形态，登记 RFC 8252 §8.12 的偏离与理由 |

ADR-35 需写明：本部署为内网、封闭生态、IdP 与客户端同属一方；偏离的外部依据、补偿控制（会话隔离、导航白名单、超时与取消、令牌不落壳）以及能力边界（壳具备读取认证页内容的能力，作为已接受项登记）。

## 8. 风险与回退

| 风险 | 处理 |
|---|---|
| 缩放后文字过小 | 缩放下限 0.7；低于下限时优先加宽窗口，不继续缩小 |
| 跨 origin 缩放回落 | 每次 `did-navigate` 重算 |
| 非模态后重复发起 | 沿用 `active` 单例；补主窗口关闭时取消 |
| Wayland 不能程序化 resize | 创建时定尺寸；resize 监听在该平台的表现列为未验证 |
| 真实登录页比 1280 更宽 | P0 实测后调整 `VIEWPORT_W`，不改窗口结构 |
| 回退 | 关掉缩放与尺寸记忆，窗口退回固定尺寸；形态可整体切到 `browser` |

## 9. 关联文档

- [桌面壳详细设计](../design/services/desktop-shell.md#壳内企业认证)
- [forge-iam 详细设计](../design/plugins/forge-iam.md)
- [IAM 统一登录与权限接入问询函](../collaboration/iam-confirmation-letter.md)
- [平台总体架构](../architecture/platform-architecture.md)