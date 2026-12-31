#!/usr/bin/env python3
"""4-stage original song composition & singing synthesis pipeline for Hachioji Vocal Studio.

Stages:
  1. render_accompaniment  : Render accompaniment MIDI via local FluidSynth + SoundFont
                             into 44.1kHz stereo WAV (or use provided accompanimentPath,
                             or skip in acapella mode).
  2. synthesize_guide_vocal: Use provided guideVocalPath, OR run Pitch-Guided Singing
                             Synthesis (edge-tts dry Chinese vocal -> beat alignment ->
                             pyworld WORLD vocoder F0 contour replacement onto MIDI
                             melody with 35ms natural portamento + 5.2Hz vibrato).
  3. rvc_infer             : Convert guide vocal into locked custom voice card via
                             infer_rvc_python.BaseLoader (rmvpe+, CUDA FP16).
  4. master_and_mix        : Spotify pedalboard studio mastering + pyloudnorm -14 LUFS
                             normalization + 0.3s smooth fade-in/out + 192k/128k MP3.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import math
import os
import re
import shutil
import sys
import tempfile
import traceback
from pathlib import Path
from typing import Any

# Allow importing shared utilities from sibling pipeline.py
SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from pipeline import (  # noqa: E402
    MAX_QQ_MP3_BYTES,
    ProgressReporter,
    TARGET_SR,
    clean_f0_octave_jumps,
    cleanup_gpu_memory,
    compute_comfort_pitch_shift,
    configure_stdio,
    convert_to_standard_wav,
    estimate_median_f0_hz,
    get_opt,
    prepare_clean_vc_input,
    probe_duration_seconds,
    require_ffmpeg,
    run_cmd,
    stage_master_and_mix,
    stage_rvc_infer,
    stage_separate,
    to_bool,
)

STEM_META: dict[str, tuple[str, str]] = {
    "vocals": ("人声主唱", "🎤"),
    "piano": ("钢琴和弦", "🎹"),
    "guitar": ("吉他分解", "🎸"),
    "bass": ("贝斯低音", "🎸"),
    "drums": ("鼓组节奏", "🥁"),
    "pad": ("氛围弦乐", "🎻"),
    "accompaniment": ("综合伴奏", "🎼"),
}

DEFAULT_TTS_VOICE = "zh-CN-XiaoxiaoNeural"
FALLBACK_TTS_VOICE = "zh-CN-XiaoyiNeural"
WORLD_FRAME_PERIOD_MS = 5.0
PORTAMENTO_MS = 35.0
VIBRATO_HZ = 5.2
VIBRATO_CENTS = 18.0
VIBRATO_DELAY_SEC = 0.15
VIBRATO_MIN_NOTE_SEC = 0.35


def midi_to_hz(midi_note: float) -> float:
    return float(440.0 * (2.0 ** ((float(midi_note) - 69.0) / 12.0)))


def locate_fluidsynth_assets(
    job: dict[str, Any],
    work_dir: Path,
) -> tuple[str | None, str | None]:
    """Locate FluidSynth binary and SoundFont (.sf3/.sf2) without hardcoding user paths."""
    explicit_bin = get_opt(job, "fluidsynthBin", "fluidsynth_bin")
    explicit_sf = get_opt(job, "soundfontPath", "soundfont_path")

    bin_path: str | None = str(Path(explicit_bin).resolve()) if explicit_bin and Path(explicit_bin).is_file() else None
    sf_path: str | None = str(Path(explicit_sf).resolve()) if explicit_sf and Path(explicit_sf).is_file() else None

    search_dirs: list[Path] = []
    fs_dir_raw = get_opt(job, "fluidsynthRuntimeDir", "fluidsynth_runtime_dir", "fluidsynthDir")
    if fs_dir_raw:
        search_dirs.append(Path(str(fs_dir_raw)))

    # Relative discovery from runtimeDir / modelPth / workDir
    for anchor_raw in (
        get_opt(job, "runtimeDir", "runtime_dir"),
        get_opt(job, "modelPth", "model_pth"),
        str(work_dir),
    ):
        if not anchor_raw:
            continue
        anchor = Path(str(anchor_raw)).resolve()
        for parent in [anchor, *list(anchor.parents)[:4]]:
            cand_dir = parent / "fluidsynth-runtime"
            if cand_dir.is_dir() and cand_dir not in search_dirs:
                search_dirs.append(cand_dir)

    for sdir in search_dirs:
        if not sdir.is_dir():
            continue
        if not bin_path:
            for rel in ("bin/fluidsynth.exe", "bin/fluidsynth", "fluidsynth.exe", "fluidsynth"):
                c = sdir / rel
                if c.is_file():
                    bin_path = str(c.resolve())
                    break
        if not sf_path:
            for sf_sub in (sdir / "soundfonts", sdir):
                if not sf_sub.is_dir():
                    continue
                for ext in ("*.sf3", "*.sf2"):
                    matches = sorted(sf_sub.glob(ext))
                    if matches:
                        sf_path = str(matches[0].resolve())
                        break
                if sf_path:
                    break

    if not bin_path:
        which_fs = shutil.which("fluidsynth")
        if which_fs:
            bin_path = which_fs

    return bin_path, sf_path


# ---------------------------------------------------------------------------
# Stage 1: Render Accompaniment (FluidSynth / Existing Audio / Acapella)
# ---------------------------------------------------------------------------


def synthesize_midi_builtin(midi_path: Path, out_wav: Path) -> float:
    """Built-in Python multitrack MIDI synthesizer (mido + numpy + pedalboard) fallback.

    Used seamlessly when FluidSynth/SoundFont is not installed locally.
    Supports piano/keys, bass, warm pad strings, and channel-9 drum kit.
    """
    import mido  # type: ignore
    import numpy as np  # type: ignore
    import soundfile as sf  # type: ignore

    mid = mido.MidiFile(str(midi_path))
    ticks_per_beat = mid.ticks_per_beat or 480
    tempo = 500000  # default 120 BPM

    # Collect timed note events across all tracks
    active_notes: dict[tuple[int, int], tuple[float, int, int]] = {}
    channel_program: dict[int, int] = {}
    events: list[tuple[float, float, int, int, int, int]] = []  # (start, dur, ch, prog, note, vel)

    merged = mido.merge_tracks(mid.tracks)
    cur_sec = 0.0
    for msg in merged:
        if msg.time > 0:
            cur_sec += mido.tick2second(msg.time, ticks_per_beat, tempo)
        if msg.type == "set_tempo":
            tempo = msg.tempo
        elif msg.type == "program_change":
            channel_program[msg.channel] = msg.program
        elif msg.type == "note_on" and msg.velocity > 0:
            key = (msg.channel, msg.note)
            if key in active_notes:
                s_t, vel, prog = active_notes.pop(key)
                events.append((s_t, max(0.05, cur_sec - s_t), msg.channel, prog, msg.note, vel))
            active_notes[key] = (cur_sec, msg.velocity, channel_program.get(msg.channel, 0))
        elif msg.type == "note_off" or (msg.type == "note_on" and msg.velocity == 0):
            key = (msg.channel, msg.note)
            if key in active_notes:
                s_t, vel, prog = active_notes.pop(key)
                events.append((s_t, max(0.05, cur_sec - s_t), msg.channel, prog, msg.note, vel))

    for (ch, note), (s_t, vel, prog) in active_notes.items():
        events.append((s_t, 0.5, ch, prog, note, vel))

    total_sec = max(2.0, (max((s + d for s, d, *_ in events), default=cur_sec) + 1.2))
    n_total = int(round(total_sec * TARGET_SR))
    mix_l = np.zeros(n_total, dtype=np.float32)
    mix_r = np.zeros(n_total, dtype=np.float32)
    rng = np.random.default_rng(42)

    for start_s, dur_s, ch, prog, note, vel in events:
        amp = (vel / 127.0) * 0.24
        idx0 = max(0, int(round(start_s * TARGET_SR)))

        if ch == 9:
            # Synthesize drum kit hits (Kick / Snare / Hi-hat)
            hit_dur = 0.22 if note in (35, 36) else (0.18 if note in (38, 40) else 0.07)
            n_s = min(int(round(hit_dur * TARGET_SR)), n_total - idx0)
            if n_s <= 4:
                continue
            t = np.arange(n_s, dtype=np.float32) / float(TARGET_SR)
            if note in (35, 36):  # Kick
                freq = 48.0 + 110.0 * np.exp(-t * 28.0)
                phase = 2.0 * np.pi * np.cumsum(freq) / float(TARGET_SR)
                wave = np.sin(phase) * np.exp(-t * 14.0) * (amp * 1.6)
                pan_l, pan_r = 1.0, 1.0
            elif note in (38, 40):  # Snare
                noise = rng.standard_normal(n_s).astype(np.float32)
                body = np.sin(2.0 * np.pi * 195.0 * t) * np.exp(-t * 24.0)
                wave = (0.55 * noise * np.exp(-t * 18.0) + 0.45 * body) * (amp * 1.1)
                pan_l, pan_r = 0.95, 1.05
            else:  # Hi-hat / Percussion
                noise = rng.standard_normal(n_s).astype(np.float32)
                # Simple 1st-order high-pass diff
                hp = np.diff(noise, prepend=0.0)
                wave = hp * np.exp(-t * 48.0) * (amp * 0.42)
                pan_l, pan_r = 1.1, 0.85
            mix_l[idx0 : idx0 + n_s] += wave * pan_l
            mix_r[idx0 : idx0 + n_s] += wave * pan_r
            continue

        release_s = 0.35 if prog in range(48, 96) else 0.18
        note_len = min(dur_s + release_s, total_sec - start_s)
        n_s = min(int(round(note_len * TARGET_SR)), n_total - idx0)
        if n_s <= 8:
            continue
        t = np.arange(n_s, dtype=np.float32) / float(TARGET_SR)
        hz = midi_to_hz(note)

        if 32 <= prog <= 39 or note < 48:
            # Warm electric/synth bass
            wave = (
                0.78 * np.sin(2.0 * np.pi * hz * t)
                + 0.22 * np.sin(2.0 * np.pi * 2.0 * hz * t)
            )
            env = np.minimum(1.0, t / 0.015) * np.exp(-t * 2.2)
            pan_l, pan_r = 1.0, 1.0
            gain = amp * 1.05
        elif 48 <= prog <= 95:
            # Lush string / synth pad
            w1 = np.sin(2.0 * np.pi * hz * t)
            w2 = np.sin(2.0 * np.pi * (hz * 1.003) * t)
            w3 = 0.25 * np.sin(2.0 * np.pi * (2.0 * hz) * t)
            wave = 0.45 * (w1 + w2) + w3
            attack = np.minimum(1.0, t / 0.12)
            rel = np.clip((note_len - t) / max(0.08, release_s), 0.0, 1.0)
            env = attack * rel
            pan_l, pan_r = 1.15, 0.85
            gain = amp * 0.55
        else:
            # Electric piano / acoustic keys
            wave = (
                0.68 * np.sin(2.0 * np.pi * hz * t)
                + 0.22 * np.sin(2.0 * np.pi * 2.0 * hz * t) * np.exp(-t * 3.0)
                + 0.10 * np.sin(2.0 * np.pi * 3.0 * hz * t) * np.exp(-t * 5.0)
            )
            attack = np.minimum(1.0, t / 0.008)
            decay = np.exp(-t * 2.4)
            rel = np.clip((note_len - t) / 0.12, 0.0, 1.0)
            env = attack * decay * rel
            pan_bias = ((note - 60) / 36.0) * 0.25
            pan_l = float(max(0.65, min(1.35, 1.0 - pan_bias)))
            pan_r = float(max(0.65, min(1.35, 1.0 + pan_bias)))
            gain = amp * 0.85

        sig = (wave * env * gain).astype(np.float32)
        mix_l[idx0 : idx0 + n_s] += sig * pan_l
        mix_r[idx0 : idx0 + n_s] += sig * pan_r

    stereo = np.stack([mix_l, mix_r], axis=1)
    # Polish accompaniment with gentle stereo reverb & limiter via pedalboard
    try:
        from pedalboard import Limiter, LowpassFilter, Pedalboard, Reverb  # type: ignore

        board = Pedalboard(
            [
                LowpassFilter(cutoff_frequency_hz=12000.0),
                Reverb(room_size=0.35, damping=0.6, wet_level=0.14, dry_level=0.92),
                Limiter(threshold_db=-1.5),
            ]
        )
        stereo = board(stereo.T, TARGET_SR).T.astype(np.float32)
    except Exception:
        pass

    peak = float(np.max(np.abs(stereo))) if stereo.size else 0.0
    if peak > 1e-6:
        stereo = stereo * (0.82 / peak)

    sf.write(str(out_wav), stereo, TARGET_SR, subtype="PCM_16")
    return float(n_total) / float(TARGET_SR)


def stage_render_accompaniment(
    job: dict[str, Any],
    sing_mode: str,
    work_dir: Path,
    reporter: ProgressReporter,
) -> dict[str, Any]:
    inst_wav = work_dir / "instrumental.wav"
    if sing_mode == "acapella":
        reporter.emit("render_accompaniment", 25, "纯清唱原创模式，跳过伴奏渲染。")
        return {"instWav": None, "source": "acapella"}

    acc_path_raw = get_opt(job, "accompanimentPath", "accompaniment_path")
    if acc_path_raw and Path(str(acc_path_raw)).is_file():
        src = Path(str(acc_path_raw))
        reporter.emit("render_accompaniment", 14, f"正在加载已有伴奏：{src.name}")
        convert_to_standard_wav(src, inst_wav)
        dur = probe_duration_seconds(inst_wav) or 0.0
        reporter.emit("render_accompaniment", 25, f"伴奏轨道已就绪（{dur:.1f}s）。")
        return {"instWav": inst_wav, "source": "existing_file", "durationSec": round(dur, 2)}

    midi_path_raw = get_opt(job, "midiPath", "midi_path")
    if not midi_path_raw or not Path(str(midi_path_raw)).is_file():
        raise FileNotFoundError(f"原创伴奏 MIDI 文件不存在：{midi_path_raw}")
    midi_path = Path(str(midi_path_raw)).resolve()

    fs_bin, sf_path = locate_fluidsynth_assets(job, work_dir)
    if fs_bin and sf_path:
        reporter.emit("render_accompaniment", 10, f"正在用 FluidSynth 渲染原创伴奏（{Path(sf_path).name}）...")
        raw_inst = work_dir / "fluidsynth_raw.wav"
        run_cmd(
            [
                fs_bin,
                "-ni",
                "-g",
                "0.85",
                "-F",
                str(raw_inst),
                "-r",
                str(TARGET_SR),
                sf_path,
                str(midi_path),
            ],
            cwd=work_dir,
            timeout=300,
        )
        if not raw_inst.is_file() or raw_inst.stat().st_size == 0:
            raise RuntimeError("FluidSynth 渲染完成但未生成有效伴奏 WAV。")
        convert_to_standard_wav(raw_inst, inst_wav)
        dur = probe_duration_seconds(inst_wav) or 0.0
        reporter.emit("render_accompaniment", 25, f"FluidSynth 伴奏渲染完成（{dur:.1f}s）。")
        return {"instWav": inst_wav, "source": "fluidsynth", "durationSec": round(dur, 2)}

    # Graceful built-in fallback when FluidSynth/SoundFont is not installed
    reporter.emit("render_accompaniment", 12, "未检测到 FluidSynth，启用内置多轨波形合成器渲染伴奏...")
    dur = synthesize_midi_builtin(midi_path, inst_wav)
    reporter.emit("render_accompaniment", 25, f"内置合成器伴奏渲染完成（{dur:.1f}s）。")
    return {"instWav": inst_wav, "source": "builtin_synth", "durationSec": round(dur, 2)}


# ---------------------------------------------------------------------------
# Stage 2: Pitch-Guided Singing Synthesis (edge-tts + pyworld)
# ---------------------------------------------------------------------------


def extract_melody_notes(song_plan: dict[str, Any], lyrics_fallback: str, bpm: float) -> list[dict[str, Any]]:
    """Normalize `songPlan.vocalMelody` into a sorted list of note dicts."""
    raw = song_plan.get("vocalMelody") or song_plan.get("melody") or []
    notes: list[dict[str, Any]] = []

    if isinstance(raw, list):
        for item in raw:
            if not isinstance(item, dict):
                continue
            if "notes" in item and isinstance(item["notes"], list):
                for sub in item["notes"]:
                    if isinstance(sub, dict) and "pitch" in sub:
                        notes.append(
                            {
                                "pitch": int(sub.get("pitch", 69)),
                                "startBeat": float(sub.get("startBeat", 0.0)),
                                "durationBeats": max(0.125, float(sub.get("durationBeats", 0.5))),
                                "lyric": str(sub.get("lyric") or "").strip(),
                            }
                        )
            elif "pitch" in item:
                notes.append(
                    {
                        "pitch": int(item.get("pitch", 69)),
                        "startBeat": float(item.get("startBeat", 0.0)),
                        "durationBeats": max(0.125, float(item.get("durationBeats", 0.5))),
                        "lyric": str(item.get("lyric") or "").strip(),
                    }
                )

    if not notes:
        # Construct a pleasant pentatonic fallback melody from lyrics
        chars = [ch for ch in re.sub(r"[\s，。！？,.!?\-\n\r]+", "", lyrics_fallback or "啦啦啦啦") if ch]
        if not chars:
            chars = list("星光落满窗台")
        scale = [67, 69, 72, 74, 76, 74, 72, 69]
        beat = 0.0
        for idx, ch in enumerate(chars[:48]):
            notes.append(
                {
                    "pitch": scale[idx % len(scale)],
                    "startBeat": beat,
                    "durationBeats": 0.75,
                    "lyric": ch,
                }
            )
            beat += 0.75 if (idx + 1) % 8 != 0 else 1.5

    notes.sort(key=lambda n: n["startBeat"])
    return notes


def group_notes_into_phrases(notes: list[dict[str, Any]], bpm: float) -> list[dict[str, Any]]:
    """Group sequential melody notes into singable phrases by rest gaps or phrase length."""
    sec_per_beat = 60.0 / max(40.0, float(bpm))
    phrases: list[dict[str, Any]] = []
    cur: list[dict[str, Any]] = []

    for note in notes:
        if not cur:
            cur.append(note)
            continue
        prev = cur[-1]
        prev_end = prev["startBeat"] + prev["durationBeats"]
        gap = note["startBeat"] - prev_end
        cur_span = (note["startBeat"] + note["durationBeats"]) - cur[0]["startBeat"]

        if gap >= 0.75 or len(cur) >= 14 or cur_span >= 12.0:
            phrases.append(_finalize_phrase(cur, sec_per_beat))
            cur = [note]
        else:
            cur.append(note)

    if cur:
        phrases.append(_finalize_phrase(cur, sec_per_beat))
    return phrases


def _finalize_phrase(notes: list[dict[str, Any]], sec_per_beat: float) -> dict[str, Any]:
    start_sec = notes[0]["startBeat"] * sec_per_beat
    end_sec = max((n["startBeat"] + n["durationBeats"]) * sec_per_beat for n in notes)
    text_parts = [n["lyric"] for n in notes if n.get("lyric")]
    text = "".join(text_parts).strip() or "啦" * max(1, min(8, len(notes)))
    timed_notes = [
        {
            "pitch": int(n["pitch"]),
            "relStart": max(0.0, n["startBeat"] * sec_per_beat - start_sec),
            "relEnd": max(0.05, (n["startBeat"] + n["durationBeats"]) * sec_per_beat - start_sec),
            "lyric": n.get("lyric", ""),
        }
        for n in notes
    ]
    return {
        "startSec": start_sec,
        "endSec": end_sec,
        "durationSec": max(0.25, end_sec - start_sec),
        "text": text,
        "notes": timed_notes,
    }


async def _edge_tts_to_mp3(text: str, out_mp3: Path, voice: str, rate: str = "+0%") -> None:
    import edge_tts  # type: ignore

    comm = edge_tts.Communicate(text=text, voice=voice, rate=rate)
    await comm.save(str(out_mp3))


def synthesize_tts_phrase_wav(
    text: str,
    out_wav: Path,
    work_dir: Path,
    voice: str = DEFAULT_TTS_VOICE,
) -> Path:
    """Synthesize a clean Chinese dry speech phrase via edge-tts and decode to 44.1kHz mono WAV."""
    tmp_mp3 = work_dir / (out_wav.stem + ".mp3")
    last_err: Exception | None = None
    for cand_voice in (voice, FALLBACK_TTS_VOICE):
        try:
            asyncio.run(_edge_tts_to_mp3(text, tmp_mp3, cand_voice))
            if tmp_mp3.is_file() and tmp_mp3.stat().st_size > 0:
                convert_to_standard_wav(tmp_mp3, out_wav, sample_rate=TARGET_SR, channels=1)
                return out_wav
        except Exception as exc:
            last_err = exc
            continue
    raise RuntimeError(f"edge-tts failed for phrase '{text[:20]}': {last_err}")


def smooth_f0_curve(f0: Any, frame_period_ms: float, portamento_ms: float = PORTAMENTO_MS) -> Any:
    """Apply natural portamento glide smoothing across active voiced pitch frames."""
    import numpy as np  # type: ignore

    out = f0.copy()
    voiced = out > 0.0
    if not np.any(voiced):
        return out

    # Interpolate in log-frequency space for smooth musical glissando
    sigma_frames = max(1.0, (portamento_ms / frame_period_ms) * 0.5)
    radius = max(1, int(math.ceil(sigma_frames * 2.5)))
    xs = np.arange(-radius, radius + 1, dtype=np.float64)
    kernel = np.exp(-0.5 * (xs / sigma_frames) ** 2)
    kernel /= np.sum(kernel)

    # Smooth only contiguous voiced segments so rests stay crisp 0.0
    idx = 0
    n = len(out)
    while idx < n:
        if not voiced[idx]:
            idx += 1
            continue
        end = idx
        while end < n and voiced[end]:
            end += 1
        seg = out[idx:end]
        if len(seg) >= 3:
            log_seg = np.log2(np.maximum(seg, 50.0))
            padded = np.pad(log_seg, (radius, radius), mode="edge")
            smoothed = np.convolve(padded, kernel, mode="valid")
            out[idx:end] = 2.0 ** smoothed
        idx = end
    return out


def pitch_transplant_phrase(
    tts_wav: Path,
    phrase: dict[str, Any],
) -> Any:
    """Time-align a TTS phrase and transplant its F0 onto the MIDI melody via pyworld."""
    import librosa  # type: ignore
    import numpy as np  # type: ignore
    import pyworld as pw  # type: ignore
    import soundfile as sf  # type: ignore

    y, sr = sf.read(str(tts_wav), dtype="float64")
    if y.ndim > 1:
        y = np.mean(y, axis=1)
    if sr != TARGET_SR:
        y = librosa.resample(y.astype(np.float32), orig_sr=sr, target_sr=TARGET_SR).astype(np.float64)
        sr = TARGET_SR

    # Trim leading/trailing silence so lyrics land cleanly on the first beat
    y_trim, _ = librosa.effects.trim(y.astype(np.float32), top_db=28)
    if len(y_trim) < int(sr * 0.1):
        y_trim = y.astype(np.float32)

    target_dur = max(0.25, float(phrase["durationSec"]))
    target_samples = int(round(target_dur * sr))
    cur_dur = len(y_trim) / float(sr)

    # Gentle time-stretch clamped to [0.55, 1.85] to preserve natural articulation
    if cur_dur > 0.05:
        stretch_rate = cur_dur / target_dur
        clamped_rate = max(0.55, min(1.85, stretch_rate))
        if abs(clamped_rate - 1.0) > 0.04:
            y_trim = librosa.effects.time_stretch(y_trim, rate=clamped_rate)

    if len(y_trim) < target_samples:
        y_aligned = np.pad(y_trim, (0, target_samples - len(y_trim))).astype(np.float64)
    else:
        y_aligned = y_trim[:target_samples].astype(np.float64)

    # WORLD analysis + anti-distortion octave-jump F0 cleaning
    _f0, t = pw.dio(y_aligned, sr, frame_period=WORLD_FRAME_PERIOD_MS)
    orig_f0 = pw.stonemask(y_aligned, _f0, t, sr)
    orig_f0 = clean_f0_octave_jumps(orig_f0, max_jump_semitones=7.0, median_win=5)
    sp = pw.cheaptrick(y_aligned, orig_f0, t, sr)
    ap = pw.d4c(y_aligned, orig_f0, t, sr)

    # Build target MIDI F0 contour aligned to phrase notes
    n_frames = len(t)
    melody_f0 = np.zeros(n_frames, dtype=np.float64)
    vib_mod = np.ones(n_frames, dtype=np.float64)

    for note in phrase["notes"]:
        n_start = float(note["relStart"])
        n_end = float(note["relEnd"])
        n_dur = n_end - n_start
        hz = midi_to_hz(note["pitch"])
        mask = (t >= n_start) & (t < n_end)
        melody_f0[mask] = hz

        # Gentle 5.2Hz vibrato on sustained notes (> 0.35s) after 0.15s onset delay
        if n_dur >= VIBRATO_MIN_NOTE_SEC:
            vib_mask = (t >= (n_start + VIBRATO_DELAY_SEC)) & (t < n_end)
            if np.any(vib_mask):
                dt_local = t[vib_mask] - (n_start + VIBRATO_DELAY_SEC)
                ramp = np.minimum(1.0, dt_local / 0.15)
                cents = ramp * VIBRATO_CENTS * np.sin(2.0 * math.pi * VIBRATO_HZ * dt_local)
                vib_mod[vib_mask] = 2.0 ** (cents / 1200.0)

    # Preserve voiced/unvoiced consonants: only sing pitch where speech is voiced
    # or has clear spectral energy (keeps consonants crisp and rests silent)
    frame_energy = np.mean(sp, axis=1)
    energy_thresh = float(np.percentile(frame_energy, 20)) * 2.5 + 1e-10
    speech_active = (orig_f0 > 0.0) | (frame_energy > energy_thresh)

    target_f0 = np.where(speech_active & (melody_f0 > 0.0), melody_f0, 0.0)
    target_f0 = clean_f0_octave_jumps(target_f0, max_jump_semitones=7.0, median_win=3)
    target_f0 = smooth_f0_curve(target_f0, WORLD_FRAME_PERIOD_MS, PORTAMENTO_MS)
    target_f0 = target_f0 * np.where(target_f0 > 0.0, vib_mod, 1.0)

    # Synthesize melody-accurate singing vocal
    sung = pw.synthesize(target_f0, sp, ap, sr, frame_period=WORLD_FRAME_PERIOD_MS)
    sung = np.nan_to_num(sung, nan=0.0, posinf=0.0, neginf=0.0).astype(np.float32)

    # 15ms anti-click fade-in/out on phrase boundaries
    fade_n = min(int(sr * 0.015), len(sung) // 4)
    if fade_n > 1:
        ramp = np.linspace(0.0, 1.0, fade_n, dtype=np.float32)
        sung[:fade_n] *= ramp
        sung[-fade_n:] *= ramp[::-1]

    return sung


def stage_synthesize_guide_vocal(
    job: dict[str, Any],
    inst_duration_sec: float | None,
    work_dir: Path,
    reporter: ProgressReporter,
) -> dict[str, Any]:
    import numpy as np  # type: ignore
    import soundfile as sf  # type: ignore

    guide_wav = work_dir / "guide_vocals.wav"
    guide_raw = get_opt(job, "guideVocalPath", "guide_vocal_path")
    if guide_raw and Path(str(guide_raw)).is_file():
        src = Path(str(guide_raw))
        reporter.emit("synthesize_guide_vocal", 42, f"正在加载自有清唱干声：{src.name}")
        convert_to_standard_wav(src, guide_wav)
        reporter.emit("synthesize_guide_vocal", 58, "自有干声就绪。")
        return {"guideWav": guide_wav, "engine": "user_guide_vocal", "phraseCount": 0}

    song_plan = get_opt(job, "songPlan", "song_plan", default={}) or {}
    bpm = float(get_opt(job, "bpm", default=song_plan.get("bpm", 120.0)) or 120.0)
    lyrics_fallback = str(get_opt(job, "lyrics", default=song_plan.get("lyrics", "")) or "")
    tts_voice = str(get_opt(job, "ttsVoice", "tts_voice", default=DEFAULT_TTS_VOICE) or DEFAULT_TTS_VOICE)

    notes = extract_melody_notes(song_plan, lyrics_fallback, bpm)
    phrases = group_notes_into_phrases(notes, bpm)
    if not phrases:
        raise RuntimeError("主旋律乐谱为空，无法合成歌唱干声。")

    max_melody_sec = max(p["endSec"] for p in phrases) + 1.0
    total_sec = max(max_melody_sec, float(inst_duration_sec or 0.0))
    canvas = np.zeros(int(round(total_sec * TARGET_SR)) + TARGET_SR, dtype=np.float32)

    phrase_dir = work_dir / "phrases"
    phrase_dir.mkdir(parents=True, exist_ok=True)
    total_phrases = len(phrases)

    for idx, phrase in enumerate(phrases, start=1):
        pct = 28 + int((idx / total_phrases) * 28)
        reporter.emit(
            "synthesize_guide_vocal",
            pct,
            f"旋律音高移植合成中（第 {idx}/{total_phrases} 句：{phrase['text'][:14]}）...",
        )
        tts_wav = phrase_dir / f"phrase_{idx:03d}_tts.wav"
        synthesize_tts_phrase_wav(phrase["text"], tts_wav, phrase_dir, voice=tts_voice)
        sung_phrase = pitch_transplant_phrase(tts_wav, phrase)

        start_sample = max(0, int(round(phrase["startSec"] * TARGET_SR)))
        end_sample = start_sample + len(sung_phrase)
        if end_sample > len(canvas):
            canvas = np.pad(canvas, (0, end_sample - len(canvas)))
        canvas[start_sample:end_sample] += sung_phrase

    # Trim to actual content or accompaniment length and normalize gently
    final_len = int(round(total_sec * TARGET_SR))
    canvas = canvas[: max(final_len, int(round(max_melody_sec * TARGET_SR)))]
    peak = float(np.max(np.abs(canvas))) if canvas.size else 0.0
    if peak > 1e-6:
        canvas = canvas * (0.85 / peak)

    stereo = np.stack([canvas, canvas], axis=1)
    sf.write(str(guide_wav), stereo, TARGET_SR, subtype="PCM_16")
    reporter.emit("synthesize_guide_vocal", 58, f"旋律歌唱干声合成完成（共 {total_phrases} 句）。")
    return {"guideWav": guide_wav, "engine": "edge_tts_pyworld", "phraseCount": total_phrases}


def _shutdown_preview_daemon_if_running(job: dict[str, Any], work_dir: Path) -> None:
    """Release VRAM held by voice_daemon before running heavy ACE-Step on 6GB GPU."""
    import urllib.request

    candidates: list[Path] = []
    daemon_raw = get_opt(job, "previewDaemonFile", "preview_daemon_file")
    if daemon_raw:
        candidates.append(Path(str(daemon_raw)))
    for anchor_raw in (get_opt(job, "runtimeDir", "runtime_dir"), str(work_dir)):
        if not anchor_raw:
            continue
        p = Path(str(anchor_raw)).resolve()
        for parent in [p, *list(p.parents)[:4]]:
            cand = parent / "jobs" / "preview" / "daemon.json"
            if cand.is_file() and cand not in candidates:
                candidates.append(cand)

    for state_file in candidates:
        if not state_file.is_file():
            continue
        try:
            st = json.loads(state_file.read_text(encoding="utf-8"))
            port = int(st.get("port") or 0)
            token = str(st.get("token") or "")
            if port > 0 and token:
                req = urllib.request.Request(
                    f"http://127.0.0.1:{port}/shutdown",
                    data=b"{}",
                    headers={"X-Daemon-Token": token},
                    method="POST",
                )
                with urllib.request.urlopen(req, timeout=5):
                    pass
        except Exception:
            pass


def _locate_acestep_checkpoint_dir(job: dict[str, Any], py_exe: str, work_dir: Path) -> str | None:
    explicit = get_opt(job, "aceStepCheckpointDir", "acestep_checkpoint_dir")
    if explicit and Path(str(explicit)).is_dir():
        return str(Path(str(explicit)).resolve())
    for anchor_raw in (get_opt(job, "runtimeDir", "runtime_dir"), py_exe, str(work_dir)):
        if not anchor_raw:
            continue
        p = Path(str(anchor_raw)).resolve()
        for parent in [p, *list(p.parents)[:4]]:
            cand = parent / "engines" / "ace-step" / "checkpoints"
            if cand.is_dir():
                return str(cand)
    return None


def try_run_acestep_generation(
    job: dict[str, Any],
    song_plan: dict[str, Any],
    title: str,
    work_dir: Path,
    reporter: ProgressReporter,
) -> Path | None:
    """Attempt end-to-end original song generation via ACE-Step (isolated venv or current Python)."""
    acestep_py_raw = get_opt(job, "aceStepPython", "acestep_python")
    py_exe = str(acestep_py_raw) if (acestep_py_raw and Path(str(acestep_py_raw)).is_file()) else sys.executable
    ckpt_dir = _locate_acestep_checkpoint_dir(job, py_exe, work_dir)

    # Free any warm preview daemon VRAM before ACE-Step (peaks near 6GB on RTX 2060)
    _shutdown_preview_daemon_if_running(job, work_dir)
    cleanup_gpu_memory()

    style = str(get_opt(job, "style", default=song_plan.get("style", "jpop")) or "jpop")
    bpm = int(get_opt(job, "bpm", default=song_plan.get("bpm", 120)) or 120)
    lyrics = str(get_opt(job, "lyrics", default=song_plan.get("lyrics", "")) or "").strip()
    clip_mode = str(get_opt(job, "clipMode", "clip_mode", default="chorus")).strip().lower()
    duration_sec = 30.0 if clip_mode == "chorus" else 60.0

    style_tags_map = {
        "jpop": "anime j-pop, female vocal, bright electric piano, upbeat drums, synth bass, catchy chorus, clean studio mix",
        "folk": "chinese indie folk, female vocal, acoustic guitar, warm strings, gentle percussion, intimate studio mix",
        "synthpop": "cyber synthpop, female vocal, sparkling arpeggio synth, punchy electronic beat, dreamy pad, modern pop",
        "piano": "emotional piano ballad, female vocal, grand piano, lush strings, expressive, studio reverb",
    }
    prompt_tags = style_tags_map.get(style.lower(), f"{style}, female vocal, pop, {bpm} bpm, clean studio mix")
    if not lyrics:
        lyrics = f"[verse]\n{title}\n[chorus]\n{title}"

    out_wav = work_dir / "acestep_raw.wav"
    runner_script = work_dir / "_run_acestep.py"
    runner_code = (
        "import os, sys, json\n"
        "cfg = json.loads(open(sys.argv[1], 'r', encoding='utf-8').read())\n"
        "if not os.environ.get('HF_ENDPOINT'):\n"
        "    os.environ['HF_ENDPOINT'] = 'https://hf-mirror.com'\n"
        "from acestep.pipeline_ace_step import ACEStepPipeline\n"
        "ckpt = cfg.get('ckptDir') or ''\n"
        "pipe = ACEStepPipeline(\n"
        "    checkpoint_dir=ckpt,\n"
        "    device_id=0,\n"
        "    dtype='bfloat16',\n"
        "    torch_compile=False,\n"
        "    cpu_offload=True,\n"
        "    overlapped_decode=True,\n"
        ")\n"
        "if hasattr(pipe, 'load_checkpoint'):\n"
        "    pipe.load_checkpoint(ckpt)\n"
        "pipe(\n"
        "    format='wav',\n"
        "    audio_duration=float(cfg['duration']),\n"
        "    prompt=cfg['prompt'],\n"
        "    lyrics=cfg['lyrics'],\n"
        "    infer_step=27,\n"
        "    guidance_scale=15.0,\n"
        "    scheduler_type='euler',\n"
        "    cfg_type='apg',\n"
        "    omega_scale=10.0,\n"
        "    manual_seeds=[42],\n"
        "    save_path=cfg['outWav'],\n"
        "    batch_size=1,\n"
        ")\n"
    )
    cfg_file = work_dir / "_acestep_cfg.json"
    cfg_file.write_text(
        json.dumps(
            {
                "ckptDir": ckpt_dir or "",
                "duration": duration_sec,
                "prompt": prompt_tags,
                "lyrics": lyrics,
                "outWav": str(out_wav),
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    runner_script.write_text(runner_code, encoding="utf-8")

    reporter.emit("render_accompaniment", 12, f"正在调用 ACE-Step 端到端 AI 编曲演唱大模型（{int(duration_sec)}s）...")
    env = dict(os.environ)
    env["PYTHONIOENCODING"] = "utf-8"
    env["PYTHONUTF8"] = "1"
    if not env.get("HF_ENDPOINT"):
        env["HF_ENDPOINT"] = "https://hf-mirror.com"

    run_cmd([py_exe, str(runner_script), str(cfg_file)], cwd=work_dir, timeout=1200, env=env)
    if not out_wav.is_file() or out_wav.stat().st_size == 0:
        raise RuntimeError("ACE-Step 执行完成但未生成音频文件。")
    return out_wav


def compute_waveform_envelope(audio_wav: Path, bins: int = 32) -> list[float]:
    """Compute a normalized 32-bin peak envelope [0.05..1.0] for Mini DAW visualization."""
    import numpy as np  # type: ignore
    import soundfile as sf  # type: ignore

    try:
        data, _ = sf.read(str(audio_wav), dtype="float32", always_2d=True)
        mono = np.mean(np.abs(data), axis=1)
        if mono.size < bins:
            return [0.2] * bins
        chunks = np.array_split(mono, bins)
        peaks = np.array([float(np.percentile(c, 92)) if c.size else 0.0 for c in chunks], dtype=np.float32)
        max_p = float(np.max(peaks)) if peaks.size else 0.0
        if max_p <= 1e-6:
            return [0.05] * bins
        norm = peaks / max_p
        return [round(max(0.05, min(1.0, float(v))), 3) for v in norm]
    except Exception:
        return [0.2] * bins


def export_stem_mp3(src_wav: Path, dst_mp3: Path, bitrate: str = "128k") -> Path:
    ffmpeg = require_ffmpeg()
    dst_mp3.parent.mkdir(parents=True, exist_ok=True)
    tmp = dst_mp3.with_suffix(".tmp.mp3")
    run_cmd(
        [
            ffmpeg,
            "-y",
            "-i",
            str(src_wav),
            "-ar",
            str(TARGET_SR),
            "-ac",
            "2",
            "-c:a",
            "libmp3lame",
            "-b:a",
            bitrate,
            str(tmp),
        ],
        timeout=180,
    )
    os.replace(tmp, dst_mp3)
    return dst_mp3


def render_single_midi_to_wav(
    midi_path: Path,
    out_wav: Path,
    fs_bin: str | None,
    sf_path: str | None,
    work_dir: Path,
) -> Path:
    if fs_bin and sf_path:
        raw_wav = out_wav.with_suffix(".fs.wav")
        run_cmd(
            [
                fs_bin,
                "-ni",
                "-g",
                "0.85",
                "-F",
                str(raw_wav),
                "-r",
                str(TARGET_SR),
                sf_path,
                str(midi_path),
            ],
            cwd=work_dir,
            timeout=180,
        )
        if raw_wav.is_file() and raw_wav.stat().st_size > 0:
            convert_to_standard_wav(raw_wav, out_wav)
            return out_wav
    synthesize_midi_builtin(midi_path, out_wav)
    return out_wav


def build_mini_daw_stems(
    job: dict[str, Any],
    vocals_wav: Path,
    inst_wav: Path | None,
    work_dir: Path,
) -> list[dict[str, Any]]:
    """Render lightweight per-track MP3 stems + 32-bin waveform envelopes for Mini DAW."""
    stems_dir = work_dir / "stems"
    stems_dir.mkdir(parents=True, exist_ok=True)
    stems: list[dict[str, Any]] = []

    def _add_stem(stem_id: str, wav_path: Path) -> None:
        if not wav_path.is_file() or wav_path.stat().st_size == 0:
            return
        label, icon = STEM_META.get(stem_id, (stem_id, "🎵"))
        mp3_path = stems_dir / f"{stem_id}.mp3"
        export_stem_mp3(wav_path, mp3_path, bitrate="128k")
        stems.append(
            {
                "id": stem_id,
                "label": label,
                "icon": icon,
                "filePath": str(mp3_path.resolve()),
                "durationSec": round(probe_duration_seconds(mp3_path) or 0.0, 2),
                "envelope": compute_waveform_envelope(wav_path, bins=32),
            }
        )

    # Always include vocals stem first
    _add_stem("vocals", vocals_wav)

    track_midis = get_opt(job, "trackMidis", "track_midis")
    if isinstance(track_midis, dict) and track_midis:
        fs_bin, sf_path = locate_fluidsynth_assets(job, work_dir)
        ordered_ids = ["piano", "guitar", "bass", "drums", "pad"]
        extra_ids = [k for k in track_midis.keys() if k not in ordered_ids]
        for tid in [*ordered_ids, *extra_ids]:
            raw_m = track_midis.get(tid)
            if not raw_m or not Path(str(raw_m)).is_file():
                continue
            try:
                wav_out = stems_dir / f"{tid}.wav"
                render_single_midi_to_wav(Path(str(raw_m)), wav_out, fs_bin, sf_path, stems_dir)
                _add_stem(tid, wav_out)
            except Exception:
                continue
    elif inst_wav is not None and inst_wav.is_file():
        _add_stem("accompaniment", inst_wav)

    return stems


def run_mix_stems_mode(mix_json_path: Path) -> int:
    """Fast (~1-2s) FFmpeg multitrack stem remix triggered from Mini DAW panel."""
    if not mix_json_path.is_file():
        sys.stdout.write(json.dumps({"ok": False, "error": f"Mix JSON not found: {mix_json_path}"}, ensure_ascii=False) + "\n")
        return 1

    try:
        cfg = json.loads(mix_json_path.read_text(encoding="utf-8"))
        raw_stems = cfg.get("stems") or []
        output_mp3_raw = str(get_opt(cfg, "outputMp3", "output_mp3", default="")).strip()
        if not output_mp3_raw:
            raise ValueError("Missing outputMp3 in mix JSON.")
        output_mp3 = Path(output_mp3_raw)
        target_lufs = float(get_opt(cfg, "targetLufs", "target_lufs", default=-14.0))
        title = str(get_opt(cfg, "title", default="Hachioji Mini DAW Mix"))

        active: list[tuple[Path, float]] = []
        for item in raw_stems:
            if not isinstance(item, dict):
                continue
            if to_bool(item.get("muted"), False):
                continue
            fp_raw = str(item.get("filePath") or "").strip()
            if not fp_raw or not Path(fp_raw).is_file():
                continue
            if "gainDb" in item and item["gainDb"] is not None:
                lin_gain = float(10.0 ** (float(item["gainDb"]) / 20.0))
            else:
                lin_gain = float(item.get("gain", 1.0))
            lin_gain = max(0.0, min(4.0, lin_gain))
            if lin_gain <= 0.001:
                continue
            active.append((Path(fp_raw).resolve(), lin_gain))

        if not active:
            raise ValueError("至少需要保留一条未静音且音量大于 0 的音轨才能导出混音。")

        ffmpeg = require_ffmpeg()
        output_mp3.parent.mkdir(parents=True, exist_ok=True)

        def _encode_mix(bitrate: str) -> Path:
            tmp_mp3 = output_mp3.with_suffix(".tmp.mp3")
            cmd: list[str] = [ffmpeg, "-y"]
            for p, _ in active:
                cmd.extend(["-i", str(p)])
            filters: list[str] = []
            labels: list[str] = []
            for idx, (_, gain) in enumerate(active):
                lbl = f"s{idx}"
                filters.append(f"[{idx}:a]volume={gain:.4f}[{lbl}]")
                labels.append(f"[{lbl}]")
            if len(active) == 1:
                filters.append(f"{labels[0]}loudnorm=I={target_lufs:.1f}:TP=-1.5:LRA=11[out]")
            else:
                filters.append(
                    f"{''.join(labels)}amix=inputs={len(active)}:duration=longest:dropout_transition=2:normalize=0,"
                    f"loudnorm=I={target_lufs:.1f}:TP=-1.5:LRA=11[out]"
                )
            cmd.extend(
                [
                    "-filter_complex",
                    ";".join(filters),
                    "-map",
                    "[out]",
                    "-ar",
                    str(TARGET_SR),
                    "-ac",
                    "2",
                    "-c:a",
                    "libmp3lame",
                    "-b:a",
                    bitrate,
                    "-metadata",
                    f"title={title}",
                    str(tmp_mp3),
                ]
            )
            run_cmd(cmd, timeout=120)
            os.replace(tmp_mp3, output_mp3)
            return output_mp3

        br_used = "192k"
        _encode_mix(br_used)
        size_bytes = output_mp3.stat().st_size
        if size_bytes > MAX_QQ_MP3_BYTES:
            br_used = "128k"
            _encode_mix(br_used)
            size_bytes = output_mp3.stat().st_size

        dur = probe_duration_seconds(output_mp3)
        payload = {
            "ok": True,
            "outputMp3": str(output_mp3.resolve()),
            "sizeBytes": size_bytes,
            "sizeMB": round(size_bytes / (1024 * 1024), 2),
            "bitrate": br_used,
            "durationSec": round(dur, 2) if dur is not None else None,
            "activeStems": len(active),
        }
        sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
        sys.stdout.flush()
        return 0
    except Exception as exc:
        sys.stdout.write(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False) + "\n")
        sys.stdout.flush()
        return 1


def main() -> int:
    configure_stdio()
    parser = argparse.ArgumentParser(description="Run 4-stage original song synthesis & cover pipeline.")
    parser.add_argument("--job-json", dest="job_json", default=None, help="Path to job JSON file.")
    parser.add_argument("--mix-stems", dest="mix_stems", default=None, help="Fast Mini DAW stem remix JSON path.")
    args = parser.parse_args()

    if args.mix_stems:
        return run_mix_stems_mode(Path(args.mix_stems))

    if not args.job_json:
        sys.stderr.write("Either --job-json or --mix-stems is required.\n")
        return 1

    job_path = Path(args.job_json)
    if not job_path.is_file():
        sys.stderr.write(f"Job JSON file not found: {job_path}\n")
        return 1

    job = json.loads(job_path.read_text(encoding="utf-8"))
    progress_file_raw = get_opt(job, "progressFile", "progress_file")
    reporter = ProgressReporter(Path(progress_file_raw) if progress_file_raw else None)

    try:
        song_plan = get_opt(job, "songPlan", "song_plan", default={}) or {}
        title = str(
            get_opt(job, "title", default=song_plan.get("title") or get_opt(job, "query", default="原创歌曲"))
        ).strip() or "原创歌曲"

        original_engine = str(
            get_opt(job, "originalEngine", "original_engine", default="fluidsynth") or "fluidsynth"
        ).strip().lower()
        vc_engine = str(get_opt(job, "vcEngine", "vc_engine", default="rvc") or "rvc").strip().lower()
        ref_audio_raw = str(get_opt(job, "refAudioPath", "ref_audio_path", default="") or "").strip()
        ref_audio_path = Path(ref_audio_raw) if (ref_audio_raw and Path(ref_audio_raw).is_file()) else None
        seed_vc_dir_raw = get_opt(job, "seedVcDir", "seed_vc_dir")
        seed_vc_steps = max(10, min(60, int(get_opt(job, "seedVcSteps", "seed_vc_steps", default=35))))
        seed_vc_cfg = max(0.1, min(1.5, float(get_opt(job, "seedVcCfg", "seed_vc_cfg", default=0.7))))
        separator_model = str(
            get_opt(job, "separatorModel", "separator_model", default="UVR-MDX-NET-Inst_HQ_3.onnx")
        ).strip()

        model_pth_raw = str(get_opt(job, "modelPth", "model_pth", default="")).strip()
        model_pth = Path(model_pth_raw) if model_pth_raw else None
        if vc_engine != "seed_vc" and (model_pth is None or not model_pth.is_file()):
            raise ValueError("Job JSON missing required field 'modelPth'.")
        model_index_raw = get_opt(job, "modelIndex", "model_index")
        model_index = Path(str(model_index_raw)) if model_index_raw else None

        sing_mode = str(get_opt(job, "singMode", "sing_mode", default="with_inst")).strip().lower()
        if sing_mode not in ("acapella", "with_inst"):
            sing_mode = "with_inst"

        clip_mode = str(get_opt(job, "clipMode", "clip_mode", default="chorus")).strip().lower()
        comfort_pitch_mode = str(
            get_opt(job, "comfortPitchMode", "comfort_pitch_mode", default="manual")
        ).strip().lower()
        target_f0_hz = float(get_opt(job, "targetF0Hz", "target_f0_hz", default=520.0))
        manual_pitch = int(get_opt(job, "manualPitch", "manual_pitch", "pitch", default=0))
        pitch_override_raw = get_opt(job, "pitchOverride", "pitch_override")
        pitch_override = int(pitch_override_raw) if pitch_override_raw is not None else None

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

        output_mp3_raw = str(get_opt(job, "outputMp3", "output_mp3", default="")).strip()
        if not output_mp3_raw:
            raise ValueError("Job JSON missing required field 'outputMp3'.")
        output_mp3 = Path(output_mp3_raw)

        work_dir_raw = get_opt(job, "workDir", "work_dir")
        if work_dir_raw:
            work_dir = Path(str(work_dir_raw))
            work_dir.mkdir(parents=True, exist_ok=True)
        else:
            work_dir = Path(tempfile.mkdtemp(prefix="hachioji_orig_"))

        # Optional ACE-Step end-to-end original song generation path
        original_engine_used = "fluidsynth"
        original_fallback_reason: str | None = None
        s1: dict[str, Any] | None = None
        s2: dict[str, Any] | None = None

        if original_engine == "ace_step":
            try:
                ace_wav = try_run_acestep_generation(job, song_plan, title, work_dir, reporter)
                assert ace_wav is not None
                ace_std = work_dir / "acestep_std.wav"
                convert_to_standard_wav(ace_wav, ace_std)
                reporter.emit("synthesize_guide_vocal", 40, "ACE-Step 原创生成完成，正在分离人声以套用专属音色...")
                voc_wav, inst_wav = stage_separate(ace_std, separator_model, work_dir, reporter)
                s1 = {"instWav": inst_wav if sing_mode != "acapella" else None, "source": "ace_step"}
                s2 = {"guideWav": voc_wav, "engine": "ace_step", "phraseCount": 0}
                original_engine_used = "ace_step"
            except Exception as ace_err:
                original_fallback_reason = f"ACE-Step 不可用已降级至 FluidSynth/旋律移植：{ace_err}"
                cleanup_gpu_memory()
                reporter.emit("render_accompaniment", 8, "ACE-Step 降级切换至 FluidSynth + 旋律音高移植流水线...")

        if s1 is None or s2 is None:
            # Stage 1: Render accompaniment
            s1 = stage_render_accompaniment(
                job=job,
                sing_mode=sing_mode,
                work_dir=work_dir,
                reporter=reporter,
            )

            # Stage 2: Synthesize pitch-guided singing vocal
            s2 = stage_synthesize_guide_vocal(
                job=job,
                inst_duration_sec=s1.get("durationSec"),
                work_dir=work_dir,
                reporter=reporter,
            )

        # Comfort pitch adjustment (keep 0 when melody already aligns to companion MIDI,
        # or gently adjust in acapella / user-guide mode)
        median_f0, f0_engine = estimate_median_f0_hz(s2["guideWav"])
        if pitch_override is not None:
            applied_pitch = max(-24, min(24, int(pitch_override)))
            pitch_reason = f"手动指定移调 {applied_pitch:+d} 半音"
        elif sing_mode == "with_inst" and s2["engine"] in ("edge_tts_pyworld", "ace_step"):
            applied_pitch = max(-12, min(12, manual_pitch))
            pitch_reason = f"与原创伴奏严格对调（移调 {applied_pitch:+d} 半音）"
        else:
            applied_pitch, pitch_reason = compute_comfort_pitch_shift(
                median_f0_hz=median_f0,
                comfort_mode=comfort_pitch_mode,
                target_f0_hz=target_f0_hz,
                manual_pitch=manual_pitch,
                pitch_override=None,
            )

        # Guard #1: pre-clean guide vocal before VC (-3.0 dBFS + 80Hz HPF + noise gate)
        guide_clean = work_dir / "guide_vc_ready.wav"
        prepare_clean_vc_input(s2["guideWav"], guide_clean, target_peak_db=-3.0)

        # Stage 3: Voice conversion (Seed-VC zero-shot OR classic RVC v2)
        rvc_vocals: Path | None = None
        rvc_backend = "none"
        vc_engine_used = "rvc"
        if vc_engine == "seed_vc" and ref_audio_path is not None:
            try:
                from seed_vc_engine import run_seed_vc_singing  # noqa: E402

                reporter.emit("rvc_infer", 68, f"正在用 Seed-VC 44.1kHz 将原创主唱换成专属音色...")
                seed_raw = work_dir / "orig_seed_vc_raw.wav"
                seed_wav = work_dir / "orig_rvc_vocals.wav"
                run_seed_vc_singing(
                    source_wav=guide_clean,
                    ref_audio=ref_audio_path,
                    out_wav=seed_raw,
                    pitch_shift=applied_pitch,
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
                reporter.emit("rvc_infer", 86, "Seed-VC 原创主唱换声完成。")
            except Exception:
                cleanup_gpu_memory()
                if model_pth is None or not model_pth.is_file():
                    raise

        if rvc_vocals is None:
            assert model_pth is not None
            rvc_vocals, rvc_backend = stage_rvc_infer(
                vocals_wav=guide_clean,
                model_pth=model_pth,
                model_index=model_index,
                pitch=applied_pitch,
                f0_method=f0_method,
                index_rate=index_rate,
                protect=protect,
                work_dir=work_dir,
                reporter=reporter,
                rmvpe_path=str(rmvpe_path) if rmvpe_path else None,
            )
            vc_engine_used = "rvc"

        # Stage 4: Studio mastering & mix
        inst_wav_for_mix = s1["instWav"] if s1["instWav"] else rvc_vocals
        mix_info = stage_master_and_mix(
            rvc_vocals=rvc_vocals,
            instrumental_wav=inst_wav_for_mix,
            output_mp3=output_mp3,
            sing_mode=sing_mode,
            clipped=(clip_mode == "chorus"),
            enable_auto_master=enable_auto_master,
            de_ess_strength=de_ess_strength,
            air_boost_db=air_boost_db,
            room_reverb=room_reverb,
            warmth_db=warmth_db,
            target_lufs=target_lufs,
            vocal_gain_db=vocal_gain_db,
            inst_gain_db=inst_gain_db,
            vst3_plugin_path=str(vst3_plugin_path) if vst3_plugin_path else None,
            title=title,
            work_dir=work_dir,
            reporter=reporter,
        )

        # Build Mini DAW per-track stems + 32-bin waveform envelopes
        stems_list = build_mini_daw_stems(
            job=job,
            vocals_wav=rvc_vocals,
            inst_wav=s1.get("instWav"),
            work_dir=work_dir,
        )

        final_result = {
            "ok": True,
            "jobType": "original",
            "title": title,
            "songTitle": title,
            "singMode": sing_mode,
            "clipMode": clip_mode,
            "accompanimentSource": s1["source"],
            "guideVocalEngine": s2["engine"],
            "phraseCount": s2["phraseCount"],
            "detectedF0Hz": median_f0,
            "f0Engine": f0_engine,
            "pitch": applied_pitch,
            "appliedPitch": applied_pitch,
            "pitchReason": pitch_reason,
            "originalEngineUsed": original_engine_used,
            "originalFallbackReason": original_fallback_reason,
            "vcEngineUsed": vc_engine_used,
            "rvcBackend": rvc_backend,
            "stems": stems_list,
            **mix_info,
        }
        reporter.emit("done", 100, f"原创歌曲制作完成：{title}（{mix_info['sizeMB']} MB）", final_result)
        sys.stdout.write("RESULT:" + json.dumps(final_result, ensure_ascii=False) + "\n")
        sys.stdout.flush()
        return 0
    except Exception as exc:
        err_msg = str(exc)
        reporter.emit("failed", 0, f"原创制作失败：{err_msg}", {"ok": False, "error": err_msg})
        sys.stderr.write(traceback.format_exc() + "\n")
        sys.stderr.flush()
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
