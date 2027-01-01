import { memberRoleScope, memoryRoleName } from '../memory/text-and-member-heuristics.js';
import { allowsBackground } from '../v5/lite-runtime-mode.js';
import { runtimeResources } from './v5-resource-scope.js';
import { fallbackChannel } from '../runtime-error-telemetry.js';
import fs from 'node:fs';
import path from 'node:path';
import { checkPluginUpdate, getInstalledPluginDir, normalizeUpdaterConfig, resolveUpdaterTarget, } from '../self-updater.js';
import { discoverClientLanguageServer, callClientLsRpc } from '../client-ls-runner.js';
import { processVisionBackfillTask } from '../async-vision-backfill.js';
import { createAutoHealWatchdog } from '../auto-heal-watchdog.js';
import { getImageDimensions } from './media-pipeline.js';
import { truncateText } from '../md-to-plain.js';
import { parsePlatformKey, isGroupSessionKey } from '../platform-key.js';
import { memoryTaskReady, messageOf, record, } from './v5-companion-contracts.js';
export function createMemoryTasks(ports) {
    const { getCfg, getSemanticAux, sqliteMemory, slowWorkerPool } = ports;
    function currentEmbeddingModelLabel() {
        const sc = getCfg().semanticAux || {};
        return sc.embeddingBackend === 'local-hash'
            ? 'local-hash-256d'
            : sc.embeddingModel || 'text-embedding-3-small';
    }
    async function embedSingleFactQuietly(factId, content) {
        if (!factId || !content)
            return;
        const cfg = getCfg();
        const semanticAux = getSemanticAux();
        if (!cfg.semanticAux?.enabled || !cfg.semanticAux?.embeddingEnabled || !semanticAux)
            return;
        try {
            const vec = await semanticAux.embedText(content);
            if (Array.isArray(vec) && vec.length > 0) {
                sqliteMemory.upsertFactEmbedding({
                    factId,
                    model: currentEmbeddingModelLabel(),
                    vector: vec,
                    expectedContent: content,
                });
            }
        }
        catch (cause) {
            fallbackChannel.publish('bridge.companion-and-slow-runtime:write:embedSingleFactQuietly.upsertFactEmbedding', cause);
        }
    }
    async function runSleepWithSemantic() {
        const cfg = getCfg();
        const sc = cfg.semanticAux || {};
        const budget = cfg.socialV2?.memoryV2;
        const semanticAux = getSemanticAux();
        const chatReady = memoryTaskReady(sc);
        const embedReady = sc.enabled && sc.embeddingEnabled;
        if (!semanticAux || (!chatReady && !embedReady)) {
            return sqliteMemory.runSleepConsolidation();
        }
        return sqliteMemory.runSleepConsolidationAsync({
            ...(budget?.sleepMaxScopes ? { maxScopes: budget.sleepMaxScopes } : {}),
            ...(budget?.sleepBatchSize ? { batchSize: budget.sleepBatchSize } : {}),
            ...(budget?.sleepMaxBatchesPerScope ? { maxBatchesPerScope: budget.sleepMaxBatchesPerScope } : {}),
            ...(budget?.sleepMaxTotalBatches ? { maxTotalBatches: budget.sleepMaxTotalBatches } : {}),
            llmConsolidate: chatReady && sc.sleepLlmEnabled
                ? ({ scope, events }) => semanticAux.consolidateEventsWithLlm({
                    scope,
                    events,
                    roleName: memoryRoleName(ports, scope),
                })
                : null,
            embedFn: embedReady ? (txt) => semanticAux.embedText(txt) : null,
            embedModel: currentEmbeddingModelLabel(),
            offThreadSanitizeFn: (evs) => slowWorkerPool.sanitizeEventsOffThread(evs),
        });
    }
    return { runSleepWithSemantic, currentEmbeddingModelLabel, embedSingleFactQuietly };
}
function applyVisionResult(msg, id, seq, summary) {
    const match = id ? String(msg.messageId ?? '') === id : seq > 0 && Number(msg.seq) === seq;
    if (!match || (!summary && msg.visionStatus !== 'queued'))
        return false;
    msg.visionStatus = summary ? 'ready' : 'failed';
    if (!summary)
        return true;
    msg.visionSummary = summary;
    if (!String(msg.text || '').includes('[画面:')) {
        const tag = `[画面:${summary}]`;
        msg.text = truncateText(`${msg.text || '[图片]'} ${tag}`.trim(), 220);
        msg.plain = truncateText(`${msg.plain || '[图片]'} ${tag}`.trim(), 220);
    }
    return true;
}
function updateVisionStatus(ports, payload, summary = '') {
    const rawKey = String(payload.key ?? '').trim();
    if (!rawKey)
        return;
    const key = ports.canonicalV2Key(rawKey) || rawKey;
    const state = ports.getSocialV2()?.conversations.get(key);
    if (!state)
        return;
    const id = String(payload.messageId ?? '');
    const seq = Number(payload.seq);
    let changed = false;
    for (const rows of [state.recentMessages, state.unread]) {
        for (const msg of rows ?? []) {
            if (msg && applyVisionResult(msg, id, seq, summary))
                changed = true;
        }
    }
    if (changed)
        ports.saveSocialV2State({ key });
}
function onExhausted(ports, task) {
    if (task.taskType === 'vision_backfill' && record(task.payload))
        updateVisionStatus(ports, task.payload);
}
async function commitVisionResult(ports, cfg, payload, summary) {
    if (!record(payload))
        return;
    updateVisionStatus(ports, payload, summary);
    const scope = String(payload.key || '').trim();
    if (scope && cfg.socialV2?.memoryV2?.enabled !== false) {
        const event = {
            scope,
            groupId: isGroupSessionKey(scope) ? parsePlatformKey(scope)?.id || '' : '',
            userId: String(payload.userId ?? '').trim(),
            nickname: String(payload.sender || '群友').trim().slice(0, 32),
            text: `[分享画面] ${summary}`,
            isSelf: false,
            isDirectToBot: false,
            ts: Date.now(),
        };
        // A vision annotation and the original incoming message are separate evidence.
        if (typeof ports.sqliteMemory.recordEventAsync === 'function') {
            const id = String(payload.messageId ?? '').trim();
            await ports.sqliteMemory.recordEventAsync({ ...event, messageId: id ? 'vision:' + id : '' });
        }
        else
            ports.sqliteMemory.recordEvent(event);
    }
}
function autoAvailable(cfg) {
    return allowsBackground() && !cfg.liteRuntime && cfg.socialV2?.memoryV2?.enabled !== false &&
        cfg.semanticAux?.autoMemberConsolidateEnabled === true && memoryTaskReady(cfg.semanticAux);
}
export function queueNightlyMembers(ports, day, now = Date.now()) {
    const cfg = ports.getCfg();
    if (!autoAvailable(cfg))
        return 0;
    const sc = cfg.semanticAux;
    const max = Math.min(30, Math.max(1, Number(sc.autoMemberConsolidateMaxMembers) || 5));
    const min = Math.min(50, Math.max(1, Number(sc.autoMemberConsolidateMinPending) || 5));
    const rows = ports.sqliteMemory.listStaleProfilesForConsolidation({ minMsgCount: min })
        .filter(p => p.groupId && !/(^|:)private$/i.test(p.groupId) && p.pendingCount >= min && p.lastSeenAt >= now - 3 * 86400000)
        .sort((a, b) => b.pendingCount - a.pendingCount || b.lastSeenAt - a.lastSeenAt).slice(0, max);
    for (const { groupId, userId, profileGen } of rows) {
        ports.runtimeDb.enqueueTask({ lane: 'slow', taskType: 'member_consolidate', priority: 30,
            scope: memberRoleScope({ groupId, userId }), dedupeKey: `auto-member:${day}:${groupId}:${userId}`,
            payload: { groupId, userId, profileGen, auto: true, maxBatches: 10 } });
    }
    return rows.length;
}
export async function runQueuedMember(ports, task) {
    const { runtimeDb, sqliteMemory, slowWorkerPool } = ports;
    const payload = record(task.payload) ? task.payload : {};
    const auto = payload.auto === true;
    const cfg = ports.getCfg();
    const aux = ports.getSemanticAux();
    const groupId = String(payload.groupId ?? '').trim();
    const userId = String(payload.userId ?? '').trim();
    if (auto && (!autoAvailable(cfg) || !aux || /(^|:)private$/i.test(groupId)))
        return { mode: 'disabled' };
    return withTaskHeartbeat(runtimeDb, task, async () => {
        const res = await sqliteMemory.consolidateMemberAsync({
            groupId, userId, drainAllBatches: auto, maxBatches: 1, expectedProfileGen: String(payload.profileGen ?? ''),
            recordDlqOnError: !auto || task.attempts >= task.maxAttempts,
            llmConsolidate: memoryTaskReady(cfg.semanticAux) && aux ? (args) => aux.consolidateMemberProfileWithLlm({
                ...args, roleName: memoryRoleName(ports, memberRoleScope(args, groupId, userId))
            }) : null,
            offThreadSanitizeFn: (evs) => slowWorkerPool.sanitizeEventsOffThread(evs),
        });
        if (!auto)
            return res;
        return finishNightlyMember(runtimeDb, task, payload, res);
    });
}
export async function withTaskHeartbeat(runtimeDb, task, run) {
    const heartbeat = setInterval(() => {
        try {
            runtimeDb.heartbeatTask(task);
        }
        catch (error) {
            fallbackChannel.publish('memory.task.heartbeat', error);
        }
    }, 30000);
    heartbeat.unref();
    try {
        return await run();
    }
    finally {
        clearInterval(heartbeat);
    }
}
function finishNightlyMember(runtimeDb, task, payload, res) {
    const max = Math.min(10, Number(payload.maxBatches) || 1);
    const processed = Number(res.processedGroupEvents) || 0, pending = Number(res.pendingGroupEvents) || 0;
    if (res.reason === 'member_busy') {
        runtimeDb.continueTask(task, payload, Date.now(), true);
        return null;
    }
    if (pending && !processed)
        throw Error('群员画像未完成，稍后重试');
    if (res.ok && processed && pending && max > 1) {
        runtimeDb.continueTask(task, { ...payload, maxBatches: max - 1 });
        return null;
    }
    return { ok: res.ok, mode: res.mode, processed, pending };
}
async function replayBackgroundDlq(ports, cfg, aux) {
    if (!aux || !memoryTaskReady(cfg.semanticAux))
        return { ok: true, replayed: 0 };
    return ports.sqliteMemory.replayAllPendingDlq({
        llmConsolidate: typeof aux.consolidateEventsWithLlm === 'function'
            ? args => aux.consolidateEventsWithLlm('scope' in args
                ? { scope: args.scope, events: args.events ?? [], roleName: memoryRoleName(ports, args.scope) }
                : { roleName: memoryRoleName(ports) })
            : null,
        llmMemberConsolidate: typeof aux.consolidateMemberProfileWithLlm === 'function'
            ? args => aux.consolidateMemberProfileWithLlm({
                ...args, roleName: memoryRoleName(ports, memberRoleScope(args)),
            })
            : null,
    });
}
function createDrain(ports, runSleepWithSemantic) {
    const { runtimeDb, getCfg, getSemanticAux, getFetchMediaData, sqliteMemory, log, } = ports;
    let slowQueueDraining = false;
    async function drainSlowRuntimeQueue() {
        if (slowQueueDraining || !runtimeDb)
            return 0;
        slowQueueDraining = true;
        let processed = 0;
        try {
            for (let claimed = 0; claimed < 4; claimed++) {
                const task = runtimeDb.claimNextTask({ lane: 'slow' });
                if (!task)
                    break;
                let committed = false;
                try {
                    const cfg = getCfg();
                    const semanticAux = getSemanticAux();
                    const fetchMediaData = getFetchMediaData();
                    let out = null;
                    let summary = '';
                    if (task.taskType === 'sleep_consolidation') {
                        out = await withTaskHeartbeat(runtimeDb, task, runSleepWithSemantic);
                        if (record(task.payload) && typeof task.payload.day === 'string')
                            queueNightlyMembers(ports, task.payload.day);
                    }
                    else if (task.taskType === 'wiki_rebuild') {
                        out = sqliteMemory.rebuildWikiPages?.() ?? null;
                    }
                    else if (task.taskType === 'dlq_replay') {
                        out = await withTaskHeartbeat(runtimeDb, task, () => replayBackgroundDlq(ports, cfg, semanticAux));
                    }
                    else if (task.taskType === 'member_consolidate') {
                        out = await runQueuedMember(ports, task);
                        if (!out)
                            continue;
                    }
                    else if (task.taskType === 'vision_backfill') {
                        out = await processVisionBackfillTask({
                            payload: task.payload,
                            fetchMediaFn: (items, opts) => typeof fetchMediaData === 'function' ? fetchMediaData(items, opts) : Promise.resolve([]),
                            getImageDimensionsFn: getImageDimensions,
                            describeImageFn: (args) => typeof semanticAux?.describeImageWithLlm === 'function'
                                ? semanticAux.describeImageWithLlm(args)
                                : Promise.resolve(''),
                        });
                        if (!out.ok)
                            throw Object.assign(new Error(out.reason), { retryable: out.retryable });
                        summary = out.summary || '';
                    }
                    const receipt = runtimeDb.completeTask(task.id, out, Date.now(), task.attempts);
                    // Legacy adapters returned void or the affected count. Only a lease acknowledgement may commit a leased task.
                    const legacyAck = receipt === undefined || (Number.isSafeInteger(receipt) && Number(receipt) > 0);
                    committed = receipt === true || (task.attempts == null && legacyAck);
                    if (!committed)
                        continue;
                    processed += 1;
                    if (summary)
                        await commitVisionResult(ports, cfg, task.payload, summary);
                }
                catch (err) {
                    if (!committed) {
                        const failed = runtimeDb.failTask(task.id, messageOf(err), {
                            attempt: task.attempts, retryable: !record(err) || err.retryable !== false,
                        });
                        if (failed?.dead)
                            onExhausted(ports, task);
                    }
                    log(`[runtime-db] 慢通道任务 #${task.id} (${task.taskType}) 失败: ${messageOf(err)}`);
                }
            }
        }
        finally {
            slowQueueDraining = false;
        }
        return processed;
    }
    return drainSlowRuntimeQueue;
}
export function startSlowQueue(ports, { runSleepWithSemantic }) {
    const { runtimeDb, log } = ports;
    if (!allowsBackground())
        return { slowQueueTimer: null, drainSlowRuntimeQueue: async () => 0 };
    const drainSlowRuntimeQueue = createDrain(ports, runSleepWithSemantic);
    try {
        const recoveredSlow = runtimeDb.recoverStaleRunningTasks({
            staleAfterMs: 120_000,
            // Startup wires services before loading session snapshots.
            onExhausted: task => setImmediate(() => {
                try {
                    onExhausted(ports, task);
                }
                catch (error) {
                    fallbackChannel.publish('bridge.vision.startup-recovery', error);
                }
            }),
        });
        if (recoveredSlow > 0) {
            log(`[runtime-db] 启动恢复了 ${recoveredSlow} 个上次中断的后台慢任务`);
            setTimeout(() => {
                void drainSlowRuntimeQueue().catch(() => fallbackChannel.publish('bridge.companion-and-slow-runtime:fallback:drainSlowRuntimeQueue'));
            }, 2500).unref?.();
        }
    }
    catch (cause) {
        fallbackChannel.publish('bridge.companion-and-slow-runtime:cleanup:createCompanionAndSlowRuntime.unref', cause);
    }
    const slowQueueTimer = setInterval(() => {
        void drainSlowRuntimeQueue().catch(() => fallbackChannel.publish('bridge.companion-and-slow-runtime:fallback:drainSlowRuntimeQueue'));
    }, 20_000);
    slowQueueTimer.unref?.();
    return { slowQueueTimer, drainSlowRuntimeQueue };
}
export function startWatchdog(ports, cfgInit, drainSlowRuntimeQueue) {
    const { runtimeDb, sqliteMemory, getCfg, getSemanticAux, appendActivity, log, } = ports;
    const autoHealWatchdog = createAutoHealWatchdog({
        enabled: cfgInit.doctor?.autoHeal !== false,
        intervalMs: Math.max(1, Number(cfgInit.doctor?.autoHealIntervalMin) || 10) * 60_000,
        discoverLsFn: discoverClientLanguageServer,
        callLsRpcFn: async (ep, method, params, ms) => {
            const reply = await callClientLsRpc(ep, method, { serverName: params.serverName || '' }, ms);
            return record(reply) ? reply : null;
        },
        runtimeDb,
        drainSlowQueueFn: drainSlowRuntimeQueue,
        onExhausted: task => onExhausted(ports, task),
        sqliteMemory,
        replayDlqFn: () => replayBackgroundDlq(ports, getCfg(), getSemanticAux()),
        onHealed: (items) => {
            try {
                appendActivity(`[后台静默自愈] ${items.join('；')}`);
            }
            catch (cause) {
                fallbackChannel.publish('bridge.companion-and-slow-runtime:fallback:onHealed.appendActivity', cause);
            }
        },
        log,
    });
    if (allowsBackground())
        autoHealWatchdog.start();
    return { autoHealWatchdog };
}
export function createUpdateCheck(ports) {
    const { STATE_DIR, isOwnerUpdateNotifyDisabled, getCfg, getBot, CODE_ROOT, readJsonSafe, atomicWriteJson, log, } = ports;
    const updateNotifyStateFile = path.join(STATE_DIR, 'update-notify-state.json');
    async function checkAndNotifyOwnerUpdate() {
        try {
            if (isOwnerUpdateNotifyDisabled())
                return;
            const cfg = getCfg();
            const bot = getBot();
            const ownerId = Number(cfg.ownerQQ);
            if (!Number.isSafeInteger(ownerId) || ownerId <= 0 || !bot?.isConnected)
                return;
            const updCfg = normalizeUpdaterConfig(cfg.updater);
            const target = resolveUpdaterTarget(updCfg);
            const installedDir = getInstalledPluginDir();
            const targetRoot = await fs.promises.access(installedDir).then(() => installedDir, () => CODE_ROOT);
            const res = await checkPluginUpdate({
                codeRoot: targetRoot,
                repo: target.repo,
                branch: target.branch,
                channel: target.channel,
                betaBranch: updCfg.betaBranch,
            });
            if (!res?.ok || res.branchExists === false || !res.hasUpdate)
                return;
            const isBeta = target.channel === 'beta';
            if (!isBeta && (!res.versionBump || !res.remote?.version))
                return;
            const remoteVer = String(res.remote?.version || '').trim();
            const remoteSha = String(res.remote?.shortSha || '').trim();
            const dedupeKey = isBeta ? `beta:${remoteVer || 'commit'}@${remoteSha}` : `stable:${remoteVer}`;
            const prev = readJsonSafe(updateNotifyStateFile, {});
            if (prev?.lastNotifiedKey === dedupeKey || (!isBeta && prev?.lastNotifiedVersion === remoteVer))
                return;
            const localVer = String(res.local?.version || '').trim();
            const summary = String(res.remote?.commitMessage || '')
                .trim()
                .slice(0, 120);
            const headLine = isBeta
                ? `🧪 AGY哈基米控制台发现 Beta 尝鲜更新：v${localVer} → ${remoteVer ? `v${remoteVer}` : ''}${remoteSha ? ` (${remoteSha})` : ''}`
                : `🚀 AGY哈基米控制台发现新版本：v${localVer} → v${remoteVer}`;
            const msg = [
                headLine,
                summary ? `更新摘要：${summary}` : '',
                '打开 Antigravity 右侧控制台点击顶部更新横幅即可一键无损热更新（白名单、角色卡与猫猫记忆不会丢失）。',
            ]
                .filter(Boolean)
                .join('\n');
            await bot.call('send_private_msg', { user_id: ownerId, message: msg }, { timeoutMs: 15000 });
            atomicWriteJson(updateNotifyStateFile, {
                lastNotifiedKey: dedupeKey,
                lastNotifiedChannel: target.channel,
                lastNotifiedVersion: remoteVer,
                remoteShortSha: remoteSha,
                notifiedAt: Date.now(),
            });
            log(`[updater] 已向主人 QQ 发送${isBeta ? ' Beta' : ''}新版本提醒 (${localVer} -> ${remoteVer || remoteSha})`);
        }
        catch (cause) {
            fallbackChannel.publish('bridge.companion-and-slow-runtime:write:checkAndNotifyOwnerUpdate.atomicWriteJson', cause);
        }
    }
    return { checkAndNotifyOwnerUpdate };
}
export function startMaintenanceTimers(ports, { slowQueueTimer, drainSlowRuntimeQueue }, autoHealWatchdog) {
    const { getCfg, sqliteMemory, runtimeDb, log } = ports;
    let sleepTimer = null;
    let updateNotifyBootTimer = null;
    let updateNotifyInterval = null;
    const { checkAndNotifyOwnerUpdate } = createUpdateCheck(ports);
    if (!slowQueueTimer)
        return checkAndNotifyOwnerUpdate;
    runtimeResources().register('timers', slowQueueTimer, () => {
        clearInterval(slowQueueTimer);
        if (sleepTimer) {
            clearInterval(sleepTimer);
            sleepTimer = null;
        }
        if (updateNotifyBootTimer) {
            clearTimeout(updateNotifyBootTimer);
            updateNotifyBootTimer = null;
        }
        if (updateNotifyInterval) {
            clearInterval(updateNotifyInterval);
            updateNotifyInterval = null;
        }
        try {
            autoHealWatchdog.stop();
        }
        catch (cause) {
            fallbackChannel.publish('bridge.companion-and-slow-runtime:cleanup:createCompanionAndSlowRuntime.stop', cause);
        }
    });
    let lastAutoSleepDay = '';
    sleepTimer = setInterval(() => {
        try {
            if (!allowsBackground())
                return;
            const memCfg = getCfg().socialV2?.memoryV2 ?? {};
            if (memCfg.enabled === false)
                return;
            const d = new Date();
            const targetHour = Number.isFinite(Number(memCfg.sleepHour)) ? Number(memCfg.sleepHour) : 3;
            const dayKey = `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
            const targetMinute = Math.max(0, Math.min(59, Number(memCfg.sleepMinute) || 0));
            if (d.getHours() === targetHour && d.getMinutes() >= targetMinute && lastAutoSleepDay !== dayKey) {
                lastAutoSleepDay = dayKey;
                const last = sqliteMemory.lastSleepTime?.() || 0;
                const scheduled = new Date(d);
                scheduled.setHours(targetHour, targetMinute, 0, 0);
                if (last >= scheduled.getTime())
                    return;
                runtimeDb.enqueueTask({
                    lane: 'slow',
                    taskType: 'sleep_consolidation', payload: { day: dayKey },
                    dedupeKey: `auto-sleep:${dayKey}`,
                    priority: 60,
                });
                void drainSlowRuntimeQueue().catch((err) => log(`[memory-sqlite] 夜间 Sleep 异常: ${messageOf(err)}`));
            }
        }
        catch (cause) {
            fallbackChannel.publish('bridge.companion-and-slow-runtime:notify:createCompanionAndSlowRuntime.enqueueTask', cause);
        }
    }, 30 * 1000);
    sleepTimer.unref?.();
    updateNotifyBootTimer = setTimeout(() => {
        void checkAndNotifyOwnerUpdate();
    }, 35_000);
    updateNotifyBootTimer.unref?.();
    updateNotifyInterval = setInterval(() => {
        void checkAndNotifyOwnerUpdate();
    }, 4 * 60 * 60 * 1000);
    updateNotifyInterval.unref?.();
    return checkAndNotifyOwnerUpdate;
}
