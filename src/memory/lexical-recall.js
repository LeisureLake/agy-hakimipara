import { fallbackChannel } from '../runtime-error-telemetry.js';
// Both staged lexical passes use identical fields and cache keys.
function factText(row) {
    return (row.fact_key ? row.fact_key + ' ' : '') + (row.hooks ? row.hooks + ' ' : '') + row.content;
}
import { computeMemoryDecayFactor, fuseRrfAndMmr, isShortTermStateFact, passesMemoryQueryGate, rankByBm25, tokenizeMultilingual, } from '../bm25-search.js';
import { computeMoodCongruentBoost, expandQueryWithRecentContext } from '../cat-memory-v20.js';
function createRecallCaches(db) {
    const recallStmtCache = new Map();
    function prepareRecallStmt(sql) {
        let stmt = recallStmtCache.get(sql);
        if (!stmt) {
            if (recallStmtCache.size >= 128) {
                const oldest = recallStmtCache.keys().next().value;
                if (oldest !== undefined)
                    recallStmtCache.delete(oldest);
            }
            stmt = db.prepare(sql);
            recallStmtCache.set(sql, stmt);
        }
        return stmt;
    }
    const factBm25DocKeyCache = new Map();
    function getFactBm25DocKey(row) {
        if (!row || !row.id)
            return null;
        const k = `${row.id}:${row.updated_at || 0}`;
        let obj = factBm25DocKeyCache.get(k);
        if (!obj) {
            if (factBm25DocKeyCache.size >= 1024) {
                const oldest = factBm25DocKeyCache.keys().next().value;
                if (oldest !== undefined)
                    factBm25DocKeyCache.delete(oldest);
            }
            obj = Object.create(null);
            factBm25DocKeyCache.set(k, obj);
        }
        return obj;
    }
    function clearRecallCaches() {
        recallStmtCache.clear();
        factBm25DocKeyCache.clear();
    }
    return { prepareRecallStmt, getFactBm25DocKey, clearRecallCaches };
}
function planRecall({ isClosed, isPrivateMemoryScope, buildOwnerInteropPlan }, { prepareRecallStmt }, { scope = '', query = '', limit = 6, includeDm = false, includeNoInject = false, ownerUid = '', ownerInterop = null, minEvidenceC = undefined, recentContext = null, nowMs = Date.now(), } = {}) {
    if (isClosed())
        return null;
    const lim = Math.min(20, Math.max(1, Number(limit) || 6));
    const rawQ = String(query ?? '').trim();
    const q = rawQ && Array.isArray(recentContext) && recentContext.length > 0
        ? expandQueryWithRecentContext(rawQ, recentContext)
        : rawQ;
    const isPrivate = isPrivateMemoryScope(scope);
    const allowDm = Boolean(includeDm || isPrivate);
    const cleanOwner = String(ownerUid || '').trim();
    const isWechatScope = /^wechat:/i.test(String(scope || ''));
    const interopPlan = buildOwnerInteropPlan(scope, isPrivate, cleanOwner, isWechatScope, ownerInterop);
    const scopes = interopPlan.scopes;
    const knowledge = interopPlan.knowledge ?? {
        fts: "NOT (f.scope='global' AND f.kind='llm_sleep')",
        plain: "NOT (scope='global' AND kind='llm_sleep')",
    };
    const placeholders = scopes.map(() => '?').join(', ');
    const visClause = allowDm
        ? '1 = 1'
        : "(COALESCE(f.visibility, 'public') <> 'dm' AND f.scope NOT LIKE 'private:%' AND f.scope NOT LIKE '%:private:%' AND LOWER(f.scope) <> 'desktop:pet')";
    const visClausePlain = allowDm
        ? '1 = 1'
        : "(COALESCE(visibility, 'public') <> 'dm' AND scope NOT LIKE 'private:%' AND scope NOT LIKE '%:private:%' AND LOWER(scope) <> 'desktop:pet')";
    const injectionGuard = (prefix) => includeNoInject ? '1 = 1' : `COALESCE(${prefix}no_inject, 0) = 0`;
    const noInjectClauseF = `${knowledge.fts} AND NOT (f.kind = 'habit' AND f.category = '候选习惯') AND ${injectionGuard('f.')}`;
    const noInjectClausePlain = `${knowledge.plain} AND NOT (kind = 'habit' AND category = '候选习惯') AND ${injectionGuard('')}`;
    const crossScopeOwnerFts = interopPlan.crossScopeOwnerFts;
    const crossScopeOwnerPlain = interopPlan.crossScopeOwnerPlain;
    const crossOwnerArgs = interopPlan.crossOwnerArgs;
    const clusterOwnerUids = !isPrivate && cleanOwner
        ? [
            ...new Set((interopPlan.ownerClusterUids?.length ? interopPlan.ownerClusterUids : [cleanOwner]).filter(Boolean)),
        ]
        : [];
    const recentOwnerFilter = clusterOwnerUids.length
        ? `AND (COALESCE(owner_uid, '') = '' OR owner_uid IN (${clusterOwnerUids.map(() => '?').join(', ')}))`
        : '';
    const recentOwnerArgs = clusterOwnerUids;
    function rankedRows({ pinned = false, take = 60 } = {}) {
        const order = pinned ? 'updated_at DESC' : 'importance DESC, updated_at DESC';
        const filter = `archived = 0 AND ${noInjectClausePlain} AND ${visClausePlain}
        ${pinned ? 'AND importance >= 5' : ''}
        ${recentOwnerFilter}`;
        // 跨会话 owner 和当前 scope 可能重叠，保留单次 OR 查询去重。
        if (crossScopeOwnerPlain) {
            return prepareRecallStmt(`SELECT * FROM memory_facts WHERE ${filter}
          AND (scope IN (${placeholders})${crossScopeOwnerPlain})
          ORDER BY ${order} LIMIT ?`).all(...recentOwnerArgs, ...scopes, ...crossOwnerArgs, take);
        }
        // scopes 已去重。逐个按索引读并归并，达到上限即可停止。同分同时间沿用原可见性索引顺序。
        const index = pinned ? 'idx_facts_recall_pinned' : 'idx_facts_recall_rank';
        const select = `SELECT * FROM memory_facts INDEXED BY ${index} WHERE scope = ? AND ${filter}`;
        const sql = scopes.map(() => select).join(' UNION ALL ');
        return prepareRecallStmt(`${sql} ORDER BY ${order}, scope, visibility, owner_uid, id LIMIT ?`).all(...scopes.flatMap((sc) => [sc, ...recentOwnerArgs]), take);
    }
    return {
        rawQ,
        includeNoInject,
        q,
        rankedRows,
        lim,
        scope,
        noInjectClauseF,
        visClause,
        placeholders,
        crossScopeOwnerFts,
        scopes,
        crossOwnerArgs,
        noInjectClausePlain,
        visClausePlain,
        crossScopeOwnerPlain,
        nowMs,
        minEvidenceC,
        allowDm,
        recentOwnerFilter,
        recentOwnerArgs,
        isPrivate,
        cleanOwner,
        isWechatScope,
    };
}
function gatherCandidates({ getWordGraph, checkHasSupersededFacts }, { prepareRecallStmt }, plan) {
    const { q, scope, noInjectClauseF, visClause, placeholders, crossScopeOwnerFts, scopes, crossOwnerArgs, noInjectClausePlain, visClausePlain, crossScopeOwnerPlain, rankedRows, } = plan;
    const pool = new Map();
    const archivedSupPool = new Map();
    let wgExpandedItems = [];
    let wgExpandedWords = [];
    if (q) {
        const wg = getWordGraph(scope);
        if (wg) {
            wgExpandedItems = wg.expandQuery(q, { topKPerWord: 3, maxTotal: 4, minWeight: 0.05 });
            wgExpandedWords = wgExpandedItems.map((x) => x.word);
        }
        const tokens = [
            ...new Set([...tokenizeMultilingual(q), ...wgExpandedWords].filter((t) => t.length >= 2)),
        ].slice(0, 10);
        if (tokens.length > 0) {
            const quotedTokens = tokens.slice(0, 6).map((t) => `"${t.replace(/"/g, '')}"`);
            const orExpr = quotedTokens.join(' OR ');
            if (quotedTokens.length >= 2) {
                const andExpr = quotedTokens.join(' AND ');
                try {
                    const segAndRows = prepareRecallStmt(`
              SELECT f.* FROM memory_facts f
              WHERE f.id IN (SELECT rowid FROM memory_facts_seg_fts WHERE memory_facts_seg_fts MATCH ?)
                AND f.archived = 0 AND ${noInjectClauseF} AND ${visClause}
                AND (f.scope IN (${placeholders})${crossScopeOwnerFts})
              ORDER BY f.importance DESC, f.updated_at DESC
              LIMIT 60
            `).all(andExpr, ...scopes, ...crossOwnerArgs);
                    for (const r of segAndRows)
                        pool.set(r.id, r);
                }
                catch (cause) {
                    fallbackChannel.publish('memory.lexical-recall:fallback:recall.all', cause);
                }
            }
            try {
                const segOrRows = prepareRecallStmt(`
            SELECT f.* FROM memory_facts f
            WHERE f.id IN (SELECT rowid FROM memory_facts_seg_fts WHERE memory_facts_seg_fts MATCH ?)
              AND f.archived = 0 AND ${noInjectClauseF} AND ${visClause}
              AND (f.scope IN (${placeholders})${crossScopeOwnerFts})
            ORDER BY f.importance DESC, f.updated_at DESC
            LIMIT 60
          `).all(orExpr, ...scopes, ...crossOwnerArgs);
                for (const r of segOrRows) {
                    if (!pool.has(r.id))
                        pool.set(r.id, r);
                }
            }
            catch (cause) {
                fallbackChannel.publish('memory.lexical-recall:fallback:recall.all', cause);
            }
            try {
                const ftsRows = prepareRecallStmt(`
            SELECT f.* FROM memory_facts f
            WHERE f.id IN (SELECT rowid FROM memory_facts_fts WHERE memory_facts_fts MATCH ?)
              AND f.archived = 0 AND ${noInjectClauseF} AND ${visClause}
              AND (f.scope IN (${placeholders})${crossScopeOwnerFts})
            LIMIT 40
          `).all(orExpr, ...scopes, ...crossOwnerArgs);
                for (const r of ftsRows) {
                    if (!pool.has(r.id))
                        pool.set(r.id, r);
                }
            }
            catch (cause) {
                fallbackChannel.publish('memory.lexical-recall:fallback:recall.all', cause);
            }
            const likeTokens = tokens.slice(0, 6).map((t) => `%${t.replace(/[\\%_]/g, '\\$&')}%`);
            const likeOrSql = likeTokens
                .map(() => "(content LIKE ? ESCAPE '\\' OR fact_key LIKE ? ESCAPE '\\' OR hooks LIKE ? ESCAPE '\\')")
                .join(' OR ');
            const likePairArgs = [];
            for (const lt of likeTokens)
                likePairArgs.push(lt, lt, lt);
            try {
                const likeRows = prepareRecallStmt(`
            SELECT * FROM memory_facts
            WHERE archived = 0 AND ${noInjectClausePlain} AND ${visClausePlain}
              AND (scope IN (${placeholders})${crossScopeOwnerPlain})
              AND (${likeOrSql})
            ORDER BY importance DESC, updated_at DESC
            LIMIT 60
          `).all(...scopes, ...crossOwnerArgs, ...likePairArgs);
                for (const r of likeRows) {
                    if (!pool.has(r.id))
                        pool.set(r.id, r);
                }
            }
            catch (cause) {
                fallbackChannel.publish('memory.lexical-recall:fallback:recall.all', cause);
            }
            // v20 旧说法链式追新（superseded_by 最多 6 跳）：当对方按旧记忆提问（如“你不是在杭州吗”），顺着取代链把最新现行事实拉入召回
            if (checkHasSupersededFacts()) {
                try {
                    const supRows = prepareRecallStmt(`
              SELECT f.* FROM memory_facts f
              WHERE f.id IN (SELECT rowid FROM memory_facts_seg_fts WHERE memory_facts_seg_fts MATCH ?)
                AND f.archived = 1 AND f.superseded_by > 0 AND ${visClause}
                AND (f.scope IN (${placeholders})${crossScopeOwnerFts})
              ORDER BY f.updated_at DESC
              LIMIT 16
            `).all(orExpr, ...scopes, ...crossOwnerArgs);
                    for (const sr of supRows)
                        archivedSupPool.set(sr.id, sr);
                }
                catch (cause) {
                    fallbackChannel.publish('memory.lexical-recall:fallback:recall.all', cause);
                }
            }
        }
    }
    // 补充近期与 ★5 置顶候选进评分池（使 BM25 文档频率统计完整；但有具体 query 时不再用无证据命中硬凑槽位）
    const recentRows = rankedRows();
    for (const r of recentRows) {
        if (!pool.has(r.id))
            pool.set(r.id, r);
    }
    return { pool, archivedSupPool, wgExpandedItems };
}
function scoringPolicy({ getMoodState, DEFAULT_EXPLICIT_LOOKUP_MIN_EVIDENCE_C, DEFAULT_AUTO_INJECT_MIN_EVIDENCE_C }, { nowMs, minEvidenceC, includeNoInject }) {
    const evalNow = Number(nowMs) || Date.now();
    let currentMoodValence = 0;
    if (typeof getMoodState === 'function') {
        try {
            currentMoodValence = Number(getMoodState()?.valence) || 0;
        }
        catch (cause) {
            fallbackChannel.publish('memory.lexical-recall:fallback:recall.getMoodState', cause);
        }
    }
    const factDecay = (row) => {
        const baseDecay = computeMemoryDecayFactor(Number(row.updated_at) || Number(row.created_at) || 0, evalNow, { isTransient: isShortTermStateFact(row.content), importance: Number(row.importance) || 3 });
        if (baseDecay <= 0)
            return 0;
        return baseDecay * computeMoodCongruentBoost(row.valence, currentMoodValence);
    };
    const effMinC = Number.isFinite(Number(minEvidenceC))
        ? Math.max(0, Number(minEvidenceC))
        : includeNoInject
            ? DEFAULT_EXPLICIT_LOOKUP_MIN_EVIDENCE_C
            : DEFAULT_AUTO_INJECT_MIN_EVIDENCE_C;
    return { effMinC, factDecay };
}
function findRelatedFacts({ getFactBm25DocKey, prepareRecallStmt }, plan, { archivedSupPool, pool }, { effMinC, factDecay }) {
    const { q, placeholders, crossScopeOwnerFts, visClause, noInjectClauseF, scopes, crossOwnerArgs, allowDm, includeNoInject, rawQ, visClausePlain, noInjectClausePlain, recentOwnerFilter, crossScopeOwnerPlain, recentOwnerArgs, } = plan;
    const supersededChainHits = [];
    if (q && archivedSupPool.size > 0) {
        const baseCorpus = [...pool.values()];
        const supRanked = rankByBm25([...baseCorpus, ...archivedSupPool.values()], q, {
            getText: factText,
            getDocumentKey: getFactBm25DocKey,
            minScore: 0.05,
            minEvidenceC: effMinC,
        }).filter((x) => archivedSupPool.has(x.item.id));
        if (supRanked.length > 0) {
            // Every hop is a new read. Corrupt or stale links must not cross the
            // same scope/visibility boundary used to select the original fact.
            const stmtById = prepareRecallStmt(`
          SELECT f.* FROM memory_facts f WHERE f.id = ?
          AND (f.scope IN (${placeholders})${crossScopeOwnerFts})
          AND ${visClause} AND ${noInjectClauseF}
        `);
            const isRowDmCheck = (r) => (r.visibility || 'public') === 'dm' ||
                /^desktop:pet$/i.test(String(r.scope || '')) ||
                /^private:/i.test(String(r.scope || '')) ||
                /:private:/i.test(String(r.scope || ''));
            const seenTerminal = new Set();
            for (const hit of supRanked) {
                let cur = hit.item;
                const visited = new Set([cur.id]);
                let hops = 0;
                while (cur && Number(cur.superseded_by) > 0 && hops < 6) {
                    const nextId = Number(cur.superseded_by);
                    if (visited.has(nextId))
                        break;
                    visited.add(nextId);
                    cur = stmtById.get(nextId, ...scopes, ...crossOwnerArgs);
                    hops += 1;
                }
                if (!cur || Number(cur.archived) !== 0 || Number(cur.superseded_by) > 0)
                    continue;
                if (!allowDm && isRowDmCheck(cur))
                    continue;
                if (cur.kind === 'habit' && cur.category === '候选习惯')
                    continue;
                if (!includeNoInject && Number(cur.no_inject) === 1)
                    continue;
                if (factDecay(cur) <= 0)
                    continue;
                if (!pool.has(cur.id))
                    pool.set(cur.id, cur);
                if (!seenTerminal.has(cur.id)) {
                    seenTerminal.add(cur.id);
                    supersededChainHits.push(cur);
                }
            }
        }
    }
    // 明确问某天时可按事件日期找到正文里没有写日期的旧事实。
    const date = rawQ.match(/(?:^|\D)(\d{4})[-年/](\d{1,2})[-月/](\d{1,2})(?!\d)/);
    const dated = [];
    if (date) {
        const day = [date[1], date[2].padStart(2, '0'), date[3].padStart(2, '0')].join('-');
        const rows = prepareRecallStmt(`SELECT * FROM memory_facts WHERE archived=0 AND event_date<>''
        AND event_date=? AND ${visClausePlain} AND ${noInjectClausePlain} ${recentOwnerFilter}
        AND (scope IN (${placeholders})${crossScopeOwnerPlain})
        ORDER BY importance DESC,updated_at DESC LIMIT 16`).all(day, ...recentOwnerArgs, ...scopes, ...crossOwnerArgs);
        for (const row of rows) {
            if (factDecay(row) <= 0)
                continue;
            pool.set(row.id, row);
            dated.push(row);
        }
    }
    return { dated, supersededChainHits };
}
function rankCandidates({ getFactBm25DocKey }, plan, { pool, wgExpandedItems }, { effMinC, factDecay }, { dated, supersededChainHits }) {
    const { q, lim, includeNoInject, isPrivate, cleanOwner, rawQ, isWechatScope } = plan;
    const aliveCandidates = [];
    for (const candidate of pool.values()) {
        if (factDecay(candidate) > 0)
            aliveCandidates.push(candidate);
    }
    if (!aliveCandidates.length)
        return [];
    // 无 query（如全局列表/概览拉取）：维持重要度 + 时间 + MMR 多样性排序
    if (!q) {
        const recencyRanked = aliveCandidates.sort((a, b) => Number(b.importance) - Number(a.importance) ||
            (Number(b.updated_at) || Number(b.created_at) || 0) -
                (Number(a.updated_at) || Number(a.created_at) || 0));
        return fuseRrfAndMmr([{ items: recencyRanked, weight: 1.0 }], {
            limit: lim,
            getId: (r) => r.id,
            getDocumentKey: getFactBm25DocKey,
            getText: (r) => r.content,
            getDecay: factDecay,
        });
    }
    // 2. 猫的记忆「证据门槛只卡 C」：门槛仅校验稀有词证据饱和度 evidenceC，淡忘系数只参与过槛后的最终排序
    const bm25Ranked = rankByBm25(aliveCandidates, q, {
        getText: factText,
        getDocumentKey: getFactBm25DocKey,
        minScore: 0.05,
        minEvidenceC: effMinC,
    });
    const bm25Hits = bm25Ranked.map((x) => x.item);
    let wgHits = [];
    if (wgExpandedItems.length > 0) {
        const nDocs = aliveCandidates.length;
        const candTexts = aliveCandidates.map((r) => `${r.fact_key || ''} ${r.hooks || ''} ${r.content || ''}`);
        const activeTerms = [];
        for (const item of wgExpandedItems) {
            let df = 0;
            for (let i = 0; i < nDocs; i += 1) {
                if (candTexts[i].includes(item.word))
                    df += 1;
            }
            if (df > 0 && (nDocs <= 4 || df <= Math.ceil(nDocs * 0.5))) {
                activeTerms.push({ word: item.word, idfWeight: item.weight * Math.log(1 + nDocs / df) });
            }
        }
        if (activeTerms.length > 0) {
            const scoredWg = [];
            for (let i = 0; i < nDocs; i += 1) {
                let sc = 0;
                for (let j = 0; j < activeTerms.length; j += 1) {
                    if (candTexts[i].includes(activeTerms[j].word))
                        sc += activeTerms[j].idfWeight;
                }
                if (sc > 0)
                    scoredWg.push({ row: aliveCandidates[i], sc });
            }
            scoredWg.sort((a, b) => b.sc - a.sc || (Number(b.row.importance) || 0) - (Number(a.row.importance) || 0));
            wgHits = scoredWg.slice(0, Math.max(lim * 2, 8)).map((x) => x.row);
        }
    }
    // 主动按需检索（includeNoInject=true）只返回真正命中证据的记忆，不夹带无关置顶；自动注入保留 ★5 核心置顶常驻
    const pinnedCore = includeNoInject
        ? []
        : aliveCandidates
            .filter((r) => Number(r.importance) >= 5 &&
            (isPrivate || !cleanOwner || !r.owner_uid || String(r.owner_uid) === cleanOwner))
            .sort((a, b) => (Number(b.updated_at) || 0) - (Number(a.updated_at) || 0));
    if (!dated.length &&
        bm25Hits.length === 0 &&
        wgHits.length === 0 &&
        supersededChainHits.length === 0 &&
        pinnedCore.length === 0) {
        return [];
    }
    const rrfChannels = [];
    if (dated.length)
        rrfChannels.push({ items: dated, weight: 1.8 });
    if (cleanOwner && /我(?:的|上次|之前|那天|说过|喜欢|答应)/.test(rawQ)) {
        const personal = bm25Hits.filter((row) => row.owner_uid === cleanOwner && /^wechat:/i.test(row.scope) === isWechatScope);
        if (personal.length)
            rrfChannels.push({ items: personal, weight: 0.65 });
    }
    if (wgHits.length > 0) {
        rrfChannels.push({ items: wgHits, weight: 0.58 });
    }
    if (bm25Hits.length > 0) {
        rrfChannels.push({ items: bm25Hits, weight: 2.0 });
        const hitImportanceOrder = [...bm25Hits].sort((a, b) => Number(b.importance) - Number(a.importance) ||
            (Number(b.updated_at) || 0) - (Number(a.updated_at) || 0));
        rrfChannels.push({ items: hitImportanceOrder, weight: 0.45 });
    }
    if (supersededChainHits.length > 0) {
        rrfChannels.push({ items: supersededChainHits, weight: 1.85 });
    }
    if (pinnedCore.length > 0) {
        rrfChannels.push({ items: pinnedCore, weight: 0.55 });
    }
    return fuseRrfAndMmr(rrfChannels, {
        limit: lim,
        getId: (r) => r.id,
        getDocumentKey: getFactBm25DocKey,
        getText: (r) => r.content,
        getDecay: factDecay,
    });
}
export function createLexicalRecall({ isClosed, db, getWordGraph, getMoodState, checkHasSupersededFacts, isPrivateMemoryScope, buildOwnerInteropPlan, DEFAULT_EXPLICIT_LOOKUP_MIN_EVIDENCE_C, DEFAULT_AUTO_INJECT_MIN_EVIDENCE_C, }) {
    const ports = {
        isClosed,
        db,
        getWordGraph,
        ...(getMoodState ? { getMoodState } : {}),
        checkHasSupersededFacts,
        isPrivateMemoryScope,
        buildOwnerInteropPlan,
        DEFAULT_EXPLICIT_LOOKUP_MIN_EVIDENCE_C,
        DEFAULT_AUTO_INJECT_MIN_EVIDENCE_C,
    };
    const caches = createRecallCaches(ports.db);
    function recall(options = {}) {
        const plan = planRecall(ports, caches, options);
        if (!plan)
            return [];
        const { rawQ, includeNoInject, q, rankedRows, lim } = plan;
        if (rawQ && !includeNoInject && !passesMemoryQueryGate(q)) {
            return rankedRows({ pinned: true, take: lim });
        }
        const candidates = gatherCandidates(ports, caches, plan);
        const policy = scoringPolicy(ports, plan);
        const related = findRelatedFacts(caches, plan, candidates, policy);
        return rankCandidates(caches, plan, candidates, policy, related);
    }
    return { recall, ...caches };
}
