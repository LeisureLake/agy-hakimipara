// Extension exceptions can embed both private text and the per-wake token.
// Use the same diagnostic before worker IPC and in the bridge's error history.
export const REPLY_DELIVERY_ERROR = '回复送达回调失败，已隐藏异常详情';
export const validDeliveryRequest = (value) => typeof value === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value);
const usesDelivery = (hooks) => hooks?.onMessage && hooks.onBeforeWake && hooks.onAfterReply && hooks.onReplyDelivered;
export function replyCommandContext(ctx, hooks) {
    const { verifiedOwnerInput, ...base } = ctx || {};
    if (usesDelivery(hooks))
        base.verifiedOwnerInput = verifiedOwnerInput === true;
    return base;
}
export function verifiedOwnerInput(ctx, source) {
    const age = Date.now() - source?.receivedAt;
    return (ctx.kind === 'private' &&
        ctx.isOwner === true &&
        ctx.sessionKey === 'qq:private:' + ctx.userId &&
        String(ctx.id) === String(ctx.userId) &&
        /^[1-9]\d{4,12}$/.test(String(ctx.userId)) &&
        /^-?[1-9]\d*$/.test(String(source?.messageId)) &&
        age >= 0 &&
        age < 60_000 &&
        source.current?.() === true);
}
export function replyHookContext(name, ctx, hooks) {
    if (name !== 'onBeforeWake' || !ctx)
        return ctx;
    const { replyDeliveryAvailable, ...base } = ctx;
    if (usesDelivery(hooks)) {
        base.replyDeliveryAvailable = replyDeliveryAvailable === true;
    }
    return base;
}
// An owner message, its next wake, and the delivery must run in the same
// generation. Never keep a transcript or expose a OneBot message ID to hooks.
export function createReplySubscriptions({ registry, disabledIds, dispatch }) {
    let current = null;
    let epoch = 0;
    const reset = (scope) => {
        if (typeof scope === 'string' && scope && current && current.key !== scope) {
            return epoch;
        }
        if (scope &&
            typeof scope === 'object' &&
            scope.admitEpoch != null &&
            current &&
            scope.admitEpoch < current.epoch) {
            return epoch;
        }
        current = null;
        return ++epoch;
    };
    const active = (rec) => rec?.enabled && !rec.loadFailed && !disabledIds.has(rec.id) && usesDelivery(rec.hooks);
    function incoming(ctx, source, { admitEpoch } = {}) {
        const isVerifiedOwner = verifiedOwnerInput(ctx, source);
        if (!isVerifiedOwner && admitEpoch != null && current && admitEpoch < current.epoch) {
            return;
        }
        const nextEpoch = reset();
        if (!isVerifiedOwner)
            return;
        current = {
            key: ctx.sessionKey,
            id: String(source.messageId),
            at: source.receivedAt,
            connected: source.current,
            epoch: nextEpoch,
        };
    }
    function wake(ctx, source) {
        const input = current;
        reset();
        if (!input ||
            !('id' in input) ||
            !input.id ||
            ctx.isOwnerSession !== true ||
            ctx.unreadCount !== 1 ||
            !['private', 'bootstrap'].includes(ctx.reason) ||
            input.key !== ctx.sessionKey ||
            String(source?.messageId) !== input.id ||
            source?.receivedAt !== input.at ||
            Date.now() < input.at ||
            Date.now() - input.at >= 60_000)
            return null;
        const generation = { key: input.key, epoch: input.epoch };
        const subscribers = new Map();
        current = generation;
        const valid = () => current === generation &&
            Date.now() >= input.at &&
            Date.now() - input.at < 600_000 &&
            input.connected?.() === true;
        if (!valid())
            return null;
        let consumed = false;
        return {
            request(id, token) {
                const rec = registry.get(id);
                if (valid() && rec && active(rec) && validDeliveryRequest(token))
                    subscribers.set(id, { rec, token });
            },
            get deliver() {
                if (!valid() || !subscribers.size)
                    return undefined;
                return async (messages) => {
                    if (consumed || !valid())
                        return;
                    consumed = true;
                    for (const [id, { rec, token }] of subscribers) {
                        if (!valid())
                            return;
                        if (registry.get(id) !== rec || !active(rec))
                            continue;
                        await dispatch('onReplyDelivered', {
                            sessionKey: input.key,
                            replyDelivery: token,
                            messages: [...messages],
                        }, new Set([id]), null);
                    }
                };
            },
        };
    }
    return { incoming, wake, reset };
}
