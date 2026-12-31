# 小原 Work 成品与桌面联调

## 制品、默认安装与首启

- 统一构建制品按[草稿与资产核对](../../heluo-forge-release-bundle/SKILL.md#核对草稿与资产)核验 tag、提交、回执与 SHA-256；其他获准制品记录构建来源、版本/提交、架构与摘要。
- **Linux DEB**：核对安装目录、包管理器完整性与普通用户首启；模拟 Discovery 走[Linux DEB 静态 hosts 验收](../../../../packages/forge-core-iam/docs/local-mock-testing.md#linux-deb-静态-hosts-验收)，另记 X11 或 Wayland。
- **macOS DMG**：按[安装与首启步骤](../../heluo-forge-release-bundle/SKILL.md#核对-macos-安装与首启)核对 Gatekeeper 与「应用程序」入口。
- **Windows**：按 [NSIS 安装](../../../../deploy/clients/README.md#windows-nsis-静默安装与升级参数) 实测留证。

## IAM 验收路径

- 源码或测试包联调复用仓库模拟服务（[凭据接入](../../../../packages/forge-core-iam/docs/credential-access.md) · [模拟验收](../../../../packages/forge-core-iam/docs/local-mock-testing.md)）；macOS 已安装包走 [mock-iam-testing](../../mock-iam-testing/SKILL.md)。
- 模拟已打包制品 Discovery 按[目标机模拟验收 SOP](../../../../packages/forge-core-iam/docs/local-mock-testing.md#目标机验证已打包交付包)配隔离网络、静态 `hosts` 与合成身份并清理留证。
- 真实企业 IAM 在目标网络以普通员工账号从「登录企业账号」发起，核对 `heluo-desktop` 会话就绪与重开保留。

## 关联桌面回归

| 场景 | 判据 |
| --- | --- |
| 同源链接 | `target="_blank"` 同源链接与 `window.open()` 走同一路径，保留查询参数与片段 |
| 文本和图片复制 | 从系统剪贴板读回原文，解码图片核对图案与像素尺寸 |
| 文本和截图粘贴 | 核对输入框文本与图片附件预览（X11 须保持剪贴板持有进程存活至读取完成） |
