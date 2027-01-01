import { GoogleWebDetectionError, searchGoogleWeb } from '../google-web-detection.js';
import { evaluateReverseImageSearchAccess } from '../p2-enhancements.js';
import { readReverseImageSettings } from '../reverse-image-settings.js';
import { proxyAwareFetch } from '../system-proxy.js';
import { withTimeout } from './bootstrap-fs-and-lock.js';

const image = m => m?.kind === 'image' || m?.kind === 'sticker';
const googleFetch = (url, init) => proxyAwareFetch(url, init, { fallbackDirect: false });

// Only typed text can authorize a search. A quote, OCR, voice transcript or card
// containing the command must not select a picture for external transmission.
function requestedIndex(event, kind, self) {
  if (!Array.isArray(event.message) || event.post_type !== 'message' || event.message_type !== kind
      || !self || event.user_id == null || String(event.user_id) === self
      || (event.sender?.user_id != null && String(event.sender.user_id) !== String(event.user_id))) return null;
  if (kind === 'group' && !event.message.some(s => s?.type === 'at' && String(s.data?.qq) === self)) return null;
  const text = event.message.filter(s => s?.type === 'text').map(s => s.data?.text || '').join('').trim();
  const match = /^(?:\/搜图|\/?以图搜图|\/?查图出处)(?:\s+([0-9]+))?$/u.exec(text);
  return match ? Number(match[1] ?? 1) : null;
}

function permitted(settings, owner) {
  return (owner || settings.allowMembers) && evaluateReverseImageSearchAccess({
    config: { ...settings, allowedEngines: ['google_vision'] }, engines: ['google_vision'],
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
  if (kind === 'group' ? String(group) !== String(id) : group != null || String(sender) !== String(id)) return [];
  return raw.message;
}

// A lookup can outlive the incoming FIFO ticket. Keep recall handling independent
// and recheck the account, session and settings before upload and before replying.
export function createReverseImageSearch({
  stateDir, getCfg, getBot, getSelfUserId, getSocialV2, isSessionAllowedInCurrentMode,
  isGroupMutedNow, isOwnerUser, ignoredSender, fetchOneBotImage, sendToQQ,
  extractMediaFromSegments, search = searchGoogleWeb, now = Date.now,
}) {
  const pending = new Map();
  const recent = [];
  function recall(key, messageId) {
    const job = pending.get(key);
    if (job && job.refs.includes(String(messageId))) job.cancelled = true;
  }

  // Return null to leave ordinary messages and disabled features on the normal path.
  function start({ kind, id, event, prep, ticket }) {
    if (!ticket.liveOneBot || ticket.recalled || ticket.staleQuote || prep.incomingChannel !== 'qq') return null;
    const self = String(event.self_id ?? getSelfUserId() ?? '');
    const index = requestedIndex(event, kind, self);
    if (index === null) return null;
    const { key, isOwner } = prep;
    let settings;
    try { settings = readReverseImageSettings(stateDir); } catch { return null; }
    if (!settings.enabled) return null;
    if (!permitted(settings, isOwner)) return Promise.resolve();
    const bot = getBot();
    const epoch = bot?._connectionEpoch;
    const httpEpoch = bot?._httpEpoch;
    const refs = event.message.filter(s => s?.type === 'reply' && s.data?.id != null).map(s => String(s.data.id));
    const job = { refs: [...refs, String(event.message_id ?? event.msg_id)], cancelled: false };
    const current = () => {
      const cfg = getCfg();
      if (job.cancelled || ticket.recalled || ticket.staleQuote || getBot() !== bot
          || bot?._connectionEpoch !== epoch || bot?._httpEpoch !== httpEpoch
          || String(getSelfUserId() || self) !== self || !isSessionAllowedInCurrentMode(key)
          || ignoredSender(event.user_id, cfg) || isGroupMutedNow(key) || getSocialV2()?.paused
          || cfg?.socialV2?.tools?.getImages === false) return false;
      try {
        const live = readReverseImageSettings(stateDir);
        return live.apiKey === settings.apiKey && permitted(live, isOwner && isOwnerUser?.(event.user_id, 'qq'));
      } catch { return false; }
    };
    if (!current()) return Promise.resolve();
    const time = now();
    while (recent.length && time - recent[0].time >= 60000) recent.shift();
    const msg = event.message_id ?? event.msg_id;
    if (pending.has(key) || recent.some(r => r.key === key && msg != null && r.msg === msg)) return Promise.resolve();
    const reply = text => current() && sendToQQ(key, text, { ai: false, checkCurrentTarget: current });
    if (recent.length >= 12 || pending.size >= 2 || recent.some(r => r.key === key && time - r.time < 10000)) {
      return Promise.resolve(reply('搜图较频繁，请稍后再试。'));
    }
    const run = async () => {
      if (!settings.apiKey) return reply('请管理员先在控制台配置 Google Cloud Vision 密钥。');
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
      if (!pictures[index - 1]) return reply('本条消息有 ' + pictures.length + ' 张图，请用 /搜图 1 这样的格式指定序号。');
      if (recent.length >= 12) return reply('搜图较频繁，请稍后再试。');
      recent.push({ time: now(), key, msg });
      let response;
      try {
        const result = await withTimeout(fetchOneBotImage(pictures[index - 1], {
          sessionKey: key,
        }), 12000, 'search image');
        if (!current()) return;
        if (!result?.buffer) return reply('无法读取这张图片，可能已过期，请重新发图。');
        const { apiKey, maxResultsPerEngine } = settings;
        response = await search({
          buffer: result.buffer, apiKey, maxResults: maxResultsPerEngine,
          fetchImpl: googleFetch,
        });
      } catch (err) {
        response = err instanceof GoogleWebDetectionError ? err.message : '读取图片失败，请稍后再试。';
      }
      return reply(response);
    };
    pending.set(key, job);
    return run().finally(() => pending.delete(key));
  }
  return { start, recall };
}
