#!/usr/bin/env python3
"""6-stage studio-grade AI vocal cover pipeline for Hachioji Vocal Studio.

Stages:
  1. search_download : Local audio copy, URL download via yt-dlp, or song search
                       (Bilibili public search first, fallback to YouTube ytsearch1).
  2. separate        : Vocal / instrumental separation via audio-separator.
  3. dereverb        : Optional vocal de-echo/de-reverb via audio-separator
                       (gracefully degrades to raw vocals on failure).
  4. clip_and_pitch  : Automatic 45s chorus window selection via vocal RMS envelope
                       (aligned to breath/low-energy boundaries) + median F0 analysis
                       via praat-parselmouth (fallback librosa.pyin) for comfort-range
                       automatic pitch shifting.
  5. rvc_infer       : RVC v2 voice conversion via infer_rvc_python.BaseLoader
                       (rmvpe+, CUDA FP16, automatic 45s chunking on OOM).
  6. master_and_mix  : Studio DSP chain via Spotify pedalboard (NoiseGate, HPF,
                       vocal EQ, de-ess, air shelf, Compressor, optional VST3,
                       Reverb, Limiter) + EBU R128 loudness normalization via
                       pyloudnorm (fallback ffmpeg loudnorm) + fade-in/out +
                       MP3 export (192k, auto-128k if >18MB).
"""

from __future__ import annotations

import argparse
import datetime as dt
import gc
import inspect
import json
import math
import os
import re
import shutil
import subprocess
import sys
import tempfile
import traceback
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/128.0.0.0 Safari/537.36"
)
BVID_RE = re.compile(r"BV[0-9A-Za-z]{10}")
URL_RE = re.compile(r"^https?://", re.IGNORECASE)
ALLOWED_BROWSERS = {"edge", "chrome", "firefox", "brave", "opera", "vivaldi", "safari"}
MAX_QQ_MP3_BYTES = 18 * 1024 * 1024
DEFAULT_DEREVERB_MODEL = "UVR-DeEcho-DeReverb.pth"
TARGET_SR = 44100


def configure_stdio() -> None:
    for stream in (sys.stdout, sys.stderr):
        try:
            if hasattr(stream, "reconfigure"):
                stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass


def get_opt(job: dict[str, Any], *keys: str, default: Any = None) -> Any:
    for key in keys:
        if key in job and job[key] is not None:
            return job[key]
    return default


def to_bool(val: Any, default: bool = False) -> bool:
    if isinstance(val, bool):
        return val
    if isinstance(val, (int, float)):
        return bool(val)
    if isinstance(val, str):
        low = val.strip().lower()
        if low in ("1", "true", "yes", "on"):
            return True
        if low in ("0", "false", "no", "off"):
            return False
    return default


class ProgressReporter:
    def __init__(self, progress_file: Path | None) -> None:
        self.progress_file = progress_file

    def emit(
        self,
        stage: str,
        percent: int,
        message: str,
        extra: dict[str, Any] | None = None,
    ) -> None:
        pct = max(0, min(100, int(percent)))
        payload: dict[str, Any] = {
            "stage": stage,
            "progress": pct,
            "percent": pct,
            "message": message,
            "updatedAt": dt.datetime.now(dt.timezone.utc).isoformat(),
        }
        if extra:
            payload.update(extra)

        if self.progress_file:
            try:
                self.progress_file.parent.mkdir(parents=True, exist_ok=True)
                tmp = self.progress_file.with_suffix(self.progress_file.suffix + ".tmp")
                tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
                os.replace(tmp, self.progress_file)
            except Exception:
                pass

        sys.stdout.write("PROGRESS:" + json.dumps(payload, ensure_ascii=False) + "\n")
        sys.stdout.flush()


def cleanup_gpu_memory() -> None:
    gc.collect()
    try:
        import torch  # type: ignore

        if torch.cuda.is_available():
            torch.cuda.empty_cache()
            if hasattr(torch.cuda, "ipc_collect"):
                torch.cuda.ipc_collect()
    except Exception:
        pass


def run_cmd(
    cmd: list[str],
    cwd: Path | None = None,
    timeout: int | None = None,
    env: dict[str, str] | None = None,
) -> subprocess.CompletedProcess[str]:
    proc = subprocess.run(
        cmd,
        cwd=str(cwd) if cwd else None,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout,
        env=env,
    )
    if proc.returncode != 0:
        err_tail = (proc.stderr or proc.stdout or "").strip()[-1500:]
        raise RuntimeError(f"Command failed (exit {proc.returncode}): {cmd[0]} | {err_tail}")
    return proc


def require_ffmpeg() -> str:
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        raise RuntimeError("ffmpeg not found in PATH.")
    return ffmpeg


def probe_duration_seconds(audio_path: Path) -> float | None:
    ffprobe = shutil.which("ffprobe")
    if not ffprobe or not audio_path.is_file():
        return None
    try:
        proc = subprocess.run(
            [
                ffprobe,
                "-v",
                "error",
                "-show_entries",
                "format=duration",
                "-of",
                "default=noprint_wrappers=1:nokey=1",
                str(audio_path),
            ],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=15,
        )
        if proc.returncode == 0 and proc.stdout.strip():
            return float(proc.stdout.strip())
    except Exception:
        return None
    return None


def convert_to_standard_wav(src: Path, dst: Path, sample_rate: int = TARGET_SR, channels: int = 2) -> Path:
    ffmpeg = require_ffmpeg()
    dst.parent.mkdir(parents=True, exist_ok=True)
    run_cmd(
        [
            ffmpeg,
            "-y",
            "-i",
            str(src),
            "-vn",
            "-ar",
            str(sample_rate),
            "-ac",
            str(channels),
            "-c:a",
            "pcm_s16le",
            str(dst),
        ],
        timeout=300,
    )
    if not dst.is_file() or dst.stat().st_size == 0:
        raise RuntimeError(f"Failed to produce valid WAV file at {dst}")
    return dst


# ---------------------------------------------------------------------------
# Stage 1: Search & Download
# ---------------------------------------------------------------------------


def strip_html_tags(text: str) -> str:
    return re.sub(r"<[^>]+>", "", text).strip()


def search_bilibili_bvid(query: str) -> tuple[str, str] | None:
    """Search Bilibili public API (with HTML page fallback) and return (url, title)."""
    encoded = urllib.parse.quote(query)
    headers = {
        "User-Agent": USER_AGENT,
        "Referer": "https://search.bilibili.com/",
        "Accept": "application/json, text/plain, */*",
        "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
    }

    api_url = (
        "https://api.bilibili.com/x/web-interface/search/type"
        f"?search_type=video&keyword={encoded}&page=1"
    )
    try:
        req = urllib.request.Request(api_url, headers=headers)
        with urllib.request.urlopen(req, timeout=15) as resp:
            data = json.loads(resp.read().decode("utf-8", errors="replace"))
        if isinstance(data, dict) and data.get("code") == 0:
            results = (data.get("data") or {}).get("result") or []
            for item in results:
                bvid = str(item.get("bvid") or "").strip()
                if BVID_RE.fullmatch(bvid):
                    title = strip_html_tags(str(item.get("title") or query))
                    return f"https://www.bilibili.com/video/{bvid}", title
    except Exception:
        pass

    page_url = f"https://search.bilibili.com/all?keyword={encoded}"
    try:
        req = urllib.request.Request(
            page_url,
            headers={
                "User-Agent": USER_AGENT,
                "Accept-Language": "zh-CN,zh;q=0.9",
            },
        )
        with urllib.request.urlopen(req, timeout=15) as resp:
            html = resp.read().decode("utf-8", errors="replace")
        match = BVID_RE.search(html)
        if match:
            bvid = match.group(0)
            return f"https://www.bilibili.com/video/{bvid}", query
    except Exception:
        pass

    return None


def download_with_ytdlp(
    target: str,
    work_dir: Path,
    cookies_from_browser: str | None = None,
) -> tuple[Path, str, str]:
    out_template = str(work_dir / "raw_download.%(ext)s")
    browser = (cookies_from_browser or "").strip().lower()
    if browser not in ALLOWED_BROWSERS:
        browser = ""

    for old in work_dir.glob("raw_download.*"):
        try:
            old.unlink()
        except OSError:
            pass

    title = target
    webpage_url = target

    try:
        import yt_dlp  # type: ignore

        ydl_opts: dict[str, Any] = {
            "format": "bestaudio/best",
            "outtmpl": out_template,
            "noplaylist": True,
            "quiet": True,
            "no_warnings": True,
            "sleep_interval_requests": 1,
            "http_headers": {"User-Agent": USER_AGENT},
            "postprocessors": [
                {
                    "key": "FFmpegExtractAudio",
                    "preferredcodec": "wav",
                    "preferredquality": "0",
                }
            ],
        }
        if browser:
            ydl_opts["cookiesfrombrowser"] = (browser,)

        with yt_dlp.YoutubeDL(ydl_opts) as ydl:
            info = ydl.extract_info(target, download=True)
            if isinstance(info, dict):
                if "entries" in info and info["entries"]:
                    info = info["entries"][0]
                title = str(info.get("title") or title)
                webpage_url = str(info.get("webpage_url") or webpage_url)
    except ImportError:
        ytdlp_bin = shutil.which("yt-dlp")
        if not ytdlp_bin:
            raise RuntimeError("Neither yt_dlp Python package nor yt-dlp CLI is installed.")
        cmd = [
            ytdlp_bin,
            "--no-playlist",
            "-x",
            "--audio-format",
            "wav",
            "--user-agent",
            USER_AGENT,
            "--sleep-requests",
            "1",
            "-o",
            out_template,
        ]
        if browser:
            cmd.extend(["--cookies-from-browser", browser])
        cmd.append(target)
        run_cmd(cmd, cwd=work_dir, timeout=300)

    candidates = sorted(
        [p for p in work_dir.glob("raw_download.*") if p.is_file() and p.stat().st_size > 0],
        key=lambda p: (0 if p.suffix.lower() == ".wav" else 1, -p.stat().st_size),
    )
    if not candidates:
        raise RuntimeError(f"yt-dlp completed but no audio file was produced for '{target}'.")
    return candidates[0], title, webpage_url


