import base64
import ipaddress
import json
import os
import re
import threading
from pathlib import Path
from urllib.parse import urlsplit

import requests
import sounddevice as sd
import vosk

帧长 = 20
识别率 = 16000
默认超时秒 = 60
vosk.SetLogLevel(-1)

默认配置 = {
    'consolePort': 3120,
    'consoleToken': '',
    'apiBaseUrl': '',
    'apiModel': '',
    'apiKey': '',
    'allowLanHttp': False,
    'requestTimeoutSec': 默认超时秒,
    'preferredInput': '',
    'preferredOutput': '',
    'ownerDisplayName': '',
}


class 通话轮次:
    def __init__(自身):
        自身.编号 = 0
        自身.结束 = threading.Event()

    def 开始(自身):
        自身.编号 += 1
        return 自身.编号

    def 停止(自身):
        自身.结束.set()

    def 有效(自身, 号):
        return not 自身.结束.is_set() and 号 == 自身.编号


def 读取配置(目录):
    配置 = dict(默认配置)
    文件 = Path(目录) / 'config.json'
    if not 文件.exists():
        return 配置
    try:
        数据 = json.loads(文件.read_text(encoding='utf8'))
        if isinstance(数据, dict):
            for 键, 默认值 in 默认配置.items():
                if 键 not in 数据:
                    continue
                值 = 数据[键]
                if isinstance(默认值, bool):
                    配置[键] = bool(值)
                elif isinstance(默认值, int):
                    try:
                        数 = int(值)
                        if 数 > 0:
                            配置[键] = 数
                    except (TypeError, ValueError):
                        pass
                else:
                    配置[键] = str(值 or '').strip()
    except (OSError, ValueError, TypeError):
        pass
    return 配置


def 保存配置(目录, 配置):
    目录 = Path(目录)
    目录.mkdir(parents=True, exist_ok=True)
    合并 = dict(默认配置)
    if isinstance(配置, dict):
        for 键, 默认值 in 默认配置.items():
            if 键 not in 配置:
                continue
            值 = 配置[键]
            if isinstance(默认值, bool):
                合并[键] = bool(值)
            elif isinstance(默认值, int):
                try:
                    数 = int(值)
                    if 数 > 0:
                        合并[键] = 数
                except (TypeError, ValueError):
                    pass
            else:
                合并[键] = str(值 or '').strip()
    文件 = 目录 / 'config.json'
    临时 = 目录 / 'config.json.tmp'
    临时.write_text(json.dumps(合并, ensure_ascii=False, indent=2), encoding='utf8')
    os.replace(临时, 文件)
    return 合并


def 路由(收, 发):
    return bool(
        re.search(r'\bCABLE(?:-A)? Output\b', 收, re.I)
        and not re.search('hi-fi|hifi', 收, re.I)
        and re.search(r'(?:hi-?fi cable|cable-b) input', 发, re.I)
    )


def 枚举音频设备():
    输入表, 输出表 = [], []
    for 序, 项 in enumerate(sd.query_devices()):
        try:
            宿主 = sd.query_hostapis(项['hostapi'])['name']
        except Exception:
            continue
        if 宿主 != 'Windows WASAPI':
            continue
        名 = str(项.get('name') or '').strip()
        if 项.get('max_input_channels', 0) > 0:
            输入表.append((序, 名))
        if 项.get('max_output_channels', 0) > 0:
            输出表.append((序, 名))
    return 输入表, 输出表


def 设备():
    输入表, 输出表 = 枚举音频设备()
    return [(入, 出) for 入, 录名 in 输入表 for 出, 放名 in 输出表 if 路由(录名, 放名)]


def 设备名(索引):
    try:
        return str(sd.query_devices(索引).get('name') or f'设备#{索引}')
    except Exception:
        return f'设备#{索引}'


