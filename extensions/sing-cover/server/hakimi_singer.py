#!/usr/bin/env python3
"""
hakimi-singer 轻量兼容本地服务 (server/hakimi_singer.py)
零第三方 Python 依赖（仅使用标准库），默认监听 127.0.0.1:3199。

支持接口：
  - GET  /healthz   : 健康检查、声纹参考就绪态、缓存曲目数与投递状态
  - POST /jobs/sing : 按歌名命中本地缓存曲目（cached），或调用合成引擎异步生成并自动回投 QQ 语音条（queued）

环境变量（均可选）：
  - HAKIMI_SINGER_HOST            : 监听地址（默认 127.0.0.1）
  - HAKIMI_SINGER_PORT            : 监听端口（默认 3199）
  - HAKIMI_SINGER_CACHE_DIR       : 成品歌声缓存目录（默认 ./cache，支持 .wav/.mp3/.ogg/.silk）
  - HAKIMI_SINGER_REF_VOICE       : 干声参考音频路径（默认 ./ref_voice.wav）
  - HAKIMI_SINGER_SYNTH_CMD       : 外部翻唱合成命令模板（支持 {song} {mode} {output} {ref}），或填 builtin:tone 用于零依赖音频生成与投递全链路自检
  - HAKIMI_SINGER_ONEBOT_HTTP_URL : 本机回环 OneBot v11 HTTP 地址（用于异步合成完成后自动发送语音条，如 http://127.0.0.1:3000）
  - HAKIMI_SINGER_ONEBOT_TOKEN    : 可选 OneBot HTTP Bearer 鉴权 Token
"""

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import base64
import json
import math
import os
import re
import shlex
import struct
import subprocess
import threading
import time
import urllib.parse
import urllib.request
import wave
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
HOST = os.environ.get("HAKIMI_SINGER_HOST", "127.0.0.1").strip() or "127.0.0.1"
PORT = int(os.environ.get("HAKIMI_SINGER_PORT", "3199"))
CACHE_DIR = Path(os.environ.get("HAKIMI_SINGER_CACHE_DIR", str(BASE_DIR / "cache"))).resolve()
REF_VOICE = Path(os.environ.get("HAKIMI_SINGER_REF_VOICE", str(BASE_DIR / "ref_voice.wav"))).resolve()
SYNTH_CMD = os.environ.get("HAKIMI_SINGER_SYNTH_CMD", "").strip()
ONEBOT_HTTP_URL = os.environ.get("HAKIMI_SINGER_ONEBOT_HTTP_URL", "").strip()
ONEBOT_TOKEN = os.environ.get("HAKIMI_SINGER_ONEBOT_TOKEN", "").strip()
AUDIO_EXTS = {".wav", ".mp3", ".ogg", ".silk", ".amr", ".flac", ".m4a"}

STATE_LOCK = threading.Lock()
STATE = {
    "busy": False,
    "currentSong": "",
    "lastJob": None,
}


def norm_song_key(text: str) -> str:
    return re.sub(r"[\s_\-—·《》「」\"'.,，。！？!?:：()（）]+", "", str(text or "")).lower()


def list_cached_tracks():
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    tracks = []
    for p in sorted(CACHE_DIR.rglob("*")):
        if p.is_file() and p.suffix.lower() in AUDIO_EXTS:
            tracks.append(p)
    return tracks


def find_cached_track(song: str, acappella: bool):
    target = norm_song_key(song)
    if not target:
        return None
    tracks = list_cached_tracks()
    best = None
    best_score = -1
    for p in tracks:
        stem_norm = norm_song_key(p.stem)
        if not stem_norm:
            continue
        score = 0
        if stem_norm == target:
            score += 100
        elif target in stem_norm:
            score += 60
        else:
            continue
        is_acap = ("清唱" in p.stem) or ("acap" in p.stem.lower())
        if acappella and is_acap:
            score += 20
        elif not acappella and not is_acap:
            score += 10
        if score > best_score:
            best_score = score
            best = p
    return best


