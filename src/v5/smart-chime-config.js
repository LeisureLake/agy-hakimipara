import { DEFAULT_LOCAL_ASR_ENDPOINT, DEFAULT_SMART_CHIME_CONFIG } from './group-defaults.js';
export { DEFAULT_LOCAL_ASR_ENDPOINT, DEFAULT_SMART_CHIME_CONFIG };
function isPlainObjSC(val) {
    return Boolean(val && typeof val === 'object' && !Array.isArray(val));
}
export function clampProbSC(val, fallback) {
    const n = Number(val);
    if (!Number.isFinite(n))
        return fallback;
    return Math.round(Math.min(1, Math.max(0, n)) * 1000) / 1000;
}
function clampIntSC(val, min, max, fallback) {
    const n = Number(val);
    if (!Number.isFinite(n))
        return fallback;
    return Math.min(max, Math.max(min, Math.round(n)));
}
export function normalizeSmartChimeConfig(raw = {}, base = DEFAULT_SMART_CHIME_CONFIG) {
    const b = isPlainObjSC(base)
        ? { ...DEFAULT_SMART_CHIME_CONFIG, ...base }
        : { ...DEFAULT_SMART_CHIME_CONFIG };
    const r = isPlainObjSC(raw) ? raw : {};
    const endpointRaw = typeof r.asrEndpoint === 'string' ? r.asrEndpoint.trim() : '';
    const modelRaw = typeof r.asrModel === 'string' ? r.asrModel.trim() : '';
    return {
        autoAsrEnabled: r.autoAsrEnabled !== undefined ? r.autoAsrEnabled !== false : b.autoAsrEnabled !== false,
        asrEndpoint: (endpointRaw || b.asrEndpoint || DEFAULT_LOCAL_ASR_ENDPOINT).slice(0, 300),
        asrModel: (modelRaw || b.asrModel || DEFAULT_SMART_CHIME_CONFIG.asrModel).slice(0, 160),
        asrTimeoutMs: clampIntSC(r.asrTimeoutMs ?? b.asrTimeoutMs, 2000, 60000, DEFAULT_SMART_CHIME_CONFIG.asrTimeoutMs),
        chimeProbability: clampProbSC(r.chimeProbability ?? b.chimeProbability, DEFAULT_SMART_CHIME_CONFIG.chimeProbability),
        topicRelevanceThreshold: clampProbSC(r.topicRelevanceThreshold ?? b.topicRelevanceThreshold, DEFAULT_SMART_CHIME_CONFIG.topicRelevanceThreshold),
        privateAutoVoiceProb: clampProbSC(r.privateAutoVoiceProb ?? b.privateAutoVoiceProb, DEFAULT_SMART_CHIME_CONFIG.privateAutoVoiceProb),
        groupAutoVoiceProb: clampProbSC(r.groupAutoVoiceProb ?? b.groupAutoVoiceProb, DEFAULT_SMART_CHIME_CONFIG.groupAutoVoiceProb),
        privateAutoStickerProb: clampProbSC(r.privateAutoStickerProb ?? b.privateAutoStickerProb, DEFAULT_SMART_CHIME_CONFIG.privateAutoStickerProb),
        groupAutoStickerProb: clampProbSC(r.groupAutoStickerProb ?? b.groupAutoStickerProb, DEFAULT_SMART_CHIME_CONFIG.groupAutoStickerProb),
        chimeCooldownSec: clampIntSC(r.chimeCooldownSec ?? b.chimeCooldownSec, 0, 3600, DEFAULT_SMART_CHIME_CONFIG.chimeCooldownSec),
        nonOwnerHourlyCap: clampIntSC(r.nonOwnerHourlyCap ?? b.nonOwnerHourlyCap, 0, 500, DEFAULT_SMART_CHIME_CONFIG.nonOwnerHourlyCap),
        streakMaxReplies: clampIntSC(r.streakMaxReplies ?? b.streakMaxReplies, 0, 50, DEFAULT_SMART_CHIME_CONFIG.streakMaxReplies),
        streakWindowSec: clampIntSC(r.streakWindowSec ?? b.streakWindowSec, 10, 3600, DEFAULT_SMART_CHIME_CONFIG.streakWindowSec),
        burstMaxReplies: clampIntSC(r.burstMaxReplies ?? b.burstMaxReplies, 0, 200, DEFAULT_SMART_CHIME_CONFIG.burstMaxReplies),
        burstWindowSec: clampIntSC(r.burstWindowSec ?? b.burstWindowSec, 10, 3600, DEFAULT_SMART_CHIME_CONFIG.burstWindowSec),
        noOwnerStreakBrake: clampIntSC(r.noOwnerStreakBrake ?? b.noOwnerStreakBrake, 0, 200, DEFAULT_SMART_CHIME_CONFIG.noOwnerStreakBrake),
        noOwnerBrakeWindowSec: clampIntSC(r.noOwnerBrakeWindowSec ?? b.noOwnerBrakeWindowSec, 0, 86400, DEFAULT_SMART_CHIME_CONFIG.noOwnerBrakeWindowSec),
        followUpWindowSec: clampIntSC(r.followUpWindowSec ?? b.followUpWindowSec, 0, 600, DEFAULT_SMART_CHIME_CONFIG.followUpWindowSec),
        followUpCooldownSec: clampIntSC(r.followUpCooldownSec ?? b.followUpCooldownSec, 0, 60, DEFAULT_SMART_CHIME_CONFIG.followUpCooldownSec),
        followUpBoostProb: clampProbSC(r.followUpBoostProb ?? b.followUpBoostProb, DEFAULT_SMART_CHIME_CONFIG.followUpBoostProb),
        followUpRelevanceDiscount: clampProbSC(r.followUpRelevanceDiscount ?? b.followUpRelevanceDiscount, DEFAULT_SMART_CHIME_CONFIG.followUpRelevanceDiscount),
        autoVoiceMaxChars: clampIntSC(r.autoVoiceMaxChars ?? b.autoVoiceMaxChars, 5, 300, DEFAULT_SMART_CHIME_CONFIG.autoVoiceMaxChars),
        autoVoiceTimeoutMs: clampIntSC(r.autoVoiceTimeoutMs ?? b.autoVoiceTimeoutMs, 500, 20000, DEFAULT_SMART_CHIME_CONFIG.autoVoiceTimeoutMs),
        nightQuietStartHour: clampIntSC(r.nightQuietStartHour ?? b.nightQuietStartHour, 0, 24, DEFAULT_SMART_CHIME_CONFIG.nightQuietStartHour),
        nightQuietEndHour: clampIntSC(r.nightQuietEndHour ?? b.nightQuietEndHour, 0, 24, DEFAULT_SMART_CHIME_CONFIG.nightQuietEndHour),
    };
}
