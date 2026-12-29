import { fallbackChannel } from '../runtime-error-telemetry.js';
import { message } from './ncm-types.js';
function createRoomJoin({ state, weapiPost, pushLog }, { resolveLinkFromText, fetchSongDetail, fetchSongLyrics }, startRoomHeartbeat) {
    async function createOrJoinRoom({ input = '' } = {}) {
        if (!state.cookie)
            return { ok: false, error: '请先在控制台「网易云接入」使用小号扫码登录' };
        const trimmed = String(input || '').trim();
        if (trimmed) {
            const parsed = await resolveLinkFromText(trimmed);
            const roomId = parsed?.roomId || (/^[a-zA-Z0-9_-]{6,64}$/.test(trimmed) ? trimmed : '');
            if (!roomId)
                return { ok: false, error: '未识别到有效的一起听房间链接或 roomId' };
            const checkRes = await weapiPost('/weapi/listen/together/room/check', { roomId }).catch(() => null);
            if (parsed?.inviterId) {
                await weapiPost('/weapi/listen/together/play/invitation/accept', {
                    refer: 'songplay_more',
                    roomId,
                    inviterId: parsed.inviterId,
                    ...(parsed.songId ? { songId: parsed.songId } : {}),
                }).catch(() => null);
            }
            state.room = {
                roomId,
                inviteUrl: parsed?.url || `https://st.music.163.com/listen-together/share/?roomId=${roomId}`,
                active: true,
                songId: parsed?.songId || '',
                name: '',
                artist: '',
                album: '',
                coverUrl: '',
                durationSec: 0,
                positionSec: 0,
                positionSyncedAt: Date.now(),
                playing: false,
                userCount: 2,
                soloEmptySince: 0,
                playMode: 'ORDER',
            };
            if (parsed?.songId) {
                try {
                    const detail = await fetchSongDetail(parsed.songId);
                    Object.assign(state.room, detail);
                    void fetchSongLyrics(parsed.songId);
                }
                catch (cause) {
                    fallbackChannel.publish('ncm-together:fallback:createOrJoinRoom.fetchSongDetail', cause);
                }
            }
            startRoomHeartbeat();
            pushLog(`已加入一起听房间：${roomId}${state.room.name ? `（当前：《${state.room.name}》）` : ''}`);
            return { ok: true, room: state.room, raw: checkRes?.data?.data || null };
        }
        // 创建新房间
        const { data } = await weapiPost('/weapi/listen/together/room/create', {});
        const roomId = String(data?.data?.roomInfo?.roomId || data?.data?.roomId || '');
        if (!roomId) {
            return {
                ok: false,
                error: data?.message || '创建一起听房间失败（可能触发风控或小号未实名/需刷新登录）',
            };
        }
        const inviteUrl = `https://y.music.163.com/m/listen-together?roomId=${roomId}`;
        state.room = {
            roomId,
            inviteUrl,
            active: true,
            songId: '',
            name: '',
            artist: '',
            album: '',
            coverUrl: '',
            durationSec: 0,
            positionSec: 0,
            positionSyncedAt: Date.now(),
            playing: false,
            userCount: 1,
            soloEmptySince: 0,
            playMode: 'ORDER',
        };
        startRoomHeartbeat();
        pushLog(`已创建一起听房间：${roomId}`);
        return { ok: true, room: state.room, inviteUrl };
    }
    return createOrJoinRoom;
}
function createPoller(runtime, library, callbacks) {
    const { state, weapiPost, pushLog, saveState, log, lyricsMemCache } = runtime;
    const { fetchSongDetail, fetchSongLyrics } = library;
    const { stopRoomHeartbeat, leaveRoom, getCurrentPositionSec, scheduleTrackChangeNotify } = callbacks;
    async function pollRoomStatusOnce() {
        if (!state.cookie || !state.room?.active)
            return null;
        try {
            const { data } = await weapiPost('/weapi/listen/together/status/get', {});
            const info = data?.data;
            if (!info || info.inRoom === false) {
                if (state.room?.active) {
                    pushLog('检测到一起听房间已结束，自动停止心跳');
                    stopRoomHeartbeat();
                }
                return null;
            }
            const roomInfo = info.roomInfo || {};
            const roomId = String(roomInfo.roomId || state.room.roomId || '');
            const connStatus = String(info.status || '').toUpperCase();
            const userCount = Array.isArray(roomInfo.roomUsers) ? roomInfo.roomUsers.length : info.inRoom ? 2 : 0;
            const ownerGone = userCount <= 1 || (connStatus && connStatus !== 'CONNECTED');
            if (ownerGone) {
                state.room.playing = false;
                state.room.userCount = userCount;
                if (!state.room.soloEmptySince) {
                    state.room.soloEmptySince = Date.now();
                    saveState();
                    return state.room;
                }
                if (Date.now() - state.room.soloEmptySince >= 15 * 1000) {
                    pushLog('检测到主人已离开一起听房间（仅剩 Bot 超过 15 秒），自动退出房间停止听歌');
                    await leaveRoom('主人已离开一起听房间');
                    return null;
                }
                saveState();
                return state.room;
            }
            state.room.soloEmptySince = 0;
            // 关键：从 /weapi/listen/together/sync/playlist/get 读取真实播放歌曲、播放状态、毫秒进度与歌单队列
            let songId = String(state.room.songId || '');
            let playing = state.room.playing === true;
            let posSec = getCurrentPositionSec();
            let queueIds = Array.isArray(state.room.queueIds) ? state.room.queueIds : [];
            let playMode = String(state.room.playMode || 'ORDER_LOOP');
            const applyRoomSync = async (activeRoom) => {
                try {
                    const syncRes = await weapiPost('/weapi/listen/together/sync/playlist/get', { roomId });
                    const pl = syncRes?.data?.data?.playlist;
                    if (pl?.playMode)
                        playMode = String(pl.playMode);
                    const rawList = playMode.includes('RANDOM') && Array.isArray(pl?.randomList) && pl.randomList.length
                        ? pl.randomList
                        : Array.isArray(pl?.displayList?.result)
                            ? pl.displayList.result
                            : [];
                    if (rawList.length) {
                        queueIds = rawList.map((x) => String(x)).filter(Boolean);
                        activeRoom.queueIds = queueIds;
                    }
                    activeRoom.playMode = playMode;
                    const cmd = syncRes?.data?.data?.playCommand;
                    if (cmd && typeof cmd === 'object') {
                        if (cmd.targetSongId)
                            songId = String(cmd.targetSongId);
                        playing = String(cmd.playStatus || '').toUpperCase() === 'PLAY';
                        const baseMs = Number(cmd.progress) || 0;
                        const seqTs = Number(cmd.serverSeq) || 0;
                        const elapsedMs = playing && seqTs > 0 ? Math.max(0, Date.now() - seqTs) : 0;
                        posSec = Math.max(0, (baseMs + elapsedMs) / 1000);
                    }
                    // 自然播完自动顺延：当 playCommand 尚未更新且推算进度已超过当前曲目时长时，按歌单队列自动推进到下一首
                    if (playing && songId && posSec > 0) {
                        for (let hops = 0; hops < 12; hops++) {
                            const curDetail = await fetchSongDetail(songId).catch(() => null);
                            const dur = Number(curDetail?.durationSec || 0);
                            if (!dur || posSec < dur)
                                break;
                            if (playMode.includes('SINGLE')) {
                                posSec = posSec % dur;
                                break;
                            }
                            const idx = queueIds.indexOf(songId);
                            if (idx < 0 || queueIds.length <= 1) {
                                posSec = dur;
                                break;
                            }
                            posSec -= dur;
                            songId = queueIds[(idx + 1) % queueIds.length];
                        }
                    }
                }
                catch (syncErr) {
                    log(`[ncm] 同步一起听播放指令失败: ${message(syncErr)}`);
                }
            };
            if (roomId) {
                await applyRoomSync(state.room);
            }
            const prevSongId = state.room.songId;
            state.room.roomId = roomId;
            state.room.playing = playing;
            state.room.positionSec = posSec;
            state.room.positionSyncedAt = Date.now();
            state.room.userCount = userCount;
            if (songId && (songId !== prevSongId || !state.room.name)) {
                state.room.songId = songId;
                try {
                    const detail = await fetchSongDetail(songId);
                    Object.assign(state.room, detail);
                    await fetchSongLyrics(songId);
                    if (songId !== prevSongId)
                        pushLog(`切歌同步：《${detail.name}》- ${detail.artist}`);
                }
                catch (cause) {
                    fallbackChannel.publish('ncm-together:fallback:pollRoomStatusOnce.fetchSongDetail', cause);
                }
                if (songId !== prevSongId)
                    scheduleTrackChangeNotify(songId);
            }
            else if (songId && !lyricsMemCache.has(songId)) {
                // 重启恢复房间时补拉当前歌歌词
                await fetchSongLyrics(songId).catch((cause) => fallbackChannel.publish('v5.ncm-room:fallback:pollRoomStatusOnce.fetchSongLyrics', cause));
            }
            if (state.room.durationSec > 0 && state.room.positionSec > state.room.durationSec) {
                state.room.positionSec = state.room.durationSec;
            }
            saveState();
            return state.room;
        }
        catch (err) {
            log(`[ncm] 同步一起听状态失败: ${message(err)}`);
            return null;
        }
    }
    return pollRoomStatusOnce;
}
export function createListeningRoom(runtime, library) {
    const { cfg, state, onTrackChanged, weapiPost, saveState, pushLog } = runtime;
    let heartbeatTimer = null;
    let trackDebounceTimer = null;
    let lastNotifiedSongId = '';
    // ── 一起听房间管理与心跳 ──────────────────────────────────────────────
    function getCurrentPositionSec() {
        const r = state.room;
        if (!r || !r.active)
            return 0;
        let pos = Number(r.positionSec) || 0;
        if (r.playing && r.positionSyncedAt > 0) {
            pos += (Date.now() - r.positionSyncedAt) / 1000;
        }
        if (r.durationSec > 0)
            pos = Math.min(r.durationSec, pos);
        return Math.max(0, Number(pos.toFixed(1)));
    }
    function scheduleTrackChangeNotify(songId) {
        if (trackDebounceTimer)
            clearTimeout(trackDebounceTimer);
        const sec = cfg().trackChangeDebounceSec;
        trackDebounceTimer = setTimeout(() => {
            trackDebounceTimer = null;
            if (!state.room?.active || !state.room.playing)
                return;
            if (state.room.userCount <= 1)
                return;
            if (state.room.songId !== songId || lastNotifiedSongId === songId)
                return;
            lastNotifiedSongId = songId;
            if (typeof onTrackChanged === 'function') {
                void onTrackChanged({
                    songId,
                    room: { ...state.room, positionSec: getCurrentPositionSec() },
                    cachedCard: state.songCards[songId] || null,
                });
            }
        }, sec * 1000);
        trackDebounceTimer.unref?.();
    }
    function startRoomHeartbeat() {
        stopRoomHeartbeat({ keepActive: true });
        if (!state.room)
            return;
        state.room.active = true;
        void pollRoomStatusOnce();
        let tickCount = 0;
        heartbeatTimer = setInterval(async () => {
            if (!state.room?.active || !state.cookie) {
                stopRoomHeartbeat();
                return;
            }
            tickCount += 1;
            // 每 8 秒同步一次播放指令与进度，每 24 秒（3 轮）发一次心跳
            if (tickCount % 3 === 1) {
                try {
                    await weapiPost('/weapi/listen/together/heartbeat', {
                        roomId: state.room.roomId,
                        songId: state.room.songId || '',
                        playStatus: state.room.playing ? 'PLAY' : 'PAUSE',
                        progress: Math.round(getCurrentPositionSec() * 1000),
                    });
                }
                catch (cause) {
                    fallbackChannel.publish('ncm-together:fallback:startRoomHeartbeat.weapiPost', cause);
                }
            }
            await pollRoomStatusOnce();
        }, 8 * 1000);
        heartbeatTimer.unref?.();
    }
    function stopRoomHeartbeat({ keepActive = false } = {}) {
        if (heartbeatTimer) {
            clearInterval(heartbeatTimer);
            heartbeatTimer = null;
        }
        if (trackDebounceTimer) {
            clearTimeout(trackDebounceTimer);
            trackDebounceTimer = null;
        }
        if (!keepActive && state.room) {
            state.room.active = false;
            state.room.playing = false;
            saveState();
        }
    }
    async function leaveRoom(reason = '主动离开房间') {
        if (state.room?.roomId && state.cookie) {
            try {
                await weapiPost('/weapi/listen/together/end/v2', { roomId: state.room.roomId });
            }
            catch (cause) {
                fallbackChannel.publish('ncm-together:fallback:leaveRoom.weapiPost', cause);
            }
        }
        stopRoomHeartbeat();
        pushLog(`已退出一起听房间（${reason}）`);
        return { ok: true };
    }
    const pollRoomStatusOnce = createPoller(runtime, library, {
        stopRoomHeartbeat,
        leaveRoom,
        getCurrentPositionSec,
        scheduleTrackChangeNotify,
    });
    const createOrJoinRoom = createRoomJoin(runtime, library, startRoomHeartbeat);
    return { startRoomHeartbeat, stopRoomHeartbeat, createOrJoinRoom, leaveRoom, getCurrentPositionSec };
}
