export async function qqGroupAdmin({ token, action, targetUserId, targetGroupId, durationSec, rejectAddRequest, card, }, { agentApi, serializeModelData, RAW_SELF_KEY_ENV, SELF_KEY, SELF_KEY_DENIAL, isOwnerChatSelfKeyForMcp, detectDefaultGroupAdminActive, }) {
    if (SELF_KEY && SELF_KEY.startsWith('group:')) {
        const boundGid = SELF_KEY.slice(6);
        const reqGid = targetGroupId != null ? String(targetGroupId).replace(/\D/g, '') : '';
        if (reqGid && reqGid !== boundGid) {
            return { content: [{ type: 'text', text: SELF_KEY_DENIAL }], isError: true };
        }
    }
    else if (RAW_SELF_KEY_ENV) {
        if (!isOwnerChatSelfKeyForMcp()) {
            return { content: [{ type: 'text', text: SELF_KEY_DENIAL }], isError: true };
        }
    }
    if (!detectDefaultGroupAdminActive()) {
        return {
            content: [
                {
                    type: 'text',
                    text: '物理关闭拦截：群管动作权限当前处于全部锁死状态，请在控制台「22 项动作权限」开启后再使用',
                },
            ],
            isError: true,
        };
    }
    try {
        const tok = String(token || '').trim();
        const data = await agentApi('/api/group-admin/agent/execute', {
            method: 'POST',
            ...(tok ? { headers: { 'x-agent-token': tok } } : {}),
            body: JSON.stringify({
                groupId: targetGroupId != null ? String(targetGroupId) : '',
                targetUserId: String(targetUserId ?? ''),
                action,
                ...(durationSec !== undefined ? { durationSec } : {}),
                ...(rejectAddRequest !== undefined ? { rejectAddRequest: Boolean(rejectAddRequest) } : {}),
                ...(card !== undefined ? { card: String(card) } : {}),
            }),
            timeoutMs: 20000,
        });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
    }
    catch (error) {
        return {
            content: [{ type: 'text', text: `群管动作执行失败：${error?.message ?? error}` }],
            isError: true,
        };
    }
}
export async function qqExtractAndSendVideo({ key, token, url, sendToChat, caption, replyToMessageId, atUserId, throughSeq, }, { agentApiLongPoll, serializeModelData }) {
    try {
        const body = { key, url, sendToChat: sendToChat !== false };
        if (caption)
            body.caption = caption;
        if (replyToMessageId !== undefined &&
            replyToMessageId !== null &&
            String(replyToMessageId).trim() !== '') {
            body.replyToMessageId = String(replyToMessageId).trim();
        }
        if (atUserId !== undefined && atUserId !== null && String(atUserId).trim() !== '') {
            body.atUserId = String(atUserId).trim();
        }
        if (throughSeq !== undefined && throughSeq !== null) {
            body.throughSeq = throughSeq;
        }
        const data = await agentApiLongPoll('/api/socialV2/extract-and-send-video', {
            method: 'POST',
            body: JSON.stringify(body),
            headers: { 'x-agent-token': token },
            timeoutMs: 120000,
        });
        if (data?.ok && data.sent === false && data.filePath) {
            const kb = Math.max(1, Math.round((Number(data.sizeBytes) || 0) / 1024));
            return {
                content: [
                    {
                        type: 'text',
                        text: `${serializeModelData(data)}\n[外链视频已提取落盘 (${data.platform || 'video'}, ${kb}KB)] 请立即调用 read_file(Path=${JSON.stringify(data.filePath)}) 原生观看画面与声音。`,
                    },
                ],
            };
        }
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
    }
    catch (error) {
        return {
            content: [{ type: 'text', text: `外链视频提取或发送失败：${error?.message ?? error}` }],
            isError: true,
        };
    }
}
export async function qqSendBiliDigestForward({ key, token, target, summary, title, author, durationText, includeVideo, videoOnly, taskId, replyToMessageId, atUserId, throughSeq, }, { agentApiLongPoll, serializeModelData }) {
    try {
        const cleanTaskId = typeof taskId === 'string' ? taskId.trim() : '';
        const cleanTarget = typeof target === 'string' ? target.trim() : '';
        const cleanSummary = typeof summary === 'string' ? summary.trim() : '';
        if (!cleanTaskId && (!cleanTarget || (!cleanSummary && !videoOnly))) {
            return {
                content: [
                    {
                        type: 'text',
                        text: '参数错误：发送省流合并转发需提供 target 与 summary（仅查询状态传 taskId，仅补发视频传 target + videoOnly=true）',
                    },
                ],
                isError: true,
            };
        }
        const body = { key, waitBudgetMs: 225000 };
        if (cleanTaskId)
            body.taskId = cleanTaskId;
        if (cleanTarget)
            body.target = cleanTarget;
        if (cleanSummary)
            body.summary = cleanSummary;
        if (title)
            body.title = title;
        if (author)
            body.author = author;
        if (durationText)
            body.durationText = durationText;
        if (includeVideo !== undefined)
            body.includeVideo = includeVideo;
        if (videoOnly === true)
            body.videoOnly = true;
        if (replyToMessageId !== undefined &&
            replyToMessageId !== null &&
            String(replyToMessageId).trim() !== '') {
            body.replyToMessageId = String(replyToMessageId).trim();
        }
        if (atUserId !== undefined && atUserId !== null && String(atUserId).trim() !== '') {
            body.atUserId = String(atUserId).trim();
        }
        if (throughSeq !== undefined && throughSeq !== null) {
            body.throughSeq = throughSeq;
        }
        const data = await agentApiLongPoll('/api/socialV2/send-bili-digest-forward', {
            method: 'POST',
            body: JSON.stringify(body),
            headers: { 'x-agent-token': token },
            timeoutMs: 240000,
        });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
    }
    catch (error) {
        return {
            content: [{ type: 'text', text: `发送 B 站省流合并转发失败：${error?.message ?? error}` }],
            isError: true,
        };
    }
}
export async function qqSendWebImage({ key, token, imageUrl, fallbackUrl, caption, replyToMessageId, atUserId, throughSeq, }, { agentApi, serializeModelData }) {
    try {
        const body = { key, imageUrl };
        if (fallbackUrl)
            body.fallbackUrl = fallbackUrl;
        if (caption)
            body.caption = caption;
        if (replyToMessageId !== undefined &&
            replyToMessageId !== null &&
            String(replyToMessageId).trim() !== '') {
            body.replyToMessageId = String(replyToMessageId).trim();
        }
        if (atUserId !== undefined && atUserId !== null && String(atUserId).trim() !== '') {
            body.atUserId = String(atUserId).trim();
        }
        if (throughSeq !== undefined && throughSeq !== null) {
            body.throughSeq = throughSeq;
        }
        const data = await agentApi('/api/socialV2/send-web-image', {
            method: 'POST',
            body: JSON.stringify(body),
            headers: { 'x-agent-token': token },
            timeoutMs: 90000,
        });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
    }
    catch (error) {
        return {
            content: [{ type: 'text', text: `发送网络图片失败：${error?.message ?? error}` }],
            isError: true,
        };
    }
}
export async function qqStickerNote({ key, token, stickerId, note, tags, usage, }, { agentApi, serializeModelData }) {
    try {
        const payload = { key, stickerId: String(stickerId) };
        if (note !== undefined && note !== null)
            payload.note = String(note);
        if (tags !== undefined && tags !== null)
            payload.tags = Array.isArray(tags) ? tags.map(String) : [];
        if (usage !== undefined && usage !== null)
            payload.usage = String(usage);
        const data = await agentApi('/api/socialV2/sticker-note', {
            method: 'POST',
            body: JSON.stringify(payload),
            headers: { 'x-agent-token': token },
        });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
    }
    catch (error) {
        return {
            content: [{ type: 'text', text: `记录表情备注失败：${error?.message ?? error}` }],
            isError: true,
        };
    }
}
export async function qqSetStickerRemark({ key, token, stickerId, remark }, { agentApi, serializeModelData }) {
    try {
        const data = await agentApi('/api/socialV2/sticker-remark', {
            method: 'POST',
            body: JSON.stringify({ key, stickerId: String(stickerId), remark: String(remark || '') }),
            headers: { 'x-agent-token': token },
        });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
    }
    catch (error) {
        return {
            content: [{ type: 'text', text: `修改表情备注失败：${error?.message ?? error}` }],
            isError: true,
        };
    }
}
export async function wechatPat({ key, token, targetUserId, throughSeq, }, { agentApi, serializeModelData }) {
    try {
        const data = await agentApi('/api/socialV2/send-poke', {
            method: 'POST',
            body: JSON.stringify({
                key,
                targetUserId: targetUserId != null ? String(targetUserId) : '',
                ...(throughSeq !== undefined && throughSeq !== null && String(throughSeq).trim() !== ''
                    ? { throughSeq: Number.isFinite(Number(throughSeq)) ? Number(throughSeq) : throughSeq }
                    : {}),
            }),
            headers: { 'x-agent-token': token },
            timeoutMs: 60000,
        });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
    }
    catch (error) {
        return {
            content: [{ type: 'text', text: `微信拍一拍失败：${error?.message ?? error}` }],
            isError: true,
        };
    }
}
export async function wechatSendFile({ key, token, filePath, fileName, caption, throughSeq, }, { agentApi, serializeModelData }) {
    try {
        const body = { key, filePath: String(filePath || '').trim() };
        if (fileName)
            body.fileName = String(fileName).trim();
        if (caption)
            body.caption = String(caption).trim();
        if (throughSeq !== undefined && throughSeq !== null && String(throughSeq).trim() !== '') {
            body.throughSeq = Number.isFinite(Number(throughSeq)) ? Number(throughSeq) : throughSeq;
        }
        const data = await agentApi('/api/socialV2/wechat-send-file', {
            method: 'POST',
            body: JSON.stringify(body),
            headers: { 'x-agent-token': token },
            timeoutMs: 120000,
        });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
    }
    catch (error) {
        return {
            content: [{ type: 'text', text: `发送微信文件失败：${error?.message ?? error}` }],
            isError: true,
        };
    }
}
