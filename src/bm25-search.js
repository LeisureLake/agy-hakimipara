/**
 * 零依赖中英文混合分词与 Okapi BM25 精准相关性检索引擎 (src/bm25-search.js)
 *
 * 用于在跨端共享记忆账本与会话长期记忆（话题 / 想法 / 群友印象）积累至上百条时，
 * 根据当前群聊/私聊正在讨论的实时上下文（contextQuery），零外部模型消耗地在毫秒内
 * 混合召回「📌 置顶常驻 + 🎯 BM25 当前话题高相关老记忆 + 🕒 最新近期记忆」。
 */
import { truncateText } from './md-to-plain.js';

const ASCII_WORD_RE = /[a-z0-9_]{2,}/g;
const CJK_RUN_RE = /[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]+/g;

const STOPWORDS = new Set([
  '的', '了', '是', '在', '我', '你', '他', '她', '它', '们', '这', '那',
  '和', '与', '或', '就', '都', '也', '很', '啊', '呢', '吧', '吗', '哦',
  '哈', '呀', '啦', '呗', '嘛', '噢', '嗯', '唉', '喂', '嘿', '有', '没',
  '不', '要', '去', '来', '说', '看', '把', '被', '给', '让', '个', '人',
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'are', 'was', 'have', 'not', 'you',
]);

/**
 * 中英文混合分词（ASCII 词元 + CJK 重叠二元词组 + 短词单字）
 * @param {string} text
 * @returns {string[]}
 */
export function tokenizeMultilingual(text) {
  const low = String(text ?? '').toLowerCase().trim();
  if (!low) return [];
  const tokens = [];

  const asciiMatches = low.match(ASCII_WORD_RE);
  if (asciiMatches) {
    for (const w of asciiMatches) {
      if (!STOPWORDS.has(w)) tokens.push(w);
    }
  }

  const cjkRuns = low.match(CJK_RUN_RE);
  if (cjkRuns) {
    for (const run of cjkRuns) {
      const len = run.length;
      if (len === 1) {
        if (!STOPWORDS.has(run)) tokens.push(run);
        continue;
      }
      for (let i = 0; i < len - 1; i += 1) {
        const bg = run.slice(i, i + 2);
        if (!STOPWORDS.has(bg[0]) || !STOPWORDS.has(bg[1])) {
          tokens.push(bg);
        }
      }
      if (len <= 4) {
        for (let i = 0; i < len; i += 1) {
          const ch = run[i];
          if (!STOPWORDS.has(ch)) tokens.push(ch);
        }
      }
    }
  }
  return tokens;
}

/**
 * 对候选文档列表按 Okapi BM25 计算与 queryText 的相关性得分并降序排列
 * @template T
 * @param {T[]} items
 * @param {string} queryText
 * @param {{ getText?: (item: T) => string, k1?: number, b?: number, minScore?: number }} [opts]
 * @returns {Array<{ item: T, score: number, index: number }>}
 */
