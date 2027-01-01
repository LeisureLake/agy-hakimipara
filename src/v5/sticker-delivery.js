import { recordReplySuccess } from '../reply-completion.js';
import { sessionSendConfig } from '../send-limits.js';
import { truncateText } from '../md-to-plain.js';
import { evaluateStickerTurnGate, stickerLearningGate, filterStickerEntries, formatStickerList, stickerForScope, } from '../sticker-lib.js';
import { validateRouteSessionTarget } from '../platform-key.js';
export async function postSocialV2StickerNote({ ctx, sendJson, readBody, req, }) {
    if (!ctx.stickerEnabled()) {
        sendJson({ ok: false, error: '表情包体系已关闭' }, 403);
        return true;
    }
    const body = await readBody();
    const key = String(body.key ?? '').trim();
    const stickerId = String(body.stickerId ?? '').trim();
    if (!key || !stickerId) {
        sendJson({ ok: false, error: 'key 和 stickerId 不能为空' }, 400);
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
    if (req.headers['x-agent-token'] && !ctx.v2ToolEnabled('stickerNote')) {
        sendJson({ ok: false, error: '工具未启用：qq_sticker_note' }, 403);
        return true;
    }
    const note = body.note !== undefined && body.note !== null ? String(body.note).trim().slice(0, 200) : undefined;
    const tags = body.tags !== undefined && body.tags !== null
        ? Array.isArray(body.tags)
            ? body.tags
                .map(String)
                .map((s) => s.trim())
                .filter(Boolean)
                .slice(0, 20)
            : []
        : undefined;
    const usage = body.usage !== undefined && body.usage !== null ? String(body.usage).trim().slice(0, 200) : undefined;
    const entry = ctx.applyStickerNoteV2(stickerId, note, tags, usage, key);
    if (!entry) {
        sendJson({ ok: false, error: `找不到表情 ${stickerId} 或无权访问该表情` }, 404);
        return true;
    }
    ctx.log(`[sticker] 更新表情本地认知 ${key}: ${entry.id}`);
    sendJson({ ok: true, key, sticker: stickerForScope(entry, key) });
    return true;
}
export async function postSocialV2StickerRemark({ ctx, sendJson, readBody, req, }) {
    if (!ctx.stickerEnabled()) {
        sendJson({ ok: false, error: '表情包体系已关闭' }, 403);
        return true;
    }
    const body = await readBody();
    const key = String(body.key ?? '').trim();
    const stickerId = String(body.stickerId ?? '').trim();
    if (!key || !stickerId) {
        sendJson({ ok: false, error: 'key 和 stickerId 不能为空' }, 400);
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
    if (req.headers['x-agent-token'] && !ctx.v2ToolEnabled('setStickerRemark')) {
        sendJson({ ok: false, error: '工具未启用：qq_set_sticker_remark' }, 403);
        return true;
    }
    try {
        const entry = await ctx.setStickerRemarkV2(stickerId, String(body.remark ?? ''), key);
        if (!entry)
            throw new Error('找不到指定的收藏表情');
        ctx.log(`[sticker] 修改 QQ 收藏表情备注 ${key}: ${entry.id} -> ${entry.desc}`);
        sendJson({ ok: true, key, sticker: stickerForScope(entry, key) });
    }
    catch (errorValue) {
        const error = errorValue;
        sendJson({ ok: false, error: `修改备注失败：${error?.message ?? error}` }, error?.statusCode || 500);
    }
    return true;
}
export async function postSocialV2SendSticker({ ctx, sendJson, readBody, req, closedAgentMedia, }) {
    if (!ctx.stickerEnabled()) {
        sendJson({ ok: false, error: '表情包体系已关闭' }, 403);
        return true;
    }
    const body = await readBody();
    const key = String(body.key ?? '').trim();
    const stickerId = String(body.stickerId ?? '').trim();
    const caption = String(body.message ?? body.caption ?? '').trim();
    const replyToMessageId = body.replyToMessageId;
    const atUserId = body.atUserId ?? null;
    if (!key || !stickerId) {
        sendJson({ ok: false, error: 'key 和 stickerId 不能为空' }, 400);
        return true;
    }
    if (caption) {
        sendJson({
            ok: false,
            error: '表情消息不能附带文字；请先用 qq_send_message / qq_reply 把想说的话作为单独气泡发送，再单独 qq_send_sticker 发表情',
        }, 400);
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
    if (req.headers['x-agent-token'] && !ctx.v2ToolEnabled('sendSticker')) {
        sendJson({ ok: false, error: '工具未启用：qq_send_sticker' }, 403);
        return true;
    }
    if (ctx.currentMode !== 'reserved2' && !closedAgentMedia) {
        sendJson({ ok: false, error: '该接口仅 reserved2 或管理员私聊模式可用' }, 403);
        return true;
    }
    if (!req.headers['x-agent-token']) {
        sendJson({ ok: false, error: '发送表情必须携带 agent token' }, 403);
        return true;
    }
    const target = validateRouteSessionTarget(key, body.platform ?? body.channel, ctx);
    if (!target.ok) {
        sendJson({ ok: false, error: target.error }, target.status);
        return true;
    }
    const { kind, id, platform } = target;
    if (!ctx.modeAllowed(key, kind, id, ctx.cfg, ctx.currentMode, platform)) {
        sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
        return true;
    }
    if (kind === 'private' && atUserId) {
        sendJson({ ok: false, error: '私聊不需要 @' }, 400);
        return true;
    }
    if (ctx.shouldBlockSilentReply(key)) {
        sendJson({ ok: false, error: '静默模式已开启，当前不允许发送' }, 403);
        return true;
    }
    const replyId = String(replyToMessageId ?? '').trim();
    if (replyId && !/^-?[1-9]\d*$/.test(replyId)) {
        sendJson({ ok: false, error: 'replyToMessageId 必须是非零整数（消息 id 可能为负数）' }, 400);
        return true;
    }
    let quotedInfo = null;
    let actualReplyToMessageId = replyToMessageId;
    if (replyId) {
        const stForReply = ctx.getSocialV2State(key);
        const resolved = await ctx.resolveReplyTargetV2(stForReply, kind, id, replyId, platform);
        if (!resolved) {
            sendJson({
                ok: false,
                error: '无法解析被引用消息，请确认 message id 正确且属于当前会话（可用 qq_get_message_detail 查看）',
            }, 400);
            return true;
        }
        quotedInfo = resolved.info;
        actualReplyToMessageId = resolved.messageId;
    }
    const hasStickerAt = kind === 'group' && atUserId !== undefined && atUserId !== null && String(atUserId).trim() !== '';
    if (hasStickerAt) {
        const pAtPre = ctx.botPermissions.evaluate({
            action: 'atMention',
            actorRole: 'autonomous',
            groupId: String(id),
            sessionKey: key,
            atCount: 1,
            commit: false,
        });
        if (!pAtPre.allowed) {
            sendJson({ ok: false, error: pAtPre.reason }, 403);
            return true;
        }
    }
    return deliverSticker(ctx, sendJson, key, stickerId, id, hasStickerAt, actualReplyToMessageId, atUserId, quotedInfo);
}
async function deliverSticker(ctx, sendJson, key, stickerId, id, hasStickerAt, actualReplyToMessageId, atUserId, quotedInfo) {
    const sendCfg = sessionSendConfig(ctx.cfg, key, ctx.isOwnerChatSessionKey);
    const now = Date.now();
    try {
        const st = ctx.getSocialV2State(key);
        const stickerGate = evaluateStickerTurnGate(st, ctx.cfg.socialV2?.sticker?.sendProbability);
        if (!stickerGate.allowed) {
            ctx.log(`[sticker] 工具发送表情被概率门控略过 ${key}: ${stickerId} (prob=${Math.round(stickerGate.probability * 100)}%)`);
            sendJson({
                ok: true,
                key,
                sent: 0,
                failed: 0,
                skippedByProbability: true,
                probability: stickerGate.probability,
                nextAction: '本次表情未命中控制台设定的表情包发送概率，已由网关自动略过。请勿再次调用 qq_send_sticker 重试；若本轮尚未发送文字且需要回应对方，请改用 qq_send_message 发送文字回复，否则直接调用 qq_mark_read 结束本轮。',
            });
            return true;
        }
        const maxPerMinute = Number(sendCfg.maxSendPerMinute) || 0;
        const maxPerHour = Number(sendCfg.maxSendPerHour) || 0;
        const recentMinute = (st.sendTimes || []).filter((t) => now - t < 60000).length;
        const recentHour = (st.sendTimes || []).filter((t) => now - t < 3600000).length;
        if ((maxPerMinute > 0 && recentMinute + 1 > maxPerMinute) ||
            (maxPerHour > 0 && recentHour + 1 > maxPerHour)) {
            sendJson({ ok: false, error: '发送频率超限，请稍后再试' }, 429);
            return true;
        }
        if (hasStickerAt) {
            const pAtCommit = ctx.botPermissions.evaluate({
                action: 'atMention',
                actorRole: 'autonomous',
                groupId: String(id),
                sessionKey: key,
                atCount: 1,
                commit: true,
            });
            if (!pAtCommit.allowed) {
                sendJson({ ok: false, error: pAtCommit.reason }, 403);
                return true;
            }
        }
        st.sendTimes.push(now);
        if (st.sendTimes.length > 500)
            st.sendTimes = st.sendTimes.slice(-500);
        const sent = await ctx.sendStickerV2(key, stickerId, {
            replyToMessageId: actualReplyToMessageId,
            atUserId,
        });
        const label = sent.entry?.desc || sent.entry?.localNote || '表情包';
        const text = `[表情包:${label}]`;
        st.recentMessages.push({
            messageId: sent.messageId ? String(sent.messageId) : null,
            sender: '我',
            text: truncateText(text, 200),
            plain: truncateText(text, 200),
            quoteTargetIsSelf: false,
            isOwner: false,
            ownerLabel: '',
            isSelf: true,
            media: [],
            hasMedia: false,
            forwardIds: [],
            hasForward: false,
            sticker: {
                id: sent.entry?.id || stickerId,
                desc: sent.entry?.desc || '',
                localNote: sent.entry?.localNote || '',
            },
            time: Date.now(),
        });
        const recentLimit = Number(ctx.cfg.socialV2?.context?.recentLimit) || 100;
        if (st.recentMessages.length > recentLimit)
            st.recentMessages.splice(0, st.recentMessages.length - recentLimit);
        recordReplySuccess(st, now);
        st.preSleepWaitSatisfiedAt = 0;
        st.preSleepWaitObservedAt = 0;
        st.preSleepWaitAccumMs = 0;
        ctx.saveSocialV2State();
        ctx.scheduleReplyCheckV2(key);
        ctx.log(`[sticker] 工具发送表情 ${key}: ${sent.entry?.id || stickerId}`);
        ctx.appendActivity(`${key} [sticker] 工具发送表情：${label}`);
        sendJson({ ok: true, key, sticker: sent.entry, sent: 1, failed: 0, quoted: quotedInfo });
    }
    catch (errorValue) {
        const error = errorValue;
        const st = ctx.getSocialV2State(key);
        const idx = st.sendTimes.indexOf(now);
        if (idx >= 0)
            st.sendTimes.splice(idx, 1);
        if (st.sendTimes.length > 500)
            st.sendTimes = st.sendTimes.slice(-500);
        ctx.saveSocialV2State();
        ctx.log(`[sticker] 工具发送表情失败 ${key}: ${error?.message ?? error}`);
        sendJson({ ok: false, error: `发送表情失败：${error?.message ?? error}` }, 500);
    }
    return true;
}
function collectionNotice(result) {
    if (result.learningSkipped) {
        return { learningSkipped: true, note: '表情已收藏，授权或设置已变更，未写入备注，请勿重复提交' };
    }
    if (result.deduplicated) {
        return { note: `库存中已存在同款或高度相似表情（id=${result.emojiId}），已自动跳过重复上传并复用已有收藏` };
    }
    return {};
}
export async function postSocialV2CollectSticker({ ctx, sendJson, readBody, req, }) {
    if (!ctx.stickerEnabled()) {
        sendJson({ ok: false, error: '表情包体系已关闭' }, 403);
        return true;
    }
    const body = await readBody();
    const key = String(body.key ?? '').trim();
    const messageRef = String(body.messageId ?? body.seq ?? '').trim();
    const imageUrl = String(body.imageUrl ?? '').trim();
    const fallbackUrl = String(body.fallbackUrl ?? '').trim();
    const imageIndex = Number.isFinite(Number(body.imageIndex))
        ? Math.max(0, Math.round(Number(body.imageIndex)))
        : 0;
    const compress = body.compress === true;
    const maxEdge = Number(body.maxEdge) || 0;
    const tags = Array.isArray(body.tags) ? body.tags : [];
    const remark = String(body.remark ?? '').trim();
    const usage = typeof body.usage === 'string' ? body.usage.trim().slice(0, 200) : '';
    if (!key || (!messageRef && !imageUrl)) {
        sendJson({ ok: false, error: 'key 不能为空，且必须提供 messageId/seq 或 imageUrl 之一' }, 400);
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
    if (req.headers['x-agent-token'] && !ctx.v2ToolEnabled('collectSticker')) {
        sendJson({ ok: false, error: '工具未启用：qq_collect_sticker' }, 403);
        return true;
    }
    const target = validateRouteSessionTarget(key, body.platform ?? body.channel, ctx);
    if (!target.ok) {
        sendJson({ ok: false, error: target.error }, target.status);
        return true;
    }
    const checkLearning = stickerLearningGate(ctx.extensionManager, target.kind === 'group', {
        external: Boolean(imageUrl || fallbackUrl),
        hasRemark: typeof body.remark === 'string' && Boolean(remark),
    });
    if (typeof checkLearning === 'string') {
        sendJson({ ok: false, error: checkLearning }, 403);
        return true;
    }
    const collectSticker = async () => {
        const st = ctx.getSocialV2State(key);
        const collectCfg = ctx.cfg.socialV2?.sticker?.collect ?? {};
        if (collectCfg.enabled === false) {
            sendJson({ ok: false, error: 'AI 收藏表情功能已关闭' }, 403);
            return true;
        }
        const now = Date.now();
        const maxPerMinute = Math.max(0, Number(collectCfg.maxPerMinute) || 0);
        const maxPerHour = Math.max(0, Number(collectCfg.maxPerHour) || 0);
        const recentMinute = (st.stickerCollectTimes || []).filter((t) => now - t < 60000).length;
        const recentHour = (st.stickerCollectTimes || []).filter((t) => now - t < 3600000).length;
        if ((maxPerMinute > 0 && recentMinute + 1 > maxPerMinute) ||
            (maxPerHour > 0 && recentHour + 1 > maxPerHour)) {
            sendJson({ ok: false, error: '收藏表情太频繁了，请过一会儿再偷图' }, 429);
            return true;
        }
        st.stickerCollectTimes = st.stickerCollectTimes || [];
        st.stickerCollectTimes.push(now);
        if (st.stickerCollectTimes.length > 500)
            st.stickerCollectTimes = st.stickerCollectTimes.slice(-500);
        try {
            const result = await ctx.collectStickerV2(key, {
                checkLearning() {
                    checkLearning();
                    if (!ctx.stickerEnabled() || ctx.cfg.socialV2?.sticker?.collect?.enabled === false) {
                        throw Error('AI 收藏表情功能已关闭');
                    }
                },
                messageId: messageRef,
                imageIndex,
                imageUrl,
                fallbackUrl,
                remark,
                tags,
                usage,
                compress,
                maxEdge,
            });
            if (result.deduplicated) {
                const dupSlotIdx = st.stickerCollectTimes.indexOf(now);
                if (dupSlotIdx >= 0)
                    st.stickerCollectTimes.splice(dupSlotIdx, 1);
            }
            ctx.saveSocialV2State();
            ctx.log(`[sticker] AI ${result.deduplicated ? '收藏命中已有库存(跳过重复上传)' : '收藏表情'} ${key}: ${result.emojiId} (${result.via || 'unknown'})${result.remark ? '（备注：' + result.remark + '）' : ''}${result.compressNote ? ' [' + result.compressNote + ']' : ''}`);
            ctx.appendActivity(`${key} [sticker] AI ${result.deduplicated ? '复用已有表情' : '收藏表情'}：${result.remark || result.emojiId}`);
            sendJson({
                ok: true,
                key,
                sticker: result.entry,
                emojiId: result.emojiId,
                remark: result.remark,
                compressed: Boolean(result.compressed),
                compressNote: result.compressNote || '',
                via: result.via || 'qq_official',
                deduplicated: Boolean(result.deduplicated),
                ...collectionNotice(result),
                ...(result.duplicateOf ? { duplicateOf: result.duplicateOf } : {}),
                ...(result.matchReason ? { matchReason: result.matchReason } : {}),
                ...(result.matchDistance !== undefined ? { matchDistance: result.matchDistance } : {}),
            });
        }
        catch (errorValue) {
            const error = errorValue;
            const idx = st.stickerCollectTimes.indexOf(now);
            if (idx >= 0)
                st.stickerCollectTimes.splice(idx, 1);
            if (st.stickerCollectTimes.length > 500)
                st.stickerCollectTimes = st.stickerCollectTimes.slice(-500);
            ctx.saveSocialV2State();
            ctx.log(`[sticker] AI 收藏表情失败 ${key}: ${error?.message ?? error}`);
            sendJson({ ok: false, error: `收藏表情失败：${error?.message ?? error}` }, 500);
        }
        return true;
    };
    return await collectSticker();
}
export async function getSocialV2StickerList({ ctx, sendJson, url, req, }) {
    if (!ctx.stickerEnabled()) {
        sendJson({ ok: false, error: '表情包体系已关闭' }, 403);
        return true;
    }
    const key = String(url.searchParams.get('key') ?? '').trim();
    const query = String(url.searchParams.get('query') ?? '').trim();
    const pack = String(url.searchParams.get('pack') ?? '').trim();
    const isAgent = Boolean(req.headers['x-agent-token']);
    const compact = isAgent || url.searchParams.get('compact') === 'true' || url.searchParams.get('compact') === '1';
    const maxCount = Math.max(1, Number(ctx.cfg.socialV2?.sticker?.maxListCount) || 250);
    const rawCount = url.searchParams.get('count') ?? url.searchParams.get('limit');
    const count = compact
        ? Math.min(Math.min(maxCount, 40), Math.max(1, Number(rawCount) || (query ? 15 : 20)))
        : Math.min(500, Math.max(1, Math.min(Number(rawCount) || 30, maxCount)));
    const force = false;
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
    if (req.headers['x-agent-token'] && !ctx.v2ToolEnabled('listStickers')) {
        sendJson({ ok: false, error: '工具未启用：qq_list_stickers' }, 403);
        return true;
    }
    try {
        const synced = await ctx.syncStickerLibrary(force);
        const shareCollectedAcrossGroups = ctx.cfg.socialV2?.sticker?.collect?.shareAcrossGroups === true;
        const visible = typeof ctx.getVisibleStickerEntries === 'function'
            ? ctx.getVisibleStickerEntries(synced?.entries ?? ctx.stickerEntries, key)
            : filterStickerEntries(synced?.entries ?? ctx.stickerEntries, {
                includeBuiltin: ctx.cfg.socialV2?.sticker?.includeBuiltinStickers !== false,
                currentKey: key,
                shareCollectedAcrossGroups,
            });
        const vectorScores = query && ctx.stickerVectorIndex?.queryStickerVectorScores
            ? await ctx.stickerVectorIndex.queryStickerVectorScores(query, { timeoutMs: 1200 })
            : null;
        const list = formatStickerList(visible, query, count, key, compact
            ? { pack, compact: true, maxChars: 6000, shareCollectedAcrossGroups, vectorScores }
            : { pack, shareCollectedAcrossGroups, vectorScores });
        const vectorStats = !compact && ctx.stickerVectorIndex?.getStats ? ctx.stickerVectorIndex.getStats(visible) : undefined;
        sendJson({
            ok: true,
            key,
            ...list,
            ...(vectorStats ? { vectorStats } : {}),
            syncedAt: synced?.syncedAt ?? ctx.stickerSyncedAt,
            fromCache: synced?.fromCache ?? false,
        });
    }
    catch (errorValue) {
        const error = errorValue;
        sendJson({ ok: false, error: `获取表情列表失败：${error?.message ?? error}` }, 500);
    }
    return true;
}
