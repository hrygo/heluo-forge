#!/usr/bin/env bash
# Generic dual-master builder + preflight validator + two-pass linear loudnorm + QA keyframe extractor.
# Usage:
#   bash scripts/promo-kit/build_master.sh <path/to/project.json>
set -euo pipefail

export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
KIT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export PROMO_KIT_DIR="$KIT_DIR"

if [[ $# -lt 1 ]]; then
  echo "Usage: bash scripts/promo-kit/build_master.sh <path/to/project.json>"
  exit 1
fi

CFG_PATH="$(python3 -c 'import os,sys; print(os.path.abspath(sys.argv[1]))' "$1")"
CFG_ENV="$(python3 - "$CFG_PATH" <<'PY'
import json, os, shlex, subprocess, sys

sys.path.insert(0, os.environ["PROMO_KIT_DIR"])
from promo_kit.assets import BGM_TRACK, resolve

cfg_path = sys.argv[1]
base = os.path.dirname(cfg_path)
cfg = json.load(open(cfg_path, encoding="utf-8"))
def rp(p): return resolve(p, base)

cover_lead = float(cfg.get("cover_lead_sec", 0.40))
total_dur = round(cover_lead + sum(float(s["duration"]) for s in cfg["scenes"]), 2)
fade_out = float(cfg.get("bgm_fade_out_sec", 3.5))
fade_start = max(0.0, round(total_dur - fade_out, 2))
assets = rp(cfg.get("assets_dir", "assets"))
os.makedirs(assets, exist_ok=True)
clips_dir = rp(cfg.get("clips_dir", "clips"))

vo_path = rp(cfg["synced_vo"]) if "synced_vo" in cfg else os.path.join(assets, "vo_synced.wav")
sfx_path = rp(cfg["synced_sfx"]) if "synced_sfx" in cfg else os.path.join(assets, "sfx_synced.wav")
srt_path = rp(cfg.get("srt_file", "subtitles-zh.srt"))
bgm_path = rp(cfg["bgm"]) if cfg.get("bgm") else str(BGM_TRACK)
cover_path = rp(cfg["cover_png"])
clean_out = rp(cfg["outputs"]["clean_mp4"])
zh_out = rp(cfg["outputs"]["zh_mp4"])
for out_p in (clean_out, zh_out):
    os.makedirs(os.path.dirname(os.path.abspath(out_p)), exist_ok=True)

# Preflight existence check for required assets
required = [
    ("BGM", bgm_path),
    ("synced VO", vo_path),
    ("synced SFX", sfx_path),
    ("SRT", srt_path),
    ("cover PNG", cover_path),
]
missing = [f"{label}: {p}" for label, p in required if not os.path.exists(p)]
if missing:
    hint = ""
    if not os.path.exists(bgm_path):
        hint = (
            "\n\nFetch the shared BGM first: "
            f"bash {os.path.join(os.environ['PROMO_KIT_DIR'], 'fetch_assets.sh')}"
        )
    raise SystemExit(
        "Preflight failed — missing required assets:\n  - " + "\n  - ".join(missing) + hint
    )

# Preflight ffprobe check on E00 + all scene clips (existence, 1920x1080, 30fps, duration tolerance ±0.08s)
clip_specs = [("E00", os.path.join(clips_dir, cfg.get("cover_clip", "E00_cover_1080p.mp4")), cover_lead)]
for s in cfg["scenes"]:
    clip_specs.append((s["id"], os.path.join(clips_dir, s["clip"]), float(s["duration"])))

concat_txt = os.path.join(assets, "concat.txt")
with open(concat_txt, "w", encoding="utf-8") as f:
    for cid, cpath, exp_dur in clip_specs:
        if not os.path.exists(cpath):
            raise SystemExit(f"Preflight failed — missing clip for {cid}: {cpath}")
        probe = subprocess.check_output([
            "ffprobe", "-v", "error", "-select_streams", "v:0",
            "-show_entries", "stream=width,height,r_frame_rate:format=duration",
            "-of", "json", cpath,
        ], text=True)
        info = json.loads(probe)
        st = info["streams"][0]
        actual_dur = float(info["format"]["duration"])
        if int(st["width"]) != 1920 or int(st["height"]) != 1080 or st["r_frame_rate"] != "30/1":
            raise SystemExit(
                f"Preflight failed — clip {cid} ({cpath}) has {st['width']}x{st['height']}@{st['r_frame_rate']}, "
                f"expected 1920x1080@30/1"
            )
        if abs(actual_dur - exp_dur) > 0.08:
            raise SystemExit(
                f"Preflight failed — clip {cid} duration {actual_dur:.3f}s differs from configured {exp_dur:.3f}s (>0.08s)"
            )
        f.write(f"file '{cpath}'\n")

out_vars = {
    "BASE_DIR": base,
    "ASSETS_DIR": assets,
    "CONCAT_LIST": concat_txt,
    "BGM": bgm_path,
    "BGM_VOL": str(cfg.get("bgm_volume", 0.20)),
    "SFX_VOL": str(cfg.get("sfx_volume", 0.85)),
    "VO": vo_path,
    "SFX": sfx_path,
    "SRT": srt_path,
    "COVER": cover_path,
    "CLEAN_OUT": clean_out,
    "ZH_OUT": zh_out,
    "DUR": f"{total_dur:.2f}",
    "FADE_START": f"{fade_start:.2f}",
    "FADE_OUT": f"{fade_out:.2f}",
}
for k, v in out_vars.items():
    print(f"{k}={shlex.quote(v)}")
PY
)" || exit 1
eval "$CFG_ENV"

VIDEO_ONLY="$ASSETS_DIR/video_silent.mp4"
RAW_MIX="$ASSETS_DIR/master_mix_raw_48k.wav"
MIX_AUDIO="$ASSETS_DIR/master_mix_48k.wav"
QA_DIR="$ASSETS_DIR/qa_frames"
mkdir -p "$QA_DIR"

echo "[1/5] Concatenating verified E00 cover + synced scenes -> $VIDEO_ONLY"
ffmpeg -y -v error -f concat -safe 0 -i "$CONCAT_LIST" -c copy "$VIDEO_ONLY"

echo "[2/5] Two-pass linear loudnorm mix (VO + looped BGM vol=$BGM_VOL + SFX vol=$SFX_VOL -> -16 LUFS)"
ffmpeg -y -v error -i "$VO" -stream_loop -1 -i "$BGM" -i "$SFX" -filter_complex "
  [0:a]aresample=48000,aformat=channel_layouts=stereo,atrim=0:${DUR}[vo];
  [1:a]aresample=48000,aformat=channel_layouts=stereo,atrim=0:${DUR},volume=${BGM_VOL},afade=t=in:st=0:d=1.2,afade=t=out:st=${FADE_START}:d=${FADE_OUT}[bgm];
  [2:a]aresample=48000,aformat=channel_layouts=stereo,atrim=0:${DUR},volume=${SFX_VOL}[sfx];
  [vo][bgm][sfx]amix=inputs=3:duration=first:dropout_transition=2:normalize=0[outa]
" -map "[outa]" -ar 48000 -ac 2 -c:a pcm_f32le "$RAW_MIX"

LN_FILTER="$(python3 - "$RAW_MIX" <<'PY'
import json, re, subprocess, sys
r = subprocess.run(
    ["ffmpeg", "-hide_banner", "-i", sys.argv[1], "-af", "loudnorm=I=-16:TP=-1.5:LRA=11:print_format=json", "-f", "null", "-"],
    capture_output=True, text=True, check=True,
)
m = re.search(r"\{[\s\S]*\}", r.stderr)
if not m:
    print("loudnorm=I=-16:TP=-1.5:LRA=11")
else:
    d = json.loads(m.group(0))
    print(
        f"loudnorm=I=-16:TP=-1.5:LRA=11:linear=true:"
        f"measured_I={d['input_i']}:measured_TP={d['input_tp']}:"
        f"measured_LRA={d['input_lra']}:measured_thresh={d['input_thresh']}:"
        f"offset={d['target_offset']}"
    )
PY
)"
ffmpeg -y -v error -i "$RAW_MIX" -af "$LN_FILTER" -ar 48000 -ac 2 -c:a pcm_s16le "$MIX_AUDIO"
rm -f "$RAW_MIX"

