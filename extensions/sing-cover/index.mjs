/**
 * 专属音色自然点歌扩展 (extensions/sing-cover.mjs)
 *
 * 结合本地 hakimi-singer 服务（Demucs + Seed-VC），支持：
 * 1. 自然语言点歌（如「清唱一下晴天」「给我唱首周杰伦的稻香吧」）；
 * 2. 严格主人权限限制（默认仅 isOwner 可触发，群友点歌静默忽略）；
 * 3. 命中缓存直接指引模型调用 qq_send_voice 秒发，未命中则异步合成并回发 QQ 语音条；
 * 4. 兜底 0-Token 命令：/唱、/清唱、/唱歌状态。
 */

const PENDING_TTL_MS = 30_000;
const CONSUMED_FALLBACK_TTL_MS = 10 * 60_000;
const MAX_CONSUMED_SESSIONS = 128;
const pendingBySession = new Map();
const consumedFallbackBySession = new Map();

const NON_SONG_CANDIDATE_RE = /^(?:(?:一首|首|篇|段|个|点)?(?:诗|古诗|唐诗|宋词|词|诗词|现代诗|小诗|藏头诗|打油诗|俳句|对联|春联|故事|笑话|段子|散文|文章|作文|赋|顺口溜))$/i;
const SAFE_VOICE_NAME_RE = /^[A-Za-z0-9_\u4e00-\u9fa5 .()/-]{1,120}$/;

function sanitizeVoiceName(raw) {
  const s = String(raw ?? '').trim();
  if (!s || s.includes('..') || s.includes('\\') || s.startsWith('/')) return '';
  if (!SAFE_VOICE_NAME_RE.test(s)) return '';
  return s;
}

