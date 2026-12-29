import json
import os
import threading
import time
import uuid
from calls import 查找, 允许, 会话, 构建联系人索引, 激活按钮
from audio_call import 接通
from phone import 回复接口


def 当前时间():
    return int(time.time() * 1000)


def 读取请求(文件, 主人, 会话号):
    if not 文件.exists():
        return False
    try:
        请求 = json.loads(文件.read_text(encoding='utf8'))
        return (
            请求.get('id') == 主人
            and 请求.get('session') == 会话号
            and abs(当前时间() - int(请求.get('time') or 0)) < 15000
        )
    except (ValueError, TypeError, KeyError, AttributeError):
        return False
    finally:
        文件.unlink(missing_ok=True)


def 拉取联系人索引(请求, 主人号码, 主人显示名=''):
    try:
        数据 = 请求('/api/onebot/contacts')
    except Exception:
        数据 = None
    return 构建联系人索引(数据, 主人号码=主人号码, 主人显示名=主人显示名)


def 待机(目录, 总, 请求, 参数, 模型, 线路, 提示, 主人显示名='', 超时秒=60, 允许局域网=False):
    名单 = 请求('/api/whitelist')
    主人 = str(名单.get('ownerQQ') or '')
    if not 主人.isdigit():
        raise ValueError('请先在控制台设置主人 QQ')
    独立 = bool(参数[0])
    会话号 = uuid.uuid4().hex
    状态文件 = 目录 / 'waiting.json'
    任务 = 目录 / 'request.json'
    写锁 = threading.Lock()
    名字表 = 拉取联系人索引(请求, 主人, 主人显示名)
    上次同步 = time.monotonic()

    def 更新(忙):
        with 写锁:
            临时 = 目录 / 'waiting.tmp'
            临时.write_text(
                json.dumps(dict(time=当前时间(), session=会话号, id=主人, busy=bool(忙))),
                encoding='utf8',
            )
            os.replace(临时, 状态文件)

    def 探测(目标=None):
        return 查找(目标, 名字表=名字表)

    def 收发(状态, 号码):
        # 每次通话重新创建模型会话，第三方来电不得进入桌宠主人上下文。
        if not 允许(请求('/api/whitelist'), 号码, 独立):
            return
        回答接口 = 回复接口(请求, *参数, 超时秒=超时秒, 允许局域网=允许局域网)
        接通(状态, 线路, 模型, 回答接口, 提示)

    try:
        提示(f'待机中（已索引 {sum(1 for v in 名字表.values() if v)} 个唯一联系人名）')
        while not 总.结束.wait(0.7):
            更新(False)
            现在 = time.monotonic()
            if 现在 - 上次同步 >= 120:
                新表 = 拉取联系人索引(请求, 主人, 主人显示名)
                if 新表:
                    名字表 = 新表
                上次同步 = 现在

            回拨 = 读取请求(任务, 主人, 会话号)
            if 回拨 and not any(v == 主人 for v in 名字表.values()):
                新表 = 拉取联系人索引(请求, 主人, 主人显示名)
                if 新表:
                    名字表 = 新表
                上次同步 = 现在

            信息 = 探测(主人 if 回拨 else None)
            if not 信息 or 信息[0] != ('聊天' if 回拨 else '来电'):
                if 回拨:
                    提示('未找到可核验的主人私聊窗口（请在 QQ 打开主人私聊并保持可见），回拨已取消 · 待机中')
                continue
            类型, 号码, 句柄, 按钮 = 信息
            名单 = 请求('/api/whitelist')
            if str(名单.get('ownerQQ') or '') != 主人:
                raise ValueError('主人已变更，请重新开始待机')
            if not 允许(名单, 号码, 独立) or (回拨 and 号码 != 主人):
                continue

            # 通话期间维持 busy 心跳，避免超过 7 秒后 /打电话 误报“电话未待机”
            心跳停 = threading.Event()

            def 忙线心跳():
                while not 心跳停.wait(2.0):
                    if 总.结束.is_set():
                        break
                    try:
                        更新(True)
                    except OSError:
                        pass

            更新(True)
            心跳线程 = threading.Thread(target=忙线心跳, daemon=True)
            心跳线程.start()
            try:
                def 点击():
                    新 = 探测(主人 if 回拨 else None)
                    if not 新 or 新[:2] != 信息[:2]:
                        raise ValueError('窗口已变化，已取消接听或拨打')
                    激活按钮(新[3])

                会话(总, 号码, 点击, lambda: 探测(None), 收发, 提示)
            except ValueError as 错误:
                # 单次接听/回拨异常不炸掉整个待机服务，提示后恢复待机
                提示(str(错误) + ' · 已返回待机')
            else:
                提示('已返回待机')
            finally:
                心跳停.set()
                心跳线程.join(timeout=1.0)
                任务.unlink(missing_ok=True)
    finally:
        状态文件.unlink(missing_ok=True)
        任务.unlink(missing_ok=True)
