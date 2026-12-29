var __memOverviewInFlightPromise = null;
var __memOverviewInFlightAt = 0;
var __memOverviewRetryTimer = 0;
var __memOverviewRetryCount = 0;
function applySqliteMemoryOverviewData(e, { skipDetailRender: t = false, loadActiveSubTab: n = true, isOptimisticWarm: r = false } = {}) {
  if (!e || !e.ok)
    return;
  const a = memNode("personalityGrowth");
  if (a && !a.ontoggle)
    a.ontoggle = () => {
      if (a.open)
        void renderGrowthProfiles();
    };
  if (!r || !memUiState.overview)
    memUiState.overview = e;
  const o = e.counts || {};
  const s = Array.isArray(e.profiles) ? e.profiles : [];
  const d = s.length ? mergeProfilesByUser(s).length : o.l2 || 0;
  const S = (g, P, T) => {
    const M = memNode(g);
    if (M)
      M.innerHTML = `${P} <b>${T}</b>`;
  };
  S("memV2CountL0", "事件", o.l0 || 0);
  S("memV2CountL1", "事实", o.l1 || 0);
  S("memV2CountL2", "画像", o.l2 || 0);
  S("memV2CountDm", "私聊", o.dmProfiles || 0);
  S("memV2CountArch", "归档", o.archived || 0);
  const c = memNode("navMemoryCount");
  if (c)
    c.textContent = String(d);
  const C = memNode("memTabUsersCnt");
  const b = memNode("memTabAffectionCnt");
  const $ = memNode("memTabFactsCnt");
  const i = memNode("memTabConflictsCnt");
  const p = memNode("memTabEventsCnt");
  const l = memNode("memTabStarmapCnt");
  const y = memNode("memTabV20Cnt");
  const v = memNode("memTabWikiCnt");
  const h = memNode("memTabDlqCnt");
  const L = () => {
    if (C)
      C.textContent = String(d);
    if (b)
      b.textContent = String(d);
    if ($)
      $.textContent = String(o.l1 || 0);
    if (i) {
      i.textContent = String(o.conflicts || 0);
      i.classList.toggle("is-warn", (o.conflicts || 0) > 0);
    }
    if (p)
      p.textContent = String(o.l0 || 0);
    if (l)
      l.textContent = String((d || 0) + (o.l1 || 0));
    if (y) {
      const g = o.v20Total ?? (Number(o.selfFacts) || 0) + (Number(o.openPromises) || 0) + (Number(o.specialDays) || 0);
      y.textContent = String(g);
    }
    if (v && o.wikiPages !== void 0)
      v.textContent = String(o.wikiPages || 0);
    if (h && o.dlqPending !== void 0) {
      h.textContent = String(o.dlqPending || 0);
      h.classList.toggle("is-warn", (o.dlqPending || 0) > 0);
    }
  };
  L();
  const u = memNode("memRecallPerf");
  const m = e.recallPerformance;
  if (u && m) {
    const g = m.embedQueries ? Math.round(100 * m.cacheHits / m.embedQueries) + "%" : "—";
    u.textContent = `异步召回（含向量等待，最近 ${m.samples} 次）P50 ${m.p50} ms · P95 ${m.p95} ms ｜ 本次启动以来 · 查询缓存命中 ${g} · 向量超时 ${m.expired} · 历史候选 ${m.historical} · 扫描降级 ${m.scanFallbacks} · 注入 ${m.delivered} 条（含原话 ${m.quoted}）· 重复抑制 ${m.suppressed} · 日志丢弃 ${m.traceDrops}`;
  }
  const f = memNode("memV2SleepInfo");
  if (f) {
    const g = o.watermarks ? ` · 增量水位会话 ${o.watermarks}` : "";
    const P = o.superseded ? ` · 已取代旧条 ${o.superseded}` : "";
    f.textContent = e.lastSleep ? `上次 Sleep 整理：${new Date(e.lastSleep.ran_at).toLocaleString("zh-CN", { hour12: false })}（合并 ${e.lastSleep.merged_facts} · 清理 ${e.lastSleep.pruned_facts} · 画像 ${e.lastSleep.updated_profiles}${g}${P}）` : "尚未运行过夜间整理（默认凌晨 03:30 按水位增量整理并生成日常纪要）";
  }
  syncMemGroupDropdowns(e);
  renderMemMemberList({ skipDetailRender: t });
  if (!n)
    return;
  if (memUiState.topTab === "affection")
    void loadMemAffectionTab();
  if (memUiState.topTab === "groups")
    void loadMemGroupTab();
  if (memUiState.topTab === "conflicts")
    void loadMemConflictsTab();
  if (memUiState.topTab === "events")
    void loadRawEventsTimeline();
  if (memUiState.topTab === "starmap") {
    const g = Date.now() - (Number(memStarmapState.lastLoadedAt) || 0);
    if (!memStarmapState.inFlight && (!memStarmapState.nodes.length || g >= 1800)) {
      void loadMemStarmapTab({ softRefresh: memStarmapState.nodes.length > 0 });
    }
  }
  if (memUiState.topTab === "v20" && typeof loadMemV20Tab === "function")
    void loadMemV20Tab();
  if (memUiState.topTab === "wiki")
    void loadMemWikiTab();
  if (memUiState.topTab === "dlq")
    void loadMemDlqTab();
}
async function refreshSqliteMemoryOverview({ skipDetailRender: e = false, force: t = false } = {}) {
  const n = memNode("section-semantic-aux");
  if (n && !n.hidden && typeof loadSemanticAuxPanel === "function")
    void loadSemanticAuxPanel();
  if (memUiState.topTab === "users") {
    if (typeof loadMemIdentityLinksPanel === "function")
      void loadMemIdentityLinksPanel();
    if (typeof loadMemLinkedGroupsPanel === "function")
      void loadMemLinkedGroupsPanel();
  }
  const r = memNode("memV2ProfileList");
  const a = memNode("memV2FactList");
  if (!r && !a)
    return;
  if (memUiState.topTab === "starmap" && typeof memStarmapState !== "undefined" && typeof loadMemStarmapTab === "function" && !memStarmapState.nodes.length && !memStarmapState.inFlight) {
    void loadMemStarmapTab({ softRefresh: false });
  }
  if (!t && !memUiState.overview && typeof __ovLastMemOverview === "object" && __ovLastMemOverview?.ok) {
    try {
      applySqliteMemoryOverviewData(__ovLastMemOverview, {
        skipDetailRender: true,
        loadActiveSubTab: false,
        isOptimisticWarm: true
      });
    } catch {
      globalThis.noteFallback?.("memory:fallback:refreshSqliteMemoryOverview.applySqliteMemoryOverviewData");
    }
  }
  if (!t && __memOverviewInFlightPromise && Date.now() - __memOverviewInFlightAt < 600) {
    return __memOverviewInFlightPromise;
  }
  if (__memOverviewRetryTimer) {
    clearTimeout(__memOverviewRetryTimer);
    __memOverviewRetryTimer = 0;
  }
  __memOverviewInFlightAt = Date.now();
  let o;
  o = (async () => {
    try {
      const s = new URLSearchParams();
      if (memUiState.factsQuery) {
        s.set("q", memUiState.factsQuery);
        if (memUiState.selectedGroupScope)
          s.set("scope", memUiState.selectedGroupScope);
      }
      const d = "/api/memory-v2/overview" + (s.toString() ? `?${s.toString()}` : "");
      const S = await api(d);
      if (!S || !S.ok) {
        if (!memUiState.overview && __memOverviewRetryCount < 1 && typeof currentConsolePage === "string" && currentConsolePage === "memory") {
          __memOverviewRetryCount += 1;
          __memOverviewRetryTimer = setTimeout(() => {
            __memOverviewRetryTimer = 0;
            if (currentConsolePage === "memory")
              void refreshSqliteMemoryOverview({ skipDetailRender: e });
          }, 1200);
        }
        return;
      }
      __memOverviewRetryCount = 0;
      applySqliteMemoryOverviewData(S, { skipDetailRender: e, loadActiveSubTab: true });
    } catch {
      if (!memUiState.overview && __memOverviewRetryCount < 1 && typeof currentConsolePage === "string" && currentConsolePage === "memory") {
        __memOverviewRetryCount += 1;
        __memOverviewRetryTimer = setTimeout(() => {
          __memOverviewRetryTimer = 0;
          if (currentConsolePage === "memory")
            void refreshSqliteMemoryOverview({ skipDetailRender: e });
        }, 1200);
      }
    } finally {
      if (__memOverviewInFlightPromise === o) {
        __memOverviewInFlightPromise = null;
      }
    }
  })();
  __memOverviewInFlightPromise = o;
  return o;
}
function drawStarSky({ ctx: e, w: t, h: n, isDark: r, tSec: a }) {
  const o = memStarmapState;
  const s = e.createRadialGradient(t * 0.5, n * 0.44, 16, t * 0.5, n * 0.5, Math.max(t, n) * 0.78);
  if (r) {
    s.addColorStop(0, "#10193b");
    s.addColorStop(0.56, "#080d22");
    s.addColorStop(1, "#040611");
  } else {
    s.addColorStop(0, "#f3f8ff");
    s.addColorStop(0.58, "#e3edfe");
    s.addColorStop(1, "#d8e2fc");
  }
  e.fillStyle = s;
  e.fillRect(0, 0, t, n);
  const d = Array.isArray(o.nebulae) ? o.nebulae : [];
  const S = Math.max(t, n);
  for (const i of d) {
    const p = Math.cos(a * (i.freq || 0.2) + (i.phase || 0)) * 22;
    const l = Math.sin(a * ((i.freq || 0.2) * 0.82) + (i.phase || 0)) * 18;
    const y = i.rx * t + p + (o.panX - t * 0.5) * 0.055;
    const v = i.ry * n + l + (o.panY - n * 0.5) * 0.055;
    const h = i.rad * S;
    const L = e.createRadialGradient(y, v, h * 0.05, y, v, h);
    L.addColorStop(0, r ? i.c0 : i.l0 || i.c0);
    L.addColorStop(0.55, r ? i.c1 : i.l1 || i.c1);
    L.addColorStop(1, r ? "rgba(4, 6, 17, 0)" : "rgba(224, 235, 254, 0)");
    e.fillStyle = L;
    e.beginPath();
    e.arc(y, v, h, 0, Math.PI * 2);
    e.fill();
  }
  e.save();
  const c = t * 0.5 + (o.panX - t * 0.5) * 0.08;
  const C = n * 0.5 + (o.panY - n * 0.5) * 0.08;
  const b = Math.min(t, n);
  e.strokeStyle = r ? "rgba(148, 163, 184, 0.065)" : "rgba(71, 85, 105, 0.105)";
  e.lineWidth = 1;
  for (const i of [0.24, 0.44]) {
    e.beginPath();
    e.arc(c, C, b * i, 0, Math.PI * 2);
    e.stroke();
  }
  e.save();
  e.translate(c, C);
  e.rotate(a * 0.022 % (Math.PI * 2));
  e.setLineDash([6, 10]);
  e.strokeStyle = r ? "rgba(167, 139, 250, 0.085)" : "rgba(99, 102, 241, 0.135)";
  e.beginPath();
  e.arc(0, 0, b * 0.64, 0, Math.PI * 2);
  e.stroke();
  e.restore();
  e.setLineDash([3, 9]);
  e.strokeStyle = r ? "rgba(125, 211, 252, 0.055)" : "rgba(37, 99, 235, 0.095)";
  e.beginPath();
  e.moveTo(0, C);
  e.lineTo(t, C);
  e.moveTo(c, 0);
  e.lineTo(c, n);
  e.stroke();
  e.restore();
  const $ = (o.scale - 1) * 38;
  for (const i of o.bgStars) {
    const p = i.depth || 0.12;
    const l = Math.sin(a * 0.65 + (i.phase || 0)) * (i.swayAmp || 2);
    const y = (i.vx || 0) * a + l;
    const v = (i.vy || 0) * a + l * 0.6;
    const h = i.x + y + o.panX * p + (i.x - t * 0.5) * p * $ * 0.015;
    const L = i.y + v + o.panY * p + (i.y - n * 0.5) * p * $ * 0.015;
    const u = (h % t + t) % t;
    const m = (L % n + n) % n;
    const f = 0.5 + 0.5 * Math.sin(a * (i.speed || 0.7) + (i.phase || 0));
    const g = 0.76 + 0.24 * f;
    const P = r ? i.a : Math.min(0.92, i.a * 0.84 + 0.06);
    const T = Math.min(1, P * g);
    const M = r ? i.rgb || "233, 213, 255" : i.rgbLight || "59, 130, 246";
    if (i.bright) {
      const N = i.r * (3.6 + 1.2 * f);
      const I = e.createRadialGradient(u, m, 0.2, u, m, N);
      I.addColorStop(0, `rgba(${M}, ${T * (r ? 0.55 : 0.36)})`);
      I.addColorStop(1, `rgba(${M}, 0)`);
      e.fillStyle = I;
      e.beginPath();
      e.arc(u, m, N, 0, Math.PI * 2);
      e.fill();
      const w = i.r * (2.8 + 1.6 * f);
      e.strokeStyle = `rgba(${M}, ${T * (r ? 0.64 : 0.56)})`;
      e.lineWidth = r ? 0.85 : 0.95;
      e.beginPath();
      e.moveTo(u - w, m);
      e.lineTo(u + w, m);
      e.moveTo(u, m - w);
      e.lineTo(u, m + w);
      e.stroke();
    }
    e.fillStyle = `rgba(${M}, ${T})`;
    e.beginPath();
    e.arc(u, m, i.r, 0, Math.PI * 2);
    e.fill();
    if (!r && i.bright) {
      e.fillStyle = `rgba(255, 255, 255, ${Math.min(1, T * 0.95)})`;
      e.beginPath();
      e.arc(u, m, i.r * 0.52, 0, Math.PI * 2);
      e.fill();
    }
  }
}
function drawStarMeteors({ ctx: e, w: t, h: n, nowMs: r, isDark: a }) {
  const o = memStarmapState;
  stepMemStarmapMeteors(r, t, n);
  if (Array.isArray(o.meteors) && o.meteors.length) {
    for (const s of o.meteors) {
      const d = r - s.bornAt;
      if (d < 0 || d > s.lifeMs)
        continue;
      const S = d / s.lifeMs;
      const c = Math.sin(S * Math.PI);
      const C = d * 1e-3;
      const b = s.depth || 0.1;
      const $ = (o.panX - t * 0.5) * b;
      const i = (o.panY - n * 0.5) * b;
      const p = s.x0 + s.vx * C + $;
      const l = s.y0 + s.vy * C + i;
      const y = Math.hypot(s.vx, s.vy) || 1;
      const v = s.vx / y;
      const h = s.vy / y;
      const L = s.tailLen * (0.42 + 0.58 * c);
      const u = p - v * L;
      const m = l - h * L;
      const f = a ? s.rgbDark : s.rgbLight;
      const g = (s.alphaScale || 1) * c;
      const P = s.widthScale || 1;
      const T = s.headR || 1.65;
      e.save();
      const M = typeof e.createLinearGradient === "function" ? e.createLinearGradient(u, m, p, l) : null;
      if (M && typeof M.addColorStop === "function") {
        M.addColorStop(0, `rgba(${f}, 0)`);
        M.addColorStop(0.46, `rgba(${f}, ${Math.min(1, (a ? 0.18 : 0.15) * g)})`);
        M.addColorStop(0.82, `rgba(${f}, ${Math.min(1, (a ? 0.52 : 0.44) * g)})`);
        M.addColorStop(1, a ? `rgba(255, 255, 255, ${Math.min(1, 0.92 * g)})` : `rgba(${f}, ${Math.min(1, 0.86 * g)})`);
        e.strokeStyle = M;
      } else {
        e.strokeStyle = `rgba(${f}, ${Math.min(1, 0.55 * g)})`;
      }
      e.lineWidth = (a ? 1.55 : 1.7) * P;
      e.lineCap = "round";
      e.beginPath();
      e.moveTo(u, m);
      e.lineTo(p, l);
      e.stroke();
      if (s.bolide) {
        const N = T * (3.8 + 1.1 * c);
        const I = e.createRadialGradient(p, l, 0.2, p, l, N);
        I.addColorStop(0, `rgba(${f}, ${Math.min(1, (a ? 0.46 : 0.32) * g)})`);
        I.addColorStop(1, `rgba(${f}, 0)`);
        e.fillStyle = I;
        e.beginPath();
        e.arc(p, l, N, 0, Math.PI * 2);
        e.fill();
        const w = T * (2.2 + 0.9 * c);
        e.strokeStyle = a ? `rgba(255, 255, 255, ${Math.min(1, 0.56 * g)})` : `rgba(${f}, ${Math.min(1, 0.48 * g)})`;
        e.lineWidth = 0.85;
        e.beginPath();
        e.moveTo(p - w, l);
        e.lineTo(p + w, l);
        e.moveTo(p, l - w);
        e.lineTo(p, l + w);
        e.stroke();
      }
      e.fillStyle = a ? `rgba(255, 255, 255, ${Math.min(1, 0.94 * g)})` : `rgba(${f}, ${Math.min(1, 0.9 * g)})`;
      e.beginPath();
      e.arc(p, l, T, 0, Math.PI * 2);
      e.fill();
      e.restore();
    }
  }
}
function drawStarOrbits({ ctx: e, isDark: t }) {
  for (const n of memStarmapState.nodes) {
    if (n.type !== "group" || !isStarmapNodeVisible(n))
      continue;
    const r = n.orbitRadius || 115;
    e.save();
    const a = e.createRadialGradient(n.x, n.y, r * 0.08, n.x, n.y, r * 1.18);
    a.addColorStop(0, t ? "rgba(251, 191, 36, 0.075)" : "rgba(245, 158, 11, 0.09)");
    a.addColorStop(0.65, t ? "rgba(56, 189, 248, 0.035)" : "rgba(59, 130, 246, 0.045)");
    a.addColorStop(1, "rgba(0, 0, 0, 0)");
    e.fillStyle = a;
    e.beginPath();
    e.arc(n.x, n.y, r * 1.18, 0, Math.PI * 2);
    e.fill();
    e.setLineDash([5, 6]);
    e.strokeStyle = t ? "rgba(251, 191, 36, 0.22)" : "rgba(217, 119, 6, 0.30)";
    e.lineWidth = 1.1;
    e.beginPath();
    e.arc(n.x, n.y, r, 0, Math.PI * 2);
    e.stroke();
    e.setLineDash([2, 8]);
    e.strokeStyle = t ? "rgba(125, 211, 252, 0.12)" : "rgba(37, 99, 235, 0.16)";
    e.lineWidth = 0.85;
    e.beginPath();
    e.arc(n.x, n.y, r + 44, 0, Math.PI * 2);
    e.stroke();
    e.restore();
  }
}
function resolveStarFocus(e) {
  const t = memStarmapState;
  const n = t.hoveredId || t.selectedId;
  if (n) {
    t.activeFocusId = n;
    if (!t.rafId && t.focusMix <= 0) {
      t.focusMix = 1;
    }
  }
  const r = n ? Math.max(1e-3, Number(t.focusMix) || 0) : Number(t.focusMix) || 0;
  const a = r > 0.01 ? n || t.activeFocusId : "";
  const o = a ? t.neighborsById.get(a) || /* @__PURE__ */ new Set() : null;
  const s = t.search.trim().toLowerCase();
  const d = /* @__PURE__ */ new Set();
  if (s) {
    for (const b of t.nodes) {
      if (!isStarmapNodeVisible(b))
        continue;
      if (nodeMatchesStarmapSearch(b, s)) {
        d.add(b.id);
        const $ = t.neighborsById.get(b.id);
        if ($)
          for (const i of $)
            d.add(i);
      }
    }
  }
  const S = t.edgePulseOriginId;
  const c = S && t.edgePulseAt > 0 ? e - t.edgePulseAt : 9999;
  const C = c >= 0 && c <= 640 ? c / 640 : -1;
  return { liveFocusId: n, focusId: a, focusNeighbors: o, focusMix: r, qLow: s, matchedIds: d, pulseOrigin: S, pulseProgress: C };
}
function starEdgeAlpha(e, t, n, r) {
  return e ? r : n - (n - r) * t;
}
function drawStarEdges({ ctx: e, isDark: t }, n) {
  const r = memStarmapState;
  const { liveFocusId: a, focusId: o, qLow: s, matchedIds: d, focusMix: S, pulseOrigin: c, pulseProgress: C } = n;
  const b = [];
  const $ = t ? 0.38 : 0.34;
  const i = t ? 0.62 : 0.52;
  const p = t ? "rgba(110, 231, 183, 0.84)" : "rgba(5, 150, 105, 0.80)";
  for (const l of r.edges) {
    if (!isStarmapEdgeVisible(l))
      continue;
    const y = r.nodeById.get(l.source);
    const v = r.nodeById.get(l.target);
    if (!y || !v)
      continue;
    const h = Boolean(a && (l.source === a || l.target === a));
    const L = Boolean(o && (l.source === o || l.target === o));
    const u = Boolean(s && (!d.has(y.id) || !d.has(v.id)));
    const m = !L && o ? S : 0;
    e.save();
    let f;
    if (l.kind === "shared_topic") {
      f = t ? "192, 132, 252" : "124, 58, 237";
      e.setLineDash([5, 4]);
      e.strokeStyle = h ? t ? "rgba(216, 180, 254, 0.96)" : "rgba(124, 58, 237, 0.90)" : `rgba(${t ? "167, 139, 250" : "124, 58, 237"}, ${starEdgeAlpha(u, m, $, 0.08).toFixed(3)})`;
      e.lineWidth = h ? 1.95 : 1.05;
    } else if (l.kind === "relation") {
      f = t ? "244, 114, 182" : "219, 39, 119";
      e.strokeStyle = h ? t ? "rgba(249, 168, 212, 0.98)" : "rgba(219, 39, 119, 0.92)" : `rgba(${f}, ${starEdgeAlpha(u, m, i, 0.1).toFixed(3)})`;
      e.lineWidth = h ? 2.3 : 1.45;
    } else if (l.kind === "diary") {
      f = t ? "232, 121, 249" : "192, 38, 211";
      e.setLineDash([2, 3]);
      e.strokeStyle = `rgba(${f}, ${(h ? 0.86 : starEdgeAlpha(u, m, 0.32, 0.07)).toFixed(3)})`;
      e.lineWidth = 1.05;
    } else {
      f = t ? "56, 189, 248" : "37, 99, 235";
      e.strokeStyle = h ? p : `rgba(${t ? "148, 163, 184" : "100, 116, 139"}, ${starEdgeAlpha(u, m, 0.25, 0.06).toFixed(3)})`;
      e.lineWidth = h ? 1.55 : 0.9;
    }
    const g = u || m > 0.5;
    e.beginPath();
    e.moveTo(y.x, y.y);
    e.lineTo(v.x, v.y);
    e.stroke();
    e.restore();
    if (C >= 0 && (l.source === c || l.target === c)) {
      const [P, T] = l.source === c ? [y, v] : [v, y];
      const M = 1 - Math.pow(1 - C, 2.4);
      const N = Math.max(0, M - 0.24);
      const I = P.x + (T.x - P.x) * M;
      const w = P.y + (T.y - P.y) * M;
      const k = P.x + (T.x - P.x) * N;
      const U = P.y + (T.y - P.y) * N;
      const A = (1 - C) * 0.95;
      e.save();
      e.strokeStyle = `rgba(${f}, ${A})`;
      e.lineWidth = 2.6;
      e.beginPath();
      e.moveTo(k, U);
      e.lineTo(I, w);
      e.stroke();
      const R = e.createRadialGradient(I, w, 0.4, I, w, 7.5);
      R.addColorStop(0, `rgba(255, 255, 255, ${A})`);
      R.addColorStop(0.45, `rgba(${f}, ${A * 0.85})`);
      R.addColorStop(1, `rgba(${f}, 0)`);
      e.fillStyle = R;
      e.beginPath();
      e.arc(I, w, 7.5, 0, Math.PI * 2);
      e.fill();
      e.restore();
    }
    if (l.label && (h || l.kind === "relation" && r.scale >= 1.55 && !g)) {
      b.push({
        label: l.label,
        kind: l.kind,
        mx: (y.x + v.x) * 0.5,
        my: (y.y + v.y) * 0.5,
        isFocusEdge: h
      });
    }
  }
  return b;
}
function drawStarRipples({ ctx: e, isDark: t, nowMs: n }) {
  const r = memStarmapState;
  if (Array.isArray(r.ripples) && r.ripples.length) {
    for (const a of r.ripples) {
      const o = n - a.bornAt;
      if (o < 0 || o > 720)
        continue;
      const s = o / 720;
      const d = 1 - Math.pow(1 - s, 3);
      const S = Math.pow(1 - s, 1.65);
      const c = a.baseR + d * (a.baseR * 2.9 + 28);
      const C = a.baseR * 0.9 + Math.min(1, s * 1.45) * (a.baseR * 1.65 + 14);
      e.save();
      e.strokeStyle = a.color || "#38bdf8";
      e.globalAlpha = S * 0.82;
      e.lineWidth = Math.max(0.8, 2.5 * (1 - s));
      e.beginPath();
      e.arc(a.x, a.y, c, 0, Math.PI * 2);
      e.stroke();
      if (s < 0.72) {
        e.strokeStyle = t ? "#ffffff" : a.color || "#2563eb";
        e.globalAlpha = (1 - s / 0.72) * 0.65;
        e.lineWidth = 1.4;
        e.beginPath();
        e.arc(a.x, a.y, C, 0, Math.PI * 2);
        e.stroke();
      }
      if (Array.isArray(a.sparks)) {
        for (const b of a.sparks) {
          const $ = a.baseR * 0.8 + d * b.dist;
          const i = a.x + Math.cos(b.ang) * $;
          const p = a.y + Math.sin(b.ang) * $;
          e.fillStyle = b.white ? t ? "#ffffff" : "#3b82f6" : a.color || "#38bdf8";
          e.globalAlpha = S * 0.9;
          e.beginPath();
          e.arc(i, p, b.r * (1 - s * 0.55), 0, Math.PI * 2);
          e.fill();
        }
      }
      e.restore();
    }
  }
}
function paintStarScene(e) {
  const t = memStarmapState;
  const { ctx: n, nowMs: r } = e;
  drawStarSky(e);
  drawStarMeteors(e);
  n.translate(t.panX, t.panY);
  n.scale(t.scale, t.scale);
  drawStarOrbits(e);
  const a = resolveStarFocus(r);
  const o = drawStarEdges(e, a);
  drawStarRipples(e);
  const s = t.scale;
  const d = orderStarNodes(a);
  drawStarNodes(e, d, s);
  drawStarLabels(e, d, s, o);
}