function sanitizeInlinePromptText(raw, maxLen = 48) {
  return String(raw ?? '')
    .replace(/[\r\n\t`"'“”《》「」【】\[\]{}()\\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function pruneExpiredPending(nowMs = Date.now()) {
  for (const [key, item] of pendingBySession.entries()) {
    if (!item || nowMs - item.ts > PENDING_TTL_MS) {
      pendingBySession.delete(key);
    }
  }
  for (const [key, item] of consumedFallbackBySession.entries()) {
    if (!item || nowMs - item.ts > CONSUMED_FALLBACK_TTL_MS) {
      consumedFallbackBySession.delete(key);
    }
  }
}

/**
 * 清洗提取出的歌名字符串，去除书名号、引号及首尾冗余虚词。
 */
function cleanSongCandidate(raw) {
  let s = String(raw || '').trim();
  if (!s) return '';

  const bracketed = /[《「"“]([^》」"”]{1,40})[》」"”]/.exec(s);
  if (bracketed && bracketed[1]) {
    s = bracketed[1].trim();
  } else {
    s = s
      .replace(/^[,，:：、\s]+/, '')
      .replace(/^(?:一下|一首|一曲|一段|几句|两句|首|曲|段|个|这首|那首)\s*/i, '')
      .replace(/^(?:给我|帮我|替我|为我)\s*/, '')
      .replace(/^(?:歌|歌曲|曲子)(?:[,，:：、\s]+|(?=[《「"“]))/i, '');

    let prev = '';
    while (s !== prev) {
      prev = s;
      s = s
        .replace(/(?:给我听|听听|好不好|好吗|行不行|行吗|可以吗|嘛|吧|呀|啊|呢|呗|哦|喔|啦|咯|[。！？!?.~～\s])+$/i, '')
        .trim();
    }
  }

  s = s.replace(/[《》「」"“”]/g, '').trim();
  if (!s) return '';
  if (/^(?:歌|歌曲|曲子|首歌|一首歌|一首|两句|几句|一下|吧|吗|呢|什么|什么歌|语音)$/i.test(s)) {
    return '';
  }
  if (NON_SONG_CANDIDATE_RE.test(s)) return '';
  if (s.length > 32) return '';
  return s;
}

/**
 * 从自然语言消息中解析点歌意图。
 * 命中返回 { song, acappella }，非点歌语境或评价闲聊返回 null。
 */
export function parseSingIntent(rawText) {
  const cleaned = String(rawText || '')
    .replace(/@[^\s]+\s*/g, ' ')
    .replace(/[\r\n]+/g, ' ')
    .trim();
  if (!cleaned || cleaned.length > 90) return null;

  // 排除评价、拒唱、疑问能力等非点歌语句
  if (/(?:唱得|唱的[真好太挺怪难]|不会唱|能唱歌|会唱歌吗|会唱吗|会不会唱|别唱|不要唱|不想听|刚才唱|上次唱|怎么唱|为什么唱|唱歌[真好太难])/.test(cleaned)) {
    return null;
  }

  // 匹配明确点歌前导句式
  const prefixPattern = /^(?:(?:宝贝|猫猫|小猫|双子|哈基米|你|请|麻烦|能不能|可以|可不可以|帮我|给我|替我|为我|我想听你?|想听你?|快|再|顺便|试着)[，,\s]*){0,4}(清唱|翻唱|哼唱|唱|来)(?:\s*(?:一下|一首|一曲|一段|几句|两句|首|曲|段|个))?\s*(.+)$/;
  const m = prefixPattern.exec(cleaned);
  if (!m) return null;

  const action = m[1];
  const rest = m[2];
  // 如果是「来xxx」，必须带《书名号》、明确「歌/曲」词根，或「来一首/来一曲」且目标非诗词文学体裁
  if (action === '来') {
    const afterLai = cleaned.slice(m[0].indexOf('来') + 1).trim();
    if (/^(?:一首|首|一曲|篇|段|个)?\s*(?:诗|古诗|唐诗|宋词|词|诗词|现代诗|小诗|藏头诗|打油诗|俳句|对联|春联|故事|笑话|段子|散文|文章|作文|赋|顺口溜)(?:$|[，。！？!?.~～\s]|吧|呀|啊|呢|呗|嘛)/i.test(afterLai)) {
      return null;
    }
    const hasSongHint = /[《「].+[》」]/.test(rest)
      || /^(?:一首|首|一曲|曲)?\s*(?:歌|歌曲|曲子)/i.test(afterLai)
      || /^(?:一首|一曲)\s*[^，。！？]{1,32}$/.test(afterLai);
    if (!hasSongHint) return null;
  }

  // 若剩余部分明显是问句（如「吗」「什么歌」）且不含书名号，拒绝误判
  if (/[？?]$/.test(rest) && !/[《「]/.test(rest) && /(?:什么|哪首|几首|吗$)/.test(rest)) {
    return null;
  }

  const song = cleanSongCandidate(rest);
  if (!song) return null;

  const acappella = action === '清唱' || /清唱/.test(cleaned);
  return { song, acappella };
}

function getServiceUrl(config) {
  return String(config?.serviceUrl || 'http://127.0.0.1:3199').trim().replace(/\/+$/, '');
}

async function callSingerJson(url, opts = {}, timeoutMs = 1500) {
  const res = await fetch(url, {
    ...opts,
    signal: AbortSignal.timeout(timeoutMs),
  });
  let parsed = null;
  try {
    const body = await res.json();
    if (body && typeof body === 'object' && !Array.isArray(body)) parsed = body;
  } catch {}
  return { ok: res.ok, status: res.status, data: parsed ?? {}, parsed: parsed !== null };
}

const SINGER_DEPLOY_GUIDE = 'https://github.com/LeisureLake/agy-hakimipara/blob/mods-registry/extensions/sing-cover/README.md';

function classifySingerFetchError(err, serviceUrl) {
  const nested = Array.isArray(err?.cause?.errors) ? err.cause.errors : [];
  const allCodes = [
    err?.cause?.code,
    err?.code,
    ...nested.map((e) => e?.code),
  ].filter(Boolean).map((c) => String(c).toUpperCase());
  const code = allCodes[0] || '';
  const msg = [
    err?.cause?.message,
    err?.message,
    ...nested.map((e) => e?.message),
  ].filter(Boolean).join('; ') || String(err || '');
  const isRefused = allCodes.includes('ECONNREFUSED') || allCodes.includes('EADDRNOTAVAIL') || /ECONNREFUSED|connection refused/i.test(msg);
  const isTimeout = err?.name === 'AbortError' || err?.name === 'TimeoutError' || allCodes.includes('ETIMEDOUT') || /timeout|aborted/i.test(msg);
  if (isRefused) {
    return {
      errorCode: 'ECONNREFUSED',
      error: `无法连接本地唱歌服务（${serviceUrl}，端口未监听），请先启动 hakimi-singer 后端或检查服务地址配置`,
      guide: SINGER_DEPLOY_GUIDE,
    };
  }
  if (isTimeout) {
    return {
      errorCode: 'TIMEOUT',
      error: `连接本地唱歌服务超时（${serviceUrl}），请检查服务是否忙碌、卡死或端口被其他程序占用`,
      guide: SINGER_DEPLOY_GUIDE,
    };
  }
  return {
    errorCode: code || 'NETWORK_ERROR',
    error: `请求本地唱歌服务失败（${serviceUrl}）：${msg || '网络异常'}`,
    guide: SINGER_DEPLOY_GUIDE,
  };
}

async function handleSingCommand({ sessionKey, isOwner, argsText, acappella, config }) {
  if (config?.ownerOnly !== false && !isOwner) {
    return { handled: false };
  }
  const song = cleanSongCandidate(argsText) || String(argsText || '').trim();
  if (!song) {
    return {
      handled: true,
      reply: `用法：/${acappella ? '清唱' : '唱'} 歌名（例如：/${acappella ? '清唱' : '唱'} 晴天）`,
    };
  }
  const serviceUrl = getServiceUrl(config);
  try {
    const { ok, status, data, parsed } = await callSingerJson(`${serviceUrl}/jobs/sing`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionKey,
        song,
        acappella,
        sendToQQ: true,
        sendCachedDirectly: true,
      }),
    }, 2000);

    if (!ok || !parsed) {
      return {
        handled: true,
        reply: `点歌服务响应异常（HTTP ${status}）：${data?.error || '服务返回无效响应'}`,
      };
    }
    if (data?.status === 'cached') {
      const safeVoice = sanitizeVoiceName(data.voiceName);
      return {
        handled: true,
        reply: data.sentDirectly
          ? `以前唱过《${song}》（${acappella ? '清唱版' : '伴奏版'}），语音条已经发过去啦～`
          : `已命中本地缓存《${song}》${safeVoice ? `（${safeVoice}）` : ''}，但唱歌服务未确认直发成功，请检查直发配置或直接自然语言点歌触发发送。`,
      };
    }
    if (data?.status === 'busy') {
      return {
        handled: true,
        reply: `正在忙着唱上一首《${data.currentSong || '歌曲'}》呢，稍等一会再点《${song}》～`,
      };
    }
    if (data?.status === 'queued') {
      return {
        handled: true,
        reply: `收到点歌《${song}》（${acappella ? '清唱' : '带伴奏'}），正在清嗓子现学，大概半分钟后给你发语音条～`,
      };
    }
    return { handled: true, reply: `点歌请求异常：${data?.error || '未知错误'}` };
  } catch (err) {
    const diag = classifySingerFetchError(err, serviceUrl);
    return {
      handled: true,
      reply: diag.error,
    };
  }
}

export default {
  id: 'sing-cover',
  name: '专属音色自然点歌',
  version: '1.0.2',
  description: '识别主人自然语言点歌并现场翻唱/清唱（随包内置零依赖 hakimi_singer.py 本地服务端与一键启动脚本，支持成品曲库缓存秒发与自定义 Demucs/Seed-VC 合成接入）。',
  module: 'behavior',
  capsuleId: 'sing-cover',
  capsuleLabel: '自然点歌',
  capabilities: ['network'],
  settings: [
    {
      key: 'ownerOnly',
      label: '仅主人可点歌',
      type: 'boolean',
      default: true,
      description: '开启后仅主人可在私聊或群聊中点歌，防止群友刷屏消耗本机算力',
    },
    {
      key: 'serviceUrl',
      label: '本地唱歌服务地址',
      type: 'text',
      default: 'http://127.0.0.1:3199',
      description: 'hakimi-singer HTTP 服务监听地址',
    },
  ],
  commands: {
    '/唱': async ({ sessionKey, isOwner, argsText, config }) =>
      handleSingCommand({ sessionKey, isOwner, argsText, acappella: false, config }),
    '/清唱': async ({ sessionKey, isOwner, argsText, config }) =>
      handleSingCommand({ sessionKey, isOwner, argsText, acappella: true, config }),
    '/唱歌状态': async ({ isOwner, config }) => {
      if (config?.ownerOnly !== false && !isOwner) return { handled: false };
      const serviceUrl = getServiceUrl(config);
      try {
        const { ok, status, data, parsed } = await callSingerJson(`${serviceUrl}/healthz`, {}, 1500);
        if (!ok) {
          return {
            handled: true,
            reply: `唱歌服务 HTTP 异常（${serviceUrl}，HTTP ${status}）：${data?.error || '请确认端口对应的是 hakimi-singer 服务'}`,
          };
        }
        if (!parsed || data?.ok === false) {
          return {
            handled: true,
            reply: `唱歌服务返回无效响应（${serviceUrl}）：${data?.error || '未返回有效健康检查 JSON'}`,
          };
        }
        const last = data?.lastJob
          ? `最近一首：《${data.lastJob.song}》(${data.lastJob.status}, ${data.lastJob.elapsedSec || 0}s)`
          : '暂无历史任务';
        return {
          handled: true,
          reply: `🎤 唱歌服务在线 | 声纹就绪=${Boolean(data?.refVoiceReady)} | 状态=${data?.busy ? `正在唱《${data.currentSong}》` : '空闲'} | 已缓存 ${data?.cachedCount ?? 0} 首\n${last}`,
        };
      } catch (err) {
        const diag = classifySingerFetchError(err, serviceUrl);
        return {
          handled: true,
          reply: `${diag.error}\n部署与协议说明：${diag.guide}`,
        };
      }
    },
  },
  actions: {
    status: {
      label: '检查本地唱歌服务状态',
      run: async ({ config }) => {
        const serviceUrl = getServiceUrl(config);
        try {
          const { ok, status, data, parsed } = await callSingerJson(`${serviceUrl}/healthz`, {}, 1500);
          if (!ok) {
            return {
              ok: false,
              errorCode: 'HTTP_ERROR',
              status,
              serviceUrl,
              error: data?.error || `本地唱歌服务返回 HTTP ${status}，请确认该端口运行的是 hakimi-singer 的 /healthz 接口`,
              guide: SINGER_DEPLOY_GUIDE,
            };
          }
          if (!parsed || data?.ok === false) {
            return {
              ok: false,
              errorCode: 'INVALID_RESPONSE',
              status,
              serviceUrl,
              error: data?.error || '服务端未返回有效的健康检查 JSON（可能端口被其他服务占用）',
              guide: SINGER_DEPLOY_GUIDE,
            };
          }
          return { ...data, ok: true, status, serviceUrl };
        } catch (err) {
          const diag = classifySingerFetchError(err, serviceUrl);
          return { ok: false, serviceUrl, ...diag };
        }
      },
    },
  },
  hooks: {
    onMessage: async ({ sessionKey, text, plain, isOwner, config }) => {
      const nowMs = Date.now();
      pruneExpiredPending(nowMs);
      if (config?.ownerOnly !== false && !isOwner) {
        return { block: false };
      }
      const rawMsg = String(plain || text || '').trim();
      const intent = parseSingIntent(rawMsg);
      if (intent && sessionKey) {
        pendingBySession.set(sessionKey, {
          ...intent,
          rawMsg,
          ts: nowMs,
        });
      }
      return { block: false };
    },

    onBeforeWake: async ({ sessionKey, isOwnerSession, recentUserText, config }) => {
      const nowMs = Date.now();
      pruneExpiredPending(nowMs);
      const sk = String(sessionKey || '');
      const isGroupSession = /^(?:qq:|wechat:)?group:/i.test(sk) || sk.includes('group:');
      let intent = sk ? pendingBySession.get(sk) : null;
      if (intent) {
        pendingBySession.delete(sk);
        if (intent.rawMsg) {
          consumedFallbackBySession.set(sk, { text: intent.rawMsg, ts: nowMs });
        }
      } else if (!isGroupSession && !(config?.ownerOnly !== false && !isOwnerSession)) {
        const rawText = (Array.isArray(recentUserText)
          ? String(recentUserText[recentUserText.length - 1] || '')
          : String(recentUserText || '')).trim();
        const lastConsumed = sk ? consumedFallbackBySession.get(sk) : null;
        if (rawText && (!lastConsumed || lastConsumed.text !== rawText)) {
          intent = parseSingIntent(rawText);
          if (intent && sk) {
            consumedFallbackBySession.set(sk, { text: rawText, ts: nowMs });
            if (consumedFallbackBySession.size > MAX_CONSUMED_SESSIONS) {
              const firstKey = consumedFallbackBySession.keys().next().value;
              if (firstKey !== undefined) consumedFallbackBySession.delete(firstKey);
            }
          }
        }
      }

      if (!intent) return {};

      const serviceUrl = getServiceUrl(config);
      const modeLabel = intent.acappella ? '清唱' : '带伴奏演唱';
      const safeSong = sanitizeInlinePromptText(intent.song, 32) || '点选歌曲';
      try {
        const { ok, status, data, parsed } = await callSingerJson(`${serviceUrl}/jobs/sing`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sessionKey,
            song: intent.song,
            acappella: intent.acappella,
            sendToQQ: true,
            sendCachedDirectly: false,
          }),
        }, 1500);

        if (!ok || !parsed) {
          const safeErr = sanitizeInlinePromptText(data?.error, 48) || `HTTP ${status}`;
          return {
            extraPrompt: `【自然点歌·异常】主人想点歌《${safeSong}》，但唱歌服务响应异常（${safeErr}）。请如实简洁告知主人，不要假装已经唱歌或用 qq_speak 念歌词。`,
          };
        }
        if (data?.status === 'cached') {
          const safeVoice = sanitizeVoiceName(data.voiceName);
          if (!safeVoice) {
            return {
              extraPrompt: `【自然点歌·异常】主人想点歌《${safeSong}》，本地缓存文件名格式非法，已拦截调用。请如实告知主人检查本地唱歌缓存文件，严禁用 qq_speak 念歌词替代。`,
            };
          }
          return {
            extraPrompt: `【自然点歌·命中缓存】主人想听你${modeLabel}《${safeSong}》，本地已有专属音色成品。请直接调用 qq_send_voice，其中参数 voice 字面量填 ${JSON.stringify(safeVoice)}，throughSeq 填快照里的 readThroughSeq；严禁使用 qq_speak 念歌词替代！`,
          };
        }
        if (data?.status === 'queued') {
          return {
            extraPrompt: `【自然点歌·后台学唱中】主人点歌《${safeSong}》（${modeLabel}），本地换声引擎已开始准备，约 30~60 秒后会自动把你的专属音色歌声语音条发到当前聊天。本轮请先按人设自然回一句表示正在清嗓子准备开唱（15~30 字纯口语，勿写括号舞台动作）；严禁调用 qq_speak 自己念歌词！`,
          };
        }
        if (data?.status === 'busy') {
          const safeCur = sanitizeInlinePromptText(data.currentSong, 32) || '歌曲';
          return {
            extraPrompt: `【自然点歌·排队中】本地唱歌服务正在处理上一首《${safeCur}》，请按人设语气让主人稍等几十秒再点《${safeSong}》。`,
          };
        }
        const safeErr = sanitizeInlinePromptText(data?.error, 48) || '未知错误';
        return {
          extraPrompt: `【自然点歌·异常】主人想点歌《${safeSong}》，但唱歌服务返回异常（${safeErr}）。请如实简洁告知主人，不要假装已经唱歌或用 qq_speak 念歌词。`,
        };
      } catch {
        return {
          extraPrompt: `【自然点歌·服务离线】主人想点歌《${safeSong}》，但本机唱歌服务（${serviceUrl}）当前未启动或超时未响应。请按人设如实提醒主人先启动本地唱歌服务，严禁用 qq_speak 念歌词凑数。`,
        };
      }
    },
  },
};
