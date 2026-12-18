# @heluo/forge-plugin-desktop-actions

状态：可用（本地离线单测通过；四端目标机实机安装与右键菜单联调待验收，见[实现与验证记录](../../docs/design/verification/forge-plugin-desktop-actions.md)）

> 关联设计：[桌面壳详细设计](../../docs/design/services/desktop-shell.md) · 关联规范：[DSH 插件高阶规范](../../docs/engineering/dsh-plugin-conventions.md) · 关联问题：[Issue #1058](https://github.com/hrygo/heluo-forge/issues/1058)

`@heluo/forge-plugin-desktop-actions` 是「小原 Work」系统文件管理器右键菜单的客户端插件：它接收桌面壳转来的动作（`--heluo-action file|folder <path...>`），在工作区页面内完成路径解析、工作区匹配、冲突弹窗与草稿写入，只写草稿、绝不自动发送。

## 运行边界

- **只做浏览器侧动作**：Host 入口 `src/index.mjs` 仅作为补丁层的装配目标，不注册路由、不持有存储、不访问网络、不读取企业配置或凭据。
- **工作区判定依赖页面宿主服务**：经 `conversation`、`sessions`、`workspaces`、`uiWorkspace` 四个宿主服务读取工作区列表、会话绑定与输入框，不维护另一份工作区表。
- **路径安全**：只接受绝对路径且不含控制字符与双引号；写入草稿的引用统一由 `formatFileMention` 生成，含空白路径使用 `@"..."` 形式。
- **草稿即止**：草稿经宿主 `requestDraftInitialization(binding, { prompt, whenDraftExists: 'replace' })` 写入新会话输入框并聚焦；代码中没有任何发送调用。
- **桌面壳投递**：桌面壳在 `workspacePageLoaded` 后调用 `window.__heluoDesktopAction({ id, action, paths })`，仅当动作被本插件接受队列后返回 `true`；插件未就绪或工作区列表 `phase` 尚未到 `ready` 时返回 `false`，由壳按有界重试投递。

## 目录结构

- `client.js`：单 bundle 浏览器客户端插件（路径工具、UI store、动作控制器、弹窗与提示浮层、Cordis 客户端注册）。
- `src/index.mjs`：Host 装配入口，无 Host 业务。
- `locale/zh.json`、`locale/en.json`：插件显示信息（`meta.title` / `description` / `detail`）。
- `docs/DETAIL.zh.md`、`docs/DETAIL.md`：面向员工的插件详情页。
- `test/`：客户端行为矩阵、包形态与显示信息守卫。
- 系统菜单登记（Windows 注册表、macOS Quick Action、麒麟与 UOS 菜单文件）由桌面壳 `services/forge-desktop/src/desktop-integration.mjs` 负责，不在本包内。

## 验证与未验项

- 本地可运行 `node --test packages/forge-plugin-desktop-actions/test/*.test.mjs`（离线单测，使用假宿主服务与假 Electron 环境）。
- 真实桌面壳与 DSH 页面内的右键菜单端到端联调、以及 Windows x64、macOS arm64、Linux ARM64（统信 UOS 与银河麒麟）、Linux x86_64 四端目标机的菜单登记、启动与首次对话验收仍待实机验证。
