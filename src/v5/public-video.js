import { channel } from 'node:diagnostics_channel';
import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
// This extractor is also distributed independently of the bridge.
const mediaEvents = channel('hakimi.fallback');
function reportVideoFailure(label, error) {
    const category = error instanceof SyntaxError ? 'parse' : error instanceof TypeError ? 'type' : 'failed';
    mediaEvents.publish(label + '.' + category);
}
import { publicWeiboStreams, DEFAULT_MAX_EXTRACT_VIDEO_BYTES, extractFirstVideoCandidateUrl, isSsrfBlockedError, probeVideoDurationSecViaFfprobe, sniffVideoContainer, } from './social-video-format.js';
import { ssrfSafeRequest, validatePublicTargetUrl, videoTooLarge, } from './public-video-request.js';
export { ssrfSafeRequest, validatePublicTargetUrl } from './public-video-request.js';
export { DEFAULT_MAX_EXTRACT_VIDEO_BYTES, SOCIAL_VIDEO_LINK_RE, extractFirstVideoCandidateUrl, isSsrfBlockedError, parseDirectVideoExtractCommand, sniffVideoContainer, } from './social-video-format.js';
const TTL = 6 * 3600_000;
const MAX_FILES = 12;
const CACHE_NAME = /^ext_[0-9a-f]{20}\.(?:mp4|mov|webm|flv|ts|json)$/i;
const DIRECT = /\.(?:mp4|m4v|mov|webm|flv|ts)(?:[?#]|$)/i;
function decode(value) {
    return value
        .replace(/&quot;/g, '"')
        .replace(/&#39;|&apos;/g, "'")
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&');
}
function cleanText(value) {
    return decode(value.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, ''))
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 120);
}
function absolute(raw, base) {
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
// Only public VideoObject.contentUrl metadata. Never execute page scripts or follow embed URLs.
function linkedVideo(html, base) {
    const tags = /<script\b([^<>]{0,4096})>/gi;
    let remaining = 512 * 1024;
    for (let tag = tags.exec(html); tag; tag = tags.exec(html)) {
        if (!/\stype\s*=\s*["']application\/ld\+json["']/i.test(tag[1]))
            continue;
        const end = /<\/script\s*>/gi;
        end.lastIndex = tags.lastIndex;
        const close = end.exec(html);
        if (!close)
            break;
        const start = tags.lastIndex;
        tags.lastIndex = end.lastIndex;
        remaining -= close.index - start;
        if (remaining < 0)
            break;
        let data;
        try {
            data = JSON.parse(html.slice(start, close.index));
        }
        catch {
            continue;
        }
        const visit = (value, depth) => {
            if (!value || typeof value !== 'object' || depth > 5)
                return null;
            if (Array.isArray(value)) {
                for (const child of value) {
                    const found = visit(child, depth + 1);
                    if (found)
                        return found;
                }
                return null;
            }
            const obj = value;
            const type = obj['@type'];
            if ((type === 'VideoObject' || (Array.isArray(type) && type.includes('VideoObject'))) &&
                typeof obj.contentUrl === 'string' &&
                obj.contentUrl.trim()) {
                const url = absolute(obj.contentUrl, base);
                if (url)
                    return {
                        platform: 'web',
                        urls: [url],
                        title: typeof obj.name === 'string' ? cleanText(obj.name) : '',
                    };
            }
            return visit(obj['@graph'], depth + 1) ?? visit(obj.video, depth + 1);
        };
        const result = visit(data, 0);
        if (result)
            return result;
    }
    return null;
}
export function parsePublicMediaHtml(html, base) {
    const og = new Set();
    const videos = new Set();
    let title = '';
    for (const tag of html.matchAll(/<(meta|video|source)\b([^<>]*)>/gi)) {
        const attrs = new Map();
        for (const match of tag[2].matchAll(/(?:^|\s)([a-z-]{1,64})\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+))/g)) {
            attrs.set(match[1].toLowerCase(), match[2] ?? match[3] ?? match[4] ?? '');
        }
        if (tag[1].toLowerCase() === 'meta') {
            const key = (attrs.get('property') || attrs.get('name') || '').toLowerCase();
            const value = attrs.get('content') || '';
            if (!title && key === 'og:title')
                title = value;
            if (value && /^og:video(?::(?:secure_url|url))?$/.test(key))
                og.add(absolute(value, base));
        }
        else {
            const src = attrs.get('src') || '';
            if (src && (DIRECT.test(src) || attrs.get('type')?.toLowerCase().startsWith('video/')))
                videos.add(absolute(src, base));
        }
    }
    const urls = [...new Set([...og, ...videos])].filter(Boolean);
    if (!urls.length)
        return linkedVideo(html, base);
    return {
        platform: 'web',
        urls,
        title: cleanText(title || /<title[^>]*>([^<]+)<\/title>/i.exec(html)?.[1] || ''),
        author: '',
        durationSec: 0,
    };
}
const cacheQueues = new Map();
async function serialize(key, work) {
    const prev = cacheQueues.get(key) ?? Promise.resolve();
    const current = prev.then(work);
    const done = current.then(() => { }, () => { });
    cacheQueues.set(key, done);
    try {
        return await current;
    }
    finally {
        if (cacheQueues.get(key) === done)
            cacheQueues.delete(key);
    }
}
function remove(file) {
    try {
        fs.unlinkSync(file);
    }
    catch (cause) {
        reportVideoFailure('v5.public-video:cleanup:remove.unlinkSync', cause);
    }
}
function cacheDirectory(stateDir) {
    const base = path.resolve(stateDir || path.join(process.cwd(), 'state'));
    fs.mkdirSync(base, { recursive: true });
    let dir = fs.realpathSync(base);
    for (const part of ['media-cache', 'extracted-videos']) {
        dir = path.join(dir, part);
        fs.mkdirSync(dir, { recursive: true });
        const stat = fs.lstatSync(dir);
        if (!stat.isDirectory() || stat.isSymbolicLink())
            throw new Error('视频缓存目录必须为本地目录');
    }
    return dir;
}
export function pruneExtractedVideoCache(dir, now = Date.now()) {
    if (!fs.existsSync(dir) || !fs.lstatSync(dir).isDirectory())
        return;
    const files = [];
    for (const name of fs.readdirSync(dir)) {
        if (!CACHE_NAME.test(name))
            continue;
        const file = path.join(dir, name);
        try {
            const stat = fs.lstatSync(file);
            if (stat.isFile())
                files.push({ file, mtimeMs: stat.mtimeMs });
        }
        catch (cause) {
            reportVideoFailure('v5.public-video:lookup:pruneExtractedVideoCache.lstatSync', cause);
        }
    }
    files.sort((a, b) => b.mtimeMs - a.mtimeMs);
    files.forEach(({ file, mtimeMs }, i) => {
        const key = file.slice(0, -path.extname(file).length);
        if (!cacheQueues.has(key) && (i >= MAX_FILES || now - mtimeMs > TTL))
            remove(file);
    });
}
function checkDuration(meta, max) {
    if (max > 0 && meta.durationSec > max) {
        throw Object.assign(new Error('视频时长 (' + meta.durationSec + 's) 超过搬运上限 (' + max + 's)'), {
            code: 'VIDEO_TOO_LONG',
            durationSec: meta.durationSec,
            title: meta.title,
            author: meta.author,
        });
    }
}
function readCache(prefix, sourceUrl, maxBytes, maxSec) {
    let meta = {};
    const json = prefix + '.json';
    try {
        const st = fs.lstatSync(json);
        if (st.isFile() && st.size <= 1024 * 1024)
            meta = JSON.parse(fs.readFileSync(json, 'utf8')) || {};
    }
    catch (cause) {
        reportVideoFailure('v5.public-video:lookup:readCache.lstatSync', cause);
    }
    const preferred = typeof meta.ext === 'string' && /^\.(?:mp4|webm|mov|flv|ts)$/i.test(meta.ext) ? meta.ext : '.mp4';
    const ext = fs.existsSync(prefix + preferred) ? preferred : '.mp4';
    const filePath = prefix + ext;
    const st = fs.lstatSync(filePath, { throwIfNoEntry: false });
    if (!st?.isFile() || st.size <= 256 || st.size > maxBytes || Date.now() - st.mtimeMs >= TTL)
        return null;
    const head = Buffer.alloc(189);
    const fd = fs.openSync(filePath, 'r');
    try {
        if (!sniffVideoContainer(head.subarray(0, fs.readSync(fd, head))))
            return null;
    }
    finally {
        fs.closeSync(fd);
    }
    const durationSec = Number(meta.durationSec) || 0;
    if (maxSec > 0 && durationSec <= 0)
        return null;
    const metadata = {
        platform: String(meta.platform || 'cache'),
        title: String(meta.title || ''),
        author: String(meta.author || ''),
        durationSec,
    };
    checkDuration(metadata, maxSec);
    return {
        ok: true,
        cached: true,
        filePath,
        ext,
        container: meta.container || ext.slice(1),
        sizeBytes: st.size,
        ...metadata,
        sourceUrl,
    };
}
async function transcode(file, out, configured, limit) {
    if (configured && /[\\/]/.test(configured) && !fs.existsSync(configured))
        return false;
    const { resolveFfmpeg } = await import('../voice-core.js');
    const bin = resolveFfmpeg({ ffmpegPath: configured || process.env.FFMPEG_PATH || null });
    if (!bin)
        return false;
    return new Promise((resolve) => {
        execFile(bin, [
            '-nostdin',
            '-protocol_whitelist',
            'file,pipe',
            '-i',
            file,
            '-c:v',
            'libx264',
            '-preset',
            'veryfast',
            '-crf',
            '26',
            '-pix_fmt',
            'yuv420p',
            '-c:a',
            'aac',
            '-b:a',
            '128k',
            '-movflags',
            '+faststart',
            out,
        ], { timeout: 60000, windowsHide: true }, (err) => {
            if (err)
                return resolve(false);
            try {
                const st = fs.lstatSync(out);
                resolve(st.isFile() && st.size > 256 && st.size <= limit);
            }
            catch {
                resolve(false);
            }
        });
    });
}
async function writeCache(prefix, sourceUrl, buffer, metadata, opts, maxBytes, maxSec) {
    const type = sniffVideoContainer(buffer);
    if (!type)
        throw new Error('提取到的内容不是有效的视频文件');
    if (buffer.length > maxBytes)
        throw videoTooLarge(maxBytes);
    const tag = prefix + '.' + randomUUID();
    const raw = tag + '.raw' + type.ext, mp4 = tag + '.out.mp4', json = tag + '.json';
    const binary = opts.ffmpegPath || '';
    try {
        fs.writeFileSync(raw, buffer, { flag: 'wx' });
        if (maxSec > 0 && !(metadata.durationSec > 0)) {
            const probe = opts.probeDurationFn ?? probeVideoDurationSecViaFfprobe;
            metadata.durationSec = Number(await probe(raw, binary));
            if (!Number.isFinite(metadata.durationSec) || metadata.durationSec <= 0)
                throw Object.assign(new Error('无法确认提取视频真实时长（需不超过 ' + maxSec + 's 上限）'), {
                    code: 'VIDEO_DURATION_UNVERIFIED',
                });
            checkDuration(metadata, maxSec);
        }
        const converted = type.needsRemux && (await transcode(raw, mp4, binary, maxBytes));
        const ext = converted ? '.mp4' : type.ext;
        const container = converted ? 'mp4' : type.format;
        const filePath = prefix + ext;
        const entry = { ...metadata, ext, container, sourceUrl, savedAt: Date.now() };
        opts.signal?.throwIfAborted();
        fs.writeFileSync(json, JSON.stringify(entry), { flag: 'wx' });
        fs.renameSync(converted ? mp4 : raw, filePath);
        fs.renameSync(json, prefix + '.json');
        return {
            ok: true,
            cached: false,
            filePath,
            ext,
            container,
            sizeBytes: fs.statSync(filePath).size,
            ...metadata,
            sourceUrl,
        };
    }
    finally {
        remove(json);
        remove(mp4);
        remove(raw);
    }
}
/** Only use metadata and single-file streams published for anonymous playback. */
async function publicBiliVideo(url, page, opts) {
    if (!/(?:^|\.)(?:bilibili\.com|b23\.tv|bili2233\.cn)$/i.test(url.hostname))
        return null;
    let workingUrl = url;
    if (/(?:^|\.)(?:b23\.tv|bili2233\.cn)$/i.test(url.hostname)) {
        const resolved = await ssrfSafeRequest(url.href, { ...opts, maxBytes: 512 * 1024 });
        workingUrl = new URL(resolved.finalUrl || url.href);
    }
    const videoId = /^\/video\/(BV[0-9A-Za-z]{10}|av\d+)(?:\/|$)/.exec(workingUrl.pathname)?.[1];
    if (!videoId)
        return null;
    const query = videoId.startsWith('BV') ? 'bvid=' + videoId : 'aid=' + videoId.slice(2);
    const read = async (path) => {
        const response = await ssrfSafeRequest('https://api.bilibili.com/x/' + path, {
            ...opts,
            maxBytes: 2 * 1024 * 1024,
        });
        if (response.statusCode !== 200)
            throw new Error('公开媒体服务返回 HTTP ' + response.statusCode);
        const json = JSON.parse(response.buffer.toString('utf8'));
        return json.code === 0 || json.code === undefined ? json.data : undefined;
    };
    const info = await read('web-interface/view?' + query);
    if (!info?.cid || info.rights?.pay || info.rights?.no_reprint)
        throw new Error('未提供可用的公开媒体');
    const parts = Array.isArray(info.pages) ? info.pages : [];
    const part = parts.find((entry) => entry.page === page);
    if (!part && page > 1)
        throw new Error('B 站稿件不存在第 ' + page + ' 分 P（共 ' + parts.length + ' P）');
    const cid = part?.cid || info.cid;
    const metadata = {
        platform: 'bilibili',
        title: String(info.title || '')
            .trim()
            .slice(0, 120),
        author: String(info.owner?.name || '').trim(),
        durationSec: Number(part?.duration) || Number(info.duration) || 0,
    };
    const playback = await read('player/playurl?' + query + '&cid=' + encodeURIComponent(cid));
    if (playback?.is_drm)
        throw new Error('该视频未提供可用的公开媒体');
    const media = playback?.durl?.[0] ?? null;
    const streams = [media?.url, ...(Array.isArray(media?.backup_url) ? media.backup_url : [])];
    const urls = streams.filter((value) => typeof value === 'string' && /^https?:\/\//i.test(value));
    return { ...metadata, urls };
}
function extractWeiboPostIds(rawUrl) {
    let u;
    try {
        u = new URL(rawUrl);
    }
    catch {
        return { fid: '', statusId: '' };
    }
    const embedded = u.searchParams.get('url') || u.searchParams.get('u') || '';
    if (embedded && /^https?:\/\//i.test(embedded) && embedded !== rawUrl) {
        const inner = extractWeiboPostIds(embedded);
        if (inner.fid || inner.statusId)
            return inner;
    }
    let loc = u.pathname + u.search;
    try {
        loc = decodeURIComponent(loc);
    }
    catch (cause) {
        reportVideoFailure('v5.public-video:lookup:extractWeiboPostIds.decodeURIComponent', cause);
    }
    const fid = /(\d{4}:[0-9a-zA-Z]{10,40})/.exec(loc)?.[1];
    if (fid)
        return { fid, statusId: '' };
    const detail = /\/(?:detail|status|statuses)\/([0-9A-Za-z]{6,24})/.exec(u.pathname)?.[1];
    if (detail)
        return { fid: '', statusId: detail };
    const userPost = /^\/(?:\d+|u\/\d+)\/([0-9A-Za-z]{6,24})(?:\/|$)/.exec(u.pathname)?.[1];
    if (userPost && !/^(?:profile|home|fans|follow)$/i.test(userPost))
        return { fid: '', statusId: userPost };
    return { fid: '', statusId: '' };
}
export function collectWeiboStatusDescriptor(status) {
    if (!status || typeof status !== 'object' || status.is_pay || status.is_drm)
        return null;
    let fid = '';
    for (const post of [status, status.retweeted_status]) {
        if (!post || typeof post !== 'object')
            continue;
        const streams = publicWeiboStreams(post, (value) => {
            const raw = value.trim();
            if (!/^(?:https?:)?\/\//i.test(raw))
                return '';
            return absolute(raw, 'https://weibo.com/');
        });
        if (!streams)
            continue;
        if (streams.fid) {
            fid ||= streams.fid;
            continue;
        }
        const title = cleanText(String(post.raw_text || post.text || post.page_info?.content2 || post.page_info?.page_title || ''));
        return {
            platform: 'weibo',
            title,
            author: String(post.user?.screen_name || '').trim(),
            durationSec: streams.durationSec,
            urls: streams.urls,
        };
    }
    return fid ? { fid } : null;
}
let defaultWeiboGuestCookie = { cookie: '', expiresAt: 0 };
const adapterWeiboGuestCookies = new WeakMap();
const WEIBO_PC_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
async function ensureWeiboGuestSubCookie(opts) {
    const now = Date.now();
    const cached = opts.fetchFn ? adapterWeiboGuestCookies.get(opts.fetchFn) : defaultWeiboGuestCookie;
    if (cached?.cookie && cached.expiresAt > now) {
        return cached.cookie;
    }
    try {
        const fp = JSON.stringify({
            os: '1',
            browser: 'Chrome131,0,0,0',
            fonts: 'undefined',
            screenInfo: '1920*1080*24',
            plugins: '',
        });
        const body = new URLSearchParams({ cb: 'gen_callback', fp }).toString();
        const r1 = await ssrfSafeRequest('https://passport.weibo.com/visitor/genvisitor', {
            ...opts,
            method: 'POST',
            headers: {
                'User-Agent': WEIBO_PC_UA,
                'Content-Type': 'application/x-www-form-urlencoded',
                Referer: 'https://passport.weibo.com/visitor/visitor?entry=miniblog&a=enter',
            },
            body,
            maxBytes: 64 * 1024,
            timeoutMs: 10_000,
        });
        const m1 = /gen_callback\(([\s\S]+)\)/.exec(r1.buffer.toString('utf8'));
        const tidJson = m1?.[1] ? JSON.parse(m1[1]) : null;
        const tid = typeof tidJson?.data?.tid === 'string' ? tidJson.data.tid : '';
        if (!tid)
            return '';
        const incUrl = 'https://passport.weibo.com/visitor/visitor?a=incarnate&t=' +
            encodeURIComponent(tid) +
            '&w=2&c=095&gc=&cb=cross_domain&from=weibo';
        const r2 = await ssrfSafeRequest(incUrl, {
            ...opts,
            method: 'GET',
            headers: { 'User-Agent': WEIBO_PC_UA, Referer: 'https://passport.weibo.com/' },
            maxBytes: 64 * 1024,
            timeoutMs: 10_000,
        });
        const rawSetCookie = r2.headers['set-cookie'];
        const cookieArr = Array.isArray(rawSetCookie)
            ? rawSetCookie
            : typeof rawSetCookie === 'string'
                ? [rawSetCookie]
                : [];
        const subParts = [];
        for (const c of cookieArr) {
            const m = /\b(SUBP?)=([^;\s]+)/.exec(String(c));
            if (m?.[1] && m[2] && m[2] !== 'deleted')
                subParts.push(`${m[1]}=${m[2]}`);
        }
        if (subParts.length === 0) {
            const m2 = /cross_domain\(([\s\S]+)\)/.exec(r2.buffer.toString('utf8'));
            const d2 = m2?.[1] ? JSON.parse(m2[1])?.data : null;
            if (d2?.sub)
                subParts.push(`SUB=${d2.sub}`);
            if (d2?.subp)
                subParts.push(`SUBP=${d2.subp}`);
        }
        const cookieStr = subParts.join('; ');
        if (cookieStr) {
            const entry = { cookie: cookieStr, expiresAt: now + 25 * 60_000 };
            if (opts.fetchFn)
                adapterWeiboGuestCookies.set(opts.fetchFn, entry);
            else
                defaultWeiboGuestCookie = entry;
        }
        return cookieStr;
    }
    catch (err) {
        if (isSsrfBlockedError(err) || opts.signal?.aborted)
            throw err;
        return '';
    }
}
async function resolveWeiboByFid(fid, opts) {
    const guestCookie = await ensureWeiboGuestSubCookie(opts);
    const pagePath = `/tv/show/${fid}`;
    const apiUrl = `https://weibo.com/tv/api/component?page=${encodeURIComponent(pagePath)}`;
    const formBody = new URLSearchParams({
        data: JSON.stringify({ Component_Play_Playinfo: { oid: fid } }),
    }).toString();
    const r = await ssrfSafeRequest(apiUrl, {
        ...opts,
        method: 'POST',
        headers: {
            'User-Agent': WEIBO_PC_UA,
            'Content-Type': 'application/x-www-form-urlencoded',
            Referer: `https://weibo.com/tv/show/${fid}`,
            Origin: 'https://weibo.com',
            'X-Requested-With': 'XMLHttpRequest',
            ...(guestCookie ? { Cookie: guestCookie } : {}),
        },
        body: formBody,
        maxBytes: 2 * 1024 * 1024,
    });
    const parsed = JSON.parse(r.buffer.toString('utf8'));
    const info = parsed?.data?.Component_Play_Playinfo;
    if (!info || typeof info !== 'object')
        return null;
    const candidateEntries = [];
    if (info.urls && typeof info.urls === 'object') {
        for (const [label, rawU] of Object.entries(info.urls)) {
            if (typeof rawU !== 'string')
                continue;
            const clean = absolute(rawU.startsWith('//') ? 'https:' + rawU : rawU, 'https://weibo.com/');
            if (!clean)
                continue;
            const rank = /720/.test(label) ? 100 : /1080/.test(label) ? 95 : /480|高清|标清/.test(label) ? 85 : 75;
            candidateEntries.push({ url: clean, rank });
        }
    }
    if (typeof info.stream_url === 'string' && info.stream_url) {
        const clean = absolute(info.stream_url.startsWith('//') ? 'https:' + info.stream_url : info.stream_url, 'https://weibo.com/');
        if (clean)
            candidateEntries.push({ url: clean, rank: 70 });
    }
    candidateEntries.sort((a, b) => b.rank - a.rank);
    const urls = [...new Set(candidateEntries.map((x) => x.url))];
    if (urls.length === 0)
        return null;
    return {
        platform: 'weibo',
        urls,
        title: cleanText(String(info.title || info.text || '')),
        author: String(info.author || info.nickname || '').trim(),
        durationSec: Number(info.duration_time || info.duration) || 0,
    };
}
/** Resolve an explicitly linked public post, repost or Weibo TV fid. */
async function publicWeiboVideo(url, opts) {
    if (!/(?:^|\.)(?:weibo\.com|weibo\.cn|t\.cn|sinaurl\.cn)$/i.test(url.hostname))
        return null;
    let workingUrl = url.href;
    let ids = extractWeiboPostIds(workingUrl);
    if (/(?:^|\.)(?:t\.cn|sinaurl\.cn)$/i.test(url.hostname) || (!ids.fid && !ids.statusId)) {
        const head = await ssrfSafeRequest(workingUrl, { ...opts, maxBytes: 512 * 1024 });
        workingUrl = head.finalUrl || workingUrl;
        ids = extractWeiboPostIds(workingUrl);
        if (!ids.fid && !ids.statusId && head.buffer.length > 0) {
            const html = head.buffer.toString('utf8');
            const jump = /content=["']\d+\s*;\s*url=([^"'>\s]+)["']/i.exec(html)?.[1] ||
                /location\.(?:replace|assign)\(\s*["']([^"']+)["']\s*\)/i.exec(html)?.[1] ||
                /location\.href\s*=\s*["']([^"']+)["']/i.exec(html)?.[1];
            if (jump) {
                const nextHref = absolute(jump, workingUrl);
                if (nextHref) {
                    workingUrl = nextHref;
                    ids = extractWeiboPostIds(workingUrl);
                }
            }
        }
    }
    if (ids.statusId) {
        const response = await ssrfSafeRequest('https://m.weibo.cn/statuses/show?id=' + encodeURIComponent(ids.statusId), {
            ...opts,
            maxBytes: 2 * 1024 * 1024,
            followRedirects: false,
        });
        if (response.statusCode !== 200)
            throw new Error('微博公开内容不可用 (HTTP ' + response.statusCode + ')');
        const payload = JSON.parse(response.buffer.toString('utf8'));
        if (payload?.ok === 0 || !payload?.data)
            throw new Error('未提供可用的公开微博视频');
        const desc = collectWeiboStatusDescriptor(payload.data);
        if (desc && 'urls' in desc)
            return desc;
        if (desc?.fid)
            ids = { ...ids, fid: desc.fid };
        if (!ids.fid)
            throw new Error('公开微博未提供可用的视频地址');
    }
    if (ids.fid) {
        const byFid = await resolveWeiboByFid(ids.fid, opts);
        if (byFid)
            return byFid;
        throw new Error('未能从该微博视频链接解析出有效视频流');
    }
    throw new Error('未能从该微博链接中解析出公开可播放的视频流');
}
async function publicXiaohongshuVideo(url, opts) {
    if (!/(?:^|\.)(?:xiaohongshu\.com|xhslink\.com)$/i.test(url.hostname))
        return null;
    const pageRes = await ssrfSafeRequest(url.href, { ...opts, maxBytes: 2 * 1024 * 1024 });
    if (pageRes.statusCode !== 200)
        throw new Error('小红书公开内容不可用 (HTTP ' + pageRes.statusCode + ')');
    const html = pageRes.buffer.toString('utf8');
    const base = pageRes.finalUrl || url.href;
    const urls = [];
    for (const m of html.matchAll(/<meta[^>]+(?:name|property)=["']og:video(?::secure_url)?["'][^>]+content=["']([^"']+)["']/gi)) {
        const u = absolute(m[1], base);
        if (u)
            urls.push(u);
    }
    for (const m of html.matchAll(/"masterUrl"\s*:\s*"([^"]+)"/g)) {
        const u = absolute(m[1], base);
        if (u)
            urls.push(u);
    }
    const title = /<meta[^>]+(?:name|property)=["']og:title["'][^>]+content=["']([^"']+)["']/i.exec(html)?.[1] || '';
    const dedup = [...new Set(urls)];
    if (!dedup.length)
        throw new Error('未能从小红书链接中提取到公开视频流');
    return { platform: 'xiaohongshu', urls: dedup, title: cleanText(title), author: '', durationSec: 0 };
}
async function publicDouyinVideo(url, opts) {
    if (!/(?:^|\.)(?:douyin\.com|iesdouyin\.com)$/i.test(url.hostname))
        return null;
    let targetUrl = url.href;
    let videoId = /\/video\/(\d{10,24})/.exec(targetUrl)?.[1] || /[?&]modal_id=(\d{10,24})/.exec(targetUrl)?.[1];
    if (!videoId) {
        const res = await ssrfSafeRequest(targetUrl, { ...opts, maxBytes: 512 * 1024 });
        targetUrl = res.finalUrl || targetUrl;
        videoId = /\/video\/(\d{10,24})/.exec(targetUrl)?.[1] || /[?&]modal_id=(\d{10,24})/.exec(targetUrl)?.[1];
    }
    if (!videoId)
        throw new Error('未能从抖音链接中识别出视频作品 ID');
    const shareRes = await ssrfSafeRequest('https://www.iesdouyin.com/share/video/' + videoId + '/', {
        ...opts,
        maxBytes: 2 * 1024 * 1024,
    });
    if (shareRes.statusCode !== 200)
        throw new Error('抖音公开分享页不可用 (HTTP ' + shareRes.statusCode + ')');
    const html = shareRes.buffer.toString('utf8');
    const rawJson = /window\._ROUTER_DATA\s*=\s*(\{[\s\S]*?\})\s*<\/script>/i.exec(html)?.[1];
    const urls = [];
    let title = '';
    let author = '';
    if (rawJson) {
        const parsed = JSON.parse(rawJson);
        for (const val of Object.values(parsed?.loaderData || {})) {
            const item = val?.videoInfoRes?.item_list?.[0];
            if (!item)
                continue;
            title = cleanText(String(item.desc || ''));
            author = String(item.author?.nickname || '').trim();
            for (const rawU of item.video?.play_addr?.url_list || []) {
                if (typeof rawU !== 'string')
                    continue;
                const noWm = absolute(rawU.replace('/playwm/', '/play/'), shareRes.finalUrl || url.href);
                if (noWm)
                    urls.push(noWm);
            }
        }
    }
    const dedup = [...new Set(urls)];
    if (!dedup.length)
        throw new Error('未能从抖音分享页提取到公开 MP4 视频地址');
    return { platform: 'douyin', urls: dedup, title, author, durationSec: 0 };
}
async function publicTwitterVideo(url, opts) {
    if (!/(?:^|\.)(?:x\.com|twitter\.com|fxtwitter\.com|vxtwitter\.com)$/i.test(url.hostname))
        return null;
    const statusId = /\/status\/(\d{10,25})/.exec(url.pathname)?.[1];
    if (!statusId)
        return null;
    const res = await ssrfSafeRequest('https://api.fxtwitter.com/status/' + statusId, {
        ...opts,
        maxBytes: 2 * 1024 * 1024,
    });
    if (res.statusCode !== 200)
        throw new Error('X/Twitter 公开视频接口不可用 (HTTP ' + res.statusCode + ')');
    const payload = JSON.parse(res.buffer.toString('utf8'));
    const tweet = payload?.tweet;
    const videos = tweet?.media?.videos || [];
    const urls = [];
    for (const v of videos) {
        if (Array.isArray(v.variants)) {
            const mp4s = v.variants
                .filter((x) => typeof x.url === 'string' && String(x.content_type || '').includes('mp4'))
                .sort((a, b) => (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0));
            for (const item of mp4s) {
                const u = absolute(item.url, 'https://x.com/');
                if (u)
                    urls.push(u);
            }
        }
        if (typeof v.url === 'string') {
            const u = absolute(v.url, 'https://x.com/');
            if (u)
                urls.push(u);
        }
    }
    const dedup = [...new Set(urls)];
    if (!dedup.length)
        throw new Error('该推文不包含可提取的公开视频');
    return {
        platform: 'twitter',
        urls: dedup,
        title: cleanText(String(tweet?.text || '')),
        author: String(tweet?.author?.name || tweet?.author?.screen_name || '').trim(),
        durationSec: Number(videos[0]?.duration) || 0,
    };
}
async function fetchMedia(url, page, opts, maxBytes, maxSec) {
    const download = async (target) => {
        const reply = await ssrfSafeRequest(target, { ...opts, maxBytes, timeoutMs: 60_000 });
        if (reply.statusCode < 200 || reply.statusCode >= 300)
            throw new Error('视频流返回非视频内容 (HTTP ' + reply.statusCode + ')');
        return reply;
    };
    let descriptor = opts.resolver
        ? await opts.resolver(new URL(url), page)
        : ((await publicWeiboVideo(url, opts)) ??
            (await publicBiliVideo(url, page, opts)) ??
            (await publicXiaohongshuVideo(url, opts)) ??
            (await publicDouyinVideo(url, opts)) ??
            (await publicTwitterVideo(url, opts)));
    const seen = new Set();
    if (!descriptor) {
        const first = await download(url.href);
        if (sniffVideoContainer(first.buffer)) {
            return {
                buffer: first.buffer,
                metadata: { platform: 'direct', title: '', author: '', durationSec: 0 },
            };
        }
        seen.add(url.href);
        seen.add(first.finalUrl);
        descriptor = parsePublicMediaHtml(first.buffer.toString('utf8', 0, Math.min(12 * 1024 * 1024, first.buffer.length)), first.finalUrl);
    }
    if (!descriptor)
        throw new Error('未能从该链接提取到有效视频流（站点可能需要登录或不含公开 MP4 视频）');
    const metadata = {
        platform: descriptor.platform || 'web',
        title: descriptor.title || '',
        author: descriptor.author || '',
        durationSec: Number(descriptor.durationSec) || 0,
    };
    checkDuration(metadata, maxSec);
    let lastError;
    for (const candidate of descriptor.urls) {
        const target = absolute(candidate, url.href);
        if (!target || seen.has(target))
            continue;
        seen.add(target);
        try {
            const media = await download(target);
            if (sniffVideoContainer(media.buffer))
                return { buffer: media.buffer, metadata };
            lastError = new Error('视频流返回非视频内容 (HTTP ' + media.statusCode + ')');
        }
        catch (error) {
            if (isSsrfBlockedError(error) || opts.signal?.aborted)
                throw error;
            lastError = error;
        }
    }
    throw lastError ?? new Error('未能从该链接提取到有效视频流');
}
export async function extractPublicVideo(input, opts = {}) {
    const raw = extractFirstVideoCandidateUrl(input) || String(input ?? '').trim();
    if (!raw)
        throw new Error('未提供有效的 http(s) 视频链接');
    const limit = opts.maxVideoBytes ?? DEFAULT_MAX_EXTRACT_VIDEO_BYTES;
    if (!Number.isSafeInteger(limit) || limit <= 0)
        throw new RangeError('maxVideoBytes 必须为正整数');
    const maxSec = Math.max(0, Math.round(Number(opts.maxDurationSec) || 0));
    opts.signal?.throwIfAborted();
    const { url } = await validatePublicTargetUrl(raw, opts);
    const page = Math.max(1, Math.round(Number(opts.page) > 0 ? Number(opts.page) : Number(url.searchParams.get('p')) || 1));
    const seed = url.href + (page > 1 ? '#p=' + page : '');
    const dir = cacheDirectory(opts.stateDir || '');
    const prefix = path.join(dir, 'ext_' + createHash('sha256').update(seed).digest('hex').slice(0, 20));
    return serialize(prefix, async () => {
        opts.signal?.throwIfAborted();
        pruneExtractedVideoCache(dir);
        const hit = readCache(prefix, url.href, limit, maxSec);
        if (hit)
            return hit;
        const { buffer, metadata } = await fetchMedia(url, page, opts, limit, maxSec);
        return writeCache(prefix, url.href, buffer, metadata, opts, limit, maxSec);
    });
}
const PLATFORM_HOST = /(?:^|\.)(?:weibo\.com|weibo\.cn|t\.cn|sinaurl\.cn|xiaohongshu\.com|xhslink\.com|douyin\.com|iesdouyin\.com|bilibili\.com|b23\.tv|bili2233\.cn|x\.com|twitter\.com|fxtwitter\.com|vxtwitter\.com)$/i;
/** Decide once before requesting bytes. A failed public request never retries through another implementation. */
export async function extractVideoFromSocialUrl(input, opts = {}) {
    const lookupFn = typeof opts.lookupFn === 'function' ? opts.lookupFn : undefined;
    const candidate = extractFirstVideoCandidateUrl(input) || String(input ?? '').trim();
    if (!opts.resolver &&
        URL.canParse(candidate) &&
        PLATFORM_HOST.test(new URL(candidate).hostname) &&
        fs.statSync(new URL('../social-video-extractor.js', import.meta.url), { throwIfNoEntry: false })?.isFile()) {
        const legacy = await import('../social-video-extractor.js');
        if (legacy.extractVideoFromSocialUrl !== extractPublicVideo)
            return legacy.extractVideoFromSocialUrl(input, { ...opts, lookupFn });
    }
    return extractPublicVideo(input, { ...opts, lookupFn });
}
