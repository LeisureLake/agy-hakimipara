function shouldExpandLiveThinking() {
  const e = document.getElementById("liveExpandThinking");
  return e ? Boolean(e.checked) : true;
}
function shouldTranslateLiveThinking() {
  const e = document.getElementById("liveTranslateThinking");
  return e ? Boolean(e.checked) : true;
}
function stripLiveThinkingIdentifiers(e) {
  return String(e || "").replace(/\bhttps?:\S+/gi, " ").replace(/\b(?:qq|wechat|bili|douyin|group|private|conv|session)[-_:]\S+/gi, " ").replace(/\b[A-Za-z0-9]*_[A-Za-z0-9_]+\b/g, " ").replace(/\b[a-z]+[A-Z][A-Za-z0-9]*\b/g, " ");
}
function looksLikeEnglishThinking(e) {
  const t = String(e || "").trim();
  if (!t)
    return false;
  const i = stripLiveThinkingIdentifiers(t);
  const n = (i.match(/[A-Za-z]/g) || []).length;
  const a = (i.match(/[\u4e00-\u9fff]/g) || []).length;
  if (n < 10)
    return false;
  const r = /\b[A-Za-z]{2,}(?:'[A-Za-z]+)?\s+[A-Za-z]{1,}(?:'[A-Za-z]+)?\s+[A-Za-z]{2,}\b/.test(i);
  const l = /\b(?:the|and|for|with|that|this|from|user|let's|lets|should|need|will|check|reply|send|message|because|since|about|want|wants|asking|asked|thinking|response)\b/i.test(i);
  if (r || l)
    return true;
  if (a >= 8 && a * 2 >= n)
    return false;
  return true;
}
const thinkingTranslateTimers = /* @__PURE__ */ new WeakMap();
let nextThinkingTranslateSeq = 0;
function updateThinkingTitleBadge(e, t = "") {
  const i = e?.closest?.("details.live-block-thinking");
  const n = i?.querySelector?.(".live-thinking-title");
  if (!n)
    return;
  const a = Boolean(i?.classList?.contains("is-thinking"));
  const r = a ? "🧠 正在思考中…" : "💭 思考过程";
  n.textContent = t ? `${r} · ${t}` : r;
}
function applyThinkingBlockDisplay(e, t) {
  if (!e)
    return;
  const i = e.dataset?.origText ?? e.textContent ?? "";
  const n = e.dataset?.zhText ?? "";
  const a = shouldTranslateLiveThinking() && Boolean(n);
  const r = a ? n : i;
  e.textContent = r;
  if (t) {
    t.textContent = summarizeLiveThinkingTail(r);
  }
  updateThinkingTitleBadge(e, a ? "已中译" : "");
}
function requestThinkingBlockTranslate(e, t, { immediate: i = false, retryCount: n = 0 } = {}) {
  if (!e || !shouldTranslateLiveThinking())
    return;
  const a = String(e.dataset?.origText ?? e.textContent ?? "");
  if (!looksLikeEnglishThinking(a))
    return;
  if (e.dataset?.zhOrigSnapshot === a && e.dataset?.zhText) {
    applyThinkingBlockDisplay(e, t);
    return;
  }
  const r = thinkingTranslateTimers.get(e);
  if (r) {
    clearTimeout(r);
    thinkingTranslateTimers.delete(e);
  }
  const l = async () => {
    thinkingTranslateTimers.delete(e);
    if (!shouldTranslateLiveThinking())
      return;
    await translateLiveBlock(e, t, n);
  };
  if (i || !e.dataset?.zhText && !e.dataset?.trSeq && a.length >= 48) {
    void l();
    return;
  }
  const s = setTimeout(() => {
    void l();
  }, THINKING_TRANSLATE_DEBOUNCE_MS);
  thinkingTranslateTimers.set(e, s);
}
function summarizeLiveThinkingTail(e) {
  const t = String(e || "").trim();
  if (!t)
    return "";
  const i = t.split(/\r?\n/).map((a) => a.trim()).filter(Boolean);
  const n = i.length ? i[i.length - 1] : t;
  return n.length > 48 ? n.slice(0, 48) + "…" : n;
}
function retryLiveTranslation(e, t, i) {
  updateThinkingTitleBadge(e, e.dataset?.zhText ? "已中译" : "");
  if (i < 1) {
    const n = setTimeout(() => {
      requestThinkingBlockTranslate(e, t, { immediate: true, retryCount: i + 1 });
    }, 1500);
    thinkingTranslateTimers.set(e, n);
  }
}
function renderLiveToolsSummary(e, t, i) {
  t.hidden = false;
  const n = Boolean(e.el?.classList.contains("is-tools-expanded"));
  const a = [
    ...new Set(i.map((o) => String(o.label || "").replace(/^[^\u4e00-\u9fa5A-Za-z0-9]+/, "").trim()).filter(Boolean))
  ];
  const r = a.slice(0, 4).join(" · ") + (a.length > 4 ? " …" : "");
  const l = i.filter((o) => o.isError).length;
  const s = '<svg class="lg-sf-ico" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76Z"/></svg>';
  t.innerHTML = `${s}<span>内部动作 ${i.length} 步（${esc(r || "工具调用")}）${l ? ` · 失败 ${l}` : ""} · ${n ? "点击收起" : "点击展开详情"}</span>`;
}
const LIVE_TOOL_LABELS = Object.freeze({
  qq_get_recent_messages: "📖 读取群聊记录",
  qq_get_unread_messages: "📬 读取未读消息",
  qq_get_prompt: "🪪 加载角色与设定",
  qq_get_message_images: "🖼️ 查看图片",
  qq_get_message_video: "🎬 查看视频",
  qq_get_message_audio: "🎧 听取语音",
  qq_get_forward_msg: "📑 展开合并转发",
  qq_search_history: "🔎 检索历史消息",
  qq_get_history_context: "🕒 回溯上下文",
  qq_send_burst: "💬 发送回复",
  qq_send_message: "💬 发送消息",
  qq_send_group_message: "💬 发送群消息",
  qq_send_private_message: "💬 发送私聊消息",
  qq_reply: "💬 引用回复",
  qq_speak: "🔊 发送语音",
  qq_send_sticker: "🖼️ 发送表情包",
  qq_send_self_image: "📸 发送自拍图",
  qq_send_generated_image: "🎨 发送生成图",
  qq_send_web_image: "🖼️ 发送网络图",
  qq_extract_and_send_video: "🎬 提取外链视频",
  qq_codex_generate_image: "🎨 绘制图片",
  qq_list_stickers: "🗂️ 查看可用表情",
  qq_collect_sticker: "⭐ 收藏群友表情",
  qq_send_poke: "👉 拍一拍",
  qq_react_emoji: "✨ 回应表情",
  qq_mark_read: "✅ 标记已读",
  qq_set_wake_config: "🌙 调整潜水状态",
  qq_wait_for_messages: "👂 沉睡前观察",
  qq_social_state: "📊 查看会话状态",
  qq_memory_append: "📝 写入记忆",
  qq_memory_query: "🧠 回忆检索",
  qq_shared_memory_list: "🔗 读取共享记忆",
  qq_shared_memory_add: "🔗 写入共享记忆",
  qq_slang_query: "🗣️ 查询群黑话",
  qq_slang_submit: "📚 提交新黑话",
  qq_roll_dice: "🎲 跑团掷骰",
  qq_trpg_sheet: "📜 读写跑团卡",
  qq_schedule_view: "🗓️ 查看今日日程",
  qq_schedule_adjust: "🗓️ 调整今日安排",
  qq_reminder_add: "⏰ 添加提醒",
  qq_reminder_list: "⏰ 查看提醒",
  qq_reminder_remove: "⏰ 移除提醒",
  web_search: "🌐 联网求真搜索",
  web_fetch: "🌐 读取网页内容",
  bili_send_dm: "📺 发送B站私信",
  bili_reply_comment: "📺 回复B站评论",
  douyin_comment_video: "🎵 评论抖音视频",
  douyin_reply_dm: "🎵 回复抖音私信",
  invoke_subagent: "🤖 调度子代理"
});
function isImageSubagentCall(e, t) {
  const i = normalizeLiveToolName(e);
  if (i !== "invoke_subagent")
    return false;
  let n = t;
  if (typeof n === "string") {
    try {
      n = JSON.parse(n);
    } catch {
      n = {};
    }
  }
  const a = String(n?.TypeName || n?.typeName || n?.type_name || "").trim().toLowerCase();
  return a === "image-generator";
}
function finalizeActiveThinkingBlock(e) {
  if (!e)
    return;
  const t = e.activeThinkingEl;
  const i = e.activeThinkingPreviewEl;
  if (e.activeThinkingDetails)
    e.activeThinkingDetails.classList.remove("is-thinking");
  if (e.activeThinkingTitleEl) {
    const n = shouldTranslateLiveThinking() && Boolean(t?.dataset?.zhText);
    e.activeThinkingTitleEl.textContent = n ? "💭 思考过程 · 已中译" : "💭 思考过程";
  }
  if (t) {
    t.classList.remove("live-streaming");
    requestThinkingBlockTranslate(t, i, { immediate: true });
  }
}
function liveFormatJson(e) {
  if (e === void 0 || e === null || e === "")
    return "";
  if (typeof e === "string") {
    try {
      return JSON.stringify(JSON.parse(e), null, 2);
    } catch {
      return e;
    }
  }
  try {
    return JSON.stringify(e, null, 2);
  } catch {
    return String(e);
  }
}
function liveSummarizeArgs(e, t) {
  if (t === void 0 || t === null || t === "")
    return "";
  try {
    const n = typeof summarizeToolArgs === "function" ? summarizeToolArgs(e, t) : "";
    if (n)
      return n.length > 90 ? n.slice(0, 90) + "…" : n;
  } catch {
    globalThis.noteFallback?.("live:fallback:liveSummarizeArgs.summarizeToolArgs");
  }
  const i = typeof t === "string" ? t : (() => {
    try {
      return JSON.stringify(t);
    } catch {
      return String(t);
    }
  })();
  return i.length > 90 ? i.slice(0, 90) + "…" : i;
}
function appendLiveThinking(e, t) {
  const i = String(t.delta ?? "");
  if (!i)
    return;
  e.running = true;
  e.statusPill.className = "pill b";
  e.statusPill.textContent = "思考中";
  if (e.lastBlockType !== "thinking" || !e.activeThinkingEl) {
    clearLiveStreamingMarkers(e);
    const a = document.createElement("details");
    a.className = "live-block-thinking is-thinking";
    a.open = shouldExpandLiveThinking();
    const r = document.createElement("summary");
    const l = document.createElement("span");
    l.className = "live-thinking-title";
    l.textContent = "🧠 正在思考中…";
    const s = document.createElement("span");
    s.className = "live-thinking-preview";
    const o = document.createElement("span");
    o.className = "live-thinking-meta";
    o.textContent = "0 字";
    r.append(l, s, o);
    const c = document.createElement("div");
    c.className = "live-block-thinking-body live-streaming";
    a.append(r, c);
    e.bodyEl.appendChild(a);
    e.activeThinkingEl = c;
    e.activeThinkingEl.dataset.origText = "";
    e.activeThinkingDetails = a;
    e.activeThinkingTitleEl = l;
    e.activeThinkingPreviewEl = s;
    e.activeThinkingMetaEl = o;
    e.activeThinkingChars = 0;
    e.activeTextEl = null;
    e.lastBlockType = "thinking";
  }
  const n = (e.activeThinkingEl.dataset.origText || "") + i;
  e.activeThinkingEl.dataset.origText = n;
  e.activeThinkingChars = n.length;
  applyThinkingBlockDisplay(e.activeThinkingEl, e.activeThinkingPreviewEl);
  if (e.activeThinkingMetaEl) {
    e.activeThinkingMetaEl.textContent = `${e.activeThinkingChars} 字`;
  }
  e.activeThinkingEl.scrollTop = e.activeThinkingEl.scrollHeight;
  if (shouldTranslateLiveThinking() && !thinkingTranslateTimers.has(e.activeThinkingEl)) {
    requestThinkingBlockTranslate(e.activeThinkingEl, e.activeThinkingPreviewEl, { immediate: false });
  }
  updateLiveTurnActivityBar(e, `正在思考中（已生成 ${e.activeThinkingChars} 字）`, { show: true });
  ensureLiveActivityTicker();
  return true;
}
function appendLiveText(e, t) {
  const i = String(t.delta ?? "");
  if (!i)
    return;
  e.hasTextDelta = true;
  e.running = true;
  e.statusPill.className = "pill b";
  e.statusPill.textContent = "回复中";
  if (e.lastBlockType !== "text" || !e.activeTextEl) {
    clearLiveStreamingMarkers(e);
    const n = document.createElement("div");
    n.className = "live-block-text live-streaming";
    e.bodyEl.appendChild(n);
    e.activeTextEl = n;
    e.activeThinkingEl = null;
    e.activeThinkingDetails = null;
    e.activeThinkingTitleEl = null;
    e.activeThinkingPreviewEl = null;
    e.activeThinkingMetaEl = null;
    e.lastBlockType = "text";
  }
  e.activeTextEl.textContent += i;
  updateLiveTurnActivityBar(e, "正在输出回复…", { show: true });
  ensureLiveActivityTicker();
  return true;
}
function attachLiveTool(e, t) {
  clearLiveStreamingMarkers(e);
  e.running = true;
  e.lastBlockType = "tool";
  e.activeTextEl = null;
  e.activeThinkingEl = null;
  e.activeThinkingDetails = null;
  e.activeThinkingTitleEl = null;
  e.activeThinkingPreviewEl = null;
  e.activeThinkingMetaEl = null;
  e.statusPill.className = "pill b";
  e.statusPill.textContent = "工具中";
  const i = translateLiveToolName(t.toolName, t.args);
  if (isImageSubagentCall(t.toolName, t.args)) {
    e.imageSubagentCalled = true;
    renderLiveDecisionBox(e, { final: false });
  }
  updateLiveTurnActivityBar(e, `正在执行：${i}…`, { show: true });
  ensureLiveActivityTicker();
  const n = document.createElement("details");
  n.className = "live-tool-card";
  const a = document.createElement("summary");
  const r = document.createElement("span");
  r.className = "pill b";
  r.textContent = "执行中";
  const l = document.createElement("code");
  l.textContent = i;
  l.title = String(t.toolName || "tool");
  const s = document.createElement("span");
  s.className = "live-tool-summary-arg";
  s.textContent = liveSummarizeArgs(t.toolName, t.args);
  const o = document.createElement("span");
  o.className = "live-tool-dur";
  a.append(r, l, s, o);
  const c = document.createElement("div");
  c.className = "live-tool-detail";
  const u = document.createElement("div");
  u.className = "live-tool-detail-label";
  u.textContent = "调用参数";
  const m = document.createElement("pre");
  m.textContent = liveFormatJson(t.args) || "{}";
  c.append(u, m);
  n.append(a, c);
  appendLiveToolCard(e, n);
  const g = extractLiveSpokenEntries(t.toolName, t.args);
  const d = g.map((T) => ({ text: T, failed: false }));
  if (d.length) {
    e.spokenEntries.push(...d);
    renderLiveDecisionBox(e, { final: false });
  }
  const h = { rawName: String(t.toolName || ""), label: i, done: false, isError: false };
  e.toolsList.push(h);
  updateLiveToolsSummary(e);
  e.openTools.push({
    toolName: String(t.toolName || ""),
    card: n,
    pill: r,
    durEl: o,
    detail: c,
    done: false,
    spokenRefs: d,
    toolMeta: h
  });
}
function finishLiveTool(e, t) {
  const i = String(t.toolName || "");
  let n = [...e.openTools].reverse().find((s) => !s.done && (!i || s.toolName === i));
  if (!n)
    n = [...e.openTools].reverse().find((s) => !s.done);
  const a = Boolean(t.isError || t.error);
  const r = Number.isFinite(Number(t.durationSeconds)) ? `${Number(t.durationSeconds).toFixed(2)}s` : "";
  const l = t.error ? typeof t.error === "string" ? t.error : liveFormatJson(t.error) : liveFormatJson(t.output);
  if (n) {
    n.done = true;
    if (n.toolMeta) {
      n.toolMeta.done = true;
      n.toolMeta.isError = a;
    }
    if (Array.isArray(n.spokenRefs) && n.spokenRefs.length) {
      for (const c of n.spokenRefs)
        c.failed = a;
      renderLiveDecisionBox(e, { final: !e.running });
    }
    n.pill.className = "pill " + (a ? "r" : "g");
    n.pill.textContent = a ? "失败/拦截" : "完成";
    if (r)
      n.durEl.textContent = r;
    if (a) {
      n.card.classList.add("is-error");
      n.card.open = true;
    }
    const s = document.createElement("div");
    s.className = "live-tool-detail-label";
    s.textContent = a ? "错误 / 拦截输出" : "返回结果";
    const o = document.createElement("pre");
    o.textContent = l || "（空）";
    n.detail.append(s, o);
    updateLiveToolsSummary(e);
  } else {
    const s = translateLiveToolName(i);
    const o = document.createElement("details");
    o.className = "live-tool-card" + (a ? " is-error" : "");
    if (a)
      o.open = true;
    const c = document.createElement("summary");
    const u = document.createElement("span");
    u.className = "pill " + (a ? "r" : "g");
    u.textContent = a ? "失败/拦截" : "返回";
    const m = document.createElement("code");
    m.textContent = s;
    m.title = i || "tool";
    const g = document.createElement("span");
    g.className = "live-tool-dur";
    g.textContent = r;
    c.append(u, m, g);
    const d = document.createElement("div");
    d.className = "live-tool-detail";
    const h = document.createElement("pre");
    h.textContent = l || "（空）";
    d.appendChild(h);
    o.append(c, d);
    appendLiveToolCard(e, o);
    e.toolsList.push({ rawName: i, label: s, done: true, isError: a });
    updateLiveToolsSummary(e);
  }
  if (e.running && !e.openTools.some((s) => !s.done)) {
    e.statusPill.className = "pill b";
    e.statusPill.textContent = "思考中";
    updateLiveTurnActivityBar(e, `${translateLiveToolName(i)}已完成，继续思考中…`, { show: true });
  }
}
function failLiveTurn(e, t) {
  clearLiveStreamingMarkers(e);
  e.running = false;
  updateLiveTurnActivityBar(e, "", { show: false });
  stopLiveActivityTickerIfIdle();
  e.el.classList?.remove("is-running", "is-done", "is-aborted");
  e.el.classList?.add("is-error");
  e.statusPill.className = "pill r";
  e.statusPill.textContent = "出错";
  const i = document.createElement("div");
  i.className = "live-turn-error";
  i.textContent = String(t.error || "回合执行出错");
  e.bodyEl.appendChild(i);
  renderLiveDecisionBox(e, { final: true, aborted: true });
}
function abortLiveTurn(e, t) {
  clearLiveStreamingMarkers(e);
  e.running = false;
  updateLiveTurnActivityBar(e, "", { show: false });
  stopLiveActivityTickerIfIdle();
  e.el.classList?.remove("is-running", "is-done", "is-error");
  e.el.classList?.add("is-aborted");
  e.statusPill.className = "pill r";
  e.statusPill.textContent = "已中止";
  const i = document.createElement("div");
  i.className = "live-turn-error";
  i.textContent = String(t.error || "回合已被中止");
  e.bodyEl.appendChild(i);
  renderLiveDecisionBox(e, { final: true, aborted: true });
}
