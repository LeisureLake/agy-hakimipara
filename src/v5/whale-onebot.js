import { normalizeMessage } from '../onebot-client.js';
/**
 * 暴露虚拟 OneBot v11 传输接口，使哈基米全部二代工具与主动关怀/提醒无缝投递到微信 4.x 桥。
 * Bug 3a 修复：get_group_member_list 仅返回该群真实活跃发言者（recentMessages + groupMembersByGroupId），
 * 严禁混入 idStore.listFriends() 的私聊微信好友，防止跨群隐私泄露。
 */
export function createOneBotTransport(state) {
    const { isOnline, readWhaleConfig, idStore } = state;
    const send = createMessageSender(state);
    const virtualOneBotTransport = {
        peerId: 'whale-wechat-4x',
        isLoopbackPeer: true,
        _connectionEpoch: 1,
        _httpEpoch: 1,
        get isConnected() {
            return isOnline() || Boolean(readWhaleConfig().enabled && idStore.counts().total > 0);
        },
        async setInputStatus() {
            return null;
        },
        async call(action, params = {}, options = {}) {
            const cleanAct = String(action || '')
                .replace(/^\/+/, '')
                .trim();
            if (cleanAct === 'send_private_msg' || cleanAct === 'send_group_msg')
                return send(cleanAct, params);
            if (cleanAct === 'delete_msg')
                return recallMessage(state, params);
            if (cleanAct === 'group_poke' || cleanAct === 'send_poke' || cleanAct === 'friend_poke')
                return pokeContact(state, cleanAct, params, options);
            return queryOneBot(state, cleanAct, params);
        },
        raw(action, params = {}, options = {}) {
            return this.call(action, params, options);
        },
        async request(action, params = {}, options = {}) {
            const data = await this.call(action, params, options);
            return { status: 'ok', retcode: 0, data, wording: '' };
        },
        async requestViaHttp(action, params = {}, options = {}) {
            return this.request(action, params, options);
        },
        deleteMsg(messageId, options = {}) {
            return this.call('delete_msg', { message_id: messageId }, options);
        },
        sendPrivateMessage(userId, message, options = {}) {
            return this.call('send_private_msg', { user_id: Number(userId) || userId, message }, options);
        },
        sendGroupMessage(groupId, message, options = {}) {
            return this.call('send_group_msg', { group_id: Number(groupId) || groupId, message }, options);
        },
        getFriendList(options) {
            return this.call('get_friend_list', {}, options);
        },
        getGroupList(options) {
            return this.call('get_group_list', {}, options);
        },
        getGroupMemberList(groupId, options) {
            return this.call('get_group_member_list', { group_id: groupId }, options);
        },
        getGroupMemberInfo(groupId, userId, options) {
            return this.call('get_group_member_info', { group_id: groupId, user_id: userId }, options);
        },
        getLoginInfo(options) {
            return this.call('get_login_info', {}, options);
        },
        getStatus(options) {
            return this.call('get_status', {}, options);
        },
    };
    return virtualOneBotTransport;
}
function queryOneBot(state, cleanAct, params) {
    const { runtimeState, getCfg, isOnline, idStore, getSocialV2State, groupMembersByGroupId, whaleForwardStore, } = state;
    if (cleanAct === 'get_login_info') {
        return {
            user_id: runtimeState.account || 'whale_4x',
            nickname: getCfg()?.wechat?.selfName || '微信 4.x',
        };
    }
    if (cleanAct === 'get_status') {
        const online = isOnline();
        return { online, good: online };
    }
    if (cleanAct === 'get_version_info') {
        return { app_name: 'hakimi-whale-4x-gateway', app_version: '2.0.0', protocol_version: 'v11' };
    }
    if (cleanAct === 'get_friend_list') {
        return idStore.listFriends();
    }
    if (cleanAct === 'get_group_list') {
        return idStore.listGroups();
    }
    if (cleanAct === 'get_group_member_list') {
        const gid = Number(params?.group_id);
        const membersMap = new Map();
        const st = typeof getSocialV2State === 'function' ? getSocialV2State(`wechat:group:${gid}`) : null;
        for (const m of Array.isArray(st?.recentMessages) ? st.recentMessages : []) {
            if (!m || m.isSelf || !m.userId)
                continue;
            const uidStr = String(m.userId);
            if (!membersMap.has(uidStr)) {
                const nickname = String(m.sender || uidStr);
                membersMap.set(uidStr, {
                    group_id: gid,
                    user_id: Number(uidStr) || uidStr,
                    nickname,
                    card: nickname,
                    role: 'member',
                });
            }
        }
        const observed = groupMembersByGroupId.get(gid);
        if (observed) {
            for (const [uidStr, info] of observed.entries()) {
                if (!membersMap.has(uidStr)) {
                    membersMap.set(uidStr, {
                        group_id: gid,
                        user_id: info.user_id,
                        nickname: info.nickname,
                        card: info.card || info.nickname,
                        role: 'member',
                    });
                }
            }
        }
        return [...membersMap.values()];
    }
    if (cleanAct === 'get_group_member_info') {
        const gid = Number(params?.group_id);
        const uid = Number(params?.user_id);
        const uidStr = String(params?.user_id ?? '').trim();
        const observed = groupMembersByGroupId.get(gid)?.get(uidStr);
        if (observed) {
            return {
                group_id: gid,
                user_id: observed.user_id,
                nickname: observed.nickname,
                card: observed.card || observed.nickname,
                role: 'member',
            };
        }
        const st = typeof getSocialV2State === 'function' ? getSocialV2State(`wechat:group:${gid}`) : null;
        const msgHit = Array.isArray(st?.recentMessages)
            ? st.recentMessages.findLast((m) => m && !m.isSelf && String(m.userId) === uidStr)
            : null;
        if (msgHit) {
            const nickname = String(msgHit.sender || uidStr);
            return {
                group_id: gid,
                user_id: uid || uidStr,
                nickname,
                card: nickname,
                role: 'member',
            };
        }
        const rec = idStore.getByNumericId(uid);
        if (!rec || rec.is_group)
            return null;
        return {
            group_id: gid,
            user_id: uid,
            nickname: rec.name || rec.wxid,
            card: rec.remark || rec.name || rec.wxid,
            role: 'member',
        };
    }
    if (cleanAct === 'get_forward_msg') {
        const fwdId = String(params?.id ?? params?.message_id ?? '').trim();
        const hit = fwdId && whaleForwardStore instanceof Map ? whaleForwardStore.get(fwdId) : null;
        if (!hit) {
            throw new Error(`未找到微信合并转发记录: ${fwdId}`);
        }
        return { messages: hit.messages || [] };
    }
    throw new Error(`微信 4.x Webhook 兼容通道暂不支持 OneBot 动作: ${cleanAct}`);
}
async function recallMessage(state, params) {
    const { sentOutboxMsgMap, idStore, getSocialV2State, enqueueRecallAction } = state;
    const rawMid = String(params?.message_id ?? '').trim();
    if (!rawMid)
        throw new Error('message_id 不能为空');
    let targetRec = null;
    let realMid = rawMid;
    const mapped = sentOutboxMsgMap.get(rawMid);
    if (mapped?.sessionKey) {
        targetRec = idStore.getBySessionKey(mapped.sessionKey);
        if (mapped.realMsgId)
            realMid = mapped.realMsgId;
    }
    if (!targetRec) {
        for (const rec of [
            ...idStore.listGroups().map((g) => idStore.getByNumericId(Number(g.group_id))),
            ...idStore.listFriends().map((f) => idStore.getByNumericId(Number(f.user_id))),
        ]) {
            if (!rec)
                continue;
            const st = typeof getSocialV2State === 'function' ? getSocialV2State(rec.sessionKey) : null;
            if ((st?.recentMessages || []).some((m) => m && m.isSelf && String(m.messageId || '') === rawMid)) {
                targetRec = rec;
                break;
            }
        }
    }
    if (!targetRec)
        throw new Error(`未找到微信消息 ${rawMid} 所属会话映射，无法投递撤回动作`);
    await enqueueRecallAction({ target: targetRec, targetMsgId: realMid, waitMs: 0 });
    return { ok: true, message_id: realMid };
}
async function pokeContact(state, cleanAct, params, options) {
    const { idStore, groupMembersByGroupId, enqueuePatAction } = state;
    const gid = Number(params?.group_id);
    const uid = Number(params?.user_id);
    const isGroup = Number.isSafeInteger(gid) && gid > 0;
    if ((cleanAct === 'group_poke' && !isGroup) || (isGroup && (!Number.isSafeInteger(uid) || uid <= 0))) {
        throw new Error('微信 4.x 群拍一拍需要有效的群号和成员号');
    }
    const targetRec = idStore.getByNumericId(isGroup ? gid : uid);
    if (!targetRec || (isGroup && targetRec.is_group === false)) {
        throw new Error('未找到对应的微信 4.x 会话映射，无法发送拍一拍');
    }
    // 群映射只确定会话，拍一拍还需指定群内成员。私聊沿用会话目标。
    const targetUid = isGroup ? String(uid) : '';
    const member = targetUid ? groupMembersByGroupId.get(gid)?.get(targetUid) : undefined;
    const targetName = member?.card || member?.nickname || '';
    const canClaim = cleanAct === 'group_poke' ? options?.canClaim : null;
    const result = await enqueuePatAction({ target: targetRec, targetUid, targetName, canClaim });
    return typeof canClaim === 'function' ? result : { ok: true };
}
function whaleImageInput(type, data) {
    const file = String(data.file ?? '').trim();
    const reference = file || String(data.url ?? '').trim();
    // URL 别名及新增的表情段只接受内嵌内容，文件路径仅沿用 image.file 原有能力。
    if ((!file || type === 'sticker') && !/^(?:base64:\/\/|data:image\/)/.test(reference)) {
        throw new Error('微信图片引用缺失或不支持，请使用内嵌图片');
    }
    const sticker = type === 'sticker' || String(data.sub_type ?? data.subType) === '1';
    return { reference, hintId: sticker ? 'sticker' : 'image' };
}
function createMessageSender(state) {
    let syntheticMsgSeq = 900_000_000;
    const { idStore, sentOutboxMsgMap, groupMembersByGroupId, decodeOneBotImageFileRef, enqueueStickerOrImageBuffer, enqueueShareCardAction, enqueuePatAction, enqueueAsyncTextMessage, } = state;
    return async function send(cleanAct, params) {
        const isGroup = cleanAct === 'send_group_msg';
        const numId = Number(isGroup ? params?.group_id : params?.user_id);
        const rec = idStore.getByNumericId(numId);
        if (!rec) {
            throw new Error(`未找到微信 4.x ${isGroup ? '群' : '好友'}映射 ID=${numId}`);
        }
        // A later send can advance the counter while we await a pat or image.
        const receiptId = ++syntheticMsgSeq;
        const synMsgId = String(receiptId);
        const segs = normalizeMessage(params?.message);
        const segList = typeof segs === 'string' ? [{ type: 'text', data: { text: segs } }] : Array.isArray(segs) ? segs : [];
        const textChunks = [];
        const mentions = [];
        let quoteMsgId = '';
        let atName = '';
        for (const seg of segList) {
            if (!seg || typeof seg !== 'object')
                continue;
            const data = (typeof seg.data === 'object' && seg.data !== null ? seg.data : {});
            const appendMention = () => {
                const atUid = String(data.qq ?? '').trim();
                if (atUid && atUid !== 'all') {
                    const memberRec = /^\d+$/.test(atUid)
                        ? idStore.getByNumericId(Number(atUid))
                        : idStore.findByWxid(atUid);
                    const obs = groupMembersByGroupId.get(numId)?.get(atUid);
                    const wxid = memberRec?.wxid || memberRec?.key || obs?.wxid || (/^wxid_/i.test(atUid) ? atUid : '');
                    if (wxid && !mentions.includes(wxid))
                        mentions.push(wxid);
                    if (!atName)
                        atName = obs?.card || obs?.nickname || memberRec?.name || atUid;
                }
            };
            if (seg.type === 'text') {
                const t = String(data.text ?? '');
                if (t)
                    textChunks.push(t);
            }
            else if (seg.type === 'reply') {
                const rid = String(data.id ?? '').trim();
                if (rid)
                    quoteMsgId = sentOutboxMsgMap.get(rid)?.realMsgId || rid;
            }
            else if (seg.type === 'at' && isGroup) {
                appendMention();
            }
            else if (['image', 'sticker'].includes(seg.type)) {
                const { reference, hintId } = whaleImageInput(seg.type, data);
                const imgBuf = decodeOneBotImageFileRef(reference);
                enqueueStickerOrImageBuffer({
                    target: rec,
                    buffer: imgBuf,
                    hintId,
                    initialStatus: 'pending',
                });
            }
            else if (seg.type === 'music') {
                const d = data;
                enqueueShareCardAction({
                    target: rec,
                    kind: 'send_music',
                    title: d.title || (d.id ? `歌曲 ${d.id}` : '音乐分享'),
                    desc: d.content || d.singer || '',
                    url: d.url || '',
                    audioUrl: d.audio || '',
                    thumbUrl: d.image || '',
                    syntheticMsgId: synMsgId,
                });
            }
            else if (seg.type === 'share' || seg.type === 'json') {
                const d = data;
                enqueueShareCardAction({
                    target: rec,
                    kind: 'send_share',
                    title: d.title || '链接分享',
                    desc: d.content || d.desc || '',
                    url: d.url || '',
                    thumbUrl: d.image || '',
                    syntheticMsgId: synMsgId,
                });
            }
            else if (seg.type === 'poke') {
                await enqueuePatAction({ target: rec, waitMs: 0 });
            }
        }
        const joinedText = textChunks.join('').trim();
        if (joinedText) {
            enqueueAsyncTextMessage({
                target: rec,
                text: joinedText,
                atName,
                quoteMsgId,
                mentions,
                syntheticMsgId: synMsgId,
            });
        }
        return { message_id: receiptId };
    };
}
