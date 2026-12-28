import { pathToFileURL } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import { stripHiddenProactiveTags } from '../owner-proactive.js';
import { parsePlatformKey } from '../platform-key.js';
import { SENSITIVE_RE } from '../sensitive.js';
import { evaluateReplyGuard } from '../v2-hybrid-speedup.js';
import { DEFAULT_MAX_EXTRACT_VIDEO_BYTES, sniffVideoContainer } from '../v5/social-video-format.js';
import { messageOf, errorProperties, } from './v5-media-contracts.js';
const BILI_NATIVE_CACHE_FILE_RE = /^bili_[0-9a-f]{16}\.mp4$/i;
function makeForwardNode(uin, name, content) {
    return {
        type: 'node',
        data: {
            user_id: uin,
            uin,
            nickname: name,
            name,
            content,
        },
    };
}
function splitDigestSummaryChunks(summary, maxChars = 900) {
    const raw = String(summary ?? '').trim();
    if (!raw)
        return [];
    const limit = Math.max(200, Math.min(1200, Number(maxChars) || 900));
    const paragraphs = raw
        .split(/\n{2,}/)
        .map((p) => p.trim())
        .filter(Boolean);
    const chunks = [];
    let buf = '';
    for (const para of paragraphs) {
        if (!buf) {
            if (para.length <= limit) {
                buf = para;
            }
            else {
                for (let i = 0; i < para.length; i += limit) {
                    chunks.push(para.slice(i, i + limit));
                }
            }
        }
        else if (buf.length + 2 + para.length <= limit) {
            buf += `\n\n${para}`;
        }
        else {
            chunks.push(buf);
            if (para.length <= limit) {
                buf = para;
            }
            else {
                buf = '';
                for (let i = 0; i < para.length; i += limit) {
                    chunks.push(para.slice(i, i + limit));
                }
            }
        }
    }
    if (buf)
        chunks.push(buf);
    return chunks.length ? chunks : [raw.slice(0, limit)];
}
/**
 * 构建 B 站省流打包合并转发 OneBot v11 node 列表（纯函数，便于单测）。
 */
