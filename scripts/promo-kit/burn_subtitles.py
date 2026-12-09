#!/usr/bin/env python3
"""
Reusable cinema-grade rounded frosted-glass subtitle burner (PingFang SC Medium).
Automatically uses Apple Silicon h264_videotoolbox when available; falls back losslessly to libx264.

Usage:
  python3 scripts/promo-kit/burn_subtitles.py <in_video> <in_audio> <in_cover> <in_srt> <out_mp4> <dur_sec>
"""
import os
import re
import subprocess
import sys
import tempfile
import numpy as np
from PIL import Image, ImageDraw, ImageFilter

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from promo_kit.engine import W, H, FPS, FFMPEG, HAS_VT, f_med

_TIME_RE = re.compile(
    r"(\d{2}):(\d{2}):(\d{2}),(\d{3})\s*-->\s*(\d{2}):(\d{2}):(\d{2}),(\d{3})"
)


def parse_srt(srt_path: str) -> list[tuple[float, float, str]]:
    """Block-based SRT parser supporting UTF-8 BOM and multi-line subtitle cues."""
    with open(srt_path, encoding="utf-8-sig") as f:
        text = f.read().replace("\r\n", "\n").replace("\r", "\n")

    cues: list[tuple[float, float, str]] = []
    for block in re.split(r"\n{2,}", text.strip()):
        lines = [ln.strip() for ln in block.split("\n") if ln.strip()]
        if not lines:
            continue
        ts_idx = next((i for i, ln in enumerate(lines) if "-->" in ln), None)
        if ts_idx is None or ts_idx + 1 >= len(lines):
            continue
        m = _TIME_RE.search(lines[ts_idx])
        if not m:
            continue
        t0 = int(m.group(1)) * 3600 + int(m.group(2)) * 60 + int(m.group(3)) + int(m.group(4)) / 1000.0
        t1 = int(m.group(5)) * 3600 + int(m.group(6)) * 60 + int(m.group(7)) + int(m.group(8)) / 1000.0
        body = "  ".join(lines[ts_idx + 1:])
        cues.append((t0, t1, body))
    return cues


