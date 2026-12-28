import { DEFAULT_SMART_CHIME_CONFIG } from './v5/group-defaults.js';
import { normalizeSmartChimeConfig, clampProbSC, } from './v5/smart-chime-config.js';
import { parsePlatformKey } from './platform-key.js';
import { supportsDynamicTtsInstructions } from './v5/tts-core.js';
import { stickerForScope } from './sticker-lib.js';
export { DEFAULT_REPEAT_CHAIN_CONFIG, DEFAULT_LONG_FORWARD_CONFIG, normalizeRepeatChainConfig, normalizeLongForwardConfig, extractRepeatablePayload, createRepeatChainTracker, shouldPackLongForward, buildLongForwardNodes, isUpstreamQuotaOrAuthError, DEFAULT_GROUP_WELCOME_CONFIG, normalizeGroupWelcomeConfig, createGroupWelcomeTracker, } from './v5/group-interactions.js';
export { DEFAULT_SMART_CHIME_CONFIG, normalizeSmartChimeConfig } from './v5/smart-chime-config.js';
export { cleanSenseVoiceTranscript, resetAsrEndpointCooldown, callSenseVoiceAsr, applyVoiceTranscripts, transcribeIncomingVoiceSegments, } from './v5/group-asr.js';
export function isInNightQuietHours(nowMs = Date.now(), config = DEFAULT_SMART_CHIME_CONFIG) {
    const cfg = normalizeSmartChimeConfig(config);
    const start = cfg.nightQuietStartHour;
    const end = cfg.nightQuietEndHour;
    if (start === end)
        return false;
    if (start === 0 && end === 24)
        return true;
    const s = start % 24;
    const e = end % 24;
    if (s === e)
        return false;
    const bjHour = new Date(Number(nowMs) + 8 * 3_600_000).getUTCHours();
    if (s < e) {
        return bjHour >= s && bjHour < e;
    }
    return bjHour >= s || bjHour < e;
}
function extractTopicTokensSC(text) {
    const clean = String(text ?? '')
        .toLowerCase()
        .replace(/\[(?:图片|表情|动画表情|语音|视频|文件)[^\]]*\]/g, ' ')
        .replace(/https?:\/\/\S+/g, ' ')
        .trim();
    const tokens = new Set();
    if (!clean)
        return tokens;
    const latinMatches = clean.match(/[a-z0-9]{2,}/g) || [];
    for (const w of latinMatches)
        tokens.add(w);
    const cjkRuns = clean.match(/[\u4e00-\u9fa5]{2,}/g) || [];
    for (const run of cjkRuns) {
        if (run.length === 2) {
            tokens.add(run);
        }
        else {
            for (let i = 0; i < run.length - 1; i++) {
                tokens.add(run.slice(i, i + 2));
            }
        }
    }
    return tokens;
}
export function computeTopicRelevanceScore({ plainContent = '', recentMessages = [], keywords = [], slangTerms = [], } = {}) {
    const text = String(plainContent ?? '').trim();
    if (!text)
        return 0;
    const stripped = text.replace(/[\s\p{P}\p{S}]/gu, '');
    if (stripped.length <= 1 || /^(?:1+|6+|嗯+|哦+|啊+|哈+|好+|行+|ok)$/i.test(stripped)) {
        return 0.04;
    }
    const msgTokens = extractTopicTokensSC(text);
    if (msgTokens.size === 0)
        return 0.08;
    let score = 0;
    score += Math.min(0.24, stripped.length * 0.016);
    if (/[?？]|(?:怎么|为什么|啥|哪个|有没有|求推|觉得|是不是|能不能)/.test(text)) {
        score += 0.16;
    }
    else if (/[!！~～]|(?:哈哈|开心|好玩|厉害|离谱|真的)/.test(text)) {
        score += 0.08;
    }
    const recentSlice = Array.isArray(recentMessages)
        ? recentMessages
            .filter((m) => m && !m.isSelf && m.role !== 'self' && m.sender !== '我' && m.sender !== '系统')
            .slice(-10)
        : [];
    if (recentSlice.length > 0) {
        const contextTokenFreq = new Map();
        const activeSpeakers = new Set();
        for (const m of recentSlice) {
            if (m.userId || m.sender)
                activeSpeakers.add(String(m.userId || m.sender));
            const tks = extractTopicTokensSC(m.plain || m.text || '');
            for (const tk of tks) {
                contextTokenFreq.set(tk, (contextTokenFreq.get(tk) || 0) + 1);
            }
        }
        let sharedWeight = 0;
        for (const tk of msgTokens) {
            const freq = contextTokenFreq.get(tk) || 0;
            if (freq > 0)
                sharedWeight += Math.min(2, freq);
        }
        const overlapRatio = sharedWeight / Math.max(2, Math.min(8, msgTokens.size));
        score += Math.min(0.38, overlapRatio * 0.38);
        if (activeSpeakers.size >= 2 && sharedWeight > 0) {
            score += 0.07;
        }
    }
    const interestPool = [
        ...(Array.isArray(keywords) ? keywords : []),
        ...(Array.isArray(slangTerms) ? slangTerms : []),
    ]
        .map((x) => String(x || '')
        .trim()
        .toLowerCase())
        .filter((x) => x.length >= 2);
    if (interestPool.length > 0) {
        const lower = text.toLowerCase();
        let hits = 0;
        for (const term of interestPool) {
            if (lower.includes(term))
                hits += 1;
        }
        if (hits > 0) {
            score += Math.min(0.35, 0.22 + (hits - 1) * 0.08);
        }
    }
    return Math.round(Math.min(1, Math.max(0, score)) * 1000) / 1000;
}
function ensureSmartChimeState(st, now = Date.now(), noOwnerWindowSec = DEFAULT_SMART_CHIME_CONFIG.noOwnerBrakeWindowSec) {
    if (!st || typeof st !== 'object')
        return null;
    if (!Number.isFinite(st.smartChimeLastAt))
        st.smartChimeLastAt = 0;
    if (!Number.isFinite(st.smartChimeNoOwnerReplyCount))
        st.smartChimeNoOwnerReplyCount = 0;
    if (!Array.isArray(st.smartChimeNoOwnerReplyTimes))
        st.smartChimeNoOwnerReplyTimes = [];
    if (!Array.isArray(st.smartChimeNonOwnerTimes))
        st.smartChimeNonOwnerTimes = [];
    if (!Array.isArray(st.smartChimeReplyTimes))
        st.smartChimeReplyTimes = [];
    const keepCutoff = now - 3_600_000;
    const noOwnerKeepMs = Math.max(3_600_000, Math.max(0, Number(noOwnerWindowSec) || 0) * 1000);
    const noOwnerCutoff = now - noOwnerKeepMs;
    st.smartChimeNonOwnerTimes = st.smartChimeNonOwnerTimes.filter((t) => Number.isFinite(t) && t > keepCutoff);
    st.smartChimeReplyTimes = st.smartChimeReplyTimes.filter((t) => Number.isFinite(t) && t > keepCutoff);
    st.smartChimeNoOwnerReplyTimes = st.smartChimeNoOwnerReplyTimes.filter((t) => Number.isFinite(t) && t > noOwnerCutoff);
    return st;
}
export function observeSmartChimeIncoming(st, { isOwner = false, now = Date.now() } = {}) {
    const s = ensureSmartChimeState(st, now);
    if (!s)
        return;
    if (isOwner) {
        s.smartChimeNoOwnerReplyCount = 0;
        s.smartChimeNoOwnerReplyTimes = [];
    }
}
export function recordSmartChimeReply(st, { count = 1, now = Date.now() } = {}) {
    const s = ensureSmartChimeState(st, now);
    if (!s)
        return;
    const turns = Math.max(1, Math.min(5, Math.round(Number(count) || 1)));
    s.smartChimeReplyTimes.push(now);
    if (turns > 0) {
        s.smartChimeNoOwnerReplyCount = (Number(s.smartChimeNoOwnerReplyCount) || 0) + 1;
        s.smartChimeNoOwnerReplyTimes.push(now);
    }
}
export function evaluateGroupRhythmGuardrails({ st, config = DEFAULT_SMART_CHIME_CONFIG, isOwner = false, isChimeAttempt = false, cooldownOverrideSec = null, now = Date.now(), } = {}) {
    const cfg = normalizeSmartChimeConfig(config);
    const s = ensureSmartChimeState(st, now, cfg.noOwnerBrakeWindowSec);
    if (isInNightQuietHours(now, cfg)) {
        return { allowed: false, blockedReason: 'night_quiet_hours' };
    }
    if (!s)
        return { allowed: true, blockedReason: null };
    if (!isOwner && cfg.burstMaxReplies > 0 && cfg.burstWindowSec > 0) {
        const burstCutoff = now - cfg.burstWindowSec * 1000;
        const recentBurst = s.smartChimeReplyTimes.filter((t) => t > burstCutoff).length;
        if (recentBurst >= cfg.burstMaxReplies) {
            return { allowed: false, blockedReason: 'burst_cap', recentBurst };
        }
    }
    if (!isOwner && cfg.streakMaxReplies > 0 && cfg.streakWindowSec > 0) {
        const streakCutoff = now - cfg.streakWindowSec * 1000;
        const recentStreak = s.smartChimeReplyTimes.filter((t) => t > streakCutoff).length;
        if (recentStreak >= cfg.streakMaxReplies) {
            return { allowed: false, blockedReason: 'streak_cap', recentStreak };
        }
    }
    if (!isOwner && cfg.noOwnerStreakBrake > 0) {
        let noOwnerCount = Number(s.smartChimeNoOwnerReplyCount) || 0;
        if (cfg.noOwnerBrakeWindowSec > 0 && s.smartChimeNoOwnerReplyTimes.length > 0) {
            const noOwnerCutoff = now - cfg.noOwnerBrakeWindowSec * 1000;
            noOwnerCount = s.smartChimeNoOwnerReplyTimes.filter((t) => t > noOwnerCutoff).length;
        }
        if (noOwnerCount >= cfg.noOwnerStreakBrake) {
            return {
                allowed: false,
                blockedReason: 'no_owner_brake',
                noOwnerReplies: noOwnerCount,
            };
        }
    }
    if (isChimeAttempt) {
        const effCooldownSec = cooldownOverrideSec != null && Number.isFinite(Number(cooldownOverrideSec))
            ? Math.max(0, Number(cooldownOverrideSec))
            : cfg.chimeCooldownSec;
        if (effCooldownSec > 0 && s.smartChimeLastAt > 0) {
            const elapsedMs = now - s.smartChimeLastAt;
            if (elapsedMs < effCooldownSec * 1000) {
                return { allowed: false, blockedReason: 'chime_cooldown', elapsedMs };
            }
        }
        if (!isOwner) {
            const hourCutoff = now - 3_600_000;
            const nonOwnerHourCount = s.smartChimeNonOwnerTimes.filter((t) => t > hourCutoff).length;
            if (nonOwnerHourCount >= cfg.nonOwnerHourlyCap) {
                return { allowed: false, blockedReason: 'non_owner_hourly_cap', nonOwnerHourCount };
            }
        }
    }
    return { allowed: true, blockedReason: null };
}
export function evaluateGroupSmartChime({ st, config = DEFAULT_SMART_CHIME_CONFIG, isOwner = false, plainContent = '', recentMessages = [], keywords = [], slangTerms = [], forceDisableRandom = false, probOverride = null, now = Date.now(), rng = Math.random, } = {}) {
    const cfg = normalizeSmartChimeConfig(config);
    if (forceDisableRandom) {
        return { allowed: false, blockedReason: 'preset_disabled', relevance: 0 };
    }
    const baseProb = probOverride != null && Number.isFinite(Number(probOverride))
        ? clampProbSC(probOverride, cfg.chimeProbability)
        : cfg.chimeProbability;
    if (baseProb <= 0) {
        return { allowed: false, blockedReason: 'zero_probability', relevance: 0 };
    }
    // 对话余温窗口（Follow-up Boost, #273）：复用 recentMessages 中自身最近一次发言时间
    let lastSelfReplyAt = 0;
    if (Array.isArray(recentMessages)) {
        for (let i = recentMessages.length - 1; i >= 0; i -= 1) {
            const m = recentMessages[i];
            if (m && m.isSelf && Number.isFinite(Number(m.time)) && Number(m.time) > 0) {
                lastSelfReplyAt = Number(m.time);
                break;
            }
        }
    }
    const followUpWindowMs = cfg.followUpWindowSec > 0 ? cfg.followUpWindowSec * 1000 : 0;
    const elapsedSinceSelfMs = lastSelfReplyAt > 0 ? now - lastSelfReplyAt : Infinity;
    const inFollowUp = followUpWindowMs > 0 && elapsedSinceSelfMs >= 0 && elapsedSinceSelfMs < followUpWindowMs;
    let effectiveProb = baseProb;
    let effectiveThreshold = cfg.topicRelevanceThreshold;
    let cooldownOverrideSec = null;
    if (inFollowUp) {
        cooldownOverrideSec = Math.min(cfg.chimeCooldownSec, cfg.followUpCooldownSec);
        if (effectiveThreshold > 0) {
            effectiveThreshold = Math.max(0.12, Math.round(effectiveThreshold * cfg.followUpRelevanceDiscount * 1000) / 1000);
        }
        const peakProb = Math.max(baseProb, cfg.followUpBoostProb);
        const holdMs = Math.min(60_000, followUpWindowMs);
        if (elapsedSinceSelfMs <= holdMs || followUpWindowMs <= holdMs) {
            effectiveProb = peakProb;
        }
        else {
            const ratio = Math.min(1, Math.max(0, (elapsedSinceSelfMs - holdMs) / (followUpWindowMs - holdMs)));
            effectiveProb = Math.round((peakProb - (peakProb - baseProb) * ratio) * 1000) / 1000;
        }
    }
    const guard = evaluateGroupRhythmGuardrails({
        st,
        config: cfg,
        isOwner,
        isChimeAttempt: true,
        cooldownOverrideSec,
        now,
    });
    if (!guard.allowed) {
        return { ...guard, relevance: 0 };
    }
    const relevance = computeTopicRelevanceScore({
        plainContent,
        recentMessages,
        keywords,
        slangTerms,
    });
    if (effectiveThreshold > 0 && relevance < effectiveThreshold) {
        return {
            allowed: false,
            blockedReason: 'low_topic_relevance',
            relevance,
            threshold: effectiveThreshold,
            followUpActive: inFollowUp,
        };
    }
    const roll = rng();
    if (roll >= effectiveProb) {
        return {
            allowed: false,
            blockedReason: 'probability_miss',
            relevance,
            roll,
            probability: effectiveProb,
            followUpActive: inFollowUp,
        };
    }
    const s = ensureSmartChimeState(st, now, cfg.noOwnerBrakeWindowSec);
    if (s) {
        s.smartChimeLastAt = now;
        if (!isOwner)
            s.smartChimeNonOwnerTimes.push(now);
    }
    return {
        allowed: true,
        reason: inFollowUp ? 'follow_up_boost' : 'probability',
        relevance,
        probability: effectiveProb,
        followUpActive: inFollowUp,
    };
}
export function shouldConvertReplyToAutoVoice({ kind = 'group', messages = [], config = DEFAULT_SMART_CHIME_CONFIG, ttsEnabled = false, hasAt = false, hasReply = false, rng = Math.random, } = {}) {
    if (!ttsEnabled)
        return { convert: false, reason: 'tts_disabled' };
    if (hasAt || hasReply)
        return { convert: false, reason: 'structured_mention_or_reply' };
    if (!Array.isArray(messages) || messages.length !== 1) {
        return { convert: false, reason: 'multi_segment_or_empty' };
    }
    const text = String(messages[0] ?? '').trim();
    if (!text)
        return { convert: false, reason: 'empty_text' };
    const cfg = normalizeSmartChimeConfig(config);
    const prob = kind === 'private' ? cfg.privateAutoVoiceProb : cfg.groupAutoVoiceProb;
    if (prob <= 0)
        return { convert: false, reason: 'zero_probability' };
    if (text.length > cfg.autoVoiceMaxChars) {
        return {
            convert: false,
            reason: 'exceeds_max_chars',
            length: text.length,
            maxChars: cfg.autoVoiceMaxChars,
        };
    }
    if (/https?:\/\/|```|`[^`]+`|\n|\[CQ:/i.test(text)) {
        return { convert: false, reason: 'non_speech_formatting' };
    }
    const speakableChars = text.replace(/[\s\p{P}\p{S}]/gu, '');
    if (speakableChars.length < 2 || /^\d+$/.test(speakableChars)) {
        return { convert: false, reason: 'too_short_or_numeric' };
    }
    const roll = rng();
    if (roll >= prob) {
        return { convert: false, reason: 'probability_miss', roll, probability: prob };
    }
    return { convert: true, text, probability: prob };
}
export function rollSessionAutoVoicePlan({ key = '', cfg = {}, botPermissions = null, rng = Math.random, now = Date.now(), } = {}) {
    const sc = cfg?.socialV2?.smartChime;
    if (!sc || typeof sc !== 'object')
        return { canAutoVoice: false, reserved: false, preRoll: undefined, at: now };
    const pt = parsePlatformKey(key);
    if (!pt || pt.platform !== 'qq')
        return { canAutoVoice: false, reserved: false, preRoll: undefined, at: now };
    const prob = pt.kind === 'private' ? Number(sc.privateAutoVoiceProb) || 0 : Number(sc.groupAutoVoiceProb) || 0;
    if (!(prob > 0) || cfg?.socialV2?.voice?.tts?.enabled !== true) {
        return { canAutoVoice: false, reserved: false, preRoll: undefined, at: now };
    }
    if (pt.kind === 'group' && typeof botPermissions?.evaluate === 'function') {
        const perm = botPermissions.evaluate({
            action: 'sendVoice',
            actorRole: 'autonomous',
            groupId: String(pt.id),
            sessionKey: key,
            commit: false,
        });
        if (!perm.allowed)
            return { canAutoVoice: false, reserved: false, preRoll: undefined, at: now };
    }
    const rawRoll = Number(typeof rng === 'function' ? rng() : Math.random());
    const safeRoll = Number.isFinite(rawRoll) ? rawRoll : 1;
    return { canAutoVoice: true, reserved: safeRoll < prob, preRoll: safeRoll, at: now };
}
export function buildTurnTtsPromptAndAutoVoicePlan({ key = '', st = null, cfg = {}, reason = '', intentSniff = {}, fastTagEnabled = false, preSleepEnabled = false, v2ToolEnabled = () => true, resolveSessionRole = null, botPermissions = null, autoVoiceRng = Math.random, } = {}) {
    const isWechat = String(key || '')
        .toLowerCase()
        .startsWith('wechat:');
    const ttsReadyForTurn = cfg?.socialV2?.voice?.tts?.enabled === true && v2ToolEnabled('sendVoice');
    const ttsSpontaneous = Boolean(!isWechat && ttsReadyForTurn && cfg?.socialV2?.voice?.tts?.spontaneousSpeak === true);
    const activeRole = typeof resolveSessionRole === 'function' ? String(resolveSessionRole(key) || '').trim() : '';
    const expressive = ttsReadyForTurn && supportsDynamicTtsInstructions(cfg?.socialV2?.voice?.tts, activeRole);
    let baseTtsLine = '';
    if (ttsReadyForTurn) {
        if (intentSniff?.needsVoice) {
            baseTtsLine = expressive
                ? '【语音条回复】你可以调用 qq_speak(key, token, text, throughSeq, instructions?) 把口语短句直接念成 QQ 语音条发出去并同步收尾（当前语音引擎支持动态情绪/语气演绎：建议结合当下人设与语境顺手传入简短自然的 instructions 表演指令，如“带着微醺慵懒的鼻音轻哼吐槽，尾音微微上扬”；每次 10~45 字口语，勿写括号动作与表情符号，不要每轮刷屏）。\n\n'
                : '【语音条回复】你可以调用 qq_speak(key, token, text, throughSeq) 把口语短句直接念成 QQ 语音条发出去并同步收尾（适合撒娇、晚安、玩梗或对方要求发语音时偶尔使用，每次 10~45 字口语，勿写括号动作与表情符号，不要每轮刷屏）。\n\n';
        }
        else if (ttsSpontaneous) {
            baseTtsLine = expressive
                ? '【自主语音条表达】已开启自主开口发语音：当聊到撒娇、早晚安、哄人、吐槽玩梗或情绪到位时，即使对方没提“发语音”，你也可以自主调用 qq_speak(key, token, text, throughSeq, instructions?) 直接用 QQ 语音条开口回复并一步收尾（当前语音引擎支持动态情绪/语气演绎，开口时可顺手传入贴合当下情绪与语调起伏的 instructions，如“小声委屈地撒娇”或“压低声音憋笑吐槽”；调过 qq_speak 后切勿再输出 <cat-reply> 重复发文字，仅输出「。」即可；挑气氛自然的时机偶尔开口，每次 10~45 字纯口语，勿写括号动作与表情符号，不要每轮刷屏）。\n\n'
                : '【自主语音条表达】已开启自主开口发语音：当聊到撒娇、早晚安、哄人、吐槽玩梗或情绪到位时，即使对方没提“发语音”，你也可以自主调用 qq_speak(key, token, text, throughSeq) 直接用 QQ 语音条开口回复并一步收尾（调过 qq_speak 后切勿再输出 <cat-reply> 重复发文字，仅输出「。」即可；挑气氛自然的时机偶尔开口，每次 10~45 字纯口语，勿写括号动作与表情符号，不要每轮刷屏）。\n\n';
        }
    }
    let voicePlan = {
        canAutoVoice: false,
        reserved: false,
        preRoll: undefined,
        at: Date.now(),
    };
    if (!isWechat && reason !== 'idiom_analyze') {
        voicePlan = rollSessionAutoVoicePlan({ key, cfg, botPermissions, rng: autoVoiceRng });
    }
    if (st && typeof st === 'object') {
        st._pendingAutoVoicePlan = voicePlan.canAutoVoice
            ? { reserved: voicePlan.reserved, preRoll: voicePlan.preRoll, at: voicePlan.at }
            : null;
    }
    const autoToneLine = voicePlan.reserved && expressive && fastTagEnabled && !preSleepEnabled && reason !== 'idiom_analyze'
        ? '【本轮自动语音语气】本轮单条短句回复将自动合成为 QQ 语音条：若输出 <cat-reply>，请顺手带上 tone="贴合当前语境的情绪、语速与语调起伏描述"（如 tone="带着刚睡醒的软糯鼻音小声撒娇，尾音微微上扬"），正文保持 10~45 字自然纯口语（勿写圆括号动作与表情符号）。\n\n'
        : '';
    return baseTtsLine + autoToneLine;
}
const MOOD_SYNONYM_GROUPS_SC = [
    ['哈哈', '笑', '乐', '搞笑', '滑稽', '嘿嘿', '嘻嘻', '开心', '高兴', '好耶', '棒'],
    ['呜呜', '哭', '委屈', '难过', '伤心', '泪', '叹气'],
    ['抱抱', '摸摸', '贴贴', '喜欢', '比心', '害羞', '可爱', '乖'],
    ['困', '睡', '晚安', '早安', '起床', '摸鱼', '下班', '累'],
    ['问号', '疑惑', '懵', '啥', '震惊', '吃瓜', '围观', '盯', '暗中观察'],
    ['哼', '无语', '汗', '尴尬'],
    ['谢谢', '感谢', '辛苦', '拜托', '收到', 'ok', '好的', '赞'],
];
export function pickContextualAutoSticker({ kind = 'group', config = DEFAULT_SMART_CHIME_CONFIG, stickerEntries = [], replyText = '', recentMessages = [], lastStickerId = '', currentKey = '', rng = Math.random, } = {}) {
    const cfg = normalizeSmartChimeConfig(config);
    const prob = kind === 'private' ? cfg.privateAutoStickerProb : cfg.groupAutoStickerProb;
    if (prob <= 0)
        return null;
    if (!Array.isArray(stickerEntries) || stickerEntries.length === 0)
        return null;
    if (rng() >= prob)
        return null;
    const candidates = stickerEntries
        .map((e) => e &&
        stickerForScope({
            ...e,
            desc: e.remark || e.desc,
            localNote: e.localNote || e.note,
        }, currentKey))
        .filter((e) => !!e && e.disabled !== true);
    if (candidates.length === 0)
        return null;
    const pool = candidates.length > 1 && lastStickerId ? candidates.filter((e) => e.id !== lastStickerId) : candidates;
    const lastIncoming = Array.isArray(recentMessages)
        ? [...recentMessages]
            .reverse()
            .find((m) => m && !m.isSelf && m.role !== 'self' && m.sender !== '我' && m.sender !== '系统')
        : null;
    const contextText = `${String(replyText || '')} ${String(lastIncoming?.plain || lastIncoming?.text || '')}`.toLowerCase();
    const activeMoodTerms = new Set();
    for (const grp of MOOD_SYNONYM_GROUPS_SC) {
        if (grp.some((term) => contextText.includes(term))) {
            for (const term of grp)
                activeMoodTerms.add(term);
        }
    }
    const replyTokens = extractTopicTokensSC(replyText);
    const scored = pool.map((entry) => {
        const desc = [
            entry.remark || entry.desc,
            entry.localNote || entry.note,
            entry.pack,
            entry.usage,
            ...(Array.isArray(entry.tags) ? entry.tags : []),
        ]
            .filter(Boolean)
            .join(' ')
            .toLowerCase();
        let s = 0;
        if (desc.trim()) {
            for (const tk of replyTokens) {
                if (desc.includes(tk))
                    s += 3;
            }
            for (const mood of activeMoodTerms) {
                if (desc.includes(mood))
                    s += 2;
            }
        }
        return { entry, score: s };
    });
    scored.sort((a, b) => b.score - a.score);
    const topScore = scored[0]?.score ?? 0;
    if (topScore <= 0)
        return null;
    const topMatches = scored.filter((x) => x.score >= Math.max(1, topScore - 2)).slice(0, 6);
    const pickIdx = Math.min(topMatches.length - 1, Math.floor(rng() * topMatches.length));
    return topMatches[pickIdx]?.entry ?? null;
}
