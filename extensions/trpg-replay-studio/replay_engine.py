#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Omni-Neko AVG / TRPG Replay Video Engine
Cinematic 3-column non-overlapping stage grid, black-background portrait cutout,
adaptive dice/status card, procedural wooden-table dice SFX, ambient BGM synthesis,
and dual TTS (optional Fish Audio + free edge-tts fallback).
"""

import asyncio
import json
import os
import subprocess
import sys
import tempfile
import urllib.error
import urllib.request
import wave

import edge_tts
import numpy as np
from PIL import Image, ImageDraw, ImageEnhance, ImageFilter, ImageFont

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
PROJECT_ROOT = os.path.abspath(os.path.join(SCRIPT_DIR, ".."))


def load_runtime_config():
    cfg_path = os.environ.get("OMNI_NEKO_CONFIG") or os.path.join(PROJECT_ROOT, "config.json")
    if not os.path.exists(cfg_path):
        cfg_path = os.path.join(PROJECT_ROOT, "config.example.json")
    try:
        if os.path.exists(cfg_path):
            with open(cfg_path, "r", encoding="utf-8") as f:
                return json.load(f)
    except Exception:
        pass
    return {}


RUNTIME_CFG = load_runtime_config()
SHARED_DIR = os.path.abspath(
    os.environ.get("OMNI_NEKO_SHARED_DIR")
    or (
        RUNTIME_CFG.get("sharedDir")
        if os.path.isabs(str(RUNTIME_CFG.get("sharedDir") or ""))
        else os.path.join(PROJECT_ROOT, str(RUNTIME_CFG.get("sharedDir") or "./shared"))
    )
)
REPLAY_DIR = os.path.abspath(os.environ.get("OMNI_NEKO_REPLAY_DIR") or os.path.join(SHARED_DIR, "replay"))
OUTPUT_DIR = os.path.join(REPLAY_DIR, "output")
WORK_DIR = os.path.join(REPLAY_DIR, "work")
DEFAULT_BG_ASSET = os.path.join(REPLAY_DIR, "assets", "bg_default.png")
ALLOWED_INPUT_ROOTS = [SHARED_DIR]

FONT_BOLD_CANDIDATES = [
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc",
    "/usr/share/fonts/opentype/noto/NotoSerifCJK-Bold.ttc",
    "/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc",
    "C:/Windows/Fonts/msyhbd.ttc",
    "/System/Library/Fonts/PingFang.ttc",
]
FONT_SERIF_CANDIDATES = [
    "/usr/share/fonts/opentype/noto/NotoSerifCJK-Bold.ttc",
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc",
    "/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc",
    "C:/Windows/Fonts/msyhbd.ttc",
    "/System/Library/Fonts/PingFang.ttc",
]
FONT_REG_CANDIDATES = [
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc",
    "/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc",
    "C:/Windows/Fonts/msyh.ttc",
    "/System/Library/Fonts/PingFang.ttc",
]

DEFAULT_VOICES = {
    "narrator": ("zh-CN-YunyangNeural", "-2%", "-3Hz"),
    "kp":       ("zh-TW-YunJheNeural",  "-2%", "-3Hz"),
    "male":     ("zh-CN-YunjianNeural", "-3%", "-4Hz"),
    "female":   ("zh-CN-XiaoyiNeural",  "-2%", "-2Hz"),
    "cute":     ("zh-CN-XiaoxiaoNeural", "+6%", "+4Hz"),
}


def pick_font(candidates, size):
    for p in candidates:
        if os.path.exists(p):
            try:
                return ImageFont.truetype(p, size)
            except Exception:
                continue
    return ImageFont.load_default()


def is_allowed_path(p):
    if not p:
        return False
    rp = os.path.realpath(str(p))
    for root in ALLOWED_INPUT_ROOTS:
        rroot = os.path.realpath(root)
        if rp == rroot or rp.startswith(rroot + os.sep):
            return os.path.exists(rp)
    return False


def parse_hex_color(hex_str, default=(216, 178, 102)):
    if not hex_str:
        return default
    s = str(hex_str).strip().lstrip("#")
    if len(s) == 6:
        try:
            return (int(s[0:2], 16), int(s[2:4], 16), int(s[4:6], 16))
        except Exception:
            return default
    return default


def make_default_bg(W, H, accent=(216, 178, 102)):
    y = np.linspace(0.0, 1.0, H, dtype=np.float32)[:, None]
    x = np.linspace(0.0, 1.0, W, dtype=np.float32)[None, :]
    cx, cy = 0.5, 0.34
    dist = np.sqrt(((x - cx) * (W / H)) ** 2 + (y - cy) ** 2)
    glow = np.clip(1.0 - dist * 0.9, 0.0, 1.0) ** 2.2
    r = np.clip(11 + 26 * glow + 7 * (1.0 - y), 0, 255).astype(np.uint8)
    g = np.clip(12 + 20 * glow + 5 * (1.0 - y), 0, 255).astype(np.uint8)
    b = np.clip(22 + 34 * glow + 12 * (1.0 - y), 0, 255).astype(np.uint8)
    return Image.fromarray(np.stack([r, g, b], axis=-1), mode="RGB").convert("RGBA")


def load_bg(bg_path, W, H, accent=(216, 178, 102)):
    chosen = bg_path if (bg_path and is_allowed_path(bg_path)) else (DEFAULT_BG_ASSET if os.path.exists(DEFAULT_BG_ASSET) else None)
    if chosen:
        try:
            im = Image.open(chosen).convert("RGB")
            iw, ih = im.size
            scale = max(W / iw, H / ih)
            nw, nh = int(iw * scale + 0.5), int(ih * scale + 0.5)
            im = im.resize((nw, nh), Image.LANCZOS)
            left = (nw - W) // 2
            top = (nh - H) // 2
            im = im.crop((left, top, left + W, top + H))
            im = ImageEnhance.Brightness(im).enhance(0.66)
            im = ImageEnhance.Contrast(im).enhance(1.06)
            im = im.filter(ImageFilter.GaussianBlur(radius=1.4))
            rgba = im.convert("RGBA")
            yy = np.linspace(0.0, 1.0, H, dtype=np.float32)[:, None]
            xx = np.linspace(-1.0, 1.0, W, dtype=np.float32)[None, :]
            rad = np.clip(np.sqrt((xx * 0.78) ** 2 + ((yy - 0.42) * 1.15) ** 2) - 0.35, 0.0, 1.0)
            top_bar = np.clip(1.0 - yy / 0.12, 0.0, 1.0) * 0.45
            bot_scrim = np.clip((yy - 0.58) / 0.42, 0.0, 1.0) ** 1.25 * 0.72
            alpha = np.clip(rad * 0.48 + top_bar + bot_scrim, 0.0, 0.85)
            scrim = np.zeros((H, W, 4), dtype=np.uint8)
            scrim[:, :, 0] = 7
            scrim[:, :, 1] = 8
            scrim[:, :, 2] = 14
            scrim[:, :, 3] = (alpha * 255).astype(np.uint8)
            return Image.alpha_composite(rgba, Image.fromarray(scrim, mode="RGBA"))
        except Exception:
            pass
    return make_default_bg(W, H, accent=accent)


def detect_black_bg(im_rgb):
    arr = np.asarray(im_rgb, dtype=np.float32)
    h, w, _ = arr.shape
    patch = max(4, min(16, h // 20, w // 20))
    corners = [arr[:patch, :patch], arr[:patch, -patch:], arr[-patch:, :patch], arr[-patch:, -patch:]]
    return sum(1 for c in corners if c.mean() < 16.0 and c.std() < 12.0) >= 2


def cutout_black_background(im_rgba):
    arr = np.asarray(im_rgba, dtype=np.uint8).copy()
    h, w, _ = arr.shape
    lum = arr[:, :, :3].max(axis=2)

    visited = np.zeros((h, w), dtype=bool)
    mask = np.zeros((h, w), dtype=bool)
    stack = []
    for x in range(w):
        if lum[0, x] < 22:
            stack.append((0, x))
        if lum[h - 1, x] < 22:
            stack.append((h - 1, x))
    for y in range(h):
        if lum[y, 0] < 22:
            stack.append((y, 0))
        if lum[y, w - 1] < 22:
            stack.append((y, w - 1))

    while stack:
        cy, cx = stack.pop()
        if visited[cy, cx]:
            continue
        visited[cy, cx] = True
        if lum[cy, cx] < 24:
            mask[cy, cx] = True
            if cy > 0 and not visited[cy - 1, cx]: stack.append((cy - 1, cx))
            if cy + 1 < h and not visited[cy + 1, cx]: stack.append((cy + 1, cx))
            if cx > 0 and not visited[cy, cx - 1]: stack.append((cy, cx - 1))
            if cx + 1 < w and not visited[cy, cx + 1]: stack.append((cy, cx + 1))

    pure_black = (lum <= 6) & (~mask)
    vis2 = np.zeros((h, w), dtype=bool)
    ys, xs = np.where(pure_black)
    for sy, sx in zip(ys[::4], xs[::4]):
        if vis2[sy, sx]:
            continue
        comp = []
        st = [(int(sy), int(sx))]
        while st:
            cy, cx = st.pop()
            if vis2[cy, cx]:
                continue
            vis2[cy, cx] = True
            if pure_black[cy, cx]:
                comp.append((cy, cx))
                if cy > 0 and not vis2[cy - 1, cx]: st.append((cy - 1, cx))
                if cy + 1 < h and not vis2[cy + 1, cx]: st.append((cy + 1, cx))
                if cx > 0 and not vis2[cy, cx - 1]: st.append((cy, cx - 1))
                if cx + 1 < w and not vis2[cy, cx + 1]: st.append((cy, cx + 1))
        if len(comp) >= 120:
            for cy, cx in comp:
                mask[cy, cx] = True

    alpha = np.where(mask, 0, 255).astype(np.uint8)
    alpha_img = Image.fromarray(alpha, mode="L").filter(ImageFilter.GaussianBlur(radius=1.1))
    arr[:, :, 3] = np.minimum(arr[:, :, 3], np.asarray(alpha_img))
    return Image.fromarray(arr, mode="RGBA")


def dim_rgba(im, factor):
    r, g, b, a = im.split()
    rgb = ImageEnhance.Brightness(Image.merge("RGB", (r, g, b))).enhance(factor)
    rr, gg, bb = rgb.split()
    return Image.merge("RGBA", (rr, gg, bb, a))


def fade_bottom_edge(im_rgba, fade_px=38):
    arr = np.asarray(im_rgba, dtype=np.uint8).copy()
    h = arr.shape[0]
    f = min(fade_px, h // 4)
    if f > 0:
        ramp = np.linspace(1.0, 0.0, f, dtype=np.float32)[:, None]
        arr[h - f:, :, 3] = (arr[h - f:, :, 3].astype(np.float32) * ramp).astype(np.uint8)
    return Image.fromarray(arr, mode="RGBA")


def prepare_portrait(path, max_w, max_h, mode="auto", accent=(216, 178, 102), active=True, bottom_fade=True):
    if not path or not is_allowed_path(path):
        return None
    im = Image.open(path).convert("RGBA")
    actual_mode = mode
    if actual_mode == "auto":
        a_min = np.asarray(im)[:, :, 3].min()
        if a_min < 235:
            actual_mode = "raw"
        elif detect_black_bg(im.convert("RGB")):
            actual_mode = "cutout_black"
        else:
            actual_mode = "framed"

    if actual_mode in ("cutout_black", "raw"):
        if actual_mode == "cutout_black":
            im = cutout_black_background(im)
        bbox = im.getbbox()
        if bbox:
            im = im.crop(bbox)
        scale = min(max_w / max(1, im.width), max_h / max(1, im.height))
        nw, nh = max(1, int(im.width * scale)), max(1, int(im.height * scale))
        im = im.resize((nw, nh), Image.LANCZOS)
        if not active:
            im = dim_rgba(im, 0.56)
        if bottom_fade:
            im = fade_bottom_edge(im, 32)
        return im

    pad = 14
    avail_w = max(80, max_w - pad * 2)
    avail_h = max(100, max_h - pad * 2)
    card_h = avail_h
    card_w = min(avail_w, int(card_h * 0.74))
    card_h = min(avail_h, int(card_w / 0.74))

    iw, ih = im.size
    scale = max(card_w / iw, card_h / ih)
    nw, nh = int(iw * scale + 0.5), int(ih * scale + 0.5)
    resized = im.resize((nw, nh), Image.LANCZOS)
    left = (nw - card_w) // 2
    top = max(0, int((nh - card_h) * 0.14))
    cropped = resized.crop((left, top, left + card_w, top + card_h))
    if not active:
        cropped = dim_rgba(cropped, 0.54)

    canvas = Image.new("RGBA", (card_w + pad * 2, card_h + pad * 2), (0, 0, 0, 0))
    glow = Image.new("RGBA", canvas.size, (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    gd.rounded_rectangle(
        [pad - 3, pad - 3, pad + card_w + 3, pad + card_h + 3],
        radius=16,
        fill=(*accent, 110 if active else 30),
    )
    glow = glow.filter(ImageFilter.GaussianBlur(radius=9 if active else 5))
    canvas = Image.alpha_composite(canvas, glow)

    mask = Image.new("L", (card_w, card_h), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, card_w - 1, card_h - 1], radius=14, fill=255)
    canvas.paste(cropped, (pad, pad), mask)

    cd = ImageDraw.Draw(canvas)
    cd.rounded_rectangle(
        [pad, pad, pad + card_w - 1, pad + card_h - 1],
        radius=14,
        outline=(*accent, 225 if active else 80),
        width=3 if active else 2,
    )
    return canvas


def wrap_text(draw, text, font, max_width, max_lines=4):
    lines = []
    for raw_para in str(text or "").split("\n"):
        para = raw_para.strip()
        if not para:
            continue
        cur = ""
        for ch in para:
            test = cur + ch
            bbox = draw.textbbox((0, 0), test, font=font)
            if bbox[2] - bbox[0] <= max_width:
                cur = test
            else:
                if cur:
                    lines.append(cur)
                cur = ch
                if len(lines) >= max_lines:
                    break
        if cur and len(lines) < max_lines:
            lines.append(cur)
        if len(lines) >= max_lines:
            break
    return lines[:max_lines]


def fit_text_block(draw, text, candidates, max_w, max_lines, start_size, min_size=16):
    s = str(text or "").strip()
    if not s:
        return pick_font(candidates, start_size), []
    for sz in range(start_size, min_size - 1, -2):
        font = pick_font(candidates, sz)
        all_lines = wrap_text(draw, s, font, max_w, max_lines=max_lines + 2)
        if len(all_lines) <= max_lines:
            return font, all_lines
    font = pick_font(candidates, min_size)
    lines = wrap_text(draw, s, font, max_w, max_lines=max_lines)
    if lines and len(lines[-1]) > 2:
        lines[-1] = lines[-1][:-1] + "…"
    return font, lines


def draw_text_shadow(draw, pos, text, font, fill=(246, 243, 236, 255), shadow=(0, 0, 0, 200), offset=2):
    x, y = pos
    draw.text((x + offset, y + offset), text, font=font, fill=shadow)
    draw.text((x, y), text, font=font, fill=fill)


def draw_top_bar(d, W, location_str, accent):
    ar, ag, ab = accent
    raw = str(location_str or "").strip()
    if not raw:
        return
    parts = [p.strip() for p in raw.split("|", 1)]
    left_txt = parts[0]
    right_txt = parts[1] if len(parts) > 1 else ""

    f_bar = pick_font(FONT_BOLD_CANDIDATES, 19)
    d.rectangle([0, 0, W, 50], fill=(8, 9, 16, 155))
    d.line([(0, 50), (W, 50)], fill=(ar, ag, ab, 95), width=1)
    d.rounded_rectangle([18, 13, 24, 37], radius=3, fill=(ar, ag, ab, 240))
    draw_text_shadow(d, (34, 13), left_txt[:42], f_bar, fill=(242, 236, 224, 250), offset=1)

    if right_txt:
        rb = d.textbbox((0, 0), right_txt, font=f_bar)
        rw = rb[2] - rb[0]
        rx = W - rw - 38
        d.rounded_rectangle([rx - 14, 9, W - 18, 41], radius=8, fill=(ar, ag, ab, 32), outline=(ar, ag, ab, 145), width=1)
        draw_text_shadow(d, (rx, 13), right_txt, f_bar, fill=(ar, ag, ab, 255), offset=1)


def render_title_card(W, H, title, subtitle, episode_tag, bg_path, accent):
    img = load_bg(bg_path, W, H, accent=accent)
    overlay = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(overlay)
    ar, ag, ab = accent

    pw, ph = int(W * 0.74), int(H * 0.44)
    px, py = (W - pw) // 2, (H - ph) // 2
    d.rounded_rectangle([px, py, px + pw, py + ph], radius=18, fill=(9, 10, 18, 212), outline=(ar, ag, ab, 195), width=2)
    d.rounded_rectangle([px + 10, py + 10, px + pw - 10, py + ph - 10], radius=12, outline=(ar, ag, ab, 75), width=1)

    f_tag = pick_font(FONT_BOLD_CANDIDATES, 21)
    if episode_tag:
        tb = d.textbbox((0, 0), episode_tag, font=f_tag)
        draw_text_shadow(d, ((W - (tb[2] - tb[0])) // 2, py + 34), episode_tag, f_tag, fill=(ar, ag, ab, 245))

    f_title, title_lines = fit_text_block(d, title, FONT_SERIF_CANDIDATES, pw - 96, max_lines=2, start_size=54, min_size=34)
    y_cur = py + (86 if episode_tag else 72)
    for ln in title_lines:
        lb = d.textbbox((0, 0), ln, font=f_title)
        draw_text_shadow(d, ((W - (lb[2] - lb[0])) // 2, y_cur), ln, f_title, fill=(250, 246, 236, 255), offset=3)
        y_cur += int(f_title.size * 1.28)

    d.line([(W // 2 - 150, y_cur + 8), (W // 2 + 150, y_cur + 8)], fill=(ar, ag, ab, 185), width=2)
    y_cur += 26

    if subtitle:
        f_sub, sub_lines = fit_text_block(d, subtitle, FONT_REG_CANDIDATES, pw - 104, max_lines=2, start_size=25, min_size=18)
        for ln in sub_lines:
            lb = d.textbbox((0, 0), ln, font=f_sub)
            draw_text_shadow(d, ((W - (lb[2] - lb[0])) // 2, y_cur), ln, f_sub, fill=(222, 218, 208, 240))
            y_cur += int(f_sub.size * 1.38)

    return Image.alpha_composite(img, overlay).convert("RGB")


def render_intro_card(W, H, char_info, scene, header_tag, accent):
    c_accent = parse_hex_color(char_info.get("color"), default=accent)
    img = load_bg(scene.get("bg"), W, H, accent=c_accent)
    overlay = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(overlay)
    ar, ag, ab = c_accent

    draw_top_bar(d, W, scene.get("location") or header_tag, c_accent)

    px, py, pw, ph = 84, 86, W - 168, H - 138
    d.rounded_rectangle([px, py, px + pw, py + ph], radius=20, fill=(10, 11, 20, 218), outline=(ar, ag, ab, 195), width=2)
    d.line([(px + 28, py + 2), (px + pw - 28, py + 2)], fill=(ar, ag, ab, 240), width=3)

    left_zone_w = int(pw * 0.36)
    p_img = prepare_portrait(
        char_info.get("avatar"),
        max_w=left_zone_w - 36,
        max_h=ph - 44,
        mode=char_info.get("portraitMode", "auto"),
        accent=c_accent,
        active=True,
        bottom_fade=False,
    )
    p_pos = None
    if p_img is not None:
        ix = px + 24 + (left_zone_w - 24 - p_img.width) // 2
        iy = py + (ph - p_img.height) // 2
        p_pos = (ix, iy)

    rx = px + left_zone_w + 26
    rw = pw - left_zone_w - 58
    f_badge = pick_font(FONT_BOLD_CANDIDATES, 19)
    f_name = pick_font(FONT_SERIF_CANDIDATES, 46)
    f_role = pick_font(FONT_BOLD_CANDIDATES, 23)

    badge = str(scene.get("badge") or char_info.get("badge") or "CHARACTER FILE")[:22]
    bb = d.textbbox((0, 0), badge, font=f_badge)
    bw = bb[2] - bb[0] + 28
    d.rounded_rectangle([rx, py + 38, rx + bw, py + 72], radius=7, fill=(ar, ag, ab, 42), outline=(ar, ag, ab, 205), width=1)
    draw_text_shadow(d, (rx + 14, py + 43), badge, f_badge, fill=(ar, ag, ab, 255), offset=1)

    name = char_info.get("name") or scene.get("speaker") or "未知角色"
    draw_text_shadow(d, (rx, py + 88), name, f_name, fill=(252, 248, 240, 255), offset=3)

    subtitle = scene.get("subtitle") or char_info.get("title") or ""
    y_cur = py + 154
    if subtitle:
        draw_text_shadow(d, (rx, y_cur), subtitle, f_role, fill=(ar, ag, ab, 245))
        y_cur += 40

    d.line([(rx, y_cur), (rx + rw, y_cur)], fill=(ar, ag, ab, 115), width=1)
    y_cur += 20

    tags = scene.get("tags") or char_info.get("tags") or []
    if tags:
        tx = rx
        f_tag = pick_font(FONT_BOLD_CANDIDATES, 18)
        for tg in tags[:7]:
            s_tg = str(tg)
            tb = d.textbbox((0, 0), s_tg, font=f_tag)
            tw = tb[2] - tb[0] + 22
            if tx + tw > rx + rw:
                tx = rx
                y_cur += 38
            d.rounded_rectangle([tx, y_cur, tx + tw, y_cur + 31], radius=6, fill=(24, 26, 40, 225), outline=(ar, ag, ab, 130), width=1)
            d.text((tx + 11, y_cur + 5), s_tg, font=f_tag, fill=(238, 232, 222, 255))
            tx += tw + 10
        y_cur += 46

    bio = scene.get("bio") or scene.get("text") or char_info.get("bio") or ""
    f_body, lines = fit_text_block(d, bio, FONT_REG_CANDIDATES, rw, max_lines=6, start_size=24, min_size=18)
    for ln in lines:
        draw_text_shadow(d, (rx, y_cur), ln, f_body, fill=(234, 230, 222, 245))
        y_cur += int(f_body.size * 1.48)

    out = Image.alpha_composite(img, overlay)
    if p_img is not None and p_pos is not None:
        out.alpha_composite(p_img, p_pos)
    return out.convert("RGB")


def render_dialogue_frame(W, H, scene, chars_map, active_stage, header_tag, dice_header, accent):
    speaker_key = scene.get("speaker") or "旁白"
    sp_info = chars_map.get(speaker_key, {})
    sp_accent = parse_hex_color(sp_info.get("color"), default=accent)
    img = load_bg(scene.get("bg"), W, H, accent=accent)

    box_top = 504
    slot_max_w = 356
    slot_max_h = 436

    vis_keys = scene.get("visible") or list(active_stage)
    ordered = [k for k in vis_keys if k != speaker_key] + ([speaker_key] if speaker_key in vis_keys else [])
    for ck in ordered:
        cinfo = chars_map.get(ck)
        if not cinfo or not cinfo.get("avatar"):
            continue
        is_active = (ck == speaker_key)
        c_col = parse_hex_color(cinfo.get("color"), default=accent)
        scale_bonus = 1.0 if is_active else 0.94
        p_img = prepare_portrait(
            cinfo.get("avatar"),
            max_w=int(slot_max_w * scale_bonus),
            max_h=int(slot_max_h * scale_bonus),
            mode=cinfo.get("portraitMode", "auto"),
            accent=c_col,
            active=is_active,
            bottom_fade=True,
        )
        if p_img is None:
            continue
        side = cinfo.get("side", "left")
        if side == "left":
            slot_x0, slot_x1 = 22, 388
        elif side == "right":
            slot_x0, slot_x1 = 892, 1258
        else:
            slot_x0, slot_x1 = 420, 860
        px = slot_x0 + ((slot_x1 - slot_x0) - p_img.width) // 2
        py = max(58, box_top + 10 - p_img.height)
        img.alpha_composite(p_img, (px, py))

    overlay = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(overlay)
    ar, ag, ab = sp_accent

    draw_top_bar(d, W, scene.get("location") or header_tag, accent)

    dice = scene.get("dice")
    sticker_paste = None
    if isinstance(dice, dict) and (dice.get("expr") or dice.get("result")):
        d_col = parse_hex_color(dice.get("color"), default=(232, 184, 88))
        cx0, cx1 = 408, 872
        cw = cx1 - cx0

        sticker_path = dice.get("sticker")
        card_top = 150
        if sticker_path and is_allowed_path(sticker_path):
            try:
                nim = Image.open(sticker_path).convert("RGBA")
                nbbox = nim.getbbox()
                if nbbox:
                    nim = nim.crop(nbbox)
                n_max = 186
                sc = min(n_max / max(1, nim.width), n_max / max(1, nim.height))
                nim = nim.resize((int(nim.width * sc), int(nim.height * sc)), Image.LANCZOS)
                nx = cx0 + (cw - nim.width) // 2
                ny = 64 + (186 - nim.height) // 2
                d.ellipse([nx + 12, ny + 18, nx + nim.width - 12, ny + nim.height - 8], fill=(*d_col, 38))
                sticker_paste = (nim, (nx, ny))
                card_top = 252
            except Exception:
                card_top = 150

        inner_w = cw - 36
        expr_txt = str(dice.get("expr") or "").strip()
        res_txt = str(dice.get("result") or "").strip()
        label_txt = str(dice.get("label") or "").strip()

        f_tag = pick_font(FONT_BOLD_CANDIDATES, 17)
        f_expr, expr_lines = fit_text_block(d, expr_txt, FONT_BOLD_CANDIDATES, inner_w, max_lines=2, start_size=21, min_size=15)
        f_res, res_lines = fit_text_block(d, f"= {res_txt}" if (expr_txt and res_txt) else res_txt, FONT_SERIF_CANDIDATES, inner_w, max_lines=1, start_size=34, min_size=17)
        f_lbl, lbl_lines = fit_text_block(d, label_txt, FONT_REG_CANDIDATES, inner_w, max_lines=2, start_size=19, min_size=15)

        h_calc = 42
        h_calc += len(expr_lines) * int(f_expr.size * 1.25) + (6 if expr_lines else 0)
        h_calc += len(res_lines) * int(f_res.size * 1.24) + (8 if res_lines else 0)
        h_calc += len(lbl_lines) * int(f_lbl.size * 1.32) + 18
        ch = min(226, max(118, h_calc))
        cy0 = min(card_top, box_top - ch - 18)
        cy1 = cy0 + ch

        d.rounded_rectangle([cx0, cy0, cx1, cy1], radius=16, fill=(13, 12, 22, 232), outline=(*d_col, 230), width=2)
        d.line([(cx0 + 24, cy0 + 2), (cx1 - 24, cy0 + 2)], fill=(*d_col, 255), width=3)

        maid_lbl = str(dice.get("header") or dice_header or "DICE CHECK")
        mb = d.textbbox((0, 0), maid_lbl, font=f_tag)
        mw = mb[2] - mb[0] + 24
        d.rounded_rectangle([cx0 + (cw - mw) // 2, cy0 + 10, cx0 + (cw + mw) // 2, cy0 + 36], radius=12, fill=(*d_col, 48), outline=(*d_col, 165), width=1)
        draw_text_shadow(d, (cx0 + (cw - (mb[2] - mb[0])) // 2, cy0 + 13), maid_lbl, f_tag, fill=(*d_col, 255), offset=1)

        yc = cy0 + 44
        for ln in expr_lines:
            b = d.textbbox((0, 0), ln, font=f_expr)
            draw_text_shadow(d, (cx0 + (cw - (b[2] - b[0])) // 2, yc), ln, f_expr, fill=(228, 224, 214, 245), offset=1)
            yc += int(f_expr.size * 1.25)
        if expr_lines:
            yc += 4
        for ln in res_lines:
            b = d.textbbox((0, 0), ln, font=f_res)
            draw_text_shadow(d, (cx0 + (cw - (b[2] - b[0])) // 2, yc), ln, f_res, fill=(*d_col, 255), offset=2)
            yc += int(f_res.size * 1.24)
        if lbl_lines:
            yc += 6
            for ln in lbl_lines:
                b = d.textbbox((0, 0), ln, font=f_lbl)
                draw_text_shadow(d, (cx0 + (cw - (b[2] - b[0])) // 2, yc), ln, f_lbl, fill=(238, 234, 226, 240), offset=1)
                yc += int(f_lbl.size * 1.32)

    mx = 36
    bx0, by0, bx1, by1 = mx, box_top, W - mx, H - 18
    d.rounded_rectangle([bx0, by0, bx1, by1], radius=16, fill=(10, 11, 20, 226), outline=(ar, ag, ab, 175), width=2)
    d.line([(bx0 + 22, by0 + 1), (bx1 - 22, by0 + 1)], fill=(ar, ag, ab, 235), width=2)
    d.rounded_rectangle([bx0 + 14, by0 + 34, bx0 + 20, by1 - 22], radius=3, fill=(ar, ag, ab, 220))

    display_name = sp_info.get("name") or speaker_key
    role_sub = sp_info.get("badge") or ""
    name_label = f"{display_name}  ·  {role_sub}" if role_sub else display_name
    f_name = pick_font(FONT_BOLD_CANDIDATES, 24)
    nb = d.textbbox((0, 0), name_label, font=f_name)
    nw = max(170, nb[2] - nb[0] + 44)
    ny0, ny1 = by0 - 24, by0 + 20
    d.rounded_rectangle([bx0 + 22, ny0, bx0 + 22 + nw, ny1], radius=10, fill=(16, 17, 29, 248), outline=(ar, ag, ab, 235), width=2)
    draw_text_shadow(d, (bx0 + 44, ny0 + 8), name_label, f_name, fill=(ar, ag, ab, 255), offset=1)

    text_max_w = (bx1 - bx0) - 76
    f_text, lines = fit_text_block(d, scene.get("text", ""), FONT_REG_CANDIDATES, text_max_w, max_lines=4, start_size=28, min_size=21)
    line_step = int(f_text.size * 1.40)
    ty = by0 + 36
    for ln in lines:
        draw_text_shadow(d, (bx0 + 38, ty), ln, f_text, fill=(246, 244, 238, 255), offset=2)
        ty += line_step

    out = Image.alpha_composite(img, overlay)
    if sticker_paste is not None:
        out.alpha_composite(sticker_paste[0], sticker_paste[1])
    return out.convert("RGB")


def write_wav_mono(path, samples_float, sr=24000):
    arr = np.clip(samples_float, -1.0, 1.0)
    pcm = (arr * 32767.0).astype(np.int16)
    with wave.open(path, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        wf.writeframes(pcm.tobytes())


def synth_physical_dice_sfx(path, sr=24000):
    dur = 0.92
    n = int(sr * dur)
    sig = np.zeros(n, dtype=np.float32)
    rng = np.random.default_rng(2026)

    impacts = [
        (0.02, 0.55, 0.018), (0.06, 0.72, 0.022), (0.10, 0.48, 0.016),
        (0.14, 0.85, 0.024), (0.19, 0.60, 0.018), (0.24, 0.78, 0.020),
        (0.30, 0.52, 0.017), (0.37, 0.68, 0.019), (0.45, 0.45, 0.016),
        (0.54, 0.58, 0.018), (0.65, 0.42, 0.015), (0.76, 0.30, 0.013),
    ]
    for t0, amp, decay in impacts:
        idx = int(t0 * sr)
        ln = int(0.055 * sr)
        if idx + ln >= n:
            continue
        tt = np.linspace(0, 0.055, ln, endpoint=False, dtype=np.float32)
        noise = rng.normal(0, 1, ln).astype(np.float32)
        clack = np.zeros_like(noise)
        clack[1:] = noise[1:] - 0.82 * noise[:-1]
        f1 = float(rng.uniform(420, 680))
        f2 = float(rng.uniform(1350, 2100))
        f3 = float(rng.uniform(2800, 4100))
        wood_body = (
            0.45 * np.sin(2 * np.pi * f1 * tt) * np.exp(-tt / (decay * 0.85))
            + 0.35 * np.sin(2 * np.pi * f2 * tt) * np.exp(-tt / (decay * 0.45))
            + 0.20 * np.sin(2 * np.pi * f3 * tt) * np.exp(-tt / (decay * 0.25))
        )
        transient = clack * np.exp(-tt / (decay * 0.35)) * 0.65
        sig[idx:idx + ln] += (wood_body + transient) * amp

    peak = np.max(np.abs(sig)) + 1e-6
    sig = (sig / peak) * 0.62
    write_wav_mono(path, sig, sr=sr)


def synth_ambient_bgm(path, duration_sec, sr=24000):
    n = max(sr, int(sr * (duration_sec + 1.0)))
    t = np.linspace(0, n / sr, n, endpoint=False)
    lfo = 0.72 + 0.28 * np.sin(2 * np.pi * 0.08 * t)
    pad = (
        0.35 * np.sin(2 * np.pi * 73.42 * t)
        + 0.25 * np.sin(2 * np.pi * 110.0 * t)
        + 0.18 * np.sin(2 * np.pi * 174.61 * t)
        + 0.08 * np.sin(2 * np.pi * 220.0 * t + 0.4 * np.sin(2 * np.pi * 0.12 * t))
    ) * lfo
    fade_n = min(int(sr * 1.5), n // 4)
    env = np.ones(n, dtype=np.float32)
    env[:fade_n] = np.linspace(0.0, 1.0, fade_n)
    env[-fade_n:] = np.linspace(1.0, 0.0, fade_n)
    write_wav_mono(path, pad * env * 0.055, sr=sr)


def load_fish_config():
    vc = RUNTIME_CFG.get("voice") or {}
    if vc.get("fishApiKey"):
        return {
            "apiKey": str(vc.get("fishApiKey")),
            "baseUrl": str(vc.get("fishBaseUrl") or "https://api.fish.audio"),
            "model": str(vc.get("fishModel") or "s3-pro-free"),
            "presets": vc.get("presets") or {},
        }
    return None


def fish_tts_sync(text, ref_id, fish_cfg, out_mp3):
    payload = {"text": text, "format": "mp3", "mp3_bitrate": 128}
    if ref_id:
        payload["reference_id"] = ref_id
    req = urllib.request.Request(
        fish_cfg.get("baseUrl", "https://api.fish.audio").rstrip("/") + "/v1/tts",
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Authorization": f"Bearer {fish_cfg['apiKey']}",
            "Content-Type": "application/json",
            "model": fish_cfg.get("model", "s3-pro-free"),
            "User-Agent": "OmniNeko-AgyBot/1.0",
        },
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        data = resp.read()
        if len(data) > 400:
            with open(out_mp3, "wb") as f:
                f.write(data)
            return True
    return False


def resolve_fish_ref(voice_hint, fish_cfg):
    v = str(voice_hint or "").strip()
    if v.startswith("edge:"):
        return None
    if v.startswith("fish:"):
        tag = v[5:].strip()
        presets = fish_cfg.get("presets") or {}
        if tag in presets and isinstance(presets[tag], dict):
            return str(presets[tag].get("id") or "").strip() or None
        return tag or None
    return None


async def tts_one(text, voice, rate, pitch, out_mp3, fish_cfg=None):
    clean = str(text or "").strip()
    if not clean:
        return False

    if fish_cfg is not None:
        ref_id = resolve_fish_ref(voice, fish_cfg)
        if ref_id:
            for attempt in range(3):
                try:
                    ok = await asyncio.to_thread(fish_tts_sync, clean, ref_id, fish_cfg, out_mp3)
                    if ok:
                        return True
                except Exception:
                    await asyncio.sleep(0.8 * (attempt + 1))

    edge_voice = str(voice or "zh-CN-YunyangNeural")
    if edge_voice.startswith("edge:"):
        edge_voice = edge_voice[5:]
    if edge_voice.startswith("fish:") or not edge_voice.startswith("zh-"):
        edge_voice = "zh-CN-YunyangNeural"
    for attempt in range(3):
        try:
            comm = edge_tts.Communicate(clean, voice=edge_voice, rate=rate, pitch=pitch)
            await comm.save(out_mp3)
            if os.path.exists(out_mp3) and os.path.getsize(out_mp3) > 200:
                return True
        except Exception:
            await asyncio.sleep(0.5 * (attempt + 1))
    return False


def probe_duration(media_path):
    r = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", media_path],
        capture_output=True, text=True,
    )
    try:
        return float(r.stdout.strip())
    except Exception:
        return 0.0


def run_ffmpeg(args):
    r = subprocess.run(["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", *args], capture_output=True, text=True)
    if r.returncode != 0:
        raise RuntimeError(f"ffmpeg failed: {r.stderr.strip()[:500]}")


async def build_replay(spec):
    os.makedirs(OUTPUT_DIR, exist_ok=True)
    os.makedirs(WORK_DIR, exist_ok=True)
    W = max(640, min(1920, int(spec.get("width") or 1280)))
    H = max(360, min(1080, int(spec.get("height") or 720)))
    W -= W % 2
    H -= H % 2

    title = str(spec.get("title") or "Replay 视频").strip()
    subtitle = str(spec.get("subtitle") or "").strip()
    episode_tag = str(spec.get("episodeTag") or "REPLAY").strip()
    header_tag = str(spec.get("headerTag") or title).strip()
    dice_header = str(spec.get("diceHeader") or f"{RUNTIME_CFG.get('botName') or '骰娘'} 判定").strip()
    accent = parse_hex_color(spec.get("accentColor"), default=(216, 178, 102))
    use_tts = bool(spec.get("tts", True))
    bgm_mode = str(spec.get("bgm", "mystic")).lower()
    default_bg = spec.get("defaultBg") or (DEFAULT_BG_ASSET if os.path.exists(DEFAULT_BG_ASSET) else "")

    chars_map = {}
    for ch in spec.get("characters") or []:
        cid = str(ch.get("id") or ch.get("name") or "").strip()
        if not cid:
            continue
        ch_copy = dict(ch)
        if ch_copy.get("voice") == "zh-CN-YunxiNeural" and not ch_copy.get("forceYunxi"):
            ch_copy["voice"] = "zh-TW-YunJheNeural"
            ch_copy.setdefault("rate", "-2%")
            ch_copy.setdefault("pitch", "-3Hz")
        chars_map[cid] = ch_copy
        if ch_copy.get("name"):
            chars_map[str(ch_copy["name"]).strip()] = ch_copy

    raw_scenes = list(spec.get("scenes") or [])
    if not raw_scenes:
        raise ValueError("scenes 不能为空，至少需要 1 条演出场景。")
    if len(raw_scenes) > 120:
        raise ValueError("单次渲染最多支持 120 条场景，请分段渲染。")

    out_name = str(spec.get("outputName") or "replay_clip").strip()
    safe_name = "".join(c if (c.isalnum() or c in "-_") else "_" for c in out_name)[:64] or "replay_clip"
    if not safe_name.endswith(".mp4"):
        safe_name += ".mp4"
    out_path = os.path.join(OUTPUT_DIR, safe_name)

    with tempfile.TemporaryDirectory(prefix="replay_", dir=WORK_DIR) as tmp:
        dice_sfx_path = os.path.join(tmp, "dice.wav")
        synth_physical_dice_sfx(dice_sfx_path)

        timeline = []
        if spec.get("includeTitleCard", True):
            timeline.append({
                "type": "title_card",
                "title": title,
                "subtitle": subtitle,
                "episodeTag": episode_tag,
                "bg": spec.get("titleBg") or default_bg,
                "duration": float(spec.get("titleDuration") or 2.4),
                "text": "",
                "tts": False,
            })

        for sc in raw_scenes:
            sc_copy = dict(sc)
            if not sc_copy.get("bg") and default_bg:
                sc_copy["bg"] = default_bg
            timeline.append(sc_copy)

        fish_cfg = load_fish_config()
        sem = asyncio.Semaphore(2 if fish_cfg else 4)
        tts_files = [None] * len(timeline)

        async def gen_item_tts(idx, sc):
            if not use_tts or sc.get("tts") is False:
                return
            spoken = str(sc.get("voiceText") or sc.get("text") or "").strip()
            if not spoken:
                return
            sp_key = str(sc.get("speaker") or "旁白")
            cinfo = chars_map.get(sp_key, {})
            def_v, def_r, def_p = DEFAULT_VOICES["narrator"]
            voice = sc.get("voice") or cinfo.get("voice") or def_v
            if voice == "zh-CN-YunxiNeural" and not sc.get("forceYunxi"):
                voice = "zh-TW-YunJheNeural"
            rate = str(sc.get("rate") or cinfo.get("rate") or def_r)
            pitch = str(sc.get("pitch") or cinfo.get("pitch") or def_p)
            mp3_p = os.path.join(tmp, f"tts_{idx:03d}.mp3")
            async with sem:
                ok = await tts_one(spoken, voice, rate, pitch, mp3_p, fish_cfg=fish_cfg)
            if ok:
                tts_files[idx] = mp3_p

        await asyncio.gather(*(gen_item_tts(i, sc) for i, sc in enumerate(timeline)))

        active_stage = []
        seg_paths = []
        total_dur = 0.0

        for i, sc in enumerate(timeline):
            stype = sc.get("type", "dialogue")
            frame_path = os.path.join(tmp, f"frame_{i:03d}.png")

            if stype == "title_card":
                im = render_title_card(W, H, sc.get("title", title), sc.get("subtitle", subtitle), sc.get("episodeTag", episode_tag), sc.get("bg"), accent)
                im.save(frame_path, "PNG")
            elif stype == "intro_card":
                sp_key = str(sc.get("character") or sc.get("speaker") or "")
                cinfo = chars_map.get(sp_key, {"name": sp_key})
                im = render_intro_card(W, H, cinfo, sc, header_tag, accent)
                im.save(frame_path, "PNG")
            else:
                sp_key = str(sc.get("speaker") or "旁白")
                if sc.get("visible"):
                    active_stage = list(sc["visible"])
                elif sp_key in chars_map and chars_map[sp_key].get("avatar"):
                    sp_side = chars_map[sp_key].get("side", "left")
                    active_stage = [k for k in active_stage if chars_map.get(k, {}).get("side", "left") != sp_side]
                    active_stage.append(sp_key)
                im = render_dialogue_frame(W, H, sc, chars_map, active_stage, header_tag, dice_header, accent)
                im.save(frame_path, "PNG")

            audio_wav = os.path.join(tmp, f"aud_{i:03d}.wav")
            pad_after = float(sc.get("pauseAfter", 0.42 if stype == "dialogue" else 0.55))
            has_dice = isinstance(sc.get("dice"), dict) and bool(sc["dice"].get("expr") or sc["dice"].get("result"))

            if tts_files[i]:
                tts_dur = probe_duration(tts_files[i])
                seg_dur = max(1.8, tts_dur + pad_after + (0.72 if has_dice else 0.0))
                if has_dice:
                    run_ffmpeg([
                        "-i", dice_sfx_path,
                        "-i", tts_files[i],
                        "-filter_complex",
                        f"[0:a]aresample=24000,aformat=channel_layouts=mono[d];[1:a]aresample=24000,aformat=channel_layouts=mono,adelay=680|680[v];[d][v]amix=inputs=2:duration=longest:dropout_transition=0,apad=whole_dur={seg_dur:.3f}[out]",
                        "-map", "[out]", "-ar", "24000", "-ac", "1", "-t", f"{seg_dur:.3f}", audio_wav,
                    ])
                else:
                    run_ffmpeg([
                        "-i", tts_files[i],
                        "-af", f"aresample=24000,aformat=channel_layouts=mono,apad=whole_dur={seg_dur:.3f}",
                        "-ar", "24000", "-ac", "1", "-t", f"{seg_dur:.3f}", audio_wav,
                    ])
            else:
                txt_len = len(str(sc.get("text") or ""))
                seg_dur = float(sc.get("duration") or max(2.2, min(7.5, 1.2 + txt_len * 0.14)))
                if has_dice:
                    run_ffmpeg([
                        "-i", dice_sfx_path,
                        "-af", f"aresample=24000,aformat=channel_layouts=mono,apad=whole_dur={seg_dur:.3f}",
                        "-ar", "24000", "-ac", "1", "-t", f"{seg_dur:.3f}", audio_wav,
                    ])
                else:
                    write_wav_mono(audio_wav, np.zeros(int(24000 * seg_dur), dtype=np.float32), sr=24000)

            seg_mp4 = os.path.join(tmp, f"seg_{i:03d}.mp4")
            run_ffmpeg([
                "-loop", "1", "-framerate", "24", "-t", f"{seg_dur:.3f}", "-i", frame_path,
                "-i", audio_wav,
                "-c:v", "libx264", "-preset", "veryfast", "-tune", "stillimage", "-crf", "22",
                "-pix_fmt", "yuv420p",
                "-c:a", "aac", "-b:a", "128k", "-ar", "24000", "-ac", "1",
                "-shortest", seg_mp4,
            ])
            seg_paths.append(seg_mp4)
            total_dur += seg_dur

        concat_txt = os.path.join(tmp, "concat.txt")
        with open(concat_txt, "w", encoding="utf-8") as f:
            for sp in seg_paths:
                f.write(f"file '{sp}'\n")
        raw_concat = os.path.join(tmp, "concat.mp4")
        run_ffmpeg(["-f", "concat", "-safe", "0", "-i", concat_txt, "-c", "copy", raw_concat])

        if bgm_mode == "mystic":
            bgm_wav = os.path.join(tmp, "bgm.wav")
            synth_ambient_bgm(bgm_wav, total_dur)
            run_ffmpeg([
                "-i", raw_concat, "-i", bgm_wav,
                "-filter_complex", "[0:a]volume=1.0[v];[1:a]volume=0.80[b];[v][b]amix=inputs=2:duration=first:dropout_transition=2[aout]",
                "-map", "0:v:0", "-map", "[aout]",
                "-c:v", "copy", "-c:a", "aac", "-b:a", "128k", "-ar", "24000", "-ac", "2",
                "-movflags", "+faststart", out_path,
            ])
        else:
            run_ffmpeg(["-i", raw_concat, "-c", "copy", "-movflags", "+faststart", out_path])

    final_dur = probe_duration(out_path)
    final_size = os.path.getsize(out_path)
    return {
        "ok": True,
        "outputPath": out_path,
        "durationSec": round(final_dur, 2),
        "sizeBytes": final_size,
        "sizeMB": round(final_size / (1024 * 1024), 2),
        "sceneCount": len(timeline),
        "ttsSucceeded": sum(1 for x in tts_files if x),
    }


def main():
    if len(sys.argv) < 2:
        print(json.dumps({"ok": False, "error": "Missing spec JSON path"}))
        sys.exit(1)
    with open(sys.argv[1], "r", encoding="utf-8") as f:
        spec = json.load(f)
    res = asyncio.run(build_replay(spec))
    print(json.dumps(res, ensure_ascii=False))


if __name__ == "__main__":
    main()
