# 模块 2：高密度邮件列表与安全阅读（Stage 1）

## 文档信息

| 项 | 内容 |
| --- | --- |
| 文档编号 | CORP-DSH-DESIGN-040B |
| 文档名称 | 模块 2：高密度邮件列表与安全阅读（Stage 1） |
| 版本 | V2.5.0 |
| 文档状态 | 评审稿 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 负责 | DSH 平台组 |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-29 |
| 目标运行时 | 小原 Work（DSH 版本锚定仓库根目录 `.dsh-version`） |
| 门禁 | 离线实现、单测与本地 mock-host Playwright 双主题预览已通过；真实企业 IAM/Coremail 实机联调与桌面宿主目视验收待验。 |
| 模块状态 | 离线实现与单测通过（企业实机待验） |

> **编制依据**：主设计[小原邮件（Zy-Mail）DSH 原生集成与重构规划方案](../xiaoyuan-mail-native-integration.md)（`CORP-DSH-DESIGN-040 V3.0.0`）、[小原 Work UI 设计规范](../ui-design-guidelines.md)（`CORP-DSH-DESIGN-036`）。Stage 1 唯一实施合同见[模块 8](08-v1-implementation-contract.md)（`CORP-DSH-DESIGN-040H`）；壳层与快捷键见[模块 1](01-dsh-shell-tokens-and-navigation.md)，写信与发送见[模块 3](03-compose-and-approval-safety-console.md)，安全与传输见[模块 6](06-security-dlp-sync-and-verification.md)。

## 1. 范围、空间预算与数据边界

### 1.1 Stage 1 体验目标

点击「小原邮件」默认进入「今日聚焦」（`today`），顶部导航顺序为「今日聚焦 → 收发箱 → 待办 → 知识与规则」。收发箱聚焦高频主线：**扫描与筛选列表 → 打开一封邮件 → 安全阅读与已读同步 → 回复/全部回复/转发或新写邮件**。列表采用紧凑两行摘要（未读标识、发件人/已发送收件人摘要、附件标识、主题、相对时间），长文本单行截断且不溢出；支持顶栏 `/` 检索、面向终端用户的单行筛选条（收件箱为「全部 · 未读 · 重要 · 待处理」+「筛选」Popover；已发送为「全部 · 有附件」+「筛选」Popover；优先级以「紧急 / 重要 / 普通」呈现，不向终端用户暴露 `P0`/`P1`/`P2` 术语）、嵌套文件夹缩进与真实总封数展示、50 封平滑「加载更多」以及端内安全附件预览/受控下载（当前经桌面端二进制代理支持 ≤25 MB；本机静默流式落盘存储跟踪 `#1408`，Office/ZIP 扩展跟踪 `#1407`）。读信页「晨报研判」内嵌卡与更多工作台能力按阶段演进。

### 1.2 `1280×800` / `1440×900` 空间预算（唯一真值）

宿主侧栏展开宽 `224px` 时，`.fmail-root` 可用内容宽分别为 `1056px`（`1280×800`）与 `1216px`（`1440×900`）。`.fmail-root` 设 `16px` 内边距与 `8px` 列间距，列表列宽取 `clamp(276px, 26cqi, 328px)`（相对 `.fmail-root`，不用 `vw`），阅读区取 `flex: 1; min-width: 0;`。

| 视口与侧栏状态 | 列表宽 | 阅读净宽 | 占比与同屏目标 |
| --- | ---: | ---: | --- |
| `1280×800`（侧栏展开，根宽 `1056px`） | `276px` | **`756px`** | **71.6%**；有效列表高 `752px`（扣除宿主顶栏 `48px`）时同屏完整展示 `≥ 5` 行邮件摘要 |
| `1440×900`（侧栏展开，根宽 `1216px`） | `316px` | **`876px`** | **72.0%**；同屏完整展示 `≥ 5` 行邮件摘要 |
| `1024×768`（侧栏折叠 `64px`，根宽 `960px`） | `276px` | `660px` | 触发 `@container fmail-detail (max-width: 680px)`，阅读操作栏收拢为紧凑图标与提示 |
| `960×640`（根宽 `≤ 920px`） | 单栏钻取 | `100%` | 列表与阅读区二选一展示，提供返回列表按钮，且无横向溢出 |

