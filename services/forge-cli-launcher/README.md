# Heluo Forge CLI 启动器

状态：可用（本地 Go 实现与离线单测已覆盖；跨平台成品安装、PATH 与升级验收按平台记录）。只解析桌面会话的改动已通过本地 Go 单测，成品替换与回退场景待实机验收。

> 面向终端脚本与集成工具的轻量 Go 启动器（`@heluo/forge-cli-launcher`），负责解析已校验的桌面应用命令行登记，并使用目标环境的 Node 执行 IAM CLI 入口。

## 核心能力与概览

| 项 | 内容 |
|---|---|
| 包名 / 语言 | `@heluo/forge-cli-launcher` · Go（`go.mod` 基线 `1.27.0`，统一发版 CI 使用 Go `1.27.4`；零第三方依赖，仅用 Go 标准库） |
| 核心职责 | 校验桌面应用的命令行登记与凭据绑定，并以登记的 Node 拉起 `@heluo/forge-core-iam` CLI |
| 不负责 | 不直接处理 OIDC 登录、令牌刷新、凭据解密或 Host 桥接通信（均由桌面安装的 `@heluo/forge-core-iam` 插件处理） |
| 关联文档 | [分发方案](../../docs/plans/2026-12-04-iam-cli-distribution.md) · [凭据接入指南](../../packages/forge-core-iam/docs/credential-access.md) · [IAM 验证记录](../../docs/design/verification/forge-iam.md) |

## 目录结构

| 文件 | 职责 |
|---|---|
| `main.go` | CLI 参数解析、环境变量读取、子进程拉起与退出码映射 |
| `target.go` | 安装登记（`schema: 2`）与绑定激活文件（`.heluo-iam-cli-binding.json`）的解析及完整性校验 |
| `store_identity_unix.go` / `store_identity_windows.go` | Unix / Windows 平台特定的存储与目录标识校验 |
| `main_test.go` / `windows_integration_test.go` | 参数校验、登记验证与 Windows 集成离线测试 |
| `go.mod` / `package.json` | Go 模块定义与仓库工作区清单（`test` 入口封装 `go test ./...`） |

## 命令与环境变量

### 常用命令

```sh
heluo-forge auth whoami [--json]
heluo-forge auth token [--json]
heluo-forge client-secret set --issuer URL --client-id ID --method METHOD --ref REF
heluo-forge client-secret replace --issuer URL --client-id ID --method METHOD --ref REF \
                                  --old-issuer URL --old-client-id ID --old-method METHOD
heluo-forge --help
heluo-forge --version [--json]
```

- `heluo-forge --version` 输出启动器代际、应用构建版本（由发布构建通过 `-ldflags "-X main.buildVersion=..."` 注入）及支持的登记 schema 范围（例如 `heluo-forge cli/2 (0.3.2, schema=1..2)`）；附加 `--json` 时输出包含 `launcherGeneration`、`minSchema`、`maxSchema`、`appVersion` 与 `version` 的结构化 JSON。
- `client-secret set|replace` 从标准输入读取原始 UTF-8 字节。
- **会话范围**：启动器只解析桌面会话的登记（`desktop.json`，对应 `heluo-desktop` profile）。本机 Web 版已退役，`--session` 在任何位置出现都按用法错误拒绝（退出码 `64`），继承的 `HELUO_IAM_DESKTOP` 不参与选择。登记不可用、绑定失效或在途证据变化时直接报告对应错误码，没有可回退的另一端。
- **与旧入口、旧启动器的衔接**：子进程固定收到 `HELUO_IAM_DESKTOP=1`。回退到旧版应用时，已登记的启动器可能比它启动的入口新，旧入口靠这个变量选择桌面会话。若登记 schema 高于当前启动器上限，启动器报告 `IAM_CLI_LAUNCHER_OUTDATED`；若登记 schema 低于下限，报告 `IAM_CLI_TARGET_OUTDATED`；若子进程返回用法退出码 `64`（启动器与内置入口协议不匹配），报告 `IAM_CLI_PROTOCOL_MISMATCH`，均明确引导通过小原 Work 托盘「修复命令行工具」更新，而不误报 `DSH_HOME` 不一致。仅当登记记录与 `DSH_HOME` / profile 路径本身不一致时才报告 `IAM_CLI_TARGET_INCOMPATIBLE`。

### 环境变量与退出码

| 项 | 说明 |
|---|---|
| `HELUO_IAM_DESKTOP` | 不用于选择会话；继承值被丢弃，子进程固定收到 `1` |
| `HELUO_FORGE_STORE_DIRECTORY` | 指定凭据存储目录（透传校验） |
| `HELUO_FORGE_KEYCHAIN_SERVICE` / `HELUO_FORGE_KEYCHAIN_ACCOUNT_PREFIX` | 凭据服务名与账号前缀配置 |
| `HELUO_FORGE_CLI_MANAGEMENT` | 受管维护模式开关（配合内部维护参数使用） |
| 退出码 | `0` 成功；`4` 登记、安装或绑定不可用；`64` 用法错误；`65` 受管维护参数错误；其余透传子进程退出码 |

## 验证与构建

```sh
# 在本目录运行 Go 测试（或通过 pnpm --filter @heluo/forge-cli-launcher test）
cd services/forge-cli-launcher && go test ./...
```

- 统一员工包与小原 Work 桌面版分发同一协议的四个目标平台制品；运行阶段仅依赖桌面安装自带的 Node 与 IAM 插件。

## 边界与未验范围

- 启动器仅做登记解析、哈希核验与子进程转发，不提供进程间隔离。
- 各目标操作系统上的安装、PATH 登记、升级覆盖与卸载清理以[IAM 验证记录](../../docs/design/verification/forge-iam.md)的平台实测为准。
