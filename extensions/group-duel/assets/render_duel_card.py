#!/usr/bin/env python3
"""
恶魔轮盘决斗（Style 3 16-bit 复古像素风）战况卡本地毫秒级合成脚本
从 stdin 读取 JSON 状态，将 PNG/JPEG 写入 --out 指定路径（或直接输出 base64 到 stdout）。
"""
import argparse
import base64
import io
import json
import os
import sys
from PIL import Image, ImageDraw, ImageFont

ASSETS_DIR = os.path.dirname(os.path.abspath(__file__))

ITEM_LABELS = {
    'drink': '饮料',
    'saw': '锯子',
    'cuffs': '手铐',
    'cig': '华子',
    'inverter': '逆转',
}

FONT_CANDIDATES = [
    # Windows CJK fonts
    r'C:\Windows\Fonts\msyhbd.ttc',
    r'C:\Windows\Fonts\simhei.ttf',
    r'C:\Windows\Fonts\msyh.ttc',
    # macOS CJK fonts
    '/System/Library/Fonts/PingFang.ttc',
    '/System/Library/Fonts/STHeiti Medium.ttc',
    '/System/Library/Fonts/Hiragino Sans GB.ttc',
    # Linux CJK fonts
    '/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc',
    '/usr/share/fonts/noto-cjk/NotoSansCJK-Bold.ttc',
    '/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc',
    '/usr/share/fonts/truetype/wqy/wqy-microhei.ttc',
]


def _supports_cjk(font: ImageFont.FreeTypeFont) -> bool:
    try:
        missing = font.getmask('\u0378')
        sample = font.getmask('中')
        if sample.size[0] == 0 or sample.size[1] == 0:
            return False
        if sample.size == missing.size and bytes(sample) == bytes(missing):
            return False
        return True
    except Exception:
        return False


def load_font(size: int) -> ImageFont.FreeTypeFont:
    for fp in FONT_CANDIDATES:
        if os.path.exists(fp):
            try:
                f = ImageFont.truetype(fp, size)
                if _supports_cjk(f):
                    return f
            except Exception:
                continue
    raise RuntimeError('未找到可用的中文字体，回退纯文字战报')


def draw_text_outline(draw: ImageDraw.ImageDraw, pos, text: str, font, fill, outline=(18, 22, 28, 255), stroke=2, anchor='mm'):
    x, y = pos
    draw.text((x + 2, y + 3), text, font=font, fill=(12, 16, 22, 220), anchor=anchor)
    draw.text(
        (x, y),
        text,
        font=font,
        fill=fill,
        anchor=anchor,
        stroke_width=stroke,
        stroke_fill=outline,
    )


def strip_unsupported_emoji(text: str) -> str:
    out = []
    for ch in str(text or ''):
        cp = ord(ch)
        if cp >= 0x1F000 or (0x2600 <= cp <= 0x27BF) or cp in (0xFE0E, 0xFE0F, 0x200D):
            continue
        out.append(ch)
    return ''.join(out).strip()


def fit_name_font(draw: ImageDraw.ImageDraw, name: str, max_width: int, max_size: int = 44, min_size: int = 24):
    clean = strip_unsupported_emoji(name) or str(name or '匿名群友').strip()
    if len(clean) > 12:
        clean = clean[:11] + '…'
    for sz in range(max_size, min_size - 1, -2):
        f = load_font(sz)
        bbox = draw.textbbox((0, 0), clean, font=f)
        if (bbox[2] - bbox[0]) <= max_width:
            return clean, f
    f = load_font(min_size)
    while len(clean) > 2:
        bbox = draw.textbbox((0, 0), clean + '…', font=f)
        if (bbox[2] - bbox[0]) <= max_width:
            return clean + '…', f
        clean = clean[:-1]
    return clean, f


def draw_pill_badge(img: Image.Image, center_pos, text: str, font, bg_rgba, border_rgba, text_rgba):
    draw = ImageDraw.Draw(img, 'RGBA')
    bbox = draw.textbbox((0, 0), text, font=font)
    tw = bbox[2] - bbox[0]
    th = bbox[3] - bbox[1]
    px, py = 18, 8
    cx, cy = center_pos
    x0 = cx - tw // 2 - px
    y0 = cy - th // 2 - py
    x1 = cx + tw // 2 + px
    y1 = cy + th // 2 + py
    draw.rectangle((x0 + 2, y0 + 2, x1 + 2, y1 + 2), fill=(10, 14, 18, 170))
    draw.rectangle((x0, y0, x1, y1), fill=bg_rgba, outline=border_rgba, width=3)
    draw_text_outline(draw, (cx, cy - 1), text, font=font, fill=text_rgba, stroke=1, anchor='mm')


