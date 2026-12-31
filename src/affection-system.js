function isRecord(value) {
    return !!value && typeof value === 'object';
}
/**
 * MaiBot 风格六级好感度与关系感知阻尼引擎 (src/affection-system.js)
 *
 * 参考 feyumy/maibot-affection-system 核心设计：
 * - 数值区间：-20 ~ 100（默认初始 0）
 * - 六级关系：不喜 (-20~-1) / 正常 (0~19) / 熟悉 (20~39) / 亲近 (40~59) / 亲密 (60~79) / 思慕 (80~100)
 * - 关系感知双层防崩阻尼：
 *   1) 高好感负向阻尼：好感度达到阈值（默认 40「亲近」）及以上时按等级阶梯式缩小负面扣分；熟人善意斗嘴触发免伤保护
 *   2) 同日负面螺旋阻尼 + 单日最大扣分封顶：同一自然日内连续扣分指数衰减，且单日累计扣分不超过上限
 * - 条目锁定：管理员锁定后跳过一切被动升温与 LLM 动态改分，仅允许管理员手动修改
 */
export const AFFECTION_MIN = -20;
export const AFFECTION_MAX = 100;
export const AFFECTION_STAGES = Object.freeze([
    Object.freeze({
        key: 'dislike',
        label: '不喜',
        icon: '💢',
        color: '#ef4444',
        min: -20,
        max: -0.1,
        promptHint: '态度冷淡克制、保持明显距离感，绝不迎合讨好；若对方继续冒犯挑衅可简短敷衍、冷淡回怼或直接不理会潜水。',
    }),
    Object.freeze({
        key: 'normal',
        label: '正常',
        icon: '🙂',
        color: '#64748b',
        min: 0,
        max: 19.9,
        promptHint: '普通群友/初识社交距离，礼貌自然或随性接话，不刻意讨好也不过分自来熟。',
    }),
    Object.freeze({
        key: 'familiar',
        label: '熟悉',
        icon: '😊',
        color: '#0ea5e9',
        min: 20,
        max: 39.9,
        promptHint: '已经混熟的熟人朋友，聊天放松自然，可以顺畅接梗、日常闲聊与轻微吐槽互动。',
    }),
    Object.freeze({
        key: 'close',
        label: '亲近',
        icon: '💚',
        color: '#10b981',
        min: 40,
        max: 59.9,
        promptHint: '关系亲近的好朋友，熟悉度高、互动更自然主动，愿意分享日常与偏心帮腔（具体语气严格遵循角色卡人设）。',
    }),
    Object.freeze({
        key: 'intimate',
        label: '亲密',
        icon: '💜',
        color: '#8b5cf6',
        min: 60,
        max: 79.9,
        promptHint: '非常亲密信赖的挚友/专属搭子，对对方有明显的关心与默契（具体亲近表达严格遵循角色卡人设，勿强行改变原本性格）。',
    }),
    Object.freeze({
        key: 'yearning',
        label: '思慕',
        icon: '💗',
        color: '#ec4899',
        min: 80,
        max: 100,
        promptHint: '极为珍视与偏爱的特别之人，抱有深厚信赖与在意（表达方式完全遵循角色卡原本性格，不强行改为撒娇或柔弱口吻）。',
    }),
]);
export const DEFAULT_AFFECTION_CONFIG = Object.freeze({
    enabled: true,
    llmEvalEnabled: true,
    autoBackgroundEval: false,
    injectPromptStyle: true,
    mergeOwnerAffection: true,
    mergeAllUserAffection: true,
    moodLinkEnabled: true,
    antiSpamDiminish: true,
    decayEnabled: true,
    decayGraceDays: 7,
    decayDailyRate: 0.35,
    decayFloor: 20,
    passiveWarmupCap: 24,
    ambientWarmupCap: 8,
    maxStepGain: 6,
    maxStepDrop: 8,
    highDamperThreshold: 40,
    highDamperMultiplier: 0.5,
    negativeSpiralLimit: 2,
    negativeSpiralDecay: 0.5,
    dailyMaxDrop: 12,
});
function clampNum(val, def, min, max) {
    const n = Number(val);
    if (!Number.isFinite(n))
        return def;
    return Math.min(max, Math.max(min, n));
}
export function roundAffectionScore(val) {
    const n = Number(val);
    if (!Number.isFinite(n))
        return 0;
    const clamped = Math.min(AFFECTION_MAX, Math.max(AFFECTION_MIN, n));
    const rounded = Math.round(clamped * 10) / 10;
    return Object.is(rounded, -0) ? 0 : rounded;
}
export function normalizeAffectionConfig(raw = {}, existing = DEFAULT_AFFECTION_CONFIG) {
    const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const prev = existing && typeof existing === 'object' ? existing : DEFAULT_AFFECTION_CONFIG;
    const pickBool = (k, def) => src[k] !== undefined ? Boolean(src[k]) : prev[k] !== undefined ? Boolean(prev[k]) : def;
    return {
        enabled: pickBool('enabled', DEFAULT_AFFECTION_CONFIG.enabled),
        llmEvalEnabled: pickBool('llmEvalEnabled', DEFAULT_AFFECTION_CONFIG.llmEvalEnabled),
        autoBackgroundEval: pickBool('autoBackgroundEval', DEFAULT_AFFECTION_CONFIG.autoBackgroundEval),
        injectPromptStyle: pickBool('injectPromptStyle', DEFAULT_AFFECTION_CONFIG.injectPromptStyle),
        mergeOwnerAffection: pickBool('mergeOwnerAffection', DEFAULT_AFFECTION_CONFIG.mergeOwnerAffection),
        mergeAllUserAffection: pickBool('mergeAllUserAffection', DEFAULT_AFFECTION_CONFIG.mergeAllUserAffection),
        moodLinkEnabled: pickBool('moodLinkEnabled', DEFAULT_AFFECTION_CONFIG.moodLinkEnabled),
        antiSpamDiminish: pickBool('antiSpamDiminish', DEFAULT_AFFECTION_CONFIG.antiSpamDiminish),
        decayEnabled: pickBool('decayEnabled', DEFAULT_AFFECTION_CONFIG.decayEnabled),
        decayGraceDays: Math.round(clampNum(src.decayGraceDays ?? prev.decayGraceDays, DEFAULT_AFFECTION_CONFIG.decayGraceDays, 1, 60)),
        decayDailyRate: Math.round(clampNum(src.decayDailyRate ?? prev.decayDailyRate, DEFAULT_AFFECTION_CONFIG.decayDailyRate, 0.05, 2) * 100) / 100,
        decayFloor: Math.round(clampNum(src.decayFloor ?? prev.decayFloor, DEFAULT_AFFECTION_CONFIG.decayFloor, 0, 60)),
        passiveWarmupCap: Math.round(clampNum(src.passiveWarmupCap ?? prev.passiveWarmupCap, DEFAULT_AFFECTION_CONFIG.passiveWarmupCap, 0, 40)),
        ambientWarmupCap: Math.round(clampNum(src.ambientWarmupCap ?? prev.ambientWarmupCap, DEFAULT_AFFECTION_CONFIG.ambientWarmupCap, 0, 24)),
        maxStepGain: Math.round(clampNum(src.maxStepGain ?? prev.maxStepGain, DEFAULT_AFFECTION_CONFIG.maxStepGain, 1, 20) * 10) / 10,
        maxStepDrop: Math.round(clampNum(src.maxStepDrop ?? prev.maxStepDrop, DEFAULT_AFFECTION_CONFIG.maxStepDrop, 1, 25) * 10) / 10,
        highDamperThreshold: Math.round(clampNum(src.highDamperThreshold ?? prev.highDamperThreshold, DEFAULT_AFFECTION_CONFIG.highDamperThreshold, 20, 90)),
        highDamperMultiplier: Math.round(clampNum(src.highDamperMultiplier ?? prev.highDamperMultiplier, DEFAULT_AFFECTION_CONFIG.highDamperMultiplier, 0.1, 1.0) * 100) / 100,
        negativeSpiralLimit: Math.round(clampNum(src.negativeSpiralLimit ?? prev.negativeSpiralLimit, DEFAULT_AFFECTION_CONFIG.negativeSpiralLimit, 1, 10)),
        negativeSpiralDecay: Math.round(clampNum(src.negativeSpiralDecay ?? prev.negativeSpiralDecay, DEFAULT_AFFECTION_CONFIG.negativeSpiralDecay, 0.1, 0.9) * 100) / 100,
        dailyMaxDrop: Math.round(clampNum(src.dailyMaxDrop ?? prev.dailyMaxDrop, DEFAULT_AFFECTION_CONFIG.dailyMaxDrop, 2, 50) *
            10) / 10,
    };
}
/**
 * 根据好感度分值 (-20 ~ 100) 解析所属六级关系阶段。
 */
