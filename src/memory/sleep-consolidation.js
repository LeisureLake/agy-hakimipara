import { publicKnowledgeFilter } from '../v5/sleep-knowledge.js';
import { extractBigramsAndWords } from './text-and-member-heuristics.js';
/**
 * 猫的记忆 — 夜间 4 阶段记忆巩固、立体画像异步归纳与积压消化子模块 (src/memory/sleep-consolidation.js)
 *
 * 从 src/memory-sqlite.js 无环拆出，承载：
 * - runSleepConsolidation / runSleepConsolidationAsync（去重、衰减裁剪、冲突新替旧、Wiki 沉淀）；
 * - getMemberAffinity / getMemberDetail / collectMemberContextBundle；
 * - consolidateMember / consolidateMemberAsync / flushBacklog。
 */
import { createMemberConsolidators } from '../v5/sleep-async-member.js';
import { createNightlyPasses } from '../v5/sleep-batches.js';
import { createProfileCursors } from '../v5/sleep-cursors.js';
import { createMemberQueries } from '../v5/sleep-queries.js';
export { blocksHabitCandidate, HABIT_CORRECTION_CUE, shortHabitEnding } from '../v5/sleep-nightly.js';
export function createSleepConsolidationMethods(ports) {
    const passes = createNightlyPasses(ports);
    const queries = createMemberQueries(ports);
    const profiles = createProfileCursors(ports, queries);
    return {
        ...passes,
        ...queries,
        listStaleProfilesForConsolidation: profiles.listStaleProfilesForConsolidation,
        ...createMemberConsolidators(ports, profiles, queries),
        ...createBacklogMaintenance(ports, passes),
    };
}
function createBacklogMaintenance({ db, isClosed, writeAudit, expandQqCompatibleScopes, maybeRecordConflict }, { runSleepConsolidation }) {
    function scanScopeConflicts(canonSc, nowMs) {
        const compat = expandQqCompatibleScopes(canonSc);
        const rows = db
            .prepareCached(`
      SELECT * FROM memory_facts
      WHERE ${publicKnowledgeFilter('', false)} AND scope IN (${compat.map(() => '?').join(', ')}) AND archived = 0
      ORDER BY updated_at DESC LIMIT 120
    `)
            .all(...compat);
        if (rows.length < 2)
            return 0;
        const bigramMap = new Map();
        for (const r of rows)
            bigramMap.set(r.id, extractBigramsAndWords(r.content));
        let added = 0;
        for (let i = 0; i < rows.length; i += 1) {
            added += maybeRecordConflict(rows[i], rows.slice(i + 1), nowMs, bigramMap);
        }
        return added;
    }
    function listCanonicalFactScopes() {
        const rawScopes = db
            .prepareCached(`SELECT DISTINCT scope FROM memory_facts WHERE archived = 0`)
            .all()
            .map((r) => String(r.scope || '').trim())
            .filter(Boolean);
        return [...new Set(rawScopes.map((sc) => sc.replace(/^qq:(?=(?:group|private):)/i, '')))];
    }
    function flushBacklog({ nowMs = Date.now() } = {}) {
        if (isClosed())
            return { ok: false };
        const sleep = runSleepConsolidation({ nowMs });
        let newConflicts = 0;
        for (const canonSc of listCanonicalFactScopes()) {
            newConflicts += scanScopeConflicts(canonSc, nowMs);
        }
        writeAudit('flush', 'system', 'global', 'all', `消化积压：更新画像 ${sleep.updatedProfiles}，新发现冲突 ${newConflicts}`, nowMs);
        return { ok: true, sleep, newConflicts };
    }
    async function flushBacklogAsync({ nowMs = Date.now() } = {}) {
        if (isClosed())
            return { ok: false };
        const sleep = runSleepConsolidation({ nowMs });
        await new Promise((resolve) => setImmediate(resolve));
        if (isClosed())
            return { ok: false };
        let newConflicts = 0;
        const canonScopes = listCanonicalFactScopes();
        for (let idx = 0; idx < canonScopes.length; idx += 1) {
            if (isClosed())
                return { ok: false };
            newConflicts += scanScopeConflicts(canonScopes[idx], nowMs);
            if ((idx + 1) % 3 === 0 && idx + 1 < canonScopes.length) {
                await new Promise((resolve) => setImmediate(resolve));
            }
        }
        if (isClosed())
            return { ok: false };
        writeAudit('flush', 'system', 'global', 'all', `消化积压：更新画像 ${sleep.updatedProfiles}，新发现冲突 ${newConflicts}`, nowMs);
        return { ok: true, sleep, newConflicts };
    }
    return { flushBacklog, flushBacklogAsync };
}
