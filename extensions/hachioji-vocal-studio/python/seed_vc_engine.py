#!/usr/bin/env python3
"""Seed-VC 44.1kHz F0 zero-shot singing voice conversion wrapper for Hachioji Vocal Studio v2.0.0.

Wraps Plachtaa/seed-vc (`inference.py` with `--f0-condition True --fp16 True`) in a
clean subprocess so all 6GB VRAM is guaranteed to be released back to the OS upon
completion, preventing OOM on RTX 2060 6GB when chaining separation -> Seed-VC -> mastering.
"""

from __future__ import annotations

import gc
import os
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Any


def _cleanup_cuda() -> None:
    gc.collect()
    try:
        import torch  # type: ignore

        if torch.cuda.is_available():
            torch.cuda.empty_cache()
            if hasattr(torch.cuda, "ipc_collect"):
                torch.cuda.ipc_collect()
    except Exception:
        pass


def locate_seed_vc_dir(
    explicit_dir: str | Path | None = None,
    anchors: list[str | Path | None] | None = None,
) -> Path | None:
    """Locate Plachtaa/seed-vc directory without hardcoding user paths."""
    candidates: list[Path] = []
    if explicit_dir:
        candidates.append(Path(explicit_dir))

    for anchor in anchors or []:
        if not anchor:
            continue
        p = Path(anchor).resolve()
        for parent in [p, *list(p.parents)[:4]]:
            cand = parent / "engines" / "seed-vc"
            if cand not in candidates:
                candidates.append(cand)

    for c in candidates:
        if c.is_dir() and (c / "inference.py").is_file():
            return c.resolve()
    return None


def is_seed_vc_available(
    seed_vc_dir: str | Path | None = None,
    anchors: list[str | Path | None] | None = None,
) -> tuple[bool, Path | None]:
    found = locate_seed_vc_dir(seed_vc_dir, anchors)
    return (found is not None), found


def _run_seed_vc_single_chunk(
    chunk_src: Path,
    ref: Path,
    out_wav: Path,
    repo_dir: Path,
    steps: int,
    cfg: float,
    semi: int,
    fp16: bool,
    py_bin: str,
    timeout: int,
    run_out_dir: Path,
) -> Path:
    infer_py = repo_dir / "inference.py"
    run_out_dir.mkdir(parents=True, exist_ok=True)
    for old in run_out_dir.iterdir():
        if old.is_file():
            try:
                old.unlink()
            except OSError:
                pass

    cmd = [
        py_bin,
        str(infer_py),
        "--source",
        str(chunk_src),
        "--target",
        str(ref),
        "--output",
        str(run_out_dir),
        "--diffusion-steps",
        str(steps),
        "--length-adjust",
        "1.0",
        "--inference-cfg-rate",
        f"{cfg:.2f}",
        "--f0-condition",
        "True",
        "--auto-f0-adjust",
        "False",
        "--semi-tone-shift",
        str(semi),
        "--fp16",
        "True" if fp16 else "False",
    ]

    env = dict(os.environ)
    env["PYTHONIOENCODING"] = "utf-8"
    env["PYTHONUTF8"] = "1"
    if not env.get("HF_ENDPOINT"):
        env["HF_ENDPOINT"] = "https://hf-mirror.com"

    _cleanup_cuda()
    proc = subprocess.run(
        cmd,
        cwd=str(repo_dir),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout,
        env=env,
    )
    if proc.returncode != 0:
        err_tail = (proc.stderr or proc.stdout or "").strip()[-1500:]
        raise RuntimeError(f"Seed-VC 推理失败 (exit {proc.returncode})：{err_tail}")

    wavs = sorted(
        [p for p in run_out_dir.glob("*.wav") if p.is_file() and p.stat().st_size > 0],
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )
    if not wavs:
        raise RuntimeError("Seed-VC 执行完成但未生成输出 WAV 文件。")

    out_wav.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(wavs[0], out_wav)
    _cleanup_cuda()
    return out_wav


