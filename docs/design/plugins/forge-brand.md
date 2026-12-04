# 品牌与外观详细设计

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-DESIGN-006 |
| 文档名称 | 品牌与外观详细设计 |
| 版本 | V0.7.8 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | DSH 平台组（代拟） |
| 负责 | 平台组（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-04 |
| 门禁 | G2 |
| 模块状态 | 可用（品牌位、小原办公静态主图标、页面身份与恢复语义有离线用例。隔离 Web 首屏已有本机实测；桌面壳、Windows 端及浏览器安装待验见 §12） |

> 编制依据：[产品品牌与员工体验规范](../../architecture/product-brand-and-employee-experience.md)规定员工入口统一称「小原办公」。2026-12-01 核对上游 DSH `0.2.2-rc.5` 的 Web 客户端组合——侧栏品牌标、品牌名与首页品牌位由 `dsh-client-ui-sidebar` 与 `dsh-client-ui-conversation` 声明为三个 single 槽，官方占位来自独立插件 `@deepseek-ai/dsh-client-ui-brand-official`；注册与遮蔽语义由 `@deepseek-ai/dsh-client-ui-slots` 的 SlotCore 定义（single 槽按 `priority` 升序渲染第一个，同优先级重复注册抛错）；页面外壳（标题、图标链接、Web 清单）由 `dsh-web-frontend` 的静态 `index.html` 给出。**未核验**：桌面壳（Electron 封装）内与 Windows 端的渲染、浏览器对 `data:` 形式 Web 清单的安装行为、深浅色主题下主题 token 的覆盖粒度。
>
> 关联文档：[总体架构 §2](../../architecture/platform-architecture.md)、[需求基线 §2](../../requirements/requirements-baseline.md)、[设计索引](../README.md)、[品牌升级实施方案](../../plans/2026-12-01-brand-influence-and-adoption-upgrade.md)。

## 1. 结论

本包提供小原办公（XiaoYuan Work）的品牌令牌、随包字标与 Web 显示身份。「河洛 · Heluo Forge」用于立项、架构和工程交付。

本包覆盖名称、Logo、主色调、默认主题与页脚。首次欢迎语「你好，我是小原，你的 AI 助手。」由应用内 IAM 向导负责。安全提示、审批与审计入口保持原样。白标对外发行不在范围内。

`packages/forge-brand` 按本设计实现：Host 侧的令牌校验、回退语义与随包资产的一致性校验；Web 客户端经宿主正式插槽占据应用内的三个品牌位，并把页面标题、图标链接与 Web 应用清单接到「小原办公」身份上。品牌位的遮蔽语义在上游 SlotCore 上有用例。macOS 隔离 Web 宿主已验证品牌位渲染与页面身份接管；「小原办公」首屏动效的本机验证范围见实现与验证记录。

## 2. 目标与非目标

**目标**

- 一处配置换掉产品名、Logo 与主色，双端表现一致。
- 侧栏品牌名、页面标题和 Web 安装名显示「小原办公」。侧栏、首页、标签页和浏览器安装入口共用小原办公静态主图标。
- 深浅色模式下对比度不下降，不影响可读性。
- 品牌信息缺失时回退上游默认，不出现空 Logo 或空名称；品牌位声明缺失或注册冲突时保留宿主或上游回退，页面身份不受影响。

**非目标**

- 不做白标发行、不做对外销售的多租户外观。
- 不隐藏或弱化安全提示、审批入口与审计入口。
- 不改变布局结构，只改变品牌资产与主题。

## 3. 需求与依赖

