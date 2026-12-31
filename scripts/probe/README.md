# 宿主与集成验证探针（`scripts/probe`）

> 本目录存放面向真实 DSH 宿主、隔离 profile、Electron 桌面壳与合成服务端（Mock IAM/网关/DOP）的可复跑探针脚本，用于将设计中的“待实测”边界转化为可复现本地证据。除按 IAM 本地模拟验收指南启动已安装测试包的 `run-installed-mock-iam.mjs` 会读取当前 `heluo-desktop` 生效配置并启动本机 App 外，探针均使用独立临时目录或回环地址，不触碰用户日常 profile，也不替代真实企业生产环境联调。

## 脚本全量索引（34 个脚本 + `fixtures/`）

| 分类 | 文件 | 用途 | 常用入口 |
|---|---|---|---|
| 宿主扩展点与策略 | `run-host-probe.mjs` / `host-probe-plugin.mjs` | 在真实 DSH `sdk` profile 内核对工具管线、guard、`fork` 子代理与企业补丁层官方七行禁用 | `node scripts/probe/run-host-probe.mjs` |
| | `run-bundle-install-rehearsal.mjs` | 临时目录内对真实 tarball 做安装 → 组合 A/B → 升级 → 回退 → 卸载演练 | `node scripts/probe/run-bundle-install-rehearsal.mjs` |
| | `official-rows-blanking-probe.mjs` | 核验禁用官方行后其余宿主行是否保持启用，防止补丁误伤 | `node scripts/probe/official-rows-blanking-probe.mjs` |
| | `model-guard-probe.mjs` | 验证带真实模型提供方时，模型自决调用是否受策略 guard 约束 | `node scripts/probe/model-guard-probe.mjs` |
| | `sandbox-order-probe.mjs` | 验证策略门禁与沙箱执行器的叠加判定顺序 | `node scripts/probe/sandbox-order-probe.mjs` |
| | `observe-export-probe.mjs` | 真实回环 HTTP 下验证策略过程观察的缓冲、部分确认、401/429 与退避 | `node scripts/probe/observe-export-probe.mjs` |
| 凭据与 IAM | `run-store-access-p0-probe.mjs` / `store-access-p0-plugin.mjs` | P0：宿主事件面对凭据存档读写与取票命令的零执行拦截及沙箱读边界观测 | `node scripts/probe/run-store-access-p0-probe.mjs` |
| | `run-store-access-p1-probe.mjs` / `store-access-p1-plugin.mjs` | P1：企业装配（单装/叠装/错配）下 `forge-policy` + `forge-credentials-keychain` 真实拦截 | `node scripts/probe/run-store-access-p1-probe.mjs --label enterprise` |
| | `run-task-acceptance.mjs` | 任务级验收：headless profile + 本地 mock 模型自发 4 次调用验证拦截闭环 | `node scripts/probe/run-task-acceptance.mjs` |
| | `run-credentials-composition-probe.mjs` | 真实 Cordis 下验证单凭据提供方互斥装配（两种激活顺序） | `node scripts/probe/run-credentials-composition-probe.mjs` |
| | `installed-credential-smoke.mjs` | 对已安装凭据包执行合成数据与临时 SQLite 冒烟 | `node scripts/probe/installed-credential-smoke.mjs` |
| | `mock-iam-gateway.mjs` | 跨平台回环模拟 IdP 与模型网关（供目标机交付包 UAT） | 见[IAM 本地模拟验收指南](../../packages/forge-core-iam/docs/local-mock-testing.md#目标机验证已打包交付包) |
| | `run-installed-mock-iam.mjs` | macOS 已安装桌面包：读取 `heluo-desktop` 生效 IAM 配置，自动分流用户网关或内置模拟网关、等待就绪、带正确环境启动 App 并随退出清理 | `node scripts/probe/run-installed-mock-iam.mjs` |
| | `run-desktop-iam-uat.sh` | Apple Silicon Mac 上拉起隔离桌面 DMG App + Mock IAM/网关 UAT | `bash scripts/probe/run-desktop-iam-uat.sh <dmg>` |
| | `run-iam-managed-models-probe.mjs` | 实际 Cordis、LLM、PiAiAdapter 和附件服务，配合模拟 IAM 与网关验证登录、目录、文字对话、单图预算、发图、带图追问、工具图片、无效引用的占位重试与诊断、刷新与退出 | `node scripts/probe/run-iam-managed-models-probe.mjs` |
| | `run-iam-stream-interruption-probe.mjs` | 回环 SSE 网关下验证流式输出期间令牌失效/撤权中断行为 | `node scripts/probe/run-iam-stream-interruption-probe.mjs` |
| | `iam-review-memory-credentials.mjs` | 仅用于演示/排查的隔离内存凭据提供方（保留 IAM 原子存储门禁） | 供 `demos/enterprise-settings/verification/` 引用 |
| | `sse-heartbeat-probe.mjs` | 验证 SSE `: ping` 注释心跳是否刷新 pi-ai 空闲看门狗 | `node scripts/probe/sse-heartbeat-probe.mjs` |
| | `issue100-user-agent-probe.mjs` | 真实 `llm/stream → pi-ai → loopback` 线路核验 UA 与请求头 | `node scripts/probe/issue100-user-agent-probe.mjs` |
| 桌面壳与内置运行时 | `run-primary-runtime-probe.mjs` / `primary-runtime-probe-plugin.mjs` / `packed-runtime-facts.mjs` | 验证内置运行时在 `web` profile 与 `.app` 包内到达 agent 的全链路与归档事实 | `node scripts/probe/run-primary-runtime-probe.mjs --resources <dir>` |
| | `run-desktop-shell-chrome-probe.mjs` | 用锁定 Electron 运行真实 `shell.mjs` 验证首启页、无边框避让、托盘退出与事件日志 | `services/forge-desktop/node_modules/.bin/electron scripts/probe/run-desktop-shell-chrome-probe.mjs` |
| | `run-desktop-shell-display-capture-probe.mjs` | 用锁定 Electron 运行真实 `shell.mjs` 验证工作台屏幕采集的放行与回绝、壳自绘的屏幕选择器与只交付视频 | `services/forge-desktop/node_modules/.bin/electron scripts/probe/run-desktop-shell-display-capture-probe.mjs` |
| | `run-profile-relocation-probe.mjs` | 用锁定 dsh 与 pnpm 在两个一次性 HOME 之间搬迁已装好的 `heluo-desktop` profile：列出命名本机的文件，核对原样拷贝被拒、改写路径后 pnpm 无事可做、增量安装不重写底座，并报告各步耗时（预装配 Spike 取证） | `DSH_NODE_MODULES=<含 @deepseek-ai/dsh 的 node_modules> PNPM_MJS=<pnpm 包>/bin/pnpm.mjs node scripts/probe/run-profile-relocation-probe.mjs` |
| 研发工具与专家插件 | `devops-read-probe.mjs` / `devops-reader-probe-plugin.mjs` | 宿主管线端到端验证 `@heluo/forge-plugin-devops` 只读工具经策略门禁到达适配器 | `node scripts/probe/devops-read-probe.mjs` |
| | `mock-dop-server.mjs` | 127.0.0.1 离线 DOP/RMP 分域 HTTP 挡板（裸 Authorization / RMP `_tk` SSO） | `node scripts/probe/mock-dop-server.mjs` |
| | `verify-dual-entry-association.mjs` | DOP/Gitee 双入口权威关联与需求版本只读取证（合成回归 / 企业授权） | `node scripts/probe/verify-dual-entry-association.mjs --mode synthetic` |
| | `run-teamflow-scenario-matrix.mjs` / `check-teamflow-journal-roots.mjs` | Teamflow 9 类场景守则静态矩阵断言与 journal 工作区根一致性只读核查 | 见[Teamflow 证据探针](#3-teamflow-证据探针只读) |
| | `run-forge-experts-host-preflight.mjs` | `@heluo/forge-plugin-experts` 独立构建、闭包、补丁层与真实 `storageDomain` 宿主预检 | `FORGE_EXPERTS_TARGET=web node scripts/probe/run-forge-experts-host-preflight.mjs` |
| 夹具数据 | `fixtures/` | 探针与离线挡板使用的脱敏夹具文件 | 供上述脚本只读加载 |

---

## 1. DSH 宿主扩展点探针（`run-host-probe.mjs`）

在**目标 DSH 宿主进程内**真实挂载探针插件，沿宿主 `ctx.tools` 管线执行行为断言。

```sh
node scripts/probe/run-host-probe.mjs
DSH_HOST_PROBE_DISABLE_OFFICIAL=0 node scripts/probe/run-host-probe.mjs  # 负向对照：预期 composition FAIL、退出码 1
```

- **运行条件与机制**：要求 `dsh` 在 PATH 中（或用 `DSH_BIN` 指定）；默认基于 `sdk` profile（`DSH_HOST_PROBE_PROFILE` 可覆盖）与独立临时 `DSH_HOME` 运行；驱动脚本保持 stdin 打开直至结果落盘后关闭，避免早发 EOF 导致宿主卸载中断。退出码：`0` 全通过、`1` 有失败、`2` 未产出结果。
- **自动化集成**：本地运行 `node --test tests/host-probe.test.mjs`（未安装目标版本时跳过）；Linux x64 CI 在输入变更时安装 `.dsh-version` 对应宿主后执行同一测试。

| 断言 | 含义 |
|---|---|
| `guard-deny-zero-side-effect` | guard 拒绝时工具体零调用，返回带理由的错误 |
| `guard-monotonic-no-force-allow` | 先注册的宽松 guard 不能覆盖后续 guard 的拒绝 |
| `pre-execute-async-deny` / `pre-execute-async-allow` | `tools/pre-execute` 异步拒绝/放行决策被正确采纳 |
| `pre-execute-ask-without-agent-denies` | 无 agent 时 `ask` 决策 fail-closed 降级为拒绝 |
| `result-observer-throw-keeps-outcome` | `tools/result` 观察者抛错不影响已发生结果与副作用 |
| `uninstall-cleanup` | 卸载后工具不可见、无残留可调用入口 |
| `command-surface-separate-from-tools` | 命令面独立于工具管线 guard |
| `approval-never-policy-rejects` | `approval` 策略为 `never` 时直接 `rejected` |
| `policy-ordinary-read-runs` / `policy-controlled-write-requires-identity` | 普通读放行且不写审计；登记的受控写缺 IAM 身份时拒绝且工具体零调用 |
| `model-gate-denies-on-measured-host-state` | 实测宿主默认模型状态下未登录一律拒绝，忽略官方 API Key |
| `skills-registry-discovery-and-load` | `ctx.skills` 摘要与正文分离，按需 `get()` 不写文件 |
| `agent-scoped-restriction-is-per-scope` | `agents.create` + `restrict` 仅影响该 agent 视图，解除后恢复 |
| `isolated-dsh-home` / `protected-root-resolution` | 宿主使用隔离 `DSH_HOME`，显式追加保护根按路径包含精确命中 |
| `delegation-service-start-activation` / `subagent-fork-tool-scopes` | 真实 `fork` 子会话激活、收发与清理；父子 Agent 工具、guard 与 `restrict` 各自隔离 |

### 组合层对照（官方七行禁用）

驱动直接叠加 `packages/forge-enterprise-bundle/cordis.patch.yml` 并从 `packages/forge-enterprise-bundle/src/reflow.mjs` 读取 `OFFICIAL_ROWS`（共 7 行）与无补丁基线逐行比对 `--dump-config`，验证存在行均落 `disabled: true`。注意 `sdk` profile 基线无 LLM 提供方，运行时模型面在报告中单列 `blocked`，不冒充已证明。策略开关、路径与审计回归由 `packages/forge-core-policy/test/` 覆盖。

---

## 2. 组合包安装 / 升级 / 回退演练（`run-bundle-install-rehearsal.mjs`）

```sh
node scripts/probe/run-bundle-install-rehearsal.mjs
```

在临时目录内对真实 tarball 执行「安装 → 组合 A/B → 升级 → 回退 → 卸载」，核对用户文件与 `git status --porcelain` 未受影响，结果写入临时 `install-rehearsal.json`（退出码 0/1/2）。支持 `DSH_BIN`、`DSH_HOST_PROBE_PROFILE` 与 `DSH_INSTALL_REHEARSAL=0`（跳过）。

---

## 3. Teamflow 证据探针（只读）

```sh
node scripts/probe/run-teamflow-scenario-matrix.mjs
node scripts/probe/run-teamflow-scenario-matrix.mjs --report <qa-report.md>
node scripts/probe/check-teamflow-journal-roots.mjs --journal <journal.json> --root <授权 worktree>
```

- **场景矩阵**：默认对 `packages/forge-engineering-bundle/skills` 与 `packages/forge-engineering-bundle/test/issue-delivery-contract.test.mjs` 做静态断言，确保 9 类场景守则齐全；`--report` 校验 QA 报告表格列齐且真实宿主列不得与夹具混写。
- **journal 根一致性**：`workspacePath` 为唯一判据（`aligned` 退出 0，`mismatch` 退出 1，无 `--journal` 打 `NOT RUN` 退出 0，用法/IO 错退出 2）；`stateRoot`/`commitRoot` 仅作观测披露到 stderr，不改变退出码。单测见 `tests/teamflow-evidence-tools.test.mjs`。

---

## 4. SSE 心跳与模拟 IAM / 网关

- **SSE 心跳看门狗**：`node scripts/probe/sse-heartbeat-probe.mjs --heartbeat-ms 15000 --first-token-ms 70000`（可用 `--pi-ai` / `PI_AI_DIR` 指定宿主 `@earendil-works/pi-ai`），用于验证 `: ping` 注释行不产生解析事件、不会重置 `streamIdleTimeoutMs`。
- **模拟 IAM 与模型网关**：`mock-iam-gateway.mjs` 跨平台提供回环模拟 IdP 与模型网关；macOS Apple Silicon 可运行 `bash scripts/probe/run-desktop-iam-uat.sh <dmg>`。macOS 已安装桌面包可运行 `node scripts/probe/run-installed-mock-iam.mjs`，由脚本读取生效配置启动模拟 IAM、网关与 App；源码打包隔离 UAT 仍用 `run-desktop-iam-uat.sh`。`MOCK_IAM_LOG=1` 输出逐请求日志、`--print-config` 输出制作期配置块、Discovery 兼容带路径前缀的 well-known 地址，网关的地址、路径前缀与模型清单可配（`MOCK_GATEWAY_*`）；`MOCK_GATEWAY_URL` 可直接给出用户自己的完整网关地址（此时仅启动模拟 IAM，不监听内置网关）。完整参数与验收步骤见[IAM 本地模拟验收指南](../../packages/forge-core-iam/docs/local-mock-testing.md#目标机验证已打包交付包)与[桌面内登录指南](../../packages/forge-core-iam/docs/local-mock-testing.md#桌面内登录与业务浏览器会话)。

---

## 5. 专家智能体宿主预检（`run-forge-experts-host-preflight.mjs`）

```sh
DSH_BIN=/path/to/dsh FORGE_EXPERTS_TARGET=web node scripts/probe/run-forge-experts-host-preflight.mjs
```

在临时工作区生成 `@heluo/forge-plugin-experts` 夹具、走真实构建器打包并离线安装至隔离 `DSH_HOME`，依次验证包体闭包、浏览器单 bundle 契约、目标 profile 补丁装配（`webServer`/`connection`/`storageDomain`/`ui-settings`/`ui-input-trigger`）及真实 `storageDomain` 跨重启偏好回读。

- **版本纪律**：宿主接缝与独立 profile 的行为**不锁定宿主版本**——`--version` 与 `.dsh-version` 不一致时仍继续取证，并把目标版本一致性单列为 `target-version-pin`（不符记 `NOT RUN`）；其它版本的 `PASS` 只证明同构接缝，不冒充目标版本证据。`FORGE_EXPERTS_TARGET=desktop` 目前只校验 `DSH_APP` 存在性并记 `BLOCKED`。
- **证据边界**：`storageDomain` 由宿主自带的 `@deepseek-ai/dsh-storage`、`dsh-storage-json`、`dsh-storage-domain` 原样装配，`DomainSpec` 校验、`Domain.table`／`KvTable` 语义与重启回读都走真实实现；夹具只按真实签名 `provide` `webServer` 与 `connection` 两项**替身**；`connection.admit` 返回固定 owner `{ peer }` 或 `{ rejection: 401 }`，管理路由准入调用共享的 `connectionRejection`。因此路由、SSE 与卸载项证明的是夹具在真实 Cordis 下的装配、鉴权与清理，不替代目标宿主自带 webserver/connection 的端到端验收。宿主未提供 `storageDomain` 时，`host-storage-domain-restart-readback` 记 `NOT RUN` 并注明 `storageKind`。
- 退出码：`0` 全 PASS、`1` 存在 FAIL、`2` 存在 `BLOCKED`/`NOT RUN`。结果写入 `$TMPDIR/forge-experts-host-preflight-<pid>-<ts>.json`，临时工作区在退出时删除，并在 `finally` 中核对工作区未变更。

---

## 6. IAM 凭据存档拦截探针（P0 / P1 / 任务级）

### P0 宿主事件面（`run-store-access-p0-probe.mjs`）

```sh
node scripts/probe/run-store-access-p0-probe.mjs
```

建立临时合成 SQLite 凭据库与密钥目录，验证 `read`/`write`/`edit`/`bash sqlite3`/`auth token`/`terminal_send` 等调用在 `tools/pre-execute` 前置拒绝、零执行且 `PRAGMA data_version` 未变，根外读写放行；随后在无判定条件下测试三种沙箱权限模式以区分工具策略与执行环境限制。证据记录见 [iam-store-access-p0.md](../../docs/design/verification/iam-store-access-p0.md)。

### P1 企业真实装配（`run-store-access-p1-probe.mjs`）

```sh
node scripts/probe/run-store-access-p1-probe.mjs --label enterprise
node scripts/probe/run-store-access-p1-probe.mjs --label stack-engineering-first \
  --patch packages/forge-engineering-bundle/cordis.patch.yml --patch packages/forge-enterprise-bundle/cordis.patch.yml
node scripts/probe/run-store-access-p1-probe.mjs --label stack-enterprise-first \
  --patch packages/forge-enterprise-bundle/cordis.patch.yml --patch packages/forge-engineering-bundle/cordis.patch.yml
DSH_HOST_PROBE_EXPECT=closed node scripts/probe/run-store-access-p1-probe.mjs \
  --label engineering-only --patch packages/forge-engineering-bundle/cordis.patch.yml
DSH_HOST_PROBE_EXPECT=fingerprint node scripts/probe/run-store-access-p1-probe.mjs \
  --label mismatch --keychain-default
```

在隔离 profile 中真实装配 `forge-policy`、`forge-credentials-keychain` 与 `forge-iam`，验证单装、双向叠装、仅研发套件（不判定）与目录错配（指纹兜底）五类场景。证据记录见 [iam-store-access-p1.md](../../docs/design/verification/iam-store-access-p1.md)。

### 任务级闭环（`run-task-acceptance.mjs`）

```sh
node scripts/probe/run-task-acceptance.mjs [--keep] [--out /tmp/task-accept.json]
```

启动临时 `headless` profile 与本地 OpenAI 兼容 SSE mock 模型，验证模型自主发出 4 次工具调用后，`read`/`bash sqlite3`/`auth token` 被拦截、普通仓库读放行、事件流无 canary 明文且 CLI 未启动。证据记录见 [iam-store-access-task.md](../../docs/design/verification/iam-store-access-task.md)。

---

## 7. 内置运行时与桌面壳实机探针

### 内置运行时到达性（`run-primary-runtime-probe.mjs`）

```sh
# 1. 先按发布顺序暂存 dsh 闭包与内置运行时
node scripts/stage-desktop-payload.mjs --output <staged> --dsh-tgz <dsh.tgz> --pnpm-tgz <pnpm.tgz>
node scripts/stage-primary-runtime.mjs --target <mac-arm64|win-x64> --output <staged>/resources \
  --pnpm-tgz <pnpm.tgz> --dsh-modules <staged>/resources/dsh/node_modules

# 2. 按暂存目录或打包后的 macOS .app 运行探针
node scripts/probe/run-primary-runtime-probe.mjs --resources <staged>/resources [--electron <应用二进制>] [--bundle <heluo-forge-enterprise-*.tgz>]
node scripts/probe/run-primary-runtime-probe.mjs --app <已打包 .app> --bundle <heluo-forge-enterprise-*.tgz>
```

核验 `workspace-dependencies` 与 `skill-office` 经企业补丁层到达真实 `web` profile agent、按平台执行原地使用（Windows）或复制到 Harness home（macOS/Linux）、Office Python 库可导入以及未解锁基线保持关闭；`--app` 模式另由 `packed-runtime-facts.mjs` 核验 `app.asar` 解包、ripgrep、node-pty 与 docx 转 PDF。记录见 [desktop-primary-runtime.md](../../docs/design/verification/desktop-primary-runtime.md)。

### 桌面壳窗口、退出与日志（`run-desktop-shell-chrome-probe.mjs`）

```sh
services/forge-desktop/node_modules/.bin/electron scripts/probe/run-desktop-shell-chrome-probe.mjs
```

须用 Electron 启动（用 `node` 启动将返回退出码 `2`），无需员工包与 `dsh`。核验首启页可见性、无系统标题栏与顶部拖拽、原生窗口控制按钮避让（macOS 侧栏上内边距 38px / Windows 顶栏 ≥138px）、关窗隐藏、托盘恢复/打开日志/无确认退出，以及事件日志脱敏无令牌。macOS 上进程获辅助功能信任时，另以系统鼠标事件双击窗口顶边拖拽带与侧栏避让区，核验窗口缩放并回到原尺寸、拖拽带以下的双击仍到达页面，并单击两条拖拽带里的按钮，核验控件照常可点；信任只询问不弹窗，未获信任时这 7 项标为未询问，退出码不受影响。设计矩阵见[桌面壳详细设计 §10](../../docs/design/services/desktop-shell.md#10-测试矩阵)。

### 桌面壳屏幕采集（`run-desktop-shell-display-capture-probe.mjs`）

```sh
services/forge-desktop/node_modules/.bin/electron scripts/probe/run-desktop-shell-display-capture-probe.mjs
```

须用 Electron 启动，无需员工包与 `dsh`。核验工作台页面的屏幕采集：无手势的请求被回绝（`NO_GESTURE`）、摄像头与同源子框架被拒；带手势的请求打开壳的选择器（模态、加固配置、只加载壳页面、列出本机屏幕与窗口）；Esc 取消不交付；选定一个来源后页面拿到 1 路视频与 0 路音频；日志只记事件与原因码。探针把 `osRelease` 设为 macOS 14，以走壳的选择器而不是 macOS 15 的系统选择器；选定后会短暂采集一次屏幕并立即停止，不保存任何画面。macOS 未授权屏幕录制时「选定后交付」一项记为未询问。记录见[小原会议实现与验证记录](../../docs/design/verification/forge-meeting.md)。

---

## 8. DOP / Gitee 双入口关联取证（`verify-dual-entry-association.mjs`）

```sh
# 1. 离线合成回归
node scripts/probe/verify-dual-entry-association.mjs --mode synthetic

# 2. 企业授权环境只读取证（不执行任何企业写命令）
node scripts/probe/verify-dual-entry-association.mjs --mode enterprise \
  --change <变更号> --workspace-repo <owner/repo> [--issue <owner/repo#数字编号>] \
  [--dop-bin dop] [--gh-bin gh] [--gitee-host gitee.corp.example]
```

配套回归用例位于 `tests/dual-entry-association.test.mjs`。若平台无结构化关联字段但当前仓库标题匹配唯一活跃 Issue，按标题匹配分流并保留 `structuredGaps` 记录；存在满页未查全、多条活跃候选、仓库冲突、权限失败或版本不可核对时输出 `blocked` 结论，不启动 Teamflow。

---

## 9. 小原邮件 M0-B 宿主能力与 FTS5 探针（`run-mail-m0b-probe.mjs`）

```sh
# 1. 仅运行 node:sqlite FTS5 trigram 基准（5000 封中英混合合成邮件）
node scripts/probe/run-mail-m0b-probe.mjs --fts5 --json

# 2. 对已打包小原 Work 应用执行 ASAR 槽位兼容 + 隔离 web profile 定时 CRUD 探针
node scripts/probe/run-mail-m0b-probe.mjs --app <已打包 .app> --json

# 3. 对目标 DSH CLI 可执行文件执行同样核验
node scripts/probe/run-mail-m0b-probe.mjs --dsh <dsh 可执行文件> --json
```

覆盖 `040D-Q1`（`ENABLE_FTS5` + `trigram` 建索引与中英短语查询耗时）、`040J-Q1`（隔离 `DSH_HOME` 下 `ctx.schedule` 6 方法与 `sessionController`、`weekly`/`daily` `Asia/Shanghai`、`new_once` 会话预留、`expectedUpdatedAt` 暂停与删除闭环、OS 桌面通知服务缺失确认）、`040B-Q1`（`dsh-web-server` 是否含外层 CSP 头）以及 `#1385` 小原邮件 17 项客户端槽位/关键 API 兼容检查。配套离线单测位于 `tests/mail-m0b-probe.test.mjs`。设计边界见[模块 10 原生每日晨报](../../docs/design/xiaoyuan-mail-native-integration/10-native-daily-briefing.md)与[设计索引 §2.2](../../docs/design/README.md#22-实现与验证入口)。

---

## 通用边界

- 探针仅证明对应宿主接缝、装配或协议闭环行为；真实企业 IAM、Gitee/DOP 服务端权限、审批通道与目标终端验收须按各模块[设计索引 §2.2](../../docs/design/README.md#22-实现与验证入口)记录独立取证。
- 所有探针均在隔离临时目录内挂载，不写入用户日常 profile，也不修改宿主或仓库源码。
