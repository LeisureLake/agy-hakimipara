#!/usr/bin/env python3
"""Environment and model inventory checker for Hachioji Vocal Studio.

Fast non-importing `find_spec` + `importlib.metadata` probing keeps cold-start
latency well under 10 seconds while still verifying real PyTorch CUDA GPU
availability. Pass `--deep` to run full module imports.
"""

from __future__ import annotations

import argparse
import importlib
import importlib.metadata
import importlib.util
import json
import os
import platform
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Any


def configure_stdio() -> None:
    """Ensure stdout/stderr use UTF-8 on Windows to avoid GBK encoding errors."""
    for stream in (sys.stdout, sys.stderr):
        try:
            if hasattr(stream, "reconfigure"):
                stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass


def get_package_version(dist_names: list[str]) -> str | None:
    for name in dist_names:
        try:
            return importlib.metadata.version(name)
        except importlib.metadata.PackageNotFoundError:
            continue
        except Exception:
            continue
    return None


def has_module_spec(module_name: str) -> bool:
    """Fast non-importing check whether a module (or its parent package) is installed."""
    try:
        return importlib.util.find_spec(module_name) is not None
    except Exception:
        return False


def check_torch() -> dict[str, Any]:
    info: dict[str, Any] = {
        "installed": False,
        "version": None,
        "cudaAvailable": False,
        "cudaVersion": None,
        "deviceCount": 0,
        "deviceName": None,
        "vramGB": None,
        "error": None,
    }
    try:
        import torch  # type: ignore

        info["installed"] = True
        info["version"] = getattr(torch, "__version__", None)
        info["cudaVersion"] = getattr(torch.version, "cuda", None)
        cuda_ok = bool(torch.cuda.is_available())
        info["cudaAvailable"] = cuda_ok
        if cuda_ok:
            info["deviceCount"] = int(torch.cuda.device_count())
            props = torch.cuda.get_device_properties(0)
            info["deviceName"] = str(props.name)
            info["vramGB"] = round(props.total_memory / (1024**3), 2)
    except Exception as exc:
        info["error"] = str(exc)
    return info


def check_ffmpeg() -> dict[str, Any]:
    ffmpeg_path = shutil.which("ffmpeg")
    ffprobe_path = shutil.which("ffprobe")
    version: str | None = None
    if ffmpeg_path:
        try:
            proc = subprocess.run(
                [ffmpeg_path, "-version"],
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=10,
            )
            if proc.returncode == 0 and proc.stdout:
                version = proc.stdout.splitlines()[0].strip()
        except Exception:
            pass
    return {
        "installed": bool(ffmpeg_path),
        "path": ffmpeg_path,
        "ffprobePath": ffprobe_path,
        "version": version,
    }


def check_python_pkg(
    module_name: str,
    dist_names: list[str],
    deep: bool = False,
    cli_name: str | None = None,
) -> dict[str, Any]:
    cli_path = shutil.which(cli_name) if cli_name else None
    version = get_package_version(dist_names)
    installed = False
    error: str | None = None

    if deep:
        try:
            importlib.import_module(module_name)
            installed = True
        except Exception as exc:
            if cli_path:
                installed = True
            else:
                error = str(exc)
    else:
        if has_module_spec(module_name.split(".")[0]) or version or cli_path:
            installed = True
        else:
            error = f"No module named '{module_name}'"

    result: dict[str, Any] = {
        "installed": installed,
        "version": version,
        "error": error,
    }
    if cli_name is not None:
        result["cliPath"] = cli_path
    return result


