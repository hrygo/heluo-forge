# Forge PPT 汇报随包技能插件详细设计

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-DESIGN-041 |
| 文档名称 | Forge PPT 汇报随包技能插件详细设计 |
| 版本 | V0.9 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | DSH 平台组（代拟） |
| 负责 | 平台组（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-29 |
| 门禁 | 通用插件壳、构建期资产下载与物化、最小快照加载、员工包与单测通过；真实 `v*` tag 构建与四端实机验收待完成 |
| 模块状态 | 离线实现与合成资产验证完成；真实发布与本机安装待验 |

> 归档本身、其版本与摘要只由发布配置中的私有 Release Asset 指针决定，不写入本仓库源码或文档。
>
> 关联文档：[总体架构](../../architecture/platform-architecture.md)、[逐模块设计索引](../README.md)、[DSH 插件高阶规范](../../engineering/dsh-plugin-conventions.md)、[企业配置声明与读取机制](../../architecture/enterprise-config.md)、[网络区域判定](../../architecture/network-zone.md)。

> **维护归属**：`24.1.1` 是原上游基线；自 `24.1.1.r1` 起由 Heluo 维护分支继续维护，不再接收原上游新版本。之后允许直接修订技能包内容，修订记入包内 `CHANGELOG.md`，不再承诺与 24.1.1 基线逐字节相同。

## 1. 问题、授权边界与结论

该技能此前以用户级技能形式单独安装在用户技能目录，未随员工包分发。这种形态依赖每位员工自行安装、逐机维护，版本无法随员工包统一升级，停用与卸载也没有受管入口。

原版技能拥有者未授权将该技能上架 Skills 市场，仅授权在小原 Work 内预置使用。该授权边界决定了交付形态：技能只随小原 Work 员工包内置交付，不进入技能市场索引，不作为独立技能商品分发，也不提供运行时按需下载入口。

结论：新增 `@heluo/forge-plugin-ppt-report`，按既有 EGM 预置插件模式作为小原 Work 内置插件交付。本仓库只保存通用插件壳；员工包构建时将原版 `.skill` 归档从独立专用私有 GitHub 仓库的 Release Asset 按原路径、原字节注入 `upstream/`，运行时通过 `ctx.skills.registerProvider('ppt-report')` 提供该技能。维护修订只需替换私有 Release Asset 并更新发布配置指针，插件壳与运行时加载代码不携带原版目录清单或改名规则；不再跟随原上游版本。

## 2. 目标用户、场景与验收指标

### 2.1 目标用户与场景

- 新装或升级小原 Work 的员工：无需命令行、Python 虚拟环境或手工安装，就能直接说“帮我做一份……的汇报 PPT”，或从技能列表显式调用本技能。
- 使用 Word、Excel、PDF、Markdown、文本或旧 PPT 的员工：由原版技能脚本读取材料、生成初稿和原生可编辑 PPT。
- 已有同名个人技能的用户：个人技能继续优先于随包版本，可自行保留定制版本。
- 管理员与维护者：通过产物内的 `source.json` 追溯 Release Asset、版本与归档摘要；维护修订只更新私有 Release Asset 与发布配置。
- 仓库与制品安全：本仓库源码、测试、文档与通用界面文案不含原组织专属称谓、真实发布仓库坐标、原版品牌素材或原版归档本身；原版内容只在私有 Release Asset 与受控构建产物中存在。

### 2.2 验收指标（完成判据）

