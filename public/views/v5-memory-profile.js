var MEM_MORE_TABS = /* @__PURE__ */ new Set(["conflicts", "recalls", "wiki", "events", "dlq"]);
function syncMemMoreTabState(e) {
  const i = memNode("memTabMore");
  const o = memNode("memTabMoreLabel");
  if (!i)
    return;
  const n = MEM_MORE_TABS.has(e);
  i.classList.toggle("is-active", n);
  i.setAttribute("aria-selected", n ? "true" : "false");
  if (o) {
    const m = n ? document.querySelector(`#memMoreMenu [data-mem-top="${e}"], [data-mem-top="${e}"].mem-more-item`) : null;
    const p = m ? Array.from(m.childNodes || []).filter((t) => t.nodeType === 3).map((t) => t.textContent).join("").trim() : "";
    o.textContent = p || "更多";
  }
}
function syncMemMoreBadge() {
  const e = memNode("memTabMoreDot");
  if (!e)
    return;
  const i = (o) => Number(String(memNode(o)?.textContent || "0").replace(/[^\d]/g, "")) || 0;
  e.hidden = !(i("memTabConflictsCnt") > 0 || i("memTabDlqCnt") > 0);
}
function toggleMemMoreMenu(e) {
  const i = memNode("memMoreMenu");
  const o = memNode("memTabMore");
  if (!i || !o)
    return;
  const n = typeof e === "boolean" ? e : i.hidden;
  if (!n) {
    if (i.hidden)
      return;
    i.classList.remove("is-open");
    o.setAttribute("aria-expanded", "false");
    i.hidden = true;
    return;
  }
  if (i.parentElement !== document.body)
    document.body.appendChild(i);
  syncMemMoreBadge();
  i.hidden = false;
  const m = o.getBoundingClientRect();
  const p = i.offsetWidth || 220;
  const t = i.offsetHeight || 240;
  const s = window.innerWidth || document.documentElement.clientWidth;
  const u = window.innerHeight || document.documentElement.clientHeight;
  const r = Math.max(8, Math.min(s - p - 8, m.left + m.width / 2 - p / 2));
  const d = m.top - t - 12 > 8 && m.top > u / 2;
  const a = d ? m.top - t - 12 : Math.min(u - t - 8, m.bottom + 10);
  i.style.left = `${Math.round(r)}px`;
  i.style.top = `${Math.round(a)}px`;
  i.dataset.side = d ? "above" : "below";
  i.style.setProperty("--mem-more-origin-x", `${Math.round(m.left + m.width / 2 - r)}px`);
  o.setAttribute("aria-expanded", "true");
  requestAnimationFrame(() => i.classList.add("is-open"));
  const l = i.querySelector(".mem-more-item.is-active") || i.querySelector(".mem-more-item");
  l?.focus?.({ preventScroll: true });
}
window.toggleMemMoreMenu = toggleMemMoreMenu;
(function e() {
  const i = memNode("memTabMore");
  const o = memNode("memMoreMenu");
  if (!i || !o)
    return;
  i.addEventListener("click", (n) => {
    n.stopPropagation();
    toggleMemMoreMenu();
  });
  document.addEventListener("pointerdown", (n) => {
    if (o.hidden)
      return;
    if (o.contains(n.target) || i.contains(n.target))
      return;
    toggleMemMoreMenu(false);
  }, true);
  document.addEventListener("keydown", (n) => {
    if (n.key === "Escape" && !o.hidden) {
      toggleMemMoreMenu(false);
      i.focus?.();
    }
  });
  window.addEventListener("resize", () => toggleMemMoreMenu(false));
  document.addEventListener("scroll", (n) => {
    if (o.hidden || o.contains(n.target))
      return;
    toggleMemMoreMenu(false);
  }, { passive: true, capture: true });
  o.addEventListener("keydown", (n) => {
    if (n.key !== "ArrowDown" && n.key !== "ArrowUp")
      return;
    const m = Array.from(o.querySelectorAll(".mem-more-item"));
    const p = m.indexOf(document.activeElement);
    const t = m[(p + (n.key === "ArrowDown" ? 1 : m.length - 1)) % m.length];
    n.preventDefault();
    t?.focus?.();
  });
  if (typeof MutationObserver === "function") {
    new MutationObserver(syncMemMoreBadge).observe(o, {
      subtree: true,
      childList: true,
      characterData: true
    });
  }
  syncMemMoreBadge();
  syncMemMoreTabState(memUiState.topTab || "starmap");
})();
async function runMemberJob(e, i) {
  let o = await api("/api/memory-v2/member-consolidate", "POST", { ...i, background: true });
  while (o.status === "running" && o.taskId) {
    e.textContent = `整理中 · 已处理 ${o.batchesProcessed} 批 / ${o.totalProcessedEvents} 条`;
    await new Promise((n) => setTimeout(n, 1600));
    o = await api(`/api/memory-v2/member-consolidate/status?taskId=${encodeURIComponent(o.taskId)}`);
  }
  return o;
}
function bindMemberManagement({ prof: e, isPrivProf: i, dmGroupId: o }) {
  const n = async (s, u, r, d) => {
    if (!s || s.disabled)
      return;
    const a = s.textContent;
    s.disabled = true;
    s.textContent = "AI 深度整理中…";
    try {
      const l = await runMemberJob(s, {
        groupId: u,
        userId: e.userId,
        forceOverwrite: Boolean(d),
        drainAllBatches: true,
        resetWatermark: Boolean(d)
      });
      if (l?.ok) {
        const y = [];
        if (l.relationUpdated)
          y.push("关系已更新");
        if (l.summaryUpdated)
          y.push("摘要已更新");
        if (l.aliasesAdded)
          y.push(`别名 +${l.aliasesAdded}`);
        if (l.tagsAdded)
          y.push(`标签 +${l.tagsAdded}`);
        if (l.dirtyTagsRemoved)
          y.push(`清脏词 -${l.dirtyTagsRemoved}`);
        if (l.factsAdded)
          y.push(`事实 +${l.factsAdded}`);
        if (l.jokesAdded)
          y.push(`梗 +${l.jokesAdded}`);
        if (l.relationsAdded)
          y.push(`关系网 +${l.relationsAdded}`);
        const g = l.mode === "llm" ? "AI 深度归纳" : "本地增强规则";
        const h = isMemPrivate(u);
        const b = l.noEvents ? h ? "暂无私聊互动记录" : "暂无近期发言记录" : "画像已是最新";
        const f = y.length ? y.join(" · ") : b;
        const c = l.llmFallbackReason ? `（AI 通道暂不可用，已回退规则：${l.llmFallbackReason.slice(0, 42)}）` : "";
        showConsoleToast(l.warning || `⚡ ${r}整理完成（${g}）：${f}${c}`);
        if (memUiState.selectedKey !== profileKey(e)) {
          void refreshSqliteMemoryOverview({ skipDetailRender: true });
          return;
        }
        memUiState.memberDetail = null;
        await refreshSqliteMemoryOverview({ skipDetailRender: true });
        if (typeof fetchSelectedMemberDetail === "function") {
          await fetchSelectedMemberDetail(e);
        }
      } else {
        showConsoleToast("⚠️ " + (l?.error || "请先保存一次该成员档案后再执行整理"));
      }
    } finally {
      if (s.isConnected) {
        s.disabled = false;
        s.textContent = a;
      }
    }
  };
  const m = memNode("memConsolidateBtn");
  m?.addEventListener("click", (s) => void n(m, e.groupId, i ? "私聊画像" : "群聊画像", s?.shiftKey));
  const p = memNode("memConsolidateDmBtn");
  p?.addEventListener("click", (s) => void n(p, o, "私聊画像", s?.shiftKey));
  const t = memNode("memDeleteProfileBtn");
  t?.addEventListener("click", async () => {
    if (t.dataset.armed !== "1") {
      t.dataset.armed = "1";
      t.textContent = "⚠ 再次点击确认删除";
      setTimeout(() => {
        if (t.isConnected) {
          t.dataset.armed = "";
          t.textContent = "🗑 删除档案";
        }
      }, 3e3);
      return;
    }
    const s = Array.isArray(e._scopes) && e._scopes.length > 1 ? e._scopes.map((r) => ({ groupId: r.groupId, userId: r.userId || e.userId })) : [{ groupId: e.groupId, userId: e.userId }];
    const u = await api("/api/memory-v2/profile-delete", "POST", {
      groupId: e.groupId,
      userId: e.userId,
      scopes: s,
      cascade: true
    });
    if (u?.ok || u?.deletedRow) {
      showConsoleToast(u.ok ? `🗑 已删除该成员档案与关联记忆（${s.length} 个作用域）` : "⚠️ 档案已删除，但未能保存好友隐藏状态");
      if (memUiState.selectedKey === profileKey(e))
        selectMemoryProfile("");
      void refreshSqliteMemoryOverview({ force: true });
    } else {
      showConsoleToast(u?.error || "⚠️ 删除未生效或档案已不存在");
    }
  });
}
function bindMemberAffection(e, i) {
  const o = memNode("memEditAffSlider");
  const n = memNode("memEditAffInput");
  const m = memNode("memEditAffLocked");
  const p = (t) => {
    const s = Math.min(100, Math.max(-20, Math.round((Number(t) || 0) * 10) / 10));
    const u = resolveAffectionStageUi(s);
    const r = memNode("memDetailAffBadge");
    const d = memNode("memDetailAffHint");
    const a = memNode("memDetailAffBarFill");
    if (r)
      r.innerHTML = renderAffectionBadgeHtml(s, Boolean(m?.checked), true);
    if (d)
      d.textContent = u.hint;
    if (a) {
      a.style.width = `${computeAffBarPctUi(s)}%`;
      a.style.background = u.color;
    }
  };
  o?.addEventListener("input", () => {
    if (n)
      n.value = o.value;
    p(o.value);
  });
  n?.addEventListener("input", () => {
    if (o)
      o.value = n.value;
    p(n.value);
  });
  m?.addEventListener("change", () => {
    p(n ? n.value : e.affinity);
  });
  memNode("memSaveAffQuickBtn")?.addEventListener("click", async function() {
    this.disabled = true;
    try {
      const t = Number(memNode("memEditAffInput")?.value ?? e.affinity);
      const s = Number(memNode("memEditTrustInput")?.value ?? e.trust ?? 0);
      const u = Number(memNode("memEditIntimacyInput")?.value ?? e.intimacy ?? 0);
      const r = Boolean(memNode("memEditAffLocked")?.checked);
      const d = memNode("memEditAffNote")?.value?.trim() || "";
      const a = await api("/api/memory-v2/affection/set", "POST", {
        groupId: e.groupId,
        userId: e.userId,
        nickname: e.nickname,
        affinity: t,
        trust: s,
        intimacy: u,
        locked: r,
        note: d,
        reason: d || "画像页手动调整好感"
      });
      if (a?.ok) {
        showConsoleToast(`💗 已更新好感度为 ${a.afterScore}（信任 ${a.trust ?? s} / 亲密 ${a.intimacy ?? u}）【${a.stage?.label || ""}】${a.locked ? " 🔒已锁定" : ""}`);
        i();
      } else {
        showConsoleToast("❌ " + (a?.error || "保存好感度失败"));
      }
    } finally {
      this.disabled = false;
    }
  });
  memNode("memClearImprintBtn")?.addEventListener("click", async function() {
    this.disabled = true;
    try {
      const t = await api("/api/memory-v2/affection/set", "POST", {
        groupId: e.groupId,
        userId: e.userId,
        nickname: e.nickname,
        clearImprint: true,
        reason: "控制台手动清除情绪烙印"
      });
      if (t?.ok) {
        showConsoleToast("🧹 已清除当前短时情绪烙印");
        i();
      } else {
        showConsoleToast("❌ " + (t?.error || "清除失败"));
      }
    } finally {
      this.disabled = false;
    }
  });
  memNode("memEvalAffBtn")?.addEventListener("click", async function() {
    this.disabled = true;
    const t = this.textContent;
    this.textContent = "⏳ 评估中…";
    try {
      const s = await api("/api/memory-v2/affection/eval", "POST", {
        groupId: e.groupId,
        userId: e.userId
      });
      if (s?.ok && s.result) {
        const u = (s.result.appliedDelta || 0) > 0 ? "+" : "";
        const r = s.result.damped && s.result.damperNote ? `（${s.result.damperNote}）` : "";
        showConsoleToast(`✨ AI 评估完成：${s.result.beforeScore} → ${s.result.afterScore} (${u}${s.result.appliedDelta || 0})${r} · ${s.evaluation?.reason || ""}`);
        i();
      } else {
        showConsoleToast("⚠️ " + (s?.error || "评估未完成"));
      }
    } finally {
      this.disabled = false;
      this.textContent = t;
    }
  });
}
function bindMemberJokes(e) {
  memNode("memJokesList")?.addEventListener("click", async (o) => {
    const n = o.target?.closest?.("[data-joke-archive], [data-joke-rm]");
    if (!n || n.disabled)
      return;
    const m = Number(n.dataset.jokeArchive ?? n.dataset.jokeRm);
    if (!Number.isInteger(m) || m < 0 || m >= memUiState.draftJokes.length)
      return;
    n.disabled = true;
    const p = memUiState.draftJokes[m];
    const t = memUiState.draftJokes.filter((r, d) => d !== m);
    const s = Array.isArray(memUiState.draftArchivedJokes) ? memUiState.draftArchivedJokes : [];
    const u = [p, ...s.filter((r) => r !== p)];
    try {
      await persistDraftJokesAndRefresh(e, t, "📦 已归档共同梗，可在「关系与归档」中恢复", u);
    } finally {
      if (n.isConnected)
        n.disabled = false;
    }
  });
  const i = async () => {
    const o = memNode("memNewJokeInput");
    const n = memNode("memAddJokeBtn");
    const m = o?.value?.trim().slice(0, 60);
    if (!m)
      return;
    if (memUiState.draftJokes.includes(m)) {
      if (o)
        o.value = "";
      return;
    }
    if (n)
      n.disabled = true;
    try {
      const p = [...memUiState.draftJokes, m];
      const t = Array.isArray(memUiState.draftArchivedJokes) ? memUiState.draftArchivedJokes : [];
      const s = t.includes(m) ? t.filter((r) => r !== m) : void 0;
      const u = await persistDraftJokesAndRefresh(e, p, "已添加共同梗并保存", s);
      if (u && o)
        o.value = "";
    } finally {
      if (n)
        n.disabled = false;
    }
  };
  memNode("memAddJokeBtn")?.addEventListener("click", () => {
    void i();
  });
  memNode("memNewJokeInput")?.addEventListener("keydown", (o) => {
    if (o.key === "Enter") {
      o.preventDefault();
      void i();
    }
  });
}
function drawStarNodes({ ctx: e, isDark: i, nowMs: o }, n, m) {
  for (const p of n) {
    const { nd: t, isHovered: s, isSelected: u, isSearchHit: r, dimmed: d, dimWeight: a } = p;
    const l = starmapNodeColor(t, i);
    const y = Math.min(1, Math.max(0.48, Number(t.brightness) || 0.88));
    const g = y - (y - 0.18) * (a || 0);
    const h = u || s;
    const b = Number.isFinite(t._renderScale) ? t._renderScale : u ? 1.26 : s ? 1.16 : 1;
    const f = Math.max(2.5, (Number(t.radius) || 6) * b);
    e.save();
    e.globalAlpha = g;
    if (!d || r) {
      const c = f * (t.type === "group" ? 2.85 : t.isOwner ? 2.75 : u ? 2.6 : 2.25);
      const v = e.createRadialGradient(t.x, t.y, f * 0.22, t.x, t.y, c);
      v.addColorStop(0, l);
      v.addColorStop(1, "rgba(0, 0, 0, 0)");
      e.save();
      e.globalAlpha = g * (h ? 0.62 : 0.46);
      e.fillStyle = v;
      e.beginPath();
      e.arc(t.x, t.y, c, 0, Math.PI * 2);
      e.fill();
      e.restore();
    }
    if (t.type === "member") {
      const c = f * m >= 6.2 ? ensureStarmapAvatarImage(memAvatarUid(t.userId, t)) : null;
      if (c) {
        e.save();
        e.beginPath();
        e.arc(t.x, t.y, f, 0, Math.PI * 2);
        e.closePath();
        e.clip();
        e.drawImage(c, t.x - f, t.y - f, f * 2, f * 2);
        e.restore();
      } else {
        e.fillStyle = l;
        e.beginPath();
        e.arc(t.x, t.y, f, 0, Math.PI * 2);
        e.fill();
        if (f >= 7.5) {
          const v = String(t.label || t.userId || "?").trim().slice(0, 1).toUpperCase();
          e.font = `600 ${Math.round(f * 0.92)}px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif`;
          e.textAlign = "center";
          e.textBaseline = "middle";
          e.fillStyle = "#ffffff";
          e.fillText(v, t.x, t.y + 0.5);
        }
      }
      e.lineWidth = t.isOwner ? 2.6 : 2.05;
      e.strokeStyle = l;
      e.beginPath();
      e.arc(t.x, t.y, f + 0.8, 0, Math.PI * 2);
      e.stroke();
      if (t.isOwner) {
        e.save();
        e.setLineDash([3, 2.5]);
        e.lineWidth = 1.3;
        e.strokeStyle = "#fde68a";
        e.beginPath();
        e.arc(t.x, t.y, f + 4.2, 0, Math.PI * 2);
        e.stroke();
        e.restore();
        e.font = "11px -apple-system, BlinkMacSystemFont, sans-serif";
        e.textAlign = "center";
        e.fillText("👑", t.x, t.y - f - 4);
      }
    } else if (t.type === "group") {
      e.fillStyle = l;
      e.beginPath();
      e.arc(t.x, t.y, f, 0, Math.PI * 2);
      e.fill();
      e.lineWidth = 2.1;
      e.strokeStyle = "#fef3c7";
      e.stroke();
      e.font = `${Math.max(11, Math.round(f * 0.88))}px -apple-system, BlinkMacSystemFont, sans-serif`;
      e.textAlign = "center";
      e.textBaseline = "middle";
      e.fillText(t.groupId === "global" ? "🌐" : "🐾", t.x, t.y + 0.5);
    } else if (t.type === "fact" && (Number(t.importance) || 3) >= 5) {
      e.fillStyle = l;
      drawStarmapDiamond(e, t.x, t.y, f);
      e.fill();
    } else if (t.type === "wiki") {
      e.fillStyle = l;
      const c = f * 1.65;
      e.beginPath();
      if (typeof e.roundRect === "function") {
        e.roundRect(t.x - c * 0.5, t.y - c * 0.5, c, c, 3.5);
      } else {
        e.rect(t.x - c * 0.5, t.y - c * 0.5, c, c);
      }
      e.fill();
    } else {
      e.fillStyle = l;
      e.beginPath();
      e.arc(t.x, t.y, f, 0, Math.PI * 2);
      e.fill();
      if (t.noInject) {
        e.lineWidth = 1.4;
        e.strokeStyle = "#e0e7ff";
        e.stroke();
      }
    }
    if (h || r) {
      const c = f + (t.isOwner ? 6.2 : 3.8);
      e.lineWidth = u ? 2.2 : 1.6;
      e.strokeStyle = r ? "#f59e0b" : i ? "#ffffff" : "#2563eb";
      e.beginPath();
      e.arc(t.x, t.y, c, 0, Math.PI * 2);
      e.stroke();
      if (u) {
        e.save();
        const v = o * 12e-4 % (Math.PI * 2);
        e.translate(t.x, t.y);
        e.rotate(v);
        e.setLineDash([4.5, 4.5]);
        e.lineWidth = 1.25;
        e.strokeStyle = l;
        e.beginPath();
        e.arc(0, 0, c + 4.2, 0, Math.PI * 2);
        e.stroke();
        e.restore();
      }
    }
    e.restore();
  }
}
function drawStarLabels({ ctx: e, isDark: i }, o, n, m) {
  const p = [];
  const t = (r, d, a, l, y = false) => {
    const g = 4 / Math.max(0.4, n);
    const h = 2.5 / Math.max(0.4, n);
    const b = {
      x1: r - a * 0.5 - g,
      y1: d - l - h,
      x2: r + a * 0.5 + g,
      y2: d + h
    };
    if (!y) {
      for (const f of p) {
        if (b.x1 < f.x2 && b.x2 > f.x1 && b.y1 < f.y2 && b.y2 > f.y1) {
          return false;
        }
      }
    }
    p.push(b);
    return true;
  };
  const s = () => {
    const r = [];
    for (const d of o) {
      const { nd: a, isHovered: l, isSelected: y, isSearchHit: g, dimmed: h } = d;
      if (!a.label)
        continue;
      const b = a.type === "member" && (a.isOwner || (Number(a.affinity) || 0) >= 35 || (Number(a.msgCount) || 0) >= 12);
      const f = a.type === "group" || l || y || g || b || a.type === "member" && n >= 0.84 || (a.type === "fact" || a.type === "wiki") && n >= 1.35 && !h;
      if (!f)
        continue;
      const c = l || y || g;
      const v = c ? 4e3 : a.type === "group" ? 3e3 : a.type === "member" ? (a.isOwner ? 2e3 : 1e3) + Math.max(0, Number(a.affinity) || 0) * 5 + Math.min(200, Number(a.msgCount) || 0) : 100;
      const k = Number(a.radius) || 6;
      const M = Number.isFinite(a._renderScale) ? a._renderScale : l || y ? 1.22 : 1;
      r.push({
        nd: a,
        isFocused: c,
        dimmed: h,
        prio: v,
        baseR: k,
        r: k * M
      });
    }
    return r;
  };
  const u = s();
  u.sort((r, d) => d.prio - r.prio);
  for (const r of u) {
    const { nd: d, isFocused: a, dimmed: l, baseR: y, r: g } = r;
    e.save();
    e.font = `${d.type === "group" ? "600 12px" : a ? "600 11.5px" : "500 11px"} -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif`;
    e.textAlign = "center";
    e.textBaseline = "alphabetic";
    const h = d.label.length > 16 ? `${d.label.slice(0, 15)}…` : d.label;
    const b = d.y + y + 13.5;
    const f = d.y + g + 13.5;
    const c = e.measureText(h).width;
    const v = d.type === "group" ? 12 : 11;
    if (!t(d.x, b, c, v, a || d.type === "group")) {
      e.restore();
      continue;
    }
    e.lineWidth = 3.1;
    e.lineJoin = "round";
    e.strokeStyle = i ? "rgba(4, 7, 20, 0.92)" : "rgba(255, 255, 255, 0.94)";
    e.strokeText(h, d.x, f);
    e.fillStyle = l ? i ? "rgba(148, 163, 184, 0.42)" : "rgba(100, 116, 139, 0.45)" : i ? a ? "#ffffff" : d.type === "group" ? "#fef3c7" : "#f1f5f9" : a ? "#020617" : d.type === "group" ? "#92400e" : "#0f172a";
    e.fillText(h, d.x, f);
    e.restore();
  }
  m.sort((r, d) => Number(d.isFocusEdge) - Number(r.isFocusEdge));
  for (const r of m) {
    e.save();
    e.font = '10.5px -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif';
    e.textAlign = "center";
    e.textBaseline = "alphabetic";
    const d = r.my - 4;
    const a = e.measureText(r.label).width;
    if (!t(r.mx, d, a, 11, false)) {
      e.restore();
      continue;
    }
    e.lineWidth = 2.8;
    e.lineJoin = "round";
    e.strokeStyle = i ? "rgba(4, 7, 20, 0.92)" : "rgba(255, 255, 255, 0.94)";
    e.strokeText(r.label, r.mx, d);
    e.fillStyle = i ? r.kind === "shared_topic" ? "#e9d5ff" : "#fbcfe8" : r.kind === "shared_topic" ? "#6d28d9" : "#be185d";
    e.fillText(r.label, r.mx, d);
    e.restore();
  }
}
