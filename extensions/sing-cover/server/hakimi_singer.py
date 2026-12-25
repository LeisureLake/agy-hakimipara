#!/usr/bin/env python3
"""
hakimi-singer 轻量兼容本地服务 v1.0.4 (server/hakimi_singer.py)
零第三方 Python 依赖（仅使用标准库），默认严格绑定 127.0.0.1:3199。

v1.0.4 安全与可靠性加固 (#254)：
  1. 默认强制绑定本机回环 (127.0.0.1/::1)；非回环绑定必须显式开启 HAKIMI_SINGER_ALLOW_NON_LOOPBACK=1 且配置 >=16 位 HAKIMI_SINGER_AUTH_TOKEN。
  2. 支持 X-Singer-Token / Authorization: Bearer <token> 恒定时间鉴权 (hmac.compare_digest)。
  3. 优先通过宿主桥接器一次性 HMAC 签名回调 (/api/socialV2/ext-deliver-voice + X-Ext-Delivery-Ticket) 投递语音，
     完整继承宿主会话白名单、静默时段、群配额与发送链串行保护（零 OneBot 明文 Token 暴露）。
  4. 根除 SYNTH_CMD.format() 参数分裂/注入：先 shlex.split 模板再逐项字面量替换，并拦截前导 '-' 与控制字符。
  5. 缓存目录禁止符号链接穿越 + 12MB 音频体积上限 + 临时文件原子落盘 (os.replace) + 有界异步任务队列 (MAX_QUEUE=3, GET /jobs/<id>)。
"""

from collections import deque
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import base64
import hmac
import json
import math
import os
import re
import shlex
import struct
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
import wave
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
HOST = os.environ.get("HAKIMI_SINGER_HOST", "127.0.0.1").strip() or "127.0.0.1"
PORT = int(os.environ.get("HAKIMI_SINGER_PORT", "3199"))
CACHE_DIR = Path(os.environ.get("HAKIMI_SINGER_CACHE_DIR", str(BASE_DIR / "cache"))).resolve()
REF_VOICE = Path(os.environ.get("HAKIMI_SINGER_REF_VOICE", str(BASE_DIR / "ref_voice.wav"))).resolve()
SYNTH_CMD = os.environ.get("HAKIMI_SINGER_SYNTH_CMD", "").strip()
AUTH_TOKEN = os.environ.get("HAKIMI_SINGER_AUTH_TOKEN", "").strip()
ALLOW_NON_LOOPBACK = os.environ.get("HAKIMI_SINGER_ALLOW_NON_LOOPBACK", "").strip() == "1"
ALLOW_LEGACY_ONEBOT = os.environ.get("HAKIMI_SINGER_ALLOW_LEGACY_ONEBOT", "").strip() == "1"
ONEBOT_HTTP_URL = os.environ.get("HAKIMI_SINGER_ONEBOT_HTTP_URL", "").strip()
ONEBOT_TOKEN = os.environ.get("HAKIMI_SINGER_ONEBOT_TOKEN", "").strip()

AUDIO_EXTS = {".wav", ".mp3", ".ogg", ".silk", ".amr", ".flac", ".m4a"}
MAX_AUDIO_BYTES = 12 * 1024 * 1024
MAX_BODY_BYTES = 65536
MAX_QUEUE_SIZE = 3
MAX_JOBS_HISTORY = 32
LOOPBACK_HOSTS = {"127.0.0.1", "localhost", "::1"}

STATE_LOCK = threading.Condition()
JOB_QUEUE = deque()
JOBS = {}
STATE = {
    "busy": False,
    "currentSong": "",
    "currentJobId": "",
    "lastJob": None,
}
WORKER_STARTED = False


def is_loopback_host(host_str: str) -> bool:
    clean = str(host_str or "").strip().strip("[]").lower()
    return clean in LOOPBACK_HOSTS


def validate_bind_security(host_str: str = HOST, auth_tok: str = AUTH_TOKEN, allow_remote: bool = ALLOW_NON_LOOPBACK) -> None:
    if is_loopback_host(host_str):
        return
    if not allow_remote or len(auth_tok) < 16:
        raise RuntimeError(
            f"安全拦截：禁止在未开启 HAKIMI_SINGER_ALLOW_NON_LOOPBACK=1 且未配置 >=16 位 HAKIMI_SINGER_AUTH_TOKEN 时监听非回环地址 ({host_str})"
        )


