# 策略插件敏感目录与系统高危目录保护方案

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-PLAN-040 |
| 文档名称 | 策略插件敏感目录与系统高危目录保护方案 |
| 版本 | V0.1.1 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | DSH 平台组（代拟） |
| 负责 | 平台组（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-10 |
| 门禁 | G2 |

> 编制依据：2026-12-10 在提交 `16a3c6b4`（`origin/main`）上静态核对 `packages/forge-core-policy` 的 `src/gate.mjs`、`src/paths.mjs`、`src/path-sources.mjs`、`src/store-protection.mjs`、`src/installer.mjs`、`src/config.mjs` 与 `test/` 下既有用例，并对照 [策略与审计实测边界](../design/verification/forge-policy.md)。本轮只做源码与文档核验，**未做宿主行为实验**；三平台实机、企业环境与真实会话均未验证。
>
> 关联文档：[需求与场景基线](../requirements/requirements-baseline.md)、[策略判定模型设计](../design/policy-model.md)、[策略与审计详细设计](../design/plugins/forge-policy.md)、[策略与审计实测边界](../design/verification/forge-policy.md)、[Issue #867](https://github.com/hrygo/heluo-forge/issues/867)。

## 1. 结论

针对插件与智能体运行期可能读取用户本机凭据、或篡改操作系统核心目录的风险，本方案在 `@heluo/forge-core-policy`（插件 id `heluo-policy`）现有门禁骨架上扩展两层跨平台内置基线，并叠加组织与用户两层个性化追加：

1. **敏感信息目录与系统高危凭据（读写全禁）**：在 `tools/pre-execute` 最前端（早于未登记动作放行）拦截所有工具对用户凭据目录、浏览器数据区及系统高危凭据文件的读取、搜索遍历、写入与删除。
2. **操作系统核心目录（全面禁写、允许必要只读）**：明确系统运行库不可禁读的边界（禁读会让子进程无法加载动态库而崩溃），对系统核心目录禁止写入、修改、删除及切换为会话工作区，同时保留基础系统文件的只读可用性。
3. **单调收紧与零绝对路径泄露**：两类内置基线随包编译固化，部署层只能通过配置追加；拒绝文案与审计记录只保留脱敏类别标识，不回显本机绝对路径。

两层基线各由独立开关控制：`pathProtection.sensitive` 与 `pathProtection.system` 默认开启，部署者可在受控运维场景显式关闭；组织策略信封可把两者锁定为开启，锁定时本机的关闭配置在装载期被拒绝（§4.3）。开关不并入七个规则开关，`isObserveOnly` 与「关闭的规则不进入流水线」口径保持不变。

在此之上叠加个性化防护，形成只收紧不放宽的三层体系：内置基线覆盖全员共性路径（不可绕过，运维仅在非托管模式显式关闭），组织信封下发企业专有目录（本地不可放宽），用户通过配置、设置页与命令追加个人隐私目录（只能增删自己追加的条目）。三层合并顺序与优先级见 §4.5，用户入口见 §4.7。

## 2. 范围与非目标

- **范围**：`@heluo/forge-core-policy` 的路径基线定义、跨平台模板展开、全工具路径候选来源、命令目标提取、门禁接入与离线单元测试；组织策略信封（`org-policy`）的路径下发与签名扩展；用户级个性化追加入口（配置、设置页、命令）；本机补丁层（`cordis.patch.yml`）的追加配置面。
- **非目标**：
  - 不修改 DSH 宿主本体与上游沙箱包（`dsh-sandbox`、`dsh-fs-sandbox`）。
  - 不禁止子进程读取运行所需的操作系统动态库与公共配置（`/usr/lib`、`/etc/resolv.conf`、`System32`）。
  - 不承诺覆盖运行期拼装路径的绕过场景（脚本内构造路径、`python3 -c` 自算、`$(which …)`），此类边界仍由宿主内核级沙箱兜底。
  - 不改动现有 IAM 存档守卫（`store-protection.mjs`）的判定口径，只复用其路径与命令提取能力。
  - 不做文件加密、回收站或隐私容器的实现，个性化层只做访问门禁。
  - 不改动宿主目录选择器的通用语义；若原生选择器不支持任意目录拾取，设置页退化为手填路径，不为单个插件改宿主。

## 3. 现状与约束

### 3.1 未登记工具默认出闸

`gate.mjs` 的 `preExecute` 先做 IAM 存档守卫（`storeStage`，早于目录解析，注释明确「`read`/`glob`/`grep`/`bash` 没有 catalog action，走不到受控写门禁」），随后 `const action = actionFor(exec?.name)`，`action === undefined || !requiresGate(action)` 时直接 `next()`。即使动作进入门禁，`admitOnce` 也在 `if (!registered) return allowOutOfScope()` 之后才执行 `protectedPathDenial`。结论：宿主原生文件、搜索、命令行工具当前不受 `protectPaths` 约束。

### 3.2 判定作用域仅限会话工作区

`judgeProtectedPath` 的入参要求 `workspaceRoot`，候选既不在工作区内、也不命中配置追加根时返回 `{ judged: false }`。九类受保护文件名（`.env`、`.env.*`、`*.pem`、`*.key`、`id_rsa*`、`.npmrc`、`.netrc`、`credentials*`、`*.p12`）因此只在工作区内生效，工作区外的 `$HOME/.ssh/id_rsa` 不判定。现有 `POLICY_PATH_SCOPE_UNAVAILABLE` 语义是「拿不到工作区就拒绝该次受控写」，不能直接复用于全局基线（全局判定本就不需要工作区）。

### 3.3 路径候选来源缺少 `file_path`

`path-sources.mjs` 的 `PATH_SOURCE_KEYS` 只有 `['path', 'file']`，`target` 需能确认为路径才入列。而宿主 `read` / `write` / `edit` / `read_image` 的路径参数键是 `file_path`：`store-protection.mjs` 为此单列 `PATH_TOOL_KEYS`，并在注释中记录「path-sources 只认 path/file」。全局基线若直接复用 `collectPathCandidates`，`write`、`edit` 的真实目标会整段漏判。

### 3.4 内置基线为空，模板展开 fail-closed

`installer.mjs:39` 的 `DEFAULT_PROTECTED_PATHS` 为 `Object.freeze([])`；装配时 `resolveProtectedRoots([...DEFAULT_PROTECTED_PATHS, ...configuredTemplates], env)`，模板变量取不到即抛 `POLICY_PROTECTED_ROOT_UNRESOLVED` 并拒绝挂载（`installer.mjs:182`）。这一 fail-closed 口径对**用户配置**是正确默认，但对**内置跨平台模板**不适用：Linux 上不存在 `USERPROFILE`，若沿用同一口径会让 Windows 模板把整个插件挡在装载阶段。

### 3.5 可复用的全工具拦截范式

`store-protection.mjs` 已验证在 `preExecute` 前段按调用参数直接判定可行：`extractStoreTargets` 覆盖 `PATH_TOOL_KEYS` 各键、`terminal_open` 的 `cwd`、`working_directory` 与下载保存路径；`COMMAND_TOOLS` 为 `['bash', 'terminal_send', 'run_code']`（未含 `pwsh`），经 `parseCommandTargets` 做分句、去引号、变量展开与 `cd` 跟踪后取命令目标。全局基线复用这两个提取器即可，但要先补齐导出面、`pwsh`、Windows 变量展开与写意图判定，三处缺口与对应步骤见 §4.2 与 §4.9（步骤 12、13）。

### 3.6 开关模型

七个规则开关默认关闭，关闭的规则不进入代码路径（`pipeline.mjs` 的 `buildPipeline` 不装配关闭的规则，也不因此多写一条审计）；`config.mjs:67` 的 `DEFAULT_RULES` 由 `RULE_KEYS` 全量映射为 `false`，`isObserveOnly(rules)` 以 `activeRules(rules).length === 0` 判定。`protectPaths` 与 `paths.append` 都属既有配置面，装载期会校验模板语法（`config.mjs:183-195`、`checkProtectedPaths`）。

内置基线一旦随包固化，「能否关闭」就与「默认关闭、按需开启」的现行原则冲突。本方案不把两个新开关并入 `RULE_KEYS`：一是 `DEFAULT_RULES` 明确禁止代码内 `true` 默认，二是默认 `true` 会让 `activeRules` 恒非空、`isObserveOnly` 恒为 `false`，破坏既有 observe-only 语义与测试。两个开关因此放在独立配置块 `pathProtection`，默认 `true`，不进入判定流水线：关闭时整个 `globalPathStage` 不装配，不产生每调用审计，只在装载期告警一次。组织信封提供锁定位，禁止本机关闭（§4.3）。

### 3.7 个性化目录无法由内置清单穷举

用户把证件扫描件、私人备份、自定义证书放在任意目录。`paths.append` 是会话工作区作用域的追加根（§3.2），对作用域外的个人目录不生效，因此「用户自己加一条」需要独立的全局追加层与明确的合并顺序，不能复用 `paths.append`。

### 3.8 组织信封没有路径承载面

`org-policy.mjs` 的 `ENVELOPE_KEYS` 只含 `schema`、`policy_version`、`issued_by`、`issued_at`、`caps`、`content_rules`、`process_rules`，无法下发受保护路径。新增组织层路径基线必须扩展信封键并由签发侧重新签名（签名覆盖新键）；信封对未知键严格校验，因此老客户端会拒收带新键的信封，扩展需与客户端版本同批发布。

## 4. 方案设计

### 4.1 两层内置基线

#### A. `BUILTIN_SENSITIVE_RW_PATHS`（读写全禁：读取、遍历、写入、删除均拒绝）

| 风险类别 | POSIX（Linux / macOS）模板 | Windows 模板 |
|---|---|---|
| 身份与加密密钥 | `$HOME/.ssh`、`$HOME/.gnupg`、`$HOME/.pki`、`$HOME/Library/Keychains` | `$USERPROFILE/.ssh`、`$USERPROFILE/.gnupg`、`$APPDATA/Microsoft/Crypto`、`$APPDATA/Microsoft/Protect` |
| 云厂商与容器凭据 | `$HOME/.aws`、`$HOME/.kube`、`$HOME/.docker`、`$HOME/.azure`、`$HOME/.config/gcloud`、`$HOME/.aliyun` | `$USERPROFILE/.aws`、`$USERPROFILE/.kube`、`$USERPROFILE/.docker`、`$APPDATA/gcloud` |
| 包管理与代码托管令牌 | `$HOME/.npmrc`、`$HOME/.pypirc`、`$HOME/.git-credentials`、`$HOME/.netrc`、`$HOME/.config/gh`、`$HOME/.cargo/credentials` | `$USERPROFILE/.npmrc`、`$USERPROFILE/.pypirc`、`$USERPROFILE/.git-credentials`、`$USERPROFILE/_netrc`、`$APPDATA/gh` |
| 浏览器凭据核心文件 | Chrome / Edge 用户数据根（`$HOME/.config/google-chrome`、`$HOME/.config/microsoft-edge`、`$HOME/Library/Application Support/Google/Chrome`、`$HOME/Library/Application Support/Microsoft Edge`）下的 `Local State`，以及 `Default/` 与 `Profile */` 下的 `Login Data*`、`Cookies`、`Web Data`；Firefox `$HOME/.mozilla/firefox/*/logins.json`、`key4.db` | `$LOCALAPPDATA/Google/Chrome/User Data`、`$LOCALAPPDATA/Microsoft/Edge/User Data` 下的 `Local State` 与 `Default/`、`Profile */` 下同名文件；`$APPDATA/Mozilla/Firefox/Profiles/*/logins.json`、`key4.db` |
| 系统高危凭据文件 | `/etc/shadow`、`/etc/gshadow`、`/etc/sudoers`、`/etc/sudoers.d`、`/etc/ssh`、`/etc/ssl/private`、`/root`、`/private/var/db/dslocal`、`/Library/Keychains/System.keychain` | `$SYSTEMROOT/System32/config`、`$SYSTEMROOT/repair`、`$SYSTEMROOT/Panther`、`$PROGRAMDATA/Microsoft/Crypto` |

#### B. `BUILTIN_SYSTEM_WRITE_PATHS`（全面禁写：写入、编辑、删除、移动、设工作区均拒绝）

| 平台 | 受保护系统目录模板 | 边界说明 |
|---|---|---|
| Linux | `/bin`、`/sbin`、`/usr`、`/lib`、`/lib64`、`/boot`、`/sys`、`/proc`、`/dev`、`/etc`、`/var`、`/run`、`/opt`、`/srv` | 允许读取运行时库；禁止写入系统目录或把系统目录设为 `working_directory`；`/` 单独按精确匹配处理，见下文 |
| macOS | `/System`、`/usr`、`/bin`、`/sbin`、`/Library`、`/private/etc`、`/private/var/db`、`/private/var/root`、`/private/var/audit`、`/Applications`、`/cores` | 覆盖 SIP 受保护区与系统级配置目录；`/etc`、`/var` 分别指向 `/private/etc`、`/private/var`，归一化后落到对应根；`/tmp` 指向 `/private/tmp`，与两者不同根，且 `$TMPDIR` 位于 `/private/var/folders/`，因此不列 `/private/var` 整根，只列其下的 `db`、`root`、`audit` |
| Windows | `$SYSTEMROOT`、`$PROGRAMFILES`、`$PROGRAMFILES(X86)`、`$PROGRAMDATA`、`$SYSTEMDRIVE/Recovery` | 覆盖系统核心、程序安装目录与系统引导区；模板统一用 `/` 书写，`$PROGRAMFILES(X86)` 由显式映射表解析为 `ProgramFiles(x86)` |

浏览器只锁凭据核心文件，不封用户数据根：`DevToolsActivePort`、`$DSH_HOME/browser-profiles/**` 以及自动化专用 profile 目录显式放行，`dsh_browser_*` / `bcdp_*` 复用同一 profile 时仍可调试。放行项优先于阻断项，且只对浏览器根下的自动化目录生效。浏览器名单静态固定为 Chrome、Edge、Firefox 三类，不做运行期默认浏览器探测：`installPolicy` 是同步装配函数，启动期执行 `xdg-settings` / LaunchServices / `reg query` 探测既拖慢装载，又把装配成败绑到外部命令上。名单是三条已知安装路径，探测的收益覆盖不了这两个成本。

模板语法与现有 `paths.mjs:41` 的 `TEMPLATE = /^\$([A-Z][A-Z0-9_]*)(?:\/(.*))?$/u` 不兼容的三处按以下口径处理：

- **分隔符**：内置模板统一写 `/`，不含 `\`；`win32` 展开时把 `/` 归一化为平台分隔符，`matchProtected` 仍按 `canonicalize` 后的平台分隔符比较。这样 Windows 条目不再依赖正则接受反斜杠。
- **括号变量**：`$PROGRAMFILES(X86)` 无法被上述正则匹配（实际环境变量名是 `ProgramFiles(x86)`）。内置展开不经过该正则，改由显式映射表取值（`SYSTEMROOT`、`PROGRAMFILES`、`ProgramFiles(x86)`、`PROGRAMDATA`、`SYSTEMDRIVE`、`USERPROFILE`、`APPDATA`、`LOCALAPPDATA`），`win32` 下按大小写不敏感查环境变量。
- **通配**：只为内置清单引入单段 `*`（只匹配一个路径段，不跨 `/`、不递归），编译为段级正则后与 `canonicalize` 结果比较。用户配置仍不含通配，`checkTemplateList` 继续拒绝 `*`；这样 `Profile */Login Data*`、`firefox/*/logins.json` 这类目录结构在文档里可读，也避免把 glob 语义扩散到用户输入面。

内置条目展开失败不再静默：缺失变量或无法展开的条目收集为装载期告警（列出条目键名与变量名，不展开路径），装配继续。用户配置的 fail-closed 口径不变（§3.4）。

平台适用性按 `process.platform` 选择清单：只在对应平台展开；模板变量缺失时跳过该条并记装载期告警（与用户配置的 fail-closed 口径区分，理由见 §3.4）。

**整根精确匹配集合 `BUILTIN_ROOT_EXACT_WRITE`**（Linux 与 macOS 均为 `/`）：`matchProtected` 的前缀语义是 `canonical === root || canonical.startsWith(root + sep)`，`/` 一旦进入前缀清单，任何位于根下的路径（用户主目录、临时目录、会话工作区）都会命中，所有写入瘫痪。因此 `/` 只进精确匹配集合，按 `canonical === '/'` 判定，仅拒绝把根目录本身设为 `working_directory` 或直接对根目录条目写入。同理，`/` 不进禁读清单：会话工作区通常位于 `/` 之下。

### 4.2 判定顺序与操作分类

在 `gate.mjs` 的 `preExecute` 中新增 `globalPathStage`，位置紧随 IAM 存档守卫之后、`actionFor(exec?.name)` 早退之前，与 `storeStage` 同阶段（都只看调用参数，不依赖 catalog）：

1. **动作分类**（工具名取 `store-protection.mjs` 的 `PATH_TOOL_KEYS` 与 `COMMAND_TOOLS` 口径）：
   - **写 / 变工作区类**：`write`、`edit`（`file_path`）、`working_directory`（`cd`）、`dsh_browser_download`（`savePath`）、`terminal_open`（`cwd`）—— 同时校验 `SENSITIVE_RW` 与 `SYSTEM_WRITE`。`store-protection.mjs` 把 `terminal_open` 归入 `RECURSIVE_TOOLS`（其后续命令由 `bash` / `terminal_send` 判定），本层只看它的 `cwd` 参数，两者语义并存不冲突。
   - **只读 / 遍历类**：`read`、`read_image`（`file_path`）、`glob`、`grep`（`path`）、`dsh_browser_upload`（`path`）—— 校验 `SENSITIVE_RW`；目标本身落在敏感根内（含相等）即拒绝。遍历根只是敏感根的**严格祖先**时不拒绝，改记 `rule: 'sensitive-ancestor-scan'` 审计后放行，因为以 `$HOME` 为根的 `glob` / `grep` 是日常操作，整次拒绝等于禁用搜索；敏感文件仍由命中判定与宿主的文件级权限兜底。
   - **命令执行类**：`bash`（`command`）、`terminal_send`（`text`）、`run_code`（`script` 与 `args`；`COMMAND_TOOLS` 需同时补入 `pwsh`，与 `judgeTokenInvocation` 的特判对齐）—— 复用 `parseCommandTargets` 提取路径词（含 `cd` 跟踪与变量展开），命中 `SENSITIVE_RW` 一律拒绝；命中 `SYSTEM_WRITE` 且存在写意图时拒绝。复用前必须先补齐三处现有缺口（§4.9 步骤 12）：`PATH_TOOL_KEYS` / `COMMAND_TOOLS` / `RECURSIVE_TOOLS` / `stringLeaves` 目前都是模块私有、未导出；`expandVariables` 只展开 `HOME`、`XDG_DATA_HOME`、`LOCALAPPDATA`、`HELUO_FORGE_STORE_DIRECTORY` 与 `~`，不展开 `USERPROFILE`、`APPDATA`、`SYSTEMROOT`、`PROGRAMDATA`、`PROGRAMFILES` 及 `%VAR%` 形式，Windows 命令行可绕过；`parseCommandTargets` 只取路径词，不识别 `>`、`>>` 与变更命令类别，写意图判定需新建 `write-intent.mjs`（§4.9 步骤 13）。
   - **其余未登记工具**：按 `collectPathCandidates` 的通用候选与 `stringLeaves` 兜底扫描（与 `extractStoreTargets` 的兜底分支同口径），命中敏感基线即拒绝。
2. **候选来源**：`path-sources.mjs` 增加 `file_path` 键（与 `store-protection.mjs` 的 `PATH_TOOL_KEYS` 对齐），保留 `MAX_PATH_CANDIDATES` / `MAX_PATH_VALUE_LENGTH` 上限；超限仍按「无法确认」拒绝，不静默抽样。
3. **物理归一化**：候选统一经 `paths.mjs#canonicalize`（逐段展开符号链接后再处理 `..`，`darwin` / `win32` 折叠大小写）。已存在与不存在的尾段分别处理，缺失尾段保留字面值继续比较。
4. **判定顺序**：`storeStage` → `globalPathStage` → 动作解析与未登记放行 → 身份 → 人工留痕 → `denyUnknownAction` → `protectPaths`（工作区作用域，保持不变）。全局基线只收紧、不替代原 `protectPaths`：两者命中任一即拒绝，`rule` / `ruleIds` 记录实际命中的那一层。

### 4.3 配置扩展面与单调收紧

- `config.mjs` 新增 `paths.sensitiveAppend` 与 `paths.systemWriteAppend`，复用 `checkTemplateList` 做语法与环境变量可解析性校验，并拒绝通配符；合并按规范化字符串去重保序。
- 新增独立配置块 `pathProtection: { sensitive: true, system: true }`，**不并入** `RULE_KEYS` / `IMPLEMENTED_RULES` / `buildPipeline`。关闭某一层时该层不装配、不写任何每调用审计，只在装载期告警一次 `POLICY_PATH_PROTECTION_DISABLED` 并指明是哪一层；`isObserveOnly` 仍只由七个规则开关决定。
- 组织信封 `process_rules` 新增强制位 `require_sensitive_path_protection` 与 `require_system_path_protection`，类型为布尔：`PROCESS_KEYS` 增加两键，`validateProcessRules` 的布尔分支从「仅 `require_durable_audit`」扩到这三个键，其余键继续要求 `hard | soft`。为 `true` 时本机把对应 `pathProtection` 项设为 `false` 会在装载期抛 `POLICY_RULE_LOCKED` 并指出键路径。
- 内置基线在代码中固定，配置只能追加。追加面不存在排除、清空或取反语法：出现 `exclude`、`allow`、`reset`、`override` 之类键一律按未知键拒绝，报 `POLICY_CONFIG_INVALID` 并给出键路径。这就是「放宽」的可判定口径——`paths.mjs` 只有并集合并，没有例外通道，因此「把 `$HOME/.ssh` 写成例外」只能表现为新键或排除语法，而不是合法数组里的某项。
- `installer.mjs` 的展开顺序拆成三份互不合并的根列表：`workspaceRoots`（`DEFAULT_PROTECTED_PATHS` + `protectedPaths` + `paths.append`，沿用 `resolveProtectedRoots` 的 fail-closed 口径）、`sensitiveRoots`（内置敏感基线 + `paths.sensitiveAppend`）、`systemWriteRoots`（内置系统禁写 + `paths.systemWriteAppend`）。工作区作用域与全局作用域不混在同一条链路里，避免工作区判定拿到全局根或反之。

### 4.4 错误码与审计脱敏

| 场景 | 结构化错误码 | 审计字段（不含绝对路径） |
|---|---|---|
| 命中敏感目录读写保护 | `POLICY_SENSITIVE_PATH_DENIED` | `rule: 'sensitive-path'`、`ruleIds: ['builtin:sensitive-rw']`、`['org:sensitive-rw:<n>']` 或 `['user:sensitive-rw:<n>']` |
| 命中系统目录写保护 | `POLICY_SYSTEM_PATH_WRITE_DENIED` | `rule: 'system-path-write'`、`ruleIds: ['builtin:system-write']`、`['org:system-write:<n>']` 或 `['user:system-write:<n>']` |
| 以敏感目录的祖先为根做 `glob` / `grep` | 不拒绝 | `rule: 'sensitive-ancestor-scan'`、`ruleIds: ['builtin:sensitive-rw']`（审计放行） |
| 组织信封结构、验签或键集非法 | `POLICY_ORG_INVALID`（装载期） | 不落审计，只报信封原因码 |
| 路径无法归一化（`ELOOP`、权限不足） | `POLICY_PATH_UNRESOLVABLE`（沿用既有码） | `rule: 'path-unresolvable'` |
| 追加配置模板无法展开 | `POLICY_CONFIG_INVALID`（装载期） | 不落审计，只报配置键路径与变量名 |
| 本机关闭被组织信封锁定的开关 | `POLICY_RULE_LOCKED`（装载期） | 不落审计，只报开关键路径与信封来源 |

审计记录沿用现有 `semanticFields` 白名单：`target` 经 `redactPath` 只留尾段，`params` 走 `summarizeArguments`，正文键记作 `[content]`。新增字段只有 `rule` / `ruleIds`，不引入路径原文。三层统一用 `builtin:` / `org:` / `user:` 前缀，各自条目的序号按层内出现顺序编号；`POLICY_ORG_INVALID` 的判定位置是 `installer.mjs` 装配期——`org-policy.mjs` 的 `verifyEnvelope` / `loadOrgPolicy` 当前返回 `{ state: 'invalid', reason }` 而非抛异常，转换不在验签函数内做，避免改变其现有返回契约。

### 4.5 三层合并与优先级

| 层 | 来源 | 装载期校验 | 可否删除或放宽 |
|---|---|---|---|
| 内置基线 | 代码常量 | 无（随包固化） | 仅能由 `rules` 开关整体关闭，且被组织锁定时不可关闭 |
| 组织基线 | 签名信封 `path_rules` | 验签 + 收紧方向校验 | 不可，本地配置无法覆盖 |
| 用户基线 | `paths.sensitiveAppend` / `paths.systemWriteAppend`、设置页、命令 | 模板语法与可解析性 | 只能删除本人追加的条目 |

合并只做并集、按层去重保序；命中判定记录实际命中的最高层，`ruleIds` 形如 `builtin:sensitive-rw`、`org:sensitive-rw:2`、`user:sensitive-rw:3`。

「冲突」在本方案里只有一种可判定形态：出现了排除语法或未知键（§4.3），装载期报 `POLICY_CONFIG_INVALID`。两层声明同一规范化路径不构成冲突，按幂等并集处理，只在与内置等价时额外记一条 `org:duplicate` 审计便于诊断；因此不设「组织条目与内置冲突即拒绝」的判定，`POLICY_ORG_INVALID` 只用于信封结构、验签与键集错误。

### 4.6 组织层路径基线（信封扩展）

- `org-policy.mjs` 的 `ENVELOPE_KEYS` 增加可选键 `path_rules: { sensitive: [...], system_write: [...] }`，模板语法与 `checkTemplateList` 一致；不含该键的旧信封继续有效。
- 签名覆盖新增键，签发侧需重新签名；`envelopeDigest` 与验签流程不变，只扩键集。
- 组织条目只追加。信封的 `path_rules` 不接受排除语法，出现排除或未知键由 `validateEnvelope` 拒绝、`installer.mjs` 转成 `POLICY_ORG_INVALID`；与内置等价的路径按幂等并集处理并记 `org:duplicate` 审计，不静默丢弃。
- 托管模式（信封验签通过）下用户层仍可追加、不可删减组织条目；设置页不展示也不允许改写组织来源的条目。

### 4.7 用户层个性化入口

三个入口共用同一份追加语义，只改变写入方式：

1. **配置**：`paths.sensitiveAppend` 与 `paths.systemWriteAppend`（§4.3），条目来源标记 `user:`。
2. **设置页**：由本包自带客户端面提供独立一级设置分区。`package.json` 增加 `exports["./client"]` 与 `dsh.client` 声明，新增 `client.js` 注册 `settings.section`（`id: 'forge-policy'`、`order: 25`，落在宿主「网络搜索」20 与「企业研发工具」30 之间；该值与 `forge-experts`「专家智能体」当前同值，需确定性次序时取 26，见 §7.2）与同 id 的 `settings.section.icon`（盾牌/锁图标）。分区内提供「受保护的个人隐私目录」列表，按保护级别二分：严格隐私写入 `paths.sensitiveAppend`，只读保护写入 `paths.systemWriteAppend`。添加目录走 `@deepseek-ai/dsh-client-ui-directory-picker-native`，保存走 `ctx.configEditor.edit(entry, change)`——YAML 注释保留、原子写、失败回滚、成功后对该条目热调和。原生选择器当前的公开语义是工作区目录流程（`directoryPicker/pick`，受 Peer 权限控制），通用「任意目录拾取」能否直接复用需实机确认；不可复用则退化为手填路径 + 装载期可解析校验，不改宿主。
3. **命令**：`/privacy-add <目录>` 复用现有 `commands.register`（与 `audit-command.mjs` 同形），写入同两份追加列表。

设置页只做加法：没有「关闭敏感目录保护」的开关，托管模式下也不提供删除组织条目的入口。这与[策略判定模型设计 §2](../design/policy-model.md) 的边界一致——该处禁止的是把安全规则做成可关闭的设置面，此处提供的是用户主动追加个人隐私目录的加法规避。用户级条目在未保存时只影响当前会话内存，保存失败按 `config-editor` 的回滚行为保持原状。

### 4.8 拦截提示的隐私脱敏

用户自定义目录名本身常含隐私信息（如「某项目底稿」）。命中用户条目时返回统一通用文案，不含路径、目录名、条目原文与序号以外的任何标识：`受保护路径规则拒绝了这次访问：目标命中了用户配置的隐私保护范围。` 内置与组织条目同样只报类别。诊断定位依赖审计内的 `ruleIds` 序号，不靠提示文案回显。

### 4.9 实施步骤与影响文件

| 步骤 | 文件 | 行为变化 | 单独可验证方式 |
|---|---|---|---|
| 1 | `packages/forge-core-policy/src/paths.mjs` | 新增全局基线常量、`BUILTIN_ROOT_EXACT_WRITE` 精确匹配集、段级 `*` 编译器、平台过滤与显式变量映射，以及不带工作区前提的判定函数，复用 `canonicalize` | 新增 `test/paths.test.mjs` 用例：三平台模板、段级通配、`/` 精确匹配不扩散、符号链接、`..` 穿越、大小写 |
| 2 | `packages/forge-core-policy/src/path-sources.mjs` | `PATH_SOURCE_KEYS` 增加 `file_path`，其余字段口径不变 | `test/path-sources.test.mjs` 补 `write` / `edit` 参数形状 |
| 3 | `packages/forge-core-policy/src/gate.mjs` | `preExecute` 增加 `globalPathStage`，位置早于未登记放行 | `test/gate-protected-paths.test.mjs` 与新增 `test/gate-global-paths.test.mjs`：工具体零调用 |
| 4 | `packages/forge-core-policy/src/config.mjs` | 新增 `paths.sensitiveAppend` / `paths.systemWriteAppend` 校验与合并、`pathProtection` 开关块（默认 `true`，不进 `RULE_KEYS`）、排除语法与未知键拒绝 | `test/config.test.mjs`：合法追加、排除语法拒绝、变量缺失、`pathProtection` 默认值与类型、`isObserveOnly` 不受影响 |
| 5 | `packages/forge-core-policy/src/installer.mjs` | 三份独立根列表（`workspaceRoots` / `sensitiveRoots` / `systemWriteRoots`）、平台过滤、内置条目展开告警、`pathProtection` 关闭时告警、`POLICY_ORG_INVALID` 转换 | `test/installer-store.test.mjs` 同口径新增装配用例；`test/org-envelope.test.mjs` 断言 invalid 结果在装配期转异常 |
| 6 | `docs/design/plugins/forge-policy.md`、`docs/design/verification/forge-policy.md` | 判定顺序、错误码与验证边界同步 | `pnpm check:docs` |
| 7 | `packages/forge-core-policy/src/org-policy.mjs` | 新增两个强制位与 `POLICY_RULE_LOCKED` 装载期校验 | `test/org-envelope.test.mjs`：锁定后本机关闭被拒、未锁定时可关闭 |
| 8 | `packages/forge-core-policy/src/org-policy.mjs` | 信封可选键 `path_rules`，验签后并入组织层 | `test/org-envelope.test.mjs`：旧信封兼容、等价路径幂等并集、排除语法与未知键拒绝、签名覆盖新键 |
| 9 | `packages/forge-core-policy/src/paths.mjs` | 三层合并与 `ruleIds` 分层编号 | `test/paths.test.mjs`：合并顺序、层内序号、等价条目去重、命中层归因 |
| 10 | `packages/forge-core-policy/client.js`、`package.json`、`cordis.patch.yml` | 设置分区 `forge-policy`（order 25）与「隐私与安全」列表、保存编排；新增 `exports["./client"]`、`dsh.client`，并把 `client.js` 加入 `files`（当前为 `["src", "locale", "icon.svg", "README.md", "docs"]`，漏加会使发布包缺客户端入口） | `test/ui-contract.test.mjs`：slot 与 icon 的 id/order、只增不减、保存走 config-editor；`test/package-shape.test.mjs` 断言 `files` 含 `client.js` |
| 11 | `packages/forge-core-policy/src/installer.mjs` | `/privacy-add` 命令注册 | 命令注册同形用例（参照 `audit-command.mjs`） |
| 12 | `packages/forge-core-policy/src/store-protection.mjs` | 导出 `PATH_TOOL_KEYS`、`COMMAND_TOOLS`、`RECURSIVE_TOOLS`、`stringLeaves`；`COMMAND_TOOLS` 补 `pwsh`；`expandVariables` 补 `USERPROFILE`、`APPDATA`、`SYSTEMROOT`、`PROGRAMDATA`、`PROGRAMFILES` 与 `%VAR%` | `test/store-protection.test.mjs` 既有用例全绿，新增 Windows 变量与 `pwsh` 用例，证明存档守卫口径未被放宽 |
| 13 | `packages/forge-core-policy/src/write-intent.mjs`（新增） | 从命令文本判定写重定向（`>`、`>>`）与已知变更命令（`rm`、`mv`、`cp`、`chmod`、`chown`、`tee`、`sed -i`、`dd`、`mkfs`、`reg`、`icacls`） | `test/write-intent.test.mjs`：每条命令的正反例、引号与转义不误判 |

调用方影响：`packages/forge-core-policy/src/index.mjs` 的既有导出面不变，只按现有口径追加 `pathProtection` 解析结果与 §4.9 步骤 12 导出的四个符号；`cordis.patch.yml` 与组织信封不配任何新键即获得基线保护，受控运维才写 `pathProtection: { sensitive: false }` 之类关闭项。设置页与命令是本包首次引入客户端面与命令面，需同步 `package.json` 的 `dsh.client` 声明与设计文档。

## 5. 失败模式

| 场景 | 行为 | 用户可见结果 |
|---|---|---|
| 工具试图读取 `$HOME/.ssh/id_rsa` 或遍历 `$HOME/.aws` | 门禁在分发前拒绝，工具体零调用 | 提示命中敏感信息目录保护规则，不回显完整路径 |
| 工具试图修改 `/etc/hosts` 或 `C:\Windows\System32\drivers\etc\hosts` | 门禁在分发前拒绝，工具体零调用 | 提示命中操作系统核心目录写保护规则 |
| 命令行经符号链接或 `cd $HOME/.ssh && cat config` 访问敏感文件 | 提取器展开 `cd` 与路径后命中并拒绝，子进程零启动 | 提示命中敏感信息目录保护规则 |
| 追加配置的模板变量未定义 | 装载期抛 `POLICY_CONFIG_INVALID`，拒绝挂载 | 明确指出配置键路径与缺失变量名 |
| 路径归一化抛 `ELOOP` 或权限不足 | 按「无法确认」拒绝该次调用 | 提示路径无法确认，建议由人手动完成 |
| 设置页保存与并发编辑冲突 | `config-editor` 的 revision 检测与回滚，页面提示重试 | 配置保持原状，不产生半写入条目 |
| 原生目录选择器不可用 | 退化为手填路径，装载期校验可解析性 | 用户仍可添加，提示路径需真实存在 |
| 命中用户追加条目 | 返回通用脱敏文案，审计记 `user:sensitive-rw:<n>` | 提示不含目录名、路径与条目原文 |
| 受控运维把 `pathProtection` 某层置为 `false` | 该层不装配，装载期告警一次 `POLICY_PATH_PROTECTION_DISABLED` | 启动提示写明关闭了哪一层，运行期不再逐次告警 |
| `glob` / `grep` 以 `$HOME` 为根遍历 | 放行并记 `sensitive-ancestor-scan` 审计；目标落在敏感根内才拒绝 | 搜索可用，审计可见祖先扫描 |
| 组织信封键集或签名非法 | `installer.mjs` 把 `{ state: 'invalid' }` 转成 `POLICY_ORG_INVALID` | 拒绝挂载，指出信封原因码 |

## 6. 验收

1. **敏感目录阻断**：离线用例验证 `read`、`write`、`edit`、`glob`、`grep`、`bash` 访问内置敏感路径（含 `~` 展开、`..` 穿越、符号链接别名、Windows 大小写变体、`Profile */Login Data` 段级通配）返回 `POLICY_SENSITIVE_PATH_DENIED`，执行器调用计数为 `0`。
2. **系统目录保护**：离线用例验证 `write`、`edit`、`working_directory` 与写命令作用于内置系统目录返回 `POLICY_SYSTEM_PATH_WRITE_DENIED`；验证 `/` 只按精确匹配生效（根下任意子目录的写入不受 `BUILTIN_ROOT_EXACT_WRITE` 影响）；验证 `read` 与只读命令读取 `/etc/hosts`、`/usr/bin/env` 正常放行，`$TMPDIR` 下写入不受阻。
3. **路径键覆盖**：`write` / `edit` 用 `file_path` 传参时能命中基线，证明 `PATH_SOURCE_KEYS` 缺口已闭合。
4. **单调收紧**：`paths` 下出现 `exclude` / `allow` / `reset` / `override` 等排除或未知键时装载期报 `POLICY_CONFIG_INVALID`；合法追加项正常生效。
5. **默认开启与锁定**：未配置 `pathProtection` 时两层装配即生效；无组织锁定时 `pathProtection.sensitive: false` 只产生一条装载期 `POLICY_PATH_PROTECTION_DISABLED` 告警且不写每调用审计；`isObserveOnly` 在七个规则开关全关时仍返回 `true`；组织信封锁定后同一配置在装载期抛 `POLICY_RULE_LOCKED`。
6. **审计脱敏**：拒绝记录整行 JSON 不含本机绝对路径、用户追加的条目原文与参数原文。
7. **用户层追加**：配置与 `/privacy-add` 追加的目录在 `read`、`write`、`bash` 上被拒绝，删除该条后恢复；托管模式下组织条目不可删、用户条目可删。
8. **组织层下发**：签发含 `path_rules` 的信封后组织目录生效；无该键的旧信封装载不报错；组织条目与内置等价时按幂等并集处理并记 `org:duplicate`；信封含排除语法或未知键时装配期抛 `POLICY_ORG_INVALID`。
9. **设置页只增不减**：以假 `configEditor` 断言两种保护级别分别写入 `paths.sensitiveAppend` 与 `paths.systemWriteAppend` 并在回读中可见；`settings.section` 与 `settings.section.icon` 的 id 均为 `forge-policy`、order 为 25；页面不渲染关闭保护的开关与删除组织条目的入口。
10. **全量检查**：`node --test packages/forge-core-policy/test/*.test.mjs`、`pnpm check`、`node scripts/sensitive-scan/verify.mjs --base origin/main --head HEAD` 全部通过。

## 7. 裁定与待核验

### 7.1 已裁定（项目负责人，2026-12-10）

| 事项 | 裁定结论 |
|---|---|
| 内置基线的开关模型 | 两个独立开关 `pathProtection.sensitive` 与 `pathProtection.system`（名称沿用 `protectSensitivePaths` / `protectSystemPaths` 语义），默认开启；受控运维场景可显式关闭；组织信封可锁定为开启并禁止本机关闭。开关不并入七个规则开关，以免默认 `true` 破坏 `DEFAULT_RULES` 全 `false` 与 `isObserveOnly` 契约 |
| 是否补充企业特有目录 | 暂不写入内置清单，保持通用基线；企业目录由组织信封 `path_rules` 下发 |
| 浏览器数据防护范围 | 只锁凭据核心文件（`Login Data*`、`Cookies`、`Local State`、`Web Data`），不封整个浏览器目录；放行 `DevToolsActivePort` 与 `$DSH_HOME/browser-profiles/**` 等自动化目录 |
| 设置页归属与侧栏位置 | 由 `@heluo/forge-core-policy` 自带客户端面承载，不放入 `forge-plugin-xiaoyuan` 或 `forge-core-iam`；注册独立一级设置分区 `forge-policy`（order 25，介于既有 20 与「企业研发工具」30 之间），并注册同 id 的盾牌/锁图标 |

### 7.2 待核验

| 问题 | 责任方 | 截止 |
|---|---|---|
| 设置分区 order 25 与 `forge-experts`「专家智能体」同值：保持 25 接受同序，或改 26 取确定次序 | 项目负责人 | 实施开始前 |
| Windows 盘符大小写、Junction 与符号链接归一化，以及 macOS `/private` 等价路径的实际行为 | 平台组（三平台实机） | G2 |
| 原生目录选择器当前只服务工作区目录流程，能否直接用于任意目录拾取；不可用时按手填路径退化 | 实施者（宿主实机） | 实施开始前 |
| 组织信封 `path_rules` 的键名、签发流程与版本协同（新键使旧客户端拒收，需同批发布） | 项目负责人与安全签发方 | 代码合入前 |
