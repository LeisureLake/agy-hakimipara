"""Local MCP server for capturing Windows screens and application windows."""

from __future__ import annotations

import base64
import ctypes
from ctypes import wintypes
import io
import json
from pathlib import Path
import site
import sys
from typing import Any

# Allow launching via system `python` while loading dependencies (and .pth files like pywin32) from plugin `.venv`.
_VENV_SITE = Path(__file__).resolve().parent / ".venv" / "Lib" / "site-packages"
if _VENV_SITE.is_dir():
    site.addsitedir(str(_VENV_SITE))

try:
    from mcp.server.mcpserver import MCPServer as FastMCP
except ImportError:
    from mcp.server.fastmcp import FastMCP
from mcp.types import ImageContent, TextContent
import mss
from PIL import Image

# Enable Per-Monitor v2 DPI awareness on Windows so window rects match physical pixels.
try:
    ctypes.windll.user32.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4))
except Exception:
    try:
        ctypes.windll.user32.SetProcessDPIAware()
    except Exception:
        pass

mcp = FastMCP("screen-vision")

user32 = ctypes.windll.user32
dwmapi = ctypes.windll.dwmapi

DWMWA_EXTENDED_FRAME_BOUNDS = 9
DWMWA_CLOAKED = 14

_DEFAULT_HAKIMI_STATE_PATH = (
    Path.home()
    / ".gemini"
    / "agy-hakimipara"
    / "extensions"
    / "screen-vision"
    / ".hakimi-cache"
    / "vision-state.json"
)
_STATE_PATH_POINTER = Path(__file__).resolve().parent / "state-path.txt"


def _resolve_state_path() -> Path:
    try:
        if _STATE_PATH_POINTER.is_file():
            pointed = _STATE_PATH_POINTER.read_text(encoding="utf-8").strip()
            if pointed:
                return Path(pointed)
    except OSError:
        pass
    return _DEFAULT_HAKIMI_STATE_PATH


