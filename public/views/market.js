var marketViewState;
function getMarketView() {
  return marketViewState ??= {
    request: null,
    query: "",
    sort: "default",
    composing: false,
    module: "",
    saves: Promise.resolve()
  };
}
var marketState;
var marketTab;
var marketLoadError;
var marketBusy;
var marketHighlightPluginId;
var MARKET_TAB_ORDER;
var HIDDEN_PLUGINS_STORAGE_KEY;
var extGuideCache;
var extPanelHtmlCache;
var __extPanelEntries;
var __extPanelMsgBound;
var __lastExtensionsPayload;
var MARKET_FALLBACK_MODULES;
var MKT_ICO;
var modPublishState;
function ensureMarketVarsInit() {
  if (marketState === void 0)
    marketState = null;
  if (!marketTab)
    marketTab = "browse";
  if (marketLoadError === void 0)
    marketLoadError = "";
  if (marketBusy === void 0)
    marketBusy = false;
  if (marketHighlightPluginId === void 0)
    marketHighlightPluginId = "";
  if (!Array.isArray(MARKET_TAB_ORDER))
    MARKET_TAB_ORDER = ["browse", "installed", "source"];
  if (!HIDDEN_PLUGINS_STORAGE_KEY)
    HIDDEN_PLUGINS_STORAGE_KEY = "agy-hakimipara-hidden-plugins";
  if (!(extGuideCache instanceof Map))
    extGuideCache = /* @__PURE__ */ new Map();
  if (!(extPanelHtmlCache instanceof Map))
    extPanelHtmlCache = /* @__PURE__ */ new Map();
  if (!Array.isArray(__extPanelEntries))
    __extPanelEntries = [];
  if (__extPanelMsgBound === void 0)
    __extPanelMsgBound = false;
  if (__lastExtensionsPayload === void 0)
    __lastExtensionsPayload = null;
  if (!modPublishState || typeof modPublishState !== "object") {
    modPublishState = { currentId: "", lastInspected: null, busy: false };
  }
  if (!(window.__installedExtensionsMap instanceof Map))
    window.__installedExtensionsMap = /* @__PURE__ */ new Map();
  if (!window.__extSchedulerState)
    window.__extSchedulerState = { enabled: false, allowedExtensions: [], maxAllowed: 8 };
  if (!window.__extCapsuleAliases || typeof window.__extCapsuleAliases !== "object") {
    window.__extCapsuleAliases = /* @__PURE__ */ Object.create(null);
  }
  if (!Array.isArray(MARKET_FALLBACK_MODULES)) {
    MARKET_FALLBACK_MODULES = [
      {
        id: "daily",
        label: "日常工作台",
        description: "运行总览、实时围观、猫猫形象、长期记忆及日常效率类插件胶囊"
      },
      { id: "behavior", label: "聊天行为", description: "发言模式、黑话词库、接梗互动与聊天节奏类插件胶囊" },
      {
        id: "channels",
        label: "接入与频道",
        description: "机器人接入、群聊白名单、多平台频道与外部订阅桥接类插件胶囊"
      },
      {
        id: "ops",
        label: "管理与运维",
        description: "令牌与花费、访问与安全、巡检备份、诊断工具及未归类插件胶囊"
      }
    ];
  }
  if (!MKT_ICO) {
    MKT_ICO = Object.freeze({
      download: '<svg class="lg-sf-ico" viewBox="0 0 24 24" aria-hidden="true" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12"/><path d="m7 11 5 5 5-5"/><path d="M5 20h14"/></svg>',
      upload: '<svg class="lg-sf-ico" viewBox="0 0 24 24" aria-hidden="true" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M12 16V4"/><path d="m7 9 5-5 5 5"/><path d="M4 16v2.5A1.5 1.5 0 0 0 5.5 20h13a1.5 1.5 0 0 0 1.5-1.5V16"/></svg>',
      send: '<svg class="lg-sf-ico" viewBox="0 0 24 24" aria-hidden="true" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/></svg>',
      package: '<svg class="lg-sf-ico" viewBox="0 0 24 24" aria-hidden="true" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="m12 3 8 4.5v9L12 21l-8-4.5v-9L12 3Z"/><path d="M12 12v9"/><path d="m4 7.5 8 4.5 8-4.5"/></svg>',
      upgrade: '<svg class="lg-sf-ico" viewBox="0 0 24 24" aria-hidden="true" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="m8.5 11.5 3.5-3.5 3.5 3.5M12 8v8"/></svg>',
      refresh: '<svg class="lg-sf-ico" viewBox="0 0 24 24" aria-hidden="true" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>',
      sliders: '<svg class="lg-sf-ico" viewBox="0 0 24 24" aria-hidden="true" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6h16M4 12h16M4 18h16"/><circle cx="9" cy="6" r="2"/><circle cx="15" cy="12" r="2"/><circle cx="10" cy="18" r="2"/></svg>',
      compass: '<svg class="lg-sf-ico" viewBox="0 0 24 24" aria-hidden="true" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><polygon points="16.2 7.8 14.1 14.1 7.8 16.2 9.9 9.9 16.2 7.8"/></svg>',
      globe: '<svg class="lg-sf-ico" viewBox="0 0 24 24" aria-hidden="true" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M3.6 9h16.8M3.6 15h16.8"/><path d="M12 3a13.5 13.5 0 0 1 0 18M12 3a13.5 13.5 0 0 0 0 18"/></svg>',
      puzzle: '<svg class="lg-sf-ico" viewBox="0 0 24 24" aria-hidden="true" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="3.5" width="7" height="7" rx="1.6"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.6"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.6"/><path d="M17 14v6M14 17h6"/></svg>',
      shield: '<svg class="lg-sf-ico" viewBox="0 0 24 24" aria-hidden="true" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l8 3v6c0 4.8-3.4 8-8 9-4.6-1-8-4.2-8-9V6z"/><path d="m9 12 2 2 4-4"/></svg>',
      warn: '<svg class="lg-sf-ico" viewBox="0 0 24 24" aria-hidden="true" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="m10.3 3.9-8.1 14a2 2 0 0 0 1.7 3h16.2a2 2 0 0 0 1.7-3l-8.1-14a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4.5M12 17h.01"/></svg>',
      terminal: '<svg class="lg-sf-ico" viewBox="0 0 24 24" aria-hidden="true" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M4 17l5.5-5L4 7"/><path d="M12.5 19H20"/></svg>',
      bolt: '<svg class="lg-sf-ico" viewBox="0 0 24 24" aria-hidden="true" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M13 2 4 14h7l-1 8 9-12h-7l1-8z"/></svg>'
    });
  }
}
ensureMarketVarsInit();
function isPublishablePluginItem(e) {
  const n = String(e?.id || "").trim().toLowerCase();
  if (!n || n.startsWith("test-") || n.startsWith("_") || n.startsWith("."))
    return false;
  return !e?.placeholder;
}
function cssAttrEsc(e) {
  const n = String(e ?? "");
  if (typeof CSS !== "undefined" && CSS && typeof CSS.escape === "function")
    return CSS.escape(n);
  return n.replace(/["\\]/g, "\\$&");
}
function resolveMarketPluginVisualIcon(e, n = "puzzle") {
  ensureMarketVarsInit();
  const t = globalThis.SidebarNavLogic;
  if (t && typeof t.resolvePluginIconKey === "function" && typeof t.renderPluginIconSvg === "function") {
    const i = t.resolvePluginIconKey(e);
    return {
      key: i,
      svg: t.renderPluginIconSvg(i, "lg-sf-ico")
    };
  }
  const s = MKT_ICO[n] ? n : "puzzle";
  return { key: s, svg: MKT_ICO[s] };
}
function patchMarketHtml(e, n) {
  if (!e)
    return false;
  if (typeof window.patchHtmlIfChanged === "function" && e.childNodes) {
    return window.patchHtmlIfChanged(e, n);
  }
  const t = String(n ?? "");
  if (e.__mktHtmlSig === t && e.innerHTML !== "")
    return false;
  e.__mktHtmlSig = t;
  e.innerHTML = t;
  return true;
}
function renderMarketEmptyState({ icon: e = "tray", title: n = "暂无插件", hint: t = "", compact: s = true } = {}) {
  if (typeof window.renderAppleEmptyState === "function") {
    return window.renderAppleEmptyState({ icon: e, title: n, hint: t, compact: s });
  }
  const i = esc(n);
  const a = t ? `<span class="apple-empty-hint">${esc(t)}</span>` : "";
  return `<div class="apple-empty-state${s ? " is-compact" : ""}" role="status"><div class="apple-empty-copy"><span class="apple-empty-title">${i}</span>${a}</div></div>`;
}
function upgradeMarketDynamicControls(e) {
  if (!e)
    return;
  if (typeof window.scanAuroraSelects === "function") {
    window.scanAuroraSelects(e);
  } else if (typeof window.upgradeAuroraSelect === "function" && typeof e.querySelectorAll === "function") {
    for (const n of Array.from(e.querySelectorAll("select"))) {
      window.upgradeAuroraSelect(n);
    }
  }
  if (typeof window.__lgMonochromeIcons?.normalizeSubtree === "function") {
    window.__lgMonochromeIcons.normalizeSubtree(e);
  }
}
function normalizeMarketTabKey(e) {
  ensureMarketVarsInit();
  const n = String(e || "").trim();
  if (n === "all" || n === "current")
    return "browse";
  return MARKET_TAB_ORDER.includes(n) ? n : "browse";
}
function getMarketTabButtons(e) {
  const n = e || document.getElementById("marketMainTabs");
  if (!n || typeof n.querySelectorAll !== "function")
    return [];
  return Array.from(n.querySelectorAll(".v2-main-tab")).filter((t) => Boolean(t?.dataset?.marketTab || t?.getAttribute?.("data-market-tab")));
}
function closestDatasetEl(e, n, t) {
  let s = e;
  while (s && s !== n) {
    if (s.dataset && Object.hasOwn(s.dataset, t))
      return s;
    s = s.parentElement || null;
  }
  return null;
}
function ensureMarketTabsMounted() {
  const e = document.getElementById("marketMainTabs");
  if (!e || e.__lgSeg || typeof window.mountLiquidSegmented !== "function")
    return e;
  window.mountLiquidSegmented(e, {
    itemSelector: ".v2-main-tab",
    activeClass: "is-active",
    onPick: (n) => {
      const t = n?.dataset?.marketTab || n?.getAttribute?.("data-market-tab") || "browse";
      setMarketTab(t, { animate: true });
    }
  });
  return e;
}
function readHiddenPluginIds() {
  try {
    const e = typeof safeStorageGet === "function" ? safeStorageGet(HIDDEN_PLUGINS_STORAGE_KEY) : window.localStorage.getItem(HIDDEN_PLUGINS_STORAGE_KEY);
    if (!e)
      return /* @__PURE__ */ new Set();
    const n = JSON.parse(e);
    return new Set(Array.isArray(n) ? n.map((t) => String(t || "").trim()).filter(Boolean) : []);
  } catch {
    return /* @__PURE__ */ new Set();
  }
}
function writeHiddenPluginIds(e) {
  const n = [...e instanceof Set ? e : /* @__PURE__ */ new Set()].filter(Boolean);
  const t = JSON.stringify(n);
  try {
    if (typeof safeStorageSet === "function")
      safeStorageSet(HIDDEN_PLUGINS_STORAGE_KEY, t);
    else
      window.localStorage.setItem(HIDDEN_PLUGINS_STORAGE_KEY, t);
  } catch {
    globalThis.noteFallback?.("market:fallback:writeHiddenPluginIds.safeStorageSet");
  }
}
window.readHiddenPluginIds = readHiddenPluginIds;
window.__getExtensionMarketList = function e() {
  ensureMarketVarsInit();
  return Array.isArray(marketState?.list) ? marketState.list : [];
};
window.setPluginCapsuleHidden = function e(n, t, s) {
  const i = String(n || "").trim();
  if (!i)
    return false;
  const a = readHiddenPluginIds();
  if (t)
    a.add(i);
  else
    a.delete(i);
  writeHiddenPluginIds(a);
  if (!s || !s.skipRemoteSync) {
    window.__catSidebarPrefs?.scheduleSync?.(120);
  }
  if (__lastExtensionsPayload && typeof renderExtensionsTable === "function") {
    renderExtensionsTable(__lastExtensionsPayload);
  } else {
    window.syncInstalledExtensionsData?.(__lastExtensionsPayload || { extensions: [...window.__installedExtensionsMap.values()] });
  }
  if (typeof currentConsolePage === "string" && currentConsolePage === `ext:${i}`) {
    window.renderExtensionCapsulePage?.(i);
  }
  if ((!s || !s.silent) && typeof showConsoleToast === "function") {
    showConsoleToast(t ? `已将「${i}」移入侧边栏「已隐藏插件」` : `已恢复显示「${i}」侧边栏胶囊`);
  }
  return Boolean(t);
};
const EXT_SCHED_API = "/api/extensions/scheduler";
const getExtSched = () => window.__extSchedulerState || { enabled: false, allowedExtensions: [], maxAllowed: 8 };
function setExtSched(e) {
  if (!e || typeof e !== "object")
    return;
  window.__extSchedulerState = {
    enabled: e.enabled === true,
    allowedExtensions: Array.isArray(e.allowedExtensions) ? [...e.allowedExtensions] : [],
    maxAllowed: Number(e.maxAllowed) || 8
  };
  getMarketView().schedulerLoaded = true;
}
function loadExtSched(e) {
  const n = getMarketView();
  if (n.schedulerLoaded || typeof api !== "function")
    return;
  n.schedulerLoading ??= Promise.resolve().then(() => api(EXT_SCHED_API)).then((t) => {
    if (n.schedulerLoaded || !t?.ok || !t.scheduler)
      return false;
    setExtSched(t.scheduler);
    return true;
  }).catch(() => false).finally(() => {
    n.schedulerLoading = null;
  });
  return n.schedulerLoading.then((t) => {
    if (t && typeof e === "function")
      e();
  });
}
async function saveExtSched(e, n, t, s, i) {
  e.disabled = true;
  const a = async () => {
    try {
      const r = await api(EXT_SCHED_API, "POST", n);
      if (!r?.ok) {
        i?.();
        return uiAlert(r?.error || "操作失败");
      }
      setExtSched(r.scheduler);
      t();
      showConsoleToast(s);
    } catch (r) {
      i?.();
      return uiAlert(r?.message || "操作失败");
    } finally {
      e.disabled = false;
    }
  };
  const o = getMarketView().saves.then(a, a);
  getMarketView().saves = o.catch(() => globalThis.noteFallback?.("market:cleanup:advanceSaveQueue"));
  return o;
}
window.syncInstalledExtensionsData = function e(n) {
  setExtSched(n?.scheduler);
  if (n && Array.isArray(n.extensions)) {
    __lastExtensionsPayload = n;
  }
  const t = Array.isArray(n?.extensions) ? n.extensions : [...window.__installedExtensionsMap.values()];
  const s = /* @__PURE__ */ new Map();
  const i = /* @__PURE__ */ Object.create(null);
  const a = typeof consolePages === "object" && consolePages ? consolePages : {};
  const o = typeof consolePageAliases === "object" && consolePageAliases ? consolePageAliases : {};
  for (const r of t) {
    if (!r || !r.id)
      continue;
    s.set(r.id, r);
    const d = String(r.capsuleId || "").trim();
    if (d && !Object.hasOwn(a, d) && !Object.hasOwn(o, d)) {
      i[d] = `ext:${r.id}`;
    }
  }
  window.__installedExtensionsMap = s;
  window.__extCapsuleAliases = i;
  if (typeof window.syncSidebarPluginCapsules === "function") {
    window.syncSidebarPluginCapsules(t, readHiddenPluginIds());
  }
  if (typeof currentConsolePage === "string" && currentConsolePage.startsWith("ext:")) {
    const r = currentConsolePage.slice(4);
    if (s.has(r)) {
      window.renderExtensionCapsulePage?.(r);
    } else if (typeof setConsolePage === "function") {
      setConsolePage("overview");
    }
  }
};
function marketSourceText(e) {
  if (!e)
    return "读取中";
  if (e.fallbackUsed || e.origin === "local" || e.sourceMode === "local") {
    return e.fallbackUsed ? "本地内置源（自动兜底）" : "本地内置源";
  }
  if (e.sourceMode === "gitee")
    return "Gitee 镜像源";
  if (e.sourceMode === "custom")
    return "自定义索引源";
  return "GitHub 官方商店源";
}
function updateSidebarMarketBadge() {
  const e = document.getElementById("marketBadgeCount");
  const n = document.getElementById("marketUpdateAllBtn");
  if (!marketState) {
    if (e)
      e.hidden = true;
    if (n)
      n.hidden = true;
    return;
  }
  const t = Number(marketState.updatesCount) || 0;
  const s = (Array.isArray(marketState.list) ? marketState.list : []).filter((i) => i.installed).length;
  if (e) {
    if (t > 0) {
      e.textContent = `${t} 更新`;
      e.classList.add("is-update");
      e.hidden = false;
    } else if (s > 0) {
      e.textContent = `${s}`;
      e.classList.remove("is-update");
      e.hidden = false;
    } else {
      e.hidden = true;
    }
  }
  if (n) {
    n.hidden = t === 0;
    n.innerHTML = `${MKT_ICO.upgrade}一键更新 (${t})`;
  }
}
function renderMarketPage() {
  const e = document.getElementById("marketBody");
  const n = document.getElementById("marketSourcePill");
  const t = document.getElementById("marketRevokedBanner");
  const s = ensureMarketTabsMounted();
  const i = marketState?.sourceInfo;
  if (n && i) {
    const o = i.stale === true;
    n.textContent = marketSourceText(i) + (o ? " · 缓存已过期" : "");
    const r = i.refreshing && !marketLoadError ? "已请求后台更新。" : "";
    n.title = o ? `${r}点「刷新索引」重新获取列表。` : "";
  }
  if (!e)
    return;
  marketTab = normalizeMarketTabKey(marketTab);
  if (t) {
    const o = Array.isArray(marketState?.revoked) ? marketState.revoked : [];
    if (o.length > 0) {
      t.hidden = false;
      t.innerHTML = `${MKT_ICO.warn}<b>检测到已安装插件存在安全撤回公告：</b>${o.map((r) => `${esc(r.name || r.id)} v${esc(r.version)}（${esc(r.reason)}）`).join("；")}，建议立即卸载。`;
    } else {
      t.hidden = true;
      t.textContent = "";
    }
  }
  for (const o of getMarketTabButtons(s)) {
    const r = o.dataset?.marketTab || o.getAttribute?.("data-market-tab") || "";
    const d = r === marketTab;
    o.classList.toggle("is-active", d);
    o.setAttribute("aria-selected", String(d));
  }
  s?.__lgSeg?.sync?.({ immediate: true });
  const a = ensureMarketBodyScaffold(e);
  renderMarketPanelsContent(a);
  for (const o of [a.panelBrowse, a.panelInstalled, a.panelSource]) {
    o.hidden = o.dataset?.marketPanel !== marketTab;
  }
  if (marketHighlightPluginId && typeof e.querySelector === "function") {
    const o = e.querySelector(`[data-mkt-card-id="${cssAttrEsc(marketHighlightPluginId)}"]`);
    if (o && o.scrollIntoView) {
      o.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
  }
}
function setMarketTab(e, { animate: n = true, keepHighlight: t = false } = {}) {
  const s = normalizeMarketTabKey(e);
  const i = normalizeMarketTabKey(marketTab);
  const a = document.getElementById("marketBody");
  const o = a ? ensureMarketBodyScaffold(a) : null;
  const r = ensureMarketTabsMounted();
  if (!t)
    marketHighlightPluginId = "";
  marketTab = s;
  window.HakimiStore?.set("market.tab", s);
  for (const u of getMarketTabButtons(r)) {
    const g = u.dataset?.marketTab || u.getAttribute?.("data-market-tab") || "";
    const v = g === s;
    u.classList.toggle("is-active", v);
    u.setAttribute("aria-selected", String(v));
  }
  const d = MARKET_TAB_ORDER.indexOf(i);
  const l = MARKET_TAB_ORDER.indexOf(s);
  const c = {
    dir: l >= d ? 1 : -1,
    span: Math.max(1, Math.abs(l - d)),
    changed: i !== s
  };
  const p = document.getElementById("section-market");
  const f = typeof currentConsolePage === "string" && currentConsolePage === "market" || Boolean(p && !p.hidden);
  const h = Boolean(n && c.changed && f && o);
  if (!c.changed && o) {
    const u = [o.panelBrowse, o.panelInstalled, o.panelSource].find((g) => g.dataset?.marketPanel === s);
    if (u && !u.hidden) {
      renderMarketPanelsContent(o);
      return;
    }
  }
  if (c.changed || !r?.__lgSeg) {
    r?.__lgSeg?.sync?.({ immediate: !h });
  }
  if (!o)
    return;
  renderMarketPanelsContent(o);
  const m = [o.panelBrowse, o.panelInstalled, o.panelSource];
  const x = m.filter((u) => u.dataset?.marketPanel === i);
  const b = m.filter((u) => u.dataset?.marketPanel === s);
  const w = () => {
    for (const u of m) {
      u.hidden = u.dataset?.marketPanel !== s;
    }
  };
  if (h && typeof window.transitionSubTabPanels === "function") {
    window.transitionSubTabPanels({
      prevEls: x,
      nextEls: b,
      dir: c.dir,
      span: c.span,
      hostCard: p,
      animate: true,
      applyVisibility: w
    });
  } else {
    w();
  }
}
function syncMarketSectionHeading() {
  const e = document.getElementById("marketSectionTitle");
  if (!e)
    return;
  if (marketTab === "installed")
    e.textContent = "更新与已安装";
  else if (marketTab === "source")
    e.textContent = "源与开发";
  else if (getMarketView().module === "__zero_token__")
    e.textContent = "0-Token 省流";
  else
    e.textContent = "探索";
}
function buildExtensionSettingsHtml(e, { idPrefix: n = "ext_cfg_" } = {}) {
  const t = esc(e.id);
  const s = Array.isArray(e.settings) ? e.settings : [];
  const i = e.config && typeof e.config === "object" ? e.config : {};
  if (s.length)
    return renderExtensionFields(s, t, n, i, e);
  const a = JSON.stringify(i || {}, null, 2);
  return `<div class="ext-subpanel">
    <div class="ext-subpanel-head">
      <strong>${MKT_ICO.sliders}自定义 JSON 配置</strong>
      <button type="button" class="small primary" data-ext-save-json="${t}">保存 JSON 配置</button>
    </div>
    <textarea rows="4" data-ext-json-input="${t}" spellcheck="false" class="ext-json-textarea">${esc(a)}</textarea>
  </div>`;
}
function buildExtensionActionsHtml(e) {
  const n = esc(e.id);
  const t = (Array.isArray(e.actions) ? e.actions : []).filter((s) => !s?.hidden);
  if (!t.length)
    return "";
  return `<div class="ext-subpanel">
    <div class="ext-subpanel-head"><strong>${MKT_ICO.bolt}快捷调试动作</strong></div>
    <div class="row" style="gap:8px;flex-wrap:wrap">
      ${t.map((s) => `<button type="button" class="small" data-ext-action="${n}" data-ext-action-id="${esc(s.id)}" title="${esc(s.description || s.id)}">${esc(s.label || s.id)}</button>`).join("")}
    </div>
  </div>`;
}
function buildExtensionCommandHtml(e) {
  const n = esc(e.id);
  const t = Array.isArray(e.commands) ? e.commands : [];
  if (!t.length)
    return "";
  return `<div class="ext-subpanel">
    <div class="ext-subpanel-head"><strong>${MKT_ICO.terminal}试跑斜杠命令</strong></div>
    <div class="row" style="gap:8px;flex-wrap:wrap;align-items:center">
      <input type="text" data-ext-test-input="${n}" value="${esc(t[0])}" placeholder="输入测试指令，例如 ${esc(t[0])} 参数" style="flex:1;min-width:200px">
      <button type="button" class="small primary" data-ext-test-run="${n}">试跑</button>
    </div>
  </div>`;
}
function bindExtensionDetailControls(e, { onAfterAction: n } = {}) {
  if (!e)
    return;
  upgradeMarketDynamicControls(e);
  e.querySelectorAll("[data-ext-save-cfg]").forEach((t) => t.addEventListener("click", () => saveExtensionFields(t, e)));
  e.querySelectorAll("[data-ext-save-json]").forEach((t) => t.addEventListener("click", () => saveExtensionJson(t, e)));
  bindExtensionCommands(e, n);
}
function bindExtensionCommands(e, n) {
  e.querySelectorAll("[data-ext-action]").forEach((t) => t.addEventListener("click", () => executeExtensionAction(t, e, n)));
  e.querySelectorAll("[data-ext-test-run]").forEach((t) => t.addEventListener("click", () => testExtensionCommand(t, e)));
}
window.buildExtensionSettingsHtml = buildExtensionSettingsHtml;
window.buildExtensionActionsHtml = buildExtensionActionsHtml;
window.buildExtensionCommandHtml = buildExtensionCommandHtml;
window.bindExtensionDetailControls = bindExtensionDetailControls;
window.renderExtensionCapsulePage = function e(n, { forceGuide: t = false } = {}) {
  const s = document.getElementById("extCapsulePage");
  if (!s)
    return;
  const i = String(n || "").trim();
  const a = window.__installedExtensionsMap.get(i);
  if (!a) {
    s.innerHTML = `${renderMarketEmptyState({ icon: "tray", title: `未找到插件「${i}」`, hint: "该扩展可能已被卸载或移除", compact: true })}
      <div class="row u-mt-10"><button type="button" class="small primary" data-ext-cap-home="1">返回插件商店</button></div>`;
    s.querySelector("[data-ext-cap-home]")?.addEventListener("click", () => setConsolePage?.("market"));
    return;
  }
  const o = esc(a.id);
  const r = esc(a.capsuleLabel || a.name || a.id);
  const d = readHiddenPluginIds().has(a.id);
  const l = a.loadFailed ? '<span class="pill r">加载失败</span>' : a.enabled ? '<span class="pill g">已启用</span>' : '<span class="pill y">已停用</span>';
  const c = Array.isArray(a.hooks) && a.hooks.includes("onTick");
  const p = getExtSched(), f = Boolean(p.allowedExtensions?.includes(a.id)), h = Boolean(p.enabled && f);
  const m = h ? "定时调度已授权" : f ? "定时调度已入白名单（总开关关）" : "定时调度未授权";
  const x = c && !a.loadFailed ? `<span class="pill ${h ? "g" : "y"}">${m}</span>` : "";
  const b = c && !a.loadFailed ? `<button type="button" class="small${f ? "" : " primary"}" data-ext-cap-sched="${o}" data-sched-next="${f ? 0 : 1}">${f ? "关闭" : "允许"}定时调度</button>` : "";
  const w = a.source === "market" ? '<span class="pill b">商店插件</span>' : '<span class="pill">本地扩展</span>';
  const u = d ? '<span class="pill y">已隐藏</span>' : "";
  const g = (Array.isArray(a.capabilities) ? a.capabilities : []).map((y) => `<span class="pill">${esc(y)}</span>`).join("");
  const v = a.enabled ? "small" : "small primary";
  const E = isPublishablePluginItem(a) ? `<button type="button" class="small" data-ext-cap-publish="${o}" title="打包并提交该插件到 GitHub MOD 仓库">${MKT_ICO.send}提交 MOD</button>` : "";
  const M = `<label class="apple-check-chip" title="勾选后卸载时一并清除已保存的扩展配置与启停记录"><input type="checkbox" data-ext-cap-purge="${o}"><span>清除配置</span></label>
    <button type="button" class="small is-subtle-danger" data-ext-cap-remove="${o}" data-ext-local="${a.source === "market" ? "0" : "1"}">卸载</button>`;
  const k = a.hasSetupGuide ? extGuideCache.get(a.id) : null;
  const C = () => {
    const y = a.hasSetupGuide && a.enabled && !a.loadFailed;
    const A = y ? `<div data-ext-guide-slot="${o}">${renderSetupGuideHtml(a, k || { loading: true })}</div>` : "";
    const P = a.loadFailed ? `<div class="lg-callout-banner is-warn u-mt-8">加载错误：${esc(a.lastError || "未知错误")}</div>` : a.enabled ? `<div class="ext-capsule-sections">
            ${A}
            ${buildExtensionSettingsHtml(a, { idPrefix: "ext_cap_cfg_" })}
            ${buildExtensionActionsHtml(a)}
            ${buildExtensionCommandHtml(a)}
            <div class="meta" data-ext-debug-out="${o}" style="white-space:pre-wrap;word-break:break-word"></div>
          </div>` : `<div class="u-mt-10">${renderMarketEmptyState({ icon: "sparkle", title: "当前扩展处于停用状态", hint: "点击右上角「启用」按钮即可热加载并恢复功能", compact: true })}</div>`;
    const S = resolveMarketPluginVisualIcon(a, a.source === "local" ? "terminal" : "puzzle");
    s.innerHTML = `
    <div class="ext-capsule-head">
      <div style="min-width:0;flex:1">
        <div class="row" style="gap:8px;align-items:center;flex-wrap:wrap">
          <span class="ext-capsule-head-icon" data-ext-icon="${esc(S.key)}" aria-hidden="true">${S.svg}</span>
          <h2 class="u-m-0">${r}</h2>
          <code style="font-size:11.5px">${o}</code>
          <span class="meta">v${esc(a.version || "1.0.0")}</span>
          <span class="pill b">${esc(a.moduleLabel || "管理与运维")}</span>
          ${w}
          ${l}
          ${x}
          ${u}
          ${g}
        </div>
        <div class="meta u-mt-6">${esc(a.description || a.fileName || "")}</div>
        <div class="meta u-mt-4">${a.author ? `作者：${esc(a.author)} · ` : ""}${a.license ? `协议：${esc(a.license)} · ` : ""}命中 ${Number(a.hitCount) || 0} · 异常 ${Number(a.errorCount) || 0}${a.hookHealth?.runs ? ` · 钩子均耗 ${Number(a.hookHealth.avgMs || 0)}ms (峰值 ${Number(a.hookHealth.maxMs || 0)}ms)` : ""}</div>
      </div>
      <div class="row" style="gap:8px;flex-wrap:wrap;align-items:center">
        <button type="button" class="small" data-ext-cap-market="1">返回插件商店</button>
        ${E}
        ${b}
        <button type="button" class="small" data-ext-cap-hide="${o}" data-next-hidden="${d ? "0" : "1"}">${d ? "恢复胶囊" : "隐藏胶囊"}</button>
        ${M}
        <button type="button" class="${v}" data-ext-cap-toggle="${o}" data-ext-next="${a.enabled ? "0" : "1"}" ${a.loadFailed ? "disabled" : ""}>${a.enabled ? "停用" : "启用"}</button>
      </div>
    </div>
    ${P}`;
    bindExtensionCapsuleActions(s, i);
    bindExtensionDetailControls(s, {
      onAfterAction: async () => {
        if (a.hasSetupGuide)
          await fetchExtensionSetupGuide(a.id, { force: true });
      }
    });
    if (y) {
      const $ = s.querySelector(`[data-ext-guide-slot="${cssAttrEsc(a.id)}"]`);
      if ($)
        bindSetupGuideEvents($);
      if (t || !k)
        void fetchExtensionSetupGuide(a.id, { force: t });
    }
    if (c && !a.loadFailed)
      loadExtSched(() => {
        if (currentConsolePage === `ext:${i}`)
          window.renderExtensionCapsulePage?.(i);
      });
  };
  C();
};
function bindExtensionCapsuleActions(e, n) {
  e.querySelector("[data-ext-cap-publish]")?.addEventListener("click", (t) => {
    void openModPublishModal(t.currentTarget.dataset.extCapPublish);
  });
  e.querySelector("[data-ext-cap-hide]")?.addEventListener("click", (t) => {
    const s = t.currentTarget;
    window.setPluginCapsuleHidden(s.dataset.extCapHide, s.dataset.nextHidden === "1");
  });
  e.querySelector("[data-ext-cap-sched]")?.addEventListener("click", (t) => {
    const s = t.currentTarget, i = s.dataset.schedNext === "1";
    return saveExtSched(s, { id: s.dataset.extCapSched, allowed: i }, () => {
      if (typeof currentConsolePage === "string" && currentConsolePage === `ext:${n}`)
        window.renderExtensionCapsulePage?.(n);
    }, `已${i ? "授权" : "取消"} ${n} 定时调度`);
  });
  e.querySelector("[data-ext-cap-toggle]")?.addEventListener("click", (t) => toggleCapsule(t, n));
  e.querySelector("[data-ext-cap-remove]")?.addEventListener("click", (t) => removeCapsule(t, e));
  e.querySelector("[data-ext-cap-market]")?.addEventListener("click", () => {
    setConsolePage?.("market", { focus: true });
  });
}
function renderExtensionSchedulerCard() {
  const e = getExtSched(), n = e.allowedExtensions || [], t = new Set(n), s = window.__installedExtensionsMap;
  const i = s instanceof Map ? [...s.values()].filter((d) => d?.hooks?.includes("onTick")) : [];
  const a = n.filter((d) => !i.some((l) => l.id === d));
  if (!i.length && !a.length)
    return "";
  const o = (d, l, c) => `<label class="apple-check-chip"><input type="checkbox" data-ext-sched-item="${esc(d)}"${c ? " checked" : ""}><span>${esc(l)}</span></label>`;
  const r = [
    ...i.map((d) => o(d.id, d.capsuleLabel || d.name || d.id, t.has(d.id))),
    ...a.map((d) => o(d, `${d}（失效）`, true))
  ].join("");
  return `<section class="market-diagnostics" data-ext-scheduler-card="1"><div class="row" style="justify-content:space-between;flex-wrap:wrap"><div class="row"><strong>定时调度</strong><span class="pill ${e.enabled ? "g" : "y"}">${e.enabled ? "已开启" : "已关闭"}</span></div><button type="button" class="small${e.enabled ? "" : " primary"}" data-ext-sched-master="1" data-sched-next="${e.enabled ? 0 : 1}">${e.enabled ? "关闭" : "开启"}总开关</button></div><div class="meta u-mt-4">白名单可推主人私聊纯文本（2次/时·6次/天·上限${e.maxAllowed || 8}·即时生效）</div><div class="row u-mt-8" style="gap:8px;flex-wrap:wrap">${r}</div></section>`;
}
function renderMarketInstalledPanel(e) {
  if (!e?.panelInstalled)
    return;
  if (!marketState) {
    const l = marketLoadError ? renderMarketEmptyState({
      icon: "shield",
      title: "读取已安装列表失败",
      hint: marketLoadError,
      compact: true
    }) : renderMarketEmptyState({ icon: "clock", title: "正在读取已安装扩展…", compact: true });
    patchMarketHtml(e.panelInstalled, l);
    return;
  }
  const n = Array.isArray(marketState.list) ? marketState.list : [];
  const t = n.filter((l) => Boolean(l.installed));
  const s = t.filter((l) => Boolean(l.update));
  const i = t.filter((l) => !l.update);
  const a = Array.isArray(marketState.localExtensions) ? marketState.localExtensions : [];
  syncMarketSectionHeading();
  const o = [
    renderPluginDiagnostics(marketState.stats),
    renderHookDiagnostics(marketState.stats?.hookDiagnostics),
    renderExtensionSchedulerCard(),
    `<div class="row" style="justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
      <div class="meta">商店已装：<b>${t.length}</b> 个${s.length ? `（<b>${s.length}</b> 个待更新）` : ""} · 本地自有扩展：<b>${a.length}</b> 个</div>
      <div class="row" style="gap:8px;flex-wrap:wrap">
        <button type="button" class="small" data-mkt-open-local-modal="1">${MKT_ICO.upload}本地安装自有插件</button>
        <button type="button" class="small" data-mkt-open-publish-hub="1">${MKT_ICO.send}打包提交到 GitHub MOD 仓库</button>
      </div>
    </div>`
  ];
  if (s.length) {
    o.push(`<div class="market-section"><div class="market-section-head"><h3>待更新 (${s.length})</h3><button type="button" class="text-button" data-mkt-update-all-inline="1">全部更新 →</button></div><div class="market-installed-list">${s.map((l) => renderInstalledCompactRow(l, { isLocal: false })).join("")}</div></div>`);
  }
  if (i.length || a.length) {
    o.push(`<div class="market-section"><div class="market-section-head"><h3>已安装 (${i.length + a.length})</h3><span class="meta">直接拨动开关启停扩展</span></div><div class="market-installed-list">
      ${a.map((l) => renderInstalledCompactRow(l, { isLocal: true })).join("")}
      ${i.map((l) => renderInstalledCompactRow(l, { isLocal: false })).join("")}
    </div></div>`);
  } else if (!s.length) {
    o.push(renderMarketEmptyState({
      icon: "tray",
      title: "尚未安装任何扩展插件",
      hint: "可点击右上角「本地安装插件」导入你自己的插件，或在「精选插件」一键获取社区扩展",
      compact: true
    }));
  }
  patchMarketHtml(e.panelInstalled, o.join(""));
  window.__catLoadMarketImages?.(e.panelInstalled);
  e.panelInstalled.querySelector?.("[data-mkt-update-all-inline]")?.addEventListener("click", () => {
    void updateAllMarketExtensions();
  });
  const r = e.panelInstalled.querySelector?.("[data-ext-sched-master]");
  if (r)
    r.onclick = () => {
      const l = r.dataset.schedNext === "1";
      return saveExtSched(r, { enabled: l }, () => renderMarketInstalledPanel(e), `调度已${l ? "开启" : "关闭"}`);
    };
  for (const l of Array.from(e.panelInstalled.querySelectorAll?.("[data-ext-sched-item]") || [])) {
    l.onchange = () => {
      const c = l.dataset.extSchedItem, p = !!l.checked;
      return saveExtSched(l, { id: c, allowed: p }, () => renderMarketInstalledPanel(e), `已${p ? "授权" : "取消"} ${c}`, () => {
        l.checked = !p;
      });
    };
  }
  const d = e.panelInstalled.querySelector?.("[data-refresh-diagnostics]");
  if (d)
    d.onclick = async () => {
      const l = marketState;
      d.disabled = true;
      try {
        const c = await api("/api/extensions");
        if (!l || l !== marketState)
          return;
        if (!c?.ok)
          throw new Error(c?.error || "刷新诊断失败");
        l.stats = c.stats;
        setExtSched(c.scheduler);
        renderMarketInstalledPanel(e);
      } catch (c) {
        showConsoleToast(c.message);
      } finally {
        d.disabled = false;
      }
    };
  if (window.__installedExtensionsMap?.size)
    loadExtSched(() => {
      if (currentConsolePage === "market")
        renderMarketInstalledPanel(e);
    });
}
async function openExtensionMarket({ tab: e = "browse", module: n = "", highlightId: t = "" } = {}) {
  if (e)
    marketTab = normalizeMarketTabKey(e);
  if (n !== void 0)
    getMarketView().module = n;
  marketHighlightPluginId = t || "";
  if (typeof setConsolePage === "function" && currentConsolePage !== "market") {
    setConsolePage("market", { focus: true });
  }
  renderMarketPage();
  await refreshExtensionMarket({ force: false });
}
function openDeveloperCenter(e = false) {
  if (currentConsolePage !== "market")
    setConsolePage("market", { focus: true });
  const n = marketTab || "browse", t = window.scrollY;
  try {
    if (typeof window.showDeveloper !== "function") {
      showConsoleToast("开发者中心脚本未就绪，请刷新控制台后重试");
      return;
    }
    if (currentConsolePage !== "market" || document.getElementById("developerCenter"))
      return;
    setMarketTab("source", { animate: false, keepHighlight: true });
    window.showDeveloper(e, (s) => {
      setMarketTab(n, { animate: false, keepHighlight: true });
      window.scrollTo(0, t);
      if (s === "install")
        openLocalInstallModal();
      if (s === "publish" && !document.getElementById("modPublishModalOverlay")?.classList.contains("open")) {
        void openModPublishModal("").catch(() => showConsoleToast("投稿工作台暂时无法打开，请重试"));
      }
    });
  } catch (s) {
    console.warn("开发者中心初始化失败", s instanceof Error ? s.name : "UnknownError");
    showConsoleToast("开发者中心初始化失败，请刷新控制台后重试");
  }
}
for (const e of ["marketDeveloperBtn", "marketDeveloperMobile"])
  document.getElementById(e)?.addEventListener?.("click", () => void openDeveloperCenter());
window.openExtensionMarket = openExtensionMarket;
window.refreshExtensionMarket = refreshExtensionMarket;
window.uninstallMarketExtension = uninstallMarketExtension;
window.renderMarketPage = renderMarketPage;
window.setMarketTab = setMarketTab;
ensureMarketTabsMounted();
document.getElementById("marketRefreshBtn")?.addEventListener?.("click", () => {
  void refreshExtensionMarket({ force: true });
});
document.getElementById("marketUpdateAllBtn")?.addEventListener?.("click", updateAllMarketExtensions);
setTimeout(() => {
  if (typeof refreshExtensionsPanel === "function") {
    void refreshExtensionsPanel().then(() => {
      let e = typeof location === "object" && location.hash ? location.hash.slice(1).trim() : "";
      if (e) {
        try {
          e = decodeURIComponent(e).trim();
        } catch {
          globalThis.noteFallback?.("market:lookup:decodeURIComponent");
        }
      }
      if (!e || typeof setConsolePage !== "function")
        return;
      const n = e.startsWith("ext:") || window.__extCapsuleAliases && Object.hasOwn(window.__extCapsuleAliases, e);
      if (n && (!currentConsolePage || currentConsolePage === "overview")) {
        setConsolePage(e, { updateHash: false });
      }
    });
  }
  void refreshExtensionMarket({ force: false });
}, 500);
