function isOrphanIdleAgySession(e) {
  if (!e)
    return false;
  const i = typeof e === "string" ? e : String(e.key || e.sessionId || "");
  if (!i.startsWith("agy-session-"))
    return false;
  if (typeof e === "string")
    return true;
  return !e.running && !(Number(e.queued) > 0);
}
function applyLiveFilter() {
  const e = document.getElementById("liveTimeline");
  if (e) {
    for (const i of Array.from(e.children)) {
      if (i.id === "liveEmptyState")
        continue;
      i.hidden = shouldHideLiveNode(i);
    }
  }
  updateLiveOutcomeCounts();
  updateLiveEmptyVisibility();
  renderLiveSessionChips();
  scheduleLiveAutoScroll();
}
function syncLiveInjectWhitelist(e, i) {
  const n = [];
  for (const t of Array.isArray(e) ? e : [])
    n.push("group:" + t);
  for (const t of Array.isArray(i) ? i : [])
    n.push("private:" + t);
  liveWhitelistKeys = n;
  syncLiveSessionSelects();
}
function syncLiveSessionSelects() {
  const e = document.getElementById("liveSessionFilter");
  const i = document.getElementById("liveInjectSelect");
  const n = [...liveSessionsMap.entries()].filter(([t, o]) => Boolean(t) && !isOrphanIdleAgySession(o)).map(([t]) => t).sort();
  if (e) {
    const t = n.map((o) => `${o}=${getLiveSessionDisplayName(o)}`).join("\0");
    if (e.dataset.sig !== t) {
      e.dataset.sig = t;
      const o = liveFilterKey;
      e.replaceChildren();
      const s = document.createElement("option");
      s.value = "";
      s.textContent = "全部会话";
      e.appendChild(s);
      for (const l of n) {
        const a = document.createElement("option");
        a.value = l;
        a.textContent = formatLiveSessionOption(l);
        e.appendChild(a);
      }
      if (o && !n.includes(o)) {
        const l = document.createElement("option");
        l.value = o;
        l.textContent = formatLiveSessionOption(o);
        e.appendChild(l);
      }
      if (document.activeElement !== e)
        e.value = o;
    }
  }
  if (i) {
    const t = [.../* @__PURE__ */ new Set([...n, ...liveWhitelistKeys])];
    const o = t.map((l) => `${l}=${getLiveSessionDisplayName(l)}:${liveSessionsMap.has(l) ? 1 : 0}`).join("\0");
    if (i.dataset.sig !== o) {
      i.dataset.sig = o;
      const l = i.value;
      i.replaceChildren();
      const a = document.createElement("option");
      a.value = "";
      a.textContent = "选择目标会话…";
      i.appendChild(a);
      for (const d of t) {
        const u = document.createElement("option");
        u.value = d;
        const f = liveSessionsMap.has(d);
        const c = formatLiveSessionOption(d);
        u.textContent = f ? `${c}（活跃）` : c;
        i.appendChild(u);
      }
      const r = document.createElement("option");
      r.value = "__custom__";
      r.textContent = "手动输入会话 key…";
      i.appendChild(r);
      if (l === "__custom__" || l && t.includes(l)) {
        if (document.activeElement !== i)
          i.value = l;
      } else if (!l && t.length && document.activeElement !== i) {
        i.value = liveFilterKey && t.includes(liveFilterKey) ? liveFilterKey : t[0];
      }
    }
    const s = document.getElementById("liveInjectKey");
    if (s) {
      if (!s.value.trim() && document.activeElement !== s && t.length) {
        s.value = liveFilterKey || t[0];
      }
      s.hidden = Boolean(i && i.value !== "__custom__" && t.length > 0);
    }
  }
}
function renderLiveSessionChips() {
  const e = document.getElementById("liveSessionChips");
  if (!e)
    return;
  const i = [...liveSessionsMap.values()].filter((t) => !isOrphanIdleAgySession(t)).sort((t, o) => Number(o.running) - Number(t.running) || (o.updatedAt || 0) - (t.updatedAt || 0));
  e.replaceChildren();
  if (!i.length) {
    const t = document.createElement("span");
    t.className = "meta";
    t.textContent = "暂无活跃会话，等待 QQ 消息或下方管理员插话…";
    e.appendChild(t);
    return;
  }
  const n = document.createElement("button");
  n.type = "button";
  n.className = "live-session-chip" + (liveFilterKey === "" ? " active" : "");
  n.textContent = `全部 (${i.length})`;
  n.addEventListener("click", () => {
    liveFilterKey = "";
    const t = document.getElementById("liveSessionFilter");
    if (t)
      t.value = "";
    applyLiveFilter();
    if (typeof window.staggerRevealCards === "function") {
      window.staggerRevealCards(Array.from(document.querySelectorAll("#liveTimeline .live-turn:not([hidden])")).slice(-10), { baseDelay: 0, stepMs: 28, maxDelay: 240, sortVisual: false });
    }
  });
  e.appendChild(n);
  for (const t of i) {
    const o = String(t.key || t.sessionId || "");
    if (!o)
      continue;
    if (isOrphanIdleAgySession(t)) {
      liveSessionsMap.delete(o);
      continue;
    }
    const s = document.createElement("button");
    s.type = "button";
    s.className = "live-session-chip" + (t.running ? " running" : "") + (liveFilterKey === o ? " active" : "");
    const l = getLiveSessionDisplayName(o);
    const a = t.running && t.currentTool ? `${translateLiveToolName(t.currentTool)}` : t.running ? "思考中" : Number(t.queued) > 0 ? `排队 ${t.queued}` : "空闲";
    const r = t.model || currentLiveModel || "";
    const d = [l || o];
    if (l)
      d.push(o);
    d.push(a);
    if (r)
      d.push(r);
    s.title = d.join(" · ");
    const u = document.createElement("span");
    u.className = "live-chip-dot";
    const f = document.createElement("strong");
    f.textContent = l || o;
    s.append(u, f);
    if (t.running) {
      const c = document.createElement("span");
      c.className = "live-chip-state";
      c.textContent = t.currentTool ? t.currentTool : "思考中";
      s.appendChild(c);
    }
    s.addEventListener("click", () => {
      liveFilterKey = liveFilterKey === o ? "" : o;
      const c = document.getElementById("liveSessionFilter");
      if (c)
        c.value = liveFilterKey;
      if (liveFilterKey) {
        const m = document.getElementById("liveInjectKey");
        if (m)
          m.value = liveFilterKey;
      }
      applyLiveFilter();
      if (typeof window.staggerRevealCards === "function") {
        window.staggerRevealCards(Array.from(document.querySelectorAll("#liveTimeline .live-turn:not([hidden])")).slice(-10), { baseDelay: 0, stepMs: 28, maxDelay: 240, sortVisual: false });
      }
    });
    e.appendChild(s);
  }
}
function applyLiveStatusSnapshot(e) {
  if (!e || typeof e !== "object")
    return;
  if (e.backend)
    currentBackend = String(e.backend);
  if (e.defaultModel || e.defaultEffort) {
    const l = e.quotaFallbackBackend || e.backend;
    const a = l === "openai-compat" && e.externalApi ? externalEffortLabel(e.externalApi) : "";
    const r = e.quotaFallbackActive ? a || "none" : e.defaultEffort ?? currentLiveEffort;
    updateLiveModelChip(e.defaultModel || currentLiveModel, r);
  }
  const i = Array.isArray(e.sessions) ? e.sessions : [];
  const n = /* @__PURE__ */ new Set();
  let t = 0;
  for (const l of i) {
    const a = String(l.key || l.sessionId || "");
    if (!a)
      continue;
    if (isOrphanIdleAgySession(l)) {
      liveSessionsMap.delete(a);
      continue;
    }
    n.add(a);
    if (l.running)
      t += 1;
    const r = String(l.displayName || "").trim();
    if (r)
      liveSessionNames.set(a, r);
    liveSessionsMap.set(a, {
      sessionId: l.sessionId || "",
      key: a,
      conversationId: l.conversationId || "",
      model: l.model || e.defaultModel || "",
      effort: l.effort || e.defaultEffort || "",
      running: Boolean(l.running),
      queued: Number(l.queued) || 0,
      currentTool: l.currentTool || "",
      updatedAt: Number(l.updatedAt) || Date.now(),
      displayName: r || getLiveSessionDisplayName(a)
    });
  }
  for (const l of [...liveSessionsMap.keys()]) {
    if (!n.has(l))
      liveSessionsMap.delete(l);
  }
  const o = Number(e.activeTurns);
  const s = Number.isFinite(o) ? o : t;
  updateLiveActiveBadge(s);
  syncLiveSessionSelects();
  renderLiveSessionChips();
}
function updateLiveSessionFromEvent(e) {
  const i = String(e.key || e.sessionId || "");
  if (!i)
    return;
  const n = liveSessionsMap.get(i) || {
    sessionId: e.sessionId || "",
    key: i,
    conversationId: "",
    model: currentLiveModel || "",
    effort: currentLiveEffort || "",
    running: false,
    queued: 0,
    currentTool: "",
    updatedAt: Date.now()
  };
  if (e.sessionId)
    n.sessionId = e.sessionId;
  if (e.conversationId)
    n.conversationId = e.conversationId;
  if (e.model)
    n.model = e.model;
  if (e.effort)
    n.effort = e.effort;
  n.updatedAt = Number(e.ts) || Date.now();
  if (e.type === "turn_start" || e.type === "init" || e.type === "text_delta" || e.type === "thinking_delta") {
    n.running = true;
  } else if (e.type === "tool_call") {
    n.running = true;
    n.currentTool = e.toolName || "tool";
  } else if (e.type === "tool_result") {
    n.currentTool = "";
  } else if (e.type === "turn_end" || e.type === "turn_error" || e.type === "turn_aborted") {
    n.running = false;
    n.currentTool = "";
  }
  liveSessionsMap.set(i, n);
  let t = 0;
  for (const o of liveSessionsMap.values())
    if (o.running)
      t += 1;
  updateLiveActiveBadge(t);
  syncLiveSessionSelects();
  renderLiveSessionChips();
}
onLiveEventSession = updateLiveSessionFromEvent;
document.getElementById("liveAutoScroll").addEventListener("change", () => {
  scheduleLiveAutoScroll();
});
(() => {
  const e = document.getElementById("liveExpandThinking");
  if (!e)
    return;
  try {
    const n = typeof safeStorageGet === "function" ? safeStorageGet(LIVE_EXPAND_THINKING_STORAGE_KEY) : "";
    if (n === "0")
      e.checked = false;
    else if (n === "1")
      e.checked = true;
  } catch {
    globalThis.noteFallback?.("live:fallback:safeStorageGet");
  }
  e.addEventListener("change", () => {
    const n = Boolean(e.checked);
    try {
      if (typeof safeStorageSet === "function")
        safeStorageSet(LIVE_EXPAND_THINKING_STORAGE_KEY, n ? "1" : "0");
    } catch {
      globalThis.noteFallback?.("live:fallback:safeStorageSet");
    }
    document.querySelectorAll("#liveTimeline details.live-block-thinking").forEach((t) => {
      t.open = n;
    });
  });
  const i = document.getElementById("liveTranslateThinking");
  if (i) {
    try {
      const n = typeof safeStorageGet === "function" ? safeStorageGet(LIVE_TRANSLATE_THINKING_STORAGE_KEY) : "";
      if (n === "0")
        i.checked = false;
      else if (n === "1")
        i.checked = true;
    } catch {
      globalThis.noteFallback?.("live:fallback:safeStorageGet");
    }
    i.addEventListener("change", () => {
      const n = Boolean(i.checked);
      try {
        if (typeof safeStorageSet === "function")
          safeStorageSet(LIVE_TRANSLATE_THINKING_STORAGE_KEY, n ? "1" : "0");
      } catch {
        globalThis.noteFallback?.("live:fallback:safeStorageSet");
      }
      document.querySelectorAll("#liveTimeline details.live-block-thinking").forEach((t) => {
        const o = t.querySelector(".live-block-thinking-body");
        const s = t.querySelector(".live-thinking-preview");
        if (!o)
          return;
        if (!o.dataset.origText)
          o.dataset.origText = o.textContent || "";
        applyThinkingBlockDisplay(o, s);
        if (n && !o.dataset.zhText) {
          requestThinkingBlockTranslate(o, s, { immediate: true });
        }
      });
    });
  }
})();
document.getElementById("liveClearBtn").addEventListener("click", () => {
  clearLiveTimelineDom();
  showConsoleToast("已清空实时时间线");
});
document.getElementById("liveAbortBtn").addEventListener("click", async function() {
  let e = liveFilterKey;
  if (!e) {
    const n = [...liveSessionsMap.values()].find((t) => t.running);
    e = n ? n.key : document.getElementById("liveInjectKey").value.trim();
  }
  const i = document.getElementById("liveInjectMsg");
  if (!e) {
    i.textContent = "请先筛选或选择一个会话再中止回合";
    i.className = "meta err";
    showConsoleToast("没有可中止的会话");
    return;
  }
  this.disabled = true;
  try {
    const n = await api("/api/live/abort", "POST", { key: e });
    if (n.ok) {
      const t = n.stopped ? `✅ 已中止 ${e} 当前回合` : `${e} 当前没有正在运行的回合`;
      i.textContent = t;
      i.className = "meta ok";
      showConsoleToast(t);
    } else {
      i.textContent = "❌ " + (n.error || "中止失败");
      i.className = "meta err";
    }
  } catch (n) {
    i.textContent = "❌ " + (n?.message ?? n);
    i.className = "meta err";
  } finally {
    this.disabled = false;
  }
});
document.getElementById("liveInjectSelect").addEventListener("change", (e) => {
  const i = e.target.value;
  const n = document.getElementById("liveInjectKey");
  if (!n)
    return;
  if (i === "__custom__") {
    n.hidden = false;
    n.focus?.();
  } else {
    n.hidden = true;
    if (i)
      n.value = i;
  }
});
document.getElementById("liveInjectSend").addEventListener("click", sendLiveInject);
document.getElementById("liveInjectText").addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey || !e.shiftKey && !e.isComposing) && e.key === "Enter") {
    e.preventDefault();
    sendLiveInject();
  }
});
function setLiveViewMode(e, { animate: i = true } = {}) {
  const n = liveViewMode === "debug" ? "debug" : "simple";
  liveViewMode = e === "debug" ? "debug" : "simple";
  try {
    if (typeof safeStorageSet === "function")
      safeStorageSet(LIVE_VIEW_MODE_STORAGE_KEY, liveViewMode);
  } catch {
    globalThis.noteFallback?.("live:fallback:setLiveViewMode.safeStorageSet");
  }
  const t = document.getElementById("liveTimeline");
  if (t) {
    t.dataset.viewMode = liveViewMode;
    if (i && n !== liveViewMode && typeof currentConsolePage === "string" && currentConsolePage === "live") {
      const s = liveViewMode === "debug" ? 1 : -1;
      t.classList.remove("is-lg-tab-enter");
      void t.offsetWidth;
      t.style.setProperty("--lg-tab-shift", `${s * 13}px`);
      t.style.setProperty("--lg-tab-dir", String(s));
      t.classList.add("is-lg-tab-enter");
      t.addEventListener("animationend", () => {
        t.classList.remove("is-lg-tab-enter");
        t.style.removeProperty("--lg-tab-shift");
        t.style.removeProperty("--lg-tab-dir");
      }, { once: true });
    }
  }
  document.querySelectorAll("#liveViewModeGroup [data-live-mode]").forEach((s) => {
    const l = s.dataset.liveMode === liveViewMode;
    s.classList.toggle("is-active", l);
    s.setAttribute("aria-selected", String(l));
  });
  const o = document.getElementById("liveViewModeGroup")?.__lgSeg;
  if (o && typeof o.sync === "function") {
    requestAnimationFrame(() => o.sync());
  }
}
window.setLiveViewMode = setLiveViewMode;
