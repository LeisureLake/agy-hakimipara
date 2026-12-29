import re
import threading
import time
import psutil
import uiautomation as 自动
from phone import 通话轮次

拨号键 = ('语音通话', '发起语音通话', '语音电话', '音频通话')
挂机键 = ('挂断', '结束通话', '挂断电话', '退出通话')
接听键 = ('接听', '同意', '接受语音通话', '接受')
拒绝键 = ('拒绝', '拒接', '挂断', '忽略')
群聊特征键 = ('群应用', '邀请加群', '群公告', '搜索群成员', '群设置')
群聊特征标识 = ('group_application', 'group-notice', 'group_member')
跳过容器名 = frozenset({'消息列表', '会话列表', '群成员列表'})
按钮类型 = frozenset({'ButtonControl', 'HyperlinkControl', 'MenuItemControl'})
通用界面词 = frozenset({
    'QQ', '语音通话', '视频通话', 'QQ电话', 'QQ语音', '来电', '通话中', '正在通话',
    '音频通话', '语音聊天', '邀请你进行语音通话', '邀请你语音通话', '正在呼叫',
    '等待对方接听', '对方已挂断', '最小化', '最大化', '关闭', '还原', '更多',
    '静音', '麦克风', '扬声器', '免提', '挂断', '接听', '拒绝', '迷你窗',
    '切换为经典模式', '窗口控制区域', '会话', '搜索', '发送', '聊天记录',
})
通话状态正则 = re.compile(r'(?:通话中|正在通话|语音通话中|(?<!\d)(?:\d{1,2}:)?\d{1,2}:[0-5]\d(?!\d))')
来电文案正则 = (
    re.compile(r'^(.+?)\s*(?:邀请你进行语音通话|邀请你语音通话|正在呼叫你?|语音来电|来电中?)$'),
    re.compile(r'^(?:来自|与)\s*(.+?)\s*(?:的语音通话|语音通话中?|通话中)$'),
)


def 包含(列表, 号码):
    if not isinstance(列表, (list, tuple, set)):
        return False
    return any(str(项) in (号码, 'qq:' + 号码, 'qq:private:' + 号码) for 项 in 列表)


def 允许(名单, 号码, 独立):
    if not isinstance(名单, dict) or not re.fullmatch(r'[1-9]\d{4,12}', str(号码)):
        return False
    拒绝列表 = (名单.get('deny') or {}).get('private') or []
    允许列表 = (名单.get('allow') or {}).get('private') or []
    if 包含(拒绝列表, 号码):
        return False
    return str(名单.get('ownerQQ') or '') == 号码 or (独立 and 包含(允许列表, 号码))


def 构建联系人索引(联系人数据, 主人号码='', 主人显示名=''):
    """把好友备注/昵称映射为唯一 QQ 号；重名或与群名冲突时置为 None（宁缺毋滥，不猜测）。"""
    映射 = {}

    def 登记(名称, 号码):
        名 = str(名称 or '').strip()
        if not 名 or 名 in 通用界面词 or len(名) > 80:
            return
        if 名 not in 映射:
            映射[名] = 号码
        elif 映射[名] != 号码:
            映射[名] = None

    if isinstance(联系人数据, dict):
        for 好友 in 联系人数据.get('friends') or []:
            if not isinstance(好友, dict):
                continue
            平台 = str(好友.get('platform') or 'qq').lower()
            if 平台 != 'qq':
                continue
            号 = str(好友.get('user_id') or '').strip()
            if not re.fullmatch(r'[1-9]\d{4,12}', 号):
                continue
            登记(好友.get('remark'), 号)
            登记(好友.get('nickname'), 号)
        for 群 in 联系人数据.get('groups') or []:
            if not isinstance(群, dict):
                continue
            群名 = str(群.get('group_name') or '').strip()
            if 群名 and 群名 in 映射:
                映射[群名] = None

    if 主人号码 and 主人显示名:
        for 项 in re.split(r'[,，;；\n]+', str(主人显示名)):
            名 = 项.strip()
            if 名 and 名 not in 通用界面词:
                映射[名] = str(主人号码)

    return 映射


def 解析显示名(文本, 名字表):
    if not 名字表:
        return None
    原始 = str(文本 or '').strip()
    if not 原始 or 原始 in 通用界面词:
        return None
    候选 = [原始]
    for 规则 in 来电文案正则:
        命中 = 规则.fullmatch(原始)
        if 命中:
            候选.append(命中.group(1).strip())
    for 项 in 候选:
        if 项 in 名字表 and 名字表[项]:
            return 名字表[项]
    return None


def _提取结构化号码(文本列表):
    号码 = set()
    for 文 in 文本列表:
        命中 = re.fullmatch(r'QQ(?:号码|号)?\s*[:：]\s*([1-9]\d{4,12})', str(文).strip())
        if 命中:
            号码.add(命中.group(1))
    return 号码


