# 策略插件敏感目录与系统高危目录保护方案

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-PLAN-044 |
| 文档名称 | 策略插件敏感目录与系统高危目录保护方案 |
| 版本 | V0.2.0 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | DSH 平台组（代拟） |
| 负责 | 平台组（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-14 |
| 门禁 | G2 |

> 编制依据：2026-12-10 在提交 `16a3c6b4`（`origin/main`）上静态核对 `packages/forge-core-policy` 的 `src/index.mjs`、`src/gate.mjs`、`src/paths.mjs`、`src/path-sources.mjs`、`src/store-protection.mjs`、`src/installer.mjs`、`src/config.mjs`、`src/org-policy.mjs`、`src/audit.mjs` 与 `test/` 下既有用例，并对照 [策略与审计实测边界](../design/verification/forge-policy.md)；2026-12-14 按 PR #869 评审意见修订至 V0.2.0，编号由 `CORP-DSH-PLAN-040` 顺延为 `CORP-DSH-PLAN-044`（避开主线已占用的 `PLAN-042`/`PLAN-043` 及在途 PR 编号）。本轮只做源码与文档核验，**未做宿主行为实验**；三平台实机、企业环境与真实会话均未验证。
>
> 关联文档：[需求与场景基线](../requirements/requirements-baseline.md)、[策略判定模型设计](../design/policy-model.md)、[策略与审计详细设计](../design/plugins/forge-policy.md)、[策略与审计实测边界](../design/verification/forge-policy.md)、[Issue #867](https://github.com/hrygo/heluo-forge/issues/867)。

## 1. 结论

针对插件与智能体运行期可能读取用户本机凭据、或篡改操作系统核心目录的风险，本方案在 `@heluo/forge-core-policy`（插件 id `forge-policy`，见 `src/index.mjs:11`）现有门禁骨架上扩展两层跨平台内置基线，并叠加组织与用户两层个性化追加：

1. **敏感信息目录与系统高危凭据（读写全禁）**：在 `tools/pre-execute` 最前端（早于未登记动作放行）拦截所有工具对用户凭据目录、浏览器凭据核心文件及系统高危凭据文件的读取、搜索遍历、写入与删除。
2. **操作系统核心目录（全面禁写、允许必要只读）**：明确系统运行库不可禁读的边界（禁读会让子进程无法加载动态库而崩溃），对系统核心目录禁止写入、修改、删除及切换为会话工作区，同时保留基础系统文件的只读可用性。
3. **单调收紧与零绝对路径泄露**：两类内置基线随包编译固化，部署层只能通过配置追加；拒绝文案与审计记录只保留脱敏类别标识与分层规则标识，不回显本机绝对路径、用户隐私目录名或被拒命令原文。

两层基线各由独立开关控制：`pathProtection.sensitive` 与 `pathProtection.system` 默认开启，部署者可在受控运维场景显式关闭；组织策略信封可把两者锁定为开启，锁定时本机的关闭配置在装载期被拒绝（§4.3）。开关不并入七个规则开关，`isObserveOnly` 与「关闭的规则不进入流水线」口径保持不变，同时同步修正 `OBSERVE_ONLY_NOTICE` 启动提示文案以免误导（§3.6）。

在此之上叠加个性化防护，形成只收紧不放宽的三层体系：内置基线覆盖全员共性路径（不可绕过，运维仅在非托管模式显式关闭），组织信封下发企业专有目录（本地不可放宽），用户通过配置、设置页与命令追加个人隐私目录（只能增删自己追加的条目）。三层合并顺序与优先级见 §4.5，用户入口见 §4.7。

## 2. 范围与非目标

- **范围**：`@heluo/forge-core-policy` 的路径基线定义、跨平台路径解析与模板展开、全工具路径候选来源、Shell/PowerShell/CMD 命令目标提取与写意图判定、门禁接入与离线单元测试；组织策略信封（`org-policy`）的路径下发与签名扩展；用户级个性化追加入口（配置、设置页、命令）；本机补丁层（`cordis.patch.yml`）的追加配置面。
- **非目标**：
  - 不修改 DSH 宿主本体与上游沙箱包（`dsh-sandbox`、`dsh-fs-sandbox`）。
  - 不禁止子进程读取运行所需的操作系统动态库与公共配置（`/usr/lib`、`/etc/resolv.conf`、`System32`）。
  - 不承诺覆盖运行期拼装路径的绕过场景（脚本内构造路径、`python3 -c` 自算、`$(which …)`），此类边界仍由宿主内核级沙箱兜底。
  - 不改动现有 IAM 存档守卫（`store-protection.mjs`）的判定口径，只补齐并复用其路径与命令提取能力。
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

`installer.mjs:39` 的 `DEFAULT_PROTECTED_PATHS` 为 `Object.freeze([])`；装配时 `resolveProtectedRoots([...DEFAULT_PROTECTED_PATHS, ...configuredTemplates], env)`（`installer.mjs:176-184`），模板变量取不到即抛 `POLICY_PROTECTED_ROOT_UNRESOLVED` 并拒绝挂载。这一 fail-closed 口径对**用户配置**是正确默认，但对**内置跨平台模板**不适用：Linux 上不存在 `USERPROFILE`，若沿用同一口径会让 Windows 模板把整个插件挡在装载阶段。

### 3.5 可复用的全工具拦截范式与现有缺口

`store-protection.mjs` 已验证在 `preExecute` 前段按调用参数直接判定可行：`extractStoreTargets` 覆盖 `PATH_TOOL_KEYS` 各键、`terminal_open` 的 `cwd`、`working_directory` 与下载保存路径；`COMMAND_TOOLS` 为 `['bash', 'terminal_send', 'run_code']`（未含 `pwsh`），经 `parseCommandTargets` 做分句、去引号、变量展开与 `cd` 跟踪后取命令目标。

但复用前必须闭合以下源码缺口（§4.2 与 §4.9 步骤 1–2）：
- `PATH_TOOL_KEYS`、`COMMAND_TOOLS`、`RECURSIVE_TOOLS`、`stringLeaves` 均为模块私有、未导出；
- `extractStoreTargets`（`store-protection.mjs:193`）硬编码 `if (name === 'bash')`，仅把 `pwsh` 加入 `COMMAND_TOOLS` 无法提取命令文本；`SHELLS`（`store-protection.mjs:276`）缺少 `pwsh`、`powershell`、`cmd`；
- `SHELL_WORDS`（`store-protection.mjs:46`）不拆分重定向符（`>`、`>>`、`<`、`2>`、`1>`、`&>`），`echo x >/etc/hosts` 会被切为 `>/etc/hosts` 而绕过；`dd of=/etc/hosts`、`--flag=/path` 同样绕过；
- `expandVariables`（`store-protection.mjs:91-101`）仅锚定 `^`、边界只认 `/` 不认 `\`、正则 `^\$?\{?HOME\}?` 会误匹配无 `$` 的 `HOME/`、`~` 仅回退 `process.env.HOME`（Windows 默认无 `HOME`），且不支持 Windows `%VAR%` 与 PowerShell `$env:VAR` / `${env:ProgramFiles(x86)}`；
- `parseCommandTargets` 不做写意图判定，需新建 `write-intent.mjs` 覆盖 POSIX、PowerShell 与 CMD 变更命令。

### 3.6 开关模型与 `OBSERVE_ONLY_NOTICE`

七个规则开关默认关闭，关闭的规则不进入代码路径（`pipeline.mjs` 的 `buildPipeline` 不装配关闭的规则，也不因此多写一条审计）；`config.mjs:67` 的 `DEFAULT_RULES` 由 `RULE_KEYS` 全量映射为 `false`，`isObserveOnly(rules)` 以 `activeRules(rules).length === 0` 判定。`protectPaths` 与 `paths.append` 都属既有配置面，装载期会校验模板语法与变量展开（`config.mjs:159-210`）。

内置基线一旦随包固化，「能否关闭」就与「默认关闭、按需开启」的现行原则冲突。本方案不把两个新开关并入 `RULE_KEYS`：一是 `DEFAULT_RULES` 明确禁止代码内 `true` 默认，二是默认 `true` 会让 `activeRules` 恒非空、`isObserveOnly` 恒为 `false`，破坏既有 observe-only 语义与测试。两个开关因此放在独立配置块 `pathProtection`，默认 `true`，不进入判定流水线：关闭时对应层不装配，不产生每调用审计，只在装载期告警一次。组织信封提供锁定位，禁止本机关闭（§4.3）。

同时，`installer.mjs:25` 的 `OBSERVE_ONLY_NOTICE` 当前文案宣称「不拦截内容、路径、流程或确认；IAM 存档/取票守卫不受开关控制」，引入全局路径保护后会产生误导，须同步修订为明确区分「工作区 `protectPaths` 未开启」与「全局敏感目录/系统核心目录基线（`pathProtection`）及 IAM 存档/取票守卫仍独立生效」。

### 3.7 个性化目录无法由内置清单穷举

用户把证件扫描件、私人备份、自定义证书放在任意目录。`paths.append` 是会话工作区作用域的追加根（§3.2），对作用域外的个人目录不生效，因此「用户自己加一条」需要独立的全局追加层与明确的合并顺序，不能复用 `paths.append`。

### 3.8 组织信封没有路径承载面与版本兼容约束

`org-policy.mjs` 的 `ENVELOPE_KEYS` 只含 `schema`、`policy_version`、`issued_by`、`issued_at`、`caps`、`content_rules`、`process_rules`，无法下发受保护路径。新增组织层路径基线必须扩展信封键并由签发侧重新签名（签名覆盖新键）。由于旧客户端对 `heluo.policy.org.v1` 的 `ENVELOPE_KEYS` 做严格白名单校验，若签发侧在旧客户端未升级前下发带 `path_rules` 的 v1 信封，旧客户端会将其判为 `invalid`。因此必须按 §4.6 的灰度发布/版本兼容策略协调上线。

## 4. 方案设计

### 4.1 两层内置基线

#### A. `BUILTIN_SENSITIVE_RW_PATHS`（读写全禁：读取、遍历、写入、删除均拒绝）

| 风险类别 | POSIX（Linux / macOS）模板 | Windows 模板 |
|---|---|---|
| 身份与加密密钥 | `$HOME/.ssh`、`$HOME/.gnupg`、`$HOME/.pki`、`$HOME/Library/Keychains` | `$USERPROFILE/.ssh`、`$USERPROFILE/.gnupg`、`$APPDATA/Microsoft/Crypto`、`$APPDATA/Microsoft/Protect` |
| 云厂商与容器凭据 | `$HOME/.aws`、`$HOME/.kube`、`$HOME/.docker`、`$HOME/.azure`、`$HOME/.config/gcloud`、`$HOME/.aliyun` | `$USERPROFILE/.aws`、`$USERPROFILE/.kube`、`$USERPROFILE/.docker`、`$USERPROFILE/.azure`、`$USERPROFILE/.aliyun`、`$APPDATA/gcloud` |
| 包管理与代码托管令牌 | `$HOME/.npmrc`、`$HOME/.pypirc`、`$HOME/.git-credentials`、`$HOME/.netrc`、`$HOME/.config/gh`、`$HOME/.cargo/credentials`、`$HOME/.cargo/credentials.toml` | `$USERPROFILE/.npmrc`、`$USERPROFILE/.pypirc`、`$USERPROFILE/.git-credentials`、`$USERPROFILE/_netrc`、`$APPDATA/gh`、`$USERPROFILE/.cargo/credentials`、`$USERPROFILE/.cargo/credentials.toml` |
| 浏览器凭据核心文件 | Chrome / Edge / Chromium 用户数据根（Linux：`$HOME/.config/google-chrome`、`$HOME/.config/microsoft-edge`、`$HOME/.config/chromium`；macOS：`$HOME/Library/Application Support/Google/Chrome`、`$HOME/Library/Application Support/Microsoft Edge`）下的 `Local State`，以及 `Default/` 与 `Profile */` 下的 `Login Data*`、`Cookies*`、`Network/Cookies*`、`Web Data*`（覆盖 `-journal`/`-wal` 附属文件）；Firefox Linux `$HOME/.mozilla/firefox/*/logins.json`、`key4.db` 与 macOS `$HOME/Library/Application Support/Firefox/Profiles/*/logins.json`、`key4.db`（Safari 数据位于 macOS TCC 受控目录 `$HOME/Library/Safari`，是否纳入清单见 §7.2） | `$LOCALAPPDATA/Google/Chrome/User Data`、`$LOCALAPPDATA/Microsoft/Edge/User Data` 下的 `Local State`，以及 `Default/` 与 `Profile */` 下的 `Login Data*`、`Cookies*`、`Network/Cookies*`、`Web Data*`；`$APPDATA/Mozilla/Firefox/Profiles/*/logins.json`、`key4.db` |
| 系统高危凭据文件 | `/etc/shadow`、`/etc/gshadow`、`/etc/sudoers`、`/etc/sudoers.d`、`/etc/ssh`、`/etc/ssl/private`、`/root`、`/private/var/db/dslocal`、`/Library/Keychains/System.keychain` | `$SYSTEMROOT/System32/config`、`$SYSTEMROOT/repair`、`$SYSTEMROOT/Panther`、`$PROGRAMDATA/Microsoft/Crypto` |

#### B. `BUILTIN_SYSTEM_WRITE_PATHS`（全面禁写：写入、编辑、删除、移动、设工作区均拒绝）

| 平台 | 受保护系统目录模板 | 边界说明 |
|---|---|---|
| Linux | `/bin`、`/sbin`、`/usr`、`/lib`、`/lib64`、`/boot`、`/sys`、`/proc`、`/dev`、`/etc`、`/run`、`/opt`、`/srv`、`/var/lib`、`/var/log`、`/var/spool`、`/var/backups`、`/var/cache`、`/var/www` | 允许读取运行时库；禁止写入系统目录或把系统目录设为 `working_directory`；不列 `/var` 整根以防误伤 POSIX 标准临时目录 `/var/tmp`；`/` 单独按精确匹配处理，见下文 |
| macOS | `/System`、`/usr`、`/bin`、`/sbin`、`/Library`、`/private/etc`、`/private/var/db`、`/private/var/root`、`/private/var/audit`、`/Applications`、`/cores` | 覆盖 SIP 受保护区与系统级配置目录；`/etc`、`/var` 分别指向 `/private/etc`、`/private/var`，归一化后落到对应根；`/tmp` 指向 `/private/tmp`，且 `$TMPDIR` 位于 `/private/var/folders/`，因此不列 `/private/var` 整根，只列其下的 `db`、`root`、`audit`；`/` 单独按精确匹配处理 |
| Windows | `$SYSTEMROOT`、`$PROGRAMFILES`、`$PROGRAMFILES(X86)`、`$PROGRAMDATA`、`$SYSTEMDRIVE/Recovery` | 覆盖系统核心、程序安装目录与系统引导区；模板统一用 `/` 书写，`$PROGRAMFILES(X86)` 由显式映射表解析为 `ProgramFiles(x86)`；盘符根 `$SYSTEMDRIVE/`（如 `C:\`）单独进 `BUILTIN_ROOT_EXACT_WRITE` |

浏览器只锁凭据核心文件，不封用户数据根：`DevToolsActivePort`、`$DSH_HOME/browser-profiles/**` 以及自动化专用 profile 目录显式放行，`dsh_browser_*` / `bcdp_*` 复用同一 profile 时仍可调试。放行项优先于阻断项，且只对浏览器根下的自动化目录生效。浏览器名单静态固定为 Chrome、Edge、Chromium（Linux）、Firefox，不做运行期默认浏览器探测：`installPolicy` 是同步装配函数，启动期执行 `xdg-settings` / LaunchServices / `reg query` 探测既拖慢装载，又把装配成败绑到外部命令上。

#### 跨平台路径解析与模板展开口径

1. **平台路径模块隔离**：`paths.mjs:8` 当前直接引入宿主 `node:path`，导致 Linux CI 上无法按 `win32` 规则解析 `C:\...`（`isAbsolute` 返回 `false`、`sep` 为 `/`）。`paths.mjs` 须改为按 `platform === 'win32' ? path.win32 : path.posix` 动态选取路径实现（`isAbsolute`、`join`、`dirname`、`parse`、`basename`、`sep`），确保 §6.1 跨平台离线单测在任意宿主 OS 上成立。
2. **Windows 特殊路径前缀与边界**：
   - `canonicalize` / `resolvePhysically` 在 `win32` 模式下须先规范化并剥离扩展长度前缀 `\\?\` 与设备前缀 `\\.\`（例如 `\\?\C:\Windows\System32` → `C:\Windows\System32`、`\\?\UNC\server\share` → `\\server\share`），防止通过 Node.js `fs` 原生接受的前缀绕过前缀匹配；
   - 驱动器相对路径（如 `C:foo`，无根分隔符）不是绝对路径，按相对路径/不可确认处理（无明确盘符基目录时 fail-closed 拒绝）；
   - 8.3 短文件名（如 `PROGRA~1`）在实机由 `realpathSync.native` 物理展开为长名，离线单测通过注入 `resolve` 桩覆盖。
3. **装载期预规范化（避免每调用重复 `realpathSync`）**：`matchProtected` 当前在每次工具调用的循环内对每个 `entry.root` 执行 `canonicalize(entry.root)`（`paths.mjs:142`）。面对 30+ 条全局基线根，必须在 `installer.mjs` 装配期一次性预规范化为 `{ raw, root, canonicalRoot, layer, index, matcher }` 结构（对不含通配的根缓存 `canonicalRoot`，对段级通配项预规范化静态前缀并编译段级正则）；运行期每次工具调用只对候选路径执行一次 `canonicalize`，消除重复同步文件系统调用。
4. **模板语法与 `paths.mjs:39` 正则差异处理**：
   - **分隔符**：内置模板统一写 `/`，不含 `\`；`win32` 展开时统一转为 `\`；
   - **括号变量**：`$PROGRAMFILES(X86)` 无法被 `paths.mjs:39` 的 `TEMPLATE` 正则匹配，内置展开改由显式映射表取值（`SYSTEMROOT`、`PROGRAMFILES`、`ProgramFiles(x86)`、`PROGRAMDATA`、`SYSTEMDRIVE`、`USERPROFILE`、`APPDATA`、`LOCALAPPDATA`），`win32` 下按大小写不敏感查环境变量；
   - **通配**：只为内置清单引入单段 `*`（只匹配一个路径段，不跨分隔符、不递归），编译为段级正则后与 `canonicalize` 结果比较。用户配置仍不含通配，并同步收紧 `config.mjs` 的 `checkTemplateList` 拒绝 `*`（§4.3）。
5. **平台过滤与变量缺失处理**：按 `process.platform`（单测可注入 `platform`）仅展开当前平台清单；内置条目缺失变量时跳过该条并收集装载期告警（列出条目键名与变量名，不展开路径），装配继续。用户配置继续保持 fail-closed（§3.4）。
6. **整根精确匹配集合 `BUILTIN_ROOT_EXACT_WRITE`**：Linux 与 macOS 为 `/`，Windows 为 `$SYSTEMDRIVE/`（归一化后如 `c:\`）。前缀匹配会让盘根下所有子目录的写入瘫痪，因此整根只进精确匹配集合，按 `canonical === exactRoot` 判定，仅拒绝把盘根本身设为 `working_directory` 或直接对盘根条目写入；同理，整根不进禁读清单。

### 4.2 判定顺序与操作分类

在 `gate.mjs` 的 `preExecute` 中新增 `globalPathStage`，位置紧随 IAM 存档守卫之后、`actionFor(exec?.name)` 早退之前，与 `storeStage` 同阶段（都只看调用参数，不依赖 catalog）：

1. **动作分类**（工具名取 `store-protection.mjs` 导出的 `PATH_TOOL_KEYS` 与 `COMMAND_TOOLS` 口径）：
   - **写 / 变工作区类**：`write`、`edit`（`file_path`）、`working_directory`（`cd`）、`dsh_browser_download`（`savePath`）、`terminal_open`（`cwd`）—— 同时校验 `SENSITIVE_RW` 与 `SYSTEM_WRITE`。`store-protection.mjs` 把 `terminal_open` 归入 `RECURSIVE_TOOLS`，本层只看它的 `cwd` 参数，两者语义并存不冲突。
   - **只读 / 遍历类**：`read`、`read_image`（`file_path`）、`glob`、`grep`（`path`）、`dsh_browser_upload`（`path`）—— 校验 `SENSITIVE_RW`；目标本身落在敏感根内（含相等）即拒绝。遍历根只是敏感根的**严格祖先**时不拒绝，改记 `rule: 'sensitive-ancestor-scan'` 审计后放行，因为以 `$HOME` 为根的 `glob` / `grep` 是日常操作，整次拒绝等于禁用搜索；敏感文件仍由命中判定与宿主的文件级权限兜底。
   - **命令执行类**：`bash`（`command`）、`pwsh`（`command`）、`terminal_send`（`text`）、`run_code`（`script` 与 `args`）—— 复用补齐后的 `parseCommandTargets` 提取路径词，命中 `SENSITIVE_RW` 一律拒绝；命中 `SYSTEM_WRITE` 且存在写意图时拒绝。复用前必须闭合以下全部缺口（§4.9 步骤 1–2）：
     - **导出与 `pwsh` 入口**：导出 `PATH_TOOL_KEYS`、`COMMAND_TOOLS`、`RECURSIVE_TOOLS`、`stringLeaves`；`COMMAND_TOOLS` 补 `pwsh`，`extractStoreTargets`（`store-protection.mjs:193`）改为 `if (name === 'bash' || name === 'pwsh')`；`SHELLS`（`store-protection.mjs:276`）补 `pwsh`、`powershell`、`cmd`（支持 `pwsh -c`/`-Command`、`cmd /c` 嵌套提取）；
     - **分词与参数值拆分**：升级 `SHELL_WORDS` 拆分重定向运算符（`>`、`>>`、`<`、`2>`、`1>`、`&>`、`2>>`），使 `echo x >/etc/hosts` 拆为独立重定向符与目标词 `/etc/hosts`；对 `key=value` 形式参数（如 `dd of=/etc/hosts`、`--output=/etc/foo`）拆出等号右侧值参与路径判定；
     - **跨平台变量展开**：修正 `expandVariables`，禁止无 `$` 的裸 `HOME/` 被误展开；边界同时识别 `/` 与 `\`；`~` 按 `HOME` → `USERPROFILE` → `os.homedir()` 回退；补齐 POSIX `$VAR`/`${VAR}`、CMD `%VAR%` 与 PowerShell `$env:VAR` / `${env:ProgramFiles(x86)}`（大小写不敏感）对 `USERPROFILE`、`APPDATA`、`LOCALAPPDATA`、`SYSTEMROOT`、`PROGRAMDATA`、`PROGRAMFILES`、`ProgramFiles(x86)`、`SYSTEMDRIVE` 的展开；
     - **写意图判定（`write-intent.mjs`）**：识别写重定向（`>`、`>>`、`2>`、`&>`、`>|`）以及变更命令：
       - POSIX：`rm`、`mv`、`cp`、`chmod`、`chown`、`tee`、`sed -i`、`dd`（`of=`）、`mkfs`、`ln`、`mkdir`、`rmdir`、`touch`、`truncate`、`unlink`、`install`、`rsync`、`tar`（`-x` / `--extract`）、`unzip`、`patch`；
       - Windows / PowerShell：`reg`、`icacls`、`del`、`erase`、`copy`、`xcopy`、`robocopy`、`move`、`ren`/`rename`、`rd`/`rmdir`、`mklink`、`Set-Content`（`sc`）、`Add-Content`（`ac`）、`Out-File`、`Remove-Item`（`ri`）、`Move-Item`（`mi`）、`Copy-Item`（`ci`）、`New-Item`（`ni`）、`Clear-Content`（`clc`）；
       - **只读源复制口径**：对 `cp`/`Copy-Item`/`copy`/`xcopy`/`robocopy`/`rsync` 等双操作数命令，若能明确区分源与目的位置（如 `cp /etc/hosts ./hosts`），仅对**写目标**位置校验 `SYSTEM_WRITE`（放行只读源，仍对所有操作数校验 `SENSITIVE_RW`）；若参数含复杂选项导致无法确定目标位置，按 fail-closed 将全部路径操作数视为写目标校验。
   - **其余未登记工具**：按 `collectPathCandidates` 的通用候选与 `stringLeaves` 兜底扫描（与 `extractStoreTargets` 的兜底分支同口径），命中敏感基线即拒绝。
2. **候选来源**：`path-sources.mjs` 增加 `file_path` 键（与 `store-protection.mjs` 的 `PATH_TOOL_KEYS` 对齐），保留 `MAX_PATH_CANDIDATES` / `MAX_PATH_VALUE_LENGTH` 上限；超限仍按「无法确认」拒绝，不静默抽样。
3. **相对路径解析基目录与物理归一化**：
   - `canonicalize`（`paths.mjs:96-98`）要求绝对路径，非绝对路径会抛 `POLICY_PATH_NOT_ABSOLUTE`。进入 `globalPathStage` 的相对路径按固定优先级选取基目录：`exec.arguments?.workdir` → `exec.workdir` → 会话工作区根（`exec?.agent?.session?.header?.cwd`）；
   - 拼接采用直接字符串连接（`${base}${sep}${relative}`），**不做**词法 `path.resolve`，保持「先逐段展开符号链接再处理 `..`」的安全语义（与 `gate.mjs:436-440` 一致）；
   - 若相对路径无可用基目录：写/变工作区类工具按 fail-closed 返回 `POLICY_PATH_UNRESOLVABLE`；只读/命令类若命中敏感路径段特征则拒绝，否则交由宿主沙箱兜底；
   - 候选统一经 `paths.mjs#canonicalize`（含 `win32` `\\?\` / `\\.\` 前缀剥离、`darwin` / `win32` 大小写折叠、缺失尾段保留字面值）。
4. **判定顺序**：`storeStage` → `globalPathStage` → 动作解析与未登记放行 → 身份 → 人工留痕 → `denyUnknownAction` → `protectPaths`（工作区作用域，保持不变）。全局基线只收紧、不替代原 `protectPaths`：两者命中任一即拒绝，`rule` / `ruleIds` 记录实际命中的那一层。

### 4.3 配置扩展面与单调收紧

- `config.mjs` 变更：
  - `TOP_LEVEL_KEYS` 增加 `pathProtection`；
  - `checkPaths`（`config.mjs:180-187`）增加键白名单 `PATHS_KEYS = new Set(['append', 'sensitiveAppend', 'systemWriteAppend'])`，出现 `exclude`、`allow`、`reset`、`override` 等任何未知键一律按 `POLICY_CONFIG_INVALID` 拒绝并给出键路径；
  - `checkTemplateList`（`config.mjs:159-178`）收紧为显式拒绝包含 `*` 的通配符（用户配置不含通配，单段 `*` 只用于内置浏览器条目）；
  - `checkTemplateExpansion`（`config.mjs:193-210`）扩展覆盖 `paths.sensitiveAppend` 与 `paths.systemWriteAppend`，确保变量缺失在装载期即以 `POLICY_CONFIG_INVALID` 报错；合并按规范化字符串去重保序。
- 新增独立配置块 `pathProtection: { sensitive: true, system: true }`（键白名单仅限 `sensitive`、`system`，值必须为布尔），**不并入** `RULE_KEYS` / `IMPLEMENTED_RULES` / `buildPipeline`。关闭某一层时该层不装配、不写任何每调用审计，只在装载期告警一次 `POLICY_PATH_PROTECTION_DISABLED` 并指明是哪一层；`isObserveOnly` 仍只由七个规则开关决定，同时更新 `OBSERVE_ONLY_NOTICE` 文案（§3.6）。
- 组织信封 `process_rules` 新增强制位 `require_sensitive_path_protection` 与 `require_system_path_protection`，类型为布尔：`PROCESS_KEYS` 增加两键，`validateProcessRules` 的布尔分支从「仅 `require_durable_audit`」扩到这三个键，其余键继续要求 `hard | soft`。为 `true` 时本机把对应 `pathProtection` 项设为 `false` 会在装载期抛 `POLICY_RULE_LOCKED` 并指出键路径。
- 内置基线在代码中固定，配置只能追加。追加面不存在排除、清空或取反语法，由上述白名单与并集合并共同保证单调收紧。
- `installer.mjs` 的展开顺序拆成三份互不合并的根列表：`workspaceRoots`（`DEFAULT_PROTECTED_PATHS` + `protectedPaths` + `paths.append`，沿用 `resolveProtectedRoots` 的 fail-closed 口径）、`sensitiveRoots`（内置敏感基线 + 组织 `path_rules.sensitive` + `paths.sensitiveAppend`，装配期预规范化）、`systemWriteRoots`（内置系统禁写 + 组织 `path_rules.system_write` + `paths.systemWriteAppend`，装配期预规范化）。工作区作用域与全局作用域不混在同一条链路里。
- **`service` 公开契约**：`service.checkPath` / `service.judgePath` 保持既有工作区作用域契约不变（避免影响既有调用方与测试）；新增 `service.checkGlobalPath(candidate, { mode: 'read' | 'write' })` 与 `service.pathProtectionState()`（返回当前开关状态、是否被组织锁定、托管模式及用户可编辑条目列表，不暴露组织条目路径原文），供测试与 `client.js` 消费。

### 4.4 错误码与审计脱敏

| 场景 | 结构化错误码 | 审计字段（不含绝对路径、目录原文与命令原文） |
|---|---|---|
| 命中敏感目录读写保护 | `POLICY_SENSITIVE_PATH_DENIED` | `target: 'sensitive-path'`、`rule: 'sensitive-path'`、`ruleIds: ['builtin:sensitive-rw']` / `['org:sensitive-rw:<n>']` / `['user:sensitive-rw:<n>']` |
| 命中系统目录写保护 | `POLICY_SYSTEM_PATH_WRITE_DENIED` | `target: 'system-path-write'`、`rule: 'system-path-write'`、`ruleIds: ['builtin:system-write']` / `['org:system-write:<n>']` / `['user:system-write:<n>']` |
| 以敏感目录的祖先为根做 `glob` / `grep` | 不拒绝 | `target: 'sensitive-ancestor'`、`rule: 'sensitive-ancestor-scan'`、`ruleIds: ['builtin:sensitive-rw']`（审计放行） |
| 组织信封结构、验签或键集非法 | 沿用既有契约：不阻断挂载，返回 `{ state: 'invalid', reason }` | 不落每调用审计；装载期告警 `POLICY_ORG_INVALID_FALLBACK` 并对 `pathProtection` 执行 fail-closed 锁定（§4.6） |
| 路径无法归一化（`ELOOP`、权限不足、无基目录） | `POLICY_PATH_UNRESOLVABLE`（沿用既有码） | `target: 'path-unresolvable'`、`rule: 'path-unresolvable'` |
| 追加配置模板无法展开或含未知键/通配 | `POLICY_CONFIG_INVALID`（装载期） | 不落审计，只报配置键路径与原因 |
| 本机关闭被组织信封锁定的开关 | `POLICY_RULE_LOCKED`（装载期） | 不落审计，只报开关键路径与信封来源 |

**隐私脱敏硬约束（闭合 `audit.mjs` 与 `gate.mjs` 泄露缺口）**：
- `audit.mjs` 的允许字段白名单为 `ALLOWED_FIELDS`，参数摘要函数为 `summarizeParams`；`gate.mjs` 的语义拒绝字段组装函数为 `semanticFields`，参数摘要辅助函数为 `summarizeArguments`。
- `gate.mjs:391` 的 `semanticFields` 对 `target` 调用 `redactPath(target)` 会保留路径**尾 4 段**（`audit.mjs:59` `REDACT_SEGMENTS = 4`），若传入用户隐私路径（如 `$HOME/Documents/某项目底稿/合同.pdf` 展开后的绝对路径）会直接把用户名与隐私目录名写入审计 JSON。因此，`globalPathStage` 参照 `storeStage`（`gate.mjs:921` 传入 `verdict.artifact`），将 `target` 固定传脱敏类别标识（`sensitive-path` / `system-path-write` / `sensitive-ancestor` / `path-unresolvable`），**绝不传入原始路径**。
- `globalPathStage` 写出的拒绝/放行审计记录**不携带 `params` 字段**，且在 `audit.mjs` 的 `summarizeParams` 与 `gate.mjs` 的 `CONTENT_ARG_KEYS` / `summarizeArguments` 中补齐对 `file_path`、`command`、`script`、`text` 的脱敏/占位处理，确保被拒的 `bash`/`pwsh` 命令原文不会以前 128 字符形式落入任何审计 JSON。
- **`ruleIds` 编号口径**：内置基线按固定类别标识记录（`builtin:sensitive-rw`、`builtin:system-write`，不带 `:<n>` 序号后缀）；组织层与用户层按层内配置出现顺序（从 1 开始）携带序号后缀（`org:sensitive-rw:<n>`、`org:system-write:<n>`、`user:sensitive-rw:<n>`、`user:system-write:<n>`）。

### 4.5 三层合并与优先级

| 层 | 来源 | 装载期校验 | 可否删除或放宽 |
|---|---|---|---|
| 内置基线 | 代码常量 | 平台过滤与模板展开告警 | 仅能由 `pathProtection` 开关控制（`pathProtection.sensitive` / `pathProtection.system`），且被组织锁定时不可关闭 |
| 组织基线 | 签名信封 `path_rules` | 验签 + 键白名单 + 模板语法校验 | 不可，本地配置无法覆盖 |
| 用户基线 | `paths.sensitiveAppend` / `paths.systemWriteAppend`、设置页、命令 | 键白名单 + 模板语法（禁 `*`）+ 变量可解析性 | 只能增删本人追加的条目 |

合并只做并集、按层去重保序；命中判定记录实际命中的最高层（优先级：内置 > 组织 > 用户，或按命中顺序归因），`ruleIds` 形如 `builtin:sensitive-rw`、`org:sensitive-rw:2`、`user:sensitive-rw:3`。

「冲突」在本方案里只有一种可判定形态：出现了排除语法或未知键（§4.3），本机配置在装载期报 `POLICY_CONFIG_INVALID`，组织信封由 `validateEnvelope` 判为 `invalid`。两层声明同一规范化路径不构成冲突，按幂等并集处理，只在组织条目与内置等价时额外记一条装载期诊断 `org:duplicate` 便于排查。

### 4.6 组织层路径基线（信封扩展与兼容策略）

- **信封扩展**：`org-policy.mjs` 的 `ENVELOPE_KEYS` 增加可选键 `path_rules: { sensitive?: string[], system_write?: string[] }`，键白名单仅限 `sensitive` 与 `system_write`，条目语法与 `checkTemplateList` 一致（拒绝 `*` 与排除语法）；不含该键的旧信封继续有效。签名覆盖新增键，签发侧需重新签名；`envelopeDigest` 与验签流程不变。
- **保留既有 `invalid` 契约 + fail-closed 降级**：现有 `org-policy.mjs:5-6` 与 `installer.mjs:166-175` 的契约为 `org.state === 'invalid'` 不阻断挂载、只降级受控写动作，`service.orgPolicy()` 返回 `{ state: 'invalid', reason }`。本方案**保持该既有契约不变**（不破坏 `test/org-envelope.test.mjs` 与 `docs/design/plugins/forge-policy.md`），但在 `org.state === 'invalid'` 时对全局路径保护执行 fail-closed 降级：
  1. 忽略受损信封中的 `path_rules`；
  2. 强制锁定内置 `pathProtection.sensitive = true` 与 `pathProtection.system = true`（即使本机配置设为 `false` 也不放开，装载期输出告警 `POLICY_ORG_INVALID_FALLBACK`）；
  3. 保留内置基线与用户追加层继续生效。
  若项目负责人后续裁定全面收紧为装载期抛 `POLICY_ORG_INVALID` 拒绝挂载，须作为破坏性契约变更单列并同步修订 `test/org-envelope.test.mjs` 与 `docs/design/plugins/forge-policy.md`（见 §7.2）。
- **版本协商与灰度策略**：沿用 `heluo.policy.org.v1` 新增 `path_rules` 会使未升级的旧客户端将其判为 `invalid`。发布须遵循以下兼容方案之一（推荐方案 A，待 §7.2 确认）：
  - **方案 A（先发端、后发信封，推荐）**：先发布支持 `path_rules`（且兼容不含 `path_rules` 旧信封）的新版客户端；待目标终端升级至最低版本后，签发侧再下发含 `path_rules` 的信封；
  - **方案 B（信封升版 `heluo.policy.org.v2`）**：新版客户端同时接受 `v1` 与 `v2`，旧端继续消费 `v1`，双轨签发过渡。
- 托管模式（信封验签通过）下用户层仍可追加、不可删减组织条目；设置页不展示也不允许改写组织来源的条目。

### 4.7 用户层个性化入口

三个入口共用同一份追加语义，只改变写入方式：

1. **配置**：`paths.sensitiveAppend` 与 `paths.systemWriteAppend`（§4.3），条目来源标记 `user:`。
2. **设置页**：由本包自带客户端面提供独立一级设置分区。
   - `package.json` 增加 `exports["./client"]` 与 `dsh.client` 声明，并把 `client.js` 加入 `files` 数组；
   - 按全仓 QA D-2 规范（参照 `forge-plugin-devops/test/delivery-selfcheck.test.mjs`），`client.js` 注册 `settings.section`（`id: 'forge-policy'`、`order: 25`，与 `forge-experts` 同值，是否改 26 见 §7.2）与同 id 的 `settings.section.icon`（盾牌/锁图标）**必须经 `ctx.slots.inject(...)` 等待槽位声明**；
   - 数据读取：通过 `service.pathProtectionState()`（或对应客户端桥接数据接口）读取托管模式、锁定状态与当前用户追加条目列表；
   - 分区内提供「受保护的个人隐私目录」列表，按保护级别二分：严格隐私写入 `paths.sensitiveAppend`，只读保护写入 `paths.systemWriteAppend`；
   - 添加目录走 `@deepseek-ai/dsh-client-ui-directory-picker-native`，保存走 `ctx.configEditor.edit(entry, change)`——YAML 注释保留、原子写、失败回滚、成功后对该条目热调和；
   - **只读降级**：若宿主环境缺少 `ctx.configEditor`，设置页降级为只读展示（禁用添加/删除按钮并提示用户直接编辑本机 `cordis.patch.yml`）；若原生目录选择器不支持任意目录拾取，退化为手填路径 + 装载期可解析校验，不改宿主。
3. **命令**：复用现有 `commands.register`（与 `audit-command.mjs` 同形），提供：
   - `/privacy-add <目录> [--write-only]`：默认追加到 `paths.sensitiveAppend`（严格隐私，读写全禁）；传入 `--write-only` 时追加到 `paths.systemWriteAppend`（只读保护，禁止写入）；
   - `/privacy-remove <目录>`：仅允许移除用户本人追加的条目（不可移除内置或组织条目），并提示移除结果；
   - **持久化与热生效**：`ctx.configEditor.edit` 仅在客户端侧可用；服务端命令面通过宿主本机配置写回接口（或原子更新本机 `cordis.patch.yml` 中 `forge-policy` 条目的 `paths.sensitiveAppend` / `paths.systemWriteAppend`）完成持久化；写入成功后立即在当前已挂载的策略服务实例上重新预规范化并原子替换内存中的 `sensitiveRoots` / `systemWriteRoots`（或触发热调和），实现会话内即时生效；若本机配置文件不可写，拒绝写入并提示原因，不静默仅改内存。

设置页与命令均只做加法（以及对本人追加条目的撤回）：没有「关闭敏感目录保护」的开关，托管模式下也不提供删除组织条目的入口。这与[策略判定模型设计 §2](../design/policy-model.md) 的边界一致。

### 4.8 拦截提示的隐私脱敏

用户自定义目录名本身常含隐私信息（如「某项目底稿」）。命中用户条目时返回统一通用文案，不含路径、目录名、条目原文与序号以外的任何标识：`受保护路径规则拒绝了这次访问：目标命中了用户配置的隐私保护范围。` 内置与组织条目同样只报类别。诊断定位依赖审计内的 `ruleIds`（内置基线记固定标识 `builtin:sensitive-rw` / `builtin:system-write`，组织与用户条目记分层序号 `org:<kind>:<n>` / `user:<kind>:<n>`），不靠提示文案回显，也不依赖审计 `target` 或 `params` 回显原文。

### 4.9 实施步骤与影响文件

以下按无前向依赖的拓扑顺序排列（工具提取与组织信封先行，再接入 `installer.mjs` 与 `gate.mjs`）：

| 步骤 | 文件 | 行为变化 | 单独可验证方式 |
|---|---|---|---|
| 1 | `packages/forge-core-policy/src/store-protection.mjs` | 导出 `PATH_TOOL_KEYS`、`COMMAND_TOOLS`、`RECURSIVE_TOOLS`、`stringLeaves`；`COMMAND_TOOLS` 与 `extractStoreTargets` 补 `pwsh`；`SHELLS` 补 `pwsh`/`powershell`/`cmd`；`SHELL_WORDS` 拆分重定向符与 `key=value` 路径值；修正 `expandVariables`（禁无 `$` 误匹配、支持 `\` 边界、`~` 回退、Windows `%VAR%` 与 PowerShell `$env:VAR`/`${env:ProgramFiles(x86)}`） | `test/store-protection.test.mjs` 既有用例全绿，新增重定向、PowerShell 变量、子 Shell、`pwsh` 与 Windows 变量用例，证明存档守卫口径未被放宽 |
| 2 | `packages/forge-core-policy/src/write-intent.mjs`（新增） | 从命令文本判定写重定向与 POSIX / Windows / PowerShell 变更命令，明确只读源复制的目标位判定与不确定时的 fail-closed 口径 | `test/write-intent.test.mjs`：各类命令的正反例、引号与转义、`cp /etc/hosts ./hosts` 等只读源复制用例 |
| 3 | `packages/forge-core-policy/src/paths.mjs` | 按 `platform === 'win32' ? path.win32 : path.posix` 隔离路径模块；`canonicalize` 剥离 `\\?\` / `\\.\` 前缀；新增跨平台全局基线常量、`BUILTIN_ROOT_EXACT_WRITE`（含 `/` 与 `$SYSTEMDRIVE/`）、段级 `*` 编译器、显式变量映射、装配期预规范化、三层合并与 `ruleIds` 分层归因，以及不带工作区前提的判定函数 | `test/paths.test.mjs`：Linux CI 上跑通三平台模板、Win32 `\\?\` 前缀、段级通配、`/` 与 `C:\` 精确匹配不扩散、符号链接、`..` 穿越、大小写、预规范化与三层 `ruleIds` |
| 4 | `packages/forge-core-policy/src/path-sources.mjs` | `PATH_SOURCE_KEYS` 增加 `file_path`，其余字段口径不变 | `test/path-sources.test.mjs` 补 `write` / `edit` 参数形状 |
| 5 | `packages/forge-core-policy/src/config.mjs` | `TOP_LEVEL_KEYS` 增加 `pathProtection`；`checkPaths` 增加白名单 `PATHS_KEYS`（拒绝 `exclude`/`allow`/`reset`/`override` 等未知键）；`checkTemplateList` 拒绝 `*`；`checkTemplateExpansion` 覆盖 `sensitiveAppend` / `systemWriteAppend`；`pathProtection` 默认 `{ sensitive: true, system: true }` 且不进 `RULE_KEYS` | `test/config.test.mjs`：合法追加、通配拒绝、未知键/排除语法拒绝、变量缺失、`pathProtection` 默认值与类型、`isObserveOnly` 不受影响 |
| 6 | `packages/forge-core-policy/src/org-policy.mjs` | `PROCESS_KEYS` 新增 `require_sensitive_path_protection` / `require_system_path_protection`；`ENVELOPE_KEYS` 新增可选键 `path_rules`（白名单 + 禁通配/排除语法）；验签覆盖新键并保持 `invalid` 返回契约 | `test/org-envelope.test.mjs`：旧信封兼容、锁定键类型校验、`path_rules` 验签、排除语法与未知键判 `invalid` |
| 7 | `packages/forge-core-policy/src/audit.mjs`、`packages/forge-core-policy/src/gate.mjs` | `audit.mjs` 的 `summarizeParams` 与 `gate.mjs` 的 `CONTENT_ARG_KEYS` 补齐 `file_path`/`command`/`script`/`text` 脱敏；`gate.mjs` 的 `preExecute` 新增 `globalPathStage`（位于 `storeStage` 后、`actionFor` 前），支持相对路径基目录解析，审计 `target` 固定传脱敏类别标识且不写 `params` | `test/gate-protected-paths.test.mjs` 与新增 `test/gate-global-paths.test.mjs`：工具体零调用、Shell 重定向/PowerShell 拦截、相对路径解析、审计 JSON 零路径与命令原文泄露 |
| 8 | `packages/forge-core-policy/src/installer.mjs` | 装配三份独立根列表并预规范化全局根；平台过滤与内置条目展开告警；`pathProtection` 关闭告警与 `POLICY_RULE_LOCKED` 校验；`org.state === 'invalid'` 时按既有契约不拒挂并对 `pathProtection` 执行 fail-closed 锁定（告警 `POLICY_ORG_INVALID_FALLBACK`）；更新 `OBSERVE_ONLY_NOTICE`；暴露 `service.checkGlobalPath` 与 `service.pathProtectionState`；注册 `/privacy-add` 与 `/privacy-remove` 命令及热生效逻辑 | `test/installer-store.test.mjs`、`test/org-envelope.test.mjs` 与新增命令用例：三层装配、组织锁定、invalid 降级锁定、`OBSERVE_ONLY_NOTICE` 文案、命令持久化与会话内热生效 |
| 9 | `packages/forge-core-policy/client.js`、`package.json` | 新增 `client.js`：经 `ctx.slots.inject(...)` 注册 `settings.section` 与 `settings.section.icon`（id `forge-policy`，order 25），读取 `pathProtectionState`，实现「隐私与安全」列表、原生选择器/手填退化、`configEditor` 保存与无 `configEditor` 只读降级；`package.json` 新增 `exports["./client"]`、`dsh.client`，并把 `client.js` 加入 `files`（当前为 `["src", "locale", "icon.svg", "README.md", "docs"]`） | `test/ui-contract.test.mjs`：槽位经 `ctx.slots.inject` 注册、id/order、只增不减、只读降级、保存走 config-editor；`test/package-shape.test.mjs` 断言 `files` 含 `client.js` |
| 10 | `docs/design/plugins/forge-policy.md`、`docs/design/verification/forge-policy.md` | 判定顺序、错误码、审计脱敏、命令与验证边界同步 | `node scripts/check-docs.mjs`（`pnpm check:docs`） |

调用方影响：`packages/forge-core-policy/src/index.mjs` 的既有导出面不变，只追加 `pathProtection` 解析结果、步骤 1 导出的四个符号以及 `service.checkGlobalPath` / `service.pathProtectionState`；仓库默认 `cordis.patch.yml` 无需改动即可获得默认开启的基线保护，仅在受控运维显式关闭（如 `pathProtection: { sensitive: false }`）或用户通过设置页/命令追加个人路径时写入本机 `cordis.patch.yml`。设置页与命令是本包首次引入客户端面与命令面，需同步 `package.json` 的 `dsh.client` 声明与设计文档。

## 5. 失败模式

| 场景 | 行为 | 用户可见结果 |
|---|---|---|
| 工具试图读取 `$HOME/.ssh/id_rsa` 或遍历 `$HOME/.aws` | 门禁在分发前拒绝，工具体零调用 | 提示命中敏感信息目录保护规则，不回显完整路径 |
| 工具试图修改 `/etc/hosts` 或 `C:\Windows\System32\drivers\etc\hosts` | 门禁在分发前拒绝，工具体零调用 | 提示命中操作系统核心目录写保护规则 |
| 命令行经符号链接、`cd $HOME/.ssh && cat config`、`echo x >/etc/hosts` 或 PowerShell `$env:USERPROFILE` 访问受保护路径 | 提取器展开 `cd`、重定向与变量后命中并拒绝，子进程零启动 | 提示命中对应保护规则，审计不含命令原文 |
| 追加配置的模板变量未定义、含通配 `*` 或含未知/排除键 | 装载期抛 `POLICY_CONFIG_INVALID`，拒绝挂载 | 明确指出配置键路径与错误原因 |
| 路径归一化抛 `ELOOP`、权限不足或写操作相对路径缺少基目录 | 按「无法确认」拒绝该次调用（`POLICY_PATH_UNRESOLVABLE`） | 提示路径无法确认，建议由人手动完成 |
| 设置页保存与并发编辑冲突 | `config-editor` 的 revision 检测与回滚，页面提示重试 | 配置保持原状，不产生半写入条目 |
| 原生目录选择器不可用或缺少 `configEditor` | 选择器退化为手填路径；无 `configEditor` 时页面降级为只读展示 | 用户仍可查看当前保护状态，并获得手动配置指引 |
| 命中用户追加条目 | 返回通用脱敏文案，审计 `target: 'sensitive-path'`、`ruleIds: ['user:sensitive-rw:<n>']`，不写 `params` | 提示与审计均不含目录名、路径与条目原文 |
| 受控运维把 `pathProtection` 某层置为 `false` | 该层不装配，装载期告警一次 `POLICY_PATH_PROTECTION_DISABLED` | 启动提示写明关闭了哪一层，运行期不再逐次告警 |
| `glob` / `grep` 以 `$HOME` 为根遍历 | 放行并记 `sensitive-ancestor-scan` 审计；目标落在敏感根内才拒绝 | 搜索可用，审计可见祖先扫描 |
| 组织信封键集或签名非法（`org.state === 'invalid'`） | 沿用既有契约不阻断挂载，降级受控写动作，并强制锁定内置 `pathProtection` 两层为开启（告警 `POLICY_ORG_INVALID_FALLBACK`），忽略受损 `path_rules` | `service.orgPolicy()` 报告 `invalid` 原因，内置敏感/系统保护仍强制生效 |

## 6. 验收

1. **敏感目录阻断**：离线用例验证 `read`、`write`、`edit`、`glob`、`grep`、`bash`、`pwsh` 访问内置敏感路径（含 `~` 展开、`..` 穿越、符号链接别名、Windows 大小写变体、`\\?\` 前缀、PowerShell `$env:` 变量、Chromium `Network/Cookies*`、macOS Firefox `Profiles/*` 与 `Profile */Login Data*` 段级通配）返回 `POLICY_SENSITIVE_PATH_DENIED`，执行器调用计数为 `0`。
2. **系统目录保护**：离线用例验证 `write`、`edit`、`working_directory` 与写命令（含重定向 `echo x >/etc/hosts`、`dd of=/etc/hosts`、POSIX `ln`/`touch`/`mkdir`、Windows/PowerShell `Set-Content`/`del`/`Remove-Item`）作用于内置系统目录返回 `POLICY_SYSTEM_PATH_WRITE_DENIED`；验证 `/` 与 `$SYSTEMDRIVE/` 只按精确匹配生效；验证 `read`、只读命令读取 `/etc/hosts` 与只读源复制 `cp /etc/hosts ./hosts` 正常放行；验证 Linux `/var/tmp` 与 macOS `$TMPDIR` 下写入不受阻。
3. **路径键覆盖**：`write` / `edit` 用 `file_path` 传参时能命中基线，证明 `PATH_SOURCE_KEYS` 缺口已闭合。
4. **单调收紧与配置校验**：`paths` 下出现 `exclude` / `allow` / `reset` / `override` 等未知键或条目含 `*` 通配时装载期报 `POLICY_CONFIG_INVALID`；`paths.sensitiveAppend` / `paths.systemWriteAppend` 变量缺失报 `POLICY_CONFIG_INVALID`；合法追加项正常生效。
5. **默认开启与锁定**：未配置 `pathProtection` 时两层装配即生效；无组织锁定时 `pathProtection.sensitive: false` 只产生一条装载期 `POLICY_PATH_PROTECTION_DISABLED` 告警且不写每调用审计；`isObserveOnly` 在七个规则开关全关时仍返回 `true`，且 `OBSERVE_ONLY_NOTICE` 文案准确反映全局基线仍生效；组织信封锁定后同一配置在装载期抛 `POLICY_RULE_LOCKED`。
6. **审计脱敏**：拒绝记录整行 JSON 不含本机绝对路径、用户隐私目录名、用户追加的条目原文与被拒命令原文（`target` 为固定脱敏类别标识，`ruleIds` 符合 `builtin:<kind>` / `org:<kind>:<n>` / `user:<kind>:<n>`）。
7. **用户层追加与热生效**：配置与 `/privacy-add <目录>` / `/privacy-add <目录> --write-only` 追加的目录在当前会话即时生效并在 `read`、`write`、`bash` 上被拒绝，`/privacy-remove <目录>` 移除后恢复；托管模式下组织条目不可删、用户条目可删。
8. **组织层下发与 `invalid` 契约**：签发含 `path_rules` 的信封后组织目录生效；无该键的旧信封装载不报错；组织条目与内置等价时按幂等并集处理并记 `org:duplicate`；信封含排除语法、未知键或验签失败时沿用既有 `invalid` 契约不阻断挂载，并对 `pathProtection` 执行 fail-closed 锁定。
9. **设置页只增不减与槽位规范**：以假 `configEditor` 断言两种保护级别分别写入 `paths.sensitiveAppend` 与 `paths.systemWriteAppend` 并在回读中可见；`settings.section` 与 `settings.section.icon` 经 `ctx.slots.inject(...)` 注册且 id 均为 `forge-policy`、order 为 25；缺少 `configEditor` 时降级为只读展示；页面不渲染关闭保护的开关与删除组织条目的入口。
10. **全量检查**：`node --test packages/forge-core-policy/test/*.test.mjs`、`pnpm check`、`node scripts/sensitive-scan/verify.mjs --base origin/main --head HEAD` 全部通过。

## 7. 裁定与待核验

### 7.1 已裁定（项目负责人，2026-12-10）

| 事项 | 裁定结论 |
|---|---|
| 内置基线的开关模型 | 两个独立开关 `pathProtection.sensitive` 与 `pathProtection.system`，默认开启；受控运维场景可显式关闭；组织信封可锁定为开启并禁止本机关闭。开关不并入七个规则开关，以免默认 `true` 破坏 `DEFAULT_RULES` 全 `false` 与 `isObserveOnly` 契约 |
| 是否补充企业特有目录 | 暂不写入内置清单，保持通用基线；企业目录由组织信封 `path_rules` 下发 |
| 浏览器数据防护范围 | 只锁凭据核心文件（`Login Data*`、`Cookies*`、`Network/Cookies*`、`Local State`、`Web Data*`、Firefox `logins.json`/`key4.db`），不封整个浏览器目录；放行 `DevToolsActivePort` 与 `$DSH_HOME/browser-profiles/**` 等自动化目录 |
| 设置页归属与侧栏位置 | 由 `@heluo/forge-core-policy` 自带客户端面承载，不放入 `forge-plugin-xiaoyuan` 或 `forge-core-iam`；经 `ctx.slots.inject(...)` 注册独立一级设置分区 `forge-policy`（order 25，介于既有 20 与「企业研发工具」30 之间），并注册同 id 的盾牌/锁图标 |

### 7.2 待核验

| 问题 | 责任方 | 截止 |
|---|---|---|
| 设置分区 order 25 与 `forge-experts`「专家智能体」同值：保持 25 接受同序，或改 26 取确定次序 | 项目负责人 | 实施开始前 |
| 组织信封 `org.state === 'invalid'` 口径：确认保持既有「不拒挂 + 降级写动作 + `pathProtection` fail-closed 锁定」契约，还是作为破坏性变更全面改为装载期抛 `POLICY_ORG_INVALID` 拒绝挂载 | 项目负责人 | 实施开始前 |
| 组织信封 `path_rules` 的版本兼容策略：采用方案 A（先发端、后发信封）还是方案 B（升版 `heluo.policy.org.v2`） | 项目负责人与安全签发方 | 代码合入前 |
| macOS Safari 凭据路径（`$HOME/Library/Safari`，已受系统 TCC 约束）是否需同步纳入内置敏感清单 | 项目负责人 | 实施开始前 |
| Windows 盘符大小写、8.3 短文件名、Junction 与符号链接归一化，以及 macOS `/private` 等价路径的实际行为 | 平台组（三平台实机） | G2 |
| 原生目录选择器当前只服务工作区目录流程，能否直接用于任意目录拾取；不可用时按手填路径退化 | 实施者（宿主实机） | 实施开始前 |
