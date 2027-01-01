export function wakeDecision(mode, paused, enabled, reason) {
    if (mode !== 'reserved2' || paused || !enabled)
        return 'skip';
    return ['proactiveCheck', 'ownerEventAlarm', 'ownerMorningAlarm'].includes(reason) ? 'check-target' : 'allow';
}
export function wakeDeliveryDecision(result) {
    if (result && (result.ok === false || result.skipped === true))
        return 'rollback';
    return result && result.queued === true ? 'queued' : 'accepted';
}
export function wakeSettlementDecision(outcome) {
    if (outcome.privateChat)
        return 'private';
    if (outcome.deliveryUnknown || outcome.fastSilentPreBlocked || outcome.hadExplicitWakeConfig || outcome.hadExplicitMarkRead)
        return 'explicit';
    if (outcome.sendToolSucceeded && !outcome.preSleepWaitEnabled)
        return 'acknowledge';
    return 'missing-config';
}
