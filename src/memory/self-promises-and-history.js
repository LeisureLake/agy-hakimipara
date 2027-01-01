import { publicKnowledgeFilter } from '../v5/sleep-knowledge.js';
import { fallbackChannel } from '../runtime-error-telemetry.js';
/**
 * 猫猫自述事实 (SelfFacts)、约定提醒 (Promises)、纪念日 (SpecialDays)、词图共现 (WordGraph)、
 * 休眠旧事唤醒 (DormantFact) 与 L0 历史检索分页子系统 (src/memory/self-promises-and-history.js)
 */
import { isShortTermStateFact } from '../bm25-search.js';
import { extractSelfFactsFromReply, getOppositeSelfCategory, scoreDormantCandidate, } from '../cat-memory-v20.js';
import { computeNextSpecialDayOccurrence, describeSpecialDayCountdown } from '../lunar-days.js';
import { SENSITIVE_RE } from '../sensitive.js';
import { WordGraph } from '../word-graph.js';
import { jaccardBigram } from './text-and-member-heuristics.js';
import { createHistorySearch, createHistoryReader, expandQqCompatibleScopes, validateHistoryScope, formatHistoryRow, } from '../v5/promise-history.js';
// Keep the existing UNIQUE(scope,category,subject_key) constraint. Neither role changes
// nor a new bot login may update or evict another identity's statements.
function resolveSelfIdentity(scope, identity) {
    const session = /^(?:group|private):\d+$/.test(scope) ? 'qq:' + scope : scope;
    if (!/^(?:(?:qq|wechat):(?:group|private):[^\s:]+|desktop:pet|ext:bot~(?:telegram|discord):[^:\s]+:(?:dm|group):[^:\s]+(?::[^:\s]+)?)$/.test(session))
        return;
    try {
        const role = identity.getRoleName?.(session);
        const account = identity.getSelfAccount ? identity.getSelfAccount(session) : 'local';
        if (typeof role !== 'string' || !role.trim() || typeof account !== 'string' || !account.trim())
            return;
        return { session, key: 'self:v1:' + JSON.stringify([session, account, role]) };
    }
    catch (cause) {
        fallbackChannel.publish('memory.self-promises-and-history:identity', cause);
        return;
    }
}
function createPersonalFacts({ db, isClosed }, identity) {
    const { getRoleText } = identity;
    // Old standalone engines have a single implicit persona. Only that API keeps
    // global capture. The live bridge supplies role and account resolvers.
    const legacy = !identity.getRoleName && !identity.getSelfAccount;
    function readScopes(scope, forPrompt) {
        if (scope.startsWith('self:v1:'))
            return [];
        if (legacy)
            return [...new Set([...expandQqCompatibleScopes(scope), 'global'])];
        // Historical globals remain available for explicit inspection and deletion.
        if (scope === 'global')
            return forPrompt ? [] : ['global'];
        const identityKey = resolveSelfIdentity(scope, identity);
        return identityKey ? [identityKey.key] : [];
    }
    function writeScope(scope, fromEvent, roleText) {
        const session = String(scope || 'global').trim() || 'global';
        if (session.startsWith('self:v1:'))
            return;
        const target = legacy ? { session, key: fromEvent ? 'global' : session } : resolveSelfIdentity(session, identity);
        if (!target)
            return;
        return {
            key: target.key,
            roleText: roleText || (typeof getRoleText === 'function' ? String(getRoleText(target.session) || '') : ''),
        };
    }
    function recordSelfFactsFromReply(replyText = '', { scope = 'global', roleText = '', fromEvent = false, nowMs = Date.now() } = {}) {
        if (isClosed())
            return { ok: false, added: 0, updated: 0, items: [] };
        const target = writeScope(scope, fromEvent, roleText);
        if (!target)
            return { ok: false, added: 0, updated: 0, items: [] };
        const sc = target.key;
        const extracted = extractSelfFactsFromReply(replyText, { roleText: target.roleText });
        if (!extracted.length)
            return { ok: true, added: 0, updated: 0, items: [] };
        const ts = Number(nowMs) || Date.now();
        let added = 0;
        let updated = 0;
        const savedItems = [];
        for (const item of extracted) {
            let wasValue = '';
            const oppCat = getOppositeSelfCategory(item.category);
            if (oppCat) {
                const oppRow = db
                    .prepareCached(`
          SELECT id, category, value, statement FROM cat_self_facts
          WHERE scope = ? AND category = ? AND subject_key = ?
        `)
                    .get(sc, oppCat, item.subjectKey);
                if (oppRow) {
                    wasValue = oppRow.statement || `${oppCat === 'like' ? '喜欢' : '讨厌'}${oppRow.value}`;
                    db.prepareCached('DELETE FROM cat_self_facts WHERE id = ?').run(oppRow.id);
                }
            }
            const curRow = db
                .prepareCached(`
        SELECT id, value, statement, was_value FROM cat_self_facts
        WHERE scope = ? AND category = ? AND subject_key = ?
      `)
                .get(sc, item.category, item.subjectKey);
            if (curRow) {
                const nextWas = item.singleValued && curRow.value !== item.value
                    ? curRow.statement || curRow.value
                    : wasValue || curRow.was_value || '';
                db.prepareCached(`
          UPDATE cat_self_facts
          SET value = ?, statement = ?, was_value = ?, hits = hits + 1, updated_at = ?
          WHERE id = ?
        `).run(item.value, item.statement, nextWas, ts, curRow.id);
                updated += 1;
                savedItems.push({ id: curRow.id, ...item, wasValue: nextWas });
            }
            else {
                const ins = db
                    .prepareCached(`
          INSERT INTO cat_self_facts(scope, category, subject_key, value, statement, was_value, hits, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
        `)
                    .run(sc, item.category, item.subjectKey, item.value, item.statement, wasValue, ts, ts);
                added += 1;
                savedItems.push({ id: Number(ins.lastInsertRowid), ...item, wasValue });
            }
        }
        try {
            const cnt = Number(db.prepareCached('SELECT COUNT(*) AS c FROM cat_self_facts WHERE scope = ?').get(sc)
                ?.c) || 0;
            if (cnt > 60) {
                db.prepareCached('DELETE FROM cat_self_facts WHERE scope = ? AND id NOT IN (SELECT id FROM cat_self_facts WHERE scope = ? ORDER BY hits DESC, updated_at DESC LIMIT 60)').run(sc, sc);
            }
        }
        catch (cause) {
            fallbackChannel.publish('memory.self-promises-and-history:fallback:recordSelfFactsFromReply.prepareCached', cause);
        }
        return { ok: true, added, updated, items: savedItems };
    }
    function listSelfFacts({ scope = 'global', category = '', limit = 30, forPrompt = false } = {}) {
        if (isClosed())
            return [];
        const sc = String(scope || 'global').trim() || 'global';
        const scopes = readScopes(sc, forPrompt);
        if (!scopes.length)
            return [];
        const holders = scopes.map(() => '?').join(', ');
        const lim = Math.min(80, Math.max(1, Math.round(Number(limit) || 30)));
        const cat = String(category || '').trim();
        if (cat) {
            return db
                .prepareCached(`
        SELECT * FROM cat_self_facts
        WHERE scope IN (${holders}) AND category = ?
        ORDER BY hits DESC, updated_at DESC LIMIT ?
      `)
                .all(...scopes, cat, lim);
        }
        return db
            .prepareCached(`
      SELECT * FROM cat_self_facts
      WHERE scope IN (${holders})
      ORDER BY hits DESC, updated_at DESC LIMIT ?
    `)
            .all(...scopes, lim);
    }
    function deleteSelfFact(id) {
        if (isClosed())
            return false;
        const numId = Number(id);
        if (!Number.isSafeInteger(numId) || numId <= 0)
            return false;
        return db.prepareCached('DELETE FROM cat_self_facts WHERE id = ?').run(numId).changes > 0;
    }
    return { recordSelfFactsFromReply, listSelfFacts, deleteSelfFact };
}
function createPromiseWriter({ db, isClosed }) {
    function addPromise({ scope = 'global', ownerUid = '', actor = 'owner', content = '', sourceQuote = '', dueAt = 0, nowMs = Date.now(), } = {}) {
        if (isClosed())
            return { ok: false, reason: 'isClosed()' };
        const cleanContent = String(content ?? '')
            .trim()
            .slice(0, 140);
        if (cleanContent.length < 3 || SENSITIVE_RE.test(cleanContent)) {
            return { ok: false, reason: 'rejected_by_quality_gate' };
        }
        const sc = String(scope || 'global').trim() || 'global';
        const privM = /^(?:(?:qq|wechat):)?private:(\d+)$/i.exec(sc);
        const cleanOwner = (String(ownerUid || '').trim() || (privM ? privM[1] : '')).slice(0, 48);
        const cleanActor = actor === 'bot' ? 'bot' : 'owner';
        const cleanQuote = String(sourceQuote || '')
            .trim()
            .slice(0, 120);
        const cleanDue = Math.max(0, Math.round(Number(dueAt) || 0));
        const ts = Number(nowMs) || Date.now();
        const compatScopes = expandQqCompatibleScopes(sc);
        const holders = compatScopes.map(() => '?').join(', ');
        const openRows = db
            .prepareCached(`
      SELECT * FROM cat_promises
      WHERE status = 'open' AND scope IN (${holders})
      ORDER BY updated_at DESC LIMIT 30
    `)
            .all(...compatScopes);
        for (const row of openRows) {
            if ((row.owner_uid || '') === cleanOwner &&
                row.actor === cleanActor &&
                (row.content === cleanContent || jaccardBigram(row.content, cleanContent) >= 0.72)) {
                const nextDue = cleanDue > 0 ? cleanDue : Number(row.due_at) || 0;
                db.prepareCached('UPDATE cat_promises SET due_at = ?, updated_at = ? WHERE id = ?').run(nextDue, ts, row.id);
                return { ok: true, id: Number(row.id), merged: true, dueAt: nextDue };
            }
        }
        const res = db
            .prepareCached(`
      INSERT INTO cat_promises(scope, owner_uid, actor, content, source_quote, due_at, status, notified_at, completed_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, 'open', 0, 0, ?, ?)
    `)
            .run(sc, cleanOwner, cleanActor, cleanContent, cleanQuote, cleanDue, ts, ts);
        return { ok: true, id: Number(res.lastInsertRowid), merged: false, dueAt: cleanDue };
    }
    function completePromise(id, { nowMs = Date.now() } = {}) {
        if (isClosed())
            return false;
        const numId = Number(id);
        if (!Number.isSafeInteger(numId) || numId <= 0)
            return false;
        const ts = Number(nowMs) || Date.now();
        return (db
            .prepareCached(`UPDATE cat_promises SET status = 'done', completed_at = ?, updated_at = ? WHERE id = ? AND status = 'open'`)
            .run(ts, ts, numId).changes > 0);
    }
    function cancelPromise(id, { nowMs = Date.now() } = {}) {
        if (isClosed())
            return false;
        const numId = Number(id);
        if (!Number.isSafeInteger(numId) || numId <= 0)
            return false;
        const ts = Number(nowMs) || Date.now();
        return (db
            .prepareCached(`UPDATE cat_promises SET status = 'cancelled', updated_at = ? WHERE id = ? AND status = 'open'`)
            .run(ts, numId).changes > 0);
    }
    function markPromiseNotified(id, { nowMs = Date.now() } = {}) {
        if (isClosed())
            return false;
        const numId = Number(id);
        if (!Number.isSafeInteger(numId) || numId <= 0)
            return false;
        const ts = Number(nowMs) || Date.now();
        return (db
            .prepareCached(`UPDATE cat_promises SET notified_at = ?, updated_at = ? WHERE id = ?`)
            .run(ts, ts, numId).changes > 0);
    }
    return { addPromise, completePromise, cancelPromise, markPromiseNotified };
}
function createPromiseQueries({ db, isClosed }) {
    function listPromises({ scope = '', ownerUid = '', status = 'open', limit = 20 } = {}) {
        if (isClosed())
            return [];
        const clauses = [];
        const args = [];
        if (status && status !== 'all') {
            clauses.push('status = ?');
            args.push(String(status));
        }
        const sc = String(scope || '').trim();
        if (sc) {
            const compat = expandQqCompatibleScopes(sc);
            clauses.push(`scope IN (${compat.map(() => '?').join(', ')})`);
            args.push(...compat);
        }
        const cleanOwner = String(ownerUid || '').trim();
        if (cleanOwner) {
            clauses.push("(owner_uid = ? OR owner_uid = '')");
            args.push(cleanOwner);
        }
        const whereSql = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
        const lim = Math.min(100, Math.max(1, Math.round(Number(limit) || 20)));
        return db
            .prepareCached(`
      SELECT * FROM cat_promises ${whereSql}
      ORDER BY CASE WHEN due_at > 0 THEN 0 ELSE 1 END ASC, due_at ASC, updated_at DESC
      LIMIT ?
    `)
            .all(...args, lim);
    }
    function listDuePromises({ scope = '', ownerUid = '', nowMs = Date.now(), includeUnscheduledAfterMs = 0, onlyUnnotified = true, limit = 10, } = {}) {
        if (isClosed())
            return [];
        const ts = Number(nowMs) || Date.now();
        const clauses = ["status = 'open'"];
        const args = [];
        if (onlyUnnotified) {
            clauses.push('COALESCE(notified_at, 0) = 0');
        }
        if (Number(includeUnscheduledAfterMs) > 0) {
            clauses.push('((due_at > 0 AND due_at <= ?) OR (due_at = 0 AND created_at <= ?))');
            args.push(ts, ts - Number(includeUnscheduledAfterMs));
        }
        else {
            clauses.push('(due_at > 0 AND due_at <= ?)');
            args.push(ts);
        }
        const sc = String(scope || '').trim();
        if (sc) {
            const compat = expandQqCompatibleScopes(sc);
            clauses.push(`scope IN (${compat.map(() => '?').join(', ')})`);
            args.push(...compat);
        }
        const cleanOwner = String(ownerUid || '').trim();
        if (cleanOwner) {
            clauses.push("(owner_uid = ? OR owner_uid = '')");
            args.push(cleanOwner);
        }
        const lim = Math.min(30, Math.max(1, Math.round(Number(limit) || 10)));
        return db
            .prepareCached(`
      SELECT * FROM cat_promises
      WHERE ${clauses.join(' AND ')}
      ORDER BY CASE WHEN due_at > 0 THEN due_at ELSE created_at END ASC
      LIMIT ?
    `)
            .all(...args, lim);
    }
    // ─────────────────────────────── v20 重要日子（公历/农历生日与纪念日）+ 跨天 NPMI 关联词图
    return { listPromises, listDuePromises };
}
function createSpecialDays({ db, isClosed }) {
    function addSpecialDay({ scope = 'global', ownerUid = '', title = '', kind = '生日', calendar = 'solar', year = 0, month = 0, day = 0, isLeap = false, nowMs = Date.now(), } = {}) {
        if (isClosed())
            return null;
        const cleanTitle = String(title || '')
            .trim()
            .slice(0, 60);
        const mNum = Math.round(Number(month) || 0);
        const dNum = Math.round(Number(day) || 0);
        const yNum = Math.max(0, Math.round(Number(year) || 0));
        if (!cleanTitle || mNum < 1 || mNum > 12 || dNum < 1 || dNum > 31)
            return null;
        const cal = calendar === 'lunar' ? 'lunar' : 'solar';
        const leapFlag = cal === 'lunar' && isLeap ? 1 : 0;
        const ts = Number(nowMs) || Date.now();
        const compatScopes = expandQqCompatibleScopes(String(scope || '').trim() || 'global');
        const canonScope = compatScopes[0] || 'global';
        const cleanOwner = String(ownerUid || '').trim();
        const holders = compatScopes.map(() => '?').join(', ');
        const existing = db
            .prepareCached(`
      SELECT * FROM cat_special_days
      WHERE scope IN (${holders}) AND owner_uid = ? AND title = ? AND calendar = ? AND month = ? AND day = ?
      LIMIT 1
    `)
            .get(...compatScopes, cleanOwner, cleanTitle, cal, mNum, dNum);
        if (existing) {
            if (yNum > 0 && !existing.year) {
                db.prepareCached('UPDATE cat_special_days SET year = ?, is_leap = ?, updated_at = ? WHERE id = ?').run(yNum, leapFlag, ts, existing.id);
            }
            return { ...existing, year: yNum || existing.year, is_leap: leapFlag };
        }
        const cleanKind = ['生日', '纪念日', '其他'].includes(kind) ? kind : '其他';
        const res = db
            .prepareCached(`
      INSERT INTO cat_special_days(scope, owner_uid, title, kind, calendar, year, month, day, is_leap, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
            .run(canonScope, cleanOwner, cleanTitle, cleanKind, cal, yNum, mNum, dNum, leapFlag, ts, ts);
        return {
            id: Number(res.lastInsertRowid),
            scope: canonScope,
            owner_uid: cleanOwner,
            title: cleanTitle,
            kind: cleanKind,
            calendar: cal,
            year: yNum,
            month: mNum,
            day: dNum,
            is_leap: leapFlag,
        };
    }
    function removeSpecialDay(id) {
        if (isClosed())
            return false;
        const numId = Number(id);
        if (!Number.isInteger(numId) || numId <= 0)
            return false;
        return db.prepareCached('DELETE FROM cat_special_days WHERE id = ?').run(numId).changes > 0;
    }
    function listSpecialDays({ scope = '', ownerUid = '', limit = 30 } = {}) {
        if (isClosed())
            return [];
        const sc = String(scope || '').trim();
        const cleanOwner = String(ownerUid || '').trim();
        const clauses = [];
        const args = [];
        if (sc) {
            const compat = expandQqCompatibleScopes(sc);
            clauses.push(`(scope IN (${compat.map(() => '?').join(', ')}) OR scope = 'global')`);
            args.push(...compat);
        }
        if (cleanOwner) {
            clauses.push("(owner_uid = ? OR owner_uid = '')");
            args.push(cleanOwner);
        }
        const whereSql = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
        const lim = Math.min(50, Math.max(1, Number(limit) || 30));
        return db
            .prepareCached(`SELECT * FROM cat_special_days ${whereSql} ORDER BY id ASC LIMIT ?`)
            .all(...args, lim);
    }
    function listUpcomingSpecialDays({ scope = '', ownerUid = '', withinDays = 3, nowMs = Date.now() } = {}) {
        const all = listSpecialDays({ scope, ownerUid, limit: 50 });
        if (!all.length)
            return [];
        const maxDays = Math.max(0, Number(withinDays));
        const out = [];
        for (const row of all) {
            const entry = {
                id: row.id,
                title: row.title,
                kind: row.kind,
                calendar: row.calendar,
                year: Number(row.year) || 0,
                month: Number(row.month) || 0,
                day: Number(row.day) || 0,
                isLeap: Boolean(row.is_leap),
            };
            const occ = computeNextSpecialDayOccurrence(entry, nowMs);
            if (occ && occ.daysUntil <= maxDays) {
                out.push({
                    ...entry,
                    daysUntil: occ.daysUntil,
                    solarDate: occ.solarDate,
                    nth: occ.nth,
                    description: describeSpecialDayCountdown(entry, occ),
                });
            }
        }
        out.sort((a, b) => a.daysUntil - b.daysUntil || a.id - b.id);
        return out;
    }
    return { addSpecialDay, removeSpecialDay, listSpecialDays, listUpcomingSpecialDays };
}
function createWordGraphs({ db, isClosed }, wordGraphCache) {
    const WORD_GRAPH_CACHE_MAX = 128;
    function putWordGraphCache(key, val) {
        if (wordGraphCache.has(key))
            wordGraphCache.delete(key);
        wordGraphCache.set(key, val);
        while (wordGraphCache.size > WORD_GRAPH_CACHE_MAX) {
            const oldestKey = wordGraphCache.keys().next().value;
            if (oldestKey === undefined)
                break;
            if (oldestKey === undefined)
                break;
            wordGraphCache.delete(oldestKey);
        }
    }
    function getWordGraph(scope = '') {
        if (isClosed() || !scope)
            return null;
        const canonScope = expandQqCompatibleScopes(String(scope).trim())[0] || String(scope).trim();
        if (wordGraphCache.has(canonScope)) {
            const hit = wordGraphCache.get(canonScope) ?? null;
            putWordGraphCache(canonScope, hit);
            return hit;
        }
        try {
            const compat = expandQqCompatibleScopes(canonScope);
            const row = db
                .prepareCached(`SELECT snapshot_json FROM cat_word_graphs WHERE scope IN (${compat.map(() => '?').join(', ')}) ORDER BY updated_at DESC LIMIT 1`)
                .get(...compat);
            if (!row?.snapshot_json) {
                putWordGraphCache(canonScope, null);
                return null;
            }
            const g = WordGraph.fromSnapshot(JSON.parse(row.snapshot_json));
            putWordGraphCache(canonScope, g);
            return g;
        }
        catch {
            putWordGraphCache(canonScope, null);
            return null;
        }
    }
    function rebuildWordGraphForScope(scope = '', { nowMs = Date.now(), maxEvents = 360 } = {}) {
        if (isClosed() || !scope)
            return null;
        const compat = expandQqCompatibleScopes(String(scope).trim());
        const canonScope = compat[0] || String(scope).trim();
        const holders = compat.map(() => '?').join(', ');
        const evRows = db
            .prepareCached(`
      SELECT id, text, created_at AS ts FROM raw_events
      WHERE scope IN (${holders}) AND is_self = 0
      ORDER BY id DESC LIMIT ?
    `)
            .all(...compat, Math.max(20, Number(maxEvents) || 360));
        const factRows = db
            .prepareCached(`
      SELECT ('f_' || id) AS id, content AS text, updated_at AS ts FROM memory_facts
      WHERE ${publicKnowledgeFilter()} AND scope IN (${holders}) AND archived = 0 AND NOT (kind = 'habit' AND category = '候选习惯')
      ORDER BY updated_at DESC LIMIT 160
    `)
            .all(...compat);
        const corpus = [...evRows.reverse(), ...factRows];
        const g = new WordGraph();
        g.build(corpus);
        g.decay({ factor: 1.0, nowMs });
        const snapJson = JSON.stringify(g.toSnapshot());
        db.prepareCached(`
      INSERT INTO cat_word_graphs(scope, snapshot_json, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(scope) DO UPDATE SET snapshot_json = excluded.snapshot_json, updated_at = excluded.updated_at
    `).run(canonScope, snapJson, Number(nowMs) || Date.now());
        putWordGraphCache(canonScope, g);
        return g;
    }
    return { getWordGraph, rebuildWordGraphForScope };
}
function createDormantRecall({ db, isClosed }, { isPrivateMemoryScope, buildOwnerInteropPlan, }) {
    return function pickDormantFact({ scope = '', ownerUid = '', minIdleDays = 7, includeDm = false, ownerInterop = null, nowMs = Date.now(), } = {}) {
        if (isClosed())
            return null;
        const ts = Number(nowMs) || Date.now();
        const cutoff = ts - Math.max(1, Number(minIdleDays) || 7) * 86_400_000;
        const sc = String(scope || '').trim() || 'global';
        const isPrivate = isPrivateMemoryScope(sc);
        const allowDm = Boolean(includeDm || isPrivate);
        const cleanOwner = String(ownerUid || '').trim();
        const isWc = /^wechat:/i.test(sc);
        const plan = buildOwnerInteropPlan(sc, isPrivate, cleanOwner, isWc, ownerInterop);
        const holders = plan.scopes.map(() => '?').join(', ');
        const visSql = allowDm
            ? '1 = 1'
            : "(COALESCE(visibility, 'public') <> 'dm' AND scope NOT LIKE 'private:%' AND scope NOT LIKE '%:private:%' AND LOWER(scope) <> 'desktop:pet')";
        const rows = db
            .prepareCached(`
      SELECT * FROM memory_facts
      WHERE ${plan.knowledge.plain} AND archived = 0 AND COALESCE(no_inject, 0) = 0 AND updated_at <= ?
        AND (importance >= 3 OR COALESCE(intrinsic_weight, 0) >= 3 OR COALESCE(first_era, 0) = 1)
        AND ${visSql}
        AND (scope IN (${holders})${plan.crossScopeOwnerPlain})
      ORDER BY importance DESC, updated_at ASC
      LIMIT 40
    `)
            .all(cutoff, ...plan.scopes, ...plan.crossOwnerArgs);
        if (!rows.length)
            return null;
        const alive = rows.filter((r) => !isShortTermStateFact(r.content));
        if (!alive.length)
            return null;
        let best = alive[0];
        let bestScore = -Infinity;
        for (const r of alive) {
            const s = scoreDormantCandidate(r, ts, `${sc}|${cleanOwner}`);
            if (s > bestScore) {
                bestScore = s;
                best = r;
            }
        }
        return best;
    };
}
export function createSelfPromisesAndHistoryMethods({ db, isClosed = () => false, getRoleText = null, getRoleName = null, getSelfAccount = null, wordGraphCache = new Map(), isPrivateMemoryScope, buildOwnerInteropPlan, }) {
    const storage = { db, isClosed };
    return {
        ...createPersonalFacts(storage, { getRoleText, getRoleName, getSelfAccount }),
        ...createPromiseWriter(storage),
        ...createPromiseQueries(storage),
        ...createSpecialDays(storage),
        ...createWordGraphs(storage, wordGraphCache),
        pickDormantFact: createDormantRecall(storage, { isPrivateMemoryScope, buildOwnerInteropPlan }),
        formatHistoryRow,
        expandQqCompatibleScopes,
        validateHistoryScope,
        searchHistory: createHistorySearch(storage),
        ...createHistoryReader(storage),
    };
}
