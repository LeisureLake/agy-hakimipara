import base64
import io
import json
import queue
import re
import threading
from collections import deque
from pathlib import Path
from urllib.parse import urlsplit

import numpy as np
import requests
import sounddevice as sd
import soundfile as sf
import soxr
import vosk
import webrtcvad

根 = Path(__file__).resolve().parent
模型目录 = 根 / 'models' / 'vosk-model-small-cn-0.22'
帧长 = 20
识别率 = 16000
超时 = (4, 30)
vosk.SetLogLevel(-1)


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


def 匹配来电(号码, 标签):
    账号 = [项.group(1) for 文本 in 标签
          if (项 := re.fullmatch(r'QQ(?:号|号码)?\s*[:：]\s*([1-9]\d{4,11})', 文本))]
    return 账号 == [号码] and 标签.count('接听') == 1 and '拒绝' in 标签


def 路由(收, 发):
    return bool(re.search(r'\bCABLE(?:-A)? Output\b', 收, re.I)
                and not re.search('hi-fi|hifi', 收, re.I)
                and re.search(r'(?:hi-?fi cable|cable-b) input', 发, re.I))


def 设备():
    设备表 = [(序, 项) for 序, 项 in enumerate(sd.query_devices())
           if sd.query_hostapis(项['hostapi'])['name'] == 'Windows WASAPI']
    return [(入, 出) for 入, 录 in 设备表 for 出, 放 in 设备表
            if 录['max_input_channels'] and 放['max_output_channels'] and 路由(录['name'], 放['name'])]


def 模型地址(地址):
    解析 = urlsplit(地址)
    if (解析.username or 解析.password or 解析.query or 解析.fragment or not 解析.hostname or
            not (解析.scheme == 'https' or (解析.scheme == 'http' and 解析.hostname in ('127.0.0.1', 'localhost', '::1')))):
        raise ValueError('远程模型需要 HTTPS，本机可用 http://127.0.0.1')
    return 地址.rstrip('/') + '/chat/completions'


def 请求回答(请求, 文本):
    响应 = 请求('/api/pet/chat', {'text': 文本, 'wantVoice': True})
    回复 = 响应['reply']
    编码 = 响应.get('audioBase64') or 请求('/api/voice/tts/preview', {'text': 回复})['audioBase64']
    return 回复, base64.b64decode(编码, validate=True)


def 连接(端口, 令牌):
    if not 令牌 or not 1 <= int(端口) <= 65535:
        raise ValueError('请填写控制台端口和访问令牌')
    def 请求(路径, 参数=None):
        with requests.Session() as 会话:
            会话.trust_env = False
            响应 = 会话.request('GET' if 参数 is None else 'POST',
                'http://127.0.0.1:' + str(int(端口)) + 路径, json=参数,
                headers={'x-console-token': 令牌}, timeout=超时, allow_redirects=False)
            if 响应.status_code != 200:
                raise ValueError('控制台 ' + str(响应.status_code) + '，检查令牌、桌宠和语音设置')
            return 响应.json()
    return 请求


def 回复接口(请求, 地址, 模型, 密钥):
    历史 = []
    if not 地址:
        return lambda 文本: 请求回答(请求, 文本)
    网址 = 模型地址(地址)
    if not 模型:
        raise ValueError('请填写对话模型名')
    def 回答(文本):
        头 = {'Authorization': 'Bearer ' + 密钥} if 密钥 else {}
        消息 = {'role':'user','content':文本}
        响应 = requests.post(网址, headers=头, json={'model':模型, 'messages':[
            {'role':'system','content':'你是哈基米，正在接听私人电话。请用一两句简洁自然的中文回答。'},
            *历史[-12:], 消息]}, timeout=超时, allow_redirects=False)
        响应.raise_for_status()
        内容 = 响应.json()['choices'][0]['message']['content'].strip()
        历史.extend([消息,{'role':'assistant','content':内容}])
        del 历史[:-12]
        音频 = 请求('/api/voice/tts/preview', {'text':内容})['audioBase64']
        return 内容, base64.b64decode(音频, validate=True)
    return 回答
