# 查询、今日三视图与协同实体参考

- **今日三视图（`forge_mail_query(view="today")`）**：互斥划分为 `today`（今日到期 / 已安排 / P0-P1 待处理 / 临期外发派单）、`waiting`（等待他人反馈的待办与外发回执）和 `following`（远期或未排期跟踪）。
- **已回复信号（`replied`）**：仅当同一 `thread_id` 下存在时间晚于来信的正常（`clean`）外发邮件时标记为 `true`，不会按主题猜测合并。
- **统一检索（`forge_mail_query(view="search", ...)`）**：3 字以上优先走 FTS5 三元索引，短词或不可用时回退受控 `LIKE`；支持 NFKC 规范化与结构化筛选（`direction`、`hasAttachment`、`unreadOnly`、`sender`、`priority`）及内联语法（`from:`、`has:attachment`、`is:unread`、`p:p0`、`dir:in|out`、`after:`、`before:`）。`spam` 与 `unknown` 邮件始终排除；知识卡片仅返回已确认（`confirmed`）版本。
- **已发送文件夹适配**：工作台「已发送」视图自动隐藏「未读」与「待处理 / 延后」筛选项，聚焦发件核对、回执追踪与撤回状态。
- **安全实体与域名提示（`forge_mail_read_context`）**：仅识别 `REQ-YYYY-NNNN` 需求编号与 `namespace/repo#N` 仓库引用，不识别孤立哈希或模糊简称。`senderDomain` 仅对照用户本地配置的内部域名后缀，不构成 DMARC 或身份认证结论。附带附件元数据清单与外发 `recallStatus`。
