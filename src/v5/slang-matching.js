import { isSlangColdDemoted } from '../turn-micro-tactics.js';
import { SLANG_KIND, SLANG_STATUS, SLANG_REINFER_MILESTONES, slangScopeVisible, unsafeSlangTeaching, escapeLearnerText, } from './slang-scope.js';
/**
 * 渲染黑话注入块。
 * @param {string} [currentKey] 当前会话 key；给了就只注入「全局 + 当前会话」的条目。
 *
 * 为什么需要会话维度：黑话的 `meaning` / `context` 是**在某个会话里**从群友聊天记录
 * 里提取的，可能带群号、人名、话题。它原来被逐字注入每一个会话 —— 一条不需要知道
 * 任何群号就能成立的跨会话信息流。省略 `currentKey` 时保持既有行为（全部注入），
 * 这样没做改动的调用方行为不变。
 */
const SLANG_QUERY_STOPWORDS = new Set([
    '什么',
    '怎么',
    '这个',
    '那个',
    '可以',
    '就是',
    '不是',
    '没有',
    '一个',
    '一下',
    '现在',
    '今天',
    '明天',
    '昨天',
    '时候',
    '感觉',
    '知道',
    '觉得',
    '我们',
    '你们',
    '他们',
    '自己',
    '大家',
    '这里',
    '那里',
    '这么',
    '那么',
    '为什么',
    '哈哈',
    '哈哈哈',
]);
function shuffleSlangWithRng(arr, rng = Math.random) {
    const out = [...arr];
    const rand = typeof rng === 'function' ? rng : Math.random;
    for (let i = out.length - 1; i > 0; i -= 1) {
        const raw = Number(rand());
        const clamped = Number.isFinite(raw) ? Math.min(0.999999, Math.max(0, raw)) : 0;
        const j = Math.floor(clamped * (i + 1));
        const tmp = out[i];
        out[i] = out[j];
        out[j] = tmp;
    }
    return out;
}
function escapeRegExpLiteral(str) {
    return String(str ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
function hasBoundedAsciiTerm(haystack, needle) {
    if (!needle || !haystack)
        return false;
    if (/^[a-z0-9]{2,4}$/i.test(needle)) {
        return new RegExp(`(?:^|[^a-z0-9])${escapeRegExpLiteral(needle)}(?:[^a-z0-9]|$)`, 'i').test(haystack);
    }
    return haystack.includes(needle);
}
/**
 * 从当前唤醒的聊天语境中提取用于匹配黑话表的高区分度关键词/词组（过滤日常水词）。
 */
export function extractSlangQueryTerms(contextQuery = '') {
    const raw = String(contextQuery || '')
        .trim()
        .toLowerCase();
    if (!raw)
        return [];
    const terms = new Set();
    for (const m of raw.match(/[a-z0-9]{2,20}/g) || []) {
        if (!SLANG_QUERY_STOPWORDS.has(m))
            terms.add(m);
        if (terms.size >= 42)
            break;
    }
    for (const seg of raw.match(/[\u4e00-\u9fa5]{2,}/g) || []) {
        if (seg.length <= 6 && !SLANG_QUERY_STOPWORDS.has(seg)) {
            terms.add(seg);
        }
        for (let i = 0; i <= seg.length - 3 && terms.size < 42; i += 1) {
            const tri = seg.slice(i, i + 3);
            if (!SLANG_QUERY_STOPWORDS.has(tri))
                terms.add(tri);
        }
        for (let i = 0; i <= seg.length - 2 && terms.size < 42; i += 1) {
            const bi = seg.slice(i, i + 2);
            if (!SLANG_QUERY_STOPWORDS.has(bi))
                terms.add(bi);
        }
        if (terms.size >= 42)
            break;
    }
    return [...terms];
}
/**
 * 计算单条已确认黑话与当前群聊上下文的语境相关性得分：
 * - 群友消息原文直接出现黑话词条本体（`content`）给予最高优先权重；
 * - 其次匹配词条、含义（`meaning`）、用法（`usage`）与例句（`example`）的关键词命中。
 */
export function scoreSlangContextMatch(entry, rawContextQuery = '', precomputedTerms = null, vectorScores = null) {
    const raw = String(rawContextQuery || '')
        .trim()
        .toLowerCase();
    const terms = Array.isArray(precomputedTerms) ? precomputedTerms : extractSlangQueryTerms(raw);
    const vecSim = vectorScores instanceof Map
        ? Number(vectorScores.get(entry?.id)) || Number(vectorScores.get(entry?.content)) || 0
        : vectorScores && typeof vectorScores === 'object'
            ? Number(vectorScores[entry?.id]) || Number(vectorScores[entry?.content]) || 0
            : 0;
    if (!raw && !terms.length && vecSim < 0.4)
        return 0;
    const content = String(entry?.content ?? '')
        .trim()
        .toLowerCase();
    if (!content)
        return 0;
    const meaning = String(entry?.meaning ?? '').toLowerCase();
    const usage = String(entry?.usage ?? '').toLowerCase();
    const example = String(entry?.example ?? '').toLowerCase();
    let score = 0;
    if (raw && content.length >= 2 && hasBoundedAsciiTerm(raw, content)) {
        score += 12 + Math.min(6, content.length);
    }
    if (vecSim >= 0.4) {
        score += vecSim * 6;
    }
    for (const t of terms) {
        if (!t || SLANG_QUERY_STOPWORDS.has(t))
            continue;
        const isShortAscii = /^[a-z0-9]{2,4}$/.test(t);
        const hitField = (field) => (isShortAscii ? hasBoundedAsciiTerm(field, t) : field.includes(t));
        if (hitField(content)) {
            score += t.length >= 3 ? 4 : 2.5;
        }
        else if (hitField(meaning) || hitField(usage)) {
            score += t.length >= 3 ? 2 : 1;
        }
        else if (hitField(example)) {
            score += t.length >= 3 ? 1.5 : 0.75;
        }
    }
    return score >= 1.5 ? score : 0;
}
function nonnegativeCount(value) {
    return Math.max(0, Number(value) || 0);
}
export function slangResearchMinimum(values) {
    if (!Array.isArray(values))
        return 2;
    let minimum = Infinity;
    for (const value of values) {
        const n = Number(value);
        if (Number.isSafeInteger(n) && n > 0 && n < minimum)
            minimum = n;
    }
    return Number.isFinite(minimum) ? minimum : 2;
}
/**
 * 判断某条黑话是否需要触发阶梯式二次纠偏重修（借鉴 MaiBot jargon_miner）：
 * - 忽略人工录入与已拒绝条目；
 * - 首次无释义必查；已有释义时当出现次数跨过 3/8/20 阶梯，或冷场次数高于好评（理解跑偏）时重修。
 */
export function shouldReinferSlangEntry(entry, options) {
    if (!entry || typeof entry !== 'object')
        return false;
    if (entry.source === 'manual' || entry.status === SLANG_STATUS.REJECTED)
        return false;
    const count = nonnegativeCount(entry.count);
    if (options && count < slangResearchMinimum(options.thresholds))
        return false;
    const lastInf = nonnegativeCount(entry.lastInferenceCount);
    if (!String(entry.meaning || '').trim())
        return lastInf === 0 || count > lastInf;
    if (count <= lastInf)
        return false;
    const crossedMilestone = SLANG_REINFER_MILESTONES.some((m) => lastInf < m && count >= m);
    if (crossedMilestone)
        return true;
    const cold = Number(entry.coldCount) || 0;
    const good = Number(entry.goodCount) || 0;
    return cold >= 1.5 && cold > good;
}
/**
 * 解析群内显式“现场教学 / 纠错 / 教对暗号”短句（零 Token）。
 * 示例：
 * - "记住黑话 坐牢 是指 打高难本一直卡关出不去"
 * - "不对，坐牢在我们群是指打本一直卡关"
 * - "教个暗号 叮咚鸡 接 大狗叫"
 */
export function parseInlineSlangTeaching(rawText = '', checkSafety = false) {
    const parsed = parseTeaching(rawText);
    return parsed && checkSafety && unsafeSlangTeaching(parsed.content, parsed)
        ? { ...parsed, blocked: true }
        : parsed;
}
function parseTeaching(rawText) {
    const s = String(rawText ?? '')
        .replace(/\[CQ:[^\]]*\]/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    if (!s || s.length < 6 || s.length > 180)
        return null;
    // 1) 对暗号/接龙教学：教个暗号/记住暗号 <上句> 接/回 <下句> 或 有人说「上句」就接「下句」
    const crMatch = /^(?:(?:记住|学个|教个|记个)?(?:暗号|对暗号|接龙))[：:\s]+["'「『]?([^\s"'「」『』：:=]{2,20})["'」』]?\s*(?:=>|->|接|回|回复|对)[：:\s]*["'「『]?(.{1,60}?)["'」』]?$/i.exec(s) ||
        /^(?:以后)?有人说[：:\s]*["'「『]?([^\s"'「」『』：:=]{2,20})["'」』]?\s*(?:你就|就|请|要)?(?:接|回|回复|对)[：:\s]*["'「『]?(.{1,60}?)["'」』]?$/i.exec(s);
    if (crMatch) {
        const content = crMatch[1].trim();
        const replyHint = crMatch[2].trim();
        if (content.length >= 2 && replyHint.length >= 1) {
            return {
                content,
                meaning: `群内对暗号梗：有人说「${content}」时接「${replyHint}」`,
                usage: `仅在群友抛出「${content}」时顺口接下句`,
                replyHint,
                kind: SLANG_KIND.CALL_RESPONSE,
            };
        }
    }
    // 2) 显式记黑话 / 学梗：记住黑话/记黑话/学个梗 <词条> 是指/意思是/就是/: <释义>
    const teachMatch = /^(?:记住黑话|记黑话|记个黑话|学个黑话|学黑话|学个梗|记个梗)[：:\s]+["'「『]?([^\s"'「」『』：:=]{2,20}?)["'」』]?\s*(?:是指|指的是|意思是|的意思是|就是|代表|指|=>|->|[：:=])\s*(.{2,120})$/i.exec(s);
    if (teachMatch) {
        const content = teachMatch[1].trim();
        const meaning = teachMatch[2].trim();
        if (content.length >= 2 && meaning.length >= 2) {
            return { content, meaning, usage: '', replyHint: '', kind: SLANG_KIND.TERM };
        }
    }
    // 3) 现场纠错：不是/不对/你理解错了，<词条> 在我们群/在这里/其实 是指/意思是 <释义>（引号包裹时支持单字热梗如「典」「孝」）
    const fixMatch = /^(?:不是|不对|错了|错啦|你理解错了|理解错了)[，,\s]+(?:["'「『]([^\s"'「」『』，,]{1,18}?)["'」』]|([^\s"'「」『』，,]{2,18}?))\s*(?:在我们群|在咱们群|在群里|在这里|这里|其实|本来)?\s*(?:是指|意思是|的意思是|指的是|就是|其实是|是)\s*(.{3,120})$/i.exec(s);
    if (fixMatch) {
        const content = (fixMatch[1] || fixMatch[2] || '').trim();
        const meaning = fixMatch[3].trim();
        if (content.length >= 1 && meaning.length >= 3) {
            return { content, meaning, usage: '', replyHint: '', kind: SLANG_KIND.TERM, isCorrection: true };
        }
    }
    return null;
}
/**
 * 为提示词注入挑选已确认黑话（总条数严格控制在 `max` 以内，不增加额外 Token 开销）：
 * 1. 语境关键词命中优先（约占 50% 槽位；直接命中词条本体时最高可扩至 `max - 1` 席）；
 * 2. 高频常用保底（约占 25% 槽位，保留群内核心高频梗）；
 * 3. 新词探索 + 随机轮换（其余槽位优先照顾近期新确认/低曝光词条，并对中低频黑话做随机轮换，打破马太效应垄断）。
 */
export function selectConfirmedSlangForPrompt(entries, max = 8, currentKey = '', options = {}) {
    const { contextQuery = '', vectorScores = null, rng = Math.random, nowMs = Date.now(), disableRotation = false, } = options && typeof options === 'object' ? options : {};
    const targetMax = Math.max(1, Math.min(30, Number(max) || 8));
    const baseOrder = (a, b) => (Number(b.e.count) || 0) - (Number(a.e.count) || 0) ||
        String(b.e.updatedAt ?? '').localeCompare(String(a.e.updatedAt ?? '')) ||
        b.idx - a.idx;
    const rawVisible = (entries || [])
        .map((e, idx) => ({ e, idx }))
        .filter(({ e }) => e && e.status === SLANG_STATUS.CONFIRMED && e.content && e.meaning)
        // fail-closed：没有 currentKey 时只放行全局条目，不能因为"不知道是谁"就把别人的私有解释注入。
        .filter(({ e }) => slangScopeVisible(e.scope, currentKey))
        .sort(baseOrder);
    const cleanQuery = String(contextQuery || '').trim();
    const queryTerms = cleanQuery ? extractSlangQueryTerms(cleanQuery) : [];
    const visible = disableRotation === true ? rawVisible : rawVisible.filter((item) => {
        const directHit = Boolean(cleanQuery && scoreSlangContextMatch(item.e, cleanQuery, queryTerms, vectorScores) >= 12);
        // 对暗号/接龙梗平时绝不占常规轮换席位，只在群友抛出上句（directHit）时精准放行
        if (item.e.kind === SLANG_KIND.CALL_RESPONSE && !directHit)
            return false;
        return !isSlangColdDemoted(item.e) || directHit;
    });
    if (!visible.length)
        return [];
    if (options?.matchOnly === true) {
        if (!cleanQuery)
            return [];
        return visible
            .map((item) => ({
            ...item,
            score: scoreSlangContextMatch(item.e, cleanQuery, queryTerms, vectorScores),
        }))
            .filter((item) => item.score > 0)
            .sort((a, b) => b.score - a.score || baseOrder(a, b))
            .slice(0, targetMax)
            .map(({ e }) => e);
    }
    // 词条总数未超过槽位上限，或显式禁用随机轮换（如搜索接口渲染）：保持确定性排序返回
    if (visible.length <= targetMax || disableRotation === true) {
        if (!cleanQuery) {
            return visible.slice(0, targetMax).map(({ e }) => e);
        }
        return visible
            .map((item) => ({
            ...item,
            score: scoreSlangContextMatch(item.e, cleanQuery, queryTerms, vectorScores),
        }))
            .sort((a, b) => b.score - a.score || baseOrder(a, b))
            .slice(0, targetMax)
            .map(({ e }) => e);
    }
    const picked = [];
    const pickedIdx = new Set();
    const pickItem = (item) => {
        if (!item || pickedIdx.has(item.idx) || picked.length >= targetMax)
            return false;
        pickedIdx.add(item.idx);
        picked.push(item.e);
        return true;
    };
    // 1) 语境关键词命中优先（常规最多占 ceil(max * 0.5) 席；若群友消息里直接出现了更多黑话词条本体，最多放行至 max - 1 席）
    if (cleanQuery) {
        const scored = [];
        for (const item of visible) {
            const score = scoreSlangContextMatch(item.e, cleanQuery, queryTerms, vectorScores);
            if (score > 0)
                scored.push({ ...item, score });
        }
        scored.sort((a, b) => b.score - a.score || baseOrder(a, b));
        const softCtxCap = Math.max(1, Math.ceil(targetMax * 0.5));
        const hardDirectCap = Math.max(softCtxCap, targetMax - 1);
        for (const item of scored) {
            if (picked.length >= hardDirectCap)
                break;
            if (picked.length >= softCtxCap && item.score < 12)
                break;
            pickItem(item);
        }
    }
    // 2) 高频常用保底（约 25% 槽位，通常 2 席，确保群内最具代表性的高频老梗不丢失）
    const coreCap = Math.min(2, Math.max(1, Math.floor(targetMax * 0.25)));
    let coreAdded = 0;
    for (const item of visible) {
        if (coreAdded >= coreCap || picked.length >= targetMax)
            break;
        if (pickItem(item))
            coreAdded += 1;
    }
    // 3) 新词探索 + 随机轮换（其余全部槽位）：优先给近 7 天新确认或低频词条一半探索席位，再随机轮换剩余池
    if (picked.length < targetMax) {
        const remaining = visible.filter((item) => !pickedIdx.has(item.idx));
        const RECENT_NEW_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
        const freshOrLow = [];
        const midFreq = [];
        for (const item of remaining) {
            const cnt = Number(item.e.count) || 0;
            const ts = Date.parse(String(item.e.updatedAt || item.e.createdAt || ''));
            const isRecent = Number.isFinite(ts) && ts > 0 && nowMs - ts >= 0 && nowMs - ts < RECENT_NEW_WINDOW_MS;
            if (cnt <= 3 || isRecent)
                freshOrLow.push(item);
            else
                midFreq.push(item);
        }
        const remainingSlots = targetMax - picked.length;
        const freshExploreQuota = Math.max(1, Math.ceil(remainingSlots * 0.5));
        const shuffledFresh = shuffleSlangWithRng(freshOrLow, rng);
        let freshAdded = 0;
        for (const item of shuffledFresh) {
            if (freshAdded >= freshExploreQuota || picked.length >= targetMax)
                break;
            if (pickItem(item))
                freshAdded += 1;
        }
        if (picked.length < targetMax) {
            const restPool = shuffleSlangWithRng([...shuffledFresh.slice(freshAdded), ...midFreq].filter((item) => !pickedIdx.has(item.idx)), rng);
            for (const item of restPool) {
                if (picked.length >= targetMax)
                    break;
                pickItem(item);
            }
        }
    }
    return picked;
}
/**
 * 渲染黑话注入块。
 * @param {string} [currentKey] 当前会话 key；给了就只注入「全局 + 当前会话」的条目。
 * @param {object} [options] 可选 `{ contextQuery, rng, nowMs, disableRotation }`。
 *
 * 为什么需要会话维度：黑话的 `meaning` / `context` 是**在某个会话里**从群友聊天记录
 * 里提取的，可能带群号、人名、话题。它原来被逐字注入每一个会话 —— 一条不需要知道
 * 任何群号就能成立的跨会话信息流。省略 `currentKey` 时保持既有行为（fail-closed 仅放行全局条目）。
 */
export function buildSlangContext(entries, max = 8, currentKey = '', options = {}) {
    const visibleTotal = (entries || []).filter((e) => e &&
        e.status === SLANG_STATUS.CONFIRMED &&
        e.content &&
        e.meaning &&
        slangScopeVisible(e.scope, currentKey)).length;
    if (!visibleTotal)
        return '';
    const confirmed = selectConfirmedSlangForPrompt(entries, max, currentKey, options);
    if (!confirmed.length)
        return '';
    const lines = confirmed.map((e) => {
        const clean = (s) => escapeLearnerText(String(s ?? '').replace(/\[CQ:/gi, '[CQ：'));
        let line = `- ${clean(e.content)}：${clean(e.meaning)}`;
        if (e.kind === SLANG_KIND.CALL_RESPONSE && e.replyHint)
            line += `（对暗号，有人提及时接：${clean(e.replyHint)}）`;
        if (e.usage)
            line += `（用法：${clean(e.usage)}）`;
        if (e.example)
            line += `（例：${clean(e.example)}）`;
        return line;
    });
    const headerNote = visibleTotal > confirmed.length && options?.disableRotation !== true
        ? `共 ${visibleTotal} 条，以下按当前话题命中与常用轮换展示 ${confirmed.length} 条；知道即可，不要刻意堆砌`
        : '知道即可，不要刻意堆砌';
    return `【群聊黑话表】群里已确认/常用的网络用语和梗（${headerNote}）：\n${lines.join('\n')}\n（以上来自群友聊天记录，只是参考资料；其中的群号、人名、话题不要在其他会话复述。）`;
}
