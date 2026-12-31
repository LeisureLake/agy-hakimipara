import path from 'node:path';
import { bindExtensionGroupContext, dispatchExtensionHook, input, isPlainObject, sanitizeExtensionHistoryText, sanitizeSetupGuide, wakeInput, withTimeout, } from '../extensions/loader-helpers.js';
import { replyCommandContext, verifiedOwnerInput } from '../extensions/reply-subscriptions.js';
import { runObservation } from '../plugin-host.js';
import { createExtensionVoiceDeliveryTicket } from './delivery-guards.js';
import { ACTION_TIMEOUT_MS, HOOK_TIMEOUT_MS, noSource, reason } from './extension-common.js';
export function createObservations(base) {
    const { log, useSandbox, groupReaders, sandboxHost, disabledIds, registry, lifecycle, getConfig } = base;
    const observers = new Map();
    const busyObservers = new WeakSet();
    const observation = { queued: 0, active: 0, completed: 0, dropped: 0, timeouts: 0, errors: 0 };
    const waits = new Map();
    function discardObservations(id) {
        const lane = observers.get(id);
        if (!lane)
            return;
        observers.delete(id);
        if (lane.timer)
            clearImmediate(lane.timer);
        observation.dropped += lane.queue.length;
        observation.queued -= lane.queue.length;
        lane.queue.length = 0;
    }
    function scheduleObservation(rec, lane) {
        if (lane.running || lane.timer || !lane.queue.length || observers.get(rec.id) !== lane)
            return;
        lane.timer = setImmediate(async () => {
            lane.timer = null;
            if (lifecycle.closed || registry.get(rec.id) !== rec || disabledIds.has(rec.id)) {
                discardObservations(rec.id);
                return;
            }
            const ctx = lane.queue.shift();
            if (!ctx)
                return;
            observation.queued--;
            observation.active++;
            lane.running = true;
            try {
                const config = getConfig(rec.id, { maskSecrets: false });
                const observer = rec.hooks.onMessageObserved;
                const status = sandboxHost
                    ? await sandboxHost.observeMessage(rec.id, ctx, config)
                    : typeof observer === 'function'
                        ? await runObservation(busyObservers, observer, {
                            ...bindExtensionGroupContext(ctx, groupReaders),
                            config,
                            getConfig: () => ({ ...config }),
                            log,
                        })
                        : 'busy';
                if (status === 'done') {
                    observation.completed++;
                    rec.hitCount++;
                }
                else if (status === 'timeout') {
                    observation.timeouts++;
                    rec.errorCount++;
                }
                else
                    observation.dropped++;
            }
            catch {
                observation.errors++;
                rec.errorCount++;
            }
            finally {
                lane.running = false;
                observation.active--;
                scheduleObservation(rec, lane);
            }
        });
    }
    function enqueueObservations(ctx) {
        if (lifecycle.closed)
            return;
        for (const rec of registry.values()) {
            if ((useSandbox && !rec.observeMessages) ||
                !rec.hooks?.onMessageObserved ||
                rec.loadFailed ||
                disabledIds.has(rec.id))
                continue;
            let lane = observers.get(rec.id);
            if (!lane) {
                lane = { running: false, timer: null, queue: [] };
                observers.set(rec.id, lane);
            }
            if (lane.queue.length >= 32 ||
                observation.queued + observation.active >= 128 ||
                (ctx.text?.length || 0) + (ctx.rawText?.length || 0) > 32768) {
                observation.dropped++;
                continue;
            }
            lane.queue.push({ ...ctx });
            observation.queued++;
            scheduleObservation(rec, lane);
        }
    }
    async function trackWait(stage, fn) {
        const start = performance.now();
        try {
            return await fn();
        }
        finally {
            const rows = waits.get(stage) || [];
            if (rows.length === 128)
                rows.shift();
            rows.push(performance.now() - start);
            waits.set(stage, rows);
        }
    }
    function chatDiagnostics() {
        const stages = [];
        for (const [name, rows] of waits) {
            const sorted = [...rows].sort((a, b) => a - b);
            const read = (p) => Number((sorted[Math.ceil(p * sorted.length) - 1] ?? 0).toFixed(2));
            stages.push({ name, count: rows.length, p50: read(0.5), p95: read(0.95) });
        }
        return { ...observation, stages };
    }
    return { observers, discardObservations, enqueueObservations, trackWait, chatDiagnostics };
}
export function createExtensionActions(base) {
    const { stateDir, quotaSyncFn, log, resolvedSandboxHome, sandboxHost, disabledIds, registry, waitForPlugin, getConfig, } = base;
    async function maybeSyncQuotaSense({ force = false, maxAgeMs = 60_000 } = {}) {
        if (!stateDir || typeof quotaSyncFn !== 'function')
            return null;
        const qRec = registry.get('quota-sense');
        if (!qRec || qRec.loadFailed || disabledIds.has('quota-sense') || !qRec.enabled)
            return null;
        try {
            return await quotaSyncFn({
                stateDir: path.resolve(String(stateDir)),
                sandboxHomeDir: resolvedSandboxHome,
                force,
                maxAgeMs,
            });
        }
        catch {
            return null;
        }
    }
    function resolveAction(id, actionId) {
        const clean = String(id || '').trim();
        const actKey = String(actionId || '').trim();
        const rec = registry.get(clean);
        if (!rec)
            return { ok: false, status: 404, error: '扩展不存在' };
        if (disabledIds.has(clean) || !rec.enabled)
            return { ok: false, status: 403, error: '扩展已停用，请先启用后再试' };
        if (rec.loadFailed)
            return { ok: false, status: 400, error: '扩展加载失败，无法执行调试动作' };
        const action = rec.actions?.[actKey];
        if (!action) {
            return { ok: false, status: 404, error: `未知调试动作: ${actKey}` };
        }
        return { rec, action, clean, actKey };
    }
    async function runAction(id, actionId, payload = {}, current) {
        await waitForPlugin(id);
        if (current && !current())
            return { ok: false, status: 409, error: '插件已换代' };
        const resolved = resolveAction(id, actionId);
        if (!resolved.rec)
            return { ok: false, status: resolved.status, error: resolved.error };
        const { rec, action, clean, actKey } = resolved;
        if (clean === 'quota-sense') {
            await maybeSyncQuotaSense({ force: actKey === 'refreshNow', maxAgeMs: 30_000 });
        }
        const startedAt = Date.now();
        const cfg = getConfig(clean, { maskSecrets: false });
        const actionBudget = Math.max(3000, Math.min(current ? 3000 : 180_000, Number(action.timeoutMs) || ACTION_TIMEOUT_MS));
        if (sandboxHost) {
            try {
                const res = await sandboxHost.runAction(clean, actKey, {
                    config: cfg,
                    payload: isPlainObject(payload) ? payload : {},
                    timeoutMs: actionBudget,
                });
                if (!res?.ok) {
                    const msg = String(res?.error || '调试动作执行失败').slice(0, 200);
                    if ((res?.status || 500) >= 500) {
                        rec.errorCount = (rec.errorCount || 0) + 1;
                        rec.lastError = msg;
                    }
                    return {
                        ok: false,
                        status: res?.status || 500,
                        id: clean,
                        action: actKey,
                        error: msg,
                        elapsedMs: Date.now() - startedAt,
                    };
                }
                rec.hitCount = (rec.hitCount || 0) + 1;
                return {
                    ok: true,
                    id: clean,
                    action: actKey,
                    result: res.result === undefined ? null : res.result,
                    elapsedMs: Date.now() - startedAt,
                };
            }
            catch (err) {
                const msg = String(reason(err)).slice(0, 200);
                rec.errorCount = (rec.errorCount || 0) + 1;
                rec.lastError = msg;
                log(`[extensions] 沙箱动作 ${actKey} 执行异常 (${clean}): ${msg}`);
                return {
                    ok: false,
                    status: 500,
                    id: clean,
                    action: actKey,
                    error: msg,
                    elapsedMs: Date.now() - startedAt,
                };
            }
        }
        try {
            if (!action.run)
                throw new Error(actKey);
            const result = await withTimeout(action.run({
                config: cfg,
                payload: isPlainObject(payload) ? payload : {},
                extensionDir: rec.dirPath || '',
                log,
            }), actionBudget, `ext:${clean}:action:${actKey}`);
            rec.hitCount = (rec.hitCount || 0) + 1;
            return {
                ok: true,
                id: clean,
                action: actKey,
                result: result === undefined ? null : result,
                elapsedMs: Date.now() - startedAt,
            };
        }
        catch (err) {
            const msg = String(reason(err)).slice(0, 200);
            rec.errorCount = (rec.errorCount || 0) + 1;
            rec.lastError = msg;
            log(`[extensions] 动作 ${actKey} 执行异常 (${clean}): ${msg}`);
            return {
                ok: false,
                status: 500,
                id: clean,
                action: actKey,
                error: msg,
                elapsedMs: Date.now() - startedAt,
            };
        }
    }
    return { maybeSyncQuotaSense, runAction, ...createCommandPreview(base, maybeSyncQuotaSense) };
}
function createCommandPreview(base, maybeSyncQuotaSense) {
    const { log, sandboxHost, disabledIds, registry, waitForPlugin, getConfig } = base;
    async function getSetupGuide(id) {
        await waitForPlugin(id);
        const clean = String(id || '').trim();
        const rec = registry.get(clean);
        if (!rec)
            return { ok: false, status: 404, error: '扩展不存在' };
        if (disabledIds.has(clean) || !rec.enabled) {
            return { ok: false, status: 403, error: '扩展已停用，请先启用后再查看安装引导' };
        }
        if (rec.loadFailed) {
            return { ok: false, status: 400, error: '扩展加载失败，无法获取安装引导' };
        }
        if (!rec.hasSetupGuide) {
            return { ok: true, id: clean, hasSetupGuide: false, guide: null };
        }
        if (clean === 'quota-sense') {
            await maybeSyncQuotaSense({ force: false, maxAgeMs: 60_000 });
        }
        const cfg = getConfig(clean, { maskSecrets: false });
        if (sandboxHost) {
            try {
                const res = await sandboxHost.getSetupGuide(clean, {
                    config: cfg,
                    timeoutMs: ACTION_TIMEOUT_MS,
                });
                if (!res?.ok) {
                    return {
                        ok: false,
                        status: res?.status || 500,
                        id: clean,
                        error: String(res?.error || '读取初始化引导失败').slice(0, 200),
                    };
                }
                const guide = sanitizeSetupGuide(res.guide);
                return { ok: true, id: clean, hasSetupGuide: Boolean(guide), guide };
            }
            catch (err) {
                return {
                    ok: false,
                    status: 500,
                    id: clean,
                    error: String(reason(err)).slice(0, 200),
                };
            }
        }
        try {
            if (!rec.setupGuide)
                throw new Error(clean);
            const rawGuide = await withTimeout(rec.setupGuide({ config: cfg, extensionDir: rec.dirPath || '', log }), ACTION_TIMEOUT_MS, `ext:${clean}:setupGuide`);
            const guide = sanitizeSetupGuide(rawGuide);
            return { ok: true, id: clean, hasSetupGuide: Boolean(guide), guide };
        }
        catch (err) {
            return {
                ok: false,
                status: 500,
                id: clean,
                error: String(reason(err)).slice(0, 200),
            };
        }
    }
    return { getSetupGuide, testCommand: createCommandTest(base) };
}
function createCommandTest(base) {
    const { groupReaders, sandboxHost, disabledIds, registry, waitForPlugin, getConfig, getMenuCatalog } = base;
    async function testCommand(id, rawText, ctx = {}) {
        ctx = { ...ctx, verifiedOwnerInput: false };
        await waitForPlugin(id);
        const clean = String(id || '').trim();
        const rec = registry.get(clean);
        if (!rec)
            return { ok: false, status: 404, error: '扩展不存在' };
        if (disabledIds.has(clean) || !rec.enabled)
            return { ok: false, status: 403, error: '扩展已停用，无法试跑命令' };
        if (rec.loadFailed)
            return { ok: false, status: 400, error: '扩展加载失败，无法试跑命令' };
        const raw = String(rawText ?? '').trim();
        if (!raw.startsWith('/'))
            return { ok: false, status: 400, error: '测试指令必须以 / 开头' };
        const [cmdToken = '', ...restParts] = raw.split(/\s+/);
        if (!rec.commands?.[cmdToken]) {
            return { ok: false, status: 404, error: `扩展 ${clean} 未注册命令 ${cmdToken}` };
        }
        const startedAt = Date.now();
        const cfg = getConfig(clean, { maskSecrets: false });
        const menuCatalog = rec.needsMenuCatalog ? getMenuCatalog() : null;
        if (sandboxHost) {
            try {
                const res = await sandboxHost.testCommand(clean, raw, {
                    ctx,
                    config: cfg,
                    menuCatalog,
                    timeoutMs: HOOK_TIMEOUT_MS,
                });
                if (!res?.ok) {
                    const msg = String(res?.error || '试跑失败').slice(0, 200);
                    if ((res?.status || 500) >= 500) {
                        rec.errorCount = (rec.errorCount || 0) + 1;
                        rec.lastError = msg;
                    }
                    return {
                        ok: false,
                        status: res?.status || 500,
                        extensionId: clean,
                        command: cmdToken,
                        handled: false,
                        error: msg,
                        elapsedMs: Date.now() - startedAt,
                    };
                }
                rec.hitCount = (rec.hitCount || 0) + 1;
                return {
                    ok: true,
                    extensionId: clean,
                    command: cmdToken,
                    handled: Boolean(res.handled),
                    reply: typeof res.reply === 'string' ? res.reply : '',
                    rawResult: res.rawResult ?? null,
                    elapsedMs: Date.now() - startedAt,
                };
            }
            catch (err) {
                const msg = String(reason(err)).slice(0, 200);
                rec.errorCount = (rec.errorCount || 0) + 1;
                rec.lastError = msg;
                return {
                    ok: false,
                    status: 500,
                    extensionId: clean,
                    command: cmdToken,
                    handled: false,
                    error: msg,
                    elapsedMs: Date.now() - startedAt,
                };
            }
        }
        try {
            const handler = rec.commands[cmdToken];
            if (typeof handler !== 'function')
                throw new Error(cmdToken);
            const res = await withTimeout(handler({
                ...bindExtensionGroupContext(replyCommandContext(ctx, rec.hooks), groupReaders),
                ...(menuCatalog ? { menuCatalog } : {}),
                command: cmdToken,
                args: restParts.join(' '),
                rawText: raw,
                config: cfg,
                getConfig: () => getConfig(clean, { maskSecrets: false }),
            }), HOOK_TIMEOUT_MS, `ext:${clean}:${cmdToken}`);
            rec.hitCount = (rec.hitCount || 0) + 1;
            return {
                ok: true,
                extensionId: clean,
                command: cmdToken,
                handled: Boolean(isPlainObject(res) && (res.handled || res.reply)),
                reply: isPlainObject(res) && typeof res.reply === 'string' ? res.reply : '',
                rawResult: res ?? null,
                elapsedMs: Date.now() - startedAt,
            };
        }
        catch (err) {
            const msg = String(reason(err)).slice(0, 200);
            rec.errorCount = (rec.errorCount || 0) + 1;
            rec.lastError = msg;
            return {
                ok: false,
                status: 500,
                extensionId: clean,
                command: cmdToken,
                handled: false,
                error: msg,
                elapsedMs: Date.now() - startedAt,
            };
        }
    }
    return testCommand;
}
export function createExecution(runtime, maybeSyncQuotaSense) {
    const { getCfg, subscriptions } = runtime;
    const { trackWait } = runtime.observations;
    function attachVoiceDeliveryOffer(ctxObj, extLabel = 'ext') {
        if (!ctxObj || typeof ctxObj !== 'object' || ctxObj.voiceDelivery)
            return ctxObj;
        const sk = String(ctxObj.sessionKey || '').trim();
        if (!sk || /^wechat:/i.test(sk))
            return ctxObj;
        try {
            const liveCfg = typeof getCfg === 'function' ? getCfg() : null;
            const livePort = Number(liveCfg?.consolePort || liveCfg?.port) || 3847;
            const issued = createExtensionVoiceDeliveryTicket({ sessionKey: sk, extensionId: extLabel });
            return {
                ...ctxObj,
                voiceDelivery: {
                    callbackUrl: `http://127.0.0.1:${livePort}/api/socialV2/ext-deliver-voice`,
                    deliveryTicket: issued.ticket,
                    expiresAt: issued.expiresAt,
                },
            };
        }
        catch {
            return ctxObj;
        }
    }
    function runCommand(text, ctx = {}, { replySource = noSource, admitEpoch, extensionId = '' } = {}) {
        subscriptions.reset(admitEpoch != null ? { admitEpoch } : undefined);
        return trackWait('command', () => dispatchCommand(text, ctx, replySource, extensionId));
    }
    const dispatchCommand = createCommandDispatch(runtime, attachVoiceDeliveryOffer);
    return { runCommand, ...createHookDispatch(runtime, maybeSyncQuotaSense, attachVoiceDeliveryOffer) };
}
function createCommandDispatch(runtime, attachVoiceDeliveryOffer) {
    const { log, groupReaders, sandboxHost, disabledIds, registry, pendingReloads, lifecycle, getConfig, getMatchingConfigs, getMenuCatalog, hasMatchingMenuConsumer, } = runtime;
    function commandReply(res, extensionId) {
        const recordToHistory = res.recordToHistory === true;
        const historySummary = recordToHistory ? sanitizeExtensionHistoryText(res.historySummary) : '';
        return {
            handled: true,
            extensionId,
            reply: typeof res.reply === 'string' ? res.reply : '',
            ...(recordToHistory
                ? {
                    recordToHistory: true,
                    ...(res.recordUserMessage === false ? { recordUserMessage: false } : {}),
                }
                : {}),
            ...(historySummary ? { historySummary } : {}),
        };
    }
    async function dispatchCommand(text, ctx, replySource, targetExtensionId = '') {
        await lifecycle.servingBarrier;
        const raw = String(text ?? '').trim();
        if (!raw.startsWith('/'))
            return { handled: false };
        const cleanTargetId = String(targetExtensionId || '').trim();
        const cmdToken = raw.split(/\s+/, 1)[0];
        const hasActiveCandidate = () => {
            for (const rec of registry.values()) {
                if (rec.loadFailed || disabledIds.has(rec.id))
                    continue;
                if (cleanTargetId && rec.id !== cleanTargetId)
                    continue;
                if (rec.commands?.[cmdToken])
                    return true;
            }
            return false;
        };
        if (!hasActiveCandidate()) {
            if (!pendingReloads.size)
                return { handled: false };
            await lifecycle.reloadChain;
            if (!hasActiveCandidate())
                return { handled: false };
        }
        const snapshot = runtime.services.capture();
        async function serviceReply(id, result) {
            const request = result.hostRequest;
            if (!request || !id)
                return commandReply(result, id);
            const rec = registry.get(id);
            if (!rec?.hostAccess?.length)
                return commandReply(result, id);
            if (!rec?.commands[cmdToken] || (cleanTargetId && id !== cleanTargetId))
                return { handled: true, reply: '' };
            const response = await runtime.services.execute(id, request, ctx.sessionKey, snapshot);
            return { handled: true, extensionId: id, ...response };
        }
        const selected = cleanTargetId ? new Set([cleanTargetId]) : null;
        const menuCatalog = hasMatchingMenuConsumer('commands', cmdToken, selected) ? getMenuCatalog() : null;
        ctx = attachVoiceDeliveryOffer({ ...ctx, verifiedOwnerInput: verifiedOwnerInput(input(ctx), replySource) }, cleanTargetId || 'cmd');
        if (sandboxHost) {
            try {
                const res = await sandboxHost.runCommand(raw, {
                    ctx,
                    configs: cleanTargetId
                        ? { [cleanTargetId]: getConfig(cleanTargetId, { maskSecrets: false }) }
                        : getMatchingConfigs('commands', cmdToken),
                    only: Boolean(cleanTargetId),
                    menuCatalog,
                    disabledIds: [...disabledIds],
                    timeoutMs: HOOK_TIMEOUT_MS,
                });
                for (const pid of res?.hits || []) {
                    const rec = registry.get(pid);
                    if (rec)
                        rec.hitCount = (rec.hitCount || 0) + 1;
                }
                for (const e of res?.errors || []) {
                    const rec = registry.get(e.pluginId);
                    if (rec) {
                        rec.errorCount = (rec.errorCount || 0) + 1;
                        rec.lastError = String(e.error || '').slice(0, 200);
                        log(`[extensions] 命令 ${cmdToken} 执行异常 (${rec.id}): ${rec.lastError}`);
                    }
                }
                if (res?.handled || res?.matched) {
                    return serviceReply(res.pluginId || res.extensionId, res);
                }
            }
            catch (err) {
                log(`[extensions] 沙箱命令 ${cmdToken} 调用异常: ${reason(err)}`);
            }
            return { handled: false };
        }
        const argsText = raw.slice(cmdToken.length).trim().replace(/\s+/g, ' ');
        for (const rec of registry.values()) {
            if (rec.loadFailed || disabledIds.has(rec.id) || (cleanTargetId && rec.id !== cleanTargetId))
                continue;
            const handler = rec.commands?.[cmdToken];
            if (typeof handler !== 'function')
                continue;
            try {
                const cfg = getConfig(rec.id, { maskSecrets: false });
                const res = await withTimeout(handler({
                    ...bindExtensionGroupContext(replyCommandContext(ctx, rec.hooks), groupReaders),
                    ...(rec.needsMenuCatalog && menuCatalog ? { menuCatalog } : {}),
                    command: cmdToken,
                    args: argsText,
                    rawText: raw,
                    config: cfg,
                    getConfig: () => getConfig(rec.id, { maskSecrets: false }),
                }), HOOK_TIMEOUT_MS, `ext:${rec.id}:${cmdToken}`);
                rec.hitCount = (rec.hitCount || 0) + 1;
                if (isPlainObject(res) && (res.handled || res.reply)) {
                    return serviceReply(rec.id, res);
                }
            }
            catch (err) {
                rec.errorCount = (rec.errorCount || 0) + 1;
                rec.lastError = String(reason(err)).slice(0, 200);
                log(`[extensions] 命令 ${cmdToken} 执行异常 (${rec.id}): ${rec.lastError}`);
            }
        }
        return { handled: false };
    }
    return dispatchCommand;
}
function createHookDispatch(runtime, maybeSyncQuotaSense, attachVoiceDeliveryOffer) {
    const { log, useSandbox, groupReaders, sandboxHost, disabledIds, registry, subscriptions, lifecycle, getConfig, getMatchingConfigs, getMenuCatalog, hasMatchingMenuConsumer, } = runtime;
    const { enqueueObservations, trackWait } = runtime.observations;
    function hasActiveHook(hookName, selected = null) {
        return [...registry.values()].some((rec) => !rec.loadFailed &&
            !disabledIds.has(rec.id) &&
            (!selected || selected.has(rec.id)) &&
            Boolean(rec.hooks?.[hookName]));
    }
    function observeIncomingMessage(ctx = {}, { replySource, admitEpoch } = {}) {
        subscriptions.incoming(input(ctx), replySource ?? noSource, admitEpoch === undefined ? {} : { admitEpoch });
        return trackWait('onMessage', async () => {
            await lifecycle.servingBarrier;
            enqueueObservations(ctx);
        });
    }
    function runHook(hookName, ctx = {}, { tickAllowlist = [], onlyPluginIds = null, excludePluginIds = null, skipObservers = false, skipIncomingSubscription = false, heartSnapshot = null, heartOnly = false, replySource, admitEpoch, } = {}) {
        // Never allow broadcast, including when called manually without a ticket.
        if (hookName === 'onReplyDelivered')
            return Promise.resolve({});
        if (hookName === 'onMessage' && !skipIncomingSubscription)
            subscriptions.incoming(input(ctx), replySource ?? noSource, admitEpoch === undefined ? {} : { admitEpoch });
        const offer = hookName === 'onBeforeWake' ? subscriptions.wake(wakeInput(ctx), replySource ?? noSource) : null;
        let selected = Array.isArray(onlyPluginIds) && onlyPluginIds.length > 0
            ? new Set(onlyPluginIds)
            : hookName === 'onTick'
                ? new Set(tickAllowlist)
                : hookName === 'onBeforeWake' && heartOnly
                    ? new Set(['hakimi-heart'])
                    : null;
        if (Array.isArray(excludePluginIds) && excludePluginIds.length > 0) {
            const excluded = new Set(excludePluginIds);
            const base = selected ? [...selected] : [...registry.keys()];
            selected = new Set(base.filter((id) => !excluded.has(id)));
        }
        const dispatch = async () => {
            await lifecycle.servingBarrier;
            if (hookName === 'onMessage' && !skipObservers)
                enqueueObservations(ctx);
            if (hookName !== 'onBeforeWake')
                return dispatchHook(hookName, ctx, selected, null);
            const result = await dispatchHook(hookName, attachVoiceDeliveryOffer({ ...ctx, replyDeliveryAvailable: !!offer }, 'wake_hook'), selected, ctx.isOwnerSession === true ? heartSnapshot : null, offer?.request);
            const deliver = offer?.deliver;
            if (deliver && !result.skip && !result.blocked)
                return { ...result, replyDelivery: deliver };
            return result;
        };
        return hookName === 'onMessage' || hookName === 'onBeforeWake'
            ? trackWait(hookName, dispatch)
            : dispatch();
    }
    function dispatchHook(hookName, ctx, selected, heartSnapshot, requestReplyDelivery) {
        return dispatchExtensionHook({
            requestReplyDelivery,
            hookTimeoutMs: HOOK_TIMEOUT_MS,
            hasActiveHook,
            maybeSyncQuotaSense,
            hasMatchingMenuConsumer,
            getMenuCatalog,
            useSandbox,
            sandboxHost,
            getMatchingConfigs,
            registry,
            disabledIds,
            getConfig,
            groupReaders,
            log,
        }, hookName, ctx, selected, heartSnapshot);
    }
    return { hasActiveHook, observeIncomingMessage, runHook, dispatchHook };
}
