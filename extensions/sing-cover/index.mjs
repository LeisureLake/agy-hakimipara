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
const pendingBySession = new Map();

function pruneExpiredPending(nowMs = Date.now()) {
  for (const [key, item] of pendingBySession.entries()) {
    if (!item || nowMs - item.ts > PENDING_TTL_MS) {
      pendingBySession.delete(key);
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
      .replace(/^(?:给我|帮我|替我|为我)\s*/, '');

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
  if (/^(?:歌|首歌|一首歌|一首|两句|几句|一下|吧|吗|呢|什么|什么歌|语音)$/i.test(s)) {
    return '';
  }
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
  // 如果是「来xxx」，必须显式带点歌量词或歌名书名号，避免「来一杯奶茶」「来玩游戏」误触发
  if (action === '来') {
    const hasSongHint = /^(?:一下|一首|一曲|首|曲)\s+/.test(cleaned.slice(m[0].indexOf('来') + 1))
      || /[《「].+[》」]/.test(rest)
      || /(?:一首|一曲|首)\s*[^，。！？]{1,32}$/.test(cleaned);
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
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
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
    const { data } = await callSingerJson(`${serviceUrl}/jobs/sing`, {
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

    if (data?.status === 'cached') {
      return {
        handled: true,
        reply: data.sentDirectly
          ? `以前唱过《${song}》（${acappella ? '清唱版' : '伴奏版'}），语音条已经发过去啦～`
          : `缓存命中《${song}》（${data.voiceName}），马上发给你！`,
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
    return {
      handled: true,
      reply: `本机唱歌服务（${serviceUrl}）暂未启动或连接失败：${err?.message || err}`,
    };
  }
}

export default {
  id: 'sing-cover',
  name: '专属音色自然点歌',
  version: '1.0.0',
  description: '用当前专属 BreezeBlue 音色，识别主人自然语言点歌并现场翻唱/清唱（需启动本地 hakimi-singer 服务）。',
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
        const { data } = await callSingerJson(`${serviceUrl}/healthz`, {}, 1500);
        const last = data?.lastJob
          ? `最近一首：《${data.lastJob.song}》(${data.lastJob.status}, ${data.lastJob.elapsedSec || 0}s)`
          : '暂无历史任务';
        return {
          handled: true,
          reply: `🎤 唱歌服务在线 | 声纹就绪=${Boolean(data?.refVoiceReady)} | 状态=${data?.busy ? `正在唱《${data.currentSong}》` : '空闲'} | 已缓存 ${data?.cachedCount ?? 0} 首\n${last}`,
        };
      } catch (err) {
        return {
          handled: true,
          reply: `唱歌服务未连接（${serviceUrl}）：${err?.message || err}`,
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
          const { data } = await callSingerJson(`${serviceUrl}/healthz`, {}, 1500);
          return { ok: true, serviceUrl, ...data };
        } catch (err) {
          return { ok: false, serviceUrl, error: err?.message || String(err) };
        }
      },
    },
  },
  hooks: {
    onMessage: async ({ sessionKey, text, plain, isOwner, config }) => {
      pruneExpiredPending();
      if (config?.ownerOnly !== false && !isOwner) {
        return { block: false };
      }
      const intent = parseSingIntent(plain || text);
      if (intent && sessionKey) {
        pendingBySession.set(sessionKey, {
          ...intent,
          ts: Date.now(),
        });
      }
      return { block: false };
    },

    onBeforeWake: async ({ sessionKey, isOwnerSession, recentUserText, config }) => {
      pruneExpiredPending();
      let intent = sessionKey ? pendingBySession.get(sessionKey) : null;
      if (intent) {
        pendingBySession.delete(sessionKey);
      } else if (!(config?.ownerOnly !== false && !isOwnerSession)) {
        const rawText = Array.isArray(recentUserText)
          ? String(recentUserText[recentUserText.length - 1] || '')
          : String(recentUserText || '');
        intent = parseSingIntent(rawText);
      }

      if (!intent) return {};

      const serviceUrl = getServiceUrl(config);
      const modeLabel = intent.acappella ? '清唱' : '带伴奏演唱';
      try {
        const { data } = await callSingerJson(`${serviceUrl}/jobs/sing`, {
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

        if (data?.status === 'cached' && data?.voiceName) {
          return {
            extraPrompt: `【自然点歌·命中缓存】主人想听你${modeLabel}《${intent.song}》，本地已有你唱好的专属音色成品「${data.voiceName}」。请直接调用 qq_send_voice(key, token, voice="${data.voiceName}", throughSeq=快照里的readThroughSeq) 把歌声发出去；严禁使用 qq_speak 念歌词替代！`,
          };
        }
        if (data?.status === 'queued') {
          return {
            extraPrompt: `【自然点歌·后台学唱中】主人点歌《${intent.song}》（${modeLabel}），本地换声引擎已开始准备，约 30~60 秒后会自动把你的专属音色歌声语音条发到当前聊天。本轮请先按人设自然回一句表示正在清嗓子准备开唱（15~30 字纯口语，勿写括号舞台动作）；严禁调用 qq_speak 自己念歌词！`,
          };
        }
        if (data?.status === 'busy') {
          return {
            extraPrompt: `【自然点歌·排队中】本地唱歌服务正在处理上一首《${data.currentSong || '歌曲'}》，请按人设语气让主人稍等几十秒再点《${intent.song}》。`,
          };
        }
        return {
          extraPrompt: `【自然点歌·异常】主人想点歌《${intent.song}》，但唱歌服务返回异常（${data?.error || '未知错误'}）。请如实简洁告知主人，不要假装已经唱歌或用 qq_speak 念歌词。`,
        };
      } catch {
        return {
          extraPrompt: `【自然点歌·服务离线】主人想点歌《${intent.song}》，但本机唱歌服务（${serviceUrl}）当前未启动或超时未响应。请按人设如实提醒主人先启动本地唱歌服务，严禁用 qq_speak 念歌词凑数。`,
        };
      }
    },
  },
};
