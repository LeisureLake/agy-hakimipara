/**
 * 生成 100% 净室的哈基米托管引导脚本：
 * - 不触碰用户原安装目录，把配置与日志全部重定向到哈基米 `<STATE_DIR>/whale-bridge-managed/`；
 * - 即使托管的是 `Webrige` 安装目录，也直接拉起其完整 `bridge` 包并保持 `WEBRIGE_UIA_ONLY = False`（解锁零焦点后台发送、表情包与提醒能力）；
 * - 启动轻量级辅助轮询线程对接哈基米 `/api/wechat/whale/bridge-actions/{due,ack}`，支持 `wechat_send_file` 发送任意文档/图片及异步 `wechat_pat` 拍一拍。
 */
export function buildHakimiBridgeBootstrapPy() {
    return BOOTSTRAP;
}
const BOOTSTRAP = `#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""AGY Hakimi Clean-Room Managed Bootstrap for External WeChat 4.x Bridge."""
import builtins
import importlib
import inspect
import io
import json
import os
import sys
import threading
import time
import urllib.request

def _detect_top_level_layout(bridge_pkg, bridge_parent):
    if os.path.isfile(os.path.join(bridge_pkg, "bridge_log.py")):
        return True
    if os.path.normcase(os.path.abspath(bridge_pkg)) == os.path.normcase(os.path.abspath(bridge_parent)):
        return True
    if not os.path.isfile(os.path.join(bridge_pkg, "__init__.py")):
        return True
    for fname in ("app.py", "engine.py"):
        fpath = os.path.join(bridge_pkg, fname)
        if os.path.isfile(fpath):
            try:
                with open(fpath, "r", encoding="utf-8", errors="ignore") as fh:
                    head = fh.read(4096)
                if ("import engine as G" in head or "import bridge_log" in head) and "import bridge." not in head:
                    return True
            except Exception:
                pass
    return False

def _call_configure_compat(fn, managed_root, cfg_path, managed_cfg, prefer_path=False):
    if not callable(fn):
        return
    params = []
    try:
        params = list(inspect.signature(fn).parameters.values())
    except Exception:
        params = []
    second_name = params[1].name.lower() if len(params) >= 2 else (params[0].name.lower() if len(params) == 1 else "")
    wants_path = bool(prefer_path or ("path" in second_name) or ("file" in second_name))
    candidates = (cfg_path, managed_cfg) if wants_path else (managed_cfg, cfg_path)
    last_err = None
    for arg in candidates:
        try:
            if len(params) == 1:
                return fn(arg)
            return fn(managed_root, arg)
        except (TypeError, ValueError, OSError, AttributeError) as exc:
            last_err = exc
    if last_err is not None:
        raise last_err

def _call_log_configure_compat(blog, log_file, boot_log="", level=None):
    fn = getattr(blog, "configure", None)
    if not callable(fn):
        return
    try:
        sig = inspect.signature(fn)
        params = sig.parameters
        has_varkw = any(p.kind == inspect.Parameter.VAR_KEYWORD for p in params.values())
        kwargs = {}
        if ("boot_log" in params or has_varkw) and boot_log:
            kwargs["boot_log"] = boot_log
        if ("level" in params or has_varkw) and level:
            kwargs["level"] = level
        if "log_file" in params:
            p_lf = params["log_file"]
            if p_lf.kind == inspect.Parameter.POSITIONAL_ONLY:
                return fn(log_file, **kwargs)
            kwargs["log_file"] = log_file
            return fn(**kwargs)
        return fn(log_file, **kwargs) if kwargs else fn(log_file)
    except (TypeError, ValueError):
        return fn(log_file)

_UIA_SEARCH_TLS = threading.local()

class _SharedDbView:
    def __init__(self, inner):
        self._inner = inner
    def search_contact(self, kw, *args, **kwargs):
        fn = getattr(self._inner, "search_contact", None)
        return fn(kw, *args, **kwargs) if callable(fn) else []
    def close(self):
        return None
    def __enter__(self):
        return self
    def __exit__(self, exc_type, exc, tb):
        return False
    def __getattr__(self, name):
        return getattr(self._inner, name)

class _EmptyDbView:
    def search_contact(self, _kw, *_args, **_kwargs):
        return []
    def close(self):
        return None
    def __enter__(self):
        return self
    def __exit__(self, exc_type, exc, tb):
        return False

def _resolve_live_runtime_db(bengine, uia_self=None):
    for owner in (uia_self,):
        if owner is None:
            continue
        for attr in ("db", "_db", "wechat_db"):
            cand = getattr(owner, attr, None)
            if cand is not None and callable(getattr(cand, "search_contact", None)):
                return cand
    g = getattr(bengine, "G", None) or bengine
    rt = getattr(g, "RUNTIME", None) if g is not None else None
    for owner in (rt, g, bengine):
        if owner is None:
            continue
        for attr in ("db", "_db", "wechat_db", "DB"):
            cand = getattr(owner, attr, None)
            if cand is not None and callable(getattr(cand, "search_contact", None)):
                return cand
    return None

def _fallback_pick_contact_keyword(hits, raw_kw):
    for hit in (hits or ()):
        if isinstance(hit, dict):
            for k in ("remark", "nickname", "alias", "display_name", "name", "username", "wxid"):
                val = str(hit.get(k) or "").strip()
                if val:
                    return val
        else:
            for k in ("remark", "nickname", "alias", "display_name", "name", "username", "wxid"):
                val = str(getattr(hit, k, "") or "").strip()
                if val:
                    return val
    return raw_kw

def _install_uia_search_db_reuse_patch(bengine):
    try:
        db_mod = importlib.import_module("wechatauto.db")
    except Exception:
        db_mod = None
    try:
        uia_mod = importlib.import_module("wechatauto.uia_driver")
    except Exception:
        uia_mod = None

    if db_mod is not None:
        orig_db_cls = getattr(db_mod, "WeChatDB", None)
        if isinstance(orig_db_cls, type) and not getattr(orig_db_cls, "_hakimi_db_patched", False):
            orig_new = orig_db_cls.__new__
            def _fast_db_new(cls, *args, **kwargs):
                if cls is orig_db_cls and not args and not kwargs and getattr(_UIA_SEARCH_TLS, "active", False):
                    shared_view = getattr(_UIA_SEARCH_TLS, "shared_db", None)
                    return shared_view if shared_view is not None else _EmptyDbView()
                if orig_new is object.__new__:
                    return orig_new(cls)
                return orig_new(cls, *args, **kwargs)
            orig_db_cls.__new__ = staticmethod(_fast_db_new)
            setattr(orig_db_cls, "_hakimi_db_patched", True)
        elif callable(orig_db_cls) and not isinstance(orig_db_cls, type) and not getattr(orig_db_cls, "_hakimi_db_patched", False):
            def _fast_db_factory(*args, **kwargs):
                if not args and not kwargs and getattr(_UIA_SEARCH_TLS, "active", False):
                    shared_view = getattr(_UIA_SEARCH_TLS, "shared_db", None)
                    return shared_view if shared_view is not None else _EmptyDbView()
                return orig_db_cls(*args, **kwargs)
            setattr(_fast_db_factory, "_hakimi_db_patched", True)
            setattr(db_mod, "WeChatDB", _fast_db_factory)
            if uia_mod is not None and getattr(uia_mod, "WeChatDB", None) is orig_db_cls:
                setattr(uia_mod, "WeChatDB", _fast_db_factory)

    uia_cls = getattr(uia_mod, "WeChatUIA", None) if uia_mod is not None else None
    if uia_cls is None or getattr(uia_cls, "_hakimi_resolve_kw_patched", False):
        return
    raw_desc = inspect.getattr_static(uia_cls, "_resolve_search_keyword", None)
    if raw_desc is None:
        return

    def _invoke_with_shared_db(uia_self, call_orig, kw_arg):
        live_db = _resolve_live_runtime_db(bengine, uia_self)
        prev_active = getattr(_UIA_SEARCH_TLS, "active", False)
        prev_shared = getattr(_UIA_SEARCH_TLS, "shared_db", None)
        _UIA_SEARCH_TLS.active = True
        _UIA_SEARCH_TLS.shared_db = _SharedDbView(live_db) if live_db is not None else None
        try:
            return call_orig()
        except Exception:
            if live_db is not None:
                try:
                    return _fallback_pick_contact_keyword(live_db.search_contact(kw_arg), kw_arg)
                except Exception:
                    pass
            return kw_arg
        finally:
            _UIA_SEARCH_TLS.active = prev_active
            _UIA_SEARCH_TLS.shared_db = prev_shared

    if isinstance(raw_desc, staticmethod):
        orig_fn = raw_desc.__func__
        def _patched_static(keyword, *args, **kwargs):
            return _invoke_with_shared_db(None, lambda: orig_fn(keyword, *args, **kwargs), keyword)
        setattr(uia_cls, "_resolve_search_keyword", staticmethod(_patched_static))
    elif isinstance(raw_desc, classmethod):
        orig_fn = raw_desc.__func__
        def _patched_cls(cls, keyword, *args, **kwargs):
            return _invoke_with_shared_db(None, lambda: orig_fn(cls, keyword, *args, **kwargs), keyword)
        setattr(uia_cls, "_resolve_search_keyword", classmethod(_patched_cls))
    elif callable(raw_desc):
        orig_fn = raw_desc
        def _patched_method(self, keyword, *args, **kwargs):
            return _invoke_with_shared_db(self, lambda: orig_fn(self, keyword, *args, **kwargs), keyword)
        setattr(uia_cls, "_resolve_search_keyword", _patched_method)
    setattr(uia_cls, "_hakimi_resolve_kw_patched", True)

def _call_reload_config_compat(bengine, cfg_path, managed_cfg):
    fn = getattr(bengine, "reload_config", None)
    if not callable(fn):
        return
    sig_params = {}
    try:
        sig_params = inspect.signature(fn).parameters
    except Exception:
        sig_params = {}

    def _invoke():
        if "config" in sig_params:
            p_path = sig_params.get("path")
            if p_path is not None and p_path.kind == inspect.Parameter.POSITIONAL_ONLY:
                return fn(cfg_path, config=managed_cfg)
            if p_path is not None:
                return fn(path=cfg_path, config=managed_cfg)
            return fn(config=managed_cfg)
        has_varkw = any(p.kind == inspect.Parameter.VAR_KEYWORD for p in sig_params.values())
        if has_varkw and "path" in sig_params:
            return fn(cfg_path, config=managed_cfg)
        if len(sig_params) == 1:
            only_p = next(iter(sig_params.values()))
            if "path" in only_p.name.lower() or "file" in only_p.name.lower():
                return fn(cfg_path)
        return fn(managed_cfg)

    # 仅在引导期抑制因安装目录默认快照与托管配置不一致而误触发的 os._exit(7) 自重启退出；
    # 若快照字段残留旧值触发了 exit(7) 提前 return，自动同步快照字典并重跑一次使其完整应用托管配置。
    orig_os_exit = os._exit
    exit7_triggered = {"hit": False}

    def _guarded_os_exit(code=0):
        if code == 7:
            exit7_triggered["hit"] = True
            return
        orig_os_exit(code)

    os._exit = _guarded_os_exit
    try:
        try:
            _invoke()
        except SystemExit as se:
            if getattr(se, "code", None) != 7:
                raise
            exit7_triggered["hit"] = True
        if exit7_triggered["hit"] and isinstance(managed_cfg, dict):
            for attr_name, attr_val in list(vars(bengine).items()):
                if isinstance(attr_val, dict) and ("SNAPSHOT" in attr_name.upper() or "CFG" in attr_name.upper() or "CONFIG" in attr_name.upper()):
                    try:
                        setattr(bengine, attr_name, dict(managed_cfg))
                    except Exception:
                        pass
            exit7_triggered["hit"] = False
            try:
                _invoke()
            except SystemExit as se2:
                if getattr(se2, "code", None) != 7:
                    raise
    finally:
        os._exit = orig_os_exit

def _bootstrap():
    import pathlib as _pathlib
    install_root = os.environ.get("HAKIMI_INSTALL_ROOT", "").strip()
    bridge_parent = os.environ.get("HAKIMI_BRIDGE_PARENT", "").strip() or install_root
    bridge_pkg = os.environ.get("HAKIMI_BRIDGE_PKG", "").strip() or os.path.join(bridge_parent, "bridge")
    managed_root = os.environ.get("HAKIMI_MANAGED_ROOT", "").strip()
    bot_url = os.environ.get("WHALE_BOT_URL", "").strip()
    bot_token = os.environ.get("WHALE_BOT_TOKEN", "").strip()
    bg_send_on = os.environ.get("HAKIMI_BG_SEND", "1").strip() != "0"

    if not bridge_parent or not managed_root:
        sys.stderr.write("[hakimi-boot] missing HAKIMI_BRIDGE_PARENT or HAKIMI_MANAGED_ROOT\\n")
        sys.exit(2)

    if not os.path.isdir(bridge_pkg) and os.path.isfile(os.path.join(bridge_parent, "engine.py")):
        bridge_pkg = bridge_parent

    for p in (install_root, bridge_parent, bridge_pkg):
        if p and os.path.isdir(p):
            while p in sys.path:
                sys.path.remove(p)
            sys.path.insert(0, p)
    examples_dir = os.path.join(install_root, "examples")
    if os.path.isdir(examples_dir) and examples_dir not in sys.path:
        sys.path.append(examples_dir)
    vendor_dir = os.path.join(install_root, "vendor")
    if os.path.isdir(vendor_dir) and vendor_dir not in sys.path:
        sys.path.insert(0, vendor_dir)
        if bridge_pkg in sys.path:
            sys.path.remove(bridge_pkg)
            sys.path.insert(0, bridge_pkg)

    data_dir = os.path.join(managed_root, "data")
    os.makedirs(data_dir, exist_ok=True)
    cfg_path = os.path.join(data_dir, "config.json")
    with open(cfg_path, "r", encoding="utf-8") as f:
        managed_cfg = json.load(f)

    use_top_level = _detect_top_level_layout(bridge_pkg, bridge_parent)

    managed_log_file = os.path.join(data_dir, "bridge.log")
    managed_boot_log = os.path.join(data_dir, "bridge-boot.log")
    _orig_builtin_open = builtins.open
    _orig_io_open = io.open
    _orig_path_open = _pathlib.Path.open
    _orig_getmtime = os.path.getmtime
    _install_cfg_paths = set()
    for _rc in (install_root, bridge_parent, bridge_pkg):
        if _rc:
            for _cand in (os.path.join(_rc, "data", "config.json"), os.path.join(_rc, "config.json")):
                _install_cfg_paths.add(os.path.normcase(os.path.abspath(_cand)))
                _install_cfg_paths.add(os.path.normcase(os.path.realpath(_cand)))

    def _is_install_cfg_path(target):
        try:
            fspath = os.fspath(target)
            if isinstance(fspath, str):
                norm_abs = os.path.normcase(os.path.abspath(fspath))
                norm_real = os.path.normcase(os.path.realpath(fspath))
                return norm_abs in _install_cfg_paths or norm_real in _install_cfg_paths
        except Exception:
            pass
        return False

    def _is_install_cfg_read(target, mode):
        if not isinstance(mode, str) or "r" not in mode or any(c in mode for c in ("+", "w", "a", "x")):
            return False
        return _is_install_cfg_path(target)

    def _redirect_install_cfg_open(file, mode="r", *args, **kwargs):
        if _is_install_cfg_read(file, mode):
            return _orig_io_open(cfg_path, mode, *args, **kwargs)
        return _orig_io_open(file, mode, *args, **kwargs)

    def _redirect_path_open(self_path, mode="r", *args, **kwargs):
        if _is_install_cfg_read(self_path, mode):
            return _orig_io_open(cfg_path, mode, *args, **kwargs)
        return _orig_path_open(self_path, mode, *args, **kwargs)

    def _redirect_install_cfg_getmtime(target):
        if _is_install_cfg_path(target):
            return _orig_getmtime(cfg_path)
        return _orig_getmtime(target)

    # 先导入并初始化 config 与 log/bridge_log，再在只读配置与 mtime/日志重定向保护下导入 engine 与 app：
    # 确保 import engine 首次读取的快照与日志目标 100% 指向托管目录，绝不触碰原安装目录。
    builtins.open = _redirect_install_cfg_open
    io.open = _redirect_install_cfg_open
    _pathlib.Path.open = _redirect_path_open
    os.path.getmtime = _redirect_install_cfg_getmtime
    blog = None
    _orig_blog_configure = None
    _captured_log_level = {"value": None}
    try:
        if use_top_level:
            bcfg = importlib.import_module("config")
            log_mod_name = "bridge_log" if os.path.isfile(os.path.join(bridge_pkg, "bridge_log.py")) else "log"
            blog = importlib.import_module(log_mod_name)
            sys.modules.setdefault("bridge.config", bcfg)
            sys.modules.setdefault("bridge.log", blog)
            sys.modules.setdefault("bridge_log", blog)
        else:
            bcfg = importlib.import_module("bridge.config")
            try:
                blog = importlib.import_module("bridge.log")
            except ModuleNotFoundError:
                blog = importlib.import_module("bridge.bridge_log") if os.path.isfile(os.path.join(bridge_pkg, "bridge_log.py")) else importlib.import_module("bridge_log")
            sys.modules.setdefault("config", bcfg)
            sys.modules.setdefault("bridge_log", blog)

        bcfg.ROOT = managed_root
        if hasattr(bcfg, "CONFIG_PATH"):
            bcfg.CONFIG_PATH = cfg_path
        if hasattr(bcfg, "DATA_DIR"):
            bcfg.DATA_DIR = data_dir
        _call_configure_compat(getattr(bcfg, "configure", None), managed_root, cfg_path, managed_cfg, prefer_path=use_top_level)
        if hasattr(blog, "configure"):
            _call_log_configure_compat(blog, managed_log_file, boot_log=managed_boot_log)
            _orig_blog_configure = blog.configure
            def _guarded_blog_configure(*_a, **_kw):
                lvl = _kw.get("level") if "level" in _kw else (_a[2] if len(_a) >= 3 else None)
                if lvl:
                    _captured_log_level["value"] = lvl
                setattr(blog, "configure", _orig_blog_configure)
                try:
                    return _call_log_configure_compat(blog, managed_log_file, boot_log=managed_boot_log, level=lvl)
                finally:
                    setattr(blog, "configure", _guarded_blog_configure)
            setattr(blog, "configure", _guarded_blog_configure)

        if use_top_level:
            bengine = importlib.import_module("engine")
            bapp = importlib.import_module("app")
            sys.modules.setdefault("bridge.engine", bengine)
            sys.modules.setdefault("bridge.app", bapp)
        else:
            bengine = importlib.import_module("bridge.engine")
            bapp = importlib.import_module("bridge.app")
            sys.modules.setdefault("engine", bengine)
            sys.modules.setdefault("app", bapp)
    finally:
        builtins.open = _orig_builtin_open
        io.open = _orig_io_open
        _pathlib.Path.open = _orig_path_open
        os.path.getmtime = _orig_getmtime
        if blog is not None and _orig_blog_configure is not None:
            setattr(blog, "configure", _orig_blog_configure)

    # import engine 顶层代码会把 config.CONFIG_PATH、bridge_log 路径与 CONFIG_MTIME_AT_START 重置回安装目录；
    # 导入完成后必须全量同步回托管目录，彻底阻断 loop_mixin.config_watch 误读安装目录配置导致的每 ~20s os._exit(7) 死循环。
    target_g = getattr(bengine, "G", None) or bengine
    bcfg.ROOT = managed_root
    if hasattr(bcfg, "CONFIG_PATH"):
        bcfg.CONFIG_PATH = cfg_path
    if hasattr(bcfg, "DATA_DIR"):
        bcfg.DATA_DIR = data_dir
    _call_configure_compat(getattr(bcfg, "configure", None), managed_root, cfg_path, managed_cfg, prefer_path=use_top_level)

    for _mod_obj in (bengine, target_g):
        if _mod_obj is None:
            continue
        setattr(_mod_obj, "ROOT", managed_root)
        setattr(_mod_obj, "CONFIG_PATH", cfg_path)
        if hasattr(_mod_obj, "DATA_DIR"):
            setattr(_mod_obj, "DATA_DIR", data_dir)
        if hasattr(_mod_obj, "LOG_FILE"):
            setattr(_mod_obj, "LOG_FILE", managed_log_file)
        for _log_attr, _fname in (
            ("BOOT_LOG", "bridge-boot.log"),
            ("BOOT_LOG_FILE", "bridge-boot.log"),
            ("CRASH_LOG", "bridge-crash.log"),
            ("CRASH_LOG_FILE", "bridge-crash.log"),
            ("HANG_LOG", "bridge-hang.log"),
            ("HANG_LOG_FILE", "bridge-hang.log"),
        ):
            if hasattr(_mod_obj, _log_attr) and isinstance(getattr(_mod_obj, _log_attr), str):
                setattr(_mod_obj, _log_attr, os.path.join(data_dir, _fname))

    _eff_log_level = _captured_log_level["value"] or getattr(bengine, "LOG_LEVEL", None) or getattr(target_g, "LOG_LEVEL", None)
    _call_log_configure_compat(blog, managed_log_file, boot_log=managed_boot_log, level=_eff_log_level)

    setattr(target_g, "WEBRIGE_UIA_ONLY", not bg_send_on)
    if target_g is not bengine and hasattr(bengine, "WEBRIGE_UIA_ONLY"):
        setattr(bengine, "WEBRIGE_UIA_ONLY", not bg_send_on)
    _call_reload_config_compat(bengine, cfg_path, managed_cfg)

    bcfg.ROOT = managed_root
    if hasattr(bcfg, "CONFIG_PATH"):
        bcfg.CONFIG_PATH = cfg_path
    bengine.CONFIG_PATH = cfg_path
    if target_g is not bengine:
        setattr(target_g, "CONFIG_PATH", cfg_path)
    try:
        _managed_mtime = os.path.getmtime(cfg_path)
        for _mt_obj in (bengine, target_g, bcfg):
            if _mt_obj is not None and hasattr(_mt_obj, "CONFIG_MTIME_AT_START"):
                setattr(_mt_obj, "CONFIG_MTIME_AT_START", _managed_mtime)
    except OSError:
        pass

    _install_uia_search_db_reuse_patch(bengine)

    base_api = bot_url.split("/webhook/wechat")[0].rstrip("/") if "/webhook/wechat" in bot_url else ""
    if base_api:
        t = threading.Thread(
            target=_aux_action_poller,
            args=(base_api, bot_token, bengine),
            name="hakimi-aux-outbox",
            daemon=True,
        )
        t.start()

    bapp.main()

def _http_json(url, token, payload=None, timeout=22):
    headers = {
        "x-whale-bridge": "1",
        "accept": "application/json",
    }
    if token:
        headers["x-bot-token"] = token
    data = None
    method = "GET"
    if payload is not None:
        method = "POST"
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        headers["content-type"] = "application/json; charset=utf-8"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read().decode("utf-8", errors="replace")
        return json.loads(raw) if raw.strip() else {}

def _send_bridge_pat(rt, item, ack_url, token):
    send = getattr(rt, "send_pat", None)
    if not callable(send):
        raise RuntimeError("send_pat_unavailable")
    wxid = str(item.get("chatUsername") or "").strip()
    chat = str(item.get("chat") or "").strip()
    args = (chat or wxid, wxid, str(item.get("patId") or item["id"]).strip())
    if not item.get("controlledPat"):
        return bool(send(*args))

    # A three-argument send_pat or a catch-all **kwargs does not prove member targeting.
    uid = str(item.get("targetUid") or "").strip()
    name = str(item.get("targetName") or "").strip()
    sig = inspect.signature(send)
    kwargs = {}
    for keys, value in ((("target_uid", "targetUid"), uid), (("target_name", "targetName"), name)):
        for key in keys:
            param = sig.parameters.get(key)
            if value and param and param.kind in (inspect.Parameter.POSITIONAL_OR_KEYWORD, inspect.Parameter.KEYWORD_ONLY):
                kwargs[key] = value
                break
    if not uid or not kwargs:
        raise RuntimeError("send_pat_member_unsupported")
    sig.bind(*args, **kwargs)
    # Revalidate just before executing, including when a preceding item held up this batch.
    begin = {"id": item["id"], "phase": "begin", "targetUid": uid}
    grant = _http_json(ack_url, token, begin, timeout=5)
    if not isinstance(grant, dict) or grant.get("approved") is not True:
        raise RuntimeError("send_pat_cancelled")
    result = send(*args, **kwargs)
    return result is True or (isinstance(result, dict) and result.get("ok") is True)

def _aux_action_poller(base_api, token, bengine):
    due_url = base_api + "/api/wechat/whale/bridge-actions/due?waitMs=10000&controlledPat=1"
    ack_url = base_api + "/api/wechat/whale/bridge-actions/ack"
    active_until = time.monotonic() + 30.0
    while True:
        try:
            g = getattr(bengine, "G", None) or bengine
            rt = getattr(g, "RUNTIME", None) if g is not None else None
            if rt is None:
                time.sleep(1.0)
                continue
            poll_t0 = time.monotonic()
            res = _http_json(due_url, token, None, timeout=22)
            items = res.get("items") if isinstance(res, dict) else None
            if not items:
                if time.monotonic() - poll_t0 < 0.25:
                    time.sleep(0.35 if time.monotonic() < active_until else 2.0)
                else:
                    time.sleep(0.05)
                continue
            active_until = time.monotonic() + 30.0
            ui_lock = getattr(g, "UI_LOCK", None)
            for item in items:
                act_id = str(item.get("id") or "").strip()
                kind = str(item.get("kind") or "").strip()
                chat = str(item.get("chat") or "").strip()
                wxid = str(item.get("chatUsername") or "").strip()
                if not act_id:
                    continue
                ok = False
                err_msg = ""
                try:
                    if kind == "send_file":
                        fpath = str(item.get("path") or "").strip()
                        if not fpath or not os.path.isfile(fpath):
                            raise RuntimeError("file_not_found")
                        gui = getattr(rt, "gui", None)
                        if gui is None or not hasattr(gui, "send_file"):
                            raise RuntimeError("gui_send_file_unavailable")
                        who = chat or wxid
                        if ui_lock is not None:
                            with ui_lock:
                                sent_res = gui.send_file(fpath, who) if who else gui.send_file(fpath)
                        else:
                            sent_res = gui.send_file(fpath, who) if who else gui.send_file(fpath)
                        ok = bool(sent_res is not False)
                        if not ok:
                            err_msg = "send_file_returned_false"
                    elif kind == "pat":
                        ok = _send_bridge_pat(rt, item, ack_url, token)
                        if not ok:
                            err_msg = "send_pat_returned_false"
                    else:
                        err_msg = "unknown_action_kind"
                except Exception as exc:
                    ok = False
                    err_msg = str(exc)[:180]
                try:
                    _http_json(ack_url, token, {"id": act_id, "ok": ok, "error": err_msg})
                except Exception:
                    pass
        except Exception:
            time.sleep(1.0)

if __name__ == "__main__":
    _bootstrap()
`;
