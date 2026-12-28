import { fallbackChannel } from '../runtime-error-telemetry.js';
import { extractInterestTagsFromTexts, sanitizeDisplayName } from '../memory/text-and-member-heuristics.js';
import { rankByBm25 } from '../bm25-search.js';
import { getAffectionBeijingDate } from '../affection-system.js';
function writeGroupPages({ db, expandQqCompatibleScopes }, upsertWikiPageRow, nowMs, maxPages) {
    let updated = 0;
    // 1) 群组结构化 Wiki 页
    const groupScopes = db
        .prepareCached(`
      SELECT DISTINCT scope FROM memory_facts
      WHERE archived = 0 AND (scope LIKE 'group:%' OR scope LIKE 'qq:group:%' OR scope LIKE 'wechat:group:%')
      LIMIT ?
    `)
        .all(Math.max(5, Math.floor(maxPages / 2)))
        .map((r) => r.scope);
    for (const sc of groupScopes) {
        const compatSc = expandQqCompatibleScopes(sc);
        const scHolders = compatSc.map(() => '?').join(', ');
        const facts = db
            .prepareCached(`
        SELECT category, content, importance, hits FROM memory_facts
        WHERE scope IN (${scHolders}) AND archived = 0 AND NOT (kind = 'habit' AND category = '候选习惯') AND COALESCE(visibility, 'public') <> 'dm'
        ORDER BY importance DESC, hits DESC, updated_at DESC LIMIT 18
      `)
            .all(...compatSc);
        const gm = db
            .prepareCached(`SELECT summary FROM group_memories WHERE scope IN (${scHolders}) ORDER BY (CASE WHEN summary <> '' THEN 0 ELSE 1 END), updated_at DESC LIMIT 1`)
            .get(...compatSc);
        if (!facts.length && !gm?.summary)
            continue;
        const mdLines = [`# 群组知识页 (${sc})`, ''];
        if (gm?.summary) {
            mdLines.push('## 群聊氛围与近期摘要', String(gm.summary).trim(), '');
        }
        if (facts.length) {
            mdLines.push('## 核心沉淀事实');
            for (const f of facts) {
                mdLines.push(`- [${f.category || '其他'} · ★${f.importance}] ${f.content}`);
            }
            mdLines.push('');
        }
        if (upsertWikiPageRow({
            wikiKey: `group:${sc}`,
            kind: 'group',
            scope: sc,
            title: `群组 Wiki · ${sc}`,
            markdown: mdLines.join('\n'),
            factCount: facts.length,
            nowMs,
        })) {
            updated += 1;
        }
    }
    return updated;
}
function writeMemberPages({ db, formatProfileScope, isPrivateProfileGroupId, expandQqCompatibleScopes, safeParseJsonArray, }, upsertWikiPageRow, nowMs, maxPages) {
    let updated = 0;
    // 2) 活跃成员结构化 Wiki 页
    const topProfiles = db
        .prepareCached(`
      SELECT group_id, user_id, nickname, summary, dm_summary, tags_json, aliases_json, relation, dm_relation, affinity
      FROM member_profiles
      WHERE user_id <> '' AND (msg_count >= 2 OR summary <> '' OR dm_summary <> '')
      ORDER BY updated_at DESC LIMIT ?
    `)
        .all(Math.max(8, Math.ceil(maxPages / 2)));
    for (const p of topProfiles) {
        const scopeKey = formatProfileScope(p.group_id, p.user_id);
        const isPriv = isPrivateProfileGroupId(p.group_id);
        const wcFlag = String(p.group_id || '')
            .toLowerCase()
            .startsWith('wechat:')
            ? 1
            : 0;
        const compatScopes = expandQqCompatibleScopes(scopeKey);
        const scopeHolders = compatScopes.map(() => '?').join(', ');
        const facts = isPriv
            ? db
                .prepareCached(`
            SELECT category, content, importance FROM memory_facts
            WHERE archived = 0 AND NOT (kind = 'habit' AND category = '候选习惯')
              AND (owner_uid = ? OR scope IN (${scopeHolders}))
              AND COALESCE(visibility, 'public') = 'dm'
              AND ((? = 1 AND LOWER(scope) LIKE 'wechat:%') OR (? = 0 AND LOWER(scope) NOT LIKE 'wechat:%'))
            ORDER BY importance DESC, updated_at DESC LIMIT 14
          `)
                .all(p.user_id, ...compatScopes, wcFlag, wcFlag)
            : db
                .prepareCached(`
            SELECT category, content, importance FROM memory_facts
            WHERE archived = 0 AND NOT (kind = 'habit' AND category = '候选习惯')
              AND owner_uid = ? AND scope IN (${scopeHolders})
              AND COALESCE(visibility, 'public') <> 'dm'
            ORDER BY importance DESC, updated_at DESC LIMIT 14
          `)
                .all(p.user_id, ...compatScopes);
        const tags = safeParseJsonArray(p.tags_json, 8);
        const aliases = safeParseJsonArray(p.aliases_json, 8);
        const summaryTxt = String((isPriv ? p.dm_summary : p.summary) || p.summary || '').trim();
        const relationTxt = String((isPriv ? p.dm_relation : p.relation) || p.relation || '').trim();
        if (!facts.length && !summaryTxt && !tags.length)
            continue;
        const display = p.nickname || p.user_id;
        const md = [
            `# 人物档案 Wiki · ${display} (${p.user_id})`,
            '',
            `- **作用域**: ${scopeKey}`,
            relationTxt ? `- **关系定位**: ${relationTxt}` : '',
            aliases.length ? `- **常用称呼**: ${aliases.join('、')}` : '',
            tags.length ? `- **兴趣标签**: ${tags.join(' / ')}` : '',
            `- **当前好感度**: ${Number(p.affinity) || 0}`,
            '',
        ].filter(Boolean);
        if (summaryTxt)
            md.push('## 画像综述', summaryTxt, '');
        if (facts.length) {
            md.push('## 已核验长期事实');
            for (const f of facts)
                md.push(`- [${f.category || '其他'} · ★${f.importance}] ${f.content}`);
            md.push('');
        }
        if (upsertWikiPageRow({
            wikiKey: `member:${p.group_id}:${p.user_id}`,
            kind: 'member',
            scope: scopeKey,
            title: `成员 Wiki · ${display}`,
            markdown: md.join('\n'),
            factCount: facts.length,
            nowMs,
        })) {
            updated += 1;
        }
    }
    return updated;
}
function writeDailyPages({ db, expandQqCompatibleScopes }, upsertWikiPageRow, nowMs) {
    let updated = 0;
    // 3) 猫的记忆 0-Token 每日轻量日记页（凌晨 00:00-05:59 运行的 24h 窗口归属前一日，且 0-fact 不生成空壳日记）
    const dayWindowStart = nowMs - 24 * 3600_000;
    const bjHour = new Date(nowMs + 8 * 3600_000).getUTCHours();
    const todayStr = getAffectionBeijingDate(bjHour < 6 ? nowMs - 6 * 3600_000 : nowMs);
    const activeDayScopes = db
        .prepareCached(`
      SELECT scope, COUNT(*) AS cnt FROM raw_events
      WHERE created_at >= ? AND is_self = 0 AND (
        scope LIKE 'group:%' OR scope LIKE 'private:%'
        OR scope LIKE 'qq:group:%' OR scope LIKE 'qq:private:%'
        OR scope LIKE 'wechat:group:%' OR scope LIKE 'wechat:private:%'
      )
      GROUP BY scope
      HAVING cnt >= 6
      ORDER BY cnt DESC LIMIT 6
    `)
        .all(dayWindowStart);
    for (const row of activeDayScopes) {
        const sc = String(row.scope || '').trim();
        if (!sc)
            continue;
        const diaryKey = `diary:${sc}:${todayStr}`;
        const existingDiary = db
            .prepareCached(`SELECT wiki_key, markdown FROM memory_wiki WHERE wiki_key = ?`)
            .get(diaryKey);
        if (existingDiary && String(existingDiary.markdown || '').includes('<!-- llm-diary -->')) {
            continue;
        }
        const evs = db
            .prepareCached(`
        SELECT nickname, user_id, text FROM raw_events
        WHERE scope = ? AND created_at >= ? AND is_self = 0
        ORDER BY created_at DESC LIMIT 80
      `)
            .all(sc, dayWindowStart);
        const speakers = [
            ...new Set(evs.map((e) => sanitizeDisplayName(e.nickname, 24) || e.user_id).filter(Boolean)),
        ].slice(0, 8);
        const hotTags = extractInterestTagsFromTexts(evs.map((e) => e.text), 6);
        const isPriv = /^(?:(?:qq|wechat):)?private:/i.test(sc);
        const diaryScopes = expandQqCompatibleScopes(sc);
        const diaryHolders = diaryScopes.map(() => '?').join(', ');
        const dayFacts = db
            .prepareCached(`
        SELECT category, content FROM memory_facts
        WHERE scope IN (${diaryHolders}) AND archived = 0 AND updated_at >= ? AND NOT (kind = 'habit' AND category = '候选习惯')
          AND (${isPriv ? '1 = 1' : "COALESCE(visibility, 'public') <> 'dm'"})
        ORDER BY importance DESC, updated_at DESC LIMIT 8
      `)
            .all(...diaryScopes, dayWindowStart);
        if (dayFacts.length === 0)
            continue;
        const md = [
            `# ${todayStr} · ${isPriv ? '私聊日记' : '群聊日常纪要'} (${sc})`,
            '',
            `- **活跃发言**: ${evs.length} 条（${speakers.length ? `主要参与：${speakers.join('、')}` : '日常互动'}）`,
            hotTags.length ? `- **高频话题词**: ${hotTags.join(' / ')}` : '',
            '',
        ].filter(Boolean);
        md.push('## 当日沉淀事实');
        for (const df of dayFacts)
            md.push(`- [${df.category || '记录'}] ${df.content}`);
        md.push('');
        if (upsertWikiPageRow({
            wikiKey: diaryKey,
            kind: 'diary',
            scope: sc,
            title: `${todayStr} · ${isPriv ? '私聊日记' : '群聊纪要'} (${sc})`,
            markdown: md.join('\n'),
            factCount: dayFacts.length,
            nowMs,
        })) {
            updated += 1;
        }
    }
    return updated;
}
function createPageQueries({ db, isClosed, expandQqCompatibleScopes }) {
    function getWikiPage(wikiKey) {
        if (isClosed())
            return null;
        const row = db
            .prepareCached(`SELECT * FROM memory_wiki WHERE wiki_key = ?`)
            .get(String(wikiKey || '').trim());
        if (!row)
            return null;
        return {
            wikiKey: row.wiki_key,
            kind: row.kind,
            scope: row.scope,
            title: row.title,
            markdown: row.markdown,
            factCount: Number(row.fact_count) || 0,
            version: Number(row.version) || 1,
            updatedAt: Number(row.updated_at) || 0,
        };
    }
    function listWikiPages({ scope = '', kind = '', query = '', includeGroupMembers = true, includeDm = undefined, limit = 50, } = {}) {
        if (isClosed())
            return [];
        const cap = Math.min(200, Math.max(1, Math.round(Number(limit) || 50)));
        const cleanScope = String(scope || '').trim();
        const cleanKind = String(kind || '').trim();
        const cleanQuery = String(query || '').trim();
        const isPrivScope = /^(?:(?:qq|wechat):)?private:/i.test(cleanScope);
        const allowDm = includeDm !== undefined ? Boolean(includeDm || isPrivScope) : !cleanScope || isPrivScope;
        const clauses = [];
        const params = [];
        if (cleanScope) {
            const compatScopes = expandQqCompatibleScopes(cleanScope);
            const scopeHolders = compatScopes.map(() => '?').join(', ');
            const gm = /^(?:(qq|wechat):)?group:(\d+)$/i.exec(cleanScope);
            if (gm && includeGroupMembers !== false) {
                const isWc = (gm[1] || '').toLowerCase() === 'wechat';
                const memberPrefix = isWc ? `member:wechat:${gm[2]}:%` : `member:${gm[2]}:%`;
                clauses.push(`(scope IN (${scopeHolders}) OR wiki_key LIKE ?)`);
                params.push(...compatScopes, memberPrefix);
            }
            else {
                clauses.push(`scope IN (${scopeHolders})`);
                params.push(...compatScopes);
            }
        }
        if (cleanKind) {
            clauses.push('kind = ?');
            params.push(cleanKind);
        }
        if (!allowDm) {
            clauses.push("scope NOT LIKE 'private:%' AND scope NOT LIKE '%:private:%' AND wiki_key NOT LIKE 'member:private:%' AND wiki_key NOT LIKE 'member:wechat:private:%'");
        }
        const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
        const fetchCap = cleanQuery ? Math.max(cap * 3, 120) : cap;
        const rows = db
            .prepareCached(`SELECT * FROM memory_wiki ${whereSql} ORDER BY updated_at DESC LIMIT ?`)
            .all(...params, fetchCap);
        const mapped = rows.map((row) => ({
            wikiKey: row.wiki_key,
            kind: row.kind,
            scope: row.scope,
            title: row.title,
            markdown: row.markdown,
            factCount: Number(row.fact_count) || 0,
            version: Number(row.version) || 1,
            updatedAt: Number(row.updated_at) || 0,
        }));
        if (!cleanQuery || !mapped.length) {
            return mapped.slice(0, cap);
        }
        const qLow = cleanQuery.toLowerCase();
        const substrHits = [];
        const substrSet = new Set();
        for (const item of mapped) {
            if (`${item.title} ${item.wikiKey} ${item.markdown}`.toLowerCase().includes(qLow)) {
                substrHits.push(item);
                substrSet.add(item.wikiKey);
            }
        }
        const bm25Pool = mapped.filter((item) => !substrSet.has(item.wikiKey));
        const bm25Hits = rankByBm25(bm25Pool, cleanQuery, {
            getText: (it) => `${it.title} ${it.markdown}`,
            minScore: 0.08,
        }).map((r) => r.item);
        return [...substrHits, ...bm25Hits].slice(0, cap);
    }
    return { getWikiPage, listWikiPages };
}
export function createWikiPages(ports) {
    const { db, isClosed } = ports;
    function upsertWikiPageRow({ wikiKey, kind, scope, title, markdown, factCount = 0, nowMs = Date.now(), }) {
        if (isClosed() || !wikiKey || !markdown)
            return false;
        db.prepareCached(`
      INSERT INTO memory_wiki(wiki_key, kind, scope, title, markdown, fact_count, version, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, 1, ?)
      ON CONFLICT(wiki_key) DO UPDATE SET
        title = excluded.title,
        markdown = excluded.markdown,
        fact_count = excluded.fact_count,
        version = CASE WHEN memory_wiki.markdown <> excluded.markdown THEN memory_wiki.version + 1 ELSE memory_wiki.version END,
        updated_at = excluded.updated_at
    `).run(String(wikiKey), String(kind || 'group'), String(scope || 'global'), String(title || wikiKey), String(markdown), Number(factCount) || 0, nowMs);
        return true;
    }
    function synthesizeWikiPagesInTx(nowMs = Date.now(), maxPages = 40) {
        let updated = writeGroupPages(ports, upsertWikiPageRow, nowMs, maxPages);
        updated += writeMemberPages(ports, upsertWikiPageRow, nowMs, maxPages);
        updated += writeDailyPages(ports, upsertWikiPageRow, nowMs);
        // 4) 清理孤儿 Wiki 页（已删成员对应的 member:* 页与 0-fact 空壳自动日记）
        try {
            db.prepareCached(`
        DELETE FROM memory_wiki
        WHERE kind = 'member'
          AND NOT EXISTS (
            SELECT 1 FROM member_profiles mp
            WHERE memory_wiki.wiki_key = ('member:' || mp.group_id || ':' || mp.user_id)
          )
      `).run();
            db.prepareCached(`
        DELETE FROM memory_wiki
        WHERE kind = 'diary' AND fact_count <= 0 AND markdown NOT LIKE '%<!-- llm-diary -->%'
      `).run();
        }
        catch (cause) {
            fallbackChannel.publish('memory.wiki-dlq-and-relations:fallback:synthesizeWikiPagesInTx.run', cause);
        }
        return updated;
    }
    function rebuildWikiPages({ nowMs = Date.now(), maxPages = 60 } = {}) {
        if (isClosed())
            return 0;
        db.exec('BEGIN IMMEDIATE');
        try {
            const n = synthesizeWikiPagesInTx(nowMs, maxPages);
            db.exec('COMMIT');
            return n;
        }
        catch (err) {
            try {
                db.exec('ROLLBACK');
            }
            catch (cause) {
                fallbackChannel.publish('memory.wiki-dlq-and-relations:fallback:rebuildWikiPages.exec', cause);
            }
            throw err;
        }
    }
    return { upsertWikiPageRow, synthesizeWikiPagesInTx, rebuildWikiPages, ...createPageQueries(ports) };
}
