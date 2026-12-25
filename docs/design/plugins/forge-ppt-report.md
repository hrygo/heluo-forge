# Forge PPT 汇报随包技能插件详细设计

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-DESIGN-040 |
| 文档名称 | Forge PPT 汇报随包技能插件详细设计 |
| 版本 | V0.5 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | DSH 平台组（代拟） |
| 负责 | 平台组（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-25 |
| 门禁 | 通用插件壳、构建期资产下载与物化、注入后快照准入、员工包与 P10 单测通过；真实私有 Release Asset 与真实 `v*` tag 构建及四端实机验收待完成 |
| 模块状态 | 离线实现与合成资产验证完成；真实发布与本机安装待验 |

> 本设计依据用户提供的原始 `.skill` 归档和 DSH `0.3.0-rc.2` 的 `skills.registerProvider` 契约。归档本身、其版本与摘要只由发布配置中的私有 Release Asset 指针决定，不写入本仓库源码或文档。
>
> 关联文档：[总体架构](../../architecture/platform-architecture.md)、[逐模块设计索引](../README.md)、[DSH 插件高阶规范](../../engineering/dsh-plugin-conventions.md)、[企业配置声明与读取机制](../../architecture/enterprise-config.md)、[网络区域判定](../../architecture/network-zone.md)。

## 1. 问题、依据与结论

该技能此前以用户级技能形式单独安装在用户技能目录，未随员工包分发。这种形态依赖每位员工自行安装、逐机维护，版本无法随员工包统一升级，停用与卸载也没有受管入口。

原版技能拥有者未授权将该技能上架 Skills 市场，仅授权在小原 Work 内预置使用。该授权边界决定了交付形态：技能只随小原 Work 员工包内置交付，不进入技能市场索引，不作为独立技能商品分发，也不提供运行时按需下载入口。

结论：新增 `@heluo/forge-plugin-ppt-report`，按既有 EGM 预置插件模式作为小原 Work 内置插件交付，但本仓库只保存**完全通用的插件壳**。原始 `.skill` 归档保存在独立专用私有 GitHub 仓库的 Release Asset 中，不进入本仓库源码、Git 历史或运行时配置；员工包构建时按发布配置文档中的仓库坐标、紧凑指针与构建专用只读令牌下载该资产，核对 SHA-256、大小与版本后注入插件归档，最终产物保留原版内容（不混淆、不脱敏、不改写工作流）。

运行时通过 `ctx.skills.registerProvider('ppt-report')` 注册一个 provider；技能条目的名称、描述与版本从注入的 `SKILL.md` 与 `VERSION` 动态读取。provider 在正文前附加简洁的 DSH 运行适配提示；不修改 DSH 本体，不向 `~/.agents/skills` 或 `~/.dsh/skills` 复制文件，不新增运行时网络调用或运行时配置键。原版升级只需向专用私有仓库上传新的 Release Asset，并更新发布配置中的 `common.build.pptReportRepository`、`common.build.pptReportAssetId`、`common.build.pptReportSha256`、`common.build.pptReportVersion` 与 `common.build.secrets.pptReportReadToken`，插件壳源码不变。

## 2. 目标用户、场景与验收指标

### 2.1 目标用户与场景

- 新装或升级小原 Work 的员工：无需命令行、Python 虚拟环境或手工安装，就能直接说“帮我做一份……的汇报 PPT”，或从技能列表显式调用本技能。
- 使用 Word、Excel、PDF、Markdown、文本或旧 PPT 的员工：由技能脚本读取材料、生成初稿和原生可编辑 PPT。
- 已有同名个人技能的用户：个人技能继续优先于随包版本，可自行保留定制版本。
- 管理员与维护者：通过产物内的 `source.json` 追溯 Release Asset、版本与快照摘要；原版在独立专用私有仓库管理，通过替换该仓库的 Release Asset 与发布配置指针即可升级，无需修改或重新评审插件壳。
- 仓库与制品安全：本仓库源码、测试夹具、文档与 shell 界面不含原组织专属称谓、品牌标识、真实网址或原版素材；原版只存在于专用私有仓库的 Release Asset 与受控构建产物中。

### 2.2 验收指标（完成判据）

