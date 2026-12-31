---
name: produce-promo-video
description: 端到端制作小原 Work 系列 16:9 电影级宣传片。覆盖选题与分镜脚本创作、防呆板叙事与去 AI 味质感打磨、Google Vids 电影级空镜提示词生成（人工交接点）、双声线配音与毫秒级音画字幕对齐、HyperFrames/Pillow 真实桌面 UI 精绘、Apple Silicon GPU 加速压制与双母带 QA 验收；不用于纯文字文案润色或非视频类设计任务。
---

# 小原 Work 系列宣传片端到端制作

6 阶段制作流程中，除 **Google Vids 空镜由人工按提示词生成放回目录** 外，其余步骤由代理与 `scripts/promo-kit/` 自动完成。完整母带规格、11 条 HyperFrames/Pillow 视觉渲染铁律（令牌、SSAA 4x、圆角裁剪、`isascii()` 字体分流、毛玻璃、尾板预擦除、流限定编码等）与 8 项 QA 清单以 [宣传片标准 SOP](../../../scripts/promo-kit/SOP.md) 为唯一真源，本文件不重复。

## 品牌与叙事硬性红线

- **品牌与禁词**：主品牌统一「小原 Work」，子品牌按官方规范命名；严禁 `小原办公`、`小原代码`、`小原work`、`小原Work`、`小芳办公` 或未授权行业词。
- **单视觉中心封面与尾板复用**：封面仅 1 枚官方 Lockup（禁叠加 `app-icon.png` / 角标导致吉祥物重复，禁堆砌多枚功能胶囊）；子品牌尾镜无损复用 `scripts/promo-kit/assets/outro-family-16x9.png`。共享 BGM 首次使用运行 `bash scripts/promo-kit/fetch_assets.sh`。
- **反模板化与主线聚焦**：先读目标子品牌 `docs/` 与 `packages/` 真源提炼 3 个主支柱，用**同一条真实业务单号/任务主线**贯穿全片，按“必选三幕 + 可选模块”撰写 `output/<slug>/edit-sheet.md`。80%+ 篇幅聚焦主业务域；除非主题是安全治理/运维，否则不设大段技术安全科普镜。旁白保持约 `3.5–4.2` 字/秒，已排期核心能力经确认后按终态现在时撰写。
- **去 AI 味、去廉价感与尾句公式**：禁用“不是……而是……”高频对仗、四字排比与空洞黑话（赋能、闭环、范式、复利、降维打击、颠覆）及草根廉价口语；尾镜禁用干念双品牌名收尾，统一采用「系列前缀 + 子品牌名 + 价值 Slogan」。
- **口播与声线一致性**：字幕切片 ≤ 26 字；旁白与字幕展开内部简称（如 `RMP` → `需求管理平台`、`DOP` → `DevOps`），TTS 稿对易连读缩写做空格断词（如 `P R`、`U A T`）。默认单一主旁白声线；确需双声线时按声线拆分为独立单人 TTS 调用（如 `*_male.wav` / `*_female.wav`）分别切静音后拼接，严禁单次多说话人长稿。

## 六阶段执行与人工交接

1. **脚本定稿**：产出 `output/<slug>/edit-sheet.md`，明确 Vids 空镜（人物实景/3D 氛围/宏观空镜）与本地 HyperFrames/`promo_kit`（一切中文 UI、代码、动效、对比条、Logo、尾板）的分工。
2. **Google Vids 空镜（唯一人工交接点）**：交付英文 Prompt（`16:9 1080p`、统一瓷白/冷灰/科技蓝基调、明确 `no text, no subtitles, no UI overlays, no watermarks`）与目标路径 `output/<slug>/vids_raw/V01.mp4 ...`。等待期间**立即并行**推进阶段 3 与阶段 4。
3. **配音与音画锁死**：保存 `output/<slug>/raw_voiceover.wav`，按静音边界反推每镜 `duration`（`atempo` 严格控制在 `0.95 ~ 1.06`，禁硬塞超时长配音）。基于 [项目模板](../../../scripts/promo-kit/project.template.json) 填写 `output/<slug>/project.json` 后运行：
   ```bash
   python3 scripts/promo-kit/sync_audio_srt.py output/<slug>/project.json
   ```
4. **场景精绘**：UI/交互/数据分镜优先走 HyperFrames（`bash scripts/promo-kit/render_hf.sh <hf_dir> <out.mp4>`，模板在 `scripts/promo-kit/hf-template/`），静态合成复用 `promo_kit` 并按项目编写 `output/<slug>/scripts/render_scenes.py`（仓内无通用模板）；渲染前按 [SOP Phase 4](../../../scripts/promo-kit/SOP.md) 逐条核对 11 条视觉规范与垂直安全带（`y=52..116` 眉标、`y=170..845` 主体禁入、`y=870..938` 标语、`y=988..1044` 字幕）。
5. **压制双母带**：先确认已跑 `bash scripts/promo-kit/fetch_assets.sh` 且 Vids 素材齐备，再执行：
   ```bash
   python3 output/<slug>/scripts/render_scenes.py
   bash scripts/promo-kit/build_master.sh output/<slug>/project.json
   ```
6. **QA 抽帧验收**：核查 `output/<slug>/assets/qa_frames/` 中 `build_master.sh` 自动生成的 `qa_00_cover.png` 与每镜 `entry` / `mid` 两帧（`exit（-0.3s）` 与 1:1 局部放大图按 SOP 需要时用 `ffmpeg` 额外抽取），逐项对照 [SOP Phase 6](../../../scripts/promo-kit/SOP.md) 的 8 项必过清单后交付。
