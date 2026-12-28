import { fallbackChannel } from './runtime-error-telemetry.js';
export function applyAffectionMood(companion, result, friendly) {
    const delta = Number(result?.appliedDelta);
    if (!Number.isFinite(delta) || !delta || result?.ok === false || (delta < 0 && friendly))
        return;
    try {
        companion?.nudgeMood?.({
            dValence: delta > 0 ? Math.min(10, delta * 2) : Math.max(-14, delta * 2.5),
            dArousal: delta > 0 ? 3 : 4,
            reason: (result.nickname || '群友') + (delta > 0 ? '聊得开心' : '惹猫猫不爽'),
            source: 'qq',
        });
    }
    catch (cause) {
        /* A mood update must not invalidate an already committed score. */
        fallbackChannel.publish('affection-mood:fallback:applyAffectionMood.nudgeMood', cause);
    }
}
export function applyFastAffection(sqliteMemory, companionState, fastEnv, groupId, tgtUserId, tgtNick) {
    const applied = sqliteMemory.applyAffectionDelta({
        groupId,
        userId: tgtUserId,
        nickname: tgtNick,
        delta: fastEnv.affectionDelta !== undefined ? fastEnv.affectionDelta : 0,
        trustDelta: fastEnv.affectionTrustDelta,
        intimacyDelta: fastEnv.affectionIntimacyDelta,
        reason: String(fastEnv.affectionReason || '极速单轮互动好感动态评估').slice(0, 100),
        isFriendlyBanter: Boolean(fastEnv.affectionFriendlyBanter),
        source: 'llm_turn',
    });
    applyAffectionMood(companionState, applied, fastEnv.affectionFriendlyBanter);
}
