function v2ToolLogCell(e, t) {
  const n = e == null ? "" : String(e);
  if (!n)
    return '<span class="meta">-</span>';
  const i = t ? summarizeToolArgs(t, n) : n, o = i.length > 100 ? i.slice(0, 100) + "…" : i;
  return `<span class="tool-log-cell" data-full="${esc(n)}" data-short="${esc(o)}" title="点击查看完整 JSON">${esc(o)}</span>`;
}
function renderV2ToolLog(e) {
  const t = document.getElementById("v2ToolLogOutput"), n = e || [];
  if (!n.length) {
    patchHtmlIfChanged(t, renderAppleEmptyState({ icon: "tray", title: "暂无工具调用记录" }));
    return;
  }
  let i = "<table><tr><th>时间</th><th>会话 key</th><th>工具名</th><th>状态</th><th>参数</th><th>错误信息</th></tr>";
  for (const o of n) {
    const a = o.time ? new Date(o.time).toLocaleString() : "-", s = esc(o.key || ""), c = esc(o.tool || "-"), l = v2ToolLogStatus(o), d = o.type === "call" ? v2ToolLogCell(o.args, o.tool) : '<span class="meta">-</span>', r = o.type === "result" ? v2ToolLogCell(o.error) : '<span class="meta">-</span>';
    i += `<tr><td>${esc(a)}</td><td>${s}</td><td>${c}</td><td>${l}</td><td>${d}</td><td>${r}</td></tr>`;
  }
  i += "</table>", t.innerHTML = i;
}
function loadV2ToolLog() {
  return api("/api/socialV2/tool-log?limit=200").then((e) => {
    renderV2ToolLog(e.entries || []);
  }).catch(() => {
    renderV2ToolLog([]);
  });
}
document.getElementById("v2ToolLogOutput").addEventListener("click", (e) => {
  const t = e.target.closest(".tool-log-cell");
  if (!t)
    return;
  const n = t.dataset.full, i = t.dataset.short;
  t.classList.contains("expanded") ? (t.classList.remove("expanded"), t.textContent = i) : (t.classList.add("expanded"), t.textContent = n);
});
function renderV2Memory() {
}
function loadV2Memory() {
}
function animateSaveBarFlag(e, t, n) {
  if (!e || !e.classList)
    return;
  const i = e.classList.contains("is-dirty") || e.classList.contains("is-saved");
  if (n) {
    e.__lgCloseTimer && (clearTimeout(e.__lgCloseTimer), e.__lgCloseTimer = 0), e.classList.remove("is-closing"), e.classList.add(t);
    return;
  }
  e.classList.remove(t);
  const o = e.classList.contains("is-dirty") || e.classList.contains("is-saved");
  if (i && !o) {
    const a = document.documentElement, s = a?.dataset?.themeVariant || "";
    if (!!(a?.classList?.contains("spring-reduced-motion") || s === "google-dark" || s === "google-light")) {
      e.classList.remove("is-closing");
      return;
    }
    e.classList.add("is-closing"), e.__lgCloseTimer && clearTimeout(e.__lgCloseTimer), e.__lgCloseTimer = setTimeout(() => {
      e.__lgCloseTimer = 0, e.classList.remove("is-closing");
    }, 185);
  }
}
typeof window < "u" && (window.__lgAnimateSaveBarFlag = animateSaveBarFlag);
const v2Dirty = /* @__PURE__ */ new Set(), V2_SELF_SAVING_CONTROL_IDS = /* @__PURE__ */ new Set([
  "v2PreSleepWaitCardMin",
  "v2PreSleepWaitMin",
  "v2MessageMergeWaitSec",
  "v2PrivateMergeWaitCardSec",
  "v2MessageMergeMaxWaitSec",
  "v2GroupWelcomeMode",
  "v2GroupWelcomeTemplate",
  "v2RepeatChainThreshold",
  "v2RepeatChainMaxChars",
  "v2RepeatChainAllowInAtOnly",
  "v2LockAgentWakeOverride"
]);
let __v2ScopedAutoSaveTimer = null;
function syncV2SaveBar() {
  typeof window < "u" && window.HakimiStore && window.HakimiStore.markDirty("social-v2", v2Dirty.size > 0);
  const e = document.getElementById("v2SaveBar"), t = document.getElementById("v2DirtyHint");
  if (!e)
    return;
  const n = v2AutoSaveFailed && v2Dirty.size > 0;
  animateSaveBarFlag(e, "is-dirty", n), t && (t.textContent = n ? `自动保存失败（${v2Dirty.size} 项待重试）` : ""), updateV2PromptOverheadCard();
}
function cancelScopedV2AutoSave() {
  __v2ScopedAutoSaveTimer && (clearTimeout(__v2ScopedAutoSaveTimer), __v2ScopedAutoSaveTimer = null);
}
typeof window < "u" && (window.__cancelScopedV2AutoSave = cancelScopedV2AutoSave);
function scheduleScopedV2AutoSave(e = 300) {
  __v2ScopedAutoSaveTimer && clearTimeout(__v2ScopedAutoSaveTimer), __v2ScopedAutoSaveTimer = setTimeout(async () => {
    __v2ScopedAutoSaveTimer = null, await saveV2Config({ silentAutoSave: !0 }) && v2Dirty.clear(), syncV2SaveBar();
  }, e);
}
function onV2ConfigEdit(e) {
  if (e && e.type === "change" && (e.__v2AutoSaveHandled = !0), typeof window < "u" && (window.__v2HydratingForm || window.__cgHydratingForm))
    return;
  const t = e.target;
  if (!(!t || !t.closest || !t.closest("#section-social-v2")) && t.matches("input,select,textarea") && t.dataset?.noAutosave !== "1") {
    if (V2_SELF_SAVING_CONTROL_IDS.has(t.id) || t.closest("#cgEditPanel, .wake-slider-bar, #v2SmartChimeSection, #v2FeatureHub, #v2GroupProactivePage, #v2OwnerProactivePage, #v2MusicConfigPage, #v2PresetEditorBar")) {
      updateV2PromptOverheadCard();
      return;
    }
    if (t.closest("[data-v2-config-scope]")) {
      if (t.id === "v2RecProb") {
        const o = document.getElementById("v2ProbSlider");
        o && (o.value = String(Math.min(30, Math.max(0, Math.round((Number(t.value) || 0) * 100)))));
      } else if (t.id === "v2MaxWakeHour") {
        const o = document.getElementById("v2HourLimitSlider");
        o && (o.value = String(Math.min(60, Math.max(5, Math.round(Number(t.value) || 12)))));
      } else if (t.id === "v2StickerSendProb") {
        const o = document.getElementById("v2StickerProbSlider");
        o && (o.value = String(Math.min(100, Math.max(0, Math.round((Number(t.value) || 0) * 100)))));
      }
      v2Dirty.add(t.id || t.dataset.v2Tool || t.name || "v2"), updateV2PromptOverheadCard();
      const n = String(t.type || "").toLowerCase(), i = t.tagName === "SELECT" || n === "checkbox" || n === "radio" || n === "range";
      if (e.type === "input" && i)
        return;
      scheduleScopedV2AutoSave(e.type === "input" ? 550 : 280);
    } else
      updateV2PromptOverheadCard();
  }
}
document.getElementById("section-social-v2")?.addEventListener("input", onV2ConfigEdit), document.getElementById("section-social-v2")?.addEventListener("change", onV2ConfigEdit);
async function saveV2ConfigAndClear() {
  if (__v2ScopedAutoSaveTimer && (clearTimeout(__v2ScopedAutoSaveTimer), __v2ScopedAutoSaveTimer = null), await saveV2Config()) {
    v2Dirty.clear(), v2AutoSaveFailed = !1;
    const t = document.getElementById("v2SaveBar");
    animateSaveBarFlag(t, "is-saved", !0), syncV2SaveBar(), setTimeout(() => {
      animateSaveBarFlag(t, "is-saved", !1);
      const n = document.getElementById("v2ConfigMsg");
      n && (n.textContent = "");
    }, 1600);
  } else
    syncV2SaveBar();
}
document.getElementById("v2ConfigSave").addEventListener("click", saveV2ConfigAndClear), document.getElementById("v2ConfigSaveTop").addEventListener("click", saveV2ConfigAndClear), document.getElementById("v2ConfigRevert")?.addEventListener("click", async () => {
  __v2ScopedAutoSaveTimer && (clearTimeout(__v2ScopedAutoSaveTimer), __v2ScopedAutoSaveTimer = null), v2Dirty.clear(), v2AutoSaveFailed = !1, await loadV2Config(), syncV2SaveBar(), showConsoleToast("↩ 已重新读取并恢复已保存参数");
}), document.getElementById("voiceRefreshBtn").addEventListener("click", () => loadVoiceLibrary(!0)), document.getElementById("voiceSendBtn").addEventListener("click", sendVoiceFromConsole);
async function refreshV2Activity() {
  try {
    const e = await api("/api/socialV2/activity"), t = document.getElementById("v2ActivityStatus");
    t.textContent = e.paused ? "已暂停" : "运行中", t.className = "v2-run-pill " + (e.paused ? "err" : "ok");
    const n = document.getElementById("v2PauseBtn"), i = document.getElementById("v2ResumeBtn");
    n && (n.hidden = !!e.paused), i && (i.hidden = !e.paused);
  } catch {
    globalThis.noteFallback?.("social-v2:fallback:refreshV2Activity.api");
  }
}
document.getElementById("v2PauseBtn").addEventListener("click", async () => {
  await api("/api/socialV2/activity", "POST", { paused: !0 }), refreshV2Activity();
}), document.getElementById("v2ResumeBtn").addEventListener("click", async () => {
  await api("/api/socialV2/activity", "POST", { paused: !1 }), refreshV2Activity();
}), document.getElementById("v2ResetBtn")?.addEventListener("click", async () => {
  if (!await uiConfirm(`确定重置二代 AI 状态？
将清空所有二代会话、唤醒配置、未读消息和定时器；工具调用日志会保留。`))
    return;
  const e = await api("/api/socialV2/reset", "POST", {}), t = document.getElementById("v2ConfigMsg"), n = e.ok ? "✅ 已重置二代状态" : "❌ " + (e.error || "失败");
  t && (t.textContent = n, t.className = e.ok ? "meta ok" : "meta err"), typeof showConsoleToast == "function" && showConsoleToast(n), refreshV2Activity(), typeof refreshSessions == "function" && refreshSessions();
}), document.getElementById("v2FeedbackLoad").addEventListener("click", async () => {
  const e = await api("/api/socialV2/feedback");
  document.getElementById("v2FeedbackOutput").textContent = JSON.stringify(e.entries || [], null, 2);
}), document.getElementById("v2FeedbackClear").addEventListener("click", async () => {
  if (!await uiConfirm("确定清空全部 AI 反馈？"))
    return;
  const e = await api("/api/socialV2/feedback-clear", "POST", {}), t = document.getElementById("v2FeedbackMsg");
  t.textContent = e.ok ? "✅ 已清空" : "❌ " + (e.error || "失败"), t.className = e.ok ? "meta ok" : "meta err", e.ok && (document.getElementById("v2FeedbackOutput").textContent = "（空）");
}), document.getElementById("v2ToolLogLoad").addEventListener("click", async () => {
  const e = document.getElementById("v2ToolLogMsg");
  e.textContent = "", await loadV2ToolLog();
}), document.getElementById("v2ToolLogClear").addEventListener("click", async () => {
  if (!await uiConfirm("确定清空全部工具调用日志？"))
    return;
  const e = await api("/api/socialV2/tool-log/clear", "POST", {}), t = document.getElementById("v2ToolLogMsg");
  t.textContent = e.ok ? "✅ 已清空" : "❌ " + (e.error || "失败"), t.className = e.ok ? "meta ok" : "meta err", renderV2ToolLog([]);
});