def 判定(标签, 按钮, 通话窗, 名字表=None, 聊天头=None, 是群聊=False):
    按钮名集 = set(按钮)
    有接听 = sum(名 in 接听键 for 名 in 按钮) >= 1 and any(名 in 拒绝键 for 名 in 按钮)
    有挂断 = any(名 in 挂机键 for 名 in 按钮)
    有拨号 = sum(名 in 拨号键 for 名 in 按钮) == 1
    有计时 = any(通话状态正则.search(文) for 文 in 标签)

    # 先判断窗口形态
    if 有接听 and (通话窗 or any(名 == '接听' for 名 in 按钮)):
        类型 = '来电'
    elif 有挂断 and 有计时 and (通话窗 or not 有拨号):
        类型 = '通话'
    elif not 是群聊 and not 有接听 and not 有挂断 and 有拨号:
        类型 = '聊天'
    else:
        return None

    # 1) 最高优先级：结构化 QQ 号字段
    结构号码 = _提取结构化号码(标签)
    if len(结构号码) == 1:
        return 类型, 结构号码.pop()
    if len(结构号码) > 1:
        return None

    # 2) QQ NT 兼容：通过好友唯一备注/昵称解析（聊天窗只认聊天头/标题，来电与通话认非聊天正文文本）
    if not 名字表:
        return None
    名称来源 = list(聊天头 or []) if 类型 == '聊天' else list(标签)
    命中号码 = set()
    for 文 in 名称来源:
        号 = 解析显示名(文, 名字表)
        if 号:
            命中号码.add(号)
    if len(命中号码) == 1:
        return 类型, 命中号码.pop()
    return None


def _扫描窗口(窗, 最大深度=24, 最大节点=1500):
    """深度优先遍历并主动跳过消息列表/会话列表/群成员列表，既防伪造又大幅提速。"""
    标签, 控件, 聊天头 = [], [], []
    是群聊 = False
    窗名 = (窗.Name or '').strip()
    if 窗名 and 窗名 not in 通用界面词:
        标签.append(窗名)
        聊天头.append(窗名)

    栈 = [(窗, 0)]
    已访 = 0
    上个按钮名 = ''
    while 栈 and 已访 < 最大节点:
        项, 深度 = 栈.pop()
        已访 += 1
        try:
            if 深度 > 0 and 项.IsOffscreen:
                continue
            类型名 = 项.ControlTypeName
            名 = (项.Name or '').strip()
            标识 = (项.AutomationId or '').lower()
        except (OSError, LookupError, RuntimeError, 自动.comtypes.COMError):
            continue

        if 类型名 == 'PaneControl' and 名 in 跳过容器名:
            if 名 == '群成员列表':
                是群聊 = True
            continue

        if 名 in 群聊特征键 or any(字 in 标识 for 字 in 群聊特征标识) or re.fullmatch(r'群聊成员\s*\d+', 名):
            是群聊 = True

        if 标识 and re.search(r'account|peer.?uin|qq.?number|qq.?id|contact.?uin', 标识):
            if 名:
                标签.append('QQ号：' + 名 if 名.isdigit() else 名)

        if 类型名 in 按钮类型:
            try:
                可用 = 项.IsEnabled
            except (OSError, LookupError, RuntimeError, 自动.comtypes.COMError):
                可用 = False
            if 可用 and 名:
                控件.append((名, 项))
                if 名 in 拨号键 and 上个按钮名 and 上个按钮名 not in 通用界面词 and 上个按钮名 not in 拨号键:
                    聊天头.append(上个按钮名)
                if 名 not in 通用界面词 and 名 not in 拨号键 and 名 not in 挂机键 and 名 not in 接听键 and 名 not in 拒绝键:
                    上个按钮名 = 名

        if 名 and 类型名 in ('TextControl', 'GroupControl', 'HeadingControl', 'PaneControl', 'ButtonControl'):
            # 修复原版 `not 名.startswith('QQ')` 误过滤 `QQ号：xxx` 的问题
            if re.fullmatch(r'QQ(?:号码|号)?\s*[:：]\s*[1-9]\d{4,12}', 名) or 类型名 != 'ButtonControl':
                标签.append(名)

        if 深度 < 最大深度:
            try:
                子节点 = 项.GetChildren()
            except (OSError, LookupError, RuntimeError, 自动.comtypes.COMError):
                子节点 = []
            # 倒序入栈以保持自然从上到下、从左到右的遍历顺序
            for 子 in reversed(子节点):
                栈.append((子, 深度 + 1))

    return 标签, 控件, 聊天头, 是群聊


