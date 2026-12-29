export function isDirectedWakeReason(reason) {
    return [
        'fact_check',
        'fact_check_auto',
        'private',
        'atMention',
        'nameMention',
        'poke',
        'direct',
        'idiom_analyze',
        'trpg_crit',
        'tabletop_host',
    ].includes(String(reason ?? '').split(':')[0]);
}
export { WAKE_PRIORITY, wakePriorityV2, recordCatchReplyParticipant, evaluateCatchReplyFollowup, isTimerWakeReason, capturePokeTrigger, executeControlledPokeBackV2, buildWakeCrossSessionMemoryBlock, buildOwnerProactiveOrAlarmPromptV2, trimOverBudgetWakePromptV2, } from '../v5/wake-scheduler-helpers.js';
