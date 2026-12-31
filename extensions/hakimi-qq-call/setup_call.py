import hashlib
import msvcrt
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
解释器 = 目录 / 'venv' / 'Scripts' / 'python.exe'
日志 = 目录 / 'setup.log'
地址 = 'https://alphacephei.com/vosk/models/vosk-model-small-cn-0.22.zip'
摘要 = '3af8b0e7e0f835ae9d414ce5df580237a3cfb08d586c9fbbb0f7ff29ad5b14ba'
自检 = '--check-install' in sys.argv


def 通知(内容):
    if 自检:
        print(内容, flush=True)
    else:
        窗.after(0, 提示.set, 内容)


def _写日志(段名, 文本):
    try:
        with 日志.open('a', encoding='utf8') as 文件:
            文件.write(f'\n=== {段名} ===\n{文本}\n')
    except OSError:
        pass


def _摘要错误(文本):
    行 = [s.strip() for s in str(文本 or '').splitlines() if s.strip()]
    return 行[-1][:160] if 行 else ''


def _运行命令(参数, 阶段名, 超时秒):
    结果 = subprocess.run(
        参数,
        capture_output=True,
        text=True,
        encoding='utf8',
        errors='replace',
        timeout=超时秒,
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
    输出 = (结果.stdout or '') + ('\n' + 结果.stderr if 结果.stderr else '')
    if 输出.strip():
        _写日志(阶段名, 输出.strip())
    if 结果.returncode != 0:
        详情 = _摘要错误(结果.stderr) or _摘要错误(结果.stdout) or f'退出码 {结果.returncode}'
        raise RuntimeError(f'{阶段名}失败：{详情}')
    return 结果


def _计算文件摘要(文件):
    哈希 = hashlib.sha256()
    with 文件.open('rb') as 句柄:
        while 块 := 句柄.read(1024 * 1024):
            哈希.update(块)
    return 哈希.hexdigest()


def 准备():
    目录.mkdir(parents=True, exist_ok=True)
    with (目录 / 'setup.lock').open('a+b') as 锁:
        锁.seek(0)
        try:
            msvcrt.locking(锁.fileno(), msvcrt.LK_NBLCK, 1)
        except OSError:
            通知('已有安装任务正在运行，请勿重复点击。')
            return
        try:
            try:
                日志.write_text('开始安装哈基米 QQ 语音电话组件\n', encoding='utf8')
            except OSError:
                pass
            if not 解释器.exists():
                通知('正在创建独立 Python 3.13 虚拟环境…')
                venv.EnvBuilder(with_pip=True).create(目录 / 'venv')
            通知('正在安装语音依赖包（首次需要 1~3 分钟）…')
            _运行命令(
                [str(解释器), '-m', 'pip', 'install', '--disable-pip-version-check', '-r', str(根 / 'requirements.txt')],
                '安装依赖',
                超时秒=600,
            )
            通知('正在获取并验证中文识别模型…')
            缓存 = 目录 / 'vosk.zip'
            if not 缓存.exists() or _计算文件摘要(缓存) != 摘要:
                临时 = 目录 / 'vosk.zip.tmp'
                with urllib.request.urlopen(地址, timeout=120) as 响应:
                    数据 = 响应.read(65 * 1024 * 1024)
                if hashlib.sha256(数据).hexdigest() != 摘要:
                    raise ValueError('中文识别模型 SHA-256 校验失败，请检查网络或代理后重试')
                临时.write_bytes(数据)
                os.replace(临时, 缓存)
            通知('正在解压中文识别模型…')
            with zipfile.ZipFile(缓存) as 包:
                包.extractall(目录 / 'models')
            通知('正在校验模型与运行环境…')
            _运行命令([str(解释器), '-B', str(根 / 'panel.py'), str(目录), '--check'], '环境校验', 超时秒=60)
            (目录 / 'ready-020').touch()
            通知('安装完成，请关闭窗口并点击“打开电话”。')
        except Exception as 错误:
            _写日志('异常', f'{type(错误).__name__}: {错误}')
            if 自检:
                raise
            说明 = str(错误).strip() or type(错误).__name__
            通知(f'安装失败：{说明}\n详细日志：{日志}')


if 自检:
    准备()
    sys.exit()
窗 = tk.Tk()
窗.title('哈基米 · 电话安装')
提示 = tk.StringVar(value='正在准备语音环境，首次下载需要几分钟…')
tk.Label(窗, textvariable=提示, padx=30, pady=30, wraplength=420, justify='left').pack()
窗.after(50, lambda: threading.Thread(target=准备, daemon=True).start())
窗.mainloop()
