---
name: produce-promo-video
description: 端到端制作小原 Work 系列 16:9 电影级宣传片。覆盖选题与分镜脚本创作、防呆板叙事与去 AI 味质感打磨、Google Vids 电影级空镜提示词生成（人工交接点）、双声线配音与毫秒级音画字幕对齐、HyperFrames/Pillow 真实桌面 UI 精绘、Apple Silicon GPU 加速压制与双母带 QA 验收；不用于纯文字文案润色或非视频类设计任务。
---

# 小原 Work 系列宣传片端到端制作

本技能将《小原 Work》系列宣传片制作标准化为 6 个阶段：除 **Google Vids 电影级空镜由人工按提示词生成并放回目录** 外，其余脚本创作、配音生成、音画锁死、本地精绘、混音压制与抽帧验收均由代理与仓库内 `scripts/promo-kit/` 工具包自动完成。完整工程规范与底层 API 见 [宣传片标准 SOP](../../../scripts/promo-kit/SOP.md)。

## 品牌与母带硬性红线

- **主品牌唯一名称**：**小原 Work**；子品牌按官方规范命名（如「小原智囊 · XiaoYuan Crew」「小原 Code」）。严禁出现 `小原办公`、`小原代码`、`小原work`、`小原Work`、`小芳办公` 或未授权行业词。
- **官方无损资产、单视觉中心封面与官方尾板红线**：
  - 主标固定使用 `docs/assets/branding/cyber-long/primary/lockup-horizontal-light.png`，子品牌与组件图标取自 `docs/assets/branding/cyber-long/`；系列尾板底图 `scripts/promo-kit/assets/outro-family-16x9.png` 随仓库交付；系列 BGM（`scripts/promo-kit/assets/blueprints-of-ambition.m4a`，*Blueprints of Ambition*）不入库，首次使用运行 `bash scripts/promo-kit/fetch_assets.sh` 从分享链接获取（链接与校验值见 `scripts/promo-kit/assets/README.md`）。`project.json` 用 `@kit/assets/<文件名>` 引用，Python 渲染脚本用 `promo_kit.assets` 常量；`build_master.sh` 会自动做前置存在性校验。
  - **封面单视觉中心红线**：封面必须采用系列统一圆角白卡构图（顶部 1 枚纯文字系列胶囊 + 中央**仅 1 枚**官方 Lockup + 1 行主标题与 1 行副标题 + 底部 1 枚渐变主胶囊）。严禁重绘畸变、严禁给透明图标硬加廉价纯色圆底；**严禁在封面或亮相卡中把 `app-icon.png`、已自带图标的 `lockup-horizontal-light.png` 与左上角主品牌角标叠加放置导致同一吉祥物重复出现**，也严禁在底部堆砌 3–4 枚功能标签胶囊分散视觉焦点。
  - **子品牌官方尾板强制复用**：所有子品牌尾镜必须**无损复用** `scripts/promo-kit/assets/outro-family-16x9.png`（预擦除底部旧按钮、在 7 图标家族条中用克制钴蓝边框高亮当前子品牌、烘焙新 Slogan CTA），严禁另画零散尾板。
- **母带技术标准**：`1920×1080`（16:9）、`30fps`、`BT.709`、`48kHz Stereo`、综合响度 `-16 LUFS`（`TP -1.5 dBTP`）、`+faststart`；固定交付字幕母带（`*-zh-1080p.mp4`）与无字幕净版（`*-clean-1080p.mp4`），并通过 `E00` 0.40s 首帧封面 + MP4 `attached_pic` 双保险确保微信/企微封面正确显示。

## 阶段 1：选题拆解与防呆板分镜脚本创作

1. **先读真实代码与架构真源**：读取目标子品牌的实际包目录、设计文档与品牌规范（优先核对 `docs/` 与 `packages/` 权威真源），提炼 3 个主支柱，避免把宣传片写成面面俱到的说明书。
2. **反模板化叙事与单一任务主线（严禁功能拼盘）**：
   - 严禁把所有子品牌硬套进同一套母片节奏，也严禁将宣传片写成互不关联的功能清单罗列。必须从目标产品的真实核心矛盾出发，用**同一条真实业务单号或任务主线**（如研发变更 `CHG-418`）贯穿全片，确保幕与幕之间存在清晰的因果递进。
   - 按**弹性叙事骨架**起草《编导分镜与配音脚本》（保存至 `output/<slug>/edit-sheet.md`），依据片长（30s–60s 轻快体验片 / 60s–110s 旗舰发布片）与产品属性自由拼装：
     - **必选核心三幕**：场景真实矛盾引入 → 产品亮相与核心体验实演 → 品牌收尾与 Slogan 落版。
     - **预留可选分镜模块（按卖点按需选配，不强制全选）**：定位破局与边界澄清镜、效率对比与量化实测镜、多角色/多场景快切镜、跨模块生态联动镜、工程底座与安全治理镜、实战案例与试点成效镜。
