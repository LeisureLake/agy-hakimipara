import { extractPromisesFromText } from '../cat-memory-v20.js';
import { computeNextSpecialDayOccurrence, describeSpecialDayCountdown, formatLunarMonthDay, getUpcomingMajorFestival, solarToLunar, toBeijingYmd, } from '../lunar-days.js';
export async function getMemoryV2Events({ url, sendJson, sqliteMemory, }) {
    const groupId = String(url.searchParams.get('groupId') ?? '').trim();
    const userId = String(url.searchParams.get('userId') ?? '').trim();
    const limit = Number(url.searchParams.get('limit') ?? 30) || 30;
    sendJson({ ok: true, events: sqliteMemory.listMemberEvents({ groupId, userId, limit }) });
    return true;
}
export async function getMemoryV2Dlq({ url, sqliteMemory, sendJson, }) {
    const status = String(url.searchParams.get('status') ?? 'pending').trim();
    const limit = Number(url.searchParams.get('limit') ?? 50) || 50;
    const items = typeof sqliteMemory.listDlq === 'function' ? sqliteMemory.listDlq({ status, limit }) : [];
    const stats = typeof sqliteMemory.getDlqStats === 'function' ? sqliteMemory.getDlqStats() : {};
    sendJson({ ok: true, stats, items });
    return true;
}
export async function postMemoryV2DlqReplay({ readBody, ctx, semanticAux, sqliteMemory, sendJson, }) {
    const body = await readBody();
    const resolveRoleFor = (sc = '') => (typeof ctx.resolveSessionRole === 'function' ? ctx.resolveSessionRole(sc) : '') ||
        (typeof ctx.getSelfDisplayName === 'function' ? ctx.getSelfDisplayName() : '') ||
        '';
    const llmScopeFn = typeof semanticAux?.consolidateEventsWithLlm === 'function'
        ? (args) => semanticAux.consolidateEventsWithLlm({
            ...args,
            events: 'events' in args ? (args.events ?? []) : [],
            roleName: resolveRoleFor('scope' in args ? args.scope : ''),
        })
        : typeof semanticAux?.consolidateSleepWithLlm === 'function'
            ? (args) => semanticAux.consolidateSleepWithLlm({
                ...args,
                events: 'events' in args ? (args.events ?? []) : [],
            })
            : null;
    const llmMemberFn = typeof semanticAux?.consolidateMemberProfileWithLlm === 'function'
        ? (args) => semanticAux.consolidateMemberProfileWithLlm({
            ...args,
            roleName: resolveRoleFor('groupId' in args ? args.groupId : ''),
        })
        : null;
    if (body?.all === true) {
        const res = await sqliteMemory.replayAllPendingDlq({
            llmConsolidate: llmScopeFn,
            llmMemberConsolidate: llmMemberFn,
            limit: Number(body?.limit) || 20,
        });
        sendJson(res);
        return true;
    }
    const res = await sqliteMemory.replayDlqItem(body?.id ?? '', {
        llmConsolidate: llmScopeFn,
        llmMemberConsolidate: llmMemberFn,
    });
    sendJson(res, res.ok ? 200 : 400);
    return true;
}
export async function postMemoryV2DlqDiscard({ readBody, sqliteMemory, sendJson, }) {
    const body = await readBody();
    const ok = typeof sqliteMemory.discardDlqItem === 'function' ? sqliteMemory.discardDlqItem(body?.id ?? '') : false;
    sendJson({ ok }, ok ? 200 : 404);
    return true;
}
export async function getMemoryV2Wiki({ url, sqliteMemory, sendJson, }) {
    if (url.searchParams.get('rebuild') === '1' && typeof sqliteMemory.rebuildWikiPages === 'function') {
        sqliteMemory.rebuildWikiPages();
    }
    const wikiKey = String(url.searchParams.get('wikiKey') ?? '').trim();
    if (wikiKey) {
        const page = typeof sqliteMemory.getWikiPage === 'function' ? sqliteMemory.getWikiPage(wikiKey) : null;
        sendJson(page ? { ok: true, page } : { ok: false, error: '未找到指定 Wiki 知识页' }, page ? 200 : 404);
        return true;
    }
    const scope = String(url.searchParams.get('scope') ?? '').trim();
    const kind = String(url.searchParams.get('kind') ?? '').trim();
    const query = String(url.searchParams.get('q') ?? '').trim();
    const limit = Number(url.searchParams.get('limit') ?? 50) || 50;
    const pages = typeof sqliteMemory.listWikiPages === 'function'
        ? sqliteMemory.listWikiPages({ scope, kind, query, limit })
        : [];
    const watermarks = typeof sqliteMemory.listWatermarks === 'function' ? sqliteMemory.listWatermarks({ limit: 30 }) : [];
    sendJson({ ok: true, pages, watermarks });
    return true;
}
export async function getMemoryV2Recalls({ url, sqliteMemory, sendJson, }) {
    const scope = String(url.searchParams.get('scope') ?? '').trim();
    const limit = Number(url.searchParams.get('limit') ?? 40) || 40;
    const recalls = typeof sqliteMemory.listRecentRecalls === 'function' ? sqliteMemory.listRecentRecalls({ scope, limit }) : [];
    sendJson({ ok: true, recalls });
    return true;
}
export async function getMemoryV2Preview({ url, sqliteMemory, cfg, sendJson, }) {
    const scope = String(url.searchParams.get('scope') ?? 'global').trim();
    const query = String(url.searchParams.get('query') ?? '').trim();
    const speakerId = String(url.searchParams.get('speakerId') ?? '').trim();
    const mode = String(url.searchParams.get('mode') ?? '').trim();
    const hasExplain = typeof sqliteMemory.explainRecall === 'function';
    if (mode === 'both' || mode === 'group' || mode === 'dm') {
        const privM = /^(?:(?:qq|wechat):)?private:(\d+)$/i.exec(scope);
        const grpM = /^((?:qq|wechat):)?group:(\d+)$/i.exec(scope);
        const uid = speakerId || (privM ? privM[1] : '');
        const groupScope = grpM ? scope : 'global';
        const dmScope = uid ? (privM ? scope : `private:${uid}`) : scope;
        const lgCfg = cfg.socialV2?.memoryV2?.linkedGroups || [];
        const groupPrompt = sqliteMemory.buildPromptInjection({
            scope: groupScope,
            query,
            speakerId: uid,
            linkedGroups: lgCfg,
        });
        const dmPrompt = sqliteMemory.buildPromptInjection({
            scope: dmScope,
            query,
            speakerId: uid,
            linkedGroups: lgCfg,
        });
        const groupExplain = hasExplain
            ? sqliteMemory.explainRecall({
                scope: groupScope,
                query,
                speakerId: uid,
                limit: 4,
                includeDm: false,
            })
            : null;
        const dmExplain = hasExplain && uid
            ? sqliteMemory.explainRecall({
                scope: dmScope,
                query,
                speakerId: uid,
                limit: 4,
                includeDm: true,
            })
            : null;
        sendJson({
            ok: true,
            groupPrompt,
            dmPrompt,
            prompt: mode === 'dm' ? dmPrompt : groupPrompt,
            groupExplain,
            dmExplain,
            explain: mode === 'dm' ? dmExplain : groupExplain,
        });
    }
    else {
        const prompt = sqliteMemory.buildPromptInjection({
            scope,
            query,
            speakerId,
            linkedGroups: cfg.socialV2?.memoryV2?.linkedGroups || [],
        });
        const explain = hasExplain ? sqliteMemory.explainRecall({ scope, query, speakerId, limit: 4 }) : null;
        sendJson({ ok: true, prompt, explain });
    }
    return true;
}
export async function getMemoryV2V20Hub({ url, sqliteMemory, sendJson, summarizeWordGraph, }) {
    const now = Date.now();
    const scope = String(url.searchParams.get('scope') ?? '').trim();
    const wgScope = String(url.searchParams.get('wgScope') ?? scope).trim();
    const wgQuery = String(url.searchParams.get('wgQuery') ?? '').trim();
    const promiseStatus = String(url.searchParams.get('promiseStatus') ?? 'all').trim();
    const bj = toBeijingYmd(now);
    const lunarNow = solarToLunar(bj.year, bj.month, bj.day);
    const todayLunarText = lunarNow
        ? `农历${lunarNow.year}年${formatLunarMonthDay(lunarNow.month, lunarNow.day, lunarNow.isLeap)}`
        : '';
    const fest = getUpcomingMajorFestival(now, 7);
    const selfFacts = typeof sqliteMemory.listSelfFacts === 'function'
        ? sqliteMemory.listSelfFacts({ scope: scope || 'global', limit: 40 })
        : [];
    const promises = typeof sqliteMemory.listPromises === 'function'
        ? sqliteMemory.listPromises({ scope, status: promiseStatus || 'all', limit: 40 })
        : [];
    const rawDays = typeof sqliteMemory.listSpecialDays === 'function' ? sqliteMemory.listSpecialDays({ scope, limit: 50 }) : [];
    const specialDays = rawDays
        .map((row) => {
        const entry = {
            id: row.id,
            scope: row.scope,
            ownerUid: row.owner_uid || '',
            title: row.title,
            kind: row.kind,
            calendar: row.calendar,
            year: Number(row.year) || 0,
            month: Number(row.month) || 0,
            day: Number(row.day) || 0,
            isLeap: Boolean(row.is_leap),
        };
        const occ = computeNextSpecialDayOccurrence(entry, now);
        const dateLabel = entry.calendar === 'lunar'
            ? `农历${entry.year ? `${entry.year}年` : ''}${formatLunarMonthDay(entry.month, entry.day, entry.isLeap)}`
            : `公历${entry.year ? `${entry.year}-` : ''}${String(entry.month).padStart(2, '0')}-${String(entry.day).padStart(2, '0')}`;
        return {
            ...entry,
            dateLabel,
            daysUntil: occ ? occ.daysUntil : 999,
            nextSolar: occ?.solarDate || null,
            countdownText: occ ? describeSpecialDayCountdown(entry, occ) : dateLabel,
        };
    })
        .sort((a, b) => a.daysUntil - b.daysUntil || a.id - b.id);
    sendJson({
        ok: true,
        todaySolar: `${bj.year}-${String(bj.month).padStart(2, '0')}-${String(bj.day).padStart(2, '0')}`,
        todayLunar: todayLunarText,
        upcomingFestival: fest || null,
        selfFacts,
        promises,
        specialDays,
        wordGraph: summarizeWordGraph(wgScope, wgQuery),
    });
    return true;
}
export async function postMemoryV2Promise({ readBody, sqliteMemory, sendJson, }) {
    const body = await readBody();
    const action = String(body?.action || 'add')
        .trim()
        .toLowerCase();
    if (action === 'complete') {
        const ok = sqliteMemory.completePromise?.(body?.id ?? '') || false;
        sendJson({ ok }, ok ? 200 : 400);
        return true;
    }
    if (action === 'cancel') {
        const ok = sqliteMemory.cancelPromise?.(body?.id ?? '') || false;
        sendJson({ ok }, ok ? 200 : 400);
        return true;
    }
    const now = Date.now();
    const content = String(body?.content || '').trim();
    let dueAt = Number(body?.dueAt) || 0;
    const dueMin = Number(body?.dueMin) || 0;
    if (!dueAt && dueMin > 0) {
        dueAt = now + Math.round(dueMin * 60_000);
    }
    else if (!dueAt && content) {
        const parsed = extractPromisesFromText(content, { isSelf: body?.actor === 'bot', nowMs: now });
        if (parsed[0] && parsed[0].dueAt > 0)
            dueAt = parsed[0].dueAt;
    }
    const res = sqliteMemory.addPromise?.({
        scope: String(body?.scope || 'global').trim() || 'global',
        ownerUid: String(body?.ownerUid || '').trim(),
        actor: body?.actor === 'bot' ? 'bot' : 'owner',
        content,
        dueAt,
        nowMs: now,
    }) || { ok: false, reason: 'not_supported' };
    sendJson(res, res.ok ? 200 : 400);
    return true;
}
export async function postMemoryV2SpecialDay({ readBody, sqliteMemory, sendJson, }) {
    const body = await readBody();
    const action = String(body?.action || 'add')
        .trim()
        .toLowerCase();
    if (action === 'delete') {
        const ok = sqliteMemory.removeSpecialDay?.(body?.id ?? '') || false;
        sendJson({ ok }, ok ? 200 : 400);
        return true;
    }
    const added = sqliteMemory.addSpecialDay?.({
        scope: String(body?.scope || 'global').trim() || 'global',
        ownerUid: String(body?.ownerUid || '').trim(),
        title: String(body?.title || '').trim(),
        kind: String(body?.kind || '生日').trim(),
        calendar: body?.calendar === 'lunar' ? 'lunar' : 'solar',
        year: Number(body?.year) || 0,
        month: Number(body?.month) || 0,
        day: Number(body?.day) || 0,
        isLeap: Boolean(body?.isLeap),
    });
    sendJson(added ? { ok: true, item: added } : { ok: false, error: '请填写有效标题与月份(1-12)/日期(1-31)' }, added ? 200 : 400);
    return true;
}
export async function postMemoryV2WordGraphRebuild({ readBody, sendJson, sqliteMemory, summarizeWordGraph, }) {
    const body = await readBody();
    const scope = String(body?.scope || '').trim();
    if (!scope) {
        sendJson({ ok: false, error: '请先选择要构建词图的会话作用域' }, 400);
        return true;
    }
    sqliteMemory.rebuildWordGraphForScope?.(scope);
    sendJson({ ok: true, wordGraph: summarizeWordGraph(scope, String(body?.wgQuery || '')) });
    return true;
}
