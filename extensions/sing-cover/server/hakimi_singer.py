#!/usr/bin/env python3
"""
hakimi-singer 轻量兼容本地服务 (server/hakimi_singer.py)
零第三方 Python 依赖（仅使用标准库），默认监听 127.0.0.1:3199。

支持接口：
  - GET  /healthz   : 健康检查、声纹参考就绪态与缓存曲目数
  - POST /jobs/sing : 按歌名命中本地缓存曲目（cached），或调用自定义外部合成命令异步处理（queued）

环境变量（均可选）：
  - HAKIMI_SINGER_HOST      : 监听地址（默认 127.0.0.1）
  - HAKIMI_SINGER_PORT      : 监听端口（默认 3199）
  - HAKIMI_SINGER_CACHE_DIR : 成品歌声缓存目录（默认 ./cache，支持 .wav/.mp3/.ogg/.silk）
  - HAKIMI_SINGER_REF_VOICE : 干声参考音频路径（默认 ./ref_voice.wav）
  - HAKIMI_SINGER_SYNTH_CMD : 可选外部合成命令模板（如接入 Demucs + Seed-VC），支持 {song} {mode} {output} {ref}
"""

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
import re
import shlex
import subprocess
import threading
import time
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
HOST = os.environ.get("HAKIMI_SINGER_HOST", "127.0.0.1").strip() or "127.0.0.1"
PORT = int(os.environ.get("HAKIMI_SINGER_PORT", "3199"))
CACHE_DIR = Path(os.environ.get("HAKIMI_SINGER_CACHE_DIR", str(BASE_DIR / "cache"))).resolve()
REF_VOICE = Path(os.environ.get("HAKIMI_SINGER_REF_VOICE", str(BASE_DIR / "ref_voice.wav"))).resolve()
SYNTH_CMD = os.environ.get("HAKIMI_SINGER_SYNTH_CMD", "").strip()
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


def run_async_synth(song: str, acappella: bool):
    started = time.time()
    mode = "acappella" if acappella else "cover"
    safe_name = re.sub(r"[^A-Za-z0-9_\u4e00-\u9fa5-]+", "_", song).strip("_") or "song"
    out_file = CACHE_DIR / f"{safe_name}_{'清唱' if acappella else '伴奏'}.wav"
    status = "failed"
    err_msg = ""
    try:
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
    except Exception as exc:
        err_msg = str(exc)
    finally:
        elapsed = round(time.time() - started, 1)
        with STATE_LOCK:
            STATE["busy"] = False
            STATE["currentSong"] = ""
            STATE["lastJob"] = {
                "song": song,
                "status": status,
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
        if not song:
            self._send_json(400, {"ok": False, "error": "missing_song"})
            return

        hit = find_cached_track(song, acappella)
        if hit is not None:
            rel_name = hit.relative_to(CACHE_DIR).as_posix()
            self._send_json(200, {
                "ok": True,
                "status": "cached",
                "voiceName": rel_name,
                "sentDirectly": False,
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

        threading.Thread(target=run_async_synth, args=(song, acappella), daemon=True).start()
        self._send_json(200, {"ok": True, "status": "queued", "song": song})


if __name__ == "__main__":
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    print(f"[hakimi-singer] listening on http://{HOST}:{PORT} (cache={CACHE_DIR})", flush=True)
    server.serve_forever()
