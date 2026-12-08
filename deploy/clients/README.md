# 双端客户端分发

状态：开发中（已有四端统一构建 CI 草稿包、下载站示例配置与独立 App 集成指南；目标终端安装、签名与真实企业网络验收待完成）。

> 汇总 Windows、macOS 与银河麒麟客户端分发形态、内网下载站部署方案及 IAM 终端安装准入要求。

## 目录内容

| 文件 | 用途 | 状态 |
|---|---|---|
| [download-site.nginx.conf](download-site.nginx.conf) | 内网下载站 nginx 静态服务示例配置（监听 443，默认 `deny all;`） | 代拟；已过 nginx 1.28.0 本机 `nginx -t` 与实测，目标内网待验 |
| [enterprise-plugin-quickstart.md](enterprise-plugin-quickstart.md) | 独立 DSH 宿主 App 集成 Forge 企业插件 TGZ 的接入指南 | 供第三方自有宿主 App 团队接入参考 |

## 客户端分发矩阵

| 平台 | 形态 | 一期范围 | 当前状态 |
|---|---|---|---|
| Windows x64 | 自建 Electron 桌面壳，两种形态：NSIS 安装包（`heluo-forge-enterprise-<version>-setup-x64.exe`）与解压即用 `.zip`（`heluo-forge-enterprise-<version>-win-x64.zip`），内嵌锁定版 dsh 运行时与随包企业资产 | 约 400 人 | 安装包与 ZIP 均有 CI 草稿；均未签名，VM 与企业终端安装待验 |
| macOS arm64 / x64 | 同源桌面壳 `.zip` / `.dmg`（未签名、未公证） | 按需交付 | `arm64` 实际 DMG 已安装并打开首启页（IAM Discovery 阻断进入工作区）；`x64` 与工作区验收待测 |
| 银河麒麟 aarch64 / x86_64 | 同源桌面壳 `.deb`（含 `systemd --user` 单元）；若 Electron 兼容性受阻则回退 `dsh --profile web` + 浏览器方案 | 约 400 台 | 双架构已有 CI 草稿；目标机安装与首启待验 |

## Web 浏览器要求

