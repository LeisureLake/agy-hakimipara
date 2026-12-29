import { allowsBackground } from '../v5/lite-runtime-mode.js';
import { fallbackChannel } from '../runtime-error-telemetry.js';
import { sanitizeTickDeliveries, scheduledTextAllowlist } from './scheduled-text-policy.js';
const HOUR = 3600_000;
const DAY = 24 * HOUR;
export function createExtensionScheduler({ extensionManager, getCfg, getSocialV2, isOwnerQqSessionKey, allowed, isSessionAllowedInCurrentMode, hasKnownTokenFragment, sendToQQ, recordExtensionHistoryV2 = null, appendActivity = null, log = () => { }, nowFn = () => Date.now(), intervalMs = 60_000, initialDelayMs = 15_000, }) {
    let busy = false;
    let started = false;
    let generation = 0;
    let first;
    let timer;
    let deliveries = [];
    function currentOwner(cfg) {
        const id = String(cfg?.ownerQQ ?? '').trim();
        if (!/^[1-9][0-9]{0,14}$/.test(id))
            return '';
        const key = `qq:private:${id}`;
        return isOwnerQqSessionKey(key) === true &&
            allowed('private', id, cfg, 'qq') === true &&
            isSessionAllowedInCurrentMode(key) === true &&
            getSocialV2()?.paused !== true
            ? key
            : '';
    }
    async function runTick() {
        if (busy)
            return 0;
        busy = true;
        const epoch = generation;
        try {
            try {
                await extensionManager.syncQuotaSense?.({ maxAgeMs: 110_000 });
            }
            catch (cause) {
                fallbackChannel.publish('extensions.scheduler:fallback:runTick.syncQuotaSense', cause);
            }
            const cfg = getCfg();
            const tickAllowlist = scheduledTextAllowlist(cfg);
            if (!tickAllowlist.length)
                return 0;
            const owner = currentOwner(cfg);
            if (!owner || !(await extensionManager.hasHook('onTick', { tickAllowlist })))
                return 0;
            if (epoch !== generation || currentOwner(getCfg()) !== owner)
                return 0;
            const stillAllowed = scheduledTextAllowlist(getCfg());
            const selected = tickAllowlist.filter((id) => stillAllowed.includes(id));
            if (!selected.length)
                return 0;
            // Extensions do not need the owner's QQ number or conversation key.
            const nowMs = nowFn();
            const out = await extensionManager.runHook('onTick', {
                nowMs,
                minuteKey: new Date(nowMs).toISOString().slice(0, 16),
            }, { tickAllowlist: selected });
            let sent = 0;
            const seen = new Set();
            for (const item of Array.isArray(out?.deliveries) ? out.deliveries.slice(0, 2) : []) {
                const id = item?.extensionId;
                if (!selected.includes(id) || seen.has(id))
                    continue;
                seen.add(id);
                const [safe] = sanitizeTickDeliveries([item]);
                if (!safe ||
                    hasKnownTokenFragment(safe.text) ||
                    (safe.historySummary && hasKnownTokenFragment(safe.historySummary)))
                    continue;
                // Checked twice, including at actual transport dispatch after queuing.
                const checkCurrentTarget = () => {
                    const liveCfg = getCfg();
                    return (epoch === generation &&
                        scheduledTextAllowlist(liveCfg).includes(id) &&
                        extensionManager.canRunTick(id) === true &&
                        currentOwner(liveCfg) === owner);
                };
                if (!checkCurrentTarget() ||
                    !(await extensionManager.hasHook('onTick', { tickAllowlist: [id] })) ||
                    !checkCurrentTarget())
                    continue;
                const sendStamp = nowFn();
                deliveries = deliveries.filter((ts) => sendStamp - ts < DAY);
                if (deliveries.length >= 6 || deliveries.filter((ts) => sendStamp - ts < HOUR).length >= 2)
                    break;
                // Count attempts, not acknowledgments: a failed network call may have sent.
                deliveries.push(sendStamp);
                try {
                    if (await sendToQQ(owner, '', {
                        ai: false,
                        checkCurrentTarget,
                        segments: [{ type: 'text', data: { text: safe.text } }],
                    })) {
                        sent++;
                        recordTickDelivery(recordExtensionHistoryV2, owner, id, safe);
                        appendActivity?.(`${owner} [ext:${id}:tick] 定时主动投递：${(safe.historySummary || safe.text).slice(0, 60)}`);
                    }
                }
                catch {
                    log('[extensions:scheduler] 定时消息投递未确认');
                }
            }
            return sent;
        }
        catch {
            log('[extensions:scheduler] 定时扩展处理失败');
            return 0;
        }
        finally {
            busy = false;
        }
    }
    function stop() {
        started = false;
        generation++;
        clearTimeout(first);
        clearInterval(timer);
    }
    function start() {
        if (started)
            return;
        started = true;
        first = setTimeout(() => {
            if (started)
                void runTick();
        }, initialDelayMs);
        timer = setInterval(() => {
            if (started)
                void runTick();
        }, intervalMs);
        first.unref?.();
        timer.unref?.();
    }
    return { runTick, start, stop };
}
export function startBridgeExtensionScheduler(opts) {
    const scheduler = createExtensionScheduler(opts);
    if (allowsBackground())
        scheduler.start();
    return scheduler;
}
function recordTickDelivery(recordExtensionHistoryV2, owner, id, safe) {
    if (safe.recordToHistory === true && typeof recordExtensionHistoryV2 === 'function') {
        recordExtensionHistoryV2(owner, {
            userMessage: null,
            replies: [
                {
                    extensionId: id,
                    reply: safe.text,
                    ...(safe.historySummary ? { historySummary: safe.historySummary } : {}),
                },
            ],
        });
    }
}
