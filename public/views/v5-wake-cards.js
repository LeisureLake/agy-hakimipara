function bindWakeCardActions(s, l, c) {
  s.querySelectorAll("[data-wake-toggle-fold]").forEach((o) => {
    const e = () => {
      const t = o.dataset.wakeToggleFold;
      if (!t)
        return;
      const a = o.closest("[data-wake-card-key]")?.querySelector("[data-wake-detail-body]");
      const n = o.querySelector("[data-wake-fold-arrow]");
      const r = !__v2WakeExpandedKeys.has(t);
      if (r)
        __v2WakeExpandedKeys.add(t);
      else
        __v2WakeExpandedKeys.delete(t);
      o.setAttribute("aria-expanded", r ? "true" : "false");
      if (a)
        a.hidden = !r;
      if (n)
        n.textContent = r ? "▾" : "▸";
      if (l)
        l.textContent = c.length > 0 && c.every((d) => __v2WakeExpandedKeys.has(d.key)) ? "全部收起" : "全部展开";
    };
    o.addEventListener("click", e);
    o.addEventListener("keydown", (t) => {
      if (t.key === "Enter" || t.key === " ") {
        t.preventDefault();
        e();
      }
    });
  });
  s.querySelectorAll("[data-wake-model-select]").forEach((o) => {
    o.addEventListener("change", async () => {
      const e = o.dataset.wakeModelSelect;
      const t = String(o.value || "__inherit__").trim();
      const a = o.dataset.prevModel || "__inherit__";
      const n = Array.from(s.querySelectorAll("[data-wake-effort-select]")).find((r) => r.dataset.wakeEffortSelect === e);
      o.disabled = true;
      if (n)
        n.disabled = true;
      try {
        if (t === "__inherit__") {
          await saveSessionModelOverride(e, { inherit: true });
          showConsoleToast(`✅ 已将 ${e} 恢复跟随全局默认模型`);
        } else {
          const r = n?.value || msGlobalModelState?.effort || "medium";
          const d = typeof resolveModelFamilyRoute === "function" ? resolveModelFamilyRoute(t, r) : { modelId: t, effort: r };
          await saveSessionModelOverride(e, { model: d.modelId, effort: d.effort });
          showConsoleToast(`✅ 已将 ${e} 模型切换为 ${d.modelId} (${d.effort})`);
        }
      } catch (r) {
        o.value = a;
        showConsoleToast("❌ 模型切换失败：" + (r?.message || r));
        void renderV2WakeMonitor();
      }
    });
  });
  s.querySelectorAll("[data-wake-effort-select]").forEach((o) => {
    o.addEventListener("change", async () => {
      const e = o.dataset.wakeEffortSelect;
      const t = String(o.value || "medium").trim().toLowerCase();
      const a = o.dataset.prevEffort || "medium";
      const n = Array.from(s.querySelectorAll("[data-wake-model-select]")).find((d) => d.dataset.wakeModelSelect === e);
      const r = String(n?.value || "").trim();
      if (!r || r === "__inherit__")
        return;
      o.disabled = true;
      if (n)
        n.disabled = true;
      try {
        const d = typeof resolveModelFamilyRoute === "function" ? resolveModelFamilyRoute(r, t) : { modelId: r, effort: t };
        await saveSessionModelOverride(e, { model: d.modelId, effort: d.effort });
        showConsoleToast(`✅ 已将 ${e} 思考强度设为 ${d.effort}`);
      } catch (d) {
        o.value = a;
        showConsoleToast("❌ 思考强度切换失败：" + (d?.message || d));
        void renderV2WakeMonitor();
      }
    });
  });
  bindWakePresetsAndDetails(s);
}
function bindWakeGroupSettings(s) {
  upgradeLgGlassSliders(s);
  const l = /* @__PURE__ */ new Map();
  const c = async (e) => {
    const t = Array.from(s.querySelectorAll("[data-group-prob-slider]")).find((i) => i.dataset.groupProbSlider === e);
    const a = Array.from(s.querySelectorAll("[data-group-hour-input]")).find((i) => i.dataset.groupHourInput === e);
    const n = Array.from(s.querySelectorAll("[data-group-save-status]")).find((i) => i.dataset.groupSaveStatus === e);
    const r = Array.from(s.querySelectorAll("[data-group-save-wake]")).find((i) => i.dataset.groupSaveWake === e);
    const d = Number((Math.max(0, Math.min(30, Number(t?.value) || 0)) / 100).toFixed(2));
    const f = a?.value?.trim() || "";
    const u = f === "" ? 0 : Math.min(200, Math.max(0, Math.round(Number(f) || 0)));
    if (r)
      r.disabled = true;
    if (n)
      n.textContent = "保存中…";
    try {
      const i = await api("/api/socialV2/wake-config", "POST", {
        key: e,
        config: {
          mode: "diving",
          maxWakePerHour: u,
          triggers: {
            anyMessage: false,
            probability: d,
            atMention: true,
            nameMention: true,
            poke: true,
            question: false
          }
        }
      });
      if (i && i.ok) {
        if (n)
          n.textContent = "✅ 已保存";
        showConsoleToast(`✅ 已自动保存 ${e} 独立频率（${Math.round(d * 100)}%${u > 0 ? `，上限 ${u} 次/时` : "，上限跟随全局"}）`);
        void renderV2WakeMonitor();
      } else {
        if (n)
          n.textContent = "❌ 失败";
        showConsoleToast("❌ 保存失败：" + (i?.error || "未知错误"));
      }
    } finally {
      if (r)
        r.disabled = false;
    }
  };
  const o = (e, t = 280) => {
    const a = l.get(e);
    if (a)
      clearTimeout(a);
    l.set(e, setTimeout(() => {
      l.delete(e);
      void c(e);
    }, t));
  };
  s.querySelectorAll("[data-group-prob-slider]").forEach((e) => {
    setLgSliderPct(e);
    e.addEventListener("input", () => {
      setLgSliderPct(e);
      const t = Array.from(s.querySelectorAll("[data-group-prob-label]")).find((a) => a.dataset.groupProbLabel === e.dataset.groupProbSlider);
      if (t)
        t.textContent = `${e.value}%`;
    });
    e.addEventListener("change", () => o(e.dataset.groupProbSlider, 260));
  });
  s.querySelectorAll("[data-group-hour-input]").forEach((e) => {
    e.addEventListener("change", () => o(e.dataset.groupHourInput, 260));
  });
  s.querySelectorAll("[data-group-save-wake]").forEach((e) => {
    e.addEventListener("click", () => {
      const t = e.dataset.groupSaveWake;
      const a = l.get(t);
      if (a) {
        clearTimeout(a);
        l.delete(t);
      }
      void c(t);
    });
  });
  s.querySelectorAll("[data-wake-reset-diving]").forEach((e) => {
    e.addEventListener("click", async () => {
      const t = e.dataset.wakeResetDiving;
      const a = Number(e.dataset.wakeProb ?? 0.05) || 0;
      const n = await api("/api/socialV2/wake-config", "POST", {
        key: t,
        config: {
          mode: "diving",
          triggers: {
            anyMessage: false,
            probability: a,
            atMention: true,
            nameMention: true,
            poke: true,
            question: false
          }
        }
      });
      if (n && n.ok) {
        showConsoleToast(`🌙 已将 ${t} 强制切回省流潜水（概率 ${Math.round(a * 100)}%）`);
        void renderV2WakeMonitor();
      } else {
        showConsoleToast("❌ 操作失败：" + (n?.error || "未知错误"));
      }
    });
  });
  s.querySelectorAll("[data-wake-reset-quota]").forEach((e) => {
    e.addEventListener("click", async () => {
      const t = e.dataset.wakeResetQuota;
      const a = await api("/api/socialV2/wake-quota-reset", "POST", { key: t });
      if (a && a.ok) {
        showConsoleToast(`↻ 已清零 ${t} 本小时唤醒计数`);
        void renderV2WakeMonitor();
      } else {
        showConsoleToast("❌ 清零失败：" + (a?.error || "未知错误"));
      }
    });
  });
}
