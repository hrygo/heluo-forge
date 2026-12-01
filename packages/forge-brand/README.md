# @heluo/forge-brand

状态：可用。品牌令牌校验、回退语义与随包资产的字节一致性具有本地测试；Web 客户端占据侧栏与首页品牌位、接管页面标题、图标链接与 Web 清单，遮蔽语义跑在上游 SlotCore 的用例上，并已在 DSH `0.2.2-rc.5` 的真实 Web 宿主上完成 macOS 本机验证（浅/深主题）；桌面壳内与 Windows 端的渲染、浏览器安装行为与主题 token 覆盖粒度待实测（设计 §12 未决项），本地验证不代表生产就绪。

| 项 | 内容 |
|---|---|
| 形态 | 配置 bundle + Web client 品牌位占位与页面身份接管（`client.js`，`immediately: true`，`inject: ['slots']`） |
| 职责 | 产品名、Logo、主色、默认主题、页脚与支持链接六字段的品牌令牌：校验、归一与安全回退；Web 端把侧栏品牌标、品牌名与首页品牌位占成河洛苍螭与「河洛」，并把页面标题、图标链接、Web 清单与安装名接到河洛身份 |
| 身份默认 | 产品名「河洛」、主色 `#2563eb`（双底 ≥3:1）、主题 `system`、页脚「河洛 · 企业专属安全工作空间」、Logo 为河洛苍螭双模式自适应字标 |
| 挂载 | `apply(ctx, config)` 校验归一后经 `ctx.provide('forge-brand')` 暴露令牌与 Logo 字节（当前无宿主消费方；缺接缝时记录 `HOST_SEAM_UNAVAILABLE`，不失败装载）；Web 客户端经 `ctx.slots` 以 `priority: -10` 占据 `sidebar.brand.mark`、`sidebar.brand.name` 与 `conversation.hero.brand.mark`，等宿主声明后注册，冲突时该位保留原占位并告警 |
| 随包资产 | `icon.svg`、`assets/wordmark-color.svg`、`assets/wordmark-light.svg`、`assets/wordmark-dark.svg` 与品牌源文件逐字节一致并经品牌 manifest SHA-256 交叉校验（package-shape 测试）；应用内主标与 Favicon 的路径、变换与眼隙取自 `icon.svg` |
| 不负责 | 不隐含白标客户端发行授权，不修改核心界面结构，不隐藏安全提示、审批与审计入口 |
| 衔接点 | `slots` 服务的三个品牌位；页面 `<head>` 的标题、图标链接与 manifest；`forge-brand` 令牌（供同组合成员读取） |
| 详细设计 | [详细设计](../../docs/design/plugins/forge-brand.md)（状态见[设计索引](../../docs/design/README.md)） |

## 边界

- 只覆盖受支持的品牌与主题 token，不注入脚本或远程资源；Logo 引用只接受包内相对路径，外链与越界路径一律拒绝并回退上游默认。
- 品牌位走宿主的正式插槽，不扫描、不改写宿主组件渲染出来的节点；上游官方占位由 `@heluo/forge-enterprise` 补丁层停用，仍在组合里时被遮蔽。
- 品牌配置不等于可对外发行独立客户端；白标需范围变更并单独立项。
- 图标与字体须有可用授权，仓库内不放入来源不明的素材。
- 任一字段异常都回退品牌默认并记录回执，不出现空产品名或空 Logo；产品名超 32 字符截断加省略号。
