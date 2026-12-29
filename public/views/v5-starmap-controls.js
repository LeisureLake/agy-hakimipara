function stepMemStarmapVisualSprings(a, n) {
  const e = memStarmapState;
  let t = false;
  const r = Math.min(0.034, Math.max(4e-3, a));
  if (e.camMode === "zoom") {
    const s = Math.log(Math.max(0.2, e.scale));
    const g = Math.log(Math.max(0.2, e.targetScale));
    const c = g - s;
    e.logScaleVel += (c * 300 - e.logScaleVel * 28.8) * r;
    const l = s + e.logScaleVel * r;
    const m = Math.min(3.8, Math.max(0.28, Math.exp(l)));
    e.scale = m;
    e.panX = e.zoomAnchorSx - e.zoomAnchorWx * m;
    e.panY = e.zoomAnchorSy - e.zoomAnchorWy * m;
    e.targetPanX = e.panX;
    e.targetPanY = e.panY;
    if (Math.abs(c) > 6e-4 || Math.abs(e.logScaleVel) > 4e-3) {
      t = true;
    } else {
      e.scale = e.targetScale;
      e.panX = e.zoomAnchorSx - e.zoomAnchorWx * e.scale;
      e.panY = e.zoomAnchorSy - e.zoomAnchorWy * e.scale;
      e.logScaleVel = 0;
      e.camMode = "idle";
    }
  } else if (e.camMode === "fly") {
    const s = e.targetPanX - e.panX;
    const g = e.targetPanY - e.panY;
    const c = e.targetScale - e.scale;
    const l = 260;
    const m = 30.8;
    e.panVelX += (s * l - e.panVelX * m) * r;
    e.panVelY += (g * l - e.panVelY * m) * r;
    e.scaleVel += (c * 270 - e.scaleVel * 31.2) * r;
    e.panX += e.panVelX * r;
    e.panY += e.panVelY * r;
    e.scale = Math.min(3.8, Math.max(0.28, e.scale + e.scaleVel * r));
    if (Math.hypot(s, g) > 0.35 || Math.hypot(e.panVelX, e.panVelY) > 2.2 || Math.abs(c) > 8e-4 || Math.abs(e.scaleVel) > 5e-3) {
      t = true;
    } else {
      e.panX = e.targetPanX;
      e.panY = e.targetPanY;
      e.scale = e.targetScale;
      e.panVelX = 0;
      e.panVelY = 0;
      e.scaleVel = 0;
      e.camMode = "idle";
    }
  }
  const o = e.search.trim().toLowerCase();
  for (const s of e.nodes) {
    if (!isStarmapNodeVisible(s))
      continue;
    const g = s.id === e.pressedId;
    const c = s.id === e.selectedId;
    const l = s.id === e.hoveredId;
    const m = Boolean(o && nodeMatchesStarmapSearch(s, o));
    const S = g ? 0.86 : c ? 1.28 : l ? 1.16 : m ? 1.12 : 1;
    const h = Number.isFinite(s._renderScale) ? s._renderScale : S;
    let u = Number.isFinite(s._scaleVel) ? s._scaleVel : 0;
    const f = S - h;
    if (Math.abs(f) > 2e-3 || Math.abs(u) > 0.012) {
      u += (f * 340 - u * 18.5) * r;
      s._renderScale = Math.max(0.45, Math.min(1.85, h + u * r));
      s._scaleVel = u;
      t = true;
    } else {
      s._renderScale = S;
      s._scaleVel = 0;
    }
  }
  const d = e.hoveredId || e.selectedId;
  const i = d ? 1 : 0;
  if (d)
    e.activeFocusId = d;
  const p = Number(e.focusMix) || 0;
  if (Math.abs(i - p) > 6e-3) {
    const s = 1 - Math.exp(-r * 18);
    e.focusMix = p + (i - p) * s;
    t = true;
  } else {
    e.focusMix = i;
    if (i === 0)
      e.activeFocusId = "";
  }
  if (Array.isArray(e.ripples) && e.ripples.length) {
    e.ripples = e.ripples.filter((s) => n - s.bornAt <= 720);
    if (e.ripples.length > 0)
      t = true;
  }
  if (e.edgePulseOriginId && n - e.edgePulseAt <= 660) {
    t = true;
  } else if (e.edgePulseOriginId) {
    e.edgePulseOriginId = "";
  }
  return t;
}
function zoomMemStarmapAt(a, n, e) {
  const t = memStarmapState;
  const r = Number.isFinite(n) ? n : (t.width || 720) * 0.5;
  const o = Number.isFinite(e) ? e : (t.height || 500) * 0.5;
  const d = t.camMode === "zoom" && Math.hypot(r - t.zoomAnchorSx, o - t.zoomAnchorSy) < 22;
  if (!d) {
    t.zoomAnchorSx = r;
    t.zoomAnchorSy = o;
    t.zoomAnchorWx = (r - t.panX) / t.scale;
    t.zoomAnchorWy = (o - t.panY) / t.scale;
    t.targetScale = t.scale;
  }
  const i = t.camMode === "zoom" ? t.targetScale : t.scale;
  const p = Math.min(3.2, Math.max(0.35, i * a));
  if (a > 1 && i >= 3.19 || a < 1 && i <= 0.351) {
    t.logScaleVel += a > 1 ? 0.45 : -0.45;
  }
  t.targetScale = p;
  t.camMode = "zoom";
  ensureMemStarmapAnimLoop();
}
function flyMemStarmapCameraTo(a, n, e) {
  const t = memStarmapState;
  t.targetScale = Math.min(3.2, Math.max(0.35, Number(e) || t.scale));
  t.targetPanX = Number(a) || 0;
  t.targetPanY = Number(n) || 0;
  t.camMode = "fly";
  ensureMemStarmapAnimLoop();
}
function animateMemStarmapToFit(a = 44) {
  const n = computeMemStarmapFitBox(a);
  flyMemStarmapCameraTo(n.panX, n.panY, n.scale);
}
function triggerMemStarmapNodeClickFx(a, { focusCamera: n = "edge", zoomIn: e = false } = {}) {
  const t = memStarmapState;
  if (!a)
    return;
  const r = starmapNowMs();
  const o = starmapNodeColor(a, true);
  const d = Number(a.radius) || 8;
  a._scaleVel = (Number(a._scaleVel) || 0) + 6.4;
  const i = t.neighborsById.get(a.id);
  if (i) {
    for (const c of i) {
      const l = t.nodeById.get(c);
      if (l && isStarmapNodeVisible(l)) {
        l._scaleVel = (Number(l._scaleVel) || 0) + 2.3;
      }
    }
  }
  const p = [];
  for (let c = 0; c < 8; c += 1) {
    const l = c * Math.PI * 2 / 8 + r % 17 * 0.04;
    p.push({
      ang: l,
      dist: d * 1.8 + 18 + c % 3 * 10,
      r: 1.4 + c % 2 * 0.8,
      white: c % 2 === 0
    });
  }
  t.ripples.push({
    x: a.x,
    y: a.y,
    baseR: d,
    color: o,
    bornAt: r,
    sparks: p
  });
  if (t.ripples.length > 6) {
    t.ripples.shift();
  }
  t.edgePulseOriginId = a.id;
  t.edgePulseAt = r;
  const s = t.width || 720;
  const g = t.height || 500;
  if (e || n === "center") {
    const c = e ? Math.min(2.2, Math.max(t.scale * 1.28, 1.32)) : t.scale;
    flyMemStarmapCameraTo(s * 0.5 - a.x * c, g * 0.5 - a.y * c, c);
  } else if (n === "edge") {
    const c = a.x * t.scale + t.panX;
    const l = a.y * t.scale + t.panY;
    const m = s * 0.2;
    const S = g * 0.2;
    const h = c < m || c > s - m || l < S || l > g - S;
    const u = h ? 0.72 : 0.16;
    const f = s * 0.5 - a.x * t.scale;
    const M = g * 0.5 - a.y * t.scale;
    flyMemStarmapCameraTo(t.panX + (f - t.panX) * u, t.panY + (M - t.panY) * u, t.scale);
  } else {
    ensureMemStarmapAnimLoop();
  }
}
function pickMemStarmapNodeAt(a, n) {
  const e = memStarmapState;
  const t = document.getElementById("memStarmapCanvas");
  if (!t)
    return null;
  const r = t.getBoundingClientRect();
  const o = a - r.left;
  const d = n - r.top;
  const i = (o - e.panX) / e.scale;
  const p = (d - e.panY) / e.scale;
  let s = null;
  let g = -1;
  let c = Infinity;
  for (let l = e.nodes.length - 1; l >= 0; l -= 1) {
    const m = e.nodes[l];
    if (!isStarmapNodeVisible(m))
      continue;
    const S = Math.max(1, Number(m._renderScale) || 1);
    const h = Math.max(10, (Number(m.radius) || 6) * S + 5);
    const u = Math.hypot(i - m.x, p - m.y);
    if (u > h)
      continue;
    const f = m.type === "group" ? 2 : m.type === "member" ? 1 : 0;
    if (f > g || f === g && u < c) {
      s = m;
      g = f;
      c = u;
    }
  }
  return s;
}
function beginStarDrag(a, n) {
  const e = memStarmapState;
  if (n.button !== void 0 && n.button !== 0)
    return;
  n.preventDefault();
  const t = pickMemStarmapNodeAt(n.clientX, n.clientY);
  e.movedDuringDrag = false;
  e.dragStartX = n.clientX;
  e.dragStartY = n.clientY;
  a.setPointerCapture?.(n.pointerId);
  a.classList.add("is-dragging");
  if (t) {
    e.dragNode = t;
    e.pressedId = t.id;
    scheduleMemStarmapSettle(18);
  } else {
    e.camMode = "idle";
    e.targetScale = e.scale;
    e.targetPanX = e.panX;
    e.targetPanY = e.panY;
    e.logScaleVel = 0;
    e.scaleVel = 0;
    e.panVelX = 0;
    e.panVelY = 0;
    e.panning = true;
  }
}
function moveStarPointer(a, n, e) {
  const t = memStarmapState;
  const r = a.getBoundingClientRect();
  if (t.dragNode) {
    const i = e.clientX - t.dragStartX;
    const p = e.clientY - t.dragStartY;
    if (Math.hypot(i, p) > 3) {
      t.movedDuringDrag = true;
      t.pressedId = "";
    }
    t.dragNode.x = (e.clientX - r.left - t.panX) / t.scale;
    t.dragNode.y = (e.clientY - r.top - t.panY) / t.scale;
    scheduleMemStarmapSettle(10);
    return;
  }
  if (t.panning) {
    const i = e.clientX - t.dragStartX;
    const p = e.clientY - t.dragStartY;
    if (Math.hypot(i, p) > 3)
      t.movedDuringDrag = true;
    t.panX += i;
    t.panY += p;
    t.targetPanX = t.panX;
    t.targetPanY = t.panY;
    t.dragStartX = e.clientX;
    t.dragStartY = e.clientY;
    drawMemStarmapFrame();
    return;
  }
  const o = pickMemStarmapNodeAt(e.clientX, e.clientY);
  const d = o ? o.id : "";
  if (d !== t.hoveredId) {
    t.hoveredId = d;
    a.style.cursor = o ? "pointer" : "grab";
    ensureMemStarmapAnimLoop();
  }
  if (n) {
    if (o) {
      const i = o.type === "fact" && o.clarityLabel ? `(${o.clarityLabel}${o.firstEraProtected ? "·🌱初遇" : ""})` : "";
      const p = o.type === "member" ? o.isOwner ? "👑 主人" : `🐾 群友${o.stageLabel ? `(${o.stageLabel})` : ""}` : o.type === "fact" ? `🧶 记忆${i}` : o.type === "wiki" ? "📔 手账" : "🐾 猫窝";
      const s = o.content || o.summary || o.relation || "";
      n.innerHTML = `<b>${esc(p)} · ${esc(o.label)}</b>${s ? `<div style="margin-top:2px;opacity:.86">${esc(String(s).slice(0, 72))}</div>` : ""}`;
      n.style.left = `${Math.min(r.width - 250, Math.max(8, e.clientX - r.left + 14))}px`;
      n.style.top = `${Math.min(r.height - 70, Math.max(8, e.clientY - r.top + 14))}px`;
      n.hidden = false;
    } else {
      n.hidden = true;
    }
  }
}
function endStarDrag(a, n) {
  const e = memStarmapState;
  a.classList.remove("is-dragging");
  const t = e.dragNode;
  const r = e.movedDuringDrag;
  e.pressedId = "";
  e.dragNode = null;
  e.panning = false;
  if (!r && n.type === "pointerup") {
    const o = t || pickMemStarmapNodeAt(n.clientX, n.clientY);
    const d = e.selectedId;
    const i = o ? o.id : "";
    e.selectedId = i;
    if (o) {
      renderMemStarmapInspector(o, { animate: d !== i });
      triggerMemStarmapNodeClickFx(o, { focusCamera: "edge", zoomIn: false });
    } else if (d) {
      renderMemStarmapInspector(null, { animate: false });
      ensureMemStarmapAnimLoop();
    } else {
      ensureMemStarmapAnimLoop();
    }
  } else {
    ensureMemStarmapAnimLoop();
  }
}
async function updateStarImportance(a, n) {
  const e = n ? 3 : 5;
  const t = await api("/api/memory-v2/fact-update", "POST", { id: a.factId, importance: e });
  if (t?.ok) {
    a.importance = e;
    a.radius = Math.round((3.4 + e * 0.65 + (a.noInject ? 0.8 : 0)) * 10) / 10;
    showConsoleToast(e >= 5 ? "⭐ 已升级为 ★5 核心置顶记忆" : "已恢复为 ★3 普通记忆");
    renderMemStarmapInspector(a);
    drawMemStarmapFrame();
    void refreshSqliteMemoryOverview();
  }
}
async function toggleStarPin(a) {
  const n = !a.noInject;
  const e = await api("/api/memory-v2/fact-update", "POST", { id: a.factId, noInject: n });
  if (e?.ok) {
    a.noInject = n;
    showConsoleToast(n ? "📌 已设为永久记忆卡（0 自动注入且永不清理）" : "📤 已恢复按需自动注入");
    renderMemStarmapInspector(a);
    drawMemStarmapFrame();
  }
}
async function saveStarContent(a) {
  const n = document.getElementById("memStarFactKeyInp")?.value?.trim() || "";
  const e = document.getElementById("memStarFactContentInp")?.value?.trim() || "";
  const t = await api("/api/memory-v2/fact-update", "POST", {
    id: a.factId,
    factKey: n,
    content: e
  });
  if (t?.ok) {
    a.factKey = n;
    a.content = e;
    a.label = e.slice(0, 26);
    showConsoleToast("✅ 已在图谱中更新记忆内容");
    renderMemStarmapInspector(a);
    drawMemStarmapFrame();
    void refreshSqliteMemoryOverview();
  } else {
    showConsoleToast("⚠️ 更新失败：请确认字数在 4~500 字之间");
  }
}
async function archiveStarFact(a) {
  const n = memStarmapState;
  const e = await api("/api/memory-v2/fact-archive", "POST", { id: a.factId });
  if (e?.ok !== false) {
    n.nodes = n.nodes.filter((t) => t.id !== a.id);
    n.edges = n.edges.filter((t) => t.source !== a.id && t.target !== a.id);
    n.nodeById.delete(a.id);
    n.selectedId = "";
    showConsoleToast("📦 已归档该记忆毛球");
    renderMemStarmapInspector(null);
    drawMemStarmapFrame();
    void refreshSqliteMemoryOverview();
  }
}
