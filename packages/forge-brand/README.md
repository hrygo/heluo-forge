# @heluo/forge-brand

状态：可用。品牌令牌校验、回退语义、Web 品牌位与页面身份由本地测试覆盖。2026-12-01 已在 macOS 上验证 DSH `0.2.2-rc.5`，当时的显示名为「河洛」。2026-12-04 已在 macOS 隔离 Web profile 单独装载品牌包，验证了「小原办公」侧栏在两种主题下的展开与收起，以及宽窄首屏的小原驭龙动效。桌面壳、Windows、目标部署环境、浏览器安装行为和主题 token 覆盖粒度另行验收（设计 §12）。

| 项 | 内容 |
|---|---|
| 形态 | 配置 bundle + Web client 品牌位占位与页面身份接管（`client.js`，`immediately: true`，`inject: ['slots']`） |
| 职责 | 产品名、Logo、主色、默认主题、页脚与支持链接六字段的品牌令牌：校验、归一与安全回退；Web 侧栏品牌名、页面标题、Web 清单与安装名使用「小原办公」；侧栏与首页徽章共用手持清单的小原，浏览器标签页与安装入口使用产品主图标，插件列表使用苍螭图形 |
| 身份默认 | 产品名「小原办公」（英文 XiaoYuan Work）、主色 `#2563eb`（双底 ≥3:1）、主题 `system`、页脚「小原办公 · 企业专属安全工作空间」，Logo 令牌指向随包的双模式自适应产品字标 |
| 挂载 | `apply(ctx, config)` 校验归一后经 `ctx.provide('forge-brand')` 暴露令牌与 Logo 字节（当前无宿主消费方；缺接缝时记录 `HOST_SEAM_UNAVAILABLE`，不失败装载）；Web 客户端经 `ctx.slots` 以 `priority: -10` 占据 `sidebar.brand.mark`、`sidebar.brand.name` 与 `conversation.hero.brand.mark`，等宿主声明后注册，冲突时该位保留原占位并告警 |
| 随包资产 | `icon.svg`、`assets/wordmark-color.svg`、`assets/wordmark-light.svg`、`assets/wordmark-dark.svg` 与品牌源文件逐字节一致并经品牌 manifest SHA-256 交叉校验（package-shape 测试）；Web 产品主图标内联于 `client.js`，页面主图标、手持清单形象和骑姿 PNG 分别与登记的 `sizes/app-icon-192.png`、`primary/hero-mark-ai.png`、`primary/hero-rider.png` 一致 |
| 不负责 | 不隐含白标客户端发行授权，不修改核心界面结构，不隐藏安全提示、审批与审计入口 |
| 衔接点 | `slots` 服务的三个品牌位；页面 `<head>` 的标题、图标链接与 manifest；`forge-brand` 令牌（供同组合成员读取） |
| 详细设计 | [详细设计](../../docs/design/plugins/forge-brand.md)（状态见[设计索引](../../docs/design/README.md)） |

## 边界

- 「河洛 · Heluo Forge」是工程项目名。IAM 向导以角色名「小原」呈现首次欢迎语。首页苍螭以 48 节脊柱蛇形游动，约 5.6 秒从左上十点钟方向顺时针绕行一周并返回。首播呈现红金实体龙，肩鳞刻有票版细纹，蓝光沿鳞缘分岔、汇合。小原在龙返回时侧身回应，手中清单闪光。点击中央小原或用键盘激活徽章，小原会跃上龙肩，随龙环游一圈后归位。首次骑乘为数字龙，此后与实体龙交替。宽屏环绕品牌和输入区，窄屏在品牌上方绕行。键入或开始组字会停止当前动效并取消待播。可用空间不足或启用减动效时，徽章保持静态。欢迎动效及其序列帧限获授权的企业私版制品。
- 只覆盖受支持的品牌与主题 token，不注入脚本或远程资源；Logo 引用只接受包内相对路径，外链与越界路径一律拒绝并回退上游默认。
- 品牌位走宿主的正式插槽，不扫描、不改写宿主组件渲染出来的节点；上游官方占位由 `@heluo/forge-enterprise` 补丁层停用，仍在组合里时被遮蔽。
- 品牌配置不等于可对外发行独立客户端；白标需范围变更并单独立项。
- 图标与字体须有可用授权，仓库内不放入来源不明的素材。
- 任一字段异常都回退品牌默认并记录回执，不出现空产品名或空 Logo；产品名超 32 字符截断加省略号。
