// Records are replaced on plugin reload. Retain no context, payloads or errors.
const health = new WeakMap();
const cooldownMs = 60_000;
export function tickHealth(record) {
    const stats = health.get(record);
    return stats ? { ...stats } : null;
}
export function eligibleTicks(registry, selected, now = Date.now()) {
    const allowed = new Set();
    for (const id of selected || []) {
        const stats = health.get(registry.get(id));
        if (stats && stats.retryAt > now)
            stats.skipped++;
        else
            allowed.add(id);
    }
    return allowed;
}
export function recordTick(record, success, now = Date.now()) {
    if (!record)
        return;
    const stats = health.get(record) || { failures: 0, retryAt: 0, skipped: 0, runs: 0 };
    stats.runs++;
    stats.failures = success ? 0 : stats.failures + 1;
    stats.retryAt = stats.failures >= 3 ? now + cooldownMs : 0;
    health.set(record, stats);
}
