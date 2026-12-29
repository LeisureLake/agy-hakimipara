// These command and container checks are independent of site-specific network access.
export const DEFAULT_MAX_EXTRACT_VIDEO_BYTES = 48 * 1024 * 1024;
export const SOCIAL_VIDEO_LINK_RE = /https?:\/\/(?:[\w-]+\.)?(?:weibo\.com|weibo\.cn|t\.cn|sinaurl\.cn|xiaohongshu\.com|xhslink\.com|douyin\.com|iesdouyin\.com|bilibili\.com|b23\.tv|x\.com|twitter\.com|fxtwitter\.com|vxtwitter\.com)\/[^\s"'<>，。！？）】\]]+/i;
const ANY_HTTP_URL_RE = /https?:\/\/[^\s"'<>，。！？）】\]]+/i;
const DIRECT_VIDEO_CMD_RE = /^(?:\/|\.|。|#|!|！)\s*(?:提取视频|解析视频|扒视频|转视频|搬视频)(?:\s+([\s\S]*))?$/i;
export function parseDirectVideoExtractCommand(plainText = '', quotedText = '') {
    const raw = String(plainText ?? '').trim();
    const m = DIRECT_VIDEO_CMD_RE.exec(raw);
    if (!m)
        return null;
    const argText = String(m[1] ?? '').trim();
    const url = extractFirstVideoCandidateUrl(argText) || extractFirstVideoCandidateUrl(quotedText);
    return { matched: true, url };
}
export function extractFirstVideoCandidateUrl(text = '') {
    const s = String(text ?? '');
    if (!s)
        return '';
    const socialHit = SOCIAL_VIDEO_LINK_RE.exec(s);
    if (socialHit)
        return cleanTrailingUrlPunct(socialHit[0]);
    const anyHit = ANY_HTTP_URL_RE.exec(s);
    return anyHit ? cleanTrailingUrlPunct(anyHit[0]) : '';
}
function cleanTrailingUrlPunct(rawUrl) {
    return String(rawUrl ?? '')
        .trim()
        .replace(/[.,;:!?，。；：！？、"'`)\]）》】]+$/g, '');
}
export function isSsrfBlockedError(err) {
    if (!err)
        return false;
    const e = err;
    return e.code === 'SSRF_BLOCKED' || /安全拦截/.test(String(e.message || ''));
}
export function sniffVideoContainer(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 16)
        return null;
    // ISO BMFF / MP4 / MOV: bytes 4..7 in ['ftyp', 'moov', 'mdat', 'wide', 'free']
    const boxType = buf.toString('ascii', 4, 8);
    if (['ftyp', 'moov', 'mdat', 'wide', 'free', 'skip'].includes(boxType)) {
        const brand = boxType === 'ftyp' ? buf.toString('ascii', 8, 12).toLowerCase() : '';
        if (brand === 'qt  ')
            return { format: 'mov', ext: '.mov', needsRemux: true };
        return { format: 'mp4', ext: '.mp4', needsRemux: false };
    }
    // WebM / Matroska EBML: 1A 45 DF A3
    if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) {
        return { format: 'webm', ext: '.webm', needsRemux: true };
    }
    // FLV: 'FLV'
    if (buf[0] === 0x46 && buf[1] === 0x4c && buf[2] === 0x56 && buf[3] === 0x01) {
        return { format: 'flv', ext: '.flv', needsRemux: true };
    }
    // MPEG-TS: 0x47 at 0 and 188
    if (buf.length >= 189 && buf[0] === 0x47 && buf[188] === 0x47) {
        return { format: 'ts', ext: '.ts', needsRemux: true };
    }
    return null;
}
import { execFile } from 'node:child_process';
// Try ffprobe from the configured ffmpeg directory before checking PATH.
// A failure to read metadata keeps the existing zero-duration sentinel.
export async function probeVideoDurationSecViaFfprobe(filePath, ffmpegPath = '', run = execFile) {
    const candidates = [];
    if (ffmpegPath && /[\\/]ffmpeg(?:\.exe)?$/i.test(ffmpegPath)) {
        candidates.push(ffmpegPath.replace(/ffmpeg(\.exe)?$/i, 'ffprobe$1'));
    }
    candidates.push('ffprobe');
    for (const binary of candidates) {
        const seconds = await new Promise((resolve) => {
            run(binary, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', filePath], { timeout: 10_000, windowsHide: true }, (error, stdout) => {
                const value = Number(String(stdout ?? '').trim());
                resolve(!error && Number.isFinite(value) && value > 0 ? Math.round(value) : null);
            });
        });
        if (seconds !== null)
            return seconds;
    }
    return 0;
}
export function decode(value) {
    return value
        .replace(/&quot;/g, '"')
        .replace(/&#39;|&apos;/g, "'")
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&');
}
export function cleanText(value) {
    return decode(value.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, ''))
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 120);
}
export function absolute(raw, base) {
    try {
        const url = new URL(decode(raw
            .trim()
            .replace(/\\u002F/gi, '/')
            .replace(/\\\//g, '/')), base);
        if (!/^https?:$/.test(url.protocol) || /\.m3u8$/i.test(url.pathname))
            return '';
        return url.href;
    }
    catch {
        return '';
    }
}
function record(value) {
    if (value && typeof value === 'object' && !Array.isArray(value))
        return value;
}
function restricted(value) {
    return Boolean(value?.is_drm || value?.is_pay);
}
function rankedStreams(page, normalize) {
    const media = record(page.media_info);
    const links = record(page.urls);
    const candidates = [];
    const add = (value, rank) => {
        if (typeof value !== 'string' || !value.trim())
            return;
        const url = normalize(value);
        if (url)
            candidates.push({ url, rank });
    };
    if (Array.isArray(media?.playback_list)) {
        for (const row of media.playback_list) {
            const item = record(row);
            const play = record(item?.play_info) ?? item;
            if (!play || restricted(play) || restricted(item))
                continue;
            if (play.mime && !/mp4/i.test(String(play.mime)))
                continue;
            const label = String(play.quality_desc || play.quality_label || '');
            const rank = /720/.test(label) ? 100 : /1080/.test(label) ? 95 :
                /480|标清|高清/.test(label) ? 85 : /360|流畅/.test(label) ? 70 : 80;
            add(play.url, rank);
        }
    }
    add(media?.mp4_720p_mp4, 99);
    add(links?.mp4_720p_mp4, 98);
    add(media?.mp4_hd_url, 94);
    add(media?.mp4_hd_mp4, 93);
    add(media?.stream_url_hd, 92);
    add(links?.mp4_hd_mp4, 91);
    add(media?.mp4_1080p_mp4, 89);
    add(media?.hevc_mp4_hd, 82);
    add(media?.mp4_sd_url, 78);
    add(links?.mp4_ld_mp4, 74);
    add(media?.stream_url, 72);
    return [...new Set(candidates.sort((a, b) => b.rank - a.rank).map(c => c.url))];
}
export function publicWeiboStreams(post, normalize) {
    if (restricted(post))
        return null;
    const pages = [record(post.page_info)];
    const mixed = record(post.mix_media_info);
    if (!restricted(mixed) && Array.isArray(mixed?.items)) {
        for (const row of mixed.items) {
            const item = record(row);
            if (!item || restricted(item))
                continue;
            const data = record(item.data);
            pages.push({ ...data, object_id: data?.object_id || item.id });
        }
    }
    let fid = '';
    for (const page of pages) {
        if (!page || restricted(page))
            continue;
        const media = record(page.media_info);
        if (restricted(media))
            continue;
        const urls = rankedStreams(page, normalize);
        if (urls.length)
            return { urls, durationSec: Number(media?.duration) || 0, fid: '' };
        const id = String(page.object_id || '').trim();
        if (!fid && /^\d{4}:[0-9a-zA-Z]+$/.test(id))
            fid = id;
    }
    const pics = Array.isArray(post.pics) ? post.pics : [];
    for (const [items, key] of [[pics, 'videoSrc'], [Object.values(record(post.pic_infos) ?? {}), 'video']]) {
        const urls = new Set();
        for (const raw of items) {
            const pic = record(raw);
            const value = pic?.[key];
            if (!restricted(pic) && typeof value === 'string' && value.trim()) {
                const url = normalize(value);
                if (url)
                    urls.add(url);
            }
        }
        if (urls.size)
            return { urls: [...urls], durationSec: 0, fid: '' };
    }
    return fid ? { urls: [], durationSec: 0, fid } : null;
}
