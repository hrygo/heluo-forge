"""Core rendering, font management, anti-jitter retiming, and Apple Silicon GPU acceleration."""
import glob
import math
import os
import shutil
import subprocess
import tempfile
import numpy as np
from PIL import Image, ImageFont

W, H, FPS = 1920, 1080, 30
FFMPEG = shutil.which("ffmpeg") or "/opt/homebrew/bin/ffmpeg"

_FONT_PF_INFO: tuple[str, bool] | None = None
FONT_MONO = "/System/Library/Fonts/Menlo.ttc"

_FONT_CACHE: dict[tuple[str, int], ImageFont.FreeTypeFont] = {}
_IMG_CACHE: dict[tuple, Image.Image] = {}


def _resolve_pingfang() -> tuple[str, bool]:
    """Lazily locate native macOS PingFang SC; return (path, is_pingfang_ttc)."""
    global _FONT_PF_INFO
    if _FONT_PF_INFO is not None:
        return _FONT_PF_INFO

    primary = [
        "/System/Library/AssetsV2/com_apple_MobileAsset_Font8/86ba2c91f017a3749571a82f2c6d890ac7ffb2fb.asset/AssetData/PingFang.ttc",
        "/System/Library/Fonts/PingFang.ttc",
    ]
    for p in primary:
        if os.path.exists(p):
            _FONT_PF_INFO = (p, True)
            return _FONT_PF_INFO

    found = glob.glob("/System/Library/AssetsV2/**/PingFang.ttc", recursive=True)
    if found:
        _FONT_PF_INFO = (found[0], True)
        return _FONT_PF_INFO

    for fallback in [
        "/System/Library/Fonts/STHeiti Medium.ttc",
        "/System/Library/Fonts/Hiragino Sans GB.ttc",
        "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
    ]:
        if os.path.exists(fallback):
            _FONT_PF_INFO = (fallback, False)
            return _FONT_PF_INFO

    raise FileNotFoundError("No usable Chinese TrueType/TTC font found on this machine.")


def _load_cjk_font(weight: str, size: int, pf_index: int) -> ImageFont.FreeTypeFont:
    key = (weight, size)
    if key not in _FONT_CACHE:
        path, is_pf = _resolve_pingfang()
        idx = pf_index if is_pf else 0
        try:
            _FONT_CACHE[key] = ImageFont.truetype(path, size, index=idx)
        except OSError:
            _FONT_CACHE[key] = ImageFont.truetype(path, size, index=0)
    return _FONT_CACHE[key]


# --- Apple Silicon GPU / Media Engine Auto-Detection (MPS + VideoToolbox) ---
HAS_MPS = False
_TORCH = None
try:
    import torch as _t
    if _t.backends.mps.is_available():
        HAS_MPS = True
        _TORCH = _t
except Exception:
    pass


def probe_videotoolbox() -> bool:
    """Return True if Apple Silicon h264_videotoolbox hardware encoder is accessible."""
    try:
        r = subprocess.run(
            [
                FFMPEG, "-y", "-v", "error",
                "-f", "lavfi", "-i", "color=c=black:s=128x128:d=0.05",
                "-c:v", "h264_videotoolbox", "-q:v", "78", "-f", "null", "-",
            ],
            capture_output=True,
            timeout=5,
        )
        return r.returncode == 0
    except Exception:
        return False


HAS_VT = probe_videotoolbox()


def f_bold(size: int) -> ImageFont.FreeTypeFont:
    return _load_cjk_font("bold", size, pf_index=11)  # PingFang SC Semibold


def f_med(size: int) -> ImageFont.FreeTypeFont:
    return _load_cjk_font("med", size, pf_index=7)    # PingFang SC Medium


def f_reg(size: int) -> ImageFont.FreeTypeFont:
    return _load_cjk_font("reg", size, pf_index=3)    # PingFang SC Regular


def f_mono(size: int) -> ImageFont.FreeTypeFont:
    key = ("mono", size)
    if key not in _FONT_CACHE:
        if os.path.exists(FONT_MONO):
            _FONT_CACHE[key] = ImageFont.truetype(FONT_MONO, size, index=0)
        else:
            _FONT_CACHE[key] = f_reg(size)
    return _FONT_CACHE[key]


