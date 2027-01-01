function setLiveConnState(t, n) {
  const e = document.getElementById("liveConnBadge");
  if (!e)
    return;
  e.className = "live-conn-badge" + (t ? " " + t : "");
  e.textContent = n;
}
function appendLiveSystemNotice(t, n) {
  const e = document.getElementById("liveTimeline");
  if (!e)
    return;
  const o = document.createElement("div");
  o.className = "live-system-event";
  o.dataset.sessionKey = "*";
  const i = liveFormatClock(n);
  o.textContent = (i ? `[${i}] ` : "") + t;
  e.appendChild(o);
  pruneLiveTimelineIfNeeded();
  updateLiveEmptyVisibility();
  scheduleLiveAutoScroll();
}
function scheduleLiveReconnect() {
  clearTimeout(liveReconnectTimer ?? void 0);
  const t = liveReconnectDelay;
  liveReconnectDelay = Math.min(5e3, Math.round(liveReconnectDelay * 1.5));
  setLiveConnState("connecting", `重连中 (${(t / 1e3).toFixed(1)}s)…`);
  liveReconnectTimer = setTimeout(() => {
    if (liveStreamStarted)
      connectLiveStream();
  }, t);
}
function dispatchLiveFrame(t) {
  let n = "message";
  const e = [];
  for (const o of t.split(/\r?\n/)) {
    if (!o || o.startsWith(":"))
      continue;
    const i = o.indexOf(":");
    const a = i >= 0 ? o.slice(0, i) : o;
    let r = i >= 0 ? o.slice(i + 1) : "";
    if (r.startsWith(" "))
      r = r.slice(1);
    if (a === "event")
      n = r;
    else if (a === "data")
      e.push(r);
  }
  if (e.length)
    dispatchLiveSseFrame(n, e.join("\n"));
}
async function readLiveFrames(t, n) {
  const e = () => {
    void t.cancel().catch(() => globalThis.noteFallback?.("live:cleanup:reader.cancel"));
  };
  n.addEventListener("abort", e, { once: true });
  try {
    const o = new TextDecoder("utf-8");
    let i = "";
    while (true) {
      const { value: a, done: r } = await t.read();
      if (n.aborted || r)
        break;
      i += o.decode(a, { stream: true });
      const c = i.split(/\r?\n\r?\n/);
      i = c.pop() ?? "";
      for (const l of c) {
        if (n.aborted)
          return;
        dispatchLiveFrame(l);
      }
    }
  } catch (o) {
    if (!n.aborted)
      e();
    throw o;
  } finally {
    n.removeEventListener("abort", e);
    t.releaseLock();
  }
}
async function startEmbeddedLivePolling() {
  let t = false;
  liveStreamAbort = { abort() {
    t = true;
  } };
  setLiveConnState("online", window.__CAT_MCP_APP__ ? "已连接 · MCP 实时流" : "已连接 · 内嵌实时流");
  await refreshLiveStatus();
  if (t || !liveStreamStarted)
    return;
  if (!mcpLivePollTimer) {
    let n = false;
    mcpLivePollTimer = window.HakimiPollScheduler ? window.HakimiPollScheduler.register("mcp-live-status", () => refreshLiveStatus(), {
      intervalMs: 1500,
      pages: ["live"],
      activePredicate: () => currentActiveTurns > 0
    }) : setInterval(() => {
      if (document.hidden || n)
        return;
      if (currentConsolePage === "live" || currentActiveTurns > 0) {
        n = true;
        Promise.resolve(refreshLiveStatus()).catch((e) => {
          if (e?.name !== "AbortError")
            globalThis.noteFallback?.("v5-live-stream:poll:liveStatus");
        }).finally(() => {
          n = false;
        });
      }
    }, 1500);
  }
}
async function connectLiveStream() {
  if (liveStreamAbort) {
    try {
      liveStreamAbort.abort();
    } catch {
      globalThis.noteFallback?.("live:cleanup:connectLiveStream.abort");
    }
    liveStreamAbort = null;
  }
  clearTimeout(liveReconnectTimer ?? void 0);
  if (window.__CAT_MCP_APP__ || window.__CAT_SIDECAR__ && window.__CAT_SIDECAR__.embedded) {
    return startEmbeddedLivePolling();
  }
  const t = new AbortController();
  liveStreamAbort = t;
  setLiveConnState("connecting", "连接中…");
  try {
    const n = { accept: "text/event-stream" };
    const e = window.__CAT_SIDECAR__ || null;
    const o = e && e.consoleToken || safeStorageGet("consoleToken");
    if (o)
      n["x-console-token"] = o;
    const i = e && e.embedded ? new URLSearchParams(location.search).get("token") || "" : "";
    const a = e && e.sidecarToken || i;
    if (a)
      n["x-sidecar-token"] = a;
    const r = window.sidecar && typeof window.sidecar.fetch === "function" ? window.sidecar.fetch.bind(window.sidecar) : window.fetch.bind(window);
    const c = await r("api/live/stream?v=2", {
      method: "GET",
      headers: n,
      signal: t.signal,
      cache: "no-store"
    });
    if (t.signal.aborted) {
      await c.body?.cancel();
      return;
    }
    if (c.status === 401) {
      setLiveConnState("offline", "未授权（请检查令牌）");
      return;
    }
    if (!c.ok || !c.body) {
      throw new Error(`HTTP ${c.status}`);
    }
    liveReconnectDelay = 1500;
    setLiveConnState("online", "已连接 · 实时流");
    await readLiveFrames(c.body.getReader(), t.signal);
  } catch {
    if (t.signal.aborted)
      return;
  }
  if (liveStreamAbort === t && liveStreamStarted)
    scheduleLiveReconnect();
}
function ensureLiveStream() {
  if (document.hidden || currentConsolePage !== "live")
    return;
  if (liveStreamStarted)
    return;
  liveStreamStarted = true;
  connectLiveStream();
}
function reconnectLiveStreamNow() {
  if (!liveStreamStarted || document.hidden || currentConsolePage !== "live")
    return;
  liveReconnectDelay = 1500;
  connectLiveStream();
}
async function submitLiveInjection(t) {
  const n = document.getElementById("liveInjectKey").value.trim();
  const e = document.getElementById("liveInjectText");
  const o = e.value.trim();
  const i = document.getElementById("liveInjectMsg");
  if (!n) {
    i.textContent = "❌ 请先选择或输入目标会话 key（如 group:123456）";
    i.className = "meta err";
    return;
  }
  if (!o) {
    i.textContent = "❌ 请输入插话指令内容";
    i.className = "meta err";
    return;
  }
  t.disabled = true;
  i.textContent = "发送中…";
  i.className = "meta";
  try {
    const a = await api("/api/live/inject", "POST", { key: n, text: o });
    if (a.ok) {
      e.value = "";
      i.textContent = `✅ 已向 ${a.key || n} 投递管理员插话`;
      i.className = "meta ok";
      showConsoleToast(`已插话到 ${a.key || n}`);
    } else {
      i.textContent = "❌ " + (a.error || "发送失败");
      i.className = "meta err";
    }
  } catch (a) {
    i.textContent = "❌ " + (a?.message ?? a);
    i.className = "meta err";
  } finally {
    t.disabled = false;
  }
}
(() => {
  const t = document.getElementById("liveViewModeGroup");
  if (t) {
    try {
      const e = typeof safeStorageGet === "function" ? safeStorageGet(LIVE_VIEW_MODE_STORAGE_KEY) : "";
      if (e === "debug" || e === "simple")
        liveViewMode = e;
    } catch {
      globalThis.noteFallback?.("live:fallback:safeStorageGet");
    }
    setLiveViewMode(liveViewMode, { animate: false });
    t.addEventListener("click", (e) => {
      const o = e.target?.closest?.("[data-live-mode]");
      if (o)
        setLiveViewMode(o.dataset.liveMode);
    });
    mountLiveModeSwitcher(t);
  }
  const n = document.getElementById("liveOutcomeBar");
  if (n) {
    n.addEventListener("click", (e) => {
      const o = e.target?.closest?.("[data-live-outcome]");
      if (!o)
        return;
      liveOutcomeFilter = o.dataset.liveOutcome || "all";
      n.querySelectorAll("[data-live-outcome]").forEach((i) => {
        i.classList.toggle("is-active", i === o);
      });
      applyLiveFilter();
    });
  }
})();
