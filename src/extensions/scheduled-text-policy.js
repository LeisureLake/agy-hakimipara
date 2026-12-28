export const MAX_SCHEDULED_EXTENSIONS = 8;
export const EXT_SCHEDULER_ID_RE = /^[a-z][a-z0-9-]{1,39}$/;
export function normalizeSchedulerSettings(raw) {
    const allowed = Array.isArray(raw?.allowedExtensions)
        ? [
            ...new Set(raw.allowedExtensions.filter((id) => typeof id === 'string' && EXT_SCHEDULER_ID_RE.test(id))),
        ].slice(0, MAX_SCHEDULED_EXTENSIONS)
        : [];
    return {
        enabled: raw?.enabled === true,
        allowedExtensions: allowed,
    };
}
// Scheduler grants are install-level settings, not extension manifest claims.
export function scheduledTextAllowlist(cfg) {
    const settings = normalizeSchedulerSettings(cfg?.extensions?.scheduler);
    return settings.enabled ? settings.allowedExtensions : [];
}
// The same small bound applies before worker IPC and again at the send boundary.
export function sanitizeTickDeliveries(input) {
    if (!Array.isArray(input))
        return [];
    const item = input[0];
    if (!item ||
        typeof item !== 'object' ||
        Array.isArray(item) ||
        (item.target !== undefined && item.target !== 'owner_private') ||
        typeof item.text !== 'string' ||
        item.imagePath)
        return [];
    const text = item.text
        .slice(0, 500)
        .replace(/[\u0000-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/gu, ' ')
        .trim();
    if (!text)
        return [];
    const recordToHistory = item.recordToHistory === true;
    const historySummary = recordToHistory && typeof item.historySummary === 'string'
        ? item.historySummary
            .slice(0, 200)
            .replace(/[\u0000-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/gu, ' ')
            .trim()
        : '';
    return [
        {
            target: 'owner_private',
            text,
            ...(recordToHistory ? { recordToHistory: true } : {}),
            ...(historySummary ? { historySummary } : {}),
        },
    ];
}
