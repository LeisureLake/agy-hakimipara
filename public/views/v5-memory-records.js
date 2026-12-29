async function loadSilenceJudge() {
  try {
    const e = await api("/api/silence-judge");
    if (!e || !e.ok)
      return;
    const t = e.config || {};
    const a = e.stats || {};
    const n = memNode("sjModeSelect");
    const o = memNode("sjThresholdSlider");
    const i = memNode("sjThresholdVal");
    const m = memNode("sjStatsSummary");
    if (n)
      n.value = t.mode || "shadow";
    if (o) {
      o.value = String(Math.round((Number(t.threshold) || 0.45) * 100));
      if (typeof setLgSliderPct === "function")
        setLgSliderPct(o);
    }
    if (i)
      i.textContent = (Number(t.threshold) || 0.45).toFixed(2);
    if (m) {
      m.textContent = `已预审 ${a.totalEvaluated || 0} 次 · 建议跳过 ${a.wouldSkip || 0} 次 (${a.skipRatePct || 0}%) · 实际拦截 ${a.actuallyBlocked || 0} 次（约省 ${Math.round((a.estimatedSavedTokens || 0) / 1e3)}k tokens）`;
    }
  } catch {
    globalThis.noteFallback?.("memory-audit-wiki:fallback:loadSilenceJudge.api");
  }
}
memNode("sjThresholdSlider")?.addEventListener("input", function() {
  const e = memNode("sjThresholdVal");
  if (e)
    e.textContent = (Number(this.value) / 100).toFixed(2);
  if (typeof setLgSliderPct === "function")
    setLgSliderPct(this);
});
memNode("sjModeSelect")?.addEventListener("change", async function() {
  const e = Number(memNode("sjThresholdSlider")?.value || 45) / 100;
  const t = await api("/api/silence-judge", "POST", {
    mode: this.value,
    threshold: e
  });
  if (t && t.ok) {
    showConsoleToast(`⚖️ 沉默轮判官已切换为「${this.value}」`);
    void loadSilenceJudge();
  }
});
memNode("sjThresholdSlider")?.addEventListener("change", async function() {
  const e = memNode("sjModeSelect")?.value || "shadow";
  const t = await api("/api/silence-judge", "POST", {
    mode: e,
    threshold: Number(this.value) / 100
  });
  if (t && t.ok)
    void loadSilenceJudge();
});
memNode("sjResetStatsBtn")?.addEventListener("click", async () => {
  await api("/api/silence-judge", "POST", { resetStats: true });
  showConsoleToast("已清空沉默轮判官统计");
  void loadSilenceJudge();
});
async function loadMemConflictsTab() {
  const e = memNode("memConflictsList");
  if (!e)
    return;
  if (!e.children.length || e.querySelector?.(".mem-empty-hint")) {
    e.innerHTML = '<div class="mem-empty-hint">加载冲突队列中…</div>';
  }
  try {
    const t = await api("/api/memory-v2/conflicts?status=pending");
    const a = Array.isArray(t?.conflicts) ? t.conflicts : [];
    memUiState.conflicts = a;
    if (!a.length) {
      e.innerHTML = '<div class="mem-empty-hint">✅ 当前暂无待裁决的记忆冲突。</div>';
      return;
    }
    withPreservedScroll(e, () => {
      e.innerHTML = a.map((n) => {
        const o = n.leftFact;
        const i = n.rightFact;
        return `<div class="mem-conflict-card">
          <div class="mem-card-head">
            <div><b>[${esc(n.scope)}]</b> ${esc(n.reason)} ${n.factKey ? `<span class="mem-cat-pill">键:${esc(n.factKey)}</span>` : ""}</div>
            <span class="meta">发现于 ${formatMemTime(n.createdAt)}</span>
          </div>
          <div class="mem-conflict-grid">
            <div class="mem-conflict-side">
              <div class="meta">左侧条目 #${o?.id || "?"} · ★${o?.importance || 3} · 印证×${o?.hits || 1}</div>
              <div style="margin-top:4px">${esc(o?.content || "（已删除）")}</div>
            </div>
            <div class="mem-conflict-side">
              <div class="meta">右侧条目 #${i?.id || "?"} · ★${i?.importance || 3} · 印证×${i?.hits || 1}</div>
              <div style="margin-top:4px">${esc(i?.content || "（已删除）")}</div>
            </div>
          </div>
          <div class="row" style="justify-content:flex-end;gap:8px;flex-wrap:wrap">
            <button type="button" class="small" data-conf-id="${n.id}" data-conf-res="keep_left">保留左侧</button>
            <button type="button" class="small" data-conf-id="${n.id}" data-conf-res="keep_right">保留右侧</button>
            <button type="button" class="small primary" data-conf-id="${n.id}" data-conf-res="keep_both">两者并存</button>
            <button type="button" class="small is-subtle-danger" data-conf-id="${n.id}" data-conf-res="archive_both">全部归档</button>
          </div>
        </div>`;
      }).join("");
    });
    e.querySelectorAll("[data-conf-id]").forEach((n) => {
      n.addEventListener("click", async () => {
        const o = await api("/api/memory-v2/conflict-resolve", "POST", {
          id: Number(n.dataset.confId),
          resolution: n.dataset.confRes
        });
        if (o?.ok) {
          showConsoleToast("✅ 已完成冲突裁决");
          void loadMemConflictsTab();
          void refreshSqliteMemoryOverview();
        }
      });
    });
  } catch {
    e.innerHTML = '<div class="mem-empty-hint">加载冲突队列失败。</div>';
  }
}
async function loadRawEventsTimeline() {
  const e = memNode("memRawEventsList");
  if (!e)
    return;
  const t = ++memRawEventsReqSeq;
  const a = memUiState.eventsGroup;
  if (!e.children.length || e.querySelector?.(".mem-empty-hint")) {
    e.innerHTML = '<div class="mem-empty-hint">加载 L0 原始消息流中…</div>';
  }
  try {
    const n = new URLSearchParams({ limit: "50" });
    if (a)
      n.set("groupId", a);
    const o = await api("/api/memory-v2/events?" + n.toString());
    if (t !== memRawEventsReqSeq || a !== memUiState.eventsGroup)
      return;
    const i = Array.isArray(o?.events) ? o.events : [];
    patchHtmlIfChanged(e, i.length ? i.map((m) => `<div class="mem-event-row${m.isSelf ? " is-self" : ""}"><div style="flex:1;min-width:0"><div><b>${esc(m.nickname || m.userId || "未知")}</b> <span class="meta">(${esc(m.scope)})</span>：${esc(m.text)}</div><div class="meta">${formatMemTime(m.createdAt)}</div></div></div>`).join("") : '<div class="mem-empty-hint">当前筛选条件下暂无 L0 原始消息记录。</div>');
  } catch {
    if (t !== memRawEventsReqSeq)
      return;
    e.innerHTML = '<div class="mem-empty-hint">加载 L0 消息流失败。</div>';
  }
}
document.getElementById("affGroupFilter")?.addEventListener("change", (e) => {
  memUiState.affGroupId = e.target.value || "";
  void loadMemAffectionTab();
});
document.getElementById("affSearchInput")?.addEventListener("input", (e) => {
  memUiState.affSearch = e.target.value || "";
  if (__affSearchDebounceTimer)
    clearTimeout(__affSearchDebounceTimer);
  __affSearchDebounceTimer = setTimeout(() => {
    __affSearchDebounceTimer = 0;
    void loadMemAffectionTab();
  }, 160);
});
document.getElementById("affRefreshBtn")?.addEventListener("click", () => {
  void loadMemAffectionTab({ fillConfig: true });
});
document.getElementById("affCfgSaveBtn")?.addEventListener("click", async function() {
  this.disabled = true;
  try {
    const e = {
      enabled: Boolean(document.getElementById("affCfgEnabled")?.checked),
      llmEvalEnabled: Boolean(document.getElementById("affCfgLlmEval")?.checked),
      injectPromptStyle: Boolean(document.getElementById("affCfgInjectStyle")?.checked),
      autoBackgroundEval: Boolean(document.getElementById("affCfgAutoBg")?.checked),
      mergeOwnerAffection: Boolean(document.getElementById("affCfgMergeOwner")?.checked),
      mergeAllUserAffection: Boolean(document.getElementById("affCfgMergeAllUsers")?.checked),
      moodLinkEnabled: Boolean(document.getElementById("affCfgMoodLink")?.checked),
      antiSpamDiminish: Boolean(document.getElementById("affCfgAntiSpam")?.checked),
      decayEnabled: Boolean(document.getElementById("affCfgDecayEnabled")?.checked),
      highDamperThreshold: Number(document.getElementById("affCfgHighThreshold")?.value ?? 40),
      highDamperMultiplier: Number(document.getElementById("affCfgHighMultiplier")?.value ?? 0.5),
      negativeSpiralLimit: Number(document.getElementById("affCfgSpiralLimit")?.value ?? 2),
      dailyMaxDrop: Number(document.getElementById("affCfgDailyMaxDrop")?.value ?? 12),
      passiveWarmupCap: Number(document.getElementById("affCfgWarmupCap")?.value ?? 24),
      decayGraceDays: Number(document.getElementById("affCfgDecayGraceDays")?.value ?? 7),
      decayDailyRate: Number(document.getElementById("affCfgDecayDailyRate")?.value ?? 0.35),
      decayFloor: Number(document.getElementById("affCfgDecayFloor")?.value ?? 20)
    };
    const t = await api("/api/memory-v2/affection/config", "POST", e);
    if (t?.ok) {
      showConsoleToast("✅ 六级好感度与阻尼防崩参数已保存并热生效");
      void loadMemAffectionTab();
    } else {
      showConsoleToast("❌ " + (t?.error || "保存失败"));
    }
  } finally {
    this.disabled = false;
  }
});
document.getElementById("memFactCatFilter")?.addEventListener("change", (e) => {
  memUiState.factsCat = e.target.value || "";
  renderMemFactsList();
});
document.getElementById("memFactSearchBtn")?.addEventListener("click", () => {
  memUiState.factsQuery = document.getElementById("memFactQueryInput")?.value?.trim() || "";
  void refreshSqliteMemoryOverview();
});
document.getElementById("memFactQueryInput")?.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    memUiState.factsQuery = e.target.value?.trim() || "";
    void refreshSqliteMemoryOverview();
  }
});
document.getElementById("memConflictsReloadBtn")?.addEventListener("click", () => void loadMemConflictsTab());
document.getElementById("memEventsGroupFilter")?.addEventListener("change", (e) => {
  memUiState.eventsGroup = e.target.value || "";
  void loadRawEventsTimeline();
});
document.getElementById("memEventsRefreshBtn")?.addEventListener("click", () => void loadRawEventsTimeline());
document.getElementById("memV2RefreshBtn")?.addEventListener("click", () => void refreshSqliteMemoryOverview());
document.getElementById("memV2AddFactBtn")?.addEventListener("click", async () => {
  const e = document.getElementById("memV2FactScope")?.value?.trim() || "global";
  const t = document.getElementById("memV2FactCat")?.value || "其他";
  const a = Number(document.getElementById("memV2FactImportance")?.value) || 4;
  const n = document.getElementById("memV2FactKey")?.value?.trim() || "";
  const o = document.getElementById("memV2FactContent")?.value?.trim() || "";
  const i = Boolean(document.getElementById("memV2FactNoInject")?.checked);
  const m = document.getElementById("memV2FactAutoSupersede");
  const s = m ? Boolean(m.checked) : false;
  if (!o)
    return;
  const d = await api("/api/memory-v2/fact", "POST", {
    scope: e,
    category: t,
    factKey: n,
    content: o,
    importance: a,
    noInject: i,
    autoSupersede: s
  });
  if (d && d.ok) {
    document.getElementById("memV2FactContent").value = "";
    const c = document.getElementById("memV2FactKey");
    if (c)
      c.value = "";
    const l = document.getElementById("memV2FactNoInject");
    if (l)
      l.checked = false;
    const r = Array.isArray(d.supersededIds) ? d.supersededIds.length : 0;
    showConsoleToast(r > 0 ? `♻️ 已写入新事实，并当场取代归档 ${r} 条同键旧记忆（可在历史归档一键撤销）` : d.conflictCreated ? "⚠ 已写入事实（检测到疑似冲突，已加入冲突裁决队列）" : d.merged ? "✅ 已与相似事实自动合并去重" : i ? "📌 已写入永久不注入记忆卡" : "✅ 已写入客观事实库");
    void refreshSqliteMemoryOverview();
    if (memUiState.topTab === "groups")
      void loadMemGroupTab();
  } else {
    showConsoleToast("⚠️ 未写入：" + (d?.reason || "未通过质量门控（请写 4~500 字有效内容）"));
  }
});
document.getElementById("memV2SleepNowBtn")?.addEventListener("click", async () => {
  const e = document.getElementById("memV2SleepNowBtn");
  if (e)
    e.disabled = true;
  try {
    const t = await api("/api/memory-v2/sleep", "POST", {});
    if (t && t.ok) {
      const a = t.result || {};
      showConsoleToast(`🌙 Sleep 整理完成：合并 ${a.mergedFacts || 0} 条，更新画像 ${a.updatedProfiles || 0} 位`);
      void refreshSqliteMemoryOverview();
    }
  } finally {
    if (e)
      e.disabled = false;
  }
});
document.getElementById("v2WakeMonitorRefresh")?.addEventListener("click", () => void renderV2WakeMonitor());
document.getElementById("v2LockAgentWakeOverride")?.addEventListener("change", async function() {
  const e = this.checked;
  const t = await api("/api/socialV2/config", "POST", { wake: { lockAgentWakeOverride: e } });
  if (t && t.ok) {
    showConsoleToast(e ? "🔒 已锁定控制台档位：禁止猫自行切活跃或调高概率" : "🔓 已解除档位锁定：允许猫自主调整唤醒模式");
    void renderV2WakeMonitor();
  }
});
document.getElementById("memV20DayAddBtn")?.addEventListener("click", async function() {
  const e = document.getElementById("memV20DayTitle")?.value?.trim() || "";
  const t = document.getElementById("memV20DayKind")?.value || "生日";
  const a = document.getElementById("memV20DayCal")?.value || "solar";
  const n = Number(document.getElementById("memV20DayYear")?.value) || 0;
  const o = Number(document.getElementById("memV20DayMonth")?.value) || 0;
  const i = Number(document.getElementById("memV20DayDay")?.value) || 0;
  const m = Boolean(document.getElementById("memV20DayLeap")?.checked);
  const s = document.getElementById("memV20ScopeInput")?.value?.trim() || "global";
  if (!e || o < 1 || i < 1) {
    showConsoleToast("请填写重要日子名称与有效月/日");
    return;
  }
  this.disabled = true;
  try {
    const d = await api("/api/memory-v2/special-day", "POST", {
      action: "add",
      scope: s,
      title: e,
      kind: t,
      calendar: a,
      year: n,
      month: o,
      day: i,
      isLeap: m
    });
    if (d?.ok) {
      document.getElementById("memV20DayTitle").value = "";
      showConsoleToast("已登记重要日子并启用倒计时追踪");
      await loadMemV20Tab();
      void refreshSqliteMemoryOverview();
    } else {
      showConsoleToast(d?.error || "登记失败");
    }
  } finally {
    this.disabled = false;
  }
});
document.getElementById("memV20PromiseAddBtn")?.addEventListener("click", async function() {
  const e = document.getElementById("memV20PromiseActor")?.value || "bot";
  const t = document.getElementById("memV20PromiseContent")?.value?.trim() || "";
  const a = Number(document.getElementById("memV20PromiseDueMin")?.value) || 0;
  const n = document.getElementById("memV20ScopeInput")?.value?.trim() || "global";
  if (!t) {
    showConsoleToast("请填写约定内容");
    return;
  }
  this.disabled = true;
  try {
    const o = await api("/api/memory-v2/promise", "POST", { action: "add", scope: n, actor: e, content: t, dueMin: a });
    if (o?.ok) {
      document.getElementById("memV20PromiseContent").value = "";
      document.getElementById("memV20PromiseDueMin").value = "";
      showConsoleToast("已记入未了约定账本");
      await loadMemV20Tab();
      void refreshSqliteMemoryOverview();
    } else {
      showConsoleToast("添加失败：内容过短或未过门控");
    }
  } finally {
    this.disabled = false;
  }
});