def _按偏好匹配(候选表, 偏好):
    字 = str(偏好 or '').strip()
    if not 字:
        return []
    # 支持面板下拉框格式 "[12] CABLE Output (...)"
    编号匹配 = re.match(r'^\[(\d+)\]\s*(.*)$', 字)
    if 编号匹配:
        目标序 = int(编号匹配.group(1))
        目标名 = 编号匹配.group(2).strip()
        for 序, 名 in 候选表:
            if 序 == 目标序 and (not 目标名 or 名 == 目标名):
                return [(序, 名)]
        if 目标名:
            字 = 目标名
    精确 = [(序, 名) for 序, 名 in 候选表 if 名.lower() == 字.lower()]
    if 精确:
        return 精确
    return [(序, 名) for 序, 名 in 候选表 if 字.lower() in 名.lower()]


def 选择线路(输入偏好='', 输出偏好=''):
    输入表, 输出表 = 枚举音频设备()
    有偏好 = bool(str(输入偏好 or '').strip() or str(输出偏好 or '').strip())
    if not 有偏好:
        配对 = [(入, 出) for 入, 录名 in 输入表 for 出, 放名 in 输出表 if 路由(录名, 放名)]
        if len(配对) == 1:
            return 配对[0]
        if len(配对) == 0:
            raise ValueError('未检测到双虚拟声卡，请安装 VB-CABLE 与 Hi-Fi Cable 后重启，或在面板中手动选择设备')
        raise ValueError(f'检测到 {len(配对)} 对候选虚拟线路，请在电话面板或插件设置中手动指定录音与播放设备')

    if str(输入偏好 or '').strip():
        录匹配 = _按偏好匹配(输入表, 输入偏好)
    else:
        录匹配 = [(序, 名) for 序, 名 in 输入表 if re.search(r'\bCABLE(?:-A)? Output\b', 名, re.I) and not re.search('hi-fi|hifi', 名, re.I)]
    if str(输出偏好 or '').strip():
        放匹配 = _按偏好匹配(输出表, 输出偏好)
    else:
        放匹配 = [(序, 名) for 序, 名 in 输出表 if re.search(r'(?:hi-?fi cable|cable-b) input', 名, re.I)]

    if len(录匹配) != 1:
        raise ValueError(f'录音设备匹配数量异常（命中 {len(录匹配)} 个），请核对录音虚拟声卡选择')
    if len(放匹配) != 1:
        raise ValueError(f'播放设备匹配数量异常（命中 {len(放匹配)} 个），请核对播放虚拟声卡选择')
    return 录匹配[0][0], 放匹配[0][0]


def _是内网主机(主机):
    主 = str(主机 or '').strip().lower()
    if 主 in ('127.0.0.1', 'localhost', '::1') or 主.endswith('.local') or 主.endswith('.lan'):
        return True
    try:
        ip = ipaddress.ip_address(主)
        return ip.is_loopback or ip.is_private or ip.is_link_local
    except ValueError:
        return False


def 模型地址(地址, 允许局域网=False):
    解析 = urlsplit(str(地址 or '').strip())
    主机 = 解析.hostname or ''
    允许回环 = 解析.scheme == 'http' and 主机 in ('127.0.0.1', 'localhost', '::1')
    允许内网 = 允许局域网 and 解析.scheme == 'http' and _是内网主机(主机)
    if (
        解析.username or 解析.password or 解析.query or 解析.fragment or not 主机
        or not (解析.scheme == 'https' or 允许回环 or 允许内网)
    ):
        raise ValueError('远程模型需要 HTTPS，本机可用 http://127.0.0.1（局域网 HTTP 请勾选「允许局域网 HTTP」）')
    基址 = str(地址).strip().rstrip('/')
    if 基址.endswith('/chat/completions'):
        return 基址
    return 基址 + '/chat/completions'


def _清洗超时(超时秒):
    try:
        秒 = int(超时秒)
    except (TypeError, ValueError):
        秒 = 默认超时秒
    return (5, max(10, min(300, 秒)))


