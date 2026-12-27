"""读取公开战局快照，输出赌桌或起搏器。默认标准输出为 JPEG 的 Base64。"""
import argparse
import base64
from functools import lru_cache
from io import BytesIO
import json
import math
from pathlib import Path
import sys

from PIL import Image, ImageDraw, ImageFilter, ImageOps

ROOT = Path(__file__).resolve().parent
R = Image.Resampling
# 在原图像素中心坐标系中，下端向右为正。
SLOTS = [(1173.68, 13.31), (1211.27, 16.39), (1248.51, 19.29), (1285.37, 21.14),
         (1325.22, 23.05), (1362.34, 26.03), (1399.50, 27.80), (1437.80, 30.06)]
# 中心、可用宽高。留出相邻轮廓间隙，允许罐顶高于桌面边线。
FAR = [(676, 112, 106, 96), (1278, 112, 106, 96), (627, 214, 124, 98),
       (1326, 214, 124, 98), (790, 112, 106, 96), (1162, 112, 106, 96)]
NEAR = [(334, 760, 222, 244), (1614, 760, 222, 244), (455, 537, 185, 188),
        (1494, 537, 185, 188), (575, 760, 222, 244), (1365, 760, 222, 244)]
# 废壳坐标和长边以输出 1280×720 为基准：集中在视觉中心圆圈内，最多保留最近 4 颗。
CASINGS = [(690, 318, 36, 42), (478, 295, 36, -54),
           (655, 392, 39, -32), (495, 165, 34, 62)]
ITEMS = {'saw', 'cig', 'magnifier', 'cuffs', 'beer'}


@lru_cache(None)
def sprite(key):
    if key not in ITEMS | {'shell_live', 'shell_blank'}:
        raise ValueError('未知精灵')
    return Image.open(ROOT / 'sprites' / (key + '.png')).convert('RGBA')


def raw(key):
    return Image.open(ROOT / 'raw' / (key + '.jpg')).convert('RGB')


def item_image(key, x, width, height):
    # 精灵本身已向右上方倾斜。先修正姿态，再以可见轮廓适配透视。
    scale, angle = {
        'beer': (1, 0),
        'cig': (.86, -5 if abs(x - 975) > 280 else -13),
        'saw': (.95, -12),
        'magnifier': (.97, -10),
        'cuffs': (.96, -26),
    }[key]
    src = sprite(key)
    src = src.rotate(angle, R.BICUBIC, expand=True)
    src = src.crop(src.getbbox())
    if x > 975 and key in ('cig', 'cuffs'):
        src = ImageOps.mirror(src)
    if key == 'beer':
        return src.resize((min(width, round(height * .64)), height), R.LANCZOS)
    factor = scale * min(width / src.width, height / src.height)
    return src.resize((round(src.width * factor), round(src.height * factor)), R.LANCZOS)


