function isRecord(value) {
    return !!value && typeof value === 'object';
}
// @ts-check
/**
 * SQLite FTS5 离线通用大梗库底库 (src/meme-wiki-store.js)
 *
 * 借鉴 dsh-memewiki / astrbot_plugin_memewiki：
 * - 基于 Node 22+ 原生 `node:sqlite` + FTS5，0 常驻内存占用、支持导入数千至上万条网络热梗词典；
 * - 精准词条匹配优先 + FTS5 全文检索兜底，< 1ms 离线命中，避免常见梗反复联网查词；
 * - 内置高风险词与敏感凭据拦截，支持一键导入社区 JSON / 键值映射表词典。
 */
import { fallbackChannel } from './runtime-error-telemetry.js';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { BUILTIN_SLANG_PACKS, HIGH_RISK_SLANG_RE } from './slang-packs.js';
import { SENSITIVE_RE } from './sensitive.js';
function cleanWikiField(val, max = 300) {
    return String(val ?? '')
        .replace(/[\u0000-\u001f\u007f]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, max);
}
function buildFtsQuery(raw) {
    const tokens = String(raw || '')
        .toLowerCase()
        .replace(/[^\p{Letter}\p{Number}\s]/gu, ' ')
        .split(/\s+/)
        .filter((t) => t.length >= 2)
        .slice(0, 6);
    if (!tokens.length)
        return '';
    return tokens.map((t) => `"${t.replace(/"/g, '')}"`).join(' OR ');
}
function openWikiDatabase({ stateDir = '', dbFile = '', seedBuiltin = true, lazyFile = false } = {}) {
    const targetDiskPath = dbFile
        ? path.resolve(String(dbFile))
        : stateDir
            ? path.join(path.resolve(String(stateDir)), 'meme-wiki.sqlite')
            : ':memory:';
    const resolvedPath = lazyFile && targetDiskPath !== ':memory:' && !fs.existsSync(targetDiskPath) ? ':memory:' : targetDiskPath;
    if (resolvedPath !== ':memory:') {
        fs.mkdirSync(path.dirname(resolvedPath), { recursive: true });
    }
    const db = new DatabaseSync(resolvedPath);
    let closed = false;
    db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 3000;
    CREATE TABLE IF NOT EXISTS meme_wiki_entries (
      term_key TEXT PRIMARY KEY,
      term TEXT NOT NULL,
      meaning TEXT NOT NULL,
      usage TEXT NOT NULL DEFAULT '',
      example TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL DEFAULT 'general',
      source TEXT NOT NULL DEFAULT 'builtin',
      updated_at INTEGER NOT NULL
    );
    CREATE VIRTUAL TABLE IF NOT EXISTS meme_wiki_fts USING fts5(
      term,
      meaning,
      usage,
      content='meme_wiki_entries',
      content_rowid='rowid',
      tokenize='unicode61'
    );
    CREATE TRIGGER IF NOT EXISTS meme_wiki_ai AFTER INSERT ON meme_wiki_entries BEGIN
      INSERT INTO meme_wiki_fts(rowid, term, meaning, usage) VALUES (new.rowid, new.term, new.meaning, new.usage);
    END;
    CREATE TRIGGER IF NOT EXISTS meme_wiki_ad AFTER DELETE ON meme_wiki_entries BEGIN
      INSERT INTO meme_wiki_fts(meme_wiki_fts, rowid, term, meaning, usage) VALUES('delete', old.rowid, old.term, old.meaning, old.usage);
    END;
    CREATE TRIGGER IF NOT EXISTS meme_wiki_au AFTER UPDATE ON meme_wiki_entries BEGIN
      INSERT INTO meme_wiki_fts(meme_wiki_fts, rowid, term, meaning, usage) VALUES('delete', old.rowid, old.term, old.meaning, old.usage);
      INSERT INTO meme_wiki_fts(rowid, term, meaning, usage) VALUES (new.rowid, new.term, new.meaning, new.usage);
    END;
  `);
    const stmtUpsert = db.prepare(`
    INSERT INTO meme_wiki_entries(term_key, term, meaning, usage, example, category, source, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(term_key) DO UPDATE SET
      term = excluded.term,
      meaning = excluded.meaning,
      usage = CASE WHEN excluded.usage <> '' THEN excluded.usage ELSE meme_wiki_entries.usage END,
      example = CASE WHEN excluded.example <> '' THEN excluded.example ELSE meme_wiki_entries.example END,
      category = excluded.category,
      source = excluded.source,
      updated_at = excluded.updated_at
  `);
    const stmtExact = db.prepare(`SELECT term, meaning, usage, example, category, source FROM meme_wiki_entries WHERE term_key = ? LIMIT 1`);
    const stmtContained = db.prepare(`SELECT term, meaning, usage, example, category, source FROM meme_wiki_entries WHERE LENGTH(term_key) >= 2 AND INSTR(?, term_key) > 0 ORDER BY LENGTH(term_key) DESC LIMIT ?`);
    const stmtLike = db.prepare(`SELECT term, meaning, usage, example, category, source FROM meme_wiki_entries WHERE term_key LIKE ? ESCAPE '\\' LIMIT ?`);
    const stmtFts = db.prepare(`
    SELECT e.term, e.meaning, e.usage, e.example, e.category, e.source
    FROM meme_wiki_fts f
    JOIN meme_wiki_entries e ON e.rowid = f.rowid
    WHERE meme_wiki_fts MATCH ?
    ORDER BY bm25(meme_wiki_fts)
    LIMIT ?
  `);
    const stmtCount = db.prepare(`SELECT COUNT(*) AS c FROM meme_wiki_entries`);
    return {
        get closed() {
            return closed;
        },
        set closed(value) {
            closed = value;
        },
        db,
        stmtUpsert,
        stmtExact,
        stmtContained,
        stmtLike,
        stmtFts,
        seedBuiltin,
        stmtCount,
        resolvedPath,
    };
}
function createWikiImport(store) {
    const { db, stmtUpsert } = store;
    function importMemeWikiBatch(rawInput, { source = 'community', category = 'general', maxItems = 10_000 } = {}) {
        if (store.closed)
            return { imported: 0, skipped: 0 };
        const normalizedList = [];
        if (Array.isArray(rawInput)) {
            for (const item of rawInput) {
                if (!isRecord(item))
                    continue;
                normalizedList.push({
                    term: item.term || item.content || item.title || item.word || '',
                    meaning: item.meaning || item.explanation || item.desc || item.definition || '',
                    usage: item.usage || '',
                    example: item.example || '',
                    category: item.category || category,
                });
            }
        }
        else if (rawInput && typeof rawInput === 'object') {
            for (const [k, v] of Object.entries(rawInput)) {
                if (typeof v === 'string') {
                    normalizedList.push({ term: k, meaning: v, usage: '', example: '', category });
                }
                else if (isRecord(v)) {
                    normalizedList.push({
                        term: k,
                        meaning: v.meaning || v.explanation || v.desc || '',
                        usage: v.usage || '',
                        example: v.example || '',
                        category: v.category || category,
                    });
                }
            }
        }
        const now = Date.now();
        let imported = 0;
        let skipped = 0;
        db.exec('BEGIN');
        try {
            for (const row of normalizedList.slice(0, maxItems)) {
                const term = cleanWikiField(row.term, 50);
                const meaning = cleanWikiField(row.meaning, 300);
                if (term.length < 2 || meaning.length < 2) {
                    skipped += 1;
                    continue;
                }
                const usage = cleanWikiField(row.usage, 200);
                const combined = `${term} ${meaning} ${usage}`;
                if (HIGH_RISK_SLANG_RE.test(combined) || SENSITIVE_RE.test(combined)) {
                    skipped += 1;
                    continue;
                }
                const example = cleanWikiField(row.example, 160);
                const termKey = term.toLowerCase();
                stmtUpsert.run(termKey, term, meaning, usage, example, cleanWikiField(row.category || category, 40), cleanWikiField(source, 40), now);
                imported += 1;
            }
            db.exec('COMMIT');
        }
        catch (err) {
            try {
                db.exec('ROLLBACK');
            }
            catch (cause) {
                fallbackChannel.publish('meme-wiki-store:fallback:importMemeWikiBatch.exec', cause);
            }
            throw err;
        }
        return { imported, skipped };
    }
    return { importMemeWikiBatch };
}
export function createMemeWikiStore(options = {}) {
    const store = openWikiDatabase(options);
    const wikiImport = createWikiImport(store);
    const { stmtExact, stmtContained, stmtLike, stmtFts, seedBuiltin, stmtCount, resolvedPath, db } = store;
    const { importMemeWikiBatch } = wikiImport;
    function lookupMemeWiki(rawQuery = '', { limit = 3 } = {}) {
        if (store.closed)
            return [];
        const q = cleanWikiField(rawQuery, 80);
        if (q.length < 2)
            return [];
        const cap = Math.max(1, Math.min(20, Number(limit) || 3));
        const qLower = q.toLowerCase();
        const results = [];
        const seen = new Set();
        const pushRow = (r) => {
            if (!r || !r.term)
                return;
            const k = String(r.term).toLowerCase();
            if (seen.has(k) || results.length >= cap)
                return;
            seen.add(k);
            results.push({
                term: String(r.term),
                meaning: String(r.meaning),
                usage: String(r.usage || ''),
                example: String(r.example || ''),
                category: String(r.category || 'general'),
                source: String(r.source || 'builtin'),
            });
        };
        const exact = stmtExact.get(qLower);
        if (exact)
            pushRow(exact);
        if (results.length < cap) {
            for (const r of stmtContained.all(qLower, cap))
                pushRow(r);
        }
        if (results.length < cap) {
            const escaped = qLower.replace(/[\\%_]/g, '\\$&');
            for (const r of stmtLike.all(`%${escaped}%`, cap))
                pushRow(r);
        }
        if (results.length < cap) {
            const ftsQ = buildFtsQuery(q);
            if (ftsQ) {
                try {
                    for (const r of stmtFts.all(ftsQ, cap))
                        pushRow(r);
                }
                catch (cause) {
                    fallbackChannel.publish('meme-wiki-store:fallback:lookupMemeWiki.all', cause);
                }
            }
        }
        return results;
    }
    if (seedBuiltin && Number(stmtCount.get()?.c || 0) === 0) {
        const builtinRows = [];
        for (const pack of BUILTIN_SLANG_PACKS) {
            for (const e of pack.entries || []) {
                builtinRows.push({
                    term: e.content,
                    meaning: e.meaning,
                    usage: e.usage || '',
                    example: e.example || '',
                    category: pack.id,
                });
            }
        }
        if (builtinRows.length > 0) {
            importMemeWikiBatch(builtinRows, { source: 'builtin' });
        }
    }
    return {
        dbPath: resolvedPath,
        importMemeWikiBatch,
        lookupMemeWiki,
        count: () => (store.closed ? 0 : Number(stmtCount.get()?.c || 0)),
        close: () => {
            if (store.closed)
                return;
            store.closed = true;
            try {
                db.close();
            }
            catch (cause) {
                fallbackChannel.publish('meme-wiki-store:cleanup:close', cause);
            }
        },
    };
}