def check_rvc(deep: bool = False) -> dict[str, Any]:
    """Probe supported RVC v2 inference backends in priority order."""
    candidates: list[tuple[str, str, str, list[str]]] = [
        ("infer_rvc_python", "infer_rvc_python", "infer_rvc_python", ["infer-rvc-python", "infer_rvc_python"]),
        ("rvc_python", "rvc_python", "rvc_python.infer", ["rvc-python", "rvc_python"]),
        ("inferrvc", "inferrvc", "inferrvc", ["inferrvc"]),
        ("rvc_inferpy", "rvc_inferpy", "rvc_inferpy", ["rvc-inferpy", "rvc_inferpy"]),
        ("rvc_core", "rvc", "rvc.infer.infer", ["rvc"]),
    ]
    checked: list[dict[str, Any]] = []
    for backend_name, top_pkg, module_path, dist_names in candidates:
        if deep:
            try:
                importlib.import_module(module_path)
                return {
                    "installed": True,
                    "backend": backend_name,
                    "module": module_path,
                    "version": get_package_version(dist_names),
                    "cliPath": shutil.which("rvc-cli") or shutil.which("rvc-python"),
                    "checked": checked,
                }
            except Exception as exc:
                checked.append({"backend": backend_name, "error": str(exc)})
        else:
            ver = get_package_version(dist_names)
            if has_module_spec(top_pkg) or ver:
                return {
                    "installed": True,
                    "backend": backend_name,
                    "module": module_path,
                    "version": ver,
                    "cliPath": shutil.which("rvc-cli") or shutil.which("rvc-python"),
                    "checked": checked,
                }
            checked.append({"backend": backend_name, "error": f"No module named '{top_pkg}'"})

    for cli_name in ("rvc-cli", "rvc-python", "inferrvc"):
        cli_path = shutil.which(cli_name)
        if cli_path:
            return {
                "installed": True,
                "backend": f"cli:{cli_name}",
                "module": None,
                "version": get_package_version([cli_name]),
                "cliPath": cli_path,
                "checked": checked,
            }

    return {
        "installed": False,
        "backend": None,
        "module": None,
        "version": None,
        "cliPath": None,
        "checked": checked,
    }


def scan_models(models_dir_raw: str | None) -> list[dict[str, Any]]:
    if not models_dir_raw:
        return []
    models_dir = Path(models_dir_raw)
    if not models_dir.is_dir():
        return []

    found: list[dict[str, Any]] = []
    entries = sorted(models_dir.iterdir(), key=lambda p: p.name.lower())

    for entry in entries:
        if entry.is_dir():
            pth_files = sorted(entry.glob("*.pth"), key=lambda p: p.stat().st_size, reverse=True)
            if not pth_files:
                continue
            index_files = sorted(entry.glob("*.index"), key=lambda p: p.stat().st_size, reverse=True)
            meta_file = entry / "model.json"
            meta: dict[str, Any] = {}
            if meta_file.is_file():
                try:
                    meta = json.loads(meta_file.read_text(encoding="utf-8"))
                except Exception:
                    meta = {}

            pth_path = pth_files[0]
            if isinstance(meta.get("pthFile"), str):
                candidate = entry / Path(meta["pthFile"]).name
                if candidate.is_file():
                    pth_path = candidate

            index_path = index_files[0] if index_files else None
            if isinstance(meta.get("indexFile"), str):
                candidate = entry / Path(meta["indexFile"]).name
                if candidate.is_file():
                    index_path = candidate

            size_mb = round(pth_path.stat().st_size / (1024 * 1024), 2)
            found.append(
                {
                    "id": entry.name,
                    "name": str(meta.get("name") or entry.name),
                    "pthPath": str(pth_path.resolve()),
                    "indexPath": str(index_path.resolve()) if index_path else None,
                    "sizeMB": size_mb,
                    "sourceUrl": meta.get("sourceUrl") or meta.get("pthUrl") or None,
                    "repoId": meta.get("repoId") or None,
                    "type": meta.get("type") or "downloaded",
                    "recipe": meta.get("recipe") if isinstance(meta.get("recipe"), dict) else None,
                }
            )
        elif entry.is_file() and entry.suffix.lower() == ".pth":
            stem = entry.stem
            sibling_index = entry.with_suffix(".index")
            size_mb = round(entry.stat().st_size / (1024 * 1024), 2)
            found.append(
                {
                    "id": stem,
                    "name": stem,
                    "pthPath": str(entry.resolve()),
                    "indexPath": str(sibling_index.resolve()) if sibling_index.is_file() else None,
                    "sizeMB": size_mb,
                    "sourceUrl": None,
                    "repoId": None,
                    "type": "local",
                    "recipe": None,
                }
            )

    return found


