const OV_LIVE_TOOL_LABELS = Object.freeze({
  qq_send_message: "发送消息",
  qq_send_group_message: "发送消息",
  qq_send_private_message: "发送私聊",
  qq_reply: "引用回复",
  qq_send_burst: "分段连发",
  qq_mark_read: "标记已读",
  qq_send_sticker: "表情包",
  qq_list_stickers: "挑选表情",
  qq_get_sticker_image: "查看表情",
  qq_collect_sticker: "收藏表情",
  qq_get_unread_messages: "查看未读",
  qq_get_recent_messages: "查看消息",
  qq_get_message_detail: "查看详情",
  qq_get_message_images: "看图",
  qq_get_message_video: "看视频",
  qq_get_message_audio: "听语音",
  qq_get_forward_msg: "看转发",
  qq_speak: "发送语音",
  qq_send_poke: "拍一拍",
  qq_react_emoji: "贴表情",
  qq_memory_append: "写入记忆",
  qq_memory_query: "回忆记忆",
  qq_memory_remove: "清理记忆",
  qq_shared_memory_list: "查看共享记忆",
  qq_shared_memory_add: "写入共享记忆",
  qq_search_history: "查历史",
  qq_get_history_context: "翻聊天记录",
  qq_send_self_image: "发自拍",
  qq_send_generated_image: "生成图片",
  qq_send_web_image: "搜图发送",
  qq_extract_and_send_video: "提取视频",
  qq_codex_generate_image: "绘图",
  qq_set_wake_config: "调整潜水",
  qq_social_state: "查看群态",
  qq_get_active_members: "查看活跃群友",
  qq_get_group_members: "查看群成员",
  qq_slang_query: "查黑话",
  qq_slang_submit: "记录黑话",
  qq_trpg_sheet: "TRPG 跑团",
  qq_roll_dice: "掷骰子",
  bili_read_video: "看B站视频",
  bili_search_videos: "搜B站",
  bili_reply_comment: "B站回复",
  bili_send_dm: "B站私信",
  douyin_open: "看抖音",
  douyin_open_video: "刷抖音",
  douyin_observe: "看抖音画面",
  douyin_comment_video: "抖音评论"
});
const OV_LIVE_REPLY_TOOLS = /* @__PURE__ */ new Set([
  "qq_send_message",
  "qq_send_group_message",
  "qq_send_private_message",
  "qq_reply",
  "qq_send_burst",
  "qq_send_sticker",
  "qq_speak",
  "qq_send_poke",
  "qq_react_emoji",
  "qq_send_self_image",
  "qq_send_generated_image",
  "qq_send_web_image",
  "qq_extract_and_send_video"
]);
function normalizeOvLiveToolName(a) {
  const t = String(a || "").trim();
  if (!t)
    return "";
  const _ = t.lastIndexOf("__");
  return _ >= 0 ? t.slice(_ + 2) : t;
}
function translateOvLiveTool(a) {
  const t = normalizeOvLiveToolName(a);
  if (!t)
    return "调用工具";
  if (OV_LIVE_TOOL_LABELS[t])
    return OV_LIVE_TOOL_LABELS[t];
  if (t.startsWith("bili_"))
    return "B站互动";
  if (t.startsWith("douyin_"))
    return "刷抖音";
  if (t.includes("memory"))
    return "读写记忆";
  if (t.includes("history"))
    return "查历史";
  if (t.includes("sticker"))
    return "表情包";
  if (t.includes("image"))
    return "处理图片";
  return "调用工具";
}
function isOvReplyTool(a) {
  return OV_LIVE_REPLY_TOOLS.has(normalizeOvLiveToolName(a));
}
function groupOverviewTurns(a) {
  const t = /* @__PURE__ */ new Map();
  const _ = Array.isArray(a.history) ? a.history : [];
  for (const i of _) {
    if (!i || typeof i !== "object" || i.type === "model_changed")
      continue;
    const l = String(i.key || i.sessionId || "").trim();
    if (!l)
      continue;
    const c = i.turnId ? String(i.turnId) : `${l}:turn`;
    const d = Number(i.ts) || 0;
    let e = t.get(c);
    if (!e) {
      e = {
        turnKey: c,
        sessionKey: l,
        model: "",
        ts: d,
        state: "running",
        stateLabel: "思考中",
        didReply: false,
        replyPreview: "",
        replyText: "",
        displayLine: "正在思考…"
      };
      t.set(c, e);
    }
    if (i.model)
      e.model = String(i.model);
    if (d > e.ts)
      e.ts = d;
    const o = String(i.type || "");
    const p = () => {
      e.state = "done";
      if (i.status === "ABORTED") {
        e.stateLabel = "已中止";
        e.displayLine = "本轮已中止";
      } else {
        const r = cleanOvLiveSnippet(i.response);
        const s = e.replyPreview || cleanOvLiveSnippet(e.replyText) || r;
        if (e.didReply || s && !isOvDivingReceipt(s)) {
          e.stateLabel = e.sessionKey === "slang:learner" ? "已完成" : "已回复";
          e.displayLine = s && !isOvDivingReceipt(s) ? s : e.sessionKey === "slang:learner" ? "已完成黑话学习" : "已完成本轮回复";
        } else {
          e.stateLabel = e.sessionKey === "slang:learner" ? "已完成" : "潜水";
          e.displayLine = e.sessionKey === "slang:learner" ? "已完成黑话学习" : "本轮选择潜水";
        }
      }
    };
    if (o === "turn_start" || o === "init" || o === "thinking_delta") {
      e.state = "running";
      e.stateLabel = "思考中";
      if (!e.replyText && !e.replyPreview) {
        e.displayLine = "正在思考…";
      }
    } else if (o === "text_delta") {
      const r = String(i.delta ?? "");
      if (r) {
        e.state = "running";
        e.stateLabel = "回复中";
        e.replyText = (e.replyText + r).slice(-180);
        const s = cleanOvLiveSnippet(e.replyText);
        if (s)
          e.replyPreview = s;
        e.displayLine = s || "正在组织回复…";
      }
    } else if (o === "tool_call") {
      e.state = "running";
      const r = i.toolName || i.tool;
      const s = translateOvLiveTool(r);
      e.stateLabel = s;
      if (isOvReplyTool(r)) {
        e.didReply = true;
        const n = extractOvToolReplyText(i.args);
        if (n)
          e.replyPreview = n;
      }
      e.displayLine = `正在${s}…`;
    } else if (o === "tool_result") {
      const r = i.toolName || i.tool;
      const s = translateOvLiveTool(r);
      if (i.isError) {
        e.displayLine = `${s}出错`;
      } else if (e.state === "running") {
        e.stateLabel = "思考中";
        e.displayLine = e.replyPreview ? e.replyPreview : "正在思考…";
      }
    } else if (o === "turn_end") {
      p();
    } else if (o === "turn_error") {
      e.state = "error";
      e.stateLabel = "出错";
      const r = cleanOvLiveSnippet(i.error, 140);
      e.displayLine = r || "回合执行出错";
    } else if (o === "turn_aborted") {
      e.state = "error";
      e.stateLabel = "已中止";
      e.displayLine = "回合已被中止";
    }
  }
  return t;
}
function showOverviewTurns(a, t) {
  const _ = t.sessionNames || {};
  const i = groupOverviewTurns(t);
  const l = Array.isArray(t.status?.sessions) ? t.status.sessions : [];
  const c = /* @__PURE__ */ new Set();
  for (const s of l) {
    if (!s || !s.running)
      continue;
    const n = String(s.key || s.sessionId || "").trim();
    if (!n)
      continue;
    c.add(n);
    const u = Array.from(i.values()).some((v) => v.sessionKey === n && v.state === "running");
    if (!u) {
      const v = s.currentTool ? translateOvLiveTool(s.currentTool) : "";
      i.set(`status:${n}`, {
        turnKey: `status:${n}`,
        sessionKey: n,
        model: s.model ? String(s.model) : "",
        ts: Number(s.updatedAt) || Date.now(),
        state: "running",
        stateLabel: v || "思考中",
        didReply: false,
        replyPreview: "",
        replyText: "",
        displayLine: v ? `正在${v}…` : "正在思考…"
      });
    }
  }
  for (const s of i.values()) {
    if (s.state === "running" && !c.has(s.sessionKey)) {
      s.state = "done";
      const n = s.replyPreview || cleanOvLiveSnippet(s.replyText);
      if (s.didReply || n && !isOvDivingReceipt(n)) {
        s.stateLabel = s.sessionKey === "slang:learner" ? "已完成" : "已回复";
        s.displayLine = n && !isOvDivingReceipt(n) ? n : s.sessionKey === "slang:learner" ? "已完成黑话学习" : "已完成本轮回复";
      } else {
        s.stateLabel = s.sessionKey === "slang:learner" ? "已完成" : "潜水";
        s.displayLine = s.sessionKey === "slang:learner" ? "已完成黑话学习" : "本轮选择潜水";
      }
    }
  }
  const d = Array.from(i.values()).sort((s, n) => n.ts - s.ts).slice(0, 1);
  const e = Number.isFinite(Number(t.status?.activeTurns)) ? Number(t.status.activeTurns) : c.size;
  const o = document.getElementById("ovLiveBadge");
  if (o) {
    o.className = e > 0 ? "pill b" : "pill";
    o.textContent = e > 0 ? `思考中 (${e})` : "待命中";
  }
  const p = '<svg class="lg-sf-ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.6 3.5h10.8a1.4 1.4 0 0 1 1.4 1.4v5.4a1.4 1.4 0 0 1-1.4 1.4H6.2L3.1 14v-2.3H2.6a1.4 1.4 0 0 1-1.4-1.4V4.9a1.4 1.4 0 0 1 1.4-1.4Z"/></svg>';
  const r = d.length ? d.map((s) => {
    const n = summarizeOvLiveSessionName(s.sessionKey, _);
    const u = s.state === "running" ? " is-running" : s.state === "error" ? " is-error" : "";
    const v = s.state === "running" ? "ov-dot is-active is-pulse" : s.state === "error" ? "ov-dot is-err" : "ov-dot is-ok";
    return `<button type="button" class="ov-live-item${u}" data-live-key="${esc(s.sessionKey)}" title="点击进入实时围观（${esc(s.stateLabel)}）"><div class="ov-tile-kicker"><span>${p} 最新动态</span><span class="ov-tile-kicker-right"><span class="ov-tile-time">${esc(formatOvLiveClock(s.ts))}</span><span class="ov-tile-arrow" aria-hidden="true">↗</span></span></div><div class="ov-tile-main"><i class="${v}"></i><span class="ov-tile-val">${esc(n)}</span><span class="ov-tile-state">${esc(s.stateLabel)}</span></div><div class="ov-tile-sub"><span class="ov-tile-ellipsis" title="${esc(s.displayLine || "")}">${esc(s.displayLine || "—")}</span></div></button>`;
  }).join("") : `<button type="button" class="ov-live-item is-idle" data-live-open="1" title="点击进入实时围观"><div class="ov-tile-kicker"><span>${p} 最新动态</span><span class="ov-tile-kicker-right"><span class="ov-tile-time">—</span><span class="ov-tile-arrow" aria-hidden="true">↗</span></span></div><div class="ov-tile-main"><i class="ov-dot is-idle"></i><span class="ov-tile-val">安静待命中</span></div><div class="ov-tile-sub"><span class="ov-tile-ellipsis">收到消息后在此实时预览最新动态</span></div></button>`;
  if (r !== __lastOvLivePreviewHtml) {
    __lastOvLivePreviewHtml = r;
    a.innerHTML = r;
  }
}
async function updateOverviewPreview(a) {
  if (!a.__catOvLiveDelegated) {
    a.__catOvLiveDelegated = true;
    a.addEventListener("click", (t) => {
      const _ = t.target?.closest?.(".ov-live-item[data-live-key], .ov-live-item[data-live-open]");
      if (!_)
        return;
      const i = _.dataset.liveKey || "";
      setConsolePage("live", { focus: true });
      const l = document.getElementById("liveSessionFilter");
      if (l && i) {
        const c = Array.from(l.options || []).some((d) => d.value === i);
        if (c) {
          l.value = i;
          l.dispatchEvent(new Event("change"));
        }
      }
    });
  }
  __ovLivePreviewInFlight = true;
  try {
    const t = await api("/api/live/status");
    if (!t || typeof t !== "object")
      return;
    showOverviewTurns(a, t);
  } catch {
    globalThis.noteFallback?.("overview-dashboard:fallback:refreshOverviewLivePreview.api");
  } finally {
    __ovLivePreviewInFlight = false;
  }
}