export function rankByBm25(items, queryText, opts = {}) {
  const list = Array.isArray(items) ? items : [];
  if (list.length === 0) return [];
  const getText = typeof opts.getText === 'function' ? opts.getText : (x) => String(x?.content ?? x?.text ?? x ?? '');
  const k1 = Number.isFinite(Number(opts.k1)) ? Number(opts.k1) : 1.5;
  const b = Number.isFinite(Number(opts.b)) ? Number(opts.b) : 0.75;
  const minScore = Number.isFinite(Number(opts.minScore)) ? Number(opts.minScore) : 0.05;

  const qTokens = tokenizeMultilingual(queryText);
  if (qTokens.length === 0) return [];
  const uniqueQ = [...new Set(qTokens)].slice(0, 64);

  const nDocs = list.length;
  const docTokenMaps = new Array(nDocs);
  const docLengths = new Array(nDocs);
  let totalDl = 0;

  const df = new Map();
  for (const t of uniqueQ) df.set(t, 0);

  for (let i = 0; i < nDocs; i += 1) {
    const dt = tokenizeMultilingual(getText(list[i]));
    docLengths[i] = dt.length;
    totalDl += dt.length;
    const tfMap = new Map();
    for (const tok of dt) {
      tfMap.set(tok, (tfMap.get(tok) || 0) + 1);
    }
    docTokenMaps[i] = tfMap;
    for (const qt of uniqueQ) {
      if (tfMap.has(qt)) df.set(qt, (df.get(qt) || 0) + 1);
    }
  }

  const avgDl = Math.max(1, totalDl / nDocs);
  const idf = new Map();
  for (const qt of uniqueQ) {
    const docFreq = df.get(qt) || 0;
    if (docFreq <= 0) continue;
    // 平滑正值 IDF，确保小规模记忆库（如只有几条时）命中也有正分
    idf.set(qt, Math.log(1 + (nDocs - docFreq + 0.5) / (docFreq + 0.5)));
  }

  const norm = Math.max(1, Math.sqrt(uniqueQ.length));
  const scored = [];
  for (let i = 0; i < nDocs; i += 1) {
    const tfMap = docTokenMaps[i];
    const dl = Math.max(1, docLengths[i]);
    let rawScore = 0;
    for (const [qt, termIdf] of idf.entries()) {
      const tf = tfMap.get(qt) || 0;
      if (tf <= 0) continue;
      const denom = tf + k1 * (1 - b + b * (dl / avgDl));
      rawScore += termIdf * ((tf * (k1 + 1)) / denom);
    }
    const score = Math.round((rawScore / norm) * 10000) / 10000;
    if (score >= minScore) {
      scored.push({ item: list[i], score, index: i });
    }
  }

  scored.sort((a, b2) => (b2.score - a.score) || (a.index - b2.index));
  return scored;
}

/**
 * 混合三路召回：置顶常驻 + BM25 当前话题高相关老记忆 + 最新近期记忆
 * @template T
 * @param {T[]} allItems
 * @param {{
 *   queryText?: string,
 *   limit?: number,
 *   getText?: (item: T) => string,
 *   isPinned?: (item: T) => boolean,
 *   getTime?: (item: T) => number,
 * }} [opts]
 * @returns {T[]}
 */
export function selectHybridMemories(allItems, opts = {}) {
  const list = Array.isArray(allItems) ? allItems : [];
  const limit = Math.max(0, Number(opts.limit) || 12);
  if (limit <= 0 || list.length === 0) return [];

  const isPinned = typeof opts.isPinned === 'function' ? opts.isPinned : (x) => Boolean(x?.pinned);
  const getTime = typeof opts.getTime === 'function' ? opts.getTime : (x) => Number(x?.updatedAt ?? x?.createdAt ?? 0) || 0;
  const getText = typeof opts.getText === 'function' ? opts.getText : (x) => String(x?.content ?? x?.text ?? '');
  const queryText = String(opts.queryText || '').trim();

  if (!queryText && list.length <= limit) {
    return [...list].sort((a, b) => (Number(isPinned(b)) - Number(isPinned(a))) || (getTime(b) - getTime(a)));
  }

  if (queryText && list.length <= limit) {
    const ranked = rankByBm25(list, queryText, { getText, minScore: 0.05 });
    const scoreMap = new Map(ranked.map((r) => [r.item, r.score]));
    return [...list].sort((a, b) => {
      const sa = scoreMap.get(a) || 0;
      const sb = scoreMap.get(b) || 0;
      if (sa !== sb) return sb - sa;
      return (Number(isPinned(b)) - Number(isPinned(a))) || (getTime(b) - getTime(a));
    });
  }

  const chosen = [];
  const chosenSet = new Set();
  const pushUnique = (item) => {
    if (!item || chosenSet.has(item) || chosen.length >= limit) return false;
    chosenSet.add(item);
    chosen.push(item);
    return true;
  };

  // 1. 置顶条目优先常驻
  const pinned = list.filter((x) => isPinned(x)).sort((a, b) => getTime(b) - getTime(a));
  for (const p of pinned) {
    if (chosen.length >= limit) break;
    pushUnique(p);
  }
  if (chosen.length >= limit) return chosen;

  const restPool = list.filter((x) => !chosenSet.has(x));
  const remainingSlots = limit - chosen.length;

  // 2. BM25 话题高相关召回（最多占剩余槽位的 65%，保底至少留 2~4 个近期槽位防近因遗忘）
  if (queryText) {
    const bm25Quota = Math.max(1, Math.ceil(remainingSlots * 0.65));
    const ranked = rankByBm25(restPool, queryText, { getText, minScore: 0.08 });
    let pickedBm25 = 0;
    for (const r of ranked) {
      if (pickedBm25 >= bm25Quota || chosen.length >= limit) break;
      if (pushUnique(r.item)) pickedBm25 += 1;
    }
  }

  // 3. 其余槽位按时间倒序补充最新近期记忆
  if (chosen.length < limit) {
    const byRecent = restPool
      .filter((x) => !chosenSet.has(x))
      .sort((a, b) => getTime(b) - getTime(a));
    for (const rec of byRecent) {
      if (chosen.length >= limit) break;
      pushUnique(rec);
    }
  }

  return chosen;
}

