import { fallbackChannel } from '../runtime-error-telemetry.js';
import { extractNcmLinkInfo } from './ncm-library.js';
function normalizeNcmSongIdInput(rawInput = '') {
    const s = String(rawInput ?? '').trim();
    if (!s)
        return '';
    if (/^\d+$/.test(s))
        return s;
    const pref = /^(?:163|netease|wy|ncm)\s*[:：]\s*(\d+)$/i.exec(s);
    if (pref)
        return pref[1];
    const info = extractNcmLinkInfo(s);
    if (info?.songId && /^\d+$/.test(String(info.songId)))
        return String(info.songId);
    return '';
}
function normalizeTogetherPlayMode(rawMode = '') {
    const s = String(rawMode ?? '')
        .trim()
        .toUpperCase()
        .replace(/[\s-]+/g, '_');
    if (!s)
        return '';
    if (['ORDER', 'ORDER_LOOP', 'LIST_LOOP', 'LOOP', '列表循环', '顺序', '顺序播放'].includes(s))
        return 'ORDER_LOOP';
    if (['SINGLE', 'SINGLE_LOOP', 'REPEAT_ONE', 'ONE', '单曲', '单曲循环'].includes(s))
        return 'SINGLE_LOOP';
    if (['RANDOM', 'SHUFFLE', '随机', '随机播放'].includes(s))
        return 'RANDOM';
    return '';
}
function hasRoom(state) {
    return Boolean(state.room?.active);
}
async function advanceTrack({ weapiPost, pushLog, saveState }, { fetchSongDetail }, state, targetId, matchedCandidates) {
    let queueIds = Array.isArray(state.room.queueIds) ? state.room.queueIds.map(String).filter(Boolean) : [];
    let curSongId = String(state.room.songId || '').trim();
    if (!targetId && queueIds.length <= 1) {
        try {
            const syncRes = await weapiPost('/weapi/listen/together/sync/playlist/get', {
                roomId: state.room.roomId,
            });
            const pl = syncRes?.data?.data?.playlist;
            const pm = String(pl?.playMode || state.room.playMode || 'ORDER_LOOP');
            const rawList = pm.includes('RANDOM') && Array.isArray(pl?.randomList) && pl.randomList.length
                ? pl.randomList
                : Array.isArray(pl?.displayList?.result)
                    ? pl.displayList.result
                    : [];
            if (rawList.length) {
                queueIds = rawList.map((x) => String(x)).filter(Boolean);
                state.room.queueIds = queueIds;
            }
            const cmdTarget = syncRes?.data?.data?.playCommand?.targetSongId;
            if (cmdTarget)
                curSongId = String(cmdTarget);
        }
        catch (cause) {
            fallbackChannel.publish('ncm-together:fallback:controlQueue.weapiPost', cause);
        }
    }
    let nextId = targetId;
    if (!nextId) {
        if (queueIds.length > 1) {
            const idx = curSongId ? queueIds.indexOf(curSongId) : -1;
            nextId =
                idx >= 0
                    ? queueIds[(idx + 1) % queueIds.length]
                    : queueIds.find((id) => id !== curSongId) || queueIds[0];
        }
        else if (queueIds.length === 1) {
            if (queueIds[0] !== curSongId || String(state.room.playMode || '').includes('SINGLE')) {
                nextId = queueIds[0];
            }
            else {
                return {
                    ok: false,
                    error: '当前一起听歌单仅有 1 首歌曲，请先点歌加入队列，或在 next 时传入 query / songId 直接指定切歌',
                };
            }
        }
        else {
            return { ok: false, error: '当前一起听房间歌单为空，请先点歌或传入 query / songId 指定切歌' };
        }
    }
    // 若指定切播的新歌尚未在房间歌单中，先推入歌单再发切播指令
    if (targetId && !queueIds.includes(String(nextId))) {
        const addRes = await weapiPost('/weapi/listen/together/sync/list/command/report', {
            roomId: state.room.roomId,
            commandType: 'ADD',
            addSongIds: JSON.stringify([Number(nextId)]),
            commandInfo: JSON.stringify({
                commandType: 'ADD',
                anchorSongId: curSongId || '',
                addSongIds: [Number(nextId)],
            }),
        });
        const addCode = Number(addRes?.data?.code ?? 200);
        if (addCode && addCode !== 200) {
            return {
                ok: false,
                error: addRes?.data?.message || `将歌曲加入一起听歌单失败 (code=${addCode})`,
            };
        }
        const insIdx = curSongId ? queueIds.indexOf(curSongId) : -1;
        if (insIdx >= 0)
            queueIds.splice(insIdx + 1, 0, String(nextId));
        else
            queueIds.push(String(nextId));
        state.room.queueIds = queueIds;
    }
    const playRes = await weapiPost('/weapi/listen/together/play/command/report', {
        roomId: state.room.roomId,
        commandInfo: JSON.stringify({
            commandType: 'NEXT',
            playStatus: 'PLAY',
            targetSongId: String(nextId),
            progress: 0,
        }),
    });
    const playCode = Number(playRes?.data?.code ?? 200);
    if (playCode && playCode !== 200) {
        return { ok: false, error: playRes?.data?.message || `一起听切歌指令失败 (code=${playCode})` };
    }
    const detail = await fetchSongDetail(nextId).catch(() => {
        const cand = matchedCandidates?.find((c) => String(c.songId) === String(nextId));
        return { songId: String(nextId), name: cand?.name || String(nextId), artist: cand?.artist || '' };
    });
    Object.assign(state.room, detail, {
        songId: String(nextId),
        playing: true,
        positionSec: 0,
        positionSyncedAt: Date.now(),
    });
    saveState();
    pushLog(`已切歌至：《${detail.name}》- ${detail.artist}`);
    return { ok: true, action: 'next', songId: String(nextId), song: detail };
}
async function addTrack({ weapiPost, pushLog, saveState }, { fetchSongDetail }, state, targetId, matchedCandidates) {
    if (!targetId) {
        return { ok: false, error: '推歌进房间请提供 query（歌名/歌手）或 songId' };
    }
    const curSongId = String(state.room.songId || '').trim();
    const listRes = await weapiPost('/weapi/listen/together/sync/list/command/report', {
        roomId: state.room.roomId,
        commandType: 'ADD',
        addSongIds: JSON.stringify([Number(targetId)]),
        commandInfo: JSON.stringify({
            commandType: 'ADD',
            anchorSongId: curSongId || '',
            addSongIds: [Number(targetId)],
        }),
    });
    const listCode = Number(listRes?.data?.code ?? 200);
    if (listCode && listCode !== 200) {
        return { ok: false, error: listRes?.data?.message || `向一起听歌单推歌失败 (code=${listCode})` };
    }
    const queueIds = Array.isArray(state.room.queueIds) ? state.room.queueIds.map(String).filter(Boolean) : [];
    if (!queueIds.includes(String(targetId))) {
        queueIds.push(String(targetId));
        state.room.queueIds = queueIds;
    }
    const detail = await fetchSongDetail(targetId).catch(() => {
        const cand = matchedCandidates?.find((c) => String(c.songId) === String(targetId));
        return {
            songId: String(targetId),
            name: cand?.name || String(targetId),
            artist: cand?.artist || '',
        };
    });
    if (!curSongId) {
        await weapiPost('/weapi/listen/together/play/command/report', {
            roomId: state.room.roomId,
            commandInfo: JSON.stringify({
                commandType: 'PLAY',
                playStatus: 'PLAY',
                targetSongId: String(targetId),
                progress: 0,
            }),
        }).catch(() => null);
        Object.assign(state.room, detail, {
            songId: String(targetId),
            playing: true,
            positionSec: 0,
            positionSyncedAt: Date.now(),
        });
    }
    saveState();
    pushLog(`已向一起听歌单推送：《${detail.name}》- ${detail.artist}`);
    return {
        ok: true,
        action: 'add',
        songId: String(targetId),
        song: detail,
        ...(matchedCandidates ? { candidates: matchedCandidates.slice(0, 3) } : {}),
    };
}
export function createQueue(runtime, library) {
    const { state, weapiPost, saveState, pushLog } = runtime;
    const { fetchSongDetail, resolveLinkFromText, searchSongsWithMeta } = library;
    async function controlQueue({ action = 'add', songId = '', query = '', playMode = '' } = {}) {
        const act = String(action || 'add')
            .trim()
            .toLowerCase();
        const rawQuery = String(query ?? '').trim();
        const rawSongId = String(songId ?? '').trim();
        // 1. 只读搜歌（可在进房前或房内先核对候选版本，避免盲推错版）
        if (act === 'search') {
            if (!rawQuery && !rawSongId) {
                return { ok: false, error: '搜歌请提供关键词 query' };
            }
            const directId = normalizeNcmSongIdInput(rawSongId || rawQuery);
            if (directId) {
                const detail = await fetchSongDetail(directId).catch(() => null);
                return detail
                    ? { ok: true, action: 'search', query: rawQuery || directId, items: [detail] }
                    : { ok: false, error: `未找到指定 songId 的歌曲信息：${directId}` };
            }
            if (/https?:\/\//i.test(rawQuery)) {
                const linkInfo = await resolveLinkFromText(rawQuery);
                if (linkInfo?.songId) {
                    const detail = await fetchSongDetail(linkInfo.songId).catch(() => null);
                    if (detail)
                        return { ok: true, action: 'search', query: rawQuery, items: [detail] };
                }
            }
            const searched = await searchSongsWithMeta(rawQuery, 6);
            if (!searched.items.length && (searched.upstreamError || searched.decoyBlocked)) {
                const reason = searched.decoyBlocked ? '触发反爬蜜罐拦截' : searched.upstreamError;
                return {
                    ok: false,
                    error: `网易云搜歌失败（${reason}），请稍后重试或直接传入网易云歌曲链接 / songId`,
                };
            }
            return { ok: true, action: 'search', query: rawQuery, items: searched.items };
        }
        if (!state.cookie || !hasRoom(state)) {
            return { ok: false, error: '当前未在一起听房间中' };
        }
        // 2. 切换播放模式（统一兼容 ORDER_LOOP / LIST_LOOP / SINGLE_LOOP / RANDOM）
        if (act === 'mode') {
            const m = normalizeTogetherPlayMode(playMode);
            if (!m) {
                return {
                    ok: false,
                    error: '切换播放模式请提供有效的 playMode（ORDER_LOOP / LIST_LOOP / SINGLE_LOOP / RANDOM）',
                };
            }
            const modeRes = await weapiPost('/weapi/listen/together/play/command/report', {
                roomId: state.room.roomId,
                commandInfo: JSON.stringify({ commandType: 'CHANGE_PLAY_MODE', playMode: m }),
            });
            const modeCode = Number(modeRes?.data?.code ?? 200);
            if (modeCode && modeCode !== 200) {
                return {
                    ok: false,
                    error: modeRes?.data?.message || `切换一起听播放模式失败 (code=${modeCode})`,
                };
            }
            state.room.playMode = m;
            saveState();
            pushLog(`已切换播放模式：${m}`);
            return { ok: true, action: 'mode', playMode: m };
        }
        // 3. 解析可选的指定歌曲（支持数字 songId、netease:ID、网易云长短链、关键词相关性搜歌）
        let targetId = '';
        let matchedCandidates = null;
        if (rawSongId) {
            if (/https?:\/\//i.test(rawSongId)) {
                const parsedLink = await resolveLinkFromText(rawSongId);
                targetId = normalizeNcmSongIdInput(parsedLink?.songId || '');
            }
            else {
                targetId = normalizeNcmSongIdInput(rawSongId);
            }
            if (!targetId) {
                return {
                    ok: false,
                    error: `无效的网易云 songId：${rawSongId}（需为纯数字歌曲 ID 或网易云歌曲链接）`,
                };
            }
        }
        else if (rawQuery) {
            if (/https?:\/\//i.test(rawQuery)) {
                const parsedLink = await resolveLinkFromText(rawQuery);
                targetId = normalizeNcmSongIdInput(parsedLink?.songId || '');
            }
            if (!targetId) {
                targetId = normalizeNcmSongIdInput(rawQuery);
            }
            if (!targetId) {
                const searched = await searchSongsWithMeta(rawQuery, 5);
                if (!searched.items.length) {
                    if (searched.upstreamError || searched.decoyBlocked) {
                        const reason = searched.decoyBlocked ? '上游返回风控无关结果已拦截' : searched.upstreamError;
                        return {
                            ok: false,
                            error: `网易云搜歌失败（${reason}），可尝试直接发送网易云歌曲链接或 songId`,
                        };
                    }
                    return { ok: false, error: `未搜到与「${rawQuery}」匹配的歌曲` };
                }
                matchedCandidates = searched.items;
                targetId = searched.items[0].songId;
            }
        }
        // 4. 切歌（action === 'next'）：支持无参切房间队列下一首，也支持指定 songId / query 立即插播切歌
        if (act === 'next') {
            return advanceTrack(runtime, library, state, targetId, matchedCandidates);
        }
        // 5. 点歌加入队列（action === 'add'）
        if (act === 'add') {
            return addTrack(runtime, library, state, targetId, matchedCandidates);
        }
        return { ok: false, error: `不支持的歌单操作 action：${action}（可选 add / next / mode / search）` };
    }
    return controlQueue;
}
