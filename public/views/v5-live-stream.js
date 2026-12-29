function setLiveConnState(i, t) {
  const e = document.getElementById("liveConnBadge");
  if (!e)
    return;
  e.className = "live-conn-badge" + (i ? " " + i : "");
  e.textContent = t;
}
function appendLiveSystemNotice(i, t) {
  const e = document.getElementById("liveTimeline");
  if (!e)
    return;
  const o = document.createElement("div");
  o.className = "live-system-event";
  o.dataset.sessionKey = "*";
  const n = liveFormatClock(t);
  o.textContent = (n ? `[${n}] ` : "") + i;
  e.appendChild(o);
  pruneLiveTimelineIfNeeded();
  updateLiveEmptyVisibility();
  scheduleLiveAutoScroll();
}
function scheduleLiveReconnect() {
  clearTimeout(liveReconnectTimer ?? void 0);
  const i = liveReconnectDelay;
  liveReconnectDelay = Math.min(5e3, Math.round(liveReconnectDelay * 1.5));
  setLiveConnState("connecting", `重连中 (${(i / 1e3).toFixed(1)}s)…`);
  liveReconnectTimer = setTimeout(() => {
    if (liveStreamStarted)
      connectLiveStream();
  }, i);
}
async function connectLiveStream() {
  if (window.__CAT_MCP_APP__ || window.__CAT_SIDECAR__ && window.__CAT_SIDECAR__.embedded) {
    setLiveConnState("online", window.__CAT_MCP_APP__ ? "已连接 · MCP 实时流" : "已连接 · 内嵌实时流");
    await refreshLiveStatus();
    if (!mcpLivePollTimer) {
      let t = false;
      mcpLivePollTimer = window.HakimiPollScheduler ? window.HakimiPollScheduler.register("mcp-live-status", () => refreshLiveStatus(), {
        intervalMs: 1500,
        pages: ["live"],
        activePredicate: () => currentActiveTurns > 0
      }) : setInterval(() => {
        if (document.hidden || t)
          return;
        if (currentConsolePage === "live" || currentActiveTurns > 0) {
          t = true;
          Promise.resolve(refreshLiveStatus()).catch((e) => {
            if (e?.name !== "AbortError")
              globalThis.noteFallback?.("v5-live-stream:poll:liveStatus");
          }).finally(() => {
            t = false;
          });
        }
      }, 1500);
    }
    return;
  }
  if (liveStreamAbort) {
    try {
      liveStreamAbort.abort();
    } catch {
      globalThis.noteFallback?.("live:cleanup:connectLiveStream.abort");
    }
    liveStreamAbort = null;
  }
  clearTimeout(liveReconnectTimer ?? void 0);
  const i = new AbortController();
  liveStreamAbort = i;
  setLiveConnState("connecting", "连接中…");
  try {
    const t = { accept: "text/event-stream" };
    const e = window.__CAT_SIDECAR__ || null;
    const o = e && e.consoleToken || safeStorageGet("consoleToken");
    if (o)
      t["x-console-token"] = o;
    const n = e && e.embedded ? new URLSearchParams(location.search).get("token") || "" : "";
    const a = e && e.sidecarToken || n;
    if (a)
      t["x-sidecar-token"] = a;
    const w = window.sidecar && typeof window.sidecar.fetch === "function" ? window.sidecar.fetch.bind(window.sidecar) : window.fetch.bind(window);
    const c = await w("api/live/stream?v=2", {
      method: "GET",
      headers: t,
      signal: i.signal,
      cache: "no-store"
    });
    if (c.status === 401) {
      setLiveConnState("offline", "未授权（请检查令牌）");
      return;
    }
    if (!c.ok || !c.body) {
      throw new Error(`HTTP ${c.status}`);
    }
    liveReconnectDelay = 1500;
    setLiveConnState("online", "已连接 · 实时流");
    const S = c.body.getReader();
    const g = new TextDecoder("utf-8");
    let d = "";
    while (true) {
      const { value: h, done: y } = await S.read();
      if (y)
        break;
      d += g.decode(h, { stream: true });
      const v = d.split(/\r?\n\r?\n/);
      d = v.pop() ?? "";
      for (const b of v) {
        let u = "message";
        const m = [];
        for (const r of b.split(/\r?\n/)) {
          if (!r || r.startsWith(":"))
            continue;
          const s = r.indexOf(":");
          const f = s >= 0 ? r.slice(0, s) : r;
          let l = s >= 0 ? r.slice(s + 1) : "";
          if (l.startsWith(" "))
            l = l.slice(1);
          if (f === "event")
            u = l;
          else if (f === "data")
            m.push(l);
        }
        if (m.length)
          dispatchLiveSseFrame(u, m.join("\n"));
      }
    }
  } catch {
    if (i.signal.aborted)
      return;
  }
  if (liveStreamAbort === i && liveStreamStarted)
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
async function submitLiveInjection(i) {
  const t = document.getElementById("liveInjectKey").value.trim();
  const e = document.getElementById("liveInjectText");
  const o = e.value.trim();
  const n = document.getElementById("liveInjectMsg");
  if (!t) {
    n.textContent = "❌ 请先选择或输入目标会话 key（如 group:123456）";
    n.className = "meta err";
    return;
  }
  if (!o) {
    n.textContent = "❌ 请输入插话指令内容";
    n.className = "meta err";
    return;
  }
  i.disabled = true;
  n.textContent = "发送中…";
  n.className = "meta";
  try {
    const a = await api("/api/live/inject", "POST", { key: t, text: o });
    if (a.ok) {
      e.value = "";
      n.textContent = `✅ 已向 ${a.key || t} 投递管理员插话`;
      n.className = "meta ok";
      showConsoleToast(`已插话到 ${a.key || t}`);
    } else {
      n.textContent = "❌ " + (a.error || "发送失败");
      n.className = "meta err";
    }
  } catch (a) {
    n.textContent = "❌ " + (a?.message ?? a);
    n.className = "meta err";
  } finally {
    i.disabled = false;
  }
}
(() => {
  const i = document.getElementById("liveViewModeGroup");
  if (i) {
    try {
      const e = typeof safeStorageGet === "function" ? safeStorageGet(LIVE_VIEW_MODE_STORAGE_KEY) : "";
      if (e === "debug" || e === "simple")
        liveViewMode = e;
    } catch {
      globalThis.noteFallback?.("live:fallback:safeStorageGet");
    }
    setLiveViewMode(liveViewMode, { animate: false });
    i.addEventListener("click", (e) => {
      const o = e.target?.closest?.("[data-live-mode]");
      if (o)
        setLiveViewMode(o.dataset.liveMode);
    });
    mountLiveModeSwitcher(i);
  }
  const t = document.getElementById("liveOutcomeBar");
  if (t) {
    t.addEventListener("click", (e) => {
      const o = e.target?.closest?.("[data-live-outcome]");
      if (!o)
        return;
      liveOutcomeFilter = o.dataset.liveOutcome || "all";
      t.querySelectorAll("[data-live-outcome]").forEach((n) => {
        n.classList.toggle("is-active", n === o);
      });
      applyLiveFilter();
    });
  }
})();
