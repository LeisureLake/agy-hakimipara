import { createLensPool } from './google-lens.js';
import { GoogleWebDetectionError, searchGoogleWeb, validateSearchImage } from './google-web-detection.js';
import { searchTraceMoe, searchSauceNao } from './reverse-image-specialists.js';
import { searchSerpApiLens } from './serpapi-lens.js';
import { proxyAwareFetch } from './system-proxy.js';
import { execFile } from 'node:child_process';
import { getImageDimensions } from './bridge/media-pipeline.js';
import { validateVisionDecodeBudget } from './media/compact-preview-and-budget.js';
import { resolveFfmpeg } from './voice-core.js';

// A cheap local hint, not an identification. Only run when the operator has
// enabled a specialist. Look for broad, flat areas separated by sharp edges.
// Do not route on aspect ratio alone (many camera photos are also 16:9).
export function classifyDrawing(pixels, width, height) {
  const side = 96;
  if (pixels?.length !== side * side * 3) return '通用';
  let flat = 0, edges = 0, colored = 0;
  const colors = new Set();
  for (let i = 0; i < pixels.length; i += 3) {
    const r = pixels[i], g = pixels[i + 1], b = pixels[i + 2];
    colors.add((r >> 5) * 64 + (g >> 5) * 8 + (b >> 5));
    if (Math.max(r, g, b) - Math.min(r, g, b) > 32) colored++;
    if (i % (side * 3) === 0) continue;
    const delta = Math.max(Math.abs(r - pixels[i - 3]), Math.abs(g - pixels[i - 2]), Math.abs(b - pixels[i - 1]));
    if (delta <= 3) flat++;
    if (delta >= 48) edges++;
  }
  const n = side * side;
  if (flat < n * 0.38 || edges < n * 0.035 || colored < n * 0.12 || colors.size < 10) return '通用';
  const ratio = width / height;
  if (Math.abs(ratio - 16 / 9) < 0.055 || Math.abs(ratio - 4 / 3) < 0.035) return '动漫';
  return ratio < 1.25 ? '插画' : '通用';
}

export async function classifySearchImage(buffer, ffmpegPath) {
  const { width, height } = getImageDimensions(buffer) || {};
  if (!width || !height || Math.min(width, height) < 160 || Math.max(width, height) > 8192
      || !validateVisionDecodeBudget({ width, height, byteLength: buffer.length }).ok) return '通用';
  // Only still image decoders and pipes. No user filenames, disk or network.
  const decoder = { 137: 'png_pipe', 255: 'jpeg_pipe', 82: 'webp_pipe' }[buffer[0]];
  if (!decoder) return '通用';
  try {
    const bin = resolveFfmpeg({ ffmpegPath, includeDriveScan: false });
    return await new Promise(resolve => {
      const child = execFile(bin, [
        '-v', 'error', '-nostdin', '-protocol_whitelist', 'pipe', '-f', decoder,
        '-threads', '1', '-max_pixels', '16000000', '-i', 'pipe:0',
        '-frames:v', '1', '-filter_threads', '1', '-vf', 'scale=96:96:flags=neighbor',
        '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1',
      ], { encoding: 'buffer', windowsHide: true, timeout: 1200, maxBuffer: 32768 }, (err, data) => {
        resolve(err ? '通用' : classifyDrawing(data, width, height));
      });
      child.stdin.on('error', () => {}); // The decoder may reject a malformed file early.
      child.stdin.end(buffer);
    });
  } catch { return '通用'; }
}

export function specialistAllowed(settings, kind) {
  if (!settings.smartRouting || !settings.enabled || !settings.allowPublicUpload) return false;
  return (kind === '动漫' && settings.traceMoeEnabled)
    || (kind === '插画' && settings.sauceNaoEnabled && !!settings.sauceApiKey);
}

// Do not replay image uploads or billed searches after ambiguous transport errors.
// The permission check also runs inside the proxy after asynchronous setup.
export function imageSearchTransport(current, signal, transport = proxyAwareFetch) {
  return (url, init) => {
    if (!current()) throw new DOMException('Cancelled', 'AbortError');
    const combined = signal && init.signal ? AbortSignal.any([signal, init.signal]) : signal || init.signal;
    return transport(url, { ...init, signal: combined }, {
      fallbackDirect: false, retryTransient: false, beforeSend: current,
    });
  };
}

export function createSearchScheduler({
  now = Date.now, lensPool = createLensPool(), lens, search = searchGoogleWeb,
  trace = searchTraceMoe, sauce = searchSauceNao, classify = classifySearchImage, serp = searchSerpApiLens,
} = {}) {
  let cooldownUntil = 0;
  let traceBusy = false;
  function warm(settings) {
    if (!lens && settings.enabled && settings.allowPublicUpload && settings.engine === 'lens'
        && settings.prewarmEnabled && now() >= cooldownUntil) void lensPool.prewarm();
  }

  async function run({ settings, buffer, hint, current, ffmpegPath, signal, reserve }) {
    const fetchImpl = imageSearchTransport(current, signal);
    const { engine, visionFallback, apiKey, sauceApiKey, serpApiKey, maxResultsPerEngine: maxResults } = settings;
    const useSpecialist = hint !== '通用' && (specialistAllowed(settings, '动漫') || specialistAllowed(settings, '插画'));
    if (engine === 'lens' || useSpecialist) validateSearchImage(buffer);
    if (useSpecialist) {
      const kind = hint || await classify(buffer, ffmpegPath);
      if (!current()) return null;
      if (specialistAllowed(settings, kind) && !(kind === '动漫' && traceBusy)) {
        // Never race multiple uploads. Send each specialist only its own key.
        const options = { buffer, maxResults, current, timeoutMs: 5000, fetchImpl };
        if (kind === '动漫') traceBusy = true;
        try {
          const hit = kind === '动漫' ? await trace(options)
            : await sauce({ ...options, apiKey: sauceApiKey });
          if (hit) return hit;
        } catch {
          // Low-confidence, busy or unavailable specialists use the agreed primary.
        } finally {
          if (kind === '动漫') traceBusy = false;
        }
      }
    }
    if (!current()) return null;
    if (engine === 'lens') {
      const useSerp = hint !== '通用' && settings.serpApiFallback && serpApiKey && !visionFallback;
      try {
        if (now() < cooldownUntil) throw new GoogleWebDetectionError('Google Lens 需要验证，已暂停两分钟，请稍后再试。');
        const args = { buffer, maxResults, current };
        const hit = await (lens ? lens(args) : lensPool.search(args));
        if (current()) warm(settings);
        if (hit) return hit;
      } catch (err) {
        if (err?.code === 'LENS_VERIFICATION') cooldownUntil = now() + 120000;
        if (!useSerp && (!visionFallback || !apiKey)) throw err;
      }
      if (!current()) return null;
      if (useSerp) {
        return serp({ buffer, maxResults, current, ffmpegPath, reserve, fetchImpl, apiKey: serpApiKey });
      }
      if (!visionFallback || !apiKey) return null;
    }
    if (!current()) return null;
    return search({
      buffer, apiKey, maxResults, fetchImpl,
      source: engine === 'lens' ? '备用搜图 · Google Cloud Vision' : 'Google Cloud Vision',
    });
  }
  return { run, warm, close: () => lensPool.close() };
}
