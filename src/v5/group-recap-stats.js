/**
 * 宿主侧严格单群只读战绩统计模块 (src/v5/group-recap-stats.js)
 *
 * 仅供插件沙箱经由活跃群租约（activeGroupSessions）受控调用：
 * - 强制限定当前活跃 QQ 群，私聊/桌宠/跨群一律返回 null；
 * - 异步检测文件并只读打开 memory-v2.sqlite 与 slang.json，绝不读取 dm_* 私聊字段与 user_id。
 */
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
        await fs.access(filePath);
        return true;
    }
    catch {
        return false;
    }
}
async function readGroupSlang(stateDir, groupId, limit) {
    try {
        const raw = JSON.parse(await fs.readFile(path.join(stateDir, 'slang.json'), 'utf8'));
        const list = Array.isArray(raw) ? raw : Array.isArray(raw?.entries) ? raw.entries : [];
        const scopes = new Set([`qq:group:${groupId}`, `group:${groupId}`]);
        return list
            .filter((e) => e && e.status === 'confirmed' && scopes.has(String(e.scope || '').toLowerCase()) && e.content)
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
    try {
        const sum = db
            .prepare(`SELECT SUM(COALESCE(msg_count, 0)) AS totalMsgs, COUNT(*) AS activeCnt
         FROM member_profiles
         WHERE group_id = ? AND (COALESCE(msg_count, 0) > 0 OR COALESCE(interaction_count, 0) > 0)`)
            .get(groupId);
        const rows = db
            .prepare(`SELECT COALESCE(NULLIF(TRIM(nickname), ''), '匿名群友') AS name,
                COALESCE(msg_count, 0) AS msgs,
                COALESCE(interaction_count, 0) AS inters,
                COALESCE(summary, '') AS summary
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
            summary: cleanText(r.summary, 28),
        }));
        const fallbackTotal = members.reduce((acc, m) => acc + m.count, 0);
        return {
            totalMessages: Number(sum?.totalMsgs) || fallbackTotal,
            activeMembers: Number(sum?.activeCnt) || members.length,
            members,
        };
    }
    catch {
        return null;
    }
}
function queryRawWindow(db, s1, s2, startMs, endMs, topLimit) {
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
function queryPublicFacts(db, s1, s2, startMs, endMs, limit) {
    const windowed = db
        .prepare(`SELECT content FROM memory_facts
       WHERE scope IN (?, ?) AND COALESCE(archived, 0) = 0 AND COALESCE(no_inject, 0) = 0
         AND COALESCE(visibility, 'public') <> 'dm' AND updated_at >= ? AND updated_at < ?
       ORDER BY importance DESC, hits DESC, updated_at DESC LIMIT ?`)
        .all(s1, s2, startMs, endMs, limit);
    if (windowed.length)
        return windowed;
    return db
        .prepare(`SELECT content FROM memory_facts
       WHERE scope IN (?, ?) AND COALESCE(archived, 0) = 0 AND COALESCE(no_inject, 0) = 0
         AND COALESCE(visibility, 'public') <> 'dm'
       ORDER BY importance DESC, hits DESC, updated_at DESC LIMIT ?`)
        .all(s1, s2, limit);
}
export async function queryGroupRecapStats(stateDir, sessionKey, opts = {}) {
    const groupId = parseGroupId(sessionKey);
    const dbPath = stateDir ? path.join(stateDir, 'memory-v2.sqlite') : '';
    if (!groupId || !dbPath || !(await fileReadable(dbPath)))
        return null;
    const now = Date.now();
    const startMs = Number.isFinite(Number(opts.startMs)) ? Number(opts.startMs) : now - 30 * 86_400_000;
    const endMs = Number.isFinite(Number(opts.endMs)) ? Number(opts.endMs) : now + 1000;
    const topLimit = Math.max(1, Math.min(10, Number(opts.topMembers) || 5));
    const factLimit = Math.max(1, Math.min(8, Number(opts.maxFacts) || 5));
    const s1 = `qq:group:${groupId}`;
    const s2 = `group:${groupId}`;
    let db = null;
    try {
        db = new DatabaseSync(dbPath, { readOnly: true });
        const raw = queryRawWindow(db, s1, s2, startMs, endMs, topLimit);
        const factRows = queryPublicFacts(db, s1, s2, startMs, endMs, factLimit);
        const fb = raw.totalMessages === 0 ? queryProfileFallback(db, groupId, topLimit) : null;
        const slangs = await readGroupSlang(stateDir, groupId, 5);
        return {
            totalMessages: fb ? fb.totalMessages : raw.totalMessages,
            activeMembers: fb ? fb.activeMembers : raw.activeMembers,
            topMembers: fb ? fb.members : raw.topMembers,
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
export function handleHostRecapCall(proc, msg, sandboxHomeDir, canonicalGroupLeaseKey, activeGroupSessions, writeChildStdin) {
    if (!msg || msg.hostCallId == null || msg.hostMethod !== 'getGroupRecapStats')
        return false;
    const reqLeaseKey = canonicalGroupLeaseKey(msg.params?.sessionKey);
    const allowed = Boolean(reqLeaseKey) && (activeGroupSessions.get(reqLeaseKey) || 0) > 0;
    const stateDir = sandboxHomeDir ? path.dirname(path.resolve(sandboxHomeDir)) : '';
    void (allowed && stateDir ? queryGroupRecapStats(stateDir, reqLeaseKey, msg.params || {}) : Promise.resolve(null))
        .then((result) => writeChildStdin(proc, { hostReplyId: msg.hostCallId, ok: true, result }));
    return true;
}
