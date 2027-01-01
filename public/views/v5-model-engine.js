function syncQuotaFallbackBanner(e) {
  const l = modelNode("msQuotaFallbackBanner");
  if (!l)
    return;
  const i = getQuotaFallbackMeta(e);
  if (!i.active) {
    l.hidden = true;
    l.textContent = "";
    return;
  }
  const t = i.model ? `（${i.model}${i.effort ? ` · 思考：${i.effort}` : ""}）` : "";
  const d = i.reason === "threshold" ? `AGY 剩余额度 ${i.quotaPercent ?? "?"}% · 设定阈值 ${i.quotaThresholdPercent}%` : "AGY 429 限流冷却中";
  const r = i.reason === "threshold" ? "额度恢复后自动切回" : "冷却结束后自动切回";
  l.textContent = `当前实际回复已由备用 ${i.providerLabel}${t}接管（${d}）；下方仍为你配置的 AGY 主模型，${r}。`;
  l.hidden = false;
}
function formatModelBadge(e, l) {
  const i = String(e || "").trim();
  const t = String(l || "").trim();
  if (!i)
    return "模型未指定";
  return t && t !== "none" ? `${i} · ${t}` : i;
}
function updateLiveModelChip(e, l) {
  if (e)
    currentLiveModel = String(e);
  if (l !== void 0)
    currentLiveEffort = String(l);
  const i = modelNode("liveCurrentModel");
  if (i)
    i.textContent = formatModelBadge(currentLiveModel, currentLiveEffort);
}
function updateLiveActiveBadge(e) {
  const l = Math.max(0, Number(e) || 0);
  currentActiveTurns = l;
  const i = modelNode("liveActiveCount");
  if (i) {
    i.textContent = String(l);
    i.classList.toggle("live-busy", l > 0);
    i.title = l > 0 ? `${l} 个回合正在思考中` : "当前无活跃回合";
  }
  const t = modelNode("liveAbortBtn");
  if (t) {
    t.classList.toggle("is-live-idle", l === 0);
  }
}
function applyBackendBranding(e) {
  const l = e || lastKnownStatus;
  const i = (l?.backend || currentBackend) === "agy-cli";
  const t = getEffectiveEngineMode(l);
  const d = getQuotaFallbackMeta(l);
  const r = d.active;
  const s = i && !r && t === "openai-compat";
  const _ = i && !r && t === "gemini-api";
  const o = i && !r && t === "client-ls";
  const n = modelNode("brandSubtitle");
  const a = modelNode("engineSectionTitle");
  if (n) {
    n.textContent = s ? "By Bilibili 陆嘉静 · OpenAI API" : _ ? "By Bilibili 陆嘉静 · Gemini API" : r ? d.reason === "threshold" ? "By Bilibili 陆嘉静 · 阈值接管中" : "By Bilibili 陆嘉静 · API 兜底中" : o ? "By Bilibili 陆嘉静 · 内置引擎" : "By Bilibili 陆嘉静 · AGY 引擎";
  }
  if (a)
    a.textContent = s || _ ? "主聊天模型选择" : "模型与思考强度";
  syncQuotaFallbackBanner(l);
  if (typeof syncResolvedModelInputs === "function" && Array.isArray(msFamilies) && msFamilies.length > 0) {
    syncResolvedModelInputs();
  }
}
function syncResolvedModelInputs() {
  const e = resolveModelFamilyRoute(msSelectedBaseId, msSelectedEffort);
  msSelectedEffort = e.effort;
  const l = e.modelId;
  const i = e.effort;
  const t = modelNode("dshModelSelect");
  const d = modelNode("dshEffortSelect");
  const r = modelNode("msResolvedIdPreview");
  if (t)
    t.value = l;
  if (d)
    d.value = i;
  if (r) {
    const s = getQuotaFallbackMeta();
    if (s.active) {
      const _ = s.effort ? `${s.model} · 思考：${s.effort}` : s.model || s.providerLabel;
      const o = s.reason === "threshold" ? `备用 ${s.providerLabel} 阈值接管中` : `备用 ${s.providerLabel} 兜底中`;
      const n = l ? `${l} (effort=${i})` : "—";
      r.textContent = `${_}（${o} · AGY 恢复后：${n}）`;
    } else {
      r.textContent = l ? isExternalEngineActive() ? `${l} (API 直连)` : `${l} (effort=${i})` : "—";
    }
  }
}
const __reducedMotionQuery = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
function pulseElementClass(e, l = "is-just-selected", i = 600) {
  if (!e || __reducedMotionQuery && __reducedMotionQuery.matches)
    return;
  if (e.__msPulseTimer)
    clearTimeout(e.__msPulseTimer);
  e.classList.remove(l);
  void e.offsetWidth;
  e.classList.add(l);
  e.__msPulseTimer = setTimeout(() => {
    e.classList.remove(l);
    e.__msPulseTimer = null;
  }, i);
}
function setEffortTrackVar(e, l, i) {
  if (__lgSlider.lastVars[l] === i)
    return;
  __lgSlider.lastVars[l] = i;
  e.style?.setProperty?.(l, i);
}
const qEffortPress = (e) => e <= 4e-3 ? "0" : e >= 0.985 ? "1" : (Math.round(e * 80) / 80).toFixed(3);
const qEffortGel = (e) => e <= 3e-3 ? "0" : (Math.round(e * 60) / 60).toFixed(3);
const qEffortChroma = (e) => e <= 0.01 ? "0" : (Math.round(e * 32) / 32).toFixed(3);
const qEffortSkew = (e) => Math.abs(e) < 0.12 ? "0deg" : `${(Math.round(e * 4) / 4).toFixed(2)}deg`;
function getEffortTrackPills(e, l = false) {
  const i = e && e.children ? e.children.length : 0;
  if (l || !__lgSlider.cachedPills || i !== __lgSlider.cachedChildCount) {
    __lgSlider.cachedPills = e ? Array.from(e.querySelectorAll("button.ms-effort-pill")) : [];
    __lgSlider.cachedChildCount = e && e.children ? e.children.length : 0;
  }
  return __lgSlider.cachedPills;
}
function getEffortThumbEl(e) {
  if (!e)
    return null;
  if (e.__lgThumbEl && e.__lgThumbEl.parentElement === e)
    return e.__lgThumbEl;
  const l = e.querySelector(":scope > .ms-lg-thumb");
  e.__lgThumbEl = l || null;
  return e.__lgThumbEl;
}
function paintEffortThumb(e, l, i) {
  const t = Math.abs(__lgSlider.vx);
  const d = Math.abs(__lgSlider.vy);
  const r = Math.max(0, Math.min(1, __lgSlider.pressP));
  const s = r * r * (3 - 2 * r);
  const _ = Math.max(0, Math.min(0.16, __lgSlider.gelX));
  const o = Math.max(0, Math.min(0.11, __lgSlider.gelY));
  const n = Math.min(1, Math.abs(__lgSlider.overRatio));
  const a = 1 + 0.088 * s + n * 0.075;
  const B = 1 + 0.165 * s - n * 0.062;
  const L = i ? 1 : 1 + _ - o * 0.52;
  const $ = i ? 1 : 1 - _ * 0.56 + o;
  const p = Math.max(0.82, Math.min(1.44, L * a));
  const y = Math.max(0.8, Math.min(1.38, $ * B));
  const P = -1.55 * s;
  const c = Math.max(-12, Math.min(12, __lgSlider.skew));
  const M = Math.min(0.25, _ + o);
  const b = Math.min(1.45, s * 0.86 + Math.min(0.68, Math.max(t / 320, _ * 4.6)));
  const T = Math.hypot(__lgSlider.x - __lgSlider.tx, __lgSlider.y - __lgSlider.ty) + Math.abs(__lgSlider.w - __lgSlider.tw) * 0.5;
  const h = Boolean(T > 0.65 || s > 4e-3 || b > 0.08 || M > 8e-3 || __lgSlider.pressed || __lgSlider.dragging);
  const g = s > 0.025;
  const S = Math.max(20, __lgSlider.w);
  const f = Math.max(20, __lgSlider.h);
  const w = __lgSlider.y + P;
  if (__lgSlider.lastLiveClass !== h) {
    __lgSlider.lastLiveClass = h;
    e.classList?.toggle?.("is-droplet-live", h);
  }
  setEffortTrackVar(e, "--seg-press-p", qEffortPress(s));
  setEffortTrackVar(e, "--seg-gel", qEffortGel(M));
  setEffortTrackVar(e, "--seg-skew", qEffortSkew(c));
  setEffortTrackVar(e, "--seg-chroma", qEffortChroma(b));
  if (t > 4)
    setEffortTrackVar(e, "--seg-dir", __lgSlider.vx >= 0 ? "1" : "-1");
  if (__lgSlider.liveBaseW <= 0)
    __lgSlider.liveBaseW = S;
  if (__lgSlider.liveBaseH <= 0)
    __lgSlider.liveBaseH = f;
  if (__lgSlider.lastPaintW < 0) {
    l.style.width = `${__lgSlider.liveBaseW.toFixed(2)}px`;
    __lgSlider.lastPaintW = __lgSlider.liveBaseW;
  }
  if (__lgSlider.lastPaintH < 0) {
    l.style.height = `${__lgSlider.liveBaseH.toFixed(2)}px`;
    __lgSlider.lastPaintH = __lgSlider.liveBaseH;
  }
  const u = S / __lgSlider.liveBaseW;
  const m = f / __lgSlider.liveBaseH;
  const E = p * u;
  const F = y * m;
  const C = __lgSlider.x + (S - __lgSlider.liveBaseW) * 0.5;
  const A = w + (f - __lgSlider.liveBaseH) * 0.5;
  if (Math.abs(u - 1) > 0.025 || Math.abs(m - 1) > 0.025) {
    const x = `${(19 / Math.max(0.2, u)).toFixed(1)}px / ${(19 / Math.max(0.2, m)).toFixed(1)}px`;
    if (__lgSlider.lastBorderRadius !== x) {
      l.style.borderRadius = x;
      __lgSlider.lastBorderRadius = x;
    }
  } else if (__lgSlider.lastBorderRadius !== "") {
    l.style.borderRadius = "";
    __lgSlider.lastBorderRadius = "";
  }
  const v = `translate3d(${C.toFixed(2)}px, ${A.toFixed(2)}px, 0) scale(${E.toFixed(4)}, ${F.toFixed(4)}) skewX(${c.toFixed(2)}deg)`;
  if (__lgSlider.lastTransform !== v) {
    l.style.transform = v;
    __lgSlider.lastTransform = v;
  }
  if (g || __lgSlider.textLensOn) {
    __lgSlider.textLensOn = g;
    window.__lgSyncDropletLens?.(e, {
      active: g,
      lift: s,
      items: g ? getEffortTrackPills(e) : null,
      x: __lgSlider.x,
      y: w,
      w: S,
      h: f,
      sx: p,
      sy: y,
      skewDeg: c,
      radiusPx: 18
    });
  }
  const R = i ? 0 : Math.max(-9.5, Math.min(9.5, -__lgSlider.vx * 62e-4 - __lgSlider.overRatio * 4.2));
  return { speedX: t, speedY: d, targetSkewNow: R };
}
function settleEffortThumb(e, l, i, t, d, r) {
  const s = Math.abs(__lgSlider.x - __lgSlider.tx) < 0.15 && Math.abs(__lgSlider.y - __lgSlider.ty) < 0.15 && Math.abs(__lgSlider.w - __lgSlider.tw) < 0.15 && Math.abs(__lgSlider.h - __lgSlider.th) < 0.15 && i < 0.8 && t < 0.8 && Math.abs(__lgSlider.pressP - r) < 0.012 && Math.abs(__lgSlider.vPress) < 0.22 && Math.abs(__lgSlider.gelX) < 25e-4 && Math.abs(__lgSlider.vGelX) < 0.018 && Math.abs(__lgSlider.gelY) < 25e-4 && Math.abs(__lgSlider.vGelY) < 0.018 && Math.abs(__lgSlider.skew - d) < 0.06 && Math.abs(__lgSlider.vSkew) < 0.16;
  if (s) {
    __lgSlider.x = __lgSlider.tx;
    __lgSlider.y = __lgSlider.ty;
    __lgSlider.w = __lgSlider.tw;
    __lgSlider.h = __lgSlider.th;
    __lgSlider.vx = 0;
    __lgSlider.vy = 0;
    __lgSlider.vw = 0;
    __lgSlider.vh = 0;
    __lgSlider.pressP = r;
    __lgSlider.vPress = 0;
    __lgSlider.gelX = 0;
    __lgSlider.vGelX = 0;
    __lgSlider.gelY = 0;
    __lgSlider.vGelY = 0;
    __lgSlider.skew = d;
    __lgSlider.vSkew = 0;
    const _ = Boolean(r > 0.1 || __lgSlider.pressed || __lgSlider.dragging);
    __lgSlider.lastLiveClass = _;
    e.classList?.toggle?.("is-droplet-live", _);
    setEffortTrackVar(e, "--seg-press-p", qEffortPress(r));
    setEffortTrackVar(e, "--seg-gel", "0");
    setEffortTrackVar(e, "--seg-skew", qEffortSkew(d));
    if (r === 0 && Math.abs(d) < 0.01) {
      __lgSlider.liveBaseW = __lgSlider.w;
      __lgSlider.liveBaseH = __lgSlider.h;
      __lgSlider.lastPaintW = __lgSlider.w;
      __lgSlider.lastPaintH = __lgSlider.h;
      if (__lgSlider.lastBorderRadius !== "") {
        l.style.borderRadius = "";
        __lgSlider.lastBorderRadius = "";
      }
      l.style.width = `${__lgSlider.w.toFixed(2)}px`;
      l.style.height = `${__lgSlider.h.toFixed(2)}px`;
      __lgSlider.lastLiveClass = false;
      e.classList?.remove?.("is-droplet-live");
      setEffortTrackVar(e, "--seg-press-p", "0");
      setEffortTrackVar(e, "--seg-gel", "0");
      setEffortTrackVar(e, "--seg-skew", "0deg");
      setEffortTrackVar(e, "--seg-chroma", "0");
      l.style.transform = `translate3d(${__lgSlider.x.toFixed(2)}px, ${__lgSlider.y.toFixed(2)}px, 0) scale(1, 1)`;
      if (typeof window.__lgSyncDropletLens === "function")
        window.__lgSyncDropletLens(e, { active: false });
    }
    __lgSlider.raf = 0;
  } else {
    __lgSlider.raf = requestAnimationFrame(stepLiquidEffortThumb);
  }
}
function wakeLiquidEffortThumb() {
  if (__lgSlider.isBypassed())
    return;
  if (!__lgSlider.raf) {
    __lgSlider.lastT = performance.now();
    __lgSlider.raf = requestAnimationFrame(stepLiquidEffortThumb);
  }
}
function resetEffortThumb(e, l) {
  __lgSlider.x = __lgSlider.tx;
  __lgSlider.y = __lgSlider.ty;
  __lgSlider.w = __lgSlider.tw;
  __lgSlider.h = __lgSlider.th;
  __lgSlider.vx = 0;
  __lgSlider.vy = 0;
  __lgSlider.vw = 0;
  __lgSlider.vh = 0;
  __lgSlider.pressP = 0;
  __lgSlider.vPress = 0;
  __lgSlider.gelX = 0;
  __lgSlider.vGelX = 0;
  __lgSlider.gelY = 0;
  __lgSlider.vGelY = 0;
  __lgSlider.skew = 0;
  __lgSlider.vSkew = 0;
  __lgSlider.overRatio = 0;
  const i = Math.max(20, __lgSlider.tw);
  const t = Math.max(20, __lgSlider.th);
  __lgSlider.liveBaseW = i;
  __lgSlider.liveBaseH = t;
  __lgSlider.lastPaintW = i;
  __lgSlider.lastPaintH = t;
  if (__lgSlider.lastBorderRadius !== "") {
    l.style.borderRadius = "";
    __lgSlider.lastBorderRadius = "";
  }
  __lgSlider.lastLiveClass = false;
  __lgSlider.textLensOn = false;
  e.classList?.remove?.("is-droplet-live");
  setEffortTrackVar(e, "--seg-press-p", "0");
  setEffortTrackVar(e, "--seg-gel", "0");
  setEffortTrackVar(e, "--seg-skew", "0deg");
  setEffortTrackVar(e, "--seg-chroma", "0");
  l.style.width = `${i}px`;
  l.style.height = `${t}px`;
  const d = `translate3d(${__lgSlider.tx}px, ${__lgSlider.ty}px, 0) scale(1, 1)`;
  __lgSlider.lastTransform = d;
  l.style.transform = d;
  if (typeof window.__lgSyncDropletLens === "function")
    window.__lgSyncDropletLens(e, { active: false });
}
function syncLiquidEffortThumb({ immediate: e = false } = {}) {
  const l = modelNode("msEffortTrack");
  const i = getEffortThumbEl(l);
  const t = l && l.querySelector("button.ms-effort-pill.is-selected");
  if (!l || !i || !t)
    return;
  getEffortTrackPills(l, true);
  if (l.offsetParent === null || t.offsetWidth === 0)
    return;
  const d = t.offsetLeft;
  const r = t.offsetTop;
  const s = t.offsetWidth;
  const _ = t.offsetHeight;
  __lgSlider.tx = d;
  __lgSlider.ty = r;
  __lgSlider.tw = s;
  __lgSlider.th = _;
  if (e || !l.__lgThumbReady || __lgSlider.isBypassed()) {
    l.__lgThumbReady = true;
    resetEffortThumb(l, i);
    return;
  }
  if (!__lgSlider.dragging && Math.hypot(d - __lgSlider.x, r - __lgSlider.y) > 8) {
    __lgSlider.vPress = Math.max(__lgSlider.vPress, 3.5);
  }
  wakeLiquidEffortThumb();
}
