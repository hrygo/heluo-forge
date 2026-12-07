"""Apple-Keynote / VisionOS-grade UI drawing primitives (frosted glass, exact bbox centering, vector icons)."""
import numpy as np
from PIL import Image, ImageDraw, ImageFilter
from .engine import W, H


def _composite_clipped(dst: Image.Image, src: Image.Image, x: int, y: int) -> None:
    """Safe alpha_composite supporting negative coordinates and partial off-screen sprites."""
    dst_w, dst_h = dst.size
    src_w, src_h = src.size
    sx0 = max(0, -x)
    sy0 = max(0, -y)
    dx0 = max(0, x)
    dy0 = max(0, y)
    w = min(src_w - sx0, dst_w - dx0)
    h = min(src_h - sy0, dst_h - dy0)
    if w <= 0 or h <= 0:
        return
    dst.alpha_composite(src, dest=(dx0, dy0), source=(sx0, sy0, sx0 + w, sy0 + h))


def draw_centered_text(d: ImageDraw.ImageDraw, cx: float, cy: float, text: str, font_obj, fill) -> None:
    """Exact geometric centering using rendered glyph bounding box."""
    bbox = d.textbbox((0, 0), text, font=font_obj)
    tx = cx - (bbox[0] + bbox[2]) / 2.0
    ty = cy - (bbox[1] + bbox[3]) / 2.0
    d.text((tx, ty), text, font=font_obj, fill=fill)


def draw_centered_v_text(d: ImageDraw.ImageDraw, x: float, cy: float, text: str, font_obj, fill) -> None:
    """Left-aligned X with exact vertical bbox centering at cy."""
    bbox = d.textbbox((0, 0), text, font=font_obj)
    ty = cy - (bbox[1] + bbox[3]) / 2.0
    d.text((x - bbox[0], ty), text, font=font_obj, fill=fill)


def draw_frosted_card(
    img: Image.Image,
    box: tuple[int, int, int, int],
    radius: int = 24,
    tint_rgba: tuple[int, int, int, int] = (255, 255, 255, 195),
    border_rgba: tuple[int, int, int, int] = (255, 255, 255, 180),
    border_w: int = 2,
    blur_r: int = 18,
    shadow_alpha: int = 38,
    alpha_scale: float = 1.0,
) -> Image.Image:
    """
    True macOS / VisionOS frosted-glass card:
    Blurs real underlying pixels, applies rounded mask, composites tint & luminous rim via alpha_composite.
    Safely clips negative/off-screen coordinates.
    """
    if alpha_scale <= 0.01:
        return img
    img_w, img_h = img.size
    x0, y0, x1, y1 = [int(round(v)) for v in box]
    cw, ch = x1 - x0, y1 - y0
    if cw <= 4 or ch <= 4:
        return img

    crop_x0, crop_y0 = max(0, x0), max(0, y0)
    crop_x1, crop_y1 = min(img_w, x1), min(img_h, y1)
    if crop_x1 <= crop_x0 or crop_y1 <= crop_y0:
        return img

    pad = 32
    sh = Image.new("RGBA", (cw + pad * 2, ch + pad * 2), (0, 0, 0, 0))
    sd = ImageDraw.Draw(sh)
    sd.rounded_rectangle(
        (pad, pad + 8, pad + cw, pad + ch + 8),
        radius=radius,
        fill=(10, 18, 36, int(shadow_alpha * alpha_scale)),
    )
    sh = sh.filter(ImageFilter.GaussianBlur(18))
    _composite_clipped(img, sh, x0 - pad, y0 - pad)

    roi = img.crop((crop_x0, crop_y0, crop_x1, crop_y1)).convert("RGBA")
    blurred = roi.filter(ImageFilter.GaussianBlur(blur_r))

    tint_layer = Image.new(
        "RGBA",
        blurred.size,
        (tint_rgba[0], tint_rgba[1], tint_rgba[2], int(tint_rgba[3] * alpha_scale)),
    )
    glass = Image.alpha_composite(blurred, tint_layer)

    mask = Image.new("L", blurred.size, 0)
    md = ImageDraw.Draw(mask)
    md.rounded_rectangle((0, 0, blurred.width - 1, blurred.height - 1), radius=radius, fill=int(255 * alpha_scale))

    rim = Image.new("RGBA", blurred.size, (0, 0, 0, 0))
    rd = ImageDraw.Draw(rim)
    rd.rounded_rectangle(
        (0, 0, blurred.width - 1, blurred.height - 1),
        radius=radius,
        outline=(border_rgba[0], border_rgba[1], border_rgba[2], int(border_rgba[3] * alpha_scale)),
        width=border_w,
    )
    glass.putalpha(mask)
    glass = Image.alpha_composite(glass, rim)
    _composite_clipped(img, glass, crop_x0, crop_y0)
    return img