列表容器仅使用 `container-type: inline-size` 并保持内部独立滚动。验收标准映射模块 8 `V1-M1-02`。

### 1.3 数据与只读同步边界

- **唯一数据源**：Client 仅消费模块 8 `GET /messages` 与 `GET /messages/:id` 返回的 Host 快照，不直连 Coremail 或 SQLite。
- **分页与状态隔离**：每页默认 `50` 条、上限 `100` 条，列表头部基于 `mail_folder.total_count` 展示「共 N 封 / 匹配 N 封」，底部单一「加载更多」入口先消费本地 `nextCursor`，本地耗尽且远端 `syncCursor` 非空时向 `POST /sync` 透传 `{ folderId, cursor }` 无缝追加 50 封而不重置已加载列表。IAM 登出或失效时立即清空内存列表与正文。
- **同步与已读回写**：首次 `connected` 且本地文件夹为空时自动触发一次同步，之后支持顶栏手动刷新与受控后台静默同步（遵循 `mail.sync.intervalSec`，隐藏/写信/在途时跳过）；同步失败不得影响本地未发送草稿。当传输能力 `supportsReadState === true` 时，打开未读非垃圾邮件或点击「标为已读/未读」（快捷键 `u`）经 `POST /mail/v1/messages/:id/read-state` 写回服务端并更新本地与侧栏未读计数；传输不支持时 fail-closed 不伪造成功。星标与文件夹移动仍留待后续阶段。

## 2. 邮件列表

### 2.1 顶栏、摘要行与垃圾态标识

- **列表顶栏与独立工具子栏**：主顶栏保持单行高信噪比，展示紧凑边框按钮形态的文件夹切换器（`FolderPicker`，含紧邻旋转指示箭头、层级缩进与未读计数）、最近同步时间、刷新、本地草稿（含活跃未锁定草稿数）、快捷键说明、写邮件与设置入口；列表列顶部设独立凹槽筛选子栏，承载 `/` 检索框、单行快捷筛选胶囊（「全部 · 未读 · 重要 · 待处理」+「筛选」Popover；已发送为「全部 · 有附件」+「筛选」Popover，并在筛选角标中准确统计已选次级条件）与当前文件夹真实封数。
- **摘要行结构**：每行以 `<li>` 包裹主打开按钮与平级快捷已读/未读切换按钮（`supportsReadState === true` 时，避免嵌套 `<button>`）：首行展示静态未读点（`aria-hidden="true"`）、发件人（`role === 'sent'` 时优先展示 `致：<toSummary>`，否则优先显示名、缺失展示邮箱）、附件线性回形针标识（`hasAttachment === true`）与右对齐相对时间；次行展示单行截断主题（已读与未读均满足 WCAG AA 对比度）与最多一行受控 `snippet`。存在检索词时对发件人/收件人、主题与摘要执行纯文本安全高亮。列表采用 `<ul role="list">`，当前打开行标记 `aria-current="true"`。
- **垃圾与未判级标识**：
  - `spam_state === 'spam'`：标记「垃圾邮件」，打开后进入全正文置灰禁交互隔离模式（警示横幅、`sandbox=""`、`data-fmail-spam-locked="1"`），禁用回复、转发与全部附件预览/下载。
  - `spam_state === 'unknown'`：标记「未判级」，绝不视为 `clean`，不进入任何非垃圾派生视图或收件人历史提取；打开后展示显式“未判级”警示条，保持 `strict` 沙箱（零可点链接、零外图、禁用附件）但允许选中复制正文，仅允许用户在该警示下显式发起手动回复/转发。

### 2.2 加载、分页与键盘焦点

- 首次加载或切文件夹展示骨架屏；刷新保留旧列表并标注“刷新中”。加载更多由显式按钮触发，追加后保持焦点不跳动。
- `J`/`K` 与上下方向键在当前已加载列表内移动选中项并滚动至可见区域，遵循模块 1 §5.2 的输入态与 IME 保护。

