import { execFile } from 'node:child_process';
import { getImageDimensions } from './v5/media-formats.js';
import { formatDetection, GoogleWebDetectionError, imageExtension, readSearchJson, validateSearchImage } from './google-web-detection.js';
import { validateVisionDecodeBudget } from './media/compact-preview-and-budget.js';
import { requestHttpsOnce } from './system-proxy.js';
import { normalizeFfmpegPathInput } from './v5/voice-ffmpeg.js';
const UPLOAD = 'https://serpapi.com/image';
const SEARCH = 'https://serpapi.com/search.json';
const MAX_FILE = 500_000;
// No file paths or network protocols in FFmpeg input. Never hand the child
// credentials from the bot's environment, or enable FFREPORT via inheritance.
function jpegFrame(bin, buffer, decoder, edge, quality, signal) {
    const env = {};
    for (const k of ['PATH', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'TMPDIR']) {
        if (process.env[k])
            env[k] = process.env[k];
    }
    return new Promise((resolve, reject) => {
        const child = execFile(bin, [
            '-v', 'error', '-nostdin', '-protocol_whitelist', 'pipe', '-f', decoder,
            '-threads', '1', '-max_pixels', '16000000', '-i', 'pipe:0',
            '-map', '0:v:0', '-map_metadata', '-1', '-frames:v', '1', '-filter_threads', '1',
            '-vf', 'scale=min(iw\\,' + edge + '):min(ih\\,' + edge + '):force_original_aspect_ratio=decrease',
            '-pix_fmt', 'yuvj420p', '-c:v', 'mjpeg', '-q:v', String(quality), '-threads', '1',
            '-f', 'image2pipe', 'pipe:1',
        ], { encoding: 'buffer', env, signal, windowsHide: true, timeout: 2500, killSignal: 'SIGKILL',
            maxBuffer: MAX_FILE }, (err, bytes) => {
            if (String(err?.code) === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER')
                return resolve(null);
            if (err || !bytes?.length || bytes.length > MAX_FILE || bytes[0] !== 255 || bytes[1] !== 216
                || bytes.at(-2) !== 255 || bytes.at(-1) !== 217)
                return reject(new Error());
            resolve(bytes);
        });
        child.stdin?.on('error', () => reject(new Error('image pipe closed')));
        child.stdin?.end(buffer);
    });
}
async function prepareFile(buffer, ffmpegPath, signal) {
    const type = 'image/' + imageExtension(buffer);
    if (buffer.length <= MAX_FILE && type !== 'image/gif')
        return new Blob([new Uint8Array(buffer)], { type });
    const { width, height } = getImageDimensions(buffer) || {};
    if (!width || !height || Math.max(width, height) > 8192 ||
        !validateVisionDecodeBudget({ width, height, byteLength: buffer.length }).ok)
        throw new Error();
    const formats = {
        'image/png': 'png_pipe', 'image/jpeg': 'jpeg_pipe', 'image/webp': 'webp_pipe', 'image/gif': 'gif_pipe',
    };
    const decoder = formats[type];
    if (!decoder)
        throw Error();
    const bin = normalizeFfmpegPathInput(ffmpegPath || process.env.FFMPEG_PATH) || 'ffmpeg';
    let jpeg = await jpegFrame(bin, buffer, decoder, 1024, 5, signal);
    if (!jpeg && !signal.aborted)
        jpeg = await jpegFrame(bin, buffer, decoder, 600, 9, signal);
    if (!jpeg)
        throw new Error();
    return new Blob([new Uint8Array(jpeg)], { type: 'image/jpeg' });
}
async function readJson(response, signal, limit) {
    const data = await readSearchJson(response, signal, limit);
    if (!data || typeof data !== 'object' || Array.isArray(data) || data.error)
        throw Error();
    return data;
}
function formatMatches(data, key, imageId, maxResults) {
    const blocked = (raw) => {
        const value = raw;
        if (typeof value !== 'string' || value.length > 512)
            return true;
        let decoded = value;
        for (let i = 0; i < 3; i++) {
            if (decoded.includes(key) || decoded.includes(imageId) || /(?:api_key|image_id|vsrid)\s*=/i.test(decoded))
                return true;
            if (!/%[0-9a-f]{2}/i.test(decoded))
                break;
            try {
                decoded = decodeURIComponent(decoded);
            }
            catch {
                return true;
            }
        }
        return false;
    };
    const pagesWithMatchingImages = [];
    for (const group of [data.exact_matches, data.visual_matches]) {
        if (!Array.isArray(group))
            continue;
        for (const row of group.slice(0, 20)) {
            // Use only publisher pages. Ignore thumbnails, SerpApi archive links,
            // follow-up queries, metadata and every URL from the upload response.
            if (blocked(row?.link))
                continue;
            let host;
            try {
                host = new URL(row.link).hostname.replace(/\.$/, '');
            }
            catch {
                continue;
            }
            if (/(^|\.)(?:serpapi\.com|google\.[a-z.]+|gstatic\.com|googleusercontent\.com)$/i.test(host))
                continue;
            pagesWithMatchingImages.push({ url: row.link, pageTitle: blocked(row.title) ? '' : row.title });
        }
    }
    const count = Math.min(5, Math.max(1, Math.round(Number(maxResults) || 3)));
    const answer = formatDetection({ pagesWithMatchingImages }, key, count, 'Google Lens · SerpApi');
    return answer && !answer.includes(imageId) && !answer.includes(key) ? answer : null;
}
export async function searchSerpApiLens({ buffer, apiKey, current = () => true, fetchImpl = requestHttpsOnce, timeoutMs = 15000, signal: caller, maxResults, ffmpegPath, reserve, }) {
    const key = typeof apiKey === 'string' ? apiKey.trim() : '';
    if (!/^[\x21-\x7e]{1,256}$/.test(key))
        throw new GoogleWebDetectionError('请管理员先配置 SerpApi 密钥。');
    validateSearchImage(buffer);
    const controller = new AbortController();
    const signal = caller ? AbortSignal.any([caller, controller.signal]) : controller.signal;
    const live = () => !signal.aborted && current() === true;
    let timer;
    const deadline = new Promise((_, reject) => {
        timer = setTimeout(() => {
            controller.abort();
            reject(new Error());
        }, Math.min(30000, Math.max(1, Number(timeoutMs) || 15000)));
    });
    let failure = '图片压缩失败，请检查 FFmpeg 或改发不超过 500 KB 的 JPEG、PNG 或 WebP 图片。';
    const run = async () => {
        if (!live())
            return null;
        const file = await prepareFile(buffer, ffmpegPath, signal);
        const body = new FormData();
        body.set('image', file, 'image.' + file.type.slice(6));
        body.set('api_key', key);
        if (!live())
            return null;
        // Reserve once for the pair, after local preparation and before sending any bytes.
        failure = 'SerpApi 搜图额度已用完或无法保存用量记录，未上传图片。';
        if (await reserve?.() !== true)
            throw new Error();
        if (!live())
            return null;
        failure = 'SerpApi 图片上传失败，请检查网络、密钥或图片格式。';
        const upload = await fetchImpl(UPLOAD, { method: 'POST', redirect: 'error', signal, body });
        const { image_id: imageId } = await readJson(upload, signal, 64 * 1024);
        if (typeof imageId !== 'string' || !/^[A-Za-z0-9_-]{1,512}={0,2}$/.test(imageId))
            throw new Error();
        // SerpApi's search endpoint uses credentials in the query. Keep the request
        // URL private and never let transport exceptions escape into logs or QQ.
        const params = new URLSearchParams({
            engine: 'google_lens', image_id: imageId, api_key: key, type: 'all', safe: 'active', hl: 'zh-cn',
        });
        if (!live())
            return null;
        failure = 'SerpApi 搜图失败，请检查网络、密钥或查询额度。';
        const response = await fetchImpl(SEARCH + '?' + params, { method: 'GET', redirect: 'error', signal });
        const data = await readJson(response, signal, 2 * 1024 * 1024);
        if (data.search_metadata?.status === 'Error')
            throw new Error();
        return live() ? formatMatches(data, key, imageId, maxResults) : null;
    };
    try {
        return await Promise.race([run(), deadline]);
    }
    catch {
        if (caller?.aborted || !current())
            return null;
        throw new GoogleWebDetectionError(signal.aborted ? 'SerpApi 搜图超时，请稍后再试。' : failure);
    }
    finally {
        clearTimeout(timer);
        controller.abort();
    }
}
