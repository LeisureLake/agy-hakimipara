import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { sniffImage } from './media-normalize.js';
// The key includes platform, bot account, channel and topic. Never use uploaded filenames.
export function botStickerShelf(dir, write) {
    const file = (key) => path.join(dir, 'bot-stickers', createHash('sha256').update(key).digest('hex') + '.json');
    const read = (key) => fs.existsSync(file(key)) ? JSON.parse(fs.readFileSync(file(key), 'utf8')) : [];
    const get = (key, id) => read(key).find((item) => item.id === id);
    function media(item) {
        if (!item)
            throw Error('收藏不存在');
        const buffer = Buffer.from(item.data, 'base64');
        return {
            buffer,
            name: 'sticker.' + item.format,
            method: item.format === 'gif' ? 'sendAnimation' : item.format === 'webp' ? 'sendDocument' : 'sendPhoto',
        };
    }
    return {
        preview: (key, id) => {
            const item = get(key, id);
            return item ? 'data:image/' + item.format + ';base64,' + item.data : '';
        },
        list: (key) => read(key).map(({ id, keyword, format }) => ({ id, keyword, format })),
        add(key, data, keyword) {
            const items = read(key);
            if (items.length >= 12)
                throw Error('每个会话最多收藏 12 张');
            const buffer = Buffer.from(String(data || ''), 'base64');
            const info = sniffImage(buffer);
            if (buffer.length > 1048576 || !info || info.width * info.height > 16000000 || info.frames > 300)
                throw Error('仅支持 1 MiB 内的 PNG、JPEG、WebP 或 GIF');
            const id = createHash('sha256').update(buffer).digest('hex');
            const tag = String(keyword || '')
                .trim()
                .slice(0, 24);
            write(file(key), [
                ...items.filter((i) => i.id !== id),
                { id, data: buffer.toString('base64'), keyword: tag, format: info.format },
            ]);
        },
        remove(key, id) {
            write(file(key), read(key).filter((item) => item.id !== id));
        },
        attachment: (key, id) => media(get(key, id)),
        match(key, text) {
            const item = read(key).find((i) => i.keyword && text.includes(i.keyword));
            return item ? media(item) : null;
        },
    };
}
