export async function ncmRoomJoin({ input = '', key = '', token = '', }, { agentApi, desktopOwnerHeaders, serializeModelData, resolveBoundKey }) {
    try {
        const tok = String(token || '').trim();
        const data = await agentApi('/api/ncm/agent/room-join', {
            method: 'POST',
            body: JSON.stringify({ input: String(input || ''), key: key ? resolveBoundKey(key) || key : '' }),
            timeoutMs: 30000,
            headers: tok ? { 'x-agent-token': tok } : desktopOwnerHeaders(),
        });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
    }
    catch (error) {
        return {
            content: [{ type: 'text', text: `网易云一起听进房失败：${error?.message ?? error}` }],
            isError: true,
        };
    }
}
export async function ncmRoomStatus({ key = '', token = '', }, { agentApi, desktopOwnerHeaders, serializeModelData, resolveBoundKey }) {
    try {
        const tok = String(token || '').trim();
        const data = await agentApi('/api/ncm/agent/room-status', {
            method: 'POST',
            body: JSON.stringify({ key: key ? resolveBoundKey(key) || key : '' }),
            timeoutMs: 15000,
            headers: tok ? { 'x-agent-token': tok } : desktopOwnerHeaders(),
        });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
    }
    catch (error) {
        return {
            content: [{ type: 'text', text: `查询网易云房间状态失败：${error?.message ?? error}` }],
            isError: true,
        };
    }
}
export async function ncmQueueControl({ action, query = '', songId = '', playMode = '', key = '', token = '', }, { agentApi, desktopOwnerHeaders, serializeModelData, resolveBoundKey }) {
    try {
        const tok = String(token || '').trim();
        const data = await agentApi('/api/ncm/agent/queue', {
            method: 'POST',
            body: JSON.stringify({
                action,
                query: String(query || ''),
                songId: songId !== undefined && songId !== null ? String(songId) : '',
                playMode: String(playMode || ''),
                key: key ? resolveBoundKey(key) || key : '',
            }),
            timeoutMs: 25000,
            headers: tok ? { 'x-agent-token': tok } : desktopOwnerHeaders(),
        });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
    }
    catch (error) {
        return {
            content: [{ type: 'text', text: `控制网易云一起听歌单失败：${error?.message ?? error}` }],
            isError: true,
        };
    }
}
export async function ncmGetLyrics({ songId, positionSec, key = '', token = '', }, { agentApi, desktopOwnerHeaders, serializeModelData, resolveBoundKey }) {
    try {
        const tok = String(token || '').trim();
        const payload = { key: key ? resolveBoundKey(key) || key : '' };
        if (songId !== undefined && songId !== null && String(songId).trim() !== '')
            payload.songId = String(songId).trim();
        if (positionSec !== undefined)
            payload.positionSec = positionSec;
        const data = await agentApi('/api/ncm/agent/lyrics', {
            method: 'POST',
            body: JSON.stringify(payload),
            timeoutMs: 15000,
            headers: tok ? { 'x-agent-token': tok } : desktopOwnerHeaders(),
        });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
    }
    catch (error) {
        return {
            content: [{ type: 'text', text: `获取网易云歌词失败：${error?.message ?? error}` }],
            isError: true,
        };
    }
}
export async function ncmAnalyzeTrack({ action = 'prepare', songId, url = '', clipSec, card, key = '', token = '', }, { agentApi, desktopOwnerHeaders, serializeModelData, resolveBoundKey }) {
    try {
        const tok = String(token || '').trim();
        const payload = {
            action,
            key: key ? resolveBoundKey(key) || key : '',
        };
        if (songId !== undefined && songId !== null && String(songId).trim() !== '')
            payload.songId = String(songId).trim();
        if (url)
            payload.url = String(url);
        if (clipSec !== undefined)
            payload.clipSec = clipSec;
        if (card)
            payload.card = card;
        const data = await agentApi('/api/ncm/agent/analyze', {
            method: 'POST',
            body: JSON.stringify(payload),
            timeoutMs: 60000,
            headers: tok ? { 'x-agent-token': tok } : desktopOwnerHeaders(),
        });
        const lines = [];
        const audioPath = data?.audioFilePath || data?.audioFile || '';
        if (audioPath && !data?.cached) {
            const resolvedSongId = String(data?.songId || data?.detail?.songId || songId || '');
            lines.push(`[网易云收听音轨已就绪] 请调用 read_file(Path=${JSON.stringify(audioPath)}) 原生收听，听完后调用 ncm_analyze_track(action="save_card", songId=${JSON.stringify(resolvedSongId)}, card={...}) 永久缓存该 Song ID 听感卡片（下次再听 0 音频消耗）。`);
        }
        lines.push(serializeModelData(data));
        return { content: [{ type: 'text', text: lines.join('\n') }] };
    }
    catch (error) {
        return {
            content: [{ type: 'text', text: `网易云曲目分析失败：${error?.message ?? error}` }],
            isError: true,
        };
    }
}
