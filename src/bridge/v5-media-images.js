import { imageArchive } from '../generated-image-archive.js';
import { fallbackChannel } from '../runtime-error-telemetry.js';
import { bindGeneratedArtifactToTask, generatedPreview, verifyGeneratedImageResend } from '../generated-preview.js';
import { checkImageRateLimit } from '../image-send-limits.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parsePlatformKey, isPrivateSessionKey } from '../platform-key.js';
import { evaluateReplyGuard } from '../v5/reply-output-guard.js';
import { safeFetchBuffer } from '../safe-fetch.js';
import { getImageDimensions, mimeFromBuffer } from './media-pipeline.js';
import { escapeCqText, sleep } from './bootstrap-fs-and-lock.js';
import { messageOf, } from './v5-media-contracts.js';
export function createImageBudget(ports, { genImageSendTimes, rememberSelfSentMessageId }) {
    const { canonicalV2Key, isOwnerChatSessionKey, cfg, refImageStore, voiceCfg, getBotForKey } = ports;
    function sendSettings(igGuard = refImageStore?.getImagegenGuard?.() || cfg.imagegenGuard || null) {
        const sendCfg = { ...(cfg.socialV2?.send ?? {}) };
        // 若用户在 AGY 生图工作室 imagegenGuard 中显式将限流设为 0（不限），且未单独配置 socialV2.send 限流，则尊重工作室配置避免画完图扣费后在发 QQ 阶段被硬编码 2/10 拦截
        if (igGuard && typeof igGuard === 'object') {
            if (igGuard.maxPerHourPerSession === 0 && sendCfg.maxImagesPerHour === undefined) {
                sendCfg.maxImagesPerHour = 0;
            }
            if (igGuard.cooldownSec === 0 && sendCfg.maxImagesPerMinute === undefined) {
                sendCfg.maxImagesPerMinute = 0;
            }
        }
        return sendCfg;
    }
    function checkImageBudget(key) {
        const session = canonicalV2Key(key) || key;
        const owner = isPrivateSessionKey(session) && isOwnerChatSessionKey?.(session);
        const sendCfg = sendSettings();
        try {
            checkImageRateLimit(genImageSendTimes.get(session) ?? [], sendCfg, owner);
        }
        catch (imgLimitErr) {
            globalThis.__hakimiDecisionTrace?.record?.({
                key: session,
                category: 'image',
                outcome: 'blocked',
                stage: 'image_rate_limit',
                reason: String(messageOf(imgLimitErr) ?? '') || '生图发送频率超限',
                actionHint: { label: '查看限流与清零冷却', view: 'live', targetId: 'liveActiveOpsBar' },
            });
            throw imgLimitErr;
        }
        return session;
    }
    function getRateLimitStatus() {
        const now = Date.now();
        const igGuard = refImageStore?.getImagegenGuard?.() || cfg.imagegenGuard || null;
        const sendCfg = sendSettings(igGuard);
        const effImgMin = Number.isSafeInteger(sendCfg.maxImagesPerMinute) ? sendCfg.maxImagesPerMinute : 2;
        const effImgHour = Number.isSafeInteger(sendCfg.maxImagesPerHour) ? sendCfg.maxImagesPerHour : 10;
        let imageUsedMin = 0;
        let imageUsedHour = 0;
        const imageSessions = [];
        for (const [k, times] of genImageSendTimes.entries()) {
            const inMin = times.filter((t) => now - t < 60_000).length;
            const inHour = times.filter((t) => now - t < 3_600_000).length;
            imageUsedMin += inMin;
            imageUsedHour += inHour;
            if (inHour > 0)
                imageSessions.push({ key: k, minute: inMin, hour: inHour });
        }
        const studio = refImageStore?.getStudioConfig?.({ maskSecret: false })?.imagegenGuard;
        const vc = typeof voiceCfg === 'function' ? voiceCfg() : {};
        return {
            image: {
                usedMinute: imageUsedMin,
                usedHour: imageUsedHour,
                limitMinutePerSession: effImgMin,
                limitHourPerSession: effImgHour,
                sessions: imageSessions,
            },
            voice: {
                limitMinute: Number(vc?.maxPerMinute) || 0,
                limitHour: Number(vc?.maxPerHour) || 0,
            },
            imagegenGuard: studio ? {
                maxPerHourPerSession: studio.sessionHourlyLimit,
                maxPerDayGlobal: studio.globalDailyLimit,
                cooldownSec: studio.sessionCooldownSec,
            } : igGuard
                ? {
                    maxPerHourPerSession: Number(igGuard.maxPerHourPerSession) || 0,
                    maxPerDayGlobal: Number(igGuard.maxPerDayGlobal) || 0,
                    cooldownSec: Number(igGuard.cooldownSec) || 0,
                }
                : null,
        };
    }
    function resetRateLimits({ scope = 'all', key = '' } = {}) {
        const cleanScope = String(scope || 'all').toLowerCase();
        const cleanKey = String(key || '').trim();
        const canon = cleanKey ? canonicalV2Key(cleanKey) || cleanKey : '';
        let clearedImage = 0;
        let clearedStudio = 0;
        if (cleanScope === 'all' || cleanScope === 'image') {
            clearedStudio = refImageStore?.imagegenGuard?.clearCooldown?.(canon) ?? 0;
            if (canon) {
                if (genImageSendTimes.delete(canon))
                    clearedImage += 1;
            }
            else {
                clearedImage = genImageSendTimes.size;
                genImageSendTimes.clear();
            }
        }
        return { ok: true, scope: cleanScope, key: canon, clearedImage, clearedStudio };
    }
    globalThis.__hakimiMediaBudget = {
        checkImageBudget,
        getRateLimitStatus,
        resetRateLimits,
    };
    async function sendImageOnChain(key, action, params) {
        // Recheck after waiting in the queue, before calling OneBot.
        const session = checkImageBudget(key);
        const data = await getBotForKey(key).call(action, params, { timeoutMs: 45000 });
        const now = Date.now();
        const recent = (genImageSendTimes.get(session) ?? []).filter((t) => now - t < 3_600_000);
        recent.push(now);
        genImageSendTimes.set(session, recent);
        return data;
    }
    // In-memory owner orders share the existing image queue and send budget.
    // Do not enable arbitrary image segments on the ordinary text transport.
    function preparePrivateImage(key) {
        const target = parsePlatformKey(key);
        if (target?.platform !== 'qq' || target.kind !== 'private' || target.id !== String(cfg.ownerQQ))
            throw new Error('只可发给 QQ 主人');
        const assertAllowed = ports.captureSendGuard(key, { ai: true, explicitAllow: true });
        assertAllowed();
        checkImageBudget(key);
        return {
            assertAllowed,
            send(buffer, current) {
                if (!Buffer.isBuffer(buffer) || buffer.length > ports.MAX_MEDIA_BYTES || mimeFromBuffer(buffer) !== 'image/png')
                    throw new Error('图片无效');
                const send = ports.sendChainFor(key).then(async () => {
                    assertAllowed();
                    if (!current()) return false;
                    const message = [{ type: 'image', data: { file: 'base64://' + buffer.toString('base64') } }];
                    const data = await sendImageOnChain(key, 'send_private_msg', { user_id: Number(target.id), message });
                    rememberSelfSentMessageId(key, data?.message_id);
                    return true;
                });
                ports.rememberSendChain(key, send.then(() => undefined, () => undefined));
                return send;
            },
        };
    }
    return { checkImageBudget, preparePrivateImage, getRateLimitStatus, resetRateLimits, sendImageOnChain };
}
async function resolveGeneratedFile(ports, key, imagePath, options) {
    const { cfg, ROOT, canonicalV2Key, isAgyBackend, api } = ports;
    let rawPath = String(imagePath ?? '').trim();
    if (!rawPath || rawPath.includes('\0'))
        throw new Error('imagePath 不能为空');
    if (/^file:\/\//i.test(rawPath)) {
        try {
            const u = new URL(rawPath);
            let p = decodeURIComponent(u.pathname || '');
            if (process.platform === 'win32' && /^\/[A-Za-z]:/.test(p))
                p = p.slice(1);
            rawPath = p;
        }
        catch {
            throw new Error('无效的 file:// 图片地址');
        }
    }
    const candidateHomes = [os.homedir()];
    const activeBotHome = String(cfg.agy?.botAgyHome || process.env.BOT_AGY_HOME || '').trim();
    if (activeBotHome)
        candidateHomes.push(path.resolve(ROOT, activeBotHome));
    const roots = [...new Set(candidateHomes)].flatMap((home) => ['antigravity', 'antigravity-cli', 'antigravity-ide'].map((dir) => path.resolve(home, '.gemini', dir, 'brain')));
    const expandRoot = async (raw) => {
        const real = await fs.promises.realpath(raw).catch(() => raw);
        return real === raw ? [raw] : [raw, real];
    };
    const brainRoots = (await Promise.all(roots.map(expandRoot))).flat();
    const catWsRoots = await expandRoot(path.resolve(ROOT, 'cat-workspace'));
    const exists = (file) => fs.promises.access(file).then(() => true, () => false);
    const isInside = (base, target) => {
        const rel = path.relative(base, target);
        return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
    };
    const isAllowedPath = (target) => (brainRoots.some((root) => isInside(root, target)) && !target.split(/[\\/]+/).includes('.system_generated')) ||
        catWsRoots.some((root) => isInside(root, target));
    const normKey = canonicalV2Key(key) || key;
    const ownerSession = isAgyBackend ? (api.getLiveStatus?.()?.sessions ?? []).find((s) => (canonicalV2Key(s?.key) || s?.key) === normKey) : null;
    const ownerConvId = String(ownerSession?.conversationId || '').trim();
    const baseFileName = path.basename(rawPath);
    let resolved = path.resolve(rawPath);
    if ((!isAllowedPath(resolved) || !await exists(resolved)) && ownerConvId && /^[A-Za-z0-9_.-]+\.(png|jpe?g|webp|gif)$/i.test(baseFileName)) {
        for (const bRoot of brainRoots) {
            const candidate = path.join(bRoot, ownerConvId, baseFileName);
            if (isAllowedPath(candidate) && await exists(candidate)) {
                resolved = candidate;
                break;
            }
        }
    }
    if (!/\.(png|jpe?g|webp|gif)$/i.test(resolved)) {
        throw new Error('仅支持发送 png/jpg/jpeg/webp/gif 图片文件');
    }
    if (!isAllowedPath(resolved)) {
        throw new Error('拒绝发送：图片路径不在允许的生图目录内');
    }
    if (!await exists(resolved)) {
        throw new Error(`生成的图片不存在：${path.basename(resolved)}`);
    }
    if (options.previewOnly === true) {
        return { preview: generatedPreview(resolved, normKey, brainRoots, ownerConvId) };
    }
    const realPath = await fs.promises.realpath(resolved);
    if (!isAllowedPath(realPath)) {
        throw new Error('拒绝发送：图片真实路径超出允许目录');
    }
    if (options.resendAuth?.enabled) {
        const resendCheck = verifyGeneratedImageResend({
            file: realPath,
            key: normKey,
            requesterUserIds: options.resendAuth.requesterUserIds || [],
            isOwner: options.resendAuth.isOwner === true,
            brainRoots,
            conversationId: ownerConvId,
            now: options.resendAuth.now ?? Date.now(),
        });
        if (!resendCheck.allowed) {
            const resendErr = new Error(resendCheck.error);
            resendErr.status = resendCheck.status || 403;
            resendErr.code = resendCheck.code || 'resend_denied';
            resendErr._notSentOverWs = true;
            throw resendErr;
        }
    }
    else {
        bindGeneratedArtifactToTask(realPath, normKey, {
            requesterUserIds: options.requesterUserIds || [],
            taskId: options.imageTaskId || '',
        });
    }
    return { realPath };
}
export function createGeneratedSender(ports, { rememberSelfSentMessageId, resolveTurnAwareMediaDelayMs }, { checkImageBudget, sendImageOnChain }) {
    const { captureSendGuard, MAX_MEDIA_BYTES, sendChainFor, randInt, rememberSendChain } = ports;
    async function sendGeneratedImageV2(key, imagePath, options = {}) {
        const assertSendAllowed = captureSendGuard(key, { ai: true, explicitAllow: true });
        if (options.previewOnly === true) {
            const result = await resolveGeneratedFile(ports, key, imagePath, options);
            return result.preview;
        }
        // Reserve the session queue before awaiting file I/O so parallel calls retain their order.
        const send = sendChainFor(key).then(async () => {
            const resolved = await resolveGeneratedFile(ports, key, imagePath, options);
            if ('preview' in resolved)
                return resolved.preview;
            const { realPath } = resolved;
            checkImageBudget(key);
            const partsGenImg = parsePlatformKey(key);
            if (!partsGenImg)
                throw new Error(`无效会话 key: ${key}`);
            const { kind, id } = partsGenImg;
            const prefixSegments = [];
            const rid = String(options.replyToMessageId ?? '').trim();
            const at = String(options.atUserId ?? '').trim();
            if (rid) {
                if (!/^-?[1-9]\d*$/.test(rid))
                    throw new Error('replyToMessageId 必须是非零整数（消息 id 可能为负数）');
                prefixSegments.push({ type: 'reply', data: { id: rid } });
            }
            if (at) {
                if (!/^\d+$/.test(at))
                    throw new Error('atUserId 必须是正整数 QQ 号，且不能为 all');
                prefixSegments.push({ type: 'at', data: { qq: at } });
            }
            const action = kind === 'private' ? 'send_private_msg' : 'send_group_msg';
            const handle = await fs.promises.open(realPath, 'r');
            let buf;
            try {
                const stat = await handle.stat();
                if (!stat.isFile())
                    throw new Error('目标不是普通图片文件');
                if (stat.size > MAX_MEDIA_BYTES)
                    throw new Error(`生成图片过大（超过 ${Math.round(MAX_MEDIA_BYTES / 1024 / 1024)}MB）`);
                buf = await handle.readFile();
            }
            finally {
                await handle.close();
            }
            if (buf.length > MAX_MEDIA_BYTES)
                throw new Error('生成图片过大');
            const mimeType = mimeFromBuffer(buf.subarray(0, 16));
            if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(mimeType)) {
                throw new Error('文件内容不是受支持的图片格式');
            }
            const segments = [...prefixSegments, { type: 'image', data: { file: 'base64://' + buf.toString('base64') } }];
            const params = kind === 'private' ? { user_id: Number(id), message: segments } : { group_id: Number(id), message: segments };
            const genImgDelayMs = resolveTurnAwareMediaDelayMs(key, randInt(800, 1800));
            if (genImgDelayMs > 0)
                await sleep(genImgDelayMs);
            assertSendAllowed();
            const archive = imageArchive(ports.cfg);
            const account = archive?.account();
            const data = await sendImageOnChain(key, action, params);
            rememberSelfSentMessageId(key, data?.message_id);
            await archive?.record(key, String(data?.message_id), buf, account);
            return { messageId: data?.message_id ?? null };
        });
        rememberSendChain(key, send.then(() => undefined, () => undefined));
        return send;
    }
    return sendGeneratedImageV2;
}
async function fetchWebImage(ports, primaryUrl, altUrl) {
    const { MAX_MEDIA_BYTES, MEDIA_FETCH_ALLOW_PORTS, MAX_MEDIA_PIXELS } = ports;
    let fetched = null;
    let usedUrl = primaryUrl;
    let usedFallback = false;
    try {
        fetched = await safeFetchBuffer(primaryUrl, MAX_MEDIA_BYTES, {
            allowPorts: MEDIA_FETCH_ALLOW_PORTS,
        });
    }
    catch (primaryErr) {
        if (altUrl && altUrl !== primaryUrl) {
            try {
                fetched = await safeFetchBuffer(altUrl, MAX_MEDIA_BYTES, {
                    allowPorts: MEDIA_FETCH_ALLOW_PORTS,
                });
                usedUrl = altUrl;
                usedFallback = true;
            }
            catch (altErr) {
                throw new Error(`主图与兜底图均抓取失败（主图：${messageOf(primaryErr)}；兜底：${messageOf(altErr)}）`);
            }
        }
        else {
            throw primaryErr;
        }
    }
    const buf = fetched.buffer;
    const dims = getImageDimensions(buf);
    if (dims && dims.width * dims.height > MAX_MEDIA_PIXELS) {
        throw new Error(`图片像素超限（${dims.width}x${dims.height}），已拒绝发送`);
    }
    const mimeType = mimeFromBuffer(buf);
    if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(mimeType)) {
        throw new Error('抓取内容不是受支持的图片格式（PNG/JPEG/GIF/WebP）');
    }
    return { buf, usedUrl, usedFallback };
}
export function createWebSender(ports, { rememberSelfSentMessageId, resolveTurnAwareMediaDelayMs }, { checkImageBudget, sendImageOnChain }) {
    const { onManualWebImageSent, captureSendGuard, shouldAuditKey, hasKnownTokenFragment, redactKnownTokensOnly, activeSendChainStore, sendChainKey, randInt, sendChainFor, rememberSendChain, } = ports;
    async function sendWebImageV2(key, { imageUrl, fallbackUrl = '', replyToMessageId = null, atUserId = null, caption = '', inlineOnCurrentChain = false, customDelayMs = null, fromPendingRoamCover = false, } = {}) {
        if (!fromPendingRoamCover && typeof onManualWebImageSent === 'function') {
            try {
                onManualWebImageSent(key);
            }
            catch (cause) {
                fallbackChannel.publish('bridge.v2-media-and-voice-actions:fallback:sendWebImageV2.onManualWebImageSent', cause);
            }
        }
        const assertSendAllowed = captureSendGuard(key, { ai: true, explicitAllow: true });
        const primaryUrl = String(imageUrl ?? '').trim();
        const altUrl = String(fallbackUrl ?? '').trim();
        if (!/^https?:\/\//i.test(primaryUrl)) {
            throw new Error('imageUrl 必须为 http(s):// 公网图片链接');
        }
        if (altUrl && !/^https?:\/\//i.test(altUrl)) {
            throw new Error('fallbackUrl 必须为 http(s):// 公网图片链接');
        }
        const safeCaption = String(caption ?? '')
            .trim()
            .slice(0, 300);
        if (safeCaption) {
            const capGuard = evaluateReplyGuard(safeCaption, {
                shouldAudit: shouldAuditKey(key),
                hasKnownTokenFragment,
            });
            if (!capGuard.allowed) {
                throw new Error(capGuard.reason === 'token_fragment' ? '配文包含会话令牌，已阻止发送' : `配文被安全守卫拦截（${capGuard.reason}），已阻止发送`);
            }
        }
        checkImageBudget(key);
        const { buf, usedUrl, usedFallback } = await fetchWebImage(ports, primaryUrl, altUrl);
        const partsWebImg = parsePlatformKey(key);
        if (!partsWebImg)
            throw new Error(`无效会话 key: ${key}`);
        const { kind, id } = partsWebImg;
        const segments = [];
        if (replyToMessageId !== undefined && replyToMessageId !== null && String(replyToMessageId).trim() !== '') {
            const rid = String(replyToMessageId).trim();
            if (!/^-?[1-9]\d*$/.test(rid))
                throw new Error('replyToMessageId 必须是非零整数（消息 id 可能为负数）');
            segments.push({ type: 'reply', data: { id: rid } });
        }
        if (atUserId !== undefined && atUserId !== null && String(atUserId).trim() !== '') {
            const at = String(atUserId).trim();
            if (!/^\d+$/.test(at))
                throw new Error('atUserId 必须是正整数 QQ 号，且不能为 all');
            segments.push({ type: 'at', data: { qq: at } });
        }
        segments.push({ type: 'image', data: { file: 'base64://' + buf.toString('base64') } });
        if (safeCaption) {
            segments.push({
                type: 'text',
                data: { text: '\n' + escapeCqText(redactKnownTokensOnly(safeCaption)) },
            });
        }
        const action = kind === 'private' ? 'send_private_msg' : 'send_group_msg';
        const params = kind === 'private' ? { user_id: Number(id), message: segments } : { group_id: Number(id), message: segments };
        const isInlineChain = inlineOnCurrentChain === true || activeSendChainStore.getStore() === sendChainKey(key);
        const delayBeforeSendMs = Number.isFinite(Number(customDelayMs))
            ? Math.max(0, Math.round(Number(customDelayMs)))
            : isInlineChain
                ? 0
                : resolveTurnAwareMediaDelayMs(key, randInt(700, 1500));
        let data;
        if (isInlineChain) {
            if (delayBeforeSendMs > 0)
                await sleep(delayBeforeSendMs);
            assertSendAllowed();
            data = await sendImageOnChain(key, action, params);
        }
        else {
            const { promise: sendResult, resolve: sendResolve, reject: sendReject } = Promise.withResolvers();
            let sendChain = sendChainFor(key).then(async () => {
                try {
                    if (delayBeforeSendMs > 0)
                        await sleep(delayBeforeSendMs);
                    assertSendAllowed();
                    const resp = await sendImageOnChain(key, action, params);
                    sendResolve(resp);
                }
                catch (error) {
                    sendReject(error);
                }
            });
            rememberSendChain(key, sendChain);
            data = await sendResult;
        }
        rememberSelfSentMessageId(key, data?.message_id);
        return {
            messageId: data?.message_id ?? null,
            usedUrl,
            usedFallback,
            bytes: buf.length,
        };
    }
    return sendWebImageV2;
}
