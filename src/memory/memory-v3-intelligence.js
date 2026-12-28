// @ts-check
/**
 * P5-2 长期记忆 3.0 智能增强模块 (src/memory/memory-v3-intelligence.js)
 *
 * 补齐“像长期相处的朋友一样记住你”的四项关键能力：
 * 1. 记忆置信度分级（confirmed / inferred / joke）：防止玩笑整活覆盖本人确认事实；
 * 2. 时间线分期（past / present / future_plan）：区分过往经历、当前状态与未来计划；
 * 3. 主动回忆提示（buildProactiveMemoryRecallHint）：在合适时机与语境下自然提起过往计划（严格隐私隔离）；
 * 4. 记忆冲突主动确认（buildConflictConfirmationHint）：新旧矛盾且置信度接近时引导自然向本人核实。
 */
const JOKE_OR_IRONY_RE = /开玩笑|逗你玩|骗你的|假的啦|别当真|吹牛|反串|狗头|\[\/?doge\]|瞎编|胡说八道|整活|玩梗/i;
const UNCERTAIN_INFER_RE = /大概|可能|好像|听说|据说|也许|说不定|估计|猜的|不确定|听别人说/i;
const FUTURE_PLAN_RE = /(?:准备|打算|计划|决定|要去|即将|下个月|下周|明年|今年底|报名了|正在备考|考研|考公|面试|旅行|搬家|换工作|学[习个]|减脂|健身计划)/;
const PAST_TIMELINE_RE = /(?:以前|曾经|去年|前年|小时候|那时候|早年|当初|之前做过|已经毕业|以前住)/;
export const MEMORY_CONFIDENCE_LEVELS = Object.freeze({
    CONFIRMED: 'confirmed',
    INFERRED: 'inferred',
    JOKE: 'joke',
});
export const MEMORY_TIMELINE_PHASES = Object.freeze({
    PAST: 'past',
    PRESENT: 'present',
    FUTURE_PLAN: 'future_plan',
});
/**
 * 评估一条记忆或原始语录的置信度等级与权重。
 * @returns {{ level: 'confirmed' | 'inferred' | 'joke', score: number, canOverrideConfirmed: boolean }}
 */
export function classifyMemoryConfidence(content = '', quote = '', { isDirectSelfReport = true } = {}) {
    const combined = `${String(content || '')} ${String(quote || '')}`.trim();
    if (!combined)
        return { level: 'inferred', score: 0.5, canOverrideConfirmed: false };
    if (JOKE_OR_IRONY_RE.test(combined)) {
        return { level: 'joke', score: 0.25, canOverrideConfirmed: false };
    }
    if (!isDirectSelfReport || UNCERTAIN_INFER_RE.test(combined)) {
        return { level: 'inferred', score: 0.65, canOverrideConfirmed: false };
    }
    return { level: 'confirmed', score: 1.0, canOverrideConfirmed: true };
}
/**
 * 判定记忆所属的时间线阶段（过去 / 现在 / 未来计划）。
 * @returns {{ phase: 'past' | 'present' | 'future_plan', followUpAfterDays: number }}
 */
export function classifyTimelinePhase(content = '', quote = '') {
    const combined = `${String(content || '')} ${String(quote || '')}`.trim();
    if (FUTURE_PLAN_RE.test(combined)) {
        return { phase: 'future_plan', followUpAfterDays: 14 };
    }
    if (PAST_TIMELINE_RE.test(combined)) {
        return { phase: 'past', followUpAfterDays: 0 };
    }
    return { phase: 'present', followUpAfterDays: 0 };
}
function extractBigrams(text) {
    const s = String(text || '').toLowerCase();
    const out = new Set();
    for (const m of s.match(/[\u4e00-\u9fff]{2,}/g) || []) {
        for (let i = 0; i < m.length - 1; i += 1)
            out.add(m.slice(i, i + 2));
    }
    for (const w of s.match(/[a-z0-9_]{2,}/g) || [])
        out.add(w);
    return out;
}
/**
 * 生成自然主动回忆提示（严格遵守私聊秘密绝不泄露到群聊的隐私边界）：
 * 仅挑选 `future_plan` 或高重要度 `confirmed` 记忆，且距上次提及超过 `minCooldownDays`。
 */
