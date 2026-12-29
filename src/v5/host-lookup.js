import { fallbackChannel } from '../runtime-error-telemetry.js';
import { isPrivateSessionKey } from '../platform-key.js';
import { cleanSuspectedMemePhrase, detectSuspectedMeme } from '../meme-suspect.js';
function firstLookupHits(items) {
    return Array.isArray(items) ? items.slice(0, 6) : [];
}
/**
 * 宿主侧 `<lookup type="memory|history|wiki|slang" query="..."/>` 零工具安全代查执行器：
 * 严格将检索作用域锁定在当前会话 `key`，返回脱敏裁剪后的 `<lookup-result>` 续写提示词。
 */
export function executeHostLookup({ lookupEnv, key, readThroughSeq = null, sqliteMemory = null, querySlangFn = null, sanitize = (s) => String(s ?? ''), maxChars = 900, nowMs = undefined, } = {}) {
    const cleanKey = String(key || '').trim();
    const lType = String(lookupEnv?.lookupType || 'memory')
        .trim()
        .toLowerCase();
    const query = String(lookupEnv?.query || '')
        .trim()
        .slice(0, 80);
    const isPriv = isPrivateSessionKey(cleanKey) || cleanKey === 'desktop:pet';
    const clock = Number(nowMs);
    const effectiveNowMs = Number.isFinite(clock) ? clock : Date.now();
    const lines = [];
    if (lType === 'history') {
        if (sqliteMemory && typeof sqliteMemory.searchHistory === 'function') {
            const res = sqliteMemory.searchHistory({ scope: cleanKey, query, limit: 6 });
            for (const item of firstLookupHits(res?.items)) {
                const who = sanitize(String(item.nickname || item.userId || '群友')).slice(0, 20);
                const txt = sanitize(String(item.text || ''))
                    .replace(/\s+/g, ' ')
                    .trim()
                    .slice(0, 110);
                const tsStr = item.createdAt
                    ? new Date(item.createdAt).toLocaleString('zh-CN', { hour12: false })
                    : '';
                if (txt)
                    lines.push(`- [${tsStr}] ${who}: ${txt}`);
            }
        }
    }
    else if (lType === 'wiki') {
        appendWikiMatches(lines, sqliteMemory, query, cleanKey, isPriv, effectiveNowMs, sanitize);
    }
    else if (lType === 'slang') {
        if (typeof querySlangFn === 'function') {
            const hits = querySlangFn(query, cleanKey);
            for (const h of firstLookupHits(hits)) {
                const term = sanitize(String(h?.content || h?.term || h?.word || '')).slice(0, 32);
                const meaning = sanitize(String(h?.meaning || h?.definition || '')).slice(0, 100);
                const usage = sanitize(String(h?.usage || '')).slice(0, 60);
                if (term && meaning) {
                    lines.push(`- ${term}：${meaning}${usage ? `（用法：${usage}）` : ''}`);
                }
            }
        }
    }
    else {
        // 默认 memory (L1/L2 混合召回 + 主动 <lookup> 解锁 no_inject=1 永久归档卡 + 回想命中升温)
        if (sqliteMemory && typeof sqliteMemory.recall === 'function') {
            const facts = sqliteMemory.recall({
                scope: cleanKey,
                query: query || '',
                limit: 6,
                includeDm: isPriv,
                includeNoInject: true,
                nowMs: effectiveNowMs,
            });
            const pickedFacts = firstLookupHits(facts);
            for (const f of pickedFacts) {
                const isPerm = Boolean(f?.no_inject || f?.noInject);
                const cat = sanitize(String(f.category || '事实')).slice(0, 12);
                const tag = isPerm ? `📌永久卡/${cat}` : cat;
                const keyHint = f?.fact_key ? `(${sanitize(String(f.fact_key)).slice(0, 20)}) ` : '';
                const body = sanitize(String(f.content || ''))
                    .replace(/\s+/g, ' ')
                    .trim()
                    .slice(0, 180);
                if (body)
                    lines.push(`- [${tag}] ${keyHint}${body}`);
            }
            if (pickedFacts.length > 0 && typeof sqliteMemory.touchRecalledFacts === 'function') {
                sqliteMemory.touchRecalledFacts(pickedFacts.map((f) => f?.id), { nowMs: effectiveNowMs });
            }
        }
    }
    let bodyText = lines.length > 0 ? lines.join('\n') : '（当前会话作用域内未检索到匹配记录）';
    if (bodyText.length > maxChars) {
        bodyText = `${bodyText.slice(0, maxChars - 1)}…`;
    }
    const seqHint = readThroughSeq !== null && readThroughSeq !== undefined ? String(readThroughSeq) : '快照readThroughSeq';
    const prompt = [
        `<lookup-result type="${lType}" query="${query.replace(/"/g, "'")}" hits="${lines.length}">`,
        bodyText,
        `</lookup-result>`,
        `以上为宿主在当前会话作用域内为你只读代查的结果（本轮查询配额已用完，严禁再次输出 <lookup/>）。请立即基于上述结果单轮输出 <cat-reply seq="${seqHint}">回复正文</cat-reply> 或 <cat-silent seq="${seqHint}"/> 结束本回合！`,
    ].join('\n');
    return {
        lookupType: lType,
        query,
        hitCount: lines.length,
        bodyText,
        continuationPrompt: prompt,
    };
}
/**
 * 宿主侧异步 `<lookup type="memory|history|wiki|slang|web" query="..."/>` 执行器：
 * - 完整保持同步 `executeHostLookup` 本地作用域隔离语义；
 * - 新增 `type="web"`（兼容 `search`/`net`/`meme`）实时联网快查；
 * - 当 `type="slang"` 在本地已确认黑话库命中为 0 且 `onlineSlangFallback !== false` 时，自动联网查梗补位，消除手动审批盲区。
 */
