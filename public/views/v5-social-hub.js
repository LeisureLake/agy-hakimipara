let v2HubTab = "trigger", v2HubFilter = "all", v2HubQuery = "", v2HubSlangCfg = null;
function v2HubToolFeatures() {
  return Array.from(document.querySelectorAll("#section-social-v2 [data-v2-tool]")).map((e) => {
    const t = e.closest("label"), n = e.dataset.v2Tool;
    return {
      id: "tool:" + n,
      cat: "tools",
      tool: !0,
      name: (n === "sendExtractedVideo" ? "内置插件 · 视频提取 · " : "") + (t?.querySelector("b")?.textContent?.trim() || n),
      cost: n === "setStickerRemark" ? "high" : "low",
      desc: t?.querySelector(".meta")?.textContent?.trim() || "",
      input: e,
      body: (l) => ({ tools: { [n]: l } })
    };
  });
}
function v2HubAllFeatures() {
  return [...V2_HUB_FEATURES, ...v2HubToolFeatures()];
}
function v2HubIsOn(e) {
  if (e.slang)
    return v2HubSlangCfg ? e.defaultOn ? v2HubSlangCfg[e.slang] !== !1 : v2HubSlangCfg[e.slang] === !0 : !!e.defaultOn;
  const t = e.input || document.getElementById(e.el);
  return !!(t && t.checked);
}
function v2HubMatches(e) {
  if (!v2HubQuery && v2HubTab && v2HubTab !== "all" && e.cat !== v2HubTab)
    return !1;
  const t = v2HubIsOn(e);
  return !(v2HubFilter === "high" && e.cost !== "high" || v2HubFilter === "on" && !t || v2HubFilter === "off" && t || v2HubQuery && !`${e.name} ${e.desc} ${e.id}`.toLowerCase().includes(v2HubQuery));
}
let __v2HubLastTabsHtml = "", __v2HubLastFiltersHtml = "", __v2HubLastBodySig = "", __v2HubLastSlangHtml = "";
function v2HubMountWelcomeExtra(e) {
  const t = e.querySelector('[data-feat-id="welcome"] .v2-feat-extra'), n = document.getElementById("v2GroupWelcomeMode"), l = document.getElementById("v2GroupWelcomeTemplate");
  !t || !n || !l || (n.style.minWidth = "150px", l.style.minWidth = "160px", l.style.flex = "1", t.append(n, l));
}
let v2HubWelcomeStash = null, v2HubMessageMergeStash = null, v2HubPreSleepStash = null, v2HubRepeatChainStash = null;
function formatPreSleepHintText(e) {
  const t = Math.round(e * 60);
  return e < 1 ? `${t}秒` : `${e}分钟 (${t}秒)`;
}
function syncPreSleepWaitUi(e) {
  const t = document.getElementById("v2PreSleepWaitMin"), n = document.getElementById("v2PreSleepWaitCardMin"), l = document.getElementById("v2PreSleepWaitCardHint");
  t && (t.value = String(e)), n && (n.value = String(e)), l && (l.textContent = formatPreSleepHintText(e));
}
function v2HubStashWelcomeExtra() {
  const e = document.getElementById("v2GroupWelcomeMode"), t = document.getElementById("v2GroupWelcomeTemplate");
  !e || !t || (v2HubWelcomeStash || (v2HubWelcomeStash = e.parentElement), v2HubWelcomeStash && e.parentElement !== v2HubWelcomeStash && v2HubWelcomeStash.append(e, t));
}
function v2HubStashMessageMergeExtra() {
  const e = document.getElementById("v2MessageMergeExtraWrap");
  e && (v2HubMessageMergeStash || (v2HubMessageMergeStash = e.parentElement), e.hidden = !0, v2HubMessageMergeStash && e.parentElement !== v2HubMessageMergeStash && v2HubMessageMergeStash.append(e));
}
function v2HubMountMessageMergeExtra(e) {
  const t = e.querySelector('[data-feat-id="messageMerge"] .v2-feat-extra'), n = document.getElementById("v2MessageMergeExtraWrap");
  !t || !n || (n.hidden = !1, t.append(n));
}
function v2HubStashPreSleepExtra() {
  const e = document.getElementById("v2PreSleepExtraWrap");
  e && (v2HubPreSleepStash || (v2HubPreSleepStash = e.parentElement), e.hidden = !0, v2HubPreSleepStash && e.parentElement !== v2HubPreSleepStash && v2HubPreSleepStash.append(e));
}
function v2HubStashRepeatChainExtra() {
  const e = document.getElementById("v2RepeatChainExtraWrap");
  e && (v2HubRepeatChainStash || (v2HubRepeatChainStash = e.parentElement), e.hidden = !0, v2HubRepeatChainStash && e.parentElement !== v2HubRepeatChainStash && v2HubRepeatChainStash.append(e));
}
function v2HubMountRepeatChainExtra(e) {
  const t = e.querySelector('[data-feat-id="repeat"] .v2-feat-extra'), n = document.getElementById("v2RepeatChainExtraWrap");
  !t || !n || (n.hidden = !1, t.append(n));
}
let __v2HubLastStructSig = "";
function v2HubSyncCardNodeState(e, t) {
  if (!e || !t)
    return;
  const n = v2HubIsOn(t);
  e.classList.toggle("is-off", !n);
  const l = e.querySelector("label.v2-switch");
  l && (l.title = n ? "点击关闭" : "点击开启");
  const i = e.querySelector("[data-feat-toggle]");
  i && (i.checked !== n && (i.checked = n), i.setAttribute("aria-checked", n ? "true" : "false"));
}
function renderHubTabs(e) {
  const t = document.getElementById("v2HubTabs");
  if (t) {
    const l = V2_HUB_CATS.map((i) => i.id).join(",");
    t.dataset.hubCatSig !== l || !t.querySelector("[data-hub-tab]") ? (t.dataset.hubCatSig = l, t.innerHTML = V2_HUB_CATS.map((i) => `<button type="button" role="tab" data-hub-tab="${i.id}" class="v2-hub-tab${v2HubTab === i.id ? " is-active" : ""}" aria-selected="${v2HubTab === i.id}"><svg class="lg-sf-ico" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${i.icon}</svg><span>${esc(i.name)}</span></button>`).join(""), typeof mountLiquidSegmented == "function" && !t.__lgSeg && mountLiquidSegmented(t, {
      itemSelector: "[data-hub-tab]",
      activeClass: "is-active",
      onPick: (i) => {
        const o = i?.dataset?.hubTab;
        !o || o === v2HubTab || (v2HubTab = o, renderV2FeatureHub({ animate: !0 }));
      }
    })) : t.querySelectorAll("[data-hub-tab]").forEach((i) => {
      const o = i.dataset.hubTab === v2HubTab;
      i.classList.toggle("is-active", o), i.setAttribute("aria-selected", String(o));
    }), t.__lgSeg?.sync?.();
  }
  const n = document.getElementById("v2HubFilters");
  if (n) {
    const l = e.filter(v2HubIsOn).length, o = [
      { id: "all", name: "全部状态" },
      { id: "high", name: `高耗 ${e.filter((u) => u.cost === "high").length}` },
      { id: "on", name: `已启用 ${l}` },
      { id: "off", name: `已关闭 ${e.length - l}` }
    ].map((u) => `<button type="button" data-hub-filter="${u.id}" class="${v2HubFilter === u.id ? "is-active" : ""}">${esc(u.name)}</button>`).join("");
    o !== __v2HubLastFiltersHtml && (__v2HubLastFiltersHtml = o, n.innerHTML = o);
  }
}
function imageSearchControls() {
  const e = (f) => document.getElementById("v2ImageSearch" + f), t = (f) => e(f), n = e("Fields"), l = e("Engine"), i = t("Fallback"), o = t("Key"), u = t("Smart"), r = t("TraceMoe"), h = t("SauceNao"), v = t("SauceKey"), s = t("SerpFallback"), d = t("SerpKey"), c = t("SerpDailyLimit"), g = t("SerpMonthlyLimit"), m = t("Cache"), y = t("PersistentCache");
  function E(f) {
    e("Services").hidden = !f, e("ServicesToggle").setAttribute("aria-expanded", String(f)), e("ServicesToggle").textContent = f ? "收起动漫和插画设置" : "配置动漫和插画搜图";
  }
  function w(f, b, T, L) {
    f.value = "", f.disabled = T === "env", f.placeholder = f.disabled ? "已使用环境变量" : L ? "已保存，留空保留原密钥" : "输入密钥", b.hidden = T !== "file";
  }
  function C() {
    const f = [r.checked && "trace.moe", h.checked && "SauceNAO", s.checked && "SerpApi"].filter(Boolean);
    e("ServiceStatus").textContent = f.length ? "第三方服务 · " + f.join("、") : "仅使用 Google";
  }
  function A(f) {
    const b = l.value === "lens";
    e("Lens").hidden = !b, e("PrewarmRow").hidden = !b, (!b || f === s && s.checked) && (i.checked = !1), (!b || i.checked) && (s.checked = !1), e("SerpFields").hidden = !s.checked, s.checked || (d.value = ""), c.disabled = g.disabled = !s.checked, y.disabled = !m.checked, y.disabled && (y.checked = !1), e("Vision").hidden = b && !i.checked, e("Specialists").hidden = !u.checked, u.checked || (r.checked = !1, h.checked = !1), e("SauceFields").hidden = !h.checked, h.checked || (v.value = ""), e("Vision").hidden && (o.value = ""), C();
  }
  return { el: e, input: t, fields: n, engine: l, fallback: i, key: o, smart: u, trace: r, sauce: h, sauceKey: v, serp: s, serpKey: d, daily: c, monthly: g, cache: m, disk: y, showServices: E, resetKey: w, updateEngineFields: A };
}
function bindImageSearchSettings(e) {
  const { el: t, input: n, fields: l, engine: i, fallback: o, key: u, smart: r, trace: h, sauce: v, sauceKey: s, serp: d, serpKey: c, daily: g, monthly: m, cache: y, disk: E, showServices: w, resetKey: C, updateEngineFields: A } = imageSearchControls();
  let f = !1;
  const b = t("Status"), T = t("Msg"), L = "/api/reverse-image-search/config";
  let x = !1, B = !1;
  function S(a, p = !1) {
    T.textContent = a, T.className = p ? "meta err" : "meta";
  }
  function V(a) {
    x = a.hasApiKey === !0, f = a.hasSauceApiKey === !0, i.value = a.engine, B = a.hasSerpApiKey === !0, d.checked = a.serpApiFallback === !0, C(c, t("SerpClear"), a.serpKeySource ?? "none", B), g.value = String(a.serpDailyLimit ?? 8), m.value = String(a.serpMonthlyLimit ?? 240), t("SerpUsage").textContent = a.serpDailyUsed == null || a.serpMonthlyUsed == null ? "无法读取用量，已暂停 SerpApi 上传。" : "今日已用 " + a.serpDailyUsed + " 次，本月已用 " + a.serpMonthlyUsed + " 次。所有会话共享上限，每次尝试上传都计数。", n("NaturalLanguage").checked = a.naturalLanguageEnabled === !0, E.checked = a.persistentCacheEnabled === !0, n("Prewarm").checked = a.prewarmEnabled !== !1, n("Cache").checked = a.cacheEnabled !== !1, r.checked = a.smartRouting !== !1, h.checked = a.traceMoeEnabled === !0, v.checked = a.sauceNaoEnabled === !0, o.checked = a.visionFallback === !0, A(), n("Enabled").checked = a.enabled === !0, n("Upload").checked = a.allowPublicUpload === !0, n("Members").checked = a.allowMembers === !0, n("Limit").value = String(a.maxResultsPerEngine ?? 3), C(u, t("Clear"), a.keySource, x), C(s, t("SauceClear"), a.sauceKeySource, f), b.textContent = a.enabled ? i.value === "lens" ? "Lens 已启用" : "Cloud Vision 已启用" : "已关闭", b.className = a.enabled ? "pill g" : "pill", e.dataset.enabled = String(a.enabled === !0);
  }
  async function H(a) {
    const p = !!a;
    l.disabled = !0, t("Retry").hidden = !0, S(p ? "正在保存…" : "正在读取…");
    try {
      const k = p ? await api(L, "POST", a) : await api(L);
      if (!k?.ok || !k.config)
        throw new Error();
      V(k.config), l.disabled = !1, S(p ? "搜图设置已保存" : ""), (v2HubFilter === "on" || v2HubFilter === "off") && renderV2FeatureHub({ force: !0 });
    } catch {
      u.value = "", s.value = c.value = "", p || (b.textContent = "读取失败"), l.disabled = !p, t("Retry").hidden = p, S(p ? "保存失败，请检查密钥和设置后重试。" : "无法读取搜图设置，请检查桥接连接。", !0);
    }
  }
  l.addEventListener("input", () => S("修改后请点击「保存搜图设置」。")), l.addEventListener("change", (a) => {
    [i, o, r, h, v, d, y].some((p) => p === a.target) && (A(a.target), (a.target === i || a.target === d && d.checked || a.target === o && o.checked) && (n("Upload").checked = !1, S("引擎已更改，请重新确认允许发送图片并保存。")));
  }), t("ServicesToggle").addEventListener("click", () => w(t("Services").hidden)), t("Retry").addEventListener("click", () => {
    H();
  });
  function M(a, p) {
    return p && !a.disabled ? a.value.trim() : "";
  }
  function O(a, p) {
    const k = i.value === "google_vision" || p, P = M(u, k);
    if (a && k && !x && !P)
      return S("请填写 API 密钥、配置环境变量或只使用 Lens。", !0), null;
    const _ = r.checked && v.checked, $ = M(s, _);
    if (_ && !f && !$)
      return w(!0), s.focus(), S("请填写 SauceNAO API 密钥、配置环境变量或取消勾选 SauceNAO。", !0), null;
    const I = M(c, d.checked);
    return d.checked && !I && !B ? (S("请填写 SerpApi 密钥或取消勾选该备用引擎。", !0), null) : { sauceNaoEnabled: _, ...Object.fromEntries(Object.entries({ apiKey: P, sauceApiKey: $, serpApiKey: I }).filter(([, K]) => K)) };
  }
  t("Save").addEventListener("click", () => {
    const a = n("Enabled").checked, p = n("Upload").checked, k = i.value === "lens" && o.checked;
    if (a && !p)
      return S("请先确认允许将指定图片发送给 Google。", !0);
    const P = O(a, k);
    !P || !n("Limit").reportValidity() || d.checked && (!g.reportValidity() || !m.reportValidity()) || H({
      enabled: a,
      engine: i.value,
      visionFallback: k,
      allowPublicUpload: p,
      allowMembers: n("Members").checked,
      prewarmEnabled: i.value === "lens" && n("Prewarm").checked,
      cacheEnabled: n("Cache").checked,
      persistentCacheEnabled: y.checked && E.checked,
      naturalLanguageEnabled: n("NaturalLanguage").checked,
      serpApiFallback: d.checked,
      ...d.checked ? { serpDailyLimit: Number(g.value), serpMonthlyLimit: Number(m.value) } : {},
      smartRouting: r.checked,
      traceMoeEnabled: r.checked && h.checked,
      ...P,
      maxResultsPerEngine: Number(n("Limit").value)
    });
  }), t("Clear").addEventListener("click", async () => {
    await uiConfirm("移除本地 Cloud Vision 密钥？使用 Lens 时仅关闭备用引擎，使用 Cloud Vision 作为首选时会关闭搜图。未保存的修改将丢失。") && await H({ clearApiKey: !0 });
  }), t("SerpClear").addEventListener("click", async () => {
    await uiConfirm("移除本地 SerpApi 密钥并撤销上传授权？未保存的修改将丢失。") && await H({ clearSerpApiKey: !0 });
  }), t("SauceClear").addEventListener("click", async () => {
    await uiConfirm("移除本地 SauceNAO 密钥并撤销该服务的图片上传授权？未保存的修改将丢失。") && await H({ clearSauceApiKey: !0 });
  }), H();
}
function renderImageSearchPanel() {
  const e = document.getElementById("v2ImageSearch"), t = v2HubQuery ? "以图搜图 查图 找图 反向图片搜索 图片出处 相似图片 谷歌 智能镜头 动漫 插画 trace.moe saucenao serpapi 磁盘缓存 自然语言搜图 google lens google cloud vision web detection".includes(v2HubQuery) : v2HubTab === "media";
  if (e) {
    t && !e.dataset.bound && (e.dataset.bound = "1", bindImageSearchSettings(e));
    const n = e.dataset.enabled === "true";
    e.hidden = !t || !(v2HubFilter === "all" || v2HubFilter === (n ? "on" : "off"));
  }
  return e && !e.hidden ? "" : '<div class="v2-hub-empty">没有符合条件的功能</div>';
}
function renderV2FeatureHub({ animate: e = !1, force: t = !1 } = {}) {
  const n = document.getElementById("v2HubBody");
  if (!n) {
    renderSlangQuickSwitches();
    return;
  }
  v2HubBindToggles(n);
  const l = v2HubAllFeatures(), i = document.getElementById("v2HubTotal");
  i && (i.textContent = String(l.length)), V2_HUB_CATS.some((s) => s.id === v2HubTab) || (v2HubTab = V2_HUB_CATS[0].id), renderHubTabs(l);
  const o = renderImageSearchPanel(), u = JSON.stringify([v2HubTab, v2HubFilter, v2HubQuery, l.map((s) => [s.id, v2HubIsOn(s)])]);
  if (!e && !t && u === __v2HubLastBodySig && n.children.length > 0) {
    renderSlangQuickSwitches();
    return;
  }
  const r = V2_HUB_CATS.map((s) => {
    const d = l.filter((g) => g.cat === s.id), c = d.filter(v2HubMatches);
    return { cat: s, inCat: d, shown: c };
  }).filter((s) => s.shown.length > 0), h = JSON.stringify(r.map((s) => [s.cat.id, s.shown.map((d) => d.id)]));
  if (!e && !t && r.length > 0 && h === __v2HubLastStructSig) {
    const s = Array.from(n.querySelectorAll(".v2-hub-group"));
    if (s.length === r.length) {
      let d = !0;
      for (let c = 0; c < r.length; c += 1) {
        const g = r[c], m = s[c], y = m.querySelector(".v2-hub-grid");
        if (!v2HubPatchFeatListInPlace(y, g.shown)) {
          d = !1;
          break;
        }
        const E = m.querySelector(".v2-hub-group-count");
        if (E) {
          const w = g.inCat.filter(v2HubIsOn).length, C = w === g.inCat.length;
          E.textContent = `${w} / ${g.inCat.length} 已启用`, E.title = `点击一键${C ? "关闭" : "开启"}本组全部 ${g.inCat.length} 项功能`;
        }
      }
      if (d) {
        __v2HubLastBodySig = u, renderSlangQuickSwitches();
        return;
      }
    }
  }
  __v2HubLastBodySig = u, __v2HubLastStructSig = h, v2HubStashWelcomeExtra(), v2HubStashMessageMergeExtra(), v2HubStashPreSleepExtra(), v2HubStashRepeatChainExtra();
  const v = r.map(({ cat: s, inCat: d, shown: c }) => {
    const g = d.filter(v2HubIsOn).length, m = g === d.length;
    return `<div class="v2-hub-group"><div class="v2-hub-group-head"><div><div class="v2-hub-group-title"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${s.icon}</svg>${esc(s.name)}</div><div class="v2-hub-group-desc">${esc(s.desc)}</div></div><button type="button" class="v2-hub-group-count" data-hub-group-toggle="${esc(s.id)}" title="点击一键${m ? "关闭" : "开启"}本组全部 ${d.length} 项功能">${g} / ${d.length} 已启用</button></div><div class="v2-hub-grid">${c.map(v2HubCardHtml).join("")}</div></div>`;
  }).join("");
  if (n.innerHTML = v || o, v2HubMountWelcomeExtra(n), v2HubMountMessageMergeExtra(n), v2HubMountPreSleepExtra(n), v2HubMountRepeatChainExtra(n), renderSlangQuickSwitches(), e) {
    const s = Array.from(n.querySelectorAll(".v2-hub-group-head, .v2-feat")).slice(0, 24);
    s.length > 0 && typeof window.staggerRevealCards == "function" ? window.staggerRevealCards(s, { baseDelay: 12, stepMs: 24, maxDelay: 280, sortVisual: !1 }) : typeof window.animateSubPanel == "function" && window.animateSubPanel(n);
  }
}
function renderSlangQuickSwitches() {
  const e = document.getElementById("slangQuickSwitches");
  if (!e)
    return;
  v2HubBindToggles(e);
  const t = V2_HUB_FEATURES.filter((l) => l.slang);
  if (v2HubPatchFeatListInPlace(e, t)) {
    __v2HubLastSlangHtml = t.map(v2HubCardHtml).join("");
    return;
  }
  const n = t.map(v2HubCardHtml).join("");
  n === __v2HubLastSlangHtml && e.children.length > 0 || (__v2HubLastSlangHtml = n, e.innerHTML = n);
}
window.renderSlangQuickSwitches = renderSlangQuickSwitches, window.syncV2HubSlangCfg = function(t) {
  v2HubSlangCfg = t && typeof t == "object" ? { ...t } : {}, renderV2FeatureHub();
}, renderSlangQuickSwitches();
async function v2HubToggleGroup(e, t) {
  const n = V2_HUB_CATS.find((r) => r.id === e), i = v2HubAllFeatures().filter((r) => r.cat === e);
  if (!i.length)
    return;
  const o = i.some((r) => !v2HubIsOn(r)), u = i.filter((r) => v2HubIsOn(r) !== o);
  if (u.length) {
    t && (t.disabled = !0);
    try {
      const r = {}, h = {};
      let v = !1, s = !1;
      for (const c of u)
        c.slang ? (r[c.slang] = o, v = !0) : (v2HubMergeConfigPatch(h, c.body(o)), s = !0);
      if (v) {
        const c = await api("/api/slang/config", "POST", r);
        if (!c || !c.ok)
          throw new Error(c?.error || "黑话配置保存失败");
      }
      h.activePreset = "";
      let d = null;
      if (s) {
        const c = await api("/api/socialV2/config", "POST", h);
        if (!c || !c.ok)
          throw new Error(c?.error || "功能开关批量保存失败");
        d = c;
      } else if (v)
        try {
          d = await api("/api/socialV2/config", "POST", { activePreset: "" });
        } catch {
          globalThis.noteFallback?.("social-v2:fallback:v2HubToggleGroup.api");
        }
      for (const c of u)
        if (c.slang) {
          v2HubSlangCfg = { ...v2HubSlangCfg || {}, [c.slang]: o };
          const g = document.getElementById({
            enabled: "slangEnabled",
            autoExtract: "slangAutoExtract",
            autoResearch: "slangAutoResearch",
            autoConfirm: "slangAutoConfirm",
            onlineLookup: "slangOnlineLookup"
          }[c.slang]);
          g && (g.checked = o);
        } else {
          const g = c.input || document.getElementById(c.el);
          g && (g.checked = o);
        }
      updateV2PromptOverheadCard(), renderV2FeatureHub({ force: !0 }), syncV2PresetCards(typeof d?.config?.activePreset == "string" ? d.config.activePreset : ""), showConsoleToast(`${o ? "✅ 已整组开启" : "⏸ 已整组关闭"}「${n?.name || e}」(${u.length} 项)${e === "tools" ? "（重启 AGY 后生效）" : ""}`);
    } catch (r) {
      showConsoleToast("❌ 整组切换失败：" + (r?.message ?? r));
    } finally {
      t && (t.disabled = !1);
    }
  }
}
async function refreshV2HubSlangCfg() {
  try {
    v2HubSlangCfg = (await api("/api/slang"))?.config || {};
  } catch {
    v2HubSlangCfg = v2HubSlangCfg || {};
  }
  renderV2FeatureHub(), updateV2PromptOverheadCard();
}
async function v2HubToggle(e, t) {
  if (t.__lgSaving)
    return;
  const n = t.checked;
  t.__lgSaving = !0;
  const l = t.closest("label.v2-switch"), i = t.closest(".v2-feat");
  l?.classList.add("is-toggle-saving"), l && (l.title = n ? "点击关闭" : "点击开启"), i?.classList.toggle("is-off", !n), t.setAttribute("aria-checked", String(n));
  try {
    let o, u = null;
    if (e.slang) {
      o = await api("/api/slang/config", "POST", { [e.slang]: n });
      try {
        u = await api("/api/socialV2/config", "POST", { activePreset: "" });
      } catch {
        globalThis.noteFallback?.("social-v2:fallback:v2HubToggle.api");
      }
    } else
      o = await api("/api/socialV2/config", "POST", { ...e.body(n), activePreset: "" }), u = o;
    if (!o || !o.ok)
      throw new Error(o?.error || "保存失败");
    if (e.slang) {
      v2HubSlangCfg = { ...v2HubSlangCfg || {}, [e.slang]: n };
      const r = document.getElementById({
        enabled: "slangEnabled",
        autoExtract: "slangAutoExtract",
        autoResearch: "slangAutoResearch",
        autoConfirm: "slangAutoConfirm",
        onlineLookup: "slangOnlineLookup"
      }[e.slang]);
      r && (r.checked = n);
    } else {
      const r = e.input || document.getElementById(e.el);
      if (r && (r.checked = n), n && (e.id === "voiceTts" || e.id === "voiceSpontaneous")) {
        for (const h of ["#v2TtsEnabled", "#v2TtsAllowSpeakTool", '#v2Tools [data-v2-tool="sendVoice"]']) {
          const v = document.querySelector(h);
          v && (v.checked = !0, window.__lgToggleEngine?.syncInput?.(v));
        }
        typeof syncTtsEnginePanels == "function" && syncTtsEnginePanels();
      }
    }
    updateV2PromptOverheadCard(), renderV2FeatureHub(), syncV2PresetCards(typeof u?.config?.activePreset == "string" ? u.config.activePreset : ""), showConsoleToast(`${n ? "✅ 已开启" : "⏸ 已关闭"}「${e.name}」${e.tool ? "（重启 AGY 后从工具清单生效）" : ""}`);
  } catch (o) {
    t.checked = !n, t.setAttribute("aria-checked", String(!n)), l && (l.title = n ? "点击开启" : "点击关闭"), i?.classList.toggle("is-off", n), window.__lgToggleEngine?.syncInput?.(t), showConsoleToast("❌ 切换失败：" + (o?.message ?? o));
  } finally {
    t.__lgSaving = !1, l?.classList.remove("is-toggle-saving");
  }
}
document.getElementById("v2HubTabs")?.addEventListener("click", (e) => {
  const t = e.target.closest("[data-hub-tab]");
  !t || t.dataset.hubTab === v2HubTab || (v2HubTab = t.dataset.hubTab, renderV2FeatureHub({ animate: !0 }));
});
