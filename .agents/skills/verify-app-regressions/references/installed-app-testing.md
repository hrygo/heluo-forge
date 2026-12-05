# 小原办公成品与桌面联调

本文件只记录补充判据；执行步骤以引用的规范 SOP 为准，不在此复述。

## 制品、默认安装与首启

- 从同一次统一构建取件：先按[草稿与资产核对](../../heluo-forge-release-bundle/SKILL.md#核对草稿与资产)核对 tag、来源提交、运行、员工 ZIP 回执和目标桌面制品的 SHA-256，再取与该运行、目标架构对应的已验证制品。
- 安装、默认目录、`dpkg -V` 完整性和普通员工入口首启按[Linux DEB 静态 hosts 验收](../../../../packages/forge-iam/docs/local-mock-testing.md#linux-deb-静态-hosts-验收)执行。
- 首启写入失败时，用 `stat` 记录相关交付文件的属主与权限，与包内声明的值对照；退出重开后再核对一次。
- 涉及原生绑定时，验证目标架构上的随包宿主实际启动。记录图形环境（X11 或 Wayland）以及影响运行行为的启动参数。

## IAM 验收路径

- 源码或测试包联调复用仓库模拟服务，按真实的 Host 接口观察会话状态。 [凭据接入指南](../../../../packages/forge-iam/docs/credential-access.md) · [模拟验收指南](../../../../packages/forge-iam/docs/local-mock-testing.md)
- 模拟正式包的 Discovery：隔离网络、静态 `hosts` 映射、匿名探测与清理按[目标机模拟验收 SOP](../../../../packages/forge-iam/docs/local-mock-testing.md#目标机验证已打包交付包)执行。在此之上保留 `getent hosts` 映射前后的脱敏结果，作为解析证据；交互使用独立模拟配置与合成身份。
- 真实企业 IAM 在目标网络用普通员工测试账号从工作台的「登录企业账号」发起，核对 `heluo-desktop` 会话就绪及重开后的状态。保留脱敏状态或错误码。

## 关联桌面回归

三个基线场景的执行步骤见[Linux DEB 静态 hosts 验收](../../../../packages/forge-iam/docs/local-mock-testing.md#linux-deb-静态-hosts-验收)的桌面交互步骤；本节只列补充判据。

| 场景 | 补充判据 |
| --- | --- |
| 同源链接 | 带 `target="_blank"` 的同源链接与 `window.open()` 走同一路径；核对当前工作台呈现目标视图，且保留查询参数与片段。 |
| 文本和图片复制 | 图片不只判断非空：解码核对合成图案与像素尺寸。 |
| 文本和截图粘贴 | 在 X11 中让剪贴板持有进程存活至应用读取，否则会把粘贴失败误判为回归。 |