def 请求回答(请求, 文本):
    响应 = 请求('/api/pet/chat', {'text': 文本, 'wantVoice': True})
    回复 = str(响应.get('reply') or '').strip()
    if not 回复:
        raise ValueError('桌宠返回内容为空')
    编码 = 响应.get('audioBase64')
    if not 编码:
        试听 = 请求('/api/voice/tts/preview', {'text': 回复})
        编码 = 试听.get('audioBase64')
    if not 编码:
        raise ValueError('语音合成未返回音频数据，请检查控制台 TTS 配置')
    return 回复, base64.b64decode(编码, validate=True)


def 连接(端口, 令牌, 超时秒=默认超时秒):
    try:
        端口号 = int(端口)
    except (TypeError, ValueError) as 错误:
        raise ValueError('控制台端口必须是 1~65535 的数字') from 错误
    if not 令牌 or not 1 <= 端口号 <= 65535:
        raise ValueError('请填写控制台端口和访问令牌')
    请求超时 = _清洗超时(超时秒)

    def 请求(路径, 参数=None):
        with requests.Session() as 会话:
            会话.trust_env = False
            响应 = 会话.request(
                'GET' if 参数 is None else 'POST',
                'http://127.0.0.1:' + str(端口号) + 路径,
                json=参数,
                headers={'x-console-token': 令牌},
                timeout=请求超时,
                allow_redirects=False,
            )
            if 响应.status_code != 200:
                详情 = ''
                try:
                    详情 = str(响应.json().get('error') or '')
                except Exception:
                    pass
                附加 = f'（{详情}）' if 详情 else ''
                raise ValueError(f'控制台 {响应.status_code}{附加}，请检查令牌、桌宠与语音设置')
            return 响应.json()

    return 请求


def _提取回复内容(数据):
    选项 = (数据.get('choices') or [None])[0]
    if not isinstance(选项, dict):
        return ''
    消息 = 选项.get('message') or {}
    内容 = 消息.get('content')
    if isinstance(内容, str):
        return 内容.strip()
    if isinstance(内容, list):
        段 = []
        for 项 in 内容:
            if isinstance(项, dict) and isinstance(项.get('text'), str):
                段.append(项['text'])
            elif isinstance(项, str):
                段.append(项)
        return ''.join(段).strip()
    return ''


def 回复接口(请求, 地址, 模型, 密钥, 超时秒=默认超时秒, 允许局域网=False):
    历史 = []
    if not 地址:
        return lambda 文本: 请求回答(请求, 文本)
    网址 = 模型地址(地址, 允许局域网=允许局域网)
    if not 模型:
        raise ValueError('请填写对话模型名')
    请求超时 = _清洗超时(超时秒)

    def 回答(文本):
        头 = {'Authorization': 'Bearer ' + 密钥} if 密钥 else {}
        消息 = {'role': 'user', 'content': 文本}
        with requests.Session() as 会话:
            会话.max_redirects = 5
            响应 = 会话.post(
                网址,
                headers=头,
                json={
                    'model': 模型,
                    'messages': [
                        {'role': 'system', 'content': '你是哈基米，正在接听私人电话。请用一两句简洁自然的中文回答。'},
                        *历史[-12:],
                        消息,
                    ],
                },
                timeout=请求超时,
                allow_redirects=True,
            )
            响应.raise_for_status()
            内容 = _提取回复内容(响应.json())
        if not 内容:
            raise ValueError('独立模型返回内容为空')
        历史.extend([消息, {'role': 'assistant', 'content': 内容}])
        del 历史[:-12]
        音频数据 = 请求('/api/voice/tts/preview', {'text': 内容})
        编码 = 音频数据.get('audioBase64')
        if not 编码:
            raise ValueError('控制台 TTS 未返回音频数据')
        return 内容, base64.b64decode(编码, validate=True)

    return 回答