def stage_search_download(
    query: str,
    search_source: str,
    cookies_from_browser: str | None,
    work_dir: Path,
    reporter: ProgressReporter,
) -> dict[str, Any]:
    reporter.emit("search_download", 5, f"准备获取歌曲：{query}")
    source_wav = work_dir / "source.wav"

    local_candidate = Path(query)
    if local_candidate.is_file():
        reporter.emit("search_download", 14, f"检测到本地音频文件：{local_candidate.name}")
        convert_to_standard_wav(local_candidate, source_wav)
        title = local_candidate.stem
        reporter.emit("search_download", 20, f"音频就绪：{title}", {"title": title, "songTitle": title})
        return {"sourceWav": source_wav, "title": title, "sourceUrl": str(local_candidate.resolve())}

    if URL_RE.match(query.strip()):
        reporter.emit("search_download", 10, "正在通过 yt-dlp 下载链接音频...")
        raw_path, title, webpage_url = download_with_ytdlp(query.strip(), work_dir, cookies_from_browser)
        convert_to_standard_wav(raw_path, source_wav)
        reporter.emit("search_download", 20, f"下载完成：{title}", {"title": title, "songTitle": title})
        return {"sourceWav": source_wav, "title": title, "sourceUrl": webpage_url}

    if search_source == "url_only":
        raise ValueError("Current searchSource is 'url_only'; please provide a direct audio URL or local path.")

    errors: list[str] = []
    order = ["youtube", "bilibili"] if search_source == "youtube_first" else ["bilibili", "youtube"]

    for provider in order:
        try:
            if provider == "bilibili":
                reporter.emit("search_download", 9, f"正在 B 站搜索：{query}")
                found = search_bilibili_bvid(query)
                if not found:
                    raise RuntimeError("Bilibili search returned no matching BV video.")
                bili_url, bili_title = found
                reporter.emit("search_download", 14, f"命中 B 站视频：{bili_title}，开始下载...")
                raw_path, dl_title, webpage_url = download_with_ytdlp(bili_url, work_dir, cookies_from_browser)
                title = dl_title if dl_title and dl_title != bili_url else bili_title
                convert_to_standard_wav(raw_path, source_wav)
                reporter.emit("search_download", 20, f"下载完成：{title}", {"title": title, "songTitle": title})
                return {"sourceWav": source_wav, "title": title, "sourceUrl": webpage_url}
            else:
                reporter.emit("search_download", 11, f"正在通过 YouTube 搜索并下载：{query}")
                raw_path, title, webpage_url = download_with_ytdlp(
                    f"ytsearch1:{query}", work_dir, cookies_from_browser
                )
                convert_to_standard_wav(raw_path, source_wav)
                reporter.emit("search_download", 20, f"下载完成：{title}", {"title": title, "songTitle": title})
                return {"sourceWav": source_wav, "title": title, "sourceUrl": webpage_url}
        except Exception as exc:
            errors.append(f"{provider}: {exc}")
            continue

    raise RuntimeError("All song search/download sources failed: " + " ; ".join(errors))


# ---------------------------------------------------------------------------
# Stage 2: Vocal / Instrumental Separation
# ---------------------------------------------------------------------------


def _run_audio_separator(
    input_wav: Path,
    model_filename: str,
    out_dir: Path,
    work_dir: Path,
) -> list[Path]:
    out_dir.mkdir(parents=True, exist_ok=True)
    for old in out_dir.iterdir():
        if old.is_file():
            try:
                old.unlink()
            except OSError:
                pass

    used_python_api = False
    try:
        from audio_separator.separator import Separator  # type: ignore

        is_roformer = "roformer" in model_filename.lower()
        sep_kwargs: dict[str, Any] = {
            "output_dir": str(out_dir),
            "output_format": "WAV",
            "use_autocast": True,
            "mdx_params": {
                "hop_length": 1024,
                "segment_size": 256,
                "overlap": 0.25,
                "batch_size": 1,
                "enable_denoise": False,
            },
            "vr_params": {
                "batch_size": 1,
                "window_size": 512,
                "aggression": 5,
                "enable_tta": False,
                "enable_post_process": False,
                "high_end_process": False,
            },
        }
        if is_roformer:
            sep_kwargs["mdxc_params"] = {
                "segment_size": 256,
                "override_model_segment_size": False,
                "batch_size": 1,
                "overlap": 4,
                "pitch_shift": 0,
            }

        sig = inspect.signature(Separator.__init__)
        valid_kwargs = {k: v for k, v in sep_kwargs.items() if k in sig.parameters}
        separator = Separator(**valid_kwargs)
        separator.load_model(model_filename=model_filename)
        separator.separate(str(input_wav))
        used_python_api = True
    except ImportError:
        pass
    finally:
        cleanup_gpu_memory()

    if not used_python_api:
        cli_bin = shutil.which("audio-separator")
        if not cli_bin:
            raise RuntimeError("audio-separator is not installed.")
        run_cmd(
            [
                cli_bin,
                str(input_wav),
                "--model_filename",
                model_filename,
                "--output_dir",
                str(out_dir),
                "--output_format",
                "WAV",
                "--mdx_batch_size",
                "1",
            ],
            cwd=work_dir,
            timeout=900,
        )

    return [
        p
        for p in out_dir.iterdir()
        if p.is_file() and p.suffix.lower() in (".wav", ".flac", ".mp3")
    ]


def find_separated_stems(audio_files: list[Path]) -> tuple[Path, Path]:
    vocals: Path | None = None
    instrumental: Path | None = None

    for f in audio_files:
        low = f.name.lower()
        if "(vocals)" in low or "vocal" in low:
            vocals = f
        elif "(instrumental)" in low or "instrumental" in low or "no_vocals" in low or "inst" in low:
            instrumental = f

    if (not vocals or not instrumental) and len(audio_files) == 2:
        if not vocals:
            vocals = audio_files[0] if audio_files[0] != instrumental else audio_files[1]
        if not instrumental:
            instrumental = audio_files[1] if audio_files[1] != vocals else audio_files[0]

    if not vocals or not instrumental:
        names = [p.name for p in audio_files]
        raise RuntimeError(f"audio-separator did not produce both vocal and instrumental stems. Found: {names}")
    return vocals, instrumental


def stage_separate(
    source_wav: Path,
    separator_model: str,
    work_dir: Path,
    reporter: ProgressReporter,
) -> tuple[Path, Path]:
    reporter.emit("separate", 24, f"正在分离人声与伴奏（模型：{separator_model}）...")
    sep_dir = work_dir / "stems"
    files = _run_audio_separator(source_wav, separator_model, sep_dir, work_dir)
    raw_vocals, raw_inst = find_separated_stems(files)

    vocals_wav = work_dir / "vocals.wav"
    inst_wav = work_dir / "instrumental.wav"
    convert_to_standard_wav(raw_vocals, vocals_wav)
    convert_to_standard_wav(raw_inst, inst_wav)
    cleanup_gpu_memory()

    reporter.emit("separate", 40, "人声与伴奏分离完成。")
    return vocals_wav, inst_wav


# ---------------------------------------------------------------------------
# Stage 3: Vocal De-Reverb / De-Echo (Optional, Graceful Fallback)
# ---------------------------------------------------------------------------


def pick_dry_vocal_stem(audio_files: list[Path]) -> Path | None:
    if not audio_files:
        return None
    for f in audio_files:
        low = f.name.lower()
        if (
            "no reverb" in low
            or "no_reverb" in low
            or "noreverb" in low
            or "no echo" in low
            or "no_echo" in low
            or "dry" in low
        ):
            return f
    for f in audio_files:
        low = f.name.lower()
        if "reverb" not in low and "echo" not in low:
            return f
    return audio_files[0]


def stage_dereverb(
    vocals_wav: Path,
    enable_dereverb: bool,
    dereverb_model: str,
    work_dir: Path,
    reporter: ProgressReporter,
) -> tuple[Path, bool]:
    vocals_dry = work_dir / "vocals_dry.wav"
    if not enable_dereverb:
        shutil.copy2(vocals_wav, vocals_dry)
        reporter.emit("dereverb", 54, "已跳过去混响步骤，沿用干声。")
        return vocals_dry, False

    reporter.emit("dereverb", 44, f"正在去除原唱残余混响与回声（{dereverb_model}）...")
    dereverb_dir = work_dir / "dereverb"
    try:
        files = _run_audio_separator(vocals_wav, dereverb_model, dereverb_dir, work_dir)
        dry_candidate = pick_dry_vocal_stem(files)
        if not dry_candidate:
            raise RuntimeError("De-reverb produced no output stem.")
        convert_to_standard_wav(dry_candidate, vocals_dry)
        cleanup_gpu_memory()
        reporter.emit("dereverb", 54, "原唱去混响完成，获得干净人声。")
        return vocals_dry, True
    except Exception as exc:
        cleanup_gpu_memory()
        shutil.copy2(vocals_wav, vocals_dry)
        reporter.emit("dereverb", 54, f"去混响降级跳过（{str(exc)[:80]}），继续主流程。")
        return vocals_dry, False


