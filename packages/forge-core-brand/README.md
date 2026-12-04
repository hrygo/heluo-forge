# @heluo/forge-core-brand

状态：可用（品牌令牌校验、回退语义、Web 品牌位与页面身份已由本地单测覆盖，macOS 隔离 Web profile 已核验展开/收起侧栏与首屏动效；桌面壳、Windows、目标部署环境、浏览器安装行为与主题 token 覆盖粒度另行验收，见[详细设计 §12](../../docs/design/plugins/forge-brand.md)与[实现与验证记录](../../docs/design/plugins/forge-brand.md#实现与验证记录)）。

> 河洛（Heluo Forge）品牌与外观配置包：提供「小原 Work / XiaoYuan Work」品牌令牌校验归一与 Web 端四个官方品牌插槽占位。

## 核心能力与概览

| 项 | 内容 |
|---|---|
| 包名 / 形态 | `@heluo/forge-core-brand` · 配置 bundle + Web Client 品牌占位（`client.js`，`immediately: true`，`inject: ['slots']`） |
| 兼容 DSH | 见 `package.json` 的 `engines.dsh` |
| 核心职责 | 校验、归一与回退六项品牌令牌（产品名、Logo、主色、默认主题、页脚、支持链接）；接管 Web 侧栏品牌位、首页徽章与装饰层、页面标题、图标链接及 Web 清单 |
| 身份默认 | 产品名「小原 Work」（XiaoYuan Work）、主色 `#2563eb`（双底 ≥3:1）、主题 `system`、页脚「小原 Work · 企业专属安全工作空间」、随包双模式自适应产品字标 |
| 挂载与插槽 | Host `apply(ctx, config)` 经 `ctx.provide('forge-brand')` 暴露令牌与 Logo 字节（缺接缝记录 `HOST_SEAM_UNAVAILABLE` 不失败）；Web 客户端以 `priority: -10` 注册四个 `ctx.slots` 品牌位：`sidebar.brand.mark`、`sidebar.brand.name`、`conversation.hero.brand.mark` 与 `conversation.hero.frame`（`id: 'heluo-cangchi-frame'`） |
| 不负责 | 不隐含白标客户端发行授权；不修改核心界面结构；不隐藏安全提示、审批与审计入口 |
| 详细设计 | [品牌与外观详细设计](../../docs/design/plugins/forge-brand.md)（状态见[设计索引](../../docs/design/README.md#22-实现与验证入口)） |

## 目录结构与随包资产

| 路径 | 职责 |
|---|---|
| `src/index.mjs` | Host 入口：调用配置校验并通过 `ctx.provide('forge-brand')` 暴露品牌令牌与 Logo 字节 |
| `src/config.mjs` | 品牌令牌校验、对比度检查、相对路径白名单与安全回退默认规则 |
| `client.js` | Web 客户端单 bundle：注册 4 个品牌插槽、接管 `<head>` 标题/图标/manifest，并内联首页苍螭/小原交互动效与主图标 |
| `icon.svg` / `assets/wordmark-*.svg` | 插件列表苍螭图标与三套字标（color/light/dark），与品牌源文件逐字节一致并经品牌 manifest SHA-256 交叉校验 |
| `locale/{en,zh}.json` | 插件管理面多语言元数据 |

## 交互动效与品牌语义

- **称谓边界**：「河洛 · Heluo Forge」为工程名；产品应用内品牌为「小原 Work」，IAM 向导角色名为「小原」。
- **侧栏与主标**：展开侧栏使用 30px 原色小原主标（`primary/hero-mark-ai.png`）与「小原 Work ✦AI」一体化转曲矢量字标及矢量微雕琉璃上标，收起侧栏保留同一原色小原主标；首页徽章、浏览器标签页与安装入口共用瓷白底主图标（`sizes/app-icon-192.png`）。
- **首页苍螭互动（`conversation.hero.frame`）**：默认静止；点击标题「原」触发红金实体龙、点击「新」触发数字龙、双击空白处交替独游；点击中央小原或键盘激活徽章触发小原驭龙环游（首击实体龙、次击数字龙，此后交替），跃出瞬间经筋斗云变身特效切换为双模孙悟原母版精灵（`primary/sun-wuyuan-physical-sprite.png` 与 `primary/sun-wuyuan-digital-sprite.png`），并叠加 60fps 程序化御风披风拖尾与双翎流光。宽屏环绕品牌与输入区，窄屏在品牌上方绕行；键入或组字时立即停止当前动效，空间不足时保持静态。欢迎动效及序列帧限获授权的企业私版制品。

## 验证

```sh
pnpm --filter @heluo/forge-core-brand test
```

## 边界

- 只覆盖受支持的品牌与主题 token，不注入外部脚本或远程资源；Logo 引用仅接受包内相对路径，外链与路径穿越一律拒绝并回退默认。
- 品牌位走宿主正式插槽，不扫描或改写宿主渲染节点；上游官方占位 `ui-brand-official` 由 `@heluo/forge-enterprise-bundle` 补丁层停用，共存时由更低 `priority: -10` 遮蔽。
- 品牌配置不构成对外发行独立白标客户端的授权；白标须走范围变更单独立项。
- 图标与字体须具合法授权，仓库不存放来源不明素材。
- 任一字段异常均回退品牌默认并记录回执，不出现空产品名或空 Logo；产品名超 32 字符截断并加省略号。
