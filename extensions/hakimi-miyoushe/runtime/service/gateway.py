"""本人授权数据查询与手动签到；集中适配固定版本 genshin.py。"""
import asyncio
import inspect
from types import SimpleNamespace

import genshin
from genshin.client import routes
from genshin.types import Game, Region
from genshin import constants
from genshin.utility.ds import generate_dynamic_secret
from genshin.client.manager.managers import BaseCookieManager, CookieManager

超时秒数 = 30
隐藏字段 = ("cookie", "token", "ticket", "authkey", "password", "authorization", "device_fp", "device_id")
签到游戏 = {"hk4e": Game.GENSHIN, "hkrpg": Game.STARRAIL, "nap": Game.ZZZ, "bh3": Game.HONKAI, "nxx": Game.TOT}
# 补充接口仅使用已查证的官方地址和活动编号，不接受网页自传 URL。
补充签到 = {
    "bh2": ("https://api-takumi.mihoyo.com/event/luna", "e202203291431091"),
    "hyg": ("https://api-takumi.mihoyo.com/event/luna/hyg", "e202611241658231"),
}


def 安全数据(数据):
    if hasattr(数据, "model_dump"):
        数据 = 数据.model_dump(mode="json", by_alias=False)
    if isinstance(数据, dict):
        return {str(键): 安全数据(值) for 键, 值 in 数据.items()
                if not any(项 in str(键).lower() for 项 in 隐藏字段)}
    if isinstance(数据, (list, tuple)):
        return [安全数据(项) for 项 in 数据]
    if isinstance(数据, (str, int, float, bool)) or 数据 is None:
        return 数据
    return str(数据)


class SingleAttemptManager(CookieManager):
    """签到不重试网络写请求；保留库内同一请求的凭据与官方错误/验证校验。"""

    async def _request(self, *参数, **关键字):
        方法 = inspect.unwrap(BaseCookieManager._request)
        return await 方法(self, *参数, **关键字)


class SelectedClient(genshin.Client):
    """库部分接口默认取首个区服；每次查询显式绑定本次选择的角色。"""
    selected = None

    async def _get_account(self, game):
        if self.selected:
            return SimpleNamespace(server=self.selected["region"], uid=int(self.selected["uid"]))
        return await super()._get_account(game)

    async def _get_uid(self, game):
        if self.selected:
            return int(self.selected["uid"])
        return await super()._get_uid(game)

    async def request_game_record(self, endpoint, **kwargs):
        if self.selected:
            for 字段 in ("params", "data"):
                if isinstance(kwargs.get(字段), dict) and "server" in kwargs[字段]:
                    kwargs[字段] = {**kwargs[字段], "server": self.selected["region"]}
        return await super().request_game_record(endpoint, **kwargs)


# 名称、实际库方法。未定义的游戏仍保留基础信息与记录卡，不猜测请求路径。
详细接口 = {
    "hyg": {"profile": ("星球居民资料", "get_planet_user"), "overview": ("图鉴与成就概览", "get_planet_stats")},
    "hk4e": {
        "profile": ("账号统计与探索", "get_partial_genshin_user"),
        "characters": ("角色、命座与装备", "get_genshin_detailed_characters"),
        "abyss": ("深境螺旋", "get_genshin_spiral_abyss"),
        "theater": ("幻想真境剧诗", "get_imaginarium_theater"),
        "notes": ("树脂与每日委托", "get_genshin_notes"),
    },
    "hkrpg": {
        "profile": ("账号统计", "get_starrail_user"),
        "characters": ("角色、星魂与装备", "get_starrail_characters"),
        "abyss": ("混沌回忆", "get_starrail_challenge"),
        "fiction": ("虚构叙事", "get_starrail_pure_fiction"),
        "shadow": ("末日幻影", "get_starrail_apc_shadow"),
        "notes": ("开拓力与每日状态", "get_starrail_notes"),
    },
    "nap": {
        "profile": ("账号统计与成就", "get_zzz_user"),
        "characters": ("代理人列表", "get_zzz_agents"),
        "agent": ("影画、音擎与驱动盘", "get_zzz_agent_info"),
        "abyss": ("式舆防卫战", "get_shiyu_defense"),
        "notes": ("电量与每日状态", "get_zzz_notes"),
    },
    "bh3": {
        "profile": ("账号统计", "get_honkai_user"),
        "characters": ("女武神与装备", "get_honkai_battlesuits"),
        "abyss": ("深渊", "get_honkai_abyss"),
        "arena": ("记忆战场", "get_honkai_memorial_arena"),
        "realm": ("往世乐土", "get_honkai_elysian_realm"),
        "notes": ("体力与每日状态", "get_honkai_notes"),
    },
}