export function buildBiliDigestForwardNodes({ url = '', title = '', author = '', durationText = '', summary = '', selfUserId = '10000', selfNickname = '哈基米', videoFileArg = '', } = {}) {
    const uin = String(selfUserId || '10000').replace(/\D/g, '') || '10000';
    const name = String(selfNickname || '哈基米')
        .trim()
        .slice(0, 32) || '哈基米';
    const cleanTitle = String(title || '')
        .trim()
        .slice(0, 120);
    const cleanAuthor = String(author || '')
        .trim()
        .slice(0, 48);
    const cleanDuration = String(durationText || '')
        .trim()
        .slice(0, 24);
    const cleanUrl = String(url || '').trim();
    const headerLines = [];
    if (cleanTitle) {
        headerLines.push(`📺 ${cleanTitle}${cleanDuration ? `（${cleanDuration}）` : ''}`);
    }
    else if (cleanDuration) {
        headerLines.push(`📺 B 站视频（${cleanDuration}）`);
    }
    else {
        headerLines.push('📺 B 站视频');
    }
    if (cleanAuthor)
        headerLines.push(`UP主：${cleanAuthor}`);
    if (cleanUrl)
        headerLines.push(`链接：${cleanUrl}`);
    const nodes = [makeForwardNode(uin, name, [{ type: 'text', data: { text: headerLines.join('\n') } }])];
    const chunks = splitDigestSummaryChunks(summary, 900);
    chunks.forEach((chunk, idx) => {
        const prefix = idx === 0 ? '📝 省流总结\n' : `📝 省流总结（续 ${idx + 1}）\n`;
        nodes.push(makeForwardNode(uin, name, [{ type: 'text', data: { text: `${prefix}${chunk}` } }]));
    });
    if (videoFileArg) {
        nodes.push(makeForwardNode(uin, name, [{ type: 'video', data: { file: String(videoFileArg) } }]));
    }
    return nodes;
}
const makePreSendError = (msg) => {
    const err = new Error(msg);
    err._notSentOverWs = true;
    return err;
};
function validateDigestText(ports, key, options, videoOnly) {
    const { shouldAuditKey, hasKnownTokenFragment, redactKnownTokensOnly } = ports;
    const shouldAudit = typeof shouldAuditKey === 'function' ? shouldAuditKey(key) : true;
    const assertTextSafe = (val, label) => {
        const s = String(val ?? '');
        if (!s)
            return;
        const g = evaluateReplyGuard(s, { shouldAudit, hasKnownTokenFragment });
        if (!g.allowed || (shouldAudit && SENSITIVE_RE.test(s))) {
            throw makePreSendError(`安全护栏拦截：${label}包含疑似敏感内容（${g.reason || 'sensitive'}）`);
        }
    };
    const rawSummary = stripHiddenProactiveTags(String(options.summary ?? ''))
        .trim()
        .slice(0, 2400);
    if (!videoOnly && !rawSummary)
        throw makePreSendError('summary 不能为空');
    const rawTitle = stripHiddenProactiveTags(String(options.title ?? ''))
        .trim()
        .slice(0, 120);
    const rawAuthor = stripHiddenProactiveTags(String(options.author ?? ''))
        .trim()
        .slice(0, 48);
    const rawDuration = stripHiddenProactiveTags(String(options.durationText ?? ''))
        .trim()
        .slice(0, 24);
    const rawUrl = String(options.url ?? '').trim();
    if (!videoOnly) {
        assertTextSafe(rawSummary, '省流总结');
        assertTextSafe(rawTitle, '视频标题');
        assertTextSafe(rawAuthor, '视频作者');
        assertTextSafe(rawDuration, '视频时长');
        assertTextSafe(rawUrl, '视频链接');
    }
    const safeSummary = redactKnownTokensOnly(rawSummary);
    const safeTitle = redactKnownTokensOnly(rawTitle);
    const safeAuthor = redactKnownTokensOnly(rawAuthor);
    const safeDuration = redactKnownTokensOnly(rawDuration);
    const safeUrl = redactKnownTokensOnly(rawUrl);
    return { safeUrl, safeTitle, safeAuthor, safeDuration, safeSummary, assertTextSafe };
}
function readDigestVideo({ STATE_DIR }, options, videoOnly) {
    let validatedVideo = null;
    if (options.videoFilePath && (options.includeVideo !== false || videoOnly)) {
        const rawFp = String(options.videoFilePath).trim();
        if (!rawFp || rawFp.includes('\0')) {
            throw makePreSendError('拒绝发送：videoFilePath 无效');
        }
        const mediaCacheDir = path.resolve(STATE_DIR, 'media-cache');
        const extractedDir = path.resolve(mediaCacheDir, 'extracted-videos');
        const resolved = path.resolve(rawFp);
        const isInsideDir = (base, tgt) => {
            const rel = path.relative(base, tgt);
            return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
        };
        const isDirectBiliCache = (base, tgt) => {
            const rel = path.relative(base, tgt);
            return Boolean(rel) && !rel.includes(path.sep) && !rel.includes('/') && BILI_NATIVE_CACHE_FILE_RE.test(rel);
        };
        const pathOk = isInsideDir(extractedDir, resolved) || isDirectBiliCache(mediaCacheDir, resolved);
        if (!pathOk || !fs.existsSync(resolved)) {
            throw makePreSendError('拒绝发送：视频文件不存在或不在受控缓存目录内');
        }
        const realPath = fs.realpathSync(resolved);
        const realMediaCache = fs.existsSync(mediaCacheDir) ? fs.realpathSync(mediaCacheDir) : mediaCacheDir;
        const realExtracted = fs.existsSync(extractedDir) ? fs.realpathSync(extractedDir) : extractedDir;
        if (!(isInsideDir(realExtracted, realPath) || isDirectBiliCache(realMediaCache, realPath))) {
            throw makePreSendError('拒绝发送：视频真实路径超出受控缓存目录');
        }
        const stFile = fs.statSync(realPath);
        if (!stFile.isFile() || stFile.size <= 0) {
            throw makePreSendError('目标不是有效的非空视频文件');
        }
        if (stFile.size > DEFAULT_MAX_EXTRACT_VIDEO_BYTES) {
            throw makePreSendError(`视频体积过大（超过 ${Math.round(DEFAULT_MAX_EXTRACT_VIDEO_BYTES / 1024 / 1024)}MB）`);
        }
        const buf = fs.readFileSync(realPath);
        if (!sniffVideoContainer(buf)) {
            throw makePreSendError('文件内容不是受支持的视频容器格式');
        }
        validatedVideo = { realPath, buf, bytes: buf.length };
    }
    if (videoOnly && !validatedVideo) {
        throw makePreSendError('videoOnly 补发模式必须提供受控缓存目录内的有效视频文件');
    }
    return validatedVideo;
}
function createDigestTransport({ rememberSelfSentMessageId }, key, id, isPrivate, cleanAtUserId, cleanReplyId, assertSendAllowed) {
    const forwardAction = isPrivate ? 'send_private_forward_msg' : 'send_group_forward_msg';
    const msgAction = isPrivate ? 'send_private_msg' : 'send_group_msg';
    const targetParam = isPrivate ? { user_id: Number(id) } : { group_id: Number(id) };
    const indeterminateCodes = new Set([
        'ONEBOT_RECONFIGURED',
        'ONEBOT_RESET',
        'ONEBOT_CLOSED',
        'ETIMEDOUT',
        'ABORT_ERR',
        'ECONNRESET',
        'EPIPE',
        'UND_ERR_SOCKET',
    ]);
    const indeterminateMsgRe = /(?:超时|timeout|timed?\s*out|ETIMEDOUT|AbortError|ONEBOT_RECONFIGURED|ONEBOT_RESET|ONEBOT_CLOSED|WebSocket\s*已断开|连接已关闭|连接断开|已断开|socket\s*hang\s*up|ECONNRESET|EPIPE|broken\s*pipe)/i;
    const isIndeterminateDeliveryError = (error) => {
        const err = errorProperties(error);
        if (!err || typeof err !== 'object')
            return false;
        if (err._notSentOverWs === true)
            return false;
        const code = String(err.code || '').trim();
        if (indeterminateCodes.has(code))
            return true;
        return indeterminateMsgRe.test(String(err.message ?? ''));
    };
    const sendAnchorIfNeeded = async (targetBot) => {
        if (!cleanReplyId && !cleanAtUserId)
            return {};
        const anchorSegs = [];
        if (cleanReplyId)
            anchorSegs.push({ type: 'reply', data: { id: cleanReplyId } });
        if (cleanAtUserId)
            anchorSegs.push({ type: 'at', data: { qq: cleanAtUserId } });
        anchorSegs.push({ type: 'text', data: { text: `${cleanAtUserId ? ' ' : ''}📺 省流打包见上` } });
        try {
            assertSendAllowed();
            const anchorResp = await targetBot.call(msgAction, { ...targetParam, message: anchorSegs }, { timeoutMs: 20000 });
            rememberSelfSentMessageId(key, anchorResp?.message_id);
            return { anchorMessageId: anchorResp?.message_id ?? null };
        }
        catch (anchorErr) {
            return { anchorError: String(messageOf(anchorErr)).slice(0, 120) };
        }
    };
    const sendStandaloneVideo = async (targetBot, primaryArg, fileUrlArg, useBase64) => {
        assertSendAllowed();
        try {
            return await targetBot.call(msgAction, { ...targetParam, message: [{ type: 'video', data: { file: primaryArg } }] }, { timeoutMs: 90000 });
        }
        catch (vidErr) {
            if (isIndeterminateDeliveryError(vidErr) || !useBase64)
                throw vidErr;
            assertSendAllowed();
            return await targetBot.call(msgAction, { ...targetParam, message: [{ type: 'video', data: { file: fileUrlArg } }] }, { timeoutMs: 90000 });
        }
    };
    return { forwardAction, targetParam, sendAnchorIfNeeded, sendStandaloneVideo, isIndeterminateDeliveryError };
}
function createDigestDispatch({ getBotForKey }, { rememberSelfSentMessageId }, { forwardAction, targetParam, sendAnchorIfNeeded, sendStandaloneVideo, isIndeterminateDeliveryError }, { key, videoOnly, assertSendAllowed, validatedVideo, baseNodeOpts, textNodes }) {
    const sendOnQueue = async () => {
        assertSendAllowed();
        const targetBot = getBotForKey(key);
        if (videoOnly && validatedVideo) {
            const useBase64 = validatedVideo.buf.length <= 32 * 1024 * 1024;
            const base64Arg = useBase64 ? 'base64://' + validatedVideo.buf.toString('base64') : '';
            const fileUrlArg = pathToFileURL(validatedVideo.realPath).href;
            const primaryArg = useBase64 ? base64Arg : fileUrlArg;
            const vidResp = await sendStandaloneVideo(targetBot, primaryArg, fileUrlArg, useBase64);
            rememberSelfSentMessageId(key, vidResp?.message_id);
            const anchorMeta = await sendAnchorIfNeeded(targetBot);
            return {
                messageId: vidResp?.message_id ?? null,
                videoMessageId: vidResp?.message_id ?? null,
                mode: 'video_only_recovery',
                videoIncluded: true,
                videoEmbeddedInForward: false,
                bytes: validatedVideo.bytes,
                ...anchorMeta,
            };
        }
        if (!validatedVideo) {
            assertSendAllowed();
            const resp = await targetBot.call(forwardAction, { ...targetParam, messages: textNodes }, { timeoutMs: 30000 });
            rememberSelfSentMessageId(key, resp?.message_id);
            const anchorMeta = await sendAnchorIfNeeded(targetBot);
            return {
                messageId: resp?.message_id ?? null,
                mode: 'forward_text_only',
                videoIncluded: false,
                videoEmbeddedInForward: false,
                bytes: 0,
                ...anchorMeta,
            };
        }
        const useBase64 = validatedVideo.buf.length <= 32 * 1024 * 1024;
        const base64Arg = useBase64 ? 'base64://' + validatedVideo.buf.toString('base64') : '';
        const fileUrlArg = pathToFileURL(validatedVideo.realPath).href;
        const primaryArg = useBase64 ? base64Arg : fileUrlArg;
        try {
            assertSendAllowed();
            const primaryNodes = buildBiliDigestForwardNodes({ ...baseNodeOpts, videoFileArg: primaryArg });
            const resp = await targetBot.call(forwardAction, { ...targetParam, messages: primaryNodes }, { timeoutMs: 90000 });
            rememberSelfSentMessageId(key, resp?.message_id);
            const anchorMeta = await sendAnchorIfNeeded(targetBot);
            return {
                messageId: resp?.message_id ?? null,
                mode: 'forward_with_video',
                videoIncluded: true,
                videoEmbeddedInForward: true,
                bytes: validatedVideo.bytes,
                ...anchorMeta,
            };
        }
        catch (firstErr) {
            if (isIndeterminateDeliveryError(firstErr))
                throw firstErr;
            if (useBase64) {
                try {
                    assertSendAllowed();
                    const retryNodes = buildBiliDigestForwardNodes({ ...baseNodeOpts, videoFileArg: fileUrlArg });
                    const resp = await targetBot.call(forwardAction, { ...targetParam, messages: retryNodes }, { timeoutMs: 90000 });
                    rememberSelfSentMessageId(key, resp?.message_id);
                    const anchorMeta = await sendAnchorIfNeeded(targetBot);
                    return {
                        messageId: resp?.message_id ?? null,
                        mode: 'forward_with_video',
                        videoIncluded: true,
                        videoEmbeddedInForward: true,
                        bytes: validatedVideo.bytes,
                        ...anchorMeta,
                    };
                }
                catch (retryErr) {
                    if (isIndeterminateDeliveryError(retryErr))
                        throw retryErr;
                }
            }
        }
        // 协议端明确不支持合并转发内嵌 video 节点：重检发送守卫后降级为「文字合并转发 + 单独补发 MP4 视频」
        assertSendAllowed();
        const fwdResp = await targetBot.call(forwardAction, { ...targetParam, messages: textNodes }, { timeoutMs: 30000 });
        rememberSelfSentMessageId(key, fwdResp?.message_id);
        const anchorMeta = await sendAnchorIfNeeded(targetBot);
        try {
            const vidResp = await sendStandaloneVideo(targetBot, primaryArg, fileUrlArg, useBase64);
            rememberSelfSentMessageId(key, vidResp?.message_id);
            return {
                messageId: fwdResp?.message_id ?? null,
                videoMessageId: vidResp?.message_id ?? null,
                mode: 'forward_plus_video',
                videoIncluded: true,
                videoEmbeddedInForward: false,
                bytes: validatedVideo.bytes,
                ...anchorMeta,
            };
        }
        catch (finalVidErr) {
            const ambiguous = isIndeterminateDeliveryError(finalVidErr);
            return {
                messageId: fwdResp?.message_id ?? null,
                videoMessageId: null,
                mode: 'forward_text_only',
                partialSuccess: true,
                canRetryVideoOnly: !ambiguous,
                videoIncluded: false,
                videoEmbeddedInForward: false,
                videoDeliveryAmbiguous: ambiguous,
                videoError: String(messageOf(finalVidErr)).slice(0, 180),
                bytes: 0,
                ...anchorMeta,
            };
        }
    };
    return sendOnQueue;
}
function dispatchOnChain(ports, key, options, sendOnQueue) {
    const { activeSendChainStore, sendChainKey, sendChainFor, rememberSendChain } = ports;
    const isInlineChain = options.inlineOnCurrentChain === true || activeSendChainStore.getStore() === sendChainKey(key);
    if (isInlineChain) {
        return sendOnQueue();
    }
    const { promise: sendResult, resolve: sendResolve, reject: sendReject } = Promise.withResolvers();
    const sendChain = sendChainFor(key).then(async () => {
        try {
            sendResolve(await sendOnQueue());
        }
        catch (err) {
            sendReject(err);
        }
    });
    rememberSendChain(key, sendChain);
    return sendResult;
}
export function createDigestSender(ports, session) {
    const { captureSendGuard, botPermissions, assertGroupMember, getSocialV2State, getSelfUserId, getSelfDisplayName } = ports;
    async function sendBiliDigestForwardV2(key, options = {}) {
        const localGuard = captureSendGuard(key, { ai: options.ai !== false, explicitAllow: true });
        const assertSendAllowed = () => {
            if (typeof options.sendGuard === 'function')
                options.sendGuard();
            localGuard();
        };
        const parts = parsePlatformKey(key);
        if (!parts)
            throw makePreSendError(`无效会话 key: ${key}`);
        const { kind, id } = parts;
        const isPrivate = kind === 'private';
        const videoOnly = options.videoOnly === true;
        let cleanAtUserId = '';
        if (options.atUserId !== undefined && options.atUserId !== null && String(options.atUserId).trim() !== '') {
            if (isPrivate)
                throw makePreSendError('私聊不支持 atUserId 点名');
            cleanAtUserId = String(options.atUserId).trim();
            if (!/^[1-9]\d{3,19}$/.test(cleanAtUserId)) {
                throw makePreSendError('atUserId 必须是有效的正整数 QQ 号，且不能为 all');
            }
            if (!options.atPermissionChecked && botPermissions?.evaluate) {
                const pAtPre = botPermissions.evaluate({
                    action: 'atMention',
                    actorRole: 'autonomous',
                    groupId: String(id),
                    sessionKey: key,
                    atCount: 1,
                    commit: false,
                });
                if (!pAtPre.allowed)
                    throw makePreSendError(pAtPre.reason || '当前群聊不允许 @ 提及群成员');
            }
            if (!options.atMemberChecked && typeof assertGroupMember === 'function') {
                const memberErr = await assertGroupMember(id, cleanAtUserId, 'qq');
                if (memberErr) {
                    throw makePreSendError(typeof memberErr === 'string' ? memberErr : '目标成员不在当前群聊内');
                }
            }
        }
        let cleanReplyId = '';
        if (options.replyToMessageId !== undefined && options.replyToMessageId !== null && String(options.replyToMessageId).trim() !== '') {
            cleanReplyId = String(options.replyToMessageId).trim();
            if (!/^-?[1-9]\d*$/.test(cleanReplyId)) {
                throw makePreSendError('replyToMessageId 必须是非零整数（消息 id 可能为负数）');
            }
            if (!options.replyVerified) {
                const st = typeof getSocialV2State === 'function' ? getSocialV2State(key) : null;
                const pool = [...(st?.unread || []), ...(st?.recentMessages || [])].filter(Boolean);
                if (pool.length > 0) {
                    const hit = pool.find((m) => String(m?.messageId ?? '') === cleanReplyId || String(m?.seq ?? '') === cleanReplyId);
                    if (!hit) {
                        throw makePreSendError('找不到要引用的当前会话消息（replyToMessageId 不属于当前会话）');
                    }
                    if (hit.messageId !== undefined && hit.messageId !== null && /^-?[1-9]\d*$/.test(String(hit.messageId).trim())) {
                        cleanReplyId = String(hit.messageId).trim();
                    }
                }
            }
        }
        const { safeUrl, safeTitle, safeAuthor, safeDuration, safeSummary, assertTextSafe } = validateDigestText(ports, key, options, videoOnly);
        const validatedVideo = readDigestVideo(ports, options, videoOnly);
        const selfUid = (typeof getSelfUserId === 'function' ? getSelfUserId() : '') || '10000';
        const selfName = (typeof getSelfDisplayName === 'function' ? getSelfDisplayName() : '') || '哈基米';
        const baseNodeOpts = {
            url: safeUrl,
            title: safeTitle,
            author: safeAuthor,
            durationText: safeDuration,
            summary: safeSummary,
            selfUserId: selfUid,
            selfNickname: selfName,
        };
        const textNodes = videoOnly ? [] : buildBiliDigestForwardNodes(baseNodeOpts);
        if (!videoOnly) {
            const combinedOutText = textNodes
                .flatMap((n) => (Array.isArray(n?.data?.content) ? n.data.content : []))
                .filter((seg) => seg?.type === 'text')
                .map((seg) => String(seg?.data?.text ?? ''))
                .join('\n');
            assertTextSafe(combinedOutText, '合并转发完整文本');
        }
        if (cleanAtUserId && !options.atPermissionChecked && botPermissions?.evaluate) {
            const pAtCommit = botPermissions.evaluate({
                action: 'atMention',
                actorRole: 'autonomous',
                groupId: String(id),
                sessionKey: key,
                atCount: 1,
                commit: true,
            });
            if (!pAtCommit.allowed)
                throw makePreSendError(pAtCommit.reason || '当前群聊不允许 @ 提及群成员');
        }
        const transport = createDigestTransport(session, key, id, isPrivate, cleanAtUserId, cleanReplyId, assertSendAllowed);
        const sendOnQueue = createDigestDispatch(ports, session, transport, {
            key,
            videoOnly,
            assertSendAllowed,
            validatedVideo,
            baseNodeOpts,
            textNodes,
        });
        return dispatchOnChain(ports, key, options, sendOnQueue);
    }
    return sendBiliDigestForwardV2;
}
