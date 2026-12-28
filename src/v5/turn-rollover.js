import { fallbackChannel } from '../runtime-error-telemetry.js';
import { COMPOSE_MUSIC_INTENT_RE } from './wake-intents.js';
export function buildLocalPreWashSummary(st, { maxChars = 260, sanitize = (s) => String(s ?? '') } = {}) {
    if (!st || !Array.isArray(st.recentMessages) || st.recentMessages.length === 0)
        return '';
    const unread = new Set((Array.isArray(st.unread) ? st.unread : []).map((m) => m?.seq).filter(Number.isSafeInteger));
    const recent = st.recentMessages
        .slice(-(24 + unread.size))
        .filter((m) => m && !unread.has(m.seq))
        .slice(-24);
    const speakers = [];
    const seenSpeakers = new Set();
    const topicSnippets = [];
    let lastBotLine = '';
    for (let i = recent.length - 1; i >= 0; i -= 1) {
        const m = recent[i];
        if (!m)
            continue;
        const txt = sanitize(String(m.plain || m.text || '')
            .replace(/\s+/g, ' ')
            .trim());
        if (!txt)
            continue;
        if (m.isSelf) {
            if (!lastBotLine)
                lastBotLine = txt.slice(0, 48);
            continue;
        }
        const who = sanitize(String(m.sender || m.userId || '群友').trim()).slice(0, 16);
        if (who && !seenSpeakers.has(who) && speakers.length < 4) {
            seenSpeakers.add(who);
            speakers.push(who);
        }
        if (topicSnippets.length < 3 && txt.length >= 4 && !/^\[(?:动画表情|表情|图片)\]$/.test(txt)) {
            topicSnippets.unshift(`${who}说“${txt.slice(0, 38)}”`);
        }
    }
    if (topicSnippets.length === 0 && !lastBotLine)
        return '';
    const chunks = [];
    if (speakers.length > 0)
        chunks.push(`活跃成员：${speakers.join('、')}`);
    if (topicSnippets.length > 0)
        chunks.push(`刚聊到：${topicSnippets.join('；')}`);
    if (lastBotLine)
        chunks.push(`你刚回：“${lastBotLine}”`);
    const out = chunks.join('｜');
    return out.length > maxChars ? `${out.slice(0, maxChars - 1)}…` : out;
}
/**
 * 第 16 轮后台预洗白摘要 + 第 20 轮零延迟弹性换会话 + K-LRU 群会话池控制器
 */