| 需求/验收 | 关系 | 说明 |
|---|---|---|
| REQ 统一入口与形态 | 支撑 | 用户看到企业品牌 |
| 验收 A2 安装后可用 | 支撑 | 品牌缺失不影响启动 |
| [品牌规范 §2](../../architecture/product-brand-and-employee-experience.md#2-命名与文案) | 支撑 | 员工从 Web 侧栏、页面标题、浏览器标签页和安装名识别「小原办公」 |

| 依赖 | 类型 | 版本约束 | 缺失时的行为 |
|---|---|---|---|
| `@deepseek-ai/dsh-client-ui-slots` | 上游包（`slots` 服务的注册核心） | 随目标 DSH；测试以 devDependency 钉在 `.dsh-version` 基线 | Web 客户端保持等待（`inject: ['slots']`），不注册品牌位 |
| `@deepseek-ai/dsh-client-ui-sidebar` | 上游包 | 随目标 DSH | 声明 `sidebar.brand.mark` 与 `sidebar.brand.name`；未声明时这两个位不注册，宿主渲染自身回退 |
| `@deepseek-ai/dsh-client-ui-conversation` | 上游包 | 随目标 DSH | 声明 `conversation.hero.brand.mark`；未声明时首页品牌位不注册 |
| `@deepseek-ai/dsh-client-ui-brand-official` | 上游包（官方占位） | 随目标 DSH | 由 `@heluo/forge-enterprise` 补丁层停用；仍在组合里时被更小优先级遮蔽 |
| 客户端主题包 | 上游包 | 随目标 DSH | 用上游默认主题 |

`@deepseek-ai/dsh-brand` 只提供 TypeScript 名义类型辅助函数（`brandString`、`brandNumber`），与产品名、Logo 无关，不是本包的依赖，宿主也没有可读取品牌令牌的同名服务。

## 4. 扩展形态与边界

| 项 | 内容 |
|---|---|
| 形态 | 配置 bundle + Web 客户端插件：品牌 token、主题默认值、品牌位占位与页面身份 |
| 运行位置 | Host 配置 + 客户端渲染（经 `ctx.slots`） |
| 目标 DSH 与 SDK | 随目标版本 |
| 使用的 seam 或服务 | `slots`（`sidebar.brand.mark`、`sidebar.brand.name`、`conversation.hero.brand.mark`、`conversation.hero.frame`）；页面 `<head>`（标题、图标链接、manifest、安装名 `meta`）；`ctx.provide('forge-brand')`（只读令牌，当前无宿主消费方） |
| 不修改的核心 | 组件结构、交互逻辑、安全提示组件、页面正文 |

## 5. 接口与配置

字段缺省即取包内品牌默认（缺省输入等价于完整「小原办公」身份）；字段存在但非法时回退品牌默认并记录回执。

| 配置项 | 类型 | 包内默认 | 必填 | 说明 |
|---|---|---|---|---|
| `brand.productName` | string | `小原办公` | 否 | Host 品牌令牌中的产品名，超 32 字符截断加省略号 |
| `brand.logoPath` | string | `./assets/wordmark-color.svg` | 否 | 包内相对路径（内置浅/深双模式自适应，随包另提供静态 `wordmark-light.svg` / `wordmark-dark.svg`）；外链（含协议、协议相对 `//`）与越界 `..` 一律拒绝并回退上游 |
| `brand.accent` | string | `#2563eb` | 否 | 主色；须在品牌浅底 `#FFFFFF` 与深底 `#090E1A` 上同时保持 ≥3:1 非文本对比度，不足即回退默认 |
| `brand.theme` | `light` \| `dark` \| `system` | `system` | 否 | 默认主题 |
| `brand.footerText` | string | `小原办公 · 企业专属安全工作空间` | 否 | 页脚补充说明 |
| `brand.supportLink` | string | 空 | 否 | 支持入口，仅接受 `http(s)` URL；格式非法即丢弃（内网约束由企业配置侧保证） |

```yaml title="品牌配置（缺省即本套默认，无需补丁层下发）"
brand:
  productName: 小原办公
  logoPath: ./assets/wordmark-color.svg
  accent: '#2563eb'
  theme: system
  footerText: 小原办公 · 企业专属安全工作空间
```

随包资产清单（与品牌源文件逐字节一致，经 `docs/assets/branding/cyber-long/manifest.json` SHA-256 交叉校验）：

| 包内路径 | 品牌源 | 用途 |
|---|---|---|
| `icon.svg` | `primary/symbol-color.svg` | 苍螭插件列表图标与首页游动路径 |
| `client.js` 页面主图标 | `sizes/app-icon-192.png` | 小原办公应用主图标，供 Favicon、Apple 主屏图标与 Web 应用清单离线显示 |
| `client.js` 侧栏专区标 | `primary/sidebar-mark.png` | 24px 侧栏专用小原头标变体（展开与收起通用） |
| `client.js` 首页专区标 | `primary/hero-mark-ai.png` | 首页 Hero 专用小原 AI 去背变体 |
| `assets/wordmark-color.svg` | `primary/wordmark-color.svg` | 小原办公字标（`logoPath` 默认指向，浅/深自适应） |
| `assets/wordmark-light.svg` | `primary/wordmark-light.svg` | 小原办公浅色模式字标 |
| `assets/wordmark-dark.svg` | `primary/wordmark-dark.svg` | 小原办公暗色模式字标 |

小原办公静态主图标基于 2K 全画幅母版 `小原Work_2K_full.png` 派生，保留角色原色与待办卡片构图，随公开包分发；侧栏头标变体与首页 AI 科技去背变体保持同一角色基因，用于应用内两处品牌专区渲染。适用范围见[品牌规范 §3](../../architecture/product-brand-and-employee-experience.md#3-视觉与资产)。

挂载接缝：`apply(ctx, config)` 归一后经 `ctx.provide('forge-brand')` 暴露 `{ brand, logoBytes }`，供同组合的成员只读取用；上游宿主不读取该服务（记录 `HOST_SEAM_UNAVAILABLE` 并保持装载），Logo 字节不进入渲染。

Web 客户端（`client.js`，`dsh.client.inject: ['slots']`）占用上游声明的品牌槽与首页帧槽：

| 槽 | 声明方 | 宿主传入 | 占位组件 |
|---|---|---|---|
| `sidebar.brand.mark` | `dsh-client-ui-sidebar` | `{ size }` | 侧栏专用小原头标变体，装饰图片，`aria-hidden` |
| `sidebar.brand.name` | `dsh-client-ui-sidebar` | 无 | 风格 A 一体实心铭牌锁标：粗体「小原」+ 蓝青渐变实心铭牌「办公」，无障碍名称为「小原办公」 |
| `conversation.hero.brand.mark` | `dsh-client-ui-conversation` | `{ size, className }` | 右侧整体 Brand 锁标：底座化河洛蓝青玻璃态方圆徽章（底部贴合小原 AI 变体消除悬空截断感）+ 数字四角光框 + 竖向光丝分隔 + 双层「原启新境 · 智能工作台 / 小原办公 · XIAOYUAN WORK」，并用纯 CSS `:has()` 隐去宿主相邻原文案，沿用宿主类名以保留几何与悬停动效 |
| `conversation.hero.frame` | `dsh-client-ui-conversation` | `{ hero, children }` | 首页空白态渲染背景光场与河洛苍螭画布。首播的红金实体龙在肩鳞上呈现票版细纹，蓝光沿鳞缘分岔、汇合。首次重放采用完整数字纹理。首页与对话态共享 `display: contents` 容器，宿主 `children` 保持同一位置，对话态仅移除首页装饰与重放交互。 |

占位规则：

- 每个位经 `slots.inject` 等宿主声明该槽之后再注册；声明未到时不注册。
- `priority` 取 `-10`，小于缺省的 `0`。single 槽按优先级升序渲染第一个，同优先级重复注册抛错；`conversation.hero.frame` 作为 hoc 槽使用固定标识 `heluo-cangchi-frame`。上游官方占位仍在组合里时，single 槽被遮蔽而不让本插件激活失败；停用 `ui-brand-official` 行可避免像素鲸鱼框层并存。
- 侧栏两位在一个生成器效果里成对注册，事务安装：一位冲突则两位都不占。某一位注册失败只影响该位，原因写入浏览器控制台，页面身份照常生效；声明稍后才到时注册发生在最初那次调用返回之后，报告放在回调内部，同样可见。
- 各专区资产按宿主给出的尺寸等比显示，首页徽章与图标共用宿主 `size`。品牌位由宿主插槽渲染。
- 标签页可见、本帧品牌锁标与徽章尺寸有效且画布空间充足时，首页自动播放一次。苍螭以 48 节脊柱蛇形游动，从左上十点位顺时针环游，约 5.6 秒后返回起点并回望徽章。宽画面环绕品牌和输入区，窄画面在品牌上方可用空间内绕行。输入框发生输入或输入法开始组字时停止动效，并取消尚未开始的自播。`prefers-reduced-motion` 下保持静止。标签页隐藏或画布折叠为零尺寸时暂停，重新可见且布局有效时从原进度继续。宿主根节点主题标记变化时更新画布色板。
- 首页徽章在画布及本帧锁标、徽章尺寸有效，空间足够且允许动效时提供「重放苍螭动效」按钮，支持键盘激活。首次激活播放数字形态，此后实体与数字形态交替。缺少帧层、尺寸无效、可用空间不足或启用减动效时渲染静态徽章。
- 徽章光点和标题指示点在进入首页时各播放两次脉冲，4.8 秒后停在静态帧。启用减动效时光点保持静止。

页面身份：

- `<title>` 中的宿主名换为 `小原办公`。
- `rel` 含 `icon` 或 `apple-touch-icon` 的链接指向小原办公主图标（PNG data URI），宿主原有的深浅色 `media` 保持不变；没有图标链接时补一条。
- `rel="manifest"` 的链接指向小原办公清单（`name` 与 `short_name` 为「小原办公」，图标为同一份 PNG，声明尺寸 `192x192`）。清单的 `start_url` 与 `scope` 取宿主清单所在的应用根（上游写的是 `./`）：`data:` 清单里的相对引用只能按绝对地址解析，解析后从任何路由安装都从应用根启动，与宿主清单一致；文档没有地址或链接地址无法解析时省略这两项，浏览器取当前页面。应用根跟着宿主清单的地址走：链接已被接管时沿用接管那一刻算出的值，宿主换了清单地址就重算，地址失效时作废；解析失败不缓存，链接就绪后的下一次同步补齐。
- `name` 为 `apple-mobile-web-app-title` 或 `application-name` 的 `meta`，内容改为「小原办公」（iOS 添加到主屏时的名称）；其余 `meta` 不碰。
- 客户端只观察 `<head>`：节点增删、标题文本，以及链接与 `meta` 的 `href`、`content`、`rel`、`type` 属性；宿主复用节点只改属性时也会重新同步，写入前先比对原值（图标的 `type` 一并比对），不会自激成环。卸载时标题、各链接与各 `meta` 写回宿主最近一次设置的值；最后一次同步之后宿主又改过的属性，保留宿主的值。

## 6. 权限、凭据与数据

| 项 | 处理方式 | 生命周期 | 失败时 |
|---|---|---|---|
| 品牌资源 | 随包分发，本地读取 | 随包版本 | 回退上游默认 |
| 用户主题选择 | 用户级设置 | 持久 | 回退 `system` |
| 品牌位占位与页面身份 | 只存在于客户端内存，不持久 | 随插件生命周期 | 还原宿主原值 |
| 日志 | 只记加载成功或回退，不记用户选择明细 | 30 天 | 不影响渲染 |

## 7. 流程

```mermaid
flowchart TD
  A[启动渲染] --> B{品牌配置完整}
  B -->|是| C[应用名称与 Logo]
  B -->|否| D[回退上游默认]
  C --> E{对比度检查通过}
  E -->|否| F[回退默认主色并记日志]
  E -->|是| G[完成]
  D --> G
  F --> G
```

**品牌位**：等宿主声明该槽 → 注册占位 → 宿主渲染优先级最小的占位者；注册冲突时该位保留原占位并告警。

**并发**：渲染只读配置，无共享状态。

**超时**：Logo 读取失败按缺失处理，不阻塞界面。

## 8. 失败模式

| 场景 | 行为 | 用户可见结果 | 是否可重试 |
|---|---|---|---|
| Logo 缺失或损坏 | 回退默认 | 显示上游默认标识 | 修包后重试 |
| 主色对比度不足 | 回退默认主色 | 颜色与预期不同 | 修配置后重试 |
| 名称超长 | 截断并省略 | 名称显示不全 | 修配置后重试 |
| 资源路径为外链 | 拒绝加载 | 保持默认 | 改用本地资源 |
| 品牌位尚未声明 | 不注册，等待声明 | 该位显示宿主自身回退 | 声明落地后自动注册 |
| 品牌位注册冲突 | 该位保留原占位并告警 | 该位显示上游或宿主标识，其余位与页面身份不受影响 | 修正后重载 |
| 宿主没有图标链接 | 补一条指向小原办公主图标 | 标签页显示小原办公主图标 | — |

## 9. 可观测性

| 事件 | 字段 | 去向 | 保留 |
|---|---|---|---|
| 品牌加载 | 结果、回退原因 | 本机日志 | 30 天 |
| 对比度回退 | 原色、回退色（不含用户数据） | 本机日志 | 30 天 |
| 品牌位注册失败 | 槽名、原因（不含用户数据） | 浏览器控制台 | 随页面 |

## 10. 测试矩阵

| 层级 | 覆盖 | 命令 | 状态 |
|---|---|---|---|
| 单元 | 配置校验、对比度与回退、品牌位注册与遮蔽（上游 SlotCore）、主图标资源一致性、首页画布与对话态子节点、装饰动效与减动效、页面身份与还原 | `pnpm --filter @heluo/forge-brand test` | 2026-12-04 品牌包 60 项通过，其中客户端 44 项；见[实现与验证记录](#实现与验证记录) |
| 渲染抽查 | Chromium 夹具：侧栏字标的字号层次和无障碍名称，侧栏和首页的图标解码、显示尺寸与宿主类名，Favicon、Apple 主屏链接和应用清单使用同一图标 | 本机无头 Chromium | 2026-12-02 浅底侧栏与深底首页通过 |
| 契约 | 槽名、宿主传入与上游 `0.2.2-rc.5` 一致 | 对照上游包源码 | 已核对（离线） |
| 集成 | macOS 本机 DSH `0.2.2-rc.5` Web 宿主：企业包品牌位与页面身份；单独装载品牌包的隔离首屏 | `dsh --profile web` + 浏览器 DOM 核对 | 2026-12-01 企业包验证苍螭与「河洛」。2026-12-04 单独装载品牌包验证「小原办公」浅色隔离 Web 首屏全程轨道。桌面壳、Windows 与目标部署环境另行验收 |
| 端到端 | 桌面壳双端各完成一次启动与切换主题；浏览器安装行为 | 手工 | 待实机（GB） |

## 11. 打包、升级与回退

包名 `@heluo/forge-brand`，`private: true`，含配置、本地资源与 Web 客户端脚本，声明 `engines.dsh`。浏览器侧只向宿主 `require('react')`，按发布闭包规则写成可选的宿主 peer（`react >=18`）。`@deepseek-ai/dsh-client-ui-slots` 只是测试依赖，发布清单不携带。

升级：资源路径保持不变，替换文件即可；新增 token 时保留旧默认。

回退：禁用本包后页面标题与图标链接回到宿主原值，品牌位回到宿主自身回退；如需恢复上游官方品牌，同时恢复 `@heluo/forge-enterprise` 补丁层中的 `ui-brand-official` 行。

## 12. 未决事项

| 问题 | 需要谁回答 | 影响 |
|---|---|---|
| 「小原办公」在目标部署 Web 环境、桌面壳（Electron 封装）和 Windows 端的品牌位、页面身份与深浅色主题渲染取证；隔离 Web 首屏本机证据见下 | 平台组（实测） | 上线前验收 |
| 浏览器对 `data:` 形式 Web 清单的解析与安装行为 | 平台组（实测） | 浏览器直接访问时的安装身份 |
| 反向代理设置 CSP 时，`img-src` 须允许图标的 `data:` URI，`manifest-src` 须允许清单的 `data:` URI。上游宿主自身不下发 CSP（`0.2.2-rc.5` 核对） | 平台组（按目标部署核对） | 反向代理加 CSP 的部署 |
| iOS 添加到主屏时对 `apple-touch-icon` 的 PNG data URI 的处理 | 平台组（实测） | iOS 主屏图标 |
| 主题 token 的覆盖粒度 | 平台组（实测） | 第 5 节字段范围 |
| 是否需要按部门区分子品牌 | PMO、平台组 | 多套配置 |
| 页脚是否需要合规声明 | 法务、安全 | `footerText` 内容 |

### 需用户确认的设计选项（增益不明确，暂不采用，保留待定）

| 选项 | 可能的增益 | 代价 | 当前处理 |
|---|---|---|---|
| 按部门下发子品牌 | 归属感 | 配置与资源成倍增加，维护分散 | 不采用，单一企业品牌 |
| 允许用户自换 Logo | 个性化 | 与"企业产品"定位冲突 | 不采用 |
| 品牌化安全提示文案 | 界面统一 | 可能削弱提示的严肃性 | 不采用，安全提示保持原样 |
| 支持启动页动画 | 观感更好 | 增加启动耗时与维护面 | 不采用 |
| 自定义字体文件 | 视觉一致 | 双端字体授权与体积成本 | 不采用 |

以上五项均不影响主链路；若后续确认增益，再单独评估。

## 实现与验证记录

- 实现基线（2026-12-01）：`packages/forge-brand/` 已实现六字段校验与归一（对比度双底 `#FFFFFF` / `#090E1A` ≥3:1 门槛、产品名「河洛」、页脚「河洛 · 企业专属安全工作空间」、32 字符截断、Logo 外链与路径逃逸拒绝、缺失回退品牌默认）、`apply(ctx, config)` 挂载接缝（`ctx.provide('forge-brand')`）、Web 客户端经 `slots` 占据 `sidebar.brand.mark`、`sidebar.brand.name` 与 `conversation.hero.brand.mark`（`priority: -10`），并接管页面标题、图标链接与 Web 清单（卸载还原）；应用内主标与 Favicon 共用同一份定义，路径、变换与眼隙取自 `icon.svg`；`icon.svg`、`assets/wordmark-color.svg`、`assets/wordmark-light.svg`、`assets/wordmark-dark.svg` 与品牌源文件逐字节一致，并经品牌 manifest SHA-256 交叉校验。
- W0-2 安装包兼容性裁决（2026-12-01）：`scripts/release-delivery.mjs` 中 `APP_IDENTITY` 保持底层安装标识符稳态（`appId`、`upgradeGuid`、`productName: 'Heluo Forge Enterprise'`、`executableName: 'heluo-forge-enterprise'` 不变，确保 Windows NSIS 与 macOS `.app` 升级路径不断裂），仅将 `displayName` 及用户可见界面标题、引导页与安装说明统一升级为「河洛」。
- 分发：`@heluo/forge-enterprise` 依赖闭包与补丁层中性行（不带 config）携带本包，品牌身份为包内默认值，公版保持配置中性；同一补丁层停用上游官方品牌占位 `ui-brand-official`（[组合包设计 §5.1.5](forge-enterprise.md)）。
- 本机证据（2026-12-01，DSH `0.2.2-rc.5`）：`packages/forge-brand/test` 39 项与 `packages/forge-enterprise/test` 22 项通过；对 `client.js` 的 25 项受控变异（去掉优先级、调高优先级、观察整个文档、观察器不看属性、渐变 id 全页共用、渐变 id 改回删标点、更换主体路径、放弃清单、清单丢掉启动入口、启动入口取当前页面、应用根不跟宿主清单地址走、清单地址失效后仍留用过期应用根、吞掉非 URL 解析错误、幂等判断不比对图标类型、丢失宿主类名、不注册品牌位、不再接管安装名、还原器不还原原值、还原时不看当前值是否仍由本插件持有、再次接管时不记宿主新值、跳过图标类型还原、延迟路径不报告侧栏冲突、延迟路径不报告首页冲突、冲突后不抛回宿主、拆散成对注册）均有用例变红；Chromium 夹具（上游 SlotCore + 最小渲染器 + 上游品牌位样式）在浅/深两种底色下渲染出苍螭与「河洛」，上游官方占位在场与停用两种情形下胜者一致。
- 真实宿主证据（2026-12-01，DSH `0.2.2-rc.5`，macOS 本机，隔离的 `DSH_HOME`）：`dsh --profile web --patch <补丁> --dump-config` 与 `dsh plugin --profile web add <企业包 tarball>` 之后的 dump 中，`ui-brand-official` 均为 `disabled: true`，且没有 `entry … not found` 警告；启动 Web 界面后，浅/深两种主题下侧栏与首页渲染苍螭与「河洛」，上游鲸鱼路径不在 DOM 中，标题、图标链接、manifest 链接与安装名 `meta` 均已接管，清单的 `start_url` 与 `scope` 解析为应用根，首页像素鲸鱼框层不存在，页面 DOM 中 `DeepSeek Harness`、`Harness` 与 `DSH` 均为 0 处；经 profile 自有补丁层把 `ui-brand-official` 重新启用后，三个品牌位仍是河洛（遮蔽成立，无激活报错），此时出现该插件的首页像素鲸鱼框层。**未验**：桌面壳内与 Windows 端的渲染、浏览器安装行为、主题 token 覆盖（§12）。

- 2026-12-03 离线验证通过品牌包 46 项用例与品牌资产闭包 7 项用例。覆盖侧栏图标与名称、首页图标尺寸与重放按钮、首页与对话态的子节点位置、苍螭双模游动与起收势龙印、窄画布轨道、零尺寸暂停与恢复、深色主题标记、首次自播、装饰脉冲时长与减动效、Favicon 与 Web 清单及卸载还原。Chromium 夹具使用 React 18.3.1，实测双向切换保留宿主子树与焦点，34px 和 48px 图标及徽章在宽窄视口按传入尺寸渲染，320×600 画布双模式各抽样 139 帧均留有边距。主题切换时画布尺寸稳定且更新了点阵色板与代码纹理，画布折叠期间停止绘制并在恢复时保留游动进度，徽章在重放可用时支持 Enter 键激活，两处装饰脉冲在 4.8 秒内结束。当时目标宿主桌面壳、Web 实机渲染与 Windows 端尚待实测，后续 Web 首屏证据见下（§12）。

- 2026-12-04 本地执行 `pnpm --filter @heluo/forge-brand test`，品牌包 60 项全部通过，其中客户端 44 项、配置与包形态 16 项。用例覆盖键入及组字取消待播、隐藏页签和零尺寸画布的暂停与恢复。将环游缩短到 60% 或将蓝光移出鳞缘 4 CSS px，两项变异均使对应断言失败。

- 历史隔离 Web 首屏证据（2026-12-04，短轨道版本，已被下方全程轨道取代；macOS 本机，DSH `0.2.2-rc.5`，Chrome `158.0.8127.89`）：隔离 Web profile 单独装载当时的 `forge-brand`。原生首播共五组，每组于 0.08–4.12 秒采样 103 次。1280×800 与 390×780 浅、深主题的内容绘制与锁标实际最小间距均为 22 CSS px，320×600 浅色为 20 CSS px，均在 4.12 秒清空。设计下限为 16 CSS px。320×320 真实宿主中品牌顶 y=52、画布顶 y=40，因可用空间过低转为静态。真实 Lexical 文本输入及中文组字使动效提前收势，草稿与焦点留在输入框。徽章 Enter 触发数字形态重放，减少动态效果时只显示静态徽章。首尾为六瓣票纹，中间异纹带 `¥`。该记录覆盖隔离 Web 首屏。桌面壳、Windows、浏览器安装与目标部署环境另行验收。

- 2026-12-04 在 macOS 本机的隔离 DSH `0.2.2-rc.5` Web 会话中，以 Chrome `158.0.8127.89` 浅色主题验证全程环游。在 1280×800、390×780 和 320×600 三个视口下以 30 fps 采样，每种形态各有 167 帧可见。动画像素均在画布边缘之内，与品牌组合的最小间距依次为 84、16、14 CSS px，与输入区的最小间距依次为 10.26、126、124 CSS px。320×320 视口在 7.3 秒内采样 220 次，点击静态徽章后也保持静止。在前两个视口，将交付客户端与录屏所用客户端置于相同的播放时刻，逐帧比对画布原始 RGBA 的 SHA-256。两版共 756 帧完全一致，其中 668 帧可见。Windows、Electron 和其他主题另行验收。

## 准入核对要点

**准入关注点**：桌面壳内与 Windows 端上的品牌位与页面身份实测、浏览器安装行为、子品牌与合规页脚。
