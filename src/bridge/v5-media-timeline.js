import { fallbackChannel } from '../runtime-error-telemetry.js';
import {} from './v5-media-contracts.js';
export function createMediaSession(ports) {
    const { canonicalV2Key, getSocialV2State } = ports;
    const selfSentMessageIds = new Map();
    function rememberSelfSentMessageId(key, messageId) {
        const idStr = messageId != null ? String(messageId).trim() : '';
        if (!key || !idStr)
            return;
        let list = selfSentMessageIds.get(key);
        if (!list) {
            list = [];
            selfSentMessageIds.set(key, list);
        }
        if (!list.includes(idStr)) {
            list.push(idStr);
            if (list.length > 200)
                list.splice(0, list.length - 200);
        }
    }
    function isSelfSentMessageId(key, messageId) {
        const idStr = messageId != null ? String(messageId).trim() : '';
        if (!key || !idStr)
            return false;
        const list = selfSentMessageIds.get(key);
        return Array.isArray(list) && list.includes(idStr);
    }
    function resolveTurnAwareMediaDelayMs(key, rawJitterMs) {
        const baseMs = Math.max(0, Math.round(Number(rawJitterMs) || 0));
        if (baseMs <= 0)
            return 0;
        try {
            const ck = typeof canonicalV2Key === 'function' ? canonicalV2Key(key) || key : key;
            const st = typeof getSocialV2State === 'function' ? getSocialV2State(ck) : null;
            const wakeTs = Math.max(Number(st?.wakeConfig?.lastWakeAt) || 0, Number(st?.lastWakeAt) || 0);
            if (wakeTs > 0) {
                const elapsed = Date.now() - wakeTs;
                if (elapsed >= 0 && elapsed < 90_000) {
                    return Math.max(0, baseMs - elapsed);
                }
            }
        }
        catch (cause) {
            fallbackChannel.publish('bridge.v2-media-and-voice-actions:fallback:resolveTurnAwareMediaDelayMs.canonicalV2Key', cause);
        }
        return baseMs;
    }
    const selfRefShownSessions = new Set();
    const genImageSendTimes = new Map();
    return {
        selfSentMessageIds,
        rememberSelfSentMessageId,
        isSelfSentMessageId,
        resolveTurnAwareMediaDelayMs,
        selfRefShownSessions,
        genImageSendTimes,
    };
}
export function registerMediaCleanup({ sessionRegistry }, { selfSentMessageIds, selfRefShownSessions, genImageSendTimes }, recentSpeakDedup) {
    sessionRegistry?.registerCleanupHooks?.({
        onCleanupKey: (cleanKey) => {
            let cleaned = 0;
            if (selfSentMessageIds.delete(cleanKey))
                cleaned += 1;
            if (selfRefShownSessions.delete(cleanKey))
                cleaned += 1;
            if (genImageSendTimes.delete(cleanKey))
                cleaned += 1;
            for (const dk of [...recentSpeakDedup.keys()]) {
                if (dk === cleanKey || dk.startsWith(`${cleanKey}::`) || dk.startsWith(`${cleanKey}|`)) {
                    recentSpeakDedup.delete(dk);
                    cleaned += 1;
                }
            }
            return cleaned;
        },
    });
}
