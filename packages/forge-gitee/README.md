# @heluo/forge-gitee

状态：可用（本地实现与离线用例全绿；只读字段投影与 argv 形状已按实测规格 [docs/contracts/gh-cli-spec.md](../../docs/contracts/gh-cli-spec.md) 对齐；真实企业凭据、写命令与双端宿主实机验收见[未验（NOT RUN）](#未验not-run)及[实现与验证记录](../../docs/design/plugins/forge-gitee.md#实现与验证记录)）。

> 河洛（Heluo Forge）Gitee 代码托管与研发交付扩展：作为仓库、Issue、PR 事实的唯一来源，向宿主提供 11 个固定枚举工具（3 读 + 1 只读判定 + 1 版本快照 + 4 受控写 + 2 本地/远端 git）与 Web 设置页。

## 核心能力与概览

| 项 | 内容 |
|---|---|
| 包名 / 形态 | `@heluo/forge-gitee` · 可独立打包的企业扩展（`cordis.patch.yml` + Host `src/` + Web Client `client.js`） |
| 前置依赖 | 须在同一 profile 安装并选择精确匹配的[企业底座](../forge-enterprise/README.md)（源码 `workspace:*`，发布为精确版本）；`react` 为宿主可选 peer；兼容 DSH 见 `package.json` 的 `engines.dsh` |
| 核心职责 | `gitee.*` 只读查询（仓库 / Issue / PR）、只读交付判定、代码版本快照、受控写（Issue、PR、审查发布与留痕）、本地 `git commit` 与受控 `git push`、Web 设置页配置 |
| 不负责 | 不重写 Gitee API，不自建 MCP，不做 arm64 交叉编译；不执行 `checkout`/`merge`/`rebase`/`tag`/`revert`；不自动合并/关闭/发版；不将个人凭据写入仓库或模型上下文 |
| 衔接点 | `tools` + `policy`（硬依赖，由底座 `@heluo/forge-policy` 提供）；唯一子进程出口 `src/gitee-cli.mjs` |
| 详细设计 | [CORP-DSH-DESIGN-010](../../docs/design/plugins/forge-gitee.md) · [Gitee CLI 实测规格](../../docs/contracts/gh-cli-spec.md) |

## 目录结构与核心入口

`src/` 包含 22 个 ESM 模块，按配置、执行、领域能力与接口分层：

| 模块分组 | 文件 | 职责 |
|---|---|---|
| 装配与路由 | `src/index.mjs`、`src/http.mjs`、`client.js`、`cordis.patch.yml` | Host 唯一装配点、同源配置端点 `/api/forge-gitee/config`、Web 设置面板与补丁层 |
| 配置与入口解析 | `src/runtime-config.mjs`、`src/config-access.mjs`、`src/cli-entry.mjs`、`src/entry-form.mjs`、`src/entry-path.mjs`、`src/entry-resolve.mjs`、`src/credential-descriptor.mjs` | 5 键校验与三层读面、可执行入口形态判定（与 `forge-devops` 由 `tests/cli-entry-parity.test.mjs` 对齐）、内置凭据条目描述 |
| CLI 与适配层 | `src/gitee-cli.mjs`、`src/gitee-adapter.mjs`、`src/gitee-guard.mjs`、`src/gitee-next-action.mjs` | 唯一子进程出口（`execFile` + `shell: false` + 1 MiB 截断 + 脱敏）、实测白名单字段投影（`GITEE_FIELD_PROJECTIONS`）与壳剥离、策略包装与下一步动作枚举 |
| 业务能力与工具 | `src/gitee-tools.mjs`、`src/gitee-read.mjs`、`src/gitee-actions.mjs`、`src/gitee-git.mjs`、`src/git-message.mjs`、`src/gitee-delivery.mjs`、`src/gitee-review.mjs`、`src/gitee-snapshot.mjs`、`src/gitee-session.mjs` | 11 个工具定义、只读/受控写、本地 git 提交校验、交付判定、`review.md` AI/人工分栏、代码快照 `contentId` 与 6 小时进程内幂等台账 |

## 安装与共存形态

- 在同一 profile 先安装并选择精确匹配的[企业底座](../forge-enterprise/README.md)。`dsh --profile web --dump-config` 可核对 `heluo-gitee-gate`、`heluo-gitee` 与底座唯一策略行，实际可用仍须验证工具与设置页挂载。

| 共存形态 | 结果 | 建议 |
|---|---|---|
| 底座 + 单装 Gitee（可加单装 DevOps） | 共享底座唯一策略，工具在匹配版本装配门内注册 | 需分别管理时采用 |
| 底座 + `@heluo/forge-engineering` 研发套件 | 复用同一 `heluo-gitee-gate` 与 `heluo-gitee`，设置页收拢至研发套件容器 | 需统一研发入口时采用 |
| 同时选择套件与单装 Gitee | 非受支持组合（受管安装拒绝冲突） | 仅保留其一 |
| 底座缺失、未选中或版本不符 | 不装载 Gitee 插件行、工具与 Client | 核对并选择匹配底座 |

## 配置与设置页

五个可选扁平键（空配置即合法，配置中不存令牌；凭据主路径为终端执行 `gh auth login` 写入系统凭据库 `gitee-cli-go`），其中 `cliPath` 与 `timeoutMs` 可在[设置页](#设置页)编辑：

| 键 | 默认 | 约束 | 说明 |
|---|---|---|---|
| `cliPath` | `gh` | 可执行文件名/路径；拒绝 `scheme://`、控制字符及 `.cmd`/`.bat`/`.ps1`/`.com`/`.vbs` 包装脚本 | 装配期解析为可启动原生程序；页面显示实际将启动的程序或解析失败原因 |
| `host` | 空 | 主机名（可带端口），拒绝协议前缀、路径与 userinfo | 仅用于诊断与企业域断言（非企业域报 `HOST_NOT_ENTERPRISE`）；CLI 实际主机来自 `~/.gitee-cli/config.json` 的 `base_url` |
| `timeoutMs` | `20000` | `1000`–`600000` 整数 | 单次 CLI 调用超时；超时按可能已执行降级 `unknown`，不重放 |
| `authEnv` | `[]` | 最多 8 个合法环境变量名 | 无桌面凭据库或 CI 兜底注入清单；`GITEE_TOKEN` 为白名单唯一默认继承例外 |
| `persistentToken` | `'warn'` | `'warn'` \| `'block'` | 检测到 `~/.gitee-cli/config.json` 或 `hosts.yml` 持久令牌时告警或阻断（`GITEE_PERSISTENT_TOKEN`） |

### 设置页

- **入口**：单装时位于 `设置 → Gitee`（id `gitee`、order 50）；同装 `@heluo/forge-engineering` 时自动挂入容器子槽位 `heluo.engineering.tab`（order 20）并释放独立分区。面板底部内置紧凑凭据区，支持经底座 IAM 托管或清理 Token。
- **可编辑项**：仅展示并允许编辑 `cliPath` 与 `timeoutMs`；`host` 仅显示来源不回显值；`authEnv`/`persistentToken` 仅入诊断摘要。
- **保存与端点契约**：`GET /api/forge-gitee/config` 返回脱敏快照与 `revision`；`POST` 同路径要求 `x-forge-gitee-request: 1` 头（体上限 64 KiB），409 乐观锁冲突保留草稿、422 逐字段聚焦且零写盘，保存成功后即时重建读面（`rebuildFaces()`）并在 `applied` 中如实回报运行时是否生效。页面不设「检查」按钮（无获批只读探测）。

## 工具面（11 个，命名与顺序固定）

| 工具名 | 核心参数 | 策略动作 | 默认行为 |
|---|---|---|---|
| `forge_gitee_repository_read` | `target` | `gitee.repository.read` | 放行（只读出闸） |
| `forge_gitee_issue_read` | `target`、`list`/`state`(created\|processing\|rejected\|finished\|all)/`limit`/`json` | `gitee.issue.read` | 放行（只读出闸） |
| `forge_gitee_pr_read` | `target`、`list`/`state`(opened\|closed\|merged\|all)/`limit`/`json` | `gitee.pr.read` | 放行（只读出闸） |
| `forge_gitee_delivery_gate` | `changeId`、`message`、`criteria` | `gitee.delivery.judge` | 只读判定（`executed: false`、`remote_calls: 0`）；不校验变更号在外部系统的真实性 |
| `forge_gitee_delivery_snapshot` | 无参 | 无（本地只读） | 生成当前工作区代码版本 `contentId`；非仓库根时只读探测一层子目录并给出切换提示 |
| `forge_gitee_issue_write` | `op`(create\|comment)、`target`、`changeId`、`body`、`confirm` | `gitee.issue.write` | 受控写：须 IAM 身份、前置审计、一次性收据与写后回读 |
| `forge_gitee_pr_write` | `op`(create\|comment)、`target`、`changeId`、`body`、`closes`、`confirm` | `gitee.pr.write` | 受控写：须 IAM 身份、前置审计、一次性收据与写后回读 |
| `forge_gitee_review_publish` | `target`、`changeId`、`commit`、`body`、`confirm` | `gitee.review.publish` | 受控写：须 IAM 身份与前置审计，正文标注 AI 来源与 PR 版本 |
| `forge_gitee_review_record` | `repoRoot`、`changeId`、`commit`、`model`、`opinion`、`conclusion` | `gitee.review.record` | `denied`（人工评审留痕，Agent 不可发起；`review.md` AI/人工物理分栏） |
| `forge_gitee_git_commit` | `changeId`、`message` | 无（本地动作） | 须通过 `assertCommitMessage()` 校验首行 `[变更号]`，不合规零子进程 |
| `forge_gitee_git_push` | `target`、`remote`(默认 `origin`)、`branch`、`confirm` | `gitee.git.push` | 受控写 + 前置审计；推送前逐提交读取补丁扫描，`confirmPush` 开启后弹确认卡 |

- **无泛化入口**：禁项（`pr merge`/`pr close`/`issue close`/`release`/`workflow`/`api`/`auth`/`config`/`gist`）一律拒绝且零子进程。

## CLI 调用形状与关键语义

- **argv 与字段投影**：按 [gh-cli-spec.md](../../docs/contracts/gh-cli-spec.md) 对齐——单对象命令仅传数字编号并由全局 `-R owner/repo` 指定仓库（纯数字 target 省略 `-R` 由 git remote 解析）；`repo list` 不传仓库位置参数；`--json` 为无值开关，字段清单仅做本地白名单投影（`--host` 非合法全局 flag）；响应支持 `{data:{list:[…]}}`/`{data:[…]}`/扁平对象剥壳，并将 `pr list` 空提示解为 0 条。
- **读写结果契约**：
  - 读信封含 `{ provider: 'gitee', action, status, source_revision, observed_at, target, result_refs, missing_fields, detail }`；对象事实版本取 Issue `created_at`、PR `updated_at`、仓库 `last_activity_at`，清单读 `source_revision` 恒为 `null`。
  - 写动作返回四态 `done`/`failed`/`denied`/`unknown`（仅退出码 0 判 `unknown`，须回读一致才 `done`），带 6 小时进程内幂等台账与固定枚举 `next_action`；404/未找到语义归类 `ITEM_NOT_FOUND`（`mayHaveSideEffect: false`）。
- **Windows + DSH 沙箱 `git push` 传输故障**：沙箱禁用命名管道导致 `sh -c` credential helper 失败时，仅当命中 MSYS/sh/管道崩溃特征才归类为 `AUTH_TRANSPORT_UNAVAILABLE`（`next_action: use-native-http-credential`）；普通 401/403 或孤立 `could not read Username` 仍按 `COMMAND_FAILED` 处理。严禁将 Token 嵌入远端 URL。
- **子进程环境**：装配 runner 时按当前宿主形态注入 `HELUO_FORGE_SESSION` 与已核验的 `HELUO_FORGE_BIN`，并前置其目录到子进程 `PATH`，使 `gh auth` 能按名字调用 `heluo-forge`，不改宿主全局 `PATH`；定位失败只在装配期告警，不阻塞挂载，也不回显本机路径。
- **策略门禁**：`policy` 为硬依赖，缺失抛 `GITEE_POLICY_UNAVAILABLE`；底座 `heluo-policy` 预置六条写动作目录（含本包 5 条写动作与 `change.clarification.write`），审计默认 `memory`（联调级），生产应改 `file`。

## 回滚

1. **收窄写能力**：在活动 profile 补丁层删除 `heluo-policy` 的 `config.catalog` 对应写条目（若需硬拒绝须同时开启 `denyUnknownAction`）；如需彻底关闭能力，卸载对应插件。
2. **回滚配置**：将活动 profile 补丁中 `id: heluo-gitee` 条目的 `config:` 恢复为 `config: {}` 并重载（**勿删除 `config: {}` 整段**，否则 `undefined` 会导致该条目不激活）。
3. **卸载插件**：单装来源先清理活动 profile 中已确认属于本插件的 `id: heluo-gitee` 本地覆盖，再执行 `dsh plugin --profile web remove @heluo/forge-gitee`；若由研发套件挂载，须通过停用/卸载套件处理。保留底座 `heluo-policy`。
4. **复核**：核对 Gitee 来源已移除且 Host 工具、设置页与 `/api/forge-gitee/*` 路由均已退出，不以单一 `--dump-config` 替代实际退出检查。

## 验证

```sh
# 包内全量单元测试（覆盖入口、三层配置、HTTP、客户端、CLI/适配器、11 个工具、快照、评审与共存）
pnpm --filter @heluo/forge-gitee test

# 仓库级安装单元、跨包对齐与客户端校验
node scripts/check-client-module.mjs packages/forge-gitee/client.js
node --test tests/bundle-gitee.test.mjs tests/plugin-patch-layers.test.mjs tests/cli-entry-parity.test.mjs tests/ui-contract.test.mjs
```

- 关键测试文件涵盖 `entry.test.mjs`、`config.test.mjs`、`config-access.test.mjs`、`http.test.mjs`、`faces-rebuild.test.mjs`、`client-shape.test.mjs`、`cli.test.mjs`、`adapter.test.mjs`、`read.test.mjs`、`actions.test.mjs`、`git.test.mjs`、`session.test.mjs`、`review.test.mjs`、`delivery.test.mjs`、`snapshot.test.mjs`、`coexistence.test.mjs`、`patch-mount.test.mjs`、`host-contract.test.mjs` 等。

## 证据表

来源类型沿用 `buildEvidence()` 的词表：`none` 表示未调用任何 CLI（纯离线），`policy-only` 表示只经策略门禁、未触达远端。目标对象为本仓库离线工程，不含企业实例。

| # | 命令 | 时间 | 宿主版本 | 目标对象 | 来源类型 | 结论 |
|---|---|---|---|---|---|---|
| 1 | `pnpm check`（文档 + 仓库 + `node --test` 全量） | 2026-10-29 | 0.2.1-rc.2 | 本仓库离线 | none | 通过（1391 例，0 失败、0 跳过；`docs`、`repo` 检查在链内） |
| 2 | `node --test "packages/forge-gitee/test/*.test.mjs"` | 2026-10-29 | 0.2.1-rc.2 | 本仓库离线 | policy-only | 171 例通过，无跳过 |
| 3 | `node scripts/check-docs.mjs` / `node scripts/check-repo.mjs` | 2026-10-29 | — | 本仓库 | none | 通过 |
| 4 | `buildBundle({ entry: '@heluo/forge-gitee' })` | 2026-10-29 | — | 构建产物 | none | 26 个打包条目，依赖闭包为真实版本 |
| 5 | `node --test "tests/bundle-gitee.test.mjs"` | 2026-10-29 | — | 安装单元 | none | 通过（闭包 / 白名单 / 入口逐字节一致 / 登记） |
| 6 | `dsh --profile web --patch packages/forge-gitee/cordis.patch.yml --dump-config` | 2026-10-29 | 0.2.1-rc.2 | 本机 profile | none | 装配可见；写入面执行归主流程（见下方 NOT RUN） |

## 未验（NOT RUN）

- **企业 CLI 联调**：`issue view --json` 与 `repo list --json` 的个别字段仍与实测规格有差异（如 `issue view` 取不到 `updated_at`/`web_url` 时按保守语义降级 `unknown`）；真实企业凭据、写命令的 argv、鉴权与权限模型、CLI 版本未在本机实机跑过。后续按企业实测仅收敛 `src/gitee-adapter.mjs` 的投影表与剥壳。
- **Windows 与银河麒麟 aarch64 真机**：包装脚本拒绝、路径与主机校验由离线用例（注入平台与假环境）覆盖，不是实机证据。
- **真实 profile 装入/重启与回滚执行（AC-8 / AC-10）**：`dsh plugin add` 之后的重启、`--dump-config` 复核、装后工具面在真实会话可见，均未执行；回滚步骤已在[回滚](#回滚)一节写明，装配证据见 `test/patch-mount.test.mjs`。
- **真实凭据、持久审计与组织信封**：审计默认内存 sink，属联调级证据；持久 sink 与组织信封签发属企业环境验证。
- **设置页真实外壳渲染**：`client.js` 装载、分区注册与三层读面由 `test/client-shape.test.mjs`、`scripts/check-client-module.mjs` 与 `tests/ui-contract.test.mjs` 离线覆盖，未在真实 Web 外壳中打开验证。

以上范围的取证状态以[实现与验证记录](../../docs/design/plugins/forge-gitee.md#实现与验证记录)为准。