def load_rgba_trimmed(path: str, target_w: int | None = None, target_h: int | None = None) -> Image.Image:
    """Load PNG with transparent margin trimmed and lossless Lanczos scaling."""
    key = ("trim", path, target_w, target_h)
    if key not in _IMG_CACHE:
        im = Image.open(path).convert("RGBA")
        bbox = im.getbbox()
        if bbox:
            im = im.crop(bbox)
        if target_w and not target_h:
            target_h = int(round(im.height * target_w / im.width))
        elif target_h and not target_w:
            target_w = int(round(im.width * target_h / im.height))
        if target_w and target_h:
            im = im.resize((target_w, target_h), Image.Resampling.LANCZOS)
        _IMG_CACHE[key] = im
    return _IMG_CACHE[key]


def load_rgba(path: str, size: tuple[int, int] | None = None) -> Image.Image:
    key = ("raw", path, size)
    if key not in _IMG_CACHE:
        im = Image.open(path).convert("RGBA")
        if size is not None:
            im = im.resize(size, Image.Resampling.LANCZOS)
        _IMG_CACHE[key] = im
    return _IMG_CACHE[key]


# --- Easing Functions ---
def ease_out_cubic(x: float) -> float:
    x = max(0.0, min(1.0, x))
    return 1.0 - (1.0 - x) ** 3


def ease_out_quint(x: float) -> float:
    x = max(0.0, min(1.0, x))
    return 1.0 - (1.0 - x) ** 5


def ease_in_out_cubic(x: float) -> float:
    x = max(0.0, min(1.0, x))
    return 4 * x * x * x if x < 0.5 else 1 - ((-2 * x + 2) ** 3) / 2


def lerp(a: float, b: float, t: float) -> float:
    return a + (b - a) * max(0.0, min(1.0, t))


# --- Anti-Jitter Subpixel Zoom & Temporal Frame Retiming ---
def subpixel_zoom(img: Image.Image, scale: float, cx: float = W / 2.0, cy: float = H / 2.0) -> Image.Image:
    """Floating-point affine zoom — completely eliminates integer-crop jitter."""
    inv = 1.0 / scale
    tx = cx * (1.0 - inv)
    ty = cy * (1.0 - inv)
    return img.transform(
        (W, H),
        Image.Transform.AFFINE,
        (inv, 0.0, tx, 0.0, inv, ty),
        resample=Image.Resampling.BICUBIC,
    )


def _extract_first_frame(mp4_path: str) -> Image.Image:
    """Decode only Frame 0 of an MP4 without loading the entire video into memory."""
    cmd = [
        FFMPEG, "-v", "error",
        "-i", mp4_path,
        "-vf", f"scale={W}:{H}:flags=lanczos",
        "-frames:v", "1",
        "-f", "rawvideo", "-pix_fmt", "rgb24", "-",
    ]
    raw = subprocess.check_output(cmd)
    frame_size = W * H * 3
    if len(raw) < frame_size:
        raise RuntimeError(f"Failed to decode first frame from {mp4_path} (got {len(raw)} bytes)")
    arr = np.frombuffer(raw[:frame_size], dtype=np.uint8).reshape((H, W, 3))
    return Image.fromarray(arr, mode="RGB")


def smooth_retime_frames(
    mp4_path: str,
    target_frames: int,
    start_frac: float = 0.0,
    end_frac: float = 1.0,
) -> list[Image.Image]:
    """
    Retime a short video clip smoothly to exact target_frames via floating-point temporal blending.
    Automatically uses Apple Silicon PyTorch MPS GPU when available; falls back cleanly to NumPy.
    """
    if target_frames <= 0:
        raise ValueError(f"target_frames must be positive, got {target_frames}")
    start_frac = max(0.0, min(1.0, start_frac))
    end_frac = max(0.0, min(1.0, end_frac))

    cmd = [
        FFMPEG, "-v", "error",
        "-i", mp4_path,
        "-vf", f"scale={W}:{H}:flags=lanczos",
        "-f", "rawvideo", "-pix_fmt", "rgb24", "-",
    ]
    raw = subprocess.check_output(cmd)
    frame_size = W * H * 3
    n_src = len(raw) // frame_size
    if n_src == 0:
        raise RuntimeError(f"Decoded 0 video frames from {mp4_path}")

    src = np.frombuffer(raw[:n_src * frame_size], dtype=np.uint8).reshape((n_src, H, W, 3))
    i_start = start_frac * (n_src - 1)
    i_end = end_frac * (n_src - 1)

    out: list[Image.Image] = []
    if HAS_MPS and _TORCH is not None:
        src_t = _TORCH.from_numpy(src.copy()).to("mps", dtype=_TORCH.float16)
        for k in range(target_frames):
            pos = i_start + (i_end - i_start) * (k / max(1, target_frames - 1))
            lo = int(math.floor(pos))
            hi = min(n_src - 1, lo + 1)
            frac = pos - lo
            if frac < 1e-4 or lo == hi:
                arr = src[lo]
            else:
                blended = src_t[lo] * (1.0 - frac) + src_t[hi] * frac
                arr = blended.clamp(0, 255).to(_TORCH.uint8).cpu().numpy()
            out.append(Image.fromarray(arr, mode="RGB"))
        return out

    for k in range(target_frames):
        pos = i_start + (i_end - i_start) * (k / max(1, target_frames - 1))
        lo = int(math.floor(pos))
        hi = min(n_src - 1, lo + 1)
        frac = pos - lo
        if frac < 1e-4 or lo == hi:
            arr = src[lo]
        else:
            arr = ((1.0 - frac) * src[lo].astype(np.float32) + frac * src[hi].astype(np.float32)).astype(np.uint8)
        out.append(Image.fromarray(arr, mode="RGB"))
    return out


