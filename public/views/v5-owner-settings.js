document.getElementById("v2OwnerProactiveBack")?.addEventListener("click", () => closeOwnerProactivePage());
document.getElementById("v2OpRefreshBtn")?.addEventListener("click", async () => {
  try {
    await fetchOwnerProactiveStatus({ hydrateForm: true });
    showConsoleToast("✅ 已刷新作息与闹钟状态");
  } catch (t) {
    showConsoleToast("❌ 刷新失败：" + (t?.message ?? t));
  }
});
document.getElementById("v2OpPreferredPlatform")?.addEventListener("change", async (t) => {
  const e = t.target.value || "last_active";
  try {
    const a = await api("/api/socialV2/config", "POST", { proactive: { ownerSchedule: { preferredPlatform: e } } });
    if (!a?.ok)
      throw new Error(a?.error || "保存失败");
    await fetchOwnerProactiveStatus({ hydrateForm: false });
    showConsoleToast("已更新主动关怀首选平台");
  } catch (a) {
    showConsoleToast("首选平台保存失败：" + (a?.message ?? a));
  }
});
function setOwnerProactiveSubTab(t) {
  document.querySelectorAll("#v2OpTabs [data-op-tab]").forEach((e) => {
    const a = e.dataset.opTab === t;
    e.classList.toggle("is-active", a);
    e.setAttribute("aria-selected", String(a));
  });
  document.querySelectorAll("#v2OwnerProactivePage [data-op-panel]").forEach((e) => {
    e.hidden = e.dataset.opPanel !== t;
  });
  document.getElementById("v2OpTabs")?.__lgSeg?.sync?.();
}
document.getElementById("v2OpTabs")?.addEventListener("click", (t) => {
  const e = t.target?.closest?.("[data-op-tab]");
  if (!e)
    return;
  setOwnerProactiveSubTab(e.dataset.opTab);
});
let __opAutoSaveTimer = null;
async function saveOwnerProactiveScheduleFromUi({ silentToast: t = false } = {}) {
  const e = document.getElementById("v2OpSaveMsg");
  const a = document.getElementById("v2OpAlarmSaveMsg");
  const i = t ? "自动保存中…" : "保存中…";
  if (e)
    e.textContent = i;
  if (a)
    a.textContent = i;
  try {
    const n = collectOwnerProactiveScheduleFromForm();
    const r = await api("/api/socialV2/config", "POST", { proactive: { ownerSchedule: n } });
    if (!r?.ok)
      throw new Error(r?.error || "保存失败");
    const o = await fetchOwnerProactiveStatus({ hydrateForm: !t });
    const c = o?.coverage && !o.coverage.ok ? "（注意：24小时时段存在漏配或重叠，请查看上方黄字提示）" : "";
    const s = `✅ 已自动保存并立即重排${c}`;
    if (e)
      e.textContent = s;
    if (a)
      a.textContent = s;
    if (typeof window !== "undefined" && window.__lgAppleMotion?.showAutoSaveWhisper) {
      window.__lgAppleMotion.showAutoSaveWhisper("section-social-v2");
    }
    if (!t || c) {
      showConsoleToast(c ? "⚠️ 已保存，但 6 时段存在漏配或重叠" : "✅ 配置已保存并立即生效");
    }
  } catch (n) {
    const r = "❌ 保存失败：" + (n?.message ?? n);
    if (e)
      e.textContent = r;
    if (a)
      a.textContent = r;
    showConsoleToast(r);
  }
}
document.getElementById("v2OwnerProactivePage")?.addEventListener("change", (t) => {
  if (typeof window !== "undefined" && (window.__opHydratingForm || window.__v2HydratingForm))
    return;
  const e = t?.target;
  if (!e || !e.matches || !e.matches("input,select,textarea"))
    return;
  if (e.id === "v2OpMasterSwitch" || e.id === "v2OpPreferredPlatform")
    return;
  if (__opAutoSaveTimer)
    clearTimeout(__opAutoSaveTimer);
  __opAutoSaveTimer = setTimeout(() => {
    __opAutoSaveTimer = null;
    void saveOwnerProactiveScheduleFromUi({ silentToast: true });
  }, 360);
});
document.getElementById("v2OpResetDefaultBtn")?.addEventListener("click", async () => {
  if (!await uiConfirm("确定恢复默认 6 时段作息权重与三档闹钟设置？"))
    return;
  try {
    const t = await api(ownerProactiveActionApi, "POST", { action: "reset_default_schedule" });
    if (!t?.ok)
      throw new Error(t?.error || "恢复失败");
    if (t.status) {
      ownerProactiveLastStatus = t.status;
      renderOwnerProactiveLiveCards(t.status);
      hydrateOwnerProactiveForm(t.status.schedule);
    } else {
      await fetchOwnerProactiveStatus({ hydrateForm: true });
    }
    showConsoleToast("✅ 已恢复默认作息与闹钟设置");
  } catch (t) {
    showConsoleToast("❌ 恢复默认失败：" + (t?.message ?? t));
  }
});
document.getElementById("v2OwnerProactivePage")?.addEventListener("click", async (t) => {
  if (t.target?.closest?.("[data-op-save]")) {
    void saveOwnerProactiveScheduleFromUi();
    return;
  }
  const e = t.target?.closest?.("[data-op-cancel-alarm]");
  if (e) {
    const r = e.dataset.opCancelAlarm;
    e.disabled = true;
    try {
      const o = await api(ownerProactiveActionApi, "POST", { action: "cancel_alarm", alarmId: r });
      if (!o?.ok)
        throw new Error(o?.error || "取消失败");
      if (o.status) {
        ownerProactiveLastStatus = o.status;
        renderOwnerProactiveLiveCards(o.status);
      } else {
        await fetchOwnerProactiveStatus({ hydrateForm: false });
      }
      showConsoleToast("✅ 已结束该事件闹钟");
    } catch (o) {
      showConsoleToast("❌ 结束闹钟失败：" + (o?.message ?? o));
    } finally {
      e.disabled = false;
    }
    return;
  }
  const a = t.target?.closest?.("[data-op-action]");
  if (!a)
    return;
  const i = a.dataset.opAction;
  const n = document.getElementById("v2OpActionMsg");
  a.disabled = true;
  if (n)
    n.textContent = "执行中…";
  try {
    const r = await api(ownerProactiveActionApi, "POST", { action: i });
    if (!r?.ok)
      throw new Error(r?.error || r?.reason || "执行失败");
    if (r.status) {
      ownerProactiveLastStatus = r.status;
      renderOwnerProactiveLiveCards(r.status);
    } else {
      await fetchOwnerProactiveStatus({ hydrateForm: false });
    }
    const o = {
      reschedule: "已重新随机排期",
      run_check_now: r.triggered ? "已唤醒模型自主思考" : `本次未唤醒（${r.reason || "不满足条件"}）`,
      force_trigger: "已强制唤醒模型思考",
      enter_sleep: "已开启休眠并设早安催醒闹钟",
      cancel_sleep: "已取消休眠并恢复 6 时段循环",
      wake_reset: "已重置全部状态并重新排期",
      clear_logs: "已清空运行日志"
    };
    const c = o[i] || "执行成功";
    if (n)
      n.textContent = "✅ " + c;
    showConsoleToast("✅ " + c);
  } catch (r) {
    if (n)
      n.textContent = "❌ " + (r?.message ?? r);
    showConsoleToast("❌ " + (r?.message ?? r));
  } finally {
    a.disabled = false;
  }
});
document.getElementById("v2GroupProactiveList")?.addEventListener("change", (t) => {
  const e = t.target.closest("[data-proactive-group]");
  if (!e)
    return;
  const a = saveProactiveGroup(e);
  proactiveGroupWrites.add(a);
  void a.finally(() => proactiveGroupWrites.delete(a));
});
document.getElementById("v2HubFilters")?.addEventListener("click", (t) => {
  const e = t.target.closest("[data-hub-filter]");
  if (!e)
    return;
  v2HubFilter = e.dataset.hubFilter;
  renderV2FeatureHub({ animate: true });
});
document.getElementById("v2HubSearch")?.addEventListener("input", (t) => {
  v2HubQuery = String(t.target.value || "").trim().toLowerCase();
  renderV2FeatureHub();
});
document.getElementById("v2RemindersDetails")?.addEventListener("toggle", function() {
  if (this.open && typeof refreshReminders === "function")
    void refreshReminders();
});
for (const t of ["v2GroupWelcomeMode", "v2GroupWelcomeTemplate"]) {
  document.getElementById(t)?.addEventListener("change", async () => {
    if (typeof window !== "undefined" && window.__v2HydratingForm)
      return;
    try {
      const e = await api("/api/socialV2/config", "POST", {
        groupWelcome: {
          mode: document.getElementById("v2GroupWelcomeMode")?.value === "ai" ? "ai" : "template",
          template: (document.getElementById("v2GroupWelcomeTemplate")?.value || "").trim() || "欢迎 {name} 进群玩呀~"
        },
        activePreset: ""
      });
      if (e?.ok)
        markV2ManualPresetState();
      showConsoleToast(e?.ok ? "✅ 新人欢迎设置已自动保存" : "❌ 保存失败：" + (e?.error || "未知错误"));
    } catch (e) {
      showConsoleToast("❌ 保存失败：" + (e?.message ?? e));
    }
  });
}
for (const t of [
  "v2MessageMergeWaitSec",
  "v2PrivateMergeWaitCardSec",
  "v2PrivateMergeWaitSec",
  "v2MessageMergeMaxWaitSec"
]) {
  document.getElementById(t)?.addEventListener("change", async (e) => {
    if (typeof window !== "undefined" && window.__v2HydratingForm)
      return;
    const a = document.getElementById("v2MessageMergeWaitSec");
    const i = document.getElementById("v2PrivateMergeWaitCardSec");
    const n = document.getElementById("v2PrivateMergeWaitSec");
    const r = document.getElementById("v2MessageMergeMaxWaitSec");
    if (!a || !r)
      return;
    let o = Number(a.value);
    if (!Number.isFinite(o))
      o = 2;
    o = Math.min(30, Math.max(0.5, Math.round(o * 10) / 10));
    const c = e?.target?.id === "v2PrivateMergeWaitSec" ? n : i || n;
    let s = Number(c?.value);
    if (!Number.isFinite(s) || s <= 0)
      s = 0.6;
    s = Math.min(30, Math.max(0.2, Math.round(s * 10) / 10));
    let d = Number(r.value);
    if (!Number.isFinite(d))
      d = 10;
    d = Math.min(60, Math.max(Math.max(o, 1), Math.round(d)));
    a.value = String(o);
    if (i)
      i.value = String(s);
    if (n)
      n.value = String(s);
    r.value = String(d);
    try {
      const l = await api("/api/socialV2/config", "POST", {
        wake: {
          messageMergeWaitMs: Math.round(o * 1e3),
          privateMessageMergeWaitMs: Math.round(s * 1e3),
          messageMergeMaxWaitMs: Math.round(d * 1e3)
        },
        activePreset: ""
      });
      if (l?.ok)
        markV2ManualPresetState();
      showConsoleToast(l?.ok ? `✅ 合并与防抢话已自动保存（群聊 ${o}s / 私聊 ${s}s / 最长 ${d}s）` : "❌ 保存失败：" + (l?.error || "未知错误"));
    } catch (l) {
      showConsoleToast("❌ 保存失败：" + (l?.message ?? l));
    }
  });
}
document.getElementById("section-social-v2")?.addEventListener("change", (t) => {
  if (t.target?.closest?.("#v2FeatureHub, #v2GroupProactivePage, #v2OwnerProactivePage, #v2MusicConfigPage"))
    return;
  if (t.target?.type === "checkbox")
    renderV2FeatureHub();
});
document.getElementById("v2OwnerProactivePage")?.addEventListener("click", (t) => {
  const e = t.target?.closest?.("label[data-stop-summary-toggle]");
  if (!e)
    return;
  t.preventDefault();
  t.stopPropagation();
  const a = e.querySelector('input[type="checkbox"]');
  if (!a || a.disabled || a.__lgSaving)
    return;
  a.checked = !a.checked;
  window.__lgToggleEngine?.syncInput?.(a);
  a.dispatchEvent(new Event("change", { bubbles: true }));
});
