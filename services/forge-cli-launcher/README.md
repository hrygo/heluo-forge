# Heluo Forge CLI 启动器

状态：可用（本地实现与离线验证，成品验收按平台记录）

`heluo-forge` 选择 Web 或桌面安装，校验目标和凭据绑定，再用目标的 Node 执行 IAM 读取入口。身份、令牌和 Host 桥接由 IAM 插件处理。

```sh
heluo-forge auth whoami --json
heluo-forge --session desktop auth whoami --json
```

统一员工包与小原办公桌面版分发同一协议的四个目标制品。员工包构建使用 Go 1.27.4；启动器只依赖 Go 标准库。运行阶段只需要所选安装的 Node 和 IAM 插件。

在本目录运行 `go test ./...`。产品命令、登记生命周期和验收判据见[分发方案](../../docs/plans/2026-12-04-iam-cli-distribution.md)，业务接入见[凭据指南](../../packages/forge-iam/docs/credential-access.md)。
