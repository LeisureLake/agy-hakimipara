import { fallbackChannel } from '../runtime-error-telemetry.js';
import fs from 'node:fs';
import path from 'node:path';
import { MAX_STICKER_STAGE_BYTES, OUTBOX_ITEM_TTL_MS } from '../whale/id-store-and-config.js';
function createDueCollector(state) {
    const { pruneExpiredOutboxItems, textOutboxQueue, reminderStore, getDshReady, idStore } = state;
    function collectDueRemindersAndAsyncTexts() {
        pruneExpiredOutboxItems();
        const now = Date.now();
        const items = [];
        for (const item of textOutboxQueue.values()) {
            if (item.claimedAt > 0 && now - item.claimedAt < 45_000)
                continue;
            item.claimedAt = now;
            items.push({
                id: item.id,
                wxid: item.wxid,
                name: item.name,
                text: item.text,
                chatType: item.chatType,
                ...(item.atName ? { atName: item.atName } : {}),
                ...(item.quoteMsgId ? { quote_msg_id: item.quoteMsgId } : {}),
                ...(Array.isArray(item.mentions) && item.mentions.length ? { mentions: item.mentions } : {}),
            });
            if (items.length >= 6)
                break;
        }
        let nextDueAt = 0;
        if (reminderStore && typeof reminderStore.list === 'function') {
            try {
                const wxReminders = reminderStore
                    .list()
                    .filter((r) => r && r.enabled && String(r.key || '').startsWith('wechat:'));
                for (const r of wxReminders) {
                    const dueTs = Number('nextDueAt' in r ? r.nextDueAt : 0) || 0;
                    if (dueTs > 0 && (nextDueAt === 0 || dueTs < nextDueAt)) {
                        nextDueAt = dueTs;
                    }
                }
                if (!getDshReady() && items.length < 6 && typeof reminderStore.claimDue === 'function') {
                    const claimed = reminderStore.claimDue(now);
                    for (const rem of claimed) {
                        if (!String(rem?.key || '').startsWith('wechat:')) {
                            reminderStore.releaseDue?.(rem._claim);
                            continue;
                        }
                        const rec = idStore.getBySessionKey(rem.key);
                        if (!rec) {
                            reminderStore.releaseDue?.(rem._claim);
                            continue;
                        }
                        const wrapId = `wxrem_${rem.id}`;
                        textOutboxQueue.set(wrapId, {
                            id: wrapId,
                            wxid: rec.wxid || rec.key,
                            name: rec.name || rec.wxid,
                            text: `定时提醒：${rem.message}`,
                            chatType: rec.is_group ? 'group' : 'private',
                            atName: '',
                            sessionKey: rec.sessionKey,
                            createdAt: now,
                            claimedAt: now,
                            reminderClaim: rem._claim,
                        });
                        items.push({
                            id: wrapId,
                            wxid: rec.wxid || rec.key,
                            name: rec.name || rec.wxid,
                            text: `定时提醒：${rem.message}`,
                            chatType: rec.is_group ? 'group' : 'private',
                        });
                    }
                }
            }
            catch (cause) {
                fallbackChannel.publish('whale.outbox-and-transport:cleanup:collectDueRemindersAndAsyncTexts.releaseDue', cause);
            }
        }
        return { items, nextDueAt };
    }
    return collectDueRemindersAndAsyncTexts;
}
export function createOutboxHttpRoutes(outbox, files) {
    const state = { ...outbox, ...files, collectDueRemindersAndAsyncTexts: createDueCollector(outbox) };
    const { verifyAuth } = outbox;
    async function handleOutboxHttpRoutes(req, urlObj, pathname, wCfg, { res = null, readBody, sendJson, isLoopback = false }) {
        const isReadOnlyPoll = req.method === 'GET' &&
            (pathname === '/api/care/due' ||
                pathname === '/api/care' ||
                pathname === '/api/stickers/gate' ||
                pathname === '/api/stickers/pending' ||
                pathname === '/api/reminders/due' ||
                pathname === '/api/wechat/whale/bridge-actions/due');
        const auxAuth = verifyAuth(req, urlObj, {
            allowRecentLoopbackSession: isReadOnlyPoll,
            isLoopback,
        });
        if (!auxAuth.ok) {
            sendJson({ ok: false, error: auxAuth.error }, auxAuth.status || 401);
            return true;
        }
        const request = {
            req,
            res,
            pathname,
            wCfg,
            urlObj,
            sendJson,
            readBody,
            viaLoopbackSession: auxAuth.viaLoopbackSession,
        };
        if (pathname.startsWith('/api/stickers/'))
            return handleStickers(state, request);
        if (pathname.startsWith('/api/reminders/'))
            return handleReminders(state, request);
        if (pathname.startsWith('/api/care') || pathname === '/api/pat/ack')
            return handleCare(state, request);
        if (pathname === '/api/wechat/whale/bridge-actions/ack')
            return acknowledgeAction(state, request);
        if (pathname.startsWith('/api/wechat/whale/bridge-actions/'))
            return handleActions(state, request);
        return false;
    }
    return handleOutboxHttpRoutes;
}
async function handleStickers(state, request) {
    const { pruneExpiredOutboxItems, stickerJobs, serveSafeStagedFile, toPublicStickerJob, stickerGeneration, runtimeState, unlinkQuietly, } = state;
    const { req, pathname, urlObj, sendJson, res, readBody, wCfg } = request;
    if ((req.method === 'GET' || req.method === 'HEAD') && pathname === '/api/stickers/file') {
        pruneExpiredOutboxItems();
        const id = String(urlObj?.searchParams?.get('id') ?? '').trim();
        const job = id ? stickerJobs.get(id) : null;
        if (!job || !job.stagedFilePath) {
            sendJson({ ok: false, error: 'sticker_job_not_found' }, 404);
            return true;
        }
        return serveSafeStagedFile(req, res, job.stagedFilePath, {
            maxBytes: typeof MAX_STICKER_STAGE_BYTES === 'number' ? MAX_STICKER_STAGE_BYTES : 20 * 1024 * 1024,
            fileName: job.fileName || path.basename(job.stagedFilePath),
            mime: job.mime || '',
            sendJson,
        });
    }
    if (req.method === 'GET' && pathname === '/api/stickers/pending') {
        pruneExpiredOutboxItems();
        const pendingList = [];
        for (const job of stickerJobs.values()) {
            if (job.status === 'pending')
                pendingList.push(toPublicStickerJob(job));
        }
        sendJson({ ok: true, generation: stickerGeneration, items: pendingList }, 200);
        return true;
    }
    if (req.method === 'POST' && pathname === '/api/stickers/claim') {
        pruneExpiredOutboxItems();
        const body = await readBody().catch(() => ({}));
        const id = String(body?.id ?? '').trim();
        const job = id ? stickerJobs.get(id) : null;
        if (!job || (job.status !== 'pending' && job.status !== 'sending')) {
            sendJson({ ok: false, error: 'sticker_job_not_found' }, 404);
            return true;
        }
        job.status = 'sending';
        job.claimedAt = Date.now();
        sendJson({ ok: true, item: toPublicStickerJob(job) }, 200);
        return true;
    }
    const handleStickerRequest = async () => {
        if (req.method === 'GET' && pathname === '/api/stickers/gate') {
            pruneExpiredOutboxItems();
            const wantId = String(urlObj?.searchParams?.get('id') ?? '').trim();
            const jobs = [];
            if (wantId) {
                const job = stickerJobs.get(wantId);
                if (job)
                    jobs.push({ id: job.id, status: job.status, generation: job.generation });
            }
            else {
                for (const job of stickerJobs.values()) {
                    if (job.status === 'pending' || job.status === 'sending') {
                        jobs.push({ id: job.id, status: job.status, generation: job.generation });
                    }
                }
            }
            sendJson({ ok: true, enabled: wCfg.enabled !== false, generation: stickerGeneration, jobs }, 200);
            return true;
        }
        if (req.method === 'POST' && pathname === '/api/stickers/ack') {
            const body = await readBody().catch(() => ({}));
            const id = String(body?.id ?? '').trim();
            const statusStr = String(body?.status || 'confirmed').trim();
            const errorStr = String(body?.error || '')
                .trim()
                .slice(0, 180);
            const job = id ? stickerJobs.get(id) : null;
            if (job) {
                job.status = statusStr;
                job.error = errorStr;
                const succeeded = statusStr === 'confirmed' || statusStr === 'unconfirmed';
                if (succeeded)
                    runtimeState.totalStickersSent += 1;
                job.waiters?.forEach((w) => w({ ok: succeeded, status: statusStr, error: errorStr }));
                job.waiters = [];
                if (job.cleanupOnFinish && statusStr !== 'unconfirmed') {
                    unlinkQuietly(job.stagedFilePath);
                }
                else if (job.cleanupOnFinish) {
                    const p = job.stagedFilePath;
                    setTimeout(() => unlinkQuietly(p), 30_000).unref?.();
                }
                stickerJobs.delete(id);
            }
            sendJson({ ok: true, id, status: statusStr }, 200);
            return true;
        }
        if (req.method === 'POST' && pathname === '/api/stickers/cancel') {
            const body = await readBody().catch(() => ({}));
            const id = String(body?.id ?? '').trim();
            const chatUsername = String(body?.chatUsername ?? '').trim();
            const job = id ? stickerJobs.get(id) : null;
            if (job) {
                job.status = 'cancelled';
                job.waiters?.forEach((w) => w({ ok: false, status: 'cancelled' }));
                job.waiters = [];
                if (job.cleanupOnFinish)
                    unlinkQuietly(job.stagedFilePath);
                stickerJobs.delete(id);
            }
            sendJson({
                ok: true,
                item: {
                    id,
                    generation: job?.generation || stickerGeneration,
                    chatUsername: job?.chatUsername || chatUsername,
                    status: 'cancelled',
                },
            }, 200);
            return true;
        }
        return false;
    };
    return await handleStickerRequest();
}
async function handleReminders(state, request) {
    const { collectDueRemindersAndAsyncTexts, parseLongPollWaitMs, waitOnOutboxSignal, reminderPollWaiters, textOutboxQueue, rememberSentMessageBinding, reminderStore, log, } = state;
    const { req, pathname, urlObj, res, sendJson, readBody } = request;
    if (req.method === 'GET' && pathname === '/api/reminders/due') {
        let due = collectDueRemindersAndAsyncTexts();
        const waitMs = parseLongPollWaitMs(urlObj);
        if (due.items.length === 0 && waitMs > 0) {
            const now = Date.now();
            const effWait = due.nextDueAt > now ? Math.min(waitMs, Math.max(20, due.nextDueAt - now)) : waitMs;
            await waitOnOutboxSignal(reminderPollWaiters, effWait, req, res);
            if (res?.writableEnded || res?.destroyed)
                return true;
            due = collectDueRemindersAndAsyncTexts();
        }
        sendJson({ ok: true, items: due.items, nextDueAt: due.nextDueAt }, 200);
        return true;
    }
    if (req.method === 'POST' && pathname === '/api/reminders/ack') {
        const body = await readBody().catch(() => ({}));
        const id = String(body?.id ?? '').trim();
        const ok = body?.ok !== false;
        const sentMsgId = String(body?.sent_msg_id ?? body?.sentMsgId ?? body?.msg_id ?? '')
            .trim()
            .slice(0, 180);
        const item = id ? textOutboxQueue.get(id) : null;
        if (item) {
            if (ok) {
                if (sentMsgId && item.sessionKey) {
                    rememberSentMessageBinding(item.sessionKey, item.syntheticMsgId, sentMsgId);
                }
                if (item.reminderClaim && reminderStore?.ackDue) {
                    try {
                        reminderStore.ackDue(item.reminderClaim, Date.now());
                    }
                    catch (cause) {
                        fallbackChannel.publish('whale.outbox-and-transport:fallback:handleOutboxHttpRoutes.ackDue', cause);
                    }
                }
                try {
                    item.onReceipt?.({ ok: true, id, sentMsgId });
                }
                catch (cause) {
                    fallbackChannel.publish('whale.outbox-and-transport:fallback:handleOutboxHttpRoutes.onReceipt', cause);
                }
                textOutboxQueue.delete(id);
            }
            else if (item.reminderClaim && reminderStore?.releaseDue) {
                try {
                    reminderStore.releaseDue(item.reminderClaim);
                }
                catch (cause) {
                    fallbackChannel.publish('whale.outbox-and-transport:cleanup:handleOutboxHttpRoutes.releaseDue', cause);
                }
                try {
                    item.onReceipt?.({
                        ok: false,
                        id,
                        error: String(body?.error || 'reminder_failed').slice(0, 120),
                    });
                }
                catch (cause) {
                    fallbackChannel.publish('whale.outbox-and-transport:fallback:handleOutboxHttpRoutes.onReceipt', cause);
                }
                textOutboxQueue.delete(id);
            }
            else if ((item.retryCount || 0) < 1) {
                item.retryCount = (item.retryCount || 0) + 1;
                item.claimedAt = 0;
            }
            else {
                const errStr = String(body?.error || 'unknown').slice(0, 120);
                log(`[whale-wechat] 异步文字出站发送失败 (${item.sessionKey}): ${errStr}`);
                try {
                    item.onReceipt?.({ ok: false, id, error: errStr });
                }
                catch (cause) {
                    fallbackChannel.publish('whale.outbox-and-transport:fallback:handleOutboxHttpRoutes.onReceipt', cause);
                }
                textOutboxQueue.delete(id);
            }
        }
        sendJson({ ok: true, ...(sentMsgId ? { sentMsgId } : {}) }, 200);
        return true;
    }
    return false;
}
async function handleCare(state, request) {
    const { pruneExpiredOutboxItems, careOutboxQueue, idStore, recordConversationHistory, getCfg, recentPatAcks, } = state;
    const { req, pathname, sendJson, urlObj, readBody } = request;
    if (req.method === 'GET' && pathname === '/api/care/due') {
        pruneExpiredOutboxItems();
        const first = careOutboxQueue.values().next().value || null;
        if (!first) {
            sendJson({ ok: true, due: false, reason: 'no_pending_care' }, 200);
            return true;
        }
        sendJson({
            ok: true,
            due: true,
            target: { wxid: first.wxid, name: first.name, isGroup: first.isGroup },
        }, 200);
        return true;
    }
    if (req.method === 'GET' && pathname === '/api/care') {
        pruneExpiredOutboxItems();
        const chatWxid = String(urlObj?.searchParams?.get('chat') ?? '').trim();
        let matched = null;
        for (const item of careOutboxQueue.values()) {
            if (!chatWxid || item.wxid === chatWxid || item.name === chatWxid) {
                matched = item;
                break;
            }
        }
        sendJson({ ok: true, id: matched?.id || '', text: matched?.text || '' }, 200);
        return true;
    }
    if (req.method === 'POST' && pathname === '/api/care/sent') {
        const body = await readBody().catch(() => ({}));
        const id = String(body?.id ?? '').trim();
        const chat = String(body?.chat ?? '').trim();
        const text = String(body?.text ?? '').trim();
        if (id && careOutboxQueue.has(id)) {
            careOutboxQueue.delete(id);
        }
        else if (chat) {
            for (const [k, item] of careOutboxQueue.entries()) {
                if (item.wxid === chat || item.name === chat) {
                    careOutboxQueue.delete(k);
                    break;
                }
            }
        }
        if (chat && text) {
            const rec = idStore.findByWxid(chat);
            if (rec) {
                recordConversationHistory({
                    sessionKey: rec.sessionKey,
                    isGroup: rec.is_group,
                    groupNumId: rec.is_group ? rec.id : 0,
                    senderNumId: 'self',
                    senderName: getCfg()?.wechat?.selfName || '我',
                    text,
                    isOwner: false,
                    isDirectToBot: false,
                    isSelf: true,
                });
            }
        }
        sendJson({ ok: true }, 200);
        return true;
    }
    if (req.method === 'POST' && pathname === '/api/pat/ack') {
        const body = await readBody().catch(() => ({}));
        recentPatAcks.push({
            ts: Date.now(),
            chatId: String(body?.chatId || '').slice(0, 80),
            patId: String(body?.patId || '').slice(0, 64),
            ok: body?.ok !== false,
            reason: String(body?.reason || '').slice(0, 120),
        });
        if (recentPatAcks.length > 50)
            recentPatAcks.splice(0, recentPatAcks.length - 50);
        sendJson({ ok: true }, 200);
        return true;
    }
    return false;
}
async function handleActions(state, request) {
    const { pruneExpiredOutboxItems, bridgeActionQueue, checkControlledPat, inferWhaleMediaMeta, parseLongPollWaitMs, waitOnOutboxSignal, bridgeActionPollWaiters, serveSafeStagedFile, } = state;
    const { req, pathname, urlObj, res, sendJson } = request;
    if (req.method === 'GET' && pathname === '/api/wechat/whale/bridge-actions/due') {
        // 旧消费者没有执行前复核，回环宽限会话也没有 ACK 权限。两者都不能取走受控动作。
        const supportsControlledPat = !request.viaLoopbackSession && urlObj?.searchParams?.get('controlledPat') === '1';
        const claimDueActions = () => {
            pruneExpiredOutboxItems();
            const now = Date.now();
            const list = [];
            for (const act of bridgeActionQueue.values()) {
                if (act.claimedAt > 0 && (act.canClaim || now - act.claimedAt < 45_000))
                    continue;
                if (act.canClaim && (!supportsControlledPat || !checkControlledPat(act)))
                    continue;
                act.claimedAt = now;
                const meta = act.path ? inferWhaleMediaMeta(act.fileName || act.path, act.mime || '') : null;
                list.push({
                    id: act.id,
                    kind: act.kind,
                    ...(act.path && meta
                        ? { path: act.path, fileName: act.fileName, mime: meta.mime, mediaKind: meta.mediaKind }
                        : {}),
                    ...(act.patId ? { patId: act.patId } : {}),
                    ...(act.canClaim ? { controlledPat: true } : {}),
                    ...(act.targetUid ? { targetUid: act.targetUid } : {}),
                    ...(act.targetName ? { targetName: act.targetName } : {}),
                    ...(act.targetMsgId ? { targetMsgId: act.targetMsgId, msg_id: act.targetMsgId } : {}),
                    ...(act.shareCard ? act.shareCard : {}),
                    chat: act.chat,
                    chatUsername: act.chatUsername,
                });
                if (list.length >= 4)
                    break;
            }
            return list;
        };
        let items = claimDueActions();
        const waitMs = parseLongPollWaitMs(urlObj);
        if (items.length === 0 && waitMs > 0) {
            await waitOnOutboxSignal(bridgeActionPollWaiters, waitMs, req, res);
            if (res?.writableEnded || res?.destroyed)
                return true;
            items = claimDueActions();
        }
        sendJson({ ok: true, items }, 200);
        return true;
    }
    if ((req.method === 'GET' || req.method === 'HEAD') &&
        pathname === '/api/wechat/whale/bridge-actions/file') {
        pruneExpiredOutboxItems();
        const id = String(urlObj?.searchParams?.get('id') ?? '').trim();
        const act = id ? bridgeActionQueue.get(id) : null;
        if (!act || !act.stagedFilePath) {
            sendJson({ ok: false, error: 'bridge_action_not_found' }, 404);
            return true;
        }
        return serveSafeStagedFile(req, res, act.stagedFilePath, {
            maxBytes: 50 * 1024 * 1024,
            fileName: act.fileName || path.basename(act.stagedFilePath),
            mime: act.mime || '',
            sendJson,
        });
    }
    return false;
}
async function acknowledgeAction(state, request) {
    const { bridgeActionQueue, cancelControlledPat, checkControlledPat, runtimeState, rememberSentMessageBinding, unlinkQuietly, } = state;
    const { req, pathname, readBody, sendJson } = request;
    if (req.method === 'POST' && pathname === '/api/wechat/whale/bridge-actions/ack') {
        const body = await readBody().catch(() => ({}));
        const id = String(body?.id ?? '').trim();
        const errStr = String(body?.error || '')
            .trim()
            .slice(0, 180);
        const sentMsgId = String(body?.sent_msg_id ?? body?.sentMsgId ?? body?.msg_id ?? '')
            .trim()
            .slice(0, 180);
        const act = id ? bridgeActionQueue.get(id) : null;
        if (act?.canClaim && Date.now() >= Number(act.expiresAt)) {
            cancelControlledPat(act, 'expired');
        }
        if (body?.phase === 'begin') {
            // 领取和执行可以间隔很久。只有已领取、目标相同、仍有效的动作能获准一次。
            const approved = Boolean(act?.canClaim &&
                act.claimedAt &&
                !act.startedAt &&
                act.targetUid === body.targetUid &&
                bridgeActionQueue.has(id) &&
                checkControlledPat(act));
            if (approved && act) {
                act.startedAt = Date.now();
                act.expiresAt = act.createdAt + OUTBOX_ITEM_TTL_MS;
            }
            sendJson({ ok: approved, approved }, 200);
            return true;
        }
        // 旧版 send_pat 无法指定成员时，允许执行器在开始前报告明确失败。
        if (!act ||
            !bridgeActionQueue.has(id) ||
            (act.canClaim && (!act.claimedAt || (!act.startedAt && body?.ok !== false)))) {
            sendJson({ ok: false, accepted: false }, 200);
            return true;
        }
        if (act) {
            const ok = act.canClaim ? body?.ok === true : body?.ok !== false;
            if (ok) {
                if (act.kind === 'send_file')
                    runtimeState.totalFilesSent += 1;
                if (act.kind === 'pat')
                    runtimeState.totalPatsSent += 1;
                if (sentMsgId && act.sessionKey) {
                    rememberSentMessageBinding(act.sessionKey, act.syntheticMsgId, sentMsgId);
                }
            }
            act.waiters?.forEach((w) => w({ ok, error: errStr, ...(sentMsgId ? { sentMsgId } : {}) }));
            act.waiters = [];
            bridgeActionQueue.delete(id);
            if (act.cleanupOnFinish) {
                unlinkQuietly(act.stagedFilePath);
                if (act.stagedSubDir) {
                    try {
                        await fs.promises.rmdir(act.stagedSubDir);
                    }
                    catch (cause) {
                        fallbackChannel.publish('whale.outbox-and-transport:fallback:handleOutboxHttpRoutes.rmdirSync', cause);
                    }
                }
            }
        }
        sendJson({ ok: true, accepted: true, ...(sentMsgId ? { sentMsgId } : {}) }, 200);
        return true;
    }
    return false;
}