export function compactOneLine(text, maxLen = 64) {
  const s = String(text ?? '').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s) return '';
  return s.length > maxLen ? `${truncateText(s, maxLen)}…` : s;
}

function formatAgeBrief(ts, nowMs) {
  const n = Number(ts) || 0;
  if (!n || n <= 0) return '';
  const diffMin = Math.max(0, Math.round((nowMs - n) / 60000));
  if (diffMin < 1) return '刚刚';
  if (diffMin < 60) return `${diffMin}分钟前`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 48) return `${diffHr}小时前`;
  return `${Math.round(diffHr / 24)}天前`;
}

/**
 * 为二代私聊构建「跨群近期记忆摘要」，解决私聊与群聊“两个脑子不互通”的问题，
 * 同时按身份严格分级防跨群泄密：
 * - 主人私聊（isOwner=true）：可跨读所有白名单活跃群的近期对话与进行中话题；
 * - 普通好友私聊（isOwner=false）：仅允许读取该用户本人实际发过言的共同群中，
 *   猫猫对他的群内印象、他本人与猫猫的近期互动、以及相关话题，绝不泄露其他群的内容。
 */
export function buildPrivateCrossGroupMemory({
  privateKey = '',
  isOwner = false,
  ownerQQ = '',
  groupEntries = [],
  contextQuery = '',
  sanitize = (s) => String(s ?? ''),
  maxGroups = 3,
  maxMessages = 4,
  maxChars = 900,
  nowMs = Date.now(),
} = {}) {
  const m = /^(?:(qq|wechat):)?private:(\d+)$/i.exec(String(privateKey ?? '').trim());
  if (!m) return '';
  const targetPlat = (m[1] || 'qq').toLowerCase();
  const targetUid = m[2];
  const resolvedOwnerUid = targetPlat === 'qq'
    ? (String(ownerQQ ?? '').trim() || (isOwner ? targetUid : ''))
    : (isOwner ? targetUid : '');
  const groupLimit = Math.max(1, Math.min(8, Number(maxGroups) || 3));
  const msgLimit = Math.max(1, Math.min(8, Number(maxMessages) || 4));
  const charBudget = Math.max(200, Math.min(2500, Number(maxChars) || 900));

  const candidates = [];
  for (const entry of (Array.isArray(groupEntries) ? groupEntries : [])) {
    const key = String(entry?.key ?? '');
    const gm = /^(?:(qq|wechat):)?group:(\d+)$/i.exec(key);
    const st = entry?.state;
    if (!gm || !st || typeof st !== 'object') continue;
    const groupPlat = (gm[1] || 'qq').toLowerCase();
    if (groupPlat !== targetPlat) continue;
    const groupId = gm[2];

    const recent = Array.isArray(st.recentMessages) ? st.recentMessages.filter((x) => x && (x.plain || x.text)) : [];
    const topics = Array.isArray(st.activeTopics) ? st.activeTopics.filter((t) => t && t.text) : [];
    const impressions = st.memberImpressions && typeof st.memberImpressions === 'object' ? st.memberImpressions : {};

    let userMessages = [];
    let userNames = new Set();
    if (!isOwner) {
      userMessages = recent.filter((x) => !x.isSelf && String(x.userId ?? x.senderId ?? '') === targetUid);
      if (userMessages.length === 0) continue; // 强隔离：非主人只能看自己发过言的共同群
      for (const um of userMessages) {
        const nm = String(um.sender ?? '').trim();
        if (nm) userNames.add(nm);
      }
    } else if (recent.length === 0 && topics.length === 0) {
      continue;
    }

    const lastMsgTs = recent.length ? (Number(recent[recent.length - 1]?.time) || 0) : 0;
    const lastTopicTs = topics.reduce((mx, t) => Math.max(mx, Number(t.lastMentionAt) || 0), 0);
    const lastActiveAt = Math.max(lastMsgTs, lastTopicTs, Number(st.lastAiReplyAt) || 0, Number(st.lastIncomingAt) || 0);
    const searchCorpus = [
      `群${groupId}`,
      ...topics.map((t) => t.text),
      ...recent.slice(-8).map((x) => String(x.plain || x.text || '')),
    ].join(' ');

    candidates.push({
      groupId,
      st,
      recent,
      topics,
      impressions,
      userNames,
      lastActiveAt,
      searchCorpus,
    });
  }

  if (candidates.length === 0) return '';

  // 结合 BM25 话题相关度与最近活跃时间筛选出最相关的前 N 个群
  const pickedGroups = selectHybridMemories(candidates, {
    queryText: String(contextQuery || '').trim(),
    limit: groupLimit,
    getText: (g) => g.searchCorpus,
    isPinned: () => false,
    getTime: (g) => g.lastActiveAt,
  });

  const blocks = [];
  for (const g of pickedGroups) {
    const age = formatAgeBrief(g.lastActiveAt, nowMs);
    const subLines = [`[群 ${g.groupId}${age ? ` · 最近活跃 ${age}` : ''}]`];

    // 1. 话题摘要（最多 2 条）
    if (g.topics.length > 0) {
      const topTopics = selectHybridMemories(g.topics, {
        queryText: String(contextQuery || '').trim(),
        limit: 2,
        getText: (t) => `${t.text} ${t.pendingQuestion || ''}`,
        isPinned: () => false,
        getTime: (t) => Number(t.lastMentionAt) || 0,
      });
      const topicStr = topTopics
        .map((t) => compactOneLine(sanitize(t.text), 48))
        .filter(Boolean)
        .join('；');
      if (topicStr) subLines.push(`  话题：${topicStr}`);
    }

    // 2. 非主人时附加猫猫对该用户本人在该群的印象
    if (!isOwner) {
      const impHits = [];
      for (const [name, rec] of Object.entries(g.impressions)) {
        if (name === targetUid || g.userNames.has(name)) {
          const note = compactOneLine(sanitize(typeof rec === 'string' ? rec : (rec?.note || '')), 60);
          if (note) impHits.push(`${sanitize(name)}(${note})`);
        }
      }
      if (impHits.length > 0) {
        subLines.push(`  群内印象：${impHits.slice(0, 2).join('；')}`);
      }
    }

    // 3. 近期消息精简摘录
    let pickedMsgs = [];
    if (isOwner) {
      pickedMsgs = g.recent.slice(-msgLimit);
    } else {
      // 普通群友：只取他自己说的话，以及紧接在他之后的猫猫回复（防泄露群内其他路人对话）
      const rel = [];
      for (let i = 0; i < g.recent.length; i += 1) {
        const cur = g.recent[i];
        const isTargetUser = !cur.isSelf && String(cur.userId ?? cur.senderId ?? '') === targetUid;
        if (isTargetUser) {
          rel.push(cur);
          const next = g.recent[i + 1];
          if (next && next.isSelf) {
            rel.push(next);
            i += 1;
          }
        }
      }
      pickedMsgs = rel.slice(-msgLimit);
    }

    for (const msg of pickedMsgs) {
      let who = '你(群里)';
      if (!msg.isSelf) {
        const baseName = compactOneLine(sanitize(msg.sender || '群友'), 18) || '群友';
        const uid = String(msg.userId ?? msg.senderId ?? '').trim();
        const isMsgOwner = Boolean(msg.isOwner || (resolvedOwnerUid && uid && uid === resolvedOwnerUid));
        const isTargetSelf = Boolean(uid && uid === targetUid);
        let roleTag = '';
        if (isTargetSelf && isMsgOwner) roleTag = '[主人/当前私聊对象]';
        else if (isTargetSelf) roleTag = '[当前私聊对象]';
        else if (isMsgOwner) roleTag = '[主人]';
        who = uid ? `${baseName}(${uid})${roleTag}` : `${baseName}${roleTag}`;
      }
      const body = compactOneLine(sanitize(msg.plain || msg.text || ''), 64);
      if (body) subLines.push(`  - ${who}：${body}`);
    }

    if (subLines.length > 1) {
      blocks.push(subLines.join('\n'));
    }
  }

  if (blocks.length === 0) return '';

  const header = isOwner
    ? '【跨群近期记忆（主人视野 · 以下是你在各群刚聊过的内容与话题，和私聊共用同一颗脑子）】'
    : '【共同群聊记忆（你与对方在共同群里的近期互动与印象；绝不提及对方不在的其他群）】';

  const joined = `${header}\n${blocks.join('\n')}`;
  if (joined.length <= charBudget) return joined;
  return `${joined.slice(0, charBudget - 1)}…`;
}

