# Heluo Forge CLI 启动器

状态：可用（本地 Go 实现与离线单测已覆盖；跨平台成品安装、PATH 与升级验收按平台记录）。

> 面向终端脚本与集成工具的轻量 Go 启动器（`@heluo/forge-cli-launcher`），负责解析已校验的桌面版或 Web 版 Heluo Forge 安装目标，并使用目标环境的 Node 执行 IAM CLI 入口。

## 核心能力与概览

| 项 | 内容 |
|---|---|
| 包名 / 语言 | `@heluo/forge-cli-launcher` · Go（`go.mod` 基线 `1.27.0`，统一发版 CI 使用 Go `1.27.4`；零第三方依赖，仅用 Go 标准库） |
| 核心职责 | 按登记与凭据绑定校验结果选定目标会话（桌面版 / Web 版），并以所选目标的 Node 拉起 `@heluo/forge-iam` CLI |
| 不负责 | 不直接处理 OIDC 登录、令牌刷新、凭据解密或 Host 桥接通信（均由所选安装的 `@heluo/forge-iam` 插件处理） |
| 关联文档 | [分发与会话选择方案](../../docs/plans/2026-12-04-iam-cli-distribution.md) · [凭据接入指南](../../packages/forge-iam/docs/credential-access.md) · [IAM 验证记录](../../docs/design/verification/forge-iam.md) |

## 目录结构

| 文件 | 职责 |
|---|---|
| `main.go` | CLI 参数解析、环境变量读取、子进程拉起与退出码映射 |
| `target.go` | 安装登记（`schema: 2`）与绑定激活文件（`.heluo-iam-cli-binding.json`）的解析及完整性校验 |
| `store_identity_unix.go` / `store_identity_windows.go` | Unix / Windows 平台特定的存储与目录标识校验 |
| `main_test.go` / `windows_integration_test.go` | 会话选择、参数校验、登记验证与 Windows 集成离线测试 |
| `go.mod` / `package.json` | Go 模块定义与仓库工作区清单（`test` 入口封装 `go test ./...`） |

## 命令与环境变量

### 常用命令

```sh
heluo-forge [--session web|desktop] auth whoami [--json]
heluo-forge [--session web|desktop] auth token [--json]
heluo-forge client-secret set --issuer URL --client-id ID --method METHOD --ref REF
heluo-forge client-secret replace --issuer URL --client-id ID --method METHOD --ref REF \
                                  --old-issuer URL --old-client-id ID --old-method METHOD
heluo-forge --help
heluo-forge --version
```

- `client-secret set|replace` 从标准输入读取原始 UTF-8 字节。
- **会话选择规则**：显式 `--session` 优先；省略时 `HELUO_FORGE_SESSION=web|desktop` 固定宿主形态（插件拉起 `dop`/`gh` 时注入），未设置时若 `HELUO_IAM_DESKTOP=1` 固定选桌面版；否则自动优先选择通过安装与凭据绑定校验的桌面版，不满足时再检查 Web 版。**一旦选定会话，绝不因未登录、环境冲突、调用失败或在途证据变化切换到另一端。**

### 环境变量与退出码

| 项 | 说明 |
|---|---|
| `HELUO_IAM_DESKTOP` | 设为 `1` 时在未传 `--session` 且未设置 `HELUO_FORGE_SESSION` 的情况下固定选择桌面版 |
| `HELUO_FORGE_SESSION` | `web`/`desktop`，在未传 `--session` 时固定宿主形态；插件拉起 `dop`/`gh` 时注入；非法值退出 64 且不回落 |
| `HELUO_FORGE_STORE_DIRECTORY` | 指定凭据存储目录（透传校验） |
| `HELUO_FORGE_KEYCHAIN_SERVICE` / `HELUO_FORGE_KEYCHAIN_ACCOUNT_PREFIX` | 凭据服务名与账号前缀配置 |
| `HELUO_FORGE_CLI_MANAGEMENT` | 受管维护模式开关（配合内部维护参数使用） |
| 退出码 | `0` 成功；`4` 目标安装或绑定不可用；`64` 用法错误；`65` 受管维护参数错误；其余透传子进程退出码 |

## 验证与构建

```sh
# 在本目录运行 Go 测试（或通过 pnpm --filter @heluo/forge-cli-launcher test）
cd services/forge-cli-launcher && go test ./...
```

- 统一员工包与小原办公桌面版分发同一协议的四个目标平台制品；运行阶段仅依赖所选目标安装自带的 Node 与 IAM 插件。

## 边界与未验范围

- 启动器仅做目标选择、登记/哈希核验与子进程转发，不提供进程间隔离。
- 各目标操作系统上的安装、PATH 登记、升级覆盖与卸载清理以[IAM 验证记录](../../docs/design/verification/forge-iam.md)的平台实测为准。
