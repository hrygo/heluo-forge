# 小原 Work 系统右键菜单实现与验证记录

设计规格见 [小原 Work 系统文件管理器右键菜单详细设计](../plugins/forge-plugin-desktop-actions.md)（`CORP-DSH-DESIGN-037`），关联 [Issue #1058](https://github.com/hrygo/heluo-forge/issues/1058)。本页记录已执行的本地离线验证证据与尚未在目标终端验证的项。

## 固定代码基线

离线验证日期 2026-12-18，工作区基线 `origin/main`（`fca23153`）加本次变更；目标 DSH 基线为仓库 `.dsh-version` 锁定的 `0.3.0-rc.2`。

## 已执行离线证据

| 验证面 | 复跑命令 | 结果 | 说明 |
|---|---|---|---|
| 插件包离线单测 | `node --test packages/forge-plugin-desktop-actions/test/*.test.mjs` | 16/16 通过 | 路径工具与引用格式、文件/文件夹行为矩阵、工作区列表未就绪拒绝、三选一弹窗、去重排队、非法载荷、草稿受阻、浮层渲染与语言分隔符、客户端注册与回收、包形态/图标/显示信息守卫 |
| 桌面壳动作与菜单登记单测 | `node --test services/forge-desktop/test/context-action.test.mjs services/forge-desktop/test/desktop-integration.test.mjs` | 16/16 通过 | 参数解析、单次路径去重与拒绝、冷/热启动接收与投递、多文件窗口合并与 16 路径上限、超时日志、Windows 文件/文件夹/空白处注册表命令与异步登记/存在性核验/卸载、macOS workflow 内容（`public.data`、单引号转义、独立 UUID）与 `pbs` 刷新、麒麟/UOS 菜单文件与清理、未知桌面不写、失败不留标记 |
| 扩展登记与出包契约 | `node --test tests/env-contract.test.mjs tests/build-employee-package.test.mjs tests/brand-assets-closure.test.mjs tests/plugin-display-metadata.test.mjs` | 115/115 通过 | 登记表、员工包夹具、图标逐字节、插件显示信息与详情页 |
| 依赖与发布清单 | `node --test tests/forge-enterprise-dependencies.test.mjs tests/upload-draft-release.test.mjs` | 51/51 通过 | 下游包清单包含新扩展；可识别扩展 tarball 列表包含新扩展 |
| 桌面壳其余离线用例 | `node --test services/forge-desktop/test/*.test.mjs` | 605 通过、39 取消（与 `origin/main` 基线一致） | `shell-first-run.test.mjs` 等依赖未引用句柄的等待用例在本机 Node 下与基线同样取消，非本次引入；不在本次结论内宣称全量通过 |
| 静态检查 | `node --run check:static` | 通过 | 链接、文档（含 142 份受控文档）、仓库结构、技能、包引用、DSH 版本基线与 changelog 碎片校验通过；完整 `test:unit` 在本机另有与本次无关的环境类失败（safe-delete 沙箱限制、Node 版本不满足部分夹具），未作为本次验证依据 |

## 未验项（目标终端）

| 验收项 | 当前状态 | 解除判据 |
|---|---|---|
| Windows x64 文件资源管理器右键文件/文件夹/文件夹空白处、多选合并、冷/热启动与草稿写入 | 未验证 | 安装包在 Windows 目标机实测菜单出现、文件夹内空白处可用、多选文件合并为一次新对话并写入 `@相对/绝对路径` |
| macOS arm64 免签名 Quick Action 在访达中可用、文件夹不再出现重复菜单、首次使用提示与 `pbs` 刷新 | 未验证 | 目标机实测 `.workflow` 被系统服务菜单识别并触发动作、文件菜单不匹配文件夹；确认是否需要用户确认 |
| 统信 UOS（dde-file-manager）菜单项出现、触发与草稿写入 | 未验证 | 目标机实测 `oem-menuextensions` 菜单文件生效 |
| 银河麒麟（UKUI/Peony）菜单项出现、触发与草稿写入 | 未验证 | 目标机实测 `file-manager/actions` 菜单文件生效 |
| Linux ARM64 与 Linux x86_64 安装包升级/卸载时菜单项清理 | 未验证 | 目标机实测卸载或升级后的菜单残留与重写行为 |
| 真实 DSH 页面内 `window.__heluoDesktopAction` 投递与草稿初始化端到端 | 未验证（仅以假 Electron 与假宿主服务离线驱动） | 在真实桌面壳内加载该插件并点击系统菜单完成首次对话 |
| 管理员无需权限的登记在受限终端（受控注册表/受管目录）上的行为 | 未验证 | 受控终端实测登记失败时的日志与重试 |
