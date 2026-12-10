# 小原 Work 系列宣传片 · 电影级制作标准作业程序（SOP v1.5）

本 SOP 提炼自《小原智囊》与《小原 Code》16:9 宣传片的实战与多轮精修复盘，与项目级技能 `.agents/skills/produce-promo-video/SKILL.md` 及 `scripts/promo-kit/` 工具包严格对齐，确保后续小原系列（小原 Code、小原邮件、小原聊天、小原记忆、小原工坊、小原守护等）宣传片可 **高质量、不套壳、零返工复用**。

---

## 一、品牌与母带硬性红线（Phase 0）

### 1. 品牌命名与视觉资产红线
- **主品牌唯一全称**：**小原 Work**
- **禁用词清单**：严禁出现 `小原办公`、`小原代码`、`小原work`、`小原Work`、`小芳办公`、`DOP`（统一用 `DevOps`）、`RMP`（统一用 `需求管理平台`）或未授权垂直行业词。
- **官方无损视觉资产、单视觉中心封面与官方尾板红线**：
  - 严禁重绘畸变、严禁给透明图标硬加廉价蓝圆底。
  - **封面单视觉中心红线**：封面统一采用系列圆角白卡构图（顶部 1 枚纯文字系列胶囊 + 中央**仅 1 枚**官方 Lockup + 1 行主标题与 1 行副标题 + 底部 1 枚渐变主胶囊）；**严禁将 `app-icon.png`、自带图标的 `lockup-horizontal-light.png` 与左上角主品牌角标叠加摆放导致同一吉祥物重复出现**，也严禁在底部堆砌 3–4 枚功能胶囊分散焦点。
  - **子品牌官方尾板强制复用**：所有子品牌尾镜必须无损复用 `scripts/promo-kit/assets/outro-family-16x9.png`，在 7 图标序列中高亮当前子品牌并烘焙新 Slogan CTA，严禁另画零散尾板。
  - 主品牌横版主标：`docs/assets/branding/cyber-long/primary/lockup-horizontal-light.png`
  - 子品牌资产：`docs/assets/branding/cyber-long/sub-brands/<subbrand>/{lockup-vertical.png,lockup-horizontal-light.png,wordmark-light.png,app-icon.png}`
  - 组件图标：`docs/assets/branding/cyber-long/components/*.png`
  - 系列统一尾板底图：`scripts/promo-kit/assets/outro-family-16x9.png`（`1920×1080` PNG，随仓库交付）
  - 系列统一 BGM：`scripts/promo-kit/assets/blueprints-of-ambition.m4a`（*Blueprints of Ambition*，AAC `128 kbps` / `48 kHz`；音频不入库，首次使用运行 `bash scripts/promo-kit/fetch_assets.sh` 从 Google Drive 分享链接获取。`project.json` 用 `@kit/assets/...` 引用或按项目目录覆盖路径；音量 `0.20` ≈ `-14 dB`，循环衔接 + 1.2s 淡入 + 3.5s 淡出，两遍线性 `loudnorm` 混音至 `-16 LUFS`）
  - 共享物料的分享链接、规格、再生成命令与 SHA-256 校验值见 `scripts/promo-kit/assets/README.md`

### 2. 母带技术规格标准
| 项目 | 标准规格 |
| :--- | :--- |
| 分辨率 / 帧率 / 色彩 | `1920×1080`（16:9），`30fps`，`BT.709`（`yuv420p` + `+faststart`） |
| 音频母带 | `48kHz Stereo`，AAC `192kbps`，两遍线性 `loudnorm` 至 `-16 LUFS`（`TP -1.5 dBTP / LRA 11`） |
| 微信 / 企微封面铁律 | **双保险**：`E00` 0.40s（12帧：前 7 帧静止封面 + 后 5 帧溶入首镜）+ MP4 `attached_pic` 封面流 |
| 双母带交付 | `*-zh-1080p.mp4`（纯中文 4x 超采样电影级胶囊字幕版）+ `*-clean-1080p.mp4`（无字幕净版） |

---

## 二、标准六阶段生产流程（与 `produce-promo-video` Skill 1:1 对齐）