def draw_gradient_pill(
    img: Image.Image,
    box: tuple[int, int, int, int],
    c_left: tuple[int, int, int] = (29, 78, 216),
    c_right: tuple[int, int, int] = (14, 165, 233),
    alpha_scale: float = 1.0,
    shadow_alpha: int = 58,
) -> Image.Image:
    """Horizontal gradient CTA pill with soft blue ambient glow shadow & 1px top specular rim."""
    if alpha_scale <= 0.01:
        return img
    x0, y0, x1, y1 = [int(round(v)) for v in box]
    pw, ph = x1 - x0, y1 - y0
    if pw <= 4 or ph <= 4:
        return img
    rad = ph // 2

    pad = 28
    sh = Image.new("RGBA", (pw + pad * 2, ph + pad * 2), (0, 0, 0, 0))
    sd = ImageDraw.Draw(sh)
    sd.rounded_rectangle(
        (pad, pad + 8, pad + pw, pad + ph + 8),
        radius=rad,
        fill=(37, 99, 235, int(shadow_alpha * alpha_scale)),
    )
    sh = sh.filter(ImageFilter.GaussianBlur(16))
    _composite_clipped(img, sh, x0 - pad, y0 - pad)

    t = np.linspace(0.0, 1.0, pw, dtype=np.float32)[None, :, None]
    cl = np.array(c_left, dtype=np.float32)[None, None, :]
    cr = np.array(c_right, dtype=np.float32)[None, None, :]
    rgb = np.broadcast_to((cl * (1.0 - t) + cr * t).astype(np.uint8), (ph, pw, 3)).copy()
    grad = Image.fromarray(rgb, mode="RGB").convert("RGBA")

    mask = Image.new("L", (pw, ph), 0)
    md = ImageDraw.Draw(mask)
    md.rounded_rectangle((0, 0, pw - 1, ph - 1), radius=rad, fill=int(255 * alpha_scale))
    grad.putalpha(mask)

    rim = Image.new("RGBA", (pw, ph), (0, 0, 0, 0))
    rd = ImageDraw.Draw(rim)
    rd.rounded_rectangle(
        (1, 1, pw - 2, ph - 2),
        radius=max(1, rad - 1),
        outline=(255, 255, 255, int(72 * alpha_scale)),
        width=1,
    )
    grad = Image.alpha_composite(grad, rim)
    _composite_clipped(img, grad, x0, y0)
    return img


# --- Crisp Vector Icons (Zero Unicode Tofu) ---
def draw_check(d: ImageDraw.ImageDraw, cx: float, cy: float, r: float, color, width: int = 3) -> None:
    pts = [(cx - r * 0.55, cy + r * 0.02), (cx - r * 0.12, cy + r * 0.45), (cx + r * 0.60, cy - r * 0.42)]
    d.line(pts, fill=color, width=width, joint="curve")


def draw_warn_tri(d: ImageDraw.ImageDraw, cx: float, cy: float, r: float, color) -> None:
    pts = [(cx, cy - r), (cx + r * 0.95, cy + r * 0.75), (cx - r * 0.95, cy + r * 0.75)]
    d.polygon(pts, outline=color, width=3)
    d.line([(cx, cy - r * 0.35), (cx, cy + r * 0.18)], fill=color, width=3)
    d.ellipse((cx - 2, cy + r * 0.36, cx + 2, cy + r * 0.52), fill=color)


def draw_chevron_right(d: ImageDraw.ImageDraw, cx: float, cy: float, r: float, color, width: int = 2) -> None:
    d.line([(cx - r * 0.3, cy - r * 0.55), (cx + r * 0.35, cy), (cx - r * 0.3, cy + r * 0.55)], fill=color, width=width)


def draw_chevron_down(d: ImageDraw.ImageDraw, cx: float, cy: float, r: float, color, width: int = 2) -> None:
    d.line([(cx - r * 0.5, cy - r * 0.25), (cx, cy + r * 0.35), (cx + r * 0.5, cy - r * 0.25)], fill=color, width=width)


def draw_cursor(d: ImageDraw.ImageDraw, x: float, y: float, click_p: float = 0.0) -> None:
    if click_p > 0.01:
        r = 10 + 24 * click_p
        al = int(200 * (1.0 - click_p))
        d.ellipse((x - r, y - r, x + r, y + r), outline=(37, 99, 235, al), width=3)
    pts = [
        (x, y),
        (x, y + 27),
        (x + 7.5, y + 20.5),
        (x + 12.5, y + 32),
        (x + 16.5, y + 30),
        (x + 11.5, y + 18.5),
        (x + 20, y + 18.5),
    ]
    d.polygon(pts, fill=(15, 23, 42, 255), outline=(255, 255, 255, 255))


def make_porcelain_bg() -> Image.Image:
    """Signature XiaoYuan porcelain-white studio canvas with subtle blue/cyan/amber ambient glow."""
    img = Image.new("RGBA", (W, H), (242, 246, 252, 255))
    glow = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    gd.ellipse((100, -280, 1280, 740), fill=(37, 99, 235, 24))
    gd.ellipse((1040, 320, 2140, 1280), fill=(14, 165, 233, 20))
    gd.ellipse((680, 120, 1460, 740), fill=(245, 158, 11, 12))
    glow = glow.filter(ImageFilter.GaussianBlur(120))
    return Image.alpha_composite(img, glow)


def make_soft_shadow_box(w: int, h: int, radius: int, shadow_alpha: int = 38, blur: int = 24, pad: int = 44):
    sh = Image.new("RGBA", (w + pad * 2, h + pad * 2), (0, 0, 0, 0))
    sd = ImageDraw.Draw(sh)
    sd.rounded_rectangle((pad, pad + 8, pad + w, pad + h + 8), radius=radius, fill=(15, 23, 42, shadow_alpha))
    return sh.filter(ImageFilter.GaussianBlur(blur)), pad
