function renderMarketCard(t, { showPublish: l = !1, rank: e = 0 } = {}) {
  const s = esc(t.id), o = e > 0 ? `<span class="market-rank-badge${e <= 3 ? ` is-top-${e}` : ""}" aria-label="第 ${e} 名">${e}</span>` : "";
  let a = "";
  t.revokedReason ? a = `<span class="pill r" title="${esc(t.revokedReason)}">已撤回</span>` : t.foreign ? a = '<span class="pill y">本地同名</span>' : t.installed && t.installedLoadFailed ? a = '<span class="pill r">加载异常</span>' : t.installed && !t.installedEnabled && (a = '<span class="pill y">已停用</span>');
  const n = [];
  t.foreign ? n.push(`<button type="button" class="small primary market-get-pill" data-mkt-open-capsule="ext:${s}">打开</button>`) : t.blocked ? n.push(`<span class="meta err">${esc(t.blocked)}</span>`) : t.installed ? t.update ? n.push(`<button type="button" class="small primary market-get-pill" data-mkt-install="${s}"${marketBusy ? " disabled" : ""}>更新</button>`) : t.installedEnabled ? (l && isPublishablePluginItem(t) && n.push(`<button type="button" class="small" data-mkt-publish="${s}">${MKT_ICO.send}提交 MOD</button>`), n.push(`<button type="button" class="small primary market-get-pill" data-mkt-open-capsule="ext:${s}">打开</button>`)) : (n.push(`<button type="button" class="small" data-mkt-toggle="${s}" data-next="1"${marketBusy ? " disabled" : ""}>启用</button>`), n.push(`<button type="button" class="small primary market-get-pill" data-mkt-open-capsule="ext:${s}">打开</button>`)) : n.push(`<button type="button" class="small primary market-get-pill" data-mkt-install="${s}"${marketBusy ? " disabled" : ""}>获取</button>`);
  const d = String(t.description || [t.moduleLabel || "管理与运维", t.author || ""].filter(Boolean).join(" · ")).replace(/\s+/g, " ").trim(), c = !!(marketHighlightPluginId && marketHighlightPluginId === t.id), u = resolveMarketPluginVisualIcon(t, "puzzle"), m = resolveMarketIconTone(t.id), i = resolveMarketMicroTag(t);
  return `<article class="market-card is-store-row${t.installed ? " is-installed" : ""}${c ? " is-highlighted" : ""}" data-mkt-card-id="${s}" data-mkt-detail-id="${s}" tabindex="0" role="group" aria-label="${esc(t.name)}">
    <div class="market-card-icon" data-mkt-icon="${esc(u.key)}" data-mkt-tone="${m}" aria-hidden="true">${renderMarketIconInner(t, u)}</div>
    <div class="market-card-info">
      <div class="market-card-title-row">
        ${o}<strong class="market-card-title">${esc(t.name)}</strong>
        ${a}
      </div>
      <div class="market-card-sub-row">
        <span class="market-card-subline">${esc(d)}</span>
      </div>
    </div>
    <div class="market-card-foot">
      <span class="market-foot-actions">${n.join("")}</span>
      <span class="market-cta-micro">${esc(i)}</span>
    </div>
  </article>`;
}
function renderLocalExtCard(t) {
  const l = esc(t.id), e = resolveMarketPluginVisualIcon({ ...t, source: "local" }, "terminal"), s = t.loadFailed ? '<span class="pill r">加载失败</span>' : t.enabled ? "" : '<span class="pill y">已停用</span>', o = t.enabled ? "" : `<button type="button" class="small" data-mkt-toggle="${l}" data-next="1"${marketBusy ? " disabled" : ""}>启用</button>`, a = isPublishablePluginItem(t) ? `<button type="button" class="small" data-mkt-publish="${l}"${marketBusy ? " disabled" : ""}>${MKT_ICO.send}提交 MOD</button>` : "";
  return `<article class="market-card is-installed${!!(marketHighlightPluginId && marketHighlightPluginId === t.id) ? " is-highlighted" : ""}" data-mkt-card-id="${l}" data-mkt-detail-id="${l}" data-mkt-detail-local="1">
    <div class="market-card-head">
      <div class="market-card-icon" data-mkt-icon="${esc(e.key)}" aria-hidden="true">${renderMarketIconInner(t, e)}</div>
      <div class="market-card-info">
        <div class="market-card-title-row">
          <strong class="market-card-title">${esc(t.name)}</strong>
          ${s}
        </div>
        <div class="market-card-sub-row">
          <span class="market-card-subline">${esc(t.moduleLabel || "管理与运维")} · 本地安装</span>
        </div>
      </div>
    </div>
    <div class="market-card-desc">${esc(t.description || t.fileName || "本地自有扩展")}</div>
    <div class="market-card-foot">
      <span class="market-foot-meta">
        <span class="market-foot-ver">v${esc(t.version || "1.0.0")}</span>
      </span>
      <span class="market-foot-actions">
        <button type="button" class="small is-subtle-danger" data-mkt-remove-local="${l}"${marketBusy ? " disabled" : ""}>卸载</button>
        ${a}
        ${o}
        <button type="button" class="small primary" data-mkt-open-capsule="ext:${l}">打开</button>
      </span>
    </div>
  </article>`;
}
function renderInstalledCompactRow(t, { isLocal: l = !1 } = {}) {
  const e = esc(t.id), s = l ? !!t.enabled : !!t.installedEnabled, o = l ? !!t.loadFailed : !!t.installedLoadFailed, a = l ? t.version || "1.0.0" : t.installed || t.version || "1.0.0", n = resolveMarketPluginVisualIcon(l ? { ...t, source: "local" } : t, l ? "terminal" : "puzzle"), d = l ? "本地" : "商店", c = o ? '<span class="pill r">加载异常</span>' : t.update ? `<span class="pill b">可升级 v${esc(t.version)}</span>` : "", u = !l && t.update ? `<button type="button" class="small primary" data-mkt-install="${e}"${marketBusy ? " disabled" : ""}>${MKT_ICO.upgrade}更新</button>` : `<button type="button" class="small primary" data-mkt-open-capsule="ext:${e}">打开</button>`, m = [];
  return l && m.push(`<button type="button" class="small is-subtle-danger" data-mkt-remove-local="${e}"${marketBusy ? " disabled" : ""}>卸载</button>`), isPublishablePluginItem(t) && m.push(`<button type="button" class="small" data-mkt-publish="${e}"${marketBusy ? " disabled" : ""}>提交 MOD</button>`), `<div class="market-installed-row" data-mkt-card-id="${e}" data-mkt-detail-id="${e}"${l ? ' data-mkt-detail-local="1"' : ""}>
    <div class="market-row-icon" data-mkt-icon="${esc(n.key)}" data-mkt-tone="${resolveMarketIconTone(t.id)}" aria-hidden="true">${renderMarketIconInner(t, n)}</div>
    <div class="market-row-main">
      <div class="market-row-title-line">
        <strong class="market-row-name">${esc(t.name || t.id)}</strong>
        <span class="meta">v${esc(a)} · ${d} · ${esc(t.moduleLabel || "管理与运维")}</span>
        ${c}
      </div>
      <div class="market-row-desc">${esc(t.description || t.fileName || "")}</div>
    </div>
    <div class="market-card-foot">
      <label class="v2-switch market-row-switch" title="${s ? "停用插件" : "启用插件"}">
        <input type="checkbox" role="switch" data-mkt-switch="${e}"${s ? " checked" : ""}${marketBusy ? " disabled" : ""} aria-label="切换 ${esc(t.name || t.id)} 启用状态">
        <span></span>
      </label>
      ${m.join("")}
      ${u}
    </div>
  </div>`;
}
function openMarketDetailDrawer(t, l = {}) {
  typeof window.__catOpenMarketDetailDrawer == "function" && window.__catOpenMarketDetailDrawer(t, l);
}
function ensureMarketBodyScaffold(t) {
  if (!t)
    return null;
  if (t.__mktScaffold && t.__mktScaffold.searchInput?.parentElement)
    return t.__mktScaffold;
  const l = document.createElement("div");
  l.className = "market-subpanel", l.setAttribute("data-market-panel", "browse");
  const e = document.createElement("div");
  e.className = "market-toolbar";
  const s = document.createElement("div");
  s.id = "mktModuleChips", s.className = "market-module-chips sess-filter-tabs", s.setAttribute("role", "tablist"), s.setAttribute("aria-label", "按模块筛选插件");
  const o = document.createElement("input");
  o.type = "search", o.id = "mktSearchInput", o.className = "market-search-input", o.value = getMarketView().query, o.setAttribute("placeholder", "搜索插件名称、胶囊名、ID 或标签…"), o.setAttribute("aria-label", "搜索插件");
  const a = document.createElement("select");
  a.id = "mktSortSelect", a.className = "market-sort-select", a.setAttribute("aria-label", "插件排序方式"), a.innerHTML = '<option value="default">排序：默认分区</option><option value="downloads">排序：按下载量排名</option><option value="updated">排序：最近更新</option><option value="name">排序：名称 A-Z</option>', a.value = getMarketView().sort || "default", a.addEventListener("change", () => {
    getMarketView().sort = a.value || "default", t.__mktScaffold && renderMarketBrowseGrid(t.__mktScaffold);
  });
  const n = document.createElement("div");
  n.id = "mktBrowseGridWrap", n.className = "market-browse-wrap";
  const d = document.createElement("div");
  d.className = "market-toolbar-controls", d.append(a, o), e.append(s, d), l.append(e, n);
  const c = document.createElement("div");
  c.id = "mktInstalledPanel", c.className = "market-subpanel", c.setAttribute("data-market-panel", "installed"), c.hidden = !0;
  const u = document.createElement("div");
  u.id = "mktSourcePanel", u.className = "market-subpanel", u.setAttribute("data-market-panel", "source"), u.hidden = !0, t.replaceChildren(l, c, u), o.addEventListener("compositionstart", () => {
    getMarketView().composing = !0;
  }), o.addEventListener("compositionend", (i) => {
    getMarketView().composing = !1;
    const k = String(i?.target?.value ?? o.value ?? "");
    k !== getMarketView().query && (getMarketView().query = k, t.__mktScaffold && renderMarketBrowseGrid(t.__mktScaffold));
  }), o.addEventListener("input", (i) => {
    i?.isComposing || getMarketView().composing || (getMarketView().query = String(i?.target?.value ?? o.value ?? ""), t.__mktScaffold && renderMarketBrowseGrid(t.__mktScaffold));
  }), bindMarketNavigation(t);
  const m = {
    panelBrowse: l,
    toolbar: e,
    chipsEl: s,
    searchInput: o,
    browseGridWrap: n,
    panelInstalled: c,
    panelSource: u
  };
  return t.__mktScaffold = m, m;
}
function bindMarketNavigation(t) {
  t.__mktDelegated || (t.__mktDelegated = !0, t.addEventListener("click", async (l) => {
    const e = l?.target;
    if (!e)
      return;
    const s = closestDatasetEl(e, t, "mktSetSort");
    if (s) {
      getMarketView().sort = s.dataset.mktSetSort || "default";
      const p = document.getElementById("mktSortSelect");
      p && (p.value = getMarketView().sort), t.__mktScaffold && renderMarketBrowseGrid(t.__mktScaffold);
      return;
    }
    const o = closestDatasetEl(e, t, "mktMod");
    if (o) {
      setMarketModuleFilter(o.dataset.mktMod || "", t.__mktScaffold);
      return;
    }
    const a = closestDatasetEl(e, t, "mktOpenCapsule");
    if (a) {
      const p = a.dataset.mktOpenCapsule;
      p && typeof setConsolePage == "function" && setConsolePage(p, { focus: !0 });
      return;
    }
    const n = closestDatasetEl(e, t, "mktPublish");
    if (n && !n.disabled) {
      openModPublishModal(n.dataset.mktPublish);
      return;
    }
    const d = closestDatasetEl(e, t, "mktOpenLocalModal");
    if (d && !d.disabled) {
      openLocalInstallModal();
      return;
    }
    const c = closestDatasetEl(e, t, "mktOpenPublishHub");
    if (c && !c.disabled) {
      openModPublishModal("");
      return;
    }
    const u = closestDatasetEl(e, t, "mktInstall");
    if (u && !u.disabled) {
      installMarketExtension(u.dataset.mktInstall);
      return;
    }
    const m = closestDatasetEl(e, t, "mktRemoveLocal");
    if (m && !m.disabled) {
      uninstallMarketExtension(m.dataset.mktRemoveLocal, { allowLocal: !0 });
      return;
    }
    const i = closestDatasetEl(e, t, "mktRemove");
    if (i && !i.disabled) {
      uninstallMarketExtension(i.dataset.mktRemove);
      return;
    }
    const k = closestDatasetEl(e, t, "mktCfg");
    if (k) {
      const p = k.dataset.mktCfg;
      typeof window.openExtensionSettingsInOps == "function" && window.openExtensionSettingsInOps(p);
      return;
    }
    return handleMarketAction(t, e);
  }), t.addEventListener("change", async (l) => {
    const e = l?.target?.closest?.("input[data-mkt-switch]");
    if (!e || e.disabled)
      return;
    const s = e.dataset.mktSwitch, o = !!e.checked;
    e.disabled = !0;
    try {
      const a = await api("/api/extensions/toggle", "POST", { id: s, enabled: o });
      a?.ok ? (await refreshAfterMarketChange(a, [s]), showConsoleToast(`扩展 ${s} 已${o ? "启用" : "停用"}`)) : (e.checked = !o, await uiAlert(a?.error || "操作失败"));
    } finally {
      e.disabled = !1;
    }
  }));
}
async function handleMarketAction(t, l) {
  const e = closestDatasetEl(l, t, "mktToggle");
  if (e && !e.disabled) {
    const a = e.dataset.mktToggle, n = e.dataset.next === "1";
    e.disabled = !0;
    try {
      const d = await api("/api/extensions/toggle", "POST", { id: a, enabled: n });
      d?.ok ? (await refreshAfterMarketChange(d, [a]), showConsoleToast(`扩展 ${a} 已${n ? "启用" : "停用"}`)) : await uiAlert(d?.error || "操作失败");
    } finally {
      e.disabled = !1;
    }
    return;
  }
  const s = l.closest?.("#mktQuickLocalInstallBtn,#mktSaveSourceBtn,#mktCreateScaffoldBtn") ?? l;
  if (s.id === "mktQuickLocalInstallBtn" && !s.disabled) {
    const a = document.getElementById("mktQuickLocalPath")?.value?.trim() || "";
    if (!a) {
      openLocalInstallModal();
      return;
    }
    await installLocalExtension({ localPath: a });
    return;
  }
  if (s.id === "mktSaveSourceBtn" && !s.disabled) {
    const a = document.getElementById("mktSourceMode")?.value || "auto", n = document.getElementById("mktRegistryUrl")?.value || "", d = document.getElementById("mktAllowRemoteImages")?.checked, c = await api("/api/extensions/market/config", "POST", {
      sourceMode: a,
      registryUrl: n,
      allowRemoteImages: d
    });
    if (!c?.ok) {
      await uiAlert(c?.error || "保存失败");
      return;
    }
    t.__mktScaffold?.panelSource && (t.__mktScaffold.panelSource.__mktSourceSig = ""), await refreshAfterMarketChange(c, [], { force: !0 }), showConsoleToast("已切换插件市场索引源");
    return;
  }
  if (s.id === "mktCreateScaffoldBtn" && !s.disabled) {
    const a = document.getElementById("mktNewId")?.value?.trim() || "", n = document.getElementById("mktNewName")?.value?.trim() || "", d = document.getElementById("mktNewModule")?.value || "ops", c = document.getElementById("mktNewDesc")?.value?.trim() || "", u = document.getElementById("mktScaffoldMsg"), m = await api("/api/extensions/scaffold", "POST", { id: a, name: n, module: d, description: c });
    if (!m?.ok) {
      u && (u.textContent = m?.error || "生成失败", u.className = "meta err");
      return;
    }
    marketHighlightPluginId = m.id, await refreshAfterMarketChange(m, [m.id]), showConsoleToast(`已创建并加载扩展 ${m.id}`), setMarketTab("installed", { animate: !0 });
    return;
  }
  const o = closestDatasetEl(l, t, "mktCarouselDir");
  if (o?.dataset?.mktCarouselDir) {
    const n = o.closest?.(".market-editorial-wrap")?.querySelector?.(".market-editorial-track");
    if (n) {
      const d = Number(o.dataset.mktCarouselDir) || 1, c = n.querySelector(".market-editorial-card")?.offsetWidth || 420;
      n.scrollBy({ left: d * (c + 18) * 2, behavior: "smooth" });
    }
    return;
  }
  if (!l.closest?.("button, input, label, select, a")) {
    const a = closestDatasetEl(l, t, "mktDetailId");
    a?.dataset?.mktDetailId && openMarketDetailDrawer(a.dataset.mktDetailId, {
      isLocal: a.dataset.mktDetailLocal === "1"
    });
  }
}
function getMarketModulesMeta() {
  return Array.isArray(marketState?.modulesMeta) && marketState.modulesMeta.length ? marketState.modulesMeta : MARKET_FALLBACK_MODULES;
}
function setMarketModuleFilter(t, l) {
  const e = String(t || "").trim();
  if (!(getMarketView().module !== e))
    return;
  getMarketView().module = e;
  const o = l || document.getElementById("marketBody")?.__mktScaffold;
  o && (renderMarketBrowseChips(o, { animate: !0 }), renderMarketBrowseGrid(o), typeof window.animateSubPanel == "function" && o.browseGridWrap && window.animateSubPanel(o.browseGridWrap));
}
function ensureMarketModuleChipsMounted(t) {
  return !t || t.__lgSeg || typeof window.mountLiquidSegmented != "function" || window.mountLiquidSegmented(t, {
    itemSelector: ".mkt-mod-tab",
    activeClass: "is-active",
    onPick: (l) => {
      const e = l?.dataset?.mktMod ?? l?.getAttribute?.("data-mkt-mod") ?? "";
      setMarketModuleFilter(e);
    }
  }), t;
}
function isMarketZeroTokenItem(t) {
  const l = `${t?.name || ""} ${t?.description || ""} ${(t?.tags || []).join(" ")}`.toLowerCase();
  return /0-token|零\s*token|零消耗|纯本地/.test(l);
}
function renderMarketBrowseChips(t, { animate: l = !1 } = {}) {
  const e = t?.chipsEl;
  if (!e)
    return;
  const s = Array.isArray(marketState?.list) ? marketState.list : [], o = s.filter(isMarketZeroTokenItem).length, a = getMarketModulesMeta(), n = [
    { id: "", label: `全部 (${s.length})` },
    ...o > 0 ? [{ id: "__zero_token__", label: `0-Token (${o})` }] : [],
    ...a.map((i) => ({
      id: String(i.id || ""),
      label: `${i.label} (${marketState?.byModuleCounts?.[i.id]?.total || 0})`
    }))
  ], d = Array.from(e.querySelectorAll(".mkt-mod-tab"));
  if (!(d.length === n.length && d.every((i, k) => (i.dataset?.mktMod ?? "") === n[k].id))) {
    for (const i of d)
      try {
        i.remove();
      } catch {
        globalThis.noteFallback?.("market:cleanup:renderMarketBrowseChips.remove");
      }
    for (const i of n) {
      const k = document.createElement("button");
      k.type = "button", k.className = "sess-filter-tab mkt-mod-tab", k.dataset.mktMod = i.id, k.setAttribute("data-mkt-mod", i.id), k.setAttribute("role", "tab"), e.appendChild(k);
    }
  }
  Array.from(e.querySelectorAll(".mkt-mod-tab")).forEach((i, k) => {
    const p = n[k];
    if (!p)
      return;
    i.textContent !== p.label && (i.textContent = p.label);
    const r = getMarketView().module === p.id;
    i.classList.toggle("is-active", r), i.classList.toggle("active", r), i.setAttribute("aria-selected", String(r)), i.setAttribute("tabindex", r ? "0" : "-1");
  });
  const m = !!e.__lgSeg;
  ensureMarketModuleChipsMounted(e), e.__lgSeg?.sync?.({ immediate: !m || !l });
}
function renderMarketBrowseGrid(t) {
  if (!t?.browseGridWrap)
    return;
  if (!marketState) {
    const a = marketLoadError ? renderMarketEmptyState({ icon: "shield", title: "读取插件商店失败", hint: marketLoadError, compact: !0 }) : renderMarketSkeletonGrid(6);
    patchMarketHtml(t.browseGridWrap, a);
    return;
  }
  const l = Array.isArray(marketState.list) ? marketState.list : [], e = getMarketView().query.trim().toLowerCase();
  syncMarketSectionHeading();
  const s = l.filter((a) => {
    if (getMarketView().module === "__zero_token__") {
      if (!isMarketZeroTokenItem(a))
        return !1;
    } else if (getMarketView().module && a.module !== getMarketView().module)
      return !1;
    return e ? `${a.id} ${a.name} ${a.description} ${(a.tags || []).join(" ")} ${a.moduleLabel} ${a.capsuleLabel || ""}`.toLowerCase().includes(e) : !0;
  });
  let o = "";
  if (!s.length)
    o = renderMarketEmptyState({
      icon: "sparkle",
      title: "没有匹配的插件",
      hint: "尝试切换模块筛选或清空搜索关键词",
      compact: !0
    });
  else if (!getMarketView().module && !e && (!getMarketView().sort || getMarketView().sort === "default")) {
    const a = [], n = ["hakimi-autostart-launcher", "anti-prompt-injector", "hakimi-qq-call", "media-parser"], d = s.filter((r) => r.featured === !0 && !r.blocked), c = d.length >= 3 ? d : s.filter((r) => !r.blocked).length ? s.filter((r) => !r.blocked) : s;
    if (c.length) {
      const r = [], f = /* @__PURE__ */ new Set();
      for (const b of n) {
        const g = s.find((v) => v.id === b && !v.blocked);
        g && !f.has(g.id) && (f.add(g.id), r.push(g));
      }
      const h = Math.floor(Date.now() / 36e5) % c.length;
      for (let b = 0; b < c.length && r.length < 4; b++) {
        const g = c[(h + b) % c.length];
        f.has(g.id) || (f.add(g.id), r.push(g));
      }
      const w = ["编辑精选", "安全必装", "重磅推荐", "0-Token 热门"];
      a.push(`<div class="market-editorial-wrap"><button type="button" class="market-edge-arrow is-prev" data-mkt-carousel-dir="-1" aria-label="向左滑动精选海报"><svg class="lg-sf-ico" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m15 18-6-6 6-6"/></svg></button><div class="market-editorial-track" role="region" aria-label="精选推荐海报">${r.map((b, g) => renderMarketEditorialCard(b, w[g] || "精选扩展")).join("")}</div><button type="button" class="market-edge-arrow is-next" data-mkt-carousel-dir="1" aria-label="向右滑动精选海报"><svg class="lg-sf-ico" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg></button></div>`);
    }
    const u = sortMarketItems(s, "downloads").slice(0, 9);
    u.length && a.push(`<div class="market-section"><div class="market-section-head"><h3>热门下载排行</h3><button type="button" class="text-button" data-mkt-set-sort="downloads">查看全部 →</button></div><div class="market-chart-grid is-top9">${u.map((r, f) => renderMarketChartRow(r, f + 1)).join("")}</div></div>`);
    const m = s.filter((r) => !!(r.installed && r.update));
    m.length && a.push(`<div class="market-section">
        <div class="market-section-head"><h3>有可用更新</h3><span class="meta">${m.length} 个</span></div>
        <div class="market-grid">${m.map((r) => renderMarketCard(r)).join("")}</div>
      </div>`);
    const i = getMarketModulesMeta(), k = new Set(m.map((r) => r.id));
    for (const r of i) {
      const f = s.filter((h) => !k.has(h.id) && h.module === r.id);
      f.length && (f.forEach((h) => k.add(h.id)), a.push(`<div class="market-section">
        <div class="market-section-head"><h3>${esc(r.label)}</h3><span class="meta">${f.length} 个</span></div>
        <div class="market-grid">${f.map((h) => renderMarketCard(h)).join("")}</div>
      </div>`));
    }
    const p = s.filter((r) => !k.has(r.id));
    p.length && a.push(`<div class="market-section">
        <div class="market-section-head"><h3>更多扩展</h3><span class="meta">${p.length} 个</span></div>
        <div class="market-grid">${p.map((r) => renderMarketCard(r)).join("")}</div>
      </div>`), o = a.join("");
  } else {
    const a = sortMarketItems(s, getMarketView().sort || "default");
    o = getMarketView().sort === "downloads" ? `<div class="market-section"><div class="market-section-head"><h3>完整下载排行榜</h3><span class="meta">共 ${a.length} 个插件</span></div><div class="market-chart-grid">${a.map((n, d) => renderMarketChartRow(n, d + 1)).join("")}</div></div>` : `<div class="market-grid">${a.map((n) => renderMarketCard(n)).join("")}</div>`;
  }
  patchMarketHtml(t.browseGridWrap, o), window.__catLoadMarketImages?.(t.browseGridWrap);
}