### Phase 1：选题拆解、防呆板叙事与文案打磨
1. **先读真源再动笔**：读取 `docs/` 与 `packages/` 实际产品设计、代码实现与品牌规范，提炼 3 个主支柱，避免把 90 秒片子写成功能清单说明书。
2. **反模板化叙事与单一任务主线（严禁功能拼盘）**：
   - 禁止把不同子品牌硬套进同一套母片节奏，也禁止写互不关联的功能点罗列；必须由目标产品的真实核心矛盾出发，用**同一条真实业务单号/任务线程**（如研发变更 `CHG-418`）贯穿全片，保证幕与幕因果自然推进。
   - 按**必选核心三幕 + 6 类预留可选分镜模块**起草 `output/<slug>/edit-sheet.md`：
     - **必选核心三幕**：场景真实矛盾引入 → 产品亮相与核心体验实演 → 品牌收尾与 Slogan 落版。
     - **预留可选分镜模块（按片长与产品属性自由选配）**：定位破局与边界澄清镜、效率对比与量化实测镜、多角色/多场景快切镜、跨模块生态联动镜、工程底座与安全治理镜、实战案例与试点成效镜。
3. **80%+ 聚焦主业务域、克制安全篇幅与终态表达**：
   - 子品牌专题片 80% 以上篇幅聚焦主业务域核心流程（如小原 Code 聚焦研发全链路、小原邮件聚焦日常收发与找信）；除非主题是安全治理或运维，否则不要单设大段技术安全科普镜，删去底层加密、追踪像素与合规枝节，用一句自然安心的日常表达即可，旁白保持 `3.5–4.2` 字/秒呼吸感。
   - 近期待落地的已排期能力经确认后统一按**终态现在时**表达，减少短期重拍成本。
4. **文案去 AI 味、去廉价感与尾句 Slogan 红线**：
   - **禁用 AI 味套话**：避免高频“不是……而是……”对仗句式、四字排比口号堆砌，以及空洞黑话（赋能、闭环、范式、复利、降维打击、颠覆等）。
   - **禁用廉价口语**：避免草根化情绪措辞（如“不糊弄、瞎猜、偷偷合并、直接丢给云端、装上就能干活”），保持克制、沉稳、自然真诚的表达质感。
   - **尾句 Slogan 公式**：尾镜口播严禁以干念双品牌名收尾（如“小原 Work，小原 Code”）；统一采用 **「系列前缀 + 子品牌名 + 价值 Slogan」**（如“原启新境，小原 Code，让企业研发更从容。”）。
   - **口播与简称规范**：旁白和字幕将内部平台简称展开为顺畅全称（如 `RMP` → `需求管理平台`、`DOP` → `DevOps`）；TTS 输入稿对易连读英文缩写做空格断词（如 `P R`、`U A T`），字幕与 UI 保留规范写法（`PR`、`UAT`、`AIHUB`）。
5. **按画面类型严格分工**：
   - **交给 Google Vids（Omni）生成 1080p 实拍/3D 电影级空镜**：人物办公实景、3D 空间/晶格/流体光影、角色登场动画、安全护盾/光幕等宏观氛围镜头。
   - **交给本地 HyperFrames / `promo_kit` 精绘叠加**：所有带中文产品界面、代码/终端面板、桌面端真实交互动画（开关、菜单、打字、光标点击）、结构化数据卡片、品牌徽章、数据对比条与尾板。

### Phase 2：Google Vids 电影级空镜方案（唯一人工交接点）
1. 为每个 Vids 镜头输出即拷即用的英文 Prompt（明确 `16:9 1080p`、瓷白/冷灰/科技蓝基调、慢推/平移运镜，并显式约束 `no text, no subtitles, no UI overlays, no watermarks`）。
2. 请用户手工导出至 `output/<slug>/vids_raw/V01.mp4 ...`；等待期间立即并行推进 Phase 3 与 Phase 4，不空等。

### Phase 3：先声后画 · 配音生成与毫秒级音画锁死（杜绝音画不同步与音色漂移）
> **核心复盘**：严禁先定死 90 秒画面、再把 105 秒配音硬塞进去。必须“以配音自然语速为准，反推每镜时长”。

