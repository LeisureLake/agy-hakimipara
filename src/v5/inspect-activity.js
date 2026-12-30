import { inOrder, writeJsonAsync } from '../v5/atomic-json-writer.js';
import fs from 'node:fs';
import { truncateText } from '../md-to-plain.js';
import { isQqFaceEnabled, searchQqFaces } from '../qq-faces.js';
import { parsePlatformKey, validateRouteSessionTarget } from '../platform-key.js';
import {} from '../v5/inspect-contracts.js';
export async function postSocialV2CheckSend({ ctx, readBody, sendJson }) {
    const body = await readBody();
    const key = String(body.key ?? '').trim();
    const tool = String(body.tool ?? '').trim();
    const token = String(body.token ?? '').trim();
    if (!key || !tool || !token) {
        sendJson({ ok: false, error: 'key/tool/token 不能为空' }, 400);
        return true;
    }
    if (!ctx.agentTokenOk(key, token)) {
        sendJson({ ok: false, error: 'agent token 无效' }, 403);
        return true;
    }
    if (!ctx.v2SessionAllowed(key)) {
        sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
        return true;
    }
    const flagMap = {
        sendGroup: 'sendGroup',
        sendPrivate: 'sendPrivate',
        reply: 'reply',
    };
    const flag = flagMap[tool];
    if (!flag) {
        sendJson({ ok: false, error: 'tool 必须是 sendGroup/sendPrivate/reply' }, 400);
        return true;
    }
    if (!ctx.v2ToolEnabled(flag)) {
        sendJson({
            ok: false,
            error: `工具未启用：qq_${tool === 'sendGroup' ? 'send_group_message' : tool === 'sendPrivate' ? 'send_private_message' : 'reply'}`,
        }, 403);
        return true;
    }
    sendJson({ ok: true, key, tool });
    return true;
}
export async function getSocialV2ToolLog({ ctx, url, sendJson }) {
    const limit = Math.min(500, Math.max(1, Number(url.searchParams.get('limit')) || 200));
    sendJson({ ok: true, entries: ctx.readToolLog(limit) });
    return true;
}
export async function postSocialV2ToolLogClear({ ctx, req, sendJson }) {
    if (req.headers['x-agent-token']) {
        sendJson({ ok: false, error: '该接口仅控制台可用' }, 403);
        return true;
    }
    try {
        await fs.promises.writeFile(ctx.TOOL_LOG_FILE, '', 'utf8');
    }
    catch {
        sendJson({ ok: false, error: '工具调用日志清空失败，请检查文件权限' }, 500);
        return true;
    }
    ctx.log('控制台：工具调用日志已清空');
    sendJson({ ok: true });
    return true;
}
export async function getSocialV2Feedback({ ctx, sendJson }) {
    sendJson({ ok: true, entries: ctx.readFeedbackEntries() });
    return true;
}
export async function postSocialV2FeedbackClear({ ctx, req, sendJson }) {
    if (req.headers['x-agent-token']) {
        sendJson({ ok: false, error: '该接口仅控制台可用' }, 403);
        return true;
    }
    await inOrder(ctx.FEEDBACK_FILE, async () => {
        await writeJsonAsync(ctx.atomicWriteJson, ctx.FEEDBACK_FILE, []);
    });
    ctx.log('控制台：清空 AI 反馈');
    sendJson({ ok: true });
    return true;
}
function feedbackRateExceeded(times, now) {
    let minute = 0;
    let hour = 0;
    for (const time of times) {
        const age = now - time;
        if (age < 60_000 && ++minute >= 5)
            return true;
        if (age < 3_600_000 && ++hour >= 20)
            return true;
    }
    return false;
}
export async function postSocialV2Feedback({ ctx, req, readBody, sendJson }) {
    const body = await readBody();
    const rawKey = String(body.key ?? '').trim();
    const key = typeof ctx.canonicalV2Key === 'function' ? ctx.canonicalV2Key(rawKey) || rawKey : rawKey;
    const level = body.level === 'warning' || body.level === 'error' ? body.level : 'info';
    const rawMessage = String(body.message ?? '').trim();
    if (!key || !rawMessage) {
        sendJson({ ok: false, error: 'key 和 message 不能为空' }, 400);
        return true;
    }
    if (req.headers['x-agent-token'] && !ctx.agentTokenOk(key, req.headers['x-agent-token'])) {
        sendJson({ ok: false, error: 'agent token 无效' }, 403);
        return true;
    }
    if (req.headers['x-agent-token'] && !ctx.v2SessionAllowed(key)) {
        sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
        return true;
    }
    if (req.headers['x-agent-token'] && !ctx.v2ToolEnabled('feedback')) {
        sendJson({ ok: false, error: '工具未启用：qq_report_feedback' }, 403);
        return true;
    }
    // 反馈限频：防止持有会话 token 的调用方刷磁盘/日志。
    const fNow = Date.now();
    const fTimes = ctx.feedbackTimes.get(key) || [];
    if (feedbackRateExceeded(fTimes, fNow)) {
        sendJson({ ok: false, error: '反馈过于频繁，请稍后再试' }, 429);
        return true;
    }
    fTimes.push(fNow);
    ctx.feedbackTimes.set(key, fTimes.slice(-100));
    const maxLength = Math.max(1, Number(ctx.cfg.socialV2?.feedback?.maxLength) || 500);
    const message = truncateText(rawMessage, maxLength);
    await (ctx.appendFeedbackEntry.async ?? ctx.appendFeedbackEntry)({
        id: Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8),
        key,
        level,
        message,
        time: new Date().toISOString(),
    });
    ctx.log(`[reserved2] AI 反馈 (${key}) [${level}]: ${message.slice(0, 80)}`);
    ctx.appendActivity(`${key} [reserved2] AI 反馈 [${level}]：${message.slice(0, 80)}`);
    if (ctx.cfg.socialV2?.feedback?.notifyOwnerOnError && level === 'error' && ctx.cfg.ownerQQ) {
        ctx.log(`[reserved2] 错误级反馈，可通知 owner ${ctx.cfg.ownerQQ}（当前仅记录日志）`);
    }
    sendJson({ ok: true, key, level, message });
    return true;
}
export async function getSocialV2MyRecent({ ctx, req, url, sendJson }) {
    const key = String(url.searchParams.get('key') ?? '').trim();
    const limit = Math.min(50, Math.max(1, Number(url.searchParams.get('limit')) || 10));
    if (!key) {
        sendJson({ ok: false, error: 'key 不能为空' }, 400);
        return true;
    }
    if (req.headers['x-agent-token'] && !ctx.agentTokenOk(key, req.headers['x-agent-token'])) {
        sendJson({ ok: false, error: 'agent token 无效' }, 403);
        return true;
    }
    if (req.headers['x-agent-token'] && !ctx.v2SessionAllowed(key)) {
        sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
        return true;
    }
    if (req.headers['x-agent-token'] && !ctx.v2ToolEnabled('getMyRecent')) {
        sendJson({ ok: false, error: '工具未启用：qq_get_my_recent_messages' }, 403);
        return true;
    }
    const st = ctx.getSocialV2State(key);
    const mine = st.recentMessages.filter((m) => m.isSelf).slice(-limit);
    sendJson({ ok: true, key, messages: mine, readThroughSeq: ctx.readThroughSeqV2(st) });
    return true;
}
export async function postSocialV2RecordSent({ sendJson }) {
    // 内部接口不对外开放：防止持有会话 token 的调用方伪造“我说过…”的历史记录。
    sendJson({ ok: false, error: '该接口仅桥接内部使用，不接受外部调用' }, 403);
    return true;
}
function localDetail(found, full = '') {
    const text = full || String(found.text || found.plain || '').slice(0, 200);
    const fullChars = full ? Math.max(Number(found.fullChars) || 0, full.length) : 0;
    return {
        sender: String(found.sender || ''),
        text: text.slice(0, 8000),
        userId: found.userId ? String(found.userId) : null,
        messageId: found.messageId ? String(found.messageId) : null,
        seq: found.seq,
        textTruncated: full ? fullChars > 8000 : text.length >= 200,
        ...(full ? { fullChars } : {}),
        ...(full && found.articleMarkdown ? { isArticle: true } : {}),
    };
}
export async function getSocialV2MessageDetail({ ctx, req, url, sendJson }) {
    const key = String(url.searchParams.get('key') ?? '').trim();
    const messageId = String(url.searchParams.get('messageId') ?? '').trim();
    if (!key || !messageId) {
        sendJson({ ok: false, error: 'key 和 messageId 不能为空' }, 400);
        return true;
    }
    if (req.headers['x-agent-token'] && !ctx.agentTokenOk(key, req.headers['x-agent-token'])) {
        sendJson({ ok: false, error: 'agent token 无效' }, 403);
        return true;
    }
    if (req.headers['x-agent-token'] && !ctx.v2SessionAllowed(key)) {
        sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
        return true;
    }
    if (req.headers['x-agent-token'] && !ctx.v2ToolEnabled('getMessageDetail')) {
        sendJson({ ok: false, error: '工具未启用：qq_get_message_detail' }, 403);
        return true;
    }
    const target = validateRouteSessionTarget(key, url.searchParams.get('platform'), ctx);
    if (!target.ok) {
        sendJson({ ok: false, error: target.error }, target.status);
        return true;
    }
    const { kind, id, platform } = target;
    try {
        const st = ctx.getSocialV2State(key);
        const matches = (m) => m && (String(m.seq) === messageId || (m.messageId && String(m.messageId) === messageId));
        const found = st.unread?.find(matches) ?? st.recentMessages?.find(matches);
        const article = typeof found?.articleMarkdown === 'string' ? found.articleMarkdown : '';
        const full = article || (typeof found?.fullText === 'string' ? found.fullText : '');
        // A sequence number is local to this session and must not be sent as a remote id.
        const localSeq = found?.messageId && String(found.messageId) !== messageId;
        let info;
        if (found && (full || localSeq)) {
            info = localDetail(found, full);
        }
        else {
            info = await ctx.resolveReplyInfo(kind, id, messageId, null, platform);
            if (!info && found)
                info = localDetail(found);
            if (info && info.textTruncated === undefined)
                info.textTruncated = String(info.text ?? '').length >= 200;
        }
        if (info && found) {
            info.forwardIds = Array.isArray(found.forwardIds) ? found.forwardIds : [];
            info.hasForward = !!found.hasForward;
        }
        sendJson({ ok: true, key, messageId, info });
    }
    catch (errorValue) {
        const error = errorValue;
        sendJson({ ok: false, error: `获取消息详情失败：${error?.message ?? error}` }, 500);
    }
    return true;
}
export async function getSocialV2QqFaces({ ctx, req, url, sendJson }) {
    const key = String(url.searchParams.get('key') ?? '').trim();
    if (req.headers['x-agent-token']) {
        if (!key || !ctx.agentTokenOk(key, req.headers['x-agent-token'])) {
            sendJson({ ok: false, error: 'agent token 无效' }, 403);
            return true;
        }
        if (!ctx.v2SessionAllowed(key)) {
            sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
            return true;
        }
    }
    const query = String(url.searchParams.get('query') ?? '').trim();
    const category = String(url.searchParams.get('category') ?? '').trim();
    const limit = Number(url.searchParams.get('limit') ?? 40);
    const result = searchQqFaces({ query, category, limit });
    sendJson({
        ok: true,
        enabled: key ? isQqFaceEnabled(ctx.cfg, key) : ctx.cfg?.socialV2?.qqFace?.enabled !== false,
        ...result,
    });
    return true;
}
export async function getSocialV2ActiveMembers({ ctx, req, url, sendJson }) {
    const key = String(url.searchParams.get('key') ?? '').trim();
    const limit = Math.min(20, Math.max(1, Number(url.searchParams.get('limit')) || 10));
    if (!key) {
        sendJson({ ok: false, error: 'key 不能为空' }, 400);
        return true;
    }
    if (req.headers['x-agent-token'] && !ctx.agentTokenOk(key, req.headers['x-agent-token'])) {
        sendJson({ ok: false, error: 'agent token 无效' }, 403);
        return true;
    }
    if (req.headers['x-agent-token'] && !ctx.v2SessionAllowed(key)) {
        sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
        return true;
    }
    if (req.headers['x-agent-token'] && !ctx.v2ToolEnabled('getActiveMembers')) {
        sendJson({ ok: false, error: '工具未启用：qq_get_active_members' }, 403);
        return true;
    }
    const st = ctx.getSocialV2State(key);
    const map = new Map();
    for (const m of st.recentMessages) {
        if (!m || m.isSelf)
            continue;
        const uid = m.userId ? String(m.userId) : '';
        const key2 = uid || String(m.sender || '未知');
        const cur = map.get(key2) || {
            sender: m.sender || key2,
            userId: uid || undefined,
            count: 0,
            lastTime: 0,
            isOwner: !!m.isOwner,
        };
        if (!cur.userId && uid)
            cur.userId = uid;
        cur.count += 1;
        if (m.time !== undefined && m.time > cur.lastTime)
            cur.lastTime = m.time;
        if (m.isOwner)
            cur.isOwner = true;
        map.set(key2, cur);
    }
    const members = [...map.values()].sort((a, b) => b.count - a.count || b.lastTime - a.lastTime).slice(0, limit);
    // ── 隐私分级：QQ 号与管理员身份默认不给 agent ────────────────────────
    //
    // `userId`（QQ 号）与 `isOwner`（谁是管理员）都是**标识性信息**：模型拿到之后
    // 既能把它们写进别的会话（见表情备注/黑话那条跨会话信息流），也能在群里
    // 报出来。而 agent 用这两个字段的场景其实很窄 —— 主要就是 `atUserId` 点名，
    // 那个可以直接用 `sender`（群名片）让模型自己对应。
    //
    // 因此默认只返回群名片；确实需要（例如要让模型按 QQ 号点名）时由
    // `socialV2.privacy.exposeUserId = true` 显式打开。
    // 控制台（无 x-agent-token）不受影响 —— 操作者本来就能看到这些。
    sendJson({ ok: true, key, members: ctx.agentMemberView(members, !!req.headers['x-agent-token']) });
    return true;
}
export async function getSocialV2GroupMembers({ ctx, req, url, sendJson }) {
    const key = String(url.searchParams.get('key') ?? '').trim();
    const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit')) || 50));
    if (!key) {
        sendJson({ ok: false, error: 'key 不能为空' }, 400);
        return true;
    }
    const parsedGroup = parsePlatformKey(key);
    if (!parsedGroup || parsedGroup.kind !== 'group' || !/^\d+$/.test(String(parsedGroup.id))) {
        sendJson({ ok: false, error: '群成员只能按 group:群号 查询' }, 400);
        return true;
    }
    if (req.headers['x-agent-token'] && !ctx.agentTokenOk(key, req.headers['x-agent-token'])) {
        sendJson({ ok: false, error: 'agent token 无效' }, 403);
        return true;
    }
    // ⚠️ 白名单/模式判定**不能**挂在「有令牌」条件里：closed-agent 的代理调用本来就不带令牌
    // （它走的是操作者路径），只按 header 判断会让它拿任意群号去枚举成员 ——
    // 那正是旧 qq_get_group_members 明确防住的事（先 legacyReadToolAllowed 再 isAllowed）。
    //
    // 也不能直接用 v2SessionAllowed：它的 closed-agent 分支只放行 `private:<ownerQQ>`，
    // 于是「管理员在私聊里让 AI 看看某群成员」会 403 —— 那是旧工具本来支持的能力，
    // 属于这次改动不该带走的回归。所以 closed-agent 下按**同样严格的白名单**放行群读取。
    const groupMembersAllowed = ctx.currentMode === 'closed-agent' ? ctx.allowed('group', Number(parsedGroup.id), ctx.cfg, parsedGroup.platform) : ctx.v2SessionAllowed(key);
    if (!groupMembersAllowed) {
        sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
        return true;
    }
    if (req.headers['x-agent-token'] && !ctx.v2ToolEnabled('getGroupMembers')) {
        sendJson({ ok: false, error: '工具未启用：qq_get_group_members' }, 403);
        return true;
    }
    const groupId = Number(parsedGroup.id);
    const targetBot = parsedGroup.platform === 'wechat' && ctx.getBotForKey ? ctx.getBotForKey(parsedGroup.key) || ctx.bot : ctx.bot;
    try {
        let response;
        try {
            response = await targetBot.request('get_group_member_list', { group_id: groupId });
        }
        catch {
            // 与表情库同步同一条原则：WS 挂了不代表网关挂了，读接口走 HTTP 兜底。
            response = await targetBot.requestViaHttp('get_group_member_list', { group_id: groupId });
        }
        const payload = response && typeof response === 'object' && 'data' in response && response.data !== undefined ? response.data : response;
        const raw = Array.isArray(payload) ? payload : Array.isArray(payload?.data) ? payload.data : null;
        if (!raw) {
            sendJson({ ok: false, error: '网关返回的成员列表格式异常，已拒绝' }, 502);
            return true;
        }
        const members = raw
            .slice(0, limit)
            .map((m) => ({
            userId: m?.user_id != null ? String(m.user_id) : '',
            nickname: truncateText(String(m?.nickname ?? ''), 40),
            card: truncateText(String(m?.card ?? ''), 40),
            ...(m?.role ? { role: String(m.role) } : {}),
        }))
            .filter((m) => m.userId);
        sendJson({
            ok: true,
            key,
            count: raw.length,
            returned: members.length,
            truncated: raw.length > members.length,
            members,
        });
    }
    catch (errorValue) {
        const error = errorValue;
        ctx.log(`群成员查询失败 ${key}: ${error?.message ?? error}`);
        sendJson({ ok: false, error: `获取群成员失败：${error?.message ?? error}` }, 500);
    }
    return true;
}