export function resolveAffectionStage(rawScore = 0) {
    const s = roundAffectionScore(rawScore);
    if (s < 0)
        return AFFECTION_STAGES[0]; // 不喜 (-20 ~ -0.1)
    if (s < 20)
        return AFFECTION_STAGES[1]; // 正常 (0 ~ 19.9)
    if (s < 40)
        return AFFECTION_STAGES[2]; // 熟悉 (20 ~ 39.9)
    if (s < 60)
        return AFFECTION_STAGES[3]; // 亲近 (40 ~ 59.9)
    if (s < 80)
        return AFFECTION_STAGES[4]; // 亲密 (60 ~ 79.9)
    return AFFECTION_STAGES[5]; // 思慕 (80 ~ 100)
}
/**
 * 计算 -20 ~ 100 全量进度百分比（用于 WebUI 进度条渲染）。
 */
export function computeAffectionBarPercent(rawScore = 0) {
    const s = roundAffectionScore(rawScore);
    const pct = ((s - AFFECTION_MIN) / (AFFECTION_MAX - AFFECTION_MIN)) * 100;
    return Math.min(100, Math.max(0, Math.round(pct * 10) / 10));
}
/**
 * 获取北京时间自然日字符串 YYYY-MM-DD（用于同日负面螺旋阻尼与单日扣分封顶统计）。
 */