1. 生成配音母带保存至 `output/<slug>/raw_voiceover.wav`：**默认使用单一稳定主旁白声线**（如 `Charon` 单人模式）以保证全片音色一致；如确需双声线，**必须按声线拆分为独立的单人 TTS 调用**（如 `*_male.wav` 与 `*_female.wav`）并分别做静音检测后再拼装到时间轴，严禁将长稿塞入单次多说话人 TTS 导致音色漂移。
2. 检测静音边界，记录每句配音在原始音频中的精确起止秒数 `src_start` / `src_end`。
3. 复制 `scripts/promo-kit/project.template.json` 为 `output/<slug>/project.json`，填写每镜 `duration`（需满足 `offset + (src_end - src_start) / atempo <= duration`，且 `atempo` 严格控制在 `0.95 ~ 1.06` 保持自然语速）及语义触感 SFX 节点（`click` / `toggle` / `pop` / `keytick` / `confirm`）。`bgm` 等共享物料字段默认用 `@kit/assets/...` 指向仓库资产。
4. 运行音画与字幕锁死脚本（内置溢出断言、尾淡出与防削波限幅）：
   ```bash
   python3 scripts/promo-kit/sync_audio_srt.py output/<slug>/project.json
   ```

### Phase 4：HyperFrames + Pillow 双引擎场景精绘（11 条防坑铁律）
UI/动效/数据类分镜**优先采用 HyperFrames 混合工作流**（`scripts/promo-kit/hf-template/` + `scripts/promo-kit/render_hf.sh`），静态封面、尾板叠加或纯像素合成可继续使用 `promo_kit`：
- **HyperFrames 优先路径**：复制 `scripts/promo-kit/hf-template/` 至 `output/<slug>/hf/`，**全片所有 HTML 分镜必须共用统一的 `styles/tokens.css`**（统一壳体尺寸、圆角、语义色板、字体栈、内联 SVG 图标、真 `backdrop-filter` 毛玻璃与安全区变量），配合 `data-motion-blur="on"` + GSAP 时间轴；需要 1:1 还原真实 Web/桌面前端页面时，可用 `hyperframes capture --local-file` 直接抓取前端原型转化为可编辑组件；需要音乐卡点时，用 `bash scripts/promo-kit/render_hf.sh --beats scripts/promo-kit/assets/blueprints-of-ambition.m4a` 提取节拍点 JSON。渲染与门禁一键完成：
  ```bash
  bash scripts/promo-kit/render_hf.sh output/<slug>/hf output/<slug>/clips/<scene_id>.mp4
  ```
  该脚本会在渲染前自动执行 `hyperframes check --at-transitions`（拦截布局溢出、转场瞬态重叠、WCAG 对比度及死屏问题），并以 `1920×1080@30fps` 输出与 `build_master.sh` 100% 兼容的分镜 MP4。
- **Pillow 兜底路径**：编写 `output/<slug>/scripts/render_scenes.py` 时，直接 `from promo_kit import ...`，共享物料从 `promo_kit.assets` 读取（如 `OUTRO_FAMILY_PNG`、`BGM_TRACK`）。

无论采用哪种渲染引擎，均须严格遵守以下 11 条血泪规范：

1. **真实桌面端 UI 质感与统一 Design Tokens（HTML 分镜强制红线）**：
   - 使用 HTML/CSS 渲染产品分镜时必须符合真实 **小原 Work** 桌面客户端的交互与视觉质感，严禁粗糙线框或通用多 Tab 仪表盘壳子；同项目所有分镜必须共用统一 `styles/tokens.css`，禁止各分镜零散硬编码壳体尺寸与色值。
   - **顶栏克制、状态有机融合**：顶部窗口居中标题仅保留规范主品牌名 `小原 Work`（去除啰嗦双语括号 `（XiaoYuan Work）`）；企业 IAM / 零信任在线状态有机融合进左下角员工账号卡（`.xy-user-card` + `.xy-iam-inline`），不在右上角悬空漂浮独立状态条。
   - **裁剪留白与精准比例**：官方 PNG Lockup 挂载到侧栏前须裁剪多余透明留白，按侧栏内宽 `68%–78%`（约 `204px`）清晰呈现，严禁把未裁剪的大留白 PNG 缩小成模糊小标。
   - **内联 SVG 取代粗糙纯文本符号**：侧栏导航、抽屉标题与卡片图标严禁使用纯文本 `</>`、`[x]` 或裸 Unicode 符号，统一使用描边一致的内联 SVG 矢量图标（可配 `.xy-icon-chip` 微底色芯片）。
   - **零底部字幕撞色**：位于画面下三分之一（`y=760..960`，紧邻底部午夜蓝字幕胶囊）的摘要条、特性横幅或胶囊，必须采用瓷白磨砂浅色样式（`.xy-lower-banner-light` + 克制钴蓝细边 + 深灰墨字），严禁使用深海蓝胶囊与底部字幕撞色。
