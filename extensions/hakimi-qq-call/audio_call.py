import io
import json
import queue
import threading
from collections import deque
import numpy as np
import sounddevice as sd
import soundfile as sf
import soxr
import vosk
import webrtcvad
from phone import 帧长, 识别率, 设备


def 解码(原始, 频率, 声道):
    数据, 采样 = sf.read(io.BytesIO(原始), dtype='float32', always_2d=True)
    单声 = 数据.mean(axis=1)
    if 采样 != 频率:
        单声 = soxr.resample(单声, 采样, 频率)
    return np.repeat(单声[:, None], 声道, axis=1)


def 接通(状态, 线路, 模型, 回答, 通知):
    if 线路 not in 设备():
        raise ValueError('虚拟设备已改变，请重新检测')
    入, 出 = 线路
    输入, 输出 = sd.query_devices(入), sd.query_devices(出)
    输入率, 输出率 = int(输入['default_samplerate']), int(输出['default_samplerate'])
    入声, 出声 = min(2, 输入['max_input_channels']), min(2, 输出['max_output_channels'])
    帧数 = 输入率 * 帧长 // 1000
    缓冲 = queue.Queue(maxsize=1)

    def 播放():
        while not 状态.结束.is_set():
            try:
                当前, 文本 = 缓冲.get(timeout=0.2)
            except queue.Empty:
                continue
            if not 状态.有效(当前):
                continue
            try:
                通知('等待模型回复')
                _, 音频 = 回答(文本)
                if not 状态.有效(当前):
                    continue
                数据 = 解码(音频, 输出率, 出声)
                with sd.OutputStream(device=出, samplerate=输出率, channels=出声, dtype='float32') as 流:
                    通知('正在回复')
                    步长 = 输出率 * 帧长 // 1000
                    for 偏移 in range(0, len(数据), 步长):
                        if not 状态.有效(当前):
                            流.abort()
                            break
                        流.write(数据[偏移:偏移+步长])
                if 状态.有效(当前):
                    通知('正在听')
            except Exception as 错误:
                if 状态.有效(当前):
                    通知('回复失败，请核对模型、桌宠与 TTS 设置 (' + type(错误).__name__ + ')')

    检测 = webrtcvad.Vad(2)
    前段 = deque(maxlen=10)
    识别 = None
    有声 = 停顿 = 长度 = 0
    片段 = []
    threading.Thread(target=播放, daemon=True).start()
    with sd.InputStream(device=入, samplerate=输入率, channels=入声, dtype='float32') as 流:
        通知('正在听')
        while not 状态.结束.is_set():
            块, _ = 流.read(帧数)
            单声 = soxr.resample(块.mean(axis=1), 输入率, 识别率, quality='LQ')
            原始 = (单声.clip(-1, 1) * 32767).astype('<i2').tobytes()
            讲话 = 检测.is_speech(原始, 识别率)
            if 识别 is None:
                前段.append(原始)
                有声 = 有声 + 1 if 讲话 else 0
                if 有声 < 4:
                    continue
                号 = 状态.开始()
                通知('正在识别')
                识别 = vosk.KaldiRecognizer(模型, 识别率)
                原始 = b''.join(前段)
                前段.clear()
            停顿 = 0 if 讲话 else 停顿 + 1
            长度 += 1
            if 识别.AcceptWaveform(原始):
                片段.append(json.loads(识别.Result())['text'])
            if 停顿 >= 25 or 长度 >= 1000:
                片段.append(json.loads(识别.FinalResult())['text'])
                文本 = ''.join(片段).strip()
                识别 = None
                停顿 = 长度 = 有声 = 0
                片段.clear()
                if 文本 and 状态.有效(号):
                    try:
                        缓冲.get_nowait()
                    except queue.Empty:
                        pass
                    缓冲.put_nowait((号, 文本))
                else:
                    通知('正在听')
