import { isPrivateSessionKey } from './platform-key.js';
const fields = ['maxSendPerMinute', 'maxSendPerHour', 'burstMaxMessages', 'maxMessageChars'];
export function normalizeOwnerSendLimits(raw) {
    const limits = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.enabled === false)
        return limits;
    for (const field of fields) {
        const value = raw[field];
        if (typeof value !== 'number' && !(typeof value === 'string' && /^\d+$/.test(value.trim())))
            continue;
        const n = Number(value);
        const min = field.startsWith('maxSendPer') ? 0 : 1;
        if (Number.isSafeInteger(n) && n >= min)
            limits[field] = n;
    }
    return limits;
}
export function sessionSendConfig(cfg, key, isOwnerChatSessionKey) {
    const send = cfg?.socialV2?.send ?? {};
    if (!send.ownerPrivateOverride || !isPrivateSessionKey(key) || isOwnerChatSessionKey?.(key) !== true)
        return send;
    return { ...send, ...normalizeOwnerSendLimits(send.ownerPrivateOverride) };
}
