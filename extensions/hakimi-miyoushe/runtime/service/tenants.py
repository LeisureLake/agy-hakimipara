"""QQ 身份只来自已鉴权扩展；面板与各 QQ 分别拥有完整会话及 DPAPI 凭据库。"""
import hashlib
import re
import threading
from pathlib import Path

from service.core import SessionService
from service.gateway import Gateway
from service.vault import Vault

身份格式 = re.compile(r"qq:[1-9][0-9]{3,19}", re.ASCII)


def 验证身份(身份: str | None) -> str | None:
    if 身份 is not None and (not isinstance(身份, str) or 身份格式.fullmatch(身份) is None):
        raise ValueError("QQ 身份必须为 qq: 加 4 至 20 位正整数，不能包含前导零")
    return 身份


class TenantRegistry:
    def __init__(self, 数据目录: Path, 网关工厂=Gateway):
        self.root = Path(数据目录)
        self.factory = 网关工厂
        self.sessions: dict[str | None, SessionService] = {}
        self.lock = threading.Lock()

    def 获取服务(self, 身份: str | None = None) -> SessionService:
        身份 = 验证身份(身份)
        # 这里只锁同步建实例；网络等待由每位用户自己的 SessionService.lock 保护。
        with self.lock:
            if 身份 not in self.sessions:
                if 身份 is None:
                    路径 = self.root / "account.bin"
                else:
                    摘要 = hashlib.sha256(身份.encode("ascii")).hexdigest()
                    路径 = self.root / "actors" / 摘要 / "account.bin"
                self.sessions[身份] = SessionService(Vault(路径), self.factory)
            return self.sessions[身份]

    async def 操作(self, 动作, 参数):
        身份 = 参数.get("actor")
        服务 = self.获取服务(身份)
        # 身份仅用于路由，不传给上游；不通过米游社账号或角色 UID 合并会话。
        return await 服务.操作(动作, {键: 值 for 键, 值 in 参数.items() if 键 != "actor"})
