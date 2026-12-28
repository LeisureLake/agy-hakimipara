import { fallbackChannel } from '../runtime-error-telemetry.js';
import fs from 'node:fs';
import path from 'node:path';
import { createWhaleMedia } from '../v5/whale-outbox-media.js';
import { createOutboxHttpRoutes } from '../v5/whale-outbox-http.js';
import { createOneBotTransport } from '../v5/whale-onebot.js';
// 受控回戳只允许领取一次。30 秒内未开始则撤销，已开始的动作仅保留到出站队列的 TTL 以接收迟到回执。
const CONTROLLED_PAT_TIMEOUT_MS = 30_000;
function createOutboxState({ idStore, launcher, runtimeState, getCfg = () => ({}), readWhaleConfig, getDshReady = () => false, getSocialV2State = () => null, saveSocialV2State = () => { }, whaleForwardStore = null, rememberSelfSentMessageId = null, reminderStore = null, isOnline, verifyAuth, recordConversationHistory, log = () => { }, }) {
    const stickerGeneration = 1;
    const stickerJobs = new Map();
    const textOutboxQueue = new Map();
    const careOutboxQueue = new Map();
    const bridgeActionQueue = new Map();
    const sentOutboxMsgMap = new Map();
    const bridgeActionPollWaiters = new Set();
    const reminderPollWaiters = new Set();
    const waiters = createOutboxWaiters({
        getSocialV2State,
        saveSocialV2State,
        rememberSelfSentMessageId,
        sentOutboxMsgMap,
        bridgeActionQueue,
        bridgeActionPollWaiters,
        reminderPollWaiters,
    });
    const recentPatAcks = [];
    const groupMembersByGroupId = new Map(); // groupNumId -> Map<uidStr, { user_id, nickname, card, wxid }>
    function noteObservedGroupMember(groupNumId, senderNumId, senderName, cardName = '', wxid = '') {
        const gid = Number(groupNumId);
        const uidStr = String(senderNumId || '').trim();
        if (!Number.isSafeInteger(gid) || gid <= 0 || !uidStr || uidStr === 'self')
            return;
        let bucket = groupMembersByGroupId.get(gid);
        if (!bucket) {
            bucket = new Map();
            groupMembersByGroupId.set(gid, bucket);
            if (groupMembersByGroupId.size > 200) {
                const oldestGid = groupMembersByGroupId.keys().next().value;
                if (oldestGid !== undefined)
                    groupMembersByGroupId.delete(oldestGid);
            }
        }
        const prev = bucket.get(uidStr);
        const cleanNick = String(senderName || prev?.nickname || uidStr).trim() || uidStr;
        const cleanCard = String(cardName || prev?.card || cleanNick).trim() || cleanNick;
        const cleanWxid = String(wxid || prev?.wxid || '').trim();
        if (bucket.has(uidStr))
            bucket.delete(uidStr);
        bucket.set(uidStr, {
            user_id: Number(uidStr) || uidStr,
            nickname: cleanNick,
            card: cleanCard,
            wxid: cleanWxid,
        });
        if (bucket.size > 500) {
            const oldestUid = bucket.keys().next().value;
            if (oldestUid !== undefined)
                bucket.delete(oldestUid);
        }
    }
    return {
        idStore,
        runtimeState,
        launcher,
        getCfg,
        readWhaleConfig,
        getDshReady,
        getSocialV2State,
        whaleForwardStore,
        reminderStore,
        isOnline,
        verifyAuth,
        recordConversationHistory,
        log,
        stickerGeneration,
        stickerJobs,
        textOutboxQueue,
        careOutboxQueue,
        bridgeActionQueue,
        sentOutboxMsgMap,
        bridgeActionPollWaiters,
        reminderPollWaiters,
        ...waiters,
        recentPatAcks,
        groupMembersByGroupId,
        noteObservedGroupMember,
    };
}
export function createWhaleOutboxAndTransport(options) {
    const state = createOutboxState(options);
    const outbox = { ...state, ...createWhaleMedia(state) };
    const virtualOneBotTransport = createOneBotTransport(outbox);
    const handleOutboxHttpRoutes = createOutboxHttpRoutes(outbox, createWhaleFiles(outbox));
    const { idStore, stickerJobs, textOutboxQueue, careOutboxQueue, bridgeActionQueue, groupMembersByGroupId, noteObservedGroupMember, rememberSentMessageBinding, unlinkQuietly, toPublicStickerJob, enqueueStickerOrImageBuffer, enqueueAsyncTextMessage, enqueueProactiveCare, enqueuePatAction, enqueueRecallAction, enqueueShareCardAction, enqueueFileSend, closeOutboxWaiters, } = outbox;
    function findOutboxMatchedRecord(needleSet) {
        const matchIter = (iter, getFields) => {
            for (const item of iter) {
                const fields = getFields(item)
                    .map((s) => String(s || '')
                    .trim()
                    .toLowerCase())
                    .filter(Boolean);
                if (fields.some((f) => needleSet.has(f)) && item?.sessionKey) {
                    return idStore.getBySessionKey(item.sessionKey);
                }
            }
            return null;
        };
        return (matchIter(textOutboxQueue.values(), (it) => [it.wxid, it.name]) ||
            matchIter(stickerJobs.values(), (it) => [it.chatUsername, it.chat]) ||
            matchIter(careOutboxQueue.values(), (it) => [it.wxid, it.name]) ||
            matchIter(bridgeActionQueue.values(), (it) => [it.chatUsername, it.chat]));
    }
    return {
        stickerJobs,
        textOutboxQueue,
        careOutboxQueue,
        bridgeActionQueue,
        groupMembersByGroupId,
        noteObservedGroupMember,
        rememberSentMessageBinding,
        unlinkQuietly,
        toPublicStickerJob,
        enqueueStickerOrImageBuffer,
        enqueueAsyncTextMessage,
        enqueueProactiveCare,
        enqueuePatAction,
        enqueueRecallAction,
        enqueueShareCardAction,
        enqueueFileSend,
        findOutboxMatchedRecord,
        handleOutboxHttpRoutes,
        closeOutboxWaiters,
        virtualOneBotTransport,
    };
}
function inferWhaleMediaMeta(fileName = '', fallbackMime = '') {
    const ext = path.extname(String(fileName || '')).toLowerCase();
    const map = {
        '.png': ['image/png', 'image'],
        '.jpg': ['image/jpeg', 'image'],
        '.jpeg': ['image/jpeg', 'image'],
        '.gif': ['image/gif', 'image'],
        '.webp': ['image/webp', 'image'],
        '.bmp': ['image/bmp', 'image'],
        '.mp4': ['video/mp4', 'video'],
        '.mov': ['video/quicktime', 'video'],
        '.webm': ['video/webm', 'video'],
        '.mp3': ['audio/mpeg', 'audio'],
        '.wav': ['audio/wav', 'audio'],
        '.ogg': ['audio/ogg', 'audio'],
        '.pdf': ['application/pdf', 'file'],
        '.txt': ['text/plain; charset=utf-8', 'file'],
        '.json': ['application/json; charset=utf-8', 'file'],
        '.zip': ['application/zip', 'file'],
    };
    if (map[ext])
        return { mime: map[ext][0], mediaKind: map[ext][1] };
    const cleanMime = String(fallbackMime || '')
        .trim()
        .toLowerCase();
    if (cleanMime.startsWith('image/'))
        return { mime: cleanMime, mediaKind: 'image' };
    if (cleanMime.startsWith('video/'))
        return { mime: cleanMime, mediaKind: 'video' };
    if (cleanMime.startsWith('audio/'))
        return { mime: cleanMime, mediaKind: 'audio' };
    return { mime: cleanMime || 'application/octet-stream', mediaKind: 'file' };
}
function createWhaleFiles({ resolveEffectiveStickerOutboxDir, resolveEffectiveFileOutboxDir, }) {
    function isWithinAllowedStagingDirs(realTargetPath) {
        if (!realTargetPath)
            return false;
        const allowedDirs = [resolveEffectiveStickerOutboxDir(), resolveEffectiveFileOutboxDir()];
        for (const dir of allowedDirs) {
            try {
                const rootReal = fs.realpathSync(dir);
                const rel = path.relative(rootReal, realTargetPath);
                if (rel && !rel.startsWith('..') && !path.isAbsolute(rel))
                    return true;
            }
            catch (cause) {
                fallbackChannel.publish('whale.outbox-and-transport:lookup:isWithinAllowedStagingDirs.realpathSync', cause);
            }
        }
        return false;
    }
    function serveSafeStagedFile(req, res, stagedPath, { maxBytes = 50 * 1024 * 1024, fileName = '', mime = '', sendJson }) {
        if (!res || typeof res.writeHead !== 'function') {
            sendJson({ ok: false, error: 'response_stream_unavailable' }, 500);
            return true;
        }
        const cleanPath = String(stagedPath || '').trim();
        if (!cleanPath) {
            sendJson({ ok: false, error: 'file_not_found' }, 404);
            return true;
        }
        let lst;
        let realTarget;
        try {
            lst = fs.lstatSync(cleanPath);
            if (!lst.isSymbolicLink() && lst.isFile()) {
                realTarget = fs.realpathSync(cleanPath);
            }
        }
        catch {
            sendJson({ ok: false, error: 'file_not_found' }, 404);
            return true;
        }
        if (lst.isSymbolicLink() || !lst.isFile() || !realTarget) {
            sendJson({ ok: false, error: 'invalid_staged_file' }, 403);
            return true;
        }
        if (!isWithinAllowedStagingDirs(realTarget)) {
            sendJson({ ok: false, error: 'outside_staging_dir' }, 403);
            return true;
        }
        if (lst.size > maxBytes) {
            sendJson({ ok: false, error: 'file_too_large' }, 413);
            return true;
        }
        const meta = inferWhaleMediaMeta(fileName || path.basename(cleanPath), mime);
        const headers = {
            'Content-Type': meta.mime,
            'Content-Length': String(lst.size),
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
        };
        if (String(req?.method || 'GET').toUpperCase() === 'HEAD') {
            res.writeHead(200, headers);
            res.end();
            return true;
        }
        return new Promise((resolve) => {
            const stream = fs.createReadStream(realTarget);
            const canPipe = typeof res.on === 'function' && typeof res.write === 'function';
            const chunks = [];
            let settled = false;
            const done = () => {
                if (!settled) {
                    settled = true;
                    resolve(true);
                }
            };
            stream.on('error', () => {
                if (!res.headersSent)
                    sendJson({ ok: false, error: 'file_read_failed' }, 500);
                else
                    try {
                        res.destroy?.();
                    }
                    catch (cause) {
                        fallbackChannel.publish('whale.outbox-and-transport:cleanup:serveSafeStagedFile.destroy', cause);
                    }
                done();
            });
            if (canPipe) {
                res.on('close', () => {
                    stream.destroy();
                    done();
                });
                res.on('finish', done);
                stream.on('open', () => {
                    res.writeHead(200, headers);
                    stream.pipe(res);
                });
            }
            else {
                stream.on('data', (chunk) => chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk));
                stream.on('end', () => {
                    res.writeHead(200, headers);
                    res.end(Buffer.concat(chunks));
                    done();
                });
            }
        });
    }
    return { inferWhaleMediaMeta, serveSafeStagedFile };
}
function parseLongPollWaitMs(urlObj, maxWaitMs = 15_000) {
    const raw = Number(urlObj?.searchParams?.get?.('waitMs') ?? 0);
    return Number.isFinite(raw) && raw > 0 ? Math.min(maxWaitMs, Math.max(0, Math.round(raw))) : 0;
}
function waitOnOutboxSignal(waiterSet, waitMs, req, res) {
    if (!(waitMs > 0))
        return Promise.resolve();
    return new Promise((resolve) => {
        let settled = false;
        const done = () => {
            if (settled)
                return;
            settled = true;
            clearTimeout(timer);
            waiterSet.delete(done);
            req?.removeListener?.('close', done);
            res?.removeListener?.('close', done);
            resolve();
        };
        const timer = setTimeout(done, waitMs);
        timer.unref?.();
        waiterSet.add(done);
        req?.once?.('close', done);
        res?.once?.('close', done);
    });
}
function createOutboxWaiters({ getSocialV2State, saveSocialV2State, rememberSelfSentMessageId, sentOutboxMsgMap, bridgeActionQueue, bridgeActionPollWaiters, reminderPollWaiters, }) {
    function rememberSentMessageBinding(sessionKey, syntheticId, realMsgId = '') {
        const syn = String(syntheticId || '').trim();
        const real = String(realMsgId || '').trim();
        if (!sessionKey)
            return;
        if (syn)
            sentOutboxMsgMap.set(syn, { sessionKey, realMsgId: real || syn });
        if (real) {
            sentOutboxMsgMap.set(real, { sessionKey, realMsgId: real });
            try {
                rememberSelfSentMessageId?.(sessionKey, real);
            }
            catch (cause) {
                fallbackChannel.publish('whale.outbox-and-transport:fallback:rememberSentMessageBinding.rememberSelfSentMessageId', cause);
            }
            const st = typeof getSocialV2State === 'function' ? getSocialV2State(sessionKey) : null;
            if (Array.isArray(st?.recentMessages)) {
                const hit = st.recentMessages.findLast((m) => m && m.isSelf && (!m.messageId || String(m.messageId) === syn));
                if (hit) {
                    hit.messageId = real;
                    try {
                        saveSocialV2State({ key: sessionKey });
                    }
                    catch (cause) {
                        fallbackChannel.publish('whale.outbox-and-transport:write:rememberSentMessageBinding.saveSocialV2State', cause);
                    }
                }
            }
        }
        while (sentOutboxMsgMap.size > 1500) {
            const oldest = sentOutboxMsgMap.keys().next().value;
            if (oldest === undefined)
                break;
            sentOutboxMsgMap.delete(oldest);
        }
    }
    function notifyOutboxPollWaiters(waiterSet) {
        if (!waiterSet.size)
            return;
        const list = [...waiterSet];
        waiterSet.clear();
        for (const wake of list) {
            try {
                wake();
            }
            catch (cause) {
                fallbackChannel.publish('whale.outbox-and-transport:fallback:notifyOutboxPollWaiters.wake', cause);
            }
        }
    }
    function cancelControlledPat(act, error) {
        if (!act.canClaim || !bridgeActionQueue.delete(act.id))
            return;
        for (const finish of act.waiters)
            finish({ ok: false, error, unconfirmed: Boolean(act.startedAt) });
    }
    function checkControlledPat(act) {
        try {
            if (Date.now() < Number(act.expiresAt) && act.canClaim?.() === true)
                return true;
        }
        catch (cause) {
            fallbackChannel.publish('whale.outbox-and-transport:fallback:checkControlledPat.canClaim', cause);
        }
        cancelControlledPat(act, 'cancelled');
        return false;
    }
    function waitForControlledPat(item) {
        item.expiresAt = item.createdAt + CONTROLLED_PAT_TIMEOUT_MS;
        const receipt = Promise.withResolvers();
        let lateAck;
        let timer = setTimeout(() => {
            if (!item.startedAt)
                return cancelControlledPat(item, 'expired');
            lateAck = Promise.withResolvers();
            receipt.resolve({ ok: false, unconfirmed: true, lateAck: lateAck.promise });
            timer = setTimeout(() => cancelControlledPat(item, 'expired'), Math.max(0, Number(item.expiresAt) - Date.now()));
            timer.unref?.();
        }, CONTROLLED_PAT_TIMEOUT_MS);
        timer.unref?.();
        item.waiters.push((outcome) => {
            clearTimeout(timer);
            (lateAck || receipt).resolve(outcome);
        });
        return receipt.promise;
    }
    function closeOutboxWaiters() {
        for (const act of bridgeActionQueue.values())
            cancelControlledPat(act, 'closed');
        notifyOutboxPollWaiters(bridgeActionPollWaiters);
        notifyOutboxPollWaiters(reminderPollWaiters);
    }
    return {
        rememberSentMessageBinding,
        notifyOutboxPollWaiters,
        cancelControlledPat,
        checkControlledPat,
        waitForControlledPat,
        closeOutboxWaiters,
        parseLongPollWaitMs,
        waitOnOutboxSignal,
    };
}
