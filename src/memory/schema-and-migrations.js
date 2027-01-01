import { fallbackChannel } from '../runtime-error-telemetry.js';
/**
 * 猫的记忆 SQLite 表结构初始化、PRAGMA 性能调优与增量列迁移 (src/memory/schema-and-migrations.js)
 * 自 src/memory-sqlite.js 拆分解耦，保持 100% 行为与列兼容性。
 */
import fs from 'node:fs';
import path from 'node:path';
const EVENT_AND_FACT_SCHEMA = `
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 5000;
    PRAGMA temp_store = MEMORY;
    PRAGMA cache_size = -16000;
    PRAGMA mmap_size = 67108864;

    CREATE TABLE IF NOT EXISTS raw_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      scope TEXT NOT NULL,
      group_id TEXT NOT NULL DEFAULT '',
      user_id TEXT NOT NULL DEFAULT '',
      nickname TEXT NOT NULL DEFAULT '',
      text TEXT NOT NULL,
      is_self INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_raw_scope_time ON raw_events(scope, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_raw_lower_scope_time ON raw_events(LOWER(scope), created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_raw_group_user ON raw_events(group_id, user_id, created_at DESC);

    CREATE VIRTUAL TABLE IF NOT EXISTS raw_events_fts USING fts5(
      text,
      nickname,
      scope UNINDEXED,
      content='raw_events',
      content_rowid='id',
      tokenize='unicode61'
    );

    CREATE TRIGGER IF NOT EXISTS trg_raw_events_ai AFTER INSERT ON raw_events BEGIN
      INSERT INTO raw_events_fts(rowid, text, nickname, scope) VALUES (new.id, new.text, new.nickname, new.scope);
    END;
    CREATE TRIGGER IF NOT EXISTS trg_raw_events_ad AFTER DELETE ON raw_events BEGIN
      INSERT INTO raw_events_fts(raw_events_fts, rowid, text, nickname, scope) VALUES ('delete', old.id, old.text, old.nickname, old.scope);
    END;
    CREATE TRIGGER IF NOT EXISTS trg_raw_events_au AFTER UPDATE ON raw_events BEGIN
      INSERT INTO raw_events_fts(raw_events_fts, rowid, text, nickname, scope) VALUES ('delete', old.id, old.text, old.nickname, old.scope);
      INSERT INTO raw_events_fts(rowid, text, nickname, scope) VALUES (new.id, new.text, new.nickname, new.scope);
    END;

    CREATE TABLE IF NOT EXISTS memory_facts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      scope TEXT NOT NULL DEFAULT 'global',
      kind TEXT NOT NULL DEFAULT 'fact',
      content TEXT NOT NULL,
      importance INTEGER NOT NULL DEFAULT 3,
      hits INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_facts_scope_time ON memory_facts(scope, updated_at DESC);

    CREATE VIRTUAL TABLE IF NOT EXISTS memory_facts_fts USING fts5(
      content,
      scope UNINDEXED,
      content='memory_facts',
      content_rowid='id',
      tokenize='unicode61'
    );

    CREATE TRIGGER IF NOT EXISTS trg_facts_ai AFTER INSERT ON memory_facts BEGIN
      INSERT INTO memory_facts_fts(rowid, content, scope) VALUES (new.id, new.content, new.scope);
    END;
    CREATE TRIGGER IF NOT EXISTS trg_facts_ad AFTER DELETE ON memory_facts BEGIN
      INSERT INTO memory_facts_fts(memory_facts_fts, rowid, content, scope) VALUES ('delete', old.id, old.content, old.scope);
    END;
`;
const PROFILE_AND_RELATION_SCHEMA = `    CREATE TABLE IF NOT EXISTS member_profiles (
      group_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      nickname TEXT NOT NULL DEFAULT '',
      summary TEXT NOT NULL DEFAULT '',
      tags_json TEXT NOT NULL DEFAULT '[]',
      msg_count INTEGER NOT NULL DEFAULT 0,
      interaction_count INTEGER NOT NULL DEFAULT 0,
      affinity INTEGER NOT NULL DEFAULT 0,
      last_seen_at INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (group_id, user_id)
    );
    CREATE INDEX IF NOT EXISTS idx_profiles_group_aff ON member_profiles(group_id, affinity DESC, last_seen_at DESC);
    CREATE INDEX IF NOT EXISTS idx_profiles_user_group ON member_profiles(user_id, group_id);
    CREATE TABLE IF NOT EXISTS memory_fact_erasure (
      scope TEXT NOT NULL, owner_uid TEXT NOT NULL, visibility TEXT NOT NULL, digest TEXT NOT NULL,
      PRIMARY KEY(scope, owner_uid, visibility, digest)
    );
    CREATE TABLE IF NOT EXISTS profile_text_erasure (
      group_id TEXT NOT NULL, user_id TEXT NOT NULL, kind TEXT NOT NULL, digest TEXT NOT NULL,
      PRIMARY KEY(group_id, user_id, kind, digest)
    );
    CREATE TABLE IF NOT EXISTS member_consolidation_watermarks (
      group_id TEXT NOT NULL, user_id TEXT NOT NULL, profile_gen TEXT NOT NULL,
      last_event_id INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(group_id, user_id)
    );
    CREATE TABLE IF NOT EXISTS profile_deletion_barriers (
      group_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      deleted_at INTEGER NOT NULL,
      PRIMARY KEY(group_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS sleep_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ran_at INTEGER NOT NULL,
      merged_facts INTEGER NOT NULL DEFAULT 0,
      pruned_facts INTEGER NOT NULL DEFAULT 0,
      updated_profiles INTEGER NOT NULL DEFAULT 0,
      trimmed_events INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS group_memories (
      scope TEXT PRIMARY KEY,
      summary TEXT NOT NULL DEFAULT '',
      updated_at INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS member_relations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      scope TEXT NOT NULL DEFAULT '',
      owner_uid TEXT NOT NULL DEFAULT '',
      target_uid TEXT NOT NULL DEFAULT '',
      target_name TEXT NOT NULL DEFAULT '',
      relation TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_relations_owner ON member_relations(owner_uid, scope);

    CREATE TABLE IF NOT EXISTS personality_growth (scope TEXT PRIMARY KEY, state TEXT NOT NULL);
`;
const RECALL_AND_AUDIT_SCHEMA = `    CREATE TABLE IF NOT EXISTS memory_audits (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      action TEXT NOT NULL,
      target_type TEXT NOT NULL,
      scope TEXT NOT NULL DEFAULT '',
      target_id TEXT NOT NULL DEFAULT '',
      detail TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_audits_time ON memory_audits(created_at DESC, id DESC);

    CREATE TABLE IF NOT EXISTS memory_recalls (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      scope TEXT NOT NULL DEFAULT '',
      speaker_id TEXT NOT NULL DEFAULT '',
      query TEXT NOT NULL DEFAULT '',
      hit_count INTEGER NOT NULL DEFAULT 0,
      preview TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_recalls_time ON memory_recalls(created_at DESC, id DESC);

    CREATE TABLE IF NOT EXISTS memory_conflicts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      scope TEXT NOT NULL DEFAULT '',
      owner_uid TEXT NOT NULL DEFAULT '',
      fact_key TEXT NOT NULL DEFAULT '',
      left_fact_id INTEGER NOT NULL,
      right_fact_id INTEGER NOT NULL,
      reason TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending',
      resolution TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      resolved_at INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_conflicts_pending_owner
      ON memory_conflicts(scope, owner_uid, created_at DESC, id DESC) WHERE status='pending';
    CREATE INDEX IF NOT EXISTS idx_conflicts_pair ON memory_conflicts(left_fact_id, right_fact_id);
    CREATE INDEX IF NOT EXISTS idx_conflicts_status ON memory_conflicts(status, created_at DESC);

    CREATE TABLE IF NOT EXISTS memory_embeddings (
      fact_id INTEGER PRIMARY KEY,
      model TEXT NOT NULL DEFAULT '',
      dim INTEGER NOT NULL DEFAULT 0,
      vector_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_mem_emb_model ON memory_embeddings(model, updated_at DESC);

`;
const AFFECTION_AND_MAINTENANCE_SCHEMA = `    CREATE TABLE IF NOT EXISTS member_affection_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      scope TEXT NOT NULL DEFAULT '',
      group_id TEXT NOT NULL DEFAULT '',
      user_id TEXT NOT NULL DEFAULT '',
      nickname TEXT NOT NULL DEFAULT '',
      source TEXT NOT NULL DEFAULT 'llm',
      raw_delta REAL NOT NULL DEFAULT 0,
      applied_delta REAL NOT NULL DEFAULT 0,
      before_score REAL NOT NULL DEFAULT 0,
      after_score REAL NOT NULL DEFAULT 0,
      stage_key TEXT NOT NULL DEFAULT '',
      stage_label TEXT NOT NULL DEFAULT '',
      damped INTEGER NOT NULL DEFAULT 0,
      damper_note TEXT NOT NULL DEFAULT '',
      reason TEXT NOT NULL DEFAULT '',
      date_str TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_affection_logs_user_date ON member_affection_logs(user_id, date_str, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_affection_logs_time ON member_affection_logs(created_at DESC, id DESC);

    CREATE TABLE IF NOT EXISTS memory_dlq (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_type TEXT NOT NULL,
      scope TEXT NOT NULL DEFAULT '',
      group_id TEXT NOT NULL DEFAULT '',
      user_id TEXT NOT NULL DEFAULT '',
      payload_json TEXT NOT NULL DEFAULT '{}',
      error_message TEXT NOT NULL DEFAULT '',
      retry_count INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_memory_dlq_status ON memory_dlq(status, updated_at DESC);

    CREATE TABLE IF NOT EXISTS memory_wiki (
      wiki_key TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      scope TEXT NOT NULL,
      title TEXT NOT NULL,
      markdown TEXT NOT NULL,
      fact_count INTEGER NOT NULL DEFAULT 0,
      version INTEGER NOT NULL DEFAULT 1,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_memory_wiki_scope ON memory_wiki(scope, kind, updated_at DESC);

    CREATE TABLE IF NOT EXISTS memory_watermarks (
      scope TEXT PRIMARY KEY,
      last_event_id INTEGER NOT NULL DEFAULT 0,
      last_event_ts INTEGER NOT NULL DEFAULT 0,
      processed_batches INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL DEFAULT 0
    );
  `;
