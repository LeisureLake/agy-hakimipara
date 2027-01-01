import { createHash } from 'node:crypto';
const TTL_MS = 15 * 60_000;
const MAX_ENTRIES = 128;
// Exact bytes only. A filename, URL or visually similar picture may refer to a different source.
export function imageCacheKey({ key, self, user, settings, hint, buffer }) {
    if (!settings.cacheEnabled || !buffer.length || buffer.length > 6 * 1024 * 1024)
        return null;
    return createHash('sha256').update(JSON.stringify([self, user, key, hint, settings])).update(buffer).digest('hex');
}
export function createImageSearchCache(now = Date.now) {
    const entries = new Map();
    function remove(id) {
        clearTimeout(entries.get(id)?.timer);
        entries.delete(id);
    }
    function get(id, refs = []) {
        if (!id)
            return null;
        const row = entries.get(id);
        if (!row)
            return null;
        if (now() >= row.expires) {
            remove(id);
            return null;
        }
        // Invalidate also on recall of a later command that reused this result.
        row.refs = [...new Set([...row.refs, ...refs])];
        entries.delete(id);
        if (row.refs.length <= 128)
            entries.set(id, row);
        else
            clearTimeout(row.timer);
        return row.text;
    }
    function put(id, text, key, refs) {
        if (!id || !text || refs.length > 128 || !/https?:\/\//i.test(text))
            return;
        remove(id);
        if (entries.size >= MAX_ENTRIES)
            remove(entries.keys().next().value);
        const timer = setTimeout(() => remove(id), TTL_MS);
        timer.unref();
        entries.set(id, { text, key, refs, timer, expires: now() + TTL_MS });
    }
    function recall(key, ref) {
        for (const [id, row] of entries) {
            if (row.key === key && row.refs.includes(String(ref)))
                remove(id);
        }
    }
    function clear() {
        for (const id of entries.keys())
            remove(id);
    }
    return { get, put, clear, recall };
}