- Web 端建议使用支持 `AbortSignal.any()` 的新版 Chrome 或 Chromium（自 [Chrome 116](https://developer.chrome.com/blog/chrome-116-beta) 起提供，系统要求见[Chrome 官方说明](https://support.google.com/chrome/answer/95346)）；接口可用不代表全功能兼容性已验收。
- 实测记录：银河麒麟 V10 SP1 aarch64 虚拟机使用 DSH `0.2.1-rc.3` + Chromium `128.0.6613.119` 可正常打开 Web 页面与工作区目录列表；同环境奇安信可信浏览器 `1.0.46402.2` 会报 `AbortSignal.any is not a function`，须切换受支持浏览器。

## 计划资产状态

| 资产 | 用途 | 状态 |
|---|---|---|
| Windows NSIS 安装包与静默参数 | 自助安装与无交互安装 | CI 已产草稿包；VM 与实机未验 |
| Windows zip（解压即用） | 不经安装向导，解压即运行 | CI 已产草稿包；实机未验 |
| macOS arm64 / x64 安装包与首开引导 | 自助安装（含未签名 Gatekeeper 指引） | `arm64` 已验安装与首启页；工作区、Gatekeeper 与 `x64` 待验，见[打包计划 §4.0](../../docs/plans/2026-11-19-desktop-bundle-packaging.md#40-统一构建与发布流水线贯穿-p1p4) |
| 麒麟 deb/apt 包与 `systemd --user` 单元 | Electron 桌面端安装与自启（或 web deb 兜底） | 双架构已有 CI 草稿；目标机安装与首启待验 |
| 随包企业资产目录（`enterprise-assets/`） | 首启自动装载 `@heluo/forge-enterprise` 与凭据入库 | 已随统一构建产出 |
| 升级与回退语义 | 异版本先卸载再安装并保留用户数据 | 见下方参数说明；实机未验 |
| 下载站点包（`heluo-forge-site-<tag>.zip`） | 更新源、版本资产、下载页与 `SHA256SUMS` 随 ZIP 交付 | 已随草稿流水线生成并过终检；目标内网部署待验 |

## Windows NSIS 静默安装与升级参数

Windows 安装包基于 electron-builder NSIS（`oneClick: false`、`allowToChangeInstallationDirectory: true`、`perMachine: false`、`deleteAppDataOnUninstall: false`）：

| 参数 | 作用 | 说明 |
|---|---|---|
| `/S` | 静默安装 / 静默卸载 | 无界面完成安装或卸载；需在 Windows VM 实测确认 |
| `/D=<绝对路径>` | 指定安装目录 | 图形向导支持选择目录；静默模式下须放在命令行最后且不加引号 |
| 升级 / 回退语义 | 异版本先卸载再安装 | 安装目录随版本更新，`%APPDATA%` 与 `$DSH_HOME` 下的 `first-run.json`、日志及凭据库保留 |

> 注：企业无统一 MDM，本节仅面向自助安装与本地排障参考，不随包分发批量推送脚本；静默参数待离线 Win10 x64 虚拟机实测取证。

## Windows zip（解压即用）

与安装包同一次构建、同一份暂存产出的绿色形态：`heluo-forge-enterprise-<version>-win-x64.zip`。解压后得到单个应用目录 `heluo-forge-enterprise\`，运行其中 `heluo-forge-enterprise.exe` 即可启动小原 Work。打包后逐项校验相对路径与大小并经 7-Zip 整包解码校验，不符即丢弃。

| 项 | 说明 |
|---|---|
| 体积参考 | 本机对 v0.1.22 载荷实测约 349 MiB（约为 NSIS 安装包 234 MiB 的 1.5 倍），解压后约 965 MiB |
| 与安装包差异 | 不写注册表，无「程序和功能」条目、快捷方式或卸载器；删除文件夹即移除，用户数据保留 |
| 共用数据与单实例 | 与安装包共用 `%APPDATA%`、`$DSH_HOME`、固定端口 `30810` 与 `heluo-desktop` profile；单实例锁禁止同时运行 |
| 解压路径长度 | 应用内最长相对路径 171 字符，解压根目录从盘符算起建议不超过约 60 字符（避免触碰 Windows 260 字符路径上限） |
| 切换版本与签名 | 覆盖前先退出应用，建议解压至全新空目录；降级无安装包自动卸载保护；与安装包同样未签名 |

## 统一构建与取件

交付前对照远端 `v*` tag 提交，核对同一 `headSha` 上的 `repository checks` 全量检查、员工包、插件、四端制品和草稿终检（Apple Silicon 定向冒烟属于 DMG 门禁）。终端安装与首启按目标环境取证，流程见[打包计划 §4.0](../../docs/plans/2026-11-19-desktop-bundle-packaging.md#40-统一构建与发布流水线贯穿-p1p4)。

## 内网下载站

统一构建的 `site` 作业将草稿 Release 产物组装为 `heluo-forge-site-<tag>.zip` 及回执 `heluo-forge-site-<tag>.receipt.json`。站点包解压后的目录布局如下：

| 路径 | 内容 | 消费方 |
|---|---|---|
| `<通道>/latest.yml`、`latest-mac.yml`、`latest-linux.json` | 更新清单（版本、文件名、SHA-512、大小；Linux 按 `amd64`/`arm64` 分列） | 桌面应用启动检查更新 |
| `<通道>/<安装包>` 及 `.exe.blockmap` | 清单指向的安装包与 Windows 差分更新块映射 | 桌面应用下载更新 |
| `v<版本>/` | 员工包、企业底座与研发扩展 TGZ、Windows zip | 人工下载 / 仅装插件终端 |
| `index.html` | 本版本人工下载页 | 员工浏览器 |
| `SHA256SUMS` | 包内全部文件的 SHA-256 校验清单 | 部署与下载核验 |

- 通道名取自员工包更新配置（缺省 `stable`）；无更新源配置时不建通道目录，安装包归入 `v<版本>/`。有通道时安装包仅存一份（避免重复占位超过 Release 单资产 2 GiB 上限）。
- 更新清单由站点构建脚本对最终文件计算 SHA-512 生成；Windows `.blockmap` 随 NSIS 安装包产出，缺失即构建失败。

### 部署与回退步骤（未实机验证）

示例配置 [download-site.nginx.conf](download-site.nginx.conf) 默认监听 `443 ssl` 且全站 `deny all;`。部署前替换 `server_name`、`root` 与证书占位符，在 `deny all;` 前添加授权内网 CIDR 的 `allow` 规则并执行 `nginx -t && nginx -s reload`（若构建内置了 `http://` 更新源，须同步增加 `listen 80;`）。

1. **取件与来源核对**：按[草稿终检步骤](../../.agents/skills/heluo-forge-release-bundle/SKILL.md#核对草稿与资产)回读固定 Release ID，确认站点回执与各桌面回执的 `employeeSource` 与本次员工 ZIP 一致、本地 ZIP 大小/SHA-256 与回执一致，且确认 `clientSecretEmbedded: false` 后进入常规内网部署。
2. **独立目录解压与原子切换**：每次发布（含同 tag 更高 `-corp.N` 重建）均解压到全新目录，全量校验通过后再原子切换软链：
   ```sh
   RELEASE_DIR=$(mktemp -d /srv/heluo-releases/<tag>-XXXXXX) && chmod 0755 "$RELEASE_DIR"
   unzip heluo-forge-site-<tag>.zip -d "$RELEASE_DIR"
   (cd "$RELEASE_DIR" && sha256sum -c SHA256SUMS)
   ln -sfn "$RELEASE_DIR" /srv/heluo-download
   ```
3. **验证与回退**：执行 `curl -I <feedUrl>/<通道>/latest.yml` 确认返回 `200` 且含 `Cache-Control: no-cache`，并用旧版桌面应用验证更新发现；回退时将 `/srv/heluo-download` 软链切回上一已校验目录即可。

### 已知边界

- **协议与真实性**：默认 HTTPS；若显式启用内网 `http://`（`allowInsecureHttp: true`），在无清单验签时须严格控制下载站写权限与网段（`scripts/build-site-package.mjs` 当前不产出 `.sig`，配置 `publicKey` 会报 `UPDATE_SIGNATURE_UNSUPPORTED`，见[打包计划 §4.2](../../docs/plans/2026-11-19-desktop-bundle-packaging.md)）。
- **密钥资产隔离**：`clientSecretEmbedded: true` 时站点生成器默认报 `CLIENT_SECRET_EMBEDDED`；受限草稿生成的站点包须走受控渠道，`download-site.nginx.conf` 默认对 `heluo-forge-employee-assets.zip` 执行 `deny all;`。
- **重建与旧版兼容**：同 tag 递增 `-corp.N` 时应用版本号不变，需人工重装；早于分架构清单的旧版 Linux 客户端会因 `UPDATE_MANIFEST_INVALID` 拒装，需手动升级一次。
- **示例配置限制**：`download-site.nginx.conf` 未启用 `disable_symlinks` 以支持根路径软链切换；目标环境 nginx 差异仍须实测。

## 边界

- 全平台桌面客户端共用自有 Electron 壳（[`services/forge-desktop/`](../../services/forge-desktop/README.md)），仅加载本机独占的 `dsh --profile heluo-desktop`（监听 `127.0.0.1:30810`，不修改或重编译上游 `apps/desktop`），消费随包内嵌或同目录探测到的 `enterprise-assets/`。
- 自有壳当前未签名、未公证，应用内更新清单未验签；SmartScreen 与 Gatekeeper 首开路径须按目标环境实测记录。
- 各终端凭据与执行隔离须实机验证，配置文本不能证明隔离有效。

## IAM 安装准入

- 目标企业私版采用机密客户端 + PKCE S256；授权码换票与刷新使用 IAM 登记的同一种客户端认证方法。终端管理员须在首次登录前向 Host 凭据库预置密钥，私版配置仅携带非秘密引用，步骤见[管理员预置与轮换](../../packages/forge-iam/docs/credential-access.md#9-管理员预置与轮换-iam-客户端密钥)。
- Windows 与银河麒麟分别安装实际交付制品，新登录后核验计划续期日志出现 `refresh-committed` 且会话保持 `ready`，验收矩阵见[双端验收矩阵](../../docs/plans/2026-11-04-iam-dual-platform-acceptance.md)。
