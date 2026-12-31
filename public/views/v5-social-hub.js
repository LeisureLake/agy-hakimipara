let v2HubTab = "trigger";
let v2HubFilter = "all";
let v2HubQuery = "";
let v2HubSlangCfg = null;
function v2HubToolFeatures() {
  return Array.from(document.querySelectorAll("#section-social-v2 [data-v2-tool]")).map((e) => {
    const t = e.closest("label");
    const n = e.dataset.v2Tool;
    return {
      id: "tool:" + n,
      cat: "tools",
      tool: true,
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
  if (e.slang) {
    if (!v2HubSlangCfg)
      return Boolean(e.defaultOn);
    return e.defaultOn ? v2HubSlangCfg[e.slang] !== false : v2HubSlangCfg[e.slang] === true;
  }
  const t = e.input || document.getElementById(e.el);
  return Boolean(t && t.checked);
}
function v2HubMatches(e) {
  if (!v2HubQuery && v2HubTab && v2HubTab !== "all" && e.cat !== v2HubTab)
    return false;
  const t = v2HubIsOn(e);
  if (v2HubFilter === "high" && e.cost !== "high")
    return false;
  if (v2HubFilter === "on" && !t)
    return false;
  if (v2HubFilter === "off" && t)
    return false;
  if (v2HubQuery) {
    const n = `${e.name} ${e.desc} ${e.id}`.toLowerCase();
    if (!n.includes(v2HubQuery))
      return false;
  }
  return true;
}
let __v2HubLastTabsHtml = "";
let __v2HubLastFiltersHtml = "";
let __v2HubLastBodySig = "";
let __v2HubLastSlangHtml = "";
function v2HubMountWelcomeExtra(e) {
  const t = e.querySelector('[data-feat-id="welcome"] .v2-feat-extra');
  const n = document.getElementById("v2GroupWelcomeMode");
  const a = document.getElementById("v2GroupWelcomeTemplate");
  if (!t || !n || !a)
    return;
  n.style.minWidth = "150px";
  a.style.minWidth = "160px";
  a.style.flex = "1";
  t.append(n, a);
}
let v2HubWelcomeStash = null;
let v2HubMessageMergeStash = null;
let v2HubPreSleepStash = null;
let v2HubRepeatChainStash = null;
function formatPreSleepHintText(e) {
  const t = Math.round(e * 60);
  return e < 1 ? `${t}秒` : `${e}分钟 (${t}秒)`;
}
function syncPreSleepWaitUi(e) {
  const t = document.getElementById("v2PreSleepWaitMin");
  const n = document.getElementById("v2PreSleepWaitCardMin");
  const a = document.getElementById("v2PreSleepWaitCardHint");
  if (t)
    t.value = String(e);
  if (n)
    n.value = String(e);
  if (a)
    a.textContent = formatPreSleepHintText(e);
}
function v2HubStashWelcomeExtra() {
  const e = document.getElementById("v2GroupWelcomeMode");
  const t = document.getElementById("v2GroupWelcomeTemplate");
  if (!e || !t)
    return;
  if (!v2HubWelcomeStash)
    v2HubWelcomeStash = e.parentElement;
  if (v2HubWelcomeStash && e.parentElement !== v2HubWelcomeStash)
    v2HubWelcomeStash.append(e, t);
}
function v2HubStashMessageMergeExtra() {
  const e = document.getElementById("v2MessageMergeExtraWrap");
  if (!e)
    return;
  if (!v2HubMessageMergeStash)
    v2HubMessageMergeStash = e.parentElement;
  e.hidden = true;
  if (v2HubMessageMergeStash && e.parentElement !== v2HubMessageMergeStash)
    v2HubMessageMergeStash.append(e);
}
function v2HubMountMessageMergeExtra(e) {
  const t = e.querySelector('[data-feat-id="messageMerge"] .v2-feat-extra');
  const n = document.getElementById("v2MessageMergeExtraWrap");
  if (!t || !n)
    return;
  n.hidden = false;
  t.append(n);
}
function v2HubStashPreSleepExtra() {
  const e = document.getElementById("v2PreSleepExtraWrap");
  if (!e)
    return;
  if (!v2HubPreSleepStash)
    v2HubPreSleepStash = e.parentElement;
  e.hidden = true;
  if (v2HubPreSleepStash && e.parentElement !== v2HubPreSleepStash)
    v2HubPreSleepStash.append(e);
}
function v2HubStashRepeatChainExtra() {
  const e = document.getElementById("v2RepeatChainExtraWrap");
  if (!e)
    return;
  if (!v2HubRepeatChainStash)
    v2HubRepeatChainStash = e.parentElement;
  e.hidden = true;
  if (v2HubRepeatChainStash && e.parentElement !== v2HubRepeatChainStash)
    v2HubRepeatChainStash.append(e);
}
function v2HubMountRepeatChainExtra(e) {
  const t = e.querySelector('[data-feat-id="repeat"] .v2-feat-extra');
  const n = document.getElementById("v2RepeatChainExtraWrap");
  if (!t || !n)
    return;
  n.hidden = false;
  t.append(n);
}
let __v2HubLastStructSig = "";
function v2HubSyncCardNodeState(e, t) {
  if (!e || !t)
    return;
  const n = v2HubIsOn(t);
  e.classList.toggle("is-off", !n);
  const a = e.querySelector("label.v2-switch");
  if (a)
    a.title = n ? "点击关闭" : "点击开启";
  const s = e.querySelector("[data-feat-toggle]");
  if (s) {
    if (s.checked !== n)
      s.checked = n;
    s.setAttribute("aria-checked", n ? "true" : "false");
  }
}
function renderHubTabs(e) {
  const t = document.getElementById("v2HubTabs");
  if (t) {
    const a = V2_HUB_CATS.map((s) => s.id).join(",");
    if (t.dataset.hubCatSig !== a || !t.querySelector("[data-hub-tab]")) {
      t.dataset.hubCatSig = a;
      t.innerHTML = V2_HUB_CATS.map((s) => `<button type="button" role="tab" data-hub-tab="${s.id}" class="v2-hub-tab${v2HubTab === s.id ? " is-active" : ""}" aria-selected="${v2HubTab === s.id}"><svg class="lg-sf-ico" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${s.icon}</svg><span>${esc(s.name)}</span></button>`).join("");
      if (typeof mountLiquidSegmented === "function" && !t.__lgSeg) {
        mountLiquidSegmented(t, {
          itemSelector: "[data-hub-tab]",
          activeClass: "is-active",
          onPick: (s) => {
            const o = s?.dataset?.hubTab;
            if (!o || o === v2HubTab)
              return;
            v2HubTab = o;
            renderV2FeatureHub({ animate: true });
          }
        });
      }
    } else {
      t.querySelectorAll("[data-hub-tab]").forEach((s) => {
        const o = s.dataset.hubTab === v2HubTab;
        s.classList.toggle("is-active", o);
        s.setAttribute("aria-selected", String(o));
      });
    }
    t.__lgSeg?.sync?.();
  }
  const n = document.getElementById("v2HubFilters");
  if (n) {
    const a = e.filter(v2HubIsOn).length;
    const s = [
      { id: "all", name: "全部状态" },
      { id: "high", name: `高耗 ${e.filter((r) => r.cost === "high").length}` },
      { id: "on", name: `已启用 ${a}` },
      { id: "off", name: `已关闭 ${e.length - a}` }
    ];
    const o = s.map((r) => `<button type="button" data-hub-filter="${r.id}" class="${v2HubFilter === r.id ? "is-active" : ""}">${esc(r.name)}</button>`).join("");
    if (o !== __v2HubLastFiltersHtml) {
      __v2HubLastFiltersHtml = o;
      n.innerHTML = o;
    }
  }
}
function renderV2FeatureHub({ animate: e = false, force: t = false } = {}) {
  const n = document.getElementById("v2HubBody");
  if (!n) {
    renderSlangQuickSwitches();
    return;
  }
  v2HubBindToggles(n);
  const a = v2HubAllFeatures();
  const s = document.getElementById("v2HubTotal");
  if (s)
    s.textContent = String(a.length);
  if (!V2_HUB_CATS.some((l) => l.id === v2HubTab)) {
    v2HubTab = V2_HUB_CATS[0].id;
  }
  renderHubTabs(a);
  const o = JSON.stringify([v2HubTab, v2HubFilter, v2HubQuery, a.map((l) => [l.id, v2HubIsOn(l)])]);
  if (!e && !t && o === __v2HubLastBodySig && n.children.length > 0) {
    renderSlangQuickSwitches();
    return;
  }
  const r = V2_HUB_CATS.map((l) => {
    const u = a.filter((i) => i.cat === l.id);
    const d = u.filter(v2HubMatches);
    return { cat: l, inCat: u, shown: d };
  }).filter((l) => l.shown.length > 0);
  const c = JSON.stringify(r.map((l) => [l.cat.id, l.shown.map((u) => u.id)]));
  if (!e && !t && r.length > 0 && c === __v2HubLastStructSig) {
    const l = Array.from(n.querySelectorAll(".v2-hub-group"));
    if (l.length === r.length) {
      let u = true;
      for (let d = 0; d < r.length; d += 1) {
        const i = r[d];
        const g = l[d];
        const b = g.querySelector(".v2-hub-grid");
        if (!v2HubPatchFeatListInPlace(b, i.shown)) {
          u = false;
          break;
        }
        const h = g.querySelector(".v2-hub-group-count");
        if (h) {
          const v = i.inCat.filter(v2HubIsOn).length;
          const p = v === i.inCat.length;
          h.textContent = `${v} / ${i.inCat.length} 已启用`;
          h.title = `点击一键${p ? "关闭" : "开启"}本组全部 ${i.inCat.length} 项功能`;
        }
      }
      if (u) {
        __v2HubLastBodySig = o;
        renderSlangQuickSwitches();
        return;
      }
    }
  }
  __v2HubLastBodySig = o;
  __v2HubLastStructSig = c;
  v2HubStashWelcomeExtra();
  v2HubStashMessageMergeExtra();
  v2HubStashPreSleepExtra();
  v2HubStashRepeatChainExtra();
  const f = r.map(({ cat: l, inCat: u, shown: d }) => {
    const i = u.filter(v2HubIsOn).length;
    const g = i === u.length;
    return `<div class="v2-hub-group"><div class="v2-hub-group-head"><div><div class="v2-hub-group-title"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${l.icon}</svg>${esc(l.name)}</div><div class="v2-hub-group-desc">${esc(l.desc)}</div></div><button type="button" class="v2-hub-group-count" data-hub-group-toggle="${esc(l.id)}" title="点击一键${g ? "关闭" : "开启"}本组全部 ${u.length} 项功能">${i} / ${u.length} 已启用</button></div><div class="v2-hub-grid">${d.map(v2HubCardHtml).join("")}</div></div>`;
  }).join("");
  n.innerHTML = f || '<div class="v2-hub-empty">没有符合条件的功能</div>';
  v2HubMountWelcomeExtra(n);
  v2HubMountMessageMergeExtra(n);
  v2HubMountPreSleepExtra(n);
  v2HubMountRepeatChainExtra(n);
  renderSlangQuickSwitches();
  if (e) {
    const l = Array.from(n.querySelectorAll(".v2-hub-group-head, .v2-feat")).slice(0, 24);
    if (l.length > 0 && typeof window.staggerRevealCards === "function") {
      window.staggerRevealCards(l, { baseDelay: 12, stepMs: 24, maxDelay: 280, sortVisual: false });
    } else if (typeof window.animateSubPanel === "function") {
      window.animateSubPanel(n);
    }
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
  if (n === __v2HubLastSlangHtml && e.children.length > 0)
    return;
  __v2HubLastSlangHtml = n;
  e.innerHTML = n;
}
window.renderSlangQuickSwitches = renderSlangQuickSwitches;
window.syncV2HubSlangCfg = function e(t) {
  v2HubSlangCfg = t && typeof t === "object" ? { ...t } : {};
  renderV2FeatureHub();
};
renderSlangQuickSwitches();
async function v2HubToggleGroup(e, t) {
  const n = V2_HUB_CATS.find((c) => c.id === e);
  const a = v2HubAllFeatures();
  const s = a.filter((c) => c.cat === e);
  if (!s.length)
    return;
  const o = s.some((c) => !v2HubIsOn(c));
  const r = s.filter((c) => v2HubIsOn(c) !== o);
  if (!r.length)
    return;
  if (t)
    t.disabled = true;
  try {
    const c = {};
    const f = {};
    let l = false;
    let u = false;
    for (const i of r) {
      if (i.slang) {
        c[i.slang] = o;
        l = true;
      } else {
        v2HubMergeConfigPatch(f, i.body(o));
        u = true;
      }
    }
    if (l) {
      const i = await api("/api/slang/config", "POST", c);
      if (!i || !i.ok)
        throw new Error(i?.error || "黑话配置保存失败");
    }
    f.activePreset = "";
    let d = null;
    if (u) {
      const i = await api("/api/socialV2/config", "POST", f);
      if (!i || !i.ok)
        throw new Error(i?.error || "功能开关批量保存失败");
      d = i;
    } else if (l) {
      try {
        d = await api("/api/socialV2/config", "POST", { activePreset: "" });
      } catch {
        globalThis.noteFallback?.("social-v2:fallback:v2HubToggleGroup.api");
      }
    }
    for (const i of r) {
      if (i.slang) {
        v2HubSlangCfg = { ...v2HubSlangCfg || {}, [i.slang]: o };
        const g = document.getElementById({
          enabled: "slangEnabled",
          autoExtract: "slangAutoExtract",
          autoResearch: "slangAutoResearch",
          autoConfirm: "slangAutoConfirm",
          onlineLookup: "slangOnlineLookup"
        }[i.slang]);
        if (g)
          g.checked = o;
      } else {
        const g = i.input || document.getElementById(i.el);
        if (g)
          g.checked = o;
      }
    }
    updateV2PromptOverheadCard();
    renderV2FeatureHub({ force: true });
    syncV2PresetCards(typeof d?.config?.activePreset === "string" ? d.config.activePreset : "");
    showConsoleToast(`${o ? "✅ 已整组开启" : "⏸ 已整组关闭"}「${n?.name || e}」(${r.length} 项)${e === "tools" ? "（重启 AGY 后生效）" : ""}`);
  } catch (c) {
    showConsoleToast("❌ 整组切换失败：" + (c?.message ?? c));
  } finally {
    if (t)
      t.disabled = false;
  }
}
async function refreshV2HubSlangCfg() {
  try {
    const e = await api("/api/slang");
    v2HubSlangCfg = e?.config || {};
  } catch {
    v2HubSlangCfg = v2HubSlangCfg || {};
  }
  renderV2FeatureHub();
  updateV2PromptOverheadCard();
}
async function v2HubToggle(e, t) {
  if (t.__lgSaving)
    return;
  const n = t.checked;
  t.__lgSaving = true;
  const a = t.closest("label.v2-switch");
  const s = t.closest(".v2-feat");
  a?.classList.add("is-toggle-saving");
  if (a)
    a.title = n ? "点击关闭" : "点击开启";
  s?.classList.toggle("is-off", !n);
  t.setAttribute("aria-checked", String(n));
  try {
    let o;
    let r = null;
    if (e.slang) {
      o = await api("/api/slang/config", "POST", { [e.slang]: n });
      try {
        r = await api("/api/socialV2/config", "POST", { activePreset: "" });
      } catch {
        globalThis.noteFallback?.("social-v2:fallback:v2HubToggle.api");
      }
    } else {
      o = await api("/api/socialV2/config", "POST", { ...e.body(n), activePreset: "" });
      r = o;
    }
    if (!o || !o.ok)
      throw new Error(o?.error || "保存失败");
    if (e.slang) {
      v2HubSlangCfg = { ...v2HubSlangCfg || {}, [e.slang]: n };
      const c = document.getElementById({
        enabled: "slangEnabled",
        autoExtract: "slangAutoExtract",
        autoResearch: "slangAutoResearch",
        autoConfirm: "slangAutoConfirm",
        onlineLookup: "slangOnlineLookup"
      }[e.slang]);
      if (c)
        c.checked = n;
    } else {
      const c = e.input || document.getElementById(e.el);
      if (c)
        c.checked = n;
      if (n && (e.id === "voiceTts" || e.id === "voiceSpontaneous")) {
        for (const f of ["#v2TtsEnabled", "#v2TtsAllowSpeakTool", '#v2Tools [data-v2-tool="sendVoice"]']) {
          const l = document.querySelector(f);
          if (l) {
            l.checked = true;
            window.__lgToggleEngine?.syncInput?.(l);
          }
        }
        if (typeof syncTtsEnginePanels === "function")
          syncTtsEnginePanels();
      }
    }
    updateV2PromptOverheadCard();
    renderV2FeatureHub();
    syncV2PresetCards(typeof r?.config?.activePreset === "string" ? r.config.activePreset : "");
    showConsoleToast(`${n ? "✅ 已开启" : "⏸ 已关闭"}「${e.name}」${e.tool ? "（重启 AGY 后从工具清单生效）" : ""}`);
  } catch (o) {
    t.checked = !n;
    t.setAttribute("aria-checked", String(!n));
    if (a)
      a.title = !n ? "点击关闭" : "点击开启";
    s?.classList.toggle("is-off", n);
    window.__lgToggleEngine?.syncInput?.(t);
    showConsoleToast("❌ 切换失败：" + (o?.message ?? o));
  } finally {
    t.__lgSaving = false;
    a?.classList.remove("is-toggle-saving");
  }
}
document.getElementById("v2HubTabs")?.addEventListener("click", (e) => {
  const t = e.target.closest("[data-hub-tab]");
  if (!t || t.dataset.hubTab === v2HubTab)
    return;
  v2HubTab = t.dataset.hubTab;
  renderV2FeatureHub({ animate: true });
});