3. **80%+ 聚焦主业务域、克制安全篇幅与终态表达**：
   - 子品牌专题片必须将 **80% 以上篇幅聚焦本域核心价值**（如小原 Code 聚焦研发全链路、小原邮件聚焦员工每日收发与找信体验）。除非片子主题就是安全治理或运维，否则**不要单设大段技术安全科普镜**，剔除底层加密细节、追踪像素机制与跨模块合规细枝，用一句自然安心的日常表达收束即可；把次要信息交给画面细节承载，让旁白保持呼吸感（约 `3.5–4.2` 字/秒）。
   - 对已排期且即将落地的核心能力（如插件市场、注册中心、工作台联动），经业务确认后统一按**终态现在时**撰写，避免短期内重拍返工。
4. **文案去 AI 味、去廉价感与尾句 Slogan 红线**：
   - **禁用 AI 味套话**：禁止高频“不是……而是……”对仗拐杖、堆砌四字排比口号，以及空洞黑话（赋能、闭环、范式、复利、降维打击、颠覆等）。
   - **禁用廉价口语**：禁止草根情绪化措辞（如“不糊弄、瞎猜、偷偷合并、直接丢给云端、装上就能干活”），避免拉低企业级产品的专业信任感。
   - **尾句 Slogan 公式**：尾镜口播**严禁以干念双品牌名收尾**（如“小原 Work，小原 Code”）；统一采用 **「系列前缀 + 子品牌名 + 价值 Slogan」**（如“原启新境，小原 Code，让企业研发更从容。”），留出收束余韵。
5. **严格划分画面制作分工**：
   - **Google Vids（Omni）负责**：人物实拍感办公场景、3D 空间/晶格/光流/安全护盾等电影级宏观空镜。
   - **本机 HyperFrames / `promo_kit` 负责**：所有中文 UI 界面、代码与终端面板、桌面交互动效、毛玻璃信息卡、数据对比条、官方 Logo 徽章与尾板。
6. **配音台词与音色一致性规范**：纯中文、自然有节奏、每条字幕切片严格控制在 26 字以内；旁白与字幕中将内部平台简称展开为顺畅全称（如 `RMP` → `需求管理平台`、`DOP` → `DevOps`），同时在 TTS 输入稿中对易连读英文缩写做空格断词（如 `P R`、`U A T`），字幕与 UI 保持规范写法（`PR`、`UAT`、`AIHUB`）。**默认采用单一稳定主旁白声线**（如 `Charon`）以保证全片音色高度统一；若确需双声线（如主旁白 + 品牌女声亮相/收尾），**严禁将长稿塞入单次多说话人 TTS 调用**（极易产生音色漂移），必须按声线拆分为独立的单人 TTS 调用（如 `*_male.wav` 与 `*_female.wav`）分别检测静音边界后再按时间轴拼接。

## 阶段 2：Google Vids 电影级空镜方案（唯一人工交接点）

1. 为每个需要 Vids 生成的镜头输出即拷即用的英文 Prompt（明确 `16:9 1080p`、统一瓷白/冷灰/科技蓝美术基调、主体构图、慢推/平移运镜，并显式约束 **no text, no subtitles, no UI overlays, no watermarks**，避免 AI 生成乱码汉字）。
2. 向用户交付 Prompt 清单与目标存放路径 `output/<slug>/vids_raw/V01.mp4 ...`，请用户手工在 Google Vids 中生成并导出至该目录。
3. **并行推进不空等**：在用户生成 Vids 素材期间，立即并行完成阶段 3 的配音生成与阶段 4 的封面设计、本地 UI 精绘脚本编写。

## 阶段 3：配音生成与毫秒级音画锁死

1. 调用语音合成能力生成完整配音母带并保存至 `output/<slug>/raw_voiceover.wav`（双声线场景分别保存为独立单人轨，如 `*_male.wav` 与 `*_female.wav`）。
2. 检测配音静音边界，记录每镜台词的精确起止时间 `src_start` / `src_end`。**严禁把超长配音硬塞进固定时长视频**——必须以自然语速反推每镜 `duration`，将 `atempo` 严格控制在 `0.95 ~ 1.06`。
3. 复制 [项目配置模板](../../../scripts/promo-kit/project.template.json) 为 `output/<slug>/project.json`，填入每镜时长、配音切片、字幕占比权重与语义触感 SFX 节点（`click` / `toggle` / `pop` / `keytick` / `confirm`），执行对齐脚本（内置溢出断言）：

