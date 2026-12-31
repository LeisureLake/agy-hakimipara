import { fallbackChannel } from './runtime-error-telemetry.js';
import { analyzeAddresseeTarget, detectTopicClosure } from './group-intelligence.js';
import { safeModelLabel } from './sensitive.js';
import { applyStagnationPenalty } from './v5/chat-pacing-guards.js';
/**
 * 沉默轮旁路判官 (src/silence-judge.js)
 *
 * 作用：
 *   当群聊里一条**非直接点名**消息命中随机概率或泛关键词时，不直接拉起主对话（动辄消耗 1.5w~3w tokens 上下文），
 *   先在网关层以极低延迟零成本判断「这条消息有没有搭话价值」：
 *   - off   ：关闭旁路判官（保持原唤醒流程）；
 *   - shadow：影子模式（仅统计命中率与可省流量，不实际拦截，安全观察期推荐）；
 *   - active：正式省流拦截模式（score < threshold 时直接 0 Token 静默跳过）。
 *
 * 铁律：凡私聊、`@`、引用猫猫、叫名字、拍一拍等直接点名唤醒，100% 旁路直放，永不误拦。
 */
export const DEFAULT_SILENCE_JUDGE_CONFIG = Object.freeze({
    mode: 'shadow', // 'off' | 'shadow' | 'active'
    threshold: 0.45,
    judgeDriver: 'hybrid', // 'hybrid' (0-Token 规则初筛 + 灰区小模型精判) | 'llm-all' (全量软触发直交小模型) | 'rule-only' (纯 0-Token 规则)
    llmStrictness: 'relaxed',
    llmCustomHint: '',
});
const STRICTNESS_SET = new Set(['relaxed', 'balanced', 'strict', 'ultra']);
const MODE_SET = new Set(['off', 'shadow', 'active']);
const DRIVER_SET = new Set(['hybrid', 'llm-all', 'rule-only']);
function pickOption(value, allowed, fallback) {
    return typeof value === 'string' && allowed.has(value) ? value : fallback;
}
export function normalizeSilenceJudgeConfig(raw = {}) {
    const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const rawTh = Number(src.threshold);
    const threshold = Number.isFinite(rawTh)
        ? Math.min(0.95, Math.max(0.1, Number(rawTh.toFixed(2))))
        : DEFAULT_SILENCE_JUDGE_CONFIG.threshold;
    const llmCustomHint = typeof src.llmCustomHint === 'string'
        ? src.llmCustomHint.replace(/[\x00-\x1f\x7f]+/g, ' ').trim().slice(0, 200)
        : DEFAULT_SILENCE_JUDGE_CONFIG.llmCustomHint;
    const config = {
        mode: pickOption(src.mode, MODE_SET, DEFAULT_SILENCE_JUDGE_CONFIG.mode),
        threshold,
        judgeDriver: pickOption(src.judgeDriver, DRIVER_SET, DEFAULT_SILENCE_JUDGE_CONFIG.judgeDriver),
        llmStrictness: pickOption(src.llmStrictness, STRICTNESS_SET, DEFAULT_SILENCE_JUDGE_CONFIG.llmStrictness),
        llmCustomHint,
    };
    // The judge reads effective defaults. JSON, snapshots and partial updates must
    // only carry options actually supplied by the caller, even after re-normalizing.
    for (const key of ['llmStrictness', 'llmCustomHint']) {
        if (!Object.prototype.propertyIsEnumerable.call(src, key)) {
            Object.defineProperty(config, key, { enumerable: false });
        }
    }
    return config;
}
const NOISE_ONLY_RE = /^(?:[哈啊哦嗯哼啧呃额呵嘿嘻呀哇草艹卧槽牛批nb6？?！!。.、,~～]+|\[(?:表情|动画表情|图片|语音|视频)[^\]]*\]|\d{1,6}|[a-zA-Z]{1,3}|[+＋]1|确实|好耶|收到|行吧|可以|懂了|乐|典|绷|急|寄|笑死|哈哈+|[123456]+)$/i;
// 只用完整词组。疑问词可以跟在话题之后，求助则要求起句线索，排除“他帮我”“我来推荐一下”。
const ENGAGING_TOPIC_RE = new RegExp([
    '为什么|为啥|怎么(?:看(?!都|也)|办|用|做|选|打|走|弄|修|解|改|处理|设置|回事)|咋(?:办|整)',
    '好不好|行不行|能不能|要不要|有没有|是不是|对不对|可不可以',
    '(?:什么|啥)(?:意思|情况)|(?:你们?|大家|各位)觉得(?!的)|谁知道|推荐(?:玩|看|吃|用)?(?:什么|哪[个款种])',
    '^(?:你们?(?:现在)?在哪[里儿]?|谁来负责|怎么会这样)[啊呀~～…]*$',
].join('|'), 'g');
const REQUEST_RE = new RegExp('^(?:' +
    [
        '(?:我想)?请问|求(?:推荐|帮忙)',
        '(?:群里)?有人知道(?:哪[里儿个天]|几点|多少|多久|怎么)',
        '(?:请|麻烦|劳烦)?(?:大家|各位|你们?|大佬|有人)?(?:能否?|可以)?(?:给我推荐一下|推荐一下|帮我|帮忙(?!的))',
    ].join('|') +
    ')');
