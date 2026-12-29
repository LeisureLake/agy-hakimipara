import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { isSsrfBlockedError, sniffVideoContainer } from './social-video-format.js';
import { ssrfSafeRequest, videoTooLarge } from './public-video-request.js';
function isPublic(video) {
    return !video.has_drm && !video.is_live && (!video.availability || video.availability === 'public');
}
function selectVideo(json, snapshot, page) {
    let result;
    try {
        result = JSON.parse(json);
    }
    catch {
        return null;
    }
    if (!result || !isPublic(result))
        return null;
    const item = result.entries?.[0] ?? result;
    if (!isPublic(item))
        return null;
    if (item.requested_formats?.length === 2)
        return publicPair(item.requested_formats);
    return singleFileFormat(item, snapshot, page);
}
function publicPair(formats) {
    const [video, audio] = formats;
    if (!video || !audio || !isPublic(video) || !isPublic(audio))
        return null;
    if (!video.url || !audio.url || video.acodec !== 'none' || audio.vcodec !== 'none')
        return null;
    return { video: [video.url], audio: [audio.url] };
}
function singleFileFormat(item, snapshot, page) {
    const formats = Array.isArray(item.formats) ? [...item.formats].reverse() : [];
    for (const media of [item, ...formats]) {
        if (!media?.url || !isPublic(media) || !URL.canParse(media.url))
            continue;
        if (media.acodec === 'none' || media.vcodec === 'none')
            continue;
        if (media.protocol && !['http', 'https'].includes(media.protocol))
            continue;
        const url = new URL(media.url);
        if (!['http:', 'https:'].includes(url.protocol))
            continue;
        if (url.origin !== new URL(snapshot).origin)
            return url.href;
        if (url.href !== snapshot)
            return new URL(url.pathname + url.search, page).href;
    }
    return null;
}
function parseWithLocalTool(snapshot, relay, cwd, signal) {
    // Only parse a previously validated document. The child cannot use its network
    // client to follow a playlist or redirect outside the one-document snapshot.
    const args = [
        '--ignore-config', '--no-plugin-dirs', '--no-cache-dir', '--no-exec', '--no-playlist',
        '--skip-download', '--flat-playlist', '--no-warnings', '--dump-single-json',
        '-f', 'bv[ext=mp4]+ba[ext=m4a]/b',
        '--use-extractors', 'generic', '--force-generic-extractor', '--proxy', relay,
        '--socket-timeout', '3', '--retries', '0', '--', snapshot,
    ];
    const env = { NO_PROXY: '', no_proxy: '' };
    for (const name of ['PATH', 'SystemRoot', 'WINDIR', 'PATHEXT', 'TMPDIR', 'TMP', 'TEMP'])
        if (process.env[name])
            env[name] = process.env[name];
    return new Promise((resolve, reject) => {
        execFile('yt-dlp', args, { env, cwd, signal, timeout: 15_000, windowsHide: true, maxBuffer: 2 * 1024 * 1024 }, (error, output) => {
            if (signal?.aborted)
                reject(signal.reason);
            else
                resolve(error ? '' : output);
        });
    });
}
// Loopback serves exactly one input document to a local, optional metadata
// extractor. No upstream forwarding, cookies, source URL or credentials.
export async function parseLocalVideoMetadata(html, page, cwd, signal) {
    const snapshot = 'http://video.invalid/' + randomUUID();
    const server = http.createServer((req, res) => {
        if (req.method !== 'GET' || req.url !== snapshot) {
            res.writeHead(403).end();
            return;
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', Connection: 'close' }).end(html);
    });
    server.on('connect', (_req, socket) => socket.destroy());
    try {
        await new Promise((resolve, reject) => {
            server.once('error', reject);
            server.listen(0, '127.0.0.1', resolve);
        });
        const endpoint = server.address();
        if (!endpoint || typeof endpoint === 'string')
            return null;
        const relay = 'http://127.0.0.1:' + endpoint.port;
        const json = await parseWithLocalTool(snapshot, relay, cwd, signal);
        return json ? selectVideo(json, snapshot, page) : null;
    }
    finally {
        server.close();
        server.closeAllConnections();
    }
}
async function readProvidedVideo(file, limit) {
    const info = await fs.lstat(file).catch((error) => {
        if (error.code !== 'ENOENT')
            throw error;
        return null;
    });
    if (!info?.isFile() || info.nlink !== 1)
        return null;
    if (info.size > limit)
        throw videoTooLarge(limit);
    return fs.readFile(file);
}
function streamCandidates(track) {
    const backups = track.backup_url ?? track.backupUrl;
    return [track.url ?? track.baseUrl ?? track.base_url, ...(Array.isArray(backups) ? backups : [])]
        .filter((url) => typeof url === 'string' && /^https?:\/\//i.test(url)).slice(0, 3);
}
function selectTrack(tracks = []) {
    const track = tracks.filter(t => !t.is_drm && !t.has_drm && streamCandidates(t).length)
        .sort((a, b) => Number(a.bandwidth) - Number(b.bandwidth))[0];
    return track ? streamCandidates(track) : [];
}
function wholeTrack(reply, expected) {
    const length = Number(reply.headers['content-length'] ?? reply.headers['Content-Length']);
    if (reply.statusCode !== 200 || !sniffVideoContainer(reply.buffer))
        return false;
    if (expected > 0 && reply.buffer.length !== expected)
        return false;
    return !length || Boolean(reply.headers['content-encoding']) || length === reply.buffer.length;
}
async function publicTrack(urls, limit, opts, expected = 0) {
    if (limit < 1 || expected > limit)
        throw videoTooLarge(limit);
    for (const url of urls) {
        opts.signal?.throwIfAborted();
        const reply = await ssrfSafeRequest(url, { ...opts, maxBytes: limit, timeoutMs: 25_000 }).catch(error => {
            if (opts.signal?.aborted || isSsrfBlockedError(error) || error.code === 'VIDEO_TOO_LARGE')
                throw error;
            return null;
        });
        if (!reply)
            continue;
        if ([401, 403, 451].includes(reply.statusCode))
            throw new Error('公开媒体访问受限');
        if (wholeTrack(reply, expected))
            return reply.buffer;
    }
    return null;
}
async function muxPublicTracks(tracks, cacheDir, limit, opts) {
    if (!tracks.video.length || !tracks.audio.length)
        return null;
    const { resolveFfmpeg } = await import('../voice-core.js');
    const bin = resolveFfmpeg({ ffmpegPath: opts.ffmpegPath || process.env.FFMPEG_PATH || null });
    if (!bin)
        return null;
    const video = await publicTrack(tracks.video, limit, opts);
    if (!video)
        return null;
    const audio = await publicTrack(tracks.audio, limit - video.length, opts);
    if (!audio)
        return null;
    const dir = await fs.mkdtemp(path.join(cacheDir, 'dash-'));
    try {
        await fs.writeFile(path.join(dir, 'video.mp4'), video);
        await fs.writeFile(path.join(dir, 'audio.m4a'), audio);
        const input = (file) => ['-protocol_whitelist', 'file', '-f', 'mov', '-i', file];
        const args = ['-nostdin', '-loglevel', 'error', ...input('video.mp4'), ...input('audio.m4a'),
            '-map', '0:v:0', '-map', '1:a:0', '-c', 'copy', '-movflags', '+faststart', 'output.mp4'];
        await new Promise((resolve, reject) => {
            execFile(bin, args, { cwd: dir, signal: opts.signal, timeout: 25_000, windowsHide: true, killSignal: 'SIGKILL' }, error => error ? reject(Error('公开 DASH 音视频合并失败')) : resolve());
        });
        opts.signal?.throwIfAborted();
        return await readProvidedVideo(path.join(dir, 'output.mp4'), limit);
    }
    finally {
        await fs.rm(dir, { recursive: true, force: true, maxRetries: 3 });
    }
}
function singleStream(stream) {
    const media = stream.durl?.length === 1 ? stream.durl[0] : undefined;
    if (media?.has_drm || media?.is_drm)
        throw new Error('未提供可用的公开媒体');
    return media;
}
// Anonymous playback only. Retry once at a lower progressive quality and then
// request separate public DASH tracks. Never pass a remote URL to FFmpeg.
export async function publicPlayback(read, cacheDir, limit, opts) {
    const seen = new Set();
    for (const params of ['', '&qn=16&fnval=1&platform=html5', '&qn=32&fnval=16']) {
        opts.signal?.throwIfAborted();
        const stream = await read(params);
        if (!stream || stream.is_drm || stream.is_preview || stream.is_pay)
            throw new Error('该视频未提供可用的公开媒体');
        const media = singleStream(stream);
        if (media) {
            const urls = streamCandidates(media).filter(url => !seen.has(url));
            urls.forEach(url => seen.add(url));
            const buffer = await publicTrack(urls, limit, opts, Number(media.size));
            if (buffer)
                return buffer;
        }
        if (stream.dash) {
            const tracks = { video: selectTrack(stream.dash.video), audio: selectTrack(stream.dash.audio) };
            const merged = await muxPublicTracks(tracks, cacheDir, limit, opts);
            if (merged)
                return merged;
            break;
        }
    }
    throw new Error('未能拉取完整公开媒体流');
}
function eligible(html, page) {
    if (!html.trim() || !/<(?:html|head|body|title|video|script|div|meta|!doctype)\b/i.test(html))
        return false;
    if (/(?:^|[./])(?:login|accounts?|passport|signin)(?:[./?]|$)/i.test(page))
        return false;
    if (/type\s*=\s*["']password|login_required|login required|requires? login|access denied|private video|members only|请先登录|仅自己可见|付费观看/i.test(html))
        return false;
    return !/["'](?:is_drm|has_drm|is_pay|is_private|requires_login)["']\s*:\s*(?:true|1)/i.test(html);
}
export async function publicVideoFallback(html, original, page, cacheDir, opts, limit, maxSec) {
    const hook = opts.ytDlpFallbackFn;
    if (opts.allowYtDlpFallback === false || (!hook && opts.fetchFn) || !eligible(html, page))
        return null;
    opts.signal?.throwIfAborted();
    const dir = await fs.mkdtemp(path.join(cacheDir, 'fallback-'));
    try {
        let buffer;
        if (hook) {
            const file = path.join(dir, 'video.mp4');
            if (!await hook(original, file, limit, maxSec))
                return null;
            opts.signal?.throwIfAborted();
            buffer = await readProvidedVideo(file, limit);
        }
        else {
            const target = await parseLocalVideoMetadata(html, page, dir, opts.signal);
            if (!target)
                return null;
            buffer = typeof target === 'string'
                ? await publicTrack([target], limit, opts)
                : await muxPublicTracks(target, cacheDir, limit, opts);
        }
        if (!buffer || !sniffVideoContainer(buffer))
            return null;
        return { buffer, metadata: { platform: 'yt-dlp', title: '', author: '', durationSec: 0 } };
    }
    finally {
        await fs.rm(dir, { recursive: true, force: true, maxRetries: 3 });
    }
}
