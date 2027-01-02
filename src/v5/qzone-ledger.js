import { fallbackChannel } from '../runtime-error-telemetry.js';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { getBeijingDateParts } from '../douyin-watch.js';
import { cleanShortText } from './qzone-content.js';
const pendingLimit = 400;
function createEmptyLedger(dateStr = getBeijingDateParts(Date.now()).dateStr) {
    return {
        dateStr,
        posts: 0,
        lastPostAt: 0,
        interactions: 0,
        browsedCount: 0,
        lastBrowseAt: 0,
        seenTids: [],
        pendingBrowse: [],
        browseComments: [],
        selfPublishedTids: [],
        trackedFeeds: [],
        repliedCommentIds: [],
        autoPostedDates: [],
        pausedReason: '',
        records: [],
    };
}
function normalizeTrackedFeeds(rawList) {
    if (!Array.isArray(rawList))
        return [];
    const out = [];
    const seen = new Set();
    for (const item of rawList) {
        if (!item || typeof item !== 'object')
            continue;
        const tid = String(item.tid || '').trim();
        const hostUin = String(item.hostUin || '').replace(/\D/g, '');
        if (!tid || !hostUin)
            continue;
        const key = `${hostUin}:${tid}`;
        if (seen.has(key))
            continue;
        seen.add(key);
        out.push({
            tid,
            hostUin,
            contentPreview: cleanShortText(item.contentPreview || '', 120),
            myComment: cleanShortText(item.myComment || '', 120),
            isSelfFeed: Boolean(item.isSelfFeed),
            replyCount: Math.max(0, Math.round(Number(item.replyCount) || 0)),
            trackedAt: Math.max(0, Number(item.trackedAt) || Date.now()),
        });
    }
    return out.slice(-15);
}
function normalizeBrowseKeys(keys) {
    if (!Array.isArray(keys))
        return [];
    return [...new Set(keys.filter((k) => typeof k === 'string' && k.length > 0 && k.length <= 160))].slice(-pendingLimit);
}
function normalizeLedger(raw) {
    const def = createEmptyLedger();
    if (!raw || typeof raw !== 'object')
        return def;
    return {
        dateStr: String(raw.dateStr || def.dateStr),
        posts: Math.max(0, Math.round(Number(raw.posts) || 0)),
        lastPostAt: Math.max(0, Number(raw.lastPostAt) || 0),
        interactions: Math.max(0, Math.round(Number(raw.interactions) || 0)),
        browsedCount: Math.max(0, Math.round(Number(raw.browsedCount) || 0)),
        lastBrowseAt: Math.max(0, Number(raw.lastBrowseAt) || 0),
        seenTids: Array.isArray(raw.seenTids)
            ? raw.seenTids
                .map((x) => String(x || '').trim())
                .filter(Boolean)
                .slice(-400)
            : [],
        pendingBrowse: normalizeBrowseKeys(raw.pendingBrowse),
        browseComments: normalizeBrowseKeys(raw.browseComments),
        selfPublishedTids: Array.isArray(raw.selfPublishedTids)
            ? raw.selfPublishedTids
                .map((x) => String(x || '').trim())
                .filter(Boolean)
                .slice(-200)
            : [],
        trackedFeeds: normalizeTrackedFeeds(raw.trackedFeeds),
        repliedCommentIds: Array.isArray(raw.repliedCommentIds)
            ? [...new Set(raw.repliedCommentIds.map((x) => String(x || '').trim()).filter(Boolean))].slice(-300)
            : [],
        autoPostedDates: Array.isArray(raw.autoPostedDates)
            ? raw.autoPostedDates
                .map((x) => String(x || '').trim())
                .filter(Boolean)
                .slice(-30)
            : [],
        pausedReason: cleanShortText(raw.pausedReason, 200),
        records: Array.isArray(raw.records) ? raw.records.slice(0, 50) : [],
    };
}
export function createQzoneLedger({ storePath, atomicWriteJson, getSelfUserId, log, }) {
    let state = { ledger: createEmptyLedger() };
    function loadState() {
        try {
            if (fs.existsSync(storePath)) {
                const parsed = JSON.parse(fs.readFileSync(storePath, 'utf8'));
                if (parsed && typeof parsed === 'object') {
                    state = { ledger: normalizeLedger(parsed.ledger ?? parsed) };
                }
            }
        }
        catch (cause) {
            fallbackChannel.publish('qzone-client:lookup:loadState.parse', cause);
        }
    }
    function saveState() {
        try {
            fs.mkdirSync(path.dirname(storePath), { recursive: true });
            if (typeof atomicWriteJson === 'function') {
                if (atomicWriteJson(storePath, state, { allowInPlace: false }) === false)
                    return false;
            }
            else {
                const tmp = `${storePath}.${process.pid}.tmp`;
                fs.writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
                fs.renameSync(tmp, storePath);
            }
            return true;
        }
        catch {
            return false;
        }
    }
    loadState();
    // A preview cannot advance the ledger or save a rollover. A new Beijing day
    // resets only the daily count; the minimum interval still spans midnight.
    function peekPostWindow(nowMs = Date.now()) {
        const { dateStr } = getBeijingDateParts(nowMs);
        const ledger = state.ledger;
        return {
            posts: ledger.dateStr === dateStr ? ledger.posts : 0,
            lastPostAt: ledger.lastPostAt,
            pausedReason: ledger.pausedReason,
            autoPostedToday: ledger.autoPostedDates.includes(dateStr),
        };
    }
    function ensureLedgerToday(nowMs = Date.now()) {
        const { dateStr } = getBeijingDateParts(nowMs);
        if (!state.ledger || typeof state.ledger !== 'object') {
            state.ledger = createEmptyLedger(dateStr);
        }
        if (state.ledger.dateStr !== dateStr) {
            state.ledger = {
                ...createEmptyLedger(dateStr),
                lastPostAt: state.ledger.lastPostAt || 0,
                lastBrowseAt: state.ledger.lastBrowseAt || 0,
                seenTids: Array.isArray(state.ledger.seenTids) ? state.ledger.seenTids.slice(-400) : [],
                pendingBrowse: state.ledger.pendingBrowse,
                browseComments: state.ledger.browseComments,
                selfPublishedTids: Array.isArray(state.ledger.selfPublishedTids)
                    ? state.ledger.selfPublishedTids.slice(-200)
                    : [],
                trackedFeeds: normalizeTrackedFeeds(state.ledger.trackedFeeds),
                repliedCommentIds: Array.isArray(state.ledger.repliedCommentIds)
                    ? state.ledger.repliedCommentIds.slice(-300)
                    : [],
                autoPostedDates: Array.isArray(state.ledger.autoPostedDates)
                    ? state.ledger.autoPostedDates.slice(-30)
                    : [],
                pausedReason: cleanShortText(state.ledger.pausedReason, 200),
                records: Array.isArray(state.ledger.records) ? state.ledger.records.slice(0, 50) : [],
            };
            saveState();
        }
        return state.ledger;
    }
    const { pushLedgerRecord, hasSeenFeed, markFeedSeen, trackFeedForReplies, getTrackedFeeds, untrackFeed, hasFeedInteraction, browseKey, hasBrowseReply, hasUnconfirmedBrowse, } = createPostLedger({ ensureLedgerToday, saveState, getSelfUserId });
    // 仅自主巡检需要写前保护。若上游已接收但回包或本地进程中断，
    // 保留待确认标记，不能把「结果未知」当作「发送失败」再次自动提交。
    const { guardBrowseSend, hasRepliedComment, markCommentReplied, getLedgerSummary, clearLedgerPause } = createBrowsePolicy({ log, pendingLimit, saveState, ensureLedgerToday, browseKey });
    return {
        ensureLedgerToday,
        saveState,
        peekPostWindow,
        getLedgerSummary,
        hasSeenFeed,
        trackFeedForReplies,
        pushLedgerRecord,
        markCommentReplied,
        clearLedgerPause,
        hasFeedInteraction,
        hasUnconfirmedBrowse,
        hasBrowseReply,
        markFeedSeen,
        getTrackedFeeds,
        untrackFeed,
        hasRepliedComment,
        guardBrowseSend,
    };
}
function createPostLedger({ ensureLedgerToday, saveState, getSelfUserId, }) {
    function pushLedgerRecord(entry, nowMs = Date.now()) {
        const ledger = ensureLedgerToday(nowMs);
        ledger.records.unshift({ ts: nowMs, ...entry });
        if (ledger.records.length > 50)
            ledger.records = ledger.records.slice(0, 50);
    }
    function makeSeenFeedKey(tid, uin = '') {
        const cleanTid = String(tid ?? '').trim();
        const cleanUin = String(uin ?? '').replace(/\D/g, '');
        if (!cleanTid)
            return '';
        return cleanUin ? `${cleanUin}:${cleanTid}` : cleanTid;
    }
    function hasSeenFeed(tid, uin = '', nowMs = Date.now()) {
        const l = ensureLedgerToday(nowMs);
        const key = makeSeenFeedKey(tid, uin);
        const bare = String(tid ?? '').trim();
        if (!bare)
            return true;
        return l.seenTids.includes(key) || l.seenTids.includes(bare);
    }
    function markFeedSeen(tid, uin = '', nowMs = Date.now()) {
        const l = ensureLedgerToday(nowMs);
        const key = makeSeenFeedKey(tid, uin);
        if (!key)
            return;
        if (!l.seenTids.includes(key)) {
            l.seenTids.push(key);
            if (l.seenTids.length > 400)
                l.seenTids = l.seenTids.slice(-400);
        }
        l.browsedCount += 1;
        l.lastBrowseAt = nowMs;
        saveState();
    }
    function trackFeedForReplies({ tid = '', hostUin = '', contentPreview = '', myComment = '', isSelfFeed = false } = {}, nowMs = Date.now()) {
        const l = ensureLedgerToday(nowMs);
        const cleanTid = String(tid || '').trim();
        const cleanHost = String(hostUin || '').replace(/\D/g, '');
        if (!cleanTid || !cleanHost)
            return;
        if (!Array.isArray(l.trackedFeeds))
            l.trackedFeeds = [];
        const cutoff = nowMs - 48 * 3600_000;
        l.trackedFeeds = l.trackedFeeds.filter((x) => x && (Number(x.trackedAt) || 0) >= cutoff);
        const idx = l.trackedFeeds.findIndex((x) => x.tid === cleanTid && x.hostUin === cleanHost);
        if (idx >= 0) {
            if (contentPreview)
                l.trackedFeeds[idx].contentPreview = cleanShortText(contentPreview, 120);
            if (myComment)
                l.trackedFeeds[idx].myComment = cleanShortText(myComment, 120);
            if (isSelfFeed)
                l.trackedFeeds[idx].isSelfFeed = true;
            l.trackedFeeds[idx].trackedAt = nowMs;
        }
        else {
            l.trackedFeeds.push({
                tid: cleanTid,
                hostUin: cleanHost,
                contentPreview: cleanShortText(contentPreview, 120),
                myComment: cleanShortText(myComment, 120),
                isSelfFeed: Boolean(isSelfFeed),
                replyCount: 0,
                trackedAt: nowMs,
            });
            if (l.trackedFeeds.length > 15)
                l.trackedFeeds = l.trackedFeeds.slice(-15);
        }
        saveState();
    }
    function getTrackedFeeds(nowMs = Date.now()) {
        const l = ensureLedgerToday(nowMs);
        const cutoff = nowMs - 48 * 3600_000;
        return (Array.isArray(l.trackedFeeds) ? l.trackedFeeds : []).filter((x) => x && (Number(x.trackedAt) || 0) >= cutoff);
    }
    function untrackFeed(tid, hostUin, nowMs = Date.now()) {
        const cleanTid = String(tid || '').trim();
        const cleanHost = String(hostUin || '').replace(/\D/g, '');
        if (!cleanTid || !cleanHost)
            return false;
        const l = ensureLedgerToday(nowMs);
        if (!Array.isArray(l.trackedFeeds) || !l.trackedFeeds.length)
            return false;
        const before = l.trackedFeeds.length;
        l.trackedFeeds = l.trackedFeeds.filter((x) => !(x && x.tid === cleanTid && x.hostUin === cleanHost));
        if (l.trackedFeeds.length === before)
            return false;
        saveState();
        return true;
    }
    function hasFeedInteraction(type, tid, uin, nowMs = Date.now(), self = getSelfUserId()) {
        const ledger = ensureLedgerToday(nowMs);
        if (type === 'comment' && ledger.browseComments.includes(browseKey(type, tid, uin, self)))
            return true;
        if (ledger.records.some((r) => r?.type === type && r.tid === tid && r.targetUin === uin))
            return true;
        // 发送一级评论后先保存跟踪记录，再写互动流水。即使中途重启也不能再次评论。
        return (type === 'comment' &&
            getTrackedFeeds(nowMs).some((r) => !r.isSelfFeed && r.tid === tid && r.hostUin === uin && !!r.myComment));
    }
    function browseKey(type, tid, uin, self, replyId = '') {
        const key = `${String(self).replace(/\D/g, '') || '-'}:${type}:${makeSeenFeedKey(tid, uin)}`;
        // 楼中楼可能共用父评论 ID。使用触发回复的那条评论做区分，不落盘评论原文。
        return replyId
            ? createHash('sha256')
                .update(JSON.stringify([key, replyId]))
                .digest('hex')
            : key;
    }
    function hasBrowseReply(tid, uin, replyId, self, nowMs) {
        const key = browseKey('comment', tid, uin, self, replyId);
        const ledger = ensureLedgerToday(nowMs);
        return ledger.pendingBrowse.includes(key) || ledger.browseComments.includes(key);
    }
    function hasUnconfirmedBrowse(feed, self, nowMs) {
        const ledger = ensureLedgerToday(nowMs);
        for (const type of ['like', 'comment']) {
            const key = browseKey(type, feed.tid, feed.uin, self);
            const index = ledger.pendingBrowse.indexOf(key);
            if (index < 0)
                continue;
            if (!(type === 'like' && feed.alreadyLiked) &&
                !hasFeedInteraction(type, feed.tid, feed.uin, nowMs, self))
                return true;
            ledger.pendingBrowse.splice(index, 1);
            saveState();
        }
        return false;
    }
    return {
        pushLedgerRecord,
        hasSeenFeed,
        markFeedSeen,
        trackFeedForReplies,
        getTrackedFeeds,
        untrackFeed,
        hasFeedInteraction,
        browseKey,
        hasBrowseReply,
        hasUnconfirmedBrowse,
    };
}
function createBrowsePolicy({ log, pendingLimit, saveState, ensureLedgerToday, browseKey, }) {
    function guardBrowseSend(type, send) {
        return async (args = {}, nowMs = Date.now(), { browseAs, replyId } = {}) => {
            if (!browseAs)
                return send(args, nowMs);
            const { pendingBrowse: pending, browseComments } = ensureLedgerToday(nowMs);
            const key = browseKey(type, args.tid, args.targetUin, browseAs, replyId);
            if (type === 'comment' && browseComments.includes(key))
                return { ok: false, reason: 'already_commented' };
            const blocked = { ok: false, uncertain: true, reason: 'unconfirmed_browse' };
            if (pending.includes(key))
                return blocked;
            if (key.length > 160 || pending.length >= pendingLimit) {
                log('[qzone-browse] 无法记录待确认互动，已停止本次发送');
                return blocked;
            }
            pending.push(key);
            if (!saveState()) {
                pending.pop();
                log('[qzone-browse] 互动账本写入失败，已停止本次发送');
                return blocked;
            }
            let result;
            try {
                result = await send(args, nowMs, true);
            }
            catch {
                log(`[qzone-browse] ${type} 结果未确认，暂停对此动态的自动重发`);
                return blocked;
            }
            // 成功的流水已保存，或上游明确拒绝。中途崩溃时可由流水核销标记。
            // 点赞可能多轮被拒，保留独立评论回执，避免普通流水和短期跟踪过期后重复评论。
            if (result.ok && type === 'comment') {
                browseComments.push(key);
                if (browseComments.length > pendingLimit)
                    browseComments.shift();
            }
            const index = pending.indexOf(key);
            if (index >= 0)
                pending.splice(index, 1);
            saveState();
            return result;
        };
    }
    function hasRepliedComment(commentId, nowMs = Date.now()) {
        const cleanCid = String(commentId || '').trim();
        if (!cleanCid)
            return true;
        const l = ensureLedgerToday(nowMs);
        return Array.isArray(l.repliedCommentIds) && l.repliedCommentIds.includes(cleanCid);
    }
    function markCommentReplied(commentId, tid = '', hostUin = '', incrementFeedCount = false, nowMs = Date.now()) {
        const cleanCid = String(commentId || '').trim();
        const l = ensureLedgerToday(nowMs);
        if (!Array.isArray(l.repliedCommentIds))
            l.repliedCommentIds = [];
        if (cleanCid && !l.repliedCommentIds.includes(cleanCid)) {
            l.repliedCommentIds.push(cleanCid);
            if (l.repliedCommentIds.length > 300)
                l.repliedCommentIds = l.repliedCommentIds.slice(-300);
        }
        if (incrementFeedCount && tid && hostUin && Array.isArray(l.trackedFeeds)) {
            const hit = l.trackedFeeds.find((x) => x.tid === String(tid).trim() && x.hostUin === String(hostUin).replace(/\D/g, ''));
            if (hit)
                hit.replyCount = (Number(hit.replyCount) || 0) + 1;
        }
        saveState();
    }
    function getLedgerSummary(nowMs = Date.now()) {
        const l = ensureLedgerToday(nowMs);
        return {
            dateStr: l.dateStr,
            posts: l.posts,
            lastPostAt: l.lastPostAt,
            interactions: l.interactions,
            browsedCount: l.browsedCount,
            lastBrowseAt: l.lastBrowseAt,
            seenCount: l.seenTids.length,
            selfPublishedCount: l.selfPublishedTids.length,
            autoPostedToday: l.autoPostedDates.includes(l.dateStr),
            pausedReason: l.pausedReason,
            records: l.records.slice(0, 15),
        };
    }
    function clearLedgerPause(nowMs = Date.now()) {
        const l = ensureLedgerToday(nowMs);
        l.pausedReason = '';
        saveState();
        return { ok: true, ledger: getLedgerSummary(nowMs) };
    }
    return { guardBrowseSend, hasRepliedComment, markCommentReplied, getLedgerSummary, clearLedgerPause };
}
