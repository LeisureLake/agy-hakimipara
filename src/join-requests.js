import { openJoinRequestStore, createRequestLookup, createRequestWriter } from './v5/join-storage.js';
import { PROCESSING_TIMEOUT_MS, fallbackChannel, evaluateJoinRequestPolicy, parseDurationToSeconds, parseOwnerModerationCommand, } from './v5/join-policy.js';
export { DEFAULT_JOIN_REQUESTS_CONFIG, normalizeJoinRequestsConfig, extractAnswerForMatching, evaluateJoinRequestPolicy, parseDurationToSeconds, parseOwnerModerationCommand, } from './v5/join-policy.js';
function claimJoinRequest(target, { db, formatRow }) {
    // 1. BEGIN IMMEDIATE 原子抢占 + 单调递增 Fencing Token
    let claimToken = 0;
    db.exec('BEGIN IMMEDIATE');
    try {
        const fresh = db.prepare('SELECT * FROM join_requests WHERE id = ?').get(target.id);
        if (!fresh) {
            db.exec('ROLLBACK');
            return { ok: false, statusCode: 404, error: '申请记录不存在' };
        }
        if (fresh.status === 'approved' || fresh.status === 'rejected') {
            db.exec('ROLLBACK');
            return {
                ok: false,
                conflict: true,
                statusCode: 409,
                error: `该申请 [${fresh.short_code}] 已被处理（状态：${fresh.status}，来源：${fresh.decision_source || '未知'}）`,
                item: formatRow(fresh),
            };
        }
        const now = Date.now();
        if (fresh.status === 'processing' && now - Number(fresh.updated_at) < PROCESSING_TIMEOUT_MS) {
            db.exec('ROLLBACK');
            return {
                ok: false,
                conflict: true,
                statusCode: 409,
                error: `该申请 [${fresh.short_code}] 正在处理中，请勿重复提交`,
                item: formatRow(fresh),
            };
        }
        claimToken = Math.max(now, Number(fresh.updated_at || 0) + 1);
        db.prepare(`UPDATE join_requests SET status = 'processing', updated_at = ? WHERE id = ?`).run(claimToken, fresh.id);
        db.exec('COMMIT');
    }
    catch (err) {
        try {
            db.exec('ROLLBACK');
        }
        catch (cause) {
            fallbackChannel.publish('join-requests:fallback:executeDecision.exec', cause);
        }
        throw err;
    }
    return claimToken;
}
function createRequestDecision(store, { locateRequest, renderFriendRemark }) {
    const { db, formatRow, getPolicy, getBot, bus, appendActivity } = store;
    async function executeDecision(targetIdentifier, { approve = true, reason = '', remark = '', decisionSource = 'console', operatorId = '', groupIdScope = '', } = {}) {
        const located = locateRequest(targetIdentifier, {
            statusFilter: !targetIdentifier ? 'pending' : '',
            groupId: String(groupIdScope),
        });
        if (located.ambiguous) {
            return {
                ok: false,
                ambiguous: located.ambiguous,
                statusCode: 409,
                error: `当前有 ${located.ambiguous.length} 条待审申请，请指定编号（例如：#准 ${located.ambiguous[0].shortCode}）`,
            };
        }
        const target = located.item;
        if (!target) {
            return { ok: false, statusCode: 404, error: '未找到匹配的待处理申请记录' };
        }
        if (groupIdScope && target.reqKind !== 'friend_add' && target.groupId !== String(groupIdScope)) {
            return { ok: false, statusCode: 403, error: '安全拦截：群聊内禁止跨群审批其他群的入群申请' };
        }
        const claimToken = claimJoinRequest(target, store);
        if (typeof claimToken !== 'number')
            return claimToken;
        const policy = getPolicy();
        const cleanReason = (!approve ? String(reason ?? '').trim() || policy.defaultRejectReason : '').slice(0, 120);
        const cleanRemark = approve && target.reqKind === 'friend_add'
            ? renderFriendRemark(policy.friendRemarkTemplate, target, remark)
            : '';
        const bot = getBot?.();
        if (!bot) {
            const finTs = Math.max(Date.now(), claimToken + 1);
            db.prepare(`
        UPDATE join_requests
        SET status = 'failed', error_msg = 'OneBot 尚未连接', updated_at = ?
        WHERE id = ? AND status = 'processing' AND updated_at = ?
      `).run(finTs, target.id, claimToken);
            return { ok: false, statusCode: 503, error: 'OneBot 尚未连接，无法下发审批结果' };
        }
        try {
            if (target.reqKind === 'friend_add') {
                if (typeof bot.setFriendAddRequest === 'function') {
                    await bot.setFriendAddRequest(target.flag, Boolean(approve), cleanRemark, { timeoutMs: 8000 });
                }
                else {
                    await bot.call('set_friend_add_request', {
                        flag: target.flag,
                        approve: Boolean(approve),
                        ...(approve && cleanRemark ? { remark: cleanRemark } : {}),
                    }, { timeoutMs: 8000 });
                }
            }
            else {
                const sub = target.subType === 'invite' ? 'invite' : 'add';
                if (typeof bot.setGroupAddRequest === 'function') {
                    await bot.setGroupAddRequest(target.flag, sub, Boolean(approve), cleanReason, { timeoutMs: 8000 });
                }
                else {
                    await bot.call('set_group_add_request', {
                        flag: target.flag,
                        sub_type: sub,
                        approve: Boolean(approve),
                        ...(!approve && cleanReason ? { reason: cleanReason } : {}),
                    }, { timeoutMs: 8000 });
                }
            }
            const finTs = Math.max(Date.now(), claimToken + 1);
            const nextStatus = approve ? 'approved' : 'rejected';
            const res = db
                .prepare(`
        UPDATE join_requests
        SET status = ?, decision_source = ?, operator_id = ?, reject_reason = ?, friend_remark = ?, error_msg = '', handled_at = ?, updated_at = ?
        WHERE id = ? AND status = 'processing' AND updated_at = ?
      `)
                .run(nextStatus, String(decisionSource || 'console'), String(operatorId || ''), cleanReason, cleanRemark, finTs, finTs, target.id, claimToken);
            const finalRow = formatRow(db.prepare('SELECT * FROM join_requests WHERE id = ?').get(target.id));
            if (res.changes === 0 || !finalRow) {
                return {
                    ok: false,
                    conflict: true,
                    statusCode: 409,
                    error: '审批状态已被并发更新覆盖',
                    item: finalRow,
                };
            }
            bus.emit('change', { type: 'handled', item: finalRow });
            appendActivity(`申请审批 [${finalRow.shortCode}] ${nextStatus === 'approved' ? '通过' : '拒绝'} (${finalRow.reqKind}, user=${finalRow.userId}, source=${decisionSource})`);
            return { ok: true, item: finalRow };
        }
        catch (err) {
            const errMsg = String(err?.message ?? err).slice(0, 240);
            const finTs = Math.max(Date.now(), claimToken + 1);
            db.prepare(`
        UPDATE join_requests
        SET status = 'failed', error_msg = ?, updated_at = ?
        WHERE id = ? AND status = 'processing' AND updated_at = ?
      `).run(errMsg, finTs, target.id, claimToken);
            const failedRow = formatRow(db.prepare('SELECT * FROM join_requests WHERE id = ?').get(target.id));
            bus.emit('change', { type: 'failed', item: failedRow });
            return { ok: false, statusCode: 502, error: errMsg, item: failedRow };
        }
    }
    return { executeDecision };
}
function createRequestEvents({ formatRow, isEnabled, isGroupAllowed, bus, getPolicy, getCfg, sendToQQ, }, { enrichMetadataFromOneBot, upsertRequestRecord }, { executeDecision }) {
    function formatOwnerDmNotice(item, autoOutcome = null) {
        const kindLabel = item.reqKind === 'friend_add' ? '好友申请' : item.reqKind === 'group_invite' ? '邀群申请' : '入群申请';
        const who = `${item.userName ? `${item.userName}(${item.userId})` : item.userId}${item.qqLevel != null ? ` · Lv.${item.qqLevel}` : ''}`;
        const lines = [`【${kindLabel} #${item.shortCode}】`];
        if (item.reqKind !== 'friend_add') {
            lines.push(`群聊：${item.groupName ? `${item.groupName}(${item.groupId})` : item.groupId}`);
        }
        lines.push(`申请人：${who}`);
        if (item.comment) {
            lines.push(`验证信息：${item.comment.replace(/\s+/g, ' ').slice(0, 140)}`);
        }
        if (autoOutcome?.handled) {
            lines.push(`自动结果：已${autoOutcome.item?.status === 'approved' ? '自动通过' : '自动拒绝'}（规则：${autoOutcome.matchedRule}）`);
        }
        else {
            lines.push(`快捷审批：回复「#准 ${item.shortCode}」秒过，或「#拒 ${item.shortCode} 理由」秒拒（单条待审可直接回 #准 / #拒）。`);
        }
        return lines.join('\n');
    }
    /**
     * OneBot `post_type === 'request'` 旁路摄取入口（0 大模型唤醒）。
     */
    async function handleOneBotRequestEvent(event) {
        if (!isEnabled())
            return { handled: false, reason: 'disabled' };
        if (!event || event.post_type !== 'request')
            return { handled: false, reason: 'not_request' };
        const rType = String(event.request_type ?? '')
            .trim()
            .toLowerCase();
        const flag = String(event.flag ?? event.request_id ?? '').trim();
        const userId = String(event.user_id ?? '').trim();
        if (!flag || !userId)
            return { handled: false, reason: 'missing_flag_or_uid' };
        let reqKind = 'group_add';
        let subType = 'add';
        let groupId = '';
        if (rType === 'friend') {
            reqKind = 'friend_add';
            subType = 'friend';
        }
        else if (rType === 'group') {
            groupId = String(event.group_id ?? '').replace(/\D/g, '');
            if (!groupId || !isGroupAllowed(groupId)) {
                return { handled: false, reason: 'group_not_whitelisted' };
            }
            const rawSub = String(event.sub_type ?? 'add').toLowerCase();
            subType = rawSub.includes('invite') ? 'invite' : 'add';
            reqKind = subType === 'invite' ? 'group_invite' : 'group_add';
        }
        else {
            return { handled: false, reason: 'unsupported_request_type' };
        }
        const enriched = await enrichMetadataFromOneBot({
            reqKind,
            groupId,
            userId,
            groupName: event.group_name || '',
            userName: event.nickname || '',
            qqLevel: event.qq_level ?? event.level ?? null,
        });
        const { item, isNew } = upsertRequestRecord({
            flag,
            reqKind,
            subType,
            groupId,
            groupName: enriched.groupName,
            userId,
            userName: enriched.userName,
            invitorId: event.invitor_id != null ? String(event.invitor_id) : '',
            comment: event.comment || '',
            qqLevel: enriched.qqLevel,
            source: 'ws',
        });
        if (isNew) {
            bus.emit('change', { type: 'new', item });
        }
        const policy = getPolicy();
        let autoOutcome = null;
        if (item.status === 'pending') {
            const evalRes = evaluateJoinRequestPolicy({
                reqKind,
                groupId,
                comment: item.comment,
                qqLevel: item.qqLevel,
                policy,
            });
            if (evalRes.decision === 'approve' || evalRes.decision === 'reject') {
                const execRes = await executeDecision(item.shortCode, {
                    approve: evalRes.decision === 'approve',
                    reason: evalRes.reason,
                    decisionSource: 'auto_rule',
                    operatorId: evalRes.matchedRule,
                });
                if (execRes.ok) {
                    autoOutcome = { handled: true, matchedRule: evalRes.matchedRule, item: execRes.item };
                }
            }
        }
        const ownerQQ = String(getCfg()?.ownerQQ ?? '').trim();
        if (policy.notifyOwnerDm && ownerQQ && (isNew || autoOutcome?.handled)) {
            const latestItem = autoOutcome?.item || item;
            const dmKey = `qq:private:${ownerQQ}`;
            void sendToQQ(dmKey, formatOwnerDmNotice(latestItem, autoOutcome), { ai: false }).catch((cause) => fallbackChannel.publish('join-requests:notify:handleOneBotRequestEvent.sendToQQ', cause));
        }
        return { handled: true, isNew, item: autoOutcome?.item || item, autoOutcome };
    }
    return { handleOneBotRequestEvent };
}
function createRequestSync({ isEnabled, db, bus, getBot, isGroupAllowed, formatRow }, { upsertRequestRecord }) {
    /**
     * 群成员增加外部收敛：其他管理员在手机 QQ 客户端直接同意入群后，自动将对应 pending 单标记为 approved(external)。
     */
    function markExternalGroupIncrease(groupId, userId, operatorId = '') {
        if (!isEnabled())
            return 0;
        const cleanGid = String(groupId ?? '').replace(/\D/g, '');
        const cleanUid = String(userId ?? '').trim();
        if (!cleanGid || !cleanUid)
            return 0;
        const now = Date.now();
        const res = db
            .prepare(`
      UPDATE join_requests
      SET status = 'approved', decision_source = 'external', operator_id = ?, handled_at = ?, updated_at = ?
      WHERE req_kind = 'group_add' AND group_id = ? AND user_id = ? AND status IN ('pending', 'failed')
    `)
            .run(String(operatorId ?? ''), now, now, cleanGid, cleanUid);
        if (res.changes > 0) {
            bus.emit('change', { type: 'external', groupId: cleanGid, userId: cleanUid, count: res.changes });
        }
        return Number(res.changes) || 0;
    }
    /**
     * OneBot WS 连接/重连成功（或控制台点「同步系统消息」）时对账离线未处理入群/邀群请求。
     */
    async function syncFromOneBot() {
        if (!isEnabled())
            return { ok: false, error: '入群与好友审批物理总开关未开启', added: 0 };
        const bot = getBot?.();
        if (!bot)
            return { ok: false, error: 'OneBot 尚未连接', added: 0 };
        const sys = (typeof bot.getGroupSystemMsg === 'function'
            ? await bot.getGroupSystemMsg({ timeoutMs: 8000 })
            : await bot.call('get_group_system_msg', {}, { timeoutMs: 8000 }));
        const joinList = Array.isArray(sys?.join_requests) ? sys.join_requests : [];
        const inviteList = Array.isArray(sys?.invited_requests)
            ? sys.invited_requests
            : Array.isArray(sys?.InvitedRequest)
                ? sys.InvitedRequest
                : [];
        let added = 0;
        const processRaw = async (entry, isInvite) => {
            if (!entry || entry.checked === true)
                return;
            const flag = String(entry.request_id ?? entry.flag ?? '').trim();
            const gid = String(entry.group_id ?? '').replace(/\D/g, '');
            const uid = String((isInvite ? (entry.invitor_uin ?? entry.user_id) : (entry.requester_uin ?? entry.user_id)) ?? '').trim();
            if (!flag || !gid || !uid || !isGroupAllowed(gid))
                return;
            const uName = String(entry.requester_nick ?? entry.invitor_nick ?? entry.nickname ?? '').trim();
            const gName = String(entry.group_name ?? '').trim();
            const comment = String(entry.message ?? entry.comment ?? '').trim();
            const { isNew } = upsertRequestRecord({
                flag,
                reqKind: isInvite ? 'group_invite' : 'group_add',
                subType: isInvite ? 'invite' : 'add',
                groupId: gid,
                groupName: gName,
                userId: uid,
                userName: uName,
                invitorId: isInvite ? uid : String(entry.invitor_uin ?? ''),
                comment,
                source: 'sync',
            });
            if (isNew)
                added += 1;
        };
        for (const r of joinList)
            await processRaw(r, false);
        for (const r of inviteList)
            await processRaw(r, true);
        const pulled = joinList.length + inviteList.length;
        if (added > 0)
            bus.emit('change', { type: 'synced', pulled, added });
        return { ok: true, pulled, added };
    }
    function listRequests({ status = '', reqKind = '', groupId = '', query = '', limit = 50, offset = 0, } = {}) {
        const where = [];
        const args = [];
        if (status && status !== 'all') {
            where.push('status = ?');
            args.push(String(status));
        }
        if (reqKind && reqKind !== 'all') {
            where.push('req_kind = ?');
            args.push(String(reqKind));
        }
        if (groupId) {
            where.push('group_id = ?');
            args.push(String(groupId).replace(/\D/g, ''));
        }
        const q = String(query ?? '').trim();
        if (q) {
            const like = `%${q}%`;
            where.push('(short_code LIKE ? OR user_id LIKE ? OR user_name LIKE ? OR group_id LIKE ? OR group_name LIKE ? OR comment LIKE ?)');
            args.push(like, like, like, like, like, like);
        }
        const lim = Math.min(200, Math.max(1, Number(limit) || 50));
        const off = Math.max(0, Number(offset) || 0);
        const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
        const rows = db
            .prepare(`SELECT * FROM join_requests ${whereSql} ORDER BY id DESC LIMIT ? OFFSET ?`)
            .all(...args, lim, off);
        const countsRaw = db.prepare(`SELECT status, COUNT(*) AS cnt FROM join_requests GROUP BY status`).all();
        const counts = { pending: 0, processing: 0, approved: 0, rejected: 0, failed: 0, total: 0 };
        for (const c of countsRaw) {
            const n = Number(c.cnt) || 0;
            if (typeof c.status === 'string' && Object.hasOwn(counts, c.status))
                counts[c.status] = n;
            counts.total += n;
        }
        return {
            items: rows.map((row) => formatRow(row)),
            counts,
        };
    }
    return { listRequests, markExternalGroupIncrease, syncFromOneBot };
}
function createBatchActions({ db }, { executeDecision }) {
    async function batchDecide({ ids = [], approve = true, reason = '', operatorId = 'console' } = {}) {
        const targets = Array.isArray(ids) ? ids.slice(0, 50) : [];
        const results = [];
        for (const tid of targets) {
            const r = await executeDecision(tid, {
                approve,
                reason,
                decisionSource: 'console_batch',
                operatorId,
            });
            results.push({ target: tid, ok: r.ok, statusCode: r.statusCode || 200, error: r.error || '' });
        }
        return {
            ok: true,
            total: results.length,
            succeeded: results.filter((x) => x.ok).length,
            results,
        };
    }
    function clearHandledRequests({ beforeDays = 0 } = {}) {
        const days = Number(beforeDays) > 0 ? Number(beforeDays) : 0;
        if (days > 0) {
            const cutoff = Date.now() - days * 86_400_000;
            const res = db
                .prepare(`DELETE FROM join_requests WHERE status NOT IN ('pending', 'processing') AND updated_at < ?`)
                .run(cutoff);
            return Number(res.changes) || 0;
        }
        const res = db.prepare(`DELETE FROM join_requests WHERE status NOT IN ('pending', 'processing')`).run();
        return Number(res.changes) || 0;
    }
    return { batchDecide, clearHandledRequests };
}
function authorizeGroupAction(cleanGid, cleanUid, action, actorRole, sessionKey, { isGroupAllowed, getCfg, getSelfUserId, isOwnerUser, botPermissions, }) {
    if (!cleanGid || !cleanUid) {
        return { ok: false, statusCode: 400, error: '缺少有效的群号 groupId 或目标成员 QQ 号' };
    }
    if (!isGroupAllowed(cleanGid)) {
        return { ok: false, statusCode: 403, error: `群聊 ${cleanGid} 不在当前白名单允许范围内` };
    }
    const ownerQQ = String(getCfg()?.ownerQQ ?? '').trim();
    const selfUid = String(getSelfUserId?.() ?? '').trim();
    const isTargetOwner = cleanUid === ownerQQ || Boolean(typeof isOwnerUser === 'function' && isOwnerUser(cleanUid, 'qq'));
    if ((action === 'mute' || action === 'kick') && (isTargetOwner || (selfUid && cleanUid === selfUid))) {
        return { ok: false, statusCode: 403, error: '安全护栏：严禁对主人账号或机器人自身执行禁言/踢出操作' };
    }
    const permKeyMap = {
        mute: 'muteMember',
        unmute: 'muteMember',
        kick: 'kickMember',
        set_card: 'setGroupCard',
    };
    const permAction = permKeyMap[action ?? ''];
    if (!permAction) {
        return { ok: false, statusCode: 400, error: `未知的群管动作: ${action}` };
    }
    if (botPermissions && typeof botPermissions.evaluate === 'function') {
        const check = botPermissions.evaluate({
            action: permAction,
            actorRole,
            groupId: cleanGid,
            sessionKey: sessionKey || `qq:group:${cleanGid}`,
        });
        if (!check.allowed) {
            return {
                ok: false,
                statusCode: 403,
                permissionBlocked: true,
                error: `${check.reason}（可在控制台「访问与安全 → 22 项细粒度动作权限表」中为 ${actorRole === 'owner' ? '管理员' : '对应角色'} 或单群开启）`,
            };
        }
    }
}
function createGroupActions(store) {
    const { getBot, appendActivity } = store; /**
     * 主动群管动作统一执行器（供主人 0-Token 指令与按需暴露的 qq_group_admin MCP 工具共用）。
     * 强制执行 `botPermissions.evaluate` 三维权限矩阵校验与防踢/禁言主人及机器人自身保护。
     */
    async function executeGroupAdminAction({ groupId, targetUserId, action, // 'mute' | 'unmute' | 'kick' | 'set_card'
    durationSec = 600, rejectAddRequest = false, card = '', actorRole = 'owner', sessionKey = '', } = {}) {
        const cleanGid = String(groupId ?? '').replace(/\D/g, '');
        const cleanUid = String(targetUserId ?? '').replace(/\D/g, '');
        const denied = authorizeGroupAction(cleanGid, cleanUid, action, actorRole, sessionKey, store);
        if (denied)
            return denied;
        const bot = getBot?.();
        if (!bot) {
            return { ok: false, statusCode: 503, error: 'OneBot 尚未连接' };
        }
        try {
            if (action === 'mute') {
                let rawSec = 600;
                if (typeof durationSec === 'number' && Number.isFinite(durationSec)) {
                    rawSec = durationSec > 0 ? durationSec : 600;
                }
                else if (typeof durationSec === 'string') {
                    const trimmed = durationSec.trim();
                    if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
                        const n = Number(trimmed);
                        rawSec = n > 0 ? n : 600;
                    }
                    else if (trimmed) {
                        const parsedSec = parseDurationToSeconds(trimmed, 600);
                        rawSec = parsedSec && parsedSec > 0 ? parsedSec : 600;
                    }
                }
                const dur = Math.max(60, Math.min(30 * 86400, Math.round(rawSec)));
                if (typeof bot.setGroupBan === 'function')
                    await bot.setGroupBan(cleanGid, cleanUid, dur, { timeoutMs: 8000 });
                else
                    await bot.call('set_group_ban', { group_id: Number(cleanGid), user_id: Number(cleanUid), duration: dur }, { timeoutMs: 8000 });
                appendActivity(`群管动作: 群 ${cleanGid} 禁言 ${cleanUid} (${dur}s, role=${actorRole})`);
                return { ok: true, action: 'mute', groupId: cleanGid, targetUserId: cleanUid, durationSec: dur };
            }
            if (action === 'unmute') {
                if (typeof bot.setGroupBan === 'function')
                    await bot.setGroupBan(cleanGid, cleanUid, 0, { timeoutMs: 8000 });
                else
                    await bot.call('set_group_ban', { group_id: Number(cleanGid), user_id: Number(cleanUid), duration: 0 }, { timeoutMs: 8000 });
                appendActivity(`群管动作: 群 ${cleanGid} 解禁 ${cleanUid} (role=${actorRole})`);
                return { ok: true, action: 'unmute', groupId: cleanGid, targetUserId: cleanUid };
            }
            if (action === 'kick') {
                if (typeof bot.setGroupKick === 'function')
                    await bot.setGroupKick(cleanGid, cleanUid, Boolean(rejectAddRequest), { timeoutMs: 8000 });
                else
                    await bot.call('set_group_kick', {
                        group_id: Number(cleanGid),
                        user_id: Number(cleanUid),
                        reject_add_request: Boolean(rejectAddRequest),
                    }, { timeoutMs: 8000 });
                appendActivity(`群管动作: 群 ${cleanGid} 踢出 ${cleanUid} (rejectAgain=${Boolean(rejectAddRequest)}, role=${actorRole})`);
                return {
                    ok: true,
                    action: 'kick',
                    groupId: cleanGid,
                    targetUserId: cleanUid,
                    rejectAddRequest: Boolean(rejectAddRequest),
                };
            }
            if (action === 'set_card') {
                const cleanCard = String(card ?? '')
                    .trim()
                    .slice(0, 60);
                if (typeof bot.setGroupCard === 'function')
                    await bot.setGroupCard(cleanGid, cleanUid, cleanCard, { timeoutMs: 8000 });
                else
                    await bot.call('set_group_card', { group_id: Number(cleanGid), user_id: Number(cleanUid), card: cleanCard }, { timeoutMs: 8000 });
                appendActivity(`群管动作: 群 ${cleanGid} 修改 ${cleanUid} 群名片为 "${cleanCard}" (role=${actorRole})`);
                return { ok: true, action: 'set_card', groupId: cleanGid, targetUserId: cleanUid, card: cleanCard };
            }
            return { ok: false, statusCode: 400, error: '不支持的动作' };
        }
        catch (err) {
            return {
                ok: false,
                statusCode: 502,
                error: `OneBot 执行群管动作失败：${err?.message ?? err}`,
            };
        }
    }
    return { executeGroupAdminAction };
}
function createOwnerCommands({ isEnabled, sendToQQ }, { executeDecision }, { listRequests }, { executeGroupAdminAction }) {
    /**
     * 进程内主人 0-Token 极速拦截（`#准` / `#拒` / `#待审` + `#禁言` / `#解禁` / `#踢` / `#改名片`）。
     */
    async function tryHandleIncomingOwnerCommand({ key, kind, id, incomingChannel = 'qq', userId, plainContent, rawSegments = [], isOwner = false, }) {
        if (incomingChannel !== 'qq' || !isOwner)
            return { handled: false };
        const parsed = parseOwnerModerationCommand(plainContent, rawSegments);
        if (!parsed)
            return { handled: false };
        if (parsed.category === 'requests') {
            if (!isEnabled()) {
                await sendToQQ(key, '⚠️ 入群与好友审批当前处于物理关闭状态，请先在控制台「访问与安全 → 入群与好友审批」中开启总开关。', { ai: false });
                return { handled: true };
            }
            const groupScope = kind === 'group' ? String(id) : '';
            if (parsed.action === 'list') {
                const { items, counts } = listRequests({ status: 'pending', groupId: groupScope, limit: 10 });
                if (items.length === 0) {
                    await sendToQQ(key, '✅ 当前没有待处理的入群或好友验证申请。', { ai: false });
                    return { handled: true };
                }
                const lines = [`📋 当前待审申请（共 ${counts.pending} 条）：`];
                for (const it of items) {
                    const tag = it.reqKind === 'friend_add' ? '好友' : it.reqKind === 'group_invite' ? '邀群' : `群${it.groupId}`;
                    const msg = it.comment ? ` · 验证:${it.comment.replace(/\s+/g, ' ').slice(0, 36)}` : '';
                    lines.push(`- #${it.shortCode} [${tag}] ${it.userName || it.userId}(${it.userId})${msg}`);
                }
                lines.push('回复「#准 J编号」通过，或「#拒 J编号 理由」拒绝。');
                await sendToQQ(key, lines.join('\n'), { ai: false });
                return { handled: true };
            }
            const approve = parsed.action === 'approve';
            const execRes = await executeDecision(parsed.target, {
                approve,
                reason: parsed.reason || '',
                remark: parsed.remark || '',
                decisionSource: 'owner_cmd',
                operatorId: String(userId || 'owner'),
                groupIdScope: groupScope,
            });
            if (!execRes.ok) {
                await sendToQQ(key, `⚠️ 审批未完成：${execRes.error}`, { ai: false });
                return { handled: true };
            }
            const it = execRes.item;
            await sendToQQ(key, approve
                ? `✅ 已通过 [#${it.shortCode}] ${it.userName || it.userId}(${it.userId}) 的${it.reqKind === 'friend_add' ? '好友' : '入群'}申请${it.friendRemark ? `（备注：${it.friendRemark}）` : ''}。`
                : `🛑 已拒绝 [#${it.shortCode}] ${it.userName || it.userId}(${it.userId}) 的申请${it.rejectReason ? `（理由：${it.rejectReason}）` : ''}。`, { ai: false });
            return { handled: true };
        }
        if (parsed.category === 'group_admin') {
            if (kind !== 'group') {
                await sendToQQ(key, '用法提示：请在目标群聊内使用 #禁言 / #解禁 / #踢 / #改名片 指令（支持直接 @目标成员）。', { ai: false });
                return { handled: true };
            }
            if (!parsed.targetQq) {
                await sendToQQ(key, `用法：#${parsed.action === 'mute' ? '禁言 @成员 10m' : parsed.action === 'unmute' ? '解禁 @成员' : parsed.action === 'kick' ? '踢 @成员 [拉黑]' : '改名片 @成员 新名片'}`, { ai: false });
                return { handled: true };
            }
            let durationSec = 600;
            if (parsed.action === 'mute' && parsed.durationRaw) {
                const d = parseDurationToSeconds(parsed.durationRaw, 600);
                if (d == null) {
                    await sendToQQ(key, '时长格式无效，示例：10m、2h、1d、300s', { ai: false });
                    return { handled: true };
                }
                durationSec = d;
            }
            const modRes = await executeGroupAdminAction({
                groupId: id,
                targetUserId: parsed.targetQq,
                action: parsed.action,
                durationSec,
                rejectAddRequest: parsed.rejectAgain,
                card: parsed.card,
                actorRole: 'owner',
                sessionKey: key,
            });
            if ('error' in modRes) {
                await sendToQQ(key, `⚠️ ${modRes.error}`, { ai: false });
                return { handled: true };
            }
            const replyMap = {
                mute: `🔇 已将 ${parsed.targetQq} 禁言 ${Math.round(modRes.durationSec / 60) || 1} 分钟。`,
                unmute: `🔊 已解除 ${parsed.targetQq} 的禁言。`,
                kick: `👢 已将 ${parsed.targetQq} 移出本群${modRes.rejectAddRequest ? '（并拒绝再次申请）' : ''}。`,
                set_card: `🏷️ 已将 ${parsed.targetQq} 的群名片更新为「${modRes.card || '（已清空）'}」。`,
            };
            await sendToQQ(key, replyMap[parsed.action] || '✅ 操作成功', { ai: false });
            return { handled: true };
        }
        return { handled: false };
    }
    return { tryHandleIncomingOwnerCommand };
}
export function createJoinRequestManager(options = {}) {
    const store = openJoinRequestStore(options);
    const requestWriter = createRequestWriter(store);
    const requestLookup = createRequestLookup(store);
    const requestDecision = createRequestDecision(store, requestLookup);
    const requestEvents = createRequestEvents(store, requestWriter, requestDecision);
    const requestSync = createRequestSync(store, requestWriter);
    const batchActions = createBatchActions(store, requestDecision);
    const groupActions = createGroupActions(store);
    const ownerCommands = createOwnerCommands(store, requestDecision, requestSync, groupActions);
    const { ownDb, isEnabled, getPolicy, bus } = store;
    const { upsertRequestRecord } = requestWriter;
    const { executeDecision } = requestDecision;
    const { handleOneBotRequestEvent } = requestEvents;
    const { markExternalGroupIncrease, syncFromOneBot, listRequests } = requestSync;
    const { batchDecide, clearHandledRequests } = batchActions;
    const { executeGroupAdminAction } = groupActions;
    const { tryHandleIncomingOwnerCommand } = ownerCommands;
    function close() {
        if (ownDb) {
            try {
                ownDb.close();
            }
            catch (cause) {
                fallbackChannel.publish('join-requests:cleanup:close', cause);
            }
        }
    }
    return {
        isEnabled,
        getPolicy,
        upsertRequestRecord,
        handleOneBotRequestEvent,
        executeDecision,
        batchDecide,
        markExternalGroupIncrease,
        syncFromOneBot,
        listRequests,
        clearHandledRequests,
        executeGroupAdminAction,
        tryHandleIncomingOwnerCommand,
        onChange: (fn) => {
            bus.on('change', fn);
            return () => bus.off('change', fn);
        },
        close,
    };
}
