"""由插件验证并复制的源码入口；供现有 Python 以 -I -B 模式启动。"""
import platform
from pathlib import Path
import runpy
import struct
import sys


def 主程序():
    if sys.version_info < (3, 11):
        raise SystemExit("Python 3.11 or newer is required.")
    if sys.platform != "win32" or struct.calcsize("P") != 8 or platform.machine().lower() not in ("amd64", "x86_64"):
        raise SystemExit("Windows x64 Python is required.")
    # -I 不信任当前工作目录；只补入经 manifest 校验的入口自身目录。
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    sys.dont_write_bytecode = True
    runpy.run_module("service.main", run_name="__main__", alter_sys=True)


if __name__ == "__main__":
    主程序()