export async function executeHostLookupAsync({ lookupEnv, key, readThroughSeq = null, sqliteMemory = null, querySlangFn = null, webLookupFn = null, onlineSlangFallback = true, sanitize = (s) => String(s ?? ''), maxChars = 900, nowMs = undefined, } = {}) {
    const lType = String(lookupEnv?.lookupType || 'memory')
        .trim()
        .toLowerCase();
    const query = String(lookupEnv?.query || '')
        .trim()
        .slice(0, 80);
    const isExplicitWebType = lType === 'web' || lType === 'search' || lType === 'net' || lType === 'meme';
    const isMemeLikeWeb = isExplicitWebType &&
        (lType === 'meme' ||
            /(?:什么梗|啥梗|黑话|空耳|谐音)/i.test(query) ||
            detectSuspectedMeme({ unreadMessages: [{ plain: query }], directedWake: true }).suspected);
    // 查梗铁律：无论传 type="slang" 还是带梗意图的 type="web|meme"，一律先查本地已确认黑话库，命中零延迟返回
    if (!isExplicitWebType || (isMemeLikeWeb && typeof querySlangFn === 'function')) {
        const cleanedPhrase = cleanSuspectedMemePhrase(query).phrase || query;
        const localEnv = isExplicitWebType
            ? { ...lookupEnv, lookupType: 'slang', query: cleanedPhrase }
            : lookupEnv;
        const localRes = executeHostLookup({
            lookupEnv: localEnv,
            key,
            readThroughSeq,
            sqliteMemory,
            querySlangFn,
            sanitize,
            maxChars,
            nowMs,
        });
        if (isExplicitWebType) {
            if (localRes.hitCount > 0)
                return { ...localRes, lookupType: lType, source: 'local' };
        }
        else {
            const shouldFallbackOnline = Boolean(lType === 'slang' &&
                localRes.hitCount === 0 &&
                onlineSlangFallback !== false &&
                typeof webLookupFn === 'function' &&
                query);
            if (!shouldFallbackOnline) {
                return { ...localRes, source: 'local' };
            }
        }
    }
    const lines = [];
    let matchedTier = 'none';
    const runWebLookup = async (activeWebLookupFn) => {
        try {
            const webMode = lType === 'slang' || lType === 'meme' || isMemeLikeWeb ? 'slang' : 'web';
            const webRes = await activeWebLookupFn(query, { mode: webMode, maxResults: 4 });
            matchedTier = String(webRes?.matchedTier || (lines.length > 0 ? 'full_meme' : 'none'));
            const items = Array.isArray(webRes) ? webRes : Array.isArray(webRes?.results) ? webRes.results : [];
            for (const item of items.slice(0, 4)) {
                if (!item || typeof item !== 'object')
                    continue;
                const title = sanitize(String(item.title || ''))
                    .replace(/\s+/g, ' ')
                    .trim()
                    .slice(0, 72);
                const snippet = sanitize(String(item.snippet || item.description || ''))
                    .replace(/\s+/g, ' ')
                    .trim()
                    .slice(0, 200);
                if (title && snippet)
                    lines.push(`- 【${title}】${snippet}`);
                else if (snippet || title)
                    lines.push(`- ${snippet || title}`);
            }
            if (lines.length > 0 && matchedTier === 'none')
                matchedTier = 'full_meme';
        }
        catch (cause) {
            fallbackChannel.publish('v2-hybrid-speedup:fallback:executeHostLookupAsync.webLookupFn', cause);
        }
    };
    if (typeof webLookupFn === 'function' && query) {
        await runWebLookup(webLookupFn);
    }
    let bodyText = lines.length > 0
        ? lines.join('\n')
        : '（本地词库与公开联网检索均未找到该句/词条的确切梗出处，可能只是普通日常表达或小圈子口癖，请正常按字面回答或自然反问一句，切勿硬编装懂）';
    if (matchedTier === 'entity_only' && lines.length > 0) {
        bodyText = `（注意：完整原话「${query}」未查到现成网络梗，以下仅为末尾降级查到的相关人物/实体背景；请勿强行装懂编梗，按字面自然回应或随口问一句即可）\n${bodyText}`;
    }
    if (bodyText.length > maxChars) {
        bodyText = `${bodyText.slice(0, maxChars - 1)}…`;
    }
    const seqHint = readThroughSeq !== null && readThroughSeq !== undefined ? String(readThroughSeq) : '快照readThroughSeq';
    const replyGuide = lines.length > 0 && matchedTier !== 'entity_only'
        ? '若上方已命中网络梗/台词出处，请直接顺着梗意或下句自然接话互动（不要一本正经做百科解释）；'
        : '若未查到确切梗意，请自然按字面聊或随口问一句（切勿装懂硬编）；';
    const prompt = [
        `<lookup-result type="${lType}" query="${query.replace(/"/g, "'")}" hits="${lines.length}" source="online" tier="${matchedTier}">`,
        bodyText,
        `</lookup-result>`,
        `以上为宿主检索结果（本轮查询配额已用完，严禁再次输出 <lookup/>，且不要贴网址或暴露检索过程）。${replyGuide}请立即结合角色语气单轮输出 <cat-reply seq="${seqHint}">回复正文</cat-reply> 或 <cat-silent seq="${seqHint}"/> 结束本回合！`,
    ].join('\n');
    return {
        lookupType: lType,
        query,
        hitCount: lines.length,
        matchedTier,
        source: 'online',
        bodyText,
        continuationPrompt: prompt,
    };
}
function appendWikiMatches(lines, sqliteMemory, query, cleanKey, isPriv, effectiveNowMs, sanitize) {
    // 猫的记忆渐进翻档：空 query 先给全景目录索引（0 Schema 膨胀）；带 query 精准穿透 Wiki/日记页与永久归档卡
    if (!query && sqliteMemory && typeof sqliteMemory.getArchiveIndex === 'function') {
        const idx = sqliteMemory.getArchiveIndex({ scope: cleanKey, includeDm: isPriv });
        if (idx?.ok && idx.formatted) {
            for (const ln of String(idx.formatted).split('\n')) {
                const cleanLn = sanitize(ln).trim();
                if (cleanLn)
                    lines.push(cleanLn);
            }
        }
    }
    else if (sqliteMemory && typeof sqliteMemory.listWikiPages === 'function') {
        let pages = sqliteMemory.listWikiPages({
            scope: cleanKey,
            query,
            includeGroupMembers: true,
            includeDm: isPriv,
            limit: 8,
        });
        if (query && Array.isArray(pages) && pages.length > 0) {
            const kw = query.toLowerCase();
            const exactFiltered = pages.filter((p) => String(p.title || '')
                .toLowerCase()
                .includes(kw) ||
                String(p.markdown || '')
                    .toLowerCase()
                    .includes(kw));
            if (exactFiltered.length > 0)
                pages = exactFiltered;
        }
        const pageList = Array.isArray(pages) ? pages : [];
        for (const p of pageList.slice(0, 3)) {
            const md = sanitize(String(p.markdown || ''))
                .replace(/\s+/g, ' ')
                .trim()
                .slice(0, 280);
            if (md)
                lines.push(`- 【${sanitize(p.title || p.wikiKey)}】${md}`);
        }
        let permCards = [];
        if (query && typeof sqliteMemory.recall === 'function') {
            const recalled = sqliteMemory.recall({
                scope: cleanKey,
                query,
                limit: 6,
                includeDm: isPriv,
                includeNoInject: true,
                nowMs: effectiveNowMs,
            });
            const recalledList = Array.isArray(recalled) ? recalled : [];
            permCards = recalledList.filter((f) => Boolean(f?.no_inject || f?.noInject));
            const shownPerm = permCards.slice(0, 3);
            for (const f of shownPerm) {
                const cat = sanitize(String(f.category || '归档卡')).slice(0, 12);
                const body = sanitize(String(f.content || ''))
                    .replace(/\s+/g, ' ')
                    .trim()
                    .slice(0, 160);
                if (body)
                    lines.push(`- [📌永久卡/${cat}] ${body}`);
            }
            if (shownPerm.length > 0 && typeof sqliteMemory.touchRecalledFacts === 'function') {
                sqliteMemory.touchRecalledFacts(shownPerm.map((f) => f?.id), { nowMs: effectiveNowMs });
            }
        }
        const hiddenCount = Math.max(0, pageList.length - 3) + Math.max(0, permCards.length - 3);
        if (hiddenCount > 0) {
            lines.push(`- （渐进翻档提示：当前作用域还有 ${hiddenCount} 条相关档案未展开，后续回合可缩小关键词继续检索）`);
        }
    }
}