def _load_vision_state() -> dict[str, Any] | None:
    """Load persisted vision state; returns None when missing/unreadable/invalid (fail-closed)."""
    state_path = _resolve_state_path()
    try:
        if not state_path.is_file():
            return None
        data = json.loads(state_path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else None
    except (OSError, json.JSONDecodeError, ValueError):
        return None


def _is_capture_locked() -> bool:
    """Fail-closed: lock capture when state is unavailable, invalid, or explicitly disabled."""
    data = _load_vision_state()
    if data is None:
        return True
    return data.get("enabled") is not True


def _get_locked_window_title() -> str:
    """Return locked window title substring when targetMode is 'window', else empty string."""
    data = _load_vision_state()
    if not data:
        return ""
    if data.get("targetMode") == "window":
        return str(data.get("windowTitle") or "").strip()
    return ""


class RECT(ctypes.Structure):
    _fields_ = [
        ("left", wintypes.LONG),
        ("top", wintypes.LONG),
        ("right", wintypes.LONG),
        ("bottom", wintypes.LONG),
    ]


def _get_window_rect(hwnd: int) -> tuple[int, int, int, int]:
    rect = RECT()
    hr = dwmapi.DwmGetWindowAttribute(
        wintypes.HWND(hwnd),
        wintypes.DWORD(DWMWA_EXTENDED_FRAME_BOUNDS),
        ctypes.byref(rect),
        ctypes.sizeof(rect),
    )
    if hr != 0:
        user32.GetWindowRect(wintypes.HWND(hwnd), ctypes.byref(rect))
    return rect.left, rect.top, rect.right, rect.bottom


def _is_cloaked(hwnd: int) -> bool:
    cloaked = wintypes.DWORD(0)
    hr = dwmapi.DwmGetWindowAttribute(
        wintypes.HWND(hwnd),
        wintypes.DWORD(DWMWA_CLOAKED),
        ctypes.byref(cloaked),
        ctypes.sizeof(cloaked),
    )
    return hr == 0 and cloaked.value != 0


def _enum_visible_windows() -> list[dict[str, Any]]:
    windows: list[dict[str, Any]] = []

    @ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    def callback(hwnd: int, _lparam: int) -> bool:
        if not user32.IsWindowVisible(hwnd):
            return True
        if _is_cloaked(hwnd):
            return True

        length = user32.GetWindowTextLengthW(hwnd)
        if length <= 0:
            return True
        buf = ctypes.create_unicode_buffer(length + 1)
        user32.GetWindowTextW(hwnd, buf, length + 1)
        title = buf.value.strip()
        if not title:
            return True

        minimized = bool(user32.IsIconic(hwnd))
        left, top, right, bottom = _get_window_rect(hwnd)
        width = max(0, right - left)
        height = max(0, bottom - top)
        if not minimized and (width < 40 or height < 40):
            return True

        windows.append(
            {
                "hwnd": int(hwnd),
                "title": title,
                "left": left,
                "top": top,
                "width": width,
                "height": height,
                "minimized": minimized,
            }
        )
        return True

    user32.EnumWindows(callback, 0)
    return windows


def _encode_image(
    img: Image.Image, max_width: int = 1280, quality: int = 80
) -> tuple[str, int, int, int]:
    max_width = max(320, min(max_width, 2560))
    quality = max(40, min(quality, 95))

    if img.width > max_width:
        ratio = max_width / img.width
        img = img.resize((max_width, max(1, int(img.height * ratio))), Image.LANCZOS)

    # Keep encoded JPEG safely below the 1 MiB MCP tool result cap.
    q = quality
    while True:
        buf = io.BytesIO()
        img.save(buf, format="JPEG", quality=q, optimize=True)
        raw_bytes = buf.getvalue()
        if len(raw_bytes) <= 650_000 or q <= 45:
            break
        q = max(45, q - 15)

    b64 = base64.b64encode(raw_bytes).decode("ascii")
    return b64, img.width, img.height, len(raw_bytes)


@mcp.tool()
def list_monitors() -> str:
    """List all connected monitors. Index 0 is the combined virtual desktop; 1 is the primary monitor."""
    with mss.mss() as sct:
        monitors = []
        for idx, mon in enumerate(sct.monitors):
            monitors.append(
                {
                    "index": idx,
                    "is_all_monitors": idx == 0,
                    "is_primary": idx == 1,
                    "left": mon["left"],
                    "top": mon["top"],
                    "width": mon["width"],
                    "height": mon["height"],
                }
            )
    return json.dumps(monitors, ensure_ascii=False, indent=2)


@mcp.tool()
def list_windows(filter_text: str = "") -> str:
    """List visible top-level desktop windows. Optionally filter by a case-insensitive title substring."""
    windows = _enum_visible_windows()
    if filter_text.strip():
        needle = filter_text.strip().lower()
        windows = [w for w in windows if needle in w["title"].lower()]
    return json.dumps(windows, ensure_ascii=False, indent=2)


@mcp.tool()
def capture_screen(
    monitor: int = 1,
    max_width: int = 1280,
    quality: int = 80,
    left: int | None = None,
    top: int | None = None,
    width: int | None = None,
    height: int | None = None,
) -> list[TextContent | ImageContent]:
    """Capture a monitor or rectangular screen region and return it as a JPEG image.

    Args:
        monitor: Monitor index (1 = primary monitor, 0 = all monitors combined, 2+ = secondary monitors).
        max_width: Maximum output image width in pixels (default 1280).
        quality: JPEG quality 40-95 (default 80).
        left, top, width, height: Optional custom capture rectangle in virtual desktop coordinates.
    """
    if _is_capture_locked():
        return [
            TextContent(
                type="text",
                text="屏幕视觉总开关已关闭或状态不可用（物理锁定）。请先在 AGY哈基米控制台「我会一直盯着你」中开启，或在主人私聊发送 /看屏 开启。",
            )
        ]

    locked_win = _get_locked_window_title()
    if locked_win:
        return [
            TextContent(
                type="text",
                text=f"当前已锁定仅查看指定窗口「{locked_win}」，已拒绝整屏/区域截取。请改用 capture_window(title_substring=\"{locked_win}\")。",
            )
        ]

    with mss.mss() as sct:
        if all(v is not None for v in (left, top, width, height)):
            box = {
                "left": int(left),
                "top": int(top),
                "width": max(1, int(width)),
                "height": max(1, int(height)),
            }
            label = f"region ({box['left']},{box['top']} {box['width']}x{box['height']})"
        else:
            if monitor < 0 or monitor >= len(sct.monitors):
                return [
                    TextContent(
                        type="text",
                        text=f"Invalid monitor index {monitor}. Available range: 0..{len(sct.monitors) - 1}.",
                    )
                ]
            box = sct.monitors[monitor]
            label = f"monitor {monitor} ({box['width']}x{box['height']})"

        shot = sct.grab(box)
        img = Image.frombytes("RGB", shot.size, shot.rgb)

    b64, out_w, out_h, size_bytes = _encode_image(img, max_width=max_width, quality=quality)
    summary = (
        f"Captured {label} -> {out_w}x{out_h} JPEG ({size_bytes // 1024} KB)."
    )
    return [
        TextContent(type="text", text=summary),
        ImageContent(type="image", data=b64, mimeType="image/jpeg"),
    ]


@mcp.tool()
def capture_window(
    title_substring: str = "",
    hwnd: int = 0,
    max_width: int = 1280,
    quality: int = 80,
) -> list[TextContent | ImageContent]:
    """Capture a specific visible desktop window by HWND or title substring.

    Args:
        title_substring: Case-insensitive substring of the window title.
        hwnd: Exact window handle (from list_windows). Takes precedence over title_substring.
        max_width: Maximum output image width in pixels (default 1280).
        quality: JPEG quality 40-95 (default 80).
    """
    if _is_capture_locked():
        return [
            TextContent(
                type="text",
                text="屏幕视觉总开关已关闭或状态不可用（物理锁定）。请先在 AGY哈基米控制台「我会一直盯着你」中开启，或在主人私聊发送 /看屏 开启。",
            )
        ]

    locked_win = _get_locked_window_title()
    windows = _enum_visible_windows()
    target = None

    if hwnd:
        for w in windows:
            if w["hwnd"] == hwnd:
                target = w
                break
    elif title_substring.strip():
        needle = title_substring.strip().lower()
        for w in windows:
            if needle in w["title"].lower():
                target = w
                break
    else:
        return [
            TextContent(
                type="text",
                text="Provide either title_substring or hwnd. Call list_windows first to see available windows.",
            )
        ]

    if target is None:
        return [
            TextContent(
                type="text",
                text="No matching visible window found. Call list_windows to inspect available windows.",
            )
        ]

    if locked_win and locked_win.lower() not in target["title"].lower():
        return [
            TextContent(
                type="text",
                text=f"当前已锁定仅查看包含「{locked_win}」的窗口，已拒绝截取窗口「{target['title']}」。",
            )
        ]

    if target["minimized"]:
        return [
            TextContent(
                type="text",
                text=f"Window '{target['title']}' (hwnd={target['hwnd']}) is minimized. Restore it first before capturing.",
            )
        ]

    with mss.mss() as sct:
        vmon = sct.monitors[0]
        v_left = vmon["left"]
        v_top = vmon["top"]
        v_right = v_left + vmon["width"]
        v_bottom = v_top + vmon["height"]

        left = max(v_left, target["left"])
        top = max(v_top, target["top"])
        right = min(v_right, target["left"] + target["width"])
        bottom = min(v_bottom, target["top"] + target["height"])
        width = right - left
        height = bottom - top

        if width <= 0 or height <= 0:
            return [
                TextContent(
                    type="text",
                    text=f"Window '{target['title']}' is outside the visible desktop bounds.",
                )
            ]

        shot = sct.grab({"left": left, "top": top, "width": width, "height": height})
        img = Image.frombytes("RGB", shot.size, shot.rgb)

    b64, out_w, out_h, size_bytes = _encode_image(img, max_width=max_width, quality=quality)
    summary = (
        f"Captured window '{target['title']}' (hwnd={target['hwnd']}, {width}x{height}) "
        f"-> {out_w}x{out_h} JPEG ({size_bytes // 1024} KB)."
    )
    return [
        TextContent(type="text", text=summary),
        ImageContent(type="image", data=b64, mimeType="image/jpeg"),
    ]


def _run_cli_json(action: str, raw_payload: str) -> None:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    payload = json.loads(raw_payload) if raw_payload else {}
    if action == "list_all":
        out = {
            "ok": True,
            "monitors": json.loads(list_monitors()),
            "windows": json.loads(list_windows()),
        }
        print(json.dumps(out, ensure_ascii=False))
        return

    if action == "preview":
        mode = str(payload.get("mode", "monitor"))
        max_w = int(payload.get("max_width", 960))
        qual = int(payload.get("quality", 75))
        if mode == "window" and str(payload.get("title_substring", "")).strip():
            # Bypass lock check for owner's own local console preview
            res = _capture_window_unchecked(
                title_substring=str(payload["title_substring"]),
                max_width=max_w,
                quality=qual,
            )
        else:
            res = _capture_screen_unchecked(
                monitor=int(payload.get("monitor", 1)),
                max_width=max_w,
                quality=qual,
            )
        print(json.dumps(res, ensure_ascii=False))
        return

    print(json.dumps({"ok": False, "error": f"Unknown action: {action}"}))


def _capture_screen_unchecked(monitor: int = 1, max_width: int = 960, quality: int = 75) -> dict[str, Any]:
    with mss.mss() as sct:
        if monitor < 0 or monitor >= len(sct.monitors):
            return {"ok": False, "error": f"无效显示器编号 {monitor}"}
        box = sct.monitors[monitor]
        shot = sct.grab(box)
        img = Image.frombytes("RGB", shot.size, shot.rgb)
    b64, out_w, out_h, size_bytes = _encode_image(img, max_width=max_width, quality=quality)
    return {
        "ok": True,
        "summary": f"显示器 #{monitor} ({box['width']}x{box['height']}) -> {out_w}x{out_h} ({size_bytes // 1024} KB)",
        "dataUrl": f"data:image/jpeg;base64,{b64}",
    }


def _capture_window_unchecked(title_substring: str, max_width: int = 960, quality: int = 75) -> dict[str, Any]:
    needle = title_substring.strip().lower()
    target = next((w for w in _enum_visible_windows() if needle in w["title"].lower()), None)
    if target is None:
        return {"ok": False, "error": f"未找到匹配「{title_substring}」的可见窗口"}
    if target["minimized"]:
        return {"ok": False, "error": f"窗口「{target['title']}」已最小化，请先还原"}
    with mss.mss() as sct:
        vmon = sct.monitors[0]
        left = max(vmon["left"], target["left"])
        top = max(vmon["top"], target["top"])
        right = min(vmon["left"] + vmon["width"], target["left"] + target["width"])
        bottom = min(vmon["top"] + vmon["height"], target["top"] + target["height"])
        width, height = right - left, bottom - top
        if width <= 0 or height <= 0:
            return {"ok": False, "error": "目标窗口不在可见桌面范围内"}
        shot = sct.grab({"left": left, "top": top, "width": width, "height": height})
        img = Image.frombytes("RGB", shot.size, shot.rgb)
    b64, out_w, out_h, size_bytes = _encode_image(img, max_width=max_width, quality=quality)
    return {
        "ok": True,
        "summary": f"窗口「{target['title']}」({width}x{height}) -> {out_w}x{out_h} ({size_bytes // 1024} KB)",
        "dataUrl": f"data:image/jpeg;base64,{b64}",
    }


if __name__ == "__main__":
    if len(sys.argv) >= 3 and sys.argv[1] == "--cli-json":
        _run_cli_json(sys.argv[2], sys.argv[3] if len(sys.argv) >= 4 else "{}")
    else:
        mcp.run()
