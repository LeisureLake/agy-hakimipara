import { fallbackChannel } from '../runtime-error-telemetry.js';
import { sessionSendConfig } from '../send-limits.js';
import { pathToFileURL } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import { stripHiddenProactiveTags } from '../owner-proactive.js';
import { parsePlatformKey } from '../platform-key.js';
import { executeOneBotPoke, resolveGroupPokeTargetUid } from '../onebot-client.js';
import { SENSITIVE_RE } from '../sensitive.js';
import { evaluateReplyGuard } from '../v5/reply-output-guard.js';
import { DEFAULT_MAX_EXTRACT_VIDEO_BYTES, sniffVideoContainer } from '../v5/social-video-format.js';
import {} from './v5-media-contracts.js';
function readExtractedVideo(STATE_DIR, videoFilePath) {
    const rawFp = String(videoFilePath ?? '').trim();
    if (!rawFp || rawFp.includes('\0'))
        throw new Error('videoFilePath 不能为空');
    const allowedDir = path.resolve(STATE_DIR, 'media-cache', 'extracted-videos');
    const resolved = path.resolve(rawFp);
    const isInsideCache = (base, tgt) => {
        const rel = path.relative(base, tgt);
        return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
    };
    if (!isInsideCache(allowedDir, resolved) || !fs.existsSync(resolved)) {
        throw new Error('拒绝发送：视频文件不存在或不在受控提取缓存目录内');
    }
    const realPath = fs.realpathSync(resolved);
    const realAllowed = fs.existsSync(allowedDir) ? fs.realpathSync(allowedDir) : allowedDir;
    if (!isInsideCache(realAllowed, realPath)) {
        throw new Error('拒绝发送：视频真实路径超出受控提取缓存目录');
    }
    const stFile = fs.statSync(realPath);
    if (!stFile.isFile() || stFile.size <= 0)
        throw new Error('目标不是有效的非空视频文件');
    if (stFile.size > DEFAULT_MAX_EXTRACT_VIDEO_BYTES) {
        throw new Error(`提取的视频体积过大（超过 ${Math.round(DEFAULT_MAX_EXTRACT_VIDEO_BYTES / 1024 / 1024)}MB）`);
    }
    const buf = fs.readFileSync(realPath);
    if (!sniffVideoContainer(buf)) {
        throw new Error('文件内容不是受支持的视频容器格式');
    }
    return { realPath, buf };
}
export function createVideoDelivery({ STATE_DIR, activeSendChainStore, getBotForKey, redactKnownTokensOnly, shouldAuditKey, hasKnownTokenFragment, captureSendGuard, sendChainKey, sendChainFor, rememberSendChain, rememberSelfSentMessageId, }) {
    async function sendExtractedVideoV2(key, videoFilePath, options = {}) {
        const assertSendAllowed = captureSendGuard(key, { ai: options.ai !== false, explicitAllow: true });
        const { realPath, buf } = readExtractedVideo(STATE_DIR, videoFilePath);
        let safeCaption = '';
        if (typeof options.caption === 'string' && options.caption.trim()) {
            const cap = stripHiddenProactiveTags(options.caption).trim().slice(0, 300);
            const guard = evaluateReplyGuard(cap, {
                shouldAudit: typeof shouldAuditKey === 'function' ? shouldAuditKey(key) : true,
                hasKnownTokenFragment,
            });
            if (!guard.allowed || SENSITIVE_RE.test(cap)) {
                throw new Error(`安全护栏拦截：视频配文包含疑似敏感内容（${guard.reason || 'sensitive'}）`);
            }
            safeCaption = cap;
        }
        const partsVid = parsePlatformKey(key);
        if (!partsVid)
            throw new Error(`无效会话 key: ${key}`);
        const { kind, id } = partsVid;
        const action = kind === 'private' ? 'send_private_msg' : 'send_group_msg';
        const useBase64 = buf.length <= 32 * 1024 * 1024;
        const videoFileArg = useBase64 ? 'base64://' + buf.toString('base64') : pathToFileURL(realPath).href;
        const videoSegs = [{ type: 'video', data: { file: videoFileArg } }];
        const videoParams = kind === 'private' ? { user_id: Number(id), message: videoSegs } : { group_id: Number(id), message: videoSegs };
        const sendOnQueue = async () => {
            assertSendAllowed();
            let resp;
            try {
                resp = await getBotForKey(key).call(action, videoParams, { timeoutMs: 90000 });
            }
            catch (firstErr) {
                if (useBase64) {
                    const fallbackParams = kind === 'private'
                        ? {
                            user_id: Number(id),
                            message: [{ type: 'video', data: { file: pathToFileURL(realPath).href } }],
                        }
                        : {
                            group_id: Number(id),
                            message: [{ type: 'video', data: { file: pathToFileURL(realPath).href } }],
                        };
                    resp = await getBotForKey(key).call(action, fallbackParams, { timeoutMs: 90000 });
                }
                else {
                    throw firstErr;
                }
            }
            rememberSelfSentMessageId(key, resp?.message_id);
            if (safeCaption || options.replyToMessageId || options.atUserId) {
                const textSegs = [];
                if (options.replyToMessageId !== undefined && options.replyToMessageId !== null && String(options.replyToMessageId).trim() !== '') {
                    const rid = String(options.replyToMessageId).trim();
                    if (/^-?[1-9]\d*$/.test(rid))
                        textSegs.push({ type: 'reply', data: { id: rid } });
                }
                if (options.atUserId !== undefined && options.atUserId !== null && String(options.atUserId).trim() !== '') {
                    const at = String(options.atUserId).trim();
                    if (/^\d+$/.test(at))
                        textSegs.push({ type: 'at', data: { qq: at } });
                }
                if (safeCaption) {
                    textSegs.push({
                        type: 'text',
                        data: { text: (textSegs.length ? ' ' : '') + redactKnownTokensOnly(safeCaption) },
                    });
                }
                if (textSegs.some((s) => s.type === 'text')) {
                    const capParams = kind === 'private' ? { user_id: Number(id), message: textSegs } : { group_id: Number(id), message: textSegs };
                    try {
                        const capResp = await getBotForKey(key).call(action, capParams, { timeoutMs: 20000 });
                        rememberSelfSentMessageId(key, capResp?.message_id);
                    }
                    catch (cause) {
                        fallbackChannel.publish('bridge.v2-media-and-voice-actions:fallback:sendOnQueue.call', cause);
                    }
                }
            }
            return resp;
        };
        const isInlineChain = options.inlineOnCurrentChain === true || activeSendChainStore.getStore() === sendChainKey(key);
        let data;
        if (isInlineChain) {
            data = await sendOnQueue();
        }
        else {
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
            data = await sendResult;
        }
        return { messageId: data?.message_id ?? null, bytes: buf.length };
    }
    return { sendExtractedVideoV2 };
}
export function createQuickPoke({ cfg, botPermissions, getBotForKey, getSocialV2State, saveSocialV2State, isOwnerChatSessionKey, captureSendGuard, assertGroupMember, v2ToolEnabled, appendActivity, log, }) {
    async function sendFastPokeV2(key, rawTarget = '') {
        if (typeof v2ToolEnabled === 'function' && !v2ToolEnabled('sendPoke')) {
            return { ok: false, skipped: 'tool_disabled' };
        }
        const parsed = parsePlatformKey(key);
        if (!parsed)
            return { ok: false, skipped: 'unsupported_platform' };
        const { kind, id, platform } = parsed;
        const targetBot = getBotForKey(key);
        if (!targetBot)
            return { ok: false, skipped: 'bot_unavailable' };
        const isWhale4x = platform === 'wechat' && targetBot?.peerId === 'whale-wechat-4x';
        if (platform === 'wechat' && !isWhale4x) {
            return { ok: false, skipped: 'unsupported_platform' };
        }
        const st = getSocialV2State(key);
        let resolvedUid = '';
        let resolvedDisplayName = '';
        if (kind === 'group') {
            const resolved = await resolveGroupPokeTargetUid(st, rawTarget || 'auto', {
                ownerQq: cfg.ownerQQ,
                targetBot,
                groupId: id,
            });
            if (!resolved.userId && isWhale4x) {
                const lastPeer = [...(st.unread || []), ...(st.recentMessages || [])].findLast((m) => m && !m.isSelf);
                resolvedUid = String(lastPeer?.userId || id);
                resolvedDisplayName = String((rawTarget && !/^(?:auto|back|1|true)$/i.test(rawTarget) ? rawTarget : lastPeer?.sender) || '').trim();
            }
            else if (!resolved.userId) {
                return { ok: false, error: resolved.error || 'unresolved_target' };
            }
            else {
                resolvedUid = resolved.userId;
                resolvedDisplayName = resolved.displayName || '';
            }
            if (!isWhale4x && typeof assertGroupMember === 'function') {
                const memberErr = await assertGroupMember(id, resolvedUid, platform);
                if (memberErr)
                    return { ok: false, error: memberErr };
            }
            const pPoke = botPermissions.evaluate({
                action: 'sendPoke',
                actorRole: 'autonomous',
                groupId: String(id),
                sessionKey: key,
                commit: true,
            });
            if (!pPoke.allowed)
                return { ok: false, error: pPoke.reason };
        }
        else {
            resolvedUid = String(id);
        }
        const assertSendAllowed = captureSendGuard(key, { ai: true, explicitAllow: true });
        const sendCfg = sessionSendConfig(cfg, key, isOwnerChatSessionKey);
        const now = Date.now();
        const maxPerMinute = Number(sendCfg.maxSendPerMinute) || 0;
        const maxPerHour = Number(sendCfg.maxSendPerHour) || 0;
        const recentMinute = (st.sendTimes || []).filter((t) => now - t < 60000).length;
        const recentHour = (st.sendTimes || []).filter((t) => now - t < 3600000).length;
        if ((maxPerMinute > 0 && recentMinute + 1 > maxPerMinute) || (maxPerHour > 0 && recentHour + 1 > maxPerHour)) {
            return { ok: false, error: 'rate_limited' };
        }
        st.sendTimes.push(now);
        if (st.sendTimes.length > 500)
            st.sendTimes = st.sendTimes.slice(-500);
        try {
            assertSendAllowed();
            const pokeRes = await executeOneBotPoke(targetBot, { kind, groupId: id, userId: resolvedUid });
            st.lastActionAt = now;
            st.lastAiReplyAt = now;
            st.wakeConfig.noActionCount = 0;
            const targetLabel = resolvedDisplayName ? `${resolvedDisplayName}(${resolvedUid})` : resolvedUid;
            const pokeText = kind === 'group' ? `[拍一拍] 我拍了拍 ${targetLabel}` : '[拍一拍] 我拍了拍你';
            st.recentMessages.push({
                messageId: null,
                sender: '我',
                text: pokeText,
                plain: pokeText,
                tail: pokeText,
                kind: 'poke',
                quoteTargetIsSelf: false,
                isOwner: false,
                ownerLabel: '',
                isSelf: true,
                media: [],
                hasMedia: false,
                forwardIds: [],
                hasForward: false,
                poke: {
                    targetId: resolvedUid,
                    targetIsSelf: false,
                    groupId: kind === 'group' ? String(id) : null,
                },
                time: Date.now(),
            });
            const recentLimit = Number(cfg.socialV2?.context?.recentLimit) || 100;
            if (st.recentMessages.length > recentLimit)
                st.recentMessages.splice(0, st.recentMessages.length - recentLimit);
            saveSocialV2State({ key });
            const targetSuffix = kind === 'group' ? ' -> ' + targetLabel : '';
            log(`[reserved2] ⚡ 极速标签拍一拍 ${key}${targetSuffix} (${pokeRes.actionUsed})`);
            appendActivity(`${key} [reserved2] 极速拍一拍${targetSuffix}`);
            return { ok: true, targetUserId: resolvedUid, actionUsed: pokeRes.actionUsed };
        }
        catch (err) {
            const idx = st.sendTimes.indexOf(now);
            if (idx >= 0)
                st.sendTimes.splice(idx, 1);
            throw err;
        }
    }
    return { sendFastPokeV2 };
}
