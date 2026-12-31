#!/usr/bin/env python3
"""Sync Hakimipara console cat voice (socialV2.voice.tts) into a local 7s reference WAV for Seed-VC/F5-TTS."""

import argparse
import asyncio
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

DEFAULT_REF_TEXT = (
    "主人你好呀，今天的心情怎么样呢？"
    "不管外面是晴天还是下雨，我都想用最温柔的声音陪在你身边，给你唱一首好听的歌。"
)


def _find_ffmpeg() -> str:
    return shutil.which("ffmpeg") or "ffmpeg"


def _convert_to_wav44k(src: Path, dst: Path) -> None:
    dst.parent.mkdir(parents=True, exist_ok=True)
    tmp = dst.with_suffix(".tmp.wav")
    cmd = [
        _find_ffmpeg(),
        "-y",
        "-i",
        str(src),
        "-vn",
        "-ac",
        "1",
        "-ar",
        "44100",
        "-sample_fmt",
        "s16",
        str(tmp),
    ]
    res = subprocess.run(cmd, capture_output=True, text=True)
    if res.returncode != 0 or not tmp.exists():
        raise RuntimeError(f"ffmpeg 转码失败: {(res.stderr or res.stdout)[-240:]}")
    os.replace(tmp, dst)


async def _synth_edge_tts(text: str, voice: str, rate: str, pitch: str, out_mp3: Path) -> None:
    import edge_tts

    kwargs = {}
    if rate:
        kwargs["rate"] = rate
    if pitch:
        kwargs["pitch"] = pitch
    comm = edge_tts.Communicate(text, voice or "zh-CN-XiaoyiNeural", **kwargs)
    await comm.save(str(out_mp3))


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--voice", default="zh-CN-XiaoyiNeural")
    parser.add_argument("--rate", default="+0%")
    parser.add_argument("--pitch", default="+0Hz")
    parser.add_argument("--engine", default="edge")
    parser.add_argument("--ref-audio", default="")
    parser.add_argument("--ref-text", default="")
    parser.add_argument("--voice-sig", default="")
    parser.add_argument("--out-wav", required=True)
    parser.add_argument("--out-json", required=True)
    args = parser.parse_args()

    out_wav = Path(args.out_wav).resolve()
    out_json = Path(args.out_json).resolve()
    ref_text = (args.ref_text or "").strip() or DEFAULT_REF_TEXT

    try:
        used_source = "edge_tts"
        if args.ref_audio and Path(args.ref_audio).is_file():
            _convert_to_wav44k(Path(args.ref_audio), out_wav)
            used_source = "gptsovits_ref"
        else:
            with tempfile.TemporaryDirectory(prefix="hakimi-voice-sync-") as td:
                tmp_mp3 = Path(td) / "ref.mp3"
                voice_name = (args.voice or "").strip() or "zh-CN-XiaoyiNeural"
                rate_val = (args.rate or "").strip() or "+0%"
                pitch_val = (args.pitch or "").strip() or "+0Hz"
                try:
                    asyncio.run(_synth_edge_tts(ref_text, voice_name, rate_val, pitch_val, tmp_mp3))
                except Exception:
                    asyncio.run(_synth_edge_tts(ref_text, "zh-CN-XiaoyiNeural", "+0%", "+0Hz", tmp_mp3))
                _convert_to_wav44k(tmp_mp3, out_wav)

        size_bytes = out_wav.stat().st_size if out_wav.exists() else 0
        meta = {
            "id": "hakimi-host-voice",
            "name": f"哈基米猫猫原声 ({args.voice or args.engine or 'edge'})",
            "refText": ref_text,
            "voiceSig": args.voice_sig,
            "hostEngine": args.engine,
            "hostVoice": args.voice,
            "hostRate": args.rate,
            "hostPitch": args.pitch,
            "source": used_source,
            "sizeBytes": size_bytes,
        }
        tmp_meta = out_json.with_suffix(".tmp.json")
        tmp_meta.write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(tmp_meta, out_json)

        print(json.dumps({
            "ok": True,
            "refAudioPath": str(out_wav),
            "refText": ref_text,
            "source": used_source,
            "sizeBytes": size_bytes,
            "voiceSig": args.voice_sig,
        }, ensure_ascii=False))
        return 0
    except Exception as exc:
        print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False))
        return 1


if __name__ == "__main__":
    sys.exit(main())
