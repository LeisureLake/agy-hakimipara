(function s() {
  const e = document.getElementById("v2MainTabs");
  if (!e)
    return;
  e.addEventListener("click", (a) => {
    const o = a.target.closest("[data-v2-main-tab]");
    if (o)
      setV2MainTab(o.dataset.v2MainTab);
  });
  const i = mountLiquidSegmented(e, {
    itemSelector: "[data-v2-main-tab]",
    activeClass: "is-active",
    onPick: (a) => setV2MainTab(a.dataset.v2MainTab)
  });
  setV2MainTab(currentV2MainTab || "wake", { animate: false });
  if (i)
    requestAnimationFrame(() => i.sync({ immediate: true }));
})();
(function s() {
  const e = document.getElementById("personaMainTabs");
  if (!e || e.__lgSeg)
    return;
  const i = mountLiquidSegmented(e, {
    itemSelector: "[data-persona-tab]",
    activeClass: "is-active",
    onPick: (a) => {
      if (typeof setPersonaMainTab === "function")
        setPersonaMainTab(a.dataset.personaTab);
    }
  });
  if (i)
    requestAnimationFrame(() => i.sync({ immediate: true }));
})();
(function s() {
  const e = document.getElementById("slangMainTabs");
  if (!e || e.__lgSeg)
    return;
  const i = mountLiquidSegmented(e, {
    itemSelector: "[data-slang-tab]",
    activeClass: "is-active",
    onPick: (a) => {
      if (typeof setSlangTab === "function")
        setSlangTab(a.dataset.slangTab);
    }
  });
  if (i)
    requestAnimationFrame(() => i.sync({ immediate: true }));
})();
var currentV2AddonTab = globalThis.currentV2AddonTab || "section-v2-factcheck";
function setV2AddonTab(s, { animate: e = true } = {}) {
  const i = [
    "section-v2-factcheck",
    "section-v2-qzone",
    "section-v2-trpg",
    "section-v2-tabletop",
    "section-v2-idiom"
  ];
  const a = i.includes(s) ? s : "section-v2-factcheck";
  currentV2AddonTab = a;
  const o = document.getElementById("v2AddonsSubTabs");
  if (o) {
    o.querySelectorAll("[data-v2-addon-tab]").forEach((n) => {
      const r = n.dataset.v2AddonTab === a;
      n.classList.toggle("is-active", r);
      n.setAttribute("aria-selected", String(r));
    });
    o.__lgSeg?.sync?.({ immediate: !e });
  }
  const t = typeof currentConsolePage === "string" && currentConsolePage === "social-v2" && currentV2MainTab === "addons";
  for (const n of i) {
    const r = document.getElementById(n);
    if (r)
      r.hidden = !(t && n === a);
  }
  if (t && a === "section-v2-qzone" && typeof loadQzoneStatus === "function")
    void loadQzoneStatus({ fillForm: true });
}
window.setV2AddonTab = setV2AddonTab;
document.getElementById("v2AddonsSubTabs")?.addEventListener("click", (s) => {
  const e = s.target?.closest?.("[data-v2-addon-tab]");
  if (!e)
    return;
  setV2AddonTab(e.dataset.v2AddonTab);
});
(function s() {
  document.querySelectorAll(".page-jump-nav").forEach((e) => {
    if (!e || e.__lgSeg)
      return;
    const i = e.dataset.page || "";
    const a = (t, { animate: n = true } = {}) => {
      const r = t?.dataset?.jumpTarget || "";
      if (!r)
        return;
      if (i === "onboarding") {
        if (typeof window.setOnboardingSubTab === "function")
          window.setOnboardingSubTab(r);
        return;
      }
      applyPageSubTab(i, r, { animate: n });
    };
    e.addEventListener("click", (t) => {
      const n = t.target?.closest?.("[data-jump-target]");
      if (n)
        a(n, { animate: true });
    });
    const o = mountLiquidSegmented(e, {
      itemSelector: "[data-jump-target]",
      activeClass: "is-active",
      onPick: (t) => a(t, { animate: true })
    });
    if (o)
      requestAnimationFrame(() => o.sync({ immediate: true }));
  });
})();
(function s() {
  const e = document.getElementById("memMainTabs");
  if (!e || e.__lgSeg)
    return;
  const i = mountLiquidSegmented(e, {
    itemSelector: ":scope > [data-mem-top], :scope > [data-mem-more]",
    activeClass: "is-active",
    onPick: (a) => {
      if (a?.dataset?.memMore) {
        if (typeof window.toggleMemMoreMenu === "function")
          window.toggleMemMoreMenu(true);
        return;
      }
      if (typeof setMemTopTab === "function")
        setMemTopTab(a.dataset.memTop);
    }
  });
  if (i)
    requestAnimationFrame(() => i.sync({ immediate: true }));
})();
window.mountLiquidSegmented = mountLiquidSegmented;
(function s() {
  const e = document.getElementById("obModeTabs");
  if (!e || e.__lgSeg)
    return;
  const i = mountLiquidSegmented(e, {
    itemSelector: "[data-ob-mode]",
    activeClass: "is-active",
    onPick: (a) => {
      if (typeof syncObModeVisibility === "function") {
        syncObModeVisibility(a.dataset.obMode, { animate: true });
      }
    }
  });
  if (i)
    requestAnimationFrame(() => i.sync({ immediate: true }));
})();
(function s() {
  const e = document.getElementById("liveViewModeGroup");
  if (e && !e.__lgSeg) {
    const t = mountLiquidSegmented(e, {
      itemSelector: "[data-live-mode]",
      activeClass: "is-active",
      onPick: (n) => {
        if (typeof window.setLiveViewMode === "function")
          window.setLiveViewMode(n.dataset.liveMode);
      }
    });
    if (t)
      requestAnimationFrame(() => t.sync({ immediate: true }));
  }
  const i = document.getElementById("v2OpTabs");
  if (i && !i.__lgSeg) {
    const t = mountLiquidSegmented(i, {
      itemSelector: "[data-op-tab]",
      activeClass: "is-active",
      onPick: (n) => setOwnerProactiveSubTab(n.dataset.opTab)
    });
    if (t)
      requestAnimationFrame(() => t.sync({ immediate: true }));
  }
  if (typeof window.ensureSessLiquidTabs === "function") {
    window.ensureSessLiquidTabs();
  }
  document.querySelectorAll("#usageChartControls .lg-tag-seg").forEach((t) => {
    if (!t || t.__lgSeg)
      return;
    const n = mountLiquidSegmented(t, {
      itemSelector: ".tag",
      activeClass: "active",
      onPick: (r) => {
        if (r && !r.classList.contains("active"))
          r.click();
      }
    });
    if (n)
      requestAnimationFrame(() => n.sync({ immediate: true }));
  });
  const a = document.getElementById("petFloatSizeGroup");
  if (a && !a.__lgSeg) {
    const t = mountLiquidSegmented(a, {
      itemSelector: "[data-pet-size]",
      activeClass: "is-active",
      onPick: (n) => {
        if (n && !n.classList.contains("is-active"))
          n.click();
      }
    });
    if (t)
      requestAnimationFrame(() => t.sync({ immediate: true }));
  }
  const o = document.getElementById("wpKindTabs");
  if (o && !o.__lgSeg) {
    const t = mountLiquidSegmented(o, {
      itemSelector: "[data-wp-kind]",
      activeClass: "is-active",
      onPick: (n) => {
        if (n && !n.classList.contains("is-active"))
          n.click();
      }
    });
    if (t)
      requestAnimationFrame(() => t.sync({ immediate: true }));
  }
})();
document.getElementById("v2StickerSendProb")?.addEventListener("input", function() {
  const s = Number(this.value);
  const e = Number.isFinite(s) ? Math.min(1, Math.max(0, s)) : 1;
  const i = document.getElementById("v2StickerProbSlider");
  if (i)
    i.value = String(Math.round(e * 100));
  if (typeof syncWakeSliderLabels === "function")
    syncWakeSliderLabels();
  if (typeof updateV2PromptOverheadCard === "function")
    updateV2PromptOverheadCard();
});
const V2_REPLY_SPEED_PRESETS = {
  instant: {
    label: "⚡ 极速秒回",
    summary: "私聊合并 0.5s / 群聊 0.8s · 条间 0.35~0.75s · 0 长停顿 · 首条即返",
    wake: { messageMergeWaitMs: 800, privateMessageMergeWaitMs: 500 },
    send: {
      burstIntervalMinMs: 350,
      burstIntervalMaxMs: 750,
      longGapProbability: 0,
      gapBaseMs: 300,
      gapPerCharMs: 10,
      stickerGapMs: 200,
      fastReturnAfterFirst: true
    }
  },
  snappy: {
    label: "💬 轻快自然",
    summary: "私聊合并 0.6s / 群聊 1.2s · 条间 0.4~0.9s · 0 长停顿 · 首条即返",
    wake: { messageMergeWaitMs: 1200, privateMessageMergeWaitMs: 600 },
    send: {
      burstIntervalMinMs: 400,
      burstIntervalMaxMs: 900,
      longGapProbability: 0,
      gapBaseMs: 380,
      gapPerCharMs: 12,
      stickerGapMs: 240,
      fastReturnAfterFirst: true
    }
  },
  realistic: {
    label: "🐢 拟真慢打",
    summary: "合并 2.0s · 条间 1.0~2.8s · 15% 长停顿 · 全发完返回",
    wake: { messageMergeWaitMs: 2e3, privateMessageMergeWaitMs: 1500 },
    send: {
      burstIntervalMinMs: 1e3,
      burstIntervalMaxMs: 2800,
      longGapProbability: 0.15,
      gapBaseMs: 800,
      gapPerCharMs: 20,
      stickerGapMs: 800,
      fastReturnAfterFirst: false
    }
  }
};
function ensureV2SpeedPillsSegmented() {
  const s = document.getElementById("v2SpeedPills");
  if (!s)
    return null;
  if (!s.__lgSeg && typeof mountLiquidSegmented === "function") {
    mountLiquidSegmented(s, {
      itemSelector: "[data-v2-speed-preset]",
      activeClass: "is-active",
      onPick: (e) => {
        if (e && !e.classList.contains("is-active"))
          e.click();
      }
    });
  }
  return s;
}
function syncV2ReplySpeedPills(s = {}, e = {}) {
  const i = Number(e.longGapProbability ?? 0);
  const a = Number(e.burstIntervalMaxMs ?? 750);
  const o = Number(s.messageMergeWaitMs ?? 2e3);
  let t = "";
  if (i <= 0.01 && a <= 780 && o <= 900)
    t = "instant";
  else if (i <= 0.01 && a <= 1e3)
    t = "snappy";
  else if (i >= 0.1 || a >= 2e3)
    t = "realistic";
  document.querySelectorAll("[data-v2-speed-preset]").forEach((c) => {
    const d = c.dataset.v2SpeedPreset === t;
    c.classList.toggle("is-active", d);
    c.setAttribute("aria-selected", String(d));
    c.setAttribute("aria-pressed", String(d));
  });
  const n = document.getElementById("v2ReplySpeedNote");
  if (n && t && V2_REPLY_SPEED_PRESETS[t]) {
    n.textContent = `当前生效：${V2_REPLY_SPEED_PRESETS[t].summary}`;
  }
  const r = ensureV2SpeedPillsSegmented();
  if (r?.__lgSeg) {
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => r.__lgSeg?.sync?.({ immediate: false }));
    } else {
      r.__lgSeg.sync({ immediate: false });
    }
  }
}
let v2SpeedPresetApplying = false;
ensureV2SpeedPillsSegmented();
document.getElementById("v2ReplySpeedBar")?.addEventListener("click", async (s) => {
  const e = s.target?.closest?.("[data-v2-speed-preset]");
  if (!e || v2SpeedPresetApplying)
    return;
  const i = e.dataset.v2SpeedPreset;
  const a = V2_REPLY_SPEED_PRESETS[i];
  if (!a)
    return;
  v2SpeedPresetApplying = true;
  document.querySelectorAll("[data-v2-speed-preset]").forEach((t) => {
    const n = t === e;
    t.classList.toggle("is-active", n);
    t.setAttribute("aria-selected", String(n));
    t.setAttribute("aria-pressed", String(n));
  });
  ensureV2SpeedPillsSegmented()?.__lgSeg?.sync?.();
  const o = document.getElementById("v2ReplySpeedNote");
  if (o)
    o.textContent = `当前生效：${a.summary}`;
  try {
    const t = await api("/api/socialV2/config", "POST", {
      wake: a.wake,
      send: a.send
    });
    if (!t?.ok)
      throw new Error(t?.error || "保存失败");
    await loadV2Config({ preserveFocused: true });
    showConsoleToast(`✅ 已切换至「${a.label}」：${a.summary}`);
  } catch (t) {
    await loadV2Config({ preserveFocused: true });
    showConsoleToast("❌ 切换速度档位失败：" + (t?.message ?? t));
  } finally {
    v2SpeedPresetApplying = false;
  }
});
