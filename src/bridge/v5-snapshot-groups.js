import { qqSendOptions } from './config-and-token-guard.js';
import { fallbackChannel } from '../runtime-error-telemetry.js';
export function createGroupNotices(services, recordSentMessagesV2) {
    const moderation = createModeration(services.moderation);
    const handleGroupIncreaseNotice = createWelcomeHandler(services.welcome, moderation, recordSentMessagesV2);
    return { ...moderation, handleGroupIncreaseNotice };
}
function createModeration(deps) {
    const { getSelfUserId, isGroupSessionKey, getSocialV2, saveSocialV2State, canonicalV2Key, getSocialV2State, log, appendActivity, clearSocialV2Timers, cancelSocialTimers, drainPromptQueue, getCfg, convKey, allowed, wechatHealth, isLiftBanEvent, } = deps;
    function hasAtAllWithoutExplicitSelf(segments, selfId) {
        if (!Array.isArray(segments) || !segments.length)
            return false;
        const sid = String(selfId || getSelfUserId() || '').trim();
        let hasAll = false;
        let hasExplicitSelf = false;
        for (const seg of segments) {
            if (!seg || seg.type !== 'at')
                continue;
            const qq = String(seg.data?.qq ?? '')
                .trim()
                .toLowerCase();
            if (qq === 'all')
                hasAll = true;
            else if (sid && qq === sid)
                hasExplicitSelf = true;
        }
        return hasAll && !hasExplicitSelf;
    }
    const groupMutedFallback = new Map();
    function isGroupMutedNow(key) {
        if (!isGroupSessionKey(key))
            return false;
        const now = Date.now();
        const stV2 = getSocialV2().conversations.get(key);
        if (stV2 && stV2.mutedUntil > 0) {
            if (stV2.mutedUntil > now)
                return true;
            stV2.mutedUntil = 0;
            saveSocialV2State({ key });
        }
        const fb = groupMutedFallback.get(key) || 0;
        if (fb > now)
            return true;
        if (fb > 0)
            groupMutedFallback.delete(key);
        return false;
    }
    function markGroupMuted(key, durationSec, reason = 'group_ban') {
        const cKey = canonicalV2Key(key);
        if (!cKey || !isGroupSessionKey(cKey))
            return;
        const durMs = Math.max(0, Number(durationSec) || 0) * 1000;
        const stV2 = getSocialV2State(cKey);
        if (durMs <= 0) {
            stV2.mutedUntil = 0;
            groupMutedFallback.delete(cKey);
            saveSocialV2State({ key });
            log(`[mute-guard] 🔓 ${cKey} 已解除禁言（进入礼貌静默退避态，等待群内显式 @ 激活）`);
            appendActivity(`${cKey} 已解除禁言（等待显式 @ 激活）`);
            return;
        }
        const until = Date.now() + durMs;
        stV2.mutedUntil = until;
        stV2.postMuteWaitExplicitAt = true;
        groupMutedFallback.set(cKey, until);
        clearSocialV2Timers(cKey);
        cancelSocialTimers(cKey);
        drainPromptQueue(cKey, '群聊处于禁言期，已自动取消排队唤醒');
        saveSocialV2State({ key });
        const mins = Math.max(1, Math.round(durMs / 60000));
        log(`[mute-guard] 🔇 ${cKey} 触发禁言自动退避（约 ${mins} 分钟，原因=${reason}），已挂起该群一切唤醒防空耗额度`);
        appendActivity(`${cKey} 禁言自动退避 ${mins} 分钟（暂停唤醒）`);
    }
    function handleGroupBanNotice(event) {
        if (!event || event.notice_type !== 'group_ban')
            return;
        const gid = event.group_id ?? event.groupId;
        if (gid == null)
            return;
        const cfg = getCfg();
        const channel = event?._channel === 'wechat' ? 'wechat' : 'qq';
        const key = convKey('group', String(gid), channel);
        if (!allowed('group', gid, cfg, channel))
            return;
        const targetUid = String(event.user_id ?? '');
        const selfId = String(event.self_id ?? (channel === 'wechat' ? wechatHealth.selfId : getSelfUserId()) ?? '');
        if (targetUid !== '0' && (!selfId || targetUid !== selfId))
            return;
        const sub = String(event.sub_type || '').toLowerCase();
        const duration = Number(event.duration) || 0;
        const lift = typeof isLiftBanEvent === 'function'
            ? isLiftBanEvent(sub, duration)
            : sub === 'lift_ban' || (sub !== 'ban' && duration <= 0);
        if (lift) {
            markGroupMuted(key, 0, 'OneBot lift_ban');
        }
        else {
            const effectiveSec = duration > 0 ? duration : 12 * 3600;
            markGroupMuted(key, effectiveSec, targetUid === '0' ? '全员禁言' : '机器人被禁言');
        }
    }
    function handleGroupDecreaseNotice(event) {
        if (!event || event.notice_type !== 'group_decrease')
            return;
        const gid = event.group_id ?? event.groupId;
        const uid = event.user_id ?? event.userId;
        if (gid == null)
            return;
        const channel = event?._channel === 'wechat' ? 'wechat' : 'qq';
        const selfId = String(event.self_id ?? (channel === 'wechat' ? wechatHealth.selfId : getSelfUserId()) ?? '');
        const sub = String(event.sub_type || '').toLowerCase();
        const isSelfLeft = sub === 'kick_me' || (selfId && uid != null && String(uid) === selfId);
        if (!isSelfLeft)
            return;
        const key = convKey('group', String(gid), channel);
        const cKey = canonicalV2Key(key);
        groupMutedFallback.delete(key);
        if (cKey)
            groupMutedFallback.delete(cKey);
        const st = getSocialV2().conversations.get(cKey || key);
        if (st) {
            st.notInGroup = true;
            st.bootstrapSent = false;
            st.mutedUntil = 0;
            st.postMuteWaitExplicitAt = false;
            clearSocialV2Timers(cKey || key);
            cancelSocialTimers(cKey || key);
            saveSocialV2State({ key: cKey || key });
        }
    }
    return {
        hasAtAllWithoutExplicitSelf,
        groupMutedFallback,
        isGroupMutedNow,
        markGroupMuted,
        handleGroupBanNotice,
        handleGroupDecreaseNotice,
    };
}
function groupIncreaseIds(event) {
    if (!event || event.notice_type !== 'group_increase')
        return;
    const gid = event.group_id ?? event.groupId;
    const uid = event.user_id ?? event.userId;
    if (gid == null || uid == null)
        return;
    return { gid, uid };
}
function createWelcomeHandler(deps, { groupMutedFallback, isGroupMutedNow }, recordSentMessagesV2) {
    const { getCfg, getCurrentMode, getJoinRequestManager, convKey, wechatHealth, getSelfUserId, canonicalV2Key, getSocialV2, saveSocialV2State, allowed, modeAllowed, shouldBlockSilentReply, shouldWelcomeGroupSession, resolveGroupMemberName, getBot, sanitizeDisplayName, groupWelcomeTracker, appendSocialV2Message, appendActivity, getSocialV2State, scheduleWakeV2, captureSendGuard, text, withTimeout, getBotForKey, SEND_TIMEOUT_MS, rememberSelfSentMessageId, log, } = deps;
    async function handleGroupIncreaseNotice(event) {
        const ids = groupIncreaseIds(event);
        if (!ids)
            return;
        const { gid, uid } = ids;
        const cfg = getCfg();
        const currentMode = getCurrentMode();
        const channel = event?._channel === 'wechat' ? 'wechat' : 'qq';
        if (channel === 'qq') {
            try {
                getJoinRequestManager?.()?.markExternalGroupIncrease?.(gid, uid, event.operator_id ?? '');
            }
            catch (cause) {
                fallbackChannel.publish('bridge.social-v2-snapshot-and-notices:fallback:handleGroupIncreaseNotice.markExternalGroupIncrease', cause);
            }
        }
        const key = convKey('group', String(gid), channel);
        const memberId = String(uid);
        const selfId = event.self_id ?? (channel === 'wechat' ? wechatHealth.selfId : getSelfUserId());
        const selfIdNow = String(selfId ?? '');
        if (selfIdNow && memberId === selfIdNow) {
            const cKey = canonicalV2Key(key);
            groupMutedFallback.delete(key);
            if (cKey)
                groupMutedFallback.delete(cKey);
            const stSelf = getSocialV2().conversations.get(cKey || key);
            if (stSelf) {
                stSelf.notInGroup = false;
                stSelf.bootstrapSent = false;
                stSelf.mutedUntil = 0;
                stSelf.postMuteWaitExplicitAt = false;
                saveSocialV2State({ key: cKey || key });
            }
            return;
        }
        if (!allowed('group', gid, cfg, channel))
            return;
        if (!modeAllowed(key, 'group', String(gid), cfg, currentMode, channel))
            return;
        if (shouldBlockSilentReply(key) || isGroupMutedNow(key))
            return;
        const welcomeCfg = cfg.socialV2?.groupWelcome;
        if (typeof shouldWelcomeGroupSession === 'function') {
            if (!shouldWelcomeGroupSession(welcomeCfg, key))
                return;
        }
        else if (!welcomeCfg?.enabled) {
            return;
        }
        let nickname = '';
        try {
            nickname = (await resolveGroupMemberName(Number(gid), memberId, channel)) || '';
        }
        catch (cause) {
            fallbackChannel.publish('bridge.social-v2-snapshot-and-notices:fallback:handleGroupIncreaseNotice.resolveGroupMemberName', cause);
        }
        if (!nickname && channel === 'qq') {
            try {
                const stranger = await getBot().call('get_stranger_info', { user_id: Number(uid) }, { timeoutMs: 3000 });
                nickname = sanitizeDisplayName(stranger?.nickname || '') || '';
            }
            catch (cause) {
                fallbackChannel.publish('bridge.social-v2-snapshot-and-notices:fallback:handleGroupIncreaseNotice.call', cause);
            }
        }
        const res = groupWelcomeTracker.evaluate({
            groupId: gid,
            userId: uid,
            selfId,
            nickname,
            rawCfg: welcomeCfg,
        });
        if (!res.shouldWelcome)
            return;
        if (res.mode === 'ai' && currentMode === 'reserved2' && !getSocialV2().paused) {
            const displayName = sanitizeDisplayName(nickname) || `QQ ${uid}`;
            const welcomeText = `[新人入群] ${displayName} (${uid}) 刚刚加入了群聊`;
            appendSocialV2Message(key, '系统', welcomeText, welcomeText, false, false, null, [], memberId, []);
            appendActivity(`${key} 新人入群（AI 欢迎触发）：${displayName} (${uid})`);
            const st = getSocialV2State(key);
            if (!st.bootstrapSent) {
                st.bootstrapSent = true;
                saveSocialV2State();
                scheduleWakeV2(key, 'bootstrap');
            }
            else {
                scheduleWakeV2(key, 'group_increase');
            }
            return;
        }
        if (res.mode === 'template') {
            const assertSendAllowed = captureSendGuard(key, { ai: false, explicitAllow: true });
            try {
                assertSendAllowed();
                const segs = [{ type: 'at', data: { qq: memberId } }, text(' ' + res.text)];
                const sent = await withTimeout(getBotForKey(key).sendGroupMessage(Number(gid), segs, qqSendOptions('group', SEND_TIMEOUT_MS, channel)), SEND_TIMEOUT_MS, `群欢迎 ${key}`);
                rememberSelfSentMessageId(key, sent?.message_id);
                const rMsg = `@${nickname || uid} ${res.text}`;
                const rec = [rMsg];
                if (sent?.message_id != null)
                    rec.messageIds = [String(sent.message_id)];
                recordSentMessagesV2(key, rec);
                log(`[group-welcome] 已发送入群欢迎 ${key} -> ${uid}: ${res.text}`);
                appendActivity(`${key} 新人入群欢迎（0 Token 模板）：${nickname || uid}`);
            }
            catch (err) {
                log(`[group-welcome] 发送入群欢迎失败 ${key}:`, err instanceof Error ? err.message : err);
            }
        }
    }
    return handleGroupIncreaseNotice;
}
