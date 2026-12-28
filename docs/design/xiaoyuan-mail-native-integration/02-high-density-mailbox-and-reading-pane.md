# 模块 2：高密度邮件列表与安全阅读（Stage 1）

## 文档信息

| 项 | 内容 |
| --- | --- |
| 文档编号 | CORP-DSH-DESIGN-040B |
| 文档名称 | 模块 2：高密度邮件列表与安全阅读（Stage 1） |
| 版本 | V2.4.1 |
| 文档状态 | 评审稿 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 负责 | DSH 平台组 |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-28 |
| 目标运行时 | 小原 Work（DSH 版本锚定仓库根目录 `.dsh-version`） |
| 门禁 | 当前无实现包、渲染测试或实机结果；下文行数、宽度与安全要求均为待验目标，不是实测结论。 |
| 模块状态 | 规划 |

> **编制依据**：主设计[小原邮件（Zy-Mail）DSH 原生集成与重构规划方案](../xiaoyuan-mail-native-integration.md)（`CORP-DSH-DESIGN-040 V3.0.0`）、[小原 Work UI 设计规范](../ui-design-guidelines.md)（`CORP-DSH-DESIGN-036`）。Stage 1 唯一实施合同见[模块 8](08-v1-implementation-contract.md)（`CORP-DSH-DESIGN-040H`）；壳层与快捷键见[模块 1](01-dsh-shell-tokens-and-navigation.md)，写信与发送见[模块 3](03-compose-and-approval-safety-console.md)，安全与传输见[模块 6](06-security-dlp-sync-and-verification.md)。

## 1. 范围、空间预算与数据边界

### 1.1 Stage 1 体验目标

Stage 1.x 聚焦高频主线：**扫描与筛选列表 → 打开一封邮件 → 安全阅读与已读同步 → 回复/全部回复/转发或新写邮件**。列表采用紧凑两行摘要（未读标识、发件人/已发送收件人摘要、附件标识、主题、相对时间），长文本单行截断且不溢出；支持顶栏 `/` 元数据检索、「未读 / 有附件」快捷筛选、远端翻页加载更早邮件与附件元数据展示。归档、稍后提醒、FTS5 全文检索与附件安全下载/预览留待 Stage 3（[模块 4](04-knowledge-workbench-and-priority-rules.md)），读信页「晨报研判」内嵌卡留待 Stage 2（[模块 10](10-native-daily-briefing.md)）。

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
- **分页与状态隔离**：每页默认 `50` 条、上限 `100` 条，本地列表经 `nextCursor` 翻页；当远端文件夹仍存在更早邮件（`syncCursor` 非空）时，提供显式「加载更早邮件」入口向 `POST /sync` 透传 `{ folderId, cursor }` 增量拉取并落盘，不将单页条数推断为总同步水位。IAM 登出或失效时立即清空内存列表与正文。
- **同步与已读回写**：首次 `connected` 且本地文件夹为空时自动触发一次同步，之后支持顶栏手动刷新与受控后台静默同步（遵循 `mail.sync.intervalSec`，隐藏/写信/在途时跳过）；同步失败不得影响本地未发送草稿。当传输能力 `supportsReadState === true` 时，打开未读非垃圾邮件或点击「标为已读/未读」（快捷键 `u`）经 `POST /mail/v1/messages/:id/read-state` 写回服务端并更新本地与侧栏未读计数；传输不支持时 fail-closed 不伪造成功。星标与文件夹移动仍留待后续阶段。

## 2. 邮件列表

### 2.1 顶栏、摘要行与垃圾态标识

- **列表顶栏与独立工具子栏**：主顶栏保持单行高信噪比，展示文件夹切换、最近同步时间、刷新、本地草稿（含活跃未锁定草稿数）、快捷键说明、写邮件与设置入口；列表列顶部设独立凹槽筛选子栏，承载 `/` 元数据检索框、「全部 / 未读 / 有附件」筛选切换与当前列表计数。
- **摘要行结构**：每行以 `<li>` 包裹主打开按钮与平级快捷已读/未读切换按钮（`supportsReadState === true` 时，避免嵌套 `<button>`）：首行展示静态未读点（`aria-hidden="true"`）、发件人（`role === 'sent'` 时优先展示 `致：<toSummary>`，否则优先显示名、缺失展示邮箱）、附件线性回形针标识（`hasAttachment === true`）与右对齐相对时间；次行展示单行截断主题（已读与未读均满足 WCAG AA 对比度）与最多一行受控 `snippet`。存在检索词时对发件人/收件人、主题与摘要执行纯文本安全高亮。列表采用 `<ul role="list">`，当前打开行标记 `aria-current="true"`。
- **垃圾与未判级标识**：
  - `spam_state === 'spam'`：标记「垃圾邮件」，打开后进入只读隔离模式，禁用回复与转发。
  - `spam_state === 'unknown'`：标记「未判级」，绝不视为 `clean`，不进入任何非垃圾派生视图或收件人历史提取；打开后展示显式“未判级”警示条，允许只读阅读，且仅允许用户在该警示下显式发起手动回复/转发。

### 2.2 加载、分页与键盘焦点

- 首次加载或切文件夹展示骨架屏；刷新保留旧列表并标注“刷新中”。加载更多由显式按钮触发，追加后保持焦点不跳动。
- `J`/`K` 与上下方向键在当前已加载列表内移动选中项并滚动至可见区域，遵循模块 1 §5.2 的输入态与 IME 保护。

## 3. 安全阅读区

### 3.1 邮件头、操作与空态

