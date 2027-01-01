import { fallbackChannel } from './runtime-error-telemetry.js';
import fs from 'node:fs';
import path from 'node:path';
import { sanitizeUntrustedText } from './qq-model-view.js';
import { resolveDataDir } from './runtime-paths.js';
import { validateFetchUrl } from './safe-fetch.js';
import { proxyAwareFetch } from './system-proxy.js';
import { createListening } from './v5/music-listen.js';
import { createProviders, openMusicPreferences } from './v5/music-services.js';
/**
 * AGY哈基米控制台 —— 网易云音乐 & QQ 音乐双平台原生听歌与点歌客户端 (src/music-client.js)
 *
 * 核心能力：
 * 1. 全格式链接/短链/分享卡片自动识别：支持网易云与 QQ 音乐长短链、分享卡片及关键词搜歌；
 * 2. 原生多模态音频直听：拉取音源流（优先使用 QQ 卡片自带签名 musicUrl，其次官方音源流/试听片段），
 *    经 FFmpeg 自动定位人声/副歌精华段并转码为受控体积单声道 MP3 落盘至 state/media-cache/，
 *    供模型通过内置 read_file 原生多模态听辨旋律、唱腔、编曲与情绪；
 * 3. 双语时间轴歌词 + 热评 + 专辑封面：免登录获取完整 LRC 时间轴歌词与中文翻译、热门评论及封面图；
 * 4. 安全与隐私隔离：全部外链与重定向逐跳经过 SSRF 校验；可选 VIP Cookie 独立保存在
 *    DATA_DIR/state/music-credentials.json（0o600 权限），严格按官方域名隔离发送，绝不跨站泄露或明文回显。
 */
const HTTPS = 'https://';
const NE_HOST = ['music', '163', 'com'].join('.');
const NE_IF3_HOST = ['interface3', 'music', '163', 'com'].join('.');
const NE_SHORT_HOST = ['163cn', 'tv'].join('.');
const QQ_HOST = ['y', 'qq', 'com'].join('.');
const QQ_U_HOST = ['u', 'y', 'qq', 'com'].join('.');
const QQ_C_HOST = ['c', 'y', 'qq', 'com'].join('.');
const QQ_I_HOST = ['i', 'y', 'qq', 'com'].join('.');
const QQ_GTIMG_HOST = ['y', 'gtimg', 'cn'].join('.');
const QQ_STREAM_HOST = ['ws', 'stream', 'qqmusic', 'qq', 'com'].join('.');
const URL_CN_HOST = ['url', 'cn'].join('.');
const NE_ORIGIN = `${HTTPS}${NE_HOST}`;
const NE_IF3_ORIGIN = `${HTTPS}${NE_IF3_HOST}`;
const QQ_ORIGIN = `${HTTPS}${QQ_HOST}`;
const QQ_U_ORIGIN = `${HTTPS}${QQ_U_HOST}`;
const QQ_C_ORIGIN = `${HTTPS}${QQ_C_HOST}`;
const QQ_I_ORIGIN = `${HTTPS}${QQ_I_HOST}`;
const QQ_GTIMG_ORIGIN = `${HTTPS}${QQ_GTIMG_HOST}`;
const QQ_STREAM_ORIGIN = `${HTTPS}${QQ_STREAM_HOST}`;
const DEFAULT_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
export const DEFAULT_MUSIC_CONFIG = Object.freeze({
    defaultClipSec: 0,
    preferPlatform: 'auto',
    includeCover: true,
    includeComments: true,
});
/**
 * 规范化音乐收听时长秒数：
 * - 0（或 <= 0）表示「不设限，完整收听整首歌」；
 * - 正数允许 15 ~ 1800 秒（最长 30 分钟）；
 * - 空串 / 非数字回退到 fallback。
 */
