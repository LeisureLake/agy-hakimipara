function resolveChatTargetMetaInfo(t) {
  const o = t && typeof t === "object" ? t : msSessionTargets.find((d) => d.key === t) || null;
  const i = String(o?.key || t || "").trim();
  const e = /^(qq|wechat):(group|private):(\d+)$/i.exec(i);
  const r = o?.platform || (e ? e[1].toLowerCase() : "qq");
  const a = o?.kind || (e ? e[2].toLowerCase() : /group/i.test(i) ? "group" : "private");
  const s = o?.rawId || (e ? e[3] : i.replace(/^(?:qq|wechat):(?:group|private):/i, ""));
  let n = String(o?.displayName || "").trim();
  if (!n && typeof getLiveSessionDisplayName === "function") {
    n = String(getLiveSessionDisplayName(i) || "").trim();
  }
  if (!n && a === "group" && typeof obLoadedGroupsMeta !== "undefined" && obLoadedGroupsMeta instanceof Map) {
    const d = obLoadedGroupsMeta.get(`${r}:${s}`) || obLoadedGroupsMeta.get(s);
    if (d?.group_name)
      n = String(d.group_name).trim();
  }
  if (!n && a === "private" && typeof obLoadedFriendsMeta !== "undefined" && obLoadedFriendsMeta instanceof Map) {
    const d = obLoadedFriendsMeta.get(`${r}:${s}`) || obLoadedFriendsMeta.get(s);
    if (d)
      n = String(d.remark || d.nickname || "").trim();
  }
  return {
    key: i,
    platform: r,
    kind: a,
    rawId: s,
    owner: Boolean(o?.owner),
    displayName: n || (a === "group" ? `群 ${s}` : `好友 ${s}`),
    hasName: Boolean(n)
  };
}
function renderModelScopeSidebar() {
  const t = modelNode("msScopeTargetList");
  const o = modelNode("msScopeCount");
  if (!t)
    return;
  const i = /* @__PURE__ */ new Map();
  for (const s of msSessionTargets) {
    if (s && s.key)
      i.set(s.key, s);
  }
  for (const s of Object.keys(msSessionModelOverrides || {})) {
    if (!i.has(s) && /^(?:(?:qq|wechat):)?(?:group|private):\d+$/i.test(s)) {
      i.set(s, { key: s });
    }
  }
  const e = [...i.values()];
  if (o)
    o.textContent = `${e.length} 个聊天`;
  const r = getModelDisplayParts(msGlobalModelState.model, msGlobalModelState.effort);
  const a = [];
  a.push(`<button type="button" class="ms-scope-item${!msSelectedScopeKey ? " is-active" : ""}" data-ms-scope-key="" role="option" aria-selected="${!msSelectedScopeKey ? "true" : "false"}"><div class="ms-scope-item-top"><span class="ms-scope-name"><svg class="lg-sf-ico" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M3.6 9h16.8M3.6 15h16.8"/><path d="M12 3a13.5 13.5 0 0 1 0 18M12 3a13.5 13.5 0 0 0 0 18"/></svg>全局默认</span></div><div class="ms-scope-sub"><span class="ms-scope-meta">默认基线</span><span class="ms-scope-model" title="${esc(r.summary)}">${esc(r.shortSummary)}</span></div></button>`);
  if (!e.length) {
    a.push(`<div class="meta ms-scope-empty">暂无白名单群聊或私聊</div>`);
  } else {
    for (const s of e) {
      const n = resolveChatTargetMetaInfo(s);
      const d = getEffectiveModelForKey(n.key, s.override);
      const m = msSelectedScopeKey === n.key;
      const f = n.kind === "group" ? "群聊" : n.owner ? "主人" : "私聊";
      const p = n.platform === "wechat" ? "微信" : "";
      const l = p ? `${p}${f}` : f;
      const c = `${l} · ${n.rawId}`;
      const u = d.isCustom ? '<span class="ms-scope-badge is-custom">独立</span>' : '<span class="ms-scope-badge is-follow">跟随</span>';
      a.push(`<button type="button" class="ms-scope-item${m ? " is-active" : ""}" data-ms-scope-key="${esc(n.key)}" role="option" aria-selected="${m ? "true" : "false"}"><div class="ms-scope-item-top"><span class="ms-scope-name" title="${esc(n.displayName)} (${esc(c)})">${esc(n.displayName)}</span>${u}</div><div class="ms-scope-sub"><span class="ms-scope-meta" title="${esc(c)}">${esc(l)}</span>${d.isCustom ? `<span class="ms-scope-model" title="${esc(d.summary)}">${esc(d.shortSummary)}</span>` : ""}<span hidden aria-hidden="true"></span></div></button>`);
    }
  }
  t.innerHTML = a.join("");
  t.querySelectorAll("[data-ms-scope-key]").forEach((s) => {
    s.addEventListener("click", () => {
      const n = String(s.dataset.msScopeKey || "");
      selectModelStudioScope(n, { animate: true });
    });
  });
}
function selectModelStudioScope(t, { animate: o = true } = {}) {
  const i = String(t || "").trim();
  msSelectedScopeKey = i;
  const e = modelNode("msScopeActiveBadge");
  const r = modelNode("msScopeResetGlobal");
  const a = modelNode("dshModelText");
  const s = modelNode("msActiveEffortChip");
  let n = msGlobalModelState.model || "";
  let d = msGlobalModelState.effort || "medium";
  if (i) {
    const l = resolveChatTargetMetaInfo(i);
    const c = getEffectiveModelForKey(i);
    n = c.model || n;
    d = c.effort || d;
    if (e) {
      const u = l.kind === "group" ? `群 ${l.rawId}` : `QQ ${l.rawId}`;
      e.textContent = l.hasName ? l.displayName : u;
      e.title = `${u} · ${c.isCustom ? "已独立指定模型" : "当前跟随全局默认，修改后自动独立保存"}`;
      e.className = `ms-scope-current-name${c.isCustom ? " is-custom" : ""}`;
      e.hidden = false;
    }
    if (r)
      r.hidden = !c.isCustom;
  } else {
    if (e) {
      e.textContent = "全局默认";
      e.title = "未单独指定模型的会话都将使用此配置";
      e.className = "ms-scope-current-name";
      e.hidden = false;
    }
    if (r)
      r.hidden = true;
  }
  const m = getModelDisplayParts(n, d);
  if (a)
    a.textContent = m.cleanName || n || "-";
  if (s) {
    s.textContent = isExternalEngineActive() ? getEffectiveEngineMode() === "gemini-api" ? "直连：Gemini API" : "直连：OpenAI API" : `思考：${m.effortTitle}`;
  }
  const f = splitModelAndEffort(n, n);
  const p = Boolean(f.baseId && msFamilies.some((l) => l.baseId === f.baseId));
  if (p)
    msSelectedBaseId = f.baseId;
  else if (!msSelectedBaseId && msFamilies[0]?.baseId)
    msSelectedBaseId = msFamilies[0].baseId;
  msSelectedEffort = m.effort || "medium";
  document.querySelectorAll("#msScopeTargetList [data-ms-scope-key]").forEach((l) => {
    const c = String(l.dataset.msScopeKey || "") === msSelectedScopeKey;
    l.classList.toggle("is-active", c);
    l.setAttribute("aria-selected", c ? "true" : "false");
  });
  renderModelStudioUI({ reason: o ? "select-model" : "init" });
}
function refreshModelScopeNamesOnly() {
  renderModelScopeSidebar();
  if (!msSelectedScopeKey)
    return;
  const t = modelNode("msScopeActiveBadge");
  if (!t)
    return;
  const o = resolveChatTargetMetaInfo(msSelectedScopeKey);
  const i = getEffectiveModelForKey(msSelectedScopeKey);
  const e = o.kind === "group" ? `群 ${o.rawId}` : `QQ ${o.rawId}`;
  t.textContent = o.hasName ? o.displayName : e;
  t.title = `${e} · ${i.isCustom ? "已独立指定模型" : "当前跟随全局默认，修改后自动独立保存"}`;
}
function syncAllModelViews({ refreshWake: t = true } = {}) {
  renderModelScopeSidebar();
  selectModelStudioScope(msSelectedScopeKey, { animate: false });
  if (t && typeof renderV2WakeMonitor === "function") {
    void renderV2WakeMonitor();
  }
}
async function saveSessionModelOverride(t, { model: o = "", effort: i = "", inherit: e = false } = {}) {
  const r = e ? { key: t, inherit: true } : { key: t, model: o, reasoningEffort: i };
  const a = await api("/api/engine/session-model", "POST", r);
  if (!a || !a.ok) {
    throw new Error(a?.error || "保存单聊模型失败");
  }
  if (a.sessionModelOverrides && typeof a.sessionModelOverrides === "object") {
    msSessionModelOverrides = a.sessionModelOverrides;
  } else {
    if (e)
      delete msSessionModelOverrides[t];
    else
      msSessionModelOverrides[t] = { model: a.model || o, effort: a.reasoningEffort || i };
  }
  const s = msSessionTargets.find((n) => n.key === (a.key || t));
  if (s) {
    s.override = e ? null : { model: a.model || o, effort: a.reasoningEffort || i };
    s.effectiveModel = a.model || msGlobalModelState.model;
    s.effectiveEffort = a.reasoningEffort || msGlobalModelState.effort;
  }
  syncAllModelViews({ refreshWake: true });
  return a;
}
modelNode("msScopeResetGlobal")?.addEventListener("click", async function() {
  if (!msSelectedScopeKey)
    return;
  const t = modelNode("dshEffortMsg");
  this.disabled = true;
  if (t) {
    t.textContent = "正在恢复跟随全局…";
    t.className = "meta";
  }
  try {
    const o = resolveChatTargetMetaInfo(msSelectedScopeKey);
    await saveSessionModelOverride(msSelectedScopeKey, { inherit: true });
    if (t) {
      t.textContent = `✅ 「${o.displayName}」已恢复跟随全局默认模型`;
      t.className = "meta ok";
    }
    if (typeof showConsoleToast === "function") {
      showConsoleToast(`已将 ${o.displayName} 恢复跟随全局默认`);
    }
    pulseElementClass(modelNode("dshModelText"), "is-ms-chip-pulse", 600);
    pulseElementClass(modelNode("msActiveEffortChip"), "is-ms-chip-pulse", 600);
  } catch (o) {
    if (t) {
      t.textContent = "❌ " + (o?.message || o);
      t.className = "meta err";
    }
  } finally {
    this.disabled = false;
  }
});
function populateDshModelSelect(t, o, { stagger: i = false } = {}) {
  window.__msCatalogLoaded = true;
  msFamilies = buildModelFamilies(t, o);
  const e = new Set(msFamilies.map((s) => s.baseId));
  window.smhAgyCatalog = msActiveProvider === "codex-cli" || isExternalEngineActive() || !Array.isArray(t) ? [] : t.filter((s) => s?.id && e.has(splitModelAndEffort(s.id, s.name).baseId));
  window.updateSmallModelCatalog?.();
  window.updateRemoteTaskModelCatalog?.();
  const r = splitModelAndEffort(o, o);
  const a = Boolean(r.baseId && msFamilies.some((s) => s.baseId === r.baseId));
  msSelectedBaseId = a ? r.baseId : msFamilies[0]?.baseId || "";
  if (r.suffixEffort) {
    msSelectedEffort = r.suffixEffort;
  }
  renderModelScopeSidebar();
  selectModelStudioScope(msSelectedScopeKey, { animate: false });
  if ((i || !window.__msInitialStaggered) && currentConsolePage === "overview" && typeof window.staggerRevealCards === "function") {
    window.__msInitialStaggered = true;
    window.staggerRevealCards(document.querySelectorAll("#msModelGrid .ms-model-card, #msEffortTrack"), { baseDelay: 20, stepMs: 36, maxDelay: 400 });
  }
}
function formatProviderDisplayLabel(t, o) {
  const i = getQuotaFallbackMeta();
  if (i.active) {
    const n = i.reason === "threshold" ? "阈值接管" : "429 兜底";
    return i.model ? `${n} · ${i.model}` : `${n} · ${i.providerLabel}`;
  }
  const r = String(t || "").trim().toLowerCase();
  const labels = { "gemini-api": "Gemini API", "openai-compat": "OpenAI API", "codex-cli": "Codex CLI" };
  const s = getEffectiveEngineMode() || String(o || "").trim().toLowerCase();
  if (Object.hasOwn(labels, r)) return labels[r];
  if (Object.hasOwn(labels, s)) return labels[s];
  if (s === "agy-cli") return "AGY CLI";
  if (!s || s === "client-ls" || s === "auto" || r === "antigravity") return "客户端引擎";
  return String(t || o || "-").trim();
}
let modelRefreshId = 0;
async function refreshDshModel(t = false, o = {}) {
  const id = ++modelRefreshId;
  const i = modelNode("dshEffortMsg");
  try {
    const e = await api(t ? "/api/engine/model?refresh=1" : "/api/engine/model");
    if (id !== modelRefreshId) return null;
    if (e.backend)
      currentBackend = String(e.backend);
    msActiveProvider = String(e.provider || "").trim();
    if (e.codex && modelNode("obAgyBackendMode")?.value === "codex-cli") renderAgyEngineBadge(e);
    const r = currentBackend === "agy-cli";
    applyBackendBranding(lastKnownStatus ? { ...lastKnownStatus, backend: currentBackend } : { backend: currentBackend, agy: { backend: msActiveProvider } });
    const a = e.model || "";
    const s = e.provider || (r ? "antigravity" : "-");
    const n = splitModelAndEffort(a, a);
    const d = n.suffixEffort || String(e.reasoningEffort || "medium");
    const m = modelNode("dshProviderText");
    if (m) {
      m.textContent = formatProviderDisplayLabel(s, currentBackend);
      m.title = `引擎提供方：${s}`;
    }
    const f = Array.isArray(e.models) ? e.models : [];
    msAdvertisedEfforts = Array.isArray(e.options) && e.options.length ? e.options : ["low", "medium", "high", "xhigh"];
    const p = d === "none" && s !== "codex-cli" ? "medium" : d;
    msGlobalModelState = {
      model: String(a),
      effort: p,
      provider: s
    };
    msSessionModelOverrides = e.sessionModelOverrides && typeof e.sessionModelOverrides === "object" ? e.sessionModelOverrides : {};
    msSessionTargets = Array.isArray(e.sessionTargets) ? e.sessionTargets : [];
    if (msSelectedScopeKey && !msSessionTargets.some((c) => c.key === msSelectedScopeKey) && !findSessionModelOverrideClient(msSelectedScopeKey)) {
      msSelectedScopeKey = "";
    }
    msSelectedEffort = p;
    populateDshModelSelect(f, e.model);
    updateLiveModelChip(a, p);
    const l = modelNode("dshEffortSideEffect");
    if (l)
      l.textContent = "";
    if (!o.keepMsg && i) {
      i.textContent = t ? `已刷新模型库（${msFamilies.length} 款基座模型）` : "";
      i.className = t ? "meta ok" : "meta";
    }
    if (r && currentConsolePage === "live" && !document.hidden && typeof ensureLiveStream === "function")
      ensureLiveStream();
    return e;
  } catch (e) {
    if (id !== modelRefreshId) return null;
    if (i) {
      i.textContent = "读取失败：" + (e?.message ?? e);
      i.className = "meta err";
    }
    return null;
  }
}
