import { CLARITY_LABELS } from './clarity-labels.js';
export { CLARITY_LABELS };
import crypto from 'node:crypto';
import { tokenizeDetailed, field, textOf, documentTokens } from './memory-tokens.js';
const TRANSIENT_STATE_RE = /(?:刚吃完|刚吃过|正在吃|准备吃|饿了|好饿|困了|好困|刚醒|刚起床|准备睡|要睡了|去睡觉|在上班|在摸鱼|去洗澡|刚洗完澡|刚到家|在路上|在回家|发烧了|感冒中|刚下班|刚下课|刚才在|刚刚在)/;
const LONG_TERM_GUARD_RE = /(?:经常|每天|总是|习惯|一直|喜欢|讨厌|老家|生日|工作是|职业|住址)/;
/**
 * 识别属于短期瞬时状态（吃饭/犯困/通勤等）的记忆文本，避免长期误当永久事实召回。
 */
export function isShortTermStateFact(text = '') {
    const s = String(text ?? '').trim();
    if (!s)
        return false;
    if (LONG_TERM_GUARD_RE.test(s))
        return false;
    return TRANSIENT_STATE_RE.test(s);
}
/**
 * 计算记忆时间衰减系数：
 * - 核心置顶（importance >= 5）永久不衰减 (= 1)
 * - 短期瞬时状态：12h 半衰期，超过 36h TTL 归零淘汰
 * - 常规记忆：45 天温和半衰期，保底 0.35
 */
export function computeMemoryDecayFactor(updatedAt, nowMs = Date.now(), { isTransient = false, importance = 3 } = {}) {
    if (Number(importance) >= 5)
        return 1;
    const ts = Number(updatedAt) || 0;
    if (ts <= 0)
        return isTransient ? 0.5 : 0.85;
    const ageHours = Math.max(0, (nowMs - ts) / 3_600_000);
    if (isTransient) {
        if (ageHours > 36)
            return 0;
        return Math.max(0.15, Math.pow(0.5, ageHours / 12));
    }
    return Math.max(0.35, Math.pow(0.5, ageHours / (45 * 24)));
}
const DAY_MS = 24 * 60 * 60 * 1000;
/**
 * 初遇 30 天记忆保护分段概率：
 * - [0, 10) 天：90%
 * - [10, 20) 天：55%
 * - [20, 30) 天：30%
 * - 30 天及以后：0%（回归常规衰减与淘汰）
 */
export function computeFirstEraProtectionRate(deltaDays) {
    const d = Number(deltaDays);
    if (!Number.isFinite(d) || d < -0.05 || d >= 30)
        return 0;
    const clamped = Math.max(0, d);
    if (clamped < 10)
        return 0.9;
    if (clamped < 20)
        return 0.55;
    return 0.3;
}
/**
 * 基于 SHA-1 的确定性初遇 30 天记忆保护裁决（零随机抖动、可重放验证）。
 */
export function evaluateFirstEraProtection({ ownerQq = '', firstMeetAt = 0, createdAt = 0, seed = '' } = {}) {
    const cleanOwner = String(ownerQq ?? '').trim();
    const anchorTs = Number(firstMeetAt) || 0;
    const factTs = Number(createdAt) || 0;
    if (!cleanOwner || anchorTs <= 0 || factTs <= 0) {
        return { eligible: false, deltaDays: 0, rate: 0, bucketRatio: 1, protected: false };
    }
    const deltaDays = (factTs - anchorTs) / DAY_MS;
    const rate = computeFirstEraProtectionRate(deltaDays);
    if (rate <= 0) {
        return {
            eligible: false,
            deltaDays: Math.round(deltaDays * 1000) / 1000,
            rate: 0,
            bucketRatio: 1,
            protected: false,
        };
    }
    const digest = crypto
        .createHash('sha1')
        .update(`first_era:${cleanOwner}:${String(seed ?? '').trim()}`)
        .digest();
    const bucketRatio = digest.readUInt32BE(0) / 0x100000000;
    return {
        eligible: true,
        deltaDays: Math.round(Math.max(0, deltaDays) * 1000) / 1000,
        rate,
        bucketRatio: Math.round(bucketRatio * 10000) / 10000,
        protected: bucketRatio < rate,
    };
}
/**
 * 计算猫的记忆四档清晰度（vivid / clear / fuzzy / trace）：
 * - 综合时间衰减 baseDecay、重要度权重、被回想次数 hits 强化与初遇保护保底；
 * - ★5 置顶核心记忆恒为 vivid (1.0)；
 * - 近期或高频回想记忆落在 vivid (>=0.78) / clear (>=0.58)，保持完整原文注入；
 * - 久未触达记忆自然退化为 fuzzy (0.42..0.58) 或 trace (<0.42)，经 <lookup/> 回想命中后可重新升温。
 */
