# 桌面数据采集与存储

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-DESIGN-035 |
| 文档名称 | 桌面数据采集与存储 |
| 版本 | V0.2.1 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 负责 | 项目负责人 |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-15 |
| 门禁 | 双网四端、凭据交付、ES 实际小版本和数据保留规则待企业验证 |

## 1. 装配与配置

[工作项 #949](https://github.com/hrygo/heluo-forge/issues/949) 仅适用小原 Work 的 heluo-desktop。桌面壳后台线程独占本地队列，主进程在当前 profile 子进程与队列之间传递事件、批次和确认。[企业底座](plugins/forge-enterprise.md)从[安装网络区域](../architecture/network-zone.md)选择节点。无独立插件、开关页面或查询接口。停用采集不影响登录、对话和必要审计。

[发布配置](../architecture/enterprise-config.md)在 HELUO_RELEASE_CONFIG 的 plugin.telemetry 下有五个字符串。共用 clusterName、secrets.username、secrets.password，两网分别填写 dev.clusterNodes 与 office.clusterNodes。节点为逗号分隔的 HTTPS REST 来源，纯 HTTP 只用于回环演练。五项全空关闭，部分设置或缺网络规则拒绝制包。Host 用时从凭据库按引用获取密钥。DSH_TELEMETRY_DISABLED 非空时不建库、不发送。关闭后不清除旧数据，下一次启用先淘汰过期事件。

## 2. 事件契约

| event_type | 事实及口径 |
|---|---|
| app | 版本首次观测、启动结论、升级、渲染故障。环境快照仅记系统版本、Electron 版本和内存分桶。首次观测不能推断未启动的安装。 |
| conversation | 新会话、当日活跃会话、用户入队消息与最终回复分别计数。内部注入、工具、重试与流式片段不算对话消息。 |
| task | 主轮、子代理、工作流、后台作业、专家委派分别计时。主轮只计自身起止，包含等待，不加子任务时长。执行完毕不代表业务验收。 |
| model | 同一步受管推理的重试合为一次逻辑调用，记录首次响应、总耗时、重试与最终结果。员工活跃、额度和费用以网关为准。 |
| inventory | 插件与技能每日或变化后盘点。按 snapshot_id 关联明细与结束计数，缺片不得认定旧资产已卸载。未装技能管理器不推定技能数为零。 |
| usage | 工具、插件、技能和已接入的企业功能增量。任务内工具数只描述任务，不能再累加进全局工具次数。 |

员工事件通过 ctx.iam.getSession() 核验就绪状态和有效期，按 SHA-256(JSON([域标记,issuer,subject])) 生成稳定 user_id。只在原账号重新通过验证后补传。无身份时只允许匿名应用事件。install_id 由应用首次采集时随机生成，随正常升级延续。私有资产使用每个安装独立的 HMAC。用户标识仍属受控数据。拒绝未知字段和自由文本，诊断不输出载荷、身份、地址、请求头或原始错误。

## 3. 存储与交付

壳在应用用户目录 telemetry 下使用独立 telemetry.sqlite。SQLite WAL，队列最多 5000 条、有效载荷合计 5 MiB、保留 14 天，先到先淘汰。数据库页和 WAL 开销另计。队列是可丢弃的短期缓冲，无业务备份要求。高版本或损坏库原样保留。凭据库与遥测库隔离。文件权限无法防止同 OS 账号的同权进程读取数据。

每 10 秒或满 50 条经 HTTPS POST /_bulk 发送。每条 create 使用稳定 UUID 和发生时的 UTC 月索引 heluo-telemetry-yyyy.MM，含跨月补传。超时 3 秒，逐项确认，401/403 暂停，临时失败退避，不跟随重定向。ES 7.x 管理侧按 clusterName 核对两网节点，预置模板及当前、下月索引，补传窗口内保留旧索引。建议管理侧每天按 timestamp 清理超过 30 天的文档，过期空索引整月删除。

写账号仅授予匹配索引的 create_doc，管理、查询与清理凭据不得随包交付。共享账号不能独立证明事件真实性，同权插件或持包者可获取交付密钥或伪造数据。数据只用于产品观察，不能作安全审计或访问授权。企业启用前须核验内网可达、TLS、身份跨端一致性、凭据轮换与数据治理。个人和企业分析、报表及展示另行处理。

## 4. 字段与联调

事件公共字段为 `schema_version=1`、`event_id`、UTC `timestamp`、`event_type`、`install_id`、可选 `user_id`、`network_zone`、`app_version`、`dsh_version`、`platform` 和 `data`。字段与 ES Mapping 共用[白名单](../../packages/forge-enterprise-bundle/src/telemetry/schema.mjs)，字符串最多 64 字节。未观测到的字段省略。消息计数是短窗口增量，工单和历史消息不回扫。主任务执行时长按单调时钟计算，工具耗时不与主轮相加。专家受理仅表示已进入队列，可配对的终态回查才结束计时。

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
4. 企业实测分别在两个网区安装同版员工包。用同一测试员工在两台设备登录，各发一条消息。授权检查人员核对两条事件的用户标识相同、设备标识不同，停一侧入口后另一侧无新增跨区文档。恢复后按原月份和事件 ID 补传。生产上线前另测同机切换、退出、访问受限以及 60 秒可查询目标。

## 5. 验证记录

2026-12-15，macOS arm64。本地 Docker ES 7.17.29 两个回环端口连接同一节点，六类合成事件重放后共 12 条，错误密码返回 401，仅写账号搜索返回 403。两个端口的测试不证明企业双网可达。锁定版 [Host 用例](../../tests/forge-enterprise-host.test.mjs)验证真实子进程的区域握手；[队列联调用例](../../tests/telemetry.test.mjs)使用合成 IAM、隔离目录、真实 Worker 和回环 HTTP，验证六类事件与敏感字段排除。实际企业身份、四端安装包、首启性能及生产 ES 小版本待测。尚未装配的邮件融合模块没有产生邮件使用事件。

### 5.1 隔离桌面与真实模型联调

2026-12-15 在 Apple Silicon Mac 以提交 `21e5ce71` 制作本地测试包，使用 Electron 44.11.5、内嵌 DSH 0.3.0-rc.2、Node 24.22.3、pnpm 11.28.5 和独立 Docker ES 7.17.29。员工包 ZIP 的 SHA-256 为 `853b779e767fd2f9a68f2885174b68ae1d93157abcf819e75df193e6b7aa9ca4`，测试壳 app.asar 的 SHA-256 为 `98b6d3d1d9b43296adbb0d60e8ccbc3bc0543b576de27be729b8242ce21e4881`。本机组装的测试壳使用独立用户目录、合成 IAM、模拟开发测试网和真实推理服务。没有使用正式签发的安装包或企业 ES。

- 首次演练时安装器与 Host 的凭据目录不同，登录提示 `IAM_CLIENT_AUTH_UNVERIFIED`。重建隔离环境并统一两者的默认凭据目录后，工作台加载成功，登录前出现两条匿名应用事件。模型目录接口未通过鉴权，经企业模型设置手动添加模型后，推理正常。
- 在新会话中先发普通消息，再显式使用合成技能，然后让模型通过 `skills_search` 只读查询该技能。暂停本次专用 ES 后再完成一轮普通对话。SQLite 中积压的 conversation、model、task 各一条，恢复后约 9 秒清空，三个原事件 ID 在 ES 中各出现一次。
- 对照会话事件与月索引，四轮全部完成，四条用户消息、四条最终回复、一次显式技能触发、一次工具调用。六次模型调用都成功，五次属于对话步骤，一次属于标题生成。当前采集把标题请求也归入 inference，不能把模型调用数直接当成轮数。
- 验证窗口内共 27 条文档，app 2、inventory 7、conversation 5、task 4、model 6、usage 3。事件 ID 无重复，全部通过白名单校验，业务事件归属同一合成主体，应用事件无用户标识。测试消息、回复、私有技能名及明文账号样本未出现在上报数据里。该结果未覆盖真实企业 IAM、办公网、跨设备归属或模型目录成功路径。
