import { fallbackChannel } from '../runtime-error-telemetry.js';
import { buildResearchPrompt, parseResearchJson, normalizeSlangScope, SLANG_STATUS } from '../slang-learner.js';
import { messageOf } from './v5-media-contracts.js';
function applyResearchResults(ports, targets, liveSlang, results, normMatchKey) {
    const { log, cfg, saveSlangStore } = ports;
    let updatedCount = 0;
    for (const r of results) {
        const target = targets.find((e) => e.content === r.content) || targets.find((e) => normMatchKey(e.content) === normMatchKey(r.content));
        const entry = target && liveSlang.find((e) => e.id === target.id && normalizeSlangScope(e.scope) === normalizeSlangScope(target.scope));
        if (!entry)
            continue;
        if (r.confirmed !== true) {
            entry.lastInferenceCount = entry.count;
            entry.updatedAt = new Date().toISOString();
            log(`黑话研究：${entry.content} 未确认，保留候选待后续积累`);
            continue;
        }
        if (r.meaning)
            entry.meaning = r.meaning;
        if (r.usage)
            entry.usage = r.usage;
        if (r.example)
            entry.example = r.example;
        if (r.risk)
            entry.risk = r.risk;
        if (Array.isArray(r.sources) && r.sources.length)
            entry.sources = r.sources
                .map((s) => String(s ?? '').trim())
                .filter(Boolean)
                .slice(0, 10);
        entry.lastInferenceCount = entry.count;
        entry.updatedAt = new Date().toISOString();
        updatedCount += 1;
        const effectiveRiskText = String(entry.risk || '').replace(/(?:避免|防止|切勿|不要|勿|严禁)[^，。；;]*?(?:攻击|暴力|辱骂)/g, '');
        if (cfg.slang?.autoConfirm === true &&
            entry.meaning &&
            !/(?:高风险|严重敏感|涉政|色情|暴力|攻击|辱骂)/i.test(effectiveRiskText) &&
            entry.status !== SLANG_STATUS.CONFIRMED) {
            entry.status = SLANG_STATUS.CONFIRMED;
            log(`黑话研究：${entry.content} 已自动确认生效`);
        }
    }
    saveSlangStore();
    if (results.length > 0 && updatedCount === 0) {
        log(`黑话研究：解析到 ${results.length} 条结果但均未填写有效解释或未匹配到候选词`);
    }
    else {
        log(`黑话研究：已更新 ${updatedCount} 条候选解释`);
    }
}
export function createSlangResearch(ports) {
    const { cfg, getDshReady, slangResearchingIds, ensureSlangLearnerSession, log, api, isAgyBackend, waitLearnerTurn, getSlangEntries, invalidateSlangLearnerSession, } = ports;
    const slangEntries = [];
    // 更新本地 AI 认知（含义/标签/用法）。
    async function runSlangResearch(candidates) {
        if (!candidates?.length)
            return;
        if (cfg.slang?.enabled === false)
            return;
        if (!getDshReady?.())
            return;
        const batches = new Map();
        for (const entry of candidates) {
            if (!entry)
                continue;
            const scope = normalizeSlangScope(entry.scope);
            if (!batches.has(scope))
                batches.set(scope, []);
            batches.get(scope).push(entry);
        }
        if (batches.size > 1) {
            // Each scope owns the same learner slot until its reply has been consumed.
            for (const batch of batches.values())
                await runSlangResearch(batch);
            return;
        }
        const targets = candidates.filter((e) => e && !slangResearchingIds.has(e.id));
        if (!targets.length)
            return;
        // Automatic research can combine two batches after local pre-screening.
        const MAX_RESEARCH_BATCH = 3;
        const batchSize = cfg.slang?.autoResearch === true ? MAX_RESEARCH_BATCH * 2 : MAX_RESEARCH_BATCH;
        if (targets.length > batchSize) {
            for (let i = 0; i < targets.length; i += batchSize) {
                await runSlangResearch(targets.slice(i, i + batchSize));
            }
            return;
        }
        for (const e of targets)
            slangResearchingIds.add(e.id);
        let sessionId;
        try {
            sessionId = await ensureSlangLearnerSession(targets[0].scope);
        }
        catch (error) {
            for (const e of targets)
                slangResearchingIds.delete(e.id);
            log('黑话研究会话创建失败:', messageOf(error));
            return;
        }
        const normMatchKey = (s) => String(s ?? '')
            .trim()
            .replace(/^["'「『【]+|["'」』】]+$/g, '')
            .toLowerCase();
        const promptText = buildResearchPrompt(targets);
        // A local engine may emit turn/end before prompt() acknowledges the request.
        let waiter;
        try {
            waiter = waitLearnerTurn(sessionId, 180000);
            const reply = waiter.catch((error) => ({ error }));
            const accepted = await api.sessions.prompt({
                sessionId,
                mode: 'queue',
                content: [{ type: 'text', text: promptText }],
                ...(isAgyBackend ? { priority: 'background' } : {}),
            });
            if (!accepted.result.ok) {
                log(`黑话研究被拒: ${accepted.result.error.code}: ${accepted.result.error.message}`);
                return;
            }
            const output = await reply;
            waiter = undefined;
            if (typeof output !== 'string')
                throw output.error;
            const results = parseResearchJson(output);
            const liveSlang = typeof getSlangEntries === 'function' ? getSlangEntries() : slangEntries;
            applyResearchResults(ports, targets, liveSlang, results, normMatchKey);
        }
        catch (error) {
            const errMsg = String(messageOf(error));
            if (/turn 超时|timeout/i.test(errMsg)) {
                try {
                    await api.stopSessionWork?.(sessionId);
                }
                catch (cause) {
                    fallbackChannel.publish('bridge.v2-media-and-voice-actions:cleanup:runSlangResearch.stopSessionWork', cause);
                }
            }
            else if (/会话不存在|session.*not found|unknown session|404/i.test(errMsg)) {
                invalidateSlangLearnerSession();
            }
            log('黑话研究失败:', errMsg);
        }
        finally {
            waiter?.cancel?.('黑话任务未获受理');
            for (const e of targets)
                slangResearchingIds.delete(e.id);
            if (isAgyBackend && sessionId) {
                try {
                    api.rotateSessionConversation?.(sessionId, 'slang_stateless_reset');
                }
                catch (cause) {
                    fallbackChannel.publish('bridge.v2-media-and-voice-actions:fallback:runSlangResearch.rotateSessionConversation', cause);
                }
            }
        }
    }
    return runSlangResearch;
}