export function createElasticRolloverManager({ defaultPreWashLeadTurns = 4, maxActiveGroupPool = 5, summarizeFn = null, onEvictGroup = null, log = () => { }, } = {}) {
    const preWashedByKey = new Map();
    const inFlightByKey = new Map();
    const groupLru = new Map();
    const capK = Math.max(1, Math.min(32, Math.round(Number(maxActiveGroupPool) || 5)));
    const leadTurns = Math.max(1, Math.min(10, Math.round(Number(defaultPreWashLeadTurns) || 4)));
    const touchGroupActivity = createGroupTracker(groupLru, capK, onEvictGroup);
    function maybeSchedulePreWash({ key, st, convTurns = 0, maxTurnsPerConv = 20, rotationCount = 0, promptTokens = 0, maxContextTokens = 65000, sanitize = (s) => String(s ?? ''), } = {}) {
        const cleanKey = String(key || '').trim();
        if (!cleanKey || !st)
            return false;
        const maxT = Math.max(4, Number(maxTurnsPerConv) || 20);
        const triggerTurn = Math.max(2, maxT - leadTurns);
        const tokenNearLimit = maxContextTokens > 0 && promptTokens >= maxContextTokens * 0.78;
        if (convTurns < triggerTurn && !tokenNearLimit)
            return false;
        const existing = preWashedByKey.get(cleanKey);
        if (existing &&
            existing.rotationEpoch === rotationCount &&
            existing.owner.deref() === st &&
            existing.summary) {
            return false;
        }
        if (inFlightByKey.has(cleanKey))
            return false;
        const job = Promise.resolve()
            .then(async () => {
            if (inFlightByKey.get(cleanKey) !== job)
                return '';
            let summary = '';
            let source = 'local_digest';
            if (typeof summarizeFn === 'function') {
                try {
                    const llmSum = await summarizeFn(cleanKey, st);
                    if (typeof llmSum === 'string' && llmSum.trim()) {
                        summary = llmSum.trim().slice(0, 320);
                        source = 'llm_prewash';
                    }
                }
                catch (cause) {
                    fallbackChannel.publish('v2-hybrid-speedup:fallback:maybeSchedulePreWash.summarizeFn', cause);
                }
            }
            // 换窗已消费本轮时，不让迟到的摘要写入下一轮。
            if (inFlightByKey.get(cleanKey) !== job)
                return '';
            if (!summary) {
                summary = buildLocalPreWashSummary(st, { maxChars: 260, sanitize });
            }
            if (summary) {
                preWashedByKey.set(cleanKey, {
                    rotationEpoch: rotationCount,
                    owner: new WeakRef(st),
                    summary,
                    generatedAt: Date.now(),
                    source,
                });
                log(`[elastic-rollover] ✨ 会话 ${cleanKey} 已在后台静默生成预洗白接力摘要 (${source}, ${summary.length} 字，第 ${convTurns}/${maxT} 轮)`);
            }
            return summary;
        })
            .finally(() => {
            if (inFlightByKey.get(cleanKey) === job)
                inFlightByKey.delete(cleanKey);
        });
        inFlightByKey.set(cleanKey, job);
        return true;
    }
    function consumePreWashedSummary(key, st = null, { sanitize = (s) => String(s ?? ''), rotationEpoch, } = {}) {
        const cleanKey = String(key || '').trim();
        const hit = preWashedByKey.get(cleanKey);
        preWashedByKey.delete(cleanKey);
        inFlightByKey.delete(cleanKey);
        if (hit?.summary &&
            (!st || hit.owner.deref() === st) &&
            (rotationEpoch === undefined || hit.rotationEpoch === rotationEpoch)) {
            return { summary: hit.summary, source: hit.source, preWarmed: true };
        }
        const fallback = st ? buildLocalPreWashSummary(st, { maxChars: 260, sanitize }) : '';
        return { summary: fallback, source: fallback ? 'instant_local_fallback' : 'empty', preWarmed: false };
    }
    function peekPreWashedSummary(key) {
        return preWashedByKey.get(String(key || '').trim()) || null;
    }
    function clearPreWashedSummary(key) {
        const cleanKey = String(key || '').trim();
        if (!cleanKey)
            return false;
        return preWashedByKey.delete(cleanKey);
    }
    function getPoolStats() {
        return {
            maxActiveGroupPool: capK,
            activeGroups: [...groupLru.keys()],
            preWashedCachedCount: preWashedByKey.size,
            preWashInFlightCount: inFlightByKey.size,
        };
    }
    async function waitForInFlight(key = '') {
        if (key) {
            const p = inFlightByKey.get(String(key).trim());
            if (p)
                await p;
            return;
        }
        await Promise.allSettled([...inFlightByKey.values()]);
    }
    return {
        touchGroupActivity,
        maybeSchedulePreWash,
        consumePreWashedSummary,
        peekPreWashedSummary,
        clearPreWashedSummary,
        getPoolStats,
        waitForInFlight,
    };
}
export { createAsyncAtomicJsonWriter } from './atomic-json-writer.js';
const HAKIMI_SCORE_TAG_RE = /\[HAKIMI_SCORE\]([\s\S]*?)\[\/HAKIMI_SCORE\]|```hakimi-score\s*([\s\S]*?)```/gi;
/**
 * 在消息按单条字数上限裁剪与送显前提取并剥离 [HAKIMI_SCORE]...[/HAKIMI_SCORE] 乐谱块（Issue #66）：
 * - 避免极速回复路径 truncateText 截断长乐谱闭标签导致解析失败；
 * - 避免群聊直接刷出整段原始 JSON 乐谱。
 */
