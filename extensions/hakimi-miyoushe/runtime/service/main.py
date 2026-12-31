"""stdin 一次性交接服务令牌，stdout 仅返回监听端口。禁止记录 HTTP 参数和响应。"""
import argparse
import asyncio
import ctypes
import hashlib
import json
import logging
import os
import socket
import sys
import threading
import time
from pathlib import Path

import uvicorn

from service.app import 创建应用
from service.tenants import TenantRegistry


def 启动参数(参数=None):
    解析器 = argparse.ArgumentParser(description="米游社助手本地服务")
    解析器.add_argument("--parent", type=int)
    解析器.add_argument("--data-dir", type=Path)
    解析器.add_argument("--watch-stdin", action="store_true")
    结果 = 解析器.parse_args(参数)
    if 结果.parent is not None and 结果.parent <= 0:
        解析器.error("父进程编号必须大于零")
    if 结果.data_dir is not None and not 结果.data_dir.is_absolute():
        解析器.error("数据目录必须为完整绝对路径")
    return 结果


def 数据路径(参数):
    if 参数.data_dir is not None:
        return 参数.data_dir.resolve()
    # 保留旧配套安装包的路径；内置版本由插件传入独立持久目录。
    if getattr(sys, "frozen", False):
        return Path(sys.executable).resolve().parent.parent / "data"
    return Path(os.environ["LOCALAPPDATA"]) / "HakimiMiyoushe" / "data"


async def 主程序():
    参数 = 启动参数()
    令牌 = sys.stdin.readline().strip()
    if len(令牌) < 32 or len(令牌) > 256:
        raise RuntimeError("启动鉴权无效")
    # 由插件指定沙箱持久目录，不读取或恢复被宿主剥离的环境变量。
    数据目录 = 数据路径(参数)
    # 一个数据目录同时只能由一个服务持有，避免插件重载后旧实例写回旧账号。
    内核 = ctypes.WinDLL("kernel32", use_last_error=True)
    内核.CreateMutexW.argtypes = [ctypes.c_void_p, ctypes.c_bool, ctypes.c_wchar_p]
    内核.CreateMutexW.restype = ctypes.c_void_p
    内核.WaitForSingleObject.argtypes = [ctypes.c_void_p, ctypes.c_ulong]
    内核.OpenProcess.argtypes = [ctypes.c_ulong, ctypes.c_bool, ctypes.c_ulong]
    内核.OpenProcess.restype = ctypes.c_void_p
    标识 = hashlib.sha256(str(数据目录).lower().encode()).hexdigest()[:24]
    互斥锁 = 内核.CreateMutexW(None, False, "Local\\HakimiMiyoushe-" + 标识)
    # 热重载时旧父宿主退出后，给旧服务最多十秒释放同一数据目录。
    if not 互斥锁 or 内核.WaitForSingleObject(互斥锁, 10000) not in (0, 128):
        raise RuntimeError("旧服务尚未退出，请稍后重试")
    父进程 = None
    if 参数.parent is not None:
        父进程 = 内核.OpenProcess(0x00100000, False, 参数.parent)
        if not 父进程:
            raise RuntimeError("无法确认插件宿主")
    应用 = 创建应用(令牌, TenantRegistry(数据目录))
    套接字 = socket.socket()
    套接字.bind(("127.0.0.1", 0))
    套接字.listen(128)
    配置 = uvicorn.Config(应用, host="127.0.0.1", log_level="critical", access_log=False, log_config=None)
    服务 = uvicorn.Server(配置)

    if 参数.watch_stdin:
        def 等待宿主关闭():
            try:
                while sys.stdin.read(1):
                    pass
            finally:
                服务.should_exit = True

        # 插件更新时关闭自己的管道，服务正常释放数据锁后退出。
        threading.Thread(target=等待宿主关闭, daemon=True).start()

    async def 空闲退出():
        while not 服务.should_exit:
            await asyncio.sleep(1)
            if (父进程 and 内核.WaitForSingleObject(父进程, 0) == 0) or time.monotonic() - 应用.state.last_activity > 600:
                服务.should_exit = True

    print(json.dumps({"port": 套接字.getsockname()[1], "version": "1.0.0", "api": 2,
                      "capabilities": ["qq-tenants", "png"]}), flush=True)
    守卫 = asyncio.create_task(空闲退出())
    try:
        await 服务.serve(sockets=[套接字])
    finally:
        守卫.cancel()
        套接字.close()


if __name__ == "__main__":
    logging.disable(logging.CRITICAL)
    try:
        asyncio.run(主程序())
    except Exception:
        print("本地服务未能启动，请检查 Windows 用户权限和配套服务完整性。", file=sys.stderr)
        sys.exit(1)