def start_encoder(out_path: str, crf: int = 14, vt_q: int = 78) -> subprocess.Popen:
    """
    Start BT.709 1080p@30fps H.264 rawvideo encoder.
    Uses Apple Silicon h264_videotoolbox when available; falls back losslessly to libx264.
    Redirects stderr to a TemporaryFile to prevent OS pipe-buffer deadlock on long renders.
    """
    if HAS_VT:
        vcodec_args = ["-c:v", "h264_videotoolbox", "-q:v", str(vt_q), "-profile:v", "high", "-allow_sw", "0"]
    else:
        vcodec_args = ["-c:v", "libx264", "-preset", "medium", "-crf", str(crf)]
    cmd = [
        FFMPEG, "-y", "-v", "error",
        "-f", "rawvideo", "-vcodec", "rawvideo", "-pix_fmt", "rgb24",
        "-s", f"{W}x{H}", "-r", str(FPS), "-i", "-",
        *vcodec_args,
        "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709",
        "-pix_fmt", "yuv420p", "-movflags", "+faststart",
        out_path,
    ]
    err_file = tempfile.TemporaryFile()
    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stderr=err_file)
    proc._err_file = err_file  # type: ignore[attr-defined]
    return proc


def finish_encoder(proc: subprocess.Popen, label: str = "ffmpeg encoder") -> None:
    """Close encoder stdin, wait for completion, and raise RuntimeError with stderr on failure."""
    if proc.stdin and not proc.stdin.closed:
        proc.stdin.close()
    rc = proc.wait()
    err_msg = ""
    err_file = getattr(proc, "_err_file", None)
    if err_file is not None:
        try:
            err_file.seek(0)
            err_msg = err_file.read().decode("utf-8", errors="replace").strip()
        finally:
            err_file.close()
    elif proc.stderr:
        err_msg = proc.stderr.read().decode("utf-8", errors="replace").strip()
    if rc != 0:
        raise RuntimeError(f"{label} failed with exit code {rc}: {err_msg}")


def render_cover_leadin(
    cover_png: str,
    first_scene_mp4: str,
    out_mp4: str,
    hold_frames: int = 7,
    dissolve_frames: int = 5,
) -> None:
    """
    Render E00 cover lead-in (default 0.40s = 12 frames @ 30fps) so WeChat / WeCom
    always displays the official cover on Frame 0 and dissolves smoothly into Scene 1.
    """
    cover = Image.open(cover_png).convert("RGBA").resize((W, H), Image.Resampling.LANCZOS)
    first_frame = _extract_first_frame(first_scene_mp4).convert("RGBA")
    proc = start_encoder(out_mp4)
    total = hold_frames + dissolve_frames
    try:
        for i in range(total):
            if i < hold_frames:
                frame = cover
            else:
                bt = ease_in_out_cubic((i - hold_frames + 1) / float(dissolve_frames + 1))
                frame = Image.blend(cover, first_frame, bt)
            assert proc.stdin is not None
            proc.stdin.write(frame.convert("RGB").tobytes())
    finally:
        finish_encoder(proc, label=f"render_cover_leadin({os.path.basename(out_mp4)})")
