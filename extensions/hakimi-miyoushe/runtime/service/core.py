import asyncio
import base64
import io
import secrets
import time

import qrcode

from service.gateway import Gateway, 安全数据, 详细接口

游戏名称 = {"hk4e": "原神", "hkrpg": "崩坏：星穹铁道", "nap": "绝区零", "bh3": "崩坏3", "bh2": "崩坏学园2", "nxx": "未定事件簿", "hyg": "星布谷地"}
游戏编号 = {1: "bh3", 2: "hk4e", 3: "bh2", 4: "nxx", 6: "hkrpg", 8: "nap"}


def 合并角色(角色列表, 卡片列表):
    结果 = {}
    for 来源, 列表 in (("binding", 角色列表), ("card", 卡片列表)):
        for 原始 in 列表:
            业务 = str(原始.get("game_biz") or "")
            原始游戏编号 = 原始.get("game_id")
            前缀 = 业务.split("_")[0] or 游戏编号.get(int(原始游戏编号) if str(原始游戏编号).isdigit() else None, "")
            标识 = 业务 or 前缀 or f"game-{原始.get('game_id', 'unknown')}"
            编号 = str(原始.get("game_uid") or 原始.get("game_role_id") or 原始.get("role_id") or 原始.get("uid") or "")
            区服 = str(原始.get("region") or 原始.get("server") or "")
            键 = f"{标识}:{区服}:{编号}"
            if 来源 == "card":
                匹配 = [项键 for 项键, 项值 in 结果.items()
                      if 项值["game_biz"].split("_")[0] == 前缀 and 项值["region"] == 区服 and 项值["uid"] == 编号]
                if len(匹配) == 1:
                    键 = 匹配[0]
            已有 = 结果.get(键, {})
            结果[键] = {
                **已有, "key": 键, "game_biz": 业务 or 已有.get("game_biz") or 标识,
                "game_id": 原始.get("game_id", 已有.get("game_id")),
                "game_name": 原始.get("game_name") or 已有.get("game_name") or 游戏名称.get(前缀, 标识),
                "uid": 编号, "region": 区服,
                "nickname": 原始.get("nickname") or 已有.get("nickname", ""),
                "level": 原始.get("level", 已有.get("level")),
                "region_name": 原始.get("region_name") or 已有.get("region_name") or 区服,
                "sections": [{"id": 编号, "label": 定义[0]} for 编号, 定义 in 详细接口.get(前缀, {}).items()],
                "sources": list(dict.fromkeys([*已有.get("sources", []), 来源])),
                "card": 安全数据(原始) if 来源 == "card" else 已有.get("card"),
                "binding": 安全数据(原始) if 来源 == "binding" else 已有.get("binding"),
            }
    return list(结果.values())


def 分类错误(错误):
    编号 = getattr(错误, "retcode", None)
    类型 = type(错误).__name__
    if 编号 in (10001, -100, -101) or 类型 in ("InvalidCookies", "AccountLoginFail"):
        状态, 说明 = "login_expired", "登录状态失效，请重新扫码。"
    elif 编号 in (1034, 10035, 10041) or "Geetest" in 类型:
        状态, 说明 = "verification_required", "米游社要求安全验证，请前往米游社官方 APP 或战绩页正常完成验证后重试。此版本不自动处理验证码。"
    elif 编号 in (10102, 10103, 10104) or 类型 in ("DataNotPublic", "NoAccountFound", "UserNotesAccessDenied"):
        状态, 说明 = "permission", "接口未授权或资料未公开，不能据此判断账号没有游戏数据。"
    elif 编号 in (-3101, -110, 10101, 429) or "RateLimit" in 类型:
        状态, 说明 = "rate_limited", "请求过于频繁，请稍后手动重试。"
    elif isinstance(错误, (TimeoutError, asyncio.TimeoutError)):
        状态, 说明 = "timeout", "查询超时，请检查网络后重试。"
    elif 编号 in (-3501, -3505):
        状态, 说明 = "qr_expired", "二维码已失效，请刷新。"
    else:
        状态, 说明 = "request_failed", "请求失败；可能是网络、接口变更或返回格式变化，请稍后重试。"
    return {"status": 状态, "message": 说明, "upstream_code": 编号 if isinstance(编号, int) else None}


