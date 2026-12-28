import { fallbackChannel } from '../runtime-error-telemetry.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MAX_STICKER_STAGE_BYTES, OUTBOX_ITEM_TTL_MS, STICKER_JOB_TTL_MS, detectImageFormatFromBytes, } from '../whale/id-store-and-config.js';
const isRecord = (value) => typeof value === 'object' && value !== null && 'wxid' in value && Boolean(value.wxid);
function requestOptions(value) {
    return typeof value === 'object' ? value : {};
}
function decodeOneBotImageFileRef(fileRef = '') {
    const raw = String(fileRef || '').trim();
    if (!raw)
        throw new Error('图片引用为空');
    if (raw.startsWith('base64://')) {
        return Buffer.from(raw.slice('base64://'.length).replace(/\s+/g, ''), 'base64');
    }
    if (raw.startsWith('data:image/')) {
        const idx = raw.indexOf(',');
        if (idx > 0)
            return Buffer.from(raw.slice(idx + 1).replace(/\s+/g, ''), 'base64');
    }
    if (/^file:\/\//i.test(raw)) {
        const localPath = fileURLToPath(raw);
        return fs.readFileSync(localPath);
    }
    throw new Error('不支持的图片引用格式');
}
function createMediaStaging(state) {
    const { readWhaleConfig, launcher, stickerJobs, textOutboxQueue, careOutboxQueue, bridgeActionQueue, cancelControlledPat, } = state;
    function resolveEffectiveStickerOutboxDir() {
        const wCfg = readWhaleConfig();
        if (wCfg.stickerStagingDir) {
            const custom = path.resolve(wCfg.stickerStagingDir);
            fs.mkdirSync(custom, { recursive: true, mode: 0o700 });
            return custom;
        }
        fs.mkdirSync(launcher.stickerOutboxDir, { recursive: true, mode: 0o700 });
        return launcher.stickerOutboxDir;
    }
    function resolveEffectiveFileOutboxDir() {
        fs.mkdirSync(launcher.fileOutboxDir, { recursive: true, mode: 0o700 });
        return launcher.fileOutboxDir;
    }
    function unlinkQuietly(filePath) {
        if (!filePath)
            return;
        try {
            if (fs.existsSync(filePath))
                fs.unlinkSync(filePath);
        }
        catch (cause) {
            fallbackChannel.publish('whale.outbox-and-transport:cleanup:unlinkQuietly.unlinkSync', cause);
        }
    }
    function pruneExpiredOutboxItems(nowMs = Date.now()) {
        for (const [id, job] of stickerJobs.entries()) {
            if (nowMs - job.createdAt > STICKER_JOB_TTL_MS) {
                if (job.cleanupOnFinish)
                    unlinkQuietly(job.stagedFilePath);
                job.waiters?.forEach((w) => w({ ok: false, status: 'expired' }));
                stickerJobs.delete(id);
            }
        }
        for (const [id, item] of textOutboxQueue.entries()) {
            if (nowMs - item.createdAt > OUTBOX_ITEM_TTL_MS) {
                try {
                    item.onReceipt?.({ ok: false, id, error: 'expired' });
                }
                catch (cause) {
                    fallbackChannel.publish('whale.outbox-and-transport:fallback:pruneExpiredOutboxItems.onReceipt', cause);
                }
                textOutboxQueue.delete(id);
            }
        }
        for (const [id, item] of careOutboxQueue.entries()) {
            if (nowMs - item.createdAt > OUTBOX_ITEM_TTL_MS) {
                careOutboxQueue.delete(id);
            }
        }
        for (const [id, item] of bridgeActionQueue.entries()) {
            if (item.canClaim && nowMs >= Number(item.expiresAt)) {
                cancelControlledPat(item, 'expired');
                continue;
            }
            if (nowMs - item.createdAt > OUTBOX_ITEM_TTL_MS) {
                if (item.cleanupOnFinish)
                    unlinkQuietly(item.stagedFilePath);
                item.waiters?.forEach((w) => w({ ok: false, error: 'expired' }));
                bridgeActionQueue.delete(id);
            }
        }
    }
    function toPublicStickerJob(job) {
        return {
            id: job.id,
            generation: job.generation,
            status: job.status,
            path: job.path,
            chat: job.chat,
            chatUsername: job.chatUsername,
        };
    }
    function stageImageBufferForStickerTransport(buf, hintId = 'img') {
        if (!Buffer.isBuffer(buf) || !buf.length) {
            throw new Error('待发送微信图片字节为空');
        }
        if (buf.length > MAX_STICKER_STAGE_BYTES) {
            throw new Error('待发送微信图片超过 20MB 安全上限');
        }
        const fmt = detectImageFormatFromBytes(buf);
        if (!fmt) {
            throw new Error('微信 4.x 图片发送仅支持 PNG/JPEG/GIF/WebP 魔数格式');
        }
        const outDir = resolveEffectiveStickerOutboxDir();
        const safeTag = String(hintId || 'img')
            .replace(/[^A-Za-z0-9_-]/g, '')
            .slice(0, 24) || 'img';
        const fileName = `hk_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}_${safeTag}${fmt.ext}`;
        const fullPath = path.join(outDir, fileName);
        fs.writeFileSync(fullPath, buf, { mode: 0o600 });
        return { fullPath, mime: fmt.mime, ext: fmt.ext };
    }
    return {
        stageImageBufferForStickerTransport,
        resolveEffectiveStickerOutboxDir,
        resolveEffectiveFileOutboxDir,
        unlinkQuietly,
        pruneExpiredOutboxItems,
        toPublicStickerJob,
    };
}
function createStickerQueue(state) {
    const { idStore, pruneExpiredOutboxItems, stageImageBufferForStickerTransport, stickerGeneration, stickerJobs, } = state;
    function resolveChatRecordOrThrow(sessionOrTarget) {
        if (isRecord(sessionOrTarget))
            return sessionOrTarget;
        const raw = String(sessionOrTarget || '').trim();
        const byKey = idStore.getBySessionKey(raw);
        if (byKey)
            return byKey;
        if (/^\d+$/.test(raw)) {
            const byNum = idStore.getByNumericId(Number(raw));
            if (byNum)
                return byNum;
        }
        const byWx = idStore.findByWxid(raw);
        if (byWx)
            return byWx;
        const err = new Error(`未找到微信 4.x 会话映射记录: ${raw}（请先收到一条消息或同步联系人）`);
        err.statusCode = 404;
        throw err;
    }
    function enqueueStickerOrImageBuffer({ target, buffer, hintId = 'img', initialStatus = 'pending', }) {
        pruneExpiredOutboxItems();
        const rec = resolveChatRecordOrThrow(target);
        const staged = stageImageBufferForStickerTransport(buffer, hintId);
        const id = `stk_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
        const job = {
            id,
            generation: stickerGeneration,
            status: initialStatus,
            path: staged.fullPath,
            stagedFilePath: staged.fullPath,
            cleanupOnFinish: true,
            chat: rec.name || rec.wxid,
            chatUsername: rec.wxid || rec.key,
            sessionKey: rec.sessionKey,
            createdAt: Date.now(),
            claimedAt: 0,
            waiters: [],
        };
        stickerJobs.set(id, job);
        return job;
    }
    return { resolveChatRecordOrThrow, enqueueStickerOrImageBuffer };
}
function createTextQueues(state) {
    const { pruneExpiredOutboxItems, resolveChatRecordOrThrow, rememberSentMessageBinding, textOutboxQueue, notifyOutboxPollWaiters, reminderPollWaiters, careOutboxQueue, } = state;
    function enqueueAsyncTextMessage(arg1, arg2, arg3 = {}) {
        const isPositional = typeof arg1 === 'string' || typeof arg1 === 'number' || Boolean(arg1?.wxid && arg2 !== undefined);
        const opts = isPositional ? arg3 || {} : requestOptions(arg1);
        const target = isPositional ? arg1 : opts.target;
        const text = isPositional ? arg2 : opts.text;
        const atName = opts.atName ?? '';
        const quoteMsgId = String(opts.quoteMsgId ?? opts.quote_msg_id ?? '').trim();
        const mentions = Array.isArray(opts.mentions)
            ? opts.mentions
                .map((s) => String(s || '').trim())
                .filter(Boolean)
                .slice(0, 20)
            : [];
        const syntheticMsgId = String(opts.syntheticMsgId || '').trim();
        pruneExpiredOutboxItems();
        const rec = resolveChatRecordOrThrow(target);
        const cleanText = String(text ?? '').trim();
        if (!cleanText)
            throw new Error('发送文本不能为空');
        const id = `wxout_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
        const item = {
            id,
            wxid: rec.wxid || rec.key,
            name: rec.name || rec.wxid,
            text: cleanText,
            chatType: rec.is_group ? 'group' : 'private',
            atName: rec.is_group ? String(atName || '').trim() : '',
            quoteMsgId,
            mentions: rec.is_group ? mentions : [],
            syntheticMsgId,
            sessionKey: rec.sessionKey,
            createdAt: Date.now(),
            claimedAt: 0,
            onReceipt: typeof opts.onReceipt === 'function' ? opts.onReceipt : null,
        };
        if (syntheticMsgId)
            rememberSentMessageBinding(rec.sessionKey, syntheticMsgId, '');
        textOutboxQueue.set(id, item);
        notifyOutboxPollWaiters(reminderPollWaiters);
        return item;
    }
    function enqueueProactiveCare(arg1, arg2) {
        const isPositional = typeof arg1 === 'string' || typeof arg1 === 'number' || Boolean(arg1?.wxid && arg2 !== undefined);
        const target = isPositional ? arg1 : requestOptions(arg1).target;
        const text = isPositional ? arg2 : requestOptions(arg1).text;
        pruneExpiredOutboxItems();
        const rec = resolveChatRecordOrThrow(target);
        const cleanText = String(text ?? '').trim();
        if (!cleanText)
            throw new Error('主动关怀文本不能为空');
        const id = `wxcare_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
        const item = {
            id,
            wxid: rec.wxid || rec.key,
            name: rec.name || rec.wxid,
            isGroup: Boolean(rec.is_group),
            text: cleanText,
            sessionKey: rec.sessionKey,
            createdAt: Date.now(),
        };
        careOutboxQueue.set(id, item);
        return item;
    }
    return { enqueueAsyncTextMessage, enqueueProactiveCare };
}
function createChatActions(state) {
    const { pruneExpiredOutboxItems, resolveChatRecordOrThrow, waitForControlledPat, bridgeActionQueue, notifyOutboxPollWaiters, bridgeActionPollWaiters, } = state;
    function enqueuePatAction(arg1, arg2 = {}) {
        const isPositional = typeof arg1 === 'string' || typeof arg1 === 'number' || Boolean(arg1?.wxid && !('target' in arg1));
        const target = isPositional ? arg1 : requestOptions(arg1).target;
        const opts = isPositional ? arg2 || {} : requestOptions(arg1);
        const waitMs = Number(opts.waitMs) || 0;
        pruneExpiredOutboxItems();
        const rec = resolveChatRecordOrThrow(target);
        const id = `wxact_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
        const patId = `pat_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
        const item = {
            id,
            kind: 'pat',
            patId,
            targetUid: String(opts.targetUid || '').trim(),
            targetName: String(opts.targetName || '').trim(),
            chat: rec.name || rec.wxid,
            chatUsername: rec.wxid || rec.key,
            sessionKey: rec.sessionKey,
            createdAt: Date.now(),
            claimedAt: 0,
            cleanupOnFinish: false,
            stagedFilePath: '',
            waiters: [],
        };
        // 仅受控动作需要执行器明确回执。普通拍一拍仍沿用原有入队/短等语义。
        let receipt;
        if (typeof opts.canClaim === 'function') {
            item.canClaim = opts.canClaim;
            receipt = waitForControlledPat(item);
        }
        bridgeActionQueue.set(id, item);
        notifyOutboxPollWaiters(bridgeActionPollWaiters);
        if (receipt)
            return receipt;
        const baseRes = { ok: true, queued: true, id, actionId: id, patId };
        if (waitMs > 0) {
            return new Promise((resolve) => {
                const timer = setTimeout(() => resolve(baseRes), waitMs);
                timer.unref?.();
                item.waiters.push((outcome) => {
                    clearTimeout(timer);
                    resolve({ ...baseRes, ...outcome });
                });
            });
        }
        return baseRes;
    }
    function enqueueRecallAction({ target, targetMsgId, waitMs = 0, } = {}) {
        pruneExpiredOutboxItems();
        const rec = resolveChatRecordOrThrow(target);
        const cleanTargetMid = String(targetMsgId ?? '').trim();
        if (!cleanTargetMid)
            throw new Error('待撤回的消息 ID 不能为空');
        const id = `wxact_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
        const item = {
            id,
            kind: 'recall',
            targetMsgId: cleanTargetMid,
            chat: rec.name || rec.wxid,
            chatUsername: rec.wxid || rec.key,
            sessionKey: rec.sessionKey,
            createdAt: Date.now(),
            claimedAt: 0,
            cleanupOnFinish: false,
            stagedFilePath: '',
            waiters: [],
        };
        bridgeActionQueue.set(id, item);
        notifyOutboxPollWaiters(bridgeActionPollWaiters);
        const baseRes = { ok: true, queued: true, id, actionId: id, targetMsgId: cleanTargetMid };
        if (waitMs > 0) {
            return new Promise((resolve) => {
                const timer = setTimeout(() => resolve(baseRes), waitMs);
                timer.unref?.();
                item.waiters.push((outcome) => {
                    clearTimeout(timer);
                    resolve({ ...baseRes, ...outcome });
                });
            });
        }
        return baseRes;
    }
    return { enqueuePatAction, enqueueRecallAction };
}
function createShareActions(state) {
    const { pruneExpiredOutboxItems, resolveChatRecordOrThrow, rememberSentMessageBinding, bridgeActionQueue, notifyOutboxPollWaiters, bridgeActionPollWaiters, } = state;
    function enqueueShareCardAction({ target, kind = 'send_share', title = '', desc = '', url = '', audioUrl = '', thumbUrl = '', syntheticMsgId = '', waitMs = 0, } = {}) {
        pruneExpiredOutboxItems();
        const rec = resolveChatRecordOrThrow(target);
        const safeKind = kind === 'send_music' ? 'send_music' : 'send_share';
        const cleanTitle = String(title || '')
            .trim()
            .slice(0, 160);
        const cleanUrl = String(url || audioUrl || '')
            .trim()
            .slice(0, 600);
        if (!cleanTitle && !cleanUrl)
            throw new Error('卡片分享必须提供标题或链接');
        const id = `wxact_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
        const shareCard = {
            title: cleanTitle || '分享卡片',
            desc: String(desc || '')
                .trim()
                .slice(0, 240),
            url: cleanUrl,
            ...(audioUrl ? { audioUrl: String(audioUrl).trim().slice(0, 600) } : {}),
            ...(thumbUrl ? { thumbUrl: String(thumbUrl).trim().slice(0, 600) } : {}),
        };
        const item = {
            id,
            kind: safeKind,
            shareCard,
            syntheticMsgId: String(syntheticMsgId || '').trim(),
            chat: rec.name || rec.wxid,
            chatUsername: rec.wxid || rec.key,
            sessionKey: rec.sessionKey,
            createdAt: Date.now(),
            claimedAt: 0,
            cleanupOnFinish: false,
            stagedFilePath: '',
            waiters: [],
        };
        if (item.syntheticMsgId)
            rememberSentMessageBinding(rec.sessionKey, item.syntheticMsgId, '');
        bridgeActionQueue.set(id, item);
        notifyOutboxPollWaiters(bridgeActionPollWaiters);
        const baseRes = { ok: true, queued: true, id, actionId: id, kind: safeKind };
        if (waitMs > 0) {
            return new Promise((resolve) => {
                const timer = setTimeout(() => resolve(baseRes), waitMs);
                timer.unref?.();
                item.waiters.push((outcome) => {
                    clearTimeout(timer);
                    resolve({ ...baseRes, ...outcome });
                });
            });
        }
        return baseRes;
    }
    return { enqueueShareCardAction };
}
function createFileQueue(state) {
    const { pruneExpiredOutboxItems, resolveChatRecordOrThrow, enqueueStickerOrImageBuffer, resolveEffectiveFileOutboxDir, bridgeActionQueue, notifyOutboxPollWaiters, bridgeActionPollWaiters, } = state;
    async function enqueueFileSend(arg1, arg2, arg3 = {}) {
        const isPositional = typeof arg1 === 'string' || typeof arg1 === 'number' || Boolean(arg1?.wxid && arg2 !== undefined);
        const target = isPositional ? arg1 : requestOptions(arg1).target;
        const sourceFilePath = isPositional
            ? arg2
            : (requestOptions(arg1).sourceFilePath ?? requestOptions(arg1).filePath);
        const opts = isPositional ? arg3 || {} : requestOptions(arg1);
        const sendAsFile = Boolean(opts.sendAsFile);
        const waitMs = Number(opts.waitMs) || 0;
        const customFileName = String(opts.fileName || '').trim();
        pruneExpiredOutboxItems();
        const rec = resolveChatRecordOrThrow(target);
        const resolvedSrc = path.resolve(String(sourceFilePath || '').trim());
        const st = fs.statSync(resolvedSrc);
        if (!st.isFile() || st.size <= 0) {
            throw new Error('待发送文件不存在或为空文件');
        }
        if (st.size > 50 * 1024 * 1024) {
            throw new Error('待发送微信文件超过 50MB 安全上限');
        }
        const srcExt = path.extname(resolvedSrc);
        const baseName = customFileName && !path.extname(customFileName) && srcExt
            ? `${customFileName}${srcExt}`
            : customFileName || path.basename(resolvedSrc);
        if (!sendAsFile &&
            st.size <= MAX_STICKER_STAGE_BYTES &&
            (/\.(?:png|jpe?g|gif|webp)$/i.test(baseName) || !path.extname(baseName))) {
            const buf = fs.readFileSync(resolvedSrc);
            const detectedFmt = detectImageFormatFromBytes(buf);
            if (detectedFmt) {
                const ext = detectedFmt.ext || '.png';
                const imgFileName = path.extname(baseName) ? baseName : `${baseName}${ext}`;
                const job = enqueueStickerOrImageBuffer({
                    target: rec,
                    buffer: buf,
                    hintId: imgFileName,
                    initialStatus: 'pending',
                });
                const baseImgRes = {
                    ok: true,
                    queued: true,
                    transport: 'sticker_outbox',
                    jobId: job.id,
                    actionId: job.id,
                    fileName: imgFileName,
                    bytes: st.size,
                };
                if (waitMs > 0) {
                    return new Promise((resolve) => {
                        const timer = setTimeout(() => resolve(baseImgRes), waitMs);
                        timer.unref?.();
                        job.waiters.push((outcome) => {
                            clearTimeout(timer);
                            resolve({ ...baseImgRes, ok: outcome.ok !== false, status: outcome.status });
                        });
                    });
                }
                return baseImgRes;
            }
        }
        const outDir = resolveEffectiveFileOutboxDir();
        const safeName = baseName.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').slice(0, 120) || 'file.bin';
        const subDir = path.join(outDir, `${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`);
        fs.mkdirSync(subDir, { recursive: true, mode: 0o700 });
        const stagedPath = path.join(subDir, safeName);
        fs.copyFileSync(resolvedSrc, stagedPath);
        const id = `wxact_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
        const item = {
            id,
            kind: 'send_file',
            path: stagedPath,
            fileName: safeName,
            bytes: st.size,
            chat: rec.name || rec.wxid,
            chatUsername: rec.wxid || rec.key,
            sessionKey: rec.sessionKey,
            createdAt: Date.now(),
            claimedAt: 0,
            cleanupOnFinish: true,
            stagedFilePath: stagedPath,
            stagedSubDir: subDir,
            waiters: typeof opts.onReceipt === 'function' ? [opts.onReceipt] : [],
        };
        bridgeActionQueue.set(id, item);
        notifyOutboxPollWaiters(bridgeActionPollWaiters);
        const baseFileRes = {
            ok: true,
            queued: true,
            transport: 'bridge_send_file',
            actionId: id,
            fileName: safeName,
            bytes: st.size,
        };
        if (waitMs > 0) {
            return new Promise((resolve) => {
                const timer = setTimeout(() => resolve(baseFileRes), waitMs);
                timer.unref?.();
                item.waiters.push((outcome) => {
                    clearTimeout(timer);
                    resolve({
                        ...baseFileRes,
                        ok: outcome.ok !== false,
                        ...(outcome.error ? { error: outcome.error } : {}),
                    });
                });
            });
        }
        return baseFileRes;
    }
    return { enqueueFileSend };
}
export function createWhaleMedia(state) {
    const staging = { ...state, ...createMediaStaging(state) };
    const stickers = createStickerQueue(staging);
    const context = { ...staging, ...stickers };
    return {
        resolveEffectiveStickerOutboxDir: staging.resolveEffectiveStickerOutboxDir,
        resolveEffectiveFileOutboxDir: staging.resolveEffectiveFileOutboxDir,
        unlinkQuietly: staging.unlinkQuietly,
        pruneExpiredOutboxItems: staging.pruneExpiredOutboxItems,
        toPublicStickerJob: staging.toPublicStickerJob,
        enqueueStickerOrImageBuffer: stickers.enqueueStickerOrImageBuffer,
        ...createTextQueues(context),
        ...createChatActions(context),
        ...createShareActions(context),
        ...createFileQueue(context),
        decodeOneBotImageFileRef,
    };
}