## 3. 安全阅读区

### 3.1 邮件头、操作与空态

- 阅读区顶部使用 `MailContactHeader` 卡片布局展示发件人首字圆角头像（纯语义 Token 派生）、发件人名称与邮箱（支持一键复制）、可折叠的收件人/抄送、主题、Host 返回时间、`spam_state` 标识与附件操作条（含标题 `附件（N）`、文件名、大小与普通/内联/超大分类）。对 `clean` 邮件开放端内安全预览（光栅图片含魔数嗅探与 AVIF、PDF、≤2 MB 纯文本/代码/配置）与受控 `fetch` + `Blob` 下载（当前经桌面端二进制代理直传上限 `25 MB`；超 `25 MB` 禁用预览与下载并明确提示，文本超 `2 MB` 提示下载查看；不展示「前往企业邮箱网页版」引导）；仅渲染白名单邮件头，不展示 `Bcc`，不将 `References`/`In-Reply-To` 渲染为链接，也不将发件人显示名或域名当作身份认证依据。
- 常规邮件（`clean`）与带警示的 `unknown` 邮件提供回复、全部回复、转发（构造纯文本引用草稿）、已读/未读切换（`supportsReadState === true` 时）与上下封步进（`k` / `j`）；`spam` 邮件禁用回复、转发与所有附件操作，仅保留置灰只读隔离视图。安全提示条按净化结果真实拦截状态降噪呈现，纸面默认跟随宿主 `data-ds-dark-theme`（回退系统偏好）并支持对称手动切换亮/暗纸面。
- 未选中邮件显示空态；404 或失权时立即清空旧正文，防止跨邮件或跨账号残留。

### 3.2 Host HTML 净化与冻结的 `srcdoc` 沙箱闭环

1. **Host 侧唯一净化**：Host `html-sanitizer` 在交付视图前完成不可信 HTML 净化，并仅将净化结果存入 `body_html_sanitized`。Client 严禁使用 `dangerouslySetInnerHTML` 挂入宿主 DOM；净化器异常或输出为空时立即退回纯文本或空态，绝不回退原始 HTML。净化器采用成熟白名单 HTML 解析库，禁止手写正则解析 HTML。
2. **标签与属性白名单**：在惰性文档中剥离 `base`、`embed`、`form`、`iframe`、`link`、`meta`、`object`、`script`、`style`、`svg`、`template` 等高危标签，清除所有 `on*`、`srcdoc`、`srcset` 及易引发 DOM Clobbering 的 `id`/`name`。内联 `style` 若包含 `@import`、`url(`、`expression(`、`image-set(`、`http(s):`、`//`、反斜杠或定位覆盖属性（`position`/`z-index`/`inset`），整段丢弃。
3. **双模式沙箱与资源控制（`clean` 安全富媒体 vs. `spam`/`unknown` strict 不变量）**：
   - **`clean` 安全富媒体模式（`mode: 'rich'`，`--fmail-paper-v3:1`）**：仅对 `spam_state === 'clean'` 邮件启用；采用 `SANDBOX_CSP_RICH`（`default-src 'none'; img-src data:; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'`）与 `sandbox="allow-popups allow-popups-to-escape-sandbox"`（**严禁 `allow-scripts` 与 `allow-same-origin`**）。提升 Coremail `_href`/`_src`，仅保留无控制字符的 `http:`/`https:`/`mailto:` 链接（强制 `target="_blank" rel="noopener noreferrer"`，桌面端 `mailto:` 受全局白名单约束）；保留有界（≤512 KB）光栅 `data:image/*`（允许合法 MIME 参数，禁止 SVG）；`cid:` 与同源 Coremail 内联图标记为 `data-fmail-inline-att` 由父页面经同源鉴权回填；第三方 `http(s)` 图片默认拦截为 `data-fmail-remote-img` 占位，仅在用户显式点击或命中本地「外部图片信任发件人」（`trustedImageSenders`）时经 Host 受控代理加载；加载失败时展示 `[图片加载失败]` / `[外部图片加载失败]` 与重试入口。旧缓存 `clean` 邮件离线打开时仅在响应中返回 `--fmail-paper-v2-compat:1` 兼容视图（不加 `data-fmail-spam-locked="1"`、不覆写库中记录），确保文本可选中且恢复在线后可再次升级为 `rich` 模式。
   - **`spam` 与 `unknown` 严格隔离模式（`mode: 'strict'`，冻结不变量）**：`spam` 与 `unknown` 邮件一律使用 `SANDBOX_CSP`（`default-src 'none'; img-src 'none'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'`）与 `sandbox=""`，剥离全部 `href`/`src`/`_href`/`_src` 并替换为静态占位；Host 在 `GET /messages/:id` 读路径对 `spam_state !== 'clean'` 且包含 `href=`、富媒体图片占位、`img-src data:` 或锁状态不符的缓存无条件重清洗落库，作为服务端不变量。其中 `spam` 强制写入 `data-fmail-spam-locked="1"`（`pointer-events: none; user-select: none`）并叠加置灰警示与附件锁定；`unknown` 保持正文可选中复制，但零可点链接、零外图、禁用附件。