1. **单一技能可用**：运行时 catalog 恰有一个条目，provider id 固定为 `ppt-report`；条目的 `name`、`description`、`metadata.version` 来自注入的 `SKILL.md` 与 `VERSION`；`source: 'bundled'`、`provider: 'ppt-report'`、`rank: 600`；项目（100/200）和用户（400/500）同名技能继续优先。
2. **原版资源可解析**：`resourceBase` 指向包内 `upstream/`，原版 `references/`、`scripts/`、`assets/` 与运行时数据目录按原相对路径可读；provider 只在正文前附加简短运行提示，正文和其余归档文件逐字节保留。
3. **离线可运行**：运行时不联网、不执行 `pip install`、不创建 `.venv`；桌面内置 Python 提供 `python-pptx`、`lxml`、`Pillow`，原版归档自带其脚本所需的其余 Python 依赖与资源，构建期不注入第三方包。
4. **构建期受控下载**：只有 `deploy/build.json` 的 `build.desktopExtensions` 列出 `forge-plugin-ppt-report` 时才消费五个私有构建输入。仓库坐标、资产指针与只读令牌缺失或格式非法时在第一次构建前按路径拒绝且不回显取值。下载资产前，构建子进程携带只读令牌调用 `GET /repos/<owner>/<repo>`（`Accept: application/vnd.github+json`、`redirect: 'manual'`）在字节预算内校验仓库元数据，仅当 HTTP `200` 且 `private === true`（`visibility` 若存在须为 `private`、`full_name` 若存在须与配置仓库一致）时继续下载；日志、错误和路径中均不输出令牌。
5. **原版保真**：归档内所有普通文件按原相对路径、原字节写入物化目录，不新增、删除或改写任何文件；不校验或改写某一版本的文件目录清单、正文、版式规则、品牌素材或原版自带的依赖目录（如 `scripts/fontTools/`）。
6. **最小准入失败即拒绝**：快照根、`SKILL.md` 或 `VERSION` 缺失、根或 `SKILL.md` 为符号链接、frontmatter 缺少合法 `name`/`description`、归档版本与指针不符时，构建或 provider 直接拒绝，不注册残缺技能。
7. **随包交付与停用一致**：员工包在 `deploy/build.json` 的 `build.desktopExtensions` 中列出本插件时构建并随四端交付；停用扩展后 provider 撤销，技能从目录消失，用户个人技能目录不受影响；重新启用后恢复。

### 2.3 非目标

- 不在运行时读取或改写用户技能目录；旧用户级技能由独立的受管清理动作移除，安装器不直接改动用户目录。
- 不上架 Skills 市场、不进入技能市场索引、不对外独立分发，也不通过 `@heluo/forge-plugin-skills-manager`、Nacos 或运行时下载逐项提供该技能；授权范围仅限小原 Work 内置随包使用，任何超出该范围的渠道变化须另行取得拥有者授权。
- 原上游不再作为版本来源；维护修订（`24.1.1.r1` 起）记入包内 `CHANGELOG.md`，不建立名称映射、脱敏替换或目录改名流程。
- 不在运行时运行 `pip install`、创建 `.venv`、探测或安装 LibreOffice、PyMuPDF、`pdftotext` 等可选工具；缺失时按技能规则跳过并如实告知。
- 不把原版 `.skill` 归档、解包快照、真实品牌素材或真实发布摘要提交进本仓库。
- 不新增运行时企业配置命名空间、运行时凭据或远端调用；Release Asset 指针只属于构建输入。

## 3. 约束与设计依据

