import { getAffectionBeijingDate } from '../affection-system.js';
import { groundSleepFact } from '../cat-memory-v20.js';
import { filterEventsWithAntiFeedbackFirewall } from '../memory/text-and-member-heuristics.js';
import { recordOperationFailure } from '../runtime-error-telemetry.js';
import { createNightlyPass } from './sleep-nightly.js';
function counters() {
    const llmFactsAdded = 0;
    const llmScopesProcessed = 0;
    const watermarkBatchesAdvanced = 0;
    const diariesUpdated = 0;
    const dlqEnqueued = 0;
    const firewallDropped = 0;
    const groundingDropped = 0;
    return {
        firewallDropped,
        llmScopesProcessed,
        groundingDropped,
        llmFactsAdded,
        diariesUpdated,
        watermarkBatchesAdvanced,
        dlqEnqueued,
    };
}
function persistSummary(ports, totals, sc, events, out, nowMs, maxEventTs, maxEventId) {
    const { writeAudit, addFact, saveGroupMemory, getWikiPage, upsertWikiPageRow } = ports;
    const privM = /^(?:(?:qq|wechat):)?private:(\d+)/i.exec(sc);
    const isPriv = Boolean(privM);
    const ownerUid = privM ? privM[1] : '';
    const batchFacts = [];
    for (const f of Array.isArray(out?.facts) ? out.facts : []) {
        const gCheck = groundSleepFact(f?.content, events);
        if (!gCheck.ok) {
            totals.groundingDropped += 1;
            writeAudit('ground_reject', 'fact', sc, '', `${gCheck.reason}: ${String(f?.content || '').slice(0, 72)}`, nowMs);
            continue;
        }
        const added = addFact({
            scope: sc,
            kind: 'llm_sleep',
            source: 'sleep_llm',
            groupSourceIds: events.filter(e => !e.isSelf).map(e => e.id),
            category: f.category || '其他',
            factKey: f.factKey || '',
            ownerUid: f.ownerUid || ownerUid,
            visibility: isPriv ? 'dm' : 'public',
            content: f.content,
            hooks: f.hooks,
            quote: gCheck.quote,
            importance: f.importance || 3,
            nowMs,
        });
        if (added.ok && !added.merged)
            totals.llmFactsAdded += 1;
        if (added.ok && f.content)
            batchFacts.push(f);
    }
    if (!isPriv && out?.summary) {
        saveGroupMemory({ scope: sc, summary: out.summary, nowMs });
    }
    if (out?.summary || batchFacts.length > 0) {
        const diaryDate = getAffectionBeijingDate(maxEventTs || nowMs);
        const diaryKey = `diary:${sc}:${diaryDate}`;
        const prevDiary = getWikiPage(diaryKey);
        const diaryTitle = `${diaryDate} · ${isPriv ? '私聊日记' : '群聊纪要'} (${sc})`;
        const sectionLines = [
            `<!-- llm-diary -->`,
            `# ${diaryTitle}`,
            '',
            out?.summary ? `## 阶段对话纪要\n${String(out.summary).trim()}\n` : '',
            batchFacts.length
                ? `## 新提炼事实\n${batchFacts.map((bf) => `- [${bf.category || '记录'}${bf.factKey ? ` · ${bf.factKey}` : ''}] ${bf.content}`).join('\n')}\n`
                : '',
        ].filter(Boolean);
        const mergedMd = prevDiary && prevDiary.markdown && prevDiary.markdown.includes('<!-- llm-diary -->')
            ? `${prevDiary.markdown.trim()}\n\n### 增量批次 (#${maxEventId})\n${out?.summary ? `${String(out.summary).trim()}\n` : ''}${batchFacts.map((bf) => `- ${bf.content}`).join('\n')}`.slice(0, 4000)
            : sectionLines.join('\n');
        if (upsertWikiPageRow({
            wikiKey: diaryKey,
            kind: 'diary',
            scope: sc,
            title: diaryTitle,
            markdown: mergedMd,
            factCount: (prevDiary?.factCount || 0) + batchFacts.length,
            nowMs,
        })) {
            totals.diariesUpdated += 1;
        }
    }
}
async function processScope(ports, totals, row, pass) {
    const { getWatermark, db, setWatermark, enqueueDlq, log } = ports;
    const { llmConsolidate, nowMs, firstRunWindowMs, sliceLimit, batchCap, offThreadSanitizeFn } = pass;
    const sc = String(row.scope || '').trim();
    if (!sc)
        return;
    let cursorId = Math.max(Number(row.wm_id) || 0, getWatermark(sc)?.lastEventId || 0);
    if (cursorId <= 0) {
        const anchor = db
            .prepareCached(`
            SELECT id FROM raw_events
            WHERE scope = ? AND created_at >= ?
            ORDER BY id DESC LIMIT 1 OFFSET 239
          `)
            .get(sc, firstRunWindowMs);
        if (anchor?.id)
            cursorId = Math.max(0, Number(anchor.id) - 1);
    }
    let scopeProcessed = false;
    for (let bIdx = 0; bIdx < batchCap; bIdx += 1) {
        const rawEvents = db
            .prepareCached(`
            SELECT id, user_id AS userId, nickname, text, is_self AS isSelf, created_at AS createdAt
            FROM raw_events
            WHERE scope = ? AND id > ? AND (? > 0 OR created_at >= ?)
            ORDER BY id ASC
            LIMIT ?
          `)
            .all(sc, cursorId, cursorId, firstRunWindowMs, sliceLimit);
        if (!rawEvents.length)
            break;
        const nonSelfInSlice = rawEvents.filter((e) => !e.isSelf).length;
        // A long run of self messages must not permanently block later human messages.
        if (nonSelfInSlice < (bIdx === 0 ? 4 : 3) && rawEvents.length < sliceLimit)
            break;
        const maxEventId = Number(rawEvents[rawEvents.length - 1].id) || 0;
        const maxEventTs = Number(rawEvents[rawEvents.length - 1].createdAt) || nowMs;
        let events = [];
        if (typeof offThreadSanitizeFn === 'function') {
            try {
                const off = await offThreadSanitizeFn(rawEvents);
                events = Array.isArray(off?.events) ? off.events : [];
                totals.firewallDropped += Number(off?.strippedSelfSpeculation) || 0;
            }
            catch {
                const fw = filterEventsWithAntiFeedbackFirewall(rawEvents);
                events = fw.events;
                totals.firewallDropped += fw.droppedBotMessages;
            }
        }
        else {
            const fw = filterEventsWithAntiFeedbackFirewall(rawEvents);
            events = fw.events;
            totals.firewallDropped += fw.droppedBotMessages;
        }
        if (!events.some((e) => !e.isSelf)) {
            setWatermark(sc, { lastEventId: maxEventId, lastEventTs: maxEventTs, nowMs });
            cursorId = maxEventId;
            continue;
        }
        // An erase operation can invalidate the L0 batch while the model is
        // running. Retry from the unchanged watermark rather than restoring deleted data.
        const sourceIds = rawEvents.map((e) => e.id);
        const stillExists = () => Number(db
            .prepareCached(`SELECT COUNT(*) AS c FROM raw_events WHERE id IN (${sourceIds.map(() => '?').join(',')})`)
            .get(...sourceIds)?.c) === sourceIds.length;
        try {
            if (!stillExists())
                break;
            const out = await llmConsolidate({ scope: sc, events });
            if (!stillExists())
                break;
            if (!scopeProcessed) {
                totals.llmScopesProcessed += 1;
                scopeProcessed = true;
            }
            persistSummary(ports, totals, sc, events, out, nowMs, maxEventTs, maxEventId);
            setWatermark(sc, { lastEventId: maxEventId, lastEventTs: maxEventTs, nowMs });
            totals.watermarkBatchesAdvanced += 1;
            cursorId = maxEventId;
        }
        catch (err) {
            if (!stillExists())
                break;
            const errMsg = err instanceof Error ? err.message : String(err);
            const dlqRes = enqueueDlq({
                taskType: 'sleep_scope_llm',
                scope: sc,
                payload: { scope: sc, events, maxEventId, maxEventTs },
                errorMessage: errMsg,
                nowMs,
            });
            if (dlqRes.ok)
                totals.dlqEnqueued += 1;
            log(`[memory-sqlite] Sleep LLM 归纳会话 ${sc} 失败，水位保持在 #${cursorId}，已转入 DLQ (#${dlqRes.id ?? '?'}): ${errMsg}`);
            break;
        }
    }
}
export function createNightlyPasses(ports) {
    const { db, isClosed, syncMissingEmbeddings, rebuildWikiPages } = ports;
    const runSleepConsolidation = createNightlyPass(ports);
    async function runSleepConsolidationAsync({ nowMs = Date.now(), maxRawEvents = 8000, llmConsolidate = null, embedFn = null, embedModel = '', maxScopes = 4, batchSize = 45, maxBatchesPerScope = 2, offThreadSanitizeFn = null, } = {}) {
        const base = runSleepConsolidation({ nowMs, maxRawEvents });
        if (isClosed()) {
            return {
                ...base,
                llmFactsAdded: 0,
                llmScopesProcessed: 0,
                watermarkBatchesAdvanced: 0,
                diariesUpdated: 0,
                embeddingsSynced: 0,
                dlqEnqueued: 0,
                firewallDropped: 0,
                groundingDropped: 0,
            };
        }
        const totals = counters();
        if (typeof llmConsolidate === 'function') {
            const firstRunWindowMs = nowMs - 7 * 24 * 60 * 60 * 1000;
            const scopeCap = Math.min(10, Math.max(1, Math.round(Number(maxScopes) || 4)));
            const sliceLimit = Math.min(120, Math.max(15, Math.round(Number(batchSize) || 60)));
            const batchCap = Math.min(5, Math.max(1, Math.round(Number(maxBatchesPerScope) || 2)));
            const candidateScopes = db
                .prepareCached(`
        SELECT r.scope,
               COALESCE(w.last_event_id, 0) AS wm_id,
               COUNT(*) AS pending_cnt
        FROM raw_events r
        LEFT JOIN memory_watermarks w ON w.scope = r.scope
        WHERE r.is_self = 0
          AND r.id > COALESCE(w.last_event_id, 0)
          AND (COALESCE(w.last_event_id, 0) > 0 OR r.created_at >= ?)
          AND (
            r.scope LIKE 'group:%' OR r.scope LIKE 'private:%'
            OR r.scope LIKE 'qq:group:%' OR r.scope LIKE 'qq:private:%'
            OR r.scope LIKE 'wechat:group:%' OR r.scope LIKE 'wechat:private:%'
          )
        GROUP BY r.scope
        HAVING pending_cnt >= 4
        ORDER BY pending_cnt DESC
        LIMIT ?
      `)
                .all(firstRunWindowMs, scopeCap);
            for (const row of candidateScopes) {
                await processScope(ports, totals, row, {
                    llmConsolidate,
                    nowMs,
                    firstRunWindowMs,
                    sliceLimit,
                    batchCap,
                    offThreadSanitizeFn,
                });
            }
            if (totals.llmFactsAdded > 0 || totals.diariesUpdated > 0) {
                try {
                    rebuildWikiPages({ nowMs, maxPages: 30 });
                }
                catch (error) {
                    recordOperationFailure('memory.consolidation', 'rebuildNightlyWiki', error);
                }
            }
        }
        let embeddingsSynced = 0;
        if (typeof embedFn === 'function') {
            const syncRes = await syncMissingEmbeddings({ embedFn, modelName: embedModel, limit: 60 });
            embeddingsSynced = syncRes.embedded || 0;
        }
        const { firewallDropped, llmScopesProcessed, groundingDropped, llmFactsAdded, diariesUpdated, watermarkBatchesAdvanced, dlqEnqueued, } = totals;
        return {
            ...base,
            llmFactsAdded,
            llmScopesProcessed,
            watermarkBatchesAdvanced,
            diariesUpdated,
            embeddingsSynced,
            dlqEnqueued,
            firewallDropped,
            groundingDropped,
        };
    }
    return { runSleepConsolidation, runSleepConsolidationAsync };
}
