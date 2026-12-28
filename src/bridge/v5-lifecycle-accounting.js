import { createTurnCollector } from '../turn-collector.js';
import { fallbackChannel } from '../runtime-error-telemetry.js';
import { DEFAULT_AGY_MODEL } from '../agy-client.js';
import { GOOGLE_OFFICIAL_PRICE_TABLE, normalizeUsage, priceUsage, resolvePriceTable } from '../model-prices.js';
import { createTokenLedger } from '../token-ledger.js';
export function createUsageLedger({ getCfg, getIsAgyBackend, TOKEN_USAGE_FILE, log, reverse, learnerSessions, getSlangLearnerSessionId, getApi, runtimeDb, }) {
    const cfgInit = getCfg();
    const priceTable = resolvePriceTable(cfgInit.pricing ?? null, getIsAgyBackend() ? GOOGLE_OFFICIAL_PRICE_TABLE : undefined);
    const tokenLedger = createTokenLedger({
        file: TOKEN_USAGE_FILE,
        log: (...args) => log(...args),
        priceTable,
        resolveKey: (sessionId) => reverse.get(sessionId) ??
            (String(sessionId || '').startsWith('bili-') || String(sessionId || '').startsWith('ext:')
                ? String(sessionId)
                : learnerSessions.has(sessionId) || (getSlangLearnerSessionId() && sessionId === getSlangLearnerSessionId())
                    ? 'internal:黑话学习'
                    : undefined),
    });
    const sessionModels = new Map();
    const nominalModel = () => {
        const cfg = getCfg();
        if (getIsAgyBackend()) {
            const liveDefault = getApi()?.getLiveStatus?.()?.defaultModel;
            return liveDefault || cfg.agy?.model || DEFAULT_AGY_MODEL;
        }
        return cfg.dsh?.model || 'deepseek-flash';
    };
    try {
        const curBill = runtimeDb?.queryDailyBill?.({ days: 365 });
        if (runtimeDb && curBill && (Number(curBill.totals?.turns) || 0) === 0) {
            const samples = tokenLedger.recent(500);
            for (const s of samples) {
                runtimeDb.recordTokenTurn({
                    sessionKey: String(s.key || s.sessionId || 'unknown'),
                    model: String(s.model || nominalModel() || 'unknown'),
                    turns: 1,
                    inputTokens: Number(s.cacheMiss) || 0,
                    cacheReadTokens: Number(s.cacheHit) || 0,
                    cacheWriteTokens: Number(s.cacheWrite) || 0,
                    outputTokens: Number(s.output) || 0,
                    reasoningTokens: Number(s.reasoning) || 0,
                    estimatedCost: Number(s.cost) || 0,
                    at: Number(s.time) || Date.now(),
                });
            }
        }
    }
    catch (cause) {
        fallbackChannel.publish('bridge.token-and-mode-lifecycle:fallback:createTokenAndModeLifecycle.queryDailyBill', cause);
    }
    function rememberModel(sessionId, selection) {
        const model = selection?.model;
        if (typeof model === 'string' && model) {
            sessionModels.set(sessionId, { model, provider: selection?.provider });
        }
    }
    return { rememberModel, sessionModels, tokenLedger, nominalModel, priceTable };
}
export function createAccounting({ runtimeDb, reverse, log, collectors, v2TurnStartAt, TURN_BUSY_LEASE_MS, RESTORED_TURN_GRACE_MS, getCfg, }, { rememberModel, sessionModels, tokenLedger, nominalModel, priceTable }) {
    function recordSessionUsage(sessionId, event) {
        try {
            if (event?.type === 'model/selection')
                rememberModel(sessionId, event.data);
            const known = sessionModels.get(sessionId);
            const effectiveModel = event?.data?.usage?.model ?? known?.model;
            tokenLedger.ingestEvent({
                sessionId,
                event,
                ...(effectiveModel !== undefined ? { model: effectiveModel } : {}),
                ...(event.data?.provider !== undefined || known?.provider !== undefined ? { provider: event.data?.provider ?? known?.provider } : {}),
            });
            if (event?.type === 'assistant/message' && event?.data?.usage && runtimeDb) {
                const u = event.data.usage;
                const buckets = normalizeUsage({
                    inputTokens: Number(u.inputTokens ?? u.input_tokens ?? 0) || 0,
                    cacheReadTokens: Number(u.cacheReadTokens ?? u.cache_read_tokens ?? 0) || 0,
                    cacheWriteTokens: Number(u.cacheWriteTokens ?? u.cache_write_tokens ?? 0) || 0,
                    outputTokens: Number(u.outputTokens ?? u.output_tokens ?? 0) || 0,
                    reasoningTokens: Number(u.reasoningTokens ?? u.thinking_tokens ?? 0) || 0,
                });
                if (buckets.cacheMiss || buckets.cacheHit || buckets.cacheWrite || buckets.output || buckets.reasoning) {
                    const resolvedKey = reverse.get(sessionId) || String(sessionId || 'unknown');
                    const modLabel = String(effectiveModel || nominalModel() || 'unknown');
                    const nowAt = Date.now();
                    const priced = priceUsage(buckets, { model: modLabel, at: nowAt, table: priceTable });
                    runtimeDb.recordTokenTurn({
                        sessionKey: resolvedKey,
                        model: modLabel,
                        turns: 1,
                        inputTokens: buckets.cacheMiss,
                        cacheReadTokens: buckets.cacheHit,
                        cacheWriteTokens: buckets.cacheWrite,
                        outputTokens: buckets.output,
                        reasoningTokens: buckets.reasoning,
                        estimatedCost: Number(priced?.cost?.total) || 0,
                        at: nowAt,
                    });
                }
            }
        }
        catch (error) {
            log('token 账本：摄入事件失败', error?.message ?? error);
        }
    }
    function rebuildInFlightCollector(sessionId, records) {
        if (!Array.isArray(records) || !records.length)
            return;
        const eventOf = (entry) => ('event' in entry ? entry.event : entry);
        const open = new Set();
        for (const entry of records) {
            const event = eventOf(entry);
            if (event?.type === 'turn/start')
                open.add(event.data?.turn);
            else if (event?.type === 'turn/end')
                open.delete(event.data?.turn);
        }
        if (!open.size)
            return;
        const collector = createTurnCollector();
        let restored = 0;
        for (const entry of records) {
            const event = eventOf(entry);
            if (event?.type !== 'turn/start' && event?.type !== 'assistant/message')
                continue;
            if (!open.has(event.data?.turn))
                continue;
            collector.push(event);
            restored += 1;
        }
        if (!restored)
            return;
        collectors.set(sessionId, collector);
        if (!v2TurnStartAt.has(sessionId)) {
            v2TurnStartAt.set(sessionId, Date.now() - (TURN_BUSY_LEASE_MS - RESTORED_TURN_GRACE_MS));
        }
        log(`重连后恢复了进行中的回合（${sessionId}，turn ${[...open].join(',')}）`);
    }
    function recordSessionSnapshot(sessionId, snapshot) {
        try {
            if (!snapshot)
                return;
            const cfg = getCfg();
            const selection = snapshot.projections?.values?.modelSelection;
            rememberModel(sessionId, selection?.lastUsed ?? selection?.pending ?? null);
            const known = sessionModels.get(sessionId);
            tokenLedger.ingestBaseline({
                sessionId,
                ...(snapshot.projections ? { projection: snapshot.projections } : {}),
                at: Date.now(),
                model: known?.model ?? nominalModel(),
                ...(known?.provider !== undefined || cfg.dsh?.provider !== undefined ? { provider: known?.provider ?? cfg.dsh?.provider } : {}),
            });
            tokenLedger.ingestSnapshotRecords({ sessionId, records: snapshot.records ?? [] });
            rebuildInFlightCollector(sessionId, snapshot.records);
        }
        catch (error) {
            log('token 账本：处理会话快照失败', error?.message ?? error);
        }
    }
    return { recordSessionUsage, recordSessionSnapshot, rebuildInFlightCollector };
}
