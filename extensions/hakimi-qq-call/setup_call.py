import hashlib
import io
import os
from pathlib import Path
import subprocess
import sys
import tkinter as tk
import threading
import urllib.request
import venv
import zipfile

目录 = Path(sys.argv[1])
根 = Path(__file__).resolve().parent
解释器 = 目录/'venv'/'Scripts'/'python.exe'
地址 = 'https://alphacephei.com/vosk/models/vosk-model-small-cn-0.22.zip'
摘要 = '3af8b0e7e0f835ae9d414ce5df580237a3cfb08d586c9fbbb0f7ff29ad5b14ba'
自检 = '--check-install' in sys.argv


def 通知(内容):
    if 自检:
        print(内容,flush=True)
    else:
        窗.after(0,提示.set,内容)


def 准备():
    try:
        目录.mkdir(parents=True,exist_ok=True)
        if not 解释器.exists():
            venv.EnvBuilder(with_pip=True).create(目录/'venv')
        subprocess.run([解释器,'-m','pip','install','--disable-pip-version-check','-r',根/'requirements.txt'],
                       check=True,creationflags=subprocess.CREATE_NO_WINDOW)
        通知('正在获取并验证中文识别模型…')
        缓存 = 目录/'vosk.zip'
        if not 缓存.exists() or hashlib.file_digest(io.BytesIO(缓存.read_bytes()),'sha256').hexdigest() != 摘要:
            with urllib.request.urlopen(地址, timeout=90) as 响应:
                数据 = 响应.read(55*1024*1024)
            if hashlib.sha256(数据).hexdigest() != 摘要:
                raise ValueError('校验失败')
            缓存.write_bytes(数据)
        with zipfile.ZipFile(缓存) as 包:
            包.extractall(目录/'models')
        subprocess.run([解释器,'-B',根/'panel.py',目录,'--check'],check=True,creationflags=subprocess.CREATE_NO_WINDOW)
        (目录/'ready-020').touch()
        通知('安装完成，请关闭窗口并点击“打开电话”。')
    except Exception as 错误:
        if 自检:
            raise
        通知('安装失败，请检查网络、磁盘和 Python 3.13 后重试。'+type(错误).__name__)


if 自检:
    准备()
    sys.exit()
窗 = tk.Tk()
窗.title('哈基米 · 电话安装')
提示 = tk.StringVar(value='正在准备语音环境，首次下载需要几分钟…')
tk.Label(窗,textvariable=提示,padx=30,pady=30,wraplength=360).pack()
窗.after(50,lambda: threading.Thread(target=准备,daemon=True).start())
窗.mainloop()
