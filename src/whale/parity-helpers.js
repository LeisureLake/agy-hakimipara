import { fallbackChannel } from '../runtime-error-telemetry.js';
/**
 * 微信 4.x / Docker 外部桥接网关与 QQ 二代能力拉齐辅助模块（Issue #238）
 * (src/whale/parity-helpers.js)
 *
 * 涵盖：
 * 1. lazyInboundMedia 懒加载图片落盘 + 语音/视频/文件入站缓存（复用 qq_get_message_images/audio/video）
 * 2. 入站撤回通知 (event_type="recall") 静默归档
 * 3. 入站合并转发 (forward) 虚拟 forwardId 注册（复用 qq_get_forward_msg）
 * 4. 入站公众号/网页文章卡片 (article) 摘要与全文 Markdown 存储（复用 qq_get_message_detail）
 * 5. 出站 quote_msg_id 与 mentions (wxid[]) 解析、以及 /api/wechat/contacts/sync 群成员列表导入
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const MAX_INBOUND_AUDIO_BYTES = 16 * 1024 * 1024;
const MAX_INBOUND_VIDEO_BYTES = 45 * 1024 * 1024;
const MAX_FORWARD_STORE_ENTRIES = 300;
function ensureMediaCacheDir(stateDir) {
    const dir = path.join(stateDir, 'media-cache');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    return dir;
}
function atomicWriteBuffer(targetPath, buf) {
    if (fs.existsSync(targetPath))
        return targetPath;
    const tmp = `${targetPath}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, buf, { mode: 0o600 });
    fs.renameSync(tmp, targetPath);
    return targetPath;
}
function inferExtFromMimeOrMagic(buf, rawMime = '', fallbackExt = '.bin') {
    const mime = String(rawMime || '')
        .trim()
        .toLowerCase();
    if (buf && buf.length >= 12) {
        if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47)
            return '.png';
        if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff)
            return '.jpg';
        if (buf.subarray(0, 4).toString('ascii') === 'GIF8')
            return '.gif';
        if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP')
            return '.webp';
        if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WAVE')
            return '.wav';
        if (buf.subarray(0, 4).toString('ascii') === 'OggS')
            return '.ogg';
        if (buf.subarray(0, 3).toString('ascii') === 'ID3' ||
            (buf[0] === 0xff && ((buf[1] ?? 0) & 0xe0) === 0xe0))
            return '.mp3';
        if (buf.subarray(4, 8).toString('ascii') === 'ftyp')
            return '.mp4';
    }
    if (mime.includes('png'))
        return '.png';
    if (mime.includes('webp'))
        return '.webp';
    if (mime.includes('gif'))
        return '.gif';
    if (mime.includes('jpeg') || mime.includes('jpg'))
        return '.jpg';
    if (mime.includes('wav'))
        return '.wav';
    if (mime.includes('ogg') || mime.includes('opus'))
        return '.ogg';
    if (mime.includes('mpeg') || mime.includes('mp3'))
        return '.mp3';
    if (mime.includes('mp4'))
        return '.mp4';
    if (mime.includes('webm'))
        return '.webm';
    if (mime.includes('quicktime'))
        return '.mov';
    return fallbackExt;
}
function readBufferFromMediaInput(entry, { isLoopback = false, maxBytes = MAX_INBOUND_AUDIO_BYTES } = {}) {
    if (!entry || typeof entry !== 'object')
        return null;
    const rawB64 = String(entry.base64 ?? entry.data ?? '').trim();
    if (rawB64) {
        const cleanB64 = rawB64.replace(/^data:[^;]+;base64,/i, '').trim();
        if (cleanB64.length > Math.ceil(maxBytes * 1.38))
            return null;
        const buf = Buffer.from(cleanB64, 'base64');
        return buf.length > 0 && buf.length <= maxBytes ? buf : null;
    }
    const localPath = String(entry.path ?? entry.filePath ?? '').trim();
    if (isLoopback && localPath && path.isAbsolute(localPath)) {
        try {
            const st = fs.statSync(localPath);
            if (st.isFile() && st.size > 0 && st.size <= maxBytes) {
                return fs.readFileSync(localPath);
            }
        }
        catch (cause) {
            fallbackChannel.publish('whale.parity-helpers:lookup:readBufferFromMediaInput.statSync', cause);
        }
    }
    return null;
}
export function stageWhaleLazyImagesToMediaCache({ inboundImages = [], stateDir = '', } = {}) {
    if (!stateDir || !Array.isArray(inboundImages) || inboundImages.length === 0)
        return [];
    const cacheDir = ensureMediaCacheDir(stateDir);
    const items = [];
    for (const img of inboundImages) {
        if (!img?.buf || !Buffer.isBuffer(img.buf))
            continue;
        const sha = crypto.createHash('sha256').update(img.buf).digest('hex').slice(0, 24);
        const ext = inferExtFromMimeOrMagic(img.buf, img.fmt?.mime || '', '.jpg');
        const fullPath = atomicWriteBuffer(path.join(cacheDir, `img_${sha}${ext}`), img.buf);
        const fileHref = pathToFileURL(fullPath).href;
        items.push({ kind: 'image', file: fileHref, url: fileHref });
    }
    return items;
}
export function extractAndStageWhaleInboundRichMedia({ body = {}, stateDir = '', isLoopback = false, } = {}) {
    const mediaItems = [];
    const summaryTags = [];
    if (!body || typeof body !== 'object')
        return { mediaItems, summaryTags };
    const audioInputs = [
        ...(Array.isArray(body.audios) ? body.audios : []),
        ...(body.audio && typeof body.audio === 'object' ? [body.audio] : []),
        ...(body.voice && typeof body.voice === 'object' ? [body.voice] : []),
    ].slice(0, 2);
    for (const aud of audioInputs) {
        const transcript = String(aud.transcript ?? aud.text ?? '')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 240);
        const buf = stateDir
            ? readBufferFromMediaInput(aud, { isLoopback, maxBytes: MAX_INBOUND_AUDIO_BYTES })
            : null;
        if (buf) {
            const cacheDir = ensureMediaCacheDir(stateDir);
            const sha = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 20);
            const ext = inferExtFromMimeOrMagic(buf, aud.mime || aud.mimeType || '', '.mp3');
            const fullPath = atomicWriteBuffer(path.join(cacheDir, `wx_audio_${sha}${ext}`), buf);
            const fileHref = pathToFileURL(fullPath).href;
            mediaItems.push({
                kind: 'audio',
                file: fullPath,
                url: fileHref,
                ...(transcript ? { summary: transcript } : {}),
            });
        }
        summaryTags.push(transcript ? `[语音：${transcript}]` : '[语音]');
    }
    const videoInputs = [
        ...(Array.isArray(body.videos) ? body.videos : []),
        ...(body.video && typeof body.video === 'object' ? [body.video] : []),
    ].slice(0, 2);
    for (const vid of videoInputs) {
        const buf = stateDir
            ? readBufferFromMediaInput(vid, { isLoopback, maxBytes: MAX_INBOUND_VIDEO_BYTES })
            : null;
        if (buf) {
            const cacheDir = ensureMediaCacheDir(stateDir);
            const sha = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 20);
            const ext = inferExtFromMimeOrMagic(buf, vid.mime || vid.mimeType || '', '.mp4');
            const fullPath = atomicWriteBuffer(path.join(cacheDir, `wx_video_${sha}${ext}`), buf);
            const fileHref = pathToFileURL(fullPath).href;
            mediaItems.push({
                kind: 'video',
                file: fullPath,
                url: fileHref,
            });
        }
        summaryTags.push('[视频]');
    }
    const fileInputs = [
        ...(Array.isArray(body.files) ? body.files : []),
        ...(body.file && typeof body.file === 'object' ? [body.file] : []),
    ].slice(0, 3);
    for (const f of fileInputs) {
        const name = String(f.name ?? f.fileName ?? '')
            .replace(/[\r\n\0]/g, ' ')
            .trim()
            .slice(0, 80);
        summaryTags.push(name ? `[文件:${name}]` : '[文件]');
    }
    return { mediaItems, summaryTags };
}
export function extractWhaleInboundArticle(body = {}) {
    const art = body?.article;
    if (!art || typeof art !== 'object' || Array.isArray(art))
        return null;
    const title = String(art.title ?? '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 120);
    const summary = String(art.summary ?? art.desc ?? art.digest ?? '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 240);
    const author = String(art.author ?? art.accountName ?? art.source ?? '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 60);
    const link = String(art.url ?? art.link ?? '')
        .replace(/[\r\n\0]/g, '')
        .trim()
        .slice(0, 500);
    const bodyMd = String(art.markdown ?? art.content ?? '').trim();
    if (!title && !summary && !bodyMd)
        return null;
    const headBits = [
        title || '无标题分享',
        author ? `来源:${author}` : '',
        summary ? `摘要:${summary.slice(0, 80)}` : '',
    ].filter(Boolean);
    const summaryTag = `[公众号文章 | ${headBits.join(' · ')}]`;
    const mdParts = [
        title ? `# ${title}` : '',
        author ? `作者/来源：${author}` : '',
        link ? `链接：${link}` : '',
        summary ? `摘要：${summary}` : '',
        bodyMd ? `\n${bodyMd}` : '',
    ].filter(Boolean);
    return {
        summaryTag,
        articleMarkdown: mdParts.join('\n').slice(0, 8000),
    };
}
const SAFE_EXTERNAL_HTTP_RE = new RegExp('^ht' + 'tps?://\\S+' + String.fromCharCode(36), 'i');
export function ingestWhaleInboundForward({ body = {}, sessionKey = '', whaleForwardStore = null, seenForwardIds = null, stateDir = '', isLoopback = false, _depth = 0, } = {}) {
    const fwdRaw = body?.forward && typeof body.forward === 'object' ? body.forward : null;
    const rawNodes = Array.isArray(fwdRaw?.messages)
        ? fwdRaw.messages
        : Array.isArray(fwdRaw?.items)
            ? fwdRaw.items
            : Array.isArray(body?.forward_messages)
                ? body.forward_messages
                : [];
    if (!rawNodes.length)
        return null;
    const cleanRawId = String(fwdRaw?.id ?? body?.forward_id ?? '')
        .trim()
        .replace(/[^A-Za-z0-9_-]/g, '')
        .slice(0, 48);
    const forwardId = cleanRawId
        ? `wxfwd_${cleanRawId}`
        : `wxfwd_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
    const messages = readForwardMessages(rawNodes, {
        sessionKey,
        whaleForwardStore,
        seenForwardIds,
        stateDir,
        isLoopback,
        _depth,
    });
    if (whaleForwardStore instanceof Map) {
        whaleForwardStore.set(forwardId, { messages });
        while (whaleForwardStore.size > MAX_FORWARD_STORE_ENTRIES) {
            const oldest = whaleForwardStore.keys().next().value;
            if (oldest === undefined)
                break;
            whaleForwardStore.delete(oldest);
        }
    }
    if (seenForwardIds instanceof Map && sessionKey) {
        let set = seenForwardIds.get(sessionKey);
        if (!set) {
            set = new Set();
            seenForwardIds.set(sessionKey, set);
        }
        set.add(forwardId);
    }
    const title = String(fwdRaw?.title || '')
        .trim()
        .slice(0, 60);
    return {
        forwardId,
        summaryTag: `[转发消息 id=${forwardId}${title ? ` | ${title}` : ''}（共${messages.length}条）]`,
    };
}
export function isRawWxidLike(name, rawSenderId = '') {
    const s = String(name ?? '').trim();
    if (!s)
        return true;
    if (/^wxid_[a-z0-9_-]{3,}$/i.test(s))
        return true;
    const raw = String(rawSenderId ?? '').trim();
    if (raw && s.toLowerCase() === raw.toLowerCase())
        return true;
    return false;
}
export function handleWhaleInboundRecallNotice({ body = {}, sessionKey = '', st = null, senderName = '微信用户', rawSenderId = '', saveSocialV2State = () => { }, } = {}) {
    const evType = String(body?.event_type ?? body?.eventType ?? '')
        .trim()
        .toLowerCase();
    if (evType !== 'recall')
        return null;
    const targetId = String(body?.recalled_msg_id ?? body?.recalledMsgId ?? body?.target_msg_id ?? body?.msg_id ?? body?.msgId ?? '').trim();
    const groupRecall = String(sessionKey).startsWith('wechat:group:');
    let matched = false;
    let originalSenderName = '';
    if (st) {
        for (const list of [st.unread, st.recentMessages]) {
            if (!Array.isArray(list))
                continue;
            for (const m of list) {
                if (!m)
                    continue;
                if (targetId && String(m.messageId || '') === targetId) {
                    m.recalled = true;
                    if (!originalSenderName &&
                        (!groupRecall || m.senderNamePublic === true) &&
                        m.sender &&
                        m.sender !== '系统' &&
                        !isRawWxidLike(m.sender, rawSenderId)) {
                        originalSenderName = String(m.sender).trim();
                    }
                    if (m.text && !String(m.text).startsWith('[已撤回]')) {
                        m.text = `[已撤回] ${m.text}`.slice(0, 200);
                        m.plain = m.text;
                    }
                    matched = true;
                }
            }
        }
        if (!Array.isArray(st.recentMessages))
            st.recentMessages = [];
        const seq = (Number(st.lastUnreadSeq) || 0) + 1;
        st.lastUnreadSeq = seq;
        const effectiveSender = (!isRawWxidLike(senderName, rawSenderId) ? String(senderName).trim() : '') ||
            originalSenderName ||
            (groupRecall ? '' : String(senderName || '').trim()) ||
            '微信用户';
        const noticeText = `[撤回通知] ${effectiveSender} 撤回了一条消息${targetId ? ` (id=${targetId})` : ''}`;
        st.recentMessages.push({
            seq,
            sender: '系统',
            userId: '',
            text: noticeText,
            plain: noticeText,
            kind: 'recall_notice',
            isOwner: false,
            isSelf: false,
            time: Date.now(),
        });
        try {
            saveSocialV2State({ key: sessionKey });
        }
        catch (cause) {
            fallbackChannel.publish('whale.parity-helpers:write:handleWhaleInboundRecallNotice.saveSocialV2State', cause);
        }
    }
    return {
        status: 200,
        payload: {
            ok: true,
            action: 'ignore',
            reply: '',
            bubbles: [],
            recalledMsgId: targetId,
            matchedLocal: matched,
            reason: 'recall_notice_recorded',
        },
    };
}
export function resolveWhaleMentionsToWxids({ mentionsInput = [], groupNumId = 0, idStore = null, groupMembersByGroupId = null, } = {}) {
    const rawList = Array.isArray(mentionsInput)
        ? mentionsInput
        : String(mentionsInput || '')
            .split(/[,，\s]+/)
            .filter(Boolean);
    const wxids = [];
    const names = [];
    const seen = new Set();
    for (const raw of rawList) {
        const token = String(raw || '')
            .trim()
            .replace(/^@/, '');
        if (!token || token.toLowerCase() === 'all')
            continue;
        let wxid = '';
        let disp = '';
        if (/^\d+$/.test(token) && idStore) {
            const rec = idStore.getByNumericId(Number(token));
            if (rec && !rec.is_group) {
                wxid = rec.wxid || rec.key || '';
                disp = rec.name || '';
            }
        }
        if (!wxid && idStore) {
            const byWx = idStore.findByWxid(token);
            if (byWx && !byWx.is_group) {
                wxid = byWx.wxid || byWx.key || '';
                disp = byWx.name || '';
            }
        }
        if (!wxid && groupNumId && groupMembersByGroupId instanceof Map) {
            const gMap = groupMembersByGroupId.get(Number(groupNumId));
            if (gMap) {
                for (const info of gMap.values()) {
                    if (info.wxid === token || info.nickname === token || info.card === token) {
                        wxid = info.wxid || '';
                        disp = info.card || info.nickname || '';
                        break;
                    }
                }
            }
        }
        if (!wxid && /^wxid_|^[a-zA-Z][a-zA-Z0-9_-]{4,63}$/.test(token)) {
            wxid = token;
        }
        if (wxid && !seen.has(wxid)) {
            seen.add(wxid);
            wxids.push(wxid);
            if (disp)
                names.push(disp);
        }
        else if (!wxid && token && !names.includes(token)) {
            names.push(token);
        }
    }
    return { wxids, atName: names[0] || '' };
}
function contactIdentity(item) {
    return {
        wxid: String(item.wxid ?? item.username ?? item.id ?? '').trim(),
        alias: String(item.wechatId ?? item.alias ?? '').trim().slice(0, 64),
    };
}
export function syncWhaleContactsBatch({ body = {}, runtimeState, idStore, noteObservedGroupMember, sanitizeDisplayName, flushPendingContactsSync, log = () => { }, }) {
    const account = String(body?.account || runtimeState.account || '')
        .trim()
        .slice(0, 80);
    // A delayed sync can arrive after the heartbeat has switched accounts.
    const active = String(runtimeState.account || '').trim();
    if (active && account && account !== active) {
        return { ok: false, error: 'wechat_account_changed' };
    }
    const items = Array.isArray(body?.items) ? body.items : [];
    let syncedGroups = 0;
    let syncedFriends = 0;
    let syncedGroupMembers = 0;
    let anyDirty = false;
    for (let i = 0, count = Math.min(items.length, 5000); i < count; i++) {
        const item = items[i];
        if (!item || typeof item !== 'object')
            continue;
        const { wxid, alias: wechatId } = contactIdentity(item);
        if (!wxid || wxid === 'filehelper' || wxid.startsWith('gh_'))
            continue;
        const isGroup = item.isGroup === true || /@chatroom$/i.test(wxid);
        const name = sanitizeDisplayName(item.name ?? item.nickname ?? '', isGroup ? 60 : 48);
        const remark = sanitizeDisplayName(item.remark ?? '', 48);
        const resUp = idStore.upsert({
            wxKey: wxid,
            displayName: name || '',
            publicContactName: !isGroup && !isRawWxidLike(name, wxid) ? name : '',
            remark,
            wechatId,
            accountId: account,
            isGroup,
            deferSave: true,
        });
        if (resUp.dirty)
            anyDirty = true;
        if (isGroup) {
            syncedGroups += 1;
            if (Array.isArray(item.members) && typeof noteObservedGroupMember === 'function') {
                const members = item.members;
                for (let j = 0, size = Math.min(members.length, 500); j < size; j++) {
                    const mem = members[j];
                    if (!mem || typeof mem !== 'object')
                        continue;
                    const { wxid: mWxid, alias: mAlias } = contactIdentity(mem);
                    if (!mWxid)
                        continue;
                    const mNick = sanitizeDisplayName(mem.nickname ?? mem.name ?? '', 48);
                    const mCard = sanitizeDisplayName(mem.card ?? mem.displayName ?? mem.roomNick ?? '', 48);
                    const displayName = mNick || mCard || mWxid;
                    const memUp = idStore.upsert({
                        wxKey: mWxid,
                        displayName,
                        wechatId: mAlias,
                        accountId: account,
                        isGroup: false,
                        deferSave: true,
                    });
                    if (memUp.dirty)
                        anyDirty = true;
                    noteObservedGroupMember(resUp.record.id, memUp.record.id, displayName, mCard, mWxid);
                    syncedGroupMembers += 1;
                }
            }
        }
        else {
            syncedFriends += 1;
        }
    }
    flushPendingContactsSync(anyDirty);
    runtimeState.lastContactsSyncAt = Date.now();
    const counts = idStore.counts();
    log(`[whale-wechat] 已同步微信 4.x 联系人：本次 ${syncedGroups} 个群(${syncedGroupMembers} 群成员) / ${syncedFriends} 位好友（累计映射 ${counts.groups} 群 / ${counts.friends} 好友）`);
    return {
        ok: true,
        syncedGroups,
        syncedFriends,
        syncedGroupMembers,
        totalMapped: counts.total,
    };
}
export function mergeWhaleSyncedContactsIntoHost({ idStore, wechatEntityIds = null, memContactsCache = null, applyContactsSnapshot = null, }) {
    const wxGroups = idStore.listGroups();
    const wxFriends = idStore.listFriends();
    if (wechatEntityIds) {
        for (const g of wxGroups)
            wechatEntityIds.groups?.add?.(String(g.group_id));
        for (const f of wxFriends)
            wechatEntityIds.friends?.add?.(String(f.user_id));
    }
    if (typeof applyContactsSnapshot !== 'function')
        return;
    const existingFriends = Array.isArray(memContactsCache?.friends)
        ? memContactsCache.friends.filter((f) => f && f.platform !== 'wechat')
        : [];
    const existingGroups = Array.isArray(memContactsCache?.groups)
        ? memContactsCache.groups.filter((g) => g && g.platform !== 'wechat')
        : [];
    const formattedWxGroups = wxGroups.map((g) => ({
        group_id: String(g.group_id),
        group_name: String(g.group_name || '').startsWith('[微信]')
            ? String(g.group_name)
            : `[微信] ${String(g.group_name || g.group_id)}`.trim(),
        platform: 'wechat',
    }));
    const formattedWxFriends = wxFriends.map((f) => ({
        user_id: String(f.user_id),
        nickname: String(f.nickname || '').startsWith('[微信]')
            ? String(f.nickname)
            : `[微信] ${String(f.nickname || f.user_id)}`.trim(),
        remark: String(f.remark || ''),
        wxid: f.wxid || '',
        rawId: f.rawId || '',
        wechatId: 'wechatId' in f ? String(f.wechatId || '') : '',
        platform: 'wechat',
    }));
    applyContactsSnapshot({
        friends: [...existingFriends, ...formattedWxFriends],
        groups: [...existingGroups, ...formattedWxGroups],
        persist: true,
    });
}
// ── Issue #328: 微信群聊多别名唤醒与 180s 连续对话接续（零循环依赖纯函数） ──────────
const WX_FOLLOWUP_WINDOW_MS = 180_000;
const WX_FOLLOWUP_SHORT_MS = 60_000;
const WX_FOLLOWUP_MAX_TURNS = 5;
const WX_FOLLOWUP_MAX_INTERVENING = 5;
const WX_FOLLOWUP_CUE_RE = /(?:你|刚才|刚刚|上面|然后呢|后来呢|具体|再说说|为啥|怎么弄|什么意思|这个|那个)/;
const WX_FOLLOWUP_GROUP_ADDR_RE = /大家|各位|群友|所有人|你们|谁去|谁想/;
/** 从多别名配置字符串中提取首选显示名（用于历史 sender 落盘）。 */
export function primaryWechatSelfName(selfName = '') {
    const parts = String(selfName || '')
        .split(/[,，、/|]+/)
        .map((s) => s.trim())
        .filter(Boolean);
    return parts[0] || '';
}
/** 聚合微信多别名、当前角色名、上游 self_names 与唤醒关键词。 */
export function collectWechatSelfAliases({ selfName = '', activeRoleName = '', bodySelfNames = [], wakeKeywords = [], } = {}) {
    const raw = [
        ...String(selfName || '').split(/[,，、/|]+/),
        String(activeRoleName || ''),
        ...(Array.isArray(bodySelfNames) ? bodySelfNames : []),
        ...(Array.isArray(wakeKeywords) ? wakeKeywords : []),
    ];
    return new Set(raw
        .map((x) => String(x || '')
        .trim()
        .toLowerCase())
        .filter((x) => x.length >= 2));
}
/** 仅在机器人实际发出回复后刷新发言人的 180s 续聊窗口。 */
export function recordWechatCatchReply(st, speakerKey, nowMs = Date.now()) {
    if (!st || !speakerKey)
        return;
    const uid = String(speakerKey).trim();
    if (!uid)
        return;
    if (!(st._catchReplyMap instanceof Map))
        st._catchReplyMap = new Map();
    const prev = st._catchReplyMap.get(uid);
    const alive = prev && nowMs - prev.lastAt <= WX_FOLLOWUP_WINDOW_MS;
    st._catchReplyMap.set(uid, {
        lastAt: nowMs,
        turns: alive ? prev.turns + 1 : 1,
        intervening: 0,
    });
}
/** 评估群聊未直呼消息是否属于连续对话追问（同时递增他人 intervening 并清理过期项）。 */
export function evaluateWechatGroupFollowup(st, speakerKey, { text = '', explicitAtSelf = false, nowMs = Date.now() } = {}) {
    if (!st)
        return { isFollowup: false };
    const uid = String(speakerKey || '').trim();
    const map = st._catchReplyMap instanceof Map ? st._catchReplyMap : null;
    if (map) {
        for (const [k, rec] of map) {
            if (!rec || nowMs - rec.lastAt > WX_FOLLOWUP_WINDOW_MS) {
                map.delete(k);
            }
            else if (k !== uid) {
                rec.intervening = (rec.intervening || 0) + 1;
            }
        }
    }
    const cleanText = String(text || '').trim();
    if (/@[^\s\u2005]+/.test(cleanText) && !explicitAtSelf) {
        return { isFollowup: false, reason: 'at_other' };
    }
    if (!cleanText || WX_FOLLOWUP_GROUP_ADDR_RE.test(cleanText))
        return { isFollowup: false };
    const rec = map && uid ? map.get(uid) : null;
    if (rec) {
        if (rec.turns >= WX_FOLLOWUP_MAX_TURNS || rec.intervening > WX_FOLLOWUP_MAX_INTERVENING)
            return { isFollowup: false };
        return { isFollowup: true, reason: 'catch_reply_window' };
    }
    const lastAiAt = Number(st.lastAiReplyAt) || 0;
    if (lastAiAt > 0 &&
        nowMs - lastAiAt <= WX_FOLLOWUP_SHORT_MS &&
        cleanText.length <= 40 &&
        WX_FOLLOWUP_CUE_RE.test(cleanText)) {
        return { isFollowup: true, reason: 'short_followup_cue' };
    }
    return { isFollowup: false };
}
function readForwardMessages(rawNodes, { sessionKey, whaleForwardStore, seenForwardIds, stateDir, isLoopback, _depth, }) {
    const messages = rawNodes.slice(0, 60).map((n, idx) => {
        const nick = String(n?.sender ?? n?.nickname ?? n?.name ?? '微信用户')
            .trim()
            .slice(0, 48) || '微信用户';
        const uid = String(n?.user_id ?? n?.sender_id ?? n?.wxid ?? `wx_${idx + 1}`)
            .trim()
            .slice(0, 64);
        const rawTxt = typeof n?.text === 'string' ? n.text : typeof n?.content === 'string' ? n.content : '';
        const txt = String(rawTxt || '')
            .trim()
            .slice(0, 2000);
        const ts = Number(n?.time ?? n?.timestamp) || Math.floor(Date.now() / 1000);
        const segments = [];
        const rawParts = [];
        if (txt) {
            segments.push({ type: 'text', data: { text: txt } });
            rawParts.push(txt);
        }
        const preSegments = Array.isArray(n?.message) ? n.message : Array.isArray(n?.content) ? n.content : [];
        for (const seg of preSegments.slice(0, 12)) {
            if (!seg || typeof seg !== 'object' || !seg.type)
                continue;
            if (seg.type === 'text' && seg.data?.text && !txt) {
                const sTxt = String(seg.data.text).trim().slice(0, 2000);
                if (sTxt) {
                    segments.push({ type: 'text', data: { text: sTxt } });
                    rawParts.push(sTxt);
                }
            }
            else if (seg.type === 'image' || seg.type === 'video' || seg.type === 'forward') {
                segments.push({ type: seg.type, data: { ...(seg.data || {}) } });
                rawParts.push(seg.type === 'image' ? '[图片]' : seg.type === 'video' ? '[视频]' : '[转发]');
            }
        }
        const imgInputs = [
            ...(Array.isArray(n?.images) ? n.images : []),
            ...(n?.image && typeof n.image === 'object' ? [n.image] : []),
        ].slice(0, 4);
        for (const imgEntry of imgInputs) {
            const buf = stateDir
                ? readBufferFromMediaInput(imgEntry, { isLoopback, maxBytes: 15 * 1024 * 1024 })
                : null;
            const extUrl = String(imgEntry?.url ?? imgEntry?.src ?? '').trim();
            if (buf) {
                const cacheDir = ensureMediaCacheDir(stateDir);
                const sha = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 24);
                const ext = inferExtFromMimeOrMagic(buf, imgEntry?.mime || imgEntry?.mimeType || '', '.jpg');
                const fullPath = atomicWriteBuffer(path.join(cacheDir, `img_${sha}${ext}`), buf);
                const fileHref = pathToFileURL(fullPath).href;
                segments.push({ type: 'image', data: { file: fileHref, url: fileHref } });
                rawParts.push('[图片]');
            }
            else if (SAFE_EXTERNAL_HTTP_RE.test(extUrl) || (isLoopback && /^file:\/\//i.test(extUrl))) {
                segments.push({ type: 'image', data: { file: extUrl, url: extUrl } });
                rawParts.push('[图片]');
            }
        }
        const collectVideoSources = () => {
            const vidInputs = [
                ...(Array.isArray(n?.videos) ? n.videos : []),
                ...(n?.video && typeof n.video === 'object' ? [n.video] : []),
            ].slice(0, 2);
            for (const vidEntry of vidInputs) {
                const buf = stateDir
                    ? readBufferFromMediaInput(vidEntry, { isLoopback, maxBytes: MAX_INBOUND_VIDEO_BYTES })
                    : null;
                const extUrl = String(vidEntry?.url ?? vidEntry?.src ?? '').trim();
                if (buf) {
                    const cacheDir = ensureMediaCacheDir(stateDir);
                    const sha = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 20);
                    const ext = inferExtFromMimeOrMagic(buf, vidEntry?.mime || vidEntry?.mimeType || '', '.mp4');
                    const fullPath = atomicWriteBuffer(path.join(cacheDir, `wx_video_${sha}${ext}`), buf);
                    const fileHref = pathToFileURL(fullPath).href;
                    segments.push({ type: 'video', data: { file: fullPath, url: fileHref } });
                    rawParts.push('[视频]');
                }
                else if (SAFE_EXTERNAL_HTTP_RE.test(extUrl) || (isLoopback && /^file:\/\//i.test(extUrl))) {
                    segments.push({ type: 'video', data: { file: extUrl, url: extUrl } });
                    rawParts.push('[视频]');
                }
            }
            const hasNestedFwd = _depth < 3 &&
                ((n?.forward &&
                    typeof n.forward === 'object' &&
                    ((Array.isArray(n.forward.messages) && n.forward.messages.length > 0) ||
                        (Array.isArray(n.forward.items) && n.forward.items.length > 0))) ||
                    (Array.isArray(n?.forward_messages) && n.forward_messages.length > 0));
            if (hasNestedFwd) {
                const nestedRes = ingestWhaleInboundForward({
                    body: {
                        forward: n.forward,
                        forward_messages: n.forward_messages,
                        forward_id: n.forward_id,
                    },
                    sessionKey,
                    whaleForwardStore,
                    seenForwardIds,
                    stateDir,
                    isLoopback,
                    _depth: _depth + 1,
                });
                if (nestedRes?.forwardId) {
                    segments.push({ type: 'forward', data: { id: nestedRes.forwardId } });
                    rawParts.push('[转发]');
                }
            }
            if (segments.length === 0) {
                segments.push({ type: 'text', data: { text: '[消息]' } });
                rawParts.push('[消息]');
            }
            return {
                sender: { user_id: uid, nickname: nick },
                time: ts > 1e12 ? Math.floor(ts / 1000) : ts,
                message: segments,
                raw_message: rawParts.join(' '),
            };
        };
        return collectVideoSources();
    });
    return messages;
}
