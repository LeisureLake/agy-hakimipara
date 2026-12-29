// ── AGY CLI 实时围观与管理员插话（fetch ReadableStream SSE，带 x-console-token）──
const LIVE_MAX_NODES = 200;
const LIVE_EXPAND_THINKING_STORAGE_KEY = 'qqcat_live_expand_thinking';
const LIVE_TRANSLATE_THINKING_STORAGE_KEY = 'qqcat_live_translate_thinking';
const LIVE_VIEW_MODE_STORAGE_KEY = 'qqcat_live_view_mode';
let liveStreamStarted = false;
let liveStreamAbort = null;
let liveReconnectTimer = null;
let liveReconnectDelay = 1500;
let liveLastSeq = 0;
let liveLastEventAt = 0;
let liveStatusInFlight = false;
let liveFilterKey = '';
let liveViewMode = 'simple';
let liveOutcomeFilter = 'all';
let liveScrollRaf = 0;
let liveActivityTicker = null;
let liveWhitelistKeys = [];
const liveSessionsMap = new Map(); // key -> { sessionId, key, conversationId, model, effort, running, queued, currentTool, updatedAt, displayName }
const liveSessionNames = new Map(); // key -> displayName
const liveTurnViews = new Map(); // turnKey -> { el, bodyEl, keyPill, statusPill, modelEl, timeEl, footerEl, activityEl, activityTextEl, activityElapsedEl, startedAt, running, lastBlockType, activeTextEl, activeThinkingEl, activeThinkingDetails, activeThinkingTitleEl, activeThinkingPreviewEl, activeThinkingMetaEl, activeThinkingChars, openTools: [], hasTextDelta: false }
const THINKING_TRANSLATE_DEBOUNCE_MS = 1400;
function normalizeLiveToolName(raw) {
  const s = String(raw || '')
    .trim()
    .replace(/^mcp_(?:[a-z0-9-]+_)?/, '')
    .replace(/^(?:qq-cat-runtime|agy-hakimipara_onebot|onebot)_/i, '')
    .replace(/^[^:]+:/, '')
    .toLowerCase();
  const tail = /(?:^|[_:])((?:qq|bili|douyin|web|desktop)_[a-z0-9_]+)$/i.exec(s);
  return tail ? tail[1].toLowerCase() : s;
}
function translateLiveToolName(raw, rawArgs = null) {
  if (isImageSubagentCall(raw, rawArgs)) return '🎨 派发画图子代理';
  const norm = normalizeLiveToolName(raw);
  return LIVE_TOOL_LABELS[norm] || String(raw || 'tool');
}
const LIVE_TRIGGER_TAG_LABELS = Object.freeze({
  管理员插话: '管理员插话',
  后台提醒: '后台提醒',
  定时提醒: '闹钟提醒',
  外部通道: '外部通道',
  bili: 'B站消息',
  atmention: '被 @',
  namemention: '叫名字',
  keyword: '关键词',
  poke: '拍一拍',
  private: '私聊',
  probability: '随机接话',
  anymessage: '消息触发',
  message: '消息触发',
  proactive: '主动冒泡',
  fact_check: '基米求真',
  group_increase: '新人入群',
  alarm: '闹钟提醒',
  ncm: '网易云联动',
  replycheck: '回复检查',
  timeout: '潜水到期',
  bootstrap: '首次引导',
});
function stripLegacyLivePromptBoilerplate(text) {
  let s = String(text || '').trim();
  if (!s) return '';
  const adminMatch = /【管理员控制台指令】\s*\n([\s\S]*?)(?:\n\n（以上为管理员|$)/.exec(s);
  if (adminMatch && adminMatch[1]?.trim()) {
    return `[管理员插话] ${adminMatch[1].trim().replace(/\s*\n+\s*/g, ' ')}`;
  }
  const notifyMatch = /【后台控制端提醒】[^\n]*\n([\s\S]*?)(?:\n\n这是后台给你的引导|$)/.exec(s);
  if (notifyMatch && notifyMatch[1]?.trim()) {
    return `[后台提醒] ${notifyMatch[1].trim().replace(/\s*\n+\s*/g, ' ')}`;
  }
  const v1Current = /【当前消息】([^\n]+)/.exec(s);
  if (v1Current && v1Current[1]?.trim()) {
    return `[message] ${v1Current[1].trim()}`;
  }
  // 若旧历史记录里包含【此刻状态】最近一条来自 xxx：yyy，优先提取该句真实消息，彻底告别截取角色卡前缀
  const statusLastMsg = /【此刻状态】[^\n]*?最近一条来自\s+([^\n；]+?)(?:（[^）]*前）)?：([^\n；]+)/.exec(s);
  if (statusLastMsg && statusLastMsg[2]?.trim()) {
    return `${statusLastMsg[1].trim()}：${statusLastMsg[2].trim()}`;
  }
  s = s
    .replace(/^【(?:群聊黑话参考|群黑话词典|黑话词典)[^】]*】[\s\S]*?(?:\n\n|$)/, '')
    .replace(/^【当前时间】[^\n]*\n*/, '')
    .replace(/^【当前角色】[^\n]*\n(?:【角色卡\s*——[\s\S]*?(?:【角色卡结束】\s*|$))?/, '')
    .replace(/^【当前角色设定】\s*\n[\s\S]*?(?:\n\n(?=【)|$)/, '')
    .replace(/^（继续保持角色「[^」]*」[^）]*）\s*/, '')
    .replace(/^(?:【跨端共享记忆[^】]*】[\s\S]*?\n\n)+/, '')
    .replace(/^(?:【你的身份】[^\n]*\n+)+/, '')
    .replace(/^(?:【会话身份与令牌】[^\n]*\n+)+/, '')
    .replace(/^(?:【目标会话】[^\n]*\n+(?:（会话身份令牌[^\n]*）\n+)?)+/, '')
    .replace(/^(?:【会话令牌】[^\n]*\n+)+/, '')
    .replace(/^(?:【前情对话接力[^】]*】[\s\S]*?\n\n)+/, '')
    .trim();
  return s;
}
function formatLivePromptPreview(raw) {
  let s = String(raw || '').trim();
  if (!s) return { badge: '', text: '' };
  s = s.replace(/^\[reserved2\]\s*/i, '');
  s = stripLegacyLivePromptBoilerplate(s) || String(raw || '').trim();
  let badge = '';
  const tagMatch = /^\[([A-Za-z_]+|管理员插话|后台提醒|定时提醒|外部通道)\]\s*/.exec(s);
  if (tagMatch) {
    const key = tagMatch[1];
    const mapped = LIVE_TRIGGER_TAG_LABELS[key] || LIVE_TRIGGER_TAG_LABELS[key.toLowerCase()];
    if (mapped) {
      badge = mapped;
      s = s.slice(tagMatch[0].length).trim();
    }
  }
  if (!badge) {
    if (/^管理员插话/.test(s) || s.includes('[管理员插话')) {
      badge = '管理员插话';
      s = s.replace(/^管理员插话[：:]\s*/, '');
    } else if (/^(?:atMention|被\s*@|直接\s*@)/i.test(s) || /@提及/.test(s)) {
      badge = '被 @';
    } else if (/^(?:fact_check|基米求真)/i.test(s) || s.includes('【唤醒 · 基米求真')) {
      badge = '基米求真';
    } else if (/^(?:proactive|主动冒泡)/i.test(s) || s.includes('【主动机会】')) {
      badge = '主动冒泡';
    } else if (/^(?:probability|随机)/i.test(s)) {
      badge = '随机接话';
    } else if (/^(?:private|私聊[：:])/i.test(s)) {
      badge = '私聊';
    } else if (/^\[?拍一拍\]?/.test(s) || /^poke\b/i.test(s)) {
      badge = '拍一拍';
    } else if (/^\[?新人入群\]?/.test(s)) {
      badge = '新人入群';
    } else if (/^(?:bootstrap|首次)/i.test(s) || s.includes('【引导唤醒】')) {
      badge = '首次引导';
    } else {
      badge = '消息触发';
    }
  }
  s = s.replace(/^(?:触发[：:]\s*)+/, '').trim();
  return { badge, text: s };
}
function shouldHideLiveNode(el) {
  if (!el || el.id === 'liveEmptyState') return false;
  const k = el.dataset.sessionKey || '';
  if (liveFilterKey && k !== '*' && k !== liveFilterKey) return true;
  if (liveOutcomeFilter && liveOutcomeFilter !== 'all') {
    if (k === '*') return true;
    const outcome = el.dataset.outcome || 'running';
    if (outcome !== liveOutcomeFilter) return true;
  }
  return false;
}
var __liveOutcomeCountsRaf = 0;
function flushLiveOutcomeCounts() {
  __liveOutcomeCountsRaf = 0;
  const statsEl = document.getElementById('liveOutcomeStats');
  const box = document.getElementById('liveTimeline');
  if (!box) return;
  let spoke = 0;
  let silent = 0;
  let err = 0;
  for (const child of Array.from(box.children)) {
    if (!child.classList?.contains('live-turn')) continue;
    const k = child.dataset.sessionKey || '';
    if (liveFilterKey && k !== liveFilterKey) continue;
    const outcome = child.dataset.outcome || 'running';
    if (outcome === 'spoke') spoke += 1;
    else if (outcome === 'silent') silent += 1;
    else if (outcome === 'error') err += 1;
  }
  if (statsEl) {
    statsEl.textContent = `发言 ${spoke} · 潜水 ${silent}${err ? ` · 异常 ${err}` : ''}`;
  }
}
function updateLiveOutcomeCounts() {
  if (typeof requestAnimationFrame !== 'function') {
    flushLiveOutcomeCounts();
    return;
  }
  if (__liveOutcomeCountsRaf) return;
  __liveOutcomeCountsRaf = requestAnimationFrame(flushLiveOutcomeCounts);
}
function updateLiveToolsSummary(view) {
  const el = view?.toolsSummaryEl;
  if (!el) return;
  const list = Array.isArray(view.toolsList) ? view.toolsList : [];
  if (!list.length) {
    el.hidden = true;
    return;
  }
  renderLiveToolsSummary(view, el, list);
}
function extractLiveSpokenEntries(toolName, rawArgs) {
  const name = normalizeLiveToolName(toolName);
  let args = rawArgs;
  if (typeof args === 'string') {
    try {
      args = JSON.parse(args);
    } catch {
      args = {};
    }
  }
  if (!args || typeof args !== 'object') args = {};
  const collectSpokenMessages = () => {
    const out = [];
    let msgList = args.messages;
    if (typeof msgList === 'string') {
      const trimmed = msgList.trim();
      if (trimmed.startsWith('[')) {
        try {
          msgList = JSON.parse(trimmed);
        } catch {
          globalThis.noteFallback?.('live:lookup:extractLiveSpokenEntries.parse');
        }
      }
      if (typeof msgList === 'string' && trimmed) {
        out.push(trimmed);
      }
    }
    if (Array.isArray(msgList)) {
      for (const item of msgList) {
        if (typeof item === 'string') {
          const t = item.trim();
          if (t) out.push(t);
        } else if (item && typeof item === 'object') {
          const t = String(item.text || item.message || item.content || '').trim();
          if (t) out.push(t);
        }
      }
    }
    if (!out.length) {
      const single = String(args.text || args.message || args.content || args.reply || '').trim();
      if (single) out.push(single);
    }
    const stickerTag = String(args.stickerId || '').trim();
    if (stickerTag) {
      out.push(`🖼️ 附带表情：${stickerTag}`);
    }
    return out.length ? out : ['（发送文字回复）'];
  };
  if (
    name === 'qq_send_burst' ||
    name === 'qq_send_message' ||
    name === 'qq_send_group_message' ||
    name === 'qq_send_private_message' ||
    name === 'qq_reply' ||
    name === 'bili_send_dm' ||
    name === 'bili_reply_comment' ||
    name === 'douyin_comment_video' ||
    name === 'douyin_reply_dm'
  ) {
    return collectSpokenMessages();
  }
  if (name === 'qq_speak') {
    const text = String(args.text || '').trim();
    return [text ? `🔊 语音：${text}` : '🔊 发送语音条'];
  }
  if (name === 'qq_send_sticker') {
    const tag = String(args.stickerId || args.id || args.keyword || args.name || args.emotion || '').trim();
    return [`🖼️ 发送表情：${tag || '表情包'}`];
  }
  if (name === 'qq_send_self_image' || name === 'qq_send_generated_image' || name === 'qq_send_web_image' || name === 'qq_codex_generate_image') {
    const desc = String(args.caption || args.text || args.prompt || args.query || args.scene || '').trim();
    return [desc ? `🎨 发送图片：${desc}` : '🎨 发送图片'];
  }
  if (name === 'qq_extract_and_send_video') {
    const desc = String(args.caption || args.url || '').trim();
    return [desc ? `🎬 提取并发送视频：${desc}` : '🎬 提取并发送外链视频'];
  }
  if (name === 'qq_send_poke') {
    return ['👉 戳了戳对方'];
  }
  if (name === 'qq_react_emoji') {
    return ['✨ 贴了表情回应'];
  }
  return [];
}
function extractLiveSpokenEntry(toolName, rawArgs) {
  const entries = extractLiveSpokenEntries(toolName, rawArgs);
  return entries.length ? entries.join('\n') : null;
}
function renderLiveDecisionBox(view, { final = false, aborted = false } = {}) {
  const box = view?.decisionEl;
  if (!box) return;
  const entries = Array.isArray(view.spokenEntries) ? view.spokenEntries.filter((x) => x && !x.failed && x.text) : [];
  box.replaceChildren();
  if (entries.length > 0) {
    view.el.dataset.outcome = 'spoke';
    view.el.classList.add('has-decision');
    box.hidden = false;
    box.className = 'live-decision-box is-spoke';
    const head = document.createElement('div');
    head.className = 'live-decision-head';
    const title = document.createElement('span');
    title.className = 'live-decision-title';
    title.textContent = '💬 思考结果 · 决定说话';
    const meta = document.createElement('span');
    meta.className = 'live-decision-meta';
    meta.textContent = final ? `共 ${entries.length} 条` : `已发出 ${entries.length} 条`;
    head.append(title, meta);
    const body = document.createElement('div');
    body.className = 'live-decision-body';
    for (const item of entries) {
      const row = document.createElement('div');
      row.className = 'live-decision-item';
      row.textContent = item.text;
      body.appendChild(row);
    }
    box.append(head, body);
    view.el.hidden = shouldHideLiveNode(view.el);
    updateLiveOutcomeCounts();
    updateLiveEmptyVisibility();
    return;
  }
  if (!final) {
    view.el.dataset.outcome = 'running';
    view.el.classList.remove('has-decision');
    box.hidden = false;
    box.className = 'live-decision-box is-pending';
    const head = document.createElement('div');
    head.className = 'live-decision-head';
    const title = document.createElement('span');
    title.className = 'live-decision-title';
    title.textContent = view.imageSubagentCalled ? '🎨 思考结果 · 正在画图中…' : '⏳ 思考结果 · 正在思考决定…';
    head.appendChild(title);
    const body = document.createElement('div');
    body.className = 'live-decision-body';
    body.textContent = view.imageSubagentCalled ? '已派发画图子代理，正在等待成图后发送…' : '正在决定是否说话…';
    box.append(head, body);
    view.el.hidden = shouldHideLiveNode(view.el);
    return;
  }
  view.el.dataset.outcome = aborted ? 'error' : 'silent';
  view.el.classList.add('has-decision');
  box.hidden = false;
  box.className = aborted ? 'live-decision-box is-aborted' : 'live-decision-box is-silent';
  const head = document.createElement('div');
  head.className = 'live-decision-head';
  const title = document.createElement('span');
  title.className = 'live-decision-title';
  title.textContent = aborted ? '⏹ 思考结果 · 未发言' : view.imageSubagentCalled ? '🎨 思考结果 · 已画图但未发送图片' : '🤫 思考结果 · 决定不说话';
  head.appendChild(title);
  const body = document.createElement('div');
  body.className = 'live-decision-body';
  body.textContent = aborted
    ? '本轮中止或出错，未对外发言。'
    : view.imageSubagentCalled
      ? '本轮调用了异步画图子代理，但结束前未调用发图工具。'
      : '本轮决定不说话（潜水观望）。';
  box.append(head, body);
  view.el.hidden = shouldHideLiveNode(view.el);
  updateLiveOutcomeCounts();
  updateLiveEmptyVisibility();
}
function updateLiveTurnActivityBar(view, text, { show = true } = {}) {
  if (!view || !view.activityEl) return;
  if (!show) {
    view.activityEl.hidden = true;
    return;
  }
  if (typeof text === 'string' && text) {
    view.activityTextEl.textContent = text;
  }
  const baseTs = Number(view.startedAt) || Date.now();
  const elapsedSec = Math.max(0, (Date.now() - baseTs) / 1000);
  view.activityElapsedEl.textContent = `${elapsedSec.toFixed(1)}s`;
  view.activityEl.hidden = false;
}
function stopLiveActivityTickerIfIdle() {
  if (!liveActivityTicker) return;
  for (const view of liveTurnViews.values()) {
    if (view.running) return;
  }
  clearInterval(liveActivityTicker ?? undefined);
  liveActivityTicker = null;
}
function ensureLiveActivityTicker() {
  if (liveActivityTicker) return;
  liveActivityTicker = setInterval(() => {
    if (document.hidden) return;
    let anyRunning = false;
    const now = Date.now();
    for (const view of liveTurnViews.values()) {
      if (!view.running || !view.activityEl || view.activityEl.hidden) continue;
      anyRunning = true;
      const baseTs = Number(view.startedAt) || now;
      view.activityElapsedEl.textContent = `${Math.max(0, (now - baseTs) / 1000).toFixed(1)}s`;
    }
    if (!anyRunning) {
      clearInterval(liveActivityTicker ?? undefined);
      liveActivityTicker = null;
    }
  }, 500);
}
function getLiveSessionDisplayName(key) {
  const k = String(key || '').trim();
  if (!k) return '';
  if (k === 'slang:learner') return '📚 黑话学习';
  const direct = String(liveSessionNames.get(k) || liveSessionsMap.get(k)?.displayName || '').trim();
  if (direct) return direct;
  const platMatch = /^(qq|wechat):(group|private):(\d+)$/i.exec(k);
  if (platMatch && platMatch[1].toLowerCase() === 'qq') {
    const bare = `${platMatch[2].toLowerCase()}:${platMatch[3]}`;
    return String(liveSessionNames.get(bare) || liveSessionsMap.get(bare)?.displayName || '').trim();
  }
  if (/^(group|private):(\d+)$/i.test(k)) {
    const qqKey = `qq:${k.toLowerCase()}`;
    return String(liveSessionNames.get(qqKey) || liveSessionsMap.get(qqKey)?.displayName || '').trim();
  }
  return '';
}
function formatLiveSessionOption(key) {
  const dn = getLiveSessionDisplayName(key);
  return dn ? `${dn} (${key})` : key;
}
function formatLiveTurnKeyPillText(key) {
  const dn = getLiveSessionDisplayName(key);
  return dn ? `${dn} · ${key}` : key;
}
function applyLiveSessionNames(mapObj) {
  if (!mapObj || typeof mapObj !== 'object') return;
  let changed = false;
  for (const [k, rawVal] of Object.entries(mapObj)) {
    const key = String(k || '').trim();
    const dn = String(rawVal || '').trim();
    if (!key || !dn) continue;
    if (liveSessionNames.get(key) !== dn) {
      liveSessionNames.set(key, dn);
      const existing = liveSessionsMap.get(key);
      if (existing) existing.displayName = dn;
      changed = true;
    }
  }
  if (!changed) return;
  for (const view of liveTurnViews.values()) {
    const sk = String(view?.el?.dataset?.sessionKey || '').trim();
    if (sk && view?.keyPill) {
      view.keyPill.textContent = formatLiveTurnKeyPillText(sk);
      view.keyPill.title = sk;
    }
  }
  syncLiveSessionSelects();
  renderLiveSessionChips();
  if (typeof rerenderUsageSessionNames === 'function') rerenderUsageSessionNames();
  if (typeof refreshModelScopeNamesOnly === 'function') refreshModelScopeNamesOnly();
}
function liveFormatClock(ts) {
  const d = ts ? new Date(ts) : new Date();
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('zh-CN', { hour12: false });
}
function scheduleLiveAutoScroll() {
  const auto = document.getElementById('liveAutoScroll');
  const box = document.getElementById('liveTimeline');
  if (!auto || !auto.checked || !box || liveScrollRaf) return;
  liveScrollRaf = requestAnimationFrame(() => {
    liveScrollRaf = 0;
    if (auto.checked) box.scrollTop = box.scrollHeight;
  });
}
function updateLiveEmptyVisibility() {
  const box = document.getElementById('liveTimeline');
  const empty = document.getElementById('liveEmptyState');
  if (!box || !empty) return;
  let visibleCount = 0;
  for (const child of Array.from(box.children)) {
    if (child === empty) continue;
    if (!child.hidden) visibleCount += 1;
  }
  empty.hidden = visibleCount > 0;
}
function pruneLiveTimelineIfNeeded() {
  const box = document.getElementById('liveTimeline');
  if (!box) return;
  const items = Array.from(box.children).filter((el) => el.id !== 'liveEmptyState');
  while (items.length > LIVE_MAX_NODES) {
    const oldest = items.shift();
    if (oldest?.dataset?.turnKey) liveTurnViews.delete(oldest.dataset.turnKey);
    oldest?.remove();
  }
}
function clearLiveStreamingMarkers(view) {
  if (!view) return;
  if (view.activeTextEl) view.activeTextEl.classList.remove('live-streaming');
  if (view.activeThinkingEl || view.activeThinkingDetails || view.activeThinkingTitleEl) finalizeActiveThinkingBlock(view);
}
function getOrCreateLiveTurn(ev) {
  const sessionKey = String(ev.key || ev.sessionId || 'unknown');
  const turnKey = ev.turnId ? String(ev.turnId) : `${sessionKey}:turn`;
  let view = liveTurnViews.get(turnKey);
  if (view) return view;
  const box = document.getElementById('liveTimeline');
  const card = document.createElement('article');
  card.className = 'live-turn is-running';
  card.dataset.sessionKey = sessionKey;
  card.dataset.turnKey = turnKey;
  card.dataset.outcome = 'running';
  card.hidden = shouldHideLiveNode(card);
  const head = document.createElement('div');
  head.className = 'live-turn-head';
  const keyPill = document.createElement('span');
  keyPill.className = 'pill live-turn-session ' + (sessionKey.startsWith('private:') || sessionKey.startsWith('bili-') ? 'b' : 'g');
  keyPill.textContent = formatLiveTurnKeyPillText(sessionKey);
  keyPill.title = sessionKey;
  const statusPill = document.createElement('span');
  statusPill.className = 'pill b';
  statusPill.textContent = '思考中';
  const modelEl = document.createElement('code');
  modelEl.className = 'live-turn-tech';
  modelEl.textContent = formatModelBadge(ev.model || currentLiveModel, ev.effort || currentLiveEffort);
  const convEl = document.createElement('span');
  convEl.className = 'meta live-turn-tech';
  convEl.style.margin = '0';
  if (ev.conversationId) convEl.textContent = 'conv:' + String(ev.conversationId).slice(0, 8);
  const timeEl = document.createElement('span');
  timeEl.className = 'live-turn-time';
  timeEl.textContent = liveFormatClock(ev.ts);
  head.append(keyPill, statusPill, modelEl, convEl, timeEl);
  const promptEl = document.createElement('div');
  promptEl.className = 'live-prompt-preview';
  promptEl.hidden = true;
  const bodyEl = document.createElement('div');
  bodyEl.className = 'live-turn-body';
  const activityEl = document.createElement('div');
  activityEl.className = 'live-activity-bar';
  activityEl.hidden = true;
  const activityDot = document.createElement('span');
  activityDot.className = 'live-activity-dot';
  const activityTextEl = document.createElement('span');
  activityTextEl.className = 'live-activity-text';
  activityTextEl.textContent = '正在等待模型思考…';
  const activityElapsedEl = document.createElement('span');
  activityElapsedEl.className = 'live-activity-elapsed';
  activityElapsedEl.textContent = '0.0s';
  activityEl.append(activityDot, activityTextEl, activityElapsedEl);
  const decisionEl = document.createElement('div');
  decisionEl.className = 'live-decision-box';
  decisionEl.hidden = true;
  const toolsSummaryEl = document.createElement('button');
  toolsSummaryEl.type = 'button';
  toolsSummaryEl.className = 'live-tools-summary';
  toolsSummaryEl.hidden = true;
  const toolsListEl = document.createElement('div');
  toolsListEl.className = 'live-tools-list';
  const footerEl = document.createElement('div');
  footerEl.className = 'live-turn-footer';
  footerEl.hidden = true;
  card.append(head, promptEl, bodyEl, activityEl, decisionEl, toolsSummaryEl, toolsListEl, footerEl);
  box.appendChild(card);
  pruneLiveTimelineIfNeeded();
  updateLiveEmptyVisibility();
  view = {
    el: card,
    keyPill,
    statusPill,
    modelEl,
    convEl,
    timeEl,
    promptEl,
    bodyEl,
    activityEl,
    activityTextEl,
    activityElapsedEl,
    decisionEl,
    toolsSummaryEl,
    toolsListEl,
    footerEl,
    startedAt: Number(ev.ts) || Date.now(),
    running: true,
    lastBlockType: '',
    activeTextEl: null,
    activeThinkingEl: null,
    activeThinkingDetails: null,
    activeThinkingTitleEl: null,
    activeThinkingPreviewEl: null,
    activeThinkingMetaEl: null,
    activeThinkingChars: 0,
    openTools: [],
    toolsList: [],
    spokenEntries: [],
    hasTextDelta: false,
  };
  toolsSummaryEl.addEventListener('click', () => {
    card.classList.toggle('is-tools-expanded');
    updateLiveToolsSummary(view);
  });
  liveTurnViews.set(turnKey, view);
  renderLiveDecisionBox(view, { final: false });
  return view;
}
function formatUsageSummary(usage) {
  if (!usage || typeof usage !== 'object') return [];
  const inTok = usage.input_tokens ?? usage.inputTokens ?? usage.prompt_tokens;
  const outTok = usage.output_tokens ?? usage.outputTokens ?? usage.completion_tokens;
  const cacheTok = usage.cache_read_tokens ?? usage.cacheReadTokens;
  const thinkTok = usage.thinking_tokens ?? usage.thinkingTokens ?? usage.reasoning_tokens;
  const totalTok = usage.total_tokens ?? usage.totalTokens;
  const parts = [];
  if (Number.isFinite(Number(inTok))) parts.push(`输入 ${usageNum(inTok)}`);
  if (Number.isFinite(Number(outTok))) parts.push(`输出 ${usageNum(outTok)}`);
  if (Number.isFinite(Number(cacheTok)) && Number(cacheTok) > 0) parts.push(`缓存 ${usageNum(cacheTok)}`);
  if (Number.isFinite(Number(thinkTok)) && Number(thinkTok) > 0) parts.push(`思考 ${usageNum(thinkTok)}`);
  if (!parts.length && Number.isFinite(Number(totalTok))) parts.push(`总计 ${usageNum(totalTok)}`);
  return parts;
}
let onLiveEventSession;
function beginLiveTurn(view, ev) {
  view.el.className = 'live-turn is-running';
  view.el.dataset.outcome = 'running';
  view.el.hidden = shouldHideLiveNode(view.el);
  view.running = true;
  view.startedAt = Number(ev.ts) || view.startedAt || Date.now();
  view.statusPill.className = 'pill b';
  view.statusPill.textContent = '思考中';
  renderLiveDecisionBox(view, { final: false });
  updateLiveTurnActivityBar(view, '正在等待模型思考…', { show: true });
  ensureLiveActivityTicker();
  if (ev.promptPreview) {
    const parsedPrompt = formatLivePromptPreview(ev.promptPreview);
    view.promptEl.replaceChildren();
    if (parsedPrompt.badge) {
      const badgeEl = document.createElement('span');
      badgeEl.className = 'live-trigger-badge';
      badgeEl.textContent = parsedPrompt.badge;
      view.promptEl.appendChild(badgeEl);
    }
    const txtEl = document.createElement('span');
    txtEl.textContent = parsedPrompt.text || String(ev.promptPreview);
    view.promptEl.appendChild(txtEl);
    view.promptEl.hidden = false;
  }
}
function finishLiveTurn(view, ev) {
  clearLiveStreamingMarkers(view);
  view.running = false;
  updateLiveTurnActivityBar(view, '', { show: false });
  stopLiveActivityTickerIfIdle();
  view.el.classList?.remove('is-running', 'is-error', 'is-aborted');
  view.el.classList?.add('is-done');
  view.statusPill.className = 'pill g';
  view.statusPill.textContent = ev.status === 'ABORTED' ? '已中止' : '已完成';
  if (!view.hasTextDelta && ev.response) {
    const bubble = document.createElement('div');
    bubble.className = 'live-block-text';
    bubble.textContent = String(ev.response);
    view.bodyEl.appendChild(bubble);
  }
  const metaParts = [];
  if (Number.isFinite(Number(ev.durationSeconds))) metaParts.push(`耗时 ${Number(ev.durationSeconds).toFixed(2)}s`);
  metaParts.push(...formatUsageSummary(ev.usage));
  if (metaParts.length) {
    view.footerEl.textContent = metaParts.join(' · ');
    view.footerEl.hidden = false;
  }
  renderLiveDecisionBox(view, { final: true, aborted: ev.status === 'ABORTED' });
}
function recordFastReplies(view, ev) {
  const rawItems = Array.isArray(ev.entries) && ev.entries.length > 0 ? ev.entries : ev.text ? [ev.text] : [];
  const added = rawItems
    .map((t) => String(t ?? '').trim())
    .filter(Boolean)
    .map((text) => ({ text, failed: false }));
  if (added.length > 0) {
    view.spokenEntries.push(...added);
    renderLiveDecisionBox(view, { final: !view.running });
    if (view.running) {
      updateLiveTurnActivityBar(view, `已极速发出 ${view.spokenEntries.length} 条回复…`, { show: true });
      ensureLiveActivityTicker();
    }
  }
}
function handleLiveEvent(ev) {
  if (!ev || typeof ev !== 'object') return;
  const seq = Number(ev.seq);
  if (Number.isFinite(seq) && seq > 0) {
    if (seq <= liveLastSeq) return;
    liveLastSeq = seq;
    liveLastEventAt = Number(ev.ts) || 0;
  }
  const type = String(ev.type || '');
  if (type === 'model_changed') {
    const m = ev.model || currentLiveModel;
    const ef = ev.effort || currentLiveEffort;
    updateLiveModelChip(m, ef);
    const modelText = document.getElementById('dshModelText');
    if (modelText && m) modelText.textContent = m;
    appendLiveSystemNotice(`模型已切换：${formatModelBadge(m, ef)}`, ev.ts);
    return;
  }
  onLiveEventSession?.(ev);
  const view = getOrCreateLiveTurn(ev);
  if (ev.model) view.modelEl.textContent = formatModelBadge(ev.model, ev.effort || currentLiveEffort);
  if (ev.conversationId) view.convEl.textContent = 'conv:' + String(ev.conversationId).slice(0, 8);
  if (type === 'turn_start') {
    beginLiveTurn(view, ev);
  } else if (type === 'init') {
    view.running = true;
    updateLiveTurnActivityBar(view, '模型连接已就绪，等待思考输出…', { show: true });
    ensureLiveActivityTicker();
  } else if (type === 'thinking_delta') {
    if (!appendLiveThinking(view, ev)) return;
  } else if (type === 'text_delta') {
    if (!appendLiveText(view, ev)) return;
  } else if (type === 'tool_call') {
    attachLiveTool(view, ev);
  } else if (type === 'tool_result') {
    finishLiveTool(view, ev);
  } else if (type === 'fast_reply') {
    recordFastReplies(view, ev);
  } else if (type === 'turn_end') {
    finishLiveTurn(view, ev);
  } else if (type === 'turn_error') {
    failLiveTurn(view, ev);
  } else if (type === 'turn_aborted') {
    abortLiveTurn(view, ev);
  }
  scheduleLiveAutoScroll();
}
function clearLiveTimelineDom() {
  const box = document.getElementById('liveTimeline');
  const empty = document.getElementById('liveEmptyState');
  liveTurnViews.clear();
  stopLiveActivityTickerIfIdle();
  if (box) {
    for (const child of Array.from(box.children)) {
      if (child !== empty) child.remove();
    }
  }
  updateLiveOutcomeCounts();
  updateLiveEmptyVisibility();
}
function applyLiveSnapshot(payload) {
  if (!payload || typeof payload !== 'object') return;
  const history = Array.isArray(payload.history) ? payload.history : null;
  if (history) {
    const maxSeq = history.reduce((max, item) => Math.max(max, Number(item?.seq) || 0), 0);
    const cursorEvent = history.find((item) => Number(item?.seq) === liveLastSeq);
    const cursorAt = Number(cursorEvent?.ts) || 0;
    // 桥接重启后若 seq 已在首次轮询前追平甚至超出，通过同 seq 的时间戳差异检测序号复用
    const sequenceReused = cursorAt && liveLastEventAt && cursorAt !== liveLastEventAt;
    if (maxSeq < liveLastSeq || sequenceReused) {
      clearLiveTimelineDom();
      liveSessionsMap.clear();
      liveSessionNames.clear();
      liveLastSeq = 0;
      liveLastEventAt = 0;
    }
  }
  if (payload.sessionNames) applyLiveSessionNames(payload.sessionNames);
  for (const item of history ?? []) handleLiveEvent(item);
  if (!payload.status) return;
  applyLiveStatusSnapshot(payload.status);
  // 终态事件可能已滑出 replay 窗口：若后端确认该会话已不再运行，及时收敛前端卡片与计时器
  if (!Array.isArray(payload.status.sessions)) return;
  const runningKeys = new Set(payload.status.sessions.filter((session) => session.running).map((session) => String(session.key || session.sessionId || '')));
  for (const view of liveTurnViews.values()) {
    if (!view.running || runningKeys.has(view.el.dataset.sessionKey)) continue;
    clearLiveStreamingMarkers(view);
    view.running = false;
    view.el.classList?.remove('is-running');
    view.statusPill.className = 'pill';
    view.statusPill.textContent = '已结束';
    updateLiveTurnActivityBar(view, '', { show: false });
    renderLiveDecisionBox(view, { final: true });
  }
  stopLiveActivityTickerIfIdle();
}
function dispatchLiveSseFrame(eventName, dataStr) {
  if (!dataStr) return;
  let payload;
  try {
    payload = JSON.parse(dataStr);
  } catch {
    return;
  }
  if (eventName === 'init') {
    applyLiveSnapshot(payload);
  } else if (eventName === 'live') {
    handleLiveEvent(payload);
  }
}
async function refreshLiveStatus() {
  if (liveStatusInFlight) return;
  liveStatusInFlight = true;
  try {
    applyLiveSnapshot(await api('/api/live/status'));
  } catch {
    globalThis.noteFallback?.('live:fallback:refreshLiveStatus.applyLiveSnapshot');
  } finally {
    liveStatusInFlight = false;
  }
}
let mcpLivePollTimer = null;
function teardownLiveStream() {
  liveStreamStarted = false;
  clearTimeout(liveReconnectTimer ?? undefined);
  if (liveStreamAbort) {
    try {
      liveStreamAbort.abort();
    } catch {
      globalThis.noteFallback?.('live:cleanup:teardownLiveStream.abort');
    }
    liveStreamAbort = null;
  }
  if (mcpLivePollTimer) {
    if (typeof mcpLivePollTimer === 'number') clearInterval(mcpLivePollTimer);
    else mcpLivePollTimer.stop();
    mcpLivePollTimer = null;
  }
}
document.getElementById('liveSessionFilter').addEventListener('change', (ev) => {
  liveFilterKey = ev.target.value;
  if (liveFilterKey) {
    const injectKey = document.getElementById('liveInjectKey');
    if (injectKey) injectKey.value = liveFilterKey;
  }
  applyLiveFilter();
});
function appendLiveToolCard(view, card) {
  (view.toolsListEl || view.bodyEl).appendChild(card);
}
function mountLiveModeSwitcher(modeGroup) {
  if (typeof mountLiquidSegmented === 'function') {
    const seg = mountLiquidSegmented(modeGroup, {
      itemSelector: '[data-live-mode]',
      activeClass: 'is-active',
      onPick: (btn) => setLiveViewMode(btn.dataset.liveMode),
    });
    if (seg) requestAnimationFrame(() => seg.sync({ immediate: true }));
  }
}
async function sendLiveInject() {
  const btn = document.getElementById('liveInjectSend');
  if (btn?.disabled) return;
  await submitLiveInjection(btn);
}
async function translateLiveBlock(preEl, previewEl, retryCount) {
  const latestOrig = String((preEl.dataset && preEl.dataset.origText) ?? preEl.textContent ?? '');
  if (!looksLikeEnglishThinking(latestOrig)) return;
  const seq = ++nextThinkingTranslateSeq;
  preEl.dataset.trSeq = String(seq);
  if (!preEl.dataset?.zhText) updateThinkingTitleBadge(preEl, '翻译中…');
  try {
    const r = await api('/api/live/translate', 'POST', { text: latestOrig });
    if (preEl.dataset.trSeq !== String(seq)) return;
    if (r?.ok && r.translated && r.text) {
      preEl.dataset.zhText = r.text;
      preEl.dataset.zhOrigSnapshot = latestOrig;
      applyThinkingBlockDisplay(preEl, previewEl);
    } else {
      retryLiveTranslation(preEl, previewEl, retryCount);
    }
  } catch {
    if (preEl.dataset.trSeq === String(seq)) {
      retryLiveTranslation(preEl, previewEl, retryCount);
    }
  }
}
