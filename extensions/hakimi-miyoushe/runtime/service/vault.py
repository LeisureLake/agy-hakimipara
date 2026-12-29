"""Windows DPAPI 当前用户范围保护；不存储可导出的解密密码。"""
import ctypes
import json
import os
from pathlib import Path
from ctypes import wintypes


class Blob(ctypes.Structure):
    _fields_ = [("cbData", wintypes.DWORD), ("pbData", ctypes.POINTER(ctypes.c_byte))]


def 保护数据(数据: bytes, 解密: bool = False) -> bytes:
    if os.name != "nt":
        raise RuntimeError("此版本仅支持 Windows 系统安全存储")
    缓冲 = ctypes.create_string_buffer(数据)
    输入 = Blob(len(数据), ctypes.cast(缓冲, ctypes.POINTER(ctypes.c_byte)))
    输出 = Blob()
    方法 = ctypes.windll.crypt32.CryptUnprotectData if 解密 else ctypes.windll.crypt32.CryptProtectData
    # CRYPTPROTECT_UI_FORBIDDEN；不使用 LOCAL_MACHINE，其他 Windows 用户无法解密。
    if not 方法(ctypes.byref(输入), None, None, None, None, 1, ctypes.byref(输出)):
        raise RuntimeError("Windows 安全存储不可用，请使用原 Windows 用户重试")
    try:
        return ctypes.string_at(输出.pbData, 输出.cbData)
    finally:
        ctypes.windll.kernel32.LocalFree(输出.pbData)


class Vault:
    def __init__(self, 路径: Path):
        self.path = 路径

    def 保存(self, 数据):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        临时 = self.path.with_suffix(".tmp")
        临时.write_bytes(保护数据(json.dumps(数据).encode("utf-8")))
        os.replace(临时, self.path)

    def 读取(self):
        if not self.path.exists():
            return None
        return json.loads(保护数据(self.path.read_bytes(), True))

    def 清除(self):
        self.path.unlink(missing_ok=True)
        self.path.with_suffix(".tmp").unlink(missing_ok=True)