# ---------------------------------------------------------------------------
# Stage 4: Chorus Clipping & Comfort-Range Pitch Detection
# ---------------------------------------------------------------------------


def prepare_clean_vc_input(src_wav: Path, dst_wav: Path, target_peak_db: float = -3.0) -> Path:
    """Anti-distortion Guard #1: 80Hz HPF + gentle noise gate + -3.0 dBFS peak headroom."""
    import numpy as np  # type: ignore
    import soundfile as sf  # type: ignore

    data, sr = sf.read(str(src_wav), dtype="float32", always_2d=True)
    if data.shape[1] == 1:
        data = np.repeat(data, 2, axis=1)

    try:
        from pedalboard import HighpassFilter, NoiseGate, Pedalboard  # type: ignore

        clean_board = Pedalboard(
            [
                HighpassFilter(cutoff_frequency_hz=80.0),
                NoiseGate(threshold_db=-48.0, ratio=2.0, release_ms=100.0),
            ]
        )
        data = clean_board(data.T, sr).T.astype(np.float32)
    except Exception:
        pass

    peak = float(np.max(np.abs(data))) if data.size else 0.0
    target_lin = float(10.0 ** (target_peak_db / 20.0))  # -3.0 dBFS ~= 0.7079
    if peak > 1e-6:
        data = data * (target_lin / peak)
    data = np.clip(data, -0.95, 0.95).astype(np.float32)

    dst_wav.parent.mkdir(parents=True, exist_ok=True)
    sf.write(str(dst_wav), data, sr, subtype="PCM_16")
    return dst_wav