const TRANSIENT_STATE_RE = /(?:刚吃完|刚吃过|正在吃|准备吃|饿了|好饿|困了|好困|刚醒|刚起床|准备睡|要睡了|去睡觉|在上班|在摸鱼|去洗澡|刚洗完澡|刚到家|在路上|在回家|发烧了|感冒中|刚下班|刚下课|刚才在|刚刚在)/;
const LONG_TERM_GUARD_RE = /(?:经常|每天|总是|习惯|一直|喜欢|讨厌|老家|生日|工作是|职业|住址)/;

/**
 * 识别属于短期瞬时状态（吃饭/犯困/通勤等）的记忆文本，避免长期误当永久事实召回。
 */
export function isShortTermStateFact(text = '') {
  const s = String(text ?? '').trim();
  if (!s) return false;
  if (LONG_TERM_GUARD_RE.test(s)) return false;
  return TRANSIENT_STATE_RE.test(s);
}

/**
 * 计算记忆时间衰减系数：
 * - 核心置顶（importance >= 5）永久不衰减 (= 1)
 * - 短期瞬时状态：12h 半衰期，超过 36h TTL 归零淘汰
 * - 常规记忆：45 天温和半衰期，保底 0.35
 */
export function computeMemoryDecayFactor(updatedAt, nowMs = Date.now(), { isTransient = false, importance = 3 } = {}) {
  if (Number(importance) >= 5) return 1;
  const ts = Number(updatedAt) || 0;
  if (ts <= 0) return isTransient ? 0.5 : 0.85;
  const ageHours = Math.max(0, (nowMs - ts) / 3_600_000);
  if (isTransient) {
    if (ageHours > 36) return 0;
    return Math.max(0.15, Math.pow(0.5, ageHours / 12));
  }
  return Math.max(0.35, Math.pow(0.5, ageHours / (45 * 24)));
}