def parse_loopback_onebot_url(raw_url: str) -> str:
    u = str(raw_url or "").strip().rstrip("/")
    if not u:
        return ""
    parsed = urllib.parse.urlparse(u)
    if parsed.scheme not in ("http", "https"):
        return ""
    host = (parsed.hostname or "").lower()
    if host not in ("127.0.0.1", "localhost", "::1"):
        return ""
    return u


def parse_qq_session_target(session_key: str):
    sk = str(session_key or "").strip()
    m = re.match(r"^(?:qq:)?(private|group):(\d+)$", sk, re.IGNORECASE)
    if not m:
        return None, 0
    return m.group(1).lower(), int(m.group(2))


def generate_builtin_demo_wav(out_file: Path, duration_sec: float = 0.8) -> None:
    """零依赖生成标准 16kHz 单声道 16-bit PCM WAV（用于音频投递全链路自检）。"""
    out_file.parent.mkdir(parents=True, exist_ok=True)
    sample_rate = 16000
    notes = (523.25, 659.25, 783.99, 1046.50)
    total_frames = int(sample_rate * max(0.2, duration_sec))
    seg_len = max(1, total_frames // len(notes))
    with wave.open(str(out_file), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        frames = bytearray()
        for i in range(total_frames):
            freq = notes[min(len(notes) - 1, i // seg_len)]
            amp = int(12000 * math.sin(2.0 * math.pi * freq * i / sample_rate))
            frames.extend(struct.pack("<h", amp))
        wf.writeframes(bytes(frames))


def deliver_audio_to_onebot(session_key: str, audio_path: Path):
    base_url = parse_loopback_onebot_url(ONEBOT_HTTP_URL)
    if not base_url:
        return False, "未配置本机回环 HAKIMI_SINGER_ONEBOT_HTTP_URL"
    kind, target_id = parse_qq_session_target(session_key)
    if not kind or target_id <= 0:
        return False, f"无效的 QQ 会话标识: {session_key}"
    b64 = base64.b64encode(audio_path.read_bytes()).decode("ascii")
    endpoint = f"{base_url}/send_private_msg" if kind == "private" else f"{base_url}/send_group_msg"
    payload = {
        ("user_id" if kind == "private" else "group_id"): target_id,
        "message": [{"type": "record", "data": {"file": f"base64://{b64}"}}],
    }
    headers = {"Content-Type": "application/json"}
    if ONEBOT_TOKEN:
        headers["Authorization"] = f"Bearer {ONEBOT_TOKEN}"
    req = urllib.request.Request(
        endpoint,
        data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
        headers=headers,
        method="POST",
    )
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    with opener.open(req, timeout=20) as resp:
        raw = resp.read().decode("utf-8", errors="replace")
        data = json.loads(raw or "{}")
        if resp.status >= 400 or data.get("status") == "failed":
            return False, str(data.get("wording") or data.get("message") or f"HTTP {resp.status}")
    return True, ""


def run_async_synth(song: str, acappella: bool, session_key: str = "", send_to_qq: bool = False):
    started = time.time()
    mode = "acappella" if acappella else "cover"
    safe_name = re.sub(r"[^A-Za-z0-9_\u4e00-\u9fa5-]+", "_", song).strip("_") or "song"
    out_file = CACHE_DIR / f"{safe_name}_{'清唱' if acappella else '伴奏'}.wav"
    status = "failed"
    err_msg = ""
    delivered = False
    delivery_error = ""
    try:
        CACHE_DIR.mkdir(parents=True, exist_ok=True)
        if SYNTH_CMD.lower() == "builtin:tone":
            generate_builtin_demo_wav(out_file)
            status = "done"
        else:
            rendered = SYNTH_CMD.format(
                song=song,
                mode=mode,
                output=str(out_file),
                ref=str(REF_VOICE),
            )
            proc = subprocess.run(shlex.split(rendered), cwd=str(BASE_DIR), capture_output=True, text=True, timeout=300)
            if proc.returncode == 0 and out_file.exists():
                status = "done"
            else:
                err_msg = (proc.stderr or proc.stdout or f"exit {proc.returncode}").strip()[-160:]
        if status == "done" and send_to_qq and session_key:
            delivered, delivery_error = deliver_audio_to_onebot(session_key, out_file)
    except Exception as exc:
        err_msg = str(exc)
    finally:
        elapsed = round(time.time() - started, 2)
        with STATE_LOCK:
            STATE["busy"] = False
            STATE["currentSong"] = ""
            STATE["lastJob"] = {
                "song": song,
                "status": status,
                "voiceName": out_file.relative_to(CACHE_DIR).as_posix() if out_file.exists() else "",
                "delivered": delivered,
                "deliveryError": delivery_error,
                "elapsedSec": elapsed,
                "error": err_msg,
            }


class Handler(BaseHTTPRequestHandler):
    def _send_json(self, code: int, payload: dict):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, fmt, *args):
        print(f"[hakimi-singer] {fmt % args}", flush=True)

    def do_GET(self):
        if self.path.split("?", 1)[0] == "/healthz":
            tracks = list_cached_tracks()
            with STATE_LOCK:
                payload = {
                    "ok": True,
                    "refVoiceReady": REF_VOICE.is_file(),
                    "synthConfigured": bool(SYNTH_CMD),
                    "onebotDeliveryConfigured": bool(parse_loopback_onebot_url(ONEBOT_HTTP_URL)),
                    "busy": STATE["busy"],
                    "currentSong": STATE["currentSong"],
                    "cachedCount": len(tracks),
                    "cacheDir": str(CACHE_DIR),
                    "lastJob": STATE["lastJob"],
                }
            self._send_json(200, payload)
            return
        self._send_json(404, {"ok": False, "error": "not_found"})

    def do_POST(self):
        if self.path.split("?", 1)[0] != "/jobs/sing":
            self._send_json(404, {"ok": False, "error": "not_found"})
            return
        length = int(self.headers.get("Content-Length", "0") or 0)
        raw = self.rfile.read(min(length, 65536))
        try:
            body = json.loads(raw.decode("utf-8") or "{}")
        except Exception:
            self._send_json(400, {"ok": False, "error": "invalid_json"})
            return

        song = str(body.get("song") or "").strip()
        acappella = bool(body.get("acappella"))
        session_key = str(body.get("sessionKey") or "").strip()
        send_to_qq = bool(body.get("sendToQQ", False))
        if not song:
            self._send_json(400, {"ok": False, "error": "missing_song"})
            return

        hit = find_cached_track(song, acappella)
        if hit is not None:
            rel_name = hit.relative_to(CACHE_DIR).as_posix()
            sent_directly = False
            if send_to_qq and bool(body.get("sendCachedDirectly", False)) and session_key:
                sent_directly, _ = deliver_audio_to_onebot(session_key, hit)
            self._send_json(200, {
                "ok": True,
                "status": "cached",
                "voiceName": rel_name,
                "sentDirectly": sent_directly,
            })
            return

        if not SYNTH_CMD:
            self._send_json(200, {
                "ok": True,
                "status": "error",
                "error": f"缓存目录未找到《{song}》，且未配置 HAKIMI_SINGER_SYNTH_CMD 翻唱合成命令",
            })
            return

        with STATE_LOCK:
            if STATE["busy"]:
                self._send_json(200, {
                    "ok": True,
                    "status": "busy",
                    "currentSong": STATE["currentSong"],
                })
                return
            STATE["busy"] = True
            STATE["currentSong"] = song

        threading.Thread(
            target=run_async_synth,
            args=(song, acappella, session_key, send_to_qq),
            daemon=True,
        ).start()
        self._send_json(200, {"ok": True, "status": "queued", "song": song})


if __name__ == "__main__":
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    print(f"[hakimi-singer] listening on http://{HOST}:{PORT} (cache={CACHE_DIR})", flush=True)
    server.serve_forever()
