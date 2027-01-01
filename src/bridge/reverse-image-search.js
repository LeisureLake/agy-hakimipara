import { createImageSearchCache, imageCacheKey } from './image-search-cache.js';
import { reserveSerpUpload } from '../serpapi-quota.js';
import { createSearchScheduler, specialistAllowed } from '../reverse-image-routing.js';
import { GoogleWebDetectionError } from '../google-web-detection.js';
import { evaluateReverseImageSearchAccess } from '../p2-enhancements.js';
import { readReverseImageSettings } from '../reverse-image-settings.js';
import { withTimeout } from './bootstrap-fs-and-lock.js';

const image = m => m?.kind === 'image' || m?.kind === 'sticker';

// Only typed text can authorize a search. A quote, OCR, voice transcript or card
// containing the command must not select a picture for external transmission.
function requestedSearch(event, kind, self) {
  if (!Array.isArray(event.message) || event.post_type !== 'message' || event.message_type !== kind
      || !self || event.user_id == null || String(event.user_id) === self
      || (event.sender?.user_id != null && String(event.sender.user_id) !== String(event.user_id))) return null;
  if (kind === 'group' && !event.message.some(s => s?.type === 'at' && String(s.data?.qq) === self)) return null;
  const text = event.message.filter(s => s?.type === 'text').map(s => s.data?.text || '').join('').trim();
  const match = /^(?:\/搜图|\/?以图搜图|\/?查图出处)(?:\s+(动漫|插画|通用))?(?:\s+([0-9]+))?$/u.exec(text);
  if (match) return { hint: match[1] || '', index: Number(match[2] ?? 1) };
  // Natural requests must be unambiguous, typed in full and attached to media.
  // Never infer upload permission from a model, a quote's text or chat history.
  if (text.length > 48 || !event.message.some(s => ['image', 'mface', 'reply'].includes(s?.type))
      || event.message.some(s => !['at', 'text', 'image', 'mface', 'reply'].includes(s?.type))) return null;
  const phrase = text.replace(/[?？!！。]$/u, '').replace(/^(?:请问|麻烦|请)[，, ]?/u, '');
  let hint;
  if (/^(?:这|这张图|这个截图)(?:是|出自)哪(?:部|个)(?:动漫|动画|番剧|番)$|^这是什么番$/u.test(phrase)) hint = '动漫';
  else if (/^这张图(?:的)?(?:画师|作者)是谁$|^这张图是谁画的$/u.test(phrase)) hint = '插画';
  else if (/^(?:帮我|帮忙)?(?:搜|查)(?:一下|下|一搜|一查)?这张图(?:片)?(?:的?(?:出处|来源))?$|^这张图(?:的)?(?:出处|来源)是(?:哪|什么)里?$/u.test(phrase)) hint = '';
  else if (/^(?:用)?(?:谷歌|Google)(?:搜|查)(?:一下|下)?(?:这张图(?:片)?|这个)$/iu.test(phrase)) hint = '通用';
  else return null;
  return { hint, index: 1, natural: true };
}

function permitted(settings, owner) {
  return (owner || settings.allowMembers) && evaluateReverseImageSearchAccess({
    config: { ...settings, allowedEngines: [settings.engine] }, engines: [settings.engine],
  }).allowed;
}

// Recent history may fold previously quoted pictures into the quoting message.
// Re-read only the exact OneBot message and verify ownership before taking bytes.
async function quotedSegments(bot, ref, kind, id, self) {
  if (!/^-?[1-9]\d*$/.test(ref) || !Number.isSafeInteger(Number(ref))) return [];
  let raw;
  try {
    raw = await withTimeout(bot.getMessage(Number(ref), { timeoutMs: 1500 }), 1800, 'search quote');
  } catch { return []; }
  if (!raw || raw.recalled || String(raw.message_id ?? raw.messageId) !== ref
      || (raw.message_type && raw.message_type !== kind)
      || (raw.self_id != null && String(raw.self_id) !== self)
      || !Array.isArray(raw.message)) return [];
  const group = raw.group_id ?? raw.groupId;
  const sender = raw.user_id ?? raw.userId ?? raw.sender?.user_id;
  if (raw.sender?.user_id != null && String(raw.sender.user_id) !== String(sender)) return [];
  if (kind === 'group') return String(group) === String(id) ? raw.message : [];
  if (group != null) return [];
  // A private message sent by this bot can belong to any peer. Require its recipient.
  const target = raw.target_id ?? raw.targetId;
  if (String(sender) === self) return String(target) === String(id) ? raw.message : [];
  if (String(sender) !== String(id) || (target != null && String(target) !== self)) return [];
  return raw.message;
}

