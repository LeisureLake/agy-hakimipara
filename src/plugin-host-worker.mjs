import {} from './extensions/manifest-utils.js';
import { runHookWithDeadline } from './extensions/hook-deadline.js';
import fs from 'node:fs';
import { REPLY_DELIVERY_ERROR, replyCommandContext, replyHookContext, validDeliveryRequest } from './extensions/reply-subscriptions.js';
import path from 'node:path';
import readline from 'node:readline';
import { sanitizeTickDeliveries } from './extensions/scheduled-text-policy.js';
import { isPlainObject } from './extensions/manifest-utils.js';
import { fileURLToPath } from 'node:url';
import { createWorkerChannel, sandboxLog, formatSandboxError } from './v5/plugin-worker-channel.js';
import { createPluginRegistry, loadFromDir } from './v5/plugin-registry.js';
const reason = (error) => (error instanceof Error ? error.message : String(error));
const expired = (err) => isPlainObject(err) && err.code === 'EPLUGIN_HOOK_TIMEOUT';
export async function runObservation(busy, fn, ctx) {
    if (busy.has(fn))
        return 'busy';
    busy.add(fn);
    try {
        return await runHookWithDeadline(async (signal) => {
            try {
                await fn({ ...ctx, signal });
                return 'done';
            }
            finally {
                // A non-cooperating observer stays busy until its actual work settles.
                busy.delete(fn);
            }
        }, 500);
    }
    catch (err) {
        if (expired(err))
            return 'timeout';
        throw err;
    }
}
function createRuntime() {
    const plugins = createPluginRegistry();
    const busyObservers = new WeakSet();
    return { plugins, busyObservers, ...createWorkerChannel() };
}
function createDispatch(runtime, id, params) {
    const timings = [];
    const measure = async (pluginId, fn) => {
        const start = performance.now();
        let failed = true;
        let timedOut = false;
        try {
            const value = await fn();
            failed = false;
            return value;
        }
        catch (err) {
            timedOut = expired(err);
            throw err;
        }
        finally {
            timings.push({
                pluginId,
                ms: performance.now() - start,
                failed,
                ...(timedOut ? { timedOut: true } : {}),
            });
        }
    };
    const reply = (payload) => {
        const cpu = process.cpuUsage();
        const resources = {
            rss: process.memoryUsage.rss(),
            cpuMs: Math.round((cpu.user + cpu.system) / 1000),
        };
        process.stdout.write(JSON.stringify({ id, ...payload, timings, resources }) + '\n');
    };
    return { ...runtime, params, measure, reply, timings };
}
async function runCommand({ params, plugins, measure, attachWorkerGroupHelpers, reply }) {
    const text = String(params?.text || '').trim();
    const disabled = new Set(Array.isArray(params?.disabledIds) ? params.disabledIds : []);
    const configs = params?.configs && typeof params.configs === 'object' ? params.configs : {};
    const errors = [];
    const hits = [];
    for (const [pid, item] of plugins.entries()) {
        if (disabled.has(pid) || (params.only && !Object.hasOwn(configs, pid)))
            continue;
        for (const cmd of item.norm.commands) {
            if (!cmd.trigger || typeof cmd.handler !== 'function')
                continue;
            if (text === cmd.trigger || text.startsWith(cmd.trigger + ' ')) {
                const argsText = text.slice(cmd.trigger.length).trim();
                const cfg = configs[pid] || {};
                try {
                    const out = await measure(pid, () => cmd.handler({
                        ...attachWorkerGroupHelpers(replyCommandContext(params?.ctx ?? {}, item.norm.hooks)),
                        ...(item.norm.needsMenuCatalog && Array.isArray(params?.menuCatalog) ? { menuCatalog: params.menuCatalog } : {}),
                        text,
                        rawText: text,
                        command: cmd.trigger,
                        argsText,
                        args: cmd.isArrayStyle ? (argsText ? argsText.split(/\s+/) : []) : argsText,
                        argsList: argsText ? argsText.split(/\s+/) : [],
                        config: cfg,
                        getConfig: () => ({ ...cfg }),
                        extensionDir: item.meta.dirPath || '',
                        log: sandboxLog,
                    }));
                    hits.push(pid);
                    const output = isPlainObject(out) ? out : {};
                    const isStr = typeof out === 'string';
                    const handled = isStr ? Boolean(out) : Boolean(out && (output.handled || output.reply));
                    if (handled || cmd.isArrayStyle) {
                        reply({
                            ok: true,
                            result: {
                                matched: true,
                                handled: true,
                                hostRequest: output.hostRequest,
                                pluginId: pid,
                                extensionId: pid,
                                reply: isStr ? out : typeof output?.reply === 'string' ? output.reply : '',
                                ...(!isStr && output?.recordToHistory === true
                                    ? {
                                        recordToHistory: true,
                                        ...(output?.recordUserMessage === false ? { recordUserMessage: false } : {}),
                                    }
                                    : {}),
                                ...(!isStr && output?.recordToHistory === true && typeof output?.historySummary === 'string'
                                    ? { historySummary: output.historySummary }
                                    : {}),
                                hits,
                                errors,
                            },
                        });
                        return;
                    }
                }
                catch (err) {
                    errors.push({
                        pluginId: pid,
                        command: cmd.trigger,
                        error: String(reason(err)).slice(0, 200),
                    });
                }
            }
        }
    }
    reply({ ok: true, result: { matched: false, handled: false, hits, errors } });
    return;
}
async function testCommand({ params, plugins, reply, measure, attachWorkerGroupHelpers }) {
    const pid = String(params?.id || '').trim();
    const raw = String(params?.text || '').trim();
    const item = plugins.get(pid);
    if (!item) {
        reply({ ok: true, result: { ok: false, status: 404, error: '扩展不存在或未加载' } });
        return;
    }
    const [cmdToken, ...restParts] = raw.split(/\s+/);
    const argsText = restParts.join(' ');
    const cmd = item.norm.commands.find((c) => c.trigger === cmdToken);
    if (!cmd) {
        reply({
            ok: true,
            result: { ok: false, status: 404, error: '扩展 ' + pid + ' 未注册命令 ' + cmdToken },
        });
        return;
    }
    const cfg = params?.config && typeof params.config === 'object' ? params.config : {};
    try {
        const res = await measure(pid, () => cmd.handler({
            ...attachWorkerGroupHelpers(replyCommandContext(params?.ctx ?? {}, item.norm.hooks)),
            ...(item.norm.needsMenuCatalog && Array.isArray(params?.menuCatalog) ? { menuCatalog: params.menuCatalog } : {}),
            text: raw,
            rawText: raw,
            command: cmdToken,
            argsText,
            args: cmd.isArrayStyle ? (argsText ? argsText.split(/\s+/) : []) : argsText,
            argsList: argsText ? argsText.split(/\s+/) : [],
            config: cfg,
            getConfig: () => ({ ...cfg }),
            extensionDir: item.meta.dirPath || '',
            log: sandboxLog,
        }));
        const result = isPlainObject(res) ? res : {};
        const isStr = typeof res === 'string';
        reply({
            ok: true,
            result: {
                ok: true,
                extensionId: pid,
                command: cmdToken,
                handled: isStr ? Boolean(res) : Boolean(res && (result.handled || result.reply)),
                reply: isStr ? res : typeof result?.reply === 'string' ? result.reply : '',
                rawResult: res ?? null,
            },
        });
    }
    catch (err) {
        reply({
            ok: true,
            result: {
                ok: false,
                status: 500,
                extensionId: pid,
                command: cmdToken,
                handled: false,
                error: String(reason(err)).slice(0, 200),
            },
        });
    }
    return;
}
async function runAction({ params, plugins, reply, measure, callHostDownloadAsset }) {
    const pid = String(params?.id || '').trim();
    const actKey = String(params?.actionId || '').trim();
    const item = plugins.get(pid);
    if (!item) {
        reply({ ok: true, result: { ok: false, status: 404, error: '扩展不存在或未加载' } });
        return;
    }
    const action = item.norm.actions?.[actKey];
    if (!action || typeof action.run !== 'function') {
        reply({ ok: true, result: { ok: false, status: 404, error: '未知调试动作: ' + actKey } });
        return;
    }
    const cfg = params?.config && typeof params.config === 'object' ? params.config : {};
    const payload = isPlainObject(params?.payload) ? params.payload : {};
    try {
        const out = await measure(pid, () => action.run({
            config: cfg,
            payload,
            extensionDir: item.meta.dirPath || '',
            log: sandboxLog,
            downloadOfficialAsset: callHostDownloadAsset,
        }));
        reply({
            ok: true,
            result: { ok: true, id: pid, action: actKey, result: out === undefined ? null : out },
        });
    }
    catch (err) {
        reply({
            ok: true,
            result: { ok: false, status: 500, id: pid, action: actKey, error: formatSandboxError(err) },
        });
    }
    return;
}
async function getSetupGuide({ params, plugins, reply, measure }) {
    const pid = String(params?.id || '').trim();
    const item = plugins.get(pid);
    if (!item) {
        reply({ ok: true, result: { ok: false, status: 404, error: '扩展不存在或未加载' } });
        return;
    }
    const guideFn = item.norm.setupGuide;
    if (typeof guideFn !== 'function') {
        reply({ ok: true, result: { ok: true, id: pid, hasSetupGuide: false, guide: null } });
        return;
    }
    const cfg = params?.config && typeof params.config === 'object' ? params.config : {};
    try {
        const out = await measure(pid, () => guideFn({ config: cfg, extensionDir: item.meta.dirPath || '', log: sandboxLog }));
        reply({
            ok: true,
            result: { ok: true, id: pid, hasSetupGuide: true, guide: out === undefined ? null : out },
        });
    }
    catch (err) {
        reply({
            ok: true,
            result: { ok: false, status: 500, id: pid, error: String(reason(err)).slice(0, 200) },
        });
    }
    return;
}
async function runConfigChange({ params, plugins, reply, measure }) {
    const pid = String(params?.id || '').trim();
    const item = plugins.get(pid);
    if (!item || typeof item.norm.onConfigChange !== 'function') {
        reply({ ok: true, result: { ok: true, skipped: true } });
        return;
    }
    const cfg = params?.config && typeof params.config === 'object' ? params.config : {};
    try {
        await measure(pid, () => item.norm.onConfigChange?.({
            config: { ...cfg },
            extensionDir: item.meta.dirPath || '',
            log: sandboxLog,
        }));
        reply({ ok: true, result: { ok: true } });
    }
    catch (err) {
        reply({ ok: true, result: { ok: false, error: String(reason(err)).slice(0, 200) } });
    }
    return;
}
async function observeMessage({ params, plugins, busyObservers, reply, measure, attachWorkerGroupHelpers }) {
    const pid = params.id ?? '';
    const fn = plugins.get(pid)?.norm.hooks?.onMessageObserved;
    if (typeof fn !== 'function' || busyObservers.has(fn)) {
        reply({ ok: true, result: 'busy' });
        return;
    }
    const config = params.config || {};
    const status = await measure(pid, () => runObservation(busyObservers, fn, {
        ...attachWorkerGroupHelpers(params?.ctx),
        config,
        getConfig: () => ({ ...config }),
        log: sandboxLog,
    }));
    reply({ ok: true, result: status });
    return;
}
async function runHook({ params, plugins, measure, attachWorkerGroupHelpers, reply, timings }) {
    const cancelAt = Date.now() + Math.max(1, (Number(params?.hostTimeoutMs) || 3000) - 75);
    const hookName = String(params?.hookName || '').trim();
    const disabled = new Set(Array.isArray(params?.disabledIds) ? params.disabledIds : []);
    const configs = params?.configs && typeof params.configs === 'object' ? params.configs : {};
    const results = [];
    const errors = [];
    const hits = [];
    const timeout = Number(params?.perPluginTimeoutMs);
    const perPluginTimeoutMs = timeout > 0 ? timeout : 0;
    for (const [pid, item] of plugins.entries()) {
        if (disabled.has(pid) || (params.only && !Object.hasOwn(configs, pid)))
            continue;
        const fn = item.norm.hooks?.[hookName];
        if (typeof fn !== 'function')
            continue;
        if (hookName === 'onReplyDelivered') {
            if (!params.only || !item.replyDelivery || item.replyDelivery !== params.ctx?.replyDelivery)
                continue;
            delete item.replyDelivery;
        }
        if (hookName === 'onMessage' || hookName === 'onBeforeWake')
            delete item.replyDelivery;
        const cfg = configs[pid] || {};
        try {
            const remaining = Math.max(1, cancelAt - Date.now());
            const out = await measure(pid, () => runHookWithDeadline((signal) => fn({
                ...attachWorkerGroupHelpers(replyHookContext(hookName, params?.ctx ?? {}, item.norm.hooks)),
                signal,
                ...(pid === 'hakimi-heart' && hookName === 'onBeforeWake' ? { heartSnapshot: params.heartSnapshot } : {}),
                ...(item.norm.needsMenuCatalog && Array.isArray(params?.menuCatalog) ? { menuCatalog: params.menuCatalog } : {}),
                config: cfg,
                getConfig: () => ({ ...cfg }),
                log: sandboxLog,
            }), perPluginTimeoutMs ? Math.min(perPluginTimeoutMs, remaining) : remaining, { cooperativeOnly: !perPluginTimeoutMs }));
            hits.push(pid);
            if (hookName === 'onBeforeWake' &&
                params.ctx?.replyDeliveryAvailable &&
                isPlainObject(out) &&
                validDeliveryRequest(out.requestReplyDelivery) &&
                item.norm.hooks.onAfterReply &&
                item.norm.hooks.onReplyDelivered) {
                item.replyDelivery = out.requestReplyDelivery;
            }
            if (hookName === 'onReplyDelivered')
                continue;
            if (hookName === 'onTick') {
                // Never serialize arbitrary extension output into the bridge process.
                const deliveries = sanitizeTickDeliveries(isPlainObject(out) ? out.deliveries : undefined);
                if (deliveries.length)
                    results.push({ pluginId: pid, output: { deliveries } });
            }
            else {
                results.push({ pluginId: pid, output: out ?? null });
            }
        }
        catch (err) {
            const timedOut = expired(err);
            const error = hookName === 'onReplyDelivered' ? REPLY_DELIVERY_ERROR : String(reason(err)).slice(0, 200);
            errors.push({ pluginId: pid, error, ...(timedOut ? { timedOut: true } : {}) });
        }
    }
    reply({ ok: true, result: { hookName, results, hits, errors, timings } });
    return;
}
let workerStarted = false;
export function startPluginHostWorker() {
    if (workerStarted)
        return;
    workerStarted = true;
    const runtime = createRuntime();
    const { hostPending, plugins } = runtime;
    const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
    rl.on('line', async (line) => {
        const trimmed = String(line || '').trim();
        if (!trimmed)
            return;
        let req;
        try {
            req = JSON.parse(trimmed);
        }
        catch {
            return;
        }
        if (req && req.hostReplyId != null) {
            const waiter = hostPending.get(req.hostReplyId);
            if (waiter) {
                hostPending.delete(req.hostReplyId);
                if (req.ok)
                    waiter.resolve(req.result);
                else
                    waiter.reject(new Error(req.error || 'host rpc error'));
            }
            return;
        }
        const { id, method, params = {} } = req || {};
        const call = createDispatch(runtime, id, params);
        const { reply } = call;
        try {
            if (method === 'ping') {
                reply({ ok: true, result: { pid: process.pid, envKeys: Object.keys(process.env) } });
                return;
            }
            if (method === 'load') {
                const list = await loadFromDir(plugins, params?.extensionsDir, params?.disabledIds, params?.allowedNames);
                reply({ ok: true, result: list });
                return;
            }
            if (method === 'list') {
                reply({ ok: true, result: [...plugins.values()].map((p) => p.meta) });
                return;
            }
            if (method === 'runCommand') {
                await runCommand(call);
                return;
            }
            if (method === 'testCommand') {
                await testCommand(call);
                return;
            }
            if (method === 'runAction') {
                await runAction(call);
                return;
            }
            if (method === 'getSetupGuide') {
                await getSetupGuide(call);
                return;
            }
            if (method === 'runConfigChange') {
                await runConfigChange(call);
                return;
            }
            if (method === 'observeMessage') {
                await observeMessage(call);
                return;
            }
            if (method === 'runHook') {
                await runHook(call);
                return;
            }
            reply({ ok: false, error: 'Unknown method: ' + String(method) });
        }
        catch (err) {
            reply({ ok: false, error: reason(err) });
        }
    });
}
function isDirectWorkerEntry() {
    const argv1 = process.argv[1];
    if (!argv1)
        return false;
    try {
        const selfPath = fileURLToPath(import.meta.url);
        if (path.resolve(argv1) === path.resolve(selfPath))
            return true;
        return fs.realpathSync(argv1) === fs.realpathSync(selfPath);
    }
    catch {
        return false;
    }
}
if (isDirectWorkerEntry()) {
    startPluginHostWorker();
}
