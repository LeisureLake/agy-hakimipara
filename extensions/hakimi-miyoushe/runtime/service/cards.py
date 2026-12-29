"""本机 Pillow 统计卡片，不调用模型、不读取网络图片、不保存账号图片。"""
import base64
import io
import os
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont


def 渲染卡片(标题, 行列表):
    字体目录 = Path(os.environ.get("WINDIR", "C:/Windows")) / "Fonts"
    字体路径 = next((字体目录 / 名称 for 名称 in ("msyh.ttc", "simhei.ttf", "simsun.ttc")
                 if (字体目录 / 名称).is_file()), None)
    if 字体路径 is None:
        raise RuntimeError("找不到系统中文字体")
    正文字体 = ImageFont.truetype(str(字体路径), 22)
    标题字体 = ImageFont.truetype(str(字体路径), 34)
    行 = []
    for 原始行 in 行列表:
        文字 = "".join(字符 for 字符 in str(原始行) if 字符.isprintable())
        当前 = ""
        for 字符 in 文字[:160]:
            if 正文字体.getlength(当前 + 字符) > 930:
                行.append(当前)
                当前 = ""
            当前 += 字符
        行.append(当前)
    if len(行) > 120:
        行 = 行[:119] + ["图片仅展示摘要；完整字段请到插件管理面板查看。"]
    图像 = Image.new("RGB", (1040, max(360, 210 + len(行) * 35)), "#17162c")
    画布 = ImageDraw.Draw(图像)
    画布.rounded_rectangle((20, 20, 1020, 图像.height - 20), radius=24, fill="#25223d", outline="#7660a8", width=2)
    画布.text((48, 43), str(标题)[:32], font=标题字体, fill="#e2d1ff")
    画布.text((48, 99), "哈基米·米游社助手  |  本机生成 · 0 模型 Token", font=正文字体, fill="#9dbfdf")
    for 序号, 文字 in enumerate(行):
        画布.text((48, 155 + 序号 * 35), 文字, font=正文字体, fill="#ece8f7")
    画布.text((48, 图像.height - 52), "数据以官方实际返回为准 · seele", font=正文字体, fill="#b3a5c8")
    输出 = io.BytesIO()
    图像.save(输出, format="PNG", optimize=True)
    return {"image": base64.b64encode(输出.getvalue()).decode("ascii")}