1. **单一技能可用**：运行时 catalog 恰有一个条目，provider id 固定为 `ppt-report`；条目的 `name`、`description`、`metadata.version` 来自注入的 `SKILL.md` 与 `VERSION`；`source: 'bundled'`、`provider: 'ppt-report'`、`rank: 600`；项目（100/200）和用户（400/500）同名技能继续优先。
2. **资源可解析**：`resourceBase` 指向包内 `upstream/`，`references/`、`scripts/`、`assets/`、`tests/fixtures/` 可由技能正文相对路径读取；provider 在正文前附加运行适配提示，正文本身逐字保留。
3. **离线可运行**：运行时不需要联网或执行 `pip install`；桌面内置 Python 提供 `python-pptx`、`lxml`、`Pillow`，注入的 `scripts/fontTools/` 提供 fontTools 4.66.1 最小 MIT 运行子集，不创建 `.venv`。
4. **损坏即拒绝**：快照缺失、必需文件缺失、符号链接、非 `tests/fixtures/` 的测试或缓存目录、非法 frontmatter、越界或断链、版本不符、fontTools 漂移、`source.json` 摘要不符时，provider 创建失败且不注册残缺技能。
5. **构建期资产受控**：只有 `deploy/build.json` 的 `build.desktopExtensions` 列出 `forge-plugin-ppt-report` 时才消费私有资产。仓库坐标、资产指针与只读令牌共五个构建输入缺失或格式非法时，在第一次构建前按路径拒绝且不回显取值。下载前先按配置的仓库坐标匿名确认资产不可公开访问；确认后仅由构建子进程携带发布配置中的只读令牌下载，令牌不回显在日志、错误或产物中，并核对 SHA-256、大小与版本。公开可达或无法确认私有性时直接失败。解包拒绝路径穿越、符号链接、重复路径、加密、ZIP64 与超限归档；失败信息不包含令牌或响应体。
6. **原版保真与增量适配**：归档里的每一个文件逐字节注入，技能名称、正文、版式规则、相对路径与品牌素材保持不变；唯一构建适配是额外注入 `third_party/fontTools/` 到 `scripts/fontTools/`，不改动归档内已有文件，并记入产物 `source.json` 的 `adaptations`。`tests/fixtures/` 作为原版运行时数据原位保留，员工包校验器只对 `@heluo/forge-plugin-ppt-report` 的 `upstream/tests/fixtures/` 放行，其他测试目录仍拒绝。
7. **壳与仓库脱敏**：仓库源码、测试、文档与随包 shell 界面不包含原组织专属称谓、原版品牌素材或真实发布资产本身；原版升级不改变插件壳与 `source.json` 校验逻辑（除非上游布局变化）。
8. **随包交付与停用一致**：员工包在 `deploy/build.json` 的 `build.desktopExtensions` 中列出本插件时构建并随四端交付；停用扩展后 provider 撤销，技能从目录消失，用户个人技能目录不受影响；重新启用后恢复。

### 2.3 非目标

- 不在运行时读取或改写用户技能目录；旧用户级技能由独立的受管清理动作移除，安装器不直接改动用户目录。
- 不上架 Skills 市场、不进入技能市场索引、不对外独立分发，也不通过 `@heluo/forge-plugin-skills-manager`、Nacos 或运行时下载逐项提供该技能；授权范围仅限小原 Work 内置随包使用，任何超出该范围的渠道变化须另行取得拥有者授权。
- 不在运行期运行 `pip install`、创建 `.venv`、探测或安装 LibreOffice、PyMuPDF、`pdftotext` 等可选工具；缺失时按技能规则跳过并如实告知。
- 不混淆、不脱敏、不改写原版技能的正文、版式逻辑或品牌素材；归档文件逐字节注入，只允许离线依赖所需的增量 fontTools 注入。
- 不把原版 `.skill` 归档、解包快照、真实品牌素材或真实发布摘要提交进本仓库。
- 不新增运行时企业配置命名空间、运行时凭据或远端调用；Release Asset 指针只属于构建输入。

## 3. 约束与设计依据

