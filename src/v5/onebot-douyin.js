export async function douyinStatus({ token = '' }, { agentApi, serializeModelData, callerAuthHeaders }) {
    try {
        const tok = String(token || '').trim();
        const data = await agentApi('/api/douyin/agent/status', {
            headers: callerAuthHeaders(tok),
        });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
    }
    catch (error) {
        return {
            content: [{ type: 'text', text: `读取抖音状态失败：${error?.message ?? error}` }],
            isError: true,
        };
    }
}
export async function douyinOpen({ token = '' }, { agentApi, serializeModelData, callerAuthHeaders }) {
    try {
        const tok = String(token || '').trim();
        const data = await agentApi('/api/douyin/agent/open', {
            method: 'POST',
            body: JSON.stringify({}),
            timeoutMs: 30000,
            headers: callerAuthHeaders(tok),
        });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
    }
    catch (error) {
        return {
            content: [{ type: 'text', text: `打开抖音专用浏览器失败：${error?.message ?? error}` }],
            isError: true,
        };
    }
}
export async function douyinSearch({ query, token = '' }, { agentApi, serializeModelData, callerAuthHeaders }) {
    try {
        const tok = String(token || '').trim();
        const data = await agentApi('/api/douyin/agent/search', {
            method: 'POST',
            body: JSON.stringify({ query }),
            timeoutMs: 30000,
            headers: callerAuthHeaders(tok),
        });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
    }
    catch (error) {
        return {
            content: [{ type: 'text', text: `搜索抖音视频失败：${error?.message ?? error}` }],
            isError: true,
        };
    }
}
export async function douyinOpenVideo({ index, url, token = '', }, { agentApi, serializeModelData, callerAuthHeaders }) {
    try {
        const tok = String(token || '').trim();
        const data = await agentApi('/api/douyin/agent/open-video', {
            method: 'POST',
            body: JSON.stringify({ index, url }),
            timeoutMs: 30000,
            headers: callerAuthHeaders(tok),
        });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
    }
    catch (error) {
        return {
            content: [{ type: 'text', text: `打开抖音视频失败：${error?.message ?? error}` }],
            isError: true,
        };
    }
}
export async function douyinOpenLive({ url, token = '' }, { agentApi, serializeModelData, callerAuthHeaders }) {
    try {
        const tok = String(token || '').trim();
        const data = await agentApi('/api/douyin/agent/open-live', {
            method: 'POST',
            body: JSON.stringify({ url }),
            timeoutMs: 30000,
            headers: callerAuthHeaders(tok),
        });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
    }
    catch (error) {
        return {
            content: [{ type: 'text', text: `打开直播间失败：${error?.message ?? error}` }],
            isError: true,
        };
    }
}
export async function douyinNext({ token = '' }, { agentApi, serializeModelData, callerAuthHeaders }) {
    try {
        const tok = String(token || '').trim();
        const data = await agentApi('/api/douyin/agent/control', {
            method: 'POST',
            body: JSON.stringify({ action: 'next' }),
            timeoutMs: 20000,
            headers: callerAuthHeaders(tok),
        });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
    }
    catch (error) {
        return {
            content: [{ type: 'text', text: `切换下一条失败：${error?.message ?? error}` }],
            isError: true,
        };
    }
}
export async function douyinPrevious({ token = '' }, { agentApi, serializeModelData, callerAuthHeaders }) {
    try {
        const tok = String(token || '').trim();
        const data = await agentApi('/api/douyin/agent/control', {
            method: 'POST',
            body: JSON.stringify({ action: 'previous' }),
            timeoutMs: 20000,
            headers: callerAuthHeaders(tok),
        });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
    }
    catch (error) {
        return {
            content: [{ type: 'text', text: `切换上一条失败：${error?.message ?? error}` }],
            isError: true,
        };
    }
}
export async function douyinPausePlay({ action, token = '' }, { agentApi, serializeModelData, callerAuthHeaders }) {
    try {
        const tok = String(token || '').trim();
        const data = await agentApi('/api/douyin/agent/control', {
            method: 'POST',
            body: JSON.stringify({ action }),
            timeoutMs: 15000,
            headers: callerAuthHeaders(tok),
        });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
    }
    catch (error) {
        return {
            content: [{ type: 'text', text: `控制播放状态失败：${error?.message ?? error}` }],
            isError: true,
        };
    }
}
export async function douyinObserve({ seconds = 3, frames = 6, token = '', }, { agentApi, serializeModelData, callerAuthHeaders }) {
    try {
        const tok = String(token || '').trim();
        const data = await agentApi('/api/douyin/agent/observe', {
            method: 'POST',
            body: JSON.stringify({ seconds, frames }),
            timeoutMs: 35000,
            headers: callerAuthHeaders(tok),
        });
        const content = [];
        const meta = {
            ok: true,
            frameCount: data?.frameCount || 0,
            fallbackScreenshot: Boolean(data?.fallbackScreenshot),
            state: data?.state || null,
        };
        content.push({ type: 'text', text: serializeModelData(meta) });
        if (data?.storyboardBase64) {
            content.push({
                type: 'image',
                mimeType: data?.mimeType || 'image/jpeg',
                data: data.storyboardBase64,
            });
        }
        return { content };
    }
    catch (error) {
        return {
            content: [{ type: 'text', text: `抓取抖音画面失败：${error?.message ?? error}` }],
            isError: true,
        };
    }
}
export async function douyinWatchControl({ action, date = '', token = '', }, { agentApi, serializeModelData, callerAuthHeaders }) {
    try {
        const tok = String(token || '').trim();
        const data = await agentApi('/api/douyin/agent/watch', {
            method: 'POST',
            body: JSON.stringify({ action, date }),
            timeoutMs: 30000,
            headers: callerAuthHeaders(tok),
        });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
    }
    catch (error) {
        return {
            content: [{ type: 'text', text: `执行抖音观看控制失败：${error?.message ?? error}` }],
            isError: true,
        };
    }
}
export async function douyinListen({ seconds = 8, token = '' }, { agentApi, serializeModelData, callerAuthHeaders }) {
    try {
        const tok = String(token || '').trim();
        const data = await agentApi('/api/douyin/agent/listen', {
            method: 'POST',
            body: JSON.stringify({ seconds }),
            timeoutMs: 35000,
            headers: callerAuthHeaders(tok),
        });
        const lines = [];
        if (data?.filePath) {
            lines.push(`[抖音原声音轨已就绪 (${data.mimeType || 'audio/webm'}, ${Math.round((data.bytes || 0) / 1024)}KB, ${data.durationSec || seconds}s)] 如需直接听人物对白、语调或 BGM，请调用 read_file(Path=${JSON.stringify(data.filePath)})。`);
        }
        lines.push(serializeModelData({
            ok: Boolean(data?.ok),
            filePath: data?.filePath || '',
            durationSec: data?.durationSec || seconds,
            state: data?.state || null,
        }));
        return { content: [{ type: 'text', text: lines.join('\n') }] };
    }
    catch (error) {
        return {
            content: [{ type: 'text', text: `录制抖音视频原声失败：${error?.message ?? error}` }],
            isError: true,
        };
    }
}
export async function douyinWindowMode({ mode, token = '' }, { agentApi, serializeModelData, callerAuthHeaders }) {
    try {
        const tok = String(token || '').trim();
        const data = await agentApi('/api/douyin/agent/window', {
            method: 'POST',
            body: JSON.stringify({ mode }),
            timeoutMs: 15000,
            headers: callerAuthHeaders(tok),
        });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
    }
    catch (error) {
        return {
            content: [
                { type: 'text', text: `切换抖音专用浏览器窗口状态失败：${error?.message ?? error}` },
            ],
            isError: true,
        };
    }
}
export async function douyinSocialStatus({ token = '' }, { agentApi, serializeModelData, callerAuthHeaders }) {
    try {
        const tok = String(token || '').trim();
        const data = await agentApi('/api/douyin/agent/social', {
            method: 'POST',
            body: JSON.stringify({ action: 'status' }),
            timeoutMs: 15000,
            headers: callerAuthHeaders(tok),
        });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
    }
    catch (error) {
        return {
            content: [{ type: 'text', text: `读取抖音社交外发状态失败：${error?.message ?? error}` }],
            isError: true,
        };
    }
}
export async function douyinForwardVideo({ recipientName, token = '' }, { agentApi, serializeModelData, callerAuthHeaders }) {
    try {
        const tok = String(token || '').trim();
        const data = await agentApi('/api/douyin/agent/social', {
            method: 'POST',
            body: JSON.stringify({ action: 'forward', recipientName }),
            timeoutMs: 25000,
            headers: callerAuthHeaders(tok),
        });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
    }
    catch (error) {
        return {
            content: [{ type: 'text', text: `转发抖音视频失败：${error?.message ?? error}` }],
            isError: true,
        };
    }
}
export async function douyinCommentVideo({ text, mentions, token = '', }, { agentApi, serializeModelData, callerAuthHeaders }) {
    try {
        const tok = String(token || '').trim();
        const data = await agentApi('/api/douyin/agent/social', {
            method: 'POST',
            body: JSON.stringify({
                action: 'comment',
                text,
                ...(Array.isArray(mentions) && mentions.length ? { mentions } : {}),
            }),
            timeoutMs: 25000,
            headers: callerAuthHeaders(tok),
        });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
    }
    catch (error) {
        return {
            content: [{ type: 'text', text: `发表抖音公开评论失败：${error?.message ?? error}` }],
            isError: true,
        };
    }
}
export async function douyinReplyDm({ recipientName, text, mentions, token = '', }, { agentApi, serializeModelData, callerAuthHeaders }) {
    try {
        const tok = String(token || '').trim();
        const data = await agentApi('/api/douyin/agent/reply', {
            method: 'POST',
            body: JSON.stringify({
                recipientName,
                text,
                ...(Array.isArray(mentions) && mentions.length ? { mentions } : {}),
            }),
            timeoutMs: 25000,
            headers: callerAuthHeaders(tok),
        });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
    }
    catch (error) {
        return {
            content: [{ type: 'text', text: `发送抖音私信聊天失败：${error?.message ?? error}` }],
            isError: true,
        };
    }
}
