import { animationFields } from '../v5/media-formats.js';
import { fallbackChannel } from '../runtime-error-telemetry.js';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
export function createImageCache(deps) {
    const { STATE_DIR, fetchMediaData, pendingFactCheckByKey, findMessageMedia } = deps;
    const imageExtensions = new Map([
        ['image/png', 'png'],
        ['image/jpeg', 'jpg'],
        ['image/jpg', 'jpg'],
        ['image/webp', 'webp'],
        ['image/gif', 'gif'],
        ['video/mp4', 'mp4'],
    ]);
    const imageLoads = new Map();
    const warmedImages = new Map();
    const imageWrites = new Map();
    let nextCleanupAt = 0;
    async function trimImageCache(dir) {
        if (Date.now() < nextCleanupAt)
            return;
        nextCleanupAt = Date.now() + 60_000;
        const rows = [];
        for (const name of await fs.promises.readdir(dir)) {
            if (!/^img_[0-9a-f]{12,40}\.(?:png|jpe?g|webp|gif|mp4)$/i.test(name))
                continue;
            const file = path.join(dir, name);
            const stat = await fs.promises.stat(file).catch(() => null);
            if (stat)
                rows.push({ file, at: stat.mtimeMs });
        }
        rows.sort((a, b) => b.at - a.at);
        for (const row of rows.slice(40)) {
            if (!imageWrites.has(row.file) && row.at < Date.now() - 60_000) {
                await fs.promises.unlink(row.file).catch((cause) => fallbackChannel.publish('bridge.snapshot:cleanup:unlink', cause));
            }
        }
    }
    const loadSnapshotImages = createImageLoader({
        preferAnimatedVideo: deps.preferAnimatedVideo,
        STATE_DIR,
        fetchMediaData,
        imageExtensions,
        imageLoads,
        warmedImages,
        imageWrites,
        trimImageCache,
    });
    function warmIncomingMediaForWake(key, messageRef, mediaList, { maxImages = 2 } = {}) {
        if (typeof fetchMediaData !== 'function' || !key || messageRef == null || messageRef === '')
            return null;
        const list = Array.isArray(mediaList) ? mediaList : [];
        const items = list
            .filter((it) => it && !['video', 'record', 'audio'].includes(it.kind))
            .slice(0, Math.max(1, Number(maxImages) || 2));
        if (!items.length)
            return null;
        return loadSnapshotImages(key, messageRef, items, true);
    }
    async function preCacheWakeSnapshotImages(key, wakeSnapshot, { maxImages = 2, timeoutMs = 2200, timing = null, } = {}) {
        if (typeof findMessageMedia !== 'function' || typeof fetchMediaData !== 'function')
            return [];
        const msgs = wakeSnapshot?.messages || [];
        const pendingFc = pendingFactCheckByKey?.get?.(key);
        const fcLockedRefs = pendingFc &&
            Date.now() - Number(pendingFc.at || 0) < 10 * 60_000 &&
            Array.isArray(pendingFc.targetMessageRefs) &&
            pendingFc.targetMessageRefs.length > 0
            ? new Set(pendingFc.targetMessageRefs.map((r) => String(r)))
            : null;
        const jobs = [];
        let remaining = maxImages;
        for (let i = msgs.length - 1; i >= 0 && remaining > 0; i--) {
            if (fcLockedRefs) {
                const msgIdStr = msgs[i]?.messageId != null ? String(msgs[i].messageId) : '';
                const seqStr = msgs[i]?.seq != null ? String(msgs[i].seq) : '';
                if (!fcLockedRefs.has(msgIdStr) && !fcLockedRefs.has(seqStr))
                    continue;
            }
            const ref = msgs[i]?.messageId ?? msgs[i]?.seq;
            if (ref == null || ref === '')
                continue;
            const media = findMessageMedia(key, String(ref));
            if (!Array.isArray(media))
                continue;
            const items = media
                .filter((it) => it && !['video', 'record', 'audio'].includes(it.kind))
                .slice(0, remaining);
            if (!items.length)
                continue;
            jobs.push(loadSnapshotImages(key, ref, items));
            remaining -= items.length;
        }
        if (!jobs.length)
            return [];
        let timer;
        try {
            await Promise.race([
                Promise.all(jobs.map((job) => job.done)),
                new Promise((resolve) => {
                    timer = setTimeout(() => {
                        if (timing)
                            timing.expired = true;
                        resolve();
                    }, Math.max(1, Number(timeoutMs) || 2200));
                }),
            ]);
            return jobs.flatMap((job) => job.ready).slice(0, maxImages);
        }
        finally {
            clearTimeout(timer);
        }
    }
    return { warmIncomingMediaForWake, preCacheWakeSnapshotImages };
}
function createImageLoader({ preferAnimatedVideo, STATE_DIR, fetchMediaData, imageExtensions, imageLoads, warmedImages, imageWrites, trimImageCache, }) {
    function loadSnapshotImages(key, messageId, items, warm = false) {
        const video = preferAnimatedVideo?.() === true;
        const id = crypto
            .createHash('sha256')
            .update(JSON.stringify([key, messageId, items, video]))
            .digest('hex');
        if (imageLoads.has(id))
            return imageLoads.get(id);
        const cached = warmedImages.get(id);
        if (cached && cached.until > Date.now()) {
            return {
                ready: cached.ready.map(row => ({ ...row })),
                done: Promise.resolve(),
            };
        }
        warmedImages.delete(id);
        const dir = path.join(STATE_DIR, 'media-cache');
        const entry = { ready: [], done: Promise.resolve() };
        const seen = new Set();
        const onImage = async (item) => {
            if (!item?.data || seen.has(item))
                return;
            seen.add(item);
            const ext = imageExtensions.get(String(item.mimeType || '').toLowerCase());
            if (!ext || (ext === 'mp4' && (!video || item.mediaType !== 'animated_gif_video')))
                return;
            const buf = Buffer.from(item.data, 'base64');
            if (!buf.length || buf.length > 4 * 1024 * 1024)
                return;
            const hash = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16);
            const filePath = path.join(dir, `img_${hash}.${ext}`);
            if (!imageWrites.has(filePath)) {
                const write = fs.promises
                    .mkdir(dir, { recursive: true })
                    .then(() => fs.promises.writeFile(filePath, buf, { flag: 'wx' }))
                    .catch((e) => {
                    if (e.code !== 'EEXIST')
                        throw e;
                    const now = new Date();
                    return fs.promises.utimes(filePath, now, now);
                })
                    .finally(() => imageWrites.delete(filePath));
                imageWrites.set(filePath, write);
            }
            await imageWrites.get(filePath);
            entry.ready.push({ messageId, filePath, ...animationFields(item) });
        };
        // 同一消息内仍由媒体管线统一执行张数、像素和总字节上限。
        entry.done = Promise.resolve()
            .then(async () => {
            const fetched = await fetchMediaData(items, { sessionKey: key, onImage, preferAnimatedVideo: video });
            for (const item of fetched || [])
                await onImage(item);
            // Only retain paths and model-facing animation metadata, never base64 bytes.
            if (warm && entry.ready.length === items.length) {
                if (warmedImages.size >= 128)
                    warmedImages.delete(warmedImages.keys().next().value);
                warmedImages.set(id, {
                    until: Date.now() + 3000,
                    ready: entry.ready.map(row => ({ ...row })),
                });
            }
        })
            .catch((cause) => fallbackChannel.publish('bridge.snapshot:load:images', cause))
            .finally(() => {
            imageLoads.delete(id);
            if (entry.ready.length)
                void trimImageCache(dir).catch((cause) => fallbackChannel.publish('bridge.snapshot:cleanup:trim', cause));
        });
        imageLoads.set(id, entry);
        return entry;
    }
    return loadSnapshotImages;
}