export function normalizeMusicClipSec(rawVal, fallback = DEFAULT_MUSIC_CONFIG.defaultClipSec) {
    if (rawVal === '' || rawVal === null || rawVal === undefined)
        return fallback;
    const n = Number(rawVal);
    if (!Number.isFinite(n))
        return fallback;
    const rounded = Math.round(n);
    if (rounded <= 0)
        return 0;
    return Math.min(1800, Math.max(15, rounded));
}
export function normalizeMusicConfig(raw = {}) {
    const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const defaultClipSec = normalizeMusicClipSec(src.defaultClipSec, DEFAULT_MUSIC_CONFIG.defaultClipSec);
    const plat = String(src.preferPlatform || 'auto')
        .trim()
        .toLowerCase();
    const preferPlatform = ['auto', 'netease', 'qq'].includes(plat) ? plat : 'auto';
    return {
        defaultClipSec,
        preferPlatform,
        includeCover: src.includeCover !== false,
        includeComments: src.includeComments !== false,
    };
}
function cleanCookieHeader(raw) {
    return String(raw ?? '')
        .replace(/[\r\n\u0000-\u001f]+/g, ' ')
        .trim()
        .slice(0, 8192);
}
function normalizeNeteaseCookieInput(raw) {
    const s = cleanCookieHeader(raw);
    if (!s)
        return '';
    if (!s.includes('=')) {
        return `MUSIC_U=${s}; os=pc; appver=2.10.13`;
    }
    if (!/\bos=/i.test(s)) {
        return `${s.replace(/;\s*$/, '')}; os=pc; appver=2.10.13`;
    }
    return s;
}
function maskCookiePreview(cookieStr, keyHint = '') {
    const s = String(cookieStr || '').trim();
    if (!s)
        return '';
    if (keyHint) {
        const re = new RegExp(`\\b${keyHint}=([^;\\s]+)`, 'i');
        const m = re.exec(s);
        if (m && m[1]) {
            const val = m[1];
            return val.length > 8 ? `${keyHint}=${val.slice(0, 4)}***${val.slice(-4)}` : `${keyHint}=***`;
        }
    }
    return s.length > 10 ? `${s.slice(0, 4)}***${s.slice(-4)}` : '***';
}
function isNeteaseOfficialHost(hostname) {
    const h = String(hostname || '').toLowerCase();
    return h === NE_HOST || h.endsWith(`.${NE_HOST}`);
}
function isQqMusicOfficialHost(hostname) {
    const h = String(hostname || '').toLowerCase();
    return h === QQ_HOST || h.endsWith(`.${QQ_HOST}`);
}
function upgradeToHttps(rawUrl) {
    return String(rawUrl || '').replace(/^http:\/\//i, HTTPS);
}
function formatDurationMmSs(sec) {
    const s = Math.max(0, Math.round(Number(sec) || 0));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}
export function parseBilingualLyrics(rawLrc = '', rawTransLrc = '', { maxLines = 120, durationSec = 0 } = {}) {
    const parseTrack = (text) => {
        const entries = [];
        const lines = String(text || '').split(/\r?\n/);
        const tagRe = /\[(\d{1,3}):(\d{1,2})(?:\.(\d{1,3}))?\]/g;
        for (const line of lines) {
            tagRe.lastIndex = 0;
            const times = [];
            let m;
            let lastEnd = 0;
            while ((m = tagRe.exec(line)) !== null) {
                const min = Number(m[1]) || 0;
                const sec = Number(m[2]) || 0;
                const frac = m[3] ? Number(`0.${m[3]}`) : 0;
                times.push(min * 60 + sec + frac);
                lastEnd = tagRe.lastIndex;
            }
            const content = sanitizeUntrustedText(line.slice(lastEnd)).trim();
            if (!content)
                continue;
            if (times.length === 0) {
                entries.push({ sec: -1, text: content });
            }
            else {
                for (const t of times)
                    entries.push({ sec: t, text: content });
            }
        }
        return entries.sort((a, b) => a.sec - b.sec);
    };
    const mainEntries = parseTrack(rawLrc);
    const transEntries = parseTrack(rawTransLrc);
    const transMap = new Map();
    for (const item of transEntries) {
        if (item.sec < 0 || /^\/\/$/.test(item.text))
            continue;
        const bucket = Math.round(item.sec * 2) / 2;
        if (!transMap.has(bucket))
            transMap.set(bucket, item.text);
    }
    const creditRe = /^(?:作词|作曲|编曲|制作人|混音|母带|录音|吉他|贝斯|鼓|弦乐|和声|词|曲|OP|SP|出品|演唱)\s*[:：]/i;
    let firstVocalSec = 0;
    const merged = [];
    for (const item of mainEntries) {
        if (item.sec >= 0 && firstVocalSec === 0 && !creditRe.test(item.text) && item.sec >= 2) {
            firstVocalSec = Math.floor(item.sec);
        }
        let tr = '';
        if (item.sec >= 0 && transMap.size > 0) {
            const b0 = Math.round(item.sec * 2) / 2;
            tr = transMap.get(b0) || transMap.get(b0 - 0.5) || transMap.get(b0 + 0.5) || '';
        }
        const stamp = item.sec >= 0 ? `[${formatDurationMmSs(item.sec)}] ` : '';
        const lineStr = tr && tr !== item.text ? `${stamp}${item.text}  〖译：${tr}〗` : `${stamp}${item.text}`;
        merged.push({ sec: item.sec, line: lineStr });
    }
    let suggestedStartSec = 0;
    const dur = Number(durationSec) || 0;
    if (dur >= 95) {
        const ideal = Math.max(firstVocalSec, Math.min(48, Math.floor(dur * 0.22)));
        suggestedStartSec = Math.max(0, Math.min(ideal, Math.max(0, Math.floor(dur - 50))));
    }
    else if (firstVocalSec > 5 && dur > firstVocalSec + 25) {
        suggestedStartSec = Math.max(0, firstVocalSec - 2);
    }
    const truncated = merged.length > maxLines;
    return {
        hasLyrics: merged.length > 0,
        hasTranslation: transMap.size > 0,
        totalLines: merged.length,
        truncated,
        firstVocalSec,
        suggestedStartSec,
        lines: merged.slice(0, maxLines).map((x) => x.line),
    };
}
export function extractMusicTargetFromInput(rawInput = '') {
    const text = String(rawInput ?? '').trim();
    if (!text)
        return { kind: 'empty' };
    let embeddedAudioUrl = '';
    const audioHintMatch = /音源直链:\s*(https?:\/\/[^\s|\]]+)/i.exec(text);
    if (audioHintMatch) {
        embeddedAudioUrl = audioHintMatch[1].trim();
    }
    const prefixMatch = /^(?:(163|netease|wy)|qq)\s*[:：]\s*([0-9A-Za-z]{1,24})$/i.exec(text);
    if (prefixMatch) {
        const isNe = Boolean(prefixMatch[1]);
        const id = prefixMatch[2];
        if (isNe && /^\d+$/.test(id)) {
            return { kind: 'netease', id, embeddedAudioUrl };
        }
        if (!isNe) {
            return /^\d+$/.test(id)
                ? { kind: 'qq', songId: id, songMid: '', embeddedAudioUrl }
                : { kind: 'qq', songMid: id, songId: '', embeddedAudioUrl };
        }
    }
    const linkFieldMatch = /链接:\s*(https?:\/\/[^\s|\]]+)/i.exec(text);
    const urlCandidates = [];
    if (linkFieldMatch)
        urlCandidates.push(linkFieldMatch[1]);
    for (const m of text.matchAll(/https?:\/\/[^\s|\])"'<>]+/gi)) {
        if (m[0] !== embeddedAudioUrl && !urlCandidates.includes(m[0])) {
            urlCandidates.push(m[0]);
        }
    }
    for (const u of urlCandidates) {
        const parsed = classifyMusicUrl(u);
        if (parsed.kind !== 'unknown') {
            return { ...parsed, embeddedAudioUrl };
        }
    }
    if (/^\d{5,15}$/.test(text)) {
        return { kind: 'netease', id: text, embeddedAudioUrl };
    }
    return { kind: 'search', query: text.slice(0, 120), embeddedAudioUrl };
}
export function classifyMusicUrl(rawUrl = '') {
    const s = String(rawUrl ?? '').trim();
    if (!s)
        return { kind: 'unknown' };
    let u;
    try {
        u = new URL(s);
    }
    catch {
        return { kind: 'unknown' };
    }
    const host = u.hostname.toLowerCase();
    if (host === NE_SHORT_HOST || host.endsWith(`.${NE_SHORT_HOST}`)) {
        return { kind: 'redirect', platformHint: 'netease', url: u.toString() };
    }
    if (isNeteaseOfficialHost(host)) {
        const qId = u.searchParams.get('id');
        if (qId && /^\d+$/.test(qId))
            return { kind: 'netease', id: qId, url: u.toString() };
        const hashMatch = /(?:[?&]id=|\/song\/)(\d{4,20})/.exec(`${u.pathname}${u.search}${u.hash}`);
        if (hashMatch)
            return { kind: 'netease', id: hashMatch[1], url: u.toString() };
    }
    if ((isQqMusicOfficialHost(host) || host === URL_CN_HOST) &&
        (u.pathname.includes('/fcgi-bin/u') || host === URL_CN_HOST)) {
        return { kind: 'redirect', platformHint: 'qq', url: u.toString() };
    }
    if (isQqMusicOfficialHost(host)) {
        const midParam = u.searchParams.get('songmid') || u.searchParams.get('mid');
        if (midParam && /^[0-9A-Za-z]{8,24}$/.test(midParam)) {
            return { kind: 'qq', songMid: midParam, songId: '', url: u.toString() };
        }
        const idParam = u.searchParams.get('songid') || u.searchParams.get('id');
        if (idParam && /^\d{4,20}$/.test(idParam)) {
            return { kind: 'qq', songId: idParam, songMid: '', url: u.toString() };
        }
        const detailMatch = /\/songDetail\/([0-9A-Za-z]{4,24})/.exec(`${u.pathname}${u.hash}`);
        if (detailMatch) {
            const token = detailMatch[1];
            return /^\d+$/.test(token)
                ? { kind: 'qq', songId: token, songMid: '', url: u.toString() }
                : { kind: 'qq', songMid: token, songId: '', url: u.toString() };
        }
        return { kind: 'redirect', platformHint: 'qq', url: u.toString() };
    }
    return { kind: 'unknown' };
}
function createCredentials({ ncmStateFile, credFile, stateDir }) {
    function loadNcmTogetherFallbackCookie() {
        try {
            if (!fs.existsSync(ncmStateFile))
                return '';
            const raw = JSON.parse(fs.readFileSync(ncmStateFile, 'utf8'));
            return normalizeNeteaseCookieInput(raw?.cookie || '');
        }
        catch {
            return '';
        }
    }
    function loadCredentials() {
        try {
            if (!fs.existsSync(credFile)) {
                return { neteaseCookie: loadNcmTogetherFallbackCookie(), qqMusicCookie: '', updatedAt: 0 };
            }
            const raw = JSON.parse(fs.readFileSync(credFile, 'utf8'));
            return {
                neteaseCookie: normalizeNeteaseCookieInput(raw?.neteaseCookie || '') || loadNcmTogetherFallbackCookie(),
                qqMusicCookie: cleanCookieHeader(raw?.qqMusicCookie || ''),
                updatedAt: Number(raw?.updatedAt) || 0,
            };
        }
        catch {
            return { neteaseCookie: loadNcmTogetherFallbackCookie(), qqMusicCookie: '', updatedAt: 0 };
        }
    }
    function saveCredentials({ neteaseCookie, qqMusicCookie, } = {}) {
        const prev = loadCredentials();
        const next = {
            neteaseCookie: neteaseCookie !== undefined ? normalizeNeteaseCookieInput(neteaseCookie) : prev.neteaseCookie,
            qqMusicCookie: qqMusicCookie !== undefined ? cleanCookieHeader(qqMusicCookie) : prev.qqMusicCookie,
            updatedAt: Date.now(),
        };
        fs.mkdirSync(stateDir, { recursive: true });
        const tmp = `${credFile}.tmp.${process.pid}`;
        fs.writeFileSync(tmp, JSON.stringify(next, null, 2), { encoding: 'utf8', mode: 0o600 });
        fs.renameSync(tmp, credFile);
        try {
            fs.chmodSync(credFile, 0o600);
        }
        catch (cause) {
            fallbackChannel.publish('music-client:fallback:saveCredentials.chmodSync', cause);
        }
        return getMaskedCredentialStatus();
    }
    function getMaskedCredentialStatus() {
        const c = loadCredentials();
        return {
            hasNeteaseCookie: Boolean(c.neteaseCookie),
            neteaseMasked: maskCookiePreview(c.neteaseCookie, 'MUSIC_U'),
            hasQqMusicCookie: Boolean(c.qqMusicCookie),
            qqMasked: maskCookiePreview(c.qqMusicCookie, 'qm_keyst') ||
                maskCookiePreview(c.qqMusicCookie, 'qqmusic_key') ||
                maskCookiePreview(c.qqMusicCookie),
            updatedAt: c.updatedAt || 0,
        };
    }
    return { loadCredentials, saveCredentials, getMaskedCredentialStatus };
}
function createTransport({ fetchImpl, validateUrlImpl }, loadCredentials) {
    async function musicHttpRequest(targetUrl, { method = 'GET', headers = {}, body = undefined, attachCookie = false, timeoutMs = 14000, maxRedirects = 5, } = {}) {
        const creds = attachCookie ? loadCredentials() : { neteaseCookie: '', qqMusicCookie: '' };
        let currentUrl = String(targetUrl);
        let currentMethod = method;
        let currentBody = body;
        for (let hop = 0; hop <= maxRedirects; hop++) {
            const { url } = await validateUrlImpl(currentUrl);
            const reqHeaders = {
                'user-agent': DEFAULT_UA,
                accept: 'application/json, text/plain, */*',
                ...headers,
            };
            if (isNeteaseOfficialHost(url.hostname)) {
                reqHeaders.referer = `${NE_ORIGIN}/`;
                reqHeaders.origin = NE_ORIGIN;
                if (!reqHeaders.cookie) {
                    if (attachCookie && creds.neteaseCookie) {
                        reqHeaders.cookie = creds.neteaseCookie.includes('os=')
                            ? creds.neteaseCookie
                            : `os=pc; appver=3.0.18.203152; channel=netease; ${creds.neteaseCookie}`;
                    }
                    else {
                        reqHeaders.cookie = 'os=pc; appver=3.0.18.203152; channel=netease';
                    }
                }
            }
            else if (isQqMusicOfficialHost(url.hostname)) {
                reqHeaders.referer = `${QQ_ORIGIN}/`;
                reqHeaders.origin = QQ_ORIGIN;
                if (attachCookie && creds.qqMusicCookie && !reqHeaders.cookie) {
                    reqHeaders.cookie = creds.qqMusicCookie;
                }
            }
            const res = await fetchImpl(url.toString(), {
                method: currentMethod,
                headers: reqHeaders,
                ...(currentBody !== undefined ? { body: currentBody } : {}),
                redirect: 'manual',
                signal: AbortSignal.timeout(timeoutMs),
            });
            if ([301, 302, 303, 307, 308].includes(res.status)) {
                const loc = res.headers.get('location');
                if (!loc)
                    throw new Error(`音乐链接重定向缺少 Location (${res.status})`);
                currentUrl = new URL(loc, url).toString();
                if (res.status === 303 || ((res.status === 301 || res.status === 302) && currentMethod === 'POST')) {
                    currentMethod = 'GET';
                    currentBody = undefined;
                }
                continue;
            }
            const text = await res.text();
            return {
                ok: res.ok,
                status: res.status,
                finalUrl: url.toString(),
                text,
                json() {
                    try {
                        return JSON.parse(text);
                    }
                    catch {
                        return null;
                    }
                },
            };
        }
        throw new Error('音乐链接重定向跳数过多');
    }
    async function resolveShortRedirectTarget(shortUrl) {
        let currentUrl = String(shortUrl);
        for (let hop = 0; hop < 5; hop++) {
            const { url } = await validateUrlImpl(currentUrl);
            const classified = classifyMusicUrl(url.toString());
            if (classified.kind === 'netease' || classified.kind === 'qq') {
                return classified;
            }
            const res = await fetchImpl(url.toString(), {
                method: 'GET',
                headers: { 'user-agent': DEFAULT_UA },
                redirect: 'manual',
                signal: AbortSignal.timeout(9000),
            });
            if ([301, 302, 303, 307, 308].includes(res.status)) {
                const loc = res.headers.get('location');
                if (!loc)
                    break;
                const nextUrl = new URL(loc, url).toString();
                const nextClass = classifyMusicUrl(nextUrl);
                if (nextClass.kind === 'netease' || nextClass.kind === 'qq') {
                    return nextClass;
                }
                currentUrl = nextUrl;
                continue;
            }
            const html = (await res.text()).slice(0, 60000);
            const midInHtml = /"songmid"\s*:\s*"([0-9A-Za-z]{10,20})"/.exec(html) || /songDetail\/([0-9A-Za-z]{10,20})/.exec(html);
            if (midInHtml)
                return { kind: 'qq', songMid: midInHtml[1], songId: '', url: url.toString() };
            const neInHtml = /\/(?:#\/)?song\?id=(\d{4,20})/.exec(html);
            if (neInHtml)
                return { kind: 'netease', id: neInHtml[1], url: url.toString() };
            break;
        }
        return { kind: 'unknown' };
    }
    return { musicHttpRequest, resolveShortRedirectTarget };
}
function createRuntime(paths) {
    const credentials = createCredentials(paths);
    const transport = createTransport(paths, credentials.loadCredentials);
    return {
        ...credentials,
        ...transport,
        NE_ORIGIN,
        NE_IF3_ORIGIN,
        QQ_U_ORIGIN,
        QQ_C_ORIGIN,
        QQ_ORIGIN,
        QQ_I_ORIGIN,
        QQ_GTIMG_ORIGIN,
        QQ_STREAM_ORIGIN,
        upgradeToHttps,
        parseBilingualLyrics,
    };
}
export function createMusicClient({ extensionManager, dataDir = resolveDataDir(), log = () => { }, fetchImpl = proxyAwareFetch, validateUrlImpl = validateFetchUrl, } = {}) {
    const stateDir = path.join(dataDir, 'state');
    const credFile = path.join(stateDir, 'music-credentials.json');
    const ncmStateFile = path.join(stateDir, 'ncm-together.json');
    const mediaCacheDir = path.join(stateDir, 'media-cache');
    const runtime = createRuntime({ ncmStateFile, credFile, stateDir, fetchImpl, validateUrlImpl });
    const { loadCredentials, saveCredentials, getMaskedCredentialStatus, resolveShortRedirectTarget } = runtime;
    const providers = createProviders(runtime);
    const { fetchNeteaseSongDetail, fetchQqSongDetail, resolveNeteaseAudioStream, resolveQqAudioStream, } = providers;
    async function searchMusic(query, opts) {
        const policy = !opts?.platform || opts.platform === 'auto' ? await openMusicPreferences(extensionManager) : undefined;
        return providers.searchMusic(query, opts, policy);
    }
    const listenMusic = createListening({
        ...providers,
        searchMusic,
        resolveShortRedirectTarget,
        formatDurationMmSs,
        normalizeMusicClipSec,
        extractMusicTargetFromInput,
        mediaCacheDir,
        log,
    });
    async function findShareSong(targetOrQuery, platform, policy) {
        let parsed = extractMusicTargetFromInput(targetOrQuery);
        if (parsed.kind === 'empty')
            throw new Error('请提供要分享的歌曲名称、链接或 ID');
        if (parsed.kind === 'redirect') {
            parsed = await resolveShortRedirectTarget(parsed.url);
        }
        let song;
        if (parsed.kind === 'netease') {
            song = await fetchNeteaseSongDetail(parsed.id);
        }
        else if (parsed.kind === 'qq') {
            song = await fetchQqSongDetail({ songMid: parsed.songMid, songId: parsed.songId });
        }
        else {
            const searchRes = await providers.searchMusic((parsed.kind === 'search' && parsed.query) || String(targetOrQuery), { platform, limit: 5 }, policy);
            const candidate = searchRes.items?.[0];
            if (!candidate)
                throw new Error(`未搜到可分享的歌曲：${targetOrQuery}`);
            const hasCompleteShareFields = Boolean(candidate.title &&
                candidate.shareUrl &&
                candidate.coverUrl &&
                (candidate.songId || candidate.id || candidate.songMid));
            song = hasCompleteShareFields
                ? candidate
                : candidate.platform === 'qq'
                    ? await fetchQqSongDetail({ songMid: candidate.songMid, songId: candidate.songId }).catch(() => candidate)
                    : await fetchNeteaseSongDetail(candidate.id).catch(() => candidate);
        }
        return song;
    }
    async function resolveSongForShare(targetOrQuery, { platform = 'auto', format = 'card' } = {}) {
        const policy = await openMusicPreferences(extensionManager);
        const song = await findShareSong(targetOrQuery, platform, policy);
        if (format === 'auto' && policy?.()?.linkOnly)
            return { ...song, audioStreamUrl: '', linkOnly: true };
        let audioStreamUrl = '';
        try {
            const st = song.platform === 'qq'
                ? await resolveQqAudioStream(song.songMid)
                : await resolveNeteaseAudioStream(song.id);
            audioStreamUrl = st?.url || '';
        }
        catch (cause) {
            fallbackChannel.publish('music-client:fallback:resolveSongForShare.resolveQqAudioStream', cause);
        }
        return { ...song, audioStreamUrl };
    }
    return {
        loadCredentials,
        saveCredentials,
        getMaskedCredentialStatus,
        searchMusic,
        listenMusic,
        resolveSongForShare,
    };
}