def check_fluidsynth(fluidsynth_dir_raw: str | None) -> dict[str, Any]:
    """Check FluidSynth binary and SoundFont (.sf3/.sf2) availability."""
    bin_path: str | None = None
    soundfonts: list[str] = []
    fs_dir = Path(fluidsynth_dir_raw) if fluidsynth_dir_raw else None

    if fs_dir and fs_dir.is_dir():
        for rel in ("bin/fluidsynth.exe", "bin/fluidsynth", "fluidsynth.exe", "fluidsynth"):
            cand = fs_dir / rel
            if cand.is_file():
                bin_path = str(cand.resolve())
                break
        for sf_dir in (fs_dir / "soundfonts", fs_dir):
            if sf_dir.is_dir():
                for ext in ("*.sf3", "*.sf2"):
                    for p in sorted(sf_dir.glob(ext)):
                        resolved = str(p.resolve())
                        if resolved not in soundfonts:
                            soundfonts.append(resolved)

    if not bin_path:
        which_fs = shutil.which("fluidsynth")
        if which_fs:
            bin_path = which_fs

    soundfont_path = soundfonts[0] if soundfonts else None
    return {
        "installed": bool(bin_path and soundfont_path),
        "binInstalled": bool(bin_path),
        "binPath": bin_path,
        "soundfontPath": soundfont_path,
        "soundfonts": soundfonts,
        "dir": str(fs_dir.resolve()) if fs_dir and fs_dir.exists() else fluidsynth_dir_raw,
    }


def check_seed_vc(seed_vc_dir_raw: str | None, deep: bool = False) -> dict[str, Any]:
    """Check Plachtaa/seed-vc engine directory and core dependencies."""
    sdir = Path(seed_vc_dir_raw) if seed_vc_dir_raw else None
    infer_py = (sdir / "inference.py") if sdir else None
    dir_ok = bool(infer_py and infer_py.is_file())
    munch_ok = has_module_spec("munch") or bool(get_package_version(["munch"]))
    einops_ok = has_module_spec("einops") or bool(get_package_version(["einops"]))
    installed = bool(dir_ok and munch_ok and einops_ok)
    return {
        "installed": installed,
        "dirExists": dir_ok,
        "dir": str(sdir.resolve()) if sdir and sdir.exists() else seed_vc_dir_raw,
        "munch": munch_ok,
        "einops": einops_ok,
    }


def check_ace_step(acestep_python_raw: str | None, deep: bool = False) -> dict[str, Any]:
    """Check ACE-Step availability in isolated venv or current Python."""
    py_path = Path(acestep_python_raw) if acestep_python_raw else None
    if py_path and py_path.is_file() and str(py_path.resolve()) != str(Path(sys.executable).resolve()):
        # Check site-packages next to isolated venv python without spawning heavy subprocess
        site_pkgs = py_path.parent.parent / "Lib" / "site-packages"
        has_pkg = (site_pkgs / "acestep").is_dir() or any(site_pkgs.glob("ace_step*")) if site_pkgs.is_dir() else False
        return {
            "installed": bool(has_pkg),
            "python": str(py_path.resolve()),
            "isolated": True,
        }
    ver = get_package_version(["ace-step", "acestep"])
    has_mod = has_module_spec("acestep") or bool(ver)
    return {
        "installed": has_mod,
        "version": ver,
        "python": sys.executable,
        "isolated": False,
    }


def scan_ref_voices(ref_voices_dir_raw: str | None) -> list[dict[str, Any]]:
    if not ref_voices_dir_raw:
        return []
    rdir = Path(ref_voices_dir_raw)
    if not rdir.is_dir():
        return []

    items: list[dict[str, Any]] = []
    for entry in sorted(rdir.iterdir(), key=lambda p: p.name.lower()):
        if not entry.is_file() or entry.suffix.lower() not in (".wav", ".mp3", ".flac"):
            continue
        meta_file = entry.with_suffix(".json")
        meta: dict[str, Any] = {}
        if meta_file.is_file():
            try:
                meta = json.loads(meta_file.read_text(encoding="utf-8"))
            except Exception:
                meta = {}
        items.append(
            {
                "id": str(meta.get("id") or entry.stem),
                "name": str(meta.get("name") or entry.stem),
                "refAudioPath": str(entry.resolve()),
                "refText": str(meta.get("refText") or meta.get("text") or ""),
                "sizeBytes": entry.stat().st_size,
            }
        )
    return items


