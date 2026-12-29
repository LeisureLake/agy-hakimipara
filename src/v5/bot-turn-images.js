import { randomBytes } from 'node:crypto';
import { mkdir, lstat, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sniffImage } from './image-plan.js';
import { fallbackChannel } from '../runtime-error-telemetry.js';
const botSession = /^ext:bot~(?:telegram|discord):[^:~]+:(?:group|dm):[^:~]+(?::[^:~]+)?$/;
const maxBytes = 4 * 1024 * 1024;
function decode(block) {
    const { mediaType, data } = block;
    if (typeof data !== 'string' || data.length > Math.ceil(maxBytes / 3) * 4)
        return;
    const buf = Buffer.from(data, 'base64');
    if (!buf.length || buf.length > maxBytes || buf.toString('base64') !== data)
        return;
    const info = sniffImage(buf);
    if (!info || info.animated || info.width * info.height > 16_000_000)
        return;
    if (!['png', 'jpeg', 'webp'].includes(info.format) || mediaType !== 'image/' + info.format)
        return;
    return { image: { mimeType: mediaType, base64: data, messageId: '' }, size: buf.length };
}
// Empty arrays are intentional: bot text cannot select private QQ media by naming a file.
export function botPrompt(sessionId, content) {
    if (!botSession.test(sessionId))
        return;
    const images = [];
    const text = [];
    let bytes = 0;
    for (const block of Array.isArray(content) ? content : [content]) {
        if (typeof block === 'string')
            text.push(block);
        else if (block?.type === 'text' && typeof block.text === 'string')
            text.push(block.text);
        else if (block?.type === 'image' && images.length < 4) {
            const decoded = decode(block);
            if (!decoded || bytes + decoded.size > 2 * maxBytes)
                continue;
            images.push(decoded.image);
            bytes += decoded.size;
        }
    }
    if (images.length)
        text.push('本轮附图 ' + images.length + ' 张，依序查看。若不可见，不猜测内容。');
    return { promptText: text.join('\n').trim(), botImages: images };
}
async function stageImages(directory, images, files) {
    for (const image of images) {
        const ext = image.mimeType.split('/')[1];
        if (!/^(png|jpeg|webp)$/.test(ext))
            throw Error('不支持此图片格式');
        const file = join(directory, 'img_' + randomBytes(16).toString('hex') + '.' + ext);
        await writeFile(file, image.base64, { encoding: 'base64', flag: 'wx', mode: 0o600 });
        files.push(file);
    }
    return '\n本轮外部通道临时图片，仅用 read_file 按顺序查看以下文件，不可访问其他路径、调用 QQ 工具或输出路径。\n'
        + files.map(file => JSON.stringify(file)).join('\n');
}
// LS/CLI can read local files during the turn. Never feed these paths to external providers.
export async function withBotImages(images, run, dataDir) {
    if (!images?.length)
        return run('');
    const files = [];
    let scratch;
    let guide;
    try {
        // Without a configured data root, standalone adapters keep an ephemeral sandbox.
        if (!dataDir)
            scratch = await mkdtemp(join(tmpdir(), 'agy-bot-'));
        const state = join(dataDir || scratch, 'state');
        const directory = join(state, 'media-cache');
        for (const path of [state, directory]) {
            await mkdir(path, { recursive: true, mode: 0o700 });
            if (!(await lstat(path)).isDirectory())
                throw Error('图片缓存不能指向链接');
        }
        guide = await stageImages(directory, images, files);
    }
    catch (cause) {
        fallbackChannel.publish('bot-images:stage', cause);
        guide = '\n本轮图片不可用，请仅回复文字，不猜测图片内容。';
    }
    try {
        return await run(guide);
    }
    finally {
        for (const file of files)
            await rm(file, { force: true })
                .catch(cause => fallbackChannel.publish('bot-images:unlink', cause));
        if (scratch)
            await rm(scratch, { recursive: true, force: true, maxRetries: 2 })
                .catch(cause => fallbackChannel.publish('bot-images:cleanup', cause));
    }
}
