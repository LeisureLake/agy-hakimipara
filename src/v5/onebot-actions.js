import { EventEmitter } from 'node:events';
import { normalizeMessage } from './onebot-messages.js';
export class OneBotActions extends EventEmitter {
    raw(action, params = {}, options = {}) {
        return this.call(action, params, options);
    }
    // ── 常用类型化方法封装 ─────────────────────────────────────────────────────
    getLoginInfo(options) {
        return this.call('get_login_info', {}, options);
    }
    getStatus(options) {
        return this.call('get_status', {}, options);
    }
    getVersionInfo(options) {
        return this.call('get_version_info', {}, options);
    }
    async setInputStatus(userId, eventType = 1, options = {}) {
        if (this._inputStatusUnsupported)
            return null;
        const uid = String(userId ?? '').trim();
        if (!uid || !/^\d+$/.test(uid))
            return null;
        try {
            return await this.call('set_input_status', {
                user_id: uid,
                event_type: Number(eventType) || 1,
            }, { timeoutMs: 800, ...options });
        }
        catch (err) {
            const msg = String(err?.message ?? err ?? '');
            const rc = Number(err?.retcode);
            if ([1404, 10002, 10004, 404].includes(rc) ||
                /10002|1404|404|unsupported|not[_\s-]*found|不支持|未知动作/i.test(msg)) {
                this._inputStatusUnsupported = true;
            }
            return null;
        }
    }
    sendPrivateMessage(userId, message, options = {}) {
        return this.call('send_private_msg', {
            user_id: Number.isFinite(Number(userId)) ? Number(userId) : userId,
            message: normalizeMessage(message),
            ...(options.autoEscape !== undefined ? { auto_escape: options.autoEscape } : {}),
        }, options);
    }
    sendGroupMessage(groupId, message, options = {}) {
        return this.call('send_group_msg', {
            group_id: Number.isFinite(Number(groupId)) ? Number(groupId) : groupId,
            message: normalizeMessage(message),
            ...(options.autoEscape !== undefined ? { auto_escape: options.autoEscape } : {}),
        }, options);
    }
    getMessage(messageId, options) {
        const strId = String(messageId ?? '').trim();
        const normId = /^-?\d+$/.test(strId) && Number.isSafeInteger(Number(strId)) ? Number(strId) : messageId;
        return this.call('get_msg', { message_id: normId }, options);
    }
    getFriendList(options) {
        return this.call('get_friend_list', {}, options);
    }
    getGroupList(options) {
        return this.call('get_group_list', { ...(options?.noCache ? { no_cache: true } : {}) }, options);
    }
    getGroupMemberList(groupId, options) {
        return this.call('get_group_member_list', {
            group_id: Number.isFinite(Number(groupId)) ? Number(groupId) : groupId,
            ...(options?.noCache ? { no_cache: true } : {}),
        }, options);
    }
    getGroupMemberInfo(groupId, userId, options) {
        return this.call('get_group_member_info', {
            group_id: Number.isFinite(Number(groupId)) ? Number(groupId) : groupId,
            user_id: Number.isFinite(Number(userId)) ? Number(userId) : userId,
            ...(options?.noCache ? { no_cache: true } : {}),
        }, options);
    }
    getImage(params, options) {
        return this.call('get_image', params, options);
    }
    fetchFaceEntity(faceId, options = {}) {
        return this.call('fetch_face_entity', { face_id: faceId, refresh: options.refresh ?? false }, options);
    }
    /** 对指定消息贴/取消表情回应（NapCat / LLOneBot 扩展接口）。 */
    setMsgEmojiLike(messageId, emojiId, set = true, options = {}) {
        const strId = String(messageId ?? '').trim();
        const normId = /^-?\d+$/.test(strId) && Number.isSafeInteger(Number(strId)) ? Number(strId) : strId;
        return this.call('set_msg_emoji_like', {
            message_id: normId,
            emoji_id: String(emojiId ?? '').trim(),
            set: Boolean(set),
        }, options);
    }
    /** 撤回指定消息（OneBot v11 标准接口）。 */
    deleteMsg(messageId, options = {}) {
        const strId = String(messageId ?? '').trim();
        const normId = /^-?\d+$/.test(strId) && Number.isSafeInteger(Number(strId)) ? Number(strId) : strId;
        return this.call('delete_msg', { message_id: normId }, options);
    }
    /** 处理加群请求／邀群请求（OneBot v11 标准接口）。 */
    setGroupAddRequest(flag, subType = 'add', approve = true, reason = '', options = {}) {
        const payload = {
            flag: String(flag ?? '').trim(),
            sub_type: String(subType || 'add').trim(),
            approve: Boolean(approve),
        };
        const cleanReason = String(reason ?? '')
            .trim()
            .slice(0, 120);
        if (!payload.approve && cleanReason)
            payload.reason = cleanReason;
        return this.call('set_group_add_request', payload, options);
    }
    /** 处理加好友请求（OneBot v11 标准接口）。 */
    setFriendAddRequest(flag, approve = true, remark = '', options = {}) {
        const payload = {
            flag: String(flag ?? '').trim(),
            approve: Boolean(approve),
        };
        const cleanRemark = String(remark ?? '')
            .trim()
            .slice(0, 64);
        if (payload.approve && cleanRemark)
            payload.remark = cleanRemark;
        return this.call('set_friend_add_request', payload, options);
    }
    /** 拉取群系统消息（离线加群/邀群申请对账）。 */
    getGroupSystemMsg(options = {}) {
        return this.call('get_group_system_msg', {}, options);
    }
    /** 单人禁言 / 解禁（durationSec=0 为解禁）。 */
    setGroupBan(groupId, userId, durationSec = 600, options = {}) {
        return this.call('set_group_ban', {
            group_id: Number(groupId),
            user_id: Number(userId),
            duration: Math.max(0, Math.min(30 * 86400, Math.round(Number(durationSec) || 0))),
        }, options);
    }
    /** 群组踢人。 */
    setGroupKick(groupId, userId, rejectAddRequest = false, options = {}) {
        return this.call('set_group_kick', {
            group_id: Number(groupId),
            user_id: Number(userId),
            reject_add_request: Boolean(rejectAddRequest),
        }, options);
    }
    /** 设置群名片（card 为空串表示取消群名片）。 */
    setGroupCard(groupId, userId, card = '', options = {}) {
        return this.call('set_group_card', {
            group_id: Number(groupId),
            user_id: Number(userId),
            card: String(card ?? '')
                .trim()
                .slice(0, 60),
        }, options);
    }
}