// A lookup can outlive the incoming FIFO ticket. Keep recall handling independent
// and recheck the account, session and settings before upload and before replying.
export function createReverseImageSearch({
  stateDir, getCfg, getBot, getSelfUserId, getSocialV2, isSessionAllowedInCurrentMode,
  isGroupMutedNow, isOwnerUser, ignoredSender, fetchOneBotImage, sendToQQ,
  extractMediaFromSegments, now = Date.now, search, lens, lensPool, trace, sauce, classify, serp,
}) {
  const cache = createImageSearchCache(now, stateDir);
  const scheduler = createSearchScheduler({ now, search, lens, lensPool, trace, sauce, classify, serp });
  let generation = 0;
  let stopped = false;
  const pending = new Map();
  const recent = [];
  // In chat mode a recall can arrive during preprocessing, before start().
  // Keep only short-lived, session-scoped IDs, never the message or image.
  const recalled = new Map();
  function recall(key, messageId) {
    if (messageId == null) return;
    cache.recall(key, messageId);
    const entry = key + ':' + messageId;
    recalled.delete(entry);
    recalled.set(entry, now() + 120_000);
    if (recalled.size > 512) recalled.delete(recalled.keys().next().value);
    const job = pending.get(key);
    if (job && job.refs.includes(String(messageId))) job.controller.abort();
  }

  async function reset(close = false, changed = false) {
    const version = ++generation;
    if (close) stopped = true;
    for (const job of pending.values()) job.controller.abort();
    if (close) cache.close();
    else if (changed) cache.clear();
    const closing = scheduler.close();
    try {
      if (!stopped) cache.configure(readReverseImageSettings(stateDir));
    } catch { cache.clear(); }
    await closing;
    if (stopped || version !== generation || getSocialV2()?.paused || getCfg()?.socialV2?.tools?.getImages === false) return;
    scheduler.warm(readReverseImageSettings(stateDir));
  }

  // Return null to leave ordinary messages and disabled features on the normal path.
  function start({ kind, id, event, prep, ticket }) {
    if (stopped || !ticket.liveOneBot || ticket.recalled || ticket.staleQuote || prep.incomingChannel !== 'qq') return null;
    const self = String(event.self_id ?? getSelfUserId() ?? '');
    const request = requestedSearch(event, kind, self);
    if (!request) return null;
    const { index, hint } = request;
    const version = generation;
    const { key, isOwner } = prep;
    let settings;
    try { settings = readReverseImageSettings(stateDir); } catch { return null; }
    if (!settings.enabled || (request.natural && !settings.naturalLanguageEnabled)) return null;
    if (!permitted(settings, isOwner)) return Promise.resolve();
    const bot = getBot();
    const epoch = bot?._connectionEpoch;
    const httpEpoch = bot?._httpEpoch;
    const refs = event.message.filter(s => s?.type === 'reply' && s.data?.id != null).map(s => String(s.data.id));
    const job = { refs: [...refs, String(event.message_id ?? event.msg_id)], controller: new AbortController() };
    const current = () => {
      const cfg = getCfg();
      if (version !== generation || job.controller.signal.aborted || ticket.recalled || ticket.staleQuote || getBot() !== bot
          || bot?._connectionEpoch !== epoch || bot?._httpEpoch !== httpEpoch
          || String(getSelfUserId() || self) !== self || !isSessionAllowedInCurrentMode(key)
          || ignoredSender(event.user_id, cfg) || isGroupMutedNow(key) || getSocialV2()?.paused
          || cfg?.socialV2?.tools?.getImages === false) return false;
      try {
        const live = readReverseImageSettings(stateDir);
        return Object.keys(settings).every(k => settings[k] === live[k])
          && permitted(live, isOwner && isOwnerUser?.(event.user_id, 'qq'));
      } catch { return false; }
    };
    if (!current()) return Promise.resolve();
    const time = now();
    if (job.refs.some(ref => recalled.get(key + ':' + ref) > time)) return Promise.resolve();
    while (recent.length && time - recent[0].time >= 60000) recent.shift();
    const msg = event.message_id ?? event.msg_id;
    if (pending.has(key) || recent.some(r => r.key === key && msg != null && r.msg === msg)) return Promise.resolve();
    const reply = text => current() && sendToQQ(key, text, { ai: false, checkCurrentTarget: current });
    const cooling = recent.some(r => r.key === key && r.externalAt != null && time - r.externalAt < 10000);
    if (recent.length >= 12 || pending.size >= 2 || (cooling && !settings.cacheEnabled)) {
      return Promise.resolve(reply('搜图较频繁，请稍后再试。'));
    }
    let download;
    const run = async () => {
      if (!request.natural && hint && hint !== '通用' && !specialistAllowed(settings, hint)) {
        return reply('未启用该专用搜图服务，请联系管理员或发送 /搜图 通用。');
      }
      if (settings.engine === 'google_vision' && !settings.apiKey) return reply('请管理员先在控制台配置 Google Cloud Vision 密钥。');
      // Direct segments take precedence. Never substitute a previous picture from
      // the chat when a quoted message cannot be resolved in this session.
      let segments = event.message;
      if (!segments.some(s => s?.type === 'image' || s?.type === 'mface')
          && refs.length === 1 && (!ticket.quotes || ticket.quotes.has(refs[0]))) {
        segments = await quotedSegments(bot, refs[0], kind, id, self);
      }
      if (!current()) return;
      const pictures = extractMediaFromSegments(segments).filter(image);
      if (!pictures.length) return reply('请随图发送 /搜图，或引用目标图片后发送 /搜图。群聊还需 @机器人。');
      if (request.natural && pictures.length !== 1) return reply('请用 /搜图 1 这样的格式指定要搜的图片。');
      if (!pictures[index - 1]) return reply('本条消息有 ' + pictures.length + ' 张图，请用 /搜图 1 这样的格式指定序号。');
      if (recent.length >= 12) return reply('搜图较频繁，请稍后再试。');
      const attempt = { time: now(), key, msg, externalAt: null };
      recent.push(attempt);
      let response;
      try {
        download = Promise.resolve(fetchOneBotImage(pictures[index - 1], {
          sessionKey: key,
        }));
        const result = await withTimeout(download, 12000, 'search image');
        download = null;
        if (!current()) return;
        if (!result?.buffer) return reply('无法读取这张图片，可能已过期，请重新发图。');
        const { buffer } = result;
        cache.configure(settings);
        const cacheId = imageCacheKey({ key, self, hint, settings, buffer });
        const cached = cache.get(cacheId);
        if (cached) return reply(cached);
        if (cooling && recent.some(r => r.key === key && r.externalAt != null && now() - r.externalAt < 10000)) return reply('搜图较频繁，请稍后再试。');
        attempt.externalAt = now();
        response = await scheduler.run({
          settings, buffer, hint, current, signal: job.controller.signal,
          reserve: () => current() && reserveSerpUpload(stateDir, settings, now()),
          ffmpegPath: getCfg()?.socialV2?.voice?.ffmpegPath,
        });
        if (!current()) return;
        cache.put(cacheId, response, key, job.refs, settings);
        if (!response) response = 'Google Lens 没有找到匹配链接，请换张更清晰的图片再试。';
      } catch (err) {
        response = err instanceof GoogleWebDetectionError ? err.message : '读取图片失败，请稍后再试。';
      }
      return reply(response);
    };
    pending.set(key, job);
    return run().finally(() => {
      // withTimeout stops waiting but cannot abort the OneBot download.
      const release = () => pending.delete(key);
      if (download) void download.then(release, release);
      else release();
    });
  }
  return {
    start, recall,
    refresh: () => { void reset(false, true).catch(() => {}); },
    initialize: () => { void reset().catch(() => {}); },
    close: () => reset(true),
  };
}