def main() -> int:
    configure_stdio()
    parser = argparse.ArgumentParser(description="Check Hachioji Vocal Studio runtime environment.")
    parser.add_argument(
        "--models-dir",
        dest="models_dir",
        default=None,
        help="Optional directory containing local RVC voice models.",
    )
    parser.add_argument(
        "--fluidsynth-dir",
        dest="fluidsynth_dir",
        default=None,
        help="Optional directory containing FluidSynth binary and SoundFont files.",
    )
    parser.add_argument(
        "--ref-voices-dir",
        dest="ref_voices_dir",
        default=None,
        help="Optional directory containing zero-shot reference audio clips.",
    )
    parser.add_argument(
        "--seed-vc-dir",
        dest="seed_vc_dir",
        default=None,
        help="Optional path to Plachtaa/seed-vc engine directory.",
    )
    parser.add_argument(
        "--ace-step-python",
        "--acestep-python",
        dest="acestep_python",
        default=None,
        help="Optional Python executable path for isolated ACE-Step venv.",
    )
    parser.add_argument(
        "--deep",
        action="store_true",
        default=False,
        help="Perform full module imports instead of fast find_spec metadata checks.",
    )
    args = parser.parse_args()

    torch_info = check_torch()
    ffmpeg_info = check_ffmpeg()
    ytdlp_info = check_python_pkg("yt_dlp", ["yt-dlp", "yt_dlp"], deep=args.deep, cli_name="yt-dlp")
    sep_info = check_python_pkg(
        "audio_separator.separator",
        ["audio-separator", "audio_separator"],
        deep=args.deep,
        cli_name="audio-separator",
    )
    rvc_info = check_rvc(deep=args.deep)
    pedalboard_info = check_python_pkg("pedalboard", ["pedalboard"], deep=args.deep)
    pyloudnorm_info = check_python_pkg("pyloudnorm", ["pyloudnorm"], deep=args.deep)
    parselmouth_info = check_python_pkg(
        "parselmouth",
        ["praat-parselmouth", "praat_parselmouth", "parselmouth"],
        deep=args.deep,
    )
    mido_info = check_python_pkg("mido", ["mido"], deep=args.deep)
    edge_tts_info = check_python_pkg("edge_tts", ["edge-tts", "edge_tts"], deep=args.deep)
    pyworld_info = check_python_pkg("pyworld", ["pyworld-prebuilt", "pyworld"], deep=args.deep)
    f5_tts_info = check_python_pkg("f5_tts", ["f5-tts", "f5_tts"], deep=args.deep)
    fluidsynth_info = check_fluidsynth(args.fluidsynth_dir)
    seed_vc_info = check_seed_vc(args.seed_vc_dir, deep=args.deep)
    ace_step_info = check_ace_step(args.acestep_python, deep=args.deep)
    models = scan_models(args.models_dir)
    ref_voices = scan_ref_voices(args.ref_voices_dir)

    core_ready = bool(
        torch_info["installed"]
        and ffmpeg_info["installed"]
        and ytdlp_info["installed"]
        and sep_info["installed"]
        and (rvc_info["installed"] or seed_vc_info["installed"])
    )
    studio_ready = bool(
        core_ready
        and pedalboard_info["installed"]
        and pyloudnorm_info["installed"]
        and parselmouth_info["installed"]
    )
    composer_ready = bool(
        core_ready
        and (
            ace_step_info["installed"]
            or (mido_info["installed"] and edge_tts_info["installed"] and pyworld_info["installed"])
        )
    )
    v2_ready = bool(f5_tts_info["installed"] and seed_vc_info["installed"])

    result: dict[str, Any] = {
        "ok": core_ready,
        "ready": core_ready,
        "studioReady": studio_ready,
        "composerReady": composer_ready,
        "v2Ready": v2_ready,
        "platform": platform.platform(),
        "python": {
            "ok": True,
            "version": platform.python_version(),
            "executable": sys.executable,
        },
        "torch": torch_info,
        "ffmpeg": ffmpeg_info,
        "ytDlp": ytdlp_info,
        "audioSeparator": sep_info,
        "rvc": rvc_info,
        "pedalboard": pedalboard_info,
        "pyloudnorm": pyloudnorm_info,
        "parselmouth": parselmouth_info,
        "mido": mido_info,
        "edgeTts": edge_tts_info,
        "pyworld": pyworld_info,
        "f5Tts": f5_tts_info,
        "seedVc": seed_vc_info,
        "aceStep": ace_step_info,
        "fluidsynth": fluidsynth_info,
        "modelsDir": str(Path(args.models_dir).resolve())
        if args.models_dir and os.path.exists(args.models_dir)
        else args.models_dir,
        "models": models,
        "modelCount": len(models),
        "refVoices": ref_voices,
        "refVoiceCount": len(ref_voices),
    }

    sys.stdout.write(json.dumps(result, ensure_ascii=False) + "\n")
    sys.stdout.flush()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