def render_pill_overlay(text: str, font_size: int = 28):
    dummy = Image.new("RGBA", (10, 10))
    dd = ImageDraw.Draw(dummy)
    pad_x = 34
    max_pill_w = W - 80

    # Auto-shrink font if an unusually long cue would overflow horizontal safe zone
    sz = font_size
    while True:
        font = f_med(sz)
        bbox = dd.textbbox((0, 0), text, font=font)
        tw = bbox[2] - bbox[0]
        th = bbox[3] - bbox[1]
        pill_w = int(tw + pad_x * 2)
        if pill_w <= max_pill_w or sz <= 18:
            break
        sz -= 2

    pill_h = 56
    x0 = max(16, (W - pill_w) // 2)
    y0 = H - 92  # Safe bottom zone: y = 988..1044

    strip_y0 = H - 128
    strip_h = 128
    ly0 = y0 - strip_y0

    strip = Image.new("RGBA", (W, strip_h), (0, 0, 0, 0))
    sh = Image.new("RGBA", (W, strip_h), (0, 0, 0, 0))
    sd = ImageDraw.Draw(sh)
    sd.rounded_rectangle((x0, ly0 + 5, min(W - 16, x0 + pill_w), ly0 + pill_h + 5), radius=18, fill=(2, 6, 23, 130))
    sh = sh.filter(ImageFilter.GaussianBlur(10))
    strip = Image.alpha_composite(strip, sh)

    # 4x supersampled anti-aliased rounded pill (zero corner jaggies)
    ss = 4
    px1 = min(W - 16, x0 + pill_w)
    pw_actual = px1 - x0
    pad_ss = 4
    pill_hi = Image.new("RGBA", ((pw_actual + pad_ss * 2) * ss, (pill_h + pad_ss * 2) * ss), (0, 0, 0, 0))
    phd = ImageDraw.Draw(pill_hi, "RGBA")
    phd.rounded_rectangle(
        (pad_ss * ss, pad_ss * ss, (pad_ss + pw_actual) * ss, (pad_ss + pill_h) * ss),
        radius=18 * ss,
        fill=(15, 23, 42, 224),
        outline=(255, 255, 255, 58),
        width=ss,
    )
    pill_lo = pill_hi.resize((pw_actual + pad_ss * 2, pill_h + pad_ss * 2), Image.Resampling.LANCZOS)
    strip.alpha_composite(pill_lo, (x0 - pad_ss, ly0 - pad_ss))

    txt_layer = Image.new("RGBA", (W, strip_h), (0, 0, 0, 0))
    pd = ImageDraw.Draw(txt_layer, "RGBA")
    tx = (W - tw) / 2.0 - bbox[0]
    ty = ly0 + (pill_h - th) / 2.0 - bbox[1] - 1
    pd.text((tx, ty + 1), text, font=font, fill=(0, 0, 0, 140))
    pd.text((tx, ty), text, font=font, fill=(255, 255, 255, 255))
    strip = Image.alpha_composite(strip, txt_layer)

    arr = np.array(strip, dtype=np.float32)
    return strip_y0, arr[:, :, :3], arr[:, :, 3:4] / 255.0


def main() -> None:
    if len(sys.argv) < 7:
        print("Usage: python3 burn_subtitles.py <in_video> <in_audio> <in_cover> <in_srt> <out_mp4> <dur_sec>")
        sys.exit(1)

    in_video, in_audio, in_cover, in_srt, out_mp4, dur_sec = sys.argv[1:7]
    dur_sec = float(dur_sec)
    cues = parse_srt(in_srt)
    vcodec_label = "h264_videotoolbox (Apple Silicon GPU)" if HAS_VT else "libx264 CRF 15 (CPU)"
    print(f"Pre-rendering {len(cues)} PingFang SC subtitle pills | encoder={vcodec_label}")
    rendered = [(t0, t1, render_pill_overlay(txt)) for (t0, t1, txt) in cues]

    vcodec_args = (
        ["-c:v:0", "h264_videotoolbox", "-q:v:0", "78", "-profile:v:0", "high", "-allow_sw:v:0", "0"]
        if HAS_VT
        else ["-c:v:0", "libx264", "-preset", "medium", "-crf", "15"]
    )

    # Use TemporaryFile for stderr on both decoder and encoder to avoid pipe-buffer deadlock
    with tempfile.TemporaryFile() as dec_err_f, tempfile.TemporaryFile() as enc_err_f:
        dec = subprocess.Popen(
            [
                FFMPEG, "-v", "error", "-i", in_video,
                "-vf", f"scale={W}:{H}:flags=lanczos",
                "-f", "rawvideo", "-pix_fmt", "rgb24", "-",
            ],
            stdout=subprocess.PIPE,
            stderr=dec_err_f,
        )
        enc = subprocess.Popen(
            [
                FFMPEG, "-y", "-v", "error",
                "-f", "rawvideo", "-vcodec", "rawvideo", "-pix_fmt", "rgb24",
                "-s", f"{W}x{H}", "-r", str(FPS), "-i", "-",
                "-i", in_audio,
                "-i", in_cover,
                "-map", "0:v:0", "-map", "1:a:0", "-map", "2:v:0",
                *vcodec_args,
                "-pix_fmt", "yuv420p",
                "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709",
                "-c:v:1", "png", "-disposition:v:1", "attached_pic",
                "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2",
                "-t", f"{dur_sec:.2f}", "-movflags", "+faststart",
                out_mp4,
            ],
            stdin=subprocess.PIPE,
            stderr=enc_err_f,
        )

        frame_bytes = W * H * 3
        idx = 0
        fade = 0.10
        assert dec.stdout is not None and enc.stdin is not None
        while True:
            raw = dec.stdout.read(frame_bytes)
            if len(raw) < frame_bytes:
                break
            t = idx / FPS
            active = None
            for t0, t1, ov in rendered:
                if t0 <= t <= t1:
                    a_fade = min(1.0, (t - t0) / fade, (t1 - t) / fade)
                    active = (ov, max(0.0, a_fade))
                    break
            if active is None:
                enc.stdin.write(raw)
            else:
                (strip_y0, ov_rgb, ov_a), a_fade = active
                frame = np.frombuffer(raw, dtype=np.uint8).reshape((H, W, 3)).copy()
                a = ov_a * a_fade
                roi = frame[strip_y0:, :, :].astype(np.float32)
                frame[strip_y0:, :, :] = (roi * (1.0 - a) + ov_rgb * a).astype(np.uint8)
                enc.stdin.write(frame.tobytes())
            idx += 1

        dec.stdout.close()
        dec_rc = dec.wait()
        enc.stdin.close()
        enc_rc = enc.wait()

        dec_err_f.seek(0)
        dec_err = dec_err_f.read().decode("utf-8", errors="replace").strip()
        enc_err_f.seek(0)
        enc_err = enc_err_f.read().decode("utf-8", errors="replace").strip()

    if dec_rc != 0:
        raise RuntimeError(f"Subtitle decoder failed (exit {dec_rc}): {dec_err}")
    if enc_rc != 0:
        raise RuntimeError(f"Subtitle encoder failed (exit {enc_rc}): {enc_err}")
    if idx == 0:
        raise RuntimeError(f"No frames processed from {in_video}")
    print(f"Burned subtitles across {idx} frames -> {out_mp4}")


if __name__ == "__main__":
    main()