export function buildProactiveMemoryRecallHint({ facts = [], currentScope = '', isPrivateSession = false, queryText = '', nowMs = Date.now(), minCooldownDays = 7, } = {}) {
    const list = Array.isArray(facts) ? facts : [];
    if (!list.length)
        return null;
    const queryBigrams = extractBigrams(queryText);
    const minAgeMs = Math.max(1, Number(minCooldownDays) || 7) * 86_400_000;
    const cleanScope = String(currentScope || '').trim();
    let best = null;
    let bestScore = 0;
    for (const fact of list) {
        if (!fact || typeof fact !== 'object' || !fact.content)
            continue;
        // 隐私铁律：群聊严禁召回 private / owner_only 记忆
        const vis = String(fact.visibility || 'public').toLowerCase();
        const factScope = String(fact.scope || '').trim();
        const isPrivateFact = vis === 'private' || vis === 'owner' || /(?:^|:)private:/i.test(factScope);
        if (!isPrivateSession && isPrivateFact)
            continue;
        if (!isPrivateSession && factScope && cleanScope && factScope !== cleanScope && vis !== 'global')
            continue;
        const conf = fact.confidenceLevel
            ? { level: fact.confidenceLevel }
            : classifyMemoryConfidence(fact.content, fact.quote || '');
        if (conf.level === 'joke')
            continue;
        const lastTouch = Number(fact.lastRecalledAt || fact.updatedAt || fact.createdAt || 0);
        if (lastTouch > 0 && nowMs - lastTouch < minAgeMs)
            continue;
        const tl = fact.timelinePhase
            ? { phase: fact.timelinePhase }
            : classifyTimelinePhase(fact.content, fact.quote || '');
        const imp = Math.max(1, Number(fact.importance) || 3);
        if (tl.phase !== 'future_plan' && imp < 4)
            continue;
        const factBigrams = extractBigrams(`${fact.content} ${fact.hooks || ''}`);
        let overlap = 0;
        for (const bg of queryBigrams) {
            if (factBigrams.has(bg))
                overlap += 1;
        }
        if (queryBigrams.size > 0 && overlap === 0 && tl.phase !== 'future_plan')
            continue;
        const score = (tl.phase === 'future_plan' ? 3 : 1) + overlap * 2 + imp * 0.5;
        if (score > bestScore) {
            bestScore = score;
            best = { fact, phase: tl.phase, overlap };
        }
    }
    if (!best)
        return null;
    const snippet = String(best.fact.content).replace(/\s+/g, ' ').trim().slice(0, 80);
    const label = best.phase === 'future_plan' ? '之前的计划/约定' : '过往重要经历';
    return {
        factId: best.fact.id ?? null,
        phase: best.phase,
        hint: `[主动回忆提示] 对方${label}提到过「${snippet}」，若当下话题自然合适，可以顺口温和地关心一句近况（不必生硬提起）。`,
    };
}
/**
 * 新旧记忆冲突且置信度接近时，生成温和的确认提示，避免静默误覆盖。
 */
export function buildConflictConfirmationHint(conflict = null) {
    if (!conflict || typeof conflict !== 'object')
        return '';
    const oldTxt = String(conflict.oldContent || '')
        .trim()
        .slice(0, 60);
    const newTxt = String(conflict.newContent || '')
        .trim()
        .slice(0, 60);
    if (!oldTxt || !newTxt || oldTxt === newTxt)
        return '';
    const newConf = classifyMemoryConfidence(newTxt, conflict.newQuote || '');
    if (newConf.level === 'joke') {
        return ''; // 明显玩笑不触发冲突确认，也不覆盖旧事实
    }
    return `[记忆核实提示] 之前记得是「${oldTxt}」，但刚才又提到「${newTxt}」；如果语境合适，可自然确认一下现在以哪个为准。`;
}
