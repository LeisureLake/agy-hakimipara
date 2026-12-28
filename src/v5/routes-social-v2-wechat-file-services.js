import { validateRouteSessionTarget } from '../platform-key.js';
import { recordReplySuccess } from '../reply-completion.js';
export function reserveGroupImageQuotaSync(ctx, kind, id, key, hasAt = false) {
    if (kind !== 'group')
        return { allowed: true, committed: false, reservation: null };
    if (hasAt) {
        const preAt = ctx.botPermissions.evaluate({
            action: 'atMention',
            actorRole: 'autonomous',
            groupId: String(id),
            sessionKey: key,
            atCount: 1,
            commit: false,
        });
        if (!preAt.allowed)
            return { allowed: false, reason: preAt.reason, committed: false, reservation: null };
    }
    const pImg = ctx.botPermissions.evaluate({
        action: 'sendImage',
        actorRole: 'autonomous',
        groupId: String(id),
        sessionKey: key,
        commit: true,
    });
    if (!pImg.allowed)
        return { allowed: false, reason: pImg.reason, committed: false, reservation: null };
    if (hasAt)
        ctx.botPermissions.evaluate({
            action: 'atMention',
            actorRole: 'autonomous',
            groupId: String(id),
            sessionKey: key,
            atCount: 1,
            commit: true,
        });
    return { allowed: true, committed: true, reservation: pImg.reservation || null };
}
