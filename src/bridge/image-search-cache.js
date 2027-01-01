import { createHash } from 'node:crypto';

const TTL_MS = 15 * 60_000;
const MAX_ENTRIES = 128;

// Similar-looking screenshots can be from different scenes. Use exact bytes,
// never OneBot filenames, external URLs or perceptual similarity.
export function imageCacheKey({ key, self, settings, hint, buffer }) {
  if (!settings.cacheEnabled) return null;
  return createHash('sha256').update(JSON.stringify([self, key, hint, settings])).update(buffer).digest('hex');
}

export function createImageSearchCache(now) {
  const entries = new Map();
  function remove(id) {
    clearTimeout(entries.get(id)?.timer);
    entries.delete(id);
  }
  function get(id) {
    const row = entries.get(id);
    if (!row) return null;
    if (now() >= row.expires) {
      remove(id);
      return null;
    }
    entries.delete(id);
    entries.set(id, row);
    return row.text;
  }
  function put(id, text, key, refs) {
    // Only sanitized matches. Never retain the source file, keys, misses or errors.
    if (!id || !text || !/https?:\/\//i.test(text)) return;
    remove(id);
    if (entries.size >= MAX_ENTRIES) remove(entries.keys().next().value);
    const timer = setTimeout(() => remove(id), TTL_MS);
    timer.unref?.();
    entries.set(id, { text, key, refs, timer, expires: now() + TTL_MS });
  }
  function recall(key, ref) {
    for (const [id, entry] of entries) {
      if (entry.key === key && entry.refs.includes(String(ref))) remove(id);
    }
  }
  function clear() {
    for (const id of entries.keys()) remove(id);
  }
  return { get, put, clear, recall };
}