def sanitize_song_name(raw_song: str) -> str:
    s = re.sub(r"[\x00-\x1f\x7f]+", " ", str(raw_song or "")).strip()
    if not s or len(s) > 80 or s.startswith("-"):
        return ""
    return s


def norm_song_key(text: str) -> str:
    return re.sub(r"[\s_\-—·《》「」\"'.,，。！？!?:：()（）]+", "", str(text or "")).lower()


def is_safe_cached_audio_file(p: Path, cache_root: Path = CACHE_DIR) -> bool:
    try:
        if p.is_symlink() or not p.is_file():
            return False
        if p.name.startswith(".") or p.suffix.lower() not in AUDIO_EXTS:
            return False
        resolved = p.resolve(strict=True)
        root_resolved = cache_root.resolve()
        if not resolved.is_relative_to(root_resolved):
            return False
        sz = resolved.stat().st_size
        return 0 < sz <= MAX_AUDIO_BYTES
    except Exception:
        return False


def list_cached_tracks():
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    tracks = []
    for p in sorted(CACHE_DIR.rglob("*")):
        if is_safe_cached_audio_file(p, CACHE_DIR):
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


def parse_loopback_http_url(raw_url: str) -> str:
    u = str(raw_url or "").strip().rstrip("/")
    if not u:
        return ""
    parsed = urllib.parse.urlparse(u)
    if parsed.scheme not in ("http", "https"):
        return ""
    host = (parsed.hostname or "").strip("[]").lower()
    if host not in LOOPBACK_HOSTS:
        return ""
    return u


def parse_qq_session_target(session_key: str):
    sk = str(session_key or "").strip()
    m = re.match(r"^(?:qq:)?(private|group):(\d+)$", sk, re.IGNORECASE)
    if not m:
        return None, 0
    return m.group(1).lower(), int(m.group(2))


def build_safe_synth_argv(template: str, *, song: str, mode: str, output: str, ref: str) -> list:
    clean_song = sanitize_song_name(song)
    if not clean_song:
        raise ValueError("非法的歌曲名称参数")
    tokens = shlex.split(str(template or ""), posix=(os.name != "nt"))
    if not tokens:
        raise ValueError("HAKIMI_SINGER_SYNTH_CMD 为空")
    replacements = {
        "{song}": clean_song,
        "{mode}": str(mode),
        "{output}": str(output),
        "{ref}": str(ref),
    }
    argv = []
    for tok in tokens:
        if tok in replacements:
            argv.append(replacements[tok])
        else:
            cur = tok
            for k, v in replacements.items():
                if k in cur:
                    cur = cur.replace(k, v)
            argv.append(cur)
    return argv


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


def read_validated_audio_base64(audio_path: Path):
    if not is_safe_cached_audio_file(audio_path, CACHE_DIR):
        return None, "音频文件超出安全目录、包含符号链接或超过 12MB 上限"
    raw = audio_path.read_bytes()
    if not raw or len(raw) > MAX_AUDIO_BYTES:
        return None, "音频文件为空或超过 12MB 上限"
    return base64.b64encode(raw).decode("ascii"), ""


def post_json_no_proxy(url: str, payload: dict, headers: dict, timeout_sec: float = 20.0):
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    body_bytes = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    last_err = ""
    for attempt in range(2):
        req = urllib.request.Request(url, data=body_bytes, headers=headers, method="POST")
        try:
            with opener.open(req, timeout=timeout_sec) as resp:
                raw = resp.read().decode("utf-8", errors="replace")
                data = json.loads(raw or "{}")
                if resp.status >= 400 or data.get("ok") is False or data.get("status") == "failed":
                    return False, str(data.get("error") or data.get("wording") or data.get("message") or f"HTTP {resp.status}")
                return True, ""
        except urllib.error.HTTPError as http_exc:
            try:
                err_body = json.loads(http_exc.read().decode("utf-8", errors="replace") or "{}")
                msg = str(err_body.get("error") or err_body.get("message") or f"HTTP {http_exc.code}")
            except Exception:
                msg = f"HTTP {http_exc.code}"
            return False, msg
        except Exception as exc:
            last_err = str(exc)
            if attempt == 0:
                time.sleep(0.35)
    return False, last_err or "请求投递网关失败"


