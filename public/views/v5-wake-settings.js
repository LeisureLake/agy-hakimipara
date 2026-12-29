async function requestContactCache(o) {
  const e = { ...contactCacheViewEpoch };
  const c = o ? document.getElementById("obLoadContactsBtn") : null;
  const i = o ? document.getElementById("obContactsMsg") : null;
  if (c)
    c.disabled = true;
  if (i) {
    i.textContent = "正在从 OneBot 机器人读取群与好友列表…";
    i.className = "meta";
  }
  try {
    const u = await api("/api/onebot/contacts");
    if (!u || !u.ok) {
      if (i) {
        i.textContent = "⚠️ " + (u?.error || "OneBot 尚未连接，当前仅展示已配置白名单与已有会话（也可展开下方手动输入群号）");
        i.className = "meta err";
      }
      return;
    }
    const n = {};
    for (const t of u.groups || []) {
      const a = String(t.group_id || "").trim();
      if (!a)
        continue;
      const r = t.platform === "wechat" ? "wechat" : "qq";
      if (e[r] !== contactCacheViewEpoch[r])
        continue;
      const d = t.contactKey || `${r}:${a}`;
      obLoadedGroupsMeta.set(d, t);
      if (t.group_name) {
        n[`${r}:group:${a}`] = t.group_name;
        if (r === "qq")
          n[`group:${a}`] = t.group_name;
      }
    }
    const s = () => {
      for (const t of u.friends || []) {
        const a = String(t.user_id || "").trim();
        if (!a)
          continue;
        const r = t.platform === "wechat" ? "wechat" : "qq";
        if (e[r] !== contactCacheViewEpoch[r])
          continue;
        if (r === "qq" && u.self && String(u.self.user_id) === a)
          continue;
        if (r === "wechat" && u.wechatSelf && String(u.wechatSelf.user_id) === a)
          continue;
        const d = t.contactKey || `${r}:${a}`;
        obLoadedFriendsMeta.set(d, t);
        const l = t.remark || t.nickname;
        if (l) {
          n[`${r}:private:${a}`] = l;
          if (r === "qq")
            n[`private:${a}`] = l;
        }
      }
    };
    s();
    if (typeof applyLiveSessionNames === "function" && Object.keys(n).length > 0) {
      applyLiveSessionNames(n);
    }
    if (typeof refreshModelScopeNamesOnly === "function") {
      refreshModelScopeNamesOnly();
    }
    if (typeof maybeSwitchSessionsFilterForEmptySetup === "function") {
      maybeSwitchSessionsFilterForEmptySetup();
    }
    if (typeof evaluateObQuotaRisk === "function")
      evaluateObQuotaRisk();
    if (typeof renderUnifiedSessionsTable === "function")
      renderUnifiedSessionsTable();
    if (i) {
      const t = u.groups?.length || 0;
      const a = u.friends?.length || 0;
      i.textContent = `✅ 已同步 ${t} 个群聊、${a} 位好友（在下方列表切到「未启用」或「全部」即可开启新群白名单）。`;
      i.className = "meta ok";
    }
  } catch (u) {
    if (i) {
      i.textContent = "❌ " + (u?.message ?? u);
      i.className = "meta err";
    }
  } finally {
    if (c)
      c.disabled = false;
  }
}
function syncWakeSliderLabels() {
  const o = updateNode("v2ProbSlider");
  const e = updateNode("v2ProbSliderVal");
  if (o && e) {
    setLgSliderPct(o);
    const r = Math.max(0, Math.min(30, Math.round(Number(o.value) || 0)));
    e.textContent = `${r}%`;
    e.title = r === 0 ? "0%（仅点名唤醒）" : `${r}%（约每 ${Math.max(1, Math.round(100 / r))} 句接 1 次）`;
  }
  const c = updateNode("v2HourLimitSlider");
  const i = updateNode("v2HourLimitSliderVal");
  if (c && i) {
    setLgSliderPct(c);
    const r = Math.max(5, Math.min(60, Math.round(Number(c.value) || 12)));
    const d = Math.max(r * 3, 60);
    i.textContent = `${r} 次/时`;
    i.title = `${r} 次/时（@ 独立保底 ${d} 次）`;
  }
  const u = updateNode("v2StickerProbSlider");
  const n = updateNode("v2StickerProbSliderVal");
  if (u && n) {
    setLgSliderPct(u);
    const r = Math.max(0, Math.min(100, Math.round(Number(u.value) ?? 100)));
    n.textContent = `${r}%`;
    n.title = r === 0 ? "0%（已硬性禁发表情包）" : r >= 100 ? "100%（不限，按语境自主发）" : `${r}%（最多 ${r}% 回复回合允许配表情）`;
  }
  const s = updateNode("v2ConcurrencySlider");
  const t = updateNode("v2ConcurrencySliderVal");
  const a = updateNode("v2ConcurrencyRiskNote");
  if (s && t) {
    setLgSliderPct(s);
    const r = s.value === "" ? 2 : Number(s.value);
    const d = r === 0 ? 0 : Number.isFinite(r) && r > 0 ? Math.min(16, Math.max(1, Math.round(r))) : 2;
    const l = (p, S) => {
      if (!p)
        return;
      p.classList.remove("apple-fg-red", "apple-fg-amber", "apple-fg-blue");
      if (S)
        p.classList.add(S);
      p.style.color = "";
    };
    if (d === 0) {
      t.textContent = "0（∞ 不限）";
      t.title = "0（∞ 无限制 · 高风险）";
      l(t, "apple-fg-red");
      if (a) {
        a.textContent = "🚨 无限制并发（0）：所有群聊与私聊消息立即并行唤醒，极易触发上游 API 429 限流/熔断与高额度消耗！";
        l(a, "apple-fg-red");
      }
    } else if (d <= 2) {
      t.textContent = `${d} 路并发`;
      t.title = `${d} 路并发（推荐默认，超限自动排队）`;
      l(t, "apple-fg-blue");
      if (a) {
        a.textContent = `默认 ${d} 路并发最稳：多群或群聊+私聊超出时自动排队依次回复，不会丢消息。`;
        l(a, "");
      }
    } else if (d <= 6) {
      t.textContent = `${d} 路并发`;
      t.title = `${d} 路并发（注意限流风险）`;
      l(t, "apple-fg-amber");
      if (a) {
        a.textContent = `⚠️ 风险提示：并发调高至 ${d} 路会加快多群响应，但会提高瞬时 Token 消耗与触发上游 429 限流的概率，建议按实际活跃群数适度设置。`;
        l(a, "apple-fg-amber");
      }
    } else {
      t.textContent = `${d} 路并发`;
      t.title = `${d} 路并发（高风险）`;
      l(t, "apple-fg-red");
      if (a) {
        a.textContent = `🚨 高并发风险警告：同时并发 ${d} 个会话极易触发上游 API 429 限流/熔断保护并快速消耗周额度，仅建议临时测试或高配额度下使用！`;
        l(a, "apple-fg-red");
      }
    }
  }
  syncSmartChimeSliderLabels();
}
function syncSmartChimeSliderLabels() {
  const o = [
    ["v2ScChimeProb", "v2ScChimeProbVal"],
    ["v2ScPrivVoiceProb", "v2ScPrivVoiceProbVal"],
    ["v2ScGroupVoiceProb", "v2ScGroupVoiceProbVal"],
    ["v2ScPrivStickerProb", "v2ScPrivStickerProbVal"],
    ["v2ScGroupStickerProb", "v2ScGroupStickerProbVal"]
  ];
  for (const [i, u] of o) {
    const n = updateNode(i);
    const s = updateNode(u);
    if (n)
      setLgSliderPct(n);
    if (n && s) {
      const t = Math.max(0, Math.min(100, Math.round(Number(n.value) || 0)));
      s.textContent = `${t}%`;
    }
  }
  const e = updateNode("v2ScTopicThreshold");
  const c = updateNode("v2ScTopicThresholdVal");
  if (e)
    setLgSliderPct(e);
  if (e && c) {
    const i = Math.max(0, Math.min(1, Number(e.value) || 0));
    c.textContent = i === 0 ? "0" : i.toFixed(2);
  }
}
function collectSmartChimeFormPayload() {
  const o = (u, n) => {
    const s = updateNode(u);
    const t = s && s.value !== "" && Number.isFinite(Number(s.value)) ? Number(s.value) : n;
    return Math.min(1, Math.max(0, Math.round(t) / 100));
  };
  const e = (u, n, s, t) => {
    const a = updateNode(u);
    const r = a && a.value !== "" && Number.isFinite(Number(a.value)) ? Number(a.value) : n;
    return Math.min(t, Math.max(s, Math.round(r)));
  };
  const c = updateNode("v2ScTopicThreshold");
  const i = c && c.value !== "" && Number.isFinite(Number(c.value)) ? Number(c.value) : 0.25;
  return {
    autoAsrEnabled: updateNode("v2AutoAsrEnabled")?.checked !== false,
    chimeProbability: o("v2ScChimeProb", 20),
    topicRelevanceThreshold: Math.min(1, Math.max(0, Math.round(i * 100) / 100)),
    privateAutoVoiceProb: o("v2ScPrivVoiceProb", 0),
    groupAutoVoiceProb: o("v2ScGroupVoiceProb", 0),
    privateAutoStickerProb: o("v2ScPrivStickerProb", 25),
    groupAutoStickerProb: o("v2ScGroupStickerProb", 20),
    chimeCooldownSec: e("v2ScCooldownSec", 30, 0, 3600),
    nonOwnerHourlyCap: e("v2ScNonOwnerHourlyCap", 15, 0, 500),
    streakMaxReplies: e("v2ScStreakMax", 6, 0, 50),
    streakWindowSec: e("v2ScStreakWindowSec", 180, 10, 3600),
    burstMaxReplies: e("v2ScBurstMax", 10, 0, 200),
    burstWindowSec: e("v2ScBurstWindowSec", 120, 10, 3600),
    noOwnerStreakBrake: e("v2ScNoOwnerBrake", 6, 0, 200),
    autoVoiceMaxChars: e("v2ScAutoVoiceMaxChars", 60, 5, 300),
    nightQuietStartHour: e("v2ScNightStart", 1, 0, 24),
    nightQuietEndHour: e("v2ScNightEnd", 8, 0, 24)
  };
}
function fillSmartChimeForm(o) {
  const e = o && typeof o === "object" ? o : {};
  const c = updateNode("v2AutoAsrEnabled");
  if (c)
    c.checked = e.autoAsrEnabled !== false;
  const i = (s, t, a) => {
    const r = updateNode(s);
    if (!r)
      return;
    const d = Number.isFinite(Number(t)) ? Math.round(Math.min(1, Math.max(0, Number(t))) * 100) : a;
    r.value = String(d);
  };
  i("v2ScChimeProb", e.chimeProbability, 20);
  i("v2ScPrivVoiceProb", e.privateAutoVoiceProb, 0);
  i("v2ScGroupVoiceProb", e.groupAutoVoiceProb, 0);
  i("v2TtsPrivAutoVoiceProb", e.privateAutoVoiceProb, 0);
  i("v2TtsGroupAutoVoiceProb", e.groupAutoVoiceProb, 0);
  i("v2ScPrivStickerProb", e.privateAutoStickerProb, 25);
  i("v2ScGroupStickerProb", e.groupAutoStickerProb, 20);
  const u = updateNode("v2ScTopicThreshold");
  if (u) {
    const s = Number.isFinite(Number(e.topicRelevanceThreshold)) ? Math.min(1, Math.max(0, Number(e.topicRelevanceThreshold))) : 0.25;
    u.value = String(s);
  }
  const n = (s, t, a) => {
    const r = updateNode(s);
    if (!r)
      return;
    r.value = String(Number.isFinite(Number(t)) ? Math.round(Number(t)) : a);
  };
  n("v2ScCooldownSec", e.chimeCooldownSec, 30);
  n("v2ScNonOwnerHourlyCap", e.nonOwnerHourlyCap, 15);
  n("v2ScStreakMax", e.streakMaxReplies, 6);
  n("v2ScStreakWindowSec", e.streakWindowSec, 180);
  n("v2ScBurstMax", e.burstMaxReplies, 10);
  n("v2ScBurstWindowSec", e.burstWindowSec, 120);
  n("v2ScNoOwnerBrake", e.noOwnerStreakBrake, 6);
  n("v2ScAutoVoiceMaxChars", e.autoVoiceMaxChars, 60);
  n("v2TtsAutoVoiceMaxChars", e.autoVoiceMaxChars, 60);
  n("v2ScNightStart", e.nightQuietStartHour, 1);
  n("v2ScNightEnd", e.nightQuietEndHour, 8);
  syncSmartChimeSliderLabels();
  if (typeof syncTtsSliderLabels === "function")
    syncTtsSliderLabels();
}
function scheduleWakeSlidersAutoSave() {
  if (typeof window !== "undefined" && window.__v2HydratingForm)
    return;
  if (__v2WakeSlidersAutoSaveTimer)
    clearTimeout(__v2WakeSlidersAutoSaveTimer);
  const o = updateNode("v2SliderMsg");
  if (o) {
    o.textContent = "自动保存中…";
    o.className = "meta";
  }
  __v2WakeSlidersAutoSaveTimer = setTimeout(async () => {
    __v2WakeSlidersAutoSaveTimer = null;
    const e = collectWakeSlidersPayload(true);
    if (!e)
      return;
    try {
      const c = await api("/api/socialV2/config", "POST", e.body);
      if (c && c.ok) {
        const i = typeof c?.config?.activePreset === "string" ? c.config.activePreset : "";
        if (typeof syncV2PresetCards === "function")
          syncV2PresetCards(i);
        else if (typeof markV2ManualPresetState === "function")
          markV2ManualPresetState();
        if (typeof updateV2PromptOverheadCard === "function")
          updateV2PromptOverheadCard();
        if (typeof renderV2WakeMonitor === "function")
          void renderV2WakeMonitor();
        if (typeof window !== "undefined" && window.__lgAppleMotion?.showAutoSaveWhisper) {
          window.__lgAppleMotion.showAutoSaveWhisper("section-social-v2");
        }
        const u = e.stickerProb !== null ? ` · 表情 ${Math.round(e.stickerProb * 100)}%` : "";
        const n = e.concVal !== null ? e.concVal === 0 ? " · 并发不限" : ` · 并发 ${e.concVal} 路` : "";
        if (o) {
          o.textContent = `✅ 已自动保存：接话 ${Math.round(e.prob * 100)}% · ${e.hourLimit} 次/时${u}${n}`;
          o.className = "meta ok";
        }
      } else if (o) {
        o.textContent = "❌ " + (c?.error || "自动保存失败");
        o.className = "meta err";
      }
    } catch (c) {
      if (o) {
        o.textContent = "❌ " + (c?.message ?? c);
        o.className = "meta err";
      }
    }
  }, 260);
}
updateNode("v2ProbSlider")?.addEventListener("input", function() {
  const o = updateNode("v2RecProb");
  if (o)
    o.value = (Number(this.value) / 100).toFixed(2);
  syncWakeSliderLabels();
  if (typeof updateV2PromptOverheadCard === "function")
    updateV2PromptOverheadCard();
});
updateNode("v2HourLimitSlider")?.addEventListener("input", function() {
  const o = updateNode("v2MaxWakeHour");
  if (o)
    o.value = String(this.value);
  syncWakeSliderLabels();
  if (typeof updateV2PromptOverheadCard === "function")
    updateV2PromptOverheadCard();
});
updateNode("v2StickerProbSlider")?.addEventListener("input", function() {
  const o = Math.max(0, Math.min(100, Math.round(Number(this.value) || 0)));
  const e = updateNode("v2StickerSendProb");
  if (e)
    e.value = (o / 100).toFixed(2);
  if (document.documentElement?.dataset?.devMode !== "1") {
    const c = updateNode("v2ScPrivStickerProb");
    const i = updateNode("v2ScGroupStickerProb");
    if (c)
      c.value = String(o);
    if (i)
      i.value = String(o);
  }
  syncWakeSliderLabels();
  if (typeof updateV2PromptOverheadCard === "function")
    updateV2PromptOverheadCard();
});
updateNode("v2ConcurrencySlider")?.addEventListener("input", function() {
  syncWakeSliderLabels();
});