export function extractAndStripHakimiScoreBlocks(rawText = '') {
    const source = String(rawText ?? '');
    if (!source || (!/\[HAKIMI_SCORE\]/i.test(source) && !/```hakimi-score/i.test(source))) {
        return { cleanText: source, scoreBlocks: [] };
    }
    const scoreBlocks = [];
    const stripped = source.replace(HAKIMI_SCORE_TAG_RE, (_, tagBody, fenceBody) => {
        const body = String(tagBody ?? fenceBody ?? '').trim();
        if (body)
            scoreBlocks.push(body);
        return '';
    });
    const cleanText = stripped.replace(/\n{3,}/g, '\n\n').trim();
    return { cleanText, scoreBlocks };
}
/**
 * 绑定当前唤醒回合的编曲触发人鉴权上下文（Issue #66）：
 * - 私聊主人会话恒为 isOwner=true；
 * - 群聊按本轮未读快照（优先带编曲意图的消息，否则取本轮未读发起人）锁定 isOwner，
 *   绝不因回合生成期间或之后的路人插话丢失主人权限，也不因非主人请求后主人随口插话而误授权限。
 */
export function resolveTurnComposerOwnerContext({ st, cfg, key = '', isOwnerSession = false, } = {}) {
    if (isOwnerSession) {
        return {
            isOwner: true,
            triggerUserId: String(cfg?.ownerQQ || ''),
            source: 'owner_session',
            at: Date.now(),
        };
    }
    const ownerQq = String(cfg?.ownerQQ ?? '').trim();
    const ownerWx = String(cfg?.wechatDual?.ownerId ?? cfg?.wechat?.ownerId ?? '').trim();
    const isWx = String(key || '').startsWith('wechat:');
    const checkMsgOwner = (m) => {
        if (!m || m.isSelf)
            return false;
        if (m.isOwner === true)
            return true;
        const uid = String(m.userId ?? m.senderId ?? '').trim();
        if (!uid)
            return false;
        return isWx ? Boolean(ownerWx && uid === ownerWx) : Boolean(ownerQq && uid === ownerQq);
    };
    const unread = (Array.isArray(st?.unread) ? st.unread : []).filter((m) => m && !m.isSelf);
    const pool = unread.length > 0
        ? unread
        : (Array.isArray(st?.recentMessages) ? st.recentMessages : []).filter((m) => m && !m.isSelf).slice(-4);
    if (pool.length === 0) {
        return { isOwner: false, triggerUserId: '', source: 'empty_pool', at: Date.now() };
    }
    const composeMsgs = pool.filter((m) => COMPOSE_MUSIC_INTENT_RE.test(String(m.plain || m.text || '')));
    if (composeMsgs.length > 0) {
        const ownerHit = composeMsgs.find((m) => checkMsgOwner(m));
        if (ownerHit) {
            return {
                isOwner: true,
                triggerUserId: String(ownerHit.userId ?? ownerHit.senderId ?? ownerQq),
                source: 'compose_intent_owner',
                at: Date.now(),
            };
        }
        const firstNonOwner = composeMsgs[0];
        return {
            isOwner: false,
            triggerUserId: String(firstNonOwner?.userId ?? firstNonOwner?.senderId ?? ''),
            source: 'compose_intent_non_owner',
            at: Date.now(),
        };
    }
    const initiator = pool[0];
    const initiatorIsOwner = checkMsgOwner(initiator);
    return {
        isOwner: initiatorIsOwner,
        triggerUserId: String(initiator?.userId ?? initiator?.senderId ?? ''),
        source: initiatorIsOwner ? 'turn_initiator_owner' : 'turn_initiator_non_owner',
        at: Date.now(),
    };
}
function createGroupTracker(groupLru, capK, onEvictGroup) {
    return function touchGroupActivity(key, { isGroup = false, isBusy = null, } = {}) {
        const cleanKey = String(key || '').trim();
        if (!cleanKey || !isGroup)
            return [];
        groupLru.delete(cleanKey);
        groupLru.set(cleanKey, Date.now());
        const evicted = [];
        if (groupLru.size <= capK)
            return evicted;
        for (const [candKey] of groupLru.entries()) {
            if (groupLru.size <= capK)
                break;
            if (candKey === cleanKey)
                continue;
            if (typeof isBusy === 'function' && isBusy(candKey))
                continue;
            groupLru.delete(candKey);
            evicted.push(candKey);
            if (typeof onEvictGroup === 'function') {
                try {
                    onEvictGroup(candKey);
                }
                catch (cause) {
                    fallbackChannel.publish('v2-hybrid-speedup:fallback:touchGroupActivity.onEvictGroup', cause);
                }
            }
        }
        return evicted;
    };
}
