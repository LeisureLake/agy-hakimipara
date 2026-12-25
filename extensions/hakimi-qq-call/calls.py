import re
import threading
import time
import psutil
import uiautomation as 自动
from phone import 通话轮次

拨号键 = ('语音通话','发起语音通话','语音电话','音频通话')
挂机键 = ('挂断','结束通话','挂断电话')


def 包含(列表, 号码):
    return any(str(项) in (号码, 'qq:'+号码, 'qq:private:'+号码) for 项 in 列表)


def 允许(名单, 号码, 独立):
    if not re.fullmatch(r'[1-9]\d{4,12}', 号码) or 包含(名单['deny']['private'], 号码):
        return False
    return str(名单['ownerQQ']) == 号码 or (独立 and 包含(名单['allow']['private'], 号码))


def 判定(标签, 按钮, 通话窗):
    号码 = {项[1] for 文 in 标签 if (项 := re.fullmatch(r'QQ(?:号码|号)?\s*[:：]\s*([1-9]\d{4,12})', 文))}
    if len(号码) != 1:
        return None
    号 = 号码.pop()
    if 通话窗:
        if 按钮.count('接听') == 1 and '拒绝' in 按钮:
            return '来电', 号
        if any(键 in 按钮 for 键 in 挂机键) and any(
                re.fullmatch(r'(?:通话中\s*)?(?:\d+:)?\d{1,2}:[0-5]\d|通话中', 文) for 文 in 标签):
            return '通话', 号
    elif sum(键 in 拨号键 for 键 in 按钮) == 1:
        return '聊天', 号
    return None


def 查找(目标=None):
    结果 = []
    for 窗 in 自动.GetRootControl().GetChildren():
        try:
            if not 窗.ProcessId or 窗.IsOffscreen or psutil.Process(窗.ProcessId).name().lower() != 'qq.exe':
                continue
            通话窗 = bool(re.search('语音通话|语音聊天|QQ电话|QQ语音|来电|通话中|音频通话', 窗.Name))
            if not 通话窗 and not 目标:
                continue
            标签, 控件 = [], []
            for 序, (项, _) in enumerate(自动.WalkControl(窗, maxDepth=12)):
                if 序 >= 280:
                    break
                if 项.IsOffscreen:
                    continue
                名 = 项.Name.strip()
                if 项.ControlTypeName == 'ButtonControl' and 项.IsEnabled:
                    控件.append((名, 项))
                # 不把聊天正文或昵称当作 QQ 号。只使用带结构化标识的账号字段。
                标识 = (项.AutomationId or '').lower()
                if re.search(r'account|peer.?uin|qq.?number|qq.?id|contact.?uin', 标识):
                    标签.append('QQ号：'+名 if 名.isdigit() else 名)
                if 通话窗 and not 名.startswith('QQ'):
                    标签.append(名)
            状态 = 判定(标签, [名 for 名,_ in 控件], 通话窗)
            if not 状态:
                continue
            类型, 号码 = 状态
            if 类型 == '聊天' and 目标 != 号码:
                continue
            键组 = {'来电':('接听',),'聊天':拨号键,'通话':挂机键}[类型]
            键 = next(项 for 名,项 in 控件 if 名 in 键组)
            结果.append((类型,号码,窗.NativeWindowHandle,键))
        except (psutil.Error, OSError, LookupError, RuntimeError, 自动.comtypes.COMError):
            continue
    return 结果[0] if len(结果) == 1 else None


def 会话(总, 号码, 点击, 探测, 收发, 提示):
    if 总.结束.is_set():
        return
    点击()
    提示('等待接通')
    截止 = time.monotonic()+40
    while not 总.结束.wait(0.25):
        当前 = 探测()
        if 当前 and 当前[:2] == ('通话',号码):
            break
        if time.monotonic() >= 截止 or (当前 and 当前[1] != 号码):
            提示('未确认接通，未开启音频')
            return
    else:
        return
    标识 = 当前[:3]
    子 = 通话轮次()
    def 监视():
        with 自动.UIAutomationInitializerInThread():
            try:
                while not 子.结束.wait(0.25):
                    if 总.结束.is_set() or (探测() or ())[:3] != 标识:
                        break
            finally:
                子.停止()
    线程 = threading.Thread(target=监视, daemon=True)
    线程.start()
    try:
        收发(子, 号码)
    finally:
        子.停止()
        线程.join(timeout=1)
