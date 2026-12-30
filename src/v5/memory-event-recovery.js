import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { parsePlatformKey } from '../platform-key.js';
const maxQueue = 1024;
const lifetime = 7 * 86400_000;
const digest = (s) => createHash('sha256').update(s).digest('hex');
const validName = /^\d{16}-[a-f0-9]{64}-[wq]-[a-f0-9]{64}\.pending$/;
const code = (err) => err?.code;
function identify(runtime, scope) {
    const bot = runtime.getSelfAccount?.(scope);
    const role = runtime.getRoleName?.(scope);
    if (runtime.getSelfAccount && !bot)
        return '';
    return digest(JSON.stringify([scope, bot, role]));
}
function entry(runtime, input, messageId) {
    const identity = identify(runtime, input.scope);
    const id = digest(JSON.stringify([identity, input.scope, input.userId, messageId || randomUUID()]));
    return { id, identity, received: Date.now(), input };
}
function expired(runtime, item, group, uid) {
    if (Date.now() - item.received >= lifetime)
        return true;
    const barrier = runtime.db.prepareCached('SELECT deleted_at FROM profile_deletion_barriers WHERE group_id=? AND user_id=?').get(group, uid);
    return !!barrier && item.received <= barrier.deleted_at;
}
// Only opaque delivery ids are retained. The receipt and every event side effect
// share the caller's transaction. A pending file can outlive COMMIT.
function claim(runtime, item) {
    const db = runtime.db;
    db.exec(`CREATE TABLE IF NOT EXISTS raw_event_receipts(
    delivery TEXT PRIMARY KEY, accepted INTEGER NOT NULL
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS raw_receipt_time ON raw_event_receipts(accepted)`);
    db.prepareCached(`DELETE FROM raw_event_receipts WHERE delivery IN
     (SELECT delivery FROM raw_event_receipts WHERE accepted<? ORDER BY accepted LIMIT 32)`).run(Date.now() - lifetime);
    return !!db.prepareCached('INSERT OR IGNORE INTO raw_event_receipts(delivery,accepted) VALUES(?,?)')
        .run(item.id, item.received).changes;
}
function ready(runtime, item) {
    const { scope } = item.input;
    if (Date.now() - item.received >= lifetime)
        return 'discard';
    const policy = runtime.replayPolicy;
    if (policy) {
        const key = parsePlatformKey(scope);
        if (!key || policy.enabled() === false || policy.excluded(scope))
            return 'discard';
        if (!policy.allowed(key.kind, key.id, key.platform))
            return 'discard';
    }
    const current = identify(runtime, scope);
    if (!current)
        return 'busy';
    return current === item.identity ? 'ok' : 'discard';
}
function insert(runtime, item, event, apply) {
    const { db } = runtime;
    const timeout = Number(db.prepareCached('PRAGMA busy_timeout').get()?.timeout);
    db.exec('PRAGMA busy_timeout=0');
    try {
        try {
            db.exec('BEGIN IMMEDIATE');
        }
        catch (error) {
            if (error.errcode === 5)
                return 'busy';
            throw error;
        }
        try {
            const blocked = expired(runtime, item, event.profileGid, event.uid);
            if (!blocked && claim(runtime, item))
                apply(event);
            db.exec('COMMIT');
            return blocked ? 'discard' : 'done';
        }
        catch (error) {
            if (db.isTransaction)
                db.exec('ROLLBACK');
            throw error;
        }
    }
    finally {
        db.exec('PRAGMA busy_timeout=' + timeout);
    }
}
async function checkDir(dir) {
    const st = await fs.lstat(dir);
    if (!st.isDirectory() || st.isSymbolicLink())
        throw Error('pending directory');
}
async function list(dir) {
    try {
        await checkDir(dir);
        const names = (await fs.readdir(dir)).filter(s => s.endsWith('.pending')).sort();
        if (!names.every(s => validName.test(s)) || names.length > maxQueue)
            throw Error('pending entries');
        return names;
    }
    catch (error) {
        if (code(error) === 'ENOENT')
            return [];
        throw error;
    }
}
async function stage(dir, order, item) {
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    await checkDir(dir);
    const text = JSON.stringify(item);
    if (Buffer.byteLength(text) > 16384)
        throw Error('event too large');
    const platform = item.input.scope.startsWith('wechat:') ? 'w' : 'q';
    const name = order + '-' + item.id + '-' + platform + '-' + digest(text) + '.pending';
    const tmp = path.join(dir, randomUUID() + '.tmp');
    try {
        await fs.writeFile(tmp, text, { mode: 0o600, flag: 'wx', flush: true });
        await fs.rename(tmp, path.join(dir, name));
    }
    catch (error) {
        await fs.rm(tmp, { force: true });
        throw error;
    }
    return name;
}
async function read(dir, name) {
    await checkDir(dir);
    const file = path.join(dir, name);
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.size > 16384)
        throw Error('event file');
    const text = await fs.readFile(file, 'utf8');
    if (!name.endsWith('-' + digest(text) + '.pending'))
        throw Error('event digest');
    const item = JSON.parse(text);
    if (name.split('-')[1] !== item.id || !Number.isSafeInteger(item.received) || !item.input.text)
        throw Error('event data');
    return item;
}
// One ordered lane per engine. Retries schedule at most one timer and never
// reserve the SQLite writer or leave busy_timeout changed across an await.
export function createEventRecovery(runtime, normalize, apply) {
    const dir = runtime.dbPath + '.pending';
    const { state, log } = runtime;
    let pending;
    let order = 0;
    let queued = 0;
    let retry;
    let delay = 40;
    let reported = false;
    let serial = Promise.resolve();
    function schedule() {
        if (retry || state.closed)
            return;
        const { promise, resolve } = Promise.withResolvers();
        const timer = setTimeout(() => {
            retry = undefined;
            resolve(enqueue(drain));
        }, delay);
        timer.unref();
        retry = { timer, finished: promise, ms: delay };
        delay = Math.min(1000, delay * 2);
    }
    // Share the existing 40/80/160 ms retries. Do not hold the ordered lane
    // while wake intake awaits a short lock, or delay sustained-lock fallback.
    async function waitForCommit(id) {
        for (let attempts = 0; attempts < 3 && retry && retry.ms <= 160; attempts++) {
            if (state.closed || !pending?.some(name => name.split('-')[1] === id))
                return;
            retry.timer.ref();
            await retry.finished;
        }
    }
    function enqueue(job) {
        serial = serial.then(job).catch(() => {
            if (!reported)
                log('[memory-sqlite] L0 待补队列异常，保留未确认记录，请检查文件、权限与磁盘');
            reported = true;
            schedule();
        });
        return serial;
    }
    async function load() {
        if (!pending) {
            pending = await list(dir);
            order = Number(pending.at(-1)?.slice(0, 16) || 0);
        }
        return pending;
    }
    async function drain() {
        const files = await load();
        // The WeChat and QQ accounts may become ready at different times.
        // Defer only the missing account, preserving FIFO within each platform.
        const waiting = new Set();
        for (let n = 0; n < 16 && files.length; n++) {
            const pos = files.findIndex(name => !waiting.has(name.split('-')[2]));
            if (pos < 0)
                break;
            const name = files[pos];
            const item = await read(dir, name);
            if (state.closed)
                return;
            const gate = ready(runtime, item);
            if (gate === 'busy') {
                waiting.add(name.split('-')[2]);
                continue;
            }
            const event = normalize(item.input);
            if (!event)
                throw Error('event data');
            const result = gate === 'ok' ? insert(runtime, item, event, apply) : 'discard';
            if (result === 'busy')
                return schedule();
            if (result === 'discard')
                log('[memory-sqlite] 已取消失效的 L0 待补记录');
            await fs.unlink(path.join(dir, name));
            files.splice(pos, 1);
            delay = 40;
        }
        if (files.length)
            schedule();
        else
            reported = false;
    }
    enqueue(drain);
    return async function submit(input, messageId) {
        if (queued >= maxQueue)
            throw Error('L0 待补队列已满');
        const item = entry(runtime, input, messageId);
        queued++;
        let accepted = false;
        try {
            await enqueue(async () => {
                const files = await load();
                if (state.closed)
                    return;
                const event = normalize(input);
                if (!event)
                    return;
                if (item.identity !== identify(runtime, input.scope)) {
                    log('[memory-sqlite] 会话身份已变化，取消 L0 写入');
                    return;
                }
                if (files.some(name => name.split('-')[1] === item.id) ||
                    (!files.length && insert(runtime, item, event, apply) !== 'busy')) {
                    accepted = true;
                    return;
                }
                if (!item.identity || files.length >= maxQueue)
                    return;
                order = Math.max(order + 1, Date.now() * 1000);
                files.push(await stage(dir, order, item));
                accepted = true;
                if (!retry)
                    log('[memory-sqlite] L0 事件已暂存，等待自动补写');
                schedule();
            });
            if (accepted && retry)
                await waitForCommit(item.id);
        }
        finally {
            queued--;
        }
        if (!accepted)
            throw Error('L0 待补未持久化');
    };
}