```bash
python3 scripts/promo-kit/sync_audio_srt.py output/<slug>/project.json
```

## 阶段 4：封面与 HyperFrames / Pillow 双引擎场景精绘

UI/交互/数据类分镜优先采用 **HyperFrames 混合工作流**（`scripts/promo-kit/hf-template/` + `scripts/promo-kit/render_hf.sh`，内置 `hyperframes check --at-transitions` 门禁），静态封面、尾板叠加或纯像素合成复用 `scripts/promo-kit/promo_kit/`（`engine.py`、`ui.py`、`sfx.py`、`assets.py`）。无论采用哪种引擎，均严格遵守以下 11 条视觉与合成铁律：

- **真实桌面端 UI 质感与统一 Design Tokens（HTML 分镜强制红线）**：使用 HTML/CSS 渲染分镜时必须符合真实 **小原 Work** 桌面客户端的交互与视觉质感，严禁粗糙线框或通用多 Tab 仪表盘壳子；全片所有分镜必须共用统一 `styles/tokens.css`（统一壳体尺寸、圆角、语义色板、字体栈与安全区变量）。顶部窗口居中标题仅保留规范主品牌名 `小原 Work`（去除啰嗦双语括号）；企业 IAM / 零信任在线状态有机融合进左下角员工账号卡（`.xy-user-card` + `.xy-iam-inline`），不在右上角悬空漂浮独立状态条；官方 PNG Lockup 挂载前须裁剪多余透明留白并按侧栏内宽 `68%–78%`（约 `204px`）清晰呈现；侧栏与抽屉图标统一使用描边一致的内联 SVG（可配 `.xy-icon-chip`），严禁粗糙纯文本 `</>`；下三分之一（`y=760..960`）信息横幅/胶囊必须使用瓷白磨砂浅色样式（`.xy-lower-banner-light`），严禁深海蓝胶囊与底部深色字幕撞色。
- **动态 3D/AI 空镜防重叠与垂直安全带分区**：在动态 3D 角色登场或推拉运镜空镜上叠加 UI 胶囊/标题前，必须量测全段（含末段拉近放大）主体最大外接框，严格遵守 1080p 垂直安全带分区：顶部眉标（`y=52..116`）、中央主体禁入区（`y=170..845`）、下缘标语带（`y=870..938`）、字幕安全区（`y=988..1044`），并将底部标语入场延迟至暗场/扫光开场过渡落定之后。
- **4x 超采样抗锯齿（SSAA 4x）**：Pillow 原生 1x `ImageDraw` 在 1080p 画面中存在肉眼可见圆角与图标锯齿。所有圆角卡片、圆/椭圆、单选框、开关拨钮、矢量微图标、鼠标指针与底部字幕胶囊必须以 4x 分辨率绘制后 `Image.Resampling.LANCZOS` 下采样，并配合 LRU 缓存复用。
- **圆角蒙版严丝合缝裁剪**：卡片顶部强调色条（`top_bar`）、macOS 窗口顶栏、左侧导航栏与深色资源树严禁直接用普通矩形覆盖圆角容器（会导致色条悬浮错缝或角部溢出）；必须先在独立图层合成内部元素，用 4x AA 圆角蒙版（`ImageChops.multiply` / `putalpha`）严格裁剪，最后再把外框描边画在最顶层。
- **原生字体与 `isascii()` 零豆腐块硬门禁**：只用 `f_bold` / `f_med` / `f_reg`（原生 macOS PingFang SC）与 `f_mono`（Menlo）；**`Menlo` 不含中文字形，凡代码、终端、日志或 Diff 文本必须按 `line.isascii()` 分流**——仅纯 ASCII 使用 `f_mono`，含中文一律回退 `f_reg` / `f_med`；禁用 Unicode 符号，统一用内联 SVG、4x 矢量微图标或官方无损 PNG。
- **零抖动**：所有推拉缩放用 `subpixel_zoom()`，所有 Vids 变速用 `smooth_retime_frames()`；禁止对文字密集 UI 使用 FFmpeg `zoompan`。
- **真毛玻璃与圆角扫光遮罩**：所有半透明浮层用 `draw_frosted_card()`（真实高斯模糊底层像素 + `Image.alpha_composite`）或 CSS `backdrop-filter`，严禁直接在 RGBA 画布上覆写半透明填充；在圆角按钮上叠加扫光时，先用 `ImageChops.multiply` 将扫光 alpha 与 4x 圆角遮罩相乘后再合成，避免边角溢出或变暗。
- **数学精准居中**：所有胶囊、按钮、标签、CTA 文字必须用 `draw_centered_text()` / `draw_centered_v_text()`。
- **尾板旧元素预擦除与子品牌高亮**：复用 `scripts/promo-kit/assets/outro-family-16x9.png` 时，必须在缩放前先擦除原图底部旧按钮，在 7 图标序列中精准框选高亮当前子品牌，并将新的 `draw_gradient_pill()` 直接烘焙到底图上从第 0 帧同步缩放，严禁延迟淡入导致切镜闪现旧文字。
- **微信首帧封面**：调用 `render_cover_leadin()` 生成 `E00_cover_1080p.mp4`（0.40s = 7 帧静止封面 + 5 帧溶入首镜）。
- **流限定编码参数与语义微音效**：使用 FFmpeg 同时封装主视频流与 `attached_pic` 封面流时，H.264 编码参数（`-profile:v:0`、`-level:v:0`、`-r:v:0`）必须加 `:v:0` 流限定符且封面流用 `-c:v:1 copy`，严禁与 `attached_pic` 同用 `-shortest`；UI 交互音效使用 `SfxMixer` 语义触感音效族（`click` / `toggle` / `pop` / `keytick` / `confirm`）并与画面动效精确对齐。