def deliver_audio_via_host_callback(callback_url: str, delivery_ticket: str, session_key: str, song: str, audio_path: Path):
    safe_cb = parse_loopback_http_url(callback_url)
    ticket = str(delivery_ticket or "").strip()
    if not safe_cb or not ticket:
        return False, "缺少有效的宿主回环受控回调地址或签名投递票据"
    if not safe_cb.endswith("/api/socialV2/ext-deliver-voice"):
        return False, "回调路径不受信任（仅允许 /api/socialV2/ext-deliver-voice）"
    b64, read_err = read_validated_audio_base64(audio_path)
    if not b64:
        return False, read_err
    headers = {
        "Content-Type": "application/json",
        "X-Ext-Delivery-Ticket": ticket,
    }
    payload = {
        "sessionKey": session_key,
        "song": song,
        "ext": audio_path.suffix.lower(),
        "audioBase64": b64,
    }
    return post_json_no_proxy(safe_cb, payload, headers, timeout_sec=25.0)


def deliver_audio_to_legacy_onebot(session_key: str, audio_path: Path):
    if not ALLOW_LEGACY_ONEBOT:
        return False, "已默认禁用插件直连 OneBot 旁路（请通过宿主受控回调票据投递，或显式设置 HAKIMI_SINGER_ALLOW_LEGACY_ONEBOT=1）"
    base_url = parse_loopback_http_url(ONEBOT_HTTP_URL)
    if not base_url:
        return False, "未配置本机回环 HAKIMI_SINGER_ONEBOT_HTTP_URL"
    kind, target_id = parse_qq_session_target(session_key)
    if not kind or target_id <= 0:
        return False, f"无效的 QQ 会话标识: {session_key}"
    b64, read_err = read_validated_audio_base64(audio_path)
    if not b64:
        return False, read_err
    endpoint = f"{base_url}/send_private_msg" if kind == "private" else f"{base_url}/send_group_msg"
    payload = {
        ("user_id" if kind == "private" else "group_id"): target_id,
        "message": [{"type": "record", "data": {"file": f"base64://{b64}"}}],
    }
    headers = {"Content-Type": "application/json"}
    if ONEBOT_TOKEN:
        headers["Authorization"] = f"Bearer {ONEBOT_TOKEN}"
    return post_json_no_proxy(endpoint, payload, headers, timeout_sec=20.0)


def deliver_synthesized_audio(session_key: str, song: str, audio_path: Path, callback_url: str = "", delivery_ticket: str = ""):
    if callback_url and delivery_ticket:
        return deliver_audio_via_host_callback(callback_url, delivery_ticket, session_key, song, audio_path)
    return deliver_audio_to_legacy_onebot(session_key, audio_path)


