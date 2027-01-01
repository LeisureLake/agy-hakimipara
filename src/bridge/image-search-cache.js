import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { isIP } from 'node:net';
import path from 'node:path';
import { readBoundedRegularFileSync } from '../voice/tts-pool-and-safety.js';
import { atomicWriteText } from './bootstrap-fs-and-lock.js';

const TTL_MS = 15 * 60_000;
const DISK_TTL_MS = 3 * 24 * 60 * 60_000;
const MAX_ENTRIES = 128;
const MAX_BYTES = 512 * 1024;
const hash = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const digest = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);

// Similar-looking screenshots can be from different scenes. Use exact bytes,
// never OneBot filenames, external URLs or perceptual similarity.
export function imageCacheKey({ key, self, settings, hint, buffer }) {
  if (!settings.cacheEnabled) return null;
  return createHash('sha256').update(JSON.stringify([self, key, hint, settings])).update(buffer).digest('hex');
}

// Only keep public result links across restarts. Skip the whole reply if it
// also contains a signed URL, upload session, QQ attachment or temporary media.
function storable(text, settings) {
  if (typeof text !== 'string' || text.length > 900 || !text.isWellFormed()
      || /[\p{Cf}\[\]<>\\@]|(?:data|blob|file|javascript|cq):|qq:(?:group|private):/iu.test(text)
      || /\p{Cc}/u.test(text.replaceAll('\n', ''))) return false;
  const links = text.match(/https?:\/\/\S+/gi);
  if (!links || links.length > 5) return false;
  const secrets = [settings.apiKey, settings.sauceApiKey, settings.serpApiKey].filter(Boolean);
  if (secrets.some(s => text.includes(s))) return false;
  return links.every(link => {
    try {
      const u = new URL(link);
      const host = u.hostname.replace(/\.$/, '');
      const decoded = decodeURIComponent(link);
      return link.length <= 400 && !u.username && !u.password && !u.port && !isIP(host) && host.includes('.')
        && !/(^|\.)(?:localhost|local|internal|lan|home|arpa|qq\.com|qpic\.cn|qlogo\.cn|gtimg\.cn|googleusercontent\.com|gstatic\.com|google\.com|trace\.moe|saucenao\.com|serpapi\.com)$/i.test(host)
        && !/[?#=]|\/(?:tmp|temp|token|signed|session|upload|download|signature|auth)(?:[./_-]|$)/i.test(decoded)
        && !secrets.some(s => decoded.includes(s));
    } catch { return false; }
  });
}

export function createImageSearchCache(now = Date.now, stateDir) {
  const file = stateDir && path.join(stateDir, 'reverse-image-search-cache.json');
  const entries = new Map();
  let policy, timer, persistent = false, enabled = true;

  function discardFile() {
    if (file) try { fs.unlinkSync(file); } catch {}
  }
  function close() {
    clearTimeout(timer);
    entries.clear();
  }
  function clear() {
    close();
    discardFile();
  }
  function save() {
    clearTimeout(timer);
    const time = now();
    let next = Infinity;
    const rows = [];
    for (const [id, row] of entries) {
      if (row.expires <= time) { entries.delete(id); continue; }
      next = Math.min(next, row.expires);
      if (row.durable) rows.push({ id, text: row.text, refs: row.refs, expires: row.expires });
    }
    if (entries.size) {
      timer = setTimeout(save, next - time);
      timer.unref?.();
    }
    if (!persistent) return;
    if (!rows.length) return discardFile();
    try {
      const json = JSON.stringify({ version: 1, policy, rows });
      if (Buffer.byteLength(json) > MAX_BYTES) return discardFile();
      atomicWriteText(file, json, { allowInPlace: false });
    } catch { discardFile(); } // An unavailable cache must not block QQ replies.
  }
  function configure(settings = {}) {
    // Include effective environment keys in the digest, never in the file.
    if (!settings || typeof settings !== 'object') settings = {};
    const next = hash(settings);
    if (policy === next) return;
    const initial = !policy;
    policy = next;
    enabled = settings.enabled === true && settings.allowPublicUpload === true && settings.cacheEnabled === true;
    persistent = !!file && enabled && settings.persistentCacheEnabled === true;
    if (!initial || !persistent) return clear();
    try {
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.nlink !== 1 || (process.platform !== 'win32' && (stat.mode & 0o077))) return clear();
      const data = JSON.parse(readBoundedRegularFileSync(file, MAX_BYTES).toString('utf8'));
      if (data?.version !== 1 || data.policy !== policy || !Array.isArray(data.rows)
          || data.rows.length > MAX_ENTRIES) return clear();
      const time = now();
      for (const row of data.rows) {
        if (!digest(row?.id) || entries.has(row.id) || !storable(row.text, settings)
            || !Number.isSafeInteger(row.expires) || row.expires > time + DISK_TTL_MS
            || !Array.isArray(row.refs) || !row.refs.length || row.refs.length > 8 || !row.refs.every(digest)) return clear();
        entries.set(row.id, { text: row.text, refs: row.refs, expires: row.expires, durable: true });
      }
      save(); // Drop expired rows without extending their original TTL.
    } catch (error) {
      if (error.code !== 'ENOENT') clear();
    }
  }
  function get(id) {
    const row = entries.get(id);
    if (!row) return null;
    if (now() >= row.expires) {
      save();
      return null;
    }
    entries.delete(id);
    entries.set(id, row);
    return row.text;
  }
  function put(id, text, key, refs, settings) {
    // Only sanitized matches. Never retain the source file, keys, misses or errors.
    if (settings && !policy) configure(settings);
    if (!enabled || !digest(id) || typeof text !== 'string' || text.length > 900 || !/https?:\/\//i.test(text)
        || !Array.isArray(refs) || !refs.length || refs.length > 8 || (settings && policy !== hash(settings))
        || [settings?.apiKey, settings?.sauceApiKey, settings?.serpApiKey].some(s => s && text.includes(s))) return;
    const durable = persistent && !!settings && storable(text, settings)
      && ![String(key).split(':').at(-1), ...refs].some(ref => String(ref).length >= 5 && text.includes(String(ref)));
    entries.delete(id);
    if (entries.size >= MAX_ENTRIES) entries.delete(entries.keys().next().value);
    entries.set(id, {
      text, refs: refs.map(ref => hash([key, String(ref)])), durable,
      expires: now() + (durable ? DISK_TTL_MS : TTL_MS),
    });
    save();
  }
  function recall(key, ref) {
    const target = hash([key, String(ref)]);
    let changed = false;
    for (const [id, entry] of entries) {
      if (entry.refs.includes(target)) {
        entries.delete(id);
        changed = true;
      }
    }
    if (changed) save();
  }
  return { get, put, clear, recall, configure, close };
}
