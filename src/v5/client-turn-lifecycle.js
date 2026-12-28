import { fallbackChannel } from '../runtime-error-telemetry.js';
// A cancel handle belongs to one submission, even if a later turn reuses its conversation.
export function createTurnLifecycle({ turnState, archive, timeline, callClientLsRpc, fetchImpl }) {
    let phase = 'preparing';
    let target;
    let hook;
    let epoch = 0;
    function current() {
        return phase !== 'closed' && (!target || Boolean(archive.current()));
    }
    // Cancellation may still require archive cleanup, but must end all foreground output.
    function active() {
        return current() && phase !== 'stopping' && !turnState?.aborted;
    }
    function installHook() {
        if (!turnState || !target)
            return;
        const { endpoint, id } = target;
        const attempt = ++epoch;
        const cancel = async () => {
            if (!current() || attempt !== epoch || turnState.cancelClientLs !== cancel)
                return;
            if (phase !== 'sending' && phase !== 'accepted')
                return;
            phase = 'stopping';
            const canceled = turnState._canceledConvIds ??= new Set();
            if (canceled.has(id))
                return;
            canceled.add(id);
            try {
                await callClientLsRpc(endpoint, 'exa.language_server_pb.LanguageServerService/CancelCascadeInvocation', { cascadeId: id }, 5000, fetchImpl);
            }
            catch (cause) {
                fallbackChannel.publish('client-ls-runner:fallback:bindClientLsCancelHook.callClientLsRpc', cause);
            }
        };
        hook = cancel;
        turnState.cancelClientLs = cancel;
    }
    function bind(endpoint, id) {
        if (!id || phase === 'closed')
            return;
        if (target?.id === id && target.endpoint === endpoint)
            return;
        archive.bind(endpoint, id);
        target = { endpoint, id };
        installHook();
    }
    function submitted() {
        if (!active())
            throw Error('客户端回合已取消或被替换，停止提交');
        phase = 'sending';
        if (target)
            turnState?._canceledConvIds?.delete(target.id);
        installHook();
        if (timeline.sentAt)
            timeline.retryCount = (timeline.retryCount || 0) + 1;
        timeline.sentAt ??= Date.now();
    }
    function confirmed() {
        // A late acknowledgement must not restore a canceled attempt.
        if (!active() || phase !== 'sending')
            return;
        phase = 'accepted';
        timeline.confirmedAt = Date.now();
    }
    function detach() {
        epoch++;
        if (phase !== 'closed' && phase !== 'stopping')
            phase = 'preparing';
        if (turnState && hook && turnState.cancelClientLs === hook)
            turnState.cancelClientLs = null;
        target = undefined;
        hook = undefined;
    }
    function close() {
        phase = 'closed';
        detach();
    }
    return { bind, detach, submitted, confirmed, close, current, active, phase: () => phase };
}
