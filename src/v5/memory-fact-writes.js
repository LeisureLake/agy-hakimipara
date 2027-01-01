import { isPublicDefinition } from './sleep-knowledge.js';
import { verifiedBatch } from './group-memory.js';
import { fallbackChannel } from '../runtime-error-telemetry.js';
import { memoryTextDigest } from '../memory/erasure-guards.js';
import { classifyMemoryConfidence } from '../memory/memory-v3-intelligence.js';
import { evaluateFirstEraProtection } from '../bm25-search.js';
import { buildFactHooks, inferFactValence } from '../cat-memory-v20.js';
import { BOT_SELF_SPECULATION_RE, jaccardBigram, jaccardBigramSets, passesMemoryQualityGate, } from '../memory/text-and-member-heuristics.js';
function recordConflict(db, newRow, candidates, nowMs = Date.now(), precomputedBigrams = null) {
    let created = 0;
    const newOwner = String(newRow.owner_uid || '').trim();
    for (const row of candidates) {
        if (row.id === newRow.id)
            continue;
        if ((row.visibility || 'public') !== (newRow.visibility || 'public'))
            continue;
        const rowOwner = String(row.owner_uid || '').trim();
        if (newOwner !== rowOwner)
            continue;
        let reason = '';
        if (newRow.fact_key && row.fact_key && row.fact_key === newRow.fact_key && row.content !== newRow.content) {
            reason = `同属性键「${newRow.fact_key}」存在不同表述`;
        }
        else {
            const sim = precomputedBigrams instanceof Map
                ? jaccardBigramSets(precomputedBigrams.get(row.id), precomputedBigrams.get(newRow.id), 0.38)
                : jaccardBigram(row.content, newRow.content);
            if (sim >= 0.38 && sim < 0.78)
                reason = '同范围内表述部分重叠，疑似状态变更或冲突';
        }
        if (!reason)
            continue;
        const a = Math.min(row.id, newRow.id);
        const b = Math.max(row.id, newRow.id);
        const dupConf = db
            .prepareCached(`
        SELECT 1 FROM memory_conflicts
        WHERE ((left_fact_id = ? AND right_fact_id = ?) OR (left_fact_id = ? AND right_fact_id = ?))
        LIMIT 1
      `)
            .get(a, b, b, a);
        if (dupConf)
            continue;
        db.prepareCached(`
        INSERT INTO memory_conflicts(scope, owner_uid, fact_key, left_fact_id, right_fact_id, reason, status, created_at)
        VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)
      `).run(newRow.scope, newRow.owner_uid || row.owner_uid || '', newRow.fact_key || row.fact_key || '', a, b, reason, nowMs);
        created += 1;
        break;
    }
    return created;
}
function isReviewOnlyHabit(kind, category, key) {
    return (kind === 'habit' && category === '候选习惯') || String(key || '').startsWith('habit-candidate.');
}
function sameFactOrigin(scope, kind, row) {
    return scope !== 'global' || (kind === 'llm_sleep') === (row.kind === 'llm_sleep');
}
function validKnowledgeEdit(cur, kind, cat, key, body, hooks, quote, date) {
    if (cur.scope !== 'global')
        return true;
    if (cur.kind !== 'llm_sleep')
        return kind !== 'llm_sleep';
    return kind === cur.kind && cat === '知识卡片' && !hooks && !quote && !date && isPublicDefinition(key, body);
}
function factOrigin(ports, scope, visibility, kind, source, ids) {
    if (visibility !== 'public')
        return '';
    const origin = ports.origins.token(scope);
    if (kind === 'llm_sleep' || source === 'sleep_llm')
        return verifiedBatch(ports.db, scope, origin, ids);
    if (kind === 'topic' || kind === 'habit' || !['', 'manual', 'agent'].includes(source))
        return '';
    return origin;
}
function prepareFact(ports, { groupSourceIds, scope = 'global', kind = 'fact', category = '其他', factKey = '', eventDate = '', ownerUid = '', visibility = 'public', noInject = false, content = '', hooks = null, quote = '', importance = 3, intrinsicWeight = undefined, valence = undefined, nowMs = Date.now(), source = '', autoSupersede = undefined, } = {}) {
    const { db, isClosed, resolveOwnerQq, resolveOwnerWechatId, stmtSelectScopeFacts, isOwnerMemoryFact, resolveFirstOwnerAt, expandQqCompatibleScopes, } = ports;
    if (isClosed())
        return { rejected: 'closed' };
    const clean = String(content ?? '').trim();
    if (source === 'bot_self' ||
        /^\[Bot提问(?:参考|上下文)-/i.test(clean) ||
        (kind === 'llm_sleep' && BOT_SELF_SPECULATION_RE.test(clean))) {
        return { rejected: 'rejected_by_anti_feedback_firewall' };
    }
    if (!passesMemoryQualityGate(clean)) {
        return { rejected: 'rejected_by_quality_gate' };
    }
    const scRaw = String(scope || 'global').trim() || 'global';
    const isDesktopPet = /^desktop:pet$/i.test(scRaw);
    const sc = isDesktopPet ? 'desktop:pet' : scRaw;
    const privM = /^(?:(?:qq|wechat):)?private:(\d+)$/i.exec(sc);
    const isPrivScope = isDesktopPet || Boolean(privM) || sc.startsWith('private:');
    const vis = isPrivScope || String(visibility || 'public').trim() === 'dm' ? 'dm' : 'public';
    const noInj = noInject ? 1 : 0;
    const cleanKind = String(kind || 'fact').slice(0, 24);
    const cleanCat = String(category || '其他')
        .trim()
        .slice(0, 16) || '其他';
    const cleanKey = String(factKey || '')
        .trim()
        .slice(0, 48);
    if (isReviewOnlyHabit(cleanKind, cleanCat, cleanKey))
        return { rejected: 'habit_candidate_reserved' };
    const cleanDate = String(eventDate || '')
        .trim()
        .slice(0, 24);
    const rawOwner = String(ownerUid || '').trim();
    const fallbackOwner = privM ? privM[1] : isDesktopPet ? resolveOwnerQq() : '';
    const cleanOwner = (rawOwner || fallbackOwner).slice(0, 48);
    const imp = Math.min(5, Math.max(1, Math.round(Number(importance) || 3)));
    const cleanIntrinsic = Math.min(5, Math.max(imp, Math.round(Number(intrinsicWeight) || imp)));
    const cleanHooks = buildFactHooks(clean, hooks);
    const cleanQuote = String(quote || '')
        .trim()
        .slice(0, 120);
    const confEval = classifyMemoryConfidence(clean, cleanQuote);
    const numericValence = Number(valence);
    const cleanValence = Number.isFinite(numericValence)
        ? Math.max(-1, Math.min(1, numericValence))
        : inferFactValence(clean);
    const compatScopes = expandQqCompatibleScopes(sc);
    const origin = factOrigin(ports, sc, vis, cleanKind, source, groupSourceIds);
    const existingRows = compatScopes.length === 1
        ? stmtSelectScopeFacts.all(compatScopes[0])
        : db
            .prepareCached(`
          SELECT * FROM memory_facts
          WHERE scope IN (${compatScopes.map(() => '?').join(', ')}) AND archived = 0
          ORDER BY updated_at DESC LIMIT 150
        `)
            .all(...compatScopes);
    if (cleanKey && confEval.level === 'joke') {
        const hasSameKeyConfirmed = existingRows.some((r) => String(r.fact_key || '') === cleanKey && Number(r.superseded_by || 0) === 0);
        if (hasSameKeyConfirmed) {
            return { rejected: 'joke_cannot_override_confirmed' };
        }
    }
    const activeOwnerQq = resolveOwnerQq();
    const activeOwnerWx = resolveOwnerWechatId();
    const seedOwner = activeOwnerQq || activeOwnerWx;
    let firstEraFlag = 0;
    if (seedOwner && isOwnerMemoryFact(sc, cleanOwner, activeOwnerQq, activeOwnerWx)) {
        const firstMeetAt = resolveFirstOwnerAt(activeOwnerQq, nowMs);
        if (firstMeetAt > 0) {
            const eraEval = evaluateFirstEraProtection({
                ownerQq: seedOwner,
                firstMeetAt,
                createdAt: nowMs,
                seed: `${cleanKey}|${clean}`,
            });
            if (eraEval.protected)
                firstEraFlag = 1;
        }
    }
    return {
        prepared: {
            sc,
            vis,
            noInj,
            cleanKind,
            cleanCat,
            cleanKey,
            cleanDate,
            cleanOwner,
            imp,
            cleanIntrinsic,
            cleanHooks,
            cleanQuote,
            cleanValence,
            clean,
            nowMs,
            origin,
            existingRows: ports.origins.matching(sc, origin, existingRows),
            firstEraFlag,
            autoSupersede,
            source,
            confEval,
            compatScopes,
        },
    };
}
function supersedeOlderFacts(ports, fact, existing, newId) {
    const { db, markSuperseded, writeAudit } = ports;
    const { sc, noInj, cleanKind, cleanKey, imp, clean, nowMs, autoSupersede, source } = fact;
    // 猫的记忆同 fact_key 即时新替旧（Supersede）：Agent / Sleep / LLM 画像归纳或显式 autoSupersede=true 时当场软归档旧条
    const shouldAutoSupersede = autoSupersede === true ||
        (autoSupersede === undefined &&
            (source === 'agent' ||
                source === 'sleep_llm' ||
                source === 'member_llm' ||
                source === 'auto_supersede' ||
                cleanKind === 'llm_sleep'));
    const supersededIds = [];
    if (shouldAutoSupersede && cleanKey && !noInj) {
        for (const oldRow of existing) {
            if (Number(oldRow.no_inject) === 1)
                continue;
            if (oldRow.fact_key === cleanKey &&
                oldRow.content !== clean &&
                imp >= (Number(oldRow.importance) || 3) - 1) {
                const archRes = db
                    .prepareCached(`
            UPDATE memory_facts SET archived = 1, superseded_by = ?, updated_at = ?
            WHERE id = ? AND archived = 0
          `)
                    .run(newId, nowMs, oldRow.id);
                if (archRes.changes > 0) {
                    markSuperseded();
                    supersededIds.push(oldRow.id);
                    try {
                        db.prepareCached(`
                UPDATE memory_conflicts
                SET status = 'resolved', resolution = 'auto_supersede', resolved_at = ?
                WHERE status = 'pending' AND (left_fact_id = ? OR right_fact_id = ?)
              `).run(nowMs, oldRow.id, oldRow.id);
                    }
                    catch (cause) {
                        fallbackChannel.publish('memory-sqlite:fallback:addFact.run', cause);
                    }
                    writeAudit('supersede', 'fact', sc, String(oldRow.id), `同键「${cleanKey}」旧记忆 #${oldRow.id} 被新记忆 #${newId} 即时取代`, nowMs);
                }
            }
        }
    }
    return supersededIds;
}
function storeFact(ports, fact) {
    const { db, writeAudit, stmtInsertFact, stmtBumpFact, upsertMemoryFactSegFts } = ports;
    const { sc, vis, noInj, cleanKind, cleanCat, cleanKey, cleanDate, cleanOwner, imp, cleanIntrinsic, cleanHooks, cleanQuote, cleanValence, clean, nowMs, existingRows, firstEraFlag, source, compatScopes, } = fact;
    const existing = existingRows.filter((r) => sameFactOrigin(sc, cleanKind, r) &&
        !isReviewOnlyHabit(r.kind, r.category, r.fact_key) &&
        (r.visibility || 'public') === vis &&
        String(r.owner_uid || '').trim() === cleanOwner);
    for (const row of existing) {
        if (row.content === clean || jaccardBigram(row.content, clean) >= 0.78) {
            stmtBumpFact.run(imp, cleanIntrinsic, noInj, firstEraFlag, cleanHooks, cleanHooks, cleanQuote, cleanQuote, nowMs, row.id);
            if (!row.hooks && cleanHooks) {
                upsertMemoryFactSegFts(row.id, row.content, row.fact_key || '', cleanHooks);
            }
            return {
                ok: true,
                id: row.id,
                merged: true,
                firstEraProtected: Boolean(firstEraFlag || row.first_era),
            };
        }
    }
    if (['member_llm', 'member_rule', 'sleep_llm'].includes(source) || cleanKind === 'llm_sleep') {
        const holders = compatScopes.map(() => '?').join(',');
        const digest = memoryTextDigest(clean);
        const erased = db
            .prepareCached(`SELECT 1 FROM memory_fact_erasure WHERE scope IN (${holders}) AND owner_uid=? AND visibility=? AND digest=? LIMIT 1`)
            .get(...compatScopes, cleanOwner, vis, digest);
        const archived = db
            .prepareCached(`SELECT content FROM memory_facts WHERE scope IN (${holders}) AND owner_uid=? AND visibility=? AND archived=1 AND superseded_by=0`)
            .all(...compatScopes, cleanOwner, vis);
        if (erased || archived.some((r) => memoryTextDigest(r.content) === digest))
            return { ok: false, reason: 'explicitly_removed_fact' };
    }
    const res = ports.origins.insert('fact', fact.origin, nowMs, () => stmtInsertFact.run(sc, cleanKind, cleanCat, cleanKey, cleanDate, cleanOwner, vis, noInj, firstEraFlag, clean, cleanHooks, cleanQuote, imp, cleanIntrinsic, cleanValence, nowMs, nowMs));
    const newId = Number(res.lastInsertRowid);
    upsertMemoryFactSegFts(newId, clean, cleanKey, cleanHooks);
    const supersededIds = supersedeOlderFacts(ports, fact, existing, newId);
    const supersededSet = new Set(supersededIds);
    const remainingForConflict = supersededSet.size > 0 ? existing.filter((r) => !supersededSet.has(r.id)) : existing;
    const conflictCount = recordConflict(ports.db, {
        id: newId,
        scope: sc,
        owner_uid: cleanOwner,
        fact_key: cleanKey,
        visibility: vis,
        content: clean,
    }, remainingForConflict, nowMs);
    writeAudit('add', 'fact', sc, String(newId), `${vis === 'dm' ? '[私聊]' : ''}[${cleanCat}] ${clean.slice(0, 80)}`, nowMs);
    return {
        ok: true,
        id: newId,
        merged: false,
        conflictCreated: conflictCount > 0,
        supersededIds,
        firstEraProtected: Boolean(firstEraFlag),
        hooks: cleanHooks,
        quote: cleanQuote,
        valence: cleanValence,
    };
}
function updateFact(ports, { id, content, category, kind, importance, factKey, eventDate, visibility, noInject, hooks, quote, valence, nowMs = Date.now(), } = {}) {
    const { db, isClosed, writeAudit, upsertMemoryFactSegFts } = ports;
    if (isClosed())
        return { ok: false, reason: 'closed' };
    const numId = Number(id);
    if (!Number.isSafeInteger(numId) || numId <= 0)
        return { ok: false, reason: 'invalid_id' };
    const cur = db.prepareCached(`SELECT * FROM memory_facts WHERE id = ?`).get(numId);
    if (!cur)
        return { ok: false, reason: 'not_found' };
    if (isReviewOnlyHabit(cur.kind, cur.category, cur.fact_key))
        return { ok: false, reason: 'habit_candidate_read_only' };
    const nextContent = content !== undefined ? String(content).trim() : cur.content;
    if (!passesMemoryQualityGate(nextContent))
        return { ok: false, reason: 'rejected_by_quality_gate' };
    const nextCat = category !== undefined ? String(category).trim().slice(0, 16) || '其他' : cur.category || '其他';
    const nextKind = kind !== undefined ? String(kind).trim().slice(0, 24) || 'fact' : cur.kind || 'fact';
    const nextImp = importance !== undefined ? Math.min(5, Math.max(1, Math.round(Number(importance) || 3))) : cur.importance;
    const nextIntrinsic = importance !== undefined
        ? Math.max(nextImp, Number(cur.intrinsic_weight) || 0)
        : Math.max(Number(cur.intrinsic_weight) || 0, nextImp);
    const applyFactChanges = () => {
        const nextKey = factKey !== undefined ? String(factKey).trim().slice(0, 48) : cur.fact_key || '';
        if (isReviewOnlyHabit(nextKind, nextCat, nextKey))
            return { ok: false, reason: 'habit_candidate_reserved' };
        const nextDate = eventDate !== undefined ? String(eventDate).trim().slice(0, 24) : cur.event_date || '';
        const nextHooks = hooks !== undefined
            ? buildFactHooks(nextContent, hooks)
            : nextContent !== cur.content
                ? buildFactHooks(nextContent, cur.hooks)
                : String(cur.hooks || '');
        const nextQuote = quote !== undefined
            ? String(quote || '')
                .trim()
                .slice(0, 120)
            : nextContent === cur.content
                ? String(cur.quote || '')
                : '';
        if (!validKnowledgeEdit(cur, nextKind, nextCat, nextKey, nextContent, nextHooks, nextQuote, nextDate))
            return { ok: false, reason: 'unsafe_knowledge_edit' };
        const nextValence = valence !== undefined
            ? Math.max(-1, Math.min(1, Number(valence) || 0))
            : nextContent !== cur.content
                ? inferFactValence(nextContent)
                : Number(cur.valence) || 0;
        const isCurPriv = /^(?:(?:qq|wechat):)?private:/i.test(String(cur.scope || ''));
        const nextVis = isCurPriv
            ? 'dm'
            : visibility !== undefined
                ? String(visibility) === 'dm'
                    ? 'dm'
                    : 'public'
                : cur.visibility || 'public';
        const nextNoInject = noInject !== undefined ? (noInject ? 1 : 0) : Number(cur.no_inject) ? 1 : 0;
        db.prepareCached(`
      UPDATE memory_facts
      SET content = ?, category = ?, kind = ?, importance = ?, intrinsic_weight = ?, fact_key = ?, event_date = ?,
          visibility = ?, no_inject = ?, hooks = ?, quote = ?, valence = ?, updated_at = ?
      WHERE id = ?
    `).run(nextContent, nextCat, nextKind, nextImp, nextIntrinsic, nextKey, nextDate, nextVis, nextNoInject, nextHooks, nextQuote, nextValence, nowMs, numId);
        if (nextContent !== cur.content || nextKey !== (cur.fact_key || '') || nextHooks !== (cur.hooks || '')) {
            upsertMemoryFactSegFts(numId, nextContent, nextKey, nextHooks);
            if (nextContent !== cur.content) {
                try {
                    db.prepareCached(`DELETE FROM memory_embeddings WHERE fact_id = ?`).run(numId);
                }
                catch (cause) {
                    fallbackChannel.publish('memory-sqlite:fallback:updateFact.run', cause);
                }
            }
        }
        writeAudit('update', 'fact', cur.scope, String(numId), `[${nextCat}] ${nextContent.slice(0, 80)}`, nowMs);
        return { ok: true, id: numId };
    };
    return applyFactChanges();
}
export function createFactWriter(ports) {
    function addFact(options = {}) {
        const result = prepareFact(ports, options);
        if (!result.prepared)
            return { ok: false, reason: result.rejected };
        return storeFact(ports, result.prepared);
    }
    return {
        maybeRecordConflict: recordConflict.bind(null, ports.db),
        addFact,
        updateFact: updateFact.bind(null, ports),
    };
}