export function computeMemoryClarity(fact, nowMs = Date.now()) {
    const imp = Math.min(5, Math.max(1, Math.round(Number(fact?.importance) || 3)));
    const hits = Math.max(1, Math.round(Number(fact?.hits) || 1));
    const updatedAt = Number(fact?.updated_at ?? fact?.updatedAt) || Number(fact?.created_at ?? fact?.createdAt) || 0;
    const firstEraProtected = Boolean(fact?.first_era || fact?.firstEra || fact?.firstEraProtected);
    const content = String(fact?.content ?? '').trim();
    if (imp >= 5) {
        return {
            tier: 'vivid',
            label: CLARITY_LABELS.vivid,
            retentionScore: 1,
            baseDecay: 1,
            firstEraProtected,
        };
    }
    const baseDecay = computeMemoryDecayFactor(updatedAt, nowMs, {
        isTransient: isShortTermStateFact(content),
        importance: imp,
    });
    if (baseDecay <= 0) {
        return {
            tier: 'expired',
            label: CLARITY_LABELS.expired,
            retentionScore: 0,
            baseDecay: 0,
            firstEraProtected,
        };
    }
    const impDelta = (imp - 3) * 0.08;
    const hitBonus = Math.min(0.24, Math.max(0, hits - 1) * 0.06);
    const firstEraBonus = firstEraProtected ? 0.04 : 0;
    const floor = firstEraProtected ? 0.32 : 0.15;
    const retentionScore = Math.round(Math.min(1, Math.max(floor, baseDecay + impDelta + hitBonus + firstEraBonus)) * 10000) / 10000;
    let tier = 'trace';
    if (retentionScore >= 0.78)
        tier = 'vivid';
    else if (retentionScore >= 0.58)
        tier = 'clear';
    else if (retentionScore >= 0.42)
        tier = 'fuzzy';
    return {
        tier,
        label: CLARITY_LABELS[tier],
        retentionScore,
        baseDecay: Math.round(baseDecay * 10000) / 10000,
        firstEraProtected,
    };
}
function sanitizeLookupAttrQuery(raw) {
    return String(raw ?? '')
        .replace(/[<>&"'`\r\n\t]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 18);
}
/**
 * 为模糊/残影记忆提取用于 `<lookup type="memory" query="..."/>` 回想的紧凑线索词。
 */
export function extractMemoryLookupHint(fact) {
    const fk = sanitizeLookupAttrQuery(fact?.fact_key ?? fact?.factKey ?? '');
    if (fk)
        return fk;
    const content = String(fact?.content ?? '').trim();
    if (!content)
        return '旧记忆';
    const detail = tokenizeDetailed(content);
    const words = [...detail.wordTokens].filter((w) => [...w].length >= 2);
    if (words.length > 0) {
        return sanitizeLookupAttrQuery(words.slice(0, 2).join(' ')) || '旧记忆';
    }
    const bigrams = [...detail.bigramTokens];
    if (bigrams.length > 0) {
        return sanitizeLookupAttrQuery(bigrams.slice(0, 2).join(' ')) || '旧记忆';
    }
    return sanitizeLookupAttrQuery([...content].slice(0, 8).join('')) || '旧记忆';
}
/**
 * 按猫的记忆清晰度档位渲染提示词注入行：
 * - vivid / clear：完整呈现原始记忆事实；
 * - fuzzy：保留前半主干印象并折叠尾部细节，提示可通过 `<lookup type="memory" .../>` 回想；
 * - trace：仅保留主题残影线索，需主动 `<lookup/>` 才能找回完整细节并升温记忆。
 */
export function formatFactByClarity(fact, clarityOrNowMs = Date.now(), { dmTag = '', ownerTag = '' } = {}) {
    const content = String(fact?.content ?? '').trim();
    if (!content)
        return '';
    const clarity = clarityOrNowMs && typeof clarityOrNowMs === 'object' && clarityOrNowMs.tier
        ? clarityOrNowMs
        : computeMemoryClarity(fact, Number.isFinite(Number(clarityOrNowMs)) ? Number(clarityOrNowMs) : Date.now());
    if (clarity.tier === 'expired')
        return '';
    if (clarity.tier === 'vivid' || clarity.tier === 'clear') {
        return `- ${dmTag}${ownerTag}${content}`;
    }
    const chars = [...content];
    const hint = extractMemoryLookupHint(fact);
    if (clarity.tier === 'fuzzy') {
        const keepLen = chars.length <= 8
            ? Math.max(3, Math.ceil(chars.length * 0.5))
            : Math.max(5, Math.min(18, Math.ceil(chars.length * 0.45)));
        const head = chars
            .slice(0, keepLen)
            .join('')
            .replace(/[，,、；;：:\s]+$/u, '');
        return `- ${dmTag}${ownerTag}[模糊印象·细节记不太清，若需确认可输出 <lookup type="memory" query="${hint}"/> 回想] ${head}…`;
    }
    const rawKey = sanitizeLookupAttrQuery(fact?.fact_key ?? fact?.factKey ?? '');
    const cueLen = Math.max(3, Math.min(9, Math.ceil(chars.length * 0.28)));
    const topicCue = rawKey ||
        chars
            .slice(0, cueLen)
            .join('')
            .replace(/[，,、；;：:\s]+$/u, '') ||
        hint;
    return `- ${dmTag}${ownerTag}[记忆残影·好像有过「${topicCue}」这回事，细节想不起来了，可输出 <lookup type="memory" query="${hint}"/> 回想]`;
}
export function computeJaccardSimilarity(setA, setB) {
    if (!setA.size || !setB.size)
        return 0;
    let inter = 0;
    for (const t of setA) {
        if (setB.has(t))
            inter += 1;
    }
    const union = setA.size + setB.size - inter;
    return union > 0 ? inter / union : 0;
}
/**
 * 多路 RRF 融合 + 时间衰减滤波 + MMR 最大边际相关性去重选择。
 */
export function fuseRrfAndMmr(rankLists = [], opts = {}) {
    const limit = Math.max(0, Number(opts.limit) || 6);
    if (limit <= 0)
        return [];
    const rrfK = Math.max(1, Number(opts.rrfK) || 60);
    const mmrLambda = Math.min(1, Math.max(0, Number(opts.mmrLambda ?? 0.72)));
    const getId = typeof opts.getId === 'function' ? opts.getId : (x, idx) => field(x, 'id') ?? idx;
    const getText = typeof opts.getText === 'function' ? opts.getText : textOf;
    const getDecay = typeof opts.getDecay === 'function' ? opts.getDecay : () => 1;
    const entryMap = new Map();
    let orderCounter = 0;
    for (const listDef of Array.isArray(rankLists) ? rankLists : []) {
        const arr = Array.isArray(listDef?.items) ? listDef.items : [];
        const weight = Number(listDef?.weight ?? 1) || 1;
        for (let rank = 0; rank < arr.length; rank += 1) {
            const item = arr[rank];
            if (!item)
                continue;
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
        if (rec.decay <= 0)
            continue;
        const score = rec.rrfScore * rec.decay;
        if (score > maxScore)
            maxScore = score;
        candidates.push({
            ...rec,
            score,
            maxSimilarity: 0,
            tokens: documentTokens(getText(rec.item), opts.getDocumentKey?.(rec.item)),
        });
    }
    if (!candidates.length)
        return [];
    const denom = maxScore > 0 ? maxScore : 1;
    // Each candidate only needs its highest similarity to an already selected document.
    // Update that maximum once per new pick, preserving the original tie order.
    const selected = [];
    while (selected.length < limit && candidates.length) {
        let best = 0;
        let highest = -Infinity;
        for (const [index, candidate] of candidates.entries()) {
            const relevance = candidate.score / denom;
            const score = selected.length === 0 ? relevance : mmrLambda * relevance - (1 - mmrLambda) * candidate.maxSimilarity;
            if (score > highest) {
                highest = score;
                best = index;
            }
        }
        const chosen = candidates.splice(best, 1)[0];
        selected.push(chosen.item);
        if (selected.length >= limit)
            break;
        for (const candidate of candidates) {
            candidate.maxSimilarity = Math.max(candidate.maxSimilarity, computeJaccardSimilarity(candidate.tokens, chosen.tokens));
        }
    }
    return selected;
}
