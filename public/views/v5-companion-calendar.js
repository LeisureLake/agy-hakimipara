let agySchActiveDay = "today";
let agySchLastStatus = null;
let agySchCfgLoaded = false;
function renderAgyDayTypesEditor(e = []) {
  const a = companionNode("agySchDayTypesList");
  if (!a)
    return;
  const s = Array.isArray(e) ? e : [];
  if (!s.length) {
    a.innerHTML = '<span class="meta">加载日程模板中…</span>';
    return;
  }
  const i = typeof esc === "function" ? esc : (n) => String(n ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  a.innerHTML = s.map((n) => {
    const c = n.appliesTo === "weekday" || n.appliesTo === "weekend" ? n.appliesTo : "all";
    const d = Number.isFinite(Number(n.weight)) ? Number(n.weight) : 1;
    return `<div data-agy-dt-id="${i(n.id)}" class="row" style="gap:6px;flex-wrap:wrap;align-items:center;padding:6px 8px;border:1px solid var(--border-subtle);border-radius:8px;background:var(--surface)">
      <label class="chk" style="min-width:52px"><input type="checkbox" data-agy-dt-field="enabled"${n.enabled !== false ? " checked" : ""}><span>启用</span></label>
      <input type="text" data-agy-dt-field="name" value="${i(n.name || n.id)}" placeholder="模板名称" style="width:116px" aria-label="日程模板名称">
      <select data-agy-dt-field="appliesTo" style="width:86px" aria-label="适用日期"><option value="all"${c === "all" ? " selected" : ""}>全周</option><option value="weekday"${c === "weekday" ? " selected" : ""}>工作日</option><option value="weekend"${c === "weekend" ? " selected" : ""}>周末</option></select>
      <label class="meta" style="display:inline-flex;align-items:center;gap:4px">权重<input type="number" min="0" max="20" step="1" data-agy-dt-field="weight" value="${d}" style="width:52px"></label>
      <input type="text" data-agy-dt-field="outline" value="${i(n.outline || "")}" placeholder="全天大纲（贴合角色卡生活节奏与身份）" style="flex:1;min-width:220px" aria-label="日程大纲">
    </div>`;
  }).join("");
}
function collectAgyDayTypesFromEditor() {
  const e = companionNode("agySchDayTypesList");
  if (!e)
    return [];
  return Array.from(e.querySelectorAll("[data-agy-dt-id]")).map((a) => ({
    id: (a.getAttribute("data-agy-dt-id") || "").trim(),
    enabled: a.querySelector('[data-agy-dt-field="enabled"]')?.checked !== false,
    name: (a.querySelector('[data-agy-dt-field="name"]')?.value || "").trim(),
    appliesTo: a.querySelector('[data-agy-dt-field="appliesTo"]')?.value || "all",
    weight: Math.max(0, Math.min(20, Number(a.querySelector('[data-agy-dt-field="weight"]')?.value ?? 1) || 0)),
    outline: (a.querySelector('[data-agy-dt-field="outline"]')?.value || "").trim()
  })).filter((a) => a.id);
}
function renderAgySchedule(e, { fillForm: a = false } = {}) {
  if (e)
    agySchLastStatus = e;
  const s = agySchLastStatus;
  if (!s)
    return;
  const i = s.config || {};
  if (a || !agySchCfgLoaded) {
    agySchCfgLoaded = true;
    const t = companionNode("agySchEnabled");
    if (t)
      t.checked = i.enabled !== false;
    const r = companionNode("agySchLinkStudio");
    if (r)
      r.checked = i.linkImageStudio !== false;
    const u = companionNode("agySchGenHour");
    if (u)
      u.value = String(i.generateHour ?? 22);
    const g = companionNode("agySchFixedBg");
    if (g && document.activeElement !== g)
      g.value = i.fixedBackground || "";
    renderAgyDayTypesEditor(Array.isArray(i.dayTypes) ? i.dayTypes : []);
  }
  companionNode("agySchTodayBtn")?.classList.toggle("primary", agySchActiveDay === "today");
  companionNode("agySchTomorrowBtn")?.classList.toggle("primary", agySchActiveDay === "tomorrow");
  const n = agySchActiveDay === "tomorrow" ? s.tomorrow : s.today;
  const c = companionNode("agySchDayTypeBadge");
  if (c) {
    if (n) {
      c.textContent = `${n.date} ${n.weekday || ""} · ${n.dayTypeName || "日常"} (${n.source === "llm" ? "AI生成" : "本地生成"})`;
    } else {
      c.textContent = agySchActiveDay === "tomorrow" ? "明日日程尚未生成（可点击重新生成）" : "暂无日程";
    }
  }
  const d = companionNode("agySchTimeline");
  if (!d)
    return;
  const p = Array.isArray(n?.slots) ? n.slots : [];
  if (!p.length) {
    d.innerHTML = `<div class="meta" style="grid-column:1/-1;padding:8px 0">${agySchActiveDay === "tomorrow" ? "明天日程尚未自动生成（每晚定时生成，或直接点上方「✨ 重新生成当前页日程」）。" : "暂无今天日程记录。"}</div>`;
    return;
  }
  const o = agySchActiveDay === "today" ? s.currentSlot?.start : "";
  const l = typeof esc === "function" ? esc : (t) => String(t ?? "").replace(/[&<>"']/g, (r) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[r]);
  d.innerHTML = p.map((t) => {
    const r = Boolean(o && t.start === o);
    const u = [t.outfit, t.outfitNote].filter(Boolean).join(" · ");
    return `<div style="padding:10px;border-radius:10px;border:1px solid ${r ? "var(--accent, #60a5fa)" : "var(--border-subtle)"};background:var(--surface)">
      <div class="row" style="justify-content:space-between;align-items:center;gap:6px">
        <strong style="font-size:12px">${l(t.start)} ~ ${l(t.end)}</strong>
        <div class="row" style="gap:4px">
          ${r ? '<span class="pill g" style="font-size:11px">此刻</span>' : ""}
          ${t.adjusted ? '<span class="pill b" style="font-size:11px">已微调</span>' : ""}
          ${t.mood ? `<span class="pill" style="font-size:11px">${l(t.mood)}</span>` : ""}
        </div>
      </div>
      <div style="font-size:12.5px;margin-top:6px;font-weight:500">${l(t.activity)}</div>
      ${t.scene ? `<div class="meta" style="font-size:11px;margin-top:4px">📍 场景：${l(t.scene)}</div>` : ""}
      ${u ? `<div class="meta" style="font-size:11px">👗 穿搭：${l(u)}</div>` : ""}
      ${t.props ? `<div class="meta" style="font-size:11px">🎒 手边：${l(t.props)}</div>` : ""}
      ${t.withWhom ? `<div class="meta" style="font-size:11px">👥 同伴：${l(t.withWhom)}</div>` : ""}
    </div>`;
  }).join("");
}
async function loadAgySchedule({ fillForm: e = false } = {}) {
  if (!companionNode("agySchTimeline"))
    return;
  try {
    const a = await api("/api/agy-schedule/status");
    if (a?.ok)
      renderAgySchedule(a, { fillForm: e });
  } catch {
    globalThis.noteFallback?.("persona-companion-and-pet:fallback:loadAgySchedule.api");
  }
}
companionNode("agySchTodayBtn")?.addEventListener("click", () => {
  agySchActiveDay = "today";
  renderAgySchedule(null);
});
companionNode("agySchTomorrowBtn")?.addEventListener("click", () => {
  agySchActiveDay = "tomorrow";
  renderAgySchedule(null);
});
companionNode("agySchSaveCfgBtn")?.addEventListener("click", async function() {
  const e = companionNode("agySchMsg");
  this.disabled = true;
  if (e) {
    e.textContent = "保存中…";
    e.className = "meta";
  }
  try {
    const a = collectAgyDayTypesFromEditor();
    const s = {
      enabled: companionNode("agySchEnabled")?.checked !== false,
      linkImageStudio: companionNode("agySchLinkStudio")?.checked !== false,
      generateHour: Number(companionNode("agySchGenHour")?.value ?? 22),
      fixedBackground: companionNode("agySchFixedBg")?.value?.trim() || "",
      ...a.length > 0 ? { dayTypes: a } : {}
    };
    const i = await api("/api/agy-schedule/config", "POST", { config: s });
    if (i?.ok) {
      if (e) {
        e.textContent = "✅ 已保存";
        e.className = "meta ok";
      }
      showConsoleToast("✅ AGY 每日日程配置已保存");
      await loadAgySchedule({ fillForm: true });
    } else if (e) {
      e.textContent = "❌ " + (i?.error || "保存失败");
      e.className = "meta err";
    }
  } finally {
    this.disabled = false;
  }
});
companionNode("agySchResetDayTypesBtn")?.addEventListener("click", async function() {
  this.disabled = true;
  try {
    const e = await api("/api/agy-schedule/config", "POST", { config: { dayTypes: [] } });
    if (e?.ok) {
      showConsoleToast("✅ 已恢复默认 6 套日程模板");
      await loadAgySchedule({ fillForm: true });
    }
  } finally {
    this.disabled = false;
  }
});
companionNode("agySchRegenBtn")?.addEventListener("click", async function() {
  const e = companionNode("agySchMsg");
  this.disabled = true;
  if (e) {
    e.textContent = "生成中…";
    e.className = "meta";
  }
  try {
    const a = companionNode("agySchSpecialReq")?.value?.trim() || "";
    const s = await api("/api/agy-schedule/generate", "POST", {
      day: agySchActiveDay,
      specialRequest: a
    });
    if (s?.ok) {
      if (e) {
        e.textContent = `✅ 已生成 ${s.date} 日程`;
        e.className = "meta ok";
      }
      showConsoleToast(`🗓️ 已生成 ${s.date} 日程`);
      await loadAgySchedule();
    } else if (e) {
      e.textContent = "❌ " + (s?.error || "生成失败");
      e.className = "meta err";
    }
  } finally {
    this.disabled = false;
  }
});
const gsUiState = { status: "", scope: "", cfgLoaded: false };
function renderGroupStyles(e) {
  const a = e?.config || {};
  const s = e?.stats || {};
  const i = Array.isArray(e?.items) ? e.items : [];
  const n = Array.isArray(e?.groups) ? e.groups : [];
  const c = companionNode("gsPendingBadge");
  if (c) {
    const o = Number(s.pending) || 0;
    const l = Number(s.approved) || 0;
    c.textContent = `待审 ${o} · 已启用 ${l}`;
    c.className = o > 0 ? "pill y" : "pill g";
  }
  if (!gsUiState.cfgLoaded) {
    gsUiState.cfgLoaded = true;
    const o = companionNode("gsEnabled");
    if (o)
      o.checked = a.enabled !== false;
  }
  const d = companionNode("gsGroupSelect");
  if (d && n.length) {
    const o = d.value;
    const l = ['<option value="">全部白名单群</option>'];
    for (const t of n) {
      l.push(`<option value="${esc(t.key)}">${esc(t.label || t.key)}</option>`);
    }
    d.innerHTML = l.join("");
    if (o && Array.from(d.options).some((t) => t.value === o)) {
      d.value = o;
    } else if (!gsUiState.scope && n[0]?.key) {
      d.value = n[0].key;
      gsUiState.scope = n[0].key;
    }
  }
  const p = companionNode("gsList");
  if (!p)
    return;
  if (!i.length) {
    p.innerHTML = '<span class="meta">当前筛选条件下暂无群聊画风条目；可选中一个群点击「✨ 从本群近期聊天学习画风」或手动添加。</span>';
    return;
  }
  withPreservedScroll(p, () => {
    p.innerHTML = i.map((o) => {
      const l = o.status === "approved" ? '<span class="pill g">已批准</span>' : o.status === "rejected" ? '<span class="pill r">已拒绝</span>' : '<span class="pill y">待审核</span>';
      const t = [];
      if (o.status !== "approved")
        t.push(`<button type="button" class="small primary" data-gs-act="approve" data-gs-id="${esc(o.id)}">批准</button>`);
      if (o.status !== "rejected")
        t.push(`<button type="button" class="small" data-gs-act="reject" data-gs-id="${esc(o.id)}">拒绝</button>`);
      if (o.status !== "pending")
        t.push(`<button type="button" class="small" data-gs-act="pending" data-gs-id="${esc(o.id)}">撤回待审</button>`);
      t.push(`<button type="button" class="small is-subtle-danger" data-gs-act="delete" data-gs-id="${esc(o.id)}">删除</button>`);
      return `<div class="lg-inset-box" style="padding:10px 12px;display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;align-items:center"><div style="flex:1;min-width:min(220px,100%)"><div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">${l}<code>${esc(o.scope)}</code><strong>${esc(o.situation)}</strong> → <span>${esc(o.expression)}</span></div>` + (o.sample ? `<div class="meta" style="margin-top:4px">群友原话参考：${esc(o.sample)}</div>` : "") + `</div><div style="display:flex;gap:6px;flex-wrap:wrap">${t.join("")}</div></div>`;
    }).join("");
  });
  p.querySelectorAll("[data-gs-act]").forEach((o) => {
    o.addEventListener("click", async () => {
      const l = o.dataset.gsId || "";
      const t = o.dataset.gsAct || "";
      o.disabled = true;
      try {
        const r = await api("/api/group-styles/review", "POST", { id: l, action: t });
        if (r?.ok) {
          showConsoleToast(t === "approve" ? "✅ 已批准并生效于对应群聊" : "已更新审核状态");
          await refreshGroupStyles();
        }
      } finally {
        o.disabled = false;
      }
    });
  });
}
let gsListReqSeq = 0;
async function refreshGroupStyles() {
  const e = ++gsListReqSeq;
  const a = gsUiState.scope;
  const s = gsUiState.status;
  try {
    const i = new URLSearchParams();
    if (a)
      i.set("scope", a);
    if (s)
      i.set("status", s);
    const n = await api(`/api/group-styles?${i.toString()}`);
    if (e !== gsListReqSeq || a !== gsUiState.scope || s !== gsUiState.status)
      return;
    if (n?.ok)
      renderGroupStyles(n);
  } catch {
    globalThis.noteFallback?.("persona-companion-and-pet:lookup:refreshGroupStyles.URLSearchParams");
  }
}
companionNode("gsGroupSelect")?.addEventListener("change", (e) => {
  gsUiState.scope = e.target.value || "";
  void refreshGroupStyles();
});
document.querySelectorAll("[data-gs-status]").forEach((e) => {
  e.addEventListener("click", () => {
    gsUiState.status = e.dataset.gsStatus || "";
    document.querySelectorAll("[data-gs-status]").forEach((a) => a.classList.toggle("is-active", a === e));
    void refreshGroupStyles();
  });
});
companionNode("gsRefreshBtn")?.addEventListener("click", () => void refreshGroupStyles());
companionNode("gsSaveCfgBtn")?.addEventListener("click", async function() {
  this.disabled = true;
  try {
    const e = Boolean(companionNode("gsEnabled")?.checked);
    const a = await api("/api/group-styles/config", "POST", { enabled: e });
    if (a?.ok) {
      showConsoleToast(e ? "✅ 已启用按群画风注入" : "已暂停按群画风注入");
      await refreshGroupStyles();
    }
  } finally {
    this.disabled = false;
  }
});
companionNode("gsLearnBtn")?.addEventListener("click", async function() {
  const e = companionNode("gsGroupSelect")?.value || "";
  const a = companionNode("gsLearnMsg");
  if (!e) {
    showConsoleToast("请先在下拉框选择一个具体 QQ 群");
    return;
  }
  this.disabled = true;
  if (a) {
    a.textContent = "⏳ 正在分析本群近期聊天…";
    a.className = "meta";
  }
  try {
    const s = await api("/api/group-styles/learn", "POST", { scope: e });
    if (s?.ok) {
      const i = Array.isArray(s.added) ? s.added.length : 0;
      if (a) {
        a.textContent = `✅ 从 ${s.sampledCount || 0} 条聊天提炼了 ${i} 条待审画风`;
        a.className = "meta ok";
      }
      showConsoleToast(`✨ 提炼 ${i} 条待审群画风`);
      await refreshGroupStyles();
    } else {
      if (a) {
        a.textContent = "❌ " + (s?.error || "提取失败");
        a.className = "meta err";
      }
      showConsoleToast("❌ " + (s?.error || "提取失败"));
    }
  } finally {
    this.disabled = false;
  }
});
async function submitManualGroupStyle(e) {
  const a = companionNode("gsGroupSelect")?.value || "";
  const s = companionNode("gsAddSit");
  const i = companionNode("gsAddExp");
  const n = s?.value?.trim() || "";
  const c = i?.value?.trim() || "";
  if (!a) {
    showConsoleToast("请先选择一个具体 QQ 群");
    return;
  }
  if (!n || !c) {
    showConsoleToast("请填写情境和表达风格");
    return;
  }
  const d = await api("/api/group-styles/add", "POST", { scope: a, situation: n, expression: c, autoApprove: e });
  if (d?.ok) {
    if (s)
      s.value = "";
    if (i)
      i.value = "";
    showConsoleToast(e ? "⚡ 已添加并批准启用" : "➕ 已加入待审列表");
    await refreshGroupStyles();
  } else {
    showConsoleToast("❌ " + (d?.error || "添加失败"));
  }
}
companionNode("gsAddBtn")?.addEventListener("click", () => void submitManualGroupStyle(false));
companionNode("gsAddApprovedBtn")?.addEventListener("click", () => void submitManualGroupStyle(true));