const INDIRECT_RE = /不(?:知道|清楚|确定|明白)|没(?:有)?(?:想好|决定|弄清楚)|(?:我|已经|终于)知道|看看|试试|不管|无论|(?:他|她|有人)问|(?:问|说)了一?句/;
// 无引号的简短引述常见于“他问了句在吗”。引号已闭合时，其后的“吗”属于外层提问。
const QUOTED_TAIL_RE = /(?:问|说)了一?句(?:[“「"][^“”「」"]*|在|好|行|可以)$/;
const CLAUSE_BREAK_RE = /[，,。.；;：:！!\r\n]+/;
function hasEngagingTopic(text) {
    if (/[?？]/.test(text))
        return true;
    return text.split(CLAUSE_BREAK_RE).some((part) => {
        const clause = part.trim();
        if (!clause)
            return false;
        // 每个分句独立判断。“还在吃饭呢”表示进行中，不等同于“那你呢”。
        const tail = /([吗呢])[啊呀~～…\s”」]*$/.exec(clause);
        if (tail) {
            const before = clause.slice(0, tail.index);
            const statement = /(?:正在|还在|还没|^我在|着$|没(?:啥|什么)$)/.test(before);
            if (!QUOTED_TAIL_RE.test(before) && (tail[1] === '吗' || !statement || /的你们?$/.test(before)))
                return true;
        }
        if (REQUEST_RE.test(clause))
            return true;
        // 嵌套疑问仍可能是陈述（“不知道有没有人知道怎么做”），但后续转折或“大家觉得”可重新发起讨论。
        let start = 0;
        let indirect = false;
        for (const cue of clause.matchAll(ENGAGING_TOPIC_RE)) {
            const before = clause.slice(start, cue.index);
            start = cue.index + cue[0].length;
            if (cue[0].startsWith('怎么') && /没(?:有)?$/.test(before))
                continue;
            if (/(?:但是?|不过|可是|那么|所以)$/.test(before))
                return true;
            if (INDIRECT_RE.test(before))
                indirect = true;
            else if (!indirect || (cue[0].endsWith('觉得') && !/问$/.test(before)))
                return true;
        }
        return false;
    });
}
function createSilenceState(initialConfig) {
    let config = normalizeSilenceJudgeConfig(initialConfig);
    const stats = {
        totalEvaluated: 0,
        directBypassed: 0,
        wouldSkip: 0,
        actuallyBlocked: 0,
        passed: 0,
        estimatedSavedTokens: 0,
        llmEvaluated: 0,
        llmOverrides: 0,
        llmFallbacks: 0,
        recentDecisions: Array(), // 最近 20 条判定轨迹，供控制台抽检
    };
    function pushTrace(entry) {
        stats.recentDecisions.push(entry);
        if (stats.recentDecisions.length > 20)
            stats.recentDecisions.shift();
    }
    function getConfig() {
        return normalizeSilenceJudgeConfig(config);
    }
    function updateConfig(next = {}) {
        config = normalizeSilenceJudgeConfig({ ...config, ...(next || {}) });
        return getConfig();
    }
    return {
        get config() {
            return config;
        },
        set config(value) {
            config = value;
        },
        stats,
        pushTrace,
        getConfig,
        updateConfig,
    };
}
function createSilenceEvaluation(store) {
    const { stats, pushTrace } = store;
    function evaluate({ key = '', reason = '', text = '', recentMessages = [], isDirect = false, senderId = '', mentionedUserIds = [], replyToUserId = '', selfUserId = '', selfNames = [], nowMs = Date.now(), } = {}) {
        const cleanText = String(text ?? '').trim();
        const isPrivate = /^(?:(?:qq|wechat):)?private:/i.test(String(key || ''));
        // 直接点名唤醒、私聊与判官关闭时永远直通
        if (isDirect || isPrivate || store.config.mode === 'off') {
            stats.directBypassed += 1;
            return {
                speak: true,
                blocked: false,
                bypassed: true,
                wouldSkip: false,
                score: 1,
                reason: store.config.mode === 'off' ? 'judge_off' : 'direct_wake',
            };
        }
        stats.totalEvaluated += 1;
        // 4 维度轻量打分（满分 1.0）
        let score = 0.28;
        const reasons = [];
        // 1. 纯水词 / 单数字 / 复读短叹词直接大幅扣分
        if (!cleanText || NOISE_ONLY_RE.test(cleanText)) {
            score -= 0.25;
            reasons.push('纯水短句/感叹词');
        }
        else if (cleanText.length >= 16) {
            score += 0.28;
            reasons.push('信息量充足');
        }
        else if (cleanText.length >= 8) {
            score += 0.14;
            reasons.push('中等长度');
        }
        // 2. 含问号/求助/讨论意图的句子加分
        const engaging = hasEngagingTopic(cleanText);
        if (engaging) {
            score += 0.22;
            reasons.push('包含讨论/提问信号');
        }
        // 3. 对话连贯流检测：猫猫最近 3 分钟内发过言，则更像接着跟猫聊
        const recentSelf = (Array.isArray(recentMessages) ? recentMessages : []).some((m) => m && m.isSelf && nowMs - Number(m.time || 0) < 3 * 60 * 1000);
        if (recentSelf) {
            score += 0.25;
            reasons.push('处于猫猫近期对话流');
        }
        // 4. 关键词触发比纯随机概率权重更高
        if (String(reason).startsWith('keyword:')) {
            score += 0.12;
            reasons.push('命中关键词');
        }
        // 5. P5-4 话题收尾、连续空转衰减与双人私下对话防抢话扣分
        const closure = detectTopicClosure(cleanText, recentMessages);
        if (closure.closed && !NOISE_ONLY_RE.test(cleanText)) {
            score -= 0.22;
            reasons.push('话题自然收尾');
        }
        score -= applyStagnationPenalty(cleanText, recentMessages, engaging, reasons);
        if (senderId || (Array.isArray(mentionedUserIds) && mentionedUserIds.length > 0) || replyToUserId) {
            const addr = analyzeAddresseeTarget({
                text: cleanText,
                senderId,
                mentionedUserIds,
                replyToUserId,
                selfUserId,
                selfNames,
                recentMessages,
                nowMs,
            });
            if (addr.target === 'peer_to_peer') {
                score -= 0.28;
                reasons.push(`他人对话防抢话(${addr.reason})`);
            }
        }
        const boundedScore = Math.max(0, Math.min(1, Number(score.toFixed(2))));
        const shouldSkip = boundedScore < store.config.threshold;
        const blocked = store.config.mode === 'active' && shouldSkip;
        if (shouldSkip)
            stats.wouldSkip += 1;
        else
            stats.passed += 1;
        if (blocked) {
            stats.actuallyBlocked += 1;
            stats.estimatedSavedTokens += 18000;
        }
        const summaryReason = reasons.join(' + ') || '常规评估';
        pushTrace({
            ts: nowMs,
            key,
            trigger: reason,
            text: cleanText.slice(0, 36),
            score: boundedScore,
            verdict: blocked ? 'blocked' : shouldSkip ? 'shadow_skip' : 'pass',
            reason: summaryReason,
        });
        return {
            speak: !blocked,
            blocked,
            bypassed: false,
            wouldSkip: shouldSkip,
            score: boundedScore,
            reason: summaryReason,
        };
    }
    return { evaluate };
}
function createSilenceReview(store, { evaluate }) {
    const { stats } = store;
    /**
     * 异步增强评估：先过纯规则初筛，仅当分数落入灰区 [0.20, 0.68] 且传入 llmJudge 时触发轻量模型二审，
     * 异常或低置信度（< 0.6）时无感回退纯规则结论。
     */
    async function evaluateAsync({ key = '', reason = '', text = '', recentMessages = [], isDirect = false, senderId = '', mentionedUserIds = [], replyToUserId = '', selfUserId = '', selfNames = [], nowMs = Date.now(), llmJudge = null, backgroundShadow = false, } = {}) {
        const base = evaluate({
            key,
            reason,
            text,
            recentMessages,
            isDirect,
            senderId,
            mentionedUserIds,
            replyToUserId,
            selfUserId,
            selfNames,
            nowMs,
        });
        if (base.bypassed || store.config.judgeDriver === 'rule-only' || typeof llmJudge !== 'function') {
            return base;
        }
        if (store.config.judgeDriver !== 'llm-all' && (base.score < 0.2 || base.score > 0.68)) {
            return base;
        }
        const mode = store.config.mode;
        const traces = stats.recentDecisions;
        const trace = traces.at(-1);
        const review = reviewWithLlm({ base, key, text, recentMessages, llmJudge, mode, traces, trace });
        if (backgroundShadow && mode === 'shadow')
            return base;
        return review;
    }
    async function reviewWithLlm({ base, key, text, recentMessages, llmJudge, mode, traces, trace, }) {
        stats.llmEvaluated += 1;
        let decision;
        try {
            const llmRes = await llmJudge({
                key,
                text,
                recentMessages,
                llmStrictness: store.config.llmStrictness,
                llmCustomHint: store.config.llmCustomHint,
            });
            const conf = Number(llmRes?.confidence);
            if (typeof llmRes?.speak === 'boolean' && (!Number.isFinite(conf) || conf >= 0.6)) {
                decision = {
                    skip: !llmRes.speak,
                    reason: llmRes.reason || (llmRes.speak ? '建议接话' : '建议略过'),
                    model: safeModelLabel(llmRes.model),
                };
            }
        }
        catch (cause) {
            /* 异常与低置信度统一回退到规则判断。 */
            fallbackChannel.publish('silence-judge:fallback:reviewWithLlm.llmJudge', cause);
        }
        // 仅在发起和返回时均为主动模式才可拦截，不能追溯拦截影子评估。
        const canBlock = mode === 'active' && store.config.mode === 'active';
        if (stats.recentDecisions !== traces) {
            // 统计已重置，丢弃迟到的二审结果，也不把旧计数写回。
            return base.blocked && !canBlock ? { ...base, blocked: false, speak: true } : base;
        }
        const wouldSkip = decision?.skip ?? base.wouldSkip;
        const blocked = canBlock && wouldSkip;
        const changed = wouldSkip !== base.wouldSkip;
        if (!decision)
            stats.llmFallbacks += 1;
        if (changed) {
            stats.llmOverrides += 1;
            stats.wouldSkip += wouldSkip ? 1 : -1;
            stats.passed += wouldSkip ? -1 : 1;
        }
        // 模式切换时，建议可能未变，实际拦截与节省量仍需独立修正。
        const delta = Number(blocked) - Number(base.blocked);
        stats.actuallyBlocked += delta;
        stats.estimatedSavedTokens += delta * 18000;
        const reason = decision ? `${base.reason} -> LLM:${decision.reason}` : base.reason;
        if (trace) {
            trace.verdict = blocked ? 'blocked' : wouldSkip ? 'shadow_skip' : 'pass';
            trace.reason = reason;
            if (decision?.model)
                trace.llmModel = decision.model;
        }
        return {
            ...base,
            speak: !blocked,
            blocked,
            wouldSkip,
            reason,
            ...(decision ? { llmUsed: true, llmOverride: changed } : { llmFallback: true }),
            ...(decision?.model ? { llmModel: decision.model } : {}),
        };
    }
    return { evaluateAsync };
}
export function createSilenceJudge(initialConfig = {}) {
    const store = createSilenceState(initialConfig);
    const silenceEvaluation = createSilenceEvaluation(store);
    const silenceReview = createSilenceReview(store, silenceEvaluation);
    const { stats, getConfig, updateConfig } = store;
    const { evaluate } = silenceEvaluation;
    const { evaluateAsync } = silenceReview;
    function getStats() {
        const evalCnt = stats.totalEvaluated || 0;
        return {
            ...store.config,
            totalEvaluated: evalCnt,
            directBypassed: stats.directBypassed,
            wouldSkip: stats.wouldSkip,
            actuallyBlocked: stats.actuallyBlocked,
            passed: stats.passed,
            skipRatePct: evalCnt > 0 ? Math.round((stats.wouldSkip / evalCnt) * 100) : 0,
            estimatedSavedTokens: stats.estimatedSavedTokens,
            llmEvaluated: stats.llmEvaluated,
            llmOverrides: stats.llmOverrides,
            llmFallbacks: stats.llmFallbacks,
            recentDecisions: [...stats.recentDecisions].reverse(),
        };
    }
    function resetStats() {
        stats.totalEvaluated = 0;
        stats.directBypassed = 0;
        stats.wouldSkip = 0;
        stats.actuallyBlocked = 0;
        stats.passed = 0;
        stats.estimatedSavedTokens = 0;
        stats.llmEvaluated = 0;
        stats.llmOverrides = 0;
        stats.llmFallbacks = 0;
        stats.recentDecisions = [];
    }
    return {
        getConfig,
        updateConfig,
        evaluate,
        evaluateAsync,
        getStats,
        resetStats,
    };
}
