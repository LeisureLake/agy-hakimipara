let voiceEntries = [];
let voiceLibraryLoaded = false;
async function loadVoiceLibrary(e) {
  if (voiceLibraryLoaded && e !== true)
    return;
  const a = document.getElementById("voiceList");
  const s = document.getElementById("voiceMsg");
  try {
    const t = await api("/api/voice/list?probe=1");
    voiceEntries = Array.isArray(t.voices) ? t.voices : [];
    voiceLibraryLoaded = true;
    if (!voiceEntries.length) {
      a.innerHTML = "语音库是空的：把音频文件放进 <code>audio/</code> 后点「刷新语音库」。";
      return;
    }
    const i = t.limits || {};
    a.innerHTML = "共 " + voiceEntries.length + " 个（上限：" + (i.maxSeconds || "?") + " 秒 / " + Math.round((i.maxBytes || 0) / 1024 / 1024) + " MiB / " + (i.maxPerMinute || "?") + " 每分钟）：<br>" + voiceEntries.map((n, o) => {
      const c = n.ok === false;
      return '<label style="display:block;margin:2px 0"><input type="radio" name="voicePick" value="' + o + '"' + (o === 0 ? " checked" : "") + "> <code>" + esc(n.name) + "</code> " + (c ? "❌ " + esc(n.error || "不可用") : esc(n.detail || "")) + "</label>";
    }).join("");
  } catch (t) {
    a.textContent = "加载失败：" + (t instanceof Error ? t.message : t);
  }
  if (s)
    s.textContent = "";
}
async function sendVoiceFromConsole() {
  const e = document.getElementById("voiceMsg");
  const a = document.getElementById("voiceSendTarget").value.trim();
  const s = document.getElementById("voiceSendDryRun").checked;
  const t = document.querySelector('input[name="voicePick"]:checked');
  if (!a) {
    e.textContent = "❌ 请填发送目标（如 group:100005）";
    e.className = "meta err";
    return;
  }
  if (!t) {
    e.textContent = "❌ 先刷新语音库并选中一个音频";
    e.className = "meta err";
    return;
  }
  const i = voiceEntries[Number(t.value)];
  e.textContent = "发送中…";
  e.className = "meta";
  try {
    const n = await api("/api/voice/send", "POST", { target: a, file: i.name, dryRun: s });
    if (n.dryRun) {
      e.textContent = "✅ 校验通过（未发送）：" + (n.detail || "");
      e.className = "meta ok";
    } else if (n.ok) {
      e.textContent = "✅ 已发出 messageId=" + (n.messageId ?? "?") + (n.detail ? "（" + n.detail + "）" : "") + (n.verified ? "，已回读校验为语音段" : "，未能回读校验");
      e.className = "meta ok";
    } else {
      e.textContent = "❌ " + (n.error || "失败");
      e.className = "meta err";
    }
  } catch (n) {
    e.textContent = "❌ " + (n instanceof Error ? n.message : n);
    e.className = "meta err";
  }
}
function renderRemindersList() {
  const e = document.getElementById("v2RemCountBadge");
  if (e)
    e.textContent = remindersCache.length ? `· 共 ${remindersCache.length} 条` : "· 暂无";
  const a = document.getElementById("remListBody");
  if (!a)
    return;
  if (!remindersCache.length) {
    a.innerHTML = '<div class="meta">当前尚未设置任何持久化闹钟；在 QQ 聊天中直接告诉哈基米“每天 07:30 叫我起床”即可自动写入，也可在下方展开手动补录。</div>';
    return;
  }
  const s = { daily: "每天", weekdays: "工作日", once: "单次" };
  a.replaceChildren();
  for (const t of remindersCache) {
    const i = document.createElement("div");
    i.style.cssText = "display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;padding:10px 12px;border-radius:10px;border:1px solid var(--border-subtle);background:var(--surface-sunken);margin-bottom:8px";
    const n = document.createElement("div");
    n.style.cssText = "flex:1;min-width:min(220px,100%)";
    const o = typeof getLiveSessionDisplayName === "function" ? getLiveSessionDisplayName(t.key) : "";
    const c = document.createElement("div");
    c.style.cssText = "display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:4px";
    const u = t.scheduleType === "once" && t.date ? `${s.once} ${t.date} ${t.time}` : `${s[t.scheduleType] || t.scheduleType} ${t.time}`;
    c.innerHTML = `<span class="pill ${t.enabled ? "g" : ""}">${t.enabled ? "✅ 启用中" : "⏸ 已暂停"}</span><b>${esc(u)}</b><code>${esc(o ? `${o} (${t.key})` : t.key)}</code>` + (t.speakVoice ? '<span class="pill b">🎙️ 语音</span>' : "") + `<span class="meta">来源:${t.createdBy === "agent" ? "对话创建" : "控制台"} · 已触发 ${Number(t.triggerCount) || 0} 次</span>`;
    const g = document.createElement("div");
    g.textContent = t.message;
    n.append(c, g);
    const y = document.createElement("div");
    y.className = "row";
    y.style.gap = "6px";
    const d = document.createElement("button");
    d.type = "button";
    d.className = "small";
    d.textContent = t.enabled ? "⏸ 暂停" : "▶ 启用";
    d.addEventListener("click", async () => {
      d.disabled = true;
      try {
        const r = await api("/api/reminders/toggle", "POST", { id: t.id, enabled: !t.enabled });
        if (r?.ok) {
          remindersCache = Array.isArray(r.reminders) ? r.reminders : remindersCache;
          renderRemindersList();
        }
      } finally {
        d.disabled = false;
      }
    });
    const l = document.createElement("button");
    l.type = "button";
    l.className = "small";
    l.textContent = "🔔 测试触发";
    l.addEventListener("click", async () => {
      l.disabled = true;
      try {
        const r = await api("/api/reminders/trigger", "POST", { id: t.id });
        const p = r?.deliveryState === "queued_in_bridge" ? "⏳ 闹钟已暂存到桥接离线队列（等待引擎就绪）" : "✅ 闹钟已由 AI 引擎接单执行（QQ 实际送达以会话消息为准）";
        showConsoleToast(r?.ok ? p : "❌ " + (r?.error || r?.reason || "触发失败"));
      } finally {
        l.disabled = false;
      }
    });
    const m = document.createElement("button");
    m.type = "button";
    m.className = "small is-subtle-danger";
    m.textContent = "删除";
    m.addEventListener("click", async () => {
      m.disabled = true;
      try {
        const r = await api("/api/reminders/delete", "POST", { id: t.id });
        if (r?.ok) {
          remindersCache = Array.isArray(r.reminders) ? r.reminders : remindersCache.filter((p) => p.id !== t.id);
          renderRemindersList();
          showConsoleToast("🗑 已删除该闹钟");
        }
      } finally {
        m.disabled = false;
      }
    });
    y.append(d, l, m);
    i.append(n, y);
    a.appendChild(i);
  }
}
async function refreshReminders() {
  const e = document.getElementById("remListBody");
  if (!e)
    return;
  const a = ++remReqSeq;
  try {
    const s = await api("/api/reminders");
    if (a !== remReqSeq || !s?.ok)
      return;
    remindersCache = Array.isArray(s.reminders) ? s.reminders : [];
    renderRemindersList();
  } catch {
    globalThis.noteFallback?.("sessions:fallback:refreshReminders.api");
  }
}
document.getElementById("remRefreshBtn")?.addEventListener("click", () => void refreshReminders());
document.getElementById("remKeyPicker")?.addEventListener("change", function() {
  const e = document.getElementById("remKeyInput");
  if (e && this.value)
    e.value = this.value;
});
document.getElementById("remScheduleType")?.addEventListener("change", function() {
  const e = document.getElementById("remDateInput");
  if (e)
    e.hidden = this.value !== "once";
});
document.getElementById("remAddBtn")?.addEventListener("click", async function() {
  const e = document.getElementById("remMsg");
  const a = document.getElementById("remKeyInput")?.value?.trim() || "";
  const s = document.getElementById("remScheduleType")?.value || "daily";
  const t = document.getElementById("remTimeInput")?.value || "";
  const i = s === "once" ? document.getElementById("remDateInput")?.value || "" : "";
  const n = document.getElementById("remMessageInput")?.value?.trim() || "";
  const o = Boolean(document.getElementById("remSpeakVoice")?.checked);
  if (!a || !t || !n) {
    if (e) {
      e.textContent = "❌ 请填写目标会话、时间与提醒内容";
      e.className = "meta err";
    }
    return;
  }
  this.disabled = true;
  try {
    const c = await api("/api/reminders/add", "POST", { key: a, scheduleType: s, time: t, date: i, message: n, speakVoice: o });
    if (c?.ok) {
      remindersCache = Array.isArray(c.reminders) ? c.reminders : remindersCache;
      renderRemindersList();
      const u = document.getElementById("remMessageInput");
      if (u)
        u.value = "";
      if (e) {
        e.textContent = "✅ 已保存持久化闹钟（重启不丢失）";
        e.className = "meta ok";
      }
      showConsoleToast("✅ 闹钟已保存");
    } else if (e) {
      e.textContent = "❌ " + (c?.error || "添加失败");
      e.className = "meta err";
    }
  } finally {
    this.disabled = false;
  }
});
