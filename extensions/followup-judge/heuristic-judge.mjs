/**
 * 本地启发式意图判官（零网络开销兜底方案）
 * 提炼适配自 intent-keeper 启发式权重模型。
 */

const BASE = 0.30;

const WEIGHTS = {
  poke: 0.70,
  atSelf: 0.50,
  quoteSelf: 0.45,
  quoteOther: -0.30,
  atOther: -0.40,
  atUnknown: -0.15,
  quoteUnknown: -0.10,
  nameOnly: 0.28,
  question: 0.22,
  request: 0.18,
  overlapHigh: 0.20,
  overlapMid: 0.10,
  selfRecent: 0.08,
  selfStale: -0.05,
  noSelfLast: -0.10,
  echo: -0.25,
  emptyOrMedia: -0.30,
  twoParty: -0.10,
  nearZero: 0.04,
  longNoCall: -0.06,
};

const PURE_MEDIA_RE = /^\s*\[(图片|表情|表情包|语音|视频|文件|动画表情|卡片消息|位置|链接)[^\]]*\]\s*$/;
const FILLER_RE = /^(?:[\s哈呵嘿嘻嗯哦额啊61草？?。.、~～!！…]+|ok)$/i;
const QUESTION_RE = /[?？]|(?:什么|吗|呢|咋|几[点个天号岁时]|多久|怎么|为什么|为啥|如何|多少|哪|谁|啥|是不是|能不能|可不可以|要不要|有没有|行不行|好不好|对不对)/;
const REQUEST_RE = /(?:帮我|帮忙|请问|麻烦你?|给我|来一?个|说一?下|讲一?讲|查一?下|看一?下|试一?下|告诉我)/;
const QUOTE_RE = /^\[(?:引用|回复)\s*([^：:\]]{1,40})[：:]/;

const STOP_BIGRAMS = new Set([
  '我的', '你的', '他的', '她的', '我们', '你们', '他们', '这个', '那个', '什么',
  '就是', '不是', '可以', '一个', '现在', '今天', '明天', '还是', '然后', '因为',
  '所以', '但是', '如果', '已经', '没有', '知道', '觉得', '一下', '这样', '那样',
  '时候', '东西', '真的', '其实', '应该', '可能', '一直', '还有', '这种', '那种',
]);

function round3(n) {
  return Number.isFinite(n) ? Math.round(n * 1000) / 1000 : 0;
}

function clamp01(n) {
  if (!Number.isFinite(n)) return BASE;
  return Math.min(0.99, Math.max(0.01, n));
}

function tokenize(text) {
  const out = new Set();
  const s = String(text ?? '').slice(0, 600);
  if (!s) return out;
  const latin = s.toLowerCase().match(/[a-z0-9_]{2,}/g) || [];
  for (const w of latin) {
    if (out.size >= 300) return out;
    out.add(w);
  }
  const runs = s.match(/[\u4e00-\u9fff]+/g) || [];
  for (const run of runs) {
    for (let j = 0; j + 1 < run.length; j += 1) {
      if (out.size >= 300) return out;
      const bi = run.slice(j, j + 2);
      if (!STOP_BIGRAMS.has(bi)) out.add(bi);
    }
  }
  return out;
}

function overlapRatio(a, b) {
  if (!a?.size || !b?.size) return 0;
  const small = a.size <= b.size ? a : b;
  const big = small === a ? b : a;
  let hit = 0;
  for (const tok of small) {
    if (big.has(tok)) hit += 1;
  }
  return hit / small.size;
}

