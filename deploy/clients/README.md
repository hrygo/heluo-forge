# 双端客户端分发

状态：规划

| 平台 | 形态 | 一期范围 | 当前 |
|---|---|---|---|
| Windows x64 | 自建 Electron 桌面壳，两种形态：NSIS 安装包（`heluo-forge-enterprise-<version>-setup-x64.exe`）与解压即用的 `.zip`（`heluo-forge-enterprise-<version>-win-x64.zip`），内嵌锁定版 dsh 运行时与随包企业资产 | 约 400 人 | 安装包与 ZIP 均有 CI 草稿；均未签名，VM 与企业终端安装待验 |
| macOS arm64 / x64 | 同源桌面壳 `.zip` / `.dmg`（未签名、未公证） | 按需交付 | `arm64` 实际 DMG 已安装并打开首启页，IAM Discovery 阻断进入工作区；`x64` 与工作区验收待测 |
| 银河麒麟 aarch64 / x86_64 | 同源桌面壳 `.deb`（含 `systemd --user` 单元）；若 Electron 兼容性探针受阻则回退 `dsh --profile web` + 浏览器方案 | 约 400 台 | 双架构已有 CI 草稿；目标机安装与首启待验 |

## Web 浏览器

Web 端建议使用支持 `AbortSignal.any()` 的新版 Chrome 或 Chromium；Chrome 的系统和处理器要求以[官方说明](https://support.google.com/chrome/answer/95346)为准。该接口从 [Chrome 116](https://developer.chrome.com/blog/chrome-116-beta) 开始提供，但接口可用不代表所有功能均已完成兼容性验收。

银河麒麟 V10 SP1 aarch64 虚拟机使用 DSH `0.2.1-rc.3` 和 Chromium `128.0.6613.119` 时，已验证 Web 页面和工作区目录列表可打开。该环境中的奇安信可信浏览器 `1.0.46402.2` 打开工作区目录时出现 `AbortSignal.any is not a function`；可改用上述浏览器。Chrome、其他版本及企业目标终端仍需各自验证。

## 计划资产

| 资产 | 用途 | 状态 |
|---|---|---|
| Windows NSIS 安装包与静默安装参数 | 自助安装与无交互安装 | CI 已产草稿包；VM 与实机未验 |
| Windows zip（解压即用） | 不经安装向导，解压即运行 | CI 已产草稿包；实机未验 |
| macOS arm64 / x64 安装包与首开引导 | 自助安装（Gatekeeper 未签名绕过指引） | `arm64` 已验证安装和打开首启页；工作区、Gatekeeper 与 `x64` 待验。见[版本实测记录](../../docs/plans/2026-11-19-desktop-bundle-packaging.md#40-统一构建与发布流水线贯穿-p1p4) |
| 麒麟 deb/apt 包与 `systemd --user` 单元 | Electron 桌面端安装与开机自启（或 web deb 兜底） | 双架构已有 CI 草稿；目标机安装与首启待验 |
| 随包企业资产目录（`enterprise-assets/`） | 首启自动装载 `@heluo/forge-enterprise` 与凭据入库 | 已随统一构建产出 |
| 升级与回退语义 | 异版本先卸载再安装并保留用户数据 | 见下文参数与配置；实机未验 |
| 下载站点包（`heluo-forge-site-<tag>.zip`） | 更新源、该版本资产、下载页与校验清单随 ZIP 交付 | `v0.1.34` 已生成并通过草稿终检；目标内网部署待验 |
| 下载站 nginx 示例配置（[download-site.nginx.conf](<download-site.nginx.conf>)） | 内网下载站的静态文件服务 | 代拟；已过 nginx 1.28.0 的 `nginx -t` 与本机实测，未在目标 nginx 上验证 |

## Windows NSIS 静默安装与升级参数

Windows 安装包基于 electron-builder NSIS（`oneClick: false`、`allowToChangeInstallationDirectory: true`、`perMachine: false`、`deleteAppDataOnUninstall: false`）：

| 参数 | 作用 | 说明 |
|---|---|---|
| `/S` | 静默安装 / 静默卸载 | 无界面完成安装或卸载；需在 Windows VM 实测确认 |
| `/D=<绝对路径>` | 指定安装目录 | 图形向导支持交互选择安装目录；静默安装遵循 NSIS 标准约定，`/D=` 必须放在命令行最后且不加引号 |
| 升级 / 回退语义 | 异版本先卸载再安装 | 安装目录随版本更新，`%APPDATA%` 与 `$DSH_HOME` 下的 `first-run.json`、日志及凭据库保留（`deleteAppDataOnUninstall: false`） |

> 注：企业无统一 MDM，本节仅面向自助安装与本地排障参考，不随包分发批量推送脚本；上述静默参数待离线 Win10 x64 虚拟机实测取证。

## Windows zip（解压即用）

与安装包同一次构建、同一份暂存产出的另一种形态：`heluo-forge-enterprise-<version>-win-x64.zip`。解压得到名为应用的单个文件夹，运行其中的 `heluo-forge-enterprise.exe`，即可打开小原办公，无需安装向导。构建在核对应用归档之后打包：打包前按目录逐文件清点，打包后逐项核对并由 7-Zip 整包解码校验，核对不过的 zip 不交付。

| 项 | 说明 |
|---|---|
| 产物 | zip 内只有一个文件夹 `heluo-forge-enterprise\`；本机对 v0.1.22 载荷实测 349 MiB，是安装包（约 234 MiB）的 1.5 倍，解压后约 965 MiB |
| 与安装包的差别 | 不写注册表，没有「程序和功能」条目、快捷方式和卸载器；移除即删除文件夹，用户数据留在原处 |
| 共用的数据 | 与安装包共用 `%APPDATA%`、`$DSH_HOME`、固定端口与 `heluo-desktop` profile；单实例锁使两者不能同时运行，先后使用等同切换版本 |
| 解压位置 | 应用内最长的相对路径是 171 个字符，解压根目录从盘符算起（含末尾的反斜杠）不要超过约 60 个字符：用户目录下的「下载」或「桌面」可以，再往下套几层文件夹或放进同步盘目录就容易超。超了会撞上 Windows 的 260 字符路径上限，解压时即报错 |
| 切换版本 | 覆盖解压前先退出应用；新版删掉的文件覆盖后仍会留着，换一个空的解压位置更稳妥。降级没有安装包「异版本先卸载再安装」的保护 |
| 签名 | 与安装包一样未签名 |

> 注：解压耗时取决于解压工具与终端的实时扫描，Windows 上尚未实测。

## 统一构建与取件

交付前对照远端 `v*` tag 提交，核对同一 `headSha` 上的 `repository checks` 全量验证、员工包、插件、四端制品和草稿终检。Apple Silicon 定向冒烟属于 DMG 构建门禁。`v0.1.27-ci.1` 已在同一个 tag 提交上通过全量检查、四端构建和草稿终检。终端安装与首启按目标环境取证。 [打包计划 §4.0](../../docs/plans/2026-11-19-desktop-bundle-packaging.md#40-统一构建与发布流水线贯穿-p1p4)

## 内网下载站

统一构建的 `site` 作业在其余作业全部完成后运行，把该 tag 草稿 Release 上的产物组成一个站点包 `heluo-forge-site-<tag>.zip`，与回执 `heluo-forge-site-<tag>.receipt.json` 一起挂回同一草稿。符合部署准入的站点包解压后，每个路径都是桌面应用更新器与浏览器请求的位置。

| 路径 | 内容 | 谁用 |
|---|---|---|
| `<通道>/latest.yml`、`latest-mac.yml`、`latest-linux.json` | 更新清单：版本、安装包文件名、SHA-512 与大小；Linux 清单按 `amd64` 与 `arm64` 分列 | 桌面应用启动时 |
| `<通道>/<安装包>` 及 `.exe.blockmap` | 清单指向的安装包，与 Windows 差分更新用的块映射 | 桌面应用下载更新 |
| `v<版本>/` | 员工包、企业底座与研发扩展的 tgz、Windows zip | 人工下载；只装插件的终端 |
| `index.html` | 下载页，列出本版本可供人工下载的文件 | 员工 |
| `SHA256SUMS` | 包内全部文件的校验清单 | 部署与下载的人 |

通道目录名取自员工包的更新配置（缺省 `stable`）。员工包没有配置更新源时就没有通道目录，安装包放进 `v<版本>/` 供人工下载。安装包只存一份：更新器只能从通道目录按纯文件名取安装包，所以有通道时它们不在版本目录再放一遍，站点包因此约 1.4 GB，在 Release 单个资产 2 GiB 的上限之内。

更新清单由站点包构建脚本对草稿 Release 上的最终文件算出 SHA-512 后写出；`.blockmap` 由 electron-builder 随 NSIS 安装包产出，Windows 作业随安装包一起上传，缺失即失败。

### 部署与发布（未实机验证）

示例配置 [download-site.nginx.conf](<download-site.nginx.conf>) 监听 `443 ssl`（与桌面壳默认的 `https://` `feedUrl` 一致）且默认全站 `deny all;`（403）。部署前替换 `server_name`、`root`、`ssl_certificate` / `ssl_certificate_key` 占位，并在 `deny all;` 之前显式添加授权内网网段的 `allow <内网CIDR>;` 后放进 nginx 的 `conf.d`，`nginx -t` 通过后 `nginx -s reload`（若构建时在 `desktop-update.json` 内置了 `http://` 协议的 `feedUrl`，站点配置须同步增加 `listen 80;` 匹配该协议，不可只监听 443）。

1. 以同一运行的员工包来源回执为准，按[草稿终检步骤](../../.agents/skills/heluo-forge-release-bundle/SKILL.md#核对草稿与资产)回读固定 Release ID。站点回执及全部桌面回执的 `employeeSource` 须与本次员工 ZIP 的 `releaseId`、`sourceAssetId` 和 `archiveSha256` 一致。取件后再次核对站点回执和 ZIP 的资产 ID 与终检快照一致，并验证本地 ZIP 的大小和 SHA-256 与该站点回执一致。同一来源的员工清单及全部桌面回执明确为 `clientSecretEmbedded: false` 后进入部署。
2. 每次部署（含同一 tag 以更高 `-corp.N` 重建）都新建独立目录解压并校验，不复用也不覆盖正在服务的目录：`RELEASE_DIR=$(mktemp -d /srv/heluo-releases/<tag>-XXXXXX) && chmod 0755 "$RELEASE_DIR" && unzip heluo-forge-site-<tag>.zip -d "$RELEASE_DIR"`，再进入 `"$RELEASE_DIR"` 执行 `sha256sum -c SHA256SUMS`，全部通过后再原子切换站点根目录软链：`ln -sfn "$RELEASE_DIR" /srv/heluo-download`（包内文件为 0644、目录为 0755；上级目录需让 nginx 工作进程可进入，示例配置未启用 `disable_symlinks`，支持站点根目录为软链）。
3. 验证：按员工包 `desktop-update.json` 内置的实际 `feedUrl` 协议与地址验证——`curl -I <feedUrl>/<通道>/latest.yml` 返回 200 并带 `Cache-Control: no-cache`；装着旧版本的桌面应用启动时从内置 `feedUrl` 发现新版本。

发布新版本（或同 tag 重建）重复以上步骤：新目录校验通过后再切换软链，保留旧目录供回退，避免校验完成前暴露半成品或覆盖在服目录。

回退：把站点根目录软链切回上一份已校验的目录 `ln -sfn /srv/heluo-releases/<旧目录> /srv/heluo-download`，`<通道>/` 即原子切回上一版的清单与安装包。站点包随草稿 Release 保留（最近 5 个草稿），更早的版本自行留档。

### 已知边界

- 更新源协议与真实性边界：示例配置默认使用客户端信任的 HTTPS（`443 ssl`），与桌面壳默认的 `https://` `feedUrl` 一致；若按 2026-12-02 项目负责人裁决在构建时显式配置内网 `http://` 更新源（`allowInsecureHttp: true`），站点配置须同步增加 `listen 80;` 与随包 `feedUrl` 协议一致，且未验签时能改写下载站或同网段流量的人可推送任意安装包，下载站须限制写权限、网段须受控（或启用 `publicKey` 验签，此时 `build-site-package.mjs` 需先支持 `.sig` 产出）。见[打包计划 §4.2](<../../docs/plans/2026-11-19-desktop-bundle-packaging.md>)。
- 员工包与站点访问控制边界：按 `scripts/build-employee-package.mjs` 的 `employee-manifest.json`，当 `clientSecretEmbedded: true` 时员工包（及随包嵌入 `enterprise-assets/` 的桌面安装包）包含首启入库的客户端密钥文件；当 `clientSecretEmbedded: false` 时仅携带非秘密配置（密钥由终端管理员预置，见下文「IAM 安装准入」）。站点生成器对内嵌密钥默认报 `CLIENT_SECRET_EMBEDDED`。统一构建为受限草稿显式允许生成站点包，站点包经已批准的受限渠道交付。`download-site.nginx.conf` 对 `heluo-forge-employee-assets.zip` 默认 `deny all;` 拒绝匿名 HTTP 下载（管理员取用或员工包分发须改走受鉴权 HTTPS 路径），其余路径也应在生产部署时启用网段限制 / 身份鉴权。
- 站点构建不支持带公钥的更新配置：`scripts/build-site-package.mjs` 不产出 `.sig` 清单签名，若员工包的 `desktop-update.json` 配置了 `publicKey` 会以 `UPDATE_SIGNATURE_UNSUPPORTED` 拒绝组装（防止客户端因取不到 `.sig` 而无法检查更新）。
- 同一 tag 以更高的 `-corp.N` 重建时应用版本不变，已安装的桌面应用不会把它当作新版本，这类变更要员工手动重新下载安装。
- 运行旧版壳（Linux 清单按架构分列之前）且已配置更新源的 Linux 桌面应用读不了新的 `latest-linux.json`，以 `UPDATE_MANIFEST_INVALID` 拒绝、不安装任何包，需要手动安装一次；清单不提供指向单一架构的顶层回退，那会让另一架构的旧客户端去装错的包。此前发出的员工包不带更新配置（`v0.1.24` 草稿已核对），当前没有受影响的客户端。
- nginx 配置是代拟示例：已对 nginx 1.28.0 做过 `nginx -t` 与本机实测（语法、三份清单不缓存、只读、Range 请求、安装包按附件下载），目标 nginx 的版本与发行版差异、企业内网上的实际表现未验证。
- 站点根目录的路径里可以有符号链接，配置没有启用 `disable_symlinks`（它连根目录路径上的链接也拒绝）；站点根目录的写权限因此由部署的人掌握。

## 边界

- 全平台桌面客户端共用自有 Electron 壳（`services/forge-desktop/`），仅加载本机 `dsh --profile web`（仅监听 `127.0.0.1`），不修改或重编译上游 `apps/desktop`；桌面壳仅消费随包内嵌或同目录自动探测到的 `enterprise-assets/`。
- 自有壳不签名、不公证；应用内更新走内网静态更新源（见「内网下载站」），更新清单不验签。SmartScreen 与 Gatekeeper 未签名首开路径按目标环境实测记录。
- 两端凭据与执行隔离须实机验证，配置文本不能证明隔离有效。

## IAM 安装准入

目标企业私版配置机密客户端与 PKCE S256。打包人员确认授权码换票和刷新使用 IAM 登记的同一种客户端认证方法。终端管理员在首次登录前向 Host 使用的凭据库预置密钥，私版配置仅携带非秘密引用。见[管理员预置与轮换](../../packages/forge-iam/docs/credential-access.md#9-管理员预置与轮换-iam-客户端密钥)。

Windows 与麒麟分别安装实际交付制品。新登录后验证计划续期日志出现 `refresh-committed` 且会话保持 `ready`。当前登记与两端闭环均待实测。见[双端验收矩阵](../../docs/plans/2026-11-04-iam-dual-platform-acceptance.md)。