def execute_single_job(job: dict) -> None:
    job_id = job["jobId"]
    song = job["song"]
    acappella = job["acappella"]
    session_key = job["sessionKey"]
    send_to_qq = job["sendToQQ"]
    callback_url = job.get("callbackUrl", "")
    delivery_ticket = job.get("deliveryTicket", "")

    started = time.time()
    mode = "acappella" if acappella else "cover"
    safe_name = re.sub(r"[^A-Za-z0-9_\u4e00-\u9fa5-]+", "_", song).strip("_") or "song"
    out_file = CACHE_DIR / f"{safe_name}_{'清唱' if acappella else '伴奏'}.wav"
    tmp_file = CACHE_DIR / f".synth-{job_id}.tmp.wav"
    status = "failed"
    err_msg = ""
    delivered = False
    delivery_error = ""

    try:
        CACHE_DIR.mkdir(parents=True, exist_ok=True)
        if SYNTH_CMD.lower() == "builtin:tone":
            generate_builtin_demo_wav(tmp_file)
            os.replace(str(tmp_file), str(out_file))
            status = "done"
        else:
            argv = build_safe_synth_argv(
                SYNTH_CMD,
                song=song,
                mode=mode,
                output=str(tmp_file),
                ref=str(REF_VOICE),
            )
            proc = subprocess.run(argv, cwd=str(BASE_DIR), capture_output=True, text=True, timeout=300, shell=False)
            if proc.returncode == 0 and tmp_file.is_file() and 44 < tmp_file.stat().st_size <= MAX_AUDIO_BYTES:
                os.replace(str(tmp_file), str(out_file))
                status = "done"
            else:
                err_msg = (proc.stderr or proc.stdout or f"exit {proc.returncode}").strip()[-160:]
    except Exception as synth_exc:
        err_msg = str(synth_exc)[:200]
    finally:
        try:
            if tmp_file.exists():
                tmp_file.unlink()
        except Exception:
            pass

    if status == "done" and send_to_qq and session_key:
        try:
            delivered, delivery_error = deliver_synthesized_audio(
                session_key, song, out_file, callback_url=callback_url, delivery_ticket=delivery_ticket
            )
        except Exception as deliv_exc:
            delivered = False
            delivery_error = str(deliv_exc)[:200]

    elapsed = round(time.time() - started, 2)
    voice_rel = out_file.relative_to(CACHE_DIR).as_posix() if is_safe_cached_audio_file(out_file, CACHE_DIR) else ""
    finished_record = {
        "jobId": job_id,
        "song": song,
        "status": status,
        "voiceName": voice_rel,
        "delivered": delivered,
        "deliveryError": delivery_error,
        "elapsedSec": elapsed,
        "error": err_msg,
    }
    with STATE_LOCK:
        JOBS[job_id] = finished_record
        while len(JOBS) > MAX_JOBS_HISTORY:
            oldest_k = next(iter(JOBS))
            if oldest_k == job_id:
                break
            JOBS.pop(oldest_k, None)
        STATE["lastJob"] = finished_record


def worker_loop() -> None:
    while True:
        with STATE_LOCK:
            while not JOB_QUEUE:
                STATE["busy"] = False
                STATE["currentSong"] = ""
                STATE["currentJobId"] = ""
                STATE_LOCK.wait()
            job = JOB_QUEUE.popleft()
            STATE["busy"] = True
            STATE["currentSong"] = job["song"]
            STATE["currentJobId"] = job["jobId"]
            if job["jobId"] in JOBS:
                JOBS[job["jobId"]]["status"] = "running"
        execute_single_job(job)


def ensure_worker_started() -> None:
    global WORKER_STARTED
    with STATE_LOCK:
        if not WORKER_STARTED:
            WORKER_STARTED = True
            threading.Thread(target=worker_loop, daemon=True).start()


def verify_request_auth(headers, expected_token: str = AUTH_TOKEN) -> bool:
    if not expected_token:
        return True
    provided = str(headers.get("X-Singer-Token") or "").strip()
    if not provided:
        auth_hdr = str(headers.get("Authorization") or "").strip()
        if auth_hdr.lower().startswith("bearer "):
            provided = auth_hdr[7:].strip()
    if not provided:
        return False
    return hmac.compare_digest(provided.encode("utf-8"), expected_token.encode("utf-8"))