def run_seed_vc_singing(
    source_wav: Path | str,
    ref_audio: Path | str,
    out_wav: Path | str,
    pitch_shift: int = 0,
    diffusion_steps: int = 35,
    cfg_rate: float = 0.7,
    seed_vc_dir: str | Path | None = None,
    work_dir: Path | str | None = None,
    fp16: bool = True,
    python_exe: str | None = None,
    timeout: int = 900,
    chunk_sec: float = 15.0,
    overlap_sec: float = 1.5,
) -> Path:
    """Run Plachtaa/seed-vc 44.1kHz F0 singing voice conversion with anti-seam overlap crossfading.

    For vocals longer than 16s, splits into 15s windows with 1.5s raised-cosine crossfade
    overlap to eliminate boundary clicks, distortion, and pitch drops.
    """
    import numpy as np  # type: ignore
    import soundfile as sf  # type: ignore

    src = Path(source_wav).resolve()
    ref = Path(ref_audio).resolve()
    dst = Path(out_wav).resolve()

    if not src.is_file():
        raise FileNotFoundError(f"Seed-VC 源人声文件不存在：{src}")
    if not ref.is_file():
        raise FileNotFoundError(f"Seed-VC 参考音频不存在：{ref}")

    repo_dir = locate_seed_vc_dir(seed_vc_dir, anchors=[ref, dst, work_dir])
    if repo_dir is None:
        raise RuntimeError("未检测到本地 Seed-VC 引擎目录（engines/seed-vc/inference.py）。")

    steps = max(10, min(60, int(diffusion_steps)))
    cfg = max(0.1, min(1.5, float(cfg_rate)))
    semi = max(-24, min(24, int(pitch_shift)))
    py_bin = python_exe or sys.executable
    run_root = (Path(work_dir) / "seed_vc_work") if work_dir else (dst.parent / "seed_vc_work")
    run_root.mkdir(parents=True, exist_ok=True)

    # Guard #1: ensure clean -3.0 dBFS peak headroom before Seed-VC
    audio, sr = sf.read(str(src), dtype="float32", always_2d=True)
    peak = float(np.max(np.abs(audio))) if audio.size else 0.0
    target_lin = float(10.0 ** (-3.0 / 20.0))
    if peak > target_lin and peak > 1e-6:
        audio = audio * (target_lin / peak)

    total_samples = audio.shape[0]
    total_sec = total_samples / float(sr)

    # Short clips (<= 16s): single pass directly
    if total_sec <= 16.0:
        clean_src = run_root / "clean_single.wav"
        sf.write(str(clean_src), audio, sr, subtype="PCM_16")
        return _run_seed_vc_single_chunk(
            chunk_src=clean_src,
            ref=ref,
            out_wav=dst,
            repo_dir=repo_dir,
            steps=steps,
            cfg=cfg,
            semi=semi,
            fp16=fp16,
            py_bin=py_bin,
            timeout=timeout,
            run_out_dir=run_root / "out_single",
        )

    # Long clips (> 16s): 15s segments with 1.5s raised-cosine overlap crossfade
    chunk_samples = int(round(chunk_sec * sr))
    ov_samples = int(round(overlap_sec * sr))
    stride = max(sr * 5, chunk_samples - ov_samples)

    starts: list[int] = []
    pos = 0
    while pos < total_samples:
        starts.append(pos)
        if pos + chunk_samples >= total_samples:
            break
        pos += stride

    stitched: Any = None
    out_sr = 44100

    for idx, s0 in enumerate(starts):
        s1 = min(total_samples, s0 + chunk_samples)
        c_in = run_root / f"chunk_in_{idx:03d}.wav"
        c_out = run_root / f"chunk_out_{idx:03d}.wav"
        sf.write(str(c_in), audio[s0:s1], sr, subtype="PCM_16")

        _run_seed_vc_single_chunk(
            chunk_src=c_in,
            ref=ref,
            out_wav=c_out,
            repo_dir=repo_dir,
            steps=steps,
            cfg=cfg,
            semi=semi,
            fp16=fp16,
            py_bin=py_bin,
            timeout=timeout,
            run_out_dir=run_root / f"out_{idx:03d}",
        )
        c_data, c_sr = sf.read(str(c_out), dtype="float32", always_2d=True)
        out_sr = c_sr
        if stitched is None:
            stitched = c_data
            continue

        # Raised-cosine crossfade across `ov_samples` scaled to out_sr
        ov_n = min(int(round(overlap_sec * out_sr)), stitched.shape[0] // 2, c_data.shape[0] // 2)
        if ov_n > 16:
            t = np.linspace(0.0, 1.0, ov_n, dtype=np.float32)
            fade_in = (0.5 * (1.0 - np.cos(np.pi * t)))[:, None]
            fade_out = 1.0 - fade_in
            blended = stitched[-ov_n:] * fade_out + c_data[:ov_n] * fade_in
            stitched = np.concatenate([stitched[:-ov_n], blended, c_data[ov_n:]], axis=0)
        else:
            stitched = np.concatenate([stitched, c_data], axis=0)

    assert stitched is not None
    dst.parent.mkdir(parents=True, exist_ok=True)
    sf.write(str(dst), np.clip(stitched, -0.99, 0.99), out_sr, subtype="PCM_16")
    _cleanup_cuda()
    return dst
