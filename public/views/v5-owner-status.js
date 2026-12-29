const ownerProactiveStatusApi = "/api/socialV2/owner-proactive/status";
const ownerProactiveActionApi = "/api/socialV2/owner-proactive/action";
let ownerProactivePageVersion = 0;
let ownerProactiveLastStatus = null;
let ownerProactiveTickTimer = null;
let ownerProactivePollTimer = null;
let ownerProactiveFormHydrated = false;
function fillOwnerSchedule(e) {
  try {
    const r = document.getElementById("v2OpTierList");
    const t = document.getElementById("v2OpSlotList");
    if (r) {
      const i = [
        ["high", "高档"],
        ["mid", "中档"],
        ["low", "低档"]
      ];
      r.innerHTML = i.map(([n, l]) => {
        const u = e.tiers?.[n] || {};
        const s = Math.max(1, Math.round((Number(u.minMs) || 6e4) / 6e4));
        const m = Math.max(s, Math.round((Number(u.maxMs) || s * 6e4) / 6e4));
        return `<div class="v2-op-tier-row" data-op-tier="${n}"><strong>${esc(u.label || l)}</strong><label class="v2-op-inline-field"><span>最小间隔(分)</span><input type="number" data-tier-field="minMin" min="1" max="720" value="${s}"></label><label class="v2-op-inline-field"><span>最大间隔(分)</span><input type="number" data-tier-field="maxMin" min="1" max="720" value="${m}"></label></div>`;
      }).join("");
    }
    if (t) {
      const i = Array.isArray(e.slots) ? e.slots : [];
      t.innerHTML = i.map((n, l) => {
        const u = [
          ["sleep", "休眠"],
          ["low", "低档"],
          ["mid", "中档"],
          ["high", "高档"]
        ].map(([s, m]) => `<option value="${s}"${n.tier === s ? " selected" : ""}>${m}</option>`).join("");
        return `<div class="v2-op-slot-row" data-op-slot="${l}"><label class="v2-op-inline-field"><span>时段 ${l + 1} 名称</span><input type="text" data-slot-field="name" value="${esc(n.name || "")}"></label><label class="v2-op-inline-field"><span>开始(时)</span><input type="number" data-slot-field="startHour" min="0" max="23" value="${Number(n.startHour) || 0}"></label><label class="v2-op-inline-field"><span>结束(时)</span><input type="number" data-slot-field="endHour" min="0" max="24" value="${Number(n.endHour) || 0}"></label><label class="v2-op-inline-field"><span>权重档位</span><select data-slot-field="tier">${u}</select></label></div>`;
      }).join("");
    }
    const o = document.getElementById("v2OpAllowBotAdjust");
    if (o)
      o.checked = e.allowBotAdjustSlots !== false;
    const a = (i, n) => {
      const l = document.getElementById(i);
      if (l)
        l.value = String(n);
    };
    a("v2OpPreferredPlatform", e.preferredPlatform || "last_active");
    a("v2OpAlarmLowRepeatMin", e.alarms?.lowRepeatMin ?? 20);
    a("v2OpAlarmMidRepeatMin", e.alarms?.midRepeatMin ?? 15);
    a("v2OpAlarmHighDelayMin", e.alarms?.highDelayMin ?? 30);
    a("v2OpAlarmHighRepeatMin", e.alarms?.highRepeatMin ?? 10);
    a("v2OpAlarmMaxNag", e.alarms?.maxNagCount ?? 3);
    a("v2OpCooldownMin", Math.round((Number(e.cooldownMs) || 0) / 6e4));
    a("v2OpSleepAlarmHours", e.sleepAlarmHours ?? 6);
    a("v2OpDaytimeUnlockHours", e.daytimeUnlockHours ?? 2);
    a("v2OpDaytimeUnlockTier", e.daytimeUnlockTier || "low");
    a("v2OpMaxUnanswered", e.maxUnanswered ?? 2);
  } finally {
    if (typeof window !== "undefined")
      window.__opHydratingForm = false;
  }
}
function collectOwnerProactiveScheduleFromForm() {
  const e = ownerProactiveLastStatus?.schedule || {};
  const r = { ...e.tiers || {}, sleep: { label: "休眠", minMs: 0, maxMs: 0 } };
  document.querySelectorAll("#v2OpTierList [data-op-tier]").forEach((o) => {
    const a = o.dataset.opTier;
    const i = a === "high" ? 75 : a === "low" ? 180 : 120;
    const n = Math.max(1, Number(o.querySelector('[data-tier-field="minMin"]')?.value) || i);
    const l = Math.max(n, Number(o.querySelector('[data-tier-field="maxMin"]')?.value) || n);
    r[a] = {
      label: e.tiers?.[a]?.label || (a === "high" ? "高档" : a === "low" ? "低档" : "中档"),
      minMs: Math.round(n * 6e4),
      maxMs: Math.round(l * 6e4)
    };
  });
  const t = [];
  document.querySelectorAll("#v2OpSlotList [data-op-slot]").forEach((o) => {
    t.push({
      name: String(o.querySelector('[data-slot-field="name"]')?.value || "").trim() || "自定义时段",
      startHour: Math.min(23, Math.max(0, Math.round(Number(o.querySelector('[data-slot-field="startHour"]')?.value) || 0))),
      endHour: Math.min(24, Math.max(0, Math.round(Number(o.querySelector('[data-slot-field="endHour"]')?.value) || 0))),
      tier: o.querySelector('[data-slot-field="tier"]')?.value || "mid"
    });
  });
  return {
    preferredPlatform: document.getElementById("v2OpPreferredPlatform")?.value || e.preferredPlatform || "last_active",
    allowBotAdjustSlots: document.getElementById("v2OpAllowBotAdjust")?.checked !== false,
    cooldownMs: Math.max(0, Math.round((Number(document.getElementById("v2OpCooldownMin")?.value) || 0) * 6e4)),
    sleepAlarmHours: Math.max(0.5, Number(document.getElementById("v2OpSleepAlarmHours")?.value) || 6),
    daytimeUnlockHours: Math.max(0.5, Number(document.getElementById("v2OpDaytimeUnlockHours")?.value) || 2),
    daytimeUnlockTier: document.getElementById("v2OpDaytimeUnlockTier")?.value || "low",
    maxUnanswered: Math.max(1, Math.round(Number(document.getElementById("v2OpMaxUnanswered")?.value) || 2)),
    goodnightKeywords: e.goodnightKeywords,
    alarms: {
      lowRepeatMin: Math.max(1, Math.round(Number(document.getElementById("v2OpAlarmLowRepeatMin")?.value) || 20)),
      midRepeatMin: Math.max(1, Math.round(Number(document.getElementById("v2OpAlarmMidRepeatMin")?.value) || 15)),
      highDelayMin: Math.max(1, Math.round(Number(document.getElementById("v2OpAlarmHighDelayMin")?.value) || 30)),
      highRepeatMin: Math.max(1, Math.round(Number(document.getElementById("v2OpAlarmHighRepeatMin")?.value) || 10)),
      maxNagCount: Math.max(1, Math.round(Number(document.getElementById("v2OpAlarmMaxNag")?.value) || 3))
    },
    tiers: r,
    slots: t
  };
}
function stopOwnerProactiveTimers() {
  if (ownerProactiveTickTimer) {
    clearInterval(ownerProactiveTickTimer);
    ownerProactiveTickTimer = null;
  }
  if (window.HakimiPollScheduler && typeof window.HakimiPollScheduler.unregister === "function") {
    window.HakimiPollScheduler.unregister("owner-proactive-status");
  }
  if (ownerProactivePollTimer) {
    clearInterval(ownerProactivePollTimer);
    ownerProactivePollTimer = null;
  }
}
async function fetchOwnerProactiveStatus({ hydrateForm: e = false, version: r = ownerProactivePageVersion } = {}) {
  const t = await api(ownerProactiveStatusApi);
  if (r !== ownerProactivePageVersion)
    return null;
  if (!t?.ok)
    throw new Error(t?.error || "读取状态失败");
  ownerProactiveLastStatus = t;
  renderOwnerProactiveLiveCards(t);
  if (e || !ownerProactiveFormHydrated) {
    hydrateOwnerProactiveForm(t.schedule);
    ownerProactiveFormHydrated = true;
  }
  return t;
}
async function openOwnerProactivePage({ focusSection: e = "owner" } = {}) {
  const r = ++ownerProactivePageVersion;
  const t = ++friendProactivePageVersion;
  ownerProactiveFormHydrated = false;
  const o = document.getElementById("v2FeatureHub");
  const a = document.getElementById("v2GroupProactivePage");
  const i = document.getElementById("v2MusicConfigPage");
  const n = document.getElementById("v2OwnerProactivePage");
  if (!o || !n)
    return;
  if (a)
    a.hidden = true;
  if (i)
    i.hidden = true;
  o.hidden = true;
  n.hidden = false;
  const l = document.getElementById("v2OpOwnerDropdown");
  const u = document.getElementById("v2OpFriendDropdown");
  if (e === "friend") {
    if (u)
      u.open = true;
    if (l)
      l.open = false;
  } else {
    if (l)
      l.open = true;
  }
  document.getElementById("v2OwnerProactiveBack")?.focus({ preventScroll: true });
  window.animateSubPanel?.(n);
  stopOwnerProactiveTimers();
  void fetchFriendProactivePage(t).catch((d) => {
    const c = document.getElementById("v2FpStatus");
    if (t === friendProactivePageVersion && c) {
      c.textContent = "读取失败：" + (d?.message ?? d);
    }
  });
  try {
    await fetchOwnerProactiveStatus({ hydrateForm: true, version: r });
  } catch (d) {
    const c = document.getElementById("v2OpStatusHint");
    if (c)
      c.textContent = "读取状态失败：" + (d?.message ?? d);
  }
  if (r !== ownerProactivePageVersion)
    return;
  let s = false;
  const m = () => canPollOwnerProactive(n);
  ownerProactiveTickTimer = setInterval(() => {
    if (ownerProactiveLastStatus && m())
      renderOwnerProactiveLiveCards(ownerProactiveLastStatus);
  }, 1e3);
  const p = () => {
    if (!m() || s)
      return;
    s = true;
    return Promise.resolve(fetchOwnerProactiveStatus({ hydrateForm: false, version: r })).catch((d) => {
      if (d?.name !== "AbortError")
        globalThis.noteFallback?.("v5-owner-status:poll:proactiveStatus");
    }).finally(() => {
      s = false;
    });
  };
  if (window.HakimiPollScheduler && typeof window.HakimiPollScheduler.register === "function") {
    window.HakimiPollScheduler.register("owner-proactive-status", p, {
      intervalMs: 5e3,
      pages: ["social-v2", "v2"],
      immediate: false
    });
  } else {
    ownerProactivePollTimer = setInterval(p, 5e3);
  }
}
function closeOwnerProactivePage(e = true) {
  ++ownerProactivePageVersion;
  stopOwnerProactiveTimers();
  const r = document.getElementById("v2OwnerProactivePage");
  const t = document.getElementById("v2FeatureHub");
  if (r)
    r.hidden = true;
  if (t)
    t.hidden = false;
  if (e && t) {
    renderV2FeatureHub();
    window.animateSubPanel?.(t);
    t.querySelector("[data-open-proactive-owner]")?.focus({ preventScroll: true });
  }
}
