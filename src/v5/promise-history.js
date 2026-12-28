import { fallbackChannel } from '../runtime-error-telemetry.js';
import { selectHybridMemories, tokenizeMultilingual } from '../bm25-search.js';
import { sanitizeDisplayName } from '../memory/text-and-member-heuristics.js';
export function formatHistoryRow(row) {
    const ms = Number(row?.created_at) || 0;
    let timeText = '';
    if (ms > 0) {
        try {
            const d = new Date(ms);
            const pad = (n) => String(n).padStart(2, '0');
            timeText = `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
        }
        catch (cause) {
            fallbackChannel.publish('memory.self-promises-and-history:fallback:formatHistoryRow.Date', cause);
        }
    }
    return {
        id: Number(row?.id) || 0,
        userId: String(row?.user_id || ''),
        nickname: sanitizeDisplayName(row?.nickname || '', 40) || String(row?.user_id || ''),
        text: String(row?.text || '').slice(0, 280),
        isSelf: Boolean(row?.is_self),
        createdAt: ms,
        timeText,
    };
}
export function expandQqCompatibleScopes(scope = '') {
    const sc = String(scope || '').trim();
    if (!sc)
        return [];
    if (/^wechat:/i.test(sc))
        return [sc];
    const qqPrefixed = /^qq:(group|private):(\d{1,24})$/i.exec(sc);
    if (qqPrefixed) {
        const kind = qqPrefixed[1].toLowerCase();
        const id = qqPrefixed[2];
        return [`qq:${kind}:${id}`, `${kind}:${id}`];
    }
    const bare = /^(group|private):(\d{1,24})$/i.exec(sc);
    if (bare) {
        const kind = bare[1].toLowerCase();
        const id = bare[2];
        return [`${kind}:${id}`, `qq:${kind}:${id}`];
    }
    return [sc];
}
export function validateHistoryScope(scope = '') {
    const sc = String(scope || '').trim();
    if (/^desktop:pet$/i.test(sc))
        return 'desktop:pet';
    return /^(?:(?:qq|wechat):)?(group|private):\d{1,24}$/i.test(sc) ? sc : '';
}
function collectHistoryCandidates(db, q, baseWhere, baseParams) {
    const pool = new Map();
    const ftsTokens = [...new Set(tokenizeMultilingual(q).filter((t) => t.length >= 2))].slice(0, 8);
    if (ftsTokens.length > 0) {
        const quotedTokens = ftsTokens.slice(0, 6).map((t) => `"${t.replace(/"/g, '')}"`);
        const orExpr = quotedTokens.join(' OR ');
        if (quotedTokens.length >= 2) {
            const andExpr = quotedTokens.join(' AND ');
            try {
                const segAndRows = db
                    .prepareCached(`
            SELECT e.* FROM raw_events e
            JOIN raw_events_seg_fts seg ON e.id = seg.rowid
            WHERE raw_events_seg_fts MATCH ? AND ${baseWhere}
            ORDER BY e.created_at DESC, e.id DESC
            LIMIT 160
          `)
                    .all(andExpr, ...baseParams);
                for (const r of segAndRows)
                    pool.set(r.id, r);
            }
            catch (cause) {
                fallbackChannel.publish('memory.self-promises-and-history:fallback:searchHistory.all', cause);
            }
        }
        try {
            const segOrRows = db
                .prepareCached(`
          SELECT e.* FROM raw_events e
          JOIN raw_events_seg_fts seg ON e.id = seg.rowid
          WHERE raw_events_seg_fts MATCH ? AND ${baseWhere}
          ORDER BY e.created_at DESC, e.id DESC
          LIMIT 160
        `)
                .all(orExpr, ...baseParams);
            for (const r of segOrRows) {
                if (!pool.has(r.id))
                    pool.set(r.id, r);
            }
        }
        catch (cause) {
            fallbackChannel.publish('memory.self-promises-and-history:fallback:searchHistory.all', cause);
        }
        try {
            const ftsRows = db
                .prepareCached(`
          SELECT e.* FROM raw_events e
          JOIN raw_events_fts fts ON e.id = fts.rowid
          WHERE raw_events_fts MATCH ? AND ${baseWhere}
          ORDER BY e.created_at DESC, e.id DESC
          LIMIT 160
        `)
                .all(orExpr, ...baseParams);
            for (const r of ftsRows) {
                if (!pool.has(r.id))
                    pool.set(r.id, r);
            }
        }
        catch (cause) {
            fallbackChannel.publish('memory.self-promises-and-history:fallback:searchHistory.all', cause);
        }
    }
    // 针对无空格连续中文长词（unicode61 切整串可能不中），补充子串 LIKE 召回兜底
    const likeFragments = [q, ...ftsTokens.filter((t) => /[\u4e00-\u9fff]/.test(t) || t.length >= 3)].slice(0, 4);
    if (likeFragments.length > 0) {
        const likeOr = likeFragments.map(() => "e.text LIKE ? ESCAPE '\\'").join(' OR ');
        const likeArgs = likeFragments.map((f) => `%${f.replace(/[\\%_]/g, '\\$&')}%`);
        try {
            const likeRows = db
                .prepareCached(`
          SELECT e.* FROM raw_events e
          WHERE (${likeOr}) AND ${baseWhere}
          ORDER BY e.created_at DESC, e.id DESC
          LIMIT 160
        `)
                .all(...likeArgs, ...baseParams);
            for (const r of likeRows) {
                if (!pool.has(r.id))
                    pool.set(r.id, r);
            }
        }
        catch (cause) {
            fallbackChannel.publish('memory.self-promises-and-history:fallback:searchHistory.all', cause);
        }
    }
    return [...pool.values()];
}
export function createHistorySearch({ db, isClosed }) {
    return function searchHistory({ scope = '', query = '', sender = '', userId = '', afterTs = 0, beforeTs = 0, limit = 15, offset = 0, } = {}) {
        if (isClosed())
            return { ok: false, error: 'isClosed()', items: [] };
        const sc = validateHistoryScope(scope);
        if (!sc)
            return { ok: false, error: 'invalid_scope', items: [] };
        const compatScopes = expandQqCompatibleScopes(sc);
        const scopePlaceholders = compatScopes.map(() => '?').join(', ');
        const q = String(query ?? '').trim();
        const cleanSender = String(sender ?? '')
            .trim()
            .slice(0, 40);
        const cleanUid = String(userId ?? '')
            .trim()
            .replace(/\D/g, '');
        const after = Math.max(0, Number(afterTs) || 0);
        const before = Math.max(0, Number(beforeTs) || 0);
        const lim = Math.min(50, Math.max(1, Math.round(Number(limit) || 15)));
        const off = Math.max(0, Math.round(Number(offset) || 0));
        const baseClauses = [`e.scope IN (${scopePlaceholders})`];
        const baseParams = [...compatScopes];
        if (cleanUid) {
            baseClauses.push('e.user_id = ?');
            baseParams.push(cleanUid);
        }
        if (cleanSender) {
            baseClauses.push("e.nickname LIKE ? ESCAPE '\\'");
            baseParams.push(`%${cleanSender.replace(/[\\%_]/g, '\\$&')}%`);
        }
        if (after > 0) {
            baseClauses.push('e.created_at >= ?');
            baseParams.push(after);
        }
        if (before > 0) {
            baseClauses.push('e.created_at <= ?');
            baseParams.push(before);
        }
        const baseWhere = baseClauses.join(' AND ');
        if (!q) {
            const total = Number(db
                .prepareCached(`SELECT COUNT(*) AS c FROM raw_events e WHERE ${baseWhere}`)
                .get(...baseParams)?.c) || 0;
            const rows = db
                .prepareCached(`
        SELECT e.* FROM raw_events e
        WHERE ${baseWhere}
        ORDER BY e.created_at DESC, e.id DESC
        LIMIT ? OFFSET ?
      `)
                .all(...baseParams, lim, off);
            return {
                ok: true,
                scope: sc,
                query: '',
                total,
                hasMore: off + rows.length < total,
                nextOffset: off + rows.length,
                items: rows.map(formatHistoryRow),
            };
        }
        const allMatched = collectHistoryCandidates(db, q, baseWhere, baseParams);
        if (!allMatched.length) {
            return { ok: true, scope: sc, query: q, total: 0, hasMore: false, nextOffset: off, items: [] };
        }
        const ranked = selectHybridMemories(allMatched, {
            queryText: q,
            limit: allMatched.length,
            getText: (r) => `${r.nickname ? r.nickname + ' ' : ''}${r.text || ''}`,
            getTime: (r) => Number(r.created_at) || 0,
        });
        const sliced = ranked.slice(off, off + lim);
        return {
            ok: true,
            scope: sc,
            query: q,
            total: ranked.length,
            hasMore: off + sliced.length < ranked.length,
            nextOffset: off + sliced.length,
            items: sliced.map(formatHistoryRow),
        };
    };
}
export function createHistoryReader({ db, isClosed }) {
    function getHistoryContext({ scope = '', eventId, before = 6, after = 6 } = {}) {
        if (isClosed())
            return { ok: false, error: 'isClosed()', items: [] };
        const sc = validateHistoryScope(scope);
        if (!sc)
            return { ok: false, error: 'invalid_scope', items: [] };
        const anchorId = Number(eventId);
        if (!Number.isSafeInteger(anchorId) || anchorId <= 0) {
            return { ok: false, error: 'invalid_event_id', items: [] };
        }
        const compatScopes = expandQqCompatibleScopes(sc);
        const scopePlaceholders = compatScopes.map(() => '?').join(', ');
        const anchor = db
            .prepareCached(`SELECT * FROM raw_events WHERE id = ? AND scope IN (${scopePlaceholders})`)
            .get(anchorId, ...compatScopes);
        if (!anchor) {
            return { ok: false, error: 'event_not_found_in_scope', items: [] };
        }
        const rawBef = before === undefined || before === null || before === '' ? 6 : Number(before);
        const rawAft = after === undefined || after === null || after === '' ? 6 : Number(after);
        const befLim = Math.min(20, Math.max(0, Number.isFinite(rawBef) ? Math.round(rawBef) : 6));
        const aftLim = Math.min(20, Math.max(0, Number.isFinite(rawAft) ? Math.round(rawAft) : 6));
        const prevRows = befLim > 0
            ? db
                .prepareCached(`SELECT * FROM raw_events WHERE scope IN (${scopePlaceholders}) AND id < ? ORDER BY id DESC LIMIT ?`)
                .all(...compatScopes, anchorId, befLim)
                .reverse()
            : [];
        const nextRows = aftLim > 0
            ? db
                .prepareCached(`SELECT * FROM raw_events WHERE scope IN (${scopePlaceholders}) AND id > ? ORDER BY id ASC LIMIT ?`)
                .all(...compatScopes, anchorId, aftLim)
            : [];
        return {
            ok: true,
            scope: sc,
            anchorId,
            items: [...prevRows, anchor, ...nextRows].map(formatHistoryRow),
        };
    }
    function listHistoryPage({ scope = '', beforeId = 0, beforeTs = 0, limit = 20 } = {}) {
        if (isClosed())
            return { ok: false, error: 'isClosed()', items: [] };
        const sc = validateHistoryScope(scope);
        if (!sc)
            return { ok: false, error: 'invalid_scope', items: [] };
        const compatScopes = expandQqCompatibleScopes(sc);
        const scopePlaceholders = compatScopes.map(() => '?').join(', ');
        const lim = Math.min(50, Math.max(1, Math.round(Number(limit) || 20)));
        const bId = Math.max(0, Math.round(Number(beforeId) || 0));
        const bTs = Math.max(0, Number(beforeTs) || 0);
        const clauses = [`scope IN (${scopePlaceholders})`];
        const params = [...compatScopes];
        if (bId > 0) {
            clauses.push('id < ?');
            params.push(bId);
        }
        else if (bTs > 0) {
            clauses.push('created_at < ?');
            params.push(bTs);
        }
        const rowsDesc = db
            .prepareCached(`
      SELECT * FROM raw_events
      WHERE ${clauses.join(' AND ')}
      ORDER BY id DESC
      LIMIT ?
    `)
            .all(...params, lim + 1);
        const hasMore = rowsDesc.length > lim;
        const picked = hasMore ? rowsDesc.slice(0, lim) : rowsDesc;
        const asc = picked.reverse();
        return {
            ok: true,
            scope: sc,
            hasMore,
            oldestId: asc.length > 0 ? Number(asc[0].id) : 0,
            items: asc.map(formatHistoryRow),
        };
    }
    return { getHistoryContext, listHistoryPage };
}