class Handler(BaseHTTPRequestHandler):
    def _send_json(self, code: int, payload: dict):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, fmt, *args):
        print(f"[hakimi-singer] {fmt % args}", flush=True)

    def do_GET(self):
        route_path = self.path.split("?", 1)[0]
        if route_path == "/healthz":
            tracks = list_cached_tracks()
            with STATE_LOCK:
                payload = {
                    "ok": True,
                    "version": "1.0.4",
                    "authRequired": bool(AUTH_TOKEN),
                    "hostCallbackSupported": True,
                    "refVoiceReady": REF_VOICE.is_file(),
                    "synthConfigured": bool(SYNTH_CMD),
                    "legacyOnebotConfigured": bool(ALLOW_LEGACY_ONEBOT and parse_loopback_http_url(ONEBOT_HTTP_URL)),
                    "busy": STATE["busy"],
                    "currentSong": STATE["currentSong"],
                    "queueLength": len(JOB_QUEUE),
                    "maxQueue": MAX_QUEUE_SIZE,
                    "cachedCount": len(tracks),
                    "lastJob": STATE["lastJob"],
                }
            self._send_json(200, payload)
            return

        if route_path.startswith("/jobs/"):
            if not verify_request_auth(self.headers):
                self._send_json(401, {"ok": False, "error": "unauthorized"})
                return
            jid = route_path[len("/jobs/"):].strip()
            with STATE_LOCK:
                rec = JOBS.get(jid)
            if not rec:
                self._send_json(404, {"ok": False, "error": "job_not_found"})
                return
            self._send_json(200, {"ok": True, "job": rec})
            return

        self._send_json(404, {"ok": False, "error": "not_found"})

    def do_POST(self):
        if self.path.split("?", 1)[0] != "/jobs/sing":
            self._send_json(404, {"ok": False, "error": "not_found"})
            return
        if not verify_request_auth(self.headers):
            self._send_json(401, {"ok": False, "error": "unauthorized_singer_token"})
            return

        raw_cl = self.headers.get("Content-Length", "0")
        try:
            length = int(raw_cl or "0")
        except ValueError:
            self._send_json(400, {"ok": False, "error": "invalid_content_length"})
            return
        if length < 0:
            self._send_json(400, {"ok": False, "error": "negative_content_length"})
            return
        if length > MAX_BODY_BYTES:
            self._send_json(413, {"ok": False, "error": "payload_too_large"})
            return

        raw = self.rfile.read(length) if length > 0 else b"{}"
        try:
            body = json.loads(raw.decode("utf-8") or "{}")
            if not isinstance(body, dict):
                raise ValueError("not_object")
        except Exception:
            self._send_json(400, {"ok": False, "error": "invalid_json"})
            return

        song = sanitize_song_name(body.get("song") or "")
        acappella = bool(body.get("acappella"))
        session_key = str(body.get("sessionKey") or "").strip()
        send_to_qq = bool(body.get("sendToQQ", False))
        callback_url = str(body.get("callbackUrl") or "").strip()
        delivery_ticket = str(body.get("deliveryTicket") or "").strip()
        if not song:
            self._send_json(400, {"ok": False, "error": "missing_or_unsafe_song"})
            return

        hit = find_cached_track(song, acappella)
        if hit is not None:
            rel_name = hit.relative_to(CACHE_DIR).as_posix()
            sent_directly = False
            delivery_error = ""
            if send_to_qq and bool(body.get("sendCachedDirectly", False)) and session_key:
                sent_directly, delivery_error = deliver_synthesized_audio(
                    session_key, song, hit, callback_url=callback_url, delivery_ticket=delivery_ticket
                )
            self._send_json(200, {
                "ok": True,
                "status": "cached",
                "voiceName": rel_name,
                "sentDirectly": sent_directly,
                **({"deliveryError": delivery_error} if delivery_error else {}),
            })
            return

        if not SYNTH_CMD:
            self._send_json(200, {
                "ok": True,
                "status": "error",
                "code": "NO_SYNTH_ENGINE",
                "error": f"缓存目录未找到《{song}》，且未配置 HAKIMI_SINGER_SYNTH_CMD 翻唱合成命令",
            })
            return

        ensure_worker_started()
        job_id = uuid.uuid4().hex[:12]
        with STATE_LOCK:
            if len(JOB_QUEUE) >= MAX_QUEUE_SIZE:
                self._send_json(200, {
                    "ok": True,
                    "status": "busy",
                    "currentSong": STATE["currentSong"],
                    "queueLength": len(JOB_QUEUE),
                })
                return
            job_item = {
                "jobId": job_id,
                "song": song,
                "acappella": acappella,
                "sessionKey": session_key,
                "sendToQQ": send_to_qq,
                "callbackUrl": callback_url,
                "deliveryTicket": delivery_ticket,
            }
            JOBS[job_id] = {
                "jobId": job_id,
                "song": song,
                "status": "queued",
                "delivered": False,
            }
            JOB_QUEUE.append(job_item)
            position = len(JOB_QUEUE) + (1 if STATE["busy"] else 0)
            STATE_LOCK.notify()

        self._send_json(200, {
            "ok": True,
            "status": "queued",
            "jobId": job_id,
            "position": position,
            "song": song,
        })


if __name__ == "__main__":
    validate_bind_security()
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    ensure_worker_started()
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    print(f"[hakimi-singer v1.0.4] listening on http://{HOST}:{PORT} (auth={'on' if AUTH_TOKEN else 'off'})", flush=True)
    server.serve_forever()
