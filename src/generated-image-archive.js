import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
const MB = 1048576;
const DAY = 86400000;
const archives = new WeakMap();
export const imageArchive = (owner) => archives.get(owner);
function fields(x) {
    return x && typeof x === 'object' && !Array.isArray(x) ? x : {};
}
function limit(raw, lo, hi, base) {
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? Math.max(lo, Math.min(hi, Math.round(n))) : base;
}
function merge(old, patch, limits) {
    const out = { ...fields(old) };
    for (const [k, [lo, hi, base]] of Object.entries(limits)) {
        const value = fields(patch)[k];
        if (value !== undefined)
            out[k] = limit(value, lo, hi, limit(out[k], lo, hi, base));
    }
    return out;
}
export function stickerQuality(old, patch) {
    const next = merge(old, patch, { maxBytes: [65536, 6 * MB, 2 * MB], maxEdge: [128, 7680, 1280], gifMaxEdge: [128, 3840, 480] });
    const values = merge(next, patch, { gifMaxBytes: [65536, 10 * MB, Number(next.maxBytes) || 2 * MB] });
    return Object.fromEntries(['maxBytes', 'maxEdge', 'gifMaxBytes', 'gifMaxEdge'].filter(k => k in values).map(k => [k, values[k]]));
}
export function mediaSettings(old, patch) {
    const out = merge(old, patch, {
        maxBytes: [262144, 20 * MB, 8 * MB], maxPixels: [1000000, 64000000, 64000000], maxCount: [1, 8, 5],
        maxModelBytes: [65536, 3 * MB, MB], maxLongEdge: [256, 2048, 1280], gifFrames: [2, 9, 6],
        gifTile: [96, 360, 240], normalizeTimeoutMs: [3000, 60000, 25000],
    });
    if (typeof fields(patch).normalize === 'boolean')
        out.normalize = fields(patch).normalize;
    const archive = fields(fields(patch).generatedImageArchive);
    if (Object.keys(archive).length) {
        const next = merge(out.generatedImageArchive, archive, { retentionDays: [1, 365, 30], cleanupIntervalHours: [1, 168, 24] });
        if (typeof archive.enabled === 'boolean')
            next.enabled = archive.enabled;
        out.generatedImageArchive = next;
    }
    return out;
}
const missing = (e) => e?.code === 'ENOENT';
function token(account, key, id) {
    const parts = /^(?:qq:)?(group|private):([1-9]\d*)$/.exec(key);
    if (!parts || !/^[1-9]\d*$/.test(account) || !/^-?[1-9]\d{0,19}$/.test(id))
        return '';
    return createHash('sha256').update([account, parts[1], parts[2], id].join(':')).digest('hex');
}
// No identity metadata on disk. The bridge owns this directory; each receipt is
// published atomically without replacing another sender's existing entry.
export class GeneratedImageArchive {
    cfg;
    account;
    warn;
    dir;
    revoked = new Map();
    lastCleanupAt = 0;
    closed = false;
    sweep;
    constructor(cfg, stateDir, account, warn) {
        this.cfg = cfg;
        this.account = account;
        this.warn = warn;
        this.dir = path.join(stateDir, 'generated-image-archive');
    }
    config() {
        const a = fields(fields(fields(fields(this.cfg).socialV2).media).generatedImageArchive);
        return { enabled: a.enabled === true, retentionDays: limit(a.retentionDays, 1, 365, 30),
            cleanupIntervalHours: limit(a.cleanupIntervalHours, 1, 168, 24) };
    }
    start(store) {
        archives.set(this.cfg, this);
        archives.set(store, this);
        return () => {
            this.closed = true;
            archives.delete(store);
            archives.delete(this.cfg);
            return this.sweep;
        };
    }
    maintain() {
        if (!this.sweep && Date.now() - this.lastCleanupAt >= this.config().cleanupIntervalHours * 3600000) {
            this.lastCleanupAt = Date.now();
            void this.prune().catch(this.warn);
        }
    }
    async directory(create = false) {
        if (create)
            await fs.mkdir(this.dir, { recursive: true, mode: 0o700 });
        try {
            const info = await fs.lstat(this.dir);
            if (!info.isDirectory() || info.isSymbolicLink())
                throw Error('不安全的归档目录');
            return true;
        }
        catch (e) {
            if (!missing(e))
                throw e;
            return false;
        }
    }
    isRevoked(key, id) { return this.revoked.has(token(this.account(), key, id)); }
    active(hash, key, id) {
        return !!hash && !this.closed && this.config().enabled && !this.revoked.has(hash) && hash === token(this.account(), key, id);
    }
    async record(key, id, data, account = this.account()) {
        const hash = token(account, key, id);
        if (!this.active(hash, key, id) || !data.length || data.length > 25 * MB)
            return;
        try {
            await this.directory(true);
            const tmp = path.join(this.dir, hash + '.' + randomUUID() + '.tmp');
            const dest = path.join(this.dir, hash + '.img');
            try {
                await fs.writeFile(tmp, data, { flag: 'wx', mode: 0o600 });
                if (!this.active(hash, key, id))
                    return;
                await fs.link(tmp, dest);
                this.maintain();
                if (!this.active(hash, key, id))
                    await fs.unlink(dest);
            }
            finally {
                await fs.unlink(tmp).catch(e => { if (!missing(e))
                    throw e; });
            }
        }
        catch {
            this.warn();
        }
    }
    async recall(key, id) {
        const hash = token(this.account(), key, id);
        if (!hash)
            return;
        const now = Date.now();
        for (const [id, at] of this.revoked) {
            if (now - at < DAY)
                break;
            this.revoked.delete(id);
        }
        this.revoked.delete(hash);
        this.revoked.set(hash, now);
        try {
            if (await this.directory())
                await fs.unlink(path.join(this.dir, hash + '.img'));
        }
        catch (e) {
            if (!missing(e))
                this.warn();
        }
    }
    async lookup(key, id) {
        const hash = token(this.account(), key, id);
        if (!this.active(hash, key, id))
            return [];
        this.maintain();
        try {
            if (await this.directory()) {
                const st = await fs.lstat(path.join(this.dir, hash + '.img'));
                if (st.isFile() && st.nlink === 1 && Date.now() - st.mtimeMs < this.config().retentionDays * DAY && this.active(hash, key, id))
                    return [{ kind: 'image', file: 'generated-image:' + id + ':' + hash }];
            }
        }
        catch (e) {
            if (!missing(e))
                this.warn();
        }
        return [];
    }
    async readChecked(file, maxBytes) {
        const before = await fs.lstat(file);
        if (!before.isFile() || before.nlink !== 1 || !(before.size <= Math.min(maxBytes, 25 * MB)))
            return null;
        const handle = await fs.open(file, 'r');
        try {
            const info = await handle.stat();
            if (info.ino !== before.ino || info.dev !== before.dev || info.size !== before.size || info.nlink !== 1)
                return null;
            const data = await handle.readFile();
            return data.length === info.size && !this.expired(false, info.mtimeMs) ? data : null;
        }
        finally {
            await handle.close();
        }
    }
    async read(key, ref, maxBytes) {
        const [, id = '', hash = ''] = ref.split(':');
        if (!this.active(hash, key, id) || ref !== 'generated-image:' + id + ':' + hash)
            return null;
        try {
            if (!(await this.directory()))
                return null;
            const data = await this.readChecked(path.join(this.dir, hash + '.img'), maxBytes);
            return this.active(hash, key, id) ? data : null;
        }
        catch (e) {
            if (!missing(e))
                this.warn();
            return null;
        }
    }
    prune() {
        return this.sweep ??= this.scan(true).finally(() => { this.sweep = undefined; });
    }
    expired(temp, mtime) {
        return Date.now() - mtime >= (temp ? 3600000 : this.config().retentionDays * DAY);
    }
    async scan(clean = false) {
        let removed = 0, freedBytes = 0, count = 0, totalBytes = 0;
        if (await this.directory()) {
            for await (const item of await fs.opendir(this.dir)) {
                if (this.closed)
                    break;
                if (!item.isFile() || !/^[a-f0-9]{64}\.(?:img|[a-f0-9-]{36}\.tmp)$/.test(item.name))
                    continue;
                const file = path.join(this.dir, item.name);
                try {
                    const st = await fs.lstat(file);
                    if (!st.isFile())
                        continue;
                    const temp = item.name.endsWith('.tmp');
                    if (clean && this.expired(temp, st.mtimeMs)) {
                        await fs.unlink(file);
                        removed++;
                        freedBytes += st.size;
                    }
                    else if (!temp) {
                        count++;
                        totalBytes += st.size;
                    }
                }
                catch (e) {
                    if (!missing(e))
                        throw e;
                }
            }
        }
        if (clean)
            this.lastCleanupAt = Date.now();
        return { removed, freedBytes, stats: { ...this.config(), count, totalBytes, lastCleanupAt: this.lastCleanupAt } };
    }
}
