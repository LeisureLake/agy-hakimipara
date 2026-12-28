import { sniffImage } from './media-normalize.js';
import { proxyAwareFetch } from './system-proxy.js';
export async function botDownload(url, config, signal, limit, request = proxyAwareFetch) {
    const target = new URL(url);
    if (target.protocol !== 'https:' ||
        !['cdn.discordapp.com', 'media.discordapp.net', 'api.telegram.org'].includes(target.host) ||
        target.username ||
        target.password)
        throw Error('图片来源无效');
    const response = await request(target.href, { signal, redirect: 'error' }, { proxyUrl: config.proxy, fallbackDirect: !config.proxy });
    if (!response.ok || Number(response.headers.get('content-length')) > limit) {
        await response.body?.cancel();
        throw Error('图片不可用或过大');
    }
    if (!response.body)
        throw Error('图片不可用');
    const chunks = [];
    let length = 0;
    for await (const chunk of response.body) {
        length += chunk.length;
        if (length > limit)
            throw Error('图片过大');
        chunks.push(chunk);
    }
    return Buffer.concat(chunks);
}
export async function botImage(url, config, signal, avatar = false, request = proxyAwareFetch) {
    const buffer = await botDownload(url, config, signal, avatar ? 128 * 1024 : 4 * 1024 * 1024, request);
    const info = sniffImage(buffer);
    if (!info ||
        info.animated ||
        info.width * info.height > 16000000 ||
        !['jpeg', 'png', 'webp'].includes(info.format))
        throw Error('图片格式或尺寸不支持');
    const mediaType = 'image/' + info.format;
    const data = buffer.toString('base64');
    return avatar
        ? 'data:' + mediaType + ';base64,' + data
        : { type: 'image', mediaType, data, name: 'chat.' + info.format };
}
export async function telegramImage(api, config, signal, fileId, avatar = false) {
    const file = await api.getFile(fileId, signal);
    if (!file.file_path || file.file_size > (avatar ? 131072 : 4194304))
        throw Error('图片不可用');
    const url = 'https://api.telegram.org/file/bot' + config.token + '/' + file.file_path;
    return botImage(url, config, signal, avatar);
}
