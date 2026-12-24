"""B 站链接/卡片识别、元信息获取与 yt-dlp 下载（bili_parser.py）

原作者: Unpppppppp(tob)
适配为 AGY 哈基米控制台扩展底层引擎，支持命令行 JSON 协议调用。
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import sys
import threading
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

# ── 强制直连：清空代理环境变量 ────────────────────────────────────────────────

_PROXY_ENV_KEYS = (
    "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY",
    "http_proxy", "https_proxy", "all_proxy",
)


def clear_proxy_env() -> None:
    for key in _PROXY_ENV_KEYS:
        os.environ.pop(key, None)
    os.environ["NO_PROXY"] = "*"
    os.environ["no_proxy"] = "*"


clear_proxy_env()

EXT_ROOT = Path(__file__).resolve().parent
CACHE_DIR = EXT_ROOT / ".runtime" / "cache"

_BILI_HOSTS = ("b23.tv", "bili2233.cn", "bilibili.com")
_URL_CANDIDATE_RE = re.compile(
    r"(?:https?://)?(?:[a-z0-9-]+\.)*(?:b23\.tv|bili2233\.cn|bilibili\.com)"
    r"/[^\s<>\"'`　、，。；！？）】》]+",
    re.IGNORECASE,
)
_TRAILING_PUNCT_RE = re.compile(r"[)\]}>.,;:!?，。、；：！？）】》」』\"'`]+$")
_BVID_RE = re.compile(r"(BV[0-9A-Za-z]{10})")
_AVID_RE = re.compile(r"av(\d+)", re.IGNORECASE)

_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
    ),
    "Referer": "https://www.bilibili.com/",
}


def resolve_ffmpeg(custom_path: str = "") -> str:
    cand = str(custom_path or "").strip()
    if cand and Path(cand).is_file():
        return str(Path(cand).resolve())
    found = shutil.which("ffmpeg")
    return found or ""


def _is_bili_video_url(url: str) -> bool:
    try:
        parts = urlparse(url)
    except ValueError:
        return False
    if parts.scheme not in ("http", "https"):
        return False
    host = (parts.hostname or "").lower()
    if not any(host == h or host.endswith("." + h) for h in _BILI_HOSTS):
        return False
    path = parts.path or "/"
    if host.endswith("b23.tv") or host.endswith("bili2233.cn"):
        return len(path) > 1
    return bool(re.match(r"^/(?:video|s/video)/", path, re.IGNORECASE))


def resolve_short_link(url: str, timeout: float = 10.0) -> str:
    import httpx

    if re.search(r"(b23\.tv|bili2233\.cn)/", url, re.IGNORECASE):
        try:
            with httpx.Client(headers=_HEADERS, timeout=timeout, follow_redirects=True) as client:
                resp = client.get(url)
                return str(resp.url)
        except Exception:
            return url
    return url


def extract_video_id(url: str) -> tuple[str, str]:
    parsed = urlparse(url)
    path = parsed.path or ""
    query = parse_qs(parsed.query or "")
    m = _BVID_RE.search(path)
    if m:
        return "bvid", m.group(1)
    for values in query.values():
        for v in values:
            m = _BVID_RE.search(v)
            if m:
                return "bvid", m.group(1)
            m = _AVID_RE.search(v)
            if m:
                return "aid", m.group(1)
    m = _AVID_RE.search(path)
    if m:
        return "aid", m.group(1)
    return "", ""


def fetch_video_meta(url: str, sessdata: str = "", timeout: float = 15.0) -> dict[str, Any]:
    import httpx

    result: dict[str, Any] = {
        "ok": False, "title": "", "author": "", "duration": None,
        "cover": "", "bvid": "", "aid": "", "error": "",
    }
    try:
        resolved = resolve_short_link(url, timeout=timeout)
        kind, vid = extract_video_id(resolved)
        if not vid:
            result["error"] = "未能从链接中提取 BV/av 号"
            return result
        result["bvid" if kind == "bvid" else "aid"] = vid

        headers = dict(_HEADERS)
        if sessdata:
            headers["Cookie"] = f"SESSDATA={sessdata}"
        params = {"bvid": vid} if kind == "bvid" else {"aid": vid}
        with httpx.Client(headers=headers, timeout=timeout) as client:
            resp = client.get("https://api.bilibili.com/x/web-interface/view", params=params)
            data = resp.json()
        if data.get("code") != 0:
            result["error"] = f"B 站接口返回 code={data.get('code')}: {data.get('message', '')}"
            return result
        info = data.get("data") or {}
        result.update(
            ok=True,
            title=str(info.get("title") or "").strip(),
            author=str((info.get("owner") or {}).get("name") or "").strip(),
            duration=int(info.get("duration") or 0) or None,
            cover=str(info.get("pic") or "").replace("http://", "https://", 1),
        )
        return result
    except Exception as exc:
        result["error"] = f"{type(exc).__name__}: {exc}"[:300]
        return result


def _cleanup_new_files(cache_dir: Path, before: set[Path]) -> None:
    if not cache_dir.is_dir():
        return
    after = {p for p in cache_dir.iterdir()}
    for p in after - before:
        try:
            if p.is_dir():
                shutil.rmtree(p, ignore_errors=True)
            else:
                p.unlink(missing_ok=True)
        except OSError:
            pass


def build_ytdlp_opts(cache_dir: Path, max_video_mb: float, sessdata: str = "", ffmpeg_bin: str = "") -> dict[str, Any]:
    headers = dict(_HEADERS)
    if sessdata:
        headers["Cookie"] = f"SESSDATA={sessdata}"
    opts: dict[str, Any] = {
        "quiet": True,
        "no_warnings": True,
        "noprogress": True,
        "proxy": "",
        "http_headers": headers,
        "format": "bv*+ba/b",
        "format_sort": ["res:480", "vcodec:h264", "acodec:aac"],
        "merge_output_format": "mp4",
        "outtmpl": str(cache_dir / "%(id)s_video.%(ext)s"),
        "max_filesize": int(max_video_mb * 1024 * 1024),
        "socket_timeout": 30,
        "retries": 2,
    }
    if ffmpeg_bin:
        opts["ffmpeg_location"] = ffmpeg_bin
    else:
        opts["format"] = "b[ext=mp4][vcodec^=avc1]/b"
    return opts


def download_video(
    url: str,
    max_video_mb: float,
    sessdata: str = "",
    timeout_sec: float = 150.0,
    ffmpeg_bin: str = "",
    cache_dir: Path | None = None,
) -> dict[str, Any]:
    result: dict[str, Any] = {"ok": False, "video_path": "", "size_bytes": 0, "error": ""}
    try:
        import yt_dlp
    except ImportError as exc:
        result["error"] = f"yt-dlp 未安装（请运行 pip install yt-dlp httpx）: {exc}"
        return result

    target_cache = cache_dir or CACHE_DIR
    target_cache.mkdir(parents=True, exist_ok=True)
    resolved = resolve_short_link(url)
    opts = build_ytdlp_opts(target_cache, max_video_mb, sessdata, ffmpeg_bin)
    before = {p for p in target_cache.iterdir()} if target_cache.is_dir() else set()
    error_holder: dict[str, str] = {}

    def _run() -> None:
        try:
            with yt_dlp.YoutubeDL(opts) as ydl:
                ydl.download([resolved])
        except Exception as exc:
            error_holder["err"] = f"{type(exc).__name__}: {exc}"[:300]

    worker = threading.Thread(target=_run, daemon=True)
    worker.start()
    worker.join(timeout_sec)
    if worker.is_alive():
        result["error"] = "下载超时"
        _cleanup_new_files(target_cache, before)
        return result
    if error_holder:
        result["error"] = error_holder["err"]
        _cleanup_new_files(target_cache, before)
        return result

    after = {p for p in target_cache.iterdir()} if target_cache.is_dir() else set()
    new_files = sorted(after - before)
    video_files = [p for p in new_files if p.suffix.lower() in (".mp4", ".mkv", ".webm", ".mov")]
    if not video_files:
        result["error"] = "yt-dlp 未产出视频文件（可能超过体积上限）"
        _cleanup_new_files(target_cache, before)
        return result
    video = video_files[0]
    size = video.stat().st_size
    limit = max_video_mb * 1024 * 1024
    if size <= 0 or (limit > 0 and size > limit):
        result["error"] = (
            f"视频体积 {size / 1024 / 1024:.1f}MB 超过 {max_video_mb}MB 上限"
            if size > 0 else "视频文件异常"
        )
        try:
            video.unlink(missing_ok=True)
        except OSError:
            pass
        return result
    result.update(ok=True, video_path=str(video), size_bytes=size)
    return result


def main() -> int:
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

    parser = argparse.ArgumentParser(description="bili-qq-parser CLI helper")
    parser.add_argument("--action", choices=["meta", "download", "check"], required=True)
    parser.add_argument("--url", default="")
    parser.add_argument("--max-mb", type=float, default=50.0)
    parser.add_argument("--timeout", type=float, default=150.0)
    parser.add_argument("--ffmpeg", default="")
    parser.add_argument("--cache-dir", default="")
    args = parser.parse_args()

    sessdata = str(os.environ.get("BILI_PARSER_SESSDATA", "") or "").strip()
    ffmpeg_bin = resolve_ffmpeg(args.ffmpeg)
    cache_dir = Path(args.cache_dir).resolve() if args.cache_dir else CACHE_DIR

    if args.action == "check":
        has_httpx = False
        has_ytdlp = False
        try:
            import httpx  # noqa: F401
            has_httpx = True
        except Exception:
            pass
        try:
            import yt_dlp  # noqa: F401
            has_ytdlp = True
        except Exception:
            pass
        out = {
            "ok": has_httpx and has_ytdlp,
            "python": sys.executable,
            "httpx": has_httpx,
            "yt_dlp": has_ytdlp,
            "ffmpeg": bool(ffmpeg_bin),
            "ffmpegPath": ffmpeg_bin,
        }
        print(json.dumps(out, ensure_ascii=False))
        return 0

    if args.action == "meta":
        res = fetch_video_meta(args.url, sessdata=sessdata, timeout=15.0)
        print(json.dumps(res, ensure_ascii=False))
        return 0

    if args.action == "download":
        res = download_video(
            args.url,
            max_video_mb=max(1.0, args.max_mb),
            sessdata=sessdata,
            timeout_sec=max(15.0, args.timeout),
            ffmpeg_bin=ffmpeg_bin,
            cache_dir=cache_dir,
        )
        print(json.dumps(res, ensure_ascii=False))
        return 0

    return 1


if __name__ == "__main__":
    raise SystemExit(main())