export function getAffectionBeijingDate(nowMs = Date.now()) {
    const shifted = new Date((Number(nowMs) || Date.now()) + 8 * 3600_000);
    const y = shifted.getUTCFullYear();
    const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
    const d = String(shifted.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}
/**
 * 计算经过 MaiBot 风格「高好感阻尼防崩 + 熟人斗嘴免伤 + 同日负面螺旋衰减 + 单日封顶」后的实际好感度变动。
 */
export function computeDampedAffectionDelta({ currentScore = 0, rawDelta = 0, config = DEFAULT_AFFECTION_CONFIG, dailyNegativeCount = 0, dailyNegativeDropUsed = 0, isFriendlyBanter = false, } = {}) {
    const cfg = normalizeAffectionConfig(config);
    const beforeScore = roundAffectionScore(currentScore);
    const beforeStage = resolveAffectionStage(beforeScore);
    const inputNum = Number(rawDelta);
    if (!Number.isFinite(inputNum) || Math.abs(inputNum) < 0.05) {
        return {
            rawDelta: 0,
            appliedDelta: 0,
            beforeScore,
            afterScore: beforeScore,
            beforeStage,
            afterStage: beforeStage,
            stageChanged: false,
            damped: false,
            damperNotes: [],
        };
    }
    const clampedRaw = inputNum > 0 ? Math.min(cfg.maxStepGain, inputNum) : Math.max(-cfg.maxStepDrop, inputNum);
    let working = clampedRaw;
    const damperNotes = [];
    if (Math.abs(clampedRaw - inputNum) >= 0.05) {
        damperNotes.push(`单次限幅(${clampedRaw > 0 ? '+' : ''}${Math.round(clampedRaw * 10) / 10})`);
    }
    if (working < 0) {
        // 1) 熟人善意玩梗/日常斗嘴保护：熟悉 (>=20) 以上的好友斗嘴最多象征性扣 0.5（亲密/思慕直接免扣）
        if (isFriendlyBanter && beforeScore >= 20) {
            const capBanter = beforeScore >= 60 ? 0 : -0.5;
            if (working < capBanter) {
                working = capBanter;
                damperNotes.push(beforeScore >= 60 ? '挚友斗嘴免伤(0)' : '熟人斗嘴保护(-0.5封顶)');
            }
        }
        // 2) 高好感阶梯负向阻尼：关系越深厚容错越高，防止一次拌嘴扣崩
        if (working < 0 && beforeScore >= cfg.highDamperThreshold) {
            let highMul = cfg.highDamperMultiplier;
            if (beforeScore >= 80) {
                highMul = Math.max(0.15, cfg.highDamperMultiplier * 0.5);
            }
            else if (beforeScore >= 60) {
                highMul = Math.max(0.2, cfg.highDamperMultiplier * 0.75);
            }
            if (highMul < 0.999) {
                working *= highMul;
                damperNotes.push(`高好感阻尼(×${Math.round(highMul * 100) / 100})`);
            }
        }
        // 3) 同日负面螺旋阻尼：当日连续扣分超过上限后指数级衰减
        const negCnt = Math.max(0, Math.floor(Number(dailyNegativeCount) || 0));
        if (working < 0 && negCnt >= cfg.negativeSpiralLimit) {
            const overSteps = negCnt - cfg.negativeSpiralLimit + 1;
            const spiralMul = Math.max(0.15, Math.pow(cfg.negativeSpiralDecay, overSteps));
            working *= spiralMul;
            damperNotes.push(`同日连续扣分阻尼(×${Math.round(spiralMul * 100) / 100})`);
        }
        // 4) 单日累计最大扣分熔断保护
        const usedDrop = Math.max(0, Number(dailyNegativeDropUsed) || 0);
        const remainDrop = Math.max(0, cfg.dailyMaxDrop - usedDrop);
        if (working < 0 && Math.abs(working) > remainDrop) {
            working = -remainDrop;
            damperNotes.push(`单日扣分上限保护(日限-${cfg.dailyMaxDrop})`);
        }
    }
    else if (working > 0) {
        // 高位正向温和饱和：65 分以上升温放缓，让「亲密→思慕」更有含金量
        if (beforeScore >= 80) {
            working *= 0.6;
            damperNotes.push('高位升温平缓(×0.6)');
        }
        else if (beforeScore >= 60) {
            working *= 0.8;
            damperNotes.push('高位升温平缓(×0.8)');
        }
    }
    const afterScore = roundAffectionScore(beforeScore + working);
    const appliedDelta = Math.round((afterScore - beforeScore) * 10) / 10;
    const afterStage = resolveAffectionStage(afterScore);
    const damped = Math.abs(appliedDelta - Math.round(inputNum * 10) / 10) >= 0.1;
    return {
        rawDelta: Math.round(inputNum * 10) / 10,
        appliedDelta: Object.is(appliedDelta, -0) ? 0 : appliedDelta,
        beforeScore,
        afterScore,
        beforeStage,
        afterStage,
        stageChanged: beforeStage.key !== afterStage.key,
        damped,
        damperNotes,
    };
}
/**
 * 生成注入给对话模型的简短关系阶段与态度指引字符串。
 */
export function formatAffectionAttitudeLine(rawScore = 0, { locked = false, includeHint = true } = {}) {
    const score = roundAffectionScore(rawScore);
    const stage = resolveAffectionStage(score);
    const lockTag = locked ? '🔒' : '';
    const base = `好感:${score}【${stage.icon}${stage.label}${lockTag}】`;
    if (!includeHint)
        return `好感:${score}${lockTag}`;
    return `${base}（态度指引：${stage.promptHint}）`;
}
export function roundDimensionScore(val) {
    const n = Number(val);
    if (!Number.isFinite(n))
        return 0;
    const clamped = Math.min(100, Math.max(0, n));
    const rounded = Math.round(clamped * 10) / 10;
    return Object.is(rounded, -0) ? 0 : rounded;
}
/**
 * 结合好感度、信任度与亲密度判定复合关系姿态，让不同维度组合呈现差异化相处质感。
 */
export function resolveCompositeRelationshipProfile({ affinity = 0, trust = 0, intimacy = 0 } = {}) {
    const aff = roundAffectionScore(affinity);
    const tru = roundDimensionScore(trust);
    const intm = roundDimensionScore(intimacy);
    if (aff < 0) {
        return {
            key: 'wary',
            label: tru >= 35 ? '别扭疏离' : '戒备不喜',
            icon: '💢',
            hint: tru >= 35
                ? '虽然有点不爽但并非彻底不信任，会别扭嘴硬但保留底线'
                : '明显疏离防备，只做冷淡简短回应',
        };
    }
    if (aff >= 75 && tru >= 65 && intm >= 65) {
        return {
            key: 'soulmate',
            label: '灵魂搭子',
            icon: '💞',
            hint: '极度信赖与依赖，能说真心话、毫无保留地偏心护短',
        };
    }
    if (aff >= 75) {
        return { key: 'devoted', label: '专属偏爱', icon: '💗', hint: '满心偏爱且容易心软，格外包容主动' };
    }
    if (aff >= 45 && tru >= 50) {
        return {
            key: 'confidant',
            label: '信赖挚友',
            icon: '💜',
            hint: '既亲近又值得托付秘密，愿意深度倾诉和帮忙',
        };
    }
    if (aff >= 35 && tru < 25) {
        return {
            key: 'playmate',
            label: '热闹损友',
            icon: '😜',
            hint: '很爱玩梗接茬、气氛热络，但还没聊到交心的程度',
        };
    }
    if (aff >= 20 || intm >= 25) {
        return {
            key: 'companion',
            label: '熟络伙伴',
            icon: '😊',
            hint: '日常相处轻松自然，记得对方的常见习惯与梗',
        };
    }
    return { key: 'acquaintance', label: '初识群友', icon: '🙂', hint: '保持普通社交礼貌与观察距离' };
}
/**
 * 结合猫猫当前心情效价（valence -100..+100）计算互动倍率：低落时安慰雪中送炭放大正向，心情好时轻微冒犯更宽容。
 */
export function computeMoodMultiplier({ rawDelta = 0, moodValence = 0, enabled = true } = {}) {
    if (!enabled)
        return { multiplier: 1, note: '' };
    const d = Number(rawDelta) || 0;
    const v = Number(moodValence);
    if (!Number.isFinite(v) || Math.abs(d) < 0.05)
        return { multiplier: 1, note: '' };
    if (d > 0 && v <= -15)
        return { multiplier: 1.25, note: '心情低落被暖到(×1.25)' };
    if (d < 0 && v <= -20)
        return { multiplier: 1.15, note: '情绪低谷敏感(×1.15)' };
    if (d < 0 && v >= 25)
        return { multiplier: 0.85, note: '好心情缓冲(×0.85)' };
    return { multiplier: 1, note: '' };
}
/**
 * 同日高频正向刷屏防刷边际递减：同日前 4 次全额，5~8 次 0.6x，9 次及以上 0.3x。
 */
export function computeAntiSpamMultiplier({ rawDelta = 0, dailyPositiveCount = 0, enabled = true } = {}) {
    if (!enabled || (Number(rawDelta) || 0) <= 0)
        return { multiplier: 1, note: '' };
    const cnt = Math.max(0, Math.floor(Number(dailyPositiveCount) || 0));
    if (cnt >= 8)
        return { multiplier: 0.3, note: '同日高频互动边际递减(×0.3)' };
    if (cnt >= 4)
        return { multiplier: 0.6, note: '同日多次升温平缓(×0.6)' };
    return { multiplier: 1, note: '' };
}
/**
 * 跨天连续陪伴奖励：仅在跨入新自然日时触发一次，连续 3 / 7 / 14 天额外滋养亲密度。
 */
export function computeStreakBonus({ streakDays = 0, isNewDay = false } = {}) {
    if (!isNewDay)
        return 0;
    const s = Math.max(0, Math.floor(Number(streakDays) || 0));
    if (s >= 14)
        return 1.0;
    if (s >= 7)
        return 0.6;
    if (s >= 3)
        return 0.3;
    return 0;
}
/**
 * 长期不互动时间衰减：超过 graceDays 未互动时，好感与亲密温和向基线回落（信任度永不衰减，已锁定不衰减）。
 */
export function computeInactivityDecay({ affinity = 0, intimacy = 0, lastInteractionAt = 0, nowMs = Date.now(), locked = false, config = DEFAULT_AFFECTION_CONFIG, } = {}) {
    const cfg = normalizeAffectionConfig(config);
    const curAff = roundAffectionScore(affinity);
    const curInt = roundDimensionScore(intimacy);
    if (locked || !cfg.decayEnabled || !lastInteractionAt) {
        return {
            decayed: false,
            affinityDelta: 0,
            intimacyDelta: 0,
            afterAffinity: curAff,
            afterIntimacy: curInt,
            inactiveDays: 0,
        };
    }
    const elapsedMs = Math.max(0, (Number(nowMs) || Date.now()) - Number(lastInteractionAt));
    const inactiveDays = elapsedMs / (24 * 3600_000);
    if (inactiveDays <= cfg.decayGraceDays) {
        return {
            decayed: false,
            affinityDelta: 0,
            intimacyDelta: 0,
            afterAffinity: curAff,
            afterIntimacy: curInt,
            inactiveDays: Math.floor(inactiveDays),
        };
    }
    const decayDays = inactiveDays - cfg.decayGraceDays;
    const maxDrop = Math.round(decayDays * cfg.decayDailyRate * 10) / 10;
    const floor = Math.min(curAff, cfg.decayFloor);
    const afterAff = curAff > floor ? roundAffectionScore(Math.max(floor, curAff - maxDrop)) : curAff;
    const intFloor = Math.min(curInt, Math.max(10, cfg.decayFloor * 0.7));
    const afterInt = curInt > intFloor ? roundDimensionScore(Math.max(intFloor, curInt - maxDrop * 0.8)) : curInt;
    const affDelta = Math.round((afterAff - curAff) * 10) / 10;
    const intDelta = Math.round((afterInt - curInt) * 10) / 10;
    return {
        decayed: affDelta < 0 || intDelta < 0,
        affinityDelta: affDelta,
        intimacyDelta: intDelta,
        afterAffinity: afterAff,
        afterIntimacy: afterInt,
        inactiveDays: Math.floor(inactiveDays),
    };
}
/**
 * 解析带半衰期的短期情绪印记（如「刚被暖心夸奖」「有点小别扭」），强度衰减到 0.15 以下视为已消散。
 */
export function resolveActiveEmotionImprint(rawImprint, nowMs = Date.now()) {
    let obj = rawImprint;
    if (typeof rawImprint === 'string') {
        try {
            obj = JSON.parse(rawImprint);
        }
        catch {
            return null;
        }
    }
    if (!isRecord(obj) || !obj.label)
        return null;
    const createdAt = Number(obj.createdAt) || 0;
    const halfLifeHours = Math.max(1, Math.min(168, Number(obj.halfLifeHours) || 24));
    const initStrength = Math.min(1, Math.max(0.1, Number(obj.strength) || 0.8));
    if (!createdAt)
        return null;
    const elapsedHours = Math.max(0, ((Number(nowMs) || Date.now()) - createdAt) / 3600_000);
    const strength = Math.round(initStrength * Math.pow(0.5, elapsedHours / halfLifeHours) * 100) / 100;
    if (strength < 0.15)
        return null;
    return {
        tag: String(obj.tag || 'neutral'),
        label: String(obj.label || '').slice(0, 24),
        strength,
        halfLifeHours,
        createdAt,
    };
}
/**
 * 组装注入给对话模型的多维好感与关系姿态摘要（含三维分、复合姿态、活跃情绪印记与最新里程碑）。
 */
export function formatMultiDimAffectionPrompt({ affinity = 0, trust = 0, intimacy = 0, locked = false, imprint = null, milestones = [], streakDays = 0, includeHint = true, nowMs = Date.now(), } = {}) {
    const aff = roundAffectionScore(affinity);
    const tru = roundDimensionScore(trust);
    const intm = roundDimensionScore(intimacy);
    const stage = resolveAffectionStage(aff);
    const comp = resolveCompositeRelationshipProfile({ affinity: aff, trust: tru, intimacy: intm });
    const lockTag = locked ? '🔒' : '';
    const dimSeg = tru > 0 || intm > 0 ? ` 信任:${tru} 亲密:${intm}` : '';
    const streakSeg = Number(streakDays) >= 3 ? ` 连伴:${streakDays}天` : '';
    const activeImp = resolveActiveEmotionImprint(imprint, nowMs);
    const impSeg = activeImp ? ` · 近期印象:${activeImp.label}` : '';
    const lastMs = Array.isArray(milestones) && milestones.length > 0 ? milestones[milestones.length - 1] : null;
    const msSeg = isRecord(lastMs) && lastMs.text ? ` · 记忆点:${String(lastMs.text).slice(0, 22)}` : '';
    const base = `好感:${aff}${dimSeg}【${stage.icon}${stage.label}/${comp.label}${lockTag}${streakSeg}】${impSeg}${msSeg}`;
    if (!includeHint)
        return `好感:${aff}${dimSeg}${lockTag}${streakSeg}`;
    return `${base}（态度指引：${stage.promptHint}${comp.hint ? `；${comp.hint}` : ''}）`;
}
