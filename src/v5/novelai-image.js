import { randomInt } from 'node:crypto';
import { crc32 } from 'node:zlib';
import { requestHttpsOnce } from '../system-proxy.js';
import { readSearchJson } from '../google-web-detection.js';
import { shrinkPngInPureNode } from './image-decode.js';
import { NovelError, shapes } from './novelai-settings.js';

const endpoint = 'https://image.novelai.net/ai/generate-image';
const maxBytes = 8 * 1024 * 1024;
const invalidImage = () => new NovelError('NovelAI 未返回可用的单张 PNG，已停止处理。');

function payload(s, prompt) {
    const input = [s.prefix, prompt, s.suffix].filter(Boolean).join(', ');
    const [width, height] = shapes[s.shape];
    const caption = base_caption => ({ base_caption, char_captions: [] });
    return {
        input, model: s.model, action: 'generate',
        parameters: {
            params_version: s.model.startsWith('nai-diffusion-5-') ? 4 : 3,
            width, height, n_samples: 1, image_format: 'png',
            steps: s.steps, sampler: s.sampler, scale: s.scale, cfg_rescale: s.rescale,
            noise_schedule: s.schedule, seed: s.seed ?? randomInt(0x100000000),
            qualityToggle: false, ucPreset: 3,
            negative_prompt: s.negative,
            v4_prompt: { caption: caption(input), use_coords: false, use_order: true },
            v4_negative_prompt: { caption: caption(s.negative) },
        },
    };
}

// Accept only an ordinary truecolor image of the requested size. Re-encode from
// pixels to discard prompt/seed chunks and the auxiliary data carried in alpha.
function opaqueImage(data, width, height) {
    if (typeof data !== 'string' || data.length > Math.ceil(maxBytes / 3) * 4 ||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) throw invalidImage();
    const buf = Buffer.from(data, 'base64');
    if (buf.length < 57 || buf.length > maxBytes || buf.toString('hex', 0, 8) !== '89504e470d0a1a0a' ||
        buf.readUInt32BE(8) !== 13 || buf.readUInt32BE(16) !== width || buf.readUInt32BE(20) !== height ||
        buf[24] !== 8 || ![2, 6].includes(buf[25]) || buf[26] || buf[27] || buf[28]) throw invalidImage();
    for (let i = 8, chunks = 0; ; ) {
        if (++chunks > 2048 || i + 12 > buf.length) throw invalidImage();
        const end = i + buf.readUInt32BE(i) + 12;
        const type = buf.toString('latin1', i + 4, i + 8);
        if (end > buf.length || crc32(buf.subarray(i + 4, end - 4)) !== buf.readUInt32BE(end - 4) ||
            (type === 'IHDR') !== (i === 8) || type === 'acTL') throw invalidImage();
        if (type === 'IEND') {
            if (end !== buf.length || end !== i + 12) throw invalidImage();
            break;
        }
        i = end;
    }
    const clean = shrinkPngInPureNode(buf, { maxBytes, maxLongEdge: Math.max(width, height), opaque: true });
    if (clean?.width !== width || clean.height !== height) throw invalidImage();
    return clean.buffer;
}

const statusErrors = {
    400: '请检查提示词、模型和参数。',
    401: '令牌无效或已失效，请在工作室重新设置。',
    402: '请检查订阅和 Anlas 余额。',
    403: '服务拒绝了请求，请检查账号与访问权限。',
    429: '服务繁忙或触发限流，请稍后再试。',
};

export async function renderNovelAI({ settings, token, prompt, signal, current, transport = requestHttpsOnce }) {
    if (!settings.enabled || !current() || signal.aborted) throw new NovelError('已取消。');
    const body = payload(settings, prompt);
    try {
        // A timeout can still cost Anlas. No retries, redirects or provider fallbacks.
        const response = await transport(endpoint, {
            method: 'POST', redirect: 'error', signal,
            headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: 'Bearer ' + token },
            body: JSON.stringify(body),
        }, current);
        if (!response.ok || response.redirected || !/^application\/json\b/i.test(response.headers.get('content-type') ?? '')) {
            void response.body?.cancel().catch(() => {});
            throw new NovelError(statusErrors[response.status] || '响应异常，未自动重试，请核对用量。');
        }
        const { images } = await readSearchJson(response, signal, 12 * 1024 * 1024);
        if (!current() || signal.aborted || !Array.isArray(images) || images.length !== 1) throw invalidImage();
        return opaqueImage(images[0]?.image, body.parameters.width, body.parameters.height);
    } catch (err) {
        if (err instanceof NovelError) throw err;
        throw new NovelError('连接中断或返回格式异常，可能已计费。请核对用量，未自动重试。');
    }
}
