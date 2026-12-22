# @heluo/forge-engineering-bundle

`heluo-forge` 研发套件预装包（[详细设计](../../docs/design/plugins/forge-engineering.md)）。

| 项 | 值 |
|---|---|
| 包名 | `@heluo/forge-engineering-bundle` |
| 设计文档 | [CORP-DSH-DESIGN-019](../../docs/design/plugins/forge-engineering.md) |
| 兼容 DSH | 见包清单 `engines.dsh`；实际可用与受管保护以锁定宿主验证为准 |
| 定位 | 桌面应用的可选研发套件；依赖同一 profile 已选择并实际挂载的精确匹配[企业底座](../forge-enterprise-bundle/README.md)，不禁用官方账号、模型或凭据行 |
| 状态 | 状态：可用（条款包加载、适用性选择、预算约束、五类开关判定、UI 工作台容器与补丁层已有离线单元测试验证；DevOps（DOP）与 Gitee 成员各自携带离线测试与本地探针证据；企业生产服务端、真实 `dop`/`gh` 密钥链与双端宿主 GUI 联调仍待实机验证） |

## 组合与能力

- [cordis.patch.yml](cordis.patch.yml) 在 `forgeEnterpriseBase` 和 `forgeEnterpriseBase@<version>` 装配门内放置以下条目；共享策略只由底座提供，套件不放置 `heluo-policy` 或任何官方行禁用：
  - `heluo-engineering-ui`（`@heluo/forge-engineering-bundle`）：由 [client.js](client.js) 提供 `设置 → 企业研发工具` 分区（`order: 30`）、导航图标及 `heluo.engineering.tab` 子槽位。
  - `heluo-issue-delivery-skill`（`@heluo/forge-engineering-bundle/issue-delivery-skill`）：注册可按需加载的 [skills/issue-delivery/SKILL.md](skills/issue-delivery/SKILL.md)（指令显式点名 `issue-delivery` 时模型可加载，交接执行前需用户确认）（资源与索引见 [skills/clauses.json](skills/clauses.json)）。
  - `heluo-browser-automation-skill`（`@heluo/forge-engineering-bundle/browser-automation-skill`）：注册可按需加载的 [skills/browser-automation/SKILL.md](skills/browser-automation/SKILL.md)（指令点名 `browser-automation` / `enterprise-browser-automation` 时模型可加载，安装依赖与启动浏览器前需用户确认）：引导定位随包 Node/pnpm，按当前 OS 的 Windows / macOS / Linux 平台预设先检查企业 npm 源，再以 `playwright-core` + 系统 Edge/Chrome 做浏览器级自动化。本包不携带该依赖，注册契约仅经离线验证，三个平台目标环境的真实 npm 源、浏览器与页面任务未验。
  - `forge-devops`（`@heluo/forge-plugin-devops`，`config: {}`）：提供 DevOps（DOP）工作流能力及内嵌在工具面板中的 `DEVOPS_API_KEY` 凭据条目。
  - `heluo-gitee`（`@heluo/forge-plugin-gitee`，`config: {}`）：提供 Gitee 代码托管与评审工作流能力及内嵌在工具面板中的 `GITEE_TOKEN` 凭据条目。

## 伴随包（Teamflow）

Issue 交付流程调用 Teamflow 工具，而 Teamflow 必须作为独立 bundle 挂在同一 profile 里，因此套件在 `heluo.companions` 声明它（当前 `dsh-plugin-teamflow@^0.3.5`，`required` 省略即 `false`）：[详细设计 §2.2](../../docs/design/plugins/forge-engineering.md#22-伴随包teamflow)。

- 范围声明不随研发套件打包，也不要求构建机提供伴随包来源。套件首次经受管安装器装入后，安装器仅在本地离线写入 `pending` 状态（零联网、不调用包管理器）；已有依赖、安装目录或停用选择直接跳过并记 `skipped`。
- 宿主启动并加载 `./teamflow` 后，在后台异步消费 `pending` 状态一次，经宿主 `PluginManager`（`inspect`/`installBundle`）按声明范围解析兼容当前宿主的最高版本并完成受管安装；失败只写入 `.heluo-engineering-auto-companions.json`，不回滚研发套件，也不阻塞宿主启动。
- [client.js](client.js) 通过同源的 `./teamflow` 服务路由在设置页卡片与 `shell.overlay` 全局横幅间共享真实状态：后台自动安装进行中横幅静默不弹窗；未安装可安装、安装中禁用、失败显示可操作原因并可重试、成功显示已安装版本；`applied` 且未改写 profile 补丁层时直接刷新生效，`restart-required` 或写入 Headless 托管块时由桌面工作区桥提供一键重启。没有桌面桥的浏览器环境不宣称可以重启宿主，页面不展示复制命令或手写安装指南。
- **Headless 无浏览器 UI 模式**：安装或启动对账确认 `dsh-plugin-teamflow` 已安装且启用后，`src/teamflow-headless.mjs` 通过按区间原子文本编辑向 `<profile>/cordis.patch.yml` 写入带 DSH 原生 `!!js` 冷启动守卫的 `# heluo-teamflow-headless:begin..end` 托管块（停用包根行 `teamflow-host` 并插入子路径行 `dsh-plugin-teamflow/host`），使宿主仅加载后端服务与 12 个 `teamflow_*` 模型工具并跳过第三方浏览器工作台 UI；未安装、停用、卸载或研发套件被摘选时冷启动自动跳过并由后台对账清理残留块，不留悬空行。企业内经 `issue-delivery` Skill 显式传 `teamId: 'dev'` 拉起原生工具。内部排障可通过环境变量 `HELUO_TEAMFLOW_UI=1` 在首次冷启动即刻恢复原版完整浏览器 UI 并清理托管块。
- 精确版本声明仍保留原有交付形态：员工包构建机取得 tgz，把 `companions.json` 与伴随 tgz 随套件交付，由安装器在同一事务中暂存、安装、写回执和回滚；不支持把精确版本声明写成 `latest`。真实内网源认证、双端实机安装与重启尚未联调。

## 验证与已知限制

```sh
pnpm --filter @heluo/forge-engineering-bundle test
```

- 底座提供共享策略与审计，套件不持有独立策略配置。底座默认 `sink: memory`（缓冲 1000 条），满足本地与离线试点核验；生产或合规审计改用 `sink: file`（按天 JSONL、保留 `keepDays` 天），组织信封要求持久审计时 `memory` 会被拒（`POLICY_AUDIT_NOT_DURABLE`）。服务另提供 `setAuditSink` 程序注入入口。
- 基础制品和当前 profile 的底座版本必须匹配。公版套件与公版底座配对；员工包的套件保持配置中性并与当次私版精确配对。缺少底座、仅装未选、版本错配或服务失效均不挂载。受管安装拒绝与对应单装 DevOps/Gitee 同时选中。
- 两条成员行按包名声明，安装器以 `link:` 依赖把成员名钉在本包自带的 `node_modules` 副本上，链接登记在 profile 的 `optionalDependencies`，成员不会作为独立插件列在「已安装插件」；底座就绪前核对解析路径与版本，同名直装包遮蔽、副本缺失或版本偏离时整组不装入。
- 本包不含企业登录账号、AI 网关或通用模型管理；真实企业 DevOps/Gitee 环境凭据注入与双端交互体验尚待企业环境联调。
