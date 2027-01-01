import { execFile } from 'node:child_process';
import { createLensPool } from './google-lens.js';
import { GoogleWebDetectionError, searchGoogleWeb, validateSearchImage } from './google-web-detection.js';
import { searchTraceMoe, searchSauceNao } from './reverse-image-specialists.js';
import { searchSerpApiLens } from './serpapi-lens.js';
import { requestHttpsOnce } from './system-proxy.js';
import { getImageDimensions } from './v5/media-formats.js';
import { validateVisionDecodeBudget } from './media/compact-preview-and-budget.js';
import { normalizeFfmpegPathInput } from './v5/voice-ffmpeg.js';
// Never choose a specialist by aspect ratio alone.
export function classifyDrawing(pixels, width, height) {
    const side = 96;
    if (pixels?.length !== side * side * 3)
        return '通用';
    let flat = 0, edges = 0, colored = 0;
    const colors = new Set();
    for (let i = 0; i < pixels.length; i += 3) {
        const r = pixels[i], g = pixels[i + 1], b = pixels[i + 2];
        colors.add((r >> 5) * 64 + (g >> 5) * 8 + (b >> 5));
        if (Math.max(r, g, b) - Math.min(r, g, b) > 32)
            colored++;
        if (i % (side * 3) === 0)
            continue;
        const delta = Math.max(Math.abs(r - pixels[i - 3]), Math.abs(g - pixels[i - 2]), Math.abs(b - pixels[i - 1]));
        if (delta <= 3)
            flat++;
        if (delta >= 48)
            edges++;
    }
    const n = side * side;
    if (flat < n * 0.38 || edges < n * 0.035 || colored < n * 0.12 || colors.size < 10)
        return '通用';
    const ratio = width / height;
    if (Math.abs(ratio - 16 / 9) < 0.055 || Math.abs(ratio - 4 / 3) < 0.035)
        return '动漫';
    return ratio < 1.25 ? '插画' : '通用';
}
const decoders = new Map([[137, 'png_pipe'], [255, 'jpeg_pipe'], [82, 'webp_pipe']]);
export async function classifySearchImage(buffer, ffmpegPath) {
    const dimensions = getImageDimensions(buffer);
    const decoder = decoders.get(buffer[0]);
    if (!decoder || !dimensions)
        return '通用';
    const { width, height } = dimensions;
    if (Math.min(width, height) < 160 || Math.max(width, height) > 8192
        || !validateVisionDecodeBudget({ width, height, byteLength: buffer.length }).ok)
        return '通用';
    // Configured binary or PATH, never synchronous drive discovery on incoming messages.
    const bin = normalizeFfmpegPathInput(ffmpegPath || process.env.FFMPEG_PATH) || 'ffmpeg';
    try {
        return await new Promise(resolve => {
            const child = execFile(bin, [
                '-v', 'error', '-nostdin', '-protocol_whitelist', 'pipe', '-f', decoder,
                '-threads', '1', '-max_pixels', '16000000', '-i', 'pipe:0',
                '-frames:v', '1', '-filter_threads', '1', '-vf', 'scale=96:96:flags=neighbor',
                '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1',
            ], { encoding: 'buffer', windowsHide: true, timeout: 1200, maxBuffer: 32768 }, (err, data) => {
                resolve(err ? '通用' : classifyDrawing(data, width, height));
            });
            child.stdin?.on('error', () => resolve('通用'));
            child.stdin?.end(buffer);
        });
    }
    catch {
        return '通用';
    }
}
export function specialistAllowed(settings, kind) {
    if (!settings.smartRouting || !settings.enabled || !settings.allowPublicUpload)
        return false;
    return (kind === '动漫' && settings.traceMoeEnabled)
        || (kind === '插画' && settings.sauceNaoEnabled && !!settings.sauceApiKey);
}
function permitted({ settings, current }) {
    return settings.enabled && settings.allowPublicUpload && current()
        && (settings.engine === 'lens' || settings.engine === 'google_vision');
}
function shouldClassify(settings, hint) {
    return hint !== '通用' && (specialistAllowed(settings, '动漫') || specialistAllowed(settings, '插画'));
}
async function authorized({ current, refreshAccess }) {
    if (refreshAccess && !(await refreshAccess()))
        return false;
    return current();
}
function transport(req) {
    return (url, init) => requestHttpsOnce(url, init, req.current);
}
function useSerp({ settings, hint }) {
    return hint !== '通用' && settings.serpApiFallback && !!settings.serpApiKey && !settings.visionFallback;
}
export function createSearchScheduler({ now = Date.now, lensPool = createLensPool(), lens, search = searchGoogleWeb, trace = searchTraceMoe, serp = searchSerpApiLens, sauce = searchSauceNao, classify = classifySearchImage, } = {}) {
    let cooldownUntil = 0;
    let traceBusy = false;
    function warm(settings) {
        if (!lens && settings.enabled && settings.allowPublicUpload && settings.engine === 'lens'
            && settings.prewarmEnabled && now() >= cooldownUntil)
            void lensPool.prewarm();
    }
    async function specialist(req) {
        const { buffer, hint, settings, current, ffmpegPath } = req;
        const kind = hint || await classify(buffer, ffmpegPath);
        if (!specialistAllowed(settings, kind) || !(await authorized(req)))
            return null;
        if (kind === '动漫' && traceBusy)
            return null;
        // Run only one specialist; never pass another provider's key.
        const opts = { buffer, maxResults: settings.maxResultsPerEngine, current, timeoutMs: 5000, fetchImpl: transport(req), signal: req.signal, cutBorders: true };
        if (kind === '动漫')
            traceBusy = true;
        try {
            if (kind === '动漫')
                return await trace(opts);
            const { sauceApiKey: apiKey } = settings;
            return await sauce({ ...opts, apiKey });
        }
        catch {
            return null;
        }
        finally {
            if (kind === '动漫')
                traceBusy = false;
        }
    }
    async function lookupLens(req) {
        const { buffer, current, settings } = req;
        try {
            if (now() < cooldownUntil)
                throw new GoogleWebDetectionError('Google Lens 需要验证，已暂停两分钟，请稍后再试。');
            const args = { buffer, maxResults: settings.maxResultsPerEngine, current };
            const hit = await (lens ? lens(args) : lensPool.search(args));
            if (current())
                warm(settings);
            return hit;
        }
        catch (err) {
            if (err?.code === 'LENS_VERIFICATION')
                cooldownUntil = now() + 120000;
            if (!useSerp(req) && (!settings.visionFallback || !settings.apiKey))
                throw err;
            return null;
        }
    }
    async function google(req) {
        const { settings, buffer, current, signal, reserve, ffmpegPath } = req;
        const { engine, visionFallback, apiKey, maxResultsPerEngine: maxResults } = settings;
        const fetchImpl = transport(req);
        if (engine === 'lens') {
            const hit = await lookupLens(req);
            if (hit || !(visionFallback || useSerp(req)))
                return hit;
            if (!(await authorized(req)))
                return null;
            if (useSerp(req)) {
                const { serpApiKey: apiKey } = settings;
                return serp({ buffer, current, maxResults, fetchImpl, signal, reserve, ffmpegPath, apiKey });
            }
        }
        if (!apiKey || !current())
            return null;
        return search({
            buffer, apiKey, maxResults, fetchImpl, signal,
            source: engine === 'lens' ? '备用搜图 · Google Cloud Vision' : 'Google Cloud Vision',
        });
    }
    async function run(req) {
        const { settings, buffer, hint } = req;
        const { engine } = settings;
        if (!permitted(req))
            return null;
        const smart = shouldClassify(settings, hint);
        if (engine === 'lens' || smart)
            validateSearchImage(buffer);
        if (smart) {
            const hit = await specialist(req);
            if (hit)
                return hit;
            if (!(await authorized(req)))
                return null;
        }
        return google(req);
    }
    return { run, warm, close: () => lensPool.close() };
}