class Gateway:
    def __init__(self, 凭据=None):
        self.client = SelectedClient(凭据 or {}, region=Region.CHINESE, lang="zh-cn")
        self.cookies = 凭据 or {}

    async def 创建二维码(self):
        结果 = await asyncio.wait_for(self.client._create_qrcode(), 超时秒数)
        return 结果.ticket, 结果.url

    async def 检查二维码(self, 票据):
        状态, 凭据 = await asyncio.wait_for(self.client._check_qrcode(票据), 超时秒数)
        return 状态.value, 凭据

    async def 身份(self):
        编号 = self.cookies.get("account_id_v2") or self.cookies.get("ltuid_v2") or self.cookies.get("ltuid")
        if not 编号:
            raise ValueError("登录响应缺少账号标识")
        self.client.hoyolab_id = int(编号)
        资料 = await asyncio.wait_for(self.client.get_hoyolab_user(int(编号)), 超时秒数)
        资料 = 安全数据(资料)
        return {"uid": str(编号), "nickname": 资料.get("nickname", ""), "avatar": 资料.get("icon", "")}

    async def 发现(self):
        from service.core import 合并角色, 分类错误
        来源, 原始角色, 卡片 = [], [], []
        # 直接复用 get_game_accounts 所用的库请求，保留未知字段且不依赖枚举。
        try:
            响应 = await asyncio.wait_for(self.client.request_hoyolab("binding/api/getUserGameRolesByCookie"), 超时秒数)
            原始角色 = 响应["list"]
            来源.append({"name": "绑定角色", "status": "ok", "count": len(原始角色)})
        except Exception as 错误:
            来源.append({"name": "绑定角色", **分类错误(错误)})
        try:
            编号 = self.client.hoyolab_id or int(self.cookies.get("account_id_v2") or self.cookies.get("ltuid_v2") or self.cookies.get("ltuid"))
            响应 = await asyncio.wait_for(self.client.request_game_record("getGameRecordCard", params={"uid": 编号}, custom_route=routes.CARD_WAPI_URL), 超时秒数)
            卡片 = 响应["list"]
            来源.append({"name": "游戏记录卡片", "status": "ok", "count": len(卡片)})
        except Exception as 错误:
            来源.append({"name": "游戏记录卡片", **分类错误(错误)})
        return {"roles": 合并角色(原始角色, 卡片), "sources": 来源}

    async def 查询(self, 角色, 分区, 角色编号=None):
        self.client.selected = 角色
        前缀 = 角色["game_biz"].split("_")[0]
        if 前缀 == "hyg" and 分区 in ("profile", "overview"):
            路径 = "role/basicInfo" if 分区 == "profile" else "index"
            结果 = await asyncio.wait_for(self.client.request_hoyolab(
                "https://api-takumi.mihoyo.com/event/game_record_hyg/api/hyg/" + 路径,
                params={"uid": 角色["uid"], "region": 角色["region"]}), 超时秒数)
            return {"status": "ok", "title": "星布谷地资料（补充适配）", "data": 安全数据(结果)}
        定义 = 详细接口.get(前缀, {}).get(分区)
        if not 定义 or not hasattr(self.client, 定义[1]):
            return {"status": "unsupported", "message": "当前版本尚未适配此详细接口；基础资料仍可查看。", "data": None}
        方法 = getattr(self.client, 定义[1])
        if 分区 == "agent":
            if not 角色编号:
                raise ValueError("请先选择一名代理人")
            结果 = await asyncio.wait_for(方法(int(角色编号), uid=int(角色["uid"])), 超时秒数)
        else:
            结果 = await asyncio.wait_for(方法(int(角色["uid"])), 超时秒数)
        return {"status": "ok", "title": 定义[0], "data": 安全数据(结果)}

    async def 签到请求(self, 角色, 端点):
        前缀 = 角色["game_biz"].split("_")[0]
        方法 = "POST" if 端点 == "sign" else "GET"
        if 前缀 in 签到游戏:
            请求 = self.client.request_daily_reward(端点, game=签到游戏[前缀], method=方法)
        else:
            地址, 活动 = 补充签到[前缀]
            参数 = {"act_id": 活动, "uid": 角色["uid"], "region": 角色["region"]}
            请求 = self.client.request(地址 + "/" + 端点, method=方法,
                params=参数, data=参数 if 方法 == "POST" else None,
                headers={"x-rpc-signgame": 前缀, "referer": "https://act.mihoyo.com/",
                         "ds": generate_dynamic_secret(constants.DS_SALT["cn_signin"])})
        结果 = await asyncio.wait_for(请求, 超时秒数)
        风险 = 结果.get("gt_result") or 结果
        if 风险.get("risk_code") not in (None, 0) or 风险.get("is_risk"):
            from genshin.errors import DailyGeetestTriggered
            raise DailyGeetestTriggered({"retcode": 1034, "message": "需要官方验证"}, gt="", challenge="")
        return 结果

    async def 签到(self, 角色):
        from service.core import 分类错误
        前缀 = 角色["game_biz"].split("_")[0]
        if 前缀 not in 签到游戏 and 前缀 not in 补充签到:
            return {"status": "unsupported", "message": "此游戏尚无已适配的签到接口，不代表没有奖励。"}
        if not str(角色.get("uid", "")).isdigit() or not 角色.get("region"):
            return {"status": "invalid_input", "message": "角色 UID 或区服资料不完整，请先刷新。"}
        self.client.selected = 角色
        已提交 = False
        原管理器 = self.client.cookie_manager
        self.client.cookie_manager = SingleAttemptManager(self.cookies)
        try:
            资料 = await self.签到请求(角色, "info")
            if 资料.get("is_sign") is True:
                return {"status": "already_signed", "message": "今日已签到", "days": 资料.get("total_sign_day")}
            if 资料.get("is_sign") is not False:
                raise ValueError("签到状态格式已变更")
            已提交 = True
            await self.签到请求(角色, "sign")
            复查 = await self.签到请求(角色, "info")
            if 复查.get("is_sign") is True:
                return {"status": "signed", "message": "签到成功，官方状态已复查", "days": 复查.get("total_sign_day")}
            return {"status": "submitted_unverified", "message": "已提交，但未确认官方签到状态。请稍后手动查询，勿连续重试。"}
        except Exception as 错误:
            if getattr(错误, "retcode", None) == -5003 or type(错误).__name__ == "AlreadyClaimed":
                return {"status": "already_signed", "message": "官方返回今日已签到"}
            分类 = 分类错误(错误)
            if 已提交 and 分类["status"] in ("timeout", "request_failed"):
                return {"status": "submitted_unverified", "message": "请求中断，签到可能已生效，尚未确认。请稍后手动查询。"}
            return 分类
        finally:
            self.client.cookie_manager = 原管理器

    async def 关闭(self):
        # genshin.py 使用请求级 session；无常驻 HTTP session 可关闭。
        self.client.selected = None