## 阶段 5：GPU 加速渲染与双母带合成

待 `output/<slug>/vids_raw/` 素材齐全后，依次渲染全部分镜并运行通用母带合成脚本（首次先运行 `bash scripts/promo-kit/fetch_assets.sh` 获取共享 BGM）：

```bash
python3 output/<slug>/scripts/render_scenes.py
bash scripts/promo-kit/build_master.sh output/<slug>/project.json
```

- 在本机 macOS 终端运行时自动启用 **PyTorch MPS GPU** 与 **Apple Silicon `h264_videotoolbox`** 硬件编码；在沙盒或无 GPU 环境下自动无损回退 `libx264 -crf 14/15`。
- 字幕统一由 `scripts/promo-kit/burn_subtitles.py` 压制为 4x 超采样圆角午夜蓝 PingFang SC Medium 胶囊（底部安全区 `y=988..1044`，0.10s 淡入淡出，纯中文）。

## 阶段 6：自动化 QA 抽帧验收与交付

`build_master.sh` 会自动执行 `ffprobe` 校验并在 `output/<slug>/assets/qa_frames/` 抽取 **封面帧 + 每镜切入帧（`+0.2s` / `+0.4s`）+ 中点帧 + 退出前帧（`-0.3s`）** 三点时序样本；同时对核心高密度 UI 卡片、顶部强调色条与微图标区域导出 **1:1 局部放大裁剪图** 做微观核验。交付前必须逐项确认：

1. `qa_00_cover.png` 为单视觉中心品牌封面（无重复吉祥物、无多胶囊杂乱堆叠），且 `ffprobe` 确认存在 `attached_pic` 封面流、全轨零错解码（`ffmpeg -v error ... -f null -`）。
2. 核对全部分镜的 `entry`、`mid`、`exit（-0.3s）` 三帧：切镜瞬间无旧底图闪现、无文字重影，动态 3D/AI 空镜末段放大后无 UI 胶囊撞击主体；尾板子品牌高亮框四边像素对称。
3. HTML/本地页面 UI 分镜符合真实小原 Work 桌面端质感（顶栏标题简洁、IAM 状态融合左下角、裁剪 Lockup 比例清晰、内联 SVG 图标无粗糙 `</>`）；所有主标/子品牌图标无误用、无畸变、无禁用词，旁白与字幕无内部平台简称残留。
4. 所有中文（含终端、代码与 Diff 面板）锐利无豆腐块，按钮/胶囊/CTA 严格居中，毛玻璃质感干净通透，下三分之一信息横幅为瓷白磨砂浅色不与底部字幕撞色；1:1 局部放大核查确认圆角卡片、顶部强调色条、窗口边框与微图标严丝合缝且无 1x 锯齿。
5. 字幕位于底部安全区（`y=988..1044`）不遮挡主内容，音画、语义微音效与字幕毫秒级同步，双声线无漂移，双母带时长与技术规格完全一致。
