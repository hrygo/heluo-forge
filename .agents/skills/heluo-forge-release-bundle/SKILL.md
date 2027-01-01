---
name: heluo-forge-release-bundle
description: 通过 GitHub Actions 的 release-bundle 工作流制作或核对 Heluo Forge 企业员工包、桌面安装包和站点草稿资产。用于已批准的 tag 构建、草稿资产核对与失败运行恢复。
---
# 企业 DSH 交付包制作

## 何时使用

正式员工包、桌面安装包与下载站草稿资产统一由 GitHub Actions 的 `release-bundle` 工作流在已批准的 `v*` tag 上生成（或在同一 tag 手动重跑）。产品只以带壳桌面应用发布：草稿不发布任何插件 tarball。

- 随包扩展列表与区域由 tag 检出里的 [deploy/build.json](../../../deploy/build.json) 决定；全部发布取值来自 `release-bundle` 环境的单 Secret `HELUO_RELEASE_CONFIG`（工作流经 `env-contract.mjs stage` 校验并写 `0600` 临时文件供构建读取，见[私有配置规范](../../../docs/engineering/env-and-private-config-conventions.md)）。
- 研发套件当前以范围声明 `dsh-plugin-teamflow@^0.3.5`：构建不携带伴随包，首次受管安装仅离线登记待安装态，宿主启动后由 `PluginManager` 后台异步从 `common.packageSources.*` 企业源取包（[研发套件设计 §2.2](../../../docs/design/plugins/forge-engineering.md#22-伴随包teamflow) · [网络区域](../../../docs/architecture/network-zone.md)）。精确版本伴随包仅来自构建传入的 tgz 目录。
- `download-site-eligible` 可进入内网下载站部署核验；含随包交付密钥的草稿标 `restricted-draft-only`。四份桌面回执的 `clientSecretEmbedded` / `secretEmbedded` 取自实际进安装包的暂存员工包清单（[内网下载站](../../../deploy/clients/README.md#内网下载站)）。

## 统一构建验收与恢复

### 推送 tag 前核对

1. 刷新 `origin/main`（及发布 alpha 测试版时的 `origin/alpha`）并固定发版提交 SHA；核对该提交在对应受保护分支上的 `check.yml`（`push`）成功运行链接。正式/非 alpha 标签须可达自 `main`；`vX.Y.Z-alpha*` 测试标签也可从受保护的 `alpha` 分支发布，且 `main` 必须是 `alpha` 的祖先（门禁脚本：[check-release-tag-ancestry.mjs](../../../scripts/check-release-tag-ancestry.mjs)；分支同步与操作见 [alpha-release-branch](../alpha-release-branch/SKILL.md)）。
2. 核对 GitHub `release-bundle` 环境仅允许 `v*` tag 及部署审批规则；核对 Secret 名 `HELUO_RELEASE_CONFIG` 存在（不读值），由管理员在仓库外副本执行 `node scripts/env-contract.mjs validate <文件>` 确认 `none refused`。
3. **正式标签红线（正式 `vX.Y.Z` 必检）**：逐项核对全部内置默认启用功能满足[纲领 §3 第 3 条](../../../docs/architecture/platform-extensibility-charter.md#3-核心边界原则存量平稳增量严控与插件市场优先)的开箱即用与 UI 零困扰标准；不达标即停。
4. 核对远端 tag 是否已存在；新 tag 获准后打附注 tag 并推送完整 refspec（附注 tag 取 `^{}` 行 SHA）。

```sh
git fetch origin refs/heads/main:refs/remotes/origin/main
commit="$(git rev-parse 'refs/remotes/origin/main^{commit}')"
gh run list --repo "$repo" --workflow check.yml --event push --branch main --commit "$commit" \
  --json databaseId,headSha,status,conclusion,url
gh secret list --repo "$repo" --env release-bundle --json name --jq '.[].name'
gh api "repos/$repo/environments/release-bundle" \
  --jq '{deployment_branch_policy, protection_rules: [.protection_rules[].type]}'
gh api "repos/$repo/environments/release-bundle/deployment-branch-policies" \
  --jq '.branch_policies[] | {name, type}'
git ls-remote origin "refs/tags/$tag" "refs/tags/$tag^{}"
# 仅核对通过且获准创建新 tag 时执行
git tag -a "$tag" "$commit" -m "$tag"
git push origin "refs/tags/${tag}:refs/tags/${tag}"
git ls-remote --exit-code origin "refs/tags/$tag" "refs/tags/$tag^{}"
```

### 核对工作流

确认 `check.yml`（`push` 或同 tag 手动 `workflow_dispatch`）与 `release-bundle` 的 `headBranch`、`headSha` 均等于远端 tag 提交且 `conclusion: success`。逐个核对 `validate-release-note`、`build-employee-bundle`、`run-desktop-runtime-preparation`、四个桌面作业、`build-download-site` 与 `verify-draft-assets`（含人工审批节点，见[工程检查与发布约定](../../../docs/engineering/development-conventions.md#6-检查与-ci)）。

```sh
gh run list --repo "$repo" --workflow check.yml --branch "$tag" --commit "$commit" \
  --event push --json databaseId,headBranch,headSha,event,status,conclusion
gh run view "$checks_run_id" --repo "$repo" --json workflowName,headBranch,headSha,event,attempt,status,conclusion,jobs
gh run view "$run_id" --repo "$repo" --json workflowName,headBranch,headSha,event,attempt,status,conclusion,jobs
```

**严禁**把跨作业摘要改为从待验 ZIP 即时计算，或改用跨作业输出传递 ZIP 摘要（可能命中 Actions 脱敏规则被丢弃）；出现来源回执不匹配时停在取件步骤。

### 核对草稿与资产

草稿终检由 `scripts/verify-draft-release.mjs` 执行（绑定 Release ID、tag、`draft: true`、`CHANGELOG.md` 严格提取正文摘要、`heluo-forge-release-manifest.json`、四件桌面包及其 `.receipt.json`、Windows blockmap、无插件 tarball、站点 ZIP 与回执、以及核验前后二次快照一致）。本地复跑前须先切到 tag 对应提交 `$commit`（否则报 `SOURCE_CHECKOUT_MISMATCH`），`$repo`/`$tag`/`$commit`/`$run_id`/`$evidence_dir` 均取自本次发布运行：

```sh
git checkout --detach "$commit"
gh run download "$run_id" --repo "$repo" --name employee-source-receipt --dir "$evidence_dir"
GH_TOKEN="$(gh auth token)" node scripts/verify-draft-release.mjs \
  --tag "$tag" --commit "$commit" --repo "$repo" \
  --source-receipt "$evidence_dir/employee-source-receipt.json" \
  --site-result success
```

有取件权限时在受控临时目录解压站点 ZIP 跑 `sha256sum -c SHA256SUMS`，并在仅验收人员可达的本地静态服务按 `/heluo-forge/` 核对下载页与站点回执（[下载核对步骤](../../../deploy/clients/README.md#部署与回退步骤目标内网待验)）。

**禁止人工改写草稿正文**（否则触发 `RELEASE_NOTES_MISMATCH`）；更新说明须改 `CHANGELOG.md` 并重跑构建。获准仅修改草稿标题时，先经 `gh api "repos/$repo/releases" --jq '.[] | select(.draft and .tag_name==$t) | .id'` 定位 `$release_id` 并保存快照、核对 `draft: true` / `published_at: null`，请求显式带 `tag_name` 与 `draft: true`（**不要携带 `body`**；若确需按 tag 复写正文，须先用 `node scripts/changelog.mjs extract --tag "$tag" --strict --output "$notes"` 生成 `$notes` 再传 `--field body=@"$notes"`），写完立即以同一 ID 回读对比并重验远端 tag；不符或结果不明时停止后续写入：

```sh
git ls-remote --exit-code "https://github.com/$repo.git" "refs/tags/$tag" "refs/tags/$tag^{}"
gh api "repos/$repo/releases/$release_id" \
  --jq '{id,tag_name,draft,published_at,assets:([.assets[]|{id,name,size,state,digest}]|sort_by(.id))}'
gh api --method PATCH "repos/$repo/releases/$release_id" \
  --raw-field tag_name="$tag" --field draft=true --raw-field name="$title" \
  --jq '{id,tag_name,draft,published_at}'
gh api "repos/$repo/releases/$release_id" \
  --jq '{id,tag_name,draft,published_at,assets:([.assets[]|{id,name,size,state,digest}]|sort_by(.id))}'
git ls-remote --exit-code "https://github.com/$repo.git" "refs/tags/$tag" "refs/tags/$tag^{}"
```

### 核对 macOS 安装与首启

1. 在 Apple Silicon 测试机核对 DMG 文件名、大小、完整 SHA-256（`shasum -a 256 "$dmg"`）与回执；挂载后拖入「应用程序」、弹出映像再启动。
2. 单独记录 Gatekeeper 首开提示与放行结果；被终端策略拦截记 `BLOCKED` 并停，保持系统安全设置不变。
3. 在全新测试用户/隔离数据目录观察首启至打开工作区。遇「等待企业网络」记 `BLOCKED` 与脱敏诊断；遇 `FIRST_RUN_FAILED` 保留现场与维护锁按原因定位。版本实测状态见 [CORP-DSH-PLAN-026 §4.0](../../../docs/plans/2026-11-19-desktop-bundle-packaging.md#40-统一构建与发布流水线贯穿-p1p4)。

### 核对覆盖换版与旧版清理

1. 完全退出旧 App 与 Host、停本轮保活任务并确认端口释放（只停确认属于本次验收的进程）。
2. 覆盖前确认底座及已装研发套件有可核验回滚归档；旧归档在 App 内时按[安装、首启与更新](../../../docs/architecture/public-enterprise-bundle.md#43-安装首启与更新)确认保留路径，或先执行 `node scripts/init-enterprise-plugin.mjs --prepare-desktop-rollback --profile heluo-desktop --maintenance --json`（目标机用 `ELECTRON_RUN_AS_NODE=1 <app-bin> <安装器路径> ...`）确认返回 `desktop-rollback-prepared`。会移除唯一归档时停止覆盖。
3. 替换新制品、完成首启与所需凭据预置，核对账号/设置/数据及 IAM 与模型验收后再清理旧 App。遇 `ROLLBACK_UNAVAILABLE` 或回退未确认时保持目标 Host 停止并保留现场、回执、日志与维护锁。

### 核对 IAM 登录与 AI 服务

1. 模拟验收按[目标机验证](../../../packages/forge-core-iam/docs/local-mock-testing.md#目标机验证已打包交付包)准备；企业验收用获授权测试账号与默认安装目录。
   - **Linux DEB**：用 `dpkg-deb --contents "$deb"` 核对 `secrets/` 与清单一致且回执密钥标记匹配员工 ZIP；DEB 密文归系统包管理，首启入库后保留原处（[Linux DEB 静态 hosts 验收](../../../packages/forge-core-iam/docs/local-mock-testing.md#linux-deb-静态-hosts-验收)）。其他平台获准内嵌密钥的制品须核对入库与源文件删除。
   - 未随包携带的机密客户端密钥，在首次登录前由管理员按[终端预置命令](references/sop.md#2-终端管理员预置与轮换)预置。
2. 从员工入口登录并保存个人凭证，核对模型目录、选中受准入模型并发一条测试消息（未带凭证的 `/v1/models` 401 仅证明网关可达）。
3. 分别记录工作台、IAM、模型目录与首条回复结论（mock 与企业实测分开留证），正式 `vX.Y.Z` 终验须逐项过开箱即用与 UI 零困扰红线。

### 恢复失败运行

- **`repository checks` 失败**：先定位作业与原因；可恢复故障在同一 run ID 重跑失败作业并核对仍绑定原 tag 提交。
- **托管 runner 未获取**：`release-runner-recovery` 仅自动重跑单作业 `runner_id == 0` 取消且最多尝试到第 3 次；超限、真实失败、人工取消或多作业异常须人工定位。
- **`Stage the release configuration` 失败**：`CONFIG_UNREADABLE` 表示缺 Secret `HELUO_RELEASE_CONFIG`；其余错误指向路径（不打印值）。修仓库外文档并 `validate` 后重存 Secret 重跑；若指向 `deploy/build.json`，须修代码并打新 tag。
- **Post-Fetch `RESIDENT_CONTEXT_EXCEEDED`**：严禁跳过门禁或剔除核心插件；按[常驻上下文 FinOps 门禁设计](../../../docs/design/resident-context-finops-gate.md)压降修复后打修正 tag 重建。
- **回执与制品仍在保留期内且草稿匹配**：`employee-source-receipt` 保留 **7 天**，但 4 个桌面作业依赖的 `desktop-runtime-artifacts` 仅保留 **1 天**；仅在 `desktop-runtime-artifacts` 未过期时优先 `gh run rerun "$run_id" --repo "$repo" --failed` 复用原员工 ZIP（超过 1 天须整轮重跑）；手工补件须保证源回执、`employeeSource` 与 EXE/blockmap 成对匹配。
- **回执过期/源字节变化**：在原 tag 用更高 `private_build` 触发 `gh workflow run release-bundle.yml --repo "$repo" --ref "$tag" -f private_build="$next_build"`（构建号只升不降）；修源码/工作流须打新 tag，**严禁移动既有 tag**。

小原 AI 助手配置见 [小原企业打包配置](../../../packages/forge-plugin-xiaoyuan/README.md#企业打包)：`deploy/build.json` 列出 `forge-plugin-xiaoyuan` 后，不写区域须齐 9 键，限定单网络须齐 5 键（令牌在 `<net>.secrets.pulsarToken`），仅在员工包带小原时按架构装配 Pulsar SDK；核对四份桌面回执 `xiaoyuanConfigEmbedded` 一致。

## 不可让步的边界

- 正式 `vX.Y.Z` 内置默认启用功能须满足开箱即用与 UI 零困扰红线；不达标者严禁默认启用或正式发布。
- 统一构建只读单 Secret `HELUO_RELEASE_CONFIG`，不读仓库变量或逐键 Secret。随包密钥仅含密文（`0600`）；解密材料随安装器分发，含密钥制品**仅经获准且按收件人授权渠道分发，不上无认证下载站**。
- 官方 DSH 宿主原样使用，不重签、不公证、不修改官方载荷。
- 企业地址默认 HTTPS；确需内网 HTTP 须先说明明文风险并获明确确认后才写 `plugin.iam.allowInsecureHttp=true`。桌面更新源独立控制，同理确认后才写 `common.desktop.allowInsecureHttp=true`（不验签时留空 `common.desktop.publicKey`；当前企业内网更新源按已批准裁决采用 `http://` 且不验签）。
- 运行期挂载只能在宿主「设置 → 插件」确认；工具输出 `mounted=unknown` 属正常，不得写成挂载证据。

## 按需材料

- [终端交付与配置参考 SOP](references/sop.md#1-企业配置键与取值约束)：企业配置键约束（含 IAM 6.0.3）、终端管理员预置/轮换与旧命名包升级。
