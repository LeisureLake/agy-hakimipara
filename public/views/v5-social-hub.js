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
      body: (a) => ({ tools: { [n]: a } })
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
  const t = e.querySelector('[data-feat-id="welcome"] .v2-feat-extra'), n = document.getElementById("v2GroupWelcomeMode"), a = document.getElementById("v2GroupWelcomeTemplate");
  !t || !n || !a || (n.style.minWidth = "150px", a.style.minWidth = "160px", a.style.flex = "1", t.append(n, a));
}
let v2HubWelcomeStash = null, v2HubMessageMergeStash = null, v2HubPreSleepStash = null, v2HubRepeatChainStash = null;
function formatPreSleepHintText(e) {
  const t = Math.round(e * 60);
  return e < 1 ? `${t}秒` : `${e}分钟 (${t}秒)`;
}
function syncPreSleepWaitUi(e) {
  const t = document.getElementById("v2PreSleepWaitMin"), n = document.getElementById("v2PreSleepWaitCardMin"), a = document.getElementById("v2PreSleepWaitCardHint");
  t && (t.value = String(e)), n && (n.value = String(e)), a && (a.textContent = formatPreSleepHintText(e));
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
  const a = e.querySelector("label.v2-switch");
  a && (a.title = n ? "点击关闭" : "点击开启");
  const o = e.querySelector("[data-feat-toggle]");
  o && (o.checked !== n && (o.checked = n), o.setAttribute("aria-checked", n ? "true" : "false"));
}
function renderHubTabs(e) {
  const t = document.getElementById("v2HubTabs");
  if (t) {
    const a = V2_HUB_CATS.map((o) => o.id).join(",");
    t.dataset.hubCatSig !== a || !t.querySelector("[data-hub-tab]") ? (t.dataset.hubCatSig = a, t.innerHTML = V2_HUB_CATS.map((o) => `<button type="button" role="tab" data-hub-tab="${o.id}" class="v2-hub-tab${v2HubTab === o.id ? " is-active" : ""}" aria-selected="${v2HubTab === o.id}"><svg class="lg-sf-ico" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${o.icon}</svg><span>${esc(o.name)}</span></button>`).join(""), typeof mountLiquidSegmented == "function" && !t.__lgSeg && mountLiquidSegmented(t, {
      itemSelector: "[data-hub-tab]",
      activeClass: "is-active",
      onPick: (o) => {
        const i = o?.dataset?.hubTab;
        !i || i === v2HubTab || (v2HubTab = i, renderV2FeatureHub({ animate: !0 }));
      }
    })) : t.querySelectorAll("[data-hub-tab]").forEach((o) => {
      const i = o.dataset.hubTab === v2HubTab;
      o.classList.toggle("is-active", i), o.setAttribute("aria-selected", String(i));
    }), t.__lgSeg?.sync?.();
  }
  const n = document.getElementById("v2HubFilters");
  if (n) {
    const a = e.filter(v2HubIsOn).length, i = [
      { id: "all", name: "全部状态" },
      { id: "high", name: `高耗 ${e.filter((d) => d.cost === "high").length}` },
      { id: "on", name: `已启用 ${a}` },
      { id: "off", name: `已关闭 ${e.length - a}` }
    ].map((d) => `<button type="button" data-hub-filter="${d.id}" class="${v2HubFilter === d.id ? "is-active" : ""}">${esc(d.name)}</button>`).join("");
    i !== __v2HubLastFiltersHtml && (__v2HubLastFiltersHtml = i, n.innerHTML = i);
  }
}
function imageSearchControls() {
  const e = (l) => document.getElementById("v2ImageSearch" + l), t = (l) => e(l), n = e("Fields"), a = e("Engine"), o = t("Fallback"), i = t("Key"), d = t("Smart"), s = t("TraceMoe"), f = t("SauceNao"), v = t("SauceKey");
  function c(l) {
    e("Services").hidden = !l, e("ServicesToggle").setAttribute("aria-expanded", String(l)), e("ServicesToggle").textContent = l ? "收起动漫和插画设置" : "配置动漫和插画搜图";
  }
  function g(l, m, p, S) {
    l.value = "", l.disabled = p === "env", l.placeholder = l.disabled ? "已使用环境变量" : S ? "已保存，留空保留原密钥" : "输入密钥", m.hidden = p !== "file";
  }
  function u() {
    const l = a.value === "lens";
    e("Lens").hidden = !l, e("PrewarmRow").hidden = !l, l || (o.checked = !1), e("Vision").hidden = l && !o.checked, e("Specialists").hidden = !d.checked, d.checked || (s.checked = !1, f.checked = !1), e("SauceFields").hidden = !f.checked, f.checked || (v.value = ""), e("Vision").hidden && (i.value = "");
    const m = [s.checked && "trace.moe", f.checked && "SauceNAO"].filter(Boolean);
    e("ServiceStatus").textContent = m.length ? "第三方服务 · " + m.join("、") : "仅使用 Google";
  }
  return { el: e, input: t, fields: n, engine: a, fallback: o, key: i, smart: d, trace: s, sauce: f, sauceKey: v, showServices: c, resetKey: g, updateEngineFields: u };
}
function bindImageSearchSettings(e) {
  const { el: t, input: n, fields: a, engine: o, fallback: i, key: d, smart: s, trace: f, sauce: v, sauceKey: c, showServices: g, resetKey: u, updateEngineFields: l } = imageSearchControls();
  let m = !1;
  const p = t("Status"), S = t("Msg"), k = "/api/reverse-image-search/config";
  let w = !1;
  function y(r, h = !1) {
    S.textContent = r, S.className = h ? "meta err" : "meta";
  }
  function x(r) {
    w = r.hasApiKey === !0, m = r.hasSauceApiKey === !0, o.value = r.engine, n("Prewarm").checked = r.prewarmEnabled !== !1, n("Cache").checked = r.cacheEnabled !== !1, s.checked = r.smartRouting !== !1, f.checked = r.traceMoeEnabled === !0, v.checked = r.sauceNaoEnabled === !0, i.checked = r.visionFallback === !0, l(), n("Enabled").checked = r.enabled === !0, n("Upload").checked = r.allowPublicUpload === !0, n("Members").checked = r.allowMembers === !0, n("Limit").value = String(r.maxResultsPerEngine ?? 3), u(d, t("Clear"), r.keySource, w), u(c, t("SauceClear"), r.sauceKeySource, m), p.textContent = r.enabled ? o.value === "lens" ? "Lens 已启用" : "Cloud Vision 已启用" : "已关闭", p.className = r.enabled ? "pill g" : "pill", e.dataset.enabled = String(r.enabled === !0);
  }
  async function H(r) {
    const h = !!r;
    a.disabled = !0, t("Retry").hidden = !0, y(h ? "正在保存…" : "正在读取…");
    try {
      const b = h ? await api(k, "POST", r) : await api(k);
      if (!b?.ok || !b.config)
        throw new Error();
      x(b.config), a.disabled = !1, y(h ? "搜图设置已保存" : ""), (v2HubFilter === "on" || v2HubFilter === "off") && renderV2FeatureHub({ force: !0 });
    } catch {
      d.value = "", c.value = "", h || (p.textContent = "读取失败"), a.disabled = !h, t("Retry").hidden = h, y(h ? "保存失败，请检查密钥和设置后重试。" : "无法读取搜图设置，请检查桥接连接。", !0);
    }
  }
  a.addEventListener("input", () => y("修改后请点击「保存搜图设置」。")), a.addEventListener("change", (r) => {
    [o, i, s, f, v].some((h) => h === r.target) && (l(), (r.target === o || r.target === i && i.checked) && (n("Upload").checked = !1, y("引擎已更改，请重新确认允许发送图片并保存。")));
  }), t("ServicesToggle").addEventListener("click", () => g(t("Services").hidden)), t("Retry").addEventListener("click", () => {
    H();
  });
  function P(r, h) {
    return h && !r.disabled ? r.value.trim() : "";
  }
  function B(r, h) {
    const b = o.value === "google_vision" || h, E = P(d, b);
    if (r && b && !w && !E)
      return y("请填写 API 密钥、配置环境变量或只使用 Lens。", !0), null;
    const C = s.checked && v.checked, T = P(c, C);
    return C && !m && !T ? (g(!0), c.focus(), y("请填写 SauceNAO API 密钥、配置环境变量或取消勾选 SauceNAO。", !0), null) : { sauceNaoEnabled: C, ...E ? { apiKey: E } : {}, ...T ? { sauceApiKey: T } : {} };
  }
  t("Save").addEventListener("click", () => {
    const r = n("Enabled").checked, h = n("Upload").checked, b = o.value === "lens" && i.checked;
    if (r && !h)
      return y("请先确认允许将指定图片发送给 Google。", !0);
    const E = B(r, b);
    !E || !n("Limit").reportValidity() || H({
      enabled: r,
      engine: o.value,
      visionFallback: b,
      allowPublicUpload: h,
      allowMembers: n("Members").checked,
      prewarmEnabled: o.value === "lens" && n("Prewarm").checked,
      cacheEnabled: n("Cache").checked,
      smartRouting: s.checked,
      traceMoeEnabled: s.checked && f.checked,
      ...E,
      maxResultsPerEngine: Number(n("Limit").value)
    });
  }), t("Clear").addEventListener("click", async () => {
    await uiConfirm("移除本地 Cloud Vision 密钥？使用 Lens 时仅关闭备用引擎，使用 Cloud Vision 作为首选时会关闭搜图。未保存的修改将丢失。") && await H({ clearApiKey: !0 });
  }), t("SauceClear").addEventListener("click", async () => {
    await uiConfirm("移除本地 SauceNAO 密钥并撤销该服务的图片上传授权？未保存的修改将丢失。") && await H({ clearSauceApiKey: !0 });
  }), H();
}
function renderImageSearchPanel() {
  const e = document.getElementById("v2ImageSearch"), t = v2HubQuery ? "以图搜图 查图 找图 反向图片搜索 图片出处 相似图片 谷歌 智能镜头 动漫 插画 trace.moe saucenao google lens google cloud vision web detection".includes(v2HubQuery) : v2HubTab === "media";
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
  const a = v2HubAllFeatures(), o = document.getElementById("v2HubTotal");
  o && (o.textContent = String(a.length)), V2_HUB_CATS.some((c) => c.id === v2HubTab) || (v2HubTab = V2_HUB_CATS[0].id), renderHubTabs(a);
  const i = renderImageSearchPanel(), d = JSON.stringify([v2HubTab, v2HubFilter, v2HubQuery, a.map((c) => [c.id, v2HubIsOn(c)])]);
  if (!e && !t && d === __v2HubLastBodySig && n.children.length > 0) {
    renderSlangQuickSwitches();
    return;
  }
  const s = V2_HUB_CATS.map((c) => {
    const g = a.filter((l) => l.cat === c.id), u = g.filter(v2HubMatches);
    return { cat: c, inCat: g, shown: u };
  }).filter((c) => c.shown.length > 0), f = JSON.stringify(s.map((c) => [c.cat.id, c.shown.map((g) => g.id)]));
  if (!e && !t && s.length > 0 && f === __v2HubLastStructSig) {
    const c = Array.from(n.querySelectorAll(".v2-hub-group"));
    if (c.length === s.length) {
      let g = !0;
      for (let u = 0; u < s.length; u += 1) {
        const l = s[u], m = c[u], p = m.querySelector(".v2-hub-grid");
        if (!v2HubPatchFeatListInPlace(p, l.shown)) {
          g = !1;
          break;
        }
        const S = m.querySelector(".v2-hub-group-count");
        if (S) {
          const k = l.inCat.filter(v2HubIsOn).length, w = k === l.inCat.length;
          S.textContent = `${k} / ${l.inCat.length} 已启用`, S.title = `点击一键${w ? "关闭" : "开启"}本组全部 ${l.inCat.length} 项功能`;
        }
      }
      if (g) {
        __v2HubLastBodySig = d, renderSlangQuickSwitches();
        return;
      }
    }
  }
  __v2HubLastBodySig = d, __v2HubLastStructSig = f, v2HubStashWelcomeExtra(), v2HubStashMessageMergeExtra(), v2HubStashPreSleepExtra(), v2HubStashRepeatChainExtra();
  const v = s.map(({ cat: c, inCat: g, shown: u }) => {
    const l = g.filter(v2HubIsOn).length, m = l === g.length;
    return `<div class="v2-hub-group"><div class="v2-hub-group-head"><div><div class="v2-hub-group-title"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${c.icon}</svg>${esc(c.name)}</div><div class="v2-hub-group-desc">${esc(c.desc)}</div></div><button type="button" class="v2-hub-group-count" data-hub-group-toggle="${esc(c.id)}" title="点击一键${m ? "关闭" : "开启"}本组全部 ${g.length} 项功能">${l} / ${g.length} 已启用</button></div><div class="v2-hub-grid">${u.map(v2HubCardHtml).join("")}</div></div>`;
  }).join("");
  if (n.innerHTML = v || i, v2HubMountWelcomeExtra(n), v2HubMountMessageMergeExtra(n), v2HubMountPreSleepExtra(n), v2HubMountRepeatChainExtra(n), renderSlangQuickSwitches(), e) {
    const c = Array.from(n.querySelectorAll(".v2-hub-group-head, .v2-feat")).slice(0, 24);
    c.length > 0 && typeof window.staggerRevealCards == "function" ? window.staggerRevealCards(c, { baseDelay: 12, stepMs: 24, maxDelay: 280, sortVisual: !1 }) : typeof window.animateSubPanel == "function" && window.animateSubPanel(n);
  }
}
function renderSlangQuickSwitches() {
  const e = document.getElementById("slangQuickSwitches");
  if (!e)
    return;
  v2HubBindToggles(e);
  const t = V2_HUB_FEATURES.filter((a) => a.slang);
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
  const n = V2_HUB_CATS.find((s) => s.id === e), o = v2HubAllFeatures().filter((s) => s.cat === e);
  if (!o.length)
    return;
  const i = o.some((s) => !v2HubIsOn(s)), d = o.filter((s) => v2HubIsOn(s) !== i);
  if (d.length) {
    t && (t.disabled = !0);
    try {
      const s = {}, f = {};
      let v = !1, c = !1;
      for (const u of d)
        u.slang ? (s[u.slang] = i, v = !0) : (v2HubMergeConfigPatch(f, u.body(i)), c = !0);
      if (v) {
        const u = await api("/api/slang/config", "POST", s);
        if (!u || !u.ok)
          throw new Error(u?.error || "黑话配置保存失败");
      }
      f.activePreset = "";
      let g = null;
      if (c) {
        const u = await api("/api/socialV2/config", "POST", f);
        if (!u || !u.ok)
          throw new Error(u?.error || "功能开关批量保存失败");
        g = u;
      } else if (v)
        try {
          g = await api("/api/socialV2/config", "POST", { activePreset: "" });
        } catch {
          globalThis.noteFallback?.("social-v2:fallback:v2HubToggleGroup.api");
        }
      for (const u of d)
        if (u.slang) {
          v2HubSlangCfg = { ...v2HubSlangCfg || {}, [u.slang]: i };
          const l = document.getElementById({
            enabled: "slangEnabled",
            autoExtract: "slangAutoExtract",
            autoResearch: "slangAutoResearch",
            autoConfirm: "slangAutoConfirm",
            onlineLookup: "slangOnlineLookup"
          }[u.slang]);
          l && (l.checked = i);
        } else {
          const l = u.input || document.getElementById(u.el);
          l && (l.checked = i);
        }
      updateV2PromptOverheadCard(), renderV2FeatureHub({ force: !0 }), syncV2PresetCards(typeof g?.config?.activePreset == "string" ? g.config.activePreset : ""), showConsoleToast(`${i ? "✅ 已整组开启" : "⏸ 已整组关闭"}「${n?.name || e}」(${d.length} 项)${e === "tools" ? "（重启 AGY 后生效）" : ""}`);
    } catch (s) {
      showConsoleToast("❌ 整组切换失败：" + (s?.message ?? s));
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
  const a = t.closest("label.v2-switch"), o = t.closest(".v2-feat");
  a?.classList.add("is-toggle-saving"), a && (a.title = n ? "点击关闭" : "点击开启"), o?.classList.toggle("is-off", !n), t.setAttribute("aria-checked", String(n));
  try {
    let i, d = null;
    if (e.slang) {
      i = await api("/api/slang/config", "POST", { [e.slang]: n });
      try {
        d = await api("/api/socialV2/config", "POST", { activePreset: "" });
      } catch {
        globalThis.noteFallback?.("social-v2:fallback:v2HubToggle.api");
      }
    } else
      i = await api("/api/socialV2/config", "POST", { ...e.body(n), activePreset: "" }), d = i;
    if (!i || !i.ok)
      throw new Error(i?.error || "保存失败");
    if (e.slang) {
      v2HubSlangCfg = { ...v2HubSlangCfg || {}, [e.slang]: n };
      const s = document.getElementById({
        enabled: "slangEnabled",
        autoExtract: "slangAutoExtract",
        autoResearch: "slangAutoResearch",
        autoConfirm: "slangAutoConfirm",
        onlineLookup: "slangOnlineLookup"
      }[e.slang]);
      s && (s.checked = n);
    } else {
      const s = e.input || document.getElementById(e.el);
      if (s && (s.checked = n), n && (e.id === "voiceTts" || e.id === "voiceSpontaneous")) {
        for (const f of ["#v2TtsEnabled", "#v2TtsAllowSpeakTool", '#v2Tools [data-v2-tool="sendVoice"]']) {
          const v = document.querySelector(f);
          v && (v.checked = !0, window.__lgToggleEngine?.syncInput?.(v));
        }
        typeof syncTtsEnginePanels == "function" && syncTtsEnginePanels();
      }
    }
    updateV2PromptOverheadCard(), renderV2FeatureHub(), syncV2PresetCards(typeof d?.config?.activePreset == "string" ? d.config.activePreset : ""), showConsoleToast(`${n ? "✅ 已开启" : "⏸ 已关闭"}「${e.name}」${e.tool ? "（重启 AGY 后从工具清单生效）" : ""}`);
  } catch (i) {
    t.checked = !n, t.setAttribute("aria-checked", String(!n)), a && (a.title = n ? "点击开启" : "点击关闭"), o?.classList.toggle("is-off", n), window.__lgToggleEngine?.syncInput?.(t), showConsoleToast("❌ 切换失败：" + (i?.message ?? i));
  } finally {
    t.__lgSaving = !1, a?.classList.remove("is-toggle-saving");
  }
}
document.getElementById("v2HubTabs")?.addEventListener("click", (e) => {
  const t = e.target.closest("[data-hub-tab]");
  !t || t.dataset.hubTab === v2HubTab || (v2HubTab = t.dataset.hubTab, renderV2FeatureHub({ animate: !0 }));
});