function jaccardSimilarity(setA, setB) {
  if (!setA.size || !setB.size) return 0;
  let inter = 0;
  for (const t of setA) {
    if (setB.has(t)) inter += 1;
  }
  const union = setA.size + setB.size - inter;
  return union > 0 ? inter / union : 0;
}

/**
 * 多路 RRF 融合 + 时间衰减滤波 + MMR 最大边际相关性去重选择。
 * @template T
 * @param {Array<{ items: T[], weight?: number }>} rankLists
 * @param {{
 *   limit?: number,
 *   rrfK?: number,
 *   mmrLambda?: number,
 *   getId?: (item: T) => string | number,
 *   getText?: (item: T) => string,
 *   getDecay?: (item: T) => number,
 * }} [opts]
 * @returns {T[]}
 */
export function fuseRrfAndMmr(rankLists = [], opts = {}) {
  const limit = Math.max(0, Number(opts.limit) || 6);
  if (limit <= 0) return [];
  const rrfK = Math.max(1, Number(opts.rrfK) || 60);
  const mmrLambda = Math.min(1, Math.max(0, Number(opts.mmrLambda ?? 0.72)));
  const getId = typeof opts.getId === 'function' ? opts.getId : (x, idx) => x?.id ?? idx;
  const getText = typeof opts.getText === 'function' ? opts.getText : (x) => String(x?.content ?? x?.text ?? '');
  const getDecay = typeof opts.getDecay === 'function' ? opts.getDecay : () => 1;

  const entryMap = new Map();
  let orderCounter = 0;
  for (const listDef of (Array.isArray(rankLists) ? rankLists : [])) {
    const arr = Array.isArray(listDef?.items) ? listDef.items : [];
    const weight = Number(listDef?.weight ?? 1) || 1;
    for (let rank = 0; rank < arr.length; rank += 1) {
      const item = arr[rank];
      if (!item) continue;
      const key = String(getId(item, orderCounter));
      orderCounter += 1;
      let rec = entryMap.get(key);
      if (!rec) {
        const decay = Number(getDecay(item));
        rec = { key, item, rrfScore: 0, decay: Number.isFinite(decay) ? decay : 1 };
        entryMap.set(key, rec);
      }
      rec.rrfScore += weight / (rrfK + rank + 1);
    }
  }

  const candidates = [];
  let maxScore = 0;
  for (const rec of entryMap.values()) {
    if (rec.decay <= 0) continue;
    const score = rec.rrfScore * rec.decay;
    if (score > maxScore) maxScore = score;
    candidates.push({
      ...rec,
      score,
      tokens: new Set(tokenizeMultilingual(getText(rec.item))),
    });
  }
  if (!candidates.length) return [];

  const denom = maxScore > 0 ? maxScore : 1;
  for (const c of candidates) {
    c.normRel = c.score / denom;
  }

  const selected = [];
  const remaining = [...candidates];
  while (selected.length < limit && remaining.length > 0) {
    let bestIdx = 0;
    let bestMmr = -Infinity;
    for (let i = 0; i < remaining.length; i += 1) {
      const cand = remaining[i];
      let maxSim = 0;
      for (const picked of selected) {
        const sim = jaccardSimilarity(cand.tokens, picked.tokens);
        if (sim > maxSim) maxSim = sim;
      }
      const mmrScore = selected.length === 0
        ? cand.normRel
        : (mmrLambda * cand.normRel) - ((1 - mmrLambda) * maxSim);
      if (mmrScore > bestMmr) {
        bestMmr = mmrScore;
        bestIdx = i;
      }
    }
    const [chosen] = remaining.splice(bestIdx, 1);
    selected.push(chosen);
  }

  return selected.map((x) => x.item);
}
