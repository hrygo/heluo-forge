# promo-kit 共享物料

本目录存放 `produce-promo-video` Skill 与 `promo-kit` 脚本共用的公共构建物料。图片类资产随仓库交付；音频体积较大且不走 Git，经 Google Drive 分享链接获取到本目录。

## 文件

| 文件 | 规格 | 用途 | 交付方式 |
|---|---|---|---|
| `outro-family-16x9.png` | `1920×1080` RGB PNG | 系列家族尾板底图（七个子品牌瓷白阵列 + 官方主标） | 随仓库交付 |
| `blueprints-of-ambition.m4a` | AAC-LC `128 kbps`、`48 kHz` Stereo、89.5s | 系列统一 BGM《Blueprints of Ambition》 | Google Drive 分享链接，获取后放入本目录 |

## 获取 BGM

分享链接：<https://drive.google.com/file/d/1oa2EBhzeXSnblurbdLYNRbhSyQ77K74-/view?usp=sharing>

首次使用或文件缺失时执行：

```bash
bash scripts/promo-kit/fetch_assets.sh
```

脚本会下载到 `scripts/promo-kit/assets/blueprints-of-ambition.m4a` 并校验 SHA-256；文件已存在且哈希一致时直接跳过。下载得到的音频副本由 `.gitignore` 忽略，不进入版本库。

也可以手工下载后放置到同一路径，再用 `shasum -a 256` 核对下方的校验值。

## 引用方式

- `project.json` 的路径字段支持 `@kit/` 前缀，按 kit 目录解析，不依赖项目所在位置：

  ```json
  { "bgm": "@kit/assets/blueprints-of-ambition.m4a" }
  ```

- Python 渲染脚本直接引用常量，避免硬编码相对路径：

  ```python
  from promo_kit.assets import BGM_TRACK, OUTRO_FAMILY_PNG
  ```

- 未使用 `@kit/` 前缀的路径仍按 `project.json` 所在目录解析，与既有项目配置兼容。

## 再生成

```bash
# BGM：从原始配乐视频剥离视频轨，统一为 48 kHz AAC
ffmpeg -i <source>.mp4 -vn -c:a aac -b:a 128k -ar 48000 -ac 2 -movflags +faststart \
  scripts/promo-kit/assets/blueprints-of-ambition.m4a

# 尾板：保持 1920×1080 PNG 原样归档
cp <source>/S11-outro-family-16x9.png scripts/promo-kit/assets/outro-family-16x9.png
```

再生成后需同步更新 `fetch_assets.sh` 中的 SHA-256，并重新上传 Drive 替换分享文件。

## 校验值

| 文件 | SHA-256 |
|---|---|
| `outro-family-16x9.png` | `822ea036d1c8c55170d9e393e8f78b04ebf707f59f862885515363a160ddd595` |
| `blueprints-of-ambition.m4a` | `61dbfe0200c649cdebdec36d571b237b7b0ea9bb8dc85fb407ecd3716699b04b` |