2. **动态 3D/AI 空镜叠加防重叠与垂直安全带分区**：
   - 在动态 3D 角色登场、Logo 揭示或推拉运镜的 AI 空镜上叠加 UI 胶囊、标题或卡片前，**必须先量测全段（含切入、中点与末段拉近放大）主体最大外接框**，严禁仅凭单帧中点盲猜坐标。
   - 严格执行 1080p 垂直安全带分区：顶部眉标（`y=52..116`）、中央主体禁入区（`y=170..845`，禁止静态胶囊侵入）、下缘标语带（`y=870..938`，同时避开主体底缘与字幕顶缘）、字幕安全区（`y=988..1044`）；底部标语入场须延迟至暗场/扫光开场过渡落定之后。
3. **4x 超采样抗锯齿（SSAA 4x）**：
   - Pillow 原生 1x `ImageDraw` 在 1080p 下圆角卡片、单选框、开关拨钮、微图标与字幕胶囊存在肉眼可见锯齿；所有矢量原语与字幕胶囊必须以 4x 分辨率绘制后 `Image.Resampling.LANCZOS` 下采样，并配合 LRU 缓存复用。
4. **圆角蒙版严丝合缝裁剪（卡片顶条/窗口框体复盘）**：
   - 卡片顶部强调色条（`top_bar`）、macOS 窗口顶栏、左侧导航栏与深色资源树严禁直接用普通矩形覆盖圆角容器（会导致色条悬浮错缝或角部溢出）；必须先在独立图层合成内部元素，用 4x AA 圆角蒙版（`ImageChops.multiply` / `putalpha`）严格裁剪，最后再把外框描边画在最顶层。
5. **原生 PingFang SC + `isascii()` 零豆腐块硬门禁**：
   - 统一使用 `f_bold`（Semibold）、`f_med`（Medium）、`f_reg`（Regular）、`f_mono`（Menlo），回退字体自动切 `index=0`。
   - **`Menlo` 不含中文字形**：任何代码、终端、日志或 Diff 行必须按 `line.isascii()` 分流字体——纯 ASCII 用 `f_mono`，凡含中文一律回退 `f_reg`/`f_med`（`PingFang SC`），彻底杜绝 `□□□` 豆腐块。
   - **严禁在中文 UI 中使用 Unicode Emoji/勾选符（✓ ⚠ ▶ ▾）**，全部改用 4x 矢量微图标、内联 SVG 或官方无损 PNG。
6. **零抖动铁律**：
   - 严禁整数像素 crop+resize 缩放或对文字密集 UI 使用 FFmpeg `zoompan`；所有推拉镜头必须用 `subpixel_zoom()`（浮点 `Image.Transform.AFFINE`）。
   - 所有外部 Vids 素材变速必须用 `smooth_retime_frames()`（浮点帧间线性混合）。
7. **真毛玻璃与圆角扫光遮罩**：
   - 严禁在 RGBA 图像上直接覆写半透明填充；必须使用 `draw_frosted_card()`（真实高斯模糊底层像素 + `_composite_clipped` 安全合成 + 1px 玻璃高光边 + 柔阴影）。
   - 在圆角按钮上叠加半透明玻璃扫光时，先用 `ImageChops.multiply` 将扫光 alpha 与 4x 圆角遮罩相乘后再 `alpha_composite`，避免边角溢出或局部变暗。
8. **数学级精准居中**：
   - 严禁肉眼手算 `y + 12` 偏移；所有胶囊、按钮、Tab、徽章文字必须使用 `draw_centered_text()` / `draw_centered_v_text()`（基于 `textbbox` 精确几何中心）。
9. **复用底图旧元素预擦除与子品牌高亮铁律（`01:35–01:37` 复盘）**：
   - 复用系列尾板（`scripts/promo-kit/assets/outro-family-16x9.png`）时，**必须在缩放前先用纯色彻底擦除旧宣传片烘焙的按钮区域**，在 7 图标序列中用克制钴蓝高亮框标出当前子品牌，并将新渐变胶囊 `draw_gradient_pill()` 直接烘焙在干净底图上随第 0 帧同步缩放，严禁延迟淡入覆盖导致切镜闪现旧文字。
10. **微信首帧封面与 4x 电影级字幕带**：
    - 调用 `render_cover_leadin()`（单帧解码 + `finish_encoder()` 退出码校验）生成 `E00_cover_1080p.mp4`。
    - 淘汰 `libass` 生硬灰框，统一通过 `scripts/promo-kit/burn_subtitles.py` 压制 4x 超采样圆角午夜蓝胶囊（`PingFang SC Medium 28pt` + 1px 微亮描边 + 柔阴影 + `0.10s` 淡入淡出 + 超宽自动缩字），固定底部安全区 `y=988..1044`，纯中文无英文杂音。