def clean_f0_octave_jumps(
    f0_arr: Any,
    max_jump_semitones: float = 7.0,
    median_win: int = 5,
) -> Any:
    """Anti-distortion Guard #2: remove single-frame >7 semitone octave glitches & apply 3-5 frame median."""
    import numpy as np  # type: ignore

    arr = np.asarray(f0_arr, dtype=np.float64).copy()
    n = len(arr)
    if n < 5:
        return arr

    # Pass 1: fix isolated >max_jump_semitones spikes against local voiced median
    voiced_idx = np.where(arr > 0.0)[0]
    if len(voiced_idx) >= 5:
        half = max(1, median_win // 2)
        for pos in range(1, len(voiced_idx) - 1):
            i = voiced_idx[pos]
            prev_f = arr[voiced_idx[pos - 1]]
            cur_f = arr[i]
            if prev_f <= 0 or cur_f <= 0:
                continue
            jump = abs(12.0 * math.log2(cur_f / prev_f))
            if jump > max_jump_semitones:
                lo = max(0, pos - half)
                hi = min(len(voiced_idx), pos + half + 1)
                neigh = [arr[voiced_idx[k]] for k in range(lo, hi) if k != pos and arr[voiced_idx[k]] > 0]
                if neigh:
                    arr[i] = float(np.median(neigh))

    # Pass 2: gentle 3-5 frame median filter on contiguous voiced segments (preserves 5-6Hz vibrato)
    half = max(1, min(2, median_win // 2))
    out = arr.copy()
    idx = 0
    while idx < n:
        if arr[idx] <= 0.0:
            idx += 1
            continue
        end = idx
        while end < n and arr[end] > 0.0:
            end += 1
        if end - idx >= 3:
            for k in range(idx, end):
                lo = max(idx, k - half)
                hi = min(end, k + half + 1)
                out[k] = float(np.median(arr[lo:hi]))
        idx = end
    return out


def soft_clip_tanh(audio: Any, drive: float = 1.15) -> Any:
    """Anti-distortion Guard #4: gentle tanh soft-clipper before true-peak Limiter."""
    import numpy as np  # type: ignore

    norm = float(math.tanh(drive))
    if norm <= 1e-6:
        return audio
    return (np.tanh(audio * drive) / norm).astype(np.float32)


def find_chorus_window(
    vocals_wav: Path,
    clip_duration_sec: float,
) -> tuple[float, float, float, bool]:
    """Find the most vocally energetic chorus window aligned to breath/low-energy boundaries.

    When `clip_duration_sec <= 0` (adaptive mode), selects an organic 20~38s vocal phrase
    window ending on a natural breath/silence valley instead of forcing a rigid 45s cut.
    """
    import numpy as np  # type: ignore
    import soundfile as sf  # type: ignore

    audio, sr = sf.read(str(vocals_wav), dtype="float32", always_2d=True)
    total_sec = len(audio) / float(sr)
    adaptive = clip_duration_sec <= 0.0

    if adaptive:
        if total_sec <= 38.5:
            return 0.0, round(total_sec, 2), round(total_sec, 2), True
        target_dur = 28.0
    else:
        if total_sec <= clip_duration_sec + 1.0:
            return 0.0, round(total_sec, 2), round(total_sec, 2), False
        target_dur = float(clip_duration_sec)

    mono = np.mean(audio, axis=1)
    hop_sec = 0.1
    hop = max(1, int(sr * hop_sec))
    n_frames = len(mono) // hop
    if n_frames < 10:
        return 0.0, round(min(total_sec, target_dur), 2), round(total_sec, 2), adaptive

    trimmed = mono[: n_frames * hop].reshape(n_frames, hop)
    rms = np.sqrt(np.mean(trimmed * trimmed, axis=1) + 1e-12)

    win_frames = max(1, int(round(target_dur / hop_sec)))
    if win_frames >= n_frames:
        return 0.0, round(total_sec, 2), round(total_sec, 2), adaptive

    margin = int(n_frames * 0.05)
    start_min = margin if (n_frames - 2 * margin) > win_frames else 0
    start_max = (n_frames - margin - win_frames) if (n_frames - 2 * margin) > win_frames else (n_frames - win_frames)

    noise_floor = float(np.percentile(rms, 25)) * 1.8 + 1e-4
    active = (rms > noise_floor).astype(np.float32)

    csum_rms = np.concatenate([[0.0], np.cumsum(rms)])
    csum_act = np.concatenate([[0.0], np.cumsum(active)])

    best_idx = start_min
    best_score = -1.0
    for idx in range(start_min, start_max + 1):
        end_idx = idx + win_frames
        mean_rms = float(csum_rms[end_idx] - csum_rms[idx]) / win_frames
        act_ratio = float(csum_act[end_idx] - csum_act[idx]) / win_frames
        score = mean_rms * (0.5 + 0.5 * act_ratio)
        if score > best_score:
            best_score = score
            best_idx = idx

    if adaptive:
        # Adaptive 20~38s natural phrase alignment on true breath/silence valleys
        s_lo = max(0, best_idx - int(round(4.0 / hop_sec)))
        s_hi = min(n_frames - int(round(20.0 / hop_sec)), best_idx + int(round(2.5 / hop_sec)))
        snapped_start = s_lo + int(np.argmin(rms[s_lo : s_hi + 1])) if s_hi > s_lo else best_idx

        e_min = min(n_frames - 1, snapped_start + int(round(20.0 / hop_sec)))
        e_max = min(n_frames - 1, snapped_start + int(round(38.0 / hop_sec)))
        if e_max > e_min:
            # Prefer deep low-energy silence valleys near the sweet-spot 26~34s range
            seg_rms = rms[e_min : e_max + 1]
            durs = (np.arange(e_min, e_max + 1) - snapped_start) * hop_sec
            # Gentle quadratic preference toward 30s while letting real silence valleys win strongly
            rms_norm = seg_rms / (float(np.percentile(rms, 80)) + 1e-6)
            dur_penalty = 0.06 * ((durs - 30.0) / 10.0) ** 2
            snapped_end = e_min + int(np.argmin(rms_norm + dur_penalty))
        else:
            snapped_end = e_max
    else:
        snap_radius = int(round(1.5 / hop_sec))
        s_lo = max(0, best_idx - snap_radius)
        s_hi = min(n_frames - win_frames, best_idx + snap_radius)
        snapped_start = s_lo + int(np.argmin(rms[s_lo : s_hi + 1])) if s_hi > s_lo else best_idx

        raw_end = min(n_frames - 1, snapped_start + win_frames)
        e_lo = max(snapped_start + int(win_frames * 0.85), raw_end - snap_radius)
        e_hi = min(n_frames - 1, raw_end + snap_radius)
        snapped_end = e_lo + int(np.argmin(rms[e_lo : e_hi + 1])) if e_hi > e_lo else raw_end

    start_sec = round(snapped_start * hop_sec, 2)
    end_sec = round(min(total_sec, snapped_end * hop_sec), 2)
    if end_sec - start_sec < 5.0:
        end_sec = round(min(total_sec, start_sec + max(20.0, target_dur)), 2)
    return start_sec, end_sec, round(total_sec, 2), adaptive


def slice_wav_file(src: Path, dst: Path, start_sec: float, end_sec: float) -> Path:
    ffmpeg = require_ffmpeg()
    duration = max(1.0, end_sec - start_sec)
    run_cmd(
        [
            ffmpeg,
            "-y",
            "-ss",
            f"{start_sec:.3f}",
            "-t",
            f"{duration:.3f}",
            "-i",
            str(src),
            "-ar",
            str(TARGET_SR),
            "-ac",
            "2",
            "-c:a",
            "pcm_s16le",
            str(dst),
        ],
        timeout=180,
    )
    return dst


def estimate_median_f0_hz(vocals_wav: Path) -> tuple[float | None, str]:
    """Estimate voiced median fundamental frequency (Hz) via Praat Parselmouth or librosa.pyin."""
    import numpy as np  # type: ignore

    # 1) Primary: praat-parselmouth (fast and accurate for singing voice + octave-jump cleaned)
    try:
        import parselmouth  # type: ignore

        snd = parselmouth.Sound(str(vocals_wav))
        pitch_obj = snd.to_pitch(time_step=0.02, pitch_floor=65.0, pitch_ceiling=1100.0)
        f0_vals = pitch_obj.selected_array["frequency"]
        f0_clean = clean_f0_octave_jumps(f0_vals, max_jump_semitones=7.0, median_win=5)
        voiced = f0_clean[(f0_clean >= 65.0) & (f0_clean <= 1100.0)]
        if len(voiced) >= 10:
            return round(float(np.median(voiced)), 2), "parselmouth"
    except Exception:
        pass

    # 2) Fallback: librosa.pyin
    try:
        import librosa  # type: ignore

        y, sr = librosa.load(str(vocals_wav), sr=22050, mono=True)
        # Analyze up to 60s to keep fallback fast
        if len(y) > sr * 60:
            y = y[: sr * 60]
        f0, _, _ = librosa.pyin(y, fmin=65.0, fmax=1100.0, sr=sr)
        if f0 is not None:
            voiced = f0[np.isfinite(f0) & (f0 >= 65.0) & (f0 <= 1100.0)]
            if len(voiced) >= 10:
                return round(float(np.median(voiced)), 2), "librosa_pyin"
    except Exception:
        pass

    return None, "none"


def compute_comfort_pitch_shift(
    median_f0_hz: float | None,
    comfort_mode: str,
    target_f0_hz: float,
    manual_pitch: int,
    pitch_override: int | None,
) -> tuple[int, str]:
    """Compute natural semitone shift into the voice card's comfort range."""
    if pitch_override is not None:
        clamped = max(-24, min(24, int(pitch_override)))
        return clamped, f"手动指定移调 {clamped:+d} 半音"

    mode = (comfort_mode or "auto_high").strip().lower()
    if mode == "manual" or median_f0_hz is None or median_f0_hz <= 0:
        clamped = max(-24, min(24, int(manual_pitch)))
        return clamped, f"使用预设移调 {clamped:+d} 半音"

    effective_target = target_f0_hz if target_f0_hz > 80.0 else (520.0 if mode == "auto_high" else 390.0)
    if mode == "auto_mid" and target_f0_hz == 520.0:
        effective_target = 390.0

    raw_shift = 12.0 * math.log2(effective_target / median_f0_hz)

    # Prefer full octave (+12) for clearly low male vocals, smooth semitones otherwise
    if raw_shift >= 9.0:
        chosen = 12
    elif raw_shift <= -9.0:
        chosen = -12
    elif abs(raw_shift) <= 2.0:
        chosen = 0
    else:
        chosen = int(round(raw_shift))

    # Clamp auto shift to natural singing bounds (never force uncomfortably low singing)
    if mode == "auto_high":
        chosen = max(-4, min(12, chosen))
    else:
        chosen = max(-6, min(12, chosen))

    reason = (
        f"原唱中位音高 {median_f0_hz:.0f}Hz -> 目标舒适区 {effective_target:.0f}Hz，"
        f"自动移调 {chosen:+d} 半音"
    )
    return chosen, reason


def stage_clip_and_pitch(
    vocals_dry: Path,
    instrumental_wav: Path,
    clip_mode: str,
    clip_duration_sec: float,
    comfort_pitch_mode: str,
    target_f0_hz: float,
    manual_pitch: int,
    pitch_override: int | None,
    work_dir: Path,
    reporter: ProgressReporter,
) -> dict[str, Any]:
    reporter.emit("clip_and_pitch", 56, "正在分析副歌高能区间与原唱音域...")
    vocals_clip = work_dir / "vocals_clip.wav"
    inst_clip = work_dir / "inst_clip.wav"

    clipped = False
    adaptive_clip = clip_duration_sec <= 0.0
    clip_start = 0.0
    clip_end = probe_duration_seconds(vocals_dry) or 0.0
    total_dur = clip_end

    if (clip_mode or "chorus").strip().lower() == "chorus":
        clip_start, clip_end, total_dur, adaptive_clip = find_chorus_window(vocals_dry, clip_duration_sec)
        actual_len = round(clip_end - clip_start, 2)
        if total_dur > actual_len + 1.0:
            slice_wav_file(vocals_dry, vocals_clip, clip_start, clip_end)
            slice_wav_file(instrumental_wav, inst_clip, clip_start, clip_end)
            clipped = True
            mode_tag = "自适应乐句副歌" if adaptive_clip else "副歌高能片段"
            reporter.emit(
                "clip_and_pitch",
                60,
                f"已锁定{mode_tag}：{clip_start:.1f}s ~ {clip_end:.1f}s（实际 {actual_len:.1f}s，对齐自然换气边界）",
            )
        else:
            shutil.copy2(vocals_dry, vocals_clip)
            shutil.copy2(instrumental_wav, inst_clip)
    else:
        shutil.copy2(vocals_dry, vocals_clip)
        shutil.copy2(instrumental_wav, inst_clip)

    # Anti-distortion Guard #1: pre-clean vocals before pitch estimation and VC (-3dBFS + 80Hz HPF + gate)
    vocals_prepped = work_dir / "vocals_vc_ready.wav"
    prepare_clean_vc_input(vocals_clip, vocals_prepped, target_peak_db=-6.0)

    median_f0, f0_engine = estimate_median_f0_hz(vocals_prepped)
    applied_pitch, pitch_reason = compute_comfort_pitch_shift(
        median_f0_hz=median_f0,
        comfort_mode=comfort_pitch_mode,
        target_f0_hz=target_f0_hz,
        manual_pitch=manual_pitch,
        pitch_override=pitch_override,
    )

    clip_actual_dur = round(max(0.0, clip_end - clip_start), 2)
    reporter.emit(
        "clip_and_pitch",
        66,
        pitch_reason,
        {
            "detectedF0Hz": median_f0,
            "appliedPitch": applied_pitch,
            "clipped": clipped,
            "adaptiveClip": adaptive_clip,
            "clipStartSec": clip_start,
            "clipEndSec": clip_end,
            "clipActualDurSec": clip_actual_dur,
        },
    )
    return {
        "vocalsWav": vocals_prepped,
        "instWav": inst_clip,
        "clipped": clipped,
        "adaptiveClip": adaptive_clip,
        "clipStartSec": clip_start,
        "clipEndSec": clip_end,
        "clipActualDurSec": clip_actual_dur,
        "detectedF0Hz": median_f0,
        "f0Engine": f0_engine,
        "appliedPitch": applied_pitch,
        "pitchReason": pitch_reason,
    }


# ---------------------------------------------------------------------------
# Stage 5: RVC v2 Voice Conversion
# ---------------------------------------------------------------------------


def _resolve_pretrained_rmvpe(model_pth: Path, explicit_path: str | None = None) -> str | None:
    """Locate (or allocate) pretrained/rmvpe.pt under runtimeDir so it downloads once and never pollutes cwd."""
    if explicit_path:
        p = Path(explicit_path)
        p.parent.mkdir(parents=True, exist_ok=True)
        return str(p.resolve())
    resolved = model_pth.resolve()
    for parent in list(resolved.parents)[:4]:
        candidate = parent / "pretrained" / "rmvpe.pt"
        if candidate.is_file():
            return str(candidate)
    # Allocate under <runtimeDir>/pretrained/rmvpe.pt when model sits inside .../models/<slug>/<file>.pth
    for parent in list(resolved.parents)[:3]:
        if parent.name.lower() == "models":
            pretrained_dir = parent.parent / "pretrained"
            pretrained_dir.mkdir(parents=True, exist_ok=True)
            return str(pretrained_dir / "rmvpe.pt")
    return None


def _infer_infer_rvc_python(
    vocals_wav: Path,
    out_wav: Path,
    model_pth: Path,
    model_index: Path | None,
    pitch: int,
    f0_method: str,
    index_rate: float,
    protect: float,
    rmvpe_path: str | None = None,
) -> bool:
    try:
        from infer_rvc_python import BaseLoader  # type: ignore
    except ImportError:
        return False

    import torch  # type: ignore

    only_cpu = not bool(torch.cuda.is_available())
    resolved_rmvpe = _resolve_pretrained_rmvpe(model_pth, rmvpe_path)
    converter = BaseLoader(
        only_cpu=only_cpu,
        hubert_path=None,
        rmvpe_path=resolved_rmvpe,
    )
    try:
        tag = "hachioji_vocal"
        pitch_algo = "rmvpe+" if f0_method.lower() in ("rmvpe", "rmvpe+") else f0_method
        has_index = bool(model_index and model_index.is_file())
        converter.apply_conf(
            tag=tag,
            file_model=str(model_pth),
            pitch_algo=pitch_algo,
            pitch_lvl=int(pitch),
            file_index=str(model_index) if has_index else "",
            index_influence=float(index_rate) if has_index else 0.0,
            respiration_median_filtering=3,
            envelope_ratio=0.25,
            consonant_breath_protection=float(protect),
            resample_sr=0,
        )
        out_files = converter(
            audio_files=[str(vocals_wav)],
            tag_list=[tag],
            overwrite=False,
            parallel_workers=1,
            type_output="wav",
            show_progress=False,
        )
        if not out_files:
            raise RuntimeError("infer_rvc_python returned an empty output list.")
        generated = Path(str(out_files[0]))
        if not generated.is_file() or generated.stat().st_size == 0:
            raise RuntimeError(f"infer_rvc_python output file missing or empty: {generated}")
        if generated.resolve() != out_wav.resolve():
            shutil.copy2(generated, out_wav)
            try:
                generated.unlink()
            except OSError:
                pass
        return out_wav.is_file() and out_wav.stat().st_size > 0
    finally:
        if hasattr(converter, "unload_models"):
            try:
                converter.unload_models()
            except Exception:
                pass


def _infer_rvc_python(
    vocals_wav: Path,
    out_wav: Path,
    model_pth: Path,
    model_index: Path | None,
    pitch: int,
    f0_method: str,
    index_rate: float,
    protect: float,
) -> bool:
    try:
        from rvc_python.infer import RVCInference  # type: ignore
    except ImportError:
        return False

    import torch  # type: ignore

    device = "cuda:0" if torch.cuda.is_available() else "cpu"
    rvc = RVCInference(device=device)
    load_sig = inspect.signature(rvc.load_model)
    if "index_path" in load_sig.parameters and model_index and model_index.is_file():
        rvc.load_model(str(model_pth), index_path=str(model_index))
    else:
        rvc.load_model(str(model_pth))

    param_kwargs: dict[str, Any] = {
        "f0method": f0_method,
        "f0up_key": int(pitch),
        "index_rate": float(index_rate) if (model_index and model_index.is_file()) else 0.0,
        "filter_radius": 3,
        "resample_sr": 0,
        "rms_mix_rate": 0.25,
        "protect": float(protect),
    }
    if hasattr(rvc, "set_params"):
        set_sig = inspect.signature(rvc.set_params)
        rvc.set_params(**{k: v for k, v in param_kwargs.items() if k in set_sig.parameters})
        if model_index and model_index.is_file() and hasattr(rvc, "index_path"):
            setattr(rvc, "index_path", str(model_index))
        rvc.infer_file(str(vocals_wav), str(out_wav))
    else:
        infer_sig = inspect.signature(rvc.infer_file)
        rvc.infer_file(
            str(vocals_wav),
            str(out_wav),
            **{k: v for k, v in param_kwargs.items() if k in infer_sig.parameters},
        )
    return out_wav.is_file() and out_wav.stat().st_size > 0


def run_single_rvc_pass(
    vocals_wav: Path,
    out_wav: Path,
    model_pth: Path,
    model_index: Path | None,
    pitch: int,
    f0_method: str,
    index_rate: float,
    protect: float,
    rmvpe_path: str | None = None,
) -> str:
    backends = [
        ("infer_rvc_python", lambda **kw: _infer_infer_rvc_python(rmvpe_path=rmvpe_path, **kw)),
        ("rvc_python", _infer_rvc_python),
    ]
    errors: list[str] = []
    for name, fn in backends:
        try:
            ran = fn(
                vocals_wav=vocals_wav,
                out_wav=out_wav,
                model_pth=model_pth,
                model_index=model_index,
                pitch=pitch,
                f0_method=f0_method,
                index_rate=index_rate,
                protect=protect,
            )
            if ran and out_wav.is_file() and out_wav.stat().st_size > 0:
                return name
        except Exception as exc:
            errors.append(f"{name}: {exc}")
            cleanup_gpu_memory()

    detail = " ; ".join(errors) if errors else "No supported RVC v2 backend installed."
    raise RuntimeError(f"RVC inference failed: {detail}")


def run_chunked_rvc_pass(
    vocals_wav: Path,
    out_wav: Path,
    model_pth: Path,
    model_index: Path | None,
    pitch: int,
    f0_method: str,
    index_rate: float,
    protect: float,
    work_dir: Path,
    reporter: ProgressReporter,
    chunk_seconds: int = 45,
    rmvpe_path: str | None = None,
) -> str:
    ffmpeg = require_ffmpeg()
    chunks_dir = work_dir / "rvc_chunks"
    chunks_dir.mkdir(parents=True, exist_ok=True)
    in_pattern = str(chunks_dir / "in_%03d.wav")
    run_cmd(
        [
            ffmpeg,
            "-y",
            "-i",
            str(vocals_wav),
            "-f",
            "segment",
            "-segment_time",
            str(chunk_seconds),
            "-c",
            "copy",
            in_pattern,
        ],
        timeout=180,
    )
    in_chunks = sorted(chunks_dir.glob("in_*.wav"))
    if not in_chunks:
        raise RuntimeError("Failed to segment vocals for chunked RVC inference.")

    out_chunks: list[Path] = []
    backend_used = "unknown"
    total = len(in_chunks)
    for idx, chunk_in in enumerate(in_chunks, start=1):
        pct = 72 + int((idx / total) * 12)
        reporter.emit("rvc_infer", pct, f"分片换声进度 {idx}/{total}...")
        chunk_out = chunks_dir / f"out_{idx:03d}.wav"
        backend_used = run_single_rvc_pass(
            vocals_wav=chunk_in,
            out_wav=chunk_out,
            model_pth=model_pth,
            model_index=model_index,
            pitch=pitch,
            f0_method=f0_method,
            index_rate=index_rate,
            protect=protect,
            rmvpe_path=rmvpe_path,
        )
        out_chunks.append(chunk_out)
        cleanup_gpu_memory()

    concat_list = chunks_dir / "concat.txt"
    concat_lines = [f"file '{p.resolve().as_posix()}'" for p in out_chunks]
    concat_list.write_text("\n".join(concat_lines) + "\n", encoding="utf-8")

    run_cmd(
        [
            ffmpeg,
            "-y",
            "-f",
            "concat",
            "-safe",
            "0",
            "-i",
            str(concat_list),
            "-ar",
            str(TARGET_SR),
            "-ac",
            "2",
            "-c:a",
            "pcm_s16le",
            str(out_wav),
        ],
        timeout=180,
    )
    return backend_used


def stage_rvc_infer(
    vocals_wav: Path,
    model_pth: Path,
    model_index: Path | None,
    pitch: int,
    f0_method: str,
    index_rate: float,
    protect: float,
    work_dir: Path,
    reporter: ProgressReporter,
    rmvpe_path: str | None = None,
) -> tuple[Path, str]:
    if not model_pth.is_file():
        raise FileNotFoundError(f"RVC model .pth not found: {model_pth}")

    reporter.emit(
        "rvc_infer",
        68,
        f"正在进行 AI 歌姬换声（音色：{model_pth.stem}，移调：{pitch:+d} 半音）...",
    )
    rvc_raw = work_dir / "rvc_vocals_raw.wav"
    rvc_wav = work_dir / "rvc_vocals.wav"

    try:
        backend = run_single_rvc_pass(
            vocals_wav=vocals_wav,
            out_wav=rvc_raw,
            model_pth=model_pth,
            model_index=model_index,
            pitch=pitch,
            f0_method=f0_method,
            index_rate=index_rate,
            protect=protect,
            rmvpe_path=rmvpe_path,
        )
    except RuntimeError as first_err:
        if "out of memory" not in str(first_err).lower() and "cuda" not in str(first_err).lower():
            raise
        reporter.emit("rvc_infer", 72, "显存吃紧，切换至 45 秒分片推理模式...")
        cleanup_gpu_memory()
        backend = run_chunked_rvc_pass(
            vocals_wav=vocals_wav,
            out_wav=rvc_raw,
            model_pth=model_pth,
            model_index=model_index,
            pitch=pitch,
            f0_method=f0_method,
            index_rate=index_rate,
            protect=protect,
            work_dir=work_dir,
            reporter=reporter,
            rmvpe_path=rmvpe_path,
        )

    convert_to_standard_wav(rvc_raw, rvc_wav)
    cleanup_gpu_memory()
    reporter.emit("rvc_infer", 86, f"AI 换声完成（引擎：{backend}）。")
    return rvc_wav, backend


# ---------------------------------------------------------------------------
# Stage 6: Studio Mastering (Spotify Pedalboard + pyloudnorm) & Mix Export
# ---------------------------------------------------------------------------


def db_to_linear(db: float) -> float:
    return float(10.0 ** (db / 20.0))


def apply_fade_in_out(audio: Any, sr: int, fade_sec: float = 0.3) -> Any:
    import numpy as np  # type: ignore

    n_samples = audio.shape[0]
    fade_samples = min(int(sr * fade_sec), n_samples // 4)
    if fade_samples <= 1:
        return audio
    out = audio.copy()
    t = np.linspace(0.0, 1.0, fade_samples, dtype=np.float32)
    # Smooth cosine fade curve
    fade_in = 0.5 * (1.0 - np.cos(np.pi * t))[:, None]
    fade_out = fade_in[::-1]
    out[:fade_samples] *= fade_in
    out[-fade_samples:] *= fade_out
    return out


def normalize_lufs_array(audio: Any, sr: int, target_lufs: float) -> tuple[Any, float | None, str]:
    """Normalize stereo float32 audio (samples, channels) to target LUFS via pyloudnorm."""
    import numpy as np  # type: ignore

    try:
        import pyloudnorm as pyln  # type: ignore

        meter = pyln.Meter(sr)
        measured = float(meter.integrated_loudness(audio))
        if math.isfinite(measured) and measured > -70.0:
            normalized = pyln.normalize.loudness(audio, measured, target_lufs)
            peak = float(np.max(np.abs(normalized))) if normalized.size else 0.0
            ceiling = db_to_linear(-1.0)
            if peak > ceiling and peak > 0:
                normalized = normalized * (ceiling / peak)
            return normalized.astype(np.float32), round(measured, 2), "pyloudnorm"
    except Exception:
        pass
    return audio.astype(np.float32), None, "ffmpeg_fallback"


def encode_wav_to_mp3(
    master_wav: Path,
    output_mp3: Path,
    bitrate: str,
    title: str,
    apply_ffmpeg_loudnorm: bool,
    target_lufs: float,
) -> Path:
    ffmpeg = require_ffmpeg()
    output_mp3.parent.mkdir(parents=True, exist_ok=True)
    tmp_mp3 = output_mp3.with_suffix(".tmp.mp3")

    cmd = [ffmpeg, "-y", "-i", str(master_wav)]
    if apply_ffmpeg_loudnorm:
        cmd.extend(["-af", f"loudnorm=I={target_lufs:.1f}:TP=-1.5:LRA=11"])
    cmd.extend(
        [
            "-ar",
            str(TARGET_SR),
            "-ac",
            "2",
            "-c:a",
            "libmp3lame",
            "-b:a",
            bitrate,
            "-metadata",
            f"title={title} (Hachioji AI Cover)",
            "-metadata",
            "comment=Generated by Hachioji Vocal Studio (Unofficial AI Cover, Non-Commercial)",
            str(tmp_mp3),
        ]
    )
    run_cmd(cmd, timeout=300)
    if not tmp_mp3.is_file() or tmp_mp3.stat().st_size == 0:
        raise RuntimeError("FFmpeg MP3 encoding failed.")
    os.replace(tmp_mp3, output_mp3)
    return output_mp3


def stage_master_and_mix(
    rvc_vocals: Path,
    instrumental_wav: Path,
    output_mp3: Path,
    sing_mode: str,
    clipped: bool,
    enable_auto_master: bool,
    de_ess_strength: float,
    air_boost_db: float,
    room_reverb: float,
    warmth_db: float,
    target_lufs: float,
    vocal_gain_db: float,
    inst_gain_db: float,
    vst3_plugin_path: str | None,
    title: str,
    work_dir: Path,
    reporter: ProgressReporter,
    stem_mode: str = "2stem",
) -> dict[str, Any]:
    import numpy as np  # type: ignore
    import soundfile as sf  # type: ignore

    is_acapella = (sing_mode or "with_inst").strip().lower() == "acapella"
    mode_label = "纯清唱精修" if is_acapella else "人声精修与伴奏混音"
    reporter.emit("master_and_mix", 88, f"正在执行录音棚母带处理（{mode_label}）...")

    voc_data, sr = sf.read(str(rvc_vocals), dtype="float32", always_2d=True)
    if voc_data.shape[1] == 1:
        voc_data = np.repeat(voc_data, 2, axis=1)

    dsp_engine = "basic"
    vst3_loaded = False

    if enable_auto_master:
        try:
            from pedalboard import (  # type: ignore
                Compressor,
                HighShelfFilter,
                HighpassFilter,
                Limiter,
                NoiseGate,
                PeakFilter,
                Pedalboard,
                Reverb,
                load_plugin,
            )

            de_ess_cut = -max(0.0, min(6.0, float(de_ess_strength) * 4.5))
            air_db = max(-6.0, min(8.0, float(air_boost_db)))
            mud_cut = -2.5 + max(-4.0, min(4.0, float(warmth_db)))
            reverb_wet = max(0.0, min(0.5, float(room_reverb)))

            chain: list[Any] = [
                NoiseGate(threshold_db=-45.0, ratio=2.5, release_ms=120.0),
                HighpassFilter(cutoff_frequency_hz=85.0),
                PeakFilter(cutoff_frequency_hz=300.0, gain_db=mud_cut, q=1.2),
                PeakFilter(cutoff_frequency_hz=6500.0, gain_db=de_ess_cut, q=2.2),
                HighShelfFilter(cutoff_frequency_hz=10500.0, gain_db=air_db, q=0.7),
                Compressor(threshold_db=-18.0, ratio=3.0, attack_ms=8.0, release_ms=100.0),
            ]

            if vst3_plugin_path and Path(vst3_plugin_path).exists():
                try:
                    vst = load_plugin(str(Path(vst3_plugin_path).resolve()))
                    chain.append(vst)
                    vst3_loaded = True
                except Exception:
                    vst3_loaded = False

            if is_acapella:
                chain.append(
                    Reverb(
                        room_size=0.25,
                        damping=0.55,
                        wet_level=reverb_wet,
                        dry_level=max(0.6, 1.0 - reverb_wet * 0.4),
                    )
                )
            else:
                glue_wet = min(0.12, reverb_wet * 0.5)
                if glue_wet > 0.005:
                    chain.append(
                        Reverb(
                            room_size=0.22,
                            damping=0.6,
                            wet_level=glue_wet,
                            dry_level=1.0,
                        )
                    )

            chain.append(Limiter(threshold_db=-1.5, release_ms=120.0))
            board = Pedalboard(chain)
            # Transparent limiting only (avoid tanh overdrive saturation on vocals)
            processed = board(voc_data.T, sr)
            voc_data = processed.T.astype(np.float32)
            dsp_engine = "pedalboard"
        except Exception:
            dsp_engine = "basic"

    def _safe_peak_limit(arr: np.ndarray, sample_rate: int, ceiling_db: float = -1.5) -> np.ndarray:
        out = arr.astype(np.float32, copy=False)
        if dsp_engine == "pedalboard":
            try:
                from pedalboard import Limiter, Pedalboard  # type: ignore

                lim = Pedalboard([Limiter(threshold_db=ceiling_db, release_ms=120.0)])
                out = lim(out.T, sample_rate).T.astype(np.float32)
            except Exception:
                pass
        ceiling_lin = float(10.0 ** (ceiling_db / 20.0))
        peak_val = float(np.max(np.abs(out))) if out.size else 0.0
        if peak_val > ceiling_lin and peak_val > 1e-9:
            out = out * (ceiling_lin / peak_val)
        return out

    # Mix with instrumental if not acapella
    if is_acapella:
        mixed = voc_data * db_to_linear(vocal_gain_db)
    else:
        inst_data, inst_sr = sf.read(str(instrumental_wav), dtype="float32", always_2d=True)
        if inst_data.shape[1] == 1:
            inst_data = np.repeat(inst_data, 2, axis=1)
        if inst_sr != sr:
            tmp_inst = work_dir / "inst_resampled.wav"
            convert_to_standard_wav(instrumental_wav, tmp_inst, sample_rate=sr, channels=2)
            inst_data, _ = sf.read(str(tmp_inst), dtype="float32", always_2d=True)

        max_len = max(voc_data.shape[0], inst_data.shape[0])
        if voc_data.shape[0] < max_len:
            voc_data = np.pad(voc_data, ((0, max_len - voc_data.shape[0]), (0, 0)))
        if inst_data.shape[0] < max_len:
            inst_data = np.pad(inst_data, ((0, max_len - inst_data.shape[0]), (0, 0)))

        mixed = voc_data * db_to_linear(vocal_gain_db) + inst_data * db_to_linear(inst_gain_db)
        mixed = _safe_peak_limit(mixed, sr, ceiling_db=-1.5)

    # Loudness normalization via pyloudnorm (fallback to ffmpeg loudnorm)
    mixed, measured_lufs, lufs_engine = normalize_lufs_array(mixed, sr, target_lufs)

    # Apply smooth 0.3s fade-in/out + final transparent peak ceiling (0 hard-clipping!)
    mixed = apply_fade_in_out(mixed, sr, fade_sec=0.3 if clipped else 0.05)
    mixed = _safe_peak_limit(mixed, sr, ceiling_db=-1.5)

    master_wav = work_dir / "master.wav"
    sf.write(str(master_wav), mixed, sr, subtype="PCM_16")

    reporter.emit("master_and_mix", 94, "正在导出高清立体声 MP3...")
    use_ffmpeg_loudnorm = lufs_engine != "pyloudnorm"
    bitrate_used = "192k"
    encode_wav_to_mp3(
        master_wav=master_wav,
        output_mp3=output_mp3,
        bitrate=bitrate_used,
        title=title,
        apply_ffmpeg_loudnorm=use_ffmpeg_loudnorm,
        target_lufs=target_lufs,
    )

    size_bytes = output_mp3.stat().st_size
    if size_bytes > MAX_QQ_MP3_BYTES:
        reporter.emit("master_and_mix", 96, "成品超过 18 MB，自动降码率至 128k 保证 QQ 可发送...")
        bitrate_used = "128k"
        encode_wav_to_mp3(
            master_wav=master_wav,
            output_mp3=output_mp3,
            bitrate=bitrate_used,
            title=title,
            apply_ffmpeg_loudnorm=use_ffmpeg_loudnorm,
            target_lufs=target_lufs,
        )
        size_bytes = output_mp3.stat().st_size

    if size_bytes > 19.5 * 1024 * 1024:
        reporter.emit("master_and_mix", 98, "成品接近 20 MB，自动降码率至 96k...")
        bitrate_used = "96k"
        encode_wav_to_mp3(
            master_wav=master_wav,
            output_mp3=output_mp3,
            bitrate=bitrate_used,
            title=title,
            apply_ffmpeg_loudnorm=use_ffmpeg_loudnorm,
            target_lufs=target_lufs,
        )
        size_bytes = output_mp3.stat().st_size

    duration_sec = probe_duration_seconds(output_mp3)
    size_mb = round(size_bytes / (1024 * 1024), 2)

    # Export separated stems (vocals + instrumental) for the unified multi-track stage
    stems_list: List[Dict[str, Any]] = []
    try:
        stems_dir = work_dir / "stems"
        stems_dir.mkdir(parents=True, exist_ok=True)

        def _compute_env32(arr: np.ndarray) -> List[float]:
            if arr.size == 0:
                return [0.1] * 32
            mono = arr.mean(axis=1) if arr.ndim == 2 else arr
            n = len(mono)
            step = max(1, n // 32)
            vals = []
            for idx in range(32):
                seg = mono[idx * step : min(n, (idx + 1) * step)]
                rms = float(np.sqrt(np.mean(seg * seg))) if seg.size else 0.0
                vals.append(rms)
            mx = max(vals) if vals else 1.0
            if mx <= 1e-6:
                return [0.1] * 32
            return [round(max(0.06, min(1.0, v / mx)), 3) for v in vals]

        voc_stem_wav = stems_dir / "vocals.wav"
        voc_stem_mp3 = stems_dir / "vocals.mp3"
        voc_export = _safe_peak_limit(
            apply_fade_in_out(voc_data * db_to_linear(vocal_gain_db), sr, fade_sec=0.3 if clipped else 0.05),
            sr,
            ceiling_db=-1.5,
        )
        sf.write(str(voc_stem_wav), voc_export, sr, subtype="PCM_16")
        encode_wav_to_mp3(voc_stem_wav, voc_stem_mp3, bitrate="160k", title=f"{title} - 猫猫清唱", apply_ffmpeg_loudnorm=False, target_lufs=target_lufs)
        try:
            voc_stem_wav.unlink(missing_ok=True)
        except Exception:
            pass
        if voc_stem_mp3.is_file():
            stems_list.append({
                "id": "vocals",
                "label": "猫猫清唱人声",
                "icon": "🎤",
                "kind": "vocal",
                "filePath": str(voc_stem_mp3.resolve()),
                "durationSec": round(duration_sec, 1) if duration_sec is not None else None,
                "envelope": _compute_env32(voc_export),
            })

        if instrumental_wav and Path(instrumental_wav).is_file():
            split_6stem_ok = False
            if (stem_mode or "2stem").strip().lower() == "6stem":
                try:
                    reporter.emit("master_and_mix", 96, "正在用 htdemucs_6s 拆解鼓/贝斯/吉他/钢琴 6 轨伴奏...")
                    from audio_separator.separator import Separator  # type: ignore

                    sep6_dir = stems_dir / "htdemucs_raw"
                    sep6_dir.mkdir(parents=True, exist_ok=True)
                    sep6 = Separator(
                        output_dir=str(sep6_dir),
                        output_format="WAV",
                        log_level=40,
                        demucs_params={"segment_size": "Default", "shifts": 1, "overlap": 0.25},
                    )
                    sep6.load_model("htdemucs_6s.yaml")
                    out_files = sep6.separate(str(instrumental_wav))
                    stem_meta_map = [
                        ("drums", "节奏鼓组", "🥁"),
                        ("bass", "贝斯低音", "🎸"),
                        ("guitar", "吉他轨", "🎸"),
                        ("piano", "钢琴轨", "🎹"),
                        ("other", "其他伴奏", "🎻"),
                    ]
                    added_6 = 0
                    for raw_name in (out_files or []):
                        rp = Path(raw_name)
                        if not rp.is_file():
                            rp = sep6_dir / rp.name
                        if not rp.is_file():
                            continue
                        low = rp.name.lower()
                        matched = None
                        for sid, slabel, sicon in stem_meta_map:
                            if f"({sid})" in low or f"_{sid}." in low or low.endswith(f"{sid}.wav"):
                                matched = (sid, slabel, sicon)
                                break
                        if not matched:
                            continue
                        sid, slabel, sicon = matched
                        s_arr, s_sr = sf.read(str(rp), dtype="float32", always_2d=True)
                        if s_arr.shape[1] == 1:
                            s_arr = np.repeat(s_arr, 2, axis=1)
                        s_exp = _safe_peak_limit(
                            apply_fade_in_out(s_arr * db_to_linear(inst_gain_db), s_sr, fade_sec=0.3 if clipped else 0.05),
                            s_sr,
                            ceiling_db=-1.5,
                        )
                        s_wav = stems_dir / f"{sid}.wav"
                        s_mp3 = stems_dir / f"{sid}.mp3"
                        sf.write(str(s_wav), s_exp, s_sr, subtype="PCM_16")
                        encode_wav_to_mp3(s_wav, s_mp3, bitrate="160k", title=f"{title} - {slabel}", apply_ffmpeg_loudnorm=False, target_lufs=target_lufs)
                        try:
                            s_wav.unlink(missing_ok=True)
                        except Exception:
                            pass
                        if s_mp3.is_file():
                            stems_list.append({
                                "id": sid,
                                "label": slabel,
                                "icon": sicon,
                                "kind": "stem",
                                "filePath": str(s_mp3.resolve()),
                                "durationSec": round(duration_sec, 1) if duration_sec is not None else None,
                                "envelope": _compute_env32(s_exp),
                            })
                            added_6 += 1
                    try:
                        shutil.rmtree(sep6_dir, ignore_errors=True)
                    except Exception:
                        pass
                    if added_6 >= 2:
                        split_6stem_ok = True
                except Exception:
                    split_6stem_ok = False

            if not split_6stem_ok:
                inst_stem_mp3 = stems_dir / "instrumental.mp3"
                inst_arr, inst_sr2 = sf.read(str(instrumental_wav), dtype="float32", always_2d=True)
                if inst_arr.shape[1] == 1:
                    inst_arr = np.repeat(inst_arr, 2, axis=1)
                inst_stem_wav = stems_dir / "instrumental.wav"
                inst_export = _safe_peak_limit(
                    apply_fade_in_out(inst_arr * db_to_linear(inst_gain_db), inst_sr2, fade_sec=0.3 if clipped else 0.05),
                    inst_sr2,
                    ceiling_db=-1.5,
                )
                sf.write(str(inst_stem_wav), inst_export, inst_sr2, subtype="PCM_16")
                encode_wav_to_mp3(inst_stem_wav, inst_stem_mp3, bitrate="160k", title=f"{title} - 原曲伴奏", apply_ffmpeg_loudnorm=False, target_lufs=target_lufs)
                try:
                    inst_stem_wav.unlink(missing_ok=True)
                except Exception:
                    pass
                if inst_stem_mp3.is_file():
                    stems_list.append({
                        "id": "instrumental",
                        "label": "原曲伴奏轨",
                        "icon": "🎼",
                        "kind": "instrumental",
                        "filePath": str(inst_stem_mp3.resolve()),
                        "durationSec": round(duration_sec, 1) if duration_sec is not None else None,
                        "envelope": _compute_env32(inst_export),
                    })
    except Exception:
        pass

    return {
        "outputMp3": str(output_mp3.resolve()),
        "sizeBytes": size_bytes,
        "sizeMB": size_mb,
        "bitrate": bitrate_used,
        "durationSec": round(duration_sec, 1) if duration_sec is not None else None,
        "dspEngine": dsp_engine,
        "vst3Loaded": vst3_loaded,
        "lufsEngine": lufs_engine,
        "measuredLufs": measured_lufs,
        "targetLufs": target_lufs,
        "stems": stems_list,
    }


def main() -> int:
    configure_stdio()
    parser = argparse.ArgumentParser(description="Run 6-stage Hachioji Vocal Studio cover pipeline.")
    parser.add_argument("--job-json", dest="job_json", required=True, help="Path to job JSON file.")
    args = parser.parse_args()

    job_path = Path(args.job_json)
    if not job_path.is_file():
        sys.stderr.write(f"Job JSON file not found: {job_path}\n")
        return 1

    job = json.loads(job_path.read_text(encoding="utf-8"))
    progress_file_raw = get_opt(job, "progressFile", "progress_file")
    reporter = ProgressReporter(Path(progress_file_raw) if progress_file_raw else None)

    try:
        query = str(get_opt(job, "query", default="")).strip()
        if not query:
            raise ValueError("Job JSON missing required field 'query'.")

        model_pth_raw = str(get_opt(job, "modelPth", "model_pth", default="")).strip()
        model_pth = Path(model_pth_raw) if model_pth_raw else None

        vc_engine = str(get_opt(job, "vcEngine", "vc_engine", default="rvc") or "rvc").strip().lower()
        ref_audio_raw = str(get_opt(job, "refAudioPath", "ref_audio_path", default="") or "").strip()
        ref_audio_path = Path(ref_audio_raw) if (ref_audio_raw and Path(ref_audio_raw).is_file()) else None
        seed_vc_dir_raw = get_opt(job, "seedVcDir", "seed_vc_dir")
        seed_vc_steps = max(10, min(60, int(get_opt(job, "seedVcSteps", "seed_vc_steps", default=35))))
        seed_vc_cfg = max(0.1, min(1.5, float(get_opt(job, "seedVcCfg", "seed_vc_cfg", default=0.7))))

        if vc_engine != "seed_vc" and (model_pth is None or not model_pth.is_file()):
            raise ValueError("Job JSON missing valid 'modelPth'.")

        model_index_raw = get_opt(job, "modelIndex", "model_index")
        model_index = Path(str(model_index_raw)) if model_index_raw else None

        # Voice card & studio parameters
        sing_mode = str(get_opt(job, "singMode", "sing_mode", default="with_inst")).strip().lower()
        if sing_mode not in ("acapella", "with_inst"):
            sing_mode = "with_inst"

        clip_mode = str(get_opt(job, "clipMode", "clip_mode", default="chorus")).strip().lower()
        clip_duration_raw = float(get_opt(job, "clipDurationSec", "clip_duration_sec", default=0.0))
        # <= 0 means adaptive natural 20~38s phrase clipping; positive values clamp to [10, 600]
        clip_duration_sec = 0.0 if clip_duration_raw <= 0.0 else max(10.0, min(600.0, clip_duration_raw))

        comfort_pitch_mode = str(
            get_opt(job, "comfortPitchMode", "comfort_pitch_mode", default="manual")
        ).strip().lower()
        target_f0_hz = float(get_opt(job, "targetF0Hz", "target_f0_hz", default=520.0))
        manual_pitch = int(get_opt(job, "manualPitch", "manual_pitch", "pitch", default=0))
        pitch_override_raw = get_opt(job, "pitchOverride", "pitch_override")
        pitch_override = int(pitch_override_raw) if pitch_override_raw is not None else None

        separator_model = str(
            get_opt(job, "separatorModel", "separator_model", default="UVR-MDX-NET-Inst_HQ_3.onnx")
        ).strip()
        enable_dereverb = to_bool(get_opt(job, "enableDereverb", "enable_dereverb", "dereverb", default=True), True)
        dereverb_model = str(
            get_opt(job, "dereverbModel", "dereverb_model", default=DEFAULT_DEREVERB_MODEL)
        ).strip() or DEFAULT_DEREVERB_MODEL

        enable_auto_master = to_bool(get_opt(job, "enableAutoMaster", "enable_auto_master", default=True), True)
        de_ess_strength = float(get_opt(job, "deEssStrength", "de_ess_strength", default=0.45))
        air_boost_db = float(get_opt(job, "airBoostDb", "air_boost_db", default=2.0))
        room_reverb = float(get_opt(job, "roomReverb", "room_reverb", default=0.18))
        warmth_db = float(get_opt(job, "warmthDb", "warmth_db", default=0.0))
        target_lufs = float(get_opt(job, "targetLufs", "target_lufs", default=-14.0))
        vocal_gain_db = float(get_opt(job, "vocalGainDb", "vocal_gain_db", default=1.5))
        inst_gain_db = float(get_opt(job, "instGainDb", "inst_gain_db", default=-1.5))
        vst3_plugin_path = get_opt(job, "vst3PluginPath", "vst3_plugin_path")

        index_rate = max(0.0, min(1.0, float(get_opt(job, "indexRate", "index_rate", default=0.65))))
        protect = max(0.0, min(0.5, float(get_opt(job, "protect", default=0.33))))
        f0_method = str(get_opt(job, "f0Method", "f0_method", default="rmvpe+")).strip() or "rmvpe+"
        rmvpe_path = get_opt(job, "rmvpePath", "rmvpe_path")

        search_source = str(get_opt(job, "searchSource", "search_source", default="bilibili_first")).strip()
        cookies_from_browser = get_opt(job, "cookiesFromBrowser", "cookies_from_browser")

        output_mp3_raw = str(get_opt(job, "outputMp3", "output_mp3", default="")).strip()
        if not output_mp3_raw:
            raise ValueError("Job JSON missing required field 'outputMp3'.")
        output_mp3 = Path(output_mp3_raw)

        work_dir_raw = get_opt(job, "workDir", "work_dir")
        if work_dir_raw:
            work_dir = Path(str(work_dir_raw))
            work_dir.mkdir(parents=True, exist_ok=True)
        else:
            work_dir = Path(tempfile.mkdtemp(prefix="hachioji_vocal_"))

        # Stage 1: Search & Download
        s1 = stage_search_download(
            query=query,
            search_source=search_source,
            cookies_from_browser=cookies_from_browser,
            work_dir=work_dir,
            reporter=reporter,
        )

        # Stage 2: Vocal / Instrumental Separation
        vocals_wav, inst_wav = stage_separate(
            source_wav=s1["sourceWav"],
            separator_model=separator_model,
            work_dir=work_dir,
            reporter=reporter,
        )

        # Stage 3: Vocal De-Reverb
        vocals_dry, dereverb_applied = stage_dereverb(
            vocals_wav=vocals_wav,
            enable_dereverb=enable_dereverb,
            dereverb_model=dereverb_model,
            work_dir=work_dir,
            reporter=reporter,
        )

        # Stage 4: Chorus Clip & Comfort Pitch Analysis
        s4 = stage_clip_and_pitch(
            vocals_dry=vocals_dry,
            instrumental_wav=inst_wav,
            clip_mode=clip_mode,
            clip_duration_sec=clip_duration_sec,
            comfort_pitch_mode=comfort_pitch_mode,
            target_f0_hz=target_f0_hz,
            manual_pitch=manual_pitch,
            pitch_override=pitch_override,
            work_dir=work_dir,
            reporter=reporter,
        )

        # Stage 5: Voice Conversion (Seed-VC zero-shot OR classic RVC v2)
        vc_engine_used = "rvc"
        vc_fallback_reason: str | None = None
        rvc_vocals: Path | None = None
        rvc_backend = "none"

        if vc_engine == "seed_vc":
            try:
                if ref_audio_path is None:
                    raise RuntimeError("未提供有效的参考音频 refAudioPath")
                script_dir = str(Path(__file__).resolve().parent)
                if script_dir not in sys.path:
                    sys.path.insert(0, script_dir)
                from seed_vc_engine import run_seed_vc_singing  # noqa: E402

                reporter.emit(
                    "rvc_infer",
                    68,
                    f"正在用 Seed-VC 44.1kHz 零样本换声（参考音：{ref_audio_path.stem}，移调：{s4['appliedPitch']:+d} 半音，{seed_vc_steps} 步）...",
                )
                seed_raw = work_dir / "seed_vc_vocals_raw.wav"
                seed_wav = work_dir / "rvc_vocals.wav"
                run_seed_vc_singing(
                    source_wav=s4["vocalsWav"],
                    ref_audio=ref_audio_path,
                    out_wav=seed_raw,
                    pitch_shift=s4["appliedPitch"],
                    diffusion_steps=seed_vc_steps,
                    cfg_rate=seed_vc_cfg,
                    seed_vc_dir=str(seed_vc_dir_raw) if seed_vc_dir_raw else None,
                    work_dir=work_dir,
                )
                convert_to_standard_wav(seed_raw, seed_wav)
                cleanup_gpu_memory()
                rvc_vocals = seed_wav
                rvc_backend = "seed_vc_f0_44k"
                vc_engine_used = "seed_vc"
                reporter.emit("rvc_infer", 86, "Seed-VC 零样本换声完成。")
            except Exception as svc_err:
                vc_fallback_reason = f"Seed-VC 不可用已降级 RVC：{svc_err}"
                cleanup_gpu_memory()
                if model_pth is None or not model_pth.is_file():
                    raise RuntimeError(f"Seed-VC 失败且无可用回退 RVC 模型：{svc_err}") from svc_err
                reporter.emit("rvc_infer", 69, f"Seed-VC 降级回退至经典 RVC 引擎...")

        if rvc_vocals is None:
            assert model_pth is not None
            rvc_vocals, rvc_backend = stage_rvc_infer(
                vocals_wav=s4["vocalsWav"],
                model_pth=model_pth,
                model_index=model_index,
                pitch=s4["appliedPitch"],
                f0_method=f0_method,
                index_rate=index_rate,
                protect=protect,
                work_dir=work_dir,
                reporter=reporter,
                rmvpe_path=str(rmvpe_path) if rmvpe_path else None,
            )
            vc_engine_used = "rvc"

        # Stage 6: Studio Mastering & Mix Export
        mix_info = stage_master_and_mix(
            rvc_vocals=rvc_vocals,
            instrumental_wav=s4["instWav"],
            output_mp3=output_mp3,
            sing_mode=sing_mode,
            clipped=s4["clipped"],
            enable_auto_master=enable_auto_master,
            de_ess_strength=de_ess_strength,
            air_boost_db=air_boost_db,
            room_reverb=room_reverb,
            warmth_db=warmth_db,
            target_lufs=target_lufs,
            vocal_gain_db=vocal_gain_db,
            inst_gain_db=inst_gain_db,
            vst3_plugin_path=str(vst3_plugin_path) if vst3_plugin_path else None,
            title=s1["title"],
            work_dir=work_dir,
            reporter=reporter,
            stem_mode=str(get_opt(job, "stemMode", "stem_mode", default="2stem")).strip().lower(),
        )

        final_result = {
            "ok": True,
            "title": s1["title"],
            "songTitle": s1["title"],
            "sourceUrl": s1["sourceUrl"],
            "singMode": sing_mode,
            "clipMode": clip_mode,
            "clipped": s4["clipped"],
            "clipStartSec": s4["clipStartSec"],
            "clipEndSec": s4["clipEndSec"],
            "dereverbApplied": dereverb_applied,
            "detectedF0Hz": s4["detectedF0Hz"],
            "f0Engine": s4["f0Engine"],
            "pitch": s4["appliedPitch"],
            "appliedPitch": s4["appliedPitch"],
            "pitchReason": s4["pitchReason"],
            "vcEngineUsed": vc_engine_used,
            "vcFallbackReason": vc_fallback_reason,
            "rvcBackend": rvc_backend,
            "separatorModel": separator_model,
            **mix_info,
        }
        reporter.emit("done", 100, f"精修完成：{s1['title']}（{mix_info['sizeMB']} MB）", final_result)
        sys.stdout.write("RESULT:" + json.dumps(final_result, ensure_ascii=False) + "\n")
        sys.stdout.flush()
        return 0
    except Exception as exc:
        err_msg = str(exc)
        reporter.emit("failed", 0, f"翻唱失败：{err_msg}", {"ok": False, "error": err_msg})
        sys.stderr.write(traceback.format_exc() + "\n")
        sys.stderr.flush()
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
