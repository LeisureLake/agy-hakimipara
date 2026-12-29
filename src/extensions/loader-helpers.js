export { ALLOWED_HOOK_NAMES, VALID_SETTING_TYPES, SNAPSHOT_DIR_NAME, MARKET_SOURCE_FILE, isPlainObject, normalizeSettingOptions, normalizeSettingField, inferSettingsFromDefaultConfig, normalizeActionDefs, } from '../v5/extension-definition.js';
import fs from 'node:fs';
import path from 'node:path';
import { SKIP_DIR_NAMES, computeDirStamp, fallbackChannel, MAX_TOTAL_HOOK_EXTRA_PROMPT_CHARS, sanitizeHookExtraPrompt, withTimeout, errorMessage, } from '../v5/extension-definition.js';
import { hookBudgetHealth, collectActiveHookPluginIds, NON_BLOCKING_COOLDOWN_HOOKS, filterEligibleHookIds, computePerPluginHookBudgetMs, resolveSlowHookThresholdMs, recordHookExecution, } from './hook-budget.js';
import { tickHealth, eligibleTicks, recordTick } from './tick-health.js';
import { isPlainObject } from './manifest-utils.js';
import { parsePlatformKey } from '../platform-key.js';
import { sanitizeTickDeliveries } from './scheduled-text-policy.js';
import { REPLY_DELIVERY_ERROR, replyHookContext, } from './reply-subscriptions.js';
import { runHookWithDeadline } from './hook-deadline.js';
export { EXT_ID_RE, SKIP_DIR_NAMES, MAX_HOOK_EXTRA_PROMPT_CHARS, MAX_TOTAL_HOOK_EXTRA_PROMPT_CHARS, sanitizeHookExtraPrompt, withTimeout, sanitizeHttpUrl, sanitizeSetupGuide, readJsonFileSafe, collectExtFiles, computeDirStamp, copyDirSnapshot, prepareDirectoryEntrySnapshot, normalizeExtensionDef, coerceSettingValue, } from '../v5/extension-definition.js';
export { reloadExtensionsSandboxed, reloadExtensionsInProcess } from '../v5/extension-discovery.js';
export function snapshotExtensionDirEntries(extDir) {
    const snap = new Map();
    let entries = [];
    try {
        entries = fs.readdirSync(extDir, { withFileTypes: true });
    }
    catch {
        return snap;
    }
    for (const entry of entries) {
        const fn = entry.name;
        if (!fn || fn.startsWith('_') || fn.startsWith('.') || /\.example\./i.test(fn))
            continue;
        if (entry.isDirectory()) {
            if (SKIP_DIR_NAMES.has(fn))
                continue;
            snap.set(fn, `d:${computeDirStamp(path.join(extDir, fn))}`);
        }
        else if (entry.isFile()) {
            try {
                const st = fs.statSync(path.join(extDir, fn));
                snap.set(fn, `f:${Math.round(st.mtimeMs)}_${st.size}`);
            }
            catch (cause) {
                fallbackChannel.publish('extensions.loader-helpers:lookup:snapshotExtensionDirEntries.statSync', cause);
            }
        }
    }
    return snap;
}
// Keep the baseline synchronous for watcher setup. Polls run off the event loop,
// using the same max-mtime/count signature and never following directory links.
async function pollDirectoryStamp(root, stopped) {
    const pending = [root];
    let latest = 0;
    let count = 0;
    while (pending.length && !stopped()) {
        const dir = pending.pop();
        const entries = await fs.promises.readdir(dir, { withFileTypes: true });
        for (const entry of entries) {
            if (stopped())
                return '';
            if (SKIP_DIR_NAMES.has(entry.name))
                continue;
            const file = path.join(dir, entry.name);
            if (entry.isDirectory())
                pending.push(file);
            else if (entry.isFile()) {
                const stat = await fs.promises.stat(file);
                latest = Math.max(latest, stat.mtimeMs);
                count++;
            }
        }
    }
    return `${Math.round(latest)}_${count}`;
}
async function pollExtensionEntries(dir, stopped) {
    const entries = await fs.promises.readdir(dir, { withFileTypes: true });
    const result = new Map();
    for (const entry of entries) {
        if (stopped())
            break;
        const name = entry.name;
        if (!name || name.startsWith('_') || name.startsWith('.') || /\.example\./i.test(name))
            continue;
        const file = path.join(dir, name);
        if (entry.isDirectory() && !SKIP_DIR_NAMES.has(name)) {
            result.set(name, `d:${await pollDirectoryStamp(file, stopped)}`);
        }
        else if (entry.isFile()) {
            const st = await fs.promises.stat(file);
            result.set(name, `f:${Math.round(st.mtimeMs)}_${st.size}`);
        }
    }
    return result;
}
export function createDirPollFallbackWatcher(extDir, baselineSnapshot, onEvent, intervalMs = 35) {
    let prev = baselineSnapshot instanceof Map ? baselineSnapshot : snapshotExtensionDirEntries(extDir);
    let closed = false;
    let busy = false;
    const stopped = () => closed;
    const pollOnce = async () => {
        if (closed || busy)
            return;
        busy = true;
        try {
            const next = await pollExtensionEntries(extDir, stopped);
            if (closed)
                return;
            for (const [fn, stamp] of next) {
                if (closed)
                    return;
                const before = prev.get(fn);
                if (before === undefined)
                    onEvent('rename', fn);
                else if (before !== stamp)
                    onEvent('change', fn);
            }
            for (const fn of prev.keys()) {
                if (closed)
                    return;
                if (!next.has(fn))
                    onEvent('rename', fn);
            }
            prev = next;
        }
        catch (cause) {
            // A partial scan must not be interpreted as removal of every extension.
            if (!closed)
                fallbackChannel.publish('extensions.loader-helpers:lookup:pollOnce', cause);
        }
        finally {
            busy = false;
        }
    };
    void pollOnce();
    const timer = setInterval(pollOnce, Math.max(20, Number(intervalMs) || 35));
    timer.unref?.();
    return {
        close() {
            if (closed)
                return;
            closed = true;
            clearInterval(timer);
        },
        unref() {
            timer.unref?.();
        },
    };
}
const MAX_EXTENSION_HISTORY_CHARS = 200;
export function sanitizeExtensionHistoryText(raw) {
    if (typeof raw !== 'string')
        return '';
    return raw
        .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
        .replace(/\s*\r?\n\s*/g, ' ')
        .trim()
        .slice(0, MAX_EXTENSION_HISTORY_CHARS);
}
export function formatExtensionRegistryEntry(r, { disabledIds, useSandbox, getConfig, getSecretConfiguredMap }) {
    const hookHealth = hookBudgetHealth(r);
    return {
        id: r.id,
        name: r.name,
        version: r.version,
        description: r.description,
        author: r.author || '',
        license: r.license || '',
        homepage: r.homepage || '',
        module: r.module || 'ops',
        moduleLabel: r.moduleLabel || '管理与运维',
        capsuleId: r.capsuleId || '',
        capsuleLabel: r.capsuleLabel || '',
        tags: Array.isArray(r.tags) ? r.tags : [],
        capabilities: Array.isArray(r.capabilities) ? r.capabilities : [],
        menuGroup: r.menuGroup || '',
        menuAliases: Array.isArray(r.menuAliases) ? r.menuAliases : [],
        menuCommands: Array.isArray(r.menuCommands) ? r.menuCommands : [],
        needsMenuCatalog: Boolean(r.needsMenuCatalog),
        api: Number(r.api ?? 1) || 1,
        source: r.source || 'local',
        marketSource: r.marketSource || null,
        isDirectory: Boolean(r.isDirectory),
        fileName: r.fileName,
        enabled: !disabledIds.has(r.id) && !r.loadFailed,
        loadFailed: Boolean(r.loadFailed),
        sandboxed: useSandbox,
        hasSetupGuide: Boolean(r.hasSetupGuide),
        commands: Object.keys(r.commands || {}),
        hooks: Object.keys(r.hooks || {}),
        settings: Array.isArray(r.settings) ? r.settings : [],
        hasCustomSettings: Array.isArray(r.settings) && r.settings.length > 0,
        config: getConfig(r.id, { maskSecrets: true }),
        secretConfigured: getSecretConfiguredMap(r.id),
        actions: Object.values(r.actions || {}).map((a) => ({
            id: a.id,
            label: a.label,
            description: a.description,
            ...(a.hidden ? { hidden: true } : {}),
            ...(a.timeoutMs ? { timeoutMs: a.timeoutMs } : {}),
        })),
        errorCount: r.errorCount || 0,
        lastError: r.lastError || '',
        ...(r.hooks?.onTick ? { tickHealth: tickHealth(r) } : {}),
        ...(hookHealth ? { hookHealth } : {}),
        hitCount: r.hitCount || 0,
        loadedAt: r.loadedAt || 0,
    };
}
export function bindExtensionGroupContext(ctx = {}, { getGroupMemberName = null, getGroupMembers = null, getIdentityLinks = null, getPublicContacts = null, } = {}) {
    const base = isPlainObject(ctx) ? ctx : {};
    const parsed = parsePlatformKey(String(base.sessionKey ?? '').trim());
    const isGroupSession = parsed?.kind === 'group' && Boolean(parsed.id);
    const canonKey = isGroupSession ? parsed.key : '';
    return {
        ...base,
        getIdentityLinks: async () => {
            if (typeof getIdentityLinks !== 'function')
                return [];
            try {
                const list = await getIdentityLinks();
                return Array.isArray(list) ? list : [];
            }
            catch {
                return [];
            }
        },
        getPublicContacts: async (platform = '') => {
            if (typeof getPublicContacts !== 'function')
                return [];
            try {
                const list = await getPublicContacts(String(platform || '')
                    .trim()
                    .toLowerCase());
                return Array.isArray(list) ? list : [];
            }
            catch {
                return [];
            }
        },
        getGroupMemberName: async (targetUserId) => {
            if (!isGroupSession || typeof getGroupMemberName !== 'function')
                return '';
            const uid = String(targetUserId ?? '').trim();
            if (!uid || uid.toLowerCase() === 'all')
                return '';
            try {
                const name = await getGroupMemberName(canonKey, uid);
                return typeof name === 'string' ? name : '';
            }
            catch {
                return '';
            }
        },
        getGroupMembers: async () => {
            if (!isGroupSession || typeof getGroupMembers !== 'function')
                return [];
            try {
                const list = await getGroupMembers(canonKey);
                return Array.isArray(list) ? list : [];
            }
            catch {
                return [];
            }
        },
    };
}
function collectOutputs(hookName, getSelected) {
    let blocked = false;
    let skip = false;
    let pokeBack = false;
    const replies = [];
    const historyRecords = [];
    const extraPrompts = [];
    const deliveries = [];
    let extraPromptChars = 0;
    const formatHookReturn = () => {
        if (hookName === 'onBeforeWake')
            return { blocked, skip, ...(pokeBack ? { pokeBack: true } : {}), replies, extraPrompts };
        if (hookName === 'onTick')
            return { deliveries };
        if (hookName === 'onMessage')
            return { blocked, skip, replies, historyRecords };
        return { blocked, skip, replies };
    };
    const collectMessageReplyAndHistory = (extensionId, out) => {
        const trimmedReply = typeof out.reply === 'string' ? out.reply.trim() : '';
        const recordToHistory = hookName === 'onMessage' && out.recordToHistory === true;
        const recordUserMessage = out.recordUserMessage !== false;
        const historySummary = recordToHistory ? sanitizeExtensionHistoryText(out.historySummary) : '';
        if (trimmedReply) {
            replies.push({
                extensionId,
                reply: trimmedReply,
                ...(recordToHistory
                    ? { recordToHistory: true, ...(!recordUserMessage ? { recordUserMessage: false } : {}) }
                    : {}),
                ...(historySummary ? { historySummary } : {}),
            });
        }
        if (recordToHistory) {
            const replyText = sanitizeExtensionHistoryText(trimmedReply);
            historyRecords.push({
                extensionId,
                ...(!recordUserMessage ? { recordUserMessage: false } : {}),
                ...(replyText ? { reply: replyText } : {}),
                ...(historySummary ? { historySummary } : {}),
            });
        }
    };
    const collectExtraPrompt = (extensionId, rawExtra) => {
        if (hookName !== 'onBeforeWake' || extraPromptChars >= MAX_TOTAL_HOOK_EXTRA_PROMPT_CHARS)
            return;
        const text = sanitizeHookExtraPrompt(rawExtra);
        if (!text)
            return;
        const remaining = MAX_TOTAL_HOOK_EXTRA_PROMPT_CHARS - extraPromptChars;
        if (remaining <= 0)
            return;
        const clipped = text.length > remaining ? text.slice(0, remaining) : text;
        if (!clipped)
            return;
        extraPrompts.push({ extensionId, text: clipped });
        extraPromptChars += clipped.length;
    };
    const collectTickOutputs = (extensionId, out) => {
        if (!getSelected()?.has(extensionId) || deliveries.length >= 2)
            return;
        for (const item of sanitizeTickDeliveries(out?.deliveries))
            deliveries.push({ extensionId, ...item });
    };
    return {
        formatHookReturn,
        collectTickOutputs,
        collectMessageReplyAndHistory,
        collectExtraPrompt,
        observe(out) {
            if (out.block === true)
                blocked = true;
            if (out.skip === true)
                skip = true;
            if (hookName === 'onBeforeWake' && out.pokeBack === true)
                pokeBack = true;
        },
    };
}
export async function dispatchExtensionHook({ requestReplyDelivery, hookTimeoutMs, hasActiveHook, maybeSyncQuotaSense, hasMatchingMenuConsumer, getMenuCatalog, useSandbox, sandboxHost, getMatchingConfigs, registry, disabledIds, getConfig, groupReaders = null, log, }, hookName, ctx, selected, heartSnapshot) {
    const { formatHookReturn, collectTickOutputs, collectMessageReplyAndHistory, collectExtraPrompt, observe } = collectOutputs(hookName, () => selected);
    const ticking = hookName === 'onTick';
    function collectOutput(pluginId, output) {
        if (!isPlainObject(output))
            return;
        requestReplyDelivery?.(pluginId, output.requestReplyDelivery);
        if (ticking) {
            collectTickOutputs(pluginId, output);
            return;
        }
        observe(output);
        collectMessageReplyAndHistory(pluginId, output);
        collectExtraPrompt(pluginId, output.extraPrompt);
    }
    if (ticking) {
        selected = eligibleTicks(registry, selected ?? []);
        if (!selected.size)
            return formatHookReturn();
    }
    if (!hasActiveHook(hookName, selected)) {
        return formatHookReturn();
    }
    const rawCandidates = collectActiveHookPluginIds(registry, hookName, { disabledIds, selected });
    if (NON_BLOCKING_COOLDOWN_HOOKS.has(hookName) && rawCandidates.size > 0) {
        const eligible = filterEligibleHookIds(registry, hookName, rawCandidates);
        if (!eligible.size)
            return formatHookReturn();
        if (eligible.size !== rawCandidates.size)
            selected = eligible;
    }
    const activeCandidateCount = selected ? selected.size : rawCandidates.size;
    const perPluginBudgetMs = computePerPluginHookBudgetMs(hookTimeoutMs, activeCandidateCount);
    const slowThresholdMs = resolveSlowHookThresholdMs(perPluginBudgetMs);
    if (hookName === 'onBeforeWake' && (!selected || selected.has('quota-sense'))) {
        // Only the optional snapshot refresh can spill over. Always execute the actual hooks.
        await withTimeout(maybeSyncQuotaSense({ force: false, maxAgeMs: 90_000 }), Math.min(120, hookTimeoutMs ?? 3000), 'quota-sense refresh').catch(() => null);
    }
    const menuCatalog = hasMatchingMenuConsumer('hooks', hookName, selected) ? getMenuCatalog() : null;
    if (useSandbox && sandboxHost) {
        try {
            // A reload during IPC must not charge the new plugin for the previous version's work.
            const dispatched = new Map();
            for (const id of rawCandidates) {
                const plugin = registry.get(id);
                if (plugin && (!selected || selected.has(id)))
                    dispatched.set(id, plugin);
            }
            const res = await sandboxHost.runHook(hookName, {
                ctx,
                configs: getMatchingConfigs('hooks', hookName, selected),
                heartSnapshot: registry.get('hakimi-heart')?.enabled && !disabledIds.has('hakimi-heart') ? heartSnapshot : null,
                menuCatalog,
                only: Boolean(selected),
                disabledIds: [...disabledIds],
                timeoutMs: hookTimeoutMs,
                ...(activeCandidateCount >= 2 ? { perPluginTimeoutMs: perPluginBudgetMs } : {}),
            });
            recordSandboxHookResult(res, dispatched, hookName, ticking, slowThresholdMs, log);
            for (const item of res?.results || []) {
                if (item)
                    collectOutput(item.pluginId, item.output);
            }
        }
        catch (err) {
            const detail = hookName === 'onReplyDelivered' ? REPLY_DELIVERY_ERROR : errorMessage(err);
            log(`[extensions] 沙箱钩子 ${hookName} 调用异常: ${detail}`);
        }
        return formatHookReturn();
    }
    for (const rec of registry.values()) {
        if (rec.loadFailed || disabledIds.has(rec.id))
            continue;
        if (selected && !selected.has(rec.id))
            continue;
        const fn = rec.hooks?.[hookName];
        if (typeof fn !== 'function')
            continue;
        const t0 = performance.now();
        try {
            const cfg = getConfig(rec.id, { maskSecrets: false });
            const res = await runHookWithDeadline((signal) => fn({
                ...bindExtensionGroupContext(replyHookContext(hookName, ctx, rec.hooks), groupReaders || {}),
                signal,
                ...(rec.id === 'hakimi-heart' && hookName === 'onBeforeWake' ? { heartSnapshot } : {}),
                ...(rec.needsMenuCatalog && menuCatalog ? { menuCatalog } : {}),
                config: cfg,
                getConfig: () => getConfig(rec.id, { maskSecrets: false }),
            }), perPluginBudgetMs);
            recordHookExecution(rec, hookName, performance.now() - t0, { failed: false, slowThresholdMs });
            rec.hitCount = (rec.hitCount || 0) + 1;
            collectOutput(rec.id, res);
            if (ticking)
                recordTick(rec, true);
        }
        catch (err) {
            const elapsedMs = performance.now() - t0;
            const timedOut = (isPlainObject(err) && err.code === 'EPLUGIN_HOOK_TIMEOUT') ||
                /time(?:d\s*)?out/i.test(String(errorMessage(err)));
            recordHookExecution(rec, hookName, elapsedMs, { failed: true, timedOut, slowThresholdMs });
            if (ticking)
                recordTick(rec, false);
            rec.errorCount = (rec.errorCount || 0) + 1;
            rec.lastError =
                hookName === 'onReplyDelivered' ? REPLY_DELIVERY_ERROR : String(errorMessage(err)).slice(0, 200);
            log(`[extensions] 钩子 ${hookName} 执行异常 (${rec.id}): ${rec.lastError}`);
        }
    }
    return formatHookReturn();
}
export function input(ctx) {
    return {
        sessionKey: ctx.sessionKey ?? '',
        kind: ctx.kind ?? '',
        id: ctx.id ?? '',
        userId: ctx.userId ?? '',
        isOwner: ctx.isOwner === true,
    };
}
export function wakeInput(ctx) {
    return {
        sessionKey: ctx.sessionKey ?? '',
        reason: ctx.reason ?? '',
        isOwnerSession: ctx.isOwnerSession === true,
        unreadCount: ctx.unreadCount ?? 0,
    };
}
function recordSandboxHookResult(res, dispatched, hookName, ticking, slowThresholdMs, log) {
    if (Array.isArray(res?.timings)) {
        for (const t of res.timings) {
            const rec = dispatched.get(t?.pluginId);
            if (rec) {
                recordHookExecution(rec, hookName, t.ms, {
                    failed: t.failed === true,
                    timedOut: t.timedOut === true,
                    slowThresholdMs,
                });
            }
        }
    }
    // A host failure is not evidence against every plugin in the batch.
    if (ticking) {
        const successful = new Set(res?.hits);
        const failed = new Set((res?.errors || []).map((e) => e.pluginId));
        for (const [id, rec] of dispatched) {
            if (failed.has(id))
                recordTick(rec, false);
            else if (successful.has(id))
                recordTick(rec, true);
        }
    }
    for (const pid of res?.hits || []) {
        const rec = dispatched.get(pid);
        if (rec)
            rec.hitCount = (rec.hitCount || 0) + 1;
    }
    for (const e of res?.errors || []) {
        const rec = dispatched.get(e.pluginId);
        if (rec) {
            rec.errorCount = (rec.errorCount || 0) + 1;
            rec.lastError =
                hookName === 'onReplyDelivered' ? REPLY_DELIVERY_ERROR : String(e.error || '').slice(0, 200);
            log(`[extensions] 钩子 ${hookName} 执行异常 (${rec.id}): ${rec.lastError}`);
        }
    }
}