- 阅读区顶部展示发件人首字圆角头像（纯语义 Token 派生）、发件人名称与邮箱（支持一键复制）、可折叠的收件人/抄送、主题、Host 返回时间、`spam_state` 标识与只读附件元数据条（含标题 `附件（N）`、文件名、大小与普通/内联/超大附件分类，Stage 1.x 不下载二进制正文并提示前往企业邮箱网页版查看原图或下载），仅渲染白名单邮件头；不展示 `Bcc`，不将 `References`/`In-Reply-To` 渲染为链接，也不将发件人显示名或域名当作身份认证依据。
- 常规邮件（`clean`）与带警示的 `unknown` 邮件提供回复、全部回复、转发（构造纯文本引用草稿）、已读/未读切换（`supportsReadState === true` 时）与上下封步进（`k` / `j`）；`spam` 邮件禁用回复与转发，仅保留只读隔离视图。安全提示条按净化结果是否真实拦截图片/链接降噪呈现，纸面默认跟随宿主 `data-ds-dark-theme`（回退系统偏好）并支持对称手动切换亮/暗纸面。
- 未选中邮件显示空态；404 或失权时立即清空旧正文，防止跨邮件或跨账号残留。

### 3.2 Host HTML 净化与冻结的 `srcdoc` 沙箱闭环

1. **Host 侧唯一净化**：Host `html-sanitizer` 在交付视图前完成不可信 HTML 净化，并仅将净化结果存入 `body_html_sanitized`。Client 严禁使用 `dangerouslySetInnerHTML` 挂入宿主 DOM；净化器异常或输出为空时立即退回纯文本或空态，绝不回退原始 HTML。净化器采用成熟白名单 HTML 解析库，禁止手写正则解析 HTML。
2. **标签与属性白名单**：在惰性文档中剥离 `base`、`embed`、`form`、`iframe`、`link`、`meta`、`object`、`script`、`style`、`svg`、`template` 等高危标签，清除所有 `on*`、`srcdoc`、`srcset` 及易引发 DOM Clobbering 的 `id`/`name`。内联 `style` 若包含 `@import`、`url(`、`expression(`、`image-set(`、`http(s):`、`//`、反斜杠或定位覆盖属性（`position`/`z-index`/`inset`），整段丢弃。
3. **链接与外部资源全阻断**：Stage 1 阅读区为纯静态只读视图——禁用所有链接点击（`<a>` 移除 `href` 或仅保留可选中纯文本）；剥离所有 `<img>` 远程与相对源并替换为「外部图片已拦截」静态占位；同步剥离 `picture`、`source`、`video`、`audio` 与 CSS `url()` 远程字体。
4. **冻结的 `srcdoc` + 白名单 CSP 沙箱**：
   - 净化后的 HTML 仅注入 `sandbox=""`（不含 `allow-scripts`、`allow-same-origin`、`allow-forms`、`allow-top-navigation`）的 `srcdoc` iframe。
   - 为避免 `srcdoc` 脱离独立 HTTP 响应头而弱化策略，Host 在封装 `sanitizedHtml` 时**强制注入唯一白名单 `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'none'; style-src 'unsafe-inline'; font-src 'none'; media-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'">`**（同时剥离原始邮件中任何 `<meta>` 标签，防止策略被覆盖）。
   - 若运行环境需经独立视图路由加载（`GET /messages/:id/view?token=...`），Host 签发单账号短时一次性 `viewToken`（TTL ≤ 30s、绑定当前 `account_id` 与 `message_id`）并返回同等严格 HTTP `Content-Security-Policy` 与 `frame-ancestors 'self'` 响应头；绝不接受任意 URL 或长效无状态令牌。
5. **垃圾态与隐私保护**：垃圾邮件正文同样只经净化纯文本/沙箱只读展示；网络日志不出现邮件内远程 URL，控制台与内存不留存原始未净化 HTML。

### 3.3 滚动、缩放与响应式

- 正文 iframe 宽度占满阅读区，内部宽表格支持横向滚动而不撑破 `.fmail-root`；窄屏（`≤ 920px`）单栏钻取并提供返回入口。打开邮件后焦点移至阅读区标题，返回列表时归还对应邮件行。

## 4. 失败处理、验收映射与待确认表

- 连接态优先于邮件列表：`GET /bootstrap` 的 `auth.state` 不是 `connected` 时显示[模块 11 §8](11-desktop-auth-and-session-bridge.md#8-原生连接体验与用户旅程) 的连接视图，不显示空列表或通用错误。收到 `SESSION_EXPIRED` 时清空正文内存视图，并在面板顶部显示内联「重新验证」横幅（仅保留可恢复的文件夹/邮件选择 ID）；`IAM_DENIED` 显示「请先登录企业账号」并走 DSH 登录，不提供邮箱登录按钮；连接状态和失败文案见模块 11 §8.4。上述状态均不写入 `localStorage` / `IndexedDB`。
- 验收映射[模块 8 §10](08-v1-implementation-contract.md#10-stage-1v10验收目标待建包后执行) 的 `V1-M1-01` 与 `V1-M1-02`，覆盖脚本/事件属性/`javascript:`/CSS `url()`/SVG/表单注入、`srcdoc` 白名单 CSP `<meta>` 注入、远程图片阻断、链接不可点击、无 `allow-same-origin`、`spam`/`unknown` 隔离及净化失败回退。

### 待确认表

| 编号 | 具体问题 | 回答责任方 | 截止门禁 |
| --- | --- | --- | --- |
| `040B-Q1` | 宿主 Electron CSP 是否允许插件面板渲染 `sandbox=""` `srcdoc` iframe（或须统一采用短时一次性 `viewToken` 路由） | 小原 Work 宿主安全组 | M1 建包前 |
