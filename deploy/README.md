# 部署资产

本目录存放私有市场、独立服务和双端分发的部署资产。

市场采用轻量原生索引模式：[轻量市场设计](<../docs/design/plugins/forge-market.md>)、[索引契约](<../docs/design/services/market-index.md>)与 [issue #12](https://github.com/hrygo/heluo-forge/issues/12)。`packages/forge-plugin-market` 与旧 `market-index` HTTP 服务仅历史参考，不属目标；`market-index` 只保留只读校验器。[ADR-11/13](<../docs/architecture/plugin-registry-source-decision.md>)已确认企业私有 npm（公网同步包与内部定制包）与 AIHUB 托管索引；首版只收自包含、三目标通用稳定版。索引交付、终端认证与三目标安装尚待验证，不是已完成部署。

| 路径 | 内容 | 状态 |
|---|---|---|
| [`registry/`](<registry/README.md>) | 企业私有 npm 的接入、公网同步、内部包发布与运维边界 | 来源已定；接入待核验 |
| [`clients/`](<clients/README.md>) | Windows、macOS 与银河麒麟客户端分发、内网下载站配置与独立 App 集成指南 | 已有草稿资产与示例配置；目标终端待验 |
| [`build.json`](<build.json>) | 员工包随包交付的桌面扩展、安装后不启用的扩展、各自适用的网络与 Coremail 随包开关，统一构建从检出的 tag 读取 | 已实现，离线验证；真实 tag 构建待验 |

企业员工包与桌面安装包的取值只在 GitHub `release-bundle` 环境的一个 Secret `HELUO_RELEASE_CONFIG` 里，它是一份分 `common` 与 `plugin` 两部分的 JSON 文档；部分、段、路径、键名与说明见[企业配置声明](<../services/forge-desktop/enterprise-config.mjs>)与[CI 环境变量与私有配置规范](<../docs/engineering/env-and-private-config-conventions.md>)。本目录不保存这份文档，也不保存取值，唯一的例外是 [`build.json`](<build.json>)：哪些扩展随包、哪些安装后不启用、各自适用哪个网络不是密钥，也不是内网地址，它说明这个 tag 出什么包，所以随代码评审，改它不动 Secret。列表写插件在 `packages/` 下的目录名（写完整包名也认），可以列出哪些以 `node scripts/env-contract.mjs report` 末尾的登记表为准；列表没列的扩展，它在文档里的键不交付、不报错。`build.disabledExtensions` 写已随包、但安装器只装入依赖而不写入 `dsh.profile.bundles` 的扩展，不改变 tarball 内容；研发套件与小原走专属装配通道，不能写进禁用列表。管理员首次用新构建出包前，从文档里删掉 `common.build.desktopExtensions`、`common.build.disabledExtensions` 与 `common.build.extensionZones`，不删暂存步骤以 `CONFIG_INVALID` 停下。

## Coremail 员工包私有构建

[员工包工作流模板](clients/coremail-employee.workflow.yml)供指定私有制品仓使用。将文件放入该仓的 `.github/workflows/`，在受控 ref 上手动运行，选择交付环境和目标，填入已批准的 Forge 完整提交与版本标签。作业要求标签为 `forge-release` 的 Linux runner，使用该提交的 Node 版本和 runner 上的 `jq`、`zip`、`unzip`、`sha256sum`。生成员工 ZIP 前，工作流安装与统一制包相同的固定 Go 版本，用于编译随包的 `heluo-forge` 启动器。

- 环境 Variables 配置 `HELUO_COREMAIL_REPOSITORY_URL`、`HELUO_COREMAIL_PROBE_URL` 和 `HELUO_PUBLIC_LICENSE`。选版和制包分别在进程内读取各自地址。
- 环境 Secrets 提供 `HELUO_COREMAIL_ACTIONS_READ_TOKEN` 与独立的上游 `HELUO_COREMAIL_RELEASE_READ_TOKEN`。前者只读交付仓环境变量，后者只读上游 Release。
- 员工包是否带 Coremail 完整套件由被构建提交的 [`deploy/build.json`](<build.json>) 的 `build.coremail` 决定，与 `build.desktopExtensions` 同源、随代码评审：写 `true` 才带，不写或 `false` 时不带。写 `true` 时作业的 `mode` 须为 `private-test` 或 `private`，由它给出制包所需的锁、签名材料与 profile；公开 `release-bundle` 的 `rehearsal` 渠道列了 `true` 会以 `COREMAIL_BUILD_CONFIG` 停下。开关为 `false` 或不写时，本题的受控渠道也照常出不含 Coremail 的员工包，与列表未列的扩展一样不报错。
- `HELUO_COREMAIL_BUILD_INPUT` 和 `HELUO_EMPLOYEE_CONFIG_FILE` 两项 Secrets 保存 runner 上的文件路径。构建配置指向持久批次根、对应渠道的信任锚、目标闭包和已签发的 profile／策略。员工配置使用现有私版配置格式，IAM 凭据可按终端预置路径交付。所有文件和批次目录均位于 Forge 源码检出目录外。

`private-test` 使用 `development` 索引，在同次作业写锁、制作和回读员工 ZIP。提交还没有发布标签时，在 `forge_tag` 填 `v<版本>-test.<序号>`，例如 `v0.1.26-test.1`，作业在本地检出中创建试装标签。`private` 使用与批准提交一致的发布标签和 `production` 索引，首次作业输出锁的 SHA-256。按原标签、提交和构建号填写批准摘要后，作业直接从持久批次目录复验锁、原件和签名，再制作员工 ZIP。该步骤只从交付环境读取探测地址，上游 Release 访问限于备料步骤。通过校验的员工 ZIP 交付到私有作业的 Artifacts，访问范围由该仓读权限控制。模板只工作在私有仓，实际交付环境和完整签名制品待验。 [受控制包设计](../docs/design/coremail-bundled-activation.md#4-受控配置探测与受管接口) · [GitHub Artifacts 下载权限](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/download-workflow-artifacts)

员工包作业上传原 ZIP，并校验上传回执的 SHA-256。Desktop 作业按本次运行的 Artifact ID 下载，由下载动作核对同一摘要后再解包，复用锁定宿主和 Desktop 制包入口。GitHub 托管作业分别构建 macOS arm64 DMG、Windows x64 NSIS 与便携 ZIP，Linux 两种架构的 DEB 均在 Ubuntu x64 上构建。签验配置由员工制包作业消费。Windows ARM64 员工 Web 只产出员工 ZIP。 [Desktop 制包入口](../docs/plans/2026-11-19-desktop-bundle-packaging.md#40-统一构建与发布流水线贯穿-p1p4)

从同次私有运行取得员工 ZIP 和对应桌面制品，核对 Forge 提交、私版批次、目标、Coremail 制品锁及文件摘要，再附到获准的 Heluo Forge 草稿 Release。交付按固定 Release ID 回读草稿状态和附件摘要。试装与正式批次各用独立草稿，草稿下载只向具备仓库写权限的人员开放。 [草稿权限](https://docs.github.com/en/rest/releases/releases#list-releases)

## Delegra 专家运行时镜像

Delegra 维护 `docker/expert-runtime/` 下的 Dockerfile、Bake、锁文件、测试夹具和冒烟入口。镜像工作流在原生 ARM64 节点验证 17 个发布目标和两个对照目标，仅使用 `expert-images-vMAJOR.MINOR.PATCH` 稳定标签向 `ghcr.io/hrygo/delegra/<target>` 发布。 [镜像源目录与复跑说明](https://github.com/hrygo/Delegra/tree/deploy/docker/expert-runtime) · [Delegra 镜像工作流](https://github.com/hrygo/Delegra/actions/workflows/delegra-expert-images.yml)

Heluo Forge 验证 `expert-images-release.json`，将 `images[].name` 和 OCI 索引 `images[].digest` 拼接为 `name@digest`，用 `images[].platformDigest` 核对 ARM64 manifest。目标提供方的实际配置入口、按摘要调度、取消、回收和回退待验收。 [消费步骤](../docs/design/verification/delegra-runtime-images.md#按摘要选用发布镜像) · [镜像设计](../docs/design/delegra-runtime-images.md) · [issue #394](https://github.com/hrygo/heluo-forge/issues/394)

## 边界

- 优先复用企业现有 registry 与分发通道，不默认自建基础设施。
- 仓库内不保存真实地址、凭据、证书私钥或生产环境的取值；使用占位与外部注入。随包的扩展列表不是取值，写在 `build.json`。
- 部署资产进入仓库前须明确归属、审批人与回滚方式。
- 本目录的存在不代表任何环境已部署；实机与生产验证记录另存门禁证据。
