/**
 * 宿主侧严格单群只读战绩统计模块 (src/v5/group-recap-stats.js)
 *
 * 仅供插件沙箱经由活跃群租约（activeGroupSessions）受控调用：
 * - 强制限定当前活跃 QQ 群，私聊/桌宠/跨群一律返回 null；
 * - 异步检测文件并只读打开 memory-v2.sqlite 与 slang.json，绝不读取 dm_* 私聊字段与 user_id。
 */
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import fs from 'node:fs/promises';
import { looksLikeImageBuffer } from '../safe-fetch.js';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { extractGroupInsights } from './group-recap-insights.js';
const STOP_WORDS = new Set([
    '这个', '那个', '什么', '怎么', '为什么', '可以', '不是', '就是', '还是', '但是', '因为', '所以',
    '如果', '已经', '现在', '时候', '东西', '一下', '一个', '没有', '感觉', '觉得', '应该', '知道',
    '真的', '确实', '哈哈', '哈哈哈', '哈哈哈哈', '不过', '然后', '可能', '比较', '自己', '我们', '你们',
    '他们', '大家', '今天', '明天', '昨天', '晚上', '早上', '中午', '直接', '出来', '进去', '起来', '一点',
    '有点', '这么', '那么', '怎么说', '看看', '图片', '语音', '表情', '视频', '转发', '消息', '回复',
]);
const GROUP_SCOPE = "scope IN (?, ?) AND (group_id = '' OR scope IN ('group:' || group_id, 'qq:group:' || group_id))";
const BASE_WHERE = GROUP_SCOPE + ' AND is_self = 0 AND created_at >= ? AND created_at < ?';
const NAME_EXPR = "COALESCE(NULLIF(TRIM(nickname), ''), '匿名群友')";
const BJ_HOUR_EXPR = 'CAST(((created_at + 28800000) / 3600000) % 24 AS INTEGER)';
function cleanText(raw, maxLen) {
    return String(raw ?? '').replace(/[\r\n\t\[\]<>]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maxLen);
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
    const publicTerms = new Set();
    const slangs = [];
    try {
        const file = path.join(stateDir, 'slang.json');
        if (!await fileReadable(file))
            return { slangs, publicTerms };
        const raw = JSON.parse(await fs.readFile(file, 'utf8'));
        const list = Array.isArray(raw) ? raw : Array.isArray(raw?.entries) ? raw.entries : [];
        const scopes = new Set([`qq:group:${groupId}`, `group:${groupId}`]);
        const confirmed = list.filter(e => e && e.status === 'confirmed' && typeof e.scope === 'string' &&
            scopes.has(e.scope.toLowerCase()) && typeof e.content === 'string' && !e.owner_uid && !e.no_inject && !e.archived);
        confirmed.sort((a, b) => (Number(b.count) || 0) - (Number(a.count) || 0));
        for (const entry of confirmed) {
            const term = cleanText(entry.content, 16);
            if (!term || (entry.visibility !== undefined && entry.visibility !== 'public'))
                continue;
            // Legacy confirmed entries without visibility remain in the same-group glossary only.
            if (slangs.length < limit)
                slangs.push(term);
            if (entry.visibility === 'public' && entry.content === term)
                publicTerms.add(term);
        }
    }
    catch {
        return { slangs: [], publicTerms: new Set() };
    }
    return { slangs, publicTerms };
}
function assignMemberBadge(m, index) {
    const rules = [
        [index === 0, '水群龙王'],
        [(m.nightCount ?? 0) >= 5 && (m.nightCount ?? 0) * 3 >= m.count, '午夜电台'],
        [(m.morningCount ?? 0) >= 5 && (m.morningCount ?? 0) * 3 >= m.count, '早八战神'],
        [(m.avgChars ?? 0) >= 28 && m.count >= 5, '论文大师'],
        [(m.avgChars ?? 0) > 0 && (m.avgChars ?? 0) <= 6 && m.count >= 10, '惜字如金'],
        [index === 1, '银牌话痨'],
        [index === 2, '铜牌捧哏'],
    ];
    return rules.find(([hit]) => hit)?.[1] ?? '活跃骨干';
}
function collectRowTokens(rawText, wordFreq, phraseFreq) {
    const text = String(rawText ?? '').replace(/\[CQ:[^\]]+\]/g, ' ').replace(/https?:\/\/\S+/gi, ' ').replace(/\s+/g, ' ').trim();
    if (!text)
        return;
    if (text.length >= 2 && text.length <= 16 && !/^[\d\s\p{P}]+$/u.test(text)) {
        phraseFreq.set(text, (phraseFreq.get(text) ?? 0) + 1);
    }
    const seen = new Set();
    for (const rawTok of text.match(/[\u4e00-\u9fa5]{2,5}|[A-Za-z][A-Za-z0-9_-]{2,12}/g) ?? []) {
        const tok = rawTok.length <= 5 ? rawTok : rawTok.toLowerCase();
        if (STOP_WORDS.has(tok) || seen.has(tok))
            continue;
        seen.add(tok);
        wordFreq.set(tok, (wordFreq.get(tok) ?? 0) + 1);
    }
}
function extractTopWordsAndRepeater(rows, publicTerms) {
    const wordFreq = new Map();
    const phraseFreq = new Map();
    for (const r of rows)
        collectRowTokens(r.text, wordFreq, phraseFreq);
    const topWords = [...wordFreq.entries()].filter(([word, c]) => publicTerms.has(word) && c >= 2).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 14)
        .map(([word, count]) => ({ word: cleanText(word, 14), count }));
    const topPhrase = [...phraseFreq.entries()].filter(([, c]) => c >= 3).sort((a, b) => b[1] - a[1])[0];
    return { topWords, repeater: topPhrase ? { phrase: publicTerms.has(topPhrase[0]) ? topPhrase[0] : '已隐藏', count: topPhrase[1] } : undefined };
}
function queryProfileFallback(db, groupId, limit) {
    if (!isMainThread) {
        try {
            const sum = db.prepare(`SELECT SUM(COALESCE(msg_count, 0)) AS totalMsgs, COUNT(*) AS activeCnt FROM member_profiles
         WHERE group_id = ? AND (COALESCE(msg_count, 0) > 0 OR COALESCE(interaction_count, 0) > 0)`).get(groupId);
            const rows = db.prepare(`SELECT ${NAME_EXPR} AS name, COALESCE(msg_count, 0) AS msgs, COALESCE(interaction_count, 0) AS inters
         FROM member_profiles WHERE group_id = ? AND (COALESCE(msg_count, 0) > 0 OR COALESCE(interaction_count, 0) > 0)
         ORDER BY msgs DESC, inters DESC, name ASC LIMIT ?`).all(groupId, limit);
            if (!rows.length)
                return null;
            const members = rows.map((r, i) => {
                const m = { name: cleanText(r.name, 20), count: Number(r.msgs) || Number(r.inters) || 0 };
                m.badge = assignMemberBadge(m, i);
                return m;
            });
            return {
                totalMessages: Number(sum?.totalMsgs) || members.reduce((a, m) => a + m.count, 0),
                activeMembers: Number(sum?.activeCnt) || members.length,
                rankedMembers: members,
            };
        }
        catch {
            return null;
        }
    }
    throw Error('recap requires a worker');
}
function queryDistributions(db, s1, s2, startMs, endMs) {
    if (!isMainThread) {
        const hourlyDist = new Array(24).fill(0);
        const hourRows = db.prepare(`SELECT ${BJ_HOUR_EXPR} AS hr, COUNT(*) AS cnt FROM raw_events WHERE ${BASE_WHERE} GROUP BY hr`).all(s1, s2, startMs, endMs);
        let peakHour = null;
        let peakCnt = 0;
        for (const r of hourRows) {
            const h = Number(r.hr);
            const c = Number(r.cnt) || 0;
            if (h >= 0 && h < 24) {
                hourlyDist[h] = c;
                if (c > peakCnt) {
                    peakCnt = c;
                    peakHour = h;
                }
            }
        }
        const monthRows = db.prepare(`SELECT strftime('%Y-%m', (created_at + 28800000) / 1000, 'unixepoch') AS ym, COUNT(*) AS cnt
       FROM raw_events WHERE ${BASE_WHERE} GROUP BY ym ORDER BY ym ASC LIMIT 12`).all(s1, s2, startMs, endMs);
        const monthlyDist = monthRows.filter((r) => typeof r.ym === 'string' && r.ym).map((r) => ({ label: String(r.ym), count: Number(r.cnt) || 0 }));
        return { hourlyDist, peakHour, monthlyDist };
    }
    throw Error('recap requires a worker');
}
function querySingleAward(db, cond, s1, s2, startMs, endMs) {
    if (!isMainThread) {
        const row = db.prepare(`SELECT ${NAME_EXPR} AS name, COUNT(*) AS cnt FROM raw_events WHERE ${BASE_WHERE} AND ${cond}
       GROUP BY name ORDER BY cnt DESC, name ASC LIMIT 1`).get(s1, s2, startMs, endMs);
        return row && Number(row.cnt) > 0 ? { name: cleanText(row.name, 20), count: Number(row.cnt) } : undefined;
    }
    throw Error('recap requires a worker');
}
function queryAwardsAndWords(db, s1, s2, startMs, endMs, publicTerms) {
    if (!isMainThread) {
        const nightOwl = querySingleAward(db, `${BJ_HOUR_EXPR} BETWEEN 0 AND 4`, s1, s2, startMs, endMs);
        const earlyBird = querySingleAward(db, `${BJ_HOUR_EXPR} BETWEEN 5 AND 8`, s1, s2, startMs, endMs);
        const questioner = querySingleAward(db, "(text LIKE '%？%' OR text LIKE '%?%' OR text LIKE '%怎么%' OR text LIKE '%为什么%')", s1, s2, startMs, endMs);
        const longRow = db.prepare(`SELECT ${NAME_EXPR} AS name, COUNT(*) AS cnt, ROUND(AVG(LENGTH(COALESCE(text, '')))) AS avgLen
       FROM raw_events WHERE ${BASE_WHERE} GROUP BY name HAVING cnt >= 5 ORDER BY avgLen DESC, cnt DESC LIMIT 1`).get(s1, s2, startMs, endMs);
        const longAvg = Number(longRow?.avgLen ?? 0);
        const longWriter = longAvg > 0 ? { name: cleanText(longRow?.name, 20), avgChars: longAvg, count: Number(longRow?.cnt ?? 0) } : undefined;
        const sampleRows = db.prepare(`SELECT ${NAME_EXPR} AS name, text, created_at FROM raw_events WHERE ${BASE_WHERE} ORDER BY created_at DESC, id DESC LIMIT 3500`).all(s1, s2, startMs, endMs);
        const { topWords, repeater } = extractTopWordsAndRepeater(sampleRows, publicTerms);
        const awards = {
            ...(nightOwl ? { nightOwl } : {}),
            ...(earlyBird ? { earlyBird } : {}),
            ...(questioner ? { questioner } : {}),
            ...(longWriter ? { longWriter } : {}),
            ...(repeater ? { repeater } : {}),
        };
        return { awards, topWords, ...extractGroupInsights(sampleRows, publicTerms) };
    }
    throw Error('recap requires a worker');
}
function toRankedMember(r, i) {
    const cnt = Number(r.cnt) || 0;
    const chars = Number(r.chars) || 0;
    const m = {
        name: cleanText(r.name, 20), count: cnt, chars, avgChars: cnt > 0 ? Math.round(chars / cnt) : 0,
        nightCount: Number(r.nightCnt) || 0, morningCount: Number(r.mornCnt) || 0,
    };
    m.badge = assignMemberBadge(m, i);
    return m;
}
function queryMemberRankings(db, s1, s2, startMs, endMs, topLimit) {
    if (!isMainThread) {
        const topRows = db.prepare(`SELECT ${NAME_EXPR} AS name, COUNT(*) AS cnt, SUM(LENGTH(COALESCE(text, ''))) AS chars,
              SUM(CASE WHEN ${BJ_HOUR_EXPR} BETWEEN 0 AND 4 THEN 1 ELSE 0 END) AS nightCnt,
              SUM(CASE WHEN ${BJ_HOUR_EXPR} BETWEEN 5 AND 8 THEN 1 ELSE 0 END) AS mornCnt
       FROM raw_events WHERE ${BASE_WHERE} GROUP BY name ORDER BY cnt DESC, chars DESC, name ASC LIMIT ?`).all(s1, s2, startMs, endMs, topLimit);
        const charRows = db.prepare(`SELECT ${NAME_EXPR} AS name, COUNT(*) AS cnt, SUM(LENGTH(COALESCE(text, ''))) AS chars
       FROM raw_events WHERE ${BASE_WHERE} GROUP BY name ORDER BY chars DESC, cnt DESC, name ASC LIMIT 5`).all(s1, s2, startMs, endMs);
        const rankedMembers = topRows.map(toRankedMember);
        const topCharMembers = charRows.map((r) => {
            const cnt = Number(r.cnt) || 0;
            const chars = Number(r.chars) || 0;
            return { name: cleanText(r.name, 20), chars, avgChars: cnt > 0 ? Math.round(chars / cnt) : 0, count: cnt };
        });
        return { rankedMembers, topCharMembers };
    }
    throw Error('recap requires a worker');
}
function queryRawWindow(db, s1, s2, startMs, endMs, topLimit, publicTerms) {
    if (!isMainThread) {
        const totalRow = db.prepare(`SELECT COUNT(*) AS total, SUM(LENGTH(COALESCE(text, ''))) AS totalChars,
              COUNT(DISTINCT ${NAME_EXPR}) AS activeMembers,
              COUNT(DISTINCT CAST((created_at + 28800000) / 86400000 AS INTEGER)) AS activeDays
       FROM raw_events WHERE ${BASE_WHERE}`).get(s1, s2, startMs, endMs);
        const botRow = db.prepare(`SELECT COUNT(*) AS cnt FROM raw_events WHERE ${GROUP_SCOPE} AND is_self = 1 AND created_at >= ? AND created_at < ?`).get(s1, s2, startMs, endMs);
        return {
            totalMessages: Number(totalRow?.total) || 0,
            totalChars: Number(totalRow?.totalChars) || 0,
            activeDays: Number(totalRow?.activeDays) || 0,
            activeMembers: Number(totalRow?.activeMembers) || 0,
            botReplies: Number(botRow?.cnt) || 0,
            ...queryMemberRankings(db, s1, s2, startMs, endMs, topLimit),
            ...queryDistributions(db, s1, s2, startMs, endMs),
            ...queryAwardsAndWords(db, s1, s2, startMs, endMs, publicTerms),
        };
    }
    throw Error('recap requires a worker');
}
function queryPublicFacts(db, s1, s2, startMs, endMs, limit) {
    if (!isMainThread) {
        const columns = new Set(db.prepare('PRAGMA table_info(memory_facts)').all().map((row) => row.name));
        const owner = columns.has('owner_uid') ? " AND owner_uid=''" : '';
        const visible = "archived=0 AND no_inject=0 AND visibility='public' AND kind='fact'" + owner;
        const sql = 'SELECT content FROM memory_facts WHERE scope IN (?, ?) AND ' + visible;
        const order = ' ORDER BY importance DESC, hits DESC, updated_at DESC LIMIT ?';
        const rows = db.prepare(sql + ' AND updated_at >= ? AND updated_at < ?' + order).all(s1, s2, startMs, endMs, limit);
        return rows.length ? rows : db.prepare(sql + order).all(s1, s2, limit);
    }
    throw Error('recap requires a worker');
}
async function readStats(stateDir, sessionKey, opts = {}) {
    if (!isMainThread) {
        const groupId = parseGroupId(sessionKey);
        const dbPath = stateDir ? path.join(stateDir, 'memory-v2.sqlite') : '';
        if (!groupId || !dbPath || !(await fileReadable(dbPath)))
            return null;
        const now = Date.now();
        const startMs = Number.isFinite(Number(opts.startMs)) ? Number(opts.startMs) : now - 30 * 86_400_000;
        const endMs = Number.isFinite(Number(opts.endMs)) ? Number(opts.endMs) : now + 1000;
        const topLimit = Math.trunc(Math.max(1, Math.min(10, Number(opts.topMembers) || 8)));
        const factLimit = Math.trunc(Math.max(1, Math.min(8, Number(opts.maxFacts) || 6)));
        const s1 = `qq:group:${groupId}`;
        const s2 = `group:${groupId}`;
        const { slangs, publicTerms } = await readGroupSlang(stateDir, groupId, 10);
        let db = null;
        try {
            db = new DatabaseSync(dbPath, { readOnly: true });
            const raw = queryRawWindow(db, s1, s2, startMs, endMs, topLimit, publicTerms);
            const factRows = queryPublicFacts(db, s1, s2, startMs, endMs, factLimit);
            const fb = raw.totalMessages === 0 ? queryProfileFallback(db, groupId, topLimit) : null;
            const topMembers = (fb ?? raw).rankedMembers.map(({ name, count }) => ({ name, count }));
            return { ...raw, ...(fb ?? {}), topMembers, highlights: factRows.map((r) => cleanText(r.content, 56)).filter(Boolean), slangs, fallbackProfileMode: Boolean(fb) };
        }
        catch {
            return null;
        }
        finally {
            db?.close();
        }
    }
    throw Error('recap requires a worker');
}
if (!isMainThread && workerData?.type === 'hakimi-group-recap') {
    const { stateDir, sessionKey, opts } = workerData;
    void readStats(stateDir, sessionKey, opts).then((result) => parentPort?.postMessage(result));
}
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
        return await new Promise((resolve) => {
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
const lastGroupImageAt = new Map();
function verifyRecapLease(msg, pending) {
    const lease = msg.params?.recapLease;
    const id = typeof lease?.id === 'number' ? lease.id : -1;
    const rpc = pending.get(id);
    const ok = Boolean(rpc?.recapLease) && lease?.key === rpc?.recapLease && msg.params?.sessionKey === rpc?.leasedGroupKey;
    return ok && rpc ? { id, rpc } : null;
}
function dispatchHostImage(msg, pending, connected, sendGroupImage, reply) {
    const verified = verifyRecapLease(msg, pending);
    const b64 = typeof msg.params?.base64 === 'string' ? msg.params.base64.trim() : '';
    const now = Date.now();
    if (!verified || typeof sendGroupImage !== 'function' || !connected())
        return reply(false);
    if (b64.length <= 32 || b64.length > 5_600_000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)
        || !looksLikeImageBuffer(Buffer.from(b64.slice(0, 32), 'base64')))
        return reply(false);
    const key = verified.rpc.leasedGroupKey;
    if (now - (lastGroupImageAt.get(key) ?? 0) < 8000)
        return reply(false);
    for (const [group, stamp] of lastGroupImageAt) {
        if (now - stamp < 8000)
            break;
        lastGroupImageAt.delete(group);
    }
    lastGroupImageAt.set(key, now);
    void Promise.resolve().then(() => connected() && pending.get(verified.id) === verified.rpc && sendGroupImage(key, b64))
        .then(ok => reply(connected() && Boolean(ok)), () => reply(false));
}
export function handleHostRecapCall(msg, sandboxHomeDir, pending, connected, reply, sendGroupImage) {
    if (!msg || msg.hostCallId == null)
        return false;
    if (msg.hostMethod === 'sendGroupImage') {
        dispatchHostImage(msg, pending, connected, sendGroupImage, reply);
        return true;
    }
    if (msg.hostMethod !== 'getGroupRecapStats')
        return false;
    const verified = verifyRecapLease(msg, pending);
    if (!verified || !sandboxHomeDir || path.basename(sandboxHomeDir) !== 'plugin-sandbox-home' || !connected()) {
        reply(null);
        return true;
    }
    const stateDir = path.dirname(path.resolve(sandboxHomeDir));
    void queryGroupRecapStats(stateDir, verified.rpc.leasedGroupKey, msg.params)
        .then((result) => reply(connected() && pending.get(verified.id) === verified.rpc ? result : null), () => reply(null));
    return true;
}
