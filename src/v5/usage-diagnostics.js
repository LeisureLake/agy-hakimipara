import { fallbackChannel } from '../runtime-error-telemetry.js';
import { createMemoryAndLoopMonitor, buildSanitizedDiagnosticBundle, createStabilityMaintenanceScheduler, } from '../runtime-stability.js';
import { getFallbackReasons, getFallbackCounts, getSoftErrorSnapshot } from '../runtime-error-telemetry.js';
import { estimatePreToggleSavings } from '../prompt-audit.js';
import { runSystemDoctor } from '../doctor.js';
import { cleanupArchivedCatConversations } from '../client-ls-maintenance.js';
import { getClientLsHostStatus, probeClientLsSpeedupHealth, unregisterCatClientConversation } from '../client-ls-runner.js';
export async function handleUsage(input) {
    const { cfg, promptAudit, runtimeMetrics, silenceJudge, priceTable, getDefaultModel, req, url, sendJson } = input;
    const buildSavingsSnapshot = (searchParams = null) => {
        const overrides = {};
        if (searchParams) {
            const dt = Number(searchParams.get('dailyTurns'));
            if (Number.isFinite(dt) && dt > 0)
                overrides.dailyTurns = dt;
            const sm = String(searchParams.get('silenceMode') ?? '').trim();
            if (['off', 'shadow', 'active'].includes(sm))
                overrides.silenceMode = sm;
            const mct = Number(searchParams.get('maxContextTokens'));
            if (Number.isFinite(mct) && mct > 0)
                overrides.maxContextTokens = mct;
        }
        return estimatePreToggleSavings({
            cfg,
            auditReport: promptAudit?.getReport?.({ limit: 20 }) || null,
            runtimeMetrics: runtimeMetrics?.getSnapshot?.() || null,
            silenceStats: silenceJudge?.getStats?.() || null,
            priceTable,
            modelId: typeof getDefaultModel === 'function' ? getDefaultModel() : cfg?.agy?.model || '',
            overrides,
        });
    };
    if (req.method === 'GET' && url.pathname === '/api/usage/prompt-audit') {
        if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
            sendJson({ ok: false, error: '该接口仅控制台可用' }, 403);
            return true;
        }
        const key = String(url.searchParams.get('key') ?? '').trim();
        const limit = Math.min(40, Math.max(1, Number(url.searchParams.get('limit')) || 20));
        sendJson({
            ok: true,
            ...promptAudit.getReport({ key, limit }),
            savingsEstimate: buildSavingsSnapshot(null),
        });
        return true;
    }
    if (req.method === 'GET' && url.pathname === '/api/usage/savings-estimate') {
        if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
            sendJson({ ok: false, error: '该接口仅控制台可用' }, 403);
            return true;
        }
        sendJson({ ok: true, ...buildSavingsSnapshot(url.searchParams) });
        return true;
    }
    return handleTokenReports(input);
}
function resetUsage({ tokenLedger, runtimeDb, sendJson, log }) {
    try {
        if (runtimeDb?.resetTokenRollups)
            runtimeDb.resetTokenRollups(tokenLedger.reset);
        else
            tokenLedger.reset();
    }
    catch (cause) {
        fallbackChannel.publish('routes.usage-and-system:cleanup:handleUsageAndSystemRoutes.resetTokenRollups', cause);
        sendJson({ ok: false, error: '账本或日汇总重置失败，请检查磁盘和数据库占用后重试' }, 503);
        return true;
    }
    log('控制台：token 用量账本已重置');
    sendJson({ ok: true });
    return true;
}
function handleTokenReports({ url, req, sendJson, tokenLedger, runtimeDb, priceTable, log }) {
    if (url.pathname === '/api/tokens/summary' || url.pathname.startsWith('/api/tokens/')) {
        if (req.headers['x-agent-token']) {
            sendJson({ ok: false, error: '该接口仅控制台可用' }, 403);
            return true;
        }
        if (req.method === 'GET' && url.pathname === '/api/tokens/summary') {
            const limit = Math.min(500, Math.max(1, Number(url.searchParams.get('limit')) || 200));
            sendJson({ ...tokenLedger.summary({ limit }), ledger: tokenLedger.stats() });
            return true;
        }
        if (req.method === 'GET' && url.pathname === '/api/tokens/series') {
            const hours = Math.min(24 * 90, Math.max(1, Number(url.searchParams.get('hours')) || 24));
            const maxBuckets = Math.min(120, Math.max(6, Number(url.searchParams.get('buckets')) || 48));
            sendJson(tokenLedger.series({ hours, maxBuckets }));
            return true;
        }
        if (req.method === 'GET' && url.pathname === '/api/tokens/turns') {
            const key = String(url.searchParams.get('key') ?? '').trim();
            const limit = Math.min(1000, Math.max(1, Number(url.searchParams.get('limit')) || 200));
            const detail = tokenLedger.conversation(key, { turnLimit: limit });
            if (!detail) {
                sendJson({ ok: false, error: '未找到该会话的用量记录' }, 404);
                return true;
            }
            sendJson(detail);
            return true;
        }
        if (req.method === 'GET' && url.pathname === '/api/tokens/daily-bill') {
            const days = Math.min(365, Math.max(1, Number(url.searchParams.get('days')) || 14));
            const key = String(url.searchParams.get('key') ?? '').trim();
            const bill = runtimeDb && typeof runtimeDb.queryDailyBill === 'function'
                ? runtimeDb.queryDailyBill({ days, sessionKey: key, scopeRanking: true })
                : {
                    minDay: '',
                    days: [],
                    bySession: [],
                    totals: {
                        turns: 0,
                        inputTokens: 0,
                        cacheReadTokens: 0,
                        outputTokens: 0,
                        cacheHitRatePct: 0,
                        estimatedCost: 0,
                    },
                };
            sendJson({ ok: true, symbol: priceTable?.symbol || '¥', ...bill });
            return true;
        }
        if (req.method === 'GET' && url.pathname === '/api/tokens/recent') {
            const limit = Math.min(500, Math.max(1, Number(url.searchParams.get('limit')) || 50));
            sendJson({ ok: true, symbol: priceTable.symbol, entries: tokenLedger.recent(limit) });
            return true;
        }
        if (req.method === 'POST' && url.pathname === '/api/tokens/reset') {
            return resetUsage({ tokenLedger, runtimeDb, sendJson, log });
        }
        sendJson({ ok: false, error: 'not found' }, 404);
        return true;
    }
    return false;
}
export async function handleDiagnostics(input) {
    const { req, url, ROOT, cfg, sqliteMemory, runtimeDb, isOnebotConnected, sendJson, ctx, log, getLocalVersionInfo, elasticRollover, } = input;
    if (req.method === 'GET' && url.pathname === '/api/system/doctor') {
        const report = await runSystemDoctor({
            rootDir: ROOT,
            cfg,
            sqliteMemory,
            runtimeDb,
            onebotConnected: typeof isOnebotConnected === 'function' ? Boolean(isOnebotConnected()) : null,
        });
        sendJson(report);
        return true;
    }
    if (req.method === 'GET' && url.pathname === '/api/system/stability-diagnostics') {
        const monitor = ctx.stability?.memoryMonitor ?? createMemoryAndLoopMonitor();
        const scheduler = ctx.stability?.scheduler ??
            createStabilityMaintenanceScheduler({ memoryMonitor: monitor, sqliteMemory, log });
        monitor.sampleNow();
        const memHealth = monitor.getHealthSummary();
        const runMaint = url.searchParams.get('maintain') === '1';
        const sqliteHealth = runMaint ? scheduler.runMaintenanceNow() : scheduler.getLastMaintenance();
        if (!ctx.stability)
            scheduler.stop();
        const bundle = buildSanitizedDiagnosticBundle({
            version: (await getLocalVersionInfo?.())?.version || '',
            memoryHealth: memHealth,
            sqliteHealth,
            queueStats: typeof ctx.slowWorkerPool?.stats === 'function' ? ctx.slowWorkerPool.stats() : null,
            pluginStats: typeof ctx.extensionManager?.getDiagnostics === 'function'
                ? ctx.extensionManager.getDiagnostics()
                : null,
            recentErrors: getSoftErrorSnapshot()?.recent || [],
            redactFn: ctx.redactSensitiveText || ((s) => String(s ?? '')),
        });
        sendJson({
            ok: true,
            diagnostics: {
                ...bundle,
                silenceJudgeStats: typeof ctx.silenceJudge?.getStats === 'function' ? ctx.silenceJudge.getStats() : null,
                startupRecovery: ctx.stability?.startupRecovery ?? null,
            },
        });
        return true;
    }
    if (req.method === 'GET' && url.pathname === '/api/system/runtime-queue') {
        sendJson({
            softErrors: getSoftErrorSnapshot(),
            fallbackCounts: getFallbackCounts(),
            fallbackReasons: getFallbackReasons(),
            ok: true,
            runtimeQueue: runtimeDb?.getQueueStats?.() || null,
            elasticRollover: elasticRollover?.getPoolStats?.() || null,
            memoryDlq: sqliteMemory?.getDlqStats?.() || null,
        });
        return true;
    }
    return handleClientMaintenance(input);
}
async function handleClientMaintenance({ cfg, runtimeMetrics, req, url, sendJson, readBody, log, resolveStateDir, collectLiveActiveConvIds, discoverClientLanguageServer, callClientLsRpc, appendActivity, }) {
    const buildFastPathSummary = () => {
        const fp = cfg?.socialV2?.fastPath && typeof cfg.socialV2.fastPath === 'object' ? cfg.socialV2.fastPath : {};
        return {
            enabled: fp.enabled !== false,
            clientLsSlimMcp: fp.clientLsSlimMcp !== false,
            streamFirstBubble: fp.streamFirstBubble !== false,
            streamSentenceSplit: fp.streamSentenceSplit !== false,
            compactGroupLifePrompt: fp.compactGroupLifePrompt !== false,
            simpleQuestionCompact: fp.simpleQuestionCompact === true,
            promptDiet: fp.promptDiet !== false,
            debouncePrewarm: fp.debouncePrewarm !== false,
            punctFastDebounce: fp.punctFastDebounce !== false,
            directAtTurbo: fp.directAtTurbo === true,
            adaptiveQuestions: fp.adaptiveQuestions !== false,
            adaptiveMerge: fp.adaptiveMerge !== false,
            smartMergeCadence: fp.smartMergeCadence !== false,
            dynamicPromptBudget: fp.dynamicPromptBudget !== false,
            streamClosedShort: fp.streamClosedShort !== false,
            voiceQueueOverlap: fp.voiceQueueOverlap !== false,
            lazyToolGuides: fp.lazyToolGuides !== false,
            asyncVisionBackfill: fp.asyncVisionBackfill !== false,
            scopedReadOnlyMcp: fp.scopedReadOnlyMcp ?? 'auto',
        };
    };
    const speedupSnapshot = () => {
        const metrics = runtimeMetrics?.getSnapshot?.()?.clientLsSpeedup || null;
        return {
            backendMode: String(cfg?.agy?.backendMode || 'auto'),
            actualBackend: metrics?.actualBackend ?? null,
            fastPath: buildFastPathSummary(),
            metrics,
        };
    };
    if (req.method === 'GET' && url.pathname === '/api/system/client-ls-speedup') {
        sendJson({
            ok: true,
            ...speedupSnapshot(),
            hostStatus: getClientLsHostStatus(),
        });
        return true;
    }
    if (req.method === 'POST' && url.pathname === '/api/system/client-ls-speedup/bench') {
        try {
            let body = {};
            try {
                body = (await readBody()) || {};
            }
            catch {
                body = {};
            }
            const probe = await probeClientLsSpeedupHealth({
                refreshMcp: body?.refreshMcp === true,
                log,
            });
            sendJson({
                ok: true,
                ...speedupSnapshot(),
                hostStatus: getClientLsHostStatus(),
                probe,
            });
        }
        catch (caught) {
            const err = caught;
            sendJson({ ok: false, error: err?.message ?? String(err) }, 500, { safeError: true });
        }
        return true;
    }
    if (req.method === 'POST' && url.pathname === '/api/system/cleanup-archived-sessions') {
        try {
            let body = {};
            try {
                body = (await readBody()) || {};
            }
            catch {
                body = {};
            }
            const olderThanHours = Math.max(0, Number(body?.olderThanHours) || 0);
            const out = await cleanupArchivedCatConversations({
                stateDir: resolveStateDir(),
                getActiveIds: collectLiveActiveConvIds,
                maxAgeMs: olderThanHours > 0 ? olderThanHours * 3600_000 : 0,
                discoverClientLanguageServer,
                callClientLsRpc,
                unregisterSandbox: unregisterCatClientConversation,
                log,
            });
            if (out.ok) {
                log?.(`控制台：一键清理已废弃猫猫归档会话完成（删除 ${out.deleted} 条，跳过活跃 ${out.skippedActive} 条，清理陈旧登记 ${out.prunedStale} 条）`);
                appendActivity?.(`[system] 清理猫猫旧归档会话：删除 ${out.deleted} 条 / 扫描 ${out.scanned} 条`);
            }
            sendJson(out, out.ok ? 200 : 400);
        }
        catch (caught) {
            const err = caught;
            sendJson({ ok: false, error: err?.message ?? String(err) }, 500, { safeError: true });
        }
        return true;
    }
    return false;
}