- **装载形态**：按 [DSH 插件高阶规范 P1](../../engineering/dsh-plugin-conventions.md#31-p1-装载形态先定再谈结构)使用一个 Host bundle，包内补丁层以 `cordis:group` 依赖企业底座。
- **配置**：本插件不接收运行时企业配置。`services/forge-desktop/enterprise-config.mjs` 登记 `{ role: 'ppt-report', package: '@heluo/forge-plugin-ppt-report', zoneKey: false }`，双网通用；`build` 分组登记五个构建输入 `pptReportRepository`、`pptReportAssetId`、`pptReportSha256`、`pptReportVersion` 与 `secrets.pptReportReadToken`，只在列出本插件时消费，不进入员工包配置文件、密钥清单、凭据库或运行时配置。
- **构建**：`deploy/build.json` 的 `build.desktopExtensions` 列出 `forge-plugin-ppt-report`。构建器先生成通用插件壳，再在构建子进程中按发布配置下载并物化原版归档，把 `upstream/**` 与精简 `source.json` 追加进插件归档并重新执行员工包校验。
- **安装后核验**：`scripts/init-enterprise-plugin.mjs` 将 `heluo-ppt-report-gate` / `heluo-ppt-report-skills` 纳入有效配置核验，底座版本不匹配或门禁缺失时按既有事务回滚。
- **P12**：安装、首启和 `apply` 主路径零联网、零外部 CLI 安装、零伴随包准备；全部运行时校验都是本地只读文件操作。
- **凭据边界**：下载使用发布配置 `HELUO_RELEASE_CONFIG` 中的 `common.build.secrets.pptReportReadToken`，建议使用仅授予该私有仓库 `Contents: Read` 的 fine-grained PAT。令牌只经构建子进程环境变量 `PPT_REPORT_ASSET_TOKEN` 交给下载器（本机调试时才回落到 `GH_TOKEN` / `GITHUB_TOKEN`），不进入日志、产物或运行时。
- **私有性边界**：公开仓库的 Release Asset 对所有人可达，不能承载原版归档。构建子进程在下载资产前携带只读令牌调用 `GET /repos/<owner>/<repo>`（`Accept: application/vnd.github+json`、`redirect: 'manual'`）在字节预算内校验仓库元数据，仅当 HTTP `200` 且 `private === true`（`visibility` 若存在须为 `private`、`full_name` 若存在须与配置仓库一致）时继续下载；仓库公开、重定向、限流或元数据异常均 fail-closed 且不发送资产下载请求，避免无鉴权请求受共享构建节点 IP 限流误伤并拦截公开仓库草稿资产。

## 4. 包结构与接口

### 4.1 包内容

`packages/forge-plugin-ppt-report/` 的发布文件为：

- `src/snapshot.mjs`：只读取 `SKILL.md`、`VERSION` 与最小 frontmatter，不依赖原版目录布局，不计算整棵快照摘要，不检查 Markdown 链接或第三方许可文本。
- `src/provider.mjs`：`ppt-report` SkillProvider、动态候选构造、资源基准与简短 DSH 运行提示。
- `src/index.mjs`：纯装配入口；同一 ctx 用 `WeakMap` 幂等注册，`ctx.effect` 与返回的 teardown 撤销 provider。
- `docs/DETAIL.zh.md`、`docs/DETAIL.md`、`locale/zh.json`、`locale/en.json`、`icon.svg`、`README.md`、`LICENSE`。
构建产物中的插件归档额外包含：

- `upstream/`：从私有 Release Asset 原位展开的原版技能目录；原文件按原路径逐字节保留，不追加、覆盖或改写任何文件，脚本运行依赖随原版归档一并展开。
- `source.json`：简化的溯源清单，字段为 `schema`（`heluo-ppt-report-upstream/1`）、`source`（`github-release-asset`）、`assetId`、`version`、`archiveSha256`、`archiveBytes` 与 `skillName`。

源码仓库不含 `upstream/`、`skills/` 或 `source.json`。

### 4.2 Provider 契约

provider 名称固定为 `ppt-report`，候选条目按注入快照动态生成：

```text
provider name: ppt-report
candidate:
  name: <注入 SKILL.md frontmatter 的 name>
  description: <注入 SKILL.md frontmatter 的 description>
  invocation: { modelInvocable: true, userInvocable: true }
  source: bundled
  provider: ppt-report
  rank: 600
  resourceBase: { kind: directory, path: <package>/upstream }
  path: <package>/upstream/SKILL.md
  locator: { skill: <注入的技能名> }
  metadata: { version: <注入 VERSION> }
```

`list()` 只返回该候选；`get()` 接受候选对象、技能名称字符串、`{ name }` 或 `{ locator: { skill } }`，未知名称返回 `undefined`。加载内容由一段简短「DSH 运行提示」、空行与原版正文组成；提示只说明内置 Python、相对路径、用户工作目录、单选工具和可选看图工具的行为，不暴露宿主绝对路径，也不改写正文。

### 4.3 构建期获取、校验与物化

| 键 | 形状 | 说明 |
|---|---|---|
| `common.build.pptReportRepository` | `owner/name` | 承载原版 `.skill` 归档的独立专用私有 GitHub 仓库 |
| `common.build.pptReportAssetId` | 正十进制字符串 | 该仓库 Release 中保存的 `.skill` 文件 ID |
| `common.build.pptReportSha256` | 64 位小写十六进制 | 资产字节的 SHA-256 |
| `common.build.pptReportVersion` | 三段式版本，可带 `.rN` 维护后缀（如 `24.1.1.r2`） | 必须与归档内 `VERSION` 一致 |
| `common.build.secrets.pptReportReadToken` | 非空且不含空白的 GitHub 令牌 | 构建专用只读令牌，建议仅授予该私有仓库 `Contents: Read` 的 fine-grained PAT，不随员工包交付 |

- `scripts/lib/ppt-report-upstream.mjs` 的 `parsePptReportRepository` 与 `parsePptReportArchivePointer` 严格校验坐标和指针字段；`fetch-ppt-report-upstream.mjs` 是构建子进程入口。
- `downloadGithubReleaseAsset` 先携带 `Authorization: Bearer <token>` 调用 `GET /repos/<owner>/<repo>`（`Accept: application/vnd.github+json`、`redirect: 'manual'`）在字节预算内确认仓库为私有，随后带 `Authorization: Bearer <token>` 下载资产。流式读取设置归档上限，HTTP（含限流 `429` 或 `x-ratelimit-remaining: 0` 的 `403`）、网络、令牌与响应体失败均不回显敏感值。
- 解包复用 `scripts/lib/zip-archive.mjs`，拒绝 ZIP64、加密、符号链接、路径穿越、重复路径、绝对路径与 CRC 错误；解压总量、单文件与条目数各有预算。
- 归档允许 `SKILL.md` 位于根目录，或位于唯一顶层目录下。除 ZIP 安全规则外，不按版本硬编码必需目录、文件名、测试路径或缓存路径，也不新增或改写原版文件；`tests/` 等上游目录与原版自带的脚本运行依赖按原路径保留。
- 物化到临时目录后调用 `validateAndLoadPptReportSnapshot` 核对最小技能契约与 `VERSION`，与配置的 `pptReportVersion` 不符即失败；通过后原子 rename 到目标并清理失败临时目录。
- 员工包构建把 `upstream/**` 与 `source.json` 追加进插件归档；员工包校验器将 `@heluo/forge-plugin-ppt-report/upstream/` 视为不可改写的原版内容树，允许其中保留上游测试数据，但其他包或壳内测试文件仍被拒绝。
- 令牌只进入构建子进程环境变量与出包秘密扫描清单，不写入归档、清单、凭据库或运行时配置。

### 4.4 运行时最小准入

`validateAndLoadPptReportSnapshot(skillDir)` 是运行时的唯一加载入口：

- 只要求真实目录 `skillDir`、普通文件 `SKILL.md` 与可读 `VERSION`（无 `VERSION` 时可读取包根 `source.json` 的 `version`）；不依赖原版其他文件、目录或测试夹具。
- `SKILL.md` 必须有合法 YAML frontmatter，`name` 匹配 `[a-z0-9]+(?:-[a-z0-9]+)*`，`description` 非空；支持单行、引号与折叠/字面块标量。
- 解析失败、快照缺失、根或 `SKILL.md` 为符号链接时抛出 `PptReportSnapshotError`，provider 不注册；已经存在的个人或项目同名技能不受影响。

## 5. 装配、构建与升级

1. `cordis.patch.yml` 插入 `heluo-ppt-report-gate` 组，依赖 `forgeEnterpriseBase` 与 `forgeEnterpriseBase@0.1.0`，子行 `heluo-ppt-report-skills` 指向本包。
2. `apply(ctx)` 只做装配：检查 `ctx.skills.registerProvider`，构造 provider 并注册一次；同 Context 重复调用返回既有 teardown；快照校验失败直接抛出。
3. 员工包构建按 `deploy/build.json` 生成通用插件壳；列出本插件时读取五个构建输入，在子进程中下载并物化原版 `.skill`，追加 `upstream/**` 与 `source.json` 后重新验证员工包。
4. `scripts/init-enterprise-plugin.mjs` 要求选中本扩展时存在唯一 `heluo-ppt-report-gate` / `heluo-ppt-report-skills` 组合且底座版本精确匹配；未选中或停用后拒绝残留活动行。
5. 停用或卸载后 provider 撤销，目录不再出现该技能；不触碰用户个人技能目录。重新启用时重新校验并注册。
6. **维护修订发布**：在专用私有 GitHub 仓库的 Release 上传 Heluo 维护分支的 `.skill` 资产，把仓库坐标、asset ID、SHA-256 与版本写入 `HELUO_RELEASE_CONFIG` 的四个 `common.build.pptReport*` 键，并确认 `common.build.secrets.pptReportReadToken` 仍可读取该仓库，再打新的 `v*` tag。维护修订保留原三段式版本号并追加 `.rN` 后缀（如 `24.1.1.r1`、`24.1.1.r2`）；`VERSION`、`SKILL.md` 末尾与 `CHANGELOG.md` 版本号保持一致。不再同步原上游版本；只要新归档仍满足最小 `SKILL.md`/`VERSION` 契约，插件壳与构建逻辑不需要改动；运行依赖由维护分支归档自带。

## 6. 信任边界、风险与缓解

**受信输入**：专用私有 GitHub 仓库 Release 中 Heluo 维护分支的 `.skill` 归档（含其自带的脚本与运行依赖）、本仓库内受审的通用插件壳、发布管理员维护的 `HELUO_RELEASE_CONFIG` 文档（含仓库坐标、资产指针与构建专用只读令牌）。归档摘要与版本校验证明输入与配置一致，不替代对技能内容的安全审阅。

**随包文本是指令来源**：注入的 `SKILL.md` 与资源会作为技能内容被模型读取，和普通技能一样只提供流程指令，不能绕过 DSH 工具权限、用户确认与会话边界。

| 风险 | 缓解 | 残余 |
|---|---|---|
| 公开渠道泄露原版内容 | 原版只存于专用私有仓库 Release Asset；源码、测试和通用壳不含原版归档或真实仓库坐标；下载前携带只读令牌校验目标仓库元数据确认私有（拦截公开仓库及公开仓库草稿资产） | 发布管理员须保证该仓库持续私有并控制访问权限 |
| 构建专用只读令牌泄露到日志、制品或终端 | 令牌只在 `HELUO_RELEASE_CONFIG` 与构建进程内存中；仅经子进程环境变量传给下载器；日志和错误不回显；`assertNoSecretValues` 扫描全部产物；build-only secret 不进入 delivered secrets | 发布管理员须限制 `release-bundle` 环境权限、使用最小权限 PAT 并及时轮换 |
| 私有资产被替换或篡改 | 指针钉住 `assetId` 与 `archiveSha256`；下载后核对摘要、版本、大小和 ZIP 完整性 | 发布管理员须保护 `HELUO_RELEASE_CONFIG` 与私有仓库 |
| 上游升级导致目录布局变化 | 不硬编码文件清单、链接全集或整棵快照摘要；只要求 `SKILL.md`、`VERSION` 与合法的 provider 字段 | 上游若移除 `VERSION` 或改变 frontmatter 契约，需要更新适配器 |
| 原版技能超出授权范围被再分发 | 授权限定为小原 Work 内置随包使用；不进入 Skills 市场、不作为独立技能商品分发；通用壳与仓库保持通用 | 若变更交付渠道、公开范围或用途，须先另行取得拥有者授权并更新设计 |
| Python 环境缺少依赖 | 内置 Python 提供核心依赖；其余脚本运行依赖随原版归档自带，插件壳不注入、不联网安装 | 发布新版归档前须确认依赖已随包；缺失时对应脚本失败并如实提示；可选 LibreOffice/PDF 工具缺失时按技能提示跳过并告知 |
| 缺失或损坏快照导致半注册 | 单一最小加载器；provider 创建失败即不注册；错误码固定 | 需通过升级/重装正确员工包恢复 |
| 安装后门禁缺失或版本错配 | 补丁组双服务精确依赖与安装器有效配置核验 | 真实四端首启/升级仍需实机验收 |

## 7. 失败模式与可重试性

| 场景 | 行为 / 错误码 | 可见结果 | 可重试 |
|---|---|---|---|
| 列出插件但缺少构建输入 | `CONFIG_INVALID`，点名五个 `common.build.*pptReport*` 路径 | 第一次构建前中止；不回显取值 | 补齐文档后重跑 |
| 仓库坐标或指针形状非法 | `PPT_REPORT_POINTER_INVALID` 包装为 `CONFIG_INVALID`，按字段路径报错 | 第一次构建前中止；不回显原值 | 修正坐标或指针后重跑 |
| 资产所在仓库公开或私有性无法确认（含重定向、限流、元数据异常） | `PPT_REPORT_DOWNLOAD_FAILED` → `PPT_REPORT_UPSTREAM_FAILED`（限流响应额外标注 `rate limited`） | 不发送资产下载请求，不输出令牌或响应体 | 将资产放到专用私有仓库 Release 或等待限流配额恢复后重跑 |
| 令牌缺失、过期、无权限或 HTTP 失败 | `PPT_REPORT_DOWNLOAD_FAILED` → `PPT_REPORT_UPSTREAM_FAILED` | 构建中止；不输出令牌或响应体 | 修复权限、网络或令牌后重跑 |
| 摘要不符、归档超限、ZIP64/加密/链接/穿越/重复路径 | `PPT_REPORT_ARCHIVE_INVALID` → `PPT_REPORT_UPSTREAM_FAILED` | 构建中止；不留 staging 或半成品 | 核对资产与指针后重跑 |
| 缺 `SKILL.md`、缺 `VERSION`、frontmatter 非法或版本不符 | `PPT_REPORT_VALIDATION_FAILED` → `PPT_REPORT_UPSTREAM_FAILED` | 构建中止；清理临时目录 | 修复归档或配置后重跑 |
| 运行时快照不存在或不是真实目录 | `PPT_REPORT_SNAPSHOT_MISSING` / `PPT_REPORT_SNAPSHOT_INVALID` | provider 不注册 | 重装或修复员工包 |
| 运行时 `SKILL.md` 非法或 frontmatter 损坏 | `PPT_REPORT_FRONTMATTER_INVALID` / `PPT_REPORT_SNAPSHOT_INVALID` | provider 不注册 | 修复归档后重新构建/安装 |
| 可选看图或 PDF 工具缺失 | 技能提示跳过对应可选检查 | 仍可生成并交付 PPT | 安装工具后由用户主动重跑 |

## 8. 验证矩阵与实现记录

| 层级 | 覆盖范围 | 入口 |
|---|---|---|
| 插件壳单测 | 最小快照加载、frontmatter、动态 provider、资源基准、装配幂等与 teardown、包形状与变异反证 | `node --test packages/forge-plugin-ppt-report/test/*.test.mjs` |
| 构建期资产模块 | 仓库坐标与指针严格校验、带令牌仓库元数据私有性校验与限流区分、带令牌下载、大小预算、令牌与响应体不回显、逐字节解包与保真、source.json、ZIP 安全拒绝与 CLI 失败 | `node --test tests/ppt-report-upstream.test.mjs` |
| 员工包与安装器 | `deploy/build.json` 登记、合成 Release Asset 物化进插件归档、原版树保留、令牌不进入归档/清单、未列出时不消费输入、安装后门禁、发布配置与文档门禁 | `node --test tests/build-employee-package.test.mjs tests/build-employee-package/extensions-and-config.test.mjs tests/env-contract.test.mjs tests/bundle-verify.test.mjs tests/init-enterprise-plugin.test.mjs tests/upload-draft-release.test.mjs` |
| 全仓 | 格式、文档、技能、依赖、全部单测 | `pnpm check` |

### 实现与验证记录

- 插件壳最小加载、provider 与装配测试通过；原版目录布局不参与运行时校验。
- 构建期资产模块与员工包合成测试通过：带令牌仓库元数据私有性校验（含限流诊断与公开/异常 fail-closed）、下载、SHA-256/版本校验、原文件逐字节保留且无额外新增、source.json 与 ZIP 安全拒绝均已覆盖。
- `pnpm check:static`、`sensitive-scan/verify.mjs` 与托管 CI 必需检查作为交付门禁执行；真实 `v*` tag 构建与四端安装验收待发布环境执行。

## 9. 未决事项与最迟处理门禁

| 问题 | 需要谁 | 影响 | 最迟处理（门禁） |
|---|---|---|---|
| 维护专用私有仓库中的维护分支 Release Asset 与 `HELUO_RELEASE_CONFIG` 五个构建输入 | 发布管理员 | 员工包能否构建并注入维护分支技能 | 每次维护修订发布或轮换只读令牌前 |
| 保持授权边界：仅小原 Work 内置随包使用，不上架 Skills 市场 | 项目负责人与发布管理员 | 超出授权范围的渠道变化可能构成未授权再分发 | 每次改变交付渠道、公开范围或用途前 |
| 四端真实员工包首启、升级、停用与重启用 | 发布验收负责人 | 能否宣称已在目标终端可用 | 正式 `v*` tag 发布前 |
| 维护修订发布（新资产、指针更新、依赖或 frontmatter 变化） | 维护者 | 维护分支能否无壳改动升级 | 每次维护修订发布前 |
| 维护分支归档自带脚本运行依赖核对（如 `fontTools`） | 维护者 | 离线渲染能否继续运行 | 每次维护修订发布与真实员工包构建前 |