// Preserve statement order and the single sqlite3_exec call for fresh and existing databases.
const BASE_SCHEMA = EVENT_AND_FACT_SCHEMA +
    PROFILE_AND_RELATION_SCHEMA +
    RECALL_AND_AUDIT_SCHEMA +
    AFFECTION_AND_MAINTENANCE_SCHEMA;
// The shared initializer retains the portable 4.9 schema. Only engines with the
// ranked star map need the extra disk space and per-write index maintenance.
export function initSqliteMemorySchema(db, log = () => { }, { graphIndexes = false } = {}) {
    db.exec(BASE_SCHEMA);
    migrateEventAndFactColumns(db);
    rebuildMissingEventIndex(db, log);
    migrateMemberProfiles(db);
    migrateFactSearchTrigger(db);
    installHistoryAndSearchSchema(db, graphIndexes);
}
function ensureColumns(db, table, columnDefs) {
    const cols = new Set(db
        .prepare(`PRAGMA table_info(${table})`)
        .all()
        .map((r) => r.name));
    for (const [col, def] of columnDefs) {
        if (!cols.has(col)) {
            db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
        }
    }
}
function migrateEventAndFactColumns(db) {
    // Old records have no trustworthy direct-vs-quoted provenance.
    ensureColumns(db, 'raw_events', [['habit_evidence', 'INTEGER NOT NULL DEFAULT 0']]);
    ensureColumns(db, 'memory_embeddings', [['vector_blob', 'BLOB']]);
    db.exec(`
    CREATE TRIGGER IF NOT EXISTS trg_mem_emb_json_sync
    AFTER UPDATE OF vector_json ON memory_embeddings
    WHEN OLD.vector_blob IS NOT NULL AND NEW.vector_blob IS OLD.vector_blob AND NEW.vector_json <> OLD.vector_json
    BEGIN
      UPDATE memory_embeddings SET vector_blob = NULL WHERE fact_id = NEW.fact_id;
    END;
  `);
    ensureColumns(db, 'memory_facts', [
        ['category', "TEXT NOT NULL DEFAULT '其他'"],
        ['fact_key', "TEXT NOT NULL DEFAULT ''"],
        ['event_date', "TEXT NOT NULL DEFAULT ''"],
        ['owner_uid', "TEXT NOT NULL DEFAULT ''"],
        ['visibility', "TEXT NOT NULL DEFAULT 'public'"],
        ['no_inject', 'INTEGER NOT NULL DEFAULT 0'],
        ['first_era', 'INTEGER NOT NULL DEFAULT 0'],
        ['archived', 'INTEGER NOT NULL DEFAULT 0'],
        ['superseded_by', 'INTEGER NOT NULL DEFAULT 0'],
        ['hooks', "TEXT NOT NULL DEFAULT ''"],
        ['quote', "TEXT NOT NULL DEFAULT ''"],
        ['intrinsic_weight', 'INTEGER NOT NULL DEFAULT 0'],
        ['valence', 'REAL NOT NULL DEFAULT 0'],
        ['rolled_into', 'INTEGER NOT NULL DEFAULT 0'],
        ['topic_approved', 'INTEGER NOT NULL DEFAULT 0'],
        ['topic_blocked', 'INTEGER NOT NULL DEFAULT 0'],
        ['topic_sent_at', 'INTEGER NOT NULL DEFAULT 0'],
        ['topic_echo_at', 'INTEGER NOT NULL DEFAULT 0'],
        ['ending_approved', 'INTEGER NOT NULL DEFAULT 0'],
    ]);
}
function rebuildMissingEventIndex(db, log) {
    try {
        const rawTotal = Number(db.prepare(`SELECT COUNT(*) AS c FROM raw_events`).get()?.c) || 0;
        if (rawTotal > 0) {
            const ftsTotal = Number(db.prepare(`SELECT COUNT(*) AS c FROM raw_events_fts`).get()?.c) || 0;
            if (ftsTotal === 0) {
                db.exec(`INSERT INTO raw_events_fts(raw_events_fts) VALUES('rebuild');`);
            }
        }
    }
    catch (err) {
        log(`[memory-sqlite] 回填 raw_events_fts 失败: ${err instanceof Error ? err.message : err}`);
    }
}
function migrateMemberProfiles(db) {
    ensureColumns(db, 'member_profiles', [
        ['aliases_json', "TEXT NOT NULL DEFAULT '[]'"],
        ['relation', "TEXT NOT NULL DEFAULT ''"],
        ['relation_source', "TEXT NOT NULL DEFAULT ''"],
        ['summary_source', "TEXT NOT NULL DEFAULT ''"],
        ['dm_nickname', "TEXT NOT NULL DEFAULT ''"],
        ['dm_relation', "TEXT NOT NULL DEFAULT ''"],
        ['dm_relation_source', "TEXT NOT NULL DEFAULT ''"],
        ['dm_summary', "TEXT NOT NULL DEFAULT ''"],
        ['dm_summary_source', "TEXT NOT NULL DEFAULT ''"],
        ['jokes_json', "TEXT NOT NULL DEFAULT '[]'"],
        ['archived_jokes_json', "TEXT NOT NULL DEFAULT '[]'"],
        ['affinity_locked', 'INTEGER NOT NULL DEFAULT 0'],
        ['nickname_locked', 'INTEGER NOT NULL DEFAULT 0'],
        ['affinity_note', "TEXT NOT NULL DEFAULT ''"],
        ['affinity_updated_at', 'INTEGER NOT NULL DEFAULT 0'],
        ['trust', 'REAL NOT NULL DEFAULT 0'],
        ['intimacy', 'REAL NOT NULL DEFAULT 0'],
        ['streak_days', 'INTEGER NOT NULL DEFAULT 0'],
        ['last_interaction_date', "TEXT NOT NULL DEFAULT ''"],
        ['emotion_imprint_json', "TEXT NOT NULL DEFAULT '{}'"],
        ['milestones_json', "TEXT NOT NULL DEFAULT '[]'"],
        ['first_met_at', 'INTEGER NOT NULL DEFAULT 0'],
        ['consolidated_at', 'INTEGER NOT NULL DEFAULT 0'],
        ['profile_gen', "TEXT NOT NULL DEFAULT ''"],
    ]);
    // 为每条画像实例分配不可复用的随机代际标识（同一事务执行回填与触发器创建，防止并发连接在间隙写入空代次行）
    db.exec('BEGIN IMMEDIATE');
    try {
        db.exec(`
      UPDATE member_profiles SET profile_gen = lower(hex(randomblob(8))) WHERE profile_gen = '';
      CREATE TRIGGER IF NOT EXISTS trg_member_profiles_gen AFTER INSERT ON member_profiles WHEN NEW.profile_gen = '' BEGIN
        UPDATE member_profiles SET profile_gen = lower(hex(randomblob(8))) WHERE rowid = NEW.rowid;
      END;
    `);
        db.exec('COMMIT');
    }
    catch (err) {
        try {
            db.exec('ROLLBACK');
        }
        catch (cause) {
            fallbackChannel.publish('memory.schema-and-migrations:fallback:initSqliteMemorySchema.exec', cause);
        }
        throw err;
    }
}
function migrateFactSearchTrigger(db) {
    // 旧库只替换一次触发器。计数和时间戳变化无需重写 FTS，保留已有分词数据。
    const updateTrigger = db
        .prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name='trg_facts_au'")
        .get();
    if (!String(updateTrigger?.sql ?? '').includes('old.content IS NOT new.content')) {
        db.exec('BEGIN IMMEDIATE');
        try {
            db.exec(`
        DROP TRIGGER IF EXISTS trg_facts_au;
        CREATE TRIGGER trg_facts_au AFTER UPDATE ON memory_facts
            WHEN old.content IS NOT new.content OR old.scope IS NOT new.scope OR old.id IS NOT new.id BEGIN
          INSERT INTO memory_facts_fts(memory_facts_fts, rowid, content, scope) VALUES ('delete', old.id, old.content, old.scope);
          INSERT INTO memory_facts_fts(rowid, content, scope) VALUES (new.id, new.content, new.scope);
        END;
      `);
            db.exec('COMMIT');
        }
        catch (err) {
            db.exec('ROLLBACK');
            throw err;
        }
    }
}
const GRAPH_INDEXES = `
    CREATE INDEX IF NOT EXISTS idx_facts_graph_rank
      ON memory_facts(scope, (category='群友画像'), importance DESC, hits DESC, updated_at DESC, id DESC)
      WHERE archived=0 AND COALESCE(visibility,'public') <> 'dm';
    CREATE INDEX IF NOT EXISTS idx_facts_global_rank
      ON memory_facts(scope, importance DESC, hits DESC, updated_at DESC, id DESC)
      WHERE scope='global' AND archived=0 AND COALESCE(visibility,'public') <> 'dm';
`;
function installHistoryAndSearchSchema(db, graphIndexes) {
    db.exec(`
    CREATE TABLE IF NOT EXISTS memory_kv_meta (
      meta_key TEXT PRIMARY KEY,
      meta_value TEXT NOT NULL DEFAULT '',
      updated_at INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS cat_self_facts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      scope TEXT NOT NULL DEFAULT 'global',
      category TEXT NOT NULL,
      subject_key TEXT NOT NULL,
      value TEXT NOT NULL,
      statement TEXT NOT NULL DEFAULT '',
      was_value TEXT NOT NULL DEFAULT '',
      hits INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      UNIQUE(scope, category, subject_key)
    );
    CREATE INDEX IF NOT EXISTS idx_cat_self_facts_scope ON cat_self_facts(scope, updated_at DESC);

    CREATE TABLE IF NOT EXISTS cat_promises (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      scope TEXT NOT NULL,
      owner_uid TEXT NOT NULL DEFAULT '',
      actor TEXT NOT NULL DEFAULT 'owner',
      content TEXT NOT NULL,
      source_quote TEXT NOT NULL DEFAULT '',
      due_at INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'open',
      notified_at INTEGER NOT NULL DEFAULT 0,
      completed_at INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_cat_promises_open ON cat_promises(status, due_at ASC, scope);

    CREATE TABLE IF NOT EXISTS cat_special_days (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      scope TEXT NOT NULL,
      owner_uid TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT '生日',
      calendar TEXT NOT NULL DEFAULT 'solar',
      year INTEGER NOT NULL DEFAULT 0,
      month INTEGER NOT NULL,
      day INTEGER NOT NULL,
      is_leap INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_cat_special_days_scope ON cat_special_days(scope, owner_uid);

    CREATE TABLE IF NOT EXISTS cat_word_graphs (
      scope TEXT PRIMARY KEY,
      snapshot_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS role_persona_bonds (
      role_name TEXT NOT NULL,
      peer_key TEXT NOT NULL,
      peer_name TEXT NOT NULL DEFAULT '',
      impression TEXT NOT NULL DEFAULT '',
      shared_nickname TEXT NOT NULL DEFAULT '',
      turn_count INTEGER NOT NULL DEFAULT 0,
      last_diary_turn INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (role_name, peer_key)
    );

    CREATE TABLE IF NOT EXISTS role_persona_diaries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      role_name TEXT NOT NULL,
      peer_key TEXT NOT NULL,
      peer_name TEXT NOT NULL DEFAULT '',
      mood TEXT NOT NULL DEFAULT '',
      entry TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'chat_tag',
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_role_diary_pair_time
      ON role_persona_diaries(role_name, peer_key, created_at DESC, id DESC);

    CREATE INDEX IF NOT EXISTS idx_facts_active_vis ON memory_facts(archived, scope, visibility, owner_uid);
    ${graphIndexes ? GRAPH_INDEXES : ''}
    CREATE INDEX IF NOT EXISTS idx_facts_lower_scope_time ON memory_facts(LOWER(scope), archived, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_facts_recall_date
      ON memory_facts(event_date,scope,owner_uid) WHERE archived=0 AND event_date<>'';
    CREATE INDEX IF NOT EXISTS idx_facts_recall_rank
      ON memory_facts(scope, importance DESC, updated_at DESC, visibility, owner_uid) WHERE archived = 0;
    CREATE INDEX IF NOT EXISTS idx_facts_recall_pinned
      ON memory_facts(scope, updated_at DESC, visibility, owner_uid)
      WHERE archived = 0 AND importance >= 5 AND COALESCE(no_inject, 0) = 0;
    CREATE INDEX IF NOT EXISTS idx_raw_events_scope_id ON raw_events(scope, id);
    CREATE INDEX IF NOT EXISTS idx_raw_events_group_id ON raw_events(group_id, id);

    CREATE VIRTUAL TABLE IF NOT EXISTS raw_events_seg_fts USING fts5(
      terms,
      tokenize='unicode61'
    );
    CREATE VIRTUAL TABLE IF NOT EXISTS memory_facts_seg_fts USING fts5(
      terms,
      tokenize='unicode61'
    );
    CREATE TRIGGER IF NOT EXISTS trg_raw_events_seg_ad AFTER DELETE ON raw_events BEGIN
      DELETE FROM raw_events_seg_fts WHERE rowid = old.id;
    END;
    CREATE TRIGGER IF NOT EXISTS trg_memory_facts_seg_ad AFTER DELETE ON memory_facts BEGIN
      DELETE FROM memory_facts_seg_fts WHERE rowid = old.id;
    END;
  `);
}
export function createBackupAndRunStartupMigrations({ db, stateDir, isClosed, schemaVersion, buildCjkFtsTerms, sanitizeDisplayName, log = () => { }, }) {
    function getSchemaVersion() {
        if (isClosed())
            return 0;
        try {
            return Number(db.prepareCached('PRAGMA user_version').get()?.user_version) || 0;
        }
        catch {
            return 0;
        }
    }
    function createHotBackup({ reason = 'manual', maxBackups = 3 } = {}) {
        if (isClosed())
            return { ok: false, error: 'closed' };
        try {
            const backupsDir = path.join(stateDir, 'backups');
            fs.mkdirSync(backupsDir, { recursive: true });
            const curVer = getSchemaVersion();
            const safeReason = String(reason || 'manual')
                .replace(/[^a-zA-Z0-9_-]+/g, '_')
                .slice(0, 32) || 'manual';
            const fileName = `memory-v2.v${curVer}-${Date.now()}-${safeReason}.bak.sqlite`;
            const backupPath = path.join(backupsDir, fileName);
            const escapedPath = backupPath.replace(/'/g, "''");
            db.exec(`VACUUM INTO '${escapedPath}';`);
            const cap = Math.max(1, Math.min(20, Math.round(Number(maxBackups) || 3)));
            const names = fs
                .readdirSync(backupsDir)
                .filter((name) => /^memory-v2\..*\.bak\.sqlite$/i.test(name));
            if (names.length <= cap)
                return { ok: true, backupPath, schemaVersion: curVer };
            const files = names
                .map((f) => {
                const full = path.join(backupsDir, f);
                let mtimeMs = 0;
                try {
                    mtimeMs = fs.statSync(full).mtimeMs || 0;
                }
                catch (cause) {
                    fallbackChannel.publish('memory.schema-and-migrations:lookup:createHotBackup.statSync', cause);
                }
                return { name: f, full, mtimeMs };
            })
                .sort((a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name));
            for (const stale of files.slice(cap)) {
                try {
                    fs.rmSync(stale.full, { force: true });
                }
                catch (cause) {
                    fallbackChannel.publish('memory.schema-and-migrations:cleanup:createHotBackup.rmSync', cause);
                }
            }
            return { ok: true, backupPath, schemaVersion: curVer };
        }
        catch (err) {
            log(`[memory-sqlite] 热备份失败: ${err instanceof Error ? err.message : err}`);
            return { ok: false, error: err instanceof Error ? err.message : String(err) };
        }
    }
    try {
        const prevSchemaVer = getSchemaVersion();
        if (prevSchemaVer < schemaVersion) {
            const existingDataCount = (Number(db.prepareCached('SELECT COUNT(*) AS c FROM raw_events').get()?.c) || 0) +
                (Number(db.prepareCached('SELECT COUNT(*) AS c FROM memory_facts').get()?.c) || 0) +
                (Number(db.prepareCached('SELECT COUNT(*) AS c FROM member_profiles').get()?.c) || 0);
            if (existingDataCount > 0) {
                createHotBackup({ reason: `migrate_v${prevSchemaVer}_to_v${schemaVersion}` });
            }
            db.exec('BEGIN IMMEDIATE');
            try {
                db.exec('DELETE FROM raw_events_seg_fts; DELETE FROM memory_facts_seg_fts;');
                const insRawSeg = db.prepareCached('INSERT INTO raw_events_seg_fts(rowid, terms) VALUES (?, ?)');
                for (const ev of db.prepareCached('SELECT id, nickname, text FROM raw_events').all()) {
                    const terms = buildCjkFtsTerms(`${ev.nickname || ''} ${ev.text || ''}`);
                    if (terms)
                        insRawSeg.run(ev.id, terms);
                }
                const insFactSeg = db.prepareCached('INSERT INTO memory_facts_seg_fts(rowid, terms) VALUES (?, ?)');
                for (const fc of db.prepareCached('SELECT id, fact_key, hooks, content FROM memory_facts').all()) {
                    const terms = buildCjkFtsTerms(`${fc.fact_key || ''} ${fc.hooks || ''} ${fc.content || ''}`);
                    if (terms)
                        insFactSeg.run(fc.id, terms);
                }
                db.exec(`PRAGMA user_version = ${schemaVersion};`);
                db.exec('COMMIT');
            }
            catch (migErr) {
                try {
                    db.exec('ROLLBACK');
                }
                catch (cause) {
                    fallbackChannel.publish('memory.schema-and-migrations:fallback:createBackupAndRunStartupMigrations.exec', cause);
                }
                throw migErr;
            }
        }
    }
    catch (err) {
        log(`[memory-sqlite] Schema v${schemaVersion} 迁移/CJK FTS 回填失败: ${err instanceof Error ? err.message : err}`);
    }
    try {
        const dirtyEvents = db
            .prepareCached(`SELECT id, group_id, user_id, nickname FROM raw_events WHERE nickname <> ''`)
            .all();
        const stmtFixEventNick = db.prepareCached(`UPDATE raw_events SET nickname = ? WHERE id = ?`);
        const fixedByMember = new Map();
        for (const r of dirtyEvents) {
            if (/[\u0000-\u001F\u007F-\u009F\uFFFD]/.test(String(r.nickname || ''))) {
                const cn = sanitizeDisplayName(r.nickname, 40);
                if (cn !== r.nickname) {
                    stmtFixEventNick.run(cn, r.id);
                    if (cn && r.group_id && r.user_id) {
                        fixedByMember.set(`${r.group_id}:${r.user_id}`, {
                            gid: String(r.group_id),
                            uid: String(r.user_id),
                            nick: cn,
                        });
                    }
                }
            }
        }
        const stmtSetCleanNick = db.prepareCached(`UPDATE member_profiles SET nickname = ? WHERE group_id = ? AND user_id = ?`);
        for (const item of fixedByMember.values()) {
            stmtSetCleanNick.run(item.nick, item.gid, item.uid);
        }
        const dirtyProfs = db
            .prepareCached(`SELECT group_id, user_id, nickname, dm_nickname FROM member_profiles`)
            .all();
        const stmtFixNick = db.prepareCached(`UPDATE member_profiles SET nickname = ?, dm_nickname = ? WHERE group_id = ? AND user_id = ?`);
        for (const r of dirtyProfs) {
            const stripLegacyTail = (s) => sanitizeDisplayName(String(s || '').replace(/\$[\u00A0-\u00FF]+$/g, ''), 40);
            const cn = stripLegacyTail(r.nickname);
            const cdn = stripLegacyTail(r.dm_nickname);
            if (cn !== (r.nickname || '') || cdn !== (r.dm_nickname || '')) {
                stmtFixNick.run(cn, cdn, r.group_id, r.user_id);
            }
        }
    }
    catch (cause) {
        fallbackChannel.publish('memory.schema-and-migrations:fallback:createBackupAndRunStartupMigrations.all', cause);
    }
    return { getSchemaVersion, createHotBackup };
}
