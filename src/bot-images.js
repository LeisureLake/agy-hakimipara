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
export function telegramPhoto(media) {
    const fits = (p) => Boolean(p?.file_id) && (p.file_size ?? 0) <= 4194304;
    const { photo, sticker, document } = media;
    if (photo)
        return photo.filter(fits).at(-1);
    if (sticker) {
        const candidate = sticker.is_video || sticker.is_animated ? sticker.thumbnail || sticker.thumb : sticker;
        return fits(candidate) ? candidate : undefined;
    }
    if (document && /^image\/(?:jpeg|png|webp)$/i.test(document.mime_type ?? '') && fits(document))
        return document;
    return;
}
async function loadAlbum(items, signal) {
    const images = [];
    let bytes = 0;
    for (const item of items.slice(0, 4)) {
        signal.throwIfAborted();
        try {
            const image = await item.loadImage?.(signal);
            if (!image || typeof image !== 'object' || !('data' in image) || typeof image.data !== 'string')
                continue;
            bytes += Buffer.byteLength(image.data, 'base64');
            if (bytes > 8388608)
                break;
            images.push(image);
        }
        catch (cause) {
            signal.throwIfAborted();
            // A bad download must not discard other members or disclose the bot URL in logs.
            if (cause instanceof Error && cause.name === 'AbortError')
                throw cause;
        }
    }
    signal.throwIfAborted();
    if (!images.length)
        throw Error('相册加载失败');
    return images;
}
// Telegram splits an album across updates, sometimes across successive long polls.
// Only group metadata here; the existing ACL and rate checks still precede downloads.
export function telegramAlbums(signal, receive) {
    const pending = new Map();
    const done = new Set();
    const flush = (key) => {
        const album = pending.get(key);
        if (!album || signal.aborted)
            return;
        clearTimeout(album.timer);
        pending.delete(key);
        done.add(key);
        if (done.size > 1024)
            done.delete(done.values().next().value);
        const rows = album.rows.sort((a, b) => Number(a.m.id) - Number(b.m.id));
        const first = rows[0];
        const items = rows.map(row => row.m);
        const caption = items.map(m => m.text.replace(/^\[图片\]\s*/, '')).filter(Boolean).join('\n');
        receive({
            ...first.m,
            text: ('[图片] ' + caption).slice(0, 4096),
            addressed: items.some(item => item.addressed),
            loadImage: abort => loadAlbum(items, abort),
        }, first.send);
    };
    const close = () => {
        for (const item of pending.values())
            clearTimeout(item.timer);
        pending.clear();
        done.clear();
        signal.removeEventListener('abort', close);
    };
    signal.addEventListener('abort', close, { once: true });
    const collect = (m, send, albumId) => {
        if (signal.aborted)
            return;
        if (!albumId || !m.loadImage)
            return receive(m, send);
        const key = JSON.stringify([m.bot, m.chat, m.thread, m.user, albumId]);
        if (done.has(key))
            return;
        const old = pending.get(key);
        if (old?.rows.some(row => row.m.id === m.id))
            return;
        if (old)
            clearTimeout(old.timer);
        else if (pending.size >= 64)
            flush(pending.keys().next().value);
        const rows = old?.rows ?? [];
        rows.push({ m, send });
        pending.set(key, { rows, timer: setTimeout(() => flush(key), 500).unref() });
        if (rows.length >= 10)
            flush(key);
    };
    return { collect, close, drain: () => { for (const key of pending.keys())
            flush(key); } };
}
