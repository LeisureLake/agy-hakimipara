import { message } from './ncm-types.js';
const NCM_DECOY_SONG_IDS = new Set(['150565', '19869614', '27591651', '441491828', '28195217']);
export function normalizeMusicQueryTokens(rawQuery = '') {
    const cleaned = String(rawQuery ?? '')
        .normalize('NFKC')
        .toLowerCase()
        .replace(/[《》「」『』【】()（）[\]"'“”‘’、，,。！？!?·~～:：;；/\\|+&]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    const tokens = cleaned ? cleaned.split(' ').filter(Boolean) : [];
    return {
        normFull: cleaned,
        compactFull: tokens.join(''),
        tokens,
    };
}
function extractCjkBigrams(str = '') {
    const out = new Set();
    const runs = String(str || '').match(/[\u4e00-\u9fff]{2,}/g) || [];
    for (const run of runs) {
        for (let i = 0; i < run.length - 1; i++) {
            out.add(run.slice(i, i + 2));
        }
    }
    return out;
}
/**
 * 识别网易云明文/风控搜歌接口常见的固定反爬蜜罐歌单（如 Taylor Swift《22》、陶喆《二十二》150565、《Barricades》）。
 */
export function isNeteaseDecoySongList(rawSongs = [], query = '') {
    if (!Array.isArray(rawSongs) || rawSongs.length === 0)
        return false;
    const { compactFull } = normalizeMusicQueryTokens(query);
    if (/(?:^22$|二十二|taylor|陶喆|barricades|sawano|泽野|150565)/i.test(compactFull)) {
        return false;
    }
    let decoyHits = 0;
    const sample = rawSongs.slice(0, 6);
    for (const s of sample) {
        const id = String(s?.id ?? s?.songId ?? '').trim();
        const name = String(s?.name ?? s?.title ?? '')
            .normalize('NFKC')
            .toLowerCase()
            .trim();
        const arList = Array.isArray(s?.ar) ? s.ar : Array.isArray(s?.artists) ? s.artists : [];
        const artist = (arList.length ? arList.map((a) => a?.name || '').join(' ') : String(s?.artists ?? s?.artist ?? ''))
            .normalize('NFKC')
            .toLowerCase();
        if (NCM_DECOY_SONG_IDS.has(id) ||
            (name === '22' && artist.includes('taylor')) ||
            (name === '二十二' && artist.includes('陶喆')) ||
            (name === 'barricades' &&
                (artist.includes('sawano') || artist.includes('mpi') || artist.includes('泽野')))) {
            decoyHits += 1;
        }
    }
    return decoyHits >= 2 || (sample.length <= 2 && decoyHits >= 1);
}
/**
 * 计算候选歌曲与搜歌关键词的相关性得分；完全无关（0 词元且 0 双字重合）严格返回 0。
 */
export function scoreMusicCandidateRelevance(candidate = {}, query = '') {
    return scoreCandidate(candidate, normalizeMusicQueryTokens(query));
}
function scoreCandidate(candidate, { normFull, compactFull, tokens }) {
    if (!compactFull || tokens.length === 0)
        return 0;
    const rawTitle = String(candidate?.title ?? candidate?.name ?? '');
    const rawArtist = String(candidate?.artists ?? candidate?.artist ?? '');
    const rawAlbum = String(candidate?.album ?? '');
    const rawAliases = Array.isArray(candidate?.aliases)
        ? candidate.aliases.join(' ')
        : String(candidate?.aliases ?? '');
    const tNorm = normalizeMusicQueryTokens(rawTitle);
    const aNorm = normalizeMusicQueryTokens(rawArtist);
    const alNorm = normalizeMusicQueryTokens(rawAlbum);
    const aliasNorm = normalizeMusicQueryTokens(rawAliases);
    const titleHay = `${tNorm.normFull} ${tNorm.compactFull} ${aliasNorm.normFull} ${aliasNorm.compactFull}`;
    const artistHay = `${aNorm.normFull} ${aNorm.compactFull}`;
    const albumHay = `${alNorm.normFull} ${alNorm.compactFull}`;
    let score = 0;
    let titleTokenHits = 0;
    let artistTokenHits = 0;
    let albumTokenHits = 0;
    let bigramHits = 0;
    const hayTitleBigrams = extractCjkBigrams(`${tNorm.compactFull} ${aliasNorm.compactFull}`);
    const hayArtistBigrams = extractCjkBigrams(aNorm.compactFull);
    for (const tok of tokens) {
        const isMeaningful = tok.length >= 2 || /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(tok);
        if (!isMeaningful && tokens.length > 1)
            continue;
        let matchedThisTok = false;
        if (titleHay.includes(tok)) {
            score += 55;
            titleTokenHits += 1;
            matchedThisTok = true;
        }
        if (artistHay.includes(tok)) {
            score += 42;
            artistTokenHits += 1;
            matchedThisTok = true;
        }
        else if (!matchedThisTok && albumHay.includes(tok)) {
            score += 16;
            albumTokenHits += 1;
            matchedThisTok = true;
        }
        if (!matchedThisTok) {
            for (const bg of extractCjkBigrams(tok)) {
                if (hayTitleBigrams.has(bg)) {
                    score += 24;
                    titleTokenHits += 1;
                    bigramHits += 1;
                    break;
                }
                if (hayArtistBigrams.has(bg)) {
                    score += 22;
                    artistTokenHits += 1;
                    bigramHits += 1;
                    break;
                }
            }
        }
    }
    if (titleTokenHits === 0 && artistTokenHits === 0 && albumTokenHits === 0 && bigramHits === 0) {
        return 0;
    }
    // 多关键词查询（如“夏夜晚风 伍佰”）必须至少命中歌名/别名或歌手之一，防止仅撞无关专辑词
    if (tokens.length >= 2 && titleTokenHits === 0 && artistTokenHits === 0) {
        return 0;
    }
    if (tNorm.compactFull && tNorm.compactFull === compactFull) {
        score += 120;
    }
    else if (tNorm.compactFull && tokens[0] && tNorm.compactFull === tokens[0] && artistTokenHits > 0) {
        score += 110;
    }
    if (tokens.length >= 2 && titleTokenHits > 0 && artistTokenHits > 0) {
        score += 130;
    }
    const penaltyRe = /(?:伴奏|instrumental|karaoke|dj版|翻唱|cover)/i;
    if (penaltyRe.test(rawTitle) && !penaltyRe.test(normFull)) {
        score = Math.max(5, score - 22);
    }
    return score;
}
export function filterAndRankMusicCandidates(candidates = [], query = '', limit = 6) {
    if (!Array.isArray(candidates) || candidates.length === 0)
        return [];
    if (isNeteaseDecoySongList(candidates, query))
        return [];
    const normalized = normalizeMusicQueryTokens(query);
    const scored = [];
    for (const item of candidates) {
        const rel = scoreCandidate(item, normalized);
        if (rel > 0)
            scored.push({ item, rel });
    }
    scored.sort((a, b) => {
        if (Math.abs(b.rel - a.rel) > 5)
            return b.rel - a.rel;
        if (Boolean(a.item?.isVip) !== Boolean(b.item?.isVip))
            return a.item?.isVip ? 1 : -1;
        return b.rel - a.rel;
    });
    const cap = Math.max(1, Number(limit) || 6);
    return scored.slice(0, cap).map((x) => x.item);
}
/** 解析 LRC / YRC 歌词为按秒排序的时间轴数组 */
export function parseNcmLyrics(rawLrc = '') {
    const lines = String(rawLrc || '').split(/\r?\n/);
    const result = [];
    for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed)
            continue;
        // YRC 行格式：[startMs,durationMs](wordStart,wordDur,0)字...
        const yrcMatch = /^\[(\d+),(\d+)\](.*)$/.exec(trimmed);
        if (yrcMatch) {
            const timeSec = Number(yrcMatch[1]) / 1000;
            const cleanText = yrcMatch[3].replace(/\(\d+,\d+,\d+\)/g, '').trim();
            if (cleanText)
                result.push({ timeSec, text: cleanText });
            continue;
        }
        // 标准 LRC 行格式：[mm:ss.xx]文本（支持多时间戳）
        const tagRe = /\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]/g;
        const times = [];
        let m;
        while ((m = tagRe.exec(trimmed)) !== null) {
            const min = Number(m[1]);
            const sec = Number(m[2]);
            const msRaw = m[3] ? m[3].padEnd(3, '0') : '0';
            times.push(min * 60 + sec + Number(msRaw) / 1000);
        }
        if (times.length) {
            const cleanText = trimmed.replace(tagRe, '').trim();
            if (cleanText) {
                for (const t of times)
                    result.push({ timeSec: t, text: cleanText });
            }
        }
    }
    result.sort((a, b) => a.timeSec - b.timeSec);
    return result;
}
/** 根据当前秒数提取对应歌词句及前后上下文 */
export function getLyricsWindow(parsedLines = [], positionSec = 0, radius = 4) {
    if (!Array.isArray(parsedLines) || !parsedLines.length) {
        return { currentIndex: -1, currentLine: null, window: [] };
    }
    const pos = Math.max(0, Number(positionSec) || 0);
    let idx = 0;
    for (let i = 0; i < parsedLines.length; i++) {
        if (parsedLines[i].timeSec <= pos + 0.4)
            idx = i;
        else
            break;
    }
    const start = Math.max(0, idx - radius);
    const end = Math.min(parsedLines.length, idx + radius + 1);
    return {
        currentIndex: idx,
        currentLine: parsedLines[idx] || null,
        window: parsedLines.slice(start, end).map((item, offset) => ({
            ...item,
            isCurrent: start + offset === idx,
        })),
    };
}
/** 从任意聊天文本中提取网易云歌曲 ID、一起听房间信息或短链 */
export function extractNcmLinkInfo(text = '') {
    const s = String(text || '');
    if (!s)
        return null;
    // 1) 一起听邀请链接（支持 st.music.163.com / y.music.163.com / music.163.com）
    const roomUrl = /https?:\/\/(?:[a-z0-9-]+\.)?music\.163\.com\/[^\s"'<>]*?roomId=([a-zA-Z0-9_-]+)[^\s"'<>]*/i.exec(s);
    if (roomUrl) {
        const full = roomUrl[0];
        const songM = /[?&]songId=(\d{4,15})/i.exec(full);
        const invM = /[?&]inviterId=(\d{4,15})/i.exec(full);
        return {
            type: 'room',
            roomId: roomUrl[1],
            songId: songM ? songM[1] : '',
            inviterId: invM ? invM[1] : '',
            url: full,
        };
    }
    // 2) 直接带 song?id=xxx 或 /song/xxx
    const direct = /https?:\/\/(?:[a-z0-9-]+\.)?music\.163\.com\/(?:#\/|m\/)?song(?:\?[^\s"'<>]*?id=|\/)(\d{4,15})/i.exec(s);
    if (direct)
        return { type: 'song', songId: direct[1], url: direct[0] };
    // 3) 163cn.tv 短链
    const shortUrl = /https?:\/\/163cn\.tv\/[a-zA-Z0-9_-]+/i.exec(s);
    if (shortUrl)
        return { type: 'short', url: shortUrl[0] };
    return null;
}
function createSearch({ state, weapiPost }) {
    function mapRawNcmSearchSong(song) {
        if (!song || !song.id)
            return null;
        const arList = Array.isArray(song.ar) ? song.ar : Array.isArray(song.artists) ? song.artists : [];
        const alObj = song.al || song.album || {};
        const aliasParts = [];
        for (const arr of [song.alia, song.alias, song.tns, song.transNames]) {
            if (Array.isArray(arr))
                aliasParts.push(...arr.filter(Boolean));
        }
        for (const a of arList) {
            for (const arr of [a?.alias, a?.alia, a?.tns, a?.transNames]) {
                if (Array.isArray(arr))
                    aliasParts.push(...arr.filter(Boolean));
            }
        }
        const fee = Number(song.fee ?? 0);
        return {
            songId: String(song.id),
            name: String(song.name || ''),
            artist: arList
                .map((a) => a?.name)
                .filter(Boolean)
                .join(' / ') || '未知歌手',
            album: String(alObj?.name || ''),
            durationSec: Math.round(Number(song.dt ?? song.duration ?? 0) / 1000),
            isVip: fee === 1 || fee === 4,
            aliases: aliasParts,
        };
    }
    async function searchSongsWithMeta(query, limit = 5) {
        const q = String(query || '').trim();
        if (!q)
            return { items: [], upstreamError: '', decoyBlocked: false };
        const cap = Math.min(20, Math.max(1, Number(limit) || 5));
        const fetchLimit = Math.min(20, Math.max(8, cap * 2));
        const endpoints = ['/weapi/cloudsearch/get/web', '/weapi/search/get'];
        const cookieModes = state.cookie ? [null, ''] : [null];
        let upstreamError = '';
        let decoyBlocked = false;
        const runPass = async (searchKeyword, rankAgainstQuery, requirePrimaryTitleHit = false) => {
            const { tokens: fullTokens } = normalizeMusicQueryTokens(rankAgainstQuery);
            const primaryTok = fullTokens[0] || '';
            for (const cookieOverride of cookieModes) {
                for (const ep of endpoints) {
                    try {
                        const { data } = await weapiPost(ep, { s: searchKeyword, type: 1, limit: fetchLimit, offset: 0, total: true }, { cookieOverride, retries: 0 });
                        const code = Number(data?.code ?? 200);
                        if (code && code !== 200) {
                            upstreamError = data?.message || data?.msg || `code=${code}`;
                            continue;
                        }
                        const rawList = Array.isArray(data?.result?.songs) ? data.result.songs : [];
                        if (!rawList.length)
                            continue;
                        if (isNeteaseDecoySongList(rawList, rankAgainstQuery)) {
                            decoyBlocked = true;
                            continue;
                        }
                        let mapped = rawList.map(mapRawNcmSearchSong).filter((s) => s !== null);
                        if (requirePrimaryTitleHit && primaryTok) {
                            mapped = mapped.filter((item) => {
                                const t = normalizeMusicQueryTokens(`${item.name} ${(item.aliases || []).join(' ')}`);
                                return t.normFull.includes(primaryTok) || t.compactFull.includes(primaryTok);
                            });
                        }
                        const ranked = filterAndRankMusicCandidates(mapped, rankAgainstQuery, cap).map(({ aliases, ...clean }) => clean);
                        if (ranked.length > 0) {
                            return ranked;
                        }
                    }
                    catch (err) {
                        upstreamError = message(err);
                    }
                }
            }
            return null;
        };
        const directHits = await runPass(q, q, false);
        if (directHits && directHits.length > 0) {
            return { items: directHits, upstreamError: '', decoyBlocked: false };
        }
        // 多词跨语种兜底：例如搜“Plastic Love 竹内玛莉亚”，云端登记歌手为日文“竹内まりや”导致整串 0 命中时，自动按主歌名回退并按全词相关性择优
        const { tokens } = normalizeMusicQueryTokens(q);
        if (tokens.length >= 2) {
            const nonCjkPhrase = tokens.filter((t) => /^[a-z0-9]+$/i.test(t)).join(' ');
            const primaryCandidate = nonCjkPhrase.length >= 2
                ? nonCjkPhrase
                : tokens[0].length >= 2
                    ? tokens[0]
                    : tokens.reduce((a, b) => (b.length > a.length ? b : a), tokens[0]);
            if (primaryCandidate && primaryCandidate !== q.toLowerCase()) {
                const relaxedHits = await runPass(primaryCandidate, q, true);
                if (relaxedHits && relaxedHits.length > 0) {
                    return { items: relaxedHits, upstreamError: '', decoyBlocked: false };
                }
            }
        }
        return { items: [], upstreamError, decoyBlocked };
    }
    async function searchSongs(query, limit = 5) {
        const res = await searchSongsWithMeta(query, limit);
        return res.items;
    }
    return { searchSongs, searchSongsWithMeta };
}
function createLinks({ fetchImpl, coverMemCache, NCM_UA }) {
    /** 解析短链 163cn.tv -> 最终歌曲 ID 或房间 ID（优先直接读 302 Location 头，更快更稳） */
    async function resolveLinkFromText(text) {
        const info = extractNcmLinkInfo(text);
        if (!info)
            return null;
        if (info.type !== 'short')
            return info;
        try {
            const r0 = await fetchImpl(info.url, {
                method: 'GET',
                redirect: 'manual',
                headers: { 'User-Agent': NCM_UA },
            });
            const loc = r0?.headers?.get?.('location') || '';
            if (loc) {
                const fromLoc = extractNcmLinkInfo(loc);
                if (fromLoc)
                    return fromLoc;
            }
            const res = await fetchImpl(loc || info.url, {
                method: 'GET',
                redirect: 'follow',
                headers: { 'User-Agent': NCM_UA },
            });
            const finalUrl = res?.url || '';
            const resolved = extractNcmLinkInfo(finalUrl);
            if (resolved)
                return resolved;
            const html = await res.text();
            return extractNcmLinkInfo(html);
        }
        catch {
            return null;
        }
    }
    async function fetchCoverDataUrl(songId, coverUrl) {
        const id = String(songId || '').trim();
        const urlStr = String(coverUrl || '')
            .trim()
            .replace(/^http:\/\//i, 'https://');
        if (!id || !urlStr)
            return '';
        if (coverMemCache.has(id))
            return coverMemCache.get(id);
        for (let attempt = 0; attempt < 2; attempt++) {
            const ctrl = new AbortController();
            const timer = setTimeout(() => ctrl.abort(), 5000);
            try {
                const target = `${urlStr}${urlStr.includes('?') ? '&' : '?'}param=240y240`;
                const res = await fetchImpl(target, {
                    headers: { 'User-Agent': NCM_UA, Referer: 'https://music.163.com/' },
                    signal: ctrl.signal,
                });
                clearTimeout(timer);
                if (!res.ok)
                    continue;
                const ct = (res.headers?.get?.('content-type') || 'image/jpeg').split(';')[0].trim();
                const buf = Buffer.from(await res.arrayBuffer());
                if (buf.length < 256)
                    continue;
                const dataUrl = `data:${ct};base64,${buf.toString('base64')}`;
                coverMemCache.set(id, dataUrl);
                if (coverMemCache.size > 60) {
                    coverMemCache.delete(coverMemCache.keys().next().value);
                }
                return dataUrl;
            }
            catch {
                clearTimeout(timer);
            }
        }
        return '';
    }
    return { resolveLinkFromText, fetchCoverDataUrl };
}
export function createNcmLibrary(runtime) {
    const { detailMemCache, lyricsMemCache, weapiPost, state, pushLog, saveState } = runtime;
    async function fetchSongDetail(songId) {
        const id = String(songId || '').trim();
        if (!/^\d+$/.test(id))
            throw new Error('无效的 songId');
        if (detailMemCache.has(id))
            return detailMemCache.get(id);
        const { data } = await weapiPost('/weapi/v3/song/detail', {
            c: JSON.stringify([{ id: Number(id) }]),
        });
        const song = Array.isArray(data?.songs) ? data.songs[0] : null;
        if (!song)
            throw new Error('未找到歌曲信息');
        const detail = {
            songId: String(song.id),
            name: String(song.name || ''),
            artist: (Array.isArray(song.ar)
                ? song.ar
                    .map((a) => a.name)
                    .filter(Boolean)
                    .join(' / ')
                : '') || '未知歌手',
            album: String(song.al?.name || ''),
            coverUrl: String(song.al?.picUrl || ''),
            durationSec: Math.round((Number(song.dt) || 0) / 1000),
            fee: Number(song.fee || 0),
        };
        detailMemCache.set(id, detail);
        if (detailMemCache.size > 200)
            detailMemCache.delete(detailMemCache.keys().next().value);
        return detail;
    }
    async function fetchSongLyrics(songId) {
        const id = String(songId || '').trim();
        if (!/^\d+$/.test(id))
            return { lines: [], raw: '' };
        if (lyricsMemCache.has(id))
            return lyricsMemCache.get(id);
        const { data } = await weapiPost('/weapi/song/lyric/v1', {
            id: Number(id),
            cp: false,
            tv: 0,
            lv: 0,
            rv: 0,
            kv: 0,
            yv: 0,
            ytv: 0,
            yrv: 0,
        });
        const raw = String(data?.yrc?.lyric || data?.lrc?.lyric || '');
        const lines = parseNcmLyrics(raw);
        const entry = { lines, raw, isYrc: Boolean(data?.yrc?.lyric) };
        lyricsMemCache.set(id, entry);
        if (lyricsMemCache.size > 80) {
            const firstKey = lyricsMemCache.keys().next().value;
            lyricsMemCache.delete(firstKey);
        }
        return entry;
    }
    function saveSongCard(songId, cardPatch = {}) {
        const id = String(songId || '').trim();
        if (!id)
            return { ok: false, error: '缺少 songId' };
        const prev = state.songCards[id] || {};
        state.songCards[id] = {
            songId: id,
            name: String(cardPatch.name || prev.name || ''),
            artist: String(cardPatch.artist || prev.artist || ''),
            album: String(cardPatch.album || prev.album || ''),
            coverUrl: String(cardPatch.coverUrl || prev.coverUrl || ''),
            durationSec: Number(cardPatch.durationSec || prev.durationSec || 0),
            mood: String(cardPatch.mood || prev.mood || '').slice(0, 80),
            style: String(cardPatch.style || prev.style || '').slice(0, 80),
            vocals: String(cardPatch.vocals || cardPatch.vocal || prev.vocals || '').slice(0, 120),
            rhythm: String(cardPatch.rhythm || prev.rhythm || '').slice(0, 80),
            highlight: String(cardPatch.highlight || cardPatch.highlights || prev.highlight || '').slice(0, 160),
            summary: String(cardPatch.summary || prev.summary || '').slice(0, 300),
            listenedAt: Date.now(),
        };
        // 控制最多缓存 300 首
        const keys = Object.keys(state.songCards);
        if (keys.length > 300) {
            keys.sort((a, b) => (state.songCards[a]?.listenedAt || 0) - (state.songCards[b]?.listenedAt || 0));
            for (const k of keys.slice(0, keys.length - 300))
                delete state.songCards[k];
        }
        pushLog(`已缓存听感卡片：《${state.songCards[id].name || id}》（后续遇到同曲 0 音频开销）`);
        saveState();
        return { ok: true, card: state.songCards[id] };
    }
    return {
        fetchSongDetail,
        fetchSongLyrics,
        saveSongCard,
        ...createLinks(runtime),
        ...createSearch(runtime),
    };
}