- **装载形态**：按 [DSH 插件高阶规范 P1](../../engineering/dsh-plugin-conventions.md#31-p1-装载形态先定再谈结构)使用一个 Host bundle，包内补丁层以 `cordis:group` 依赖企业底座。
- **配置**：本插件不接收运行时企业配置。`services/forge-desktop/enterprise-config.mjs` 的 `DESKTOP_EXTENSIONS` 登记 `{ role: 'ppt-report', package: '@heluo/forge-plugin-ppt-report', zoneKey: false }`，双网通用，无区域键；`inject` 只要求实际使用的 `skills` 服务。同一声明在 `build` 分组登记四个私有构建输入 `pptReportRepository`、`pptReportAssetId`、`pptReportSha256`、`pptReportVersion` 与一个构建专用密钥 `secrets.pptReportReadToken`，只在列出本插件时消费；它们不进入员工包配置文件、密钥清单、凭据库或运行时配置。
- **构建**：`deploy/build.json` 的 `build.desktopExtensions` 列出 `forge-plugin-ppt-report`，员工包把它构建一次并随现有桌面扩展通道交付。构建器先按既有 `buildBundle` 生成通用插件壳，再按发布配置从专用私有仓库下载并物化 Release Asset，把 `upstream/**` 与 `source.json` 追加进插件归档，最后重新执行既有归档校验。
- **安装后核验**：`scripts/init-enterprise-plugin.mjs` 把 `heluo-ppt-report-gate` / `heluo-ppt-report-skills` 纳入有效配置核验，底座版本不匹配或门禁缺失时按既有事务回滚。
- **P12**：安装、首启和 `apply` 主路径零联网、零外部 CLI 安装、零伴随包准备；全部运行时校验都是本地只读文件操作。构建期下载只发生在员工包构建作业中。
- **凭据边界**：原版资产位于独立专用私有仓库，工作流自带的 `github.token` 不能跨仓库读取；下载使用发布配置 `HELUO_RELEASE_CONFIG` 中的 `common.build.secrets.pptReportReadToken`，建议使用仅授予该私有仓库 `Contents: Read` 的 fine-grained PAT。令牌只经构建子进程环境变量 `PPT_REPORT_ASSET_TOKEN` 交给下载器（本机调试时才回落到 `GH_TOKEN` / `GITHUB_TOKEN`）；构建日志与错误不回显原值，出包前 `assertNoSecretValues` 确认它未进入任何产物，员工包不携带令牌或运行时引用。
- **私有性边界**：公开仓库里已发布 Release 的资产对所有人可达，不能作为私有资产。资产必须位于专用私有 GitHub 仓库的 Release；构建器在携带令牌下载前按 `common.build.pptReportRepository` 指定的仓库匿名请求该资产，只有返回 404 才继续，公开可达或无法确认即 fail-closed。工作流所在仓库的 `GITHUB_REPOSITORY` 不参与资产定位。

## 4. 包结构与接口

### 4.1 包内容

`packages/forge-plugin-ppt-report/` 的发布文件为：

- `src/snapshot.mjs`：注入快照校验与加载、frontmatter 解析、相对 Markdown 链接检查、fontTools 与 `source.json` 校验、快照摘要计算。
- `src/provider.mjs`：`ppt-report` SkillProvider、动态候选构造、调用策略与适配提示。
- `src/index.mjs`：纯装配入口；同一 ctx 用 `WeakMap` 幂等注册，`ctx.effect` 与返回的 teardown 撤销 provider。
- `docs/dsh-adapter.md`、`docs/DETAIL.zh.md`、`docs/DETAIL.md`、`locale/zh.json`、`locale/en.json`、`icon.svg`、`README.md`、`LICENSE`。
- `third_party/fontTools/`：fontTools 4.66.1 最小 MIT 运行子集，仅作为构建输入存在，不进 `package.json` 的 `files`，不随通用插件壳发布。

构建产物中的插件归档额外包含：

- `upstream/`：从私有 Release Asset 原位展开的原版技能目录（含原样保留的 `tests/fixtures/` 与增量注入的 `scripts/fontTools/`）。
- `source.json`：Release Asset 与注入后快照的溯源清单，schema 为 `heluo-ppt-report-upstream/1`。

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

`list()` 只返回该候选；`get()` 接受候选对象、技能名称字符串、`{ name }` 或 `{ locator: { skill } }`，未知名称返回 `undefined`。加载内容为「DSH Runtime Adapter Notice + 空行 + 注入正文」，适配提示说明相对路径基准、内置 Python 获取方式、禁止联网补依赖、注入的 fontTools 子集、可选工具缺失的处理与 `ask_user_question` 单选映射，不暴露宿主绝对路径或仓库内原版名称。

### 4.3 构建期获取、校验与物化

专用私有仓库的坐标、Release Asset 指针与构建专用只读令牌保存在发布配置文档 `common.build` 段：

| 键 | 形状 | 说明 |
|---|---|---|
| `common.build.pptReportRepository` | `owner/name` | 承载原版 `.skill` 归档的独立专用私有 GitHub 仓库 |
| `common.build.pptReportAssetId` | 正十进制字符串 | 该仓库 Release 中保存的 `.skill` 文件 ID |
| `common.build.pptReportSha256` | 64 位小写十六进制 | 资产字节的 SHA-256 |
| `common.build.pptReportVersion` | 三段式版本字符串 | 必须与归档内 `VERSION` 一致 |
| `common.build.secrets.pptReportReadToken` | 非空且不含空白的 GitHub 令牌 | 构建专用只读令牌，建议仅授予该私有仓库 `Contents: Read` 的 fine-grained PAT，不随员工包交付 |

- `scripts/lib/ppt-report-upstream.mjs` 的 `parsePptReportArchivePointer` 只接受恰好 `assetId`、`sha256`、`version` 三个字段；`parsePptReportRepository` 只接受 `owner/name`；缺失、额外字段或类型不符按字段拒绝。
- `downloadGithubReleaseAsset` 先匿名请求 `GET https://api.github.com/repos/<pptReportRepository>/releases/assets/<assetId>`（`Accept: application/octet-stream`、`redirect: manual`）：只有返回 404 才视为私有仓库中的资产；2xx/3xx 判定为公开可达并拒绝，其余状态或网络错误判定为无法确认并拒绝。确认后再带 `Authorization: Bearer <token>` 与 API 版本头下载；令牌取自构建子进程的 `PPT_REPORT_ASSET_TOKEN`，由发布配置中的 `common.build.secrets.pptReportReadToken` 给出。响应正文按上限流式读取；HTTP 错误、网络错误与超限只报告状态类别或预算，不回显令牌或响应体。
- 归档预算：压缩包 32 MiB、解压总量 128 MiB、单文件 32 MiB、条目 2048。解包复用 `scripts/lib/zip-archive.mjs`，拒绝 ZIP64、加密、符号链接、路径穿越、绝对路径、重复路径、非普通文件与 CRC 不符。
- 归档可以有唯一顶层目录（原版 `.skill` 的布局），也可以把 `SKILL.md` 放在根。解包时拒绝禁止的路径段（`.git`、`.venv`、`__pycache__`、`coverage`、`node_modules`、`test` 与 `tests/fixtures/` 之外的 `tests`）与禁止文件（`.DS_Store`、`.pyc`、`*.test.*`）。
- 归档内所有文件按原路径、原字节写入物化目录，不移动目录、不改写文本；原版运行时数据 `tests/fixtures/` 原位保留。员工包校验器只在根包名为 `@heluo/forge-plugin-ppt-report` 时，对 `upstream/tests/fixtures/` 放行 `test/tests` 路径规则；`upstream/tests/` 下其他路径与任何 `*.test.*` 文件仍按构建失败拒绝。
- 归档不得自带 `scripts/fontTools/`；构建器把仓库 `third_party/fontTools/`（fontTools 4.66.1，MIT）注入为 `scripts/fontTools/`，拒绝符号链接、非普通文件与禁止目录。
- 物化到临时目录后调用 `validateAndLoadPptReportSnapshot(requireSourceManifest: false)` 做完整准入，并核对 `VERSION` 与指针版本一致；通过后生成 `source.json` 并以同目录原子 rename 落位，失败时清理临时目录。
- `source.json` 记录：`schema`、`source: 'github-release-asset'`、`assetId`、`version`、`archiveSha256`、`archiveBytes`、`skillName`、`bundleSha256`、`bundledFiles`、`bundledBytes`、`fontTools: { version, license: 'MIT', path: 'scripts/fontTools' }`、`adaptations`。
- `scripts/fetch-ppt-report-upstream.mjs` 是构建子进程入口：从标准输入读取 `pointer`、`repository`、目标目录与 `fontToolsDir`，从 `PPT_REPORT_ASSET_TOKEN` 读取令牌（本机调试时才回落到 `GH_TOKEN` / `GITHUB_TOKEN`），向标准输出写 provenance JSON；失败以稳定的 `PPT_REPORT_*` 错误码退出且不打印令牌或归档正文。
- `scripts/build-employee-package.mjs` 在列出本插件时要求五个构建输入齐全：`buildInputsOfDocument` 解析并校验仓库坐标、指针与只读令牌，`buildDesktopExtension` 把仓库坐标、指针与令牌交给物化子进程，把 `upstream/**` 与 `source.json` 追加进 tarball，在员工包清单的插件行写入 `upstream: { source, assetId, version, archiveSha256 }`，并对最终 tarball 重新执行 `verifyBundle`。令牌同时临时进入构建进程的产物泄漏检查值列表；它不写入任何 tarball、清单、配置文件、凭据库或运行时配置。未列出本插件时，文档里出现的五个构建输入进入 `undelivered`，不报错。

### 4.4 运行时快照准入

`validateAndLoadPptReportSnapshot(skillDir, { requireSourceManifest = true, sourceManifestPath })` 是运行时的唯一准入器：

- 必需目录：`agents`、`assets`（含 `brand`、`icons`、`themes`）、`references`、`scripts`、`scripts/fontTools`、`tests`、`tests/fixtures`。
- 必需文件：`SKILL.md`、`VERSION`、`CHANGELOG.md`、`AUTHORS`、`requirements.txt`、`agents/openai.yaml`、`assets/brand/brand-profile.json`、`assets/brand/manifest.json`、`assets/icons/icons.json`、`references/runtime.md`、`references/quick.md`、`references/brand-baseline.md`、`references/storylines.md`、`scripts/render_deck.py`、`scripts/read_source.py`、`scripts/read_ppt.py`、`scripts/versions.py`、`scripts/fontTools/__init__.py`、`scripts/fontTools/LICENSE`、`tests/fixtures/compatibility.json`、`tests/fixtures/components.json`、`tests/fixtures/data-display.json`、`tests/fixtures/brand-pages.json`。
- 禁止符号链接、非普通文件、`.git`、`.venv`、`__pycache__`、`coverage`、`node_modules`、`test` 与除 `tests/fixtures/` 运行时数据树之外的 `tests` 路径、`.DS_Store`、`.pyc` 与 `*.test.*` 文件。
- `SKILL.md` 必须有合法 YAML frontmatter：`name` 匹配 `[a-z0-9]+(?:-[a-z0-9]+)*`（最长 64），`description` 非空且最长 1024；支持折叠/字面块与一层嵌套映射。
- 所有 Markdown 相对链接必须留在技能根内且存在；忽略代码块、内联代码、URL、锚点、绝对路径、`~` 路径与模板占位。
- `scripts/fontTools/__init__.py` 必须声明版本 `4.66.1`，`LICENSE` 必须包含 MIT 许可与版权人；否则报 `PPT_REPORT_VENDOR_INVALID`。
- 默认读取 `dirname(snapshotDir)/source.json`：schema、`source`、`assetId`、`version`、`skillName`、`archiveSha256`、`archiveBytes`、`bundleSha256`、`bundledFiles`、`bundledBytes`、`fontTools` 与 `adaptations` 必须自洽，并与实际文件摘要一致；否则报 `PPT_REPORT_SOURCE_INVALID`。

## 5. 装配、构建与升级

1. `cordis.patch.yml` 插入 `heluo-ppt-report-gate` 组，同时声明 `forgeEnterpriseBase` 与 `forgeEnterpriseBase@0.1.0`（打包后由构建脚本改写为精确底座版本）依赖，子行 `heluo-ppt-report-skills` 指向本包。
2. `apply(ctx)` 只做装配：检查 `ctx.skills.registerProvider` 可用，构造 provider，注册一次；同一 ctx 重复调用返回既有 teardown。provider 校验失败直接抛出，不注册空条目。
3. 员工包构建按 `deploy/build.json` 的列表调用 `buildBundle` 打包通用插件壳；列表包含本插件时从发布配置文档读取五个构建输入（仓库坐标、三个指针与只读令牌），从专用私有仓库下载并物化 Release Asset，把 `upstream/**` 与 `source.json` 追加进插件归档并重新校验。安装器与桌面壳通过既有扩展清单交付、暂存和安装。`build.disabledExtensions` 可禁用本扩展，行为与其他独立扩展一致。
4. `scripts/init-enterprise-plugin.mjs` 的有效配置核验要求：选中本扩展时存在唯一 `heluo-ppt-report-gate` / `heluo-ppt-report-skills` 组合且底座版本精确匹配；未选中或已停用时拒绝残留活动行。升级、回滚和同版退役复用既有 `installFoundation` 事务。
5. 停用或卸载后 provider 撤销，目录不再出现该技能；不触碰用户个人技能目录。重新启用时重新校验快照并注册。
6. **原版升级**：在专用私有 GitHub 仓库的 Release 中上传新的 `.skill` 资产，把仓库坐标、asset ID、SHA-256 与版本写入 `HELUO_RELEASE_CONFIG` 的四个 `common.build.pptReport*` 键，并确认 `common.build.secrets.pptReportReadToken` 仍可读取该仓库，再打新的 `v*` tag。通用插件壳、员工包构建逻辑与运行时准入通常无需改动；若新版本改变了必需文件/目录布局或 fontTools 需求，维护者更新 `src/snapshot.mjs`、`third_party/fontTools/` 与测试后随普通 PR 合入。

## 6. 信任边界、风险与缓解

**受信输入**：专用私有 GitHub 仓库 Release 中的原始 `.skill` 归档、本仓库内受审的通用插件壳源码与 fontTools 最小 MIT 子集、发布管理员维护的 `HELUO_RELEASE_CONFIG` 文档（含仓库坐标、资产指针与构建专用只读令牌）。结构校验证明路径、版本、许可、摘要与指针一致，不等于对原版技能文本做过完整安全审阅。

**随包文本是指令来源**：注入的 `SKILL.md`、`references/`、`agents/` 会被模型读取。它们与普通技能一样只提供流程指令，不能绕过 DSH 的工具权限、用户确认和会话边界；维护者仍应像审查第三方依赖一样审查每一次上传的原版资产。

| 风险 | 缓解 | 残余 |
|---|---|---|
| 源码或通用壳泄露组织称谓、品牌素材或原版网址 | 仓库只保留通用壳、合成测试夹具与 fontTools 子集；原版只从私有 Release Asset 注入；壳文案不写原版名称 | 构建产物与 Release Asset 本身仍是受控敏感资产，需限制仓库与 Release 可见性 |
| 公开仓库的已发布 Release 暴露原版资产 | 原版资产放在专用私有 GitHub 仓库的 Release；下载前按配置的仓库坐标匿名探测要求 404，2xx/3xx 直接拒绝，无法确认也拒绝 | 发布管理员须保证该仓库保持私有、资产不被公开转载，并保管好只读令牌 |
| 构建专用只读令牌泄露到日志、制品或终端 | 令牌只在 `HELUO_RELEASE_CONFIG` 与构建进程内存中；仅经子进程环境变量传给下载器；日志与错误不回显；`assertNoSecretValues` 扫描全部产物；build-only secret 不进入 delivered secrets、员工包、凭据库或运行时配置 | 发布管理员须限制 `release-bundle` 环境权限、使用最小权限 fine-grained PAT 并及时轮换 |
| 私有资产被替换或篡改 | 指针钉住 `assetId` 与 `archiveSha256`；下载后先核对摘要、再解包；版本与大小、条目均有上限 | 发布管理员需确保 `HELUO_RELEASE_CONFIG` 只保存在受 GitHub 环境保护的环境 Secret 中 |
| 上游升级导致布局漂移 | `VERSION`、`archiveSha256` 与完整快照准入校验；缺文件、断链、禁止目录立即失败 | 上游布局变更时需更新准入器与测试，并按普通 PR 评审 |
| 个人安装与随包版本漂移 | 包内固定版本与 `source.json` 摘要；不读取用户技能目录；rank 600 允许个人同名覆盖 | 用户主动保留的个人同名技能仍可覆盖，符合预期 |
| 缺失或损坏快照导致半注册 | 单一加载校验器；provider 创建失败即不注册；错误码固定 | 需通过升级/重装正确员工包恢复 |
| 构建机无权限读取私有资产 | 下载失败以 `PPT_REPORT_UPSTREAM_FAILED` 中止构建，不回显令牌或响应体 | 发布管理员需为专用私有仓库签发仅 `Contents: Read` 的 fine-grained PAT 并写入 `HELUO_RELEASE_CONFIG`，核对仓库坐标与资产 ID |
| Python 环境缺少依赖 | 内置 Python 已有三项核心依赖；fontTools 随构建注入；不联网安装 | 可选 LibreOffice/PDF 工具缺失时需按提示跳过并告知 |
| 原版技能超出授权范围被再分发 | 授权限定为小原 Work 内置随包使用；原版只从专用私有 Release Asset 注入受控员工包，不上架 Skills 市场、不作为独立技能商品分发；通用壳与仓库保持脱敏 | 若变更交付渠道、公开范围或用途，须先另行取得拥有者授权并更新设计与门禁 |
| 模型自动调用与用户预期不一致 | `description` 来自原版技能声明，策略设为双可调用；个人/项目同名技能优先 | 若后续改变调用策略需评审并更新测试 |
| 安装后门禁缺失或版本错配 | 补丁组双服务精确依赖 + 安装器有效配置核验 | 真实四端首启/升级仍需实机验收 |

## 7. 失败模式与可重试性

| 场景 | 行为 / 错误码 | 可见结果 | 可重试 |
|---|---|---|---|
| 列出插件但缺少构建输入 | `CONFIG_INVALID`，点名 `common.build.pptReportRepository`、`common.build.pptReportAssetId`、`common.build.pptReportSha256`、`common.build.pptReportVersion`、`common.build.secrets.pptReportReadToken` 中缺失的路径 | 第一次构建前中止；不回显取值 | 补齐文档后重跑 |
| 仓库坐标或指针字段形状非法 | `PPT_REPORT_POINTER_INVALID` 包装为 `CONFIG_INVALID` 并点名 `common.build.pptReportRepository` 或对应字段路径 | 第一次构建前中止；不回显原值 | 修正仓库坐标或指针后重跑 |
| 未列出插件但文档带这些构建输入 | 记入 `undelivered`，不消费 | 员工包不含本插件，不报错 | 需要时在 `deploy/build.json` 列出插件 |
| 资产公开可达或私有性无法确认 | `PPT_REPORT_DOWNLOAD_FAILED` → `PPT_REPORT_UPSTREAM_FAILED` | 匿名探测后中止，不发送带令牌的下载请求 | 将资产放到专用私有仓库的 Release，并核对仓库可见性与配置坐标后重跑 |
| 令牌缺失或过期、无权限、下载失败、HTTP 非 2xx | `PPT_REPORT_DOWNLOAD_FAILED` → `PPT_REPORT_UPSTREAM_FAILED` | 构建中止；消息不含令牌或响应体 | 修复网络、仓库权限或只读令牌后重跑 |
| 摘要不符、归档超限、ZIP64/加密/链接/穿越/重复路径、多顶层目录 | `PPT_REPORT_ARCHIVE_INVALID` → `PPT_REPORT_UPSTREAM_FAILED` | 构建中止；不留下快照或 staging | 核对资产与指针后重跑 |
| 归档夹带 `tests/fixtures/` 之外的测试路径或 `*.test.*` 文件 | `PPT_REPORT_ARCHIVE_INVALID` 或 `PPT_REPORT_SNAPSHOT_INVALID` | 构建中止或 provider 不注册 | 移除违规文件后重新构建 |
| 归档缺必需文件/目录、断链、VERSION 与指针不符 | `PPT_REPORT_VALIDATION_FAILED`，details 带 `snapshotCode` | 构建中止；不留下快照 | 修复输入后重新构建 |
| 包内快照目录不存在 | `PPT_REPORT_SNAPSHOT_MISSING` | provider 不注册 | 重装/升级正确员工包 |
| 结构缺失、符号链接、非法测试/缓存目录、版本不符 | `PPT_REPORT_SNAPSHOT_INVALID` | provider 不注册 | 修复输入后重新构建/安装 |
| frontmatter 缺失或名称不符 | `PPT_REPORT_FRONTMATTER_INVALID` | provider 不注册 | 修复注入的技能文件 |
| 相对 Markdown 链接断链或越界 | `PPT_REPORT_BROKEN_LINK` | provider 不注册 | 修复链接或资源 |
| fontTools 版本或许可漂移 | `PPT_REPORT_VENDOR_INVALID` | provider 不注册 | 重新注入正确 MIT 子集 |
| `source.json` 版本、摘要、文件数/字节数不符 | `PPT_REPORT_SOURCE_INVALID` | provider 不注册 | 重新生成并复核溯源清单 |
| DSH 适配手册缺失 | `PPT_REPORT_SNAPSHOT_INVALID` | provider 不注册 | 修复包内容 |
| 安装后门禁缺失或底座版本错配 | `VERIFY_FAILED` | 按现有安装事务回滚 | 修正有效配置或员工包后重跑 |
| 可选看图/PDF 工具缺失 | 技能提示跳过对应可选检查 | 仍可生成并交付 PPT | 安装工具后由用户主动重跑 |

上表中的 `PPT_REPORT_DOWNLOAD_FAILED`、`PPT_REPORT_ARCHIVE_INVALID`、`PPT_REPORT_VALIDATION_FAILED` 等在员工包构建链路中统一包装为 `EmployeePackageError`（`PPT_REPORT_UPSTREAM_FAILED`），保持失败即不留半成品。

## 8. 验证矩阵与可复跑证据

| 层级 | 覆盖范围 | 入口 |
|---|---|---|
| 插件壳单测 | 动态快照结构/断链/溯源、fontTools 校验、frontmatter、provider 动态名称与资源基准、装配幂等与 teardown、P10 与包形状、变异反证 | `node --test packages/forge-plugin-ppt-report/test/*.test.mjs` |
| 构建期资产模块 | 仓库坐标与指针严格字段、匿名私有性探测、按配置仓库跨仓下载 URL/头与大小上限、令牌与响应体不回显、摘要/版本/目标校验、原文件逐字节保留、`tests/fixtures/` 门禁例外、fontTools 增量注入、source.json 溯源、ZIP 安全拒绝、CLI 无令牌失败 | `node --test tests/ppt-report-upstream.test.mjs` |
| 员工包与安装器 | `deploy/build.json` 登记、合成 Release Asset 物化进插件归档、manifest `upstream` 行、令牌不进入插件 tarball 与清单、未列出时不消费构建输入、非法仓库坐标或指针拒绝、安装后门禁、依赖闭包、发布草稿 tarball 清单、品牌图标闭环 | `node --test tests/build-employee-package.test.mjs tests/build-employee-package/extensions-and-config.test.mjs tests/build-employee-package/release.test.mjs tests/init-enterprise-plugin.test.mjs tests/forge-enterprise-dependencies.test.mjs tests/brand-assets-closure.test.mjs tests/upload-draft-release.test.mjs` |
| 发布配置契约 | 声明、文档骨架、Schema、私有键与 build-only secret 不回显、build-only secret 不进入 delivered secrets、与 HTML 报告计数（当前 93 个声明键 / 87 个文档键） | `node --test tests/env-contract.test.mjs`；`node scripts/env-contract.mjs report` |
| CI 路由与文档 | DSH L1 安全源前缀、文档索引、技能标准检查、全仓静态门禁 | `pnpm check:static` 与 `node --test tests/ci-classify-changes.test.mjs tests/ci-phase2-dsh-tiering.test.mjs` |
| 全仓 | 格式、文档、技能、依赖、全部单测 | `pnpm check` |

真实私有 Release Asset 的匿名私有性探测与 GitHub 下载、真实 `v*` tag 构建、员工包回执与 `mac-arm64`、`win-x64`、`linux-x64`、`linux-arm64` 四端首启/升级/停用验收尚未执行，不计入离线证据。仓库测试只使用合成归档与合成指针，不读取真实 `HELUO_RELEASE_CONFIG`，也不访问 GitHub API。

## 9. 未决事项与最迟处理门禁

| 问题 | 需要谁 | 影响 | 最迟处理（门禁） |
|---|---|---|---|
| 维护专用私有 GitHub 仓库中的原版 `.skill` Release Asset 与 `HELUO_RELEASE_CONFIG` 的五个构建输入键 | 发布管理员 | 真实员工包能否持续构建并注入原版技能；仓库坐标、权限、资产指针或只读令牌不对都会使构建失败 | 每次原版升级或轮换只读令牌前 |
| 保持授权边界：仅小原 Work 内置随包使用，不上架 Skills 市场 | 项目负责人与发布管理员 | 超出授权范围的发布渠道、公开范围或用途变化可能构成未授权再分发 | 每次改变交付渠道、公开范围或用途前 |
| 四端真实员工包首启、升级、停用与重启用 | 发布验收负责人 | 能否宣称已在目标终端可用 | 正式 `v*` tag 发布前 |
| 原版后续升级流程（新资产、指针更新、布局变化评审） | 维护者 | 原版升级是否只换资产而不改壳 | 每次原版升级前 |
| fontTools 最小子集再裁剪与版本升级 | 维护者 | 离线渲染依赖与 `VENDOR_INVALID` 校验基线 | 每次桌面 Python 依赖变化时 |

## 实现与验证记录

- 插件壳单测：`node --test packages/forge-plugin-ppt-report/test/*.test.mjs` 通过 15 项（快照动态校验、frontmatter 与链接检查、provider 动态名称/版本与装配、包形状与变异反证）。
- 构建期资产模块：`node --test tests/ppt-report-upstream.test.mjs` 通过 12 项（仓库坐标与指针校验、匿名私有性探测、跨仓库下载、大小预算、令牌与响应体不回显、安全解包、原文件逐字节保留、`tests/fixtures/` 门禁例外、fontTools 增量注入、溯源、CLI 失败路径）。
- 员工包与配置：`tests/build-employee-package.test.mjs`、`tests/build-employee-package/extensions-and-config.test.mjs`、`tests/env-contract.test.mjs` 等本机离线通过；合成 Release Asset 物化后解包校验 `validateAndLoadPptReportSnapshot` 通过；`node scripts/env-contract.mjs report` 显示 93 个声明键、87 个文档可携带键，`docs/contracts/release-config.schema.json` 已按声明重新生成。
- 专用私有仓库中的真实 Release Asset 下载、真实 `v*` tag 构建与四端实机验收保持未验；本仓库不读取、不输出真实 Secret 值，测试只用合成归档与合成指针。
