import { createHash } from 'node:crypto';
import { lstat, readFile, unlink } from 'node:fs/promises';
import { isIP } from 'node:net';
import path from 'node:path';
import { serializeSearchState } from '../serpapi-quota.js';
import { publishAtomicText } from '../v5/atomic-json-writer.js';
const TTL = 3 * 86400000;
const MAX_BYTES = 512 * 1024;
const hash = (data) => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const digest = (value) => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
function publicLink(link, secrets) {
    try {
        const u = new URL(link);
        const host = u.hostname.replace(/\.$/, '');
        const decoded = decodeURIComponent(link);
        if (u.username || u.password || u.port || isIP(host) || !host.includes('.'))
            return false;
        if (/(^|\.)(?:localhost|local|internal|lan|home|arpa|qq\.com|qpic\.cn|qlogo\.cn|gtimg\.cn|googleusercontent\.com|gstatic\.com|google\.com|trace\.moe|saucenao\.com|serpapi\.com)$/i.test(host))
            return false;
        if (/[?#=%]|\/(?:tmp|temp|token|signed|session|upload|download|signature|auth)(?:[./_-]|$)/i.test(decoded))
            return false;
        return link.length <= 400 && !secrets.some(s => decoded.includes(s));
    }
    catch {
        return false;
    }
}
function storable(text, settings) {
    if (typeof text !== 'string' || text.length > 900 || !text.isWellFormed()
        || /[\p{Cf}\[\]<>\\@]|(?:data|blob|file|javascript|cq):|qq:(?:group|private):/iu.test(text)
        || /\p{Cc}/u.test(text.replaceAll('\n', '')))
        return false;
    const links = text.match(/https?:\/\/\S+/gi);
    if (!links || links.length > 5)
        return false;
    const secrets = [settings.apiKey, settings.sauceApiKey, settings.serpApiKey].filter(Boolean);
    return !secrets.some(s => text.includes(s)) && links.every(link => publicLink(link, secrets));
}
function valid(row, settings, now) {
    return digest(row?.id) && storable(row.text, settings) && Number.isSafeInteger(row.expires)
        && row.expires <= now + TTL && Array.isArray(row.refs) && row.refs.length > 0 && row.refs.length <= 8 && row.refs.every(digest);
}
async function load(file, policy, settings, now) {
    const stat = await lstat(file);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_BYTES || (process.platform !== 'win32' && (stat.mode & 0o077)))
        throw Error();
    const data = JSON.parse(await readFile(file, 'utf8'));
    if (data?.version !== 1 || data.policy !== policy || !Array.isArray(data.rows) || data.rows.length > 128)
        throw Error();
    return data.rows.filter(row => valid(row, settings, now));
}
// Only retain sanitized public results on explicit opt-in. Cache errors cannot prevent a QQ reply.
export function createImagePersistence(dir, now) {
    const file = path.join(dir, 'reverse-image-search-cache.json');
    const rows = new Map();
    let policy = '';
    let timer;
    let closed = false;
    async function discard() {
        rows.clear();
        clearTimeout(timer);
        await unlink(file).catch(() => undefined);
    }
    async function save() {
        clearTimeout(timer);
        const time = now();
        let next = Infinity;
        for (const [id, row] of rows) {
            if (row.expires <= time)
                rows.delete(id);
            else
                next = Math.min(next, row.expires);
        }
        if (!rows.size)
            return discard();
        const json = JSON.stringify({ version: 1, policy, rows: [...rows.values()] });
        if (Buffer.byteLength(json) > MAX_BYTES)
            return discard();
        await publishAtomicText(file, json);
        if (!closed)
            timer = setTimeout(() => void serializeSearchState(file, save).catch(discard), Math.max(1, next - now())).unref();
    }
    function configure(settings) {
        const enabled = settings.enabled && settings.allowPublicUpload && settings.cacheEnabled && settings.persistentCacheEnabled;
        const next = enabled ? hash(settings) : '';
        return serializeSearchState(file, async () => {
            if (closed || (policy && policy === next))
                return;
            rows.clear();
            policy = next;
            if (!policy)
                return discard();
            try {
                for (const row of await load(file, policy, settings, now()))
                    rows.set(row.id, row);
                await save();
            }
            catch {
                await discard();
            }
        });
    }
    function get(id, key, refs, settings) {
        if (!id || !settings.persistentCacheEnabled)
            return null;
        return serializeSearchState(file, async () => {
            const row = rows.get(id);
            if (!row || closed || policy !== hash(settings) || row.expires <= now())
                return null;
            row.refs = [...new Set([...row.refs, ...refs.map(ref => hash([key, ref]))])];
            if (row.refs.length > 8)
                rows.delete(id);
            await save().catch(discard);
            return row.text;
        });
    }
    function put(id, text, key, refs, settings, user) {
        if (!settings.persistentCacheEnabled || !id || !text || !storable(text, settings) || refs.length > 8)
            return;
        if ([user, key.split(':').at(-1), ...refs].some(ref => ref.length >= 5 && text.includes(ref)))
            return;
        return serializeSearchState(file, async () => {
            if (closed || policy !== hash(settings))
                return;
            if (rows.size >= 128)
                rows.delete(rows.keys().next().value);
            rows.set(id, { id, text, refs: refs.map(ref => hash([key, ref])), expires: now() + TTL });
            await save().catch(discard);
        });
    }
    function recall(key, ref) {
        return serializeSearchState(file, async () => {
            const target = hash([key, String(ref)]);
            const size = rows.size;
            for (const [id, row] of rows)
                if (row.refs.includes(target))
                    rows.delete(id);
            if (rows.size !== size)
                await save().catch(discard);
        });
    }
    function close() {
        closed = true;
        return serializeSearchState(file, async () => { clearTimeout(timer); rows.clear(); });
    }
    return { configure, get, put, recall, close };
}
