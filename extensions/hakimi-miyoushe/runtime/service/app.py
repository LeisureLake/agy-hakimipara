import secrets
import time
from typing import Annotated

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, field_validator
from starlette.middleware.trustedhost import TrustedHostMiddleware

from service.core import 分类错误
from service.tenants import TenantRegistry, 验证身份


class Operation(BaseModel):
    model_config = ConfigDict(extra="forbid")
    op: str = Field(pattern="^(status|login|poll|refresh|logout|data|checkin|render)$")
    actor: str | None = None
    defer_refresh: bool = False
    title: str = Field(default="米游社助手", max_length=80)
    lines: list[Annotated[str, Field(max_length=160)]] = Field(default_factory=list, max_length=120)
    account: str | None = Field(default=None, pattern="^[0-9]{1,32}$")
    id: str | None = Field(default=None, max_length=128)
    role: str | None = Field(default=None, max_length=256)
    section: str | None = Field(default=None, pattern="^[a-z_]{1,32}$")
    character_id: int | None = Field(default=None, ge=1, le=999999999)

    @field_validator("actor")
    @classmethod
    def 校验身份(cls, 身份):
        return 验证身份(身份)


def 创建应用(访问令牌, 状态服务):
    应用 = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
    应用.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1"])

    @应用.middleware("http")
    async def 认证(请求: Request, 下一步):
        # 无浏览器直连和 CORS；所有访问必须经已授权扩展 action 转发。
        if 请求.headers.get("origin"):
            return JSONResponse({"code": 403, "msg": "只允许本机扩展访问", "data": None}, 403)
        if not secrets.compare_digest(请求.headers.get("authorization", ""), "Bearer " + 访问令牌):
            return JSONResponse({"code": 401, "msg": "本机服务鉴权失败", "data": None}, 401)
        try:
            长度 = int(请求.headers.get("content-length", "0"))
        except ValueError:
            return JSONResponse({"code": 400, "msg": "请求长度无效", "data": None}, 400)
        if 长度 < 0 or 长度 > 8192:
            return JSONResponse({"code": 413, "msg": "请求过大", "data": None}, 413)
        应用.state.last_activity = time.monotonic()
        响应 = await 下一步(请求)
        响应.headers["Cache-Control"] = "no-store"
        响应.headers["X-Content-Type-Options"] = "nosniff"
        return 响应

    @应用.get("/api/status")
    async def 状态():
        try:
            return {"code": 0, "msg": "", "data": await 状态服务.操作("status", {})}
        except Exception as 错误:
            return {"code": 1, "msg": "无法读取安全存储", "data": 分类错误(错误)}

    @应用.post("/api/operations")
    async def 执行(参数: Operation):
        try:
            if 参数.actor is not None and not isinstance(状态服务, TenantRegistry):
                raise ValueError("当前服务未启用 QQ 身份隔离")
            if 参数.op == "render":
                from service.cards import 渲染卡片
                return {"code": 0, "msg": "", "data": 渲染卡片(参数.title, 参数.lines)}
            return {"code": 0, "msg": "", "data": await 状态服务.操作(参数.op, 参数.model_dump(exclude_none=True))}
        except ValueError:
            return {"code": 1, "msg": "操作条件不满足，请登录或重新选择当前账号的角色。", "data": {"status": "invalid_input"}}
        except Exception as 错误:
            return {"code": 1, "msg": "查询未完成", "data": 分类错误(错误)}

    应用.state.last_activity = time.monotonic()
    应用.state.session = 状态服务
    return 应用
