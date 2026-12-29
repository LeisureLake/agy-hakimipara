import { createHash } from 'node:crypto';
import { SENSITIVE_RE } from '../sensitive.js';
// The legacy group key alone cannot identify a bot or persona. Never infer a
// historical binding when upgrading. The token contains no displayable identity.
function token(scope, bot, role) {
    if (!/^[1-9]\d{0,18}$/.test(bot) || !role.trim())
        return '';
    return createHash('sha256').update(JSON.stringify([scope, bot, role])).digest('hex');
}
export function groupOrigin(identity, scope) {
    const group = /^(?:qq:)?group:([1-9]\d{0,18})$/.exec(scope)?.[1];
    if (!group)
        return '';
    const key = 'qq:group:' + group;
    try {
        return token(key, identity.getSelfAccount?.(key) ?? '', identity.getRoleName?.(key) ?? '');
    }
    catch {
        // Startup imports can run before the host has an active identity.
        return '';
    }
}
// Keep the 4.9.10 tables and initializer byte-compatible. Persist only a typed
// row reference, timestamp and opaque scope token. Persistent invalidation
// triggers also apply when an older client edits, replaces or removes a row.
function installOrigins(db) {
    db.exec(`
    CREATE TABLE IF NOT EXISTS group_memory_origins (
      kind TEXT NOT NULL, source_id INTEGER NOT NULL, origin TEXT NOT NULL,
      recorded_at INTEGER NOT NULL, PRIMARY KEY(kind,source_id)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS idx_group_origins_time
      ON group_memory_origins(origin,kind,recorded_at DESC,source_id DESC);
  `);
    for (const [kind, table, columns] of [
        ['event', 'raw_events', 'id,scope,group_id,user_id,text,is_self,created_at,habit_evidence'],
        ['fact', 'memory_facts', 'id,scope,content,owner_uid,visibility,created_at'],
    ]) {
        db.exec(`
      CREATE TRIGGER IF NOT EXISTS trg_group_${kind}_insert AFTER INSERT ON ${table}
      BEGIN DELETE FROM group_memory_origins WHERE kind='${kind}' AND source_id=NEW.id; END;
      CREATE TRIGGER IF NOT EXISTS trg_group_${kind}_edit AFTER UPDATE OF ${columns} ON ${table}
      BEGIN DELETE FROM group_memory_origins WHERE kind='${kind}' AND source_id IN (OLD.id,NEW.id); END;
      CREATE TRIGGER IF NOT EXISTS trg_group_${kind}_delete AFTER DELETE ON ${table}
      BEGIN DELETE FROM group_memory_origins WHERE kind='${kind}' AND source_id=OLD.id; END;
    `);
    }
}
export function createGroupOrigins(runtime) {
    const { db } = runtime;
    const bound = !!runtime.getSelfAccount && !!runtime.getRoleName;
    if (bound)
        installOrigins(db);
    const available = bound || !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='group_memory_origins'").get();
    function matching(scope, origin, candidates) {
        if (!available || !candidates.length || !/^(?:qq:)?group:\d+$/.test(scope))
            return candidates;
        const rows = db.prepareCached(`
      SELECT source_id,origin FROM group_memory_origins
      WHERE kind='fact' AND source_id IN (SELECT value FROM json_each(?))
    `).all(JSON.stringify(candidates.map(row => row.id)));
        const labels = new Map(rows.map(r => [r.source_id, r.origin]));
        return candidates.filter(row => (labels.get(row.id) ?? '') === origin);
    }
    function insert(kind, origin, at, write) {
        if (!origin)
            return write();
        db.exec('SAVEPOINT write_group_source');
        try {
            const result = write();
            db.prepareCached('INSERT INTO group_memory_origins(kind,source_id,origin,recorded_at) VALUES(?,?,?,?)')
                .run(kind, result.lastInsertRowid, origin, at);
            db.exec('RELEASE write_group_source');
            return result;
        }
        catch (error) {
            db.exec('ROLLBACK TO write_group_source; RELEASE write_group_source');
            throw error;
        }
    }
    return { insert, matching, token: (scope) => groupOrigin(runtime, scope) };
}
// A nightly batch can span a role change, a restart or an unbound import.
// Only promote derived facts when all human sources belong to the active scope.
export function verifiedBatch(db, scope, origin, ids = []) {
    if (!origin || !ids.length || ids.length > 120)
        return '';
    const row = db.prepareCached(`SELECT count(*) AS n FROM raw_events r JOIN group_memory_origins o
      ON o.kind='event' AND o.source_id=r.id AND o.recorded_at=r.created_at
      WHERE r.scope=? AND o.origin=? AND r.is_self=0 AND r.id IN (` +
        ids.map(() => '?').join(',') + ')').get(scope, origin, ...ids);
    return row?.n === ids.length ? origin : '';
}
// Read only explicit, authorized local material. No global/owner expansion,
// lexical/vector caches, injection traces, recall counters or L0 backfill.
const readers = new WeakMap();
// Keep the owner-only query capability out of the public plugin API.
export function registerGroupMemory(engine, runtime) {
    if (runtime.getSelfAccount && runtime.getRoleName)
        readers.set(engine, createGroupMemoryReader(runtime));
    return engine;
}
export function readGroupMemory(engine, q) {
    return readers.get(engine)?.(q) ?? [];
}
function createGroupMemoryReader(runtime) {
    return function readGroupMemory(q) {
        const scope = 'qq:group:' + q.groupId;
        const origin = groupOrigin(runtime, scope);
        if (!origin || runtime.state.closed || origin !== token(scope, q.botId, q.role))
            return [];
        if (!Number.isSafeInteger(q.limit) || q.limit < 1 || q.limit > 20 || !Number.isFinite(q.since))
            return [];
        const until = Math.min(Date.now(), q.until ?? Infinity);
        const terms = q.keyword.slice(0, 80);
        const legacy = 'group:' + q.groupId;
        const facts = runtime.db.prepareCached(`
      SELECT 'fact-'||id AS id, created_at AS at, substr(content,1,600) AS text, '本群长期记忆' AS sender
      FROM group_memory_origins o JOIN memory_facts f ON f.id=o.source_id AND f.created_at=o.recorded_at
      WHERE f.scope IN (?,?) AND o.kind='fact' AND o.origin=? AND visibility='public'
        AND archived=0 AND no_inject=0 AND superseded_by=0 AND topic_blocked=0 AND rolled_into=0
        AND o.recorded_at BETWEEN ? AND ? AND instr(content,?)>0
      ORDER BY o.recorded_at DESC, o.source_id DESC LIMIT ?
    `).all(scope, legacy, origin, q.since, until, terms, q.limit);
        // Read only existing, visible episode excerpts backed by a retained,
        // directly attributed group event. Never include notes or other speakers'
        // excerpts from a mixed episode simply because one excerpt matched.
        const episodes = runtime.db.prepareCached(`
      SELECT 'episode-'||r.id AS id, r.created_at AS at,
             substr(json_extract(x.value,'$.text'),1,180) AS text, '本群回忆' AS sender
      FROM (SELECT id,last_id,excerpts FROM group_episodes
            WHERE scope=? AND hidden=0 AND last_ts>=? AND first_ts<=?
            ORDER BY last_id DESC LIMIT 128) e
      JOIN json_each(e.excerpts) x JOIN raw_events r
        ON r.id=json_extract(x.value,'$.id') AND r.id BETWEEN e.id AND e.last_id
      JOIN group_memory_origins o ON o.kind='event' AND o.source_id=r.id AND o.recorded_at=r.created_at
      WHERE r.scope IN (?,?) AND r.group_id=? AND o.origin=? AND r.is_self=0
        AND r.created_at BETWEEN ? AND ? AND r.created_at=json_extract(x.value,'$.at')
        AND json_extract(x.value,'$.text')=substr(r.text,1,180)
        AND instr(json_extract(x.value,'$.text'),?)>0
      ORDER BY r.created_at DESC, r.id DESC LIMIT ?
    `).all(legacy, q.since, until, scope, legacy, q.groupId, origin, q.since, until, terms, q.limit);
        return [...facts, ...episodes].filter(row => row.text && !SENSITIVE_RE.test(row.text))
            .sort((a, b) => a.at - b.at).slice(-q.limit);
    };
}
