#!/usr/bin/env bash
# Bridge between HyperFrames (HTML/CSS/GSAP) and promo-kit (build_master.sh).
# Runs `hyperframes check --at-transitions`, renders 1920x1080@30fps MP4, and
# verifies exact ffprobe compliance before handing off to build_master.sh.
#
# Usage:
#   bash scripts/promo-kit/render_hf.sh <hf-project-dir> <output-mp4> [--comp <file.html>] [--vars '<json>'] [--skip-check]
#   bash scripts/promo-kit/render_hf.sh --beats <audio-file> [output-json]
set -euo pipefail

export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"

if ! command -v hyperframes >/dev/null 2>&1; then
  echo "Error: hyperframes CLI not found in PATH (/opt/homebrew/bin)." >&2
  exit 1
fi

if [[ "${1:-}" == "--beats" ]]; then
  AUDIO_PATH="${2:?Usage: render_hf.sh --beats <audio-file> [output-json]}"
  OUT_JSON="${3:-}"
  if [[ -n "$OUT_JSON" ]]; then
    hyperframes beats "$AUDIO_PATH" -o "$OUT_JSON"
  else
    hyperframes beats "$AUDIO_PATH"
  fi
  exit 0
fi

if [[ $# -lt 2 ]]; then
  echo "Usage: bash scripts/promo-kit/render_hf.sh <hf-project-dir> <output-mp4> [--comp <file.html>] [--vars '<json>'] [--skip-check]"
  exit 1
fi

HF_DIR="$(cd "$1" && pwd)"
OUT_MP4="$(python3 -c 'import os,sys; print(os.path.abspath(sys.argv[1]))' "$2")"
shift 2

COMP_FILE=""
VARS_JSON=""
SKIP_CHECK=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --comp) COMP_FILE="$2"; shift 2 ;;
    --vars) VARS_JSON="$2"; shift 2 ;;
    --skip-check) SKIP_CHECK=1; shift ;;
    *) echo "Unknown option: $1" >&2; exit 1 ;;
  esac
done

mkdir -p "$(dirname "$OUT_MP4")"

if [[ "$SKIP_CHECK" -eq 0 ]]; then
  echo "[1/3] Running HyperFrames pre-render gate (lint + runtime + layout + contrast + transitions)..."
  (cd "$HF_DIR" && hyperframes check --at-transitions)
fi

RENDER_ARGS=(--fps 30 -o "$OUT_MP4")
if [[ -n "$COMP_FILE" ]]; then
  RENDER_ARGS+=(-c "$COMP_FILE")
fi
if [[ -n "$VARS_JSON" ]]; then
  RENDER_ARGS+=(--variables "$VARS_JSON")
fi

echo "[2/3] Rendering HyperFrames composition -> $OUT_MP4"
(cd "$HF_DIR" && hyperframes render "${RENDER_ARGS[@]}" < /dev/null)

echo "[3/3] Verifying output compliance with build_master.sh (1920x1080@30/1)..."
ffprobe -v error -select_streams v:0 \
  -show_entries stream=width,height,r_frame_rate,pix_fmt:format=duration \
  -of compact "$OUT_MP4"

python3 - "$OUT_MP4" <<'PY'
import json, subprocess, sys
out = subprocess.check_output([
    "ffprobe", "-v", "error", "-select_streams", "v:0",
    "-show_entries", "stream=width,height,r_frame_rate:format=duration",
    "-of", "json", sys.argv[1],
], text=True)
st = json.loads(out)["streams"][0]
if int(st["width"]) != 1920 or int(st["height"]) != 1080 or st["r_frame_rate"] != "30/1":
    raise SystemExit(
        f"Compliance check failed: got {st['width']}x{st['height']}@{st['r_frame_rate']}, expected 1920x1080@30/1"
    )
print("OK: clip is 100% drop-in compatible with build_master.sh")
PY
