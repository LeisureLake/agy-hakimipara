import { fallbackChannel } from '../runtime-error-telemetry.js';
import { pathToFileURL } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import { parsePlatformKey } from '../platform-key.js';
import { compressImageForSticker } from '../media-normalize.js';
import { stickerForScope, markStickerUsed } from '../sticker-lib.js';
import { shouldAttachSelfRefForMessage } from '../ref-image-lib.js';
import { extractRoleMetadata } from '../role-card.js';
import { sleep } from './bootstrap-fs-and-lock.js';
import { messageOf, } from './v5-media-contracts.js';
function createStickerCache(ports) {
    const { cfg, saveStickerStoreSafe, readStickerImageBuffer } = ports;
    const stickerBase64Lru = new Map();
    const localFileUriRejectedPeers = new Set();
    function detectExplicitLoopbackBotPeer(targetBot) {
        if (!targetBot || typeof targetBot !== 'object')
            return '';
        if (targetBot.isLoopbackPeer === true)
            return String(targetBot.peerId || 'loopback:explicit');
        const addrCandidates = [targetBot.httpUrl, targetBot.wsUrl, targetBot.remoteAddress, targetBot._activePeerAddress].filter((x) => typeof x === 'string' && !!x.trim());
        for (const raw of addrCandidates) {
            const s = raw.trim();
            if (/^(?:127\.0\.0\.1|::1|::ffff:127\.0\.0\.1|localhost)$/i.test(s))
                return s.toLowerCase();
            try {
                const u = new URL(s);
                const h = String(u.hostname || '')
                    .replace(/^\[|\]$/g, '')
                    .toLowerCase();
                if (h === '127.0.0.1' || h === 'localhost' || h === '::1')
                    return `${u.protocol}//${u.host}`;
            }
            catch (cause) {
                fallbackChannel.publish('bridge.v2-media-and-voice-actions:lookup:detectExplicitLoopbackBotPeer.URL', cause);
            }
        }
        return '';
    }
    function resolveLocalStickerFileUri(targetBot, entry, options = {}) {
        if (cfg?.socialV2?.fastPath?.localMediaFileUri === false)
            return null;
        if (options?.preferLocalFileUri === false)
            return null;
        const localPath = typeof entry?.localPath === 'string' ? entry.localPath.trim() : '';
        if (!localPath || !path.isAbsolute(localPath))
            return null;
        const peerKey = detectExplicitLoopbackBotPeer(targetBot);
        if (!peerKey || localFileUriRejectedPeers.has(peerKey))
            return null;
        try {
            const st = fs.statSync(localPath);
            if (!st.isFile() || st.size <= 0)
                return null;
            return { fileUri: pathToFileURL(localPath).href, peerKey };
        }
        catch {
            return null;
        }
    }
    const MAX_STICKER_B64_CACHE = 48;
    let stickerSaveDebounceTimer = null;
    function scheduleSaveStickerStoreDeferred() {
        if (stickerSaveDebounceTimer)
            return;
        stickerSaveDebounceTimer = setTimeout(() => {
            stickerSaveDebounceTimer = null;
            try {
                saveStickerStoreSafe();
            }
            catch (cause) {
                fallbackChannel.publish('bridge.v2-media-and-voice-actions:write:scheduleSaveStickerStoreDeferred.saveStickerStoreSafe', cause);
            }
        }, 350);
        stickerSaveDebounceTimer.unref?.();
    }
    async function encodeSticker(entry) {
        const cacheKey = `${entry.id || ''}::${entry.url || ''}::${entry.localPath || ''}`;
        let b64 = stickerBase64Lru.get(cacheKey) || '';
        if (b64) {
            stickerBase64Lru.delete(cacheKey);
            stickerBase64Lru.set(cacheKey, b64);
            return b64;
        }
        let image;
        try {
            image = await readStickerImageBuffer(entry);
        }
        catch (error) {
            throw new Error(`表情 ${entry.id} 的图片读取失败：${messageOf(error)}`);
        }
        b64 = 'base64://' + image.buffer.toString('base64');
        if (b64.length <= 2_800_000) {
            stickerBase64Lru.set(cacheKey, b64);
            while (stickerBase64Lru.size > MAX_STICKER_B64_CACHE) {
                const oldest = stickerBase64Lru.keys().next().value;
                if (oldest === undefined)
                    break;
                stickerBase64Lru.delete(oldest);
            }
        }
        return b64;
    }
    return { resolveLocalStickerFileUri, localFileUriRejectedPeers, scheduleSaveStickerStoreDeferred, encodeSticker };
}
function stickerSegments(key, kind, id, options, botPermissions) {
    if (kind === 'group') {
        const perm = botPermissions.evaluate({
            action: 'sendSticker',
            actorRole: 'autonomous',
            groupId: id,
            sessionKey: key,
            commit: true,
        });
        if (!perm.allowed)
            throw new Error(perm.reason || '权限矩阵禁止发送表情');
    }
    const segments = [];
    const replyToMessageId = options.replyToMessageId;
    const atUserId = options.atUserId;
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
    return segments;
}
export function createStickerSender(ports, { resolveTurnAwareMediaDelayMs, rememberSelfSentMessageId }) {
    const { captureSendGuard, getStickerImageData, botPermissions, getBotForKey, activeSendChainStore, sendChainKey, randInt, sendChainFor, rememberSendChain, getStickerEntries, setStickerEntries, cfg, } = ports;
    let stickerEntries = [];
    const { resolveLocalStickerFileUri, localFileUriRejectedPeers, scheduleSaveStickerStoreDeferred, encodeSticker } = createStickerCache(ports);
    async function sendStickerV2(key, stickerRef, options = {}) {
        const assertSendAllowed = captureSendGuard(key, { ai: true, explicitAllow: true });
        const entry = await getStickerImageData(stickerRef, key);
        const url = entry.url;
        if (!url)
            throw new Error(`表情 ${entry.id} 没有可发送的图片地址`);
        const partsSticker = parsePlatformKey(key);
        if (!partsSticker)
            throw new Error(`无效会话 key: ${key}`);
        const { kind, id } = partsSticker;
        const segments = stickerSegments(key, kind, id, options, botPermissions);
        const targetBotForSticker = getBotForKey(key);
        const localFastUri = resolveLocalStickerFileUri(targetBotForSticker, entry, options);
        let encodedFile = localFastUri ? localFastUri.fileUri : await encodeSticker(entry);
        const imageSegData = {
            file: encodedFile,
            sub_type: 1,
            subType: 1,
            summary: '[动画表情]',
        };
        segments.push({ type: 'image', data: imageSegData });
        const action = kind === 'private' ? 'send_private_msg' : 'send_group_msg';
        const buildParams = () => (kind === 'private' ? { user_id: Number(id), message: segments } : { group_id: Number(id), message: segments });
        const callBotWithLocalUriFallback = async () => {
            const botInst = getBotForKey(key);
            try {
                return await botInst.call(action, buildParams(), { timeoutMs: 20000 });
            }
            catch (err) {
                if (!localFastUri)
                    throw err;
                localFileUriRejectedPeers.add(localFastUri.peerKey);
                imageSegData.file = await encodeSticker(entry);
                return await botInst.call(action, buildParams(), { timeoutMs: 20000 });
            }
        };
        const isInlineChain = options?.inlineOnCurrentChain === true || activeSendChainStore.getStore() === sendChainKey(key);
        const delayBeforeSendMs = Number.isFinite(Number(options?.customDelayMs))
            ? Math.max(0, Math.round(Number(options.customDelayMs)))
            : isInlineChain
                ? 0
                : resolveTurnAwareMediaDelayMs(key, randInt(800, 2000));
        let data;
        if (isInlineChain) {
            if (delayBeforeSendMs > 0)
                await sleep(delayBeforeSendMs);
            assertSendAllowed();
            data = await callBotWithLocalUriFallback();
        }
        else {
            const { promise: sendResult, resolve: sendResolve, reject: sendReject } = Promise.withResolvers();
            let sendChain = sendChainFor(key).then(async () => {
                try {
                    if (delayBeforeSendMs > 0)
                        await sleep(delayBeforeSendMs);
                    assertSendAllowed();
                    const resp = await callBotWithLocalUriFallback();
                    sendResolve(resp);
                }
                catch (error) {
                    sendReject(error);
                }
            });
            rememberSendChain(key, sendChain);
            data = await sendResult;
        }
        const curEntries = typeof getStickerEntries === 'function' ? getStickerEntries() : stickerEntries;
        const updated = markStickerUsed(curEntries, entry.id, 'sticker');
        if (typeof setStickerEntries === 'function')
            setStickerEntries(updated.entries);
        else
            stickerEntries = updated.entries;
        scheduleSaveStickerStoreDeferred();
        rememberSelfSentMessageId(key, data?.message_id);
        return {
            entry: stickerForScope(updated.entry, key, {
                shareCollectedAcrossGroups: cfg.socialV2?.sticker?.collect?.shareAcrossGroups === true,
            }),
            messageId: data?.message_id ?? null,
        };
    }
    return sendStickerV2;
}
function createRoleAvatarResolver(ports) {
    const { STATE_DIR, ROOT, canonicalV2Key, refImageStore, resolveSessionRole, CODE_ROOT } = ports;
    let roleJsonStatCache = {
        filePath: '',
        mtimeMs: -1,
        size: -1,
        parsed: null,
    };
    const roleAvatarMetaCache = new Map();
    function readRoleStateJsonCached() {
        const roleJsonFp = path.join(STATE_DIR, 'role.json');
        try {
            const st = fs.statSync(roleJsonFp);
            if (roleJsonStatCache.filePath === roleJsonFp && roleJsonStatCache.mtimeMs === st.mtimeMs && roleJsonStatCache.size === st.size) {
                return roleJsonStatCache.parsed;
            }
            const parsed = JSON.parse(fs.readFileSync(roleJsonFp, 'utf8'));
            roleJsonStatCache = { filePath: roleJsonFp, mtimeMs: st.mtimeMs, size: st.size, parsed };
            return parsed;
        }
        catch {
            roleJsonStatCache = { filePath: '', mtimeMs: -1, size: -1, parsed: null };
            return null;
        }
    }
    function resolveRoleBoundRasterAvatar(roleName) {
        const rn = String(roleName || '').trim();
        if (!rn || rn.includes('..') || rn.includes('/') || rn.includes('\\'))
            return '';
        try {
            const roleFp = path.join(ROOT, 'roles', `${rn}.md`);
            const st = fs.statSync(roleFp);
            const cached = roleAvatarMetaCache.get(roleFp);
            let avatarRel = '';
            if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
                avatarRel = cached.avatar;
            }
            else {
                const meta = extractRoleMetadata(fs.readFileSync(roleFp, 'utf8'), rn);
                avatarRel = String(meta?.avatar || '');
                roleAvatarMetaCache.set(roleFp, { mtimeMs: st.mtimeMs, size: st.size, avatar: avatarRel });
                if (roleAvatarMetaCache.size > 64) {
                    const oldest = roleAvatarMetaCache.keys().next().value;
                    if (oldest)
                        roleAvatarMetaCache.delete(oldest);
                }
            }
            if (!avatarRel || !/\.(?:png|jpe?g|webp)$/i.test(avatarRel))
                return '';
            const baseDir = path.resolve(STATE_DIR, 'role-avatars');
            const avFp = path.resolve(baseDir, avatarRel);
            if (avFp.startsWith(baseDir + path.sep) && fs.existsSync(avFp))
                return avFp;
        }
        catch (cause) {
            fallbackChannel.publish('bridge.v2-media-and-voice-actions:write:resolveRoleBoundRasterAvatar.delete', cause);
        }
        return '';
    }
    function resolveSelfAvatarPath(sessionKey = '') {
        const ck = sessionKey && typeof canonicalV2Key === 'function' ? canonicalV2Key(sessionKey) : String(sessionKey || '').trim();
        if (ck) {
            const rsRaw = readRoleStateJsonCached();
            const ovRole = rsRaw?.overrides?.[ck];
            if (ovRole) {
                const ovAvatar = resolveRoleBoundRasterAvatar(ovRole);
                if (ovAvatar)
                    return ovAvatar;
            }
        }
        const customSelf = refImageStore.getSelfEntry();
        if (customSelf?.filePath && fs.existsSync(customSelf.filePath)) {
            return customSelf.filePath;
        }
        const effRole = typeof resolveSessionRole === 'function' ? resolveSessionRole(ck || '') : '';
        const roleAvatar = resolveRoleBoundRasterAvatar(effRole ?? '');
        if (roleAvatar)
            return roleAvatar;
        const candidates = [
            path.join(ROOT, 'assets', 'cat-avatar.png'),
            path.join(ROOT, 'assets', 'cat-avatar.jpg'),
            path.join(CODE_ROOT, 'assets', 'cat-avatar.png'),
        ];
        return candidates.find((p) => fs.existsSync(p)) || candidates[candidates.length - 1];
    }
    return resolveSelfAvatarPath;
}
export function createSelfImages(ports, { resolveTurnAwareMediaDelayMs, rememberSelfSentMessageId, selfRefShownSessions }) {
    const { refImageStore, resolveSessionRole, getSelfDisplayName, cfg, captureSendGuard, sendChainFor, randInt, getBotForKey, rememberSendChain } = ports;
    const selfDisplayName = '';
    const resolveSelfAvatarPath = createRoleAvatarResolver(ports);
    async function getSelfAvatarThumbForSession(sessionKey, images = [], contextText = '') {
        const studioCfg = refImageStore.getStudioConfig({ maskSecret: false });
        if (studioCfg.autoSelfRefInImages === false)
            return null;
        const roleName = sessionKey ? resolveSessionRole(sessionKey) : '';
        const liveSelfDisp = typeof getSelfDisplayName === 'function' ? getSelfDisplayName() : selfDisplayName;
        const roleNames = [roleName, liveSelfDisp, cfg.workspaceTitle].filter((name) => !!name);
        const shouldAttach = shouldAttachSelfRefForMessage({
            images,
            contextText,
            roleNames,
            alreadySentInSession: selfRefShownSessions.has(sessionKey),
        });
        if (!shouldAttach)
            return null;
        const ffmpegPath = process.env.FFMPEG_PATH || cfg.socialV2?.voice?.ffmpegPath || null;
        const thumb = await refImageStore.getSelfThumbCache({
            fallbackFilePath: resolveSelfAvatarPath(),
            compressFn: (buf, opts) => compressImageForSticker(buf, { ...opts, ffmpegPath }),
        });
        if (!thumb)
            return null;
        selfRefShownSessions.add(sessionKey);
        return thumb;
    }
    async function sendSelfImageV2(key) {
        const assertSendAllowed = captureSendGuard(key, { ai: true, explicitAllow: true });
        const selfPath = resolveSelfAvatarPath();
        let stat;
        try {
            stat = fs.statSync(selfPath);
        }
        catch {
            throw new Error('未找到猫猫形象图片 assets/cat-avatar.png');
        }
        if (stat.size > 8 * 1024 * 1024)
            throw new Error('形象图片过大（超过 8MB）');
        const partsSelfImg = parsePlatformKey(key);
        if (!partsSelfImg)
            throw new Error(`无效会话 key: ${key}`);
        const { kind, id } = partsSelfImg;
        const action = kind === 'private' ? 'send_private_msg' : 'send_group_msg';
        const { promise: sendResult, resolve: sendResolve, reject: sendReject } = Promise.withResolvers();
        let sendChain = sendChainFor(key).then(async () => {
            try {
                const buf = await fs.promises.readFile(selfPath);
                const segments = [{ type: 'image', data: { file: 'base64://' + buf.toString('base64') } }];
                const params = kind === 'private' ? { user_id: Number(id), message: segments } : { group_id: Number(id), message: segments };
                const selfImgDelayMs = resolveTurnAwareMediaDelayMs(key, randInt(1200, 2600));
                if (selfImgDelayMs > 0)
                    await sleep(selfImgDelayMs);
                assertSendAllowed();
                const data = await getBotForKey(key).call(action, params, { timeoutMs: 20000 });
                sendResolve(data);
            }
            catch (error) {
                sendReject(error);
            }
        });
        rememberSendChain(key, sendChain);
        const data = await sendResult;
        rememberSelfSentMessageId(key, data?.message_id);
        return { messageId: data?.message_id ?? null };
    }
    return { resolveSelfAvatarPath, getSelfAvatarThumbForSession, sendSelfImageV2 };
}
