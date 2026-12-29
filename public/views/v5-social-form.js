function renderV2CustomPresetsList(e, a = null) {
  const t = [];
  if (Array.isArray(e)) {
    for (let o = 0; o < e.length; o += 1) {
      const r = e[o];
      if (!r || typeof r !== "object" || !r.socialV2)
        continue;
      t.push({
        ...r,
        id: String(r.id || `preset_${o + 1}`),
        name: String(r.name || (r.id === "default" ? "自定义" : `预设 ${t.length + 1}`))
      });
    }
  }
  if (t.length === 0 && a && typeof a === "object" && a.socialV2) {
    t.push({
      ...a,
      id: String(a.id || "default"),
      name: String(a.name || "自定义")
    });
  }
  v2CustomPresetsCache = t;
  v2CustomPresetCache = t[0] || null;
  const m = document.getElementById("v2CustomPresetsList");
  const l = document.getElementById("v2CustomPresetCard");
  const n = document.getElementById("v2CustomPresetBadge");
  const c = document.getElementById("v2CustomPresetDesc");
  const u = document.getElementById("v2CustomPresetCap");
  if (m)
    m.replaceChildren();
  if (t.length === 0) {
    const o = "保存多套你微调好的唤醒频率、功能开关、黑话与主动冒泡设置（存于数据目录，插件更新不丢失，日常改设置也不会自动覆盖）。";
    if (l) {
      l.hidden = false;
      l.dataset.fullDesc = o;
      l.title = o;
    }
    if (n)
      n.textContent = "未存";
    if (c)
      c.textContent = "支持保存多套 · 不会被覆盖";
    if (u)
      u.textContent = "点此新建";
    return;
  }
  if (l)
    l.hidden = true;
  if (!m)
    return;
  for (const o of t) {
    const r = summarizeV2CustomPreset(o);
    const d = document.createElement("button");
    d.type = "button";
    d.className = "v2-preset-card";
    d.dataset.v2CustomId = o.id;
    d.dataset.presetName = o.name;
    d.dataset.fullDesc = r.fullDetail;
    d.title = `${o.name}：${r.fullDetail}（点击卡片一键切换；点下方「更新」用当前设置覆盖此预设）`;
    d.innerHTML = `<div class="v2-preset-top"><strong>${esc(o.name)}</strong><span class="v2-preset-badge v2-preset-status-badge">自定义</span></div><small class="v2-preset-desc">${esc(r.shortDesc)}</small><div class="v2-preset-foot"><span class="v2-preset-cap">≤ ${esc(String(r.hourCap))} 次/时</span><span class="v2-preset-mini-actions"><span role="button" tabindex="0" class="v2-preset-mini-act" data-v2-custom-act="overwrite" data-id="${esc(o.id)}" title="将当前页面的设置覆盖保存到「${esc(o.name)}」">更新</span><span role="button" tabindex="0" class="v2-preset-mini-act" data-v2-custom-act="rename" data-id="${esc(o.id)}" title="重命名「${esc(o.name)}」">改名</span><span role="button" tabindex="0" class="v2-preset-mini-act is-del" data-v2-custom-act="delete" data-id="${esc(o.id)}" title="删除「${esc(o.name)}」">×</span></span></div>`;
    m.appendChild(d);
  }
}
function renderV2CustomPresetCard(e, a) {
  if (Array.isArray(a)) {
    renderV2CustomPresetsList(a, e);
    return;
  }
  if (!e) {
    renderV2CustomPresetsList([], null);
    return;
  }
  const t = String(e.id || "default");
  const m = Array.isArray(v2CustomPresetsCache) ? [...v2CustomPresetsCache] : [];
  const l = m.findIndex((n) => n.id === t);
  if (l >= 0)
    m[l] = { ...m[l], ...e, id: t };
  else
    m.unshift({ ...e, id: t, name: String(e.name || "自定义") });
  renderV2CustomPresetsList(m, e);
}
function renderPromptOverhead(e) {
  const a = Array.from(document.querySelectorAll("[data-v2-tool]"));
  const t = a.length;
  const m = a.filter((E) => E.checked).length;
  const l = m * 72;
  const n = t * 72;
  const c = (E, $, D, Q) => {
    const h = document.getElementById(E)?.value;
    const j = h !== "" && h != null && Number.isFinite(Number(h)) ? Number(h) : $;
    return Math.min(Q, Math.max(D, j));
  };
  const u = c("v2ContextUnreadLimit", 30, 0, 60);
  const o = document.getElementById("v2StickerEnabled")?.checked !== false;
  const r = document.getElementById("v2StickerIncludePrompt")?.checked !== false;
  const d = c("v2StickerPromptMax", 8, 0, 30);
  const s = document.getElementById("v2StickerSendProb")?.value;
  const i = s !== "" && s != null && Number.isFinite(Number(s)) ? Math.min(1, Math.max(0, Number(s))) : 1;
  const g = document.getElementById("v2ProvideRecommendations")?.checked !== false;
  const v = document.getElementById("v2PreSleepWaitEnabled")?.checked === true;
  const T = document.getElementById("v2ProactiveEnabled")?.checked === true;
  const k = 680;
  const f = k + l + u * 28 + (o && r ? Math.round(d * 24 * i) : 0) + (g ? 160 : 0) + (v ? 110 : 0) + (T ? 120 : 0);
  const I = k + n + 30 * 28 + 8 * 24 + 160 + 110 + 120;
  const p = I > 0 ? Math.min(100, Math.max(1, Math.round(f / I * 100))) : 100;
  const B = Math.max(0, 100 - p);
  const y = (E) => Math.round(E).toLocaleString("zh-CN");
  e.textContent = y(f);
  const x = document.getElementById("v2OhTag");
  if (x)
    x.textContent = B <= 2 ? "满配，未裁剪" : `已精简 ${B}%`;
  const P = document.getElementById("v2OhFill");
  if (P)
    P.style.width = `${p}%`;
  const S = document.getElementById("v2OhCurPct");
  if (S)
    S.textContent = `${p}%`;
  const C = document.getElementById("v2OhSavedPct");
  if (C)
    C.textContent = `${B}%`;
  const N = document.getElementById("v2OhFullTok");
  if (N)
    N.textContent = y(I);
  const b = typeof v2HubAllFeatures === "function" ? v2HubAllFeatures() : [];
  const G = b.length || t;
  const V = b.length ? b.filter(v2HubIsOn).length : m;
  const w = document.getElementById("v2OhToolsOn");
  if (w)
    w.textContent = String(V);
  const W = document.getElementById("v2OhToolsAll");
  if (W)
    W.textContent = String(G);
  const F = document.getElementById("v2OhSchemaTok");
  if (F)
    F.textContent = y(l);
  const A = document.getElementById("v2OhSchemaFull");
  if (A)
    A.textContent = y(n);
  const R = document.getElementById("v2OhInitTok");
  if (R)
    R.textContent = y(v2MeasuredInitTokens > 0 ? v2MeasuredInitTokens : f);
  const L = Math.round((Number(document.getElementById("v2RecProb")?.value) || 0) * 100);
  const O = Number(document.getElementById("v2MaxWakeHour")?.value) || 0;
  const H = document.getElementById("v2OhWakeCap");
  if (H)
    H.textContent = O > 0 ? `${O} 次/时 · ${L}%` : `${L}%`;
  const M = document.getElementById("v2OhLiveState");
  if (M) {
    if (v2AutoSaveInFlight) {
      M.textContent = "自动保存中…";
      M.classList.remove("is-dirty");
    } else if (v2AutoSaveFailed) {
      M.textContent = "自动保存失败";
      M.classList.add("is-dirty");
    } else {
      M.textContent = "自动保存 · 已热生效";
      M.classList.remove("is-dirty");
    }
  }
}
async function fetchV2MeasuredPromptAudit() {
  try {
    const e = await api("/api/usage/prompt-audit?limit=1");
    const a = Number(e?.latest?.totalTokens) || 0;
    if (a > 0) {
      v2MeasuredInitTokens = a;
      updateV2PromptOverheadCard();
    }
  } catch {
    globalThis.noteFallback?.("social-v2:write:fetchV2MeasuredPromptAudit.updateV2PromptOverheadCard");
  }
}
function fillWakeFields(e, a) {
  document.getElementById("v2Enabled").checked = e.enabled !== false;
  const t = document.getElementById("v2AgentPreset");
  if (t && !a(t))
    t.value = e.agentPreset || "";
  document.getElementById("v2ProvideRecommendations").checked = e.provideRecommendations !== false;
  document.querySelectorAll("[data-v2-tool]").forEach((d) => {
    d.checked = e.tools && e.tools[d.dataset.v2Tool] !== false;
  });
  const m = document.getElementById("v2RemindersEnabled");
  if (m)
    m.checked = e.tools?.reminders !== false;
  const l = document.getElementById("v2MusicEnabled");
  if (l)
    l.checked = e.tools?.music !== false;
  const n = e.wake || {};
  document.getElementById("v2WakeDefaultMode").value = n.defaultMode === "active" ? "active" : "diving";
  document.getElementById("v2RecDefaultInfinite").checked = n.recommendedDefaultInfinite !== false;
  document.getElementById("v2RecSleepMin").value = Math.round((n.recommendedSleepMinMs ?? 3e5) / 6e4);
  document.getElementById("v2RecSleepMax").value = Math.round((n.recommendedSleepMaxMs ?? 72e5) / 6e4);
  document.getElementById("v2RecProb").value = n.recommendedProbability ?? 0.05;
  document.getElementById("v2RecKeywords").value = (n.recommendedKeywords || []).join(", ");
  document.getElementById("v2RecAt").checked = n.recommendedAtMention !== false;
  document.getElementById("v2RecName").checked = n.recommendedNameMention !== false;
  document.getElementById("v2RecQuestion").checked = n.recommendedQuestion !== false;
  document.getElementById("v2RecPoke").checked = n.recommendedPoke !== false;
  document.getElementById("v2WakeHint").value = n.recommendedHint || "";
  document.getElementById("v2SleepMinMs").value = Math.round((n.sleepMinMs ?? 6e4) / 1e3);
  document.getElementById("v2SleepMaxMs").value = Math.round((n.sleepMaxMs ?? 0) / 1e3);
  document.getElementById("v2MaxWakeMin").value = n.maxWakePerMinute ?? 1;
  document.getElementById("v2MaxWakeHour").value = n.maxWakePerHour ?? 12;
  document.getElementById("v2BatchWindowMs").value = n.batchWindowMs ?? 8e3;
  document.getElementById("v2NoActionLimit").value = n.noActionLimit ?? 3;
  document.getElementById("v2MaxWakeConfigReminders").value = n.maxWakeConfigReminders ?? 2;
  document.getElementById("v2PreSleepWaitEnabled").checked = n.preSleepWaitEnabled === true;
  const c = Number.isFinite(Number(n.preSleepWaitMs)) && Number(n.preSleepWaitMs) > 0 ? Math.min(30, Math.max(0.5, Math.round(Number(n.preSleepWaitMs) / 6e4 * 10) / 10)) : 5;
  document.getElementById("v2PreSleepWaitMin").value = String(c);
  syncPreSleepWaitUi(c);
  document.getElementById("v2LockAgentWakeOverride").checked = n.lockAgentWakeOverride !== false;
  const u = document.getElementById("v2ParticipationHintEnabled");
  if (u)
    u.checked = n.participationHintEnabled !== false;
  const o = document.getElementById("v2ProactiveHintEnabled");
  if (o)
    o.checked = n.proactiveHintEnabled !== false;
  const r = document.getElementById("v2PromptProfile");
  if (r)
    r.value = ["standard", "on_demand", "thin_shell"].includes(n.promptProfile) ? n.promptProfile : "standard";
  return n;
}
function fillSendFields(e, a) {
  const t = e.send || {};
  document.getElementById("v2BurstEnabled").checked = t.burstEnabled !== false;
  const m = document.getElementById("v2FastReturnAfterFirst");
  if (m)
    m.checked = t.fastReturnAfterFirst !== false;
  document.getElementById("v2BurstMax").value = t.burstMaxMessages ?? 8;
  document.getElementById("v2BurstMin").value = t.burstIntervalMinMs ?? 350;
  document.getElementById("v2BurstMaxMs").value = t.burstIntervalMaxMs ?? 750;
  const l = document.getElementById("v2StickerGapMs");
  if (l)
    l.value = t.stickerGapMs ?? 240;
  document.getElementById("v2LongGapProb").value = t.longGapProbability ?? 0;
  document.getElementById("v2LongGapMin").value = t.longGapMinMs ?? 5e3;
  document.getElementById("v2LongGapMax").value = t.longGapMaxMs ?? 1e4;
  document.getElementById("v2MaxSendMin").value = t.maxSendPerMinute ?? 20;
  document.getElementById("v2MaxSendHour").value = t.maxSendPerHour ?? 150;
  document.getElementById("v2ImageMin").value = t.maxImagesPerMinute ?? 2;
  document.getElementById("v2ImageHour").value = t.maxImagesPerHour ?? 10;
  document.getElementById("v2OwnerImageMin").value = t.ownerMaxImagesPerMinute ?? "";
  document.getElementById("v2OwnerImageHour").value = t.ownerMaxImagesPerHour ?? "";
  for (const r of Array.from(document.querySelectorAll("[data-owner-send]")))
    r.value = t.ownerPrivateOverride?.[r.dataset.ownerSend] ?? "";
  document.getElementById("v2MaxMsgChars").value = t.maxMessageChars ?? 500;
  document.getElementById("v2MaxGapMs").value = t.maxGapMs ?? 1e4;
  document.getElementById("v2GapBaseMs").value = t.gapBaseMs ?? 350;
  document.getElementById("v2GapPerCharMs").value = t.gapPerCharMs ?? 12;
  document.getElementById("v2SendHint").value = t.recommendedHint || "";
  if (typeof syncV2ReplySpeedPills === "function")
    syncV2ReplySpeedPills(a, t);
  const n = e.wait || {};
  document.getElementById("v2WaitDefaultMs").value = n.defaultMs ?? 3e4;
  document.getElementById("v2WaitMinMs").value = n.minMs ?? 5e3;
  document.getElementById("v2WaitMaxMs").value = n.maxMs ?? 6e5;
  document.getElementById("v2WaitDefaultQuietMs").value = n.defaultQuietMs ?? 8e3;
  document.getElementById("v2MinQuietAfterNewMs").value = n.minQuietAfterNewMs ?? 1e4;
  document.getElementById("v2AutoReplyCheckSec").value = Math.round((e.autoReplyCheckMs ?? 3e4) / 1e3);
  const c = e.proactive || {};
  document.getElementById("v2ProactiveEnabled").checked = c.enabled === true;
  const u = document.getElementById("v2ProactiveOwnerPrivate");
  if (u)
    u.checked = c.ownerPrivateEnabled === true;
  const o = document.getElementById("v2ProactiveFriendPrivate");
  if (o)
    o.checked = c.friendPrivateEnabled === true;
  document.getElementById("v2ProactiveIntervalMin").value = Math.round((c.checkIntervalMinMs ?? 18e5) / 6e4);
  document.getElementById("v2ProactiveIntervalMax").value = Math.round((c.checkIntervalMaxMs ?? 54e5) / 6e4);
  document.getElementById("v2ProactiveIdleThreshold").value = Math.round((c.idleThresholdMs ?? 9e5) / 6e4);
  document.getElementById("v2ProactiveProbability").value = c.probability ?? 0.3;
  return c;
}
function fillStickerAndVoiceFields(e) {
  const a = e.sticker || {};
  document.getElementById("v2StickerEnabled").checked = a.enabled !== false;
  document.getElementById("v2StickerSyncTtlSec").value = Math.round((a.syncTtlMs ?? 6e4) / 1e3);
  document.getElementById("v2StickerMaxList").value = a.maxListCount ?? 100;
  document.getElementById("v2StickerPromptMax").value = a.promptMaxStickers ?? 8;
  document.getElementById("v2StickerIncludePrompt").checked = a.includeInPrompt !== false;
  const t = document.getElementById("v2StickerIncludeBuiltin");
  if (t)
    t.checked = a.includeBuiltinStickers !== false;
  const m = Number(a.sendProbability);
  const l = Number.isFinite(m) ? Math.min(1, Math.max(0, m)) : 1;
  const n = document.getElementById("v2StickerSendProb");
  if (n)
    n.value = l;
  const c = document.getElementById("v2StickerProbSlider");
  if (c)
    c.value = String(Math.round(l * 100));
  if (typeof syncWakeSliderLabels === "function")
    syncWakeSliderLabels();
  const u = a.collect || {};
  document.getElementById("v2StickerCollectEnabled").checked = u.enabled !== false;
  document.getElementById("v2StickerCollectPerMin").value = u.maxPerMinute ?? 2;
  document.getElementById("v2StickerCollectPerHour").value = u.maxPerHour ?? 10;
  document.getElementById("v2StickerCollectRemarkMax").value = u.maxRemarkChars ?? 20;
  const o = document.getElementById("v2StickerCollectShareGroups");
  if (o) {
    o.checked = u.shareAcrossGroups === true;
    if (typeof window !== "undefined")
      window.__lgToggleEngine?.syncInput?.(o);
  }
  const r = e.context || {};
  document.getElementById("v2ContextRecentLimit").value = r.recentLimit ?? 100;
  document.getElementById("v2ContextUnreadLimit").value = r.unreadLimit ?? 30;
  document.getElementById("v2ContextWindow").value = r.contextWindow ?? 20;
  const d = e.feedback || {};
  document.getElementById("v2FeedbackMaxLength").value = d.maxLength ?? 500;
  document.getElementById("v2FeedbackNotifyOwner").checked = d.notifyOwnerOnError === true;
  const s = document.getElementById("v2TtsEnabled");
  if (s)
    s.checked = e.voice?.tts?.enabled === true;
  if (typeof fillTtsConfigForm === "function" && e.voice?.tts) {
    fillTtsConfigForm(e.voice.tts, { allowAiSpeakTool: e.tools?.sendVoice === true, autoVoice: e.smartChime });
  }
  if (typeof fillTrpgConfigForm === "function" && e.trpg) {
    fillTrpgConfigForm(e.trpg);
  }
  if (typeof fillTabletopConfigForm === "function" && e.tabletop) {
    fillTabletopConfigForm(e.tabletop);
  }
  if (typeof fillFactCheckConfigForm === "function" && e.factCheck) {
    fillFactCheckConfigForm(e.factCheck);
  }
  if (typeof loadQzoneStatus === "function") {
    void loadQzoneStatus({ fillForm: true });
  }
  const i = document.getElementById("kaomojiEnabled");
  const g = e.kaomoji || {};
  if (i)
    i.checked = g.enabled === true;
  if (typeof syncKaomojiProbUi === "function") {
    syncKaomojiProbUi(g.sendProbability !== void 0 ? g.sendProbability : 0.3);
  }
  const v = document.getElementById("kaomojiSaveMsg");
  if (v)
    v.textContent = "";
  if (typeof fillSmartChimeForm === "function") {
    fillSmartChimeForm(e.smartChime);
  }
}
function readWakeSettings() {
  return {
    wake: {
      defaultMode: document.getElementById("v2WakeDefaultMode").value,
      recommendedDefaultInfinite: document.getElementById("v2RecDefaultInfinite").checked,
      preSleepWaitEnabled: document.getElementById("v2PreSleepWaitEnabled").checked,
      preSleepWaitMs: (() => {
        const e = Number(document.getElementById("v2PreSleepWaitMin").value);
        const a = Number.isFinite(e) && e > 0 ? Math.min(30, Math.max(0.5, Math.round(e * 10) / 10)) : 5;
        return Math.round(a * 6e4);
      })(),
      recommendedSleepMinMs: Math.round(Number(document.getElementById("v2RecSleepMin").value) || 5) * 6e4,
      recommendedSleepMaxMs: Math.round(Number(document.getElementById("v2RecSleepMax").value) || 120) * 6e4,
      recommendedProbability: Number(document.getElementById("v2RecProb").value) || 0,
      recommendedKeywords: document.getElementById("v2RecKeywords").value.split(/[,，]/).map((e) => e.trim()).filter(Boolean),
      recommendedAtMention: document.getElementById("v2RecAt").checked,
      recommendedNameMention: document.getElementById("v2RecName").checked,
      recommendedQuestion: document.getElementById("v2RecQuestion").checked,
      recommendedPoke: document.getElementById("v2RecPoke").checked,
      recommendedHint: document.getElementById("v2WakeHint").value,
      sleepMinMs: Math.round(Number(document.getElementById("v2SleepMinMs").value) || 0) * 1e3,
      sleepMaxMs: Math.round(Number(document.getElementById("v2SleepMaxMs").value) || 0) * 1e3,
      maxWakePerMinute: Math.round(Number(document.getElementById("v2MaxWakeMin").value) || 0),
      maxWakePerHour: Math.round(Number(document.getElementById("v2MaxWakeHour").value) || 0),
      batchWindowMs: Math.round(Number(document.getElementById("v2BatchWindowMs").value) || 8e3),
      noActionLimit: Math.round(Number(document.getElementById("v2NoActionLimit").value) || 3),
      maxWakeConfigReminders: Math.round(Number(document.getElementById("v2MaxWakeConfigReminders").value) || 2),
      lockAgentWakeOverride: document.getElementById("v2LockAgentWakeOverride").checked,
      participationHintEnabled: document.getElementById("v2ParticipationHintEnabled")?.checked !== false,
      proactiveHintEnabled: document.getElementById("v2ProactiveHintEnabled")?.checked !== false,
      promptProfile: document.getElementById("v2PromptProfile")?.value || "standard",
      chineseThinkingEnabled: document.getElementById("v2ChineseThinkingEnabled")?.checked !== false,
      messageMergeEnabled: document.getElementById("v2MessageMergeEnabled")?.checked !== false,
      messageMergeWaitMs: Math.min(3e4, Math.max(500, Math.round((Number(document.getElementById("v2MessageMergeWaitSec")?.value) || 2) * 1e3))),
      privateMessageMergeWaitMs: Math.min(3e4, Math.max(200, Math.round((Number(document.getElementById("v2PrivateMergeWaitSec")?.value) || 0.6) * 1e3))),
      messageMergeMaxWaitMs: Math.min(6e4, Math.max(1e3, Math.round((Number(document.getElementById("v2MessageMergeMaxWaitSec")?.value) || 10) * 1e3)))
    }
  };
}
function readSendSettings(e) {
  return {
    send: {
      burstEnabled: document.getElementById("v2BurstEnabled").checked,
      fastReturnAfterFirst: document.getElementById("v2FastReturnAfterFirst")?.checked !== false,
      burstMaxMessages: Math.round(Number(document.getElementById("v2BurstMax").value) || 8),
      burstIntervalMinMs: Number.isFinite(Number(document.getElementById("v2BurstMin").value)) && document.getElementById("v2BurstMin").value !== "" ? Math.max(0, Math.round(Number(document.getElementById("v2BurstMin").value))) : 350,
      burstIntervalMaxMs: Number.isFinite(Number(document.getElementById("v2BurstMaxMs").value)) && document.getElementById("v2BurstMaxMs").value !== "" ? Math.max(0, Math.round(Number(document.getElementById("v2BurstMaxMs").value))) : 750,
      stickerGapMs: Number.isFinite(Number(document.getElementById("v2StickerGapMs")?.value)) && document.getElementById("v2StickerGapMs")?.value !== "" ? Math.min(3e3, Math.max(0, Math.round(Number(document.getElementById("v2StickerGapMs").value)))) : 240,
      longGapProbability: Number.isFinite(Number(document.getElementById("v2LongGapProb").value)) ? Math.min(1, Math.max(0, Number(document.getElementById("v2LongGapProb").value))) : 0,
      longGapMinMs: Math.round(Number(document.getElementById("v2LongGapMin").value) || 5e3),
      longGapMaxMs: Math.round(Number(document.getElementById("v2LongGapMax").value) || 1e4),
      maxSendPerMinute: Math.round(Number(document.getElementById("v2MaxSendMin").value) || 0),
      maxSendPerHour: Math.round(Number(document.getElementById("v2MaxSendHour").value) || 0),
      ...e,
      ownerPrivateOverride: Object.fromEntries(Array.from(document.querySelectorAll("[data-owner-send]")).filter((a) => a.value !== "").map((a) => [a.dataset.ownerSend, Number(a.value)])),
      maxMessageChars: Math.round(Number(document.getElementById("v2MaxMsgChars").value) || 500),
      maxGapMs: Math.round(Number(document.getElementById("v2MaxGapMs").value) || 1e4),
      gapBaseMs: Number.isFinite(Number(document.getElementById("v2GapBaseMs").value)) && document.getElementById("v2GapBaseMs").value !== "" ? Math.max(0, Math.round(Number(document.getElementById("v2GapBaseMs").value))) : 350,
      gapPerCharMs: Number.isFinite(Number(document.getElementById("v2GapPerCharMs").value)) && document.getElementById("v2GapPerCharMs").value !== "" ? Math.max(0, Math.round(Number(document.getElementById("v2GapPerCharMs").value))) : 12,
      recommendedHint: document.getElementById("v2SendHint").value
    },
    wait: {
      defaultMs: Math.round(Number(document.getElementById("v2WaitDefaultMs").value) || 5e3),
      minMs: Math.round(Number(document.getElementById("v2WaitMinMs").value) || 1e3),
      maxMs: Math.round(Number(document.getElementById("v2WaitMaxMs").value) || 1e4),
      defaultQuietMs: Number.isFinite(Number(document.getElementById("v2WaitDefaultQuietMs").value)) ? Math.max(0, Math.round(Number(document.getElementById("v2WaitDefaultQuietMs").value))) : 8e3,
      minQuietAfterNewMs: Number.isFinite(Number(document.getElementById("v2MinQuietAfterNewMs").value)) ? Math.max(0, Math.round(Number(document.getElementById("v2MinQuietAfterNewMs").value))) : 1e4
    }
  };
}
function readProactiveSettings() {
  return {
    proactive: {
      enabled: document.getElementById("v2ProactiveEnabled").checked,
      ownerPrivateEnabled: document.getElementById("v2ProactiveOwnerPrivate")?.checked === true,
      friendPrivateEnabled: document.getElementById("v2ProactiveFriendPrivate")?.checked === true,
      checkIntervalMinMs: Math.round(Number(document.getElementById("v2ProactiveIntervalMin").value) || 30) * 6e4,
      checkIntervalMaxMs: Math.round(Number(document.getElementById("v2ProactiveIntervalMax").value) || 90) * 6e4,
      idleThresholdMs: Math.round(Number(document.getElementById("v2ProactiveIdleThreshold").value) || 15) * 6e4,
      probability: Number(document.getElementById("v2ProactiveProbability").value) || 0
    },
    sticker: {
      enabled: document.getElementById("v2StickerEnabled").checked,
      syncTtlMs: Math.max(1e3, Math.round(Number(document.getElementById("v2StickerSyncTtlSec").value) || 60) * 1e3),
      maxListCount: Math.min(500, Math.max(1, Math.round(Number(document.getElementById("v2StickerMaxList").value) || 100))),
      includeInPrompt: document.getElementById("v2StickerIncludePrompt").checked,
      includeBuiltinStickers: document.getElementById("v2StickerIncludeBuiltin")?.checked !== false,
      promptMaxStickers: Math.min(30, Math.max(1, Math.round(Number(document.getElementById("v2StickerPromptMax").value) || 8))),
      sendProbability: (() => {
        const e = document.getElementById("v2StickerSendProb")?.value;
        const a = e !== "" && e != null && Number.isFinite(Number(e)) ? Number(e) : 1;
        return Math.min(1, Math.max(0, Number(a.toFixed(4))));
      })(),
      collect: {
        enabled: document.getElementById("v2StickerCollectEnabled").checked,
        shareAcrossGroups: Boolean(document.getElementById("v2StickerCollectShareGroups")?.checked),
        maxPerMinute: Math.max(0, Math.round(Number(document.getElementById("v2StickerCollectPerMin").value) || 0)),
        maxPerHour: Math.max(0, Math.round(Number(document.getElementById("v2StickerCollectPerHour").value) || 0)),
        maxRemarkChars: Math.min(50, Math.max(1, Math.round(Number(document.getElementById("v2StickerCollectRemarkMax").value) || 20)))
      }
    }
  };
}
function readContextSettings() {
  return {
    context: {
      recentLimit: Math.round(Number(document.getElementById("v2ContextRecentLimit").value) || 100),
      unreadLimit: Math.round(Number(document.getElementById("v2ContextUnreadLimit").value) || 30),
      contextWindow: Math.round(Number(document.getElementById("v2ContextWindow").value) || 20),
      longMessageFold: {
        enabled: document.getElementById("v2LongMessageFoldEnabled")?.checked !== false
      }
    },
    qqFace: {
      enabled: document.getElementById("v2QqFaceEnabled")?.checked === true
    },
    feedback: {
      maxLength: Math.round(Number(document.getElementById("v2FeedbackMaxLength").value) || 500),
      notifyOwnerOnError: document.getElementById("v2FeedbackNotifyOwner").checked
    }
  };
}
async function saveV2Config(e = {}) {
  const a = e?.preserveActivePreset === true;
  const t = e?.silentAutoSave === true;
  const m = {};
  for (const [i, g] of [
    ["v2ImageMin", "maxImagesPerMinute"],
    ["v2ImageHour", "maxImagesPerHour"],
    ["v2OwnerImageMin", "ownerMaxImagesPerMinute"],
    ["v2OwnerImageHour", "ownerMaxImagesPerHour"]
  ]) {
    const v = document.getElementById(i);
    if (!v)
      continue;
    if (v.validity && !v.validity.valid) {
      if (!t)
        v.reportValidity();
      return false;
    }
    m[g] = v.value === "" ? null : Number(v.value);
  }
  const l = {};
  document.querySelectorAll("[data-v2-tool]").forEach((i) => {
    l[i.dataset.v2Tool] = i.checked;
  });
  const n = document.getElementById("v2RemindersEnabled");
  if (n)
    l.reminders = n.checked;
  const c = document.getElementById("v2MusicEnabled");
  if (c)
    l.music = c.checked;
  const u = document.getElementById("v2ConcurrencySlider");
  const o = u && u.value !== "" ? (() => {
    const i = Number(u.value);
    if (!Number.isFinite(i))
      return 2;
    const g = Math.round(i);
    return g <= 0 ? 0 : Math.min(16, Math.max(1, g));
  })() : void 0;
  const r = {
    ...o !== void 0 ? { maxConcurrentTurns: o } : {},
    enabled: document.getElementById("v2Enabled").checked,
    agentPreset: document.getElementById("v2AgentPreset").value.trim(),
    provideRecommendations: document.getElementById("v2ProvideRecommendations").checked,
    autoReplyCheckMs: Math.round(Number(document.getElementById("v2AutoReplyCheckSec").value) || 30) * 1e3,
    tools: l,
    ...readWakeSettings(),
    ...readSendSettings(m),
    ...readProactiveSettings(),
    ...readContextSettings(),
    ...readRepeatSettings(),
    longForward: {
      enabled: document.getElementById("v2LongForwardEnabled")?.checked !== false
    },
    groupWelcome: {
      enabled: document.getElementById("v2GroupWelcomeEnabled")?.checked === true,
      mode: document.getElementById("v2GroupWelcomeMode")?.value === "ai" ? "ai" : "template",
      template: (document.getElementById("v2GroupWelcomeTemplate")?.value || "").trim() || "欢迎 {name} 进群玩呀~"
    },
    ...a ? {} : { activePreset: "" },
    ...typeof collectSmartChimeFormPayload === "function" ? { smartChime: collectSmartChimeFormPayload() } : {}
  };
  v2AutoSaveInFlight = true;
  updateV2PromptOverheadCard();
  let d;
  try {
    d = await api("/api/socialV2/config", "POST", r);
  } catch (i) {
    d = { ok: false, error: i?.message ?? String(i) };
  } finally {
    v2AutoSaveInFlight = false;
  }
  const s = document.getElementById("v2ConfigMsg");
  if (s) {
    s.textContent = d && d.ok ? "✅ 已自动保存当前设置（未覆盖已存预设）" : "❌ " + (d?.error || "保存失败");
    s.className = d && d.ok ? "meta ok" : "meta err";
  }
  if (d && d.ok) {
    v2AutoSaveFailed = false;
    if (t) {
      const i = typeof d?.config?.activePreset === "string" ? d.config.activePreset : "";
      if (!a)
        syncV2PresetCards(i);
      updateV2PromptOverheadCard();
      renderV2FeatureHub();
      if (typeof syncWakeSliderLabels === "function")
        syncWakeSliderLabels();
      if (typeof renderV2WakeMonitor === "function")
        void renderV2WakeMonitor();
      if (typeof window !== "undefined" && window.__lgAppleMotion?.showAutoSaveWhisper) {
        window.__lgAppleMotion.showAutoSaveWhisper("section-social-v2");
      }
    } else {
      await loadV2Config({ preserveFocused: true });
      const i = typeof d?.config?.activePreset === "string" ? d.config.activePreset : "";
      if (!a)
        syncV2PresetCards(i);
    }
  } else {
    v2AutoSaveFailed = true;
    updateV2PromptOverheadCard();
  }
  return Boolean(d && d.ok);
}