11. **FFmpeg 封面流限定符与语义触感微音效铁律**：
    - 同时封装主视频流与 `attached_pic` 封面流时，H.264 参数（`-profile:v:0`、`-level:v:0`、`-r:v:0`）必须显式带 `:v:0` 流限定符且封面流用 `-c:v:1 copy`，避免编码参数误作用于封面流导致压制失败；严禁在封装 `attached_pic` 时附加 `-shortest`。
    - UI 交互微音效通过 `SfxMixer` 按交互语义分层合成（`click` / `toggle` / `pop` / `keytick` / `confirm`），并与画面动效精确对齐时间戳。

### Phase 5：Apple Silicon GPU 加速渲染与双母带合成
`promo_kit/engine.py` 与 `burn_subtitles.py` 已内置自动硬件探测与防死锁 `TemporaryFile` 日志捕获：
- **本机 macOS 终端运行**：自动启用 **PyTorch MPS GPU**（`float16` 帧间混合）+ **VideoToolbox 硬件媒体引擎**（`h264_videotoolbox -q:v 78 -profile:v high -allow_sw 0`），画质无损、速度提升 3–5 倍。
- **沙盒 / 无 GPU 环境运行**：自动无损回退 NumPy + `libx264 -crf 14/15`。

一键完成前置 `ffprobe` 校验、拼接、两遍线性 `-16 LUFS` 混音、封装双母带与全分镜 QA 抽帧（首次先获取共享 BGM）：
```bash
bash scripts/promo-kit/fetch_assets.sh
python3 output/<slug>/scripts/render_scenes.py
bash scripts/promo-kit/build_master.sh output/<slug>/project.json
```

### Phase 6：交付前 8 项必过 QA 验收清单
`build_master.sh` 会在 `assets/qa_frames/` 抽取 **封面帧 + 每个分镜切入点（`+0.2s` / `+0.4s`）+ 中点帧 + 退出前帧（`-0.3s`）** 三点时序样本，同时对高密度 UI 卡片、顶部色条与微图标区域导出 **1:1 局部放大裁剪图** 做微观核验，交付前必须逐项确认：
1. **微信封面与单视觉中心**：`qa_00_cover.png` 是否为单视觉中心品牌封面（无重复吉祥物、无多胶囊杂乱堆叠），且 `ffprobe` 确认存在 `attached_pic` 封面流、全轨零错解码。
2. **三点时序零重叠与尾板对齐**：核对所有分镜的 `entry`、`mid`、`exit（-0.3s）` 三帧——切入瞬间无旧底图残留与重影，动态 3D/AI 空镜末段放大后无 UI 胶囊撞击主体；官方全家福尾板的子品牌高亮框四边对称。
3. **真实桌面 UI 质感与品牌合规**：HTML/本地页面分镜符合真实小原 Work 桌面端质感（顶栏标题简洁、IAM 状态融合左下角、裁剪 Lockup 比例清晰、内联 SVG 图标无粗糙 `</>`）；无禁用词、无畸变图标、旁白与字幕无内部平台简称残留。
4. **字体、抗锯齿与严丝合缝**：所有中文（含终端、代码与 Diff 区域）锐利无锯齿、零豆腐块，所有胶囊/按钮/CTA 文字上下左右严格居中；1:1 局部放大确认圆角卡片、顶部强调色条、窗口边框与微图标严丝合缝且无 1x 锯齿。
5. **质感、安全区与零字幕撞色**：卡片为真毛玻璃或高质感圆角卡片，下三分之一信息横幅为瓷白磨砂浅色不与底部深蓝字幕胶囊撞色；字幕位于底部安全区（`y=988..1044`）且不遮挡主内容。
6. **零抖动**：推拉镜头与 Vids 变速画面肉眼顺滑无微抖。
7. **音画锁死与音色稳定**：抽听首、中、尾三处，旁白与画面动效、语义微音效、字幕毫秒级同步，双声线无音色漂移，BGM 不压人声且淡出平滑无抽吸感。
8. **技术参数**：`1920×1080`、`30fps`、`48kHz Stereo`、`zh` 与 `clean` 双母带时长完全一致。
