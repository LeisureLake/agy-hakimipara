import { cleanShortText, normalizeQzoneUinList, isQzoneFriendAllowed, stripHtmlTagsToPlain, feedImages, parseQzoneFriendFeedsPayload, parseQzoneJsonp, } from './qzone-content.js';
function createPersonalFeedReader(services) {
    const { normalizeQzoneConfig, getConfig, resolveCredentials, callWebhookGateway, getLedgerSummary, fetchImpl, buildQzoneHeaders, invalidateCookieCache, } = services;
    async function listFeeds({ targetUin = '', count = 10 } = {}, nowMs = Date.now()) {
        const cfg = normalizeQzoneConfig(getConfig());
        if (!cfg.enabled) {
            return {
                ok: false,
                statusCode: 403,
                reason: 'disabled',
                error: '物理关闭拦截：QQ 空间功能总开关当前处于关闭状态',
            };
        }
        const creds = await resolveCredentials();
        if (!creds.ok)
            return { ok: false, statusCode: 400, reason: 'auth_unavailable', error: creds.error };
        const safeCount = Math.min(20, Math.max(1, Math.round(Number(count) || 10)));
        const hostUin = String(targetUin || creds.uin || '').replace(/\D/g, '') || creds.uin;
        if (!hostUin || !/^[1-9]\d{4,12}$/.test(hostUin)) {
            return { ok: false, statusCode: 400, reason: 'invalid_uin', error: '无效的目标 QQ 号' };
        }
        if (creds.mode === 'webhook') {
            const wh = await callWebhookGateway(creds.webhookUrl, {
                action: 'list_feeds',
                targetUin: hostUin,
                count: safeCount,
            });
            if (!wh.ok)
                return { ok: false, statusCode: 502, reason: 'webhook_failed', error: wh.error };
            return {
                ok: true,
                targetUin: hostUin,
                feeds: Array.isArray(wh.feeds) ? wh.feeds.slice(0, safeCount) : [],
                ledger: getLedgerSummary(nowMs),
            };
        }
        const qs = new URLSearchParams({
            uin: hostUin,
            ftype: '0',
            sort: '0',
            pos: '0',
            num: String(safeCount),
            replynum: '5',
            g_tk: String(creds.gtk),
            callback: '_preloadCallback',
            code_version: '1',
            format: 'json',
            need_private_comment: '1',
        });
        const url = `https://user.qzone.qq.com/proxy/domain/taotao.qq.com/cgi-bin/emotion_cgi_msglist_v6?${qs.toString()}`;
        const resp = await fetchImpl(url, {
            method: 'GET',
            headers: buildQzoneHeaders(creds),
            signal: AbortSignal.timeout(15_000),
        });
        const parsed = parseQzoneJsonp(await resp.text());
        const code = Number(parsed?.code ?? parsed?.subcode ?? 0);
        if (!resp.ok || (code !== 0 && !Array.isArray(parsed?.msglist))) {
            if (code === -3000)
                invalidateCookieCache();
            return {
                ok: false,
                statusCode: 400,
                reason: code === -3000 ? 'cookie_expired' : 'qzone_api_error',
                error: cleanShortText(parsed?.message || `读取空间动态失败 (code=${code})`, 160),
            };
        }
        const rawList = Array.isArray(parsed?.msglist) ? parsed.msglist : [];
        const feeds = rawList.slice(0, safeCount).map((item) => ({
            tid: String(item?.tid || ''),
            uin: String(item?.uin || hostUin),
            nickname: cleanShortText(item?.name || '', 40),
            content: cleanShortText(item?.content || '', 360),
            createdTime: Number(item?.created_time) || 0,
            createTimeText: cleanShortText(item?.createTime || '', 32),
            ...feedImages(item || {}),
            commentCount: Math.max(0, Number(item?.cmtnum) || 0),
            comments: (Array.isArray(item?.commentlist) ? item.commentlist : []).slice(0, 5).map((c) => ({
                uin: String(c?.uin || ''),
                nickname: cleanShortText(c?.name || '', 32),
                content: cleanShortText(c?.content || '', 160),
            })),
        }));
        return { ok: true, targetUin: hostUin, count: feeds.length, feeds, ledger: getLedgerSummary(nowMs) };
    }
    return listFeeds;
}
async function mergeFallbackFeeds(listFeeds, fallbackTargets, selfUin, safeCount, nowMs) {
    const merged = [];
    for (const u of fallbackTargets) {
        const sub = await listFeeds({ targetUin: u, count: Math.min(5, safeCount) }, nowMs);
        if (sub?.ok && Array.isArray(sub.feeds)) {
            for (const f of sub.feeds) {
                if (f?.tid && String(f.uin || u) !== selfUin)
                    merged.push({ ...f, uin: String(f.uin || u) });
            }
        }
    }
    merged.sort((a, b) => (Number(b.createdTime) || 0) - (Number(a.createdTime) || 0));
    return merged;
}
function presentFriendFeeds(services, feeds, source, cfg, selfUin, safeCount, applyFilter, nowMs) {
    const { hasSeenFeed, getLedgerSummary } = services;
    if (applyFilter) {
        feeds = feeds.filter((f) => isQzoneFriendAllowed(f.uin, cfg, selfUin));
    }
    const sliced = feeds.slice(0, safeCount).map((f) => ({
        ...f,
        seen: hasSeenFeed(f.tid, f.uin, nowMs),
    }));
    return {
        ok: true,
        selfUin,
        source,
        count: sliced.length,
        feeds: sliced,
        ledger: getLedgerSummary(nowMs),
    };
}
async function readFriendStream(services, listFeeds, { count = 10, targetUins = [], applyFilter = false } = {}, nowMs = Date.now()) {
    const { normalizeQzoneConfig, getConfig, ensureLedgerToday, resolveCredentials, callWebhookGateway, fetchImpl, buildQzoneHeaders, invalidateCookieCache, saveState, getLedgerSummary, log, } = services;
    const cfg = normalizeQzoneConfig(getConfig());
    const ledger = ensureLedgerToday(nowMs);
    if (!cfg.enabled) {
        return {
            ok: false,
            statusCode: 403,
            reason: 'disabled',
            error: '物理关闭拦截：QQ 空间功能总开关当前处于关闭状态',
        };
    }
    const creds = await resolveCredentials();
    if (!creds.ok)
        return { ok: false, statusCode: 400, reason: 'auth_unavailable', error: creds.error };
    const safeCount = Math.min(20, Math.max(1, Math.round(Number(count) || 10)));
    const explicitUins = normalizeQzoneUinList(targetUins);
    let feeds = [];
    let source = 'feeds3_html_more';
    if (creds.mode === 'webhook') {
        const wh = await callWebhookGateway(creds.webhookUrl, {
            action: 'list_friend_feeds',
            count: safeCount,
            targetUins: explicitUins,
        });
        if (!wh.ok)
            return { ok: false, statusCode: 502, reason: 'webhook_failed', error: wh.error };
        feeds = parseQzoneFriendFeedsPayload({ feeds: Array.isArray(wh.feeds) ? wh.feeds : [] }, creds.uin);
        source = 'webhook';
    }
    else {
        const qs = new URLSearchParams({
            uin: creds.uin,
            scope: '0',
            view: '1',
            daylist: '',
            uinlist: '',
            gid: '',
            flag: '1',
            filter: 'all',
            applist: 'all',
            refresh: '0',
            aisortEndTime: '0',
            aisortOffset: '0',
            getAisort: '0',
            aisortBeginTime: '0',
            pagenum: '1',
            externparam: '',
            firstGetGroup: '0',
            icServerTime: '0',
            mixnocache: '0',
            scene: '0',
            begintime: '0',
            count: String(safeCount),
            dayspac: '0',
            sidomain: 'qzonestyle.gtimg.cn',
            useutf8: '1',
            outputhtmlfeed: '1',
            rd: String(Math.random()),
            g_tk: String(creds.gtk),
            format: 'json',
        });
        const plazaUrl = `https://user.qzone.qq.com/proxy/domain/ic2.qzone.qq.com/cgi-bin/feeds/feeds3_html_more?${qs.toString()}`;
        try {
            const resp = await fetchImpl(plazaUrl, {
                method: 'GET',
                headers: buildQzoneHeaders(creds),
                signal: AbortSignal.timeout(15_000),
            });
            const rawText = await resp.text();
            const parsed = parseQzoneJsonp(rawText);
            const fallbackCodeMatch = !parsed ? /["']?(?:code|subcode)["']?\s*:\s*(-?\d+)/.exec(rawText) : null;
            const code = Number(parsed?.code ?? parsed?.subcode ?? (fallbackCodeMatch ? fallbackCodeMatch[1] : 0));
            const rawMsg = String(parsed?.message ??
                (/["']?message["']?\s*:\s*["']([^"'\\]*(?:\\.[^"'\\]*)*)["']/.exec(rawText)?.[1] || ''));
            if (code === -3000)
                invalidateCookieCache();
            if (code === -10001 || /验证|频繁|安全/.test(rawMsg)) {
                ledger.pausedReason = cleanShortText(rawMsg || '读取好友动态触发风控或验证码，已自动熔断暂停', 200);
                saveState();
                return {
                    ok: false,
                    statusCode: 409,
                    paused: true,
                    reason: 'circuit_breaker',
                    error: `QQ 空间已熔断暂停：${ledger.pausedReason}`,
                    ledger: getLedgerSummary(nowMs),
                };
            }
            if (resp.ok && code === 0) {
                feeds = parseQzoneFriendFeedsPayload(parsed || rawText, creds.uin);
                if (feeds.length === 0 && rawText.length > 2000) {
                    log(`[qzone] feeds3_html_more 返回 ${rawText.length}B 但解析出 0 条动态，请检查接口结构变化`);
                }
            }
            else if (!explicitUins.length && !cfg.friendWhitelist.length) {
                return {
                    ok: false,
                    statusCode: 400,
                    reason: code === -3000 ? 'cookie_expired' : 'qzone_api_error',
                    error: cleanShortText(rawMsg || `读取好友动态流失败 (HTTP ${resp.status}, code=${code})`, 160),
                };
            }
        }
        catch (err) {
            if (!explicitUins.length && !cfg.friendWhitelist.length) {
                return {
                    ok: false,
                    statusCode: 502,
                    reason: 'network_error',
                    error: cleanShortText(err instanceof Error ? err.message : String(err), 160),
                };
            }
        }
        if (feeds.length === 0) {
            const fallbackTargets = (explicitUins.length > 0 ? explicitUins : cfg.friendWhitelist)
                .filter((u) => u !== creds.uin)
                .slice(0, 4);
            if (fallbackTargets.length > 0) {
                source = 'msglist_fallback';
                feeds = await mergeFallbackFeeds(listFeeds, fallbackTargets, creds.uin, safeCount, nowMs);
            }
        }
    }
    return presentFriendFeeds(services, feeds, source, cfg, creds.uin, safeCount, applyFilter, nowMs);
}
function classifyCommentApiFailure(code, rawMessage, responseOk, httpStatus) {
    const apiMessage = String(rawMessage ?? '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 60);
    if (code === -3000) {
        return { statusCode: 401, reason: 'cookie_expired', permanent: false, error: '空间登录态已过期，请重新登录', code, apiMessage };
    }
    if (code === -10031 || /(?:保密|没有权限|无权查看|仅自己可见|权限不足)/u.test(apiMessage)) {
        return { statusCode: 403, reason: 'permission_denied', permanent: true, error: apiMessage || '动态已设为私密或无权查看', code, apiMessage };
    }
    if ([-10030, -10002, -10008, -4009].includes(code) || /(?:不存在|已删除|找不到该说说)/u.test(apiMessage)) {
        return { statusCode: 404, reason: 'feed_not_found', permanent: true, error: apiMessage || '动态不存在或已删除', code, apiMessage };
    }
    const statusCode = responseOk === false ? httpStatus || 502 : Number.isFinite(code) ? 400 : 502;
    return { statusCode, reason: 'qzone_api_error', permanent: false, error: apiMessage || '空间评论接口返回异常，请检查登录状态后重试', code, apiMessage };
}
function parseCommentResponse(text, response, invalidate) {
    const parsed = parseQzoneJsonp(text);
    const primary = Number(parsed?.code ?? 0);
    const code = primary === 0 ? Number(parsed?.subcode ?? 0) : primary;
    if (code === -3000)
        invalidate();
    if (!parsed || response.ok === false || code !== 0) {
        const fail = classifyCommentApiFailure(parsed ? code : NaN, parsed?.message, response.ok, response.status);
        return { ok: false, ...fail, comments: [] };
    }
    return { ok: true, comments: Array.isArray(parsed.commentlist) ? parsed.commentlist : [] };
}
function createFeedComments({ invalidateCookieCache, getConfig, fetchImpl, resolveCredentials, buildQzoneHeaders, callWebhookGateway, QZONE_PROXY_BASE, normalizeQzoneConfig, }) {
    async function listFeedComments({ tid = '', targetUin = '' } = {}, nowMs = Date.now()) {
        const cfg = normalizeQzoneConfig(getConfig());
        if (!cfg.enabled)
            return {
                ok: false,
                statusCode: 403,
                reason: 'disabled',
                error: '物理关闭拦截：QQ 空间总开关已关闭',
                comments: [],
            };
        const cleanTid = String(tid || '').trim();
        if (!/^[A-Za-z0-9_-]{4,80}$/.test(cleanTid))
            return {
                ok: false,
                statusCode: 400,
                reason: 'invalid_tid',
                error: '请提供合法的说说 tid',
                comments: [],
            };
        const creds = await resolveCredentials();
        if (!creds.ok)
            return { ok: false, statusCode: 400, reason: 'auth_unavailable', error: creds.error, comments: [] };
        const hostUin = String(targetUin || creds.uin || '').replace(/\D/g, '') || creds.uin;
        if (creds.mode === 'webhook') {
            const wh = await callWebhookGateway(creds.webhookUrl, {
                action: 'list_comments',
                tid: cleanTid,
                targetUin: hostUin,
            });
            if (!wh.ok)
                return { ok: false, statusCode: 502, reason: 'webhook_failed', error: wh.error, comments: [] };
            const rawList = Array.isArray(wh.data?.comments) ? wh.data.comments : [];
            return { ok: true, tid: cleanTid, targetUin: hostUin, comments: rawList };
        }
        const qs = new URLSearchParams({
            uin: hostUin,
            tid: cleanTid,
            t1_source: '1',
            ftype: '0',
            sort: '0',
            pos: '0',
            num: '20',
            code_version: '1',
            format: 'json',
            g_tk: String(creds.gtk),
        });
        const url = `${QZONE_PROXY_BASE}/taotao.qq.com/cgi-bin/emotion_cgi_msgdetail_v6?${qs.toString()}`;
        try {
            const resp = await fetchImpl(url, {
                method: 'GET',
                headers: buildQzoneHeaders(creds),
                signal: AbortSignal.timeout(12_000),
            });
            const result = parseCommentResponse(await resp.text(), resp, invalidateCookieCache);
            if (!result.ok)
                return result;
            const rawComments = result.comments;
            const comments = [];
            for (const c of rawComments) {
                if (!c || typeof c !== 'object')
                    continue;
                const cid = String(c.tid ?? c.commentid ?? c.id ?? '').trim();
                const uin = String(c.uin ?? '').replace(/\D/g, '');
                if (!cid || !uin)
                    continue;
                const content = cleanShortText(stripHtmlTagsToPlain(c.content || ''), 240);
                comments.push({
                    commentId: cid,
                    uin,
                    nickname: cleanShortText(c.name || c.nickname || uin, 40),
                    content,
                    replyToUin: '',
                    createdAt: Number(c.create_time || c.createTime || 0) * 1000 || nowMs,
                });
                const subs = Array.isArray(c.list_3) ? c.list_3 : [];
                for (let si = 0; si < subs.length; si += 1) {
                    const sub = subs[si];
                    if (!sub || typeof sub !== 'object')
                        continue;
                    const subUin = String(sub.uin ?? '').replace(/\D/g, '');
                    const subCid = String(sub.tid ?? sub.id ?? `${cid}_sub_${si}_${subUin}`).trim();
                    const rawReply = sub.content || '';
                    const subContent = cleanShortText(stripHtmlTagsToPlain(rawReply), 240);
                    const replyMatch = /@\{uin:(\d+)/.exec(String(rawReply));
                    comments.push({
                        commentId: subCid,
                        parentCommentId: cid,
                        uin: subUin,
                        nickname: cleanShortText(sub.name || sub.nickname || subUin, 40),
                        content: subContent,
                        replyToUin: replyMatch ? replyMatch[1] : uin,
                        createdAt: Number(sub.create_time || sub.createTime || 0) * 1000 || nowMs,
                    });
                }
            }
            return { ok: true, tid: cleanTid, targetUin: hostUin, comments };
        }
        catch (err) {
            return {
                ok: false,
                statusCode: 502,
                reason: 'fetch_comments_failed',
                error: String(err instanceof Error ? err.message : String(err)).slice(0, 140),
                comments: [],
            };
        }
    }
    return { listFeedComments };
}
export function createFeedReader(services) {
    const { listFeedComments } = createFeedComments(services);
    const listFeeds = createPersonalFeedReader(services);
    function listFriendFeeds(options = {}, nowMs = Date.now()) {
        return readFriendStream(services, listFeeds, options, nowMs);
    }
    return { listFeeds, listFriendFeeds, listFeedComments };
}
