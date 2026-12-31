import io
import json
import queue
import re
import threading
from collections import deque
import numpy as np
import sounddevice as sd
import soundfile as sf
import soxr
import vosk
import webrtcvad
from phone import 帧长, 识别率

帧样本数 = 识别率 * 帧长 // 1000
帧字节数 = 帧样本数 * 2  # 16kHz * 20ms * int16 = 严格 640 字节
空闲触发帧 = 4           # 空闲监听 80ms 触发识别
打断触发帧 = 12          # 思考/播报期间需持续 240ms 强语音才打断，防回声/杂音吞回复
空闲能量阈 = 0.008
打断能量阈 = 0.025


def 清洗识别文本(文本):
    # Vosk 中文小模型会在词间插空格；合并汉字之间的空格，保留英文单词间空格。
    文 = str(文本 or '').strip()
    if not 文:
        return ''
    文 = re.sub(r'(?<=[\u4e00-\u9fff])\s+(?=[\u4e00-\u9fff])', '', 文)
    文 = re.sub(r'\s{2,}', ' ', 文)
    return 文.strip()


def 解码(原始, 频率, 声道):
    数据, 采样 = sf.read(io.BytesIO(原始), dtype='float32', always_2d=True)
    单声 = 数据.mean(axis=1)
    if 采样 != 频率:
        单声 = soxr.resample(单声, 采样, 频率)
    return np.repeat(单声[:, None], 声道, axis=1)


def _校验设备有效(入, 出):
    try:
        输入 = sd.query_devices(入)
        输出 = sd.query_devices(出)
        入宿主 = sd.query_hostapis(输入['hostapi'])['name']
        出宿主 = sd.query_hostapis(输出['hostapi'])['name']
    except Exception as 错误:
        raise ValueError('音频设备不可用，请重新检测线路') from 错误
    if 入宿主 != 'Windows WASAPI' or 出宿主 != 'Windows WASAPI':
        raise ValueError('所选设备非 Windows WASAPI 线路，请重新检测')
    if not 输入.get('max_input_channels') or not 输出.get('max_output_channels'):
        raise ValueError('音频设备通道数无效，请重新检测线路')
    return 输入, 输出


def 接通(状态, 线路, 模型, 回答, 通知):
    入, 出 = 线路
    输入, 输出 = _校验设备有效(入, 出)
    输入率, 输出率 = int(输入['default_samplerate']), int(输出['default_samplerate'])
    入声, 出声 = min(2, int(输入['max_input_channels'])), min(2, int(输出['max_output_channels']))
    采集块数 = max(1, round(输入率 * 帧长 / 1000))
    缓冲 = queue.Queue(maxsize=1)
    忙于回复 = threading.Event()

    def 播放():
        while not 状态.结束.is_set():
            try:
                当前, 文本 = 缓冲.get(timeout=0.2)
            except queue.Empty:
                continue
            if not 状态.有效(当前):
                continue
            忙于回复.set()
            try:
                通知('等待模型回复')
                _, 音频 = 回答(文本)
                if not 状态.有效(当前):
                    continue
                数据 = 解码(音频, 输出率, 出声)
                with sd.OutputStream(device=出, samplerate=输出率, channels=出声, dtype='float32') as 流:
                    通知('正在回复')
                    步长 = max(1, round(输出率 * 帧长 / 1000))
                    for 偏移 in range(0, len(数据), 步长):
                        if not 状态.有效(当前):
                            流.abort()
                            break
                        流.write(数据[偏移:偏移 + 步长])
                if 状态.有效(当前):
                    通知('正在听')
            except Exception as 错误:
                if 状态.有效(当前):
                    说明 = str(错误) if type(错误) is ValueError else type(错误).__name__
                    通知('回复失败，请核对模型、桌宠与 TTS 设置 (' + 说明 + ')')
            finally:
                忙于回复.clear()

    检测 = webrtcvad.Vad(2)
    重采样 = None if 输入率 == 识别率 else soxr.ResampleStream(输入率, 识别率, num_channels=1, dtype='float32', quality='LQ')
    字节缓冲 = bytearray()
    前段 = deque(maxlen=15)
    识别 = None
    号 = 0
    有声 = 停顿 = 长度 = 0
    片段 = []

    播放线程 = threading.Thread(target=播放, daemon=True)
    播放线程.start()
    try:
        with sd.InputStream(device=入, samplerate=输入率, channels=入声, dtype='float32') as 流:
            通知('正在听')
            while not 状态.结束.is_set():
                块, _ = 流.read(采集块数)
                单声 = 块.mean(axis=1).astype(np.float32, copy=False)
                if 重采样 is not None:
                    单声 = 重采样.resample_chunk(单声, last=False)
                if len(单声) == 0:
                    continue
                字节缓冲.extend((np.clip(单声, -1.0, 1.0) * 32767.0).astype('<i2').tobytes())

                while len(字节缓冲) >= 帧字节数 and not 状态.结束.is_set():
                    帧 = bytes(字节缓冲[:帧字节数])
                    del 字节缓冲[:帧字节数]
                    帧数组 = np.frombuffer(帧, dtype='<i2').astype(np.float32) / 32768.0
                    能量 = float(np.sqrt(np.mean(帧数组 * 帧数组)))
                    讲话 = 检测.is_speech(帧, 识别率)

                    if 识别 is None:
                        前段.append(帧)
                        正忙 = 忙于回复.is_set()
                        能量门槛 = 打断能量阈 if 正忙 else 空闲能量阈
                        帧数门槛 = 打断触发帧 if 正忙 else 空闲触发帧
                        有声 = 有声 + 1 if (讲话 and 能量 >= 能量门槛) else 0
                        if 有声 < 帧数门槛:
                            continue
                        号 = 状态.开始()
                        通知('正在识别')
                        识别 = vosk.KaldiRecognizer(模型, 识别率)
                        首段 = b''.join(前段)
                        前段.clear()
                        喂入 = 首段
                    else:
                        喂入 = 帧

                    停顿 = 0 if (讲话 and 能量 >= 空闲能量阈) else 停顿 + 1
                    长度 += 1
                    if 识别.AcceptWaveform(喂入):
                        片段.append(json.loads(识别.Result()).get('text', ''))
                    if 停顿 >= 25 or 长度 >= 1000:
                        片段.append(json.loads(识别.FinalResult()).get('text', ''))
                        文本 = 清洗识别文本(' '.join(片段))
                        识别 = None
                        停顿 = 长度 = 有声 = 0
                        片段.clear()
                        if 文本 and 状态.有效(号):
                            try:
                                缓冲.get_nowait()
                            except queue.Empty:
                                pass
                            缓冲.put_nowait((号, 文本))
                        elif 状态.有效(号):
                            通知('正在听')
    finally:
        状态.停止()
        播放线程.join(timeout=2.0)
