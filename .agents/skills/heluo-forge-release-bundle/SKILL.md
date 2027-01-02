---
name: heluo-forge-release-bundle
description: 执行 Heluo Forge 发版切版与统一交付包构建：聚合 changelog.d/ 晋升 CHANGELOG.md、推送获准 v* tag、核对 release-bundle 工作流与草稿资产并恢复失败运行；不用于日常 PR 碎片或目标机运行态与 IAM 验收。
---

# 企业 DSH 发版切版与交付包构建

## 何时使用

正式版本切版与员工包、桌面安装包、下载站草稿资产构建由本技能统一承接：发版分支先聚合 `changelog.d/` 至 [CHANGELOG.md](../../../CHANGELOG.md)，再通过 GitHub Actions 的 `release-bundle` 工作流在已批准的 `v*` tag 上构建并核验草稿（或在同一 tag 手动重跑）。产品只以带壳桌面应用发布，草稿不发布任何插件 tarball。

- 随包扩展列表与区域由 tag 检出里的 [deploy/build.json](../../../deploy/build.json) 决定；全部发布取值来自 `release-bundle` 环境的单 Secret `HELUO_RELEASE_CONFIG`（工作流经 `env-contract.mjs stage` 校验并写 `0600` 临时文件供构建读取，见[私有配置规范](../../../docs/engineering/env-and-private-config-conventions.md)）。
- 研发套件当前以范围声明 `dsh-plugin-teamflow@^0.3.5`：构建不携带伴随包，首次受管安装仅离线登记待安装态，宿主启动后由 `PluginManager` 后台异步从 `common.packageSources.*` 企业源取包（[研发套件设计 §2.2](../../../docs/design/plugins/forge-engineering.md#22-伴随包teamflow) · [网络区域](../../../docs/architecture/network-zone.md)）。精确版本伴随包仅来自构建传入的 tgz 目录。
- `download-site-eligible` 可进入内网下载站部署核验；含随包交付密钥的草稿标 `restricted-draft-only`。四份桌面回执的 `clientSecretEmbedded` / `secretEmbedded` 取自实际进安装包的暂存员工包清单（[内网下载站](../../../deploy/clients/README.md#内网下载站)）。

## 切版前聚合 `CHANGELOG.md`

仅在发版分支（`release/<版本号>`、`chore/release`、`chore/release/*` 或 `chore/release-*`）或带 `release` 标签的发版 PR 中修改 [CHANGELOG.md](../../../CHANGELOG.md)。常规正式版与主干 alpha 测试版继续直接在 `main` 晋升；当使用并行的 `alpha` 分支发布 `vX.Y.Z-alpha*` 测试版时，在 `alpha` 上晋升并遵循 [alpha-release-branch](../alpha-release-branch/SKILL.md)：

1. 跑 `node --run check:changelog`，审阅 `changelog.d/` 全部碎片与 `## [Unreleased]`，排查重复、漏号或破坏性迁移说明。
2. 撰写**一段**面向用户的连续中文摘要（禁列表/引用/标题，≥ 12 可见字符），说明可感知价值、交互改进与风险消除。
3. 先 `--dry-run` 预览再晋升，并跑严格空碎片校验与提取校验（与 [release-bundle.yml](../../../.github/workflows/release-bundle.yml) 一致）：
   ```sh
   node scripts/changelog.mjs release --tag vX.Y.Z --summary "<单段中文价值摘要>" --dry-run
   node scripts/changelog.mjs release --tag vX.Y.Z --summary "<单段中文价值摘要>"
   node scripts/changelog.mjs check --require-empty-fragments
   node scripts/changelog.mjs extract --tag vX.Y.Z --strict --json
   ```
4. 确认 `git status --short` 中已消费碎片已删、`changelog.d/README.md` 未改、`## [Unreleased]` 已空（详见 [CHANGELOG 联动](../../../CONTRIBUTING.md#41-changelog-与-release-notes-联动)）。

## 统一构建验收与恢复

### 推送 tag 前核对

1. 刷新 `origin/main`（及发布 alpha 测试版时的 `origin/alpha`）并固定发版提交 SHA；核对该提交在对应受保护分支上的 `check.yml`（`push`）成功运行链接。正式/非 alpha 标签须可达自 `main`；`vX.Y.Z-alpha*` 测试标签也可从受保护的 `alpha` 分支发布，且 `main` 必须是 `alpha` 的祖先（门禁脚本：[check-release-tag-ancestry.mjs](../../../scripts/check-release-tag-ancestry.mjs)；分支同步与操作见 [alpha-release-branch](../alpha-release-branch/SKILL.md)）。
2. 核对 GitHub `release-bundle` 环境仅允许 `v*` tag 及部署审批规则；核对 Secret 名 `HELUO_RELEASE_CONFIG` 存在（不读值），由管理员在仓库外副本执行 `node scripts/env-contract.mjs validate <文件>` 确认 `none refused`。
3. 核对远端 tag 是否已存在；新 tag 获准后打附注 tag 并推送完整 refspec（附注 tag 取 `^{}` 行 SHA）：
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

确认 `check.yml`（`push` 或同 tag 手动 `workflow_dispatch`）与 `release-bundle` 的 `headBranch`、`headSha` 均等于远端 tag 提交且 `conclusion: success`。逐个核对 `validate-release-note`、`build-employee-bundle`、`run-desktop-runtime-preparation`、四个桌面作业、`build-download-site` 与 `verify-draft-assets`（含人工审批节点，见[工程检查与发布约定](../../../docs/engineering/development-conventions.md#6-检查与-ci)）：

```sh
gh run list --repo "$repo" --workflow check.yml --branch "$tag" --commit "$commit" \
  --event push --json databaseId,headBranch,headSha,event,status,conclusion
gh run view "$checks_run_id" --repo "$repo" --json workflowName,headBranch,headSha,event,attempt,status,conclusion,jobs
gh run view "$run_id" --repo "$repo" --json workflowName,headBranch,headSha,event,attempt,status,conclusion,jobs
```

**严禁**把跨作业摘要改为从待验 ZIP 即时计算，或改用跨作业输出传递 ZIP 摘要（可能命中 Actions 脱敏规则被丢弃）；出现来源回执不匹配时停在取件步骤。

### 核对草稿与资产

草稿终检由 `scripts/verify-draft-release.mjs` 执行（绑定 Release ID、tag、`draft: true`、`CHANGELOG.md` 严格提取正文摘要、`heluo-forge-release-manifest.json`、四件桌面包及其 `.receipt.json`、Windows blockmap、无插件 tarball、站点 ZIP 与回执、以及核验前后二次快照一致）。本地复跑前须先切到 tag 对应提交 `$commit`（否则报 `SOURCE_CHECKOUT_MISMATCH`）：

```sh
git checkout --detach "$commit"
gh run download "$run_id" --repo "$repo" --name employee-source-receipt --dir "$evidence_dir"
GH_TOKEN="$(gh auth token)" node scripts/verify-draft-release.mjs \
  --tag "$tag" --commit "$commit" --repo "$repo" \
  --source-receipt "$evidence_dir/employee-source-receipt.json" \
  --site-result success
```

有取件权限时在受控临时目录解压站点 ZIP 跑 `sha256sum -c SHA256SUMS`，并在仅验收人员可达的本地静态服务按 `/heluo-forge/` 核对下载页与站点回执（[下载核对步骤](../../../deploy/clients/README.md#部署与回退步骤目标内网待验)）。

**禁止人工改写草稿正文**（否则触发 `RELEASE_NOTES_MISMATCH`），在 GitHub Releases 点击 Publish 时**禁止点击 “Generate release notes” 覆盖 Draft 正文**；更新说明须改 `CHANGELOG.md` 并重跑构建。获准仅修改草稿标题时，先定位 `$release_id` 并保存快照、核对 `draft: true` / `published_at: null`，请求显式带 `tag_name` 与 `draft: true`（**不要携带 `body`**；若确需按 tag 复写正文，须先用 `node scripts/changelog.mjs extract --tag "$tag" --strict --output "$notes"` 生成 `$notes` 再传 `--field body=@"$notes"`），写完立即以同一 ID 回读对比并重验远端 tag：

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

草稿资产核对通过后，目标机三端安装（含 macOS DMG Gatekeeper 与首启、Linux DEB 与 Windows NSIS）、覆盖换版/回滚归档准备以及真实或模拟 IAM 登录与模型对话验收统一交接 [verify-app-regressions](../verify-app-regressions/SKILL.md) 及其[成品与桌面联调](../verify-app-regressions/references/installed-app-testing.md)执行留证，本技能不重复展开终端实测细则。

### 恢复失败运行

- **`repository checks` 失败**：先定位作业与原因；可恢复故障在同一 run ID 重跑失败作业并核对仍绑定原 tag 提交。
- **托管 runner 未获取**：`release-runner-recovery` 仅自动重跑单作业 `runner_id == 0` 取消且最多尝试到第 3 次；超限、真实失败、人工取消或多作业异常须人工定位。
- **`Stage the release configuration` 失败**：`CONFIG_UNREADABLE` 表示缺 Secret `HELUO_RELEASE_CONFIG`；其余错误指向路径（不打印值）。修仓库外文档并 `validate` 后重存 Secret 重跑；若指向 `deploy/build.json`，须修代码并打新 tag。
- **Post-Fetch `RESIDENT_CONTEXT_EXCEEDED`**：严禁跳过门禁或剔除核心插件；按[常驻上下文 FinOps 门禁设计](../../../docs/design/resident-context-finops-gate.md)压降修复后打修正 tag 重建。
- **回执与制品仍在保留期内且草稿匹配**：`employee-source-receipt` 保留 **7 天**，但 4 个桌面作业依赖的 `desktop-runtime-artifacts` 仅保留 **1 天**；仅在 `desktop-runtime-artifacts` 未过期时优先 `gh run rerun "$run_id" --repo "$repo" --failed` 复用原员工 ZIP（超过 1 天须整轮重跑）；手工补件须保证源回执、`employeeSource` 与 EXE/blockmap 成对匹配。
- **回执过期/源字节变化**：在原 tag 用更高 `private_build` 触发 `gh workflow run release-bundle.yml --repo "$repo" --ref "$tag" -f private_build="$next_build"`（构建号只升不降）；修源码/工作流须打新 tag，**严禁移动既有 tag**。

小原 AI 助手配置见 [小原企业打包配置](../../../packages/forge-plugin-xiaoyuan/README.md#企业打包)：`deploy/build.json` 列出 `forge-plugin-xiaoyuan` 后，不写区域须齐 9 键，限定单网络须齐 5 键（令牌在 `<net>.secrets.pulsarToken`），仅在员工包带小原时按架构装配 Pulsar SDK；核对四份桌面回执 `xiaoyuanConfigEmbedded` 一致。

## 不可让步的边界

- 正式 `vX.Y.Z` 切版与发包前须确认全部内置默认启用功能满足 [AGENTS.md §1](../../../AGENTS.md#1-工程定位与边界) 的开箱即用与 UI 零困扰红线；不达标即停。
- 统一构建只读单 Secret `HELUO_RELEASE_CONFIG`，不读仓库变量或逐键 Secret。随包密钥仅含密文（`0600`）；解密材料随安装器分发，含密钥制品**仅经获准且按收件人授权渠道分发，不上无认证下载站**。
- 官方 DSH 宿主原样使用，不重签、不公证、不修改官方载荷。
- 企业地址默认 HTTPS；确需内网 HTTP 须先说明明文风险并获明确确认后才写 `plugin.iam.allowInsecureHttp=true`。桌面更新源独立控制，同理确认后才写 `common.desktop.allowInsecureHttp=true`（不验签时留空 `common.desktop.publicKey`；当前企业内网更新源按已批准裁决采用 `http://` 且不验签）。
- 运行期挂载只能在宿主「设置 → 插件」确认；工具输出 `mounted=unknown` 属正常，不得写成挂载证据。

## 按需材料

- [终端交付与配置参考 SOP](references/sop.md#1-企业配置键与取值约束)：企业配置键约束（含 IAM 6.0.3）、终端管理员预置/轮换与旧命名包升级。