def render_card(state: dict) -> Image.Image:
    bg = Image.open(os.path.join(ASSETS_DIR, 'bg_table.png')).convert('RGBA')
    shell_live = Image.open(os.path.join(ASSETS_DIR, 'shell_live.png')).convert('RGBA')
    shell_blank = Image.open(os.path.join(ASSETS_DIR, 'shell_blank.png')).convert('RGBA')
    heart_full = Image.open(os.path.join(ASSETS_DIR, 'heart_full.png')).convert('RGBA')
    heart_empty = Image.open(os.path.join(ASSETS_DIR, 'heart_empty.png')).convert('RGBA')
    panel_active = Image.open(os.path.join(ASSETS_DIR, 'panel_active.png')).convert('RGBA')
    panel_inactive = Image.open(os.path.join(ASSETS_DIR, 'panel_inactive.png')).convert('RGBA')
    item_empty = Image.open(os.path.join(ASSETS_DIR, 'item_empty.png')).convert('RGBA')

    item_sprites = {}
    for k in ITEM_LABELS:
        p = os.path.join(ASSETS_DIR, f'item_{k}.png')
        if os.path.exists(p):
            item_sprites[k] = Image.open(p).convert('RGBA')

    draw = ImageDraw.Draw(bg, 'RGBA')

    # --- 1. 顶部弹仓托盘 ---
    rnd = int(state.get('round', 1) or 1)
    live_n = max(0, int(state.get('publicLive', 0) or 0))
    blank_n = max(0, int(state.get('publicBlank', 0) or 0))
    total_shells = live_n + blank_n
    shells_seq = ['live'] * live_n + ['blank'] * blank_n

    tray_cx = 672
    if total_shells > 0:
        if total_shells <= 5:
            sw, sh = 52, 112
            gap = 12
        else:
            sw, sh = 46, 100
            gap = 9
        sl = shell_live.resize((sw, sh), Image.Resampling.NEAREST)
        sb = shell_blank.resize((sw, sh), Image.Resampling.NEAREST)
        row_w = total_shells * sw + (total_shells - 1) * gap
        sx = tray_cx - row_w // 2
        sy = 58 + (112 - sh) // 2
        for kind in shells_seq:
            bg.alpha_composite(sl if kind == 'live' else sb, (sx, sy))
            sx += sw + gap

    f_tray = load_font(23)
    tray_text = f'第 {rnd} 轮 · {live_n} 实弹 / {blank_n} 空弹'
    draw_text_outline(draw, (tray_cx, 200), tray_text, font=f_tray, fill=(246, 236, 208, 255), stroke=2)

    # --- 2. 左右角标（赌注 & 生效中状态） ---
    stake = int(state.get('stake', 10) or 10)
    stake_unit = str(state.get('stakeUnit') or '人品分')
    f_badge = load_font(22)
    draw_pill_badge(
        bg,
        (252, 140),
        f'赌注 {stake} {stake_unit}',
        f_badge,
        bg_rgba=(44, 58, 70, 235),
        border_rgba=(212, 166, 74, 255),
        text_rgba=(255, 228, 148, 255),
    )

    buffs = []
    if state.get('sawActive'):
        buffs.append(('锯子生效：双倍伤!', (156, 36, 36, 240), (255, 130, 90, 255), (255, 240, 220, 255)))
    if state.get('shellInverted'):
        buffs.append(('当前发已逆转', (36, 98, 128, 240), (110, 225, 245, 255), (235, 252, 255, 255)))

    if buffs:
        by = 118 if len(buffs) > 1 else 140
        for label, b_bg, b_bd, b_tx in buffs:
            draw_pill_badge(bg, (1092, by), label, f_badge, b_bg, b_bd, b_tx)
            by += 52
    else:
        draw_pill_badge(
            bg,
            (1092, 140),
            f'剩余弹数 {total_shells} 发',
            f_badge,
            bg_rgba=(44, 58, 70, 235),
            border_rgba=(118, 152, 174, 255),
            text_rgba=(220, 238, 248, 255),
        )

    # --- 3. 左右玩家面板 ---
    players = state.get('players') or []
    turn_idx = int(state.get('turnIdx', 0) or 0)
    cuffed_idx = int(state.get('cuffedIdx', -1) if state.get('cuffedIdx') is not None else -1)

    panel_centers = [345, 999]
    f_ribbon = load_font(22)
    f_item = load_font(20)
    f_sub = load_font(18)

    for idx in range(min(2, len(players))):
        p = players[idx]
        is_active = (idx == turn_idx)
        cx = panel_centers[idx]

        if is_active:
            px = cx - panel_active.width // 2
            py = 256
            bg.alpha_composite(panel_active, (px, py))
            draw_text_outline(draw, (cx, py + 28), '你的回合', font=f_ribbon, fill=(255, 248, 225, 255), stroke=2)
        else:
            px = cx - panel_inactive.width // 2
            py = 266
            bg.alpha_composite(panel_inactive, (px, py))
            if cuffed_idx == idx:
                draw_pill_badge(
                    bg,
                    (cx, py + 12),
                    '已上手铐 · 跳过下回合',
                    f_sub,
                    bg_rgba=(76, 52, 92, 245),
                    border_rgba=(215, 165, 245, 255),
                    text_rgba=(248, 232, 255, 255),
                )

        # 昵称
        raw_name = str(p.get('name') or f'玩家{idx + 1}')
        disp_name, f_name = fit_name_font(draw, raw_name, max_width=360, max_size=40, min_size=24)
        name_color = (255, 222, 118, 255) if is_active else (196, 188, 212, 255)
        draw_text_outline(draw, (cx, 350), disp_name, font=f_name, fill=name_color, stroke=3)

        # 血量心心（自适应 2~6 血，默认 4 血）
        hp = max(0, int(p.get('hp', 4) or 0))
        max_hp = max(1, min(6, int(p.get('maxHp', 4) or 4)))
        if max_hp <= 2:
            hw, hh, hgap = 64, 57, 20
        elif max_hp <= 4:
            hw, hh, hgap = 52, 46, 12
        else:
            hw, hh, hgap = 42, 37, 8
        hf = heart_full.resize((hw, hh), Image.Resampling.NEAREST)
        he = heart_empty.resize((hw, hh), Image.Resampling.NEAREST)
        hrow_w = max_hp * hw + (max_hp - 1) * hgap
        hx = cx - hrow_w // 2
        hy = 392 + (57 - hh) // 2
        for h_i in range(max_hp):
            bg.alpha_composite(hf if h_i < hp else he, (hx, hy))
            hx += hw + hgap

        # 道具栏（最多 3 格，图标下方带清晰中文标签）
        items = list(p.get('items') or [])[:3]
        slot_sz = 104
        sgap = 16
        if len(items) == 0:
            sx = cx - slot_sz // 2
            sy = 474
            bg.alpha_composite(item_empty.resize((slot_sz, slot_sz), Image.Resampling.NEAREST), (sx, sy))
            draw_text_outline(draw, (cx, sy + slot_sz // 2), '空', font=load_font(26), fill=(130, 148, 162, 220), stroke=1)
            draw_text_outline(draw, (cx, sy + slot_sz + 18), '暂无道具', font=f_item, fill=(165, 178, 192, 230), stroke=1)
        else:
            srow_w = len(items) * slot_sz + (len(items) - 1) * sgap
            sx = cx - srow_w // 2
            sy = 474
            for it_id in items:
                sp = item_sprites.get(it_id, item_empty).resize((slot_sz, slot_sz), Image.Resampling.NEAREST)
                bg.alpha_composite(sp, (sx, sy))
                lbl = ITEM_LABELS.get(it_id, str(it_id))
                lbl_col = (248, 238, 206, 255) if is_active else (196, 192, 210, 240)
                draw_text_outline(draw, (sx + slot_sz // 2, sy + slot_sz + 18), lbl, font=f_item, fill=lbl_col, stroke=2)
                sx += slot_sz + sgap

    # --- 4. 底部极简操作提示 ---
    f_foot = load_font(19)
    footer = '行动指令：发「打他」「打自己」或直接发道具名（饮料 / 锯子 / 手铐 / 华子 / 逆转）'
    draw_text_outline(draw, (672, 728), footer, font=f_foot, fill=(234, 214, 176, 245), stroke=2)

    return bg.convert('RGB')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--out', default='', help='输出 PNG/JPEG 文件路径；为空则输出 base64 到 stdout')
    parser.add_argument('--scale', type=float, default=0.75, help='输出缩放比例，默认 0.75 (1008x567)')
    args = parser.parse_args()

    raw = sys.stdin.buffer.read().decode('utf-8')
    state = json.loads(raw)
    img = render_card(state)

    if 0.2 <= args.scale < 0.999:
        nw = max(320, int(round(img.width * args.scale)))
        nh = max(180, int(round(img.height * args.scale)))
        img = img.resize((nw, nh), Image.Resampling.LANCZOS)

    if args.out:
        os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
        if args.out.lower().endswith(('.jpg', '.jpeg')):
            img.save(args.out, format='JPEG', quality=92, optimize=True)
        else:
            img.save(args.out, format='PNG', optimize=True)
    else:
        buf = io.BytesIO()
        img.save(buf, format='JPEG', quality=90, optimize=True)
        sys.stdout.write(base64.b64encode(buf.getvalue()).decode('ascii'))


if __name__ == '__main__':
    main()
