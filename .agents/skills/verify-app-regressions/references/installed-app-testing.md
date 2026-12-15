# 小原 Work 成品与桌面联调

按制品来源和目标平台选择安装路径，用普通员工入口核对场景。

## 制品、默认安装与首启

- 统一构建制品按[草稿与资产核对](../../heluo-forge-release-bundle/SKILL.md#核对草稿与资产)核验 tag、提交、同次运行的员工 ZIP 回执和目标制品 SHA-256。其他获准测试制品记录实际构建来源、版本或提交、系统架构与摘要，注明证据缺项。
- Linux DEB 核对默认安装目录、包管理器完整性和普通用户首启。用模拟 Discovery 时走[Linux DEB 静态 hosts 验收](../../../../packages/forge-core-iam/docs/local-mock-testing.md#linux-deb-静态-hosts-验收)。首启写入失败时对照包内声明记录文件属主和权限，重开后复核。
- macOS DMG 按[安装与首启步骤](../../heluo-forge-release-bundle/SKILL.md#核对-macos-安装与首启)核对 Gatekeeper 和「应用程序」入口。Windows 按制品验证 [NSIS 安装](../../../../deploy/clients/README.md#windows-nsis-静默安装与升级参数)，留存实机结果。
- 涉及原生绑定时，验证目标架构上的随包宿主实际启动。记录影响行为的启动参数，Linux 另记 X11 或 Wayland。

## IAM 验收路径

- 源码或测试包联调复用仓库模拟服务，按真实的 Host 接口观察会话状态。 [凭据接入指南](../../../../packages/forge-core-iam/docs/credential-access.md) · [模拟验收指南](../../../../packages/forge-core-iam/docs/local-mock-testing.md)
- macOS 已安装包的本地模拟 IAM 接线、用户网关与首启阻断按 [mock-iam-testing](../../mock-iam-testing/SKILL.md) 执行。
- 模拟已打包制品的 Discovery 时，按[目标机模拟验收 SOP](../../../../packages/forge-core-iam/docs/local-mock-testing.md#目标机验证已打包交付包)设置隔离网络、静态 `hosts`、合成身份并完成匿名探测与清理。记录映射前后的脱敏解析结果，Linux 可用 `getent hosts` 取证。
- 真实企业 IAM 在目标网络用普通员工测试账号从工作台的「登录企业账号」发起，核对 `heluo-desktop` 会话就绪及重开后的状态。保留脱敏状态或错误码。

## 关联桌面回归

在目标平台用系统剪贴板和已安装应用验证下列交互。Linux DEB 的完整复跑步骤见[静态 hosts 验收](../../../../packages/forge-core-iam/docs/local-mock-testing.md#linux-deb-静态-hosts-验收)。

| 场景 | 补充判据 |
| --- | --- |
| 同源链接 | 带 `target="_blank"` 的同源链接与 `window.open()` 走同一路径；核对当前工作台呈现目标视图，且保留查询参数与片段。 |
| 文本和图片复制 | 从系统剪贴板读回菜单和对话文本并核对原文。解码图片核对合成图案和像素尺寸。 |
| 文本和截图粘贴 | 核对输入框中的文本和图片附件预览。在 X11 中让剪贴板持有进程存活至应用读取。 |