def place(canvas, key, x, y, size=None, angle=0, *, bounds=None, far=False):
    if key in ITEMS:
        obj = item_image(key, x, *bounds)
        size = max(obj.size)
        lum = 0.80 if far else 0.95
        rgb = obj.convert('RGB').point([min(255, int(i * lum * k + offset))
                                        for k, offset in [(1, 6), (.99, 6), (.85, 2)]
                                        for i in range(256)])
        rgb.putalpha(obj.getchannel('A'))
        obj = rgb
    else:
        src = sprite(key)
        factor = size / max(src.size)
        obj = src.resize((round(src.width * factor), round(src.height * factor)), R.LANCZOS)
        obj = obj.rotate(angle, R.BICUBIC, expand=True)
    left, top = round(x - obj.width / 2), round(y - obj.height / 2)
    blur = max(1, round(size * (.016 if key in ITEMS else .027)))
    shadow = ImageOps.expand(obj.getchannel('A'), blur * 3).filter(ImageFilter.GaussianBlur(blur))
    if key == 'beer':
        base = shadow.resize((shadow.width, round(size * .32)), R.LANCZOS)
        canvas.paste((12, 7, 5), (left + blur, top + obj.height - base.height // 2),
                     base.point(lambda a: a * .58))
    canvas.paste((12, 9, 4), (left - 2 * blur, top - blur), shadow.point(lambda a: a * .74))
    canvas.paste(obj, (left, top), obj)


def draw_rack(canvas, shells):
    # 对原始精灵作逆仿射采样，避免逐次缩放和旋转取整导致弹轴偏移。
    for (x, deg), kind in zip(SLOTS, shells):
        src = sprite('shell_' + kind)
        a = math.radians(deg)
        c, s = math.cos(a), math.sin(a)
        w, h = 16, 47
        left, top = round(x) - 32, 301
        dx, dy = left - x - .5, top - 333.5
        sx, sy = w / src.width, h / src.height
        m = (c / sx, -s / sx, (c * dx - s * dy + w / 2) / sx,
             s / sy, c / sy, (s * dx + c * dy + h / 2) / sy)
        patch = src.transform((65, 65), Image.Transform.AFFINE, m, R.BICUBIC)
        canvas.paste(patch, (left, top), patch)


def table(data):
    img = raw('bg_table_sawed' if data.get('saw') else 'bg_table_normal')
    for who, seats in [('dealer', FAR), ('player', NEAR)]:
        for key, (x, y, w, h) in zip(data.get(who, {}).get('items', []), seats):
            place(img, key, x, y, bounds=(w, h), far=who == 'dealer')
    casings = data.get('casings', [])
    if not casings:
        draw_rack(img, data.get('load', []))
    for kind, (x, y, size, deg) in zip(casings, CASINGS):
        place(img, 'shell_' + kind, x / .64, y / .64, size / .64, deg)
    return img


# 自绘 5×7 字模，每行五位，避免不同机器上的字体与抗锯齿差异。
FONT = dict(zip('ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-', [
    '0e11111f111111','1e11111e11111e','0f10101010100f','1e11111111111e',
    '1f10101e10101f','1f10101e101010','0e11101711110f','1111111f111111',
    '0e04040404040e','0702020212120c','11121418141211','1010101010101f',
    '111b1515111111','11191513111111','0e11111111110e','1e11111e101010',
    '0e11111115120d','1e11111e141211','0f10100e01011e','1f040404040404',
    '1111111111110e','11111111110a04','11111115151b11','11110a040a1111',
    '11110a04040404','1f01020408101f','0e11131519110e','040c040404040e',
    '0e11010204081f','1e01010e01011e','02060a121f0202','1f10101e01011e',
    '0e10101e11110e','1f010204080808','0e11110e11110e','0e11110f01010e',
    '0000001f000000']))


def lettering(draw, cx, word, color):
    word = ''.join(c for c in word.upper() if c in FONT)[:14] or 'DEALER'
    x = cx - (len(word) * 6 - 1) // 2
    for ch in word:
        for y, bits in enumerate(bytes.fromhex(FONT[ch])):
            for j in range(5):
                if bits & (16 >> j):
                    draw.rectangle((x + j, 9 + y * 2, x + j, 10 + y * 2), fill=color)
        x += 6


def cracked_bolt(d, color, outer):
    # 与常规实闪完全同款的标准闪电（从右往左斜），采用加粗加长、内部干净空心的虚线边框。
    base = [(6, 0), (12, 0), (7, 12), (12, 12), (1, 30), (4, 17), (0, 17)]
    scale = 0.90 if outer else 1.0
    cx, cy = 6.0, 15.0
    poly = [(round(cx + (u - cx) * scale), round(cy + (v - cy) * scale)) for u, v in base]

    w, h = 13, 31
    fill_mask = Image.new('L', (w, h), 0)
    ImageDraw.Draw(fill_mask).polygon(poly, fill=255)
    px_map = fill_mask.load()

    # 计算 2px 粗边框：位于多边形内，且 4 邻域距离 2px 内存在背景像素。
    # 沿垂直/斜向以大步长（实段 5px / 断口 3px）切分，避免低分辨率下发糊。
    for py in range(h):
        for px in range(w):
            if not px_map[px, py]:
                continue
            is_border = False
            for dx, dy in ((-1, 0), (1, 0), (0, -1), (0, 1), (-1, -1), (1, -1), (-1, 1), (1, 1)):
                nx, ny = px + dx, py + dy
                if nx < 0 or nx >= w or ny < 0 or ny >= h or not px_map[nx, ny]:
                    is_border = True
                    break
            if not is_border:
                continue
            # 大步长清晰虚线（每 8px 周期：亮 5px / 空 3px）
            if ((py + (px // 4)) % 8) < 5:
                d.point((px, py), fill=color)


def display(data):
    lcd = Image.new('RGB', (208, 72), (2, 9, 7))
    d = ImageDraw.Draw(lcd)
    d.line((103, 7, 103, 64), fill=(34, 80, 57))
    for who, cx, sign, title in [('dealer', 52, -1, data.get('code', 'DEALER')),
                                  ('player', 155, 1, 'PLAYER')]:
        state = data.get(who, {})
        color = (255, 104, 72) if state.get('wireCut') else (132, 255, 166)
        lettering(d, cx, title, color)
        d.line((cx - 42, 27, cx + 42, 27), fill=tuple(v // 3 for v in color))
        for i in range(6):
            x = cx + sign * (i * 15 - 37)
            active = state.get('hp', 6) >= 6 - i
            tile = Image.new('RGB', (13, 31), (2, 9, 7))
            pen = ImageDraw.Draw(tile)
            ink = color if active else (20, 47, 35)
            if i >= 4:
                cracked_bolt(pen, ink, i == 5)
            else:
                bolt = [(6, 0), (12, 0), (7, 12), (12, 12), (1, 30), (4, 17), (0, 17)]
                pen.polygon(bolt, fill=color if active else None, outline=ink)
            lcd.paste(tile, (x - 6, 31))
    return lcd


def machine(left, right):
    # 仿射矩阵从断线图坐标反查未断线图黑屏的同一位置。
    sx, sy = 688 / 1024, 238 / 356
    opened = raw('defib_open').transform((2000, 1125), Image.Transform.AFFINE,
        (sx, 0, 329 - sx * 489, 0, sy, 412 - sy * 612), R.BICUBIC)
    # 顶部横梁另以整幅比例对齐，避免把屏幕下沿的校正量外推到线缆。
    top = raw('defib_open').resize((2000, 1125), R.LANCZOS)
    opened.paste(top.crop((0, 0, 2000, 550)))
    if not left and not right:
        return opened
    cut = raw('defib_cut')
    if left and right:
        return cut
    # 中央无电缆的金属梁保留同一个连续底图，向断线侧过渡，避免混合两套纹理。
    fade = Image.new('L', (2000, 1))
    fade.putdata([round(255 * min(1, max(0, (x - 1040) / 80))) for x in range(2000)])
    if left:
        fade = ImageOps.mirror(fade)
    return Image.composite(cut, opened, fade.resize(cut.size))


def defib(data):
    from PIL import ImageChops
    img = machine(*(data.get(k, {}).get('wireCut', False) for k in ('dealer', 'player')))
    screen = display(data).resize((1016, 350), R.NEAREST)
    glow = screen.filter(ImageFilter.GaussianBlur(6)).point(lambda v: v * .36)
    screen = ImageChops.add(screen, glow)
    scan = Image.new('L', (1, screen.height))
    scan.putdata([196 if y % 5 == 0 else 255 for y in range(screen.height)])
    screen = ImageChops.multiply(screen, scan.resize(screen.size).convert('RGB'))
    img.paste(screen, (493, 615))
    return img.crop((200, 156, 1800, 1056))


def render(data, scale=1):
    if not .25 <= scale <= 3:
        raise ValueError('缩放范围为 0.25 至 3')
    img = defib(data) if data.get('mode') == 'defib' else table(data)
    img = img.resize((round(1280 * scale), round(720 * scale)), R.LANCZOS)
    out = BytesIO()
    img.save(out, 'JPEG', quality=93, subsampling=0, optimize=True)
    return out.getvalue()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--scale', type=float, default=1)
    parser.add_argument('--out', type=Path)
    args = parser.parse_args()
    result = render(json.load(sys.stdin.buffer), args.scale)
    if args.out:
        args.out.write_bytes(result)
    else:
        sys.stdout.buffer.write(base64.b64encode(result))