function normForEcho(s) {
  return String(s ?? '').replace(/[\s,，.。!！?？~～、…:：;；'"“”‘’()（）\[\]【】]/g, '').toLowerCase();
}

/**
 * 解析别名配置，返回去重后的有效别名列表。
 */
export function parseAliases(raw) {
  const list = Array.isArray(raw)
    ? raw
    : String(raw ?? '').split(/[,，、;\s]+/);
  const out = [];
  for (const item of list) {
    let s = String(item ?? '').trim();
    if (s.startsWith('@')) s = s.slice(1).trim();
    if (s && !out.includes(s)) out.push(s);
    if (out.length >= 32) break;
  }
  return out;
}

/**
 * 使用本地启发式规则判断新消息是否与机器人或上一轮对话相关。
 */
export function judgeHeuristic({
  candidateText = '',
  senderName = '',
  selfLast = null,
  history = [],
  aliases = [],
  threshold = 0.50,
  relationWindowMs = 75_000,
  nowMs = Date.now(),
} = {}) {
  const t = String(candidateText ?? '').trim();
  const names = parseAliases(aliases);
  const effThreshold = Number.isFinite(Number(threshold)) ? Math.min(0.95, Math.max(0.05, Number(threshold))) : 0.50;
  const effWindowMs = Number.isFinite(Number(relationWindowMs)) && Number(relationWindowMs) > 0 ? Number(relationWindowMs) : 75_000;

  let score = BASE;
  let callSignal = false;
  const reasons = [];

  if (/^\[拍一拍\]/.test(t) && t.includes('拍了拍你')) {
    score += WEIGHTS.poke;
    callSignal = true;
    reasons.push('被拍一拍');
  }

  let atSelfName = '';
  for (const name of names) {
    if (t.includes(`@${name}`)) {
      atSelfName = name;
      break;
    }
  }
  if (atSelfName) {
    score += WEIGHTS.atSelf;
    callSignal = true;
    reasons.push(`@了${atSelfName}`);
  }

  const qm = t.match(QUOTE_RE);
  if (qm) {
    const who = String(qm[1] || '').trim();
    if (names.includes(who) || who === '我') {
      score += WEIGHTS.quoteSelf;
      callSignal = true;
      reasons.push('引用自己');
    } else if (!names.length) {
      score += WEIGHTS.quoteUnknown;
      reasons.push('引用未知目标');
    } else {
      score += WEIGHTS.quoteOther;
      reasons.push(`引用他人(${who})`);
    }
  }

  if (!atSelfName) {
    for (const name of names) {
      if (t.includes(name)) {
        score += WEIGHTS.nameOnly;
        callSignal = true;
        reasons.push(`提到别名(${name})`);
        break;
      }
    }
  }

  if (!atSelfName && (/@/.test(t) || /\[CQ:at/.test(t))) {
    if (names.length) {
      score += WEIGHTS.atOther;
      reasons.push('@了其他人');
    } else {
      score += WEIGHTS.atUnknown;
      reasons.push('存在@但无别名');
    }
  }

  if (t && QUESTION_RE.test(t)) {
    score += WEIGHTS.question;
    reasons.push('问句语气');
  }
  if (t && REQUEST_RE.test(t)) {
    score += WEIGHTS.request;
    reasons.push('请求语气');
  }

  const selfText = selfLast?.text ? String(selfLast.text) : '';
  if (selfText && t) {
    const ratio = overlapRatio(tokenize(t), tokenize(selfText));
    if (ratio >= 0.5) {
      score += WEIGHTS.overlapHigh;
      callSignal = true;
      reasons.push(`与上句高重合(${round3(ratio)})`);
    } else if (ratio >= 0.25) {
      score += WEIGHTS.overlapMid;
      reasons.push(`与上句部分重合(${round3(ratio)})`);
    }
  }

  if (!selfLast || !selfText) {
    score += WEIGHTS.noSelfLast;
    reasons.push('无机器人最近发言');
  } else {
    const atMs = Number(selfLast.at);
    if (Number.isFinite(atMs) && atMs > 0) {
      const age = nowMs - atMs;
      if (age <= effWindowMs) {
        score += WEIGHTS.selfRecent;
        reasons.push('处于对话保持新鲜期');
      } else {
        score += WEIGHTS.selfStale;
        reasons.push('距上次发言已久');
      }
    }
  }

  const nonSelfHist = Array.isArray(history) ? history.filter((m) => m && !m.isSelf) : [];
  if (nonSelfHist.length > 0) {
    const lastH = nonSelfHist[nonSelfHist.length - 1];
    const lastText = String(lastH?.text || '');
    const lastWho = String(lastH?.senderName || '');
    const candWho = String(senderName || '');
    if (lastText && t && normForEcho(lastText) === normForEcho(t)) {
      score += WEIGHTS.echo;
      reasons.push('复读历史消息');
    }
    if (lastWho && candWho && lastWho !== candWho) {
      score += WEIGHTS.twoParty;
      reasons.push('紧接他人话茬');
    }
  }

  if (!t || PURE_MEDIA_RE.test(t) || FILLER_RE.test(t)) {
    score += WEIGHTS.emptyOrMedia;
    reasons.push('空消息/纯媒体/纯语气水词');
  } else if (selfLast?.text) {
    score += WEIGHTS.nearZero;
  }

  if (t.length > 200 && !callSignal) {
    score += WEIGHTS.longNoCall;
    reasons.push('超长无召唤文本');
  }

  const finalScore = round3(clamp01(score));
  return {
    keep: finalScore >= effThreshold,
    score: finalScore,
    threshold: effThreshold,
    reasons,
  };
}