class SessionService:
    def __init__(self, 凭据库, 网关工厂=Gateway):
        self.vault = 凭据库
        self.factory = 网关工厂
        self.lock = asyncio.Lock()
        self.gateway = None
        self.profile = None
        self.roles = []
        self.sources = []
        self.qr = None
        self.restored = False
        self.last_poll = 0
        self.last_refresh = 0

    async def 恢复(self):
        if self.restored:
            return
        self.restored = True
        凭据 = self.vault.读取()
        if 凭据:
            self.gateway = self.factory(凭据)
            self.profile = {"uid": str(凭据.get("account_id_v2") or 凭据.get("ltuid_v2") or 凭据.get("ltuid") or ""), "nickname": "已保存的账号（待刷新验证）"}

    async def 清理(self):
        self.vault.清除()
        if self.gateway:
            await self.gateway.关闭()
        if self.qr:
            await self.qr["gateway"].关闭()
        self.gateway = self.profile = self.qr = None
        self.roles, self.sources = [], []
        self.last_poll = self.last_refresh = 0

    async def 刷新(self):
        if not self.gateway:
            raise ValueError("请先扫码登录")
        资料错误 = None
        try:
            self.profile = await self.gateway.身份()
        except Exception as 错误:
            资料错误 = {"name": "米游社资料", **分类错误(错误)}
        结果 = await self.gateway.发现()
        self.roles, self.sources = 结果["roles"], ([资料错误] if 资料错误 else []) + 结果["sources"]
        self.last_refresh = time.time()
        return self.状态()

    def 状态(self):
        return {"profile": self.profile, "roles": self.roles, "sources": self.sources,
                "refreshed_at": self.last_refresh, "version": "1.0.0", "library": "genshin.py 1.7.32"}

    async def 操作(self, 动作, 参数):
        async with self.lock:
            await self.恢复()
            if 动作 == "status":
                return self.状态()
            if 动作 == "logout":
                await self.清理()
                return {"status": "logged_out"}
            if 动作 == "login":
                if self.qr:
                    await self.qr["gateway"].关闭()
                    self.qr = None
                网关 = self.factory()
                票据, 地址 = await 网关.创建二维码()
                self.qr = {"id": secrets.token_urlsafe(24), "ticket": 票据, "expires": time.time() + 120, "gateway": 网关}
                图片 = io.BytesIO()
                qrcode.make(地址).save(图片, format="PNG")
                self.last_poll = 0
                return {"id": self.qr["id"], "status": "Created", "expires_at": self.qr["expires"], "qr": "data:image/png;base64," + base64.b64encode(图片.getvalue()).decode()}
            if 动作 == "poll":
                if not self.qr or 参数.get("id") != self.qr["id"]:
                    raise ValueError("二维码已被刷新，请重新登录")
                if time.time() >= self.qr["expires"]:
                    return {"status": "Expired"}
                状态, 凭据 = await self.qr["gateway"].检查二维码(self.qr["ticket"])
                if 状态 != "Confirmed":
                    return {"status": 状态}
                # 成功取得新凭据后才清旧账号；锁覆盖登录、刷新、退出和查询，杜绝旧响应串号。
                纯凭据 = {键: 值.value for 键, 值 in 凭据.items()}
                if not any(纯凭据.get(键) for 键 in ("account_id_v2", "ltuid_v2", "ltuid")):
                    raise ValueError("登录返回缺少账号信息，请刷新二维码")
                await self.清理()
                self.gateway = self.factory(纯凭据)
                self.vault.保存(纯凭据)
                self.profile = {"uid": str(纯凭据.get("account_id_v2") or 纯凭据.get("ltuid_v2") or 纯凭据.get("ltuid")), "nickname": "资料待刷新"}
                if 参数.get("defer_refresh") is True:
                    return {"status": "Confirmed", "account": self.状态()}
                try:
                    await self.刷新()
                    return {"status": "Confirmed", "account": self.状态()}
                except Exception as 错误:
                    self.profile = {"uid": str(纯凭据.get("account_id_v2") or 纯凭据.get("ltuid_v2") or 纯凭据.get("ltuid")), "nickname": "资料待刷新"}
                    return {"status": "Confirmed", "account": self.状态(), "warning": 分类错误(错误)}
            if 动作 == "refresh":
                return await self.刷新()
            if 动作 == "checkin":
                if not self.gateway or not self.profile or 参数.get("account") != self.profile.get("uid"):
                    raise ValueError("登录账号已变化，请刷新后重新签到")
                角色 = next((项 for 项 in self.roles if 项["key"] == 参数.get("role")), None)
                if not 角色:
                    raise ValueError("只能签到当前登录账号下已发现的角色")
                return await self.gateway.签到(角色)
            if 动作 == "data":
                if not self.gateway:
                    raise ValueError("请先扫码登录")
                if 参数.get("account") is not None and 参数["account"] != (self.profile or {}).get("uid"):
                    raise ValueError("登录账号已变化，请重新查询")
                角色 = next((项 for 项 in self.roles if 项["key"] == 参数.get("role")), None)
                if not 角色:
                    raise ValueError("角色不属于当前登录账号，请刷新列表后选择")
                if 参数.get("section") == "card":
                    return {"status": "ok", "title": "接口基础资料与记录卡片", "data": 角色}
                return await self.gateway.查询(角色, 参数.get("section"), 参数.get("character_id"))
            raise ValueError("未知操作")
