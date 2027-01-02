# 小原 Work 成品与桌面联调

## 1. 制品、默认安装与首启

- 统一构建制品先按[草稿与资产核对](../../heluo-forge-release-bundle/SKILL.md#核对草稿与资产)核验 tag、提交、回执与 SHA-256；其他获准制品记录构建来源、版本/提交、架构与摘要。
- **macOS DMG（Apple Silicon）**：核对文件名、大小、完整 SHA-256（`shasum -a 256 "$dmg"`）与回执；挂载后拖入「应用程序」、弹出映像再启动。单独记录 Gatekeeper 首开提示与放行结果，被终端策略拦截记 `BLOCKED` 并保持安全设置不变。在全新测试用户/隔离数据目录观察首启至打开工作区；遇「等待企业网络」记 `BLOCKED`，遇 `FIRST_RUN_FAILED` 保留现场与维护锁。版本实测状态见 [CORP-DSH-PLAN-026 §4.0](../../../../docs/plans/2026-11-19-desktop-bundle-packaging.md#40-统一构建与发布流水线贯穿-p1p4)。
- **Linux DEB**：核对安装目录、包管理器完整性与普通用户首启，用 `dpkg-deb --contents "$deb"` 核对 `secrets/` 与清单一致且回执密钥标记匹配员工 ZIP（DEB 密文归系统包管理，首启入库后保留原处）；模拟 Discovery 走[Linux DEB 静态 hosts 验收](../../../../packages/forge-core-iam/docs/local-mock-testing.md#linux-deb-静态-hosts-验收)，另记 X11 或 Wayland。
- **Windows**：按 [NSIS 安装](../../../../deploy/clients/README.md#windows-nsis-静默安装与升级参数) 实测留证；获准内嵌密钥制品须核对入库与源文件删除。

## 2. 覆盖换版与旧版清理

1. 完全退出旧 App 与 Host、停本轮保活任务并确认端口释放（只停确认属于本次验收的进程）。
2. 覆盖前确认底座及已装研发套件有可核验回滚归档；旧归档在 App 内时按[安装、首启与更新](../../../../docs/architecture/public-enterprise-bundle.md#43-安装首启与更新)确认保留路径，或先执行 `node scripts/init-enterprise-plugin.mjs --prepare-desktop-rollback --profile heluo-desktop --maintenance --json`（目标机用 `ELECTRON_RUN_AS_NODE=1 <app-bin> <安装器路径> ...`）确认返回 `desktop-rollback-prepared`。会移除唯一归档时停止覆盖。
3. 替换新制品、完成首启与所需凭据预置，核对账号/设置/数据及 IAM 与模型验收后再清理旧 App。遇 `ROLLBACK_UNAVAILABLE` 或回退未确认时保持目标 Host 停止并保留现场、回执、日志与维护锁。

## 3. IAM 登录与 AI 服务验收路径

- **macOS 已安装包本地模拟 IAM**：走 [macOS 本地模拟 IAM 验收](macos-mock-iam.md)（`run-installed-mock-iam.mjs` 与 `mock-iam-gateway.mjs` 完整流程与排障表）。
- **源码与目标机模拟验收**：源码或测试包联调复用仓库模拟服务（[凭据接入](../../../../packages/forge-core-iam/docs/credential-access.md) · [模拟验收](../../../../packages/forge-core-iam/docs/local-mock-testing.md)）；目标机模拟已打包制品 Discovery 按[目标机模拟验收 SOP](../../../../packages/forge-core-iam/docs/local-mock-testing.md#目标机验证已打包交付包)配隔离网络、静态 `hosts` 与合成身份并清理留证。
- **真实企业 IAM 与模型对话**：未随包携带的机密客户端密钥在首次登录前由管理员按[终端预置命令](../../heluo-forge-release-bundle/references/sop.md#2-终端管理员预置与轮换)预置；在目标网络以普通员工账号从「登录企业账号」发起，核对 `heluo-desktop` 会话就绪与重开保留，选中受准入模型并发测试消息确认带凭证回复成功（无 token `/v1/models` 401 仅证明网关可达）。分别记录工作台、IAM、模型目录与首条回复结论，mock 与企业实测分开留证。

## 4. 关联桌面回归

| 场景 | 判据 |
| --- | --- |
| 同源链接 | `target="_blank"` 同源链接与 `window.open()` 走同一路径，保留查询参数与片段 |
| 文本和图片复制 | 从系统剪贴板读回原文，解码图片核对图案与像素尺寸 |
| 文本和截图粘贴 | 核对输入框文本与图片附件预览（X11 须保持剪贴板持有进程存活至读取完成） |