echo "[3/5] Muxing clean master (Frame 0 = official cover) -> $CLEAN_OUT"
ffmpeg -y -v error -i "$VIDEO_ONLY" -i "$MIX_AUDIO" -i "$COVER" \
  -map 0:v:0 -map 1:a:0 -map 2:v:0 \
  -c:v:0 copy -c:v:1 png -disposition:v:1 attached_pic \
  -c:a aac -b:a 192k -ar 48000 -ac 2 \
  -t "$DUR" -movflags +faststart "$CLEAN_OUT"

echo "[4/5] Burning cinema-grade PingFang SC subtitle capsules -> $ZH_OUT"
python3 "$KIT_DIR/burn_subtitles.py" "$VIDEO_ONLY" "$MIX_AUDIO" "$COVER" "$SRT" "$ZH_OUT" "$DUR"

echo "[5/5] Verifying masters (ffprobe) & extracting QA frames -> $QA_DIR"
for f in "$CLEAN_OUT" "$ZH_OUT"; do
  echo "--- $(basename "$f") ---"
  ffprobe -v error -show_entries format=duration,size -show_entries stream=codec_type,codec_name,width,height,r_frame_rate,sample_rate,channels -of compact "$f"
done

ffmpeg -y -v error -ss 0.05 -i "$ZH_OUT" -map 0:v:0 -frames:v 1 "$QA_DIR/qa_00_cover.png"
python3 - "$CFG_PATH" "$ZH_OUT" "$QA_DIR" <<'PY'
import json, os, subprocess, sys
cfg = json.load(open(sys.argv[1], encoding="utf-8"))
zh_mp4, qa_dir = sys.argv[2], sys.argv[3]
t = float(cfg.get("cover_lead_sec", 0.40))
for sc in cfg["scenes"]:
    dur = float(sc["duration"])
    entry_dt = min(0.20, max(0.04, dur * 0.2))
    for tag, dt in [("entry", entry_dt), ("mid", dur * 0.5)]:
        ts = t + dt
        out_png = os.path.join(qa_dir, f"qa_{sc['id']}_{tag}_{ts:.1f}s.png")
        subprocess.run(
            ["ffmpeg", "-y", "-v", "error", "-ss", f"{ts:.2f}", "-i", zh_mp4, "-map", "0:v:0", "-frames:v", "1", out_png],
            check=True,
        )
    t += dur
print(f"Extracted entry+mid QA frames for {len(cfg['scenes'])} scenes into {qa_dir}")
PY
