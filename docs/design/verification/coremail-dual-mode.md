# Coremail 双形态（「一壳两用」）离线验证记录与三网实机验收清单

## 文档信息

| 项 | 内容 |
| --- | --- |
| 文档名称 | Coremail 双形态（「一壳两用」）离线验证记录与三网实机验收清单 |
| 版本 | V1.0.0 |
| 文档状态 | 进行中（离线门禁已通过，待三网实机取证） |
| 密级 | — |
| 编制 | Agent（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-13 |
| 关联设计 | [主设计](../coremail-dual-mode-architecture.md) · [子方案 5](../coremail-dual-mode/05-coexistence-lifecycle-and-cross-network.md) · [子方案 6](../coremail-dual-mode/06-packaging-ci-and-verification-matrix.md) · [子方案 9](../coremail-dual-mode/09-implementation-roadmap.md) |

---

## 1. 离线自动化验证记录（2026-12-13 本地实跑）

> 说明：因 GitHub CI 额度受限，Wave 0–Wave 2 全套离线单元测试、打包门禁测试及文档完整性校验均在本机完成实跑验证。

| 类别 | 验证命令 | 实跑结果 | 覆盖范围 |
| --- | --- | --- | --- |
| **底座与 IAM 共享包** | `node --test packages/iam-core/test/*.test.mjs` | 通过（9/9） | 零 DSH/Cordis/Keychain 硬依赖、OIDC 回调与令牌刷新状态机 |
| **融合态 Agent 直连与主控桥** | `node --test scripts/lib/coremail-host/test/*.test.mjs` | 通过（6/6） | `T-17..T-20`、零自动发送静态扫描 + 运行时 Spy、Bidi 净化、边沿去重 `sync` |
| **桌面独立态与三网规则** | `node --test services/forge-desktop/test/coremail-standalone.test.mjs services/forge-desktop/test/shell-coremail.test.mjs` | 通过（35/35） | `T-01..T-03`、`T-07`、`T-09..T-11`、`T-16` 独立态、`dev` 网跳过邮件、`public` 纯 Coremail 登录与 `coremail-main.mjs` |
| **打包正则门禁与清单** | `node --test services/forge-desktop/test/packaging-gates.test.mjs` | 通过 | 独立包零 DSH / 零 Cordis / 零 `iam-core`、`extraMetadata.main: src/coremail-main.mjs`、双包零 Playwright Chromium |
| **桌面壳全量离线单测** | `node --test services/forge-desktop/test/*.test.mjs` | 588/590 通过（仅 2 项 `coremail-runtime.test.mjs` 因本机 PATH 为 Node v26 触发 `NODE_24_LTS_REQUIRED`，需在宿主机 Node 24 LTS 下复跑） | `auth-broker`、`coremail-login`、`navigation`、`power-monitor`、首启与更新回退全链路 |
| **上游 Coremail 套件回归** | 上游仓 `dsh-mail` 插件、认证握手、共生挂载与 WebUI 测试 | 全部通过 | `RuntimeStdinHandshake`、`AuthBroker` 客户端、AES-256-GCM 会话落盘、原生 DSH 发现并复用独立端、CLI 复用桌面壳 `AuthBroker` |
| **文档门禁** | `node scripts/check-docs.mjs` | 通过（0 错误） | 全仓本地链接、标题锚点、表格与受控文档检查 |

---

## 2. 三网实机验收待取证清单

按 [子方案 6 §3](../coremail-dual-mode/06-packaging-ci-and-verification-matrix.md#3-三网实机验收与证据归档清单)，需在真实终端完成以下三类环境取证并补录证据摘要：

| 验收环境 | 必验项 | 状态 | 备注 |
| --- | --- | --- | --- |
| **宿主机 Node 24 LTS 复跑** | 复跑 `node --test services/forge-desktop/test/coremail-runtime.test.mjs` 与真实 UDS / loopback `ControlServer` + `AuthBroker` 联调 | 待执行 | 验证 590/590 全绿及跨进程实连 |
| **内网（`dev`）实机** | 小原 Work 探测 `zone === 'dev'` 后不激活邮件模块，无弹窗、无后台拉起 | 待取证 | 核对 `.heluo-network-zone.json` |
| **办公网（`office`）实机** | 小原 Work 融合态首登/2FA、静默续期、三类下载、IAM 撤权熔断、休眠唤醒自愈；同机共存 `focus` / `release-coremail` 不杀 DSH | 待取证 | 记录实测截图与脱敏诊断日志 |
| **干净公网机（`public`）实机** | 零 DSH / 零 Node / 零 Playwright 终端安装独立包（核验体积 ~160–190 MB）；纯 Coremail 登录直入工作台；原生 DSH mail 插件工作台与 CLI/Skill 通过 `instance-lock.json` + `/control/attach-info` 直接复用独立端 | 待取证 | 覆盖 macOS arm64 / Windows x64 / Linux |
