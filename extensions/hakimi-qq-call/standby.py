import json
import os
import time
import uuid
from calls import 查找, 允许, 会话
from audio_call import 接通
from phone import 回复接口


def 当前时间():
    return int(time.time()*1000)


def 读取请求(文件, 主人, 会话号):
    if not 文件.exists():
        return False
    try:
        请求 = json.loads(文件.read_text(encoding='utf8'))
        return 请求.get('id') == 主人 and 请求.get('session') == 会话号 and abs(当前时间()-请求['time']) < 10000
    except (ValueError, TypeError, KeyError, AttributeError):
        return False
    finally:
        文件.unlink(missing_ok=True)


def 待机(目录, 总, 请求, 参数, 模型, 线路, 提示):
    主人 = str(请求('/api/whitelist').get('ownerQQ') or '')
    if not 主人.isdigit():
        raise ValueError('请先在控制台设置主人 QQ')
    独立 = bool(参数[0])
    会话号 = uuid.uuid4().hex
    状态文件 = 目录/'waiting.json'
    任务 = 目录/'request.json'
    def 更新(忙):
        临时 = 目录/'waiting.tmp'
        临时.write_text(json.dumps(dict(time=当前时间(),session=会话号,id=主人,busy=忙)),encoding='utf8')
        os.replace(临时,状态文件)
    def 收发(状态,号码):
        # 每次通话重新创建模型会话，第三方来电不得进入桌宠主人上下文。
        if not 允许(请求('/api/whitelist'),号码,独立):
            return
        接通(状态,线路,模型,回复接口(请求,*参数),提示)
    try:
        提示('待机中')
        while not 总.结束.wait(0.7):
            更新(False)
            回拨 = 读取请求(任务,主人,会话号)
            信息 = 查找(主人 if 回拨 else None)
            if not 信息 or 信息[0] != ('聊天' if 回拨 else '来电'):
                if 回拨:
                    提示('未找到可核验的主人聊天窗口，回拨已取消 · 待机中')
                continue
            类型,号码,句柄,按钮 = 信息
            名单 = 请求('/api/whitelist')
            if str(名单.get('ownerQQ')) != 主人:
                raise ValueError('主人已变更，请重新开始待机')
            if not 允许(名单,号码,独立) or (回拨 and 号码 != 主人):
                continue
            更新(True)
            def 点击():
                新 = 查找(主人 if 回拨 else None)
                if not 新 or 新[:3] != 信息[:3]:
                    raise ValueError('窗口已变化，已取消接听或拨打')
                调用 = 新[3].GetInvokePattern()
                if not 调用:
                    raise ValueError('QQ 未提供可用的通话按钮')
                调用.Invoke()
            会话(总,号码,点击,查找,收发,提示)
            任务.unlink(missing_ok=True)
            提示('已返回待机')
    finally:
        状态文件.unlink(missing_ok=True)
        任务.unlink(missing_ok=True)
