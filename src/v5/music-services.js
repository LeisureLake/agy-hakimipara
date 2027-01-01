import { openPolicy } from './plugin-services.js';
import { withTimeout } from './extension-definition.js';
import { fallbackChannel } from '../runtime-error-telemetry.js';
import { encryptWeapi, filterAndRankMusicCandidates, isNeteaseDecoySongList, normalizeMusicQueryTokens, scoreMusicCandidateRelevance, } from '../ncm-together.js';
import { sanitizeUntrustedText } from '../qq-model-view.js';
function createNeteaseCatalog({ musicHttpRequest, NE_ORIGIN, upgradeToHttps, parseBilingualLyrics, }) {
    // ── 网易云音乐：详情 / 歌词 / 热评 / 音源 / 搜索 ──────────────────────────
    async function fetchNeteaseSongDetail(songId) {
        const idNum = Number(songId);
        const form = new URLSearchParams({
            c: JSON.stringify([{ id: idNum }]),
            ids: JSON.stringify([idNum]),
        });
        const r = await musicHttpRequest(`${NE_ORIGIN}/api/v3/song/detail`, {
            method: 'POST',
            headers: { 'content-type': 'application/x-www-form-urlencoded' },
            body: form.toString(),
            attachCookie: true,
        });
        let song = r.json()?.songs?.[0];
        if (!song) {
            const r2 = await musicHttpRequest(`${NE_ORIGIN}/api/song/detail/?id=${encodeURIComponent(songId)}&ids=%5B${encodeURIComponent(songId)}%5D`, {
                attachCookie: true,
            });
            song = r2.json()?.songs?.[0];
        }
        if (!song)
            throw new Error(`未找到网易云音乐曲目 (id=${songId})`);
        const artistsList = Array.isArray(song.ar) ? song.ar : Array.isArray(song.artists) ? song.artists : [];
        const albumObj = song.al || song.album || {};
        const durationMs = Number(song.dt ?? song.duration ?? 0);
        const fee = Number(song.fee ?? 0);
        return {
            platform: 'netease',
            platformName: '网易云音乐',
            id: String(song.id || songId),
            songId: String(song.id || songId),
            songMid: '',
            title: sanitizeUntrustedText(song.name || '未知歌曲'),
            artists: artistsList
                .map((a) => sanitizeUntrustedText(a?.name || ''))
                .filter(Boolean)
                .join(' / ') || '未知歌手',
            album: sanitizeUntrustedText(albumObj?.name || ''),
            durationSec: durationMs > 0 ? Math.round(durationMs / 1000) : 0,
            coverUrl: albumObj?.picUrl ? `${upgradeToHttps(albumObj.picUrl)}?param=300y300` : '',
            isVip: fee === 1 || fee === 4,
            fee,
            shareUrl: `${NE_ORIGIN}/#/song?id=${song.id || songId}`,
        };
    }
    async function fetchNeteaseLyrics(songId, durationSec = 0, maxLines = 120) {
        try {
            const r = await musicHttpRequest(`${NE_ORIGIN}/api/song/lyric?id=${encodeURIComponent(songId)}&lv=1&tv=1`, {
                attachCookie: false,
            });
            const data = r.json() || {};
            if (data.nolyric || data.pureMusic) {
                return {
                    hasLyrics: false,
                    pureMusic: true,
                    hasTranslation: false,
                    totalLines: 0,
                    truncated: false,
                    firstVocalSec: 0,
                    suggestedStartSec: durationSec >= 90 ? 30 : 0,
                    lines: ['[纯音乐 / 无歌词曲目，请直接通过音频文件欣赏旋律与编曲]'],
                };
            }
            return parseBilingualLyrics(data?.lrc?.lyric || '', data?.tlyric?.lyric || '', {
                maxLines,
                durationSec,
            });
        }
        catch {
            return {
                hasLyrics: false,
                hasTranslation: false,
                totalLines: 0,
                truncated: false,
                firstVocalSec: 0,
                suggestedStartSec: 0,
                lines: [],
            };
        }
    }
    return { fetchNeteaseSongDetail, fetchNeteaseLyrics };
}
function createNeteaseExtras({ musicHttpRequest, NE_ORIGIN, NE_IF3_ORIGIN, upgradeToHttps }) {
    async function fetchNeteaseHotComments(songId, limit = 6) {
        try {
            const r = await musicHttpRequest(`${NE_ORIGIN}/api/v1/resource/comments/R_SO_4_${encodeURIComponent(songId)}?limit=${limit}&offset=0`, {
                attachCookie: false,
            });
            const data = r.json() || {};
            const list = Array.isArray(data.hotComments) && data.hotComments.length > 0
                ? data.hotComments
                : Array.isArray(data.comments)
                    ? data.comments
                    : [];
            return list
                .slice(0, limit)
                .map((c) => ({
                user: sanitizeUntrustedText(c?.user?.nickname || '云村网友').slice(0, 32),
                likes: Number(c?.likedCount) || 0,
                content: sanitizeUntrustedText(c?.content || '').slice(0, 180),
            }))
                .filter((c) => c.content);
        }
        catch {
            return [];
        }
    }
    async function resolveNeteaseAudioStream(songId) {
        try {
            const form = new URLSearchParams({
                ids: JSON.stringify([Number(songId)]),
                level: 'standard',
                encodeType: 'mp3',
            });
            const r = await musicHttpRequest(`${NE_IF3_ORIGIN}/api/song/enhance/player/url/v1`, {
                method: 'POST',
                headers: { 'content-type': 'application/x-www-form-urlencoded' },
                body: form.toString(),
                attachCookie: true,
            });
            const item = r.json()?.data?.[0];
            if (item?.url && /^https?:\/\//i.test(item.url)) {
                const trial = item.freeTrialInfo && typeof item.freeTrialInfo === 'object'
                    ? {
                        startSec: Number(item.freeTrialInfo.start) || 0,
                        endSec: Number(item.freeTrialInfo.end) || 0,
                    }
                    : null;
                return {
                    url: upgradeToHttps(item.url),
                    isTrialClip: Boolean(trial),
                    trialInfo: trial,
                    br: Number(item.br) || 0,
                };
            }
        }
        catch (cause) {
            fallbackChannel.publish('music-client:lookup:resolveNeteaseAudioStream.URLSearchParams', cause);
        }
        return {
            url: `${NE_ORIGIN}/song/media/outer/url?id=${encodeURIComponent(songId)}.mp3`,
            isTrialClip: false,
            trialInfo: null,
            br: 0,
        };
    }
    return { fetchNeteaseHotComments, resolveNeteaseAudioStream };
}
function createNeteaseSearch({ loadCredentials, musicHttpRequest, NE_ORIGIN }, mapNeteaseSearchItem) {
    async function searchNeteaseSongs(query, limit = 6) {
        const q = String(query || '').trim();
        if (!q)
            return [];
        const cap = Math.min(15, Math.max(1, Number(limit) || 6));
        const fetchLimit = Math.min(20, Math.max(8, cap * 2));
        const creds = loadCredentials();
        const csrfMatch = /(?:^|;\s*)__csrf=([^;]+)/.exec(creds.neteaseCookie || '');
        const csrf = csrfMatch ? csrfMatch[1] : '';
        const queryNeteasePass = async (searchKeyword, rankQuery, requirePrimaryTitleHit = false) => {
            const { tokens: fullTokens } = normalizeMusicQueryTokens(rankQuery);
            const primaryTok = fullTokens[0] || '';
            const attempts = [
                {
                    url: `${NE_ORIGIN}/weapi/cloudsearch/get/web?csrf_token=${encodeURIComponent(csrf)}`,
                    weapi: true,
                    attachCookie: true,
                },
                {
                    url: `${NE_ORIGIN}/weapi/search/get?csrf_token=${encodeURIComponent(csrf)}`,
                    weapi: true,
                    attachCookie: true,
                },
                ...(creds.neteaseCookie
                    ? [
                        {
                            url: `${NE_ORIGIN}/weapi/cloudsearch/get/web?csrf_token=`,
                            weapi: true,
                            attachCookie: false,
                        },
                        { url: `${NE_ORIGIN}/weapi/search/get?csrf_token=`, weapi: true, attachCookie: false },
                    ]
                    : []),
                { url: `${NE_ORIGIN}/api/search/get`, weapi: false, attachCookie: true },
                { url: `${NE_ORIGIN}/api/cloudsearch/pc`, weapi: false, attachCookie: true },
            ];
            for (const att of attempts) {
                try {
                    const bodyStr = att.weapi
                        ? new URLSearchParams(encryptWeapi({
                            s: searchKeyword,
                            type: 1,
                            offset: 0,
                            limit: fetchLimit,
                            total: true,
                            csrf_token: att.attachCookie ? csrf : '',
                        })).toString()
                        : new URLSearchParams({
                            s: searchKeyword,
                            type: '1',
                            offset: '0',
                            limit: String(fetchLimit),
                            total: 'true',
                        }).toString();
                    const r = await musicHttpRequest(att.url, {
                        method: 'POST',
                        headers: { 'content-type': 'application/x-www-form-urlencoded' },
                        body: bodyStr,
                        attachCookie: att.attachCookie,
                    });
                    const parsed = r.json();
                    const code = Number(parsed?.code ?? 200);
                    if (code && code !== 200)
                        continue;
                    const rawSongs = Array.isArray(parsed?.result?.songs) ? parsed.result.songs : [];
                    if (!rawSongs.length || isNeteaseDecoySongList(rawSongs, rankQuery))
                        continue;
                    let mapped = rawSongs.map(mapNeteaseSearchItem).filter((s) => s.id && s.title);
                    if (requirePrimaryTitleHit && primaryTok) {
                        mapped = mapped.filter((item) => {
                            const t = normalizeMusicQueryTokens(`${item.title} ${(item.aliases || []).join(' ')}`);
                            return t.normFull.includes(primaryTok) || t.compactFull.includes(primaryTok);
                        });
                    }
                    const ranked = filterAndRankMusicCandidates(mapped, rankQuery, cap).map(({ aliases, ...clean }) => clean);
                    if (ranked.length > 0)
                        return ranked;
                }
                catch (cause) {
                    fallbackChannel.publish('music-client:lookup:queryNeteasePass.URLSearchParams', cause);
                }
            }
            return [];
        };
        const direct = await queryNeteasePass(q, q, false);
        if (direct.length > 0)
            return direct;
        const { tokens } = normalizeMusicQueryTokens(q);
        if (tokens.length >= 2) {
            const nonCjkPhrase = tokens.filter((t) => /^[a-z0-9]+$/i.test(t)).join(' ');
            const primaryCandidate = nonCjkPhrase.length >= 2
                ? nonCjkPhrase
                : tokens[0].length >= 2
                    ? tokens[0]
                    : tokens.reduce((a, b) => (b.length > a.length ? b : a), tokens[0]);
            if (primaryCandidate && primaryCandidate !== q.toLowerCase()) {
                const relaxed = await queryNeteasePass(primaryCandidate, q, true);
                if (relaxed.length > 0)
                    return relaxed;
            }
        }
        return [];
    }
    return searchNeteaseSongs;
}
function createSearchMapper({ NE_ORIGIN, upgradeToHttps }) {
    function mapNeteaseSearchItem(s) {
        const ar = Array.isArray(s?.ar) ? s.ar : Array.isArray(s?.artists) ? s.artists : [];
        const al = s?.al || s?.album || {};
        const fee = Number(s?.fee ?? 0);
        const id = String(s?.id || '');
        const aliases = [];
        for (const arr of [s?.alia, s?.alias, s?.tns, s?.transNames]) {
            if (Array.isArray(arr))
                aliases.push(...arr.filter(Boolean));
        }
        for (const a of ar) {
            for (const arr of [a?.alias, a?.alia, a?.tns, a?.transNames]) {
                if (Array.isArray(arr))
                    aliases.push(...arr.filter(Boolean));
            }
        }
        return {
            platform: 'netease',
            platformName: '网易云音乐',
            id,
            songId: id,
            songMid: '',
            title: sanitizeUntrustedText(s?.name || ''),
            artists: ar
                .map((a) => sanitizeUntrustedText(a?.name || ''))
                .filter(Boolean)
                .join(' / ') || '未知歌手',
            album: sanitizeUntrustedText(al?.name || ''),
            durationSec: Math.round(Number(s?.dt ?? s?.duration ?? 0) / 1000),
            isVip: fee === 1 || fee === 4,
            coverUrl: al?.picUrl ? `${upgradeToHttps(al.picUrl)}?param=300y300` : '',
            shareUrl: `${NE_ORIGIN}/#/song?id=${id}`,
            aliases,
        };
    }
    return mapNeteaseSearchItem;
}
function createQqCatalog({ musicHttpRequest, QQ_U_ORIGIN, QQ_GTIMG_ORIGIN, QQ_ORIGIN, QQ_I_ORIGIN, QQ_C_ORIGIN, parseBilingualLyrics, }) {
    async function fetchQqSongDetail({ songMid = '', songId = '' } = {}) {
        const param = {};
        if (songMid)
            param.song_mid = String(songMid);
        if (songId && /^\d+$/.test(String(songId)))
            param.song_id = Number(songId);
        const payload = {
            comm: { ct: 24, cv: 0 },
            songinfo: {
                module: 'music.pf_song_detail_svr',
                method: 'get_song_detail_yqq',
                param,
            },
        };
        const r = await musicHttpRequest(`${QQ_U_ORIGIN}/cgi-bin/musicu.fcg`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(payload),
            attachCookie: true,
        });
        const track = r.json()?.songinfo?.data?.track_info;
        if (!track || (!track.mid && !track.id)) {
            throw new Error(`未找到 QQ 音乐曲目 (${songMid || songId})`);
        }
        const mid = String(track.mid || songMid || '');
        const numId = track.id ? String(track.id) : String(songId || '');
        const singers = Array.isArray(track.singer) ? track.singer : [];
        const albumMid = String(track.album?.mid || '').trim();
        return {
            platform: 'qq',
            platformName: 'QQ音乐',
            id: mid || numId,
            songId: numId,
            songMid: mid,
            title: sanitizeUntrustedText(track.name || track.title || '未知歌曲'),
            artists: singers
                .map((s) => sanitizeUntrustedText(s?.name || ''))
                .filter(Boolean)
                .join(' / ') || '未知歌手',
            album: sanitizeUntrustedText(track.album?.name || ''),
            durationSec: Number(track.interval) || 0,
            coverUrl: albumMid ? `${QQ_GTIMG_ORIGIN}/music/photo_new/T002R300x300M000${albumMid}.jpg` : '',
            isVip: Boolean(track.pay?.pay_play === 1),
            shareUrl: mid
                ? `${QQ_ORIGIN}/n/ryqq/songDetail/${mid}`
                : `${QQ_I_ORIGIN}/v8/playsong.html?songid=${numId}`,
        };
    }
    async function fetchQqLyrics(songMid, durationSec = 0, maxLines = 120) {
        if (!songMid)
            return {
                hasLyrics: false,
                hasTranslation: false,
                totalLines: 0,
                truncated: false,
                firstVocalSec: 0,
                suggestedStartSec: 0,
                lines: [],
            };
        try {
            const q = new URLSearchParams({
                songmid: String(songMid),
                format: 'json',
                nobase64: '0',
                g_tk: '5381',
            });
            const r = await musicHttpRequest(`${QQ_C_ORIGIN}/lyric/fcgi-bin/fcg_query_lyric_new.fcg?${q.toString()}`, {
                attachCookie: true,
            });
            let text = r.text.trim();
            const cbMatch = /^[A-Za-z0-9_]+\(([\s\S]+)\)\s*;?$/.exec(text);
            if (cbMatch)
                text = cbMatch[1];
            const data = JSON.parse(text);
            const rawLrc = data?.lyric ? Buffer.from(String(data.lyric), 'base64').toString('utf8') : '';
            const rawTrans = data?.trans ? Buffer.from(String(data.trans), 'base64').toString('utf8') : '';
            return parseBilingualLyrics(rawLrc, rawTrans, { maxLines, durationSec });
        }
        catch {
            return {
                hasLyrics: false,
                hasTranslation: false,
                totalLines: 0,
                truncated: false,
                firstVocalSec: 0,
                suggestedStartSec: 0,
                lines: [],
            };
        }
    }
    return { fetchQqSongDetail, fetchQqLyrics };
}
function createQqExtras({ loadCredentials, musicHttpRequest, QQ_U_ORIGIN, QQ_STREAM_ORIGIN, upgradeToHttps, }) {
    // ── QQ 音乐：详情 / 歌词 / 热评 / 音源 / 搜索 ─────────────────────────────
    function extractQqMusicCookieUin() {
        const c = loadCredentials().qqMusicCookie;
        const m = /\buin=o?(\d{4,15})/i.exec(c);
        return m ? m[1] : '0';
    }
    async function fetchQqHotComments(songId, limit = 6) {
        if (!songId || !/^\d+$/.test(String(songId)))
            return [];
        try {
            const payload = {
                comm: { ct: 24, cv: 0 },
                comment: {
                    module: 'music.globalComment.CommentRead',
                    method: 'GetHotCommentList',
                    param: {
                        BizType: 1,
                        BizId: String(songId),
                        PageSize: limit,
                        PageNum: 0,
                        WithHot: 1,
                    },
                },
            };
            const r = await musicHttpRequest(`${QQ_U_ORIGIN}/cgi-bin/musicu.fcg`, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify(payload),
                attachCookie: false,
            });
            const list = r.json()?.comment?.data?.CommentList?.Comments || [];
            return (Array.isArray(list) ? list : [])
                .slice(0, limit)
                .map((c) => ({
                user: sanitizeUntrustedText(c?.Nick || 'QQ音乐听众').slice(0, 32),
                likes: Number(c?.PraiseNum) || 0,
                content: sanitizeUntrustedText(c?.Content || '').slice(0, 180),
            }))
                .filter((c) => c.content);
        }
        catch {
            return [];
        }
    }
    async function resolveQqAudioStream(songMid) {
        if (!songMid)
            return { url: '', isTrialClip: false, trialInfo: null };
        try {
            const uin = extractQqMusicCookieUin();
            const guid = String(1000000000 + Math.floor(Math.random() * 8999999999));
            const payload = {
                req_0: {
                    module: 'vkey.GetVkeyServer',
                    method: 'CgiGetVkey',
                    param: {
                        guid,
                        songmid: [String(songMid)],
                        songtype: [0],
                        uin,
                        loginflag: 1,
                        platform: '20',
                    },
                },
                comm: { uin: Number(uin) || 0, format: 'json', ct: 24, cv: 0 },
            };
            const r = await musicHttpRequest(`${QQ_U_ORIGIN}/cgi-bin/musicu.fcg`, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify(payload),
                attachCookie: true,
            });
            const data = r.json()?.req_0?.data;
            const purl = data?.midurlinfo?.[0]?.purl;
            if (purl) {
                const sip = (Array.isArray(data?.sip) && data.sip.find((s) => /^https?:\/\//i.test(s))) ||
                    `${QQ_STREAM_ORIGIN}/`;
                const base = upgradeToHttps(sip).replace(/\/+$/, '');
                return {
                    url: `${base}/${String(purl).replace(/^\/+/, '')}`,
                    isTrialClip: false,
                    trialInfo: null,
                };
            }
        }
        catch (cause) {
            fallbackChannel.publish('music-client:fallback:resolveQqAudioStream.extractQqMusicCookieUin', cause);
        }
        return { url: '', isTrialClip: false, trialInfo: null };
    }
    return { fetchQqHotComments, resolveQqAudioStream };
}
// The sandbox receives no request, media, session or authentication data.
// Check the lease again after the host's own network operations.
export async function openMusicPreferences(manager) {
    if (!manager)
        return;
    try {
        const grant = await openPolicy(manager, 'music-policy');
        if (!grant?.current())
            return;
        const reply = await withTimeout(grant.call('preferences', {}), 600, 'music-policy');
        const source = reply?.source;
        const linkOnly = reply?.linkOnly;
        if (source !== 'auto' && source !== 'qq' && source !== 'netease')
            return;
        if (typeof linkOnly !== 'boolean')
            return;
        return () => grant.current() ? { source, linkOnly } : null;
    }
    catch (cause) {
        fallbackChannel.publish('music-services:preferences', cause);
        return;
    }
}
export function createProviders(runtime) {
    const { musicHttpRequest, QQ_U_ORIGIN, QQ_GTIMG_ORIGIN, QQ_ORIGIN, QQ_I_ORIGIN } = runtime;
    const searchNeteaseSongs = createNeteaseSearch(runtime, createSearchMapper(runtime));
    async function searchQqSongs(query, limit = 6) {
        const payload = {
            comm: { ct: 24, cv: 0 },
            req: {
                module: 'music.search.SearchCgiService',
                method: 'DoSearchForQQMusicDesktop',
                param: {
                    search_type: 0,
                    query: String(query || '').trim(),
                    page_num: 1,
                    num_per_page: Math.min(15, Math.max(1, limit)),
                },
            },
        };
        const r = await musicHttpRequest(`${QQ_U_ORIGIN}/cgi-bin/musicu.fcg`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(payload),
            attachCookie: true,
        });
        const list = r.json()?.req?.data?.body?.song?.list || [];
        return (Array.isArray(list) ? list : [])
            .slice(0, limit)
            .map((s) => {
            const mid = String(s.mid || s.songmid || '');
            const numId = s.id ? String(s.id) : String(s.songid || '');
            const singers = Array.isArray(s.singer) ? s.singer : [];
            const albumMid = String(s.album?.mid || s.albummid || '').trim();
            return {
                platform: 'qq',
                platformName: 'QQ音乐',
                id: mid || numId,
                songId: numId,
                songMid: mid,
                title: sanitizeUntrustedText(s.name || s.title || s.songname || ''),
                artists: singers
                    .map((x) => sanitizeUntrustedText(x?.name || ''))
                    .filter(Boolean)
                    .join(' / ') || '未知歌手',
                album: sanitizeUntrustedText(s.album?.name || s.albumname || ''),
                durationSec: Number(s.interval) || 0,
                isVip: Boolean(s.pay?.pay_play === 1 || s.pay?.payplay === 1),
                coverUrl: albumMid ? `${QQ_GTIMG_ORIGIN}/music/photo_new/T002R300x300M000${albumMid}.jpg` : '',
                shareUrl: mid
                    ? `${QQ_ORIGIN}/n/ryqq/songDetail/${mid}`
                    : `${QQ_I_ORIGIN}/v8/playsong.html?songid=${numId}`,
            };
        })
            .filter((s) => (s.songMid || s.songId) && s.title);
    }
    async function searchMusic(query, { platform = 'auto', limit = 6 } = {}, preference) {
        const q = String(query ?? '').trim();
        if (!q)
            throw new Error('搜歌关键词不能为空');
        const cleanLimit = Math.min(12, Math.max(1, Math.round(Number(limit) || 6)));
        const plat = String(platform || 'auto').toLowerCase();
        if (plat === 'netease' || plat === '163') {
            const items = await searchNeteaseSongs(q, cleanLimit);
            return { ok: true, query: q, platform: 'netease', items };
        }
        if (plat === 'qq') {
            const rawQq = await searchQqSongs(q, Math.max(cleanLimit, 8));
            const items = filterAndRankMusicCandidates(rawQq, q, cleanLimit);
            return { ok: true, query: q, platform: 'qq', items };
        }
        const perPlatLimit = Math.max(5, Math.ceil(cleanLimit / 2) + 2);
        const [neRes, qqRes] = await Promise.allSettled([
            searchNeteaseSongs(q, perPlatLimit),
            searchQqSongs(q, perPlatLimit),
        ]);
        const neItems = neRes.status === 'fulfilled' ? neRes.value : [];
        const qqItems = qqRes.status === 'fulfilled' ? filterAndRankMusicCandidates(qqRes.value, q, perPlatLimit) : [];
        const merged = [];
        const maxLen = Math.max(neItems.length, qqItems.length);
        for (let i = 0; i < maxLen; i++) {
            if (neItems[i])
                merged.push(neItems[i]);
            if (qqItems[i])
                merged.push(qqItems[i]);
        }
        const source = preference?.()?.source;
        const ranked = merged
            .map((item) => ({ item, rel: scoreMusicCandidateRelevance(item, q) }))
            .filter((x) => x.rel > 0)
            .sort((a, b) => {
            if (Math.abs(b.rel - a.rel) > 5)
                return b.rel - a.rel;
            if (Boolean(a.item.isVip) !== Boolean(b.item.isVip))
                return a.item.isVip ? 1 : -1;
            return b.rel - a.rel || Number(b.item.platform === source) - Number(a.item.platform === source);
        })
            .slice(0, cleanLimit)
            .map((x) => x.item);
        return {
            ok: true,
            query: q,
            platform: 'auto',
            items: ranked,
        };
    }
    return {
        ...createNeteaseCatalog(runtime),
        ...createNeteaseExtras(runtime),
        ...createQqCatalog(runtime),
        ...createQqExtras(runtime),
        searchMusic,
    };
}
