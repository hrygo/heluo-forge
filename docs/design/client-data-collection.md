# 桌面数据采集与存储

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-DESIGN-035 |
| 文档名称 | 桌面数据采集与存储 |
| 版本 | V0.6.0 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 负责 | 项目负责人 |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-17 |
| 门禁 | 企业 IAM 字段映射、个人信息告知与查询权限、双网四端、凭据交付、ES 映射和数据保留规则待企业验证 |

## 1. 装配与配置

[工作项 #949](https://github.com/hrygo/heluo-forge/issues/949) 仅适用小原 Work 的 heluo-desktop。桌面壳后台线程独占本地队列，主进程在当前 profile 子进程与队列之间传递事件、批次和确认。[企业底座](plugins/forge-enterprise.md)从[安装网络区域](../architecture/network-zone.md)选择节点。正式员工包没有独立采集插件、开关页面或查询接口。停用采集不影响登录、对话和必要审计。

在网络区域已确定的受管桌面中，企业底座先注册事件监听、使用计数和技能清单接口。员工事件仍须通过 IAM 会话校验。只有桌面壳从校验通过的员工包读取采集配置，且底座核对该配置与当前 profile 一致后，才把插件事件交给本地队列。此前的事件不补记，技能盘点也等到配置核对通过才执行。员工包缺少采集配置时，桌面壳不启动队列，插件不读取上报凭据或员工资料、不写入事件、不发送。仅更新底座插件无法为旧员工包补充配置。`DSH_TELEMETRY_DISABLED` 非空时连监听也不注册。关闭后不清除旧队列，下一次启用先淘汰过期事件。

[发布配置](../architecture/enterprise-config.md)在 `HELUO_RELEASE_CONFIG` 的 `plugin.telemetry` 下有五个字符串。两网共用 `clusterName`、`secrets.username`、`secrets.password`，分别填写 `dev.clusterNodes` 与 `office.clusterNodes`，允许部分或全部节点相同。各网独立按配置顺序去重、切换，事件仍带安装时判定的 `network_zone`。五项全空时不配置上报，部分设置或缺安装网络规则时拒绝制包。Host 用时从凭据库按引用获取密钥。

节点填写 HTTP 或 HTTPS REST 来源，多个地址用英文逗号分隔，不含账号、密码、业务路径、查询串或片段。推荐 HTTPS。**使用 HTTP 时，网络上可读取写入凭据和事件数据，包括随员工事件发送的姓名、工号与部门信息。** 部署前须评估传输风险。

## 2. 事件契约

| event_type | 事实及口径 |
|---|---|
| app | 版本首次观测、启动结论、升级、渲染故障。环境快照仅记系统版本、Electron 版本和内存分桶。首次观测不能推断未启动的安装。 |
| conversation | 新会话、当日活跃会话、用户入队消息与最终回复分别计数。内部注入、工具、重试与流式片段不算对话消息。 |
| task | 主轮、子代理、工作流、后台作业、专家委派分别计时。主轮只计自身起止，包含等待，不加子任务时长。执行完毕不代表业务验收。 |
| model | 同一步受管推理的重试合为一次逻辑调用，记录首次响应、总耗时、重试与最终结果。员工活跃、额度和费用以网关为准。 |
| inventory | 插件与技能每日或变化后盘点。按 snapshot_id 关联明细与结束计数，缺片不得认定旧资产已卸载。未装技能管理器不推定技能数为零。 |
| usage | 工具、插件、技能和已接入的企业功能增量。任务内工具数只描述任务，不能再累加进全局工具次数。 |

员工事件通过 `ctx.iam.getSession()` 核验就绪状态和有效期，按 SHA-256(JSON([域标记,issuer,subject])) 生成稳定 `user_id`。只有原账号重新通过验证后才能补传。应用事件 `app` 始终匿名。安装标识 `install_id` 由应用首次采集时随机生成，随正常升级延续。私有资产使用每个安装独立的 HMAC。诊断不输出载荷、身份、地址、请求头或原始错误。

上报前，Host 核对当前员工身份与队列中的 `user_id` 一致，从 `ctx.iam.getIdentityProfile()` 读取当前会话资料。五类员工事件按下表补充顶层字段。缺失或无效的字段逐项省略，不使用账号、邮箱或其他来源推测。离线补传取上报时 IAM 提供的资料，员工调岗后可能与事件发生时不同。员工去重仍使用 `user_id`。

| ES 字段 | 含义 | IAM 来源 |
|---|---|---|
| `user_name` | 姓名 | `name` |
| `work_no` | 工号 | `workNo`，字符串保留前导零 |
| `department` | 所在部门 | `department` |
| `parent_department` | 所属中心，即部门的直属上级 | `departmentPath` 中紧邻所在部门的上一级 |

组织路径按从根到叶的顺序用 `/` 分隔。仅当末级与所在部门一致且路径有效时，取倒数第二级作为中心。例如 `示例集团/研发中心/平台部` 对应中心「研发中心」和部门「平台部」。路径缺失、仅有一级或末级不匹配时省略中心。完整路径不进入遥测事件。

这四个字段只在组装 ES 请求时加入。遥测 SQLite、遥测进程间通信和日志均不保存这四个明文字段。IAM 自身的员工资料存储沿用原有策略。含员工信息的 ES 文档按企业授权限制查询和导出，随对应事件到期删除。

## 3. 存储与交付

壳在应用用户目录 telemetry 下使用独立 telemetry.sqlite。SQLite WAL，队列最多 5000 条、有效载荷合计 5 MiB、保留 14 天，先到先淘汰。数据库页和 WAL 开销另计。队列是可丢弃的短期缓冲，无业务备份要求。高版本或损坏库原样保留。凭据库与遥测库隔离。文件权限无法防止同 OS 账号的同权进程读取数据。

每 10 秒或满 50 条按节点配置的协议发送 `POST /_bulk`。每条 create 使用稳定 UUID 和发生时的 UTC 月索引 heluo-telemetry-yyyy.MM，含跨月补传。超时 3 秒，逐项确认，401/403 暂停，临时失败退避，不跟随重定向。ES 7.x 管理侧按 clusterName 核对两网节点，预置模板及当前、下月索引，补传窗口内保留旧索引。建议管理侧每天按 timestamp 清理超过 30 天的文档，过期空索引整月删除。

写账号仅授予匹配索引的 create_doc，管理、查询与清理凭据不得随包交付。共享账号不能独立证明事件真实性，同权插件或持包者可获取交付密钥或伪造数据。数据只用于产品观察，不能作安全审计或访问授权。企业启用前须核验内网可达、TLS、身份跨端一致性、凭据轮换与数据治理。企业报表另行处理。

### 3.1 我的统计（隔离预览）

[探针](../../scripts/probe/stats-preview/run.mjs)在临时 heluo-desktop 中同时提供 Host 只读查询和 Client 示例用量。两者均由测试夹具装配，正式包不包含该夹具、示例数据或读取凭据。共享读账号能读取其他主体的文档，应用过滤只约束正常查询路径。企业环境开放前须另行核验员工数据隔离、查询授权、告知、双网覆盖及个人用量接口。

进入「我的统计」或手动刷新时调用一次 `GET /api/forge-telemetry/me/summary`，不接受参数。Host 先执行 DSH Connection owner 准入和 IAM 会话检查，用 `x-forge-session-binding` 核对当前登录实例，按采集时相同算法取得主体摘要。一次 ES 查询按北京时间自然日生成 `today`、`last7Days`、`last30Days`，均包含当天。查询实际覆盖的 UTC 月索引，按主体跨设备、跨网络聚合。响应包含查询时刻 `updatedAt`、各周期汇总和独立的本机活动 `localActivity`。换号或登录失效拒绝回传。页面请求限时 5 秒，ES 查询预留半秒供 Host 返回本机结果。ES 超时、分片失败或数据不完整时不返回部分 ES 统计，已核验的本机日汇总仍可展示。

- `overview` 按用户消息数大于零的日期去重，消息和新建会话按增量求和。短窗口增量以事件记录的时间归日。
- `tasks` 仅取主轮，完成率的分母为已结束主轮，平均耗时仅统计已完成主轮。执行完成不代表业务验收。
- `models` 按逻辑调用数计算占比，成功率只比较成功与失败，首响仅平均有记录的成功调用。自定义模型统一归入「其他模型」。
- `usage` 分别合计工具调用、主动和自动技能触发、专家委派的增量，不累加任务内工具计数。

切换周期、查看单日、窗口唤醒与 IAM 状态推送不触发统计查询。查询不催发上报，晚到的记录在下次查询后可见。页面内存仅保留当前登录实例的结果，刷新失败保留同一会话上次成功结果并提示。离开页面、退出或换号清空数据，取消在途请求。顶部 Token 消耗和本月预算取自合成样本，真实计量和个人额度以企业网关为准。

#### 本机 Token 活动

仅隔离预览启用。企业底座统计模块按北京时间把本机新会话事件中的模型用量累加到当前员工的日汇总。以轮次开始和用量结算时相同的有效 IAM 主体与登录实例为准。历史会话缺少可验证的员工归属，不扫描共享会话目录。无记录和未来日期均显示「0 Token」，本机读取失败时提示不可用。本机日汇总不进上报队列或 ES，不参与跨设备合计和费用结算。

[本机用量模块](../../packages/forge-enterprise-bundle/src/telemetry/activity.mjs)监听 DSH 的 `session/event`，从 `turn/start` 开始关联本轮。对 `assistant/message` 和 `assistant/attempt` 优先取结算的 `usage`，缺失时取流中最后一份累计用量。同一步同一次尝试只计一次，明确的重试开始新一次尝试。未缓存输入、缓存读取、缓存写入与输出相加，推理和总数字段不重复累加。无有效用量的调用不估算。

Host 独占管理 `$DSH_HOME/forge-stats/activity.sqlite`，与凭据库和待发队列分离。独立存储用于跨进程重启保留日汇总，表中仅保存员工主体摘要、日期和 Token 合计。数据属本机使用记录，目录和文件权限按当前用户限制，不存会话内容、会话 ID 或凭据。同一系统账号仍可接触本地文件。按主体与日期索引读取当月和前两个月，写入时清理更早的汇总，页面查询不遍历会话。

格式以 `user_version=1` 为准，仅在空库中建表。SQLite 使用 DELETE 日志和 FULL 同步，单次追加与过期清理在短事务内完成。未知版本、损坏或锁冲突保留原库，统计失败不影响对话，不盲目重放。预览目录在退出时由探针清理，临时用量随之删除。需要验证备份时，由测试人员在 Host 关闭后复制独立数据库，恢复到单独的隔离目录核对日汇总。

## 4. 字段与联调

事件公共字段为 `schema_version=1`、`event_id`、UTC `timestamp`、`event_type`、`install_id`、可选 `user_id`、`network_zone`、`app_version`、`dsh_version`、`platform` 和 `data`。字段与 ES Mapping 共用[白名单](../../packages/forge-enterprise-bundle/src/telemetry/schema.mjs)。ES 文档可选的姓名、部门和中心各限 128 个 UTF-16 代码单元，其他字符串最多 64 字节。工号按字符串处理，保留前导零，以英文字母或数字开头，后续还允许点、下划线和短横线。未观测到的字段省略。消息计数是短窗口增量，工单和历史消息不回扫。主任务执行时长按单调时钟计算，工具耗时不与主轮相加。专家受理仅表示已进入队列，可配对的终态回查才结束计时。

在已有发布文档的 `plugin` 里添加下列 `telemetry` 段。以下均为占位符，不是完整发布配置。集群名供部署方与两个入口分别核对，凭据库引用为 `telemetry_username` 和 `telemetry_password`。

```json
{
  "telemetry": {
    "clusterName": "heluo-telemetry-test",
    "dev": { "clusterNodes": "https://es-dev.corp.example:9200" },
    "office": { "clusterNodes": "https://es-office.corp.example:9200" },
    "secrets": { "username": "svc-ci", "password": "<仅在受控发布文档提供>" }
  }
}
```

1. 使用 `node scripts/env-contract.mjs report` 核对五条路径，用 `node scripts/env-contract.mjs validate <文件>` 校验受控文档。工作流只读取一个环境 Secret。
2. 管理侧运行 `node scripts/probe/run-telemetry-es.mjs --template` 获取 ES 7.x 模板正文。部署前核对已有模板优先级与当月索引实际 Mapping。授予专用账号的索引权限范围为 `heluo-telemetry-*`。不要将管理端凭据放入员工包。
3. 使用已安装 Docker Compose 的本机，在仓库根执行 `node scripts/probe/run-telemetry-es.mjs`。探针只使用随机生成的本地测试凭据，占用回环 19200 与 19201 端口，结束后清理本次项目与测试卷。
4. 企业实测分别在两个网区安装同版员工包。用同一测试员工在两台设备登录，各发一条消息。授权检查人员核对两条事件的用户标识相同、设备标识不同、网络区域各自正确。共用节点时仅断开一台测试设备的网络，另一台应继续上报。恢复后按原月份和事件 ID 补传。生产上线前另测同机切换、退出、访问受限以及 60 秒可查询目标。

### 4.1 已有部署接入姓名、工号、部门和中心

1. 在原有 `plugin.iam.profileFields` 字符串中核对姓名、工号、部门和组织路径的映射。若企业 IAM 对应声明为 `displayName`、`employeeNumber`、`orgName` 和 `orgPath`，可填写 `workNo=employeeNumber,name=displayName,department=orgName,departmentPath=orgPath`。保留已有的其他映射，同一键只写一次。确认 IAM 提供 UserInfo 端点和相应声明。无需增加 `plugin.telemetry` 配置键。
2. 发布前，ES 管理员将 `node scripts/probe/run-telemetry-es.mjs --template` 输出的四个新字段合入现有模板，保留企业分片与保留策略。模板只影响新建索引。对当前、已预建和仍可补传的已有月索引逐个核对字段类型并添加映射。下例以 2026 年 12 月为例。

```http
PUT heluo-telemetry-2026.12/_mapping
{
  "properties": {
    "user_name": { "type": "keyword" },
    "department": { "type": "keyword" },
    "parent_department": { "type": "keyword" },
    "work_no": { "type": "keyword" }
  }
}
```

3. 安装新版并重新登录，完成一次对话。授权查询账号按 `event_type=task` 检查新事件的四个字段，核对 `app` 事件不带员工信息。旧索引以 `strict_dynamic_mapping_exception` 拒绝新字段时，客户端记录 `ES_PROFILE_UNMAPPED`，只对被拒的文档去掉这四个字段后用原 ID 重试一次。已入库的历史事件不回填。

## 5. 验证记录

2026-12-15，macOS arm64。本地 Docker ES 7.17.29 两个回环端口连接同一节点，六类合成事件重放后共 12 条，错误密码返回 401，仅写账号搜索返回 403。两个端口的测试不证明企业双网可达。锁定版 [Host 用例](../../tests/forge-enterprise-host.test.mjs)验证真实子进程的区域握手；[队列联调用例](../../tests/telemetry.test.mjs)使用合成 IAM、隔离目录、真实 Worker 和回环 HTTP，验证六类事件与敏感字段排除。实际企业身份、四端安装包、首启性能及生产 ES 小版本待测。尚未装配的邮件融合模块没有产生邮件使用事件。

### 5.1 隔离桌面与真实模型联调

2026-12-15 在 Apple Silicon Mac 以提交 `21e5ce71` 制作本地测试包，使用 Electron 44.11.5、内嵌 DSH 0.3.0-rc.2、Node 24.22.3、pnpm 11.28.5 和独立 Docker ES 7.17.29。员工包 ZIP 的 SHA-256 为 `853b779e767fd2f9a68f2885174b68ae1d93157abcf819e75df193e6b7aa9ca4`，测试壳 app.asar 的 SHA-256 为 `98b6d3d1d9b43296adbb0d60e8ccbc3bc0543b576de27be729b8242ce21e4881`。本机组装的测试壳使用独立用户目录、合成 IAM、模拟开发测试网和真实推理服务。没有使用正式签发的安装包或企业 ES。

- 首次演练时安装器与 Host 的凭据目录不同，登录提示 `IAM_CLIENT_AUTH_UNVERIFIED`。重建隔离环境并统一两者的默认凭据目录后，工作台加载成功，登录前出现两条匿名应用事件。模型目录接口未通过鉴权，经企业模型设置手动添加模型后，推理正常。
- 在新会话中先发普通消息，再显式使用合成技能，然后让模型通过 `skills_search` 只读查询该技能。暂停本次专用 ES 后再完成一轮普通对话。SQLite 中积压的 conversation、model、task 各一条，恢复后约 9 秒清空，三个原事件 ID 在 ES 中各出现一次。
- 对照会话事件与月索引，四轮全部完成，四条用户消息、四条最终回复、一次显式技能触发、一次工具调用。六次模型调用都成功，五次属于对话步骤，一次属于标题生成。当前采集把标题请求也归入 inference，不能把模型调用数直接当成轮数。
- 验证窗口内共 27 条文档，app 2、inventory 7、conversation 5、task 4、model 6、usage 3。事件 ID 无重复，全部通过白名单校验，业务事件归属同一合成主体，应用事件无用户标识。测试消息、回复、私有技能名及明文账号样本未出现在上报数据里。该结果未覆盖真实企业 IAM、办公网、跨设备归属或模型目录成功路径。

### 5.2 员工信息与已有索引验证

2026-12-16，macOS arm64，Node 24.22.3。使用仓库 IAM 服务和回环模拟 OIDC 验证发布映射、两个合成主体登录、退出和换号。原账号退出或换号后，旧事件没有发出。[遥测联调用例](../../tests/telemetry.test.mjs)验证五类员工事件携带姓名、工号、部门和直属上级中心，匿名应用事件不带员工信息，SQLite 主文件与 WAL 均不含这些明文样本或完整组织路径。桌面版本校验覆盖 `0.2.10-test.4` 和从上一测试版升级。

[ES 探针](../../scripts/probe/run-telemetry-es.mjs)在独立 Docker ES 7.17.29 验证旧严格映射下保留原始事件、补齐映射后写入新字段、新模板建月索引、两入口重放去重和只写账号拒读。企业 IAM 声明、内网实际索引和员工安装包待联调。

### 5.3 共用节点与无配置运行

2026-12-17，macOS arm64，Node 24.22.3。[制包回归](../../tests/build-employee-package.test.mjs)用合成地址核对两网共用 HTTP 节点时的员工包配置与清单。[采集回归](../../tests/telemetry.test.mjs)使用同一回环 HTTP 入口、模拟 IAM 和真实 SQLite 队列，验证六类事件仍标明安装网络。无配置时可注册插件接口，员工退出后停止观察员工事件，配置确认前产生的计数和跨越确认时刻的模型调用未补报。未连接企业 ES，内网两端的实际可达性和客户端升级待测。

### 5.4 个人统计隔离验证

在 macOS arm64 使用仓库锁定的 Node、pnpm、DSH 和 Electron，准备 Docker Compose 与回环端口 19200、19201。安装桌面开发依赖并确保锁定版 `dsh` 在 PATH 上或通过 `DSH_BIN` 提供，Electron 可用 `ELECTRON_BIN` 指定同版可执行文件。在仓库根目录执行以下命令。

- `node scripts/probe/run-telemetry-es.mjs --my-stats` 打开交互预览，关闭窗口结束本次隔离环境。
- `node scripts/probe/run-telemetry-es.mjs --stats-smoke` 自动验证两个入口、周期切换、单日提示与刷新。加 `--screenshots` 将浅色、深色、单日提示、下半页和小窗口截图保存到独立临时目录。

2026-12-17，macOS arm64，Node 24.22.3、pnpm 11.28.5、DSH 0.3.0-rc.2、Electron 44.11.5 和 Docker ES 7.17.29。临时 profile 加载本地底座包和探针夹具，经合成 OIDC 登录。在同一回环 ES 写入两个安装实例及另一主体的事件，重放一条既有事件。三个周期的本人消息数分别为 18、126、540，写账号查询仍返回 403。头像和设置两次进入各请求一次，查看日期、切换周期未增加请求，手动刷新增加一次。验证包括深浅色、960×640 窗口和 380px 宽的内容区。隔离探针在首次查询取得本机快照后，用 DSH 会话写入一条合成用量，输入 800、缓存读取 200、输出 300。手动刷新后当日由 0 变为 1,300 Token，重新进入保持不变。交互预览不注入该用量。[本机用例](../../tests/personal-stats.test.mjs)使用 Node 内置 SQLite 3.54.1 验证跨日、换号、锁竞争、回滚、新版拒绝、重开与离线副本恢复。测试使用独立 Electron 窗口和真实 DSH Host，未验证正式员工制品、企业 IAM、生产 ES 或个人网关账单。
