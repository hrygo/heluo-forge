# 双端客户端分发

状态：开发中（已有四端统一构建 CI 草稿包、下载站示例配置与独立 App 集成指南；目标终端安装、签名与真实企业网络验收待完成）。产品仅以带壳桌面应用发布（2026-12-09 裁决，[需求基线 N11](../../docs/requirements/requirements-baseline.md#22-不做一期)）：本机 Web 版与员工包启动器自装方式已退役。

> 汇总 Windows、macOS 与银河麒麟客户端分发形态、内网下载站部署方案及 IAM 终端安装准入要求。

## 目录内容

| 文件 | 用途 | 状态 |
|---|---|---|
| [download-site.nginx.conf](download-site.nginx.conf) | 内网下载站 nginx 静态服务示例配置（监听 443，默认 `deny all;`） | 代拟。已通过 nginx 1.31.8 本机 HTTPS 下载核对，目标内网待验 |
| [enterprise-plugin-quickstart.md](enterprise-plugin-quickstart.md) | 独立 DSH 宿主 App 集成 Forge 企业插件 TGZ 的接入指南 | 去留待定（[需求基线 §8](../../docs/requirements/requirements-baseline.md#8-待确认)）；裁定前供第三方自有宿主 App 团队接入参考 |

## 客户端分发矩阵

| 平台 | 形态 | 一期范围 | 当前状态 |
|---|---|---|---|
| Windows x64 | 自建 Electron 桌面壳 NSIS 安装包（`heluo-forge-enterprise-<version>-setup-x64.exe`），内嵌锁定版 dsh 运行时与随包企业资产 | 约 400 人 | 已有 CI 草稿；未签名，VM 与企业终端安装待验 |
| macOS arm64 / x64 | 同源桌面壳 `.zip` / `.dmg`（未签名、未公证） | 按需交付 | `arm64` 实际 DMG 已安装并打开首启页（IAM Discovery 阻断进入工作区）；`x64` 与工作区验收待测 |
| 银河麒麟 aarch64 / x86_64 | 同源桌面壳 `.deb`（含 `systemd --user` 单元） | 约 400 台 | 双架构已有 CI 草稿；目标机安装与首启待验 |

三个平台均为桌面壳，没有回退交付形态：某平台的 Electron 兼容性或安装受阻时按阻塞上报，见[打包计划 §1](../../docs/plans/2026-11-19-desktop-bundle-packaging.md#1-目标与范围)。

## 存量 Web 版安装的处置

桌面应用只读写自己独占的 `heluo-desktop` profile，不使用也不清理存量 Web 版留下的内容。需要清理时由终端管理员在该终端上处理：

- 命令行登记：由该终端的原员工账号、使用当时的 `DSH_HOME`（未自定义时为该账号的 `~/.dsh`），在当时的员工包目录执行 `node installer/init-enterprise-plugin.mjs --unregister-cli --profile web`。桌面应用的撤销命令只清理桌面登记，没有桌面登记时不动这部分内容；此后的安装器只管理 `heluo-desktop` profile。
- `web` profile 里的企业底座与旧交付目录：应用不读取。是否移除由终端管理员决定；移除 profile 前先确认其中没有要保留的 profile 级设置。

## 计划资产状态

| 资产 | 用途 | 状态 |
|---|---|---|
| Windows NSIS 安装包与静默参数 | 自助安装与无交互安装 | CI 已产草稿包；VM 与实机未验 |
| macOS arm64 / x64 安装包与首开引导 | 自助安装（含未签名 Gatekeeper 指引） | `arm64` 已验安装与首启页；工作区、Gatekeeper 与 `x64` 待验，见[打包计划 §4.0](../../docs/plans/2026-11-19-desktop-bundle-packaging.md#40-统一构建与发布流水线贯穿-p1p4) |
| 麒麟 deb/apt 包与 `systemd --user` 单元 | Electron 桌面端安装与自启 | 双架构已有 CI 草稿；目标机安装与首启待验 |
| 随包企业资产目录（`enterprise-assets/`） | 首启自动装载 `@heluo/forge-enterprise-bundle` 与凭据入库 | 已随统一构建产出 |
| 升级与回退语义 | 异版本先卸载再安装并保留用户数据 | 见下方参数说明；实机未验 |
| 下载站点包（`heluo-forge-site-<tag>.zip`） | Windows 更新源、四端安装包、下载页与 `SHA256SUMS` 随 ZIP 交付 | 四端布局与链接已通过离线用例，实际 tag 构建与目标内网部署待验 |

## Windows NSIS 静默安装与升级参数

Windows 安装包基于 electron-builder NSIS（`oneClick: false`、`allowToChangeInstallationDirectory: true`、`perMachine: false`、`deleteAppDataOnUninstall: false`）：

| 参数 | 作用 | 说明 |
|---|---|---|
| `/S` | 静默安装 / 静默卸载 | 无界面完成安装或卸载；需在 Windows VM 实测确认 |
| `/D=<绝对路径>` | 指定安装目录 | 图形向导支持选择目录；静默模式下须放在命令行最后且不加引号 |
| 升级 / 回退语义 | 异版本先卸载再安装 | 安装目录随版本更新，`%APPDATA%` 与 `$DSH_HOME` 下的 `first-run.json`、日志及凭据库保留 |

> 注：企业无统一 MDM，本节仅面向自助安装与本地排障参考，不随包分发批量推送脚本；静默参数待离线 Win10 x64 虚拟机实测取证。

## 统一构建与取件

交付前对照远端 `v*` tag 提交，核对同一 `headSha` 上的 `repository checks` 全量检查、员工包、插件、四端制品和草稿终检（Apple Silicon 定向冒烟属于 DMG 门禁）。终端安装与首启按目标环境取证，流程见[打包计划 §4.0](../../docs/plans/2026-11-19-desktop-bundle-packaging.md#40-统一构建与发布流水线贯穿-p1p4)。

## 内网下载站

统一构建的 `site` 作业等待 `employee` 和四个桌面作业。它核对同次草稿 Release 上的四件安装包、对应回执和 Windows 块映射，再生成 `heluo-forge-site-<tag>.zip` 与 `heluo-forge-site-<tag>.receipt.json`。站点包解压后的目录布局如下。

| 路径 | 内容 | 消费方 |
|---|---|---|
| `<通道>/latest.yml` | Windows 更新清单（版本、文件名、SHA-512、大小） | Windows 桌面应用启动检查更新 |
| `<通道>/heluo-forge-enterprise-<版本>-setup-x64.exe` | Windows x64 NSIS 安装包 | 员工下载、Windows 应用内更新 |
| `<通道>/heluo-forge-enterprise-<版本>-setup-x64.exe.blockmap` | Windows 差分更新块映射 | Windows 应用内更新 |
| `<通道>/heluo-forge-enterprise-<版本>-arm64.dmg` | macOS arm64 安装包 | Apple 芯片 Mac 用户下载 |
| `<通道>/heluo-forge-enterprise-<版本>-amd64.deb` | Linux x64 安装包 | x86_64 终端用户下载 |
| `<通道>/heluo-forge-enterprise-<版本>-arm64.deb` | Linux arm64 安装包 | aarch64 终端用户下载 |
| `index.html` | 「小原 Work」自包含下载页，展示四件安装包的文件名、大小、SHA-256 和安装指引 | 员工浏览器 |
| `SHA256SUMS` | 下载页、安装包、块映射及存在时的更新清单的 SHA-256 | 部署与下载核验 |

- 通道名取自员工包更新配置，默认 `stable`。无更新源时，四件安装包与块映射归入 `v<版本>/`，目录仅供人工下载。
- 页面的安装包和 `SHA256SUMS` 链接使用同源站点根路径 `/heluo-forge/`。ZIP 内部路径、回执 `files` 和 `sha256sum -c` 使用解压目录下的相对路径。
- 下载页提供 Windows x64、macOS arm64 与 Linux 双架构安装包。Windows 双击 `.exe`，按向导选择安装目录。Apple 芯片 Mac 打开 `.dmg`，把「小原 Work」拖入「应用程序」。Linux 选择与终端架构匹配的 `.deb`，在下载目录执行 `sudo apt install ./<文件名>.deb`。管理员按下文完成 IAM 安装准入后，员工使用企业账号登录。

### 部署与回退步骤（目标内网待验）

示例配置默认监听 `443 ssl` 且全站 `deny all;`。部署前替换 `server_name`、`root` 与证书占位符，在 `deny all;` 前添加授权内网 CIDR 的 `allow` 规则并执行 `nginx -t && nginx -s reload`。配置把 `/heluo-forge/` 映射至原解压目录，同时为现有客户端保留原更新清单和安装包地址。自有静态服务也须把 `/heluo-forge/` 映射到同一解压目录。若制品内置经批准的 `http://` 更新源，须为该源提供对应的 HTTP 监听。 [nginx 示例配置](download-site.nginx.conf)

1. **取件与来源核对**：按[草稿终检步骤](../../.agents/skills/heluo-forge-release-bundle/SKILL.md#核对草稿与资产)回读固定 Release ID，确认站点回执与各桌面回执的 `employeeSource` 与本次员工 ZIP 一致、本地 ZIP 大小/SHA-256 与回执一致，且确认站点回执与各桌面回执都不带密钥（`secretEmbedded: false`；只写了 `clientSecretEmbedded` 的旧回执按它判断）后进入常规内网部署。
2. **独立目录解压与原子切换**。每次发布（含同 tag 更高 `-corp.N` 重建）均解压到全新目录，通过全量校验后再切换软链。在 Linux 部署主机用实际 tag 替换示例值。`/srv/heluo-releases` 由部署人员预先创建，`/srv/heluo-download` 为指向当前版本的软链。

   ```sh
   (
     set -e
     tag=v1.2.3
     release_dir=$(mktemp -d "/srv/heluo-releases/${tag}-XXXXXX")
     chmod 0755 "$release_dir"
     unzip "heluo-forge-site-${tag}.zip" -d "$release_dir"
     (cd "$release_dir" && sha256sum -c SHA256SUMS)
     swap_dir=$(mktemp -d /srv/.heluo-download-XXXXXX)
     ln -s "$release_dir" "$swap_dir/heluo-download"
     mv -Tf "$swap_dir/heluo-download" /srv/heluo-download
     rmdir "$swap_dir"
   )
   ```
3. **核对下载**：打开 `https://<站点域名>/heluo-forge/`，通过页面分别下载四件安装包。逐件核对大小、SHA-256 和站点回执 `files`。对 `/heluo-forge/index.html` 与 `/heluo-forge/SHA256SUMS` 执行 `curl -I`，确认返回 `200` 并带 `Cache-Control: no-cache`。
4. **核对更新与回退**：配置通道时，从现有 Windows 客户端配置的更新源请求 `latest.yml`，确认返回 `200` 和 `Cache-Control: no-cache`，并用旧版 Windows 客户端验证更新发现。回退时将 `/srv/heluo-download` 切回上一已校验目录，复核首页与更新源。

### 已知边界

- **协议与真实性**：默认 HTTPS；若显式启用内网 `http://`（`allowInsecureHttp: true`），在无清单验签时须严格控制下载站写权限与网段（`scripts/build-site-package.mjs` 当前不产出 `.sig`，配置 `publicKey` 会报 `UPDATE_SIGNATURE_UNSUPPORTED`，见[打包计划 §4.2](../../docs/plans/2026-11-19-desktop-bundle-packaging.md)）。
- **密钥资产隔离**：员工包或任一桌面回执说它随包交付了密钥（`secretEmbedded: true`；旧回执的 `clientSecretEmbedded: true`）时，站点生成器报 `CLIENT_SECRET_EMBEDDED`，不生成无鉴权站点包；受限草稿生成的站点包须走受控渠道，`download-site.nginx.conf` 默认对 `heluo-forge-employee-assets.zip` 执行 `deny all;`。
- **重建与旧版兼容**：同 tag 递增 `-corp.N` 时应用版本号不变，需人工重装；早于分架构清单的旧版 Linux 客户端会因 `UPDATE_MANIFEST_INVALID` 拒装，需手动升级一次。
- **示例配置限制**：`download-site.nginx.conf` 未启用 `disable_symlinks` 以支持根路径软链切换；目标环境 nginx 差异仍须实测。
- **差分与断点续传**：桌面壳对 Windows 安装包发 Range 请求做差分更新与断点续传，续传以更新源对安装包返回 `ETag` 与 `Accept-Ranges: bytes` 为前提（示例配置的 nginx 静态文件默认返回）；更新源不满足时壳自动从头取完整包。目标 nginx 的实际响应头，以及续传、进度与取消的表现待实机验证。

## 边界

- 全平台桌面客户端共用自有 Electron 壳（[`services/forge-desktop/`](../../services/forge-desktop/README.md)），仅加载本机独占的 `dsh --profile heluo-desktop`（监听 `127.0.0.1:30810`，不修改或重编译上游 `apps/desktop`），消费随包内嵌或同目录探测到的 `enterprise-assets/`。
- 自有壳当前未签名、未公证，应用内更新清单未验签；SmartScreen 与 Gatekeeper 首开路径须按目标环境实测记录。
- 各终端凭据与执行隔离须实机验证，配置文本不能证明隔离有效。

## IAM 安装准入

- 目标企业私版采用机密客户端 + PKCE S256；授权码换票与刷新使用 IAM 登记的同一种客户端认证方法。终端管理员须在首次登录前向 Host 凭据库预置密钥，私版配置仅携带非秘密引用，步骤见[管理员预置与轮换](../../packages/forge-core-iam/docs/credential-access.md#9-管理员预置与轮换-iam-客户端密钥)。
- Windows 与银河麒麟分别安装实际交付制品，新登录后核验计划续期日志出现 `refresh-committed` 且会话保持 `ready`，验收矩阵见[双端验收矩阵](../../docs/plans/2026-11-04-iam-dual-platform-acceptance.md)。
