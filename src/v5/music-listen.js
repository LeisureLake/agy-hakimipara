import { detectAudioFormat, prepareNativeAudioFile } from '../native-media.js';
import { looksLikeImageBuffer, safeFetchBuffer } from '../safe-fetch.js';
const MAX_RAW_AUDIO_BYTES = 48 * 1024 * 1024;
const MAX_NATIVE_CLIP_BYTES = 16 * 1024 * 1024;
const MAX_COVER_BYTES = 512 * 1024;
async function tryDownloadValidAudio(streamUrl) {
    if (!streamUrl)
        return null;
    try {
        const fetched = await safeFetchBuffer(streamUrl, MAX_RAW_AUDIO_BYTES, { requireImage: false });
        if (!fetched?.buffer || fetched.buffer.length < 2048)
            return null;
        const ext = detectAudioFormat(fetched.buffer);
        if (!ext)
            return null;
        return { buffer: fetched.buffer, ext, finalUrl: fetched.url };
    }
    catch {
        return null;
    }
}
async function describeTrack(deps, targetInput, audioUrl, preferPlatform, includeComments, maxLyricLines) {
    const { extractMusicTargetFromInput, resolveShortRedirectTarget, searchMusic, fetchNeteaseSongDetail, fetchQqSongDetail, fetchNeteaseLyrics, fetchNeteaseHotComments, resolveNeteaseAudioStream, fetchQqLyrics, fetchQqHotComments, resolveQqAudioStream, } = deps;
    let effectiveTarget = String(targetInput ?? '').trim();
    let effectiveAudioUrl = String(audioUrl ?? '').trim();
    const isSessionKeyTarget = /^(?:(?:qq|wechat):)?(?:private|group):[^\s]+$/i.test(effectiveTarget);
    if ((isSessionKeyTarget || !effectiveTarget) && effectiveAudioUrl) {
        effectiveTarget = effectiveAudioUrl;
        effectiveAudioUrl = '';
    }
    else if (isSessionKeyTarget) {
        throw new Error('target 参数应填写歌曲链接、分享卡片、歌曲 ID 或歌名，而不是 QQ/微信会话 key');
    }
    let parsed = extractMusicTargetFromInput(effectiveTarget);
    const cardAudioUrl = String(effectiveAudioUrl || parsed.embeddedAudioUrl || '').trim();
    if (parsed.kind === 'empty') {
        throw new Error('请传入音乐链接、分享卡片文本、歌曲 ID 或歌名关键词');
    }
    if (parsed.kind === 'redirect') {
        const resolved = await resolveShortRedirectTarget(parsed.url);
        if (resolved.kind === 'netease' || resolved.kind === 'qq') {
            parsed = { ...resolved, embeddedAudioUrl: cardAudioUrl };
        }
        else {
            throw new Error(`无法从短链解析出歌曲 ID：${parsed.url}`);
        }
    }
    if (parsed.kind === 'search') {
        const searchRes = await searchMusic(parsed.query, { platform: preferPlatform, limit: 4 });
        const best = searchRes.items?.[0];
        if (!best)
            throw new Error(`未搜索到匹配歌曲：${parsed.query}`);
        parsed =
            best.platform === 'qq'
                ? { kind: 'qq', songMid: best.songMid, songId: best.songId }
                : { kind: 'netease', id: best.id };
    }
    let song;
    let lyrics;
    let hotComments = [];
    let apiStream = { url: '', isTrialClip: false, trialInfo: null };
    if (parsed.kind === 'netease') {
        song = await fetchNeteaseSongDetail(parsed.id);
        const [lrcRes, cmRes, stRes] = await Promise.all([
            fetchNeteaseLyrics(song.id, song.durationSec, maxLyricLines),
            includeComments ? fetchNeteaseHotComments(song.id, 6) : Promise.resolve([]),
            resolveNeteaseAudioStream(song.id),
        ]);
        lyrics = lrcRes;
        hotComments = cmRes;
        apiStream = stRes;
    }
    else if (parsed.kind === 'qq') {
        song = await fetchQqSongDetail({ songMid: parsed.songMid, songId: parsed.songId });
        const [lrcRes, cmRes, stRes] = await Promise.all([
            fetchQqLyrics(song.songMid, song.durationSec, maxLyricLines),
            includeComments ? fetchQqHotComments(song.songId, 6) : Promise.resolve([]),
            resolveQqAudioStream(song.songMid),
        ]);
        lyrics = lrcRes;
        hotComments = cmRes;
        apiStream = stRes;
    }
    else {
        throw new Error('暂不支持该音乐链接格式（目前支持网易云音乐与 QQ 音乐）');
    }
    return { song, lyrics, apiStream, cardAudioUrl, hotComments };
}
export function createListening(deps) {
    const { normalizeMusicClipSec, formatDurationMmSs, mediaCacheDir, log } = deps;
    async function listenMusic(targetInput, { audioUrl = '', startSec = undefined, clipSec = 0, includeCover = true, includeComments = true, maxLyricLines = 300, preferPlatform = 'auto', } = {}) {
        const { song, lyrics, apiStream, cardAudioUrl, hotComments } = await describeTrack(deps, targetInput, audioUrl, preferPlatform, includeComments, maxLyricLines);
        let downloaded = null;
        let audioSourceKind = '';
        if (cardAudioUrl) {
            downloaded = await tryDownloadValidAudio(cardAudioUrl);
            if (downloaded)
                audioSourceKind = 'card_direct_stream';
        }
        if (!downloaded && apiStream.url) {
            downloaded = await tryDownloadValidAudio(apiStream.url);
            if (downloaded)
                audioSourceKind = apiStream.isTrialClip ? 'platform_trial_clip' : 'platform_stream';
        }
        const cleanClipSec = normalizeMusicClipSec(clipSec, 0);
        const isUnlimitedTrack = cleanClipSec === 0;
        const hasExplicitStart = startSec !== undefined && startSec !== null && startSec !== '' && Number.isFinite(Number(startSec));
        const desiredStartSec = hasExplicitStart
            ? Math.max(0, Number(startSec))
            : isUnlimitedTrack || audioSourceKind === 'platform_trial_clip'
                ? 0
                : lyrics?.suggestedStartSec || 0;
        let audioPayload = {
            available: false,
            status: song.isVip ? 'vip_locked_lyrics_only' : 'unavailable_lyrics_only',
            sourceKind: 'none',
            isTrialClip: false,
            fullTrack: false,
            trialInfo: null,
            filePath: '',
            mimeType: '',
            bytes: 0,
            startSec: 0,
            clipSec: 0,
            requestedClipSec: cleanClipSec,
            streamUrl: cardAudioUrl || apiStream.url || '',
            note: song.isVip
                ? '该曲目受平台 VIP / 版权保护且当前未获取到可播放音轨（可在控制台配置对应平台 Cookie 解锁）。请仅依据完整歌词、封面与热评自然交流，不要假装听到了编曲或歌手唱腔细节。'
                : '当前未能拉取到该曲目的音频流，请依据完整歌词、专辑信息与热评交流。',
        };
        const coverPromise = includeCover && song.coverUrl
            ? safeFetchBuffer(song.coverUrl, MAX_COVER_BYTES, { requireImage: true })
                .then((cov) => {
                if (cov?.buffer && looksLikeImageBuffer(cov.buffer)) {
                    const isPng = cov.buffer[0] === 0x89 && cov.buffer[1] === 0x50;
                    const isWebp = cov.buffer[0] === 0x52 && cov.buffer[1] === 0x49;
                    return {
                        mimeType: isPng ? 'image/png' : isWebp ? 'image/webp' : 'image/jpeg',
                        bytes: cov.buffer.length,
                        base64: cov.buffer.toString('base64'),
                    };
                }
                return null;
            })
                .catch(() => null)
            : Promise.resolve(null);
        const prepPromise = downloaded
            ? prepareNativeAudioFile({
                buffer: downloaded.buffer,
                cacheDir: mediaCacheDir,
                startSec: desiredStartSec,
                maxSeconds: cleanClipSec,
                maxBytes: MAX_NATIVE_CLIP_BYTES,
            })
            : Promise.resolve(null);
        const [prep, cover] = await Promise.all([prepPromise, coverPromise]);
        if (downloaded && prep) {
            if (prep.ok && prep.filePath) {
                const appliedStart = prep.startSecApplied ?? desiredStartSec;
                const isTrial = audioSourceKind === 'platform_trial_clip';
                const fullTrack = isUnlimitedTrack && !isTrial;
                const effectiveClipSec = isUnlimitedTrack
                    ? isTrial
                        ? 30
                        : Math.max(0, (Number(song.durationSec) || 0) - Math.round(appliedStart))
                    : cleanClipSec;
                const durationDesc = fullTrack
                    ? `从 ${formatDurationMmSs(appliedStart)} 起完整收听整首原声音轨${song.durationFormatted ? `（全曲 ${song.durationFormatted}）` : ''}`
                    : `从 ${formatDurationMmSs(appliedStart)} 起截取约 ${effectiveClipSec} 秒${isTrial ? '官方高潮试听片段' : '音轨'}`;
                audioPayload = {
                    available: true,
                    status: isTrial ? 'ready_trial_clip' : 'ready_audio',
                    sourceKind: audioSourceKind,
                    isTrialClip: isTrial,
                    fullTrack,
                    trialInfo: apiStream.trialInfo,
                    filePath: prep.filePath,
                    mimeType: prep.mimeType || 'audio/mpeg',
                    bytes: prep.bytes || 0,
                    startSec: appliedStart,
                    clipSec: effectiveClipSec,
                    requestedClipSec: cleanClipSec,
                    streamUrl: downloaded.finalUrl || cardAudioUrl || apiStream.url || '',
                    note: `原声音轨已准备就绪（${durationDesc}）。请立即调用内置 read_file(Path="${prep.filePath}") 原生收听旋律、乐器编曲、节奏与人声情绪！`,
                };
            }
            else {
                log(`[music] ${song.platform}:${song.id} 音频转码失败: ${prep.error}`);
            }
        }
        return {
            ok: true,
            song: {
                ...song,
                durationFormatted: formatDurationMmSs(song.durationSec),
            },
            audio: audioPayload,
            lyrics,
            hotComments,
            cover,
        };
    }
    return listenMusic;
}
