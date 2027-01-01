import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { looksLikeImageBuffer } from '../safe-fetch.js';
import { proxyAwareFetch } from '../system-proxy.js';
import { mimeFromBuffer } from './media-formats.js';
import { vertexContent } from './vertex-client.js';
export async function vertexImage(job, model = 'gemini-3.1-flash-image', transport = proxyAwareFetch, active = () => true) {
    const start = Date.now();
    const cleanModel = String(model || '').trim() || 'gemini-3.1-flash-image';
    if (!/^gemini-[a-z0-9.-]{1,90}$/.test(cleanModel))
        throw Error('Vertex AI 生图模型 ID 无效');
    const refs = (job.referenceImages || []).slice(0, 3).map(({ buffer }) => {
        if (buffer.length > 8 * 1024 * 1024 || !looksLikeImageBuffer(buffer))
            throw Error('参考图片格式无效');
        return { inlineData: { data: buffer.toString('base64'), mimeType: mimeFromBuffer(buffer) } };
    });
    const aspectRatio = job.shape?.match(/^([0-9]{1,2}:[0-9]{1,2})(?: |$)/)?.[1] || '1:1';
    const body = JSON.stringify({ contents: [{ role: 'user', parts: [{ text: job.prompt }, ...refs] }],
        generationConfig: { responseModalities: ['TEXT', 'IMAGE'], imageConfig: { aspectRatio } } });
    const signal = AbortSignal.timeout(job.timeoutMs || 160000);
    const response = await vertexContent(cleanModel, 'global', body, transport, signal, '生图', active);
    const result = await response.json().catch(() => { throw Error('Vertex AI 生图响应异常'); });
    const parts = result.candidates?.[0]?.content?.parts || [];
    const image = parts.map(p => p?.inlineData || p?.inline_data).find(p => p?.data);
    if (!image?.data || image.data.length > 32 * 1024 * 1024)
        throw Error('Vertex AI 未返回可用图片');
    const buffer = Buffer.from(image.data, 'base64');
    const mime = mimeFromBuffer(buffer);
    const declaredMime = String(image.mimeType || image.mime_type || '').toLowerCase().replace('image/jpg', 'image/jpeg');
    if (!looksLikeImageBuffer(buffer) || (declaredMime && mime !== declaredMime) || !['image/png', 'image/jpeg', 'image/webp'].includes(mime))
        throw Error('Vertex AI 图片格式无效');
    if (!active())
        throw new DOMException('生图已取消', 'AbortError');
    await mkdir(job.outputDir, { recursive: true });
    const outputPath = join(job.outputDir, 'vertex-' + randomUUID() + '.' + mime.slice(6));
    await writeFile(outputPath, buffer, { flag: 'wx', signal });
    return { outputPath, elapsedMs: Date.now() - start, bytes: buffer.length };
}
