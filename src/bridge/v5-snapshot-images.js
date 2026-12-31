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
        const items = selectImages(list, Math.max(1, Number(maxImages) || 2), messageRef, new Map());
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
        const batches = new Map();
        const sources = new Map();
        let remaining = maxImages;
        for (let i = msgs.length - 1; i >= 0 && remaining > 0; i--) {
            if (fcLockedRefs) {
                const refs = [msgs[i]?.messageId, msgs[i]?.seq];
                if (!refs.some(ref => ref != null && fcLockedRefs.has(String(ref))))
                    continue;
            }
            const ref = msgs[i]?.messageId ?? msgs[i]?.seq;
            if (ref == null || ref === '')
                continue;
            const media = findMessageMedia(key, String(ref));
            if (!Array.isArray(media))
                continue;
            const items = selectImages(media, remaining, ref, sources);
            if (!items.length)
                continue;
            const id = sourceKey(items, ref);
            const batch = batches.get(id);
            if (batch)
                batch.refs.push(ref);
            else {
                batches.set(id, { ref, items, refs: sources.get(id) ?? [ref] });
                remaining -= items.length;
            }
        }
        if (!batches.size)
            return [];
        const jobs = Array.from(batches.values(), ({ ref, items, refs }) => ({
            ref, job: loadSnapshotImages(key, ref, items, false, refs),
        }));
        let timer;
        try {
            await Promise.race([
                Promise.all(jobs.map(({ job }) => job.done)),
                new Promise((resolve) => {
                    timer = setTimeout(() => {
                        if (timing)
                            timing.expired = true;
                        resolve();
                    }, Math.max(1, Number(timeoutMs) || 2200));
                }),
            ]);
            return jobs.flatMap(({ ref, job }) => job.ready.map(row => ({ ...row, messageId: ref }))).slice(0, maxImages);
        }
        finally {
            clearTimeout(timer);
        }
    }
    return { warmIncomingMediaForWake, preCacheWakeSnapshotImages };
}
// A quoted single picture may carry a different QQ message ID. Keep opaque
// attachments message-bound and preserve batch ordering and aggregate limits.
function imageSource(image) {
    if (image?.kind === 'image' && !image.base64 && !image.resolvedFile && (image.url || image.file)) {
        return JSON.stringify([image.url || '', image.file || '', image.subType]);
    }
}
function selectImages(list, limit, ref, sources) {
    const selected = [];
    for (const item of list) {
        if (selected.length >= limit)
            break;
        if (!item || ['video', 'record', 'audio'].includes(item.kind))
            continue;
        const source = imageSource(item);
        if (source) {
            const aliases = sources.get(source);
            if (aliases) {
                if (!aliases.includes(ref))
                    aliases.push(ref);
                continue;
            }
            sources.set(source, [ref]);
        }
        selected.push(item);
    }
    return selected;
}
function sourceKey(items, messageId) {
    const source = items.length === 1 ? imageSource(items[0]) : undefined;
    return source ?? JSON.stringify([String(messageId), items]);
}
function createImageLoader({ preferAnimatedVideo, STATE_DIR, fetchMediaData, imageExtensions, imageLoads, warmedImages, imageWrites, trimImageCache, }) {
    function findWarm(id, refs) {
        for (const ref of refs) {
            const cacheKey = id + ':' + ref;
            const cached = warmedImages.get(cacheKey);
            if (cached && cached.until > Date.now())
                return cached.ready;
            warmedImages.delete(cacheKey);
        }
        return undefined;
    }
    function remember(id, messageId, ready) {
        if (warmedImages.size >= 128)
            warmedImages.delete(warmedImages.keys().next().value);
        warmedImages.set(id + ':' + messageId, {
            until: Date.now() + 3000,
            ready: ready.map(row => ({ ...row, messageId })),
        });
    }
    function loadSnapshotImages(key, messageId, items, warm = false, refs = [messageId]) {
        const video = preferAnimatedVideo?.() === true;
        const id = crypto
            .createHash('sha256')
            .update(JSON.stringify([key, sourceKey(items, messageId), video]))
            .digest('hex');
        const running = imageLoads.get(id);
        if (running) {
            if (!warm)
                return running;
            // Share work, never the first caller's message identity or mutable array.
            const ready = [];
            const done = running.done.then(() => {
                ready.push(...running.ready.map(row => ({ ...row, messageId })));
                if (ready.length === items.length)
                    remember(id, messageId, ready);
            });
            return { ready, done };
        }
        // Completed entries belong only to the same message. A duplicate in this
        // snapshot may use its original only after the source and lock filters match.
        const cached = findWarm(id, refs);
        if (cached)
            return { ready: cached, done: Promise.resolve() };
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
                remember(id, messageId, entry.ready);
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