4. **唯一 CSP `<meta>` 注入与可选独立视图令牌**：
   - Host 在封装 `sanitizedHtml` 时**强制注入唯一白名单 `<meta http-equiv="Content-Security-Policy" ...>`**（同时剥离原始邮件中任何 `<meta>` 标签，防止策略被覆盖）。
   - 若运行环境需经独立视图路由加载（`GET /messages/:id/view?token=...`），Host 签发单账号短时一次性 `viewToken`（TTL ≤ 30s、绑定当前 `account_id` 与 `message_id`）并返回同等严格 HTTP `Content-Security-Policy` 与 `frame-ancestors 'self'` 响应头；绝不接受任意 URL 或长效无状态令牌。
5. **垃圾态与隐私保护**：网络日志不出现邮件内远程 URL，控制台与内存不留存原始未净化 HTML。

### 3.3 滚动、缩放与响应式

- 正文 iframe 宽度占满阅读区，内部宽表格支持横向滚动而不撑破 `.fmail-root`；窄屏（`≤ 920px`）单栏钻取并提供返回入口。打开邮件后焦点移至阅读区标题，返回列表时归还对应邮件行。

## 4. 失败处理、验收映射与待确认表

- 连接态优先于邮件列表：`GET /bootstrap` 的 `auth.state` 不是 `connected` 时显示[模块 11 §8](11-desktop-auth-and-session-bridge.md#8-原生连接体验与用户旅程) 的连接视图，不显示空列表或通用错误。收到 `SESSION_EXPIRED` 时清空正文内存视图，并在面板顶部显示内联「重新验证」横幅（仅保留可恢复的文件夹/邮件选择 ID）；`IAM_DENIED` 显示「请先登录企业账号」并走 DSH 登录，不提供邮箱登录按钮；连接状态和失败文案见模块 11 §8.4。上述状态均不写入 `localStorage` / `IndexedDB`。
- 验收映射[模块 8 §10](08-v1-implementation-contract.md#10-stage-1v10验收目标) 的 `V1-M1-01` 与 `V1-M1-02`，覆盖脚本/事件属性/`javascript:`/CSS `url()`/SVG/表单注入、`srcdoc` 白名单 CSP `<meta>` 注入、`clean` 安全富媒体（无 `allow-scripts`/`allow-same-origin`、外部图片默认拦截并支持按需代理，安全 `http(s)`/`mailto:` 链接受桌面壳白名单约束）、`spam`/`unknown` strict 隔离与 Host 侧重清洗兜底（`spam` 锁交互，`unknown` 保留可选中复制）及净化失败回退。

### 待确认表

| 编号 | 具体问题 | 回答责任方 | 截止门禁 |
| --- | --- | --- | --- |
| `040B-Q1` | 宿主 Electron CSP 是否允许插件面板渲染 `sandbox=""` `srcdoc` iframe（或须统一采用短时一次性 `viewToken` 路由） | 小原 Work 宿主安全组 | M1 建包前 |