def _选按钮(类型, 控件):
    if 类型 == '来电':
        for 候选 in 接听键:
            for 名, 项 in 控件:
                if 名 == 候选:
                    return 项
    elif 类型 == '聊天':
        for 名, 项 in 控件:
            if 名 in 拨号键:
                return 项
    elif 类型 == '通话':
        for 名, 项 in 控件:
            if 名 in 挂机键:
                return 项
    return None


def 查找(目标=None, 名字表=None):
    结果 = []
    for 窗 in 自动.GetRootControl().GetChildren():
        try:
            if not 窗.ProcessId or 窗.IsOffscreen or psutil.Process(窗.ProcessId).name().lower() != 'qq.exe':
                continue
            通话窗 = bool(re.search('语音通话|语音聊天|QQ电话|QQ语音|来电|通话中|音频通话', 窗.Name or ''))
            标签, 控件, 聊天头, 是群聊 = _扫描窗口(窗)
            状态 = 判定(标签, [名 for 名, _ in 控件], 通话窗, 名字表=名字表, 聊天头=聊天头, 是群聊=是群聊)
            if not 状态:
                continue
            类型, 号码 = 状态
            if 目标 is None and 类型 == '聊天':
                continue
            if 类型 == '聊天' and 目标 != 号码:
                continue
            键 = _选按钮(类型, 控件)
            if not 键:
                continue
            结果.append((类型, 号码, 窗.NativeWindowHandle, 键))
        except (psutil.Error, OSError, LookupError, RuntimeError, 自动.comtypes.COMError):
            continue
    return 结果[0] if len(结果) == 1 else None


def 激活按钮(按钮控件):
    try:
        调用 = 按钮控件.GetInvokePattern()
        if 调用:
            调用.Invoke()
            return
    except (OSError, LookupError, RuntimeError, 自动.comtypes.COMError):
        pass
    try:
        按钮控件.Click(simulateMove=False)
        return
    except (OSError, LookupError, RuntimeError, 自动.comtypes.COMError) as 错误:
        raise ValueError('QQ 通话按钮点击失败 (' + type(错误).__name__ + ')') from 错误


def 诊断窗口(名字表=None):
    行 = []
    for 窗 in 自动.GetRootControl().GetChildren():
        try:
            if not 窗.ProcessId or psutil.Process(窗.ProcessId).name().lower() != 'qq.exe':
                continue
            if 窗.IsOffscreen:
                continue
            通话窗 = bool(re.search('语音通话|语音聊天|QQ电话|QQ语音|来电|通话中|音频通话', 窗.Name or ''))
            标签, 控件, 聊天头, 是群聊 = _扫描窗口(窗)
            按钮名 = [名 for 名, _ in 控件]
            关键键 = [名 for 名 in 按钮名 if 名 in 拨号键 or 名 in 挂机键 or 名 in 接听键 or 名 in 拒绝键]
            状态 = 判定(标签, 按钮名, 通话窗, 名字表=名字表, 聊天头=聊天头, 是群聊=是群聊)
            行.append(
                f"窗口[{窗.Name or '无标题'}] 群聊={是群聊} 聊天头={聊天头[:3]} 关键按钮={关键键[:6]} 判定={状态}"
            )
        except (psutil.Error, OSError, LookupError, RuntimeError, 自动.comtypes.COMError):
            continue
    return '\n'.join(行) if 行 else '未检测到可见的 QQ.exe 窗口（请确认 QQ 已登录且未最小化到托盘）'


def 会话(总, 号码, 点击, 探测, 收发, 提示, 丢失容忍=8):
    if 总.结束.is_set():
        return
    点击()
    提示('等待接通')
    截止 = time.monotonic() + 45
    while not 总.结束.wait(0.25):
        当前 = 探测()
        if 当前 and 当前[:2] == ('通话', 号码):
            break
        if time.monotonic() >= 截止 or (当前 and 当前[0] == '通话' and 当前[1] != 号码):
            提示('未确认接通，未开启音频')
            return
    else:
        return
    子 = 通话轮次()

    def 监视():
        with 自动.UIAutomationInitializerInThread():
            连续丢失 = 0
            try:
                while not 子.结束.wait(0.25):
                    if 总.结束.is_set():
                        break
                    现态 = 探测()
                    # 允许同一通话内句柄切换（如切小窗），且连续丢失超过阈值（默认 2 秒）才挂断，避免 UIA 瞬态抖动断音
                    if 现态 and 现态[:2] == ('通话', 号码):
                        连续丢失 = 0
                    elif 现态 and 现态[0] == '通话' and 现态[1] != 号码:
                        break
                    else:
                        连续丢失 += 1
                        if 连续丢失 >= 丢失容忍:
                            break
            finally:
                子.停止()

    线程 = threading.Thread(target=监视, daemon=True)
    线程.start()
    try:
        收发(子, 号码)
    finally:
        子.停止()
        线程.join(timeout=1.5)
