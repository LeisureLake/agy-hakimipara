/**
 * 宿主侧严格单群只读战绩统计模块 (src/v5/group-recap-stats.js)
 *
 * 仅供插件沙箱经由活跃群租约（activeGroupSessions）受控调用：
 * - 强制限定当前活跃 QQ 群，私聊/桌宠/跨群一律返回 null；
 * - 异步检测文件并只读打开 memory-v2.sqlite 与 slang.json，绝不读取 dm_* 私聊字段与 user_id。
 */
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import fs from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
function cleanText(raw, maxLen) {
    return String(raw ?? '')
        .replace(/[\r\n\t\[\]<>]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, maxLen);
}
function parseGroupId(sessionKey) {
    const m = /^(?:qq:)?group:([1-9]\d{4,18})$/.exec(String(sessionKey ?? '').trim());
    return m ? m[1] : '';
}
async function fileReadable(filePath) {
    try {
        const stat = await fs.lstat(filePath);
        return stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1;
    }
    catch {
        return false;
    }
}
async function readGroupSlang(stateDir, groupId, limit) {
    try {
        const file = path.join(stateDir, 'slang.json');
        if (!await fileReadable(file))
            return [];
        const raw = JSON.parse(await fs.readFile(file, 'utf8'));
        const list = Array.isArray(raw) ? raw : Array.isArray(raw?.entries) ? raw.entries : [];
        const scopes = new Set([`qq:group:${groupId}`, `group:${groupId}`]);
        return list
            .filter((e) => e && e.status === 'confirmed' && (e.visibility === undefined || e.visibility === 'public') && scopes.has(String(e.scope || '').toLowerCase()) && e.content)
            .sort((a, b) => (Number(b.count) || 0) - (Number(a.count) || 0))
            .slice(0, limit)
            .map((e) => cleanText(e.content, 16))
            .filter(Boolean);
    }
    catch {
        return [];
    }
}
function queryProfileFallback(db, groupId, limit) {
    if (!isMainThread) {
        try {
            const sum = db
                .prepare(`SELECT SUM(COALESCE(msg_count, 0)) AS totalMsgs, COUNT(*) AS activeCnt
           FROM member_profiles
           WHERE group_id = ? AND (COALESCE(msg_count, 0) > 0 OR COALESCE(interaction_count, 0) > 0)`)
                .get(groupId);
            const rows = db
                .prepare(`SELECT COALESCE(NULLIF(TRIM(nickname), ''), '匿名群友') AS name,
                  COALESCE(msg_count, 0) AS msgs,
                  COALESCE(interaction_count, 0) AS inters
           FROM member_profiles
           WHERE group_id = ? AND (COALESCE(msg_count, 0) > 0 OR COALESCE(interaction_count, 0) > 0)
           ORDER BY msgs DESC, inters DESC, name ASC
           LIMIT ?`)
                .all(groupId, limit);
            if (!rows.length)
                return null;
            const members = rows.map((r) => ({
                name: cleanText(r.name, 20),
                count: Number(r.msgs) || Number(r.inters) || 0,
            }));
            const fallbackTotal = members.reduce((acc, m) => acc + m.count, 0);
            return {
                totalMessages: Number(sum?.totalMsgs) || fallbackTotal,
                activeMembers: Number(sum?.activeCnt) || members.length,
                topMembers: members,
            };
        }
        catch {
            return null;
        }
    }
    return null;
}
function queryRawWindow(db, s1, s2, startMs, endMs, topLimit) {
    if (!isMainThread) {
        const totalRow = db
            .prepare(`SELECT COUNT(*) AS total, COUNT(DISTINCT COALESCE(NULLIF(TRIM(nickname), ''), '匿名群友')) AS activeMembers
         FROM raw_events WHERE scope IN (?, ?) AND is_self = 0 AND created_at >= ? AND created_at < ?`)
            .get(s1, s2, startMs, endMs);
        const topRows = db
            .prepare(`SELECT COALESCE(NULLIF(TRIM(nickname), ''), '匿名群友') AS name, COUNT(*) AS cnt
         FROM raw_events WHERE scope IN (?, ?) AND is_self = 0 AND created_at >= ? AND created_at < ?
         GROUP BY name ORDER BY cnt DESC, name ASC LIMIT ?`)
            .all(s1, s2, startMs, endMs, topLimit);
        const peakRow = db
            .prepare(`SELECT CAST(((created_at + 28800000) / 3600000) % 24 AS INTEGER) AS hr, COUNT(*) AS cnt
         FROM raw_events WHERE scope IN (?, ?) AND is_self = 0 AND created_at >= ? AND created_at < ?
         GROUP BY hr ORDER BY cnt DESC LIMIT 1`)
            .get(s1, s2, startMs, endMs);
        return {
            totalMessages: Number(totalRow?.total) || 0,
            activeMembers: Number(totalRow?.activeMembers) || 0,
            topMembers: topRows.map((r) => ({ name: cleanText(r.name, 20), count: Number(r.cnt) || 0 })),
            peakHour: peakRow && peakRow.hr != null ? Number(peakRow.hr) : null,
        };
    }
    throw Error("recap requires a worker");
}
function queryPublicFacts(db, s1, s2, startMs, endMs, limit) {
    if (!isMainThread) {
        // Minimal legacy databases lack owner_uid. When present, only unowned cards can be shared.
        const columns = new Set(db.prepare('PRAGMA table_info(memory_facts)').all().map(row => row.name));
        const owner = columns.has('owner_uid') ? " AND owner_uid=''" : '';
        const visible = "archived=0 AND no_inject=0 AND visibility='public' AND kind='fact'" + owner;
        const sql = 'SELECT content FROM memory_facts WHERE scope IN (?, ?) AND ' + visible;
        const order = ' ORDER BY importance DESC, hits DESC, updated_at DESC LIMIT ?';
        const rows = db.prepare(sql + ' AND updated_at >= ? AND updated_at < ?' + order)
            .all(s1, s2, startMs, endMs, limit);
        if (rows.length)
            return rows;
        return db.prepare(sql + order).all(s1, s2, limit);
    }
    throw Error('recap requires a worker');
}
async function readStats(stateDir, sessionKey, opts = {}) {
    const groupId = parseGroupId(sessionKey);
    const dbPath = stateDir ? path.join(stateDir, 'memory-v2.sqlite') : '';
    if (!groupId || !dbPath || !(await fileReadable(dbPath)))
        return null;
    const now = Date.now();
    const startMs = Number.isFinite(Number(opts.startMs)) ? Number(opts.startMs) : now - 30 * 86_400_000;
    const endMs = Number.isFinite(Number(opts.endMs)) ? Number(opts.endMs) : now + 1000;
    const topLimit = Math.trunc(Math.max(1, Math.min(10, Number(opts.topMembers) || 5)));
    const factLimit = Math.trunc(Math.max(1, Math.min(8, Number(opts.maxFacts) || 5)));
    const s1 = `qq:group:${groupId}`;
    const s2 = `group:${groupId}`;
    if (!isMainThread) {
        let db = null;
        try {
            db = new DatabaseSync(dbPath, { readOnly: true });
            const raw = queryRawWindow(db, s1, s2, startMs, endMs, topLimit);
            const factRows = queryPublicFacts(db, s1, s2, startMs, endMs, factLimit);
            const fb = raw.totalMessages === 0 ? queryProfileFallback(db, groupId, topLimit) : null;
            const slangs = await readGroupSlang(stateDir, groupId, 5);
            return {
                ...(fb ?? raw),
                peakHour: raw.peakHour,
                highlights: factRows.map((r) => cleanText(r.content, 48)).filter(Boolean),
                slangs,
                fallbackProfileMode: Boolean(fb),
            };
        }
        catch {
            return null;
        }
        finally {
            db?.close();
        }
    }
    return null;
}
if (!isMainThread && workerData?.type === 'hakimi-group-recap') {
    const { stateDir, sessionKey, opts } = workerData;
    void readStats(stateDir, sessionKey, opts).then(result => parentPort?.postMessage(result));
}
// On-demand only. A misbehaving plugin cannot accumulate unlimited readers.
let readers = 0;
export async function queryGroupRecapStats(stateDir, sessionKey, opts = {}) {
    if (!stateDir || !parseGroupId(sessionKey) || readers >= 4)
        return null;
    const { startMs, endMs, topMembers, maxFacts } = opts;
    readers++;
    let worker;
    try {
        worker = new Worker(new URL(import.meta.url), {
            workerData: { type: 'hakimi-group-recap', stateDir, sessionKey, opts: { startMs, endMs, topMembers, maxFacts } },
        });
        const current = worker;
        return await new Promise(resolve => {
            const timeout = setTimeout(() => resolve(null), 1500);
            current.once('message', resolve);
            current.once('error', () => resolve(null));
            current.once('exit', () => { clearTimeout(timeout); resolve(null); });
        });
    }
    catch {
        return null;
    }
    finally {
        await worker?.terminate();
        readers--;
    }
}
export function handleHostRecapCall(msg, sandboxHomeDir, pending, connected, reply) {
    if (!msg || msg.hostCallId == null || msg.hostMethod !== 'getGroupRecapStats')
        return false;
    const lease = msg.params?.recapLease;
    const id = typeof lease?.id === 'number' ? lease.id : -1;
    const rpc = pending.get(id);
    if (!rpc?.recapLease || lease?.key !== rpc.recapLease || msg.params?.sessionKey !== rpc.leasedGroupKey ||
        !sandboxHomeDir || path.basename(sandboxHomeDir) !== 'plugin-sandbox-home' || !connected()) {
        reply(null);
        return true;
    }
    const stateDir = path.dirname(path.resolve(sandboxHomeDir));
    void queryGroupRecapStats(stateDir, rpc.leasedGroupKey, msg.params)
        .then(result => reply(connected() && pending.get(id) === rpc ? result : null), () => reply(null));
    return true;
}
